import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_ENTRY = path.join(REPO_ROOT, 'server', 'index.mjs');
const MCP_ENTRY = path.join(REPO_ROOT, 'server', 'mcp.mjs');
const CLI_ENTRY = path.join(REPO_ROOT, 'bin', 'reelnode-cli.mjs');
const LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.');
const LOOPBACK_URL_RE = new RegExp(`http://${LOOPBACK_IPV4.replace(/\./g, '\\.')}:(\\d+)`);

async function startEphemeralServer(dataDir, token) {
  const proc = spawn(process.execPath, [SERVER_ENTRY], {
    env: {
      ...process.env,
      HOST: LOOPBACK_IPV4,
      PORT: '0',
      DATA_DIR: dataDir,
      REELNODE_ACCESS_TOKEN: token,
      REELNODE_MAX_BODY_BYTES: '1024',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const baseUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server start timeout')), 5000);
    proc.stdout.on('data', (chunk) => {
      const m = LOOPBACK_URL_RE.exec(String(chunk));
      if (m) {
        clearTimeout(timer);
        resolve(`http://${LOOPBACK_IPV4}:${m[1]}`);
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early with ${code}`));
    });
  });
  return { proc, baseUrl };
}

test('Live HTTP integration: health, auth 401, ?token= rejection, OPTIONS 204, 413 cap, SSRF, symlink, 409 lock, SSE push', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-int-'));
  const token = 'test-secret-token-xyz';
  const mediaDir = path.join(tmpDir, 'projects', 'p1', 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  const secretOutside = path.join(tmpDir, 'secret.txt');
  fs.writeFileSync(secretOutside, 'top-secret');
  fs.symlinkSync(secretOutside, path.join(mediaDir, 'escape.mp4'));
  fs.writeFileSync(path.join(mediaDir, 'valid.txt'), 'hello-range');

  const { proc, baseUrl } = await startEphemeralServer(tmpDir, token);
  try {
    // 1. /api/health
    const h = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
    assert.equal(h.ok, true);
    assert.ok(Array.isArray(h.videoAdapters));

    // 2. Auth 401 on missing / wrong / query-string token
    assert.equal((await fetch(`${baseUrl}/api/projects`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/projects?token=${token}`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/projects`, { headers: { Authorization: 'Bearer wrong' } })).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/projects`, { headers: { Authorization: `Bearer ${token}` } })).status, 200);

    // 3. OPTIONS preflight
    const opt = await fetch(`${baseUrl}/api/projects`, { method: 'OPTIONS' });
    assert.equal(opt.status, 204);

    // 4. 413 oversized JSON payload
    const bigRes = await fetch(`${baseUrl}/api/projects/p1`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ pad: 'x'.repeat(2500) }),
    });
    assert.equal(bigRes.status, 413);

    // 5. /api/media symlink escape, double encoding, Windows reserved name CON
    assert.equal((await fetch(`${baseUrl}/api/media/p1/escape.mp4`, { headers: { Authorization: `Bearer ${token}` } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/media/p1/%252e%252e`, { headers: { Authorization: `Bearer ${token}` } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/media/p1/CON`, { headers: { Authorization: `Bearer ${token}` } })).status, 403);
    const rng = await fetch(`${baseUrl}/api/media/p1/valid.txt`, { headers: { Authorization: `Bearer ${token}`, Range: 'bytes=0-4' } });
    assert.equal(rng.status, 206);
    assert.equal(await rng.text(), 'hello');

    // 6. SSRF blocked on /api/ai/request
    const ssrf1 = await fetch(`${baseUrl}/api/ai/request`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'http://169.254.169.254/latest/meta-data/' }),
    });
    assert.equal(ssrf1.status, 403);

    // 7. Optimistic locking 409 Conflict
    const put1 = await fetch(`${baseUrl}/api/projects/p2`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'If-Match': '"rev-0"' },
      body: JSON.stringify({ nodes: [], edges: [] }),
    });
    assert.equal(put1.status, 200);
    const putStale = await fetch(`${baseUrl}/api/projects/p2`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'If-Match': '"rev-0"' },
      body: JSON.stringify({ nodes: [], edges: [] }),
    });
    assert.equal(putStale.status, 409);

    // 8. Live SSE push triggered by POST /mcp
    const sseReceived = new Promise((resolve, reject) => {
      const req = http.get(`${baseUrl}/api/events?projectId=p2`, { headers: { Authorization: `Bearer ${token}` } }, (res) => {
        res.on('data', (chunk) => {
          const text = String(chunk);
          if (text.includes('data:')) {
            const payload = JSON.parse(text.split('data:')[1].trim());
            req.destroy();
            resolve(payload);
          }
        });
      });
      req.on('error', reject);
      setTimeout(() => { req.destroy(); reject(new Error('SSE timeout')); }, 3000);
    });
    // Give SSE stream a moment to attach
    await new Promise((r) => setTimeout(r, 80));
    await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'canvas_add_nodes', params: { projectId: 'p2', nodes: [{ id: 'n_sse', type: 'image', data: {} }] } }),
    });
    const ev = await sseReceived;
    assert.equal(ev.projectId, 'p2');
    assert.ok(ev.graphRevision >= 1);
  } finally {
    proc.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CLI run-pipeline --dry-run exits 0 with 0 paid calls', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-cli-'));
  try {
    const res = spawnSync(process.execPath, [CLI_ENTRY, 'run-pipeline', 'demo', '--dry-run', '--budget', '10'], {
      env: { ...process.env, DATA_DIR: tmpDir },
      encoding: 'utf-8',
    });
    assert.equal(res.status, 0);
    const out = JSON.parse(res.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.dryRun, true);
    assert.equal(out.paidCalls, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('stdio MCP server emits 100% pure JSON-RPC on stdout', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-stdio-'));
  try {
    const input = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    ].join('\n') + '\n';
    const res = spawnSync(process.execPath, [MCP_ENTRY], {
      env: { ...process.env, DATA_DIR: tmpDir },
      input,
      encoding: 'utf-8',
    });
    assert.equal(res.status, 0);
    const lines = res.stdout.trim().split('\n');
    assert.equal(lines.length, 2);
    const r1 = JSON.parse(lines[0]);
    const r2 = JSON.parse(lines[1]);
    assert.equal(r1.jsonrpc, '2.0');
    assert.equal(r2.result.tools.length, 34);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
