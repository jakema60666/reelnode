import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { ANTI_SPLIT_NEGATIVE_PROMPT as COMPILER_ANTI_SPLIT } from '../src/core/protocolPromptCompiler.js';
import {
  PROMPT_CONTRACTS as LOCK_PROMPT_CONTRACTS,
  ANTI_SPLIT_NEGATIVE_PROMPT as LOCK_ANTI_SPLIT,
  formatFirstToLastMotionRule,
  getPromptContractLines,
  validatePromptContracts,
  validateImagePromptLocks,
  detectEraFromText,
  detectModernPropBoilerplate,
  stripModernPropBoilerplate,
  formatPropScaleContract,
  isGridSheetContext,
  isStaticCamera,
  normalizeMovementType,
  buildLastFramePrompt,
  buildPropSheetPrompt,
  buildPropSheetPromptDetailed,
  composeLockedImagePrompt,
  stripImagePromptLocks,
} from '../src/core/imagePromptLock.js';
import {
  PROMPT_CONTRACTS,
  ANTI_SPLIT_NEGATIVE_PROMPT,
  buildImagePromptWithLocks,
  buildVideoPrompt,
  generateLongDualPrompts,
  inferPhotographyParams,
} from '../src/core/segmentPrompt.js';
import { inferPhotographyParams as LP_INFER_PHOTO } from '../src/core/lightingPresets.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function loadBrowserLongRuntime() {
  const code = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-segment-prompt.js'), 'utf8');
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
  vm.runInContext(code, ctx, { filename: 'canvas/mvp-segment-prompt.js' });
  return win.ReelNodeSegmentPrompt;
}

test('r92-01 SSOT sync: PROMPT_CONTRACTS, formatFirstToLastMotionRule, getPromptContractLines, ANTI_SPLIT_NEGATIVE_PROMPT, and PROP_LOCK stripping match browser runtime', () => {
  const ui = loadBrowserLongRuntime();

  // Exact SSOT identity on core re-exports
  assert.equal(PROMPT_CONTRACTS, LOCK_PROMPT_CONTRACTS);
  assert.equal(ANTI_SPLIT_NEGATIVE_PROMPT, COMPILER_ANTI_SPLIT);
  assert.equal(LOCK_ANTI_SPLIT, COMPILER_ANTI_SPLIT);
  assert.equal(inferPhotographyParams, LP_INFER_PHOTO);

  // Browser runtime mirrors constants byte-for-byte (r56 style; clone to avoid vm cross-realm Object prototype mismatch)
  const plain = (x) => JSON.parse(JSON.stringify(x));
  assert.equal(Object.isFrozen(ui.PROMPT_CONTRACTS), true);
  assert.equal(ui.ANTI_SPLIT_NEGATIVE_PROMPT, COMPILER_ANTI_SPLIT);
  assert.deepEqual(plain(ui.PROMPT_CONTRACTS.propScaleSecondary), plain(PROMPT_CONTRACTS.propScaleSecondary));
  assert.deepEqual(plain(ui.PROMPT_CONTRACTS.antiSplitScreen), plain(PROMPT_CONTRACTS.antiSplitScreen));
  assert.deepEqual(plain(ui.PROMPT_CONTRACTS.firstToLastMotion), plain(PROMPT_CONTRACTS.firstToLastMotion));

  // Exact parity on formatFirstToLastMotionRule across moving, explicit evo, and static shots
  const motionCases = [
    {},
    { startCamera: '中景缓推', endCamera: '特写微仰' },
    { startCamera: '中景缓推' },
    { startCamera: '固定镜头' },
    { movement: 'static', startCamera: '中景' },
    { startCamera: '固定视角缓推' },
    { evolution: '镜头由全景推进至近景落点' },
  ];
  for (const mc of motionCases) {
    assert.equal(
      ui.formatFirstToLastMotionRule(mc),
      formatFirstToLastMotionRule(mc),
      `formatFirstToLastMotionRule mismatch for ${JSON.stringify(mc)}`,
    );
  }

  // Exact parity on getPromptContractLines gating
  const lineCases = [
    ['image', {}],
    ['image', { propCount: 0, refCount: 1 }],
    ['image', { propCount: 1, refCount: 1 }],
    ['image', { propCount: 0, refCount: 2 }],
    ['image', { propCount: 1, refCount: 2, isGridSheet: true }],
    ['image', { propCount: 1, refCount: 2, isGridSheet: false }],
    ['video', { propCount: 0, refCount: 1, startCamera: '固定' }],
    ['video', { propCount: 1, refCount: 3, startCamera: '中景缓推', endCamera: '近景' }],
  ];
  for (const [kind, ctx] of lineCases) {
    assert.deepEqual(
      [...ui.getPromptContractLines(kind, ctx)],
      [...getPromptContractLines(kind, ctx)],
      `getPromptContractLines mismatch for ${kind} ${JSON.stringify(ctx)}`,
    );
  }

  // PROP_LOCK parity on stripNonComplianceMetadata and stripImagePromptLocks
  const sample = [
    '[[PROP_LOCK: 破陶盆 | 材质:陶 | 颜色:黑 | 尺寸:碗口大 | #12345678]]',
    '[[CHAR_LOCK: 林默 | 年龄:28岁 | 外观:短发 | 服装:风衣 | fp=abcdef12]]',
    '中景画面主体站立',
  ].join('\n');
  assert.equal(ui.stripNonComplianceMetadata(sample).includes('PROP_LOCK'), false);
  assert.equal(ui.stripImagePromptLocks(sample).includes('PROP_LOCK'), false);
  assert.equal(stripImagePromptLocks(sample).includes('PROP_LOCK'), false);

  // Browser generateDualPrompts injects anti-split when refCount>1 and motion rule for non-static, omits prop scale when no props
  const uiClean = ui.generateDualPrompts(ui.PRESET_CLEAN);
  assert.equal(uiClean.image_prompt.includes(PROMPT_CONTRACTS.propScaleSecondary.text), false);
  assert.equal(uiClean.image_prompt.includes(PROMPT_CONTRACTS.antiSplitScreen.text), true);
  assert.equal(uiClean.video_prompt.includes(PROMPT_CONTRACTS.firstToLastMotion.text.slice(0, 8)), true);
  assert.equal(uiClean.warnings.length, 0);
});

