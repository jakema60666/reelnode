import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { assertSafeSegment, RingBuffer64K } from './securityR2.mjs';
import { runEpisodeQc } from './episodeQc.mjs';
import { buildSingleSlotAudioAlignment, probeAudioDurationSync } from './audioGraph.mjs';

export const ASPECT_PRESETS = Object.freeze({
  '9:16': { width: 720, height: 1280 },
  '16:9': { width: 1280, height: 720 },
  '1:1': { width: 1080, height: 1080 },
  '3:4': { width: 960, height: 1280 },
});

export const VALID_TRIM_MODES = Object.freeze(['head', 'center', 'tail', 'none']);
export const DEFAULT_MAX_DRIFT_SEC = 0.5;

function round3(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 1000) / 1000;
}

function toPositiveNum(v) {
  if (v === undefined || v === null || v === '') return null;
  const num = Number(v);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function toNonNegativeNum(v) {
  if (v === undefined || v === null || v === '') return null;
  const num = Number(v);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

function formatSecArg(n) {
  return String(round3(n));
}

export function resolveTrustedMediaBinary(candidate, kind = 'ffmpeg') {
  const isProbe = kind === 'ffprobe';
  const envRaw = isProbe ? process.env.FFPROBE_PATH : process.env.FFMPEG_PATH;
  const envBin = typeof envRaw === 'string' ? envRaw.trim() : '';
  const defaultName = isProbe ? 'ffprobe' : 'ffmpeg';
  const fallback = envBin || defaultName;
  if (candidate === undefined || candidate === null || candidate === '') {
    return fallback;
  }
  const raw = String(candidate).trim();
  if (!raw || raw.includes('\0') || /[\r\n]/.test(raw)) {
    return fallback;
  }
  if (envBin && raw === envBin) {
    return envBin;
  }
  if (raw === defaultName || raw === `${defaultName}.exe`) {
    return raw;
  }
  // Defense-in-depth: never trust arbitrary caller-supplied binary paths or executables.
  return fallback;
}

// An explicitly requested binary that is not the trusted env/default one is
// rejected fail-closed (503) rather than silently swapped for the default:
// silently substituting would mask a genuinely missing ffmpeg and change
// the long-standing FFMPEG_NOT_AVAILABLE contract.
export function hasUntrustedExplicitBinary(candidate, kind = 'ffmpeg') {
  if (candidate === undefined || candidate === null || candidate === '') return false;
  const raw = String(candidate).trim();
  if (!raw) return false;
  const isProbe = kind === 'ffprobe';
  const envBin = typeof (isProbe ? process.env.FFPROBE_PATH : process.env.FFMPEG_PATH) === 'string'
    ? (isProbe ? process.env.FFPROBE_PATH : process.env.FFMPEG_PATH).trim()
    : '';
  const defaultName = isProbe ? 'ffprobe' : 'ffmpeg';
  return !(envBin && raw === envBin) && raw !== defaultName && raw !== `${defaultName}.exe`;
}

function normalizeTrimMode(raw) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: 'head' };
  const mode = String(raw).trim().toLowerCase();
  if (!VALID_TRIM_MODES.includes(mode)) {
    return { ok: false, status: 400, error: 'INVALID_TRIM_MODE', trimMode: mode };
  }
  return { ok: true, value: mode };
}

function normalizeMaxDriftSec(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: DEFAULT_MAX_DRIFT_SEC };
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) {
    return { ok: false, status: 400, error: 'INVALID_MAX_DRIFT_SEC', maxDriftSec: raw };
  }
  return { ok: true, value: round3(num) };
}

function loadEpisodeSpecSafe(dataDir, projectId, opts = {}) {
  if (opts.spec && typeof opts.spec === 'object') {
    return { ok: true, spec: opts.spec, source: 'opts.spec' };
  }
  if (opts.specPath) {
    const checked = resolveSafeProjectInput(dataDir, projectId, String(opts.specPath));
    if (!checked.ok) return checked;
    try {
      const parsed = JSON.parse(fs.readFileSync(checked.path, 'utf-8'));
      return { ok: true, spec: parsed && typeof parsed === 'object' ? parsed : null, source: checked.relativePath };
    } catch {
      return { ok: false, status: 400, error: 'INVALID_EPISODE_SPEC_JSON' };
    }
  }
  const rootInfo = resolveProjectRoot(dataDir, projectId);
  if (!rootInfo.ok) return { ok: false, status: 400, error: rootInfo.error };
  const specPath = path.join(rootInfo.projectRoot, 'episode-spec.json');
  if (!fs.existsSync(specPath) || !fs.existsSync(rootInfo.projectRoot)) {
    return { ok: true, spec: null, source: null };
  }
  try {
    const realRoot = fs.realpathSync(rootInfo.projectRoot);
    const realSpec = fs.realpathSync(specPath);
    if (!isInsideRoot(realSpec, realRoot)) {
      return { ok: false, status: 403, error: 'PATH_TRAVERSAL_BLOCKED' };
    }
    const parsed = JSON.parse(fs.readFileSync(realSpec, 'utf-8'));
    return { ok: true, spec: parsed && typeof parsed === 'object' ? parsed : null, source: 'episode-spec.json' };
  } catch {
    return { ok: true, spec: null, source: null };
  }
}

function buildSpecDurationIndex(spec) {
  const byId = new Map();
  const ordered = [];
  const rawShots = Array.isArray(spec?.shots) ? spec.shots : [];
  for (let i = 0; i < rawShots.length; i += 1) {
    const sh = rawShots[i];
    if (!sh || typeof sh !== 'object') continue;
    const durationSec = toPositiveNum(sh.durationSec ?? sh.targetDurationSec ?? sh.duration);
    const shotId = typeof sh.shotId === 'string' && sh.shotId.trim()
      ? sh.shotId.trim()
      : (typeof sh.id === 'string' && sh.id.trim() ? sh.id.trim() : '');
    const order = Number.isFinite(Number(sh.order)) ? Number(sh.order) : i + 1;
    const entry = { shotId, order, index: i, durationSec };
    ordered.push(entry);
    if (shotId && durationSec !== null) {
      byId.set(shotId, entry);
      byId.set(shotId.toLowerCase(), entry);
    }
  }
  ordered.sort((a, b) => (a.order - b.order) || (a.index - b.index));
  return { byId, ordered };
}

function lookupSpecShot(specIndex, { shotId, nodeId, index, totalClips }) {
  if (!specIndex || specIndex.ordered.length === 0) return null;
  if (shotId) {
    const hit = specIndex.byId.get(shotId) || specIndex.byId.get(shotId.toLowerCase());
    if (hit) return hit;
  }
  if (nodeId) {
    const hit = specIndex.byId.get(nodeId) || specIndex.byId.get(nodeId.toLowerCase());
    if (hit) return hit;
  }
  if (totalClips === specIndex.ordered.length && index >= 0 && index < specIndex.ordered.length) {
    return specIndex.ordered[index];
  }
  return null;
}

/**
 * Computes the effective FFmpeg trim window (-ss / -t) for a single clip.
 */
