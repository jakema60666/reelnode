/**
 * ReelNode - reviewRework.js
 * 审片结论与返工单（纯函数、ESM、零依赖、不可变深冻结）。
 *
 * 职责：
 * 1. 四值结论：保（keep）/ 修（fix）/ 废（scrap）/ 过（pass），只认这四值。
 * 2. 只有「修」能开返工单；返工单必须带保留区间（keepRanges，不许动的部分）
 *    与验收标准（acceptanceCriteria），缺一不开单。
 * 3. 返工单转任务：任务原样携带保留区间与验收标准，执行者照单施工。
 * 4. 批准只用户：actor.role 必须为 'user'，agent / 审查者 / 系统一律拦截；
 *    防自审——审查者不能批准自己开的返工，提交者不能批准自己的提交。
 */

import { decideBridgeEscalation } from './bridgeShotEscalation.js';
import { filterSeedBias } from './seedBiasFilter.js';
export const REVIEW_REWORK_SCHEMA_VERSION = '1.0.0';
export function summarizeReworkLessons(cases = []) { return filterSeedBias(cases); }

export const REVIEW_VERDICTS = Object.freeze(['keep', 'fix', 'scrap', 'pass']);

export const REVIEW_VERDICT_LABELS = Object.freeze({
  keep: '保',
  fix: '修',
  scrap: '废',
  pass: '过',
});

const VERDICT_ALIASES = Object.freeze({
  keep: 'keep',
  '保': 'keep',
  '保留': 'keep',
  fix: 'fix',
  rework: 'fix',
  '修': 'fix',
  '返工': 'fix',
  scrap: 'scrap',
  reject: 'scrap',
  '废': 'scrap',
  '废弃': 'scrap',
  pass: 'pass',
  approve: 'pass',
  '过': 'pass',
  '通过': 'pass',
});

export const REWORK_ORDER_STATUSES = Object.freeze(['open', 'approved', 'task_created', 'closed']);
export const REWORK_TASK_STATUSES = Object.freeze(['todo', 'in_progress', 'submitted', 'approved', 'rejected']);

export const REVIEW_REWORK_DIAGNOSTIC_CODES = Object.freeze({
  VERDICT_INVALID: 'VERDICT_INVALID',
  TARGET_MISSING: 'TARGET_MISSING',
  REVIEWER_MISSING: 'REVIEWER_MISSING',
  REWORK_NOT_ALLOWED: 'REWORK_NOT_ALLOWED',
  KEEP_RANGES_MISSING: 'KEEP_RANGES_MISSING',
  KEEP_RANGE_INVALID: 'KEEP_RANGE_INVALID',
  KEEP_RANGES_OVERLAP: 'KEEP_RANGES_OVERLAP',
  ACCEPTANCE_CRITERIA_MISSING: 'ACCEPTANCE_CRITERIA_MISSING',
  ORDER_NOT_APPROVABLE: 'ORDER_NOT_APPROVABLE',
  TASK_NOT_SUBMITTED: 'TASK_NOT_SUBMITTED',
  APPROVER_NOT_USER: 'APPROVER_NOT_USER',
  SELF_APPROVAL_FORBIDDEN: 'SELF_APPROVAL_FORBIDDEN',
});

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
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function diagnostic(code, message, details = {}) {
  return { code, severity: 'error', message, ...details };
}

export function normalizeVerdict(verdict) {
  const raw = cleanString(verdict);
  return VERDICT_ALIASES[raw.toLowerCase()] ?? VERDICT_ALIASES[raw] ?? null;
}

/**
 * 规范化保留区间：接受 { startSec/endSec }、{ start/end }、{ from/to } 或 [start, end]。
 * 区间按起点排序；起点 >= 终点、负数、非有限数均报错；区间重叠报错（保留范围含糊）。
 */
