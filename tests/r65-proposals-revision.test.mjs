/**
 * ReelNode - r65-proposals-revision.test.mjs
 * Tests for P0-3 (canvasProposals.js) and P0-5 (documentRevision.js).
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MCP_CANVAS_TOOLS,
  PROPOSAL_STATUSES,
  getMcpCanvasTool,
  diffCanvasDocuments,
  createCanvasProposal,
  reviewProposalGroup,
  applyApprovedProposal,
  createProposalReceipt,
} from '../src/core/canvasProposals.js';

import {
  stableStringify,
  integrityHash,
  createDocumentState,
  applyRevision,
  listSnapshots,
  restoreSnapshot,
  softDeleteShot,
  restoreFromTrash,
  exportProjectPackage,
  importProjectPackage,
  mergeDocumentEdits,
} from '../src/core/documentRevision.js';

// ==================== P0-3: canvasProposals.js ====================

test('P0-3: MCP_CANVAS_TOOLS exposes exactly 5 non-mutating tools with required categories', () => {
  assert.equal(Object.isFrozen(MCP_CANVAS_TOOLS), true);
  assert.equal(MCP_CANVAS_TOOLS.length, 5);

  const expected = new Map([
    ['canvas.read_document', 'read'],
    ['canvas.compile_protocol', 'compile'],
    ['canvas.preflight', 'preflight'],
    ['canvas.create_proposal', 'proposal'],
    ['canvas.get_receipt', 'receipt'],
  ]);

  for (const tool of MCP_CANVAS_TOOLS) {
    assert.equal(expected.get(tool.name), tool.category);
    assert.equal(typeof tool.description, 'string');
    assert.ok(tool.description.length > 0);
    assert.equal(tool.mutatesCanvas, false);
    assert.equal(tool.requiresApproval, false);
  }

  assert.equal(getMcpCanvasTool('canvas.create_proposal')?.category, 'proposal');
  assert.equal(getMcpCanvasTool('canvas.delete_everything'), null);
  assert.deepEqual(PROPOSAL_STATUSES, ['pending', 'in_review', 'partially_approved', 'approved', 'rejected']);
  assert.equal(Object.isFrozen(PROPOSAL_STATUSES), true);
});

test('P0-3: diffCanvasDocuments groups add/update/remove deterministically by kind', () => {
  const before = {
    nodes: [
      { id: 'n1', type: 'shot', label: 'Opening', meta: { fps: 24, ratio: '16:9' } },
      { id: 'n2', type: 'character', name: 'Lin' },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
    ],
  };
  const after = {
    nodes: [
      { id: 'n1', type: 'shot', label: 'Opening v2', meta: { ratio: '16:9', fps: 24 } },
      { id: 'n3', type: 'shot', label: 'Ending' },
    ],
    edges: [
      { id: 'e2', source: 'n1', target: 'n3' },
    ],
  };
  const beforeSnap = structuredClone(before);
  const afterSnap = structuredClone(after);

  const groups = diffCanvasDocuments(before, after);
  assert.deepEqual(groups.map((g) => g.groupId), ['group:character', 'group:edge', 'group:shot']);

  const charGroup = groups[0];
  assert.equal(charGroup.changes.length, 1);
  assert.equal(charGroup.changes[0].op, 'remove');
  assert.equal(charGroup.changes[0].after, null);
  assert.equal(charGroup.changes[0].before.name, 'Lin');

  const edgeGroup = groups[1];
  assert.deepEqual(edgeGroup.changes.map((c) => `${c.targetId}:${c.op}`), ['e1:remove', 'e2:add']);

  const shotGroup = groups[2];
  assert.deepEqual(shotGroup.changes.map((c) => `${c.targetId}:${c.op}`), ['n1:update', 'n3:add']);
  // meta has identical content in different key order -> only label changed
  assert.deepEqual(shotGroup.changes[0].changedFields, ['label']);
  assert.equal(shotGroup.changes[1].before, null);
  assert.equal(shotGroup.changes[1].after.label, 'Ending');

  // inputs not mutated
  assert.deepEqual(before, beforeSnap);
  assert.deepEqual(after, afterSnap);
});

test('P0-3: diffCanvasDocuments returns empty array when documents have no changes', () => {
  const doc = {
    nodes: [{ id: 'n1', type: 'shot', meta: { a: 1, b: 2 } }],
    edges: [{ id: 'e1', source: 'n1', target: 'n1' }],
  };
  const reordered = {
    nodes: [{ type: 'shot', meta: { b: 2, a: 1 }, id: 'n1' }],
    edges: [{ target: 'n1', id: 'e1', source: 'n1' }],
  };
  assert.deepEqual(diffCanvasDocuments(doc, reordered), []);
  assert.deepEqual(diffCanvasDocuments({}, {}), []);
});

test('P0-3: createCanvasProposal computes summary counts and rejects invalid inputs', () => {
  const groups = diffCanvasDocuments(
    { nodes: [{ id: 'n1', type: 'shot', label: 'A' }, { id: 'n2', type: 'character', label: 'B' }], edges: [] },
    { nodes: [{ id: 'n1', type: 'shot', label: 'A2' }, { id: 'n3', type: 'shot', label: 'C' }], edges: [] },
  );
  const groupsSnap = structuredClone(groups);

  const proposal = createCanvasProposal({
    id: 'prop-1',
    projectId: 'proj-1',
    proposerId: 'agent-1',
    title: 'Revise scene 1',
    baseRevision: 3,
    groups,
    createdAt: '2026-12-27T00:00:00Z',
  });

  assert.equal(proposal.status, 'pending');
  assert.deepEqual(proposal.summary, {
    groupCount: 2,
    changeCount: 3,
    addCount: 1,
    updateCount: 1,
    removeCount: 1,
  });
  assert.deepEqual(groups, groupsSnap);

  assert.throws(() => createCanvasProposal({ id: '', projectId: 'p', proposerId: 'u', groups }), TypeError);
  assert.throws(() => createCanvasProposal({ id: '1', projectId: '', proposerId: 'u', groups }), TypeError);
  assert.throws(() => createCanvasProposal({ id: '1', projectId: 'p', proposerId: ' ', groups }), TypeError);
  assert.throws(() => createCanvasProposal({ id: '1', projectId: 'p', proposerId: 'u', groups: [] }), TypeError);
  assert.throws(() => createCanvasProposal({
    id: '1',
    projectId: 'p',
    proposerId: 'u',
    groups: [
      { groupId: 'g1', kind: 'shot', title: 'G1', changes: [{ changeId: 'c1', op: 'add', targetType: 'node', targetId: 'x', before: null, after: { id: 'x' } }] },
      { groupId: 'g1', kind: 'shot', title: 'Dup', changes: [{ changeId: 'c2', op: 'add', targetType: 'node', targetId: 'y', before: null, after: { id: 'y' } }] },
    ],
  }), TypeError);
  assert.throws(() => createCanvasProposal({
    id: '1',
    projectId: 'p',
    proposerId: 'u',
    groups: [{ groupId: 'g1', kind: 'shot', title: 'Bad', changes: [{ changeId: 'c1', op: 'explode' }] }],
  }), TypeError);
});

test('P0-3: reviewProposalGroup forbids proposer self-review for both approve and reject', () => {
  const groups = diffCanvasDocuments({ nodes: [], edges: [] }, { nodes: [{ id: 'n1', type: 'shot' }], edges: [] });
  const proposal = createCanvasProposal({ id: 'prop-self', projectId: 'p', proposerId: 'alice', groups });
  const snap = structuredClone(proposal);

  const approveSelf = reviewProposalGroup(proposal, {
    groupId: 'group:shot',
    reviewerId: 'alice',
    decision: 'approve',
  });
  assert.equal(approveSelf.ok, false);
  assert.equal(approveSelf.status, 403);
  assert.equal(approveSelf.code, 'SELF_REVIEW_FORBIDDEN');
  assert.deepEqual(approveSelf.proposal, snap);

  const rejectSelf = reviewProposalGroup(proposal, {
    groupId: 'group:shot',
    reviewerId: 'alice',
    decision: 'reject',
  });
  assert.equal(rejectSelf.ok, false);
  assert.equal(rejectSelf.status, 403);
  assert.equal(rejectSelf.code, 'SELF_REVIEW_FORBIDDEN');
  assert.deepEqual(proposal, snap);
});

test('P0-3: reviewProposalGroup derives partially_approved, approved, in_review, and rejected statuses', () => {
  const groups = diffCanvasDocuments(
    { nodes: [], edges: [] },
    {
      nodes: [
        { id: 'n1', type: 'shot', label: 'S1' },
        { id: 'c1', type: 'character', name: 'Hero' },
      ],
      edges: [],
    },
  );
  const p0 = createCanvasProposal({ id: 'p-status', projectId: 'proj', proposerId: 'alice', groups });

  // approve one -> partially_approved, approve second -> approved
  const r1 = reviewProposalGroup(p0, { groupId: 'group:character', reviewerId: 'bob', decision: 'approve', note: 'LGTM' });
  assert.equal(r1.ok, true);
  assert.equal(r1.proposal.status, 'partially_approved');

  const r2 = reviewProposalGroup(r1.proposal, { groupId: 'group:shot', reviewerId: 'bob', decision: 'approve' });
  assert.equal(r2.ok, true);
  assert.equal(r2.proposal.status, 'approved');

  // reject one -> in_review, reject second -> rejected
  const j1 = reviewProposalGroup(p0, { groupId: 'group:character', reviewerId: 'bob', decision: 'reject' });
  assert.equal(j1.ok, true);
  assert.equal(j1.proposal.status, 'in_review');

  const j2 = reviewProposalGroup(j1.proposal, { groupId: 'group:shot', reviewerId: 'bob', decision: 'reject' });
  assert.equal(j2.ok, true);
  assert.equal(j2.proposal.status, 'rejected');

  // approve one + reject other -> partially_approved
  const mixed = reviewProposalGroup(r1.proposal, { groupId: 'group:shot', reviewerId: 'carol', decision: 'reject' });
  assert.equal(mixed.ok, true);
  assert.equal(mixed.proposal.status, 'partially_approved');

  // original unchanged
  assert.equal(p0.status, 'pending');
});

test('P0-3: reviewProposalGroup handles 404 unknown group, 409 already reviewed, and 400 invalid inputs', () => {
  const groups = diffCanvasDocuments({ nodes: [], edges: [] }, { nodes: [{ id: 'n1', type: 'shot' }], edges: [] });
  const p0 = createCanvasProposal({ id: 'p-err', projectId: 'proj', proposerId: 'alice', groups });

  const missingReviewer = reviewProposalGroup(p0, { groupId: 'group:shot', reviewerId: '', decision: 'approve' });
  assert.equal(missingReviewer.status, 400);
  assert.equal(missingReviewer.code, 'REVIEWER_REQUIRED');

  const badDecision = reviewProposalGroup(p0, { groupId: 'group:shot', reviewerId: 'bob', decision: 'maybe' });
  assert.equal(badDecision.status, 400);
  assert.equal(badDecision.code, 'INVALID_DECISION');

  const notFound = reviewProposalGroup(p0, { groupId: 'group:missing', reviewerId: 'bob', decision: 'approve' });
  assert.equal(notFound.status, 404);
  assert.equal(notFound.code, 'GROUP_NOT_FOUND');

  const approved = reviewProposalGroup(p0, { groupId: 'group:shot', reviewerId: 'bob', decision: 'approve' }).proposal;
  const dup = reviewProposalGroup(approved, { groupId: 'group:shot', reviewerId: 'carol', decision: 'reject' });
  assert.equal(dup.status, 409);
  assert.equal(dup.code, 'GROUP_ALREADY_REVIEWED');
});

test('P0-3: applyApprovedProposal applies only approved groups and increments revision with receipt', () => {
  const baseDoc = {
    id: 'doc-1',
    revision: 2,
    nodes: [{ id: 'n1', type: 'shot', label: 'Old' }],
    edges: [],
  };
  const nextDoc = {
    id: 'doc-1',
    revision: 2,
    nodes: [
      { id: 'n1', type: 'shot', label: 'New' },
      { id: 'c1', type: 'character', name: 'Villain' },
    ],
    edges: [{ id: 'e1', source: 'n1', target: 'c1' }],
  };
  const groups = diffCanvasDocuments(baseDoc, nextDoc);
  const p0 = createCanvasProposal({ id: 'p-apply', projectId: 'proj', proposerId: 'alice', baseRevision: 2, groups });
  const p1 = reviewProposalGroup(p0, { groupId: 'group:shot', reviewerId: 'bob', decision: 'approve' }).proposal;
  const p2 = reviewProposalGroup(p1, { groupId: 'group:character', reviewerId: 'bob', decision: 'reject' }).proposal;
  // group:edge stays pending

  const docSnap = structuredClone(baseDoc);
  const propSnap = structuredClone(p2);

  const result = applyApprovedProposal(baseDoc, p2, { appliedAt: '2026-12-27T01:00:00Z', actorId: 'bob' });
  assert.equal(result.ok, true);
  assert.equal(result.status, 200);
  assert.equal(result.document.revision, 3);
  assert.deepEqual(result.document.nodes, [{ id: 'n1', type: 'shot', label: 'New' }]);
  assert.deepEqual(result.document.edges, []);
  assert.deepEqual(result.appliedGroupIds, ['group:shot']);
  assert.deepEqual(result.skippedGroupIds, ['group:character', 'group:edge']);

  assert.deepEqual(result.receipt, {
    proposalId: 'p-apply',
    projectId: 'proj',
    proposerId: 'alice',
    status: 'partially_approved',
    groupCount: 3,
    approvedGroupIds: ['group:shot'],
    rejectedGroupIds: ['group:character'],
    pendingGroupIds: ['group:edge'],
    appliedGroupIds: ['group:shot'],
    appliedRevision: 3,
  });

  const standaloneReceipt = createProposalReceipt(p2, null);
  assert.deepEqual(standaloneReceipt.appliedGroupIds, []);
  assert.equal(standaloneReceipt.appliedRevision, null);

  assert.deepEqual(baseDoc, docSnap);
  assert.deepEqual(p2, propSnap);
});

test('P0-3: applyApprovedProposal returns 422 when no groups are approved', () => {
  const doc = { id: 'd1', revision: 1, nodes: [], edges: [] };
  const groups = diffCanvasDocuments(doc, { nodes: [{ id: 'n1', type: 'shot' }], edges: [] });
  const p0 = createCanvasProposal({ id: 'p-none', projectId: 'proj', proposerId: 'alice', baseRevision: 1, groups });

  const res = applyApprovedProposal(doc, p0);
  assert.equal(res.ok, false);
  assert.equal(res.status, 422);
  assert.equal(res.code, 'NO_APPROVED_GROUPS');
  assert.deepEqual(res.document, doc);
});

test('P0-3: applyApprovedProposal returns 409 REVISION_CONFLICT on stale baseRevision', () => {
  const doc = { id: 'd1', revision: 5, nodes: [], edges: [] };
  const groups = diffCanvasDocuments({ nodes: [], edges: [] }, { nodes: [{ id: 'n1', type: 'shot' }], edges: [] });
  const p0 = createCanvasProposal({ id: 'p-stale', projectId: 'proj', proposerId: 'alice', baseRevision: 4, groups });
  const p1 = reviewProposalGroup(p0, { groupId: 'group:shot', reviewerId: 'bob', decision: 'approve' }).proposal;

  const res = applyApprovedProposal(doc, p1);
  assert.equal(res.ok, false);
  assert.equal(res.status, 409);
  assert.equal(res.code, 'REVISION_CONFLICT');
  assert.deepEqual(res.document, doc);
});

test('P0-3: applyApprovedProposal is atomic on APPLY_CONFLICT when add hits existing id', () => {
  const doc = {
    id: 'd1',
    revision: 1,
    nodes: [{ id: 'n2', type: 'shot', label: 'Already here' }],
    edges: [],
  };
  const groups = diffCanvasDocuments(
    { nodes: [], edges: [] },
    {
      nodes: [
        { id: 'n1', type: 'shot', label: 'Fresh' },
        { id: 'n2', type: 'shot', label: 'Colliding' },
      ],
      edges: [],
    },
  );
  const p0 = createCanvasProposal({ id: 'p-atom', projectId: 'proj', proposerId: 'alice', baseRevision: 1, groups });
  const p1 = reviewProposalGroup(p0, { groupId: 'group:shot', reviewerId: 'bob', decision: 'approve' }).proposal;

  const docSnap = structuredClone(doc);
  const res = applyApprovedProposal(doc, p1);
  assert.equal(res.ok, false);
  assert.equal(res.status, 409);
  assert.equal(res.code, 'APPLY_CONFLICT');
  assert.equal(res.conflicts.length, 1);
  assert.equal(res.conflicts[0].targetId, 'n2');
  // n1 must NOT have been partially applied
  assert.deepEqual(res.document, docSnap);
  assert.deepEqual(doc, docSnap);
});

// ==================== P0-5: documentRevision.js ====================

test('P0-5: stableStringify and integrityHash are key-order independent', () => {
  const a = { z: 1, a: { d: 4, c: [3, { y: 2, x: 1 }] } };
  const b = { a: { c: [3, { x: 1, y: 2 }], d: 4 }, z: 1 };

  assert.equal(stableStringify(a), stableStringify(b));
  const ha = integrityHash(a);
  const hb = integrityHash(b);
  assert.equal(ha, hb);
  assert.match(ha, /^[0-9a-f]{16}$/);
});

test('P0-5: createDocumentState initializes revision 1 with snapshot and rejects empty id', () => {
  const initData = { title: 'Ep 1' };
  const initShots = [{ id: 's1', text: 'Intro' }];
  const state = createDocumentState({
    id: 'doc-1',
    projectId: 'proj-1',
    data: initData,
    shots: initShots,
    createdAt: '2026-12-27T00:00:00Z',
  });

  assert.equal(state.revision, 1);
  assert.equal(state.snapshots.length, 1);
  assert.equal(state.snapshots[0].revision, 1);
  assert.deepEqual(state.trash, []);
  assert.deepEqual(state.processedRequests, {});

  // mutate input objects after create -> state unaffected
  initData.title = 'MUTATED';
  initShots[0].text = 'MUTATED';
  assert.equal(state.data.title, 'Ep 1');
  assert.equal(state.shots[0].text, 'Intro');

  assert.throws(() => createDocumentState({ id: '   ' }), TypeError);
});

test('P0-5: applyRevision merges data, upserts and removes shots, appends snapshot', () => {
  const s0 = createDocumentState({
    id: 'doc-1',
    data: { title: 'Ep 1', ratio: '16:9' },
    shots: [{ id: 's1', text: 'A' }, { id: 's2', text: 'B' }],
  });
  const s0Snap = structuredClone(s0);

  const r1 = applyRevision(s0, {
    requestId: 'req-1',
    baseRevision: 1,
    actorId: 'u1',
    now: '2026-12-27T00:01:00Z',
    patch: {
      data: { title: 'Ep 1 Final', fps: 24 },
      shotUpserts: [{ id: 's1', text: 'A2' }, { id: 's3', text: 'C' }],
      shotRemovals: ['s2', 'nonexistent'],
    },
  });

  assert.equal(r1.ok, true);
  assert.equal(r1.status, 200);
  assert.equal(r1.state.revision, 2);
  assert.deepEqual(r1.state.data, { title: 'Ep 1 Final', ratio: '16:9', fps: 24 });
  assert.deepEqual(r1.state.shots, [{ id: 's1', text: 'A2' }, { id: 's3', text: 'C' }]);
  assert.equal(listSnapshots(r1.state).length, 2);
  assert.equal(r1.receipt.revision, 2);
  assert.equal(r1.receipt.requestId, 'req-1');
  assert.deepEqual(s0, s0Snap);
});

test('P0-5: applyRevision rejects missing requestId (400) and invalid shot id (400)', () => {
  const s0 = createDocumentState({ id: 'doc-1' });
  const rNoReq = applyRevision(s0, { baseRevision: 1, patch: { data: { a: 1 } } });
  assert.equal(rNoReq.ok, false);
  assert.equal(rNoReq.status, 400);
  assert.equal(rNoReq.code, 'REQUEST_ID_REQUIRED');

  const rNoShotId = applyRevision(s0, {
    requestId: 'req-bad-shot',
    baseRevision: 1,
    patch: { shotUpserts: [{ text: 'missing id' }] },
  });
  assert.equal(rNoShotId.ok, false);
  assert.equal(rNoShotId.status, 400);
  assert.equal(rNoShotId.code, 'SHOT_ID_REQUIRED');
  assert.equal(rNoShotId.state.revision, 1);
});

test('P0-5: CAS rejects stale baseRevision with 409 and preserves state', () => {
  const s0 = createDocumentState({ id: 'doc-1' });
  const s1 = applyRevision(s0, { requestId: 'req-1', baseRevision: 1, patch: { data: { a: 1 } } }).state;
  const s1Snap = structuredClone(s1);

  const conflict = applyRevision(s1, { requestId: 'req-2', baseRevision: 1, patch: { data: { b: 2 } } });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.status, 409);
  assert.equal(conflict.code, 'REVISION_CONFLICT');
  assert.equal(conflict.currentRevision, 2);
  assert.deepEqual(conflict.state, s1Snap);
  assert.deepEqual(s1, s1Snap);
});

test('P0-5: idempotent replay succeeds even after baseRevision advances; reused id with different payload returns 409', () => {
  const s0 = createDocumentState({ id: 'doc-1' });
  const first = applyRevision(s0, {
    requestId: 'req-idem',
    baseRevision: 1,
    actorId: 'u1',
    now: 't1',
    patch: { data: { a: 1 } },
  });
  const second = applyRevision(first.state, {
    requestId: 'req-other',
    baseRevision: 2,
    actorId: 'u1',
    now: 't2',
    patch: { data: { b: 2 } },
  });

  // Replay req-idem against revision 3 (baseRevision 1 is now stale!)
  const replay = applyRevision(second.state, {
    requestId: 'req-idem',
    baseRevision: 1,
    actorId: 'u1',
    now: 't3',
    patch: { data: { a: 1 } },
  });
  assert.equal(replay.ok, true);
  assert.equal(replay.status, 200);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.state.revision, 3);
  assert.deepEqual(replay.receipt, first.receipt);

  // Reuse req-idem with different payload -> 409 REQUEST_ID_REUSED
  const reused = applyRevision(second.state, {
    requestId: 'req-idem',
    baseRevision: 1,
    actorId: 'u1',
    patch: { data: { a: 999 } },
  });
  assert.equal(reused.ok, false);
  assert.equal(reused.status, 409);
  assert.equal(reused.code, 'REQUEST_ID_REUSED');
  assert.equal(reused.state.revision, 3);
});

test('P0-5: restoreSnapshot restores earlier data/shots as a new monotonic revision and returns 404 when missing', () => {
  const s0 = createDocumentState({ id: 'doc-1', data: { v: 1 }, shots: [{ id: 's1', text: 'One' }] });
  const s1 = applyRevision(s0, {
    requestId: 'req-1',
    baseRevision: 1,
    patch: { data: { v: 2 }, shotUpserts: [{ id: 's2', text: 'Two' }] },
  }).state;

  const missing = restoreSnapshot(s1, { requestId: 'req-miss', baseRevision: 2, revision: 99 });
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 404);
  assert.equal(missing.code, 'SNAPSHOT_NOT_FOUND');

  const restored = restoreSnapshot(s1, {
    requestId: 'req-restore',
    baseRevision: 2,
    actorId: 'u1',
    now: 't-restore',
    revision: 1,
  });
  assert.equal(restored.ok, true);
  assert.equal(restored.state.revision, 3);
  assert.deepEqual(restored.state.data, { v: 1 });
  assert.deepEqual(restored.state.shots, [{ id: 's1', text: 'One' }]);
  assert.equal(listSnapshots(restored.state).length, 3);
});

test('P0-5: softDeleteShot moves shot to trash and restoreFromTrash restores original index', () => {
  const s0 = createDocumentState({
    id: 'doc-1',
    shots: [{ id: 's1', text: '1' }, { id: 's2', text: '2' }, { id: 's3', text: '3' }],
  });

  const delMissing = softDeleteShot(s0, { requestId: 'req-d0', baseRevision: 1, shotId: 's999' });
  assert.equal(delMissing.status, 404);
  assert.equal(delMissing.code, 'SHOT_NOT_FOUND');

  const del = softDeleteShot(s0, {
    requestId: 'req-d1',
    baseRevision: 1,
    actorId: 'u1',
    now: 't-del',
    shotId: 's2',
  });
  assert.equal(del.ok, true);
  assert.equal(del.state.revision, 2);
  assert.deepEqual(del.state.shots.map((s) => s.id), ['s1', 's3']);
  assert.equal(del.state.trash.length, 1);
  assert.equal(del.state.trash[0].originalIndex, 1);
  assert.equal(del.state.trash[0].deletedBy, 'u1');

  const resMissing = restoreFromTrash(del.state, { requestId: 'req-r0', baseRevision: 2, shotId: 's999' });
  assert.equal(resMissing.status, 404);
  assert.equal(resMissing.code, 'TRASH_ITEM_NOT_FOUND');

  const res = restoreFromTrash(del.state, {
    requestId: 'req-r1',
    baseRevision: 2,
    actorId: 'u1',
    now: 't-res',
    shotId: 's2',
  });
  assert.equal(res.ok, true);
  assert.equal(res.state.revision, 3);
  assert.deepEqual(res.state.shots.map((s) => s.id), ['s1', 's2', 's3']);
  assert.equal(res.state.trash.length, 0);

  // conflict if same id was re-added before restore
  const readded = applyRevision(del.state, {
    requestId: 'req-readd',
    baseRevision: 2,
    patch: { shotUpserts: [{ id: 's2', text: 'New 2' }] },
  }).state;
  const dupRestore = restoreFromTrash(readded, { requestId: 'req-r2', baseRevision: 3, shotId: 's2' });
  assert.equal(dupRestore.status, 409);
  assert.equal(dupRestore.code, 'SHOT_ALREADY_EXISTS');
});

test('P0-5: exportProjectPackage and importProjectPackage round-trip and detect tampering', () => {
  const s0 = createDocumentState({ id: 'doc-exp', projectId: 'proj-9', data: { lang: 'zh' }, shots: [{ id: 's1' }] });
  const s1 = applyRevision(s0, { requestId: 'req-1', baseRevision: 1, patch: { data: { lang: 'en' } } }).state;

  const pkg = exportProjectPackage(s1, { exportedAt: '2026-12-27T02:00:00Z' });
  assert.equal(pkg.format, 'reelnode-project');
  assert.equal(pkg.version, 1);
  assert.match(pkg.integrityHash, /^[0-9a-f]{16}$/);

  const imported = importProjectPackage(pkg);
  assert.equal(imported.ok, true);
  assert.equal(imported.status, 200);
  assert.deepEqual(imported.state, s1);

  const tampered = structuredClone(pkg);
  tampered.payload.data.lang = 'fr';
  const badHash = importProjectPackage(tampered);
  assert.equal(badHash.ok, false);
  assert.equal(badHash.status, 422);
  assert.equal(badHash.code, 'HASH_MISMATCH');

  const badFormat = importProjectPackage({ ...pkg, format: 'other' });
  assert.equal(badFormat.ok, false);
  assert.equal(badFormat.status, 422);
  assert.equal(badFormat.code, 'INVALID_PACKAGE');

  const badVersion = importProjectPackage({ ...pkg, version: 2 });
  assert.equal(badVersion.ok, false);
  assert.equal(badVersion.status, 422);
  assert.equal(badVersion.code, 'INVALID_PACKAGE');
});

test('P0-5: mergeDocumentEdits merges disjoint shots/keys, identical edits, and preserves deterministic order', () => {
  const base = {
    data: { title: 'Ep 1', fps: 24, keep: true },
    shots: [{ id: 's1', text: 'A' }, { id: 's2', text: 'B' }, { id: 's3', text: 'C' }],
  };
  const local = {
    data: { title: 'Ep 1 Local', fps: 24, keep: true, localKey: 'L' },
    shots: [{ id: 's1', text: 'A-local' }, { id: 's2', text: 'B-same' }, { id: 's4', text: 'D-local' }],
  };
  const remote = {
    data: { title: 'Ep 1', fps: 30, keep: true, remoteKey: 'R' },
    shots: [{ id: 's1', text: 'A' }, { id: 's2', text: 'B-same' }, { id: 's3', text: 'C' }, { id: 's5', text: 'E-remote' }],
  };
  const snaps = [structuredClone(base), structuredClone(local), structuredClone(remote)];

  const res = mergeDocumentEdits(base, local, remote);
  assert.equal(res.ok, true);
  assert.equal(res.status, 200);
  assert.deepEqual(res.conflicts, []);
  assert.deepEqual(res.document.data, {
    title: 'Ep 1 Local',
    fps: 30,
    keep: true,
    localKey: 'L',
    remoteKey: 'R',
  });
  // s3 deleted by local while unchanged on remote -> deleted
  assert.deepEqual(res.document.shots, [
    { id: 's1', text: 'A-local' },
    { id: 's2', text: 'B-same' },
    { id: 's4', text: 'D-local' },
    { id: 's5', text: 'E-remote' },
  ]);
  assert.deepEqual([base, local, remote], snaps);
});

test('P0-5: mergeDocumentEdits reports 409 conflicts for divergent shot edits, delete vs modify, and data key collisions', () => {
  const base = {
    data: { theme: 'dark', note: 'base' },
    shots: [{ id: 's1', text: 'A' }, { id: 's2', text: 'B' }],
  };
  const local = {
    data: { theme: 'light', note: 'base' },
    shots: [{ id: 's1', text: 'A-local' }], // deleted s2
  };
  const remote = {
    data: { theme: 'solar', note: 'base' },
    shots: [{ id: 's1', text: 'A-remote' }, { id: 's2', text: 'B-modified' }],
  };

  const res = mergeDocumentEdits(base, local, remote);
  assert.equal(res.ok, false);
  assert.equal(res.status, 409);
  assert.equal(res.code, 'MERGE_CONFLICT');
  assert.equal(res.document, null);
  assert.equal(res.conflicts.length, 3);

  const fieldConflict = res.conflicts.find((c) => c.field === 'theme');
  assert.deepEqual(fieldConflict, { field: 'theme', base: 'dark', local: 'light', remote: 'solar' });

  const s1Conflict = res.conflicts.find((c) => c.shotId === 's1');
  assert.equal(s1Conflict.local.text, 'A-local');
  assert.equal(s1Conflict.remote.text, 'A-remote');

  const s2Conflict = res.conflicts.find((c) => c.shotId === 's2');
  assert.equal(s2Conflict.local, null);
  assert.equal(s2Conflict.remote.text, 'B-modified');
});
