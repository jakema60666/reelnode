import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runDoctorChecks } from '../server/doctor.mjs';
import { renderEpisodeMp4, previewRenderPlan } from '../server/episodeRenderer.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeSyntheticMp4(outPath, durSec = 1) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const r = spawnSync('ffmpeg', [
    '-y', '-f', 'lavfi', '-i', `testsrc=duration=${durSec}:size=320x240:rate=24`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', outPath,
  ], { stdio: 'ignore' });
  assert.equal(r.status, 0, `ffmpeg synthetic clip failed for ${outPath}`);
}

test('Round 33 doctor core_imports check passes on repo root and fails when studioFeatures.js is missing', async (t) => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r33-doc-'));
  const fakeRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r33-fake-'));
  t.after(() => {
    fs.rmSync(tmpData, { recursive: true, force: true });
    fs.rmSync(fakeRepo, { recursive: true, force: true });
  });

  const okRes = await runDoctorChecks({ repoRoot: REPO_ROOT, dataDir: tmpData, port: 0 });
  assert.equal(okRes.ok, true);
  const coreOk = okRes.checks.find((c) => c.id === 'core_imports');
  assert.ok(coreOk, 'Expected core_imports check');
  assert.equal(coreOk.status, 'pass');

  fs.mkdirSync(path.join(fakeRepo, 'src', 'core'), { recursive: true });
  fs.mkdirSync(path.join(fakeRepo, 'server'), { recursive: true });
  fs.mkdirSync(path.join(fakeRepo, 'chrome-companion'), { recursive: true });
  fs.writeFileSync(path.join(fakeRepo, 'src', 'core', 'graphEngine.js'), 'export const x = 1;\n', 'utf-8');
  fs.writeFileSync(path.join(fakeRepo, 'server', 'core.mjs'), 'export const y = 1;\n', 'utf-8');
  fs.writeFileSync(
    path.join(fakeRepo, 'chrome-companion', 'manifest.json'),
    JSON.stringify({ manifest_version: 3, name: 'test', version: '1.0.0' }),
    'utf-8'
  );

  const failRes = await runDoctorChecks({ repoRoot: fakeRepo, dataDir: tmpData, port: 0 });
  assert.equal(failRes.ok, false);
  const coreFail = failRes.checks.find((c) => c.id === 'core_imports');
  assert.ok(coreFail);
  assert.equal(coreFail.status, 'fail');
  assert.match(coreFail.detail, /studioFeatures\.js/);
});

test('Round 33 renderEpisodeMp4 auto-collects approved active video takes, handles NO_CLIPS_OR_TIMELINE, and honors explicit clips override', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r33-render-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const emptyProjDir = path.join(dataDir, 'projects', 'empty1');
  fs.mkdirSync(emptyProjDir, { recursive: true });
  fs.writeFileSync(path.join(emptyProjDir, 'project.json'), JSON.stringify({ id: 'empty1', nodes: [], edges: [] }), 'utf-8');
  const emptyRes = await renderEpisodeMp4(dataDir, 'empty1', { aspectRatio: '9:16' });
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.status, 400);
  assert.equal(emptyRes.error, 'NO_CLIPS_OR_TIMELINE');

  const projDir = path.join(dataDir, 'projects', 'proj1');
  const clipA = path.join(projDir, 'bridge', 'inbox', 'shot_a.mp4');
  const clipB = path.join(projDir, 'bridge', 'inbox', 'shot_b.mp4');
  const clipRejected = path.join(projDir, 'bridge', 'inbox', 'shot_rej.mp4');
  const clipExplicit = path.join(projDir, 'bridge', 'inbox', 'explicit.mp4');
  makeSyntheticMp4(clipA, 1);
  makeSyntheticMp4(clipB, 1);
  makeSyntheticMp4(clipRejected, 1);
  makeSyntheticMp4(clipExplicit, 1);

  const projectJson = {
    id: 'proj1',
    timelineOrder: ['n_b', 'n_a'],
    nodes: [
      {
        id: 'n_a',
        type: 'video',
        data: {
          agentStatus: 'done',
          activeTakeId: 't_a1',
          takes: [{ id: 't_a1', mediaType: 'video', relPath: 'bridge/inbox/shot_a.mp4', filename: 'shot_a.mp4' }],
        },
      },
      {
        id: 'n_b',
        type: 'video',
        data: {
          lastReviewDecision: 'approve',
          activeTakeId: 't_b1',
          takes: [{ id: 't_b1', mediaType: 'video', relPath: 'bridge/inbox/shot_b.mp4', filename: 'shot_b.mp4' }],
        },
      },
      {
        id: 'n_rej',
        type: 'video',
        data: {
          agentStatus: 'done',
          lastReviewDecision: 'reject',
          activeTakeId: 't_r1',
          takes: [{ id: 't_r1', mediaType: 'video', relPath: 'bridge/inbox/shot_rej.mp4', filename: 'shot_rej.mp4' }],
        },
      },
      {
        id: 'n_img',
        type: 'image',
        data: {
          agentStatus: 'done',
          activeTakeId: 't_i1',
          takes: [{ id: 't_i1', mediaType: 'image', relPath: 'bridge/inbox/frame.png', filename: 'frame.png' }],
        },
      },
    ],
  };
  fs.writeFileSync(path.join(projDir, 'project.json'), JSON.stringify(projectJson, null, 2), 'utf-8');

  const plan = previewRenderPlan(dataDir, 'proj1', { aspectRatio: '9:16', outputName: 'auto_plan' });
  assert.equal(plan.ok, true);
  assert.equal(plan.source, 'project.json');
  assert.equal(plan.clipCount, 2);

  const rendered = await renderEpisodeMp4(dataDir, 'proj1', { aspectRatio: '9:16', outputName: 'auto_ep' });
  assert.equal(rendered.ok, true, JSON.stringify(rendered));
  assert.equal(rendered.source, 'project.json');
  assert.equal(rendered.clipCount, 2);
  assert.ok(rendered.bytes > 0);
  assert.match(rendered.sha256, /^[a-f0-9]{64}$/);

  const explicit = await renderEpisodeMp4(dataDir, 'proj1', {
    aspectRatio: '9:16',
    outputName: 'explicit_ep',
    clips: [{ filePath: 'bridge/inbox/explicit.mp4' }],
  });
  assert.equal(explicit.ok, true, JSON.stringify(explicit));
  assert.equal(explicit.source, 'clips');
  assert.equal(explicit.clipCount, 1);
});
