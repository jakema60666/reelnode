/**
 * ReelNode - r68-p1-assets-review.test.mjs
 * P1 第二组：assetPassports / reviewRework / mediaInspect / documentView。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createAssetPassport,
  addLook,
  updateLook,
  getLook,
  importPassportToProject,
  findImageReferences,
  deletePassportImage,
} from '../src/core/assetPassports.js';

import {
  normalizeVerdict,
  createReview,
  summarizeReviews,
  createReworkOrder,
  approveReworkOrder,
  reworkOrderToTask,
  submitReworkTask,
  approveReworkTask,
  rejectReworkTask,
} from '../src/core/reviewRework.js';

import {
  splitShotsByCutPoints,
  assessShotSplit,
  buildCutList,
  formatCutListText,
  diffSubtitles,
  validateSubtitleText,
  createVersionStack,
  applyMediaRevision,
  getPreviousVersion,
  restorePreviousVersion,
} from '../src/core/mediaInspect.js';

import {
  buildScriptNodeIndex,
  locateNodesForScriptLine,
  locateScriptLinesForNode,
  applyDialogueEdit,
  applyNodeDialogueEdit,
  buildMultiCanvasIndex,
  listEpisodeAssets,
  findAssetCanvases,
} from '../src/core/documentView.js';

// ---------- assetPassports ----------

function libraryCostume() {
  return {
    id: 'costume_lin',
    kind: 'costume',
    name: '林墨夜行衣',
    description: '玄色劲装，银线暗纹',
    version: 3,
    images: [
      { id: 'img_front', ref: 'assets/lin_front.png', role: 'front' },
      { id: 'img_back', ref: 'assets/lin_back.png', role: 'back' },
    ],
    looks: [
      { id: 'look_rain', name: '雨夜造型', imageIds: ['img_front'], fields: { wet: true, palette: ['玄', '银'] } },
    ],
  };
}

test('护照：服装/道具两类，非法类型拦截，looks 引用护照外图拦截', () => {
  const ok = createAssetPassport(libraryCostume());
  assert.equal(ok.ok, true);
  assert.equal(ok.passport.kindLabel, '服装');
  assert.equal(ok.passport.looks[0].passportId, 'costume_lin');
  assert.equal(Object.isFrozen(ok.passport), true);
  assert.equal(Object.isFrozen(ok.passport.looks[0].fields), true);

  const prop = createAssetPassport({ id: 'prop_sword', kind: '道具', name: '青锋长剑', images: [] });
  assert.equal(prop.ok, true);
  assert.equal(prop.passport.kind, 'prop');

  const badKind = createAssetPassport({ id: 'x', kind: 'scene', name: '场景不该进护照' });
  assert.equal(badKind.ok, false);
  assert.equal(badKind.diagnostics[0].code, 'PASSPORT_KIND_INVALID');

  const badLook = createAssetPassport({
    ...libraryCostume(),
    looks: [{ id: 'look_bad', name: '坏造型', imageIds: ['img_elsewhere'] }],
  });
  assert.equal(badLook.ok, false);
  assert.ok(badLook.diagnostics.some((d) => d.code === 'LOOK_IMAGE_UNKNOWN'));
});

test('looks 子实体：新增/更新/查询，重复 id 与外图拦截且不改原护照', () => {
  const { passport } = createAssetPassport(libraryCostume());
  const added = addLook(passport, { id: 'look_snow', name: '雪夜造型', imageIds: ['img_back'] });
  assert.equal(added.ok, true);
  assert.equal(added.passport.looks.length, 2);
  assert.equal(passport.looks.length, 1);

  const dup = addLook(added.passport, { id: 'look_snow', name: '重复', imageIds: [] });
  assert.equal(dup.ok, false);
  assert.equal(dup.diagnostics[0].code, 'LOOK_DUPLICATE_ID');

  const updated = updateLook(added.passport, 'look_snow', { name: '雪夜大氅', imageIds: ['img_front', 'img_back'] });
  assert.equal(updated.ok, true);
  assert.equal(getLook(updated.passport, 'look_snow').name, '雪夜大氅');
  assert.equal(getLook(updated.passport, 'look_none'), null);
});

test('导入即复制隔离：改库（含嵌套）不影响项目副本，副本溯源且 id 隔离', () => {
  const library = libraryCostume();
  const project = { id: 'proj_1', assets: [] };
  const imported = importPassportToProject(library, project, { importedAt: '2026-12-27T00:00:00Z' });
  assert.equal(imported.ok, true);
  assert.equal(imported.asset.id, 'costume_lin__copy');
  assert.equal(imported.asset.sourcePassportId, 'costume_lin');
  assert.equal(imported.asset.sourceVersion, 3);
  assert.equal(imported.asset.images[0].id, 'img_front__copy');
  assert.deepEqual(imported.asset.looks[0].imageIds, ['img_front__copy']);
  assert.equal(imported.project.assets.length, 1);
  assert.equal(project.assets.length, 0);

  // 改库：名称、图片、造型嵌套字段全改
  library.name = '改过的夜行衣';
  library.images[0].ref = 'assets/changed.png';
  library.looks[0].fields.palette.push('红');
  library.looks[0].name = '改过的造型';

  const copy = imported.project.assets[0];
  assert.equal(copy.name, '林墨夜行衣');
  assert.equal(copy.images[0].ref, 'assets/lin_front.png');
  assert.deepEqual(copy.looks[0].fields.palette, ['玄', '银']);
  assert.equal(copy.looks[0].name, '雨夜造型');
  assert.throws(() => { copy.name = '偷改副本'; }, TypeError);

  // 二次导入同护照自动避开 id 冲突
  const again = importPassportToProject(libraryCostume(), imported.project);
  assert.equal(again.ok, true);
  assert.equal(again.asset.id, 'costume_lin__copy_2');
  assert.equal(again.project.assets.length, 2);
});

test('删被引用图拦截并列镜；无引用可删并摘除造型引用', () => {
  const { passport } = createAssetPassport(libraryCostume());
  const shots = [
    { id: 'shot_1', name: '竹林对峙', assetRefs: [{ assetId: 'costume_lin', imageId: 'img_front', lookId: 'look_rain' }] },
    { id: 'shot_2', name: '转身离去', imageRefs: ['img_front'] },
    { id: 'shot_3', name: '空镜', imageRefs: ['img_other'] },
  ];
  const refs = findImageReferences(shots, 'img_front');
  assert.deepEqual(refs.map((r) => r.shotId), ['shot_1', 'shot_2']);

  const blocked = deletePassportImage(passport, 'img_front', shots);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.blocked, true);
  assert.deepEqual(blocked.diagnostics[0].referencingShotIds, ['shot_1', 'shot_2']);
  assert.match(blocked.diagnostics[0].message, /竹林对峙/);
  assert.equal(blocked.passport.images.length, 2);

  const removed = deletePassportImage(passport, 'img_back', shots);
  assert.equal(removed.ok, true);
  assert.deepEqual(removed.passport.images.map((i) => i.id), ['img_front']);

  const missing = deletePassportImage(passport, 'img_none', shots);
  assert.equal(missing.ok, false);
  assert.equal(missing.diagnostics[0].code, 'IMAGE_NOT_FOUND');
});

// ---------- reviewRework ----------

function fixReview(extra = {}) {
  return createReview({
    id: 'rev_1',
    targetId: 'shot_7',
    verdict: '修',
    reviewerId: 'reviewer_a',
    notes: '后半段口型漂移',
    keepRanges: [{ startSec: 0, endSec: 3.2, note: '开场推镜保留' }],
    acceptanceCriteria: ['口型与对白逐字对齐', '保留区间画面不变'],
    ...extra,
  }).review;
}

test('四值结论：保/修/废/过只认四值，汇总计数', () => {
  assert.equal(normalizeVerdict('保'), 'keep');
  assert.equal(normalizeVerdict('fix'), 'fix');
  assert.equal(normalizeVerdict('废'), 'scrap');
  assert.equal(normalizeVerdict('pass'), 'pass');
  assert.equal(normalizeVerdict('还行'), null);

  const bad = createReview({ targetId: 'shot_1', verdict: '还行', reviewerId: 'r1' });
  assert.equal(bad.ok, false);
  assert.equal(bad.diagnostics[0].code, 'VERDICT_INVALID');

  const counts = summarizeReviews([
    { verdict: '保' }, { verdict: '修' }, { verdict: '修' }, { verdict: '过' }, { verdict: '废' }, { verdict: '?' },
  ]);
  assert.deepEqual({ ...counts }, { keep: 1, fix: 2, scrap: 1, pass: 1, invalid: 1, total: 6 });
});

test('返工单：只有修能开单，保留区间+验收标准缺一不开，重叠区间拦截', () => {
  for (const verdict of ['保', '废', '过']) {
    const review = createReview({ targetId: 'shot_1', verdict, reviewerId: 'r1' }).review;
    const res = createReworkOrder(review, { keepRanges: [[0, 1]], acceptanceCriteria: ['x'] });
    assert.equal(res.ok, false, verdict);
    assert.equal(res.diagnostics[0].code, 'REWORK_NOT_ALLOWED');
  }

  const noRanges = createReworkOrder(fixReview({ keepRanges: [] }));
  assert.equal(noRanges.ok, false);
  assert.ok(noRanges.diagnostics.some((d) => d.code === 'KEEP_RANGES_MISSING'));

  const noCriteria = createReworkOrder(fixReview({ acceptanceCriteria: [] }));
  assert.equal(noCriteria.ok, false);
  assert.ok(noCriteria.diagnostics.some((d) => d.code === 'ACCEPTANCE_CRITERIA_MISSING'));

  const overlap = createReworkOrder(fixReview({ keepRanges: [[0, 4], [3, 6]] }));
  assert.equal(overlap.ok, false);
  assert.ok(overlap.diagnostics.some((d) => d.code === 'KEEP_RANGES_OVERLAP'));

  const order = createReworkOrder(fixReview());
  assert.equal(order.ok, true);
  assert.deepEqual(order.order.keepRanges, [{ startSec: 0, endSec: 3.2, note: '开场推镜保留' }]);
  assert.equal(order.order.status, 'open');
});

test('返工单转任务带保留区间+验收标准；批准只用户且防自审全链', () => {
  const { order } = createReworkOrder(fixReview());

  // agent 不能批准
  const byAgent = approveReworkOrder(order, { id: 'agent_1', role: 'agent' });
  assert.equal(byAgent.ok, false);
  assert.equal(byAgent.diagnostics[0].code, 'APPROVER_NOT_USER');

  // 审查者本人即使是用户身份也不能批自己的单
  const byReviewer = approveReworkOrder(order, { id: 'reviewer_a', role: 'user' });
  assert.equal(byReviewer.ok, false);
  assert.equal(byReviewer.diagnostics[0].code, 'SELF_APPROVAL_FORBIDDEN');

  const approved = approveReworkOrder(order, { id: 'ma', role: 'user' });
  assert.equal(approved.ok, true);
  assert.equal(approved.order.status, 'approved');
  assert.equal(approved.order.approvedBy, 'ma');

  const { task, order: taskedOrder } = reworkOrderToTask(approved.order, { assigneeId: 'agent_1' });
  assert.equal(taskedOrder.status, 'task_created');
  assert.deepEqual(task.keepRanges, order.keepRanges);
  assert.deepEqual(task.acceptanceCriteria, order.acceptanceCriteria);
  assert.equal(task.status, 'todo');

  // 未提交不能批准成果
  const early = approveReworkTask(task, { id: 'ma', role: 'user' });
  assert.equal(early.ok, false);
  assert.equal(early.diagnostics[0].code, 'TASK_NOT_SUBMITTED');

  const submitted = submitReworkTask(task, { submittedBy: 'agent_1', resultRef: 'out/shot_7_v2.mp4' }).task;

  // 审查者不能批准自己返工的成果；提交者不能自批；agent 不能批
  assert.equal(approveReworkTask(submitted, { id: 'reviewer_a', role: 'user' }).diagnostics[0].code, 'SELF_APPROVAL_FORBIDDEN');
  assert.equal(approveReworkTask(submitted, { id: 'agent_1', role: 'user' }).diagnostics[0].code, 'SELF_APPROVAL_FORBIDDEN');
  assert.equal(approveReworkTask(submitted, { id: 'agent_2', role: 'agent' }).diagnostics[0].code, 'APPROVER_NOT_USER');

  const final = approveReworkTask(submitted, { id: 'ma', role: 'user' });
  assert.equal(final.ok, true);
  assert.equal(final.task.status, 'approved');

  const rejected = rejectReworkTask(submitted, { id: 'ma', role: 'user' }, { reason: '保留区间被动过' });
  assert.equal(rejected.ok, true);
  assert.equal(rejected.task.status, 'rejected');
});

// ---------- mediaInspect ----------

test('拉片拆镜：60 秒按切点分镜，镜数=切点+1，时长守恒，±1 验收', () => {
  const split = splitShotsByCutPoints({ durationSec: 60, cutPoints: [42.5, 10, 25, 10.01, 0, 60, 99] });
  assert.equal(split.ok, true);
  // 有效切点 10/25/42.5；10.01 近重复合并，0/60/99 越界剔除
  assert.deepEqual(split.cutPoints, [10, 25, 42.5]);
  assert.equal(split.shotCount, 4);
  assert.equal(split.shots.reduce((sum, s) => sum + s.durationSec, 0), 60);
  assert.deepEqual(split.shots.map((s) => [s.startSec, s.endSec]), [[0, 10], [10, 25], [25, 42.5], [42.5, 60]]);
  assert.ok(split.diagnostics.some((d) => d.code === 'CUT_POINT_DUPLICATE'));
  assert.equal(split.diagnostics.filter((d) => d.code === 'CUT_POINT_OUT_OF_RANGE').length, 3);

  const within = assessShotSplit({ durationSec: 60, cutPoints: [10, 25, 42.5], expectedShotCount: 5 });
  assert.equal(within.withinTolerance, true);
  assert.equal(within.delta, -1);
  assert.equal(within.ok, true);

  const outside = assessShotSplit({ durationSec: 60, cutPoints: [10, 25, 42.5], expectedShotCount: 7 });
  assert.equal(outside.withinTolerance, false);
  assert.equal(outside.ok, false);
  assert.ok(outside.diagnostics.some((d) => d.code === 'SHOT_COUNT_OUT_OF_TOLERANCE'));

  const noCut = splitShotsByCutPoints({ durationSec: 60, cutPoints: [] });
  assert.equal(noCut.shotCount, 1);
  assert.equal(splitShotsByCutPoints({ durationSec: 0, cutPoints: [] }).ok, false);
});

test('剪辑单 CUT：编号/源入出/时间线落点，空洞与重叠被报', () => {
  const cutList = buildCutList([
    { shotId: 'shot_001', sourceInSec: 0, sourceOutSec: 10 },
    { shotId: 'shot_003', sourceInSec: 25, sourceOutSec: 42.5 },
    { shotId: 'shot_002', sourceInSec: 12, sourceOutSec: 20 },
  ]);
  assert.equal(cutList.ok, true);
  assert.deepEqual(cutList.cuts.map((c) => c.cutId), ['CUT-001', 'CUT-002', 'CUT-003']);
  assert.deepEqual(cutList.cuts.map((c) => [c.timelineStartSec, c.timelineEndSec]), [[0, 10], [10, 27.5], [27.5, 35.5]]);
  assert.equal(cutList.totalDurationSec, 35.5);
  assert.match(formatCutListText(cutList), /CUT-002 {2}shot_003/);

  const gapped = buildCutList([
    { shotId: 'a', sourceInSec: 0, sourceOutSec: 5 },
    { shotId: 'b', sourceInSec: 0, sourceOutSec: 5, timelineStartSec: 8 },
  ]);
  assert.equal(gapped.ok, false);
  assert.ok(gapped.diagnostics.some((d) => d.code === 'CUT_TIMELINE_GAP' && d.gapSec === 3));

  const overlapped = buildCutList([
    { shotId: 'a', sourceInSec: 0, sourceOutSec: 5 },
    { shotId: 'b', sourceInSec: 0, sourceOutSec: 5, timelineStartSec: 4 },
  ]);
  assert.ok(overlapped.diagnostics.some((d) => d.code === 'CUT_TIMELINE_OVERLAP'));
});

test('字幕逐字 diff：改一字被拦并定位，标点变化也算改', () => {
  const expected = [
    { id: 'c1', startSec: 0, endSec: 2, text: '你跪错人了。' },
    { id: 'c2', startSec: 2, endSec: 4, text: '账本在我手里' },
  ];
  const exact = validateSubtitleText(expected, expected.map((c) => ({ ...c })));
  assert.equal(exact.ok, true);
  assert.equal(exact.blocked, false);

  const oneChar = validateSubtitleText(expected, [
    { id: 'c1', text: '你跪错人了。' },
    { id: 'c2', text: '账本在他手里' },
  ]);
  assert.equal(oneChar.ok, false);
  assert.equal(oneChar.blocked, true);
  assert.equal(oneChar.changedCharCount, 1);
  assert.deepEqual(oneChar.cueDiffs[0].differences, [
    { type: 'replace', position: 3, expectedChar: '我', actualChar: '他' },
  ]);
  assert.ok(oneChar.diagnostics.some((d) => d.code === 'SUBTITLE_TEXT_CHANGED'));

  const punctuation = diffSubtitles('你跪错人了。', '你跪错人了！');
  assert.equal(punctuation.exact, false);
  assert.equal(punctuation.changedCharCount, 1);

  const inserted = diffSubtitles(['账本在我手里'], ['账本就在我手里']);
  assert.equal(inserted.cueDiffs[0].differences[0].type, 'insert');
});

test('上一版保留：修订压栈、取上一版、回滚不丢被换下的版本', () => {
  let stack = createVersionStack({ version: 1, text: '初版字幕' });
  stack = applyMediaRevision(stack, { version: 2, text: '二版字幕' });
  assert.equal(stack.current.version, 2);
  assert.equal(getPreviousVersion(stack).version, 1);
  assert.equal(stack.history.length, 1);

  stack = applyMediaRevision(stack, { version: 3, text: '三版字幕' });
  assert.equal(getPreviousVersion(stack).version, 2);
  assert.deepEqual(stack.history.map((v) => v.version), [1, 2]);

  const rolled = restorePreviousVersion(stack);
  assert.equal(rolled.ok, true);
  assert.equal(rolled.stack.current.version, 2);
  assert.ok(rolled.stack.history.some((v) => v.version === 3));

  const empty = restorePreviousVersion(createVersionStack());
  assert.equal(empty.ok, false);
  assert.equal(empty.diagnostics[0].code, 'NO_PREVIOUS_VERSION');
});

// ---------- documentView ----------

function documentFixture() {
  return {
    script: {
      lines: [
        { lineId: 'line_1', sceneId: 'sc1', speaker: '林墨', dialogue: '账本在我手里。', nodeId: 'node_1', episodeId: 'ep01' },
        { lineId: 'line_2', sceneId: 'sc1', speaker: '苏蔓', dialogue: '你跪错人了。' },
        { lineId: 'line_3', sceneId: 'sc2', speaker: '旁白', dialogue: '雪落无声。' },
      ],
    },
    nodes: [
      {
        id: 'node_1', type: 'shot', canvasId: 'canvas_ep01', episodeId: 'ep01',
        dialogue: '账本在我手里。', prompt: '雪夜竹林中景', camera: '推镜', durationSec: 4,
        position: { x: 10, y: 20 },
      },
      {
        id: 'node_2', type: 'shot', canvasId: 'canvas_ep01', episodeId: 'ep01', lineId: 'line_2',
        data: { dialogue: '你跪错人了。', prompt: '苏蔓特写' },
      },
      { id: 'node_orphan', type: 'note', canvasId: 'canvas_ep01' },
    ],
  };
}

test('剧本⇄节点双向定位，未映射行/节点单独列出', () => {
  const doc = documentFixture();
  const index = buildScriptNodeIndex(doc);
  assert.deepEqual(index.byLineId.line_1, ['node_1']);
  assert.deepEqual(index.byLineId.line_2, ['node_2']);
  assert.deepEqual(index.byNodeId.node_2, ['line_2']);
  assert.deepEqual(index.unmappedLineIds, ['line_3']);
  assert.deepEqual(index.unmappedNodeIds, ['node_orphan']);

  const toNode = locateNodesForScriptLine(doc, 'line_1');
  assert.equal(toNode.ok, true);
  assert.deepEqual(toNode.nodes, [{ nodeId: 'node_1', canvasId: 'canvas_ep01', episodeId: 'ep01', type: 'shot' }]);

  const toLine = locateScriptLinesForNode(doc, 'node_2');
  assert.equal(toLine.ok, true);
  assert.equal(toLine.lines[0].lineId, 'line_2');
  assert.equal(toLine.lines[0].speaker, '苏蔓');

  assert.equal(locateNodesForScriptLine(doc, 'line_none').diagnostics[0].code, 'LINE_NOT_FOUND');
  assert.equal(locateNodesForScriptLine(doc, 'line_3').diagnostics[0].code, 'LINE_UNMAPPED');
  assert.equal(locateScriptLinesForNode(doc, 'node_none').diagnostics[0].code, 'NODE_NOT_FOUND');
});

test('改对白同步不冲其他字段：剧本→节点与节点→剧本，入参不被改', () => {
  const doc = documentFixture();
  const edited = applyDialogueEdit(doc, { lineId: 'line_1', dialogue: '账本，一直在我手里。' });
  assert.equal(edited.ok, true);
  assert.deepEqual(edited.changedNodeIds, ['node_1']);
  const nextNode = edited.document.nodes[0];
  assert.equal(nextNode.dialogue, '账本，一直在我手里。');
  assert.equal(edited.document.script.lines[0].dialogue, '账本，一直在我手里。');
  // 其他字段原样
  assert.equal(nextNode.prompt, '雪夜竹林中景');
  assert.equal(nextNode.camera, '推镜');
  assert.equal(nextNode.durationSec, 4);
  assert.deepEqual(nextNode.position, { x: 10, y: 20 });
  assert.deepEqual(edited.document.nodes[1], doc.nodes[1]);
  assert.deepEqual(edited.document.script.lines[1], doc.script.lines[1]);
  // 入参未被修改
  assert.equal(doc.nodes[0].dialogue, '账本在我手里。');
  assert.equal(doc.script.lines[0].dialogue, '账本在我手里。');

  const reverse = applyNodeDialogueEdit(doc, { nodeId: 'node_2', dialogue: '你跪错人了，林墨。' });
  assert.equal(reverse.ok, true);
  assert.deepEqual(reverse.changedLineIds, ['line_2']);
  assert.equal(reverse.document.nodes[1].data.dialogue, '你跪错人了，林墨。');
  assert.equal(reverse.document.nodes[1].data.prompt, '苏蔓特写');
  assert.equal(reverse.document.script.lines[1].dialogue, '你跪错人了，林墨。');

  assert.equal(applyDialogueEdit(doc, { lineId: 'line_1', dialogue: '  ' }).diagnostics[0].code, 'DIALOGUE_EMPTY');
  assert.equal(applyDialogueEdit(doc, { lineId: 'line_none', dialogue: 'x' }).ok, false);
});

test('多画布资产/分集索引：资产跨画布、分集清单', () => {
  const canvases = [
    {
      id: 'canvas_ep01', name: '第一集画布', episodeId: 'ep01',
      assets: [{ id: 'costume_lin__copy' }, { id: 'scene_bamboo' }],
      nodes: [{ id: 'node_1', assetRefs: [{ assetId: 'prop_sword' }] }],
    },
    {
      id: 'canvas_ep02', episodeId: 'ep02',
      assets: ['costume_lin__copy'],
      nodes: [{ id: 'node_9', assetId: 'scene_bamboo' }],
    },
    { id: 'canvas_lib', name: '资产库画布', assets: [{ id: 'prop_sword' }], nodes: [] },
    { name: '无 id 画布', assets: [] },
  ];
  const index = buildMultiCanvasIndex(canvases);
  assert.deepEqual(index.episodeIds, ['ep01', 'ep02']);
  assert.deepEqual(index.byAssetId.costume_lin__copy.canvasIds, ['canvas_ep01', 'canvas_ep02']);
  assert.deepEqual(index.byAssetId.costume_lin__copy.episodeIds, ['ep01', 'ep02']);
  assert.deepEqual(index.byAssetId.prop_sword.canvasIds, ['canvas_ep01', 'canvas_lib']);
  assert.ok(index.diagnostics.some((d) => d.code === 'CANVAS_ID_MISSING'));

  const ep01 = listEpisodeAssets(index, 'ep01');
  assert.deepEqual(ep01.canvasIds, ['canvas_ep01']);
  assert.deepEqual(ep01.assetIds, ['costume_lin__copy', 'scene_bamboo', 'prop_sword']);
  assert.deepEqual(ep01.nodeIds, ['node_1']);

  assert.deepEqual(findAssetCanvases(canvases, 'scene_bamboo').canvasIds, ['canvas_ep01', 'canvas_ep02']);
  assert.deepEqual(listEpisodeAssets(index, 'ep99').assetIds, []);
});
