import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { assertSafeSegment, readJsonStrictSync } from './securityR2.mjs';

const DEFAULT_MIN_SEC = 4;
const DEFAULT_MAX_SEC = 8;

const MOTION_VERB_RE = /\b(run|runs|running|sprint|sprints|sprinting|jump|jumps|jumping|leap|leaps|walk|walks|walking|turn|turns|turning|spin|spins|spinning|wave|waves|waving|shout|shouts|shouting|whisper|whispers|whispering|cry|cries|crying|laugh|laughs|laughing|punch|punches|fight|fights|fighting|fall|falls|falling|chase|chases|chasing|pan|pans|panning|zoom|zooms|zooming|tilt|tilts|tilting|dolly|tracking|push in|pull out|slam|slams|grab|grabs|open|opens|close|closes|stare|stares|walk toward|walks toward)\b/gi;

function cleanStr(v) {
  return String(v ?? '').replace(/\s+/g, ' ').trim();
}

function round3(n) {
  return Math.round(Number(n) * 1000) / 1000;
}

function normalizeBeatItems(input) {
  if (!input) return [];
  if (Array.isArray(input)) {
    return input.map((item) => (typeof item === 'string' ? cleanStr(item) : item)).filter(Boolean);
  }
  if (typeof input === 'string') {
    const t = cleanStr(input);
    return t ? [t] : [];
  }
  return [];
}

function timelineFileFor(dataDir, projectId) {
  const pCheck = assertSafeSegment(String(projectId || ''));
  if (!pCheck.ok) return { ok: false, error: pCheck.error };
  const filePath = path.resolve(dataDir, 'projects', pCheck.value, 'timeline.json');
  return { ok: true, projectId: pCheck.value, filePath };
}

export function loadTimelineState(dataDir, projectId = 'default') {
  const loc = timelineFileFor(dataDir, projectId);
  if (!loc.ok) return { ok: false, status: 400, error: loc.error };
  if (!fs.existsSync(loc.filePath)) {
    return {
      ok: true,
      status: 200,
      projectId: loc.projectId,
      exists: false,
      timeline: null,
    };
  }
  try {
    const parsed = readJsonStrictSync(loc.filePath);
    return {
      ok: true,
      status: 200,
      projectId: loc.projectId,
      exists: true,
      timeline: parsed,
    };
  } catch (err) {
    return {
      ok: false,
      status: err.statusCode || 500,
      code: err.code || 'CORRUPT_JSON',
      projectId: loc.projectId,
      error: err.message,
      backupPath: err.backupPath,
    };
  }
}

