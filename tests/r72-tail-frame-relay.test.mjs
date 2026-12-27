import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TAIL_FRAME_RELAY_SCHEMA_VERSION,
  BREAK_REASONS,
  ASSET_COUNT_POLICY,
  TAIL_FRAME_ERROR_CODES,
  TailFrameRelayError,
  classifyShotScale,
  isSceneChanged,
  resolveTailFrameAvailability,
  evaluateTailFrameEligibility,
  confirmTailFrameRelay,
  bindReferenceSlots,
  buildRelayChain,
  validateRelayChain,
  formatRelayReport,
} from '../src/core/tailFrameRelay.js';

const readyTail = (id, uri = `file:///proj/${id}_tail.png`, aspectRatio = '16:9') => ({
  id: `${id}_tail_frame`,
  name: `${id} 尾帧`,
  uri,
  aspectRatio,
  status: 'ready',
  ready: true,
});

const charAsset = (id = 'char_lin', name = '林岚', extra = {}) => ({
  id,
  name,
  role: 'character',
  uri: `file:///proj/${id}.png`,
  ...extra,
});

const storyboardAsset = (id = 'sb_01', name = '分镜图 S1', extra = {}) => ({
  id,
  name,
  role: 'storyboard',
  uri: `file:///proj/${id}.png`,
  ...extra,
});

const sceneAsset = (id = 'scene_dock', name = '渡口夜色', extra = {}) => ({
  id,
  name,
  role: 'scene',
  uri: `file:///proj/${id}.png`,
  ...extra,
});

const propAsset = (id = 'prop_envelope', name = '牛皮信封', extra = {}) => ({
  id,
  name,
  role: 'prop',
  uri: `file:///proj/${id}.png`,
  ...extra,
});

const userConfirm = (by = 'director_alice', extra = {}) => ({
  role: 'user',
  confirmedBy: by,
  confirmed: true,
  confirmedAt: '2026-12-27T08:00:00Z',
  ...extra,
});

/* ---------------------------------------------------------------------------
 * 1. 景别分类 & 换场检测 & 尾帧可用性
 * ------------------------------------------------------------------------- */

test('classifyShotScale handles Chinese and English shot sizes accurately', () => {
  assert.equal(classifyShotScale('大特写').scale, 'close');
  assert.equal(classifyShotScale('特写').scale, 'close');
  assert.equal(classifyShotScale('近景').scale, 'close');
  assert.equal(classifyShotScale('中近景').scale, 'close');
  assert.equal(classifyShotScale('CU').scale, 'close');
  assert.equal(classifyShotScale('MCU').scale, 'close');
  assert.equal(classifyShotScale('extreme close-up').scale, 'close');

  assert.equal(classifyShotScale('中景').scale, 'medium');
  assert.equal(classifyShotScale('MS').scale, 'medium');

  assert.equal(classifyShotScale('中全景').scale, 'wide');
  assert.equal(classifyShotScale('全景').scale, 'wide');
  assert.equal(classifyShotScale('远景').scale, 'wide');
  assert.equal(classifyShotScale('大远景').scale, 'wide');
  assert.equal(classifyShotScale('WS').scale, 'wide');
  assert.equal(classifyShotScale('EWS').scale, 'wide');
  assert.equal(classifyShotScale('建立远景').scale, 'wide');

  assert.equal(classifyShotScale('').scale, 'unknown');
  assert.equal(Object.isFrozen(classifyShotScale('近景')), true);
});

test('isSceneChanged detects sceneId, location, timeOfDay and explicit flags', () => {
  const same = isSceneChanged(
    { sceneId: '单元楼下·深夜', shotSize: '近景' },
    { sceneId: '单元楼下·深夜', shotSize: '特写' },
  );
  assert.equal(same.changed, false);
  assert.equal(same.reasons.length, 0);

  const byScene = isSceneChanged(
    { sceneId: 'S01', location: '渡口', time: '夜晚' },
    { sceneId: 'S02', location: '茶馆', time: '清晨' },
  );
  assert.equal(byScene.changed, true);
  assert.equal(byScene.reasons.length, 3);

  const byTimeOnly = isSceneChanged(
    { sceneId: '屋顶·黄昏' },
    { sceneId: '屋顶·深夜' },
  );
  assert.equal(byTimeOnly.changed, true);
  assert.match(byTimeOnly.reasons.join(' '), /时间变化|场景编号变化/);

  const byFlag = isSceneChanged(
    { sceneId: '客厅' },
    { sceneId: '客厅', sceneChanged: true },
  );
  assert.equal(byFlag.changed, true);
});

