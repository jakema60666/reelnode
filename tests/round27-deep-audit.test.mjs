import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { exportSceneEditingPackage } from '../server/assetPool.mjs';
import { recordApprovedBrief } from '../server/directorOrchestrator.mjs';
import { compileThreePassPrompt } from '../server/timelinePlanner.mjs';
import { renderEpisodeMp4 } from '../server/episodeRenderer.mjs';
import { MCP_TOOL_SCHEMAS } from '../server/mcp.mjs';
import { loadProductionState, preflightShotSubmission, releaseInFlightShot } from '../server/productionGuards.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function isFfmpegAvailable() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

test('exportSceneEditingPackage disambiguates duplicate shot filenames instead of silently overwriting', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r27-dup-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const mediaDir = path.join(tmpDir, 'projects', 'p_dup', 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  const pngA = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const pngB = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  fs.writeFileSync(path.join(mediaDir, 'a.png'), pngA);
  fs.writeFileSync(path.join(mediaDir, 'b.png'), pngB);

  const res = exportSceneEditingPackage(tmpDir, 'p_dup', {
    exportName: 'ep01_dup',
    items: [
      { sceneId: 'sc1', shotId: 's1', shotOrder: 1, label: 'hero', mediaPath: 'media/a.png' },
      { sceneId: 'sc1', shotId: 's2', shotOrder: 1, label: 'hero', mediaPath: 'media/b.png' },
    ],
  });
  assert.equal(res.ok, true);
  assert.equal(res.manifest.files.length, 2);
  const rels = res.manifest.files.map((f) => f.relPath);
  assert.equal(new Set(rels).size, 2);
  assert.deepEqual(rels, ['scene-01/shot-001_hero.png', 'scene-01/shot-001_hero_2.png']);
  const diskFiles = fs.readdirSync(path.join(res.exportDir, 'scene-01')).sort();
  assert.deepEqual(diskFiles, ['shot-001_hero.png', 'shot-001_hero_2.png']);
});

test('recordApprovedBrief clamps negative and NaN maxImages/maxVideos to 0', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r27-brief-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const res = recordApprovedBrief(tmpDir, 'p_brief', {
    maxImages: -5,
    maxVideos: Number.NaN,
    allowedModels: [],
  });
  assert.equal(res.ok, true);
  assert.equal(res.brief.maxImages, 0);
  assert.equal(res.brief.maxVideos, 0);
  assert.equal(Number.isFinite(res.brief.maxImages), true);
  assert.equal(Number.isFinite(res.brief.maxVideos), true);
});

test('compileThreePassPrompt does not duplicate (no subtitles) when already present', () => {
  const res = compileThreePassPrompt({
    sceneAnchor: 'rainy alley (no subtitles)',
    actions: ['walks in (no subtitles)'],
    includeNoSubtitles: true,
  });
  assert.equal(res.ok, true);
  const matches = res.pass3_modelPolish.match(/\(\s*no\s+subtitles\s*\)/gi) || [];
  assert.equal(matches.length, 2, `Should not append a third tag: ${res.pass3_modelPolish}`);

  const clean = compileThreePassPrompt({
    sceneAnchor: 'rainy alley',
    actions: ['walks in'],
    includeNoSubtitles: true,
  });
  assert.ok(clean.pass3_modelPolish.endsWith('(no subtitles)'));
});

