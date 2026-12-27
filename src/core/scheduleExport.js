/**
 * ReelNode P0-6 — Unified Frame-Quantized Schedule & CapCut Draft Export
 *
 * Pure ESM, zero dependencies. Never mutates inputs.
 *
 * Core invariant:
 *   All durations and boundaries are quantized to integer frames first.
 *   Seconds are strictly derived from `frame / fps` (never accumulated floats).
 *   `preview`, `render`, and `subtitles` views are all derived from the same
 *   `segments` array, guaranteeing 0-frame drift by construction.
 */

export const SCHEDULE_SCHEMA_VERSION = '1.0.0';
export const DEFAULT_FPS = 30;
export const MIN_FPS = 1;
export const MAX_FPS = 120;
export const FRAME_DRIFT_TOLERANCE_FRAMES = 1;

const EPSILON = 1e-9;
const DEFAULT_SEGMENT_DURATION_SEC = 1;

function normalizeFps(rawFps) {
  if (rawFps === undefined || rawFps === null || rawFps === '') {
    return DEFAULT_FPS;
  }
  const n = Number(rawFps);
  if (!Number.isFinite(n) || n <= 0) {
    return DEFAULT_FPS;
  }
  return Math.max(MIN_FPS, Math.min(MAX_FPS, Math.round(n)));
}

function normalizeGapFrames(input, fps) {
  if (!input || typeof input !== 'object') return 0;
  if (input.gapFrames !== undefined && input.gapFrames !== null) {
    const gf = Number(input.gapFrames);
    if (Number.isFinite(gf)) return Math.max(0, Math.round(gf));
  }
  if (input.gapSec !== undefined && input.gapSec !== null) {
    const gs = Number(input.gapSec);
    if (Number.isFinite(gs)) return Math.max(0, Math.round(gs * fps));
  }
  return 0;
}

function framesToSec(frames, fps) {
  return frames / fps;
}

function framesToUs(frames, fps) {
  return Math.round((frames * 1_000_000) / fps);
}

function extractSubtitleTextAndSpeaker(item) {
  if (!item || typeof item !== 'object') {
    return { text: '', speaker: '' };
  }
  const fallbackSpeaker = item.speaker ? String(item.speaker) : '';
  if (item.subtitle && typeof item.subtitle === 'object') {
    const text = String(item.subtitle.text ?? item.text ?? '').trim();
    const speaker = String(item.subtitle.speaker ?? fallbackSpeaker).trim();
    return { text, speaker };
  }
  const rawText = item.text !== undefined && item.text !== null
    ? item.text
    : (item.subtitle !== undefined && item.subtitle !== null ? item.subtitle : '');
  return {
    text: String(rawText).trim(),
    speaker: fallbackSpeaker.trim(),
  };
}

function resolveSegmentDurationFrames(item, fps) {
  if (item && item.durationFrames !== undefined && item.durationFrames !== null) {
    const df = Number(item.durationFrames);
    if (Number.isFinite(df)) {
      return Math.max(1, Math.round(df));
    }
  }
  if (item && item.durationSec !== undefined && item.durationSec !== null) {
    const ds = Number(item.durationSec);
    if (Number.isFinite(ds)) {
      return Math.max(1, Math.round(ds * fps));
    }
  }
  return Math.max(1, Math.round(DEFAULT_SEGMENT_DURATION_SEC * fps));
}

function pad3(n) {
  return String(n).padStart(3, '0');
}

