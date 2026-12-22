import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  buildEpisodeStitchArgs,
  hasFtypHeader,
  previewRenderPlan,
  renderEpisodeMp4,
  createEpisodeRenderMcpHandlers,
} from '../server/episodeRenderer.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_ENTRY = path.join(REPO_ROOT, 'server', 'index.mjs');
const LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.');
const LOOPBACK_URL_RE = new RegExp(`http://${LOOPBACK_IPV4.replace(/\./g, '\\.')}:(\\d+)`);

function isFfmpegAvailable() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function makeTinyMp4(outPath, color = 'blue', durationSec = 0.5, size = '160x120') {
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${size}:d=${durationSec}:r=15`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
    '-y', outPath,
  ], { stdio: 'ignore' });
}

function makeTinyWav(outPath, durationSec = 2) {
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${durationSec}`,
    '-ar', '44100', '-ac', '1',
    '-y', outPath,
  ], { stdio: 'ignore' });
}

async function startServer(dataDir, token) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER_ENTRY], {
      env: {
        ...process.env,
        PORT: '0',
        HOST: LOOPBACK_IPV4,
        DATA_DIR: dataDir,
        REELNODE_ACCESS_TOKEN: token,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Server start timeout. stdout=${out} stderr=${err}`));
    }, 8000);
    child.stdout.on('data', (chunk) => {
      out += chunk.toString();
      const m = LOOPBACK_URL_RE.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve({ child, baseUrl: `http://${LOOPBACK_IPV4}:${m[1]}` });
      }
    });
    child.stderr.on('data', (chunk) => { err += chunk.toString(); });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (!LOOPBACK_URL_RE.test(out)) {
        reject(new Error(`Server exited early (${code}): ${err}`));
      }
    });
  });
}

test('buildEpisodeStitchArgs handles 9:16, 16:9, 3:4, 1:1 presets cleanly', () => {
  const cases = [
    ['9:16', 'scale=720:1280', 'pad=720:1280'],
    ['16:9', 'scale=1280:720', 'pad=1280:720'],
    ['3:4', 'scale=960:1280', 'pad=960:1280'],
    ['1:1', 'scale=1080:1080', 'pad=1080:1080'],
  ];
  for (const [aspectRatio, scaleFrag, padFrag] of cases) {
    const res = buildEpisodeStitchArgs({
      clips: ['/tmp/a.mp4', '/tmp/b.mp4'],
      outputPath: '/tmp/out.mp4',
      aspectRatio,
      fps: 24,
    });
    assert.equal(res.ok, true);
    assert.equal(res.aspectRatio, aspectRatio);
    assert.equal(res.clipCount, 2);
    const fc = res.args[res.args.indexOf('-filter_complex') + 1];
    assert.ok(fc.includes(scaleFrag), `Expected ${scaleFrag} in ${fc}`);
    assert.ok(fc.includes(padFrag), `Expected ${padFrag} in ${fc}`);
    assert.ok(fc.includes('fps=24'));
    assert.ok(fc.includes('format=yuv420p'));
    assert.ok(fc.includes('concat=n=2:v=1:a=0[vout]'));
    assert.ok(res.args.includes('-pix_fmt'));
    assert.ok(res.args.includes('yuv420p'));
  }
});