test('resolveTailFrameAvailability rejects missing, pending and empty tail frames', () => {
  assert.equal(resolveTailFrameAvailability({ id: 'S1' }).available, false);
  assert.equal(resolveTailFrameAvailability({ id: 'S1', tailFrame: { status: 'missing', uri: 'file:///x.png' } }).available, false);
  assert.equal(resolveTailFrameAvailability({ id: 'S1', tailFrame: { status: 'pending', uri: 'file:///x.png' } }).available, false);
  assert.equal(resolveTailFrameAvailability({ id: 'S1', tailFrame: { ready: false, uri: 'file:///x.png' } }).available, false);
  assert.equal(resolveTailFrameAvailability({ id: 'S1', tailFrame: { status: 'ready', uri: '   ' } }).available, false);

  const ok = resolveTailFrameAvailability({ id: 'S1', tailFrame: readyTail('S1') });
  assert.equal(ok.available, true);
  assert.equal(ok.tailFrame.uri, 'file:///proj/S1_tail.png');
  assert.equal(ok.tailFrame.sourceSegmentId, 'S1');
});

/* ---------------------------------------------------------------------------
 * 2. 条件式非默认：近景推荐、宽景不推荐、中景可选、换场断开
 * ------------------------------------------------------------------------- */

test('evaluateTailFrameEligibility: conditional non-default rules', () => {
  const first = evaluateTailFrameEligibility(null, { id: 'S1', sceneId: '巷口·夜', shotSize: '近景' });
  assert.equal(first.decision, 'disallowed');
  assert.equal(first.breakReason, BREAK_REASONS.FIRST_SEGMENT);
  assert.equal(first.isDefault, false);

  const close = evaluateTailFrameEligibility(
    { id: 'S1', sceneId: '巷口·夜', shotSize: '近景', tailFrame: readyTail('S1') },
    { id: 'S2', sceneId: '巷口·夜', shotSize: '特写', continuityGap: true },
  );
  assert.equal(close.decision, 'recommended');
  assert.equal(close.recommended, true);
  assert.equal(close.recommendationPriority, 'high');
  assert.equal(close.isDefault, false);
  assert.equal(close.requiresUserConfirmation, true);
  assert.equal(close.breakReason, BREAK_REASONS.AWAITING_USER_CONFIRMATION);

  const wide = evaluateTailFrameEligibility(
    { id: 'S1', sceneId: '巷口·夜', shotSize: '全景', tailFrame: readyTail('S1') },
    { id: 'S2', sceneId: '巷口·夜', shotSize: '远景' },
  );
  assert.equal(wide.decision, 'not_recommended');
  assert.equal(wide.recommended, false);
  assert.equal(wide.breakReason, BREAK_REASONS.WIDE_SHOT_NOT_RECOMMENDED);
  assert.equal(wide.fallbackStrategy, 'rewrite_lighting_and_geometry');

  const mixedWide = evaluateTailFrameEligibility(
    { id: 'S1', sceneId: '巷口·夜', shotSize: 'WS', tailFrame: readyTail('S1') },
    { id: 'S2', sceneId: '巷口·夜', shotSize: 'CU' },
  );
  assert.equal(mixedWide.decision, 'not_recommended');
  assert.equal(mixedWide.jointScale, 'wide');

  const sceneBreak = evaluateTailFrameEligibility(
    { id: 'S1', sceneId: '巷口·夜', shotSize: '近景', tailFrame: readyTail('S1') },
    { id: 'S2', sceneId: '车站·晨', shotSize: '近景' },
  );
  assert.equal(sceneBreak.decision, 'disallowed');
  assert.equal(sceneBreak.sceneChanged, true);
  assert.equal(sceneBreak.breakReason, BREAK_REASONS.SCENE_CHANGE);

  const medium = evaluateTailFrameEligibility(
    { id: 'S1', sceneId: '巷口·夜', shotSize: '中景', tailFrame: readyTail('S1') },
    { id: 'S2', sceneId: '巷口·夜', shotSize: '中景' },
  );
  assert.equal(medium.decision, 'optional');
  assert.equal(medium.recommended, false);
  assert.equal(medium.breakReason, BREAK_REASONS.NOT_REQUESTED);
});

