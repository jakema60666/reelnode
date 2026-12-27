/**
 * ReelNode - independentReview.js
 * 独立审查问题单（纯函数、ESM、零依赖、不可变深冻结）。
 *
 * 职责：
 * 1. 问题单：审查结论必须落成逐条问题，每条问题带证据三件套——
 *    镜号（shotNo）、字段（field）、原文（quote），缺一不可，
 *    没有证据的「感觉不对」进不了问题单。
 * 2. 四档结论：pass / pass_with_notes / rework / reject。
 *    结论有下限：由问题严重度推导（blocker→reject，major→rework，
 *    minor/info→pass_with_notes，无问题→pass），审查者只能报得更严，
 *    不能把带 blocker 的稿子报成 pass。
 * 3. 独立性：审查者不能审自己的稿（reviewer 与 author 同人即拦截，
 *    id 比对忽略大小写与首尾空白，防换马甲）。
 * 4. 批准只用户：审查者只出问题单与结论，无权批准；批准动作只接受
 *    role=user 的用户，且批准人不得是审查者本人（冒充 user 角色自批同样拦截）。
 *    rework / reject 的审查单不可批准，必须返工后重新审查。
 *
 * 审查单是不可变值：addIssue / approveReview 都返回新单，原单不变。
 */

export const INDEPENDENT_REVIEW_SCHEMA_VERSION = '1.0.0';

export const REVIEW_VERDICTS = Object.freeze([
  'pass',
  'pass_with_notes',
  'rework',
  'reject',
]);

export const REVIEW_VERDICT_LABELS = Object.freeze({
  pass: '通过',
  pass_with_notes: '通过（附备注）',
  rework: '返工',
  reject: '驳回',
});

/** 结论严格度序：数值越大越严，声明结论不得低于问题推导出的下限。 */
export const VERDICT_RANK = Object.freeze({
  pass: 0,
  pass_with_notes: 1,
  rework: 2,
  reject: 3,
});

export const ISSUE_SEVERITIES = Object.freeze(['info', 'minor', 'major', 'blocker']);

export const ISSUE_SEVERITY_LABELS = Object.freeze({
  info: '提示',
  minor: '小问题',
  major: '大问题',
  blocker: '阻断',
});

/** 严重度 → 结论下限。 */
const SEVERITY_VERDICT_FLOOR = Object.freeze({
  info: 'pass_with_notes',
  minor: 'pass_with_notes',
  major: 'rework',
  blocker: 'reject',
});

export const REVIEW_STATUSES = Object.freeze([
  'awaiting_user_approval',
  'changes_requested',
  'rejected',
  'approved',
  'user_rejected',
]);

export const INDEPENDENT_REVIEW_ERROR_CODES = Object.freeze({
  INVALID_REVIEW: 'INVALID_REVIEW',
  INVALID_ISSUE: 'INVALID_ISSUE',
  MISSING_EVIDENCE: 'MISSING_EVIDENCE',
  VERDICT_TOO_LENIENT: 'VERDICT_TOO_LENIENT',
  SELF_REVIEW_BLOCKED: 'SELF_REVIEW_BLOCKED',
  SELF_APPROVAL_BLOCKED: 'SELF_APPROVAL_BLOCKED',
  APPROVAL_USER_ONLY: 'APPROVAL_USER_ONLY',
  REVIEW_NOT_APPROVABLE: 'REVIEW_NOT_APPROVABLE',
  REVIEW_LOCKED: 'REVIEW_LOCKED',
});

const VERDICT_SET = new Set(REVIEW_VERDICTS);
const SEVERITY_SET = new Set(ISSUE_SEVERITIES);

export class IndependentReviewError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'IndependentReviewError';
    this.code = code;
    this.details = deepFreeze(deepClone(details));
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function cleanString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** 身份比对键：忽略大小写与首尾空白，防「Muse-1 」式换马甲自审/自批。 */
function identityKey(value) {
  return cleanString(value).toLowerCase();
}

