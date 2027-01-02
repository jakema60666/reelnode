import test from 'node:test';
import assert from 'node:assert/strict';
import { compileFlow } from '../src/core/protocolPromptCompiler.js';
import { createOrder, acceptResult } from '../src/core/orderPipeline.js';
import { buildSingleTakeGuard } from '../src/core/continuityGuards.js';

function makeValidPkg(segOverrides = {}, pkgOverrides = {}) {
  return {
    id: 'ord-r127',
    characters: [
      { id: 'c_lin', name: '林默', outfit: '深灰风衣' },
      { id: 'c_su', name: '苏晴', outfit: '米白针织衫' },
    ],
    segments: [
      {
        id: 'SEG1',
        engine: 'flow',
        firstFrame: 'media/frames/SEG1_first.png',
        shots: [
          {
            id: 'SH1',
            dialogue: '别动，听我说。',
            dialogueVerbatim: '逐字',
            action: '林默拦住苏晴',
          },
        ],
        ...segOverrides,
      },
    ],
    ...pkgOverrides,
  };
}

test('r127.1 compileFlow default output is verbatim unchanged without internal-cut/bystander guard', () => {
  const cut = {
    action: '林默推开木门走进走廊',
    characters: ['林默', '苏晴'],
    dialogue: '林默：你在里面吗',
  };
  const res = compileFlow(cut);
  assert.equal(res.protocol, 'flow');
  assert.equal(
    res.prompt,
    '林默推开木门走进走廊 对白：林默：你在里面吗 无字幕无水印。 禁止双胞胎：同框人物外形着装必须不同。',
  );
  assert.doesNotMatch(res.prompt, /单镜头连续拍摄|严禁镜内切镜|白名单|路人|群演/);

  const explicitTrue = compileFlow({ ...cut, allowInternalCut: true });
  assert.equal(explicitTrue.prompt, res.prompt);
});

test('r127.2 compileFlow opt-in allowInternalCut===false appends continuityGuards single-take whitelist no-bystander guard', () => {
  const cut = {
    action: '林默缓步走向窗边',
    characters: ['林默', '苏晴'],
    dialogue: '林默：天快亮了',
    allowInternalCut: false,
  };
  const res = compileFlow(cut);
  const expectedGuard = buildSingleTakeGuard({
    allowInternalCut: false,
    characters: ['林默', '苏晴'],
  });
  assert.equal(res.protocol, 'flow');
  assert.ok(expectedGuard.length > 0);
  assert.ok(res.prompt.endsWith(expectedGuard));
  assert.match(res.prompt, /单镜头连续拍摄/);
  assert.match(res.prompt, /严禁镜内切镜/);
  assert.match(res.prompt, /林默/);
  assert.match(res.prompt, /苏晴/);
  assert.match(res.prompt, /路人|群演|无关人物/);

  // Empty whitelist still emits single-take + no-bystander guard cleanly
  const solo = compileFlow({
    action: '空镜雨滴打在玻璃上',
    allowInternalCut: false,
  });
  assert.match(solo.prompt, /单镜头连续拍摄/);
  assert.match(solo.prompt, /路人|群演|无关人物/);
});

test('r127.3 compileFlow suppresses single-take guard in sheet, sketch, and storyboard modes', () => {
  const baseCut = {
    action: '林默推门回头',
    characters: ['林默'],
    allowInternalCut: false,
  };
  const baseline = compileFlow({ action: baseCut.action, characters: baseCut.characters }).prompt;

  for (const caseSpec of [
    { cut: { ...baseCut, storyboardMode: 'sheet' }, opts: {} },
    { cut: { ...baseCut, storyboardMode: 'sketch' }, opts: {} },
    { cut: { ...baseCut, storyboardMode: 'storyboard' }, opts: {} },
    { cut: baseCut, opts: { storyboardMode: 'sheet' } },
    { cut: baseCut, opts: { storyboardMode: 'sketch' } },
    { cut: baseCut, opts: { storyboardMode: 'storyboard' } },
    { cut: baseCut, opts: { mode: 'sheet' } },
    { cut: baseCut, opts: { mode: 'sketch' } },
    { cut: baseCut, opts: { mode: 'storyboard' } },
    { cut: baseCut, opts: { projectStoryboardMode: 'sheet' } },
    { cut: baseCut, opts: { isGridSheet: true } },
    { cut: baseCut, opts: { storyboardSheet: { id: 'sheet1' } } },
  ]) {
    const out = compileFlow(caseSpec.cut, caseSpec.opts);
    assert.equal(out.prompt, baseline, `Expected guard suppressed for ${JSON.stringify(caseSpec)}`);
    assert.doesNotMatch(out.prompt, /单镜头连续拍摄|严禁镜内切镜|白名单|路人|群演/);
  }
});

