/**
 * Tri-image video diagnostics.
 *
 * Builds three review images from a project-scoped video with real ffmpeg
 * frame extraction and tiling:
 *   1. anchor grid    — 2x2 frames spread across the clip
 *   2. sequence strip — 8 frames in temporal order
 *   3. ROI zoom strip — 4 centre-region crops, enlarged
 * plus objective sample metrics (freeze, brightness jumps, colour drift).
 *
 * This module only produces evidence for a human reviewer. It never
 * approves, passes, or promotes a take: every result carries
 * `approved: false`, `autoApproved: false` and
 * `verdict: 'needs_human_review'`, however clean the metrics look.
 * When ffmpeg/ffprobe is unavailable it fails closed with an explicit
 * 503 instead of fabricating placeholder images or metrics.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  assertSafeSegment,
  checkSymlinkEscape,
  resolveTrustedMediaBinary,
  hasUntrustedExplicitBinary,
} from './securityR2.mjs';
import { resolveSafeQcInput } from './episodeQc.mjs';

const execFileAsync = promisify(execFile);

// Operator-configured FFMPEG_PATH/FFPROBE_PATH may point at a JS shim; only
// that env-trusted path (never a request-supplied bin) may run via
// process.execPath, mirroring episodeQc.
function execTrustedBinary(bin, args, opts) {
  const envTrusted = [process.env.FFPROBE_PATH, process.env.FFMPEG_PATH]
    .some((v) => typeof v === 'string' && v.trim() && v.trim() === bin);
  if (envTrusted && /\.(?:js|mjs|cjs)$/i.test(bin)) {
    return execFileAsync(process.execPath, [bin, ...args], opts);
  }
  return execFileAsync(bin, args, opts);
}

export const TRI_IMAGE_THRESHOLDS = Object.freeze({
  // Mean absolute per-channel frame difference (0..1) at or below this
  // counts as a frozen step between two samples.
  freezeMeanAbsDiff: 0.0015,
  // Absolute luma step (0..1) between consecutive samples that counts as
  // a brightness jump / flicker candidate.
  brightnessJumpLuma: 0.08,
  // RMS per-channel mean-colour shift (0..1), first quarter vs last
  // quarter of samples, that counts as colour drift.
  colorDriftRms: 0.06,
  sampleCount: 16,
});

const VIDEO_EXT_SET = new Set(['.mp4', '.m4v', '.mov', '.webm', '.mkv']);
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SAMPLE_SIZE = 64;

const NO_APPROVAL = Object.freeze({
  approved: false,
  autoApproved: false,
  requiresHumanReview: true,
  decision: null,
});

function fail(status, error, extra = {}) {
  return { ok: false, status, error, verdict: 'needs_human_review', ...NO_APPROVAL, ...extra };
}

function round3(n) {
  return Number.isFinite(n) ? Number(n.toFixed(3)) : null;
}

function round4(n) {
  return Number.isFinite(n) ? Number(n.toFixed(4)) : null;
}

function evenClamp(value, min, max) {
  const clamped = Math.min(max, Math.max(min, Math.round(value)));
  return clamped % 2 === 0 ? clamped : clamped + 1;
}

function parseFps(rawRate) {
  const text = String(rawRate || '').trim();
  if (!text) return null;
  if (text.includes('/')) {
    const [num, den] = text.split('/').map(Number);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) return round3(num / den);
    return null;
  }
  const n = Number(text);
  return Number.isFinite(n) && n > 0 ? round3(n) : null;
}

/**
 * Deterministic sample timestamps for the three images and the metric
 * sampler. Fractions keep every pick strictly inside the clip so a seek
 * near the tail still lands on a real frame.
 */
export function planTriImageTimestamps(durationSec, fps = null) {
  const duration = Number(durationSec);
  if (!Number.isFinite(duration) || duration <= 0) return null;
  // Keep the last pick at least ~1.5 frame intervals from the tail: a seek
  // past the final frame's timestamp decodes nothing at all.
  const fpsNum = Number(fps);
  const tailGuard = Number.isFinite(fpsNum) && fpsNum > 0
    ? Math.min(0.25, Math.max(0.03, 1.5 / fpsNum))
    : Math.min(0.15, Math.max(0.05, duration * 0.08));
  const at = (fraction) => round3(Math.min(
    Math.max(0, duration * fraction),
    Math.max(0, duration - tailGuard),
  ));
  return {
    anchorGrid: [0.05, 0.35, 0.65, 0.95].map(at),
    sequenceStrip: Array.from({ length: 8 }, (_, i) => at((i + 0.5) / 8)),
    roiZoomStrip: [0.125, 0.375, 0.625, 0.875].map(at),
    metricSamples: Array.from(
      { length: TRI_IMAGE_THRESHOLDS.sampleCount },
      (_, i) => at((i + 0.5) / TRI_IMAGE_THRESHOLDS.sampleCount),
    ),
  };
}

