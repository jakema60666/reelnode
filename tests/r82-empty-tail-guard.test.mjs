import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FLOW_GEN_SEC,
  EMPTY_TAIL_CODES,
  estimateSpeechSec,
  reversePlanDuration,
  buildThreeBeats,
  validateEmptyTailSegment,
  detectEmptyTail,
  compileThreeBeatPrompt,
} from '../src/core/emptyTailGuard.js';

function makeUniformFrames(durationSec, stepSec, fn) {
  const out = [];
  for (let t = 0; t < durationSec - 1e-9; t += stepSec) {
    const startSec = Math.round(t * 1000) / 1000;
    const endSec = Math.round(Math.min(durationSec, t + stepSec) * 1000) / 1000;
    out.push({ startSec, endSec, ...fn(startSec, endSec) });
  }
  return out;
}

test('constants: FLOW_GEN_SEC=8 and EMPTY_TAIL_CODES is frozen', () => {
  assert.equal(FLOW_GEN_SEC, 8);
  assert.equal(Object.isFrozen(EMPTY_TAIL_CODES), true);
  assert.equal(EMPTY_TAIL_CODES.ET01, 'ET-01');
  assert.equal(EMPTY_TAIL_CODES.ET17, 'ET-17');
});

test('estimateSpeechSec: counts CJK + 1.5*EN tokens and punctuation pauses', () => {
  const est = estimateSpeechSec('你好，OK！我们走……');
  // CJK: 你好我们走 (5) + EN: OK (1.5) = 6.5
  assert.equal(est.chars, 6.5);
  // pauses: ，(0.15) + ！(0.25) + ……(0.4) = 0.8
  assert.equal(est.pauseSec, 0.8);
  assert.equal(est.at35, Math.round((6.5 / 3.5 + 0.8) * 1000) / 1000);
  assert.equal(est.at40, Math.round((6.5 / 4.0 + 0.8) * 1000) / 1000);
  assert.equal(est.at45, Math.round((6.5 / 4.5 + 0.8) * 1000) / 1000);
});

test('reversePlanDuration: overlong content triggers ET-01 and clamps plannedSec <= genSec', () => {
  const res = reversePlanDuration({
    dialogue: '今天你把所有的真相都说清楚，我绝对不会再相信任何借口和谎言，现在就把钥匙交出来。',
    genSec: 8,
  });
  assert.equal(res.ok, false);
  assert.equal(res.plannedSec <= 8, true);
  assert.equal(res.action, 'split');
  assert.ok(res.issues.some((i) => i.code === 'ET-01' && i.severity === 'error'));
});

test('reversePlanDuration: dialogue exceeding hard char cap (~29@8s) triggers error', () => {
  // 31 CJK chars
  const dialogue = '一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一';
  const res = reversePlanDuration({ dialogue, genSec: 8 });
  assert.equal(res.maxCharsHard, 29);
  assert.equal(res.ok, false);
  assert.equal(res.action, 'split');
  assert.ok(res.issues.some((i) => i.code === 'ET-04' && i.severity === 'error'));
});

test('reversePlanDuration: short dialogue under 4.5s without mark errors ET-17 merge_or_fill', () => {
  const res = reversePlanDuration({ dialogue: '走吧。', genSec: 8 });
  assert.equal(res.ok, false);
  assert.equal(res.action, 'merge_or_fill');
  assert.ok(res.contentSec < 4.5);
  assert.ok(res.issues.some((i) => i.code === 'ET-17' && i.severity === 'error'));
});

test('reversePlanDuration: pure action requires action_only segmentType', () => {
  const unmarked = reversePlanDuration({ dialogue: '', actionBeats: 3, genSec: 8 });
  assert.equal(unmarked.ok, false);
  assert.equal(unmarked.action, 'action_only');

  const marked = reversePlanDuration({
    dialogue: '',
    actionBeats: 3,
    genSec: 8,
    segmentType: 'action_only',
  });
  assert.equal(marked.ok, true);
  assert.equal(marked.action, 'action_only');
});

