import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import * as rules from '../src/core/huobaoRules.js';
import * as huobao from '../src/core/huobaoPrompt.js';
import { DEFAULT_ROUGH_CUT_PARAMS, countDialogueUnits as roughCountUnits } from '../src/core/smartRoughCut.js';
import { validateEpisodeSpec } from '../server/episodeSpec.mjs';
import { compileH3JobSpec } from '../server/minimaxH3Adapter.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function loadBrowserHuobaoRuntime() {
  const code = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-huobao-prompt.js'), 'utf8');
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
  vm.runInContext(code, ctx, { filename: 'canvas/mvp-huobao-prompt.js' });
  return win.ReelNodeHuobaoPrompt;
}

test('1. Single Source of Truth constants are shared across huobaoRules, huobaoPrompt, smartRoughCut, and UI', () => {
  // huobaoPrompt re-exports exact values from huobaoRules
  assert.equal(huobao.SEGMENT_SEC, rules.SEGMENT_SEC);
  assert.equal(huobao.BLOCK_DURATION_MIN_SEC, rules.BLOCK_DURATION_MIN_SEC);
  assert.equal(huobao.BLOCK_DURATION_MAX_SEC, rules.BLOCK_DURATION_MAX_SEC);
  assert.equal(huobao.SHOT_DURATION_MIN_SEC, rules.SHOT_DURATION_MIN_SEC);
  assert.equal(huobao.SHOT_DURATION_MAX_SEC, rules.SHOT_DURATION_MAX_SEC);
  assert.equal(huobao.SHOT_DURATION_DEFAULT_SEC, rules.SHOT_DURATION_DEFAULT_SEC);
  assert.equal(huobao.SHOT_SEGMENT_RECOMMENDED_MIN, rules.SHOT_SEGMENT_RECOMMENDED_MIN);
  assert.equal(huobao.SHOT_SEGMENT_RECOMMENDED_MAX, rules.SHOT_SEGMENT_RECOMMENDED_MAX);
  assert.equal(huobao.SHOT_SEGMENT_HARD_MAX, rules.SHOT_SEGMENT_HARD_MAX);
  assert.equal(huobao.CHINESE_CHARS_PER_SEC_MIN, rules.CHINESE_CHARS_PER_SEC_MIN);
  assert.equal(huobao.CHINESE_CHARS_PER_SEC_MAX, rules.CHINESE_CHARS_PER_SEC_MAX);
  assert.equal(huobao.CHINESE_CHARS_PER_SEC_NOMINAL, rules.CHINESE_CHARS_PER_SEC_NOMINAL);
  assert.equal(huobao.DEFAULT_ACTION_BUFFER_SEC, rules.DEFAULT_ACTION_BUFFER_SEC);
  assert.equal(huobao.DIALOGUE_CUT_BUFFER_SEC, rules.DIALOGUE_CUT_BUFFER_SEC);
  assert.equal(huobao.LATIN_WORD_TO_CJK_WEIGHT, rules.LATIN_WORD_TO_CJK_WEIGHT);
  assert.equal(huobao.PSYCHOLOGY_TERMS, rules.PSYCHOLOGY_TERMS);
  assert.equal(huobao.METAPHOR_PATTERNS, rules.METAPHOR_PATTERNS);
  assert.equal(huobao.STATIC_IMAGE_MOTION_TERMS, rules.STATIC_IMAGE_MOTION_TERMS);

  // smartRoughCut shares nominal speech rate, rough-cut buffer, and latin token weight
  assert.equal(DEFAULT_ROUGH_CUT_PARAMS.charsPerSec, rules.CHINESE_CHARS_PER_SEC_NOMINAL);
  assert.equal(DEFAULT_ROUGH_CUT_PARAMS.dialogueBufferSec, rules.DIALOGUE_CUT_BUFFER_SEC);
  assert.equal(
    roughCountUnits('你好 world').effectiveChars,
    rules.countDialogueUnits('你好 world').effectiveChars,
  );

  // Browser runtime constants match SSOT exactly (including previously missing PSYCHOLOGY_TERMS)
  const ui = loadBrowserHuobaoRuntime();
  assert.equal(ui.RULES.SEGMENT_SEC, rules.SEGMENT_SEC);
  assert.equal(ui.RULES.BLOCK_MIN_SEC, rules.BLOCK_DURATION_MIN_SEC);
  assert.equal(ui.RULES.BLOCK_MAX_SEC, rules.BLOCK_DURATION_MAX_SEC);
  assert.equal(ui.RULES.SHOT_MIN_SEC, rules.SHOT_DURATION_MIN_SEC);
  assert.equal(ui.RULES.SHOT_MAX_SEC, rules.SHOT_DURATION_MAX_SEC);
  assert.equal(ui.RULES.SHOT_DEFAULT_SEC, rules.SHOT_DURATION_DEFAULT_SEC);
  assert.equal(ui.RULES.SHOT_SEG_REC_MIN, rules.SHOT_SEGMENT_RECOMMENDED_MIN);
  assert.equal(ui.RULES.SHOT_SEG_REC_MAX, rules.SHOT_SEGMENT_RECOMMENDED_MAX);
  assert.equal(ui.RULES.SHOT_SEG_HARD_MAX, rules.SHOT_SEGMENT_HARD_MAX);
  assert.equal(ui.RULES.CJK_CPS_MIN, rules.CHINESE_CHARS_PER_SEC_MIN);
  assert.equal(ui.RULES.CJK_CPS_MAX, rules.CHINESE_CHARS_PER_SEC_MAX);
  assert.equal(ui.RULES.CJK_CPS_NOMINAL, rules.CHINESE_CHARS_PER_SEC_NOMINAL);
  assert.equal(ui.RULES.ACTION_BUFFER_SEC, rules.DEFAULT_ACTION_BUFFER_SEC);
  assert.equal(ui.RULES.LATIN_WORD_TO_CJK_WEIGHT, rules.LATIN_WORD_TO_CJK_WEIGHT);
  assert.deepEqual([...ui.RULES.PSYCHOLOGY_TERMS], [...rules.PSYCHOLOGY_TERMS]);
  assert.deepEqual([...ui.RULES.STATIC_MOTION_TERMS], [...rules.STATIC_IMAGE_MOTION_TERMS]);
  assert.ok(ui.RULES.PSYCHOLOGY_TERMS.includes('恍然大悟'));
  assert.ok(ui.RULES.PSYCHOLOGY_TERMS.includes('犹豫不决地想'));
});

