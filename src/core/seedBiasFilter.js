/**
 * ReelNode - seedBiasFilter.js
 * 经验候选的六轴归因与 seed 偏差过滤（纯函数、ESM、零依赖、不可变深冻结）。
 *
 * 背景：从一次生成结果里总结「经验」时，变化可能来自六个轴——
 * prompt / negative / reference / characterDna / route / seed。
 * seed 只是随机源：把成败归因于某个 seed 值不可迁移、不可复现为
 * 方法，属于伪经验。过滤规则：
 * 1. 纯 seed 归因（只有 seed 一轴）-> 直接剔除
 *    （PURE_SEED_PSEUDO_EXPERIENCE），不进入候选池。
 * 2. 混杂降权：多轴同时变化时归因本身不确定，置信度按
 *    weightFactor = 非 seed 权重和 x 非 seed 主导轴权重 折减；
 *    seed 占比越高、轴越分散，折减越狠。单轴非 seed 归因不折减。
 * 3. 候选恒 candidate：无论入参自称 confirmed / active / promoted，
 *    出参 status 恒为 'candidate'，本模块不做任何自动晋升；
 *    晋升为正式经验必须走模块外的用户批准流程。
 * 4. 无归因 / 未知轴的候选同样剔除并给出原因码，不静默放行。
 */

export const SEED_BIAS_FILTER_SCHEMA_VERSION = '1.0.0';

/** 六轴归因（顺序固定，输出按此序）。 */
export const ATTRIBUTION_AXES = Object.freeze([
  'prompt',
  'negative',
  'reference',
  'characterDna',
  'route',
  'seed',
]);

export const ATTRIBUTION_AXIS_LABELS = Object.freeze({
  prompt: '提示词',
  negative: '负面提示词',
  reference: '参考素材',
  characterDna: '角色设定',
  route: '模型路线',
  seed: '随机种子',
});

const AXIS_ALIASES = Object.freeze({
  prompt: 'prompt',
  prompts: 'prompt',
  negative: 'negative',
  negative_prompt: 'negative',
  negativeprompt: 'negative',
  reference: 'reference',
  references: 'reference',
  ref: 'reference',
  refs: 'reference',
  characterdna: 'characterDna',
  character_dna: 'characterDna',
  dna: 'characterDna',
  route: 'route',
  model_route: 'route',
  modelroute: 'route',
  model: 'route',
  seed: 'seed',
  seeds: 'seed',
});

export const SEED_BIAS_VERDICTS = Object.freeze([
  'accepted_candidate',
  'downweighted_candidate',
  'rejected_pure_seed',
  'rejected_unattributed',
  'rejected_unknown_axis',
]);

export const SEED_BIAS_REASON_CODES = Object.freeze({
  PURE_SEED_PSEUDO_EXPERIENCE: 'PURE_SEED_PSEUDO_EXPERIENCE',
  SEED_CONFOUNDED: 'SEED_CONFOUNDED',
  SEED_DOMINANT: 'SEED_DOMINANT',
  MULTI_AXIS_CONFOUNDED: 'MULTI_AXIS_CONFOUNDED',
  NO_ATTRIBUTION: 'NO_ATTRIBUTION',
  UNKNOWN_AXIS: 'UNKNOWN_AXIS',
  STATUS_FORCED_CANDIDATE: 'STATUS_FORCED_CANDIDATE',
});

/** seed 权重达到此值（但非纯 seed）时额外标记 SEED_DOMINANT。 */
export const SEED_DOMINANT_THRESHOLD = 0.5;

export const DEFAULT_CANDIDATE_CONFIDENCE = 0.5;

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

function clonePlain(value) {
  if (Array.isArray(value)) return value.map(clonePlain);
  if (isObj(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = clonePlain(v);
    return out;
  }
  return value;
}

function round6(n) {
  return Math.round(n * 1e6) / 1e6;
}

/** 归一化单个轴名；未知返回 null。 */
export function normalizeAttributionAxis(raw) {
  if (raw === null || raw === undefined) return null;
  const key = String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!key) return null;
  return AXIS_ALIASES[key] ?? AXIS_ALIASES[key.replace(/_/g, '')] ?? null;
}

function rawAttributionOf(candidate) {
  if (!isObj(candidate)) return null;
  return (
    candidate.attribution ??
    candidate.axes ??
    candidate.changedAxes ??
    candidate.axisWeights ??
    candidate.axis ??
    null
  );
}