test('r127.4 orderPipeline preserves normalized cutKeyframes under planningOnly without entering dispatch refs/firstFrame/gates', () => {
  // Legacy order without cutKeyframes: zero planningOnly field added
  const legacy = createOrder(makeValidPkg());
  assert.equal(legacy.ok, true, JSON.stringify(legacy));
  const legacyTask = legacy.order.tasks.find((t) => t.type === 'video');
  assert.equal('planningOnly' in legacyTask, false);

  // Order with cutKeyframes: normalized via continuityGuards and isolated to planningOnly
  const withKf = createOrder(
    makeValidPkg({
      previsVideoPath: 'media/previs/SEG1.mp4',
      sketchPath: 'media/sketch/SEG1.svg',
      cutKeyframes: [
        {
          id: 'kf_end',
          atSec: 4.5,
          note: '收尾定格',
          imagePath: 'planning/kf_end.png',
          entersReferenceOrder: true,
          entersFirstFrame: true,
          planningOnly: false,
        },
        {
          id: 'kf_start',
          timeSec: 0,
          label: '入画',
          path: 'planning/kf_start.png',
          shotId: 'SH1',
          assetId: 'asset_1',
        },
        { bad: 'missing-time' }, // invalid entry -> warning only, not hard gate
      ],
    }),
  );
  assert.equal(withKf.ok, true, JSON.stringify(withKf));
  assert.ok(withKf.warnings.length > 0, 'invalid cutKeyframe entry should surface non-blocking warning');

  const videoTask = withKf.order.tasks.find((t) => t.type === 'video');
  assert.ok(videoTask.planningOnly, 'planningOnly should exist');
  assert.equal(videoTask.planningOnly.cutKeyframes.length, 2);
  assert.deepEqual(videoTask.planningOnly.cutKeyframes[0], {
    id: 'kf_start',
    atSec: 0,
    shotId: 'SH1',
    label: '入画',
    framePath: 'planning/kf_start.png',
    assetId: 'asset_1',
    note: '',
    planningOnly: true,
    entersReferenceOrder: false,
    entersFirstFrame: false,
  });
  assert.deepEqual(videoTask.planningOnly.cutKeyframes[1], {
    id: 'kf_end',
    atSec: 4.5,
    shotId: '',
    label: '',
    framePath: 'planning/kf_end.png',
    assetId: '',
    note: '收尾定格',
    planningOnly: true,
    entersReferenceOrder: false,
    entersFirstFrame: false,
  });

  // Must NOT overwrite firstFrame or enter referenceImages/referenceOrder/references/dependsOn/dispatch refs
  assert.equal(videoTask.firstFrame, 'media/frames/SEG1_first.png');
  assert.equal(videoTask.referenceImages, undefined);
  const serializedRefs = JSON.stringify({
    references: videoTask.references || [],
    referenceOrder: videoTask.referenceOrder || [],
    dependsOn: videoTask.dependsOn || [],
    dispatchRefs: videoTask.dispatch?.references || [],
    dispatchOrder: videoTask.dispatch?.referenceOrder || [],
    dispatchDeps: videoTask.dispatch?.dependsOn || [],
  });
  assert.doesNotMatch(serializedRefs, /kf_start|kf_end|planning\/kf_|asset_1|收尾定格/);

  // Must NOT create extra dispatch tasks or hard gates
  assert.equal(videoTask.dependsOn.includes('kf_start'), false);
  assert.equal(videoTask.dependsOn.includes('kf_end'), false);
  assert.equal(withKf.order.tasks.filter((t) => t.type === 'keyframe' || t.type === 'cutKeyframe').length, 0);

  // Even without previs/sketch in standard mode, cutKeyframes does not block acceptResult
  const plainWithKf = createOrder(
    makeValidPkg({
      firstFrame: undefined,
      cutKeyframes: [{ id: 'kf1', atSec: 1.2, framePath: 'planning/kf1.png', note: '走位参考' }],
    }, {
      segments: [{
        id: 'SEG1',
        engine: 'flow',
        firstFrame: 'media/frames/SEG1_first.png',
        shots: [{ id: 'SH1', dialogue: '走吧。', dialogueVerbatim: '逐字' }],
        cutKeyframes: [{ id: 'kf1', atSec: 1.2, framePath: 'planning/kf1.png', note: '走位参考' }],
      }],
    }),
  );
  assert.equal(plainWithKf.ok, true, JSON.stringify(plainWithKf));
  const plainVideo = plainWithKf.order.tasks.find((t) => t.type === 'video');
  assert.equal(plainVideo.referenceOrder, undefined);
  assert.equal(plainVideo.references, undefined);
  assert.equal(plainVideo.planningOnly.cutKeyframes.length, 1);

  const acc = acceptResult(plainWithKf.order, 'SEG1', 'media/video/SEG1.mp4');
  assert.equal(acc.ok, true, JSON.stringify(acc));
  assert.equal(plainVideo.planningOnly.cutKeyframes.length, 1);
});

test('r127.5 empty or malformed cutKeyframes does not break order creation or add planningOnly', () => {
  for (const val of [undefined, null, [], 'bad', [null, {}, '   ']]) {
    const res = createOrder(makeValidPkg({ cutKeyframes: val }));
    assert.equal(res.ok, true, JSON.stringify(res));
    const videoTask = res.order.tasks.find((t) => t.type === 'video');
    assert.equal('planningOnly' in videoTask, false, `Unexpected planningOnly for ${JSON.stringify(val)}`);
  }
});
