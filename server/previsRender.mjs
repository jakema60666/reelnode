/**
 * Previs renderer: blocking table + walk/camera keyframes -> MP4.
 * Frames are rendered by the 3D stage renderer (perspective shaded
 * mannequins, colour-bound to characters) and piped as rawvideo into ffmpeg
 * (execFile argv, zero shell interpolation). No external assets.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { normalizePrevisPlan, compileComposition } from '../src/core/previsStage.js';
import { rasterizeStage3dFrame } from './stage3dRender.mjs';

const execFileAsync = promisify(execFile);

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
