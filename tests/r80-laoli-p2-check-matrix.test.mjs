import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CHECK_MATRIX_REGISTRY,
  CHECK_MATRIX_REGISTRY_BY_ID,
  EIGHT_GATE_DIMENSIONS,
  evaluateEightGateScreening,
  formatLaoliP2CheckMatrixReport,
  registrySummary,
  validateLaoliP2CheckMatrix,
} from '../src/core/laoliP2CheckMatrix.js';

const codes = (r) => r.errors.map((e) => e.code);
const warnCodes = (r) => r.warnings.map((w) => w.code);
const allCodes = (r) => r.issues.map((i) => i.code);

let seq = 0;
const shot = (over = {}) => {
  seq += 1;
  return {
    id: `镜头${seq}`,
    durationSec: 3,
    sceneId: '旧物铺',
    visual: '陈九安站在旧物铺柜台后，前景账本摊开，背景药柜与窗棂，侧光落在柜台上',
    action: '推开账本，抬头看向来人',
    expression: '眉峰压低，嘴角抿紧',
    dialogue: '这账，今天当面算清。',
    speaker: '陈九安',
    tone: '压低声音，尾音收住',
    characters: ['陈九安', '苏蔓'],
    shotSize: '中近景',
    cameraAngle: '侧45度',
    movement: '固定',
    focalLengthMm: 50,
    lighting: '窗侧光',
    narrativeGoal: '亮账本立冲突',
    ...over,
  };
};
const resetSeq = () => { seq = 0; };

const goodEpisode = () => {
  resetSeq();
  return [
    shot({ shotSize: '中景', movement: '固定', durationSec: 3, speaker: '陈九安', dialogue: '这账，今天当面算清，谁也别想赖。' }),
    shot({ shotSize: '中近景', movement: '缓慢推近', durationSec: 2.5, speaker: '苏蔓', dialogue: '我没说不认，只是数目对不上。', action: '指尖点住账本一行', expression: '眼睑微垂，呼吸放轻' }),
    shot({ shotSize: '近景', movement: '跟移', durationSec: 3, speaker: '陈九安', dialogue: '对不上，就一页一页对。', action: '翻开下一页账本', expression: '下颌收紧，视线不移' }),
    shot({ shotSize: '特写', movement: '平摇', durationSec: 2, speaker: '苏蔓', dialogue: '好，那就从第一页开始。', action: '伸手按住账页边缘', expression: '唇线抿直，眨眼变慢' }),
    shot({ shotSize: '特写', movement: '后拉', durationSec: 2.5, speaker: '陈九安', dialogue: '第一页，三年前的旧账。', action: '指腹划过一行墨迹', expression: '眉心微蹙，喉结滚动' }),
    shot({ shotSize: '中全景', movement: '手持', durationSec: 3, speaker: '苏蔓', dialogue: '旧账我认，新账另算。', action: '绕过柜台站到窗边', expression: '肩线放松，目光转向窗外' }),
  ];
};

test('注册表 C1-C41 齐全不缺号，字段与 coveredBy 分布完整', () => {
  assert.equal(CHECK_MATRIX_REGISTRY.length, 41);
  assert.deepEqual(
    CHECK_MATRIX_REGISTRY.map((r) => r.id),
    Array.from({ length: 41 }, (_, i) => `C${i + 1}`),
  );
  for (const r of CHECK_MATRIX_REGISTRY) {
    assert.ok(r.name && /[\u4e00-\u9fff]/.test(r.name), `${r.id} 中文名`);
    assert.ok(['FAIL', 'WARN', 'FAIL/WARN'].includes(r.severity), `${r.id} severity`);
    assert.ok(r.coveredBy, `${r.id} coveredBy`);
    assert.ok(r.note, `${r.id} note 说明`);
  }
  const summary = registrySummary();
  assert.equal(summary.total, 41);
  assert.equal(summary.longTail, 23);
  assert.equal(summary.coveredElsewhere, 12);
  assert.equal(summary.notApplicable, 6);
  // 高频致命条已在 P0/P1 覆盖，不在本模块重复判
  assert.equal(CHECK_MATRIX_REGISTRY_BY_ID.C17.coveredBy, 'laoliP1CameraPrevis'); // C17b
  assert.equal(CHECK_MATRIX_REGISTRY_BY_ID.C27.coveredBy, 'laoliP0Pipeline');
  assert.equal(CHECK_MATRIX_REGISTRY_BY_ID.C28.coveredBy, 'laoliP1DialogueFact');
  assert.equal(CHECK_MATRIX_REGISTRY_BY_ID.C29.coveredBy, 'laoliP0Pipeline');
  assert.equal(CHECK_MATRIX_REGISTRY_BY_ID.C32.coveredBy, 'laoliP2CheckMatrix');
  assert.equal(CHECK_MATRIX_REGISTRY_BY_ID.C9.coveredBy, 'sensitiveRewrite');
  for (const id of ['C4', 'C5', 'C8', 'C23', 'C24', 'C31']) {
    assert.equal(CHECK_MATRIX_REGISTRY_BY_ID[id].coveredBy, 'notApplicable', id);
  }
});

