import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  assertSafeSegment,
  resolveTrustedMediaBinary,
  hasUntrustedExplicitBinary,
} from './securityR2.mjs';
import { runVoiceQc } from '../src/core/voicePipeline.js';
import {
  WARN_RETENTION,
  BLOCK_RETENTION,
  evaluateDialogueDensity,
  extractDialogueMetrics,
} from '../src/core/dialogueDensity.js';
import { validateSegmentContinuity } from '../src/core/continuityValidator.js';
import {
  classifyUnexpectedCuts,
  CONTINUITY_GUARDS_DEFAULTS,
} from '../src/core/continuityGuards.js';

const execFileAsync = promisify(execFile);

// Operator-configured FFPROBE_PATH/FFMPEG_PATH may point at a JS shim; only that
// env-trusted path (never a request-supplied bin) may run via process.execPath,
// which also makes such shims work on Windows where shebang scripts cannot exec.
function execTrustedBinary(bin, args, opts) {
  const envTrusted = [process.env.FFPROBE_PATH, process.env.FFMPEG_PATH]
    .some((v) => typeof v === 'string' && v.trim() && v.trim() === bin);
  if (envTrusted && /\.(?:js|mjs|cjs)$/i.test(bin)) {
    return execFileAsync(process.execPath, [bin, ...args], opts);
  }
  return execFileAsync(bin, args, opts);
}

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