export function resolveClipTrimWindow({
  startSec,
  durationSec,
  targetDurationSec,
  probedDurationSec,
  trimMode = 'head',
  alignToSpec = true,
  hasExplicitStart = false,
  hasExplicitDuration = false,
  hasSpecOverride = false,
} = {}) {
  const mode = VALID_TRIM_MODES.includes(String(trimMode || '').toLowerCase())
    ? String(trimMode).toLowerCase()
    : 'head';
  const probed = toPositiveNum(probedDurationSec);
  const explicitStart = toNonNegativeNum(startSec);
  const explicitDur = toPositiveNum(durationSec);
  const target = toPositiveNum(targetDurationSec);

  const shouldAlign = Boolean(alignToSpec) && mode !== 'none' && target !== null;

  // Preserve explicit startSec/durationSec trims from caller/timeline when startSec is pinned
  // or when we are not aligning with a clip-level trim mode override.
  const preserveExplicit =
    (hasExplicitStart && !(hasSpecOverride && alignToSpec === true && mode !== 'none')) ||
    (hasExplicitDuration && !hasSpecOverride && !shouldAlign);

  if (preserveExplicit) {
    const start = explicitStart !== null ? explicitStart : 0;
    const dur = explicitDur !== null
      ? explicitDur
      : (probed !== null ? Math.max(0, probed - start) : null);
    const trimmed = start > 0 || (explicitDur !== null && (probed === null || explicitDur < probed - 0.001));
    return {
      startSec: start > 0 ? round3(start) : undefined,
      durationSec: explicitDur !== null ? round3(explicitDur) : undefined,
      effectiveStartSec: round3(start),
      effectiveDurationSec: dur !== null ? round3(dur) : null,
      targetDurationSec: target !== null ? round3(target) : (explicitDur !== null ? round3(explicitDur) : null),
      trimMode: trimmed ? mode : 'none',
      trimmed: Boolean(trimmed),
    };
  }

  if (!shouldAlign) {
    const start = explicitStart !== null ? explicitStart : 0;
    const dur = explicitDur !== null
      ? explicitDur
      : (probed !== null ? Math.max(0, probed - start) : null);
    return {
      startSec: start > 0 ? round3(start) : undefined,
      durationSec: explicitDur !== null ? round3(explicitDur) : undefined,
      effectiveStartSec: round3(start),
      effectiveDurationSec: dur !== null ? round3(dur) : null,
      targetDurationSec: target !== null ? round3(target) : null,
      trimMode: mode,
      trimmed: false,
    };
  }

  // Aligning to targetDurationSec with trimMode: head | center | tail
  if (probed !== null) {
    if (probed <= target + 0.001) {
      return {
        startSec: undefined,
        durationSec: undefined,
        effectiveStartSec: 0,
        effectiveDurationSec: round3(probed),
        targetDurationSec: round3(target),
        trimMode: mode,
        trimmed: false,
      };
    }
    const excess = probed - target;
    let start = 0;
    if (mode === 'center') {
      start = excess / 2;
    } else if (mode === 'tail') {
      start = excess;
    }
    const rStart = round3(Math.max(0, start));
    const rDur = round3(target);
    return {
      startSec: rStart > 0 ? rStart : undefined,
      durationSec: rDur,
      effectiveStartSec: rStart,
      effectiveDurationSec: rDur,
      targetDurationSec: rDur,
      trimMode: mode,
      trimmed: true,
    };
  }

  // Probed duration unavailable (e.g., dry-run / placeholder media)
  const rDur = round3(target);
  return {
    startSec: undefined,
    durationSec: rDur,
    effectiveStartSec: 0,
    effectiveDurationSec: rDur,
    targetDurationSec: rDur,
    trimMode: mode,
    trimmed: true,
  };
}