function deepClone(value) {
  if (value === null || typeof value !== 'object') return value;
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

function makeError(code, path, message, details = {}) {
  return { code, path, message, ...details };
}

/* ---------------------------------------------------------------------------
 * 问题（issue）校验：证据三件套缺一不可
 * ------------------------------------------------------------------------- */

/**
 * 校验一条问题（不抛错）。证据接受平铺写法 { shotNo, field, quote }，
 * 也接受嵌套写法 { evidence: { shotNo, field, quote } }，统一规范化成嵌套。
 * 镜号接受数字或字符串（如 3 / 'S03'），字段与原文必须是非空字符串。
 */
export function validateIssue(issue, index = 0) {
  const errors = [];
  const path = `issues[${index}]`;
  if (!isPlainObject(issue)) {
    return deepFreeze({ ok: false, errors: [makeError('INVALID_ISSUE', path, '问题必须是对象')], issue: null });
  }
  const severity = cleanString(issue.severity);
  if (!SEVERITY_SET.has(severity)) {
    errors.push(makeError('INVALID_ISSUE', `${path}.severity`,
      `severity 必须是 ${ISSUE_SEVERITIES.join(' / ')} 之一，收到: ${JSON.stringify(issue.severity ?? null)}`));
  }
  const message = cleanString(issue.message ?? issue.title);
  if (!message) {
    errors.push(makeError('INVALID_ISSUE', `${path}.message`, '问题必须写明 message（问题是什么）'));
  }
  const evidence = isPlainObject(issue.evidence) ? issue.evidence : issue;
  const shotNoRaw = evidence.shotNo ?? evidence.shotId ?? evidence.shot;
  const shotNo = typeof shotNoRaw === 'number' && Number.isFinite(shotNoRaw)
    ? shotNoRaw
    : cleanString(shotNoRaw);
  if (shotNo === '' || shotNo === null || shotNo === undefined) {
    errors.push(makeError('MISSING_EVIDENCE', `${path}.evidence.shotNo`, '问题缺证据：镜号 shotNo 必填'));
  }
  const field = cleanString(evidence.field);
  if (!field) {
    errors.push(makeError('MISSING_EVIDENCE', `${path}.evidence.field`, '问题缺证据：字段 field 必填'));
  }
  const quote = typeof evidence.quote === 'string' ? evidence.quote.trim() : '';
  if (!quote) {
    errors.push(makeError('MISSING_EVIDENCE', `${path}.evidence.quote`, '问题缺证据：原文 quote 必填（引用被审内容原句）'));
  }
  if (issue.suggestion !== undefined && typeof issue.suggestion !== 'string') {
    errors.push(makeError('INVALID_ISSUE', `${path}.suggestion`, 'suggestion 必须是字符串'));
  }
  if (errors.length > 0) return deepFreeze({ ok: false, errors, issue: null });
  const normalized = {
    id: cleanString(issue.id) || `issue-${index + 1}`,
    severity,
    message,
    evidence: { shotNo, field, quote },
  };
  if (isNonEmptyString(issue.suggestion)) normalized.suggestion = cleanString(issue.suggestion);
  if (isNonEmptyString(issue.category)) normalized.category = cleanString(issue.category);
  return deepFreeze({ ok: true, errors: [], issue: normalized });
}

/** 由问题严重度推导结论下限：无问题 pass，blocker 直接 reject。 */
export function deriveVerdict(issues = []) {
  let verdict = 'pass';
  for (const issue of issues) {
    const floor = SEVERITY_VERDICT_FLOOR[cleanString(issue?.severity)];
    if (floor && VERDICT_RANK[floor] > VERDICT_RANK[verdict]) verdict = floor;
  }
  return verdict;
}

function statusForVerdict(verdict) {
  if (verdict === 'pass' || verdict === 'pass_with_notes') return 'awaiting_user_approval';
  if (verdict === 'rework') return 'changes_requested';
  return 'rejected';
}

function normalizeSubject(subject, errors) {
  if (typeof subject === 'string' && subject.trim()) {
    return { kind: 'artifact', id: subject.trim() };
  }
  if (!isPlainObject(subject) || !isNonEmptyString(subject.id)) {
    errors.push(makeError('INVALID_REVIEW', 'subject', 'subject 必须带 id（被审对象标识，如集/章/节点 id）'));
    return null;
  }
  const normalized = { kind: cleanString(subject.kind) || 'artifact', id: cleanString(subject.id) };
  if (isNonEmptyString(subject.title)) normalized.title = cleanString(subject.title);
  return normalized;
}

/**
 * 校验整张审查单入参（不抛错）：独立性、证据、结论下限一并查。
 * 返回 { ok, errors, review }，review 为规范化冻结审查单，失败时为 null。
 */
export function validateReview(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return deepFreeze({ ok: false, errors: [makeError('INVALID_REVIEW', '', '审查单入参必须是对象')], review: null });
  }
  const subject = normalizeSubject(input.subject, errors);
  const authorId = cleanString(input.authorId ?? input.submittedBy ?? input.author);
  const reviewerId = cleanString(input.reviewerId ?? input.reviewer);
  if (!authorId) errors.push(makeError('INVALID_REVIEW', 'authorId', 'authorId 必填（被审内容的作者/提交者）'));
  if (!reviewerId) errors.push(makeError('INVALID_REVIEW', 'reviewerId', 'reviewerId 必填（独立审查者）'));
  if (authorId && reviewerId && identityKey(authorId) === identityKey(reviewerId)) {
    errors.push(makeError('SELF_REVIEW_BLOCKED', 'reviewerId',
      `审查者不能审自己的稿: reviewer 与 author 同为 ${authorId}`,
      { authorId, reviewerId }));
  }

  const rawIssues = input.issues === undefined ? [] : input.issues;
  const issues = [];
  if (!Array.isArray(rawIssues)) {
    errors.push(makeError('INVALID_REVIEW', 'issues', 'issues 必须是数组'));
  } else {
    const seenIds = new Set();
    rawIssues.forEach((raw, index) => {
      const result = validateIssue(raw, index);
      if (!result.ok) {
        errors.push(...result.errors);
        return;
      }
      if (seenIds.has(result.issue.id)) {
        errors.push(makeError('INVALID_ISSUE', `issues[${index}].id`, `问题 id 重复: ${result.issue.id}`, { issueId: result.issue.id }));
        return;
      }
      seenIds.add(result.issue.id);
      issues.push(result.issue);
    });
  }

  const derivedVerdict = deriveVerdict(issues);
  let verdict = derivedVerdict;
  if (input.verdict !== undefined) {
    const declared = cleanString(input.verdict);
    if (!VERDICT_SET.has(declared)) {
      errors.push(makeError('INVALID_REVIEW', 'verdict',
        `verdict 必须是 ${REVIEW_VERDICTS.join(' / ')} 之一，收到: ${JSON.stringify(input.verdict ?? null)}`));
    } else if (VERDICT_RANK[declared] < VERDICT_RANK[derivedVerdict]) {
      errors.push(makeError('VERDICT_TOO_LENIENT', 'verdict',
        `结论过宽: 问题严重度推导下限为 ${derivedVerdict}，不能报 ${declared}`,
        { declaredVerdict: declared, derivedVerdict }));
    } else {
      verdict = declared;
    }
  }
  if (errors.length > 0) return deepFreeze({ ok: false, errors, review: null });

  const review = {
    schemaVersion: INDEPENDENT_REVIEW_SCHEMA_VERSION,
    id: cleanString(input.id) || `review:${subject.id}:${reviewerId}`,
    subject,
    authorId,
    reviewerId,
    issues,
    derivedVerdict,
    verdict,
    status: statusForVerdict(verdict),
    approval: null,
  };
  if (isNonEmptyString(input.summary)) review.summary = cleanString(input.summary);
  if (isNonEmptyString(input.createdAt)) review.createdAt = cleanString(input.createdAt);
  return deepFreeze({ ok: true, errors: [], review });
}

