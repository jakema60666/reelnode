/**
 * ReelNode - audioSkeleton.js
 * 语音 / 字幕 / BGM 骨架（纯函数、ESM、零依赖、不可变深冻结）。
 *
 * 职责：
 * 1. 三轨骨架：voice 轨（配音）、subtitle 轨（字幕）、bgm 轨（音乐+闪避窗）。
 * 2. 字幕与配音解耦：voiceHash 只算配音文本+音色+韵律，subtitleHash 只算
 *    字幕文本+时间+样式。改字幕错字只动 subtitleHash，不触发重配音。
 * 3. 可选 BYOK 执行器声明：image / video / tts 三槽各至多一个。
 *    无 key 时行为不变（skeleton_only，走既有流水线），不假生成音频。
 *    声明里永不保存原始 key，只记 hasKey / keyRef。
 */

const FNV_OFFSET_BASIS_64 = 0xcbf29ce484222325n;
const FNV_PRIME_64 = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;
const TEXT_ENCODER = new TextEncoder();

export const AUDIO_SKELETON_SCHEMA_VERSION = '1.0.0';

export const AUDIO_TRACK_KINDS = Object.freeze(['voice', 'subtitle', 'bgm']);

export const BYOK_EXECUTOR_SLOTS = Object.freeze(['image', 'video', 'tts']);

export const BYOK_SLOT_LABELS = Object.freeze({
  image: '生图',
  video: '生视频',
  tts: '配音 TTS',
});

export const AUDIO_SKELETON_ERROR_CODES = Object.freeze({
  INVALID_INPUT: 'INVALID_INPUT',
  CUE_NOT_FOUND: 'CUE_NOT_FOUND',
  BYOK_SLOT_DUPLICATE: 'BYOK_SLOT_DUPLICATE',
  INVALID_SEGMENT: 'INVALID_SEGMENT',
});

function fail(code, message) {
  const err = new TypeError(message);
  err.code = code;
  throw err;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanString(value) {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

function deepClone(value) {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map((item) => deepClone(item));
  const out = {};
  for (const key of Object.keys(value)) out[key] = deepClone(value[key]);
  return out;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
    return Object.freeze(value);
  }
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function stableStringify(value) {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'bigint') return JSON.stringify(value.toString());
    return JSON.stringify(value);
  }
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) {
    const items = value.map((item) => {
      const s = stableStringify(item);
      return s === undefined ? 'null' : s;
    });
    return `[${items.join(',')}]`;
  }
  const pairs = [];
  for (const key of Object.keys(value).sort()) {
    const s = stableStringify(value[key]);
    if (s !== undefined) pairs.push(`${JSON.stringify(key)}:${s}`);
  }
  return `{${pairs.join(',')}}`;
}

function fnvHash(value) {
  const bytes = TEXT_ENCODER.encode(stableStringify(value) ?? '');
  let hash = FNV_OFFSET_BASIS_64;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME_64) & MASK_64;
  }
  return hash.toString(16).padStart(16, '0');
}

function finiteNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeText(value) {
  return cleanString(value).replace(/\s+/g, ' ');
}

/**
 * 配音哈希：只认配音文本、音色与韵律参数。
 * 字幕文本、字幕样式、cue 时间都不进这个哈希。
 */
export function computeVoiceHash(input = {}) {
  return fnvHash({
    domain: 'audio-voice-cue',
    ttsText: normalizeText(input.ttsText ?? input.text),
    voiceId: cleanString(input.voiceId) || null,
    speaker: cleanString(input.speaker) || null,
    rate: finiteNumber(input.rate, 1),
    pitch: finiteNumber(input.pitch, 0),
    emotion: cleanString(input.emotion) || null,
  });
}

/**
 * 字幕哈希：只认字幕文本、时间窗与样式。
 * 配音文本与音色都不进这个哈希。
 */
export function computeSubtitleHash(input = {}) {
  return fnvHash({
    domain: 'audio-subtitle-cue',
    subtitleText: normalizeText(input.subtitleText ?? input.text),
    startSec: finiteNumber(input.startSec, 0),
    endSec: finiteNumber(input.endSec, 0),
    style: isPlainObject(input.style) ? deepClone(input.style) : null,
  });
}

