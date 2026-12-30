/**
 * Server-side Smart Rough Cut Service (deterministic half).
 *
 * Provides:
 *  - detectSilenceForMedia: real FFmpeg `silencedetect` on audio/video file,
 *    or pure RMS frame / interval fallback when no media file is provided.
 *  - planRoughCutForProject: builds a deterministic rough-cut plan from request
 *    shots or the project's saved episode-spec.json / timeline state.
 *  - applyRoughCutForProject: applies the plan onto Q1 timeline state atomically
 *    while preserving an immutable undo snapshot.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  BGM_PRESETS,
  getBgmPresetById,
  normalizeRoughCutParams,
  parseFfmpegSilenceDetect,
  computeRoughCutRanges,
  planSmartRoughCut,
  applyRoughCutToTimeline,
  restoreTimelineSnapshot,
} from '../src/core/smartRoughCut.js';
import {
  loadTimelineEditorState,
  saveTimelineEditorState,
} from './timelineExport.mjs';
import {
  resolveSafeProjectInput,
  resolveTrustedMediaBinary,
  hasUntrustedExplicitBinary,
} from './episodeRenderer.mjs';
import { assertSafeSegment, readJsonStrictSync, writeJsonAtomicSync } from './securityR2.mjs';

const execFileAsync = promisify(execFile);

function sanitizeId(id, fallback = 'default') {
  const cleaned = String(id || fallback).trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  return cleaned || fallback;
}

function tryReadEpisodeSpec(dataDir, projectId) {
  const safeId = sanitizeId(projectId);
  const candidates = [
    path.resolve(dataDir, 'projects', safeId, 'episode-spec.json'),
    path.resolve(dataDir, 'episode-spec', `${safeId}.json`),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return readJsonStrictSync(p);
    }
  }
  return null;
}

function validateSilenceParams(body = {}) {
  const rawThreshold = body.silenceThresholdDb;
  if (rawThreshold !== undefined && rawThreshold !== null && rawThreshold !== '') {
    const n = Number(rawThreshold);
    if (!Number.isFinite(n) || n > -1 || n < -90) {
      return {
        ok: false,
        status: 400,
        error: 'INVALID_SILENCE_THRESHOLD_DB',
        retryHint: 'silenceThresholdDb 必须为 -90 到 -1 之间的 dB 数值（如 -32）。',
      };
    }
  }
  const rawMinSil = body.minSilenceSec;
  if (rawMinSil !== undefined && rawMinSil !== null && rawMinSil !== '') {
    const n = Number(rawMinSil);
    if (!Number.isFinite(n) || n <= 0 || n > 30) {
      return {
        ok: false,
        status: 400,
        error: 'INVALID_MIN_SILENCE_SEC',
        retryHint: 'minSilenceSec 必须为大于 0 且不超过 30 的秒数（如 0.45）。',
      };
    }
  }
  return { ok: true };
}

function isInsideRootDir(candidate, root) {
  const normRoot = path.resolve(root);
  const normCand = path.resolve(candidate);
  const rel = path.relative(normRoot, normCand);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

function checkRoughCutSymlinkEscape(candidate, root) {
  const normRoot = path.resolve(root);
  const realRoot = fs.existsSync(normRoot) ? fs.realpathSync(normRoot) : normRoot;
  const normCand = path.resolve(candidate);
  const rel = path.relative(normRoot, normCand);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, status: 403, error: 'PATH_TRAVERSAL_BLOCKED' };
  }
  const segments = rel ? rel.split(path.sep).filter(Boolean) : [];
  let cur = normRoot;
  for (const seg of segments) {
    cur = path.join(cur, seg);
    let lst;
    try {
      lst = fs.lstatSync(cur);
    } catch {
      break;
    }
    if (lst.isSymbolicLink()) {
      let target = cur;
      const seen = new Set();
      let escaped = false;
      for (let depth = 0; depth < 16; depth += 1) {
        if (seen.has(target)) { escaped = true; break; }
        seen.add(target);
        let tStat;
        try { tStat = fs.lstatSync(target); } catch { break; }
        if (!tStat.isSymbolicLink()) {
          try { target = fs.realpathSync(target); } catch { /* leave as resolved */ }
          break;
        }
        let link;
        try { link = fs.readlinkSync(target); } catch { escaped = true; break; }
        target = path.isAbsolute(link) ? path.resolve(link) : path.resolve(path.dirname(target), link);
      }
      if (escaped || (target !== realRoot && !isInsideRootDir(target, realRoot))) {
        return { ok: false, status: 403, error: 'PATH_TRAVERSAL_BLOCKED' };
      }
      cur = target;
    }
  }
  return { ok: true };
}

