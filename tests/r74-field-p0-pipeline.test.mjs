import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FIELD_P0_SCHEMA_VERSION,
  NINE_FIELDS,
  COLOR_TONE_FIELDS,
  SHOT_META_FIELDS,
  DIRECTOR_CORE_KEYS,
  VISUAL_INTENT_KEYS,
  generateScriptFromNovel,
  generateStoryboardFromScript,
  validateNineFields,
  polishImportedScript,
  rhythmClock,
  speechDurationRange,
  validateRhythmClock,
  validateDirectorCore,
  deriveVisualIntent,
  buildStateLedger,
  validateC29,
  validateFieldP0,
  formatFieldP0Report,
} from '../src/core/fieldP0Pipeline.js';

// 自造短样例（非任何原著）：聚宝式整章单段落，无换行、多对白、多说话人、含场景与动作冲突
const SINGLE_PARAGRAPH_CHAPTER =
  '破旧柴房里煤油灯一闪一闪。少年陆舟攥着残破铜炉低声道：“这炉子怎么自己发烫了？”老管家周伯推门冷笑：“少爷，老爷让你天黑前把它扔出去。”陆舟皱眉站起身：“扔了？我娘留下的东西谁敢动！”周伯盯着他沉声道：“这是规矩，由不得你。”陆舟死死护住铜炉往后退了一步：“那我就换个规矩！你敢上前试试看？”门外忽然响起急促脚步声，铜炉盖子咔哒裂开一道细缝。';

const makeValidColorTone = (over = {}) => ({
  palette: '冷蓝灰与琥珀点光',
  colorTempK: 4200,
  saturation: 0.78,
  filmStock: 'Kodak Vision3 500T',
  grain: 0.22,
  halation: 0.16,
  ...over,
});

const makeValidShot = (over = {}) => ({
  shotId: 'SH001',
  shotNumber: 1,
  segmentId: 'SEG01',
  sceneId: 'SC01',
  sceneNumber: 1,
  scene: '柴房·深夜',
  timeOfDay: '深夜',
  visual: '深夜柴房中景，煤油灯微晃，陆舟攥紧铜炉',
  state: '陆舟：站立，持物[铜炉]，服装[粗布短衫]，年龄段[少年]',
  lighting: '桌面煤油灯左侧暖光主照，暗部冷蓝',
  colorTone: makeValidColorTone(),
  dialogue: '这炉子怎么了？',
  stress: '炉子',
  voice: '陆舟：少年清冷声线，语速偏紧',
  sfx: '灯芯噼啪声与轻微衣料摩擦声',
  shotSize: '中景',
  camera: '平视微推',
  durationSec: 2.0,
  startSec: 0,
  dialogueStartSec: 0.2,
  expression: '眉峰微压，眼神紧盯铜炉',
  action: '指节收紧护住铜炉',
  eyeline: '低垂看炉',
  tone: '惊疑',
  blocking: '陆舟居左，周伯居右',
  entrance: '陆舟已在桌边落位',
  exit: '保持朝向切下镜',
  transition: '硬切',
  speaker: '陆舟',
  characters: [
    {
      name: '陆舟',
      screenSide: 'left',
      eyeline: 'right',
      posture: '站立',
      holding: ['铜炉'],
      wardrobe: '粗布短衫',
      ageBand: '少年',
    },
  ],
  ...over,
});

const makeValidDirectorCore = (over = {}) => ({
  D1: { text: '柴房夜争铜炉，少年护物反抗旧规。', landedIn: ['SH001'] },
  D2: { text: '陆舟居左周伯居右，180度轴线稳定。', landedIn: ['SH001', 'SH002'] },
  D3: { text: '逼近与后撤拉开空间张力，动作带词。', landedIn: ['SH002', 'SH003'] },
  D4: { text: '煤油灯暖主光配冷暗部，颗粒感克制。', landedIn: ['SH001'] },
  D5: { text: '门外脚步与炉盖裂响卡点留悬念。', landedIn: ['SH003'] },
  ...over,
});