function toEvenInt(n, fallback) {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  const rounded = Math.max(2, Math.round(num));
  return rounded % 2 === 0 ? rounded : rounded + 1;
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

function safeOutputName(rawName) {
  const fallback = `episode_${Date.now()}`;
  const cleaned = String(rawName || fallback).trim().replace(/\.mp4$/i, '');
  if (!cleaned) return { ok: false, error: 'INVALID_OUTPUT_NAME' };
  if (cleaned.includes('/') || cleaned.includes('\\') || cleaned.includes('..') || cleaned.includes('\0')) {
    return { ok: false, error: 'PATH_TRAVERSAL_BLOCKED' };
  }
  const check = assertSafeSegment(cleaned);
  if (!check.ok) return { ok: false, error: check.error };
  return { ok: true, value: `${check.value}.mp4` };
}

function resolveProjectRoot(dataDir, projectId) {
  const pCheck = assertSafeSegment(String(projectId || 'default'));
  if (!pCheck.ok) return { ok: false, error: pCheck.error };
  const projectRoot = path.resolve(dataDir, 'projects', pCheck.value);
  return { ok: true, projectId: pCheck.value, projectRoot };
}

function isInsideRoot(targetPath, rootPath) {
  const rel = path.relative(rootPath, targetPath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Validates that an input file path resides strictly inside the project root
 * (blocking traversal, null bytes, and escaping symlinks), exists, and is non-empty.
 */
export function resolveSafeProjectInput(dataDir, projectId, rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    return { ok: false, status: 400, error: 'INVALID_INPUT_PATH' };
  }
  if (rawPath.includes('\0')) {
    return { ok: false, status: 400, error: 'PATH_TRAVERSAL_BLOCKED' };
  }
  const rootInfo = resolveProjectRoot(dataDir, projectId);
  if (!rootInfo.ok) return { ok: false, status: 400, error: rootInfo.error };

  const projectRoot = rootInfo.projectRoot;
  if (!fs.existsSync(projectRoot)) {
    return { ok: false, status: 404, error: 'PROJECT_DIR_NOT_FOUND' };
  }
  const realRoot = fs.realpathSync(projectRoot);

  const normalizedRaw = rawPath.trim();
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
    path: realTarget,
    relativePath: path.relative(realRoot, realTarget).replace(/\\/g, '/'),
    bytes: stat.size,
  };
}

/**
 * Checks whether a file starts with a valid ISO BMFF / MP4 `ftyp` box header.
 */
export function hasFtypHeader(filePath) {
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

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function extractClipSpecsFromTimeline(timeline) {
  if (!timeline || typeof timeline !== 'object') return [];
  const rawList = Array.isArray(timeline.clips)
    ? timeline.clips
    : Array.isArray(timeline.segments)
      ? timeline.segments
      : Array.isArray(timeline.windows)
        ? timeline.windows
        : [];
  const out = [];
  for (const item of rawList) {
    if (typeof item === 'string' && item.trim()) {
      out.push({ path: item.trim() });
    } else if (item && typeof item === 'object') {
      const p = item.path || item.filePath || item.mediaPath || item.videoPath;
      if (typeof p === 'string' && p.trim()) {
        const entry = {
          path: p.trim(),
          startSec: Number.isFinite(Number(item.startSec)) ? Number(item.startSec) : undefined,
          durationSec: Number.isFinite(Number(item.durationSec)) ? Number(item.durationSec) : undefined,
        };
        const target = toPositiveNum(item.targetDurationSec ?? item.specDurationSec);
        if (target !== null) entry.targetDurationSec = target;
        if (typeof item.shotId === 'string' && item.shotId.trim()) entry.shotId = item.shotId.trim();
        if (typeof item.nodeId === 'string' && item.nodeId.trim()) entry.nodeId = item.nodeId.trim();
        if (typeof item.trimMode === 'string' && item.trimMode.trim()) entry.trimMode = item.trimMode.trim();
        out.push(entry);
      }
    }
  }
  return out;
}

export function probeClipMediaSync(filePath, ffprobeBin = process.env.FFPROBE_PATH || 'ffprobe') {
  try {
    const safeProbeBin = resolveTrustedMediaBinary(ffprobeBin, 'ffprobe');
    const out = execFileSync(safeProbeBin, [
      '-v', 'error',
      '-show_entries', 'stream=codec_type:format=duration',
      '-of', 'json',
      filePath,
    ], { encoding: 'utf-8', timeout: 8000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const parsed = JSON.parse(out || '{}');
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const hasAudio = streams.some((s) => s && s.codec_type === 'audio');
    const dur = Number(parsed.format?.duration);
    return {
      hasAudio,
      durationSec: Number.isFinite(dur) && dur > 0 ? dur : null,
    };
  } catch {
    return { hasAudio: false, durationSec: null };
  }
}

function normalizeClipInput(clips) {
  if (!Array.isArray(clips)) return [];
  return clips
    .map((c) => {
      if (typeof c === 'string') return { path: c.trim() };
      if (c && typeof c === 'object') {
        const p = String(c.path || c.filePath || c.mediaPath || '').trim();
        if (!p) return null;
        const normalized = {
          path: p,
          startSec: c.startSec,
          durationSec: c.durationSec,
          hasAudio: typeof c.hasAudio === 'boolean' ? c.hasAudio : undefined,
          probedDurationSec: Number.isFinite(Number(c.probedDurationSec)) ? Number(c.probedDurationSec) : undefined,
        };
        const target = toPositiveNum(c.targetDurationSec ?? c.specDurationSec);
        if (target !== null) normalized.targetDurationSec = target;
        if (typeof c.shotId === 'string' && c.shotId.trim()) normalized.shotId = c.shotId.trim();
        if (typeof c.nodeId === 'string' && c.nodeId.trim()) normalized.nodeId = c.nodeId.trim();
        if (typeof c.trimMode === 'string' && c.trimMode.trim()) normalized.trimMode = c.trimMode.trim();
        if (typeof c.audioPath === 'string' && c.audioPath.trim()) normalized.audioPath = c.audioPath.trim();
        if (c.audioDurationSec !== undefined && c.audioDurationSec !== null && c.audioDurationSec !== '') {
          const ad = Number(c.audioDurationSec);
          if (Number.isFinite(ad) && ad > 0) normalized.audioDurationSec = ad;
        }
        if (typeof c.alignAudio === 'boolean') normalized.alignAudio = c.alignAudio;
        if (typeof c.audioSlotRole === 'string' && c.audioSlotRole.trim()) normalized.audioSlotRole = c.audioSlotRole.trim();
        if (typeof c.allowSlowdown === 'boolean') normalized.allowSlowdown = c.allowSlowdown;
        if (c.maxAtempo !== undefined) normalized.maxAtempo = c.maxAtempo;
        if (c.minAtempo !== undefined) normalized.minAtempo = c.minAtempo;
        return normalized;
      }
      return null;
    })
    .filter((c) => c && c.path);
}

/**
 * Builds deterministic, shell-free FFmpeg argv arrays for stitching multiple clips
 * into a normalized MP4 episode with optional BGM mixing and soft/burn subtitles.
 */
export function buildEpisodeStitchArgs(spec = {}) {
  const clips = normalizeClipInput(spec.clips);
  if (clips.length === 0) {
    return { ok: false, status: 400, error: 'NO_CLIPS_PROVIDED' };
  }

  const aspectRatio = ASPECT_PRESETS[spec.aspectRatio] ? spec.aspectRatio : '9:16';
  const preset = ASPECT_PRESETS[aspectRatio];
  const width = toEvenInt(spec.width, preset.width);
  const height = toEvenInt(spec.height, preset.height);
  const fpsRaw = Number(spec.fps ?? 30);
  const fps = Number.isFinite(fpsRaw) ? Math.min(120, Math.max(1, Math.round(fpsRaw))) : 30;
  const outputPath = String(spec.outputPath || '').trim();
  if (!outputPath) {
    return { ok: false, status: 400, error: 'MISSING_OUTPUT_PATH' };
  }

  const clampVol = (v, fallback) => {
    const num = Number(v ?? fallback);
    return Number.isFinite(num) ? Math.min(2, Math.max(0, num)) : fallback;
  };
  const bgmPath = String(spec.bgmPath || spec.audioPath || '').trim();
  const dialogueStemPath = String(spec.dialogueStemPath || '').trim();
  const ambienceStemPath = String(spec.ambienceStemPath || '').trim();
  const hasBgm = Boolean(bgmPath);
  const hasDialogueStem = Boolean(dialogueStemPath);
  const hasAmbienceStem = Boolean(ambienceStemPath);
  const hasStems = hasDialogueStem || hasAmbienceStem;
  const anyClipHasAudio = clips.some((c) => Boolean(c.hasAudio || c.audioPath));
  const useSlotAudioAlign = Boolean(
    spec.audioSlotAlign === true
    || spec.alignAudioSlots === true
    || clips.some((c) => c.alignAudio === true || Boolean(c.audioPath) || c.audioDurationSec !== undefined)
  );
  const useStemMix = hasStems;
  const concatIncludesAudio = (anyClipHasAudio || useSlotAudioAlign) && !hasDialogueStem;
  const hasAudio = hasBgm || hasStems || anyClipHasAudio || useSlotAudioAlign;
  const dialogueVolume = clampVol(spec.dialogueVolume, 1.0);
  const ambienceVolume = clampVol(spec.ambienceVolume, 0.7);
  const bgmVolume = clampVol(spec.bgmVolume, 0.35);
  const explicitDuration = Number(spec.durationSec ?? spec.explicitDurationSec ?? 0);
  const useExplicitDuration = Number.isFinite(explicitDuration) && explicitDuration > 0;
  let computedClipDuration = 0;
  let allClipsHaveDuration = clips.length > 0;
  for (const clip of clips) {
    const start = Number.isFinite(Number(clip.startSec)) && Number(clip.startSec) > 0 ? Number(clip.startSec) : 0;
    const dur = Number.isFinite(Number(clip.durationSec)) && Number(clip.durationSec) > 0
      ? Number(clip.durationSec)
      : (Number.isFinite(Number(clip.probedDurationSec)) && Number(clip.probedDurationSec) > 0
        ? Math.max(0, Number(clip.probedDurationSec) - start)
        : 0);
    if (dur > 0) {
      computedClipDuration += dur;
    } else {
      allClipsHaveDuration = false;
    }
  }

  const subtitlePath = String(spec.subtitlePath || '').trim();
  const rawSubMode = String(spec.subtitleMode || (subtitlePath ? 'soft' : 'none')).toLowerCase();
  if (!['none', 'soft', 'burn'].includes(rawSubMode)) {
    return { ok: false, status: 400, error: 'INVALID_SUBTITLE_MODE' };
  }
  const subtitleMode = subtitlePath ? (rawSubMode === 'none' ? 'soft' : rawSubMode) : 'none';

  const rawTrimMode = spec.trimMode;
  const trimCheck = normalizeTrimMode(rawTrimMode);
  if (!trimCheck.ok) return trimCheck;
  const alignToSpec = spec.alignToSpec !== false;

  const args = ['-hide_banner', '-loglevel', 'error'];
  const clipWindows = [];

  for (const clip of clips) {
    let effStart = toNonNegativeNum(clip.startSec);
    let effDur = toPositiveNum(clip.durationSec);
    const hasExplicitTrim = effStart !== null || effDur !== null;
    if (!hasExplicitTrim && alignToSpec && trimCheck.value !== 'none' && toPositiveNum(clip.targetDurationSec) !== null) {
      const win = resolveClipTrimWindow({
        targetDurationSec: clip.targetDurationSec,
        probedDurationSec: clip.probedDurationSec,
        trimMode: clip.trimMode || trimCheck.value,
        alignToSpec,
      });
      effStart = win.startSec ?? null;
      effDur = win.durationSec ?? null;
    }
    clipWindows.push({ effStart, effDur });
    if (effStart !== null && effStart > 0) {
      args.push('-ss', formatSecArg(effStart));
    }
    if (effDur !== null && effDur > 0) {
      args.push('-t', formatSecArg(effDur));
    }
    args.push('-i', clip.path);
  }

  let nextInputIdx = clips.length;
  const slotAudioInputIndices = [];
  if (useSlotAudioAlign && !hasDialogueStem) {
    for (let i = 0; i < clips.length; i += 1) {
      const clip = clips[i];
      if (clip.audioPath) {
        slotAudioInputIndices.push(nextInputIdx);
        args.push('-i', clip.audioPath);
        nextInputIdx += 1;
      } else {
        slotAudioInputIndices.push(-1);
      }
    }
  } else {
    for (let i = 0; i < clips.length; i += 1) slotAudioInputIndices.push(-1);
  }

  let dialogueInputIdx = -1;
  if (hasDialogueStem) {
    dialogueInputIdx = nextInputIdx;
    args.push('-i', dialogueStemPath);
    nextInputIdx += 1;
  }

  let ambienceInputIdx = -1;
  if (hasAmbienceStem) {
    ambienceInputIdx = nextInputIdx;
    args.push('-i', ambienceStemPath);
    nextInputIdx += 1;
  }

  let audioInputIdx = -1;
  if (hasBgm) {
    audioInputIdx = nextInputIdx;
    args.push('-i', bgmPath);
    nextInputIdx += 1;
  }

  let subtitleInputIdx = -1;
  if (subtitleMode === 'soft') {
    subtitleInputIdx = nextInputIdx;
    args.push('-i', subtitlePath);
    nextInputIdx += 1;
  }

  const filterParts = [];
  const concatInputs = [];
  const slotAlignments = [];
  const audioWarnings = [];
  let hasOverLimitAudio = false;
  for (let i = 0; i < clips.length; i += 1) {
    filterParts.push(
      `[${i}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
      `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,` +
      `fps=${fps},setsar=1,format=yuv420p[v${i}]`
    );
    if (concatIncludesAudio) {
      const slotAudioIdx = slotAudioInputIndices[i];
      const clipSlotAlignEnabled = useSlotAudioAlign;
      if (clipSlotAlignEnabled) {
        const slotDur = toPositiveNum(clips[i].targetDurationSec)
          ?? toPositiveNum(clipWindows[i]?.effDur)
          ?? toPositiveNum(clips[i].durationSec)
          ?? toPositiveNum(clips[i].probedDurationSec)
          ?? 1;
        const useSeparateAudio = slotAudioIdx >= 0;
        const clipHasAudio = useSeparateAudio
          ? (clips[i].hasAudio !== false)
          : Boolean(clips[i].hasAudio);
        const explicitAudioDur = clips[i].audioDurationSec !== undefined
          ? clips[i].audioDurationSec
          : (!useSeparateAudio && clips[i].hasAudio ? clips[i].probedDurationSec : null);
        const aligned = buildSingleSlotAudioAlignment({
          shotDurationSec: slotDur,
          audioDurationSec: explicitAudioDur,
          audioPath: useSeparateAudio ? clips[i].audioPath : undefined,
          ffprobeBin: spec.ffprobeBin,
          hasAudio: clipHasAudio,
          inputLabel: useSeparateAudio ? `${slotAudioIdx}:a` : `${i}:a`,
          outputLabel: `a${i}`,
          slotRole: clips[i].audioSlotRole || 'dialogue',
          sampleRate: 44100,
          channelLayout: 'stereo',
          maxAtempo: clips[i].maxAtempo ?? spec.maxAtempo,
          minAtempo: clips[i].minAtempo ?? spec.minAtempo,
          allowSlowdown: clips[i].allowSlowdown ?? spec.allowSlowdown,
        });
        slotAlignments.push(aligned);
        if (Array.isArray(aligned.warnings) && aligned.warnings.length > 0) {
          audioWarnings.push(...aligned.warnings.map((w) => ({ ...w, clipIndex: i, shotId: clips[i].shotId || null })));
        }
        if (aligned.overLimit && aligned.preserveFullDialogue) {
          hasOverLimitAudio = true;
        }
        if (aligned.strategy === 'anullsrc') {
          filterParts.push(aligned.filter);
        } else {
          // Ensure unified sample format/rate/channel layout for concat
          const formatSuffix = 'aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo';
          filterParts.push(aligned.filter.replace(/\[a\d+\]$/, `,${formatSuffix}[a${i}]`));
        }
      } else if (clips[i].hasAudio) {
        filterParts.push(
          `[${i}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,asetpts=PTS-STARTPTS[a${i}]`
        );
      } else {
        const padDur = Number.isFinite(Number(clips[i].durationSec)) && Number(clips[i].durationSec) > 0
          ? Number(clips[i].durationSec)
          : (Number.isFinite(Number(clips[i].probedDurationSec)) && Number(clips[i].probedDurationSec) > 0
            ? Number(clips[i].probedDurationSec)
            : 1);
        filterParts.push(
          `anullsrc=r=44100:cl=stereo:d=${padDur.toFixed(3)}[a${i}]`
        );
      }
      concatInputs.push(`[v${i}][a${i}]`);
    } else {
      concatInputs.push(`[v${i}]`);
    }
  }

  const concatVideoLabel = subtitleMode === 'burn' ? '[vcat]' : '[vout]';
  if (concatIncludesAudio) {
    const concatAudioLabel = (hasBgm || hasStems) ? '[acat]' : '[aout]';
    filterParts.push(`${concatInputs.join('')}concat=n=${clips.length}:v=1:a=1${concatVideoLabel}${concatAudioLabel}`);
  } else {
    filterParts.push(`${concatInputs.join('')}concat=n=${clips.length}:v=1:a=0${concatVideoLabel}`);
  }

  if (subtitleMode === 'burn') {
    filterParts.push(`[vcat]subtitles=filename=${escapeFilterPath(subtitlePath)}[vout]`);
  }

  if (useStemMix) {
    const mixInputs = [];
    if (anyClipHasAudio && !hasDialogueStem) {
      mixInputs.push('[acat]');
    }
    if (hasDialogueStem) {
      filterParts.push(`[${dialogueInputIdx}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,volume=${dialogueVolume.toFixed(3)}[dstem]`);
      mixInputs.push('[dstem]');
    }
    if (hasAmbienceStem) {
      filterParts.push(`[${ambienceInputIdx}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,volume=${ambienceVolume.toFixed(3)}[astem]`);
      mixInputs.push('[astem]');
    }
    if (hasBgm) {
      filterParts.push(`[${audioInputIdx}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,volume=${bgmVolume.toFixed(3)}[bgm]`);
      mixInputs.push('[bgm]');
    }
    if (mixInputs.length === 1) {
      filterParts.push(`${mixInputs[0]}anull[aout]`);
    } else {
      filterParts.push(`${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=longest:dropout_transition=2[aout]`);
    }
  } else if (hasBgm && anyClipHasAudio) {
    filterParts.push(`[${audioInputIdx}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,volume=${bgmVolume.toFixed(3)}[bgm]`);
    filterParts.push(`[acat][bgm]amix=inputs=2:duration=first:dropout_transition=2[aout]`);
  } else if (hasBgm) {
    filterParts.push(`[${audioInputIdx}:a]volume=${bgmVolume.toFixed(3)}[aout]`);
  }

  args.push('-filter_complex', filterParts.join(';'));
  args.push('-map', '[vout]');

  if (hasAudio) {
    args.push('-map', '[aout]', '-c:a', 'aac', '-b:a', '128k', '-ac', '2');
  }

  if (subtitleMode === 'soft') {
    args.push('-map', `${subtitleInputIdx}:s`, '-c:s', 'mov_text');
  }

  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p');

  if (useExplicitDuration) {
    args.push('-t', String(explicitDuration));
  } else if (hasOverLimitAudio) {
    // Preserve full dialogue when any slot exceeds maxAtempo (never hard-cut dialogue)
  } else if (useStemMix && allClipsHaveDuration && computedClipDuration > 0) {
    args.push('-t', computedClipDuration.toFixed(3));
  } else if ((hasBgm || hasStems) && (!anyClipHasAudio || hasDialogueStem)) {
    args.push('-shortest');
  }

  args.push('-movflags', '+faststart', '-y', outputPath);

  return {
    ok: true,
    args,
    width,
    height,
    fps,
    aspectRatio,
    clipCount: clips.length,
    subtitleMode,
    hasAudio,
    ...(useSlotAudioAlign ? {
      audioSlotAlign: true,
      hasOverLimitAudio,
      slotAlignments,
      warnings: audioWarnings,
    } : {}),
  };
}

const VIDEO_EXT_SET = new Set(['.mp4', '.mov', '.webm']);

function resolveTakeRelPath(take) {
  if (!take || typeof take !== 'object') return '';
  if (typeof take.relPath === 'string' && take.relPath.trim()) {
    return take.relPath.trim().replace(/^\/+/, '');
  }
  if (typeof take.filePath === 'string' && take.filePath.trim()) {
    return take.filePath.trim().replace(/^\/+/, '');
  }
  if (typeof take.filename === 'string' && take.filename.trim()) {
    const fname = take.filename.trim();
    if (take.source === 'WEB_BRIDGE' || (typeof take.mediaUrl === 'string' && take.mediaUrl.includes('/bridge/inbox/'))) {
      return `bridge/inbox/${fname}`;
    }
    return `media/${fname}`;
  }
  return '';
}

function isVideoTake(node, take, relPath) {
  const mt = String(take?.mediaType || '').toLowerCase();
  if (mt) return mt === 'video';
  const ext = path.extname(String(relPath || take?.filename || '')).toLowerCase();
  if (VIDEO_EXT_SET.has(ext)) return true;
  return String(node?.type || '').toLowerCase() === 'video' && !['.png', '.jpg', '.jpeg', '.webp', '.wav', '.mp3'].includes(ext);
}

export function extractApprovedActiveTakeClips(project, opts = {}) {
  if (!project || typeof project !== 'object') return [];
  const nodes = Array.isArray(project.nodes) ? project.nodes : [];
  if (nodes.length === 0) return [];

  const byId = new Map();
  for (const n of nodes) {
    if (n && n.id) byId.set(n.id, n);
  }

  const ordered = [];
  const seen = new Set();
  const orderList = Array.isArray(project.timelineOrder) ? project.timelineOrder : [];
  for (const id of orderList) {
    const node = byId.get(id);
    if (node && !seen.has(node.id)) {
      ordered.push(node);
      seen.add(node.id);
    }
  }
  for (const n of nodes) {
    if (n && n.id && !seen.has(n.id)) {
      ordered.push(n);
      seen.add(n.id);
    }
  }

  const approvedItems = [];
  for (const node of ordered) {
    const data = node.data || {};
    const status = String(data.agentStatus || '').toLowerCase();
    const decision = String(data.lastReviewDecision || '').toLowerCase();
    if (decision === 'reject' || status === 'awaiting_review') continue;
    const isApproved = status === 'done' || decision === 'approve';
    if (!isApproved) continue;

    const takes = Array.isArray(data.takes) ? data.takes : [];
    if (takes.length === 0) continue;
    const activeTake = data.activeTakeId
      ? takes.find((t) => t && t.id === data.activeTakeId)
      : takes[takes.length - 1];
    if (!activeTake) continue;

    const relPath = resolveTakeRelPath(activeTake);
    if (!relPath || !isVideoTake(node, activeTake, relPath)) continue;
    approvedItems.push({ node, data, activeTake, relPath });
  }

  const specIndex = opts.spec ? buildSpecDurationIndex(opts.spec) : null;
  const totalClips = approvedItems.length;
  const out = [];
  for (let i = 0; i < approvedItems.length; i += 1) {
    const { node, data, activeTake, relPath } = approvedItems[i];
    const explicitShotId = String(
      data.shotId || data.specShotId || data.meta?.shotId || node.shotId || ''
    ).trim();
    const specShot = lookupSpecShot(specIndex, {
      shotId: explicitShotId,
      nodeId: node.id,
      index: i,
      totalClips,
    });
    const nodeDuration = toPositiveNum(
      data.targetDurationSec ?? data.durationSec ?? data.duration ?? node.targetDurationSec ?? node.durationSec ?? node.duration
    );
    const takeTarget = toPositiveNum(activeTake.targetDurationSec);
    const targetDurationSec = specShot?.durationSec ?? nodeDuration ?? takeTarget;
    const explicitStart = toNonNegativeNum(data.startSec ?? data.trimStartSec ?? activeTake.startSec);
    const explicitTrimDur = toPositiveNum(data.trimDurationSec);

    const clip = {
      path: relPath,
      nodeId: node.id,
    };
    const resolvedShotId = explicitShotId || specShot?.shotId || '';
    if (resolvedShotId) clip.shotId = resolvedShotId;
    if (targetDurationSec !== null) clip.targetDurationSec = targetDurationSec;
    if (explicitStart !== null) clip.startSec = explicitStart;
    if (explicitTrimDur !== null) clip.durationSec = explicitTrimDur;
    out.push(clip);
  }
  return out;
}

function loadClipsFromOptsOrTimeline(dataDir, projectId, opts = {}, spec = null) {
  const direct = normalizeClipInput(opts.clips);
  if (direct.length > 0) {
    return { ok: true, source: 'clips', clips: direct };
  }
  const rootInfo = resolveProjectRoot(dataDir, projectId);
  if (!rootInfo.ok) return { ok: false, status: 400, error: rootInfo.error };

  const timelinePath = path.join(rootInfo.projectRoot, 'timeline.json');
  if (!fs.existsSync(timelinePath)) {
    const projectPath = path.join(rootInfo.projectRoot, 'project.json');
    if (fs.existsSync(projectPath)) {
      try {
        const project = JSON.parse(fs.readFileSync(projectPath, 'utf-8'));
        const autoClips = extractApprovedActiveTakeClips(project, { spec });
        if (autoClips.length > 0) {
          return { ok: true, source: 'project.json', clips: autoClips };
        }
      } catch {
        // fall through to NO_CLIPS_OR_TIMELINE
      }
    }
    return { ok: false, status: 400, error: 'NO_CLIPS_OR_TIMELINE' };
  }
  try {
    const timeline = JSON.parse(fs.readFileSync(timelinePath, 'utf-8'));
    const extracted = extractClipSpecsFromTimeline(timeline);
    if (extracted.length === 0) {
      return { ok: false, status: 400, error: 'TIMELINE_HAS_NO_CLIPS' };
    }
    return { ok: true, source: 'timeline.json', clips: extracted };
  } catch {
    return { ok: false, status: 400, error: 'INVALID_TIMELINE_JSON' };
  }
}

function buildDurationReport({
  alignToSpec,
  trimMode,
  maxDriftSec,
  clipReports,
  explicitEpisodeDuration,
  actualSec = null,
}) {
  let hasAnyTarget = false;
  let allHaveExpected = clipReports.length > 0;
  let allHavePlanned = clipReports.length > 0;
  let expectedSum = 0;
  let plannedSum = 0;
  let trimmedCount = 0;

  for (const c of clipReports) {
    if (c.trimmed) trimmedCount += 1;
    if (c.targetDurationSec !== null) {
      hasAnyTarget = true;
      expectedSum += c.targetDurationSec;
    } else if (c.sourceDurationSec !== null) {
      expectedSum += c.sourceDurationSec;
    } else {
      allHaveExpected = false;
    }
    if (c.effectiveDurationSec !== null) {
      plannedSum += c.effectiveDurationSec;
    } else {
      allHavePlanned = false;
    }
  }

  const targetTotal = hasAnyTarget && allHaveExpected
    ? round3(expectedSum)
    : (explicitEpisodeDuration !== null ? round3(explicitEpisodeDuration) : null);

  const plannedSec = allHavePlanned ? round3(plannedSum) : null;
  const expectedSec = targetTotal !== null
    ? targetTotal
    : (allHaveExpected && clipReports.length > 0 ? round3(expectedSum) : plannedSec);

  const finalActualSec = actualSec !== null ? round3(actualSec) : null;
  const refActual = finalActualSec !== null ? finalActualSec : plannedSec;
  const driftSec = (refActual !== null && expectedSec !== null)
    ? round3(refActual - expectedSec)
    : null;
  const withinTolerance = driftSec !== null ? Math.abs(driftSec) <= maxDriftSec : null;

  return {
    targetDurationSec: targetTotal,
    report: {
      alignToSpec,
      trimMode,
      maxDriftSec,
      expectedSec,
      plannedSec,
      actualSec: finalActualSec,
      driftSec,
      withinTolerance,
      trimmedCount,
      clips: clipReports.map((c) => ({
        index: c.index,
        path: c.path,
        nodeId: c.nodeId || null,
        shotId: c.shotId || null,
        sourceDurationSec: c.sourceDurationSec,
        targetDurationSec: c.targetDurationSec,
        startSec: c.effectiveStartSec,
        durationSec: c.effectiveDurationSec,
        trimMode: c.trimMode,
        trimmed: c.trimmed,
        driftSec: (c.effectiveDurationSec !== null && c.targetDurationSec !== null)
          ? round3(c.effectiveDurationSec - c.targetDurationSec)
          : null,
      })),
    },
  };
}

function resolveValidatedRenderSpec(dataDir, projectId, opts = {}) {
  const rootInfo = resolveProjectRoot(dataDir, projectId);
  if (!rootInfo.ok) return { ok: false, status: 400, error: rootInfo.error };

  const outCheck = safeOutputName(opts.outputName || opts.filename);
  if (!outCheck.ok) return { ok: false, status: 400, error: outCheck.error };

  const trimCheck = normalizeTrimMode(opts.trimMode);
  if (!trimCheck.ok) return trimCheck;
  const trimMode = trimCheck.value;

  const driftCheck = normalizeMaxDriftSec(opts.maxDriftSec);
  if (!driftCheck.ok) return driftCheck;
  const maxDriftSec = driftCheck.value;

  const alignToSpec = opts.alignToSpec !== false;

  const specLoaded = loadEpisodeSpecSafe(dataDir, rootInfo.projectId, opts);
  if (!specLoaded.ok) return specLoaded;
  const spec = specLoaded.spec;
  const specIndex = spec ? buildSpecDurationIndex(spec) : null;

  const clipSource = loadClipsFromOptsOrTimeline(dataDir, rootInfo.projectId, opts, spec);
  if (!clipSource.ok) return clipSource;

  const ffprobeBin = resolveTrustedMediaBinary(opts.ffprobeBin, 'ffprobe');
  const resolvedClips = [];
  const clipReports = [];
  const totalClips = clipSource.clips.length;

  for (let i = 0; i < totalClips; i += 1) {
    const clip = clipSource.clips[i];
    const checked = resolveSafeProjectInput(dataDir, rootInfo.projectId, clip.path);
    if (!checked.ok) return checked;
    const probe = probeClipMediaSync(checked.path, ffprobeBin);

    const specShot = lookupSpecShot(specIndex, {
      shotId: clip.shotId || '',
      nodeId: clip.nodeId || '',
      index: i,
      totalClips,
    });

    const explicitStart = toNonNegativeNum(clip.startSec);
    const explicitDuration = toPositiveNum(clip.durationSec);
    const clipTarget = toPositiveNum(clip.targetDurationSec);
    const specTarget = specShot?.durationSec ?? null;
    const hasSpecOverride = specTarget !== null;
    const targetDurationSec = specTarget ?? clipTarget ?? explicitDuration;

    let clipTrimMode = trimMode;
    if (clip.trimMode) {
      const cTrimCheck = normalizeTrimMode(clip.trimMode);
      if (!cTrimCheck.ok) return cTrimCheck;
      clipTrimMode = cTrimCheck.value;
    }

    const win = resolveClipTrimWindow({
      startSec: clip.startSec,
      durationSec: clip.durationSec,
      targetDurationSec,
      probedDurationSec: probe.durationSec,
      trimMode: clipTrimMode,
      alignToSpec,
      hasExplicitStart: explicitStart !== null,
      hasExplicitDuration: explicitDuration !== null,
      hasSpecOverride,
    });

    let slotAudioPath = null;
    let slotAudioDurationSec = clip.audioDurationSec;
    let slotHasAudio = probe.hasAudio;
    if (clip.audioPath) {
      const checkedAudio = resolveSafeProjectInput(dataDir, rootInfo.projectId, String(clip.audioPath));
      if (!checkedAudio.ok) return checkedAudio;
      slotAudioPath = checkedAudio.path;
      if (slotAudioDurationSec === undefined || slotAudioDurationSec === null || slotAudioDurationSec === '') {
        const audioProbe = probeAudioDurationSync(slotAudioPath, { ffprobeBin });
        slotHasAudio = audioProbe.hasAudio;
        slotAudioDurationSec = audioProbe.durationSec;
      } else {
        slotHasAudio = true;
      }
    }

    resolvedClips.push({
      path: checked.path,
      relativePath: checked.relativePath,
      nodeId: clip.nodeId || null,
      shotId: clip.shotId || specShot?.shotId || null,
      startSec: win.startSec,
      durationSec: win.durationSec,
      targetDurationSec: win.targetDurationSec,
      hasAudio: slotHasAudio,
      probedDurationSec: probe.durationSec,
      trimMode: win.trimMode,
      ...(slotAudioPath ? { audioPath: slotAudioPath } : {}),
      ...(slotAudioDurationSec !== undefined ? { audioDurationSec: slotAudioDurationSec } : {}),
      ...(typeof clip.alignAudio === 'boolean' ? { alignAudio: clip.alignAudio } : {}),
      ...(clip.audioSlotRole ? { audioSlotRole: clip.audioSlotRole } : {}),
      ...(clip.maxAtempo !== undefined ? { maxAtempo: clip.maxAtempo } : {}),
      ...(clip.minAtempo !== undefined ? { minAtempo: clip.minAtempo } : {}),
      ...(typeof clip.allowSlowdown === 'boolean' ? { allowSlowdown: clip.allowSlowdown } : {}),
    });

    clipReports.push({
      index: i,
      path: checked.relativePath,
      nodeId: clip.nodeId || null,
      shotId: clip.shotId || specShot?.shotId || null,
      sourceDurationSec: probe.durationSec !== null ? round3(probe.durationSec) : null,
      targetDurationSec: win.targetDurationSec,
      effectiveStartSec: win.effectiveStartSec,
      effectiveDurationSec: win.effectiveDurationSec,
      trimMode: win.trimMode,
      trimmed: win.trimmed,
    });
  }

  let resolvedDialogueStem = null;
  if (opts.dialogueStemPath) {
    const checked = resolveSafeProjectInput(dataDir, rootInfo.projectId, String(opts.dialogueStemPath));
    if (!checked.ok) return checked;
    resolvedDialogueStem = checked;
  }

  let resolvedAmbienceStem = null;
  if (opts.ambienceStemPath) {
    const checked = resolveSafeProjectInput(dataDir, rootInfo.projectId, String(opts.ambienceStemPath));
    if (!checked.ok) return checked;
    resolvedAmbienceStem = checked;
  }

  let resolvedBgm = null;
  const rawBgm = opts.bgmPath || opts.audioPath;
  if (rawBgm) {
    const checked = resolveSafeProjectInput(dataDir, rootInfo.projectId, String(rawBgm));
    if (!checked.ok) return checked;
    resolvedBgm = checked;
  }

  let resolvedSub = null;
  const rawSub = opts.subtitlePath;
  if (rawSub) {
    const checked = resolveSafeProjectInput(dataDir, rootInfo.projectId, String(rawSub));
    if (!checked.ok) return checked;
    resolvedSub = checked;
  }

  const exportsDir = path.join(rootInfo.projectRoot, 'exports');
  const outputPath = path.join(exportsDir, outCheck.value);
  const relativePath = path.relative(rootInfo.projectRoot, outputPath).replace(/\\/g, '/');

  const plan = buildEpisodeStitchArgs({
    clips: resolvedClips,
    outputPath,
    aspectRatio: opts.aspectRatio || '9:16',
    width: opts.width,
    height: opts.height,
    fps: opts.fps,
    dialogueStemPath: resolvedDialogueStem?.path,
    dialogueVolume: opts.dialogueVolume,
    ambienceStemPath: resolvedAmbienceStem?.path,
    ambienceVolume: opts.ambienceVolume,
    bgmPath: resolvedBgm?.path,
    bgmVolume: opts.bgmVolume,
    durationSec: opts.durationSec,
    subtitlePath: resolvedSub?.path,
    subtitleMode: opts.subtitleMode,
    alignToSpec,
    trimMode,
    audioSlotAlign: Boolean(opts.audioSlotAlign || opts.alignAudioSlots),
    maxAtempo: opts.maxAtempo,
    minAtempo: opts.minAtempo,
    allowSlowdown: opts.allowSlowdown,
    ffprobeBin,
  });
  if (!plan.ok) return plan;

  const explicitEpisodeDuration = toPositiveNum(opts.durationSec);
  const durationMeta = buildDurationReport({
    alignToSpec,
    trimMode,
    maxDriftSec,
    clipReports,
    explicitEpisodeDuration,
    actualSec: null,
  });

  return {
    ok: true,
    projectId: rootInfo.projectId,
    source: clipSource.source,
    specSource: specLoaded.source,
    exportsDir,
    outputPath,
    relativePath,
    resolvedClips,
    resolvedBgm,
    resolvedSub,
    ffprobeBin,
    targetDurationSec: durationMeta.targetDurationSec,
    durationReport: durationMeta.report,
    plan,
  };
}

/**
 * Generates a validated FFmpeg render plan without executing FFmpeg.
 */
export function previewRenderPlan(dataDir, projectId = 'default', opts = {}) {
  const prep = resolveValidatedRenderSpec(dataDir, projectId, opts);
  if (!prep.ok) return prep;
  return {
    ok: true,
    status: 200,
    projectId: prep.projectId,
    source: prep.source,
    specSource: prep.specSource,
    outputPath: prep.outputPath,
    relativePath: prep.relativePath,
    clipCount: prep.plan.clipCount,
    subtitleMode: prep.plan.subtitleMode,
    aspectRatio: prep.plan.aspectRatio,
    width: prep.plan.width,
    height: prep.plan.height,
    fps: prep.plan.fps,
    hasAudio: prep.plan.hasAudio,
    targetDurationSec: prep.targetDurationSec,
    durationReport: prep.durationReport,
    ffmpegArgs: prep.plan.args,
    ...(prep.plan.audioSlotAlign ? {
      audioSlotAlign: true,
      hasOverLimitAudio: Boolean(prep.plan.hasOverLimitAudio),
      slotAlignments: prep.plan.slotAlignments || [],
      warnings: prep.plan.warnings || [],
    } : {}),
  };
}

function killProcessTree(child, signal = 'SIGTERM') {
  if (!child || !child.pid) return;
  if (process.platform !== 'win32') {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch { /* fall through to direct kill */ }
  }
  try {
    child.kill(signal);
  } catch { /* ignore */ }
}

function parseFfmpegProgressLine(line, state, totalDurationSec) {
  const eq = line.indexOf('=');
  if (eq === -1) return null;
  const key = line.slice(0, eq).trim();
  const val = line.slice(eq + 1).trim();
  if (key === 'out_time_us' || key === 'out_time_ms') {
    const n = Number(val);
    if (Number.isFinite(n) && n >= 0) {
      state.outTimeSec = round3(n / 1_000_000);
    }
  } else if (key === 'frame') {
    const n = Number(val);
    if (Number.isFinite(n) && n >= 0) state.frame = Math.floor(n);
  } else if (key === 'fps') {
    const n = Number(val);
    if (Number.isFinite(n) && n >= 0) state.fps = n;
  } else if (key === 'speed') {
    state.speed = val;
  } else if (key === 'progress') {
    const done = val === 'end';
    let percent = null;
    if (totalDurationSec && totalDurationSec > 0 && state.outTimeSec !== null) {
      percent = Math.min(100, Math.max(0, Math.round((state.outTimeSec / totalDurationSec) * 1000) / 10));
    } else if (done) {
      percent = 100;
    }
    return {
      outTimeSec: state.outTimeSec,
      percent,
      frame: state.frame,
      fps: state.fps,
      speed: state.speed,
      done,
    };
  }
  return null;
}

function spawnFfmpegCancellable(ffmpegBin, baseArgs, {
  timeoutMs = 120000,
  signal = null,
  onProgress = null,
  totalDurationSec = null,
} = {}) {
  if (signal && signal.aborted) {
    return Promise.resolve({ ok: false, cancelled: true, reason: 'aborted' });
  }
  const execArgs = ['-progress', 'pipe:1', '-nostats', ...baseArgs];
  const env = { ...process.env };
  delete env.FFREPORT;

  return new Promise((resolve) => {
    let settled = false;
    let cancelled = false;
    let timedOut = false;
    let killTimer = null;
    let timeoutTimer = null;
    const stderrRing = new RingBuffer64K(65536);
    let stdoutBuf = '';
    const progState = { outTimeSec: null, frame: null, fps: null, speed: null };

    const cleanup = () => {
      if (timeoutTimer) { clearTimeout(timeoutTimer); timeoutTimer = null; }
      if (killTimer) { clearTimeout(killTimer); killTimer = null; }
      if (signal && onAbort) {
        try { signal.removeEventListener('abort', onAbort); } catch { /* ignore */ }
      }
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    let child;
    try {
      child = spawn(ffmpegBin, execArgs, {
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env,
      });
    } catch (err) {
      finish({ ok: false, enoent: err?.code === 'ENOENT', error: err, stderr: '' });
      return;
    }

    const terminate = () => {
      killProcessTree(child, 'SIGTERM');
      if (!killTimer) {
        killTimer = setTimeout(() => {
          killProcessTree(child, 'SIGKILL');
        }, 1000);
        if (typeof killTimer.unref === 'function') killTimer.unref();
      }
    };

    const onAbort = () => {
      if (settled || cancelled) return;
      cancelled = true;
      terminate();
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    timeoutTimer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      terminate();
    }, timeoutMs);
    if (typeof timeoutTimer.unref === 'function') timeoutTimer.unref();

    child.stdout.on('data', (chunk) => {
      stdoutBuf += String(chunk);
      let nlIdx;
      while ((nlIdx = stdoutBuf.indexOf('\n')) !== -1) {
        const line = stdoutBuf.slice(0, nlIdx).trim();
        stdoutBuf = stdoutBuf.slice(nlIdx + 1);
        if (line && typeof onProgress === 'function') {
          const ev = parseFfmpegProgressLine(line, progState, totalDurationSec);
          if (ev) {
            try { onProgress(ev); } catch { /* ignore listener errors */ }
          }
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      stderrRing.append(chunk);
    });

    child.on('error', (err) => {
      finish({ ok: false, enoent: err?.code === 'ENOENT', error: err, stderr: stderrRing.toString() });
    });

    child.on('close', (code, exitSignal) => {
      if (cancelled) {
        finish({ ok: false, cancelled: true, exitSignal, stderr: stderrRing.toString() });
        return;
      }
      if (timedOut) {
        finish({ ok: false, timedOut: true, exitSignal, stderr: stderrRing.toString() });
        return;
      }
      if (code === 0) {
        finish({ ok: true, stderr: stderrRing.toString() });
        return;
      }
      finish({ ok: false, code, exitSignal, stderr: stderrRing.toString() });
    });
  });
}

/**
 * Validates inputs, executes FFmpeg via cancellable detached spawn (zero shell interpolation),
 * verifies the output MP4 header (`ftyp`) and size, atomically promotes the file,
 * and returns structured metadata including SHA-256.
 */
export async function renderEpisodeMp4(dataDir, projectId = 'default', opts = {}) {
  const prep = resolveValidatedRenderSpec(dataDir, projectId, opts);
  if (!prep.ok) return prep;

  fs.mkdirSync(prep.exportsDir, { recursive: true });
  const tmpOutputPath = path.join(
    prep.exportsDir,
    `.tmp_${process.pid}_${Date.now()}_${path.basename(prep.outputPath)}`
  );

  const execArgs = prep.plan.args.slice(0, -1).concat(tmpOutputPath);
  if (hasUntrustedExplicitBinary(opts.ffmpegBin, 'ffmpeg')) {
    return {
      ok: false,
      status: 503,
      error: 'FFMPEG_NOT_AVAILABLE',
      ffmpegArgs: prep.plan.args,
    };
  }
  const ffmpegBin = resolveTrustedMediaBinary(opts.ffmpegBin, 'ffmpeg');
  const timeoutMs = Number.isFinite(Number(opts.timeoutMs)) ? Math.max(1000, Number(opts.timeoutMs)) : 120000;

  const runRes = await spawnFfmpegCancellable(ffmpegBin, execArgs, {
    timeoutMs,
    signal: opts.signal || null,
    onProgress: typeof opts.onProgress === 'function' ? opts.onProgress : null,
    totalDurationSec: prep.targetDurationSec ?? prep.durationReport?.plannedSec ?? null,
  });

  if (!runRes.ok) {
    try { if (fs.existsSync(tmpOutputPath)) fs.unlinkSync(tmpOutputPath); } catch { /* ignore */ }
    if (runRes.cancelled) {
      return {
        ok: false,
        status: 499,
        error: 'FFMPEG_RENDER_CANCELLED',
        cancelled: true,
        ffmpegArgs: prep.plan.args,
      };
    }
    if (runRes.enoent) {
      return {
        ok: false,
        status: 503,
        error: 'FFMPEG_NOT_AVAILABLE',
        ffmpegArgs: prep.plan.args,
      };
    }
    if (runRes.timedOut) {
      return {
        ok: false,
        status: 504,
        error: 'FFMPEG_RENDER_TIMEOUT',
        detail: String(runRes.stderr || `timeout after ${timeoutMs}ms`).slice(-500),
        ffmpegArgs: prep.plan.args,
      };
    }
    return {
      ok: false,
      status: 500,
      error: 'FFMPEG_RENDER_FAILED',
      detail: String(runRes.stderr || runRes.error?.message || runRes.error || '').slice(-500),
      ffmpegArgs: prep.plan.args,
    };
  }

  try {
    if (!fs.existsSync(tmpOutputPath)) {
      return { ok: false, status: 500, error: 'OUTPUT_MISSING', ffmpegArgs: prep.plan.args };
    }
    const stat = fs.statSync(tmpOutputPath);
    if (stat.size === 0) {
      fs.unlinkSync(tmpOutputPath);
      return { ok: false, status: 500, error: 'OUTPUT_EMPTY', ffmpegArgs: prep.plan.args };
    }
    if (!hasFtypHeader(tmpOutputPath)) {
      fs.unlinkSync(tmpOutputPath);
      return { ok: false, status: 500, error: 'OUTPUT_INVALID_MP4_HEADER', ffmpegArgs: prep.plan.args };
    }

    const sha256 = sha256File(tmpOutputPath);
    fs.renameSync(tmpOutputPath, prep.outputPath);

    const outProbe = probeClipMediaSync(prep.outputPath, prep.ffprobeBin);
    const actualSec = outProbe.durationSec !== null ? round3(outProbe.durationSec) : null;
    const expectedSec = prep.durationReport.expectedSec;
    const refActual = actualSec !== null ? actualSec : prep.durationReport.plannedSec;
    const driftSec = (refActual !== null && expectedSec !== null)
      ? round3(refActual - expectedSec)
      : null;
    const withinTolerance = driftSec !== null
      ? Math.abs(driftSec) <= prep.durationReport.maxDriftSec
      : null;
    const durationReport = {
      ...prep.durationReport,
      actualSec,
      driftSec,
      withinTolerance,
    };

    const expectedAspectRatio = (opts.width && opts.height)
      ? `${prep.plan.width}:${prep.plan.height}`
      : prep.plan.aspectRatio;
    const qcOverrides = opts.qc && typeof opts.qc === 'object' ? opts.qc : {};
    let qc = null;
    const warnings = Array.isArray(prep.plan.warnings) ? [...prep.plan.warnings] : [];
    if (opts.runQc !== false && opts.qc !== false) {
      try {
        qc = await runEpisodeQc(dataDir, prep.projectId, {
          filePath: prep.relativePath,
          expectedDurationSec: prep.targetDurationSec ?? durationReport.expectedSec ?? undefined,
          maxDurationDriftSec: durationReport.maxDriftSec,
          expectedAspectRatio,
          requireAudio: prep.plan.hasAudio,
          ffprobeBin: prep.ffprobeBin,
          ffmpegBin,
          ...qcOverrides,
        });
        if (!qc || qc.ok === false) {
          warnings.push({
            code: qc?.error || 'QC_FAILED',
            severity: 'warning',
            message: qc?.detail || `Episode QC failed to execute (${qc?.error || 'unknown'})`,
          });
        } else if (Array.isArray(qc.issues) && qc.issues.length > 0) {
          for (const issue of qc.issues) {
            warnings.push({
              code: issue.code || 'QC_ISSUE',
              severity: issue.severity || 'warning',
              message: issue.message || String(issue.code || 'QC issue'),
              ...(issue.detail !== undefined ? { detail: issue.detail } : {}),
            });
          }
        }
      } catch (qcErr) {
        qc = {
          ok: false,
          passed: false,
          verdict: 'error',
          error: 'QC_EXCEPTION',
          detail: String(qcErr?.message || qcErr).slice(0, 500),
        };
        warnings.push({
          code: 'QC_EXCEPTION',
          severity: 'warning',
          message: qc.detail,
        });
      }
    }

    return {
      ok: true,
      status: 200,
      projectId: prep.projectId,
      source: prep.source,
      specSource: prep.specSource,
      outputPath: prep.outputPath,
      relativePath: prep.relativePath,
      bytes: stat.size,
      sha256,
      clipCount: prep.plan.clipCount,
      subtitleMode: prep.plan.subtitleMode,
      aspectRatio: prep.plan.aspectRatio,
      width: prep.plan.width,
      height: prep.plan.height,
      fps: prep.plan.fps,
      hasAudio: prep.plan.hasAudio,
      targetDurationSec: prep.targetDurationSec,
      durationReport,
      qc,
      warnings,
      ffmpegArgs: prep.plan.args,
    };
  } catch (err) {
    try { if (fs.existsSync(tmpOutputPath)) fs.unlinkSync(tmpOutputPath); } catch { /* ignore */ }
    return {
      ok: false,
      status: 500,
      error: 'OUTPUT_VALIDATION_FAILED',
      detail: String(err?.message || err),
      ffmpegArgs: prep.plan.args,
    };
  }
}

export function createEpisodeRenderMcpHandlers(dataDir, opts = {}) {
  const eventBus = opts?.eventBus || null;
  return {
    render_episode_mp4: (params = {}) => {
      const safeParams = { ...params };
      delete safeParams.ffmpegBin;
      delete safeParams.ffprobeBin;
      const projectId = String(safeParams.projectId || 'default');
      if (eventBus && typeof eventBus.emit === 'function') {
        safeParams.onProgress = (prog) => {
          eventBus.emit(projectId, { op: 'render_episode_mp4_progress', ...prog }, 'mcp');
        };
      }
      return renderEpisodeMp4(dataDir, projectId, safeParams).then((out) => {
        if (out?.ok && eventBus && typeof eventBus.emit === 'function') {
          eventBus.emit(projectId, { op: 'render_episode_mp4', output: out.relativePath, bytes: out.bytes }, 'mcp');
        }
        return out;
      });
    },
    render_plan_preview: (params = {}) => {
      const safeParams = { ...params };
      delete safeParams.ffmpegBin;
      delete safeParams.ffprobeBin;
      return previewRenderPlan(dataDir, String(safeParams.projectId || 'default'), safeParams);
    },
  };
}
