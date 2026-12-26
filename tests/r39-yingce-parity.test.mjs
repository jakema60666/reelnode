import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  createReferenceNodeData,
  getReferenceDescription,
  resolveOrderedReferences,
  syncReferenceNodesToEpisodeSpec,
} from '../src/core/referenceNodes.js';

import {
  normalizeVoiceFields,
  hasVoiceSample,
  summarizeBoundVoices,
  validateAssetLibraryItem,
  findCanvasReferencesForLibraryItem,
  planExtractCharacters,
  planExtractScenes,
  planStoryboardPlan,
  planStoryboardRepair,
  rectIntersectsBox,
  selectNodesInMarquee,
  validateAndNormalizeCanvasJson,
  DEFAULT_CONCURRENCY_CAP,
  createQueueTask,
  canStartNextTask,
  transitionQueueTask,
  summarizeQueue,
} from '../src/core/yingceParity.js';

import {
  listAssetLibrary,
  upsertAssetLibraryItem,
  removeAssetLibraryItem,
} from '../server/assetLibrary.mjs';

import {
  listQueueTasks,
  enqueueQueueTask,
  cancelQueueTask,
  retryQueueTask,
  updateQueueTaskStatus,
} from '../server/taskQueue.mjs';

function makeTmpDir(prefix = 'reelnode-r39-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Feature 1: character_card voice sample & dubbing instruction default blank & propagate to shot refs/spec', () => {
  const blank = createReferenceNodeData('character_card');
  assert.equal(blank.voiceSampleUrl, '');
  assert.equal(blank.voiceSampleLabel, '');
  assert.equal(blank.dubbingInstruction, '');
  assert.equal(hasVoiceSample(blank), false);

  const filled = createReferenceNodeData('character_card', {
    slotTag: '阿岚',
    voiceSampleUrl: 'https://example.com/alan-voice.wav',
    voiceSampleLabel: '阿岚-冷静低音-4s',
    dubbingInstruction: '语速偏慢，尾音略带克制感',
  });
  assert.equal(hasVoiceSample(filled), true);
  assert.deepEqual(normalizeVoiceFields(filled), {
    voiceSampleUrl: 'https://example.com/alan-voice.wav',
    voiceSampleLabel: '阿岚-冷静低音-4s',
    dubbingInstruction: '语速偏慢，尾音略带克制感',
  });

  const nodes = [
    { id: 'c1', type: 'character_card', title: '阿岚 · 角色卡', data: filled },
    { id: 'v1', type: 'video', title: '镜头 1', data: { prompt: '@阿岚 走过街角' } },
  ];
  const edges = [{ id: 'e1', from: 'c1', to: 'v1' }];

  const desc = getReferenceDescription(nodes[0]);
  assert.match(desc, /配音指令：语速偏慢/);
  assert.match(desc, /声音样本：阿岚-冷静低音-4s/);

  const ordered = resolveOrderedReferences(nodes, edges, 'v1');
  assert.equal(ordered.length, 1);
  assert.equal(ordered[0].voiceSampleUrl, 'https://example.com/alan-voice.wav');
  assert.equal(ordered[0].voiceSampleLabel, '阿岚-冷静低音-4s');
  assert.equal(ordered[0].dubbingInstruction, '语速偏慢，尾音略带克制感');

  const voiceSummary = summarizeBoundVoices(ordered);
  assert.equal(voiceSummary.totalCharacters, 1);
  assert.equal(voiceSummary.withAudioCount, 1);
  assert.equal(voiceSummary.withDubbingCount, 1);

  const spec = syncReferenceNodesToEpisodeSpec(nodes, edges, null);
  assert.equal(spec.characters.length, 1);
  assert.equal(spec.characters[0].voiceSampleUrl, 'https://example.com/alan-voice.wav');
  assert.equal(spec.characters[0].dubbingInstruction, '语速偏慢，尾音略带克制感');
});