/**
 * Detect silence intervals via real FFmpeg silencedetect (when `filePath` is provided)
 * or deterministically from `rmsFrames` / `silenceIntervals`.
 *
 * When `opts.dataDir` or `opts.strictSandbox` is supplied (HTTP routes MUST pass these),
 * `filePath` is strictly sandboxed inside `<dataDir>/projects/<projectId>/` with symlink checks.
 */
export async function detectSilenceForMedia(body = {}, opts = {}) {
  const paramCheck = validateSilenceParams(body);
  if (!paramCheck.ok) return paramCheck;

  const params = normalizeRoughCutParams(body);
  const filePath = typeof body.filePath === 'string' ? body.filePath.trim() : '';

  if (filePath) {
    if (filePath.includes('\0') || /[\r\n]/.test(filePath)) {
      return {
        ok: false,
        status: 403,
        error: 'PATH_TRAVERSAL_BLOCKED',
        retryHint: '输入路径包含非法字符，已被沙箱拦截。',
      };
    }

    const requestedFfmpeg = opts.ffmpegBin !== undefined ? opts.ffmpegBin : body.ffmpegBin;
    if (hasUntrustedExplicitBinary(requestedFfmpeg, 'ffmpeg')) {
      return {
        ok: false,
        status: 503,
        error: 'FFMPEG_NOT_AVAILABLE',
        retryHint: '显式传入的 ffmpegBin 不受信任，已按 fail-closed 拒绝。',
      };
    }

    const strictSandbox = opts.strictSandbox === true || (!opts.dataDir && body.strictSandbox === true);
    const dataDir = opts.dataDir || null;
    let resolved = path.resolve(filePath);

    if (strictSandbox || dataDir) {
      if (!dataDir) {
        return {
          ok: false,
          status: 403,
          error: 'PATH_TRAVERSAL_BLOCKED',
          retryHint: '缺少沙箱数据目录配置，拒绝读取外部文件。',
        };
      }
      const rawProjectId = opts.projectId !== undefined ? opts.projectId : (body.projectId || 'default');
      const pCheck = assertSafeSegment(String(rawProjectId));
      if (!pCheck.ok) {
        return { ok: false, status: 400, error: pCheck.error };
      }
      if (/^[a-zA-Z]:/.test(filePath)) {
        return {
          ok: false,
          status: 403,
          error: 'PATH_TRAVERSAL_BLOCKED',
          retryHint: '路径越界被拒绝。',
        };
      }
      const projectRoot = path.resolve(dataDir, 'projects', pCheck.value);
      const candidate = path.isAbsolute(filePath)
        ? path.resolve(filePath)
        : path.resolve(projectRoot, filePath);

      if (!isInsideRootDir(candidate, projectRoot)) {
        return {
          ok: false,
          status: 403,
          error: 'PATH_TRAVERSAL_BLOCKED',
          retryHint: 'filePath 越界或跨项目访问已被沙箱拦截，仅允许项目目录内文件。',
        };
      }

      const symCheck = checkRoughCutSymlinkEscape(candidate, projectRoot);
      if (!symCheck.ok) {
        return {
          ok: false,
          status: 403,
          error: 'PATH_TRAVERSAL_BLOCKED',
          retryHint: '检测到符号链接越界，已被沙箱拦截。',
        };
      }

      if (!fs.existsSync(projectRoot)) {
        return {
          ok: false,
          status: 404,
          error: `MEDIA_FILE_NOT_FOUND: ${filePath}`,
          retryHint: '请检查项目目录与音视频文件路径是否存在且可读。',
        };
      }

      const checked = resolveSafeProjectInput(dataDir, pCheck.value, filePath);
      if (!checked.ok) {
        if (checked.error === 'PATH_TRAVERSAL_BLOCKED') {
          return {
            ok: false,
            status: 403,
            error: 'PATH_TRAVERSAL_BLOCKED',
            retryHint: 'filePath 越界、穿越或符号链接逃逸已被拦截。',
          };
        }
        if (checked.error === 'INPUT_FILE_NOT_FOUND' || checked.error === 'PROJECT_DIR_NOT_FOUND') {
          return {
            ok: false,
            status: 404,
            error: `MEDIA_FILE_NOT_FOUND: ${filePath}`,
            retryHint: '请检查音视频文件路径是否存在且可读，或改用 rmsFrames / silenceIntervals 纯函数检测路径。',
          };
        }
        return {
          ok: false,
          status: checked.status || 400,
          error: `MEDIA_FILE_INVALID_OR_EMPTY: ${filePath}`,
          retryHint: '输入文件为空或不是常规文件。',
        };
      }
      resolved = checked.path;
    } else {
      if (!fs.existsSync(resolved)) {
        return {
          ok: false,
          status: 404,
          error: `MEDIA_FILE_NOT_FOUND: ${filePath}`,
          retryHint: '请检查音视频文件路径是否存在且可读，或改用 rmsFrames / silenceIntervals 纯函数检测路径。',
        };
      }
      let stat;
      try {
        stat = fs.statSync(resolved);
      } catch (err) {
        return {
          ok: false,
          status: 400,
          error: `MEDIA_FILE_STAT_FAILED: ${err.message}`,
        };
      }
      if (!stat.isFile() || stat.size === 0) {
        return {
          ok: false,
          status: 400,
          error: `MEDIA_FILE_INVALID_OR_EMPTY: ${filePath}`,
          retryHint: '输入文件为空或不是常规文件。',
        };
      }
    }

    const ffmpegBin = resolveTrustedMediaBinary(requestedFfmpeg, 'ffmpeg');
    const filter = `silencedetect=noise=${params.silenceThresholdDb}dB:d=${params.minSilenceSec}`;
    const args = ['-hide_banner', '-nostats', '-i', resolved, '-af', filter, '-f', 'null', '-'];

    let stderr = '';
    try {
      const result = await execFileAsync(ffmpegBin, args, {
        timeout: Number(body.timeoutMs) || 30000,
        maxBuffer: 10 * 1024 * 1024,
        windowsHide: true,
      });
      stderr = String(result.stderr || '');
    } catch (err) {
      const code = err?.code !== undefined ? String(err.code) : 'UNKNOWN';
      const detail = String(err?.stderr || err?.message || '').trim().slice(-500);
      return {
        ok: false,
        status: 500,
        error: `FFMPEG_SILENCEDETECT_FAILED_${code}: ${detail || '静音检测执行失败'}`,
        command: `${ffmpegBin} ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`,
        retryHint: '请确认输入文件包含有效音轨且本机 FFmpeg 可用（运行 node server/doctor.mjs 检查）。',
      };
    }

    // Parse duration hint from FFmpeg stderr (`Duration: HH:MM:SS.xx`) if caller didn't pass one
    let durationSec = Number(body.durationSec);
    if (!Number.isFinite(durationSec) || durationSec <= 0) {
      const dm = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
      if (dm) {
        durationSec = Number(dm[1]) * 3600 + Number(dm[2]) * 60 + Number(dm[3]);
      }
    }

    const silenceIntervals = parseFfmpegSilenceDetect(stderr, durationSec);
    const analysis = computeRoughCutRanges({
      ...params,
      durationSec: Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0,
      silenceIntervals,
    });

    return {
      ...analysis,
      detectionMode: 'ffmpeg_silencedetect',
      filePath: resolved,
      command: `${ffmpegBin} ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`,
    };
  }

  // Pure deterministic fallback path (RMS energy frames or explicit intervals)
  if (
    (Array.isArray(body.rmsFrames) && body.rmsFrames.length > 0) ||
    (Array.isArray(body.silenceIntervals) && body.silenceIntervals.length > 0)
  ) {
    const analysis = computeRoughCutRanges({
      ...params,
      durationSec: body.durationSec,
      rmsFrames: body.rmsFrames,
      frameDurationSec: body.frameDurationSec,
      silenceIntervals: body.silenceIntervals,
    });
    return {
      ...analysis,
      detectionMode: Array.isArray(body.rmsFrames) && body.rmsFrames.length > 0 ? 'rms_frames' : 'provided_intervals',
    };
  }

  return {
    ok: false,
    status: 400,
    error: 'MISSING_SILENCE_DETECT_INPUT',
    retryHint: '请提供有效的 filePath（走 FFmpeg silencedetect）或 rmsFrames / silenceIntervals 数组。',
  };
}

