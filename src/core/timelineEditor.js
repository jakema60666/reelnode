/**
 * ReelNode Q1: Multi-Track Timeline Editor Core Model (pure ESM, zero dependencies).
 *
 * Attribution & License Notice:
 *   Timeline data model concepts (multi-track video/audio/subtitle lanes, clip
 *   sourceIn/sourceOut trimming, magnetic snapping to playhead/clip edges/grid,
 *   playhead split, and px/sec zoom mapping) are conceptually inspired by
 *   OpenReel Video (https://github.com/Augani/openreel-video), licensed under
 *   the MIT License.
 *   No source code was copied verbatim from OpenReel. All code below is an
 *   original ReelNode implementation tailored for EpisodeSpec, P2 voice
 *   bindings, dialogue-driven subtitle tracks, SRT export, and FFmpeg
 *   server-side stitching.
 */

export const TIMELINE_SCHEMA_VERSION = '1.0.0';

export const TRACK_TYPES = Object.freeze(['video', 'voice', 'bgm', 'sfx', 'subtitle']);

export const DEFAULT_ZOOM_PX_PER_SEC = 60;
export const MIN_ZOOM_PX_PER_SEC = 20;
export const MAX_ZOOM_PX_PER_SEC = 240;
export const DEFAULT_SNAP_THRESHOLD_SEC = 0.2;
export const MIN_CLIP_DURATION_SEC = 0.1;

export function clamp(val, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

export function round3(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 1000) / 1000;
}

export function secToPx(sec, pxPerSec = DEFAULT_ZOOM_PX_PER_SEC) {
  const z = clamp(pxPerSec, MIN_ZOOM_PX_PER_SEC, MAX_ZOOM_PX_PER_SEC);
  return round3(Math.max(0, Number(sec) || 0) * z);
}

export function pxToSec(px, pxPerSec = DEFAULT_ZOOM_PX_PER_SEC) {
  const z = clamp(pxPerSec, MIN_ZOOM_PX_PER_SEC, MAX_ZOOM_PX_PER_SEC);
  return round3(Math.max(0, Number(px) || 0) / z);
}

export function formatTimecode(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const mins = Math.floor(s / 60);
  const remSec = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 100);
  return `${String(mins).padStart(2, '0')}:${String(remSec).padStart(2, '0')}.${String(ms % 100).padStart(2, '0')}`;
}

