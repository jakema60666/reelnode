import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  FIXED_MODALITY_ENGINES,
  getFixedEngine,
  classifyFailure,
  computeBackoffDelayMs,
  getRetryDecision,
  computeCheckpointResume,
} from '../src/core/executorProtocol.js';
import {
  registerExecutor,
  listExecutors,
  enqueueQueueTask,
  claimQueueTask,
  heartbeatQueueTask,
  completeQueueTask,
  failQueueTask,
  releaseQueueTaskLease,
  resumeQueueTask,
  reclaimExpiredLeases,
} from '../server/taskQueue.mjs';

function makeTmpDir(prefix = 'reelnode-r41-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('P1 Executor Protocol — Fixed Engine Mapping', () => {
  it('hardcodes image to Gemini and video to Flow', () => {
    assert.equal(FIXED_MODALITY_ENGINES.image.provider, 'gemini');
    assert.equal(FIXED_MODALITY_ENGINES.image.engineId, 'nano-banana-3-web');
    assert.equal(FIXED_MODALITY_ENGINES.video.provider, 'flow');
    assert.equal(FIXED_MODALITY_ENGINES.video.engineId, 'flow-veo-web');
    assert.equal(getFixedEngine('image').provider, 'gemini');
    assert.equal(getFixedEngine('video').provider, 'flow');
    assert.equal(getFixedEngine('IMAGE').engineId, 'nano-banana-3-web');
    assert.equal(getFixedEngine('VIDEO').engineId, 'flow-veo-web');
    assert.equal(getFixedEngine('unknown').provider, 'gemini');
  });

  it('ignores attempted engine overrides on enqueue and resume', () => {
    const dir = makeTmpDir();
    try {
      const img = enqueueQueueTask(dir, {
        modality: 'image',
        title: '角色四视图',
        engineId: 'some-other-engine',
        provider: 'other',
        autoStart: false,
      });
      assert.equal(img.task.provider, 'gemini');
      assert.equal(img.task.engineId, 'nano-banana-3-web');

      const vid = enqueueQueueTask(dir, {
        modality: 'video',
        title: '镜头 #1',
        engineId: 'kling-override',
        provider: 'kling',
        autoStart: false,
      });
      assert.equal(vid.task.provider, 'flow');
      assert.equal(vid.task.engineId, 'flow-veo-web');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('P1 Executor Protocol — Failure Taxonomy & Backoff', () => {
  it('classifies all 6 failure kinds accurately', () => {
    assert.equal(classifyFailure({ statusCode: 429, message: 'rate limit' }).kind, 'transient');
    assert.equal(classifyFailure('network timeout ETIMEDOUT').kind, 'transient');
    assert.equal(classifyFailure({ statusCode: 401, message: 'Unauthorized' }).kind, 'auth');
    assert.equal(classifyFailure('cookie session expired, please login').kind, 'auth');
    assert.equal(classifyFailure('daily quota exhausted').kind, 'quota');
    assert.equal(classifyFailure('content policy violation: safety blocked').kind, 'content_policy');
    assert.equal(classifyFailure({ statusCode: 400, message: 'missing prompt' }).kind, 'invalid_input');
    assert.equal(classifyFailure('weird cosmic ray').kind, 'unknown');
  });

  it('computes exponential backoff and respects maxAttempts boundary', () => {
    assert.equal(computeBackoffDelayMs(1, { baseDelayMs: 2000, maxDelayMs: 60000 }), 2000);
    assert.equal(computeBackoffDelayMs(2, { baseDelayMs: 2000, maxDelayMs: 60000 }), 4000);
    assert.equal(computeBackoffDelayMs(3, { baseDelayMs: 2000, maxDelayMs: 60000 }), 8000);
    assert.equal(computeBackoffDelayMs(10, { baseDelayMs: 2000, maxDelayMs: 60000 }), 60000);

    const t0 = '2026-12-26T00:00:00.000Z';
    const d1 = getRetryDecision('429 rate limit', 1, { maxAttempts: 3, baseDelayMs: 2000, now: t0 });
    assert.equal(d1.shouldAutoRetry, true);
    assert.equal(d1.nextPhase, 'retry_wait');
    assert.equal(d1.needsHuman, false);
    assert.equal(d1.nextRetryAt, '2026-12-26T00:00:02.000Z');

    const d3 = getRetryDecision('429 rate limit', 3, { maxAttempts: 3, baseDelayMs: 2000, now: t0 });
    assert.equal(d3.shouldAutoRetry, false);
    assert.equal(d3.exhausted, true);
    assert.equal(d3.nextPhase, 'failed');
    assert.equal(d3.needsHuman, true);
  });

  it('intercepts non-retryable errors without auto-retry', () => {
    const auth = getRetryDecision('401 session expired', 1, { maxAttempts: 5 });
    assert.equal(auth.shouldAutoRetry, false);
    assert.equal(auth.nextPhase, 'failed');
    assert.equal(auth.needsHuman, true);

    const quota = getRetryDecision('quota exhausted', 1, { maxAttempts: 5 });
    assert.equal(quota.shouldAutoRetry, false);
    assert.equal(quota.nextPhase, 'paused');
    assert.equal(quota.needsHuman, true);

    const policy = getRetryDecision('content_policy blocked', 1, { maxAttempts: 5 });
    assert.equal(policy.shouldAutoRetry, false);
    assert.equal(policy.needsHuman, true);

    const invalid = getRetryDecision('invalid input param', 1, { maxAttempts: 5 });
    assert.equal(invalid.shouldAutoRetry, false);
    assert.equal(invalid.needsHuman, true);
  });
});

describe('P1 Executor Protocol — Lease, Heartbeat, Complete, Fail & Resume', () => {
  it('enforces lease mutual exclusion and supports heartbeat renewal + checkpoint merge', () => {
    const dir = makeTmpDir();
    try {
      const t0 = '2026-12-26T01:00:00.000Z';
      const enq = enqueueQueueTask(dir, { modality: 'image', title: '女主设定', autoStart: false });
      const taskId = enq.task.id;

      const c1 = claimQueueTask(dir, { taskId, executorId: 'worker-a', leaseMs: 10_000, now: t0 });
      assert.equal(c1.ok, true);
      assert.equal(c1.claimed, true);
      assert.equal(c1.task.phase, 'claimed');
      assert.equal(c1.task.provider, 'gemini');

      // Worker B cannot steal active lease
      const c2 = claimQueueTask(dir, { taskId, executorId: 'worker-b', leaseMs: 10_000, now: '2026-12-26T01:00:05.000Z' });
      assert.equal(c2.ok, false);
      assert.equal(c2.status, 409);
      assert.equal(c2.error, 'LEASE_HELD');

      // Wrong leaseToken rejected on heartbeat
      const badHb = heartbeatQueueTask(dir, taskId, { executorId: 'worker-a', leaseToken: 'wrong', now: '2026-12-26T01:00:05.000Z' });
      assert.equal(badHb.ok, false);
      assert.equal(badHb.error, 'LEASE_TOKEN_MISMATCH');

      // Valid heartbeat extends lease and merges checkpoint
      const hb = heartbeatQueueTask(dir, taskId, {
        executorId: 'worker-a',
        leaseToken: c1.leaseToken,
        leaseMs: 20_000,
        checkpoint: { step: 2, totalSteps: 3, lastCompletedStep: 'step_2_render', data: { draftId: 'd1' } },
        now: '2026-12-26T01:00:06.000Z',
      });
      assert.equal(hb.ok, true);
      assert.equal(hb.task.phase, 'running');
      assert.equal(hb.task.lastCompletedStep, 'step_2_render');
      assert.equal(hb.task.checkpoint.step, 2);
      assert.equal(hb.task.checkpoint.data.draftId, 'd1');
      assert.equal(hb.task.progress, 67);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('supports idempotent completion callback and rejects conflicting keys', () => {
    const dir = makeTmpDir();
    try {
      const enq = enqueueQueueTask(dir, { modality: 'video', title: '开场镜头', autoStart: false });
      const taskId = enq.task.id;
      const claim = claimQueueTask(dir, { taskId, executorId: 'worker-v' });
      const done1 = completeQueueTask(dir, taskId, {
        executorId: 'worker-v',
        leaseToken: claim.leaseToken,
        idempotencyKey: 'idem-001',
        result: { url: '/media/shot1.mp4' },
      });
      assert.equal(done1.ok, true);
      assert.equal(done1.idempotent, false);
      assert.equal(done1.task.status, 'succeeded');
      assert.equal(done1.task.phase, 'completed');
      assert.equal(done1.task.result.provider, 'flow');

      // Duplicate callback with same key is idempotent
      const done2 = completeQueueTask(dir, taskId, {
        executorId: 'worker-v',
        leaseToken: claim.leaseToken,
        idempotencyKey: 'idem-001',
      });
      assert.equal(done2.ok, true);
      assert.equal(done2.idempotent, true);

      // Conflicting key rejected
      const doneConflict = completeQueueTask(dir, taskId, {
        executorId: 'worker-v',
        idempotencyKey: 'idem-999',
      });
      assert.equal(doneConflict.ok, false);
      assert.equal(doneConflict.status, 409);
      assert.equal(doneConflict.error, 'IDEMPOTENCY_KEY_CONFLICT');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('blocks reclaim during transient retry cooldown and recovers expired leases preserving checkpoint', () => {
    const dir = makeTmpDir();
    try {
      const t0 = '2026-12-26T02:00:00.000Z';
      const enq = enqueueQueueTask(dir, { modality: 'image', title: '场景图', maxAttempts: 2, autoStart: false });
      const taskId = enq.task.id;

      const c1 = claimQueueTask(dir, { taskId, executorId: 'w1', leaseMs: 10_000, now: t0 });
      heartbeatQueueTask(dir, taskId, {
        executorId: 'w1',
        leaseToken: c1.leaseToken,
        checkpoint: { step: 1, totalSteps: 3, lastCompletedStep: 'step_1_prep' },
        now: '2026-12-26T02:00:01.000Z',
      });

      // Transient failure -> retry_wait with cooldown
      const fail1 = failQueueTask(dir, taskId, {
        executorId: 'w1',
        leaseToken: c1.leaseToken,
        error: '503 service unavailable',
        baseDelayMs: 5_000,
        now: '2026-12-26T02:00:02.000Z',
      });
      assert.equal(fail1.ok, true);
      assert.equal(fail1.task.phase, 'retry_wait');
      assert.equal(fail1.task.status, 'queued');
      assert.equal(fail1.task.lastCompletedStep, 'step_1_prep');

      // Early claim blocked
      const early = claimQueueTask(dir, { taskId, executorId: 'w2', now: '2026-12-26T02:00:04.000Z' });
      assert.equal(early.ok, false);
      assert.equal(early.error, 'RETRY_COOLDOWN');

      // After cooldown, claim succeeds and preserves checkpoint
      const c2 = claimQueueTask(dir, { taskId, executorId: 'w2', leaseMs: 10_000, now: '2026-12-26T02:00:08.000Z' });
      assert.equal(c2.ok, true);
      assert.equal(c2.resumeFrom.lastCompletedStep, 'step_1_prep');
      assert.equal(c2.task.attempts, 2);

      // Lease expires -> reclaimExpiredLeases sweeps back to queued preserving checkpoint
      const swept = reclaimExpiredLeases(dir, { now: '2026-12-26T02:01:00.000Z' });
      assert.equal(swept.reclaimedCount, 1);
      assert.deepEqual(swept.reclaimedIds, [taskId]);

      const c3 = claimQueueTask(dir, { taskId, executorId: 'w3', leaseMs: 10_000, now: '2026-12-26T02:01:01.000Z' });
      assert.equal(c3.ok, true);
      assert.equal(c3.resumeFrom.completedStep, 1);
      assert.equal(computeCheckpointResume(c3.task).resumeFromStep, 2);

      // Exhausted transient failure -> failed + needsHuman
      const fail2 = failQueueTask(dir, taskId, {
        executorId: 'w3',
        leaseToken: c3.leaseToken,
        error: 'timeout again',
        now: '2026-12-26T02:01:02.000Z',
      });
      assert.equal(fail2.task.status, 'failed');
      assert.equal(fail2.task.phase, 'failed');
      assert.equal(fail2.task.needsHuman, true);

      // Manual resume clears error/needsHuman and keeps checkpoint
      const res = resumeQueueTask(dir, taskId, { now: '2026-12-26T02:01:05.000Z' });
      assert.equal(res.ok, true);
      assert.equal(res.task.status, 'queued');
      assert.equal(res.task.needsHuman, false);
      assert.equal(res.resumeFrom.lastCompletedStep, 'step_1_prep');

      // Release lease keeps checkpoint too (and requires valid leaseToken fail-closed)
      const c4 = claimQueueTask(dir, { taskId, executorId: 'w4', now: '2026-12-26T02:01:06.000Z' });
      const relNoToken = releaseQueueTaskLease(dir, taskId, { executorId: 'w4', reason: 'missing token' });
      assert.equal(relNoToken.ok, false);
      assert.equal(relNoToken.error, 'LEASE_TOKEN_REQUIRED');
      const rel = releaseQueueTaskLease(dir, taskId, { executorId: 'w4', leaseToken: c4.leaseToken, reason: 'worker shutdown' });
      assert.equal(rel.ok, true);
      assert.equal(rel.task.status, 'queued');
      assert.equal(rel.resumeFrom.lastCompletedStep, 'step_1_prep');
      assert.equal(c4.task.provider, 'gemini');

      // Registered executors visible
      registerExecutor(dir, { executorId: 'w4', label: 'Worker 4' });
      const exList = listExecutors(dir);
      assert.equal(exList.ok, true);
      assert.equal(exList.fixedEngines.image.provider, 'gemini');
      assert.equal(exList.fixedEngines.video.provider, 'flow');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('P1 Executor Protocol — HTTP API & UI Static Contract', () => {
  let serverProc;
  let dataDir;
  let baseUrl;

  before(async () => {
    dataDir = makeTmpDir('reelnode-r41-http-');
    const port = 18700 + Math.floor(Math.random() * 200);
    baseUrl = `http://127.0.0.1:${port}`;
    serverProc = spawn(process.execPath, ['server/index.mjs'], {
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir },
      stdio: 'ignore',
    });
    for (let i = 0; i < 40; i += 1) {
      try {
        const r = await fetch(`${baseUrl}/api/executors`);
        if (r.ok) return;
      } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('Server did not start in time');
  });

  after(() => {
    if (serverProc && !serverProc.killed) serverProc.kill('SIGTERM');
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('serves executor protocol endpoints end-to-end with fixed Gemini/Flow mapping', async () => {
    const reg = await fetch(`${baseUrl}/api/executors/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ executorId: 'http-exec-1', label: 'HTTP Exec' }),
    }).then((r) => r.json());
    assert.equal(reg.ok, true);
    assert.equal(reg.fixedEngines.image.provider, 'gemini');
    assert.equal(reg.fixedEngines.video.provider, 'flow');

    const enq = await fetch(`${baseUrl}/api/queue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ modality: 'video', title: 'HTTP 视频测试', autoStart: false }),
    }).then((r) => r.json());
    assert.equal(enq.ok, true);
    assert.equal(enq.task.provider, 'flow');
    assert.equal(enq.task.engineId, 'flow-veo-web');

    const taskId = enq.task.id;
    const claim = await fetch(`${baseUrl}/api/queue/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId, executorId: 'http-exec-1' }),
    }).then((r) => r.json());
    assert.equal(claim.ok, true);
    assert.equal(claim.claimed, true);

    const hb = await fetch(`${baseUrl}/api/queue/${encodeURIComponent(taskId)}/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        executorId: 'http-exec-1',
        leaseToken: claim.leaseToken,
        checkpoint: { step: 2, totalSteps: 3, lastCompletedStep: 'step_2_flow_submit' },
      }),
    }).then((r) => r.json());
    assert.equal(hb.ok, true);
    assert.equal(hb.task.lastCompletedStep, 'step_2_flow_submit');

    const fail = await fetch(`${baseUrl}/api/queue/${encodeURIComponent(taskId)}/fail`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        executorId: 'http-exec-1',
        leaseToken: claim.leaseToken,
        kind: 'auth',
        error: '401 login required',
      }),
    }).then((r) => r.json());
    assert.equal(fail.ok, true);
    assert.equal(fail.task.needsHuman, true);
    assert.equal(fail.task.failureKind, 'auth');

    const resume = await fetch(`${baseUrl}/api/queue/${encodeURIComponent(taskId)}/resume`, {
      method: 'POST',
    }).then((r) => r.json());
    assert.equal(resume.ok, true);
    assert.equal(resume.resumeFrom.lastCompletedStep, 'step_2_flow_submit');

    const claim2 = await fetch(`${baseUrl}/api/queue/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId, executorId: 'http-exec-1' }),
    }).then((r) => r.json());
    const done = await fetch(`${baseUrl}/api/queue/${encodeURIComponent(taskId)}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        executorId: 'http-exec-1',
        leaseToken: claim2.leaseToken,
        idempotencyKey: 'http-idem-1',
        result: { url: '/media/ok.mp4' },
      }),
    }).then((r) => r.json());
    assert.equal(done.ok, true);
    assert.equal(done.task.status, 'succeeded');

    const uiJs = fs.readFileSync(path.resolve('canvas/mvp-yingce-parity.js'), 'utf-8');
    assert.match(uiJs, /生图 → Gemini/);
    assert.match(uiJs, /视频 → Flow/);
    assert.doesNotMatch(uiJs, /data-exec-route-mod/);
  });
});
