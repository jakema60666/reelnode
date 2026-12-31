import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AI_ROLE_SIMULATION,
  AWAITING_USER_DECISION,
  GRADE_THRESHOLDS,
  REPORT_BOUNDARY,
  ROUNDTABLE_SEATS,
  SEAT_WEIGHTS,
  USER_ACCEPTED_QUALITY_RISK,
  buildTrimConfirmation,
  confirmTrimItems,
  consumeBlindReviewAuthorization,
  createBlindReviewAuthorization,
  evaluateRoundtable,
  formatRoundtableReport,
  formatTrimConfirmation,
  gradeForScore,
  validateBlindReviewRound,
  validateTrimApplication,
} from '../src/core/fieldP1Roundtable.js';

const seat = (seatId, over = {}) => ({
  seatId,
  reviewerId: `reviewer-${seatId.toLowerCase()}`,
  simulationType: AI_ROLE_SIMULATION,
  frozenBeforeDiscussion: true,
  oneLineRetelling: '少年抱着破盆进城，当众被退婚后反手亮出账本。',
  strongest: '开场三秒退婚冲突立住',
  weakest: '中段解释性台词偏多',
  evidence: [
    { locator: '第1场/镜1', note: '退婚话一出口主角立刻反击' },
    { locator: '第2场/镜4', note: '账本特写给出新信息' },
    { locator: '第3场/镜2', note: '结尾钩子落在未揭晓的印章' },
  ],
  dropoutPoint: '第2场长段背景交代处可能划走',
  score: 80,
  conclusion: 'CONTINUE',
  suggestions: ['压缩第2场交代', '提前账本特写', '结尾钩子加一句反问'],
  ...over,
});

const five = (scores = [88, 84, 82, 80, 78], over = {}) => ROUNDTABLE_SEATS.map((def, i) => seat(def.seatId, {
  score: scores[i],
  conclusion: scores[i] >= 75 ? 'CONTINUE' : scores[i] >= 60 ? 'REVISE' : 'STOP',
  ...(over[def.seatId] || {}),
}));

const codes = (r) => r.errors.map((e) => e.code);
const warnCodes = (r) => r.warnings.map((w) => w.code);
const OPTS = { authorId: 'author-1' };

test('五席权重 25/25/17/17/16 合计 100%', () => {
  assert.deepEqual(ROUNDTABLE_SEATS.map((s) => s.seatId),
    ['EDITOR-01', 'EDITOR-02', 'VIEWER-01', 'VIEWER-02', 'VIEWER-03']);
  assert.deepEqual(ROUNDTABLE_SEATS.map((s) => s.label),
    ['故事主编', '商业主编', '题材核心观众', '信息流新观众', '连刷挑剔观众']);
  assert.equal(SEAT_WEIGHTS['EDITOR-01'], 0.25);
  assert.equal(SEAT_WEIGHTS['VIEWER-03'], 0.16);
  assert.ok(Math.abs(ROUNDTABLE_SEATS.reduce((a, s) => a + s.weight, 0) - 1) < 1e-9);
});

test('分级阈值 S>=85 A>=75 B>=60 其余 NOT_READY', () => {
  assert.deepEqual({ ...GRADE_THRESHOLDS }, { S: 85, A: 75, B: 60 });
  assert.equal(gradeForScore(85), 'S');
  assert.equal(gradeForScore(84.99), 'A');
  assert.equal(gradeForScore(75), 'A');
  assert.equal(gradeForScore(60), 'B');
  assert.equal(gradeForScore(59.99), 'NOT_READY');
  assert.equal(gradeForScore(NaN), null);
});

