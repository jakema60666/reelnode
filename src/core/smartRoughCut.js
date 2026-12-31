/**
 * ReelNode: Deterministic Smart Rough Cut Core Engine (pure ESM, zero dependencies).
 *
 * Scope (deterministic half only):
 *  1. Auto silence / pause removal (FFmpeg silencedetect parser + RMS energy frames + padding)
 *  2. Dialogue-aligned shot trimming (exact timestamps or deterministic 4.0 CJK chars/sec estimate)
 *  3. Auto subtitle (S1) & BGM (A2) track placement (trim/loop, fade, ducking windows, loudnorm)
 *  4. Timeline application with immutable undo snapshot & restore
 *
 * Explicitly out of scope: fancy captions (花字), SFX auto-placement, B-Roll.
 */

import {
  MIN_CLIP_DURATION_SEC,
  clamp,
  round3,
  normalizeTimeline,
  normalizeTrack,
  normalizeClip,
  getTimelineDurationSec,
  generateSrtFromTimeline,
} from './timelineEditor.js';
import {
  CHINESE_CHARS_PER_SEC_NOMINAL,
  DIALOGUE_CUT_BUFFER_SEC,
  LATIN_WORD_TO_CJK_WEIGHT,
} from './segmentRules.js';

export const DEFAULT_ROUGH_CUT_PARAMS = Object.freeze({
  silenceThresholdDb: -32,
  minSilenceSec: 0.45,
  minKeepSpeechSec: 0.25,
  paddingMs: 80,
  charsPerSec: CHINESE_CHARS_PER_SEC_NOMINAL,
  dialogueBufferSec: DIALOGUE_CUT_BUFFER_SEC,
  clampToSource: true,
  autoSubtitles: true,
  bgmMode: 'auto', // 'auto' | 'trim' | 'loop'
  bgmPreset: 'light_suspense',
  fadeInSec: 0.8,
  fadeOutSec: 1.2,
  bgmVolume: 0.22,
  duckingEnabled: true,
  duckingDb: -10,
  loudnormEnabled: true,
  loudnormI: -16,
  loudnormTP: -1.5,
  loudnormLRA: 11,
});

export const BGM_PRESETS = Object.freeze([
  Object.freeze({
    id: 'light_suspense',
    label: '轻悬疑脉冲',
    mood: 'suspense',
    description: 'A 小调低频脉冲，适合悬疑/都市夜戏铺底',
    freqBase: 110.0,
    freqHarmonic: 164.81,
    freqPulse: 220.0,
    pulseHz: 2.0,
    lowpassHz: 780,
    defaultVolume: 0.22,
    durationSec: 12,
  }),
  Object.freeze({
    id: 'warm_narrative',
    label: '暖调叙事',
    mood: 'warm',
    description: 'C 大调柔缓和弦，适合情感/独白叙事铺底',
    freqBase: 130.81,
    freqHarmonic: 196.0,
    freqPulse: 261.63,
    pulseHz: 0.75,
    lowpassHz: 920,
    defaultVolume: 0.2,
    durationSec: 12,
  }),
  Object.freeze({
    id: 'tense_drive',
    label: '紧张推进',
    mood: 'tense',
    description: 'D 小调紧促律动，适合对峙/反转推进铺底',
    freqBase: 146.83,
    freqHarmonic: 174.61,
    freqPulse: 293.66,
    pulseHz: 3.2,
    lowpassHz: 1100,
    defaultVolume: 0.24,
    durationSec: 12,
  }),
]);

export function getBgmPresetById(presetId) {
  const key = String(presetId || '').trim().toLowerCase();
  return BGM_PRESETS.find((pr) => pr.id === key) || null;
}

export function resolveBgmPresetFromRef(sourceRef) {
  const raw = String(sourceRef || '').trim();
  if (!raw) return null;
  if (raw.startsWith('bgm:preset:')) {
    return getBgmPresetById(raw.slice('bgm:preset:'.length));
  }
  return getBgmPresetById(raw);
}

export function getActiveSubtitleAtTime(timeline, playheadSec = 0) {
  const t = Math.max(0, Number(playheadSec) || 0);
  const tracks = new Map(((timeline && timeline.tracks) || []).map((tr) => [tr.id, tr]));
  const clips = Array.isArray(timeline && timeline.clips) ? timeline.clips : [];
  const active = clips
    .filter((c) => {
      if (!c || c.muted) return false;
      const tr = tracks.get(c.trackId);
      if (!tr || tr.type !== 'subtitle' || tr.muted) return false;
      const s = Number(c.startSec) || 0;
      const d = Math.max(0, Number(c.durationSec) || 0);
      const txt = String(c.text !== undefined ? c.text : (c.label || '')).trim();
      return Boolean(txt) && t >= s - 1e-6 && t < s + d + 1e-6;
    })
    .sort((a, b) => (Number(a.startSec) || 0) - (Number(b.startSec) || 0));
  if (!active.length) return null;
  const hit = active[0];
  return {
    id: hit.id,
    text: String(hit.text !== undefined ? hit.text : (hit.label || '')).trim(),
    speaker: String(hit.speaker || ''),
    startSec: round3(hit.startSec),
    endSec: round3((Number(hit.startSec) || 0) + Math.max(0, Number(hit.durationSec) || 0)),
    durationSec: round3(Math.max(0, Number(hit.durationSec) || 0)),
  };
}

export function getBgmGainAtTime(bgmClipOrConfig, playheadSec = 0) {
  const cfg = (bgmClipOrConfig && bgmClipOrConfig.roughCutBgm)
    ? bgmClipOrConfig.roughCutBgm
    : (bgmClipOrConfig || {});
  const t = Math.max(0, Number(playheadSec) || 0);
  const totalDur = Math.max(
    MIN_CLIP_DURATION_SEC,
    Number(bgmClipOrConfig && bgmClipOrConfig.durationSec) || Number(cfg.totalDurationSec) || 12
  );
  const baseVolume = round3(clamp(cfg.volume ?? DEFAULT_ROUGH_CUT_PARAMS.bgmVolume, 0, 1));
  const fadeInSec = Math.max(0, Number(cfg.fadeInSec) || 0);
  const fadeOutSec = Math.max(0, Number(cfg.fadeOutSec) || 0);

  let fadeFactor = 1;
  if (fadeInSec > 0 && t < fadeInSec) {
    fadeFactor = Math.min(fadeFactor, clamp(t / fadeInSec, 0, 1));
  }
  const fadeOutStart = Math.max(0, totalDur - fadeOutSec);
  if (fadeOutSec > 0 && t > fadeOutStart) {
    fadeFactor = Math.min(fadeFactor, clamp((totalDur - t) / fadeOutSec, 0, 1));
  }

  const duckingEnabled = cfg.duckingEnabled !== false;
  const windows = Array.isArray(cfg.duckingWindows) ? cfg.duckingWindows : [];
  const isDucked = duckingEnabled && windows.some((w) => {
    const ws = Number(w.startSec) || 0;
    const we = Number(w.endSec) || 0;
    return we > ws && t >= ws - 1e-6 && t <= we + 1e-6;
  });
  const duckLinear = Number.isFinite(Number(cfg.duckingLinear))
    ? clamp(Number(cfg.duckingLinear), 0, 1)
    : dbToLinear(cfg.duckingDb ?? DEFAULT_ROUGH_CUT_PARAMS.duckingDb);
  const duckFactor = isDucked ? duckLinear : 1;
  const effectiveGain = round3(baseVolume * fadeFactor * duckFactor);

  return {
    baseVolume,
    fadeFactor: round3(fadeFactor),
    duckFactor: round3(duckFactor),
    isDucked,
    effectiveGain,
    dialogueGain: isDucked ? 1 : 0,
  };
}

