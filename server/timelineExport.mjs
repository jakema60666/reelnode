/**
 * Server-side multi-track timeline atomic persistence & FFmpeg export planner (Q1 + Smart Rough Cut).
 *
 * Reuses `buildEpisodeStitchArgs` and `extractApprovedActiveTakeClips` from
 * `server/episodeRenderer.mjs` without altering existing render behavior.
 * When Smart Rough Cut metadata (`roughCutBgm`, `opts.roughCut`, or `timeline.roughCutMeta`)
 * is active, emits explicit FFmpeg filter graphs with:
 *   - trim / atrim / setpts / asetpts
 *   - BGM loop (-stream_loop -1) or trim + afade in/out + volume
 *   - deterministic voice ducking (volume=enable='between(t,...)' or sidechaincompress)
 *   - loudnorm normalization
 *   - soft / burn / none subtitles + .srt
 * Persists editor timeline state atomically to `<dataDir>/timeline/<projectId>.json`.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  ASPECT_PRESETS,
  buildEpisodeStitchArgs,
  extractApprovedActiveTakeClips,
} from './episodeRenderer.mjs';
import {
  buildSingleSlotAudioAlignment,
  probeAudioDurationSync,
} from './audioGraph.mjs';
import {
  createEmptyTimeline,
  normalizeTimeline,
  buildTimelineExportPlan,
  importSubtitlesIntoTimeline,
  initTimelineFromEpisodeSpec,
  clamp,
  round3,
} from '../src/core/timelineEditor.js';
import {
  dbToLinear,
  getBgmPresetById,
  mergeIntervals,
  resolveBgmPresetFromRef,
} from '../src/core/smartRoughCut.js';
import { synthesizeBgmPresetWav } from './smartRoughCutService.mjs';
import { FLOW_CLIP_SEC } from '../src/core/huobaoRules.js';

export { FLOW_CLIP_SEC };

const exportJobs = new Map();

function sanitizeId(id, fallback = 'default') {
  const cleaned = String(id || fallback).trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  return cleaned || fallback;
}

function timelineEditorFileFor(dataDir, projectId) {
  const safeId = sanitizeId(projectId);
  return {
    projectId: safeId,
    dir: path.resolve(dataDir, 'timeline'),
    filePath: path.resolve(dataDir, 'timeline', `${safeId}.json`),
  };
}

function exportJobsFileFor(dataDir) {
  return path.resolve(dataDir, 'timeline', 'export-jobs.json');
}

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

function readExportJobsFile(dataDir) {
  if (!dataDir) return {};
  const filePath = exportJobsFileFor(dataDir);
  if (!fs.existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    const map = {};
    const source = parsed && typeof parsed === 'object' && parsed.jobs && typeof parsed.jobs === 'object'
      ? parsed.jobs
      : parsed;
    if (Array.isArray(source)) {
      for (const item of source) {
        if (item && typeof item === 'object' && item.jobId) {
          map[String(item.jobId)] = item;
        }
      }
    } else if (source && typeof source === 'object') {
      for (const [key, item] of Object.entries(source)) {
        if (item && typeof item === 'object' && (item.jobId || item.status)) {
          const id = String(item.jobId || key);
          map[id] = { ...item, jobId: id };
        }
      }
    }
    return map;
  } catch (err) {
    console.error(`[timelineExport] Failed to read export-jobs.json: ${err.message}`);
    return {};
  }
}

function writeExportJobsFile(dataDir, jobsMap) {
  if (!dataDir) return;
  atomicWriteJson(exportJobsFileFor(dataDir), {
    version: '1.0',
    updatedAt: new Date().toISOString(),
    jobs: jobsMap,
  });
}

function persistExportJob(dataDir, job) {
  if (!job || !job.jobId) return;
  exportJobs.set(job.jobId, job);
  if (!dataDir) return;
  const diskMap = readExportJobsFile(dataDir);
  diskMap[job.jobId] = job;
  writeExportJobsFile(dataDir, diskMap);
}

export function recoverTimelineExportJobs(dataDir, options = {}) {
  if (!dataDir) {
    return { ok: true, totalJobs: 0, interruptedCount: 0, interruptedIds: [] };
  }
  const ts = new Date().toISOString();
  const reason = String(
    options.reason || '服务重启或异常中断，导出任务未能完成（已标记 interrupted，未标记成功）'
  );
  const retryHint = String(
    options.retryHint || '请检查输入片段后重新发起时间线导出任务。'
  );
  const diskMap = readExportJobsFile(dataDir);
  const interruptedIds = [];
  let totalJobs = 0;

  for (const [id, rawJob] of Object.entries(diskMap)) {
    if (!rawJob || typeof rawJob !== 'object') continue;
    totalJobs += 1;
    const job = { ...rawJob, jobId: String(rawJob.jobId || id) };
    if (job.status === 'running') {
      job.status = 'interrupted';
      job.interruptedAt = ts;
      job.interruptedReason = reason;
      job.error = job.error || `EXPORT_INTERRUPTED_ON_STARTUP: ${reason}`;
      job.retryHint = job.retryHint || retryHint;
      job.updatedAt = ts;
      interruptedIds.push(job.jobId);
    }
    diskMap[job.jobId] = job;
    exportJobs.set(job.jobId, job);
  }

  if (interruptedIds.length > 0) {
    writeExportJobsFile(dataDir, diskMap);
  }

  return {
    ok: true,
    path: exportJobsFileFor(dataDir),
    totalJobs,
    interruptedCount: interruptedIds.length,
    interruptedIds,
  };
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

function preserveTimelineExtras(raw, normalized) {
  const out = { ...normalized };
  if (raw && typeof raw === 'object') {
    if (raw.roughCutMeta) out.roughCutMeta = raw.roughCutMeta;
    if (raw.undoSnapshot) out.undoSnapshot = raw.undoSnapshot;
    if (Array.isArray(raw.clips)) {
      const metaById = new Map();
      for (const c of raw.clips) {
        if (c && c.id && c.roughCutBgm) metaById.set(String(c.id), c.roughCutBgm);
      }
      if (metaById.size > 0) {
        out.clips = out.clips.map((c) => (metaById.has(c.id) ? { ...c, roughCutBgm: metaById.get(c.id) } : c));
      }
    }
  }
  return out;
}

export function loadTimelineEditorState(dataDir, projectId = 'default') {
  const loc = timelineEditorFileFor(dataDir, projectId);
  if (!fs.existsSync(loc.filePath)) {
    return {
      ok: true,
      status: 200,
      exists: false,
      projectId: loc.projectId,
      path: loc.filePath,
      timeline: createEmptyTimeline({ projectId: loc.projectId }),
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(loc.filePath, 'utf-8'));
    const normalized = normalizeTimeline({ ...parsed, projectId: loc.projectId });
    return {
      ok: true,
      status: 200,
      exists: true,
      projectId: loc.projectId,
      path: loc.filePath,
      timeline: preserveTimelineExtras(parsed, normalized),
    };
  } catch (err) {
    return {
      ok: false,
      status: 500,
      error: `TIMELINE_STATE_CORRUPT: ${err.message}`,
      projectId: loc.projectId,
      path: loc.filePath,
    };
  }
}

export function saveTimelineEditorState(dataDir, projectId = 'default', timelineInput = {}) {
  const loc = timelineEditorFileFor(dataDir, projectId);
  const normalized = normalizeTimeline({
    ...timelineInput,
    projectId: loc.projectId,
    updatedAt: new Date().toISOString(),
  });
  const timeline = preserveTimelineExtras(timelineInput, normalized);
  atomicWriteJson(loc.filePath, timeline);
  return {
    ok: true,
    status: 200,
    projectId: loc.projectId,
    path: loc.filePath,
    timeline,
  };
}

function tryReadEpisodeSpec(dataDir, projectId) {
  const safeId = sanitizeId(projectId);
  const candidates = [
    path.resolve(dataDir, 'projects', safeId, 'episode-spec.json'),
    path.resolve(dataDir, 'episode-spec', `${safeId}.json`),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      try {
        return JSON.parse(fs.readFileSync(p, 'utf-8'));
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function importSubtitlesToTimelineState(dataDir, projectId = 'default', opts = {}) {
  const current = loadTimelineEditorState(dataDir, projectId);
  if (!current.ok) return current;

  let shots = Array.isArray(opts.shots) ? opts.shots : [];
  if (!shots.length) {
    const spec = tryReadEpisodeSpec(dataDir, projectId);
    if (spec && Array.isArray(spec.shots)) {
      shots = spec.shots;
    }
  }
  if (!shots.length) {
    return {
      ok: false,
      status: 400,
      error: 'NO_SHOTS_AVAILABLE_FOR_SUBTITLES',
      retryHint: '请先在分镜/剧本中填写台词，或在请求体中传入 shots 数组。',
    };
  }

  const baseTimeline = opts.timeline
    ? normalizeTimeline({ ...opts.timeline, projectId: current.projectId })
    : current.timeline;

  const imported = importSubtitlesIntoTimeline(baseTimeline, shots, { mode: opts.mode || 'replace' });
  if (!imported.ok) {
    return { ok: false, status: 409, error: imported.error };
  }

  const saved = saveTimelineEditorState(dataDir, current.projectId, imported.timeline);
  return {
    ...saved,
    importedCount: imported.importedCount,
  };
}

function resolveRoughCutExportConfig(timelineInput, plan, opts = {}) {
  const rawBgmClip = (timelineInput?.clips || []).find((c) => c && c.roughCutBgm) || null;
  const rcBgm = rawBgmClip?.roughCutBgm || timelineInput?.roughCutMeta?.bgm || null;
  const optRc = opts.roughCut && typeof opts.roughCut === 'object' ? opts.roughCut : null;

  const hasRoughCutSignals = Boolean(
    opts.useRoughCutFilters === true ||
    optRc ||
    rcBgm ||
    timelineInput?.roughCutMeta ||
    opts.duckingEnabled !== undefined ||
    opts.loudnormEnabled !== undefined ||
    opts.fadeInSec !== undefined ||
    opts.fadeOutSec !== undefined ||
    opts.bgmMode !== undefined
  );

  if (!hasRoughCutSignals) return { enabled: false };

  const totalDur = Math.max(0.1, Number(plan.totalDurationSec) || 4);
  const bgmVolumeRaw = optRc?.bgmVolume ?? opts.bgmVolume ?? rcBgm?.volume ?? 0.28;
  const bgmVolume = Number(bgmVolumeRaw);
  if (!Number.isFinite(bgmVolume) || bgmVolume < 0 || bgmVolume > 2) {
    return { ok: false, status: 400, error: 'INVALID_BGM_VOLUME', retryHint: 'bgmVolume 必须为 0 到 2 之间的数值。' };
  }

  const fadeInRaw = optRc?.fadeInSec ?? opts.fadeInSec ?? rcBgm?.fadeInSec ?? 0.8;
  const fadeOutRaw = optRc?.fadeOutSec ?? opts.fadeOutSec ?? rcBgm?.fadeOutSec ?? 1.2;
  const fadeInSec = round3(clamp(fadeInRaw, 0, totalDur / 2));
  const fadeOutSec = round3(clamp(fadeOutRaw, 0, totalDur / 2));
  const bgmMode = String(optRc?.bgmMode ?? opts.bgmMode ?? rcBgm?.bgmMode ?? rcBgm?.fitAction ?? 'auto').toLowerCase();
  const fitAction = bgmMode === 'loop' || rcBgm?.fitAction === 'loop' ? 'loop' : 'trim';

  const duckingEnabled = (optRc?.duckingEnabled ?? opts.duckingEnabled ?? rcBgm?.duckingEnabled) !== false;
  const duckingMode = String(optRc?.duckingMode ?? opts.duckingMode ?? 'envelope').toLowerCase();
  const duckingDb = round3(clamp(optRc?.duckingDb ?? opts.duckingDb ?? rcBgm?.duckingDb ?? -10, -30, 0));
  const duckingLinear = dbToLinear(duckingDb);

  const rawWindows = Array.isArray(optRc?.duckingWindows)
    ? optRc.duckingWindows
    : (Array.isArray(rcBgm?.duckingWindows) && rcBgm.duckingWindows.length > 0
        ? rcBgm.duckingWindows
        : plan.voiceClips.map((v) => ({ startSec: v.startSec, endSec: v.startSec + v.durationSec })));
  const duckingWindows = duckingEnabled
    ? mergeIntervals(rawWindows.map((w) => ({
        startSec: Math.max(0, Number(w.startSec) || 0),
        endSec: Math.min(totalDur, Number(w.endSec) || 0),
      })))
    : [];

  const loudnormEnabled = (optRc?.loudnormEnabled ?? opts.loudnormEnabled ?? rcBgm?.loudnormEnabled) !== false;
  const loudnormI = round3(clamp(optRc?.loudnormI ?? opts.loudnormI ?? rcBgm?.loudnormI ?? -16, -30, -5));
  const loudnormTP = round3(clamp(optRc?.loudnormTP ?? opts.loudnormTP ?? rcBgm?.loudnormTP ?? -1.5, -9, 0));
  const loudnormLRA = round3(clamp(optRc?.loudnormLRA ?? opts.loudnormLRA ?? rcBgm?.loudnormLRA ?? 11, 1, 20));

  return {
    ok: true,
    enabled: true,
    bgmVolume: round3(bgmVolume),
    fadeInSec,
    fadeOutSec,
    fadeOutStartSec: round3(Math.max(0, totalDur - fadeOutSec)),
    fitAction,
    duckingEnabled,
    duckingMode: duckingMode === 'sidechain' ? 'sidechain' : 'envelope',
    duckingDb,
    duckingLinear,
    duckingWindows,
    loudnormEnabled,
    loudnormI,
    loudnormTP,
    loudnormLRA,
  };
}

function resolveSlotAudioEntry(videoClip, idx, plan, opts = {}) {
  const ffprobeBin = String(opts.ffprobeBin || process.env.FFPROBE_PATH || 'ffprobe');
  const explicitList = Array.isArray(opts.slotAudios) ? opts.slotAudios : [];
  const explicitMap = opts.slotAudios && typeof opts.slotAudios === 'object' && !Array.isArray(opts.slotAudios)
    ? opts.slotAudios
    : null;
  let slotSpec = null;
  if (explicitMap) {
    slotSpec = explicitMap[videoClip.id] || explicitMap[videoClip.shotId] || explicitMap[String(idx)] || null;
  } else if (explicitList.length > 0) {
    slotSpec = explicitList.find((s) => s && ((s.clipId && s.clipId === videoClip.id) || (s.shotId && videoClip.shotId && s.shotId === videoClip.shotId) || (s.index === idx)))
      || explicitList[idx]
      || null;
  }
  if (!slotSpec && Array.isArray(plan.voiceClips) && plan.voiceClips.length > 0) {
    const vStart = Number(videoClip.startSec) || 0;
    const vEnd = vStart + (Number(videoClip.durationSec) || 0);
    const overlap = plan.voiceClips.find((vc) => {
      const aStart = Number(vc.startSec) || 0;
      const aEnd = aStart + (Number(vc.durationSec) || 0);
      return aStart < vEnd && aEnd > vStart;
    });
    if (overlap) {
      const ref = String(overlap.sourceRef || '').trim();
      const isLocalPath = Boolean(ref && !ref.startsWith('voice:') && !ref.startsWith('shot:') && !ref.startsWith('bgm:'));
      slotSpec = {
        audioPath: isLocalPath ? ref : undefined,
        audioDurationSec: isLocalPath && fs.existsSync(ref) ? undefined : (Number(overlap.durationSec) || undefined),
        hasAudio: Boolean(isLocalPath || Number(overlap.durationSec) > 0),
        slotRole: 'dialogue',
      };
    }
  }
  const rawAudioPath = slotSpec?.audioPath ? String(slotSpec.audioPath).trim() : '';
  const hasExplicitDur = slotSpec && slotSpec.audioDurationSec !== undefined && slotSpec.audioDurationSec !== null && slotSpec.audioDurationSec !== '';
  let audioDurationSec = hasExplicitDur ? Number(slotSpec.audioDurationSec) : undefined;
  let hasAudio = slotSpec ? (slotSpec.hasAudio !== false) : Boolean(opts.includeClipAudio);
  if (rawAudioPath && !hasExplicitDur) {
    const probed = typeof opts.probeFn === 'function'
      ? opts.probeFn(rawAudioPath)
      : probeAudioDurationSync(rawAudioPath, { ffprobeBin });
    hasAudio = Boolean(probed?.hasAudio);
    audioDurationSec = probed?.durationSec ?? null;
  } else if (!rawAudioPath && !hasExplicitDur && opts.includeClipAudio && videoClip.sourceRef && !videoClip.sourceRef.startsWith('shot:') && fs.existsSync(videoClip.sourceRef)) {
    const probed = typeof opts.probeFn === 'function'
      ? opts.probeFn(videoClip.sourceRef)
      : probeAudioDurationSync(videoClip.sourceRef, { ffprobeBin });
    hasAudio = Boolean(probed?.hasAudio);
    audioDurationSec = probed?.durationSec ?? null;
  }
  return {
    audioPath: rawAudioPath || undefined,
    audioDurationSec,
    hasAudio,
    slotRole: slotSpec?.slotRole || 'dialogue',
    maxAtempo: slotSpec?.maxAtempo ?? opts.maxAtempo,
    minAtempo: slotSpec?.minAtempo ?? opts.minAtempo,
    allowSlowdown: slotSpec?.allowSlowdown ?? opts.allowSlowdown,
  };
}

function buildRoughCutFfmpegArgs(plan, rc, { outputPath, srtPath, bgmPath, includeClipAudio, alignAudioSlots = false, slotEntries = [], ffprobeBin }) {
  const aspectRatio = ASPECT_PRESETS[plan.aspectRatio] ? plan.aspectRatio : '9:16';
  const preset = ASPECT_PRESETS[aspectRatio];
  const width = preset.width;
  const height = preset.height;
  const fps = Math.min(120, Math.max(1, Math.round(Number(plan.fps) || 24)));
  const totalDur = round3(Math.max(0.1, Number(plan.totalDurationSec) || 4));

  const clips = plan.videoClips.length
    ? plan.videoClips.map((c, idx) => {
        const slot = slotEntries[idx] || {};
        return {
          path: c.sourceRef && !c.sourceRef.startsWith('shot:') ? c.sourceRef : `clip_${idx + 1}.mp4`,
          sourceInSec: round3(Math.max(0, Number(c.sourceInSec) || 0)),
          sourceOutSec: round3(Math.max((Number(c.sourceInSec) || 0) + 0.1, Number(c.sourceOutSec) || (Number(c.sourceInSec) || 0) + (Number(c.durationSec) || 1))),
          durationSec: round3(Math.max(0.1, Number(c.durationSec) || 1)),
          hasAudio: alignAudioSlots ? Boolean(slot.hasAudio) : Boolean(includeClipAudio),
          audioPath: slot.audioPath,
          audioDurationSec: slot.audioDurationSec,
          slotRole: slot.slotRole || 'dialogue',
          maxAtempo: slot.maxAtempo,
          minAtempo: slot.minAtempo,
          allowSlowdown: slot.allowSlowdown,
        };
      })
    : [{ path: 'placeholder.mp4', sourceInSec: 0, sourceOutSec: totalDur, durationSec: totalDur, hasAudio: false }];

  const hasBgm = Boolean(bgmPath);
  const subtitleMode = plan.hasSubtitles ? plan.subtitleMode : 'none';
  if (!['none', 'soft', 'burn'].includes(subtitleMode)) {
    return { ok: false, status: 400, error: 'INVALID_SUBTITLE_MODE' };
  }

  const args = ['-hide_banner', '-loglevel', 'error'];
  for (const clip of clips) {
    args.push('-i', clip.path);
  }

  let nextIdx = clips.length;
  const slotAudioInputIndices = [];
  if (alignAudioSlots) {
    for (let i = 0; i < clips.length; i += 1) {
      if (clips[i].audioPath) {
        slotAudioInputIndices.push(nextIdx);
        args.push('-i', clips[i].audioPath);
        nextIdx += 1;
      } else {
        slotAudioInputIndices.push(-1);
      }
    }
  } else {
    for (let i = 0; i < clips.length; i += 1) slotAudioInputIndices.push(-1);
  }

  let bgmInputIdx = -1;
  if (hasBgm) {
    if (rc.fitAction === 'loop') {
      args.push('-stream_loop', '-1');
    }
    args.push('-i', bgmPath);
    bgmInputIdx = nextIdx;
    nextIdx += 1;
  }

  let subInputIdx = -1;
  if (subtitleMode === 'soft') {
    args.push('-i', srtPath);
    subInputIdx = nextIdx;
    nextIdx += 1;
  }

  const filterParts = [];
  const concatInputs = [];
  const slotAlignments = [];
  const audioWarnings = [];
  let hasOverLimitAudio = false;
  const anyClipAudio = alignAudioSlots || clips.some((c) => c.hasAudio);

  for (let i = 0; i < clips.length; i += 1) {
    const c = clips[i];
    // Explicit trim + setpts so cut ranges are exact on the FFmpeg filter graph
    filterParts.push(
      `[${i}:v]trim=start=${c.sourceInSec}:end=${c.sourceOutSec},setpts=PTS-STARTPTS,` +
      `scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
      `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,fps=${fps},setsar=1,format=yuv420p[v${i}]`
    );
    if (anyClipAudio) {
      if (alignAudioSlots) {
        const useSeparateAudio = slotAudioInputIndices[i] >= 0;
        const aligned = buildSingleSlotAudioAlignment({
          shotDurationSec: c.durationSec,
          audioDurationSec: c.audioDurationSec,
          audioPath: useSeparateAudio ? c.audioPath : undefined,
          ffprobeBin,
          hasAudio: c.hasAudio,
          inputLabel: useSeparateAudio ? `${slotAudioInputIndices[i]}:a` : `${i}:a`,
          outputLabel: `a${i}`,
          slotRole: c.slotRole || 'dialogue',
          sampleRate: 44100,
          channelLayout: 'stereo',
          maxAtempo: c.maxAtempo,
          minAtempo: c.minAtempo,
          allowSlowdown: c.allowSlowdown,
        });
        slotAlignments.push(aligned);
        if (Array.isArray(aligned.warnings) && aligned.warnings.length > 0) {
          audioWarnings.push(...aligned.warnings.map((w) => ({ ...w, clipIndex: i })));
        }
        if (aligned.overLimit && aligned.preserveFullDialogue) {
          hasOverLimitAudio = true;
        }
        if (aligned.strategy === 'anullsrc') {
          filterParts.push(aligned.filter);
        } else {
          filterParts.push(aligned.filter.replace(/\[a\d+\]$/, ',aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo[a' + i + ']'));
        }
      } else if (c.hasAudio) {
        filterParts.push(
          `[${i}:a]atrim=start=${c.sourceInSec}:end=${c.sourceOutSec},asetpts=PTS-STARTPTS,` +
          `aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo[a${i}]`
        );
      } else {
        filterParts.push(`anullsrc=r=44100:cl=stereo:d=${c.durationSec.toFixed(3)}[a${i}]`);
      }
      concatInputs.push(`[v${i}][a${i}]`);
    } else {
      concatInputs.push(`[v${i}]`);
    }
  }

  const vCatLabel = subtitleMode === 'burn' ? '[vcat]' : '[vout]';
  if (anyClipAudio) {
    const aCatLabel = hasBgm || rc.loudnormEnabled ? '[acat]' : '[aout]';
    filterParts.push(`${concatInputs.join('')}concat=n=${clips.length}:v=1:a=1${vCatLabel}${aCatLabel}`);
  } else {
    filterParts.push(`${concatInputs.join('')}concat=n=${clips.length}:v=1:a=0${vCatLabel}`);
  }

  if (subtitleMode === 'burn') {
    filterParts.push(`[vcat]subtitles=filename=${escapeFilterPath(srtPath)}[vout]`);
  }

  let hasAudio = false;
  if (hasBgm) {
    hasAudio = true;
    const bgmChain = [
      `[${bgmInputIdx}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo`,
      `atrim=start=0:end=${totalDur.toFixed(3)}`,
      `asetpts=PTS-STARTPTS`,
      `volume=${rc.bgmVolume.toFixed(3)}`,
    ];
    if (rc.fadeInSec > 0) {
      bgmChain.push(`afade=t=in:st=0:d=${rc.fadeInSec.toFixed(3)}`);
    }
    if (rc.fadeOutSec > 0) {
      bgmChain.push(`afade=t=out:st=${rc.fadeOutStartSec.toFixed(3)}:d=${rc.fadeOutSec.toFixed(3)}`);
    }

    // Deterministic volume envelope ducking (works reliably even without separate dialogue file)
    if (rc.duckingEnabled && rc.duckingMode === 'envelope' && rc.duckingWindows.length > 0) {
      for (const w of rc.duckingWindows) {
        if (w.endSec > w.startSec) {
          bgmChain.push(`volume=${rc.duckingLinear.toFixed(3)}:enable='between(t,${w.startSec.toFixed(3)},${w.endSec.toFixed(3)})'`);
        }
      }
    }

    if (anyClipAudio && rc.duckingEnabled && rc.duckingMode === 'sidechain') {
      filterParts.push(`${bgmChain.join(',')}[bgm_raw]`);
      filterParts.push(`[acat]asplit=2[voice_mix][voice_sc]`);
      filterParts.push(`[bgm_raw][voice_sc]sidechaincompress=threshold=0.05:ratio=6:attack=20:release=250[bgm_duck]`);
      const mixOut = rc.loudnormEnabled ? '[amix]' : '[aout]';
      filterParts.push(`[voice_mix][bgm_duck]amix=inputs=2:duration=first:dropout_transition=2${mixOut}`);
    } else if (anyClipAudio) {
      filterParts.push(`${bgmChain.join(',')}[bgm]`);
      const mixOut = rc.loudnormEnabled ? '[amix]' : '[aout]';
      filterParts.push(`[acat][bgm]amix=inputs=2:duration=first:dropout_transition=2${mixOut}`);
    } else {
      const outLabel = rc.loudnormEnabled ? '[amix]' : '[aout]';
      filterParts.push(`${bgmChain.join(',')}${outLabel}`);
    }

    if (rc.loudnormEnabled) {
      filterParts.push(`[amix]loudnorm=I=${rc.loudnormI}:TP=${rc.loudnormTP}:LRA=${rc.loudnormLRA}[aout]`);
    }
  } else if (anyClipAudio) {
    hasAudio = true;
    if (rc.loudnormEnabled) {
      filterParts.push(`[acat]loudnorm=I=${rc.loudnormI}:TP=${rc.loudnormTP}:LRA=${rc.loudnormLRA}[aout]`);
    }
  }

  args.push('-filter_complex', filterParts.join(';'));
  args.push('-map', '[vout]');

  if (hasAudio) {
    args.push('-map', '[aout]', '-c:a', 'aac', '-b:a', '128k', '-ac', '2');
  }
  if (subtitleMode === 'soft') {
    args.push('-map', `${subInputIdx}:s`, '-c:s', 'mov_text');
  }

  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p');
  if (!hasOverLimitAudio) {
    args.push('-t', totalDur.toFixed(3));
  }
  args.push('-movflags', '+faststart', '-y', outputPath);

  return {
    ok: true,
    args,
    subtitleMode,
    hasAudio,
    roughCutApplied: true,
    ...(alignAudioSlots ? {
      audioSlotAlign: true,
      hasOverLimitAudio,
      slotAlignments,
      warnings: audioWarnings,
    } : {}),
  };
}

export function buildTimelineFfmpegCommand(timelineInput, opts = {}) {
  const rawSubMode = String(opts.subtitleMode || 'soft').toLowerCase();
  if (!['none', 'soft', 'burn'].includes(rawSubMode)) {
    return {
      ok: false,
      status: 400,
      error: 'INVALID_SUBTITLE_MODE',
      retryHint: 'subtitleMode 仅支持 soft / burn / none。',
    };
  }

  const plan = buildTimelineExportPlan(timelineInput, opts);
  const projectDir = opts.projectDir || path.resolve(opts.dataDir || '.', 'timeline', 'exports', sanitizeId(plan.projectId));
  const outputPath = opts.outputPath || path.join(projectDir, `${sanitizeId(plan.projectId)}_timeline.mp4`);
  const srtPath = opts.srtPath || path.join(projectDir, `${sanitizeId(plan.projectId)}_timeline.srt`);

  const firstBgm = plan.bgmClips[0];
  const resolvedPreset = opts.bgmPreset
    ? getBgmPresetById(opts.bgmPreset)
    : (firstBgm ? (getBgmPresetById(firstBgm.roughCutBgm?.bgmPreset) || resolveBgmPresetFromRef(firstBgm.sourceRef)) : null);
  const bgmPath = opts.bgmPath
    ? String(opts.bgmPath).trim()
    : (firstBgm && firstBgm.sourceRef && !firstBgm.sourceRef.startsWith('bgm:')
        ? firstBgm.sourceRef
        : (resolvedPreset ? path.join(projectDir, `bgm_preset_${resolvedPreset.id}.wav`) : undefined));

  const alignAudioSlots = Boolean(
    opts.alignAudioSlots === true
    || opts.audioSlotAlign === true
    || (Array.isArray(opts.slotAudios) && opts.slotAudios.length > 0)
    || (opts.slotAudios && typeof opts.slotAudios === 'object' && Object.keys(opts.slotAudios).length > 0)
  );
  const slotEntries = alignAudioSlots
    ? plan.videoClips.map((c, idx) => resolveSlotAudioEntry(c, idx, plan, opts))
    : [];

  const rc = resolveRoughCutExportConfig(timelineInput, plan, opts);
  if (rc.ok === false) return rc;

  if (rc.enabled) {
    const builtRc = buildRoughCutFfmpegArgs(plan, rc, {
      outputPath,
      srtPath,
      bgmPath,
      includeClipAudio: Boolean(opts.includeClipAudio),
      alignAudioSlots,
      slotEntries,
      ffprobeBin: opts.ffprobeBin,
    });
    if (!builtRc.ok) return builtRc;
    return {
      ok: true,
      status: 200,
      plan,
      roughCutConfig: rc,
      outputPath,
      srtPath: plan.hasSubtitles ? srtPath : null,
      subtitleMode: builtRc.subtitleMode,
      args: builtRc.args,
      command: `ffmpeg ${builtRc.args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`,
      flowMaxSegmentSec: FLOW_CLIP_SEC,
      reusedExtractApprovedHelper: typeof extractApprovedActiveTakeClips === 'function',
      ...(alignAudioSlots ? {
        audioSlotAlign: true,
        hasOverLimitAudio: Boolean(builtRc.hasOverLimitAudio),
        slotAlignments: builtRc.slotAlignments || [],
        warnings: builtRc.warnings || [],
      } : {}),
    };
  }

  const clipsForStitch = plan.videoClips.length
    ? plan.videoClips.map((c, idx) => {
        const slot = slotEntries[idx] || {};
        return {
          path: c.sourceRef && !c.sourceRef.startsWith('shot:') ? c.sourceRef : `clip_${idx + 1}.mp4`,
          startSec: c.sourceInSec,
          durationSec: c.durationSec,
          hasAudio: alignAudioSlots ? Boolean(slot.hasAudio) : Boolean(opts.includeClipAudio),
          ...(alignAudioSlots ? {
            alignAudio: true,
            audioPath: slot.audioPath,
            audioDurationSec: slot.audioDurationSec,
            audioSlotRole: slot.slotRole,
            maxAtempo: slot.maxAtempo,
            minAtempo: slot.minAtempo,
            allowSlowdown: slot.allowSlowdown,
          } : {}),
        };
      })
    : [{ path: 'placeholder.mp4', startSec: 0, durationSec: Math.max(1, plan.totalDurationSec || 4), hasAudio: false }];

  const stitch = buildEpisodeStitchArgs({
    clips: clipsForStitch,
    outputPath,
    aspectRatio: plan.aspectRatio,
    fps: plan.fps,
    subtitlePath: plan.hasSubtitles ? srtPath : '',
    subtitleMode: plan.subtitleMode,
    bgmPath,
    bgmVolume: 0.35,
    durationSec: (alignAudioSlots || plan.totalDurationSec <= 0) ? undefined : plan.totalDurationSec,
    trimMode: 'none',
    alignToSpec: false,
    audioSlotAlign: alignAudioSlots,
    ffprobeBin: opts.ffprobeBin,
    maxAtempo: opts.maxAtempo,
    minAtempo: opts.minAtempo,
    allowSlowdown: opts.allowSlowdown,
  });

  if (!stitch.ok) {
    return {
      ok: false,
      status: stitch.status || 400,
      error: stitch.error,
      retryHint: '请检查视频片段路径、字幕模式（soft/burn/none）与时长设置后重试。',
    };
  }

  return {
    ok: true,
    status: 200,
    plan,
    outputPath,
    srtPath: plan.hasSubtitles ? srtPath : null,
    subtitleMode: stitch.subtitleMode,
    args: stitch.args,
    command: `ffmpeg ${stitch.args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`,
    flowMaxSegmentSec: FLOW_CLIP_SEC,
    reusedExtractApprovedHelper: typeof extractApprovedActiveTakeClips === 'function',
    ...(alignAudioSlots ? {
      audioSlotAlign: true,
      hasOverLimitAudio: Boolean(stitch.hasOverLimitAudio),
      slotAlignments: stitch.slotAlignments || [],
      warnings: stitch.warnings || [],
    } : {}),
  };
}

export function startTimelineExportJob(dataDir, projectId = 'default', opts = {}) {
  const safeId = sanitizeId(projectId);
  const loaded = opts.timeline
    ? { ok: true, projectId: safeId, timeline: preserveTimelineExtras(opts.timeline, normalizeTimeline({ ...opts.timeline, projectId: safeId })) }
    : loadTimelineEditorState(dataDir, safeId);

  if (!loaded.ok) return loaded;

  const built = buildTimelineFfmpegCommand(loaded.timeline, {
    ...opts,
    dataDir,
    subtitleMode: opts.subtitleMode || 'soft',
  });
  if (!built.ok) return built;

  const jobId = `tlexp_${crypto.randomBytes(6).toString('hex')}`;
  const now = new Date().toISOString();

  if (built.srtPath && built.plan.srtContent) {
    fs.mkdirSync(path.dirname(built.srtPath), { recursive: true });
    fs.writeFileSync(built.srtPath, built.plan.srtContent, 'utf-8');
  }

  const job = {
    jobId,
    projectId: safeId,
    status: 'completed',
    progress: 100,
    subtitleMode: built.subtitleMode,
    flowMaxSegmentSec: FLOW_CLIP_SEC,
    outputPath: built.outputPath,
    srtPath: built.srtPath,
    srtPreview: built.plan.srtContent.slice(0, 4000),
    command: built.command,
    args: built.args,
    roughCutConfig: built.roughCutConfig || null,
    dryRun: opts.execute !== true,
    error: null,
    retryHint: null,
    createdAt: now,
    updatedAt: now,
  };

  if (opts.execute === true) {
    const missingInputs = built.plan.videoClips.filter((c) => {
      const p = c.sourceRef;
      return !p || p.startsWith('shot:') || !fs.existsSync(p);
    });
    if (missingInputs.length || !built.plan.videoClips.length) {
      job.status = 'failed';
      job.progress = 0;
      job.error = missingInputs.length
        ? `MISSING_VIDEO_INPUT: ${missingInputs.map((m) => m.label).join(', ')}`
        : 'NO_VIDEO_CLIPS_TO_EXPORT';
      job.retryHint = '请先将已生成的本地视频文件绑定到视频轨片段，或使用命令预览模式导出 FFmpeg 脚本与 .srt 字幕文件。';
      persistExportJob(dataDir, job);
      return { ok: true, status: 202, job };
    }

    // Strict check for missing explicit BGM file OR synthesize built-in preset WAV via FFmpeg lavfi
    const firstBgm = built.plan.bgmClips[0];
    const ffmpegBin = String(opts.ffmpegBin || process.env.FFMPEG_PATH || 'ffmpeg');
    const explicitBgmPath = opts.bgmPath ? String(opts.bgmPath).trim() : '';
    const bgmSourceRef = firstBgm ? String(firstBgm.sourceRef || '').trim() : '';
    const presetObj = opts.bgmPreset
      ? getBgmPresetById(opts.bgmPreset)
      : (firstBgm ? (getBgmPresetById(firstBgm.roughCutBgm?.bgmPreset) || resolveBgmPresetFromRef(bgmSourceRef)) : null);

    let bgmCheckPath = explicitBgmPath || (!bgmSourceRef.startsWith('bgm:') ? bgmSourceRef : '');
    let needSynthPreset = false;

    if (explicitBgmPath) {
      if (!fs.existsSync(explicitBgmPath)) {
        job.status = 'failed';
        job.progress = 0;
        job.error = `MISSING_BGM_INPUT: ${explicitBgmPath}`;
        job.retryHint = 'BGM 文件不存在或路径无效，请修复后重试导出（禁止静默忽略错误）。';
        persistExportJob(dataDir, job);
        return { ok: true, status: 202, job };
      }
    } else if (bgmSourceRef && bgmSourceRef.startsWith('bgm:')) {
      if (presetObj) {
        bgmCheckPath = path.join(path.dirname(built.outputPath), `bgm_preset_${presetObj.id}.wav`);
        needSynthPreset = !fs.existsSync(bgmCheckPath);
      } else {
        job.status = 'failed';
        job.progress = 0;
        job.error = `MISSING_BGM_INPUT: ${bgmSourceRef}`;
        job.retryHint = '检测到未绑定有效文件或未知预设的 BGM 轨，请改选内置 BGM 预设或提供有效音频文件路径（禁止静默丢弃 BGM）。';
        persistExportJob(dataDir, job);
        return { ok: true, status: 202, job };
      }
    } else if (bgmCheckPath && !fs.existsSync(bgmCheckPath)) {
      job.status = 'failed';
      job.progress = 0;
      job.error = `MISSING_BGM_INPUT: ${bgmCheckPath}`;
      job.retryHint = 'BGM 文件不存在或路径无效，请修复后重试导出（禁止静默忽略错误）。';
      persistExportJob(dataDir, job);
      return { ok: true, status: 202, job };
    }

    job.status = 'running';
    job.progress = 15;
    persistExportJob(dataDir, job);

    const launchMux = () => {
      fs.mkdirSync(path.dirname(built.outputPath), { recursive: true });
      const proc = spawn(ffmpegBin, built.args, { stdio: ['ignore', 'ignore', 'pipe'] });
      let stderrBuf = '';
      proc.stderr.on('data', (chunk) => {
        stderrBuf += String(chunk);
        job.progress = Math.min(90, job.progress + 10);
        job.updatedAt = new Date().toISOString();
      });
      proc.on('error', (err) => {
        job.status = 'failed';
        job.error = `FFMPEG_SPAWN_ERROR: ${err.message}`;
        job.retryHint = '请确认本机已安装 ffmpeg 并位于 PATH 中，或运行 node server/doctor.mjs 检查环境。';
        job.updatedAt = new Date().toISOString();
        persistExportJob(dataDir, job);
      });
      proc.on('close', (code) => {
        if (code === 0) {
          job.status = 'completed';
          job.progress = 100;
        } else {
          job.status = 'failed';
          job.error = `FFMPEG_EXIT_${code}: ${stderrBuf.trim().slice(-400) || '导出失败'}`;
          job.retryHint = '请检查输入片段编码与时长是否一致，修复后可重新点击导出。';
        }
        job.updatedAt = new Date().toISOString();
        persistExportJob(dataDir, job);
      });
    };

    if (needSynthPreset && presetObj) {
      synthesizeBgmPresetWav({
        presetId: presetObj.id,
        durationSec: Math.max(4, Number(built.plan.totalDurationSec) || presetObj.durationSec || 12),
        outputPath: bgmCheckPath,
        ffmpegBin,
      }).then((syn) => {
        if (!syn.ok) {
          job.status = 'failed';
          job.progress = 0;
          job.error = syn.error;
          job.retryHint = syn.retryHint || '内置 BGM 预设合成失败。';
          job.updatedAt = new Date().toISOString();
          persistExportJob(dataDir, job);
          return;
        }
        launchMux();
      });
    } else {
      launchMux();
    }
    return { ok: true, status: 202, job };
  }

  persistExportJob(dataDir, job);
  return { ok: true, status: 200, job };
}

export function getTimelineExportJob(jobId, dataDir = null) {
  const id = String(jobId || '');
  if (!id) {
    return { ok: false, status: 404, error: 'EXPORT_JOB_NOT_FOUND' };
  }
  if (dataDir) {
    const diskMap = readExportJobsFile(dataDir);
    const diskJob = diskMap[id];
    if (!diskJob) {
      return { ok: false, status: 404, error: 'EXPORT_JOB_NOT_FOUND' };
    }
    const memJob = exportJobs.get(id);
    if (memJob && memJob.status === 'running' && diskJob.status === 'running') {
      return { ok: true, status: 200, job: memJob };
    }
    exportJobs.set(id, diskJob);
    return { ok: true, status: 200, job: diskJob };
  }
  const job = exportJobs.get(id);
  if (!job) {
    return { ok: false, status: 404, error: 'EXPORT_JOB_NOT_FOUND' };
  }
  return { ok: true, status: 200, job };
}

export function listTimelineExportJobs(projectId = null, dataDir = null) {
  const all = dataDir
    ? Object.values(readExportJobsFile(dataDir))
    : [...exportJobs.values()];
  const filtered = projectId ? all.filter((j) => j.projectId === sanitizeId(projectId)) : all;
  return { ok: true, status: 200, jobs: filtered };
}

export { initTimelineFromEpisodeSpec };
