import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  createOrder,
  acceptResult,
  finishOrder,
  findOrderTask,
} from '../src/core/orderPipeline.js';
import { normalizeBlockingTable } from '../src/core/blockingStage.js';

const LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.');
const SERVER_PATH = fileURLToPath(new URL('../server/index.mjs', import.meta.url));
const FULL_QC = Object.freeze({
  transcriptChecked: true,
  framesChecked: true,
  continuityChecked: true,
});

function makeTempDir(prefix = 'reelnode-order-previs-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, LOOPBACK_IPV4, () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

async function startServer(dataDir, token = 'order-previs-token') {
  const port = await getFreePort();
  let stdout = '';
  let stderr = '';
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: {
      ...process.env,
      HOST: LOOPBACK_IPV4,
      PORT: String(port),
      DATA_DIR: dataDir,
      REELNODE_ACCESS_TOKEN: token,
      GEMINI_API_KEY: '',
      OPENAI_API_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`Server start timeout. stdout=${stdout} stderr=${stderr}`));
    }, 10000);
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
      if (stdout.includes('listening on')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early (${code}). stdout=${stdout} stderr=${stderr}`));
    });
  });

  const baseUrl = `http://${LOOPBACK_IPV4}:${port}`;
  const req = async (method, urlPath, body = undefined, extraHeaders = {}) => {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...extraHeaders,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* ignore */ }
    return { status: res.status, headers: res.headers, text, json };
  };

  const stop = () => new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 2000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });

  return { baseUrl, req, stop };
}

function makeBlockingTable(segmentId = 'SEG1') {
  return normalizeBlockingTable({
    sceneId: 'tangwu',
    segmentId,
    coordinateSystem: {
      origin: '八仙桌中心',
      anchors: [
        { id: 'table', name: '八仙桌', x: 0, z: 0 },
        { id: 'door', name: '堂屋门', x: -2.5, z: 2 },
      ],
      entrances: [{ id: 'door_in', name: '堂屋门', x: -2.5, z: 2 }],
      fixedProps: ['八仙桌'],
    },
    camera: { id: 'cam_main', name: '主机位', x: 0, z: 6, yawDeg: 180, fovDeg: 45 },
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
    movements: [{
      characterId: 'song_zhixia',
      name: '宋知夏',
      from: { x: -2.2, z: 1.8 },
      to: { x: -1.5, z: 1 },
      reason: '自堂屋门走入桌边',
      path: '绕桌西侧',
    }],
  });
}

function makeSampleShots() {
  return [
    {
      scene: '堂屋',
      shotSize: '中景',
      subject: '宋知夏',
      action: '攥盐纸包走入桌边',
      camera: '缓推',
      dialogue: '先把账算清。',
      dialogueVerbatim: '先把账算清。',
    },
    {
      scene: '堂屋',
      shotSize: '近景',
      subject: '刘长贵',
      action: '端搪瓷缸抬眼看她',
      camera: '固定',
      dialogue: '急什么？',
      dialogueVerbatim: '急什么？',
    },
  ];
}

function makeTinyMp4(filePath, durationSec = 0.6, color = 'blue') {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  execFileSync('ffmpeg', [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `color=c=${color}:s=180x320:r=12:d=${durationSec}`,
    '-f', 'lavfi', '-i', `anullsrc=r=44100:cl=mono:d=${durationSec}`,
    '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    '-movflags', '+faststart', filePath,
  ], { timeout: 20000 });
  return filePath;
}

function makeTinyPng(filePath, width = 180, height = 120) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  execFileSync('ffmpeg', [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `color=c=white:s=${width}x${height}:d=1`,
    '-frames:v', '1', filePath,
  ], { timeout: 20000 });
  return filePath;
}

function hasFtyp(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(12);
    const n = fs.readSync(fd, buf, 0, 12, 0);
    return n >= 8 && buf.subarray(4, 8).toString('ascii') === 'ftyp';
  } finally {
    fs.closeSync(fd);
  }
}

