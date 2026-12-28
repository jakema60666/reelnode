import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildTimedSegments,
  validateStoryboardBlock,
  buildImagePrompt,
  buildVideoPrompt,
  estimateDialogueDuration,
  validateShotDuration,
  validatePromptCompliance,
  generateHuobaoDualPrompts,
  normalizeEmotionBeat,
} from '../src/core/huobaoPrompt.js';
import { validateEpisodeSpec } from '../server/episodeSpec.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

test('1. timed 3-second segment format includes header and continuous 0-3s / 3-6s / 6-9s timeline', () => {
  const block = {
    scene: '天台走廊',
    characters: ['林默', '顾沉'],
    bgmPrompt: '低频脉冲悬疑弦乐',
    sfx: '皮鞋轻踏水泥地，远处风声',
    emotionBeat: { intensity: 7, keywords: ['压迫', '警惕'] },
    shots: [
      {
        scene: '天台走廊',
        characters: ['林默', '顾沉'],
        camera: '中近景缓推',
        action: '林默停步侧身按住风衣口袋',
        dialogue: '资料我只带了一半。',
        atmosphere: '冷青色顶灯与斜射暖黄夕阳',
        durationSec: 5,
      },
      {
        scene: '天台走廊',
        characters: ['顾沉'],
        camera: '反打特写微摇',
        action: '顾沉抬手看表，嘴角收平',
        dialogue: '另一半在你手里？',
        atmosphere: '阴影拉长',
        durationSec: 5,
      },
    ],
  };

  const out = generateHuobaoDualPrompts(block, {
    sourceDialogues: ['资料我只带了一半。', '另一半在你手里？'],
  });

  assert.equal(out.ok, true, `unexpected errors: ${JSON.stringify(out.errors)}`);
  assert.match(out.video_prompt, /出场人物：@林默 @顾沉/);
  assert.match(out.video_prompt, /场景：@天台走廊/);
  assert.match(out.video_prompt, /0-3s/);
  assert.match(out.video_prompt, /3-6s/);
  assert.match(out.video_prompt, /6-9s/);
  assert.match(out.video_prompt, /9-12s/);
  assert.match(out.video_prompt, /BGM：低频脉冲悬疑弦乐/);
  assert.match(out.video_prompt, /音效：皮鞋轻踏水泥地/);
  assert.match(out.video_prompt, /情绪落点：/);
  assert.equal(out.segments.length, 4);
  assert.equal(out.segments[0].startSec, 0);
  assert.equal(out.segments[0].endSec, 3);
  assert.equal(out.segments[1].startSec, 3);
  assert.equal(out.segments[1].endSec, 6);
  assert.equal(out.segments[2].startSec, 6);
  assert.equal(out.segments[2].endSec, 9);
  assert.equal(out.segments[3].startSec, 9);
  assert.equal(out.segments[3].endSec, 12);
});

test('2. storyboard block 8-15s bounds, cross-scene prohibition, and 【镜头N】 1-2 segment mapping', () => {
  const crossScene = {
    shots: [
      { scene: '@天台走廊', camera: '中景', action: '停步', durationSec: 5 },
      { scene: '@地下车库', camera: '特写', action: '转身', durationSec: 5 },
    ],
  };
  const crossRes = validateStoryboardBlock(crossScene);
  assert.equal(crossRes.ok, false);
  assert.ok(crossRes.errors.some((e) => e.code === 'CROSS_SCENE_FORBIDDEN'));

  const tooShort = {
    shots: [{ scene: '@天台走廊', camera: '中景', action: '停步', durationSec: 5 }],
  };
  const shortRes = validateStoryboardBlock(tooShort);
  assert.equal(shortRes.ok, false);
  assert.ok(shortRes.errors.some((e) => e.code === 'BLOCK_DURATION_OUT_OF_RANGE'));

  const tooLong = {
    shots: [
      { scene: '@天台走廊', camera: '中景', action: '停步', durationSec: 9 },
      { scene: '@天台走廊', camera: '特写', action: '抬眼', durationSec: 9 },
    ],
  };
  const longRes = validateStoryboardBlock(tooLong);
  assert.equal(longRes.ok, false);
  assert.ok(longRes.errors.some((e) => e.code === 'BLOCK_DURATION_OUT_OF_RANGE'));
  assert.ok(longRes.warnings.some((w) => w.code === 'SHOT_SEGMENT_MAPPING_INVALID'));

  const valid = buildTimedSegments({
    shots: [
      { scene: '@天台走廊', camera: '中景', action: '停步', durationSec: 3 },
      { scene: '@天台走廊', camera: '近景', action: '递出文件', durationSec: 6 },
    ],
  });
  assert.equal(valid.shotMappings[0].mappingText, '【镜头1】 -> 0-3s');
  assert.equal(valid.shotMappings[1].mappingText, '【镜头2】 -> 3-6s, 6-9s');
});

