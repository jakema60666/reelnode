import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createJsonProjectStore } from '../server/core.mjs';
import {
  saveTimelineEditorState,
  startTimelineExportJob,
  getTimelineExportJob,
  listTimelineExportJobs,
  recoverTimelineExportJobs,
} from '../server/timelineExport.mjs';
import {
  dispatchBridgeJob,
  dispatchBridgeBatch,
  prepareBridgeDispatchPrompt,
  scanBridgeInbox,
  loadReceiptsLedger,
  listBridgeAccounts,
} from '../server/webBridge.mjs';
import { createBatchConfirmCode, computeInputHash } from '../src/core/generationReceipts.js';

const LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.');
const SERVER_PATH = fileURLToPath(new URL('../server/index.mjs', import.meta.url));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, LOOPBACK_IPV4, () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

async function startServer(dataDir, token) {
  const port = await getFreePort();
  let stdout = '';
  let stderr = '';
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: {
      ...process.env,
      HOST: LOOPBACK_IPV4,
      PORT: String(port),
      DATA_DIR: dataDir,
      REELNODE_ACCESS_TOKEN: token,
      GEMINI_API_KEY: '',
      OPENAI_API_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`Server start timeout. stdout=${stdout} stderr=${stderr}`));
    }, 6000);
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
      if (stdout.includes('listening on')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early with ${code}. stdout=${stdout} stderr=${stderr}`));
    });
  });

  const stop = () => new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 2000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });

  return {
    baseUrl: `http://${LOOPBACK_IPV4}:${port}`,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    getLogs: () => ({ stdout, stderr }),
    stop,
  };
}