/**
 * Build a deterministic rough-cut plan for a project.
 */
export function planRoughCutForProject(dataDir, projectId = 'default', body = {}) {
  const safeId = sanitizeId(projectId);
  let shots = Array.isArray(body.shots) ? body.shots : [];
  let spec = null;

  if (!shots.length) {
    try {
      spec = tryReadEpisodeSpec(dataDir, safeId);
      if (spec && Array.isArray(spec.shots)) {
        shots = spec.shots;
      }
    } catch (err) {
      return {
        ok: false,
        status: 500,
        error: 'CORRUPT_EPISODE_SPEC_JSON',
        code: err?.code || 'CORRUPT_JSON',
        backupPath: err?.backupPath || null,
        detail: err?.message,
      };
    }
  }
  if (!shots.length) {
    const loaded = loadTimelineEditorState(dataDir, safeId);
    if (loaded.ok && loaded.timeline?.clips?.length) {
      const videoClips = loaded.timeline.clips
        .filter((c) => c.trackId === 'track_video_1')
        .sort((a, b) => a.startSec - b.startSec);
      const subClips = loaded.timeline.clips.filter((c) => c.trackId === 'track_sub_1');
      shots = videoClips.map((v, idx) => {
        const matchSub = subClips.find((s) => s.shotId && s.shotId === v.shotId) || subClips[idx];
        return {
          id: v.shotId || v.id,
          title: v.label,
          durationSec: v.durationSec,
          sourceMaxDurationSec: v.sourceMaxDurationSec || v.durationSec,
          videoPath: v.sourceRef && !v.sourceRef.startsWith('shot:') ? v.sourceRef : undefined,
          dialogue: matchSub?.text || matchSub?.label || '',
          speaker: matchSub?.speaker || '',
        };
      });
    }
  }

  const plan = planSmartRoughCut({
    shots,
    params: body.params || body,
    bgmPath: body.bgmPath ?? spec?.bgmPath,
    bgmPreset: body.bgmPreset ?? body.params?.bgmPreset ?? spec?.bgmPreset,
    bgmLabel: body.bgmLabel ?? spec?.bgmLabel,
    bgmDurationSec: body.bgmDurationSec ?? spec?.bgmDurationSec,
    includeBgm: body.includeBgm,
    silenceIntervals: body.silenceIntervals,
    rmsFrames: body.rmsFrames,
    frameDurationSec: body.frameDurationSec,
    durationSec: body.durationSec,
  });

  if (!plan.ok) {
    return {
      ok: false,
      status: plan.status || 400,
      error: plan.error,
      retryHint: plan.retryHint,
    };
  }

  return {
    ...plan,
    status: 200,
    projectId: safeId,
  };
}

