/**
 * ReelNode - src/core/continuityGuards.js
 * Pure, zero-dependency continuity guard helpers for cut classification,
 * tail-frame reanchor suggestions, planning-only cut keyframes, and
 * single-take prompt constraints.
 *
 * Every check produces evidence or suggestions only:
 * - Nothing here approves a cut, applies a reanchor, or mutates inputs.
 * - Planning cut keyframes never enter reference order or first-frame slots.
 */

export const CONTINUITY_GUARDS_DEFAULTS = Object.freeze({
  expectedCutToleranceSec: 0.35,
  maxRelayDepth: 3,
  minTailSharpness: 4,
  minTailKeyframeRatio: 0.35,
});

export const SINGLE_TAKE_EXCLUDED_MODES = Object.freeze([
  'sheet',
  'sketch',
  'storyboard',
]);

const SINGLE_TAKE_EXCLUDED_MODE_SET = new Set(SINGLE_TAKE_EXCLUDED_MODES);
const FLOAT_EPS = 1e-9;

function round(value, digits = 3) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** digits;
  const r = Math.round((n + Number.EPSILON) * f) / f;
  return r === 0 ? 0 : r;
}

function finiteOrNull(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function cleanStr(value) {
  if (typeof value === 'string') return value.trim();
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value).trim();
  return '';
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) {
      deepFreeze(value[key]);
    }
    Object.freeze(value);
  }
  return value;
}

function makeWarning(code, message, extra = {}) {
  return {
    code,
    message,
    ...extra,
    severity: 'warning',
    evidenceOnly: true,
    approved: false,
    autoApproved: false,
  };
}

