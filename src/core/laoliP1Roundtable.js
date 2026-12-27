/**
 * ReelNode - src/core/laoliP1Roundtable.js
 * 漫剧老李 P1-C：五席圆桌决策 / 风险签收 / 台词精简确认 / 精修盲审单轮授权。
 * 纯函数、零依赖、确定性判定，不调用模型，不依赖 independentReview.js。
 *
 * 规则（任务书细则，零抄码）：
 *  - 五席权重：故事主编 25% / 商业主编 25% / 题材核心观众 17% /
 *    信息流新观众 17% / 连刷挑剔观众 16%，合计 100%。
 *  - 先独立冻结再讨论：每席必须声明 frozenBeforeDiscussion，
 *    给了 frozenAt/discussionAt 时冻结时刻必须早于讨论时刻。
 *  - 每席必填：一句话复述、最强、最弱、至少 3 条定位证据、弃剧点、
 *    分数（0–100）、至少 3 项建议。证据少于 3 条定位证据该席无效。
 *  - 加权总分分级：S ≥85 / A ≥75 / B ≥60 / NOT_READY <60。
 *  - 一致度过高警报：五席分数极差 ≤5 且结论全同 → 防捧杀 warning。
 *  - 少数意见保留：与多数结论不同（或分数偏离加权分 ≥15）的席位
 *    完整保留在 minorityOpinions，不被加权平均吞掉。
 *  - 五席均为 AI_ROLE_SIMULATION，标注缺失 error，冒充真实观众 error。
 *  - 报告边界：SCRIPT_LEVEL_POTENTIAL_NOT_PERFORMANCE_PREDICTION
 *    （只评剧本层潜力，不预测播放表现）。
 *  - B / NOT_READY 仍要继续：必须有 USER_ACCEPTED_QUALITY_RISK 用户签收，
 *    签收不改变等级；最终 decision 恒为 AWAITING_USER_DECISION，
 *    圆桌无权替用户拍板。
 *  - 防自审：任一席 reviewerId 与 authorId 同人即 error（呼应
 *    independentReview 的口径：id 比对忽略大小写与首尾空白）。
 *  - 台词精简：删 / 合并 / 改写只能先列确认单，用户确认后才放行；
 *    未确认、未列单、动作与确认单不一致一律 error。
 *  - 精修盲审：一次授权只覆盖一版一轮，换版或超轮必须重新授权。
 */

export const LAOLI_P1_ROUNDTABLE_SCHEMA_VERSION = '1.0.0';

export const AI_ROLE_SIMULATION = 'AI_ROLE_SIMULATION';
export const USER_ACCEPTED_QUALITY_RISK = 'USER_ACCEPTED_QUALITY_RISK';
export const AWAITING_USER_DECISION = 'AWAITING_USER_DECISION';
export const REPORT_BOUNDARY = 'SCRIPT_LEVEL_POTENTIAL_NOT_PERFORMANCE_PREDICTION';
export const ROUNDTABLE_REPORT_BOUNDARY = REPORT_BOUNDARY;

export const ROUNDTABLE_SEATS = Object.freeze([
  Object.freeze({ seatId: 'EDITOR-01', label: '故事主编', role: 'editor', weight: 0.25 }),
  Object.freeze({ seatId: 'EDITOR-02', label: '商业主编', role: 'editor', weight: 0.25 }),
  Object.freeze({ seatId: 'VIEWER-01', label: '题材核心观众', role: 'viewer', weight: 0.17 }),
  Object.freeze({ seatId: 'VIEWER-02', label: '信息流新观众', role: 'viewer', weight: 0.17 }),
  Object.freeze({ seatId: 'VIEWER-03', label: '连刷挑剔观众', role: 'viewer', weight: 0.16 }),
]);

export const SEAT_WEIGHTS = Object.freeze(Object.fromEntries(
  ROUNDTABLE_SEATS.map((s) => [s.seatId, s.weight]),
));

/** 加权总分分级阈值（含下限）：S ≥85，A ≥75，B ≥60，其余 NOT_READY。 */
export const GRADE_THRESHOLDS = Object.freeze({ S: 85, A: 75, B: 60 });

export const GRADE_LABELS = Object.freeze({
  S: 'S（剧本层潜力强）',
  A: 'A（可推进，附建议）',
  B: 'B（带风险推进须用户签收）',
  NOT_READY: 'NOT_READY（未就绪，继续须用户签收）',
});

export const ROUNDTABLE_LIMITS = Object.freeze({
  minEvidencePerSeat: 3,
  minSuggestionsPerSeat: 3,
  consensusAlertRange: 5,
  minorityScoreDeviation: 15,
  scoreMin: 0,
  scoreMax: 100,
});

export const TRIM_ACTIONS = Object.freeze(['delete', 'merge', 'rewrite']);
export const TRIM_ACTION_LABELS = Object.freeze({
  delete: '删除',
  merge: '合并',
  rewrite: '改写',
});

