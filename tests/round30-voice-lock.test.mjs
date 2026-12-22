import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import {
  VALID_VOICE_MODES,
  validateEpisodeSpec,
  parseScriptToEpisodeSpec,
  diffEpisodeSpecs,
} from '../server/episodeSpec.mjs';
import {
  buildEpisodeStitchArgs,
  renderEpisodeMp4,
  resolveSafeProjectInput,
} from '../server/episodeRenderer.mjs';

function isFfmpegAvailable() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function makeTinyMp4(outPath, color = 'blue', durationSec = 0.6, size = '160x120', withAudio = false) {
  const args = [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${size}:d=${durationSec}:r=15`,
  ];
  if (withAudio) {
    args.push('-f', 'lavfi', '-i', `sine=frequency=330:duration=${durationSec}`);
  }
  args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p');
  if (withAudio) {
    args.push('-c:a', 'aac', '-ac', '2', '-shortest');
  }
  args.push('-movflags', '+faststart', '-y', outPath);
  execFileSync('ffmpeg', args, { stdio: 'ignore' });
}

function makeTinyWav(outPath, frequency = 440, durationSec = 1.5, channels = 1) {
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `sine=frequency=${frequency}:duration=${durationSec}`,
    '-ar', '44100', '-ac', String(channels),
    '-y', outPath,
  ], { stdio: 'ignore' });
}

function probeStreams(filePath) {
  const raw = execFileSync('ffprobe', [
    '-v', 'error',
    '-show_entries', 'stream=codec_type,codec_name,channels:format=duration',
    '-of', 'json',
    filePath,
  ], { encoding: 'utf-8' });
  return JSON.parse(raw);
}

function makeBaseSpec(overrides = {}) {
  return {
    version: '1.0',
    projectId: 'ep30-voice-lock',
    entryKind: 'script',
    title: 'Voice Lock Test',
    aspectRatio: '9:16',
    characters: [
      {
        id: 'char_linxue',
        name: '林雪',
        stage: 'base',
        visualSummary: 'raincoat',
        voiceId: 'v_linxue',
        refAudioPath: 'assets/voices/linxue_dry.wav',
        voiceMode: 'native',
      },
      {
        id: 'char_chenmo',
        name: '陈默',
        stage: 'base',
        visualSummary: 'black jacket',
        voiceId: 'v_chenmo',
        refAudioPath: 'assets/voices/chenmo_dry.wav',
        voiceMode: 'native',
      },
    ],
    scenes: [
      { id: 'scene_alley', name: 'Rain Alley', stage: 'base', lighting: 'neon', timeOfDay: 'night' },
    ],
    voiceMap: {
      char_linxue: 'v_linxue',
      char_chenmo: {
        voiceId: 'v_chenmo',
        refAudioPath: 'assets/voices/chenmo_dry.wav',
        voiceMode: 'native',
      },
    },
    shots: [
      {
        shotId: 'shot_001',
        sceneId: 'scene_alley',
        order: 1,
        visualPrompt: 'Linxue stands in the rain',
        camera: 'MCU',
        dialogue: '你终于来了',
        speakerId: 'char_linxue',
        durationSec: 3,
        characterRefs: ['char_linxue'],
        sceneRef: 'scene_alley',
      },
      {
        shotId: 'shot_002',
        sceneId: 'scene_alley',
        order: 2,
        visualPrompt: 'Chenmo holds an umbrella',
        camera: 'MCU',
        dialogue: '雨太大了',
        speakerId: 'char_chenmo',
        durationSec: 3,
        characterRefs: ['char_chenmo'],
        sceneRef: 'scene_alley',
      },
    ],
    ...overrides,
  };
}

test('validateEpisodeSpec accepts valid voiceMode values and rejects invalid ones', () => {
  assert.deepEqual(VALID_VOICE_MODES, ['native', 'vc_convert', 'tts_lipsync']);

  for (const mode of VALID_VOICE_MODES) {
    const res = validateEpisodeSpec(makeBaseSpec({
      characters: [
        { id: 'char_linxue', name: '林雪', voiceId: 'v1', refAudioPath: 'a.wav', voiceMode: mode },
      ],
      voiceMap: {
        char_linxue: { voiceId: 'v1', refAudioPath: 'a.wav', voiceMode: mode },
      },
    }));
    assert.equal(res.ok, true, `expected mode ${mode} to be valid`);
    assert.equal(res.spec.characters[0].voiceMode, mode);
    assert.equal(res.spec.characters[0].refAudioPath, 'a.wav');
    assert.equal(res.spec.voiceMap.char_linxue.voiceMode, mode);
    assert.equal(res.spec.voiceMap.char_linxue.refAudioPath, 'a.wav');
  }

  const badChar = validateEpisodeSpec(makeBaseSpec({
    characters: [
      { id: 'char_linxue', name: '林雪', voiceMode: 'robot_clone' },
    ],
  }));
  assert.equal(badChar.ok, false);
  assert.ok(badChar.errors.some((e) => e.includes('characters[0].voiceMode')));

  const badVm = validateEpisodeSpec(makeBaseSpec({
    voiceMap: {
      char_linxue: { voiceId: 'v1', voiceMode: 'invalid_mode' },
    },
  }));
  assert.equal(badVm.ok, false);
  assert.ok(badVm.errors.some((e) => e.includes('voiceMap["char_linxue"].voiceMode')));
});

test('parseScriptToEpisodeSpec initializes default refAudioPath and native voiceMode', () => {
  const parsed = parseScriptToEpisodeSpec('INT. ALLEY - NIGHT\n林雪：别走。');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.spec.characters.length, 1);
  assert.equal(parsed.spec.characters[0].refAudioPath, '');
  assert.equal(parsed.spec.characters[0].voiceMode, 'native');
});

test('diffEpisodeSpecs scopes refAudioPath and voiceMode changes strictly to speaker audio targets', () => {
  const base = validateEpisodeSpec(makeBaseSpec()).spec;

  // 1. Change refAudioPath on char_linxue -> only audio + lipsync for shot_001
  const nextRef = structuredClone(base);
  nextRef.characters[0].refAudioPath = 'assets/voices/linxue_dry_v2.wav';
  const refDiff = diffEpisodeSpecs(base, nextRef);
  assert.equal(refDiff.impact, 'partial');
  assert.deepEqual(refDiff.unchangedShots, ['shot_002']);
  assert.equal(refDiff.staleTargets.length, 1);
  assert.equal(refDiff.staleTargets[0].shotId, 'shot_001');
  assert.deepEqual(refDiff.staleTargets[0].targets.sort(), ['audio', 'lipsync']);
  assert.ok(!refDiff.staleTargets[0].targets.includes('image'));
  assert.ok(!refDiff.staleTargets[0].targets.includes('video'));

  // 2. Change voiceMode to vc_convert on char_chenmo -> only audio + lipsync for shot_002
  const nextVc = structuredClone(base);
  nextVc.characters[1].voiceMode = 'vc_convert';
  const vcDiff = diffEpisodeSpecs(base, nextVc);
  assert.equal(vcDiff.impact, 'partial');
  assert.deepEqual(vcDiff.unchangedShots, ['shot_001']);
  assert.equal(vcDiff.staleTargets.length, 1);
  assert.equal(vcDiff.staleTargets[0].shotId, 'shot_002');
  assert.deepEqual(vcDiff.staleTargets[0].targets.sort(), ['audio', 'lipsync']);

  // 3. Change voiceMode to tts_lipsync via voiceMap -> audio + captions + lipsync for shot_002
  const nextTts = structuredClone(base);
  nextTts.voiceMap.char_chenmo.voiceMode = 'tts_lipsync';
  const ttsDiff = diffEpisodeSpecs(base, nextTts);
  assert.equal(ttsDiff.impact, 'partial');
  assert.deepEqual(ttsDiff.unchangedShots, ['shot_001']);
  assert.equal(ttsDiff.staleTargets.length, 1);
  assert.equal(ttsDiff.staleTargets[0].shotId, 'shot_002');
  assert.deepEqual(ttsDiff.staleTargets[0].targets.sort(), ['audio', 'captions', 'lipsync']);
});

test('buildEpisodeStitchArgs clamps stem volumes and generates stereo amix graph', () => {
  const plan = buildEpisodeStitchArgs({
    clips: ['/tmp/a.mp4', '/tmp/b.mp4'],
    outputPath: '/tmp/out.mp4',
    dialogueStemPath: '/tmp/dialogue.wav',
    dialogueVolume: 9.9,
    ambienceStemPath: '/tmp/ambience.wav',
    ambienceVolume: -1.5,
    bgmPath: '/tmp/bgm.wav',
    bgmVolume: 0.25,
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.hasAudio, true);
  const fc = plan.args[plan.args.indexOf('-filter_complex') + 1];
  assert.ok(fc.includes('volume=2.000[dstem]'), `expected clamped dialogue volume in ${fc}`);
  assert.ok(fc.includes('volume=0.000[astem]'), `expected clamped ambience volume in ${fc}`);
  assert.ok(fc.includes('volume=0.250[bgm]'), `expected bgm volume in ${fc}`);
  assert.ok(fc.includes('amix=inputs=3:duration=longest:dropout_transition=2[aout]'));
  const acIdx = plan.args.indexOf('-ac');
  assert.ok(acIdx >= 0 && plan.args[acIdx + 1] === '2');
});

test('resolveSafeProjectInput and renderEpisodeMp4 block traversal and 0-byte stems', async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r30-sec-'));
  const projectDir = path.join(tmpData, 'projects', 'secproj');
  const clipsDir = path.join(projectDir, 'clips');
  const audioDir = path.join(projectDir, 'audio');
  fs.mkdirSync(clipsDir, { recursive: true });
  fs.mkdirSync(audioDir, { recursive: true });

  const outsidePath = path.join(tmpData, 'outside.wav');
  fs.writeFileSync(outsidePath, Buffer.from('not-empty'));
  const zeroStem = path.join(audioDir, 'empty.wav');
  fs.writeFileSync(zeroStem, Buffer.alloc(0));
  const clipA = path.join(clipsDir, 'a.mp4');
  fs.writeFileSync(clipA, Buffer.from('fake-nonempty'));

  const trav = resolveSafeProjectInput(tmpData, 'secproj', '../../outside.wav');
  assert.equal(trav.ok, false);
  assert.equal(trav.error, 'PATH_TRAVERSAL_BLOCKED');

  const emptyCheck = resolveSafeProjectInput(tmpData, 'secproj', 'audio/empty.wav');
  assert.equal(emptyCheck.ok, false);
  assert.equal(emptyCheck.error, 'INPUT_FILE_EMPTY');

  const renderTrav = await renderEpisodeMp4(tmpData, 'secproj', {
    clips: ['clips/a.mp4'],
    dialogueStemPath: '../../outside.wav',
    outputName: 'blocked',
  });
  assert.equal(renderTrav.ok, false);
  assert.equal(renderTrav.error, 'PATH_TRAVERSAL_BLOCKED');

  const renderZero = await renderEpisodeMp4(tmpData, 'secproj', {
    clips: ['clips/a.mp4'],
    ambienceStemPath: 'audio/empty.wav',
    outputName: 'empty_stem',
  });
  assert.equal(renderZero.ok, false);
  assert.equal(renderZero.error, 'INPUT_FILE_EMPTY');

  fs.rmSync(tmpData, { recursive: true, force: true });
});

test('renderEpisodeMp4 stitches 2 clips with dialogue + ambience + bgm stems into h264 + stereo AAC MP4', {
  skip: !isFfmpegAvailable(),
}, async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r30-mix-'));
  const projectDir = path.join(tmpData, 'projects', 'mixproj');
  const clipsDir = path.join(projectDir, 'clips');
  const audioDir = path.join(projectDir, 'audio');
  fs.mkdirSync(clipsDir, { recursive: true });
  fs.mkdirSync(audioDir, { recursive: true });

  makeTinyMp4(path.join(clipsDir, 'c1.mp4'), 'red', 0.6, '160x120', true);
  makeTinyMp4(path.join(clipsDir, 'c2.mp4'), 'blue', 0.6, '160x120', false);
  makeTinyWav(path.join(audioDir, 'dialogue.wav'), 520, 1.5, 1);
  makeTinyWav(path.join(audioDir, 'ambience.wav'), 180, 2.0, 2);
  makeTinyWav(path.join(audioDir, 'bgm.wav'), 300, 2.0, 2);

  const result = await renderEpisodeMp4(tmpData, 'mixproj', {
    clips: ['clips/c1.mp4', 'clips/c2.mp4'],
    dialogueStemPath: 'audio/dialogue.wav',
    dialogueVolume: 1.0,
    ambienceStemPath: 'audio/ambience.wav',
    ambienceVolume: 0.6,
    bgmPath: 'audio/bgm.wav',
    bgmVolume: 0.25,
    aspectRatio: '9:16',
    width: 180,
    height: 320,
    fps: 15,
    outputName: 'ep30_stems',
  });

  assert.equal(result.ok, true, `render failed: ${JSON.stringify(result)}`);
  assert.equal(result.hasAudio, true);
  assert.ok(result.bytes > 0);

  const info = probeStreams(result.outputPath);
  const videoStream = info.streams.find((s) => s.codec_type === 'video');
  const audioStream = info.streams.find((s) => s.codec_type === 'audio');
  assert.ok(videoStream, 'expected video stream');
  assert.equal(videoStream.codec_name, 'h264');
  assert.ok(audioStream, 'expected audio stream');
  assert.equal(audioStream.codec_name, 'aac');
  assert.equal(audioStream.channels, 2);

  fs.rmSync(tmpData, { recursive: true, force: true });
});

test('renderEpisodeMp4 preserves full video and audio duration with soft SRT and short dialogue stem', {
  skip: !isFfmpegAvailable(),
}, async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r30-dur-'));
  const projectDir = path.join(tmpData, 'projects', 'durproj');
  const clipsDir = path.join(projectDir, 'clips');
  const audioDir = path.join(projectDir, 'audio');
  const subsDir = path.join(projectDir, 'subs');
  fs.mkdirSync(clipsDir, { recursive: true });
  fs.mkdirSync(audioDir, { recursive: true });
  fs.mkdirSync(subsDir, { recursive: true });

  makeTinyMp4(path.join(clipsDir, 'c1.mp4'), 'navy', 1.5, '160x120', false);
  makeTinyMp4(path.join(clipsDir, 'c2.mp4'), 'darkred', 2.0, '160x120', true);
  makeTinyWav(path.join(audioDir, 'dialogue_full.wav'), 660, 3.5, 1);
  makeTinyWav(path.join(audioDir, 'dialogue_short.wav'), 660, 1.0, 1);
  makeTinyWav(path.join(audioDir, 'ambience.wav'), 180, 4.0, 2);
  makeTinyWav(path.join(audioDir, 'bgm.wav'), 260, 5.0, 2);
  fs.writeFileSync(
    path.join(subsDir, 'ep30.srt'),
    '1\n00:00:00,200 --> 00:00:01,400\n你终于来了。\n\n2\n00:00:01,600 --> 00:00:03,200\n走吧。\n',
    'utf-8'
  );

  // Case 1: full stems + soft SRT should NOT truncate below ~3.5s
  const r1 = await renderEpisodeMp4(tmpData, 'durproj', {
    clips: ['clips/c1.mp4', 'clips/c2.mp4'],
    dialogueStemPath: 'audio/dialogue_full.wav',
    ambienceStemPath: 'audio/ambience.wav',
    bgmPath: 'audio/bgm.wav',
    subtitlePath: 'subs/ep30.srt',
    subtitleMode: 'soft',
    aspectRatio: '9:16',
    width: 180,
    height: 320,
    fps: 24,
    outputName: 'case1_soft',
  });
  assert.equal(r1.ok, true, JSON.stringify(r1));
  const p1 = probeStreams(r1.outputPath);
  const v1 = p1.streams.find((x) => x.codec_type === 'video');
  const a1 = p1.streams.find((x) => x.codec_type === 'audio');
  const s1 = p1.streams.find((x) => x.codec_type === 'subtitle');
  assert.ok(v1 && Number(p1.format.duration) >= 3.3, `expected >=3.3s format duration, got ${p1.format.duration}`);
  assert.ok(a1 && a1.codec_name === 'aac' && a1.channels === 2);
  assert.ok(s1 && s1.codec_name === 'mov_text');

  // Case 3: short 1.0s dialogue stem should NOT cut ambience/BGM dead at 1.0s
  const r3 = await renderEpisodeMp4(tmpData, 'durproj', {
    clips: ['clips/c1.mp4', 'clips/c2.mp4'],
    dialogueStemPath: 'audio/dialogue_short.wav',
    ambienceStemPath: 'audio/ambience.wav',
    bgmPath: 'audio/bgm.wav',
    aspectRatio: '9:16',
    width: 180,
    height: 320,
    fps: 24,
    outputName: 'case3_short',
  });
  assert.equal(r3.ok, true, JSON.stringify(r3));
  const p3 = probeStreams(r3.outputPath);
  const a3 = p3.streams.find((x) => x.codec_type === 'audio');
  assert.ok(a3 && Number(p3.format.duration) >= 3.3 && Number(p3.format.duration) <= 3.7, `expected ~3.5s duration, got ${p3.format.duration}`);

  fs.rmSync(tmpData, { recursive: true, force: true });
});

test('MCP schemas expose stem pass-through parameters for render_episode_mp4 and render_plan_preview', () => {
  const mcpSrc = fs.readFileSync(new URL('../server/mcp.mjs', import.meta.url), 'utf-8');
  for (const field of ['dialogueStemPath', 'dialogueVolume', 'ambienceStemPath', 'ambienceVolume']) {
    const count = (mcpSrc.match(new RegExp(`\\b${field}\\b`, 'g')) || []).length;
    assert.ok(count >= 2, `expected ${field} in both render_episode_mp4 and render_plan_preview schemas, got ${count}`);
  }
});
