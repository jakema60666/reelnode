import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BRIDGE_ESCALATION_SCHEMA_VERSION,
  FAILURE_ESCALATION_THRESHOLD,
  BridgeEscalationError,
  normalizeDiagnosisCategory,
  countFailures,
  decideBridgeEscalation,
  allocateAnchorChildIds,
  allocateBridgeShotIds,
  buildEscalationPlan,
  approveEscalationPlan,
  rejectEscalationPlan,
  formatEscalationReport,
} from '../src/core/bridgeShotEscalation.js';

import {
  SEED_BIAS_FILTER_SCHEMA_VERSION,
  ATTRIBUTION_AXES,
  normalizeAttributionAxis,
  normalizeAttribution,
  classifySeedBias,
  filterSeedBias,
  formatSeedBiasReport,
} from '../src/core/seedBiasFilter.js';

// ---------- 升级判定：失败 >= 2 或 script_beat / motion_lock ----------

test('r119: schema versions and threshold are pinned', () => {
  assert.equal(BRIDGE_ESCALATION_SCHEMA_VERSION, '1.0.0');
  assert.equal(SEED_BIAS_FILTER_SCHEMA_VERSION, '1.0.0');
  assert.equal(FAILURE_ESCALATION_THRESHOLD, 2);
});

test('r119: first failure with prompt diagnosis stays retry_fix, no approval', () => {
  const d = decideBridgeEscalation({ failureCount: 1, category: 'prompt' });
  assert.equal(d.escalate, false);
  assert.equal(d.action, 'retry_fix');
  assert.equal(d.requiresUserApproval, false);
  assert.ok(d.reasonCodes.includes('BELOW_THRESHOLD'));
});

test('r119: zero failures and no diagnosis does not escalate', () => {
  const d = decideBridgeEscalation({});
  assert.equal(d.escalate, false);
  assert.equal(d.failureCount, 0);
  assert.equal(d.action, 'retry_fix');
});

test('r119: failure count >= 2 escalates to insert_bridge_shot by default', () => {
  const d = decideBridgeEscalation({ failureCount: 2, category: 'prompt' });
  assert.equal(d.escalate, true);
  assert.equal(d.action, 'insert_bridge_shot');
  assert.equal(d.requiresUserApproval, true);
  assert.ok(d.reasonCodes.includes('FAILURE_THRESHOLD_REACHED'));
});

test('r119: failure history length counts toward the threshold', () => {
  const d = decideBridgeEscalation({
    failures: [{ category: 'reference' }, { category: 'reference' }, { category: 'prompt' }],
  });
  assert.equal(d.failureCount, 3);
  assert.equal(d.escalate, true);
  assert.equal(d.action, 'insert_bridge_shot');
});

test('r119: failure count takes the max of explicit count and history (no undercount)', () => {
  assert.equal(countFailures({ failureCount: 1, failures: [{}, {}, {}] }), 3);
  assert.equal(countFailures({ failureCount: 5, failures: [{}] }), 5);
  assert.equal(countFailures({ failureCount: -2 }), 0);
  assert.equal(countFailures({ failureCount: 'x' }), 0);
});

test('r119: script_beat escalates to revise_beat even on first failure', () => {
  const d = decideBridgeEscalation({ failureCount: 1, category: 'script_beat' });
  assert.equal(d.escalate, true);
  assert.equal(d.action, 'revise_beat');
  assert.equal(d.requiresUserApproval, true);
  assert.ok(d.reasonCodes.includes('SCRIPT_BEAT_DIAGNOSIS'));
  assert.ok(!d.reasonCodes.includes('FAILURE_THRESHOLD_REACHED'));
});

test('r119: motion_lock escalates to insert_bridge_shot even on first failure', () => {
  const d = decideBridgeEscalation({ failureCount: 0, category: 'motion_lock' });
  assert.equal(d.escalate, true);
  assert.equal(d.action, 'insert_bridge_shot');
  assert.equal(d.requiresUserApproval, true);
  assert.ok(d.reasonCodes.includes('MOTION_LOCK_DIAGNOSIS'));
});