const makeValidBlocking = (over = {}) => ({
  positions: '陆舟站桌左护炉，周伯立门口右',
  axis: '门—桌连线为 180° 主轴线',
  cameraSide: '摄影机固定于轴线南侧',
  movement: '周伯前压两步，陆舟退半步至窗边',
  exit: '定格陆舟回望门外的侧脸',
  ...over,
});

test('01 exports and schema constants match contract', () => {
  assert.equal(FIELD_P0_SCHEMA_VERSION, '1.0.0');
  assert.equal(NINE_FIELDS.length, 9);
  assert.equal(COLOR_TONE_FIELDS.length, 6);
  assert.equal(SHOT_META_FIELDS.length, 5);
  assert.deepEqual([...DIRECTOR_CORE_KEYS], ['D1', 'D2', 'D3', 'D4', 'D5']);
  assert.deepEqual([...VISUAL_INTENT_KEYS], ['V1', 'V2', 'V3', 'V4', 'V5']);
});

test('02 single-paragraph chapter splits into >2 shots, non-empty characters, verbatim dialogue', () => {
  const script = generateScriptFromNovel(SINGLE_PARAGRAPH_CHAPTER, {
    title: '铜炉微温',
    chapter: '第1章',
  });
  assert.ok(script.source.sourceId.startsWith('novel_'));
  assert.equal(script.source.title, '铜炉微温');
  assert.ok(script.source.contentHash.length === 8);
  assert.ok(script.characters.length >= 2, `expected >=2 characters, got ${script.characters.join(',')}`);
  assert.ok(script.characters.includes('陆舟'));
  assert.ok(script.characters.includes('周伯'));
  assert.ok(script.scenes.length >= 1);
  assert.ok(script.stats.splitLongParagraphs >= 1);

  // Verbatim dialogue fidelity (no rewriting!)
  const expectedLines = [
    '这炉子怎么自己发烫了？',
    '少爷，老爷让你天黑前把它扔出去。',
    '扔了？我娘留下的东西谁敢动！',
    '这是规矩，由不得你。',
    '那我就换个规矩！你敢上前试试看？',
  ];
  const actualLines = script.beats.filter((b) => b.type === 'dialogue').map((b) => b.dialogue);
  assert.deepEqual(actualLines, expectedLines);

  // Every scene has goal / obstacle / turn / hook
  for (const sc of script.scenes) {
    assert.ok(sc.goal && sc.obstacle && sc.turn && sc.hook);
    assert.ok(sc.characters.length >= 1);
  }

  // Storyboard generation yields > 2 shots and valid 9 fields
  const sb = generateStoryboardFromScript(script);
  assert.ok(sb.shots.length > 2, `expected >2 shots, got ${sb.shots.length}`);
  assert.ok(sb.segments.length >= 1);
  const nineRes = validateNineFields(sb.shots);
  assert.equal(nineRes.ok, true, JSON.stringify(nineRes.issues, null, 2));
});

test('03 known characters options.characters and scene/time marker segmentation', () => {
  const multiScene = [
    '清晨，院子里薄雾未散。林澈扫着落叶：“今天得早些去集市。”',
    '片刻后他来到街角柜台前，掌柜抬眼：“阿澈，货箱还没送到。”',
    '“怎么又晚了？”林澈皱起眉头。',
  ].join('\n');

  const script = generateScriptFromNovel(multiScene, {
    characters: [
      { name: '林澈', aliases: ['阿澈'], ageBand: '青年', wardrobe: '青布长褂' },
      { name: '掌柜', ageBand: '中年', wardrobe: '深灰坎肩' },
    ],
  });
  assert.ok(script.scenes.length >= 2, `expected >=2 scenes, got ${script.scenes.length}`);
  assert.ok(script.characters.includes('林澈'));
  assert.ok(script.characters.includes('掌柜'));
  assert.equal(script.characterProfiles['林澈'].wardrobe, '青布长褂');
  const dlgSpeakers = script.beats.filter((b) => b.type === 'dialogue').map((b) => b.speaker);
  assert.equal(dlgSpeakers[0], '林澈');
  assert.equal(dlgSpeakers[1], '掌柜');
  assert.equal(dlgSpeakers[2], '林澈');
});

