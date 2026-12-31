import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  selectNextAvailableAccount,
  upsertBridgeAccount,
  listBridgeAccounts,
  dispatchBridgeBatch,
} from '../server/webBridge.mjs';
import {
  parseStoryToShots,
  buildSrtFromShots,
  buildGraphFromStory,
} from '../server/storyImporter.mjs';

test('Round 7 selectNextAvailableAccount: least-dispatched, cooldown skip, UTC rollover & ALL_ACCOUNTS_COOLDOWN', () => {
  const today = '2026-12-21';
  const accounts = [
    { id: 'acc_0', authUserIndex: 0, status: 'ready', dispatchesToday: 5, lastDispatchDate: today },
    { id: 'acc_1', authUserIndex: 1, status: 'cooldown', dispatchesToday: 0, lastDispatchDate: today },
    { id: 'acc_2', authUserIndex: 2, status: 'ready', dispatchesToday: 2, lastDispatchDate: today },
    { id: 'acc_3', authUserIndex: 3, status: 'ready', dispatchesToday: 99, lastDispatchDate: '2026-12-01' }, // rolled over -> 0
  ];
  const picked = selectNextAvailableAccount(accounts, 'least-dispatched', today);
  assert.equal(picked.ok, true);
  assert.equal(picked.account.id, 'acc_3');
  assert.equal(picked.effectiveDispatches, 0);

  const none = selectNextAvailableAccount([
    { id: 'a', status: 'cooldown' },
    { id: 'b', status: 'cooldown' },
  ], 'least-dispatched', today);
  assert.equal(none.ok, false);
  assert.equal(none.error, 'ALL_ACCOUNTS_COOLDOWN');
});

