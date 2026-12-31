import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  composeLockedImagePrompt,
  validateImagePromptLocks,
  checkCrossShotLockConsistency,
  stripImagePromptLocks,
} from '../src/core/imagePromptLock.js';
import {
  buildImagePrompt,
  buildImagePromptWithLocks,
  generateLongDualPrompts,
} from '../src/core/segmentPrompt.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function makeFixture() {
  const characterCards = [
    {
      id: 'char_linmo',
      type: 'character_card',
      title: '林默 · 角色卡',
      data: {
        slotTag: '林默',
        age: '28岁',
        lockChecklist: {
          appearance: '利落短发，冷峻单眼皮',
          outfit: '深灰色长款风衣',
        },
      },
    },
    {
      id: 'char_guchen',
      type: 'character_card',
      title: '顾沉 · 角色卡',
      data: {
        slotTag: '顾沉',
        age: '31岁',
        lockChecklist: {
          appearance: '偏分黑发，金丝半框眼镜',
          outfit: '藏青色双排扣西装',
        },
      },
    },
  ];

  const wardrobeState = {
    version: 1,
    projectId: 'jb3_test',
    characters: {
      linmo: {
        characterId: 'linmo',
        name: '林默',
        traits: [
          { id: 't1', label: '左眉尾淡疤', promptTag: '左眉尾淡疤', locked: true },
          { id: 't2', label: '临时耳钉', promptTag: '临时耳钉', locked: false },
        ],
        activeOutfitId: 'coat_v1',
        activeVersion: 1,
        outfits: [
          {
            outfitId: 'coat_v1',
            name: '天台风衣',
            currentVersion: 1,
            history: [
              {
                version: 1,
                fields: {
                  clothing: '深灰色长款风衣',
                  hair: '湿发贴额',
                  accessories: '皮质斜挎包',
                },
              },
            ],
          },
        ],
      },
    },
    shotBindings: {},
  };

  const sceneCards = [
    {
      id: 'sc_rooftop',
      type: 'scene_card',
      title: '天台走廊 · 场景卡',
      data: {
        slotTag: '天台走廊',
        location: '废弃写字楼顶层天台走廊',
        time: '黄昏',
        lockChecklist: {
          layout: '废弃写字楼顶层天台走廊',
          timeOfDay: '黄昏',
          anchors: '锈蚀铁栏杆、半开消防通道门、积水反光水泥地',
        },
      },
    },
  ];

  return { characterCards, wardrobeState, sceneCards };
}