test('正例：五席齐全加权定级，decision 恒待用户裁决，带报告边界', () => {
  const r = evaluateRoundtable(five(), OPTS);
  assert.equal(r.ok, true, r.report);
  // 88*.25+84*.25+82*.17+80*.17+78*.16 = 83.02
  assert.equal(r.weightedScore, 83.02);
  assert.equal(r.grade, 'A');
  assert.equal(r.decision, AWAITING_USER_DECISION);
  assert.equal(r.reportBoundary, REPORT_BOUNDARY);
  assert.equal(REPORT_BOUNDARY, 'SCRIPT_LEVEL_POTENTIAL_NOT_PERFORMANCE_PREDICTION');
  assert.equal(r.simulationType, AI_ROLE_SIMULATION);
  assert.equal(r.validSeatCount, 5);
  assert.match(r.report, /AI 角色模拟，非真实观众/);
  assert.match(r.report, /SCRIPT_LEVEL_POTENTIAL_NOT_PERFORMANCE_PREDICTION/);
  assert.equal(formatRoundtableReport(r), r.report);
  assert.ok(Object.isFrozen(r) && Object.isFrozen(r.seats));
});

test('S 与 NOT_READY 两端定级', () => {
  assert.equal(evaluateRoundtable(five([95, 92, 90, 91, 89]), OPTS).grade, 'S');
  const low = evaluateRoundtable(five([50, 48, 45, 52, 40]), OPTS);
  assert.equal(low.grade, 'NOT_READY');
  assert.equal(low.ok, true, low.report); // 未拟继续时不强求签收
});

test('缺席/重复席/未知席 error 且不定级', () => {
  const missing = evaluateRoundtable(five().slice(0, 4), OPTS);
  assert.ok(codes(missing).includes('MISSING_SEAT'));
  assert.equal(missing.grade, null);
  assert.equal(missing.weightedScore, null);

  const dup = evaluateRoundtable([...five(), seat('EDITOR-01')], OPTS);
  assert.ok(codes(dup).includes('DUPLICATE_SEAT'));

  const unknown = evaluateRoundtable(five([80, 80, 80, 80, 80], { 'VIEWER-03': { seatId: 'VIEWER-99' } }), OPTS);
  assert.ok(codes(unknown).includes('UNKNOWN_SEAT'));
  assert.ok(codes(unknown).includes('MISSING_SEAT'));
});

test('权重声明与席位不符 error；0.25 与 25 两种写法都接受', () => {
  const bad = evaluateRoundtable(five([80, 82, 84, 86, 88], { 'EDITOR-01': { weight: 0.5 } }), OPTS);
  assert.ok(codes(bad).includes('WEIGHT_MISMATCH'));
  const okPct = evaluateRoundtable(five([80, 82, 84, 86, 88], { 'EDITOR-01': { weight: 25 } }), OPTS);
  assert.equal(okPct.ok, true, okPct.report);
});

test('未独立冻结 error；冻结时刻不早于讨论时刻 error', () => {
  const notFrozen = evaluateRoundtable(
    five([80, 82, 84, 86, 88], { 'VIEWER-01': { frozenBeforeDiscussion: false } }), OPTS);
  assert.ok(codes(notFrozen).includes('NOT_FROZEN_BEFORE_DISCUSSION'));
  assert.equal(notFrozen.grade, null);

  const late = evaluateRoundtable(
    five([80, 82, 84, 86, 88], {
      'VIEWER-02': { frozenAt: '2026-12-27T11:00:00Z', discussionAt: '2026-12-27T10:00:00Z' },
    }), OPTS);
  assert.ok(codes(late).includes('NOT_FROZEN_BEFORE_DISCUSSION'));
});

test('必填字段缺失逐项 error：复述/最强/最弱/弃剧点', () => {
  const r = evaluateRoundtable(five([80, 82, 84, 86, 88], {
    'EDITOR-02': { oneLineRetelling: '', strongest: '', weakest: '', dropoutPoint: '' },
  }), OPTS);
  const missing = r.errors.filter((e) => e.code === 'MISSING_SEAT_FIELD');
  assert.equal(missing.length, 4);
  assert.equal(r.grade, null);
});

