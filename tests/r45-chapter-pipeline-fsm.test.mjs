import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  PIPELINE_STAGES,
  getPipelineEngineBadges,
  createInitialChapterPipelineState,
  evaluateStageGuards,
  transitionChapterStage,
  blockChapterStage,
  unblockChapterStage,
  rollbackChapterStage,
  resetChapterPipeline,
  summarizeChapterPipeline,
} from '../src/core/chapterPipelineFsm.js';

import {
  getChapterPipelineStatus,
  transitionChapterPipeline,
  blockChapterPipeline,
  unblockChapterPipeline,
  rollbackChapterPipeline,
  resetChapterPipelineStore,
} from '../server/chapterPipeline.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function makeTempDir(prefix = 'reelnode-r45-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function requestJson(baseUrl, pathname, opts = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, baseUrl);
    const bodyStr = opts.body ? JSON.stringify(opts.body) : null;
    const req = http.request(
      url,
      {
        method: opts.method || 'GET',
        headers: {
          'Content-Type': 'application/json',
          ...(bodyStr ? { 'Content-Length': Buffer.byteLength(bodyStr) } : {}),
          ...(opts.headers || {}),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, json: JSON.parse(data || '{}') });
          } catch (err) {
            reject(new Error(`Invalid JSON (${res.statusCode}): ${data}`));
          }
        });
      }
    );
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

test('r45: P4 FSM defines 8 ordered stages and reuses P1 fixed Gemini/Flow engines', () => {
  assert.deepEqual(PIPELINE_STAGES, [
    'script_ready',
    'assets_ready',
    'storyboard_ready',
    'images_generated',
    'videos_generated',
    'voice_ready',
    'qc_passed',
    'exported',
  ]);
  const engines = getPipelineEngineBadges();
  assert.equal(engines.image.provider, 'gemini');
  assert.equal(engines.image.locked, true);
  assert.equal(engines.video.provider, 'flow');
  assert.equal(engines.video.locked, true);
});

test('r45: legal sequential transitions advance cleanly to exported (100%) with full audit log', () => {
  let state = createInitialChapterPipelineState('proj-seq', { actor: 'tester' });
  assert.equal(state.stage, 'script_ready');
  assert.equal(state.progressPercent, 13);

  for (let i = 1; i < PIPELINE_STAGES.length; i += 1) {
    const target = PIPELINE_STAGES[i];
    const res = transitionChapterStage(state, { to: target, actor: 'director', reason: `enter ${target}` });
    assert.equal(res.ok, true, `expected transition to ${target} to succeed`);
    state = res.state;
    assert.equal(state.stage, target);
  }

  assert.equal(state.stage, 'exported');
  assert.equal(state.status, 'completed');
  assert.equal(state.progressPercent, 100);
  assert.equal(state.auditLog.length, 8);
  assert.equal(state.snapshots.length, 8);

  const last = state.auditLog[state.auditLog.length - 1];
  assert.equal(last.from, 'qc_passed');
  assert.equal(last.to, 'exported');
  assert.equal(last.actor, 'director');
  assert.ok(last.at);
  assert.ok(last.gateSummary);
});

test('r45: illegal stage jumps are strictly rejected', () => {
  const state = createInitialChapterPipelineState('proj-jump');
  const skip = transitionChapterStage(state, { to: 'videos_generated', actor: 'tester' });
  assert.equal(skip.ok, false);
  assert.equal(skip.code, 'ILLEGAL_TRANSITION');
  assert.equal(skip.from, 'script_ready');
  assert.equal(skip.to, 'videos_generated');
});

