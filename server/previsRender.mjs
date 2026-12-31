/**
 * Previs renderer: blocking table + walk/camera keyframes -> MP4.
 * Frames are rasterized in-process (deterministic mannequin capsules,
 * colour-bound to characters) and piped as rawvideo into ffmpeg
 * (execFile argv, zero shell interpolation). No external assets.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { normalizeBlockingTable, projectToCamera } from '../src/core/blockingStage.js';
import { normalizePrevisPlan, samplePrevisFrame, compileComposition } from '../src/core/previsStage.js';

const execFileAsync = promisify(execFile);

function hexRgb(hex) {
  const n = parseInt(String(hex).replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function makeCanvas(width, height) {
  const buf = Buffer.alloc(width * height * 3);
  const set = (x, y, [r, g, b]) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = (y * width + x) * 3;
    buf[i] = r; buf[i + 1] = g; buf[i + 2] = b;
  };
  const rect = (x0, y0, x1, y1, color) => {
    const xa = Math.max(0, Math.floor(Math.min(x0, x1)));
    const xb = Math.min(width - 1, Math.ceil(Math.max(x0, x1)));
    const ya = Math.max(0, Math.floor(Math.min(y0, y1)));
    const yb = Math.min(height - 1, Math.ceil(Math.max(y0, y1)));
    for (let y = ya; y <= yb; y += 1) for (let x = xa; x <= xb; x += 1) set(x, y, color);
  };
  const circle = (cx, cy, r, color) => {
    for (let y = Math.floor(cy - r); y <= cy + r; y += 1) {
      for (let x = Math.floor(cx - r); x <= cx + r; x += 1) {
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) set(x, y, color);
      }
    }
  };
  const ellipse = (cx, cy, rx, ry, color) => {
    for (let y = Math.floor(cy - ry); y <= cy + ry; y += 1) {
      for (let x = Math.floor(cx - rx); x <= cx + rx; x += 1) {
        if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) set(x, y, color);
      }
    }
  };
  const line = (x0, y0, x1, y1, color, thick = 2) => {
    const steps = Math.max(2, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
    for (let i = 0; i <= steps; i += 1) {
      const x = x0 + ((x1 - x0) * i) / steps;
      const y = y0 + ((y1 - y0) * i) / steps;
      circle(x, y, thick / 2, color);
    }
  };
  return { buf, width, height, set, rect, circle, ellipse, line };
}

const POSTURE_HEIGHT_M = { stand: 1.7, sit: 1.15, kneel: 1.0, lie: 0.45, crouch: 1.1 };

/** Rasterize one previs frame (camera view) to an RGB buffer. */
export function rasterizePrevisFrame(rawTable, plan, timeSec) {
  const table = normalizeBlockingTable(rawTable);
  const frame = samplePrevisFrame(table, plan, timeSec);
  const { width: W, height: H } = plan;
  const cv = makeCanvas(W, H);
  const cam0 = frame.camera;
  const aspect0 = W / H;
  const hFov0 = (cam0.fovDeg * Math.PI) / 180;
  const vFov0 = 2 * Math.atan(Math.tan(hFov0 / 2) / aspect0);
  const depths0 = frame.placements
    .map((p) => projectToCamera(cam0, p).depth).filter((d) => d > 0.3);
  const avgDepth0 = depths0.length ? depths0.reduce((a, b) => a + b, 0) / depths0.length : 5;
  const pitch0 = Math.atan2(cam0.y - 1.0, Math.max(avgDepth0, 0.5));
  const horizonY = Math.round(H * (0.5 - pitch0 / vFov0));
  // background gradient + floor
  for (let y = 0; y < H; y += 1) {
    const f = y / H;
    const color = y < horizonY
      ? [Math.round(35 + 22 * f), Math.round(43 + 24 * f), Math.round(54 + 25 * f)]
      : [Math.round(42 - 19 * f), Math.round(47 - 20 * f), Math.round(54 - 22 * f)];
    cv.rect(0, y, W - 1, y, color);
  }
  cv.rect(0, horizonY, W - 1, horizonY + 1, [91, 106, 122]);
  for (const fx of [0.08, 0.3, 0.5, 0.7, 0.92]) {
    cv.line(W * (0.5 + (fx - 0.5) * 0.24), horizonY, W * fx, H, [51, 60, 70], 2);
  }
  const cam = frame.camera;
  const aspect = W / H;
  const hFovRad = (cam.fovDeg * Math.PI) / 180;
  const vFovRad = 2 * Math.atan(Math.tan(hFovRad / 2) / aspect);
  const depths = frame.placements
    .map((p) => projectToCamera(cam, p).depth).filter((d) => d > 0.3);
  const avgDepth = depths.length ? depths.reduce((a, b) => a + b, 0) / depths.length : 5;
  const pitchRad = Math.atan2(cam.y - 1.0, Math.max(avgDepth, 0.5));
  const project = (x, z, heightM) => {
    const { u, depth } = projectToCamera(cam, { x, z });
    if (depth <= 0.3) return null;
    return {
      cx: (0.5 + Math.atan2(u, depth) / hFovRad) * W,
      headY: (0.5 - (Math.atan2(heightM - cam.y, depth) + pitchRad) / vFovRad) * H,
      feetY: (0.5 - (Math.atan2(0 - cam.y, depth) + pitchRad) / vFovRad) * H,
      depth,
    };
  };
  // anchors behind people
  for (const a of table.coordinateSystem.anchors) {
    const pr = project(a.x, a.z, 0.9);
    if (!pr || pr.cx < -W * 0.2 || pr.cx > W * 1.2) continue;
    const bw = Math.min(Math.max((1.1 / pr.depth) * W * 0.32, 14), W * 0.5);
    cv.rect(pr.cx - bw / 2, pr.headY, pr.cx + bw / 2, pr.feetY, [42, 52, 64]);
    cv.rect(pr.cx - bw / 2, pr.headY, pr.cx + bw / 2, pr.headY + 2, [125, 142, 163]);
  }
  const ordered = frame.placements
    .map((p) => ({ p, pr: project(p.x, p.z, POSTURE_HEIGHT_M[p.posture] || 1.7) }))
    .filter((e) => e.pr && e.pr.cx > -W * 0.25 && e.pr.cx < W * 1.25)
    .sort((a, b) => b.pr.depth - a.pr.depth);
  for (const { p, pr } of ordered) {
    const color = hexRgb(p.color.hex);
    const bodyH = Math.max(16, pr.feetY - pr.headY);
    const headR = Math.min(Math.max(bodyH * 0.11, 4), 48);
    const bodyW = Math.min(Math.max(bodyH * 0.27, 8), W * 0.6);
    cv.ellipse(pr.cx, pr.feetY, bodyW * 0.62, bodyH * 0.035 + 2, [10, 12, 14]);
    // legs hint while moving: two strokes below torso
    const hipY = pr.headY + bodyH * 0.62;
    if (p.moving) {
      const swing = Math.sin(timeSec * 7 + p.index) * bodyW * 0.28;
      cv.line(pr.cx, hipY, pr.cx - bodyW * 0.22 + swing, pr.feetY, color, Math.max(3, bodyW * 0.16));
      cv.line(pr.cx, hipY, pr.cx + bodyW * 0.22 - swing, pr.feetY, color, Math.max(3, bodyW * 0.16));
      cv.rect(pr.cx - bodyW / 2, pr.headY + headR * 1.7, pr.cx + bodyW / 2, hipY, color);
    } else {
      cv.rect(pr.cx - bodyW / 2, pr.headY + headR * 1.7, pr.cx + bodyW / 2, pr.feetY, color);
    }
    cv.circle(pr.cx, pr.headY + headR, headR + 2, [16, 20, 24]);
    cv.circle(pr.cx, pr.headY + headR, headR, color);
  }
  // progress bar (timing reference, bottom)
  const prog = plan.durationSec > 0 ? Math.min(1, timeSec / plan.durationSec) : 0;
  cv.rect(0, H - 5, W - 1, H - 1, [30, 36, 44]);
  cv.rect(0, H - 5, Math.round(W * prog), H - 1, [245, 197, 66]);
  return cv.buf;
}

