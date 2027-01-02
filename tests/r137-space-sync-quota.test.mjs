import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SPACE_SYNC_GATE_SCHEMA,
  SPACE_SYNC_STATUSES,
  SPACE_SYNC_CODES,
  evaluateSpaceSyncGate,
  checkSpaceSync,
} from '../src/core/spaceSyncGate.js';
import {
  QUOTA_AUTO_CHECK_SCHEMA,
  QUOTA_AUTO_CHECK_STATUSES,
  QUOTA_AUTO_CHECK_CODES,
  DEFAULT_QUOTA_MAX_AGE_MS,
  evaluateQuotaAutoCheck,
  checkQuotaAuto,
} from '../src/core/quotaAutoCheck.js';

function assertEvidenceOnly(result) {
  assert.equal(result.evidenceOnly, true);
  assert.equal(result.approved, false);
  assert.equal(result.autoApproved, false);
  assert.equal(result.passed, false);
  assert.equal(result.requiresHumanReview, true);
  assert.equal(result.decision, null);
  assert.equal(Object.isFrozen(result), true);
}

const CS = {
  origin: '当铺大堂中心',
  axisBasis: 'x东+/西-，z南+/北-，单位米',
  anchors: [
    { id: 'counter', x: 0, z: -2 },
    { id: 'door', x: -3, z: 2 },
  ],
  entrances: [{ id: 'main_door', x: -3, z: 2.5 }],
};

function seg(id, overrides = {}) {
  return {
    id,
    sceneId: 'pawnshop',
    revision: 3,
    blocking: {
      coordinateSystem: structuredClone(CS),
      placements: [{ characterId: 'chen', anchorId: 'counter', entranceId: 'main_door' }],
    },
    ...overrides,
  };
}

// ---------- spaceSyncGate ----------

test('space: exports frozen contracts', () => {
  assert.equal(SPACE_SYNC_GATE_SCHEMA, 'space-sync-gate/v1');
  assert.deepEqual(SPACE_SYNC_STATUSES, ['skipped', 'indeterminate', 'fail', 'needs_human_review']);
  assert.equal(Object.isFrozen(SPACE_SYNC_CODES), true);
  assert.equal(checkSpaceSync, evaluateSpaceSyncGate);
});

test('space: consistent scenes/segments -> needs_human_review, still evidenceOnly', () => {
  const result = evaluateSpaceSyncGate({
    scenes: [{ id: 'pawnshop', revision: 3, coordinateSystem: structuredClone(CS) }],
    segments: [seg('s1'), seg('s2')],
  });
  assertEvidenceOnly(result);
  assert.equal(result.status, 'needs_human_review');
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
  assert.equal(result.sceneSummaries.length, 1);
  const summary = result.sceneSummaries[0];
  assert.equal(summary.sceneId, 'pawnshop');
  assert.deepEqual(summary.segmentIds, ['s1', 's2']);
  assert.equal(summary.anchorCount, 2);
  assert.equal(summary.entranceCount, 1);
  assert.deepEqual(summary.revisions, ['3']);
  assert.equal(summary.ok, true);
  assert.equal(summary.approved, false);
});

test('space: no data -> skipped, ok=false (no false pass); required -> error', () => {
  for (const input of [null, undefined, {}, { scenes: [], segments: [] }, 'junk', 42]) {
    const result = evaluateSpaceSyncGate(input);
    assertEvidenceOnly(result);
    assert.equal(result.status, 'skipped');
    assert.equal(result.ok, false);
    assert.equal(result.indeterminate, true);
    assert.equal(result.warnings[0].code, SPACE_SYNC_CODES.NO_DATA);
  }
  const required = evaluateSpaceSyncGate({}, { production: true });
  assert.equal(required.status, 'fail');
  assert.equal(required.ok, false);
  assert.equal(required.errors[0].code, SPACE_SYNC_CODES.DATA_MISSING);
  const required2 = evaluateSpaceSyncGate({ require: true });
  assert.equal(required2.errors[0].code, SPACE_SYNC_CODES.DATA_MISSING);
});

