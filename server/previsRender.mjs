/**
 * Previs renderer: blocking table + walk/camera keyframes -> MP4.
 * Frames are rendered by the 3D stage renderer (perspective shaded
 * mannequins, colour-bound to characters) and piped as rawvideo into ffmpeg
 * (execFile argv, zero shell interpolation). No external assets.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  normalizePrevisPlan, compileComposition, validatePrevisVideoPath,
  buildPrevisNodeBinding,
} from '../src/core/previsStage.js';
import { rasterizeStage3dFrame } from './stage3dRender.mjs';
import { checkSymlinkEscape } from './securityR2.mjs';

const execFileAsync = promisify(execFile);

function makePathError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * Validate and resolve a previs output file path (MP4 / PNG).
 * Blocks traversal segments, URL-encoded traversal, reserved names, wrong
 * extensions, symlinks, and (when allowedRoot is set) escapes outside allowedRoot.
 */
export function resolveSafePrevisPath(rawPath, opts = {}) {
  const expectedExt = typeof opts.expectedExt === 'string' ? opts.expectedExt : '.mp4';
  const check = validatePrevisVideoPath(rawPath, { expectedExt });
  if (!check.ok) throw makePathError(check.code, check.error);
  const trimmed = check.value;
  let resolved;
  if (opts.allowedRoot) {
    const normRoot = path.resolve(String(opts.allowedRoot));
    resolved = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(normRoot, trimmed);
    const sym = checkSymlinkEscape(resolved, normRoot);
    if (!sym.ok) {
      throw makePathError('PREVIS_PATH_TRAVERSAL', `预演文件路径越界或符号链接逃逸：${trimmed}`);
    }
    const realRoot = sym.realRoot;
    const rel = path.relative(normRoot, resolved);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw makePathError('PREVIS_PATH_TRAVERSAL', `预演文件路径超出允许目录：${trimmed}`);
    }
    if (fs.existsSync(resolved)) {
      const realTarget = fs.realpathSync(resolved);
      const realRel = path.relative(realRoot, realTarget);
      if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
        throw makePathError('PREVIS_PATH_TRAVERSAL', `预演文件路径符号链接逃逸：${trimmed}`);
      }
    }
  } else {
    resolved = path.resolve(trimmed);
  }
  try {
    const lst = fs.lstatSync(resolved);
    if (lst.isSymbolicLink()) {
      throw makePathError('PREVIS_PATH_SYMLINK', `禁止写入符号链接目标：${trimmed}`);
    }
    if (lst.isDirectory()) {
      throw makePathError('PREVIS_PATH_INVALID', `预演文件路径不能是目录：${trimmed}`);
    }
  } catch (err) {
    if (err && err.code && err.code.startsWith('PREVIS_PATH_')) throw err;
    if (err && err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
      throw makePathError('PREVIS_PATH_INVALID', `无法访问预演文件路径：${err.message}`);
    }
  }
  return resolved;
}

/** Rasterize one previs frame via the 3D stage renderer (perspective
 *  shaded mannequins + anchor boxes + ground grid; same scene spec as
 *  the canvas Three.js stage). */