test('04 long dialogue is split into 2-3 shots within same segment without breaking segment tail', () => {
  const script = {
    source: { sourceId: 's_long', title: '长台词测试' },
    characters: ['陈默'],
    characterProfiles: { 陈默: { ageBand: '青年', wardrobe: '风衣' } },
    scenes: [
      {
        sceneId: 'SC01',
        sceneNumber: 1,
        intExt: 'INT',
        location: '办公室',
        timeOfDay: '夜晚',
        characters: ['陈默'],
        goal: '陈默说清整件事',
        obstacle: '对方打断',
        turn: '证据亮出',
        hook: '最后一句反转',
        beats: [
          {
            beatId: 'B1',
            type: 'dialogue',
            speaker: '陈默',
            dialogue: '你以为把账本藏进旧柜子就安全了。其实昨天晚上我就已经拍下了每一页内容。今天早上所有原件都已经交到审计组手里。',
          },
          { beatId: 'B2', type: 'action', speaker: '陈默', action: '陈默合上文件夹起身走向门口。' },
        ],
      },
    ],
  };

  const sb = generateStoryboardFromScript(script, { maxDialogueCharsPerShot: 16, maxSegmentShots: 2 });
  const splitShots = sb.shots.filter((s) => s.splitGroupId);
  assert.ok(splitShots.length >= 2 && splitShots.length <= 3, `got ${splitShots.length}`);
  const segIds = new Set(splitShots.map((s) => s.segmentId));
  assert.equal(segIds.size, 1, 'split long dialogue must stay in the same segment');

  for (const seg of sb.segments) {
    const tail = seg.shots[seg.shots.length - 1];
    assert.equal(tail.continuation, false, `segment ${seg.segmentId} tail must not be continuation`);
  }
});

test('05 validateNineFields passes full shot and errors on every missing field without silent downgrade', () => {
  const ok = validateNineFields([makeValidShot()]);
  assert.equal(ok.ok, true);
  assert.equal(ok.errorCount, 0);

  // Remove lighting, colorTone.halation, dialogue property, stress, sfx, camera
  const broken = makeValidShot();
  delete broken.lighting;
  delete broken.colorTone.halation;
  delete broken.dialogue;
  broken.stress = '   ';
  broken.sfx = '';
  delete broken.camera;

  const res = validateNineFields([broken]);
  assert.equal(res.ok, false);
  assert.equal(res.warningCount, 0, 'missing fields must be error, never downgraded to warning');
  assert.ok(res.errorCount >= 6, `expected >=6 errors, got ${res.errorCount}`);
  const missing = res.missingFieldsByShot.SH001;
  for (const f of ['lighting', 'colorTone.halation', 'dialogue', 'stress', 'sfx', 'camera']) {
    assert.ok(missing.includes(f), `expected missing ${f} in ${missing.join(',')}`);
  }
});

test('06 validateNineFields rejects duplicate expression+action on dialogue shots in same scene', () => {
  const a = makeValidShot({ shotId: 'SH001', dialogue: '第一句台词。' });
  const b = makeValidShot({ shotId: 'SH002', shotNumber: 2, dialogue: '第二句台词。' });
  const dup = validateNineFields([a, b]);
  assert.equal(dup.ok, false);
  assert.ok(dup.issues.some((i) => i.code === 'DUPLICATE_EXPRESSION_ACTION_IN_SCENE' && i.severity === 'error'));
  assert.equal(dup.duplicatePerfPairs.length, 1);

  // Same pair in DIFFERENT scene is allowed
  const c = makeValidShot({ shotId: 'SH003', shotNumber: 3, sceneId: 'SC02', scene: '院子·清晨', dialogue: '第三句台词。' });
  const cross = validateNineFields([a, c]);
  assert.equal(cross.ok, true);
});

