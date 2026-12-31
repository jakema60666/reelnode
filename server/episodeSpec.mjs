import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { assertSafeSegment, readJsonStrictSync } from './securityR2.mjs';
import {
  CHINESE_CHARS_PER_SEC_NOMINAL,
  CHINESE_CHARS_PER_SEC_MAX,
  DEFAULT_ACTION_BUFFER_SEC,
  SHOT_DURATION_DEFAULT_SEC,
  SHOT_DURATION_MAX_SEC,
  countDialogueUnits,
} from '../src/core/huobaoRules.js';
import { validateScriptToStoryboard } from '../src/core/scriptToStoryboardGate.js';
import { resolveScriptMode } from '../src/core/scriptMode.js';
import { validateVoiceIdentity } from '../src/core/voicePipeline.js';

export const EPISODE_SPEC_VERSION = '1.0';
export const VALID_ENTRY_KINDS = ['idea', 'novel', 'script', 'storyboard'];
export const VALID_ASPECT_RATIOS = ['9:16', '16:9', '1:1', '3:4', '4:3'];
export const VALID_VOICE_MODES = ['native', 'vc_convert', 'tts_lipsync'];
export const VOICE_PERFORMANCE_FIELDS = [
  'emotion',
  'delivery',
  'pacing',
  'volume',
  'intensity',
  'tone',
  'pause',
  'pauseMs',
  'notes',
];

const DEFAULT_PROJECT_ID = 'default';
const NON_SEMANTIC_PUNCT_RE = /[\s\u3000.,!?;:'"`~@#$%^&*()_+\-=[\]{}|\\/<>，。！？；：、‘’“”（）【】《》—–…·「」『』]/g;
const MAX_PAUSE_MS = 60000;
const MAX_INTENSITY_NUM = 10;

function cleanStr(v) {
  return typeof v === 'string' ? v.trim() : '';
}

function normalizeStringArray(arr) {
  if (!Array.isArray(arr)) return [];
  return arr.map((x) => cleanStr(String(x ?? ''))).filter(Boolean);
}

/**
 * Normalize whitespace and non-semantic punctuation before hashing a field.
 */
export function normalizeSemanticText(value) {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) {
    return value
      .map((item) => normalizeSemanticText(item))
      .filter(Boolean)
      .sort()
      .join('|');
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return keys
      .map((k) => `${k}:${normalizeSemanticText(value[k])}`)
      .join('|');
  }
  return String(value)
    .normalize('NFKC')
    .toLowerCase()
    .replace(NON_SEMANTIC_PUNCT_RE, '');
}

function hashSemantic(value) {
  return crypto
    .createHash('sha256')
    .update(normalizeSemanticText(value), 'utf-8')
    .digest('hex')
    .slice(0, 16);
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function parsePauseToMs(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= MAX_PAUSE_MS) {
    return Math.round(raw);
  }
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;
  const msMatch = s.match(/(\d+(?:\.\d+)?)\s*ms\b|(\d+(?:\.\d+)?)\s*毫秒/i);
  if (msMatch) {
    const val = Number(msMatch[1] ?? msMatch[2]);
    if (Number.isFinite(val) && val >= 0 && val <= MAX_PAUSE_MS) return Math.round(val);
  }
  const secMatch = s.match(/(\d+(?:\.\d+)?)\s*s(?:ec(?:ond)?s?)?\b|(\d+(?:\.\d+)?)\s*秒/i);
  if (secMatch) {
    const val = Number(secMatch[1] ?? secMatch[2]) * 1000;
    if (Number.isFinite(val) && val >= 0 && val <= MAX_PAUSE_MS) return Math.round(val);
  }
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    const val = Number(s);
    if (Number.isFinite(val) && val >= 0 && val <= MAX_PAUSE_MS) return Math.round(val);
  }
  return null;
}

function createEmptyVoicePerformance() {
  return {
    emotion: '',
    delivery: '',
    pacing: '',
    volume: '',
    intensity: '',
    tone: '',
    pause: '',
    pauseMs: 0,
    notes: '',
  };
}

function hasAnyVoicePerformanceValue(vp) {
  if (!isPlainObject(vp)) return false;
  return Boolean(
    cleanStr(vp.emotion) ||
    cleanStr(vp.delivery) ||
    cleanStr(vp.pacing) ||
    cleanStr(vp.volume) ||
    (vp.intensity !== '' && vp.intensity !== null && vp.intensity !== undefined) ||
    cleanStr(vp.tone) ||
    cleanStr(vp.pause) ||
    Number(vp.pauseMs) > 0 ||
    cleanStr(vp.notes)
  );
}

function validateVoicePerformanceObject(rawObj, label, errors) {
  const out = createEmptyVoicePerformance();
  let explicitVoiceId = '';
  let hasExplicitPauseMs = false;
  if (!isPlainObject(rawObj)) {
    errors.push(`${label} must be an object`);
    return { value: out, voiceId: '', hasExplicitPauseMs: false };
  }

  for (const field of ['emotion', 'delivery', 'pacing', 'volume', 'tone', 'notes']) {
    const v = rawObj[field];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string') {
      errors.push(`${label}.${field} must be a string`);
    } else {
      out[field] = cleanStr(v);
    }
  }

  if (rawObj.voiceId !== undefined && rawObj.voiceId !== null) {
    if (typeof rawObj.voiceId !== 'string') {
      errors.push(`${label}.voiceId must be a string`);
    } else {
      explicitVoiceId = cleanStr(rawObj.voiceId);
    }
  }

  if (rawObj.intensity !== undefined && rawObj.intensity !== null && rawObj.intensity !== '') {
    if (typeof rawObj.intensity === 'string') {
      out.intensity = cleanStr(rawObj.intensity);
    } else if (typeof rawObj.intensity === 'number' && Number.isFinite(rawObj.intensity) && rawObj.intensity >= 0 && rawObj.intensity <= MAX_INTENSITY_NUM) {
      out.intensity = rawObj.intensity;
    } else {
      errors.push(`${label}.intensity must be a string or a number between 0 and ${MAX_INTENSITY_NUM}`);
    }
  }

  if (rawObj.pause !== undefined && rawObj.pause !== null && rawObj.pause !== '') {
    if (typeof rawObj.pause === 'number') {
      if (!Number.isFinite(rawObj.pause) || rawObj.pause < 0 || rawObj.pause > MAX_PAUSE_MS) {
        errors.push(`${label}.pause must be a string or a number between 0 and ${MAX_PAUSE_MS}`);
      } else {
        const rounded = Math.round(rawObj.pause);
        out.pause = `${rounded}ms`;
        out.pauseMs = rounded;
        hasExplicitPauseMs = true;
      }
    } else if (typeof rawObj.pause === 'string') {
      out.pause = cleanStr(rawObj.pause);
      const parsedMs = parsePauseToMs(out.pause);
      if (parsedMs !== null) {
        out.pauseMs = parsedMs;
        hasExplicitPauseMs = true;
      }
    } else {
      errors.push(`${label}.pause must be a string or a number between 0 and ${MAX_PAUSE_MS}`);
    }
  }

  if (rawObj.pauseMs !== undefined && rawObj.pauseMs !== null && rawObj.pauseMs !== '') {
    if (typeof rawObj.pauseMs === 'boolean' || typeof rawObj.pauseMs === 'object') {
      errors.push(`${label}.pauseMs must be a number between 0 and ${MAX_PAUSE_MS}`);
    } else {
      const n = Number(rawObj.pauseMs);
      if (!Number.isFinite(n) || n < 0 || n > MAX_PAUSE_MS) {
        errors.push(`${label}.pauseMs must be a number between 0 and ${MAX_PAUSE_MS}`);
      } else {
        out.pauseMs = Math.round(n);
        if (!out.pause && out.pauseMs > 0) out.pause = `${out.pauseMs}ms`;
        hasExplicitPauseMs = true;
      }
    }
  }

  return { value: out, voiceId: explicitVoiceId, hasExplicitPauseMs };
}

function mergeVoicePerformanceObjects(...objects) {
  const merged = createEmptyVoicePerformance();
  for (const obj of objects) {
    if (!isPlainObject(obj)) continue;
    for (const field of ['emotion', 'delivery', 'pacing', 'volume', 'tone', 'pause', 'notes']) {
      const v = cleanStr(obj[field]);
      if (v) merged[field] = v;
    }
    if (obj.intensity !== '' && obj.intensity !== null && obj.intensity !== undefined) {
      merged.intensity = obj.intensity;
    }
    if (typeof obj.pauseMs === 'number' && Number.isFinite(obj.pauseMs) && obj.pauseMs > 0) {
      merged.pauseMs = Math.round(obj.pauseMs);
      if (!merged.pause) merged.pause = `${merged.pauseMs}ms`;
    } else if (merged.pause && !merged.pauseMs) {
      const parsed = parsePauseToMs(merged.pause);
      if (parsed !== null) merged.pauseMs = parsed;
    }
  }
  return merged;
}

function extractDialogueText(dialogue) {
  if (typeof dialogue === 'string') return cleanStr(dialogue);
  if (isPlainObject(dialogue)) {
    if (typeof dialogue.text === 'string') return cleanStr(dialogue.text);
    if (typeof dialogue.line === 'string') return cleanStr(dialogue.line);
    if (typeof dialogue.content === 'string') return cleanStr(dialogue.content);
  }
  return '';
}