test('r92-02 prop scale gating, sole character focus, era-adaptive phrasing, and modern prop boilerplate detection', () => {
  // No props -> prop_scale_secondary NOT injected
  const noPropImg = buildImagePromptWithLocks({
    scene: '@客厅',
    characters: ['@林默'],
    camera: '中景固定',
    action: '林默抬头看向窗外',
  });
  assert.equal(noPropImg.propLocks.length, 0);
  assert.equal(noPropImg.image_prompt.includes('道具真实比例铁律'), false);

  const noPropVid = buildVideoPrompt({
    scene: '@客厅',
    characters: ['@林默'],
    shots: [{ scene: '@客厅', characters: ['@林默'], camera: '中景缓推', action: '林默迈步走向窗边', durationSec: 4 }],
  });
  assert.equal(noPropVid.includes('道具真实比例铁律'), false);

  // With propLocks -> injected with sole character focus & era-adaptive phrasing
  const ancientLine = formatPropScaleContract({ era: 'ancient', propNames: ['玉佩'] });
  assert.match(ancientLine, /角色为唯一首要视觉焦点/);
  assert.match(ancientLine, /案几|书卷|掌心/);
  assert.match(ancientLine, /玉佩/);
  assert.equal(validatePromptContracts(ancientLine, { kind: 'image', propCount: 1, refCount: 1 }).ok, true);

  const modernLine = formatPropScaleContract({ era: 'modern', propNames: ['钥匙'] });
  assert.match(modernLine, /角色为唯一首要视觉焦点/);
  assert.match(modernLine, /桌面|边桌|手掌/);

  const withPropImg = buildImagePromptWithLocks({
    scene: '@杂役大殿',
    characters: ['@贺平生'],
    camera: '中景固定',
    action: '贺平生双手托着破陶盆',
    props: [{ name: '破陶盆', material: '陶', color: '黑', size: '碗口大' }],
  });
  assert.equal(withPropImg.propLocks.length, 1);
  assert.match(withPropImg.image_prompt, /道具真实比例铁律/);
  assert.match(withPropImg.image_prompt, /角色为唯一首要视觉焦点/);

  // Modern prop boilerplate detection & stripping (without touching appearance words)
  assert.equal(detectEraFromText('古装仙侠宗门大殿'), 'ancient');
  assert.equal(detectEraFromText('现代都市写字楼电梯'), 'modern');
  const dirtyAncient = '左眉尾淡疤，利落短发，黑衣长袍；65英寸平放于茶几上，旁边放着遥控器和液晶电视';
  const det = detectModernPropBoilerplate(dirtyAncient);
  assert.equal(det.hasHits, true);
  assert.ok(det.hits.length >= 2);
  const stripped = stripModernPropBoilerplate(dirtyAncient);
  assert.match(stripped.text, /左眉尾淡疤/);
  assert.match(stripped.text, /利落短发/);
  assert.doesNotMatch(stripped.text, /遥控器|液晶电视|茶几上/);

  // validatePromptContracts flags modern_prop_boilerplate in ancient context
  const vAncient = validatePromptContracts('古装大殿内，24英寸平放于茶几上，遥控器放在旁边。', {
    kind: 'image',
    propCount: 0,
    refCount: 1,
    era: 'ancient',
  });
  assert.equal(vAncient.ok, false);
  assert.ok(vAncient.missingCodes.includes('modern_prop_boilerplate'));
});

