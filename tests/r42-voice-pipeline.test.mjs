import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SUPPORTED_AUDIO_FORMATS,
  DUBBING_STATUSES,
  validateVoiceSample,
  normalizeDubbingInstruction,
  formatDubbingPromptText,
  parseInlineVoiceMarkup,
  normalizeShotEmotionMarkup,
  syncEmotionWithHuobao,
  normalizeCharacterVoice,
  normalizeShotVoiceBinding,
  syncVoiceBetweenCanvasAndSpec,
  buildVoiceDubbingQueueTask,
  runVoiceQc,
} from '../src/core/voicePipeline.js';
import { runVoiceQc as episodeQcRunVoiceQc } from '../server/episodeQc.mjs';
import { loadVoicePipelineState, saveVoicePipelineState } from '../server/voicePipeline.mjs';
import { validateEpisodeSpec } from '../server/episodeSpec.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

test('validateVoiceSample validates formats, schemes, duration, and availability', () => {
  const missing = validateVoiceSample({ voiceSampleUrl: '' });
  assert.equal(missing.ok, false);
  assert.equal(missing.availability, 'missing');

  const okWav = validateVoiceSample({
    voiceSampleUrl: 'https://cdn.example.com/linmo.wav',
    voiceSampleLabel: '林默-冷峻低音',
    voiceSampleDurationSec: 5.2,
  });
  assert.equal(okWav.ok, true);
  assert.equal(okWav.availability, 'ready');
  assert.equal(okWav.format, 'wav');
  assert.equal(okWav.errors.length, 0);

  const okData = validateVoiceSample({
    voiceSampleUrl: 'data:audio/mpeg;base64,SUQz',
    voiceSampleLabel: '林默-mp3',
  });
  assert.equal(okData.ok, true);
  assert.equal(okData.format, 'mp3');

  const badScheme = validateVoiceSample({ voiceSampleUrl: 'ftp://example.com/a.wav' });
  assert.equal(badScheme.ok, false);
  assert.equal(badScheme.availability, 'invalid');

  const badFmt = validateVoiceSample({ voiceSampleUrl: 'https://example.com/a.exe' });
  assert.equal(badFmt.ok, false);
  assert.equal(badFmt.availability, 'unsupported_format');

  const shortDur = validateVoiceSample({
    voiceSampleUrl: 'https://example.com/a.ogg',
    voiceSampleLabel: 'short',
    voiceSampleDurationSec: 0.4,
  });
  assert.equal(shortDur.ok, true);
  assert.ok(shortDur.warnings.some((w) => w.includes('较短')));

  const zeroDur = validateVoiceSample({
    voiceSampleUrl: 'https://example.com/a.ogg',
    voiceSampleDurationSec: 0,
  });
  assert.equal(zeroDur.ok, false);
  assert.equal(zeroDur.availability, 'invalid');

  assert.ok(SUPPORTED_AUDIO_FORMATS.includes('wav'));
  assert.ok(SUPPORTED_AUDIO_FORMATS.includes('mp3'));
  assert.ok(DUBBING_STATUSES.includes('approved'));
});

test('dubbing instruction normalization parses structured objects and free-text hints', () => {
  const obj = normalizeDubbingInstruction({
    pace: '较慢',
    pause: '句尾半拍',
    timbre: '冷峻低音',
    breath: '克制',
    emphasis: '证据',
  });
  assert.equal(obj.hasContent, true);
  assert.equal(obj.pace, '较慢');
  assert.equal(formatDubbingPromptText(obj), '语速:较慢 · 停顿:句尾半拍 · 音色:冷峻低音 · 气息:克制 · 重音:证据');

  const parsed = normalizeDubbingInstruction('语速:急促 停顿:逗号短停 音色:清冷女声 气息:微喘 重音:现在');
  assert.equal(parsed.pace, '急促');
  assert.equal(parsed.pause, '逗号短停');
  assert.equal(parsed.timbre, '清冷女声');
  assert.equal(parsed.breath, '微喘');
  assert.equal(parsed.emphasis, '现在');
});

