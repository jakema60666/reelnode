/**
 * ReelNode — seam contract (接点相等) pure module.
 *
 * Adjacent segments in the same scene must agree on the seam state where
 * the previous segment exits and the next one enters. The contract is
 * five fields:
 *
 *   characters       set of who is on stage at the seam
 *   handProps        set of hand positions + prop states at the seam
 *   lighting         scalar light description
 *   axis             scalar axis / screen-direction description
 *   unfinishedAction scalar action left open across the cut
 *
 * Rules:
 *   - Same scene + any field unequal  -> hard block SEAM_CONTRACT_MISMATCH.
 *   - Production + contract/field missing on either side
 *                                     -> hard block SEAM_CONTRACT_MISSING.
 *   - Scene change (different sceneId, or sceneChanged) -> skip.
 *   - Explicit seamBreak with a non-empty reason        -> skip.
 *     seamBreak without a reason does NOT skip; it is itself a mismatch.
 *   - Legacy exitFrame/entryFrame (characters/handPosition/props/
 *     lighting/axis/unfinishedAction) maps handPosition + props into
 *     the handProps set, so old and new shapes compare equal.
 *   - Set fields (characters/handProps) are split, trimmed, deduped and
 *     sorted before comparison, so ordering never causes a mismatch.
 *   - Explicit-empty tokens (无 / none / - / —) normalize to empty but
 *     still count as "present" for the production missing check; a blank
 *     or absent field does not.
 *
 * Pure logic only: no fs, no network, no side effects, never mutates inputs.
 */

export const SEAM_CONTRACT_FIELDS = Object.freeze([
  'characters',
  'handProps',
  'lighting',
  'axis',
  'unfinishedAction',
]);

export const SEAM_CONTRACT_SET_FIELDS = Object.freeze(['characters', 'handProps']);

export const SEAM_CONTRACT_CODES = Object.freeze({
  MISMATCH: 'SEAM_CONTRACT_MISMATCH',
  MISSING: 'SEAM_CONTRACT_MISSING',
});

const EXPLICIT_EMPTY = new Set(['', '无', '没有', 'none', 'n/a', 'na', 'null', '-', '—', '–']);

const FIELD_ALIASES = Object.freeze({
  characters: ['characters', 'character', 'cast', '人物'],
  handProps: ['handProps', 'handProp', '手位道具'],
  lighting: ['lighting', 'light', '光影'],
  axis: ['axis', 'axisLine', '轴线'],
  unfinishedAction: ['unfinishedAction', 'pendingAction', '未完成动作'],
});

// Legacy exitFrame/entryFrame pieces that fold into handProps.
const LEGACY_HAND_ALIASES = ['handPosition', 'hands', 'hand', '手位'];
const LEGACY_PROP_ALIASES = ['props', 'prop', 'propState', '道具状态', '道具'];

const cleanStr = (v) =>
  typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function firstPresentValue(obj, aliases) {
  for (const key of aliases) {
    if (obj[key] !== undefined && obj[key] !== null && cleanStr(obj[key]) !== '') {
      return obj[key];
    }
    if (Array.isArray(obj[key]) && obj[key].length > 0) return obj[key];
  }
  return undefined;
}

function hasAnyKey(obj, aliases) {
  return aliases.some((key) => obj[key] !== undefined);
}