export const LAOLI_P1_ERROR_CODES = Object.freeze({
  INVALID_INPUT: 'INVALID_INPUT',
  MISSING_SEAT: 'MISSING_SEAT',
  DUPLICATE_SEAT: 'DUPLICATE_SEAT',
  UNKNOWN_SEAT: 'UNKNOWN_SEAT',
  WEIGHT_MISMATCH: 'WEIGHT_MISMATCH',
  NOT_FROZEN_BEFORE_DISCUSSION: 'NOT_FROZEN_BEFORE_DISCUSSION',
  MISSING_SEAT_FIELD: 'MISSING_SEAT_FIELD',
  INSUFFICIENT_EVIDENCE: 'INSUFFICIENT_EVIDENCE',
  INSUFFICIENT_SUGGESTIONS: 'INSUFFICIENT_SUGGESTIONS',
  INVALID_SCORE: 'INVALID_SCORE',
  MISSING_SIMULATION_LABEL: 'MISSING_SIMULATION_LABEL',
  IMPERSONATING_REAL_AUDIENCE: 'IMPERSONATING_REAL_AUDIENCE',
  SELF_REVIEW_BLOCKED: 'SELF_REVIEW_BLOCKED',
  RISK_ACCEPTANCE_REQUIRED: 'RISK_ACCEPTANCE_REQUIRED',
  INVALID_RISK_ACCEPTANCE: 'INVALID_RISK_ACCEPTANCE',
  DECISION_MUST_AWAIT_USER: 'DECISION_MUST_AWAIT_USER',
  CONSENSUS_TOO_HIGH: 'CONSENSUS_TOO_HIGH',
  INVALID_TRIM_ITEM: 'INVALID_TRIM_ITEM',
  TRIM_NOT_USER_CONFIRMED: 'TRIM_NOT_USER_CONFIRMED',
  TRIM_ITEM_NOT_LISTED: 'TRIM_ITEM_NOT_LISTED',
  TRIM_ACTION_MISMATCH: 'TRIM_ACTION_MISMATCH',
  TRIM_CONFIRMATION_USER_ONLY: 'TRIM_CONFIRMATION_USER_ONLY',
  BLIND_REVIEW_NOT_AUTHORIZED: 'BLIND_REVIEW_NOT_AUTHORIZED',
  BLIND_REVIEW_VERSION_MISMATCH: 'BLIND_REVIEW_VERSION_MISMATCH',
  BLIND_REVIEW_ROUND_EXCEEDED: 'BLIND_REVIEW_ROUND_EXCEEDED',
  BLIND_REVIEW_AUTHORIZATION_USER_ONLY: 'BLIND_REVIEW_AUTHORIZATION_USER_ONLY',
});

const SEAT_BY_ID = new Map(ROUNDTABLE_SEATS.map((s) => [s.seatId, s]));

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function cleanStr(v) {
  return typeof v === 'string' ? v.trim() : '';
}
function identityKey(v) {
  return cleanStr(v).toLowerCase();
}
function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}
function makeIssue(code, path, message, details = {}) {
  return { code, path, message, ...details };
}
function round2(n) {
  return Math.round(n * 100) / 100;
}

/** 由加权总分定级：S ≥85 / A ≥75 / B ≥60 / 其余 NOT_READY。 */
export function gradeForScore(score) {
  if (typeof score !== 'number' || !Number.isFinite(score)) return null;
  if (score >= GRADE_THRESHOLDS.S) return 'S';
  if (score >= GRADE_THRESHOLDS.A) return 'A';
  if (score >= GRADE_THRESHOLDS.B) return 'B';
  return 'NOT_READY';
}

const CONCLUSION_ALIASES = Object.freeze({
  continue: 'CONTINUE', proceed: 'CONTINUE', pass: 'CONTINUE', accept: 'CONTINUE',
  '继续': 'CONTINUE', '推进': 'CONTINUE', '通过': 'CONTINUE', '可推进': 'CONTINUE',
  revise: 'REVISE', rework: 'REVISE', fix: 'REVISE',
  '返工': 'REVISE', '修改': 'REVISE', '精修': 'REVISE', '改后再审': 'REVISE',
  stop: 'STOP', reject: 'STOP', abandon: 'STOP', drop: 'STOP',
  '停止': 'STOP', '弃': 'STOP', '不做': 'STOP', '驳回': 'STOP',
});

function normalizeConclusion(raw, score) {
  const key = cleanStr(raw).toLowerCase();
  if (key && CONCLUSION_ALIASES[key]) return { conclusion: CONCLUSION_ALIASES[key], derived: false };
  if (key) return { conclusion: cleanStr(raw).toUpperCase(), derived: false };
  if (typeof score === 'number' && Number.isFinite(score)) {
    return { conclusion: score >= GRADE_THRESHOLDS.A ? 'CONTINUE' : score >= GRADE_THRESHOLDS.B ? 'REVISE' : 'STOP', derived: true };
  }
  return { conclusion: null, derived: true };
}

function normalizeProposedDecision(opts) {
  const raw = opts.proposedDecision ?? opts.intendedDecision ?? opts.nextStep ?? opts.decision;
  if (raw === undefined || raw === null || cleanStr(raw) === '') return null;
  const { conclusion } = normalizeConclusion(raw, null);
  return conclusion;
}

function claimsRealAudience(review) {
  if (review.claimsRealAudience === true || review.isRealAudience === true
    || review.realAudience === true) return true;
  const fields = [review.simulationType, review.audienceType, review.identityType, review.sourceType];
  return fields.some((f) => /real[_ -]?audience|真实观众|真人观众/i.test(cleanStr(f)));
}

function normalizeEvidence(rawEvidence) {
  const list = Array.isArray(rawEvidence) ? rawEvidence : [];
  const valid = [];
  const invalidCount = { n: 0 };
  for (const item of list) {
    if (!isPlainObject(item)) { invalidCount.n += 1; continue; }
    const locator = cleanStr(item.locator ?? item.location ?? item.position ?? item.ref ?? item.sceneRef);
    const note = cleanStr(item.note ?? item.quote ?? item.text ?? item.observation);
    if (!locator || !note) { invalidCount.n += 1; continue; }
    // 同一定位+同一观察复制粘贴不算多条证据，防凑数。
    if (valid.some((e) => e.locator === locator && e.note === note)) { invalidCount.n += 1; continue; }
    valid.push({ locator, note });
  }
  return { valid, invalidCount: invalidCount.n, declaredCount: list.length };
}

function normalizeSuggestions(raw) {
  if (!Array.isArray(raw)) return [];
  const list = raw.map((s) => (typeof s === 'string' ? s.trim() : cleanStr(s?.text ?? s?.suggestion)))
    .filter(Boolean);
  return [...new Set(list)]; // 同一句建议复制三遍不算三项
}