export function normalizeKeepRanges(ranges) {
  const diagnostics = [];
  if (!Array.isArray(ranges) || ranges.length === 0) {
    return deepFreeze({
      ok: false,
      keepRanges: [],
      diagnostics: [diagnostic(REVIEW_REWORK_DIAGNOSTIC_CODES.KEEP_RANGES_MISSING, '返工单缺少保留区间（keepRanges）：必须写明哪段不许动')],
    });
  }
  const keepRanges = [];
  ranges.forEach((range, index) => {
    let start;
    let end;
    let note = '';
    if (Array.isArray(range)) {
      [start, end] = range;
    } else if (isPlainObject(range)) {
      start = range.startSec ?? range.start ?? range.fromSec ?? range.from;
      end = range.endSec ?? range.end ?? range.toSec ?? range.to;
      note = cleanString(range.note ?? range.reason ?? '');
    }
    start = Number(start);
    end = Number(end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
      diagnostics.push(diagnostic(
        REVIEW_REWORK_DIAGNOSTIC_CODES.KEEP_RANGE_INVALID,
        `保留区间第 ${index + 1} 段无效：start=${String(start)} end=${String(end)}（须 0 <= start < end）`,
        { index },
      ));
      return;
    }
    keepRanges.push({ startSec: start, endSec: end, ...(note ? { note } : {}) });
  });
  keepRanges.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  for (let i = 1; i < keepRanges.length; i += 1) {
    if (keepRanges[i].startSec < keepRanges[i - 1].endSec) {
      diagnostics.push(diagnostic(
        REVIEW_REWORK_DIAGNOSTIC_CODES.KEEP_RANGES_OVERLAP,
        `保留区间重叠：[${keepRanges[i - 1].startSec}, ${keepRanges[i - 1].endSec}] 与 [${keepRanges[i].startSec}, ${keepRanges[i].endSec}]`,
        { index: i },
      ));
    }
  }
  return deepFreeze({ ok: diagnostics.length === 0, keepRanges, diagnostics });
}

function normalizeCriteria(criteria) {
  const list = Array.isArray(criteria) ? criteria : cleanString(criteria) ? [criteria] : [];
  return list.map(cleanString).filter(Boolean);
}

/**
 * 建立审片结论。verdict 只认 保/修/废/过（或 keep/fix/scrap/pass）。
 */
export function createReview(input = {}) {
  if (!isPlainObject(input)) throw new TypeError('createReview input must be an object');
  const diagnostics = [];
  const verdict = normalizeVerdict(input.verdict ?? input.conclusion ?? '');
  const targetId = cleanString(input.targetId ?? input.shotId ?? input.nodeId ?? '');
  const reviewerId = cleanString(input.reviewerId ?? input.reviewer?.id ?? '');

  if (!verdict) {
    diagnostics.push(diagnostic(
      REVIEW_REWORK_DIAGNOSTIC_CODES.VERDICT_INVALID,
      `审片结论无效：「${cleanString(input.verdict ?? '')}」，仅允许 保/修/废/过`,
      { targetId: targetId || null },
    ));
  }
  if (!targetId) diagnostics.push(diagnostic(REVIEW_REWORK_DIAGNOSTIC_CODES.TARGET_MISSING, '审片结论缺少 targetId（镜头/节点）'));
  if (!reviewerId) diagnostics.push(diagnostic(REVIEW_REWORK_DIAGNOSTIC_CODES.REVIEWER_MISSING, '审片结论缺少 reviewerId（防自审需要知道审查者是谁）', { targetId: targetId || null }));

  const review = {
    schemaVersion: REVIEW_REWORK_SCHEMA_VERSION,
    id: cleanString(input.id ?? '') || (targetId ? `review_${targetId}` : ''),
    targetId,
    verdict,
    verdictLabel: verdict ? REVIEW_VERDICT_LABELS[verdict] : null,
    reviewerId,
    reviewerRole: cleanString(input.reviewerRole ?? input.reviewer?.role ?? '') || null,
    notes: cleanString(input.notes ?? input.note ?? ''),
    issues: Array.isArray(input.issues) ? deepClone(input.issues) : [],
    keepRanges: Array.isArray(input.keepRanges) ? deepClone(input.keepRanges) : [],
    acceptanceCriteria: normalizeCriteria(input.acceptanceCriteria),
    createdAt: input.createdAt ?? null,
  };
  return deepFreeze({ ok: diagnostics.length === 0, review, diagnostics });
}

export function summarizeReviews(reviews = []) {
  const counts = { keep: 0, fix: 0, scrap: 0, pass: 0, invalid: 0, total: 0 };
  for (const item of Array.isArray(reviews) ? reviews : []) {
    const verdict = normalizeVerdict(item?.verdict ?? '');
    counts.total += 1;
    if (verdict) counts[verdict] += 1;
    else counts.invalid += 1;
  }
  return deepFreeze(counts);
}