test('定位证据少于 3 条该席无效；无定位/复制凑数不计数', () => {
  const few = evaluateRoundtable(five([80, 82, 84, 86, 88], {
    'VIEWER-03': { evidence: [{ locator: '镜1', note: 'a' }, { locator: '镜2', note: 'b' }] },
  }), OPTS);
  assert.ok(codes(few).includes('INSUFFICIENT_EVIDENCE'));
  assert.equal(few.seats.find((s) => s.seatId === 'VIEWER-03').valid, false);
  assert.equal(few.grade, null);

  const noLocator = evaluateRoundtable(five([80, 82, 84, 86, 88], {
    'VIEWER-03': { evidence: ['好看', '不错', '还行'] },
  }), OPTS);
  assert.ok(codes(noLocator).includes('INSUFFICIENT_EVIDENCE'));

  const copied = evaluateRoundtable(five([80, 82, 84, 86, 88], {
    'VIEWER-03': {
      evidence: [
        { locator: '镜1', note: '同一句' },
        { locator: '镜1', note: '同一句' },
        { locator: '镜1', note: '同一句' },
      ],
    },
  }), OPTS);
  assert.ok(codes(copied).includes('INSUFFICIENT_EVIDENCE'));
});

test('建议少于三项/复制凑数 error；分数越界或字符串 error', () => {
  const few = evaluateRoundtable(five([80, 82, 84, 86, 88], {
    'EDITOR-01': { suggestions: ['改一处', '改一处', '改一处'] },
  }), OPTS);
  assert.ok(codes(few).includes('INSUFFICIENT_SUGGESTIONS'));

  for (const score of [101, -1, '88', NaN]) {
    const r = evaluateRoundtable(five([80, 82, 84, 86, 88], { 'EDITOR-01': { score } }), OPTS);
    assert.ok(codes(r).includes('INVALID_SCORE'), `score=${score}`);
  }
});

test('AI_ROLE_SIMULATION 标注缺失 error；冒充真实观众 error', () => {
  const unlabeled = evaluateRoundtable(five([80, 82, 84, 86, 88], {
    'VIEWER-01': { simulationType: undefined },
  }), OPTS);
  assert.ok(codes(unlabeled).includes('MISSING_SIMULATION_LABEL'));

  for (const over of [
    { claimsRealAudience: true },
    { simulationType: 'REAL_AUDIENCE' },
    { audienceType: '真实观众' },
  ]) {
    const r = evaluateRoundtable(five([80, 82, 84, 86, 88], { 'VIEWER-01': over }), OPTS);
    assert.ok(codes(r).includes('IMPERSONATING_REAL_AUDIENCE'), JSON.stringify(over));
  }
});

test('防自审：评审者与作者同人 error（忽略大小写空白）', () => {
  const r = evaluateRoundtable(five([80, 82, 84, 86, 88], {
    'EDITOR-01': { reviewerId: ' Author-1 ' },
  }), OPTS);
  assert.ok(codes(r).includes('SELF_REVIEW_BLOCKED'));
  assert.equal(r.grade, null);
});

test('一致度过高警报：极差<=5 且结论全同 warning；极差大不警报', () => {
  const chorus = evaluateRoundtable(five([82, 83, 81, 84, 80]), OPTS);
  assert.equal(chorus.ok, true, chorus.report);
  assert.equal(chorus.consensus.alert, true);
  assert.ok(warnCodes(chorus).includes('CONSENSUS_TOO_HIGH'));
  assert.match(chorus.report, /防捧杀/);

  const spread = evaluateRoundtable(five([95, 70, 88, 76, 90]), OPTS);
  assert.equal(spread.consensus.alert, false);
  assert.ok(!warnCodes(spread).includes('CONSENSUS_TOO_HIGH'));

  // 极差小但结论不全同 → 不触发捧杀警报
  const split = evaluateRoundtable(five([82, 83, 81, 84, 80], {
    'VIEWER-03': { conclusion: 'REVISE' },
  }), OPTS);
  assert.equal(split.consensus.alert, false);
});

test('少数意见保留：异见席完整留痕不被平均吞掉', () => {
  const r = evaluateRoundtable(five([90, 88, 86, 84, 45]), OPTS);
  assert.equal(r.ok, true, r.report);
  assert.equal(r.minorityOpinions.length, 1);
  const m = r.minorityOpinions[0];
  assert.equal(m.seatId, 'VIEWER-03');
  assert.equal(m.conclusion, 'STOP');
  assert.ok(m.dropoutPoint.length > 0);
  assert.equal(m.suggestions.length, 3);
  assert.match(r.report, /少数意见/);
});