test('r92-03 anti-split gating (refCount>1 && !isGridSheet), pure ANTI_SPLIT_NEGATIVE_PROMPT, and {{ref N}} / English validation', () => {
  // Pure ANTI_SPLIT_NEGATIVE_PROMPT has zero NSFW/safety words
  assert.match(ANTI_SPLIT_NEGATIVE_PROMPT, /split panels/i);
  assert.match(ANTI_SPLIT_NEGATIVE_PROMPT, /collage/i);
  assert.match(ANTI_SPLIT_NEGATIVE_PROMPT, /diptych/i);
  assert.match(ANTI_SPLIT_NEGATIVE_PROMPT, /triptych/i);
  assert.doesNotMatch(ANTI_SPLIT_NEGATIVE_PROMPT, /\b(nsfw|nudity|nude|violence|gore|blood|sexual|explicit|porn)\b/i);

  // refCount <= 1 -> NOT injected
  assert.equal(getPromptContractLines('image', { refCount: 0 }).length, 0);
  assert.equal(getPromptContractLines('image', { refCount: 1 }).length, 0);
  const singleRef = buildImagePromptWithLocks({ characters: ['@林默'], camera: '近景', action: '林默停步' });
  assert.equal(singleRef.image_prompt.includes('多参考图防分屏'), false);

  // refCount > 1 && isGridSheet -> NOT injected
  assert.equal(isGridSheetContext({ camera: '角色四视图设定表' }), true);
  assert.equal(isGridSheetContext({ camera: '场景九宫格' }), true);
  assert.equal(isGridSheetContext({ sheetType: 'character_sheet' }), true);
  assert.equal(getPromptContractLines('image', { refCount: 4, isGridSheet: true }).length, 0);
  const gridImg = buildImagePromptWithLocks({
    scene: '@走廊',
    characters: ['@林默'],
    camera: '角色四视图设定表',
    isGridSheet: true,
    refCount: 4,
  });
  assert.equal(gridImg.image_prompt.includes('多参考图防分屏'), false);

  // refCount > 1 && !isGridSheet -> injected
  assert.equal(getPromptContractLines('image', { refCount: 2, isGridSheet: false }).length, 1);
  const multiRef = buildImagePromptWithLocks({
    scene: '@走廊',
    characters: ['@林默', '@顾沉'],
    camera: '双人中景',
    refCount: 3,
  });
  assert.match(multiRef.image_prompt, /多参考图防分屏/);

  // Machine check accepts {{ref N}} syntax
  const refTokenCheck = validatePromptContracts(
    '禁止分屏、拼贴、多宫格与边框，{{ref 1}} 和 {{ref 2}} 只作参考不拼版，保持单一完整画幅。',
    { kind: 'image', propCount: 0, refCount: 2 },
  );
  assert.equal(refTokenCheck.ok, true);
  assert.equal(refTokenCheck.checks.anti_split_screen.ok, true);

  // Machine check accepts English single continuous scene, no split panels
  const enCheck = validatePromptContracts(
    'Single continuous scene, no split panels, no collage, no grid layout, no diptych.',
    { kind: 'image', propCount: 0, refCount: 2 },
  );
  assert.equal(enCheck.ok, true);
  assert.equal(enCheck.checks.anti_split_screen.ok, true);

  // Chinese missing ref-only clause still caught
  const zhPartial = validatePromptContracts('禁止分屏、拼贴、多宫格与边框。', {
    kind: 'image',
    propCount: 0,
    refCount: 2,
  });
  assert.equal(zhPartial.ok, false);
  assert.deepEqual(zhPartial.checks.anti_split_screen.missingParts, ['ref_slot_no_collage']);
});