/**
 * 归一化六轴归因权重。
 * 入参可为：轴名数组（等权）、权重对象 {prompt: 0.7, seed: 0.3}、
 * 或单个轴名字符串。输出权重和为 1（四舍五入到 6 位），
 * 未知轴单独列出，不静默吞掉。
 */
export function normalizeAttribution(raw) {
  const weights = {};
  const unknownAxes = [];
  const add = (axisRaw, weight) => {
    const axis = normalizeAttributionAxis(axisRaw);
    if (!axis) {
      const label = String(axisRaw);
      if (!unknownAxes.includes(label)) unknownAxes.push(label);
      return;
    }
    const w = Number(weight);
    if (!Number.isFinite(w) || w <= 0) return;
    weights[axis] = (weights[axis] ?? 0) + w;
  };

  if (typeof raw === 'string') {
    add(raw, 1);
  } else if (Array.isArray(raw)) {
    for (const item of raw) {
      if (isObj(item)) add(item.axis ?? item.name, item.weight ?? 1);
      else add(item, 1);
    }
  } else if (isObj(raw)) {
    for (const [k, v] of Object.entries(raw)) add(k, v);
  }

  const total = Object.values(weights).reduce((s, w) => s + w, 0);
  const normalized = {};
  if (total > 0) {
    for (const axis of ATTRIBUTION_AXES) {
      if (weights[axis] !== undefined) normalized[axis] = round6(weights[axis] / total);
    }
  }
  const axes = ATTRIBUTION_AXES.filter((a) => normalized[a] !== undefined);
  return deepFreeze({
    weights: normalized,
    axes: Object.freeze(axes),
    axisCount: axes.length,
    seedWeight: normalized.seed ?? 0,
    unknownAxes: Object.freeze(unknownAxes),
  });
}

function clampConfidence(raw, fallback) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(1, Math.max(0, n));
}

/**
 * 对单条经验候选做 seed 偏差判定。
 * 返回判定、折减系数与有效置信度；不改动入参。
 *
 * weightFactor = 非 seed 权重和 x 非 seed 主导轴权重：
 * - 单轴 prompt：1 x 1 = 1（不折减）
 * - prompt/seed 等权：0.5 x 0.5 = 0.25
 * - prompt 0.9 / seed 0.1：0.9 x 0.9 = 0.81
 * - seed 0.8 / prompt 0.2：0.2 x 0.2 = 0.04
 * - 三轴等权非 seed：1 x 1/3 = 0.333（纯混杂折减）
 * - 纯 seed：剔除，weightFactor = 0
 */
export function classifySeedBias(candidate = {}, opts = {}) {
  const attribution = normalizeAttribution(rawAttributionOf(candidate));
  const confidence = clampConfidence(
    candidate?.confidence,
    clampConfidence(opts.defaultConfidence, DEFAULT_CANDIDATE_CONFIDENCE),
  );
  const { axes, axisCount, seedWeight, unknownAxes, weights } = attribution;
  const reasonCodes = [];

  let verdict;
  let weightFactor;
  if (unknownAxes.length > 0) {
    verdict = 'rejected_unknown_axis';
    weightFactor = 0;
    reasonCodes.push(SEED_BIAS_REASON_CODES.UNKNOWN_AXIS);
  } else if (axisCount === 0) {
    verdict = 'rejected_unattributed';
    weightFactor = 0;
    reasonCodes.push(SEED_BIAS_REASON_CODES.NO_ATTRIBUTION);
  } else if (axisCount === 1 && axes[0] === 'seed') {
    verdict = 'rejected_pure_seed';
    weightFactor = 0;
    reasonCodes.push(SEED_BIAS_REASON_CODES.PURE_SEED_PSEUDO_EXPERIENCE);
  } else {
    const nonSeedWeights = axes.filter((a) => a !== 'seed').map((a) => weights[a]);
    const nonSeedSum = nonSeedWeights.reduce((s, w) => s + w, 0);
    const dominantNonSeed = Math.max(...nonSeedWeights);
    weightFactor = round6(nonSeedSum * dominantNonSeed);
    if (seedWeight > 0) reasonCodes.push(SEED_BIAS_REASON_CODES.SEED_CONFOUNDED);
    if (seedWeight >= SEED_DOMINANT_THRESHOLD) {
      reasonCodes.push(SEED_BIAS_REASON_CODES.SEED_DOMINANT);
    }
    if (axisCount > 1 && seedWeight === 0) {
      reasonCodes.push(SEED_BIAS_REASON_CODES.MULTI_AXIS_CONFOUNDED);
    }
    verdict = weightFactor >= 1 ? 'accepted_candidate' : 'downweighted_candidate';
  }

  return deepFreeze({
    schemaVersion: SEED_BIAS_FILTER_SCHEMA_VERSION,
    verdict,
    kept: verdict === 'accepted_candidate' || verdict === 'downweighted_candidate',
    attribution,
    axisCount,
    seedWeight,
    confounded: axisCount > 1,
    confidence,
    weightFactor,
    effectiveConfidence: round6(confidence * weightFactor),
    reasonCodes: Object.freeze(reasonCodes),
  });
}