test('inline voice markup and emotion markup coordinate cleanly with huobaoPrompt fields', () => {
  const inline = parseInlineVoiceMarkup('别动，**证据**[[停顿:0.5s]]{{气息:压低}}在我手里。');
  assert.equal(inline.plainText, '别动，证据在我手里。');
  assert.deepEqual(inline.stressWords, ['证据']);
  assert.deepEqual(inline.pauseMarks, ['0.5s']);
  assert.deepEqual(inline.breathCues, ['压低']);

  const em = normalizeShotEmotionMarkup({ emotion: '爆发', intensity: 9, stressWords: ['现在'] }, '就是**现在**[[停顿:0.3s]]');
  assert.equal(em.intensity, 5);
  assert.ok(em.stressWords.includes('现在'));
  assert.ok(em.pauseMarks.includes('0.3s'));

  const originalSegments = [{ start: 0, end: 3, visual: 'rain alley' }];
  const synced = syncEmotionWithHuobao({
    shotId: 'S01',
    dialogue: '别动，**证据**[[停顿:0.5s]]在我手里。',
    bgmPrompt: '低频脉冲悬疑弦乐',
    sfx: '雨声',
    segments: originalSegments,
  }, { emotion: '压抑', intensity: 4 });

  assert.equal(synced.emotionBeat.includes('强度 4/5'), true);
  assert.equal(synced.emotionBeat.includes('压抑'), true);
  assert.equal(synced.bgmPrompt, '低频脉冲悬疑弦乐');
  assert.equal(synced.sfx, '雨声');
  assert.deepEqual(synced.segments, originalSegments);
});

test('syncVoiceBetweenCanvasAndSpec syncs bidirectionally without dropping existing fields', () => {
  const nodes = [
    {
      id: 'char_1',
      type: 'character_card',
      title: '林默',
      data: {
        characterId: 'char_1',
        voiceSampleUrl: 'https://cdn.example.com/linmo.wav',
        voiceSampleLabel: '林默-低音',
        dubbingInstruction: '语速:较慢 · 音色:冷峻',
      },
    },
    {
      id: 'S01',
      type: 'script',
      title: 'S01 开场',
      data: {
        shotId: 'S01',
        speakerId: 'char_1',
        dialogue: '你迟到了。',
      },
    },
  ];
  const spec = {
    projectId: 'p2_demo',
    characters: [{ id: 'char_1', name: '林默' }],
    shots: [
      {
        shotId: 'S01',
        durationSec: 4,
        voiceAudioUrl: 'https://cdn.example.com/s01.wav',
        voiceTakeId: 'take_1',
        voiceStatus: 'approved',
        voiceDurationSec: 3.8,
      },
    ],
  };

  const out = syncVoiceBetweenCanvasAndSpec(nodes, spec);
  assert.equal(out.ok, true);
  assert.equal(out.syncedCharacters, 1);
  assert.equal(out.syncedShots, 1);
  assert.equal(out.episodeSpec.characters[0].voiceSampleUrl, 'https://cdn.example.com/linmo.wav');
  assert.equal(out.episodeSpec.shots[0].boundSampleUrl, 'https://cdn.example.com/linmo.wav');
  assert.equal(out.nodes[1].data.voiceAudioUrl, 'https://cdn.example.com/s01.wav');
  assert.equal(out.nodes[1].data.voiceStatus, 'approved');
  assert.equal(out.nodes[1].data.voiceDurationSec, 3.8);

  const task = buildVoiceDubbingQueueTask(out.episodeSpec.shots[0], out.episodeSpec.characters[0]);
  assert.equal(task.modality, 'audio');
  assert.equal(task.meta.voiceSampleUrl, 'https://cdn.example.com/linmo.wav');
});

test('runVoiceQc catches all rules and computes accurate readiness/pass rates', () => {
  const qc = runVoiceQc({
    characters: [
      {
        characterId: 'c1',
        name: '林默',
        voiceSampleUrl: 'https://cdn.example.com/linmo_a.wav',
        voiceSampleLabel: 'A',
        dubbingInstruction: '语速:较慢',
      },
      {
        characterId: 'c2',
        name: '苏晚',
        voiceSampleUrl: '',
        dubbingInstruction: '',
      },
    ],
    shots: [
      {
        shotId: 'S01',
        title: 'S01',
        speakerId: 'c1',
        dialogue: '站住。',
        durationSec: 4.0,
        voiceAudioUrl: 'https://cdn.example.com/s01.wav',
        voiceStatus: 'approved',
        voiceDurationSec: 3.9,
        boundSampleUrl: 'https://cdn.example.com/linmo_a.wav',
        emotionMarkup: { emotion: '冷峻', intensity: 4 },
      },
      {
        shotId: 'S02',
        title: 'S02',
        speakerId: 'c2',
        dialogue: '你想干什么？',
        durationSec: 3.0,
        voiceAudioUrl: '',
        voiceStatus: 'pending',
      },
      {
        shotId: 'S03',
        title: 'S03',
        speakerId: 'c1',
        dialogue: '把东西交出来！',
        durationSec: 3.0,
        voiceAudioUrl: 'https://cdn.example.com/s03.wav',
        voiceStatus: 'ready',
        voiceDurationSec: 4.5,
        boundSampleUrl: 'https://cdn.example.com/linmo_b.wav',
        emotionMarkup: { emotion: '爆发', intensity: 5 },
      },
    ],
  });

  const codes = new Set(qc.issues.map((i) => i.code));
  assert.equal(qc.ok, false);
  assert.ok(codes.has('VOICE_SAMPLE_MISSING'));
  assert.ok(codes.has('DUBBING_INSTRUCTION_MISSING'));
  assert.ok(codes.has('EMOTION_MARKUP_MISSING'));
  assert.ok(codes.has('SHOT_VOICE_AUDIO_MISSING'));
  assert.ok(codes.has('VOICE_DURATION_MISMATCH'));
  assert.ok(codes.has('VOICE_SAMPLE_INCONSISTENT'));

  assert.equal(qc.summary.totalCharacters, 2);
  assert.equal(qc.summary.charactersWithSample, 1);
  assert.equal(qc.summary.dialogueShots, 3);
  assert.equal(qc.summary.voicedShots, 2);
  assert.equal(qc.summary.approvedShots, 1);
  assert.equal(qc.summary.readinessRate, 0.667);
  assert.equal(episodeQcRunVoiceQc, runVoiceQc);
});