test('合规分镜全过：ok、无 error/warning、八重通过率 100%', () => {
  const r = validateLaoliP2CheckMatrix(goodEpisode());
  assert.equal(r.ok, true, r.report);
  assert.equal(r.errors.length, 0);
  assert.equal(r.warnings.length, 0, r.report);
  assert.equal(r.summary.eightGate.dimensionPassRate, 1);
  assert.equal(r.summary.eightGate.shotPassRate, 1);
  assert.match(r.report, /P2-C 机检矩阵/);
  assert.match(r.report, /注册表：C1-C41 共 41 条/);
});

test('C3 编号连续性与时间轴：跳号/重复/断档/重叠均为 error', () => {
  resetSeq();
  const gap = validateLaoliP2CheckMatrix([shot(), shot(), shot({ id: '镜头5' })]);
  assert.ok(codes(gap).includes('C3_SHOT_NUMBER_GAP'));
  resetSeq();
  const dup = validateLaoliP2CheckMatrix([shot(), shot({ id: '镜头1' })]);
  assert.ok(codes(dup).includes('C3_DUPLICATE_SHOT_NUMBER'));
  resetSeq();
  const timeline = validateLaoliP2CheckMatrix([
    shot({ startSec: 0, durationSec: 3 }),
    shot({ startSec: 4, durationSec: 3 }),
    shot({ startSec: 6, durationSec: 3 }),
  ]);
  assert.ok(codes(timeline).includes('C3_TIMELINE_GAP'));
  assert.ok(codes(timeline).includes('C3_TIMELINE_OVERLAP'));
});

test('C1 时长总和偏差 / C6 画幅不一致 error、构图词越界 warning', () => {
  const dev = validateLaoliP2CheckMatrix(goodEpisode(), { targetDurationSec: 30 });
  assert.ok(codes(dev).includes('C1_DURATION_DEVIATION'));
  const devWarn = validateLaoliP2CheckMatrix(goodEpisode(), { targetDurationSec: 18 });
  assert.ok(warnCodes(devWarn).includes('C1_DURATION_DEVIATION'));
  resetSeq();
  const aspect = validateLaoliP2CheckMatrix([
    shot({ aspectRatio: '16:9' }),
    shot({ aspectRatio: '9:16', speaker: '苏蔓' }),
  ]);
  assert.ok(codes(aspect).includes('C6_ASPECT_MISMATCH'));
  resetSeq();
  const bleed = validateLaoliP2CheckMatrix([
    shot({ aspectRatio: '9:16', visual: '陈九安站在柜台后，背景药柜，三分线左右站位，侧光' }),
  ]);
  assert.ok(warnCodes(bleed).includes('C6_COMPOSITION_WORD_BLEED'));
});