/**
 * 由「修」结论开返工单。保/废/过开单直接拦截；
 * 保留区间与验收标准可来自 review，也可在 options 覆盖补齐，缺一不开单。
 */
export function createReworkOrder(reviewInput, options = {}) {
  const created = isPlainObject(reviewInput) && reviewInput.schemaVersion === REVIEW_REWORK_SCHEMA_VERSION && 'verdict' in reviewInput
    ? { ok: true, review: deepClone(reviewInput), diagnostics: [] }
    : createReview(isPlainObject(reviewInput) ? reviewInput : {});
  if (!created.ok) return deepFreeze({ ok: false, order: null, diagnostics: [...created.diagnostics] });
  const review = created.review;

  if (review.verdict !== 'fix') {
    return deepFreeze({
      ok: false,
      order: null,
      diagnostics: [diagnostic(
        REVIEW_REWORK_DIAGNOSTIC_CODES.REWORK_NOT_ALLOWED,
        `结论为「${review.verdictLabel}」不开返工单：只有「修」需要返工（保=原样保留，废=弃用重做，过=验收通过）`,
        { reviewId: review.id, targetId: review.targetId, verdict: review.verdict },
      )],
    });
  }

  const ranges = normalizeKeepRanges(options.keepRanges ?? review.keepRanges);
  const acceptanceCriteria = normalizeCriteria(options.acceptanceCriteria ?? review.acceptanceCriteria);
  const diagnostics = [...ranges.diagnostics];
  if (acceptanceCriteria.length === 0) {
    diagnostics.push(diagnostic(
      REVIEW_REWORK_DIAGNOSTIC_CODES.ACCEPTANCE_CRITERIA_MISSING,
      '返工单缺少验收标准（acceptanceCriteria）：修到什么程度算过，必须先写明',
      { reviewId: review.id, targetId: review.targetId },
    ));
  }
  if (diagnostics.length > 0) return deepFreeze({ ok: false, order: null, diagnostics });

  const order = {
    schemaVersion: REVIEW_REWORK_SCHEMA_VERSION,
    id: cleanString(options.id ?? '') || `rework_${review.id}`,
    reviewId: review.id,
    targetId: review.targetId,
    verdict: 'fix',
    verdictLabel: '修',
    reviewerId: review.reviewerId,
    createdBy: review.reviewerId,
    notes: cleanString(options.notes ?? review.notes ?? ''),
    issues: deepClone(review.issues ?? []),
    keepRanges: deepClone(ranges.keepRanges),
    acceptanceCriteria,
    status: 'open',
    approvedBy: null,
    createdAt: options.createdAt ?? review.createdAt ?? null,
  };
  return deepFreeze({ ok: true, order, diagnostics: [] });
}

function checkApprover(actor, { reviewerId, submittedBy = null, subjectLabel }) {
  const actorId = cleanString(actor?.id ?? actor?.actorId ?? '');
  const role = cleanString(actor?.role ?? '');
  if (role !== 'user' || !actorId) {
    return diagnostic(
      REVIEW_REWORK_DIAGNOSTIC_CODES.APPROVER_NOT_USER,
      `${subjectLabel}批准只用户：actor 须为 role='user' 的真人用户，当前 role=「${role || '(空)'}」`,
      { actorId: actorId || null, actorRole: role || null },
    );
  }
  if (actorId === cleanString(reviewerId) || (submittedBy && actorId === cleanString(submittedBy))) {
    return diagnostic(
      REVIEW_REWORK_DIAGNOSTIC_CODES.SELF_APPROVAL_FORBIDDEN,
      `防自审拦截：${actorId} 是本单审查者/提交者，不能批准自己的返工`,
      { actorId, reviewerId: cleanString(reviewerId) || null, submittedBy: submittedBy || null },
    );
  }
  return null;
}

/**
 * 用户批准返工单（开工前批准）。审查者本人即使是用户身份也不能批自己的单。
 */
