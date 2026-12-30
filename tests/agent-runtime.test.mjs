import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  createAgentTask,
  listAgentTasks,
  claimAgentTask,
  reportAgentProgress,
  submitAgentAsset,
  requestAgentReview,
  decideAgentReview,
  appendAgentEvent,
  listAgentEvents,
  MAX_AGENT_EVENTS,
} from '../server/agentRuntime.mjs';
import { createJsonProjectStore } from '../server/core.mjs';

const SERVER_PATH = fileURLToPath(new URL('../server/index.mjs', import.meta.url));
const MCP_PATH = fileURLToPath(new URL('../server/mcp.mjs', import.meta.url));

async function startServer(dataDir, token) {
  const port = 20000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dataDir, REELNODE_ACCESS_TOKEN: token },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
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
  return { child, base: `http://127.0.0.1:${port}` };
}

test('agentRuntime: progress bounds, traversal & 0-byte rejection, symlink block, and ring buffer cap', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-agent-unit-'));
  try {
    const store = createJsonProjectStore(tmpDir);
    store.save('proj_a', { id: 'proj_a', revision: 0, nodes: [{ id: 'n1', type: 'video', data: { takes: [], requireReview: true } }], edges: [] });

    const created = createAgentTask(tmpDir, { taskId: 't_1', projectId: 'proj_a', nodeId: 'n1', prompt: '生成镜头 1' });
    assert.equal(created.ok, true);

    assert.equal(claimAgentTask(tmpDir, 't_1', { agentId: 'muse-1' }).ok, true);

    // Progress bounds
    for (const bad of [-1, 101, NaN, null, '', true, 'abc']) {
      assert.equal(reportAgentProgress(tmpDir, 't_1', { agentId: 'muse-1', percent: bad, stage: 'gen' }).ok, false);
    }
    const prog = reportAgentProgress(tmpDir, 't_1', { agentId: 'muse-1', percent: 65, stage: 'rendering', message: '渲染帧' });
    assert.equal(prog.ok, true);
    assert.equal(prog.task.percent, 65);

    // Prepare inbox files (empty, valid, symlink escape)
    const inboxDir = path.join(tmpDir, 'projects', 'proj_a', 'bridge', 'inbox');
    fs.mkdirSync(inboxDir, { recursive: true });
    fs.writeFileSync(path.join(inboxDir, 'empty.mp4'), Buffer.alloc(0));
    fs.writeFileSync(path.join(inboxDir, 'clip.mp4'), Buffer.from('valid-video-bytes'));
    const secret = path.join(tmpDir, 'secret.mp4');
    fs.writeFileSync(secret, 'outside');
    fs.symlinkSync(secret, path.join(inboxDir, 'sym.mp4'));

    // Path traversal, absolute path, 0-byte, symlink
    assert.equal(submitAgentAsset(tmpDir, store, 't_1', { agentId: 'muse-1', filePath: '../../etc/passwd' }).ok, false);
    assert.equal(submitAgentAsset(tmpDir, store, 't_1', { agentId: 'muse-1', filePath: '/etc/passwd' }).ok, false);
    assert.equal(submitAgentAsset(tmpDir, store, 't_1', { agentId: 'muse-1', filePath: 'bridge/inbox/empty.mp4' }).error, 'EMPTY_FILE');
    assert.equal(submitAgentAsset(tmpDir, store, 't_1', { agentId: 'muse-1', filePath: 'bridge/inbox/sym.mp4' }).error, 'SYMLINK_ESCAPE_BLOCKED');

    // Valid submit triggers awaiting_review because node has requireReview: true
    const sub = submitAgentAsset(tmpDir, store, 't_1', { agentId: 'muse-1', filePath: 'bridge/inbox/clip.mp4' });
    assert.equal(sub.ok, true);
    assert.equal(sub.task.status, 'awaiting_review');
    assert.equal(store.get('proj_a').nodes[0].data.takes.length, 1);

    // Reject re-queues pending with feedback
    const rej = decideAgentReview(tmpDir, store, 'n1', {
      decision: 'reject',
      feedback: '光线偏暗，请补逆光',
      projectId: 'proj_a',
      reviewerType: 'human',
      reviewerId: 'director-test',
      humanProof: true,
    });
    assert.equal(rej.ok, true);
    assert.equal(rej.task.status, 'pending');
    assert.equal(rej.task.lastFeedback, '光线偏暗，请补逆光');
    assert.equal(rej.task.claimedBy, null);

    // Re-claim, request explicit review, approve -> done
    assert.equal(claimAgentTask(tmpDir, 't_1', { agentId: 'muse-2' }).ok, true);
    assert.equal(requestAgentReview(tmpDir, 't_1', { agentId: 'muse-2', summary: '已按意见提亮逆光' }).task.status, 'awaiting_review');
    const app = decideAgentReview(tmpDir, store, 'n1', {
      decision: 'approve',
      feedback: '通过',
      projectId: 'proj_a',
      reviewerType: 'human',
      reviewerId: 'director-test',
      humanProof: true,
    });
    assert.equal(app.ok, true);
    assert.equal(app.task.status, 'done');

    // Ring buffer capped at 200
    for (let i = 0; i < MAX_AGENT_EVENTS + 30; i++) {
      appendAgentEvent(tmpDir, 'agent.progress', { projectId: 'proj_a', seq: i });
    }
    const evs = listAgentEvents(tmpDir);
    assert.equal(evs.events.length, MAX_AGENT_EVENTS);
    assert.equal(evs.events[evs.events.length - 1].seq, MAX_AGENT_EVENTS + 29);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('live server: concurrent claim exclusivity (1x200 + 5x409), SSE events & MCP tools', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-agent-srv-'));
  const token = 'agent-srv-tok';
  const { child, base } = await startServer(tmpDir, token);
  try {
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

    // Create task via HTTP
    const createRes = await fetch(`${base}/api/agent/tasks`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ taskId: 't_race', projectId: 'p_live', nodeId: 'n_live', prompt: 'test race' }),
    });
    assert.equal(createRes.status, 201);

    // Subscribe to SSE
    const ssePromise = new Promise((resolve, reject) => {
      const seen = [];
      const req = http.get(`${base}/api/events?projectId=p_live`, { headers: { Authorization: `Bearer ${token}` } }, (res) => {
        res.on('data', (chunk) => {
          const text = String(chunk);
          for (const line of text.split('\n')) {
            if (line.startsWith('data:')) {
              const ev = JSON.parse(line.slice(5).trim());
              if (ev.patch?.type === 'agent.claimed') {
                seen.push(ev.patch.type);
                req.destroy();
                resolve(seen);
              }
            }
          }
        });
      });
      req.on('error', reject);
      setTimeout(() => { req.destroy(); reject(new Error('SSE timeout')); }, 3000);
    });
    await new Promise((r) => setTimeout(r, 80));

    // 6 concurrent claims -> exactly 1x200, 5x409
    const claims = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        fetch(`${base}/api/agent/tasks/t_race/claim`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ agentId: `agent_${i}` }),
        })
      )
    );
    const okCount = claims.filter((r) => r.status === 200).length;
    const conflictCount = claims.filter((r) => r.status === 409).length;
    assert.equal(okCount, 1);
    assert.equal(conflictCount, 5);

    const sseTypes = await ssePromise;
    assert.ok(sseTypes.includes('agent.claimed'));

    // Verify GET /api/agent/tasks & /api/agent/events
    const listed = await (await fetch(`${base}/api/agent/tasks?projectId=p_live`, { headers })).json();
    assert.equal(listed.tasks.length, 1);
    const evs = await (await fetch(`${base}/api/agent/events?projectId=p_live`, { headers })).json();
    assert.ok(evs.events.length >= 1);

    // Verify stdio MCP exposes the 5 new tools
    const res = spawnSync(process.execPath, [MCP_PATH], {
      env: { ...process.env, DATA_DIR: tmpDir },
      input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n',
      encoding: 'utf-8',
    });
    assert.equal(res.status, 0);
    const toolNames = JSON.parse(res.stdout.trim()).result.tools.map((t) => t.name);
    for (const expected of ['list_pending_tasks', 'claim_task', 'report_progress', 'submit_asset', 'request_review']) {
      assert.ok(toolNames.includes(expected), `Missing MCP tool: ${expected}`);
    }
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