test('2. Segment mapping math reconciles 4-12s shot duration with 3s segments (recommended 1-2, hard max 4)', () => {
  assert.equal(rules.SHOT_SEGMENT_HARD_MIN, 2); // ceil(4 / 3)
  assert.equal(rules.SHOT_SEGMENT_HARD_MAX, 4); // ceil(12 / 3)
  assert.equal(rules.getSegmentCountForShot(3), 1);
  assert.equal(rules.getSegmentCountForShot(5), 2);
  assert.equal(rules.getSegmentCountForShot(6), 2);
  assert.equal(rules.getSegmentCountForShot(9), 3);
  assert.equal(rules.getSegmentCountForShot(12), 4);

  // 12s single shot is valid in validateShotDuration, maps to 4 segments (within hard max)
  const longShot = huobao.validateShotDuration(12, '我们必须在天亮之前把所有证据送到安全地点。');
  assert.equal(longShot.ok, true);
  assert.equal(rules.getSegmentCountForShot(12), rules.SHOT_SEGMENT_HARD_MAX);

  // 9s shot in a storyboard block emits advisory SHOT_SEGMENT_MAPPING_INVALID noting hard max 4
  const blockRes = huobao.validateStoryboardBlock({
    shots: [
      { scene: '@天台走廊', camera: '中景', action: '停步', durationSec: 9 },
      { scene: '@天台走廊', camera: '特写', action: '抬眼', durationSec: 4 },
    ],
  });
  assert.equal(blockRes.ok, true); // 13s total is within 8-15s
  const warn = blockRes.warnings.find((w) => w.code === 'SHOT_SEGMENT_MAPPING_INVALID');
  assert.ok(warn);
  assert.equal(warn.recommendedMax, rules.SHOT_SEGMENT_RECOMMENDED_MAX);
  assert.equal(warn.hardMax, rules.SHOT_SEGMENT_HARD_MAX);
  assert.match(warn.message, /上限 4 段 \/ 12s/);
});

test('3. Default PRESET_CLEAN passes both core and browser validators with zero errors and zero warnings', () => {
  const ui = loadBrowserHuobaoRuntime();
  const uiRes = ui.generateDualPrompts(ui.PRESET_CLEAN);
  assert.equal(uiRes.ok, true, `UI errors: ${JSON.stringify(uiRes.errors)}`);
  assert.equal(uiRes.errors.length, 0);
  assert.equal(uiRes.warnings.length, 0, `UI warnings: ${JSON.stringify(uiRes.warnings)}`);
  assert.equal(uiRes.imagePromptLocks.crossConsistent, true);

  const coreRes = huobao.generateHuobaoDualPrompts(
    {
      ...ui.PRESET_CLEAN,
      characters: ['@林默', '@顾沉'],
    },
    {
      sourceDialogues: ui.PRESET_CLEAN.sourceScript.split('\n'),
      characterCards: [
        { id: 'c1', type: 'character_card', title: '林默', data: { slotTag: '林默', ...ui.PRESET_CLEAN.characterProfiles['林默'] } },
        { id: 'c2', type: 'character_card', title: '顾沉', data: { slotTag: '顾沉', ...ui.PRESET_CLEAN.characterProfiles['顾沉'] } },
      ],
      sceneCards: [
        { id: 's1', type: 'scene_card', title: '天台走廊', data: { slotTag: '天台走廊', location: ui.PRESET_CLEAN.sceneProfile.location, time: ui.PRESET_CLEAN.sceneProfile.timeOfDay, lockChecklist: { anchors: ui.PRESET_CLEAN.sceneProfile.anchors } } },
      ],
    },
  );
  assert.equal(coreRes.ok, true, `Core errors: ${JSON.stringify(coreRes.errors)}`);
  assert.equal(coreRes.errors.length, 0);
  assert.equal(coreRes.warnings.length, 0, `Core warnings: ${JSON.stringify(coreRes.warnings)}`);
});

