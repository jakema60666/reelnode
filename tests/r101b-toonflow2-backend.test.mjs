import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createJsonProjectStore } from '../server/core.mjs';
import {
  createAgentTask,
  claimAgentTask,
  submitAgentAsset,
  listAgentTasks,
} from '../server/agentRuntime.mjs';
import { checkH3EndpointHealth } from '../server/minimaxH3Adapter.mjs';
import { saveEpisodeSpec } from '../server/episodeSpec.mjs';
import { loadAssetsState } from '../server/assetPool.mjs';
import { loadConsistencyState } from '../server/consistencyEngine.mjs';
import { loadOrchestratorState } from '../server/directorOrchestrator.mjs';
import { loadTailFrameRelays } from '../server/mediaFrames.mjs';
import { loadTimelineState } from '../server/timelinePlanner.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_PATH = path.join(REPO_ROOT, 'server/index.mjs');
const LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.');
const LOOPBACK_URL_RE = new RegExp(`http://${LOOPBACK_IPV4.replace(/\./g, '\\.')}:(\\d+)`);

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
        resolve({
          child,
          baseUrl: `http://${LOOPBACK_IPV4}:${m[1]}`,
          port: Number(m[1]),
          stdout: () => out,
          stderr: () => err,
        });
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

function stopServerAndClean(srv, dataDir) {
  try { srv.child.kill('SIGTERM'); } catch { /* ignore */ }
  fs.rmSync(dataDir, { recursive: true, force: true });
}

function seedAwaitingReviewTask(dataDir, projectId, nodeId, taskId) {
  const store = createJsonProjectStore(dataDir);
  store.save(projectId, {
    id: projectId,
    revision: 0,
    nodes: [{ id: nodeId, type: 'video', data: { takes: [], requireReview: true } }],
    edges: [],
  });
  const inboxDir = path.join(dataDir, 'projects', projectId, 'bridge', 'inbox');
  fs.mkdirSync(inboxDir, { recursive: true });
  fs.writeFileSync(path.join(inboxDir, 'shot.mp4'), Buffer.from('0123456789ABCDEF'));

  assert.equal(createAgentTask(dataDir, { taskId, projectId, nodeId, requireReview: true }).ok, true);
  assert.equal(claimAgentTask(dataDir, taskId, { agentId: 'worker-bot' }).ok, true);
  assert.equal(submitAgentAsset(dataDir, store, taskId, { agentId: 'worker-bot', filePath: 'bridge/inbox/shot.mp4' }).ok, true);
  return store;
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

test('R101B P0-1: spoofed Origin + X-ReelNode-Review-Intent rejected; only independent human token/code passes', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r101b-p01-'));
  const accessToken = 'agent-tok-r101b';
  const humanToken = 'human-tok-r101b';
  const srv = await startServer(dataDir, {
    REELNODE_ACCESS_TOKEN: accessToken,
    REELNODE_HUMAN_REVIEW_TOKEN: humanToken,
  });
  try {
    seedAwaitingReviewTask(dataDir, 'p_p01', 'n_p01', 't_p01');
    const body = JSON.stringify({
      decision: 'approve',
      feedback: 'spoofed approval',
      projectId: 'p_p01',
      reviewerId: 'human-user',
      reviewerType: 'human',
      humanProof: true,
    });

    // 1. Spoofed Origin + intent without Bearer -> 401
    const r1 = await fetch(`${srv.baseUrl}/api/agent/reviews/n_p01/decision`, {
      method: 'POST',
      headers: {
        Origin: srv.baseUrl,
        'Content-Type': 'application/json',
        'X-ReelNode-Review-Intent': 'human-decision',
      },
      body,
    });
    assert.equal(r1.status, 401);
    assert.equal(listAgentTasks(dataDir, { projectId: 'p_p01' }).tasks[0].status, 'awaiting_review');

    // 2. Spoofed Origin + intent WITH Bearer (no human token) -> 403 HUMAN_PROOF_REQUIRED
    const r2 = await fetch(`${srv.baseUrl}/api/agent/reviews/n_p01/decision`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Origin: srv.baseUrl,
        'Content-Type': 'application/json',
        'X-ReelNode-Review-Intent': 'human-decision',
      },
      body,
    });
    assert.equal(r2.status, 403);
    assert.equal((await r2.json()).error, 'HUMAN_PROOF_REQUIRED');
    assert.equal(listAgentTasks(dataDir, { projectId: 'p_p01' }).tasks[0].status, 'awaiting_review');

    // 3. Valid REELNODE_HUMAN_REVIEW_TOKEN -> 200 approved
    const r3 = await fetch(`${srv.baseUrl}/api/agent/reviews/n_p01/decision`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Origin: srv.baseUrl,
        'Content-Type': 'application/json',
        'X-ReelNode-Human-Review-Token': humanToken,
      },
      body,
    });
    assert.equal(r3.status, 200);
    const j3 = await r3.json();
    assert.equal(j3.ok, true);
    assert.equal(j3.task.status, 'done');
  } finally {
    stopServerAndClean(srv, dataDir);
  }
});