function validateSeat(review, index, opts, errors, warnings) {
  const path = `reviews[${index}]`;
  if (!isPlainObject(review)) {
    errors.push(makeIssue('INVALID_INPUT', path, '每席评审必须是对象'));
    return null;
  }
  const seatId = cleanStr(review.seatId ?? review.seat).toUpperCase();
  const seatDef = SEAT_BY_ID.get(seatId);
  if (!seatDef) {
    errors.push(makeIssue('UNKNOWN_SEAT', `${path}.seatId`,
      `未知席位: ${JSON.stringify(review.seatId ?? null)}，五席只能是 ${ROUNDTABLE_SEATS.map((s) => s.seatId).join(' / ')}`,
      { seatId: seatId || null }));
    return null;
  }
  const seatErrorsBefore = errors.length;

  // 权重校验：声明了就必须与席位权重一致（接受 0.25 或 25 两种写法）。
  if (review.weight !== undefined) {
    const declared = Number(review.weight);
    const normalized = declared > 1 ? declared / 100 : declared;
    if (!Number.isFinite(declared) || Math.abs(normalized - seatDef.weight) > 1e-9) {
      errors.push(makeIssue('WEIGHT_MISMATCH', `${path}.weight`,
        `${seatId}（${seatDef.label}）权重必须是 ${seatDef.weight * 100}%，收到 ${JSON.stringify(review.weight)}`,
        { seatId, expectedWeight: seatDef.weight }));
    }
  }

  // AI 角色模拟标注与冒充真实观众。
  if (claimsRealAudience(review)) {
    errors.push(makeIssue('IMPERSONATING_REAL_AUDIENCE', path,
      `${seatId} 声称真实观众：五席均为 AI 角色模拟（${AI_ROLE_SIMULATION}），不得冒充真实观众`,
      { seatId }));
  } else if (cleanStr(review.simulationType) !== AI_ROLE_SIMULATION) {
    errors.push(makeIssue('MISSING_SIMULATION_LABEL', `${path}.simulationType`,
      `${seatId} 缺 ${AI_ROLE_SIMULATION} 标注：AI 角色模拟必须明示，不得让读者误以为真实观众`,
      { seatId }));
  }

  // 先独立冻结再讨论。
  const frozen = review.frozenBeforeDiscussion === true
    || review.independentFrozen === true || review.frozen === true;
  if (!frozen) {
    errors.push(makeIssue('NOT_FROZEN_BEFORE_DISCUSSION', `${path}.frozenBeforeDiscussion`,
      `${seatId} 未声明独立冻结：五席须先各自独立成稿冻结，再进入讨论`,
      { seatId }));
  }
  const frozenAt = cleanStr(review.frozenAt);
  const discussionAt = cleanStr(review.discussionAt ?? opts.discussionAt);
  if (frozenAt && discussionAt) {
    const f = Date.parse(frozenAt);
    const d = Date.parse(discussionAt);
    if (Number.isFinite(f) && Number.isFinite(d) && f >= d) {
      errors.push(makeIssue('NOT_FROZEN_BEFORE_DISCUSSION', `${path}.frozenAt`,
        `${seatId} 冻结时刻（${frozenAt}）不早于讨论时刻（${discussionAt}），独立冻结不成立`,
        { seatId, frozenAt, discussionAt }));
    }
  }

  // 防自审：评审者与作者同人拦截。
  const reviewerId = cleanStr(review.reviewerId ?? review.reviewer);
  const authorId = cleanStr(opts.authorId ?? review.authorId ?? review.author);
  if (!reviewerId) {
    errors.push(makeIssue('MISSING_SEAT_FIELD', `${path}.reviewerId`,
      `${seatId} 缺 reviewerId（防自审需要评审者身份）`, { seatId }));
  }
  if (!authorId) {
    errors.push(makeIssue('MISSING_SEAT_FIELD', 'authorId',
      '缺 authorId（opts.authorId 或每席 authorId，防自审需要作者身份）', { seatId }));
  }
  if (reviewerId && authorId && identityKey(reviewerId) === identityKey(authorId)) {
    errors.push(makeIssue('SELF_REVIEW_BLOCKED', `${path}.reviewerId`,
      `${seatId} 评审者与作者同人（${authorId}），自审拦截`, { seatId, authorId, reviewerId }));
  }

  // 必填内容：一句话复述 / 最强 / 最弱 / 弃剧点。
  const retelling = cleanStr(review.oneLineRetelling ?? review.retelling ?? review.oneLiner);
  const strongest = cleanStr(review.strongest ?? review.strongestPoint);
  const weakest = cleanStr(review.weakest ?? review.weakestPoint);
  const dropoutPoint = cleanStr(review.dropoutPoint ?? review.abandonPoint ?? review.dropPoint ?? review.quitPoint);
  for (const [field, value, label] of [
    ['oneLineRetelling', retelling, '一句话复述'],
    ['strongest', strongest, '最强点'],
    ['weakest', weakest, '最弱点'],
    ['dropoutPoint', dropoutPoint, '弃剧点'],
  ]) {
    if (!value) {
      errors.push(makeIssue('MISSING_SEAT_FIELD', `${path}.${field}`,
        `${seatId} 缺${label}（${field} 必填）`, { seatId, field }));
    }
  }

  // 定位证据至少 3 条，少于 3 条该席无效。
  const evidence = normalizeEvidence(review.evidence);
  if (evidence.valid.length < ROUNDTABLE_LIMITS.minEvidencePerSeat) {
    errors.push(makeIssue('INSUFFICIENT_EVIDENCE', `${path}.evidence`,
      `${seatId} 定位证据只有 ${evidence.valid.length} 条有效（声明 ${evidence.declaredCount} 条，`
      + `每条须带 locator 定位 + note/quote），至少 ${ROUNDTABLE_LIMITS.minEvidencePerSeat} 条，该席无效`,
      { seatId, validEvidenceCount: evidence.valid.length }));
  }

  const suggestions = normalizeSuggestions(review.suggestions);
  if (suggestions.length < ROUNDTABLE_LIMITS.minSuggestionsPerSeat) {
    errors.push(makeIssue('INSUFFICIENT_SUGGESTIONS', `${path}.suggestions`,
      `${seatId} 建议只有 ${suggestions.length} 项，至少 ${ROUNDTABLE_LIMITS.minSuggestionsPerSeat} 项`,
      { seatId, suggestionCount: suggestions.length }));
  }

  const score = typeof review.score === 'number' ? review.score : NaN; // 字符串分数不收，防类型绕过
  if (!Number.isFinite(score) || score < ROUNDTABLE_LIMITS.scoreMin || score > ROUNDTABLE_LIMITS.scoreMax) {
    errors.push(makeIssue('INVALID_SCORE', `${path}.score`,
      `${seatId} 分数必须是 ${ROUNDTABLE_LIMITS.scoreMin}–${ROUNDTABLE_LIMITS.scoreMax}，收到 ${JSON.stringify(review.score ?? null)}`,
      { seatId }));
  }

  const { conclusion, derived } = normalizeConclusion(
    review.conclusion ?? review.verdict ?? review.recommendation,
    Number.isFinite(score) ? score : null,
  );

  return {
    seatId,
    label: seatDef.label,
    role: seatDef.role,
    weight: seatDef.weight,
    reviewerId: reviewerId || null,
    simulationType: AI_ROLE_SIMULATION,
    frozenBeforeDiscussion: frozen,
    oneLineRetelling: retelling,
    strongest,
    weakest,
    evidence: evidence.valid,
    dropoutPoint,
    score: Number.isFinite(score) ? score : null,
    conclusion,
    conclusionDerived: derived,
    suggestions,
    valid: errors.length === seatErrorsBefore,
  };
}

