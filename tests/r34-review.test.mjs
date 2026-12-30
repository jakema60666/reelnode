import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  ALLOWED_REVIEWER_TYPES,
  createAgentTask,
  claimAgentTask,
  submitAgentAsset,
  requestAgentReview,
  decideAgentReview,
  listAgentEvents,
  listAgentTasks,
} from '../server/agentRuntime.mjs';
import { createJsonProjectStore } from '../server/core.mjs';

function setupFixture({ requireReviewOnNode = true, requireReviewOnTask = false } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r34-review-'));
  const store = createJsonProjectStore(tmpDir);
  store.save('proj_r34', {
    id: 'proj_r34',
    revision: 0,
    nodes: [
      {
        id: 'shot_1',
        type: 'video',
        data: { takes: [], requireReview: requireReviewOnNode },
      },
    ],
    edges: [],
  });
  const inboxDir = path.join(tmpDir, 'projects', 'proj_r34', 'bridge', 'inbox');
  fs.mkdirSync(inboxDir, { recursive: true });
  fs.writeFileSync(path.join(inboxDir, 'take1.mp4'), Buffer.from('fake-mp4-content'));

  const created = createAgentTask(tmpDir, {
    taskId: 'task_r34_1',
    projectId: 'proj_r34',
    nodeId: 'shot_1',
    prompt: 'Shot 1 test',
    requireReview: requireReviewOnTask,
  });
  assert.equal(created.ok, true);
  assert.equal(claimAgentTask(tmpDir, 'task_r34_1', { agentId: 'muse-1' }).ok, true);
  const sub = submitAgentAsset(tmpDir, store, 'task_r34_1', {
    agentId: 'muse-1',
    filePath: 'bridge/inbox/take1.mp4',
  });
  assert.equal(sub.ok, true);
  if (requireReviewOnNode || requireReviewOnTask) {
    assert.equal(sub.task.status, 'awaiting_review');
  } else {
    assert.equal(requestAgentReview(tmpDir, 'task_r34_1', { agentId: 'muse-1', summary: 'ready for QA' }).ok, true);
  }
  return { tmpDir, store };
}

