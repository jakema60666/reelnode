import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import * as rules from '../src/core/huobaoRules.js';
import {
  FLOW_CLIP_SEC,
  FLOW_CLIP_MIN_MERGE_SEC,
  planFlowDurations,
  buildFlowExecutionPlan,
} from '../src/core/flowDurationPlanner.js';
import {
  FLOW_MAX_SEGMENT_SEC,
  normalizeExecutorFields,
  normalizeFlowVideoPayload,
} from '../src/core/executorProtocol.js';
import { FLOW_CLIP_SEC as EXPORT_FLOW_CLIP_SEC, buildTimelineFfmpegCommand } from '../server/timelineExport.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function loadBrowserRunners() {
  const huobaoCode = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-huobao-prompt.js'), 'utf8');
  const flowCode = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-flow-planner.js'), 'utf8');
  const doc = {
    readyState: 'loading',
    addEventListener: () => {},
    getElementById: () => null,
    createElement: () => ({ addEventListener: () => {}, appendChild: () => {}, querySelector: () => null, querySelectorAll: () => [] }),
  };
  const win = { document: doc };
  const ctx = vm.createContext({
    window: win,
    document: doc,
    navigator: {},
    console,
    Math,
    Number,
    String,
    Array,
    Object,
    Set,
    JSON,
    RegExp,
  });
  vm.runInContext(huobaoCode, ctx, { filename: 'canvas/mvp-huobao-prompt.js' });
  vm.runInContext(flowCode, ctx, { filename: 'canvas/mvp-flow-planner.js' });
  return { huobaoUi: win.ReelNodeHuobaoPrompt, flowUi: win.ReelNodeFlowPlanner };
}

test('1. Single Source of Truth FLOW_CLIP_SEC === 8 across core, executor, export, and browser UI', () => {
  assert.equal(rules.FLOW_CLIP_SEC, 8);
  assert.equal(FLOW_CLIP_SEC, rules.FLOW_CLIP_SEC);
  assert.equal(FLOW_CLIP_MIN_MERGE_SEC, rules.FLOW_CLIP_MIN_MERGE_SEC);
  assert.equal(FLOW_MAX_SEGMENT_SEC, rules.FLOW_CLIP_SEC);
  assert.equal(EXPORT_FLOW_CLIP_SEC, rules.FLOW_CLIP_SEC);

  const { huobaoUi, flowUi } = loadBrowserRunners();
  assert.equal(huobaoUi.RULES.FLOW_CLIP_SEC, rules.FLOW_CLIP_SEC);
  assert.equal(huobaoUi.RULES.FLOW_CLIP_MIN_MERGE_SEC, rules.FLOW_CLIP_MIN_MERGE_SEC);
  assert.equal(flowUi.FLOW_CLIP_SEC, rules.FLOW_CLIP_SEC);
  assert.equal(flowUi.FLOW_CLIP_MIN_MERGE_SEC, rules.FLOW_CLIP_MIN_MERGE_SEC);
});

test('2. Overlong shots (13s and 19s) split automatically into <= 8s parts with zero dropped dialogue', () => {
  const long13 = '我们必须在天亮之前把备份硬盘送到地下车库。如果让安保队先拿到名单，前面所有的努力都会白费。';
  const long19 = '听好了，车就停在负二层拐角。你从东侧消防通道撤离，不要回头看监控探头。只要过了闸机口，外面的联络人会立刻接应你离开市区。';

  const plan = planFlowDurations([
    { id: 'S1', sceneId: '天台走廊', durationSec: 13, dialogue: long13 },
    { id: 'S2', sceneId: '地下车库', durationSec: 19, dialogue: long19 },
  ]);

  assert.equal(plan.ok, true);
  assert.equal(plan.summary.overflowCount, 0);
  assert.equal(plan.summary.splitCount, 2);

  const s1Parts = plan.segments.filter((s) => s.parentShotId === 'S1');
  const s2Parts = plan.segments.filter((s) => s.parentShotId === 'S2');
  assert.equal(s1Parts.length, 2);
  assert.equal(s2Parts.length, 3);

  for (const seg of plan.segments) {
    assert.ok(seg.durationSec <= FLOW_CLIP_SEC + 1e-6, `Segment ${seg.segmentId} exceeds 8s: ${seg.durationSec}`);
    assert.equal(seg.engine, 'flow');
    assert.equal(seg.maxSegmentSec, 8);
  }

  // Verify partIndex/partTotal metadata and zero dropped characters
  assert.deepEqual(s1Parts.map((p) => `${p.partIndex}/${p.partTotal}`), ['1/2', '2/2']);
  assert.deepEqual(s2Parts.map((p) => `${p.partIndex}/${p.partTotal}`), ['1/3', '2/3', '3/3']);
  assert.equal(s1Parts.map((p) => p.dialogue).join(''), long13);
  assert.equal(s2Parts.map((p) => p.dialogue).join(''), long19);

  // Strict sum reconciliation
  const sumDur = plan.segments.reduce((s, x) => s + x.durationSec, 0);
  assert.ok(Math.abs(plan.summary.totalPlannedSec - sumDur) <= 1e-6);
});