test('space: coordinate system mismatch across segments -> error', () => {
  const drifted = seg('s2');
  drifted.blocking.coordinateSystem.origin = '柜台后';
  const result = evaluateSpaceSyncGate({
    scenes: [{ id: 'pawnshop', revision: 3, coordinateSystem: structuredClone(CS) }],
    segments: [seg('s1'), drifted],
  });
  assert.equal(result.status, 'fail');
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === SPACE_SYNC_CODES.COORDINATE_SYSTEM_MISMATCH && e.segmentId === 's2'));
});

test('space: anchor position drift beyond epsilon -> error; within epsilon passes', () => {
  const moved = seg('s2');
  moved.blocking.coordinateSystem.anchors[0] = { id: 'counter', x: 0.5, z: -2 };
  const drift = evaluateSpaceSyncGate({ segments: [seg('s1'), moved] });
  assert.equal(drift.status, 'fail');
  assert.ok(drift.errors.some((e) => e.code === SPACE_SYNC_CODES.ANCHOR_POSITION_DRIFT && e.anchorId === 'counter'));

  const nudged = seg('s2');
  nudged.blocking.coordinateSystem.anchors[0] = { id: 'counter', x: 0.005, z: -2.004 };
  const ok = evaluateSpaceSyncGate({ segments: [seg('s1'), nudged] });
  assert.equal(ok.status, 'needs_human_review');
  assert.equal(ok.ok, true);
});

test('space: unknown anchor/entrance refs -> error; cross-scene ref does not resolve', () => {
  const bad = seg('s1');
  bad.blocking.placements = [{ characterId: 'chen', anchorId: 'vault', entranceId: 'back_door' }];
  const result = evaluateSpaceSyncGate({ segments: [bad] });
  assert.equal(result.status, 'fail');
  assert.ok(result.errors.some((e) => e.code === SPACE_SYNC_CODES.ANCHOR_REF_UNKNOWN && e.anchorId === 'vault'));
  assert.ok(result.errors.some((e) => e.code === SPACE_SYNC_CODES.ENTRANCE_REF_UNKNOWN && e.entranceId === 'back_door'));

  // anchor registered only in another scene must not satisfy this scene's ref
  const other = {
    id: 's9', sceneId: 'street', revision: 1,
    blocking: {
      coordinateSystem: { origin: '街口', axisBasis: CS.axisBasis, anchors: [{ id: 'vault', x: 1, z: 1 }], entrances: [] },
      placements: [],
    },
  };
  const cross = evaluateSpaceSyncGate({ segments: [bad, other] });
  assert.equal(cross.status, 'fail');
  assert.ok(cross.errors.some((e) => e.code === SPACE_SYNC_CODES.ANCHOR_REF_UNKNOWN && e.sceneId === 'pawnshop'));
});

test('space: cross-segment revision mismatch -> error; "3" vs 3 and revision 0 handled', () => {
  const mismatch = evaluateSpaceSyncGate({ segments: [seg('s1'), seg('s2', { revision: 4 })] });
  assert.equal(mismatch.status, 'fail');
  assert.ok(mismatch.errors.some((e) => e.code === SPACE_SYNC_CODES.REVISION_MISMATCH));

  const stringRev = evaluateSpaceSyncGate({ segments: [seg('s1'), seg('s2', { revision: '3' })] });
  assert.equal(stringRev.ok, true);

  const zeroRev = evaluateSpaceSyncGate({
    segments: [seg('s1', { revision: 0 }), seg('s2', { revision: 0 })],
  });
  assert.equal(zeroRev.ok, true);
  assert.deepEqual(zeroRev.sceneSummaries[0].revisions, ['0']);
  const zeroVsOne = evaluateSpaceSyncGate({
    segments: [seg('s1', { revision: 0 }), seg('s2', { revision: 1 })],
  });
  assert.equal(zeroVsOne.status, 'fail');
});

test('space: illegal entrances (missing id / non-finite coords / duplicate drift) -> error', () => {
  const bad = seg('s1');
  bad.blocking.coordinateSystem.entrances = [
    { name: '无 id 门', x: 0, z: 0 },
    { id: 'bad_coord', x: 'east', z: 0 },
    { id: 'dup', x: 0, z: 0 },
    { id: 'dup', x: 5, z: 5 },
  ];
  bad.blocking.placements = [];
  const result = evaluateSpaceSyncGate({ segments: [bad] });
  assert.equal(result.status, 'fail');
  const codes = result.errors.map((e) => e.code);
  assert.ok(codes.includes(SPACE_SYNC_CODES.ENTRANCE_ID_MISSING));
  assert.ok(codes.includes(SPACE_SYNC_CODES.ENTRANCE_COORD_INVALID));
  assert.ok(codes.includes(SPACE_SYNC_CODES.ENTRANCE_ID_DUPLICATE));
});