function normalizeCharacterList(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const name = typeof item === 'string'
      ? item.trim()
      : isPlainObject(item)
        ? cleanStr(item.name ?? item.label ?? item.id)
        : '';
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Unexpected cut classification                                       */
/* ------------------------------------------------------------------ */

/**
 * Exclude planned cut points (within toleranceSec, default 0.35s) from
 * detected cut timestamps using greedy closest-pair 1-to-1 matching.
 * Returns `{ unexpected, matched, warnings, toleranceSec, evidenceOnly, approved, autoApproved }`.
 */
export function classifyUnexpectedCuts({
  detectedCutsSec = [],
  expectedCutsSec = [],
  toleranceSec = CONTINUITY_GUARDS_DEFAULTS.expectedCutToleranceSec,
} = {}) {
  const warnings = [];
  const parsedTolerance = finiteOrNull(toleranceSec);
  const tolerance = parsedTolerance !== null && parsedTolerance >= 0
    ? parsedTolerance
    : CONTINUITY_GUARDS_DEFAULTS.expectedCutToleranceSec;

  if (toleranceSec !== undefined && toleranceSec !== null && (parsedTolerance === null || parsedTolerance < 0)) {
    warnings.push(makeWarning(
      'INVALID_TOLERANCE',
      `无效容差 ${String(toleranceSec)}，已回退到默认值 ${CONTINUITY_GUARDS_DEFAULTS.expectedCutToleranceSec}s`,
      { toleranceSec: tolerance },
    ));
  }

  const detected = [];
  if (Array.isArray(detectedCutsSec)) {
    detectedCutsSec.forEach((raw, index) => {
      const sec = finiteOrNull(raw);
      if (sec === null || sec < 0) {
        warnings.push(makeWarning(
          'INVALID_DETECTED_CUT',
          `忽略无效检测切点（索引 ${index}）：${String(raw)}`,
          { index, raw: raw ?? null },
        ));
        return;
      }
      detected.push(round(sec, 3));
    });
  } else if (detectedCutsSec !== undefined && detectedCutsSec !== null) {
    warnings.push(makeWarning(
      'INVALID_DETECTED_CUTS_LIST',
      'detectedCutsSec 不是数组，已按空列表处理',
    ));
  }

  const expected = [];
  if (Array.isArray(expectedCutsSec)) {
    expectedCutsSec.forEach((raw, index) => {
      const sec = finiteOrNull(raw);
      if (sec === null || sec < 0) {
        warnings.push(makeWarning(
          'INVALID_EXPECTED_CUT',
          `忽略无效计划切点（索引 ${index}）：${String(raw)}`,
          { index, raw: raw ?? null },
        ));
        return;
      }
      expected.push(round(sec, 3));
    });
  } else if (expectedCutsSec !== undefined && expectedCutsSec !== null) {
    warnings.push(makeWarning(
      'INVALID_EXPECTED_CUTS_LIST',
      'expectedCutsSec 不是数组，已按空列表处理',
    ));
  }

  detected.sort((a, b) => a - b);
  expected.sort((a, b) => a - b);

  // Build candidate pairs within tolerance and greedily match closest first (1-to-1).
  const candidates = [];
  for (let di = 0; di < detected.length; di += 1) {
    for (let ei = 0; ei < expected.length; ei += 1) {
      const delta = Math.abs(detected[di] - expected[ei]);
      if (delta <= tolerance + FLOAT_EPS) {
        candidates.push({ di, ei, delta });
      }
    }
  }
  candidates.sort((a, b) => (a.delta - b.delta) || (a.di - b.di) || (a.ei - b.ei));

  const matchedDetected = new Set();
  const matchedExpected = new Set();
  const matched = [];

  for (const pair of candidates) {
    if (matchedDetected.has(pair.di) || matchedExpected.has(pair.ei)) continue;
    matchedDetected.add(pair.di);
    matchedExpected.add(pair.ei);
    matched.push({
      detectedSec: detected[pair.di],
      expectedSec: expected[pair.ei],
      deltaSec: round(pair.delta, 3),
    });
  }
  matched.sort((a, b) => (a.detectedSec - b.detectedSec) || (a.expectedSec - b.expectedSec));

  const unexpected = [];
  for (let di = 0; di < detected.length; di += 1) {
    if (matchedDetected.has(di)) continue;
    const cutSec = detected[di];
    unexpected.push(cutSec);

    let nearestExpectedSec = null;
    let nearestDeltaSec = null;
    for (const expSec of expected) {
      const delta = Math.abs(cutSec - expSec);
      if (nearestDeltaSec === null || delta < nearestDeltaSec) {
        nearestDeltaSec = delta;
        nearestExpectedSec = expSec;
      }
    }

    warnings.push(makeWarning(
      'UNEXPECTED_CUT',
      nearestExpectedSec === null
        ? `检测到非计划切点 ${cutSec}s（无计划切点列表），仅作证据提示`
        : `检测到非计划切点 ${cutSec}s（最近计划切点 ${nearestExpectedSec}s，偏差 ${round(nearestDeltaSec, 3)}s，超出容差 ${tolerance}s），仅作证据提示`,
      {
        cutSec,
        nearestExpectedSec,
        nearestDeltaSec: nearestDeltaSec === null ? null : round(nearestDeltaSec, 3),
        toleranceSec: tolerance,
      },
    ));
  }

  return deepFreeze({
    unexpected,
    matched,
    warnings,
    toleranceSec: tolerance,
    evidenceOnly: true,
    approved: false,
    autoApproved: false,
  });
}

/* ------------------------------------------------------------------ */
/* Tail-frame reanchor suggestion                                      */
/* ------------------------------------------------------------------ */

/**
 * Evaluate whether to suggest re-anchoring to a master/keyframe instead of
 * continuing tail-frame relay. Suggestion-only: always sets
 * `requiresHumanConfirmation: true` and `autoApply: false`.
 */
export function suggestTailReanchor({
  relayDepth = null,
  tailSharpness = null,
  keyframeSharpness = null,
  prevCharacters = [],
  nextCharacters = [],
  sceneChanged = false,
} = {}) {
  const reasons = [];
  const details = [];

  const depth = finiteOrNull(relayDepth);
  const tail = finiteOrNull(tailSharpness);
  const keyframe = finiteOrNull(keyframeSharpness);
  const isSceneChanged = sceneChanged === true;

  if (depth !== null && depth >= CONTINUITY_GUARDS_DEFAULTS.maxRelayDepth) {
    const code = 'RELAY_DEPTH_LIMIT';
    reasons.push(code);
    details.push({
      code,
      message: `连续尾帧接力深度 ${depth} >= ${CONTINUITY_GUARDS_DEFAULTS.maxRelayDepth}，建议重锚以防误差累积`,
    });
  }

  if (tail !== null && tail < CONTINUITY_GUARDS_DEFAULTS.minTailSharpness) {
    const code = 'TAIL_SHARPNESS_LOW';
    reasons.push(code);
    details.push({
      code,
      message: `尾帧清晰度 ${round(tail, 3)} < ${CONTINUITY_GUARDS_DEFAULTS.minTailSharpness}，建议重锚`,
    });
  }

  let keyframeRatio = null;
  if (tail !== null && keyframe !== null && keyframe > 0) {
    keyframeRatio = round(tail / keyframe, 4);
    const minByKeyframe = CONTINUITY_GUARDS_DEFAULTS.minTailKeyframeRatio * keyframe;
    if (tail < minByKeyframe - FLOAT_EPS) {
      const code = 'TAIL_SHARPNESS_DROP';
      reasons.push(code);
      details.push({
        code,
        message: `尾帧清晰度 ${round(tail, 3)} 低于关键帧清晰度 ${round(keyframe, 3)} 的 ${CONTINUITY_GUARDS_DEFAULTS.minTailKeyframeRatio} 倍（阈值 ${round(minByKeyframe, 3)}），建议重锚`,
      });
    }
  }

  const prevChars = normalizeCharacterList(prevCharacters);
  const nextChars = normalizeCharacterList(nextCharacters);
  const prevKeySet = new Set(prevChars.map((name) => name.toLowerCase()));
  const sharedCharacters = nextChars.filter((name) => prevKeySet.has(name.toLowerCase()));

  if (prevChars.length > 0 && nextChars.length > 0 && sharedCharacters.length === 0) {
    const code = 'NO_CHARACTER_OVERLAP';
    reasons.push(code);
    details.push({
      code,
      message: '相邻正反打镜头角色无交集，建议重锚而不是继续尾帧接力',
    });
  }

  if (isSceneChanged) {
    const code = 'SCENE_CHANGED';
    reasons.push(code);
    details.push({
      code,
      message: '检测到换场，建议断开尾帧接力并重锚',
    });
  }

  const suggest = reasons.length > 0;

  return deepFreeze({
    suggest,
    reasons,
    details,
    action: suggest ? 'reanchor_from_keyframe' : 'keep_tail_relay',
    requiresHumanConfirmation: true,
    autoApply: false,
    evidenceOnly: true,
    approved: false,
    autoApproved: false,
    metrics: {
      relayDepth: depth,
      tailSharpness: tail === null ? null : round(tail, 3),
      keyframeSharpness: keyframe === null ? null : round(keyframe, 3),
      keyframeRatio,
      sharedCharacters,
      sceneChanged: isSceneChanged,
    },
  });
}

/* ------------------------------------------------------------------ */
/* Planning-only cut keyframes                                         */
/* ------------------------------------------------------------------ */

/**
 * Normalize optional planning-only cut keyframes without throwing.
 * Invalid entries are collected into `warnings`. Normalized output and every
 * entry always enforce:
 *   planningOnly: true
 *   entersReferenceOrder: false
 *   entersFirstFrame: false
 */
export function normalizeCutKeyframes(input) {
  const warnings = [];
  const baseEnvelope = (keyframes) => deepFreeze({
    keyframes,
    warnings,
    planningOnly: true,
    entersReferenceOrder: false,
    entersFirstFrame: false,
    optional: true,
  });

  if (input === undefined || input === null) {
    return baseEnvelope([]);
  }

  if (!Array.isArray(input)) {
    warnings.push(makeWarning(
      'INVALID_CUT_KEYFRAMES_INPUT',
      'cutKeyframes 可选规划字段必须为数组，已忽略非法输入',
    ));
    return baseEnvelope([]);
  }

  const normalized = [];

  input.forEach((item, index) => {
    if (!isPlainObject(item)) {
      warnings.push(makeWarning(
        'INVALID_CUT_KEYFRAME_ITEM',
        `切点关键帧项无效（索引 ${index}），已忽略`,
        { index },
      ));
      return;
    }

    const rawTime = item.atSec ?? item.timeSec ?? item.sec ?? item.timestampSec;
    const atSec = finiteOrNull(rawTime);
    if (atSec === null || atSec < 0) {
      warnings.push(makeWarning(
        'INVALID_CUT_KEYFRAME_TIME',
        `切点关键帧时间无效（索引 ${index}）：${String(rawTime)}，已忽略`,
        { index, rawTime: rawTime ?? null },
      ));
      return;
    }

    if (
      item.planningOnly === false
      || item.entersReferenceOrder === true
      || item.entersFirstFrame === true
    ) {
      warnings.push(makeWarning(
        'PLANNING_ONLY_ENFORCED',
        `切点关键帧（索引 ${index}）仅用于规划，已强制禁止进入参考顺序或首帧`,
        { index },
      ));
    }

    const id = cleanStr(item.id ?? item.cutId) || `cut_kf_${index + 1}`;
    const shotId = cleanStr(item.shotId ?? item.segmentId);
    const label = cleanStr(item.label ?? item.title);
    const framePath = cleanStr(item.framePath ?? item.imagePath ?? item.path);
    const assetId = cleanStr(item.assetId);
    const note = cleanStr(item.note ?? item.description);

    normalized.push({
      _order: index,
      entry: {
        id,
        atSec: round(atSec, 3),
        shotId,
        label,
        framePath,
        assetId,
        note,
        planningOnly: true,
        entersReferenceOrder: false,
        entersFirstFrame: false,
      },
    });
  });

  normalized.sort((a, b) => (a.entry.atSec - b.entry.atSec) || (a._order - b._order));

  return baseEnvelope(normalized.map((item) => item.entry));
}

/* ------------------------------------------------------------------ */
/* Single-take prompt guard                                            */
/* ------------------------------------------------------------------ */

/**
 * Build single-take continuity guard text enforcing a character whitelist,
 * forbidding unlisted bystanders, and forbidding internal cuts.
 * Active ONLY when `allowInternalCut === false` and `mode` is not one of
 * `sheet`, `sketch`, or `storyboard`. Otherwise returns an empty string.
 */
export function buildSingleTakeGuard({
  allowInternalCut,
  mode = '',
  characters = [],
} = {}) {
  if (allowInternalCut !== false) return '';

  const normalizedMode = cleanStr(mode).toLowerCase();
  if (SINGLE_TAKE_EXCLUDED_MODE_SET.has(normalizedMode)) return '';

  const whitelist = normalizeCharacterList(characters);
  const whitelistText = whitelist.length > 0
    ? whitelist.join('、')
    : '无（未指定出镜角色）';

  return `单镜头连续拍摄（严禁镜内切镜、转场或跳切）；出镜角色白名单：${whitelistText}；禁止出现白名单外的路人、群演或无关人物入画。`;
}