function normalizeExecutor(slot, raw, diagnostics) {
  if (raw == null || raw === false) return null;
  if (Array.isArray(raw)) {
    if (raw.length === 0) return null;
    if (raw.length > 1) {
      fail(
        AUDIO_SKELETON_ERROR_CODES.BYOK_SLOT_DUPLICATE,
        `BYOK slot ${slot} accepts at most one executor, got ${raw.length}`,
      );
    }
    return normalizeExecutor(slot, raw[0], diagnostics);
  }
  if (!isPlainObject(raw)) {
    fail(AUDIO_SKELETON_ERROR_CODES.INVALID_INPUT, `BYOK executor for ${slot} must be an object`);
  }
  const hasRawKey = typeof raw.apiKey === 'string' && raw.apiKey.trim().length > 0;
  if (hasRawKey) {
    diagnostics.push({
      code: 'RAW_KEY_NOT_STORED',
      slot,
      message: `BYOK ${slot} 声明里出现原始 key，已丢弃不保存，只记 hasKey。`,
    });
  }
  const keyRef = cleanString(raw.keyRef) || null;
  const hasKey = raw.hasKey === true || hasRawKey || keyRef != null;
  return {
    slot,
    provider: cleanString(raw.provider) || null,
    model: cleanString(raw.model) || null,
    keyRef,
    hasKey,
    executionMode: hasKey ? 'byok' : 'declared_without_key',
  };
}

/**
 * BYOK 执行器声明：image / video / tts 三槽各至多一个。
 * 未声明的槽为 null，表示继续走既有流水线，行为不变。
 */
export function declareByokExecutors(input = {}) {
  if (input == null) input = {};
  if (!isPlainObject(input)) {
    fail(AUDIO_SKELETON_ERROR_CODES.INVALID_INPUT, 'declareByokExecutors input must be an object');
  }
  const diagnostics = [];
  const slots = {};
  for (const slot of BYOK_EXECUTOR_SLOTS) {
    slots[slot] = normalizeExecutor(slot, input[slot], diagnostics);
  }
  for (const key of Object.keys(input)) {
    if (!BYOK_EXECUTOR_SLOTS.includes(key)) {
      diagnostics.push({
        code: 'UNKNOWN_BYOK_SLOT',
        slot: key,
        message: `未知 BYOK 槽位 ${key} 已忽略，只支持 image / video / tts。`,
      });
    }
  }
  const declared = BYOK_EXECUTOR_SLOTS.map((slot) => slots[slot]).filter(Boolean);
  return deepFreeze({
    schemaVersion: AUDIO_SKELETON_SCHEMA_VERSION,
    slots,
    declaredCount: declared.length,
    hasAnyKey: declared.some((executor) => executor.hasKey),
    diagnostics,
  });
}

function normalizeSegment(raw, index, subtitleStyle) {
  if (!isPlainObject(raw)) {
    fail(AUDIO_SKELETON_ERROR_CODES.INVALID_SEGMENT, `segment at index ${index} must be an object`);
  }
  const id = cleanString(raw.id ?? raw.segmentId) || `seg-${index + 1}`;
  const startSec = Math.max(0, finiteNumber(raw.startSec, 0));
  const durationSec = raw.durationSec != null ? finiteNumber(raw.durationSec, NaN) : NaN;
  let endSec = raw.endSec != null ? finiteNumber(raw.endSec, NaN) : NaN;
  if (!Number.isFinite(endSec) && Number.isFinite(durationSec)) endSec = startSec + durationSec;
  if (!Number.isFinite(endSec) || endSec <= startSec) {
    fail(AUDIO_SKELETON_ERROR_CODES.INVALID_SEGMENT, `segment ${id} requires endSec > startSec`);
  }
  const ttsText = normalizeText(raw.ttsText ?? raw.voiceText ?? raw.text);
  const subtitleText = normalizeText(raw.subtitleText ?? raw.text ?? ttsText);
  const speaker = cleanString(raw.speaker) || null;
  const voiceId = cleanString(raw.voiceId) || null;
  const rate = finiteNumber(raw.rate, 1);
  const pitch = finiteNumber(raw.pitch, 0);
  const emotion = cleanString(raw.emotion) || null;
  const style = isPlainObject(raw.subtitleStyle) ? deepClone(raw.subtitleStyle) : deepClone(subtitleStyle);

  const voiceCue = {
    cueId: `${id}:voice`,
    segmentId: id,
    track: 'voice',
    startSec,
    endSec,
    speaker,
    voiceId,
    ttsText,
    rate,
    pitch,
    emotion,
    voiceHash: computeVoiceHash({ ttsText, voiceId, speaker, rate, pitch, emotion }),
    audioUrl: null,
    generated: false,
  };
  const subtitleCue = {
    cueId: `${id}:subtitle`,
    segmentId: id,
    track: 'subtitle',
    startSec,
    endSec,
    speaker,
    subtitleText,
    style,
    subtitleHash: computeSubtitleHash({ subtitleText, startSec, endSec, style }),
  };
  return { id, startSec, endSec, speaker, voiceCue, subtitleCue };
}

