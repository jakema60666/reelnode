/**
 * ReelNode — pure reference-audio truth validator.
 *
 * A speaking character's voice identity is only as real as its evidence.
 * In production mode every character with dialogue must be backed by either
 *   (a) a verified reference-audio file: url + 64-hex sha256 + durationSec > 0
 *       + sampleRate >= 8000, with verified === true, or
 *   (b) a legal voiceId (on the ref or on the character).
 * The same url carrying two different hashes is a hard error: the locator
 * cannot point at two different audio files at once.
 *
 * Evidence only — never approves: forged approved/passed fields in the input
 * are ignored, and the result always carries evidenceOnly: true,
 * approved: false, autoApproved: false, requiresHumanReview: true.
 * Pure logic only: no fs, no network, never mutates inputs, never throws.
 */

export const REFERENCE_AUDIO_TRUTH_SCHEMA = 'reference-audio-truth/v1';

export const REFERENCE_AUDIO_TRUTH_VERDICTS = Object.freeze([
  'indeterminate',
  'needs_human_review',
]);

export const MIN_REFERENCE_SAMPLE_RATE = 8000;

export const REFERENCE_AUDIO_TRUTH_CODES = Object.freeze({
  INPUT_INVALID: 'INPUT_INVALID',
  CHARACTERS_MISSING: 'CHARACTERS_MISSING',
  CHARACTER_ID_MISSING: 'CHARACTER_ID_MISSING',
  DUPLICATE_CHARACTER_ID: 'DUPLICATE_CHARACTER_ID',
  DIALOGUE_STATUS_UNKNOWN: 'DIALOGUE_STATUS_UNKNOWN',
  DIALOGUE_CHARACTER_UNBACKED: 'DIALOGUE_CHARACTER_UNBACKED',
  REF_CHARACTER_MISSING: 'REF_CHARACTER_MISSING',
  REF_ORPHAN_CHARACTER: 'REF_ORPHAN_CHARACTER',
  LOCATOR_MISSING: 'REFERENCE_AUDIO_LOCATOR_MISSING',
  SHA256_INVALID: 'REFERENCE_AUDIO_SHA256_INVALID',
  SHA256_MISSING: 'REFERENCE_AUDIO_SHA256_MISSING',
  VERIFIED_WITHOUT_EVIDENCE: 'REFERENCE_AUDIO_VERIFIED_WITHOUT_EVIDENCE',
  DURATION_INVALID: 'REFERENCE_AUDIO_DURATION_INVALID',
  SAMPLE_RATE_INVALID: 'REFERENCE_AUDIO_SAMPLE_RATE_INVALID',
  SAMPLE_RATE_TOO_LOW: 'REFERENCE_AUDIO_SAMPLE_RATE_TOO_LOW',
  CHANNELS_INVALID: 'REFERENCE_AUDIO_CHANNELS_INVALID',
  VOICE_ID_INVALID: 'VOICE_ID_INVALID',
  CONFLICTING_HASH: 'CONFLICTING_AUDIO_HASH',
  SHARED_ACROSS_CHARACTERS: 'REFERENCE_AUDIO_SHARED_ACROSS_CHARACTERS',
});

