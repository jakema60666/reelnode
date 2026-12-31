import test from 'node:test';
import assert from 'node:assert/strict';

import {
  HOOK_DEBT_STATUSES,
  FIELD_P2_ERROR_CODES,
  STAGE_CONTRACTS,
  STAGE_IDS,
  STAGE_STATUSES,
  STAGE_TRANSITIONS,
  archiveStage,
  canEnterStage,
  carryOverLedger,
  createContinuityLedger,
  createPipelineState,
  diffStateSnapshots,
  isPlaceholderText,
  lockStage,
  markUpstreamChanged,
  normalizeIdKey,
  parseEpisodeNumber,
  revalidateStage,
  transitionStage,
  unlockStage,
  updateStageContent,
  validateBatchAgainstLedger,
  validateBatchChain,
  validateBatchContract,
  validateFieldP2,
  validatePipelineState,
} from '../src/core/fieldP2StateLedger.js';

const codes = (r) => r.errors.map((e) => e.code);
const warnCodes = (r) => r.warnings.map((w) => w.code);

const lockCtx = (stageId, over = {}) => ({
  artifacts: [...STAGE_CONTRACTS[stageId].requiredArtifacts],
  checklistPassed: true,
  contentHash: `hash-${stageId}-v1`,
  ...over,
});

/** 依次把 stages 全部锁定，返回最终 state。 */
const lockAll = (stageIds = STAGE_IDS) => {
  let state = createPipelineState('proj-1');
  for (const stageId of stageIds) {
    const updated = updateStageContent(state, stageId, { contentHash: `hash-${stageId}-v1` });
    assert.equal(updated.ok, true, updated.report);
    const locked = lockStage(updated.state, stageId, lockCtx(stageId));
    assert.equal(locked.ok, true, locked.report);
    state = locked.state;
  }
  return state;
};

const exitState1 = {
  characters: { linYao: { injury: '左臂骨折', location: '当铺后院' } },
  props: { ledgerBook: '林遥持有' },
  timeline: 'D03-night',
  secrets: ['账本夹层有印章'],
};
const batch1 = (over = {}) => ({
  batchId: 'BATCH-001',
  episodeStart: 1,
  episodeEnd: 5,
  entryState: { characters: { linYao: { injury: '完好', location: '城门口' } }, timeline: 'D01-morning' },
  changes: [{ scope: 'characters', key: 'linYao.injury', summary: '第3集冲突中左臂骨折' }],
  exitState: structuredClone(exitState1),
  hookDebtsPlanted: [
    { id: 'HK-001', plantedEpisode: 1, promise: '账本夹层印章是谁的', dueEpisode: 8 },
    { id: 'HK-002', plantedEpisode: 2, promise: '退婚帖为何提前送到', dueEpisode: 3 },
  ],
  resolvedHooks: [{ id: 'HK-002', episode: 3 }],
  nextBatchFirstAction: '林遥带伤夜探当铺账房',
  ...over,
});
const batch2 = (over = {}) => ({
  batchId: 'BATCH-002',
  episodeStart: 6,
  episodeEnd: 10,
  entryState: structuredClone(exitState1),
  changes: [{ scope: 'secrets', key: 'seal', summary: '第8集揭晓印章归属' }],
  exitState: { ...structuredClone(exitState1), timeline: 'D06-night', secrets: [] },
  hookDebts: [
    { id: 'HK-001', plantedEpisode: 1, promise: '账本夹层印章是谁的', dueEpisode: 8 },
  ],
  hookDebtsPlanted: [
    { id: 'HK-003', plantedEpisode: 9, promise: '当铺东家真实身份', dueEpisode: 14 },
  ],
  resolvedHooks: [{ id: 'HK-001', episode: 8 }],
  nextBatchFirstAction: '东家现身对质',
  ...over,
});

