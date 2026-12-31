import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BIBLE_GATES,
  BREATHING_CONDITIONS,
  COMPLIANCE_CATEGORIES,
  EPISODE_ROUNDS,
  IP_GATES,
  FIELD_P2_LIMITS,
  MARKETS,
  RHYTHM_GEARS,
  complianceSeverityFor,
  validateBibleGates,
  validateCompliance,
  validateEpisodePlan,
  validateEpisodeRounds,
  validateIpGates,
  validateFieldP2,
  validateShootability,
} from '../src/core/fieldP2IpCompliance.js';

const codes = (r) => r.errors.map((e) => e.code);
const warnCodes = (r) => r.warnings.map((w) => w.code);

/** 按门清单生成一份全过清单：每门独立文本 + 独立证据引用。 */
const fullChecklist = (defs, over = {}) => ({
  gates: Object.fromEntries(defs.map((def, i) => [def.gateId, {
    text: `${def.label}已落具体设计：第 ${i + 1} 项有可执行内容与下游约束说明`,
    evidence: [`SRC-${String(i + 1).padStart(3, '0')}:第${i + 1}章范围`],
    ...(over[def.gateId] || {}),
  }])),
});

const goodEpisodes = () => Array.from({ length: 6 }, (_, i) => ({
  episodeNo: i + 1,
  durationSeconds: 90,
  rhythmGear: 'short_video_dense',
  intensity: i === 2 ? 'climax' : 'normal',
  openingHook: i === 0 ? '开场三秒退婚冲突砸脸' : undefined,
  hook: `第${i + 1}集尾钩子落在未揭晓印章`,
  localPayoff: `第${i + 1}集局部兑现一次`,
  conflictSignature: `压力${i}×解决${i}`,
  breathingBeats: i === 2
    ? [{ condition: 'emotion_change', note: '高潮后主角情绪由怒转定' }] : [],
}));

const goodScript = () => ({
  knownTerms: ['祖传账本'],
  scenes: [
    {
      sceneId: 'S1', location: '祠堂', time: '日', characters: ['陈九安', '族长'],
      elements: [
        { kind: 'action', text: '陈九安负手立于堂中，下巴微抬，目光越过众人落在主位' },
        { kind: 'dialogue', speaker: '族长', text: '祖传账本今日必须交出来。' },
        { kind: 'action', text: '陈九安从族长手中接过祖传账本，翻开第一页' },
        { kind: 'dialogue', speaker: '陈九安', text: '什么祖传账本？这页分明是新写的。' },
      ],
    },
    {
      sceneId: 'S2', location: '祠堂外石阶', time: '黄昏', characters: ['陈九安'],
      elements: [
        { kind: 'action', text: '陈九安走出祠堂，停步回头看向匾额' },
        { kind: 'monologue', speaker: '陈九安', text: '这一页，必须查清。' },
      ],
    },
  ],
});

test('常量清单：IP 12 门 / 圣经 15 门 / 分集九轮 / 节奏四档 / 呼吸六条件', () => {
  assert.equal(IP_GATES.length, 12);
  assert.equal(BIBLE_GATES.length, 15);
  assert.equal(EPISODE_ROUNDS.length, 9);
  assert.equal(RHYTHM_GEARS.length, 4);
  assert.equal(BREATHING_CONDITIONS.length, 6);
  assert.deepEqual(MARKETS, ['domestic', 'overseas', 'both']);
  assert.ok(IP_GATES.some((g) => g.label.includes('喜爱路径')));
  assert.ok(IP_GATES.some((g) => g.label.includes('记忆点')));
  assert.ok(IP_GATES.some((g) => g.label.includes('视觉包装')));
  assert.ok(BIBLE_GATES.some((g) => g.label.includes('系列架构')));
  assert.ok(BIBLE_GATES.some((g) => g.label.includes('改编蓝图')));
  assert.ok(BIBLE_GATES.some((g) => g.label.includes('容量诊断')));
  assert.equal(FIELD_P2_LIMITS.durationMinSeconds, 60);
  assert.equal(FIELD_P2_LIMITS.durationMaxSeconds, 180);
});

