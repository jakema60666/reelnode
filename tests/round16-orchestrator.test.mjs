import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  recordApprovedBrief,
  checkBriefAllowance,
  consumeBriefUsage,
  recordRunTiming,
  estimateDuration,
  selectBestCandidate,
  validateCameraDag,
  validateResumeCache,
  createOrchestratorMcpHandlers,
} from '../server/directorOrchestrator.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');

function makeTempDir(prefix = 'reelnode-r16-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Brief First Gate enforces BRIEF_REQUIRED, MODEL_NOT_IN_BRIEF, and BRIEF_QUOTA_EXCEEDED', () => {
  const dataDir = makeTempDir();
  const projectId = 'ep16_brief';
  try {
    // No brief yet -> 403 BRIEF_REQUIRED
    const noBrief = checkBriefAllowance(dataDir, projectId, { kind: 'image', modelId: 'nano-banana-3-web' });
    assert.equal(noBrief.ok, false);
    assert.equal(noBrief.status, 403);
    assert.equal(noBrief.error, 'BRIEF_REQUIRED');

    // Approve brief
    const approved = recordApprovedBrief(dataDir, projectId, {
      maxImages: 2,
      maxVideos: 1,
      allowedModels: ['nano-banana-3-web', 'omni-flow-web'],
      approvedBy: 'director',
      notes: 'Pilot teaser budget',
    });
    assert.equal(approved.ok, true);
    assert.equal(approved.status, 201);

    // Disallowed model -> 403 MODEL_NOT_IN_BRIEF
    const badModel = checkBriefAllowance(dataDir, projectId, { kind: 'video', modelId: 'unapproved-model' });
    assert.equal(badModel.ok, false);
    assert.equal(badModel.status, 403);
    assert.equal(badModel.error, 'MODEL_NOT_IN_BRIEF');

    // Consume within quota
    const u1 = consumeBriefUsage(dataDir, projectId, { kind: 'image', count: 2, modelId: 'nano-banana-3-web' });
    assert.equal(u1.ok, true);
    assert.equal(u1.remainingImages, 0);

    // Exceeds quota -> 429 BRIEF_QUOTA_EXCEEDED
    const over = consumeBriefUsage(dataDir, projectId, { kind: 'image', count: 1, modelId: 'nano-banana-3-web' });
    assert.equal(over.ok, false);
    assert.equal(over.status, 429);
    assert.equal(over.error, 'BRIEF_QUOTA_EXCEEDED');

    // Video quota still intact
    const v1 = consumeBriefUsage(dataDir, projectId, { kind: 'video', count: 1, modelId: 'omni-flow-web' });
    assert.equal(v1.ok, true);
    assert.equal(v1.remainingVideos, 0);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Historical duration estimator handles cold fallback and bucketed p50/p90 ETA', () => {
  const dataDir = makeTempDir();
  const projectId = 'ep16_eta';
  try {
    // Cold global default fallback
    const cold = estimateDuration(dataDir, projectId, { modelId: 'omni-flow-web', kind: 'video' });
    assert.equal(cold.ok, true);
    assert.equal(cold.sampleCount, 0);
    assert.equal(cold.basis, 'global_default');
    assert.ok(cold.estimatedMs > 0);

    // Record timings for model_a video
    for (const ms of [40000, 50000, 60000, 70000, 120000]) {
      assert.equal(recordRunTiming(dataDir, projectId, { modelId: 'omni-flow-web', kind: 'video', durationMs: ms }).ok, true);
    }
    // Failed timing ignored in ETA
    recordRunTiming(dataDir, projectId, { modelId: 'omni-flow-web', kind: 'video', durationMs: 999999, ok: false });

    const warm = estimateDuration(dataDir, projectId, { modelId: 'omni-flow-web', kind: 'video' });
    assert.equal(warm.sampleCount, 5);
    assert.equal(warm.basis, 'model_kind:omni-flow-web:video');
    assert.equal(warm.estimatedMs, 68000);
    assert.equal(warm.p50Ms, 60000);
    assert.equal(warm.p90Ms, 120000);

    // Unseen model falls back to kind-only bucket
    const kindFb = estimateDuration(dataDir, projectId, { modelId: 'other-video-model', kind: 'video' });
    assert.equal(kindFb.basis, 'kind_fallback:video');
    assert.equal(kindFb.sampleCount, 5);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('selectBestCandidate ranks deterministically, disqualifies subtitles/0-byte, and reports margin', () => {
  const res = selectBestCandidate([
    { id: 'cand_sub', identityScore: 0.99, sceneScore: 0.99, sharpnessScore: 0.99, hasSubtitles: true, bytes: 1024 },
    { id: 'cand_zero', identityScore: 0.95, sceneScore: 0.95, sharpnessScore: 0.95, bytes: 0 },
    { id: 'cand_a', identityScore: 0.90, sceneScore: 0.85, sharpnessScore: 0.80, aspectMatch: true, bytes: 4096 },
    { id: 'cand_b', identityScore: 0.70, sceneScore: 0.80, sharpnessScore: 0.75, aspectMatch: true, bytes: 4096 },
  ]);

  assert.equal(res.ok, true);
  assert.equal(res.winner.id, 'cand_a');
  assert.equal(res.runnerUp.id, 'cand_b');
  assert.ok(res.margin > 0);
  assert.equal(res.disqualifiedCount, 2);

  const subRej = res.rejected.find((r) => r.id === 'cand_sub');
  assert.ok(subRej.reasons.includes('subtitles_detected'));
  const zeroRej = res.rejected.find((r) => r.id === 'cand_zero');
  assert.ok(zeroRej.reasons.includes('zero_or_negative_bytes'));
  const lowRej = res.rejected.find((r) => r.id === 'cand_b');
  assert.match(lowRej.reasons[0], /lower_score_than_cand_a_by_/);
});

test('validateCameraDag detects cycles/missing refs and validateResumeCache flags bad entries', () => {
  // Valid DAG
  const valid = validateCameraDag([
    { id: 'root', dependsOn: [] },
    { id: 'cam_a', dependsOn: ['root'] },
    { id: 'cam_b', dependsOn: ['root'] },
    { id: 'merge', dependsOn: ['cam_a', 'cam_b'] },
  ]);
  assert.equal(valid.valid, true);
  assert.deepEqual(valid.executionOrder, ['root', 'cam_a', 'cam_b', 'merge']);

  // Cycle deadlock
  const cyclic = validateCameraDag([
    { id: 'a', dependsOn: ['c'] },
    { id: 'b', dependsOn: ['a'] },
    { id: 'c', dependsOn: ['b'] },
  ]);
  assert.equal(cyclic.valid, false);
  assert.ok(cyclic.cycles.length >= 1);
  assert.deepEqual(cyclic.executionOrder, []);

  // Missing parent ref
  const missing = validateCameraDag([
    { id: 'child', dependsOn: ['nonexistent'] },
  ]);
  assert.equal(missing.valid, false);
  assert.equal(missing.missingRefs.length, 1);

  // Resume cache validation
  const cache = validateResumeCache(
    [
      { nodeId: 'n_ok', path: 'cache/ok.png' },
      { nodeId: 'n_missing', path: 'cache/missing.png' },
      { nodeId: 'n_zero', path: 'cache/zero.png' },
      { nodeId: 'n_corrupt', path: 'cache/corrupt.png' },
    ],
    {
      'cache/ok.png': { exists: true, size: 2048 },
      'cache/missing.png': { exists: false, size: 0 },
      'cache/zero.png': { exists: true, size: 0 },
      'cache/corrupt.png': { exists: true, size: 512, corrupt: true },
    }
  );
  assert.equal(cache.ok, true);
  assert.equal(cache.needsRebuild, true);
  assert.equal(cache.validNodes.length, 1);
  assert.equal(cache.validNodes[0].nodeId, 'n_ok');
  assert.equal(cache.rebuildNodes.length, 3);
});

test('HTTP orchestrator routes work end-to-end on ephemeral server', async () => {
  const dataDir = makeTempDir();
  const projectId = 'http_r16';

  const child = spawn('node', [path.join(REPO_ROOT, 'server/index.mjs')], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      HOST: 'localhost',
      PORT: '0',
      DATA_DIR: dataDir,
      REELNODE_ACCESS_TOKEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const baseUrl = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('server start timeout')), 8000);
      child.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf-8');
        const m = /localhost:(\d+)/.exec(buf);
        if (m) {
          clearTimeout(timer);
          resolve(`http://localhost:${m[1]}`);
        }
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`server exited early with code ${code}: ${buf}`));
      });
    });

    // POST /api/orchestrator/brief
    const briefRes = await fetch(`${baseUrl}/api/orchestrator/brief`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, maxImages: 3, maxVideos: 1, allowedModels: ['nano-banana-3-web'] }),
    });
    assert.equal(briefRes.status, 201);

    // POST /api/orchestrator/brief/check (consume)
    const checkRes = await fetch(`${baseUrl}/api/orchestrator/brief/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, kind: 'image', modelId: 'nano-banana-3-web', consume: true }),
    });
    assert.equal(checkRes.status, 200);
    const checkJson = await checkRes.json();
    assert.equal(checkJson.remainingImages, 2);

    // POST /api/orchestrator/estimate (record + query)
    const estRes = await fetch(`${baseUrl}/api/orchestrator/estimate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId,
        modelId: 'nano-banana-3-web',
        kind: 'image',
        recordSample: { modelId: 'nano-banana-3-web', kind: 'image', durationMs: 14000 },
      }),
    });
    assert.equal(estRes.status, 200);
    const estJson = await estRes.json();
    assert.equal(estJson.estimatedMs, 14000);

    // POST /api/orchestrator/candidates/select
    const selRes = await fetch(`${baseUrl}/api/orchestrator/candidates/select`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        candidates: [
          { id: 'c1', identityScore: 0.9, sceneScore: 0.9, sharpnessScore: 0.9, bytes: 100 },
          { id: 'c2', identityScore: 0.5, sceneScore: 0.5, sharpnessScore: 0.5, bytes: 100 },
        ],
      }),
    });
    assert.equal(selRes.status, 200);
    const selJson = await selRes.json();
    assert.equal(selJson.winner.id, 'c1');

    // POST /api/orchestrator/dag/validate
    const dagRes = await fetch(`${baseUrl}/api/orchestrator/dag/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nodes: [{ id: 's1' }, { id: 's2', dependsOn: ['s1'] }],
        cacheEntries: [{ nodeId: 's1', path: 'missing.png' }],
        existingFiles: {},
      }),
    });
    assert.equal(dagRes.status, 200);
    const dagJson = await dagRes.json();
    assert.equal(dagJson.valid, true);
    assert.equal(dagJson.cache.needsRebuild, true);

    // GET /api/orchestrator/state
    const stateRes = await fetch(`${baseUrl}/api/orchestrator/state?projectId=${projectId}`);
    assert.equal(stateRes.status, 200);
    const stateJson = await stateRes.json();
    assert.equal(stateJson.usage.images, 1);

    // MCP handler smoke
    const mcp = createOrchestratorMcpHandlers(dataDir);
    assert.equal(mcp.orchestrator_validate_dag({ nodes: [{ id: 'a' }] }).valid, true);
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
