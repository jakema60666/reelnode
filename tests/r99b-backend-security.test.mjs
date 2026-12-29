import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';

import {
  assertSafeOutboundUrlWithDns,
  checkSymlinkEscape,
  resolveSafeMediaRealpath,
} from '../server/securityR2.mjs';
import { extractLastSharpFrame } from '../server/mediaFrames.mjs';
import { exportSceneEditingPackage } from '../server/assetPool.mjs';
import { runEpisodeQc } from '../server/episodeQc.mjs';

const LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.');
const SERVER_PATH = path.resolve('server/index.mjs');

function makeTmpDir(prefix = 'rn-r99b-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, LOOPBACK_IPV4, () => {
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

function makeTinyMp4(outPath, durationSec = 1.0) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `color=c=0x114466:s=160x284:r=12:d=${durationSec}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=44100:duration=${durationSec}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k', '-ac', '2',
    '-shortest', '-y', outPath,
  ]);
}

async function startServer(dataDir) {
  const port = await getFreePort();
  const base = `http://${LOOPBACK_IPV4}:${port}`;
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: { ...process.env, PORT: String(port), HOST: LOOPBACK_IPV4, DATA_DIR: dataDir },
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

  const req = async (urlPath, method = 'GET', body = null) => {
    const start = Date.now();
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers: body !== null ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== null ? JSON.stringify(body) : undefined,
    });
    const elapsedMs = Date.now() - start;
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, json, text, elapsedMs };
  };

  const stop = async () => {
    if (child.exitCode !== null) return;
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        resolve();
      }, 2000);
      child.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
  };

  return { base, req, stop };
}