async function runFfmpeg(args, feed) {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); if (stderr.length > 20000) stderr = stderr.slice(-20000); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve({ stderr });
      else reject(new Error(`ffmpeg exit ${code}: ${stderr.slice(-800)}`));
    });
    (async () => {
      try {
        await feed(proc.stdin);
        proc.stdin.end();
      } catch (err) {
        proc.kill('SIGKILL');
        reject(err);
      }
    })();
  });
}

const writeChunk = (stream, buf) => new Promise((resolve, reject) => {
  const onError = (err) => { stream.removeListener('drain', onDrain); reject(err); };
  const onDrain = () => { stream.removeListener('error', onError); resolve(); };
  if (stream.write(buf)) resolve();
  else { stream.once('drain', onDrain); stream.once('error', onError); }
});

/**
 * Render previs MP4. opts: { outPath, durationSec, fps, width, height,
 * walkKeyframes, cameraKeyframes }. Returns plan + file facts (ffprobe).
 */
export async function renderPrevisMp4(rawTable, opts = {}) {
  const plan = normalizePrevisPlan(rawTable, opts);
  if (!plan.ok) {
    const err = new Error(plan.errors.map((e) => e.message).join('；'));
    err.code = 'PREVIS_PLAN_INVALID';
    err.errors = plan.errors;
    throw err;
  }
  const outPath = opts.outPath;
  if (!outPath || typeof outPath !== 'string') throw new Error('renderPrevisMp4 需要 outPath');
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  const args = [
    '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
    '-s', `${plan.width}x${plan.height}`, '-r', String(plan.fps),
    '-i', '-',
    '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-r', String(plan.fps), '-movflags', '+faststart',
    outPath,
  ];
  await runFfmpeg(args, async (stdin) => {
    for (let i = 0; i < plan.frameCount; i += 1) {
      const t = plan.frameCount <= 1 ? 0 : (i / (plan.frameCount - 1)) * plan.durationSec;
      await writeChunk(stdin, rasterizePrevisFrame(rawTable, plan, t));
    }
  });
  const stat = fs.statSync(outPath);
  let probe = null;
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height,r_frame_rate,nb_frames,codec_name',
      '-show_entries', 'format=duration', '-of', 'json', outPath,
    ]);
    probe = JSON.parse(stdout);
  } catch { probe = null; }
  return {
    ok: true, path: outPath, bytes: stat.size, plan,
    durationSec: plan.durationSec, fps: plan.fps, frameCount: plan.frameCount,
    width: plan.width, height: plan.height,
    probeDurationSec: probe?.format?.duration ? Number(probe.format.duration) : null,
    codec: probe?.streams?.[0]?.codec_name || null,
  };
}

/** Render the framing shot as a real PNG (same rasterizer, segment-head placements). */
export async function renderFramingPng(rawTable, opts = {}) {
  const plan = normalizePrevisPlan(rawTable, { ...opts, cameraKeyframes: [], durationSec: opts.durationSec || 8 });
  if (!plan.ok) {
    const err = new Error(plan.errors.map((e) => e.message).join('；'));
    err.code = 'PREVIS_PLAN_INVALID';
    err.errors = plan.errors;
    throw err;
  }
  const outPath = opts.outPath;
  if (!outPath) throw new Error('renderFramingPng 需要 outPath');
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  const frame = rasterizePrevisFrame(rawTable, plan, opts.timeSec ?? plan.durationSec);
  await runFfmpeg([
    '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
    '-s', `${plan.width}x${plan.height}`, '-i', '-',
    '-frames:v', '1', outPath,
  ], async (stdin) => { await writeChunk(stdin, frame); });
  return {
    ok: true, path: outPath, bytes: fs.statSync(outPath).size,
    width: plan.width, height: plan.height,
    composition: compileComposition(rawTable, opts),
  };
}