// ---------------------------------------------------------- 常量与合同
test('六阶段顺序/四态/合同 requires 为全部上游，跃迁表封死 ARCHIVED', () => {
  assert.deepEqual([...STAGE_IDS], ['SOURCE', 'IP', 'BIBLE', 'EPISODE_PLAN', 'SCRIPT', 'STORYBOARD']);
  assert.deepEqual([...STAGE_STATUSES], ['DRAFT', 'LOCKED', 'STALE', 'ARCHIVED']);
  assert.deepEqual([...HOOK_DEBT_STATUSES], ['OPEN', 'PARTIAL', 'PAID', 'CLOSED', 'BROKEN']);
  assert.deepEqual([...STAGE_CONTRACTS.SCRIPT.requires], ['SOURCE', 'IP', 'BIBLE', 'EPISODE_PLAN']);
  assert.ok(STAGE_CONTRACTS.BIBLE.requiredArtifacts.includes('WORLD_ANCHOR_CARD'));
  assert.ok(STAGE_CONTRACTS.BIBLE.requiredArtifacts.includes('CHARACTER_ANCHOR_CARD'));
  for (const id of STAGE_IDS) {
    assert.ok(STAGE_CONTRACTS[id].entryCondition.length > 0);
    assert.ok(STAGE_CONTRACTS[id].checkKeys.length >= 3);
    assert.ok(STAGE_CONTRACTS[id].lockGate.length > 0);
  }
  assert.deepEqual([...STAGE_TRANSITIONS.ARCHIVED], []);
  assert.equal(FIELD_P2_ERROR_CODES.CROSS_BATCH_STATE_DRIFT, 'CROSS_BATCH_STATE_DRIFT');
});

test('进入条件：SOURCE 可进，IP 在 SOURCE 未锁时被阻断并列 blockers', () => {
  const state = createPipelineState('p');
  assert.equal(canEnterStage(state, 'SOURCE').canEnter, true);
  const ip = canEnterStage(state, 'IP');
  assert.equal(ip.canEnter, false);
  assert.deepEqual(ip.blockers, [{ stageId: 'SOURCE', status: 'DRAFT' }]);
  assert.ok(codes(canEnterStage(state, 'NOPE')).includes('UNKNOWN_STAGE'));
});

// ---------------------------------------------------------- 锁定门禁
test('跳阶锁定 error：上游未锁就锁下游被 UPSTREAM_NOT_LOCKED 拦截', () => {
  const state = createPipelineState('p');
  const r = lockStage(state, 'SCRIPT', lockCtx('SCRIPT'));
  assert.equal(r.ok, false);
  assert.ok(codes(r).includes('UPSTREAM_NOT_LOCKED'));
  assert.equal(r.state.stages.SCRIPT.status, 'DRAFT');
});

test('锁定前置：产出不齐/校验未声明/failure_flags 非空各报一类 error', () => {
  const state = createPipelineState('p');
  const noArtifacts = lockStage(state, 'SOURCE', { checklistPassed: true });
  assert.ok(codes(noArtifacts).includes('MISSING_ARTIFACTS'));
  const noChecklist = lockStage(state, 'SOURCE', {
    artifacts: [...STAGE_CONTRACTS.SOURCE.requiredArtifacts],
  });
  assert.ok(codes(noChecklist).includes('CHECKLIST_INCOMPLETE'));
  const partialChecks = lockStage(state, 'SOURCE', {
    artifacts: [...STAGE_CONTRACTS.SOURCE.requiredArtifacts],
    checks: { sources_registered: 'PASS' },
  });
  assert.ok(codes(partialChecks).includes('CHECKLIST_INCOMPLETE'));
  const flagged = lockStage(state, 'SOURCE', lockCtx('SOURCE', { failureFlags: ['COVERAGE_GAP'] }));
  assert.ok(codes(flagged).includes('FAILURE_FLAGS_PRESENT'));
});

test('正常流：六阶段依次锁定，锚点快照记录上游版本，整链审计通过', () => {
  const state = lockAll();
  for (const id of STAGE_IDS) assert.equal(state.stages[id].status, 'LOCKED');
  assert.equal(state.stages.SCRIPT.upstreamSnapshot.BIBLE.revision, 1);
  assert.equal(state.stages.STORYBOARD.upstreamSnapshot.SCRIPT.contentHash, 'hash-SCRIPT-v1');
  const audit = validatePipelineState(state);
  assert.equal(audit.ok, true, audit.report);
  assert.equal(audit.summary.stageCounts.LOCKED, 6);
  assert.match(audit.report, /六阶段状态机报告/);
});