test('C7 提示词段数格式 / C11 残留栏 / C12 占位与禁用词 error', () => {
  resetSeq();
  const parts = validateLaoliP2CheckMatrix([
    shot({ promptSegments: [{ heading: '画面', text: '柜台与药柜' }, { heading: '画面', text: '' }] }),
  ], { expectedPromptSegments: 3 });
  assert.ok(codes(parts).includes('C7_PROMPT_SEGMENT_COUNT'));
  assert.ok(codes(parts).includes('C7_PROMPT_SEGMENT_EMPTY'));
  assert.ok(warnCodes(parts).includes('C7_PROMPT_SEGMENT_DUPLICATE_HEADING'));
  resetSeq();
  const stale = validateLaoliP2CheckMatrix([shot({ prompt: '【接续状态】上一段末态' })]);
  assert.ok(codes(stale).includes('C11_STALE_CONTINUITY_BLOCK'));
  resetSeq();
  const placeholder = validateLaoliP2CheckMatrix([shot({ visual: '某角色站在柜台后，背景药柜，侧光' })]);
  assert.ok(codes(placeholder).includes('C12_PLACEHOLDER_RESIDUE'));
  resetSeq();
  const forbidden = validateLaoliP2CheckMatrix(
    [shot({ visual: '陈九安站在柜台后，背景药柜，出现违禁画面词，侧光' })],
    { forbiddenWords: ['违禁画面词'] },
  );
  assert.ok(codes(forbidden).includes('C12_FORBIDDEN_WORD'));
  resetSeq();
  const ruleWord = validateLaoliP2CheckMatrix([shot({ prompt: '此处换机位后继续' })]);
  assert.ok(warnCodes(ruleWord).includes('C12_WORKFLOW_WORD_LEAK'));
});

test('C14 画外声：OS 开口 error、配额 warning；C15 拉伸凑时与打戏豁免', () => {
  resetSeq();
  const os = validateLaoliP2CheckMatrix([
    shot({ isOS: true, visual: '陈九安站在柜台后张嘴说话，背景药柜，侧光' }),
    shot({ isOS: true, speaker: '苏蔓' }),
    shot({ isOS: true }),
    shot({ isVO: true, speaker: '苏蔓' }),
    shot({ isVO: true }),
  ]);
  assert.ok(codes(os).includes('C14_OS_MOUTH_OPEN'));
  assert.ok(warnCodes(os).includes('C14_OS_QUOTA_EXCEEDED'));
  assert.ok(warnCodes(os).includes('C14_VO_QUOTA_EXCEEDED'));
  resetSeq();
  const stretch = validateLaoliP2CheckMatrix([
    shot({ dialogue: '', speaker: '', durationSec: 7 }),
    shot({ dialogue: '', speaker: '', durationSec: 6, movement: '跟移' }),
  ]);
  assert.ok(warnCodes(stretch).includes('C15_SILENT_SHOT_STRETCHED'));
  assert.ok(warnCodes(stretch).includes('C15_SILENT_SEGMENT_STRETCHED'));
  resetSeq();
  const combat = validateLaoliP2CheckMatrix([
    shot({ dialogue: '', speaker: '', durationSec: 7, route: 'combat', action: '挥刀劈开木箱' }),
  ]);
  assert.ok(!warnCodes(combat).includes('C15_SILENT_SHOT_STRETCHED'));
});

test('C16 对白语气：缺失占比/空泛词/强情绪配闲适动作 warning', () => {
  resetSeq();
  const r = validateLaoliP2CheckMatrix([
    shot({ tone: '' }),
    shot({ tone: '开心', speaker: '苏蔓' }),
    shot({ tone: '厉声宣判', action: '把玩着铜钱' }),
  ]);
  assert.ok(warnCodes(r).includes('C16C_TONE_VAGUE'));
  assert.ok(warnCodes(r).includes('C16D_TONE_ACTION_CONFLICT'));
  resetSeq();
  const missing = validateLaoliP2CheckMatrix([shot({ tone: '' }), shot({ tone: '', speaker: '苏蔓' })]);
  assert.ok(warnCodes(missing).includes('C16B_TONE_MISSING_RATIO'));
});

test('C17 人物账补充：摆位未入画/缺锚点/跨段漂移/新面孔 warning', () => {
  resetSeq();
  const seg = (id, placed, shotsInSeg, over = {}) => ({
    id, sceneId: '旧物铺', blocking: placed, shots: shotsInSeg, bridge: '承接上段话头', ...over,
  });
  const r = validateLaoliP2CheckMatrix({
    segments: [
      seg('段1', [
        { name: '陈九安', position: '柜台后', backgroundAnchor: '背靠药柜' },
        { name: '苏蔓', position: '柜台前' },
        { name: '老掌柜', position: '门边', backgroundAnchor: '身后门框' },
      ], [shot(), shot({ speaker: '苏蔓', movement: '跟移' })]),
      seg('段2', [
        { name: '陈九安', position: '窗边', backgroundAnchor: '背靠窗棂' },
        { name: '苏蔓', position: '柜台前', backgroundAnchor: '身后货架' },
        { name: '新客人', position: '门边', backgroundAnchor: '身后门框' },
      ], [shot({ movement: '平摇' }), shot({ speaker: '苏蔓', movement: '后拉' })]),
    ],
  });
  assert.ok(warnCodes(r).includes('C17_PLACED_NOT_IN_FRAME'));
  assert.ok(warnCodes(r).includes('C17C_BACKGROUND_ANCHOR_MISSING'));
  assert.ok(warnCodes(r).includes('C17D_PLACEMENT_DRIFT'));
  assert.ok(warnCodes(r).includes('C17E_NEW_FACE_UNEXPLAINED'));
});