export function saveTimelineState(dataDir, projectId, timeline) {
  const loc = timelineFileFor(dataDir, projectId);
  if (!loc.ok) return { ok: false, status: 400, error: loc.error };
  fs.mkdirSync(path.dirname(loc.filePath), { recursive: true });
  const tmp = `${loc.filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(timeline, null, 2), 'utf-8');
  fs.renameSync(tmp, loc.filePath);
  return { ok: true, status: 200, projectId: loc.projectId, path: loc.filePath, timeline };
}

function distributeItemsAcrossWindows(items, windowCount, windowBounds) {
  const buckets = Array.from({ length: windowCount }, () => []);
  if (!items.length || windowCount === 0) return buckets;

  for (let i = 0; i < items.length; i += 1) {
    const raw = items[i];
    if (raw && typeof raw === 'object' && Number.isFinite(Number(raw.atSec))) {
      const atSec = Number(raw.atSec);
      const idx = windowBounds.findIndex((w, wi) => atSec >= w.startSec && (atSec < w.endSec || wi === windowCount - 1));
      const target = idx >= 0 ? idx : Math.min(windowCount - 1, Math.max(0, Math.floor((atSec / Math.max(0.001, windowBounds[windowCount - 1].endSec)) * windowCount)));
      buckets[target].push(cleanStr(raw.text ?? raw.line ?? raw.label ?? ''));
    } else {
      const text = typeof raw === 'string' ? raw : cleanStr(raw?.text ?? raw?.line ?? raw?.label ?? '');
      if (!text) continue;
      // Spread evenly across windows by beat index so Window 1 never gets everything.
      const idx = items.length >= windowCount
        ? Math.min(windowCount - 1, Math.floor((i * windowCount) / items.length))
        : i % windowCount;
      buckets[idx].push(text);
    }
  }
  return buckets.map((b) => b.filter(Boolean));
}

/**
 * Splits a shot into native model duration windows and distributes beats locally across windows.
 */
export function sliceShotIntoWindows(shotSpec = {}, modelLimits = {}) {
  const totalDurationSec = Number(shotSpec.totalDurationSec ?? shotSpec.durationSec ?? 0);
  if (!Number.isFinite(totalDurationSec) || totalDurationSec <= 0) {
    return { ok: false, status: 400, error: 'INVALID_TOTAL_DURATION_SEC' };
  }

  const minSec = Math.max(1, Number(modelLimits.minSec ?? DEFAULT_MIN_SEC));
  const maxSec = Math.max(minSec, Number(modelLimits.maxSec ?? DEFAULT_MAX_SEC));
  const requestedOverlap = Number(modelLimits.overlapSec ?? shotSpec.overlapSec ?? 0);
  const overlapSec = Number.isFinite(requestedOverlap) && requestedOverlap > 0
    ? round3(Math.min(requestedOverlap, minSec * 0.4))
    : 0;

  let windowCount = Math.max(1, Math.ceil(totalDurationSec / maxSec));
  while (windowCount > 1 && totalDurationSec / windowCount < minSec && totalDurationSec / (windowCount - 1) <= maxSec) {
    windowCount -= 1;
  }

  const baseLen = totalDurationSec / windowCount;
  const windowBounds = [];
  let cursor = 0;
  for (let i = 0; i < windowCount; i += 1) {
    const startSec = round3(cursor);
    const endSec = i === windowCount - 1 ? round3(totalDurationSec) : round3(Math.min(totalDurationSec, cursor + baseLen));
    const durationSec = round3(endSec - startSec);
    windowBounds.push({ startSec, endSec, durationSec });
    cursor = endSec;
  }

  const actions = normalizeBeatItems(shotSpec.actions);
  const dialogue = normalizeBeatItems(shotSpec.dialogue);
  const camera = normalizeBeatItems(shotSpec.camera);
  const sfx = normalizeBeatItems(shotSpec.sfx);
  const ambience = normalizeBeatItems(shotSpec.ambience);

  const actionBuckets = distributeItemsAcrossWindows(actions, windowCount, windowBounds);
  const dialogueBuckets = distributeItemsAcrossWindows(dialogue, windowCount, windowBounds);
  const cameraBuckets = distributeItemsAcrossWindows(camera, windowCount, windowBounds);
  const sfxBuckets = distributeItemsAcrossWindows(sfx, windowCount, windowBounds);
  const ambienceBuckets = distributeItemsAcrossWindows(ambience, windowCount, windowBounds);

  const windows = windowBounds.map((w, idx) => ({
    windowIndex: idx,
    startSec: w.startSec,
    endSec: w.endSec,
    durationSec: w.durationSec,
    overlapSec: idx === 0 ? 0 : overlapSec,
    carryLastFrame: idx > 0,
    actions: actionBuckets[idx],
    dialogue: dialogueBuckets[idx],
    camera: cameraBuckets[idx],
    sfx: sfxBuckets[idx],
    ambience: ambienceBuckets[idx],
  }));

  return {
    ok: true,
    status: 200,
    shotId: cleanStr(shotSpec.shotId || shotSpec.id || 'shot_1'),
    totalDurationSec: round3(totalDurationSec),
    modelLimits: { minSec, maxSec, overlapSec },
    windowCount: windows.length,
    windows,
  };
}

function stripMotionClutter(text) {
  return cleanStr(
    cleanStr(text)
      .replace(MOTION_VERB_RE, '')
      .replace(/["'“”‘’][^"'“”‘’]*["'“”‘’]/g, '')
      .replace(/\s*[,;]+\s*[,;]+/g, ', ')
      .replace(/^[,;\s]+|[,;\s]+$/g, '')
      .replace(/\s{2,}/g, ' ')
  );
}

/**
 * Director 3-Pass Prompt Compiler:
 * - pass1_beats: structured screenplay beat & timing breakdown
 * - pass2_simpleAnchor: pure-visual identity/scene anchor prompt (no motion/action clutter)
 * - pass3_modelPolish: final model-dialect prompt with local beats, aspect ratio & (no subtitles)
 */
export function compileThreePassPrompt(input = {}) {
  const shotId = cleanStr(input.shotId || 'shot_1');
  const modelPreset = cleanStr(input.modelPreset || 'omni-flow-web');
  const aspectRatio = cleanStr(input.aspectRatio || '9:16');
  const includeNoSubtitles = input.includeNoSubtitles !== false;

  const anchorParts = [];
  if (input.characterAnchor) anchorParts.push(stripMotionClutter(input.characterAnchor));
  if (input.sceneAnchor) anchorParts.push(stripMotionClutter(input.sceneAnchor));
  if (Array.isArray(input.anchorTokens)) {
    for (const tok of input.anchorTokens) {
      const cleaned = stripMotionClutter(tok);
      if (cleaned) anchorParts.push(cleaned);
    }
  }
  const simpleAnchorText = cleanStr(anchorParts.filter(Boolean).join(', '));

  const windowData = input.window && typeof input.window === 'object'
    ? input.window
    : (sliceShotIntoWindows(input, input.modelLimits || {}).windows?.[0] || {
        windowIndex: 0,
        startSec: 0,
        endSec: Number(input.durationSec || 5),
        durationSec: Number(input.durationSec || 5),
        overlapSec: 0,
        carryLastFrame: false,
        actions: normalizeBeatItems(input.actions),
        dialogue: normalizeBeatItems(input.dialogue),
        camera: normalizeBeatItems(input.camera),
        sfx: normalizeBeatItems(input.sfx),
        ambience: normalizeBeatItems(input.ambience),
      });

  const pass1_beats = {
    shotId,
    windowIndex: Number(windowData.windowIndex ?? 0),
    startSec: round3(windowData.startSec ?? 0),
    endSec: round3(windowData.endSec ?? 0),
    durationSec: round3(windowData.durationSec ?? 0),
    carryLastFrame: Boolean(windowData.carryLastFrame),
    actions: normalizeBeatItems(windowData.actions),
    dialogue: normalizeBeatItems(windowData.dialogue),
    camera: normalizeBeatItems(windowData.camera),
    sfx: normalizeBeatItems(windowData.sfx),
    ambience: normalizeBeatItems(windowData.ambience),
  };

  const pass2_simpleAnchor = simpleAnchorText
    ? `${simpleAnchorText}, clean reference framing, neutral expression, consistent lighting`
    : 'clean visual reference anchor, neutral pose, consistent lighting';

  const polishSegments = [];
  if (simpleAnchorText) polishSegments.push(`LOCKED_ANCHOR: ${simpleAnchorText}`);
  if (pass1_beats.carryLastFrame) polishSegments.push('CONTINUE_FROM: previous window last sharp frame');
  if (pass1_beats.actions.length) polishSegments.push(`ACTION: ${pass1_beats.actions.join('; ')}`);
  if (pass1_beats.camera.length) polishSegments.push(`CAMERA: ${pass1_beats.camera.join('; ')}`);
  if (pass1_beats.dialogue.length) polishSegments.push(`DIALOGUE: ${pass1_beats.dialogue.join(' / ')}`);
  if (pass1_beats.sfx.length) polishSegments.push(`SFX: ${pass1_beats.sfx.join(', ')}`);
  if (pass1_beats.ambience.length) polishSegments.push(`AMBIENCE: ${pass1_beats.ambience.join(', ')}`);
  polishSegments.push(`MODEL: ${modelPreset}`);
  polishSegments.push(`ASPECT: ${aspectRatio}`);
  polishSegments.push(`DURATION: ${pass1_beats.durationSec}s`);
  if (includeNoSubtitles && !/\(\s*no\s+subtitles\s*\)/i.test(polishSegments.join(' | '))) {
    polishSegments.push('(no subtitles)');
  }

  const pass3_modelPolish = polishSegments.join(' | ');

  return {
    ok: true,
    status: 200,
    shotId,
    modelPreset,
    aspectRatio,
    pass1_beats,
    pass2_simpleAnchor,
    pass3_modelPolish,
  };
}

function findSectionForTime(sections, sec) {
  if (!Array.isArray(sections) || sections.length === 0) return null;
  for (const s of sections) {
    const start = Number(s?.startSec ?? 0);
    const end = Number(s?.endSec ?? Infinity);
    if (sec >= start && sec < end) return cleanStr(s.name || s.label || s.type || 'section');
  }
  return null;
}

/**
 * Snaps clip cut points to nearest BPM beat markers within toleranceSec.
 */
export function alignClipsToBeats(clips = [], beatSpec = {}) {
  if (!Array.isArray(clips)) {
    return { ok: false, status: 400, error: 'INVALID_CLIPS' };
  }
  const bpm = Number(beatSpec.bpm ?? 0);
  if (!Number.isFinite(bpm) || bpm <= 0) {
    return { ok: false, status: 400, error: 'INVALID_BPM' };
  }
  const offsetSec = Number.isFinite(Number(beatSpec.offsetSec)) ? Number(beatSpec.offsetSec) : 0;
  const beatIntervalSec = 60 / bpm;
  const toleranceSec = Number.isFinite(Number(beatSpec.toleranceSec))
    ? Math.max(0, Number(beatSpec.toleranceSec))
    : beatIntervalSec * 0.45;
  const sections = Array.isArray(beatSpec.sections) ? beatSpec.sections : [];

  function snap(t) {
    const raw = Math.max(0, Number(t) || 0);
    const nearestIdx = Math.max(0, Math.round((raw - offsetSec) / beatIntervalSec));
    const beatTime = round3(offsetSec + nearestIdx * beatIntervalSec);
    const delta = Math.abs(beatTime - raw);
    if (delta <= toleranceSec) {
      return { sec: beatTime, beatIndex: nearestIdx, snapped: true };
    }
    return { sec: round3(raw), beatIndex: nearestIdx, snapped: false };
  }

  const alignedClips = [];
  const beatMarkers = new Map();

  for (let i = 0; i < clips.length; i += 1) {
    const c = clips[i] || {};
    const s = snap(c.startSec ?? 0);
    const eRaw = c.endSec !== undefined ? Number(c.endSec) : Number(c.startSec ?? 0) + Number(c.durationSec ?? beatIntervalSec);
    const e = snap(Math.max(s.sec + 0.05, eRaw));
    const startSec = s.sec;
    const endSec = Math.max(round3(startSec + 0.05), e.sec);

    beatMarkers.set(s.beatIndex, { beatIndex: s.beatIndex, timeSec: startSec, section: findSectionForTime(sections, startSec) });
    beatMarkers.set(e.beatIndex, { beatIndex: e.beatIndex, timeSec: endSec, section: findSectionForTime(sections, endSec) });

    alignedClips.push({
      ...c,
      id: cleanStr(c.id || `clip_${i + 1}`),
      startSec,
      endSec,
      durationSec: round3(endSec - startSec),
      beatIndex: s.beatIndex,
      endBeatIndex: e.beatIndex,
      snappedStart: s.snapped,
      snappedEnd: e.snapped,
      section: findSectionForTime(sections, startSec),
    });
  }

  return {
    ok: true,
    status: 200,
    bpm,
    offsetSec: round3(offsetSec),
    beatIntervalSec: round3(beatIntervalSec),
    toleranceSec: round3(toleranceSec),
    clips: alignedClips,
    beatMarkers: [...beatMarkers.values()].sort((a, b) => a.beatIndex - b.beatIndex),
  };
}

function stableSortValue(val) {
  if (Array.isArray(val)) return val.map(stableSortValue);
  if (val && typeof val === 'object') {
    const out = {};
    for (const k of Object.keys(val).sort()) {
      out[k] = stableSortValue(val[k]);
    }
    return out;
  }
  return val;
}

/**
 * Builds a canonical deterministic Timeline JSON spec with SHA-256 checksum
 * and persists it atomically to DATA_DIR/projects/<projectId>/timeline.json.
 */
export function buildTimelineJson(dataDir, projectId = 'default', timelineInput = {}) {
  const loc = timelineFileFor(dataDir, projectId);
  if (!loc.ok) return { ok: false, status: 400, error: loc.error };

  const fps = Math.max(1, Math.round(Number(timelineInput.fps ?? 24)));
  const aspectRatio = cleanStr(timelineInput.aspectRatio || '9:16');
  const rawClips = Array.isArray(timelineInput.videoClips) ? timelineInput.videoClips : [];
  const aligned = timelineInput.beatSpec && Number(timelineInput.beatSpec.bpm) > 0
    ? alignClipsToBeats(rawClips, timelineInput.beatSpec)
    : null;
  const videoClips = (aligned && aligned.ok ? aligned.clips : rawClips).map((c, idx) => {
    const startSec = round3(Number(c.startSec ?? 0));
    const endSec = round3(Number(c.endSec !== undefined ? c.endSec : startSec + Number(c.durationSec ?? 0)));
    return {
      id: cleanStr(c.id || `clip_${idx + 1}`),
      shotId: cleanStr(c.shotId || c.id || `shot_${idx + 1}`),
      path: cleanStr(c.path || ''),
      startSec,
      endSec,
      durationSec: round3(Math.max(0, endSec - startSec)),
      beatIndex: Number.isInteger(c.beatIndex) ? c.beatIndex : null,
      section: c.section || null,
    };
  });

  const captionCues = (Array.isArray(timelineInput.captionCues) ? timelineInput.captionCues : []).map((cue, idx) => ({
    id: cleanStr(cue.id || `cue_${idx + 1}`),
    startSec: round3(Number(cue.startSec ?? 0)),
    endSec: round3(Number(cue.endSec ?? cue.startSec ?? 0)),
    text: cleanStr(cue.text || ''),
  }));

  const audioTrack = timelineInput.audioTrack && typeof timelineInput.audioTrack === 'object'
    ? {
        path: cleanStr(timelineInput.audioTrack.path || ''),
        bpm: Number(timelineInput.audioTrack.bpm ?? timelineInput.beatSpec?.bpm ?? 0) || null,
        offsetSec: round3(Number(timelineInput.audioTrack.offsetSec ?? timelineInput.beatSpec?.offsetSec ?? 0)),
        volume: Number.isFinite(Number(timelineInput.audioTrack.volume)) ? round3(Number(timelineInput.audioTrack.volume)) : 1,
      }
    : null;

  const maxClipEnd = videoClips.reduce((m, c) => Math.max(m, c.endSec), 0);
  const maxCueEnd = captionCues.reduce((m, c) => Math.max(m, c.endSec), 0);
  const totalDurationSec = round3(
    timelineInput.totalDurationSec !== undefined
      ? Math.max(0, Number(timelineInput.totalDurationSec))
      : Math.max(maxClipEnd, maxCueEnd)
  );

  const coreSpec = {
    version: '1.0',
    projectId: loc.projectId,
    fps,
    aspectRatio,
    audioTrack,
    videoClips,
    captionCues,
    totalDurationSec,
  };

  const canonical = JSON.stringify(stableSortValue(coreSpec));
  const checksum = crypto.createHash('sha256').update(canonical).digest('hex');

  const timeline = { ...coreSpec, checksum };
  const saved = saveTimelineState(dataDir, loc.projectId, timeline);
  if (!saved.ok) return saved;

  return {
    ok: true,
    status: 200,
    projectId: loc.projectId,
    path: saved.path,
    checksum,
    beatAligned: Boolean(aligned && aligned.ok),
    timeline,
  };
}

function probeBinary(binName) {
  try {
    const out = execFileSync(binName, ['-version'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf-8',
      timeout: 3000,
    });
    const firstLine = String(out || '').split(/\r?\n/)[0] || '';
    const verMatch = /version\s+([^\s]+)/i.exec(firstLine);
    return {
      available: true,
      source: 'system_path',
      command: binName,
      version: verMatch ? verMatch[1] : cleanStr(firstLine),
    };
  } catch {
    return {
      available: false,
      source: null,
      command: binName,
      version: null,
    };
  }
}

function probeStaticFallback(pkgName, exeName) {
  const candidates = [
    path.resolve('node_modules', pkgName, exeName),
    path.resolve('node_modules', pkgName, `${exeName}.exe`),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return { available: true, source: pkgName, path: p };
    }
  }
  return { available: false, source: null, path: null };
}

/**
 * Safely probes ffmpeg and ffprobe availability via execFileSync (zero shell strings).
 */
export function checkMediaToolchain() {
  const ffmpegSys = probeBinary('ffmpeg');
  const ffprobeSys = probeBinary('ffprobe');

  const ffmpegFallback = ffmpegSys.available ? null : probeStaticFallback('ffmpeg-static', 'ffmpeg');
  const ffprobeFallback = ffprobeSys.available ? null : probeStaticFallback('ffprobe-static', 'ffprobe');

  const ffmpeg = ffmpegSys.available
    ? ffmpegSys
    : { ...ffmpegSys, fallback: ffmpegFallback };
  const ffprobe = ffprobeSys.available
    ? ffprobeSys
    : { ...ffprobeSys, fallback: ffprobeFallback };

  const hints = [];
  if (!ffmpeg.available && !ffmpegFallback?.available) {
    hints.push('Install system ffmpeg or add optional ffmpeg-static package for zero-install bundling.');
  }
  if (!ffprobe.available && !ffprobeFallback?.available) {
    hints.push('Install system ffprobe or add optional ffprobe-static package for media duration probing.');
  }

  return {
    ok: true,
    status: 200,
    ready: Boolean((ffmpeg.available || ffmpegFallback?.available) && (ffprobe.available || ffprobeFallback?.available)),
    ffmpeg,
    ffprobe,
    hints,
  };
}

export function createTimelineMcpHandlers(dataDir) {
  return {
    timeline_slice_windows(params = {}) {
      return sliceShotIntoWindows(params.shotSpec || params, params.modelLimits || {});
    },
    timeline_three_pass_prompt(params = {}) {
      return compileThreePassPrompt(params);
    },
    timeline_build_json(params = {}) {
      return buildTimelineJson(dataDir, params.projectId || 'default', params.timeline || params);
    },
    timeline_check_toolchain() {
      return checkMediaToolchain();
    },
  };
}