test('07 polishImportedScript only fills performance/blocking layers and never mutates input or dialogue', () => {
  const rawScript = Object.freeze({
    characters: Object.freeze(['沈砚', '顾宁']),
    scenes: Object.freeze([
      Object.freeze({
        sceneId: 'SC01',
        sceneNumber: 1,
        location: '书房',
        timeOfDay: '黄昏',
        characters: Object.freeze(['沈砚', '顾宁']),
        goal: '追问信件来源',
        obstacle: '顾宁拒不开口',
        turn: '沈砚亮出蜡封',
        hook: '顾宁脸色骤变',
        beats: Object.freeze([
          Object.freeze({ beatId: 'B1', type: 'dialogue', speaker: '沈砚', dialogue: '这封信谁送来的？' }),
          Object.freeze({ beatId: 'B2', type: 'dialogue', speaker: '顾宁', dialogue: '你别问了，说了会害死你。' }),
        ]),
      }),
    ]),
  });

  const res = polishImportedScript(rawScript);
  assert.equal(res.ok, true);
  assert.equal(res.diffGuard.dialogueChanged, false);
  assert.equal(res.diffGuard.eventsChanged, false);
  assert.equal(res.diffGuard.charactersChanged, false);
  assert.ok(res.performanceAdded >= 8);
  assert.ok(res.blockingAdded >= 8);

  const b1 = res.script.scenes[0].beats[0];
  const b2 = res.script.scenes[0].beats[1];
  assert.equal(b1.dialogue, '这封信谁送来的？');
  assert.equal(b2.dialogue, '你别问了，说了会害死你。');
  assert.ok(b1.expression && b1.action && b1.eyeline && b1.tone);
  assert.ok(b1.blocking && b1.entrance && b1.exit && b1.transition);
  assert.notEqual(`${b1.expression}||${b1.action}`, `${b2.expression}||${b2.action}`);
  // Original frozen object untouched
  assert.equal(rawScript.scenes[0].beats[0].expression, undefined);
});

test('08 polishImportedScript reports hard defects without rewriting them', () => {
  const broken = {
    characters: ['甲'],
    scenes: [
      {
        sceneId: 'SC01',
        sceneNumber: 1,
        location: '',
        timeOfDay: '夜',
        characters: [],
        goal: '',
        obstacle: '',
        turn: '',
        beats: [
          {
            beatId: 'B1',
            type: 'dialogue',
            speaker: '陌生人',
            dialogue: '这是一句故意写得非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常长而且超过五十个字的测试台词呢！',
          },
        ],
      },
    ],
  };
  const res = polishImportedScript(broken);
  assert.equal(res.ok, false);
  const codes = new Set(res.hardIssues.map((i) => i.code));
  assert.ok(codes.has('MISSING_CHARACTERS'));
  assert.ok(codes.has('MISSING_LOCATION'));
  assert.ok(codes.has('MISSING_CONFLICT'));
  assert.ok(codes.has('LINE_TOO_LONG'));
  // Original overlong dialogue preserved verbatim
  assert.equal(res.script.scenes[0].beats[0].dialogue, broken.scenes[0].beats[0].dialogue);
});

test('09 rhythmClock exact anchors (30/25/15s) and interpolation', () => {
  const c30 = rhythmClock(30);
  assert.equal(c30.minShots, 10);
  assert.equal(c30.maxShots, 12);
  assert.equal(c30.interpolated, false);
  assert.equal(c30.recommendedDurations.length, c30.targetShots);
  assert.ok(Math.abs(c30.recommendedDurations.reduce((a, b) => a + b, 0) - 30) < 0.05);

  const c25 = rhythmClock(25);
  assert.equal(c25.minShots, 8);
  assert.equal(c25.maxShots, 11);

  const c15 = rhythmClock(15);
  assert.equal(c15.minShots, 5);
  assert.equal(c15.maxShots, 7);

  const c20 = rhythmClock(20);
  assert.equal(c20.interpolated, true);
  assert.ok(c20.minShots >= 6 && c20.minShots <= 8);
  assert.ok(c20.maxShots >= 8 && c20.maxShots <= 10);

  const c275 = rhythmClock(27.5);
  assert.equal(c275.interpolated, true);
  assert.equal(c275.minShots, 9);
  assert.equal(c275.maxShots, 12);

  const c45 = rhythmClock(45);
  assert.ok(c45.minShots >= 14 && c45.maxShots <= 19);

  const bad = rhythmClock(0);
  assert.equal(bad.ok, false);
});

