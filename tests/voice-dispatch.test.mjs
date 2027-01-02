/**
 * P0-2 Voice Reference & TTS Dispatch — Real Integration Tests (Zero Mocks)
 *
 * Uses real ffmpeg-generated audio files, real ffprobe duration probing,
 * real HTTP server (server/index.mjs), real filesystem persistence, and
 * real TTS engine probing (never fakes/mocks a TTS response).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  normalizeReferenceAudioUrls,
  normalizeTtsVoiceIds,
  normalizeVoiceDispatchInputs,
  buildVoiceDubbingQueueTask,
} from '../src/core/voicePipeline.js';
import {
  saveVoiceReferenceAudio,
  saveVoicePipelineState,
  loadVoicePipelineState,
  validateVoiceDispatchInputs,
  detectTtsEngine,
  synthesizeVoiceTts,
  backfillVoiceAudioDurations,
} from '../server/voicePipeline.mjs';
import {
  prepareBridgeDispatchPrompt,
  dispatchBridgeJob,
  dispatchBridgeBatch,
} from '../server/webBridge.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOOPBACK = ['127', '0', '0', '1'].join('.');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function generateRealWav(filePath, durationSec = 2.0, freqHz = 440) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  execFileSync('ffmpeg', [
    '-y',
    '-f', 'lavfi',
    '-i', `sine=frequency=${freqHz}:duration=${durationSec}`,
    '-ar', '16000',
    '-ac', '1',
    '-c:a', 'pcm_s16le',
    filePath,
  ], { stdio: 'ignore' });
  return fs.readFileSync(filePath);
}

function startServer(dataDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(REPO_ROOT, 'server/index.mjs')], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        HOST: LOOPBACK,
        PORT: '0',
        DATA_DIR: dataDir,
        REELNODE_ACCESS_TOKEN: '',
        REELNODE_CORS_ORIGIN: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`server start timeout: ${out}`));
    }, 20000);
    child.stdout.on('data', (d) => {
      out += d;
      const m = out.match(new RegExp(`http://${LOOPBACK.replace(/\./g, '\\.')}:(\\d+)`));
      if (m) {
        clearTimeout(timer);
        resolve({ child, base: `http://${LOOPBACK}:${m[1]}` });
      }
    });
    child.stderr.on('data', (d) => { out += d; });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited ${code}: ${out}`));
    });
  });
}

test('pure normalization: referenceAudioUrls + ttsVoiceIds dedup and flag invalid entries', () => {
  const urls = normalizeReferenceAudioUrls([
    ' https://example.invalid/a.wav ',
    'https://example.invalid/a.wav',
    { url: 'https://example.invalid/b.mp3' },
  ]);
  assert.deepEqual(urls.referenceAudioUrls, [
    'https://example.invalid/a.wav',
    'https://example.invalid/b.mp3',
  ]);
  assert.equal(urls.invalidReferenceAudioUrls.length, 0);

  const ids = normalizeTtsVoiceIds([
    'zh-CN-XiaoxiaoNeural',
    { nodeId: 'char_1', title: '宋知夏', ttsVoiceId: 'tts_song_001' },
    { nodeId: 'char_1', title: '宋知夏', voiceId: 'tts_song_001' },
    { nodeId: 'bad' },
    'bad;rm -rf /',
  ]);
  assert.equal(ids.ttsVoiceIds.length, 2);
  assert.deepEqual(ids.ttsVoiceIds[0], { voiceId: 'zh-CN-XiaoxiaoNeural', ttsVoiceId: 'zh-CN-XiaoxiaoNeural' });
  assert.deepEqual(ids.ttsVoiceIds[1], {
    nodeId: 'char_1',
    title: '宋知夏',
    voiceId: 'tts_song_001',
    ttsVoiceId: 'tts_song_001',
  });
  assert.equal(ids.invalidTtsVoiceIds.length, 2);

  const combined = normalizeVoiceDispatchInputs({
    referenceAudioUrls: ['https://example.invalid/a.wav'],
    voice_audio_url: 'https://example.invalid/b.wav',
    ttsVoiceId: 'tts_single_01',
  });
  assert.equal(combined.hasVoiceInputs, true);
  assert.deepEqual(combined.referenceAudioUrls, [
    'https://example.invalid/a.wav',
    'https://example.invalid/b.wav',
  ]);
  assert.deepEqual(combined.ttsVoiceIds, [{ voiceId: 'tts_single_01', ttsVoiceId: 'tts_single_01' }]);

  const task = buildVoiceDubbingQueueTask(
    { shotId: 'SH1', dialogue: '算账。', speakerId: 'song' },
    { characterId: 'song', name: '宋知夏', voiceId: 'tts_song_001', voice_audio_url: 'https://example.invalid/a.wav' },
  );
  assert.deepEqual(task.meta.ttsVoiceIds, [{
    nodeId: 'song',
    title: '宋知夏',
    voiceId: 'tts_song_001',
    ttsVoiceId: 'tts_song_001',
  }]);
});

test('real HTTP dispatch: referenceAudioUrls + ttsVoiceIds persisted with ffprobe duration, missing/invalid rejected', async () => {
  const dataDir = makeTempDir('reelnode-voice-dispatch-http-');
  const tmpWav = path.join(dataDir, 'source-ref.wav');
  const wavBuf = generateRealWav(tmpWav, 2.0, 520);
  const { child, base } = await startServer(dataDir);
  try {
    // 1. Upload a real ffmpeg-generated WAV
    const upRes = await fetch(`${base}/api/voice-pipeline/reference-audio`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'vp_real',
        filename: 'song-ref.wav',
        contentBase64: wavBuf.toString('base64'),
      }),
    });
    const upBody = await upRes.json();
    assert.equal(upRes.status, 201, JSON.stringify(upBody));
    const refUrl = upBody.voice_audio_url;

    // 2. Dispatch with valid uploaded referenceAudioUrls + ttsVoiceIds
    const okRes = await fetch(`${base}/api/bridge/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'vp_real',
        nodeId: 'vid_1',
        providerId: 'veo-web',
        prompt: '人物站在木桌旁开口说话，自然光。',
        referenceAudioUrls: [refUrl],
        ttsVoiceIds: [{ nodeId: 'char_song', title: '宋知夏', ttsVoiceId: 'zh-CN-XiaoxiaoNeural' }],
      }),
    });
    const okBody = await okRes.json();
    assert.equal(okRes.status, 200, JSON.stringify(okBody));
    assert.equal(okBody.ok, true);
    assert.deepEqual(okBody.referenceAudioUrls, [refUrl]);
    assert.deepEqual(okBody.job.referenceAudioUrls, [refUrl]);
    assert.equal(okBody.ttsVoiceIds.length, 1);
    assert.equal(okBody.job.ttsVoiceIds[0].ttsVoiceId, 'zh-CN-XiaoxiaoNeural');
    assert.equal(okBody.job.voiceDispatch.referenceAudioMeta[0].verification, 'local_file_exists');
    assert.equal(okBody.job.voiceDispatch.referenceAudioMeta[0].exists, true);
    const probedDur = okBody.job.voiceDispatch.referenceAudioMeta[0].durationSec;
    assert.equal(okBody.job.voiceDispatch.referenceAudioMeta[0].durationSource, 'ffprobe');
    assert.ok(probedDur >= 1.8 && probedDur <= 2.2, `expected ~2.0s ffprobe duration, got ${probedDur}`);

    // Verify outbox JSON persisted on disk actually contains referenceAudioUrls + ttsVoiceIds
    const outboxFile = path.join(dataDir, 'projects', 'vp_real', 'bridge', 'outbox', `${okBody.job.jobId}.json`);
    const persisted = JSON.parse(fs.readFileSync(outboxFile, 'utf8'));
    assert.deepEqual(persisted.referenceAudioUrls, [refUrl]);
    assert.deepEqual(persisted.ttsVoiceIds, okBody.job.ttsVoiceIds);
    assert.equal(persisted.voiceDispatch.referenceAudioMeta[0].durationSec, probedDur);

    // 3. Missing uploaded UUID must fail closed with 422 and NOT create an outbox job
    const beforeFiles = fs.readdirSync(path.join(dataDir, 'projects', 'vp_real', 'bridge', 'outbox')).length;
    const missingUrl = '/api/voice-pipeline/reference-audio/vp_real/00000000-0000-0000-0000-000000000000.wav';
    const missRes = await fetch(`${base}/api/bridge/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'vp_real',
        nodeId: 'vid_miss',
        providerId: 'veo-web',
        prompt: '测试缺失参考音。',
        referenceAudioUrls: [missingUrl],
      }),
    });
    const missBody = await missRes.json();
    assert.equal(missRes.status, 422, JSON.stringify(missBody));
    assert.equal(missBody.code, 'VOICE_REFERENCE_AUDIO_NOT_FOUND');
    assert.equal(fs.readdirSync(path.join(dataDir, 'projects', 'vp_real', 'bridge', 'outbox')).length, beforeFiles);

    // 4. Traversal / disallowed local absolute path / unsafe scheme must fail closed
    for (const badUrl of ['../secret.wav', '%2e%2e%2fsecret.wav', '/etc/passwd.wav', 'file:///tmp/evil.wav']) {
      const badRes = await fetch(`${base}/api/bridge/dispatch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectId: 'vp_real',
          nodeId: 'vid_bad',
          providerId: 'veo-web',
          prompt: '越界路径测试。',
          referenceAudioUrls: [badUrl],
        }),
      });
      const badBody = await badRes.json();
      assert.equal(badRes.status, 400, `expected 400 for ${badUrl}: ${JSON.stringify(badBody)}`);
      assert.equal(badBody.code, 'VOICE_REFERENCE_AUDIO_INVALID');
    }

    // 5. Invalid/blank/shell-metachar TTS voice ID must fail closed
    const badVoiceRes = await fetch(`${base}/api/bridge/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'vp_real',
        nodeId: 'vid_bad_voice',
        providerId: 'veo-web',
        prompt: '非法音色 ID 测试。',
        ttsVoiceIds: ['ok_voice', 'evil;whoami'],
      }),
    });
    const badVoiceBody = await badVoiceRes.json();
    assert.equal(badVoiceRes.status, 422, JSON.stringify(badVoiceBody));
    assert.equal(badVoiceBody.code, 'VOICE_TTS_ID_INVALID');

    // 6. Changing ttsVoiceIds changes inputHash (no false deduplication)
    const diffRes = await fetch(`${base}/api/bridge/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'vp_real',
        nodeId: 'vid_1',
        providerId: 'veo-web',
        prompt: '人物站在木桌旁开口说话，自然光。',
        referenceAudioUrls: [refUrl],
        ttsVoiceIds: [{ nodeId: 'char_song', title: '宋知夏', ttsVoiceId: 'zh-CN-YunxiNeural' }],
      }),
    });
    const diffBody = await diffRes.json();
    assert.equal(diffRes.status, 200, JSON.stringify(diffBody));
    assert.notEqual(diffBody.inputHash, okBody.inputHash);
  } finally {
    child.kill('SIGKILL');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('project-relative media audio validation, symlink block, batch dispatch, and backwards compat', () => {
  const dataDir = makeTempDir('reelnode-voice-dispatch-unit-');
  try {
    const mediaDir = path.join(dataDir, 'projects', 'p1', 'media');
    generateRealWav(path.join(mediaDir, 'ref-voice.wav'), 1.5, 660);

    // Backwards compatibility without voice inputs
    const plain = prepareBridgeDispatchPrompt({ kind: 'image', prompt: '空镜。' }, 'nano-banana-3-web', 'png', { dataDir, projectId: 'p1' });
    assert.equal(plain.ok, true);
    assert.deepEqual(plain.referenceAudioUrls, []);
    assert.deepEqual(plain.ttsVoiceIds, []);
    assert.equal(plain.voiceDispatch, null);

    // Valid project-relative media path with real ffprobe duration
    const relOk = dispatchBridgeJob(dataDir, 'p1', {
      nodeId: 'shot_rel',
      providerId: 'veo-web',
      prompt: '对白镜头。',
      referenceAudioUrls: ['media/ref-voice.wav'],
      ttsVoiceIds: ['zh-CN-XiaoxiaoNeural'],
    });
    assert.equal(relOk.ok, true, JSON.stringify(relOk));
    assert.equal(relOk.job.voiceDispatch.referenceAudioMeta[0].verification, 'local_file_exists');
    assert.ok(relOk.job.voiceDispatch.referenceAudioMeta[0].durationSec >= 1.3);

    // Missing project-relative media path blocked
    const relMiss = dispatchBridgeJob(dataDir, 'p1', {
      nodeId: 'shot_miss',
      providerId: 'veo-web',
      prompt: '缺失音频镜头。',
      referenceAudioUrls: ['media/nope.wav'],
    });
    assert.equal(relMiss.ok, false);
    assert.equal(relMiss.code, 'VOICE_REFERENCE_AUDIO_NOT_FOUND');

    // Symlink escape in voice-references blocked
    const outsideWav = path.join(dataDir, 'outside.wav');
    generateRealWav(outsideWav, 1.0, 330);
    const refDir = path.join(dataDir, 'voice-references', 'p1');
    fs.mkdirSync(refDir, { recursive: true });
    const fakeUuid = '11111111-2222-3333-4444-555555555555.wav';
    fs.symlinkSync(outsideWav, path.join(refDir, fakeUuid));
    const symCheck = validateVoiceDispatchInputs(
      { referenceAudioUrls: [`/api/voice-pipeline/reference-audio/p1/${fakeUuid}`] },
      { dataDir, projectId: 'p1' },
    );
    assert.equal(symCheck.ok, false);
    assert.equal(symCheck.code, 'VOICE_REFERENCE_AUDIO_NOT_FOUND');

    // Batch dispatch rejects missing reference audio before dispatching any item
    const batchFail = dispatchBridgeBatch(dataDir, 'p1', [
      { nodeId: 'b1', providerId: 'veo-web', prompt: '第一镜。', referenceAudioUrls: ['media/ref-voice.wav'] },
      { nodeId: 'b2', providerId: 'veo-web', prompt: '第二镜。', referenceAudioUrls: ['media/missing.wav'] },
    ]);
    assert.equal(batchFail.ok, false);
    assert.equal(batchFail.code, 'VOICE_REFERENCE_AUDIO_NOT_FOUND');
    assert.equal(batchFail.dispatchedCount, 1); // first valid succeeded, second halted explicitly
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('real TTS engine probe & fail-closed synthesizeVoiceTts (never fakes success)', async () => {
  const dataDir = makeTempDir('reelnode-voice-tts-');
  try {
    // Explicit missing engine MUST fail with TTS_ENGINE_UNAVAILABLE
    const explicitMissing = await synthesizeVoiceTts(
      dataDir,
      'p_tts',
      { text: '你好世界。', ttsVoiceId: 'zh-CN-XiaoxiaoNeural' },
      { engine: 'edge-tts', edgeTtsBin: 'nonexistent-edge-tts-binary-xyz', pythonBin: 'nonexistent-python-xyz' },
    );
    assert.equal(explicitMissing.ok, false);
    assert.equal(explicitMissing.status, 503);
    assert.equal(explicitMissing.code, 'TTS_ENGINE_UNAVAILABLE');
    assert.equal(explicitMissing.engine, null);

    // Input validation runs before engine execution
    const emptyText = await synthesizeVoiceTts(dataDir, 'p_tts', { text: '   ' });
    assert.equal(emptyText.ok, false);
    assert.equal(emptyText.code, 'TTS_TEXT_EMPTY');

    const badVoice = await synthesizeVoiceTts(dataDir, 'p_tts', { text: '你好', ttsVoiceId: '--inject' });
    assert.equal(badVoice.ok, false);
    assert.equal(badVoice.code, 'VOICE_TTS_ID_INVALID');

    const badRate = await synthesizeVoiceTts(dataDir, 'p_tts', { text: '你好', rate: 'fast' });
    assert.equal(badRate.ok, false);
    assert.equal(badRate.code, 'TTS_PARAM_INVALID');

    const missingRef = await synthesizeVoiceTts(dataDir, 'p_tts', {
      text: '你好',
      referenceAudioUrls: ['/api/voice-pipeline/reference-audio/p_tts/00000000-0000-0000-0000-000000000000.wav'],
    });
    assert.equal(missingRef.ok, false);
    assert.equal(missingRef.code, 'VOICE_REFERENCE_AUDIO_NOT_FOUND');

    // Auto probe with empty env & no remote API: either a real local TTS binary exists
    // (run real synthesis + ffprobe check) OR it must explicitly return TTS_ENGINE_UNAVAILABLE.
    const probe = detectTtsEngine({}, { allowRemote: false });
    const autoRes = await synthesizeVoiceTts(
      dataDir,
      'p_tts',
      { text: 'Hello ReelNode.', shotId: 'SH_TTS', persist: true },
      { env: {}, allowRemote: false },
    );
    if (!probe.available) {
      assert.equal(autoRes.ok, false);
      assert.equal(autoRes.status, 503);
      assert.equal(autoRes.code, 'TTS_ENGINE_UNAVAILABLE');
      assert.ok(Array.isArray(autoRes.probed) && autoRes.probed.length > 0);
      const refDir = path.join(dataDir, 'voice-references', 'p_tts');
      const files = fs.existsSync(refDir) ? fs.readdirSync(refDir) : [];
      assert.equal(files.length, 0, 'no fake audio file may be created when engine is unavailable');
    } else {
      assert.equal(autoRes.ok, true, JSON.stringify(autoRes));
      assert.equal(autoRes.engine, probe.engine);
      assert.equal(autoRes.durationSource, 'ffprobe');
      assert.ok(autoRes.durationSec > 0);
      assert.ok(fs.existsSync(autoRes.audioPath));
      const state = loadVoicePipelineState(dataDir, 'p_tts');
      const shot = state.shots.find((s) => s.shotId === 'SH_TTS');
      assert.ok(shot);
      assert.equal(shot.voiceDurationSec, autoRes.durationSec);
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('real ffprobe duration backfill for persisted voice pipeline shots', async () => {
  const dataDir = makeTempDir('reelnode-voice-ffprobe-');
  try {
    const wav1 = generateRealWav(path.join(dataDir, 's1.wav'), 1.5, 440);
    const wav2 = generateRealWav(path.join(dataDir, 's2.wav'), 2.75, 550);
    const up1 = saveVoiceReferenceAudio(dataDir, 'p_bf', { filename: 's1.wav', contentBase64: wav1.toString('base64') });
    const up2 = saveVoiceReferenceAudio(dataDir, 'p_bf', { filename: 's2.wav', contentBase64: wav2.toString('base64') });
    assert.equal(up1.ok, true);
    assert.equal(up2.ok, true);

    saveVoicePipelineState(dataDir, 'p_bf', {
      characters: [{ id: 'c1', name: '甲', voice_audio_url: up1.voice_audio_url }],
      shots: [
        { shotId: 'SH1', dialogue: '第一句。', speakerId: 'c1', voiceAudioUrl: up1.voice_audio_url, shotDurationSec: 1.6 },
        { shotId: 'SH2', dialogue: '第二句。', speakerId: 'c1', voiceAudioUrl: up2.voice_audio_url, shotDurationSec: 2.8 },
        { shotId: 'SH3', dialogue: '无音频。', speakerId: 'c1' },
      ],
    });

    const bf = await backfillVoiceAudioDurations(dataDir, 'p_bf');
    assert.equal(bf.ok, true);
    assert.equal(bf.updated.length, 2);
    assert.equal(bf.skipped.length, 1);
    assert.equal(bf.skipped[0].shotId, 'SH3');
    assert.equal(bf.skipped[0].reason, 'NO_AUDIO_URL');

    const reloaded = loadVoicePipelineState(dataDir, 'p_bf');
    const s1 = reloaded.shots.find((s) => s.shotId === 'SH1');
    const s2 = reloaded.shots.find((s) => s.shotId === 'SH2');
    assert.ok(Math.abs(s1.voiceDurationSec - 1.5) < 0.15, `expected ~1.5s, got ${s1.voiceDurationSec}`);
    assert.ok(Math.abs(s2.voiceDurationSec - 2.75) < 0.15, `expected ~2.75s, got ${s2.voiceDurationSec}`);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
