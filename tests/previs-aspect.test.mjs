/**
 * ReelNode P0-4 — previs aspect ratio end-to-end integration tests:
 *  - No 9/16 hardcoding across previsStage / previsRender / stage3dRender
 *  - aspectRatio threaded through (9:16, 16:9, 1:1, 3:4, 4:3), default 9:16
 *  - Path traversal, encoded traversal, reserved names, ext, symlink escape blocked
 *  - Node auto-binding metadata fields on references and rendered outputs
 *  - Real ffmpeg/ffprobe rendering & real file verification + HTTP /api/previs/render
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
  PREVIS_DEFAULT_ASPECT_RATIO,
  PREVIS_SUPPORTED_ASPECT_RATIOS,
  normalizePrevisAspectRatio,
  resolvePrevisDimensions,
  normalizePrevisPlan,
  compileComposition,
  buildFramingSvg,
  framingReference,
  previsVideoReference,
  validatePrevisVideoPath,
} from '../src/core/previsStage.js';
import { blockingToStage3d } from '../src/core/stage3dScene.js';
import { makeProjector, rasterizeStage3dFrame } from '../server/stage3dRender.mjs';
import {
  resolveSafePrevisPath,
  renderPrevisMp4,
  renderFramingPng,
} from '../server/previsRender.mjs';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOOPBACK = ['127', '0', '0', '1'].join('.');

const EXPECT_PLAN_DIMS = Object.freeze({
  '9:16': [360, 640],
  '16:9': [640, 360],
  '1:1': [640, 640],
  '3:4': [480, 640],
  '4:3': [640, 480],
});

const EXPECT_SVG_DIMS = Object.freeze({
  '9:16': [720, 1280],
  '16:9': [1280, 720],
  '1:1': [1280, 1280],
  '3:4': [960, 1280],
  '4:3': [1280, 960],
});

const table = (over = {}) => normalizeBlockingTable({
  sceneId: 'tangwu', segmentId: 'SEG_AR',
  coordinateSystem: {
    origin: '八仙桌中心',
    anchors: [
      { id: 'table', name: '八仙桌', x: 0, z: 0 },
      { id: 'door', name: '堂屋门', x: -2.5, z: 2 },
    ],
    entrances: [{ id: 'door_in', name: '堂屋门', x: -2.5, z: 2 }],
    fixedProps: ['八仙桌'],
  },
  camera: { id: 'cam_main', name: '主机位', x: 0, z: 6, y: 1.6, yawDeg: 180, fovDeg: 45 },
  placements: [
    { characterId: 'song_zhixia', name: '宋知夏', x: -1.1, z: 1.0, facingDeg: 90, anchorId: 'table', anchorSide: 'left', along: 0.3, posture: 'stand', task: '攥盐纸包' },
    { characterId: 'liu_changgui', name: '刘长贵', x: 0.9, z: -0.9, facingDeg: -60, anchorId: 'table', anchorSide: 'back', along: 0.6, posture: 'sit', task: '端搪瓷缸' },
  ],
  axis: { aId: 'song_zhixia', bId: 'liu_changgui' },
  movements: [{
    characterId: 'song_zhixia', name: '宋知夏',
    from: { x: -1.8, z: 1.6 }, to: { x: -1.1, z: 1.0 }, reason: '走入桌边', path: '西侧',
  }],
  ...over,
});

async function probeMedia(filePath) {
  const { stdout } = await execFileAsync('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,codec_name,nb_frames',
    '-show_entries', 'format=duration', '-of', 'json', filePath,
  ]);
  return JSON.parse(stdout);
}

test('aspectRatio normalization, defaults, inference, and invalid rejection', () => {
  assert.equal(PREVIS_DEFAULT_ASPECT_RATIO, '9:16');
  assert.deepEqual([...PREVIS_SUPPORTED_ASPECT_RATIOS], ['9:16', '16:9', '1:1', '3:4', '4:3']);

  const def = normalizePrevisAspectRatio(undefined);
  assert.equal(def.ok, true);
  assert.equal(def.aspectRatio, '9:16');
  assert.equal(def.explicit, false);

  const fullWidth = normalizePrevisAspectRatio('16：9');
  assert.equal(fullWidth.ok, true);
  assert.equal(fullWidth.aspectRatio, '16:9');
  assert.equal(fullWidth.explicit, true);

  for (const bad of ['21:9', '2.39:1', 'bogus', '0:0']) {
    const res = normalizePrevisAspectRatio(bad);
    assert.equal(res.ok, false, `expected reject for ${bad}`);
    assert.equal(res.code, 'PREVIS_ASPECT_INVALID');
    const badPlan = normalizePrevisPlan(table(), { aspectRatio: bad });
    assert.equal(badPlan.ok, false);
    assert.ok(badPlan.errors.some((e) => e.code === 'PREVIS_ASPECT_INVALID'));
    assert.throws(() => compileComposition(table(), { aspectRatio: bad }), { code: 'PREVIS_ASPECT_INVALID' });
    assert.throws(() => buildFramingSvg(table(), { aspectRatio: bad }), { code: 'PREVIS_ASPECT_INVALID' });
  }

  for (const ar of PREVIS_SUPPORTED_ASPECT_RATIOS) {
    const plan = normalizePrevisPlan(table(), { aspectRatio: ar, durationSec: 2 });
    assert.equal(plan.ok, true, JSON.stringify(plan.errors));
    assert.equal(plan.aspectRatio, ar);
    assert.deepEqual([plan.width, plan.height], EXPECT_PLAN_DIMS[ar]);
    assert.equal(plan.width % 2, 0);
    assert.equal(plan.height % 2, 0);
  }

  // single-axis override derives partner axis from aspectRatio
  const wOnly = resolvePrevisDimensions('16:9', { width: 1280 });
  assert.equal(wOnly.ok, true);
  assert.deepEqual([wOnly.width, wOnly.height], [1280, 720]);

  const hOnly = resolvePrevisDimensions('4:3', { height: 480 });
  assert.equal(hOnly.ok, true);
  assert.deepEqual([hOnly.width, hOnly.height], [640, 480]);

  // default 9:16 compatibility when omitted
  const defPlan = normalizePrevisPlan(table(), { durationSec: 2 });
  assert.equal(defPlan.aspectRatio, '9:16');
  assert.deepEqual([defPlan.width, defPlan.height], [360, 640]);

  // width+height inference when aspectRatio omitted
  assert.equal(resolvePrevisDimensions(undefined, { width: 640, height: 360 }).aspectRatio, '16:9');
  assert.equal(resolvePrevisDimensions(undefined, { width: 480, height: 640 }).aspectRatio, '3:4');
  assert.equal(resolvePrevisDimensions(undefined, { width: 640, height: 480 }).aspectRatio, '4:3');
  assert.equal(resolvePrevisDimensions(undefined, { width: 512, height: 512 }).aspectRatio, '1:1');
  assert.equal(resolvePrevisDimensions(undefined, { width: 270, height: 480 }).aspectRatio, '9:16');
});

test('composition, framing SVG, and 3D projector agree across all 5 aspect ratios', () => {
  const t = table();
  const spec = blockingToStage3d(t);
  const compByRatio = {};

  for (const ar of PREVIS_SUPPORTED_ASPECT_RATIOS) {
    const [expW, expH] = EXPECT_SVG_DIMS[ar];
    const ref = framingReference(t, { aspectRatio: ar });
    assert.equal(ref.aspectRatio, ar);
    assert.equal(ref.width, expW);
    assert.equal(ref.height, expH);
    assert.equal(ref.composition.aspectRatio, ar);
    assert.equal(ref.composition.aspect, ar);
    assert.match(ref.svg, new RegExp(`width="${expW}" height="${expH}"`));
    assert.match(ref.svg, new RegExp(`viewBox="0 0 ${expW} ${expH}"`));
    assert.match(ref.svg, new RegExp(`data-aspect-ratio="${ar}"`));
    compByRatio[ar] = ref.composition;

    // SVG horizon matches stage3d projector horizon
    const proj = makeProjector({ ...spec, aspectRatio: ar }, expW, expH);
    assert.equal(proj.aspectRatio, ar);
    const horizonMatch = ref.svg.match(/<line x1="0" y1="([\d.-]+)" x2="\d+" y2="([\d.-]+)"/);
    assert.ok(horizonMatch, `horizon line missing for ${ar}`);
    const svgHorizonY = Number(horizonMatch[1]);
    assert.ok(
      Math.abs(svgHorizonY - proj.horizonY) <= 1.0,
      `horizon mismatch for ${ar}: svg=${svgHorizonY} vs proj=${proj.horizonY}`,
    );

    // Square pixel check in rasterizer (no horizontal/vertical stretch)
    const [planW, planH] = EXPECT_PLAN_DIMS[ar];
    const planProj = makeProjector({ ...spec, aspectRatio: ar }, planW, planH);
    const depth = 5;
    const hPxPerM = planW / (2 * depth * Math.tan(planProj.hFov / 2));
    const vPxPerM = planH / (2 * depth * Math.tan(planProj.vFov / 2));
    assert.ok(Math.abs(hPxPerM - vPxPerM) / vPxPerM < 0.005, `${ar} non-square pixels ${hPxPerM} vs ${vPxPerM}`);

    // rasterizeStage3dFrame supports plan with aspectRatio only (no explicit width/height)
    const buf = rasterizeStage3dFrame(t, { aspectRatio: ar, durationSec: 2 }, 0.5);
    assert.equal(buf.length, planW * planH * 3);
    const distinct = new Set();
    for (let i = 0; i < buf.length; i += 997) distinct.add(buf.readUIntBE(i, 3));
    assert.ok(distinct.size > 16, `${ar} frame should have rich shading, got ${distinct.size}`);
  }

  // Crucial regression check: fixed hFOV means 16:9 has tighter vFOV than 9:16,
  // so the same standing person occupies a larger fraction of frame height in 16:9.
  assert.ok(
    compByRatio['16:9'].subjects[0].heightPercent > compByRatio['9:16'].subjects[0].heightPercent * 2,
    `16:9 height% (${compByRatio['16:9'].subjects[0].heightPercent}) should far exceed 9:16 (${compByRatio['9:16'].subjects[0].heightPercent})`,
  );
  // 4:3 > 1:1 > 3:4 > 9:16 vertical coverage
  assert.ok(compByRatio['16:9'].subjects[0].heightPercent > compByRatio['4:3'].subjects[0].heightPercent);
  assert.ok(compByRatio['4:3'].subjects[0].heightPercent > compByRatio['1:1'].subjects[0].heightPercent);
  assert.ok(compByRatio['1:1'].subjects[0].heightPercent > compByRatio['3:4'].subjects[0].heightPercent);
  assert.ok(compByRatio['3:4'].subjects[0].heightPercent > compByRatio['9:16'].subjects[0].heightPercent);
});

test('path security: traversal, encoding, reserved names, ext, and real symlink escape blocked', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-previs-sec-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-previs-out-'));
  try {
    const badPaths = [
      ['../escape.mp4', 'PREVIS_PATH_TRAVERSAL'],
      ['sub/../../escape.mp4', 'PREVIS_PATH_TRAVERSAL'],
      ['/tmp/a/../b.mp4', 'PREVIS_PATH_TRAVERSAL'],
      ['sub\\..\\escape.mp4', 'PREVIS_PATH_TRAVERSAL'],
      ['%2e%2e/escape.mp4', 'PREVIS_PATH_TRAVERSAL'],
      ['%252e%252e/escape.mp4', 'PREVIS_PATH_TRAVERSAL'],
      ['foo%2f..%2fbar.mp4', 'PREVIS_PATH_TRAVERSAL'],
      ['evil\0.mp4', 'PREVIS_PATH_INVALID'],
      ['evil\n.mp4', 'PREVIS_PATH_INVALID'],
      ['CON.mp4', 'PREVIS_PATH_INVALID'],
      ['NUL.mp4', 'PREVIS_PATH_INVALID'],
      ['__proto__/x.mp4', 'PREVIS_PATH_INVALID'],
      ['trailing-dot.mp4.', 'PREVIS_PATH_INVALID'],
      ['dir/', 'PREVIS_PATH_INVALID'],
      ['evil.sh', 'PREVIS_PATH_EXT_INVALID'],
      ['', 'PREVIS_PATH_INVALID'],
    ];
    for (const [p, expectedCode] of badPaths) {
      const check = validatePrevisVideoPath(p, { expectedExt: '.mp4' });
      assert.equal(check.ok, false, `expected reject for ${JSON.stringify(p)}`);
      assert.equal(check.code, expectedCode, `code mismatch for ${JSON.stringify(p)}: ${check.code}`);
      assert.throws(
        () => resolveSafePrevisPath(p, { allowedRoot: root, expectedExt: '.mp4' }),
        { code: expectedCode },
      );
      if (p) {
        assert.throws(
          () => previsVideoReference(table(), { durationSec: 2, fps: 12, frameCount: 24, aspectRatio: '16:9', width: 640, height: 360 }, { path: p }),
          { code: expectedCode },
        );
      }
    }

    // Outside allowedRoot absolute path blocked
    const outsideMp4 = path.join(outsideDir, 'outside.mp4');
    assert.throws(
      () => resolveSafePrevisPath(outsideMp4, { allowedRoot: root, expectedExt: '.mp4' }),
      { code: 'PREVIS_PATH_TRAVERSAL' },
    );
    await assert.rejects(
      renderPrevisMp4(table(), { outPath: outsideMp4, allowedRoot: root, durationSec: 1, aspectRatio: '16:9' }),
      { code: 'PREVIS_PATH_TRAVERSAL' },
    );
    assert.equal(fs.existsSync(outsideMp4), false);

    // Real symlink pointing outside allowedRoot (existing target)
    fs.writeFileSync(outsideMp4, 'secret');
    const symExisting = path.join(root, 'sym-existing.mp4');
    fs.symlinkSync(outsideMp4, symExisting);
    assert.throws(
      () => resolveSafePrevisPath(symExisting, { allowedRoot: root, expectedExt: '.mp4' }),
      { code: 'PREVIS_PATH_TRAVERSAL' },
    );
    await assert.rejects(
      renderPrevisMp4(table(), { outPath: symExisting, allowedRoot: root, durationSec: 1 }),
      { code: 'PREVIS_PATH_TRAVERSAL' },
    );
    // Symlink target must remain untouched
    assert.equal(fs.readFileSync(outsideMp4, 'utf8'), 'secret');

    // Real dangling symlink pointing outside allowedRoot
    const symDangling = path.join(root, 'sym-dangling.mp4');
    fs.symlinkSync(path.join(outsideDir, 'nonexistent.mp4'), symDangling);
    assert.throws(
      () => resolveSafePrevisPath(symDangling, { allowedRoot: root, expectedExt: '.mp4' }),
      { code: 'PREVIS_PATH_TRAVERSAL' },
    );

    // Real symlink leaf blocked even without allowedRoot
    assert.throws(
      () => resolveSafePrevisPath(symExisting, { expectedExt: '.mp4' }),
      { code: 'PREVIS_PATH_SYMLINK' },
    );

    // Valid directory target rejected
    const subDir = path.join(root, 'folder.mp4');
    fs.mkdirSync(subDir);
    assert.throws(
      () => resolveSafePrevisPath(subDir, { allowedRoot: root, expectedExt: '.mp4' }),
      { code: 'PREVIS_PATH_INVALID' },
    );

    // Wrong extension for renderFramingPng blocked
    await assert.rejects(
      renderFramingPng(table(), { outPath: path.join(root, 'frame.mp4'), allowedRoot: root }),
      { code: 'PREVIS_PATH_EXT_INVALID' },
    );

    // Traversal leaves zero .tmp files
    assert.equal(fs.readdirSync(root).some((n) => n.endsWith('.tmp.mp4')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('real render + ffprobe + auto-binding fields for all 5 aspect ratios', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-previs-ar-'));
  try {
    for (const ar of PREVIS_SUPPORTED_ASPECT_RATIOS) {
      const slug = ar.replace(':', 'x');
      const [expW, expH] = EXPECT_PLAN_DIMS[ar];
      const mp4Path = path.join(root, `SEG_${slug}-previs.mp4`);
      const pngPath = path.join(root, `SEG_${slug}-framing.png`);
      const targetNodeId = `node_shot_${slug}`;

      const rendered = await renderPrevisMp4(table(), {
        outPath: mp4Path,
        allowedRoot: root,
        aspectRatio: ar,
        durationSec: 1,
        fps: 12,
        targetNodeId,
        cameraKeyframes: [
          { t: 0, x: 0, z: 6, yawDeg: 180 },
          { t: 1, x: 0.4, z: 5.2, yawDeg: 176 },
        ],
      });
      assert.equal(rendered.ok, true, ar);
      assert.equal(rendered.aspectRatio, ar);
      assert.equal(rendered.width, expW);
      assert.equal(rendered.height, expH);
      assert.equal(rendered.probeWidth, expW);
      assert.equal(rendered.probeHeight, expH);
      assert.equal(rendered.codec, 'h264');
      assert.ok(rendered.bytes > 2000, `${ar} mp4 too small: ${rendered.bytes}`);
      assert.equal(fs.readFileSync(mp4Path).subarray(4, 8).toString('latin1'), 'ftyp');

      const probe = await probeMedia(mp4Path);
      const stream = probe.streams[0];
      assert.equal(stream.width, expW, `${ar} ffprobe width`);
      assert.equal(stream.height, expH, `${ar} ffprobe height`);
      assert.equal(stream.codec_name, 'h264');
      assert.ok(Math.abs(Number(probe.format.duration) - 1) < 0.35, `${ar} duration ${probe.format.duration}`);

      // Verify node auto-binding metadata on MP4 output
      assert.deepEqual(rendered.nodeBinding, {
        autoBind: true,
        targetNodeId,
        segmentId: 'SEG_AR',
        sceneId: 'tangwu',
        field: 'previsVideo',
        referenceType: 'previs_video',
        slot: null,
        aspectRatio: ar,
        width: expW,
        height: expH,
        bound: true,
        path: fs.realpathSync(mp4Path),
      });

      // Verify previsVideoReference carries aspectRatio + nodeBinding
      const vidRef = previsVideoReference(table(), rendered.plan, {
        path: rendered.path,
        attachmentIndex: 3,
        targetNodeId,
      });
      assert.equal(vidRef.aspectRatio, ar);
      assert.equal(vidRef.width, expW);
      assert.equal(vidRef.height, expH);
      assert.equal(vidRef.bound, true);
      assert.equal(vidRef.targetNodeId, targetNodeId);
      assert.equal(vidRef.nodeBinding.autoBind, true);
      assert.equal(vidRef.nodeBinding.slot, 3);
      assert.equal(vidRef.nodeBinding.aspectRatio, ar);
      assert.equal(vidRef.nodeBinding.path, rendered.path);

      // Real PNG framing shot + ffprobe verification
      const framing = await renderFramingPng(table(), {
        outPath: pngPath,
        allowedRoot: root,
        aspectRatio: ar,
        targetNodeId,
      });
      assert.equal(framing.ok, true);
      assert.equal(framing.aspectRatio, ar);
      assert.equal(framing.width, expW);
      assert.equal(framing.height, expH);
      assert.equal(framing.composition.aspectRatio, ar);
      assert.deepEqual([...fs.readFileSync(pngPath).subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const pngProbe = await probeMedia(pngPath);
      assert.equal(pngProbe.streams[0].width, expW);
      assert.equal(pngProbe.streams[0].height, expH);
      assert.equal(framing.nodeBinding.field, 'framingShot');
      assert.equal(framing.nodeBinding.referenceType, 'framing_shot');
      assert.equal(framing.nodeBinding.targetNodeId, targetNodeId);
      assert.equal(framing.nodeBinding.aspectRatio, ar);
      assert.equal(framing.nodeBinding.bound, true);
    }
    // No temp files left behind
    assert.equal(fs.readdirSync(root).some((n) => n.includes('.tmp.')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, LOOPBACK, () => { const a = srv.address(); srv.close(() => resolve(a.port)); });
    srv.on('error', reject);
  });
}

test('HTTP /api/previs/render threads aspectRatio through to real 16:9 MP4 and PNG', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-previs-http-'));
  const port = await getFreePort();
  const proc = spawn(process.execPath, [path.join(REPO_ROOT, 'server/index.mjs')], {
    cwd: REPO_ROOT,
    env: { ...process.env, HOST: LOOPBACK, PORT: String(port), DATA_DIR: dataDir, REELNODE_ACCESS_TOKEN: '', REELNODE_CORS_ORIGIN: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://${LOOPBACK}:${port}`;
  try {
    for (let i = 0; i < 80; i += 1) {
      try { const r = await fetch(`${base}/api/bridge/jobs?projectId=probe`); if (r.ok) break; } catch (_) {}
      await new Promise((r) => setTimeout(r, 120));
    }
    const res = await fetch(`${base}/api/previs/render`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'ar_http',
        blocking: table(),
        aspectRatio: '16:9',
        durationSec: 1,
        fps: 12,
      }),
    });
    const json = await res.json();
    assert.equal(res.status, 200, JSON.stringify(json).slice(0, 600));
    assert.equal(json.plan.aspectRatio, '16:9');
    assert.equal(json.previsVideo.width, 640);
    assert.equal(json.previsVideo.height, 360);
    const mp4Probe = await probeMedia(json.previsVideo.path);
    assert.equal(mp4Probe.streams[0].width, 640);
    assert.equal(mp4Probe.streams[0].height, 360);
    assert.equal(mp4Probe.streams[0].codec_name, 'h264');
    const pngProbe = await probeMedia(json.framing.pngPath);
    assert.equal(pngProbe.streams[0].width, 640);
    assert.equal(pngProbe.streams[0].height, 360);

    // Invalid aspectRatio rejected at HTTP boundary with 422
    const badRes = await fetch(`${base}/api/previs/render`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'ar_http',
        blocking: table(),
        aspectRatio: '99:1',
        durationSec: 1,
        fps: 12,
      }),
    });
    assert.equal(badRes.status, 422);
    const badJson = await badRes.json();
    assert.equal(badJson.error, 'PREVIS_PLAN_INVALID');
    assert.ok(badJson.errors.some((e) => e.code === 'PREVIS_ASPECT_INVALID'));
  } finally {
    proc.kill('SIGKILL');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
