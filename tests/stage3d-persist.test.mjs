/**
 * Integration tests for 3D stage persistence:
 *  - POST /api/previs/stage3d forwards sceneEdit as 4th argument to stageEditsToBlocking
 *  - Write-back normalization of camera.y / entrances / anchor / present defaults across
 *    new and legacy director-stage schemas
 *  - Real canvas/mvp-stage3d.js persistStageChange -> saveLocal + PUT /api/projects/:id
 *    (expectedRevision / If-Match optimistic lock) -> disk project.json -> SSE /api/events
 *    broadcast -> 409 conflict preservation without blind retry
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOOPBACK = ['127', '0', '0', '1'].join('.');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, LOOPBACK, () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

async function startTestServer() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-stage3d-persist-'));
  const port = await getFreePort();
  const proc = spawn(process.execPath, [path.join(REPO_ROOT, 'server/index.mjs')], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      HOST: LOOPBACK,
      PORT: String(port),
      DATA_DIR: dataDir,
      REELNODE_ACCESS_TOKEN: '',
      REELNODE_CORS_ORIGIN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  proc.stderr.on('data', (chunk) => { stderr += String(chunk); });
  const base = `http://${LOOPBACK}:${port}`;
  for (let i = 0; i < 80; i += 1) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return { proc, base, dataDir, stop: () => proc.kill('SIGKILL') };
    } catch { /* wait for boot */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  proc.kill('SIGKILL');
  throw new Error(`server failed to start: ${stderr}`);
}

function makeBaseBlocking() {
  return {
    sceneId: 'tangwu',
    segmentId: 'SEG1',
    coordinateSystem: {
      origin: '八仙桌中心',
      anchors: [{ id: 'table', name: '八仙桌', x: 0, z: 0 }],
      entrances: [{ id: 'door_in', name: '堂屋门', x: -2.5, z: 2 }],
      fixedProps: ['八仙桌'],
    },
    camera: { id: 'cam_main', name: '主机位', x: 0, z: 6, y: 1.6, yawDeg: 180, fovDeg: 45 },
    placements: [
      {
        characterId: 'song_zhixia',
        name: '宋知夏',
        x: -1.5,
        z: 1,
        facingDeg: 90,
        anchorId: 'table',
        anchorSide: 'left',
        along: 0.3,
        posture: 'stand',
        task: '攥盐纸包',
      },
      {
        characterId: 'liu_changgui',
        name: '刘长贵',
        x: 0.8,
        z: -0.9,
        facingDeg: -60,
        anchorId: 'table',
        anchorSide: 'back',
        along: 0.6,
        posture: 'sit',
        task: '端搪瓷缸',
      },
    ],
    axis: { aId: 'song_zhixia', bId: 'liu_changgui' },
  };
}

function waitForSseEvent(base, projectId, predicate, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let buf = '';
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      req.destroy();
      reject(new Error(`SSE timeout waiting for event on ${projectId}`));
    }, timeoutMs);

    const req = http.get(`${base}/api/events?projectId=${encodeURIComponent(projectId)}`, (res) => {
      res.on('data', (chunk) => {
        buf += String(chunk);
        const parts = buf.split('\n\n');
        buf = parts.pop() || '';
        for (const block of parts) {
          const line = block.split('\n').find((l) => l.startsWith('data:'));
          if (!line) continue;
          try {
            const ev = JSON.parse(line.slice(5).trim());
            if (!predicate || predicate(ev)) {
              if (!settled) {
                settled = true;
                clearTimeout(timer);
                req.destroy();
                resolve(ev);
              }
              return;
            }
          } catch { /* ignore non-JSON frame */ }
        }
      });
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
  });
}

function loadStage3dRuntime({ base, state, onSaveLocal }) {
  const elements = new Map();
  const makeEl = (tag, id = '') => {
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      id,
      value: '',
      checked: false,
      textContent: '',
      innerHTML: '',
      style: { cssText: '', display: 'none' },
      files: [],
      listeners: new Map(),
      children: [],
      addEventListener(type, fn) {
        const list = this.listeners.get(type) || [];
        list.push(fn);
        this.listeners.set(type, list);
      },
      appendChild(child) {
        this.children.push(child);
        if (child && child.id) elements.set(child.id, child);
        return child;
      },
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 528, height: 640 };
      },
    };
    return el;
  };
  const pill = makeEl('button', 'previsPill');
  elements.set('previsPill', pill);
  const body = makeEl('body', '');

  const document = {
    body,
    createElement(tag) { return makeEl(tag); },
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, makeEl('div', id));
      return elements.get(id);
    },
  };

  const sandbox = {
    document,
    window: null,
    location: { protocol: 'http:', origin: base },
    getSafeLocalBackendBase: () => base,
    getCurrentProjectId: () => state.projectId,
    state,
    selectedIds: new Set(),
    saveLocal: () => { if (onSaveLocal) onSaveLocal(); },
    fetch,
    URL,
    Promise,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    JSON,
    Error,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: () => 0,
    console,
  };
  sandbox.window = sandbox;

  const src = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-stage3d.js'), 'utf8');
  vm.runInNewContext(src, sandbox, { filename: 'canvas/mvp-stage3d.js' });
  return {
    stage3d: sandbox.window.__reelnodeStage3d,
    elements,
  };
}