/** Split a set field (array | delimited string | single value) into items. */
function toSetItems(raw) {
  if (raw === undefined || raw === null) return [];
  const parts = [];
  const push = (value) => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
      value.forEach(push);
      return;
    }
    if (isPlainObject(value)) {
      push(value.name ?? value.characterId ?? value.propId ?? value.id ?? value.label);
      return;
    }
    for (const piece of String(value).split(/[、，,;；/|]+/)) {
      const item = piece.trim().replace(/\s+/g, ' ');
      if (item && !EXPLICIT_EMPTY.has(item.toLowerCase())) parts.push(item);
    }
  };
  push(raw);
  return [...new Set(parts)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function normalizeScalar(raw) {
  const s = cleanStr(raw).replace(/\s+/g, ' ').replace(/[。.;；,，]+$/u, '').trim();
  if (EXPLICIT_EMPTY.has(s.toLowerCase())) return '';
  return s.toLowerCase();
}

/** A field counts as present when declared non-blank (无 counts, '' does not). */
function fieldPresent(raw) {
  if (raw === undefined || raw === null) return false;
  if (Array.isArray(raw)) return raw.some((v) => fieldPresent(v));
  if (isPlainObject(raw)) return fieldPresent(raw.name ?? raw.id ?? raw.label);
  return cleanStr(raw) !== '';
}

/**
 * Normalize one raw contract (new five-field shape or legacy exitFrame
 * shape) into the canonical five-field contract. Returns null for
 * non-object input; an object with no recognizable fields normalizes to
 * all-empty.
 */
export function normalizeSeamContract(raw) {
  if (!isPlainObject(raw)) return null;
  const handRaw = firstPresentValue(raw, FIELD_ALIASES.handProps);
  const legacyHand = firstPresentValue(raw, LEGACY_HAND_ALIASES);
  const legacyProps = firstPresentValue(raw, LEGACY_PROP_ALIASES);
  return {
    characters: toSetItems(firstPresentValue(raw, FIELD_ALIASES.characters)),
    handProps:
      handRaw !== undefined
        ? toSetItems(handRaw)
        : toSetItems([legacyHand, legacyProps].filter((v) => v !== undefined)),
    lighting: normalizeScalar(firstPresentValue(raw, FIELD_ALIASES.lighting)),
    axis: normalizeScalar(firstPresentValue(raw, FIELD_ALIASES.axis)),
    unfinishedAction: normalizeScalar(firstPresentValue(raw, FIELD_ALIASES.unfinishedAction)),
  };
}

/** Explicit legacy mapping: exitFrame/entryFrame -> five-field contract. */
export function seamContractFromExitFrame(exitFrame) {
  return normalizeSeamContract(exitFrame);
}

function rawFieldPresent(raw, field) {
  if (field === 'handProps') {
    return (
      fieldPresent(firstPresentValue(raw, FIELD_ALIASES.handProps)) ||
      fieldPresent(firstPresentValue(raw, LEGACY_HAND_ALIASES)) ||
      fieldPresent(firstPresentValue(raw, LEGACY_PROP_ALIASES))
    );
  }
  return fieldPresent(firstPresentValue(raw, FIELD_ALIASES[field]));
}

function looksLikeContract(obj) {
  if (!isPlainObject(obj)) return false;
  return (
    SEAM_CONTRACT_FIELDS.some((f) => hasAnyKey(obj, FIELD_ALIASES[f])) ||
    hasAnyKey(obj, LEGACY_HAND_ALIASES) ||
    hasAnyKey(obj, LEGACY_PROP_ALIASES)
  );
}

/**
 * Extract the seam contract from a segment (or a raw contract object).
 * side 'exit' reads seamContract.exit / exitSeamContract / seamContract /
 * exitFrame; side 'entry' reads the entry counterparts. Returns
 * { contract, present, missing, source } where contract is null when the
 * segment declares no contract at all.
 */
export function extractSeamContract(input, side = 'exit') {
  if (!isPlainObject(input)) {
    return { contract: null, present: [], missing: [...SEAM_CONTRACT_FIELDS], source: null };
  }
  const nested = isPlainObject(input.seamContract) ? input.seamContract : null;
  const candidates =
    side === 'entry'
      ? [
          ['seamContract.entry', nested?.entry],
          ['entrySeamContract', input.entrySeamContract],
          ['seamContract', nested && looksLikeContract(nested) ? nested : null],
          ['entryFrame', input.entryFrame ?? input.入口帧],
        ]
      : [
          ['seamContract.exit', nested?.exit],
          ['exitSeamContract', input.exitSeamContract],
          ['seamContract', nested && looksLikeContract(nested) ? nested : null],
          ['exitFrame', input.exitFrame ?? input.出口帧],
        ];
  for (const [source, raw] of candidates) {
    if (isPlainObject(raw)) {
      const present = SEAM_CONTRACT_FIELDS.filter((f) => rawFieldPresent(raw, f));
      return {
        contract: normalizeSeamContract(raw),
        present,
        missing: SEAM_CONTRACT_FIELDS.filter((f) => !present.includes(f)),
        source,
      };
    }
  }
  if (looksLikeContract(input)) {
    const present = SEAM_CONTRACT_FIELDS.filter((f) => rawFieldPresent(input, f));
    return {
      contract: normalizeSeamContract(input),
      present,
      missing: SEAM_CONTRACT_FIELDS.filter((f) => !present.includes(f)),
      source: 'contract',
    };
  }
  return { contract: null, present: [], missing: [...SEAM_CONTRACT_FIELDS], source: null };
}

function fieldEqual(field, a, b) {
  if (SEAM_CONTRACT_SET_FIELDS.includes(field)) {
    return a.length === b.length && a.every((v, i) => v === b[i]);
  }
  return a === b;
}

/** True when two raw contracts are equal on all five fields after normalization. */
export function seamContractsEqual(a, b) {
  const ca = normalizeSeamContract(a);
  const cb = normalizeSeamContract(b);
  if (!ca || !cb) return false;
  return SEAM_CONTRACT_FIELDS.every((f) => fieldEqual(f, ca[f], cb[f]));
}

function sceneIdOf(seg) {
  if (!isPlainObject(seg)) return '';
  return cleanStr(seg.sceneId ?? seg.scene ?? seg.sceneNumber);
}

function resolveSameScene(prev, next, options) {
  if (options.sceneChanged === true || next?.sceneChanged === true || next?.sceneChange === true) {
    return false;
  }
  if (typeof options.sameScene === 'boolean') return options.sameScene;
  const a = sceneIdOf(prev);
  const b = sceneIdOf(next);
  if (a && b) return a === b;
  return true; // unknown scene: fail closed, treat as same scene
}

function resolveSeamBreak(next, options) {
  const raw = options.seamBreak !== undefined ? options.seamBreak : next?.seamBreak;
  if (raw === undefined || raw === null || raw === false) return null;
  const reason =
    cleanStr(options.seamBreakReason ?? options.reason) ||
    cleanStr(isPlainObject(raw) ? raw.reason : '') ||
    cleanStr(next?.seamBreakReason);
  return { declared: raw === true || isPlainObject(raw) || cleanStr(raw) !== '', reason };
}

/**
 * Validate the seam between two adjacent segments.
 *
 * options: { production, sameScene, sceneChanged, seamBreak, seamBreakReason }
 * Returns { ok, checked, skipped, skipReason, sameScene, production,
 *           prev, next, mismatches, errors, warnings }.
 * errors carry SEAM_CONTRACT_MISMATCH / SEAM_CONTRACT_MISSING codes and
 * hard-block (ok=false); non-production missing fields only warn.
 */
export function validateSeamContract(prev, next, options = {}) {
  const production = options.production === true || options.mode === 'production';
  const base = {
    ok: true,
    checked: false,
    skipped: false,
    skipReason: null,
    sameScene: true,
    production,
    prev: null,
    next: null,
    mismatches: [],
    errors: [],
    warnings: [],
  };

  if (!isPlainObject(prev)) {
    return { ...base, skipped: true, skipReason: 'no-previous' };
  }

  const sameScene = resolveSameScene(prev, next, options);
  base.sameScene = sameScene;
  if (!sameScene) {
    return { ...base, skipped: true, skipReason: 'scene-change' };
  }

  const seamBreak = resolveSeamBreak(next, options);
  if (seamBreak?.declared && seamBreak.reason) {
    return { ...base, skipped: true, skipReason: 'seam-break', seamBreakReason: seamBreak.reason };
  }

  const prevEx = extractSeamContract(prev, 'exit');
  const nextEx = extractSeamContract(next, 'entry');
  base.prev = prevEx.contract;
  base.next = nextEx.contract;
  base.checked = true;

  if (seamBreak?.declared && !seamBreak.reason) {
    base.errors.push({
      code: SEAM_CONTRACT_CODES.MISMATCH,
      severity: 'error',
      field: 'seamBreak',
      message: 'seamBreak 必须带非空 reason 才能跳过接点相等检查',
    });
  }

  for (const [side, ex] of [['prev', prevEx], ['next', nextEx]]) {
    if (ex.missing.length === 0) continue;
    const entry = {
      code: SEAM_CONTRACT_CODES.MISSING,
      severity: production ? 'error' : 'warning',
      side,
      fields: [...ex.missing],
      message:
        side === 'prev'
          ? `上段接点契约缺失字段：${ex.missing.join('、')}`
          : `下段接点契约缺失字段：${ex.missing.join('、')}`,
    };
    if (production) base.errors.push(entry);
    else base.warnings.push(entry);
  }

  if (prevEx.contract && nextEx.contract) {
    for (const field of SEAM_CONTRACT_FIELDS) {
      if (!prevEx.present.includes(field) || !nextEx.present.includes(field)) continue;
      if (!fieldEqual(field, prevEx.contract[field], nextEx.contract[field])) {
        const mismatch = {
          code: SEAM_CONTRACT_CODES.MISMATCH,
          severity: 'error',
          field,
          prev: prevEx.contract[field],
          next: nextEx.contract[field],
          message: `同场接点字段 ${field} 不相等，上段出口与下段入口必须一致`,
        };
        base.mismatches.push(mismatch);
        base.errors.push(mismatch);
      }
    }
  }

  base.ok = base.errors.length === 0;
  return base;
}

/**
 * Validate every adjacent seam in a segment list. Returns
 * { ok, results, errors } with per-pair results annotated by index and
 * segment ids, and errors flattened with their pair index.
 */
export function validateSeamChain(segments, options = {}) {
  const list = Array.isArray(segments) ? segments : [];
  const results = [];
  const errors = [];
  for (let i = 1; i < list.length; i += 1) {
    const result = validateSeamContract(list[i - 1], list[i], options);
    const annotated = {
      ...result,
      index: i,
      fromSegmentId: cleanStr(list[i - 1]?.segmentId ?? list[i - 1]?.id) || null,
      toSegmentId: cleanStr(list[i]?.segmentId ?? list[i]?.id) || null,
    };
    results.push(annotated);
    for (const err of result.errors) errors.push({ ...err, index: i });
  }
  return { ok: errors.length === 0, results, errors };
}