function normalizeRiskAcceptance(raw, grade, proposedDecision, seats, errors) {
  const required = (grade === 'B' || grade === 'NOT_READY') && proposedDecision === 'CONTINUE';
  if (raw === undefined || raw === null) {
    if (required) {
      errors.push(makeIssue('RISK_ACCEPTANCE_REQUIRED', 'riskAcceptance',
        `等级 ${grade} 仍要继续，必须有 ${USER_ACCEPTED_QUALITY_RISK} 用户签收留痕；无签收不得继续`,
        { grade }));
    }
    return { required, acceptance: null };
  }
  const type = typeof raw === 'string' ? cleanStr(raw) : cleanStr(raw.type ?? raw.kind);
  const acceptedBy = isPlainObject(raw) ? cleanStr(raw.acceptedBy ?? raw.by ?? raw.userId) : '';
  const role = isPlainObject(raw) ? cleanStr(raw.role).toLowerCase() : '';
  const problems = [];
  if (type !== USER_ACCEPTED_QUALITY_RISK) problems.push(`type 必须是 ${USER_ACCEPTED_QUALITY_RISK}`);
  if (!acceptedBy) problems.push('acceptedBy 必填（签收用户 id）');
  if (role !== 'user') problems.push('签收只用户，role 必须是 user');
  if (acceptedBy && seats.some((s) => s.reviewerId && identityKey(s.reviewerId) === identityKey(acceptedBy))) {
    problems.push('签收人不得是圆桌评审者本人');
  }
  if (isPlainObject(raw) && cleanStr(raw.grade) && grade && cleanStr(raw.grade) !== grade) {
    problems.push(`签收绑定的等级 ${cleanStr(raw.grade)} 与本轮等级 ${grade} 不一致，旧签收不得复用`);
  }
  if (problems.length > 0) {
    errors.push(makeIssue('INVALID_RISK_ACCEPTANCE', 'riskAcceptance',
      `风险签收不合法：${problems.join('；')}`, { grade }));
    return { required, acceptance: null };
  }
  const acceptance = { type: USER_ACCEPTED_QUALITY_RISK, acceptedBy, role: 'user' };
  if (isPlainObject(raw) && cleanStr(raw.note)) acceptance.note = cleanStr(raw.note);
  if (isPlainObject(raw) && cleanStr(raw.at)) acceptance.at = cleanStr(raw.at);
  return { required, acceptance };
}

/**
 * 五席圆桌评估（不抛错）。
 * @param {Array} reviews 五席评审，字段见文件头。
 * @param {object} [opts] { authorId, proposedDecision/decision, riskAcceptance, discussionAt }
 * @returns 冻结结果：ok / errors / warnings / seats / weightedScore / grade /
 *   decision（恒 AWAITING_USER_DECISION）/ minorityOpinions / consensus /
 *   riskAcceptanceRequired / reportBoundary / report（中文）。
 */
