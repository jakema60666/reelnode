import test from 'node:test';
import assert from 'node:assert/strict';

import {
  WARN_RETENTION,
  BLOCK_RETENTION,
  evaluateDialogueDensity,
} from '../src/core/dialogueDensity.js';
import { validateSegmentContinuity } from '../src/core/continuityValidator.js';
import { parseStructuredScript, buildCanvasGraphFromStructured } from '../src/core/scriptImporter.js';
import { planFlowDurations } from '../src/core/flowDurationPlanner.js';
import {
  createInitialChapterPipelineState,
  evaluateStageGuards,
  transitionChapterStage,
} from '../src/core/chapterPipelineFsm.js';
import {
  checkDialogueVolumeQc,
  checkContinuityQc,
  runQualityGatesQc,
} from '../server/episodeQc.mjs';

const SOURCE_SCRIPT = [
  '第1场 内 雨夜巷口 - 夜',
  '镜头1 远景 缓慢推近 4秒',
  '△ 霓虹灯倒映在积水路面，林默站在巷口低头看表。',
  '林默：她应该已经到了，再等五分钟。',
  '镜头2 中近景 跟拍 4秒',
  '△ 苏晴快步走入巷口，雨水打湿肩头。',
  '苏晴：抱歉，路上堵车了，东西我放在风衣内袋里。',
  '镜头3 特写 固定 4秒',
  '林默：把硬盘给我，现在就走，这里有监控。',
].join('\n');

const FULL_SHOTS = [
  { id: 'S1', sceneId: '雨夜巷口 · 夜', action: '霓虹灯倒映在积水路面，林默看表。', speaker: '林默', dialogue: '她应该已经到了，再等五分钟。' },
  { id: 'S2', sceneId: '雨夜巷口 · 夜', action: '苏晴快步走入巷口，雨水打湿肩头。', speaker: '苏晴', dialogue: '抱歉，路上堵车了，东西我放在风衣内袋里。' },
  { id: 'S3', sceneId: '雨夜巷口 · 夜', action: '林默眼神紧绷。', speaker: '林默', dialogue: '把硬盘给我，现在就走，这里有监控。' },
];

test('dialogueDensity exports SSOT threshold constants', () => {
  assert.equal(WARN_RETENTION, 0.90);
  assert.equal(BLOCK_RETENTION, 0.75);
});

test('dialogueDensity: full retention passes with 1.0 ratios', () => {
  const res = evaluateDialogueDensity(SOURCE_SCRIPT, FULL_SHOTS);
  assert.equal(res.status, 'pass');
  assert.equal(res.ok, true);
  assert.equal(res.blocked, false);
  assert.equal(res.charRetention, 1);
  assert.equal(res.sentenceRetention, 1);
  assert.equal(res.turnRetention, 1);
  assert.ok(res.source.charCount > 0);
  assert.ok(res.storyboard.dialogueRatio > 0);
});

test('dialogueDensity: silent trim between 0.75 and 0.90 triggers warn without blocking', () => {
  const warnShots = [
    { id: 'S1', sceneId: '雨夜巷口 · 夜', action: '林默看表。', speaker: '林默', dialogue: '她应该已经到了，再等五分钟。' },
    { id: 'S2', sceneId: '雨夜巷口 · 夜', action: '苏晴走入。', speaker: '苏晴', dialogue: '抱歉，路上堵车了，东西放在风衣内袋。' },
    { id: 'S3', sceneId: '雨夜巷口 · 夜', action: '林默催促。', speaker: '林默', dialogue: '把硬盘给我，现在就走。' },
  ];
  const res = evaluateDialogueDensity(SOURCE_SCRIPT, warnShots);
  assert.equal(res.status, 'warn');
  assert.equal(res.ok, true);
  assert.equal(res.blocked, false);
  assert.ok(res.minRetention < WARN_RETENTION);
  assert.ok(res.minRetention >= BLOCK_RETENTION);
});

test('dialogueDensity: silent trim below 0.75 blocks and pinpoints missing shots', () => {
  const blockedShots = [
    { id: 'S1', sceneId: '雨夜巷口 · 夜', action: '林默看表。', speaker: '林默', dialogue: '再等五分钟。' },
    { id: 'S2', sceneId: '雨夜巷口 · 夜', action: '苏晴走入。', speaker: '苏晴', dialogue: '抱歉。' },
    { id: 'S3', sceneId: '雨夜巷口 · 夜', action: '林默警觉。', speaker: '林默', dialogue: '' },
  ];
  const res = evaluateDialogueDensity(SOURCE_SCRIPT, blockedShots);
  assert.equal(res.status, 'block');
  assert.equal(res.ok, false);
  assert.equal(res.blocked, true);
  assert.ok(res.affectedShots.some((s) => s.shotId === 'S3'));
});