export function normalizeRoughCutParams(raw = {}) {
  const bgmModeRaw = String(raw.bgmMode || DEFAULT_ROUGH_CUT_PARAMS.bgmMode).toLowerCase();
  const bgmMode = ['auto', 'trim', 'loop'].includes(bgmModeRaw) ? bgmModeRaw : 'auto';
  return {
    silenceThresholdDb: round3(clamp(raw.silenceThresholdDb ?? DEFAULT_ROUGH_CUT_PARAMS.silenceThresholdDb, -80, -1)),
    minSilenceSec: round3(clamp(raw.minSilenceSec ?? DEFAULT_ROUGH_CUT_PARAMS.minSilenceSec, 0.05, 10)),
    minKeepSpeechSec: round3(clamp(raw.minKeepSpeechSec ?? DEFAULT_ROUGH_CUT_PARAMS.minKeepSpeechSec, 0.05, 10)),
    paddingMs: Math.round(clamp(raw.paddingMs ?? DEFAULT_ROUGH_CUT_PARAMS.paddingMs, 0, 1000)),
    charsPerSec: round3(clamp(raw.charsPerSec ?? DEFAULT_ROUGH_CUT_PARAMS.charsPerSec, 1.5, 10)),
    dialogueBufferSec: round3(clamp(raw.dialogueBufferSec ?? DEFAULT_ROUGH_CUT_PARAMS.dialogueBufferSec, 0, 5)),
    clampToSource: raw.clampToSource !== false,
    autoSubtitles: raw.autoSubtitles !== false,
    bgmMode,
    bgmPreset: getBgmPresetById(raw.bgmPreset)?.id || DEFAULT_ROUGH_CUT_PARAMS.bgmPreset,
    fadeInSec: round3(clamp(raw.fadeInSec ?? DEFAULT_ROUGH_CUT_PARAMS.fadeInSec, 0, 10)),
    fadeOutSec: round3(clamp(raw.fadeOutSec ?? DEFAULT_ROUGH_CUT_PARAMS.fadeOutSec, 0, 10)),
    bgmVolume: round3(clamp(raw.bgmVolume ?? DEFAULT_ROUGH_CUT_PARAMS.bgmVolume, 0, 2)),
    duckingEnabled: raw.duckingEnabled !== false,
    duckingDb: round3(clamp(raw.duckingDb ?? DEFAULT_ROUGH_CUT_PARAMS.duckingDb, -30, 0)),
    loudnormEnabled: raw.loudnormEnabled !== false,
    loudnormI: round3(clamp(raw.loudnormI ?? DEFAULT_ROUGH_CUT_PARAMS.loudnormI, -30, -5)),
    loudnormTP: round3(clamp(raw.loudnormTP ?? DEFAULT_ROUGH_CUT_PARAMS.loudnormTP, -9, 0)),
    loudnormLRA: round3(clamp(raw.loudnormLRA ?? DEFAULT_ROUGH_CUT_PARAMS.loudnormLRA, 1, 20)),
  };
}

export function dbToLinear(db) {
  const n = Number(db);
  if (!Number.isFinite(n)) return 1;
  return round3(Math.pow(10, n / 20));
}

export function linearToDb(rms) {
  const n = Number(rms);
  if (!Number.isFinite(n) || n <= 1e-8) return -120;
  return round3(20 * Math.log10(n));
}

/**
 * Parse FFmpeg `silencedetect` stderr log lines into normalized silence intervals.
 */
export function parseFfmpegSilenceDetect(stderrText = '', totalDurationSec = null) {
  const text = String(stderrText || '');
  const intervals = [];
  let openStart = null;

  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const startMatch = /silence_start:\s*(-?\d+(?:\.\d+)?)/.exec(line);
    if (startMatch) {
      const s = Math.max(0, Number(startMatch[1]));
      if (Number.isFinite(s)) openStart = round3(s);
      continue;
    }
    const endMatch = /silence_end:\s*(-?\d+(?:\.\d+)?)(?:\s*\|\s*silence_duration:\s*(-?\d+(?:\.\d+)?))?/.exec(line);
    if (endMatch) {
      const endSec = Math.max(0, Number(endMatch[1]));
      const durFromLog = endMatch[2] !== undefined ? Number(endMatch[2]) : NaN;
      const startSec = openStart !== null
        ? openStart
        : (Number.isFinite(durFromLog) ? Math.max(0, endSec - durFromLog) : endSec);
      openStart = null;
      if (Number.isFinite(endSec) && endSec > startSec) {
        intervals.push({
          startSec: round3(startSec),
          endSec: round3(endSec),
          durationSec: round3(endSec - startSec),
          source: 'ffmpeg_silencedetect',
        });
      }
    }
  }

  if (openStart !== null && Number.isFinite(Number(totalDurationSec)) && Number(totalDurationSec) > openStart) {
    const endSec = round3(Number(totalDurationSec));
    intervals.push({
      startSec: openStart,
      endSec,
      durationSec: round3(endSec - openStart),
      source: 'ffmpeg_silencedetect',
    });
  }

  return mergeIntervals(intervals);
}

/**
 * Pure deterministic silence detector operating on RMS/energy or dB frame arrays.
 * Accepts:
 *  - number[] (linear RMS amplitudes 0..1)
 *  - Array<{ startSec, endSec, rms?, db? }>
 *  - Array<{ timeSec, rms?, db? }>
 */
