/**
 * ReelNode P2: Pure ESM Voice Pipeline Core Module
 * Zero external dependencies — usable in Node tests, backend API, and browser UI.
 *
 * Covers:
 *  1. Character voice sample metadata validation & availability status
 *  2. Structured dubbing instructions (pace / pause / timbre / breath / emphasis)
 *  3. Per-shot emotion markup (emotion tag / intensity 1-5 / stress & pause cues)
 *     coordinated with segmentPrompt's emotionBeat / bgmPrompt / sfx (non-destructive)
 *  4. Per-shot voiceover binding (voiceAudioUrl / voiceTakeId / voiceStatus / voiceDurationSec)
 *     & bidirectional sync between canvas nodes and episodeSpec
 *  5. Voice QC rules & readiness/pass-rate summary
 */

export const SUPPORTED_AUDIO_FORMATS = Object.freeze([
  'mp3',
  'wav',
  'm4a',
  'ogg',
  'flac',
  'aac',
  'webm',
]);

export const DUBBING_STATUSES = Object.freeze([
  'unassigned',
  'pending',
  'ready',
  'approved',
  'failed',
]);

export const EMOTION_TAGS = Object.freeze([
  '平静',
  '紧张',
  '爆发',
  '压抑',
  '喜悦',
  '悲伤',
  '惊疑',
  '冷峻',
  '温柔',
  '恐惧',
  '嘲讽',
  '绝望',
]);

export const DEFAULT_DURATION_TOLERANCE_SEC = 0.5;
export const DEFAULT_DURATION_TOLERANCE_RATIO = 0.2;
export const MIN_RECOMMENDED_SAMPLE_SEC = 1.0;
export const MAX_RECOMMENDED_SAMPLE_SEC = 60.0;

const SUPPORTED_FORMAT_SET = new Set(SUPPORTED_AUDIO_FORMATS);
const DUBBING_STATUS_SET = new Set(DUBBING_STATUSES);

const MIME_TO_EXT = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/mp4': 'm4a',
  'audio/m4a': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/ogg': 'ogg',
  'audio/flac': 'flac',
  'audio/aac': 'aac',
  'audio/webm': 'webm',
};

function cleanStr(val) {
  return String(val ?? '').trim();
}