export function evaluateRoundtable(reviews, opts = {}) {
  const options = isPlainObject(opts) ? opts : {};
  const errors = [];
  const warnings = [];

  if (!Array.isArray(reviews)) {
    errors.push(makeIssue('INVALID_INPUT', 'reviews', 'reviews 必须是五席评审数组'));
  }
  const list = Array.isArray(reviews) ? reviews : [];

  const seats = [];
  const seen = new Set();
  list.forEach((review, index) => {
    const seat = validateSeat(review, index, options, errors, warnings);
    if (!seat) return;
    if (seen.has(seat.seatId)) {
      errors.push(makeIssue('DUPLICATE_SEAT', `reviews[${index}].seatId`,
        `席位 ${seat.seatId} 重复出现，五席每席只能一份独立评审`, { seatId: seat.seatId }));
      seat.valid = false;
      return;
    }
    seen.add(seat.seatId);
    seats.push(seat);
  });
  for (const def of ROUNDTABLE_SEATS) {
    if (!seen.has(def.seatId)) {
      errors.push(makeIssue('MISSING_SEAT', 'reviews',
        `缺席 ${def.seatId}（${def.label}，权重 ${def.weight * 100}%），五席不齐不得定级`,
        { seatId: def.seatId }));
    }
  }

  // 同一评审者占多席：不直接判无效，但提示独立性存疑（防一人分饰五席捧杀）。
  const reviewerSeats = new Map();
  for (const seat of seats) {
    if (!seat.reviewerId) continue;
    const key = identityKey(seat.reviewerId);
    reviewerSeats.set(key, [...(reviewerSeats.get(key) || []), seat.seatId]);
  }
  for (const [reviewer, seatIds] of reviewerSeats) {
    if (seatIds.length > 1) {
      warnings.push(makeIssue('SAME_REVIEWER_MULTIPLE_SEATS', 'reviews',
        `评审者 ${reviewer} 同时占 ${seatIds.join('、')} ${seatIds.length} 席，独立性存疑，结论按一席看待复核`,
        { reviewerId: reviewer, seatIds }));
    }
  }

  const orderedSeats = ROUNDTABLE_SEATS
    .map((def) => seats.find((s) => s.seatId === def.seatId))
    .filter(Boolean);
  const validSeats = orderedSeats.filter((s) => s.valid);
  const allValid = orderedSeats.length === ROUNDTABLE_SEATS.length
    && validSeats.length === ROUNDTABLE_SEATS.length;

  let weightedScore = null;
  let grade = null;
  if (allValid) {
    weightedScore = round2(orderedSeats.reduce((sum, s) => sum + s.score * s.weight, 0));
    grade = gradeForScore(weightedScore);
  }

  // 一致度过高警报（防捧杀）：极差过小且结论全同。
  let consensus = { scoreRange: null, allSameConclusion: false, alert: false };
  if (allValid) {
    const scores = orderedSeats.map((s) => s.score);
    const scoreRange = round2(Math.max(...scores) - Math.min(...scores));
    const allSameConclusion = orderedSeats.every((s) => s.conclusion === orderedSeats[0].conclusion);
    const alert = scoreRange <= ROUNDTABLE_LIMITS.consensusAlertRange && allSameConclusion;
    consensus = { scoreRange, allSameConclusion, alert };
    if (alert) {
      warnings.push(makeIssue('CONSENSUS_TOO_HIGH', 'reviews',
        `一致度过高警报（防捧杀）：五席分数极差仅 ${scoreRange} 分且结论全同（${orderedSeats[0].conclusion}），`
        + '疑似互相抄结论或集体放水，建议换独立评审重审或要求各席补反方证据',
        { scoreRange, conclusion: orderedSeats[0].conclusion }));
    }
  }

  // 少数意见保留：结论异于多数，或分数偏离加权分过大。
  const minorityOpinions = [];
  if (allValid) {
    const counts = new Map();
    for (const s of orderedSeats) counts.set(s.conclusion, (counts.get(s.conclusion) || 0) + 1);
    const majorityConclusion = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    for (const s of orderedSeats) {
      const deviation = round2(Math.abs(s.score - weightedScore));
      const reasons = [];
      if (s.conclusion !== majorityConclusion) reasons.push(`结论 ${s.conclusion} 异于多数 ${majorityConclusion}`);
      if (deviation >= ROUNDTABLE_LIMITS.minorityScoreDeviation) {
        reasons.push(`分数 ${s.score} 偏离加权分 ${weightedScore} 达 ${deviation} 分`);
      }
      if (reasons.length > 0) {
        minorityOpinions.push({
          seatId: s.seatId,
          label: s.label,
          score: s.score,
          conclusion: s.conclusion,
          reasons,
          weakest: s.weakest,
          dropoutPoint: s.dropoutPoint,
          suggestions: s.suggestions,
        });
      }
    }
  }

  const proposedDecision = normalizeProposedDecision(options);
  if (options.finalDecision !== undefined
    && cleanStr(options.finalDecision) !== AWAITING_USER_DECISION) {
    errors.push(makeIssue('DECISION_MUST_AWAIT_USER', 'finalDecision',
      `圆桌无权拍板：最终 decision 恒为 ${AWAITING_USER_DECISION}，收到 ${JSON.stringify(options.finalDecision)}`));
  }

  const risk = normalizeRiskAcceptance(
    options.riskAcceptance, grade, proposedDecision, orderedSeats, errors,
  );

  const result = {
    schemaVersion: LAOLI_P1_ROUNDTABLE_SCHEMA_VERSION,
    ok: errors.length === 0,
    errors,
    warnings,
    seats: orderedSeats,
    validSeatCount: validSeats.length,
    weightedScore,
    grade,
    gradeLabel: grade ? GRADE_LABELS[grade] : null,
    gradeThresholds: GRADE_THRESHOLDS,
    proposedDecision,
    decision: AWAITING_USER_DECISION,
    riskAcceptanceRequired: risk.required,
    riskAcceptance: risk.acceptance,
    gradeUnchangedByRiskAcceptance: true,
    minorityOpinions,
    consensus,
    simulationType: AI_ROLE_SIMULATION,
    reportBoundary: REPORT_BOUNDARY,
  };
  result.report = formatRoundtableReport(result);
  return deepFreeze(result);
}

/** 中文圆桌报告：等级/加权分在前，逐席要点、少数意见、签收与边界在后。 */
export function formatRoundtableReport(result) {
  if (!isPlainObject(result)) return '无圆桌评估结果';
  const lines = ['五席圆桌评估报告（AI 角色模拟，非真实观众）'];
  if (result.grade) {
    lines.push(`加权总分 ${result.weightedScore} → 等级 ${result.gradeLabel}`
      + `（阈值 S≥${GRADE_THRESHOLDS.S} / A≥${GRADE_THRESHOLDS.A} / B≥${GRADE_THRESHOLDS.B} / 其余 NOT_READY）`);
  } else {
    lines.push(`五席未齐或有席无效（有效 ${result.validSeatCount ?? 0}/5），不定级`);
  }
  lines.push(`最终裁决：${AWAITING_USER_DECISION}（圆桌只给等级与建议，拍板归用户）`);
  if (result.proposedDecision) lines.push(`拟议走向：${result.proposedDecision}`);
  if (result.riskAcceptance) {
    lines.push(`风险签收：${USER_ACCEPTED_QUALITY_RISK} by ${result.riskAcceptance.acceptedBy}`
      + `${result.riskAcceptance.at ? ` @ ${result.riskAcceptance.at}` : ''}（签收不改变等级 ${result.grade}）`);
  } else if (result.grade === 'B' || result.grade === 'NOT_READY') {
    lines.push(`等级 ${result.grade} 若继续推进，须先取得 ${USER_ACCEPTED_QUALITY_RISK} 用户签收`);
  }
  for (const seat of result.seats || []) {
    lines.push(`- ${seat.seatId} ${seat.label}（权重 ${seat.weight * 100}%）`
      + `${seat.valid ? '' : '【无效】'} 分数 ${seat.score ?? '—'} 结论 ${seat.conclusion ?? '—'}`);
    if (seat.oneLineRetelling) lines.push(`  复述：${seat.oneLineRetelling}`);
    if (seat.strongest) lines.push(`  最强：${seat.strongest}｜最弱：${seat.weakest}｜弃剧点：${seat.dropoutPoint}`);
    lines.push(`  定位证据 ${seat.evidence?.length ?? 0} 条，建议 ${seat.suggestions?.length ?? 0} 项`);
  }
  if (result.minorityOpinions?.length) {
    lines.push('少数意见（保留，不被平均吞掉）：');
    for (const m of result.minorityOpinions) {
      lines.push(`- ${m.seatId} ${m.label}：${m.reasons.join('；')}；弃剧点：${m.dropoutPoint}`);
    }
  }
  for (const w of result.warnings || []) lines.push(`[warning:${w.code}] ${w.message}`);
  for (const e of result.errors || []) lines.push(`[error:${e.code}] ${e.message}`);
  lines.push(`报告边界：${REPORT_BOUNDARY}（只评剧本层潜力，不预测播放表现；五席为 ${AI_ROLE_SIMULATION}）`);
  return lines.join('\n');
}