test('renderEpisodeMp4 burns subtitles safely from path with spaces, colons, quotes, brackets, and CJK chars', async (t) => {
  if (!isFfmpegAvailable()) {
    t.skip('ffmpeg not available');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r27-burn-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const mediaDir = path.join(tmpDir, 'projects', 'p_burn', 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=navy:s=360x640:d=0.8:r=24',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-y', path.join(mediaDir, 'clip.mp4'),
  ]);
  const subName = "测试:sub's [1],clip.srt";
  fs.writeFileSync(
    path.join(mediaDir, subName),
    '1\n00:00:00,000 --> 00:00:00,700\nhello world\n',
    'utf-8'
  );

  const res = await renderEpisodeMp4(tmpDir, 'p_burn', {
    outputName: 'burn_special_chars',
    aspectRatio: '9:16',
    width: 360,
    height: 640,
    fps: 24,
    clips: ['media/clip.mp4'],
    subtitlePath: `media/${subName}`,
    subtitleMode: 'burn',
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.ok(res.bytes > 0);
});

test('canvas/studio-r18.js aligns /api/production/state keys and MCP exposes 39 matching schema/handler pairs', async () => {
  const studioJs = fs.readFileSync(path.join(REPO_ROOT, 'canvas/studio-r18.js'), 'utf-8');
  assert.ok(studioJs.includes('gRes.data.lockedAspectRatio'), 'canvas/studio-r18.js should read lockedAspectRatio');
  assert.ok(studioJs.includes('shot.drafts'), 'canvas/studio-r18.js should extract nested shot.drafts');
  assert.ok(studioJs.includes('s.staleReason'), 'canvas/studio-r18.js should display s.staleReason');

  const child = spawn(process.execPath, [path.join(REPO_ROOT, 'server', 'mcp.mjs')], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  child.stdout.on('data', (d) => { stdout += d.toString(); });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) + '\n');
  child.stdin.end();
  await new Promise((r) => child.on('close', r));

  const resp = JSON.parse(stdout.trim());
  const handlerNames = (resp?.result?.tools || []).map((t) => t.name).sort();
  const schemaNames = Object.keys(MCP_TOOL_SCHEMAS).sort();
  assert.equal(handlerNames.length, 39);
  assert.deepEqual(handlerNames, schemaNames);
});

test('releaseInFlightShot and POST /api/production/release unlock stuck in_flight shots and preserve history', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r28-rel-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const first = preflightShotSubmission(
    tmpDir,
    'p_rel',
    { shotId: 's_lock', aspectRatio: '9:16', upstreamTaskId: 'job-1' },
    { requireMasterAnchor: false, registerInFlight: true }
  );
  assert.equal(first.ok, true);
  assert.equal(first.registeredInFlight, true);

  const dup = preflightShotSubmission(
    tmpDir,
    'p_rel',
    { shotId: 's_lock', aspectRatio: '9:16' },
    { requireMasterAnchor: false }
  );
  assert.equal(dup.ok, false);
  assert.equal(dup.status, 409);
  assert.equal(dup.error, 'SHOT_ALREADY_IN_FLIGHT');

  const released = releaseInFlightShot(tmpDir, 'p_rel', 's_lock', {
    status: 'failed',
    reason: 'upstream_timeout',
  });
  assert.equal(released.ok, true);
  assert.equal(released.released, true);
  assert.equal(released.entry.status, 'failed');
  assert.equal(released.entry.releaseReason, 'upstream_timeout');
  assert.equal(released.shotStatus, 'failed');

  const stateAfter = loadProductionState(tmpDir, 'p_rel');
  assert.equal(stateAfter.ok, true);
  assert.equal(stateAfter.state.shots.s_lock.inFlightHistory.length, 1);
  assert.equal(stateAfter.state.shots.s_lock.inFlightHistory[0].upstreamTaskId, 'job-1');

  const retry = preflightShotSubmission(
    tmpDir,
    'p_rel',
    { shotId: 's_lock', aspectRatio: '9:16', upstreamTaskId: 'job-2' },
    { requireMasterAnchor: false, registerInFlight: true }
  );
  assert.equal(retry.ok, true);

  // Verify POST /api/production/release over HTTP
  const host = ['127', '0', '0', '1'].join('.');
  const child = spawn(process.execPath, [path.join(REPO_ROOT, 'server', 'index.mjs')], {
    env: { ...process.env, PORT: '0', DATA_DIR: tmpDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill('SIGTERM'));

  const baseUrl = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`Server start timeout: ${out}`)), 8000);
    const onData = (d) => {
      out += d.toString();
      const m = out.match(/http:\/\/[^\s]+:(\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve(`http://${host}:${m[1]}`);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
  });

  const lockRes = await fetch(`${baseUrl}/api/production/preflight`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      projectId: 'p_http',
      shotSpec: { shotId: 's_http', aspectRatio: '16:9' },
      opts: { requireMasterAnchor: false, registerInFlight: true },
    }),
  });
  assert.equal(lockRes.status, 200);

  const blockedRes = await fetch(`${baseUrl}/api/production/preflight`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      projectId: 'p_http',
      shotSpec: { shotId: 's_http', aspectRatio: '16:9' },
      opts: { requireMasterAnchor: false },
    }),
  });
  assert.equal(blockedRes.status, 409);
  const blockedBody = await blockedRes.json();
  assert.equal(blockedBody.error, 'SHOT_ALREADY_IN_FLIGHT');

  const relRes = await fetch(`${baseUrl}/api/production/release`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId: 'p_http', shotId: 's_http', status: 'released', reason: 'aborted' }),
  });
  assert.equal(relRes.status, 200);
  const relBody = await relRes.json();
  assert.equal(relBody.ok, true);
  assert.equal(relBody.released, true);
  assert.equal(relBody.entry.status, 'released');

  const retryRes = await fetch(`${baseUrl}/api/production/preflight`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      projectId: 'p_http',
      shotSpec: { shotId: 's_http', aspectRatio: '16:9' },
      opts: { requireMasterAnchor: false, registerInFlight: true },
    }),
  });
  assert.equal(retryRes.status, 200);
  const retryBody = await retryRes.json();
  assert.equal(retryBody.ok, true);
});