test('buildEpisodeStitchArgs supports soft mov_text and burn subtitles plus BGM -shortest / -t', () => {
  const soft = buildEpisodeStitchArgs({
    clips: ['/tmp/a.mp4'],
    outputPath: '/tmp/out.mp4',
    subtitlePath: '/tmp/subs.srt',
    subtitleMode: 'soft',
    bgmPath: '/tmp/bgm.wav',
    bgmVolume: 0.4,
  });
  assert.equal(soft.ok, true);
  assert.equal(soft.subtitleMode, 'soft');
  assert.equal(soft.hasAudio, true);
  assert.ok(soft.args.includes('mov_text'));
  assert.ok(soft.args.includes('-shortest'));
  assert.ok(!soft.args.includes('-t'));
  const softFc = soft.args[soft.args.indexOf('-filter_complex') + 1];
  assert.ok(softFc.includes('volume=0.400'));

  const burn = buildEpisodeStitchArgs({
    clips: ['/tmp/a.mp4'],
    outputPath: '/tmp/out.mp4',
    subtitlePath: '/tmp/my:sub.srt',
    subtitleMode: 'burn',
    bgmPath: '/tmp/bgm.wav',
    durationSec: 5,
  });
  assert.equal(burn.ok, true);
  assert.equal(burn.subtitleMode, 'burn');
  assert.ok(!burn.args.includes('mov_text'));
  assert.ok(burn.args.includes('-t'));
  assert.ok(burn.args.includes('5'));
  assert.ok(!burn.args.includes('-shortest'));
  const burnFc = burn.args[burn.args.indexOf('-filter_complex') + 1];
  assert.ok(burnFc.includes('subtitles='));
  assert.ok(burnFc.includes('my\\:sub.srt'));
});

test('buildEpisodeStitchArgs rejects missing clips, outputPath, or invalid subtitleMode', () => {
  assert.equal(buildEpisodeStitchArgs({ clips: [], outputPath: '/tmp/out.mp4' }).error, 'NO_CLIPS_PROVIDED');
  assert.equal(buildEpisodeStitchArgs({ clips: ['/tmp/a.mp4'] }).error, 'MISSING_OUTPUT_PATH');
  assert.equal(buildEpisodeStitchArgs({
    clips: ['/tmp/a.mp4'],
    outputPath: '/tmp/out.mp4',
    subtitlePath: '/tmp/a.srt',
    subtitleMode: 'invalid',
  }).error, 'INVALID_SUBTITLE_MODE');
});

test('renderEpisodeMp4 rejects path traversal, escaping symlinks, 0-byte clips, and missing ffmpeg', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r19-sec-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const projectId = 'ep_sec';
  const mediaDir = path.join(tmpDir, 'projects', projectId, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });

  const outsideFile = path.join(tmpDir, 'outside.mp4');
  fs.writeFileSync(outsideFile, 'not-a-clip');
  fs.symlinkSync(outsideFile, path.join(mediaDir, 'escape.mp4'));
  fs.writeFileSync(path.join(mediaDir, 'empty.mp4'), Buffer.alloc(0));
  fs.writeFileSync(path.join(mediaDir, 'dummy.mp4'), 'placeholder-bytes');

  const trav = await renderEpisodeMp4(tmpDir, projectId, { clips: ['../../outside.mp4'] });
  assert.equal(trav.ok, false);
  assert.equal(trav.status, 403);
  assert.equal(trav.error, 'PATH_TRAVERSAL_BLOCKED');

  const sym = await renderEpisodeMp4(tmpDir, projectId, { clips: ['media/escape.mp4'] });
  assert.equal(sym.ok, false);
  assert.equal(sym.status, 403);
  assert.equal(sym.error, 'PATH_TRAVERSAL_BLOCKED');

  const badName = await renderEpisodeMp4(tmpDir, projectId, {
    clips: ['media/dummy.mp4'],
    outputName: '../evil',
  });
  assert.equal(badName.ok, false);
  assert.equal(badName.error, 'PATH_TRAVERSAL_BLOCKED');

  const empty = await renderEpisodeMp4(tmpDir, projectId, { clips: ['media/empty.mp4'] });
  assert.equal(empty.ok, false);
  assert.equal(empty.status, 400);
  assert.equal(empty.error, 'INPUT_FILE_EMPTY');

  const noFfmpeg = await renderEpisodeMp4(tmpDir, projectId, {
    clips: ['media/dummy.mp4'],
    ffmpegBin: 'nonexistent-ffmpeg-binary-reelnode',
  });
  assert.equal(noFfmpeg.ok, false);
  assert.equal(noFfmpeg.status, 503);
  assert.equal(noFfmpeg.error, 'FFMPEG_NOT_AVAILABLE');

  const plan = previewRenderPlan(tmpDir, projectId, { clips: ['media/dummy.mp4'], aspectRatio: '3:4' });
  assert.equal(plan.ok, true);
  assert.equal(plan.aspectRatio, '3:4');
  assert.ok(Array.isArray(plan.ffmpegArgs));
});