test('space: segment referencing undeclared scene -> error; scene without registry -> indeterminate / required error', () => {
  const unknown = evaluateSpaceSyncGate({
    scenes: [{ id: 'pawnshop', revision: 3, coordinateSystem: structuredClone(CS) }],
    segments: [seg('s1', { sceneId: 'nowhere' })],
  });
  assert.equal(unknown.status, 'fail');
  assert.ok(unknown.errors.some((e) => e.code === SPACE_SYNC_CODES.SEGMENT_SCENE_UNKNOWN));

  const bare = { id: 's1', sceneId: 'pawnshop', revision: 3, blocking: { placements: [{ anchorId: 'counter' }] } };
  const ind = evaluateSpaceSyncGate({ segments: [bare] });
  assert.equal(ind.status, 'fail'); // ref cannot resolve without any registry
  assert.ok(ind.errors.some((e) => e.code === SPACE_SYNC_CODES.ANCHOR_REF_UNKNOWN));

  const noRef = evaluateSpaceSyncGate({
    scenes: [{ id: 'empty_scene' }],
    segments: [{ id: 's1', sceneId: 'empty_scene', revision: 1 }],
  });
  assert.equal(noRef.status, 'indeterminate');
  assert.equal(noRef.ok, false);
  const noRefRequired = evaluateSpaceSyncGate({
    scenes: [{ id: 'empty_scene' }],
    segments: [{ id: 's1', sceneId: 'empty_scene', revision: 1 }],
  }, { production: true });
  assert.equal(noRefRequired.status, 'fail');
  assert.ok(noRefRequired.errors.some((e) => e.code === SPACE_SYNC_CODES.COORDINATE_SYSTEM_MISSING));
});

test('space: partial missing scene under require is not masked by a good scene', () => {
  const result = evaluateSpaceSyncGate({
    production: true,
    scenes: [
      { id: 'pawnshop', revision: 3, coordinateSystem: structuredClone(CS) },
      { id: 'empty_scene' },
    ],
    segments: [seg('s1'), { id: 's2', sceneId: 'empty_scene', revision: 1 }],
  });
  assert.equal(result.status, 'fail');
  assert.ok(result.errors.some(
    (e) => e.code === SPACE_SYNC_CODES.COORDINATE_SYSTEM_MISSING && e.sceneId === 'empty_scene',
  ));
  const good = result.sceneSummaries.find((s) => s.sceneId === 'pawnshop');
  assert.equal(good.ok, true);
});

test('space: missing revision warns but does not block; required escalates', () => {
  const noRev = seg('s2');
  delete noRev.revision;
  const warned = evaluateSpaceSyncGate({ segments: [seg('s1'), noRev] });
  assert.equal(warned.ok, true);
  assert.ok(warned.warnings.some((w) => w.code === SPACE_SYNC_CODES.REVISION_MISSING && w.segmentId === 's2'));

  const strict = evaluateSpaceSyncGate({ segments: [seg('s1'), noRev] }, { require: true });
  assert.equal(strict.status, 'fail');
  assert.ok(strict.errors.some((e) => e.code === SPACE_SYNC_CODES.REVISION_MISSING));
});

test('space: forged approval in input is ignored; input not mutated', () => {
  const input = {
    approved: true, passed: true, status: 'approved',
    segments: [seg('s1'), seg('s2', { revision: 9 })],
  };
  const snapshot = structuredClone(input);
  const result = evaluateSpaceSyncGate(input);
  assertEvidenceOnly(result);
  assert.equal(result.status, 'fail');
  assert.deepEqual(input, snapshot);
});

// ---------- quotaAutoCheck ----------

const NOW = Date.parse('2027-01-02T12:00:00Z');
const fresh = new Date(NOW - 60_000).toISOString();

function pool(id, overrides = {}) {
  return {
    id, kind: 'image', remaining: 10, limit: 20,
    resetAt: new Date(NOW + 3_600_000).toISOString(), checkedAt: fresh, source: 'usage-cli',
    ...overrides,
  };
}