test('r119: script_beat in history wins over motion_lock (beat first)', () => {
  const d = decideBridgeEscalation({
    failures: [{ category: 'motion_lock' }, { category: 'script_beat' }],
  });
  assert.equal(d.action, 'revise_beat');
  assert.ok(d.reasonCodes.includes('SCRIPT_BEAT_DIAGNOSIS'));
  assert.ok(d.reasonCodes.includes('MOTION_LOCK_DIAGNOSIS'));
  assert.ok(d.reasonCodes.includes('FAILURE_THRESHOLD_REACHED'));
});

test('r119: category aliases normalize, unknown becomes other and does not escalate alone', () => {
  assert.equal(normalizeDiagnosisCategory('script-beat'), 'script_beat');
  assert.equal(normalizeDiagnosisCategory('节拍'), 'script_beat');
  assert.equal(normalizeDiagnosisCategory('motion-lock'), 'motion_lock');
  assert.equal(normalizeDiagnosisCategory('动作锁死'), 'motion_lock');
  assert.equal(normalizeDiagnosisCategory('whatever'), 'other');
  assert.equal(normalizeDiagnosisCategory(''), null);
  const d = decideBridgeEscalation({ failureCount: 1, category: 'whatever' });
  assert.equal(d.escalate, false);
});

// ---------- 锚点子 ID 无损分配 ----------

test('r119: bridge child ids hang under the anchor and preserve existing ids', () => {
  const existing = ['S01', 'S02', 'S03', 'S04'];
  const alloc = allocateBridgeShotIds({ anchorId: 'S03', existingIds: existing, count: 2 });
  assert.deepEqual(alloc.childIds, ['S03-b1', 'S03-b2']);
  assert.deepEqual(alloc.preservedExistingIds, existing);
  assert.equal(alloc.children[0].anchorId, 'S03');
  assert.ok(alloc.children[0].sortKey < alloc.children[1].sortKey);
});

test('r119: allocation continues after max existing seq and never reuses retired gaps', () => {
  const alloc = allocateBridgeShotIds({
    anchorId: 'S03',
    existingIds: ['S03', 'S03-b1', 'S03-b3', 'S04'],
    count: 2,
  });
  // b2 是已退役空号，不复用，避免与历史记录同名串账。
  assert.deepEqual(alloc.childIds, ['S03-b4', 'S03-b5']);
});

test('r119: bridge and beat_part seq spaces are independent', () => {
  const existing = ['S03', 'S03-b2', 'S03-p1'];
  assert.deepEqual(
    allocateAnchorChildIds({ anchorId: 'S03', kind: 'bridge', existingIds: existing }).childIds,
    ['S03-b3'],
  );
  assert.deepEqual(
    allocateAnchorChildIds({ anchorId: 'S03', kind: 'beat_part', existingIds: existing }).childIds,
    ['S03-p2'],
  );
});

test('r119: child ids of another anchor do not affect this anchor seq', () => {
  const alloc = allocateBridgeShotIds({
    anchorId: 'S03',
    existingIds: ['S03', 'S30-b9', 'S03x-b7'],
  });
  assert.deepEqual(alloc.childIds, ['S03-b1']);
});

test('r119: anchor ids with regex-special characters allocate safely', () => {
  const alloc = allocateBridgeShotIds({
    anchorId: 'EP1.S03+',
    existingIds: ['EP1.S03+', 'EP1.S03+-b2', 'EP1XS03+-b9'],
  });
  assert.deepEqual(alloc.childIds, ['EP1.S03+-b3']);
});

test('r119: invalid anchor / kind / count throw typed errors', () => {
  assert.throws(
    () => allocateBridgeShotIds({ anchorId: '  ' }),
    (e) => e instanceof BridgeEscalationError && e.code === 'ANCHOR_ID_INVALID',
  );
  assert.throws(
    () => allocateAnchorChildIds({ anchorId: 'S01', kind: 'nope' }),
    (e) => e.code === 'CHILD_KIND_INVALID',
  );
  assert.throws(
    () => allocateBridgeShotIds({ anchorId: 'S01', count: 0 }),
    (e) => e.code === 'CHILD_COUNT_INVALID',
  );
  assert.throws(
    () => allocateBridgeShotIds({ anchorId: 'S01', count: 1.5 }),
    (e) => e.code === 'CHILD_COUNT_INVALID',
  );
});