test('P0 SSRF: POST /api/h3/health blocks metadata/private/unspecified/default-loopback and honors explicit allowLocalEndpoint', async () => {
  const dataDir = makeTmpDir('rn-r99b-h3-');
  let stubHits = 0;
  const stub = http.createServer((req, res) => {
    stubHits += 1;
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, progress: 0.75 }));
  });
  await new Promise((resolve) => stub.listen(0, LOOPBACK_IPV4, resolve));
  const stubPort = stub.address().port;
  const stubUrl = `http://${LOOPBACK_IPV4}:${stubPort}`;

  const srv = await startServer(dataDir);
  try {
    // 1. Metadata, private RFC1918, unspecified, and IPv6/IPv4 loopback rejected by default
    const blockedUrls = [
      'http://169.254.169.254/',
      'http://10.0.0.1/',
      'http://192.168.1.1/',
      'http://172.16.0.1/',
      'http://0.0.0.0/',
      'http://[::1]/',
      stubUrl,
      'http://localhost/health',
      'http://metadata.google.internal/',
    ];
    for (const endpointUrl of blockedUrls) {
      const r = await srv.req('/api/h3/health', 'POST', { endpointUrl });
      assert.equal(r.status, 403, `expected 403 for ${endpointUrl}, got ${r.status}: ${r.text}`);
      assert.equal(r.json.ok, false);
      assert.equal(r.json.status, 'blocked_ssrf');
      assert.ok(r.elapsedMs < 1500, `SSRF block should be fast for ${endpointUrl}, took ${r.elapsedMs}ms`);
    }
    assert.equal(stubHits, 0, 'default loopback probe must not hit local stub');

    // 2. Non-loopback private, metadata, unspecified, and hostname localhost stay blocked even with allowLocalEndpoint:true
    const stillBlockedWithFlag = [
      'http://169.254.169.254/',
      'http://10.0.0.1/',
      'http://192.168.1.1/',
      'http://0.0.0.0/',
      `http://localhost:${stubPort}/`,
    ];
    for (const endpointUrl of stillBlockedWithFlag) {
      const r = await srv.req('/api/h3/health', 'POST', { endpointUrl, allowLocalEndpoint: true });
      assert.equal(r.status, 403, `expected 403 even with allowLocalEndpoint for ${endpointUrl}, got ${r.status}`);
      assert.equal(r.json.ok, false);
      assert.equal(r.json.status, 'blocked_ssrf');
    }
    assert.equal(stubHits, 0, 'localhost hostname must not bypass literal-only loopback check');

    // 3. Invalid URL and userinfo rejected with 400 (never 500)
    for (const endpointUrl of ['', 'ftp://example.com', 'https://user:pass@example.com/health']) {
      const r = await srv.req('/api/h3/health', 'POST', { endpointUrl });
      assert.equal(r.status, 400, `expected 400 for ${endpointUrl}, got ${r.status}`);
      assert.equal(r.json.ok, false);
      assert.equal(r.json.status, 'invalid_url');
    }

    // 4. Malicious probePath attempting cross-origin SSRF is rejected
    const badProbe = await srv.req('/api/h3/health', 'POST', {
      endpointUrl: stubUrl,
      allowLocalEndpoint: true,
      probePath: 'http://169.254.169.254/latest/meta-data/',
    });
    assert.equal(badProbe.status, 400);
    assert.equal(badProbe.json.ok, false);

    // 5. Explicit allowLocalEndpoint:true with pure loopback literal succeeds
    const okRes = await srv.req('/api/h3/health', 'POST', {
      endpointUrl: stubUrl,
      allowLocalEndpoint: true,
      target: 'local_comfyui',
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.json.ok, true);
    assert.equal(okRes.json.status, 'healthy');
    assert.equal(okRes.json.progress, 0.75);
    assert.equal(stubHits, 1);

    // 6. Upstream 302 redirect is blocked via redirect:'manual'
    const redirRes = await srv.req('/api/h3/health', 'POST', {
      endpointUrl: stubUrl,
      allowLocalEndpoint: true,
      probePath: '/redirect',
    });
    assert.equal(redirRes.status, 403);
    assert.equal(redirRes.json.ok, false);
    assert.equal(redirRes.json.status, 'blocked_redirect');

    // 7. Direct unit check of assertSafeOutboundUrlWithDns
    const dnsBlock1 = await assertSafeOutboundUrlWithDns(`http://${LOOPBACK_IPV4}/health`);
    assert.equal(dnsBlock1.ok, false);
    const dnsBlock2 = await assertSafeOutboundUrlWithDns('http://169.254.169.254/latest/meta-data/');
    assert.equal(dnsBlock2.ok, false);
    const dnsBlock3 = await assertSafeOutboundUrlWithDns('http://localhost/health');
    assert.equal(dnsBlock3.ok, false);
  } finally {
    await srv.stop();
    await new Promise((resolve) => stub.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('P1 securityR2 & mediaFrames: dangling symlink escape blocked, atomic frame extraction & trusted binary guard', async () => {
  const dataDir = makeTmpDir('rn-r99b-media-');
  const outsideDir = makeTmpDir('rn-r99b-outside-');
  const projectId = 'p_sym';
  const mediaDir = path.join(dataDir, 'projects', projectId, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });

  try {
    // 1. Direct dangling symlink pointing outside sandbox
    const outsideTarget = path.join(outsideDir, 'must_not_exist.png');
    const danglingLink = path.join(mediaDir, 'dangling_out.png');
    fs.symlinkSync(outsideTarget, danglingLink);

    const res1 = resolveSafeMediaRealpath(dataDir, projectId, 'dangling_out.png');
    assert.equal(res1.ok, false, 'dangling symlink escaping media root must be rejected');

    // 2. Nested dangling symlink via intermediate escaping dir symlink
    const escapeDirLink = path.join(mediaDir, 'sub_escape');
    fs.symlinkSync(outsideDir, escapeDirLink);
    const nestedDangling = path.join(mediaDir, 'nested_out.png');
    fs.symlinkSync(path.join(escapeDirLink, 'nested_missing.png'), nestedDangling);

    const symRes = checkSymlinkEscape(nestedDangling, mediaDir);
    assert.equal(symRes.ok, false, 'nested dangling symlink through escaping dir must be rejected');
    const res2 = resolveSafeMediaRealpath(dataDir, projectId, 'nested_out.png');
    assert.equal(res2.ok, false);

    // 3. Normal non-existent path inside mediaRoot stays allowed
    const okPath = resolveSafeMediaRealpath(dataDir, projectId, 'fresh_frame.png');
    assert.equal(okPath.ok, true);

    if (hasFfmpeg()) {
      const videoPath = path.join(mediaDir, 'clip.mp4');
      makeTinyMp4(videoPath, 1.0);

      // 4. extractLastSharpFrame blocks dangling symlink output and never creates outside file
      const badOut = await extractLastSharpFrame(dataDir, {
        projectId,
        videoRelPath: 'clip.mp4',
        outputRelPath: 'dangling_out.png',
        backtrackFrames: 0,
      });
      assert.equal(badOut.ok, false);
      assert.equal(badOut.status, 400);
      assert.equal(fs.existsSync(outsideTarget), false, 'outside file must NOT be created via dangling symlink');

      // 5. extractLastSharpFrame rejects untrusted explicit ffmpegBin without executing canary
      const canaryMarker = path.join(outsideDir, 'media_canary.txt');
      const canaryScript = path.join(outsideDir, 'fake-ffmpeg.js');
      fs.writeFileSync(canaryScript, `require('fs').writeFileSync(${JSON.stringify(canaryMarker)}, 'PWNED');\n`, { mode: 0o755 });
      const badBin = await extractLastSharpFrame(dataDir, {
        projectId,
        videoRelPath: 'clip.mp4',
        outputRelPath: 'canary_out.png',
        ffmpegBin: canaryScript,
      });
      assert.equal(badBin.ok, false);
      assert.equal(badBin.status, 503);
      assert.equal(badBin.error, 'FFMPEG_UNAVAILABLE');
      assert.equal(fs.existsSync(canaryMarker), false, 'untrusted ffmpegBin must NOT execute');

      // 6. Normal single-frame extraction succeeds cleanly via temp+rename (no leftover .tmp files)
      const goodOut = await extractLastSharpFrame(dataDir, {
        projectId,
        videoRelPath: 'clip.mp4',
        outputRelPath: 'good_frame.png',
        backtrackFrames: 0,
      });
      assert.equal(goodOut.ok, true);
      assert.ok(fs.existsSync(goodOut.outputPath));
      assert.ok(fs.statSync(goodOut.outputPath).size > 0);
      const leftovers = fs.readdirSync(mediaDir).filter((f) => f.includes('.tmp.'));
      assert.equal(leftovers.length, 0, 'temp frame files must be cleaned up');
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('P1 assetPool: exportSceneEditingPackage blocks symlink escapes for captions and export dir, writes atomically', () => {
  const dataDir = makeTmpDir('rn-r99b-asset-');
  const outsideDir = makeTmpDir('rn-r99b-asset-out-');
  const projectId = 'p_pkg';
  const mediaDir = path.join(dataDir, 'projects', projectId, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  fs.writeFileSync(path.join(mediaDir, 'clip1.txt'), 'hello-media', 'utf-8');

  try {
    // 1. captions.srt pre-seeded as symlink to outside file -> blocked, outside unchanged
    const expName1 = 'pkg_srt_sym';
    const expDir1 = path.join(dataDir, 'projects', projectId, 'exports', expName1);
    fs.mkdirSync(expDir1, { recursive: true });
    const outsideSrt = path.join(outsideDir, 'precious.srt');
    fs.writeFileSync(outsideSrt, 'ORIGINAL_SRT_CONTENT', 'utf-8');
    fs.symlinkSync(outsideSrt, path.join(expDir1, 'captions.srt'));

    const resSrt = exportSceneEditingPackage(dataDir, projectId, {
      exportName: expName1,
      items: [{ sceneId: 'scene-01', shotId: 's1', shotOrder: 1, mediaPath: 'clip1.txt' }],
      captions: [{ startSec: 0, endSec: 1.5, text: 'ATTACK' }],
    });
    assert.equal(resSrt.ok, false);
    assert.equal(resSrt.status, 403);
    assert.equal(fs.readFileSync(outsideSrt, 'utf-8'), 'ORIGINAL_SRT_CONTENT', 'outside captions.srt target must not be overwritten');

    // 2. dangling captions.vtt symlink pointing outside -> blocked, outside file not created
    const expName2 = 'pkg_vtt_dangling';
    const expDir2 = path.join(dataDir, 'projects', projectId, 'exports', expName2);
    fs.mkdirSync(expDir2, { recursive: true });
    const outsideVtt = path.join(outsideDir, 'new_vtt.vtt');
    fs.symlinkSync(outsideVtt, path.join(expDir2, 'captions.vtt'));

    const resVtt = exportSceneEditingPackage(dataDir, projectId, {
      exportName: expName2,
      items: [{ sceneId: 'scene-01', shotId: 's1', shotOrder: 1, mediaPath: 'clip1.txt' }],
      captions: [{ startSec: 0, endSec: 1.5, text: 'ATTACK' }],
    });
    assert.equal(resVtt.ok, false);
    assert.equal(resVtt.status, 403);
    assert.equal(fs.existsSync(outsideVtt), false, 'outside captions.vtt target must not be created');

    // 3. export root symlink escaping project exports -> blocked
    const expName3 = 'pkg_root_sym';
    const exportsBase = path.join(dataDir, 'projects', projectId, 'exports');
    fs.symlinkSync(outsideDir, path.join(exportsBase, expName3));
    const resRoot = exportSceneEditingPackage(dataDir, projectId, {
      exportName: expName3,
      items: [{ sceneId: 'scene-01', shotId: 's1', shotOrder: 1, mediaPath: 'clip1.txt' }],
    });
    assert.equal(resRoot.ok, false);
    assert.equal(resRoot.status, 403);
    assert.equal(fs.existsSync(path.join(outsideDir, 'manifest.json')), false);

    // 4. Normal export succeeds cleanly with no .tmp leftovers
    const resOk = exportSceneEditingPackage(dataDir, projectId, {
      exportName: 'pkg_ok',
      items: [{ sceneId: 'scene-01', shotId: 's1', shotOrder: 1, mediaPath: 'clip1.txt' }],
      captions: [{ startSec: 0, endSec: 1.2, speaker: '林', text: '测试字幕' }],
    });
    assert.equal(resOk.ok, true);
    assert.equal(resOk.status, 200);
    assert.match(fs.readFileSync(resOk.srtPath, 'utf-8'), /林: 测试字幕/);
    assert.match(fs.readFileSync(resOk.vttPath, 'utf-8'), /WEBVTT/);
    const leftovers = fs.readdirSync(resOk.exportDir).filter((f) => f.includes('.tmp'));
    assert.equal(leftovers.length, 0);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('P1 episodeQc: rejects untrusted .js ffmpegBin/ffprobeBin without executing canary; normal path works', async () => {
  const dataDir = makeTmpDir('rn-r99b-qc-');
  const outsideDir = makeTmpDir('rn-r99b-qc-out-');
  const projectId = 'p_qc';
  const exportsDir = path.join(dataDir, 'projects', projectId, 'exports');
  fs.mkdirSync(exportsDir, { recursive: true });
  const videoPath = path.join(exportsDir, 'sample.mp4');

  try {
    if (hasFfmpeg()) {
      makeTinyMp4(videoPath, 1.0);
    } else {
      fs.writeFileSync(videoPath, Buffer.from([0, 0, 0, 0x18, ...Buffer.from('ftypmp42'), 0, 0, 0, 0]));
    }

    const canaryMarker = path.join(outsideDir, 'qc_canary.txt');
    const canaryJs = path.join(outsideDir, 'evil-bin.js');
    fs.writeFileSync(canaryJs, `require('fs').writeFileSync(${JSON.stringify(canaryMarker)}, 'PWNED');\n`);

    const badFfmpeg = await runEpisodeQc(dataDir, projectId, {
      filePath: 'exports/sample.mp4',
      ffmpegBin: canaryJs,
    });
    assert.equal(badFfmpeg.ok, false);
    assert.equal(badFfmpeg.status, 503);
    assert.equal(badFfmpeg.error, 'FFMPEG_NOT_AVAILABLE');
    assert.equal(fs.existsSync(canaryMarker), false, 'untrusted .js ffmpegBin must NOT execute');

    const badFfprobe = await runEpisodeQc(dataDir, projectId, {
      filePath: 'exports/sample.mp4',
      ffprobeBin: canaryJs,
    });
    assert.equal(badFfprobe.ok, false);
    assert.equal(badFfprobe.status, 503);
    assert.equal(badFfprobe.error, 'FFPROBE_NOT_AVAILABLE');
    assert.equal(fs.existsSync(canaryMarker), false, 'untrusted .js ffprobeBin must NOT execute');

    if (hasFfmpeg()) {
      const good = await runEpisodeQc(dataDir, projectId, {
        filePath: 'exports/sample.mp4',
        expectedAspectRatio: '9:16',
        maxSilenceRatio: 1.0,
      });
      assert.equal(good.ok, true);
      assert.equal(good.passed, true);
      assert.equal(good.verdict, 'pass');
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('P1 batch-infer persistence: strict projectId validation (no a/b vs a_b collision) and overwrite semantics', async () => {
  const dataDir = makeTmpDir('rn-r99b-lighting-');
  const srv = await startServer(dataDir);
  const storeDir = path.join(dataDir, 'lighting-presets');

  try {
    // 1. Stateless when projectId omitted or 'default'
    const noPid = await srv.req('/api/lighting-presets/batch-infer', 'POST', {
      overwrite: false,
      shots: [{ shotId: 's0', scene: '霓虹街口', atmosphere: '赛博霓虹雨夜', shot_type: 'WS' }],
    });
    assert.equal(noPid.status, 200);
    assert.equal(noPid.json.ok, true);
    assert.equal(noPid.json.persisted, false);
    assert.equal(fs.existsSync(path.join(storeDir, 'default.json')), false);

    const defPid = await srv.req('/api/lighting-presets/batch-infer', 'POST', {
      projectId: 'default',
      overwrite: false,
      shots: [{ shotId: 's0', scene: '霓虹街口', atmosphere: '赛博霓虹雨夜', shot_type: 'WS' }],
    });
    assert.equal(defPid.status, 200);
    assert.equal(defPid.json.persisted, false);
    assert.equal(fs.existsSync(path.join(storeDir, 'default.json')), false);

    // 2. Illegal projectId (traversal, slash collision a/b, backslash, dots) -> 400
    for (const badId of ['../escape', 'a/b', 'a\\b', 'bad..id', 'bad id']) {
      const r = await srv.req('/api/lighting-presets/batch-infer', 'POST', {
        projectId: badId,
        overwrite: false,
        shots: [{ shotId: 's1', scene: '烛光书房' }],
      });
      assert.equal(r.status, 400, `expected 400 for projectId=${badId}, got ${r.status}`);
      assert.equal(r.json.ok, false);
      assert.equal(r.json.code, 'INVALID_PROJECT_ID');
    }
    assert.equal(fs.existsSync(path.join(storeDir, 'a_b.json')), false, 'a/b must not collide into a_b.json');

    // GET /api/lighting-presets/shots rejects invalid projectId with 400 too
    const badGet = await srv.req('/api/lighting-presets/shots?projectId=a/b');
    assert.equal(badGet.status, 400);

    // 3. Apply a key light preset first, then verify batch-infer preserves existing preset fields
    const applyRes = await srv.req('/api/lighting-presets/apply', 'POST', {
      projectId: 'p_persist',
      shotId: 's1',
      keyLightId: 'key_window_slat_left',
      basePrompt: 'hero in candlelit study',
    });
    assert.equal(applyRes.status, 200);

    // 4. First batch-infer with overwrite=false persists results
    const first = await srv.req('/api/lighting-presets/batch-infer', 'POST', {
      projectId: 'p_persist',
      overwrite: false,
      shots: [
        { shotId: 's1', scene: '烛光书房', atmosphere: '夜晚昏黄烛光', shot_type: 'CU', lighting_style: '手填光效' },
        { shotId: 's2', scene: '霓虹街口', atmosphere: '赛博霓虹雨夜', shot_type: 'WS' },
      ],
    });
    assert.equal(first.status, 200);
    assert.equal(first.json.ok, true);
    assert.equal(first.json.persisted, true);
    assert.equal(first.json.overwrite, false);
    assert.equal(first.json.count, 2);
    assert.equal(first.json.results[0].shotId, 's1');
    assert.equal(first.json.results[0].lighting_style, '手填光效');
    assert.ok(first.json.results[0].photographyParams);
    assert.ok(first.json.results[1].lighting_style);

    const storePath = path.join(storeDir, 'p_persist.json');
    assert.ok(fs.existsSync(storePath), 'lighting-presets/p_persist.json must be persisted');
    const disk1 = JSON.parse(fs.readFileSync(storePath, 'utf-8'));
    assert.equal(disk1.shots.s1.keyLightId, 'key_window_slat_left', 'existing lighting preset fields preserved');
    assert.equal(disk1.shots.s1.lighting_style, '手填光效');
    assert.equal(disk1.shots.s2.lighting_style, first.json.results[1].lighting_style);

    // 5. Second batch-infer with overwrite=false keeps stored manual value even when request omits it
    const second = await srv.req('/api/lighting-presets/batch-infer', 'POST', {
      projectId: 'p_persist',
      overwrite: false,
      shots: [
        { shotId: 's1', scene: '霓虹街口', atmosphere: '赛博霓虹雨夜', shot_type: 'WS' },
      ],
    });
    assert.equal(second.status, 200);
    assert.equal(second.json.persisted, true);
    assert.equal(second.json.results[0].lighting_style, '手填光效', 'overwrite=false must keep stored value');
    assert.equal(second.json.results[0].photographyParams.lighting_style, '手填光效');
    const disk2 = JSON.parse(fs.readFileSync(storePath, 'utf-8'));
    assert.equal(disk2.shots.s1.lighting_style, '手填光效');

    // 6. Third batch-infer with overwrite=true replaces stored value on disk and in response
    const third = await srv.req('/api/lighting-presets/batch-infer', 'POST', {
      projectId: 'p_persist',
      overwrite: true,
      shots: [
        { shotId: 's1', scene: '烛光书房', atmosphere: '夜晚昏黄烛光', shot_type: 'CU', lighting_style: '旧值' },
      ],
    });
    assert.equal(third.status, 200);
    assert.equal(third.json.persisted, true);
    assert.equal(third.json.overwrite, true);
    assert.notEqual(third.json.results[0].lighting_style, '手填光效');
    assert.notEqual(third.json.results[0].lighting_style, '旧值');
    const disk3 = JSON.parse(fs.readFileSync(storePath, 'utf-8'));
    assert.equal(disk3.shots.s1.lighting_style, third.json.results[0].lighting_style);
    assert.equal(disk3.shots.s1.keyLightId, 'key_window_slat_left', 'overwrite updates photography params without losing preset binding');
  } finally {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