test('C18/C19/C20 机位与主体长尾', () => {
  resetSeq();
  const unmotivated = validateLaoliP2CheckMatrix([shot({ movement: '无动机乱晃' })]);
  assert.ok(codes(unmotivated).includes('C18I_UNMOTIVATED_MOVEMENT'));
  resetSeq();
  const misc = validateLaoliP2CheckMatrix([
    shot({ movement: '', shotSize: '特写', visual: '陈九安全身站在柜台后，背景药柜，侧光，不发光' }),
    shot({ speaker: '苏蔓', movement: '固定' }),
    shot({ movement: '固定' }),
    shot({ speaker: '苏蔓', movement: '固定' }),
  ]);
  assert.ok(warnCodes(misc).includes('C18G_MOVEMENT_MISSING'));
  assert.ok(warnCodes(misc).includes('C18F_SCALE_OVERFLOW'));
  assert.ok(warnCodes(misc).includes('C19A_BARE_BAN_WORD'));
  assert.ok(warnCodes(misc).includes('C18J_FIXED_SHOTS_EXCESSIVE'));
  resetSeq();
  const c20 = validateLaoliP2CheckMatrix([
    shot({ characters: ['陈九安'], visual: '这只手按在账本上，苏蔓站在背景药柜前，侧光' }),
    shot({ speaker: '苏蔓', visual: '后肩过左肩，左前景是肩背，背景窗棂，侧光', movement: '跟移' }),
    shot({ shotSize: '手部特写', movement: '平摇' }),
  ]);
  assert.ok(warnCodes(c20).includes('C20B_DANGLING_PRONOUN'));
  assert.ok(warnCodes(c20).includes('C20F_SINGLE_SHOT_NAMES_OFFSCREEN'));
  assert.ok(warnCodes(c20).includes('C20E_OTS_FOREGROUND_SIDE_WRONG'));
  assert.ok(warnCodes(c20).includes('C20K_HAND_CLOSEUP_WITH_DIALOGUE'));
});