test('buildThreeBeats: closed 0-2.5-5.5-8 timeline, all beats 2-5s, no forbidden words', () => {
  const beats = buildThreeBeats({
    durationSec: 8,
    action: '林夕推开木门大步走进走廊',
    dialogue: '你终于来了，',
    sfx: '木门轻响与急促脚步',
    soundscape: '走廊潮湿回声',
    bgm: '低沉弦乐',
    scene: '走廊',
    camera: '中景',
    characters: ['林夕', '陈默'],
  });
  assert.equal(beats.length, 3);
  assert.equal(beats[0].startSec, 0);
  assert.equal(beats[0].endSec, 2.5);
  assert.equal(beats[1].startSec, 2.5);
  assert.equal(beats[1].endSec, 5.5);
  assert.equal(beats[2].startSec, 5.5);
  assert.equal(beats[2].endSec, 8);
  assert.deepEqual(beats.map((b) => b.role), ['setup', 'advance', 'payoff']);

  for (const b of beats) {
    const dur = b.endSec - b.startSec;
    assert.ok(dur >= 2 && dur <= 5, `beat ${b.index} dur=${dur} out of [2,5]`);
    assert.ok(b.action.length > 0);
    assert.ok(b.sound.length > 0);
    assert.ok(b.sound.includes('BGM贯穿'));
    const allText = `${b.action} ${b.dialogue} ${b.sound}`;
    for (const bad of ['延续推进', '延续', '无对白', '定格', '静止']) {
      assert.equal(allText.includes(bad), false, `forbidden word "${bad}" found in beat ${b.index}`);
    }
  }
  assert.equal(beats[0].dialogue, '');
  assert.ok(beats[2].dialogue.includes('你终于来了'));
});

test('buildThreeBeats: distributes long dialogue across beats and keeps 6s beats within 2-5s', () => {
  const beats = buildThreeBeats({
    durationSec: 6,
    action: '陈默掀翻茶杯转身逼近桌边',
    dialogue: '别再装了，昨晚你根本没回家，账本就在你袖口里，现在拿出来。',
    scene: '客厅',
    characters: ['陈默'],
  });
  assert.equal(beats[0].startSec, 0);
  assert.equal(beats[2].endSec, 6);
  for (const b of beats) {
    const dur = b.endSec - b.startSec;
    assert.ok(dur >= 2 && dur <= 5, `6s beat ${b.index} dur=${dur}`);
  }
  assert.ok(beats[1].dialogue.length > 0);
  assert.ok(beats[2].dialogue.length > 0);
  assert.notEqual(beats[0].action, beats[1].action);
  assert.notEqual(beats[1].action, beats[2].action);
});

test('compileThreeBeatPrompt: emits inline sound anchors without continuation/no-dialogue literals', () => {
  const prompt = compileThreeBeatPrompt({
    durationSec: 8,
    scene: '旧仓库',
    camera: '中景',
    action: '阿杰延续推进掀开帆布箱',
    dialogue: '东西还在这里！',
    bgm: '悬疑鼓点',
  });
  assert.ok(prompt.includes('[声音锚点：'));
  assert.equal(prompt.includes('延续'), false);
  assert.equal(prompt.includes('无对白'), false);
  assert.ok(prompt.includes('东西还在这里'));
});

test('validateEmptyTailSegment: catches ET-06 copy/continuation and ET-07 all-four identical', () => {
  const res = validateEmptyTailSegment({
    durationSec: 8,
    beats: [
      { index: 1, startSec: 0, endSec: 2.5, action: '林夕推门走进室内', dialogue: '', sound: '门响；底噪铺满', camera: '中景' },
      { index: 2, startSec: 2.5, endSec: 5.5, action: '林夕推门走进室内', dialogue: '', sound: '门响；底噪铺满', camera: '中景' },
      { index: 3, startSec: 5.5, endSec: 8, action: '延续推进走向门口', dialogue: '走吧。', sound: '脚步声；底噪铺满', camera: '近景' },
    ],
  });
  assert.equal(res.ok, false);
  const codes = new Set(res.errors.map((e) => e.code));
  assert.ok(codes.has('ET-06'));
  assert.ok(codes.has('ET-07'));
});

test('validateEmptyTailSegment: catches ET-08 freeze word, ET-10 silent last beat, and ET-09 empty first action', () => {
  const res = validateEmptyTailSegment({
    durationSec: 8,
    beats: [
      { index: 1, startSec: 0, endSec: 2.5, action: '', dialogue: '', sound: '室内底噪铺满' },
      { index: 2, startSec: 2.5, endSec: 5.5, action: '陈默抬手翻开档案袋', dialogue: '证据都在这里了。', sound: '纸张摩擦；室内底噪铺满' },
      { index: 3, startSec: 5.5, endSec: 8, action: '画面定格在门口背影', dialogue: '', sound: '' },
    ],
  });
  const codes = new Set(res.errors.map((e) => e.code));
  assert.ok(codes.has('ET-08'));
  assert.ok(codes.has('ET-09'));
  assert.ok(codes.has('ET-10'));
});