/* ---------------------------------------------------------------------------
 * 台词精简确认单：删 / 合并 / 改写先列单，用户确认后才放行
 * ------------------------------------------------------------------------- */

const TRIM_ACTION_ALIASES = Object.freeze({
  delete: 'delete', remove: 'delete', '删除': 'delete', '删': 'delete',
  merge: 'merge', combine: 'merge', '合并': 'merge',
  rewrite: 'rewrite', revise: 'rewrite', '改写': 'rewrite', '改': 'rewrite',
});

function normalizeTrimAction(raw) {
  return TRIM_ACTION_ALIASES[cleanStr(raw).toLowerCase()] || TRIM_ACTION_ALIASES[cleanStr(raw)] || null;
}

/**
 * 生成台词精简待确认清单（不抛错）。items 每条：
 * { id?, action:'delete'|'merge'|'rewrite', locator, speaker?, original, proposed?, reason }
 * delete 不得带 proposed；merge/rewrite 必须带 proposed；reason 必填。
 */
export function buildTrimConfirmation(items, opts = {}) {
  const options = isPlainObject(opts) ? opts : {};
  const errors = [];
  const list = Array.isArray(items) ? items : null;
  if (!list) errors.push(makeIssue('INVALID_INPUT', 'items', 'items 必须是台词精简条目数组'));

  const normalized = [];
  const seenIds = new Set();
  (list || []).forEach((item, index) => {
    const path = `items[${index}]`;
    if (!isPlainObject(item)) {
      errors.push(makeIssue('INVALID_TRIM_ITEM', path, '精简条目必须是对象'));
      return;
    }
    const id = cleanStr(item.id) || `trim-${index + 1}`;
    if (seenIds.has(id)) {
      errors.push(makeIssue('INVALID_TRIM_ITEM', `${path}.id`, `精简条目 id 重复: ${id}`, { itemId: id }));
      return;
    }
    seenIds.add(id);
    const action = normalizeTrimAction(item.action);
    if (!action) {
      errors.push(makeIssue('INVALID_TRIM_ITEM', `${path}.action`,
        `action 必须是 delete / merge / rewrite（删/合并/改写），收到 ${JSON.stringify(item.action ?? null)}`,
        { itemId: id }));
    }
    const locator = cleanStr(item.locator ?? item.location ?? item.position ?? item.ref);
    if (!locator) {
      errors.push(makeIssue('INVALID_TRIM_ITEM', `${path}.locator`,
        `精简条目 ${id} 缺 locator（台词定位：场/镜/行）`, { itemId: id }));
    }
    const original = cleanStr(item.original ?? item.originalText);
    if (!original) {
      errors.push(makeIssue('INVALID_TRIM_ITEM', `${path}.original`,
        `精简条目 ${id} 缺 original（原台词）`, { itemId: id }));
    }
    const proposed = cleanStr(item.proposed ?? item.proposedText);
    if ((action === 'merge' || action === 'rewrite') && !proposed) {
      errors.push(makeIssue('INVALID_TRIM_ITEM', `${path}.proposed`,
        `${TRIM_ACTION_LABELS[action]}条目 ${id} 必须给出 proposed（合并/改写后的台词）`, { itemId: id }));
    }
    if (action === 'delete' && proposed) {
      errors.push(makeIssue('INVALID_TRIM_ITEM', `${path}.proposed`,
        `删除条目 ${id} 不得带 proposed；要保留改写文本请改用 rewrite`, { itemId: id }));
    }
    const reason = cleanStr(item.reason);
    if (!reason) {
      errors.push(makeIssue('INVALID_TRIM_ITEM', `${path}.reason`,
        `精简条目 ${id} 缺 reason（为什么要动这句台词，用户据此裁决）`, { itemId: id }));
    }
    const entry = { id, action, locator, original, reason, status: 'pending' };
    if (cleanStr(item.speaker)) entry.speaker = cleanStr(item.speaker);
    if (proposed) entry.proposed = proposed;
    normalized.push(entry);
  });

  const confirmation = {
    schemaVersion: LAOLI_P1_ROUNDTABLE_SCHEMA_VERSION,
    kind: 'TRIM_CONFIRMATION',
    ok: errors.length === 0,
    errors,
    warnings: [],
    status: 'AWAITING_USER_CONFIRMATION',
    decision: AWAITING_USER_DECISION,
    items: normalized,
    confirmedItemIds: [],
    userConfirmation: null,
  };
  if (cleanStr(options.subjectId)) confirmation.subjectId = cleanStr(options.subjectId);
  confirmation.report = formatTrimConfirmation(confirmation);
  return deepFreeze(confirmation);
}

function parseUserConfirmation(raw, errors, path = 'userConfirmation') {
  if (!isPlainObject(raw)) return null;
  const confirmedBy = cleanStr(raw.confirmedBy ?? raw.by ?? raw.userId);
  const role = cleanStr(raw.role).toLowerCase();
  const ids = Array.isArray(raw.confirmedItemIds ?? raw.itemIds)
    ? (raw.confirmedItemIds ?? raw.itemIds).map((v) => cleanStr(v)).filter(Boolean)
    : [];
  if (!confirmedBy || role !== 'user') {
    errors.push(makeIssue('TRIM_CONFIRMATION_USER_ONLY', path,
      '台词精简确认只用户：须带 confirmedBy 且 role=user，agent/作者不得代确认'));
    return null;
  }
  const parsed = { confirmedBy, role: 'user', confirmedItemIds: [...new Set(ids)] };
  if (cleanStr(raw.at)) parsed.at = cleanStr(raw.at);
  return parsed;
}