export function approveReworkOrder(orderInput, actor, options = {}) {
  const order = deepClone(isPlainObject(orderInput) ? orderInput : {});
  if (order.status !== 'open') {
    return deepFreeze({
      ok: false,
      order,
      diagnostics: [diagnostic(REVIEW_REWORK_DIAGNOSTIC_CODES.ORDER_NOT_APPROVABLE, `返工单状态为「${order.status ?? '(空)'}」，只有 open 可批准`, { orderId: order.id ?? null })],
    });
  }
  const blocked = checkApprover(actor, { reviewerId: order.reviewerId ?? order.createdBy, subjectLabel: '返工单' });
  if (blocked) return deepFreeze({ ok: false, order, diagnostics: [blocked] });
  order.status = 'approved';
  order.approvedBy = cleanString(actor.id ?? actor.actorId);
  order.approvedAt = options.approvedAt ?? null;
  return deepFreeze({ ok: true, order, diagnostics: [] });
}

/**
 * 返工单转任务：保留区间与验收标准原样带入任务，执行者不得自行增删。
 */
export function reworkOrderToTask(orderInput, options = {}) {
  const order = isPlainObject(orderInput) ? deepClone(orderInput) : {};
  const ranges = normalizeKeepRanges(order.keepRanges);
  const acceptanceCriteria = normalizeCriteria(order.acceptanceCriteria);
  const diagnostics = [...ranges.diagnostics];
  if (acceptanceCriteria.length === 0) {
    diagnostics.push(diagnostic(REVIEW_REWORK_DIAGNOSTIC_CODES.ACCEPTANCE_CRITERIA_MISSING, '返工单缺少验收标准，不能转任务', { orderId: order.id ?? null }));
  }
  if (diagnostics.length > 0) return deepFreeze({ ok: false, task: null, order: deepFreeze(order), diagnostics });

  const task = {
    schemaVersion: REVIEW_REWORK_SCHEMA_VERSION,
    id: cleanString(options.id ?? '') || `task_${order.id}`,
    type: 'rework',
    title: cleanString(options.title ?? '') || `返工 ${order.targetId}（结论：修）`,
    orderId: order.id,
    reviewId: order.reviewId ?? null,
    targetId: order.targetId,
    reviewerId: order.reviewerId ?? order.createdBy ?? null,
    assigneeId: cleanString(options.assigneeId ?? '') || null,
    notes: order.notes ?? '',
    issues: deepClone(order.issues ?? []),
    keepRanges: deepClone(ranges.keepRanges),
    acceptanceCriteria,
    status: 'todo',
    submittedBy: null,
    approvedBy: null,
    createdAt: options.createdAt ?? null,
  };
  const nextOrder = { ...order, status: 'task_created', taskId: task.id };
  return deepFreeze({ ok: true, task, order: nextOrder, diagnostics: [] });
}

export function submitReworkTask(taskInput, options = {}) {
  const task = deepClone(isPlainObject(taskInput) ? taskInput : {});
  const submittedBy = cleanString(options.submittedBy ?? options.actor?.id ?? '');
  if (!submittedBy) {
    return deepFreeze({
      ok: false,
      task,
      diagnostics: [diagnostic(REVIEW_REWORK_DIAGNOSTIC_CODES.REVIEWER_MISSING, '提交返工任务缺少 submittedBy（防自审需要知道提交者是谁）', { taskId: task.id ?? null })],
    });
  }
  task.status = 'submitted';
  task.submittedBy = submittedBy;
  task.submittedAt = options.submittedAt ?? null;
  if (options.resultRef !== undefined) task.resultRef = options.resultRef;
  return deepFreeze({ ok: true, task, diagnostics: [] });
}

/**
 * 用户批准返工成果：任务须已 submitted，批准者须为用户，
 * 且不得是审查者（防自审）或提交者（防自批）。
 */
export function approveReworkTask(taskInput, actor, options = {}) {
  const task = deepClone(isPlainObject(taskInput) ? taskInput : {});
  if (task.status !== 'submitted') {
    return deepFreeze({
      ok: false,
      task,
      diagnostics: [diagnostic(REVIEW_REWORK_DIAGNOSTIC_CODES.TASK_NOT_SUBMITTED, `返工任务状态为「${task.status ?? '(空)'}」，只有 submitted 可批准`, { taskId: task.id ?? null })],
    });
  }
  const blocked = checkApprover(actor, { reviewerId: task.reviewerId, submittedBy: task.submittedBy, subjectLabel: '返工成果' });
  if (blocked) return deepFreeze({ ok: false, task, diagnostics: [blocked] });
  task.status = 'approved';
  task.approvedBy = cleanString(actor.id ?? actor.actorId);
  task.approvedAt = options.approvedAt ?? null;
  return deepFreeze({ ok: true, task, diagnostics: [] });
}