export function rasterizePrevisFrame(rawTable, plan, timeSec) {
  return rasterizeStage3dFrame(rawTable, plan, timeSec);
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
 * Render previs MP4. opts: { outPath, allowedRoot?, aspectRatio?, durationSec,
 * fps, width, height, longEdge?, walkKeyframes, cameraKeyframes, actionKeyframes,
 * targetNodeId?, autoBind? }. Returns plan + file facts (ffprobe) + nodeBinding.
 */
export async function renderPrevisMp4(rawTable, opts = {}) {
  const outPathRaw = opts.outPath;
  if (!outPathRaw || typeof outPathRaw !== 'string') {
    throw makePathError('PREVIS_PATH_INVALID', 'renderPrevisMp4 需要 outPath');
  }
  const safeOutPath = resolveSafePrevisPath(outPathRaw, {
    allowedRoot: opts.allowedRoot,
    expectedExt: '.mp4',
  });
  const plan = normalizePrevisPlan(rawTable, opts);
  if (!plan.ok) {
    const err = new Error(plan.errors.map((e) => e.message).join('；'));
    err.code = 'PREVIS_PLAN_INVALID';
    err.errors = plan.errors;
    throw err;
  }
  const dir = path.dirname(safeOutPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(safeOutPath)}.${process.pid}.${crypto.randomUUID()}.tmp.mp4`);
  const args = [
    '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
    '-s', `${plan.width}x${plan.height}`, '-r', String(plan.fps),
    '-i', '-',
    '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-r', String(plan.fps), '-movflags', '+faststart',
    tmpPath,
  ];
  try {
    await runFfmpeg(args, async (stdin) => {
      for (let i = 0; i < plan.frameCount; i += 1) {
        const t = plan.frameCount <= 1 ? 0 : (i / (plan.frameCount - 1)) * plan.durationSec;
        await writeChunk(stdin, rasterizePrevisFrame(rawTable, plan, t));
      }
    });
    fs.renameSync(tmpPath, safeOutPath);
  } catch (err) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    throw err;
  }
  const stat = fs.statSync(safeOutPath);
  let probe = null;
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height,r_frame_rate,nb_frames,codec_name',
      '-show_entries', 'format=duration', '-of', 'json', safeOutPath,
    ]);
    probe = JSON.parse(stdout);
  } catch { probe = null; }
  const stream = probe?.streams?.[0] || null;
  const nodeBinding = buildPrevisNodeBinding(rawTable, plan, {
    targetNodeId: opts.targetNodeId || opts.nodeId,
    autoBind: opts.autoBind,
    field: 'previsVideo',
    referenceType: 'previs_video',
    path: safeOutPath,
  });
  return {
    ok: true, path: safeOutPath, bytes: stat.size, plan,
    durationSec: plan.durationSec, fps: plan.fps, frameCount: plan.frameCount,
    width: plan.width, height: plan.height,
    aspectRatio: plan.aspectRatio, aspectW: plan.aspectW, aspectH: plan.aspectH,
    probeDurationSec: probe?.format?.duration ? Number(probe.format.duration) : null,
    probeWidth: stream?.width ? Number(stream.width) : null,
    probeHeight: stream?.height ? Number(stream.height) : null,
    codec: stream?.codec_name || null,
    nodeBinding,
  };
}

/** Render the framing shot as a real PNG (same rasterizer, segment-head placements). */
export async function renderFramingPng(rawTable, opts = {}) {
  const outPathRaw = opts.outPath;
  if (!outPathRaw || typeof outPathRaw !== 'string') {
    throw makePathError('PREVIS_PATH_INVALID', 'renderFramingPng 需要 outPath');
  }
  const safeOutPath = resolveSafePrevisPath(outPathRaw, {
    allowedRoot: opts.allowedRoot,
    expectedExt: '.png',
  });
  const plan = normalizePrevisPlan(rawTable, { ...opts, cameraKeyframes: [], durationSec: opts.durationSec || 8 });
  if (!plan.ok) {
    const err = new Error(plan.errors.map((e) => e.message).join('；'));
    err.code = 'PREVIS_PLAN_INVALID';
    err.errors = plan.errors;
    throw err;
  }
  const dir = path.dirname(safeOutPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(safeOutPath)}.${process.pid}.${crypto.randomUUID()}.tmp.png`);
  const frame = rasterizePrevisFrame(rawTable, plan, opts.timeSec ?? plan.durationSec);
  try {
    await runFfmpeg([
      '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
      '-s', `${plan.width}x${plan.height}`, '-i', '-',
      '-frames:v', '1', tmpPath,
    ], async (stdin) => { await writeChunk(stdin, frame); });
    fs.renameSync(tmpPath, safeOutPath);
  } catch (err) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    throw err;
  }
  const nodeBinding = buildPrevisNodeBinding(rawTable, plan, {
    targetNodeId: opts.targetNodeId || opts.nodeId,
    autoBind: opts.autoBind,
    field: 'framingShot',
    referenceType: 'framing_shot',
    path: safeOutPath,
  });
  return {
    ok: true, path: safeOutPath, bytes: fs.statSync(safeOutPath).size,
    width: plan.width, height: plan.height,
    aspectRatio: plan.aspectRatio, aspectW: plan.aspectW, aspectH: plan.aspectH,
    composition: compileComposition(rawTable, {
      ...opts,
      aspectRatio: plan.aspectRatio,
      width: plan.width,
      height: plan.height,
    }),
    nodeBinding,
  };
}
