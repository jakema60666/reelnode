/**
 * Static-image fallback MP4 renderer.
 * Renders each shot with a gentle Ken Burns (zoompan) motion, attaches the
 * provided TTS audio track or silence (never fabricating TTS), writes an SRT
 * sidecar file, and optionally burns subtitles into the output video.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { normalizeFallbackPlan, buildFallbackSrt } from '../src/core/fallbackPlan.js';
import { resolveTrustedMediaBinary } from './episodeRenderer.mjs';

const execFileAsync = promisify(execFile);

const DATA_URI_RE = /^data:image\/([a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/;
const MIME_EXT_MAP = Object.freeze({
  png: '.png',
  jpeg: '.jpg',
  jpg: '.jpg',
  webp: '.webp',
  gif: '.gif',
  bmp: '.bmp',
});

function round3(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 1000) / 1000;
}

function toEvenPositiveInt(value, fallback) {
  const num = Number(value);
  const rounded = Number.isFinite(num) && num >= 2 ? Math.round(num) : fallback;
  return rounded % 2 === 0 ? rounded : rounded + 1;
}

function toPositiveFps(value, fallback = 24) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0 || num > 120) return fallback;
  return Math.round(num * 1000) / 1000;
}

function escapeFilterPath(filePath) {
  const escaped = String(filePath)
    .replace(/\\/g, '\\\\\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "'\\\\\\''")
    .replace(/,/g, '\\,')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
  return `'${escaped}'`;
}

function escapeConcatPath(filePath) {
  return `'${String(filePath).replace(/'/g, "'\\''")}'`;
}

function atomicWriteFileSync(targetPath, content, encoding = 'utf-8') {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.tmp-${crypto.randomBytes(6).toString('hex')}-${path.basename(targetPath)}`);
  try {
    fs.writeFileSync(tmpPath, content, encoding);
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }
}

function materializeDataUri(dataUri, tmpDir, shotNumber) {
  const match = DATA_URI_RE.exec(String(dataUri || '').trim());
  if (!match) {
    const err = new Error(`第 ${shotNumber} 镜 imageDataUri 格式无效`);
    err.code = 'INVALID_IMAGE_DATA_URI';
    throw err;
  }
  const subtype = match[1].toLowerCase();
  const ext = MIME_EXT_MAP[subtype];
  if (!ext) {
    const err = new Error(`第 ${shotNumber} 镜不支持的图片类型: ${subtype}`);
    err.code = 'UNSUPPORTED_IMAGE_MIME';
    throw err;
  }
  const buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (buf.length === 0) {
    const err = new Error(`第 ${shotNumber} 镜 imageDataUri 解码后为空`);
    err.code = 'EMPTY_IMAGE_DATA_URI';
    throw err;
  }
  const outPath = path.join(tmpDir, `shot_${String(shotNumber).padStart(4, '0')}${ext}`);
  fs.writeFileSync(outPath, buf);
  return outPath;
}

function assertReadableFile(filePath, code, label) {
  if (!filePath || typeof filePath !== 'string' || filePath.includes('\0')) {
    const err = new Error(`${label}路径无效`);
    err.code = code;
    throw err;
  }
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    const err = new Error(`${label}不存在: ${filePath}`);
    err.code = code;
    throw err;
  }
  if (!stat.isFile()) {
    const err = new Error(`${label}不是普通文件: ${filePath}`);
    err.code = code;
    throw err;
  }
  return filePath;
}

function resolveDefaultSrtPath(outPath) {
  const ext = path.extname(outPath);
  if (ext) {
    return `${outPath.slice(0, -ext.length)}.srt`;
  }
  return `${outPath}.srt`;
}

function buildShotZoompanFilter(shot, width, height, fps) {
  const frames = Math.max(1, Math.round(shot.durationSec * fps));
  const denom = Math.max(1, frames - 1);
  const zoomAmount = Number.isFinite(Number(shot?.kenBurns?.zoomAmount))
    ? Math.max(0, Math.min(0.5, Number(shot.kenBurns.zoomAmount)))
    : 0.12;
  const maxZoom = 1 + zoomAmount;
  const isOut = shot?.kenBurns?.direction === 'out';
  const zoomExpr = isOut
    ? `max(${maxZoom.toFixed(4)}-${zoomAmount.toFixed(4)}*(on/${denom}),1.0)`
    : `min(1.0+${zoomAmount.toFixed(4)}*(on/${denom}),${maxZoom.toFixed(4)})`;

  // Upscale 2x first for smoother sub-pixel zoompan motion without black bars.
  const preW = width * 2;
  const preH = height * 2;
  return [
    `scale=${preW}:${preH}:force_original_aspect_ratio=increase`,
    `crop=${preW}:${preH}`,
    'setsar=1',
    `zoompan=z='${zoomExpr}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=${fps}`,
    'setsar=1',
    'format=yuv420p',
  ].join(',');
}

async function runExec(bin, args, timeoutMs = 120000) {
  try {
    return await execFileAsync(bin, args, {
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
  } catch (err) {
    const stderr = err?.stderr ? String(err.stderr).slice(-1200) : '';
    const wrapped = new Error(`${path.basename(bin)} 执行失败: ${stderr || err.message}`);
    wrapped.code = err?.code || 'MEDIA_EXEC_FAILED';
    wrapped.stderr = stderr;
    throw wrapped;
  }
}

async function probeOutputMedia(ffprobeBin, filePath) {
  try {
    const { stdout } = await runExec(ffprobeBin, [
      '-v', 'error',
      '-show_entries', 'stream=codec_name,codec_type,width,height,r_frame_rate,sample_rate,channels',
      '-show_entries', 'format=duration,size',
      '-of', 'json',
      filePath,
    ], 15000);
    const parsed = JSON.parse(stdout || '{}');
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const videoStream = streams.find((s) => s && s.codec_type === 'video') || null;
    const dur = Number(parsed?.format?.duration);
    return {
      codec: videoStream?.codec_name || null,
      probeDurationSec: Number.isFinite(dur) && dur > 0 ? round3(dur) : null,
    };
  } catch {
    return { codec: null, probeDurationSec: null };
  }
}

function normalizePlanInput(planInput) {
  const isNormalized = planInput
    && typeof planInput === 'object'
    && typeof planInput.ok === 'boolean'
    && Array.isArray(planInput.shots)
    && Array.isArray(planInput.subtitles);
  const plan = isNormalized ? planInput : normalizeFallbackPlan(planInput);
  if (!plan.ok) {
    const detail = (plan.errors || []).map((e) => e.message).join('；') || '降级渲染计划无效';
    const err = new Error(detail);
    err.code = 'FALLBACK_PLAN_INVALID';
    err.errors = plan.errors || [];
    throw err;
  }
  return plan;
}

/**
 * Render a fallback static-image + TTS/silence MP4 via ffmpeg.
 *
 * @param {object} planInput Normalized plan from normalizeFallbackPlan or raw input.
 * @param {object} opts Render options.
 * @param {string} opts.outPath Destination MP4 path.
 * @param {number} [opts.width=720] Output width (rounded to even integer).
 * @param {number} [opts.height=1280] Output height (rounded to even integer).
 * @param {number} [opts.fps=24] Output frame rate.
 * @param {boolean} [opts.burnSubtitles=false] Burn SRT subtitles into video stream.
 * @param {string} [opts.srtPath] Optional sidecar SRT destination path.
 * @param {string} [opts.ffmpegBin] Optional ffmpeg binary validated via resolveTrustedMediaBinary.
 * @param {string} [opts.ffprobeBin] Optional ffprobe binary validated via resolveTrustedMediaBinary.
 */