export function rejectReworkTask(taskInput, actor, options = {}) {
  const task = deepClone(isPlainObject(taskInput) ? taskInput : {});
  if (task.status !== 'submitted') {
    return deepFreeze({
      ok: false,
      task,
      diagnostics: [diagnostic(REVIEW_REWORK_DIAGNOSTIC_CODES.TASK_NOT_SUBMITTED, `返工任务状态为「${task.status ?? '(空)'}」，只有 submitted 可打回`, { taskId: task.id ?? null })],
    });
  }
  const blocked = checkApprover(actor, { reviewerId: task.reviewerId, submittedBy: task.submittedBy, subjectLabel: '返工成果' });
  if (blocked) return deepFreeze({ ok: false, task, diagnostics: [blocked] });
  task.status = 'rejected';
  task.rejectedBy = cleanString(actor.id ?? actor.actorId);
  task.rejectReason = cleanString(options.reason ?? '');
  task.rejectedAt = options.rejectedAt ?? null;
  return deepFreeze({ ok: true, task, diagnostics: [] });
}

/**
 * 5 档返修分诊阶梯 + 同词 3 次止损规则（供质检/返工环节结构化调用）。
 */
export const REWORK_STOP_LOSS_SAME_PROMPT_LIMIT = 3;
export const REWORK_ABANDON_SHOT_FAILURE_LIMIT = 10;

export const REWORK_TRIAGE_TIERS = Object.freeze([
  Object.freeze({
    tier: 1,
    code: 'rewrite_prompt',
    label: '改词',
    action: '调整描述措辞、视角、单位或锁定句，仅局部修补失败段落，禁止整条重写',
  }),
  Object.freeze({
    tier: 2,
    code: 'update_reference',
    label: '改参考或资产',
    action: '回看并替换冲突参考图或资产板，排查旧板光污染与多视图误绑',
  }),
  Object.freeze({
    tier: 3,
    code: 'adjust_params',
    label: '改参数',
    action: '调整时长、条数、焦段/视角参数，或临时关闭问题通道（如生成音频）',
  }),
  Object.freeze({
    tier: 4,
    code: 'adjust_content',
    label: '改内容',
    action: '回到分镜降低单镜动作负荷，拆镜或将过程动作改为到达态',
  }),
  Object.freeze({
    tier: 5,
    code: 'workaround_prior',
    label: '只能绕',
    action: '命中模型先验边界，切换机位/构图/夜景或后期兜底方案，停止继续叠形容词',
  }),
]);

const ISSUE_LAYER_MAP = Object.freeze({
  identity_drift: { layer: 'identity', checkFirst: '检查是否仅绑定单张有效身份参考、外貌描述是否与参考图冲突、身份锁是否齐全', isModelPrior: false },
  face_drift: { layer: 'identity', checkFirst: '检查面部参考清晰度与跨景别身份锁', isModelPrior: false },
  optics_distortion: { layer: 'optics', checkFirst: '检查每镜是否锁死单一对角视角与距离，避免模糊超广角拍脸', isModelPrior: false },
  lens_drift: { layer: 'optics', checkFirst: '检查首尾镜头锁角度是否同值且无镜内变焦', isModelPrior: false },
  flat_lighting: { layer: 'lighting', checkFirst: '检查曝光优先、明暗比、高光范围与光向是否明确', isModelPrior: true },
  physics_float: { layer: 'motion_physics', checkFirst: '检查接触点、重量转移与单镜动作总量是否超时长', isModelPrior: false },
  space_axis_break: { layer: 'spatial_scale', checkFirst: '检查空间地图、轴线侧别、地标距离与道具数量', isModelPrior: false },
  stiff_performance: { layer: 'performance', checkFirst: '检查目标/阻力/微事件密度与视线动作物理化', isModelPrior: false },
  lip_sync_drift: { layer: 'dialogue_audio', checkFirst: '检查台词是否进 <d>、每镜最多一句、台词后是否收尾锁嘴', isModelPrior: false },
  context_leak: { layer: 'context', checkFirst: '检查正文是否残留跨镜指代或误挂本镜未出场参考', isModelPrior: false },
  negative_backfire: { layer: 'negative_prompt', checkFirst: '检查正文是否出现否定式指令，改写为正面可检查状态', isModelPrior: true },
  board_lighting_leak: { layer: 'asset_boundary', checkFirst: '检查参考资产板是否带边缘光/影棚光污染镜头光效', isModelPrior: false },
  crowd_collapse: { layer: 'model_prior', checkFirst: '大群像易被压缩，改为人群资产+前景配角局部构图', isModelPrior: true },
  compound_move_averaged: { layer: 'model_prior', checkFirst: '一镜保留一条主运镜轴，复合运镜拆镜', isModelPrior: true },
  singing_refused: { layer: 'model_prior', checkFirst: '先录轨再关生成音频锁嘴型，后期铺轨', isModelPrior: true },
  model_prior: { layer: 'model_prior', checkFirst: '命中模型先验限制，切换结构或拍法绕开', isModelPrior: true },
});

