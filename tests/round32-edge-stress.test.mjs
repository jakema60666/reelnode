import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderEpisodeMp4 } from '../server/episodeRenderer.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, 'localhost', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

async function reqJson(baseUrl, method, urlPath, body) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json() };
}

test('Round 32: doctor.mjs handles missing ffmpeg/ffprobe cleanly with actionable warning', () => {
  const tmpBin = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r32-bin-'));
  try {
    fs.symlinkSync(process.execPath, path.join(tmpBin, 'node'));
    const res = spawnSync(process.execPath, ['server/doctor.mjs'], {
      cwd: REPO_ROOT,
      env: { ...process.env, PATH: tmpBin },
      encoding: 'utf8',
    });
    assert.equal(res.status, 0);
    assert.match(res.stdout, /\[WARN\] FFmpeg & ffprobe toolchain: ffmpeg=missing, ffprobe=missing/);
    assert.match(res.stdout, /Install system ff(mpeg|probe)/i);
    assert.match(res.stdout, /MCP tool schemas \(39\)/);
  } finally {
    fs.rmSync(tmpBin, { recursive: true, force: true });
  }
});

test('Round 32: expectedRevision optimistic locks and idempotent in_flight release hold under concurrency', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r32-conc-'));
  const port = await freePort();
  const baseUrl = `http://localhost:${port}`;
  const projectId = 'r32-conc';

  const srv = spawn(process.execPath, ['server/index.mjs'], {
    cwd: REPO_ROOT,
    env: { ...process.env, DATA_DIR: tmp, PORT: String(port), HOST: 'localhost' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`${baseUrl}/api/health`);
        if (r.ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }

    const seed = await reqJson(baseUrl, 'POST', '/api/assets', {
      projectId,
      asset: { id: 'ast_seed', kind: 'image', label: 'Seed Asset', filePath: 'media/seed.png' },
    });
    assert.equal(seed.status, 201);
    const startRev = seed.json.revision;

    // 15 concurrent writes with same stale expectedRevision -> exactly 1 winner, 14 409 conflicts
    const race = await Promise.all(
      Array.from({ length: 15 }, (_, i) =>
        reqJson(baseUrl, 'POST', '/api/assets', {
          projectId,
          expectedRevision: startRev,
          asset: { id: `ast_race_${i}`, kind: 'image', label: `Race ${i}`, filePath: `media/r${i}.png` },
        })
      )
    );
    assert.equal(race.filter((r) => r.status === 201 || r.status === 200).length, 1);
    assert.equal(race.filter((r) => r.status === 409).length, 14);

    // 10 concurrent uncontested writes -> zero loss, monotonic revision
    const free = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        reqJson(baseUrl, 'POST', '/api/assets', {
          projectId,
          asset: { id: `ast_free_${i}`, kind: 'audio', label: `Free ${i}`, filePath: `audio/f${i}.wav` },
        })
      )
    );
    assert.equal(free.filter((r) => r.status === 201 || r.status === 200).length, 10);

    const list = await reqJson(baseUrl, 'GET', `/api/assets?projectId=${projectId}`);
    assert.equal(list.status, 200);
    assert.equal(list.json.revision, startRev + 11);
    assert.equal((list.json.assets || []).length, 12);

    // Concurrent preflight lock -> exactly 1 winner, 9 409 SHOT_ALREADY_IN_FLIGHT
    const shotId = 'shot_race_01';
    const pf = await Promise.all(
      Array.from({ length: 10 }, () =>
        reqJson(baseUrl, 'POST', '/api/production/preflight', {
          projectId,
          shotId,
          aspectRatio: '9:16',
          opts: { registerInFlight: true },
        })
      )
    );
    assert.equal(pf.filter((r) => r.status === 200).length, 1);
    assert.equal(pf.filter((r) => r.status === 409 && r.json.error === 'SHOT_ALREADY_IN_FLIGHT').length, 9);

    // Concurrent release -> idempotent: exactly 1 released=true, 9 already_released
    const rel = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        reqJson(baseUrl, 'POST', '/api/production/release', {
          projectId,
          shotId,
          reason: `race_${i}`,
        })
      )
    );
    assert.equal(rel.filter((r) => r.status === 200).length, 10);
    assert.equal(rel.filter((r) => r.json.released === true).length, 1);
    assert.equal(rel.filter((r) => r.json.released === false && r.json.reason === 'already_released').length, 9);

    // Re-lock succeeds cleanly after release
    const reLock = await reqJson(baseUrl, 'POST', '/api/production/preflight', {
      projectId,
      shotId,
      aspectRatio: '9:16',
      opts: { registerInFlight: true },
    });
    assert.equal(reLock.status, 200);
    assert.equal(reLock.json.ok, true);
  } finally {
    srv.kill('SIGTERM');
    await new Promise((r) => srv.once('exit', r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Round 32: 20-shot mixed-media FFmpeg stitch handles silent/mono/stereo/mixed-Hz/mixed-res + 3 stems + CJK soft SRT', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r32-20shot-'));
  const projectId = 'r32-20shot';
  const projDir = path.join(tmp, 'projects', projectId);
  fs.mkdirSync(path.join(projDir, 'media'), { recursive: true });
  fs.mkdirSync(path.join(projDir, 'audio'), { recursive: true });

  const resolutions = ['360x640', '540x960', '720x1280'];
  const colors = ['navy', 'darkgreen', 'maroon', 'purple', 'teal', 'olive', 'black', 'darkblue'];
  const audioConfigs = [
    null,
    { ar: 22050, ac: 1, freq: 330 },
    { ar: 44100, ac: 2, freq: 440 },
    { ar: 48000, ac: 1, freq: 523 },
    { ar: 48000, ac: 2, freq: 659 },
  ];

  try {
    const clips = [];
    let expectedDur = 0;
    for (let i = 0; i < 20; i++) {
      const dur = 0.4 + (i % 3) * 0.1;
      expectedDur += dur;
      const res = resolutions[i % resolutions.length];
      const color = colors[i % colors.length];
      const aCfg = audioConfigs[i % audioConfigs.length];
      const relPath = `media/clip_${String(i + 1).padStart(2, '0')}.mp4`;
      const absPath = path.join(projDir, relPath);
      const args = ['-y', '-f', 'lavfi', '-i', `color=c=${color}:s=${res}:d=${dur.toFixed(2)}:r=24`];
      if (aCfg) {
        args.push('-f', 'lavfi', '-i', `sine=frequency=${aCfg.freq}:duration=${dur.toFixed(2)}`);
        args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p');
        args.push('-c:a', 'aac', '-ar', String(aCfg.ar), '-ac', String(aCfg.ac), '-shortest');
      } else {
        args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-an');
      }
      args.push(absPath);
      execFileSync('ffmpeg', args, { stdio: 'ignore' });
      clips.push({ filePath: relPath, durationSec: dur });
    }

    execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=8.0', '-ar', '44100', '-ac', '2', path.join(projDir, 'audio', 'dialogue.wav')], { stdio: 'ignore' });
    execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=10.5', '-ar', '48000', '-ac', '1', path.join(projDir, 'audio', 'ambience.wav')], { stdio: 'ignore' });
    execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=12.0', '-ar', '22050', '-ac', '2', path.join(projDir, 'audio', 'bgm.wav')], { stdio: 'ignore' });

    const srt = [
      '1',
      '00:00:00,000 --> 00:00:02,000',
      '第一场：雨夜街头，霓虹闪烁。',
      '',
      '2',
      '00:00:02,200 --> 00:00:05,000',
      '林雪：我们必须在十秒内汇合。',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(projDir, 'audio', 'sub.srt'), srt, 'utf8');

    const out = await renderEpisodeMp4(tmp, projectId, {
      outputName: 'ep32_20shot_soft',
      aspectRatio: '9:16',
      subtitleMode: 'soft',
      subtitlePath: 'audio/sub.srt',
      clips,
      dialogueStemPath: 'audio/dialogue.wav',
      dialogueVolume: 1.0,
      ambienceStemPath: 'audio/ambience.wav',
      ambienceVolume: 0.5,
      bgmPath: 'audio/bgm.wav',
      bgmVolume: 0.25,
    });
    assert.equal(out.ok, true);
    assert.ok(out.bytes > 0);

    const outAbs = path.join(projDir, out.relativePath);
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', outAbs], { encoding: 'utf8' }));
    const actualDur = Number(probe.format.duration);
    assert.ok(Math.abs(actualDur - expectedDur) <= 0.25, `Duration drift too large: actual=${actualDur}, expected=${expectedDur}`);

    const vStreams = probe.streams.filter((s) => s.codec_type === 'video');
    const aStreams = probe.streams.filter((s) => s.codec_type === 'audio');
    const sStreams = probe.streams.filter((s) => s.codec_type === 'subtitle');
    assert.equal(vStreams.length, 1);
    assert.equal(vStreams[0].codec_name, 'h264');
    assert.equal(aStreams.length, 1);
    assert.equal(aStreams[0].codec_name, 'aac');
    assert.equal(Number(aStreams[0].sample_rate), 44100);
    assert.equal(aStreams[0].channels, 2);
    assert.equal(sStreams.length, 1);
    assert.equal(sStreams[0].codec_name, 'mov_text');

    const vd = spawnSync('ffmpeg', ['-i', outAbs, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' });
    const meanMatch = (vd.stderr || '').match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
    assert.ok(meanMatch, 'volumedetect mean_volume not found');
    assert.ok(Number(meanMatch[1]) > -60, `Expected non-silent output, got ${meanMatch[1]} dB`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