test('R101B P0-1 loopback mode: REELNODE_HUMAN_REVIEW_TOKEN still blocks spoofed intent header', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r101b-p01-lb-'));
  const humanToken = 'human-lb-tok-r101b';
  const srv = await startServer(dataDir, {
    REELNODE_HUMAN_REVIEW_TOKEN: humanToken,
  });
  try {
    seedAwaitingReviewTask(dataDir, 'p_lb', 'n_lb', 't_lb');
    const body = JSON.stringify({
      decision: 'approve',
      feedback: 'spoofed loopback',
      projectId: 'p_lb',
      reviewerId: 'human-user',
      reviewerType: 'human',
    });

    const rBlocked = await fetch(`${srv.baseUrl}/api/agent/reviews/n_lb/decision`, {
      method: 'POST',
      headers: {
        Origin: srv.baseUrl,
        'Content-Type': 'application/json',
        'X-ReelNode-Review-Intent': 'human-decision',
      },
      body,
    });
    assert.equal(rBlocked.status, 403);
    assert.equal((await rBlocked.json()).error, 'HUMAN_PROOF_REQUIRED');
    assert.equal(listAgentTasks(dataDir, { projectId: 'p_lb' }).tasks[0].status, 'awaiting_review');

    const rOk = await fetch(`${srv.baseUrl}/api/agent/reviews/n_lb/decision`, {
      method: 'POST',
      headers: {
        Origin: srv.baseUrl,
        'Content-Type': 'application/json',
        'X-ReelNode-Human-Review-Token': humanToken,
      },
      body,
    });
    assert.equal(rOk.status, 200);
    assert.equal((await rOk.json()).task.status, 'done');
  } finally {
    stopServerAndClean(srv, dataDir);
  }
});

test('R101B P1-2 & P1-7: malformed %ZZ URLs return 400 without crashing server; render cancel endpoint works', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r101b-uri-'));
  const srv = await startServer(dataDir);
  try {
    const cases = [
      { method: 'POST', path: '/api/queue/%ZZ/heartbeat', body: '{}' },
      { method: 'POST', path: '/api/queue/%ZZ/complete', body: '{}' },
      { method: 'POST', path: '/api/queue/%ZZ/fail', body: '{}' },
      { method: 'GET', path: '/api/timeline/export/%ZZ' },
      { method: 'GET', path: '/api/bridge/jobs/%ZZ' },
      { method: 'POST', path: '/api/exports/render-mp4/%ZZ/cancel', body: '{}' },
    ];
    for (const c of cases) {
      const res = await fetch(`${srv.baseUrl}${c.path}`, {
        method: c.method,
        headers: c.body ? { 'Content-Type': 'application/json' } : undefined,
        body: c.body,
      });
      assert.equal(res.status, 400, `${c.method} ${c.path} expected 400, got ${res.status}`);
      const json = await res.json();
      assert.equal(json.ok, false);
    }

    const notFoundCancel = await fetch(`${srv.baseUrl}/api/exports/render-mp4/nonexistent-job/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(notFoundCancel.status, 404);
    assert.equal((await notFoundCancel.json()).error, 'RENDER_JOB_NOT_FOUND');

    // Server must still be healthy after all malformed requests
    const health = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);
  } finally {
    stopServerAndClean(srv, dataDir);
  }
});

test('R101B P1-1: POST /api/h3/health blocks SSRF targets, redirects, and oversized bodies', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r101b-h3-'));
  const srv = await startServer(dataDir);

  // Real local HTTP server to test redirect rejection & byte limit with allowLocalEndpoint=true
  const localUpstream = http.createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: 'http://127.0.0.1:9/secret' });
      res.end();
      return;
    }
    if (req.url === '/huge') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ pad: 'x'.repeat(1200 * 1024) }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, progress: 0.5 }));
  });
  await new Promise((resolve) => localUpstream.listen(0, LOOPBACK_IPV4, resolve));
  const upPort = localUpstream.address().port;

  try {
    for (const badUrl of [
      `http://${LOOPBACK_IPV4}:${upPort}`,
      'http://169.254.169.254/latest/meta-data',
      'http://10.0.0.1:8188',
      'http://192.168.1.1:8188',
    ]) {
      const res = await fetch(`${srv.baseUrl}/api/h3/health`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpointUrl: badUrl, target: 'local_comfyui' }),
      });
      assert.equal(res.status, 403, `expected SSRF block 403 for ${badUrl}`);
      const json = await res.json();
      assert.equal(json.ok, false);
      assert.equal(json.status, 'blocked_ssrf');
    }

    // With explicit loopback opt-in, redirect and oversized responses must still be rejected
    const redir = await checkH3EndpointHealth(`http://${LOOPBACK_IPV4}:${upPort}`, {
      allowLocalEndpoint: true,
      probePath: '/redirect',
    });
    assert.equal(redir.ok, false);
    assert.equal(redir.status, 'blocked_redirect');

    const huge = await checkH3EndpointHealth(`http://${LOOPBACK_IPV4}:${upPort}`, {
      allowLocalEndpoint: true,
      probePath: '/huge',
    });
    assert.equal(huge.ok, false);
    assert.equal(huge.status, 'response_too_large');

    const ok = await checkH3EndpointHealth(`http://${LOOPBACK_IPV4}:${upPort}`, {
      allowLocalEndpoint: true,
      probePath: '/system_stats',
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.progress, 0.5);
  } finally {
    localUpstream.close();
    stopServerAndClean(srv, dataDir);
  }
});