test('10 speechDurationRange uses 3.5-5 chars/sec and catches too-short dialogue shots', () => {
  const range = speechDurationRange('今天晚上你一定要留在这里等我回来。'); // 16 CJK chars
  assert.equal(range.effectiveChars, 16);
  assert.equal(range.minSec, 3.2); // 16 / 5.0
  assert.equal(range.maxSec, 4.57); // 16 / 3.5

  const mixed = speechDurationRange('打开AI终端！'); // 4 CJK + 1 latin(1.5) = 5.5
  assert.equal(mixed.effectiveChars, 5.5);
  assert.equal(mixed.minSec, 1.1);

  const tooShort = validateRhythmClock([
    { shotId: 'S1', segmentId: 'SEG1', durationSec: 1.5, action: '抬手', dialogue: '今天晚上你一定要留在这里等我回来。' },
    { shotId: 'S2', segmentId: 'SEG1', durationSec: 3.1, action: '点头', dialogue: '好，我等你。' },
    { shotId: 'S3', segmentId: 'SEG1', durationSec: 2.2, action: '转身', dialogue: '别开门。' },
    { shotId: 'S4', segmentId: 'SEG1', durationSec: 2.8, action: '迈步', dialogue: '明白。' },
    { shotId: 'S5', segmentId: 'SEG1', durationSec: 5.4, action: '望门', dialogue: '天黑前别回头。' },
  ], { totalSec: 15 });
  assert.equal(tooShort.ok, false);
  assert.ok(tooShort.issues.some((i) => i.code === 'SPEECH_DURATION_TOO_SHORT' && i.target === 'S1'));
});

test('11 validateRhythmClock enforces non-uniform durations and 0-2s opening action+dialogue', () => {
  const uniform = [
    { shotId: 'S1', segmentId: 'SEG1', durationSec: 3, action: '走', dialogue: '停下！' },
    { shotId: 'S2', segmentId: 'SEG1', durationSec: 3, action: '停', dialogue: '怎么？' },
    { shotId: 'S3', segmentId: 'SEG1', durationSec: 3, action: '看', dialogue: '看脚下。' },
    { shotId: 'S4', segmentId: 'SEG1', durationSec: 3, action: '退', dialogue: '小心！' },
    { shotId: 'S5', segmentId: 'SEG1', durationSec: 3, action: '笑', dialogue: '晚了。' },
  ];
  const rUniform = validateRhythmClock(uniform, { totalSec: 15 });
  assert.equal(rUniform.ok, false);
  assert.ok(rUniform.issues.some((i) => i.code === 'UNIFORM_SHOT_LENGTH'));

  const lateOpening = [
    { shotId: 'S1', segmentId: 'SEG1', durationSec: 3.2, action: '慢慢推门', dialogue: '', startSec: 0 },
    { shotId: 'S2', segmentId: 'SEG1', durationSec: 2.4, action: '抬头', dialogue: '终于来了。', startSec: 3.2 },
    { shotId: 'S3', segmentId: 'SEG1', durationSec: 1.9, action: '坐下', dialogue: '坐吧。' },
    { shotId: 'S4', segmentId: 'SEG1', durationSec: 3.8, action: '倒茶', dialogue: '我等你很久了。' },
    { shotId: 'S5', segmentId: 'SEG1', durationSec: 3.7, action: '凝视', dialogue: '说正事吧。' },
  ];
  const rLate = validateRhythmClock(lateOpening, { totalSec: 15 });
  assert.equal(rLate.ok, false);
  assert.ok(rLate.issues.some((i) => i.code === 'OPENING_LATE_DIALOGUE'));

  const delayedOffset = [
    { shotId: 'S1', segmentId: 'SEG1', durationSec: 3.2, action: '推门', dialogue: '终于来了。', dialogueStartSec: 2.6 },
    { shotId: 'S2', segmentId: 'SEG1', durationSec: 2.1, action: '坐下', dialogue: '坐。' },
    { shotId: 'S3', segmentId: 'SEG1', durationSec: 2.9, action: '看表', dialogue: '时间不多。' },
    { shotId: 'S4', segmentId: 'SEG1', durationSec: 3.6, action: '递信', dialogue: '先看这个。' },
    { shotId: 'S5', segmentId: 'SEG1', durationSec: 3.2, action: '皱眉', dialogue: '谁给你的？' },
  ];
  const rDelay = validateRhythmClock(delayedOffset, { totalSec: 15 });
  assert.ok(rDelay.issues.some((i) => i.code === 'OPENING_DIALOGUE_AFTER_2S'));
});

