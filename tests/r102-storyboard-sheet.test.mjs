import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  resolveStoryboardMode,
  planStoryboardPages,
  compileStoryboardSheet,
  STORYBOARD_DISPATCH_HEADER,
} from '../src/core/storyboardSheet.js';
import { prepareBridgeDispatchPrompt, dispatchBridgeJob } from '../server/webBridge.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOOPBACK = ['127', '0', '0', '1'].join('.');

const SHOTS = [
  { scene: '宗门大殿', shotSize: '全景', subject: '张老大与众弟子', action: '张老大立于殿中发问', camera: '缓慢推近' },
  { scene: '宗门大殿', shotSize: '中景', subject: '众弟子', action: '弟子们哄笑，张老大抬手拍肩', dialogue: '就凭他？' },
  { scene: '宗门大殿', shotSize: '近景', subject: '少年', action: '少年攥紧拳头抬头' },
  { scene: '宗门大殿', shotSize: '特写', subject: '少年', action: '少年眼神坚定开口' },
];

test('storyboard mode resolution: segment wins, unknown is off', () => {
  assert.equal(resolveStoryboardMode(undefined, undefined), 'off');
  assert.equal(resolveStoryboardMode('sheet', undefined), 'sheet');
  assert.equal(resolveStoryboardMode('sheet', 'off'), 'off');
  assert.equal(resolveStoryboardMode('off', 'sheet'), 'sheet');
  assert.equal(resolveStoryboardMode('bogus', 'bogus'), 'off');
});

test('cell planning boundaries: pad under 3, split over 6, empty rejected', () => {
  assert.equal(planStoryboardPages([]).ok, false);
  const padded = planStoryboardPages(SHOTS.slice(0, 2));
  assert.equal(padded.ok, true);
  assert.equal(padded.pages.length, 1);
  assert.equal(padded.pages[0].length, 3);
  assert.equal(padded.pages[0][2].intermediate, true);
  const seven = planStoryboardPages([...SHOTS, ...SHOTS.slice(0, 3)]);
  assert.deepEqual(seven.pages.map((p) => p.length), [4, 3]);
  const thirteen = planStoryboardPages(Array.from({ length: 13 }, (_, i) => ({ action: `动作${i}` })));
  assert.deepEqual(thirteen.pages.map((p) => p.length), [5, 4, 4]);
});

test('sheet compile contract: grid_type, layout hard instruction, positions, no labels', () => {
  const out = compileStoryboardSheet({ shots: SHOTS, references: [{ name: '张老大角色卡' }, { name: '大殿场景卡' }] });
  assert.equal(out.ok, true);
  assert.equal(out.pageCount, 1);
  const page = out.pages[0];
  assert.equal(page.grid_type, '四宫格');
  assert.equal(page.cellCount, 4);
  assert.match(page.prompt, /粗白分隔线/);
  assert.match(page.prompt, /thick white gutters/);
  assert.match(page.prompt, /第1格（左上）/);
  assert.match(page.prompt, /第4格（右下）/);
  assert.match(page.prompt, /只定格一个动作瞬间/);
  assert.match(page.prompt, /不出现格号、标签、字幕/);
  assert.match(page.prompt, /@图片1\[张老大角色卡\]/);
  assert.match(page.prompt, /禁止杜撰/);
});

test('image dispatch in sheet mode compiles contract prompt', () => {
  const prepared = prepareBridgeDispatchPrompt({
    kind: 'image',
    prompt: '',
    storyboardMode: 'sheet',
    storyboardShots: SHOTS,
  }, 'nano-banana-3-web', 'png');
  assert.equal(prepared.ok, true);
  assert.match(prepared.finalPrompt, /四宫格分镜宫格图/);
  assert.equal(prepared.storyboardSheet.stage, 'sheet_image');
  assert.equal(prepared.storyboardSheet.cellCount, 4);
});

test('video dispatch gate: missing sheet, missing approval, forged approval all rejected', () => {
  const base = { kind: 'video', prompt: '少年开口说话', storyboardMode: 'sheet' };
  const missing = prepareBridgeDispatchPrompt({ ...base }, 'omni-flow-web', 'mp4');
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'STORYBOARD_SHEET_MISSING');

  const sheet = { image: { path: 'projects/p/storyboard/sheet1.png' } };
  const unapproved = prepareBridgeDispatchPrompt({ ...base, storyboardSheet: sheet }, 'omni-flow-web', 'mp4');
  assert.equal(unapproved.ok, false);
  assert.equal(unapproved.status, 403);
  assert.equal(unapproved.code, 'STORYBOARD_APPROVAL_REQUIRED');

  const forged = prepareBridgeDispatchPrompt({
    ...base,
    storyboardSheet: { ...sheet, approval: { role: 'user', approved: true } },
  }, 'omni-flow-web', 'mp4');
  assert.equal(forged.ok, false);
  assert.equal(forged.status, 403);
  assert.equal(forged.code, 'STORYBOARD_HUMAN_PROOF_REQUIRED');
});