// ---------- 升级计划与 requiresUserApproval 批准门 ----------

test('r119: motion_lock plan inserts one bridge child and waits for user approval', () => {
  const plan = buildEscalationPlan({
    anchorId: 'S07',
    failureCount: 1,
    category: 'motion_lock',
    existingIds: ['S06', 'S07', 'S08'],
  });
  assert.equal(plan.action, 'insert_bridge_shot');
  assert.deepEqual(plan.childIds, ['S07-b1']);
  assert.equal(plan.requiresUserApproval, true);
  assert.equal(plan.status, 'pending_approval');
  assert.deepEqual(plan.preservedExistingIds, ['S06', 'S07', 'S08']);
  assert.ok(Object.isFrozen(plan));
  assert.ok(Object.isFrozen(plan.childIds));
});

test('r119: script_beat plan splits beat into two part children by default', () => {
  const plan = buildEscalationPlan({
    anchorId: 'S07',
    category: 'script_beat',
    existingIds: ['S07'],
  });
  assert.equal(plan.action, 'revise_beat');
  assert.deepEqual(plan.childIds, ['S07-p1', 'S07-p2']);
  assert.equal(plan.requiresUserApproval, true);
  assert.equal(plan.status, 'pending_approval');
});

test('r119: retry_fix plan allocates nothing and needs no approval', () => {
  const plan = buildEscalationPlan({
    anchorId: 'S07',
    failureCount: 1,
    category: 'prompt',
    existingIds: ['S07'],
  });
  assert.equal(plan.escalate, false);
  assert.deepEqual(plan.childIds, []);
  assert.equal(plan.requiresUserApproval, false);
  assert.equal(plan.status, 'no_approval_needed');
});

test('r119: only role=user can approve or reject; agent/system self-approval blocked', () => {
  const plan = buildEscalationPlan({ anchorId: 'S07', failureCount: 2, existingIds: ['S07'] });
  for (const actor of [{ role: 'agent' }, { role: 'system' }, { role: 'auto' }, null, undefined]) {
    assert.throws(
      () => approveEscalationPlan(plan, actor),
      (e) => e.code === 'APPROVER_NOT_USER',
    );
  }
  const approved = approveEscalationPlan(plan, { role: 'user', id: 'u1' });
  assert.equal(approved.status, 'approved');
  assert.deepEqual(approved.decidedBy, { role: 'user', id: 'u1' });
  assert.equal(plan.status, 'pending_approval', 'original plan is immutable');

  const rejected = rejectEscalationPlan(plan, { role: 'user' });
  assert.equal(rejected.status, 'rejected');
});

test('r119: approving a non-pending plan throws PLAN_NOT_APPROVABLE', () => {
  const plan = buildEscalationPlan({ anchorId: 'S07', failureCount: 1, category: 'prompt' });
  assert.throws(
    () => approveEscalationPlan(plan, { role: 'user' }),
    (e) => e.code === 'PLAN_NOT_APPROVABLE',
  );
  const escalated = buildEscalationPlan({ anchorId: 'S07', failureCount: 3 });
  const approved = approveEscalationPlan(escalated, { role: 'user' });
  assert.throws(
    () => approveEscalationPlan(approved, { role: 'user' }),
    (e) => e.code === 'PLAN_NOT_APPROVABLE',
  );
});

test('r119: escalation report names action, children and approval state', () => {
  const plan = buildEscalationPlan({
    anchorId: 'S07',
    category: 'motion_lock',
    existingIds: ['S07'],
  });
  const text = formatEscalationReport(plan);
  assert.ok(text.includes('S07'));
  assert.ok(text.includes('S07-b1'));
  assert.ok(text.includes('须用户批准'));
});