test('IP 12 门全过：completeness 12/12，report 中文', () => {
  const r = validateIpGates(fullChecklist(IP_GATES));
  assert.equal(r.ok, true);
  assert.deepEqual(r.errors, []);
  assert.equal(r.completeness.passed, 12);
  assert.equal(r.completeness.total, 12);
  assert.equal(r.completeness.ratio, 1);
  assert.match(r.report, /IP 12 门清单校验：12\/12/);
});

test('IP 缺门 error + completeness 记缺项', () => {
  const input = fullChecklist(IP_GATES);
  delete input.gates.audience_affection_path;
  const r = validateIpGates(input);
  assert.equal(r.ok, false);
  assert.ok(codes(r).includes('MISSING_GATE'));
  assert.deepEqual(r.completeness.missing, ['audience_affection_path']);
  assert.equal(r.completeness.passed, 11);
});

test('占位空话（待定/TBD）error，缺证据 error', () => {
  const r = validateIpGates(fullChecklist(IP_GATES, {
    visual_recognition: { text: '待定', evidence: ['SRC-001'] },
    character_distinctiveness: { text: 'TBD', evidence: ['SRC-002'] },
    relationship_specificity: { evidence: [] },
  }));
  assert.equal(r.ok, false);
  assert.equal(codes(r).filter((c) => c === 'PLACEHOLDER_GATE').length, 2);
  assert.ok(codes(r).includes('MISSING_EVIDENCE'));
});

test('自报 FAIL 与未清退回标记 error；中文别名键可填', () => {
  const input = fullChecklist(IP_GATES, {
    source_fidelity: { status: 'REVISE' },
  });
  input.failureFlags = ['GENERIC_LIKABILITY'];
  const r = validateIpGates(input);
  assert.ok(codes(r).includes('GATE_DECLARED_FAIL'));
  assert.ok(codes(r).includes('UNRESOLVED_FAILURE_FLAGS'));

  const aliasInput = fullChecklist(IP_GATES);
  aliasInput.gates['喜爱路径'] = aliasInput.gates.audience_affection_path;
  delete aliasInput.gates.audience_affection_path;
  assert.equal(validateIpGates(aliasInput).ok, true);
});

test('防凑数：复制文本与证据跨门复用 warning', () => {
  const same = { text: '同一段说明复制到每一门凑数使用啊', evidence: ['SRC-999'] };
  const r = validateIpGates({
    gates: Object.fromEntries(IP_GATES.map((g) => [g.gateId, { ...same }])),
  });
  assert.ok(warnCodes(r).includes('DUPLICATE_GATE_TEXT'));
  assert.ok(warnCodes(r).includes('EVIDENCE_REUSED_ACROSS_GATES'));
});

test('演化容量只声明一侧盲区 warning', () => {
  const r = validateIpGates(fullChecklist(IP_GATES, {
    evolution_capacity: { abilityStart: '只会看账，不懂法器' },
  }));
  assert.ok(warnCodes(r).includes('EVOLUTION_BLIND_SPOT_UNDECLARED'));
});

test('圣经 15 门全过 + 容量诊断区间校验', () => {
  const good = validateBibleGates({
    ...fullChecklist(BIBLE_GATES),
    capacity: { rangeMin: 40, rangeMax: 60, recommended: 50, exactCountLocked: false },
  });
  assert.equal(good.ok, true);
  assert.equal(good.completeness.passed, 15);

  const bad = validateBibleGates({
    ...fullChecklist(BIBLE_GATES),
    capacity: { rangeMin: 40, rangeMax: 60, recommended: 80, exactCountLocked: true },
  });
  assert.equal(bad.ok, false);
  assert.ok(codes(bad).includes('CAPACITY_RECOMMENDED_OUT_OF_RANGE'));
  assert.ok(codes(bad).includes('CAPACITY_EXACT_LOCKED_EARLY'));
});

test('分集九轮全过与缺轮 error', () => {
  assert.equal(validateEpisodeRounds(fullChecklist(EPISODE_ROUNDS)).ok, true);
  const input = fullChecklist(EPISODE_ROUNDS);
  delete input.gates.three_viewer_final_review;
  const r = validateEpisodeRounds(input);
  assert.equal(r.ok, false);
  assert.ok(codes(r).includes('MISSING_GATE'));
  assert.equal(r.completeness.total, 9);
});

