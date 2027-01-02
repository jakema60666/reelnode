/**
 * ReelNode - bridgeShotEscalation.js
 * 失败升级判定：改节拍 / 插桥镜（纯函数、ESM、零依赖、不可变深冻结）。
 *
 * 职责：
 * 1. 升级判定：同一镜头失败次数 >= 2，或诊断类别为 script_beat（节拍本身
 *    有问题）/ motion_lock（动作锁死、单镜内转不过去）时，不再原地重试
 *    修提示词，升级为结构性处理——改节拍（revise_beat）或插桥镜
 *    （insert_bridge_shot）。
 *    - script_beat -> 改节拍：节拍写错或一拍塞太多，插桥镜救不了。
 *    - motion_lock -> 插桥镜：用一镜桥接拆开锁死的动作衔接。
 *    - 仅失败 >= 2、无结构性诊断 -> 默认插桥镜（降低单镜负载，
 *      不动剧本，侵入性小于改节拍）；历史里出现过 script_beat /
 *      motion_lock 时按上面的类别优先。
 *    - 失败 < 2 且无结构性诊断 -> retry_fix，原地修后重试，不升级。
 * 2. 锚点子 ID 无损分配：新增桥镜 / 拆分节拍一律挂在原锚点 ID 之下
 *    分配子 ID（<anchor>-b<n> 桥镜、<anchor>-p<n> 节拍拆分），
 *    现有 ID 永不重排、永不改名；序号取已有最大序号 + 1 单调递增，
 *    已退役的空号不复用，避免新镜与历史记录同名串账。
 * 3. requiresUserApproval：凡升级（改节拍 / 插桥镜）恒为 true，
 *    计划停在 pending_approval；批准只认 role='user'，
 *    agent / system / auto 自批一律拦截。retry_fix 不需批准。
 */

export const BRIDGE_ESCALATION_SCHEMA_VERSION = '1.0.0';

export const FAILURE_ESCALATION_THRESHOLD = 2;

export const DIAGNOSIS_CATEGORIES = Object.freeze([
  'script_beat',
  'motion_lock',
  'prompt',
  'negative',
  'reference',
  'character_dna',
  'route',
  'seed',
  'other',
]);

const CATEGORY_ALIASES = Object.freeze({
  script_beat: 'script_beat',
  'script-beat': 'script_beat',
  beat: 'script_beat',
  '节拍': 'script_beat',
  motion_lock: 'motion_lock',
  'motion-lock': 'motion_lock',
  motionlock: 'motion_lock',
  '动作锁': 'motion_lock',
  '动作锁死': 'motion_lock',
  prompt: 'prompt',
  negative: 'negative',
  negative_prompt: 'negative',
  reference: 'reference',
  ref: 'reference',
  character_dna: 'character_dna',
  characterdna: 'character_dna',
  dna: 'character_dna',
  route: 'route',
  model_route: 'route',
  seed: 'seed',
  other: 'other',
});

/** 触发结构性升级的诊断类别（与失败次数无关，出现即升级）。 */
export const STRUCTURAL_CATEGORIES = Object.freeze(['script_beat', 'motion_lock']);

export const ESCALATION_ACTIONS = Object.freeze([
  'retry_fix',
  'revise_beat',
  'insert_bridge_shot',
]);

export const ESCALATION_ACTION_LABELS = Object.freeze({
  retry_fix: '原地修复后重试',
  revise_beat: '改节拍（重写或拆分节拍）',
  insert_bridge_shot: '插桥镜（锚点下新增桥接镜）',
});

export const ESCALATION_REASON_CODES = Object.freeze({
  FAILURE_THRESHOLD_REACHED: 'FAILURE_THRESHOLD_REACHED',
  SCRIPT_BEAT_DIAGNOSIS: 'SCRIPT_BEAT_DIAGNOSIS',
  MOTION_LOCK_DIAGNOSIS: 'MOTION_LOCK_DIAGNOSIS',
  BELOW_THRESHOLD: 'BELOW_THRESHOLD',
});