test('R86 P0-3.1: server startup auto-reclaims expired queue leases and leaves active leases untouched', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r86-lease-'));
  const expiredAt = '2020-01-01T00:00:00.000Z';
  const futureAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

  fs.writeFileSync(
    path.join(tmpDir, 'task-queue.json'),
    JSON.stringify({
      version: '1.1',
      executors: [],
      tasks: [
        {
          id: 'task_expired',
          modality: 'image',
          title: '过期生图任务',
          status: 'running',
          phase: 'claimed',
          executorId: 'worker_dead',
          leaseToken: 'lease_old',
          leaseExpiresAt: expiredAt,
          progress: 40,
          checkpoint: { step: 2, totalSteps: 3, lastCompletedStep: 'prompt_built', data: { seed: 42 } },
          updatedAt: expiredAt,
        },
        {
          id: 'task_active',
          modality: 'video',
          title: '有效租约视频任务',
          status: 'running',
          phase: 'running',
          executorId: 'worker_alive',
          leaseToken: 'lease_live',
          leaseExpiresAt: futureAt,
          progress: 50,
          updatedAt: new Date().toISOString(),
        },
      ],
    }, null, 2),
    'utf-8'
  );

  const srv = await startServer(tmpDir, 'r86-lease-token');
  try {
    const logs = srv.getLogs();
    assert.ok(logs.stdout.includes('Startup lease recovery: reclaimed 1'), `Expected lease recovery log, got: ${logs.stdout}`);
    assert.ok(logs.stdout.includes('task_expired'));

    const qRes = await (await fetch(`${srv.baseUrl}/api/queue`, { headers: srv.headers })).json();
    assert.equal(qRes.ok, true);

    const reclaimed = qRes.tasks.find((t) => t.id === 'task_expired');
    assert.ok(reclaimed);
    assert.equal(reclaimed.status, 'queued');
    assert.equal(reclaimed.phase, 'queued');
    assert.equal(reclaimed.executorId, '');
    assert.equal(reclaimed.leaseToken, '');
    assert.equal(reclaimed.leaseExpiresAt, '');
    assert.equal(reclaimed.checkpoint.step, 2);
    assert.equal(reclaimed.checkpoint.lastCompletedStep, 'prompt_built');
    assert.ok(reclaimed.error.includes('租约超时'));

    const active = qRes.tasks.find((t) => t.id === 'task_active');
    assert.ok(active);
    assert.equal(active.status, 'running');
    assert.equal(active.executorId, 'worker_alive');
    assert.equal(active.leaseToken, 'lease_live');
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('R86 P0-3.2: timeline exportJobs persist atomically and orphaned running jobs become interrupted on restart', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r86-exp-'));
  const exportJobsFile = path.join(tmpDir, 'timeline', 'export-jobs.json');

  try {
    // Save minimal timeline and create a persisted dry-run job + a failed job
    saveTimelineEditorState(tmpDir, 'proj_exp', {
      projectId: 'proj_exp',
      aspectRatio: '9:16',
      fps: 24,
      clips: [
        { id: 'c1', trackId: 'video', label: 'Shot 1', sourceRef: 'shot:s1', startSec: 0, durationSec: 4, sourceInSec: 0, sourceOutSec: 4 },
      ],
    });
    const dryJob = startTimelineExportJob(tmpDir, 'proj_exp', { subtitleMode: 'none', execute: false });
    assert.equal(dryJob.ok, true);
    assert.equal(dryJob.job.status, 'completed');
    assert.equal(fs.existsSync(exportJobsFile), true);

    const failJob = startTimelineExportJob(tmpDir, 'proj_exp', { subtitleMode: 'none', execute: true });
    assert.equal(failJob.ok, true);
    assert.equal(failJob.job.status, 'failed');

    // Inject an orphaned running job simulating a mid-render crash
    const diskData = JSON.parse(fs.readFileSync(exportJobsFile, 'utf-8'));
    diskData.jobs.tlexp_orphan_1 = {
      jobId: 'tlexp_orphan_1',
      projectId: 'proj_exp',
      status: 'running',
      progress: 45,
      subtitleMode: 'soft',
      error: null,
      retryHint: null,
      createdAt: '2026-12-28T00:00:00.000Z',
      updatedAt: '2026-12-28T00:01:00.000Z',
    };
    fs.writeFileSync(exportJobsFile, JSON.stringify(diskData, null, 2), 'utf-8');

    // Start a fresh server process (simulating restart with empty memory Map)
    const srv = await startServer(tmpDir, 'r86-exp-token');
    try {
      const logs = srv.getLogs();
      assert.ok(logs.stdout.includes('Startup export recovery: marked 1'), `Expected export recovery log, got: ${logs.stdout}`);
      assert.ok(logs.stdout.includes('tlexp_orphan_1'));

      // Orphaned running job MUST still be queryable and marked interrupted (never completed, never 404)
      const orphanRes = await fetch(`${srv.baseUrl}/api/timeline/export/tlexp_orphan_1`, { headers: srv.headers });
      assert.equal(orphanRes.status, 200);
      const orphanBody = await orphanRes.json();
      assert.equal(orphanBody.ok, true);
      assert.equal(orphanBody.job.status, 'interrupted');
      assert.notEqual(orphanBody.job.status, 'completed');
      assert.equal(orphanBody.job.progress, 45);
      assert.ok(orphanBody.job.interruptedReason);
      assert.ok(orphanBody.job.error && orphanBody.job.error.includes('EXPORT_INTERRUPTED_ON_STARTUP'));
      assert.ok(orphanBody.job.retryHint);

      // Previously completed & failed jobs must survive restart too
      const completedRes = await (await fetch(`${srv.baseUrl}/api/timeline/export/${dryJob.job.jobId}`, { headers: srv.headers })).json();
      assert.equal(completedRes.ok, true);
      assert.equal(completedRes.job.status, 'completed');

      const listRes = await (await fetch(`${srv.baseUrl}/api/timeline/export?projectId=proj_exp`, { headers: srv.headers })).json();
      assert.equal(listRes.ok, true);
      assert.equal(listRes.jobs.length, 3);

      // Ensure atomic tmp+rename left no stray .tmp files
      const tlFiles = fs.readdirSync(path.join(tmpDir, 'timeline'));
      assert.equal(tlFiles.some((f) => f.endsWith('.tmp')), false);
    } finally {
      await srv.stop();
    }

    // Re-running recovery directly is idempotent
    const secondRun = recoverTimelineExportJobs(tmpDir);
    assert.equal(secondRun.interruptedCount, 0);
    assert.equal(getTimelineExportJob('tlexp_orphan_1', tmpDir).job.status, 'interrupted');
    assert.equal(listTimelineExportJobs('proj_exp', tmpDir).jobs.length, 3);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('R86 P0-3.3: webBridge deduplicates (targetId, inputHash) dispatches without duplicating outbox or quota', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r86-dedup-'));
  const srv = await startServer(tmpDir, 'r86-dedup-token');
  try {
    const payload = {
      projectId: 'proj_dedup',
      nodeId: 'n_shot1',
      providerId: 'nano-banana-3-web',
      prompt: '古装女主雨中回眸',
      entityTags: ['@heroine'],
      cameraSpecs: '50mm f/1.8',
      basisHash: 'basis_v1',
    };

    const first = await (await fetch(`${srv.baseUrl}/api/bridge/dispatch`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify(payload),
    })).json();
    assert.equal(first.ok, true);
    assert.equal(first.status, 'accepted');
    assert.ok(first.receiptId);
    assert.equal(first.job.requiresApiKey, false);

    // Repeat identical dispatch (even requesting a different Google account slot) -> MUST dedup
    const dup = await (await fetch(`${srv.baseUrl}/api/bridge/dispatch`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ ...payload, accountId: 'acc_1' }),
    })).json();
    assert.equal(dup.ok, true);
    assert.equal(dup.status, 'duplicate');
    assert.equal(dup.duplicate, true);
    assert.equal(dup.duplicateOf, first.receiptId);
    assert.equal(dup.job.jobId, first.job.jobId);

    // Outbox MUST still contain only 1 file
    const outboxDir = path.join(tmpDir, 'projects', 'proj_dedup', 'bridge', 'outbox');
    const outboxFiles = fs.readdirSync(outboxDir).filter((f) => f.endsWith('.json'));
    assert.equal(outboxFiles.length, 1);

    // Account dispatch counter must NOT increment on duplicate
    const accs = listBridgeAccounts(tmpDir).accounts;
    const totalDispatches = accs.reduce((sum, a) => sum + (a.dispatchesToday || 0), 0);
    assert.equal(totalDispatches, 1);

    // Receipts ledger must be persisted to project receipts.json with zero secrets
    const receiptsPath = path.join(tmpDir, 'projects', 'proj_dedup', 'receipts.json');
    assert.equal(fs.existsSync(receiptsPath), true);
    const receiptsRes = await (await fetch(`${srv.baseUrl}/api/bridge/receipts?projectId=proj_dedup`, { headers: srv.headers })).json();
    assert.equal(receiptsRes.ok, true);
    assert.equal(receiptsRes.inFlightCount, 1);
    assert.equal(receiptsRes.receiptCount, 2); // accepted + duplicate audit record

    const rawReceipts = fs.readFileSync(receiptsPath, 'utf-8');
    assert.equal(/(password|cookie|token|secret)/i.test(rawReceipts), false);

    // Batch confirm code verification blocks tampered batch and allows valid batch
    const batchTargets = [
      { nodeId: 'n_batch1', providerId: 'omni-flow-web', prompt: '推进镜头', basisHash: 'basis_b1' },
    ];
    const badBatch = dispatchBridgeBatch(tmpDir, 'proj_dedup', batchTargets, { confirmCode: 'RN-INVALID', requireConfirmCode: true });
    assert.equal(badBatch.ok, false);
    assert.equal(badBatch.status, 'blocked');
    assert.equal(fs.readdirSync(outboxDir).filter((f) => f.endsWith('.json')).length, 1);

    const spec = {
      batchId: 'b1',
      scope: 'batch_generate',
      expiresAt: null,
      nonce: 'n1',
      targets: batchTargets.map((j) => ({
        targetId: j.nodeId,
        inputHash: computeInputHash({
          targetId: j.nodeId,
          prompt: prepareBridgeDispatchPrompt(j, j.providerId, 'mp4', { styleState: {} }).finalPrompt,
          model: j.providerId,
          protocol: 'web_bridge',
          basisHash: j.basisHash,
          references: [],
          // Contract updated (R101): dispatch inputHash binds expectedExt (omni-flow-web defaultExt=mp4) and cameraSpecs via buildBridgeDispatchParams.
          params: { expectedExt: 'mp4', cameraSpecs: '' },
        }),
        basisHash: j.basisHash,
        model: j.providerId,
        protocol: 'web_bridge',
        prompt: prepareBridgeDispatchPrompt(j, j.providerId, 'mp4', { styleState: {} }).finalPrompt,
      })),
    };
    const confirm = createBatchConfirmCode(spec);
    const goodBatch = dispatchBridgeBatch(tmpDir, 'proj_dedup', batchTargets, {
      batchId: 'b1',
      scope: 'batch_generate',
      nonce: 'n1',
      confirmCode: confirm.code,
      requireConfirmCode: true,
    });
    assert.equal(goodBatch.ok, true);
    assert.equal(goodBatch.dispatchedCount, 1);
    assert.equal(goodBatch.duplicateCount, 0);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('R86 P0-3.4: scanBridgeInbox settles receipts and basisHash mismatch goes to candidates without overwriting Keep', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r86-basis-'));
  try {
    const store = createJsonProjectStore(tmpDir);
    store.save('proj_basis', {
      id: 'proj_basis',
      revision: 0,
      nodes: [
        { id: 'n_img1', type: 'image', title: '定妆照', data: { takes: [], basisHash: 'basis_v1' } },
      ],
      edges: [],
    });

    // 1. Dispatch job 1 under basis_v1 and receive -> promoted to Keep
    const d1 = dispatchBridgeJob(tmpDir, 'proj_basis', {
      nodeId: 'n_img1',
      providerId: 'nano-banana-3-web',
      prompt: '定妆照版本一',
      basisHash: 'basis_v1',
    });
    assert.equal(d1.ok, true);
    assert.equal(d1.status, 'accepted');
    fs.writeFileSync(path.join(d1.inboxDir, d1.expectedFilename), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]));

    const scan1 = scanBridgeInbox(tmpDir, store, 'proj_basis');
    assert.equal(scan1.ok, true);
    assert.equal(scan1.ingestedCount, 1);
    assert.equal(scan1.keptCount, 1);
    assert.equal(scan1.candidatesCount, 0);
    assert.equal(scan1.ingested[0].disposition, 'promoted_keep');
    assert.equal(scan1.ingested[0].promotedToKeep, true);

    const keepTakeId = `take_${d1.job.jobId}`;
    let proj = store.get('proj_basis');
    assert.equal(proj.nodes[0].data.activeTakeId, keepTakeId);
    assert.equal(proj.nodes[0].data.keptTakeId, keepTakeId);

    // 2. Dispatch job 2 still referencing stale basis_v1 (different prompt -> accepted)
    const d2 = dispatchBridgeJob(tmpDir, 'proj_basis', {
      nodeId: 'n_img1',
      providerId: 'nano-banana-3-web',
      prompt: '定妆照旧基准重试',
      basisHash: 'basis_v1',
    });
    assert.equal(d2.ok, true);
    assert.equal(d2.status, 'accepted');

    // 3. Upstream edits advance node basisHash to basis_v2 while job 2 is in flight
    proj.nodes[0].data.basisHash = 'basis_v2';
    store.save('proj_basis', proj);

    // 4. Stale job 2 output arrives in inbox -> MUST go to candidates only, preserving Keep!
    fs.writeFileSync(path.join(d2.inboxDir, d2.expectedFilename), Buffer.from([0x89, 0x50, 0x4e, 0x47, 2]));
    const scan2 = scanBridgeInbox(tmpDir, store, 'proj_basis');
    assert.equal(scan2.ok, true);
    assert.equal(scan2.ingestedCount, 1);
    assert.equal(scan2.keptCount, 0);
    assert.equal(scan2.candidatesCount, 1);
    assert.equal(scan2.ingested[0].disposition, 'candidate_only');
    assert.equal(scan2.ingested[0].promotedToKeep, false);
    assert.equal(scan2.ingested[0].preservedExistingKeep, true);
    assert.equal(scan2.ingested[0].reason, 'BASIS_MISMATCH');

    const after = store.get('proj_basis');
    const node = after.nodes[0];
    assert.equal(node.data.activeTakeId, keepTakeId, 'Keep activeTakeId must not be overwritten');
    assert.equal(node.data.keptTakeId, keepTakeId, 'Keep keptTakeId must not be overwritten');
    assert.equal(node.data.takes.length, 2);
    const staleTake = node.data.takes.find((t) => t.jobId === d2.job.jobId);
    assert.equal(staleTake.disposition, 'candidate_only');
    assert.equal(staleTake.promotedToKeep, false);
    assert.equal(staleTake.basisMismatch, true);
    assert.equal(staleTake.mismatchReason, 'BASIS_MISMATCH');
    assert.equal(node.data.candidates.length, 1);
    assert.equal(node.data.candidates[0].takeId, `take_${d2.job.jobId}`);

    // Verify persisted receipts ledger state
    const loaded = loadReceiptsLedger(tmpDir, 'proj_basis');
    assert.equal(loaded.ok, true);
    assert.equal(Object.keys(loaded.ledger.inFlight).length, 0);
    assert.equal(loaded.ledger.keeps.n_img1.outputId, keepTakeId);
    assert.equal(loaded.ledger.candidates.n_img1.length, 1);
    assert.equal(loaded.ledger.candidates.n_img1[0].outputId, `take_${d2.job.jobId}`);
    assert.equal(loaded.ledger.candidates.n_img1[0].reason, 'BASIS_MISMATCH');

    // Outbox job 2 reflects candidate_only disposition
    const outboxJob2 = JSON.parse(
      fs.readFileSync(path.join(tmpDir, 'projects', 'proj_basis', 'bridge', 'outbox', `${d2.job.jobId}.json`), 'utf-8')
    );
    assert.equal(outboxJob2.status, 'candidate_only');
    assert.equal(outboxJob2.settleReason, 'BASIS_MISMATCH');

    // Because inFlight lock was released after settlement, re-dispatching same inputHash under basis_v2 works
    const d3 = dispatchBridgeJob(tmpDir, 'proj_basis', {
      nodeId: 'n_img1',
      providerId: 'nano-banana-3-web',
      prompt: '定妆照旧基准重试',
      basisHash: 'basis_v1',
    });
    assert.equal(d3.ok, true);
    assert.equal(d3.status, 'accepted');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
