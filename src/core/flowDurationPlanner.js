/**
 * ReelNode - src/core/flowDurationPlanner.js
 * Pure ESM planner for Flow 8-second video generation units (#6).
 *
 * Rules (Single Source of Truth from ./segmentRules.js):
 *  - Every executable Flow segment has duration <= FLOW_CLIP_SEC (8s).
 *  - Overlong shots (> 8s, using max of specified duration and dialogue estimate by default)
 *    are automatically split into multiple <= 8s child segments along sentence/clause
 *    boundaries (or proportional character fallback) without dropping a single character
 *    of dialogue.
 *  - Adjacent same-scene short segments (< FLOW_CLIP_MIN_MERGE_SEC, default 3s) are
 *    merged when their combined duration <= FLOW_CLIP_SEC (8s).
 *  - Cross-scene merges are strictly forbidden and recorded as warnings.
 *  - Dialogue duration estimation reuses `estimateDialogueDuration` from `segmentRules.js`.
 *  - Strict invariants:
 *      sum(segments.durationSec) === totalPlannedSec (within 1e-6)
 *      sum(segments.estimatedDialogueSec) === estimatedDialogueTotalSec (within 1e-6)
 *      overflowCount === 0
 */

import {
  FLOW_CLIP_SEC,
  FLOW_CLIP_MIN_MERGE_SEC,
  SHOT_DURATION_DEFAULT_SEC,
  DEFAULT_ACTION_BUFFER_SEC,
  estimateDialogueDuration,
  countDialogueUnits,
} from './segmentRules.js';
import { evaluateDialogueDensity } from './dialogueDensity.js';

export { FLOW_CLIP_SEC, FLOW_CLIP_MIN_MERGE_SEC };

const EPS = 1e-6;

export function roundSec(value, decimals = 3) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** decimals;
  return Math.round((n + Number.EPSILON) * f) / f;
}