export const ESCALATION_PLAN_STATUSES = Object.freeze([
  'no_approval_needed',
  'pending_approval',
  'approved',
  'rejected',
]);

export const BRIDGE_ESCALATION_ERROR_CODES = Object.freeze({
  ANCHOR_ID_INVALID: 'ANCHOR_ID_INVALID',
  CHILD_COUNT_INVALID: 'CHILD_COUNT_INVALID',
  CHILD_KIND_INVALID: 'CHILD_KIND_INVALID',
  PLAN_NOT_APPROVABLE: 'PLAN_NOT_APPROVABLE',
  APPROVER_NOT_USER: 'APPROVER_NOT_USER',
});

export class BridgeEscalationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'BridgeEscalationError';
    this.code = code;
  }
}

const CHILD_KIND_SUFFIX = Object.freeze({
  bridge: 'b',
  beat_part: 'p',
});

export const ANCHOR_CHILD_KINDS = Object.freeze(Object.keys(CHILD_KIND_SUFFIX));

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

/** 归一化诊断类别；未知类别归入 'other'，空值返回 null。 */
export function normalizeDiagnosisCategory(raw) {
  if (raw === null || raw === undefined) return null;
  const key = String(raw).trim().toLowerCase();
  if (!key) return null;
  return CATEGORY_ALIASES[key] ?? 'other';
}

function failureEntries(input) {
  const list = Array.isArray(input?.failures)
    ? input.failures
    : Array.isArray(input?.history)
      ? input.history
      : [];
  return list.filter((f) => f !== null && f !== undefined);
}

function entryCategory(entry) {
  if (typeof entry === 'string') return normalizeDiagnosisCategory(entry);
  if (isObj(entry)) {
    return normalizeDiagnosisCategory(entry.category ?? entry.diagnosisCategory ?? entry.diagnosis);
  }
  return null;
}

/**
 * 失败次数：显式 failureCount 与失败历史条数取较大者，
 * 避免任一来源漏记导致升级被推迟。
 */
export function countFailures(input = {}) {
  const explicit = Number(input?.failureCount ?? input?.failuresCount ?? input?.attemptsFailed);
  const fromHistory = failureEntries(input).length;
  const explicitCount = Number.isFinite(explicit) && explicit > 0 ? Math.floor(explicit) : 0;
  return Math.max(explicitCount, fromHistory);
}

/** 汇总本次诊断 + 历史中出现过的全部类别（去重、保序）。 */
export function collectDiagnosisCategories(input = {}) {
  const seen = [];
  const push = (cat) => {
    if (cat && !seen.includes(cat)) seen.push(cat);
  };
  push(normalizeDiagnosisCategory(input?.category ?? input?.diagnosisCategory ?? input?.diagnosis));
  for (const entry of failureEntries(input)) push(entryCategory(entry));
  return Object.freeze(seen);
}

/**
 * 升级判定（不分配 ID、不落计划）。
 * input: { failureCount?, failures?/history?, category?/diagnosisCategory? }
 */
export function decideBridgeEscalation(input = {}) {
  const failureCount = countFailures(input);
  const categories = collectDiagnosisCategories(input);
  const hasScriptBeat = categories.includes('script_beat');
  const hasMotionLock = categories.includes('motion_lock');
  const thresholdReached = failureCount >= FAILURE_ESCALATION_THRESHOLD;

  const reasonCodes = [];
  if (hasScriptBeat) reasonCodes.push(ESCALATION_REASON_CODES.SCRIPT_BEAT_DIAGNOSIS);
  if (hasMotionLock) reasonCodes.push(ESCALATION_REASON_CODES.MOTION_LOCK_DIAGNOSIS);
  if (thresholdReached) reasonCodes.push(ESCALATION_REASON_CODES.FAILURE_THRESHOLD_REACHED);

  const escalate = hasScriptBeat || hasMotionLock || thresholdReached;
  let action = 'retry_fix';
  if (escalate) {
    // 节拍问题优先于动作锁：节拍不改，桥镜接得再顺也是错拍。
    action = hasScriptBeat ? 'revise_beat' : 'insert_bridge_shot';
  } else {
    reasonCodes.push(ESCALATION_REASON_CODES.BELOW_THRESHOLD);
  }

  return deepFreeze({
    schemaVersion: BRIDGE_ESCALATION_SCHEMA_VERSION,
    escalate,
    action,
    actionLabel: ESCALATION_ACTION_LABELS[action],
    failureCount,
    threshold: FAILURE_ESCALATION_THRESHOLD,
    categories,
    reasonCodes,
    // 结构性升级恒须用户批准；原地重试不需要。
    requiresUserApproval: escalate,
  });
}