test('r34-review: blocks self-approval by submitter and agent type with 403 and logs agent.review_blocked', () => {
  const { tmpDir, store } = setupFixture({ requireReviewOnNode: false, requireReviewOnTask: false });
  try {
    // Same reviewerId as submitter (even if spoofing reviewerType=human with verified humanProof)
    const selfHumanSpoof = decideAgentReview(tmpDir, store, 'shot_1', {
      projectId: 'proj_r34',
      decision: 'approve',
      reviewerId: 'muse-1',
      reviewerType: 'human',
      humanProof: true,
    });
    assert.equal(selfHumanSpoof.ok, false);
    assert.equal(selfHumanSpoof.status, 403);
    assert.equal(selfHumanSpoof.error, 'SELF_APPROVAL_BLOCKED');

    // Case-insensitive submitter ID match
    const selfCaseSpoof = decideAgentReview(tmpDir, store, 'shot_1', {
      projectId: 'proj_r34',
      decision: 'approve',
      reviewerId: '  Muse-1  ',
      reviewerType: 'human',
      humanProof: true,
    });
    assert.equal(selfCaseSpoof.ok, false);
    assert.equal(selfCaseSpoof.status, 403);
    assert.equal(selfCaseSpoof.error, 'SELF_APPROVAL_BLOCKED');

    // Different reviewerId, but reviewerType === 'agent'
    const otherAgent = decideAgentReview(tmpDir, store, 'shot_1', {
      projectId: 'proj_r34',
      decision: 'approve',
      reviewerId: 'agent-peer-2',
      reviewerType: 'agent',
    });
    assert.equal(otherAgent.ok, false);
    assert.equal(otherAgent.status, 403);
    assert.equal(otherAgent.error, 'SELF_APPROVAL_BLOCKED');

    // Verify blocked approve left task & project untouched
    const task = listAgentTasks(tmpDir, { projectId: 'proj_r34' }).tasks[0];
    assert.equal(task.status, 'awaiting_review');
    assert.equal(task.reviewHistory.length, 0);
    assert.equal(store.get('proj_r34').revision, 1);

    // Verify 3 agent.review_blocked audit events recorded
    const blockedEvents = listAgentEvents(tmpDir, { projectId: 'proj_r34' })
      .events.filter((e) => e.type === 'agent.review_blocked');
    assert.equal(blockedEvents.length, 3);
    assert.ok(blockedEvents.every((e) => e.reason === 'SELF_APPROVAL_BLOCKED'));
    assert.equal(blockedEvents[0].submittedBy, 'muse-1');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('r34-review: blocks unclaimed task requester from approving own review request', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r34-req-'));
  try {
    const store = createJsonProjectStore(tmpDir);
    store.save('proj_r34', {
      id: 'proj_r34',
      revision: 0,
      nodes: [{ id: 'shot_x', type: 'video', data: { takes: [] } }],
      edges: [],
    });
    createAgentTask(tmpDir, {
      taskId: 'task_unclaimed',
      projectId: 'proj_r34',
      nodeId: 'shot_x',
      prompt: 'unclaimed',
    });
    assert.equal(requestAgentReview(tmpDir, 'task_unclaimed', { agentId: 'writer-1', summary: 'self req' }).ok, true);

    const blocked = decideAgentReview(tmpDir, store, 'shot_x', {
      projectId: 'proj_r34',
      decision: 'approve',
      reviewerId: 'writer-1',
      reviewerType: 'human',
      humanProof: true,
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.status, 403);
    assert.equal(blocked.error, 'SELF_APPROVAL_BLOCKED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('r34-review: qa_agent can only reject when requireReview is true (node or task)', () => {
  for (const flags of [
    { requireReviewOnNode: true, requireReviewOnTask: false },
    { requireReviewOnNode: false, requireReviewOnTask: true },
  ]) {
    const { tmpDir, store } = setupFixture(flags);
    try {
      // qa_agent approve blocked with 403 HUMAN_REVIEW_REQUIRED
      const qaApprove = decideAgentReview(tmpDir, store, 'shot_1', {
        projectId: 'proj_r34',
        decision: 'approve',
        reviewerId: 'continuity-qa-bot',
        reviewerType: 'qa_agent',
      });
      assert.equal(qaApprove.ok, false);
      assert.equal(qaApprove.status, 403);
      assert.equal(qaApprove.error, 'HUMAN_REVIEW_REQUIRED');

      // Submitter qa_agent still hits SELF_APPROVAL_BLOCKED first
      const selfQa = decideAgentReview(tmpDir, store, 'shot_1', {
        projectId: 'proj_r34',
        decision: 'approve',
        reviewerId: 'muse-1',
        reviewerType: 'qa_agent',
      });
      assert.equal(selfQa.ok, false);
      assert.equal(selfQa.status, 403);
      assert.equal(selfQa.error, 'SELF_APPROVAL_BLOCKED');

      // Verify blocked events recorded
      const blockedEvents = listAgentEvents(tmpDir, { projectId: 'proj_r34' })
        .events.filter((e) => e.type === 'agent.review_blocked');
      assert.equal(blockedEvents.length, 2);
      assert.equal(blockedEvents[0].reason, 'HUMAN_REVIEW_REQUIRED');
      assert.equal(blockedEvents[1].reason, 'SELF_APPROVAL_BLOCKED');

      // qa_agent reject succeeds and re-queues task
      const qaReject = decideAgentReview(tmpDir, store, 'shot_1', {
        projectId: 'proj_r34',
        decision: 'reject',
        feedback: '主体服装色温偏差',
        reviewerId: 'continuity-qa-bot',
        reviewerType: 'qa_agent',
      });
      assert.equal(qaReject.ok, true);
      assert.equal(qaReject.status, 200);
      assert.equal(qaReject.task.status, 'pending');
      assert.equal(qaReject.task.claimedBy, null);
      assert.equal(qaReject.task.reviewHistory[0].reviewerId, 'continuity-qa-bot');
      assert.equal(qaReject.task.reviewHistory[0].reviewerType, 'qa_agent');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});

test('r34-review: qa_agent can approve when requireReview is false and not submitter', () => {
  const { tmpDir, store } = setupFixture({ requireReviewOnNode: false, requireReviewOnTask: false });
  try {
    const res = decideAgentReview(tmpDir, store, 'shot_1', {
      projectId: 'proj_r34',
      decision: 'approve',
      feedback: 'QA passed',
      reviewerId: 'qa-bot-1',
      reviewerType: 'qa_agent',
      requireReviewerId: true,
    });
    assert.equal(res.ok, true);
    assert.equal(res.task.status, 'done');
    assert.equal(res.event.reviewerId, 'qa-bot-1');
    assert.equal(res.event.reviewerType, 'qa_agent');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('r34-review: human reviewer approves requireReview task and requireReviewerId enforces non-empty ID', () => {
  const { tmpDir, store } = setupFixture({ requireReviewOnNode: true, requireReviewOnTask: false });
  try {
    assert.ok(ALLOWED_REVIEWER_TYPES.has('human'));
    assert.ok(ALLOWED_REVIEWER_TYPES.has('qa_agent'));
    assert.ok(ALLOWED_REVIEWER_TYPES.has('agent'));

    // Invalid reviewerType -> 400
    const badType = decideAgentReview(tmpDir, store, 'shot_1', {
      projectId: 'proj_r34',
      decision: 'approve',
      reviewerId: 'alice',
      reviewerType: 'bot',
    });
    assert.equal(badType.ok, false);
    assert.equal(badType.status, 400);
    assert.equal(badType.error, 'INVALID_REVIEWER_TYPE');

    // requireReviewerId=true with missing/blank reviewerId -> 400
    const missingId = decideAgentReview(tmpDir, store, 'shot_1', {
      projectId: 'proj_r34',
      decision: 'approve',
      reviewerId: '   ',
      reviewerType: 'human',
      requireReviewerId: true,
    });
    assert.equal(missingId.ok, false);
    assert.equal(missingId.status, 400);
    assert.equal(missingId.error, 'MISSING_REVIEWER_ID');

    // Human reviewer approves -> 200 (requires humanProof=true)
    const ok = decideAgentReview(tmpDir, store, 'shot_1', {
      projectId: 'proj_r34',
      decision: 'approve',
      feedback: 'LGTM',
      reviewerId: 'director-alice',
      reviewerType: 'human',
      humanProof: true,
      requireReviewerId: true,
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.status, 200);
    assert.equal(ok.task.status, 'done');
    assert.equal(ok.task.reviewHistory[0].reviewerId, 'director-alice');
    assert.equal(ok.task.reviewHistory[0].reviewerType, 'human');
    assert.equal(ok.event.type, 'agent.review_decided');
    assert.equal(ok.event.reviewerId, 'director-alice');
    assert.equal(ok.event.reviewerType, 'human');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('r34-review: fails closed when reviewerType, reviewerId, or humanProof are omitted', () => {
  const { tmpDir, store } = setupFixture({ requireReviewOnNode: true, requireReviewOnTask: false });
  try {
    const missingType = decideAgentReview(tmpDir, store, 'shot_1', {
      projectId: 'proj_r34',
      decision: 'approve',
      feedback: 'legacy approve',
    });
    assert.equal(missingType.ok, false);
    assert.equal(missingType.status, 400);
    assert.equal(missingType.error, 'MISSING_REVIEWER_TYPE');

    const missingId = decideAgentReview(tmpDir, store, 'shot_1', {
      projectId: 'proj_r34',
      decision: 'approve',
      reviewerType: 'human',
      humanProof: true,
    });
    assert.equal(missingId.ok, false);
    assert.equal(missingId.status, 400);
    assert.equal(missingId.error, 'MISSING_REVIEWER_ID');

    const missingProof = decideAgentReview(tmpDir, store, 'shot_1', {
      projectId: 'proj_r34',
      decision: 'approve',
      reviewerType: 'human',
      reviewerId: 'director-alice',
    });
    assert.equal(missingProof.ok, false);
    assert.equal(missingProof.status, 403);
    assert.equal(missingProof.error, 'HUMAN_PROOF_REQUIRED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