function formatSrtTimestamp(sec) {
  const totalMs = Math.max(0, Math.round((Number(sec) || 0) * 1000));
  const hours = Math.floor(totalMs / 3_600_000);
  const mins = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

/**
 * Derive unified `preview`, `render`, and `subtitles` views from a schedule's segments.
 *
 * `views.subtitles` is an array containing only segments with non-empty text,
 * while `views.subtitleTotalFrames` and `views.subtitleTotalSec` carry the
 * full timeline span for consistency validation against preview and render.
 *
 * @param {object} schedule
 * @returns {{preview: object, render: object, subtitles: Array<object>, subtitleTotalFrames: number, subtitleTotalSec: number}}
 */
export function deriveScheduleViews(schedule) {
  const safe = schedule && typeof schedule === 'object' ? schedule : {};
  const fps = normalizeFps(safe.fps);
  const rawSegments = Array.isArray(safe.segments) ? safe.segments : [];
  const totalFrames = rawSegments.length > 0
    ? rawSegments.reduce((maxEnd, seg) => Math.max(maxEnd, Number(seg.endFrame) || 0), 0)
    : 0;
  const totalDurationSec = framesToSec(totalFrames, fps);

  const previewSegments = [];
  const renderSegments = [];
  const subtitles = [];

  for (let i = 0; i < rawSegments.length; i += 1) {
    const seg = rawSegments[i];
    const startFrame = Number(seg.startFrame) || 0;
    const endFrame = Number(seg.endFrame) || 0;
    const durationFrames = Number(seg.durationFrames) || (endFrame - startFrame);
    const startSec = framesToSec(startFrame, fps);
    const endSec = framesToSec(endFrame, fps);
    const durationSec = framesToSec(durationFrames, fps);

    previewSegments.push({
      index: seg.index,
      id: seg.id,
      shotId: seg.shotId,
      label: seg.label,
      startFrame,
      endFrame,
      durationFrames,
      startSec,
      endSec,
      durationSec,
    });

    renderSegments.push({
      index: seg.index,
      id: seg.id,
      shotId: seg.shotId,
      videoRef: seg.videoRef,
      voiceRef: seg.voiceRef,
      startFrame,
      endFrame,
      durationFrames,
      startSec,
      endSec,
      durationSec,
    });

    if (seg.subtitle && typeof seg.subtitle === 'object' && String(seg.subtitle.text || '').trim()) {
      const subStartFrame = Number.isFinite(Number(seg.subtitle.startFrame))
        ? Number(seg.subtitle.startFrame)
        : startFrame;
      const subEndFrame = Number.isFinite(Number(seg.subtitle.endFrame))
        ? Number(seg.subtitle.endFrame)
        : endFrame;
      subtitles.push({
        index: subtitles.length,
        segmentIndex: seg.index,
        id: `sub_${seg.id}`,
        shotId: seg.shotId,
        startFrame: subStartFrame,
        endFrame: subEndFrame,
        startSec: framesToSec(subStartFrame, fps),
        endSec: framesToSec(subEndFrame, fps),
        text: String(seg.subtitle.text).trim(),
        speaker: String(seg.subtitle.speaker || '').trim(),
      });
    }
  }

  return {
    preview: {
      kind: 'preview',
      fps,
      totalFrames,
      totalDurationSec,
      segments: previewSegments,
    },
    render: {
      kind: 'render',
      fps,
      totalFrames,
      totalDurationSec,
      segments: renderSegments,
    },
    subtitles,
    subtitleTotalFrames: totalFrames,
    subtitleTotalSec: totalDurationSec,
  };
}

/**
 * Build a deterministic, frame-quantized unified schedule from shots/clips/items.
 *
 * @param {object} input
 * @returns {object}
 */
export function buildSchedule(input = {}) {
  const safeInput = input && typeof input === 'object' ? input : {};
  const fps = normalizeFps(safeInput.fps);
  const gapFrames = normalizeGapFrames(safeInput, fps);
  const rawItems = Array.isArray(safeInput.shots)
    ? safeInput.shots
    : Array.isArray(safeInput.clips)
      ? safeInput.clips
      : Array.isArray(safeInput.items)
        ? safeInput.items
        : [];

  const segments = [];
  let cursorFrame = 0;

  for (let i = 0; i < rawItems.length; i += 1) {
    const item = rawItems[i] && typeof rawItems[i] === 'object' ? rawItems[i] : {};
    if (i > 0 && gapFrames > 0) {
      cursorFrame += gapFrames;
    }

    const durationFrames = resolveSegmentDurationFrames(item, fps);
    const startFrame = cursorFrame;
    const endFrame = startFrame + durationFrames;
    const startSec = framesToSec(startFrame, fps);
    const endSec = framesToSec(endFrame, fps);
    const durationSec = framesToSec(durationFrames, fps);

    const shotId = String(item.shotId ?? item.id ?? `shot_${i + 1}`);
    const id = String(item.id ?? item.shotId ?? `seg_${i + 1}`);
    const { text, speaker } = extractSubtitleTextAndSpeaker(item);
    const rawVideoRef = item.videoRef ?? item.sourceRef ?? null;
    const videoRef = rawVideoRef !== null && rawVideoRef !== undefined && String(rawVideoRef).trim() !== ''
      ? String(rawVideoRef)
      : null;
    const rawVoiceRef = item.voiceRef ?? null;
    const voiceRef = rawVoiceRef !== null && rawVoiceRef !== undefined && String(rawVoiceRef).trim() !== ''
      ? String(rawVoiceRef)
      : null;
    const label = String(item.label ?? (text || shotId));

    const subtitle = text
      ? {
          text,
          speaker,
          startFrame,
          endFrame,
          startSec,
          endSec,
        }
      : null;

    segments.push({
      index: i,
      id,
      shotId,
      startFrame,
      endFrame,
      durationFrames,
      startSec,
      endSec,
      durationSec,
      label,
      videoRef,
      voiceRef,
      subtitle,
    });

    cursorFrame = endFrame;
  }

  const totalFrames = cursorFrame;
  const totalDurationSec = framesToSec(totalFrames, fps);
  const baseSchedule = {
    schemaVersion: SCHEDULE_SCHEMA_VERSION,
    fps,
    frameDurationSec: 1 / fps,
    gapFrames,
    totalFrames,
    totalDurationSec,
    segments,
  };

  return {
    ...baseSchedule,
    views: deriveScheduleViews(baseSchedule),
  };
}

/**
 * Compare preview, render, and subtitle total durations against a strict `< 1 frame` tolerance.
 *
 * @param {{previewSec: number, renderSec: number, subtitleSec: number}} durations
 * @param {number} [fps=DEFAULT_FPS]
 * @returns {{ok: boolean, fps: number, frameDurationSec: number, toleranceFrames: number, maxDriftSec: number, maxDriftFrames: number, pairwiseDrifts: object, errors: Array<object>}}
 */
export function compareDurations(durations = {}, fps = DEFAULT_FPS) {
  const safeFps = normalizeFps(fps);
  const frameDurationSec = 1 / safeFps;
  const errors = [];

  if (!durations || typeof durations !== 'object') {
    return {
      ok: false,
      fps: safeFps,
      frameDurationSec,
      toleranceFrames: FRAME_DRIFT_TOLERANCE_FRAMES,
      maxDriftSec: Infinity,
      maxDriftFrames: Infinity,
      pairwiseDrifts: { previewVsRender: Infinity, previewVsSubtitle: Infinity, renderVsSubtitle: Infinity },
      errors: [{ code: 'INVALID_DURATIONS', message: 'durations must be an object with numeric seconds' }],
    };
  }

  const previewSec = Number(durations.previewSec);
  const renderSec = Number(durations.renderSec);
  const subtitleSec = Number(durations.subtitleSec);

  const entries = [
    ['previewSec', previewSec],
    ['renderSec', renderSec],
    ['subtitleSec', subtitleSec],
  ];
  for (const [name, value] of entries) {
    if (!Number.isFinite(value) || value < 0) {
      errors.push({
        code: 'INVALID_DURATION',
        field: name,
        value: durations[name],
        message: `${name} must be a finite non-negative number`,
      });
    }
  }

  if (errors.length > 0) {
    return {
      ok: false,
      fps: safeFps,
      frameDurationSec,
      toleranceFrames: FRAME_DRIFT_TOLERANCE_FRAMES,
      maxDriftSec: Infinity,
      maxDriftFrames: Infinity,
      pairwiseDrifts: { previewVsRender: Infinity, previewVsSubtitle: Infinity, renderVsSubtitle: Infinity },
      errors,
    };
  }

  const previewVsRender = Math.abs(previewSec - renderSec);
  const previewVsSubtitle = Math.abs(previewSec - subtitleSec);
  const renderVsSubtitle = Math.abs(renderSec - subtitleSec);

  const maxDriftSec = Math.max(previewVsRender, previewVsSubtitle, renderVsSubtitle);
  const maxDriftFrames = maxDriftSec * safeFps;

  if (maxDriftFrames >= FRAME_DRIFT_TOLERANCE_FRAMES - EPSILON) {
    errors.push({
      code: 'DURATION_DRIFT_EXCEEDS_FRAME',
      maxDriftSec,
      maxDriftFrames,
      toleranceFrames: FRAME_DRIFT_TOLERANCE_FRAMES,
      message: `Duration drift ${maxDriftFrames.toFixed(4)} frames (${maxDriftSec.toFixed(6)}s) must be strictly < ${FRAME_DRIFT_TOLERANCE_FRAMES} frame`,
    });
  }

  return {
    ok: errors.length === 0,
    fps: safeFps,
    frameDurationSec,
    toleranceFrames: FRAME_DRIFT_TOLERANCE_FRAMES,
    maxDriftSec,
    maxDriftFrames,
    pairwiseDrifts: {
      previewVsRender,
      previewVsSubtitle,
      renderVsSubtitle,
    },
    errors,
  };
}

function validateSegmentList(list, viewName, errors) {
  let prevEndFrame = 0;
  let prevEndSec = 0;
  for (let i = 0; i < list.length; i += 1) {
    const seg = list[i];
    if (!seg || typeof seg !== 'object') {
      errors.push({ code: 'INVALID_SEGMENT', view: viewName, index: i, message: `Segment ${i} in ${viewName} is not an object` });
      continue;
    }
    const startFrame = Number(seg.startFrame);
    const endFrame = Number(seg.endFrame);
    const durationFrames = Number(seg.durationFrames);
    const startSec = Number(seg.startSec);
    const endSec = Number(seg.endSec);

    if (!Number.isFinite(startFrame) || !Number.isFinite(endFrame) || endFrame < startFrame) {
      errors.push({
        code: 'NEGATIVE_DURATION',
        view: viewName,
        index: i,
        id: seg.id,
        message: `Segment ${seg.id ?? i} in ${viewName} has invalid frame range [${startFrame}, ${endFrame})`,
      });
      continue;
    }
    if (Number.isFinite(durationFrames) && durationFrames < 0) {
      errors.push({
        code: 'NEGATIVE_DURATION',
        view: viewName,
        index: i,
        id: seg.id,
        message: `Segment ${seg.id ?? i} in ${viewName} has negative durationFrames (${durationFrames})`,
      });
    }
    if (Number.isFinite(durationFrames) && endFrame - startFrame !== durationFrames) {
      errors.push({
        code: 'SEGMENT_FRAME_MISMATCH',
        view: viewName,
        index: i,
        id: seg.id,
        message: `Segment ${seg.id ?? i} in ${viewName} endFrame-startFrame (${endFrame - startFrame}) !== durationFrames (${durationFrames})`,
      });
    }
    if (Number.isFinite(startSec) && Number.isFinite(endSec) && endSec < startSec - EPSILON) {
      errors.push({
        code: 'NEGATIVE_DURATION',
        view: viewName,
        index: i,
        id: seg.id,
        message: `Segment ${seg.id ?? i} in ${viewName} has negative second duration`,
      });
    }
    if (i > 0) {
      if (startFrame < prevEndFrame) {
        errors.push({
          code: 'SEGMENT_OVERLAP',
          view: viewName,
          index: i,
          id: seg.id,
          prevEndFrame,
          startFrame,
          message: `Segment ${seg.id ?? i} in ${viewName} starts at frame ${startFrame} before previous endFrame ${prevEndFrame}`,
        });
      } else if (Number.isFinite(startSec) && startSec < prevEndSec - EPSILON) {
        errors.push({
          code: 'SEGMENT_OVERLAP',
          view: viewName,
          index: i,
          id: seg.id,
          prevEndSec,
          startSec,
          message: `Segment ${seg.id ?? i} in ${viewName} starts at ${startSec}s before previous endSec ${prevEndSec}s`,
        });
      }
    }
    prevEndFrame = Math.max(prevEndFrame, endFrame);
    if (Number.isFinite(endSec)) {
      prevEndSec = Math.max(prevEndSec, endSec);
    }
  }
}

/**
 * Validate cross-view duration parity (< 1 frame), monotonic non-overlapping segments,
 * and that every subtitle entry falls within its corresponding segment range.
 *
 * @param {object} scheduleOrViews
 * @param {number} [fps]
 * @returns {{ok: boolean, errors: Array<object>, maxDriftFrames: number, maxDriftSec: number, toleranceFrames: number, fps: number}}
 */
export function validateScheduleConsistency(scheduleOrViews, fps) {
  if (!scheduleOrViews || typeof scheduleOrViews !== 'object') {
    const safeFps = normalizeFps(fps);
    return {
      ok: false,
      errors: [{ code: 'INVALID_SCHEDULE', message: 'Schedule or views must be a non-null object' }],
      maxDriftFrames: Infinity,
      maxDriftSec: Infinity,
      toleranceFrames: FRAME_DRIFT_TOLERANCE_FRAMES,
      fps: safeFps,
    };
  }

  const isSchedule = Boolean(scheduleOrViews.views && typeof scheduleOrViews.views === 'object');
  const views = isSchedule ? scheduleOrViews.views : scheduleOrViews;
  const preview = views.preview;
  const render = views.render;
  const safeFps = normalizeFps(fps ?? scheduleOrViews.fps ?? preview?.fps ?? render?.fps);

  const errors = [];

  if (!preview || typeof preview !== 'object') {
    errors.push({ code: 'MISSING_PREVIEW_VIEW', message: 'Missing preview view' });
  }
  if (!render || typeof render !== 'object') {
    errors.push({ code: 'MISSING_RENDER_VIEW', message: 'Missing render view' });
  }

  const subtitlesArr = Array.isArray(views.subtitles)
    ? views.subtitles
    : (Array.isArray(views.subtitles?.items) ? views.subtitles.items : []);

  const previewSec = Number(preview?.totalDurationSec);
  const renderSec = Number(render?.totalDurationSec);
  const subtitleSecRaw = views.subtitleTotalSec !== undefined
    ? views.subtitleTotalSec
    : views.subtitles?.subtitleTotalSec !== undefined
      ? views.subtitles.subtitleTotalSec
      : views.subtitles?.totalDurationSec !== undefined
        ? views.subtitles.totalDurationSec
        : (isSchedule ? scheduleOrViews.totalDurationSec : preview?.totalDurationSec);
  const subtitleSec = Number(subtitleSecRaw);

  const cmp = compareDurations({ previewSec, renderSec, subtitleSec }, safeFps);
  errors.push(...cmp.errors);

  if (Array.isArray(scheduleOrViews.segments)) {
    validateSegmentList(scheduleOrViews.segments, 'segments', errors);
  }
  if (Array.isArray(preview?.segments)) {
    validateSegmentList(preview.segments, 'preview', errors);
  }
  if (Array.isArray(render?.segments)) {
    validateSegmentList(render.segments, 'render', errors);
  }

  const referenceSegments = Array.isArray(scheduleOrViews.segments)
    ? scheduleOrViews.segments
    : Array.isArray(preview?.segments)
      ? preview.segments
      : Array.isArray(render?.segments)
        ? render.segments
        : [];

  const byIndex = new Map();
  const byShotId = new Map();
  for (const seg of referenceSegments) {
    if (seg && typeof seg === 'object') {
      if (seg.index !== undefined) byIndex.set(seg.index, seg);
      if (seg.shotId !== undefined) byShotId.set(seg.shotId, seg);
    }
  }

  for (let i = 0; i < subtitlesArr.length; i += 1) {
    const sub = subtitlesArr[i];
    if (!sub || typeof sub !== 'object') {
      errors.push({ code: 'INVALID_SUBTITLE', index: i, message: `Subtitle entry ${i} is not an object` });
      continue;
    }
    const subStartFrame = Number(sub.startFrame);
    const subEndFrame = Number(sub.endFrame);
    if (!Number.isFinite(subStartFrame) || !Number.isFinite(subEndFrame) || subEndFrame < subStartFrame) {
      errors.push({
        code: 'INVALID_SUBTITLE_RANGE',
        index: i,
        id: sub.id,
        message: `Subtitle ${sub.id ?? i} has invalid frame range [${subStartFrame}, ${subEndFrame})`,
      });
      continue;
    }
    const parentSeg = (sub.segmentIndex !== undefined && byIndex.get(sub.segmentIndex))
      || (sub.shotId !== undefined && byShotId.get(sub.shotId))
      || null;
    if (!parentSeg) {
      errors.push({
        code: 'SUBTITLE_SEGMENT_MISSING',
        index: i,
        id: sub.id,
        shotId: sub.shotId,
        message: `Subtitle ${sub.id ?? i} does not match any segment`,
      });
      continue;
    }
    if (subStartFrame < Number(parentSeg.startFrame) || subEndFrame > Number(parentSeg.endFrame)) {
      errors.push({
        code: 'SUBTITLE_OUT_OF_RANGE',
        index: i,
        id: sub.id,
        shotId: sub.shotId,
        subRange: [subStartFrame, subEndFrame],
        segmentRange: [parentSeg.startFrame, parentSeg.endFrame],
        message: `Subtitle ${sub.id ?? i} [${subStartFrame}, ${subEndFrame}) exceeds segment [${parentSeg.startFrame}, ${parentSeg.endFrame})`,
      });
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    maxDriftFrames: cmp.maxDriftFrames,
    maxDriftSec: cmp.maxDriftSec,
    toleranceFrames: FRAME_DRIFT_TOLERANCE_FRAMES,
    fps: safeFps,
  };
}

/**
 * Export a deterministic CapCut (剪映) draft JSON structure (`draft_content` style).
 *
 * Always emits three tracks (`video`, `audio`, `text`); `audio.segments` and
 * `text.segments` are empty arrays when no voice or subtitle entries exist.
 * Segment target_timeranges use cumulative frame-to-microsecond boundaries so
 * adjacent clips connect cleanly with zero drift against `draft.duration`.
 *
 * @param {object} schedule
 * @param {{name?: string, width?: number, height?: number, ratio?: string, idPrefix?: string}} [opts={}]
 * @returns {object}
 */
export function exportCapCutDraft(schedule, opts = {}) {
  const safe = schedule && typeof schedule === 'object' ? schedule : buildSchedule({});
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const fps = normalizeFps(safe.fps);
  const segments = Array.isArray(safe.segments) ? safe.segments : [];
  const totalFrames = segments.length > 0
    ? segments.reduce((maxEnd, seg) => Math.max(maxEnd, Number(seg.endFrame) || 0), 0)
    : Number(safe.totalFrames) || 0;
  const draftDurationUs = framesToUs(totalFrames, fps);

  const width = Number.isFinite(Number(safeOpts.width)) && Number(safeOpts.width) > 0
    ? Math.round(Number(safeOpts.width))
    : 1080;
  const height = Number.isFinite(Number(safeOpts.height)) && Number(safeOpts.height) > 0
    ? Math.round(Number(safeOpts.height))
    : 1920;
  const ratio = String(safeOpts.ratio || '9:16');
  const name = String(safeOpts.name || 'ReelNode Draft');
  const idPrefix = String(safeOpts.idPrefix || 'capcut');

  const videos = [];
  const audios = [];
  const texts = [];
  const videoSegments = [];
  const audioSegments = [];
  const textSegments = [];

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const startFrame = Number(seg.startFrame) || 0;
    const endFrame = Number(seg.endFrame) || startFrame;
    const startUs = framesToUs(startFrame, fps);
    const endUs = framesToUs(endFrame, fps);
    const durationUs = Math.max(0, endUs - startUs);
    const seq = pad3(i + 1);

    const videoMatId = `${idPrefix}_vid_mat_${seq}`;
    videos.push({
      id: videoMatId,
      material_name: String(seg.label || seg.shotId || `clip_${seq}`),
      path: seg.videoRef ? String(seg.videoRef) : '',
      type: 'video',
      duration: durationUs,
      width,
      height,
    });
    videoSegments.push({
      id: `${idPrefix}_vid_seg_${seq}`,
      material_id: videoMatId,
      target_timerange: { start: startUs, duration: durationUs },
      source_timerange: { start: 0, duration: durationUs },
      speed: 1,
      volume: 1,
    });

    if (seg.voiceRef) {
      const audioSeq = pad3(audios.length + 1);
      const audioMatId = `${idPrefix}_aud_mat_${audioSeq}`;
      audios.push({
        id: audioMatId,
        name: String(seg.label || seg.shotId || `voice_${audioSeq}`),
        path: String(seg.voiceRef),
        type: 'extract_music',
        duration: durationUs,
      });
      audioSegments.push({
        id: `${idPrefix}_aud_seg_${audioSeq}`,
        material_id: audioMatId,
        target_timerange: { start: startUs, duration: durationUs },
        source_timerange: { start: 0, duration: durationUs },
        speed: 1,
        volume: 1,
      });
    }

    if (seg.subtitle && typeof seg.subtitle === 'object' && String(seg.subtitle.text || '').trim()) {
      const subSeq = pad3(texts.length + 1);
      const subStartFrame = Number.isFinite(Number(seg.subtitle.startFrame))
        ? Number(seg.subtitle.startFrame)
        : startFrame;
      const subEndFrame = Number.isFinite(Number(seg.subtitle.endFrame))
        ? Number(seg.subtitle.endFrame)
        : endFrame;
      const subStartUs = framesToUs(subStartFrame, fps);
      const subDurationUs = Math.max(0, framesToUs(subEndFrame, fps) - subStartUs);
      const textMatId = `${idPrefix}_txt_mat_${subSeq}`;
      texts.push({
        id: textMatId,
        type: 'text',
        content: String(seg.subtitle.text).trim(),
        speaker: String(seg.subtitle.speaker || '').trim(),
        duration: subDurationUs,
      });
      textSegments.push({
        id: `${idPrefix}_txt_seg_${subSeq}`,
        material_id: textMatId,
        target_timerange: { start: subStartUs, duration: subDurationUs },
        source_timerange: { start: 0, duration: subDurationUs },
        speed: 1,
        volume: 1,
      });
    }
  }

  return {
    schemaVersion: SCHEDULE_SCHEMA_VERSION,
    id: `${idPrefix}_draft_001`,
    name,
    duration: draftDurationUs,
    fps,
    canvas_config: {
      width,
      height,
      ratio,
    },
    tracks: [
      {
        id: `${idPrefix}_track_video_001`,
        type: 'video',
        attribute: 0,
        segments: videoSegments,
      },
      {
        id: `${idPrefix}_track_audio_001`,
        type: 'audio',
        attribute: 0,
        segments: audioSegments,
      },
      {
        id: `${idPrefix}_track_text_001`,
        type: 'text',
        attribute: 0,
        segments: textSegments,
      },
    ],
    materials: {
      videos,
      audios,
      texts,
    },
  };
}

/**
 * Render SRT subtitle text from a schedule's subtitles view.
 *
 * @param {object} schedule
 * @returns {string}
 */
export function scheduleToSrt(schedule) {
  const safe = schedule && typeof schedule === 'object' ? schedule : {};
  const subtitles = Array.isArray(safe.views?.subtitles)
    ? safe.views.subtitles
    : deriveScheduleViews(safe).subtitles;
  if (!subtitles.length) return '';
  return subtitles
    .map((entry, idx) => {
      const start = formatSrtTimestamp(entry.startSec);
      const end = formatSrtTimestamp(entry.endSec);
      return `${idx + 1}\n${start} --> ${end}\n${String(entry.text || '').trim()}`;
    })
    .join('\n\n');
}
