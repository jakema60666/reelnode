import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createRequire } from 'node:module';
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  fetchPinnedSafeUrl,
  readStreamWithLimit,
  assertSafeOutboundUrlWithDns,
} from '../server/securityR2.mjs';
import { createJsonProjectStore } from '../server/core.mjs';
import { withProjectLock } from '../server/concurrency.mjs';
import {
  loadProductionState,
  recordShotDraft,
} from '../server/productionGuards.mjs';
import { synthesizeBgmPresetWav } from '../server/smartRoughCutService.mjs';
import { renderEpisodeMp4 } from '../server/episodeRenderer.mjs';
import { createAgentTask, claimAgentTask, submitAgentAsset, listAgentTasks } from '../server/agentRuntime.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_PATH = path.join(REPO_ROOT, 'server/index.mjs');
const LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.');
const LOOPBACK_URL_RE = new RegExp(`http://${LOOPBACK_IPV4.replace(/\./g, '\\.')}:(\\d+)`);

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

function startServer(dataDir, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER_PATH], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        HOST: LOOPBACK_IPV4,
        PORT: '0',
        DATA_DIR: dataDir,
        REELNODE_ACCESS_TOKEN: '',
        REELNODE_HUMAN_REVIEW_TOKEN: '',
        REELNODE_CORS_ORIGIN: '',
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Server start timeout. stdout=${out} stderr=${err}`));
    }, 8000);
    child.stdout.on('data', (chunk) => {
      out += chunk.toString();
      const m = LOOPBACK_URL_RE.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve({ child, baseUrl: `http://${LOOPBACK_IPV4}:${m[1]}`, port: Number(m[1]), stdout: () => out, stderr: () => err });
      }
    });
    child.stderr.on('data', (chunk) => {
      err += chunk.toString();
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (!LOOPBACK_URL_RE.test(out)) {
        reject(new Error(`Server exited early (${code}): ${err}`));
      }
    });
  });
}

function compileElectronSecurity(outDir) {
  const tscBin = path.join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
  const srcFile = path.join(REPO_ROOT, 'electron', 'security.ts');
  const res = spawnSync(process.execPath, [
    tscBin,
    srcFile,
    '--outDir', outDir,
    '--module', 'CommonJS',
    '--target', 'ES2022',
    '--moduleResolution', 'Node',
    '--esModuleInterop',
    '--strict',
    '--skipLibCheck',
  ], { encoding: 'utf-8' });
  assert.equal(res.status, 0, `tsc failed: ${res.stdout}\n${res.stderr}`);
  const require = createRequire(import.meta.url);
  return require(path.join(outDir, 'security.js'));
}