export function detectSilenceFromRmsFrames(frames = [], opts = {}) {
  const params = normalizeRoughCutParams(opts);
  const frameDurationSec = Math.max(0.01, Number(opts.frameDurationSec) || 0.05);
  const thresholdDb = params.silenceThresholdDb;
  const minSilenceSec = params.minSilenceSec;

  if (!Array.isArray(frames) || frames.length === 0) return [];

  const normFrames = frames.map((item, idx) => {
    if (typeof item === 'number') {
      return {
        startSec: round3(idx * frameDurationSec),
        endSec: round3((idx + 1) * frameDurationSec),
        db: linearToDb(item),
      };
    }
    const startSec = Number.isFinite(Number(item?.startSec))
      ? Number(item.startSec)
      : (Number.isFinite(Number(item?.timeSec)) ? Number(item.timeSec) : idx * frameDurationSec);
    const endSec = Number.isFinite(Number(item?.endSec))
      ? Number(item.endSec)
      : startSec + frameDurationSec;
    const db = Number.isFinite(Number(item?.db))
      ? Number(item.db)
      : linearToDb(item?.rms ?? item?.energy ?? 0);
    return {
      startSec: round3(Math.max(0, startSec)),
      endSec: round3(Math.max(startSec, endSec)),
      db,
    };
  });

  const rawSilences = [];
  let silStart = null;
  let silEnd = null;

  for (const f of normFrames) {
    if (f.db <= thresholdDb) {
      if (silStart === null) silStart = f.startSec;
      silEnd = f.endSec;
    } else if (silStart !== null) {
      const dur = round3(silEnd - silStart);
      if (dur >= minSilenceSec - 1e-6) {
        rawSilences.push({
          startSec: round3(silStart),
          endSec: round3(silEnd),
          durationSec: dur,
          source: 'rms_frames',
        });
      }
      silStart = null;
      silEnd = null;
    }
  }

  if (silStart !== null && silEnd !== null) {
    const dur = round3(silEnd - silStart);
    if (dur >= minSilenceSec - 1e-6) {
      rawSilences.push({
        startSec: round3(silStart),
        endSec: round3(silEnd),
        durationSec: dur,
        source: 'rms_frames',
      });
    }
  }

  return mergeIntervals(rawSilences);
}

export function mergeIntervals(intervals = []) {
  const sorted = (Array.isArray(intervals) ? intervals : [])
    .map((it) => ({
      startSec: round3(Math.max(0, Number(it?.startSec ?? it?.start ?? 0))),
      endSec: round3(Math.max(0, Number(it?.endSec ?? it?.end ?? 0))),
      ...(it?.source ? { source: String(it.source) } : {}),
    }))
    .filter((it) => it.endSec > it.startSec)
    .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);

  const merged = [];
  for (const cur of sorted) {
    const prev = merged[merged.length - 1];
    if (prev && cur.startSec <= prev.endSec + 1e-6) {
      prev.endSec = round3(Math.max(prev.endSec, cur.endSec));
      prev.durationSec = round3(prev.endSec - prev.startSec);
    } else {
      merged.push({
        ...cur,
        durationSec: round3(cur.endSec - cur.startSec),
      });
    }
  }
  return merged;
}

/**
 * Compute silence cut ranges & speech keep ranges while preserving natural breath padding
 * and filtering out too-short speech blips.
 */
export function computeRoughCutRanges(opts = {}) {
  const params = normalizeRoughCutParams(opts);
  const paddingSec = round3(params.paddingMs / 1000);
  const warnings = [];

  let detectedSilences = [];
  if (Array.isArray(opts.silenceIntervals) && opts.silenceIntervals.length > 0) {
    detectedSilences = mergeIntervals(
      opts.silenceIntervals.map((it) => ({
        startSec: it.startSec ?? it.start ?? 0,
        endSec: it.endSec ?? it.end ?? 0,
        source: it.source || 'provided_intervals',
      }))
    );
  } else if (Array.isArray(opts.rmsFrames) && opts.rmsFrames.length > 0) {
    detectedSilences = detectSilenceFromRmsFrames(opts.rmsFrames, {
      ...params,
      frameDurationSec: opts.frameDurationSec,
    });
  }

  let totalDurationSec = Number(opts.durationSec ?? opts.totalDurationSec);
  if (!Number.isFinite(totalDurationSec) || totalDurationSec <= 0) {
    if (Array.isArray(opts.rmsFrames) && opts.rmsFrames.length > 0) {
      const fd = Math.max(0.01, Number(opts.frameDurationSec) || 0.05);
      const last = opts.rmsFrames[opts.rmsFrames.length - 1];
      totalDurationSec = typeof last === 'number'
        ? opts.rmsFrames.length * fd
        : Number(last?.endSec ?? ((opts.rmsFrames.length) * fd));
    } else if (detectedSilences.length > 0) {
      totalDurationSec = detectedSilences[detectedSilences.length - 1].endSec;
    } else {
      totalDurationSec = 0;
    }
  }
  totalDurationSec = round3(Math.max(0, totalDurationSec));

  if (totalDurationSec <= 0) {
    return {
      ok: true,
      params,
      totalDurationSec: 0,
      trimmedDurationSec: 0,
      savedSec: 0,
      savedRatio: 0,
      detectedSilences: [],
      cutRanges: [],
      keepRanges: [],
      warnings: ['输入时长为 0，未执行去停顿裁剪。'],
    };
  }

  // Filter silences shorter than minSilenceSec, then shrink each cut range by paddingSec
  // so leading/trailing natural breath before/after speech is protected.
  const clampedSilences = detectedSilences
    .map((s) => ({
      startSec: round3(clamp(s.startSec, 0, totalDurationSec)),
      endSec: round3(clamp(s.endSec, 0, totalDurationSec)),
      source: s.source || 'silence',
    }))
    .filter((s) => (s.endSec - s.startSec) >= params.minSilenceSec - 1e-6);

  const cutRanges = [];
  for (const sil of clampedSilences) {
    const isLeading = sil.startSec <= 0.001;
    const isTrailing = sil.endSec >= totalDurationSec - 0.001;
    const cutStart = round3(isLeading ? sil.startSec : sil.startSec + paddingSec);
    const cutEnd = round3(isTrailing ? sil.endSec : sil.endSec - paddingSec);
    if (cutEnd - cutStart >= 0.02) {
      cutRanges.push({
        startSec: cutStart,
        endSec: cutEnd,
        durationSec: round3(cutEnd - cutStart),
        reason: isLeading ? 'leading_silence' : (isTrailing ? 'trailing_silence' : 'internal_pause'),
      });
    }
  }

  // Derive keep ranges as complement of cutRanges
  let rawKeep = [];
  let cursor = 0;
  for (const cut of mergeIntervals(cutRanges)) {
    if (cut.startSec > cursor + 1e-6) {
      rawKeep.push({ startSec: round3(cursor), endSec: round3(cut.startSec) });
    }
    cursor = Math.max(cursor, cut.endSec);
  }
  if (cursor < totalDurationSec - 1e-6) {
    rawKeep.push({ startSec: round3(cursor), endSec: totalDurationSec });
  }

  // Drop micro speech segments shorter than minKeepSpeechSec unless doing so removes everything
  const filteredKeep = rawKeep.filter((k) => (k.endSec - k.startSec) >= params.minKeepSpeechSec - 1e-6);
  let keepRanges;
  if (filteredKeep.length > 0) {
    if (filteredKeep.length < rawKeep.length) {
      warnings.push(`已过滤 ${rawKeep.length - filteredKeep.length} 段短于 ${params.minKeepSpeechSec}s 的碎音片段。`);
    }
    keepRanges = filteredKeep.map((k, idx) => ({
      index: idx,
      sourceInSec: round3(k.startSec),
      sourceOutSec: round3(k.endSec),
      durationSec: round3(k.endSec - k.startSec),
    }));
  } else {
    warnings.push('全部片段均短于最短保留阈值，已回退保留完整片段以防剪空。');
    keepRanges = [{
      index: 0,
      sourceInSec: 0,
      sourceOutSec: totalDurationSec,
      durationSec: totalDurationSec,
    }];
  }

  // Recompute final timeline placements & effective cutRanges (consistent with keepRanges)
  const finalCuts = [];
  let c = 0;
  for (const k of keepRanges) {
    if (k.sourceInSec > c + 0.001) {
      finalCuts.push({
        startSec: round3(c),
        endSec: round3(k.sourceInSec),
        durationSec: round3(k.sourceInSec - c),
      });
    }
    c = k.sourceOutSec;
  }
  if (c < totalDurationSec - 0.001) {
    finalCuts.push({
      startSec: round3(c),
      endSec: totalDurationSec,
      durationSec: round3(totalDurationSec - c),
    });
  }

  let outCursor = 0;
  const placedKeep = keepRanges.map((k) => {
    const startSec = round3(outCursor);
    outCursor = round3(outCursor + k.durationSec);
    return {
      ...k,
      startSec,
      endSec: outCursor,
    };
  });

  const trimmedDurationSec = round3(outCursor);
  const savedSec = round3(Math.max(0, totalDurationSec - trimmedDurationSec));
  const savedRatio = totalDurationSec > 0 ? round3(savedSec / totalDurationSec) : 0;

  return {
    ok: true,
    params,
    totalDurationSec,
    trimmedDurationSec,
    savedSec,
    savedRatio,
    detectedSilences: clampedSilences,
    cutRanges: finalCuts,
    keepRanges: placedKeep,
    warnings,
  };
}