test('approved sheet binds referenceOrder[0], header prepended, first frame empty', () => {
  const prepared = prepareBridgeDispatchPrompt({
    kind: 'video',
    prompt: '少年开口说话，弟子哄笑',
    storyboardMode: 'sheet',
    referenceOrder: [{ type: 'character', id: 'char_1', name: '少年' }],
    storyboardSheet: {
      image: { path: 'projects/p/storyboard/sheet1.png' },
      approval: { role: 'user', approved: true, approvedBy: 'human-user' },
    },
  }, 'omni-flow-web', 'mp4', { humanConfirmationVerified: true });
  assert.equal(prepared.ok, true);
  assert.equal(prepared.referenceOrder[0].type, 'storyboard');
  assert.equal(prepared.referenceOrder[0].role, 'storyboard_sheet');
  assert.equal(prepared.referenceOrder[0].path, 'projects/p/storyboard/sheet1.png');
  assert.equal(prepared.referenceOrder[1].type, 'character');
  assert.ok(prepared.finalPrompt.startsWith(STORYBOARD_DISPATCH_HEADER));
  assert.equal(prepared.storyboardSheet.firstFrame, null);
  assert.equal(prepared.storyboardSheet.approval.humanConfirmationVerified, true);
});

test('mode off is zero-impact: no gate, no header, no sheet meta', () => {
  const prepared = prepareBridgeDispatchPrompt({
    kind: 'video',
    prompt: '少年开口说话',
    storyboardMode: 'off',
  }, 'omni-flow-web', 'mp4');
  assert.equal(prepared.ok, true);
  assert.equal(prepared.storyboardMode, 'off');
  assert.equal(prepared.storyboardSheet, null);
  assert.ok(!prepared.finalPrompt.includes('按格子顺序'));
  const noMode = prepareBridgeDispatchPrompt({ kind: 'video', prompt: '少年开口' }, 'omni-flow-web', 'mp4');
  assert.equal(noMode.ok, true);
  assert.equal(noMode.storyboardSheet, null);
});

test('dispatchBridgeJob persists sheet binding in outbox job', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-storyboard-'));
  try {
    const out = dispatchBridgeJob(dataDir, 'proj1', {
      nodeId: 'seg1',
      kind: 'video',
      providerId: 'omni-flow-web',
      prompt: '少年开口说话',
      storyboardMode: 'sheet',
      storyboardSheet: {
        image: { path: 'projects/proj1/storyboard/sheet1.png' },
        approval: { role: 'user', approved: true },
      },
    }, process.env, { humanConfirmationVerified: true });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.job.storyboardSheet.stage, 'video_dispatch');
    assert.equal(out.job.firstFrame, null);
    assert.equal(out.job.referenceOrder[0].type, 'storyboard');
    const onDisk = JSON.parse(fs.readFileSync(
      path.join(dataDir, 'projects', 'proj1', 'bridge', 'outbox', `${out.job.jobId}.json`), 'utf8'));
    assert.equal(onDisk.storyboardSheet.sheet.path, 'projects/proj1/storyboard/sheet1.png');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

function startServer(dataDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(REPO_ROOT, 'server/index.mjs')], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        HOST: LOOPBACK,
        PORT: '0',
        DATA_DIR: dataDir,
        REELNODE_HUMAN_REVIEW_TOKEN: 'r102-human-token',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`start timeout: ${out}`)); }, 10000);
    child.stdout.on('data', (chunk) => {
      out += chunk.toString();
      const m = new RegExp(`http://${LOOPBACK.replace(/\./g, '\\.')}:(\\d+)`).exec(out);
      if (m) { clearTimeout(timer); resolve({ child, base: `http://${LOOPBACK}:${m[1]}` }); }
    });
    child.on('error', reject);
  });
}

test('HTTP dispatch: forged approval 403, real human token header accepted', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-storyboard-http-'));
  const { child, base } = await startServer(dataDir);
  try {
    const body = {
      projectId: 'proj1',
      nodeId: 'seg1',
      kind: 'video',
      providerId: 'omni-flow-web',
      prompt: '少年开口说话',
      storyboardMode: 'sheet',
      storyboardSheet: {
        image: { path: 'projects/proj1/storyboard/sheet1.png' },
        approval: { role: 'user', approved: true },
      },
    };
    const forged = await fetch(`${base}/api/bridge/dispatch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(forged.status, 403);
    const forgedJson = await forged.json();
    assert.equal(forgedJson.code, 'STORYBOARD_HUMAN_PROOF_REQUIRED');

    const real = await fetch(`${base}/api/bridge/dispatch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-reelnode-human-review-token': 'r102-human-token' },
      body: JSON.stringify(body),
    });
    assert.equal(real.status, 200);
    const realJson = await real.json();
    assert.equal(realJson.ok, true);
    assert.equal(realJson.job.referenceOrder[0].type, 'storyboard');
    assert.ok(realJson.finalPrompt.startsWith(STORYBOARD_DISPATCH_HEADER));
  } finally {
    child.kill('SIGKILL');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