/**
 * 建立审查单（抛错版）：自审抛 SELF_REVIEW_BLOCKED、缺证据抛 MISSING_EVIDENCE、
 * 结论过宽抛 VERDICT_TOO_LENIENT，其余形状问题抛 INVALID_REVIEW / INVALID_ISSUE，
 * 全部错误在 details.errors 里。
 */
export function createReview(input) {
  const result = validateReview(input);
  if (!result.ok) {
    const first = result.errors[0];
    throw new IndependentReviewError(first.code, first.message, { errors: result.errors });
  }
  return result.review;
}

function assertReview(review) {
  if (!isPlainObject(review) || !Array.isArray(review.issues) || !VERDICT_SET.has(review.verdict)) {
    throw new IndependentReviewError(
      INDEPENDENT_REVIEW_ERROR_CODES.INVALID_REVIEW,
      '审查单形状不合法：须由 createReview 产生',
      {},
    );
  }
}

/**
 * 往审查单追加一条问题，返回新单并重算结论下限
 * （原声明结论更严时保留更严者）。已批准/已由用户驳回的单锁定，不可再改。
 */
export function addIssue(review, issue) {
  assertReview(review);
  if (review.status === 'approved' || review.status === 'user_rejected') {
    throw new IndependentReviewError(
      INDEPENDENT_REVIEW_ERROR_CODES.REVIEW_LOCKED,
      `审查单已终局（${review.status}），不能再追加问题；返工后请新建审查单`,
      { status: review.status },
    );
  }
  const result = validateIssue(issue, review.issues.length);
  if (!result.ok) {
    const first = result.errors[0];
    throw new IndependentReviewError(first.code, first.message, { errors: result.errors });
  }
  if (review.issues.some((existing) => existing.id === result.issue.id)) {
    throw new IndependentReviewError(
      INDEPENDENT_REVIEW_ERROR_CODES.INVALID_ISSUE,
      `问题 id 重复: ${result.issue.id}`,
      { issueId: result.issue.id },
    );
  }
  const issues = [...review.issues, result.issue];
  const derivedVerdict = deriveVerdict(issues);
  const verdict = VERDICT_RANK[review.verdict] > VERDICT_RANK[derivedVerdict] ? review.verdict : derivedVerdict;
  return deepFreeze({
    ...review,
    issues,
    derivedVerdict,
    verdict,
    status: statusForVerdict(verdict),
    approval: null,
  });
}