test('dialogueDensity: explicit confirmedTrim allows <0.75 with recorded reason and delta', () => {
  const trimmedShots = [
    { id: 'S1', sceneId: '雨夜巷口 · 夜', action: '林默看表。', speaker: '林默', dialogue: '再等五分钟。' },
    { id: 'S2', sceneId: '雨夜巷口 · 夜', action: '苏晴走入。', speaker: '苏晴', dialogue: '抱歉。' },
    { id: 'S3', sceneId: '雨夜巷口 · 夜', action: '林默警觉。', speaker: '林默', dialogue: '' },
  ];
  const res = evaluateDialogueDensity(SOURCE_SCRIPT, trimmedShots, {
    confirmedTrim: true,
    trimReason: '竖屏快节奏压缩重复信息',
  });
  assert.equal(res.status, 'warn');
  assert.equal(res.ok, true);
  assert.equal(res.blocked, false);
  assert.equal(res.explicitlyTrimmed, true);
  assert.equal(res.trimReason, '竖屏快节奏压缩重复信息');
  assert.ok(res.densityDelta.charDelta < 0);
});

test('scriptImporter and flowDurationPlanner attach dialogueDensity and preserve dialogue', () => {
  const parsed = parseStructuredScript(SOURCE_SCRIPT);
  assert.ok(parsed.dialogueDensity);
  assert.equal(parsed.dialogueDensity.status, 'pass');
  assert.equal(parsed.dialogueDensity.charRetention, 1);

  const graph = buildCanvasGraphFromStructured(parsed);
  const scriptNode = graph.nodes.find((n) => n.type === 'script');
  assert.ok(scriptNode.data.dialogueDensity);

  const flowPlan = planFlowDurations([
    { id: 'S1', sceneId: '雨夜巷口', durationSec: 12, dialogue: '我们必须在天亮之前把备份硬盘送到地下车库。如果让安保队先拿到名单，前面所有的努力都会白费。' },
    { id: 'S2', sceneId: '雨夜巷口', durationSec: 2, dialogue: '你先走！' },
    { id: 'S3', sceneId: '雨夜巷口', durationSec: 2, dialogue: '我掩护你。' },
  ]);
  assert.ok(flowPlan.dialogueDensity);
  assert.equal(flowPlan.dialogueDensity.status, 'pass');
  assert.equal(flowPlan.dialogueDensity.charRetention, 1);
  assert.equal(flowPlan.summary.dialogueDensityStatus, 'pass');
  assert.ok(flowPlan.flowPayload.dialogueDensity);
});

test('continuityValidator detects character_state, scene_transition, and causality issues', () => {
  const broken = [
    {
      id: 'S1',
      blockId: 'B1',
      sceneId: '雨夜巷口 · 夜',
      location: '雨夜巷口',
      time: '夜',
      action: '林默站在巷口看表，口袋里藏着密码本。',
      clues: ['密码本'],
      openThreads: ['谁在跟踪'],
      criticalFollowUp: true,
      characterStates: {
        林默: { present: true, outfit: '深色风衣', injury: '', emotion: '冷静', holding: ['密码本'] },
      },
    },
    {
      id: 'S2',
      blockId: 'B1',
      sceneId: '废旧仓库 · 黄昏',
      location: '废旧仓库',
      time: '黄昏',
      action: '林默拿出铁门钥匙打开箱子。',
      requires: ['铁门钥匙'],
      characterStates: {
        林默: { present: true, outfit: '白色西装', injury: '左臂流血', emotion: '狂怒', holding: [] },
      },
    },
  ];
  const res = validateSegmentContinuity(broken);
  assert.equal(res.blocked, true);
  assert.ok(res.errorCount >= 3);
  assert.ok(res.byCategory.scene_transition.some((i) => i.severity === 'error'));
  assert.ok(res.byCategory.character_state.some((i) => i.severity === 'error'));
  assert.ok(res.byCategory.causality.some((i) => i.severity === 'error'));
});