test('validateEmptyTailSegment: catches ET-11 front-loaded dialogue (<4.5s error, 4.5-5.5s warn)', () => {
  const errRes = validateEmptyTailSegment({
    durationSec: 8,
    beats: [
      { index: 1, startSec: 0, endSec: 2.5, action: '林夕急步走入大厅', dialogue: '你快过来！', sound: '对白人声；脚步；底噪铺满' },
      { index: 2, startSec: 2.5, endSec: 5.5, action: '陈默偏头转身迈步', dialogue: '', sound: '衣料摩擦；底噪铺满' },
      { index: 3, startSec: 5.5, endSec: 8, action: '林夕拉开门走出画外', dialogue: '', sound: '门轴声；底噪铺满' },
    ],
  });
  assert.ok(errRes.errors.some((e) => e.code === 'ET-11'));
  assert.ok(errRes.metrics.dialogueEndSec < 4.5);

  const warnRes = validateEmptyTailSegment({
    durationSec: 8,
    dialogueEndSec: 5.0,
    beats: [
      { index: 1, startSec: 0, endSec: 2.5, action: '林夕急步走入大厅', dialogue: '', sound: '脚步；底噪铺满' },
      { index: 2, startSec: 2.5, endSec: 5.5, action: '陈默偏头转身迈步', dialogue: '这件事我早就知道了，现在别再遮掩。', sound: '对白人声；衣料摩擦；底噪铺满' },
      { index: 3, startSec: 5.5, endSec: 8, action: '林夕拉开门走出画外', dialogue: '', sound: '门轴声；底噪铺满' },
    ],
  });
  assert.ok(warnRes.warnings.some((w) => w.code === 'ET-11'));
});

test('validateEmptyTailSegment: catches state verb blacklist and aggregates backgroundCharacters missing task', () => {
  const res = validateEmptyTailSegment({
    durationSec: 8,
    beats: [
      { index: 1, startSec: 0, endSec: 2.5, action: '两人在雨中站立对峙', dialogue: '', sound: '雨声；底噪铺满' },
      { index: 2, startSec: 2.5, endSec: 5.5, action: '双方持续相持并脸贴脸', dialogue: '', sound: '呼吸声；底噪铺满' },
      { index: 3, startSec: 5.5, endSec: 8, action: '林夕转身奔向街口出口', dialogue: '下回见！', sound: '对白人声；脚步；底噪铺满' },
    ],
    backgroundCharacters: [{ name: '路人甲' }, { name: '店员乙', task: '' }, { name: '保安丙', task: '擦拭门框' }],
  });
  assert.ok(res.errors.some((e) => e.code === 'ET-STATE-VERB'));
  const bgIssues = res.issues.filter((i) => i.code === 'ET-BG-TASK');
  assert.equal(bgIssues.length, 1);
  assert.equal(bgIssues[0].severity, 'error');
  assert.ok(bgIssues[0].message.includes('路人甲'));
  assert.ok(bgIssues[0].message.includes('店员乙'));
});

test('validateEmptyTailSegment: seamMode hardcut forbids final 0.5s settle stop while tailframe allows it', () => {
  const baseBeats = [
    { index: 1, startSec: 0, endSec: 2.5, action: '阿明推开玻璃门步入大堂', dialogue: '', sound: '门响；大堂底噪铺满' },
    { index: 2, startSec: 2.5, endSec: 5.5, action: '前台抬头迎上他的目光并递出门卡', dialogue: '您预约的房间已经准备好了。', sound: '对白人声；纸卡轻响；底噪铺满' },
    { index: 3, startSec: 5.5, endSec: 8, action: '阿明接卡迈向电梯后稳停半秒', dialogue: '多谢。', sound: '对白人声；脚步声；底噪铺满' },
  ];
  const hard = validateEmptyTailSegment({ durationSec: 8, beats: baseBeats, seamMode: 'hardcut' });
  assert.ok(hard.errors.some((e) => e.code === 'ET-SEAM'));

  const tail = validateEmptyTailSegment({ durationSec: 8, beats: baseBeats, seamMode: 'tailframe' });
  assert.equal(tail.errors.some((e) => e.code === 'ET-SEAM'), false);
});

test('detectEmptyTail: waterfall high frame diff stays keep', () => {
  const res = detectEmptyTail({
    durationSec: 8,
    motionFrames: makeUniformFrames(8, 0.25, () => ({ diff: 0.14, localDiff: 0.14, blockMaxDiff: 0.22 })),
    audioFrames: makeUniformFrames(8, 0.25, () => ({ rmsDb: -18, vocalBandDb: -42, flux: 0.12, crestDb: 4 })),
    shotKind: 'nature',
  });
  assert.equal(res.action, 'keep');
  assert.equal(res.hasEmptyTail, false);
  assert.equal(res.deadTailDurationSec, 0);
});

test('detectEmptyTail: laughter/vocal pulse in calm tail stays keep', () => {
  const res = detectEmptyTail({
    durationSec: 8,
    motionFrames: makeUniformFrames(8, 0.25, (s) => (
      s < 5 ? { diff: 0.07, blockMaxDiff: 0.09 } : { diff: 0.004, blockMaxDiff: 0.005 }
    )),
    audioFrames: makeUniformFrames(8, 0.25, (s) => (
      s < 5
        ? { rmsDb: -20, vocalBandDb: -22, flux: 0.25, crestDb: 12 }
        : { rmsDb: -27, vocalBandDb: -24, flux: 0.18, crestDb: 14 }
    )),
    dialogueEndSec: 5.0,
  });
  assert.equal(res.action, 'keep');
  assert.equal(res.hasEmptyTail, false);
});