export function classifyReworkIssueLayer(issueType = '') {
  const key = cleanString(issueType).toLowerCase().replace(/[\s-]+/g, '_');
  if (ISSUE_LAYER_MAP[key]) return deepFreeze({ issueType: key, ...ISSUE_LAYER_MAP[key] });
  if (/face|identity|twin|脸|身份|换人|双胞胎/.test(key)) return deepFreeze({ issueType: key || 'identity_drift', ...ISSUE_LAYER_MAP.identity_drift });
  if (/optic|lens|fov|广角|畸变|焦段/.test(key)) return deepFreeze({ issueType: key || 'optics_distortion', ...ISSUE_LAYER_MAP.optics_distortion });
  if (/light|平光|补亮|光向/.test(key)) return deepFreeze({ issueType: key || 'flat_lighting', ...ISSUE_LAYER_MAP.flat_lighting });
  if (/physic|float|漂浮|穿模|重量/.test(key)) return deepFreeze({ issueType: key || 'physics_float', ...ISSUE_LAYER_MAP.physics_float });
  if (/space|axis|越轴|瞬移|空间/.test(key)) return deepFreeze({ issueType: key || 'space_axis_break', ...ISSUE_LAYER_MAP.space_axis_break });
  if (/perf|stiff|僵硬|死眼|表演/.test(key)) return deepFreeze({ issueType: key || 'stiff_performance', ...ISSUE_LAYER_MAP.stiff_performance });
  if (/lip|voice|audio|口型|嘴|音色|台词/.test(key)) return deepFreeze({ issueType: key || 'lip_sync_drift', ...ISSUE_LAYER_MAP.lip_sync_drift });
  if (/leak|context|串镜|多出|误入/.test(key)) return deepFreeze({ issueType: key || 'context_leak', ...ISSUE_LAYER_MAP.context_leak });
  if (/neg|反效果|越禁/.test(key)) return deepFreeze({ issueType: key || 'negative_backfire', ...ISSUE_LAYER_MAP.negative_backfire });
  if (/board|轮廓光|影棚光|板光/.test(key)) return deepFreeze({ issueType: key || 'board_lighting_leak', ...ISSUE_LAYER_MAP.board_lighting_leak });
  if (/prior|先验/.test(key)) return deepFreeze({ issueType: key || 'model_prior', ...ISSUE_LAYER_MAP.model_prior });
  return deepFreeze({ issueType: key || 'unknown', layer: 'general', checkFirst: '核对参考素材与当前提示词差异，先定位具体失败层', isModelPrior: false });
}

/**
 * 返修分诊结构化函数：根据问题类型、同词重试次数、失败模式与历史档位输出下一档动作与止损结论。
 */