test('continuityValidator passes when transitions, state explanations, and causality are intact', () => {
  const clean = [
    {
      id: 'S1',
      blockId: 'B1',
      sceneId: '雨夜巷口 · 夜',
      location: '雨夜巷口',
      time: '夜',
      action: '林默握紧密码本和铁门钥匙。',
      clues: ['密码本'],
      props: ['铁门钥匙'],
      openThreads: ['谁在跟踪'],
      characterStates: {
        林默: { present: true, outfit: '深色风衣', injury: '', emotion: '冷静', holding: ['密码本', '铁门钥匙'] },
      },
    },
    {
      id: 'S2',
      blockId: 'B2',
      sceneId: '废旧仓库 · 夜',
      location: '废旧仓库',
      time: '夜',
      transition: '切场 · 十分钟后',
      action: '林默抵达仓库，确认无人跟踪后用铁门钥匙开锁，并把密码本放入风衣内袋。',
      requires: ['铁门钥匙'],
      resolves: ['谁在跟踪'],
      characterStates: {
        林默: { present: true, outfit: '深色风衣', injury: '', emotion: '冷静', holding: ['密码本', '铁门钥匙'] },
      },
    },
  ];
  const res = validateSegmentContinuity(clean);
  assert.equal(res.ok, true);
  assert.equal(res.blocked, false);
  assert.equal(res.errorCount, 0);
  assert.equal(res.warningCount, 0);
});

test('chapterPipelineFsm blocks storyboard_ready and qc_passed on severe continuity error, allows warning', () => {
  const sAssets = createInitialChapterPipelineState('proj-r60', { stage: 'assets_ready' });
  const blockedSb = evaluateStageGuards('storyboard_ready', {
    continuityReport: { errorCount: 2, warningCount: 1, blocked: true },
  }, sAssets);
  assert.equal(blockedSb.ok, false);
  assert.ok(blockedSb.failed.some((c) => c.id === 'continuity_check'));

  const warnOnlySb = evaluateStageGuards('storyboard_ready', {
    continuityReport: { errorCount: 0, warningCount: 2, blocked: false },
  }, sAssets);
  assert.equal(warnOnlySb.ok, true);

  const sVoice = createInitialChapterPipelineState('proj-r60', { stage: 'voice_ready' });
  const blockedQc = transitionChapterStage(sVoice, {
    to: 'qc_passed',
    gateContext: {
      continuityReport: { errorCount: 1, warningCount: 0, blocked: true },
      dialogueDensity: { blocked: true, issues: [{ message: '对白保留率过低' }] },
    },
  });
  assert.equal(blockedQc.ok, false);
  assert.equal(blockedQc.code, 'GUARD_BLOCKED');
});

test('episodeQc final quality gates block delivery on dialogue volume loss or continuity break', () => {
  const missingSegs = [
    { id: 'S1', blockId: 'B1', sceneId: '雨夜巷口 · 夜', location: '雨夜巷口', time: '夜', speaker: '林默', dialogue: '再等五分钟。', characterStates: { 林默: { outfit: '深色风衣' } } },
    { id: 'S2', blockId: 'B1', sceneId: '废旧仓库 · 黄昏', location: '废旧仓库', time: '黄昏', speaker: '苏晴', dialogue: '', characterStates: { 林默: { outfit: '白色西装' } } },
  ];

  const dv = checkDialogueVolumeQc(
    { segments: missingSegs },
    { script: SOURCE_SCRIPT, plan: FULL_SHOTS },
  );
  assert.equal(dv.verdict, 'fail');
  assert.equal(dv.blocked, true);
  assert.ok(dv.missingSegments.length > 0);

  const ct = checkContinuityQc(missingSegs);
  assert.equal(ct.verdict, 'fail');
  assert.equal(ct.blocked, true);

  const blockedReport = runQualityGatesQc({
    scriptBaseline: SOURCE_SCRIPT,
    planBaseline: FULL_SHOTS,
    actualSegments: missingSegs,
  });
  assert.equal(blockedReport.passed, false);
  assert.equal(blockedReport.blocked, true);
  assert.equal(blockedReport.deliveryStatus, 'blocked');
  assert.ok(blockedReport.repairGuide.length >= 1);

  const greenReport = runQualityGatesQc({
    scriptBaseline: SOURCE_SCRIPT,
    planBaseline: FULL_SHOTS,
    actualSegments: FULL_SHOTS.map((s) => ({
      ...s,
      blockId: 'B1',
      location: '雨夜巷口',
      time: '夜',
    })),
  });
  assert.equal(greenReport.passed, true);
  assert.equal(greenReport.blocked, false);
  assert.equal(greenReport.deliveryStatus, 'ready');
});