test('evaluateTailFrameEligibility warns on mid-motion cut points', () => {
  const res = evaluateTailFrameEligibility(
    { id: 'S1', sceneId: '巷口·夜', shotSize: '近景', motionState: 'mid_motion', tailFrame: readyTail('S1') },
    { id: 'S2', sceneId: '巷口·夜', shotSize: '近景' },
  );
  assert.equal(res.decision, 'recommended');
  assert.ok(res.warnings.some((w) => w.code === 'MOTION_MID_CUT'));
});

/* ---------------------------------------------------------------------------
 * 3. 用户确认门控 & 尾帧缺失阻断降级
 * ------------------------------------------------------------------------- */

test('confirmTailFrameRelay enforces user-only confirmation and blocks disallowed boundaries', () => {
  const closeEval = evaluateTailFrameEligibility(
    { id: 'S1', sceneId: '屋里·夜', shotSize: '近景', tailFrame: readyTail('S1') },
    { id: 'S2', sceneId: '屋里·夜', shotSize: '特写' },
  );

  // 拒绝 agent / system 自批
  assert.throws(
    () => confirmTailFrameRelay(closeEval, { role: 'agent', confirmedBy: 'bot', confirmed: true }),
    (err) => err instanceof TailFrameRelayError && err.code === TAIL_FRAME_ERROR_CODES.CONFIRMATION_USER_ONLY,
  );
  assert.throws(
    () => confirmTailFrameRelay(closeEval, { role: 'system', confirmedBy: 'auto', confirmed: true }),
    (err) => err instanceof TailFrameRelayError && err.code === TAIL_FRAME_ERROR_CODES.CONFIRMATION_USER_ONLY,
  );
  assert.throws(
    () => confirmTailFrameRelay(closeEval, { role: 'user', confirmedBy: '', confirmed: true }),
    (err) => err instanceof TailFrameRelayError && err.code === TAIL_FRAME_ERROR_CODES.CONFIRMATION_USER_ONLY,
  );

  // 用户拒绝
  const declined = confirmTailFrameRelay(closeEval, userConfirm('alice', { confirmed: false }));
  assert.equal(declined.mode, 'independent');
  assert.equal(declined.status, 'declined');
  assert.equal(declined.breakReason, BREAK_REASONS.USER_DECLINED);

  // 用户确认 -> 启用接力
  const approved = confirmTailFrameRelay(closeEval, userConfirm('alice'));
  assert.equal(approved.mode, 'relay');
  assert.equal(approved.status, 'relayed');
  assert.equal(approved.tailFrame.uri, 'file:///proj/S1_tail.png');
  assert.equal(approved.confirmation.role, 'user');
  assert.equal(approved.confirmation.confirmedBy, 'alice');

  // 换场禁止强行确认
  const sceneEval = evaluateTailFrameEligibility(
    { id: 'S1', sceneId: '屋里·夜', shotSize: '近景', tailFrame: readyTail('S1') },
    { id: 'S2', sceneId: '街边·夜', shotSize: '近景' },
  );
  assert.throws(
    () => confirmTailFrameRelay(sceneEval, userConfirm('alice')),
    (err) => err instanceof TailFrameRelayError && err.code === TAIL_FRAME_ERROR_CODES.RELAY_NOT_CONFIRMABLE,
  );
});

test('confirmTailFrameRelay downgrades and blocks when tail frame is missing', () => {
  const missingEval = evaluateTailFrameEligibility(
    { id: 'S1', sceneId: '屋里·夜', shotSize: '近景' }, // 无 tailFrame
    { id: 'S2', sceneId: '屋里·夜', shotSize: '特写' },
  );
  const res = confirmTailFrameRelay(missingEval, userConfirm('alice'));
  assert.equal(res.mode, 'independent');
  assert.equal(res.status, 'blocked_downgraded');
  assert.equal(res.downgradedFrom, 'relay');
  assert.equal(res.breakReason, BREAK_REASONS.MISSING_TAIL_FRAME);
  assert.equal(res.fallbackStrategy, 'rewrite_lighting_and_geometry');
  assert.equal(res.tailFrame, null);
  assert.ok(res.warnings.some((w) => w.code === 'MISSING_TAIL_FRAME_DOWNGRADED'));
});