test('r45: guard predicates block missing assets, P3 turnaround, P2 voice, blocking QC, and self-review', () => {
  const gAssets = evaluateStageGuards('storyboard_ready', { missingAssets: 2, turnaroundRejected: 1 });
  assert.equal(gAssets.ok, false);
  assert.ok(gAssets.blockers.some((b) => b.includes('缺少 2 项')));
  assert.ok(gAssets.blockers.some((b) => b.includes('四视图被驳回')));

  const gVoice = evaluateStageGuards('qc_passed', { missingVoiceShots: 3, voiceQcBlocking: 1 });
  assert.equal(gVoice.ok, false);
  assert.ok(gVoice.blockers.some((b) => b.includes('3 个有台词镜头缺配音')));
  assert.ok(gVoice.blockers.some((b) => b.includes('声音 QC 阻断项')));

  const gQc = evaluateStageGuards('exported', {
    blockingQcIssues: 1,
    author: 'alice',
    reviewer: 'alice',
  });
  assert.equal(gQc.ok, false);
  assert.ok(gQc.blockers.some((b) => b.includes('阻断级 QC')));
  assert.ok(gQc.blockers.some((b) => b.includes('防自审拦截')));

  let state = createInitialChapterPipelineState('proj-guard');
  state = transitionChapterStage(state, { to: 'assets_ready' }).state;
  const blocked = transitionChapterStage(state, {
    to: 'storyboard_ready',
    gateContext: { turnaroundPending: 1, turnaroundVerified: false },
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'GUARD_BLOCKED');
  assert.ok(blocked.blockers.length >= 1);
  assert.equal(blocked.state.stage, 'assets_ready');
  assert.equal(blocked.state.auditLog[blocked.state.auditLog.length - 1].action, 'guard_blocked');
});

test('r45: block, unblock, rollback, and reset paths maintain consistent state and snapshots', () => {
  let state = createInitialChapterPipelineState('proj-ctrl');
  const cantBack = rollbackChapterStage(state);
  assert.equal(cantBack.ok, false);
  assert.equal(cantBack.code, 'CANNOT_ROLLBACK');

  state = transitionChapterStage(state, { to: 'assets_ready' }).state;
  state = transitionChapterStage(state, { to: 'storyboard_ready' }).state;

  const blocked = blockChapterStage(state, { reason: '外部资产缺失', actor: 'qa' });
  assert.equal(blocked.ok, true);
  assert.equal(blocked.state.status, 'blocked');
  const blockedAdvance = transitionChapterStage(blocked.state, { to: 'images_generated' });
  assert.equal(blockedAdvance.ok, false);
  assert.equal(blockedAdvance.code, 'STAGE_BLOCKED');

  const unblocked = unblockChapterStage(blocked.state, { reason: '资产已补齐', actor: 'qa' });
  assert.equal(unblocked.ok, true);
  assert.equal(unblocked.state.status, 'in_progress');
  assert.deepEqual(unblocked.state.blockers, []);

  const rolled = rollbackChapterStage(unblocked.state, { actor: 'reviewer', reason: '角色比例不符' });
  assert.equal(rolled.ok, true);
  assert.equal(rolled.state.stage, 'assets_ready');
  assert.equal(rolled.state.status, 'rejected');

  const summary = summarizeChapterPipeline(rolled.state);
  assert.equal(summary.stage, 'assets_ready');
  assert.equal(summary.status, 'rejected');

  const reset = resetChapterPipeline(rolled.state, { keepHistory: true, actor: 'director' });
  assert.equal(reset.ok, true);
  assert.equal(reset.state.stage, 'script_ready');
  assert.equal(reset.state.auditLog[reset.state.auditLog.length - 1].action, 'reset');
});

test('r45: server persistence writes atomically under <dataDir>/chapter-pipeline/<projectId>.json', () => {
  const dataDir = makeTempDir('reelnode-r45-store-');
  try {
    const s0 = getChapterPipelineStatus(dataDir, 'ep-demo');
    assert.equal(s0.ok, true);
    assert.equal(s0.state.stage, 'script_ready');

    const t1 = transitionChapterPipeline(dataDir, 'ep-demo', { to: 'assets_ready', actor: 'ci' });
    assert.equal(t1.ok, true);

    const filePath = path.join(dataDir, 'chapter-pipeline', 'ep-demo.json');
    assert.ok(fs.existsSync(filePath));
    const persisted = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    assert.equal(persisted.stage, 'assets_ready');

    const b1 = blockChapterPipeline(dataDir, 'ep-demo', { reason: '临时阻断' });
    assert.equal(b1.ok, true);
    const u1 = unblockChapterPipeline(dataDir, 'ep-demo', { reason: '解除阻断' });
    assert.equal(u1.ok, true);
    const r1 = rollbackChapterPipeline(dataDir, 'ep-demo', { to: 'script_ready', reason: '回退重审' });
    assert.equal(r1.ok, true);
    const rst = resetChapterPipelineStore(dataDir, 'ep-demo', { reason: '重置' });
    assert.equal(rst.ok, true);
    assert.equal(rst.state.stage, 'script_ready');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('r45: HTTP API endpoints operate end-to-end with isolated DATA_DIR', async () => {
  const dataDir = makeTempDir('reelnode-r45-http-');
  const port = 34000 + Math.floor(Math.random() * 10000);
  const child = spawn(process.execPath, [path.join(REPO_ROOT, 'server/index.mjs')], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: dataDir,
      REELNODE_API_TOKEN: '',
    },
    stdio: 'pipe',
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    // Wait until server is ready
    let ready = false;
    for (let i = 0; i < 40; i += 1) {
      try {
        const res = await requestJson(baseUrl, '/api/chapter-pipeline/status?projectId=http-ep1');
        if (res.status === 200) {
          ready = true;
          break;
        }
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(ready, 'server failed to start for r45 HTTP test');

    const tOk = await requestJson(baseUrl, '/api/chapter-pipeline/transition', {
      method: 'POST',
      body: { projectId: 'http-ep1', to: 'assets_ready', actor: 'api-test' },
    });
    assert.equal(tOk.status, 200);
    assert.equal(tOk.json.ok, true);
    assert.equal(tOk.json.state.stage, 'assets_ready');

    const tJump = await requestJson(baseUrl, '/api/chapter-pipeline/transition', {
      method: 'POST',
      body: { projectId: 'http-ep1', to: 'exported', actor: 'api-test' },
    });
    assert.equal(tJump.status, 409);
    assert.equal(tJump.json.code, 'ILLEGAL_TRANSITION');

    const blk = await requestJson(baseUrl, '/api/chapter-pipeline/block', {
      method: 'POST',
      body: { projectId: 'http-ep1', reason: 'API 阻断测试' },
    });
    assert.equal(blk.status, 200);
    assert.equal(blk.json.state.status, 'blocked');

    const unblk = await requestJson(baseUrl, '/api/chapter-pipeline/unblock', {
      method: 'POST',
      body: { projectId: 'http-ep1', reason: 'API 解除阻断' },
    });
    assert.equal(unblk.status, 200);
    assert.equal(unblk.json.state.status, 'in_progress');

    const rb = await requestJson(baseUrl, '/api/chapter-pipeline/rollback', {
      method: 'POST',
      body: { projectId: 'http-ep1', to: 'script_ready', reason: 'API 回滚测试' },
    });
    assert.equal(rb.status, 200);
    assert.equal(rb.json.state.stage, 'script_ready');

    const rst = await requestJson(baseUrl, '/api/chapter-pipeline/reset', {
      method: 'POST',
      body: { projectId: 'http-ep1', reason: 'API 重置' },
    });
    assert.equal(rst.status, 200);
    assert.equal(rst.json.state.stage, 'script_ready');
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('r45: frontend static contract exposes button, modal, CSS, JS, and offline localStorage demo', () => {
  const html = fs.readFileSync(path.join(REPO_ROOT, 'reelnode-mvp.html'), 'utf8');
  assert.ok(html.includes('id="btnChapterPipeline"'));
  assert.ok(html.includes('id="chapterPipelineModal"'));
  assert.ok(html.includes('id="chapterPipelineBody"'));
  assert.ok(html.includes('./canvas/mvp-chapter-pipeline.css'));
  assert.ok(html.includes('./canvas/mvp-chapter-pipeline.js'));

  const js = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-chapter-pipeline.js'), 'utf8');
  assert.ok(js.includes('localStorage'));
  assert.ok(js.includes('/api/chapter-pipeline/status'));
  assert.ok(js.includes('/api/chapter-pipeline/transition'));
  assert.ok(js.includes('生图: Gemini'));
  assert.ok(js.includes('视频: Flow'));
  assert.ok(js.includes('推进下一阶段'));
  assert.ok(js.includes('模拟阻断'));
  assert.ok(js.includes('打回上一阶段'));
  assert.ok(js.includes('解除阻断'));

  const css = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-chapter-pipeline.css'), 'utf8');
  assert.ok(css.includes('.cp-stepper'));
  assert.ok(css.includes('.cp-timeline'));
});