/**
 * Apply a rough-cut plan (or undo restore) onto persisted Q1 timeline state atomically.
 */
export function applyRoughCutForProject(dataDir, projectId = 'default', body = {}) {
  const safeId = sanitizeId(projectId);
  const current = loadTimelineEditorState(dataDir, safeId);
  if (!current.ok) return current;

  const baseTimeline = body.timeline || current.timeline;

  if (body.action === 'undo' || body.action === 'restore') {
    const restored = restoreTimelineSnapshot(baseTimeline, body.undoSnapshot || null);
    if (!restored.ok) {
      return {
        ok: false,
        status: 400,
        error: restored.error,
        retryHint: '当前时间线没有可撤销的粗剪快照。',
      };
    }
    const saved = saveTimelineEditorState(dataDir, safeId, restored.timeline);
    return {
      ...saved,
      action: 'undo',
      restoredFrom: restored.restoredFrom,
    };
  }

  const plan = body.plan && body.plan.ok
    ? body.plan
    : planRoughCutForProject(dataDir, safeId, body);

  if (!plan.ok) return plan;

  const applied = applyRoughCutToTimeline(baseTimeline, plan);
  if (!applied.ok) {
    return { ok: false, status: 400, error: applied.error };
  }

  // Persist timeline (including roughCutMeta & undoSnapshot) atomically
  const saved = saveTimelineEditorState(dataDir, safeId, applied.timeline);
  // Also preserve roughCutMeta/undoSnapshot directly on disk since normalizeTimeline strips extra props
  try {
    const fullState = {
      ...saved.timeline,
      roughCutMeta: applied.timeline.roughCutMeta,
      undoSnapshot: applied.timeline.undoSnapshot,
    };
    writeJsonAtomicSync(saved.path, fullState);
    saved.timeline = fullState;
  } catch (err) {
    return {
      ok: false,
      status: 500,
      error: `TIMELINE_SNAPSHOT_WRITE_FAILED: ${err.message}`,
    };
  }

  return {
    ...saved,
    action: 'apply',
    planSummary: plan.afterSummary,
    srtContent: applied.srtContent,
    hasUndoSnapshot: Boolean(applied.undoSnapshot),
  };
}

