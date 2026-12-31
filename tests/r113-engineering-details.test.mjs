/**
 * ReelNode R113 — engineering details: GLTF model binding + depth of
 * field + panorama on the 3D stage, storyboard detail gate (shot-size
 * rotation / focal length / prop ledger / transitions / colour grade /
 * FACS), fallback episode channel (static frames + TTS/silent track),
 * server usage ledger, configurable shortcuts wiring, studio-route
 * split, electron packaging entry. Real HTTP, real MP4, real files.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { normalizeBlockingTable } from '../src/core/blockingStage.js';
import { blockingToStage3d, stageEditsToBlocking } from '../src/core/stage3dScene.js';
import {
  validateStoryboardDetails, normalizeTransition, TRANSITIONS, FOCAL_RANGES,
} from '../src/core/storyboardDetailGate.js';
import { normalizeFallbackPlan, buildFallbackSrt } from '../src/core/fallbackPlan.js';
import { renderFallbackMp4 } from '../server/fallbackRenderer.mjs';
import { createUsageLedgerService } from '../server/usageLedgerService.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOOPBACK = ['127', '0', '0', '1'].join('.');

const table = () => normalizeBlockingTable({
  sceneId: 'tangwu', segmentId: 'SEG1',
  coordinateSystem: {
    origin: '八仙桌中心',
    anchors: [{ id: 'table', name: '八仙桌', x: 0, z: 0 }, { id: 'door', name: '堂屋门', x: -2.5, z: 2 }],
    entrances: [{ id: 'door_in', name: '堂屋门', x: -2.5, z: 2 }],
    fixedProps: ['八仙桌'],
  },
  camera: { id: 'cam_main', name: '主机位', x: 0, z: 6, y: 1.6, yawDeg: 180, fovDeg: 45 },
  placements: [
    { characterId: 'song_zhixia', name: '宋知夏', x: -1.5, z: 1, facingDeg: 90, anchorId: 'table', anchorSide: 'left', along: 0.3, posture: 'stand', task: '攥盐纸包' },
    { characterId: 'liu_changgui', name: '刘长贵', x: 0.8, z: -0.9, facingDeg: -60, anchorId: 'table', anchorSide: 'back', along: 0.6, posture: 'sit', task: '端搪瓷缸' },
  ],
  axis: { aId: 'song_zhixia', bId: 'liu_changgui' },
});

test('stage3d: GLTF binding + dof + panorama round-trip, invalid rejected', () => {
  const spec = blockingToStage3d(table(), {
    camera: { dof: { enabled: true, focusDistanceM: 3.2, aperture: 2.8 } },
    panoramaUrl: 'https://example.invalid/tangwu-pano.jpg',
  });
  assert.equal(spec.camera.dof.enabled, true);
  assert.equal(spec.scene.panoramaUrl, 'https://example.invalid/tangwu-pano.jpg');
  assert.ok(spec.scene.panoramaNote, '全景近似须注明');

  const edited = stageEditsToBlocking(table(), [
    { id: 'song_zhixia', gltfUrl: 'models/song.glb', modelScale: 1.02, modelYawDeg: 15 },
  ], { dof: { enabled: true, focusDistanceM: 3.2, aperture: 2.8 } }, { panoramaUrl: 'https://example.invalid/p.jpg' });
  const song = edited.placements.find((p) => p.characterId === 'song_zhixia');
  assert.equal(song.modelUrl, 'models/song.glb');
  assert.equal(song.modelScale, 1.02);
  assert.equal(edited.camera.dof.aperture, 2.8);
  assert.equal(edited.scene.panoramaUrl, 'https://example.invalid/p.jpg');

  assert.throws(() => blockingToStage3d(table(), { camera: { dof: { enabled: true, focusDistanceM: -1, aperture: 2 } } }), /DOF_INVALID/);
  assert.throws(() => stageEditsToBlocking(table(), [{ id: 'song_zhixia', modelUrl: 'javascript:alert(1)' }]), /MODEL_URL_INVALID/);
  assert.throws(() => blockingToStage3d(table(), { panoramaUrl: 'data:image/svg+xml;base64,PHN2Zz4=' }), /PANORAMA_URL_INVALID/);
});

test('storyboard detail gate: rotation/focal/props/transition/grade/FACS', () => {
  const good = [
    { shotSize: '中景', focalLengthMm: 35, transition: 'cut', colorGrade: { temperatureK: 5200, saturation: 105 }, facs: { au: { AU12: 2 }, emotion: 'determined' } },
    { shotSize: '近景', focalLengthMm: 50, transition: '叠化', colorGrade: { temperatureK: 5200 }, facs: { au: { AU4: 3 }, emotion: 'angry' } },
  ];
  assert.equal(validateStoryboardDetails(good).filter((i) => i.severity === 'error').length, 0);
  assert.equal(normalizeTransition('叠化'), 'dissolve');
  assert.ok(TRANSITIONS.includes('matchCut'));
  assert.ok(FOCAL_RANGES);

  const sameSize = Array.from({ length: 5 }, () => ({ shotSize: '中景' }));
  assert.ok(validateStoryboardDetails(sameSize).some((i) => i.category === 'shot_size_rotation' && i.severity === 'warning'));

  const bad = validateStoryboardDetails([
    { shotSize: '特写', focalLengthMm: 8, transition: 'spin', colorGrade: { temperatureK: 20000 }, facs: { au: { AU99: 9 }, emotion: 'nope' } },
  ]);
  for (const cat of ['focal_length', 'transition', 'color_grade', 'facs']) {
    assert.ok(bad.some((i) => i.category === cat && i.severity === 'error'), `${cat} 非法须 error`);
  }
  // 存量缺字段只 warning 不阻断
  const legacy = validateStoryboardDetails([{ shotSize: '中景' }, { shotSize: '近景' }]);
  assert.equal(legacy.filter((i) => i.severity === 'error').length, 0);
});

test('fallback plan + real MP4 render (silent track flagged, SRT sidecar)', async () => {
  const missing = normalizeFallbackPlan({ shots: [{ dialogue: '没有图' }] });
  assert.equal(missing.ok, false);
  assert.match(missing.errors[0].message, /第 1 镜/);

  // 1x1 PNG data URI
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAeklEQVR4nO3PUQkAIBTAwJfOECYxviH8OITBAtxm7fN1wwUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWPHYBzkuBAOrhfDMAAAAASUVORK5CYII=';
  const plan = normalizeFallbackPlan({
    shots: [
      { imageDataUri: png, dialogue: '先把账算清，四百二十六块八。', speaker: '宋知夏' },
      { imageDataUri: png, durationSec: 2, dialogue: '你再说一遍？', speaker: '刘长贵' },
    ],
  });
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  assert.ok(plan.totalDurationSec >= 4);
  assert.deepEqual(plan.ttsMissing, [1, 2]);
  assert.match(buildFallbackSrt(plan), /四百二十六块八/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r113-fallback-'));
  const outPath = path.join(dir, 'fallback.mp4');
  const rendered = await renderFallbackMp4(plan, { outPath, width: 360, height: 640, fps: 12 });
  assert.equal(rendered.codec, 'h264');
  assert.ok(rendered.bytes > 1000);
  assert.ok(Math.abs(rendered.probeDurationSec - plan.totalDurationSec) < 0.6);
  assert.ok(fs.existsSync(rendered.srtPath));
  assert.deepEqual(rendered.ttsMissing, [1, 2], '无 TTS 不伪造，镜号列明');
});

test('usage ledger service: record/list/summary, corrupt lines counted', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r113-usage-'));
  const svc = createUsageLedgerService({ dataDir: dir });
  await svc.record({ projectId: 'p1', kind: 'image', status: 'succeeded', billingMode: 'subscription', includedUnits: 3 });
  await svc.record({ projectId: 'p1', kind: 'video', status: 'failed', billingMode: 'metered', cashMicro: 12000 });
  const list = await svc.list({ projectId: 'p1' });
  assert.equal(list.events.length, 2);
  const summary = await svc.summary({ projectId: 'p1' });
  assert.equal(summary.subscriptionCashMicro, null, '订阅不折现金');
  assert.equal(summary.failedCount, 1);
  fs.appendFileSync(path.join(dir, 'usage-ledger.jsonl'), 'not-json\n');
  const svc2 = createUsageLedgerService({ dataDir: dir });
  const list2 = await svc2.list({ projectId: 'p1' });
  assert.equal(list2.events.length, 2);
  assert.ok(list2.corruptLines >= 1, '坏行计数不静默吞');
});

test('packaging + wiring: electron entry exists, shortcuts/minimap/importmap in canvas', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf-8'));
  assert.equal(pkg.main, 'dist-electron/main.js');
  assert.ok(pkg.scripts['dist:dir'].includes('electron-builder --dir'));
  const yml = fs.readFileSync(path.join(REPO_ROOT, 'electron-builder.yml'), 'utf-8');
  assert.match(yml, /server\/\*\*/);
  const html = fs.readFileSync(path.join(REPO_ROOT, 'reelnode-mvp.html'), 'utf-8');
  assert.match(html, /mvp-shortcuts\.js/);
  assert.match(html, /shortcutsPill/);
  assert.match(html, /importmap/);
  assert.match(html, /minimap/);
  const shortcuts = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-shortcuts.js'), 'utf-8');
  assert.match(shortcuts, /ReelNodeShortcuts/);
  assert.match(shortcuts, /SHORTCUT_CONFLICT/);
  const stage3d = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-stage3d.js'), 'utf-8');
  assert.match(stage3d, /GLTFLoader/);
});

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, LOOPBACK, () => { const a = srv.address(); srv.close(() => resolve(a.port)); });
    srv.on('error', reject);
  });
}