test('quota: exports frozen contracts', () => {
  assert.equal(QUOTA_AUTO_CHECK_SCHEMA, 'quota-auto-check/v1');
  assert.deepEqual(QUOTA_AUTO_CHECK_STATUSES, ['skipped', 'indeterminate', 'fail', 'needs_human_review']);
  assert.equal(Object.isFrozen(QUOTA_AUTO_CHECK_CODES), true);
  assert.equal(DEFAULT_QUOTA_MAX_AGE_MS, 30 * 60 * 1000);
  assert.equal(checkQuotaAuto, evaluateQuotaAutoCheck);
});

test('quota: needs covered by known pools -> needs_human_review with allocations', () => {
  const result = evaluateQuotaAutoCheck({
    now: NOW,
    pools: [pool('p1', { remaining: 4 }), pool('p2', { remaining: 9, resetAt: new Date(NOW + 7_200_000).toISOString() })],
    needs: [{ kind: 'image', units: 6 }, { kind: 'image', units: 4 }],
  });
  assertEvidenceOnly(result);
  assert.equal(result.status, 'needs_human_review');
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
  // needs aggregated by kind: 6 + 4 = 10; earliest reset first -> p1 (4) then p2 (6)
  assert.deepEqual(
    result.allocations.map((a) => [a.poolId, a.units]),
    [['p1', 4], ['p2', 6]],
  );
  assert.equal(result.allocations[0].approved, false);
  const summary = result.kindSummaries[0];
  assert.equal(summary.needed, 10);
  assert.equal(summary.availableKnown, 13);
  assert.equal(summary.shortfall, 0);
  assert.equal(summary.ok, true);
});

test('quota: known insufficient -> error with shortfall', () => {
  const result = evaluateQuotaAutoCheck({
    now: NOW,
    pools: [pool('p1', { remaining: 3 })],
    needs: [{ kind: 'image', units: 10 }],
  });
  assert.equal(result.status, 'fail');
  assert.equal(result.ok, false);
  const err = result.errors.find((e) => e.code === QUOTA_AUTO_CHECK_CODES.INSUFFICIENT);
  assert.ok(err);
  assert.equal(err.shortfall, 7);
  assert.equal(result.kindSummaries[0].allocated, 3);
});

test('quota: unknown remaining -> indeterminate (not insufficient); required -> error', () => {
  const input = {
    now: NOW,
    pools: [pool('p1', { remaining: 3 }), pool('p2', { remaining: null })],
    needs: [{ kind: 'image', units: 10 }],
  };
  const result = evaluateQuotaAutoCheck(input);
  assert.equal(result.status, 'indeterminate');
  assert.equal(result.ok, false);
  assert.deepEqual(result.errors, []);
  assert.ok(result.warnings.some((w) => w.code === QUOTA_AUTO_CHECK_CODES.UNKNOWN));

  const strict = evaluateQuotaAutoCheck({ ...input, production: true });
  assert.equal(strict.status, 'fail');
  assert.ok(strict.errors.some((e) => e.code === QUOTA_AUTO_CHECK_CODES.UNKNOWN));
});

test('quota: no pool for kind -> indeterminate; required -> error; no data -> skipped', () => {
  const noPool = evaluateQuotaAutoCheck({ now: NOW, pools: [], needs: [{ kind: 'video', units: 2 }] });
  assert.equal(noPool.status, 'indeterminate');
  assert.equal(noPool.ok, false);
  assert.ok(noPool.warnings.some((w) => w.code === QUOTA_AUTO_CHECK_CODES.NO_POOL_FOR_KIND));

  const noPoolStrict = evaluateQuotaAutoCheck(
    { now: NOW, pools: [], needs: [{ kind: 'video', units: 2 }] }, { require: true },
  );
  assert.equal(noPoolStrict.status, 'fail');
  assert.ok(noPoolStrict.errors.some((e) => e.code === QUOTA_AUTO_CHECK_CODES.NO_POOL_FOR_KIND));

  for (const input of [null, {}, { pools: [], needs: [] }, 'junk']) {
    const result = evaluateQuotaAutoCheck(input);
    assertEvidenceOnly(result);
    assert.equal(result.status, 'skipped');
    assert.equal(result.ok, false);
  }
  const requiredEmpty = evaluateQuotaAutoCheck({}, { production: true });
  assert.equal(requiredEmpty.status, 'fail');
  assert.equal(requiredEmpty.errors[0].code, QUOTA_AUTO_CHECK_CODES.DATA_MISSING);
});