test('C25 表演词表 / C32 三要素与空洞 / C33 焦段 / C35 层次 / C36 / C39', () => {
  resetSeq();
  const perf = validateLaoliP2CheckMatrix([
    shot({ expression: '面无表情，眼神凌厉', visual: '陈九安站在柜台后，众人同时转头，背景药柜，侧光' }),
    shot({ speaker: '苏蔓', expression: '机械微笑', movement: '跟移' }),
    shot({ shotSize: '特写', action: '挥臂跨步大喊', movement: '平摇' }),
  ]);
  assert.ok(warnCodes(perf).includes('C25A_ABSTRACT_EXPRESSION'));
  assert.ok(warnCodes(perf).includes('C25B_GROUP_SYNC_WORD'));
  assert.ok(warnCodes(perf).includes('C25C_FAKE_ACTING_WORD'));
  assert.ok(warnCodes(perf).includes('C25D_CLOSEUP_ACTION_OVERLOAD'));
  resetSeq();
  const picture = validateLaoliP2CheckMatrix([
    shot({ visual: '他站在那里看着远方发呆', lighting: '', focalLengthMm: null, background: '' }),
  ]);
  assert.ok(warnCodes(picture).includes('C32_PICTURE_ELEMENTS_MISSING'));
  assert.ok(warnCodes(picture).includes('C32_VISUAL_HOLLOW'));
  assert.ok(warnCodes(picture).includes('C33_FOCAL_LENGTH_MISSING'));
  // 段级光影基准继承：镜行只判背景
  resetSeq();
  const inherited = validateLaoliP2CheckMatrix({
    segments: [{
      id: '段1', lighting: '黄昏窗侧光为段级基准',
      shots: [shot({ lighting: '', visual: '陈九安站在柜台后，背景药柜与窗棂' })],
    }],
  });
  assert.ok(!warnCodes(inherited).includes('C32_PICTURE_ELEMENTS_MISSING'));
  resetSeq();
  const depth = validateLaoliP2CheckMatrix([
    shot({ visual: '陈九安与苏蔓站在柜台两侧，药柜在后，侧光' }),
    shot({ speaker: '苏蔓', durationSec: 7, action: '手指从门框一路摸到窗沿', movement: '跟移' }),
  ]);
  assert.ok(warnCodes(depth).includes('C35_MULTI_CHARACTER_NO_DEPTH'));
  assert.ok(warnCodes(depth).includes('C36_LONG_SHOT_CONTINUOUS_PATH'));
  resetSeq();
  const portraitEmpty = validateLaoliP2CheckMatrix({
    aspectRatio: '9:16',
    shots: [shot({ isEmpty: true, characters: [], dialogue: '', speaker: '', expression: '', narrativeGoal: '', visual: '空镜，旧物铺门面与招牌，晨光' })],
  });
  assert.ok(warnCodes(portraitEmpty).includes('C39_PORTRAIT_EMPTY_SHOT'));
  resetSeq();
  const landscapeEmpty = validateLaoliP2CheckMatrix({
    aspectRatio: '16:9',
    shots: [shot({ isEmpty: true, intentionalEmpty: true, characters: [], dialogue: '', speaker: '', expression: '', narrativeGoal: '空镜交代时空', visual: '空镜，旧物铺门面与招牌，晨光' })],
  });
  assert.ok(!warnCodes(landscapeEmpty).includes('C39_PORTRAIT_EMPTY_SHOT'));
});

test('C34 素材编号引用不存在 error / C26 锚点 / C30l 特写三人 error', () => {
  resetSeq();
  const missingRef = validateLaoliP2CheckMatrix(
    { assets: [{ id: 'CHR-001' }], shots: [shot({ assetRefs: ['CHR-001', 'CHR-999'] })] },
  );
  assert.ok(codes(missingRef).includes('C34_ASSET_REF_NOT_FOUND'));
  assert.equal(missingRef.errors.filter((e) => e.code === 'C34_ASSET_REF_NOT_FOUND').length, 1);
  resetSeq();
  const noSection = validateLaoliP2CheckMatrix([shot({ assetRefs: ['SCN-01'] })]);
  assert.ok(warnCodes(noSection).includes('C34_ASSET_SECTION_MISSING'));
  resetSeq();
  const anchors = validateLaoliP2CheckMatrix({
    characters: [{ name: '陈九安' }, { name: '苏蔓', appearance: '青布长衫', voice: '清亮女声' }],
    shots: [shot()],
  }, { requireWorldAnchor: true });
  assert.ok(warnCodes(anchors).includes('C26D_APPEARANCE_ANCHOR_MISSING'));
  assert.ok(warnCodes(anchors).includes('C30C_VOICE_LOCK_MISSING'));
  assert.ok(warnCodes(anchors).includes('C26A_WORLD_ANCHOR_MISSING'));
  resetSeq();
  const crowdClose = validateLaoliP2CheckMatrix([
    shot({ shotSize: '特写', characters: ['陈九安', '苏蔓', '老掌柜'] }),
  ]);
  assert.ok(codes(crowdClose).includes('C30L_CLOSEUP_TOO_MANY_PEOPLE'));
});