function probeVideo(filePath) {
  const out = execFileSync('ffprobe', [
    '-v', 'error',
    '-show_entries', 'stream=codec_type,codec_name,width,height:format=duration',
    '-of', 'json', filePath,
  ], { encoding: 'utf-8', timeout: 8000 });
  const parsed = JSON.parse(out);
  const v = (parsed.streams || []).find((s) => s.codec_type === 'video');
  return {
    durationSec: Number(parsed.format?.duration || 0),
    codec: v?.codec_name || null,
    width: v?.width || 0,
    height: v?.height || 0,
  };
}

test('core: production createOrder generates previs+sketch+video, typed refs, hard blocks missing input', () => {
  const plain = createOrder({
    id: 'plain-1',
    segments: [{ id: 'SEG1', firstFrame: 'a.png', shots: [{ action: '走', dialogue: '好', dialogueVerbatim: '好' }] }],
  });
  assert.equal(plain.ok, true);
  assert.equal(plain.order.mode, 'standard');
  assert.equal(plain.order.tasks.length, 1);
  assert.equal(plain.order.tasks[0].type, 'video');
  assert.equal(plain.order.tasks[0].references, undefined);
  assert.equal(plain.order.tasks[0].dispatch, undefined);

  const missingProd = createOrder({
    id: 'prod-missing',
    mode: 'production',
    segments: [{ id: 'SEG1', seamMode: 'hardcut', shots: [] }],
  });
  assert.equal(missingProd.ok, false);
  assert.equal(missingProd.code, 'PREVIS_SKETCH_INPUT_MISSING');
  assert.ok(missingProd.errors.length >= 2);

  // Non-production opt-in without inputs warns instead of hard-blocking
  const optInWarn = createOrder({
    id: 'optin-warn',
    segments: [{ id: 'SEG1', seamMode: 'hardcut', previs: true, sketch: true, shots: [] }],
  });
  assert.equal(optInWarn.ok, true);
  assert.equal(optInWarn.order.tasks.length, 3);
  assert.ok(optInWarn.warnings.length >= 2);

  const prod = createOrder({
    id: 'prod-ok',
    production: true,
    characters: [
      { id: 'song', name: '宋知夏', voiceId: 'voice-song' },
      { id: 'liu', name: '刘长贵', voiceId: 'voice-liu' },
    ],
    segments: [{
      id: 'SEG1',
      seamMode: 'hardcut',
      blocking: makeBlockingTable('SEG1'),
      previs: { durationSec: 2, fps: 12, width: 180, height: 320 },
      shots: makeSampleShots(),
      referenceImages: ['宋知夏', { name: '刘长贵' }],
    }],
  });
  assert.equal(prod.ok, true);
  assert.equal(prod.order.mode, 'production');
  assert.deepEqual(
    prod.order.tasks.map((t) => t.id || t.segmentId),
    ['SEG1:previs', 'SEG1:sketch', 'SEG1'],
  );
  assert.deepEqual(prod.order.tasks.map((t) => t.type), ['previs', 'sketch', 'video']);

  const [previsTask, sketchTask, videoTask] = prod.order.tasks;
  assert.equal(previsTask.status, 'pending');
  assert.equal(previsTask.kind, 'previs_video');
  assert.equal(previsTask.expectedArtifact.ext, '.mp4');
  assert.equal(previsTask.renderInput.durationSec, 2);
  assert.equal(sketchTask.status, 'pending');
  assert.equal(sketchTask.kind, 'sketch_storyboard');
  assert.equal(sketchTask.expectedArtifact.ext, '.svg');
  assert.deepEqual(sketchTask.renderInput.references, [{ name: '宋知夏' }, { name: '刘长贵' }]);

  assert.equal(videoTask.references.length, 2);
  assert.equal(videoTask.references[0].type, 'previs_video');
  assert.equal(videoTask.references[0].bound, false);
  assert.match(videoTask.references[0].declaration, /预演视频/);
  assert.equal(videoTask.references[1].type, 'storyboard');
  assert.equal(videoTask.references[1].role, 'sketch_storyboard');
  assert.equal(videoTask.references[1].bound, false);
  assert.match(videoTask.references[1].declaration, /素描故事板/);
  assert.deepEqual(videoTask.referenceOrder, videoTask.references);
  assert.deepEqual(videoTask.dependsOn, ['SEG1:previs', 'SEG1:sketch']);
  assert.deepEqual(videoTask.dispatch.blockedBy, ['SEG1:previs', 'SEG1:sketch']);
  assert.equal(videoTask.dispatch.ready, false);

  // Pre-bound paths stay status='bound' (not done) until verified
  const prebound = createOrder({
    id: 'prod-prebound',
    mode: 'production',
    segments: [{
      id: 'SEG1',
      seamMode: 'hardcut',
      previsVideoPath: 'previs/SEG1-previs.mp4',
      sketchPath: 'storyboard/SEG1-sketch.svg',
      shots: [],
    }],
  });
  assert.equal(prebound.ok, true);
  assert.equal(prebound.order.tasks[0].status, 'bound');
  assert.equal(prebound.order.tasks[1].status, 'bound');
  assert.equal(prebound.order.tasks[2].references[0].bound, true);
  assert.equal(prebound.order.tasks[2].references[0].path, 'previs/SEG1-previs.mp4');
  assert.deepEqual(prebound.order.tasks[2].dispatch.blockedBy, ['SEG1:previs', 'SEG1:sketch']);

  // >6 shots: sketch splits into per-page tasks + typed refs, no page dropped
  const sevenShots = Array.from({ length: 7 }, (_, i) => ({
    scene: '堂屋', shotSize: '中景', subject: '宋知夏',
    action: `动作${i + 1}`, camera: '固定',
    dialogue: `第${i + 1}句。`, dialogueVerbatim: `第${i + 1}句。`,
  }));
  const multi = createOrder({
    id: 'prod-multipage',
    mode: 'production',
    previs: { durationSec: 2, fps: 12 },
    voiceId: 'voice-song',
    segments: [{
      id: 'SEG1', seamMode: 'hardcut',
      blocking: makeBlockingTable('SEG1'),
      shots: sevenShots,
    }],
  });
  assert.equal(multi.ok, true, JSON.stringify(multi));
  assert.deepEqual(
    multi.order.tasks.map((t) => t.id || t.segmentId),
    ['SEG1:previs', 'SEG1:sketch', 'SEG1:sketch:p2', 'SEG1'],
  );
  assert.equal(multi.order.tasks[0].renderInput.durationSec, 2, 'pkg.previs fields propagate');
  const multiVideo = multi.order.tasks[3];
  assert.equal(multiVideo.references.length, 3);
  assert.equal(multiVideo.references[2].taskId, 'SEG1:sketch:p2');
  assert.equal(multiVideo.references[2].pageIndex, 1);
  assert.deepEqual(multiVideo.dispatch.blockedBy, ['SEG1:previs', 'SEG1:sketch', 'SEG1:sketch:p2']);
});