test('R101B P1-4: corrupt JSON in adjacent modules is backed up and never silently overwritten', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r101b-corrupt-'));
  const timelineDir = path.join(dataDir, 'timeline');
  const projDir = path.join(dataDir, 'projects', 'p_corrupt');
  fs.mkdirSync(timelineDir, { recursive: true });
  fs.mkdirSync(projDir, { recursive: true });

  const corruptFiles = {
    exportJobs: path.join(timelineDir, 'export-jobs.json'),
    assetLib: path.join(dataDir, 'asset-library.json'),
    refNodes: path.join(projDir, 'reference-nodes.json'),
    epSpec: path.join(projDir, 'episode-spec.json'),
    assets: path.join(projDir, 'assets.json'),
    consistency: path.join(projDir, 'consistency.json'),
    orchestrator: path.join(projDir, 'orchestrator.json'),
    relay: path.join(projDir, 'tail-frame-relays.json'),
    timeline: path.join(projDir, 'timeline.json'),
  };
  for (const [name, f] of Object.entries(corruptFiles)) {
    fs.writeFileSync(f, `{corrupt-${name}`, 'utf-8');
  }

  const srv = await startServer(dataDir);
  try {
    // HTTP: timelineExport export-jobs.json
    const expRes = await fetch(`${srv.baseUrl}/api/timeline/export`);
    assert.equal(expRes.status, 500);
    const expJson = await expRes.json();
    assert.equal(expJson.code, 'CORRUPT_JSON');
    assert.equal(fs.readFileSync(corruptFiles.exportJobs, 'utf-8'), '{corrupt-exportJobs');
    assert.ok(fs.readdirSync(timelineDir).some((f) => f.startsWith('export-jobs.json.corrupt.')));

    // HTTP: assetLibrary asset-library.json
    const libRes = await fetch(`${srv.baseUrl}/api/asset-library`);
    assert.equal(libRes.status, 500);
    assert.equal((await libRes.json()).code, 'CORRUPT_JSON');
    assert.equal(fs.readFileSync(corruptFiles.assetLib, 'utf-8'), '{corrupt-assetLib');
    assert.ok(fs.readdirSync(dataDir).some((f) => f.startsWith('asset-library.json.corrupt.')));

    // HTTP: referenceNodes reference-nodes.json
    const refRes = await fetch(`${srv.baseUrl}/api/canvas/reference-nodes?projectId=p_corrupt`);
    assert.equal(refRes.status, 500);
    assert.equal((await refRes.json()).code, 'CORRUPT_JSON');
    assert.equal(fs.readFileSync(corruptFiles.refNodes, 'utf-8'), '{corrupt-refNodes');
    assert.ok(fs.readdirSync(projDir).some((f) => f.startsWith('reference-nodes.json.corrupt.')));

    // Direct module calls on real files: episodeSpec save MUST refuse overwrite
    const saveEp = saveEpisodeSpec(dataDir, 'p_corrupt', {
      projectId: 'p_corrupt',
      title: 'Overwrite Attempt',
      shots: [],
    });
    assert.equal(saveEp.ok, false);
    assert.equal(saveEp.code, 'CORRUPT_JSON');
    assert.equal(fs.readFileSync(corruptFiles.epSpec, 'utf-8'), '{corrupt-epSpec');
    assert.ok(fs.readdirSync(projDir).some((f) => f.startsWith('episode-spec.json.corrupt.')));

    // Remaining 5 modules return explicit ok:false + CORRUPT_JSON + backupPath
    for (const [fn, key] of [
      [loadAssetsState, 'assets'],
      [loadConsistencyState, 'consistency'],
      [loadOrchestratorState, 'orchestrator'],
      [loadTailFrameRelays, 'relay'],
      [loadTimelineState, 'timeline'],
    ]) {
      const out = fn(dataDir, 'p_corrupt');
      assert.equal(out.ok, false, `${key} should fail closed`);
      assert.equal(out.code, 'CORRUPT_JSON', `${key} should report CORRUPT_JSON`);
      assert.ok(out.backupPath && fs.existsSync(out.backupPath), `${key} should write .corrupt backup`);
      assert.equal(fs.readFileSync(corruptFiles[key], 'utf-8'), `{corrupt-${key}`);
    }
  } finally {
    stopServerAndClean(srv, dataDir);
  }
});

