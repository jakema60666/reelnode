/**
 * Server-side multi-track timeline atomic persistence & FFmpeg export planner (Q1).
 *
 * Reuses `buildEpisodeStitchArgs` and `extractApprovedActiveTakeClips` from
 * `server/episodeRenderer.mjs` without altering existing render behavior.
 * Persists editor timeline state atomically to `<dataDir>/timeline/<projectId>.json`.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  buildEpisodeStitchArgs,
  extractApprovedActiveTakeClips,
} from './episodeRenderer.mjs';
import {
  createEmptyTimeline,
  normalizeTimeline,
  buildTimelineExportPlan,
  importSubtitlesIntoTimeline,
  initTimelineFromEpisodeSpec,
} from '../src/core/timelineEditor.js';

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

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filePath);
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
    return {
      ok: true,
      status: 200,
      exists: true,
      projectId: loc.projectId,
      path: loc.filePath,
      timeline: normalizeTimeline({ ...parsed, projectId: loc.projectId }),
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
  const timeline = normalizeTimeline({
    ...timelineInput,
    projectId: loc.projectId,
    updatedAt: new Date().toISOString(),
  });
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

export function buildTimelineFfmpegCommand(timelineInput, opts = {}) {
  const plan = buildTimelineExportPlan(timelineInput, opts);
  const projectDir = opts.projectDir || path.resolve(opts.dataDir || '.', 'timeline', 'exports', sanitizeId(plan.projectId));
  const outputPath = opts.outputPath || path.join(projectDir, `${sanitizeId(plan.projectId)}_timeline.mp4`);
  const srtPath = opts.srtPath || path.join(projectDir, `${sanitizeId(plan.projectId)}_timeline.srt`);

  const clipsForStitch = plan.videoClips.length
    ? plan.videoClips.map((c, idx) => ({
        path: c.sourceRef && !c.sourceRef.startsWith('shot:') ? c.sourceRef : `clip_${idx + 1}.mp4`,
        startSec: c.sourceInSec,
        durationSec: c.durationSec,
        hasAudio: Boolean(opts.includeClipAudio),
      }))
    : [{ path: 'placeholder.mp4', startSec: 0, durationSec: Math.max(1, plan.totalDurationSec || 4), hasAudio: false }];

  const firstBgm = plan.bgmClips[0];
  const bgmPath = firstBgm && firstBgm.sourceRef && !firstBgm.sourceRef.startsWith('bgm:')
    ? firstBgm.sourceRef
    : undefined;

  const stitch = buildEpisodeStitchArgs({
    clips: clipsForStitch,
    outputPath,
    aspectRatio: plan.aspectRatio,
    fps: plan.fps,
    subtitlePath: plan.hasSubtitles ? srtPath : '',
    subtitleMode: plan.subtitleMode,
    bgmPath,
    bgmVolume: 0.35,
    durationSec: plan.totalDurationSec > 0 ? plan.totalDurationSec : undefined,
    trimMode: 'none',
    alignToSpec: false,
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
    reusedExtractApprovedHelper: typeof extractApprovedActiveTakeClips === 'function',
  };
}

export function startTimelineExportJob(dataDir, projectId = 'default', opts = {}) {
  const safeId = sanitizeId(projectId);
  const loaded = opts.timeline
    ? { ok: true, projectId: safeId, timeline: normalizeTimeline({ ...opts.timeline, projectId: safeId }) }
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
    outputPath: built.outputPath,
    srtPath: built.srtPath,
    srtPreview: built.plan.srtContent.slice(0, 4000),
    command: built.command,
    args: built.args,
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
      exportJobs.set(jobId, job);
      return { ok: true, status: 202, job };
    }

    job.status = 'running';
    job.progress = 15;
    exportJobs.set(jobId, job);

    const proc = spawn('ffmpeg', built.args, { stdio: ['ignore', 'ignore', 'pipe'] });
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
    });
    return { ok: true, status: 202, job };
  }

  exportJobs.set(jobId, job);
  return { ok: true, status: 200, job };
}

export function getTimelineExportJob(jobId) {
  const job = exportJobs.get(String(jobId || ''));
  if (!job) {
    return { ok: false, status: 404, error: 'EXPORT_JOB_NOT_FOUND' };
  }
  return { ok: true, status: 200, job };
}

export function listTimelineExportJobs(projectId = null) {
  const all = [...exportJobs.values()];
  const filtered = projectId ? all.filter((j) => j.projectId === sanitizeId(projectId)) : all;
  return { ok: true, status: 200, jobs: filtered };
}

export { initTimelineFromEpisodeSpec };