function extractVoicePerformanceFromShot(shot) {
  if (!isPlainObject(shot)) return createEmptyVoicePerformance();
  const dialogueObj = isPlainObject(shot.dialogue) ? shot.dialogue : null;
  const flat = {};
  for (const field of VOICE_PERFORMANCE_FIELDS) {
    if (shot[field] !== undefined && shot[field] !== null) flat[field] = shot[field];
  }
  if (shot.voiceNotes !== undefined && shot.voiceNotes !== null && flat.notes === undefined) {
    flat.notes = shot.voiceNotes;
  }
  const vpObj = isPlainObject(shot.voicePerformance) ? shot.voicePerformance : null;
  const normalizeRaw = (raw) => {
    if (!isPlainObject(raw)) return null;
    const out = createEmptyVoicePerformance();
    for (const field of ['emotion', 'delivery', 'pacing', 'volume', 'tone', 'notes']) {
      if (typeof raw[field] === 'string') out[field] = cleanStr(raw[field]);
    }
    if (typeof raw.intensity === 'string') out.intensity = cleanStr(raw.intensity);
    else if (typeof raw.intensity === 'number' && Number.isFinite(raw.intensity)) out.intensity = raw.intensity;
    if (typeof raw.pause === 'string') {
      out.pause = cleanStr(raw.pause);
      const ms = parsePauseToMs(out.pause);
      if (ms !== null) out.pauseMs = ms;
    } else if (typeof raw.pause === 'number' && Number.isFinite(raw.pause) && raw.pause >= 0) {
      out.pauseMs = Math.round(raw.pause);
      out.pause = `${out.pauseMs}ms`;
    }
    if (raw.pauseMs !== undefined && raw.pauseMs !== null && raw.pauseMs !== '') {
      const n = Number(raw.pauseMs);
      if (Number.isFinite(n) && n >= 0) {
        out.pauseMs = Math.round(n);
        if (!out.pause && out.pauseMs > 0) out.pause = `${out.pauseMs}ms`;
      }
    }
    return out;
  };
  return mergeVoicePerformanceObjects(
    normalizeRaw(dialogueObj),
    normalizeRaw(flat),
    normalizeRaw(vpObj)
  );
}

function resolveEffectiveVoiceId(shot, character, voiceMap) {
  const shotVoiceId = cleanStr(shot?.voiceId);
  if (shotVoiceId) return shotVoiceId;
  if (isPlainObject(shot?.dialogue) && cleanStr(shot.dialogue.voiceId)) {
    return cleanStr(shot.dialogue.voiceId);
  }
  if (isPlainObject(shot?.voicePerformance) && cleanStr(shot.voicePerformance.voiceId)) {
    return cleanStr(shot.voicePerformance.voiceId);
  }
  const speakerId = cleanStr(shot?.speakerId);
  if (speakerId && isPlainObject(voiceMap) && voiceMap[speakerId] !== undefined) {
    const entry = voiceMap[speakerId];
    const vmId = isPlainObject(entry) ? cleanStr(entry.voiceId) : cleanStr(String(entry ?? ''));
    if (vmId) return vmId;
  }
  if (isPlainObject(character) && cleanStr(character.voiceId)) {
    return cleanStr(character.voiceId);
  }
  return '';
}

function normalizeDefaultStyle(raw, label, errors) {
  if (raw === undefined || raw === null) return '';
  if (typeof raw === 'string') return cleanStr(raw);
  if (isPlainObject(raw)) {
    return validateVoicePerformanceObject(raw, label, errors).value;
  }
  errors.push(`${label} must be a string or object`);
  return '';
}

/**
 * Compile deterministic voice performance prompt combining character defaultStyle,
 * shot voicePerformance, resolved voiceId, and optional dialogue text.
 */
export function formatVoicePerformancePrompt(shot, opts = {}) {
  if (!isPlainObject(shot)) return '';
  const character = isPlainObject(opts.character)
    ? opts.character
    : (Array.isArray(opts.characters) && shot.speakerId
        ? opts.characters.find((c) => c && c.id === shot.speakerId) || null
        : null);
  const voiceMap = isPlainObject(opts.voiceMap) ? opts.voiceMap : {};
  const includeDialogue = opts.includeDialogue !== false;

  const charStyle = character?.defaultStyle;
  const charStyleObj = isPlainObject(charStyle) ? charStyle : null;
  const charStyleStr = typeof charStyle === 'string' ? cleanStr(charStyle) : '';

  const shotVp = extractVoicePerformanceFromShot(shot);
  const vp = charStyleObj ? mergeVoicePerformanceObjects(charStyleObj, shotVp) : shotVp;
  const voiceId = resolveEffectiveVoiceId(shot, character, voiceMap);
  const dialogueText = extractDialogueText(shot.dialogue);

  const directives = [];
  if (voiceId) directives.push(`voice:${voiceId}`);
  if (vp.emotion) directives.push(`emotion:${vp.emotion}`);
  if (vp.delivery) directives.push(`delivery:${vp.delivery}`);
  if (vp.pacing) directives.push(`pacing:${vp.pacing}`);
  if (vp.volume) directives.push(`volume:${vp.volume}`);
  if (vp.intensity !== '' && vp.intensity !== null && vp.intensity !== undefined) {
    directives.push(`intensity:${vp.intensity}`);
  }
  if (vp.tone) directives.push(`tone:${vp.tone}`);
  if (vp.pauseMs > 0) directives.push(`pause:${vp.pauseMs}ms`);
  else if (vp.pause) directives.push(`pause:${vp.pause}`);
  if (vp.notes) directives.push(`notes:${vp.notes}`);
  if (charStyleStr && (dialogueText || directives.length > 0)) {
    directives.push(`style:${charStyleStr}`);
  }

  const header = directives.length > 0 ? `[${directives.join(' | ')}]` : '';
  if (!includeDialogue) return header;
  if (header && dialogueText) return `${header} ${dialogueText}`;
  return dialogueText || header;
}