test('12 validateRhythmClock catches segment-end split sentence and cross-segment long dialogue', () => {
  const splitShots = [
    { shotId: 'S1', segmentId: 'SEG1', durationSec: 2.0, action: '逼近', dialogue: '你先听我把话说完，', splitGroupId: 'G1', continuation: true },
    { shotId: 'S2', segmentId: 'SEG2', durationSec: 3.1, action: '咬牙', dialogue: '不然大家都走不了。', splitGroupId: 'G1', continuationOf: 'S1' },
    { shotId: 'S3', segmentId: 'SEG2', durationSec: 2.6, action: '后退', dialogue: '凭什么信你？' },
    { shotId: 'S4', segmentId: 'SEG2', durationSec: 3.8, action: '抬手', dialogue: '因为钥匙在我手里。' },
    { shotId: 'S5', segmentId: 'SEG2', durationSec: 3.5, action: '愣住', dialogue: '不可能！' },
  ];
  const res = validateRhythmClock(splitShots, { totalSec: 15 });
  assert.equal(res.ok, false);
  assert.ok(res.issues.some((i) => i.code === 'SEGMENT_END_SPLIT_SENTENCE'));
  assert.ok(res.issues.some((i) => i.code === 'LONG_DIALOGUE_CROSS_SEGMENT'));
});

test('13 validateRhythmClock enforces C27 dialogue density floor', () => {
  const sparse = [
    { shotId: 'S1', segmentId: 'SEG1', durationSec: 1.9, action: '奔跑', dialogue: '跑！' },
    { shotId: 'S2', segmentId: 'SEG1', durationSec: 3.4, action: '翻墙', dialogue: '' },
    { shotId: 'S3', segmentId: 'SEG1', durationSec: 2.2, action: '躲藏', dialogue: '' },
    { shotId: 'S4', segmentId: 'SEG1', durationSec: 4.0, action: '喘气', dialogue: '' },
    { shotId: 'S5', segmentId: 'SEG1', durationSec: 3.5, action: '观望', dialogue: '' },
  ];
  const res = validateRhythmClock(sparse, { totalSec: 15 });
  assert.equal(res.ok, false);
  assert.ok(res.issues.some((i) => i.code === 'C27_DIALOGUE_SHOT_RATIO_LOW'));
  assert.ok(res.issues.some((i) => i.code === 'C27_DIALOGUE_DENSITY_LOW'));
});

test('14 validateDirectorCore enforces D1-D5, <=150 chars, and landedIn verification', () => {
  const ok = validateDirectorCore(makeValidDirectorCore(), { validShotIds: ['SH001', 'SH002', 'SH003'] });
  assert.equal(ok.ok, true);
  assert.ok(ok.totalChars <= 150);
  assert.equal(ok.unlandedKeys.length, 0);

  // Missing landedIn + over 150 chars + unknown shot id
  const bad = validateDirectorCore({
    D1: { text: '一'.repeat(40), landedIn: ['SH999'] },
    D2: { text: '二'.repeat(40), landedIn: [] },
    D3: { text: '三'.repeat(40), landedIn: ['SH001'] },
    D4: { text: '四'.repeat(40), landedIn: ['SH001'] },
    D5: { text: '', landedIn: ['SH001'] },
  }, { validShotIds: ['SH001'] });
  assert.equal(bad.ok, false);
  const codes = new Set(bad.issues.map((i) => i.code));
  assert.ok(codes.has('DIRECTOR_LANDED_ID_UNKNOWN'));
  assert.ok(codes.has('DIRECTOR_NOT_LANDED'));
  assert.ok(codes.has('DIRECTOR_TOTAL_OVER_LIMIT'));
  assert.ok(codes.has('DIRECTOR_D_MISSING'));
});