test('C27 补充：严格密度/开口次数/同人连占/全跳过元告警', () => {
  resetSeq();
  const thin = validateLaoliP2CheckMatrix([
    shot({ durationSec: 5, dialogue: '嗯。' }),
    shot({ durationSec: 5, dialogue: '哦。', speaker: '陈九安', movement: '跟移' }),
    shot({ durationSec: 5, dialogue: '好。', speaker: '陈九安', movement: '平摇' }),
  ]);
  assert.ok(warnCodes(thin).includes('C27B_DIALOGUE_DENSITY_STRICT_LOW'));
  assert.ok(warnCodes(thin).includes('C27D_SAME_SPEAKER_DOMINATES'));
  resetSeq();
  const fewOpenings = validateLaoliP2CheckMatrix([
    shot({ durationSec: 8, dialogue: '这笔账从三年前说起，一笔一笔都记在账本上，谁也别想赖掉。' }),
    shot({ durationSec: 8, dialogue: '我认旧账，但新账的数目必须重新对过才行。', speaker: '苏蔓', movement: '跟移' }),
  ]);
  assert.ok(warnCodes(fewOpenings).includes('C27C_OPENINGS_TOO_FEW'));
  resetSeq();
  const allSkipped = validateLaoliP2CheckMatrix({
    segments: [
      { id: '段1', route: 'combat', bridge: '承接', shots: [shot({ durationSec: 12, route: 'combat' })] },
      { id: '段2', intent: '静场宣判段', bridge: '承接', shots: [shot({ durationSec: 12, speaker: '苏蔓', movement: '跟移' })] },
    ],
  });
  assert.ok(warnCodes(allSkipped).includes('C27X_ALL_SEGMENTS_SKIPPED'));
});

test('C37 群体同动 / C38 段间桥接 / C40 触发门 / C41 旧口径与追述豁免', () => {
  resetSeq();
  const group = validateLaoliP2CheckMatrix([
    shot({ visual: '陈九安站在柜台后，两个男生在背景抬手起哄，药柜与窗棂，侧光' }),
  ]);
  assert.ok(warnCodes(group).includes('C37_GROUP_ACTION_UNNAMED'));
  resetSeq();
  const bridge = validateLaoliP2CheckMatrix({
    segments: [
      { id: '段1', shots: [shot()] },
      { id: '段2', shots: [shot({ speaker: '苏蔓', movement: '跟移' })] },
    ],
  });
  assert.ok(warnCodes(bridge).includes('C38_SEGMENT_BRIDGE_MISSING'));
  assert.ok(warnCodes(bridge).includes('C11B_TAIL_FREEZE_MISSING'));
  resetSeq();
  const crowdGate = validateLaoliP2CheckMatrix({
    segments: [{
      id: '段1', sceneId: '教室', bridge: '承接',
      crowd: [{ name: '同学甲' }, { name: '同学乙' }, { name: '同学丙', task: '低头记笔记' }],
      shots: [shot({ sceneId: '教室', visual: '陈九安站在讲台前，背景黑板与课桌，侧光' })],
    }],
  });
  assert.ok(warnCodes(crowdGate).includes('C40A_BARE_PRESENCE'));
  assert.ok(warnCodes(crowdGate).includes('C40C_TASK_MISSING_RATIO'));
  // 密闭双人戏关门：无 crowd 数据不报群像事务
  resetSeq();
  const closedGate = validateLaoliP2CheckMatrix([shot()]);
  assert.ok(!allCodes(closedGate).some((code) => code.startsWith('C40A') || code.startsWith('C40C')));
  resetSeq();
  const legacy = validateLaoliP2CheckMatrix([shot({ prompt: '约束：单镜 3~5s，一组 3~4 镜' })]);
  assert.ok(warnCodes(legacy).includes('C41_LEGACY_CONSTRAINT_RESIDUE'));
  resetSeq();
  const retrospective = validateLaoliP2CheckMatrix([shot({ prompt: '旧口径单镜 3~5s 已废止，不再采用' })]);
  assert.ok(!warnCodes(retrospective).includes('C41_LEGACY_CONSTRAINT_RESIDUE'));
});