test('r92-04 static camera exemption and buildLastFramePrompt movement × durationSec matrix without 100% composition hard lock', () => {
  assert.equal(isStaticCamera('固定'), true);
  assert.equal(isStaticCamera('中景固定镜头'), true);
  assert.equal(isStaticCamera('static'), true);
  assert.equal(isStaticCamera('locked-off'), true);
  assert.equal(isStaticCamera('固定视角缓推'), false);
  assert.equal(isStaticCamera('中近景缓推'), false);

  assert.equal(formatFirstToLastMotionRule({ startCamera: '固定' }), '');
  assert.equal(formatFirstToLastMotionRule({ movement: 'static', startCamera: '中景' }), '');
  assert.deepEqual(getPromptContractLines('video', { startCamera: '中景固定', refCount: 1, propCount: 0 }), []);

  const staticVid = buildVideoPrompt({
    scene: '@走廊',
    characters: ['@林默'],
    shots: [{ scene: '@走廊', characters: ['@林默'], camera: '中景固定镜头', action: '林默凝视门缝', durationSec: 4 }],
  });
  assert.doesNotMatch(staticVid, /首帧→尾帧运镜演化/);

  // Browser runtime also exempts static shot
  const ui = loadBrowserLongRuntime();
  const uiStatic = ui.generateDualPrompts({
    scene: '@走廊',
    characters: '@林默',
    shots: [{ scene: '@走廊', camera: '固定', action: '林默站立', dialogue: '', durationSec: 8 }],
  });
  assert.doesNotMatch(uiStatic.video_prompt, /首帧→尾帧运镜演化/);

  // buildLastFramePrompt movement × durationSec matrix
  const moves = ['push', 'pull', 'handheld', 'pan', 'orbit', 'static'];
  for (const mv of moves) {
    assert.equal(normalizeMovementType(mv), mv);
    const shortRes = buildLastFramePrompt({ scene: '@天台', characters: ['@林默'], movement: mv, durationSec: 2 });
    const midRes = buildLastFramePrompt({ scene: '@天台', characters: ['@林默'], movement: mv, durationSec: 5 });
    const longRes = buildLastFramePrompt({ scene: '@天台', characters: ['@林默'], movement: mv, durationSec: 9 });

    if (mv === 'static') {
      assert.equal(midRes.isStatic, true);
      assert.equal(midRes.intensityTier, 'static');
      assert.match(midRes.evolutionRule, /豁免强制景别演化/);
    } else {
      assert.equal(shortRes.intensityTier, 'subtle');
      assert.equal(midRes.intensityTier, 'moderate');
      assert.equal(longRes.intensityTier, 'strong');
      assert.notEqual(shortRes.evolutionRule, longRes.evolutionRule);
    }

    // Must NOT contain style-pack contradictory 100%-identical-composition hard lock
    assert.doesNotMatch(longRes.prompt, /100%\s*(?:一致|相同)|严禁画面重新构图/);
  }

  // Preserves existing identity/scene locks and appearance words verbatim
  const firstFramePrompt = [
    '[[SCENE_LOCK: 天台 | 地点:屋顶 | 时间:黄昏 | 锚点:铁栏杆 | fp=11111111]]',
    '[[CHAR_LOCK: 林默 | 年龄:28岁 | 外观:左眉尾淡疤 | 服装:深灰风衣 | fp=22222222]]',
  ].join('\n');
  const lastPush = buildLastFramePrompt(
    { scene: '@天台', characters: ['@林默'], camera: '中景缓推', durationSec: 6, action: '林默停步抬眼' },
    { firstFramePrompt },
  );
  assert.equal(lastPush.movement, 'push');
  assert.match(lastPush.prompt, /左眉尾淡疤/);
  assert.match(lastPush.prompt, /深灰风衣/);
  assert.match(lastPush.prompt, /主体占比明显增大/);
});

