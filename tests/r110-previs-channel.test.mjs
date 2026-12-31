/**
 * ReelNode R110 — previs channel: framing-shot composition compile
 * (camera-view image + screen % + colour-bound character references,
 * slot 1) + previs video (walk/camera keyframes -> real MP4 render ->
 * typed previs_video dispatch reference). Real ffmpeg, real HTTP.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import { normalizeBlockingTable } from '../src/core/blockingStage.js';
import {
  normalizePrevisPlan, samplePrevisFrame, compileComposition,
  compileCompositionDeclaration, buildFramingSvg, framingReference,
} from '../src/core/previsStage.js';
import { renderPrevisMp4, renderFramingPng } from '../server/previsRender.mjs';
import { prepareBridgeDispatchPrompt } from '../server/webBridge.mjs';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOOPBACK = ['127', '0', '0', '1'].join('.');

const table = (over = {}) => normalizeBlockingTable({
  sceneId: 'tangwu', segmentId: 'SEG1',
  coordinateSystem: {
    origin: '八仙桌中心',
    anchors: [{ id: 'table', name: '八仙桌', x: 0, z: 0 }, { id: 'door', name: '堂屋门', x: -2.5, z: 2 }],
    entrances: [{ id: 'door_in', name: '堂屋门', x: -2.5, z: 2 }],
    fixedProps: ['八仙桌'],
  },
  camera: { id: 'cam_main', name: '主机位', x: 0, z: 6, yawDeg: 180, fovDeg: 45 },
  placements: [
    { characterId: 'song_zhixia', name: '宋知夏', x: -1.5, z: 1, facingDeg: 90, anchorId: 'table', anchorSide: 'left', along: 0.3, posture: 'stand', task: '攥盐纸包' },
    { characterId: 'liu_changgui', name: '刘长贵', x: 0.8, z: -0.9, facingDeg: -60, anchorId: 'table', anchorSide: 'back', along: 0.6, posture: 'sit', task: '端搪瓷缸' },
  ],
  axis: { aId: 'song_zhixia', bId: 'liu_changgui' },
  movements: [{
    characterId: 'song_zhixia', name: '宋知夏',
    from: { x: -2.2, z: 1.8 }, to: { x: -1.5, z: 1 }, reason: '自堂屋门走入桌边', path: '绕桌西侧',
  }],
  ...over,
});

test('composition: screen % left/right, colour binding, declaration slots', () => {
  const comp = compileComposition(table());
  const [song, liu] = comp.subjects;
  assert.ok(song.inFrame && liu.inFrame, JSON.stringify(comp.subjects));
  assert.ok(song.xPercent < 50, `宋知夏应在画面左半 ${song.xPercent}`);
  assert.ok(liu.xPercent > 50, `刘长贵应在画面右半 ${liu.xPercent}`);
  assert.ok(song.heightPercent > liu.heightPercent, '站立近景应比坐姿远景高');
  assert.equal(song.color.name, '天蓝色');
  assert.equal(liu.color.name, '粉红色');
  const decl = compileCompositionDeclaration(table(), {
    composition: comp, framingSlot: 1,
    characterSlots: { 宋知夏: 2, 刘长贵: 3 },
  });
  assert.match(decl, /以\[图1\]取景截图为构图基准/);
  assert.match(decl, /天蓝色人偶=宋知夏：画面横向[\d.]+%.*采用\[图2\]的外貌服装/);
  assert.match(decl, /粉红色人偶=刘长贵.*采用\[图3\]的外貌服装/);
  assert.match(decl, /人偶本身不入画/);
  const svg = buildFramingSvg(table());
  assert.match(svg, /取景截图 SEG1/);
  assert.match(svg, /宋知夏/);
  assert.match(svg, /天蓝色人偶/);
  const ref = framingReference(table());
  assert.equal(ref.type, 'framing_shot');
  assert.ok(ref.dataUri.startsWith('data:image/svg+xml;base64,'));
});

test('plan: walk/camera keyframe sampling, invalid plans rejected', () => {
  const plan = normalizePrevisPlan(table(), {
    durationSec: 4, fps: 12,
    cameraKeyframes: [
      { t: 0, x: 0, z: 6, yawDeg: 180 },
      { t: 4, x: 0, z: 4.5, yawDeg: 180 },
    ],
  });
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  assert.equal(plan.frameCount, 48);
  assert.equal(plan.walkKeyframes.length, 1);
  const f0 = samplePrevisFrame(table(), plan, 0);
  const fMid = samplePrevisFrame(table(), plan, 2);
  const fEnd = samplePrevisFrame(table(), plan, 4);
  assert.deepEqual([f0.placements[0].x, f0.placements[0].z], [-2.2, 1.8]);
  assert.deepEqual([fEnd.placements[0].x, fEnd.placements[0].z], [-1.5, 1]);
  assert.ok(fMid.placements[0].x > -2.2 && fMid.placements[0].x < -1.5);
  assert.equal(fMid.placements[0].moving, true);
  assert.equal(fEnd.camera.z, 4.5);
  assert.ok(fMid.camera.z < 6 && fMid.camera.z > 4.5);

  const badDur = normalizePrevisPlan(table(), { durationSec: 99 });
  assert.equal(badDur.ok, false);
  assert.ok(badDur.errors.some((e) => e.code === 'PREVIS_DURATION_INVALID'));
  const badWalk = normalizePrevisPlan(table(), {
    durationSec: 4,
    walkKeyframes: [{ name: '不存在的人', from: { x: 0, z: 0 }, to: { x: 1, z: 1 } }],
  });
  assert.equal(badWalk.ok, false);
  assert.ok(badWalk.errors.some((e) => e.code === 'PREVIS_WALK_UNKNOWN'));
});

test('render: real MP4 (ffprobe duration/codec) + framing PNG magic', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r110-'));
  const mp4 = path.join(dir, 'SEG1-previs.mp4');
  const out = await renderPrevisMp4(table(), {
    outPath: mp4, durationSec: 2, fps: 12, width: 360, height: 640,
    cameraKeyframes: [{ t: 0, x: 0, z: 6, yawDeg: 180 }, { t: 2, x: 0, z: 5, yawDeg: 180 }],
  });
  assert.equal(out.ok, true);
  assert.ok(out.bytes > 5000, `mp4 too small ${out.bytes}`);
  assert.equal(out.codec, 'h264');
  assert.ok(Math.abs(out.probeDurationSec - 2) < 0.35, `probe duration ${out.probeDurationSec}`);
  const head = fs.readFileSync(mp4).subarray(4, 8).toString('latin1');
  assert.equal(head, 'ftyp');
  const { stdout } = await execFileAsync('ffprobe', [
    '-v', 'error', '-count_frames', '-select_streams', 'v:0',
    '-show_entries', 'stream=nb_read_frames,width,height', '-of', 'json', mp4,
  ]);
  const stream = JSON.parse(stdout).streams[0];
  assert.equal(stream.width, 360);
  assert.equal(stream.height, 640);
  assert.ok(Math.abs(Number(stream.nb_read_frames) - 24) <= 1, `frames ${stream.nb_read_frames}`);

  const png = path.join(dir, 'SEG1-framing.png');
  const pngOut = await renderFramingPng(table(), { outPath: png, width: 360, height: 640 });
  assert.ok(pngOut.bytes > 1000);
  assert.deepEqual([...fs.readFileSync(png).subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);

  await assert.rejects(
    renderPrevisMp4(table(), { outPath: path.join(dir, 'x.mp4'), durationSec: 99 }),
    /预演时长/,
  );
});

test('dispatch: framing slot1 + character slots + map shifted + previs_video; gates', () => {
  const payload = {
    kind: 'video',
    prompt: '宋知夏走入桌边开口，刘长贵坐着不动。',
    blocking: table(),
    referenceOrder: [
      { type: 'character', id: 'card_song', name: '宋知夏', url: 'https://example.invalid/song.png' },
      { type: 'character', id: 'card_liu', name: '刘长贵', url: 'https://example.invalid/liu.png' },
    ],
    previs: { durationSec: 8, videoPath: '/tmp/SEG1-previs.mp4' },
  };
  const out = prepareBridgeDispatchPrompt(payload, 'flow', 'mp4');
  assert.equal(out.ok, true, JSON.stringify(out).slice(0, 800));
  assert.equal(out.referenceOrder[0].type, 'framing_shot');
  assert.equal(out.referenceOrder[1].type, 'character');
  assert.equal(out.referenceOrder[2].type, 'character');
  const mapIdx = out.referenceOrder.findIndex((e) => e.type === 'blocking_map');
  assert.equal(mapIdx, 3);
  assert.match(out.finalPrompt, new RegExp(`站位俯视图见\\[图${mapIdx + 1}\\]`));
  assert.match(out.finalPrompt, /以\[图1\]取景截图为构图基准/);
  assert.match(out.finalPrompt, /天蓝色人偶=宋知夏.*采用\[图2\]/);
  const vidIdx = out.referenceOrder.findIndex((e) => e.type === 'previs_video');
  assert.equal(vidIdx, out.referenceOrder.length - 1);
  assert.equal(out.referenceOrder[vidIdx].path, '/tmp/SEG1-previs.mp4');
  assert.equal(out.referenceOrder[vidIdx].bound, true);
  assert.match(out.finalPrompt, /【预演视频·走位运镜基准】/);
  assert.match(out.finalPrompt, /本身不入画/);
  assert.equal(out.previs.framing.slot, 1);
  assert.equal(out.previs.video.slot, vidIdx + 1);
  assert.equal(out.blocking.mapSlot, mapIdx + 1);

  const noVideo = prepareBridgeDispatchPrompt(
    { ...payload, previs: { durationSec: 8, video: true } }, 'flow', 'mp4');
  assert.equal(noVideo.ok, false);
  assert.equal(noVideo.code, 'PREVIS_VIDEO_MISSING');

  const noBlocking = prepareBridgeDispatchPrompt(
    { kind: 'video', prompt: 'x', previs: true }, 'flow', 'mp4');
  assert.equal(noBlocking.ok, false);
  assert.equal(noBlocking.code, 'PREVIS_BLOCKING_REQUIRED');

  const framingOnly = prepareBridgeDispatchPrompt(
    { ...payload, previs: { durationSec: 8 } }, 'flow', 'mp4');
  assert.equal(framingOnly.ok, true, JSON.stringify(framingOnly).slice(0, 500));
  assert.equal(framingOnly.previs.video, null);
  assert.equal(framingOnly.referenceOrder[0].type, 'framing_shot');
});

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, LOOPBACK, () => { const a = srv.address(); srv.close(() => resolve(a.port)); });
    srv.on('error', reject);
  });
}

test('HTTP: /api/previs/framing + /api/previs/render + dispatch with rendered path', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r110-http-'));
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
    const framing = await post('/api/previs/framing', { blocking: table() });
    assert.equal(framing.status, 200, JSON.stringify(framing.json).slice(0, 500));
    assert.equal(framing.json.composition.subjects.length, 2);
    assert.match(framing.json.declaration, /取景构图/);
    assert.ok(framing.json.dataUri.startsWith('data:image/svg+xml'));

    const noBlocking = await post('/api/previs/render', { projectId: 'r110' });
    assert.equal(noBlocking.status, 422);
    assert.equal(noBlocking.json.error, 'PREVIS_BLOCKING_REQUIRED');

    const rendered = await post('/api/previs/render', {
      projectId: 'r110', blocking: table(), durationSec: 2, fps: 12,
    });
    assert.equal(rendered.status, 200, JSON.stringify(rendered.json).slice(0, 700));
    assert.ok(fs.existsSync(rendered.json.previsVideo.path));
    assert.ok(fs.existsSync(rendered.json.framing.pngPath));
    assert.equal(rendered.json.previsVideo.codec, 'h264');
    assert.ok(Math.abs(rendered.json.previsVideo.probeDurationSec - 2) < 0.35);

    const disp = await post('/api/bridge/dispatch', {
      projectId: 'r110', targetId: 'seg1_video', kind: 'video',
      prompt: '宋知夏走入桌边开口，刘长贵坐着不动。',
      blocking: table(),
      previs: { durationSec: 2, videoPath: rendered.json.previsVideo.path },
    });
    assert.equal(disp.json.ok, true, JSON.stringify(disp.json).slice(0, 700));
    assert.equal(disp.json.referenceOrder[0].type, 'framing_shot');
    assert.ok(disp.json.referenceOrder.some((e) => e.type === 'previs_video' && e.bound));
    assert.match(disp.json.finalPrompt, /【取景构图·首帧基准】/);
    assert.match(disp.json.finalPrompt, /【预演视频·走位运镜基准】/);
    assert.equal(disp.json.previs.video.path, rendered.json.previsVideo.path);
    assert.equal(disp.json.job.previs.video.path, rendered.json.previsVideo.path);
  } finally {
    proc.kill('SIGKILL');
  }
});
