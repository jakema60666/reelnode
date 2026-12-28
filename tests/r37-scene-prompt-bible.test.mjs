import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createReferenceNodeData,
  buildSceneSheetPrompt,
  buildCharacterSheetPrompt,
  getReferenceDescription,
  normalizeSceneAnchorsList,
  syncReferenceNodesToEpisodeSpec,
} from '../src/core/referenceNodes.js';
import { buildCharacterTurnaroundPreset } from '../server/consistencyEngine.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEMO_TERMS = ['铁楼梯', '霓虹灯牌墙', '积水井盖', '卷帘门', '窄巷', '雨夜'];

test('r37: buildSceneSheetPrompt includes all 8 location-bible elements and honors custom anchors/timeOfDay', () => {
  const customScene = {
    title: '黄昏宴会厅',
    data: createReferenceNodeData('scene_card', {
      lockChecklist: {
        layout: '挑高拱顶大厅，中央长桌纵深对称',
        lighting: '西侧落地窗暖金斜射逆光，长影投向东墙',
        colorTone: '胡桃木、香槟金、墨绿天鹅绒与深灰大理石色板',
        timeOfDay: '黄昏',
        anchors: '水晶吊灯、弧形楼梯、落地彩窗、雕花壁炉',
      },
    }),
  };

  const prompt = buildSceneSheetPrompt(customScene);
  assert.ok(prompt.includes('空镜无人'), 'missing 空镜无人');
  assert.ok(prompt.includes('no people, no characters, no hands'), 'missing empty shot English lock');
  assert.ok(prompt.includes('wide master 全景建立镜头'), 'missing wide master 全景建立镜头');
  assert.ok(prompt.includes('一致性锚点物（4 个）'), 'missing 3-5 anchors count');
  for (const a of ['水晶吊灯', '弧形楼梯', '落地彩窗', '雕花壁炉']) {
    assert.ok(prompt.includes(a), `missing custom anchor: ${a}`);
  }
  assert.ok(prompt.includes('材质色板'), 'missing 材质色板');
  assert.ok(prompt.includes('光源方向与时段阴影'), 'missing 光源方向与时段');
  assert.ok(prompt.includes('黄昏'), 'missing custom timeOfDay');
  assert.ok(prompt.includes('机位高度焦段'), 'missing 机位高度焦段');
  assert.ok(prompt.includes('反打方向说明'), 'missing 反打方向说明');
  assert.ok(prompt.includes('无字无水印'), 'missing 无字无水印');
});

test('r37: blank/new scene_card uses 待填 with zero demo rain-alley pollution', () => {
  const blankData = createReferenceNodeData('scene_card');
  assert.equal(blankData.lockChecklist.layout, '');
  assert.equal(blankData.lockChecklist.lighting, '');
  assert.equal(blankData.lockChecklist.colorTone, '');
  assert.equal(blankData.lockChecklist.timeOfDay, '');
  assert.equal(blankData.lockChecklist.anchors, '');

  const blankPrompt = buildSceneSheetPrompt({ title: '新场景卡', data: blankData });
  assert.ok(blankPrompt.includes('空间布局：待填'), 'blank layout must be 待填');
  assert.ok(blankPrompt.includes('时段（timeOfDay）：待填'), 'blank timeOfDay must be 待填');
  assert.ok(blankPrompt.includes('光源方向与时段阴影：待填'), 'blank lighting must be 待填');
  assert.ok(blankPrompt.includes('材质色板：待填'), 'blank colorTone must be 待填');
  assert.ok(blankPrompt.includes('补充说明：待填'), 'blank lockNotes must be 待填');
  assert.ok(blankPrompt.includes('一致性锚点物：待填'), 'blank anchors must be 待填');
  assert.ok(!blankPrompt.includes('一致性锚点物（4 个）'), 'must not fabricate fake anchor count');
  for (const term of DEMO_TERMS) {
    assert.ok(!blankPrompt.includes(term), `demo rain-alley term leaked into blank scene prompt: ${term}`);
  }

  // Partial fill: only timeOfDay provided, anchors still empty -> no fake anchors
  const partialPrompt = buildSceneSheetPrompt({
    title: '清晨车站',
    data: { lockChecklist: { anchors: '', timeOfDay: '清晨' } },
  });
  assert.ok(partialPrompt.includes('清晨'));
  assert.ok(partialPrompt.includes('一致性锚点物：待填'));
  assert.ok(!partialPrompt.includes('一致性锚点物（4 个）'));
  for (const term of DEMO_TERMS) {
    assert.ok(!partialPrompt.includes(term), `demo term leaked into partial scene prompt: ${term}`);
  }
});