// ---------- 六轴归因与 seed 偏差过滤 ----------

test('r119: attribution axes are exactly the six named axes', () => {
  assert.deepEqual(ATTRIBUTION_AXES, [
    'prompt',
    'negative',
    'reference',
    'characterDna',
    'route',
    'seed',
  ]);
});

test('r119: axis aliases normalize to canonical names', () => {
  assert.equal(normalizeAttributionAxis('negative_prompt'), 'negative');
  assert.equal(normalizeAttributionAxis('character_dna'), 'characterDna');
  assert.equal(normalizeAttributionAxis('characterDna'), 'characterDna');
  assert.equal(normalizeAttributionAxis('ref'), 'reference');
  assert.equal(normalizeAttributionAxis('model_route'), 'route');
  assert.equal(normalizeAttributionAxis('seed'), 'seed');
  assert.equal(normalizeAttributionAxis('luck'), null);
});

test('r119: attribution weights normalize to sum 1 from array, object and string forms', () => {
  const fromArray = normalizeAttribution(['prompt', 'seed']);
  assert.deepEqual(fromArray.weights, { prompt: 0.5, seed: 0.5 });
  assert.equal(fromArray.seedWeight, 0.5);
  assert.equal(fromArray.axisCount, 2);

  const fromObject = normalizeAttribution({ prompt: 3, negative: 1 });
  assert.deepEqual(fromObject.weights, { prompt: 0.75, negative: 0.25 });
  assert.equal(fromObject.seedWeight, 0);

  const fromString = normalizeAttribution('route');
  assert.deepEqual(fromString.weights, { route: 1 });

  const withUnknown = normalizeAttribution(['prompt', 'luck']);
  assert.deepEqual(withUnknown.unknownAxes, ['luck']);
});

test('r119: pure-seed lesson is rejected as pseudo-experience', () => {
  const c = classifySeedBias({ lesson: 'seed 42 出图好', attribution: ['seed'], confidence: 0.9 });
  assert.equal(c.verdict, 'rejected_pure_seed');
  assert.equal(c.kept, false);
  assert.equal(c.weightFactor, 0);
  assert.equal(c.effectiveConfidence, 0);
  assert.ok(c.reasonCodes.includes('PURE_SEED_PSEUDO_EXPERIENCE'));

  const weighted = classifySeedBias({ attribution: { seed: 1 }, confidence: 1 });
  assert.equal(weighted.verdict, 'rejected_pure_seed');
});

test('r119: single non-seed axis keeps full confidence', () => {
  const c = classifySeedBias({ attribution: ['prompt'], confidence: 0.8 });
  assert.equal(c.verdict, 'accepted_candidate');
  assert.equal(c.weightFactor, 1);
  assert.equal(c.effectiveConfidence, 0.8);
  assert.equal(c.confounded, false);
});

test('r119: seed confounded with prompt is downweighted by non-seed share x dominant', () => {
  const equal = classifySeedBias({ attribution: ['prompt', 'seed'], confidence: 0.8 });
  assert.equal(equal.verdict, 'downweighted_candidate');
  assert.equal(equal.weightFactor, 0.25);
  assert.equal(equal.effectiveConfidence, 0.2);
  assert.ok(equal.reasonCodes.includes('SEED_CONFOUNDED'));
  assert.ok(equal.reasonCodes.includes('SEED_DOMINANT'));

  const mostlyPrompt = classifySeedBias({
    attribution: { prompt: 0.9, seed: 0.1 },
    confidence: 1,
  });
  assert.equal(mostlyPrompt.weightFactor, 0.81);
  assert.ok(!mostlyPrompt.reasonCodes.includes('SEED_DOMINANT'));

  const mostlySeed = classifySeedBias({
    attribution: { seed: 0.8, prompt: 0.2 },
    confidence: 1,
  });
  assert.equal(mostlySeed.weightFactor, 0.04);
  assert.ok(mostlySeed.reasonCodes.includes('SEED_DOMINANT'));
});