test('B 级继续无签收 error；有用户签收放行且等级不变', () => {
  const reviews = five([68, 66, 64, 62, 60]);
  const unsigned = evaluateRoundtable(reviews, { ...OPTS, proposedDecision: 'continue' });
  assert.equal(unsigned.grade, 'B');
  assert.equal(unsigned.riskAcceptanceRequired, true);
  assert.ok(codes(unsigned).includes('RISK_ACCEPTANCE_REQUIRED'));
  assert.equal(unsigned.ok, false);

  const signed = evaluateRoundtable(reviews, {
    ...OPTS,
    proposedDecision: '继续',
    riskAcceptance: { type: USER_ACCEPTED_QUALITY_RISK, acceptedBy: 'user-ma', role: 'user', grade: 'B' },
  });
  assert.equal(signed.ok, true, signed.report);
  assert.equal(signed.grade, 'B'); // 签收不改等级
  assert.equal(signed.gradeUnchangedByRiskAcceptance, true);
  assert.equal(signed.decision, AWAITING_USER_DECISION);
  assert.match(signed.report, /USER_ACCEPTED_QUALITY_RISK/);
});

test('NOT_READY 继续同样须签收；签收人非用户/评审者本人/旧等级签收均无效', () => {
  const reviews = five([50, 48, 45, 52, 40]);
  const base = { ...OPTS, proposedDecision: 'CONTINUE' };
  assert.ok(codes(evaluateRoundtable(reviews, base)).includes('RISK_ACCEPTANCE_REQUIRED'));

  const byAgent = evaluateRoundtable(reviews, {
    ...base,
    riskAcceptance: { type: USER_ACCEPTED_QUALITY_RISK, acceptedBy: 'agent-1', role: 'agent' },
  });
  assert.ok(codes(byAgent).includes('INVALID_RISK_ACCEPTANCE'));

  const byReviewer = evaluateRoundtable(reviews, {
    ...base,
    riskAcceptance: { type: USER_ACCEPTED_QUALITY_RISK, acceptedBy: 'reviewer-editor-01', role: 'user' },
  });
  assert.ok(codes(byReviewer).includes('INVALID_RISK_ACCEPTANCE'));

  const staleGrade = evaluateRoundtable(reviews, {
    ...base,
    riskAcceptance: { type: USER_ACCEPTED_QUALITY_RISK, acceptedBy: 'user-ma', role: 'user', grade: 'B' },
  });
  assert.ok(codes(staleGrade).includes('INVALID_RISK_ACCEPTANCE'));

  const signed = evaluateRoundtable(reviews, {
    ...base,
    riskAcceptance: { type: USER_ACCEPTED_QUALITY_RISK, acceptedBy: 'user-ma', role: 'user' },
  });
  assert.equal(signed.ok, true, signed.report);
  assert.equal(signed.grade, 'NOT_READY');
});

test('A/S 级继续不强求签收；圆桌试图替用户拍板 error', () => {
  const a = evaluateRoundtable(five(), { ...OPTS, proposedDecision: 'continue' });
  assert.equal(a.riskAcceptanceRequired, false);
  assert.equal(a.ok, true, a.report);

  const usurp = evaluateRoundtable(five(), { ...OPTS, finalDecision: 'APPROVED' });
  assert.ok(codes(usurp).includes('DECISION_MUST_AWAIT_USER'));
  assert.equal(usurp.decision, AWAITING_USER_DECISION);
});

test('同一评审者占多席 warning 提示独立性存疑', () => {
  const reviews = five([80, 82, 84, 86, 88]);
  reviews[1] = { ...reviews[1], reviewerId: reviews[0].reviewerId };
  const r = evaluateRoundtable(reviews, OPTS);
  assert.ok(warnCodes(r).includes('SAME_REVIEWER_MULTIPLE_SEATS'));
});