function normalizeBgm(rawBgm, voiceCues) {
  const list = rawBgm == null ? [] : Array.isArray(rawBgm) ? rawBgm : [rawBgm];
  return list.map((raw, index) => {
    if (!isPlainObject(raw)) {
      fail(AUDIO_SKELETON_ERROR_CODES.INVALID_INPUT, `bgm cue at index ${index} must be an object`);
    }
    const startSec = Math.max(0, finiteNumber(raw.startSec, 0));
    const endSec = finiteNumber(raw.endSec, NaN);
    if (!Number.isFinite(endSec) || endSec <= startSec) {
      fail(AUDIO_SKELETON_ERROR_CODES.INVALID_INPUT, `bgm cue at index ${index} requires endSec > startSec`);
    }
    const gainDb = finiteNumber(raw.gainDb, -18);
    const duckGainDb = finiteNumber(raw.duckGainDb, gainDb - 6);
    // 闪避窗：与人声 cue 重叠的时间段，BGM 自动压低。
    const duckWindows = voiceCues
      .map((cue) => ({
        startSec: Math.max(startSec, cue.startSec),
        endSec: Math.min(endSec, cue.endSec),
        segmentId: cue.segmentId,
      }))
      .filter((window) => window.endSec > window.startSec);
    return {
      cueId: cleanString(raw.cueId ?? raw.id) || `bgm-${index + 1}`,
      track: 'bgm',
      startSec,
      endSec,
      assetId: cleanString(raw.assetId) || null,
      title: cleanString(raw.title) || null,
      gainDb,
      duckGainDb,
      loop: raw.loop === true,
      fadeInSec: Math.max(0, finiteNumber(raw.fadeInSec, 0)),
      fadeOutSec: Math.max(0, finiteNumber(raw.fadeOutSec, 0)),
      duckWindows,
      audioUrl: null,
      generated: false,
    };
  });
}

function assembleSkeleton({ episodeId, segments, bgmCues, executors, subtitleStyle }) {
  const voiceCues = segments.map((segment) => segment.voiceCue);
  const subtitleCues = segments.map((segment) => segment.subtitleCue);
  return deepFreeze({
    schemaVersion: AUDIO_SKELETON_SCHEMA_VERSION,
    episodeId: episodeId || null,
    subtitleStyle: deepClone(subtitleStyle),
    segments: segments.map((segment) => ({
      id: segment.id,
      startSec: segment.startSec,
      endSec: segment.endSec,
      speaker: segment.speaker,
      voiceCueId: segment.voiceCue.cueId,
      subtitleCueId: segment.subtitleCue.cueId,
      voiceHash: segment.voiceCue.voiceHash,
      subtitleHash: segment.subtitleCue.subtitleHash,
    })),
    tracks: {
      voice: voiceCues,
      subtitle: subtitleCues,
      bgm: bgmCues,
    },
    executors,
    durationSec: Math.max(
      0,
      ...segments.map((segment) => segment.endSec),
      ...bgmCues.map((cue) => cue.endSec),
    ),
  });
}