test('Feature 2: cross-project Asset Library CRUD & reference-checked safe delete', () => {
  const dir = makeTmpDir('reelnode-lib-');
  try {
    const invalid = validateAssetLibraryItem({ category: 'unknown', title: 'x' });
    assert.equal(invalid.ok, false);

    const added = upsertAssetLibraryItem(dir, {
      id: 'lib_char_test',
      category: 'character',
      title: '测试角色',
      slotTag: '测试角色',
      summary: '冷色调外套',
      data: { voiceSampleUrl: '', dubbingInstruction: '轻声细语' },
    });
    assert.equal(added.ok, true);
    assert.equal(added.status, 201);

    upsertAssetLibraryItem(dir, { category: 'scene', title: '天台夜景', slotTag: '天台' });
    upsertAssetLibraryItem(dir, { category: 'style', title: '胶片颗粒感', summary: '35mm Kodak' });

    const all = listAssetLibrary(dir);
    assert.equal(all.counts.all, 3);
    assert.equal(all.counts.character, 1);
    assert.equal(all.counts.scene, 1);
    assert.equal(all.counts.style, 1);

    const canvasNodes = [
      { id: 'n1', type: 'character_card', title: '测试角色', data: { libraryAssetId: 'lib_char_test', slotTag: '测试角色' } },
      { id: 'n2', type: 'video', title: '镜头 A', data: { prompt: '@测试角色 回头' } },
    ];
    const refs = findCanvasReferencesForLibraryItem(added.item, canvasNodes);
    assert.equal(refs.length, 2);

    const blocked = removeAssetLibraryItem(dir, 'lib_char_test', { nodes: canvasNodes, force: false });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.warning, true);

    const forced = removeAssetLibraryItem(dir, 'lib_char_test', { nodes: canvasNodes, force: true });
    assert.equal(forced.ok, true);
    assert.equal(listAssetLibrary(dir).counts.character, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Feature 3: one-click AI action menu planners stay subscription-first & leave blank drafts clean', () => {
  const nodes = [
    { id: 's1', type: 'script', title: '第1场', data: { shots: [{ num: 1, location: '旧书店', imgPrompt: '@小周 推门进入' }] } },
    { id: 'v1', type: 'video', title: '视频 1', data: {} },
  ];
  const chars = planExtractCharacters(nodes);
  assert.equal(chars.action, 'extract_characters');
  assert.equal(chars.drafts[0].slotTag, '小周');
  assert.equal(chars.drafts[0].data.lockChecklist.appearance, '');
  assert.equal(chars.drafts[0].data.voiceSampleUrl, '');
  assert.equal(chars.drafts[0].data.dubbingInstruction, '');

  const scenes = planExtractScenes(nodes);
  assert.equal(scenes.drafts[0].slotTag, '旧书店');
  assert.equal(scenes.drafts[0].data.lockChecklist.layout, '');

  const plan = planStoryboardPlan([
    { id: 'c1', type: 'character_card', title: '小周', data: { slotTag: '小周' } },
    { id: 'sc1', type: 'scene_card', title: '旧书店', data: { slotTag: '旧书店' } },
  ]);
  assert.equal(plan.draft.type, 'script');
  assert.equal(plan.draft.data.shots.length, 3);
  assert.match(plan.draft.data.shots[0].imgPrompt, /@小周/);
  assert.match(plan.draft.data.shots[0].imgPrompt, /@旧书店/);

  const repair = planStoryboardRepair(nodes, []);
  assert.ok(repair.issueCount >= 1);
  assert.ok(repair.issues.some((i) => i.code === 'UNLINKED_VIDEO'));
});

test('Feature 4: marquee box selection geometry & canvas JSON validation round-trip', () => {
  assert.equal(rectIntersectsBox({ x: 0, y: 0, w: 100, h: 100 }, { x: 80, y: 80, w: 50, h: 50 }), true);
  assert.equal(rectIntersectsBox({ x: 0, y: 0, w: 100, h: 100 }, { x: 200, y: 200, w: 50, h: 50 }), false);

  const nodes = [
    { id: 'a', type: 'character_card', x: 32, y: 32 },
    { id: 'b', type: 'scene_card', x: 400, y: 32 },
    { id: 'c', type: 'video', x: 1200, y: 32 },
  ];
  const picked = selectNodesInMarquee(nodes, { x: 0, y: 0, w: 500, h: 300 }, () => ({ w: 200, h: 150 }));
  assert.deepEqual(picked, ['a', 'b']);

  const bad = validateAndNormalizeCanvasJson({ foo: 'bar' });
  assert.equal(bad.ok, false);

  const good = validateAndNormalizeCanvasJson({
    version: '1.1.0',
    nodes: [
      { id: 'c1', type: 'character_card', title: '林', x: 32, y: 32, data: {} },
      { id: 'v1', type: 'video', title: '镜1', x: 800, y: 32, data: {} },
    ],
    edges: [
      { from: 'c1', to: 'v1' },
      { from: 'missing', to: 'v1' },
    ],
  });
  assert.equal(good.ok, true);
  assert.equal(good.canvas.nodes.length, 2);
  assert.equal(good.canvas.nodes[0].data.voiceSampleUrl, '');
  assert.equal(good.canvas.edges.length, 1);
});

test('Feature 5: unified 4-modality generation task queue lifecycle & concurrency cap', () => {
  const dir = makeTmpDir('reelnode-queue-');
  try {
    assert.equal(DEFAULT_CONCURRENCY_CAP, 3);
    const t1 = enqueueQueueTask(dir, { modality: 'text', title: '文本1' });
    const t2 = enqueueQueueTask(dir, { modality: 'image', title: '图片1' });
    const t3 = enqueueQueueTask(dir, { modality: 'video', title: '视频1' });
    const t4 = enqueueQueueTask(dir, { modality: 'audio', title: '音频1' });

    assert.equal(t1.task.status, 'running');
    assert.equal(t2.task.status, 'running');
    assert.equal(t3.task.status, 'running');
    assert.equal(t4.task.status, 'queued');

    const listed = listQueueTasks(dir);
    assert.equal(listed.summary.total, 4);
    assert.equal(listed.summary.byStatus.running, 3);
    assert.equal(listed.summary.byStatus.queued, 1);
    assert.equal(listed.summary.concurrencyCap, 3);

    const cancelled = cancelQueueTask(dir, t1.task.id, { reason: '测试取消' });
    assert.equal(cancelled.ok, true);
    assert.equal(cancelled.task.status, 'cancelled');
    // t4 should promote to running automatically
    const afterCancel = listQueueTasks(dir);
    assert.equal(afterCancel.tasks.find((x) => x.id === t4.task.id).status, 'running');

    const retried = retryQueueTask(dir, t1.task.id);
    assert.equal(retried.ok, true);
    assert.equal(retried.task.status, 'queued');

    const done = updateQueueTaskStatus(dir, t2.task.id, 'succeeded');
    assert.equal(done.ok, true);
    assert.equal(done.task.progress, 100);

    // Pure state machine helper checks
    const sample = createQueueTask({ modality: 'video', title: 'v' });
    assert.equal(canStartNextTask([], 'video'), true);
    const trBad = transitionQueueTask({ ...sample, status: 'succeeded' }, 'running');
    assert.equal(trBad.ok, false);
    const sum = summarizeQueue([sample]);
    assert.equal(sum.byModality.video, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