/**
 * Pure objective metrics over per-sample colour statistics.
 * samples: [{ timestampSec, meanRgb: [r, g, b] (0..255), meanAbsDiffFromPrev (0..1|null) }]
 */
export function computeObjectiveFrameMetrics(samples, opts = {}) {
  const freezeTh = Number.isFinite(Number(opts.freezeMeanAbsDiff))
    ? Number(opts.freezeMeanAbsDiff) : TRI_IMAGE_THRESHOLDS.freezeMeanAbsDiff;
  const jumpTh = Number.isFinite(Number(opts.brightnessJumpLuma))
    ? Number(opts.brightnessJumpLuma) : TRI_IMAGE_THRESHOLDS.brightnessJumpLuma;
  const driftTh = Number.isFinite(Number(opts.colorDriftRms))
    ? Number(opts.colorDriftRms) : TRI_IMAGE_THRESHOLDS.colorDriftRms;
  const list = Array.isArray(samples) ? samples : [];
  const lumaOf = (rgb) => (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;

  const enriched = list.map((s, i) => ({
    timestampSec: round3(Number(s.timestampSec) || 0),
    meanRgb: (s.meanRgb || [0, 0, 0]).map((v) => round3(Number(v) || 0)),
    luma: round4(lumaOf(s.meanRgb || [0, 0, 0])),
    meanAbsDiffFromPrev: i === 0 || s.meanAbsDiffFromPrev == null
      ? null : round4(Number(s.meanAbsDiffFromPrev)),
  }));

  const intervalSec = enriched.length > 1
    ? (enriched[enriched.length - 1].timestampSec - enriched[0].timestampSec) / (enriched.length - 1)
    : 0;

  // Freeze: runs of consecutive near-identical steps.
  const frozenSegments = [];
  let runStart = null;
  let frozenSteps = 0;
  for (let i = 1; i < enriched.length; i += 1) {
    const diff = enriched[i].meanAbsDiffFromPrev;
    const frozen = diff !== null && diff <= freezeTh;
    if (frozen) {
      frozenSteps += 1;
      if (runStart === null) runStart = i - 1;
    } else if (runStart !== null) {
      frozenSegments.push({
        startSec: enriched[runStart].timestampSec,
        endSec: enriched[i - 1].timestampSec,
        durationSec: round3((i - 1 - runStart) * intervalSec),
      });
      runStart = null;
    }
  }
  if (runStart !== null) {
    frozenSegments.push({
      startSec: enriched[runStart].timestampSec,
      endSec: enriched[enriched.length - 1].timestampSec,
      durationSec: round3((enriched.length - 1 - runStart) * intervalSec),
    });
  }
  const totalSteps = Math.max(0, enriched.length - 1);
  const freeze = {
    thresholdMeanAbsDiff: freezeTh,
    frozenSteps,
    totalSteps,
    frozenRatio: totalSteps > 0 ? round4(frozenSteps / totalSteps) : 0,
    longestFrozenSec: frozenSegments.length
      ? Math.max(...frozenSegments.map((s) => s.durationSec)) : 0,
    segments: frozenSegments,
    detected: frozenSegments.some((s) => s.durationSec >= intervalSec * 1.5),
  };

  // Brightness jumps / flicker candidates.
  const jumpEvents = [];
  let maxLumaStep = 0;
  for (let i = 1; i < enriched.length; i += 1) {
    const step = enriched[i].luma - enriched[i - 1].luma;
    maxLumaStep = Math.max(maxLumaStep, Math.abs(step));
    if (Math.abs(step) >= jumpTh) {
      jumpEvents.push({
        timestampSec: enriched[i].timestampSec,
        lumaFrom: enriched[i - 1].luma,
        lumaTo: enriched[i].luma,
        lumaStep: round4(step),
      });
    }
  }
  const brightnessJumps = {
    thresholdLuma: jumpTh,
    jumpCount: jumpEvents.length,
    maxLumaStep: round4(maxLumaStep),
    events: jumpEvents,
    detected: jumpEvents.length > 0,
  };

  // Colour drift: first quarter vs last quarter mean colour.
  const quarter = Math.max(1, Math.floor(enriched.length / 4));
  const meanOf = (rows) => [0, 1, 2].map(
    (c) => rows.reduce((acc, r) => acc + r.meanRgb[c], 0) / Math.max(1, rows.length),
  );
  const headMean = meanOf(enriched.slice(0, quarter));
  const tailMean = meanOf(enriched.slice(enriched.length - quarter));
  const channelDelta = tailMean.map((v, c) => round3(v - headMean[c]));
  const driftRms = Math.sqrt(
    channelDelta.reduce((acc, v) => acc + (v / 255) ** 2, 0) / 3,
  );
  const colorDrift = {
    thresholdRms: driftTh,
    headMeanRgb: headMean.map(round3),
    tailMeanRgb: tailMean.map(round3),
    channelDelta,
    driftRms: round4(driftRms),
    detected: driftRms >= driftTh,
  };

  const issues = [];
  if (freeze.detected) {
    issues.push({
      code: 'FREEZE_DETECTED', severity: 'warning',
      message: `Frozen picture across ${freeze.frozenSteps}/${totalSteps} sample steps (longest ~${freeze.longestFrozenSec}s)`,
      detail: { frozenRatio: freeze.frozenRatio, longestFrozenSec: freeze.longestFrozenSec },
    });
  }
  if (brightnessJumps.detected) {
    issues.push({
      code: 'BRIGHTNESS_JUMP_DETECTED', severity: 'warning',
      message: `${brightnessJumps.jumpCount} brightness jump(s), max luma step ${brightnessJumps.maxLumaStep}`,
      detail: { jumpCount: brightnessJumps.jumpCount, maxLumaStep: brightnessJumps.maxLumaStep },
    });
  }
  if (colorDrift.detected) {
    issues.push({
      code: 'COLOR_DRIFT_DETECTED', severity: 'warning',
      message: `Mean colour drift RMS ${colorDrift.driftRms} (channel delta ${channelDelta.join('/')})`,
      detail: { driftRms: colorDrift.driftRms, channelDelta },
    });
  }

  return {
    sampleCount: enriched.length,
    sampleIntervalSec: round3(intervalSec),
    samples: enriched,
    freeze,
    brightnessJumps,
    colorDrift,
    issues,
  };
}

function normalizeRoi(rawRoi, width, height) {
  // Default: centre region, roughly the middle 44% x 52% of the frame.
  let roi = { x: 0.28, y: 0.24, width: 0.44, height: 0.52 };
  if (rawRoi !== undefined && rawRoi !== null) {
    if (typeof rawRoi !== 'object') return { ok: false, error: 'INVALID_ROI' };
    roi = {
      x: Number(rawRoi.x),
      y: Number(rawRoi.y),
      width: Number(rawRoi.width ?? rawRoi.w),
      height: Number(rawRoi.height ?? rawRoi.h),
    };
    const valid = [roi.x, roi.y, roi.width, roi.height].every(Number.isFinite)
      && roi.x >= 0 && roi.x < 1 && roi.y >= 0 && roi.y < 1
      && roi.width > 0 && roi.width <= 1 && roi.height > 0 && roi.height <= 1
      && roi.x + roi.width <= 1.001 && roi.y + roi.height <= 1.001;
    if (!valid) return { ok: false, error: 'INVALID_ROI' };
    roi.width = Math.min(roi.width, 1 - roi.x);
    roi.height = Math.min(roi.height, 1 - roi.y);
  }
  const pixels = {
    x: Math.min(width - 2, Math.max(0, Math.floor(roi.x * width))),
    y: Math.min(height - 2, Math.max(0, Math.floor(roi.y * height))),
    width: Math.max(2, Math.min(width, Math.round(roi.width * width))),
    height: Math.max(2, Math.min(height, Math.round(roi.height * height))),
  };
  pixels.width = Math.min(pixels.width, width - pixels.x);
  pixels.height = Math.min(pixels.height, height - pixels.y);
  return {
    ok: true,
    normalized: {
      x: round4(roi.x), y: round4(roi.y),
      width: round4(roi.width), height: round4(roi.height),
    },
    pixels,
  };
}

async function binaryAvailable(bin, timeoutMs) {
  try {
    await execTrustedBinary(bin, ['-version'], {
      timeout: Math.min(timeoutMs, 10000),
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

function cellFilter(cellWidth, cellHeight, cropPixels = null) {
  const parts = [];
  if (cropPixels) {
    parts.push(`crop=${cropPixels.width}:${cropPixels.height}:${cropPixels.x}:${cropPixels.y}`);
  }
  parts.push(
    `scale=${cellWidth}:${cellHeight}:force_original_aspect_ratio=decrease:flags=lanczos`,
    `pad=${cellWidth}:${cellHeight}:(ow-iw)/2:(oh-ih)/2:color=black`,
    'setsar=1',
  );
  return parts.join(',');
}

/**
 * Extract one frame per timestamp and tile them into a single PNG.
 * Every input is a separate `-ss <t> -i <video>` seek, so each cell is a
 * real decoded frame at its stated timestamp.
 */
async function renderTiledPng(ffmpegBin, videoPath, timestamps, layout, cell, cropPixels, outTmpPath, timeoutMs) {
  // A seek past the final frame (VFR tails, rounded durations) yields no
  // frame for that cell and fails the tile; step every pick back toward
  // the head and retry, reporting the timestamps actually used.
  let used = timestamps;
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const args = ['-hide_banner', '-nostats', '-y'];
    for (const t of used) {
      args.push('-ss', t.toFixed(3), '-i', videoPath);
    }
    const filter = cellFilter(cell.width, cell.height, cropPixels);
    const chains = used.map((_, i) => `[${i}:v]${filter}[c${i}]`);
    const labels = used.map((_, i) => `[c${i}]`).join('');
    const positions = [];
    for (let row = 0; row < layout.rows; row += 1) {
      for (let col = 0; col < layout.columns; col += 1) {
        positions.push(`${col * cell.width}_${row * cell.height}`);
      }
    }
    chains.push(`${labels}xstack=inputs=${used.length}:layout=${positions.join('|')}[out]`);
    args.push(
      '-filter_complex', chains.join(';'),
      '-map', '[out]',
      '-frames:v', '1',
      '-c:v', 'png',
      outTmpPath,
    );
    try {
      await execTrustedBinary(ffmpegBin, args, {
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      });
      if (verifyPng(outTmpPath)) return used;
      lastError = new Error('tiled PNG missing or invalid');
    } catch (err) {
      if (err && err.code === 'ENOENT') throw err;
      lastError = err;
    }
    used = used.map((t) => round3(Math.max(0, t * 0.92 - 0.02)));
  }
  throw lastError || new Error('tiled PNG generation failed');
}

async function sampleFrameStats(ffmpegBin, videoPath, timestampSec, timeoutMs) {
  const expected = SAMPLE_SIZE * SAMPLE_SIZE * 3;
  // Step back if the pick lands past the final frame (see renderTiledPng).
  const attempts = [timestampSec, timestampSec - 0.08, timestampSec - 0.2]
    .map((t) => Math.max(0, t));
  let lastError = null;
  for (const t of attempts) {
    try {
      const { stdout } = await execTrustedBinary(ffmpegBin, [
        '-hide_banner', '-nostats',
        '-ss', t.toFixed(3),
        '-i', videoPath,
        '-frames:v', '1',
        '-vf', `scale=${SAMPLE_SIZE}:${SAMPLE_SIZE}:flags=area,setsar=1`,
        '-f', 'rawvideo',
        '-pix_fmt', 'rgb24',
        'pipe:1',
      ], {
        timeout: timeoutMs,
        maxBuffer: expected * 4,
        windowsHide: true,
        encoding: 'buffer',
      });
      if (Buffer.isBuffer(stdout) && stdout.length >= expected) {
        return stdout.subarray(0, expected);
      }
      lastError = new Error(
        `sample frame at ${t}s returned ${stdout?.length ?? 0}/${expected} bytes`,
      );
    } catch (err) {
      if (err && err.code === 'ENOENT') throw err;
      lastError = err;
    }
  }
  throw lastError || new Error(`sample frame at ${timestampSec}s failed`);
}

function statsFromRawFrames(rawFrames, timestamps) {
  return rawFrames.map((raw, i) => {
    const sums = [0, 0, 0];
    const pixels = raw.length / 3;
    for (let p = 0; p < raw.length; p += 3) {
      sums[0] += raw[p];
      sums[1] += raw[p + 1];
      sums[2] += raw[p + 2];
    }
    let meanAbsDiffFromPrev = null;
    if (i > 0) {
      const prev = rawFrames[i - 1];
      let diffSum = 0;
      for (let p = 0; p < raw.length; p += 1) {
        diffSum += Math.abs(raw[p] - prev[p]);
      }
      meanAbsDiffFromPrev = diffSum / raw.length / 255;
    }
    return {
      timestampSec: timestamps[i],
      meanRgb: sums.map((v) => v / pixels),
      meanAbsDiffFromPrev,
    };
  });
}

function verifyPng(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const buf = fs.readFileSync(filePath);
  if (buf.length <= PNG_SIGNATURE.length) return null;
  if (!buf.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return null;
  return {
    bytes: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
  };
}

/**
 * Run tri-image diagnostics on a project-scoped video.
 *
 * opts: { filePath|videoPath|videoRelPath|relativePath|path,
 *         outputRelDir (under media/, default diagnostics/<base>),
 *         roi {x,y,width,height} normalized, timeoutMs,
 *         ffmpegBin, ffprobeBin (trusted-binary rules apply) }
 */
export async function runTriImageDiagnostics(dataDir, projectId = 'default', opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const rawTarget = safeOpts.filePath ?? safeOpts.videoPath ?? safeOpts.videoRelPath
    ?? safeOpts.relativePath ?? safeOpts.path;
  if (typeof rawTarget !== 'string' || !rawTarget.trim()) {
    return fail(400, 'INVALID_INPUT_PATH');
  }

  // Path safety: input must resolve strictly inside projects/<projectId>/.
  // A bare filename may also live under media/; both candidates go through
  // the same traversal/symlink checks, and a traversal error is final.
  let resolved = resolveSafeQcInput(dataDir, projectId, rawTarget);
  if (!resolved.ok && resolved.error === 'INPUT_FILE_NOT_FOUND'
    && !path.isAbsolute(rawTarget.trim())
    && !rawTarget.trim().replace(/\\/g, '/').startsWith('media/')) {
    const mediaCandidate = resolveSafeQcInput(
      dataDir, projectId, `media/${rawTarget.trim().replace(/\\/g, '/')}`,
    );
    if (mediaCandidate.ok) resolved = mediaCandidate;
  }
  if (!resolved.ok) return fail(resolved.status || 400, resolved.error);
  if (!VIDEO_EXT_SET.has(path.extname(resolved.path).toLowerCase())) {
    return fail(400, 'UNSUPPORTED_VIDEO_EXTENSION', { relativePath: resolved.relativePath });
  }

  // Fail closed on untrusted or missing binaries — no placeholder output.
  if (hasUntrustedExplicitBinary(safeOpts.ffmpegBin, 'ffmpeg')) {
    return fail(503, 'FFMPEG_NOT_AVAILABLE', { detail: 'untrusted explicit ffmpeg binary rejected' });
  }
  if (hasUntrustedExplicitBinary(safeOpts.ffprobeBin, 'ffprobe')) {
    return fail(503, 'FFPROBE_NOT_AVAILABLE', { detail: 'untrusted explicit ffprobe binary rejected' });
  }
  const ffmpegBin = resolveTrustedMediaBinary(safeOpts.ffmpegBin, 'ffmpeg');
  const ffprobeBin = resolveTrustedMediaBinary(safeOpts.ffprobeBin, 'ffprobe');
  const rawTimeout = Number(safeOpts.timeoutMs ?? 60000);
  const timeoutMs = Number.isFinite(rawTimeout)
    ? Math.min(300000, Math.max(1000, Math.floor(rawTimeout))) : 60000;

  if (!(await binaryAvailable(ffmpegBin, timeoutMs))) {
    return fail(503, 'FFMPEG_NOT_AVAILABLE', {
      detail: 'ffmpeg binary not available; tri-image diagnostics cannot run and no images were fabricated',
    });
  }
  if (!(await binaryAvailable(ffprobeBin, timeoutMs))) {
    return fail(503, 'FFPROBE_NOT_AVAILABLE', {
      detail: 'ffprobe binary not available; tri-image diagnostics cannot run and no images were fabricated',
    });
  }

  // Probe duration / dimensions / fps.
  let probe;
  try {
    const { stdout } = await execTrustedBinary(ffprobeBin, [
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height,r_frame_rate,avg_frame_rate,duration:format=duration',
      '-of', 'json',
      resolved.path,
    ], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    probe = JSON.parse(stdout || '{}');
  } catch (err) {
    return fail(500, 'FFPROBE_FAILED', {
      detail: String(err?.stderr || err?.message || err).slice(0, 500),
    });
  }
  const stream = Array.isArray(probe.streams) ? probe.streams[0] : null;
  const width = Number(stream?.width);
  const height = Number(stream?.height);
  const durationSec = Number(stream?.duration ?? probe.format?.duration);
  if (!stream || !Number.isFinite(width) || width <= 0
    || !Number.isFinite(height) || height <= 0
    || !Number.isFinite(durationSec) || durationSec <= 0) {
    return fail(400, 'INVALID_VIDEO_STREAM', { relativePath: resolved.relativePath });
  }
  const fps = parseFps(stream.r_frame_rate) ?? parseFps(stream.avg_frame_rate);

  const roi = normalizeRoi(safeOpts.roi, width, height);
  if (!roi.ok) return fail(400, roi.error);

  // Output paths: always under projects/<projectId>/media/, segment-checked
  // and symlink-checked before anything is written.
  const baseName = path.basename(resolved.path, path.extname(resolved.path))
    .replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 60) || 'video';
  const rawOutDir = typeof safeOpts.outputRelDir === 'string' && safeOpts.outputRelDir.trim()
    ? safeOpts.outputRelDir.trim().replace(/\\/g, '/').replace(/^media\//, '')
    : `diagnostics/${baseName}`;
  const outSegments = rawOutDir.split('/').filter(Boolean);
  if (outSegments.length === 0) return fail(400, 'INVALID_OUTPUT_DIR');
  for (const seg of outSegments) {
    const chk = assertSafeSegment(seg);
    if (!chk.ok) return fail(400, 'PATH_TRAVERSAL_BLOCKED', { detail: chk.error });
  }
  const mediaRoot = path.resolve(dataDir, 'projects', resolved.projectId, 'media');
  const outDir = path.resolve(mediaRoot, ...outSegments);
  if (!outDir.startsWith(mediaRoot + path.sep)) {
    return fail(403, 'PATH_TRAVERSAL_BLOCKED');
  }
  const dirSym = checkSymlinkEscape(outDir, mediaRoot);
  if (!dirSym.ok) return fail(403, 'PATH_TRAVERSAL_BLOCKED');
  fs.mkdirSync(outDir, { recursive: true });
  const dirSymAfter = checkSymlinkEscape(outDir, mediaRoot);
  if (!dirSymAfter.ok) return fail(403, 'PATH_TRAVERSAL_BLOCKED');

  const plan = planTriImageTimestamps(durationSec, fps);
  const aspect = height / width;
  const cropAspect = roi.pixels.height / roi.pixels.width;
  const specs = [
    {
      key: 'anchorGrid', kind: 'anchor_grid_2x2', fileName: 'anchor-grid-2x2.png',
      timestamps: plan.anchorGrid, columns: 2, rows: 2,
      cell: { width: 320, height: evenClamp(320 * aspect, 160, 560) },
      cropPixels: null,
    },
    {
      key: 'sequenceStrip', kind: 'sequence_strip_8', fileName: 'sequence-strip-8.png',
      timestamps: plan.sequenceStrip, columns: 8, rows: 1,
      cell: { width: 160, height: evenClamp(160 * aspect, 90, 284) },
      cropPixels: null,
    },
    {
      key: 'roiZoomStrip', kind: 'roi_zoom_strip_4', fileName: 'roi-zoom-strip-4.png',
      timestamps: plan.roiZoomStrip, columns: 4, rows: 1,
      cell: { width: 256, height: evenClamp(256 * cropAspect, 128, 512) },
      cropPixels: roi.pixels,
    },
  ];

  const stamp = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const tmpPaths = [];
  try {
    const images = {};
    for (const spec of specs) {
      const finalPath = path.join(outDir, spec.fileName);
      const leafSym = checkSymlinkEscape(finalPath, mediaRoot);
      if (!leafSym.ok) return fail(403, 'PATH_TRAVERSAL_BLOCKED');
      // Write to a fresh temp name, verify, then rename — ffmpeg never
      // follows a pre-existing leaf symlink at the final path.
      const tmpPath = `${finalPath}.tmp.${stamp}.png`;
      tmpPaths.push(tmpPath);
      spec.timestamps = await renderTiledPng(
        ffmpegBin, resolved.path, spec.timestamps,
        { columns: spec.columns, rows: spec.rows },
        spec.cell, spec.cropPixels, tmpPath, timeoutMs,
      );
      const verified = verifyPng(tmpPath);
      if (!verified) {
        return fail(500, 'TRI_IMAGE_GENERATION_FAILED', {
          detail: `${spec.kind} did not produce a valid non-empty PNG`,
        });
      }
      const relPath = `media/${[...outSegments, spec.fileName].join('/')}`;
      images[spec.key] = {
        kind: spec.kind,
        path: finalPath,
        relPath,
        mediaUrl: `/api/media/${resolved.projectId}/${[...outSegments, spec.fileName].join('/')}`,
        bytes: verified.bytes,
        sha256: verified.sha256,
        width: spec.cell.width * spec.columns,
        height: spec.cell.height * spec.rows,
        cellWidth: spec.cell.width,
        cellHeight: spec.cell.height,
        columns: spec.columns,
        rows: spec.rows,
        timestampsSec: spec.timestamps,
        _tmpPath: tmpPath,
      };
    }

    // Objective metrics from real decoded sample frames.
    const rawFrames = [];
    for (const t of plan.metricSamples) {
      rawFrames.push(await sampleFrameStats(ffmpegBin, resolved.path, t, timeoutMs));
    }
    const metrics = computeObjectiveFrameMetrics(
      statsFromRawFrames(rawFrames, plan.metricSamples),
      safeOpts.thresholds && typeof safeOpts.thresholds === 'object' ? safeOpts.thresholds : {},
    );

    // All three images verified: publish them atomically.
    for (const spec of specs) {
      const image = images[spec.key];
      const leafSym = checkSymlinkEscape(image.path, mediaRoot);
      if (!leafSym.ok) return fail(403, 'PATH_TRAVERSAL_BLOCKED');
      fs.renameSync(image._tmpPath, image.path);
      delete image._tmpPath;
    }

    return {
      ok: true,
      status: 200,
      projectId: resolved.projectId,
      relativePath: resolved.relativePath,
      source: {
        bytes: resolved.bytes,
        durationSec: round3(durationSec),
        width,
        height,
        fps,
      },
      roi: { normalized: roi.normalized, pixels: roi.pixels },
      images,
      metrics,
      issues: metrics.issues,
      // Evidence only — a human decides. Clean metrics change nothing here.
      verdict: 'needs_human_review',
      ...NO_APPROVAL,
      approval: {
        ...NO_APPROVAL,
        reason: 'Tri-image diagnostics are objective evidence for human review; they never auto-approve a take.',
      },
    };
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return fail(503, 'FFMPEG_NOT_AVAILABLE', {
        detail: 'ffmpeg binary not available; no images were fabricated',
      });
    }
    return fail(500, 'TRI_IMAGE_GENERATION_FAILED', {
      detail: String(err?.stderr || err?.message || err).slice(0, 500),
    });
  } finally {
    for (const tmpPath of tmpPaths) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    }
  }
}

export const generateTriImageDiagnostics = runTriImageDiagnostics;

export const TRI_IMAGE_DIAGNOSTICS_TOOL_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    projectId: { type: 'string' },
    filePath: { type: 'string' },
    outputRelDir: { type: 'string' },
    roi: {
      type: 'object',
      properties: {
        x: { type: 'number' }, y: { type: 'number' },
        width: { type: 'number' }, height: { type: 'number' },
      },
    },
    timeoutMs: { type: 'number' },
  },
  required: ['filePath'],
});

/**
 * MCP handler factory exposing `tri_image_diagnostics`.
 * Strips binary override fields so external callers cannot invoke
 * arbitrary executables. Not wired into the MCP registry here; the
 * bridge that registers it owns that change.
 */
export function createTriImageDiagnosticsMcpHandlers(dataDir) {
  return {
    tri_image_diagnostics: (params = {}) => {
      const safeParams = params && typeof params === 'object' ? { ...params } : {};
      delete safeParams.ffmpegBin;
      delete safeParams.ffprobeBin;
      return runTriImageDiagnostics(
        dataDir, String(safeParams.projectId || 'default'), safeParams,
      );
    },
  };
}
