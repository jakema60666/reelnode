import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  resolveTaskEngine,
  validateEngineOverride,
  formatEngineErrorMessage,
} from '../src/core/executorProtocol.js';
import {
  enqueueQueueTask,
  claimQueueTask,
  heartbeatQueueTask,
  completeQueueTask,
  failQueueTask,
  retryQueueTask,
  resumeQueueTask,
  listQueueTasks,
} from '../server/taskQueue.mjs';

function makeTmpDir(prefix = 'reelnode-r54-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('R54 #2 — Engine Override Protocol & Routing', () => {
  it('defaults image to Gemini and video to Flow with overrideApplied=false', () => {
    const img = resolveTaskEngine({ modality: 'image' });
    assert.equal(img.ok, true);
    assert.equal(img.provider, 'gemini');
    assert.equal(img.engineId, 'nano-banana-3-web');
    assert.equal(img.overrideApplied, false);
    assert.equal(img.engineOverride, '');
    assert.equal(img.displayLabel, '默认 · Gemini');

    const vid = resolveTaskEngine({ modality: 'video' });
    assert.equal(vid.ok, true);
    assert.equal(vid.provider, 'flow');
    assert.equal(vid.engineId, 'flow-veo-web');
    assert.equal(vid.overrideApplied, false);
    assert.equal(vid.displayLabel, 'Flow');
  });

  it('routes image tasks with whitelisted gpt-image override (and gpt-image-1 alias)', () => {
    const gpt = resolveTaskEngine({ modality: 'image', engineOverride: 'gpt-image' });
    assert.equal(gpt.ok, true);
    assert.equal(gpt.provider, 'openai');
    assert.equal(gpt.engineId, 'gpt-image-1');
    assert.equal(gpt.effectiveEngine, 'gpt-image');
    assert.equal(gpt.engineOverride, 'gpt-image');
    assert.equal(gpt.overrideApplied, true);
    assert.equal(gpt.engineLabel, 'GPT 生图');
    assert.equal(gpt.displayLabel, 'Override · GPT 生图');

    const alias = resolveTaskEngine({ modality: 'image', engineOverride: 'gpt-image-1' });
    assert.equal(alias.ok, true);
    assert.equal(alias.engineOverride, 'gpt-image');
    assert.equal(alias.overrideApplied, true);
  });

  it('rejects invalid override values and video misuse with 400 error codes', () => {
    const bad = validateEngineOverride('image', 'unknown-engine');
    assert.equal(bad.ok, false);
    assert.equal(bad.status, 400);
    assert.equal(bad.code, 'INVALID_ENGINE_OVERRIDE');

    const mismatch = validateEngineOverride('video', 'gpt-image');
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.status, 400);
    assert.equal(mismatch.code, 'ENGINE_OVERRIDE_MODALITY_MISMATCH');

    const textMismatch = validateEngineOverride('text', 'gpt-image');
    assert.equal(textMismatch.ok, false);
    assert.equal(textMismatch.status, 400);
    assert.equal(textMismatch.code, 'ENGINE_OVERRIDE_MODALITY_MISMATCH');
  });

  it('formats GPT Image errors unambiguously without double-prefixing', () => {
    assert.equal(formatEngineErrorMessage('gpt-image', 'quota exhausted'), '[GPT 生图] quota exhausted');
    assert.equal(formatEngineErrorMessage('gpt-image', '[GPT 生图] auth failed'), '[GPT 生图] auth failed');
  });
});