test('r92-05 buildPropSheetPrompt isolates proper nouns with warnings, enforces zero support surface, and excludes 次要环境元素', () => {
  const detailed = buildPropSheetPromptDetailed(
    {
      name: '林默的玄铁令牌',
      material: '黑铁',
      color: '乌黑',
      size: '巴掌大',
      description: '来自黑风寨的旧令牌，曾放在青云宗大殿案头',
    },
    {
      characterNames: ['林默'],
      placeNames: ['青云宗大殿'],
      orgNames: ['黑风寨'],
    },
  );

  // Proper nouns stripped & warned
  assert.doesNotMatch(detailed.prompt, /林默|青云宗大殿|黑风寨/);
  assert.equal(detailed.strippedTerms.length, 3);
  assert.ok(detailed.warnings.some((w) => w.code === 'PROP_SHEET_PROPER_NOUN_STRIPPED' && w.category === 'character' && w.term === '林默'));
  assert.ok(detailed.warnings.some((w) => w.code === 'PROP_SHEET_PROPER_NOUN_STRIPPED' && w.category === 'place' && w.term === '青云宗大殿'));
  assert.ok(detailed.warnings.some((w) => w.code === 'PROP_SHEET_PROPER_NOUN_STRIPPED' && w.category === 'org' && w.term === '黑风寨'));

  // Zero support surface & NO 次要环境元素
  assert.match(detailed.prompt, /无桌面/);
  assert.match(detailed.prompt, /无台面/);
  assert.match(detailed.prompt, /无地面/);
  assert.match(detailed.prompt, /无倒影/);
  assert.match(detailed.prompt, /无阴影/);
  assert.match(detailed.prompt, /无景深虚化/);
  assert.match(detailed.prompt, /no tabletop/i);
  assert.match(detailed.prompt, /no bokeh/i);
  assert.doesNotMatch(detailed.prompt, /次要环境元素/);

  // String default return + opts.detailed mode on buildPropSheetPrompt
  const asString = buildPropSheetPrompt({ name: '青铜钥匙', material: '铜', color: '暗金', size: '掌心长' });
  assert.equal(typeof asString, 'string');
  assert.doesNotMatch(asString, /次要环境元素/);
  const asObj = buildPropSheetPrompt({ name: '林默玉佩', material: '玉', color: '青白', size: '寸许' }, { characterNames: ['林默'], detailed: true });
  assert.equal(typeof asObj.prompt, 'string');
  assert.equal(asObj.warnings.length, 1);
});

test('r92-06 inferPhotographyParams fills missing params deterministically, never overwrites manual values, and eliminates 窗侧天光 fallback', () => {
  // Neon night close-up push
  const neon = inferPhotographyParams({
    atmosphere: '霓虹雨夜',
    shot_type: '特写',
    camera: '缓推',
  });
  assert.match(neon.lighting_style, /霓虹/);
  assert.match(neon.depth_of_field, /浅景深/);
  assert.equal(neon.movement, 'push');
  assert.equal(neon.inferred.lighting_style, true);
  assert.equal(neon.inferred.depth_of_field, true);
  assert.equal(neon.inferred.movement, true);

  // Candlelight extreme close-up static
  const candle = inferPhotographyParams({
    description: '密室烛光摇曳，大特写拍信封火漆',
    angle: '固定机位',
  });
  assert.match(candle.lighting_style, /火光/);
  assert.match(candle.depth_of_field, /极浅景深/);
  assert.equal(candle.movement, 'static');

  // Wide establishing dusk pan
  const wide = inferPhotographyParams({
    time: '黄昏',
    shotType: '远景全景',
    action: '镜头横摇掠过屋檐',
  });
  assert.match(wide.lighting_style, /黄金时刻|低角度暖侧光/);
  assert.match(wide.depth_of_field, /深景深/);
  assert.equal(wide.movement, 'pan');

  // Medium shot orbit
  const orbit = inferPhotographyParams({
    shot_type: '中景',
    camera: '弧线环绕',
    time: '清晨',
  });
  assert.match(orbit.lighting_style, /清晨/);
  assert.match(orbit.depth_of_field, /中等景深/);
  assert.equal(orbit.movement, 'orbit');

  // Manual values strictly win (never overwritten)
  const manual = inferPhotographyParams({
    lighting: '导演指定青橙撞色顶光',
    depth_of_field: '自定义 f/4 柔焦',
    movement: 'pull',
    atmosphere: '霓虹雨夜',
    shot_type: '大特写',
    camera: '急推',
  });
  assert.equal(manual.lighting_style, '导演指定青橙撞色顶光');
  assert.equal(manual.depth_of_field, '自定义 f/4 柔焦');
  assert.equal(manual.movement, 'pull');
  assert.equal(manual.sources.lighting_style, 'manual');
  assert.equal(manual.sources.depth_of_field, 'manual');
  assert.equal(manual.sources.movement, 'manual');

  // buildImagePromptWithLocks eliminates hardcoded 窗侧天光 fallback
  const nightBuilt = buildImagePromptWithLocks({
    scene: '@古巷',
    characters: ['@林默'],
    timeOfDay: '深夜',
    atmosphere: '月光冷雾',
    camera: '中景固定',
    action: '林默站在石阶旁',
  });
  assert.doesNotMatch(nightBuilt.image_prompt, /窗侧天光/);
  assert.match(nightBuilt.image_prompt, /月光/);

  const bareBuilt = buildImagePromptWithLocks({
    scene: '@未知空间',
    characters: ['@林默'],
    camera: '中景',
    action: '林默站立',
  });
  assert.doesNotMatch(bareBuilt.image_prompt, /窗侧天光/);
});

