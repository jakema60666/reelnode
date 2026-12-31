/**
 * ReelNode R111 — previs P1: preset library (30 action / 13 camera /
 * 3 formation, editable keyframes, dolly-zoom inverse FOV), walkTo with
 * distance-locked gait, image-to-staging draft behind human confirmation,
 * true 3D stage spec <-> blocking roundtrip, 3D-rendered previs MP4.
 * Real ffmpeg, real HTTP.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { normalizeBlockingTable, validateBlocking } from '../src/core/blockingStage.js';
import { normalizePrevisPlan, samplePrevisFrame } from '../src/core/previsStage.js';
import {
  listPrevisPresets, applyActionPreset, applyCameraPreset, applyFormationPreset,
  walkTo, dollyZoomFov, gaitPhaseAt, ACTION_PRESETS, CAMERA_PRESETS, FORMATION_PRESETS,
} from '../src/core/previsPresets.js';
import { buildVisionPrompt, stageDraftFromVision, confirmStageDraft } from '../src/core/stageDraftFromImage.js';
import { blockingToStage3d, stageEditsToBlocking, sampleStage3dAt } from '../src/core/stage3dScene.js';
import { renderPrevisMp4, renderFramingPng } from '../server/previsRender.mjs';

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

test('presets: 30/13/3 counts, action beats -> editable keyframes, pose sampling', () => {
  assert.equal(ACTION_PRESETS.length, 30);
  assert.equal(CAMERA_PRESETS.length, 13);
  assert.equal(FORMATION_PRESETS.length, 3);
  const cats = new Set(ACTION_PRESETS.map((a) => a.category));
  assert.deepEqual([...cats].sort(), ['combat', 'dialogue', 'move', 'posture']);
  for (const a of ACTION_PRESETS) assert.ok(a.beats.length >= 3, `${a.id} 节拍表`);
  assert.deepEqual(listPrevisPresets().counts, { actions: 30, cameras: 13, formations: 3 });

  const applied = applyActionPreset(table(), {
    presetId: 'act_talk_argue', characterId: 'song_zhixia', startSec: 1, durationSec: 3,
  });
  assert.equal(applied.ok, true, JSON.stringify(applied.errors));
  assert.ok(applied.actionKeyframes.length >= 4);
  assert.ok(applied.actionKeyframes.every((k) => k.editable && k.t >= 1 && k.t <= 4));
  const plan = normalizePrevisPlan(table(), { durationSec: 5, actionKeyframes: applied.actionKeyframes });
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  const mid = samplePrevisFrame(table(), plan, 1.9);
  assert.equal(mid.placements[0].actionPresetId, 'act_talk_argue');
  assert.ok(mid.placements[0].pose.gesture > 0.7, `争执手势应抬起 ${JSON.stringify(mid.placements[0].pose)}`);
  assert.ok(mid.placements[0].pose.lean > 8);
  const bad = applyActionPreset(table(), { presetId: 'nope' });
  assert.equal(bad.ok, false);
  const badPlan = normalizePrevisPlan(table(), {
    durationSec: 4,
    actionKeyframes: [{ characterId: 'ghost', t: 0, pose: {} }],
  });
  assert.equal(badPlan.ok, false);
  assert.match(badPlan.errors[0].code, /PREVIS_ACTION_UNKNOWN/);
});

test('camera presets: dolly-zoom inverse FOV keeps subject size, orbit/pan keys', () => {
  // subject angular size ~ tan(fov/2)/dist constant
  const fov2 = dollyZoomFov(45, 6, 3.9);
  const size1 = Math.tan((45 * Math.PI) / 360) / 6;
  const size2 = Math.tan((fov2 * Math.PI) / 360) / 3.9;
  assert.ok(Math.abs(size1 - size2) / size1 < 0.02, `主体大小守恒 ${size1} vs ${size2}`);

  const dz = applyCameraPreset(table(), { presetId: 'cam_dolly_zoom', subjectId: 'song_zhixia', durationSec: 6 });
  assert.equal(dz.ok, true);
  assert.equal(dz.cameraKeyframes.length, 2);
  assert.ok(dz.cameraKeyframes[1].fovDeg < dz.cameraKeyframes[0].fovDeg, '推进时 fov 应收窄');
  const d0 = Math.hypot(dz.cameraKeyframes[0].x - dz.subject.x, dz.cameraKeyframes[0].z - dz.subject.z);
  const d1 = Math.hypot(dz.cameraKeyframes[1].x - dz.subject.x, dz.cameraKeyframes[1].z - dz.subject.z);
  assert.ok(d1 < d0, '机位应推进');
  const s0 = Math.tan((dz.cameraKeyframes[0].fovDeg * Math.PI) / 360) / d0;
  const s1 = Math.tan((dz.cameraKeyframes[1].fovDeg * Math.PI) / 360) / d1;
  assert.ok(Math.abs(s0 - s1) / s0 < 0.03);

  for (const preset of CAMERA_PRESETS) {
    const r = applyCameraPreset(table(), { presetId: preset.id, durationSec: 4 });
    assert.equal(r.ok, true, preset.id);
    assert.ok(r.cameraKeyframes.length >= 2, preset.id);
    assert.ok(r.cameraKeyframes.every((k) => k.editable && Number.isFinite(k.x) && Number.isFinite(k.fovDeg)), preset.id);
  }
  const orbit = applyCameraPreset(table(), { presetId: 'cam_orbit', orbitDeg: 90, durationSec: 8 });
  assert.equal(orbit.cameraKeyframes.length, 5);
});

test('formation presets: 2-24 people, spacing, circle facing centre', () => {
  const row = applyFormationPreset(table(), { presetId: 'form_single_row', count: 6, spacingM: 0.9 });
  assert.equal(row.ok, true);
  assert.equal(row.placements.length, 6);
  assert.equal(row.placements[0].name, '宋知夏');
  assert.ok(Math.abs((row.placements[1].x - row.placements[0].x) - 0.9) < 0.01);
  const circle = applyFormationPreset(table(), { presetId: 'form_circle', count: 24 });
  assert.equal(circle.placements.length, 24);
  const clamped = applyFormationPreset(table(), { presetId: 'form_circle', count: 99 });
  assert.equal(clamped.placements.length, 24);
  const stag = applyFormationPreset(table(), { presetId: 'form_staggered', count: 5 });
  assert.equal(stag.placements.length, 5);
  assert.ok(stag.placements[1].z > stag.placements[0].z, '交错双排后排更靠机位侧');
});

test('walkTo: duration from distance/speed, gait phase locked to distance', () => {
  const walk = walkTo(table(), { characterId: 'song_zhixia', to: { x: 1.2, z: 1 }, startSec: 0 });
  assert.equal(walk.ok, true, JSON.stringify(walk.errors));
  assert.equal(walk.distanceM, 2.7);
  assert.equal(walk.durationSec, 2); // 2.7 / 1.35
  assert.equal(walk.running, false);
  assert.equal(walk.gait.phaseLockedToDistance, true);
  const run = walkTo(table(), { characterId: 'song_zhixia', to: { x: 1.2, z: 1 }, speedMps: 3 });
  assert.equal(run.running, true);
  assert.equal(run.actionPresetId, 'act_run_chase');
  assert.equal(gaitPhaseAt(0), 0);
  assert.equal(gaitPhaseAt(0.72), 0);
  assert.ok(Math.abs(gaitPhaseAt(0.36) - 0.5) < 0.01);
  // sampled gait advances with travelled distance, not wall time alone
  const plan = normalizePrevisPlan(table(), { durationSec: 3, walkKeyframes: [walk.walkKeyframe] });
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  const fMid = samplePrevisFrame(table(), plan, 1);
  assert.equal(fMid.placements[0].moving, true);
  assert.ok(fMid.placements[0].travelledM > 1 && fMid.placements[0].travelledM < 1.7);
  assert.equal(fMid.placements[0].gaitPhase, gaitPhaseAt(fMid.placements[0].travelledM));
  const fEnd = samplePrevisFrame(table(), plan, 3);
  assert.deepEqual([fEnd.placements[0].x, fEnd.placements[0].z], [1.2, 1]);
});

test('image staging draft: vision JSON -> draft gates, pending until confirmed', () => {
  const prompt = buildVisionPrompt({ cast: ['宋知夏', '刘长贵'], requirement: '堂屋对峙' });
  assert.match(prompt, /宋知夏/);
  assert.match(prompt, /只输出 JSON/);
  const vision = {
    anchors: [{ id: 'table', name: '八仙桌', x: 0, z: 0 }, { id: 'door', name: '堂屋门', x: -2.5, z: 2 }],
    actors: [
      { name: '宋知夏', x: -1.5, z: 1, facingDeg: 90, anchorId: 'table', anchorSide: 'left', along: 0.3, posture: 'stand', task: '攥盐纸包' },
      { name: '刘长贵', x: 0.8, z: -0.9, facingDeg: -60, anchorId: 'table', anchorSide: 'back', along: 0.6, posture: 'sit', task: '端搪瓷缸' },
    ],
    camera: { x: 0, z: 6, y: 1.6, yawDeg: 180, fovDeg: 45 },
  };
  const draft = stageDraftFromVision(JSON.stringify(vision), {
    segmentId: 'SEG1', sceneId: 'tangwu', referenceImages: ['ref1.png', 'ref2.png'],
  });
  assert.equal(draft.ok, true, JSON.stringify(draft.errors));
  assert.equal(draft.status, 'draft_pending_confirmation');
  assert.equal(draft.productionEligible, false, '草案确认前不进生产门');
  assert.match(draft.declaration, /宋知夏/);
  assert.match(draft.topDownSvg, /<svg/);
  const confirmed = confirmStageDraft(draft, { confirmedBy: 'human' });
  assert.equal(confirmed.ok, true, JSON.stringify(confirmed.errors));
  assert.equal(confirmed.productionEligible, true);
  const gate = validateBlocking({
    scenes: [{ sceneId: 'tangwu', blocking: confirmed.blocking }],
    shots: [{ shotId: 's1', sceneId: 'tangwu', characters: ['宋知夏', '刘长贵'] }],
    segments: [{ segmentId: 'SEG1', sceneId: 'tangwu', blocking: confirmed.blocking, shotIds: ['s1'] }],
    production: true,
  });
  assert.equal(gate.ok, true, JSON.stringify(gate.issues));

  const bad = stageDraftFromVision('不是 JSON', {});
  assert.equal(bad.ok, false);
  const tooMany = stageDraftFromVision(vision, { referenceImages: ['1', '2', '3', '4', '5'] });
  assert.equal(tooMany.ok, false);
  assert.match(tooMany.errors[0].code, /TOO_MANY_REFS/);
  const noAnchors = stageDraftFromVision({ actors: vision.actors }, {});
  assert.equal(noAnchors.ok, false);
});

test('3D stage spec <-> blocking roundtrip, drag writeback preserves binding', () => {
  const spec = blockingToStage3d(table(), { durationSec: 8 });
  assert.equal(spec.actors.length, 2);
  assert.equal(spec.actors[0].colorName, '天蓝色');
  assert.equal(spec.props.length, 2);
  assert.equal(spec.entrances.length, 1);
  assert.equal(spec.camera.fovDeg, 45);
  const edited = stageEditsToBlocking(table(), [{ id: 'song_zhixia', x: -0.6, z: 0.4 }], { x: 0.5, z: 5.2, yawDeg: 172 });
  const song = edited.placements.find((p) => p.characterId === 'song_zhixia');
  assert.deepEqual([song.x, song.z], [-0.6, 0.4]);
  assert.equal(song.anchorId, 'table', '拖拽不丢锚绑定');
  assert.equal(song.task, '攥盐纸包');
  assert.equal(edited.camera.x, 0.5);
  const spec2 = blockingToStage3d(edited);
  assert.equal(spec2.actors[0].position.x, -0.6);
  // timeline sample carries pose + gait into the 3D spec
  const walk = walkTo(table(), { characterId: 'song_zhixia', to: { x: 0.5, z: 1 } });
  const act = applyActionPreset(table(), { presetId: 'act_walk_in', characterId: 'song_zhixia', durationSec: walk.durationSec });
  const plan = normalizePrevisPlan(table(), {
    durationSec: 4, walkKeyframes: [walk.walkKeyframe], actionKeyframes: act.actionKeyframes,
  });
  const sampled = sampleStage3dAt(table(), plan, 1);
  assert.equal(sampled.actors[0].moving, true);
  assert.ok(sampled.actors[0].position.x > -1.5);
  assert.ok(Number.isFinite(sampled.actors[0].gaitPhase));
});

test('3D render: previs MP4 + framing PNG from stage renderer', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r111-'));
  const walk = walkTo(table(), { characterId: 'song_zhixia', to: { x: 0.2, z: 0.6 } });
  const act = applyActionPreset(table(), { presetId: 'act_talk_argue', characterId: 'song_zhixia', startSec: walk.endSec, durationSec: 2 });
  const cam = applyCameraPreset(table(), { presetId: 'cam_dolly_zoom', subjectId: 'song_zhixia', durationSec: 4 });
  const mp4 = path.join(dir, 'SEG1-previs-3d.mp4');
  const rendered = await renderPrevisMp4(table(), {
    outPath: mp4, durationSec: 4, fps: 12, width: 360, height: 640,
    walkKeyframes: [walk.walkKeyframe],
    actionKeyframes: act.actionKeyframes,
    cameraKeyframes: cam.cameraKeyframes,
  });
  assert.equal(rendered.codec, 'h264');
  assert.ok(Math.abs(rendered.probeDurationSec - 4) < 0.35);
  assert.ok(rendered.bytes > 8000, `MP4 应有真实画面内容 ${rendered.bytes}`);
  const png = path.join(dir, 'SEG1-framing-3d.png');
  const framing = await renderFramingPng(table(), { outPath: png, width: 540, height: 960 });
  const head = fs.readFileSync(png).subarray(0, 8);
  assert.deepEqual([...head], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(framing.bytes > 4000);
});

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, LOOPBACK, () => { const a = srv.address(); srv.close(() => resolve(a.port)); });
    srv.on('error', reject);
  });
}

test('HTTP: presets / apply / stage-draft / stage3d / vendor three', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r111-http-'));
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
      try { const r = await fetch(`${base}/api/bridge/jobs?projectId=probe`); if (r.ok) break; } catch (_) {}
      await new Promise((r) => setTimeout(r, 120));
    }
    const presets = await (await fetch(`${base}/api/previs/presets`)).json();
    assert.deepEqual(presets.counts, { actions: 30, cameras: 13, formations: 3 });

    const applied = await post('/api/previs/apply-preset', {
      kind: 'camera', presetId: 'cam_dolly_zoom', blocking: table(), subjectId: 'song_zhixia', durationSec: 4,
    });
    assert.equal(applied.status, 200, JSON.stringify(applied.json).slice(0, 400));
    assert.ok(applied.json.cameraKeyframes[1].fovDeg < applied.json.cameraKeyframes[0].fovDeg);

    const walk = await post('/api/previs/apply-preset', {
      kind: 'walkto', blocking: table(), characterId: 'song_zhixia', to: { x: 1.2, z: 1 },
    });
    assert.equal(walk.json.durationSec, 2);

    const promptOnly = await post('/api/previs/stage-draft', { cast: ['宋知夏'] });
    assert.equal(promptOnly.json.status, 'awaiting_vision');
    assert.match(promptOnly.json.prompt, /只输出 JSON/);

    const draft = await post('/api/previs/stage-draft', {
      segmentId: 'SEG1', sceneId: 'tangwu',
      vision: {
        anchors: [{ id: 'table', name: '八仙桌', x: 0, z: 0 }],
        actors: [
          { name: '宋知夏', x: -1.5, z: 1, facingDeg: 90, anchorId: 'table', anchorSide: 'left', along: 0.3, posture: 'stand', task: '攥盐纸包' },
          { name: '刘长贵', x: 0.8, z: -0.9, facingDeg: -60, anchorId: 'table', anchorSide: 'back', along: 0.6, posture: 'sit', task: '端搪瓷缸' },
        ],
        camera: { x: 0, z: 6, y: 1.6, yawDeg: 180, fovDeg: 45 },
      },
    });
    assert.equal(draft.status, 200, JSON.stringify(draft.json).slice(0, 500));
    assert.equal(draft.json.productionEligible, false);
    const confirmed = await post('/api/previs/stage-draft/confirm', { draft: draft.json, confirmedBy: 'human' });
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.json).slice(0, 400));
    assert.equal(confirmed.json.productionEligible, true);

    const stage = await post('/api/previs/stage3d', { blocking: table() });
    assert.equal(stage.json.stage3d.actors.length, 2);
    const edited = await post('/api/previs/stage3d', {
      blocking: table(), edits: [{ id: 'song_zhixia', x: -0.6, z: 0.4 }],
    });
    assert.equal(edited.json.blocking.placements[0].x, -0.6);
    assert.equal(edited.json.stage3d.actors[0].position.x, -0.6);

    const three = await fetch(`${base}/vendor/three.module.js`);
    assert.equal(three.status, 200);
    const threeText = await three.text();
    assert.match(threeText, /Three\.js|REVISION/);
    assert.ok(threeText.length > 100000);
  } finally {
    proc.kill('SIGKILL');
  }
});