describe('R54 #2 — Task Queue Lifecycle, Persistence, Error & Retry Paths', () => {
  it('propagates effectiveEngine and engineOverride across enqueue -> claim -> heartbeat -> complete and persists on disk', () => {
    const dir = makeTmpDir();
    try {
      const enq = enqueueQueueTask(dir, {
        modality: 'image',
        title: 'GPT 分镜主图',
        nodeId: 'n_img_1',
        engineOverride: 'gpt-image',
        autoStart: false,
      });
      assert.equal(enq.ok, true);
      assert.equal(enq.task.provider, 'openai');
      assert.equal(enq.task.engineId, 'gpt-image-1');
      assert.equal(enq.task.effectiveEngine, 'gpt-image');
      assert.equal(enq.task.engineOverride, 'gpt-image');
      assert.equal(enq.task.overrideApplied, true);
      assert.equal(enq.task.displayLabel, 'Override · GPT 生图');

      const taskId = enq.task.id;

      // Claim WITHOUT passing engineOverride must preserve gpt-image (never reset to Gemini)
      const claimed = claimQueueTask(dir, { taskId, executorId: 'exec-gpt-1' });
      assert.equal(claimed.ok, true);
      assert.equal(claimed.task.provider, 'openai');
      assert.equal(claimed.task.effectiveEngine, 'gpt-image');
      assert.equal(claimed.task.engineOverride, 'gpt-image');
      assert.equal(claimed.task.overrideApplied, true);

      // Heartbeat preserves override
      const hb = heartbeatQueueTask(dir, taskId, {
        executorId: 'exec-gpt-1',
        leaseToken: claimed.leaseToken,
        checkpoint: { step: 2, totalSteps: 3, lastCompletedStep: 'step_2_gpt_render' },
      });
      assert.equal(hb.ok, true);
      assert.equal(hb.task.effectiveEngine, 'gpt-image');
      assert.equal(hb.task.overrideApplied, true);

      // Complete records effectiveEngine in result
      const done = completeQueueTask(dir, taskId, {
        executorId: 'exec-gpt-1',
        leaseToken: claimed.leaseToken,
        idempotencyKey: 'gpt-idem-1',
        result: { url: '/media/gpt.png' },
      });
      assert.equal(done.ok, true);
      assert.equal(done.task.result.provider, 'openai');
      assert.equal(done.task.result.engineId, 'gpt-image-1');
      assert.equal(done.task.result.effectiveEngine, 'gpt-image');
      assert.equal(done.task.result.overrideApplied, true);

      // Persisted state check
      const persisted = listQueueTasks(dir).tasks.find((t) => t.id === taskId);
      assert.equal(persisted.engineOverride, 'gpt-image');
      assert.equal(persisted.effectiveEngine, 'gpt-image');
      assert.equal(persisted.overrideApplied, true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects invalid override and video+gpt-image on enqueue and claim', () => {
    const dir = makeTmpDir();
    try {
      const badEnq = enqueueQueueTask(dir, { modality: 'image', title: 'Bad', engineOverride: 'flux-pro', autoStart: false });
      assert.equal(badEnq.ok, false);
      assert.equal(badEnq.status, 400);
      assert.equal(badEnq.code, 'INVALID_ENGINE_OVERRIDE');

      const vidBad = enqueueQueueTask(dir, { modality: 'video', title: 'Vid Bad', engineOverride: 'gpt-image', autoStart: false });
      assert.equal(vidBad.ok, false);
      assert.equal(vidBad.status, 400);
      assert.equal(vidBad.code, 'ENGINE_OVERRIDE_MODALITY_MISMATCH');

      const vidOk = enqueueQueueTask(dir, { modality: 'video', title: 'Vid OK', autoStart: false });
      const badClaim = claimQueueTask(dir, { taskId: vidOk.task.id, executorId: 'w1', engineOverride: 'gpt-image' });
      assert.equal(badClaim.ok, false);
      assert.equal(badClaim.status, 400);
      assert.equal(badClaim.code, 'ENGINE_OVERRIDE_MODALITY_MISMATCH');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('tags GPT Image failures clearly and supports retry-same vs explicit fallback to Gemini', () => {
    const dir = makeTmpDir();
    try {
      const enq = enqueueQueueTask(dir, { modality: 'image', title: '失败重试测试', engineOverride: 'gpt-image', autoStart: false });
      const taskId = enq.task.id;
      const c1 = claimQueueTask(dir, { taskId, executorId: 'w-gpt' });

      const f1 = failQueueTask(dir, taskId, {
        executorId: 'w-gpt',
        leaseToken: c1.leaseToken,
        kind: 'auth',
        error: '401 API key expired',
      });
      assert.equal(f1.ok, true);
      assert.equal(f1.decision.engine, 'gpt-image');
      assert.match(f1.decision.message, /^\[GPT 生图\]/);
      assert.equal(f1.task.failureEngine, 'gpt-image');
      assert.match(f1.task.error, /^\[GPT 生图\]/);
      assert.equal(f1.task.retryOptions.length, 2);
      assert.equal(f1.task.retryOptions[0].label, '原样重试（GPT 生图）');
      assert.equal(f1.task.retryOptions[1].label, '切回默认 Gemini 重试');

      // Retry without changing override keeps GPT Image
      const rSame = retryQueueTask(dir, taskId, { autoStart: false });
      assert.equal(rSame.ok, true);
      assert.equal(rSame.task.engineOverride, 'gpt-image');
      assert.equal(rSame.task.effectiveEngine, 'gpt-image');
      assert.equal(rSame.task.overrideApplied, true);

      // Fail again and explicitly fall back to default Gemini
      const c2 = claimQueueTask(dir, { taskId, executorId: 'w-gpt' });
      const f2 = failQueueTask(dir, taskId, {
        executorId: 'w-gpt',
        leaseToken: c2.leaseToken,
        kind: 'quota',
        error: 'daily quota reached',
      });
      assert.equal(f2.task.failureEngine, 'gpt-image');
      assert.match(f2.task.error, /^\[GPT 生图\]/);

      const rFallback = retryQueueTask(dir, taskId, { fallbackToDefault: true, autoStart: false });
      assert.equal(rFallback.ok, true);
      assert.equal(rFallback.task.engineOverride, '');
      assert.equal(rFallback.task.provider, 'gemini');
      assert.equal(rFallback.task.engineId, 'nano-banana-3-web');
      assert.equal(rFallback.task.overrideApplied, false);
      assert.equal(rFallback.task.displayLabel, '默认 · Gemini');

      // Resume preserves override on another GPT task
      const enq2 = enqueueQueueTask(dir, { modality: 'image', title: '断点续跑 GPT', engineOverride: 'gpt-image', autoStart: false });
      const c3 = claimQueueTask(dir, { taskId: enq2.task.id, executorId: 'w-gpt' });
      failQueueTask(dir, enq2.task.id, { executorId: 'w-gpt', leaseToken: c3.leaseToken, kind: 'content_policy', error: 'blocked' });
      const res = resumeQueueTask(dir, enq2.task.id);
      assert.equal(res.ok, true);
      assert.equal(res.task.engineOverride, 'gpt-image');
      assert.equal(res.task.overrideApplied, true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('R54 #2 — HTTP API & UI Contract', () => {
  let serverProc;
  let dataDir;
  let baseUrl;

  before(async () => {
    dataDir = makeTmpDir('reelnode-r54-http-');
    const port = 18920 + Math.floor(Math.random() * 150);
    baseUrl = `http://127.0.0.1:${port}`;
    serverProc = spawn(process.execPath, ['server/index.mjs'], {
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir },
      stdio: 'ignore',
    });
    for (let i = 0; i < 40; i += 1) {
      try {
        const r = await fetch(`${baseUrl}/api/queue`);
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

  it('serves /api/queue/enqueue, claim, fail, retry (same & fallback) and returns 400 on invalid override', async () => {
    const badRes = await fetch(`${baseUrl}/api/queue/enqueue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ modality: 'video', title: 'Illegal Override', engineOverride: 'gpt-image' }),
    });
    assert.equal(badRes.status, 400);
    const badBody = await badRes.json();
    assert.equal(badBody.ok, false);
    assert.equal(badBody.code, 'ENGINE_OVERRIDE_MODALITY_MISMATCH');

    const enqRes = await fetch(`${baseUrl}/api/queue/enqueue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ modality: 'image', title: 'HTTP GPT 生图', engineOverride: 'gpt-image', autoStart: false }),
    });
    assert.equal(enqRes.status, 201);
    const enq = await enqRes.json();
    assert.equal(enq.task.effectiveEngine, 'gpt-image');
    assert.equal(enq.task.overrideApplied, true);

    const taskId = enq.task.id;
    const claim = await fetch(`${baseUrl}/api/queue/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId, executorId: 'http-gpt-exec' }),
    }).then((r) => r.json());
    assert.equal(claim.ok, true);
    assert.equal(claim.task.engineOverride, 'gpt-image');

    const fail = await fetch(`${baseUrl}/api/queue/${encodeURIComponent(taskId)}/fail`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ executorId: 'http-gpt-exec', leaseToken: claim.leaseToken, kind: 'auth', error: '401 invalid token' }),
    }).then((r) => r.json());
    assert.equal(fail.ok, true);
    assert.equal(fail.task.failureEngine, 'gpt-image');
    assert.match(fail.task.error, /^\[GPT 生图\]/);

    const retrySame = await fetch(`${baseUrl}/api/queue/${encodeURIComponent(taskId)}/retry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoStart: false }),
    }).then((r) => r.json());
    assert.equal(retrySame.ok, true);
    assert.equal(retrySame.task.engineOverride, 'gpt-image');

    const retryDefault = await fetch(`${baseUrl}/api/queue/${encodeURIComponent(taskId)}/retry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fallbackToDefault: true, autoStart: false }),
    }).then((r) => r.json());
    assert.equal(retryDefault.ok, true);
    assert.equal(retryDefault.task.provider, 'gemini');
    assert.equal(retryDefault.task.overrideApplied, false);
  });

  it('exposes consistent UI controls in inspector and queue drawer without breaking r41 contract', () => {
    const inspector = fs.readFileSync(path.resolve('canvas/mvp-inspector.js'), 'utf-8');
    const parity = fs.readFileSync(path.resolve('canvas/mvp-yingce-parity.js'), 'utf-8');
    assert.match(inspector, /生图引擎 Override/);
    assert.match(inspector, /默认（Gemini）/);
    assert.match(inspector, /GPT 生图（override）/);
    assert.match(parity, /Override · GPT 生图/);
    assert.match(parity, /默认 · Gemini/);
    assert.match(parity, /原样重试（GPT 生图）/);
    assert.match(parity, /切回默认 Gemini 重试/);
    // Keep r41 assertions happy
    assert.match(parity, /生图 → Gemini/);
    assert.match(parity, /视频 → Flow/);
    assert.doesNotMatch(parity, /data-exec-route-mod/);
  });
});