test('3. Adjacent same-scene short segments merge <= 8s; cross-scene short segments are strictly blocked', () => {
  const plan = planFlowDurations([
    { id: 'S1', sceneId: '天台走廊', durationSec: 2.0, dialogue: '你先走！' },
    { id: 'S2', sceneId: '天台走廊', durationSec: 2.5, dialogue: '我掩护你。' },
    { id: 'S3', sceneId: '地下车库', durationSec: 2.2, dialogue: '门开了。' },
  ]);

  assert.equal(plan.ok, true);
  assert.equal(plan.summary.overflowCount, 0);
  assert.equal(plan.summary.mergeCount, 1);
  assert.equal(plan.summary.crossSceneBlockedCount, 1);
  assert.equal(plan.segments.length, 2);

  // S1 + S2 merged in same scene
  const merged = plan.segments[0];
  assert.equal(merged.planAction, 'merge');
  assert.deepEqual(merged.mergedFromShotIds, ['S1', 'S2']);
  assert.equal(merged.sceneId, '天台走廊');
  assert.ok(Math.abs(merged.durationSec - 4.5) <= 1e-6);
  assert.deepEqual(merged.dialogueLines, ['你先走！', '我掩护你。']);
  assert.match(merged.mergeReason, /同场景/);

  // S3 stayed separate due to cross-scene rule
  const separate = plan.segments[1];
  assert.equal(separate.sceneId, '地下车库');
  assert.deepEqual(separate.mergedFromShotIds, ['S3']);
  assert.ok(plan.warnings.some((w) => w.code === 'CROSS_SCENE_MERGE_BLOCKED'));
});

test('4. Dialogue estimation reuses huobaoRules.js and totals reconcile strictly', () => {
  const shots = [
    { id: 'A1', sceneId: '办公室', durationSec: 5, dialogue: '这份合同有问题，必须立刻停下来核对。' },
    { id: 'A2', sceneId: '办公室', durationSec: 11, dialogue: '如果你不相信我的判断，现在就可以调取昨晚的门禁记录和监控录像来证明。' },
    { id: 'A3', sceneId: '走廊', durationSec: 2.0, dialogue: '等一下。' },
  ];

  const plan = planFlowDurations(shots);
  const sumDur = plan.segments.reduce((s, x) => s + x.durationSec, 0);
  const sumDlg = plan.segments.reduce((s, x) => s + x.estimatedDialogueSec, 0);

  assert.ok(Math.abs(plan.summary.totalPlannedSec - sumDur) <= 1e-6);
  assert.ok(Math.abs(plan.summary.estimatedDialogueTotalSec - sumDlg) <= 1e-6);
  assert.equal(plan.summary.overflowCount, 0);

  for (const seg of plan.segments) {
    const expected = seg.dialogue ? rules.estimateDialogueDuration(seg.dialogue).recommendedSec : 0;
    assert.ok(Math.abs(seg.estimatedDialogueSec - expected) <= 1e-3);
  }
});

test('5. Executor protocol & timeline export propagate FLOW_CLIP_SEC = 8 without altering default engine mapping', () => {
  const flowPlan = buildFlowExecutionPlan([
    { id: 'E1', sceneId: '天台', durationSec: 10, dialogue: '时间不多了，我们马上出发。' },
  ]);
  assert.equal(flowPlan.maxSegmentSec, 8);
  assert.equal(flowPlan.overflowCount, 0);

  const task = normalizeExecutorFields({
    modality: 'video',
    status: 'queued',
    maxSegmentSec: 15, // clamped to 8
    flowPlan,
  });
  assert.equal(task.provider, 'flow');
  assert.equal(task.engineId, 'flow-veo-web');
  assert.equal(task.maxSegmentSec, 8);
  assert.equal(task.flowPlan.flowCallCount, 2);

  const payload = normalizeFlowVideoPayload({ maxSegmentSec: 20 });
  assert.equal(payload.maxSegmentSec, 8);

  const built = buildTimelineFfmpegCommand({
    projectId: 'r58_test',
    clips: [{ id: 'c1', track: 'video', startSec: 0, durationSec: 6, sourceRef: 'clip_1.mp4' }],
  });
  assert.equal(built.ok, true);
  assert.equal(built.flowMaxSegmentSec, 8);
});
