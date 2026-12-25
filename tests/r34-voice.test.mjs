import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VOICE_PERFORMANCE_FIELDS,
  validateEpisodeSpec,
  parseVoiceCueText,
  parseScriptToEpisodeSpec,
  formatVoicePerformancePrompt,
  diffEpisodeSpecs,
} from '../server/episodeSpec.mjs';

function makeBaseSpec(overrides = {}) {
  return {
    version: '1.0',
    projectId: 'ep34_voice',
    entryKind: 'script',
    title: 'Voice Performance Spec',
    aspectRatio: '9:16',
    characters: [
      {
        id: 'lin',
        name: '林小雨',
        stage: 'base',
        visualSummary: 'black trench coat',
        voiceId: 'zh_f_01',
        defaultStyle: { tone: 'calm', pacing: 'normal' },
      },
      {
        id: 'chen',
        name: '陈默',
        stage: 'base',
        visualSummary: 'dark hoodie',
        voiceId: 'zh_m_01',
        defaultStyle: 'low steady baritone',
      },
    ],
    scenes: [
      { id: 'rooftop', name: '天台夜景', stage: 'base', lighting: 'neon rain', timeOfDay: 'night' },
    ],
    voiceMap: {
      lin: 'zh_f_01',
      chen: 'zh_m_01',
    },
    shots: [
      {
        shotId: 'shot_001',
        sceneId: 'rooftop',
        order: 1,
        visualPrompt: 'Lin stands by the wet railing under neon signs',
        camera: 'MCU',
        dialogue: '你真的不走了？',
        speakerId: 'lin',
        durationSec: 4,
        characterRefs: ['lin'],
        sceneRef: 'rooftop',
      },
      {
        shotId: 'shot_002',
        sceneId: 'rooftop',
        order: 2,
        visualPrompt: 'Chen looks down at the rain',
        camera: 'MCU',
        dialogue: '来不及了。',
        speakerId: 'chen',
        durationSec: 3.5,
        characterRefs: ['chen'],
        sceneRef: 'rooftop',
      },
    ],
    ...overrides,
  };
}

test('validateEpisodeSpec supports voicePerformance, structured dialogue, flat fields, defaultStyle, and rejects invalid schemas', () => {
  assert.ok(VOICE_PERFORMANCE_FIELDS.includes('emotion'));
  assert.ok(VOICE_PERFORMANCE_FIELDS.includes('delivery'));
  assert.ok(VOICE_PERFORMANCE_FIELDS.includes('volume'));
  assert.ok(VOICE_PERFORMANCE_FIELDS.includes('pause'));
  assert.ok(VOICE_PERFORMANCE_FIELDS.includes('pauseMs'));

  // Structured dialogue + flat + nested precedence (voicePerformance > flat > dialogue)
  const spec = makeBaseSpec({
    shots: [
      {
        shotId: 'shot_001',
        sceneId: 'rooftop',
        order: 1,
        visualPrompt: 'Lin whispers in rain',
        camera: 'MCU',
        dialogue: {
          text: '别回头。',
          emotion: 'anxious',
          delivery: 'whisper',
          volume: 'soft',
          pause: '0.5s',
          voiceId: 'zh_f_alt1',
        },
        emotion: 'sad',
        volume: 'whisper',
        voicePerformance: {
          emotion: 'angry',
          pacing: 'slow',
          intensity: 0.8,
          tone: 'cold',
          pauseMs: 600,
          notes: '压低嗓子',
        },
        speakerId: 'lin',
        durationSec: 4,
        characterRefs: ['lin'],
        sceneRef: 'rooftop',
      },
    ],
  });

  const okRes = validateEpisodeSpec(spec);
  assert.equal(okRes.ok, true, (okRes.errors || []).join('; '));
  assert.equal(okRes.warnings.length, 0);
  const sh = okRes.spec.shots[0];
  assert.equal(sh.dialogue, '别回头。');
  assert.equal(sh.voiceId, 'zh_f_alt1');
  assert.equal(sh.voicePerformance.emotion, 'angry');
  assert.equal(sh.voicePerformance.delivery, 'whisper');
  assert.equal(sh.voicePerformance.pacing, 'slow');
  assert.equal(sh.voicePerformance.volume, 'whisper');
  assert.equal(sh.voicePerformance.intensity, 0.8);
  assert.equal(sh.voicePerformance.tone, 'cold');
  assert.equal(sh.voicePerformance.pauseMs, 600);
  assert.equal(sh.voicePerformance.notes, '压低嗓子');
  assert.deepEqual(okRes.spec.characters[0].defaultStyle.tone, 'calm');
  assert.equal(okRes.spec.characters[1].defaultStyle, 'low steady baritone');

  // Invalid schema cases
  const bad = validateEpisodeSpec(makeBaseSpec({
    characters: [{ id: 'lin', name: '林小雨', defaultStyle: 123 }],
    shots: [
      {
        shotId: 'shot_001',
        sceneId: 'rooftop',
        order: 1,
        dialogue: { text: 999, emotion: ['sad'] },
        voicePerformance: {
          pauseMs: -50,
          intensity: 99,
          volume: true,
        },
        durationSec: 4,
      },
    ],
  }));
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes('characters[0].defaultStyle')));
  assert.ok(bad.errors.some((e) => e.includes('dialogue.text')));
  assert.ok(bad.errors.some((e) => e.includes('dialogue.emotion')));
  assert.ok(bad.errors.some((e) => e.includes('voicePerformance.pauseMs')));
  assert.ok(bad.errors.some((e) => e.includes('voicePerformance.intensity')));
  assert.ok(bad.errors.some((e) => e.includes('voicePerformance.volume')));

  const badVpType = validateEpisodeSpec(makeBaseSpec({
    shots: [{ shotId: 'shot_001', sceneId: 'rooftop', voicePerformance: 'loud', durationSec: 3 }],
  }));
  assert.equal(badVpType.ok, false);
  assert.ok(badVpType.errors.some((e) => e.includes('voicePerformance must be an object')));
});

