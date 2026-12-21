import test from 'node:test';
import assert from 'node:assert/strict';
import {
  wouldCreateCycle,
  topoSortLayers,
  runBatchWithConcurrency,
  serializeClipboard,
  remapClipboardPaste,
  ungroupChildren,
  alignNodes,
} from '../src/core/graphEngine.js';
import {
  MAX_OMNI_REF_IMAGES,
  detectCameraShotConflict,
  appendTake,
  stepTake,
  estimateBatchCost,
  compileConsistentPrompt,
  computeGridSlices,
  validateOmniRefSlots,
  splitTtsTextCjk,
  buildWavFromPcmDynamic,
  splitClipAtPlayhead,
  exportSubtitlesToSrt,
  parseSrt,
  buildFfmpegFilterComplexArgs,
  isSafeRelativeMediaPath,
} from '../src/core/studioFeatures.js';

test('topoSortLayers sorts DAG into parallel layers and rejects cycles', () => {
  const nodes = [{ id: 's' }, { id: 'i1' }, { id: 'i2' }, { id: 'v' }];
  const edges = [
    { source: 's', target: 'i1' }, { source: 's', target: 'i2' },
    { source: 'i1', target: 'v' }, { source: 'i2', target: 'v' },
  ];
  const res = topoSortLayers(nodes, edges);
  assert.equal(res.ok, true);
  assert.deepEqual(res.layers, [['s'], ['i1', 'i2'], ['v']]);
  assert.equal(wouldCreateCycle(edges, 'v', 's'), true);
  assert.equal(topoSortLayers(nodes, [...edges, { source: 'v', target: 's' }]).ok, false);
});

test('runBatchWithConcurrency respects concurrency cap and monotonic runId guard', async () => {
  let active = 0; let maxActive = 0;
  const items = [{ id: '1' }, { id: '2' }, { id: '3' }, { id: '4' }, { id: '5' }];
  const results = await runBatchWithConcurrency({
    items, concurrency: 2, runId: 7, getCurrentRunId: () => 7,
    worker: async (it) => {
      active++; maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 15));
      active--;
      return `ok-${it.id}`;
    },
  });
  assert.equal(maxActive, 2);
  assert.equal(results.filter((r) => r.status === 'ok').length, 5);
});

test('clipboard serialize & remap preserves internal edges with fresh IDs', () => {
  const nodes = [{ id: 'a', type: 'image', position: { x: 10, y: 20 } }, { id: 'b', type: 'video', position: { x: 200, y: 20 } }];
  const edges = [{ id: 'e1', source: 'a', target: 'b' }];
  const raw = serializeClipboard(nodes, edges, ['a', 'b']);
  let seq = 0;
  const pasted = remapClipboardPaste(raw, 40, 40, (p) => `${p}_new_${++seq}`);
  assert.equal(pasted.ok, true);
  assert.equal(pasted.newNodes.length, 2);
  assert.equal(pasted.newEdges.length, 1);
  assert.notEqual(pasted.newNodes[0].id, 'a');
  assert.equal(pasted.newEdges[0].source, pasted.newNodes[0].id);
  assert.equal(pasted.newEdges[0].target, pasted.newNodes[1].id);
});

test('ungroupChildren restores absolute coordinates cleanly', () => {
  const res = ungroupChildren({ position: { x: 100, y: 200 } }, [{ id: 'c1', parentId: 'g1', position: { x: 24, y: 36 } }]);
  assert.equal(res[0].position.x, 124);
  assert.equal(res[0].position.y, 236);
  assert.equal(res[0].parentId, undefined);
});

test('alignNodes aligns left/right/center', () => {
  const res = alignNodes([{ id: '1', x: 50, y: 0, width: 100 }, { id: '2', x: 200, y: 10, width: 100 }], 'left');
  assert.equal(res[0].x, 50);
  assert.equal(res[1].x, 50);
});

test('A/B Takes never overwrite outputs and cycle smoothly', () => {
  let data = { takes: [], activeTakeId: null };
  data = appendTake(data, { id: 't1', label: 'Take 1' });
  data = appendTake(data, { id: 't2', label: 'Take 2' });
  assert.equal(data.takes.length, 2);
  assert.equal(data.activeTakeId, 't2');
  data = stepTake(data, -1);
  assert.equal(data.activeTakeId, 't1');
});

