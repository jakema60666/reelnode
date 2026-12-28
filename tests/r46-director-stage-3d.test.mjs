import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';

import {
  createDefaultStageScene,
  addStageEntity,
  updateStageEntity,
  removeStageEntity,
  upsertKeyframe,
  removeKeyframe,
  interpolateEntityPose,
  inferShotScale,
  inferCameraMovement,
  projectPoint3D,
  buildDirectorStageWriteback,
} from '../src/core/directorStage3d.js';

import {
  loadDirectorStageScene,
  saveDirectorStageScene,
  upsertDirectorStageKeyframes,
  writebackDirectorStage,
} from '../server/directorStage3d.mjs';

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r46-'));
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

test('r46.1 entity staging CRUD (character/prop/camera)', () => {
  let scene = createDefaultStageScene('proj_crud');
  assert.equal(scene.entities.length, 4);

  scene = addStageEntity(scene, { id: 'char_c', type: 'character', name: '配角 C', x: 2.2, y: 0, z: 1.5, yaw: -90 });
  assert.equal(scene.entities.length, 5);
  assert.ok(scene.entities.some((e) => e.id === 'char_c'));

  scene = updateStageEntity(scene, 'char_c', { x: 3.1, yaw: 190 });
  const updated = scene.entities.find((e) => e.id === 'char_c');
  assert.equal(updated.x, 3.1);
  assert.equal(updated.yaw, -170); // normalized to [-180, 180]

  scene = upsertKeyframe(scene, { entityId: 'char_c', t: 4, x: 3.1, y: 0, z: 1.5, yaw: -170 });
  assert.ok(scene.keyframes.some((k) => k.entityId === 'char_c'));

  scene = removeStageEntity(scene, 'char_c');
  assert.equal(scene.entities.length, 4);
  assert.ok(!scene.keyframes.some((k) => k.entityId === 'char_c'));
});

test('r46.2 keyframe sorting and linear/easing interpolation', () => {
  let scene = createDefaultStageScene('proj_interp');
  scene = upsertKeyframe(scene, { id: 'kf_mid', entityId: 'char_a', t: 3, x: 0, y: 0, z: 0, yaw: 0, easing: 'linear' });
  scene = upsertKeyframe(scene, { id: 'kf_end', entityId: 'char_a', t: 6, x: 2, y: 0, z: -2, yaw: 90, easing: 'linear' });

  const aKfs = scene.keyframes.filter((k) => k.entityId === 'char_a');
  for (let i = 1; i < aKfs.length; i += 1) {
    assert.ok(aKfs[i].t >= aKfs[i - 1].t, 'keyframes must stay sorted by time');
  }

  const poseMid = interpolateEntityPose(scene, 'char_a', 4.5);
  assert.equal(poseMid.interpolated, true);
  assert.equal(poseMid.x, 1);
  assert.equal(poseMid.z, -1);
  assert.equal(poseMid.yaw, 45);

  scene = removeKeyframe(scene, 'kf_mid');
  assert.ok(!scene.keyframes.some((k) => k.id === 'kf_mid'));
});

test('r46.3 shot scale & camera movement derivation', () => {
  const defaultScene = createDefaultStageScene('proj_cam');
  assert.equal(inferCameraMovement(defaultScene), '推镜');

  const cam = defaultScene.entities.find((e) => e.id === 'cam_main');
  const subj = defaultScene.entities.find((e) => e.id === 'char_a');
  const scaleClose = inferShotScale({ ...cam, x: subj.x, y: 1.5, z: subj.z + 1.5, fov: 38 }, subj);
  assert.equal(scaleClose.label, '特写');

  const scaleWide = inferShotScale({ ...cam, x: 0, y: 2.5, z: 7.5, fov: 55 }, subj);
  assert.ok(['全景', '远景'].includes(scaleWide.label));

  // Pull-out camera
  let pullScene = createDefaultStageScene('proj_pull');
  pullScene.keyframes = [
    { id: 'c0', entityId: 'cam_main', t: 0, x: 0, y: 1.5, z: 2.5, yaw: 180, fov: 40, target: { x: 0, y: 1.1, z: 0 } },
    { id: 'c1', entityId: 'cam_main', t: 12, x: 0, y: 1.8, z: 6.8, yaw: 180, fov: 52, target: { x: 0, y: 1.1, z: 0 } },
  ];
  assert.equal(inferCameraMovement(pullScene), '拉镜');
});

test('r46.4 pure-math 3D projection modes (perspective/top/side/camera)', () => {
  const scene = createDefaultStageScene('proj_math');
  const camPose = interpolateEntityPose(scene, 'cam_main', 0);
  const pt = { x: 0, y: 1.1, z: 0 };

  for (const mode of ['perspective', 'top', 'side', 'camera']) {
    const p = projectPoint3D(pt, { mode, orbitYaw: -32, orbitPitch: 26, distance: 13, zoom: 1, cameraPose: camPose }, 800, 500);
    assert.equal(p.visible, true, `${mode} should project visible center point`);
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
  }
});