test('validateEpisodeSpec keeps legacy string dialogue compatible and emits non-blocking missing warnings', () => {
  // Legacy spec with voiceId and no voicePerformance -> zero warnings
  const legacy = makeBaseSpec();
  const legacyRes = validateEpisodeSpec(legacy);
  assert.equal(legacyRes.ok, true);
  assert.equal(legacyRes.warnings.length, 0);
  assert.equal(legacyRes.spec.shots[0].voicePerformance, null);
  assert.equal(legacyRes.spec.shots[0].voiceId, '');

  // Opt-in strict check warns on legacy shots missing voice performance fields
  const strictRes = validateEpisodeSpec(legacy, { requireVoicePerformance: true });
  assert.equal(strictRes.ok, true);
  const perfWarnings = strictRes.warnings.filter((w) => w.code === 'VOICE_PERFORMANCE_MISSING');
  assert.equal(perfWarnings.length, 2);
  assert.ok(perfWarnings[0].missingFields.includes('emotion'));
  assert.ok(perfWarnings[0].missingFields.includes('volume'));
  assert.ok(perfWarnings[0].missingFields.includes('pause'));
  // lin has defaultStyle { tone: 'calm', pacing: 'normal' } so delivery is satisfied
  assert.ok(!perfWarnings[0].missingFields.includes('delivery'));

  // Explicit partial voicePerformance warns without failing validation
  const partial = makeBaseSpec({
    shots: [
      {
        shotId: 'shot_001',
        sceneId: 'rooftop',
        order: 1,
        dialogue: '你先走',
        speakerId: 'lin',
        voicePerformance: { emotion: 'sad' },
        durationSec: 3,
      },
    ],
  });
  const partialRes = validateEpisodeSpec(partial);
  assert.equal(partialRes.ok, true);
  const partialWarn = partialRes.warnings.find((w) => w.code === 'VOICE_PERFORMANCE_MISSING');
  assert.ok(partialWarn);
  assert.deepEqual(partialWarn.missingFields, ['volume', 'pause']);

  // Missing voiceId across shot, voiceMap, and character emits VOICE_ID_MISSING
  const noVoice = makeBaseSpec({
    characters: [{ id: 'anon', name: '路人', voiceId: '' }],
    voiceMap: {},
    shots: [
      {
        shotId: 'shot_001',
        sceneId: 'rooftop',
        order: 1,
        dialogue: '有人吗？',
        speakerId: 'anon',
        durationSec: 3,
      },
    ],
  });
  const noVoiceRes = validateEpisodeSpec(noVoice);
  assert.equal(noVoiceRes.ok, true);
  assert.ok(noVoiceRes.warnings.some((w) => w.code === 'VOICE_ID_MISSING' && w.shotId === 'shot_001'));
});