test('分集计划正常：九轮+节奏档+付费卡点全齐', () => {
  const r = validateEpisodePlan({
    rounds: fullChecklist(EPISODE_ROUNDS),
    rhythmGear: '短视频中高密度',
    paywallEpisodes: [6],
    episodes: goodEpisodes(),
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.errors, []);
  assert.equal(r.completeness.passed, 9);
  assert.deepEqual(r.summary.paywallEpisodes, [6]);
});

test('集长越界 error、带豁免降 warning、偏离目标 warning', () => {
  const episodes = goodEpisodes();
  episodes[1].durationSeconds = 240;
  episodes[2].durationSeconds = 200;
  episodes[2].durationWaiver = '完整清算单元不可切断';
  episodes[3].durationSeconds = 130; // 偏离 90 超 30%
  const r = validateEpisodePlan({ rhythmGear: 'short_video_dense', paywallEpisodes: [6], episodes });
  assert.equal(r.ok, false);
  assert.equal(codes(r).filter((c) => c === 'EPISODE_DURATION_OUT_OF_RANGE').length, 1);
  assert.ok(warnCodes(r).includes('EPISODE_DURATION_OUT_OF_RANGE'));
  assert.ok(warnCodes(r).includes('EPISODE_DURATION_DEVIATION'));
});

test('付费卡点缺失/卡点集无钩子 warning，非法节奏档 error', () => {
  const episodes = goodEpisodes();
  const noPaywall = validateEpisodePlan({ rhythmGear: 'short_video_dense', episodes });
  assert.ok(warnCodes(noPaywall).includes('PAYWALL_MISSING'));

  episodes[5].hook = '';
  episodes[5].localPayoff = '';
  const badHook = validateEpisodePlan({
    rhythmGear: '不存在的档位', paywallEpisodes: [6, 99], episodes,
  });
  assert.ok(codes(badHook).includes('INVALID_RHYTHM_GEAR'));
  assert.ok(warnCodes(badHook).includes('PAYWALL_HOOK_MISSING'));
  assert.ok(warnCodes(badHook).includes('PAYWALL_EPISODE_NOT_FOUND'));
});

test('连续高潮无呼吸、呼吸无条件、冲突公式重复、开场钩子缺失 warning', () => {
  const episodes = goodEpisodes().map((ep, i) => ({
    ...ep,
    intensity: 'climax',
    breathingBeats: i === 0 ? [{ condition: '', note: '' }] : [],
    conflictSignature: '被轻视×亮身份',
    openingHook: undefined,
    hook: i === 0 ? '' : ep.hook,
  }));
  const r = validateEpisodePlan({ rhythmGear: 'high_density_hook', paywallEpisodes: [6], episodes });
  assert.ok(warnCodes(r).includes('CLIMAX_STREAK_NO_BREATHING'));
  assert.ok(warnCodes(r).includes('BREATHING_WITHOUT_CONDITION'));
  assert.ok(warnCodes(r).includes('CONFLICT_FORMULA_REPEAT'));
  assert.ok(warnCodes(r).includes('OPENING_HOOK_MISSING'));
});

test('镜头红线：单镜超长 warning；无节奏档 warning', () => {
  const episodes = goodEpisodes().map((ep) => ({ ...ep, rhythmGear: undefined }));
  episodes[0].shots = [{ durationSeconds: 20 }];
  const r = validateEpisodePlan({ paywallEpisodes: [6], episodes });
  assert.ok(warnCodes(r).includes('LONG_SHOT_RED_LINE'));
  assert.ok(warnCodes(r).includes('RHYTHM_GEAR_MISSING'));
  assert.ok(warnCodes(r).includes('ROUNDS_MISSING'));
});

test('E37-40 正常剧本全过（已知专名反问不误报）', () => {
  const r = validateShootability(goodScript());
  assert.equal(r.ok, true);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
});

test('E37 否定式伪动作 error；台词引号内不扫', () => {
  const r = validateShootability({
    scenes: [{
      sceneId: 'S1', location: '祠堂', time: '日', characters: ['陈九安'],
      elements: [
        { kind: 'action', text: '陈九安非但没跪，连眼角都没扫众人' },
        { kind: 'dialogue', speaker: '陈九安', text: '我看都没看他一眼。' },
      ],
    }],
  });
  assert.equal(r.ok, false);
  assert.equal(codes(r).filter((c) => c === 'E37_NEGATIVE_PSEUDO_ACTION').length, 1);
});

test('E38 道具交接无来源 warning；抽象接物不误报', () => {
  const r = validateShootability({
    scenes: [{
      sceneId: 'S1', location: '柜台', time: '日', characters: ['陈九安'],
      elements: [
        { kind: 'action', text: '陈九安接过玉佩，转身走向门口' },
        { kind: 'action', text: '陈九安接过话茬，继续说道' },
      ],
    }],
  });
  assert.equal(r.ok, true);
  assert.equal(warnCodes(r).filter((c) => c === 'E38_PROP_HANDOFF_NO_SOURCE').length, 1);
});

test('E39 幽灵反问 warning；泛词不误报', () => {
  const r = validateShootability({
    scenes: [{
      sceneId: 'S1', location: '柜台', time: '日', characters: ['陈九安'],
      elements: [
        { kind: 'dialogue', speaker: '陈九安', text: '什么九纹古匣？' },
        { kind: 'dialogue', speaker: '陈九安', text: '什么情况？' },
      ],
    }],
  });
  assert.equal(warnCodes(r).filter((c) => c === 'E39_GHOST_QUESTION').length, 1);
});

test('E40 同空间假切场 warning；闪回标记消歧', () => {
  const scene = (id, over = {}) => ({
    sceneId: id, location: '祠堂', time: '日', characters: ['陈九安'],
    elements: [{ kind: 'action', text: '陈九安站着看向主位' }],
    ...over,
  });
  const r = validateShootability({ scenes: [scene('S1'), scene('S2')] });
  assert.ok(warnCodes(r).includes('E40_FAKE_SCENE_CUT'));
  const flashback = validateShootability({
    scenes: [scene('S1'), scene('S2', { isFlashback: true })],
  });
  assert.ok(!warnCodes(flashback).includes('E40_FAKE_SCENE_CUT'));
});

test('VIS-01 纯心理无外化 error；VIS-02 抽象无载体 error', () => {
  const r = validateShootability({
    scenes: [{
      sceneId: 'S1', location: '房中', time: '夜', characters: ['陈九安'],
      elements: [
        { kind: 'narration', text: '他心里想着这一切，感到绝望' },
        { kind: 'action', text: '命运的气息笼罩着他' },
        { kind: 'action', text: '威压袭来', visualCarrier: '茶杯裂纹特写与桌面震动' },
      ],
    }],
  });
  assert.equal(r.ok, false);
  assert.ok(codes(r).includes('VIS01_PURE_PSYCH_NO_EXTERNALIZATION'));
  assert.equal(codes(r).filter((c) => c === 'VIS02_ABSTRACT_NO_VISUAL_CARRIER').length, 1);
});

test('VIS-03 时空跳跃无转场 warning；VIS-04 独白超长无画面 warning', () => {
  const r = validateShootability({
    scenes: [
      {
        sceneId: 'S1', location: '山门', time: '日', characters: ['陈九安'],
        elements: [{ kind: 'action', text: '陈九安走出山门' }],
      },
      {
        sceneId: 'S2', location: '京城', time: '夜', characters: ['陈九安'],
        elements: [
          { kind: 'action', text: '多年后，陈九安立于京城城楼' },
          { kind: 'monologue', speaker: '陈九安', text: '长'.repeat(150) },
        ],
      },
    ],
  });
  assert.ok(warnCodes(r).includes('VIS03_SPACETIME_JUMP_NO_TRANSITION'));
  assert.ok(warnCodes(r).includes('VIS04_MONOLOGUE_TOO_LONG_NO_VISUAL'));
});

test('合规：未选市场 error 硬门不默认；非法市场 error', () => {
  const none = validateCompliance({ hits: [] });
  assert.equal(none.ok, false);
  assert.ok(codes(none).includes('MARKET_NOT_SELECTED'));
  assert.equal(none.market, null);
  const bad = validateCompliance({ market: 'mars' });
  assert.ok(codes(bad).includes('MARKET_INVALID'));
});

test('合规双轨：E42 未成年全市场 error 且带改写建议', () => {
  for (const market of MARKETS) {
    const r = validateCompliance({
      market,
      hits: [{ category: '未成年', term: '校霸人设', locator: '第3集' }],
    });
    assert.equal(r.ok, false, market);
    const hit = r.errors.find((e) => e.code === 'COMPLIANCE_HIT');
    assert.equal(hit.ruleCode, 'E42');
    assert.ok(hit.rewriteSuggestion.length > 0);
    assert.match(r.report, /改写建议/);
  }
});

test('合规双轨：E41/E43 国内 warning、海外放宽、both 取严', () => {
  assert.equal(complianceSeverityFor('homogeneous_genre', 'domestic'), 'warning');
  assert.equal(complianceSeverityFor('homogeneous_genre', 'overseas'), 'none');
  assert.equal(complianceSeverityFor('homogeneous_genre', 'both'), 'warning');
  assert.equal(complianceSeverityFor('money_worship_humiliation', 'overseas'), 'none');
  assert.equal(complianceSeverityFor('minor_protection', 'both'), 'error');
  assert.equal(complianceSeverityFor('gambling', 'domestic'), 'error');
  assert.equal(complianceSeverityFor('gambling', 'overseas'), 'warning');
  assert.equal(complianceSeverityFor('gambling', 'both'), 'error');

  const overseas = validateCompliance({
    market: 'overseas', title: '重生霸总的逆袭',
    hits: [{ category: 'money_worship_humiliation', term: '黑卡无限刷', locator: '第1集' }],
  });
  assert.equal(overseas.ok, true);
  assert.deepEqual(overseas.warnings, []);

  const domestic = validateCompliance({ market: 'domestic', title: '重生霸总的逆袭' });
  assert.equal(domestic.ok, true); // E41 国内为 warning 不硬拦
  assert.ok(warnCodes(domestic).includes('COMPLIANCE_HIT'));
});

test('合规：标题低俗词双轨 warning；未知类别 warning；类别表齐全', () => {
  const r = validateCompliance({
    market: 'both', title: '娇妻的账本',
    hits: [{ category: '不存在的类别', term: '某词', locator: '第2集' }],
  });
  assert.ok(r.warnings.some((w) => w.categoryId === 'title_lowbrow'));
  assert.ok(warnCodes(r).includes('UNKNOWN_COMPLIANCE_CATEGORY'));
  for (const id of ['minor_protection', 'graphic_violence', 'politics', 'gambling']) {
    assert.ok(COMPLIANCE_CATEGORIES.some((c) => c.categoryId === id), id);
  }
});

test('聚合 validateFieldP2 全过：summary completeness 与 report', () => {
  const r = validateFieldP2({
    ip: fullChecklist(IP_GATES),
    bible: {
      ...fullChecklist(BIBLE_GATES),
      capacity: { rangeMin: 40, rangeMax: 60, recommended: 50, exactCountLocked: false },
    },
    episodePlan: {
      rounds: fullChecklist(EPISODE_ROUNDS),
      rhythmGear: 'short_video_dense',
      paywallEpisodes: [6],
      episodes: goodEpisodes(),
    },
    script: goodScript(),
    compliance: { market: 'domestic', title: '旧物铺的账本', hits: [] },
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.errors, []);
  assert.equal(r.summary.completeness.overall.total, 36);
  assert.equal(r.summary.completeness.overall.passed, 36);
  assert.equal(r.summary.completeness.overall.ratio, 1);
  assert.equal(r.summary.market, 'domestic');
  assert.match(r.report, /P2-B 聚合校验：通过/);
});

test('聚合缺段 warning + 未选市场 error；顶层 market 可传入', () => {
  const r = validateFieldP2({ ip: fullChecklist(IP_GATES) });
  assert.equal(r.ok, false);
  assert.ok(codes(r).includes('MARKET_NOT_SELECTED'));
  assert.ok(warnCodes(r).includes('SECTION_MISSING'));

  const withMarket = validateFieldP2({
    ip: fullChecklist(IP_GATES), market: 'overseas',
  });
  assert.ok(!codes(withMarket).includes('MARKET_NOT_SELECTED'));
  assert.equal(withMarket.summary.market, 'overseas');
});