test('server/voicePipeline.mjs persists state and episodeSpec passes through optional P2 fields', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-vp-'));
  try {
    const saved = saveVoicePipelineState(tmpDir, 'proj_p2', {
      characters: [{ characterId: 'c1', name: '林默', voiceSampleUrl: 'https://cdn.example.com/c1.wav', voiceSampleLabel: 'c1', dubbingInstruction: '语速:正常' }],
      shots: [{ shotId: 'S01', title: 'S01', speakerId: 'c1', dialogue: '你好', durationSec: 3, voiceAudioUrl: 'https://cdn.example.com/s01.wav', voiceStatus: 'approved', voiceDurationSec: 2.9, emotionMarkup: { emotion: '平静', intensity: 2 } }],
    });
    assert.equal(saved.qc.ok, true);
    const loaded = loadVoicePipelineState(tmpDir, 'proj_p2');
    assert.equal(loaded.characters.length, 1);
    assert.equal(loaded.shots.length, 1);
    assert.equal(loaded.qc.summary.readinessRate, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const res = validateEpisodeSpec({
    projectId: 'p2_spec_test',
    title: 'P2 Test',
    characters: [{ id: 'c1', name: '林默', voiceId: 'v1' }],
    scenes: [{ id: 'sc1', name: '雨夜巷口' }],
    shots: [
      {
        shotId: 'S01',
        sceneId: 'sc1',
        order: 1,
        speakerId: 'c1',
        dialogue: '你好',
        durationSec: 3,
        voiceAudioUrl: 'https://cdn.example.com/s01.wav',
        voiceTakeId: 'take_1',
        voiceStatus: 'approved',
        voiceDurationSec: 2.8,
        boundSampleUrl: 'https://cdn.example.com/linmo.wav',
        boundSampleLabel: '林默',
        emotionMarkup: { emotion: '平静', intensity: 2 },
      },
    ],
  });
  assert.equal(res.ok, true);
  assert.equal(res.spec.shots[0].voiceAudioUrl, 'https://cdn.example.com/s01.wav');
  assert.equal(res.spec.shots[0].voiceStatus, 'approved');
  assert.equal(res.spec.shots[0].voiceDurationSec, 2.8);
});

test('HTTP API routes and frontend static contract are wired cleanly', () => {
  const html = fs.readFileSync(path.join(REPO_ROOT, 'reelnode-mvp.html'), 'utf8');
  assert.ok(html.includes('canvas/mvp-voice-pipeline.css'));
  assert.ok(html.includes('canvas/mvp-voice-pipeline.js'));
  assert.ok(html.includes('id="btnVoicePipeline"'));
  assert.ok(html.includes('id="voicePipelineModal"'));
  assert.ok(html.includes('id="voicePipelineBody"'));

  const serverSrc = fs.readFileSync(path.join(REPO_ROOT, 'server/index.mjs'), 'utf8');
  assert.ok(serverSrc.includes('/api/voice-pipeline'));
  assert.ok(serverSrc.includes('/api/voice-pipeline/validate-sample'));
  assert.ok(serverSrc.includes('/api/voice-pipeline/sync'));
  assert.ok(serverSrc.includes('/api/voice-pipeline/qc'));

  const js = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-voice-pipeline.js'), 'utf8');
  assert.ok(js.includes('ReelNodeVoicePipeline'));
  assert.ok(js.includes('localStorage'));
  assert.ok(js.includes('VOICE_SAMPLE_INCONSISTENT'));
  assert.ok(js.includes('VOICE_DURATION_MISMATCH'));
});