test('r46.5 writeback payload & stageHash idempotency', () => {
  const scene = createDefaultStageScene('proj_wb');
  const wb1 = buildDirectorStageWriteback(scene, { targetShotId: 'shot_01' });
  const wb2 = buildDirectorStageWriteback({ ...scene, updatedAt: '2099-01-01T00:00:00Z' }, { targetShotId: 'shot_01' });

  assert.match(wb1.stageHash, /^stg_[0-9a-f]{16}$/);
  assert.equal(wb1.stageHash, wb2.stageHash, 'stageHash must ignore updatedAt');
  assert.equal(wb1.version, 1);
  assert.ok(wb1.promptAnchorText.includes('[3D导演台锚点'));
  assert.ok(wb1.huobaoCompatiblePatch?.directorStage?.stageHash === wb1.stageHash);

  const modified = updateStageEntity(scene, 'char_a', { x: -2.8 });
  const wb3 = buildDirectorStageWriteback({ ...modified, lastWriteback: wb1 }, { targetShotId: 'shot_01' });
  assert.notEqual(wb3.stageHash, wb1.stageHash);
  assert.equal(wb3.version, 2);
});

test('r46.6 atomic JSON persistence & writeback idempotency on disk', () => {
  const tmpDir = makeTmpDir();
  try {
    const initial = loadDirectorStageScene(tmpDir, 'unit_p6');
    assert.equal(initial.projectId, 'unit_p6');

    const saved = saveDirectorStageScene(tmpDir, 'unit_p6', { action: 'addEntity', entity: { id: 'prop_lamp', type: 'prop', name: '台灯', x: 0.5, y: 0.8, z: -0.2 } });
    assert.equal(saved.ok, true);
    const fullPath = path.join(tmpDir, 'director-stage', 'unit_p6.json');
    assert.ok(fs.existsSync(fullPath));

    const kfRes = upsertDirectorStageKeyframes(tmpDir, 'unit_p6', {
      keyframe: { entityId: 'prop_lamp', t: 3, x: 1.0, y: 0.8, z: -0.2, yaw: 30 },
    });
    assert.equal(kfRes.ok, true);

    const wbFirst = writebackDirectorStage(tmpDir, 'unit_p6', { targetShotId: 'shot_02' });
    assert.equal(wbFirst.idempotent, false);
    assert.equal(wbFirst.writeback.version, 1);

    const wbRepeat = writebackDirectorStage(tmpDir, 'unit_p6', { targetShotId: 'shot_02' });
    assert.equal(wbRepeat.idempotent, true);
    assert.equal(wbRepeat.writeback.stageHash, wbFirst.writeback.stageHash);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('r46.7 HTTP API endpoints round-trip against isolated DATA_DIR', async () => {
  const tmpDir = makeTmpDir();
  const port = await getFreePort();
  const child = spawn(process.execPath, ['server/index.mjs'], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: tmpDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('server start timeout')), 8000);
      child.stdout.on('data', (buf) => {
        if (String(buf).includes('listening on')) {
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
    const rGet = await fetch(`${base}/api/director-stage/scene?projectId=http_p6`);
    assert.equal(rGet.status, 200);
    const dGet = await rGet.json();
    assert.equal(dGet.ok, true);
    assert.equal(dGet.scene.projectId, 'http_p6');

    const rPost = await fetch(`${base}/api/director-stage/scene`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'http_p6', action: 'addEntity', entity: { id: 'char_http', type: 'character', name: 'HTTP角色', x: -2, y: 0, z: 1 } }),
    });
    assert.equal(rPost.status, 200);
    const dPost = await rPost.json();
    assert.ok(dPost.scene.entities.some((e) => e.id === 'char_http'));

    const rKf = await fetch(`${base}/api/director-stage/keyframes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'http_p6', keyframe: { entityId: 'char_http', t: 5, x: 0.4, y: 0, z: 0.2, yaw: 40 } }),
    });
    assert.equal(rKf.status, 200);
    const dKf = await rKf.json();
    assert.ok(dKf.scene.keyframes.some((k) => k.entityId === 'char_http' && k.t === 5));

    const rWb1 = await fetch(`${base}/api/director-stage/writeback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'http_p6', targetShotId: 'shot_http' }),
    });
    assert.equal(rWb1.status, 200);
    const dWb1 = await rWb1.json();
    assert.equal(dWb1.idempotent, false);

    const rWb2 = await fetch(`${base}/api/director-stage/writeback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'http_p6', targetShotId: 'shot_http' }),
    });
    const dWb2 = await rWb2.json();
    assert.equal(dWb2.idempotent, true);
    assert.equal(dWb2.writeback.stageHash, dWb1.writeback.stageHash);
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('r46.8 frontend static contract & zero CDN dependency', () => {
  const html = fs.readFileSync('reelnode-mvp.html', 'utf8');
  assert.ok(html.includes('id="btnDirectorStage"'));
  assert.ok(html.includes('id="directorStageModal"'));
  assert.ok(html.includes('canvas/mvp-director-stage.css'));
  assert.ok(html.includes('canvas/mvp-director-stage.js'));

  const js = fs.readFileSync('canvas/mvp-director-stage.js', 'utf8');
  assert.ok(!/three(\.min)?\.js|unpkg\.com|cdn\.jsdelivr/i.test(js), 'must not pull external Three.js/CDN');
  assert.ok(js.includes('localStorage'), 'must support offline localStorage demo mode');
});