const trimItems = () => ([
  { id: 't1', action: 'delete', locator: '第2场/镜3', speaker: '贺平生', original: '其实我早就知道这件事的来龙去脉了。', reason: '与前镜信息重复，拖慢节奏' },
  { id: 't2', action: 'merge', locator: '第2场/镜4-5', speaker: '张老大', original: '你听我说。你先别走。', proposed: '你听我说，先别走。', reason: '两短句合并省一镜' },
  { id: 't3', action: 'rewrite', locator: '第3场/镜1', speaker: '贺平生', original: '我对于此事感到非常愤怒。', proposed: '这口气，我咽不下。', reason: '书面腔改口语' },
]);

test('台词精简确认单：生成待确认清单，中文报告逐条列明', () => {
  const c = buildTrimConfirmation(trimItems(), { subjectId: 'ep01' });
  assert.equal(c.ok, true, c.report);
  assert.equal(c.status, 'AWAITING_USER_CONFIRMATION');
  assert.equal(c.decision, AWAITING_USER_DECISION);
  assert.deepEqual(c.items.map((i) => i.status), ['pending', 'pending', 'pending']);
  assert.match(c.report, /待用户确认/);
  assert.match(formatTrimConfirmation(c), /拟改为/);
});

test('确认单条目校验：动作非法/缺定位/缺理由/删带拟改/合并缺拟改 error', () => {
  const bad = buildTrimConfirmation([
    { id: 'x1', action: 'keep', locator: '镜1', original: 'a', reason: 'r' },
    { id: 'x2', action: 'delete', original: 'a', reason: 'r' },
    { id: 'x3', action: 'delete', locator: '镜1', original: 'a', proposed: 'b', reason: 'r' },
    { id: 'x4', action: 'merge', locator: '镜1', original: 'a', reason: 'r' },
    { id: 'x5', action: 'rewrite', locator: '镜1', original: 'a', proposed: 'b' },
  ]);
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.length >= 5);
  assert.ok(bad.errors.every((e) => e.code === 'INVALID_TRIM_ITEM'));
});

test('未确认就落地删/合并/改写 error；用户确认后才放行', () => {
  const c = buildTrimConfirmation(trimItems());
  const unconfirmed = validateTrimApplication(c, { appliedItemIds: ['t1', 't2'] });
  assert.equal(unconfirmed.ok, false);
  assert.deepEqual(unconfirmed.blockedItemIds, ['t1', 't2']);
  assert.ok(unconfirmed.errors.every((e) => e.code === 'TRIM_NOT_USER_CONFIRMED'));

  const confirmed = confirmTrimItems(c, {
    confirmedBy: 'user-ma', role: 'user', confirmedItemIds: ['t1', 't2', 't3'],
  });
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.confirmation.status, 'USER_CONFIRMED');
  assert.equal(c.status, 'AWAITING_USER_CONFIRMATION'); // 原单不变

  const applied = validateTrimApplication(confirmed.confirmation, {
    applied: [
      { itemId: 't1', action: 'delete' },
      { itemId: 't2', action: '合并' },
      { itemId: 't3', action: 'rewrite' },
    ],
  });
  assert.equal(applied.ok, true, applied.report);
  assert.deepEqual(applied.allowedItemIds, ['t1', 't2', 't3']);
});

test('部分确认只放行已确认条目；代确认/确认未列单条目 error', () => {
  const c = buildTrimConfirmation(trimItems());
  const partial = confirmTrimItems(c, {
    confirmedBy: 'user-ma', role: 'user', confirmedItemIds: ['t1'],
  });
  assert.equal(partial.confirmation.status, 'PARTIALLY_CONFIRMED');
  const applied = validateTrimApplication(partial.confirmation, { appliedItemIds: ['t1', 't3'] });
  assert.deepEqual(applied.allowedItemIds, ['t1']);
  assert.deepEqual(applied.blockedItemIds, ['t3']);

  const byAgent = confirmTrimItems(c, {
    confirmedBy: 'agent-1', role: 'agent', confirmedItemIds: ['t1'],
  });
  assert.equal(byAgent.ok, false);
  assert.ok(byAgent.errors.some((e) => e.code === 'TRIM_CONFIRMATION_USER_ONLY'));

  const unlisted = confirmTrimItems(c, {
    confirmedBy: 'user-ma', role: 'user', confirmedItemIds: ['nope'],
  });
  assert.ok(unlisted.errors.some((e) => e.code === 'TRIM_ITEM_NOT_LISTED'));
});