/* ---------------------------------------------------------------------------
 * 用户批准：批准只用户，审查者不能自批
 * ------------------------------------------------------------------------- */

function normalizeActor(actor) {
  if (!isPlainObject(actor)) return { id: '', role: '' };
  return {
    id: cleanString(actor.id ?? actor.actorId ?? actor.userId),
    role: cleanString(actor.role ?? actor.type).toLowerCase(),
  };
}

function assertUserDecider(review, actor) {
  const { id, role } = normalizeActor(actor);
  if (!id) {
    throw new IndependentReviewError(
      INDEPENDENT_REVIEW_ERROR_CODES.APPROVAL_USER_ONLY,
      '批准必须带批准人 id，且批准只用户',
      {},
    );
  }
  // 先查自批再查角色：审查者冒充 user 角色批准自己的结论，同样是自批。
  if (identityKey(id) === identityKey(review.reviewerId)) {
    throw new IndependentReviewError(
      INDEPENDENT_REVIEW_ERROR_CODES.SELF_APPROVAL_BLOCKED,
      `审查者不能批准自己的审查结论: ${id}（批准只用户）`,
      { actorId: id, reviewerId: review.reviewerId },
    );
  }
  if (role !== 'user') {
    throw new IndependentReviewError(
      INDEPENDENT_REVIEW_ERROR_CODES.APPROVAL_USER_ONLY,
      `批准只用户，收到角色: ${role || '(未声明)'}（审查者/作者/agent 均无批准权）`,
      { actorId: id, role },
    );
  }
  return id;
}

/**
 * 用户批准审查单。仅 pass / pass_with_notes 可批准；
 * rework / reject 抛 REVIEW_NOT_APPROVABLE（返工后重新审查，不许带病批准）。
 * actor: { id, role: 'user' }；options: { note?, at? }（at 由调用方传，保持纯函数）。
 */