/**
 * 建三轨骨架。segments 给台词与时间；bgm 可选；byok/executors 可选声明。
 * 骨架本身不生成任何音频：所有 cue 的 audioUrl=null、generated=false。
 */
export function buildAudioSkeleton(input = {}) {
  if (!isPlainObject(input)) {
    fail(AUDIO_SKELETON_ERROR_CODES.INVALID_INPUT, 'buildAudioSkeleton input must be an object');
  }
  const subtitleStyle = isPlainObject(input.subtitleStyle) ? deepClone(input.subtitleStyle) : null;
  const rawSegments = input.segments ?? input.shots ?? [];
  if (!Array.isArray(rawSegments)) {
    fail(AUDIO_SKELETON_ERROR_CODES.INVALID_INPUT, 'segments must be an array');
  }
  const seen = new Set();
  const segments = rawSegments.map((raw, index) => {
    const segment = normalizeSegment(raw, index, subtitleStyle);
    if (seen.has(segment.id)) {
      fail(AUDIO_SKELETON_ERROR_CODES.INVALID_SEGMENT, `duplicate segment id: ${segment.id}`);
    }
    seen.add(segment.id);
    return segment;
  });
  segments.sort((a, b) => a.startSec - b.startSec || (a.id < b.id ? -1 : 1));
  const bgmCues = normalizeBgm(input.bgm ?? null, segments.map((segment) => segment.voiceCue));
  const executors = declareByokExecutors(input.byok ?? input.executors ?? {});
  return assembleSkeleton({
    episodeId: cleanString(input.episodeId) || null,
    segments,
    bgmCues,
    executors,
    subtitleStyle,
  });
}

function assertSkeleton(skeleton) {
  if (
    !isPlainObject(skeleton) ||
    !isPlainObject(skeleton.tracks) ||
    !Array.isArray(skeleton.tracks.voice) ||
    !Array.isArray(skeleton.tracks.subtitle) ||
    !Array.isArray(skeleton.tracks.bgm) ||
    !Array.isArray(skeleton.segments)
  ) {
    fail(AUDIO_SKELETON_ERROR_CODES.INVALID_INPUT, 'skeleton must be created by buildAudioSkeleton');
  }
}

function rebuildWithCues(skeleton, voiceCues, subtitleCues) {
  const voiceBySegment = new Map(voiceCues.map((cue) => [cue.segmentId, cue]));
  const subtitleBySegment = new Map(subtitleCues.map((cue) => [cue.segmentId, cue]));
  const segments = skeleton.segments.map((segment) => ({
    id: segment.id,
    startSec: segment.startSec,
    endSec: segment.endSec,
    speaker: segment.speaker,
    voiceCue: voiceBySegment.get(segment.id),
    subtitleCue: subtitleBySegment.get(segment.id),
  }));
  return assembleSkeleton({
    episodeId: skeleton.episodeId,
    segments,
    bgmCues: deepClone(skeleton.tracks.bgm),
    executors: skeleton.executors,
    subtitleStyle: skeleton.subtitleStyle,
  });
}

function findSubtitleCue(skeleton, cueIdOrSegmentId) {
  const id = cleanString(cueIdOrSegmentId);
  return (
    skeleton.tracks.subtitle.find((cue) => cue.cueId === id || cue.segmentId === id) ?? null
  );
}

function findVoiceCue(skeleton, cueIdOrSegmentId) {
  const id = cleanString(cueIdOrSegmentId);
  return skeleton.tracks.voice.find((cue) => cue.cueId === id || cue.segmentId === id) ?? null;
}

/**
 * 改字幕（错字修正等）：只更新 subtitleCue 与 subtitleHash。
 * voiceHash 原样保留，requiresRedub=false，配音不失效。
 */