test('r92-07 validateImagePromptLocks splits locksOk / contractsOk / allOk semantics and preserves video appearance hygiene', () => {
  // Locks clean (0 items), contracts missing -> locksOk=true, contractsOk=false, allOk=false, ok=true (legacy compat)
  const r1 = validateImagePromptLocks('最简画面描述', { characters: [], scene: null });
  assert.equal(r1.locksOk, true);
  assert.equal(r1.contractsOk, false);
  assert.equal(r1.allOk, false);
  assert.equal(r1.ok, true);

  // Locks missing, contracts satisfied -> locksOk=false, contractsOk=true, allOk=false, ok=false
  const r2 = validateImagePromptLocks(
    `${PROMPT_CONTRACTS.propScaleSecondary.text}\n${PROMPT_CONTRACTS.antiSplitScreen.text}`,
    {
      characters: [{ name: '林默', age: '28岁', appearance: '利落短发', outfit: '黑风衣' }],
      scene: null,
      propCount: 1,
      refCount: 2,
    },
  );
  assert.equal(r2.locksOk, false);
  assert.equal(r2.contractsOk, true);
  assert.equal(r2.allOk, false);
  assert.equal(r2.ok, false);

  // Both locks and contracts satisfied -> all true
  const composed = composeLockedImagePrompt(
    `${PROMPT_CONTRACTS.propScaleSecondary.text}\n${PROMPT_CONTRACTS.antiSplitScreen.text}\n林默持钥匙站立`,
    {
      characters: [{ name: '林默', age: '28岁', appearance: '利落短发', outfit: '黑风衣' }],
      scene: null,
      propCount: 1,
      refCount: 2,
    },
  );
  assert.equal(composed.validation.locksOk, true);
  assert.equal(composed.validation.contractsOk, true);
  assert.equal(composed.validation.allOk, true);
  assert.equal(composed.validation.ok, true);

  // Appearance words locked in image_prompt, NEVER injected into video_prompt body
  const dual = generateLongDualPrompts(
    {
      scene: '@天台走廊',
      characters: ['@林默'],
      shots: [
        { scene: '@天台走廊', characters: ['@林默'], camera: '中景缓推', action: '林默停步回头', dialogue: '等等。', durationSec: 4 },
        { scene: '@天台走廊', characters: ['@林默'], camera: '近景', action: '林默收起手电', dialogue: '', durationSec: 4 },
      ],
    },
    {
      characterCards: [
        {
          id: 'c1',
          type: 'character_card',
          title: '林默',
          data: { slotTag: '林默', age: '28岁', lockChecklist: { appearance: '高挺鼻梁左眉尾淡疤', outfit: '深灰长款风衣' } },
        },
      ],
    },
  );
  assert.match(dual.image_prompt, /高挺鼻梁左眉尾淡疤/);
  assert.doesNotMatch(dual.video_prompt, /高挺鼻梁左眉尾淡疤/);
});