test('core: exact task lookup, artifactMeta contract, dependency gate, and dispatch sync', () => {
  const { order } = createOrder({
    id: 'prod-core-2',
    mode: 'production',
    voiceId: 'voice-song',
    segments: [{
      id: 'SEG1',
      seamMode: 'hardcut',
      blocking: makeBlockingTable('SEG1'),
      previs: { durationSec: 2, fps: 12, width: 180, height: 320 },
      shots: makeSampleShots(),
    }],
  });

  // Lookup by segmentId hits video task, never previs/sketch
  assert.equal(findOrderTask(order, 'SEG1').type, 'video');
  assert.equal(findOrderTask(order, 'SEG1:previs').type, 'previs');
  assert.equal(findOrderTask(order, 'SEG1:sketch').type, 'sketch');

  // Video blocked in production while deps not done
  const blockedVideo = acceptResult(order, 'SEG1', 'media/seg1.mp4');
  assert.equal(blockedVideo.ok, false);
  assert.equal(blockedVideo.code, 'PREVIS_SKETCH_MISSING');
  assert.equal(order.tasks[0].status, 'pending');
  assert.equal(order.tasks[2].status, 'pending');

  // Previs rejects missing meta, wrong extension, invalid media
  assert.equal(acceptResult(order, 'SEG1:previs', 'previs/SEG1.svg', {
    artifactMeta: { exists: true, bytes: 100, ftyp: true, durationSec: 1, format: 'mp4' },
  }).code, 'ARTIFACT_INVALID');
  assert.equal(acceptResult(order, 'SEG1:previs', 'previs/SEG1.mp4').code, 'ARTIFACT_VERIFICATION_REQUIRED');
  assert.equal(acceptResult(order, 'SEG1:previs', 'previs/SEG1.mp4', {
    artifactMeta: { exists: true, bytes: 100, ftyp: false, durationSec: 1, format: 'mp4' },
  }).code, 'ARTIFACT_INVALID_MEDIA');
  assert.equal(acceptResult(order, 'SEG1:sketch', 'storyboard/SEG1.mp4', {
    artifactMeta: { exists: true, bytes: 100, format: 'svg' },
  }).code, 'ARTIFACT_INVALID');
  assert.equal(acceptResult(order, 'SEG1:sketch', 'storyboard/SEG1.png', {
    artifactMeta: { exists: true, bytes: 100, format: 'svg', width: 100, height: 100 },
  }).code, 'ARTIFACT_INVALID_MEDIA');

  // Valid previs + sketch backfill syncs all three ref copies and clears blockedBy
  const okPrevis = acceptResult(order, 'SEG1:previs', 'previs/SEG1-previs.mp4', {
    artifactMeta: { exists: true, bytes: 5000, ftyp: true, durationSec: 2, format: 'mp4' },
  });
  assert.equal(okPrevis.ok, true);
  const videoAfterP = findOrderTask(order, 'SEG1');
  assert.equal(videoAfterP.references[0].bound, true);
  assert.equal(videoAfterP.references[0].path, 'previs/SEG1-previs.mp4');
  assert.equal(videoAfterP.referenceOrder[0].path, 'previs/SEG1-previs.mp4');
  assert.equal(videoAfterP.dispatch.references[0].path, 'previs/SEG1-previs.mp4');
  assert.equal(videoAfterP.dispatch.referenceOrder[0].path, 'previs/SEG1-previs.mp4');
  assert.deepEqual(videoAfterP.dispatch.blockedBy, ['SEG1:sketch']);
  assert.equal(videoAfterP.dispatch.ready, false);

  const okSketch = acceptResult(order, 'SEG1:sketch', 'storyboard/SEG1-sketch.svg', {
    artifactMeta: { exists: true, bytes: 2000, format: 'svg', width: 1600, height: 900 },
  });
  assert.equal(okSketch.ok, true);
  assert.equal(videoAfterP.references[1].bound, true);
  assert.equal(videoAfterP.references[1].path, 'storyboard/SEG1-sketch.svg');
  assert.deepEqual(videoAfterP.dispatch.blockedBy, []);
  assert.equal(videoAfterP.dispatch.ready, true);

  const okVideo = acceptResult(order, 'SEG1', 'media/seg1.mp4');
  assert.equal(okVideo.ok, true);
  assert.equal(order.status, 'qc');

  // Hand-crafted production order missing previs/sketch tasks blocked at finishOrder
  const fakeProd = {
    id: 'fake-prod',
    mode: 'production',
    status: 'qc',
    tasks: [{ type: 'video', segmentId: 'SEG1', status: 'done', artifact: 'a.mp4' }],
  };
  assert.equal(finishOrder(fakeProd, FULL_QC, { exists: true, path: 'out.mp4', bytes: 100, durationSec: 1 }).code, 'PREVIS_SKETCH_MISSING');
});