// ---------------------------------------------------------- STALE 传播
test('上游锁定后变更：本阶退回 DRAFT，下游已锁全标 STALE 并列受影响清单', () => {
  const state = lockAll();
  const r = markUpstreamChanged(state, 'BIBLE', { contentHash: 'hash-BIBLE-v2', note: '世界锚卡改年份' });
  assert.equal(r.ok, true, r.report);
  assert.equal(r.changed, true);
  assert.equal(r.state.stages.BIBLE.status, 'DRAFT');
  assert.equal(r.state.stages.BIBLE.revision, 2);
  assert.equal(r.state.stages.SOURCE.status, 'LOCKED');
  assert.equal(r.state.stages.IP.status, 'LOCKED');
  assert.deepEqual(r.summary.staleStages, ['EPISODE_PLAN', 'SCRIPT', 'STORYBOARD']);
  assert.deepEqual(r.affectedStages.map((a) => `${a.stageId}:${a.action}`), [
    'EPISODE_PLAN:MARKED_STALE', 'SCRIPT:MARKED_STALE', 'STORYBOARD:MARKED_STALE',
  ]);
  assert.equal(r.state.stages.SCRIPT.staleReasons[0].sourceStage, 'BIBLE');
  assert.match(r.report, /受影响下游/);
  // 入参不被原地修改
  assert.equal(state.stages.BIBLE.status, 'LOCKED');
  assert.equal(state.stages.SCRIPT.status, 'LOCKED');
});

test('hash 相同为 no-op 不传播；hash 不同即使 revision 未递增也判变更', () => {
  const state = lockAll();
  const noop = updateStageContent(state, 'IP', { contentHash: 'hash-IP-v1' });
  assert.equal(noop.changed, false);
  assert.ok(warnCodes(noop).includes('NO_OP_CHANGE'));
  assert.deepEqual(noop.summary.staleStages, []);
  const changed = updateStageContent(state, 'IP', { contentHash: 'hash-IP-v2' });
  assert.equal(changed.changed, true);
  assert.equal(changed.state.stages.IP.revision, 2);
  assert.ok(changed.summary.staleStages.includes('SCRIPT'));
});

test('revision 回退 error；keepLocked 换版保持锁定但下游仍 STALE', () => {
  const state = lockAll();
  const regress = updateStageContent(state, 'IP', { revision: 0, contentHash: 'x' });
  assert.equal(regress.ok, false);
  assert.ok(codes(regress).includes('REVISION_REGRESSION'));
  const kept = updateStageContent(state, 'IP', { contentHash: 'hash-IP-v2' }, { keepLocked: true });
  assert.equal(kept.ok, true, kept.report);
  assert.equal(kept.keptLocked, true);
  assert.equal(kept.state.stages.IP.status, 'LOCKED');
  assert.equal(kept.state.stages.IP.lockedRevision, 2);
  assert.deepEqual(kept.summary.staleStages, ['BIBLE', 'EPISODE_PLAN', 'SCRIPT', 'STORYBOARD']);
});

test('传播不因中间 DRAFT 断层停止；DRAFT 下游保持草稿只 warning', () => {
  let state = lockAll(['SOURCE', 'IP']);
  // 异常脏数据：SCRIPT 直接 LOCKED（绕过正常门禁构造）
  const dirty = structuredClone(state);
  dirty.stages.SCRIPT = { ...dirty.stages.SCRIPT, status: 'LOCKED', revision: 1 };
  const r = updateStageContent(dirty, 'SOURCE', { contentHash: 'hash-SOURCE-v2' });
  assert.equal(r.state.stages.IP.status, 'STALE');
  assert.equal(r.state.stages.BIBLE.status, 'DRAFT');
  assert.equal(r.state.stages.SCRIPT.status, 'STALE');
  assert.ok(warnCodes(r).includes('STALE_SKIPPED_DRAFT'));
  assert.ok(r.affectedStages.some((a) => a.stageId === 'BIBLE' && a.action === 'SKIPPED_DRAFT'));
});

test('已 STALE 下游追加根因且去重；ARCHIVED 下游不改只 warning', () => {
  let state = lockAll();
  state = archiveStage(state, 'STORYBOARD').state;
  const first = updateStageContent(state, 'BIBLE', { contentHash: 'hash-BIBLE-v2' });
  assert.equal(first.state.stages.STORYBOARD.status, 'ARCHIVED');
  assert.ok(warnCodes(first).includes('STALE_SKIPPED_ARCHIVED'));
  assert.equal(first.state.stages.SCRIPT.staleReasons.length, 1);
  // BIBLE 重锁后再改一次：SCRIPT 仍 STALE，根因追加第二条
  let s2 = lockStage(first.state, 'BIBLE', lockCtx('BIBLE', { contentHash: 'hash-BIBLE-v2' })).state;
  const second = updateStageContent(s2, 'BIBLE', { contentHash: 'hash-BIBLE-v3' });
  assert.equal(second.state.stages.SCRIPT.status, 'STALE');
  assert.equal(second.state.stages.SCRIPT.staleReasons.length, 2);
  assert.ok(second.affectedStages.some((a) => a.stageId === 'SCRIPT' && a.action === 'ALREADY_STALE'));
});

