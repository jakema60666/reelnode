import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  WEB_BRIDGE_REGISTRY,
  resolveWebBridgeProvider,
  estimateVideoAdapterCost,
} from '../server/videoRegistry.mjs';
import { createJsonProjectStore } from '../server/core.mjs';
import {
  dispatchBridgeJob,
  listBridgeJobs,
  scanBridgeInbox,
  listBridgeAccounts,
  upsertBridgeAccount,
  setActiveBridgeAccount,
  validateAccountSlot,
  buildAccountRoutedUrl,
} from '../server/webBridge.mjs';
import {
  validateCdpEndpoint,
  attemptCdpHandoff,
} from '../server/adapters/webCdpAdapter.mjs';

test('WEB_BRIDGE_REGISTRY: first-class zero-API-key presets & Omni constraints', () => {
  const ids = ['nano-banana-3-web', 'veo-web', 'omni-flow-web', 'flow-veo-web'];
  for (const id of ids) {
    const r = resolveWebBridgeProvider(id, {});
    assert.equal(r.ok, true);
    assert.equal(r.mode, 'WEB_BRIDGE');
    assert.equal(r.requiresApiKey, false);
    assert.equal(estimateVideoAdapterCost(id, 10, '1080p'), 0);
  }
  const omni = WEB_BRIDGE_REGISTRY['omni-flow-web'];
  assert.equal(omni.maxRefs, 5);
  assert.equal(omni.nativeAudioSync, true);
  assert.deepEqual(omni.durationRange, [8, 10]);

  const override = resolveWebBridgeProvider('omni-flow-web', { GOOGLE_FLOW_URL: 'https://labs.google/fx/custom-flow' });
  assert.equal(override.targetUrl, 'https://labs.google/fx/custom-flow');
});