function toFiniteNum(val) {
  if (val === '' || val === null || val === undefined) return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function inferAudioFormat(url) {
  const s = cleanStr(url);
  if (!s) return '';
  if (s.startsWith('data:')) {
    const m = /^data:([^;,]+)/i.exec(s);
    if (!m) return '';
    const mime = m[1].toLowerCase();
    return MIME_TO_EXT[mime] || '';
  }
  const cleanPath = s.split('#')[0].split('?')[0];
  const extMatch = /\.([a-z0-9]{2,5})$/i.exec(cleanPath);
  return extMatch ? extMatch[1].toLowerCase() : '';
}

function isAllowedAudioUrl(url) {
  const s = cleanStr(url);
  if (!s) return false;
  if (/^data:audio\//i.test(s)) return true;
  if (/^https?:\/\//i.test(s)) return true;
  if (/^(\/|\.\/|\.\.\/)/.test(s)) return true;
  if (/^blob:/i.test(s)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// 1. Voice Sample Validation & Character Voice Normalization
// ---------------------------------------------------------------------------

/**
 * Validates voice sample metadata (URL scheme, audio format, duration, availability).
 */
export function validateVoiceSample(input = {}) {
  const url = cleanStr(input.voiceSampleUrl ?? input.url ?? input.sampleUrl);
  const label = cleanStr(input.voiceSampleLabel ?? input.label ?? input.sampleLabel);
  const explicitFormat = cleanStr(input.format ?? input.voiceSampleFormat).toLowerCase().replace(/^\./, '');
  const durationSec = toFiniteNum(input.voiceSampleDurationSec ?? input.durationSec);
  const warnings = [];
  const errors = [];

  if (!url) {
    return {
      ok: false,
      availability: 'missing',
      url: '',
      label,
      format: explicitFormat || '',
      durationSec,
      errors: [],
      warnings: ['缺少声音样本 URL（voiceSampleUrl）'],
    };
  }

  if (!isAllowedAudioUrl(url)) {
    errors.push(`不支持的音频 URL 协议或格式：${url.slice(0, 64)}`);
    return {
      ok: false,
      availability: 'invalid',
      url,
      label,
      format: explicitFormat || inferAudioFormat(url),
      durationSec,
      errors,
      warnings,
    };
  }

  const format = explicitFormat || inferAudioFormat(url);
  if (format && !SUPPORTED_FORMAT_SET.has(format)) {
    errors.push(`不支持的声音样本格式「${format}」，仅支持：${SUPPORTED_AUDIO_FORMATS.join(' / ')}`);
    return {
      ok: false,
      availability: 'unsupported_format',
      url,
      label,
      format,
      durationSec,
      errors,
      warnings,
    };
  }

  if (!format && !/^blob:/i.test(url)) {
    warnings.push('未能从 URL 识别音频格式，建议显式标注格式（mp3/wav/m4a/ogg/flac/aac/webm）');
  }

  if (durationSec !== null) {
    if (durationSec <= 0) {
      errors.push(`声音样本时长必须大于 0（当前 ${durationSec}s）`);
      return {
        ok: false,
        availability: 'invalid',
        url,
        label,
        format,
        durationSec,
        errors,
        warnings,
      };
    }
    if (durationSec < MIN_RECOMMENDED_SAMPLE_SEC) {
      warnings.push(`声音样本时长较短（${durationSec}s < ${MIN_RECOMMENDED_SAMPLE_SEC}s），建议 3–15s 干净人声`);
    } else if (durationSec > MAX_RECOMMENDED_SAMPLE_SEC) {
      warnings.push(`声音样本时长较长（${durationSec}s > ${MAX_RECOMMENDED_SAMPLE_SEC}s），建议截取最具代表性的片段`);
    }
  }

  if (!label) {
    warnings.push('建议补充声音样本标签（voiceSampleLabel），便于跨镜核对音色');
  }

  return {
    ok: errors.length === 0,
    availability: 'ready',
    url,
    label,
    format,
    durationSec,
    errors,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// 1b. Voice Identity: field sheet strip + long reference audio + TTS voice ID
// ---------------------------------------------------------------------------

export const VOICE_STRIP_MAX_LABEL_WORDS = 8;
export const VOICE_REFERENCE_MAX_BYTES = 20 * 1024 * 1024;
export const VOICE_REFERENCE_FORMATS = Object.freeze(['mp3', 'wav', 'm4a', 'aac']);
export const TTS_VOICE_ID_MAX_LEN = 200;

const SAFE_TTS_VOICE_ID_RE = /^[A-Za-z0-9._:@/-]{1,200}$/;

/**
 * Normalizes reference audio URL list (accepts array, single string, or { url } items).
 * Deduplicates while preserving insertion order and records malformed entries.
 */
export function normalizeReferenceAudioUrls(input, { fallbackUrls = [] } = {}) {
  const valid = [];
  const invalid = [];
  const seen = new Set();

  const pushOne = (item) => {
    if (item === null || item === undefined || item === '') return;
    if (typeof item === 'object') {
      const candidate = cleanStr(item.url ?? item.voice_audio_url ?? item.voiceAudioUrl ?? item.voiceSampleUrl ?? item.path);
      if (!candidate) {
        invalid.push({ value: item, reason: 'EMPTY_URL_OBJECT' });
        return;
      }
      if (/[\u0000-\u001f\u007f]/.test(candidate)) {
        invalid.push({ value: candidate, reason: 'CONTROL_CHAR' });
        return;
      }
      if (!seen.has(candidate)) {
        seen.add(candidate);
        valid.push(candidate);
      }
      return;
    }
    if (typeof item !== 'string') {
      invalid.push({ value: item, reason: 'NOT_A_STRING' });
      return;
    }
    const s = item.trim();
    if (!s) return;
    if (/[\u0000-\u001f\u007f]/.test(s)) {
      invalid.push({ value: s, reason: 'CONTROL_CHAR' });
      return;
    }
    if (!seen.has(s)) {
      seen.add(s);
      valid.push(s);
    }
  };

  if (input !== undefined && input !== null) {
    if (Array.isArray(input)) {
      for (const item of input) pushOne(item);
    } else if (typeof input === 'string') {
      pushOne(input);
    } else {
      invalid.push({ value: input, reason: 'EXPECTED_ARRAY_OR_STRING' });
    }
  }
  for (const fb of fallbackUrls) pushOne(fb);

  return { referenceAudioUrls: valid, invalidReferenceAudioUrls: invalid };
}

/**
 * Normalizes TTS voice ID list (strings or { nodeId, title, voiceId, ttsVoiceId } objects).
 * Deduplicates while preserving insertion order and records malformed entries.
 */
export function normalizeTtsVoiceIds(input, { fallbackIds = [] } = {}) {
  const valid = [];
  const invalid = [];
  const seen = new Set();

  const pushOne = (item) => {
    if (item === null || item === undefined || item === '') return;
    let voiceId = '';
    let nodeId = '';
    let title = '';
    if (typeof item === 'string') {
      voiceId = item.trim();
      if (!voiceId) {
        invalid.push({ value: item, reason: 'EMPTY_VOICE_ID' });
        return;
      }
    } else if (typeof item === 'object' && !Array.isArray(item)) {
      voiceId = firstNonEmpty(item.ttsVoiceId, item.voiceId, item.tts_voice_id, item.voice_id);
      nodeId = cleanStr(item.nodeId ?? item.characterId ?? item.id ?? '');
      title = cleanStr(item.title ?? item.name ?? '');
      if (!voiceId) {
        invalid.push({ value: item, reason: 'MISSING_VOICE_ID' });
        return;
      }
    } else {
      invalid.push({ value: item, reason: 'INVALID_VOICE_ID_TYPE' });
      return;
    }

    if (voiceId.length > TTS_VOICE_ID_MAX_LEN || !SAFE_TTS_VOICE_ID_RE.test(voiceId)) {
      invalid.push({ value: voiceId, reason: 'INVALID_VOICE_ID_FORMAT' });
      return;
    }

    const dedupKey = `${nodeId}\0${voiceId}`;
    if (seen.has(dedupKey)) return;
    seen.add(dedupKey);
    const entry = { voiceId, ttsVoiceId: voiceId };
    if (nodeId) entry.nodeId = nodeId;
    if (title) entry.title = title;
    valid.push(entry);
  };

  if (input !== undefined && input !== null) {
    if (Array.isArray(input)) {
      for (const item of input) pushOne(item);
    } else if (typeof input === 'string' || (typeof input === 'object' && !Array.isArray(input))) {
      pushOne(input);
    } else {
      invalid.push({ value: input, reason: 'EXPECTED_ARRAY_OR_STRING' });
    }
  }
  for (const fb of fallbackIds) pushOne(fb);

  return { ttsVoiceIds: valid, invalidTtsVoiceIds: invalid };
}

/**
 * Extracts and normalizes referenceAudioUrls + ttsVoiceIds from a dispatch payload.
 */
export function normalizeVoiceDispatchInputs(payload = {}) {
  const src = payload && typeof payload === 'object' ? payload : {};
  const rawAudio = src.referenceAudioUrls !== undefined
    ? src.referenceAudioUrls
    : src.reference_audio_urls;
  const fallbackAudio = [
    src.referenceAudioUrl,
    src.voice_audio_url,
    src.voiceAudioUrl,
  ].filter((v) => v !== undefined && v !== null && String(v).trim() !== '');

  const rawVoiceIds = src.ttsVoiceIds !== undefined
    ? src.ttsVoiceIds
    : src.tts_voice_ids;
  const fallbackVoiceIds = [
    src.ttsVoiceId,
    src.tts_voice_id,
    src.voiceId,
    src.voice_id,
  ].filter((v) => v !== undefined && v !== null && String(v).trim() !== '');

  const audio = normalizeReferenceAudioUrls(rawAudio, { fallbackUrls: fallbackAudio });
  const voices = normalizeTtsVoiceIds(rawVoiceIds, { fallbackIds: fallbackVoiceIds });

  const explicitFieldPresent = (
    rawAudio !== undefined
    || rawVoiceIds !== undefined
    || fallbackAudio.length > 0
    || fallbackVoiceIds.length > 0
  );

  return {
    referenceAudioUrls: audio.referenceAudioUrls,
    invalidReferenceAudioUrls: audio.invalidReferenceAudioUrls,
    ttsVoiceIds: voices.ttsVoiceIds,
    invalidTtsVoiceIds: voices.invalidTtsVoiceIds,
    hasVoiceInputs: (
      explicitFieldPresent
      || audio.referenceAudioUrls.length > 0
      || voices.ttsVoiceIds.length > 0
      || audio.invalidReferenceAudioUrls.length > 0
      || voices.invalidTtsVoiceIds.length > 0
    ),
  };
}

function voiceDataOf(charOrNode = {}) {
  return charOrNode && charOrNode.data && typeof charOrNode.data === 'object'
    ? charOrNode.data
    : (charOrNode || {});
}

function firstNonEmpty(...values) {
  for (const v of values) {
    const s = cleanStr(v);
    if (s) return s;
  }
  return '';
}

/**
 * Normalizes the three-part voice identity binding:
 *  - field strip: voiceDescription (2-4 English sentences, text-only, never
 *    rendered into the sheet) + voiceDescriptionLabel (<=8 English words,
 *    the only text allowed in the sheet bottom strip) + waveformAnchor.
 *  - long reference audio: voice_audio_url / voice_audio_name (aliases:
 *    voiceAudioUrl, voiceSampleUrl, refAudioPath, referenceAudioUrl, referenceAudio).
 *  - TTS voice ID: voiceId (aliases: ttsVoiceId, tts_voice_id, voice_id).
 * Wardrobe variants set reuseVoiceFrom/baseCharacterId and reuse the base
 * waveform without re-rendering the label.
 */
export function normalizeVoiceIdentity(charOrNode = {}) {
  const d = voiceDataOf(charOrNode);
  const voiceAudioUrl = firstNonEmpty(
    d.voice_audio_url,
    d.voiceAudioUrl,
    d.voiceSampleUrl,
    d.refAudioPath,
    d.referenceAudioUrl,
    d.referenceAudio,
  );
  const voiceId = firstNonEmpty(d.voiceId, d.ttsVoiceId, d.tts_voice_id, d.voice_id);
  return {
    voiceDescription: cleanStr(d.voiceDescription ?? ''),
    voiceDescriptionLabel: cleanStr(d.voiceDescriptionLabel ?? d.voiceLabel ?? ''),
    waveformAnchor: cleanStr(d.waveformAnchor ?? d.waveformRef ?? ''),
    reuseVoiceFrom: cleanStr(d.reuseVoiceFrom ?? d.baseCharacterId ?? ''),
    voice_audio_url: voiceAudioUrl,
    voice_audio_name: cleanStr(d.voice_audio_name ?? d.voiceAudioName ?? ''),
    voiceId,
    ttsVoiceId: voiceId,
    hasReferenceAudio: Boolean(voiceAudioUrl),
    hasTtsVoiceId: Boolean(voiceId),
  };
}

function countEnglishWords(text) {
  return cleanStr(text).split(/\s+/).filter(Boolean).length;
}

function countSentences(text) {
  return cleanStr(text).split(/[.!?]+/).map((s) => s.trim()).filter(Boolean).length;
}

/**
 * Validates the field strip fields. In production mode a missing strip is an
 * error (blocks persistence); otherwise it is a warning. Malformed fields
 * (label >8 words / non-English, description not 2-4 English sentences) are
 * always errors. Missing reference audio AND missing TTS ID together is a
 * warning only; either one present satisfies voice locking.
 */
export function validateVoiceIdentity(charOrNode = {}, { production = false } = {}) {
  const idn = normalizeVoiceIdentity(charOrNode);
  const errors = [];
  const warnings = [];
  const isWardrobeReuse = Boolean(idn.reuseVoiceFrom);

  if (!isWardrobeReuse) {
    if (!idn.voiceDescriptionLabel) {
      (production ? errors : warnings).push('缺少图底音色速览标签 voiceDescriptionLabel（≤8 词英文，唯一入图文字）');
    } else {
      if (countEnglishWords(idn.voiceDescriptionLabel) > VOICE_STRIP_MAX_LABEL_WORDS) {
        errors.push(`voiceDescriptionLabel 超过 ${VOICE_STRIP_MAX_LABEL_WORDS} 词：${idn.voiceDescriptionLabel}`);
      }
      if (/[\u3400-\u9fff]/.test(idn.voiceDescriptionLabel)) {
        errors.push('voiceDescriptionLabel 必须为英文（入图中文易崩字）');
      }
    }
    if (!idn.voiceDescription) {
      (production ? errors : warnings).push('缺少完整 Voice Description（2–4 句英文，纯文本不进图）');
    } else {
      const n = countSentences(idn.voiceDescription);
      if (n < 2 || n > 4) errors.push(`voiceDescription 须为 2–4 句英文（当前 ${n} 句）`);
      if (/[\u3400-\u9fff]/.test(idn.voiceDescription)) {
        errors.push('voiceDescription 必须为英文纯文本');
      }
    }
  }
  if (!idn.waveformAnchor) {
    (production ? errors : warnings).push(
      isWardrobeReuse
        ? '换装造型缺少 waveformAnchor（须沿用第一套同一条声纹波形）'
        : '缺少图底声纹波形锚 waveformAnchor',
    );
  }
  if (!idn.hasReferenceAudio && !idn.hasTtsVoiceId) {
    warnings.push('无参考音频（voice_audio_url）且无 TTS 音频 ID（voiceId），声线未锁定');
  }
  return { ok: errors.length === 0, errors, warnings, identity: idn };
}

/**
 * Compiles the field bottom-strip prompt lines for a character sheet.
 * The full voiceDescription is deliberately NOT included (text-only handoff).
 */
export function compileVoiceStripPromptLines(charOrNode = {}) {
  const idn = normalizeVoiceIdentity(charOrNode);
  if (idn.reuseVoiceFrom) {
    return [
      '图底横向细节条（换装造型，高度≤画面6%）：仅沿用第一套造型同一条声纹波形/频谱可视化图形（非文字视觉锚），不重复渲染音色速览标签，全图零文字（no text at all in this wardrobe variant）。',
    ];
  }
  const label = idn.voiceDescriptionLabel || '<voiceDescriptionLabel ≤8 English words>';
  return [
    `图底横向细节条（高度≤画面6%）：左侧声纹波形/频谱可视化图形（voiceprint waveform anchor, non-text visual anchor），右侧英文音色速览标签「${label}」——这是全图唯一允许入图的文字（the ONLY text allowed in the image），须清晰正确渲染于图底部。`,
    '除图底条外无字无水印（全图零其他文字）：不标角色名/编号/视角名，不加水印/logo（no other text, no labels, no watermark）；完整 Voice Description 为纯文本交接，禁止渲染进图。',
  ];
}

// ---------------------------------------------------------------------------
// 2. Dubbing Instruction & Emotion Markup
// ---------------------------------------------------------------------------

/**
 * Normalizes dubbing instruction from either a structured object or free-text string.
 */
export function normalizeDubbingInstruction(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const pace = cleanStr(raw.pace ?? raw.speed ?? raw.rate);
    const pause = cleanStr(raw.pause ?? raw.pauses);
    const timbre = cleanStr(raw.timbre ?? raw.tone ?? raw.voiceQuality);
    const breath = cleanStr(raw.breath ?? raw.breathing);
    const emphasis = cleanStr(raw.emphasis ?? raw.stress);
    const note = cleanStr(raw.note ?? raw.raw ?? raw.instruction ?? raw.text);
    const hasStructured = Boolean(pace || pause || timbre || breath || emphasis);
    return {
      pace,
      pause,
      timbre,
      breath,
      emphasis,
      note,
      hasContent: hasStructured || Boolean(note),
    };
  }

  const text = cleanStr(raw);
  if (!text) {
    return {
      pace: '',
      pause: '',
      timbre: '',
      breath: '',
      emphasis: '',
      note: '',
      hasContent: false,
    };
  }

  // Extract lightweight key:value hints from free text like "语速:较慢 停顿:句尾半拍 音色:冷峻低音 气息:克制 重音:名字"
  const pick = (patterns) => {
    for (const re of patterns) {
      const m = re.exec(text);
      if (m && m[1]) return cleanStr(m[1]);
    }
    return '';
  };

  return {
    pace: pick([/(?:语速|节奏)[：:]\s*([^\s，,；;]+)/]),
    pause: pick([/(?:停顿|留白)[：:]\s*([^\s，,；;]+)/]),
    timbre: pick([/(?:音色|声线)[：:]\s*([^\s，,；;]+)/]),
    breath: pick([/(?:气息|呼吸)[：:]\s*([^\s，,；;]+)/]),
    emphasis: pick([/(?:重音|强调)[：:]\s*([^\s，,；;]+)/]),
    note: text,
    hasContent: true,
  };
}

/**
 * Formats a structured dubbing instruction into a concise readable prompt string.
 */
export function formatDubbingPromptText(dubbingInput) {
  const d = normalizeDubbingInstruction(dubbingInput);
  if (!d.hasContent) return '';
  const parts = [];
  if (d.pace) parts.push(`语速:${d.pace}`);
  if (d.pause) parts.push(`停顿:${d.pause}`);
  if (d.timbre) parts.push(`音色:${d.timbre}`);
  if (d.breath) parts.push(`气息:${d.breath}`);
  if (d.emphasis) parts.push(`重音:${d.emphasis}`);
  if (parts.length > 0) {
    if (d.note && !parts.every((p) => d.note.includes(p.split(':')[1]))) {
      return `${parts.join(' · ')}（${d.note}）`;
    }
    return parts.join(' · ');
  }
  return d.note;
}

/**
 * Parses inline dialogue voice markup:
 *  - **word** -> stress word
 *  - [停顿] / [[停顿:0.5s]] -> pause marker
 *  - {{气息:喘息}} -> breath cue
 */
export function parseInlineVoiceMarkup(dialogue = '') {
  const text = String(dialogue ?? '');
  const stressWords = [];
  const pauseMarks = [];
  const breathCues = [];

  for (const m of text.matchAll(/\*\*([^*]+)\*\*/g)) {
    const w = cleanStr(m[1]);
    if (w) stressWords.push(w);
  }
  for (const m of text.matchAll(/\[\[?\s*停顿(?:\s*[：:]\s*([^\]]+))?\s*\]?\]/g)) {
    pauseMarks.push(cleanStr(m[1]) || '0.5s');
  }
  for (const m of text.matchAll(/\{\{\s*气息\s*[：:]\s*([^}]+)\s*\}\}/g)) {
    const b = cleanStr(m[1]);
    if (b) breathCues.push(b);
  }

  const plainText = text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\[\[?\s*停顿(?:\s*[：:]\s*[^\]]+)?\s*\]?\]/g, '')
    .replace(/\{\{\s*气息\s*[：:]\s*[^}]+\s*\}\}/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return { plainText, stressWords, pauseMarks, breathCues };
}

/**
 * Normalizes per-shot emotion markup (tag, intensity 1..5, stress/pause markers).
 */
export function normalizeShotEmotionMarkup(raw, fallbackDialogue = '') {
  const parsedInline = parseInlineVoiceMarkup(fallbackDialogue);

  if (typeof raw === 'string') {
    const s = cleanStr(raw);
    const intMatch = /([1-5])\s*\/\s*5|强度\s*[：:]?\s*([1-5])/.exec(s);
    const intensity = intMatch ? Number(intMatch[1] || intMatch[2]) : null;
    const emotion = EMOTION_TAGS.find((tag) => s.includes(tag)) || s.replace(/[（(].*?[)）]/g, '').trim();
    return {
      emotion,
      intensity: intensity ?? (emotion ? 3 : null),
      stressWords: parsedInline.stressWords,
      pauseMarks: parsedInline.pauseMarks,
      breathCues: parsedInline.breathCues,
      note: s,
      hasContent: Boolean(emotion || intensity || parsedInline.stressWords.length || parsedInline.pauseMarks.length),
    };
  }

  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const emotion = cleanStr(obj.emotion ?? obj.label ?? obj.tag);
  const rawInt = toFiniteNum(obj.intensity ?? obj.level);
  const intensity = rawInt !== null ? Math.min(5, Math.max(1, Math.round(rawInt))) : null;

  const extraStress = Array.isArray(obj.stressWords)
    ? obj.stressWords.map(cleanStr).filter(Boolean)
    : cleanStr(obj.stressWords).split(/[,，、;；]/).map(cleanStr).filter(Boolean);
  const extraPause = Array.isArray(obj.pauseMarks)
    ? obj.pauseMarks.map(cleanStr).filter(Boolean)
    : cleanStr(obj.pauseMarks).split(/[,，、;；]/).map(cleanStr).filter(Boolean);
  const extraBreath = Array.isArray(obj.breathCues)
    ? obj.breathCues.map(cleanStr).filter(Boolean)
    : cleanStr(obj.breathCues).split(/[,，、;；]/).map(cleanStr).filter(Boolean);

  const stressWords = Array.from(new Set([...extraStress, ...parsedInline.stressWords]));
  const pauseMarks = Array.from(new Set([...extraPause, ...parsedInline.pauseMarks]));
  const breathCues = Array.from(new Set([...extraBreath, ...parsedInline.breathCues]));
  const note = cleanStr(obj.note);

  return {
    emotion,
    intensity,
    stressWords,
    pauseMarks,
    breathCues,
    note,
    hasContent: Boolean(emotion || intensity !== null || stressWords.length || pauseMarks.length || note),
  };
}

/**
 * Coordinates per-shot emotion markup with segmentPrompt fields (emotionBeat / bgmPrompt / sfx).
 * Preserves any existing timed `segments` array untouched.
 */
export function syncEmotionWithLong(shot = {}, emotionMarkupInput) {
  const em = normalizeShotEmotionMarkup(
    emotionMarkupInput !== undefined ? emotionMarkupInput : (shot.emotionMarkup || shot.emotionBeat),
    shot.dialogue || ''
  );

  // Format compatible with segmentPrompt emotionBeat string display
  const beatParts = [];
  if (em.intensity !== null) beatParts.push(`强度 ${em.intensity}/5`);
  if (em.emotion) beatParts.push(em.emotion);
  if (em.stressWords.length > 0) beatParts.push(`重音:${em.stressWords.join('/')}`);
  if (em.pauseMarks.length > 0) beatParts.push(`停顿:${em.pauseMarks.join('/')}`);
  const formattedBeat = beatParts.join(' · ');

  return {
    ...shot,
    emotionMarkup: em,
    emotionBeat: formattedBeat || shot.emotionBeat || '',
    bgmPrompt: cleanStr(shot.bgmPrompt || ''),
    sfx: cleanStr(shot.sfx || ''),
  };
}

// ---------------------------------------------------------------------------
// 3. Character & Per-Shot Voice Binding + Bidirectional Sync
// ---------------------------------------------------------------------------

/**
 * Normalizes a character's voice record (from canvas character_card node or episodeSpec.characters).
 */
export function normalizeCharacterVoice(charOrNode = {}) {
  const isNode = Boolean(charOrNode && charOrNode.data && typeof charOrNode.data === 'object');
  const d = isNode ? charOrNode.data : charOrNode;
  const characterId = cleanStr(charOrNode.characterId || charOrNode.id || d.characterId || d.id);
  const name = cleanStr(charOrNode.title || charOrNode.name || d.name || d.slotTag || characterId);
  const sample = validateVoiceSample({
    voiceSampleUrl: d.voiceSampleUrl ?? d.voice_audio_url ?? d.voiceAudioUrl ?? d.refAudioPath ?? '',
    voiceSampleLabel: d.voiceSampleLabel ?? '',
    voiceSampleDurationSec: d.voiceSampleDurationSec ?? d.sampleDurationSec ?? null,
    format: d.voiceSampleFormat ?? '',
  });
  const dubbingConfig = normalizeDubbingInstruction(d.dubbingConfig ?? d.dubbingInstruction ?? d.defaultStyle ?? '');
  const dubbingInstruction = cleanStr(typeof d.dubbingInstruction === 'string' ? d.dubbingInstruction : '') || formatDubbingPromptText(dubbingConfig);

  const identity = normalizeVoiceIdentity(d);
  return {
    characterId,
    name,
    ...identity,
    voiceSampleUrl: sample.url,
    voiceSampleLabel: sample.label,
    voiceSampleFormat: sample.format,
    voiceSampleDurationSec: sample.durationSec,
    availability: sample.availability,
    sampleValidation: sample,
    dubbingInstruction,
    dubbingConfig,
  };
}

/**
 * Normalizes a per-shot voiceover binding record.
 */
export function normalizeShotVoiceBinding(shot = {}) {
  const isNode = Boolean(shot && shot.data && typeof shot.data === 'object');
  const d = isNode ? shot.data : shot;
  const shotId = cleanStr(shot.shotId || shot.id || d.shotId);
  const title = cleanStr(shot.title || d.title || shotId);
  const dialogue = cleanStr(d.dialogue ?? shot.dialogue ?? '');
  const shotDurationSec = toFiniteNum(d.durationSec ?? d.duration ?? shot.durationSec);
  const rawStatus = cleanStr(d.voiceStatus ?? shot.voiceStatus).toLowerCase();
  const voiceAudioUrl = cleanStr(d.voiceAudioUrl ?? shot.voiceAudioUrl ?? '');
  const voiceTakeId = cleanStr(d.voiceTakeId ?? shot.voiceTakeId ?? '');
  const voiceDurationSec = toFiniteNum(d.voiceDurationSec ?? shot.voiceDurationSec);
  const speakerId = cleanStr(d.speakerId ?? d.boundCharacterId ?? shot.speakerId ?? '');
  const boundSampleUrl = cleanStr(d.boundSampleUrl ?? d.voiceSampleUrl ?? shot.boundSampleUrl ?? '');
  const boundSampleLabel = cleanStr(d.boundSampleLabel ?? d.voiceSampleLabel ?? shot.boundSampleLabel ?? '');
  const dubbingConfig = normalizeDubbingInstruction(d.dubbingConfig ?? d.dubbingInstruction ?? d.voicePerformance ?? '');
  const dubbingInstruction = cleanStr(typeof d.dubbingInstruction === 'string' ? d.dubbingInstruction : '') || formatDubbingPromptText(dubbingConfig);
  const emotionMarkup = normalizeShotEmotionMarkup(d.emotionMarkup ?? shot.emotionMarkup ?? d.emotionBeat, dialogue);

  let voiceStatus = DUBBING_STATUS_SET.has(rawStatus) ? rawStatus : '';
  if (!voiceStatus) {
    voiceStatus = voiceAudioUrl ? 'ready' : 'unassigned';
  }

  return {
    shotId,
    title,
    dialogue,
    hasDialogue: dialogue.length > 0,
    shotDurationSec,
    speakerId,
    boundSampleUrl,
    boundSampleLabel,
    voiceAudioUrl,
    voiceTakeId,
    voiceStatus,
    voiceDurationSec,
    dubbingInstruction,
    dubbingConfig,
    emotionMarkup,
    emotionBeat: cleanStr(d.emotionBeat ?? shot.emotionBeat ?? ''),
    bgmPrompt: cleanStr(d.bgmPrompt ?? shot.bgmPrompt ?? ''),
    sfx: cleanStr(d.sfx ?? shot.sfx ?? ''),
  };
}

/**
 * Bidirectional sync between canvas nodes (`character_card` & shot/script/video nodes)
 * and `episodeSpec` (`characters` & `shots`). Non-destructive: keeps existing fields intact.
 */
export function syncVoiceBetweenCanvasAndSpec(nodes = [], episodeSpec = {}) {
  const clonedNodes = (nodes || []).map((n) => ({
    ...n,
    data: n && n.data ? { ...n.data } : {},
  }));
  const spec = episodeSpec && typeof episodeSpec === 'object' ? { ...episodeSpec } : {};
  const specChars = Array.isArray(spec.characters)
    ? spec.characters.map((c) => ({ ...c }))
    : [];
  const specShots = Array.isArray(spec.shots)
    ? spec.shots.map((s) => ({ ...s }))
    : [];

  const charById = new Map();
  for (const c of specChars) {
    if (c.id) charById.set(c.id, c);
  }
  const charNodeById = new Map();
  for (const n of clonedNodes) {
    if (n.type === 'character_card') {
      const id = cleanStr(n.data.characterId || n.id);
      if (id) charNodeById.set(id, n);
    }
  }

  // 1) Sync characters: canvas -> spec & spec -> canvas for missing fields
  let syncedCharacters = 0;
  for (const n of clonedNodes) {
    if (n.type !== 'character_card') continue;
    const id = cleanStr(n.data.characterId || n.id);
    if (!id) continue;
    let c = charById.get(id);
    if (!c) {
      c = { id, name: cleanStr(n.title || n.data.name || id) };
      specChars.push(c);
      charById.set(id, c);
    }
    const nodeUrl = cleanStr(n.data.voiceSampleUrl);
    const specUrl = cleanStr(c.voiceSampleUrl || c.refAudioPath);
    if (nodeUrl) {
      c.voiceSampleUrl = nodeUrl;
      c.refAudioPath = nodeUrl;
    } else if (specUrl) {
      n.data.voiceSampleUrl = specUrl;
    }
    const nodeLbl = cleanStr(n.data.voiceSampleLabel);
    const specLbl = cleanStr(c.voiceSampleLabel);
    if (nodeLbl) c.voiceSampleLabel = nodeLbl;
    else if (specLbl) n.data.voiceSampleLabel = specLbl;

    const nodeDub = cleanStr(n.data.dubbingInstruction);
    const specDub = cleanStr(c.dubbingInstruction);
    if (nodeDub) c.dubbingInstruction = nodeDub;
    else if (specDub) n.data.dubbingInstruction = specDub;

    for (const f of ['voiceDescription','voiceDescriptionLabel','waveformAnchor','reuseVoiceFrom','voice_audio_url','voice_audio_name','voiceId','ttsVoiceId']) {
      const nv = cleanStr(n.data[f]);
      const sv = cleanStr(c[f]);
      if (nv) c[f] = nv;
      else if (sv) n.data[f] = sv;
    }
    if (cleanStr(c.voice_audio_url) && !cleanStr(c.voiceSampleUrl)) {
      c.voiceSampleUrl = cleanStr(c.voice_audio_url);
      c.refAudioPath = cleanStr(c.voice_audio_url);
    }
    if (n.data.dubbingConfig) c.dubbingConfig = n.data.dubbingConfig;
    else if (c.dubbingConfig) n.data.dubbingConfig = c.dubbingConfig;

    if (n.data.voiceSampleDurationSec !== undefined) c.voiceSampleDurationSec = n.data.voiceSampleDurationSec;
    else if (c.voiceSampleDurationSec !== undefined) n.data.voiceSampleDurationSec = c.voiceSampleDurationSec;

    syncedCharacters += 1;
  }

  // 2) Sync shots: spec -> canvas & canvas -> spec
  const shotById = new Map();
  for (const s of specShots) {
    if (s.shotId) shotById.set(s.shotId, s);
  }

  let syncedShots = 0;
  for (const n of clonedNodes) {
    if (n.type !== 'script' && n.type !== 'video' && n.type !== 'audio') continue;
    const shotId = cleanStr(n.data.shotId || n.id);
    if (!shotId) continue;
    const s = shotById.get(shotId);
    if (!s) continue;

    // voiceAudioUrl / takeId / status / durationSec
    if (cleanStr(n.data.voiceAudioUrl)) s.voiceAudioUrl = cleanStr(n.data.voiceAudioUrl);
    else if (cleanStr(s.voiceAudioUrl)) n.data.voiceAudioUrl = cleanStr(s.voiceAudioUrl);

    if (cleanStr(n.data.voiceTakeId)) s.voiceTakeId = cleanStr(n.data.voiceTakeId);
    else if (cleanStr(s.voiceTakeId)) n.data.voiceTakeId = cleanStr(s.voiceTakeId);

    if (cleanStr(n.data.voiceStatus)) s.voiceStatus = cleanStr(n.data.voiceStatus);
    else if (cleanStr(s.voiceStatus)) n.data.voiceStatus = cleanStr(s.voiceStatus);

    if (n.data.voiceDurationSec !== undefined && n.data.voiceDurationSec !== null && n.data.voiceDurationSec !== '') {
      s.voiceDurationSec = Number(n.data.voiceDurationSec);
    } else if (s.voiceDurationSec !== undefined && s.voiceDurationSec !== null && s.voiceDurationSec !== '') {
      n.data.voiceDurationSec = Number(s.voiceDurationSec);
    }

    if (n.data.emotionMarkup) s.emotionMarkup = n.data.emotionMarkup;
    else if (s.emotionMarkup) n.data.emotionMarkup = s.emotionMarkup;

    if (cleanStr(n.data.emotionBeat)) s.emotionBeat = cleanStr(n.data.emotionBeat);
    else if (cleanStr(s.emotionBeat)) n.data.emotionBeat = cleanStr(s.emotionBeat);

    const speakerId = cleanStr(n.data.speakerId || s.speakerId);
    if (speakerId) {
      s.speakerId = speakerId;
      n.data.speakerId = speakerId;
      const char = charById.get(speakerId);
      if (char && !cleanStr(s.boundSampleUrl) && cleanStr(char.voiceSampleUrl)) {
        s.boundSampleUrl = cleanStr(char.voiceSampleUrl);
        s.boundSampleLabel = cleanStr(char.voiceSampleLabel);
        n.data.boundSampleUrl = s.boundSampleUrl;
        n.data.boundSampleLabel = s.boundSampleLabel;
      }
      if (char) {
        const refUrl = cleanStr(char.voice_audio_url || char.voiceSampleUrl);
        if (refUrl && !cleanStr(s.voice_audio_url)) {
          s.voice_audio_url = refUrl;
          s.voice_audio_name = cleanStr(char.voice_audio_name);
          n.data.voice_audio_url = s.voice_audio_url;
          n.data.voice_audio_name = s.voice_audio_name;
        }
        const ttsId = cleanStr(char.voiceId || char.ttsVoiceId);
        if (ttsId && !cleanStr(s.ttsVoiceId)) {
          s.ttsVoiceId = ttsId;
          if (!cleanStr(s.voiceId)) s.voiceId = ttsId;
          n.data.ttsVoiceId = ttsId;
        }
      }
    }
    syncedShots += 1;
  }

  return {
    ok: true,
    syncedCharacters,
    syncedShots,
    nodes: clonedNodes,
    episodeSpec: {
      ...spec,
      characters: specChars,
      shots: specShots,
    },
  };
}

/**
 * Builds a queue task payload aligned with P1's fixed-engine protocol (modality: 'audio').
 * Does not modify or override executorProtocol.js engine mappings.
 */
export function buildVoiceDubbingQueueTask(shotInput = {}, characterInput = {}) {
  const shot = normalizeShotVoiceBinding(shotInput);
  const char = normalizeCharacterVoice(characterInput);
  const dubText = shot.dubbingInstruction || char.dubbingInstruction;
  const emoText = shot.emotionMarkup.hasContent
    ? [shot.emotionMarkup.emotion, shot.emotionMarkup.intensity ? `${shot.emotionMarkup.intensity}/5` : ''].filter(Boolean).join(' ')
    : '';
  return {
    modality: 'audio',
    nodeId: shot.shotId,
    title: `配音 · ${shot.title || shot.shotId}`,
    prompt: [
      char.name ? `角色：${char.name}` : '',
      shot.dialogue ? `台词：${shot.dialogue}` : '',
      dubText ? `配音指令：${dubText}` : '',
      emoText ? `情绪标注：${emoText}` : '',
    ].filter(Boolean).join('\n'),
    meta: {
      shotId: shot.shotId,
      speakerId: shot.speakerId || char.characterId,
      voiceSampleUrl: shot.boundSampleUrl || char.voiceSampleUrl,
      voiceSampleLabel: shot.boundSampleLabel || char.voiceSampleLabel,
      voice_audio_url: char.voice_audio_url || shot.boundSampleUrl || '',
      voice_audio_name: char.voice_audio_name || '',
      referenceAudioUrls: [char.voice_audio_url || shot.boundSampleUrl].filter(Boolean),
      voiceId: char.voiceId || '',
      ttsVoiceId: char.ttsVoiceId || char.voiceId || '',
      ttsVoiceIds: (char.ttsVoiceId || char.voiceId)
        ? [{ ...(char.characterId ? { nodeId: char.characterId } : {}), ...(char.name ? { title: char.name } : {}), voiceId: char.voiceId || char.ttsVoiceId, ttsVoiceId: char.ttsVoiceId || char.voiceId }]
        : [],
      voiceDescription: char.voiceDescription || '',
      voiceDescriptionLabel: char.voiceDescriptionLabel || '',
      emotionMarkup: shot.emotionMarkup,
      targetDurationSec: shot.shotDurationSec,
    },
  };
}

// ---------------------------------------------------------------------------
// 4. Voice QC Engine
// ---------------------------------------------------------------------------

/**
 * Runs Voice QC across characters and shots.
 */
export function runVoiceQc(input = {}) {
  const toleranceSec = toFiniteNum(input.toleranceSec) ?? DEFAULT_DURATION_TOLERANCE_SEC;
  const toleranceRatio = toFiniteNum(input.toleranceRatio) ?? DEFAULT_DURATION_TOLERANCE_RATIO;

  const characters = (Array.isArray(input.characters) ? input.characters : []).map(normalizeCharacterVoice);
  const shots = (Array.isArray(input.shots) ? input.shots : []).map(normalizeShotVoiceBinding);

  const charById = new Map();
  for (const c of characters) {
    if (c.characterId) charById.set(c.characterId, c);
  }

  const issues = [];
  const addIssue = (issue) => issues.push(issue);

  for (const c of characters) {
    const identityCheck = validateVoiceIdentity(c, { production: Boolean(input.production) });
    for (const msg of identityCheck.errors) {
      addIssue({
        code: 'VOICE_STRIP_INVALID',
        severity: 'error',
        scope: 'character',
        characterId: c.characterId,
        shotId: null,
        message: `角色「${c.name || c.characterId}」${msg}`,
      });
    }
    if (!c.hasReferenceAudio && !c.hasTtsVoiceId) {
      addIssue({
        code: 'VOICE_IDENTITY_UNLOCKED',
        severity: 'warn',
        scope: 'character',
        characterId: c.characterId,
        shotId: null,
        message: `角色「${c.name || c.characterId}」无参考音频且无 TTS 音频 ID，声线未锁定`,
      });
    }
    if (c.availability === 'missing' && !c.hasTtsVoiceId) {
      addIssue({
        code: 'VOICE_SAMPLE_MISSING',
        severity: 'warn',
        scope: 'character',
        characterId: c.characterId,
        shotId: null,
        message: `角色「${c.name || c.characterId}」缺少声音样本（voiceSampleUrl）`,
      });
    } else if (c.availability === 'invalid' || c.availability === 'unsupported_format') {
      addIssue({
        code: 'VOICE_SAMPLE_INVALID',
        severity: 'error',
        scope: 'character',
        characterId: c.characterId,
        shotId: null,
        message: `角色「${c.name || c.characterId}」声音样本不可用：${c.sampleValidation.errors.join('；')}`,
      });
    }
    if (!c.dubbingInstruction) {
      addIssue({
        code: 'DUBBING_INSTRUCTION_MISSING',
        severity: 'info',
        scope: 'character',
        characterId: c.characterId,
        shotId: null,
        message: `角色「${c.name || c.characterId}」尚未配置配音指令`,
      });
    }
  }

  const samplesByChar = new Map();
  const shotReports = [];

  for (const s of shots) {
    const shotIssues = [];
    const char = s.speakerId ? charById.get(s.speakerId) || null : null;
    const effectiveSampleUrl = s.boundSampleUrl || char?.voiceSampleUrl || '';

    if (s.speakerId && effectiveSampleUrl) {
      if (!samplesByChar.has(s.speakerId)) samplesByChar.set(s.speakerId, []);
      samplesByChar.get(s.speakerId).push({ shotId: s.shotId, sampleUrl: effectiveSampleUrl });
    }

    if (s.hasDialogue) {
      if (!s.voiceAudioUrl || s.voiceStatus === 'failed') {
        const issue = {
          code: 'SHOT_VOICE_AUDIO_MISSING',
          severity: 'error',
          scope: 'shot',
          characterId: s.speakerId || null,
          shotId: s.shotId,
          message: s.voiceStatus === 'failed'
            ? `镜头「${s.title}」配音状态为 failed，需重新生成或绑定有效音频`
            : `镜头「${s.title}」存在台词但缺少逐镜配音音频（voiceAudioUrl）`,
        };
        addIssue(issue);
        shotIssues.push(issue);
      }

      if (!s.dubbingInstruction && !(char && char.dubbingInstruction)) {
        const issue = {
          code: 'DUBBING_INSTRUCTION_MISSING',
          severity: 'info',
          scope: 'shot',
          characterId: s.speakerId || null,
          shotId: s.shotId,
          message: `镜头「${s.title}」有台词但未配置配音指令`,
        };
        addIssue(issue);
        shotIssues.push(issue);
      }

      if (!s.emotionMarkup.hasContent) {
        const issue = {
          code: 'EMOTION_MARKUP_MISSING',
          severity: 'info',
          scope: 'shot',
          characterId: s.speakerId || null,
          shotId: s.shotId,
          message: `镜头「${s.title}」有台词但缺少情绪标注`,
        };
        addIssue(issue);
        shotIssues.push(issue);
      }

      if (s.speakerId && !effectiveSampleUrl && !(char && char.hasTtsVoiceId)) {
        const alreadyWarnedChar = issues.some(
          (it) => it.code === 'VOICE_SAMPLE_MISSING' && it.characterId === s.speakerId
        );
        if (!alreadyWarnedChar) {
          const issue = {
            code: 'VOICE_SAMPLE_MISSING',
            severity: 'warn',
            scope: 'shot',
            characterId: s.speakerId,
            shotId: s.shotId,
            message: `镜头「${s.title}」绑定角色「${s.speakerId}」缺少声音样本`,
          };
          addIssue(issue);
          shotIssues.push(issue);
        }
      }
    }

    if (s.voiceDurationSec !== null && s.shotDurationSec !== null && s.shotDurationSec > 0) {
      const diffSec = Math.round((s.voiceDurationSec - s.shotDurationSec) * 100) / 100;
      const absDiff = Math.abs(diffSec);
      const allowedSec = Math.max(toleranceSec, s.shotDurationSec * toleranceRatio);
      if (absDiff > allowedSec) {
        const isTruncateRisk = diffSec > allowedSec;
        const issue = {
          code: 'VOICE_DURATION_MISMATCH',
          severity: isTruncateRisk ? 'error' : 'warn',
          scope: 'shot',
          characterId: s.speakerId || null,
          shotId: s.shotId,
          voiceDurationSec: s.voiceDurationSec,
          shotDurationSec: s.shotDurationSec,
          diffSec,
          allowedSec: Math.round(allowedSec * 100) / 100,
          message: isTruncateRisk
            ? `镜头「${s.title}」配音时长 ${s.voiceDurationSec}s 超出镜头时长 ${s.shotDurationSec}s（偏差 +${diffSec}s，存在截断风险）`
            : `镜头「${s.title}」配音时长 ${s.voiceDurationSec}s 短于镜头时长 ${s.shotDurationSec}s（偏差 ${diffSec}s）`,
        };
        addIssue(issue);
        shotIssues.push(issue);
      }
    }

    shotReports.push({
      shotId: s.shotId,
      title: s.title,
      hasDialogue: s.hasDialogue,
      speakerId: s.speakerId,
      voiceStatus: s.voiceStatus,
      voiceAudioUrl: s.voiceAudioUrl,
      voiceDurationSec: s.voiceDurationSec,
      shotDurationSec: s.shotDurationSec,
      emotionLabel: s.emotionMarkup.emotion,
      emotionIntensity: s.emotionMarkup.intensity,
      passed: !shotIssues.some((it) => it.severity === 'error'),
      issues: shotIssues,
    });
  }

  for (const [charId, bindings] of samplesByChar.entries()) {
    const distinctUrls = Array.from(new Set(bindings.map((b) => b.sampleUrl)));
    if (distinctUrls.length > 1) {
      const charName = charById.get(charId)?.name || charId;
      const shotIds = bindings.map((b) => b.shotId);
      const issue = {
        code: 'VOICE_SAMPLE_INCONSISTENT',
        severity: 'error',
        scope: 'character',
        characterId: charId,
        shotId: null,
        shotIds,
        sampleUrls: distinctUrls,
        message: `角色「${charName}」在多个镜头中绑定了不一致的声音样本（共 ${distinctUrls.length} 个不同样本）：${shotIds.join(', ')}`,
      };
      addIssue(issue);
      for (const rep of shotReports) {
        if (rep.speakerId === charId) {
          rep.passed = false;
          rep.issues.push(issue);
        }
      }
    }
  }

  const dialogueShots = shots.filter((s) => s.hasDialogue);
  const voicedShots = dialogueShots.filter((s) => Boolean(s.voiceAudioUrl) && s.voiceStatus !== 'failed');
  const approvedShots = dialogueShots.filter((s) => s.voiceStatus === 'approved');
  const passedDialogueShots = shotReports.filter((r) => r.hasDialogue && r.passed);
  const charactersWithSample = characters.filter((c) => c.availability === 'ready');

  const readinessRate = dialogueShots.length === 0
    ? 1
    : Math.round((voicedShots.length / dialogueShots.length) * 1000) / 1000;
  const passRate = dialogueShots.length === 0
    ? 1
    : Math.round((passedDialogueShots.length / dialogueShots.length) * 1000) / 1000;

  const issuesByCode = {};
  for (const it of issues) {
    issuesByCode[it.code] = (issuesByCode[it.code] || 0) + 1;
  }

  const errorCount = issues.filter((it) => it.severity === 'error').length;
  const warnCount = issues.filter((it) => it.severity === 'warn').length;
  const infoCount = issues.filter((it) => it.severity === 'info').length;

  return {
    ok: errorCount === 0,
    summary: {
      totalCharacters: characters.length,
      charactersWithSample: charactersWithSample.length,
      totalShots: shots.length,
      dialogueShots: dialogueShots.length,
      voicedShots: voicedShots.length,
      approvedShots: approvedShots.length,
      readinessRate,
      passRate,
      errorCount,
      warnCount,
      infoCount,
      issuesByCode,
    },
    issues,
    shotReports,
  };
}
