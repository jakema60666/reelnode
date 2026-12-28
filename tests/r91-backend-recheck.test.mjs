import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createJsonProjectStore, detectSystemBinary } from '../server/core.mjs';
import {
  dispatchBridgeJob,
  scanBridgeInbox,
  inspectBridgeJob,
  settleBridgeReceipt,
  loadReceiptsLedger,
} from '../server/webBridge.mjs';
import {
  probeAudioDurationSync,
  probeAudioDurationAsync,
  buildSingleSlotAudioAlignment,
  alignSingleSlotAudioAsync,
} from '../server/audioGraph.mjs';
import {
  buildEpisodeStitchArgs,
  previewRenderPlan,
} from '../server/episodeRenderer.mjs';
import {
  buildTimelineFfmpegCommand,
} from '../server/timelineExport.mjs';

const LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.');
const SERVER_PATH = fileURLToPath(new URL('../server/index.mjs', import.meta.url));

function makeTempDir(prefix = 'reelnode-r91-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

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

async function startServer(dataDir, token = 'r91-test-token') {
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
    }, 8000);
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
      reject(new Error(`Server exited early (${code}). stdout=${stdout} stderr=${stderr}`));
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
    stop,
  };
}

function makeSyntheticVideo(filePath, durationSec = 1) {
  execFileSync('ffmpeg', [
    '-y',
    '-f', 'lavfi',
    '-i', `testsrc=duration=${durationSec}:size=320x240:rate=12`,
    '-pix_fmt', 'yuv420p',
    '-c:v', 'libx264',
    '-t', String(durationSec),
    filePath,
  ], { stdio: 'ignore' });
}

function makeSyntheticWav(filePath, durationSec = 3) {
  execFileSync('ffmpeg', [
    '-y',
    '-f', 'lavfi',
    '-i', `sine=frequency=440:duration=${durationSec}`,
    '-ar', '44100',
    '-ac', '2',
    '-t', String(durationSec),
    filePath,
  ], { stdio: 'ignore' });
}

const sampleNextAssets = () => ([
  { id: 'char_lin', name: '林岚', role: 'character', uri: 'file:///proj/lin.png' },
  { id: 'sb_s2', name: 'S2 分镜图', role: 'storyboard', uri: 'file:///proj/sb_s2.png' },
  { id: 'scene_hall', name: '走廊', role: 'scene', uri: 'file:///proj/hall.png' },
  { id: 'prop_key', name: '黄铜钥匙', role: 'prop', uri: 'file:///proj/key.png' },
]);

/* ===========================================================================
 * 1. 回执竞态 + 释放 + 按 jobId 核查
 * ========================================================================= */

