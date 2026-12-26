import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { assertSafeSegment } from './securityR2.mjs';
import { runVoiceQc } from '../src/core/voicePipeline.js';

const execFileAsync = promisify(execFile);

const KNOWN_ASPECT_RATIOS = Object.freeze({
  '9:16': 9 / 16,
  '16:9': 16 / 9,
  '1:1': 1,
  '3:4': 3 / 4,
  '4:3': 4 / 3,
  '4:5': 4 / 5,
  '5:4': 5 / 4,
  '21:9': 21 / 9,
});

const MP4_EXT_SET = new Set(['.mp4', '.m4v', '.mov']);

function isInsideRoot(targetPath, rootPath) {
  const rel = path.relative(rootPath, targetPath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function resolveProjectRoot(dataDir, projectId) {
  const pCheck = assertSafeSegment(String(projectId || 'default'));
  if (!pCheck.ok) return { ok: false, error: pCheck.error };
  const projectRoot = path.resolve(dataDir, 'projects', pCheck.value);
  return { ok: true, projectId: pCheck.value, projectRoot };
}

/**
 * Validates that a QC target file resides strictly inside `dataDir/projects/<projectId>/`
 * (blocking traversal, null bytes, encoded traversal, and escaping symlinks), exists, and is non-empty.
 */
export function resolveSafeQcInput(dataDir, projectId, rawPath) {
  if (typeof dataDir !== 'string' || !dataDir.trim()) {
    return { ok: false, status: 400, error: 'INVALID_DATA_DIR' };
  }
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    return { ok: false, status: 400, error: 'INVALID_INPUT_PATH' };
  }
  const normalizedRaw = rawPath.trim();
  if (normalizedRaw.includes('\0') || /%00/i.test(normalizedRaw)) {
    return { ok: false, status: 400, error: 'PATH_TRAVERSAL_BLOCKED' };
  }
  if (/%25/i.test(normalizedRaw)) {
    return { ok: false, status: 400, error: 'PATH_TRAVERSAL_BLOCKED' };
  }
  let decodedRaw = normalizedRaw;
  try {
    decodedRaw = decodeURIComponent(normalizedRaw);
  } catch {
    return { ok: false, status: 400, error: 'INVALID_INPUT_PATH' };
  }
  if (decodedRaw.includes('\0') || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(decodedRaw)) {
    return { ok: false, status: 403, error: 'PATH_TRAVERSAL_BLOCKED' };
  }

  const rootInfo = resolveProjectRoot(dataDir, projectId);
  if (!rootInfo.ok) return { ok: false, status: 400, error: rootInfo.error };

  const { projectRoot } = rootInfo;
  if (!fs.existsSync(projectRoot)) {
    return { ok: false, status: 404, error: 'PROJECT_DIR_NOT_FOUND' };
  }
  const realRoot = fs.realpathSync(projectRoot);

  const candidate = path.isAbsolute(normalizedRaw)
    ? path.resolve(normalizedRaw)
    : path.resolve(projectRoot, normalizedRaw);

  if (!isInsideRoot(candidate, projectRoot)) {
    return { ok: false, status: 403, error: 'PATH_TRAVERSAL_BLOCKED' };
  }
  if (!fs.existsSync(candidate)) {
    return { ok: false, status: 404, error: 'INPUT_FILE_NOT_FOUND', input: rawPath };
  }

  const realTarget = fs.realpathSync(candidate);
  if (!isInsideRoot(realTarget, realRoot)) {
    return { ok: false, status: 403, error: 'PATH_TRAVERSAL_BLOCKED' };
  }

  const stat = fs.statSync(realTarget);
  if (!stat.isFile()) {
    return { ok: false, status: 400, error: 'INPUT_NOT_A_FILE', input: rawPath };
  }
  if (stat.size === 0) {
    return { ok: false, status: 400, error: 'INPUT_FILE_EMPTY', input: rawPath };
  }

  return {
    ok: true,
    projectId: rootInfo.projectId,
    path: realTarget,
    relativePath: path.relative(realRoot, realTarget).replace(/\\/g, '/'),
    bytes: stat.size,
  };
}

function hasFtypHeader(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(12);
    const read = fs.readSync(fd, buf, 0, 12, 0);
    if (read < 8) return false;
    return buf.subarray(4, 8).toString('ascii') === 'ftyp';
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function parseFps(rawRate) {
  const text = String(rawRate || '').trim();
  if (!text) return null;
  if (text.includes('/')) {
    const [num, den] = text.split('/').map(Number);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Number((num / den).toFixed(3));
    }
    return null;
  }
  const n = Number(text);
  return Number.isFinite(n) && n > 0 ? Number(n.toFixed(3)) : null;
}

function gcd(a, b) {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

function formatAspectRatio(width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  const ratio = width / height;
  for (const [label, target] of Object.entries(KNOWN_ASPECT_RATIOS)) {
    if (Math.abs(ratio - target) / target <= 0.02) return label;
  }
  const d = gcd(width, height);
  return `${Math.round(width / d)}:${Math.round(height / d)}`;
}

function parseAspectRatioValue(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? raw : null;
  }
  const text = String(raw).trim();
  if (!text) return null;
  if (KNOWN_ASPECT_RATIOS[text]) return KNOWN_ASPECT_RATIOS[text];
  const m = /^(\d+(?:\.\d+)?)\s*[:xX/]\s*(\d+(?:\.\d+)?)$/.exec(text);
  if (m) {
    const w = Number(m[1]);
    const h = Number(m[2]);
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      return w / h;
    }
    return null;
  }
  const n = Number(text);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function round3(n) {
  if (!Number.isFinite(n)) return null;
  return Number(n.toFixed(3));
}

function isTimeoutError(err) {
  return Boolean(err && (err.killed || err.code === 'ETIMEDOUT' || err.signal === 'SIGTERM'));
}

function parseBlackDetectLog(stderr, totalDurationSec) {
  const segments = [];
  const re = /black_start:\s*(-?[0-9.]+)\s+black_end:\s*(-?[0-9.]+)\s+black_duration:\s*([0-9.]+)/g;
  let match;
  while ((match = re.exec(String(stderr || ''))) !== null) {
    const startSec = Math.max(0, Number(match[1]));
    const endSec = Math.max(startSec, Number(match[2]));
    const durationSec = Math.max(0, Number(match[3]));
    segments.push({
      startSec: round3(startSec),
      endSec: round3(endSec),
      durationSec: round3(durationSec),
    });
  }
  const rawSum = segments.reduce((acc, s) => acc + (s.durationSec || 0), 0);
  const clampedTotal = totalDurationSec && totalDurationSec > 0 ? Math.min(rawSum, totalDurationSec) : rawSum;
  return {
    segments,
    totalDurationSec: round3(clampedTotal) ?? 0,
    ratio: totalDurationSec && totalDurationSec > 0 ? round3(Math.min(1, clampedTotal / totalDurationSec)) : 0,
  };
}

function parseSilenceDetectLog(stderr, totalDurationSec) {
  const segments = [];
  const text = String(stderr || '');
  const lineRe = /silence_start:\s*(-?[0-9.]+)|silence_end:\s*(-?[0-9.]+)\s*\|\s*silence_duration:\s*([0-9.]+)/g;
  let openStart = null;
  let match;
  while ((match = lineRe.exec(text)) !== null) {
    if (match[1] !== undefined) {
      openStart = Math.max(0, Number(match[1]));
    } else if (match[2] !== undefined) {
      const endSec = Math.max(0, Number(match[2]));
      const durRaw = Number(match[3]);
      const startSec = openStart !== null ? openStart : Math.max(0, endSec - durRaw);
      const durationSec = Number.isFinite(durRaw) && durRaw >= 0 ? durRaw : Math.max(0, endSec - startSec);
      segments.push({
        startSec: round3(startSec),
        endSec: round3(Math.max(startSec, endSec)),
        durationSec: round3(durationSec),
      });
      openStart = null;
    }
  }
  if (openStart !== null && totalDurationSec && totalDurationSec > openStart) {
    segments.push({
      startSec: round3(openStart),
      endSec: round3(totalDurationSec),
      durationSec: round3(totalDurationSec - openStart),
    });
  }
  const rawSum = segments.reduce((acc, s) => acc + (s.durationSec || 0), 0);
  const clampedTotal = totalDurationSec && totalDurationSec > 0 ? Math.min(rawSum, totalDurationSec) : rawSum;
  return {
    segments,
    totalDurationSec: round3(clampedTotal) ?? 0,
    ratio: totalDurationSec && totalDurationSec > 0 ? round3(Math.min(1, clampedTotal / totalDurationSec)) : 0,
  };
}

function toOptionalFinite(val) {
  if (val === undefined || val === null || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

/**
 * Runs media QC on a project-scoped output video using pure `execFile` invocations
 * of `ffprobe` and `ffmpeg` (zero shell interpolation). Checks container header,
 * duration & drift, audio stream presence, aspect ratio, black frames, and silence.
 *
 * Returns `{ ok, status, projectId, filePath, relativePath, passed, verdict, metrics, issues }`.
 */
export async function runEpisodeQc(dataDir, projectId = 'default', opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const rawTarget = safeOpts.filePath ?? safeOpts.videoPath ?? safeOpts.outputPath ?? safeOpts.relativePath ?? safeOpts.path;

  const resolved = resolveSafeQcInput(dataDir, projectId, rawTarget);
  if (!resolved.ok) return resolved;

  const ffprobeBin = String(safeOpts.ffprobeBin || process.env.FFPROBE_PATH || 'ffprobe');
  const ffmpegBin = String(safeOpts.ffmpegBin || process.env.FFMPEG_PATH || 'ffmpeg');
  const rawTimeout = Number(safeOpts.timeoutMs ?? 30000);
  const timeoutMs = Number.isFinite(rawTimeout) ? Math.min(300000, Math.max(50, Math.floor(rawTimeout))) : 30000;

  const expectedDurationSec = toOptionalFinite(safeOpts.expectedDurationSec);
  const rawMaxDrift = Number(safeOpts.maxDurationDriftSec ?? 0.5);
  const maxDurationDriftSec = Number.isFinite(rawMaxDrift) && rawMaxDrift >= 0 ? rawMaxDrift : 0.5;
  const minDurationSec = toOptionalFinite(safeOpts.minDurationSec);
  const maxDurationSec = toOptionalFinite(safeOpts.maxDurationSec);
  const expectedAspectRatioRaw = safeOpts.expectedAspectRatio ?? null;
  const expectedAspectNumeric = parseAspectRatioValue(expectedAspectRatioRaw);
  const rawAspectTol = Number(safeOpts.aspectTolerance ?? 0.03);
  const aspectTolerance = Number.isFinite(rawAspectTol) && rawAspectTol >= 0 ? rawAspectTol : 0.03;
  const requireAudio = safeOpts.requireAudio !== false;

  const checkBlackFrames = safeOpts.checkBlackFrames !== false;
  const rawBlackMinDur = Number(safeOpts.blackMinDurationSec ?? 0.5);
  const blackMinDurationSec = Number.isFinite(rawBlackMinDur) && rawBlackMinDur > 0 ? Math.max(0.05, rawBlackMinDur) : 0.5;
  const rawBlackPicTh = Number(safeOpts.blackPicTh ?? 0.98);
  const blackPicTh = Number.isFinite(rawBlackPicTh) ? Math.min(1, Math.max(0.5, rawBlackPicTh)) : 0.98;
  const rawBlackPixTh = Number(safeOpts.blackPixTh ?? 0.1);
  const blackPixTh = Number.isFinite(rawBlackPixTh) ? Math.min(1, Math.max(0.01, rawBlackPixTh)) : 0.1;
  const rawMaxBlackRatio = Number(safeOpts.maxBlackRatio ?? 0.25);
  const maxBlackRatio = Number.isFinite(rawMaxBlackRatio) ? Math.min(1, Math.max(0, rawMaxBlackRatio)) : 0.25;
  const maxBlackDurationSec = toOptionalFinite(safeOpts.maxBlackDurationSec);

  const checkSilence = safeOpts.checkSilence !== false;
  const silenceNoiseDb = Number.isFinite(Number(safeOpts.silenceNoiseDb)) ? Number(safeOpts.silenceNoiseDb) : -50;
  const rawSilenceMinDur = Number(safeOpts.silenceMinDurationSec ?? 0.5);
  const silenceMinDurationSec = Number.isFinite(rawSilenceMinDur) && rawSilenceMinDur > 0 ? Math.max(0.05, rawSilenceMinDur) : 0.5;
  const rawMaxSilenceRatio = Number(safeOpts.maxSilenceRatio ?? 0.8);
  const maxSilenceRatio = Number.isFinite(rawMaxSilenceRatio) ? Math.min(1, Math.max(0, rawMaxSilenceRatio)) : 0.8;
  const maxSilenceDurationSec = toOptionalFinite(safeOpts.maxSilenceDurationSec);

  const ext = path.extname(resolved.path).toLowerCase();
  const shouldCheckFtyp = safeOpts.checkFtyp !== false && MP4_EXT_SET.has(ext);
  const ftypOk = shouldCheckFtyp ? hasFtypHeader(resolved.path) : null;

  const probeArgs = [
    '-v', 'error',
    '-show_entries',
    'format=duration,size,format_name,bit_rate:stream=index,codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,sample_rate,channels,duration,pix_fmt,sample_aspect_ratio',
    '-of', 'json',
    resolved.path,
  ];

  let probeRaw;
  try {
    const res = await execFileAsync(ffprobeBin, probeArgs, {
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    probeRaw = res.stdout;
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { ok: false, status: 503, error: 'FFPROBE_NOT_AVAILABLE' };
    }
    if (isTimeoutError(err)) {
      return { ok: false, status: 504, error: 'QC_PROBE_TIMEOUT', detail: `ffprobe timed out after ${timeoutMs}ms` };
    }
    return {
      ok: false,
      status: 500,
      error: 'FFPROBE_FAILED',
      detail: String(err?.stderr || err?.message || err).slice(0, 500),
    };
  }

  let parsed = {};
  try {
    parsed = JSON.parse(probeRaw || '{}');
  } catch (err) {
    return {
      ok: false,
      status: 500,
      error: 'FFPROBE_INVALID_JSON',
      detail: String(err?.message || err).slice(0, 300),
    };
  }

  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const format = parsed.format && typeof parsed.format === 'object' ? parsed.format : {};
  const videoStream =
    streams.find((s) => s && s.codec_type === 'video' && s.disposition?.attached_pic !== 1) ||
    streams.find((s) => s && s.codec_type === 'video') ||
    null;
  const audioStream = streams.find((s) => s && s.codec_type === 'audio') || null;

  const hasVideo = Boolean(videoStream);
  const hasAudio = Boolean(audioStream);

  const rawDuration =
    toOptionalFinite(format.duration) ??
    toOptionalFinite(videoStream?.duration) ??
    toOptionalFinite(audioStream?.duration);
  const durationSec = rawDuration !== null && rawDuration > 0 ? round3(rawDuration) : null;

  const width = hasVideo && Number.isFinite(Number(videoStream.width)) ? Number(videoStream.width) : null;
  const height = hasVideo && Number.isFinite(Number(videoStream.height)) ? Number(videoStream.height) : null;
  const aspectRatioNumeric = width && height ? round3(width / height) : null;
  const aspectRatio = width && height ? formatAspectRatio(width, height) : null;
  const fps = hasVideo ? (parseFps(videoStream.r_frame_rate) ?? parseFps(videoStream.avg_frame_rate)) : null;
  const sampleRate = hasAudio && Number.isFinite(Number(audioStream.sample_rate)) ? Number(audioStream.sample_rate) : null;
  const channels = hasAudio && Number.isFinite(Number(audioStream.channels)) ? Number(audioStream.channels) : null;

  const issues = [];
  const addIssue = (code, severity, message, detail) => {
    const entry = { code, severity, message };
    if (detail !== undefined) entry.detail = detail;
    issues.push(entry);
  };

  if (shouldCheckFtyp && !ftypOk) {
    addIssue('INVALID_MP4_HEADER', 'error', 'Container is missing a valid ISO BMFF ftyp header');
  }

  if (!hasVideo) {
    addIssue('MISSING_VIDEO_STREAM', 'error', 'No video stream detected');
  }

  if (durationSec === null || durationSec <= 0) {
    addIssue('INVALID_DURATION', 'error', 'Media duration is missing or non-positive');
  }

  let durationDriftSec = null;
  if (expectedDurationSec !== null && expectedDurationSec > 0 && durationSec !== null) {
    durationDriftSec = round3(Math.abs(durationSec - expectedDurationSec));
    if (durationDriftSec > maxDurationDriftSec) {
      addIssue(
        'DURATION_DRIFT_EXCEEDED',
        'error',
        `Duration ${durationSec}s drifts ${durationDriftSec}s from expected ${expectedDurationSec}s (max ${maxDurationDriftSec}s)`,
        { actualSec: durationSec, expectedSec: expectedDurationSec, driftSec: durationDriftSec, maxDriftSec: maxDurationDriftSec },
      );
    }
  }

  if (minDurationSec !== null && durationSec !== null && durationSec < minDurationSec) {
    addIssue(
      'DURATION_TOO_SHORT',
      'error',
      `Duration ${durationSec}s is shorter than minimum ${minDurationSec}s`,
      { actualSec: durationSec, minDurationSec },
    );
  }

  if (maxDurationSec !== null && durationSec !== null && durationSec > maxDurationSec) {
    addIssue(
      'DURATION_TOO_LONG',
      'error',
      `Duration ${durationSec}s exceeds maximum ${maxDurationSec}s`,
      { actualSec: durationSec, maxDurationSec },
    );
  }

  if (!hasAudio) {
    addIssue(
      'MISSING_AUDIO_STREAM',
      requireAudio ? 'error' : 'warning',
      'No audio stream detected',
    );
  }

  if (expectedAspectNumeric !== null && width && height) {
    const actualNumeric = width / height;
    const relDiff = Math.abs(actualNumeric - expectedAspectNumeric) / expectedAspectNumeric;
    if (relDiff > aspectTolerance) {
      addIssue(
        'ASPECT_RATIO_MISMATCH',
        'error',
        `Aspect ratio ${aspectRatio} (${width}x${height}) does not match expected ${expectedAspectRatioRaw}`,
        { actual: aspectRatio, expected: String(expectedAspectRatioRaw), width, height, relDiff: round3(relDiff) },
      );
    }
  }

  const runBlack = checkBlackFrames && hasVideo;
  const runSilence = checkSilence && hasAudio;

  let blackResult = { segments: [], totalDurationSec: 0, ratio: 0 };
  let silenceResult = { segments: [], totalDurationSec: 0, ratio: 0 };

  if (runBlack || runSilence) {
    const ffmpegArgs = ['-hide_banner', '-nostats', '-i', resolved.path];
    if (runBlack) {
      ffmpegArgs.push('-vf', `blackdetect=d=${blackMinDurationSec}:pic_th=${blackPicTh}:pix_th=${blackPixTh}`);
    } else {
      ffmpegArgs.push('-vn');
    }
    if (runSilence) {
      ffmpegArgs.push('-af', `silencedetect=noise=${silenceNoiseDb}dB:d=${silenceMinDurationSec}`);
    } else {
      ffmpegArgs.push('-an');
    }
    ffmpegArgs.push('-f', 'null', '-');

    let analysisStderr = '';
    try {
      const res = await execFileAsync(ffmpegBin, ffmpegArgs, {
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      });
      analysisStderr = res.stderr || '';
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return { ok: false, status: 503, error: 'FFMPEG_NOT_AVAILABLE' };
      }
      if (isTimeoutError(err)) {
        return { ok: false, status: 504, error: 'QC_ANALYSIS_TIMEOUT', detail: `ffmpeg timed out after ${timeoutMs}ms` };
      }
      return {
        ok: false,
        status: 500,
        error: 'FFMPEG_QC_FAILED',
        detail: String(err?.stderr || err?.message || err).slice(0, 500),
      };
    }

    if (runBlack) {
      blackResult = parseBlackDetectLog(analysisStderr, durationSec);
      if (blackResult.segments.length > 0) {
        const exceedsRatio = blackResult.ratio > maxBlackRatio;
        const exceedsSec = maxBlackDurationSec !== null && blackResult.totalDurationSec > maxBlackDurationSec;
        const severity = (exceedsRatio || exceedsSec) ? 'error' : 'warning';
        addIssue(
          'BLACK_FRAMES_DETECTED',
          severity,
          `Detected ${blackResult.segments.length} black segment(s) totaling ${blackResult.totalDurationSec}s (${round3(blackResult.ratio * 100)}%)`,
          {
            segmentCount: blackResult.segments.length,
            blackDurationSec: blackResult.totalDurationSec,
            blackRatio: blackResult.ratio,
            maxBlackRatio,
            ...(maxBlackDurationSec !== null ? { maxBlackDurationSec } : {}),
          },
        );
      }
    }

    if (runSilence) {
      silenceResult = parseSilenceDetectLog(analysisStderr, durationSec);
      if (silenceResult.segments.length > 0) {
        const exceedsRatio = silenceResult.ratio > maxSilenceRatio;
        const exceedsSec = maxSilenceDurationSec !== null && silenceResult.totalDurationSec > maxSilenceDurationSec;
        const severity = (exceedsRatio || exceedsSec) ? 'error' : 'warning';
        addIssue(
          'SILENCE_DETECTED',
          severity,
          `Detected ${silenceResult.segments.length} silent segment(s) totaling ${silenceResult.totalDurationSec}s (${round3(silenceResult.ratio * 100)}%)`,
          {
            segmentCount: silenceResult.segments.length,
            silenceDurationSec: silenceResult.totalDurationSec,
            silenceRatio: silenceResult.ratio,
            maxSilenceRatio,
            ...(maxSilenceDurationSec !== null ? { maxSilenceDurationSec } : {}),
          },
        );
      }
    }
  }

  const hasError = issues.some((i) => i.severity === 'error');
  const hasWarning = issues.some((i) => i.severity === 'warning');
  const passed = !hasError;
  const verdict = hasError ? 'fail' : (hasWarning ? 'warn' : 'pass');

  return {
    ok: true,
    status: 200,
    projectId: resolved.projectId,
    filePath: resolved.path,
    relativePath: resolved.relativePath,
    passed,
    verdict,
    metrics: {
      bytes: resolved.bytes,
      formatName: format.format_name || null,
      hasFtyp: ftypOk,
      durationSec,
      expectedDurationSec,
      durationDriftSec,
      hasVideo,
      hasAudio,
      videoCodec: videoStream?.codec_name || null,
      audioCodec: audioStream?.codec_name || null,
      width,
      height,
      aspectRatio,
      aspectRatioNumeric,
      fps,
      sampleRate,
      channels,
      blackSegments: blackResult.segments,
      blackDurationSec: blackResult.totalDurationSec,
      blackRatio: blackResult.ratio,
      silenceSegments: silenceResult.segments,
      silenceDurationSec: silenceResult.totalDurationSec,
      silenceRatio: silenceResult.ratio,
    },
    issues,
  };
}

export { runVoiceQc };

export const EPISODE_QC_TOOL_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    projectId: { type: 'string' },
    filePath: { type: 'string' },
    expectedDurationSec: { type: 'number' },
    maxDurationDriftSec: { type: 'number' },
    minDurationSec: { type: 'number' },
    maxDurationSec: { type: 'number' },
    expectedAspectRatio: { type: 'string' },
    aspectTolerance: { type: 'number' },
    requireAudio: { type: 'boolean' },
    checkBlackFrames: { type: 'boolean' },
    blackMinDurationSec: { type: 'number' },
    maxBlackRatio: { type: 'number' },
    maxBlackDurationSec: { type: 'number' },
    checkSilence: { type: 'boolean' },
    silenceNoiseDb: { type: 'number' },
    silenceMinDurationSec: { type: 'number' },
    maxSilenceRatio: { type: 'number' },
    maxSilenceDurationSec: { type: 'number' },
    timeoutMs: { type: 'number' },
  },
  required: ['filePath'],
});

/**
 * MCP handler factory exposing `episode_qc_check`.
 * Strips binary override fields so external MCP callers cannot invoke arbitrary executables.
 */
export function createEpisodeQcMcpHandlers(dataDir) {
  return {
    episode_qc_check: (params = {}) => {
      const safeParams = params && typeof params === 'object' ? { ...params } : {};
      delete safeParams.ffprobeBin;
      delete safeParams.ffmpegBin;
      return runEpisodeQc(dataDir, String(safeParams.projectId || 'default'), safeParams);
    },
  };
}