// ---------------------------------------------------------- 复核与归档
test('STALE 禁直锁；上游未重锁时复核被阻；逐阶复核只解本阶', () => {
  const state = lockAll();
  const changed = updateStageContent(state, 'BIBLE', { contentHash: 'hash-BIBLE-v2' }).state;
  const direct = lockStage(changed, 'EPISODE_PLAN', lockCtx('EPISODE_PLAN'));
  assert.ok(codes(direct).includes('STALE_REQUIRES_REVALIDATION'));
  const early = revalidateStage(changed, 'EPISODE_PLAN', lockCtx('EPISODE_PLAN'));
  assert.equal(early.ok, false);
  assert.ok(codes(early).includes('UPSTREAM_NOT_LOCKED'));
  const relocked = lockStage(changed, 'BIBLE', lockCtx('BIBLE', { contentHash: 'hash-BIBLE-v2' })).state;
  const revalidated = revalidateStage(relocked, 'EPISODE_PLAN', lockCtx('EPISODE_PLAN'));
  assert.equal(revalidated.ok, true, revalidated.report);
  assert.equal(revalidated.state.stages.EPISODE_PLAN.status, 'LOCKED');
  assert.equal(revalidated.state.stages.EPISODE_PLAN.upstreamSnapshot.BIBLE.revision, 2);
  assert.equal(revalidated.state.stages.SCRIPT.status, 'STALE');
  // DRAFT 走 revalidate 是非法跃迁；LOCKED 复核幂等
  assert.ok(codes(revalidateStage(createPipelineState('p'), 'SOURCE')).includes('INVALID_TRANSITION'));
  assert.equal(revalidateStage(lockAll(), 'SOURCE').ok, true);
});

test('归档：仅 LOCKED 可归档，归档后改/锁/解锁/跃迁全 error，下游可对归档上游锁定', () => {
  const draft = createPipelineState('p');
  assert.ok(codes(archiveStage(draft, 'SOURCE')).includes('INVALID_TRANSITION'));
  let state = lockAll(['SOURCE']);
  state = archiveStage(state, 'SOURCE', { at: '2026-12-27' }).state;
  assert.equal(state.stages.SOURCE.status, 'ARCHIVED');
  assert.ok(codes(updateStageContent(state, 'SOURCE', { contentHash: 'v2' })).includes('ARCHIVED_IMMUTABLE'));
  assert.ok(codes(lockStage(state, 'SOURCE', lockCtx('SOURCE'))).includes('ARCHIVED_IMMUTABLE'));
  assert.ok(codes(unlockStage(state, 'SOURCE')).includes('ARCHIVED_IMMUTABLE'));
  assert.ok(codes(transitionStage(state, 'SOURCE', 'DRAFT')).includes('ARCHIVED_IMMUTABLE'));
  const ip = lockStage(state, 'IP', lockCtx('IP'));
  assert.equal(ip.ok, true, ip.report);
});

test('解锁 LOCKED 传播 STALE；非法跃迁 DRAFT→STALE/ARCHIVED、STALE→LOCKED 未复核', () => {
  const state = lockAll();
  const unlocked = unlockStage(state, 'EPISODE_PLAN');
  assert.equal(unlocked.state.stages.EPISODE_PLAN.status, 'DRAFT');
  assert.deepEqual(unlocked.summary.staleStages, ['SCRIPT', 'STORYBOARD']);
  assert.ok(codes(unlockStage(createPipelineState('p'), 'SOURCE')).includes('INVALID_TRANSITION'));
  assert.ok(codes(transitionStage(createPipelineState('p'), 'SOURCE', 'STALE')).includes('INVALID_TRANSITION'));
  assert.ok(codes(transitionStage(createPipelineState('p'), 'SOURCE', 'ARCHIVED')).includes('INVALID_TRANSITION'));
  const staleState = updateStageContent(state, 'BIBLE', { contentHash: 'hash-BIBLE-v2' }).state;
  const relocked = lockStage(staleState, 'BIBLE', lockCtx('BIBLE', { contentHash: 'hash-BIBLE-v2' })).state;
  assert.ok(codes(transitionStage(relocked, 'EPISODE_PLAN', 'LOCKED', lockCtx('EPISODE_PLAN')))
    .includes('STALE_REQUIRES_REVALIDATION'));
  const viaTransition = transitionStage(relocked, 'EPISODE_PLAN', 'LOCKED',
    { ...lockCtx('EPISODE_PLAN'), revalidated: true });
  assert.equal(viaTransition.ok, true, viaTransition.report);
});