export function triageReworkFailure(input = {}) {
  if (!isPlainObject(input)) throw new TypeError('triageReworkFailure input must be an object');
  const layerInfo = classifyReworkIssueLayer(input.issueType ?? input.symptom ?? '');
  const samePromptRetries = Math.max(0, Math.floor(Number(input.samePromptRetries ?? 0) || 0));
  const failureCount = Math.max(samePromptRetries, Math.floor(Number(input.failureCount ?? samePromptRetries) || 0));
  const previousTier = Math.max(0, Math.min(5, Math.floor(Number(input.previousTier ?? 0) || 0)));
  const failurePattern = cleanString(input.failurePattern || 'same').toLowerCase() === 'varied' ? 'varied' : 'same';
  const repeatedAcrossVersions = Boolean(input.repeatedAcrossVersions);
  const explicitPrior = Boolean(input.isModelPrior) || (layerInfo.isModelPrior && repeatedAcrossVersions);

  const reasons = [];
  const mustStopSamePrompt = samePromptRetries >= REWORK_STOP_LOSS_SAME_PROMPT_LIMIT;
  let stopLoss = mustStopSamePrompt;
  const abandonShot = failureCount >= REWORK_ABANDON_SHOT_FAILURE_LIMIT;

  let tier = 1;
  if (abandonShot) {
    tier = 5;
    stopLoss = true;
    reasons.push(`累计失败 ${failureCount} 次已达止损上限（${REWORK_ABANDON_SHOT_FAILURE_LIMIT}），建议换镜/重构镜头而非继续修词`);
  } else if (explicitPrior) {
    tier = 5;
    stopLoss = true;
    reasons.push('跨版本重复命中模型先验限制，直接升至第 5 档采用绕行方案');
  } else if (failurePattern === 'varied' && failureCount >= 3) {
    tier = Math.max(previousTier, 4);
    stopLoss = true;
    reasons.push('失败形态每次不同（不同形），说明单镜复杂度超载，应升至第 4 档拆镜/减动作');
  } else if (mustStopSamePrompt) {
    const baseNext = previousTier >= 1 ? previousTier + 1 : 1;
    tier = Math.min(5, Math.max(1, baseNext === 1 && failureCount >= REWORK_STOP_LOSS_SAME_PROMPT_LIMIT && previousTier === 0 ? 1 : baseNext));
    if (previousTier === 0 && input.promptAlreadyEdited === true) tier = 2;
    reasons.push(`同一提示词已连续重试 ${samePromptRetries} 次（达到 ${REWORK_STOP_LOSS_SAME_PROMPT_LIMIT} 次止损线），禁止继续原词重抽`);
  } else if (previousTier >= 1) {
    tier = Math.min(5, previousTier + (failureCount >= 2 ? 1 : 0));
    if (tier > previousTier) reasons.push(`第 ${previousTier} 档未解决同形问题，一次只升一档至第 ${tier} 档`);
  } else if (failureCount >= 2) {
    tier = 2;
    reasons.push('同一处已失败 2 次，可从第 1 档改词升级到第 2 档核查参考与资产');
  } else {
    tier = 1;
    reasons.push('首次失败优先执行最低成本第 1 档：局部改词');
  }

  const tierDef = REWORK_TRIAGE_TIERS[Math.max(0, Math.min(4, tier - 1))];
  return deepFreeze({
    ok: true,
    issueType: layerInfo.issueType,
    layer: layerInfo.layer,
    checkFirst: layerInfo.checkFirst,
    tier: tierDef.tier,
    tierCode: tierDef.code,
    tierLabel: tierDef.label,
    action: tierDef.action,
    samePromptRetries,
    samePromptLimit: REWORK_STOP_LOSS_SAME_PROMPT_LIMIT,
    failureCount,
    failurePattern,
    escalateFromTier: previousTier || null,
    stopLoss,
    mustStopSamePrompt,
    abandonShot,
    allowSamePromptRetry: !mustStopSamePrompt && !abandonShot && !explicitPrior,
    recommendedNextAction: abandonShot
      ? '停止投入并更换镜头设计'
      : (mustStopSamePrompt ? `停止原词重试，执行第 ${tierDef.tier} 档：${tierDef.label}` : `执行第 ${tierDef.tier} 档：${tierDef.label}`),
    reasons,
    bridgeEscalation: decideBridgeEscalation({
      failureCount, diagnosis: input.diagnosis || input.triageCategory || input.category,
      history: input.history,
    }),
    seedBiasWarnings: Array.isArray(input.history)
      ? filterSeedBias(input.history).rejected
        .filter((r) => /PURE_SEED/.test(r.reasonCode || r.code || ''))
        .map(() => 'SEED_ONLY_INTERVENTION_WARNING')
      : [],
  });
}
