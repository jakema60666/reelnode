import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createReferenceNodeData,
  buildCharacterSheetSvgDataUri,
  buildSceneSheetSvgDataUri,
  buildCharacterSheetPrompt,
  buildSceneSheetPrompt,
  resolveOrderedReferences,
  assembleOrderedReferencePayload,
  syncReferenceNodesToEpisodeSpec,
} from '../src/core/referenceNodes.js';
import { buildCharacterTurnaroundPreset } from '../server/consistencyEngine.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('r36: character_card uses single-image 4-view turnaround sheet SVG and prompt', () => {
  const charData = createReferenceNodeData('character_card');
  assert.equal(charData.sheetLayout, 'horizontal_4view');
  assert.deepEqual(charData.views, ['正面', '四分之三', '侧面', '背面']);
  assert.equal(charData.background, 'neutral_gray');
  assert.equal(charData.includeFaceCloseUpRow, true);

  const svgUri = buildCharacterSheetSvgDataUri('林默 · 角色卡');
  assert.ok(svgUri.startsWith('data:image/svg+xml;charset=utf-8,'));
  const decoded = decodeURIComponent(svgUri.replace('data:image/svg+xml;charset=utf-8,', ''));
  for (const label of ['正面', '四分之三', '侧面', '背面', 'baseline', '面部特写行']) {
    assert.ok(decoded.includes(label), `SVG missing ${label}`);
  }

  const prompt = buildCharacterSheetPrompt({ title: '林默', data: charData });
  assert.ok(prompt.includes('single image containing 4 horizontal turnaround views'));
  assert.ok(prompt.includes('equal height and shared baseline'));
  assert.ok(prompt.includes('same character and same outfit'));
  assert.ok(prompt.includes('solid neutral gray background'));
  assert.ok(prompt.includes('face close-up row'));

  const preset = buildCharacterTurnaroundPreset({
    name: '林默',
    visualSummary: '齐耳短发，黑色透明雨衣',
  });
  assert.equal(preset.ok, true);
  assert.ok(preset.prompt.includes('Single-image 4-view Character Turnaround Sheet'));
  assert.ok(preset.prompt.includes('solid neutral gray background'));
  assert.ok(preset.prompt.includes('Equal height and shared baseline'));
  assert.ok(preset.prompt.includes('Optional face close-up row'));
});

test('r36: scene_card uses single-image setting sheet SVG and prompt', () => {
  const sceneData = createReferenceNodeData('scene_card');
  assert.equal(sceneData.sheetLayout, 'single_scene_sheet');

  const svgUri = buildSceneSheetSvgDataUri('雨夜巷口 · 场景卡');
  assert.ok(svgUri.startsWith('data:image/svg+xml;charset=utf-8,'));
  const decoded = decodeURIComponent(svgUri.replace('data:image/svg+xml;charset=utf-8,', ''));
  assert.ok(decoded.includes('雨夜巷口'));
  assert.ok(decoded.includes('单图场景设定表'));

  const prompt = buildSceneSheetPrompt({ title: '雨夜巷口', data: sceneData });
  assert.ok(prompt.includes('single-image scene setting sheet'));
  assert.ok(prompt.includes('空间布局'));
});

test('r36: ordered @name reference list [图1]/[图2] attaches description + image and matches payload order', () => {
  const charImg = buildCharacterSheetSvgDataUri('林默');
  const sceneImg = buildSceneSheetSvgDataUri('雨夜巷口');

  const nodes = [
    {
      id: 'n_char_1',
      type: 'character_card',
      title: '林默 · 角色卡',
      data: createReferenceNodeData('character_card', { slotTag: '林默', imageUrl: charImg }),
    },
    {
      id: 'n_scene_1',
      type: 'scene_card',
      title: '雨夜巷口 · 场景卡',
      data: createReferenceNodeData('scene_card', {
        slotTag: '雨夜巷口',
        imageUrl: sceneImg,
        lockChecklist: {
          layout: '窄巷纵深构图，左侧铁楼梯，右侧霓虹灯牌墙',
          lighting: '雨夜低照度侧逆光，湿润柏油路镜面反光',
          colorTone: '青蓝冷调为主，玫红与琥珀高光点缀',
          timeOfDay: '雨夜',
          anchors: '左侧铁楼梯、右侧霓虹灯牌墙、积水井盖、街角卷帘门',
        },
      }),
    },
    {
      id: 'n_img_2',
      type: 'image',
      title: '分镜02 关键帧',
      data: { prompt: '@林默 穿透明雨衣在 @雨夜巷口 疾奔回头' },
    },
  ];
  const edges = [
    { id: 'e1', from: 'n_scene_1', to: 'n_img_2' },
    { id: 'e2', from: 'n_char_1', to: 'n_img_2' },
  ];

  // Even though edge from scene comes first, @林默 appears first in prompt so [图1] MUST be 林默!
  const ordered = resolveOrderedReferences(nodes, edges, 'n_img_2');
  assert.equal(ordered.length, 2);
  assert.equal(ordered[0].tag, '[图1]');
  assert.equal(ordered[0].slot, '@林默');
  assert.equal(ordered[0].imageUrl, charImg);
  assert.ok(ordered[0].description.includes('黑色透明雨衣'));
  assert.equal(ordered[0].source, 'mention+edge');

  assert.equal(ordered[1].tag, '[图2]');
  assert.equal(ordered[1].slot, '@雨夜巷口');
  assert.equal(ordered[1].imageUrl, sceneImg);
  assert.ok(ordered[1].description.includes('窄巷纵深'));

  const payload = assembleOrderedReferencePayload(nodes, edges, 'n_img_2');
  assert.deepEqual(payload.referenceImages, [charImg, sceneImg]);
  assert.ok(payload.referenceListText.startsWith('[图1] 角色 @林默'));
  assert.ok(payload.referenceListText.includes('[图2] 场景 @雨夜巷口'));
  assert.ok(payload.promptWithRefs.includes(payload.referenceListText));

  const ep = syncReferenceNodesToEpisodeSpec(nodes, edges, null);
  const imgLink = ep.referenceMeta.referenceLinks.find((l) => l.targetNodeId === 'n_img_2');
  assert.ok(imgLink);
  assert.deepEqual(imgLink.orderedReferences.map((r) => r.tag), ['[图1]', '[图2]']);
  assert.deepEqual(imgLink.referenceImages, [charImg, sceneImg]);
});

test('r36: default demo project seeds character_card + scene_card (no default turnaround_4) and locate toolbar controls', () => {
  const mvpCore = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-core.js'), 'utf-8');
  const html = fs.readFileSync(path.join(REPO_ROOT, 'reelnode-mvp.html'), 'utf-8');
  const events = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-events.js'), 'utf-8');
  const render = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-render.js'), 'utf-8');

  assert.ok(mvpCore.includes("id: 'n_char_1', type: 'character_card'"));
  assert.ok(mvpCore.includes("id: 'n_scene_1', type: 'scene_card'"));
  assert.ok(mvpCore.includes("from: 'n_scene_1', to: 'n_img_1'"));
  assert.ok(mvpCore.includes("from: 'n_scene_1', to: 'n_img_2'"));
  assert.ok(!mvpCore.includes("type: 'turnaround_4'"), 'buildDemoProject must not lay out standalone turnaround_4 by default');

  assert.ok(html.includes('id="btnLocateChar"'));
  assert.ok(html.includes('id="btnLocateScene"'));
  assert.ok(events.includes('window.flyToNode'));
  assert.ok(render.includes('resolveOrderedReferencesForNode'));
});
