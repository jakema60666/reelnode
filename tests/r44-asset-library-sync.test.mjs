import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import {
  ASSET_LIBRARY_SCHEMA_VERSION,
  ASSET_LIBRARY_SNAPSHOT_SCHEMA,
  computeAssetContentHash,
  listAssetLibrary,
  upsertAssetLibraryItem,
  removeAssetLibraryItem,
  pullAssetLibrarySync,
  pushAssetLibrarySync,
  resolveAssetLibraryConflict,
  exportAssetLibrarySnapshot,
  importAssetLibrarySnapshot,
} from '../server/assetLibrary.mjs';

function makeTmpDir(prefix = 'reelnode-p5-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      s.close(() => resolve(addr.port));
    });
    s.on('error', reject);
  });
}

async function waitForServer(baseUrl, timeoutMs = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${baseUrl}/api/asset-library`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Server did not become ready at ${baseUrl}`);
}

test('P5: atomic persistence leaves no .tmp files and preserves schema/version/revision across reload', () => {
  const dir = makeTmpDir();
  try {
    const created = upsertAssetLibraryItem(dir, {
      id: 'lib_char_1',
      category: 'character',
      title: '林晚照',
      slotTag: '林晚照',
      summary: '银发短发 · 机能外套',
      data: { appearance: '银发短发', outfit: '机能外套' },
    }, { deviceId: 'dev_A' });

    assert.equal(created.ok, true);
    assert.equal(created.status, 201);
    assert.equal(created.revision, 1);
    assert.equal(created.item.version, 1);
    assert.equal(created.item.updatedByDevice, 'dev_A');
    assert.ok(created.item.contentHash && created.item.contentHash.length >= 8);
    assert.equal(created.item.deletedAt, null);

    const files = fs.readdirSync(dir);
    assert.ok(files.includes('asset-library.json'));
    assert.equal(files.filter((f) => f.endsWith('.tmp')).length, 0);

    const listed = listAssetLibrary(dir);
    assert.equal(listed.ok, true);
    assert.equal(listed.schemaVersion, ASSET_LIBRARY_SCHEMA_VERSION);
    assert.equal(listed.revision, 1);
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0].contentHash, computeAssetContentHash(created.item));

    // Idempotent write produces noop without bumping revision
    const same = upsertAssetLibraryItem(dir, {
      id: 'lib_char_1',
      category: 'character',
      title: '林晚照',
      slotTag: '林晚照',
      summary: '银发短发 · 机能外套',
      data: { appearance: '银发短发', outfit: '机能外套' },
    }, { deviceId: 'dev_A' });
    assert.equal(same.ok, true);
    assert.equal(same.noop, true);
    assert.equal(same.revision, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P5: device A writes & soft-deletes -> device B pulls incrementally with tombstones', () => {
  const dir = makeTmpDir();
  try {
    const a1 = upsertAssetLibraryItem(dir, {
      id: 'lib_char_a',
      category: 'character',
      title: '主角A',
      slotTag: '主角A',
      summary: '初始版本',
    }, { deviceId: 'dev_A' });
    const a2 = upsertAssetLibraryItem(dir, {
      id: 'lib_scene_b',
      category: 'scene',
      title: '天台夜景',
      slotTag: '天台夜景',
      summary: '霓虹雨夜',
    }, { deviceId: 'dev_A' });

    const pull1 = pullAssetLibrarySync(dir, { sinceRevision: 0, deviceId: 'dev_B' });
    assert.equal(pull1.ok, true);
    assert.equal(pull1.revision, 2);
    assert.equal(pull1.cursor, 2);
    assert.equal(pull1.items.length, 2);
    assert.equal(pull1.tombstones.length, 0);

    // Device A soft-deletes lib_char_a
    const del = removeAssetLibraryItem(dir, a1.item.id, { deviceId: 'dev_A' });
    assert.equal(del.ok, true);
    assert.equal(del.tombstone, true);
    assert.ok(del.deletedAt);
    assert.equal(del.revision, 3);

    // Active listing excludes tombstone
    const active = listAssetLibrary(dir);
    assert.equal(active.items.length, 1);
    assert.equal(active.items[0].id, a2.item.id);
    assert.equal(active.tombstoneCount, 1);

    // Device B incremental pull since rev 2 sees ONLY the tombstone
    const pull2 = pullAssetLibrarySync(dir, { sinceRevision: 2, deviceId: 'dev_B' });
    assert.equal(pull2.ok, true);
    assert.equal(pull2.revision, 3);
    assert.equal(pull2.items.length, 1);
    assert.equal(pull2.tombstones.length, 1);
    assert.equal(pull2.tombstones[0].id, 'lib_char_a');
    assert.ok(pull2.tombstones[0].deletedAt);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P5: concurrent conflict returns 409 and supports server / local / fork resolution strategies', () => {
  const dir = makeTmpDir();
  try {
    const base = upsertAssetLibraryItem(dir, {
      id: 'lib_char_conflict',
      category: 'character',
      title: '沈知意',
      slotTag: '沈知意',
      summary: '初版风衣',
    }, { deviceId: 'dev_A' });
    assert.equal(base.revision, 1);

    // Device B updates to rev 2
    const bUp = upsertAssetLibraryItem(dir, {
      id: 'lib_char_conflict',
      category: 'character',
      title: '沈知意',
      slotTag: '沈知意',
      summary: '设备B雨夜版',
    }, { deviceId: 'dev_B', expectedRevision: 1 });
    assert.equal(bUp.ok, true);
    assert.equal(bUp.revision, 2);

    // Device A tries stale push expecting rev 1 -> 409 conflict
    const stalePush = pushAssetLibrarySync(dir, {
      deviceId: 'dev_A',
      baseRevision: 1,
      changes: [{
        id: 'lib_char_conflict',
        op: 'upsert',
        expectedRevision: 1,
        item: {
          id: 'lib_char_conflict',
          category: 'character',
          title: '沈知意',
          slotTag: '沈知意',
          summary: '设备A霓虹版',
        },
      }],
    });
    assert.equal(stalePush.ok, false);
    assert.equal(stalePush.status, 409);
    assert.equal(stalePush.conflicts.length, 1);
    assert.equal(stalePush.conflicts[0].reason, 'REVISION_CONFLICT');
    const conflict = stalePush.conflicts[0];

    // Strategy 1: server (keeps server version untouched)
    const keepServer = resolveAssetLibraryConflict(dir, {
      deviceId: 'dev_A',
      strategy: 'server',
      id: conflict.id,
      serverItem: conflict.serverItem,
      localItem: conflict.clientItem,
    });
    assert.equal(keepServer.ok, true);
    assert.equal(keepServer.strategy, 'server');
    assert.equal(keepServer.item.summary, '设备B雨夜版');
    assert.equal(keepServer.revision, 2);

    // Strategy 2: fork (keeps server item AND saves local copy as new asset)
    const forked = resolveAssetLibraryConflict(dir, {
      deviceId: 'dev_A',
      strategy: 'fork',
      id: conflict.id,
      serverItem: conflict.serverItem,
      localItem: conflict.clientItem,
    });
    assert.equal(forked.ok, true);
    assert.equal(forked.status, 201);
    assert.equal(forked.strategy, 'fork');
    assert.ok(forked.forkedItem.id.includes('_fork_'));
    assert.ok(forked.forkedItem.title.includes('副本'));
    assert.equal(listAssetLibrary(dir).items.length, 2);

    // Strategy 3: local (overrides server item with local content)
    const keepLocal = resolveAssetLibraryConflict(dir, {
      deviceId: 'dev_A',
      strategy: 'local',
      id: conflict.id,
      serverItem: conflict.serverItem,
      localItem: conflict.clientItem,
    });
    assert.equal(keepLocal.ok, true);
    assert.equal(keepLocal.strategy, 'local');
    assert.equal(keepLocal.item.summary, '设备A霓虹版');
    assert.equal(keepLocal.item.updatedByDevice, 'dev_A');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P5: preserves existing 409 canvas reference delete protection on both direct remove and sync push', () => {
  const dir = makeTmpDir();
  try {
    const item = upsertAssetLibraryItem(dir, {
      id: 'lib_protected',
      category: 'character',
      title: '守护角色',
      slotTag: '守护角色',
      summary: '被画布引用中',
    }, { deviceId: 'dev_A' });

    const canvasNodes = [
      { id: 'n_shot_1', type: 'script', title: '镜01', data: { prompt: '@守护角色 走近镜头' } },
    ];

    const blocked = removeAssetLibraryItem(dir, item.item.id, { nodes: canvasNodes });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.warning, true);
    assert.equal(blocked.references.length, 1);

    const pushBlocked = pushAssetLibrarySync(dir, {
      deviceId: 'dev_A',
      baseRevision: item.revision,
      changes: [{ id: item.item.id, op: 'delete', expectedRevision: item.revision, nodes: canvasNodes }],
    });
    assert.equal(pushBlocked.ok, false);
    assert.equal(pushBlocked.status, 409);
    assert.equal(pushBlocked.conflicts[0].reason, 'REFERENCE_PROTECTED');

    // Force delete succeeds with tombstone
    const forced = removeAssetLibraryItem(dir, item.item.id, { nodes: canvasNodes, force: true, deviceId: 'dev_A' });
    assert.equal(forced.ok, true);
    assert.equal(forced.tombstone, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P5: snapshot export/import validates schema and strips oversized inline binary data URLs', () => {
  const srcDir = makeTmpDir();
  const dstDir = makeTmpDir();
  try {
    const bigDataUrl = 'data:image/png;base64,' + 'A'.repeat(5000);
    upsertAssetLibraryItem(srcDir, {
      id: 'lib_snap_1',
      category: 'style',
      title: '胶片青橙',
      slotTag: '胶片青橙',
      summary: 'Kodak 2383 调色',
      imageUrl: bigDataUrl,
    }, { deviceId: 'dev_A' });

    const snap = exportAssetLibrarySnapshot(srcDir, { deviceId: 'dev_A' });
    assert.equal(snap.ok, true);
    assert.equal(snap.schema, ASSET_LIBRARY_SNAPSHOT_SCHEMA);
    assert.equal(snap.strippedBinaryCount, 1);
    assert.equal(snap.items[0].imageUrl, '');

    // Reject invalid schema
    const badSchema = importAssetLibrarySnapshot(dstDir, { schema: 'wrong/v0', items: [] });
    assert.equal(badSchema.ok, false);
    assert.equal(badSchema.status, 400);
    assert.equal(badSchema.code, 'INVALID_SNAPSHOT_SCHEMA');

    // Reject oversized inline binary on import
    const badBinary = importAssetLibrarySnapshot(dstDir, {
      schema: ASSET_LIBRARY_SNAPSHOT_SCHEMA,
      items: [{
        id: 'lib_big',
        category: 'style',
        title: '超大内联图',
        imageUrl: 'data:image/png;base64,' + 'B'.repeat(270000),
      }],
    });
    assert.equal(badBinary.ok, false);
    assert.equal(badBinary.status, 400);
    assert.equal(badBinary.code, 'BINARY_PAYLOAD_TOO_LARGE');

    // Valid import merges cleanly and second import skips idempotently
    const imp1 = importAssetLibrarySnapshot(dstDir, snap, { deviceId: 'dev_B' });
    assert.equal(imp1.ok, true);
    assert.equal(imp1.imported, 1);
    const imp2 = importAssetLibrarySnapshot(dstDir, snap, { deviceId: 'dev_B' });
    assert.equal(imp2.ok, true);
    assert.equal(imp2.imported, 0);
    assert.equal(imp2.skipped, 1);
  } finally {
    fs.rmSync(srcDir, { recursive: true, force: true });
    fs.rmSync(dstDir, { recursive: true, force: true });
  }
});

test('P5: HTTP API end-to-end (/sync, /sync/push, /sync/resolve, /snapshot, /snapshot/import)', async () => {
  const dataDir = makeTmpDir('reelnode-p5-http-');
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server/index.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: dataDir,
      REELNODE_AUTH_TOKEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await waitForServer(baseUrl);

    // 1. Push from device A
    const pushA = await fetch(`${baseUrl}/api/asset-library/sync/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: 'dev_A',
        baseRevision: 0,
        changes: [{
          id: 'lib_http_1',
          op: 'upsert',
          item: { id: 'lib_http_1', category: 'character', title: 'HTTP测试角色', slotTag: 'HTTP角色', summary: 'v1' },
        }],
      }),
    });
    assert.equal(pushA.status, 200);
    const pushAData = await pushA.json();
    assert.equal(pushAData.revision, 1);

    // 2. Pull incrementally from device B
    const pullB = await fetch(`${baseUrl}/api/asset-library/sync?since=0&deviceId=dev_B`);
    assert.equal(pullB.status, 200);
    const pullBData = await pullB.json();
    assert.equal(pullBData.items.length, 1);
    assert.equal(pullBData.revision, 1);

    // 3. Export snapshot
    const snapRes = await fetch(`${baseUrl}/api/asset-library/snapshot?deviceId=dev_B`);
    assert.equal(snapRes.status, 200);
    const snap = await snapRes.json();
    assert.equal(snap.schema, ASSET_LIBRARY_SNAPSHOT_SCHEMA);

    // 4. Import invalid schema -> 400
    const badRes = await fetch(`${baseUrl}/api/asset-library/snapshot/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ snapshot: { schema: 'bad', items: [] } }),
    });
    assert.equal(badRes.status, 400);

    // 5. Conflict push -> 409 then resolve fork -> 201
    await fetch(`${baseUrl}/api/asset-library`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'lib_http_1', category: 'character', title: 'HTTP测试角色', slotTag: 'HTTP角色', summary: 'v2-server', deviceId: 'dev_B' }),
    });
    const conflictRes = await fetch(`${baseUrl}/api/asset-library/sync/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: 'dev_A',
        baseRevision: 1,
        changes: [{
          id: 'lib_http_1',
          op: 'upsert',
          expectedRevision: 1,
          item: { id: 'lib_http_1', category: 'character', title: 'HTTP测试角色', slotTag: 'HTTP角色', summary: 'v2-local' },
        }],
      }),
    });
    assert.equal(conflictRes.status, 409);
    const conflictData = await conflictRes.json();
    const c0 = conflictData.conflicts[0];

    const resolveRes = await fetch(`${baseUrl}/api/asset-library/sync/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: 'dev_A',
        strategy: 'fork',
        id: c0.id,
        serverItem: c0.serverItem,
        localItem: c0.clientItem,
      }),
    });
    assert.equal(resolveRes.status, 201);
    const resolveData = await resolveRes.json();
    assert.equal(resolveData.strategy, 'fork');
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('P5: frontend static contract checks for reelnode-mvp.html, mvp-asset-sync.js, and mvp-asset-sync.css', () => {
  const html = fs.readFileSync('reelnode-mvp.html', 'utf-8');
  const js = fs.readFileSync('canvas/mvp-asset-sync.js', 'utf-8');
  const css = fs.readFileSync('canvas/mvp-asset-sync.css', 'utf-8');

  assert.ok(html.includes('./canvas/mvp-asset-sync.css'));
  assert.ok(html.includes('./canvas/mvp-asset-sync.js'));
  assert.ok(js.includes('reelnode.asset_library.snapshot/v1'));
  assert.ok(js.includes('/api/asset-library/sync'));
  assert.ok(js.includes('/api/asset-library/sync/push'));
  assert.ok(js.includes('/api/asset-library/sync/resolve'));
  assert.ok(js.includes('/api/asset-library/snapshot'));
  assert.ok(js.includes('保留服务端'));
  assert.ok(js.includes('保留本地'));
  assert.ok(js.includes('另存副本'));
  assert.ok(js.includes('模拟双设备冲突'));
  assert.ok(css.includes('.as-panel'));
  assert.ok(css.includes('.as-conflict-card'));
});