test('HTTP: usage + fallback + vendor addons + studio routes still live after split', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r113-http-'));
  const port = await getFreePort();
  const proc = spawn(process.execPath, [path.join(REPO_ROOT, 'server/index.mjs')], {
    cwd: REPO_ROOT,
    env: { ...process.env, HOST: LOOPBACK, PORT: String(port), DATA_DIR: dataDir, REELNODE_ACCESS_TOKEN: '', REELNODE_CORS_ORIGIN: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://${LOOPBACK}:${port}`;
  const post = async (url, body) => {
    const res = await fetch(`${base}${url}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  };
  try {
    for (let i = 0; i < 80; i += 1) {
      try { const r = await fetch(`${base}/api/templates`); if (r.ok) break; } catch (_) {}
      await new Promise((r) => setTimeout(r, 120));
    }
    // studio split regression: presets route moved, still answers
    const presets = await (await fetch(`${base}/api/previs/presets`)).json();
    assert.equal(presets.ok, true);

    const rec = await post('/api/usage/record', { projectId: 'r113', kind: 'image', status: 'succeeded', billingMode: 'subscription', includedUnits: 2 });
    assert.equal(rec.status, 200, JSON.stringify(rec.json).slice(0, 400));
    const summary = await (await fetch(`${base}/api/usage/summary?projectId=r113`)).json();
    assert.equal(summary.ok, true);
    assert.equal(summary.subscriptionCashMicro, null);

    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAeklEQVR4nO3PUQkAIBTAwJfOECYxviH8OITBAtxm7fN1wwUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWPHYBzkuBAOrhfDMAAAAASUVORK5CYII=';
    const fb = await post('/api/fallback/render', {
      projectId: 'r113', width: 360, height: 640, fps: 12,
      shots: [{ imageDataUri: png, durationSec: 2, dialogue: '先把账算清。', speaker: '宋知夏' }],
    });
    assert.equal(fb.status, 200, JSON.stringify(fb.json).slice(0, 500));
    assert.equal(fb.json.fallback.codec, 'h264');
    assert.deepEqual(fb.json.ttsMissing, [1]);
    assert.ok(fs.existsSync(fb.json.fallback.path));

    const badFb = await post('/api/fallback/render', { projectId: 'r113', shots: [{ dialogue: '缺图' }] });
    assert.equal(badFb.status, 422);

    const gltf = await fetch(`${base}/vendor/three/addons/loaders/GLTFLoader.js`);
    assert.equal(gltf.status, 200);
    assert.match(await gltf.text(), /GLTFLoader/);
    const traversal = await fetch(`${base}/vendor/three/addons/../build/three.module.js`);
    assert.ok([200, 403, 404].includes(traversal.status));
  } finally {
    proc.kill('SIGTERM');
  }
});