test('r91-01 concurrent dispatch/batch/scan share projectId lock without losing receipts', async () => {
  const dataDir = makeTempDir('reelnode-r91-race-');
  const projectId = 'proj_race';
  const store = createJsonProjectStore(dataDir);
  store.save(projectId, { id: projectId, nodes: [], edges: [], revision: 1 });

  // Seed one dispatched job whose output file is already dropped in inbox
  const seed = dispatchBridgeJob(dataDir, projectId, {
    nodeId: 'n_seed',
    targetId: 't_seed',
    providerId: 'nano-banana-3-web',
    prompt: 'seed shot',
    basisHash: 'bh_seed',
  });
  assert.equal(seed.ok, true);
  const inboxDir = path.join(dataDir, 'projects', projectId, 'bridge', 'inbox');
  fs.mkdirSync(inboxDir, { recursive: true });
  fs.writeFileSync(path.join(inboxDir, seed.expectedFilename), Buffer.from('fake-png-bytes-1234'));

  const srv = await startServer(dataDir);
  try {
    const reqs = [
      fetch(`${srv.baseUrl}/api/bridge/scan`, {
        method: 'POST',
        headers: srv.headers,
        body: JSON.stringify({ projectId }),
      }).then((r) => r.json()),
      ...Array.from({ length: 6 }, (_, i) =>
        fetch(`${srv.baseUrl}/api/bridge/dispatch`, {
          method: 'POST',
          headers: srv.headers,
          body: JSON.stringify({
            projectId,
            nodeId: `n_conc_${i}`,
            targetId: `t_conc_${i}`,
            providerId: 'nano-banana-3-web',
            prompt: `concurrent shot ${i}`,
            basisHash: `bh_${i}`,
          }),
        }).then((r) => r.json())
      ),
      fetch(`${srv.baseUrl}/api/bridge/dispatch-batch`, {
        method: 'POST',
        headers: srv.headers,
        body: JSON.stringify({
          projectId,
          jobs: [
            { nodeId: 'n_batch_0', targetId: 't_batch_0', providerId: 'nano-banana-3-web', prompt: 'batch 0', basisHash: 'bh_b0' },
            { nodeId: 'n_batch_1', targetId: 't_batch_1', providerId: 'nano-banana-3-web', prompt: 'batch 1', basisHash: 'bh_b1' },
          ],
        }),
      }).then((r) => r.json()),
    ];

    const results = await Promise.all(reqs);
    for (const r of results) {
      assert.equal(r.ok, true, `Expected ok response, got ${JSON.stringify(r)}`);
    }

    const loaded = loadReceiptsLedger(dataDir, projectId);
    assert.equal(loaded.ok, true);
    const dispatchReceipts = loaded.ledger.receipts.filter((r) => r.kind === 'dispatch' && r.status === 'accepted');
    const settledSeed = loaded.ledger.receipts.find((r) => r.kind === 'settlement' && r.targetId === 't_seed');
    assert.ok(settledSeed, 'seed settlement must NOT be overwritten by concurrent dispatches');
    assert.equal(settledSeed.status, 'succeeded');
    // 1 seed + 6 concurrent + 2 batch = 9 accepted dispatch receipts
    assert.equal(dispatchReceipts.length, 9);
    // 8 still in-flight (seed settled)
    assert.equal(Object.keys(loaded.ledger.inFlight).length, 8);
  } finally {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('r91-02 settle failed/cancelled releases inFlight so retries are not stuck as duplicate, preserves Keep', async () => {
  const dataDir = makeTempDir('reelnode-r91-settle-');
  const projectId = 'proj_settle';
  const store = createJsonProjectStore(dataDir);
  store.save(projectId, { id: projectId, nodes: [{ id: 'n1', type: 'image', data: { takes: [] } }], edges: [], revision: 1 });

  const srv = await startServer(dataDir);
  try {
    // 1) First dispatch succeeds & promotes to Keep
    const first = await fetch(`${srv.baseUrl}/api/bridge/dispatch`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        projectId,
        nodeId: 'n1',
        targetId: 't_keep',
        providerId: 'nano-banana-3-web',
        prompt: 'hero frame v1',
        basisHash: 'bh_v1',
      }),
    }).then((r) => r.json());
    assert.equal(first.status, 'accepted');

    const inboxDir = path.join(dataDir, 'projects', projectId, 'bridge', 'inbox');
    fs.mkdirSync(inboxDir, { recursive: true });
    fs.writeFileSync(path.join(inboxDir, first.expectedFilename), Buffer.from('keep-bytes'));
    const scan1 = scanBridgeInbox(dataDir, store, projectId);
    assert.equal(scan1.keptCount, 1);

    // 2) Dispatch v2, verify duplicate while inFlight
    const payloadV2 = {
      projectId,
      nodeId: 'n1',
      targetId: 't_keep',
      providerId: 'nano-banana-3-web',
      prompt: 'hero frame v2',
      basisHash: 'bh_v2',
    };
    const d1 = await fetch(`${srv.baseUrl}/api/bridge/dispatch`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify(payloadV2),
    }).then((r) => r.json());
    assert.equal(d1.status, 'accepted');

    const dup = await fetch(`${srv.baseUrl}/api/bridge/dispatch`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify(payloadV2),
    }).then((r) => r.json());
    assert.equal(dup.status, 'duplicate');
    assert.equal(dup.duplicateOf, d1.receiptId);

    // 3) Inspect by jobId before settle
    const inspBefore = await fetch(`${srv.baseUrl}/api/bridge/jobs/${d1.job.jobId}?projectId=${projectId}`, {
      headers: srv.headers,
    }).then((r) => r.json());
    assert.equal(inspBefore.ok, true);
    assert.equal(inspBefore.inFlight, true);
    assert.equal(inspBefore.canRelease, true);
    assert.equal(inspBefore.receiptId, d1.receiptId);

    // 4) Settle as failed -> releases inFlight, preserves existing Keep
    const settleFailed = await fetch(`${srv.baseUrl}/api/bridge/receipts/${d1.receiptId}/settle`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ projectId, status: 'failed', reason: 'browser tab crashed' }),
    }).then((r) => r.json());
    assert.equal(settleFailed.ok, true);
    assert.equal(settleFailed.released, true);
    assert.equal(settleFailed.settledStatus, 'failed');
    assert.equal(settleFailed.inFlightCount, 0);
    assert.equal(settleFailed.preservedExistingKeep, true);
    assert.equal(settleFailed.jobUpdated, true);

    // Repeat settle is idempotent
    const settleAgain = await fetch(`${srv.baseUrl}/api/bridge/receipts/${d1.receiptId}/settle`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ projectId, status: 'failed', reason: 'retry settle' }),
    }).then((r) => r.json());
    assert.equal(settleAgain.ok, true);
    assert.equal(settleAgain.alreadySettled, true);
    assert.equal(settleAgain.released, false);

    // 5) Retry exact same payloadV2 -> MUST be accepted (not stuck in duplicate)
    const d2 = await fetch(`${srv.baseUrl}/api/bridge/dispatch`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify(payloadV2),
    }).then((r) => r.json());
    assert.equal(d2.status, 'accepted');
    assert.notEqual(d2.receiptId, d1.receiptId);

    // 6) Settle as cancelled -> also releases inFlight
    const settleCancel = await fetch(`${srv.baseUrl}/api/bridge/receipts/${d2.receiptId}/settle`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ projectId, status: 'cancelled', reason: 'user aborted' }),
    }).then((r) => r.json());
    assert.equal(settleCancel.ok, true);
    assert.equal(settleCancel.released, true);
    assert.equal(settleCancel.settledStatus, 'cancelled');
    assert.equal(settleCancel.inFlightCount, 0);

    // 7) Inspect via /api/bridge/receipts?jobId=...
    const byJob = await fetch(`${srv.baseUrl}/api/bridge/receipts?projectId=${projectId}&jobId=${d2.job.jobId}`, {
      headers: srv.headers,
    }).then((r) => r.json());
    assert.equal(byJob.ok, true);
    assert.equal(byJob.inspection.inFlight, false);
    assert.equal(byJob.inspection.canRelease, false);
    assert.equal(byJob.inspection.settlementReceipt.status, 'cancelled');

    // Keep from v1 must remain intact
    const ledger = loadReceiptsLedger(dataDir, projectId).ledger;
    assert.equal(ledger.keeps.t_keep.outputId, `take_${first.job.jobId}`);
  } finally {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('r91-03 settle rejects succeeded/invalid status and unsafe projectId; unknown job/receipt returns 404', async () => {
  const dataDir = makeTempDir('reelnode-r91-guards-');
  const srv = await startServer(dataDir);
  try {
    const badStatus = await fetch(`${srv.baseUrl}/api/bridge/receipts/rcpt-1-abc/settle`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ projectId: 'p1', status: 'succeeded' }),
    });
    assert.equal(badStatus.status, 400);
    assert.equal((await badStatus.json()).error, 'INVALID_SETTLE_STATUS');

    const badProj = await fetch(`${srv.baseUrl}/api/bridge/dispatch`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ projectId: '../escape', nodeId: 'n1', prompt: 'x' }),
    });
    assert.equal(badProj.status, 400);

    const missingJob = await fetch(`${srv.baseUrl}/api/bridge/jobs/wb_nonexistent?projectId=p1`, {
      headers: srv.headers,
    });
    assert.equal(missingJob.status, 404);

    const missingRcpt = await fetch(`${srv.baseUrl}/api/bridge/receipts/rcpt-missing/settle`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ projectId: 'p1', status: 'failed' }),
    });
    assert.equal(missingRcpt.status, 404);

    // Direct sync helper check
    const directMissing = settleBridgeReceipt(dataDir, 'p1', 'rcpt-missing', { status: 'cancelled' });
    assert.equal(directMissing.ok, false);
    assert.equal(directMissing.status, 404);
    assert.equal(inspectBridgeJob(dataDir, 'p1', 'wb_nope').status, 404);
  } finally {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

/* ===========================================================================
 * 2. 尾帧接力 HTTP 透传 + 确认落盘 + 防自批 + 换场断开 + 缺失阻断
 * ========================================================================= */

test('r91-04 HTTP extract-last-frame forwards segment context and confirm persists firstFrameRef with user gate', async () => {
  if (!detectSystemBinary('ffmpeg')) return;
  const dataDir = makeTempDir('reelnode-r91-relay-');
  const projectId = 'proj_relay';
  const mediaDir = path.join(dataDir, 'projects', projectId, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  makeSyntheticVideo(path.join(mediaDir, 'seg01.mp4'), 1);

  const store = createJsonProjectStore(dataDir);
  store.save(projectId, {
    id: projectId,
    revision: 1,
    nodes: [
      { id: 'S1', type: 'video', data: { segmentId: 'S1' } },
      { id: 'S2', type: 'video', data: { segmentId: 'S2' } },
      { id: 'S3', type: 'video', data: { segmentId: 'S3' } },
    ],
    edges: [],
  });

  const srv = await startServer(dataDir);
  try {
    // 1) Same scene extraction -> pending_confirmation persisted (NOT active yet)
    const extRes = await fetch(`${srv.baseUrl}/api/media/extract-last-frame`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        projectId,
        videoRelPath: 'seg01.mp4',
        outputRelPath: 'frames/s1_tail.png',
        prevSegment: { id: 'S1', sceneId: '走廊·夜', shotSize: '近景', aspectRatio: '16:9' },
        nextSegment: { id: 'S2', sceneId: '走廊·夜', shotSize: '特写', aspectRatio: '16:9' },
        nextAssets: sampleNextAssets(),
        targetAspectRatio: '16:9',
      }),
    }).then((r) => r.json());

    assert.equal(extRes.ok, true);
    assert.equal(extRes.relayPersisted, true);
    assert.equal(extRes.relayNodeUpdated, true);
    assert.ok(extRes.candidateId);
    assert.equal(extRes.relayCandidate.status, 'pending_confirmation');
    assert.equal(extRes.relayCandidate.active, false);
    assert.equal(extRes.relayCandidate.mode, 'independent');
    assert.equal(extRes.relayCandidate.tailFrameSlot.token, '{{ref 1}}');
    assert.equal(extRes.relayCandidate.candidateSlotBinding.totalCount, 5);

    // Before confirmation: node S2 has pending candidate, NO active firstFrameRef
    const projBefore = store.get(projectId);
    const s2Before = projBefore.nodes.find((n) => n.id === 'S2');
    assert.equal(s2Before.data.tailFrameCandidates.length, 1);
    assert.equal(s2Before.data.tailFrameCandidates[0].active, false);
    assert.equal(s2Before.data.firstFrameRef, undefined);

    // 2) Anti-self-approval: agent role MUST be rejected with 403
    const agentConfirm = await fetch(`${srv.baseUrl}/api/media/relay-tail-frame/confirm`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        projectId,
        candidateId: extRes.candidateId,
        confirmation: { role: 'agent', confirmedBy: 'auto_bot', confirmed: true },
      }),
    });
    assert.equal(agentConfirm.status, 403);
    assert.equal((await agentConfirm.json()).error, 'CONFIRMATION_USER_ONLY');

    // Missing confirmedBy MUST be rejected
    const noByConfirm = await fetch(`${srv.baseUrl}/api/media/relay-tail-frame/confirm`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        projectId,
        candidateId: extRes.candidateId,
        role: 'user',
        confirmed: true,
      }),
    });
    assert.equal(noByConfirm.status, 403);

    // 3) Real user confirmation -> activates relay & persists firstFrameRef + history
    const userConfirm = await fetch(`${srv.baseUrl}/api/media/relay-tail-frame/confirm`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        projectId,
        candidateId: extRes.candidateId,
        nextNodeId: 'S2',
        confirmation: { role: 'user', confirmedBy: 'director_lin', confirmed: true, note: '连贯可接力' },
      }),
    }).then((r) => r.json());

    assert.equal(userConfirm.ok, true);
    assert.equal(userConfirm.persisted, true);
    assert.equal(userConfirm.nodeUpdated, true);
    assert.equal(userConfirm.relay.active, true);
    assert.equal(userConfirm.relay.mode, 'relay');
    assert.equal(userConfirm.relay.status, 'relayed');
    assert.equal(userConfirm.firstFrameRef.token, '{{ref 1}}');
    assert.equal(userConfirm.firstFrameRef.uri, extRes.mediaUrl);
    assert.equal(userConfirm.firstFrameRef.confirmedBy, 'director_lin');

    const projAfter = store.get(projectId);
    const s2After = projAfter.nodes.find((n) => n.id === 'S2');
    assert.equal(s2After.data.firstFrameRef.uri, extRes.mediaUrl);
    assert.equal(s2After.data.firstFrameRefHistory.length, 1);
    assert.equal(s2After.data.tailFrameRelayHistory.length, 1);
    assert.equal(s2After.data.tailFrameRelay.active, true);

    // 4) User decline keeps independent mode without overwriting firstFrameRef
    const declined = await fetch(`${srv.baseUrl}/api/media/relay-tail-frame/confirm`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        projectId,
        candidateId: extRes.candidateId,
        confirmation: { role: 'user', confirmedBy: 'director_lin', confirmed: false },
      }),
    }).then((r) => r.json());
    assert.equal(declined.ok, true);
    assert.equal(declined.relay.status, 'declined');
    assert.equal(declined.relay.mode, 'independent');
    assert.equal(declined.relay.active, false);

    // 5) Scene change & forceBreak break relay via HTTP context pass-through
    const sceneBreak = await fetch(`${srv.baseUrl}/api/media/extract-last-frame`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        projectId,
        videoRelPath: 'seg01.mp4',
        outputRelPath: 'frames/s1_tail_break.png',
        prevSegment: { id: 'S1', sceneId: '走廊·夜', shotSize: '近景' },
        nextSegment: { id: 'S3', sceneId: '天台·晨', shotSize: '远景' },
        nextAssets: sampleNextAssets(),
      }),
    }).then((r) => r.json());
    assert.equal(sceneBreak.ok, true);
    assert.equal(sceneBreak.relayCandidate.status, 'broken');
    assert.equal(sceneBreak.relayCandidate.blocked, true);
    assert.equal(sceneBreak.relayCandidate.sceneChanged, true);
    assert.equal(sceneBreak.relayCandidate.tailFrameSlot, null);

    // Force-confirming a broken scene-change relay MUST be rejected with 403
    const forceTry = await fetch(`${srv.baseUrl}/api/media/relay-tail-frame/confirm`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        projectId,
        candidateId: sceneBreak.candidateId,
        confirmation: { role: 'user', confirmedBy: 'director_lin', confirmed: true },
      }),
    });
    assert.equal(forceTry.status, 403);
    assert.equal((await forceTry.json()).error, 'RELAY_NOT_CONFIRMABLE');

    const forced = await fetch(`${srv.baseUrl}/api/media/extract-last-frame`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        projectId,
        videoRelPath: 'seg01.mp4',
        outputRelPath: 'frames/s1_tail_forced.png',
        sceneId: '走廊·夜',
        shotSize: '近景',
        aspectRatio: '16:9',
        forceBreak: true,
      }),
    }).then((r) => r.json());
    assert.equal(forced.relayCandidate.status, 'broken');
    assert.equal(forced.relayCandidate.blocked, true);

    // 6) Missing video -> 404 with blocked_downgraded candidate
    const missing = await fetch(`${srv.baseUrl}/api/media/extract-last-frame`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        projectId,
        videoRelPath: 'does_not_exist.mp4',
        prevSegment: { id: 'S1', sceneId: '走廊·夜', shotSize: '近景' },
        nextSegment: { id: 'S2', sceneId: '走廊·夜', shotSize: '近景' },
      }),
    });
    assert.equal(missing.status, 404);
    const missingBody = await missing.json();
    assert.equal(missingBody.relayCandidate.status, 'blocked_downgraded');
    assert.equal(missingBody.relayCandidate.blocked, true);

    // 7) GET relay ledger returns candidates, firstFrameRefs, and history
    const ledgerRes = await fetch(`${srv.baseUrl}/api/media/relay-tail-frame?projectId=${projectId}`, {
      headers: srv.headers,
    }).then((r) => r.json());
    assert.equal(ledgerRes.ok, true);
    assert.ok(ledgerRes.firstFrameRefs.S2);
    assert.ok(ledgerRes.history.length >= 4);
  } finally {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

/* ===========================================================================
 * 3. 单槽音频接线：ffprobe 测长 + 回退 + episodeRenderer + timelineExport
 * ========================================================================= */

test('r91-05 audioGraph probes real audio duration via ffprobe and falls back safely on error/missing', async () => {
  if (!detectSystemBinary('ffmpeg') || !detectSystemBinary('ffprobe')) return;
  const dir = makeTempDir('reelnode-r91-probe-');
  try {
    const wavPath = path.join(dir, 'line_3s.wav');
    makeSyntheticWav(wavPath, 3);

    // Sync probe
    const syncProbe = probeAudioDurationSync(wavPath, { timeoutMs: 5000 });
    assert.equal(syncProbe.ok, true);
    assert.equal(syncProbe.hasAudio, true);
    assert.ok(Math.abs(syncProbe.durationSec - 3) < 0.25, `Expected ~3s, got ${syncProbe.durationSec}`);

    // Async probe
    const asyncProbe = await probeAudioDurationAsync(wavPath, { timeoutMs: 5000 });
    assert.equal(asyncProbe.ok, true);
    assert.equal(asyncProbe.hasAudio, true);
    assert.ok(Math.abs(asyncProbe.durationSec - 3) < 0.25);

    // Sync buildSingleSlotAudioAlignment auto-probes audioPath: 3s into 2.5s -> atempo 1.2x
    const alignedFit = buildSingleSlotAudioAlignment({
      shotDurationSec: 2.5,
      audioPath: wavPath,
      inputLabel: '1:a',
      outputLabel: 'a0',
    });
    assert.equal(alignedFit.ok, true);
    assert.equal(alignedFit.strategy, 'atempo');
    assert.equal(alignedFit.overLimit, false);
    assert.equal(alignedFit.probedAudio.source, 'ffprobe');
    assert.match(alignedFit.filter, /atempo=/);

    // Over-limit: 3s audio into 1.2s shot (2.5x > 1.5x) -> clamped 1.5x, NEVER hard-cut (no atrim, empty trimArgs)
    const alignedOver = await alignSingleSlotAudioAsync({
      shotDurationSec: 1.2,
      audioPath: wavPath,
      maxAtempo: 1.5,
      inputLabel: '1:a',
      outputLabel: 'a0',
    });
    assert.equal(alignedOver.ok, true);
    assert.equal(alignedOver.strategy, 'atempo');
    assert.equal(alignedOver.overLimit, true);
    assert.equal(alignedOver.hardCut, false);
    assert.equal(alignedOver.preserveFullDialogue, true);
    assert.equal(alignedOver.trimArgs.length, 0);
    assert.doesNotMatch(alignedOver.filter, /atrim=/);
    assert.ok(alignedOver.warnings.some((w) => w.code === 'AUDIO_DURATION_OVER_LIMIT'));

    // Shorter audio: 3s into 5s -> apad
    const alignedPad = buildSingleSlotAudioAlignment({
      shotDurationSec: 5,
      audioPath: wavPath,
      inputLabel: '1:a',
      outputLabel: 'a0',
    });
    assert.equal(alignedPad.strategy, 'apad');
    assert.match(alignedPad.filter, /apad=pad_dur=/);

    // Fallback: missing file -> anullsrc + AUDIO_PROBE_FALLBACK
    const missingProbe = buildSingleSlotAudioAlignment({
      shotDurationSec: 2,
      audioPath: path.join(dir, 'nope.wav'),
      outputLabel: 'a0',
    });
    assert.equal(missingProbe.strategy, 'anullsrc');
    assert.equal(missingProbe.probedAudio.fallback, true);
    assert.equal(missingProbe.probedAudio.error, 'FILE_NOT_FOUND');
    assert.ok(missingProbe.warnings.some((w) => w.code === 'AUDIO_PROBE_FALLBACK'));

    // Fallback: missing ffprobe binary
    const noBin = probeAudioDurationSync(wavPath, { ffprobeBin: 'ffprobe_definitely_missing_xyz' });
    assert.equal(noBin.ok, false);
    assert.equal(noBin.hasAudio, false);
    assert.equal(noBin.error, 'FFPROBE_UNAVAILABLE');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('r91-06 episodeRenderer and timelineExport wire optional slot audio alignment without hard-cutting dialogue', async () => {
  if (!detectSystemBinary('ffmpeg') || !detectSystemBinary('ffprobe')) return;
  const dataDir = makeTempDir('reelnode-r91-render-');
  const projectId = 'proj_audio';
  const mediaDir = path.join(dataDir, 'projects', projectId, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });

  try {
    const clip1 = path.join(mediaDir, 'c1.mp4');
    const clip2 = path.join(mediaDir, 'c2.mp4');
    const wavLong = path.join(mediaDir, 'long_dialogue.wav');
    const wavShort = path.join(mediaDir, 'short_dialogue.wav');
    makeSyntheticVideo(clip1, 1);
    makeSyntheticVideo(clip2, 2);
    makeSyntheticWav(wavLong, 3.0);
    makeSyntheticWav(wavShort, 1.0);

    // 1) buildEpisodeStitchArgs with audioSlotAlign=true (atempo over-limit, apad, anullsrc)
    const stitch = buildEpisodeStitchArgs({
      clips: [
        { path: clip1, targetDurationSec: 1.0, audioPath: wavLong, audioDurationSec: 3.0, alignAudio: true },
        { path: clip2, targetDurationSec: 2.0, audioPath: wavShort, audioDurationSec: 1.0, alignAudio: true },
        { path: clip2, targetDurationSec: 1.5, hasAudio: false, alignAudio: true },
      ],
      outputPath: path.join(dataDir, 'out.mp4'),
      audioSlotAlign: true,
      maxAtempo: 1.5,
    });
    assert.equal(stitch.ok, true);
    assert.equal(stitch.audioSlotAlign, true);
    assert.equal(stitch.hasOverLimitAudio, true);
    assert.equal(stitch.slotAlignments[0].strategy, 'atempo');
    assert.equal(stitch.slotAlignments[0].overLimit, true);
    assert.equal(stitch.slotAlignments[1].strategy, 'apad');
    assert.equal(stitch.slotAlignments[2].strategy, 'anullsrc');
    const fc = stitch.args[stitch.args.indexOf('-filter_complex') + 1];
    assert.match(fc, /atempo=1\.5000/);
    assert.match(fc, /apad=pad_dur=/);
    assert.match(fc, /anullsrc=/);
    // Over-limit slot must NOT emit episode-level -t truncation after -filter_complex
    const postFcArgs = stitch.args.slice(stitch.args.indexOf('-filter_complex') + 2);
    assert.equal(postFcArgs.includes('-t'), false, 'Over-limit dialogue must not be hard-cut by episode -t');

    // 2) previewRenderPlan probes separate audioPath from disk safely
    const preview = previewRenderPlan(dataDir, projectId, {
      clips: [
        { path: 'media/c1.mp4', targetDurationSec: 1.0, audioPath: 'media/long_dialogue.wav' },
        { path: 'media/c2.mp4', targetDurationSec: 2.0, audioPath: 'media/short_dialogue.wav' },
      ],
      audioSlotAlign: true,
      maxAtempo: 1.5,
    });
    assert.equal(preview.ok, true);
    assert.equal(preview.audioSlotAlign, true);
    assert.equal(preview.hasOverLimitAudio, true);
    assert.equal(preview.slotAlignments[0].strategy, 'atempo');
    assert.equal(preview.slotAlignments[1].strategy, 'apad');

    // 3) timelineExport standard stitch path + Smart Rough Cut path
    const timeline = {
      projectId,
      aspectRatio: '9:16',
      fps: 24,
      clips: [
        { id: 'v1', track: 'video', sourceRef: clip1, startSec: 0, durationSec: 1.0, sourceInSec: 0, sourceOutSec: 1.0 },
        { id: 'v2', track: 'video', sourceRef: clip2, startSec: 1.0, durationSec: 2.0, sourceInSec: 0, sourceOutSec: 2.0 },
      ],
    };

    const tlStd = buildTimelineFfmpegCommand(timeline, {
      dataDir,
      alignAudioSlots: true,
      slotAudios: [
        { clipId: 'v1', audioPath: wavLong },
        { clipId: 'v2', audioPath: wavShort },
      ],
    });
    assert.equal(tlStd.ok, true);
    assert.equal(tlStd.audioSlotAlign, true);
    assert.equal(tlStd.hasOverLimitAudio, true);
    assert.equal(tlStd.slotAlignments[0].strategy, 'atempo');
    assert.equal(tlStd.slotAlignments[1].strategy, 'apad');

    const tlRc = buildTimelineFfmpegCommand(timeline, {
      dataDir,
      useRoughCutFilters: true,
      alignAudioSlots: true,
      slotAudios: [
        { clipId: 'v1', audioPath: wavLong },
        { clipId: 'v2', audioPath: wavShort },
      ],
    });
    assert.equal(tlRc.ok, true);
    assert.equal(tlRc.audioSlotAlign, true);
    assert.equal(tlRc.hasOverLimitAudio, true);
    const rcFc = tlRc.args[tlRc.args.indexOf('-filter_complex') + 1];
    assert.match(rcFc, /atempo=1\.5000/);
    assert.match(rcFc, /apad=pad_dur=/);
    const rcPostFc = tlRc.args.slice(tlRc.args.indexOf('-filter_complex') + 2);
    assert.equal(rcPostFc.includes('-t'), false, 'RoughCut over-limit dialogue must not be truncated by -t');

    // 4) Default buildEpisodeStitchArgs without audioSlotAlign remains unaffected
    const defaultStitch = buildEpisodeStitchArgs({
      clips: [{ path: clip1, durationSec: 1, hasAudio: false }],
      outputPath: path.join(dataDir, 'out_default.mp4'),
    });
    assert.equal(defaultStitch.ok, true);
    assert.equal(defaultStitch.audioSlotAlign, undefined);
    assert.equal(defaultStitch.hasAudio, false);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('r91-07 HTTP /api/audio/graph blocks path traversal and probes safe project audioPath', async () => {
  if (!detectSystemBinary('ffmpeg') || !detectSystemBinary('ffprobe')) return;
  const dataDir = makeTempDir('reelnode-r91-audiograph-http-');
  const projectId = 'proj_ag';
  const mediaDir = path.join(dataDir, 'projects', projectId, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  makeSyntheticWav(path.join(mediaDir, 'vo.wav'), 2.4);

  const srv = await startServer(dataDir);
  try {
    const blocked = await fetch(`${srv.baseUrl}/api/audio/graph`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        projectId,
        audioPath: '../../etc/passwd',
        shotDurationSec: 2,
      }),
    });
    assert.equal(blocked.status, 400);

    const okRes = await fetch(`${srv.baseUrl}/api/audio/graph`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        projectId,
        audioPath: 'vo.wav',
        shotDurationSec: 2.0,
        hasBgm: false,
      }),
    }).then((r) => r.json());
    assert.equal(okRes.slotAlignment.strategy, 'atempo');
    assert.equal(okRes.slotAlignment.probedAudio.source, 'ffprobe');
  } finally {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