const CUE_EMOTION_RE = /^(?:愤怒|生气|怒火|怒|悲伤|难过|伤心|哀伤|哭腔|开心|高兴|兴奋|激动|喜悦|害怕|恐惧|惊恐|紧张|焦虑|焦急|慌|震惊|惊讶|惊愕|失望|绝望|无奈|委屈|平静|冷静|镇定|温柔|深情|angry|furious|rage|sad|sorrow|grief|happy|joy|joyful|excited|scared|fear|afraid|anxious|nervous|panicked|urgent|shocked|surprised|despair|hopeless|disappointed|calm|composed|gentle|tender|affectionate)$/i;
const CUE_VOLUME_WHISPER_RE = /^(?:耳语|气声|悄悄|whisper|whispering|whispered|murmur|murmuring)$/i;
const CUE_VOLUME_SOFT_RE = /^(?:轻声|小声|低声|压低声音|压着嗓子|微声|细声|soft|softly|quiet|quietly|hushed|low voice|under breath)$/i;
const CUE_VOLUME_LOUD_RE = /^(?:大声|高声|嘶吼|吼|喊|咆哮|怒吼|大喊|loud|loudly|shout|shouting|yell|yelling|scream|screaming)$/i;
const CUE_PACING_SLOW_RE = /^(?:语速慢|语速偏慢|慢速|缓慢|慢慢|慢条斯理|slow|slowly|measured|deliberate|unhurried)$/i;
const CUE_PACING_FAST_RE = /^(?:语速快|语速偏快|快速|急促|仓促|飞快|连珠炮|fast|quick|quickly|hurried|rushed|rapid)$/i;
const CUE_PACING_NORMAL_RE = /^(?:正常语速|语速正常|常速|normal pace|steady pace|steady)$/i;
const CUE_INTENSITY_LOW_RE = /^(?:克制|收敛|微妙|微弱|轻度|subtle|restrained|mild|low intensity|understated)$/i;
const CUE_INTENSITY_HIGH_RE = /^(?:强烈|激烈|爆发|崩溃|极度|intense|strong|high intensity|fierce|explosive)$/i;
const CUE_INTENSITY_MED_RE = /^(?:中等|适中|中度|moderate|medium intensity)$/i;
const CUE_TONE_RE = /^(?:冷漠|冰冷|冷淡|冷峻|阴冷|讽刺|嘲讽|戏谑|调侃|恳求|哀求|乞求|坚定|坚决|果断|沉重|低沉|警惕|警觉|怀疑|试探|cold|icy|detached|sarcastic|mocking|ironic|pleading|begging|firm|determined|resolute|warm|deep|heavy|somber|suspicious|wary)$/i;
const CUE_DELIVERY_RE = /^(?:一字一顿|咬牙|咬牙切齿|颤抖|发抖|哽咽|抽泣|冷笑|嗤笑|苦笑|喘息|沙哑|气喘|画外音|内心独白|独白|旁白|v\.o\.|o\.s\.|voiceover|voice over|trembling|shaking|choking|sobbing|hoarse|breathless|deadpan|monotone|staccato|flat|dryly|raspy)$/i;
const CUE_PAUSE_SHORT_RE = /^(?:短停顿|短停|略停|微停|停顿一下|short pause|brief pause|beat|a beat)$/i;
const CUE_PAUSE_LONG_RE = /^(?:长停顿|长停|良久|沉默片刻|long pause|extended pause)$/i;
const CUE_PAUSE_GENERIC_RE = /^(?:停顿|沉默|pause|silence)$/i;
const CUE_IGNORE_RE = /^(?:cont'?d|continued|续)$/i;

/**
 * Parse parenthetical vocal/performance cues (Chinese or English) into a structured
 * voicePerformance object so vocal directions never leak into visualPrompt.
 */
export function parseVoiceCueText(rawCue) {
  const cueText = cleanStr(String(rawCue || '').replace(/^[（(]|[）)]$/g, ''));
  if (!cueText) return { voicePerformance: null, matched: false };

  const vp = createEmptyVoicePerformance();
  const unmatched = [];
  let matched = false;

  const segments = cueText
    .split(/[,，、;；/|]+/)
    .map((s) => cleanStr(s))
    .filter(Boolean);

  for (const seg of segments) {
    if (CUE_IGNORE_RE.test(seg)) {
      matched = true;
      continue;
    }
    const pauseWithDur = seg.match(/(?:停顿|停|沉默|pause|beat|silence)\s*(\d+(?:\.\d+)?\s*(?:ms|毫秒|s|sec(?:ond)?s?|秒))/i);
    if (pauseWithDur) {
      const durStr = pauseWithDur[1].replace(/\s+/g, '');
      vp.pause = durStr;
      const ms = parsePauseToMs(durStr);
      if (ms !== null) vp.pauseMs = ms;
      matched = true;
      continue;
    }
    if (/^\d+(?:\.\d+)?\s*(?:ms|毫秒|s|sec(?:ond)?s?|秒)$/i.test(seg)) {
      vp.pause = seg.replace(/\s+/g, '');
      const ms = parsePauseToMs(vp.pause);
      if (ms !== null) vp.pauseMs = ms;
      matched = true;
      continue;
    }
    if (CUE_PAUSE_SHORT_RE.test(seg)) {
      vp.pause = '300ms';
      vp.pauseMs = 300;
      matched = true;
      continue;
    }
    if (CUE_PAUSE_LONG_RE.test(seg)) {
      vp.pause = '1000ms';
      vp.pauseMs = 1000;
      matched = true;
      continue;
    }
    if (CUE_PAUSE_GENERIC_RE.test(seg)) {
      vp.pause = '500ms';
      vp.pauseMs = 500;
      matched = true;
      continue;
    }
    if (CUE_VOLUME_WHISPER_RE.test(seg)) {
      vp.volume = 'whisper';
      if (!vp.delivery) vp.delivery = seg;
      matched = true;
      continue;
    }
    if (CUE_VOLUME_SOFT_RE.test(seg)) {
      vp.volume = 'soft';
      if (!vp.delivery) vp.delivery = seg;
      matched = true;
      continue;
    }
    if (CUE_VOLUME_LOUD_RE.test(seg)) {
      vp.volume = 'loud';
      if (!vp.delivery) vp.delivery = seg;
      matched = true;
      continue;
    }
    if (CUE_PACING_SLOW_RE.test(seg)) {
      vp.pacing = seg;
      matched = true;
      continue;
    }
    if (CUE_PACING_FAST_RE.test(seg)) {
      vp.pacing = seg;
      matched = true;
      continue;
    }
    if (CUE_PACING_NORMAL_RE.test(seg)) {
      vp.pacing = seg;
      matched = true;
      continue;
    }
    if (CUE_INTENSITY_LOW_RE.test(seg)) {
      vp.intensity = 'low';
      matched = true;
      continue;
    }
    if (CUE_INTENSITY_HIGH_RE.test(seg)) {
      vp.intensity = 'high';
      matched = true;
      continue;
    }
    if (CUE_INTENSITY_MED_RE.test(seg)) {
      vp.intensity = 'medium';
      matched = true;
      continue;
    }
    if (CUE_EMOTION_RE.test(seg)) {
      vp.emotion = seg;
      matched = true;
      continue;
    }
    if (CUE_TONE_RE.test(seg)) {
      vp.tone = seg;
      matched = true;
      continue;
    }
    if (CUE_DELIVERY_RE.test(seg)) {
      vp.delivery = seg;
      matched = true;
      continue;
    }
    unmatched.push(seg);
  }

  if (unmatched.length > 0) {
    vp.notes = unmatched.join('；');
  }

  return {
    voicePerformance: hasAnyVoicePerformanceValue(vp) ? vp : null,
    matched,
  };
}

function hashVoicePerformance(rawVp, fallbackShot = null) {
  const vp = fallbackShot ? extractVoicePerformanceFromShot(fallbackShot) : (isPlainObject(rawVp) ? rawVp : createEmptyVoicePerformance());
  const pauseMs = Number(vp.pauseMs) || 0;
  return hashSemantic({
    emotion: vp.emotion || '',
    delivery: vp.delivery || '',
    pacing: vp.pacing || '',
    volume: vp.volume || '',
    intensity: vp.intensity ?? '',
    tone: vp.tone || '',
    pauseMs,
    pause: pauseMs > 0 ? '' : (vp.pause || ''),
    notes: vp.notes || '',
  });
}

function hashDefaultStyle(rawStyle) {
  if (isPlainObject(rawStyle)) {
    return hashVoicePerformance(rawStyle, null);
  }
  return hashSemantic(cleanStr(rawStyle));
}

/**
 * Validate a canonical EpisodeSpec v1.0 object.
 * Returns { ok, valid, errors, warnings, spec } with actionable error strings.
 */
export function validateEpisodeSpec(spec, opts = {}) {
  const errors = [];
  if (!isPlainObject(spec)) {
    return { ok: false, errors: ['spec must be a JSON object'], spec: null };
  }

  const version = cleanStr(spec.version || EPISODE_SPEC_VERSION);
  if (version !== EPISODE_SPEC_VERSION) {
    errors.push(`version must be "${EPISODE_SPEC_VERSION}" (got "${version}")`);
  }

  const projectId = cleanStr(spec.projectId || DEFAULT_PROJECT_ID);
  const projCheck = assertSafeSegment(projectId);
  if (!projCheck.ok) {
    errors.push(`projectId is invalid: ${projCheck.error}`);
  }

  const entryKind = cleanStr(spec.entryKind || 'script');
  if (!VALID_ENTRY_KINDS.includes(entryKind)) {
    errors.push(`entryKind must be one of ${VALID_ENTRY_KINDS.join(', ')} (got "${entryKind}")`);
  }

  const title = cleanStr(spec.title);
  if (!title) {
    errors.push('title must be a non-empty string');
  }

  const aspectRatio = cleanStr(spec.aspectRatio || '9:16');
  if (!VALID_ASPECT_RATIOS.includes(aspectRatio)) {
    errors.push(`aspectRatio must be one of ${VALID_ASPECT_RATIOS.join(', ')} (got "${aspectRatio}")`);
  }

  const characters = Array.isArray(spec.characters) ? spec.characters : [];
  if (spec.characters !== undefined && !Array.isArray(spec.characters)) {
    errors.push('characters must be an array');
  }
  const seenCharIds = new Set();
  const normalizedCharacters = characters.map((c, idx) => {
    if (!isPlainObject(c)) {
      errors.push(`characters[${idx}] must be an object`);
      return null;
    }
    const id = cleanStr(c.id);
    const name = cleanStr(c.name);
    if (!id) errors.push(`characters[${idx}].id is required`);
    else if (seenCharIds.has(id)) errors.push(`duplicate character id "${id}"`);
    else seenCharIds.add(id);
    if (!name) errors.push(`characters[${idx}].name is required`);
    const voiceMode = cleanStr(c.voiceMode || 'native');
    if (!VALID_VOICE_MODES.includes(voiceMode)) {
      errors.push(`characters[${idx}].voiceMode must be one of ${VALID_VOICE_MODES.join(', ')} (got "${voiceMode}")`);
    }
    const defaultStyle = normalizeDefaultStyle(c.defaultStyle, `characters[${idx}].defaultStyle`, errors);
    return {
      id,
      name,
      stage: cleanStr(c.stage || 'base'),
      visualSummary: cleanStr(c.visualSummary),
      voiceId: cleanStr(c.voiceId || c.ttsVoiceId),
      ttsVoiceId: cleanStr(c.ttsVoiceId || c.voiceId),
      voiceDescription: cleanStr(c.voiceDescription),
      voiceDescriptionLabel: cleanStr(c.voiceDescriptionLabel),
      waveformAnchor: cleanStr(c.waveformAnchor),
      reuseVoiceFrom: cleanStr(c.reuseVoiceFrom),
      voice_audio_url: cleanStr(c.voice_audio_url || c.voiceSampleUrl || c.refAudioPath),
      voice_audio_name: cleanStr(c.voice_audio_name),
      voiceSampleUrl: cleanStr(c.voiceSampleUrl || c.voice_audio_url),
      voiceSampleLabel: cleanStr(c.voiceSampleLabel),
      dubbingInstruction: cleanStr(c.dubbingInstruction),
      refAudioPath: cleanStr(c.refAudioPath || c.voice_audio_url || c.voiceSampleUrl),
      voiceMode: VALID_VOICE_MODES.includes(voiceMode) ? voiceMode : 'native',
      defaultStyle,
    };
  }).filter(Boolean);

  const scenes = Array.isArray(spec.scenes) ? spec.scenes : [];
  if (spec.scenes !== undefined && !Array.isArray(spec.scenes)) {
    errors.push('scenes must be an array');
  }
  const seenSceneIds = new Set();
  const normalizedScenes = scenes.map((s, idx) => {
    if (!isPlainObject(s)) {
      errors.push(`scenes[${idx}] must be an object`);
      return null;
    }
    const id = cleanStr(s.id);
    const name = cleanStr(s.name);
    if (!id) errors.push(`scenes[${idx}].id is required`);
    else if (seenSceneIds.has(id)) errors.push(`duplicate scene id "${id}"`);
    else seenSceneIds.add(id);
    if (!name) errors.push(`scenes[${idx}].name is required`);
    return {
      id,
      name,
      stage: cleanStr(s.stage || 'base'),
      lighting: cleanStr(s.lighting),
      timeOfDay: cleanStr(s.timeOfDay),
      ...(Array.isArray(s.characters) ? { characters: normalizeStringArray(s.characters) } : {}),
      ...(s.flashback !== undefined ? { flashback: Boolean(s.flashback) } : {}),
      ...(s.revisitable !== undefined ? { revisitable: Boolean(s.revisitable) } : {}),
      // Deep blocking: scene coordinate registry + staging table inherit
      // into segments of this scene at the production gate.
      ...(isPlainObject(s.blocking) ? { blocking: s.blocking } : {}),
      ...(isPlainObject(s.coordinateSystem) ? { coordinateSystem: s.coordinateSystem } : {}),
    };
  }).filter(Boolean);

  let voiceMap = {};
  if (spec.voiceMap !== undefined) {
    if (!isPlainObject(spec.voiceMap)) {
      errors.push('voiceMap must be an object mapping characterId to voiceId');
    } else {
      const vmEntries = [];
      for (const [rawKey, rawVal] of Object.entries(spec.voiceMap)) {
        const k = cleanStr(rawKey);
        if (!k) continue;
        if (isPlainObject(rawVal)) {
          const vmMode = cleanStr(rawVal.voiceMode || 'native');
          if (!VALID_VOICE_MODES.includes(vmMode)) {
            errors.push(`voiceMap["${k}"].voiceMode must be one of ${VALID_VOICE_MODES.join(', ')} (got "${vmMode}")`);
          }
          vmEntries.push([k, {
            voiceId: cleanStr(rawVal.voiceId || rawVal.ttsVoiceId),
            ttsVoiceId: cleanStr(rawVal.ttsVoiceId || rawVal.voiceId),
            voice_audio_url: cleanStr(rawVal.voice_audio_url || rawVal.refAudioPath),
            voice_audio_name: cleanStr(rawVal.voice_audio_name),
            refAudioPath: cleanStr(rawVal.refAudioPath || rawVal.voice_audio_url),
            voiceMode: VALID_VOICE_MODES.includes(vmMode) ? vmMode : 'native',
          }]);
        } else {
          vmEntries.push([k, cleanStr(String(rawVal ?? ''))]);
        }
      }
      voiceMap = Object.fromEntries(vmEntries);
    }
  }

  if (!Array.isArray(spec.shots)) {
    errors.push('shots must be an array');
  }
  const rawShots = Array.isArray(spec.shots) ? spec.shots : [];
  const seenShotIds = new Set();
  const normalizedShots = rawShots.map((sh, idx) => {
    if (!isPlainObject(sh)) {
      errors.push(`shots[${idx}] must be an object`);
      return null;
    }
    const shotId = cleanStr(sh.shotId);
    if (!shotId) errors.push(`shots[${idx}].shotId is required`);
    else if (seenShotIds.has(shotId)) errors.push(`duplicate shotId "${shotId}"`);
    else seenShotIds.add(shotId);

    const order = sh.order === undefined ? idx + 1 : Number(sh.order);
    if (!Number.isFinite(order) || order < 0) {
      errors.push(`shots[${idx}].order must be a non-negative number`);
    }

    const durationSec = sh.durationSec === undefined ? SHOT_DURATION_DEFAULT_SEC : Number(sh.durationSec);
    if (!Number.isFinite(durationSec) || durationSec <= 0) {
      errors.push(`shots[${idx}].durationSec must be a positive number`);
    }

    const sceneId = cleanStr(sh.sceneId);
    const sceneRef = cleanStr(sh.sceneRef || sceneId);

    // Dialogue supports legacy plain string OR structured object { text, emotion, delivery, volume, pause, pauseMs, pacing, intensity, tone, notes, voiceId }
    let dialogueText = '';
    let dialogueVp = null;
    let dialogueVoiceId = '';
    let hasExplicitVoiceSpec = false;
    if (sh.dialogue !== undefined && sh.dialogue !== null) {
      if (typeof sh.dialogue === 'string') {
        dialogueText = cleanStr(sh.dialogue);
      } else if (isPlainObject(sh.dialogue)) {
        hasExplicitVoiceSpec = true;
        const textCandidate = sh.dialogue.text ?? sh.dialogue.line ?? sh.dialogue.content;
        if (textCandidate !== undefined && textCandidate !== null && typeof textCandidate !== 'string') {
          errors.push(`shots[${idx}].dialogue.text must be a string`);
        } else {
          dialogueText = cleanStr(textCandidate || '');
        }
        const parsedDialogueVp = validateVoicePerformanceObject(sh.dialogue, `shots[${idx}].dialogue`, errors);
        dialogueVp = parsedDialogueVp.value;
        dialogueVoiceId = parsedDialogueVp.voiceId;
      } else {
        errors.push(`shots[${idx}].dialogue must be a string or object`);
      }
    }

    // Flat voice performance convenience fields on shot
    const flatRaw = {};
    for (const field of VOICE_PERFORMANCE_FIELDS) {
      if (sh[field] !== undefined && sh[field] !== null) {
        flatRaw[field] = sh[field];
        hasExplicitVoiceSpec = true;
      }
    }
    if (sh.voiceNotes !== undefined && sh.voiceNotes !== null && flatRaw.notes === undefined) {
      flatRaw.notes = sh.voiceNotes;
      hasExplicitVoiceSpec = true;
    }
    const flatVp = Object.keys(flatRaw).length > 0
      ? validateVoicePerformanceObject(flatRaw, `shots[${idx}]`, errors).value
      : null;

    // Nested shot.voicePerformance object (highest precedence)
    let nestedVp = null;
    let nestedVoiceId = '';
    if (sh.voicePerformance !== undefined && sh.voicePerformance !== null) {
      hasExplicitVoiceSpec = true;
      const parsedNested = validateVoicePerformanceObject(sh.voicePerformance, `shots[${idx}].voicePerformance`, errors);
      nestedVp = parsedNested.value;
      nestedVoiceId = parsedNested.voiceId;
    }

    let shotVoiceId = '';
    if (sh.voiceId !== undefined && sh.voiceId !== null) {
      if (typeof sh.voiceId !== 'string') {
        errors.push(`shots[${idx}].voiceId must be a string`);
      } else {
        shotVoiceId = cleanStr(sh.voiceId);
      }
    }
    const resolvedShotVoiceId = nestedVoiceId || shotVoiceId || dialogueVoiceId;

    const mergedVp = mergeVoicePerformanceObjects(dialogueVp, flatVp, nestedVp);
    const voicePerformance = hasExplicitVoiceSpec || hasAnyVoicePerformanceValue(mergedVp) ? mergedVp : null;

    const outShot = {
      shotId,
      sceneId,
      order,
      visualPrompt: cleanStr(sh.visualPrompt),
      camera: cleanStr(sh.camera),
      dialogue: dialogueText,
      speakerId: cleanStr(sh.speakerId),
      voiceId: resolvedShotVoiceId,
      voicePerformance,
      props: normalizeStringArray(sh.props),
      durationSec,
      characterRefs: normalizeStringArray(sh.characterRefs),
      sceneRef,
      _hasExplicitVoiceSpec: hasExplicitVoiceSpec,
    };
    if (sh.bgmPrompt !== undefined) outShot.bgmPrompt = cleanStr(sh.bgmPrompt);
    if (sh.sfx !== undefined) outShot.sfx = cleanStr(sh.sfx);
    if (sh.emotionBeat !== undefined) outShot.emotionBeat = sh.emotionBeat;
    if (sh.voiceAudioUrl !== undefined) outShot.voiceAudioUrl = cleanStr(sh.voiceAudioUrl);
    if (sh.voiceTakeId !== undefined) outShot.voiceTakeId = cleanStr(sh.voiceTakeId);
    if (sh.voiceStatus !== undefined) outShot.voiceStatus = cleanStr(sh.voiceStatus);
    if (sh.voiceDurationSec !== undefined && sh.voiceDurationSec !== null && sh.voiceDurationSec !== '') {
      const vds = Number(sh.voiceDurationSec);
      if (Number.isFinite(vds) && vds >= 0) outShot.voiceDurationSec = vds;
    }
    if (sh.boundSampleUrl !== undefined) outShot.boundSampleUrl = cleanStr(sh.boundSampleUrl);
    if (sh.boundSampleLabel !== undefined) outShot.boundSampleLabel = cleanStr(sh.boundSampleLabel);
    if (sh.dubbingInstruction !== undefined) outShot.dubbingInstruction = cleanStr(sh.dubbingInstruction);
    if (sh.dubbingConfig !== undefined) outShot.dubbingConfig = sh.dubbingConfig;
    if (sh.emotionMarkup !== undefined) outShot.emotionMarkup = sh.emotionMarkup;
    if (sh.image_prompt !== undefined || sh.imagePrompt !== undefined) {
      outShot.image_prompt = cleanStr(sh.image_prompt ?? sh.imagePrompt);
    }
    if (sh.video_prompt !== undefined || sh.videoPrompt !== undefined) {
      outShot.video_prompt = cleanStr(sh.video_prompt ?? sh.videoPrompt);
    }
    if (sh.shotSize !== undefined || sh.size !== undefined) outShot.shotSize = cleanStr(sh.shotSize ?? sh.size);
    if (sh.action !== undefined) outShot.action = cleanStr(sh.action);
    // Field-layer P0 (laoli): preserve state/gaze/lighting/sound/stress/phases
    for (const f of ['stateIn', 'stateOut', 'gaze', 'lighting', 'dialogueStress', 'axis', 'unfinishedAction']) {
      if (sh[f] !== undefined) outShot[f] = cleanStr(sh[f]);
    }
    if (sh.sound !== undefined) outShot.sound = sh.sound;
    if (Array.isArray(sh.actionPhases)) outShot.actionPhases = sh.actionPhases.map((x) => cleanStr(x)).filter(Boolean);
    if (Array.isArray(sh.characters)) outShot.characters = normalizeStringArray(sh.characters);
    // Dual script modes: ID bindings + per-segment/shot mode override.
    if (Array.isArray(sh.characterIds)) outShot.characterIds = normalizeStringArray(sh.characterIds);
    if (Array.isArray(sh.propIds)) outShot.propIds = normalizeStringArray(sh.propIds);
    if (sh.scriptMode !== undefined) outShot.scriptMode = resolveScriptMode('laoli', sh.scriptMode);
    if (sh.speaker !== undefined) outShot.speaker = cleanStr(sh.speaker);
    return outShot;
  }).filter(Boolean);

  if (errors.length > 0) {
    return { ok: false, valid: false, errors, warnings: [], spec: null };
  }

  const charById = new Map(normalizedCharacters.map((c) => [c.id, c]));
  const requireVoicePerf = Boolean(opts?.requireVoicePerformance || opts?.warnMissingVoicePerformance);
  const warnings = [];
  const finalShots = normalizedShots.map(({ _hasExplicitVoiceSpec, ...sh }) => {
    const character = sh.speakerId ? charById.get(sh.speakerId) || null : null;
    const voicePrompt = formatVoicePerformancePrompt(sh, { character, voiceMap });

    if (sh.dialogue && sh.durationSec > 0) {
      const cjkMatches = sh.dialogue.match(/[\u4e00-\u9fff]/g) || [];
      const cjkChars = cjkMatches.length;
      const charsPerSec = Math.round((cjkChars / sh.durationSec) * 100) / 100;
      if (charsPerSec > CHINESE_CHARS_PER_SEC_NOMINAL) {
        const suggestedMinSec = Math.ceil((cjkChars / CHINESE_CHARS_PER_SEC_NOMINAL) * 10) / 10;
        warnings.push({
          code: 'DIALOGUE_TOO_FAST_SWALLOW_RISK',
          shotId: sh.shotId,
          cjkChars,
          durationSec: sh.durationSec,
          charsPerSec,
          suggestedMinSec,
          message: `Shot "${sh.shotId}" dialogue pacing is ${charsPerSec} CJK chars/sec (> ${CHINESE_CHARS_PER_SEC_NOMINAL.toFixed(1)}); consider lengthening durationSec to at least ${suggestedMinSec}s or splitting the shot.`,
        });
      }
    }

    if (sh.dialogue) {
      const effectiveVoiceId = resolveEffectiveVoiceId(sh, character, voiceMap);
      if (!effectiveVoiceId) {
        warnings.push({
          code: 'VOICE_ID_MISSING',
          shotId: sh.shotId,
          speakerId: sh.speakerId,
          message: `Shot "${sh.shotId}" has dialogue but no voiceId resolved from shot, voiceMap, or character.`,
        });
      }

      if (_hasExplicitVoiceSpec || requireVoicePerf) {
        const charStyleObj = isPlainObject(character?.defaultStyle) ? character.defaultStyle : null;
        const effectiveVp = mergeVoicePerformanceObjects(charStyleObj, sh.voicePerformance);
        const missingFields = [];
        if (!cleanStr(effectiveVp.emotion)) missingFields.push('emotion');
        if (!cleanStr(effectiveVp.delivery) && !cleanStr(effectiveVp.pacing) && !cleanStr(effectiveVp.tone)) {
          missingFields.push('delivery');
        }
        if (!cleanStr(effectiveVp.volume) && (effectiveVp.intensity === '' || effectiveVp.intensity === null || effectiveVp.intensity === undefined)) {
          missingFields.push('volume');
        }
        if (!cleanStr(effectiveVp.pause) && !(Number(effectiveVp.pauseMs) > 0)) {
          missingFields.push('pause');
        }
        if (missingFields.length > 0) {
          warnings.push({
            code: 'VOICE_PERFORMANCE_MISSING',
            shotId: sh.shotId,
            missingFields,
            message: `Shot "${sh.shotId}" is missing voice performance fields: ${missingFields.join(', ')}.`,
          });
        }
      }
    }

    return {
      ...sh,
      voicePrompt,
    };
  });

  return {
    ok: true,
    valid: true,
    errors: [],
    warnings,
    spec: {
      version: EPISODE_SPEC_VERSION,
      projectId,
      entryKind,
      title,
      aspectRatio,
      characters: normalizedCharacters,
      scenes: normalizedScenes,
      voiceMap,
      shots: finalShots,
      // Project-level scriptMode (laoli default / huobao optional);
      // segment scriptMode inside segments[] overrides it. Unknown
      // values normalize to laoli, never an error.
      scriptMode: resolveScriptMode(spec.projectScriptMode, spec.scriptMode),
      ...(spec.projectScriptMode !== undefined ? { projectScriptMode: resolveScriptMode(spec.projectScriptMode, null) } : {}),
      ...(Number(spec.scriptChars) > 0 ? { scriptChars: Number(spec.scriptChars) } : {}),
      ...(Array.isArray(spec.props) ? { props: spec.props } : {}),
      ...(Number(spec.targetSeconds) > 0 ? { targetSeconds: Number(spec.targetSeconds) } : {}),
      ...(Array.isArray(spec.segments) ? { segments: spec.segments } : {}),
    },
  };
}

const SCENE_HEADING_RE = /^(?:(INT\.|EXT\.|INT\/EXT\.|I\/E\.)\s*(.+)|(?:第[一二三四五六七八九十百\d]+场|场景\s*\d*)[\s：:.-]*(.*))$/i;
const SHOT_CALLOUT_RE = /^(?:(CLOSE\s+ON|INSERT|POV|WIDE|MEDIUM|MCU|ECU|TWO\s+SHOT|特写|近景|中景|全景|远景|俯拍|仰拍|镜头))[\s：:.-]*(.*)$/i;
const SPEAKER_COLON_RE = /^([A-Za-z\u4e00-\u9fa5][A-Za-z0-9_\u4e00-\u9fa5·\s]{0,18}?)(?:\s*[（(]([^）)]+)[）)])?\s*[:：]\s*(.+)$/;
const FOUNTAIN_SPEAKER_RE = /^[A-Z][A-Z0-9_\s]{1,24}(?:\s*[（(][^）)]+[）)])?$/;
const PARENTHETICAL_LINE_RE = /^[（(]([^）)]+)[）)]$/;
const LEADING_PARENS_RE = /^\s*[（(]([^）)]+)[）)]\s*/;
const INLINE_PAUSE_RE = /[（(]([^）)]*(?:停顿|停\s*\d|沉默|pause|beat|silence|\d+(?:\.\d+)?\s*(?:ms|毫秒|s|秒))[^）)]*)[）)]/gi;

