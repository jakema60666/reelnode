import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { assertSafeSegment } from './securityR2.mjs';

const execFileAsync = promisify(execFile);

export const ASPECT_PRESETS = Object.freeze({
  '9:16': { width: 720, height: 1280 },
  '16:9': { width: 1280, height: 720 },
  '1:1': { width: 1080, height: 1080 },
  '3:4': { width: 960, height: 1280 },
});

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
        out.push({
          path: p.trim(),
          startSec: Number.isFinite(Number(item.startSec)) ? Number(item.startSec) : undefined,
          durationSec: Number.isFinite(Number(item.durationSec)) ? Number(item.durationSec) : undefined,
        });
      }
    }
  }
  return out;
}

export function probeClipMediaSync(filePath, ffprobeBin = process.env.FFPROBE_PATH || 'ffprobe') {
  try {
    const out = execFileSync(String(ffprobeBin || 'ffprobe'), [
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
        return p
          ? {
              path: p,
              startSec: c.startSec,
              durationSec: c.durationSec,
              hasAudio: typeof c.hasAudio === 'boolean' ? c.hasAudio : undefined,
              probedDurationSec: Number.isFinite(Number(c.probedDurationSec)) ? Number(c.probedDurationSec) : undefined,
            }
          : null;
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
  const anyClipHasAudio = clips.some((c) => Boolean(c.hasAudio));
  const useStemMix = hasStems;
  const concatIncludesAudio = anyClipHasAudio && !hasDialogueStem;
  const hasAudio = hasBgm || hasStems || anyClipHasAudio;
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

  const args = ['-hide_banner', '-loglevel', 'error'];

  for (const clip of clips) {
    if (Number.isFinite(Number(clip.startSec)) && Number(clip.startSec) > 0) {
      args.push('-ss', String(Number(clip.startSec)));
    }
    if (Number.isFinite(Number(clip.durationSec)) && Number(clip.durationSec) > 0) {
      args.push('-t', String(Number(clip.durationSec)));
    }
    args.push('-i', clip.path);
  }

  let nextInputIdx = clips.length;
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
  for (let i = 0; i < clips.length; i += 1) {
    filterParts.push(
      `[${i}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
      `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,` +
      `fps=${fps},setsar=1,format=yuv420p[v${i}]`
    );
    if (concatIncludesAudio) {
      if (clips[i].hasAudio) {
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

export function extractApprovedActiveTakeClips(project) {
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

  const out = [];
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
    out.push({ path: relPath });
  }
  return out;
}

function loadClipsFromOptsOrTimeline(dataDir, projectId, opts = {}) {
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
        const autoClips = extractApprovedActiveTakeClips(project);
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

function resolveValidatedRenderSpec(dataDir, projectId, opts = {}) {
  const rootInfo = resolveProjectRoot(dataDir, projectId);
  if (!rootInfo.ok) return { ok: false, status: 400, error: rootInfo.error };

  const outCheck = safeOutputName(opts.outputName || opts.filename);
  if (!outCheck.ok) return { ok: false, status: 400, error: outCheck.error };

  const clipSource = loadClipsFromOptsOrTimeline(dataDir, rootInfo.projectId, opts);
  if (!clipSource.ok) return clipSource;

  const ffprobeBin = String(opts.ffprobeBin || process.env.FFPROBE_PATH || 'ffprobe');
  const resolvedClips = [];
  for (const clip of clipSource.clips) {
    const checked = resolveSafeProjectInput(dataDir, rootInfo.projectId, clip.path);
    if (!checked.ok) return checked;
    const probe = probeClipMediaSync(checked.path, ffprobeBin);
    resolvedClips.push({
      path: checked.path,
      relativePath: checked.relativePath,
      startSec: clip.startSec,
      durationSec: clip.durationSec,
      hasAudio: probe.hasAudio,
      probedDurationSec: probe.durationSec,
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
  });
  if (!plan.ok) return plan;

  return {
    ok: true,
    projectId: rootInfo.projectId,
    source: clipSource.source,
    exportsDir,
    outputPath,
    relativePath,
    resolvedClips,
    resolvedBgm,
    resolvedSub,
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
    outputPath: prep.outputPath,
    relativePath: prep.relativePath,
    clipCount: prep.plan.clipCount,
    subtitleMode: prep.plan.subtitleMode,
    aspectRatio: prep.plan.aspectRatio,
    width: prep.plan.width,
    height: prep.plan.height,
    fps: prep.plan.fps,
    hasAudio: prep.plan.hasAudio,
    ffmpegArgs: prep.plan.args,
  };
}

/**
 * Validates inputs, executes FFmpeg via execFile (zero shell interpolation),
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
  const ffmpegBin = String(opts.ffmpegBin || process.env.FFMPEG_PATH || 'ffmpeg');
  const timeoutMs = Number.isFinite(Number(opts.timeoutMs)) ? Math.max(1000, Number(opts.timeoutMs)) : 120000;

  try {
    await execFileAsync(ffmpegBin, execArgs, {
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
  } catch (err) {
    try { if (fs.existsSync(tmpOutputPath)) fs.unlinkSync(tmpOutputPath); } catch { /* ignore */ }
    if (err && err.code === 'ENOENT') {
      return {
        ok: false,
        status: 503,
        error: 'FFMPEG_NOT_AVAILABLE',
        ffmpegArgs: prep.plan.args,
      };
    }
    return {
      ok: false,
      status: 500,
      error: 'FFMPEG_RENDER_FAILED',
      detail: String(err?.stderr || err?.message || err).slice(0, 500),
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

    return {
      ok: true,
      status: 200,
      projectId: prep.projectId,
      source: prep.source,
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

export function createEpisodeRenderMcpHandlers(dataDir) {
  return {
    render_episode_mp4: (params = {}) => renderEpisodeMp4(dataDir, String(params.projectId || 'default'), params),
    render_plan_preview: (params = {}) => previewRenderPlan(dataDir, String(params.projectId || 'default'), params),
  };
}
