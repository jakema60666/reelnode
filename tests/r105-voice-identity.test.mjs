/**
 * ReelNode R105 — voice identity three parts:
 *  1. field sheet bottom strip (waveform anchor + <=8-word English label as
 *     the only in-image text; full Voice Description text-only; wardrobe
 *     reuse without re-rendering the label), production gate blocks missing.
 *  2. long reference audio (voice_audio_url/name upload/preview/unbind).
 *  3. TTS voice ID binding; double-missing (no ref + no ID) warns only.
 * Real server, real HTTP for upload + persistence block.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  normalizeVoiceIdentity,
  validateVoiceIdentity,
  compileVoiceStripPromptLines,
  normalizeCharacterVoice,
  buildVoiceDubbingQueueTask,
  runVoiceQc,
} from '../src/core/voicePipeline.js';
import {
  buildCharacterSheetPrompt,
  assembleOrderedReferencePayload,
  syncReferenceNodesToEpisodeSpec,
} from '../src/core/referenceNodes.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOOPBACK = ['127', '0', '0', '1'].join('.');

const fullChar = {
  id: 'song_zhixia', name: '宋知夏',
  voiceDescription: 'A calm young female voice with a clear northern accent. She speaks at a measured pace, restrained until the accounting turns sharp.',
  voiceDescriptionLabel: 'calm young female, clear northern accent',
  waveformAnchor: 'wave-song-zhixia-v1',
  voice_audio_url: '/api/voice-pipeline/reference-audio/default/123e4567-e89b-12d3-a456-426614174000.wav',
  voice_audio_name: 'song-zhixia-ref.wav',
  voiceId: 'tts_song_001',
};

test('field strip validation: production missing blocks, malformed always errors, wardrobe reuse exempt label', () => {
  const missing = validateVoiceIdentity({ id: 'x', name: 'x' }, { production: true });
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.length >= 3);
  const advisory = validateVoiceIdentity({ id: 'x', name: 'x' }, {});
  assert.equal(advisory.ok, true);
  assert.ok(advisory.warnings.length >= 3);

  const longLabel = validateVoiceIdentity({ ...fullChar, voiceDescriptionLabel: 'one two three four five six seven eight nine' });
  assert.equal(longLabel.ok, false);
  const cnLabel = validateVoiceIdentity({ ...fullChar, voiceDescriptionLabel: '冷静年轻女声' });
  assert.equal(cnLabel.ok, false);
  const oneSentence = validateVoiceIdentity({ ...fullChar, voiceDescription: 'Only one sentence here.' });
  assert.equal(oneSentence.ok, false);

  const wardrobe = validateVoiceIdentity(
    { reuseVoiceFrom: 'song_zhixia', waveformAnchor: 'wave-song-zhixia-v1', voiceId: 'tts_song_001' },
    { production: true },
  );
  assert.equal(wardrobe.ok, true, JSON.stringify(wardrobe.errors));
  assert.equal(validateVoiceIdentity(fullChar, { production: true }).ok, true);
});

test('sheet prompt carries strip, full description stays out of image; wardrobe zero-text', () => {
  const prompt = buildCharacterSheetPrompt({ title: '宋知夏', data: { ...fullChar } });
  assert.match(prompt, /图底横向细节条/);
  assert.match(prompt, /calm young female, clear northern accent/);
  assert.match(prompt, /唯一允许入图的文字/);
  assert.doesNotMatch(prompt, /measured pace/); // full description not rendered

  const wardrobePrompt = buildCharacterSheetPrompt({
    title: '宋知夏·换装', data: { reuseVoiceFrom: 'song_zhixia', waveformAnchor: 'wave-song-zhixia-v1' },
  });
  assert.match(wardrobePrompt, /不重复渲染音色速览标签/);
  assert.match(wardrobePrompt, /全图零文字/);
  assert.equal(compileVoiceStripPromptLines(fullChar).length, 2);
});

test('long reference audio + TTS ID normalize, dispatch payload, QC double-missing warns only', () => {
  const c = normalizeCharacterVoice(fullChar);
  assert.equal(c.voice_audio_name, 'song-zhixia-ref.wav');
  assert.equal(c.ttsVoiceId, 'tts_song_001');
  assert.equal(c.hasReferenceAudio, true);

  const nodes = [
    { id: 'char1', type: 'character_card', title: '宋知夏', data: { ...fullChar } },
    { id: 'vid1', type: 'video', title: '镜1', data: { prompt: '@宋知夏 算账' } },
  ];
  const payload = assembleOrderedReferencePayload(nodes, [{ from: 'char1', to: 'vid1' }], 'vid1');
  assert.deepEqual(payload.referenceAudioUrls, [fullChar.voice_audio_url]);
  assert.equal(payload.ttsVoiceIds[0].ttsVoiceId, 'tts_song_001');

  const task = buildVoiceDubbingQueueTask(
    { shotId: 'SH1', dialogue: '补助归我。', speakerId: 'song_zhixia' }, fullChar,
  );
  assert.equal(task.meta.voice_audio_url, fullChar.voice_audio_url);
  assert.equal(task.meta.ttsVoiceId, 'tts_song_001');
  assert.deepEqual(task.meta.referenceAudioUrls, [fullChar.voice_audio_url]);

  const spec = syncReferenceNodesToEpisodeSpec(nodes, [{ from: 'char1', to: 'vid1' }], null);
  assert.equal(spec.characters[0].voiceDescriptionLabel, fullChar.voiceDescriptionLabel);
  assert.equal(spec.characters[0].voiceId, 'tts_song_001');

  const qcNone = runVoiceQc({ characters: [{ id: 'a', name: '甲' }], shots: [] });
  assert.ok(qcNone.issues.some((i) => i.code === 'VOICE_IDENTITY_UNLOCKED' && i.severity === 'warn'));
  assert.equal(qcNone.ok, true); // warning only, not blocking
  const qcIdOnly = runVoiceQc({ characters: [{ id: 'a', name: '甲', voiceId: 'tts_a' }], shots: [] });
  assert.equal(qcIdOnly.issues.some((i) => i.code === 'VOICE_IDENTITY_UNLOCKED'), false);
  assert.equal(normalizeVoiceIdentity({ ttsVoiceId: 'x1' }).voiceId, 'x1');
});

function startServer(dataDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(REPO_ROOT, 'server/index.mjs')], {
      cwd: REPO_ROOT,
      env: { ...process.env, HOST: LOOPBACK, PORT: '0', DATA_DIR: dataDir, REELNODE_ACCESS_TOKEN: '', REELNODE_CORS_ORIGIN: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`server start timeout: ${out}`)); }, 20000);
    child.stdout.on('data', (d) => {
      out += d;
      const m = out.match(new RegExp(`http://${LOOPBACK.replace(/\./g, '\\.')}:(\\d+)`));
      if (m) { clearTimeout(timer); resolve({ child, base: `http://${LOOPBACK}:${m[1]}` }); }
    });
    child.stderr.on('data', (d) => { out += d; });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`server exited ${code}: ${out}`)); });
  });
}

test('HTTP: reference audio upload/serve/unbind; production spec missing strip 422 not persisted, full strip saved', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r105-'));
  const { child, base } = await startServer(dataDir);
  try {
    const wavPath = path.join(dataDir, 'real-ref.wav');
    execFileSync('ffmpeg', [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.6',
      '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wavPath,
    ]);
    const wav = fs.readFileSync(wavPath);
    const up = await fetch(`${base}/api/voice-pipeline/reference-audio`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'r105', filename: '宋知夏 参考.wav', contentBase64: wav.toString('base64') }),
    });
    const upBody = await up.json();
    assert.equal(up.status, 201, JSON.stringify(upBody));
    assert.match(upBody.voice_audio_url, /^\/api\/voice-pipeline\/reference-audio\/r105\/[a-f0-9-]{36}\.wav$/);
    assert.equal(upBody.voice_audio_name, '宋知夏 参考.wav');

    const served = await fetch(`${base}${upBody.voice_audio_url}`);
    assert.equal(served.status, 200);
    assert.equal((await served.arrayBuffer()).byteLength, wav.length);

    const bad = await fetch(`${base}/api/voice-pipeline/reference-audio`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'r105', filename: 'evil.exe', contentBase64: wav.toString('base64') }),
    });
    assert.equal(bad.status, 400);

    const unbind = await (await fetch(`${base}/api/voice-pipeline/reference-audio`, { method: 'DELETE' })).json();
    assert.deepEqual(unbind, { ok: true, voice_audio_url: null, voice_audio_name: null });
    const stillThere = await fetch(`${base}${upBody.voice_audio_url}`);
    assert.equal(stillThere.status, 200); // unbind keeps file (long semantics)

    const shot = (i) => ({
      shotId: `SH${i}`, sceneId: 'tangwu', order: i, shotSize: '中景', camera: '平视固定',
      action: '宋知夏站在八仙桌边抬眼直视刘长贵，手指攥紧盐纸包又慢慢松开。她目光不躲，嘴角抿住，等对方把话说完。',
      dialogue: '下乡我可以去，补助归我。', durationSec: 4 + (i % 3),
      characters: ['宋知夏'],
      stateIn: '站立门边，右手攥盐纸包', stateOut: '站立桌边，盐纸包已放下',
      gaze: '直视刘长贵眼睛', lighting: '上午窗光左侧入，暖灰约4500K',
      sound: { sfx: '搪瓷缸轻碰桌面', voice: '无' }, dialogueStress: '补助',
    });
    const exitFrame = {
      characters: '宋知夏桌边站立', handPosition: '右手按桌沿', props: '盐纸包在桌面',
      lighting: '上午窗光左侧入', axis: '不越轴', unfinishedAction: '无',
    };
    const BLOCKING = {
      sceneId: 'tangwu',
      coordinateSystem: { origin: '八仙桌中心', anchors: [{ id: 'table', name: '八仙桌', x: 0, z: 0 }], entrances: [{ id: 'door', name: '堂屋门', x: -2.5, z: 2 }] },
      camera: { id: 'cam_main', name: '主机位', x: 0, z: 6, yawDeg: 180, fovDeg: 45 },
      placements: [
        { characterId: 'song_zhixia', name: '宋知夏', x: -1.5, z: 1, facingDeg: 90, anchorId: 'table', anchorSide: 'left', along: 0.3, posture: 'stand', task: '攥盐纸包' },
      ],
      axis: {},
    };
        const mkSpec = (projectId, characters) => ({
      version: '1.0', projectId, entryKind: 'storyboard', title: '声纹', aspectRatio: '9:16',
      characters, scenes: [{ id: 'tangwu', name: '刘家堂屋', blocking: BLOCKING }],
      shots: Array.from({ length: 12 }, (_, i) => shot(i + 1)),
      segments: [0, 1, 2, 3].map((k) => ({
        segmentId: `SEG${k + 1}`, shotIds: [1, 2, 3].map((n) => `SH${k * 3 + n}`),
        lighting: '上午窗光左侧入，暖灰约4500K', exitFrame,
      })),
    });

    const thinRes = await fetch(`${base}/api/episode-spec`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'r105thin', spec: mkSpec('r105thin', [{ id: 'song_zhixia', name: '宋知夏' }]) }),
    });
    const thinBody = await thinRes.json();
    assert.equal(thinRes.status, 422, JSON.stringify(thinBody).slice(0, 500));
    assert.equal(thinBody.code, 'VOICE_STRIP_GATE_BLOCKED');
    const getThin = await (await fetch(`${base}/api/episode-spec?projectId=r105thin`)).json();
    assert.equal(getThin.exists, false);

    const okRes = await fetch(`${base}/api/episode-spec`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'r105ok', spec: mkSpec('r105ok', [{ ...fullChar, voice_audio_url: upBody.voice_audio_url }]) }),
    });
    const okBody = await okRes.json();
    assert.equal(okRes.status, 200, JSON.stringify(okBody).slice(0, 600));
    const savedChar = okBody.spec.characters[0];
    assert.equal(savedChar.voiceDescriptionLabel, fullChar.voiceDescriptionLabel);
    assert.equal(savedChar.waveformAnchor, fullChar.waveformAnchor);
    assert.equal(savedChar.voice_audio_url, upBody.voice_audio_url);
    assert.equal(savedChar.ttsVoiceId, 'tts_song_001');
  } finally {
    child.kill('SIGKILL');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
