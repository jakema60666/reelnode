import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseScriptToEpisodeSpec } from '../server/episodeSpec.mjs';
import { recommendH3Profile } from '../server/minimaxH3Adapter.mjs';
import { reconcileInFlightTasks, saveProductionState, loadProductionState } from '../server/productionGuards.mjs';
import { renderEpisodeMp4 } from '../server/episodeRenderer.mjs';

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

async function startServer(dataDir, token) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER_ENTRY], {
      env: { ...process.env, PORT: '0', HOST: LOOPBACK_IPV4, DATA_DIR: dataDir, REELNODE_ACCESS_TOKEN: token },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error('Server timeout')); }, 8000);
    child.stdout.on('data', (chunk) => {
      out += chunk.toString();
      const m = LOOPBACK_URL_RE.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve({ child, baseUrl: `http://${LOOPBACK_IPV4}:${m[1]}` });
      }
    });
    child.stderr.on('data', () => {});
  });
}

test('parseScriptToEpisodeSpec strips Markdown fences, CRLF, and handles full-width Chinese colons without scene headings', () => {
  const messy = '```markdown\r\n\r\n林雪：你好呀！\r\n\r\n陈默：别动，后面有人。\r\n\r\n```\r\n';
  const res = parseScriptToEpisodeSpec(messy, { projectId: 'r26_messy', title: 'Rain Alley' });
  assert.equal(res.ok, true);
  assert.equal(res.spec.shots.length, 2);
  assert.equal(res.spec.characters.length, 2);
  assert.equal(res.spec.shots[0].dialogue, '你好呀！');
  assert.equal(res.spec.shots[1].dialogue, '别动，后面有人。');
  for (const shot of res.spec.shots) {
    assert.ok(!shot.visualPrompt.includes('```'), `Unexpected fence in visualPrompt: ${shot.visualPrompt}`);
  }
});

test('recommendH3Profile parses string VRAM values and nested hardware.os Apple Silicon hints', () => {
  assert.equal(recommendH3Profile({ vramGb: '8GB' }).profile.tier, '8gb');
  assert.equal(recommendH3Profile({ vramGb: '12GB' }).profile.tier, '12-16gb');
  assert.equal(recommendH3Profile({ vramGb: '24GB' }).profile.tier, '24gb');
  assert.equal(recommendH3Profile({ vramGb: '48GB' }).profile.tier, '48gb+');
  assert.equal(recommendH3Profile({ hardware: { os: 'apple silicon' } }).profile.tier, 'apple_silicon');
  assert.equal(recommendH3Profile({ os: 'Apple M4' }).profile.tier, 'apple_silicon');
});

test('asset pool optimistic locking (409), protected delete guard (409), and crash-safe recovery', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r26-conc-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const token = 'r26-test-token';
  const { child, baseUrl } = await startServer(tmpDir, token);
  t.after(() => child.kill('SIGTERM'));

  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const post = async (url, body) => {
    const r = await fetch(`${baseUrl}${url}`, { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: r.status, json: await r.json() };
  };

  const r1 = await post('/api/assets', { projectId: 'r26', asset: { id: 'a1', kind: 'image', path: 'media/a1.png' }, expectedRevision: 0 });
  const r2 = await post('/api/assets', { projectId: 'r26', asset: { id: 'a2', kind: 'image', path: 'media/a2.png' }, expectedRevision: 0 });
  assert.equal(r1.status, 201);
  assert.equal(r2.status, 409);
  assert.equal(r2.json.error, 'REVISION_CONFLICT');
  assert.equal(r2.json.currentRevision, 1);

  const used = await post('/api/assets/use', { projectId: 'r26', assetId: 'a1', usedByNodeId: 'shot_001' });
  assert.equal(used.status, 200);
  const blocked = await post('/api/assets/remove', { projectId: 'r26', assetId: 'a1' });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.json.error, 'ASSET_IN_USE');

  const loaded = loadProductionState(tmpDir, 'r26');
  loaded.state.inFlight = {
    shot_a: { shotId: 'shot_a', status: 'in_flight', upstreamTaskId: 'task_123' },
    shot_b: { shotId: 'shot_b', status: 'in_flight', upstreamTaskId: '' },
  };
  saveProductionState(tmpDir, 'r26', loaded.state);

  const rec = reconcileInFlightTasks(tmpDir, 'r26');
  assert.equal(rec.ok, true);
  assert.equal(rec.resumePoll.length, 1);
  assert.equal(rec.resumePoll[0].shotId, 'shot_a');
  assert.equal(rec.unconfirmed.length, 1);
  assert.equal(rec.unconfirmed[0].shotId, 'shot_b');
});

test('renderEpisodeMp4 stitches 3:4 mixed audio+silent clips with Chinese UTF-8 soft SRT', async (t) => {
  if (!isFfmpegAvailable()) {
    t.skip('ffmpeg not available');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r26-3x4-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const projectId = 'r26_3x4';
  const mediaDir = path.join(tmpDir, 'projects', projectId, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });

  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=navy:s=540x720:d=1.0:r=24',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.0',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-ac', '2', '-ar', '44100',
    '-shortest', '-movflags', '+faststart',
    '-y', path.join(mediaDir, 'with_audio.mp4'),
  ]);
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=teal:s=540x720:d=1.0:r=24',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    '-y', path.join(mediaDir, 'silent.mp4'),
  ]);
  fs.writeFileSync(
    path.join(mediaDir, 'zh.srt'),
    '1\n00:00:00,000 --> 00:00:01,000\n林雪：你好呀，雨停了。\n\n2\n00:00:01,000 --> 00:00:02,000\n陈默：走吧。\n',
    'utf-8'
  );

  const rendered = await renderEpisodeMp4(tmpDir, projectId, {
    outputName: 'r26_mixed_3x4',
    aspectRatio: '3:4',
    width: 720,
    height: 960,
    fps: 24,
    clips: ['media/with_audio.mp4', 'media/silent.mp4'],
    subtitlePath: 'media/zh.srt',
    subtitleMode: 'soft',
  });
  assert.equal(rendered.ok, true, JSON.stringify(rendered));
  assert.equal(rendered.hasAudio, true);

  const out = execFileSync('ffprobe', [
    '-v', 'error',
    '-show_entries', 'stream=codec_type,codec_name,width,height,channels,sample_rate',
    '-of', 'json',
    rendered.outputPath,
  ], { encoding: 'utf-8' });
  const streams = JSON.parse(out).streams || [];
  assert.ok(streams.some((s) => s.codec_type === 'video' && s.codec_name === 'h264' && s.width === 720 && s.height === 960));
  assert.ok(streams.some((s) => s.codec_type === 'audio' && s.codec_name === 'aac' && Number(s.channels) === 2));
  assert.ok(streams.some((s) => s.codec_type === 'subtitle' && s.codec_name === 'mov_text'));
});