const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;
// Legal voiceId: opaque provider id, no whitespace, sane length.
const VOICE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanStr(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function idOrNull(value) {
  if (typeof value === 'string') return value.trim() || null;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function finiteOrNull(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function isLegalVoiceId(value) {
  return typeof value === 'string' && VOICE_ID_RE.test(value.trim());
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

/** true = has dialogue, false = explicitly silent, null = unknown. */
function dialogueStatus(character) {
  for (const key of ['hasDialogue', 'speaks', 'hasLines', 'dialogue']) {
    if (typeof character[key] === 'boolean') return character[key];
  }
  if (typeof character.dialogue === 'string') return character.dialogue.trim() !== '';
  for (const key of ['lines', 'dialogueLines']) {
    if (Array.isArray(character[key])) {
      return character[key].some((line) => (
        (typeof line === 'string' && line.trim() !== '')
        || (isPlainObject(line) && cleanStr(line.text ?? line.line ?? line.dialogue) !== '')
      ));
    }
  }
  const count = finiteOrNull(character.dialogueCount ?? character.lineCount);
  if (count !== null) return count > 0;
  if (character.silent === true || character.isSilent === true) return false;
  return null;
}

function refLocator(ref) {
  for (const key of ['url', 'uri', 'path', 'relPath']) {
    const value = cleanStr(ref[key]);
    if (value) return value;
  }
  return '';
}

/**
 * Validate reference-audio truth for a cast.
 *
 * @param {object|Array} input - { characters, refs, production?, mode? },
 *   or a characters array when refs are passed positionally.
 * @param {Array|object} [refsOrOpts] - refs array, or opts.
 * @param {object} [maybeOpts] - { production?, mode? }.
 */
export function validateReferenceAudioTruth(input, refsOrOpts, maybeOpts) {
  let charactersRaw;
  let refsRaw;
  let opts = {};
  if (Array.isArray(input)) {
    charactersRaw = input;
    refsRaw = Array.isArray(refsOrOpts) ? refsOrOpts : undefined;
    opts = isPlainObject(maybeOpts) ? maybeOpts : (isPlainObject(refsOrOpts) ? refsOrOpts : {});
  } else if (isPlainObject(input)) {
    charactersRaw = input.characters;
    refsRaw = input.refs ?? input.referenceAudios ?? input.references;
    opts = { ...input, ...(isPlainObject(refsOrOpts) ? refsOrOpts : {}) };
  }

  const production = opts.production === true || opts.mode === 'production';
  const errors = [];
  const warnings = [];
  const missing = [];
  const C = REFERENCE_AUDIO_TRUTH_CODES;

  const finish = (characters, refs, counts) => {
    const complete = errors.length === 0 && missing.length === 0;
    return deepFreeze({
      kind: 'reference_audio_truth',
      schema: REFERENCE_AUDIO_TRUTH_SCHEMA,
      version: 1,
      ok: complete,
      verdict: complete ? 'needs_human_review' : 'indeterminate',
      production,
      errors,
      warnings,
      missing,
      characters,
      refs,
      counts,
      evidenceOnly: true,
      approved: false,
      autoApproved: false,
      passed: false,
      requiresHumanReview: true,
      decision: null,
    });
  };

  if (!Array.isArray(charactersRaw)) {
    errors.push({ code: C.INPUT_INVALID, message: 'characters 必须是数组' });
    missing.push('characters');
    return finish([], [], {
      characters: 0, dialogueCharacters: 0, satisfied: 0, unbacked: 0, refs: 0,
    });
  }
  if (charactersRaw.length === 0) missing.push('characters');
  if (!Array.isArray(refsRaw)) {
    if (refsRaw !== undefined) {
      errors.push({ code: C.INPUT_INVALID, message: 'refs 必须是数组' });
    }
    refsRaw = [];
  }

  /* ---- characters ---- */
  const characters = [];
  const byId = new Map();
  charactersRaw.forEach((raw, index) => {
    const character = isPlainObject(raw) ? raw : {};
    const characterId = idOrNull(character.characterId ?? character.id);
    const hasDialogue = dialogueStatus(character);
    const voiceIdRaw = character.voiceId;
    const entry = {
      index,
      characterId,
      name: cleanStr(character.name) || null,
      hasDialogue,
      voiceId: isLegalVoiceId(voiceIdRaw) ? voiceIdRaw.trim() : null,
      status: 'unknown',
      route: null,
      refIndexes: [],
      evidenceOnly: true,
      approved: false,
    };
    if (!characterId) {
      errors.push({
        code: C.CHARACTER_ID_MISSING,
        message: `第 ${index} 个角色缺少 characterId/id`,
        index,
      });
    } else if (byId.has(characterId)) {
      errors.push({
        code: C.DUPLICATE_CHARACTER_ID,
        message: `角色 id 重复：${characterId}`,
        index,
        characterId,
      });
    } else {
      byId.set(characterId, entry);
    }
    if (voiceIdRaw !== undefined && voiceIdRaw !== null && cleanStr(voiceIdRaw) !== ''
      && !isLegalVoiceId(voiceIdRaw)) {
      errors.push({
        code: C.VOICE_ID_INVALID,
        message: `角色 ${characterId ?? index} 的 voiceId 格式非法`,
        index,
        characterId,
      });
    }
    if (hasDialogue === null) {
      warnings.push({
        code: C.DIALOGUE_STATUS_UNKNOWN,
        message: `角色 ${characterId ?? index} 未声明是否有对白，无法判定是否需要参考音`,
        index,
        characterId,
      });
      if (production) missing.push(`characters.${characterId ?? index}.hasDialogue`);
    }
    characters.push(entry);
  });

  /* ---- refs ---- */
  const refs = [];
  const hashesByUrl = new Map();
  const charactersByHash = new Map();

  refsRaw.forEach((raw, index) => {
    const ref = isPlainObject(raw) ? raw : {};
    const characterId = idOrNull(ref.characterId ?? ref.id);
    const url = refLocator(ref);
    const verified = ref.verified === true;
    const durationSec = finiteOrNull(ref.durationSec ?? ref.duration);
    const sampleRate = finiteOrNull(ref.sampleRate ?? ref.sample_rate);
    const channels = finiteOrNull(ref.channels);
    const voiceId = isLegalVoiceId(ref.voiceId) ? ref.voiceId.trim() : null;

    const rawSha = ref.sha256;
    const hasSha = rawSha !== undefined && rawSha !== null
      && !(typeof rawSha === 'string' && rawSha.trim() === '');
    let sha256 = null;
    if (hasSha) {
      if (typeof rawSha === 'string' && SHA256_HEX_RE.test(rawSha.trim())) {
        sha256 = rawSha.trim().toLowerCase();
      } else {
        errors.push({
          code: C.SHA256_INVALID,
          message: `第 ${index} 条参考音 sha256 须为 64 位十六进制`,
          index,
          characterId,
          url: url || null,
        });
      }
    }

    if (!characterId) {
      errors.push({
        code: C.REF_CHARACTER_MISSING,
        message: `第 ${index} 条参考音缺少 characterId`,
        index,
      });
    } else if (!byId.has(characterId)) {
      warnings.push({
        code: C.REF_ORPHAN_CHARACTER,
        message: `第 ${index} 条参考音指向不存在的角色：${characterId}`,
        index,
        characterId,
      });
    }

    if (ref.voiceId !== undefined && ref.voiceId !== null && cleanStr(ref.voiceId) !== ''
      && !voiceId) {
      errors.push({
        code: C.VOICE_ID_INVALID,
        message: `第 ${index} 条参考音 voiceId 格式非法`,
        index,
        characterId,
      });
    }
    if (!url && !voiceId) {
      const target = production ? errors : warnings;
      target.push({
        code: C.LOCATOR_MISSING,
        message: `第 ${index} 条参考音既无 url 也无合法 voiceId`,
        index,
        characterId,
      });
    }
    if (url && !hasSha && !voiceId) {
      const target = production ? errors : warnings;
      target.push({
        code: C.SHA256_MISSING,
        message: `第 ${index} 条参考音缺少 sha256${production ? '（production 门阻断）' : ''}`,
        index,
        characterId,
        url,
      });
    }
    // Present-but-wrong measurements are false evidence in any mode.
    if ((ref.durationSec ?? ref.duration) !== undefined
      && (durationSec === null || durationSec <= 0)) {
      errors.push({
        code: C.DURATION_INVALID,
        message: `第 ${index} 条参考音 durationSec 须为有限正数`,
        index,
        characterId,
      });
    }
    if ((ref.sampleRate ?? ref.sample_rate) !== undefined) {
      if (sampleRate === null || sampleRate <= 0) {
        errors.push({
          code: C.SAMPLE_RATE_INVALID,
          message: `第 ${index} 条参考音 sampleRate 须为有限正数`,
          index,
          characterId,
        });
      } else if (sampleRate < MIN_REFERENCE_SAMPLE_RATE) {
        errors.push({
          code: C.SAMPLE_RATE_TOO_LOW,
          message: `第 ${index} 条参考音 sampleRate=${sampleRate} 低于 ${MIN_REFERENCE_SAMPLE_RATE}`,
          index,
          characterId,
          sampleRate,
        });
      }
    }
    if (ref.channels !== undefined
      && (channels === null || !Number.isInteger(channels) || channels < 1 || channels > 8)) {
      errors.push({
        code: C.CHANNELS_INVALID,
        message: `第 ${index} 条参考音 channels 须为 1–8 的整数`,
        index,
        characterId,
      });
    }
    // verified=true is a claim; without the full measurement set it is false.
    const audioEvidenceComplete = Boolean(url) && sha256 !== null
      && durationSec !== null && durationSec > 0
      && sampleRate !== null && sampleRate >= MIN_REFERENCE_SAMPLE_RATE;
    if (verified && !audioEvidenceComplete && !voiceId) {
      errors.push({
        code: C.VERIFIED_WITHOUT_EVIDENCE,
        message: `第 ${index} 条参考音声明 verified=true，但 url/sha256/durationSec/sampleRate 证据不齐`,
        index,
        characterId,
        url: url || null,
      });
    }

    const route = verified && audioEvidenceComplete
      ? 'reference_audio'
      : (voiceId ? 'voice_id' : null);
    refs.push({
      index,
      characterId,
      url: url || null,
      sha256,
      durationSec,
      sampleRate,
      channels,
      verified,
      voiceId,
      route,
      evidenceOnly: true,
      approved: false,
    });

    if (characterId && byId.has(characterId)) {
      byId.get(characterId).refIndexes.push(index);
    }
    if (url && sha256) {
      const group = hashesByUrl.get(url) || [];
      group.push({ index, sha256 });
      hashesByUrl.set(url, group);
      if (characterId) {
        const owners = charactersByHash.get(sha256) || new Set();
        owners.add(characterId);
        charactersByHash.set(sha256, owners);
      }
    }
  });

  // Same url, different hash: the locator's identity is contradictory.
  for (const [url, group] of hashesByUrl.entries()) {
    const hashes = [...new Set(group.map((g) => g.sha256))];
    if (hashes.length > 1) {
      errors.push({
        code: C.CONFLICTING_HASH,
        message: `同一参考音 url 出现不同 sha256：${url}`,
        indexes: group.map((g) => g.index),
        url,
        hashes,
      });
    }
  }
  for (const [sha256, owners] of charactersByHash.entries()) {
    if (owners.size > 1) {
      warnings.push({
        code: C.SHARED_ACROSS_CHARACTERS,
        message: `同一参考音（${sha256.slice(0, 12)}…）被多个角色共用：${[...owners].join(', ')}`,
        characterIds: [...owners],
        sha256,
      });
    }
  }

  /* ---- per-character backing ---- */
  let dialogueCharacters = 0;
  let satisfied = 0;
  let unbacked = 0;
  for (const entry of characters) {
    if (entry.hasDialogue === false) {
      entry.status = 'not_required';
      continue;
    }
    if (entry.hasDialogue === null) {
      entry.status = 'unknown';
      continue;
    }
    dialogueCharacters += 1;
    const backingRef = entry.refIndexes
      .map((i) => refs[i])
      .find((ref) => ref.route !== null);
    if (backingRef) {
      entry.status = 'satisfied';
      entry.route = backingRef.route;
      satisfied += 1;
    } else if (entry.voiceId) {
      entry.status = 'satisfied';
      entry.route = 'voice_id';
      satisfied += 1;
    } else {
      entry.status = 'unbacked';
      unbacked += 1;
      const issue = {
        code: C.DIALOGUE_CHARACTER_UNBACKED,
        message: `有对白角色 ${entry.characterId ?? entry.index} 缺少已校验参考音（verified+64hex sha256+durationSec>0+sampleRate>=${MIN_REFERENCE_SAMPLE_RATE}）或合法 voiceId`,
        index: entry.index,
        characterId: entry.characterId,
      };
      if (production) {
        errors.push(issue);
        missing.push(`characters.${entry.characterId ?? entry.index}.referenceAudio`);
      } else {
        warnings.push(issue);
      }
    }
  }

  return finish(characters, refs, {
    characters: characters.length,
    dialogueCharacters,
    satisfied,
    unbacked,
    refs: refs.length,
  });
}

export const auditReferenceAudioTruth = validateReferenceAudioTruth;
export const evaluateReferenceAudioTruth = validateReferenceAudioTruth;