test('4. Compliance scanner exempts immutable lock blocks & negative constraint line, but catches real violations', () => {
  const lockWithMetaphor = [
    '[首帧静态画面 / image_prompt]',
    '[[SCENE_LOCK: 走廊 | 地点:大厅 | 时间:黄昏 | 锚点:如同镜面的大理石地 | fp=12345678]]',
    '[[CHAR_LOCK: 林默 | 年龄:28岁 | 外观:缓缓走来的气质 | 服装:风衣 | fp=abcdef12]]',
    '画面约束：静止首帧，无转身跑或逐渐模糊',
    '构图景别：中景固定，人物站立在栏杆旁',
  ].join('\n');

  const compClean = huobao.validatePromptCompliance(lockWithMetaphor);
  assert.equal(compClean.ok, true);
  assert.equal(compClean.warnings.length, 0);
  assert.deepEqual(huobao.detectStaticImageMotionTerms(lockWithMetaphor), []);

  // Same browser helper produces identical result
  const ui = loadBrowserHuobaoRuntime();
  assert.equal(ui.stripNonComplianceMetadata(lockWithMetaphor).includes('CHAR_LOCK'), false);
  assert.equal(ui.stripNonComplianceMetadata(lockWithMetaphor).includes('画面约束'), false);

  // Real violation in prompt body is still caught (including newly synced psychology terms)
  const badBody = '林默恍然大悟，犹豫不决地想退后一步，眼神仿佛刀锋。';
  const compBad = huobao.validatePromptCompliance(badBody);
  assert.equal(compBad.ok, false);
  assert.ok(compBad.hits.psychology.includes('恍然大悟'));
  assert.ok(compBad.hits.psychology.includes('犹豫不决地想'));
  assert.ok(compBad.hits.metaphor.includes('仿佛'));
});

test('5. Server episodeSpec and minimaxH3Adapter share nominal speech rate and default shot duration', () => {
  // Default durationSec in episodeSpec matches SHOT_DURATION_DEFAULT_SEC
  const specDefault = validateEpisodeSpec({
    title: 'ssot-default-dur',
    shots: [{ shotId: 's1', sceneId: 'sc1', visualPrompt: '林默站立' }],
  });
  assert.equal(specDefault.ok, true);
  assert.equal(specDefault.spec.shots[0].durationSec, rules.SHOT_DURATION_DEFAULT_SEC);

  // Swallow-risk threshold matches CHINESE_CHARS_PER_SEC_NOMINAL in both modules
  const fastLine = '我们必须在十分钟内完成全部撤离并销毁资料'; // 19 CJK chars
  const epFast = validateEpisodeSpec({
    title: 'ssot-pacing',
    shots: [{ shotId: 's1', sceneId: 'sc1', durationSec: 4, dialogue: fastLine }],
  });
  const h3Fast = compileH3JobSpec({
    mode: 't2va',
    target: 'cloud_runpod',
    prompt: 'Urgent line',
    dialogue: fastLine,
    durationSec: 4,
    qualityTier: 'high',
  });
  const epWarn = epFast.warnings.find((w) => w.code === 'DIALOGUE_TOO_FAST_SWALLOW_RISK');
  const h3Warn = h3Fast.warnings.find((w) => w.code === 'DIALOGUE_TOO_FAST_SWALLOW_RISK');
  assert.ok(epWarn && h3Warn);
  assert.equal(epWarn.charsPerSec, h3Warn.charsPerSec);
  assert.equal(epWarn.suggestedMinSec, h3Warn.suggestedMinSec);
  assert.ok(epWarn.message.includes(`> ${rules.CHINESE_CHARS_PER_SEC_NOMINAL.toFixed(1)}`));
});

test('6. UI HTML template derives duration input min/max and rule badges from constants', () => {
  const js = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-huobao-prompt.js'), 'utf8');
  assert.match(js, /min="\$\{SHOT_MIN_SEC\}" max="\$\{SHOT_MAX_SEC\}"/);
  assert.doesNotMatch(js, /min="1" max="20"/);
  assert.match(js, /\$\{BLOCK_MIN_SEC\}-\$\{BLOCK_MAX_SEC\}s/);
  assert.match(js, /\$\{SHOT_SEG_REC_MIN\}-\$\{SHOT_SEG_REC_MAX\}×\$\{SEGMENT_SEC\}s/);
  assert.match(js, /上限 \$\{SHOT_SEG_HARD_MAX\} 段/);
  assert.match(js, /stripNonComplianceMetadata/);
});