export function listBgmPresets() {
  return BGM_PRESETS.map((pr) => ({ ...pr }));
}

/**
 * Synthesize a real lightweight stereo .wav BGM preset using FFmpeg lavfi.
 */
export async function synthesizeBgmPresetWav({
  presetId = 'light_suspense',
  durationSec = 12,
  outputPath,
  ffmpegBin = process.env.FFMPEG_PATH || 'ffmpeg',
  sampleRate = 44100,
} = {}) {
  const preset = getBgmPresetById(presetId);
  if (!preset) {
    return {
      ok: false,
      status: 400,
      error: `UNKNOWN_BGM_PRESET: ${presetId}`,
      retryHint: `可选预设: ${BGM_PRESETS.map((b) => b.id).join(', ')}`,
    };
  }
  const dur = Math.max(0.5, Math.min(180, Number(durationSec) || preset.durationSec || 12));
  if (!outputPath) {
    return { ok: false, status: 400, error: 'MISSING_BGM_OUTPUT_PATH' };
  }
  const absOut = path.resolve(outputPath);
  fs.mkdirSync(path.dirname(absOut), { recursive: true });

  const f1 = preset.freqBase.toFixed(2);
  const f2 = preset.freqHarmonic.toFixed(2);
  const f3 = preset.freqPulse.toFixed(2);
  const pHz = preset.pulseHz.toFixed(2);
  const expr = `0.34*sin(2*PI*${f1}*t)*(0.65+0.35*sin(2*PI*${pHz}*t))+0.24*sin(2*PI*${f2}*t)+0.16*sin(2*PI*${f3}*t)*(0.5+0.5*sin(2*PI*${pHz}*0.5*t))`;
  const lavfi = `aevalsrc=${expr}:s=${sampleRate}:d=${dur.toFixed(3)}`;
  const args = [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', lavfi,
    '-af', `lowpass=f=${preset.lowpassHz},aformat=sample_fmts=s16:sample_rates=${sampleRate}:channel_layouts=stereo`,
    '-y', absOut,
  ];
  if (hasUntrustedExplicitBinary(ffmpegBin, 'ffmpeg')) {
    return {
      ok: false,
      status: 400,
      error: 'UNTRUSTED_FFMPEG_BINARY',
      retryHint: '显式传入的 ffmpegBin 不受信任，已按 fail-closed 拒绝。',
    };
  }
  const trustedFfmpeg = resolveTrustedMediaBinary(ffmpegBin, 'ffmpeg');
  try {
    await execFileAsync(trustedFfmpeg, args, {
      timeout: 30000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
  } catch (err) {
    return {
      ok: false,
      status: 500,
      error: `BGM_SYNTH_FAILED: ${String(err?.stderr || err?.message || '').trim().slice(-300)}`,
      retryHint: '请确认本机 FFmpeg 可用并支持 lavfi aevalsrc。',
    };
  }
  if (!fs.existsSync(absOut) || fs.statSync(absOut).size === 0) {
    return { ok: false, status: 500, error: `BGM_SYNTH_EMPTY_OUTPUT: ${absOut}` };
  }
  return {
    ok: true,
    status: 200,
    presetId: preset.id,
    label: preset.label,
    path: absOut,
    durationSec: dur,
    sizeBytes: fs.statSync(absOut).size,
  };
}