export async function renderFallbackMp4(planInput, opts = {}) {
  const plan = normalizePlanInput(planInput);
  const outPath = typeof opts.outPath === 'string' ? opts.outPath.trim() : '';
  if (!outPath || outPath.includes('\0')) {
    const err = new Error('renderFallbackMp4 需要有效的 outPath');
    err.code = 'INVALID_OUT_PATH';
    throw err;
  }

  const width = toEvenPositiveInt(opts.width, 720);
  const height = toEvenPositiveInt(opts.height, 1280);
  const fps = toPositiveFps(opts.fps, 24);
  const burnSubtitles = Boolean(opts.burnSubtitles);
  const resolvedOutPath = path.resolve(outPath);
  const resolvedSrtPath = path.resolve(
    typeof opts.srtPath === 'string' && opts.srtPath.trim()
      ? opts.srtPath.trim()
      : resolveDefaultSrtPath(resolvedOutPath),
  );

  const ffmpeg = resolveTrustedMediaBinary(opts.ffmpegBin, 'ffmpeg');
  const ffprobe = resolveTrustedMediaBinary(opts.ffprobeBin, 'ffprobe');

  fs.mkdirSync(path.dirname(resolvedOutPath), { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-fallback-'));
  const tmpOutPath = path.join(
    path.dirname(resolvedOutPath),
    `.tmp-${crypto.randomBytes(6).toString('hex')}-${path.basename(resolvedOutPath)}`,
  );

  try {
    const segmentPaths = [];
    const ttsMissing = [];

    for (const shot of plan.shots) {
      const imageFile = shot.imagePath
        ? assertReadableFile(shot.imagePath, 'IMAGE_NOT_FOUND', `第 ${shot.shotNumber} 镜图片`)
        : materializeDataUri(shot.imageDataUri, tmpDir, shot.shotNumber);

      const hasTts = Boolean(shot.ttsAudioPath);
      const audioFile = hasTts
        ? assertReadableFile(shot.ttsAudioPath, 'TTS_AUDIO_NOT_FOUND', `第 ${shot.shotNumber} 镜 TTS 音频`)
        : null;
      if (!hasTts) {
        ttsMissing.push(shot.shotNumber);
      }

      const segPath = path.join(tmpDir, `seg_${String(shot.shotNumber).padStart(4, '0')}.mp4`);
      const frames = Math.max(1, Math.round(shot.durationSec * fps));
      const exactDurSec = frames / fps;
      const vf = buildShotZoompanFilter(shot, width, height, fps);

      const args = [
        '-y',
        '-hide_banner',
        '-loglevel', 'error',
        '-i', imageFile,
      ];

      if (hasTts) {
        args.push('-i', audioFile);
        args.push(
          '-filter_complex',
          `[0:v]${vf}[v];[1:a]aresample=44100,aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,apad=whole_dur=${exactDurSec.toFixed(6)},atrim=0:${exactDurSec.toFixed(6)},asetpts=PTS-STARTPTS[a]`,
          '-map', '[v]',
          '-map', '[a]',
        );
      } else {
        args.push(
          '-f', 'lavfi',
          '-i', 'anullsrc=r=44100:cl=stereo',
          '-vf', vf,
          '-map', '0:v:0',
          '-map', '1:a:0',
        );
      }

      args.push(
        '-frames:v', String(frames),
        '-t', exactDurSec.toFixed(6),
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-pix_fmt', 'yuv420p',
        '-r', String(fps),
        '-c:a', 'aac',
        '-ar', '44100',
        '-ac', '2',
        '-b:a', '128k',
        '-movflags', '+faststart',
        segPath,
      );

      await runExec(ffmpeg, args);
      segmentPaths.push(segPath);
    }

    const srtContent = buildFallbackSrt(plan);
    const concatListPath = path.join(tmpDir, 'concat.txt');
    const concatBody = segmentPaths.map((p) => `file ${escapeConcatPath(p)}`).join('\n') + '\n';
    fs.writeFileSync(concatListPath, concatBody, 'utf-8');

    const concatArgs = [
      '-y',
      '-hide_banner',
      '-loglevel', 'error',
      '-f', 'concat',
      '-safe', '0',
      '-i', concatListPath,
    ];

    if (burnSubtitles && srtContent.trim()) {
      const tmpSrtForBurn = path.join(tmpDir, 'subtitles.srt');
      fs.writeFileSync(tmpSrtForBurn, srtContent, 'utf-8');
      concatArgs.push(
        '-vf', `subtitles=filename=${escapeFilterPath(tmpSrtForBurn)}`,
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-pix_fmt', 'yuv420p',
        '-c:a', 'copy',
      );
    } else {
      concatArgs.push('-c', 'copy');
    }

    concatArgs.push('-movflags', '+faststart', tmpOutPath);
    await runExec(ffmpeg, concatArgs);

    atomicWriteFileSync(resolvedSrtPath, srtContent, 'utf-8');
    fs.renameSync(tmpOutPath, resolvedOutPath);

    const stat = fs.statSync(resolvedOutPath);
    const probed = await probeOutputMedia(ffprobe, resolvedOutPath);

    return {
      path: resolvedOutPath,
      bytes: stat.size,
      durationSec: plan.totalDurationSec,
      codec: probed.codec,
      probeDurationSec: probed.probeDurationSec,
      srtPath: resolvedSrtPath,
      ttsMissing,
    };
  } catch (err) {
    try { fs.unlinkSync(tmpOutPath); } catch {}
    throw err;
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}