test('r119: multi-axis confounding without seed also downweights', () => {
  const c = classifySeedBias({
    attribution: ['prompt', 'negative', 'reference'],
    confidence: 0.9,
  });
  assert.equal(c.verdict, 'downweighted_candidate');
  assert.equal(c.confounded, true);
  assert.ok(Math.abs(c.weightFactor - 1 / 3) < 1e-6);
  assert.ok(c.reasonCodes.includes('MULTI_AXIS_CONFOUNDED'));
});

test('r119: unattributed and unknown-axis candidates are rejected with reason codes', () => {
  const none = classifySeedBias({ lesson: '感觉这次好', confidence: 0.7 });
  assert.equal(none.verdict, 'rejected_unattributed');
  assert.ok(none.reasonCodes.includes('NO_ATTRIBUTION'));

  const unknown = classifySeedBias({ attribution: ['prompt', 'luck'], confidence: 0.7 });
  assert.equal(unknown.verdict, 'rejected_unknown_axis');
  assert.ok(unknown.reasonCodes.includes('UNKNOWN_AXIS'));
});

test('r119: candidates always stay candidate even when input claims promotion', () => {
  const { kept, summary } = filterSeedBias([
    { id: 'a', lesson: '加负面词压手部畸变', attribution: ['negative'], confidence: 0.9, status: 'confirmed' },
    { id: 'b', lesson: '换路线更稳', attribution: ['route'], confidence: 0.6, status: 'active' },
    { id: 'c', lesson: '参考图顺序', attribution: ['reference'], confidence: 0.5 },
  ]);
  assert.equal(summary.kept, 3);
  for (const record of kept) {
    assert.equal(record.status, 'candidate');
    assert.equal(record.autoPromoted, false);
  }
  const a = kept.find((r) => r.id === 'a');
  assert.equal(a.claimedStatus, 'confirmed');
  assert.ok(a.seedBias.reasonCodes.includes('STATUS_FORCED_CANDIDATE'));
  assert.ok(Object.isFrozen(a));
});

test('r119: batch filter separates kept/rejected, sorts by effective confidence, counts summary', () => {
  const input = [
    { id: 'pure-seed', attribution: ['seed'], confidence: 0.99 },
    { id: 'weak-confounded', attribution: ['prompt', 'seed'], confidence: 0.8 },
    { id: 'strong-single', attribution: ['characterDna'], confidence: 0.7 },
    { id: 'no-attr', confidence: 0.5 },
    { id: 'mid-multi', attribution: ['prompt', 'negative'], confidence: 0.9 },
  ];
  const result = filterSeedBias(input);
  assert.deepEqual(
    result.kept.map((r) => r.id),
    ['strong-single', 'mid-multi', 'weak-confounded'],
  );
  assert.deepEqual(
    result.rejected.map((r) => r.id).sort(),
    ['no-attr', 'pure-seed'],
  );
  assert.deepEqual(result.summary, {
    total: 5,
    kept: 3,
    rejected: 2,
    accepted: 1,
    downweighted: 2,
    rejectedPureSeed: 1,
    rejectedUnattributed: 1,
    rejectedUnknownAxis: 0,
  });
  // 入参不被改动。
  assert.equal(input[1].status, undefined);
  assert.equal(input[1].seedBias, undefined);
  assert.ok(formatSeedBiasReport(result).includes('纯 seed 伪经验 1'));
});

test('r119: missing confidence falls back to default and is clamped', () => {
  const c = classifySeedBias({ attribution: ['prompt'] });
  assert.equal(c.confidence, 0.5);
  assert.equal(c.effectiveConfidence, 0.5);
  const over = classifySeedBias({ attribution: ['prompt'], confidence: 7 });
  assert.equal(over.confidence, 1);
});

test('r119: empty batch filters to empty with zeroed summary', () => {
  const result = filterSeedBias([]);
  assert.deepEqual(result.kept, []);
  assert.deepEqual(result.rejected, []);
  assert.equal(result.summary.total, 0);
});