function parseSceneCutPtsLog(stderr) {
  const cuts = [];
  const re = /\[Parsed_showinfo[^\]]*\][^\r\n]*?\bpts_time:\s*(-?[0-9.]+)/g;
  let match;
  while ((match = re.exec(String(stderr || ''))) !== null) {
    const t = Number(match[1]);
    if (Number.isFinite(t) && t >= 0) {
      cuts.push(round3(t));
    }
  }
  return cuts;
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

  if (hasUntrustedExplicitBinary(safeOpts.ffprobeBin, 'ffprobe')) {
    return { ok: false, status: 503, error: 'FFPROBE_NOT_AVAILABLE' };
  }
  if (hasUntrustedExplicitBinary(safeOpts.ffmpegBin, 'ffmpeg')) {
    return { ok: false, status: 503, error: 'FFMPEG_NOT_AVAILABLE' };
  }
  const ffprobeBin = resolveTrustedMediaBinary(safeOpts.ffprobeBin, 'ffprobe');
  const ffmpegBin = resolveTrustedMediaBinary(safeOpts.ffmpegBin, 'ffmpeg');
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

  const checkUnexpectedCuts = safeOpts.checkUnexpectedCuts !== false;
  const expectedCutsInput = safeOpts.expectedCutsSec === undefined ? [] : safeOpts.expectedCutsSec;
  const rawSceneThreshold = Number(safeOpts.sceneCutThreshold ?? 0.4);
  const sceneCutThreshold = Number.isFinite(rawSceneThreshold) && rawSceneThreshold > 0 && rawSceneThreshold < 1
    ? rawSceneThreshold
    : 0.4;
  const rawCutTol = Number(safeOpts.expectedCutToleranceSec ?? CONTINUITY_GUARDS_DEFAULTS.expectedCutToleranceSec);
  const expectedCutToleranceSec = Number.isFinite(rawCutTol) && rawCutTol >= 0
    ? rawCutTol
    : CONTINUITY_GUARDS_DEFAULTS.expectedCutToleranceSec;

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
    const res = await execTrustedBinary(ffprobeBin, probeArgs, {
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
  const addIssue = (code, severity, message, detail, extra) => {
    const entry = { code, severity, message };
    if (detail !== undefined) entry.detail = detail;
    if (extra && typeof extra === 'object') Object.assign(entry, extra);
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
      const res = await execTrustedBinary(ffmpegBin, ffmpegArgs, {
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

  let dialogueVolume = null;
  let continuity = null;
  let unexpectedCutResult = {
    detectedCutsSec: [],
    unexpected: [],
    matched: [],
    toleranceSec: expectedCutToleranceSec,
    skipped: false,
    error: null,
  };

  if (checkUnexpectedCuts && hasVideo) {
    const cutArgs = [
      '-hide_banner',
      '-nostats',
      '-i', resolved.path,
      '-vf', `select='gt(scene,${sceneCutThreshold})',showinfo`,
      '-an',
      '-f', 'null',
      '-',
    ];
    let cutStderr = null;
    try {
      const res = await execTrustedBinary(ffmpegBin, cutArgs, {
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      });
      cutStderr = res.stderr || '';
    } catch (err) {
      const reason = err && err.code === 'ENOENT'
        ? 'FFMPEG_NOT_AVAILABLE'
        : isTimeoutError(err)
          ? 'QC_CUT_DETECTION_TIMEOUT'
          : 'FFMPEG_CUT_DETECTION_FAILED';
      unexpectedCutResult.skipped = true;
      unexpectedCutResult.error = reason;
      addIssue(
        'UNEXPECTED_CUT_DETECTION_SKIPPED',
        'warning',
        `意外切镜检测失败已降级跳过（${reason}），未产生误报`,
        {
          reason,
          detail: String(err?.stderr || err?.message || err).slice(0, 300),
          sceneCutThreshold,
        },
        { evidenceOnly: true, approved: false },
      );
    }

    if (cutStderr !== null) {
      const detectedCutsSec = parseSceneCutPtsLog(cutStderr);
      const classified = classifyUnexpectedCuts({
        detectedCutsSec,
        expectedCutsSec: expectedCutsInput,
        toleranceSec: expectedCutToleranceSec,
      });
      unexpectedCutResult = {
        detectedCutsSec,
        unexpected: classified.unexpected,
        matched: classified.matched,
        toleranceSec: classified.toleranceSec,
        skipped: false,
        error: null,
      };
      for (const w of classified.warnings) {
        addIssue(
          w.code || 'UNEXPECTED_CUT',
          'warning',
          w.message,
          {
            ...(w.cutSec !== undefined ? { cutSec: w.cutSec } : {}),
            ...(w.nearestExpectedSec !== undefined ? { nearestExpectedSec: w.nearestExpectedSec } : {}),
            ...(w.nearestDeltaSec !== undefined ? { nearestDeltaSec: w.nearestDeltaSec } : {}),
            ...(w.toleranceSec !== undefined ? { toleranceSec: w.toleranceSec } : {}),
            ...(w.index !== undefined ? { index: w.index } : {}),
            ...(w.raw !== undefined ? { raw: w.raw } : {}),
            sceneCutThreshold,
          },
          { evidenceOnly: true, approved: false },
        );
      }
    }
  }
  if (safeOpts.dialogueVolume || safeOpts.scriptBaseline) {
    const dvInput = safeOpts.dialogueVolume || {};
    dialogueVolume = checkDialogueVolumeQc(
      dvInput.actual || { segments: dvInput.segments || safeOpts.continuitySegments || [] },
      { script: dvInput.script || safeOpts.scriptBaseline, plan: dvInput.plan || safeOpts.planBaseline },
      dvInput.opts || {},
    );
    for (const iss of dialogueVolume.issues) {
      addIssue(iss.code, iss.severity, iss.message, iss.affectedShotIds || iss.detail);
    }
  }
  if (Array.isArray(safeOpts.continuitySegments)) {
    continuity = checkContinuityQc(safeOpts.continuitySegments, safeOpts.continuityOpts || {});
    for (const iss of continuity.issues) {
      addIssue(`QC_CONTINUITY_${iss.category.toUpperCase()}`, iss.severity, iss.message, {
        fromShotId: iss.fromShotId,
        toShotId: iss.toShotId,
        suggestion: iss.suggestion,
      });
    }
  }

  const hasError = issues.some((i) => i.severity === 'error');
  const hasWarning = issues.some((i) => i.severity === 'warning');
  const passed = !hasError;
  const verdict = hasError ? 'fail' : (hasWarning ? 'warn' : 'pass');
  const blocked = hasError;
  const deliveryStatus = blocked ? 'blocked' : 'ready';

  return {
    ok: true,
    status: 200,
    projectId: resolved.projectId,
    filePath: resolved.path,
    relativePath: resolved.relativePath,
    passed,
    blocked,
    verdict,
    deliveryStatus,
    ...(dialogueVolume ? { dialogueVolume } : {}),
    ...(continuity ? { continuity } : {}),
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
      detectedCutsSec: unexpectedCutResult.detectedCutsSec,
      unexpectedCutsSec: unexpectedCutResult.unexpected,
      matchedCuts: unexpectedCutResult.matched,
      expectedCutToleranceSec: unexpectedCutResult.toleranceSec,
      unexpectedCutCount: unexpectedCutResult.unexpected.length,
    },
    issues,
  };
}


const PLAN_DEVIATION_FAIL = 0.25;
const PLAN_DEVIATION_WARN = 0.10;

/**
 * Executable final QC check for dialogue volume (chars / sentences / duration ratio)
 * against original script baseline and optional storyboard/Flow plan baseline.
 * Zero FFmpeg invocation — works directly on episode transcripts/segments or fixtures.
 */
export function checkDialogueVolumeQc(actualData = {}, baselineData = {}, opts = {}) {
  const warnRetention = Number.isFinite(Number(opts.warnRetention)) ? Number(opts.warnRetention) : WARN_RETENTION;
  const blockRetention = Number.isFinite(Number(opts.blockRetention)) ? Number(opts.blockRetention) : BLOCK_RETENTION;
  const planFailDev = Number.isFinite(Number(opts.planDeviationFail)) ? Number(opts.planDeviationFail) : PLAN_DEVIATION_FAIL;
  const planWarnDev = Number.isFinite(Number(opts.planDeviationWarn)) ? Number(opts.planDeviationWarn) : PLAN_DEVIATION_WARN;

  const scriptSource = baselineData?.script ?? baselineData?.source ?? baselineData?.originalScript ?? baselineData;
  const planSource = baselineData?.plan ?? baselineData?.storyboard ?? opts.plan ?? null;
  const actualSource = actualData?.segments ?? actualData?.shots ?? actualData?.transcript ?? actualData;

  const density = evaluateDialogueDensity(scriptSource, actualSource, {
    warnRetention,
    blockRetention,
    explicitlyTrimmed: Boolean(opts.explicitlyTrimmed || opts.confirmedTrim),
    confirmedTrim: Boolean(opts.confirmedTrim || opts.explicitlyTrimmed),
    trimReason: opts.trimReason || '',
  });

  const planMetrics = planSource ? extractDialogueMetrics(planSource) : null;
  const actualMetrics = density.storyboard;
  const scriptMetrics = density.source;

  const planCharDeviation = planMetrics && planMetrics.charCount > 0
    ? round3(Math.abs(actualMetrics.charCount - planMetrics.charCount) / planMetrics.charCount)
    : 0;
  const planSentenceDeviation = planMetrics && planMetrics.sentenceCount > 0
    ? round3(Math.abs(actualMetrics.sentenceCount - planMetrics.sentenceCount) / planMetrics.sentenceCount)
    : 0;
  const maxPlanDeviation = Math.max(planCharDeviation, planSentenceDeviation);

  const totalDurationSec = Number(actualData?.totalDurationSec ?? opts.totalDurationSec ?? 0);
  const dialogueDurationSec = Number(actualData?.dialogueDurationSec ?? opts.dialogueDurationSec ?? 0);
  const actualDurationRatio = totalDurationSec > 0 && dialogueDurationSec >= 0
    ? round3(Math.min(1, dialogueDurationSec / totalDurationSec))
    : null;
  const expectedDurationRatio = Number.isFinite(Number(baselineData?.dialogueDurationRatio ?? opts.expectedDurationRatio))
    ? Number(baselineData?.dialogueDurationRatio ?? opts.expectedDurationRatio)
    : null;
  const durationRatioDeviation = actualDurationRatio !== null && expectedDurationRatio !== null && expectedDurationRatio > 0
    ? round3(Math.abs(actualDurationRatio - expectedDurationRatio) / expectedDurationRatio)
    : null;

  const qcIssues = [];
  const suggestions = [];
  let verdict = 'pass';

  if (density.blocked) {
    verdict = 'fail';
    qcIssues.push({
      code: 'QC_DIALOGUE_VOLUME_BELOW_BLOCK',
      severity: 'error',
      message: `成片对白量相对原剧本严重缺失（保留率 ${(density.minRetention * 100).toFixed(1)}% < ${(blockRetention * 100).toFixed(0)}%，字数 ${actualMetrics.charCount}/${scriptMetrics.charCount}，句数 ${actualMetrics.sentenceCount}/${scriptMetrics.sentenceCount}）`,
      affectedShotIds: density.affectedShots.map((a) => a.shotId),
    });
    suggestions.push('请对照 missingSegments 补齐缺失对白或重新配音对应镜头后再次执行 QC。');
  } else if (density.status === 'warn') {
    verdict = 'warn';
    qcIssues.push({
      code: 'QC_DIALOGUE_VOLUME_WARN',
      severity: 'warning',
      message: `成片对白量低于告警阈值（保留率 ${(density.minRetention * 100).toFixed(1)}% < ${(warnRetention * 100).toFixed(0)}%）`,
      affectedShotIds: density.affectedShots.map((a) => a.shotId),
    });
    suggestions.push('核查缩水镜头是否存在漏配、吞词或裁剪过狠。');
  }

  if (planMetrics && maxPlanDeviation > planFailDev) {
    verdict = 'fail';
    qcIssues.push({
      code: 'QC_DIALOGUE_PLAN_DRIFT_FAIL',
      severity: 'error',
      message: `成片对白与分镜规划偏差过大（最大偏差 ${(maxPlanDeviation * 100).toFixed(1)}% > ${(planFailDev * 100).toFixed(0)}%）`,
      detail: { planCharDeviation, planSentenceDeviation, actualChars: actualMetrics.charCount, plannedChars: planMetrics.charCount },
    });
    suggestions.push('检查成片是否漏拼片段、重复裁剪或使用了旧版配音轨。');
  } else if (planMetrics && maxPlanDeviation > planWarnDev && verdict === 'pass') {
    verdict = 'warn';
    qcIssues.push({
      code: 'QC_DIALOGUE_PLAN_DRIFT_WARN',
      severity: 'warning',
      message: `成片对白与分镜规划存在轻微偏差（${(maxPlanDeviation * 100).toFixed(1)}%）`,
      detail: { planCharDeviation, planSentenceDeviation },
    });
  }

  if (durationRatioDeviation !== null && durationRatioDeviation > planFailDev) {
    verdict = 'fail';
    qcIssues.push({
      code: 'QC_DIALOGUE_DURATION_RATIO_FAIL',
      severity: 'error',
      message: `成片对白时长占比偏差超限（实际 ${(actualDurationRatio * 100).toFixed(1)}% vs 基准 ${(expectedDurationRatio * 100).toFixed(1)}%）`,
      detail: { actualDurationRatio, expectedDurationRatio, durationRatioDeviation },
    });
    suggestions.push('核对 BGM/静音段占比与配音语速是否偏离分镜规划。');
  }

  const blocked = verdict === 'fail';
  const passed = !blocked;
  const summary = blocked
    ? `对话量终检不合格（${qcIssues.filter((i) => i.severity === 'error').length} 项阻断）`
    : verdict === 'warn'
      ? `对话量终检告警放行（保留率 ${(density.minRetention * 100).toFixed(1)}%）`
      : `对话量终检通过（字数保留率 ${(density.charRetention * 100).toFixed(1)}%，句数保留率 ${(density.sentenceRetention * 100).toFixed(1)}%）`;

  return {
    ok: true,
    verdict,
    passed,
    blocked,
    thresholds: {
      WARN_RETENTION: warnRetention,
      BLOCK_RETENTION: blockRetention,
      PLAN_DEVIATION_FAIL: planFailDev,
      PLAN_DEVIATION_WARN: planWarnDev,
    },
    metrics: {
      script: scriptMetrics,
      plan: planMetrics,
      actual: actualMetrics,
      charRetention: density.charRetention,
      sentenceRetention: density.sentenceRetention,
      turnRetention: density.turnRetention,
      minRetention: density.minRetention,
      actualDurationRatio,
      expectedDurationRatio,
    },
    deviations: {
      charDelta: density.densityDelta.charDelta,
      sentenceDelta: density.densityDelta.sentenceDelta,
      planCharDeviation,
      planSentenceDeviation,
      maxPlanDeviation,
      durationRatioDeviation,
    },
    missingSegments: density.affectedShots,
    issues: qcIssues,
    suggestions,
    summary,
  };
}

/**
 * Executable final QC check for segment continuity reusing `src/core/continuityValidator.js`.
 */
export function checkContinuityQc(segments = [], opts = {}) {
  const result = validateSegmentContinuity(segments, opts);
  const verdict = result.errorCount > 0 ? 'fail' : (result.warningCount > 0 ? 'warn' : 'pass');
  const blocked = verdict === 'fail';
  const suggestions = result.issues.map((i) => `[${i.fromShotId || 'START'}→${i.toShotId}] ${i.suggestion}`).filter(Boolean);

  return {
    ok: true,
    verdict,
    passed: !blocked,
    blocked,
    errorCount: result.errorCount,
    warningCount: result.warningCount,
    segmentCount: result.segmentCount,
    byCategory: result.byCategory,
    issues: result.issues,
    suggestions,
    summary: result.summary,
  };
}

/**
 * Combined pure-JS Quality Gates QC report (dialogue volume + segment continuity).
 * Does NOT call FFmpeg — safe for unit tests, fixture validation, and pre-delivery gates.
 * Explicitly returns `deliveryStatus: 'blocked'` whenever either check fails.
 */
export function runQualityGatesQc(input = {}, opts = {}) {
  const scriptBaseline = input.scriptBaseline ?? input.script ?? input.sourceScript ?? '';
  const planBaseline = input.planBaseline ?? input.plan ?? input.storyboard ?? null;
  const actualSegments = input.actualSegments ?? input.segments ?? input.shots ?? [];

  const dialogueVolume = checkDialogueVolumeQc(
    {
      segments: actualSegments,
      totalDurationSec: input.totalDurationSec,
      dialogueDurationSec: input.dialogueDurationSec,
    },
    {
      script: scriptBaseline,
      plan: planBaseline,
      dialogueDurationRatio: input.expectedDurationRatio,
    },
    opts.dialogueVolume || opts,
  );

  const continuity = checkContinuityQc(actualSegments, opts.continuity || opts);

  const allIssues = [...dialogueVolume.issues, ...continuity.issues];
  const blocked = dialogueVolume.blocked || continuity.blocked;
  const hasWarn = dialogueVolume.verdict === 'warn' || continuity.verdict === 'warn';
  const verdict = blocked ? 'fail' : (hasWarn ? 'warn' : 'pass');
  const deliveryStatus = blocked ? 'blocked' : 'ready';
  const repairGuide = Array.from(new Set([...dialogueVolume.suggestions, ...continuity.suggestions]));

  const summary = blocked
    ? `成片 QC 阻断交付：对话量[${dialogueVolume.verdict}] · 连贯性[${continuity.verdict}]（请修复阻断项后重新终检）`
    : hasWarn
      ? `成片 QC 告警放行：对话量[${dialogueVolume.verdict}] · 连贯性[${continuity.verdict}]`
      : '成片 QC 终检通过：对话量与段间连贯均达标，允许交付';

  return {
    ok: true,
    passed: !blocked,
    blocked,
    verdict,
    deliveryStatus,
    summary,
    dialogueVolume,
    continuity,
    issues: allIssues,
    repairGuide,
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
    checkUnexpectedCuts: { type: 'boolean' },
    expectedCutsSec: { type: 'array', items: { type: 'number' } },
    expectedCutToleranceSec: { type: 'number' },
    sceneCutThreshold: { type: 'number' },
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