function assertAnchorId(anchorId) {
  const id = typeof anchorId === 'string' ? anchorId.trim() : '';
  if (!id) {
    throw new BridgeEscalationError(
      BRIDGE_ESCALATION_ERROR_CODES.ANCHOR_ID_INVALID,
      'anchorId 必须是非空字符串',
    );
  }
  return id;
}

function childIdPattern(anchorId, suffix) {
  const escaped = anchorId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escaped}-${suffix}(\\d+)$`);
}

/**
 * 锚点子 ID 无损分配。
 * - 现有 ID 原样保留，绝不重排改名；新 ID 只挂在锚点之下追加。
 * - 序号 = 同锚点同类已有最大序号 + 1 起单调递增，空号不复用
 *   （退役子镜的 ID 可能仍被历史记录引用，复用会串账）。
 * - 与 existingIds 全集再做一次碰撞校验，冲突则继续递增跳过。
 * - sortKey 为锚点下的分数序位（锚点自身记为 0），插入顺序稳定可排。
 */
export function allocateAnchorChildIds(input = {}) {
  const anchorId = assertAnchorId(input.anchorId ?? input.shotId ?? input.id);
  const kind = input.kind ?? 'bridge';
  const suffix = CHILD_KIND_SUFFIX[kind];
  if (!suffix) {
    throw new BridgeEscalationError(
      BRIDGE_ESCALATION_ERROR_CODES.CHILD_KIND_INVALID,
      `kind 必须是 ${ANCHOR_CHILD_KINDS.join(' / ')} 之一，收到：${String(kind)}`,
    );
  }
  const count = input.count === undefined ? 1 : Number(input.count);
  if (!Number.isInteger(count) || count < 1 || count > 64) {
    throw new BridgeEscalationError(
      BRIDGE_ESCALATION_ERROR_CODES.CHILD_COUNT_INVALID,
      `count 必须是 1..64 的整数，收到：${String(input.count)}`,
    );
  }
  const existingIds = Array.isArray(input.existingIds) ? input.existingIds.map(String) : [];
  const existingSet = new Set(existingIds);
  const pattern = childIdPattern(anchorId, suffix);

  let maxSeq = 0;
  for (const id of existingSet) {
    const m = pattern.exec(id);
    if (m) maxSeq = Math.max(maxSeq, Number(m[1]));
  }

  const children = [];
  let seq = maxSeq;
  while (children.length < count) {
    seq += 1;
    const id = `${anchorId}-${suffix}${seq}`;
    if (existingSet.has(id)) continue;
    existingSet.add(id);
    children.push({
      id,
      anchorId,
      kind,
      seq,
      // 锚点自身序位 0，子镜按 seq 分数序位排在其后、下一锚点之前。
      sortKey: `${anchorId}#${String(seq).padStart(4, '0')}`,
    });
  }

  return deepFreeze({
    schemaVersion: BRIDGE_ESCALATION_SCHEMA_VERSION,
    anchorId,
    kind,
    // 无损证明：原有 ID 集合原样回传，未做任何改名或重排。
    preservedExistingIds: Object.freeze([...existingIds]),
    children: Object.freeze(children),
    childIds: Object.freeze(children.map((c) => c.id)),
  });
}

/** 桥镜子 ID 快捷分配（kind='bridge'）。 */
export function allocateBridgeShotIds(input = {}) {
  return allocateAnchorChildIds({ ...input, kind: 'bridge' });
}