test('Round 7 dispatchBridgeBatch: distributes jobs evenly across ready accounts', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r7-batch-'));
  try {
    const out = dispatchBridgeBatch(tmpDir, 'proj_b', [
      { nodeId: 'n1', providerId: 'nano-banana-3-web', prompt: 'shot 1' },
      { nodeId: 'n2', providerId: 'nano-banana-3-web', prompt: 'shot 2' },
      { nodeId: 'n3', providerId: 'omni-flow-web', prompt: 'shot 3' },
      { nodeId: 'n4', providerId: 'omni-flow-web', prompt: 'shot 4' },
    ]);
    assert.equal(out.ok, true);
    assert.equal(out.dispatchedCount, 4);
    const counts = listBridgeAccounts(tmpDir).accounts.map((a) => a.dispatchesToday);
    assert.deepEqual(counts, [2, 2]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Round 7 storyImporter: parses Chinese/English shots, @tags, dialogues, SRT & 3:4 Web Bridge defaults', () => {
  const raw = [
    '镜头1: @hero 在雨夜街道回头｜台词: "谁在那里？"｜4秒',
    '镜头2: @villain 从 @alley 阴影走出｜台词: "你终于来了。"｜5秒',
  ].join('\n');

  const shots = parseStoryToShots(raw);
  assert.equal(shots.length, 2);
  assert.deepEqual(shots[0].tags, ['@hero']);
  assert.equal(shots[0].dialogue, '谁在那里？');
  assert.equal(shots[0].duration, 4);
  assert.deepEqual(shots[1].tags, ['@villain', '@alley']);

  const srt = buildSrtFromShots(shots);
  assert.ok(srt.includes('00:00:00,000 --> 00:00:04,000'));
  assert.ok(srt.includes('你终于来了。'));

  const graph = buildGraphFromStory(raw, { ratio: '3:4', projectId: 'comic_ep1' });
  assert.equal(graph.ok, true);
  assert.equal(graph.defaultMode, 'WEB_BRIDGE');
  assert.equal(graph.ratio, '3:4');
  assert.equal(graph.shotCount, 2);
  const img = graph.nodes.find((n) => n.type === 'image');
  const vid = graph.nodes.find((n) => n.type === 'video');
  assert.equal(img.data.provider, 'nano-banana-3-web');
  assert.equal(img.data.ratio, '3:4');
  assert.equal(vid.data.provider, 'omni-flow-web');
});

test('Round 7 live server: POST /api/bridge/dispatch-batch (429 cooldown) & POST /api/projects/import-story', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r7-srv-'));
  const token = 'r7-test-token';
  const port = 19600 + Math.floor(Math.random() * 150);
  const serverPath = fileURLToPath(new URL('../server/index.mjs', import.meta.url));
  const child = spawn(process.execPath, [serverPath], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: tmpDir, REELNODE_ACCESS_TOKEN: token },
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

    // Import story
    const imp = await (await fetch(`${base}/api/projects/import-story`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: '镜头1: @hero 雨夜回头｜台词: "谁？"｜3秒', ratio: '3:4' }),
    })).json();
    assert.equal(imp.ok, true);
    assert.equal(imp.defaultMode, 'WEB_BRIDGE');
    assert.equal(imp.shotCount, 1);

    // Concurrent batch dispatches
    const [b1, b2] = await Promise.all([
      fetch(`${base}/api/bridge/dispatch-batch`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ projectId: 'p1', jobs: [{ nodeId: 'n1', providerId: 'nano-banana-3-web', prompt: 'a' }, { nodeId: 'n2', providerId: 'nano-banana-3-web', prompt: 'b' }] }),
      }).then((r) => r.json()),
      fetch(`${base}/api/bridge/dispatch-batch`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ projectId: 'p1', jobs: [{ nodeId: 'n3', providerId: 'omni-flow-web', prompt: 'c' }, { nodeId: 'n4', providerId: 'omni-flow-web', prompt: 'd' }] }),
      }).then((r) => r.json()),
    ]);
    assert.equal(b1.ok, true);
    assert.equal(b2.ok, true);
    const accs = await (await fetch(`${base}/api/bridge/accounts`, { headers })).json();
    assert.equal(accs.accounts.reduce((sum, a) => sum + a.dispatchesToday, 0), 4);

    // Put both accounts in cooldown -> expect 429 ALL_ACCOUNTS_COOLDOWN
    await fetch(`${base}/api/bridge/accounts`, { method: 'POST', headers, body: JSON.stringify({ id: 'acc_0', authUserIndex: 0, status: 'cooldown' }) });
    await fetch(`${base}/api/bridge/accounts`, { method: 'POST', headers, body: JSON.stringify({ id: 'acc_1', authUserIndex: 1, status: 'cooldown' }) });
    const coolRes = await fetch(`${base}/api/bridge/dispatch-batch`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ projectId: 'p1', jobs: [{ nodeId: 'n5', providerId: 'nano-banana-3-web', prompt: 'x' }] }),
    });
    assert.equal(coolRes.status, 429);
    const coolData = await coolRes.json();
    assert.equal(coolData.error, 'ALL_ACCOUNTS_COOLDOWN');
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Round 7 GitHub Actions ci-and-release.yml structural check', () => {
  const wfPath = fileURLToPath(new URL('../.github/workflows/ci-and-release.yml', import.meta.url));
  const txt = fs.readFileSync(wfPath, 'utf-8');
  for (const key of ['ubuntu-latest', 'windows-latest', 'npm ci', 'npm run typecheck', 'npm test', 'npm run build', 'docker build', 'upload-artifact', 'AppArmor']) {
    assert.ok(txt.includes(key), `Missing ${key} in ci-and-release.yml`);
  }
  // No macOS workflow (owner decision 2026-12-31): CI is ubuntu/windows/docker.
  assert.ok(!txt.includes('macos'), 'ci-and-release.yml must not reference macOS runners');
  const macWf = fileURLToPath(new URL('../.github/workflows/ci-mac.yml', import.meta.url));
  assert.ok(!fs.existsSync(macWf), 'ci-mac.yml must not exist');
});