export function approveReview(review, actor, options = {}) {
  assertReview(review);
  const approverId = assertUserDecider(review, actor);
  if (review.status === 'approved') {
    throw new IndependentReviewError(
      INDEPENDENT_REVIEW_ERROR_CODES.REVIEW_LOCKED,
      '审查单已批准，不可重复批准',
      { status: review.status },
    );
  }
  if (review.verdict !== 'pass' && review.verdict !== 'pass_with_notes') {
    throw new IndependentReviewError(
      INDEPENDENT_REVIEW_ERROR_CODES.REVIEW_NOT_APPROVABLE,
      `结论为 ${review.verdict} 的审查单不可批准，须返工后重新审查`,
      { verdict: review.verdict },
    );
  }
  const approval = { approvedBy: approverId, role: 'user' };
  if (isNonEmptyString(options.note)) approval.note = cleanString(options.note);
  if (isNonEmptyString(options.at)) approval.at = cleanString(options.at);
  return deepFreeze({ ...review, status: 'approved', approval });
}

/** 用户驳回审查单（同样只用户、审查者不能代行）。 */
export function rejectReviewByUser(review, actor, options = {}) {
  assertReview(review);
  const deciderId = assertUserDecider(review, actor);
  if (review.status === 'approved' || review.status === 'user_rejected') {
    throw new IndependentReviewError(
      INDEPENDENT_REVIEW_ERROR_CODES.REVIEW_LOCKED,
      `审查单已终局（${review.status}），不可再裁决`,
      { status: review.status },
    );
  }
  const approval = { approvedBy: deciderId, role: 'user', decision: 'reject' };
  if (isNonEmptyString(options.note)) approval.note = cleanString(options.note);
  if (isNonEmptyString(options.at)) approval.at = cleanString(options.at);
  return deepFreeze({ ...review, status: 'user_rejected', approval });
}

/** 是否可被用户批准（结论过关且尚未终局）。 */
export function isApprovable(review) {
  assertReview(review);
  return (review.verdict === 'pass' || review.verdict === 'pass_with_notes')
    && review.status === 'awaiting_user_approval';
}

/* ---------------------------------------------------------------------------
 * 汇总与问题单文本
 * ------------------------------------------------------------------------- */

export function summarizeReview(review) {
  assertReview(review);
  const bySeverity = { info: 0, minor: 0, major: 0, blocker: 0 };
  const byShot = {};
  for (const issue of review.issues) {
    bySeverity[issue.severity] += 1;
    const shotKey = String(issue.evidence.shotNo);
    byShot[shotKey] = (byShot[shotKey] || 0) + 1;
  }
  return deepFreeze({
    verdict: review.verdict,
    derivedVerdict: review.derivedVerdict,
    status: review.status,
    totalIssues: review.issues.length,
    bySeverity,
    byShot,
    approvable: isApprovable(review),
  });
}

/** 把问题单渲染成可直接贴给作者/用户的文本：结论在前，逐条带镜号/字段/原文。 */
export function formatIssueSheet(review) {
  assertReview(review);
  const lines = [
    `独立审查问题单 ${review.id}`,
    `对象: ${review.subject.kind}/${review.subject.id}${review.subject.title ? `《${review.subject.title}》` : ''}`,
    `作者: ${review.authorId}｜审查者: ${review.reviewerId}`,
    `结论: ${review.verdict}（${REVIEW_VERDICT_LABELS[review.verdict]}）｜状态: ${review.status}｜问题 ${review.issues.length} 条`,
  ];
  if (review.summary) lines.push(`综述: ${review.summary}`);
  if (review.issues.length === 0) {
    lines.push('（无问题）');
  }
  review.issues.forEach((issue, index) => {
    lines.push(
      `${index + 1}. [${issue.severity}/${ISSUE_SEVERITY_LABELS[issue.severity]}] ${issue.message}`,
      `   证据: 镜号 ${issue.evidence.shotNo}｜字段 ${issue.evidence.field}｜原文「${issue.evidence.quote}」`,
    );
    if (issue.suggestion) lines.push(`   建议: ${issue.suggestion}`);
  });
  if (review.approval) {
    lines.push(`用户裁决: ${review.approval.decision === 'reject' ? '驳回' : '批准'} by ${review.approval.approvedBy}`
      + `${review.approval.at ? ` @ ${review.approval.at}` : ''}`);
  } else if (isApprovable(review)) {
    lines.push('待用户批准（审查者无批准权）');
  }
  return lines.join('\n');
}