test('confirmTailFrameRelay respects wide shot non-recommendation unless explicitly overridden', () => {
  const wideEval = evaluateTailFrameEligibility(
    { id: 'S1', sceneId: '广场·日', shotSize: '全景', tailFrame: readyTail('S1') },
    { id: 'S2', sceneId: '广场·日', shotSize: '远景' },
  );

  const keptIndependent = confirmTailFrameRelay(wideEval, userConfirm('alice'));
  assert.equal(keptIndependent.mode, 'independent');
  assert.equal(keptIndependent.breakReason, BREAK_REASONS.WIDE_SHOT_NOT_RECOMMENDED);

  const overridden = confirmTailFrameRelay(wideEval, userConfirm('alice', { overrideWide: true }));
  assert.equal(overridden.mode, 'relay');
  assert.equal(overridden.status, 'relayed');
  assert.ok(overridden.warnings.some((w) => w.code === 'WIDE_SHOT_OVERRIDE_USED'));
});

/* ---------------------------------------------------------------------------
 * 4. 真实槽位绑定、用途标注、4–5 总数分工、三视图风险、待补标注
 * ------------------------------------------------------------------------- */

test('bindReferenceSlots orders by precision priority, binds consecutive {{ref N}}, and annotates roles', () => {
  const binding = bindReferenceSlots([
    propAsset('prop_1', '信封'),
    sceneAsset('scene_1', '单元楼下'),
    storyboardAsset('sb_2', '分镜图 S2'),
    charAsset('char_chen', '老陈'),
    {
      id: 'S1_tail',
      name: 'S1 尾帧',
      role: 'tail_frame',
      uri: 'file:///proj/S1_tail.png',
      aspectRatio: '16:9',
    },
  ], { targetAspectRatio: '16:9' });

  assert.equal(binding.ok, true);
  assert.equal(binding.totalCount, 5);
  assert.equal(binding.boundCount, 5);
  assert.equal(binding.withinRecommendedRange, true);
  assert.equal(binding.overRecommended, false);
  assert.equal(binding.recommendedMin, ASSET_COUNT_POLICY.recommendedMin);
  assert.equal(binding.recommendedMax, ASSET_COUNT_POLICY.recommendedMax);

  // 优先级顺序：tail_frame -> character -> storyboard -> scene -> prop
  assert.deepEqual(
    binding.slots.map((s) => [s.slot, s.token, s.role]),
    [
      [1, '{{ref 1}}', 'tail_frame'],
      [2, '{{ref 2}}', 'character'],
      [3, '{{ref 3}}', 'storyboard'],
      [4, '{{ref 4}}', 'scene'],
      [5, '{{ref 5}}', 'prop'],
    ],
  );
  assert.match(binding.summaryLine, /本段共 5 个参考：\{\{ref 1\}\} S1 尾帧/);
  assert.match(binding.scopeLine, /不控制构图、裁切、机位高度与角度/);
  // 地点参考必须声明机位角度不继承
  assert.match(binding.slots[3].statement, /机位角度不继承/);
  // 首帧尾帧明确为首帧参考，且无嵌套括号
  assert.match(binding.slots[0].statement, /\{\{ref 1\}\}——S1 尾帧（首帧参考）：/);
  assert.doesNotMatch(binding.slots[0].statement, /（[^）]*（/);
  assert.match(binding.slots[2].statement, /\{\{ref 3\}\}——分镜图 S2（构图参考）：/);
  assert.equal(Object.isFrozen(binding), true);
  assert.equal(Object.isFrozen(binding.slots[0]), true);
});