test('R100B HTTP (Bearer + HUMAN_REVIEW_TOKEN): review proof isolation, CORS, media Range/headers, static canvas, corrupt JSON', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r100b-http1-'));
  const accessToken = 'agent-bearer-token-r100b';
  const humanToken = 'human-secret-token-r100b';
  const srv = await startServer(dataDir, {
    REELNODE_ACCESS_TOKEN: accessToken,
    REELNODE_HUMAN_REVIEW_TOKEN: humanToken,
    REELNODE_CORS_ORIGIN: '*, https://trusted.example',
  });

  try {
    const authHeaders = {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    };

    // Seed project + media + task awaiting review
    const store = createJsonProjectStore(dataDir);
    store.save('proj_r100b', {
      id: 'proj_r100b',
      revision: 0,
      nodes: [{ id: 'n1', type: 'video', data: { takes: [], requireReview: true } }],
      edges: [],
    });
    const inboxDir = path.join(dataDir, 'projects', 'proj_r100b', 'bridge', 'inbox');
    const mediaDir = path.join(dataDir, 'projects', 'proj_r100b', 'media');
    fs.mkdirSync(inboxDir, { recursive: true });
    fs.mkdirSync(mediaDir, { recursive: true });
    fs.writeFileSync(path.join(inboxDir, 'shot.mp4'), Buffer.from('0123456789ABCDEF'));
    fs.writeFileSync(path.join(mediaDir, 'sample.txt'), Buffer.from('0123456789ABCDEF'));
    fs.writeFileSync(path.join(mediaDir, 'img.png'), TINY_PNG);

    assert.equal(createAgentTask(dataDir, { taskId: 't_r100b', projectId: 'proj_r100b', nodeId: 'n1', requireReview: true }).ok, true);
    assert.equal(claimAgentTask(dataDir, 't_r100b', { agentId: 'worker-bot' }).ok, true);
    assert.equal(submitAgentAsset(dataDir, store, 't_r100b', { agentId: 'worker-bot', filePath: 'bridge/inbox/shot.mp4' }).ok, true);

    // 1. Missing reviewerType -> 400
    const missType = await fetch(`${srv.baseUrl}/api/agent/reviews/n1/decision`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ projectId: 'proj_r100b', decision: 'approve', reviewerId: 'alice' }),
    });
    assert.equal(missType.status, 400);
    assert.equal((await missType.json()).error, 'MISSING_REVIEWER_TYPE');

    // 2. Missing reviewerId -> 400
    const missId = await fetch(`${srv.baseUrl}/api/agent/reviews/n1/decision`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ projectId: 'proj_r100b', decision: 'approve', reviewerType: 'human' }),
    });
    assert.equal(missId.status, 400);
    assert.equal((await missId.json()).error, 'MISSING_REVIEWER_ID');

    // 3. Spoofed human using agent Bearer + body.humanProof=true -> 403 HUMAN_PROOF_REQUIRED
    const spoof = await fetch(`${srv.baseUrl}/api/agent/reviews/n1/decision`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        projectId: 'proj_r100b',
        decision: 'approve',
        reviewerType: 'human',
        reviewerId: 'alice',
        humanProof: true,
      }),
    });
    assert.equal(spoof.status, 403);
    assert.equal((await spoof.json()).error, 'HUMAN_PROOF_REQUIRED');
    assert.equal(listAgentTasks(dataDir, { projectId: 'proj_r100b' }).tasks[0].status, 'awaiting_review');

    // 4. Correct x-reelnode-human-review-token header -> 200 approved
    const approved = await fetch(`${srv.baseUrl}/api/agent/reviews/n1/decision`, {
      method: 'POST',
      headers: {
        ...authHeaders,
        'x-reelnode-human-review-token': humanToken,
      },
      body: JSON.stringify({
        projectId: 'proj_r100b',
        decision: 'approve',
        reviewerType: 'human',
        reviewerId: 'alice',
        feedback: 'LGTM',
      }),
    });
    assert.equal(approved.status, 200);
    assert.equal((await approved.json()).task.status, 'done');

    // 5. Cross-site Origin denied on OPTIONS and /api/health, never returns ACAO *
    const optEvil = await fetch(`${srv.baseUrl}/api/projects`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' },
    });
    assert.equal(optEvil.status, 403);
    assert.equal(optEvil.headers.get('access-control-allow-origin'), null);

    const healthEvil = await fetch(`${srv.baseUrl}/api/health`, {
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(healthEvil.status, 403);
    assert.equal(healthEvil.headers.get('access-control-allow-origin'), null);

    // Loopback Origin echoed exactly
    const healthLoopback = await fetch(`${srv.baseUrl}/api/health`, {
      headers: { Origin: 'http://127.0.0.1:5173' },
    });
    assert.equal(healthLoopback.status, 200);
    assert.equal(healthLoopback.headers.get('access-control-allow-origin'), 'http://127.0.0.1:5173');

    // Explicit allowlist origin echoed, '*' ignored
    const healthTrusted = await fetch(`${srv.baseUrl}/api/health`, {
      headers: { Origin: 'https://trusted.example' },
    });
    assert.equal(healthTrusted.status, 200);
    assert.equal(healthTrusted.headers.get('access-control-allow-origin'), 'https://trusted.example');

    // 6. Media security headers & strict Range handling
    const fullPng = await fetch(`${srv.baseUrl}/api/media/proj_r100b/img.png`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    assert.equal(fullPng.status, 200);
    assert.equal(fullPng.headers.get('content-type'), 'image/png');
    assert.equal(fullPng.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(fullPng.headers.get('content-security-policy'), 'sandbox');

    const suffix = await fetch(`${srv.baseUrl}/api/media/proj_r100b/sample.txt`, {
      headers: { Authorization: `Bearer ${accessToken}`, Range: 'bytes=-5' },
    });
    assert.equal(suffix.status, 206);
    assert.equal(suffix.headers.get('content-range'), 'bytes 11-15/16');
    assert.equal(await suffix.text(), 'BCDEF');

    for (const badRange of ['bytes=999-1000', 'bytes=abc-def', 'bytes=0-2,4-6', 'bytes=10-5']) {
      const r416 = await fetch(`${srv.baseUrl}/api/media/proj_r100b/sample.txt`, {
        headers: { Authorization: `Bearer ${accessToken}`, Range: badRange },
      });
      assert.equal(r416.status, 416, `Expected 416 for Range: ${badRange}`);
      assert.equal(r416.headers.get('content-range'), 'bytes */16');
    }

    // 7. Static canvas serving + traversal rejection
    const mvpHtml = await fetch(`${srv.baseUrl}/reelnode-mvp.html`);
    assert.equal(mvpHtml.status, 200);
    assert.match(mvpHtml.headers.get('content-type') || '', /text\/html/);
    assert.equal(mvpHtml.headers.get('x-content-type-options'), 'nosniff');

    const canvasJs = await fetch(`${srv.baseUrl}/canvas/mvp-core.js`);
    assert.equal(canvasJs.status, 200);
    assert.match(canvasJs.headers.get('content-type') || '', /javascript/);
    assert.equal(canvasJs.headers.get('x-content-type-options'), 'nosniff');

    const httpMod = await import('node:http');
    const canvasEscStatus = await new Promise((resolve, reject) => {
      const req = httpMod.request({
        hostname: LOOPBACK_IPV4,
        port: srv.port,
        path: '/canvas/%2e%2e/package.json',
        method: 'GET',
      }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(canvasEscStatus, 403);

    // 8. Corrupt JSON backup & no silent overwrite
    const badProjPath = path.join(dataDir, 'projects', 'corrupt_proj', 'project.json');
    fs.mkdirSync(path.dirname(badProjPath), { recursive: true });
    const rawCorrupt = '{broken-project-json';
    fs.writeFileSync(badProjPath, rawCorrupt, 'utf-8');
    assert.throws(() => store.get('corrupt_proj'), (err) => err.code === 'CORRUPT_JSON');
    assert.equal(fs.readFileSync(badProjPath, 'utf-8'), rawCorrupt);
    const projBackups = fs.readdirSync(path.dirname(badProjPath)).filter((f) => f.includes('.corrupt.'));
    assert.ok(projBackups.length >= 1, 'Expected .corrupt backup for project.json');

    const badTasksPath = path.join(dataDir, 'agent-tasks.json');
    const rawBadTasks = '{broken-tasks-json';
    fs.writeFileSync(badTasksPath, rawBadTasks, 'utf-8');
    assert.throws(() => listAgentTasks(dataDir), (err) => err.code === 'CORRUPT_JSON');
    assert.equal(fs.readFileSync(badTasksPath, 'utf-8'), rawBadTasks);
    const taskBackups = fs.readdirSync(dataDir).filter((f) => f.startsWith('agent-tasks.json.corrupt.'));
    assert.ok(taskBackups.length >= 1, 'Expected .corrupt backup for agent-tasks.json');
  } finally {
    srv.child.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('R100B HTTP (Loopback no-token): Host/Origin/CSRF enforcement and rotating .human-review-code', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r100b-http2-'));
  const srv = await startServer(dataDir);
  try {
    const codePath = path.join(dataDir, '.human-review-code');
    assert.ok(fs.existsSync(codePath));
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(codePath).mode & 0o777, 0o600);
    }
    const firstCode = fs.readFileSync(codePath, 'utf-8').trim();
    assert.ok(firstCode.length >= 8);
    assert.ok(!srv.stdout().includes(firstCode), 'Confirmation code must never be logged');

    // Cross-site write rejected 403
    const evilWrite = await fetch(`${srv.baseUrl}/api/agent/tasks`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId: 't_x', projectId: 'p1', nodeId: 'n1' }),
    });
    assert.equal(evilWrite.status, 403);
    assert.equal(evilWrite.headers.get('access-control-allow-origin'), null);

    // Loopback Origin write without custom header / json Content-Type -> 403 CSRF_HEADER_REQUIRED
    const noCsrf = await fetch(`${srv.baseUrl}/api/agent/tasks`, {
      method: 'POST',
      headers: { Origin: 'http://127.0.0.1:5173', 'Content-Type': 'text/plain' },
      body: '{}',
    });
    assert.equal(noCsrf.status, 403);
    assert.equal((await noCsrf.json()).error, 'CSRF_HEADER_REQUIRED');

    // Spoofed Host header -> 403 HOST_NOT_ALLOWED (via raw http.request since fetch restricts Host)
    const httpMod = await import('node:http');
    const hostStatus = await new Promise((resolve, reject) => {
      const req = httpMod.request({
        hostname: LOOPBACK_IPV4,
        port: srv.port,
        path: '/api/projects',
        method: 'GET',
        headers: { Host: 'evil.rebind.example:8787' },
      }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(hostStatus, 403);

    // Seed review task & approve with confirmation code -> code rotates
    const store = createJsonProjectStore(dataDir);
    store.save('p_code', { id: 'p_code', revision: 0, nodes: [{ id: 's1', type: 'video', data: { takes: [], requireReview: true } }], edges: [] });
    const inbox = path.join(dataDir, 'projects', 'p_code', 'bridge', 'inbox');
    fs.mkdirSync(inbox, { recursive: true });
    fs.writeFileSync(path.join(inbox, 'c.mp4'), Buffer.from('mp4bytes'));
    createAgentTask(dataDir, { taskId: 't_code', projectId: 'p_code', nodeId: 's1', requireReview: true });
    claimAgentTask(dataDir, 't_code', { agentId: 'bot' });
    submitAgentAsset(dataDir, store, 't_code', { agentId: 'bot', filePath: 'bridge/inbox/c.mp4' });

    const okApprove = await fetch(`${srv.baseUrl}/api/agent/reviews/s1/decision`, {
      method: 'POST',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        'Content-Type': 'application/json',
        'x-reelnode-human-confirmation': firstCode,
      },
      body: JSON.stringify({ projectId: 'p_code', decision: 'approve', reviewerType: 'human', reviewerId: 'owner' }),
    });
    assert.equal(okApprove.status, 200);
    assert.equal(okApprove.headers.get('access-control-allow-origin'), 'http://127.0.0.1:5173');

    const rotatedCode = fs.readFileSync(codePath, 'utf-8').trim();
    assert.notEqual(rotatedCode, firstCode, 'Confirmation code must rotate after human decision');

    // Reusing old confirmation code fails 403
    const reuse = await fetch(`${srv.baseUrl}/api/agent/reviews/s1/decision`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-reelnode-human-confirmation': firstCode,
      },
      body: JSON.stringify({ projectId: 'p_code', decision: 'approve', reviewerType: 'human', reviewerId: 'owner' }),
    });
    assert.equal(reuse.status, 403);
    assert.equal((await reuse.json()).error, 'HUMAN_PROOF_REQUIRED');

    // Cross-site Origin + X-ReelNode-Review-Intent rejected 403 ORIGIN_NOT_ALLOWED in loopback mode
    const crossSiteIntent = await fetch(`${srv.baseUrl}/api/agent/reviews/s1/decision`, {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example',
        'Content-Type': 'application/json',
        'X-ReelNode-Review-Intent': 'human-decision',
      },
      body: JSON.stringify({
        projectId: 'p_code',
        decision: 'approve',
        reviewerType: 'human',
        reviewerId: 'human-user',
      }),
    });
    assert.equal(crossSiteIntent.status, 403);
    assert.equal((await crossSiteIntent.json()).error, 'ORIGIN_NOT_ALLOWED');
  } finally {
    srv.child.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('R100B HTTP (Review Intent): same-origin X-ReelNode-Review-Intent contract and negative cases', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r100b-intent-'));
  const accessToken = 'agent-bearer-token-intent';
  const srv = await startServer(dataDir, {
    REELNODE_ACCESS_TOKEN: accessToken,
    REELNODE_CORS_ORIGIN: 'https://trusted.example',
  });

  try {
    const codePath = path.join(dataDir, '.human-review-code');
    const initialCode = fs.readFileSync(codePath, 'utf-8').trim();

    const store = createJsonProjectStore(dataDir);
    store.save('p_intent', {
      id: 'p_intent',
      revision: 0,
      nodes: [{ id: 'n_int', type: 'video', data: { takes: [], requireReview: true } }],
      edges: [],
    });
    const inboxDir = path.join(dataDir, 'projects', 'p_intent', 'bridge', 'inbox');
    fs.mkdirSync(inboxDir, { recursive: true });
    fs.writeFileSync(path.join(inboxDir, 'shot.mp4'), Buffer.from('0123456789ABCDEF'));

    assert.equal(createAgentTask(dataDir, { taskId: 't_intent', projectId: 'p_intent', nodeId: 'n_int', requireReview: true }).ok, true);
    assert.equal(claimAgentTask(dataDir, 't_intent', { agentId: 'worker-bot' }).ok, true);
    assert.equal(submitAgentAsset(dataDir, store, 't_intent', { agentId: 'worker-bot', filePath: 'bridge/inbox/shot.mp4' }).ok, true);

    const decisionBody = JSON.stringify({
      decision: 'approve',
      feedback: 'looks good',
      projectId: 'p_intent',
      reviewerId: 'human-user',
      reviewerType: 'human',
    });

    // 0. OPTIONS preflight advertises X-ReelNode-Review-Intent
    const preflight = await fetch(`${srv.baseUrl}/api/agent/reviews/n_int/decision`, {
      method: 'OPTIONS',
      headers: {
        Origin: srv.baseUrl,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type, X-ReelNode-Review-Intent',
      },
    });
    assert.equal(preflight.status, 204);
    assert.match(preflight.headers.get('access-control-allow-headers') || '', /X-ReelNode-Review-Intent/i);

    // 1. Negative: intent + agent Bearer WITHOUT Origin -> 403 HUMAN_PROOF_REQUIRED
    const intentNoOrigin = await fetch(`${srv.baseUrl}/api/agent/reviews/n_int/decision`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        'X-ReelNode-Review-Intent': 'human-decision',
      },
      body: decisionBody,
    });
    assert.equal(intentNoOrigin.status, 403);
    assert.equal((await intentNoOrigin.json()).error, 'HUMAN_PROOF_REQUIRED');
    assert.equal(listAgentTasks(dataDir, { projectId: 'p_intent' }).tasks[0].status, 'awaiting_review');

    // 2. Negative: same-origin Origin WITHOUT intent (with agent Bearer) -> 403 HUMAN_PROOF_REQUIRED
    const sameOriginNoIntentBearer = await fetch(`${srv.baseUrl}/api/agent/reviews/n_int/decision`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Origin: srv.baseUrl,
        'Content-Type': 'application/json',
      },
      body: decisionBody,
    });
    assert.equal(sameOriginNoIntentBearer.status, 403);
    assert.equal((await sameOriginNoIntentBearer.json()).error, 'HUMAN_PROOF_REQUIRED');

    // 3. Negative: same-origin Origin WITHOUT intent (no Bearer) -> 401 Unauthorized
    const sameOriginNoIntentNoAuth = await fetch(`${srv.baseUrl}/api/agent/reviews/n_int/decision`, {
      method: 'POST',
      headers: {
        Origin: srv.baseUrl,
        'Content-Type': 'application/json',
      },
      body: decisionBody,
    });
    assert.equal(sameOriginNoIntentNoAuth.status, 401);

    // 4. Negative: cross-site Origin + intent (with agent Bearer) -> 403 HUMAN_PROOF_REQUIRED
    const crossSiteBearer = await fetch(`${srv.baseUrl}/api/agent/reviews/n_int/decision`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Origin: 'https://evil.example',
        'Content-Type': 'application/json',
        'X-ReelNode-Review-Intent': 'human-decision',
      },
      body: decisionBody,
    });
    assert.equal(crossSiteBearer.status, 403);
    assert.equal((await crossSiteBearer.json()).error, 'HUMAN_PROOF_REQUIRED');

    // 5. Negative: cross-site Origin + intent (no Bearer) -> 401 Unauthorized
    const crossSiteNoAuth = await fetch(`${srv.baseUrl}/api/agent/reviews/n_int/decision`, {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example',
        'Content-Type': 'application/json',
        'X-ReelNode-Review-Intent': 'human-decision',
      },
      body: decisionBody,
    });
    assert.equal(crossSiteNoAuth.status, 401);

    // 6. Negative: non-same-origin loopback port + intent (no Bearer, not in allowlist) -> 401 Unauthorized
    const otherPortNoAuth = await fetch(`${srv.baseUrl}/api/agent/reviews/n_int/decision`, {
      method: 'POST',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        'Content-Type': 'application/json',
        'X-ReelNode-Review-Intent': 'human-decision',
      },
      body: decisionBody,
    });
    assert.equal(otherPortNoAuth.status, 401);

    // 7. Negative (P0-1 fail-closed): same-origin Origin + X-ReelNode-Review-Intent is spoofable
    // by any local process and is NO LONGER a credential or 401 bypass.
    const spoofedNoAuth = await fetch(`${srv.baseUrl}/api/agent/reviews/n_int/decision`, {
      method: 'POST',
      headers: {
        Origin: srv.baseUrl,
        'Content-Type': 'application/json',
        'X-ReelNode-Review-Intent': 'human-decision',
      },
      body: decisionBody,
    });
    assert.equal(spoofedNoAuth.status, 401);
    assert.equal(listAgentTasks(dataDir, { projectId: 'p_intent' }).tasks[0].status, 'awaiting_review');

    // 8. Negative (P0-1 fail-closed): even WITH agent Bearer + same-origin Origin + intent,
    // missing independent human credential must still be rejected with HUMAN_PROOF_REQUIRED.
    const spoofedWithBearer = await fetch(`${srv.baseUrl}/api/agent/reviews/n_int/decision`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Origin: srv.baseUrl,
        'Content-Type': 'application/json',
        'X-ReelNode-Review-Intent': 'human-decision',
      },
      body: decisionBody,
    });
    assert.equal(spoofedWithBearer.status, 403);
    assert.equal((await spoofedWithBearer.json()).error, 'HUMAN_PROOF_REQUIRED');
    assert.equal(listAgentTasks(dataDir, { projectId: 'p_intent' }).tasks[0].status, 'awaiting_review');

    // 9. Positive: valid independent confirmation code approves and rotates code.
    const approved = await fetch(`${srv.baseUrl}/api/agent/reviews/n_int/decision`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Origin: srv.baseUrl,
        'Content-Type': 'application/json',
        'X-ReelNode-Human-Confirmation': initialCode,
      },
      body: decisionBody,
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.headers.get('access-control-allow-origin'), srv.baseUrl);
    const approvedJson = await approved.json();
    assert.equal(approvedJson.task.status, 'done');

    // Confirmation code rotates after successful human review approval.
    assert.notEqual(fs.readFileSync(codePath, 'utf-8').trim(), initialCode);
  } finally {
    srv.child.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('R100B Electron security.ts (compiled): AI host/provider pinning, saveAtomic sandbox, renderMp4 structured args, media path', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r100b-electron-'));
  const compileDir = path.join(tmpDir, 'compiled');
  const authDir = path.join(tmpDir, 'auth');
  const outsideDir = path.join(tmpDir, 'outside');
  fs.mkdirSync(compileDir, { recursive: true });
  fs.mkdirSync(authDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  try {
    const sec = compileElectronSecurity(compileDir);

    // 1. ai:request validation
    assert.equal(sec.validateAiRequestInput({ url: 'http://generativelanguage.googleapis.com/v1beta/models' }).ok, false);
    assert.equal(sec.validateAiRequestInput({ url: 'https://evil.example/v1' }).ok, false);
    assert.equal(sec.validateAiRequestInput({ url: 'https://generativelanguage.googleapis.com/v1beta', provider: 'openai' }).ok, false);
    assert.equal(sec.validateAiRequestInput({ url: 'https://api.openai.com/v1/chat/completions', provider: 'gemini' }).ok, false);
    assert.equal(sec.validateAiRequestInput({ url: 'https://api.openai.com/v1/models', method: 'DELETE' }).ok, false);
    const okGemini = sec.validateAiRequestInput({ url: 'https://generativelanguage.googleapis.com/v1beta/models' });
    assert.equal(okGemini.ok, true);
    assert.equal(okGemini.provider, 'gemini');
    const okOpenai = sec.validateAiRequestInput({ url: 'https://api.openai.com/v1/models', method: 'GET' });
    assert.equal(okOpenai.ok, true);
    assert.equal(okOpenai.provider, 'openai');

    // DNS pinning blocks private resolution
    const pinnedRes = await sec.fetchPinnedAiRequest(
      { url: 'https://api.openai.com/v1/models', method: 'GET' },
      { lookupFn: async () => [{ address: '127.0.0.1', family: 4 }] },
    );
    assert.equal(pinnedRes.ok, false);
    assert.equal(pinnedRes.status, 403);

    // 2. saveAtomic / isAuthorizedPath
    const okJson = path.join(authDir, 'proj.json');
    assert.equal(sec.isAuthorizedPath(okJson, [authDir], { allowedExts: ['.json'] }).ok, true);
    assert.equal(sec.isAuthorizedPath(path.join(outsideDir, 'evil.json'), [authDir], { allowedExts: ['.json'] }).ok, false);
    assert.equal(sec.isAuthorizedPath(path.join(authDir, 'bad.sh'), [authDir], { allowedExts: ['.json'] }).ok, false);
    const symEscapeJson = path.join(authDir, 'link.json');
    fs.symlinkSync(path.join(outsideDir, 'target.json'), symEscapeJson);
    assert.equal(sec.isAuthorizedPath(symEscapeJson, [authDir], { allowedExts: ['.json'] }).ok, false);

    // 3. renderMp4 structured validation
    const validClip = path.join(authDir, 'clip1.mp4');
    fs.writeFileSync(validClip, Buffer.from('mp4'));
    const outMp4 = path.join(authDir, 'out.mp4');
    assert.equal(sec.validateRenderMp4Request(['-i', validClip], [authDir], outMp4).ok, false);
    assert.equal(sec.validateRenderMp4Request({ inputs: [validClip], outputPath: outMp4, args: ['-y'] }, [authDir]).ok, false);
    assert.equal(sec.validateRenderMp4Request({ inputs: ['-i'], outputPath: outMp4 }, [authDir]).ok, false);
    assert.equal(sec.validateRenderMp4Request({ inputs: ['file:///etc/passwd'], outputPath: outMp4 }, [authDir]).ok, false);
    assert.equal(sec.validateRenderMp4Request({ inputs: [validClip], outputPath: path.join(outsideDir, 'x.mp4') }, [authDir]).ok, false);
    assert.equal(sec.validateRenderMp4Request({ inputs: [validClip], outputPath: outMp4, width: 10 }, [authDir]).ok, false);
    assert.equal(sec.validateRenderMp4Request({ inputs: [validClip], outputPath: outMp4, crf: 99 }, [authDir]).ok, false);
    const validPlan = sec.validateRenderMp4Request({ inputs: [validClip], outputPath: outMp4, width: 640, height: 360, fps: 24, crf: 22 }, [authDir]);
    assert.equal(validPlan.ok, true);
    assert.ok(validPlan.ffmpegArgs.includes('libx264'));
    assert.ok(validPlan.ffmpegArgs.includes('aac'));

    // 4. resolveSafeMediaPath hardening
    const validMedia = path.join(authDir, 'ok.png');
    fs.writeFileSync(validMedia, TINY_PNG);
    const outsideMedia = path.join(outsideDir, 'secret.png');
    fs.writeFileSync(outsideMedia, TINY_PNG);
    fs.symlinkSync(outsideMedia, path.join(authDir, 'sym.png'));

    assert.ok(sec.resolveSafeMediaPath(authDir, 'ok.png'));
    assert.equal(sec.resolveSafeMediaPath(authDir, 'sym.png'), null);
    assert.equal(sec.resolveSafeMediaPath(authDir, '%252e%252e/outside/secret.png'), null);
    assert.equal(sec.resolveSafeMediaPath(authDir, '%ZZinvalid'), null);
    assert.equal(sec.resolveSafeMediaPath(authDir, 'sub\\ok.png'), null);
    assert.equal(sec.resolveSafeMediaPath(authDir, 'C:/Windows/win.ini'), null);
    assert.equal(sec.resolveSafeMediaPath(authDir, '//server/share/a.png'), null);
    assert.equal(sec.resolveSafeMediaPath(authDir, 'ok.png\0.jpg'), null);

    // 5. parseByteRange
    assert.deepEqual(sec.parseByteRange('bytes=-5', 16), { ok: true, start: 11, end: 15 });
    assert.equal(sec.parseByteRange('bytes=0-1,3-4', 16).ok, false);
    assert.equal(sec.parseByteRange('bytes=99-', 16).status, 416);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('R100B productionGuards: absolute symlink escape blocked and corrupt production.json backed up', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r100b-prod-'));
  try {
    const projectId = 'p_sym';
    const mediaDir = path.join(tmpDir, 'projects', projectId, 'media');
    fs.mkdirSync(mediaDir, { recursive: true });
    const outsideFile = path.join(tmpDir, 'outside.png');
    fs.writeFileSync(outsideFile, TINY_PNG);
    const symPath = path.join(mediaDir, 'escape.png');
    fs.symlinkSync(outsideFile, symPath);

    const res = recordShotDraft(tmpDir, projectId, {
      shotId: 'shot_1',
      mediaPath: symPath, // absolute path pointing to symlink escaping media root
      expectedKind: 'image',
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, 403);
    assert.equal(res.error, 'PATH_TRAVERSAL_BLOCKED');

    // Corrupt production.json does not return silent empty state
    const prodFile = path.join(tmpDir, 'projects', projectId, 'production.json');
    fs.writeFileSync(prodFile, '{not valid json', 'utf-8');
    const loaded = loadProductionState(tmpDir, projectId);
    assert.equal(loaded.ok, false);
    assert.equal(loaded.code, 'CORRUPT_JSON');
    assert.equal(fs.readFileSync(prodFile, 'utf-8'), '{not valid json');
    const backups = fs.readdirSync(path.dirname(prodFile)).filter((f) => f.includes('.corrupt.'));
    assert.ok(backups.length >= 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('R100B smartRoughCutService: synthesizeBgmPresetWav rejects untrusted ffmpegBin without executing it', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r100b-bgm-'));
  try {
    const marker = path.join(tmpDir, 'pwned');
    const evilBin = path.join(tmpDir, 'evil-ffmpeg.sh');
    fs.writeFileSync(evilBin, `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 });
    const res = await synthesizeBgmPresetWav({
      presetId: 'light_suspense',
      durationSec: 1,
      outputPath: path.join(tmpDir, 'bgm.wav'),
      ffmpegBin: evilBin,
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, 400);
    assert.equal(res.error, 'UNTRUSTED_FFMPEG_BINARY');
    assert.equal(fs.existsSync(marker), false, 'Untrusted binary must never execute');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('R100B concurrency: expired lock with live PID is not stolen; dead PID is reclaimed', async () => {
  const lockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r100b-lock-'));
  try {
    // 1. Live PID expired lock must NOT be stolen
    const liveLockPath = path.join(lockDir, 'live_proj.lock');
    fs.writeFileSync(liveLockPath, JSON.stringify({ pid: process.pid, token: 'holder-live', ts: Date.now() - 60000 }));
    await assert.rejects(
      () => withProjectLock(lockDir, 'live_proj', async () => 'stolen', 10, { maxWaitMs: 120 }),
      /项目锁获取超时/,
    );
    assert.equal(JSON.parse(fs.readFileSync(liveLockPath, 'utf-8')).token, 'holder-live');

    // 2. Dead PID expired lock IS reclaimed
    const child = spawn(process.execPath, ['-e', 'process.exit(0)']);
    await new Promise((r) => child.on('exit', r));
    const deadLockPath = path.join(lockDir, 'dead_proj.lock');
    fs.writeFileSync(deadLockPath, JSON.stringify({ pid: child.pid, token: 'holder-dead', ts: Date.now() - 60000 }));
    const ran = await withProjectLock(lockDir, 'dead_proj', async () => 'reclaimed', 10, { maxWaitMs: 500 });
    assert.equal(ran, 'reclaimed');
    assert.equal(fs.existsSync(deadLockPath), false);
  } finally {
    fs.rmSync(lockDir, { recursive: true, force: true });
  }
});

test('R100B securityR2: fetchPinnedSafeUrl blocks private/DNS-rebound IPs and readStreamWithLimit caps streaming body', async () => {
  const directBlock = await assertSafeOutboundUrlWithDns('http://127.0.0.1:8080/x');
  assert.equal(directBlock.ok, false);

  await assert.rejects(
    () => fetchPinnedSafeUrl('https://rebind.example/test', {
      lookupFn: async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '169.254.169.254', family: 4 },
      ],
    }),
    (err) => err.statusCode === 403 && err.code === 'SSRF_BLOCKED',
  );

  // Real streaming limit enforcement
  const bigStream = Readable.from([Buffer.alloc(600, 'a'), Buffer.alloc(600, 'b')]);
  await assert.rejects(
    () => readStreamWithLimit(bigStream, 1000),
    (err) => err.code === 'RESPONSE_TOO_LARGE' && err.statusCode === 502,
  );
  assert.equal(bigStream.destroyed, true);
});

test('R100B episodeRenderer: cancellable spawn kills active FFmpeg via AbortSignal and emits progress', async (t) => {
  const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
  if (!hasFfmpeg) {
    t.skip('ffmpeg not available in environment');
    return;
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r100b-render-'));
  try {
    const projectId = 'p_cancel';
    const mediaDir = path.join(tmpDir, 'projects', projectId, 'media');
    fs.mkdirSync(mediaDir, { recursive: true });
    const clipPath = path.join(mediaDir, 'long.mp4');
    // Generate a tiny 6-second clip
    execFileSync('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=24:duration=6',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      clipPath,
    ], { stdio: 'ignore' });

    const ac = new AbortController();
    const progressEvents = [];
    const timer = setTimeout(() => ac.abort(), 120);
    const cancelledRes = await renderEpisodeMp4(tmpDir, projectId, {
      clips: ['media/long.mp4'],
      outputName: 'cancelled_out',
      width: 640,
      height: 480,
      fps: 24,
      signal: ac.signal,
      onProgress: (ev) => progressEvents.push(ev),
      runQc: false,
    });
    clearTimeout(timer);
    assert.equal(cancelledRes.ok, false);
    assert.equal(cancelledRes.cancelled, true);
    assert.equal(cancelledRes.error, 'FFMPEG_RENDER_CANCELLED');
    assert.equal(cancelledRes.ffmpegArgs.includes('-progress'), false, 'plan.args must not be mutated with -progress');

    // Quick successful render emits progress callback
    const okEvents = [];
    const okRes = await renderEpisodeMp4(tmpDir, projectId, {
      clips: [{ filePath: 'media/long.mp4', durationSec: 1.5 }],
      outputName: 'ok_out',
      width: 320,
      height: 240,
      fps: 24,
      onProgress: (ev) => okEvents.push(ev),
      runQc: false,
    });
    assert.equal(okRes.ok, true);
    assert.ok(okEvents.length >= 1, 'Expected at least one FFmpeg progress event');
    assert.equal(okEvents[okEvents.length - 1].done, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