/**
 * 用户确认精简条目，返回新确认单（原单不变）。
 * userConfirmation: { confirmedBy, role:'user', confirmedItemIds:[...], at? }
 */
export function confirmTrimItems(confirmation, userConfirmation) {
  const errors = [];
  if (!isPlainObject(confirmation) || !Array.isArray(confirmation.items)) {
    errors.push(makeIssue('INVALID_INPUT', 'confirmation', '确认单须由 buildTrimConfirmation 产生'));
    return deepFreeze({ ok: false, errors, confirmation: null });
  }
  const parsed = parseUserConfirmation(userConfirmation, errors);
  const knownIds = new Set(confirmation.items.map((i) => i.id));
  if (parsed) {
    for (const id of parsed.confirmedItemIds) {
      if (!knownIds.has(id)) {
        errors.push(makeIssue('TRIM_ITEM_NOT_LISTED', 'userConfirmation.confirmedItemIds',
          `确认的条目 ${id} 不在确认单上，先列单再确认`, { itemId: id }));
      }
    }
  }
  if (errors.length > 0 || !parsed) return deepFreeze({ ok: false, errors, confirmation: null });

  const confirmed = new Set([...(confirmation.confirmedItemIds || []), ...parsed.confirmedItemIds]);
  const items = confirmation.items.map((item) => ({
    ...item,
    status: confirmed.has(item.id) ? 'user_confirmed' : 'pending',
  }));
  const next = {
    ...confirmation,
    ok: true,
    errors: [],
    items,
    confirmedItemIds: [...confirmed],
    userConfirmation: parsed,
    status: items.every((i) => i.status === 'user_confirmed')
      ? 'USER_CONFIRMED' : 'PARTIALLY_CONFIRMED',
  };
  next.report = formatTrimConfirmation(next);
  return deepFreeze({ ok: true, errors: [], confirmation: next });
}

/**
 * 校验一次台词精简落地是否合规（不抛错）。
 * application: { appliedItemIds:[...] } 或 { applied:[{itemId, action}] }，
 * 可另带 userConfirmation（与确认单内已确认集合合并判定）。
 * 未列单 / 未用户确认 / 动作与确认单不一致 → error 并列入 blockedItemIds。
 */
export function validateTrimApplication(confirmation, application = {}) {
  const errors = [];
  const warnings = [];
  if (!isPlainObject(confirmation) || !Array.isArray(confirmation.items)) {
    errors.push(makeIssue('INVALID_INPUT', 'confirmation', '确认单须由 buildTrimConfirmation 产生'));
    return deepFreeze({
      ok: false, errors, warnings, allowedItemIds: [], blockedItemIds: [],
      report: '台词精简落地校验：确认单不合法，全部拦截',
    });
  }
  const app = isPlainObject(application) ? application : {};
  const confirmed = new Set(confirmation.confirmedItemIds || []);
  if (app.userConfirmation !== undefined) {
    const parsed = parseUserConfirmation(app.userConfirmation, errors);
    if (parsed) parsed.confirmedItemIds.forEach((id) => confirmed.add(id));
  }

  const applied = [];
  if (Array.isArray(app.applied)) {
    for (const entry of app.applied) {
      if (typeof entry === 'string') applied.push({ itemId: cleanStr(entry), action: null });
      else if (isPlainObject(entry)) {
        applied.push({
          itemId: cleanStr(entry.itemId ?? entry.id),
          action: entry.action === undefined ? null : normalizeTrimAction(entry.action),
          rawAction: entry.action,
        });
      }
    }
  }
  if (Array.isArray(app.appliedItemIds)) {
    for (const id of app.appliedItemIds) applied.push({ itemId: cleanStr(id), action: null });
  }

  const byId = new Map(confirmation.items.map((i) => [i.id, i]));
  const allowedItemIds = [];
  const blockedItemIds = [];
  for (const entry of applied) {
    const item = byId.get(entry.itemId);
    if (!item) {
      errors.push(makeIssue('TRIM_ITEM_NOT_LISTED', 'applied',
        `台词条目 ${entry.itemId || '(空)'} 未列入精简确认单，不得直接删/合并/改写`,
        { itemId: entry.itemId || null }));
      blockedItemIds.push(entry.itemId);
      continue;
    }
    if (entry.action !== null && entry.action !== item.action) {
      errors.push(makeIssue('TRIM_ACTION_MISMATCH', 'applied',
        `条目 ${item.id} 确认单动作是 ${item.action}（${TRIM_ACTION_LABELS[item.action]}），`
        + `落地动作 ${JSON.stringify(entry.rawAction)} 不一致，须重新列单确认`,
        { itemId: item.id, listedAction: item.action }));
      blockedItemIds.push(item.id);
      continue;
    }
    if (!confirmed.has(item.id)) {
      errors.push(makeIssue('TRIM_NOT_USER_CONFIRMED', 'applied',
        `条目 ${item.id}（${TRIM_ACTION_LABELS[item.action]}「${item.original}」）未经用户确认，不得落地`,
        { itemId: item.id }));
      blockedItemIds.push(item.id);
      continue;
    }
    allowedItemIds.push(item.id);
  }

  const result = {
    schemaVersion: LAOLI_P1_ROUNDTABLE_SCHEMA_VERSION,
    ok: errors.length === 0,
    errors,
    warnings,
    allowedItemIds,
    blockedItemIds,
  };
  result.report = [
    `台词精简落地校验：放行 ${allowedItemIds.length} 条（${allowedItemIds.join('、') || '无'}），`
    + `拦截 ${blockedItemIds.length} 条（${blockedItemIds.join('、') || '无'}）`,
    ...errors.map((e) => `[error:${e.code}] ${e.message}`),
  ].join('\n');
  return deepFreeze(result);
}