test('15 deriveVisualIntent returns frozen read-only V1-V5+mapping and BLOCKED when blocking incomplete', () => {
  const dc = Object.freeze(makeValidDirectorCore());
  const bk = Object.freeze(makeValidBlocking());
  const derived = deriveVisualIntent(dc, bk);
  assert.equal(derived.status, 'READY');
  assert.equal(derived.ok, true);
  assert.equal(derived.blocked, false);
  assert.ok(Object.isFrozen(derived));
  assert.ok(Object.isFrozen(derived.visualIntent));
  assert.ok(Object.isFrozen(derived.mapping));
  assert.ok(Object.isFrozen(derived.mapping.V1.sources));
  for (const v of VISUAL_INTENT_KEYS) {
    assert.ok(typeof derived[v] === 'string' && derived[v].length > 0);
    assert.ok(Array.isArray(derived.mapping[v].sources) && derived.mapping[v].sources.length >= 2);
  }
  // Mutating frozen object throws in strict mode
  assert.throws(() => { derived.V1 = 'tampered'; }, TypeError);

  // Incomplete blocking returns BLOCKED, never auto-fills
  const blocked = deriveVisualIntent(dc, { positions: '陆舟在左' });
  assert.equal(blocked.status, 'BLOCKED');
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.V1, null);
  assert.deepEqual([...blocked.missingBlockingFields], ['axis', 'cameraSide', 'movement']);
  assert.ok(Object.isFrozen(blocked));
});

test('16 buildStateLedger tracks entry->exit and validateC29 detects age drift, prop vanish/appear, posture jump, wardrobe jump', () => {
  const cleanShots = [
    {
      shotId: 'S1',
      sceneId: 'SC01',
      action: '陆舟站着护住铜炉。',
      characters: [{
        name: '陆舟',
        entryState: { posture: '站立', holding: ['铜炉'], wardrobe: '粗布短衫', ageBand: '少年' },
        exitState: { posture: '站立', holding: ['铜炉'], wardrobe: '粗布短衫', ageBand: '少年' },
      }],
    },
    {
      shotId: 'S2',
      sceneId: 'SC01',
      action: '陆舟放下铜炉坐下。',
      characters: [{
        name: '陆舟',
        entryState: { posture: '站立', holding: ['铜炉'], wardrobe: '粗布短衫', ageBand: '少年' },
        exitState: { posture: '坐姿', holding: [], wardrobe: '粗布短衫', ageBand: '少年' },
      }],
    },
  ];
  const ledger = buildStateLedger(cleanShots);
  assert.equal(ledger.entries.length, 2);
  assert.equal(ledger.ageLocks['陆舟'].baselineAgeBand, '少年');
  assert.equal(validateC29(ledger).ok, true);

  // Now inject all 4 violation types without transition cues
  const driftShots = [
    {
      shotId: 'S1',
      sceneId: 'SC01',
      action: '静静站着。',
      characters: [{ name: '陆舟', posture: '站立', holding: ['铜炉'], wardrobe: '粗布短衫', ageBand: '少年' }],
    },
    {
      shotId: 'S2',
      sceneId: 'SC01',
      action: '继续开口。',
      characters: [{ name: '陆舟', posture: '倒地', holding: ['玉佩'], wardrobe: '锦绣长袍', ageBand: '中年' }],
    },
  ];
  const res = validateC29(driftShots);
  assert.equal(res.ok, false);
  const codes = new Set(res.issues.map((i) => i.code));
  assert.ok(codes.has('AGE_BAND_DRIFT'));
  assert.ok(codes.has('HOLDING_VANISHED'));
  assert.ok(codes.has('HOLDING_APPEARED'));
  assert.ok(codes.has('POSTURE_JUMP'));
  assert.ok(codes.has('WARDROBE_JUMP'));
  assert.equal(res.issues.filter((i) => i.code === 'AGE_BAND_DRIFT')[0].severity, 'error');

  // Flashback marker downgrades age drift to warning
  const flashbackShots = [
    { shotId: 'S1', sceneId: 'SC01', characters: [{ name: '陆舟', posture: '站立', holding: [], wardrobe: '粗布', ageBand: '少年' }] },
    { shotId: 'S2', sceneId: 'SC02', flashback: true, transition: '闪回', characters: [{ name: '陆舟', posture: '站立', holding: [], wardrobe: '长袍', ageBand: '中年' }] },
  ];
  const fbRes = validateC29(flashbackShots);
  const ageIssue = fbRes.issues.find((i) => i.code === 'AGE_BAND_DRIFT');
  assert.equal(ageIssue.severity, 'warning');
});

