import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';

import { detectSilenceForMedia } from '../server/smartRoughCutService.mjs';
import {
  buildTimelineFfmpegCommand,
  getTimelineExportJob,
} from '../server/timelineExport.mjs';
import { withProjectLock } from '../server/concurrency.mjs';

function makeTmpDir(prefix = 'rn-r97-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

function hasFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

function makeCanaryScript(dir, markerPath) {
  const scriptPath = path.join(dir, 'canary-r97.sh');
  fs.writeFileSync(scriptPath, `#!/bin/sh\necho PWNED > "${markerPath}"\nexit 0\n`, { mode: 0o755 });
  return scriptPath;
}

function makeTinyWav(outPath, durationSec = 1.0) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono:d=0.6',
    '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=16000:duration=${durationSec}`,
    '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono:d=0.6',
    '-filter_complex', '[0:a][1:a][2:a]concat=n=3:v=0:a=1[a]',
    '-map', '[a]', '-y', outPath,
  ]);
}

function makeTinyMp4(outPath, durationSec = 1.0) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `color=c=0x112233:s=160x284:r=12:d=${durationSec}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=44100:duration=${durationSec}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k', '-ac', '2',
    '-shortest', '-y', outPath,
  ]);
}

async function startServer(dataDir) {
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server/index.mjs'], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server start timeout: ${logs}`)), 8000);
    const onData = (buf) => {
      const text = String(buf);
      logs += text;
      if (text.includes('listening on')) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited early (${code}): ${logs}`));
    });
  });

  const req = (urlPath, method = 'GET', body = null, headers = {}) =>
    new Promise((resolve, reject) => {
      const isBuf = Buffer.isBuffer(body);
      const payload = isBuf ? body : (body !== null ? JSON.stringify(body) : null);
      const r = http.request(`${base}${urlPath}`, {
        method,
        headers: {
          ...(payload !== null
            ? {
                'Content-Type': isBuf ? 'application/zip' : 'application/json',
                'Content-Length': payload.length !== undefined && isBuf ? payload.length : Buffer.byteLength(payload),
              }
            : {}),
          ...headers,
        },
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const text = buf.toString('utf-8');
          let json = null;
          try { json = text ? JSON.parse(text) : null; } catch { /* binary/non-json */ }
          resolve({ status: res.statusCode, headers: res.headers, buf, text, json });
        });
      });
      r.on('error', reject);
      if (payload !== null) r.write(payload);
      r.end();
    });

  const stop = async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((r) => child.once('exit', r));
    }
  };

  return { base, port, child, req, stop, getLogs: () => logs };
}

test('P0-1: detect-silence strips malicious ffmpegBin, fails closed directly, and enforces filePath sandbox', async () => {
  const dataDir = makeTmpDir('rn-r97-p01-');
  const outsideDir = makeTmpDir('rn-r97-p01-out-');
  const marker = path.join(outsideDir, 'pwned.flag');
  const canary = makeCanaryScript(outsideDir, marker);
  const projectId = 'p01_proj';
  const otherProjId = 'other_proj';
  const mediaDir = path.join(dataDir, 'projects', projectId, 'media');
  const otherMediaDir = path.join(dataDir, 'projects', otherProjId, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  fs.mkdirSync(otherMediaDir, { recursive: true });

  const outsideWav = path.join(outsideDir, 'secret.wav');
  const otherWav = path.join(otherMediaDir, 'other.wav');
  const validWav = path.join(mediaDir, 'sample.wav');
  const symlinkEscape = path.join(mediaDir, 'sym_escape.wav');
  const danglingEscape = path.join(mediaDir, 'sym_dangling.wav');

  if (hasFfmpeg()) {
    makeTinyWav(validWav, 0.8);
    makeTinyWav(outsideWav, 0.5);
    makeTinyWav(otherWav, 0.5);
  } else {
    fs.writeFileSync(validWav, Buffer.alloc(128, 1));
    fs.writeFileSync(outsideWav, Buffer.alloc(128, 2));
    fs.writeFileSync(otherWav, Buffer.alloc(128, 3));
  }
  fs.symlinkSync(outsideWav, symlinkEscape);
  fs.symlinkSync(path.join(outsideDir, 'does_not_exist.wav'), danglingEscape);

  const srv = await startServer(dataDir);
  try {
    // 1) HTTP canary must NEVER execute
    const rCanary = await srv.req('/api/timeline/rough-cut/detect-silence', 'POST', {
      projectId,
      filePath: 'media/sample.wav',
      ffmpegBin: canary,
      ffprobeBin: canary,
    });
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(fs.existsSync(marker), false, 'canary ffmpegBin must NEVER be executed via HTTP');
    if (hasFfmpeg()) {
      assert.equal(rCanary.status, 200);
      assert.equal(rCanary.json.ok, true);
      assert.equal(rCanary.json.detectionMode, 'ffmpeg_silencedetect');
    }

    // 2) Direct module explicit untrusted ffmpegBin fails closed with 503
    const directUntrusted = await detectSilenceForMedia(
      { filePath: 'media/sample.wav', ffmpegBin: canary },
      { dataDir, projectId, strictSandbox: true }
    );
    assert.equal(directUntrusted.ok, false);
    assert.equal(directUntrusted.status, 503);
    assert.equal(directUntrusted.error, 'FFMPEG_NOT_AVAILABLE');
    assert.equal(fs.existsSync(marker), false, 'canary ffmpegBin must NEVER execute in direct call');

    // 3) Sandbox rejections (absolute outside, traversal, cross-project, symlink, dangling symlink)
    for (const badPath of [
      outsideWav,
      '../../outside.wav',
      `../${otherProjId}/media/other.wav`,
      otherWav,
      'media/sym_escape.wav',
      'media/sym_dangling.wav',
      // Attempt to bypass with client-supplied dataDir/strictSandbox must fail
    ]) {
      const rBad = await srv.req('/api/timeline/rough-cut/detect-silence', 'POST', {
        projectId,
        filePath: badPath,
        strictSandbox: false,
        dataDir: outsideDir,
      });
      assert.equal(rBad.status, 403, `expected 403 for ${badPath}, got ${rBad.status} ${rBad.text}`);
      assert.equal(rBad.json.error, 'PATH_TRAVERSAL_BLOCKED');
    }
  } finally {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('P0-2: timeline/export rejects dangling/chained symlinks and writes srtPath atomically', async () => {
  const dataDir = makeTmpDir('rn-r97-p02-');
  const outsideDir = makeTmpDir('rn-r97-p02-out-');
  const projectId = 'p02_sym';
  const exportRoot = path.join(dataDir, 'timeline', 'exports', projectId);
  fs.mkdirSync(exportRoot, { recursive: true });

  const outsideTargetAbs = path.join(outsideDir, 'pwned_abs.srt');
  const outsideTargetRel = path.join(outsideDir, 'pwned_rel.srt');
  const outsideTargetDir = path.join(outsideDir, 'new_escape_dir');
  const outsideTargetDefault = path.join(outsideDir, 'pwned_default.srt');
  const insideTarget = path.join(exportRoot, 'other_inside.srt');

  fs.symlinkSync(outsideTargetAbs, path.join(exportRoot, 'dangling_abs.srt'));
  fs.symlinkSync(path.relative(exportRoot, outsideTargetRel), path.join(exportRoot, 'dangling_rel.srt'));
  fs.symlinkSync(outsideTargetDir, path.join(exportRoot, 'dangling_dir'));
  fs.symlinkSync(insideTarget, path.join(exportRoot, 'inside_link.srt'));

  const baseTimeline = {
    projectId,
    clips: [
      { id: 'v1', trackId: 'track_video_1', startSec: 0, durationSec: 2, sourceInSec: 0, sourceOutSec: 2, sourceRef: 'shot:s1' },
      { id: 's1', trackId: 'track_sub_1', startSec: 0, durationSec: 2, text: 'hello world' },
    ],
  };

  const srv = await startServer(dataDir);
  try {
    // 1) Dangling absolute symlink
    const rAbs = await srv.req('/api/timeline/export', 'POST', {
      projectId,
      execute: false,
      srtPath: path.join(exportRoot, 'dangling_abs.srt'),
      timeline: baseTimeline,
    });
    assert.equal(rAbs.status, 403);
    assert.equal(rAbs.json.error, 'PATH_TRAVERSAL_BLOCKED');
    assert.equal(fs.existsSync(outsideTargetAbs), false, 'outside absolute target must NOT be created');

    // 2) Dangling relative symlink
    const rRel = await srv.req('/api/timeline/export', 'POST', {
      projectId,
      execute: false,
      srtPath: 'dangling_rel.srt',
      timeline: baseTimeline,
    });
    assert.equal(rRel.status, 403);
    assert.equal(rRel.json.error, 'PATH_TRAVERSAL_BLOCKED');
    assert.equal(fs.existsSync(outsideTargetRel), false, 'outside relative target must NOT be created');

    // 3) Intermediate dangling directory symlink
    const rDir = await srv.req('/api/timeline/export', 'POST', {
      projectId,
      execute: false,
      srtPath: 'dangling_dir/sub.srt',
      timeline: baseTimeline,
    });
    assert.equal(rDir.status, 403);
    assert.equal(rDir.json.error, 'PATH_TRAVERSAL_BLOCKED');
    assert.equal(fs.existsSync(outsideTargetDir), false, 'outside dir must NOT be created');

    // 4) In-root symlink write uses atomic tmp+renameSync (never follows symlink)
    const rIn = await srv.req('/api/timeline/export', 'POST', {
      projectId,
      execute: false,
      srtPath: 'inside_link.srt',
      timeline: baseTimeline,
    });
    assert.equal(rIn.status, 200);
    assert.ok(rIn.json.job.srtPath, 'srtPath must be returned when subtitles exist');
    const insideLinkPath = path.join(exportRoot, 'inside_link.srt');
    assert.equal(fs.lstatSync(insideLinkPath).isSymbolicLink(), false, 'atomic rename must replace symlink with regular file');
    assert.equal(fs.existsSync(insideTarget), false, 'rename must NOT follow symlink target');

    // 5) Dangling symlink at DEFAULT srtPath (no explicit srtPath arg)
    fs.symlinkSync(outsideTargetDefault, path.join(exportRoot, `${projectId}_timeline.srt`));
    const rDef = await srv.req('/api/timeline/export', 'POST', {
      projectId,
      execute: false,
      timeline: baseTimeline,
    });
    assert.equal(rDef.status, 403);
    assert.equal(rDef.json.error, 'PATH_TRAVERSAL_BLOCKED');
    assert.equal(fs.existsSync(outsideTargetDefault), false, 'outside default target must NOT be created');
  } finally {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('P1-1: GET /api/bridge/receipts returns top-level receipts and inFlight arrays without jobId', async () => {
  const dataDir = makeTmpDir('rn-r97-p11-');
  const projectId = 'p11_rcpt';
  const projDir = path.join(dataDir, 'projects', projectId);
  fs.mkdirSync(projDir, { recursive: true });
  fs.writeFileSync(path.join(projDir, 'receipts.json'), JSON.stringify({
    version: '1.0',
    projectId,
    receipts: [
      { receiptId: 'rcpt_1', jobId: 'job_1', targetId: 'node_1', status: 'settled' },
    ],
    inFlight: {
      node_2: { receiptId: 'rcpt_2', jobId: 'job_2', targetId: 'node_2', status: 'dispatched' },
    },
    keeps: {},
  }, null, 2));

  const srv = await startServer(dataDir);
  try {
    const r = await srv.req(`/api/bridge/receipts?projectId=${projectId}`);
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.ok(Array.isArray(r.json.receipts), 'top-level receipts must be an array');
    assert.ok(Array.isArray(r.json.inFlight), 'top-level inFlight must be an array');
    assert.equal(r.json.receipts.length, 1);
    assert.equal(r.json.receipts[0].receiptId, 'rcpt_1');
    assert.equal(r.json.inFlight.length, 1);
    assert.equal(r.json.inFlight[0].receiptId, 'rcpt_2');
    assert.ok(r.json.ledger && Array.isArray(r.json.ledger.receipts), 'ledger must remain for compatibility');
  } finally {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('P1-2: POST /api/lighting-presets/batch-infer uses batchInferShotPhotographyParams with top-level shotId', async () => {
  const dataDir = makeTmpDir('rn-r97-p12-');
  const srv = await startServer(dataDir);
  try {
    const rKeep = await srv.req('/api/lighting-presets/batch-infer', 'POST', {
      overwrite: false,
      shots: [
        { shotId: 's_manual', scene: '烛光书房', atmosphere: '夜晚昏黄烛光', shot_type: 'CU', lighting_style: '手填光效' },
        { id: 's_auto', scene: '霓虹街口', atmosphere: '赛博霓虹雨夜', shot_type: 'WS' },
      ],
    });
    assert.equal(rKeep.status, 200);
    assert.equal(rKeep.json.ok, true);
    assert.equal(rKeep.json.overwrite, false);
    assert.equal(rKeep.json.count, 2);
    assert.equal(rKeep.json.results.length, 2);
    assert.equal(rKeep.json.results[0].shotId, 's_manual');
    assert.equal(rKeep.json.results[0].lighting_style, '手填光效');
    assert.equal(typeof rKeep.json.results[0].depth_of_field, 'string');
    assert.equal(typeof rKeep.json.results[0].movement, 'string');
    assert.equal(rKeep.json.results[1].shotId, 's_auto');
    assert.ok(rKeep.json.results[1].lighting_style, 'auto shot should infer lighting_style');
    assert.ok(rKeep.json.results[1].photographyParams, 'compat photographyParams preserved');
    assert.equal(rKeep.json.results[0].shot.lighting_style, '手填光效', 'compat shot preserved');

    const rOw = await srv.req('/api/lighting-presets/batch-infer', 'POST', {
      overwrite: true,
      shots: [
        { shotId: 's_ow', scene: '烛光书房', atmosphere: '夜晚昏黄烛光', shot_type: 'CU', lighting_style: '旧手填光效' },
      ],
    });
    assert.equal(rOw.status, 200);
    assert.equal(rOw.json.overwrite, true);
    assert.equal(rOw.json.count, 1);
    assert.equal(rOw.json.results[0].shotId, 's_ow');
    assert.notEqual(rOw.json.results[0].lighting_style, '旧手填光效');
  } finally {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('P1-3: withProjectLock blocks ../ projectId traversal with zero files created outside lockDir', async () => {
  const dataDir = makeTmpDir('rn-r97-p13-');
  const lockDir = path.join(dataDir, 'locks');
  const escapeLockFile = path.join(dataDir, 'escaped_lock.lock');

  // Direct module test
  await assert.rejects(
    () => withProjectLock(lockDir, '../escaped_lock', async () => 'bad'),
    (err) => err && err.statusCode === 400
  );
  assert.equal(fs.existsSync(escapeLockFile), false);

  const srv = await startServer(dataDir);
  try {
    const routes = [
      ['/api/exports/render-mp4', 'POST', { projectId: '../escaped_lock', clips: [] }],
      ['/api/timeline/state', 'POST', { projectId: '../escaped_lock', timeline: { clips: [] } }],
      ['/api/production/preflight', 'POST', { projectId: '../escaped_lock', shotId: 's1' }],
      ['/api/turnaround/enqueue', 'POST', { projectId: '../escaped_lock', characterId: 'c1' }],
      ['/mcp', 'POST', { tool: 'canvas_add_nodes', params: { projectId: '../escaped_lock', nodes: [] } }],
      ['/api/projects/..%2fescaped_lock/archive/export', 'GET', null],
    ];
    for (const [urlPath, method, body] of routes) {
      const r = await srv.req(urlPath, method, body);
      assert.ok(r.status >= 400 && r.status < 500, `expected 4xx for ${method} ${urlPath}, got ${r.status}`);
      assert.equal(fs.existsSync(escapeLockFile), false, `must not create lock outside lockDir via ${urlPath}`);
    }
    // Check no stray .lock files in dataDir root
    const stray = fs.readdirSync(dataDir).filter((f) => f.endsWith('.lock'));
    assert.deepEqual(stray, []);
  } finally {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('P1-4: timelineExport resolves relative project BGM path without false MISSING_BGM_INPUT', async (t) => {
  if (!hasFfmpeg()) {
    t.skip('ffmpeg not installed');
    return;
  }
  const dataDir = makeTmpDir('rn-r97-p14-');
  const projectId = 'p14_bgm';
  const mediaDir = path.join(dataDir, 'projects', projectId, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  const clipAbs = path.join(mediaDir, 'clip_ok.mp4');
  const bgmAbs = path.join(mediaDir, 'bgm_ok.wav');
  makeTinyMp4(clipAbs, 0.8);
  makeTinyWav(bgmAbs, 0.8);

  const built = buildTimelineFfmpegCommand({
    projectId,
    clips: [
      { id: 'v1', trackId: 'track_video_1', startSec: 0, durationSec: 0.8, sourceInSec: 0, sourceOutSec: 0.8, sourceRef: 'media/clip_ok.mp4' },
      { id: 'b1', trackId: 'track_bgm_1', startSec: 0, durationSec: 0.8, sourceRef: 'media/bgm_ok.wav' },
    ],
  }, { dataDir, strictSandbox: true });
  assert.equal(built.ok, true);
  assert.equal(built.bgmPath, fs.realpathSync(bgmAbs));
  assert.equal(built.plan.bgmClips[0].sourceRef, fs.realpathSync(bgmAbs));

  const srv = await startServer(dataDir);
  try {
    const rOk = await srv.req('/api/timeline/export', 'POST', {
      projectId,
      execute: true,
      timeline: {
        projectId,
        clips: [
          { id: 'v1', trackId: 'track_video_1', startSec: 0, durationSec: 0.8, sourceInSec: 0, sourceOutSec: 0.8, sourceRef: 'media/clip_ok.mp4' },
          { id: 'b1', trackId: 'track_bgm_1', startSec: 0, durationSec: 0.8, sourceRef: 'media/bgm_ok.wav' },
        ],
      },
    });
    assert.equal(rOk.status, 202);
    assert.equal(rOk.json.ok, true);
    assert.notEqual(String(rOk.json.job.error || ''), 'MISSING_BGM_INPUT: media/bgm_ok.wav');
    assert.ok(!String(rOk.json.job.error || '').startsWith('MISSING_BGM_INPUT'), `unexpected BGM error: ${rOk.json.job.error}`);

    // Wait for export job to reach terminal state so ffmpeg finishes cleanly before cleanup
    const jobId = rOk.json.job.jobId;
    let finalJob = rOk.json.job;
    for (let i = 0; i < 40; i += 1) {
      if (['completed', 'failed', 'cancelled'].includes(finalJob.status)) break;
      await new Promise((r) => setTimeout(r, 150));
      const poll = await srv.req(`/api/timeline/export?projectId=${projectId}`);
      const found = (poll.json?.jobs || []).find((j) => j.jobId === jobId);
      if (found) finalJob = found;
    }
    assert.equal(finalJob.status, 'completed', `expected completed, got ${finalJob.status}: ${finalJob.error}`);

    // Missing relative BGM must still report MISSING_BGM_INPUT
    const rMissing = await srv.req('/api/timeline/export', 'POST', {
      projectId,
      execute: true,
      timeline: {
        projectId,
        clips: [
          { id: 'v1', trackId: 'track_video_1', startSec: 0, durationSec: 0.8, sourceInSec: 0, sourceOutSec: 0.8, sourceRef: 'media/clip_ok.mp4' },
          { id: 'b1', trackId: 'track_bgm_1', startSec: 0, durationSec: 0.8, sourceRef: 'media/no_such_bgm.wav' },
        ],
      },
    });
    assert.equal(rMissing.status, 202);
    assert.ok(String(rMissing.json.job.error || '').startsWith('MISSING_BGM_INPUT'), `expected MISSING_BGM_INPUT, got ${rMissing.json.job.error}`);
    // Ensure in-memory getter works too
    assert.ok(getTimelineExportJob(jobId, dataDir).ok);
  } finally {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('P1-5: archive export/import remaps keeps keys and export acquires project lock', async () => {
  const dataDir = makeTmpDir('rn-r97-p15-');
  const srcId = 'arch_src_r97';
  const dstId = 'arch_dst_r97';
  const projDir = path.join(dataDir, 'projects', srcId);
  fs.mkdirSync(path.join(projDir, 'media'), { recursive: true });
  fs.writeFileSync(path.join(projDir, 'project.json'), JSON.stringify({
    id: srcId,
    name: 'Archive Keeps Test',
    nodes: [{ id: 'node_orig_1', type: 'shot', title: 'Shot 1', x: 0, y: 0 }],
    edges: [],
  }, null, 2));
  fs.writeFileSync(path.join(projDir, 'receipts.json'), JSON.stringify({
    version: '1.0',
    projectId: srcId,
    receipts: [{ receiptId: 'rc_1', targetId: 'node_orig_1', status: 'settled' }],
    inFlight: {},
    keeps: {
      node_orig_1: { targetId: 'node_orig_1', receiptId: 'rc_1', keptAt: '2026-12-29T00:00:00Z' },
    },
  }, null, 2));

  const srv = await startServer(dataDir);
  try {
    const exp = await srv.req(`/api/projects/${srcId}/archive/export?allowEmptyMedia=1`, 'GET');
    assert.equal(exp.status, 200);
    assert.ok(exp.buf.length > 0, 'archive zip must be non-empty');

    const imp = await srv.req(
      `/api/projects/archive/import?remapIds=1&targetProjectId=${dstId}`,
      'POST',
      exp.buf
    );
    assert.equal(imp.status, 201, `import failed: ${imp.text}`);
    assert.equal(imp.json.ok, true);

    const dstProj = JSON.parse(fs.readFileSync(path.join(dataDir, 'projects', dstId, 'project.json'), 'utf-8'));
    const newNodeId = dstProj.nodes[0].id;
    assert.notEqual(newNodeId, 'node_orig_1', 'node id should be remapped');

    const dstReceipts = JSON.parse(fs.readFileSync(path.join(dataDir, 'projects', dstId, 'receipts.json'), 'utf-8'));
    assert.ok(dstReceipts.keeps[newNodeId], 'keeps key must be remapped to newNodeId');
    assert.equal(dstReceipts.keeps.node_orig_1, undefined, 'old nodeId key must not remain in keeps');
    assert.equal(dstReceipts.keeps[newNodeId].targetId, newNodeId);
  } finally {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