/** 中文台词精简确认单文本：逐条列原台词/拟动法/理由，标待确认或已确认。 */
export function formatTrimConfirmation(confirmation) {
  if (!isPlainObject(confirmation) || !Array.isArray(confirmation.items)) return '无台词精简确认单';
  const lines = [
    `台词精简确认单（${confirmation.status}）：共 ${confirmation.items.length} 条，`
    + '分镜端无权自行删/合并/改写台词，须用户逐条确认后才可落地',
  ];
  confirmation.items.forEach((item, index) => {
    lines.push(`${index + 1}. [${item.id}] ${TRIM_ACTION_LABELS[item.action] || item.action}`
      + `｜定位 ${item.locator}${item.speaker ? `｜${item.speaker}` : ''}`
      + `｜状态 ${item.status === 'user_confirmed' ? '用户已确认' : '待用户确认'}`);
    lines.push(`   原台词：「${item.original}」`);
    if (item.proposed) lines.push(`   拟改为：「${item.proposed}」`);
    lines.push(`   理由：${item.reason}`);
  });
  if (confirmation.userConfirmation) {
    lines.push(`用户确认：${confirmation.userConfirmation.confirmedBy}`
      + `${confirmation.userConfirmation.at ? ` @ ${confirmation.userConfirmation.at}` : ''}`
      + `，已确认 ${(confirmation.confirmedItemIds || []).join('、') || '无'}`);
  }
  for (const e of confirmation.errors || []) lines.push(`[error:${e.code}] ${e.message}`);
  return lines.join('\n');
}

/* ---------------------------------------------------------------------------
 * 精修盲审单轮授权：一次授权一版一轮，超轮/换版重新授权
 * ------------------------------------------------------------------------- */

/**
 * 建立精修盲审授权（不抛错）：只用户可授权，只覆盖一个版本一轮。
 * input: { versionId, authorizedBy, role:'user', at? }
 */
export function createBlindReviewAuthorization(input = {}) {
  const errors = [];
  const versionId = cleanStr(input.versionId ?? input.scriptVersion ?? input.version);
  const authorizedBy = cleanStr(input.authorizedBy ?? input.by ?? input.userId);
  const role = cleanStr(input.role).toLowerCase();
  if (!versionId) {
    errors.push(makeIssue('INVALID_INPUT', 'versionId', 'versionId 必填（授权绑定的精修版本号）'));
  }
  if (!authorizedBy || role !== 'user') {
    errors.push(makeIssue('BLIND_REVIEW_AUTHORIZATION_USER_ONLY', 'authorizedBy',
      '精修盲审授权只用户：须带 authorizedBy 且 role=user'));
  }
  if (errors.length > 0) return deepFreeze({ ok: false, errors, authorization: null });
  const authorization = {
    schemaVersion: LAOLI_P1_ROUNDTABLE_SCHEMA_VERSION,
    kind: 'BLIND_REVIEW_AUTHORIZATION',
    versionId,
    authorizedBy,
    role: 'user',
    authorizedRounds: 1,
    usedRounds: 0,
  };
  if (cleanStr(input.at)) authorization.at = cleanStr(input.at);
  return deepFreeze({ ok: true, errors: [], authorization });
}

/**
 * 校验一次精修盲审是否在授权内（不抛错）。
 * attempt: { versionId, round?, reviewerId?, authorId? }
 * 无授权 / 换版 / 超轮（round>1 或已用满 1 轮）/ 自审 → error。
 */
export function validateBlindReviewRound(authorization, attempt = {}) {
  const errors = [];
  const att = isPlainObject(attempt) ? attempt : {};
  if (!isPlainObject(authorization) || authorization.kind !== 'BLIND_REVIEW_AUTHORIZATION') {
    errors.push(makeIssue('BLIND_REVIEW_NOT_AUTHORIZED', 'authorization',
      '精修盲审无有效授权：须用户先单轮授权（一次授权一版）'));
    return deepFreeze({ ok: false, errors, report: '精修盲审校验：无授权，拦截' });
  }
  const versionId = cleanStr(att.versionId ?? att.scriptVersion ?? att.version);
  if (!versionId || versionId !== authorization.versionId) {
    errors.push(makeIssue('BLIND_REVIEW_VERSION_MISMATCH', 'attempt.versionId',
      `授权只覆盖版本 ${authorization.versionId}，本轮版本 ${versionId || '(未声明)'} 须重新授权`,
      { authorizedVersionId: authorization.versionId, attemptVersionId: versionId || null }));
  }
  const round = att.round === undefined ? (authorization.usedRounds || 0) + 1 : Number(att.round);
  if (!Number.isFinite(round) || round < 1 || round > authorization.authorizedRounds
    || (authorization.usedRounds || 0) >= authorization.authorizedRounds) {
    errors.push(makeIssue('BLIND_REVIEW_ROUND_EXCEEDED', 'attempt.round',
      `精修盲审一次授权只许一轮（已用 ${authorization.usedRounds || 0}/${authorization.authorizedRounds}，`
      + `本轮 round=${JSON.stringify(att.round ?? null)}），超轮须用户重新授权`,
      { usedRounds: authorization.usedRounds || 0, authorizedRounds: authorization.authorizedRounds }));
  }
  const reviewerId = cleanStr(att.reviewerId ?? att.reviewer);
  const authorId = cleanStr(att.authorId ?? att.author);
  if (reviewerId && authorId && identityKey(reviewerId) === identityKey(authorId)) {
    errors.push(makeIssue('SELF_REVIEW_BLOCKED', 'attempt.reviewerId',
      `盲审评审者与作者同人（${authorId}），自审拦截`, { authorId, reviewerId }));
  }
  const result = { ok: errors.length === 0, errors, versionId: authorization.versionId, round };
  result.report = result.ok
    ? `精修盲审校验：版本 ${authorization.versionId} 第 ${round} 轮在单轮授权内，放行`
    : ['精修盲审校验：拦截', ...errors.map((e) => `[error:${e.code}] ${e.message}`)].join('\n');
  return deepFreeze(result);
}

/** 消费一轮盲审授权，返回新授权（usedRounds+1）；超轮时 ok=false 且不消费。 */
export function consumeBlindReviewAuthorization(authorization, attempt = {}) {
  const check = validateBlindReviewRound(authorization, attempt);
  if (!check.ok) return deepFreeze({ ok: false, errors: check.errors, authorization: null });
  return deepFreeze({
    ok: true,
    errors: [],
    authorization: { ...authorization, usedRounds: (authorization.usedRounds || 0) + 1 },
  });
}