test('stage3d HTTP: sceneEdit 4th arg passthrough + schema normalization on write-back', async () => {
  const srv = await startTestServer();
  try {
    const post = async (urlPath, body) => {
      const res = await fetch(`${srv.base}${urlPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: res.status, json: await res.json() };
    };

    // 1. sceneEdit-only request enters write-back branch and forwards 4th arg
    const panoSet = await post('/api/previs/stage3d', {
      blocking: makeBaseBlocking(),
      sceneEdit: { panoramaUrl: 'https://example.invalid/pano-1.jpg' },
    });
    assert.equal(panoSet.status, 200);
    assert.equal(panoSet.json.ok, true);
    assert.ok(panoSet.json.blocking, 'sceneEdit-only write-back must return blocking');
    assert.equal(panoSet.json.blocking.scene.panoramaUrl, 'https://example.invalid/pano-1.jpg');
    assert.equal(panoSet.json.stage3d.scene.panoramaUrl, 'https://example.invalid/pano-1.jpg');
    assert.ok(panoSet.json.stage3d.scene.panoramaNote);

    // 2. sceneEdit clears panoramaUrl
    const panoClear = await post('/api/previs/stage3d', {
      blocking: panoSet.json.blocking,
      edits: [],
      cameraEdit: null,
      sceneEdit: { panoramaUrl: '' },
    });
    assert.equal(panoClear.status, 200);
    assert.equal(panoClear.json.blocking.scene.panoramaUrl, '');
    assert.equal(panoClear.json.stage3d.scene.panoramaUrl, '');
    assert.equal(panoClear.json.stage3d.scene.panoramaNote, '');

    // 3. Invalid sceneEdit rejected with 400
    const badPano = await post('/api/previs/stage3d', {
      blocking: makeBaseBlocking(),
      sceneEdit: { panoramaUrl: 'javascript:alert(1)' },
    });
    assert.equal(badPano.status, 400);
    assert.match(badPano.json.error, /PANORAMA_URL_INVALID/);

    // 4. Schema normalization: missing/null camera.y, missing entrances, anchor alias, present/hidden/visible
    const partialLegacy = {
      sceneId: 'legacy_scene',
      segmentId: 'SEG_LEGACY',
      coordinateSystem: {
        anchors: [{ id: 'desk', name: '书桌', position: [0.5, 0, -0.5] }],
      },
      camera: { id: 'cam_1', x: 0, z: 5, y: null, yawDeg: 180, fovDeg: 45 },
      placements: [
        {
          characterId: 'hero',
          name: '主角',
          position: [-1, 0, 0.8],
          anchor: { id: 'desk' },
          posture: 'stand',
          task: '看信',
        },
        {
          characterId: 'offscreen_hidden',
          name: '隐藏角色',
          x: 2,
          z: 0,
          hidden: true,
        },
        {
          characterId: 'offscreen_explicit',
          name: '离画角色',
          x: 3,
          z: 0,
          present: false,
        },
      ],
    };
    const normRes = await post('/api/previs/stage3d', {
      blocking: partialLegacy,
      edits: [{ id: 'hero', x: -0.7 }],
      cameraEdit: { y: null, fovDeg: 40 },
      sceneEdit: { panoramaUrl: 'https://example.invalid/legacy-pano.jpg' },
    });
    assert.equal(normRes.status, 200, JSON.stringify(normRes.json));
    const nb = normRes.json.blocking;
    assert.equal(nb.camera.y, 1.6, 'null camera.y must default to 1.6 instead of clamping 0 to 0.3');
    assert.equal(nb.camera.fovDeg, 40);
    assert.deepEqual(nb.coordinateSystem.entrances, [], 'missing entrances defaults to []');
    assert.equal(nb.coordinateSystem.anchors[0].x, 0.5);
    assert.equal(nb.coordinateSystem.anchors[0].z, -0.5);
    const hero = nb.placements.find((p) => p.characterId === 'hero');
    assert.equal(hero.x, -0.7);
    assert.equal(hero.z, 0.8);
    assert.equal(hero.anchorId, 'desk');
    assert.equal(hero.anchorSide, 'beside');
    assert.equal(hero.along, null);
    assert.equal(hero.present, true);
    assert.equal(nb.placements.find((p) => p.characterId === 'offscreen_hidden').present, false);
    assert.equal(nb.placements.find((p) => p.characterId === 'offscreen_explicit').present, false);
    assert.equal(normRes.json.stage3d.actors.length, 1);
    assert.equal(normRes.json.stage3d.actors[0].id, 'hero');
    assert.equal(nb.scene.panoramaUrl, 'https://example.invalid/legacy-pano.jpg');

    // 5. Camera position array [x, y, z] + top-level entrances normalized
    const arrayCamRes = await post('/api/previs/stage3d', {
      blocking: {
        entrances: [{ name: '侧门', position: [3, 0, -1] }],
        camera: { position: [1, 1.48, 4.8] },
        placements: [{ id: 'a1', name: '甲', x: 0, z: 0, anchor: 'none_yet' }],
      },
      edits: [{ id: 'a1', x: 0.25 }],
    });
    assert.equal(arrayCamRes.status, 200);
    assert.equal(arrayCamRes.json.blocking.camera.y, 1.48);
    assert.equal(arrayCamRes.json.blocking.camera.z, 4.8);
    assert.equal(arrayCamRes.json.blocking.coordinateSystem.entrances.length, 1);
    assert.equal(arrayCamRes.json.blocking.coordinateSystem.entrances[0].x, 3);
    assert.equal(arrayCamRes.json.blocking.placements[0].anchorId, 'none_yet');
    assert.equal(arrayCamRes.json.blocking.placements[0].anchorSide, 'beside');
    assert.equal(arrayCamRes.json.blocking.placements[0].present, true);

    // 6. Legacy entity-list scene written back cleanly
    const legacyEntityScene = {
      sceneId: 'old_stage',
      targetShotId: 'shot_09',
      activeCameraId: 'cam_old',
      entities: [
        { id: 'c1', type: 'character', name: '角色A', x: -1, z: 0.5, yaw: 30 },
        { id: 'c2', type: 'character', name: '角色B', x: 1, z: 0.5, yaw: -30, hidden: true },
        { id: 'p1', type: 'prop', name: '木桌', x: 0, z: 0 },
        { id: 'cam_old', type: 'camera', name: '旧机位', x: 0, z: 6, y: null, yaw: 180, fov: 45 },
      ],
    };
    const entRes = await post('/api/previs/stage3d', {
      blocking: legacyEntityScene,
      edits: [{ id: 'c1', x: -0.4, z: 0.9 }],
      sceneEdit: { panoramaUrl: 'https://example.invalid/old-stage-pano.jpg' },
    });
    assert.equal(entRes.status, 200);
    assert.equal(entRes.json.blocking.camera.y, 1.6);
    assert.deepEqual(entRes.json.blocking.coordinateSystem.entrances, []);
    assert.equal(entRes.json.blocking.placements[0].x, -0.4);
    assert.equal(entRes.json.blocking.placements[0].anchorId, 'p1');
    assert.equal(entRes.json.blocking.placements[0].present, true);
    assert.equal(entRes.json.blocking.placements[1].present, false);
    assert.equal(entRes.json.blocking.scene.panoramaUrl, 'https://example.invalid/old-stage-pano.jpg');
  } finally {
    srv.stop();
  }
});

test('mvp-stage3d persistStageChange: disk persistence + expectedRevision + SSE broadcast + 409 conflict', async () => {
  const srv = await startTestServer();
  try {
    const projectId = 'p_stage3d_persist';
    const initialBlocking = makeBaseBlocking();
    const initialNode = { id: 'node_seg1', type: 'video', title: 'SEG1', data: { blocking: initialBlocking } };

    // Seed project on server (rev 0 -> rev 1) with extra metadata field to confirm preservation
    const seedRes = await fetch(`${srv.base}/api/projects/${projectId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'If-Match': '"rev-0"' },
      body: JSON.stringify({
        version: '2.0.0',
        title: '持久化测试剧集',
        nodes: [initialNode],
        edges: [],
        timelineOrder: [],
      }),
    });
    assert.equal(seedRes.status, 200);
    const seedJson = await seedRes.json();
    assert.equal(seedJson.revision, 1);

    let saveLocalCalls = 0;
    const state = {
      projectId,
      nodes: [structuredClone(initialNode)],
      edges: [],
      groups: [],
      timelineOrder: [],
      viewport: { x: 10, y: 20, zoom: 1 },
      snapToGrid: true,
      nextId: 101,
    };
    const { stage3d } = loadStage3dRuntime({
      base: srv.base,
      state,
      onSaveLocal: () => { saveLocalCalls += 1; },
    });
    stage3d.blocking = state.nodes[0].data.blocking;
    stage3d.node = state.nodes[0];

    // Attach real SSE subscriber before persisting
    const ssePromise = waitForSseEvent(
      srv.base,
      projectId,
      (ev) => ev.projectId === projectId && ev.patch && ev.patch.op === 'put_project' && ev.clientId === stage3d.clientId,
    );
    await new Promise((r) => setTimeout(r, 80));

    // Persist actor edit + DOF + panorama in one real call
    const res1 = await stage3d.persistStageChange(
      [{ id: 'song_zhixia', x: -0.45, z: 0.75 }],
      { dof: { enabled: true, focusDistanceM: 3.5, aperture: 2.0 } },
      { panoramaUrl: 'https://example.invalid/live-pano.jpg' },
    );
    assert.equal(res1.saved, true);
    assert.equal(res1.savedRevision, 2);
    assert.equal(saveLocalCalls, 1);

    const sseEv = await ssePromise;
    assert.equal(sseEv.projectId, projectId);
    assert.equal(sseEv.patch.op, 'put_project');
    assert.equal(sseEv.clientId, stage3d.clientId);

    // Verify directly on disk
    const projectFile = path.join(srv.dataDir, 'projects', projectId, 'project.json');
    const disk1 = JSON.parse(fs.readFileSync(projectFile, 'utf8'));
    assert.equal(disk1.revision, 2);
    assert.equal(disk1.title, '持久化测试剧集', 'unrelated project fields must be preserved');
    assert.equal(disk1.nodes[0].data.blocking.placements[0].x, -0.45);
    assert.equal(disk1.nodes[0].data.blocking.placements[0].z, 0.75);
    assert.equal(disk1.nodes[0].data.blocking.camera.dof.focusDistanceM, 3.5);
    assert.equal(disk1.nodes[0].data.blocking.scene.panoramaUrl, 'https://example.invalid/live-pano.jpg');

    // Concurrent rapid persistStageChange calls serialize cleanly without self-conflict
    const [res2, res3] = await Promise.all([
      stage3d.persistStageChange([{ id: 'song_zhixia', x: -0.2 }], null, null),
      stage3d.persistStageChange([{ id: 'liu_changgui', x: 1.1 }], null, null),
    ]);
    assert.equal(res2.saved, true);
    assert.equal(res3.saved, true);
    assert.equal(res2.savedRevision, 3);
    assert.equal(res3.savedRevision, 4);

    // External writer bumps revision behind stage3d's back (rev 4 -> rev 5)
    const extRes = await fetch(`${srv.base}/api/projects/${projectId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'If-Match': '"rev-4"', 'X-Client-Id': 'other-tab' },
      body: JSON.stringify({ ...disk1, title: '外部修改标题' }),
    });
    assert.equal(extRes.status, 200);
    const extJson = await extRes.json();
    assert.equal(extJson.revision, 5);

    // Next persistStageChange must fail with 409 conflict and NOT overwrite external write
    await assert.rejects(
      () => stage3d.persistStageChange([{ id: 'song_zhixia', x: 0.99 }], null, null),
      (err) => err.status === 409 && err.code === 'CANVAS_REVISION_CONFLICT',
    );
    assert.equal(stage3d.conflict, true);

    const diskAfterConflict = JSON.parse(fs.readFileSync(projectFile, 'utf8'));
    assert.equal(diskAfterConflict.revision, 5);
    assert.equal(diskAfterConflict.title, '外部修改标题');

    // Explicit re-sync clears conflict and allows saving again (rev 5 -> rev 6)
    const syncedRev = await stage3d.syncProjectRevision(projectId);
    assert.equal(syncedRev, 5);
    assert.equal(stage3d.conflict, false);
    const resAfterSync = await stage3d.persistStageChange([{ id: 'song_zhixia', x: 0.15 }], null, null);
    assert.equal(resAfterSync.saved, true);
    assert.equal(resAfterSync.savedRevision, 6);

    const diskFinal = JSON.parse(fs.readFileSync(projectFile, 'utf8'));
    assert.equal(diskFinal.revision, 6);
    assert.equal(diskFinal.title, '外部修改标题');
    assert.equal(diskFinal.nodes[0].data.blocking.placements[0].x, 0.15);
  } finally {
    srv.stop();
  }
});