test('1. single-shot and multi-shot image_prompt lock character age, appearance/traits, outfit, and scene location/time/anchors', () => {
  const { characterCards, wardrobeState, sceneCards } = makeFixture();
  const block = {
    scene: '@天台走廊',
    characters: ['@林默', '@顾沉'],
    shots: [
      {
        shotId: 's1',
        scene: '@天台走廊',
        characters: ['@林默', '@顾沉'],
        camera: '中近景固定',
        action: '林默停步侧身',
        dialogue: '资料我只带了一半。',
        durationSec: 5,
      },
      {
        shotId: 's2',
        scene: '@天台走廊',
        characters: ['@林默', '@顾沉'],
        camera: '反打特写',
        action: '顾沉抬手看表',
        dialogue: '另一半在你手里？',
        durationSec: 5,
      },
    ],
  };

  const out = generateLongDualPrompts(block, {
    characterCards,
    wardrobeState,
    sceneCards,
    sourceDialogues: ['资料我只带了一半。', '另一半在你手里？'],
  });

  assert.equal(out.ok, true);
  assert.match(out.image_prompt, /\[\[SCENE_LOCK:/);
  assert.match(out.image_prompt, /地点:废弃写字楼顶层天台走廊/);
  assert.match(out.image_prompt, /时间:黄昏/);
  assert.match(out.image_prompt, /锚点:锈蚀铁栏杆、半开消防通道门、积水反光水泥地/);

  assert.match(out.image_prompt, /\[\[CHAR_LOCK: 林默/);
  assert.match(out.image_prompt, /年龄:28岁/);
  assert.match(out.image_prompt, /左眉尾淡疤/);
  assert.doesNotMatch(out.image_prompt, /临时耳钉/); // unlocked trait must NOT enter identity lock
  assert.match(out.image_prompt, /天台风衣 v1/);
  assert.match(out.image_prompt, /\[\[CHAR_LOCK: 顾沉/);
  assert.match(out.image_prompt, /年龄:31岁/);
  assert.match(out.image_prompt, /藏青色双排扣西装/);

  assert.equal(out.imagePromptLocks.validation.ok, true);
  assert.equal(out.imagePromptLocks.validation.consistencyScore, 100);
  // video_prompt dynamic timeline stays intact
  assert.match(out.video_prompt, /0-3s/);
  assert.match(out.video_prompt, /3-6s/);
});

test('2. multi-shot assembly yields identical lock blocks and lockHash with zero drift or omission', () => {
  const { characterCards, wardrobeState, sceneCards } = makeFixture();
  const shot1 = { shotId: 's1', scene: '@天台走廊', characters: ['@林默'], camera: '中景', durationSec: 4 };
  const shot2 = { shotId: 's2', scene: '@天台走廊', characters: ['@林默'], camera: '特写', durationSec: 4 };
  const shot3 = { shotId: 's3', scene: '@天台走廊', characters: ['@林默'], camera: '近景', durationSec: 4 };

  const r1 = buildImagePromptWithLocks(shot1, { characterCards, wardrobeState, sceneCards });
  const r2 = buildImagePromptWithLocks(shot2, { characterCards, wardrobeState, sceneCards });
  const r3 = buildImagePromptWithLocks(shot3, { characterCards, wardrobeState, sceneCards });

  assert.equal(r1.lockHash, r2.lockHash);
  assert.equal(r2.lockHash, r3.lockHash);
  assert.equal(r1.sceneLock.block, r2.sceneLock.block);
  assert.equal(r1.characterLocks[0].block, r3.characterLocks[0].block);

  const check = checkCrossShotLockConsistency([
    { shotId: 's1', ...r1 },
    { shotId: 's2', ...r2 },
    { shotId: 's3', ...r3 },
  ]);
  assert.equal(check.consistent, true);
  assert.equal(check.drifts.length, 0);

  // Detect intentional drift
  const drifted = {
    shotId: 's4',
    sceneLock: { ...r1.sceneLock, lockHash: 'deadbeef', block: '[[SCENE_LOCK: drifted]]' },
    characterLocks: r1.characterLocks,
  };
  const badCheck = checkCrossShotLockConsistency([{ shotId: 's1', ...r1 }, drifted]);
  assert.equal(badCheck.consistent, false);
  assert.equal(badCheck.drifts.length, 1);
  assert.equal(badCheck.drifts[0].entityType, 'scene');
});

test('3. idempotent repeated composition does not stack duplicates and coexists with Q3/Q4/Q5 markers', () => {
  const { characterCards, wardrobeState, sceneCards } = makeFixture();
  const baseWithMarkers = [
    '[首帧静态画面 / image_prompt]',
    '构图景别：三分法中景，人物位于画面左侧',
    '[[IDENTITY_LOCK: 林默 | 左眉尾淡疤]]',
    '[[OUTFIT: 天台风衣 v1 | 服装: 深灰色长款风衣]]',
    '[[LIGHTING: Key(Rembrandt, 45°/35°, 5600K); Rim(Cyan Back, 160°/20°, 7500K)]]',
    '[[STYLE_PACK: id=cyber_noir; name=赛博冷调; art=写实电影感 ]]',
  ].join('\n');

  const once = composeLockedImagePrompt(baseWithMarkers, {
    characters: ['@林默'],
    scene: '@天台走廊',
    characterCards,
    wardrobeState,
    sceneCards,
  });
  const twice = composeLockedImagePrompt(once.image_prompt, {
    characters: ['@林默'],
    scene: '@天台走廊',
    characterCards,
    wardrobeState,
    sceneCards,
  });

  assert.equal(once.image_prompt, twice.image_prompt);
  assert.equal((twice.image_prompt.match(/\[\[CHAR_LOCK:/g) || []).length, 1);
  assert.equal((twice.image_prompt.match(/\[\[SCENE_LOCK:/g) || []).length, 1);
  // Q3/Q4/Q5 markers preserved verbatim
  assert.match(twice.image_prompt, /\[\[IDENTITY_LOCK: 林默 \| 左眉尾淡疤\]\]/);
  assert.match(twice.image_prompt, /\[\[OUTFIT: 天台风衣 v1 \| 服装: 深灰色长款风衣\]\]/);
  assert.match(twice.image_prompt, /\[\[LIGHTING: Key\(Rembrandt/);
  assert.match(twice.image_prompt, /\[\[STYLE_PACK: id=cyber_noir/);

  // Stripping lock blocks leaves Q3/Q4/Q5 intact
  const stripped = stripImagePromptLocks(twice.image_prompt);
  assert.doesNotMatch(stripped, /\[\[CHAR_LOCK:/);
  assert.doesNotMatch(stripped, /\[\[SCENE_LOCK:/);
  assert.match(stripped, /\[\[LIGHTING:/);
  assert.match(stripped, /\[\[STYLE_PACK:/);
});

test('4. missing fields emit explicit warnings and keep 待填 without fabricating demo defaults', () => {
  const emptyChar = { name: '无名配角', age: '', appearance: '', outfit: '' };
  const emptyScene = { name: '走廊', location: '', timeOfDay: '', anchors: '' };

  const res = composeLockedImagePrompt('[首帧静态画面 / image_prompt]\n构图景别：中景', {
    characters: [emptyChar],
    scene: emptyScene,
  });

  // Must NEVER fabricate rain-night alley or demo ages
  assert.doesNotMatch(res.image_prompt, /雨夜/);
  assert.doesNotMatch(res.image_prompt, /霓虹/);
  assert.match(res.image_prompt, /年龄:待填/);
  assert.match(res.image_prompt, /外观:待填/);
  assert.match(res.image_prompt, /服装:待填/);
  assert.match(res.image_prompt, /时间:待填/);
  assert.match(res.image_prompt, /锚点:待填/);

  const codes = new Set(res.warnings.map((w) => w.code));
  assert.ok(codes.has('missing_character_age'));
  assert.ok(codes.has('missing_character_appearance'));
  assert.ok(codes.has('missing_character_outfit'));
  assert.ok(codes.has('missing_scene_time'));
  assert.ok(codes.has('missing_scene_anchors'));
  assert.equal(res.validation.ok, false);
});

test('5. validateImagePromptLocks catches tampered or omitted lock values', () => {
  const { characterCards, wardrobeState, sceneCards } = makeFixture();
  const barePrompt = '[首帧静态画面 / image_prompt]\n场景锚点：@天台走廊\n出场人物：@林默';
  const check = validateImagePromptLocks(barePrompt, {
    characters: ['@林默'],
    scene: '@天台走廊',
    characterCards,
    wardrobeState,
    sceneCards,
  });

  assert.equal(check.ok, false);
  assert.equal(check.hasCharacterLock, false);
  assert.equal(check.hasSceneLock, false);
  assert.equal(check.consistencyScore, 0);
  const codes = new Set(check.missing.map((m) => m.code));
  assert.ok(codes.has('unapplied_character_lock'));
  assert.ok(codes.has('unapplied_scene_lock'));
  assert.ok(codes.has('missing_character_age_in_prompt'));
  assert.ok(codes.has('missing_scene_anchors_in_prompt'));
});

test('6. buildImagePrompt works seamlessly with segmentPrompt and passes locks to prompt string', () => {
  const { characterCards, wardrobeState, sceneCards } = makeFixture();
  const p = buildImagePrompt(
    {
      scene: '@天台走廊',
      characters: ['@林默'],
      camera: '中景固定',
    },
    { characterCards, wardrobeState, sceneCards }
  );
  assert.match(p, /\[\[SCENE_LOCK: 天台走廊/);
  assert.match(p, /\[\[CHAR_LOCK: 林默/);
  assert.match(p, /28岁/);
  assert.match(p, /黄昏/);
});

test('7. UI wiring: mvp-segment-prompt.js & .css expose lock badges, rebuild, and multi-shot compare', () => {
  const js = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-segment-prompt.js'), 'utf8');
  const css = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-segment-prompt.css'), 'utf8');
  assert.match(js, /composeImagePromptLocks/);
  assert.match(js, /badge-char-lock/);
  assert.match(js, /badge-scene-lock/);
  assert.match(js, /badge-lock-hash/);
  assert.match(js, /btnHbRebuildLocks/);
  assert.match(js, /btnHbToggleLockCompare/);
  assert.match(css, /\.hb-lock-panel/);
  assert.match(css, /\.hb-lock-compare/);
});