export function editSubtitleCue(skeleton, cueIdOrSegmentId, newText) {
  assertSkeleton(skeleton);
  const cue = findSubtitleCue(skeleton, cueIdOrSegmentId);
  if (!cue) fail(AUDIO_SKELETON_ERROR_CODES.CUE_NOT_FOUND, `subtitle cue not found: ${cleanString(cueIdOrSegmentId)}`);
  const voiceCue = findVoiceCue(skeleton, cue.segmentId);
  const subtitleText = normalizeText(newText);
  const subtitleHashBefore = cue.subtitleHash;
  const subtitleHashAfter = computeSubtitleHash({
    subtitleText,
    startSec: cue.startSec,
    endSec: cue.endSec,
    style: cue.style,
  });
  const changed = subtitleHashAfter !== subtitleHashBefore;
  if (!changed) {
    return deepFreeze({
      skeleton,
      changed: false,
      requiresRedub: false,
      ttsInvalidated: false,
      voiceHashBefore: voiceCue.voiceHash,
      voiceHashAfter: voiceCue.voiceHash,
      subtitleHashBefore,
      subtitleHashAfter,
    });
  }
  const subtitleCues = skeleton.tracks.subtitle.map((item) =>
    item.cueId === cue.cueId ? { ...deepClone(item), subtitleText, subtitleHash: subtitleHashAfter } : deepClone(item),
  );
  const next = rebuildWithCues(skeleton, skeleton.tracks.voice.map(deepClone), subtitleCues);
  const nextVoice = findVoiceCue(next, cue.segmentId);
  return deepFreeze({
    skeleton: next,
    changed: true,
    requiresRedub: false,
    ttsInvalidated: false,
    voiceHashBefore: voiceCue.voiceHash,
    voiceHashAfter: nextVoice.voiceHash,
    subtitleHashBefore,
    subtitleHashAfter,
  });
}

/**
 * 改配音文本/音色：只失效这一条 voice cue，字幕轨不动。
 */
export function editVoiceCue(skeleton, cueIdOrSegmentId, patch = {}) {
  assertSkeleton(skeleton);
  if (!isPlainObject(patch)) {
    fail(AUDIO_SKELETON_ERROR_CODES.INVALID_INPUT, 'patch must be an object');
  }
  const cue = findVoiceCue(skeleton, cueIdOrSegmentId);
  if (!cue) fail(AUDIO_SKELETON_ERROR_CODES.CUE_NOT_FOUND, `voice cue not found: ${cleanString(cueIdOrSegmentId)}`);
  const subtitleCue = findSubtitleCue(skeleton, cue.segmentId);
  const nextCue = {
    ...deepClone(cue),
    ttsText: patch.ttsText != null || patch.text != null ? normalizeText(patch.ttsText ?? patch.text) : cue.ttsText,
    voiceId: patch.voiceId != null ? cleanString(patch.voiceId) || null : cue.voiceId,
    rate: patch.rate != null ? finiteNumber(patch.rate, cue.rate) : cue.rate,
    pitch: patch.pitch != null ? finiteNumber(patch.pitch, cue.pitch) : cue.pitch,
    emotion: patch.emotion != null ? cleanString(patch.emotion) || null : cue.emotion,
  };
  nextCue.voiceHash = computeVoiceHash(nextCue);
  const changed = nextCue.voiceHash !== cue.voiceHash;
  if (!changed) {
    return deepFreeze({
      skeleton,
      changed: false,
      requiresRedub: false,
      redubSegmentIds: [],
      voiceHashBefore: cue.voiceHash,
      voiceHashAfter: cue.voiceHash,
      subtitleHashBefore: subtitleCue.subtitleHash,
      subtitleHashAfter: subtitleCue.subtitleHash,
    });
  }
  nextCue.audioUrl = null;
  nextCue.generated = false;
  const voiceCues = skeleton.tracks.voice.map((item) => (item.cueId === cue.cueId ? nextCue : deepClone(item)));
  const next = rebuildWithCues(skeleton, voiceCues, skeleton.tracks.subtitle.map(deepClone));
  return deepFreeze({
    skeleton: next,
    changed: true,
    requiresRedub: true,
    redubSegmentIds: [cue.segmentId],
    voiceHashBefore: cue.voiceHash,
    voiceHashAfter: nextCue.voiceHash,
    subtitleHashBefore: subtitleCue.subtitleHash,
    subtitleHashAfter: findSubtitleCue(next, cue.segmentId).subtitleHash,
  });
}