test('C10 单镜过长 / C2d 短镜过载 / C21d C22d 打戏结构 / C18m 接力段缝', () => {
  resetSeq();
  const long = validateLaoliP2CheckMatrix([shot({ durationSec: 8 })]);
  assert.ok(warnCodes(long).includes('C10_SHOT_TOO_LONG'));
  resetSeq();
  const overload = validateLaoliP2CheckMatrix([shot({ durationSec: 1.5, action: '奔跑横穿整个集市' })]);
  assert.ok(warnCodes(overload).includes('C2D_SHORT_SHOT_OVERLOAD'));
  resetSeq();
  const combat = validateLaoliP2CheckMatrix({
    segments: [{
      id: '段1', route: 'combat', bridge: '承接',
      shots: [1, 2, 3, 4].map((i) => shot({
        route: 'combat', shotSize: '特写', cameraAngle: '平视', movement: '手持',
        dialogue: '', speaker: '', action: `挥刀格挡第${i}招`, narrativeGoal: '攻守推进',
      })),
    }],
  });
  assert.ok(warnCodes(combat).includes('C21D_COMBAT_FRAMING_UNCHANGED'));
  assert.ok(warnCodes(combat).includes('C22D_COMBAT_FACE_HUGGING'));
  assert.ok(warnCodes(combat).includes('C22D_COMBAT_FULL_BODY_INSUFFICIENT'));
  resetSeq();
  const seam = validateLaoliP2CheckMatrix({
    segments: [
      { id: '段1', shots: [shot({ shotSize: '全景' })] },
      { id: '段2', relayDecision: 'relay', bridge: '尾帧接力', shots: [shot({ shotSize: '特写', speaker: '苏蔓', movement: '跟移' })] },
    ],
  });
  assert.ok(warnCodes(seam).includes('C18M_SEGMENT_SEAM_SCALE_DROP'));
});

test('八重筛选：八维度齐全，硬维度不过 error、软维度 warning、通过率汇总', () => {
  assert.equal(EIGHT_GATE_DIMENSIONS.length, 8);
  assert.deepEqual(
    EIGHT_GATE_DIMENSIONS.filter((d) => d.hard).map((d) => d.key),
    ['scene_fit', 'performance', 'continuity'],
  );
  // 表演三要素缺失：无叙事无台词 + 无表情 → 硬维度 error
  resetSeq();
  const waste = validateLaoliP2CheckMatrix([
    shot({ dialogue: '', speaker: '', narrativeGoal: '', expression: '', action: '站着' }),
  ]);
  assert.equal(waste.ok, false);
  assert.ok(codes(waste).includes('EIGHT_GATE_PERFORMANCE'));
  const wasteGate = waste.eightGate.shots[0];
  assert.equal(wasteGate.dimensions.length, 8);
  assert.ok(wasteGate.hardFailures.includes('performance'));
  assert.match(wasteGate.dimensions.find((d) => d.key === 'performance').reason, /叙事/);
  // 场景适配硬维度：机位不可达
  resetSeq();
  const physics = validateLaoliP2CheckMatrix([shot({ physics: { cameraReachable: false } })]);
  assert.ok(codes(physics).includes('EIGHT_GATE_SCENE_FIT'));
  // 衔接硬维度：越轴
  resetSeq();
  const axis = validateLaoliP2CheckMatrix([shot(), shot({ speaker: '苏蔓', movement: '跟移', axisCrossing: true })]);
  assert.ok(codes(axis).includes('EIGHT_GATE_CONTINUITY'));
  // 情绪匹配软维度：只 warning 不阻断
  resetSeq();
  const emotion = validateLaoliP2CheckMatrix([
    shot({ emotion: '孤独落寞', shotSize: '特写', movement: '手持剧烈晃动' }),
  ]);
  assert.ok(warnCodes(emotion).includes('EIGHT_GATE_EMOTION_MATCH'));
  assert.ok(!codes(emotion).includes('EIGHT_GATE_EMOTION_MATCH'));
  // 独立调用与通过率
  const gate = evaluateEightGateScreening(goodEpisode());
  assert.equal(gate.summary.shotCount, 6);
  assert.equal(gate.summary.dimensionPassRate, 1);
  assert.equal(gate.summary.byDimension.performance.passRate, 1);
  assert.equal(gate.summary.byDimension.performance.hard, true);
});

test('聚合形状对齐 P1：ok/errors/warnings/summary/report，空输入防假 PASS', () => {
  const empty = validateLaoliP2CheckMatrix([]);
  assert.equal(empty.ok, false);
  assert.ok(codes(empty).includes('NO_SHOTS'));
  const r = validateLaoliP2CheckMatrix(goodEpisode(), { eightGate: false });
  assert.equal(r.eightGate, null);
  assert.equal(typeof r.report, 'string');
  assert.equal(r.summary.shotCount, 6);
  assert.equal(r.registrySummary.total, 41);
  assert.ok(r.skippedRules.some((s) => s.ruleId === 'C23'));
  assert.equal(formatLaoliP2CheckMatrixReport(r), r.report);
  assert.match(formatLaoliP2CheckMatrixReport(goodEpisode()), /总判定：通过/);
});