test('renderEpisodeMp4 stitches real tiny MP4 clips (with timeline.json fallback & BGM) and serves HTTP endpoints', async (t) => {
  if (!isFfmpegAvailable()) {
    t.skip('ffmpeg not available on this host');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r19-live-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const projectId = 'ep_live';
  const projDir = path.join(tmpDir, 'projects', projectId);
  const mediaDir = path.join(projDir, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });

  const clip1 = path.join(mediaDir, 'c1.mp4');
  const clip2 = path.join(mediaDir, 'c2.mp4');
  const bgm = path.join(mediaDir, 'bgm.wav');
  const srt = path.join(mediaDir, 'sub.srt');

  makeTinyMp4(clip1, 'navy', 0.4, '160x120');
  makeTinyMp4(clip2, 'teal', 0.4, '120x160');
  makeTinyWav(bgm, 2);
  fs.writeFileSync(srt, '1\n00:00:00,000 --> 00:00:00,600\nReelNode Episode Test\n', 'utf-8');

  fs.writeFileSync(path.join(projDir, 'timeline.json'), JSON.stringify({
    clips: [
      { path: 'media/c1.mp4' },
      { path: 'media/c2.mp4' },
    ],
  }, null, 2));

  // Direct render using timeline.json fallback + BGM + soft subtitles
  const rendered = await renderEpisodeMp4(tmpDir, projectId, {
    outputName: 'ep01_final',
    aspectRatio: '16:9',
    width: 320,
    height: 180,
    fps: 15,
    bgmPath: 'media/bgm.wav',
    subtitlePath: 'media/sub.srt',
    subtitleMode: 'soft',
  });
  assert.equal(rendered.ok, true, JSON.stringify(rendered));
  assert.equal(rendered.source, 'timeline.json');
  assert.equal(rendered.clipCount, 2);
  assert.equal(rendered.subtitleMode, 'soft');
  assert.equal(rendered.aspectRatio, '16:9');
  assert.equal(rendered.hasAudio, true);
  assert.ok(rendered.bytes > 0);
  assert.match(rendered.sha256, /^[0-9a-f]{64}$/);
  assert.equal(hasFtypHeader(rendered.outputPath), true);
  assert.equal(rendered.relativePath, 'exports/ep01_final.mp4');

  // MCP handler smoke test
  const mcp = createEpisodeRenderMcpHandlers(tmpDir);
  const preview = mcp.render_plan_preview({ projectId, aspectRatio: '9:16', outputName: 'preview_ep' });
  assert.equal(preview.ok, true);
  assert.equal(preview.clipCount, 2);
  assert.equal(preview.aspectRatio, '9:16');

  // HTTP E2E check
  const token = 'test-token-r19';
  const { child, baseUrl } = await startServer(tmpDir, token);
  t.after(() => child.kill('SIGTERM'));

  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };

  const planRes = await fetch(`${baseUrl}/api/exports/render-plan`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ projectId, aspectRatio: '3:4', outputName: 'http_plan' }),
  });
  assert.equal(planRes.status, 200);
  const planJson = await planRes.json();
  assert.equal(planJson.ok, true);
  assert.equal(planJson.clipCount, 2);
  assert.equal(planJson.aspectRatio, '3:4');

  const renderRes = await fetch(`${baseUrl}/api/exports/render-mp4`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      projectId,
      aspectRatio: '1:1',
      width: 180,
      height: 180,
      fps: 15,
      outputName: 'http_ep01',
    }),
  });
  assert.equal(renderRes.status, 200);
  const renderJson = await renderRes.json();
  assert.equal(renderJson.ok, true);
  assert.equal(renderJson.clipCount, 2);
  assert.ok(renderJson.bytes > 0);
  assert.match(renderJson.sha256, /^[0-9a-f]{64}$/);
  assert.equal(hasFtypHeader(renderJson.outputPath), true);
});