/**
 * 生成升级计划：判定 + 子 ID 分配 + 批准门状态。
 * - insert_bridge_shot：默认插 1 镜桥镜（input.bridgeCount 可调）。
 * - revise_beat：默认拆为 2 个节拍子段（input.beatPartCount 可调）。
 * - retry_fix：不分配子 ID，status='no_approval_needed'。
 * 升级计划恒 requiresUserApproval=true、status='pending_approval'，
 * 本函数不执行任何变更，批准前计划不可落地。
 */
export function buildEscalationPlan(input = {}) {
  const anchorId = assertAnchorId(input.anchorId ?? input.shotId ?? input.id);
  const decision = decideBridgeEscalation(input);
  const existingIds = Array.isArray(input.existingIds) ? input.existingIds : [];

  let allocation = null;
  if (decision.action === 'insert_bridge_shot') {
    allocation = allocateAnchorChildIds({
      anchorId,
      kind: 'bridge',
      count: input.bridgeCount ?? 1,
      existingIds,
    });
  } else if (decision.action === 'revise_beat') {
    allocation = allocateAnchorChildIds({
      anchorId,
      kind: 'beat_part',
      count: input.beatPartCount ?? 2,
      existingIds,
    });
  }

  return deepFreeze({
    schemaVersion: BRIDGE_ESCALATION_SCHEMA_VERSION,
    anchorId,
    escalate: decision.escalate,
    action: decision.action,
    actionLabel: decision.actionLabel,
    failureCount: decision.failureCount,
    categories: decision.categories,
    reasonCodes: decision.reasonCodes,
    requiresUserApproval: decision.requiresUserApproval,
    status: decision.requiresUserApproval ? 'pending_approval' : 'no_approval_needed',
    childIds: allocation ? allocation.childIds : Object.freeze([]),
    children: allocation ? allocation.children : Object.freeze([]),
    preservedExistingIds: Object.freeze(existingIds.map(String)),
  });
}

function assertUserApprover(actor) {
  if (!isObj(actor) || actor.role !== 'user') {
    throw new BridgeEscalationError(
      BRIDGE_ESCALATION_ERROR_CODES.APPROVER_NOT_USER,
      '升级计划只能由用户批准（actor.role 必须为 user），agent/system/auto 自批被拦截',
    );
  }
}

function transitionPlan(plan, actor, nextStatus) {
  assertUserApprover(actor);
  if (!isObj(plan) || plan.status !== 'pending_approval' || plan.requiresUserApproval !== true) {
    throw new BridgeEscalationError(
      BRIDGE_ESCALATION_ERROR_CODES.PLAN_NOT_APPROVABLE,
      `只有 pending_approval 的升级计划可处理，当前 status：${String(plan?.status)}`,
    );
  }
  const next = clonePlain(plan);
  next.status = nextStatus;
  next.decidedBy = { role: 'user', id: actor.id ?? null };
  return deepFreeze(next);
}

/** 用户批准升级计划（不可变，返回新计划）。 */
export function approveEscalationPlan(plan, actor) {
  return transitionPlan(plan, actor, 'approved');
}

/** 用户驳回升级计划（不可变，返回新计划）。 */
export function rejectEscalationPlan(plan, actor) {
  return transitionPlan(plan, actor, 'rejected');
}

/** 人类可读的判定摘要（日志 / 审片面板用）。 */
export function formatEscalationReport(plan) {
  if (!isObj(plan)) return '无升级计划';
  const head = `${plan.anchorId}：${plan.actionLabel ?? plan.action}（失败 ${plan.failureCount} 次）`;
  const reasons = Array.isArray(plan.reasonCodes) && plan.reasonCodes.length
    ? `原因 ${plan.reasonCodes.join(', ')}`
    : '无升级原因';
  const children = Array.isArray(plan.childIds) && plan.childIds.length
    ? `子 ID ${plan.childIds.join(', ')}`
    : '不新增子 ID';
  const approval = plan.requiresUserApproval
    ? `须用户批准（${plan.status}）`
    : '无需批准';
  return `${head}；${reasons}；${children}；${approval}`;
}