test('detectEmptyTail: BGM + frozen tail triggers trim (respecting 1.2s threshold)', () => {
  const res = detectEmptyTail({
    durationSec: 8,
    bgmPresent: true,
    dialogueEndSec: 5.5,
    motionFrames: makeUniformFrames(8, 0.25, (s) => (
      s < 6.25 ? { diff: 0.08, localDiff: 0.08, blockMaxDiff: 0.11 } : { diff: 0.003, localDiff: 0.003, blockMaxDiff: 0.004 }
    )),
    audioFrames: makeUniformFrames(8, 0.25, (s) => (
      s < 6.25
        ? { rmsDb: -18, vocalBandDb: -21, flux: 0.22, crestDb: 10 }
        : { rmsDb: -20, vocalBandDb: -48, flux: 0.03, crestDb: 2 }
    )),
  });
  assert.equal(res.action, 'trim');
  assert.equal(res.hasEmptyTail, true);
  assert.equal(res.suggestedOutSec, 6.25);
  assert.equal(res.savedSec, 1.75);
});

test('detectEmptyTail: dead tail >= 50% triggers reject', () => {
  const res = detectEmptyTail({
    durationSec: 8,
    motionFrames: makeUniformFrames(8, 0.25, (s) => (
      s < 3.5 ? { diff: 0.09, blockMaxDiff: 0.12 } : { diff: 0.003, blockMaxDiff: 0.004 }
    )),
    audioFrames: makeUniformFrames(8, 0.25, (s) => (
      s < 3.5
        ? { rmsDb: -19, vocalBandDb: -22, flux: 0.24, crestDb: 11 }
        : { rmsDb: -45, vocalBandDb: -55, flux: 0.01, crestDb: 1 }
    )),
  });
  assert.equal(res.ok, false);
  assert.equal(res.action, 'reject');
  assert.ok(res.deadTailRatio >= 0.5);
  assert.ok(res.rejectReasons.includes('DEAD_TAIL_RATIO_HIGH'));
});

test('detectEmptyTail: dead tail before dialogueEndSec - 0.15 triggers reject', () => {
  const res = detectEmptyTail({
    durationSec: 8,
    dialogueEndSec: 6.8,
    motionFrames: makeUniformFrames(8, 0.25, (s) => (
      s < 6.0 ? { diff: 0.08, blockMaxDiff: 0.1 } : { diff: 0.002, blockMaxDiff: 0.003 }
    )),
    audioFrames: makeUniformFrames(8, 0.25, (s) => (
      s < 6.0
        ? { rmsDb: -18, vocalBandDb: -22, flux: 0.22, crestDb: 11 }
        : { rmsDb: -46, vocalBandDb: -58, flux: 0.01, crestDb: 1 }
    )),
  });
  assert.equal(res.ok, false);
  assert.equal(res.action, 'reject');
  assert.ok(res.rejectReasons.includes('DEAD_TAIL_BEFORE_DIALOGUE_END'));
});

test('detectEmptyTail: 1Hz sampling degrades confidence and emits warning', () => {
  const res1Hz = detectEmptyTail({
    durationSec: 8,
    motionFrames: makeUniformFrames(8, 1.0, (s) => (
      s < 6 ? { diff: 0.08, blockMaxDiff: 0.1 } : { diff: 0.003, blockMaxDiff: 0.004 }
    )),
    audioFrames: makeUniformFrames(8, 1.0, (s) => (
      s < 6
        ? { rmsDb: -18, vocalBandDb: -22, flux: 0.22, crestDb: 11 }
        : { rmsDb: -45, vocalBandDb: -55, flux: 0.01, crestDb: 1 }
    )),
  });
  const res4Hz = detectEmptyTail({
    durationSec: 8,
    motionFrames: makeUniformFrames(8, 0.25, (s) => (
      s < 6 ? { diff: 0.08, blockMaxDiff: 0.1 } : { diff: 0.003, blockMaxDiff: 0.004 }
    )),
    audioFrames: makeUniformFrames(8, 0.25, (s) => (
      s < 6
        ? { rmsDb: -18, vocalBandDb: -22, flux: 0.22, crestDb: 11 }
        : { rmsDb: -45, vocalBandDb: -55, flux: 0.01, crestDb: 1 }
    )),
  });
  assert.ok(res1Hz.warnings.includes('LOW_SAMPLE_RATE_1HZ'));
  assert.ok(res1Hz.confidence < res4Hz.confidence);
  assert.ok(res1Hz.confidence <= 0.55);
});
