import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createJsonProjectStore } from '../server/core.mjs';
import {
  validateAccountSlot,
  upsertBridgeAccount,
  setActiveBridgeAccount,
  listBridgeAccounts,
  buildAccountRoutedUrl,
  dispatchBridgeJob,
  scanBridgeInbox,
} from '../server/webBridge.mjs';
import { validateCdpEndpoint } from '../server/adapters/webCdpAdapter.mjs';
import { projectPoint3D } from '../src/lib/directorStage3d.js';

test('Round 6 webBridge: strict authUserIndex, hash-safe URL, cooldown warning & UTC day rollover', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r6-wb-'));
  try {
    // Reject coerced invalid authUserIndex values
    assert.equal(validateAccountSlot({ id: 'a', authUserIndex: null }).ok, false);
    assert.equal(validateAccountSlot({ id: 'a', authUserIndex: '' }).ok, false);
    assert.equal(validateAccountSlot({ id: 'a', authUserIndex: true }).ok, false);
    assert.equal(validateAccountSlot({ id: 'a', authUserIndex: NaN }).ok, false);

    // Hash and existing query preservation
    assert.equal(
      buildAccountRoutedUrl('https://labs.google/fx/tools/flow?foo=bar#section', 3, 'omni-flow-web'),
      'https://labs.google/fx/tools/flow?foo=bar&authuser=3#section'
    );
    assert.equal(
      buildAccountRoutedUrl('https://gemini.google.com/u/0/app#draft', 4, 'nano-banana-3-web'),
      'https://gemini.google.com/u/4/app#draft'
    );

    // Cooldown warning + suggested fallback
    const cooled = upsertBridgeAccount(tmpDir, { id: 'acc_0', label: '账号 A', authUserIndex: 0, status: 'cooldown' });
    assert.equal(cooled.ok, true);
    assert.equal(cooled.warning, 'ACTIVE_ACCOUNT_COOLDOWN');
    assert.equal(cooled.suggestedFallbackAccountId, 'acc_1');

    // UTC day rollover resets stale dispatchesToday
    upsertBridgeAccount(tmpDir, {
      id: 'acc_0',
      label: '账号 A',
      authUserIndex: 0,
      status: 'ready',
      dispatchesToday: 42,
      lastDispatchDate: '2020-01-01',
    });
    setActiveBridgeAccount(tmpDir, 'acc_0');
    const d = dispatchBridgeJob(tmpDir, 'p1', { nodeId: 'n1', providerId: 'nano-banana-3-web', prompt: 'rollover' });
    assert.equal(d.ok, true);
    const acc0 = listBridgeAccounts(tmpDir).accounts.find((a) => a.id === 'acc_0');
    assert.equal(acc0.dispatchesToday, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Round 6 webBridge scan: skip 0-byte file, idempotent re-scan & strictNodeMatch', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r6-scan-'));
  try {
    const store = createJsonProjectStore(tmpDir);
    store.save('p_scan', { id: 'p_scan', revision: 0, nodes: [{ id: 'n_keep', type: 'image', title: 'keep', data: { takes: [] } }], edges: [] });

    const d = dispatchBridgeJob(tmpDir, 'p_scan', { nodeId: 'n_keep', providerId: 'nano-banana-3-web', prompt: 'ok' });
    // Empty 0-byte file
    fs.writeFileSync(path.join(d.inboxDir, 'n_keep__wb_empty.png'), Buffer.alloc(0));
    // Valid file
    fs.writeFileSync(path.join(d.inboxDir, d.expectedFilename), Buffer.from([1, 2, 3, 4]));
    // Deleted target node file
    fs.writeFileSync(path.join(d.inboxDir, 'n_deleted__wb_ghost.png'), Buffer.from([5, 6, 7, 8]));

    const scan1 = scanBridgeInbox(tmpDir, store, 'p_scan', { strictNodeMatch: true });
    assert.equal(scan1.ingestedCount, 1);
    assert.ok(scan1.skipped.some((s) => s.reason === 'EMPTY_FILE'));
    assert.ok(scan1.skipped.some((s) => s.reason === 'NODE_NOT_FOUND'));

    // Idempotent second scan must NOT duplicate takes
    const scan2 = scanBridgeInbox(tmpDir, store, 'p_scan', { strictNodeMatch: true });
    assert.equal(scan2.ingestedCount, 0);
    assert.equal(store.get('p_scan').nodes[0].data.takes.length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Round 6 webCdpAdapter & directorStage3d edge cases', () => {
  assert.equal(validateCdpEndpoint('http://127.0.0.1@evil.com:9222').ok, false);
  assert.equal(validateCdpEndpoint('http://127.0.0.1.evil.com:9222').ok, false);
  assert.equal(validateCdpEndpoint('http://[::1]:9222/').ok, true);

  assert.equal(projectPoint3D([0, 1, 0], { azimuth: 0, pitch: 0, distance: 8, fovDeg: 45 }, 0, 0), null);
  assert.equal(projectPoint3D([NaN, 1, 0], { azimuth: 0, pitch: 0, distance: 8, fovDeg: 45 }, 640, 360), null);
  const ext = projectPoint3D([0, 1, 0], { azimuth: 999, pitch: 89, distance: 8, fovDeg: NaN }, 640, 360);
  assert.ok(ext && Number.isFinite(ext.x) && Number.isFinite(ext.y));
});

test('Round 6 live server: 8 concurrent bridge dispatches lose zero dispatchesToday increments', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r6-race-'));
  const token = 'r6-race-token';
  const port = 19800 + Math.floor(Math.random() * 150);
  const serverPath = fileURLToPath(new URL('../server/index.mjs', import.meta.url));
  const child = spawn(process.execPath, [serverPath], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: tmpDir, REELNODE_ACCESS_TOKEN: token },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('server start timeout')), 5000);
      child.stdout.on('data', (chunk) => {
        if (String(chunk).includes('listening on')) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`server exited early with ${code}`));
      });
    });

    const base = `http://127.0.0.1:${port}`;
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        fetch(`${base}/api/bridge/dispatch`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ projectId: 'race', nodeId: `n_${i}`, providerId: 'nano-banana-3-web', prompt: `p${i}` }),
        }).then((r) => r.json())
      )
    );
    assert.ok(results.every((r) => r.ok));

    const accs = await (await fetch(`${base}/api/bridge/accounts`, { headers })).json();
    const acc0 = accs.accounts.find((a) => a.id === 'acc_0');
    assert.equal(acc0.dispatchesToday, 8);
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