test('parseScriptToEpisodeSpec extracts parenthetical performance cues without leaking into visualPrompt or dialogue', () => {
  const cueParsed = parseVoiceCueText('（愤怒、耳语、语速慢、强烈、冷漠、停顿0.8秒、尾音颤抖）');
  assert.equal(cueParsed.matched, true);
  assert.equal(cueParsed.voicePerformance.emotion, '愤怒');
  assert.equal(cueParsed.voicePerformance.volume, 'whisper');
  assert.equal(cueParsed.voicePerformance.pacing, '语速慢');
  assert.equal(cueParsed.voicePerformance.intensity, 'high');
  assert.equal(cueParsed.voicePerformance.tone, '冷漠');
  assert.equal(cueParsed.voicePerformance.pauseMs, 800);
  assert.match(cueParsed.voicePerformance.notes, /尾音颤抖/);

  const script = `
INT. ROOFTOP - NIGHT
LIN (whispering, anxious)
(pause 0.5s)
Are you really leaving?

林小雨（低声、焦急、语速快、停顿0.8秒）：别回头！
陈默：（冷漠、一字一顿）你真的……（停顿0.6秒）不走了？
`;

  const parsed = parseScriptToEpisodeSpec(script, { projectId: 'ep34_parse', title: 'Cue Parse' });
  assert.equal(parsed.ok, true, (parsed.errors || []).join('; '));
  assert.equal(parsed.spec.shots.length, 3);

  const [s1, s2, s3] = parsed.spec.shots;
  // Fountain speaker inline cue + standalone parenthetical line
  assert.equal(s1.dialogue, 'Are you really leaving?');
  assert.ok(!s1.visualPrompt.includes('whispering'), `leaked cue into visualPrompt: ${s1.visualPrompt}`);
  assert.ok(!s1.visualPrompt.includes('pause'), `leaked pause into visualPrompt: ${s1.visualPrompt}`);
  assert.equal(s1.voicePerformance.emotion, 'anxious');
  assert.equal(s1.voicePerformance.volume, 'whisper');
  assert.equal(s1.voicePerformance.pauseMs, 500);

  // Chinese speaker cue before colon
  assert.equal(s2.dialogue, '别回头！');
  assert.ok(!s2.visualPrompt.includes('低声'), `leaked cue into visualPrompt: ${s2.visualPrompt}`);
  assert.equal(s2.voicePerformance.emotion, '焦急');
  assert.equal(s2.voicePerformance.volume, 'soft');
  assert.equal(s2.voicePerformance.pacing, '语速快');
  assert.equal(s2.voicePerformance.pauseMs, 800);

  // Leading + inline pause cue inside dialogue
  assert.equal(s3.dialogue, '你真的……不走了？');
  assert.ok(!s3.dialogue.includes('冷漠'));
  assert.ok(!s3.dialogue.includes('停顿0.6秒'));
  assert.equal(s3.voicePerformance.tone, '冷漠');
  assert.equal(s3.voicePerformance.delivery, '一字一顿');
  assert.equal(s3.voicePerformance.pauseMs, 600);
});

test('formatVoicePerformancePrompt assembles voiceId, defaultStyle, performance directives, and dialogue', () => {
  const spec = makeBaseSpec({
    shots: [
      {
        shotId: 'shot_001',
        sceneId: 'rooftop',
        order: 1,
        dialogue: {
          text: '你真的不走了？',
          emotion: 'sad',
          delivery: 'whisper',
          volume: 'soft',
          pause: '0.5s',
        },
        speakerId: 'lin',
        durationSec: 4,
      },
      {
        shotId: 'shot_002',
        sceneId: 'rooftop',
        order: 2,
        dialogue: '走吧。',
        speakerId: 'chen',
        voicePerformance: { emotion: 'calm', delivery: 'flat', volume: 'normal', pauseMs: 300 },
        durationSec: 3,
      },
    ],
  });
  const validated = validateEpisodeSpec(spec);
  assert.equal(validated.ok, true);

  const p1 = validated.spec.shots[0].voicePrompt;
  assert.match(p1, /voice:zh_f_01/);
  assert.match(p1, /emotion:sad/);
  assert.match(p1, /delivery:whisper/);
  assert.match(p1, /volume:soft/);
  assert.match(p1, /pacing:normal/); // inherited from lin.defaultStyle
  assert.match(p1, /tone:calm/);     // inherited from lin.defaultStyle
  assert.match(p1, /pause:500ms/);
  assert.ok(p1.endsWith('你真的不走了？'));

  const p2DirectiveOnly = formatVoicePerformancePrompt(validated.spec.shots[1], {
    characters: validated.spec.characters,
    voiceMap: validated.spec.voiceMap,
    includeDialogue: false,
  });
  assert.match(p2DirectiveOnly, /voice:zh_m_01/);
  assert.match(p2DirectiveOnly, /style:low steady baritone/);
  assert.ok(!p2DirectiveOnly.includes('走吧。'));
});

