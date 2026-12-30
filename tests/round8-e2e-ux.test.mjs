import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { MCP_TOOL_SCHEMAS } from '../server/mcp.mjs';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

const LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.');
const LOOPBACK_URL_RE = new RegExp(`http://${LOOPBACK_IPV4.replace(/\./g, '\\.')}:(\\d+)`);

async function startServer(dataDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['server/index.mjs'], {
      env: {
        ...process.env,
        PORT: '0',
        HOST: LOOPBACK_IPV4,
        DATA_DIR: dataDir,
        REELNODE_ACCESS_TOKEN: 'test-token-r8',
        REELNODE_HUMAN_REVIEW_TOKEN: 'human-token-r8',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Server failed to start. stdout=${out} stderr=${err}`));
    }, 8000);
    child.stdout.on('data', (chunk) => {
      out += chunk.toString();
      const m = LOOPBACK_URL_RE.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve({ child, baseUrl: `http://${LOOPBACK_IPV4}:${m[1]}` });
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

async function api(baseUrl, method, urlPath, body, extraHeaders = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      Authorization: 'Bearer test-token-r8',
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  return { status: res.status, json };
}

test('Round 8 E2E: story import -> enqueue -> Muse lifecycle -> reject/rework -> approve + lease & 409 guards', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r8-'));
  const { child, baseUrl } = await startServer(tmpDir);
  t.after(() => {
    child.kill();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // 1. Verify all 12 MCP tool schemas are non-empty
  const toolNames = Object.keys(MCP_TOOL_SCHEMAS);
  assert.equal(toolNames.length, 39);
  for (const name of toolNames) {
    assert.equal(MCP_TOOL_SCHEMAS[name].type, 'object');
    assert.ok(MCP_TOOL_SCHEMAS[name].properties, `Missing properties on ${name}`);
  }

  // 2. Import 3-shot Chinese 3:4 comic script with enqueueTasks: true
  const projectId = 'comic_r8';
  const storyText = [
    '镜1：雨夜便利店门口，少女撑透明伞回头，霓虹反光洒在湿润地面。',
    '镜2：特写她手中的热可可纸杯，白雾上升，背景虚化车流。',
    '镜3：街角猫跳上暖气管，抖落水珠，镜头缓缓拉远定格。',
  ].join('\n');
  const imp = await api(baseUrl, 'POST', '/api/projects/import-story', {
    projectId,
    title: '雨夜便利店',
    ratio: '3:4',
    text: storyText,
    enqueueTasks: true,
    requireReviewDefault: true,
  });
  assert.equal(imp.status, 200);
  assert.equal(imp.json.persisted, true);
  assert.ok(imp.json.taskCount >= 1, 'Expected at least 1 seeded task');

  // 3. Seed idempotency: second call skips active tasks
  const seedAgain = await api(baseUrl, 'POST', '/api/agent/tasks/seed', { projectId });
  assert.equal(seedAgain.status, 200);
  assert.equal(seedAgain.json.createdCount, 0);
  assert.ok(seedAgain.json.skippedCount >= 1);

  // 4. Muse discovers pending tasks via HTTP /mcp
  const listed = await api(baseUrl, 'POST', '/mcp', {
    tool: 'list_pending_tasks',
    params: { projectId },
  });
  assert.equal(listed.status, 200);
  assert.equal(listed.json.ok, true);
  assert.ok(listed.json.result.tasks.length >= 1);
  const task = listed.json.result.tasks[0];

  // 5. Muse claims task (leaseSec: 60)
  const claimed = await api(baseUrl, 'POST', `/api/agent/tasks/${task.taskId}/claim`, {
    agentId: 'muse',
    leaseSec: 60,
  });
  assert.equal(claimed.status, 200);
  assert.equal(claimed.json.task.claimedBy, 'muse');

  // 6. Missing / wrong agentId progress returns 409
  const wrongAgentProg = await api(baseUrl, 'POST', `/api/agent/tasks/${task.taskId}/progress`, {
    percent: 25,
    stage: 'generating',
  });
  assert.equal(wrongAgentProg.status, 409);
  assert.match(wrongAgentProg.json.error, /CLAIMED_BY_OTHER_AGENT/);

  // 7. Muse reports progress 0 -> 40 -> 80 -> 100
  for (const pct of [0, 40, 80, 100]) {
    const p = await api(baseUrl, 'POST', `/api/agent/tasks/${task.taskId}/progress`, {
      agentId: 'muse',
      percent: pct,
      stage: pct === 100 ? 'finalizing' : 'generating',
      message: `step ${pct}%`,
    });
    assert.equal(p.status, 200);
    assert.equal(p.json.task.percent, pct);
  }

  // 8. Muse writes real tiny PNG and submits -> lands in awaiting_review
  const inboxDir = path.join(tmpDir, 'projects', projectId, 'bridge', 'inbox');
  fs.mkdirSync(inboxDir, { recursive: true });
  fs.writeFileSync(path.join(inboxDir, 'shot1_v1.png'), TINY_PNG);

  const sub1 = await api(baseUrl, 'POST', `/api/agent/tasks/${task.taskId}/submit`, {
    agentId: 'muse',
    filePath: 'bridge/inbox/shot1_v1.png',
    mediaType: 'image',
  });
  assert.equal(sub1.status, 200);
  assert.equal(sub1.json.task.status, 'awaiting_review');

  // 9. Late progress after awaiting_review returns 409
  const lateProg = await api(baseUrl, 'POST', `/api/agent/tasks/${task.taskId}/progress`, {
    agentId: 'muse',
    percent: 50,
  });
  assert.equal(lateProg.status, 409);
  assert.match(lateProg.json.error, /TASK_ALREADY_FINALIZED:awaiting_review/);

  // 10. Human rejects with feedback -> re-queued to pending with lastFeedback
  const rej = await api(baseUrl, 'POST', `/api/agent/reviews/${encodeURIComponent(task.nodeId)}/decision`, {
    projectId,
    decision: 'reject',
    feedback: '霓虹高光再增强一点',
    reviewerType: 'human',
    reviewerId: 'director-r8',
  }, { 'x-reelnode-human-review-token': 'human-token-r8' });
  assert.equal(rej.status, 200);
  assert.equal(rej.json.task.status, 'pending');
  assert.equal(rej.json.task.lastFeedback, '霓虹高光再增强一点');

  // 11. Muse re-claims and sees reworkFeedback
  const reclaim = await api(baseUrl, 'POST', `/api/agent/tasks/${task.taskId}/claim`, {
    agentId: 'muse',
    leaseSec: 60,
  });
  assert.equal(reclaim.status, 200);
  assert.equal(reclaim.json.event.reworkFeedback, '霓虹高光再增强一点');

  // 12. Re-submit v2 & human approve -> done
  fs.writeFileSync(path.join(inboxDir, 'shot1_v2.png'), TINY_PNG);
  const sub2 = await api(baseUrl, 'POST', `/api/agent/tasks/${task.taskId}/submit`, {
    agentId: 'muse',
    filePath: 'bridge/inbox/shot1_v2.png',
    mediaType: 'image',
  });
  assert.equal(sub2.status, 200);
  assert.equal(sub2.json.task.status, 'awaiting_review');

  const app = await api(baseUrl, 'POST', `/api/agent/reviews/${encodeURIComponent(task.nodeId)}/decision`, {
    projectId,
    decision: 'approve',
    feedback: '通过，可以入轨',
    reviewerType: 'human',
    reviewerId: 'director-r8',
  }, { 'x-reelnode-human-review-token': 'human-token-r8' });
  assert.equal(app.status, 200);
  assert.equal(app.json.task.status, 'done');

  // 13. Double-submit after done returns 409 TASK_ALREADY_DONE
  const dblSub = await api(baseUrl, 'POST', `/api/agent/tasks/${task.taskId}/submit`, {
    agentId: 'muse',
    filePath: 'bridge/inbox/shot1_v2.png',
    mediaType: 'image',
  });
  assert.equal(dblSub.status, 409);
  assert.equal(dblSub.json.error, 'TASK_ALREADY_DONE');

  // 14. POST /mcp returns top-level ok: false when tool returns { ok: false }
  const badMcp = await api(baseUrl, 'POST', '/mcp', {
    tool: 'claim_task',
    params: { taskId: 'nonexistent_task', agentId: 'muse' },
  });
  assert.equal(badMcp.status, 200);
  assert.equal(badMcp.json.ok, false);
  assert.equal(badMcp.json.result.ok, false);

  // 15. Lease expiry recovery: agy reclaims expired muse lease
  const t2 = await api(baseUrl, 'POST', '/api/agent/tasks', {
    projectId,
    nodeId: 'lease_test_node',
    title: '租约恢复测试节点',
  });
  assert.equal(t2.status, 201);
  const c1 = await api(baseUrl, 'POST', `/api/agent/tasks/${t2.json.task.taskId}/claim`, {
    agentId: 'muse',
    leaseSec: 1,
  });
  assert.equal(c1.status, 200);
  await new Promise((r) => setTimeout(r, 1150));
  const c2 = await api(baseUrl, 'POST', `/api/agent/tasks/${t2.json.task.taskId}/claim`, {
    agentId: 'agy',
    leaseSec: 60,
  });
  assert.equal(c2.status, 200);
  assert.equal(c2.json.task.claimedBy, 'agy');
  assert.equal(c2.json.event.reclaimedFrom, 'muse');
});