test('r37: scene_card explicit anchors & timeOfDay propagate to description and EpisodeSpec', () => {
  const data = createReferenceNodeData('scene_card', {
    slotTag: '宴会厅',
    lockChecklist: {
      layout: '拱顶大厅',
      lighting: '西侧斜射暖金光',
      colorTone: '胡桃木与香槟金',
      timeOfDay: '黄昏',
      anchors: '水晶吊灯、弧形楼梯、落地彩窗',
    },
  });
  assert.equal(normalizeSceneAnchorsList(data.lockChecklist.anchors).length, 3);

  const node = {
    id: 'n_scene_custom',
    type: 'scene_card',
    title: '黄昏宴会厅 · 场景卡',
    data,
  };

  const desc = getReferenceDescription(node);
  assert.ok(desc.includes('时段：黄昏'));
  assert.ok(desc.includes('锚点物：水晶吊灯、弧形楼梯、落地彩窗'));

  const ep = syncReferenceNodesToEpisodeSpec([node], [], null);
  const sceneSpec = ep.scenes.find((s) => s.id === 'n_scene_custom');
  assert.ok(sceneSpec);
  assert.equal(sceneSpec.timeOfDay, '黄昏');
  assert.deepEqual(sceneSpec.anchors, ['水晶吊灯', '弧形楼梯', '落地彩窗']);

  const mvpRef = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-reference.js'), 'utf-8');
  const mvpCore = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-core.js'), 'utf-8');
  assert.ok(mvpRef.includes('data-insp-lc="timeOfDay"'));
  assert.ok(mvpRef.includes('data-insp-lc="anchors"'));
  assert.ok(mvpCore.includes("timeOfDay: '雨夜'"));
  assert.ok(mvpCore.includes("anchors: '左侧铁楼梯、右侧霓虹灯牌墙、积水井盖、街角卷帘门'"));
});

test('r37: character turnaround templates remain complete with single-image 4-view and 无字无水印', () => {
  const charPrompt = buildCharacterSheetPrompt({
    title: '林默',
    data: createReferenceNodeData('character_card'),
  });
  assert.ok(charPrompt.includes('single image containing 4 horizontal turnaround views'));
  assert.ok(charPrompt.includes('正面、四分之三、侧面、背面'));
  assert.ok(charPrompt.includes('equal height and shared baseline'));
  assert.ok(charPrompt.includes('same character and same outfit'));
  assert.ok(charPrompt.includes('solid neutral gray background'));
  assert.ok(charPrompt.includes('face close-up row'));
  assert.ok(charPrompt.includes('无字无水印'));

  const preset = buildCharacterTurnaroundPreset({
    id: 'lin_mo',
    name: '林默',
    wardrobe: '黑色透明雨衣',
  });
  assert.equal(preset.ok, true);
  assert.ok(preset.prompt.includes('Single-image 4-view Character Turnaround Sheet'));
  assert.ok(preset.prompt.includes('Equal height and shared baseline'));
  assert.ok(preset.prompt.includes('solid neutral gray background'));
  assert.ok(preset.prompt.includes('Optional face close-up row'));
  assert.ok(preset.prompt.includes('no text labels, no watermarks'));
});
