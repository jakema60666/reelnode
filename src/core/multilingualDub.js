/**
 * Multilingual dub tracks: one dialogue timeline, many language tracks.
 *
 * Each line carries the source text plus per-language slots
 * { text, ttsVoiceId, referenceAudioUrl, status }. Voice binding
 * resolves language override -> character voiceId / reference audio,
 * so the existing voice-identity fields (voiceId alias ttsVoiceId,
 * voice_audio_url) are the single source of truth. Lip-sync timing
 * markers are derived deterministically from the translated text
 * (mouth open/close beats across the line window) unless explicit
 * markers are supplied. SRT export is per language; a missing
 * translation is reported, never silently filled with source text
 * unless the caller explicitly asks for source fallback.
 */

export const DUB_SCHEMA = 'reelnode-dub-tracks/v1';

function clean(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function num(value, fallback = NaN) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** Mouth-beat markers across [startSec, endSec] for a spoken text. */
export function deriveLipSyncMarkers(text, startSec, endSec) {
  const spoken = clean(text).replace(/\s+/g, '');
  const start = num(startSec, 0);
  const end = num(endSec, start);
  if (!spoken || !(end > start)) return [];
  // One open/close beat per ~2 spoken units, capped so markers stay
  // usable as timing hints rather than per-frame noise.
  const beats = Math.max(1, Math.min(24, Math.ceil(spoken.length / 2)));
  const span = end - start;
  const markers = [];
  for (let i = 0; i < beats; i += 1) {
    const t = start + (span * i) / beats;
    markers.push({
      t: Number(t.toFixed(3)),
      mouth: i % 2 === 0 ? 'open' : 'close',
      intensity: i % 2 === 0 ? 0.8 : 0.25,
    });
  }
  markers.push({ t: Number(end.toFixed(3)), mouth: 'close', intensity: 0 });
  return markers;
}

function characterIndex(characters) {
  const map = new Map();
  for (const c of Array.isArray(characters) ? characters : []) {
    if (!c || typeof c !== 'object') continue;
    const id = clean(c.id || c.characterId);
    const name = clean(c.name);
    const voiceId = clean(c.voiceId || c.ttsVoiceId);
    const referenceAudioUrl = clean(c.referenceAudioUrl || c.voice_audio_url || c.voiceAudioUrl);
    const entry = { id, name, voiceId, referenceAudioUrl };
    if (id) map.set(id, entry);
    if (name) map.set(name, entry);
  }
  return map;
}

/**
 * Normalize dialogue lines into dub tracks.
 * Input: { sourceLanguage='zh', languages=['en',...], characters=[],
 *   lines: [{ id, speakerId|speaker, startSec, endSec, text,
 *             translations: { [lang]: string | {text, ttsVoiceId,
 *               referenceAudioUrl, lipSyncMarkers} } }],
 *   requireComplete=false }
 */
export function normalizeDubTracks(input = {}) {
  const sourceLanguage = clean(input.sourceLanguage) || 'zh';
  const languages = [...new Set((Array.isArray(input.languages) ? input.languages : [])
    .map((l) => clean(l).toLowerCase()).filter(Boolean))];
  const chars = characterIndex(input.characters);
  const linesIn = Array.isArray(input.lines) ? input.lines : [];
  const errors = [];
  const warnings = [];
  if (linesIn.length === 0) {
    errors.push({ code: 'DUB_LINES_EMPTY', message: '配音轨需要至少一行台词' });
  }
  const seenIds = new Set();
  const lines = [];
  linesIn.forEach((raw, i) => {
    const line = raw && typeof raw === 'object' ? raw : {};
    const id = clean(line.id) || `line_${i + 1}`;
    if (seenIds.has(id)) errors.push({ code: 'DUB_LINE_ID_DUPLICATE', message: `台词行 id 重复：${id}` });
    seenIds.add(id);
    const speakerId = clean(line.speakerId || line.characterId);
    const speaker = clean(line.speaker || line.speakerName);
    const startSec = num(line.startSec ?? line.start, NaN);
    const endSec = num(line.endSec ?? line.end, NaN);
    const text = clean(line.text || line.sourceText);
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || !(endSec > startSec) || startSec < 0) {
      errors.push({ code: 'DUB_LINE_TIMING_INVALID', message: `台词行 ${id} 时间窗非法：${startSec}–${endSec}` });
    }
    if (!text) errors.push({ code: 'DUB_LINE_TEXT_EMPTY', message: `台词行 ${id} 源文本为空` });
    const character = chars.get(speakerId) || chars.get(speaker) || null;
    if ((speakerId || speaker) && chars.size > 0 && !character) {
      warnings.push({ code: 'DUB_SPEAKER_UNKNOWN', message: `台词行 ${id} 说话人不在角色表：${speakerId || speaker}` });
    }
    const translationsIn = line.translations && typeof line.translations === 'object' ? line.translations : {};
    const tracks = {};
    for (const lang of languages) {
      const slotRaw = translationsIn[lang];
      const slot = typeof slotRaw === 'string' ? { text: slotRaw }
        : (slotRaw && typeof slotRaw === 'object' ? slotRaw : {});
      const translated = clean(slot.text);
      const ttsVoiceId = clean(slot.ttsVoiceId || slot.voiceId) || (character ? character.voiceId : '');
      const referenceAudioUrl = clean(slot.referenceAudioUrl || slot.voice_audio_url)
        || (character ? character.referenceAudioUrl : '');
      const explicitMarkers = Array.isArray(slot.lipSyncMarkers) ? slot.lipSyncMarkers : null;
      tracks[lang] = {
        language: lang,
        text: translated,
        status: translated ? 'ready' : 'missing_translation',
        ttsVoiceId,
        voiceId: ttsVoiceId,
        referenceAudioUrl,
        voice_audio_url: referenceAudioUrl,
        voiceLocked: Boolean(ttsVoiceId || referenceAudioUrl),
        lipSyncMarkers: translated
          ? (explicitMarkers || deriveLipSyncMarkers(translated, startSec, endSec))
          : [],
      };
      if (!translated) {
        const issue = { code: 'DUB_TRANSLATION_MISSING', message: `台词行 ${id} 缺 ${lang} 译文`, lineId: id, language: lang };
        if (input.requireComplete === true) errors.push(issue); else warnings.push(issue);
      } else if (!tracks[lang].voiceLocked) {
        warnings.push({
          code: 'DUB_VOICE_UNLOCKED',
          message: `台词行 ${id}（${lang}）无参考音频且无 TTS voiceId，声线未锁定`,
          lineId: id, language: lang,
        });
      }
    }
    lines.push({
      id,
      speakerId: speakerId || (character ? character.id : ''),
      speaker: speaker || (character ? character.name : ''),
      startSec: Number.isFinite(startSec) ? startSec : 0,
      endSec: Number.isFinite(endSec) ? endSec : 0,
      sourceLanguage,
      text,
      tracks,
    });
  });
  lines.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  // Same-speaker overlap makes lip-sync/TTS scheduling ambiguous.
  for (let i = 1; i < lines.length; i += 1) {
    const prev = lines[i - 1];
    const cur = lines[i];
    if (cur.startSec < prev.endSec && cur.speakerId && cur.speakerId === prev.speakerId) {
      warnings.push({
        code: 'DUB_LINE_OVERLAP',
        message: `同一说话人台词重叠：${prev.id} 与 ${cur.id}`,
      });
    }
  }
  return {
    ok: errors.length === 0,
    schema: DUB_SCHEMA,
    sourceLanguage,
    languages,
    lines,
    errors,
    warnings,
  };
}