test('17 validateFieldP0 end-to-end aggregation and Chinese report', () => {
  const script = generateScriptFromNovel(SINGLE_PARAGRAPH_CHAPTER, { title: '铜炉微温' });
  const polished = polishImportedScript(script);
  assert.equal(polished.ok, true);
  const sb = generateStoryboardFromScript(polished.script);
  const directorCore = makeValidDirectorCore({
    D1: { text: '柴房夜争铜炉，少年护物反抗旧规。', landedIn: [sb.shots[0].shotId] },
    D2: { text: '陆舟居左周伯居右，180度轴线稳定。', landedIn: [sb.shots[0].shotId, sb.shots[1].shotId] },
    D3: { text: '逼近与后撤拉开空间张力，动作带词。', landedIn: [sb.shots[1].shotId] },
    D4: { text: '煤油灯暖主光配冷暗部，颗粒感克制。', landedIn: [sb.shots[0].shotId] },
    D5: { text: '门外脚步与炉盖裂响卡点留悬念。', landedIn: [sb.shots[sb.shots.length - 1].shotId] },
  });
  const blocking = makeValidBlocking();

  const summary = validateFieldP0({
    novelText: SINGLE_PARAGRAPH_CHAPTER,
    script: polished.script,
    storyboard: sb,
    directorCore,
    blocking,
  }, { strictShotCount: false });

  assert.equal(summary.ok, true, summary.report);
  assert.equal(summary.errorCount, 0);
  assert.match(summary.report, /字段分镜 P0 综合校验报告/);
  assert.match(summary.report, /1\.生成引擎：通过/);
  assert.match(summary.report, /2\.分镜9字段：通过/);
  assert.match(summary.report, /3\.节奏时钟\/C27：通过/);
  assert.match(summary.report, /4\.D1-D5\/V1-V5\/blocking：通过/);
  assert.match(summary.report, /5\.状态栏\/年龄锁\/C29：通过/);
});

test('18 validateFieldP0 aggregates errors across sections including BLOCKED visual intent', () => {
  const brokenShot = makeValidShot();
  delete brokenShot.lighting;
  const res = validateFieldP0({
    script: { source: null, characters: [], scenes: [], dialogueCount: 1 },
    shots: [brokenShot],
    totalSec: 15,
    directorCore: { D1: '目标', D2: '轴线', D3: '动作', D4: '光色', D5: '钩子' },
    blocking: { positions: '仅有一项' },
  });
  assert.equal(res.ok, false);
  assert.ok(res.errorCount >= 6);
  assert.equal(res.sections.directorVisual.blocked, true);
  assert.match(res.report, /结论：未通过/);
  assert.match(res.report, /BLOCKED/);
  assert.equal(formatFieldP0Report(null), '无字段分镜 P0 校验结果。');
});