test('core: legacy order without mode passes acceptResult and finishOrder with warnings', () => {
  const legacyOrder = {
    id: 'legacy-core',
    status: 'dispatched',
    tasks: [{ segmentId: 'SEG1', status: 'pending' }],
  };
  const r = acceptResult(legacyOrder, 'SEG1', 'media/seg1.mp4');
  assert.equal(r.ok, true);
  assert.equal(legacyOrder.status, 'qc');
  assert.ok(r.warnings.some((w) => /旧订单/.test(w)));

  const fin = finishOrder(legacyOrder, FULL_QC, {
    exists: true, path: 'out.mp4', bytes: 1024, durationSec: 1,
  });
  assert.equal(fin.ok, true);
  assert.ok(fin.warnings.some((w) => /旧订单/.test(w)));

  const stdOrder = createOrder({
    id: 'std-no-warn',
    segments: [{ id: 'SEG1', seamMode: 'hardcut', shots: [] }],
  }).order;
  const stdRes = acceptResult(stdOrder, 'SEG1', 'media/seg1.mp4');
  assert.equal(stdRes.ok, true);
  assert.deepEqual(stdRes.warnings, []);
});

test('HTTP integration: production render, real mp4/svg verification, finish excludes previs from stitch', async (t) => {
  const dataDir = makeTempDir();
  const srv = await startServer(dataDir);
  t.after(async () => {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const createRes = await srv.req('POST', '/api/orders', {
    id: 'ord-prod-http',
    mode: 'production',
    characters: [
      { id: 'song', name: '宋知夏', voiceId: 'voice-song' },
      { id: 'liu', name: '刘长贵', voiceId: 'voice-liu' },
    ],
    segments: [{
      id: 'SEG1',
      seamMode: 'hardcut',
      blocking: makeBlockingTable('SEG1'),
      previs: { durationSec: 1.5, fps: 12, width: 180, height: 320 },
      shots: makeSampleShots(),
    }],
  });
  assert.equal(createRes.status, 200, createRes.text);
  assert.equal(createRes.json.order.mode, 'production');

  // Video clip exists, but trying to backfill video before previs/sketch must fail 422 PREVIS_SKETCH_MISSING
  makeTinyMp4(path.join(dataDir, 'media', 'seg1.mp4'), 0.6, 'green');
  const blockedRes = await srv.req('POST', '/api/orders/result', {
    orderId: 'ord-prod-http',
    taskId: 'SEG1',
    artifact: 'media/seg1.mp4',
  });
  assert.equal(blockedRes.status, 422, blockedRes.text);
  assert.equal(blockedRes.json.code, 'PREVIS_SKETCH_MISSING');

  // Real render of previs MP4 + sketch SVG
  const renderRes = await srv.req('POST', '/api/orders/previs-sketch/render', {
    orderId: 'ord-prod-http',
    segmentId: 'SEG1',
    durationSec: 1.5,
    fps: 12,
    width: 180,
    height: 320,
  });
  assert.equal(renderRes.status, 200, renderRes.text);
  assert.equal(renderRes.json.rendered.length, 2);
  assert.equal(renderRes.json.skipped.length, 0);

  const previsOut = renderRes.json.rendered.find((x) => x.kind === 'previs');
  const sketchOut = renderRes.json.rendered.find((x) => x.kind === 'sketch');
  assert.ok(previsOut && fs.existsSync(previsOut.path));
  assert.equal(hasFtyp(previsOut.path), true);
  const pv = probeVideo(previsOut.path);
  assert.ok(pv.durationSec > 0.5, `previs duration invalid: ${pv.durationSec}`);
  assert.equal(pv.codec, 'h264');
  assert.equal(pv.width, 180);
  assert.equal(pv.height, 320);

  assert.ok(sketchOut && fs.existsSync(sketchOut.path));
  const svgText = fs.readFileSync(sketchOut.path, 'utf-8');
  assert.match(svgText, /<svg[\s>]/);
  assert.match(svgText, /五色批注|动作|运镜/);
  assert.match(svgText, /格号/);

  // GET confirms previs/sketch done, video references synced, blockedBy empty
  const getRes = await srv.req('GET', '/api/orders?id=ord-prod-http');
  assert.equal(getRes.status, 200);
  const tasks = getRes.json.order.tasks;
  assert.equal(tasks[0].status, 'done');
  assert.equal(tasks[1].status, 'done');
  assert.equal(tasks[2].references[0].bound, true);
  assert.equal(tasks[2].references[0].path, previsOut.relativePath);
  assert.equal(tasks[2].references[1].bound, true);
  assert.equal(tasks[2].references[1].path, sketchOut.relativePath);
  assert.deepEqual(tasks[2].dispatch.blockedBy, []);
  assert.equal(tasks[2].dispatch.ready, true);

  // Re-calling render skips already-done tasks
  const skipRes = await srv.req('POST', '/api/orders/previs-sketch/render', {
    orderId: 'ord-prod-http',
    segmentId: 'SEG1',
  });
  assert.equal(skipRes.status, 200);
  assert.equal(skipRes.json.rendered.length, 0);
  assert.equal(skipRes.json.skipped.length, 2);

  // Backfill real video clip and finish
  const vidRes = await srv.req('POST', '/api/orders/result', {
    orderId: 'ord-prod-http',
    taskId: 'SEG1',
    artifact: 'media/seg1.mp4',
  });
  assert.equal(vidRes.status, 200, vidRes.text);
  assert.equal(vidRes.json.order.status, 'qc');

  const finRes = await srv.req('POST', '/api/orders/finish', {
    orderId: 'ord-prod-http',
    qc: FULL_QC,
    width: 180,
    height: 320,
    fps: 12,
  });
  assert.equal(finRes.status, 200, finRes.text);
  assert.equal(finRes.json.order.status, 'stitched');
  assert.equal(finRes.json.stitch.clipCount, 1, 'previs mp4 must NOT enter stitch clips');
  assert.ok(fs.existsSync(finRes.json.stitch.path));
  assert.equal(hasFtyp(finRes.json.stitch.path), true);
  assert.ok(probeVideo(finRes.json.stitch.path).durationSec > 0.3);

  // Multi-page sketch (>6 shots): render endpoint renders every page file
  const sevenShots = Array.from({ length: 7 }, (_, i) => ({
    scene: '堂屋', shotSize: '中景', subject: '宋知夏',
    action: `动作${i + 1}`, camera: '固定',
    dialogue: `第${i + 1}句。`, dialogueVerbatim: `第${i + 1}句。`,
  }));
  const multiCreate = await srv.req('POST', '/api/orders', {
    id: 'ord-prod-multipage',
    mode: 'production',
    voiceId: 'voice-song',
    segments: [{
      id: 'SEG9', seamMode: 'hardcut',
      blocking: makeBlockingTable('SEG9'),
      previs: { durationSec: 1, fps: 12, width: 180, height: 320 },
      shots: sevenShots,
    }],
  });
  assert.equal(multiCreate.status, 200, multiCreate.text);
  const multiRender = await srv.req('POST', '/api/orders/previs-sketch/render', {
    orderId: 'ord-prod-multipage',
    kinds: ['sketch'],
  });
  assert.equal(multiRender.status, 200, multiRender.text);
  assert.equal(multiRender.json.rendered.length, 2);
  const pagePaths = multiRender.json.rendered.map((x) => x.relativePath).sort();
  assert.deepEqual(pagePaths, [
    'storyboard/SEG9-sketch-storyboard-p2.svg',
    'storyboard/SEG9-sketch-storyboard.svg',
  ]);
  for (const item of multiRender.json.rendered) {
    assert.ok(fs.existsSync(item.path), item.path);
    assert.match(fs.readFileSync(item.path, 'utf-8'), /<svg[\s>]/);
  }
  const multiVideo = multiRender.json.order.tasks.find((x) => x.type === 'video');
  assert.equal(multiVideo.references.filter((r) => r.role === 'sketch_storyboard' && r.bound).length, 2);
  assert.deepEqual(multiVideo.dispatch.blockedBy, ['SEG9:previs']);
});

test('HTTP validation: fake mp4/html svg/script svg rejected, real png accepted for sketch, missing render input 422', async (t) => {
  const dataDir = makeTempDir();
  const srv = await startServer(dataDir);
  t.after(async () => {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const mediaDir = path.join(dataDir, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  fs.writeFileSync(path.join(mediaDir, 'fake.mp4'), 'plain text pretending to be mp4');
  fs.writeFileSync(path.join(mediaDir, 'fake.svg'), '<html><body>not svg</body></html>');
  fs.writeFileSync(path.join(mediaDir, 'xss.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  makeTinyPng(path.join(mediaDir, 'sketch.png'), 200, 120);

  const createRes = await srv.req('POST', '/api/orders', {
    id: 'ord-val-ps',
    segments: [{
      id: 'SEG1',
      seamMode: 'hardcut',
      previs: true,
      sketch: true,
      shots: [],
    }],
  });
  assert.equal(createRes.status, 200);

  const missBlocking = await srv.req('POST', '/api/orders/previs-sketch/render', {
    orderId: 'ord-val-ps',
    kinds: ['previs'],
  });
  assert.equal(missBlocking.status, 422);
  assert.equal(missBlocking.json.code, 'PREVIS_BLOCKING_REQUIRED');

  const missShots = await srv.req('POST', '/api/orders/previs-sketch/render', {
    orderId: 'ord-val-ps',
    kinds: ['sketch'],
  });
  assert.equal(missShots.status, 422);
  assert.equal(missShots.json.code, 'SKETCH_SHOTS_REQUIRED');

  const badMp4 = await srv.req('POST', '/api/orders/result', {
    orderId: 'ord-val-ps',
    taskId: 'SEG1:previs',
    artifact: 'media/fake.mp4',
  });
  assert.equal(badMp4.status, 422);
  assert.equal(badMp4.json.code, 'ARTIFACT_INVALID_MEDIA');

  const badSvg = await srv.req('POST', '/api/orders/result', {
    orderId: 'ord-val-ps',
    taskId: 'SEG1:sketch',
    artifact: 'media/fake.svg',
  });
  assert.equal(badSvg.status, 422);
  assert.equal(badSvg.json.code, 'ARTIFACT_INVALID_MEDIA');

  const xssSvg = await srv.req('POST', '/api/orders/result', {
    orderId: 'ord-val-ps',
    taskId: 'SEG1:sketch',
    artifact: 'media/xss.svg',
  });
  assert.equal(xssSvg.status, 422);
  assert.equal(xssSvg.json.code, 'ARTIFACT_INVALID_MEDIA');

  const okPng = await srv.req('POST', '/api/orders/result', {
    orderId: 'ord-val-ps',
    taskId: 'SEG1:sketch',
    artifact: 'media/sketch.png',
  });
  assert.equal(okPng.status, 200, okPng.text);
  const sketchTask = okPng.json.order.tasks.find((x) => x.id === 'SEG1:sketch');
  assert.equal(sketchTask.status, 'done');
  assert.equal(sketchTask.artifactMeta.format, 'png');
  assert.equal(sketchTask.artifactMeta.width, 200);
  assert.equal(sketchTask.artifactMeta.height, 120);
});

test('HTTP legacy order: no mode field passes result and finish with compatibility warnings', async (t) => {
  const dataDir = makeTempDir();
  const srv = await startServer(dataDir);
  t.after(async () => {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const ordersDir = path.join(dataDir, 'orders');
  fs.mkdirSync(ordersDir, { recursive: true });
  const legacyOrder = {
    id: 'ord-legacy-http',
    status: 'dispatched',
    revision: 1,
    tasks: [{ type: 'video', engine: 'flow', segmentId: 'SEG1', status: 'pending' }],
  };
  fs.writeFileSync(path.join(ordersDir, 'ord-legacy-http.json'), JSON.stringify(legacyOrder, null, 2));
  makeTinyMp4(path.join(dataDir, 'media', 'legacy.mp4'), 0.5, 'yellow');

  const resBackfill = await srv.req('POST', '/api/orders/result', {
    orderId: 'ord-legacy-http',
    taskId: 'SEG1',
    artifact: 'media/legacy.mp4',
  });
  assert.equal(resBackfill.status, 200, resBackfill.text);
  assert.ok(Array.isArray(resBackfill.json.warnings));
  assert.ok(resBackfill.json.warnings.some((w) => /旧订单/.test(w)));

  const finRes = await srv.req('POST', '/api/orders/finish', {
    orderId: 'ord-legacy-http',
    qc: FULL_QC,
    width: 180,
    height: 320,
    fps: 12,
  });
  assert.equal(finRes.status, 200, finRes.text);
  assert.equal(finRes.json.order.status, 'stitched');
  assert.ok(Array.isArray(finRes.json.warnings));
  assert.ok(finRes.json.warnings.some((w) => /旧订单/.test(w)));
});