export function formatSrtTimestamp(sec) {
  const totalMs = Math.max(0, Math.round((Number(sec) || 0) * 1000));
  const hours = Math.floor(totalMs / 3600000);
  const mins = Math.floor((totalMs % 3600000) / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

function makeId(prefix = 'tl') {
  return `${prefix}_${Math.random().toString(36).slice(2, 8)}_${Date.now().toString(36).slice(-4)}`;
}

export function createDefaultTracks() {
  return [
    { id: 'track_video_1', name: 'V1 视频轨', type: 'video', order: 0, muted: false, locked: false, volume: 1 },
    { id: 'track_voice_1', name: 'A1 配音轨', type: 'voice', order: 1, muted: false, locked: false, volume: 1 },
    { id: 'track_bgm_1', name: 'A2 BGM/SFX 轨', type: 'bgm', order: 2, muted: false, locked: false, volume: 0.35 },
    { id: 'track_sub_1', name: 'S1 字幕轨', type: 'subtitle', order: 3, muted: false, locked: false, volume: 1 },
  ];
}

export function normalizeTrack(raw = {}, index = 0) {
  const type = TRACK_TYPES.includes(raw.type) ? raw.type : 'video';
  return {
    id: String(raw.id || `track_${type}_${index + 1}`),
    name: String(raw.name || type.toUpperCase()),
    type,
    order: Number.isFinite(Number(raw.order)) ? Number(raw.order) : index,
    muted: Boolean(raw.muted),
    locked: Boolean(raw.locked),
    volume: clamp(raw.volume ?? (type === 'bgm' ? 0.35 : 1), 0, 2),
  };
}

export function normalizeClip(raw = {}, index = 0) {
  const startSec = round3(Math.max(0, Number(raw.startSec) || 0));
  const durationSec = round3(Math.max(MIN_CLIP_DURATION_SEC, Number(raw.durationSec) || 1));
  const sourceInSec = round3(Math.max(0, Number(raw.sourceInSec) || 0));
  const rawOut = raw.sourceOutSec !== undefined && raw.sourceOutSec !== null
    ? Number(raw.sourceOutSec)
    : sourceInSec + durationSec;
  const sourceOutSec = round3(Math.max(sourceInSec + MIN_CLIP_DURATION_SEC, rawOut));
  const clip = {
    id: String(raw.id || `clip_${index + 1}`),
    trackId: String(raw.trackId || 'track_video_1'),
    startSec,
    durationSec,
    sourceInSec,
    sourceOutSec,
    label: String(raw.label || raw.text || `Clip ${index + 1}`),
    sourceRef: raw.sourceRef ? String(raw.sourceRef) : '',
    locked: Boolean(raw.locked),
    muted: Boolean(raw.muted),
  };
  if (raw.text !== undefined) clip.text = String(raw.text);
  if (raw.shotId !== undefined) clip.shotId = String(raw.shotId);
  if (raw.speaker !== undefined) clip.speaker = String(raw.speaker);
  if (raw.emotion !== undefined) clip.emotion = String(raw.emotion);
  for (const k of ['cutType','transitionIn','transitionOut','cutTypeAfter','dialogue','action','reaction','beatType']) {
    if (raw[k] !== undefined) clip[k] = String(raw[k]);
  }
  for (const k of ['offsetSec','jlOffsetSec','jCutSec','lCutSec','audioStartOffsetSec','handleInSec','handleOutSec','intensity','plannedPauseAfterSec','pauseAfterSec','tailAvailableSec']) {
    if (raw[k] !== undefined && Number.isFinite(Number(raw[k]))) clip[k] = round3(Number(raw[k]));
  }
  if (raw.sourceMaxDurationSec !== undefined && Number.isFinite(Number(raw.sourceMaxDurationSec))) {
    clip.sourceMaxDurationSec = round3(Math.max(sourceOutSec, Number(raw.sourceMaxDurationSec)));
  }
  return clip;
}

export function createEmptyTimeline(opts = {}) {
  return {
    schemaVersion: TIMELINE_SCHEMA_VERSION,
    projectId: String(opts.projectId || 'default'),
    fps: Math.max(1, Math.round(Number(opts.fps) || 24)),
    aspectRatio: String(opts.aspectRatio || '9:16'),
    playheadSec: round3(Math.max(0, Number(opts.playheadSec) || 0)),
    zoomPxPerSec: clamp(opts.zoomPxPerSec ?? DEFAULT_ZOOM_PX_PER_SEC, MIN_ZOOM_PX_PER_SEC, MAX_ZOOM_PX_PER_SEC),
    snapEnabled: opts.snapEnabled !== false,
    snapThresholdSec: round3(clamp(opts.snapThresholdSec ?? DEFAULT_SNAP_THRESHOLD_SEC, 0.01, 2)),
    tracks: Array.isArray(opts.tracks) && opts.tracks.length
      ? opts.tracks.map((t, i) => normalizeTrack(t, i))
      : createDefaultTracks(),
    clips: Array.isArray(opts.clips) ? opts.clips.map((c, i) => normalizeClip(c, i)) : [],
    deletedClips: Array.isArray(opts.deletedClips) ? opts.deletedClips.map((c, i) => normalizeClip(c, i)) : [],
    updatedAt: opts.updatedAt || new Date().toISOString(),
  };
}

export function normalizeTimeline(raw = {}) {
  return createEmptyTimeline(raw);
}

export function getTimelineDurationSec(timeline) {
  const clips = timeline?.clips || [];
  let maxEnd = 0;
  for (const c of clips) {
    const end = (Number(c.startSec) || 0) + (Number(c.durationSec) || 0);
    if (end > maxEnd) maxEnd = end;
  }
  return round3(maxEnd);
}

export function getTrackById(timeline, trackId) {
  return (timeline?.tracks || []).find((t) => t.id === trackId) || null;
}

export function getClipById(timeline, clipId) {
  return (timeline?.clips || []).find((c) => c.id === clipId) || null;
}

export function getVisibleClipsAtTime(timeline, timeSec) {
  const t = Number(timeSec) || 0;
  return (timeline?.clips || []).filter((c) => {
    const track = getTrackById(timeline, c.trackId);
    if (track?.muted || c.muted) return false;
    return t >= c.startSec && t < c.startSec + c.durationSec;
  });
}

export function computeSnapPoints(timeline, excludeClipId = null) {
  const points = new Set([0, round3(timeline.playheadSec || 0)]);
  const maxDur = Math.max(getTimelineDurationSec(timeline), 10);
  const wholeLimit = Math.min(Math.ceil(maxDur) + 2, 600);
  for (let s = 0; s <= wholeLimit; s += 1) {
    points.add(s);
  }
  for (const c of timeline.clips || []) {
    if (c.id === excludeClipId) continue;
    points.add(round3(c.startSec));
    points.add(round3(c.startSec + c.durationSec));
  }
  return [...points].sort((a, b) => a - b);
}

export function applySnap(candidateSec, snapPoints, thresholdSec = DEFAULT_SNAP_THRESHOLD_SEC) {
  let best = round3(Math.max(0, candidateSec));
  let snappedTo = null;
  let bestDiff = thresholdSec + 1e-9;
  for (const p of snapPoints || []) {
    const diff = Math.abs(candidateSec - p);
    if (diff <= thresholdSec && diff < bestDiff) {
      bestDiff = diff;
      best = round3(p);
      snappedTo = round3(p);
    }
  }
  return { sec: best, snapped: snappedTo !== null, snappedTo };
}

export function addClip(timeline, clipInput) {
  const next = normalizeTimeline(timeline);
  const trackExists = next.tracks.some((t) => t.id === clipInput.trackId);
  if (!trackExists) {
    return { ok: false, error: 'TRACK_NOT_FOUND', timeline: next };
  }
  const clip = normalizeClip({ ...clipInput, id: clipInput.id || makeId('clip') }, next.clips.length);
  next.clips = [...next.clips, clip];
  next.updatedAt = new Date().toISOString();
  return { ok: true, clip, timeline: next };
}

export function removeClip(timeline, clipId) {
  const next = normalizeTimeline(timeline);
  const target = next.clips.find((c) => c.id === clipId);
  if (!target) {
    return { ok: false, error: 'CLIP_NOT_FOUND', timeline: next };
  }
  const track = getTrackById(next, target.trackId);
  if (track?.locked || target.locked) {
    return { ok: false, error: 'CLIP_OR_TRACK_LOCKED', timeline: next };
  }
  next.clips = next.clips.filter((c) => c.id !== clipId);
  next.deletedClips = [...next.deletedClips.slice(-49), target];
  next.updatedAt = new Date().toISOString();
  return { ok: true, removed: target, timeline: next };
}

export function restoreClip(timeline, clipId = null) {
  const next = normalizeTimeline(timeline);
  if (!next.deletedClips.length) {
    return { ok: false, error: 'NO_DELETED_CLIPS', timeline: next };
  }
  const idx = clipId
    ? next.deletedClips.findIndex((c) => c.id === clipId)
    : next.deletedClips.length - 1;
  if (idx < 0) {
    return { ok: false, error: 'DELETED_CLIP_NOT_FOUND', timeline: next };
  }
  const [restored] = next.deletedClips.splice(idx, 1);
  next.clips = [...next.clips, restored];
  next.updatedAt = new Date().toISOString();
  return { ok: true, restored, timeline: next };
}

export function moveClip(timeline, clipId, newStartSec, opts = {}) {
  const next = normalizeTimeline(timeline);
  const idx = next.clips.findIndex((c) => c.id === clipId);
  if (idx < 0) return { ok: false, error: 'CLIP_NOT_FOUND', timeline: next };
  const clip = next.clips[idx];
  const srcTrack = getTrackById(next, clip.trackId);
  if (srcTrack?.locked || clip.locked) {
    return { ok: false, error: 'CLIP_OR_TRACK_LOCKED', timeline: next };
  }

  let targetTrackId = clip.trackId;
  if (opts.trackId && opts.trackId !== clip.trackId) {
    const destTrack = getTrackById(next, opts.trackId);
    if (!destTrack) return { ok: false, error: 'TARGET_TRACK_NOT_FOUND', timeline: next };
    if (destTrack.locked) return { ok: false, error: 'TARGET_TRACK_LOCKED', timeline: next };
    targetTrackId = destTrack.id;
  }

  const rawStart = Math.max(0, Number(newStartSec) || 0);
  const snapEnabled = opts.snap !== undefined ? Boolean(opts.snap) : next.snapEnabled;
  const threshold = opts.snapThresholdSec ?? next.snapThresholdSec ?? DEFAULT_SNAP_THRESHOLD_SEC;

  let finalStart = round3(rawStart);
  let snapped = false;
  let snappedTo = null;
  if (snapEnabled) {
    const points = computeSnapPoints(next, clipId);
    const snapStart = applySnap(rawStart, points, threshold);
    const snapEnd = applySnap(rawStart + clip.durationSec, points, threshold);
    const startDiff = snapStart.snapped ? Math.abs(rawStart - snapStart.snappedTo) : Infinity;
    const endDiff = snapEnd.snapped ? Math.abs(rawStart + clip.durationSec - snapEnd.snappedTo) : Infinity;
    if (startDiff <= endDiff && snapStart.snapped) {
      finalStart = round3(Math.max(0, snapStart.sec));
      snapped = true;
      snappedTo = snapStart.snappedTo;
    } else if (snapEnd.snapped) {
      finalStart = round3(Math.max(0, snapEnd.sec - clip.durationSec));
      snapped = true;
      snappedTo = snapEnd.snappedTo;
    }
  }

  const updated = { ...clip, trackId: targetTrackId, startSec: finalStart };
  next.clips[idx] = updated;
  next.updatedAt = new Date().toISOString();
  return { ok: true, clip: updated, snapped, snappedTo, timeline: next };
}

export function trimClip(timeline, clipId, edge, newTimeSec, opts = {}) {
  const next = normalizeTimeline(timeline);
  const idx = next.clips.findIndex((c) => c.id === clipId);
  if (idx < 0) return { ok: false, error: 'CLIP_NOT_FOUND', timeline: next };
  const clip = next.clips[idx];
  const track = getTrackById(next, clip.trackId);
  if (track?.locked || clip.locked) {
    return { ok: false, error: 'CLIP_OR_TRACK_LOCKED', timeline: next };
  }

  const snapEnabled = opts.snap !== undefined ? Boolean(opts.snap) : next.snapEnabled;
  const threshold = opts.snapThresholdSec ?? next.snapThresholdSec ?? DEFAULT_SNAP_THRESHOLD_SEC;
  let targetSec = round3(Math.max(0, Number(newTimeSec) || 0));
  if (snapEnabled) {
    const snap = applySnap(targetSec, computeSnapPoints(next, clipId), threshold);
    if (snap.snapped) targetSec = snap.sec;
  }

  const origEnd = round3(clip.startSec + clip.durationSec);
  const updated = { ...clip };

  if (edge === 'left') {
    const maxStart = round3(origEnd - MIN_CLIP_DURATION_SEC);
    const minStart = round3(Math.max(0, clip.startSec - clip.sourceInSec));
    const clampedStart = clamp(targetSec, minStart, maxStart);
    const delta = round3(clampedStart - clip.startSec);
    updated.startSec = round3(clampedStart);
    updated.durationSec = round3(origEnd - clampedStart);
    updated.sourceInSec = round3(Math.max(0, clip.sourceInSec + delta));
  } else if (edge === 'right') {
    const minEnd = round3(clip.startSec + MIN_CLIP_DURATION_SEC);
    const maxEnd = clip.sourceMaxDurationSec
      ? round3(clip.startSec + Math.max(MIN_CLIP_DURATION_SEC, clip.sourceMaxDurationSec - clip.sourceInSec))
      : Infinity;
    const clampedEnd = clamp(targetSec, minEnd, maxEnd);
    updated.durationSec = round3(clampedEnd - clip.startSec);
    updated.sourceOutSec = round3(clip.sourceInSec + updated.durationSec);
  } else {
    return { ok: false, error: 'INVALID_TRIM_EDGE', timeline: next };
  }

  next.clips[idx] = updated;
  next.updatedAt = new Date().toISOString();
  return { ok: true, clip: updated, timeline: next };
}

export function splitClipAtPlayhead(timeline, clipId, atSec = null) {
  const next = normalizeTimeline(timeline);
  const idx = next.clips.findIndex((c) => c.id === clipId);
  if (idx < 0) return { ok: false, error: 'CLIP_NOT_FOUND', timeline: next };
  const clip = next.clips[idx];
  const track = getTrackById(next, clip.trackId);
  if (track?.locked || clip.locked) {
    return { ok: false, error: 'CLIP_OR_TRACK_LOCKED', timeline: next };
  }

  const splitAt = round3(atSec !== null && atSec !== undefined ? Number(atSec) : next.playheadSec);
  const clipEnd = round3(clip.startSec + clip.durationSec);
  if (splitAt <= round3(clip.startSec + MIN_CLIP_DURATION_SEC) - 1e-9 ||
      splitAt >= round3(clipEnd - MIN_CLIP_DURATION_SEC) + 1e-9) {
    return { ok: false, error: 'PLAYHEAD_NOT_INSIDE_CLIP', timeline: next };
  }

  const leftDur = round3(splitAt - clip.startSec);
  const rightDur = round3(clip.durationSec - leftDur);
  const midSource = round3(clip.sourceInSec + leftDur);

  const leftClip = {
    ...clip,
    durationSec: leftDur,
    sourceOutSec: midSource,
    label: clip.label,
  };
  const rightClip = {
    ...clip,
    id: makeId('clip'),
    startSec: round3(clip.startSec + leftDur),
    durationSec: rightDur,
    sourceInSec: midSource,
    sourceOutSec: round3(clip.sourceOutSec),
    label: clip.label.includes('(2)') ? clip.label : `${clip.label} (2)`,
  };

  next.clips.splice(idx, 1, leftClip, rightClip);
  next.updatedAt = new Date().toISOString();
  return { ok: true, leftClip, rightClip, splitAt, timeline: next };
}

export function toggleTrackMute(timeline, trackId, muted = null) {
  const next = normalizeTimeline(timeline);
  const track = getTrackById(next, trackId);
  if (!track) return { ok: false, error: 'TRACK_NOT_FOUND', timeline: next };
  track.muted = muted === null ? !track.muted : Boolean(muted);
  next.updatedAt = new Date().toISOString();
  return { ok: true, track, timeline: next };
}

export function toggleTrackLock(timeline, trackId, locked = null) {
  const next = normalizeTimeline(timeline);
  const track = getTrackById(next, trackId);
  if (!track) return { ok: false, error: 'TRACK_NOT_FOUND', timeline: next };
  track.locked = locked === null ? !track.locked : Boolean(locked);
  next.updatedAt = new Date().toISOString();
  return { ok: true, track, timeline: next };
}

export function setZoom(timeline, pxPerSec) {
  const next = normalizeTimeline(timeline);
  next.zoomPxPerSec = round3(clamp(pxPerSec, MIN_ZOOM_PX_PER_SEC, MAX_ZOOM_PX_PER_SEC));
  next.updatedAt = new Date().toISOString();
  return { ok: true, zoomPxPerSec: next.zoomPxPerSec, timeline: next };
}

export function setPlayhead(timeline, sec) {
  const next = normalizeTimeline(timeline);
  next.playheadSec = round3(Math.max(0, Number(sec) || 0));
  return { ok: true, playheadSec: next.playheadSec, timeline: next };
}

export function stepPlayback(timeline, deltaSec = 0.1) {
  const next = normalizeTimeline(timeline);
  const total = getTimelineDurationSec(next);
  const target = (Number(next.playheadSec) || 0) + (Number(deltaSec) || 0);
  if (total > 0 && target >= total) {
    next.playheadSec = total;
    return { ok: true, playheadSec: total, ended: true, timeline: next };
  }
  next.playheadSec = round3(Math.max(0, target));
  return { ok: true, playheadSec: next.playheadSec, ended: false, timeline: next };
}

export function setSnapEnabled(timeline, enabled) {
  const next = normalizeTimeline(timeline);
  next.snapEnabled = Boolean(enabled);
  next.updatedAt = new Date().toISOString();
  return { ok: true, snapEnabled: next.snapEnabled, timeline: next };
}

/**
 * Extract subtitle clips from storyboard shots / episodeSpec dialogue lines.
 */
export function buildSubtitlesFromShots(shots = [], opts = {}) {
  const subTrackId = String(opts.trackId || 'track_sub_1');
  const clips = [];
  let cursor = 0;
  for (let i = 0; i < shots.length; i += 1) {
    const shot = shots[i] || {};
    const dur = Math.max(MIN_CLIP_DURATION_SEC, round3(Number(shot.durationSec ?? shot.targetDurationSec ?? shot.duration ?? 4)));
    const startSec = shot.startSec !== undefined && Number.isFinite(Number(shot.startSec))
      ? round3(Math.max(0, Number(shot.startSec)))
      : round3(cursor);
    cursor = round3(startSec + dur);

    const rawText = String(
      shot.dialogue ??
      shot.line ??
      shot.subtitle ??
      shot.voiceBinding?.dialogue ??
      shot.narration ??
      ''
    ).trim();
    if (!rawText) continue;

    const speaker = shot.speaker || shot.character || shot.voiceBinding?.characterName || '';
    const emotion = shot.emotion || shot.voiceBinding?.emotion || '';
    clips.push(normalizeClip({
      id: `sub_${shot.id || shot.shotId || i + 1}`,
      trackId: subTrackId,
      startSec,
      durationSec: dur,
      sourceInSec: 0,
      sourceOutSec: dur,
      label: rawText,
      text: rawText,
      speaker: speaker ? String(speaker) : '',
      emotion: emotion ? String(emotion) : '',
      shotId: String(shot.id || shot.shotId || `shot_${i + 1}`),
      sourceRef: `shot:${shot.id || shot.shotId || i + 1}`,
    }, i));
  }
  return clips;
}

export function importSubtitlesIntoTimeline(timeline, shots = [], opts = {}) {
  const next = normalizeTimeline(timeline);
  let subTrack = next.tracks.find((t) => t.type === 'subtitle');
  if (!subTrack) {
    subTrack = normalizeTrack({ id: 'track_sub_1', name: 'S1 字幕轨', type: 'subtitle', order: next.tracks.length });
    next.tracks.push(subTrack);
  }
  if (subTrack.locked) {
    return { ok: false, error: 'SUBTITLE_TRACK_LOCKED', timeline: next };
  }
  const mode = opts.mode === 'append' ? 'append' : 'replace';
  const imported = buildSubtitlesFromShots(shots, { trackId: subTrack.id });
  if (mode === 'replace') {
    next.clips = [...next.clips.filter((c) => c.trackId !== subTrack.id), ...imported];
  } else {
    next.clips = [...next.clips, ...imported];
  }
  next.updatedAt = new Date().toISOString();
  return { ok: true, importedCount: imported.length, imported, timeline: next };
}

export function updateSubtitleClip(timeline, clipId, patch = {}) {
  const next = normalizeTimeline(timeline);
  const idx = next.clips.findIndex((c) => c.id === clipId);
  if (idx < 0) return { ok: false, error: 'CLIP_NOT_FOUND', timeline: next };
  const clip = next.clips[idx];
  const track = getTrackById(next, clip.trackId);
  if (track?.locked || clip.locked) {
    return { ok: false, error: 'CLIP_OR_TRACK_LOCKED', timeline: next };
  }
  const startSec = patch.startSec !== undefined ? round3(Math.max(0, Number(patch.startSec) || 0)) : clip.startSec;
  const durationSec = patch.durationSec !== undefined
    ? round3(Math.max(MIN_CLIP_DURATION_SEC, Number(patch.durationSec) || MIN_CLIP_DURATION_SEC))
    : clip.durationSec;
  const text = patch.text !== undefined ? String(patch.text) : (clip.text ?? clip.label);
  const updated = {
    ...clip,
    startSec,
    durationSec,
    sourceOutSec: round3(clip.sourceInSec + durationSec),
    text,
    label: text,
    ...(patch.speaker !== undefined ? { speaker: String(patch.speaker) } : {}),
  };
  next.clips[idx] = updated;
  next.updatedAt = new Date().toISOString();
  return { ok: true, clip: updated, timeline: next };
}

export function generateSrtFromTimeline(timeline) {
  const tracks = new Map((timeline?.tracks || []).map((t) => [t.id, t]));
  const subClips = (timeline?.clips || [])
    .filter((c) => {
      const t = tracks.get(c.trackId);
      if (!t || t.type !== 'subtitle') return false;
      if (t.muted || c.muted) return false;
      return String(c.text ?? c.label ?? '').trim().length > 0;
    })
    .sort((a, b) => a.startSec - b.startSec);

  return subClips
    .map((c, idx) => {
      const start = formatSrtTimestamp(c.startSec);
      const end = formatSrtTimestamp(c.startSec + c.durationSec);
      const text = String(c.text ?? c.label ?? '').trim();
      return `${idx + 1}\n${start} --> ${end}\n${text}\n`;
    })
    .join('\n');
}

/**
 * Initialize a multi-track timeline from an EpisodeSpec (and optional P2 voice data).
 */
export function initTimelineFromEpisodeSpec(episodeSpec = {}, opts = {}) {
  const timeline = createEmptyTimeline({
    projectId: episodeSpec.projectId || opts.projectId || 'default',
    fps: episodeSpec.fps || 24,
    aspectRatio: episodeSpec.aspectRatio || '9:16',
  });

  const shots = Array.isArray(episodeSpec.shots) ? episodeSpec.shots : [];
  let cursor = 0;

  for (let i = 0; i < shots.length; i += 1) {
    const shot = shots[i] || {};
    const dur = round3(Math.max(MIN_CLIP_DURATION_SEC, Number(shot.durationSec ?? shot.targetDurationSec ?? shot.duration ?? 4)));
    const shotId = String(shot.id || shot.shotId || `shot_${i + 1}`);
    const label = String(shot.title || shot.label || shot.scene || `镜头 ${i + 1}`);

    timeline.clips.push(normalizeClip({
      id: `vid_${shotId}`,
      trackId: 'track_video_1',
      startSec: cursor,
      durationSec: dur,
      sourceInSec: 0,
      sourceOutSec: dur,
      label,
      shotId,
      sourceRef: String(shot.videoPath || shot.activeTakePath || shot.sourceRef || `shot:${shotId}`),
    }, timeline.clips.length));

    const voicePath = shot.voiceBinding?.audioPath || shot.audioPath || shot.voicePath || '';
    const hasDialogue = Boolean(shot.dialogue || shot.voiceBinding?.dialogue || voicePath);
    if (hasDialogue) {
      const voiceDur = round3(Math.max(MIN_CLIP_DURATION_SEC, Number(shot.voiceBinding?.durationSec ?? dur)));
      timeline.clips.push(normalizeClip({
        id: `vox_${shotId}`,
        trackId: 'track_voice_1',
        startSec: cursor,
        durationSec: Math.min(voiceDur, dur),
        sourceInSec: 0,
        sourceOutSec: Math.min(voiceDur, dur),
        label: shot.voiceBinding?.characterName
          ? `${shot.voiceBinding.characterName}: ${String(shot.dialogue || shot.voiceBinding?.dialogue || '配音').slice(0, 14)}`
          : `配音 ${i + 1}`,
        shotId,
        speaker: String(shot.voiceBinding?.characterName || shot.speaker || ''),
        emotion: String(shot.voiceBinding?.emotion || shot.emotion || ''),
        sourceRef: String(voicePath || `voice:${shotId}`),
      }, timeline.clips.length));
    }

    cursor = round3(cursor + dur);
  }

  if (episodeSpec.bgmPath || opts.bgmPath) {
    const totalDur = Math.max(cursor, 4);
    timeline.clips.push(normalizeClip({
      id: 'bgm_main',
      trackId: 'track_bgm_1',
      startSec: 0,
      durationSec: totalDur,
      sourceInSec: 0,
      sourceOutSec: totalDur,
      label: String(episodeSpec.bgmLabel || '主背景音乐 (BGM)'),
      sourceRef: String(episodeSpec.bgmPath || opts.bgmPath),
    }, timeline.clips.length));
  }

  const subClips = buildSubtitlesFromShots(shots, { trackId: 'track_sub_1' });
  timeline.clips.push(...subClips);
  return timeline;
}

export function buildTimelineExportPlan(timeline, opts = {}) {
  const norm = normalizeTimeline(timeline);
  const subtitleMode = ['none', 'soft', 'burn'].includes(String(opts.subtitleMode || 'soft').toLowerCase())
    ? String(opts.subtitleMode || 'soft').toLowerCase()
    : 'soft';
  const tracksById = new Map(norm.tracks.map((t) => [t.id, t]));
  const videoClips = norm.clips
    .filter((c) => tracksById.get(c.trackId)?.type === 'video' && !tracksById.get(c.trackId)?.muted && !c.muted)
    .sort((a, b) => a.startSec - b.startSec);
  const voiceClips = norm.clips
    .filter((c) => tracksById.get(c.trackId)?.type === 'voice' && !tracksById.get(c.trackId)?.muted && !c.muted)
    .sort((a, b) => a.startSec - b.startSec);
  const bgmClips = norm.clips
    .filter((c) => {
      const tp = tracksById.get(c.trackId)?.type;
      return (tp === 'bgm' || tp === 'sfx') && !tracksById.get(c.trackId)?.muted && !c.muted;
    })
    .sort((a, b) => a.startSec - b.startSec);
  const srt = generateSrtFromTimeline(norm);
  const hasSubtitles = srt.trim().length > 0;

  return {
    projectId: norm.projectId,
    aspectRatio: opts.aspectRatio || norm.aspectRatio || '9:16',
    fps: opts.fps || norm.fps || 24,
    totalDurationSec: getTimelineDurationSec(norm),
    subtitleMode: hasSubtitles ? subtitleMode : 'none',
    hasSubtitles,
    srtContent: srt,
    videoClips,
    voiceClips,
    bgmClips,
  };
}