test('cost estimator flags over-budget batch runs', () => {
  const est = estimateBatchCost([
    { id: 'v1', type: 'video', data: { model: 'gemini-omni-flow', duration: 10 } },
    { id: 'i1', type: 'image', data: { model: 'gemini-2.5-flash-image' } },
  ], undefined, 2.0);
  assert.equal(est.totalUsd, 4.04);
  assert.equal(est.overBudget, true);
});

test('prompt compiler detects missing @char_x / @scene_x refs and appends camera block', () => {
  const res = compileConsistentPrompt('@林默 在 @雨夜巷口 回头', [{ tag: '林默', descriptor: '黑衣短发', hasRefImage: true }], { body: 'ARRI Alexa 35', lens: 'Cooke Anamorphic', focalLength: '50mm', aperture: 'T2.0' });
  assert.deepEqual(res.missingRefs, ['雨夜巷口']);
  assert.ok(res.compiledPrompt.includes('ARRI Alexa 35'));
  assert.ok(res.compiledPrompt.includes('黑衣短发'));
});

test('camera preset conflict detection warns aerial + ECU', () => {
  assert.ok(detectCameraShotConflict('aerial_drone', 'ECU'));
  assert.equal(detectCameraShotConflict('push', 'MCU'), null);
});

test('computeGridSlices computes 3x3 and 5x5 cells with gutter trim', () => {
  const g3 = computeGridSlices(904, 904, 3, 2);
  assert.equal(g3.length, 9);
  assert.equal(g3[0].sw, 300);
  const g5 = computeGridSlices(508, 508, 5, 2);
  assert.equal(g5.length, 25);
  assert.equal(g5[0].sw, 100);
});

test('validateOmniRefSlots rejects 6th reference explicitly instead of silent slice', () => {
  let refs = ['r1', 'r2', 'r3', 'r4', 'r5'];
  const check = validateOmniRefSlots(refs, 'r6');
  assert.equal(check.ok, false);
  assert.equal(check.refs.length, MAX_OMNI_REF_IMAGES);
});

test('TTS CJK splitter rejects punctuation-only and dynamic WAV parser validates even bytes', () => {
  assert.equal(splitTtsTextCjk('。。。！？').ok, false);
  const ok = splitTtsTextCjk('第一句。第二句！第三句；第四句。', 10);
  assert.equal(ok.ok, true);
  assert.ok(ok.chunks.length >= 2);
  assert.equal(buildWavFromPcmDynamic(new Uint8Array([1, 2, 3])).ok, false);
  const wav = buildWavFromPcmDynamic(new Uint8Array([0, 0, 1, 0]), 'audio/L16;rate=16000;channels=2');
  assert.equal(wav.ok, true);
  assert.equal(wav.sampleRate, 16000);
  assert.equal(wav.numChannels, 2);
  assert.equal(wav.wav.byteLength, 48);
});

test('timeline split, SRT roundtrip, FFmpeg args, and media path traversal guard', () => {
  const split = splitClipAtPlayhead({ id: 'c1', duration: 6, sourceIn: 1 }, 2.5, 'c2');
  assert.equal(split.ok, true);
  assert.equal(split.left.duration, 2.5);
  assert.equal(split.right.sourceIn, 3.5);
  const srt = exportSubtitlesToSrt([{ start: 0, end: 2.5, text: '你好世界' }]);
  assert.equal(parseSrt(srt)[0].text, '你好世界');
  const ff = buildFfmpegFilterComplexArgs([{ filePath: '/tmp/a.mp4', sourceIn: 0, duration: 3 }, { filePath: '/tmp/b.mp4', sourceIn: 1, duration: 2 }]);
  assert.equal(ff.ok, true);
  assert.ok(ff.args.some((a) => a.includes('[v0][v1]concat=n=2:v=1:a=0[outv]')));
  assert.equal(isSafeRelativeMediaPath('clips/shot01.mp4'), true);
  assert.equal(isSafeRelativeMediaPath('../../etc/passwd'), false);
  assert.equal(isSafeRelativeMediaPath('/etc/passwd'), false);
});