test('3. shot metadata completion (bgmPrompt / sfx / emotionBeat) & episodeSpec passthrough', () => {
  const normEmotion = normalizeEmotionBeat('强度 8/10 · 紧张、反转');
  assert.equal(normEmotion.intensity, 8);
  assert.ok(normEmotion.keywords.includes('紧张'));

  const specRes = validateEpisodeSpec({
    title: 'huobao-meta-test',
    shots: [
      {
        shotId: 's1',
        sceneId: 'sc1',
        durationSec: 5,
        visualPrompt: '林默停步回头',
        dialogue: '等等我。',
        bgmPrompt: '克制钢琴低音',
        sfx: '门轴轻响',
        emotionBeat: { intensity: 6, keywords: ['犹豫'] },
        image_prompt: '静止首帧',
        video_prompt: '0-3s | @走廊 | 中景 | 停步 | 无对白 | 氛围：冷光',
      },
    ],
  });
  assert.equal(specRes.ok, true);
  assert.equal(specRes.spec.shots[0].bgmPrompt, '克制钢琴低音');
  assert.equal(specRes.spec.shots[0].sfx, '门轴轻响');
  assert.deepEqual(specRes.spec.shots[0].emotionBeat, { intensity: 6, keywords: ['犹豫'] });
  assert.equal(specRes.spec.shots[0].image_prompt, '静止首帧');
  assert.match(specRes.spec.shots[0].video_prompt, /0-3s/);
});

test('4. dual prompt split separates static image_prompt from dynamic video_prompt', () => {
  const block = {
    scene: '@天台走廊',
    characters: ['@林默'],
    shots: [
      {
        scene: '@天台走廊',
        characters: ['@林默'],
        camera: '中景固定',
        composition: '三分法中景，人物位于画面左侧',
        lighting: '冷青顶灯与暖黄斜射光',
        action: '林默缓缓转身跑向楼梯口',
        dialogue: '走！',
        durationSec: 4,
      },
      {
        scene: '@天台走廊',
        characters: ['@林默'],
        camera: '特写推镜',
        action: '林默推开门',
        dialogue: '',
        durationSec: 4,
      },
    ],
  };

  const img = buildImagePrompt(block);
  const vid = buildVideoPrompt(block);
  assert.match(img, /\[首帧静态画面 \/ image_prompt\]/);
  assert.match(img, /三分法中景/);
  assert.doesNotMatch(img, /转身跑向楼梯口/);
  assert.match(vid, /0-3s/);
  assert.match(vid, /转身跑向楼梯口/);
});

test('5. single-shot duration (4-12s) estimation & validation based on Chinese dialogue length', () => {
  const est = estimateDialogueDuration('我们今晚必须把这份加密文件送到老地方。');
  assert.equal(est.cjkChars, 18);
  assert.ok(est.minSec >= 4.5 && est.minSec <= 5.5, `unexpected minSec=${est.minSec}`);
  assert.ok(est.maxSec >= 5.8 && est.maxSec <= 6.5, `unexpected maxSec=${est.maxSec}`);

  const shortFail = validateShotDuration(3, '今天天气真不错。');
  assert.equal(shortFail.ok, false);
  assert.ok(shortFail.errors.some((e) => e.code === 'SHOT_DURATION_OUT_OF_RANGE'));

  const longFail = validateShotDuration(15, '好。');
  assert.equal(longFail.ok, false);
  assert.ok(longFail.errors.some((e) => e.code === 'SHOT_DURATION_OUT_OF_RANGE'));

  const dialogueOverflow = validateShotDuration(4, '你以为事情真的会像你计划的那样顺利收场吗，根本不可能！');
  assert.equal(dialogueOverflow.ok, false);
  assert.ok(dialogueOverflow.errors.some((e) => e.code === 'DIALOGUE_TOO_LONG_FOR_DURATION'));

  const validShot = validateShotDuration(6, '资料我只带了一半。');
  assert.equal(validShot.ok, true);
  assert.equal(validShot.errors.length, 0);
});

test('6. compliance validator catches psychology terms, literary metaphors, and unapproved dialogue', () => {
  const badText = '林默心中暗想对方在说谎，眼神如同刀锋一样锐利，开口说：“我早就知道你在骗我。”';
  const res = validatePromptCompliance(badText, {
    sourceDialogues: ['资料我只带了一半。'],
  });
  assert.equal(res.ok, false);
  assert.equal(res.hasErrors, true);
  assert.equal(res.hasWarnings, true);
  assert.ok(res.warnings.some((w) => w.code === 'psychology_forbidden'));
  assert.ok(res.warnings.some((w) => w.code === 'metaphor_forbidden'));
  assert.ok(res.errors.some((e) => e.code === 'unapproved_dialogue'));
  assert.ok(res.hits.psychology.includes('心中暗想'));
  assert.ok(res.hits.metaphor.some((m) => m.includes('如同')));
  assert.ok(res.hits.unapprovedDialogue.includes('我早就知道你在骗我。'));
});

test('UI wiring: reelnode-mvp.html loads huobao prompt script, stylesheet, button, and modal', () => {
  const html = fs.readFileSync(path.join(REPO_ROOT, 'reelnode-mvp.html'), 'utf8');
  assert.match(html, /mvp-huobao-prompt\.css/);
  assert.match(html, /mvp-huobao-prompt\.js/);
  assert.match(html, /id="btnHuobaoPrompt"/);
  assert.match(html, /id="huobaoPromptModal"/);
  const insp = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-inspector.js'), 'utf8');
  assert.match(insp, /renderHuobaoInspectorSection/);
});