/**
 * 执行计划（纯计划，不执行、不假生成）：
 * - tts 槽无 key：mode=skeleton_only，behaviorUnchanged=true，
 *   每条 voice cue 标 awaiting_existing_pipeline，audioUrl 保持 null。
 * - tts 槽有 key：mode=byok_planned，jobs 标 planned_byok，
 *   仍 generated=false，等真执行器回填。
 * image / video 槽声明只做汇总透传，不在本计划里造 job。
 */
export function planByokExecution(skeleton, executorsInput = null) {
  assertSkeleton(skeleton);
  const executors =
    executorsInput == null
      ? skeleton.executors
      : isPlainObject(executorsInput) && isPlainObject(executorsInput.slots)
        ? executorsInput
        : declareByokExecutors(executorsInput);
  const tts = executors.slots.tts;
  const hasTtsKey = Boolean(tts && tts.hasKey);

  const jobs = skeleton.tracks.voice.map((cue) => ({
    jobId: `${cue.cueId}:tts`,
    segmentId: cue.segmentId,
    slot: 'tts',
    status: hasTtsKey ? 'planned_byok' : 'awaiting_existing_pipeline',
    provider: hasTtsKey ? tts.provider : null,
    model: hasTtsKey ? tts.model : null,
    voiceHash: cue.voiceHash,
    audioUrl: null,
    generated: false,
  }));

  return deepFreeze({
    schemaVersion: AUDIO_SKELETON_SCHEMA_VERSION,
    mode: hasTtsKey ? 'byok_planned' : 'skeleton_only',
    behaviorUnchanged: !hasTtsKey,
    fakeGeneration: false,
    generated: false,
    executors,
    jobs,
    jobCount: jobs.length,
  });
}

function formatSrtTime(sec) {
  const totalMs = Math.max(0, Math.round(sec * 1000));
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  const pad = (n, len = 2) => String(n).padStart(len, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
}

export function skeletonToSrt(skeleton) {
  assertSkeleton(skeleton);
  return skeleton.tracks.subtitle
    .map(
      (cue, index) =>
        `${index + 1}\n${formatSrtTime(cue.startSec)} --> ${formatSrtTime(cue.endSec)}\n${cue.subtitleText}`,
    )
    .join('\n\n');
}

export function validateAudioSkeleton(skeleton) {
  assertSkeleton(skeleton);
  const diagnostics = [];
  for (const cue of skeleton.tracks.voice) {
    if (!cue.ttsText) {
      diagnostics.push({ code: 'VOICE_TEXT_EMPTY', cueId: cue.cueId, message: `voice cue ${cue.cueId} 配音文本为空。` });
    }
    if (!cue.voiceId) {
      diagnostics.push({ code: 'VOICE_ID_MISSING', cueId: cue.cueId, message: `voice cue ${cue.cueId} 未绑定音色。` });
    }
  }
  for (const cue of skeleton.tracks.subtitle) {
    if (!cue.subtitleText) {
      diagnostics.push({ code: 'SUBTITLE_TEXT_EMPTY', cueId: cue.cueId, message: `subtitle cue ${cue.cueId} 字幕为空。` });
    }
  }
  const voice = [...skeleton.tracks.voice].sort((a, b) => a.startSec - b.startSec);
  for (let i = 1; i < voice.length; i += 1) {
    if (voice[i].startSec < voice[i - 1].endSec) {
      diagnostics.push({
        code: 'VOICE_OVERLAP',
        cueId: voice[i].cueId,
        message: `voice cue ${voice[i].cueId} 与 ${voice[i - 1].cueId} 时间重叠。`,
      });
    }
  }
  for (const cue of skeleton.tracks.bgm) {
    if (cue.gainDb > 0) {
      diagnostics.push({ code: 'BGM_GAIN_TOO_HIGH', cueId: cue.cueId, message: `bgm cue ${cue.cueId} gainDb 应为负值。` });
    }
  }
  return deepFreeze({ ok: diagnostics.length === 0, diagnostics });
}
