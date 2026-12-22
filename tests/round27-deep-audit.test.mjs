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

test('studio-r18.js aligns /api/production/state keys and MCP exposes 38 matching schema/handler pairs', async () => {
  const studioJs = fs.readFileSync(path.join(REPO_ROOT, 'studio-r18.js'), 'utf-8');
  assert.ok(studioJs.includes('gRes.data.lockedAspectRatio'), 'studio-r18.js should read lockedAspectRatio');
  assert.ok(studioJs.includes('shot.drafts'), 'studio-r18.js should extract nested shot.drafts');
  assert.ok(studioJs.includes('s.staleReason'), 'studio-r18.js should display s.staleReason');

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
  assert.equal(handlerNames.length, 38);
  assert.deepEqual(handlerNames, schemaNames);
});