test('未列单直接改台词 error；落地动作与确认单不一致 error', () => {
  const c = buildTrimConfirmation(trimItems());
  const confirmed = confirmTrimItems(c, {
    confirmedBy: 'user-ma', role: 'user', confirmedItemIds: ['t1', 't2', 't3'],
  }).confirmation;

  const unlisted = validateTrimApplication(confirmed, { appliedItemIds: ['t99'] });
  assert.ok(unlisted.errors.some((e) => e.code === 'TRIM_ITEM_NOT_LISTED'));

  const mismatch = validateTrimApplication(confirmed, {
    applied: [{ itemId: 't1', action: 'rewrite' }],
  });
  assert.ok(mismatch.errors.some((e) => e.code === 'TRIM_ACTION_MISMATCH'));
  assert.deepEqual(mismatch.blockedItemIds, ['t1']);
});

test('精修盲审：一次授权一版一轮，消费后超轮 error', () => {
  const auth = createBlindReviewAuthorization({
    versionId: 'script-v3', authorizedBy: 'user-ma', role: 'user',
  });
  assert.equal(auth.ok, true);
  assert.equal(auth.authorization.authorizedRounds, 1);

  const first = validateBlindReviewRound(auth.authorization, {
    versionId: 'script-v3', round: 1, reviewerId: 'blind-1', authorId: 'author-1',
  });
  assert.equal(first.ok, true, first.report);

  const consumed = consumeBlindReviewAuthorization(auth.authorization, { versionId: 'script-v3' });
  assert.equal(consumed.ok, true);
  assert.equal(consumed.authorization.usedRounds, 1);

  const second = validateBlindReviewRound(consumed.authorization, { versionId: 'script-v3' });
  assert.equal(second.ok, false);
  assert.ok(second.errors.some((e) => e.code === 'BLIND_REVIEW_ROUND_EXCEEDED'));

  const round2 = validateBlindReviewRound(auth.authorization, { versionId: 'script-v3', round: 2 });
  assert.ok(round2.errors.some((e) => e.code === 'BLIND_REVIEW_ROUND_EXCEEDED'));
});

test('精修盲审：无授权/换版/非用户授权/自审 error', () => {
  assert.ok(validateBlindReviewRound(null, { versionId: 'v1' })
    .errors.some((e) => e.code === 'BLIND_REVIEW_NOT_AUTHORIZED'));

  const auth = createBlindReviewAuthorization({
    versionId: 'script-v3', authorizedBy: 'user-ma', role: 'user',
  }).authorization;
  assert.ok(validateBlindReviewRound(auth, { versionId: 'script-v4' })
    .errors.some((e) => e.code === 'BLIND_REVIEW_VERSION_MISMATCH'));
  assert.ok(validateBlindReviewRound(auth, {
    versionId: 'script-v3', reviewerId: 'author-1', authorId: 'author-1',
  }).errors.some((e) => e.code === 'SELF_REVIEW_BLOCKED'));

  const byAgent = createBlindReviewAuthorization({
    versionId: 'script-v3', authorizedBy: 'agent-1', role: 'agent',
  });
  assert.equal(byAgent.ok, false);
  assert.ok(byAgent.errors.some((e) => e.code === 'BLIND_REVIEW_AUTHORIZATION_USER_ONLY'));
});

test('确定性：同输入两次评估结果一致', () => {
  const a = evaluateRoundtable(five(), OPTS);
  const b = evaluateRoundtable(five(), OPTS);
  assert.deepEqual(a, b);
});