/**
 * Count CJK characters and space-delimited Latin/number words.
 * Aligned with ReelNode's existing 4.0 CJK chars/sec pacing rule in episodeSpec.mjs & minimaxH3Adapter.mjs.
 */
export function countDialogueUnits(text = '') {
  const clean = String(text || '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\[\[?\s*停顿(?:\s*[：:]\s*[^\]]+)?\s*\]?\]/g, '')
    .replace(/\{\{\s*气息\s*[：:]\s*[^}]+\s*\}\}/g, '')
    .trim();
  const cjkMatches = clean.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || [];
  const nonCjk = clean
    .replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, ' ')
    .replace(/[，。！？；：、“”‘’（）()\[\]{}.,!?;:'"…—-]/g, ' ')
    .trim();
  const latinWords = nonCjk ? nonCjk.split(/\s+/).filter(Boolean) : [];
  return {
    cjkChars: cjkMatches.length,
    latinWords: latinWords.length,
    // Unified English/digit token weight from segmentRules.js
    effectiveChars: round3(cjkMatches.length + latinWords.length * LATIN_WORD_TO_CJK_WEIGHT),
    cleanText: clean,
  };
}

/**
 * Deterministic dialogue duration estimation aligned with repo's 4.0 chars/sec rule.
 */
export function estimateDialogueDurationSec(text = '', opts = {}) {
  const params = normalizeRoughCutParams(opts);
  const { cjkChars, latinWords, effectiveChars, cleanText } = countDialogueUnits(text);
  if (!cleanText) {
    return {
      durationSec: 0,
      timingSource: 'estimated',
      cjkChars: 0,
      latinWords: 0,
      effectiveChars: 0,
      charsPerSec: params.charsPerSec,
      bufferSec: params.dialogueBufferSec,
    };
  }
  const speechSec = effectiveChars / params.charsPerSec;
  const durationSec = round3(Math.max(MIN_CLIP_DURATION_SEC, speechSec + params.dialogueBufferSec));
  return {
    durationSec,
    timingSource: 'estimated',
    cjkChars,
    latinWords,
    effectiveChars,
    charsPerSec: params.charsPerSec,
    bufferSec: params.dialogueBufferSec,
  };
}

function extractShotDialogueLines(shot = {}, shotIdx = 0) {
  const shotId = String(shot.id || shot.shotId || `shot_${shotIdx + 1}`);
  const defaultSpeaker = String(shot.speaker || shot.character || shot.voiceBinding?.characterName || '');
  const defaultEmotion = String(shot.emotion || shot.voiceBinding?.emotion || '');
  const defaultAudio = String(shot.voiceBinding?.audioPath || shot.voiceAudioUrl || shot.audioPath || shot.voicePath || '');

  if (Array.isArray(shot.lines) && shot.lines.length > 0) {
    return shot.lines
      .filter((l) => l && String(l.text ?? l.dialogue ?? l.line ?? '').trim().length > 0)
      .map((l, li) => ({
        id: String(l.id || `${shotId}_line_${li + 1}`),
        shotId,
        text: String(l.text ?? l.dialogue ?? l.line ?? '').trim(),
        speaker: String(l.speaker ?? l.character ?? defaultSpeaker),
        emotion: String(l.emotion ?? defaultEmotion),
        audioPath: String(l.audioPath ?? l.voiceAudioUrl ?? defaultAudio),
        startSec: l.startSec !== undefined && l.startSec !== null && l.startSec !== '' ? Number(l.startSec) : null,
        endSec: l.endSec !== undefined && l.endSec !== null && l.endSec !== '' ? Number(l.endSec) : null,
        durationSec: l.durationSec !== undefined && l.durationSec !== null && l.durationSec !== '' ? Number(l.durationSec) : null,
      }));
  }

  const singleText = String(
    shot.dialogue ?? shot.line ?? shot.subtitle ?? shot.voiceBinding?.dialogue ?? shot.narration ?? ''
  ).trim();
  if (!singleText) return [];

  const startVal = shot.dialogueStartSec ?? shot.voiceBinding?.startSec ?? null;
  const endVal = shot.dialogueEndSec ?? shot.voiceBinding?.endSec ?? null;
  const durVal = shot.voiceDurationSec ?? shot.voiceBinding?.durationSec ?? null;

  return [{
    id: `${shotId}_line_1`,
    shotId,
    text: singleText,
    speaker: defaultSpeaker,
    emotion: defaultEmotion,
    audioPath: defaultAudio,
    startSec: startVal !== null && startVal !== undefined && startVal !== '' ? Number(startVal) : null,
    endSec: endVal !== null && endVal !== undefined && endVal !== '' ? Number(endVal) : null,
    durationSec: durVal !== null && durVal !== undefined && durVal !== '' ? Number(durVal) : null,
  }];
}

/**
 * Dialogue-aligned shot trimming & deterministic ripple packing.
 */
export function alignShotsToDialogue(shots = [], opts = {}) {
  const params = normalizeRoughCutParams(opts);
  const warnings = [];
  const conflictsResolved = [];
  const alignedShots = [];
  const alignedLines = [];

  let timelineCursor = 0;
  let timestampCount = 0;
  let estimatedCount = 0;

  for (let i = 0; i < shots.length; i += 1) {
    const shot = shots[i] || {};
    const shotId = String(shot.id || shot.shotId || `shot_${i + 1}`);
    const label = String(shot.title || shot.label || shot.scene || `镜头 ${i + 1}`);
    const sourceRef = String(shot.videoPath || shot.activeTakePath || shot.sourceRef || `shot:${shotId}`);
    const origDur = round3(Math.max(MIN_CLIP_DURATION_SEC, Number(shot.durationSec ?? shot.targetDurationSec ?? shot.duration ?? 4)));
    const sourceMaxDur = round3(Math.max(origDur, Number(shot.sourceMaxDurationSec ?? shot.probedDurationSec ?? origDur)));
    const rawLines = extractShotDialogueLines(shot, i);

    const shotSilenceRes = (Array.isArray(shot.silenceIntervals) && shot.silenceIntervals.length > 0) ||
      (Array.isArray(shot.rmsFrames) && shot.rmsFrames.length > 0)
      ? computeRoughCutRanges({
          ...params,
          durationSec: sourceMaxDur,
          silenceIntervals: shot.silenceIntervals,
          rmsFrames: shot.rmsFrames,
          frameDurationSec: shot.frameDurationSec,
        })
      : null;

    if (shotSilenceRes && shotSilenceRes.warnings.length) {
      warnings.push(...shotSilenceRes.warnings.map((w) => `[${shotId}] ${w}`));
    }

    // Resolve each dialogue line inside the shot's local coordinate system [0, sourceMaxDur]
    const localLines = rawLines.map((line, li) => {
      const hasStart = Number.isFinite(line.startSec) && line.startSec >= 0;
      const hasEnd = Number.isFinite(line.endSec) && line.endSec > (hasStart ? line.startSec : 0);
      const hasDur = Number.isFinite(line.durationSec) && line.durationSec > 0;

      if (hasStart && hasEnd) {
        timestampCount += 1;
        return {
          ...line,
          localStart: round3(line.startSec),
          localEnd: round3(line.endSec),
          durationSec: round3(Math.max(MIN_CLIP_DURATION_SEC, line.endSec - line.startSec)),
          timingSource: 'timestamp',
          inputIndex: li,
        };
      }
      if (hasStart && hasDur) {
        timestampCount += 1;
        return {
          ...line,
          localStart: round3(line.startSec),
          localEnd: round3(line.startSec + line.durationSec),
          durationSec: round3(Math.max(MIN_CLIP_DURATION_SEC, line.durationSec)),
          timingSource: 'timestamp',
          inputIndex: li,
        };
      }
      if (hasDur) {
        timestampCount += 1;
        return {
          ...line,
          localStart: null,
          localEnd: null,
          durationSec: round3(Math.max(MIN_CLIP_DURATION_SEC, line.durationSec)),
          timingSource: 'timestamp',
          inputIndex: li,
        };
      }

      const est = estimateDialogueDurationSec(line.text, params);
      estimatedCount += 1;
      return {
        ...line,
        localStart: null,
        localEnd: null,
        durationSec: est.durationSec,
        timingSource: 'estimated',
        estimateMeta: est,
        inputIndex: li,
      };
    });

    // Sort: explicit timestamps first by localStart, then remaining by input order
    localLines.sort((a, b) => {
      const aHas = a.localStart !== null;
      const bHas = b.localStart !== null;
      if (aHas && bHas) return a.localStart - b.localStart || a.inputIndex - b.inputIndex;
      if (aHas !== bHas) return aHas ? -1 : 1;
      return a.inputIndex - b.inputIndex;
    });

    // Deterministic intra-shot conflict/overlap resolution (shift forward sequentially)
    let lineCursor = 0;
    const resolvedLines = [];
    for (const ln of localLines) {
      let s = ln.localStart !== null ? ln.localStart : lineCursor;
      let d = ln.durationSec;

      if (s < lineCursor - 0.001) {
        const shiftSec = round3(lineCursor - s);
        conflictsResolved.push({
          type: 'line_overlap_shifted',
          shotId,
          lineId: ln.id,
          originalStartSec: s,
          resolvedStartSec: round3(lineCursor),
          shiftSec,
          detail: `镜头 ${shotId} 台词「${ln.text.slice(0, 12)}」重叠，已顺延 +${shiftSec}s`,
        });
        s = round3(lineCursor);
      }

      let e = round3(s + d);
      if (params.clampToSource && e > sourceMaxDur + 0.001) {
        const origE = e;
        if (s >= sourceMaxDur - MIN_CLIP_DURATION_SEC) {
          s = round3(Math.max(0, sourceMaxDur - MIN_CLIP_DURATION_SEC));
        }
        e = sourceMaxDur;
        d = round3(Math.max(MIN_CLIP_DURATION_SEC, e - s));
        conflictsResolved.push({
          type: 'line_clamped_to_source',
          shotId,
          lineId: ln.id,
          originalEndSec: origE,
          clampedEndSec: e,
          detail: `镜头 ${shotId} 台词「${ln.text.slice(0, 12)}」超出源时长 ${sourceMaxDur}s，已钳制`,
        });
        warnings.push(`镜头 ${shotId} 台词超出源镜头时长 (${origE}s > ${sourceMaxDur}s)，已钳制至 ${e}s。`);
      }

      lineCursor = e;
      resolvedLines.push({
        ...ln,
        localStart: round3(s),
        localEnd: round3(e),
        durationSec: round3(d),
      });
    }

    // Determine trimmed shot window [sourceInSec, sourceOutSec]
    let sourceInSec = 0;
    let sourceOutSec = origDur;
    let shotTimingSource = 'source_duration';
    const paddingSec = round3(params.paddingMs / 1000);

    if (resolvedLines.length > 0) {
      const firstLineStart = resolvedLines[0].localStart;
      const lastLineEnd = resolvedLines[resolvedLines.length - 1].localEnd;
      const allTimestamp = resolvedLines.every((l) => l.timingSource === 'timestamp');
      shotTimingSource = allTimestamp ? 'timestamp' : (resolvedLines.some((l) => l.timingSource === 'timestamp') ? 'mixed' : 'estimated');

      // Trim excessive silence before first line / after last line while keeping breath padding
      sourceInSec = round3(Math.max(0, firstLineStart - paddingSec));
      sourceOutSec = round3(Math.min(sourceMaxDur, Math.max(sourceInSec + MIN_CLIP_DURATION_SEC, lastLineEnd + paddingSec)));

      // If silence detection found tighter leading/trailing speech bounds, tighten conservatively
      if (shotSilenceRes && shotSilenceRes.keepRanges.length > 0) {
        const silIn = shotSilenceRes.keepRanges[0].sourceInSec;
        const silOut = shotSilenceRes.keepRanges[shotSilenceRes.keepRanges.length - 1].sourceOutSec;
        if (silOut > silIn + MIN_CLIP_DURATION_SEC) {
          sourceInSec = round3(Math.max(sourceInSec, silIn));
          sourceOutSec = round3(Math.min(sourceOutSec, silOut));
        }
      }
    } else if (shotSilenceRes && shotSilenceRes.keepRanges.length > 0) {
      sourceInSec = shotSilenceRes.keepRanges[0].sourceInSec;
      sourceOutSec = shotSilenceRes.keepRanges[shotSilenceRes.keepRanges.length - 1].sourceOutSec;
      shotTimingSource = 'silence_detect';
    }

    const trimmedDur = round3(Math.max(MIN_CLIP_DURATION_SEC, sourceOutSec - sourceInSec));
    const shotStartSec = round3(timelineCursor);
    const shotEndSec = round3(shotStartSec + trimmedDur);

    alignedShots.push({
      shotId,
      label,
      sourceRef,
      startSec: shotStartSec,
      endSec: shotEndSec,
      durationSec: trimmedDur,
      sourceInSec,
      sourceOutSec,
      originalDurationSec: origDur,
      sourceMaxDurationSec: sourceMaxDur,
      savedSec: round3(Math.max(0, origDur - trimmedDur)),
      timingSource: shotTimingSource,
      silenceCutRanges: shotSilenceRes ? shotSilenceRes.cutRanges : [],
    });

    for (const ln of resolvedLines) {
      const tlStart = round3(clamp(shotStartSec + (ln.localStart - sourceInSec), shotStartSec, shotEndSec));
      const rawTlEnd = round3(shotStartSec + (ln.localEnd - sourceInSec));
      const tlEnd = round3(clamp(rawTlEnd, Math.min(shotEndSec, tlStart + MIN_CLIP_DURATION_SEC), shotEndSec));
      const tlDur = round3(Math.max(MIN_CLIP_DURATION_SEC, tlEnd - tlStart));
      alignedLines.push({
        id: ln.id,
        shotId,
        text: ln.text,
        speaker: ln.speaker,
        emotion: ln.emotion,
        audioPath: ln.audioPath,
        startSec: tlStart,
        endSec: round3(tlStart + tlDur),
        durationSec: tlDur,
        sourceInSec: round3(Math.max(0, ln.localStart)),
        sourceOutSec: round3(Math.max(ln.localStart + MIN_CLIP_DURATION_SEC, ln.localEnd)),
        timingSource: ln.timingSource,
      });
    }

    timelineCursor = shotEndSec;
  }

  return {
    alignedShots,
    alignedLines,
    totalDurationSec: round3(timelineCursor),
    warnings,
    conflictsResolved,
    timingSummary: {
      timestampCount,
      estimatedCount,
    },
  };
}

/**
 * Create S1 subtitle clips strictly aligned to trimmed/rippled dialogue lines.
 */
export function buildAlignedSubtitleClips(alignedLines = [], opts = {}) {
  const trackId = String(opts.trackId || 'track_sub_1');
  const maxDur = Number.isFinite(Number(opts.maxDurationSec)) && Number(opts.maxDurationSec) > 0
    ? round3(Number(opts.maxDurationSec))
    : null;
  return alignedLines
    .filter((l) => l && String(l.text || '').trim().length > 0)
    .map((l, idx) => {
      let startSec = round3(Math.max(0, Number(l.startSec) || 0));
      let dur = round3(Math.max(MIN_CLIP_DURATION_SEC, Number(l.durationSec) || MIN_CLIP_DURATION_SEC));
      if (maxDur !== null) {
        if (startSec >= maxDur) {
          startSec = round3(Math.max(0, maxDur - MIN_CLIP_DURATION_SEC));
        }
        if (startSec + dur > maxDur) {
          dur = round3(Math.max(MIN_CLIP_DURATION_SEC, maxDur - startSec));
        }
      }
      return { raw: l, idx, startSec, dur };
    })
    .sort((a, b) => a.startSec - b.startSec || a.idx - b.idx)
    .map(({ raw: l, idx, startSec, dur }) =>
      normalizeClip({
        id: `sub_${l.id || idx + 1}`,
        trackId,
        startSec,
        durationSec: dur,
        sourceInSec: 0,
        sourceOutSec: dur,
        label: l.text,
        text: l.text,
        speaker: l.speaker || '',
        emotion: l.emotion || '',
        shotId: l.shotId || '',
        sourceRef: `shot:${l.shotId || idx + 1}`,
        timingSource: l.timingSource || 'estimated',
      }, idx)
    );
}

/**
 * Build an A2 BGM clip automatically fitted to the rough-cut timeline duration
 * with fade-in/fade-out, volume, voice ducking windows, and loudnorm settings.
 */
export function buildAutoBgmClip(opts = {}) {
  const params = normalizeRoughCutParams(opts);
  const totalDurationSec = round3(Math.max(MIN_CLIP_DURATION_SEC, Number(opts.totalDurationSec) || 0));
  const sourceDurationSec = Number.isFinite(Number(opts.bgmDurationSec)) && Number(opts.bgmDurationSec) > 0
    ? round3(Number(opts.bgmDurationSec))
    : null;
  const presetObj = opts.bgmPath ? null : (getBgmPresetById(opts.bgmPreset || params.bgmPreset) || resolveBgmPresetFromRef(opts.sourceRef));
  const bgmSourceType = opts.bgmPath
    ? (String(opts.bgmPath).startsWith('http') ? 'url' : 'file')
    : (presetObj ? 'preset' : 'custom');
  const sourceRef = String(
    opts.bgmPath ||
    (presetObj ? `bgm:preset:${presetObj.id}` : (opts.sourceRef || 'bgm:preset:light_suspense'))
  );
  const label = String(
    opts.bgmLabel || (presetObj ? `BGM · ${presetObj.label}` : '主背景音乐 (BGM)')
  );
  const trackId = String(opts.trackId || 'track_bgm_1');

  let fitAction = 'exact';
  let loopCount = 1;
  if (params.bgmMode === 'loop') {
    fitAction = 'loop';
    loopCount = sourceDurationSec ? Math.max(1, Math.ceil(totalDurationSec / sourceDurationSec)) : 0;
  } else if (params.bgmMode === 'trim') {
    fitAction = 'trim';
  } else if (sourceDurationSec !== null) {
    if (sourceDurationSec > totalDurationSec + 0.05) {
      fitAction = 'trim';
    } else if (sourceDurationSec < totalDurationSec - 0.05) {
      fitAction = 'loop';
      loopCount = Math.max(1, Math.ceil(totalDurationSec / sourceDurationSec));
    }
  }

  const effectiveFadeIn = round3(Math.min(params.fadeInSec, totalDurationSec / 2));
  const effectiveFadeOut = round3(Math.min(params.fadeOutSec, totalDurationSec / 2));

  // Derive deterministic ducking windows from active voice/dialogue ranges
  const voiceRanges = Array.isArray(opts.voiceRanges) ? opts.voiceRanges : [];
  const duckingWindows = params.duckingEnabled
    ? mergeIntervals(
        voiceRanges.map((r) => ({
          startSec: Math.max(0, Number(r.startSec) || 0),
          endSec: Math.min(totalDurationSec, (Number(r.endSec) || ((Number(r.startSec) || 0) + (Number(r.durationSec) || 0)))),
        }))
      )
    : [];

  return {
    id: String(opts.id || 'bgm_auto_main'),
    trackId,
    startSec: 0,
    durationSec: totalDurationSec,
    sourceInSec: 0,
    sourceOutSec: totalDurationSec,
    label,
    sourceRef,
    locked: false,
    muted: false,
    roughCutBgm: {
      fitAction,
      bgmMode: params.bgmMode,
      bgmPreset: presetObj ? presetObj.id : (opts.bgmPreset || null),
      bgmSourceType,
      bgmLabel: label,
      sourceDurationSec,
      loopCount,
      fadeInSec: effectiveFadeIn,
      fadeOutSec: effectiveFadeOut,
      volume: params.bgmVolume,
      duckingEnabled: params.duckingEnabled,
      duckingDb: params.duckingDb,
      duckingLinear: dbToLinear(params.duckingDb),
      duckingWindows,
      loudnormEnabled: params.loudnormEnabled,
      loudnormI: params.loudnormI,
      loudnormTP: params.loudnormTP,
      loudnormLRA: params.loudnormLRA,
    },
  };
}

/**
 * End-to-end deterministic Smart Rough Cut planner.
 */
export function planSmartRoughCut(input = {}, opts = {}) {
  const params = normalizeRoughCutParams({ ...(input.params || {}), ...opts });
  const shots = Array.isArray(input.shots) ? input.shots : [];
  if (shots.length === 0) {
    return {
      ok: false,
      status: 400,
      error: 'NO_SHOTS_PROVIDED',
      retryHint: '请提供至少一个分镜/镜头对象（shots 数组）。',
    };
  }

  const originalDurationSec = round3(
    shots.reduce((acc, s) => acc + Math.max(MIN_CLIP_DURATION_SEC, Number(s?.durationSec ?? s?.targetDurationSec ?? s?.duration ?? 4)), 0)
  );

  // Optional project-level silence detection preview if top-level silence/rms supplied
  const globalSilence = (Array.isArray(input.silenceIntervals) && input.silenceIntervals.length > 0) ||
    (Array.isArray(input.rmsFrames) && input.rmsFrames.length > 0)
    ? computeRoughCutRanges({
        ...params,
        durationSec: input.durationSec ?? originalDurationSec,
        silenceIntervals: input.silenceIntervals,
        rmsFrames: input.rmsFrames,
        frameDurationSec: input.frameDurationSec,
      })
    : null;

  const aligned = alignShotsToDialogue(shots, params);
  const warnings = [...(globalSilence?.warnings || []), ...aligned.warnings];

  const subtitleClips = params.autoSubtitles
    ? buildAlignedSubtitleClips(aligned.alignedLines, {
        trackId: 'track_sub_1',
        maxDurationSec: aligned.totalDurationSec,
      })
    : [];

  const voiceClips = aligned.alignedLines.map((l, idx) =>
    normalizeClip({
      id: `vox_${l.id || idx + 1}`,
      trackId: 'track_voice_1',
      startSec: l.startSec,
      durationSec: l.durationSec,
      sourceInSec: l.sourceInSec,
      sourceOutSec: l.sourceOutSec,
      label: l.speaker ? `${l.speaker}: ${l.text.slice(0, 14)}` : l.text.slice(0, 16),
      speaker: l.speaker || '',
      emotion: l.emotion || '',
      shotId: l.shotId || '',
      sourceRef: l.audioPath || `voice:${l.shotId || idx + 1}`,
    }, idx)
  );

  const bgmPath = String(input.bgmPath || opts.bgmPath || '').trim();
  const bgmPreset = input.bgmPreset || opts.bgmPreset || params.bgmPreset || DEFAULT_ROUGH_CUT_PARAMS.bgmPreset;
  const presetObj = bgmPath ? null : getBgmPresetById(bgmPreset);
  const includeBgm = Boolean(bgmPath || input.includeBgm !== false);
  const bgmClip = includeBgm && aligned.totalDurationSec > 0
    ? buildAutoBgmClip({
        ...params,
        totalDurationSec: aligned.totalDurationSec,
        bgmPath: bgmPath || undefined,
        bgmPreset: presetObj ? presetObj.id : undefined,
        bgmLabel: input.bgmLabel || (presetObj ? `BGM · ${presetObj.label}` : '主背景音乐 (BGM)'),
        bgmDurationSec: input.bgmDurationSec ?? opts.bgmDurationSec ?? (presetObj ? presetObj.durationSec : undefined),
        voiceRanges: aligned.alignedLines,
      })
    : null;

  const savedSec = round3(Math.max(0, originalDurationSec - aligned.totalDurationSec));
  const savedRatio = originalDurationSec > 0 ? round3(savedSec / originalDurationSec) : 0;

  return {
    ok: true,
    params,
    beforeSummary: {
      shotCount: shots.length,
      durationSec: originalDurationSec,
    },
    afterSummary: {
      shotCount: aligned.alignedShots.length,
      durationSec: aligned.totalDurationSec,
      savedSec,
      savedRatio,
      subtitleCount: subtitleClips.length,
      voiceCount: voiceClips.length,
      hasBgm: Boolean(bgmClip),
      bgmFitAction: bgmClip?.roughCutBgm?.fitAction || 'none',
    },
    timingSummary: aligned.timingSummary,
    conflictsResolved: aligned.conflictsResolved,
    warnings,
    globalSilence,
    alignedShots: aligned.alignedShots,
    alignedLines: aligned.alignedLines,
    subtitleClips,
    voiceClips,
    bgmClip,
    srtPreview: subtitleClips.length
      ? generateSrtFromTimeline({
          tracks: [normalizeTrack({ id: 'track_sub_1', name: 'S1 字幕轨', type: 'subtitle', order: 0 }, 0)],
          clips: subtitleClips,
        })
      : '',
  };
}

/**
 * Apply a planned Smart Rough Cut onto a Q1 timeline while preserving an immutable undo snapshot.
 */
export function applyRoughCutToTimeline(timeline, roughCutPlan, opts = {}) {
  if (!roughCutPlan || !roughCutPlan.ok) {
    return {
      ok: false,
      error: roughCutPlan?.error || 'INVALID_ROUGH_CUT_PLAN',
      timeline: normalizeTimeline(timeline || {}),
    };
  }

  const base = normalizeTimeline(timeline || {});
  const snapshot = JSON.parse(JSON.stringify({
    savedAt: new Date().toISOString(),
    playheadSec: base.playheadSec,
    tracks: base.tracks,
    clips: base.clips,
    deletedClips: base.deletedClips,
  }));

  const next = normalizeTimeline(base);
  const ensureTrack = (id, name, type, order, volume) => {
    let t = next.tracks.find((tr) => tr.type === type);
    if (!t) {
      t = normalizeTrack({ id, name, type, order, volume }, order);
      next.tracks.push(t);
    }
    return t;
  };

  const vTrack = ensureTrack('track_video_1', 'V1 视频轨', 'video', 0, 1);
  const a1Track = ensureTrack('track_voice_1', 'A1 配音轨', 'voice', 1, 1);
  const a2Track = ensureTrack('track_bgm_1', 'A2 BGM/SFX 轨', 'bgm', 2, roughCutPlan.params?.bgmVolume ?? 0.35);
  const sTrack = ensureTrack('track_sub_1', 'S1 字幕轨', 'subtitle', 3, 1);

  if (a2Track && roughCutPlan.params?.bgmVolume !== undefined) {
    a2Track.volume = roughCutPlan.params.bgmVolume;
  }

  const videoClips = (roughCutPlan.alignedShots || []).map((s, idx) =>
    normalizeClip({
      id: `vid_${s.shotId || idx + 1}`,
      trackId: vTrack.id,
      startSec: s.startSec,
      durationSec: s.durationSec,
      sourceInSec: s.sourceInSec,
      sourceOutSec: s.sourceOutSec,
      sourceMaxDurationSec: s.sourceMaxDurationSec,
      label: s.label,
      shotId: s.shotId,
      sourceRef: s.sourceRef,
    }, idx)
  );

  const voiceClips = (roughCutPlan.voiceClips || []).map((c, idx) =>
    normalizeClip({ ...c, trackId: a1Track.id }, idx)
  );

  const subtitleClips = (roughCutPlan.subtitleClips || []).map((c, idx) =>
    normalizeClip({ ...c, trackId: sTrack.id }, idx)
  );

  const bgmClips = roughCutPlan.bgmClip
    ? [{
        ...normalizeClip({ ...roughCutPlan.bgmClip, trackId: a2Track.id }, 0),
        roughCutBgm: roughCutPlan.bgmClip.roughCutBgm,
      }]
    : [];

  next.clips = [...videoClips, ...voiceClips, ...bgmClips, ...subtitleClips];
  next.playheadSec = 0;
  next.updatedAt = new Date().toISOString();

  // Preserve metadata on returned timeline (safe for JSON persistence)
  const resultTimeline = {
    ...next,
    roughCutMeta: {
      appliedAt: next.updatedAt,
      params: roughCutPlan.params,
      beforeDurationSec: roughCutPlan.beforeSummary?.durationSec ?? getTimelineDurationSec(base),
      afterDurationSec: roughCutPlan.afterSummary?.durationSec ?? getTimelineDurationSec(next),
      savedSec: roughCutPlan.afterSummary?.savedSec ?? 0,
      timingSummary: roughCutPlan.timingSummary,
      conflictsResolvedCount: (roughCutPlan.conflictsResolved || []).length,
      bgm: roughCutPlan.bgmClip?.roughCutBgm || null,
    },
    undoSnapshot: opts.keepSnapshot === false ? undefined : snapshot,
  };

  return {
    ok: true,
    timeline: resultTimeline,
    undoSnapshot: snapshot,
    srtContent: generateSrtFromTimeline(resultTimeline),
  };
}

/**
 * Restore a timeline from an explicit undo snapshot or from `timeline.undoSnapshot`.
 */
export function restoreTimelineSnapshot(timeline, snapshot = null) {
  const snap = snapshot || timeline?.undoSnapshot;
  if (!snap || !Array.isArray(snap.clips) || !Array.isArray(snap.tracks)) {
    return {
      ok: false,
      error: 'NO_UNDO_SNAPSHOT',
      timeline: timeline ? normalizeTimeline(timeline) : normalizeTimeline({}),
    };
  }
  const restored = normalizeTimeline({
    projectId: timeline?.projectId || 'default',
    fps: timeline?.fps || 24,
    aspectRatio: timeline?.aspectRatio || '9:16',
    zoomPxPerSec: timeline?.zoomPxPerSec,
    snapEnabled: timeline?.snapEnabled,
    playheadSec: snap.playheadSec ?? 0,
    tracks: snap.tracks,
    clips: snap.clips,
    deletedClips: snap.deletedClips || [],
    updatedAt: new Date().toISOString(),
  });
  return {
    ok: true,
    timeline: restored,
    restoredFrom: snap.savedAt || null,
  };
}