function makeTinyMp4WithAudio(outPath, color = 'blue', freq = 440, durationSec = 0.5, size = '160x120') {
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${size}:d=${durationSec}:r=15`,
    '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=${durationSec}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-ac', '2', '-ar', '44100',
    '-shortest', '-movflags', '+faststart',
    '-y', outPath,
  ], { stdio: 'ignore' });
}

function probeStreams(filePath) {
  const out = execFileSync('ffprobe', [
    '-v', 'error',
    '-show_entries', 'stream=codec_type,codec_name',
    '-of', 'json',
    filePath,
  ], { encoding: 'utf-8' });
  return JSON.parse(out).streams || [];
}

test('renderEpisodeMp4 preserves embedded AAC audio across all-audio, mixed-audio, and BGM-mixed clips', async (t) => {
  if (!isFfmpegAvailable()) {
    t.skip('ffmpeg not available on this host');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r19-audio-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const projectId = 'ep_audio';
  const mediaDir = path.join(tmpDir, 'projects', projectId, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });

  const a1 = path.join(mediaDir, 'a1.mp4');
  const a2 = path.join(mediaDir, 'a2.mp4');
  const silent = path.join(mediaDir, 'silent.mp4');
  const bgm = path.join(mediaDir, 'bgm.wav');

  makeTinyMp4WithAudio(a1, 'navy', 440, 0.5, '160x120');
  makeTinyMp4WithAudio(a2, 'teal', 660, 0.5, '160x120');
  makeTinyMp4(silent, 'black', 0.5, '160x120');
  makeTinyWav(bgm, 1.5);

  // Case 1: All clips have audio, no BGM
  const r1 = await renderEpisodeMp4(tmpDir, projectId, {
    clips: ['media/a1.mp4', 'media/a2.mp4'],
    outputName: 'all_audio',
    aspectRatio: '9:16',
    fps: 15,
  });
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.equal(r1.hasAudio, true);
  const s1 = probeStreams(r1.outputPath);
  assert.ok(s1.some((s) => s.codec_type === 'video' && s.codec_name === 'h264'), JSON.stringify(s1));
  assert.ok(s1.some((s) => s.codec_type === 'audio' && s.codec_name === 'aac'), JSON.stringify(s1));

  // Case 2: Mixed audio + silent clip
  const r2 = await renderEpisodeMp4(tmpDir, projectId, {
    clips: ['media/a1.mp4', 'media/silent.mp4'],
    outputName: 'mixed_audio',
    aspectRatio: '9:16',
    fps: 15,
  });
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.equal(r2.hasAudio, true);
  const s2 = probeStreams(r2.outputPath);
  assert.ok(s2.some((s) => s.codec_type === 'audio' && s.codec_name === 'aac'), JSON.stringify(s2));

  // Case 3: Audio clips + BGM mix
  const r3 = await renderEpisodeMp4(tmpDir, projectId, {
    clips: ['media/a1.mp4', 'media/a2.mp4'],
    bgmPath: 'media/bgm.wav',
    bgmVolume: 0.25,
    outputName: 'audio_plus_bgm',
    aspectRatio: '9:16',
    fps: 15,
  });
  assert.equal(r3.ok, true, JSON.stringify(r3));
  assert.equal(r3.hasAudio, true);
  const s3 = probeStreams(r3.outputPath);
  assert.ok(s3.some((s) => s.codec_type === 'audio' && s.codec_name === 'aac'), JSON.stringify(s3));
});
