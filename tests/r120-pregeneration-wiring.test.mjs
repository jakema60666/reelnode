import test from 'node:test';
import assert from 'node:assert/strict';
import { createOrder, proposeBridgeTask, applyApprovedBridgeProposal } from '../src/core/orderPipeline.js';
import { checkPreGenerationGate } from '../src/core/dispatchGates.js';
import { triageReworkFailure, summarizeReworkLessons } from '../src/core/reviewRework.js';

const seg = (shots) => [{ id: 'SEG1', seamMode: 'hardcut', shots }];

test('r120: explicit causal foreshadow break blocks order creation', () => {
  const r = createOrder({
    id: 'o-causal', causalGate: true,
    segments: seg([{ id: 'S1', dialogue: '走', dialogueVerbatim: '走', causal: { foreshadows: ['hook-a'] } }]),
  });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /FORESHADOW/.test(e)), JSON.stringify(r.errors));
});

test('r120: legacy order without causal data not blocked, warnings attached', () => {
  const r = createOrder({
    id: 'o-legacy', genre: 'romance',
    segments: seg([{ id: 'S1', dialogue: '他重创未愈', dialogueVerbatim: '他重创未愈' }]),
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.order.preGeneration);
  assert.ok(Array.isArray(r.warnings));
});

test('r120: pre-generation gate reports genre and pronunciation', () => {
  const g = checkPreGenerationGate({ genre: 'action', segments: seg([{ id: 'S1', dialogueVerbatim: '行长来了' }]) });
  assert.equal(g.ok, true);
  assert.ok(g.genreProfile);
});

test('r120: bridge proposal does not enqueue until user approves', () => {
  const order = { status: 'qc', tasks: [{ segmentId: 'SEG2', status: 'done', artifact: 'a.mp4' }] };
  const p = proposeBridgeTask(order, { anchorShotId: 'SEG2', failureCount: 2 });
  assert.equal(p.ok, true);
  assert.equal(order.tasks.length, 1);
  assert.equal(applyApprovedBridgeProposal(order, p.proposal.id, { role: 'agent' }).ok, false);
  const a = applyApprovedBridgeProposal(order, p.proposal.id, { role: 'user' });
  assert.equal(a.ok, true);
  assert.equal(order.tasks[1].segmentId, 'SEG2-b1');
  assert.equal(order.status, 'running');
});

test('r120: triage carries bridge escalation and seed lessons filter pure seed', () => {
  const t = triageReworkFailure({ issueType: 'physics_float', failureCount: 2, diagnosis: 'motion_lock' });
  assert.equal(t.bridgeEscalation.escalate, true);
  const lessons = summarizeReworkLessons([
    { attribution: ['seed'], confidence: 0.9 },
    { attribution: ['prompt'], confidence: 0.8 },
  ]);
  assert.equal(lessons.kept.length, 1);
  assert.equal(lessons.kept[0].status, 'candidate');
});