test('静态审计抓脏数据：锁定但上游未锁、锚点漂移未传播、未知/重复/非法状态', () => {
  const state = lockAll();
  const dirty = structuredClone(state);
  dirty.stages.BIBLE.status = 'DRAFT';
  const audit = validatePipelineState(dirty);
  assert.ok(codes(audit).includes('UPSTREAM_NOT_LOCKED'));

  const drift = structuredClone(state);
  drift.stages.BIBLE.revision = 9;
  assert.ok(codes(validatePipelineState(drift)).includes('STALE_NOT_PROPAGATED'));

  const arrayForm = {
    stages: [
      { stageId: 'SOURCE', status: 'LOCKED' },
      { stageId: 'SOURCE', status: 'DRAFT' },
      { stageId: 'WHAT', status: 'DRAFT' },
      { stageId: 'IP', status: 'FLYING' },
    ],
  };
  const r = validatePipelineState(arrayForm);
  assert.ok(codes(r).includes('DUPLICATE_STAGE'));
  assert.ok(codes(r).includes('UNKNOWN_STAGE'));
  assert.ok(codes(r).includes('INVALID_STATUS'));
});

// ---------------------------------------------------------- 规范化工具
test('集号解析/ID 规范化/占位词口径', () => {
  assert.equal(parseEpisodeNumber(3), 3);
  assert.equal(parseEpisodeNumber('EP001'), 1);
  assert.equal(parseEpisodeNumber('ep10'), 10);
  assert.equal(parseEpisodeNumber('第12集'), 12);
  assert.equal(parseEpisodeNumber('EP0'), null);
  assert.equal(parseEpisodeNumber('abc'), null);
  assert.equal(parseEpisodeNumber(1.5), null);
  assert.equal(normalizeIdKey(' ｈｋ－００１ '), 'HK-001');
  assert.notEqual(normalizeIdKey('HK_001'), normalizeIdKey('HK-001'));
  assert.equal(isPlaceholderText('TBD'), true);
  assert.equal(isPlaceholderText('待定'), true);
  assert.equal(isPlaceholderText('NOT_APPLICABLE'), true);
  assert.equal(isPlaceholderText('NOT_APPLICABLE', { allowNotApplicable: true }), false);
});

test('快照比对：键序/元字段/集合数组不误报，丢键与变值是 drift，新键是 extra', () => {
  const a = { characters: { lin: { injury: '左臂骨折' } }, secrets: ['a', 'b'], updatedAt: 't1' };
  const b = { secrets: ['b', 'a', 'a'], characters: { lin: { injury: ' 左臂骨折 ' } }, updatedAt: 't2' };
  assert.equal(diffStateSnapshots(a, b).equal, true);
  const missing = diffStateSnapshots(a, { secrets: ['a', 'b'] });
  assert.equal(missing.driftDiffs[0].kind, 'missing_in_entry');
  assert.equal(missing.driftDiffs[0].path, 'characters');
  const extra = diffStateSnapshots({ x: 1 }, { x: 1, newChar: { name: '东家' } });
  assert.equal(extra.driftDiffs.length, 0);
  assert.equal(extra.extraDiffs[0].kind, 'extra_in_entry');
  // 语义不模糊：已/未、数字差异必须判不等
  assert.equal(diffStateSnapshots({ s: '已拿到账本' }, { s: '未拿到账本' }).equal, false);
  assert.equal(diffStateSnapshots({ s: '剩3天' }, { s: '剩2天' }).equal, false);
});

// ---------------------------------------------------------- 批次合同
test('批次合同正常流通过，同批埋设同批回收合法', () => {
  const r = validateBatchContract(batch1());
  assert.equal(r.ok, true, r.report);
  assert.equal(r.batch.batchId, 'BATCH-001');
  assert.match(r.report, /批次合同/);
});

test('必填校验：缺入口/出口/变化/钩子字段/batchId 各 error，空变化与无钩子 warning', () => {
  const r = validateBatchContract({ episodeStart: 1, episodeEnd: 3 });
  const missing = r.errors.filter((e) => e.code === 'MISSING_BATCH_FIELD').map((e) => e.path);
  assert.deepEqual(missing.sort(), ['batchId', 'changes', 'entryState', 'exitState', 'hookDebts']);
  const empty = validateBatchContract(batch1({ changes: [], hookDebtsPlanted: [], resolvedHooks: [] }));
  assert.ok(warnCodes(empty).includes('EMPTY_CHANGES'));
  assert.ok(warnCodes(empty).includes('NO_HOOK_DEBTS'));
});