test('bindReferenceSlots flags >5 asset budget, pending refs, multiview risk, and aspect ratio mismatch', () => {
  const binding = bindReferenceSlots([
    { id: 'S1_tail', name: 'S1 尾帧', role: 'tail_frame', uri: 'file:///t.png', aspectRatio: '1:1' },
    charAsset('c1', '老陈三视图', { isThreeView: true }),
    storyboardAsset('sb1', '分镜图'),
    sceneAsset('sc1', '街口'),
    propAsset('p1', '钥匙'),
    { id: 'aud1', name: '老陈音色', role: 'audio', usageMode: 'reference' }, // 未提供 uri -> 待补
  ], { targetAspectRatio: '16:9', strictAssetCount: true });

  assert.equal(binding.totalCount, 6);
  assert.equal(binding.boundCount, 5);
  assert.equal(binding.pendingCount, 1);
  assert.equal(binding.overRecommended, true);
  assert.equal(binding.withinRecommendedRange, false);
  assert.equal(binding.ok, false); // strictAssetCount=true

  const codes = binding.diagnostics.map((d) => d.code);
  assert.ok(codes.includes('OVER_RECOMMENDED_ASSET_COUNT'));
  assert.ok(codes.includes('CHARACTER_MULTIVIEW_RISK'));
  assert.ok(codes.includes('FIRST_FRAME_ASPECT_RATIO_MISMATCH'));
  assert.ok(codes.includes('REF_SLOT_PENDING'));

  const audioSlot = binding.slots.find((s) => s.role === 'audio');
  assert.equal(audioSlot.bound, false);
  assert.match(audioSlot.summaryLabel, /待补：老陈音色/);
  assert.match(audioSlot.statement, /不当成已绑定参考/);
  assert.equal(audioSlot.kind, 'audio');
});

test('bindReferenceSlots handles missing tail_frame as error diagnostic and rejects duplicate ids', () => {
  const missing = bindReferenceSlots([
    { id: 'tf_miss', name: 'S1 尾帧', role: 'tail_frame', status: 'missing' },
    charAsset('c1', '老陈'),
    sceneAsset('sc1', '渡口'),
    propAsset('p1', '船桨'),
  ]);
  assert.equal(missing.ok, false);
  assert.equal(missing.pendingCount, 1);
  assert.ok(missing.diagnostics.some((d) => d.code === 'MISSING_TAIL_FRAME' && d.severity === 'error'));

  assert.throws(
    () => bindReferenceSlots([charAsset('dup', '老陈'), charAsset('dup', '老陈2')]),
    (err) => err instanceof TailFrameRelayError && err.code === TAIL_FRAME_ERROR_CODES.DUPLICATE_ASSET_ID,
  );
  assert.throws(
    () => bindReferenceSlots([{ id: 'x', role: 'unknown_role', uri: 'file:///x.png' }]),
    (err) => err instanceof TailFrameRelayError && err.code === TAIL_FRAME_ERROR_CODES.INVALID_ASSET_ROLE,
  );
});

/* ---------------------------------------------------------------------------
 * 5. 接力链与断点原因（端到端）
 * ------------------------------------------------------------------------- */

test('buildRelayChain defaults to independent mode even for recommended close shots', () => {
  const segments = [
    { id: 'S1', sceneId: '单元楼·夜', shotSize: '近景', tailFrame: readyTail('S1') },
    { id: 'S2', sceneId: '单元楼·夜', shotSize: '特写', tailFrame: readyTail('S2') },
    { id: 'S3', sceneId: '马路·晨', shotSize: '全景', tailFrame: readyTail('S3') },
  ];

  const plan = buildRelayChain(segments);
  assert.equal(plan.schemaVersion, TAIL_FRAME_RELAY_SCHEMA_VERSION);
  assert.equal(plan.relayedCount, 0);
  assert.equal(plan.independentCount, 3);
  assert.equal(plan.pendingConfirmationCount, 1); // S2 近景待确认
  assert.equal(plan.chainCount, 3);
  assert.equal(plan.breakCount, 2);
  assert.equal(plan.breaks[0].reasonCode, BREAK_REASONS.AWAITING_USER_CONFIRMATION);
  assert.equal(plan.breaks[1].reasonCode, BREAK_REASONS.SCENE_CHANGE);
  assert.equal(validateRelayChain(plan).ok, true);
});