function makeSlugId(prefix, text, fallbackIndex) {
  const ascii = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
  if (ascii) return `${prefix}_${ascii}`;
  return `${prefix}_${String(fallbackIndex).padStart(2, '0')}`;
}

/**
 * Lightweight pure-JS parser converting mixed Chinese/Fountain script text into an EpisodeSpec draft.
 * Zero external LLM calls.
 */
export function parseScriptToEpisodeSpec(rawText, opts = {}) {
  const text = String(rawText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = text
    .split('\n')
    .filter((line) => !/^\s*`{3,}[a-zA-Z0-9_-]*\s*$/.test(line));
  const projectId = cleanStr(opts.projectId || DEFAULT_PROJECT_ID);
  const title = cleanStr(opts.title || 'Untitled Episode');
  const aspectRatio = VALID_ASPECT_RATIOS.includes(cleanStr(opts.aspectRatio))
    ? cleanStr(opts.aspectRatio)
    : '9:16';
  const entryKind = VALID_ENTRY_KINDS.includes(cleanStr(opts.entryKind))
    ? cleanStr(opts.entryKind)
    : 'script';

  const scenes = [];
  const sceneByName = new Map();
  const characters = [];
  const charByName = new Map();
  const shots = [];

  let currentScene = null;
  let pendingCamera = '';
  let pendingVisual = '';
  let pendingFountainSpeaker = '';
  let pendingVoicePerformance = null;

  function ensureScene(name, hint = '') {
    const cleanName = cleanStr(name) || `Scene ${scenes.length + 1}`;
    const key = normalizeSemanticText(cleanName) || cleanName;
    if (sceneByName.has(key)) return sceneByName.get(key);
    const id = makeSlugId('scene', cleanName, scenes.length + 1);
    let timeOfDay = '';
    if (/night|夜/i.test(cleanName + ' ' + hint)) timeOfDay = 'night';
    else if (/day|日|白天/i.test(cleanName + ' ' + hint)) timeOfDay = 'day';
    else if (/dusk|黄昏|傍晚/i.test(cleanName + ' ' + hint)) timeOfDay = 'dusk';
    else if (/dawn|黎明|清晨/i.test(cleanName + ' ' + hint)) timeOfDay = 'dawn';
    const scene = {
      id,
      name: cleanName,
      stage: 'base',
      lighting: timeOfDay === 'night' ? 'low-key night' : '',
      timeOfDay,
    };
    scenes.push(scene);
    sceneByName.set(key, scene);
    return scene;
  }

  function ensureCharacter(rawName) {
    const cleanName = cleanStr(rawName.replace(/[（(][^）)]*[）)]/g, ''));
    if (!cleanName) return null;
    const key = normalizeSemanticText(cleanName) || cleanName;
    if (charByName.has(key)) return charByName.get(key);
    const id = makeSlugId('char', cleanName, characters.length + 1);
    const char = {
      id,
      name: cleanName,
      stage: 'base',
      visualSummary: '',
      voiceId: '',
      refAudioPath: '',
      voiceMode: 'native',
      defaultStyle: '',
    };
    characters.push(char);
    charByName.set(key, char);
    return char;
  }

  function extractDialogueAndCues(rawSpeech, existingVp = null) {
    let speech = cleanStr(rawSpeech);
    let vp = existingVp;
    while (true) {
      const leadMatch = speech.match(LEADING_PARENS_RE);
      if (!leadMatch) break;
      const parsed = parseVoiceCueText(leadMatch[1]);
      if (parsed.voicePerformance) {
        vp = vp ? mergeVoicePerformanceObjects(vp, parsed.voicePerformance) : parsed.voicePerformance;
      }
      speech = cleanStr(speech.slice(leadMatch[0].length));
    }
    speech = cleanStr(speech.replace(INLINE_PAUSE_RE, (_, inner) => {
      const parsed = parseVoiceCueText(inner);
      if (parsed.voicePerformance) {
        vp = vp ? mergeVoicePerformanceObjects(vp, parsed.voicePerformance) : parsed.voicePerformance;
      }
      return '';
    }));
    return { dialogue: speech, voicePerformance: vp };
  }

  function pushShot({ visualPrompt = '', camera = '', dialogue = '', speakerId = '', characterRefs = [], voicePerformance = null }) {
    if (!currentScene) {
      currentScene = ensureScene('Default Scene');
    }
    const order = shots.length + 1;
    const shotId = `shot_${String(order).padStart(3, '0')}`;
    const refs = [...new Set([...(speakerId ? [speakerId] : []), ...characterRefs])];
    const units = countDialogueUnits(dialogue);
    const durationSec = dialogue && units.effectiveChars > 0
      ? Math.max(2, Math.min(SHOT_DURATION_MAX_SEC, Math.round((units.effectiveChars / CHINESE_CHARS_PER_SEC_MAX + DEFAULT_ACTION_BUFFER_SEC) * 10) / 10))
      : SHOT_DURATION_DEFAULT_SEC;
    shots.push({
      shotId,
      sceneId: currentScene.id,
      order,
      visualPrompt: cleanStr(visualPrompt),
      camera: cleanStr(camera),
      dialogue: cleanStr(dialogue),
      speakerId,
      voiceId: '',
      voicePerformance: voicePerformance && hasAnyVoicePerformanceValue(voicePerformance) ? voicePerformance : null,
      props: [],
      durationSec,
      characterRefs: refs,
      sceneRef: currentScene.id,
    });
  }

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      pendingFountainSpeaker = '';
      pendingVoicePerformance = null;
      continue;
    }

    // 1. Scene heading
    const sceneMatch = line.match(SCENE_HEADING_RE);
    if (sceneMatch) {
      if (pendingVisual || pendingCamera) {
        pushShot({ visualPrompt: pendingVisual, camera: pendingCamera });
        pendingVisual = '';
        pendingCamera = '';
      }
      const prefix = cleanStr(sceneMatch[1] || '');
      const rest = cleanStr(sceneMatch[2] || sceneMatch[3] || line);
      const heading = prefix ? `${prefix} ${rest}` : rest || line;
      currentScene = ensureScene(heading, line);
      pendingFountainSpeaker = '';
      pendingVoicePerformance = null;
      continue;
    }

    // 2. Pending Fountain uppercase speaker dialogue line
    if (pendingFountainSpeaker) {
      const parenLine = line.match(PARENTHETICAL_LINE_RE);
      if (parenLine) {
        const parsed = parseVoiceCueText(parenLine[1]);
        if (parsed.voicePerformance) {
          pendingVoicePerformance = pendingVoicePerformance
            ? mergeVoicePerformanceObjects(pendingVoicePerformance, parsed.voicePerformance)
            : parsed.voicePerformance;
        }
        continue;
      }
      const char = ensureCharacter(pendingFountainSpeaker);
      const extracted = extractDialogueAndCues(line, pendingVoicePerformance);
      pushShot({
        visualPrompt: pendingVisual || `${char.name} speaks`,
        camera: pendingCamera,
        dialogue: extracted.dialogue,
        speakerId: char.id,
        voicePerformance: extracted.voicePerformance,
      });
      pendingVisual = '';
      pendingCamera = '';
      pendingFountainSpeaker = '';
      pendingVoicePerformance = null;
      continue;
    }

    // 3. Explicit shot callout (CLOSE ON / INSERT / POV / 特写 / 近景 / 全景...)
    const shotMatch = line.match(SHOT_CALLOUT_RE);
    if (shotMatch) {
      if (pendingVisual || pendingCamera) {
        pushShot({ visualPrompt: pendingVisual, camera: pendingCamera });
      }
      pendingCamera = cleanStr(shotMatch[1]);
      pendingVisual = cleanStr(shotMatch[2]) || `${pendingCamera} shot`;
      continue;
    }

    // 4. Inline speaker[(cue)]:dialogue (supports Chinese colon ： and ASCII colon :)
    const colonMatch = line.match(SPEAKER_COLON_RE);
    if (colonMatch) {
      const candidateSpeaker = cleanStr(colonMatch[1]);
      const speakerCue = cleanStr(colonMatch[2] || '');
      const speech = cleanStr(colonMatch[3]);
      const lower = candidateSpeaker.toLowerCase();
      if (!['cut to', 'fade in', 'fade out', 'note', 'music', 'sfx', '音效', '音乐', '旁白备注'].includes(lower)) {
        const char = ensureCharacter(candidateSpeaker);
        let initialVp = null;
        if (speakerCue) {
          const parsedCue = parseVoiceCueText(speakerCue);
          initialVp = parsedCue.voicePerformance;
        }
        const extracted = extractDialogueAndCues(speech, initialVp);
        pushShot({
          visualPrompt: pendingVisual || `${char.name} speaking in ${currentScene ? currentScene.name : 'scene'}`,
          camera: pendingCamera,
          dialogue: extracted.dialogue,
          speakerId: char.id,
          voicePerformance: extracted.voicePerformance,
        });
        pendingVisual = '';
        pendingCamera = '';
        pendingVoicePerformance = null;
        continue;
      }
    }

    // 5. Fountain uppercase speaker heading (with optional inline parenthetical cue)
    if (FOUNTAIN_SPEAKER_RE.test(line) && !line.endsWith('.') && line.length <= 28) {
      pendingFountainSpeaker = line;
      pendingVoicePerformance = null;
      const inlineCue = line.match(/[（(]([^）)]+)[）)]/);
      if (inlineCue) {
        const parsed = parseVoiceCueText(inlineCue[1]);
        if (parsed.voicePerformance) {
          pendingVoicePerformance = parsed.voicePerformance;
        }
      }
      continue;
    }

    // 6. Action / visual description line
    pendingVisual = [pendingVisual, line].filter(Boolean).join(' ');
  }

  if (pendingVisual || pendingCamera) {
    pushShot({ visualPrompt: pendingVisual, camera: pendingCamera });
  }

  const spec = {
    version: EPISODE_SPEC_VERSION,
    projectId,
    entryKind,
    title,
    aspectRatio,
    characters,
    scenes,
    voiceMap: {},
    shots,
  };

  return validateEpisodeSpec(spec);
}

function addStale(staleMap, shotId, targets, reason) {
  if (!shotId || !targets.length) return;
  if (!staleMap.has(shotId)) {
    staleMap.set(shotId, { targets: new Set(), reasons: new Set() });
  }
  const entry = staleMap.get(shotId);
  for (const t of targets) entry.targets.add(t);
  if (reason) entry.reasons.add(reason);
}

/**
 * Field-level semantic STALE diff between two EpisodeSpec objects.
 * Ignores whitespace and non-semantic punctuation changes.
 */
export function diffEpisodeSpecs(prevSpec, nextSpec) {
  const prevShots = Array.isArray(prevSpec?.shots) ? prevSpec.shots : [];
  const nextShots = Array.isArray(nextSpec?.shots) ? nextSpec.shots : [];

  const prevShotMap = new Map(prevShots.map((s) => [s.shotId, s]));
  const nextShotMap = new Map(nextShots.map((s) => [s.shotId, s]));

  const addedShots = [];
  const removedShots = [];
  const modifiedShots = [];
  const unchangedShots = [];
  const staleMap = new Map();

  // Check global character stage / visual / voiceId / defaultStyle changes
  const prevChars = new Map((Array.isArray(prevSpec?.characters) ? prevSpec.characters : []).map((c) => [c.id, c]));
  const nextChars = new Map((Array.isArray(nextSpec?.characters) ? nextSpec.characters : []).map((c) => [c.id, c]));
  const changedCharVisual = new Set();
  const changedCharVoice = new Set();
  const changedCharVoiceTargets = new Map();
  const changedCharDefaultStyle = new Set();

  function markVoiceTargets(charId, targets) {
    if (!charId) return;
    changedCharVoice.add(charId);
    if (!changedCharVoiceTargets.has(charId)) {
      changedCharVoiceTargets.set(charId, new Set());
    }
    const bucket = changedCharVoiceTargets.get(charId);
    for (const t of targets) bucket.add(t);
  }

  function extractVoiceEntry(entry) {
    if (isPlainObject(entry)) {
      return {
        voiceId: cleanStr(entry.voiceId),
        refAudioPath: cleanStr(entry.refAudioPath),
        voiceMode: cleanStr(entry.voiceMode || 'native'),
      };
    }
    return {
      voiceId: cleanStr(String(entry ?? '')),
      refAudioPath: '',
      voiceMode: 'native',
    };
  }

  for (const [id, nc] of nextChars.entries()) {
    const pc = prevChars.get(id);
    if (!pc) continue;
    if (hashSemantic(pc.stage) !== hashSemantic(nc.stage) || hashSemantic(pc.visualSummary) !== hashSemantic(nc.visualSummary)) {
      changedCharVisual.add(id);
    }
    const pVoiceMode = cleanStr(pc.voiceMode || 'native');
    const nVoiceMode = cleanStr(nc.voiceMode || 'native');
    if (hashSemantic(pc.voiceId) !== hashSemantic(nc.voiceId)) {
      markVoiceTargets(id, ['audio', 'captions', 'lipsync']);
    }
    if (hashSemantic(pc.refAudioPath) !== hashSemantic(nc.refAudioPath)) {
      markVoiceTargets(id, ['audio', 'lipsync']);
    }
    if (pVoiceMode !== nVoiceMode) {
      const involvesTts = pVoiceMode === 'tts_lipsync' || nVoiceMode === 'tts_lipsync';
      markVoiceTargets(id, involvesTts ? ['audio', 'captions', 'lipsync'] : ['audio', 'lipsync']);
    }
    if (hashDefaultStyle(pc.defaultStyle) !== hashDefaultStyle(nc.defaultStyle)) {
      changedCharDefaultStyle.add(id);
    }
  }

  // Check voiceMap changes
  const prevVoiceMap = isPlainObject(prevSpec?.voiceMap) ? prevSpec.voiceMap : {};
  const nextVoiceMap = isPlainObject(nextSpec?.voiceMap) ? nextSpec.voiceMap : {};
  const allVoiceKeys = new Set([...Object.keys(prevVoiceMap), ...Object.keys(nextVoiceMap)]);
  for (const charId of allVoiceKeys) {
    const pv = extractVoiceEntry(prevVoiceMap[charId]);
    const nv = extractVoiceEntry(nextVoiceMap[charId]);
    if (hashSemantic(pv.voiceId) !== hashSemantic(nv.voiceId)) {
      markVoiceTargets(charId, ['audio', 'captions', 'lipsync']);
    }
    if (hashSemantic(pv.refAudioPath) !== hashSemantic(nv.refAudioPath)) {
      markVoiceTargets(charId, ['audio', 'lipsync']);
    }
    if (pv.voiceMode !== nv.voiceMode) {
      const involvesTts = pv.voiceMode === 'tts_lipsync' || nv.voiceMode === 'tts_lipsync';
      markVoiceTargets(charId, involvesTts ? ['audio', 'captions', 'lipsync'] : ['audio', 'lipsync']);
    }
  }

  // Check global scene stage / lighting / timeOfDay changes
  const prevScenes = new Map((Array.isArray(prevSpec?.scenes) ? prevSpec.scenes : []).map((s) => [s.id, s]));
  const nextScenes = new Map((Array.isArray(nextSpec?.scenes) ? nextSpec.scenes : []).map((s) => [s.id, s]));
  const changedScenes = new Set();
  for (const [id, ns] of nextScenes.entries()) {
    const ps = prevScenes.get(id);
    if (!ps) continue;
    if (
      hashSemantic(ps.stage) !== hashSemantic(ns.stage) ||
      hashSemantic(ps.lighting) !== hashSemantic(ns.lighting) ||
      hashSemantic(ps.timeOfDay) !== hashSemantic(ns.timeOfDay)
    ) {
      changedScenes.add(id);
    }
  }

  for (const shotId of prevShotMap.keys()) {
    if (!nextShotMap.has(shotId)) {
      removedShots.push(shotId);
    }
  }

  for (const [shotId, ns] of nextShotMap.entries()) {
    const ps = prevShotMap.get(shotId);
    if (!ps) {
      addedShots.push(shotId);
      addStale(staleMap, shotId, ['image', 'video', 'audio', 'captions', 'lipsync', 'timeline'], 'shot_added');
      continue;
    }

    const fieldChanges = [];

    const dialogueChanged =
      hashSemantic(extractDialogueText(ps.dialogue)) !== hashSemantic(extractDialogueText(ns.dialogue)) ||
      hashSemantic(ps.speakerId) !== hashSemantic(ns.speakerId);
    if (dialogueChanged) {
      fieldChanges.push('dialogue');
      addStale(staleMap, shotId, ['audio', 'captions', 'lipsync'], 'dialogue_or_speaker_changed');
    }

    const voicePerfChanged =
      hashVoicePerformance(ps.voicePerformance, ps) !== hashVoicePerformance(ns.voicePerformance, ns);
    if (voicePerfChanged) {
      fieldChanges.push('voicePerformance');
      addStale(staleMap, shotId, ['audio'], 'voice_performance_changed');
    }

    const prevShotVoiceId = resolveEffectiveVoiceId(ps, null, null);
    const nextShotVoiceId = resolveEffectiveVoiceId(ns, null, null);
    if (hashSemantic(prevShotVoiceId) !== hashSemantic(nextShotVoiceId)) {
      fieldChanges.push('voiceId');
      addStale(staleMap, shotId, ['audio'], 'shot_voice_id_changed');
    }

    const visualChanged =
      hashSemantic(ps.visualPrompt) !== hashSemantic(ns.visualPrompt) ||
      hashSemantic(ps.camera) !== hashSemantic(ns.camera) ||
      hashSemantic(ps.characterRefs) !== hashSemantic(ns.characterRefs) ||
      hashSemantic(ps.sceneRef || ps.sceneId) !== hashSemantic(ns.sceneRef || ns.sceneId) ||
      hashSemantic(ps.props) !== hashSemantic(ns.props);
    if (visualChanged) {
      fieldChanges.push('visual');
      addStale(staleMap, shotId, ['image', 'video'], 'visual_changed');
    }

    const durationChanged = Number(ps.durationSec) !== Number(ns.durationSec);
    if (durationChanged) {
      fieldChanges.push('durationSec');
      addStale(staleMap, shotId, ['video', 'timeline'], 'duration_changed');
    }

    // Apply referenced character stage/visual changes
    const refs = new Set([...(Array.isArray(ns.characterRefs) ? ns.characterRefs : []), ns.speakerId].filter(Boolean));
    for (const cid of refs) {
      if (changedCharVisual.has(cid)) {
        fieldChanges.push(`character_stage:${cid}`);
        addStale(staleMap, shotId, ['image', 'video'], `character_visual_changed:${cid}`);
      }
    }
    if (ns.speakerId && changedCharVoice.has(ns.speakerId)) {
      fieldChanges.push(`voice:${ns.speakerId}`);
      const targets = changedCharVoiceTargets.has(ns.speakerId)
        ? Array.from(changedCharVoiceTargets.get(ns.speakerId))
        : ['audio', 'captions', 'lipsync'];
      addStale(staleMap, shotId, targets, `voice_changed:${ns.speakerId}`);
    }
    if (ns.speakerId && changedCharDefaultStyle.has(ns.speakerId)) {
      fieldChanges.push(`voice_style:${ns.speakerId}`);
      addStale(staleMap, shotId, ['audio'], `character_default_style_changed:${ns.speakerId}`);
    }

    // Apply referenced scene stage/lighting/timeOfDay changes
    const sRef = ns.sceneRef || ns.sceneId;
    if (sRef && changedScenes.has(sRef)) {
      fieldChanges.push(`scene_stage:${sRef}`);
      addStale(staleMap, shotId, ['image', 'video'], `scene_changed:${sRef}`);
    }

    if (fieldChanges.length > 0) {
      modifiedShots.push({ shotId, fields: [...new Set(fieldChanges)] });
    } else {
      unchangedShots.push(shotId);
    }
  }

  const staleTargets = Array.from(staleMap.entries()).map(([shotId, info]) => ({
    shotId,
    targets: Array.from(info.targets),
    reasons: Array.from(info.reasons),
  }));

  let impact = 'none';
  if (addedShots.length > 0 || removedShots.length > 0) impact = 'structural';
  else if (staleTargets.length > 0) impact = 'partial';

  return {
    impact,
    addedShots,
    removedShots,
    modifiedShots,
    unchangedShots,
    staleTargets,
  };
}

function getEpisodeSpecFilePath(dataDir, projectId) {
  const safeId = cleanStr(projectId || DEFAULT_PROJECT_ID);
  const check = assertSafeSegment(safeId);
  if (!check.ok) {
    return { ok: false, error: `Invalid projectId: ${check.error}`, filePath: '' };
  }
  const projectDir = path.join(path.resolve(dataDir), 'projects', safeId);
  return { ok: true, filePath: path.join(projectDir, 'episode-spec.json'), projectDir };
}

function writeJsonAtomic(filePath, payload) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

/**
 * Load persisted episode-spec.json for a project.
 */
export function getEpisodeSpec(dataDir, projectId = DEFAULT_PROJECT_ID) {
  const target = getEpisodeSpecFilePath(dataDir, projectId);
  if (!target.ok) return { ok: false, status: 400, error: target.error };
  if (!fs.existsSync(target.filePath)) {
    return { ok: true, exists: false, revision: 0, spec: null, path: target.filePath };
  }
  try {
    const raw = readJsonStrictSync(target.filePath);
    const revision = Number(raw?._revision || 1);
    const spec = raw?.spec || raw;
    return { ok: true, exists: true, revision, spec, updatedAt: raw?._updatedAt || null };
  } catch (err) {
    return {
      ok: false,
      status: err.statusCode || 500,
      code: err.code || 'CORRUPT_JSON',
      error: `Failed to read episode-spec.json: ${err?.message || String(err)}`,
      backupPath: err.backupPath,
    };
  }
}

/**
 * Validate, semantically diff against prior revision, and atomically persist episode-spec.json.
 */
export function saveEpisodeSpec(dataDir, projectId, inputSpec) {
  const effectiveProjectId = cleanStr(projectId || inputSpec?.projectId || DEFAULT_PROJECT_ID);
  const candidate = isPlainObject(inputSpec) ? { ...inputSpec, projectId: effectiveProjectId } : inputSpec;
  const validated = validateEpisodeSpec(candidate);
  if (!validated.ok) {
    return { ok: false, status: 400, errors: validated.errors, error: validated.errors.join('; ') };
  }

  // Production gate (P0): storyboard-shaped specs must pass Gate B before
  // anything is persisted. Errors block the write entirely.
  const spec0 = validated.spec;
  const storyboardShaped = spec0.shots.length > 0 && (
    spec0.entryKind === 'storyboard'
    || spec0.targetSeconds > 0
    || spec0.scriptMode === 'huobao'
    || Array.isArray(spec0.segments)
    || spec0.shots.some((s) => s.shotSize || s.action)
  );
  let storyboardGate = null;
  if (storyboardShaped) {
    const sceneNumById = new Map(spec0.scenes.map((s, i) => [s.id, i + 1]));
    storyboardGate = validateScriptToStoryboard(
      spec0.scenes.map((s, i) => ({ sceneId: s.id, sceneNumber: i + 1, name: s.name, characters: s.characters, flashback: s.flashback, revisitable: s.revisitable, blocking: s.blocking, coordinateSystem: s.coordinateSystem })),
      {
        shots: spec0.shots.map((s, i) => ({
          shotId: s.shotId, shotNumber: s.order || i + 1,
          sceneId: s.sceneId || s.sceneRef,
          sceneNumber: sceneNumById.get(s.sceneId || s.sceneRef) ?? null,
          shotSize: s.shotSize || '', camera: s.camera,
          action: s.action || s.visualPrompt, dialogue: s.dialogue,
          durationSec: s.durationSec, characters: s.characters || [],
          ...(s.stateIn !== undefined ? { stateIn: s.stateIn } : {}),
          ...(s.stateOut !== undefined ? { stateOut: s.stateOut } : {}),
          ...(s.gaze !== undefined ? { gaze: s.gaze } : {}),
          ...(s.lighting !== undefined ? { lighting: s.lighting } : {}),
          ...(s.sound !== undefined ? { sound: s.sound } : {}),
          ...(s.dialogueStress !== undefined ? { dialogueStress: s.dialogueStress } : {}),
          ...(s.actionPhases !== undefined ? { actionPhases: s.actionPhases } : {}),
          ...(s.props !== undefined ? { props: s.props } : {}),
          ...(s.characterIds !== undefined ? { characterIds: s.characterIds } : {}),
          ...(s.propIds !== undefined ? { propIds: s.propIds } : {}),
          ...(s.scriptMode !== undefined ? { scriptMode: s.scriptMode } : {}),
          ...(s.speaker !== undefined ? { speaker: s.speaker } : {}),
          ...(s.video_prompt !== undefined ? { video_prompt: s.video_prompt } : {}),
          visualPrompt: s.visualPrompt,
        })),
        ...(Array.isArray(spec0.segments) ? { segments: spec0.segments } : {}),
        ...(spec0.targetSeconds > 0 ? { targetSeconds: spec0.targetSeconds } : {}),
        scriptMode: spec0.scriptMode,
        ...(spec0.scriptChars > 0 ? { scriptChars: spec0.scriptChars } : {}),
      },
      {
        production: true,
        scriptMode: spec0.scriptMode,
        projectScriptMode: spec0.projectScriptMode,
        ...(spec0.scriptChars > 0 ? { scriptChars: spec0.scriptChars } : {}),
        characters: spec0.characters,
        props: Array.isArray(spec0.props) ? spec0.props : [],
      },
    );
    if (storyboardGate.blocked) {
      return {
        ok: false, status: 422, code: 'STORYBOARD_GATE_BLOCKED',
        error: storyboardGate.summary,
        errors: storyboardGate.issues.filter((i) => i.severity === 'error').map((i) => i.message),
        storyboardGate,
      };
    }
    // Voice identity gate (laoli strip): production specs must carry the
    // sheet bottom strip fields per character; missing strip blocks the write.
    // Reference audio / TTS ID double-missing stays a warning (not blocking).
    const voiceErrors = [];
    const voiceWarnings = [];
    for (const c of spec0.characters) {
      const check = validateVoiceIdentity(c, { production: true });
      for (const msg of check.errors) voiceErrors.push(`角色「${c.name || c.id}」${msg}`);
      for (const msg of check.warnings) voiceWarnings.push(`角色「${c.name || c.id}」${msg}`);
    }
    if (voiceErrors.length > 0) {
      return {
        ok: false, status: 422, code: 'VOICE_STRIP_GATE_BLOCKED',
        error: voiceErrors.join('; '),
        errors: voiceErrors,
        warnings: voiceWarnings,
        storyboardGate,
      };
    }
  }

  const target = getEpisodeSpecFilePath(dataDir, effectiveProjectId);
  if (!target.ok) return { ok: false, status: 400, error: target.error };

  const prev = getEpisodeSpec(dataDir, effectiveProjectId);
  if (!prev.ok) return prev;
  const prevSpec = prev.exists ? prev.spec : null;
  const diff = prevSpec ? diffEpisodeSpecs(prevSpec, validated.spec) : {
    impact: validated.spec.shots.length > 0 ? 'structural' : 'none',
    addedShots: validated.spec.shots.map((s) => s.shotId),
    removedShots: [],
    modifiedShots: [],
    unchangedShots: [],
    staleTargets: validated.spec.shots.map((s) => ({
      shotId: s.shotId,
      targets: ['image', 'video', 'audio', 'captions', 'lipsync', 'timeline'],
      reasons: ['initial_create'],
    })),
  };

  const revision = (prev.ok ? prev.revision : 0) + 1;
  const updatedAt = new Date().toISOString();
  writeJsonAtomic(target.filePath, {
    _revision: revision,
    _updatedAt: updatedAt,
    spec: validated.spec,
  });

  return {
    ok: true,
    revision,
    updatedAt,
    spec: validated.spec,
    diff,
    warnings: validated.warnings,
    ...(storyboardGate ? { storyboardGate } : {}),
  };
}

/**
 * MCP handlers for Round 22: lean episode_spec_upsert & episode_spec_diff.
 */
export function createEpisodeSpecMcpHandlers(dataDir) {
  return {
    episode_spec_upsert: async (args = {}) => {
      const projectId = cleanStr(args.projectId || args.spec?.projectId || DEFAULT_PROJECT_ID);
      return saveEpisodeSpec(dataDir, projectId, args.spec || {});
    },
    episode_spec_diff: async (args = {}) => {
      const projectId = cleanStr(args.projectId || DEFAULT_PROJECT_ID);
      const nextRaw = args.nextSpec || args.spec;
      const validatedNext = validateEpisodeSpec(isPlainObject(nextRaw) ? { ...nextRaw, projectId } : nextRaw);
      if (!validatedNext.ok) {
        return { ok: false, status: 400, errors: validatedNext.errors, error: validatedNext.errors.join('; ') };
      }
      let prevSpec = args.prevSpec || null;
      if (!prevSpec) {
        const current = getEpisodeSpec(dataDir, projectId);
        if (!current.ok) return current;
        prevSpec = current.spec || { shots: [], characters: [], scenes: [], voiceMap: {} };
      }
      return {
        ok: true,
        projectId,
        diff: diffEpisodeSpecs(prevSpec, validatedNext.spec),
      };
    },
  };
}