test('下批第一动作缺失/占位 warning；终局批 NOT_APPLICABLE 不报', () => {
  assert.ok(warnCodes(validateBatchContract(batch1({ nextBatchFirstAction: '' })))
    .includes('MISSING_NEXT_BATCH_FIRST_ACTION'));
  assert.ok(warnCodes(validateBatchContract(batch1({ nextBatchFirstAction: '待定' })))
    .includes('MISSING_NEXT_BATCH_FIRST_ACTION'));
  const final = validateBatchContract(batch1({
    isFinalBatch: true, nextBatchFirstAction: 'NOT_APPLICABLE',
  }));
  assert.ok(!warnCodes(final).includes('MISSING_NEXT_BATCH_FIRST_ACTION'));
});

test('集数范围非法 error，超 8 集 warning，EP 格式集号可解析', () => {
  assert.ok(codes(validateBatchContract(batch1({ episodeStart: 5, episodeEnd: 2 })))
    .includes('INVALID_EPISODE_RANGE'));
  assert.ok(warnCodes(validateBatchContract(batch1({ episodeEnd: 12 }))).includes('BATCH_SIZE_LARGE'));
  const epForm = validateBatchContract(batch1({ episodeStart: 'EP001', episodeEnd: '第5集' }));
  assert.equal(epForm.batch.episodeStart, 1);
  assert.equal(epForm.batch.episodeEnd, 5);
});

test('钩子债务字段校验：到期早于埋设/缺承诺/BROKEN/非法集号/批内重复 id', () => {
  const bad = (debt) => validateBatchContract(batch1({ hookDebtsPlanted: [debt], resolvedHooks: [] }));
  assert.ok(codes(bad({ id: 'HK-1', plantedEpisode: 4, promise: 'x', dueEpisode: 2 }))
    .includes('HOOK_DUE_BEFORE_PLANTED'));
  assert.ok(codes(bad({ id: 'HK-1', plantedEpisode: 1, promise: 'TBD', dueEpisode: 9 }))
    .includes('HOOK_DEBT_INVALID'));
  assert.ok(codes(bad({ id: 'HK-1', plantedEpisode: 1, promise: 'x', dueEpisode: 9, status: 'BROKEN' }))
    .includes('HOOK_DEBT_BROKEN'));
  assert.ok(codes(bad({ id: 'HK-1', plantedEpisode: 'x', promise: 'x', dueEpisode: 9 }))
    .includes('INVALID_EPISODE_NUMBER'));
  const dup = validateBatchContract(batch1({
    hookDebtsPlanted: [
      { id: 'HK-001', plantedEpisode: 1, promise: 'a', dueEpisode: 9 },
      { id: 'ｈｋ－００１', plantedEpisode: 2, promise: 'b', dueEpisode: 9 },
    ],
    resolvedHooks: [],
  }));
  assert.ok(codes(dup).includes('HOOK_DEBT_DUPLICATE_ID'));
});

test('到期未收 error；PARTIAL 附顺延理由降 warning；回收集早于埋设 error', () => {
  const overdue = validateBatchContract(batch1({ resolvedHooks: [] }));
  assert.ok(codes(overdue).includes('HOOK_DEBT_OVERDUE'));
  const partial = validateBatchContract(batch1({
    hookDebtsPlanted: [
      { id: 'HK-002', plantedEpisode: 2, promise: '退婚帖为何提前送到', dueEpisode: 3, status: 'PARTIAL', extensionReason: '第3集只揭一半，最终支付顺延' },
    ],
    resolvedHooks: [],
  }));
  assert.equal(partial.ok, true, partial.report);
  assert.ok(warnCodes(partial).includes('HOOK_PARTIAL_EXTENDED'));
  const early = validateBatchContract(batch1({ resolvedHooks: [{ id: 'HK-002', episode: 1 }] }));
  assert.ok(codes(early).includes('HOOK_RESOLVED_BEFORE_PLANTED'));
});

test('长线钩子连续 8 集无提醒 warning', () => {
  const r = validateBatchContract({
    batchId: 'B1', episodeStart: 1, episodeEnd: 9,
    entryState: { t: 'a' }, changes: [{ summary: 'x' }], exitState: { t: 'b' },
    hookDebtsPlanted: [{ id: 'HK-L', plantedEpisode: 1, promise: '长线', dueEpisode: 20 }],
    nextBatchFirstAction: '继续',
  });
  assert.ok(warnCodes(r).includes('HOOK_REMINDER_OVERDUE'));
});

