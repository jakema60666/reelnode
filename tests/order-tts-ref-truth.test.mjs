import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  detectAudioMagic,
  verifyReferenceAudioFile,
  verifyVoiceReferenceAudio,
} from '../server/voicePipeline.mjs';
import { createOrder, finishOrder } from '../src/core/orderPipeline.js';
import { normalizeBlockingTable } from '../src/core/blockingStage.js';

const LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.');
const SERVER_PATH = fileURLToPath(new URL('../server/index.mjs', import.meta.url));
const FULL_QC = Object.freeze({
  transcriptChecked: true,
  framesChecked: true,
  continuityChecked: true,
});

function makeTempDir(prefix = 'reelnode-tts-ref-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, LOOPBACK_IPV4, () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

function makeRealWav(filePath, durationSec = 0.8, freqHz = 440, sampleRate = 16000) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  execFileSync('ffmpeg', [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `sine=frequency=${freqHz}:duration=${durationSec}`,
    '-ar', String(sampleRate), '-ac', '1', '-c:a', 'pcm_s16le',
    filePath,
  ], { timeout: 20000 });
  return fs.readFileSync(filePath);
}

function makeSilentWav(filePath, durationSec = 0.8, sampleRate = 16000) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  execFileSync('ffmpeg', [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `anullsrc=r=${sampleRate}:cl=mono:d=${durationSec}`,
    '-c:a', 'pcm_s16le',
    filePath,
  ], { timeout: 20000 });
  return fs.readFileSync(filePath);
}

function makeRealMp3(filePath, durationSec = 0.9, freqHz = 520) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  execFileSync('ffmpeg', [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `sine=frequency=${freqHz}:duration=${durationSec}`,
    '-ar', '24000', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '64k',
    filePath,
  ], { timeout: 20000 });
  return fs.readFileSync(filePath);
}

function makeTinyMp4(filePath, durationSec = 0.6, color = 'navy') {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  execFileSync('ffmpeg', [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `color=c=${color}:s=180x320:r=12:d=${durationSec}`,
    '-f', 'lavfi', '-i', `anullsrc=r=44100:cl=mono:d=${durationSec}`,
    '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    '-movflags', '+faststart', filePath,
  ], { timeout: 20000 });
  return filePath;
}

function sha256Buf(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function makeBlockingTable(segmentId = 'SEG1') {
  return normalizeBlockingTable({
    sceneId: 'tangwu',
    segmentId,
    coordinateSystem: {
      origin: '八仙桌中心',
      anchors: [
        { id: 'table', name: '八仙桌', x: 0, z: 0 },
        { id: 'door', name: '堂屋门', x: -2.5, z: 2 },
      ],
      entrances: [{ id: 'door', name: '堂屋门', x: -2.5, z: 2 }],
    },
    camera: { id: 'cam_main', name: '主机位', x: 0, z: 6, yawDeg: 180, fovDeg: 45 },
    placements: [
      {
        characterId: 'song_zhixia',
        name: '宋知夏',
        x: -1.5,
        z: 1,
        facingDeg: 90,
        anchorId: 'table',
        anchorSide: 'left',
        along: 0.3,
        posture: 'stand',
        task: '攥盐纸包',
      },
    ],
    axis: {},
  });
}

async function startLocalTtsHttpServer(dir) {
  const received = [];
  const mp3A = makeRealMp3(path.join(dir, 'tts-a.mp3'), 0.9, 480);
  const mp3B = makeRealMp3(path.join(dir, 'tts-b.mp3'), 1.2, 620);

  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/audio/speech') {
      res.writeHead(404);
      return res.end('not found');
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      received.push(payload);
      const audio = received.length % 2 === 1 ? mp3A : mp3B;
      res.writeHead(200, {
        'Content-Type': 'audio/mpeg',
        'Content-Length': audio.length,
      });
      res.end(audio);
    });
  });

  await new Promise((resolve) => server.listen(0, LOOPBACK_IPV4, resolve));
  const port = server.address().port;
  return {
    url: `http://${LOOPBACK_IPV4}:${port}/v1/audio/speech`,
    received,
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function startServer(dataDir, extraEnv = {}, token = 'tts-ref-token') {
  const port = await getFreePort();
  let stdout = '';
  let stderr = '';
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: {
      ...process.env,
      HOST: LOOPBACK_IPV4,
      PORT: String(port),
      DATA_DIR: dataDir,
      REELNODE_ACCESS_TOKEN: token,
      GEMINI_API_KEY: '',
      OPENAI_API_KEY: '',
      TTS_ENGINE: '',
      TTS_API_URL: '',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`Server start timeout. stdout=${stdout} stderr=${stderr}`));
    }, 10000);
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
      if (stdout.includes('listening on')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early (${code}). stdout=${stdout} stderr=${stderr}`));
    });
  });

  const baseUrl = `http://${LOOPBACK_IPV4}:${port}`;
  const req = async (method, urlPath, body = undefined, extraHeaders = {}) => {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...extraHeaders,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* ignore */ }
    return { status: res.status, headers: res.headers, text, json };
  };

  const stop = () => new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 2000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });

  return { baseUrl, req, stop };
}