test('diffEpisodeSpecs marks ONLY audio STALE for performance, shot voiceId, and defaultStyle edits while ignoring punctuation', () => {
  const prev = validateEpisodeSpec(makeBaseSpec({
    shots: [
      {
        shotId: 'shot_001',
        sceneId: 'rooftop',
        order: 1,
        visualPrompt: 'Lin stands by the wet railing',
        dialogue: '你真的不走了？',
        speakerId: 'lin',
        voicePerformance: {
          emotion: 'calm',
          delivery: 'normal',
          volume: 'normal',
          pause: '0.5s',
          notes: '轻声收尾',
        },
        durationSec: 4,
        characterRefs: ['lin'],
        sceneRef: 'rooftop',
      },
      {
        shotId: 'shot_002',
        sceneId: 'rooftop',
        order: 2,
        visualPrompt: 'Chen watches from the doorway',
        dialogue: '来不及了。',
        speakerId: 'chen',
        durationSec: 3.5,
        characterRefs: ['chen'],
        sceneRef: 'rooftop',
      },
    ],
  })).spec;

  // 1. Punctuation/whitespace + equivalent pause ('0.5s' vs 500ms) -> impact none
  const punctOnly = structuredClone(prev);
  punctOnly.shots[0].voicePerformance.notes = '  轻声收尾！！！  ';
  punctOnly.shots[0].voicePerformance.pause = '500ms';
  punctOnly.shots[0].voicePerformance.pauseMs = 500;
  punctOnly.characters[1].defaultStyle = 'low,  steady... baritone!';
  const diffPunct = diffEpisodeSpecs(prev, punctOnly);
  assert.equal(diffPunct.impact, 'none');
  assert.equal(diffPunct.staleTargets.length, 0);

  // 2. Legacy string dialogue -> equivalent object with no perf -> impact none
  const legacyToObj = structuredClone(prev);
  legacyToObj.shots[1].dialogue = { text: '来不及了。' };
  const diffLegacyObj = diffEpisodeSpecs(prev, legacyToObj);
  assert.equal(diffLegacyObj.impact, 'none');
  assert.equal(diffLegacyObj.staleTargets.length, 0);

  // 3. Changing shot_001 emotion/delivery/volume/pause -> ONLY audio STALE (no image/video/captions/lipsync)
  const perfChanged = structuredClone(prev);
  perfChanged.shots[0].voicePerformance.emotion = 'angry';
  perfChanged.shots[0].voicePerformance.volume = 'loud';
  perfChanged.shots[0].voicePerformance.pauseMs = 1000;
  const diffPerf = diffEpisodeSpecs(prev, perfChanged);
  assert.equal(diffPerf.impact, 'partial');
  assert.equal(diffPerf.staleTargets.length, 1);
  assert.equal(diffPerf.staleTargets[0].shotId, 'shot_001');
  assert.deepEqual(diffPerf.staleTargets[0].targets, ['audio']);
  assert.deepEqual(diffPerf.unchangedShots, ['shot_002']);

  // 4. Changing structured dialogue performance only (same text) -> ONLY audio STALE
  const dialoguePerfOnly = structuredClone(prev);
  dialoguePerfOnly.shots[1].dialogue = { text: '来不及了。', emotion: 'urgent', delivery: 'hurried' };
  const diffDialoguePerf = diffEpisodeSpecs(prev, dialoguePerfOnly);
  assert.equal(diffDialoguePerf.impact, 'partial');
  assert.equal(diffDialoguePerf.staleTargets.length, 1);
  assert.equal(diffDialoguePerf.staleTargets[0].shotId, 'shot_002');
  assert.deepEqual(diffDialoguePerf.staleTargets[0].targets, ['audio']);

  // 5. Changing shot-level voiceId override -> ONLY audio STALE
  const shotVoiceChanged = structuredClone(prev);
  shotVoiceChanged.shots[0].voiceId = 'zh_f_special';
  const diffShotVoice = diffEpisodeSpecs(prev, shotVoiceChanged);
  assert.equal(diffShotVoice.impact, 'partial');
  assert.deepEqual(diffShotVoice.staleTargets[0].targets, ['audio']);

  // 6. Changing character defaultStyle -> ONLY audio STALE strictly for shots spoken by that character
  const styleChanged = structuredClone(prev);
  styleChanged.characters[1].defaultStyle = 'hoarse panicked whisper';
  const diffStyle = diffEpisodeSpecs(prev, styleChanged);
  assert.equal(diffStyle.impact, 'partial');
  assert.equal(diffStyle.staleTargets.length, 1);
  assert.equal(diffStyle.staleTargets[0].shotId, 'shot_002');
  assert.deepEqual(diffStyle.staleTargets[0].targets, ['audio']);
  assert.deepEqual(diffStyle.unchangedShots, ['shot_001']);

  // 7. Changing actual dialogue text still marks audio, captions, lipsync STALE
  const textChanged = structuredClone(prev);
  textChanged.shots[0].dialogue = '你真的要离开吗？';
  const diffText = diffEpisodeSpecs(prev, textChanged);
  assert.equal(diffText.impact, 'partial');
  assert.deepEqual(diffText.staleTargets[0].targets.sort(), ['audio', 'captions', 'lipsync']);
});