// ---------------------------------------------------------- 跨批账本
test('结转正常流：未结留 active、已回收归档、seen 保留、出口与第一动作入账', () => {
  const r = carryOverLedger(null, batch1());
  assert.equal(r.ok, true, r.report);
  assert.equal(r.carried, true);
  assert.deepEqual(r.ledger.activeHookDebts.map((d) => d.id), ['HK-001']);
  assert.deepEqual(r.ledger.resolvedHookDebts.map((d) => d.id), ['HK-002']);
  assert.deepEqual([...r.ledger.seenHookIds].sort(), ['HK-001', 'HK-002']);
  assert.equal(r.ledger.lastBatchId, 'BATCH-001');
  assert.equal(r.ledger.lastEpisodeEnd, 5);
  assert.deepEqual(r.ledger.currentState, exitState1);
  assert.equal(r.ledger.expectedFirstAction, '林遥带伤夜探当铺账房');
  assert.equal(r.ledger.batchHistory.length, 1);
});

test('第二批重声明结转债务（同埋设/承诺）合法，回收后账本推进', () => {
  const ledger1 = carryOverLedger(null, batch1()).ledger;
  const check = validateBatchAgainstLedger(ledger1, batch2());
  assert.equal(check.ok, true, check.report);
  const r = carryOverLedger(ledger1, batch2());
  assert.equal(r.ok, true, r.report);
  assert.deepEqual(r.ledger.activeHookDebts.map((d) => d.id), ['HK-003']);
  assert.deepEqual(r.ledger.resolvedHookDebts.map((d) => d.id).sort(), ['HK-001', 'HK-002']);
  assert.equal(r.ledger.lastEpisodeEnd, 10);
  // 入参账本不被修改
  assert.equal(ledger1.activeHookDebts.length, 1);
  assert.equal(ledger1.lastBatchId, 'BATCH-001');
});

test('跨批漂移 error 带路径；入口新增键只 warning 不拦截', () => {
  const ledger1 = carryOverLedger(null, batch1()).ledger;
  const drifted = batch2();
  drifted.entryState.characters.linYao.injury = '完好';
  const r = validateBatchAgainstLedger(ledger1, drifted);
  assert.equal(r.ok, false);
  const drift = r.errors.find((e) => e.code === 'CROSS_BATCH_STATE_DRIFT');
  assert.equal(drift.path, 'entryState.characters.linYao.injury');
  const lost = batch2();
  delete lost.entryState.props;
  assert.ok(codes(validateBatchAgainstLedger(ledger1, lost)).includes('CROSS_BATCH_STATE_DRIFT'));
  const added = batch2();
  added.entryState.characters.dongJia = { location: '当铺' };
  const okAdded = validateBatchAgainstLedger(ledger1, added);
  assert.equal(okAdded.ok, true, okAdded.report);
  assert.ok(warnCodes(okAdded).includes('NEW_ENTRY_KEY'));
});

test('凭空回收/已回收再回收/重复埋设/同 id 换钩/账本外历史债务各 error', () => {
  const ledger1 = carryOverLedger(null, batch1()).ledger;
  const phantom = validateBatchAgainstLedger(ledger1,
    batch2({ resolvedHooks: [{ id: 'HK-999', episode: 7 }] }));
  assert.ok(codes(phantom).includes('HOOK_DEBT_PHANTOM_RESOLVE'));
  const again = validateBatchAgainstLedger(ledger1,
    batch2({ resolvedHooks: [{ id: 'HK-002', episode: 7 }] }));
  assert.ok(codes(again).includes('HOOK_DEBT_ALREADY_RESOLVED'));
  const replant = validateBatchAgainstLedger(ledger1, batch2({
    hookDebtsPlanted: [{ id: 'HK-002', plantedEpisode: 9, promise: '换个问题', dueEpisode: 12 }],
  }));
  assert.ok(codes(replant).includes('HOOK_DEBT_DUPLICATE_ID'));
  const swapped = validateBatchAgainstLedger(ledger1, batch2({
    hookDebts: [{ id: 'HK-001', plantedEpisode: 1, promise: '完全不同的承诺', dueEpisode: 8 }],
  }));
  assert.ok(codes(swapped).includes('HOOK_DEBT_DUPLICATE_ID'));
  const gap = validateBatchAgainstLedger(ledger1, batch2({
    hookDebts: [
      { id: 'HK-001', plantedEpisode: 1, promise: '账本夹层印章是谁的', dueEpisode: 8 },
      { id: 'HK-777', plantedEpisode: 3, promise: '账本里没有的历史钩子', dueEpisode: 12 },
    ],
  }));
  assert.ok(codes(gap).includes('BATCH_CONTEXT_GAP'));
  // 首批凭空回收同样拦截
  assert.ok(codes(validateBatchAgainstLedger(null,
    batch1({ resolvedHooks: [{ id: 'HK-404', episode: 3 }] })))
    .includes('HOOK_DEBT_PHANTOM_RESOLVE'));
});