test('buildRelayChain builds mixed relay chains, scene breaks, missing-tail downgrades, and slot bindings', () => {
  const segments = [
    { id: 'S1', sceneId: '单元楼·夜', shotSize: '近景', tailFrame: readyTail('S1') },
    { id: 'S2', sceneId: '单元楼·夜', shotSize: '特写', tailFrame: readyTail('S2') },
    { id: 'S3', sceneId: '单元楼·夜', shotSize: '近景' }, // 尾帧缺失！
    { id: 'S4', sceneId: '单元楼·夜', shotSize: '近景', tailFrame: readyTail('S4') },
    { id: 'S5', sceneId: '天台·黎明', shotSize: '全景', tailFrame: readyTail('S5') },
    { id: 'S6', sceneId: '天台·黎明', shotSize: '远景', tailFrame: readyTail('S6') },
  ];

  const plan = buildRelayChain(segments, {
    confirmations: {
      S2: userConfirm('director'), // 近景 + 有尾帧 -> 接力
      S4: userConfirm('director'), // 上一段 S3 尾帧缺失 -> 阻断降级
      S5: userConfirm('director'), // 换场 -> 阻断断开
      S6: userConfirm('director'), // 宽景不推荐 -> 保持独立
    },
    assetsBySegment: {
      S2: [
        charAsset('c_chen', '老陈'),
        storyboardAsset('sb_s2', 'S2 分镜'),
        sceneAsset('sc_hall', '单元楼'),
        propAsset('p_env', '信封'),
      ],
      S4: [
        charAsset('c_chen', '老陈'),
        storyboardAsset('sb_s4', 'S4 分镜'),
        sceneAsset('sc_hall', '单元楼'),
        propAsset('p_env', '信封'),
      ],
    },
    targetAspectRatio: '16:9',
  });

  // 接力链：C1(S1->S2), C2(S3), C3(S4), C4(S5), C5(S6)
  assert.deepEqual(
    plan.chains.map((c) => c.segmentIds),
    [['S1', 'S2'], ['S3'], ['S4'], ['S5'], ['S6']],
  );
  assert.equal(plan.relayedCount, 1);
  assert.equal(plan.blockedDowngradedCount, 1);
  assert.equal(plan.breakCount, 4);

  const breakMap = new Map(plan.breaks.map((b) => [b.toSegmentId, b]));
  assert.equal(breakMap.get('S3').reasonCode, BREAK_REASONS.AWAITING_USER_CONFIRMATION);
  assert.equal(breakMap.get('S4').reasonCode, BREAK_REASONS.MISSING_TAIL_FRAME);
  assert.equal(breakMap.get('S4').downgradedFrom, 'relay');
  assert.equal(breakMap.get('S5').reasonCode, BREAK_REASONS.SCENE_CHANGE);
  assert.equal(breakMap.get('S5').sceneChanged, true);
  assert.equal(breakMap.get('S6').reasonCode, BREAK_REASONS.WIDE_SHOT_NOT_RECOMMENDED);

  // S2 真实槽位绑定：{{ref 1}} 为 S1 尾帧（首帧参考），共 5 个素材恰好在 4–5 推荐区间
  const s2Binding = plan.segments[1].slotBinding;
  assert.equal(s2Binding.totalCount, 5);
  assert.equal(s2Binding.withinRecommendedRange, true);
  assert.equal(s2Binding.slots[0].token, '{{ref 1}}');
  assert.equal(s2Binding.slots[0].role, 'tail_frame');
  assert.equal(s2Binding.slots[0].usageMode, 'first_frame');

  // S4 尾帧缺失降级后，槽位绑定中绝不能出现伪造的 tail_frame
  const s4Binding = plan.segments[3].slotBinding;
  assert.equal(s4Binding.totalCount, 4);
  assert.equal(s4Binding.withinRecommendedRange, true);
  assert.equal(s4Binding.slots.some((s) => s.role === 'tail_frame'), false);

  // 计划通过不变量校验
  const validation = validateRelayChain(plan);
  assert.equal(validation.ok, true);

  // 中文报告包含链与断点原因与槽位分工
  const report = formatRelayReport(plan);
  assert.match(report, /C1：S1 → S2/);
  assert.match(report, /MISSING_TAIL_FRAME/);
  assert.match(report, /SCENE_CHANGE/);
  assert.match(report, /WIDE_SHOT_NOT_RECOMMENDED/);
  assert.match(report, /真实槽位绑定与素材职责分工/);
});