test('webBridge: dispatch outbox, path-traversal guard, scan auto-ingest & symlink escape block', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-wb-'));
  try {
    const store = createJsonProjectStore(tmpDir);
    store.save('proj_wb', {
      id: 'proj_wb',
      revision: 0,
      nodes: [{ id: 'n_img1', type: 'image', title: '定妆图', data: { takes: [] } }],
      edges: [],
    });

    // Reject path traversal
    assert.equal(dispatchBridgeJob(tmpDir, '../escape', { nodeId: 'n_img1' }).ok, false);
    assert.equal(dispatchBridgeJob(tmpDir, 'proj_wb', { nodeId: '../bad' }).ok, false);
    assert.equal(dispatchBridgeJob(tmpDir, 'proj_wb', { nodeId: 'n_img1', expectedExt: 'exe' }).ok, false);

    // Dispatch valid Nano Banana 3 web job
    const disp = dispatchBridgeJob(tmpDir, 'proj_wb', {
      nodeId: 'n_img1',
      providerId: 'nano-banana-3-web',
      prompt: '赛博雨夜主角特写',
      entityTags: ['@char_a'],
      cameraSpecs: '50mm f/1.8',
    });
    assert.equal(disp.ok, true);
    assert.equal(disp.job.mode, 'WEB_BRIDGE');
    assert.equal(disp.job.requiresApiKey, false);
    assert.ok(disp.clipboardText.includes('Nano Banana 3'));
    assert.ok(disp.expectedFilename.startsWith('n_img1__wb_'));

    // Write matching PNG into inbox + one disallowed .exe + one symlink escape
    const inboxFile = path.join(disp.inboxDir, disp.expectedFilename);
    fs.writeFileSync(inboxFile, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    fs.writeFileSync(path.join(disp.inboxDir, 'malware.exe'), 'nope');
    const outsideFile = path.join(tmpDir, 'outside.png');
    fs.writeFileSync(outsideFile, 'secret');
    fs.symlinkSync(outsideFile, path.join(disp.inboxDir, `n_img1__wb_symlink.png`));

    const scan = scanBridgeInbox(tmpDir, store, 'proj_wb');
    assert.equal(scan.ok, true);
    assert.equal(scan.ingestedCount, 1);
    assert.equal(scan.ingested[0].filename, disp.expectedFilename);
    assert.equal(scan.revision, 1);
    assert.ok(scan.skipped.some((s) => s.reason === 'DISALLOWED_EXT'));
    assert.ok(scan.skipped.some((s) => s.reason === 'SYMLINK_ESCAPE'));

    const updated = store.get('proj_wb');
    assert.equal(updated.nodes[0].data.takes.length, 1);
    assert.equal(updated.nodes[0].data.takes[0].source, 'WEB_BRIDGE');

    const listed = listBridgeJobs(tmpDir, 'proj_wb');
    assert.equal(listed.jobs[0].status, 'ingested');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('webCdpAdapter: loopback-only SSRF guard & MANUAL_HANDOFF_REQUIRED fallback', async () => {
  assert.equal(validateCdpEndpoint('http://127.0.0.1:9222').ok, true);
  assert.equal(validateCdpEndpoint('http://localhost:9222').ok, true);
  assert.equal(validateCdpEndpoint('http://169.254.169.254:9222').ok, false);
  assert.equal(validateCdpEndpoint('http://evil.example.com:9222').ok, false);

  const denied = await attemptCdpHandoff({
    endpoint: 'http://169.254.169.254:9222',
    targetUrl: 'https://gemini.google.com/app',
    prompt: 'test',
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.error, 'CDP_LOOPBACK_ONLY');

  // Unused high loopback port -> clean MANUAL_HANDOFF_REQUIRED
  const fallback = await attemptCdpHandoff({
    endpoint: 'http://127.0.0.1:59999',
    targetUrl: 'https://gemini.google.com/app',
    prompt: 'test',
  });
  assert.equal(fallback.ok, false);
  assert.equal(fallback.error, 'MANUAL_HANDOFF_REQUIRED');
});

test('live server: WEB_BRIDGE default mode, /api/bridge/dispatch, /api/bridge/jobs, /api/bridge/scan & SSE', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-wb-srv-'));
  const token = 'wb-test-token';
  const port = 19000 + Math.floor(Math.random() * 800);
  const serverPath = fileURLToPath(new URL('../server/index.mjs', import.meta.url));
  const child = spawn(process.execPath, [serverPath], {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: tmpDir,
      REELNODE_ACCESS_TOKEN: token,
      GEMINI_API_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('server start timeout')), 5000);
      child.stdout.on('data', (chunk) => {
        if (String(chunk).includes('listening on')) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`server exited early with ${code}`));
      });
    });

    const base = `http://127.0.0.1:${port}`;
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.defaultMode, 'WEB_BRIDGE');
    assert.ok(health.webProviders.includes('nano-banana-3-web'));

    const adp = await (await fetch(`${base}/api/video/adapters`, { headers })).json();
    assert.equal(adp.defaultMode, 'WEB_BRIDGE');
    assert.equal(adp.webProviders.length, 4);
    assert.equal(adp.fallbackApiAdapters[0].tier, 'API_FALLBACK');

    const disp = await (await fetch(`${base}/api/bridge/dispatch`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ projectId: 'demo', nodeId: 'n_vid1', providerId: 'omni-flow-web', prompt: '霓虹雨夜跟拍' }),
    })).json();
    assert.equal(disp.ok, true);
    assert.equal(disp.job.targetUrl, 'https://labs.google/fx/tools/flow?authuser=0');

    // Place mock MP4 into inbox and trigger scan
    fs.writeFileSync(path.join(disp.inboxDir, disp.expectedFilename), Buffer.from('mock-mp4'));
    const scan = await (await fetch(`${base}/api/bridge/scan`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ projectId: 'demo' }),
    })).json();
    assert.equal(scan.ok, true);
    assert.equal(scan.ingestedCount, 1);

    const jobs = await (await fetch(`${base}/api/bridge/jobs?projectId=demo`, { headers })).json();
    assert.equal(jobs.jobs.length, 1);
    assert.equal(jobs.jobs[0].status, 'ingested');
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('multi-Google-account slots: reject secrets, validate authUserIndex/cdpPort, /u/N routing & dispatch count', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-acc-'));
  try {
    // Reject forbidden secret/cookie/password fields
    assert.equal(validateAccountSlot({ id: 'x', label: 'bad', authUserIndex: 0, cookie: 'SID=abc' }).ok, false);
    assert.equal(validateAccountSlot({ id: 'x', label: 'bad', authUserIndex: 0, password: '123' }).ok, false);
    assert.equal(validateAccountSlot({ id: 'x', label: 'bad', authUserIndex: 0, token: 'tok' }).ok, false);

    // Reject invalid authUserIndex and non-loopback/out-of-range cdpPort
    assert.equal(validateAccountSlot({ id: 'x', label: 'bad', authUserIndex: 12 }).ok, false);
    assert.equal(validateAccountSlot({ id: 'x', label: 'bad', authUserIndex: -1 }).ok, false);
    assert.equal(validateAccountSlot({ id: 'x', label: 'bad', authUserIndex: 0, cdpPort: 80 }).ok, false);
    assert.equal(validateAccountSlot({ id: 'x', label: 'bad', authUserIndex: 0, cdpPort: 99999 }).ok, false);

    // URL routing
    assert.equal(buildAccountRoutedUrl('https://gemini.google.com/app', 2, 'nano-banana-3-web'), 'https://gemini.google.com/u/2/app');
    assert.equal(buildAccountRoutedUrl('https://labs.google/fx/tools/flow', 1, 'omni-flow-web'), 'https://labs.google/fx/tools/flow?authuser=1');

    // Add slot, switch active, toggle cooldown & verify dispatch counter increments
    const added = upsertBridgeAccount(tmpDir, { id: 'acc_2', label: '账号 C', authUserIndex: 2, chromeProfileName: 'Profile 2', cdpPort: 9224, status: 'ready' });
    assert.equal(added.ok, true);
    const sel = setActiveBridgeAccount(tmpDir, 'acc_2');
    assert.equal(sel.ok, true);
    assert.equal(sel.activeAccountId, 'acc_2');

    const disp = dispatchBridgeJob(tmpDir, 'p1', { nodeId: 'n1', providerId: 'nano-banana-3-web', prompt: '测试多账号路由' });
    assert.equal(disp.ok, true);
    assert.equal(disp.job.targetUrl, 'https://gemini.google.com/u/2/app');
    assert.equal(disp.job.accountId, 'acc_2');
    assert.equal(disp.job.cdpEndpoint, 'http://127.0.0.1:9224');

    const after = listBridgeAccounts(tmpDir);
    const acc2 = after.accounts.find((a) => a.id === 'acc_2');
    assert.equal(acc2.dispatchesToday, 1);

    const cooled = upsertBridgeAccount(tmpDir, { ...acc2, status: 'cooldown' });
    assert.equal(cooled.ok, true);
    assert.equal(cooled.account.status, 'cooldown');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