test('账本未结债务本批到期未收 error（即使本批未重声明）；集数重叠 error 跳批 warning', () => {
  const ledger1 = carryOverLedger(null, batch1()).ledger;
  const forgotten = validateBatchAgainstLedger(ledger1, batch2({
    hookDebts: [], hookDebtsPlanted: [], resolvedHooks: [],
  }));
  assert.ok(codes(forgotten).includes('HOOK_DEBT_OVERDUE'));
  assert.deepEqual(forgotten.overdueHooks, ['HK-001']);
  const overlap = validateBatchAgainstLedger(ledger1, batch2({ episodeStart: 5 }));
  assert.ok(codes(overlap).includes('EPISODE_RANGE_OVERLAP'));
  const skipped = validateBatchAgainstLedger(ledger1, batch2({ episodeStart: 8, episodeEnd: 12 }));
  assert.ok(warnCodes(skipped).includes('EPISODE_RANGE_GAP'));
});

test('结转拒绝带病：硬 error 时账本原样返回，force 才结转并保留 errors', () => {
  const ledger1 = carryOverLedger(null, batch1()).ledger;
  const bad = batch2({ resolvedHooks: [{ id: 'HK-999', episode: 7 }] });
  const refused = carryOverLedger(ledger1, bad);
  assert.equal(refused.ok, false);
  assert.equal(refused.carried, false);
  assert.equal(refused.ledger.lastBatchId, 'BATCH-001');
  const forced = carryOverLedger(ledger1, bad, { force: true });
  assert.equal(forced.carried, true);
  assert.equal(forced.forced, true);
  assert.ok(codes(forced).includes('HOOK_DEBT_PHANTOM_RESOLVE'));
  assert.equal(forced.ledger.lastBatchId, 'BATCH-002');
});

test('批次链整链校验：两批通过得终账本，漂移批被收集定位', () => {
  const chain = validateBatchChain([batch1(), batch2()]);
  assert.equal(chain.ok, true, chain.report);
  assert.equal(chain.summary.batchCount, 2);
  assert.equal(chain.ledger.lastBatchId, 'BATCH-002');
  const drifted = batch2();
  drifted.entryState.timeline = 'D99';
  const badChain = validateBatchChain([batch1(), drifted]);
  assert.equal(badChain.ok, false);
  assert.ok(badChain.errors.some((e) => e.code === 'CROSS_BATCH_STATE_DRIFT' && e.batchIndex === 1));
  assert.ok(codes(validateBatchChain('nope')).includes('INVALID_INPUT'));
});

// ---------------------------------------------------------- 聚合
test('聚合 validateFieldP2：状态机+批次链一并校验，中文报告与 summary 对齐', () => {
  const r = validateFieldP2({ pipelineState: lockAll(), batches: [batch1(), batch2()] });
  assert.equal(r.ok, true, r.report);
  assert.equal(r.summary.errorCount, 0);
  assert.equal(r.summary.batchCount, 2);
  assert.deepEqual(r.summary.staleStages, []);
  assert.match(r.report, /聚合结论：通过/);
  const single = validateFieldP2({ batch: batch1() });
  assert.equal(single.ok, true, single.report);
  const empty = validateFieldP2({});
  assert.equal(empty.ok, true);
  assert.equal(empty.warnings.length, 1);
  const stale = validateFieldP2({
    pipelineState: updateStageContent(lockAll(), 'IP', { contentHash: 'hash-IP-v2' }).state,
  });
  assert.ok(stale.summary.staleStages.includes('SCRIPT'));
});

test('空账本工厂与冻结结果：返回值不可变', () => {
  const ledger = createContinuityLedger('proj-9');
  assert.equal(ledger.projectId, 'proj-9');
  assert.deepEqual(ledger.activeHookDebts, []);
  const r = validateBatchContract(batch1());
  assert.equal(Object.isFrozen(r), true);
  assert.equal(Object.isFrozen(r.errors), true);
  const p = validatePipelineState(lockAll());
  assert.equal(Object.isFrozen(p.state), true);
  assert.equal(Object.isFrozen(p.state.stages.SOURCE), true);
});