test('quota: stale checkedAt (>30min default) warns but does not block ok; custom maxAgeMs honored', () => {
  const stalePool = pool('p1', { checkedAt: new Date(NOW - 31 * 60_000).toISOString() });
  const result = evaluateQuotaAutoCheck({ now: NOW, pools: [stalePool], needs: [{ kind: 'image', units: 5 }] });
  assert.equal(result.ok, true);
  const stale = result.warnings.find((w) => w.code === QUOTA_AUTO_CHECK_CODES.CHECK_STALE);
  assert.ok(stale);
  assert.equal(stale.poolId, 'p1');
  assert.equal(stale.maxAgeMs, DEFAULT_QUOTA_MAX_AGE_MS);

  const relaxed = evaluateQuotaAutoCheck(
    { now: NOW, pools: [stalePool], needs: [{ kind: 'image', units: 5 }] },
    { maxAgeMs: 60 * 60_000 },
  );
  assert.ok(!relaxed.warnings.some((w) => w.code === QUOTA_AUTO_CHECK_CODES.CHECK_STALE));

  const missingTime = evaluateQuotaAutoCheck({
    now: NOW,
    pools: [pool('p1', { checkedAt: undefined })],
    needs: [{ kind: 'image', units: 1 }],
  });
  assert.ok(missingTime.warnings.some((w) => w.code === QUOTA_AUTO_CHECK_CODES.CHECK_TIME_MISSING));
});

test('quota: pool selection prefers earliest resetAt, null resetAt last; duplicate pool id counted once', () => {
  const result = evaluateQuotaAutoCheck({
    now: NOW,
    pools: [
      pool('no_reset', { remaining: 100, resetAt: null }),
      pool('late', { remaining: 100, resetAt: new Date(NOW + 86_400_000).toISOString() }),
      pool('soon', { remaining: 100, resetAt: new Date(NOW + 60_000).toISOString() }),
      pool('soon', { remaining: 100 }), // duplicate id: must not double-count
    ],
    needs: [{ kind: 'image', units: 150 }],
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.allocations.map((a) => a.poolId), ['soon', 'late']);
  assert.equal(result.kindSummaries[0].availableKnown, 300);
  assert.ok(result.warnings.some((w) => w.code === QUOTA_AUTO_CHECK_CODES.POOL_ID_DUPLICATE));
});

test('quota: invalid needs error; remaining>limit and reset passed warn; kinds isolated', () => {
  const invalid = evaluateQuotaAutoCheck({
    now: NOW, pools: [pool('p1')], needs: [{ kind: 'image', units: -1 }, { units: 3 }],
  });
  assert.equal(invalid.status, 'fail');
  assert.equal(invalid.errors.filter((e) => e.code === QUOTA_AUTO_CHECK_CODES.NEED_INVALID).length, 2);

  const weird = evaluateQuotaAutoCheck({
    now: NOW,
    pools: [pool('p1', { remaining: 50, limit: 20, resetAt: new Date(NOW - 1000).toISOString() })],
    needs: [{ kind: 'image', units: 5 }, { kind: 'video', units: 1 }],
  });
  // image covered; video has no pool -> indeterminate overall, warnings still listed
  assert.equal(weird.status, 'indeterminate');
  assert.ok(weird.warnings.some((w) => w.code === QUOTA_AUTO_CHECK_CODES.REMAINING_EXCEEDS_LIMIT));
  assert.ok(weird.warnings.some((w) => w.code === QUOTA_AUTO_CHECK_CODES.RESET_PASSED));
  const image = weird.kindSummaries.find((s) => s.kind === 'image');
  assert.equal(image.ok, true);
});

test('quota: forged approval ignored; input pools not mutated', () => {
  const input = {
    now: NOW, approved: true, passed: true,
    pools: [pool('p1', { remaining: 2 })],
    needs: [{ kind: 'image', units: 5 }],
  };
  const snapshot = structuredClone(input);
  const result = evaluateQuotaAutoCheck(input);
  assertEvidenceOnly(result);
  assert.equal(result.status, 'fail');
  assert.deepEqual(input, snapshot);
});