test('R101B P1-3: HTTP /mcp submit_asset acquires _agent_runtime then projectId lock without deadlock', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r101b-mcp-'));
  const srv = await startServer(dataDir);
  try {
    const store = createJsonProjectStore(dataDir);
    store.save('p_mcp', {
      id: 'p_mcp',
      revision: 0,
      nodes: [{ id: 'n_mcp', type: 'video', data: { takes: [], requireReview: true } }],
      edges: [],
    });
    const inboxDir = path.join(dataDir, 'projects', 'p_mcp', 'bridge', 'inbox');
    fs.mkdirSync(inboxDir, { recursive: true });
    fs.writeFileSync(path.join(inboxDir, 'clip.mp4'), Buffer.from('ABCDEF0123456789'));

    assert.equal(createAgentTask(dataDir, { taskId: 't_mcp', projectId: 'p_mcp', nodeId: 'n_mcp', requireReview: true }).ok, true);
    assert.equal(claimAgentTask(dataDir, 't_mcp', { agentId: 'mcp-bot' }).ok, true);

    const res = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tool: 'submit_asset',
        params: { taskId: 't_mcp', agentId: 'mcp-bot', filePath: 'bridge/inbox/clip.mp4' },
      }),
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.ok, true);
    assert.equal(json.result.task.status, 'awaiting_review');
    assert.equal(store.get('p_mcp').nodes[0].data.takes.length, 1);
  } finally {
    stopServerAndClean(srv, dataDir);
  }
});

test('R101B P1-5: compiled electron/security.ts navigation policy blocks prefix bypass & arbitrary file://', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r101b-elec-'));
  const compileDir = path.join(tmpDir, 'compiled');
  const appDir = path.join(tmpDir, 'app');
  const outsideDir = path.join(tmpDir, 'outside');
  fs.mkdirSync(compileDir, { recursive: true });
  fs.mkdirSync(appDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  const appHtml = path.join(appDir, 'reelnode-mvp.html');
  const outsideHtml = path.join(outsideDir, 'evil.html');
  const symHtml = path.join(appDir, 'escape.html');
  fs.writeFileSync(appHtml, '<h1>ok</h1>');
  fs.writeFileSync(outsideHtml, '<h1>evil</h1>');
  fs.symlinkSync(outsideHtml, symHtml);

  try {
    const sec = compileElectronSecurity(compileDir);
    const policy = {
      allowedOrigins: [`http://${LOOPBACK_IPV4}:8787`, 'http://localhost:5173'],
      allowedFileRoots: [appDir],
    };

    // Allowed exact origins & packaged app HTML
    assert.equal(sec.isAllowedNavigationUrl(`http://${LOOPBACK_IPV4}:8787/reelnode-mvp.html`, policy), true);
    assert.equal(sec.isAllowedNavigationUrl('http://localhost:5173/app', policy), true);
    assert.equal(sec.isAllowedNavigationUrl(pathToFileURL(appHtml).href, policy), true);

    // Blocked prefix bypass, different port, arbitrary file://, symlink escape, bad scheme
    assert.equal(sec.isAllowedNavigationUrl(`http://${LOOPBACK_IPV4}:8787.evil.example/`, policy), false);
    assert.equal(sec.isAllowedNavigationUrl(`http://${LOOPBACK_IPV4}:87870/`, policy), false);
    assert.equal(sec.isAllowedNavigationUrl('http://localhost:51730/', policy), false);
    assert.equal(sec.isAllowedNavigationUrl('http://localhost:5173.evil.com/', policy), false);
    assert.equal(sec.isAllowedNavigationUrl(pathToFileURL(outsideHtml).href, policy), false);
    assert.equal(sec.isAllowedNavigationUrl(pathToFileURL(symHtml).href, policy), false);
    assert.equal(sec.isAllowedNavigationUrl('javascript:alert(1)', policy), false);
    assert.equal(sec.isAllowedNavigationUrl('not-a-url', policy), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