function cleanStr(v) {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

function normalizeSceneId(raw) {
  return cleanStr(raw).replace(/^@+/, '').trim() || 'default';
}

function pickEstimatedDialogueSec(dialogue, speechMode = 'recommended') {
  const text = cleanStr(dialogue);
  if (!text) return 0;
  const est = estimateDialogueDuration(text, { actionBufferSec: DEFAULT_ACTION_BUFFER_SEC });
  if (speechMode === 'min') return roundSec(est.minSec);
  if (speechMode === 'max') return roundSec(est.maxSec);
  if (speechMode === 'nominal') {
    const units = countDialogueUnits(text);
    const nominalRate = (est.minRate + est.maxRate) / 2;
    return units.effectiveChars === 0
      ? roundSec(est.minSec)
      : roundSec(units.effectiveChars / nominalRate + est.actionBufferSec);
  }
  return roundSec(est.recommendedSec);
}

/**
 * Splits a dialogue string into `partCount` non-empty (when possible) ordered clauses
 * aligned with sentence punctuation, falling back to proportional character splits.
 * Strictly preserves all characters (ignoring only outer trim around split separators).
 */
export function splitDialogueByClauses(dialogue, partCount, targetDurations = []) {
  const text = cleanStr(dialogue);
  const count = Math.max(1, Math.floor(Number(partCount) || 1));
  if (count === 1 || !text) {
    const out = new Array(count).fill('');
    out[0] = text;
    return out;
  }

  // Split into atomic clauses keeping punctuation attached to the preceding clause.
  const majorTokens = text.match(/[^。！？!?；;]+[。！？!?；;]*/g) || [text];
  let tokens = majorTokens.map((t) => t.trim()).filter(Boolean);

  if (tokens.length < count) {
    const finer = [];
    for (const tok of tokens) {
      const subs = tok.match(/[^，,、：:]+[，,、：:]*/g) || [tok];
      for (const s of subs) {
        const trimmed = s.trim();
        if (trimmed) finer.push(trimmed);
      }
    }
    tokens = finer;
  }

  // If still fewer tokens than parts, slice proportionally by code points without dropping chars.
  if (tokens.length < count) {
    const chars = Array.from(text);
    const weights = Array.isArray(targetDurations) && targetDurations.length === count
      ? targetDurations.map((d) => Math.max(0.1, Number(d) || 1))
      : new Array(count).fill(1);
    const totalW = weights.reduce((a, b) => a + b, 0);
    const parts = [];
    let cursor = 0;
    for (let i = 0; i < count; i++) {
      if (i === count - 1) {
        parts.push(chars.slice(cursor).join('').trim());
      } else {
        const ideal = Math.max(1, Math.round((chars.length * weights[i]) / totalW));
        const remainingParts = count - 1 - i;
        const maxTake = Math.max(0, chars.length - cursor - remainingParts);
        const take = chars.length - cursor > remainingParts ? Math.min(ideal, maxTake) : (chars.length > cursor ? 1 : 0);
        parts.push(chars.slice(cursor, cursor + take).join('').trim());
        cursor += take;
      }
    }
    return parts;
  }

  // Greedily group tokens to match proportional target durations.
  const totalLen = tokens.reduce((s, t) => s + Array.from(t).length, 0);
  const weights = Array.isArray(targetDurations) && targetDurations.length === count
    ? targetDurations.map((d) => Math.max(0.1, Number(d) || 1))
    : new Array(count).fill(1);
  const totalW = weights.reduce((a, b) => a + b, 0);

  const groups = [];
  let tokIdx = 0;
  for (let i = 0; i < count; i++) {
    if (i === count - 1) {
      groups.push(tokens.slice(tokIdx).join(''));
      break;
    }
    const targetLen = (totalLen * weights[i]) / totalW;
    const remainingGroups = count - 1 - i;
    const picked = [];
    let accLen = 0;
    while (tokIdx < tokens.length - remainingGroups) {
      const nextLen = Array.from(tokens[tokIdx]).length;
      if (picked.length > 0 && Math.abs(accLen + nextLen - targetLen) > Math.abs(accLen - targetLen)) {
        break;
      }
      picked.push(tokens[tokIdx]);
      accLen += nextLen;
      tokIdx += 1;
      if (accLen >= targetLen) break;
    }
    groups.push(picked.join(''));
  }
  return groups;
}

/**
 * Splits a single duration > maxClipSec into balanced segments all <= maxClipSec,
 * summing exactly to totalSec (within rounding precision).
 */
export function distributeDuration(totalSec, maxClipSec = FLOW_CLIP_SEC) {
  const total = roundSec(Math.max(0, Number(totalSec) || 0));
  const cap = Math.max(0.5, Number(maxClipSec) || FLOW_CLIP_SEC);
  if (total <= cap + EPS) return [total];

  const partCount = Math.ceil((total - EPS) / cap);
  const base = Math.floor((total / partCount) * 1000) / 1000;
  const parts = new Array(partCount).fill(base);
  const used = base * (partCount - 1);
  parts[partCount - 1] = roundSec(total - used);

  // Guard against any rounding edge pushing the last segment over cap
  let overflow = parts[partCount - 1] - cap;
  if (overflow > EPS) {
    parts[partCount - 1] = roundSec(cap);
    for (let i = 0; i < partCount - 1 && overflow > EPS; i++) {
      const room = roundSec(cap - parts[i]);
      if (room > EPS) {
        const add = roundSec(Math.min(room, overflow));
        parts[i] = roundSec(parts[i] + add);
        overflow = roundSec(overflow - add);
      }
    }
  }
  return parts;
}

/**
 * Splits an overlong normalized shot into <= maxClipSec Flow segments.
 */
export function splitOverlongShot(shot, opts = {}) {
  const maxClipSec = Math.max(1, Number(opts.maxClipSec ?? FLOW_CLIP_SEC) || FLOW_CLIP_SEC);
  const speechMode = opts.speechMode || 'recommended';
  const duration = roundSec(shot.effectiveSec);
  const parts = distributeDuration(duration, maxClipSec);
  const partTotal = parts.length;
  const dialogueParts = splitDialogueByClauses(shot.dialogue, partTotal, parts);

  return parts.map((dur, idx) => {
    const partDialogue = dialogueParts[idx] || '';
    const estDialogueSec = pickEstimatedDialogueSec(partDialogue, speechMode);
    return {
      segmentId: `${shot.id}_p${idx + 1}`,
      parentShotId: shot.id,
      mergedFromShotIds: [shot.id],
      partIndex: idx + 1,
      partTotal,
      sceneId: shot.sceneId,
      label: partTotal > 1 ? `${shot.label} (${idx + 1}/${partTotal})` : shot.label,
      action: shot.action,
      camera: shot.camera,
      dialogue: partDialogue,
      dialogueLines: partDialogue ? [partDialogue] : [],
      durationSec: dur,
      estimatedDialogueSec: estDialogueSec,
      maxSegmentSec: maxClipSec,
      engine: 'flow',
      engineId: 'flow-veo-web',
      planAction: partTotal > 1 ? 'split' : 'keep',
      mergeReason: '',
      splitGroupId: shot.splitGroupId || null,
      continuation: Boolean(shot.continuation),
      endsWithContinuation: idx === partTotal - 1 && Boolean(shot.continuation),
    };
  });
}

function normalizeInputShot(raw, idx, opts = {}) {
  const speechMode = opts.speechMode || 'recommended';
  const durationMode = opts.durationMode || 'max'; // 'max' | 'specified' | 'dialogue'
  const id = cleanStr(raw?.id || raw?.shotId) || `S${idx + 1}`;
  const sceneId = normalizeSceneId(raw?.sceneId || raw?.scene);
  const dialogue = cleanStr(raw?.dialogue || raw?.line || '');
  const label = cleanStr(raw?.label || raw?.title || raw?.name) || id;
  const action = cleanStr(raw?.action || '');
  const camera = cleanStr(raw?.camera || '');
  const estDialogueSec = pickEstimatedDialogueSec(dialogue, speechMode);

  const hasSpecified = Number.isFinite(Number(raw?.durationSec)) && Number(raw?.durationSec) > 0;
  const specifiedSec = hasSpecified ? roundSec(Number(raw.durationSec)) : (estDialogueSec > 0 ? estDialogueSec : SHOT_DURATION_DEFAULT_SEC);

  let effectiveSec = specifiedSec;
  if (durationMode === 'dialogue' && estDialogueSec > 0) {
    effectiveSec = estDialogueSec;
  } else if (durationMode === 'max') {
    effectiveSec = roundSec(Math.max(specifiedSec, estDialogueSec));
  }

  return {
    id,
    sceneId,
    label,
    action,
    camera,
    dialogue,
    specifiedDurationSec: specifiedSec,
    estimatedDialogueSec: estDialogueSec,
    effectiveSec,
    splitGroupId: cleanStr(raw?.splitGroupId) || null,
    continuation: raw?.continuation === true,
  };
}

function mergeTwoSegments(a, b, opts = {}) {
  const maxClipSec = Math.max(1, Number(opts.maxClipSec ?? FLOW_CLIP_SEC) || FLOW_CLIP_SEC);
  const speechMode = opts.speechMode || 'recommended';
  const mergedFromShotIds = [...new Set([...(a.mergedFromShotIds || [a.parentShotId]), ...(b.mergedFromShotIds || [b.parentShotId])])];
  const dialogueLines = [...(a.dialogueLines || (a.dialogue ? [a.dialogue] : [])), ...(b.dialogueLines || (b.dialogue ? [b.dialogue] : []))].filter(Boolean);
  const dialogue = dialogueLines.join(' ');
  const combinedSec = roundSec(a.durationSec + b.durationSec);
  const estDialogueSec = pickEstimatedDialogueSec(dialogue, speechMode);
  const reason = `同场景(${a.sceneId})相邻过短片段合并：${roundSec(a.durationSec)}s + ${roundSec(b.durationSec)}s = ${combinedSec}s ≤ ${maxClipSec}s`;

  return {
    segmentId: mergedFromShotIds.join('+'),
    parentShotId: a.parentShotId,
    mergedFromShotIds,
    partIndex: 1,
    partTotal: 1,
    sceneId: a.sceneId,
    label: `${mergedFromShotIds.join('+')}`,
    action: [a.action, b.action].filter(Boolean).join('；'),
    camera: [a.camera, b.camera].filter(Boolean).join(' / '),
    dialogue,
    dialogueLines,
    durationSec: combinedSec,
    estimatedDialogueSec: estDialogueSec,
    maxSegmentSec: maxClipSec,
    engine: 'flow',
    engineId: 'flow-veo-web',
    planAction: 'merge',
    mergeReason: reason,
    splitGroupId: a.splitGroupId && a.splitGroupId === b.splitGroupId ? a.splitGroupId : null,
    continuation: Boolean(b.continuation),
    endsWithContinuation: Boolean(b.endsWithContinuation),
  };
}

/**
 * Plans an ordered array of shots into executable Flow <= 8s segments.
 *
 * @param {Array<object>} shots
 * @param {object} [opts]
 * @param {number} [opts.maxClipSec=FLOW_CLIP_SEC]
 * @param {number} [opts.minMergeSec=FLOW_CLIP_MIN_MERGE_SEC]
 * @param {'max'|'specified'|'dialogue'} [opts.durationMode='max']
 * @param {'recommended'|'nominal'|'min'|'max'} [opts.speechMode='recommended']
 */
export function planFlowDurations(shots = [], opts = {}) {
  const maxClipSec = Math.max(1, Number(opts.maxClipSec ?? FLOW_CLIP_SEC) || FLOW_CLIP_SEC);
  const minMergeSec = Math.max(0, Number(opts.minMergeSec ?? FLOW_CLIP_MIN_MERGE_SEC) || FLOW_CLIP_MIN_MERGE_SEC);
  const speechMode = opts.speechMode || 'recommended';
  const durationMode = opts.durationMode || 'max';
  const list = Array.isArray(shots) ? shots : [];

  const warnings = [];
  const normalizedShots = list.map((s, i) => normalizeInputShot(s, i, { speechMode, durationMode }));

  // Step 1: Split overlong (> maxClipSec) shots
  let splitCount = 0;
  let splitSegmentCount = 0;
  const afterSplit = [];
  for (const shot of normalizedShots) {
    if (shot.effectiveSec > maxClipSec + EPS) {
      const parts = splitOverlongShot(shot, { maxClipSec, speechMode });
      splitCount += 1;
      splitSegmentCount += parts.length;
      warnings.push({
        code: 'FLOW_SHOT_SPLIT',
        shotId: shot.id,
        sceneId: shot.sceneId,
        originalSec: shot.effectiveSec,
        partCount: parts.length,
        message: `分镜 ${shot.id}（${shot.effectiveSec}s > ${maxClipSec}s）已按句读/比例自动拆分为 ${parts.length} 段 Flow 子段（每段 ≤ ${maxClipSec}s）`,
      });
      afterSplit.push(...parts);
    } else {
      afterSplit.push(...splitOverlongShot(shot, { maxClipSec, speechMode }));
    }
  }

  // Step 2: Merge adjacent same-scene short segments (< minMergeSec) when combined <= maxClipSec
  let mergeCount = 0;
  let crossSceneBlockedCount = 0;
  const merged = [];

  for (let i = 0; i < afterSplit.length; i++) {
    const curr = afterSplit[i];
    if (merged.length === 0) {
      merged.push(curr);
      continue;
    }
    const prev = merged[merged.length - 1];
    const eitherShort = prev.durationSec < minMergeSec - EPS || curr.durationSec < minMergeSec - EPS;
    const sameScene = prev.sceneId === curr.sceneId;
    const fitsInClip = prev.durationSec + curr.durationSec <= maxClipSec + EPS;
    const neitherSplitPart = prev.planAction !== 'split' && curr.planAction !== 'split';
    // Never merge across a dangling split-dialogue boundary: a segment must
    // not end on a continuation clause (从今日起，) nor swallow one mid-group.
    const danglingBoundary = (prev.endsWithContinuation && curr.splitGroupId !== prev.splitGroupId)
      || (curr.continuation && curr.splitGroupId && prev.splitGroupId !== curr.splitGroupId);

    if (eitherShort && !sameScene && neitherSplitPart) {
      crossSceneBlockedCount += 1;
      warnings.push({
        code: 'CROSS_SCENE_MERGE_BLOCKED',
        fromShotId: prev.segmentId,
        toShotId: curr.segmentId,
        fromSceneId: prev.sceneId,
        toSceneId: curr.sceneId,
        message: `禁止跨场景合并：${prev.segmentId}（${prev.sceneId}, ${prev.durationSec}s）与 ${curr.segmentId}（${curr.sceneId}, ${curr.durationSec}s）`,
      });
      merged.push(curr);
    } else if (eitherShort && sameScene && fitsInClip && neitherSplitPart && !danglingBoundary) {
      const combined = mergeTwoSegments(prev, curr, { maxClipSec, speechMode });
      merged[merged.length - 1] = combined;
      mergeCount += 1;
      warnings.push({
        code: 'FLOW_SHORT_MERGED',
        mergedFromShotIds: combined.mergedFromShotIds,
        sceneId: combined.sceneId,
        durationSec: combined.durationSec,
        message: combined.mergeReason,
      });
    } else {
      merged.push(curr);
    }
  }

  // Step 3: Compute strict timeline offsets and reconciled totals
  let cursor = 0;
  const segments = merged.map((seg, idx) => {
    const durationSec = roundSec(seg.durationSec);
    const startSec = roundSec(cursor);
    const endSec = roundSec(cursor + durationSec);
    cursor = endSec;
    // Re-evaluate dialogue estimate directly via segmentRules SSOT
    const estimatedDialogueSec = pickEstimatedDialogueSec(seg.dialogue, speechMode);
    return {
      ...seg,
      order: idx + 1,
      durationSec,
      startSec,
      endSec,
      estimatedDialogueSec,
      maxSegmentSec: maxClipSec,
      withinFlowLimit: durationSec <= maxClipSec + EPS,
    };
  });

  const originalTotalSec = roundSec(normalizedShots.reduce((s, x) => s + x.effectiveSec, 0));
  const totalPlannedSec = roundSec(segments.reduce((s, x) => s + x.durationSec, 0));
  const estimatedDialogueTotalSec = roundSec(segments.reduce((s, x) => s + x.estimatedDialogueSec, 0));
  const overflowCount = segments.filter((s) => s.durationSec > maxClipSec + EPS).length;
  const densitySource = opts.sourceScript || normalizedShots;
  const dialogueDensity = evaluateDialogueDensity(
    densitySource,
    segments,
    opts.dialogueDensityOptions || {
      explicitlyTrimmed: Boolean(opts.explicitlyTrimmed || opts.confirmedTrim),
      confirmedTrim: Boolean(opts.confirmedTrim || opts.explicitlyTrimmed),
      trimReason: opts.trimReason || '',
    },
  );
  if (dialogueDensity.blocked) {
    warnings.push({
      code: 'DIALOGUE_DENSITY_BLOCKED',
      severity: 'error',
      blocked: true,
      affectedShotIds: dialogueDensity.affectedShots.map((a) => a.shotId),
      message: dialogueDensity.issues[0]?.message || 'Flow 规划对白密度低于阻断阈值',
    });
  } else if (dialogueDensity.status === 'warn') {
    warnings.push({
      code: dialogueDensity.issues[0]?.code || 'DIALOGUE_DENSITY_WARN',
      severity: 'warning',
      affectedShotIds: dialogueDensity.affectedShots.map((a) => a.shotId),
      message: dialogueDensity.issues[0]?.message || 'Flow 规划对白密度低于告警阈值',
    });
  }

  const summary = {
    maxClipSec,
    minMergeSec,
    durationMode,
    speechMode,
    inputShotCount: normalizedShots.length,
    flowCallCount: segments.length,
    originalTotalSec,
    totalPlannedSec,
    estimatedDialogueTotalSec,
    splitCount,
    splitSegmentCount,
    mergeCount,
    crossSceneBlockedCount,
    overflowCount,
    durationReconciled: Math.abs(totalPlannedSec - segments.reduce((s, x) => s + x.durationSec, 0)) <= EPS,
    dialogueReconciled: Math.abs(estimatedDialogueTotalSec - segments.reduce((s, x) => s + x.estimatedDialogueSec, 0)) <= EPS,
    dialogueDensityStatus: dialogueDensity.status,
    dialogueCharRetention: dialogueDensity.charRetention,
  };

  const flowPayload = {
    engine: 'flow',
    engineId: 'flow-veo-web',
    maxSegmentSec: maxClipSec,
    minMergeSec,
    flowCallCount: summary.flowCallCount,
    totalPlannedSec: summary.totalPlannedSec,
    estimatedDialogueTotalSec: summary.estimatedDialogueTotalSec,
    overflowCount: summary.overflowCount,
    dialogueDensity,
    segments: segments.map((s) => ({
      segmentId: s.segmentId,
      order: s.order,
      parentShotId: s.parentShotId,
      mergedFromShotIds: s.mergedFromShotIds,
      partIndex: s.partIndex,
      partTotal: s.partTotal,
      sceneId: s.sceneId,
      durationSec: s.durationSec,
      estimatedDialogueSec: s.estimatedDialogueSec,
      startSec: s.startSec,
      endSec: s.endSec,
      maxSegmentSec: s.maxSegmentSec,
      planAction: s.planAction,
      dialogue: s.dialogue,
    })),
  };

  return {
    ok: overflowCount === 0 && !dialogueDensity.blocked,
    summary,
    inputShots: normalizedShots,
    segments,
    warnings,
    dialogueDensity,
    flowPayload,
  };
}

export function buildFlowExecutionPlan(shots = [], opts = {}) {
  return planFlowDurations(shots, opts).flowPayload;
}