test('buildRelayChain deduplicates when tail_frame asset is already present in assetsBySegment', () => {
  const tf = readyTail('S1');
  const plan = buildRelayChain(
    [
      { id: 'S1', sceneId: '茶馆·夜', shotSize: '近景', tailFrame: tf },
      { id: 'S2', sceneId: '茶馆·夜', shotSize: '近景' },
    ],
    {
      confirmations: { S2: userConfirm('alice') },
      assetsBySegment: {
        S2: [
          { ...tf, role: 'tail_frame' },
          charAsset('c1', '阿宁'),
          storyboardAsset('sb2', 'S2 分镜'),
          sceneAsset('sc1', '茶馆'),
        ],
      },
    },
  );
  const s2Binding = plan.segments[1].slotBinding;
  assert.equal(s2Binding.totalCount, 4);
  assert.equal(s2Binding.slots.filter((s) => s.role === 'tail_frame').length, 1);
  assert.equal(s2Binding.slots[0].token, '{{ref 1}}');
});

test('validateRelayChain catches tampered illegal relay plans', () => {
  const badPlan = {
    segments: [
      { segmentId: 'S1', mode: 'relay', sceneChanged: false, tailFrameAvailable: true, tailFrame: readyTail('S1'), confirmation: { role: 'user', confirmed: true } },
      { segmentId: 'S2', mode: 'relay', sceneChanged: true, tailFrameAvailable: false, tailFrame: null, confirmation: { role: 'agent', confirmed: true } },
      {
        segmentId: 'S3',
        mode: 'independent',
        slotBinding: {
          slots: [
            { slot: 1, token: '{{ref 1}}' },
            { slot: 3, token: '{{ref 3}}' },
          ],
          diagnostics: [],
        },
      },
    ],
  };
  const v = validateRelayChain(badPlan);
  assert.equal(v.ok, false);
  const codes = v.errors.map((e) => e.code);
  assert.ok(codes.includes('FIRST_SEGMENT_RELAY_ACTIVE'));
  assert.ok(codes.includes('SCENE_CHANGE_RELAY_ACTIVE'));
  assert.ok(codes.includes('UNCONFIRMED_RELAY_ACTIVE'));
  assert.ok(codes.includes('MISSING_TAIL_FRAME_RELAY_ACTIVE'));
  assert.ok(codes.includes('NON_CONSECUTIVE_SLOTS'));
});

test('buildRelayChain rejects non-user confirmation even on disallowed scene boundary', () => {
  assert.throws(
    () => buildRelayChain(
      [
        { id: 'S1', sceneId: 'A', shotSize: '近景', tailFrame: readyTail('S1') },
        { id: 'S2', sceneId: 'B', shotSize: '近景' },
      ],
      {
        confirmations: {
          S2: { role: 'assistant', confirmedBy: 'ai', confirmed: true },
        },
      },
    ),
    (err) => err instanceof TailFrameRelayError && err.code === TAIL_FRAME_ERROR_CODES.CONFIRMATION_USER_ONLY,
  );
});

test('input objects are never mutated and outputs are deeply frozen', () => {
  const segments = [
    { id: 'S1', sceneId: '甲·夜', shotSize: '近景', tailFrame: readyTail('S1') },
    { id: 'S2', sceneId: '甲·夜', shotSize: '特写' },
  ];
  const assets = [charAsset('c1', '甲')];
  const snapshot = JSON.stringify({ segments, assets });

  const plan = buildRelayChain(segments, {
    confirmations: { S2: userConfirm('bob') },
    assetsBySegment: { S2: assets },
  });

  assert.equal(JSON.stringify({ segments, assets }), snapshot);
  assert.equal(Object.isFrozen(plan), true);
  assert.equal(Object.isFrozen(plan.chains), true);
  assert.equal(Object.isFrozen(plan.segments[1].slotBinding), true);
  assert.throws(() => { plan.chains.push({ chainId: 'X' }); }, TypeError);
});