test('unit: reference audio magic/ffprobe/sampleRate/sha256/non-silence ground truth', () => {
  const dir = makeTempDir('reelnode-ref-unit-');
  try {
    const wavBuf = makeRealWav(path.join(dir, 'good.wav'), 0.7, 440, 22050);
    const mp3Buf = makeRealMp3(path.join(dir, 'good.mp3'), 0.7, 500);
    const silPath = path.join(dir, 'silent.wav');
    makeSilentWav(silPath, 0.7, 16000);

    assert.equal(detectAudioMagic(wavBuf), 'wav');
    assert.equal(detectAudioMagic(mp3Buf), 'mp3');
    assert.equal(detectAudioMagic(Buffer.from('RIFF\x00\x00\x00\x00XXXX')), null);
    assert.equal(detectAudioMagic(Buffer.from('plain text fake audio')), null);

    const goodCheck = verifyReferenceAudioFile(path.join(dir, 'good.wav'));
    assert.equal(goodCheck.ok, true, JSON.stringify(goodCheck));
    assert.equal(goodCheck.verification.verified, true);
    assert.equal(goodCheck.verification.magicFormat, 'wav');
    assert.equal(goodCheck.verification.sampleRate, 22050);
    assert.equal(goodCheck.verification.channels, 1);
    assert.ok(goodCheck.verification.durationSec >= 0.6 && goodCheck.verification.durationSec <= 0.85);
    assert.equal(goodCheck.verification.sha256, sha256Buf(wavBuf));
    assert.equal(goodCheck.verification.silent, false);
    assert.ok(goodCheck.verification.maxVolumeDb > -30);

    const silentCheck = verifyReferenceAudioFile(silPath);
    assert.equal(silentCheck.ok, false);
    assert.equal(silentCheck.code, 'VOICE_REFERENCE_AUDIO_SILENT');

    const fakePath = path.join(dir, 'fake.wav');
    fs.writeFileSync(fakePath, Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(64, 1)]));
    const fakeCheck = verifyReferenceAudioFile(fakePath);
    assert.equal(fakeCheck.ok, false);
    assert.equal(fakeCheck.code, 'VOICE_REFERENCE_AUDIO_MAGIC_INVALID');

    const wrongExtPath = path.join(dir, 'actually-mp3.wav');
    fs.writeFileSync(wrongExtPath, mp3Buf);
    const mismatchCheck = verifyReferenceAudioFile(wrongExtPath);
    assert.equal(mismatchCheck.ok, false);
    assert.equal(mismatchCheck.code, 'VOICE_REFERENCE_AUDIO_MAGIC_INVALID');

    const waveGarbagePath = path.join(dir, 'garbage.wav');
    fs.writeFileSync(waveGarbagePath, Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt garbage_payload_not_audio'));
    const garbageCheck = verifyReferenceAudioFile(waveGarbagePath);
    assert.equal(garbageCheck.ok, false);
    assert.equal(garbageCheck.code, 'VOICE_REFERENCE_AUDIO_INVALID');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('HTTP integration: ref audio upload truth checks, tamper detection, production dialogue gate & dispatch metadata', async (t) => {
  const dataDir = makeTempDir('reelnode-ref-http-');
  const srv = await startServer(dataDir);
  t.after(async () => {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const wavBuf = makeRealWav(path.join(dataDir, 'tmp-good.wav'), 0.9, 440, 24000);
  const silentBuf = makeSilentWav(path.join(dataDir, 'tmp-silent.wav'), 0.9, 16000);
  const mp3Buf = makeRealMp3(path.join(dataDir, 'tmp-good.mp3'), 0.9, 520);

  // 1) Fake RIFF header rejected
  const fakeRes = await srv.req('POST', '/api/voice-pipeline/reference-audio', {
    projectId: 'proj_ref',
    filename: 'fake.wav',
    contentBase64: Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(64, 2)]).toString('base64'),
  });
  assert.equal(fakeRes.status, 422, fakeRes.text);
  assert.equal(fakeRes.json.code, 'VOICE_REFERENCE_AUDIO_MAGIC_INVALID');

  // 2) Wrong extension disguised as .wav rejected
  const wrongExtRes = await srv.req('POST', '/api/voice-pipeline/reference-audio', {
    projectId: 'proj_ref',
    filename: 'disguised.wav',
    contentBase64: mp3Buf.toString('base64'),
  });
  assert.equal(wrongExtRes.status, 422, wrongExtRes.text);
  assert.equal(wrongExtRes.json.code, 'VOICE_REFERENCE_AUDIO_MAGIC_INVALID');

  // 3) Silent audio rejected
  const silentRes = await srv.req('POST', '/api/voice-pipeline/reference-audio', {
    projectId: 'proj_ref',
    filename: 'silent.wav',
    contentBase64: silentBuf.toString('base64'),
  });
  assert.equal(silentRes.status, 422, silentRes.text);
  assert.equal(silentRes.json.code, 'VOICE_REFERENCE_AUDIO_SILENT');

  // Rejected uploads must leave zero files behind
  const refDir = path.join(dataDir, 'voice-references', 'proj_ref');
  assert.equal(fs.existsSync(refDir) ? fs.readdirSync(refDir).length : 0, 0);

  // 4) Valid non-silent WAV accepted with full verification metadata & persisted .meta.json sidecar
  const upRes = await srv.req('POST', '/api/voice-pipeline/reference-audio', {
    projectId: 'proj_ref',
    filename: 'song-real.wav',
    contentBase64: wavBuf.toString('base64'),
  });
  assert.equal(upRes.status, 201, upRes.text);
  assert.equal(upRes.json.verified, true);
  assert.equal(upRes.json.magicFormat, 'wav');
  assert.equal(upRes.json.sampleRate, 24000);
  assert.equal(upRes.json.channels, 1);
  assert.equal(upRes.json.sha256, sha256Buf(wavBuf));
  assert.equal(upRes.json.silent, false);
  assert.ok(upRes.json.durationSec >= 0.8 && upRes.json.durationSec <= 1.0);
  assert.ok(upRes.json.maxVolumeDb > -30);
  const refUrl = upRes.json.voice_audio_url;
  const storedName = refUrl.split('/').pop();
  const metaFile = path.join(refDir, `${storedName}.meta.json`);
  assert.ok(fs.existsSync(metaFile), 'sidecar meta.json must be persisted');

  // 5) Verify endpoint confirms integrity
  const verRes = await srv.req('POST', '/api/voice-pipeline/reference-audio/verify', {
    projectId: 'proj_ref',
    voice_audio_url: refUrl,
  });
  assert.equal(verRes.status, 200, verRes.text);
  assert.equal(verRes.json.verification.verified, true);
  assert.equal(verRes.json.verification.sha256, sha256Buf(wavBuf));

  // 6) Sync endpoint verifies local ref audio & populates character metadata
  const syncRes = await srv.req('POST', '/api/voice-pipeline/sync', {
    projectId: 'proj_ref',
    nodes: [],
    episodeSpec: {
      characters: [{ id: 'song_zhixia', name: '宋知夏', voice_audio_url: refUrl }],
      shots: [],
    },
  });
  assert.equal(syncRes.status, 200, syncRes.text);
  assert.equal(syncRes.json.referenceAudioMeta[refUrl].verified, true);
  assert.equal(syncRes.json.episodeSpec.characters[0].voice_audio_sha256, sha256Buf(wavBuf));

  // 7) Production order WITH dialogue and NO ref audio / NO voiceId -> 422 VOICE_BINDING_MISSING
  const baseSeg = {
    id: 'SEG1',
    seamMode: 'hardcut',
    blocking: makeBlockingTable('SEG1'),
    previs: { durationSec: 1.0, fps: 12, width: 180, height: 320 },
    shots: [{
      shotId: 'SH1',
      scene: '堂屋',
      subject: '宋知夏',
      action: '放下盐纸包开口',
      camera: '固定',
      dialogue: '一共三百二十块钱。',
      dialogueVerbatim: '一共三百二十块钱。',
    }],
  };
  const noVoiceOrder = await srv.req('POST', '/api/orders', {
    id: 'ord-no-voice',
    projectId: 'proj_ref',
    mode: 'production',
    segments: [baseSeg],
  });
  assert.equal(noVoiceOrder.status, 422, noVoiceOrder.text);
  assert.equal(noVoiceOrder.json.code, 'VOICE_BINDING_MISSING');
  assert.equal(fs.existsSync(path.join(dataDir, 'orders', 'ord-no-voice.json')), false);

  // 8) Production order WITH unverified remote URL and NO voiceId -> 422 VOICE_REFERENCE_NOT_VERIFIED
  const remoteOrder = await srv.req('POST', '/api/orders', {
    id: 'ord-remote-unverified',
    projectId: 'proj_ref',
    mode: 'production',
    characters: [{ id: 'song_zhixia', name: '宋知夏', voice_audio_url: 'https://example.invalid/unverified.wav' }],
    segments: [baseSeg],
  });
  assert.equal(remoteOrder.status, 422, remoteOrder.text);
  assert.equal(remoteOrder.json.code, 'VOICE_REFERENCE_NOT_VERIFIED');

  // 9) Production order WITH verified reference audio -> 200 and dispatch carries full metadata
  const okRefOrder = await srv.req('POST', '/api/orders', {
    id: 'ord-verified-ref',
    projectId: 'proj_ref',
    mode: 'production',
    characters: [{ id: 'song_zhixia', name: '宋知夏', voice_audio_url: refUrl }],
    segments: [baseSeg],
  });
  assert.equal(okRefOrder.status, 200, okRefOrder.text);
  const videoTask = okRefOrder.json.order.tasks.find((t) => t.type === 'video');
  assert.equal(videoTask.voiceDispatch.verified, true);
  assert.deepEqual(videoTask.referenceAudioUrls, [refUrl]);
  assert.equal(videoTask.referenceAudioMeta[0].sha256, sha256Buf(wavBuf));
  assert.equal(videoTask.referenceAudioMeta[0].sampleRate, 24000);
  assert.equal(videoTask.referenceAudioMeta[0].magicFormat, 'wav');
  assert.equal(videoTask.referenceAudioMeta[0].silent, false);
  assert.equal(videoTask.dispatch.voiceDispatch.referenceAudioMeta[0].sha256, sha256Buf(wavBuf));
  assert.equal(videoTask.dialogueLines[0].text, '一共三百二十块钱。');
  assert.equal(videoTask.dialogueLines[0].verbatim, true);

  // Rendering previs+sketch must preserve voiceDispatch metadata on videoTask.dispatch
  const renderRes = await srv.req('POST', '/api/orders/previs-sketch/render', {
    orderId: 'ord-verified-ref',
    segmentId: 'SEG1',
    durationSec: 1.0,
    fps: 12,
    width: 180,
    height: 320,
  });
  assert.equal(renderRes.status, 200, renderRes.text);
  const afterRenderVideo = renderRes.json.order.tasks.find((t) => t.type === 'video');
  assert.equal(afterRenderVideo.dispatch.ready, true);
  assert.equal(afterRenderVideo.dispatch.voiceDispatch.verified, true);
  assert.equal(afterRenderVideo.dispatch.referenceAudioMeta[0].sha256, sha256Buf(wavBuf));

  // 10) Post-upload tampering is detected by verifyVoiceReferenceAudio and blocks new production orders
  const storedPath = path.join(refDir, storedName);
  const tampered = Buffer.from(wavBuf);
  tampered[tampered.length - 1] ^= 0xff;
  fs.writeFileSync(storedPath, tampered);
  const tamperCheck = verifyVoiceReferenceAudio(dataDir, 'proj_ref', refUrl);
  assert.equal(tamperCheck.ok, false);
  assert.equal(tamperCheck.code, 'VOICE_REFERENCE_AUDIO_HASH_MISMATCH');

  const tamperOrder = await srv.req('POST', '/api/orders', {
    id: 'ord-tampered-ref',
    projectId: 'proj_ref',
    mode: 'production',
    characters: [{ id: 'song_zhixia', name: '宋知夏', voice_audio_url: refUrl }],
    segments: [baseSeg],
  });
  assert.equal(tamperOrder.status, 422, tamperOrder.text);
  assert.equal(tamperOrder.json.code, 'VOICE_REFERENCE_AUDIO_HASH_MISMATCH');
});

test('HTTP integration: POST /api/orders/tts returns 503 fail-closed when no TTS engine exists', async (t) => {
  const dataDir = makeTempDir('reelnode-tts-503-');
  const srv = await startServer(dataDir, {
    TTS_ENGINE: 'edge-tts',
    EDGE_TTS_BIN: 'nonexistent-edge-tts-binary-reelnode',
    PYTHON_BIN: 'nonexistent-python-reelnode',
  });
  t.after(async () => {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const createRes = await srv.req('POST', '/api/orders', {
    id: 'ord-tts-503',
    projectId: 'p503',
    mode: 'production',
    voiceId: 'zh-CN-XiaoxiaoNeural',
    segments: [{
      id: 'SEG1',
      seamMode: 'hardcut',
      blocking: makeBlockingTable('SEG1'),
      previs: { durationSec: 1.0, fps: 12, width: 180, height: 320 },
      shots: [{
        shotId: 'SH1',
        scene: '堂屋',
        subject: '宋知夏',
        action: '开口说话',
        camera: '固定',
        dialogue: '这笔账今天必须算清。',
        dialogueVerbatim: '这笔账今天必须算清。',
      }],
    }],
  });
  assert.equal(createRes.status, 200, createRes.text);
  const revBefore = createRes.json.revision;

  // Attempt SSRF/binary override via request body: server must ignore it and still fail closed 503!
  const ttsRes = await srv.req('POST', '/api/orders/tts', {
    orderId: 'ord-tts-503',
    apiUrl: 'http://127.0.0.1:1/should-be-ignored',
    edgeTtsBin: '/bin/echo',
  });
  assert.equal(ttsRes.status, 503, ttsRes.text);
  assert.equal(ttsRes.json.ok, false);
  assert.equal(ttsRes.json.code, 'TTS_ENGINE_UNAVAILABLE');

  // Verify zero fake audio files and zero voiceArtifacts persisted
  const refDir = path.join(dataDir, 'voice-references', 'p503');
  assert.equal(fs.existsSync(refDir) ? fs.readdirSync(refDir).length : 0, 0);
  const getRes = await srv.req('GET', '/api/orders?id=ord-tts-503');
  assert.equal(getRes.status, 200);
  assert.equal(getRes.json.revision, revBefore);
  assert.equal(getRes.json.order.voiceArtifacts, undefined);
});

test('HTTP integration: POST /api/orders/tts real synthesis -> ffprobe -> voiceArtifacts -> idempotent -> finish/QC consumes', async (t) => {
  const dataDir = makeTempDir('reelnode-tts-e2e-');
  const ttsServer = await startLocalTtsHttpServer(dataDir);
  const srv = await startServer(dataDir, {
    TTS_ENGINE: 'openai-tts',
    TTS_API_URL: ttsServer.url,
    TTS_MODEL: 'tts-1',
  });
  t.after(async () => {
    await srv.stop();
    await ttsServer.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const wavBuf = makeRealWav(path.join(dataDir, 'src-ref.wav'), 0.8, 440, 16000);
  const upRef = await srv.req('POST', '/api/voice-pipeline/reference-audio', {
    projectId: 'ptts',
    filename: 'song.wav',
    contentBase64: wavBuf.toString('base64'),
  });
  assert.equal(upRef.status, 201, upRef.text);

  const line1 = '下乡名额我可以让，但三百二十元补助必须归我。';
  const line2 = '白纸黑字写清楚。';
  const createRes = await srv.req('POST', '/api/orders', {
    id: 'ord-tts-real',
    projectId: 'ptts',
    mode: 'production',
    characters: [{
      id: 'song_zhixia',
      name: '宋知夏',
      voiceId: 'zh-CN-XiaoxiaoNeural',
      voice_audio_url: upRef.json.voice_audio_url,
    }],
    segments: [{
      id: 'SEG1',
      seamMode: 'hardcut',
      blocking: makeBlockingTable('SEG1'),
      previs: { durationSec: 1.0, fps: 12, width: 180, height: 320 },
      shots: [
        { shotId: 'SH1', scene: '堂屋', subject: '宋知夏', action: '站定', camera: '中景', dialogue: line1, dialogueVerbatim: line1 },
        { shotId: 'SH2', scene: '堂屋', subject: '宋知夏', action: '落笔', camera: '近景', dialogue: line2, dialogueVerbatim: line2 },
      ],
    }],
  });
  assert.equal(createRes.status, 200, createRes.text);

  // 1) Render previs + sketch + backfill real video clip
  const renderRes = await srv.req('POST', '/api/orders/previs-sketch/render', {
    orderId: 'ord-tts-real',
    segmentId: 'SEG1',
    durationSec: 1.0,
    fps: 12,
    width: 180,
    height: 320,
  });
  assert.equal(renderRes.status, 200, renderRes.text);

  makeTinyMp4(path.join(dataDir, 'projects', 'ptts', 'media', 'seg1.mp4'), 0.8, 'teal');
  const vidRes = await srv.req('POST', '/api/orders/result', {
    orderId: 'ord-tts-real',
    taskId: 'SEG1',
    artifact: 'media/seg1.mp4',
  });
  assert.equal(vidRes.status, 200, vidRes.text);

  // 2) Calling finish with requireVoiceArtifacts BEFORE TTS must fail 422
  const preFin = await srv.req('POST', '/api/orders/finish', {
    orderId: 'ord-tts-real',
    qc: { ...FULL_QC, requireVoiceArtifacts: true },
    width: 180,
    height: 320,
    fps: 12,
  });
  assert.equal(preFin.status, 422, preFin.text);
  assert.equal(preFin.json.code, 'VOICE_ARTIFACTS_MISSING');

  // 3) Real POST /api/orders/tts synthesizes verbatim dialogue lines via synthesizeVoiceTts
  const ttsRes = await srv.req('POST', '/api/orders/tts', { orderId: 'ord-tts-real' });
  assert.equal(ttsRes.status, 200, ttsRes.text);
  assert.equal(ttsRes.json.synthesized.length, 2);
  assert.equal(ttsRes.json.skipped.length, 0);
  assert.equal(ttsServer.received.length, 2);
  assert.equal(ttsServer.received[0].input, line1);
  assert.equal(ttsServer.received[1].input, line2);
  assert.equal(ttsServer.received[0].voice, 'zh-CN-XiaoxiaoNeural');

  const voiceArts = ttsRes.json.voiceArtifacts;
  assert.equal(voiceArts.length, 2);
  for (const va of voiceArts) {
    assert.equal(va.verified, true);
    assert.equal(va.verbatim, true);
    assert.equal(va.durationSource, 'ffprobe');
    assert.equal(va.engine, 'openai-tts');
    assert.equal(va.sampleRate, 24000);
    assert.equal(va.channels, 1);
    assert.equal(va.codec, 'mp3');
    assert.ok(va.durationSec > 0.7);
    assert.ok(fs.existsSync(va.audioPath));
    assert.equal(va.sha256, sha256Buf(fs.readFileSync(va.audioPath)));
    assert.equal(va.textSha256, sha256Buf(Buffer.from(va.text, 'utf8')));
  }

  // 4) Idempotent re-call skips already verified lines without re-hitting TTS server
  const ttsSkip = await srv.req('POST', '/api/orders/tts', { orderId: 'ord-tts-real' });
  assert.equal(ttsSkip.status, 200, ttsSkip.text);
  assert.equal(ttsSkip.json.synthesized.length, 0);
  assert.equal(ttsSkip.json.skipped.length, 2);
  assert.equal(ttsServer.received.length, 2);

  // 5) Tampering with a voiceArtifact blocks finish (422 VOICE_ARTIFACT_HASH_MISMATCH)
  const targetAudio = voiceArts[0].audioPath;
  const origAudio = fs.readFileSync(targetAudio);
  const corrupt = Buffer.from(origAudio);
  corrupt[Math.floor(corrupt.length / 2)] ^= 0x55;
  fs.writeFileSync(targetAudio, corrupt);
  const badFin = await srv.req('POST', '/api/orders/finish', {
    orderId: 'ord-tts-real',
    qc: { ...FULL_QC, requireVoiceArtifacts: true },
    width: 180,
    height: 320,
    fps: 12,
  });
  assert.equal(badFin.status, 422, badFin.text);
  assert.equal(badFin.json.code, 'VOICE_ARTIFACT_HASH_MISMATCH');
  fs.writeFileSync(targetAudio, origAudio);

  // 6) Transcript number mismatch blocks finish (422 TRANSCRIPT_NUMBER_MISMATCH)
  const numMismatchFin = await srv.req('POST', '/api/orders/finish', {
    orderId: 'ord-tts-real',
    qc: { ...FULL_QC, requireVoiceArtifacts: true, transcript: '下乡名额我可以让，补助归我。白纸黑字写清楚。' },
    width: 180,
    height: 320,
    fps: 12,
  });
  assert.equal(numMismatchFin.status, 422, numMismatchFin.text);
  assert.equal(numMismatchFin.json.code, 'TRANSCRIPT_NUMBER_MISMATCH');

  // 7) Real finish succeeds and consumes voiceArtifacts into order.voiceQc, order.qc, order.output
  const finRes = await srv.req('POST', '/api/orders/finish', {
    orderId: 'ord-tts-real',
    qc: {
      ...FULL_QC,
      requireVoiceArtifacts: true,
      transcript: '下乡名额我可以让，但320元补助必须归我。白纸黑字写清楚。',
    },
    width: 180,
    height: 320,
    fps: 12,
  });
  assert.equal(finRes.status, 200, finRes.text);
  assert.equal(finRes.json.order.status, 'stitched');
  assert.equal(finRes.json.voiceQc.verified, true);
  assert.equal(finRes.json.voiceQc.artifactCount, 2);
  assert.equal(finRes.json.voiceQc.coveredDialogueLines, 2);
  assert.equal(finRes.json.voiceQc.uncoveredLines.length, 0);
  assert.equal(finRes.json.voiceQc.numberCheck.ok, true);
  assert.ok(finRes.json.voiceQc.totalDurationSec >= 1.8);
  assert.equal(finRes.json.order.qc.voiceArtifacts.count, 2);
  assert.equal(finRes.json.order.qc.voiceArtifacts.verified, true);
  assert.equal(finRes.json.order.output.voiceArtifacts.count, 2);
  assert.ok(fs.existsSync(finRes.json.stitch.path));
});

test('core unit: createOrder production gate blocks unverified ref & missing binding; finishOrder consumes voiceArtifacts', () => {
  const blocked = createOrder({
    id: 'core-no-voice',
    mode: 'production',
    segments: [{
      id: 'SEG1',
      seamMode: 'hardcut',
      blocking: makeBlockingTable('SEG1'),
      shots: [{ shotId: 'SH1', action: '站', dialogue: '好。', dialogueVerbatim: '好。' }],
    }],
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'VOICE_BINDING_MISSING');

  const unverified = createOrder({
    id: 'core-unverified',
    mode: 'production',
    segments: [{
      id: 'SEG1',
      seamMode: 'hardcut',
      blocking: makeBlockingTable('SEG1'),
      shots: [{
        shotId: 'SH1',
        action: '站',
        dialogue: '好。',
        dialogueVerbatim: '好。',
        voice_audio_url: 'https://example.invalid/a.wav',
      }],
    }],
  });
  assert.equal(unverified.ok, false);
  assert.equal(unverified.code, 'VOICE_REFERENCE_NOT_VERIFIED');

  const ok = createOrder({
    id: 'core-ok-voice',
    mode: 'production',
    voiceId: 'voice-main',
    segments: [{
      id: 'SEG1',
      seamMode: 'hardcut',
      blocking: makeBlockingTable('SEG1'),
      shots: [{ shotId: 'SH1', action: '站', dialogue: '好。', dialogueVerbatim: '好。' }],
    }],
  });
  assert.equal(ok.ok, true);
  const video = ok.order.tasks.find((t) => t.type === 'video');
  assert.equal(video.voiceId, 'voice-main');
  assert.equal(video.dispatch.voiceId, 'voice-main');

  // Non-production order with dialogue passes without voice binding (backwards compat)
  const std = createOrder({
    id: 'core-std',
    segments: [{
      id: 'SEG1',
      firstFrame: 'f.png',
      shots: [{ shotId: 'SH1', action: '站', dialogue: '好。', dialogueVerbatim: '好。' }],
    }],
  });
  assert.equal(std.ok, true);

  // finishOrder consumes requireVoiceArtifacts
  std.order.tasks[0].status = 'done';
  std.order.tasks[0].artifact = 'a.mp4';
  const missArts = finishOrder(std.order, { ...FULL_QC, requireVoiceArtifacts: true }, {
    exists: true, path: 'out.mp4', bytes: 100, durationSec: 1,
  });
  assert.equal(missArts.ok, false);
  assert.equal(missArts.code, 'VOICE_ARTIFACTS_MISSING');
});