function toCandidateRecord(candidate, classification) {
  const record = isObj(candidate) ? clonePlain(candidate) : { value: candidate };
  const claimedStatus = typeof record.status === 'string' ? record.status : null;
  const reasonCodes = [...classification.reasonCodes];
  if (claimedStatus !== null && claimedStatus !== 'candidate') {
    reasonCodes.push(SEED_BIAS_REASON_CODES.STATUS_FORCED_CANDIDATE);
  }
  // 候选恒 candidate：入参自称的晋升状态一律压回，不自动晋升。
  record.status = 'candidate';
  record.autoPromoted = false;
  record.claimedStatus = claimedStatus;
  record.seedBias = {
    verdict: classification.verdict,
    attribution: clonePlain(classification.attribution),
    axisCount: classification.axisCount,
    seedWeight: classification.seedWeight,
    confounded: classification.confounded,
    confidence: classification.confidence,
    weightFactor: classification.weightFactor,
    effectiveConfidence: classification.effectiveConfidence,
    reasonCodes,
  };
  return deepFreeze(record);
}

/**
 * 批量过滤经验候选。
 * kept 按 effectiveConfidence 降序（同分保持入参顺序）；
 * rejected 保留原候选与剔除原因，供审计而非静默丢弃。
 */
export function filterSeedBias(candidates = [], opts = {}) {
  const list = Array.isArray(candidates) ? candidates : [];
  const kept = [];
  const rejected = [];

  list.forEach((candidate, index) => {
    const classification = classifySeedBias(candidate, opts);
    const record = toCandidateRecord(candidate, classification);
    if (classification.kept) kept.push({ record, index });
    else rejected.push(record);
  });

  kept.sort((a, b) => {
    const diff = b.record.seedBias.effectiveConfidence - a.record.seedBias.effectiveConfidence;
    return diff !== 0 ? diff : a.index - b.index;
  });

  const keptRecords = kept.map((k) => k.record);
  const countBy = (arr, verdict) => arr.filter((r) => r.seedBias.verdict === verdict).length;
  const summary = {
    total: list.length,
    kept: keptRecords.length,
    rejected: rejected.length,
    accepted: countBy(keptRecords, 'accepted_candidate'),
    downweighted: countBy(keptRecords, 'downweighted_candidate'),
    rejectedPureSeed: countBy(rejected, 'rejected_pure_seed'),
    rejectedUnattributed: countBy(rejected, 'rejected_unattributed'),
    rejectedUnknownAxis: countBy(rejected, 'rejected_unknown_axis'),
  };

  return deepFreeze({
    schemaVersion: SEED_BIAS_FILTER_SCHEMA_VERSION,
    kept: Object.freeze(keptRecords),
    rejected: Object.freeze(rejected),
    summary,
  });
}

/** 人类可读的过滤摘要（日志 / 审片面板用）。 */
export function formatSeedBiasReport(result) {
  if (!isObj(result) || !isObj(result.summary)) return '无过滤结果';
  const s = result.summary;
  return (
    `候选 ${s.total} 条：保留 ${s.kept}（原样 ${s.accepted} / 降权 ${s.downweighted}），` +
    `剔除 ${s.rejected}（纯 seed 伪经验 ${s.rejectedPureSeed} / 无归因 ${s.rejectedUnattributed} / 未知轴 ${s.rejectedUnknownAxis}）；` +
    '保留项状态恒为 candidate，未自动晋升'
  );
}