export function formatSrtTimestamp(sec) {
  const totalMs = Math.max(0, Math.round(num(sec, 0) * 1000));
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
}

/**
 * Build an SRT document for one language. Missing translations are
 * skipped and counted unless fallbackToSource is explicit.
 */
export function buildSrt(dub, language, { speakerPrefix = true, fallbackToSource = false } = {}) {
  const lang = clean(language).toLowerCase();
  const lines = dub && Array.isArray(dub.lines) ? dub.lines : [];
  const cues = [];
  let missing = 0;
  for (const line of lines) {
    const isSource = lang === clean(dub.sourceLanguage).toLowerCase() || !lang;
    const track = line.tracks ? line.tracks[lang] : null;
    let text = isSource ? line.text : (track ? track.text : '');
    if (!text && fallbackToSource) text = line.text;
    if (!text) { missing += 1; continue; }
    const body = speakerPrefix && line.speaker ? `${line.speaker}：${text}` : text;
    cues.push({
      index: cues.length + 1,
      lineId: line.id,
      startSec: line.startSec,
      endSec: line.endSec,
      text: body,
    });
  }
  const srt = cues.map((cue) => [
    String(cue.index),
    `${formatSrtTimestamp(cue.startSec)} --> ${formatSrtTimestamp(cue.endSec)}`,
    cue.text,
    '',
  ].join('\n')).join('\n');
  return { ok: true, language: lang || dub.sourceLanguage, cueCount: cues.length, missing, cues, srt };
}

/** One line + language -> TTS/lip-sync dispatch payload. */
export function compileDubDispatch(dub, lineId, language) {
  const lang = clean(language).toLowerCase();
  const line = (dub && Array.isArray(dub.lines) ? dub.lines : []).find((l) => l.id === lineId);
  if (!line) {
    return { ok: false, error: 'DUB_LINE_NOT_FOUND', code: 'DUB_LINE_NOT_FOUND', message: `配音行不存在：${lineId}` };
  }
  const isSource = lang === clean(dub.sourceLanguage).toLowerCase() || !lang;
  const track = isSource ? null : (line.tracks ? line.tracks[lang] : null);
  if (!isSource && (!track || !track.text)) {
    return {
      ok: false, error: 'DUB_TRANSLATION_MISSING', code: 'DUB_TRANSLATION_MISSING',
      message: `台词行 ${lineId} 缺 ${lang} 译文，已阻断且未用源文本冒充`,
    };
  }
  const text = isSource ? line.text : track.text;
  return {
    ok: true,
    lineId: line.id,
    language: lang || dub.sourceLanguage,
    speakerId: line.speakerId,
    speaker: line.speaker,
    startSec: line.startSec,
    endSec: line.endSec,
    text,
    ttsVoiceId: track ? track.ttsVoiceId : '',
    referenceAudioUrls: track && track.referenceAudioUrl ? [track.referenceAudioUrl] : [],
    lipSyncMarkers: track ? track.lipSyncMarkers : deriveLipSyncMarkers(text, line.startSec, line.endSec),
    declaration: `【配音轨·${lang || dub.sourceLanguage}】${line.speaker || line.speakerId} 台词按口型时序标记对齐，`
      + `时窗 ${line.startSec}s–${line.endSec}s；声线以 TTS voiceId/参考音频为准。`,
  };
}
