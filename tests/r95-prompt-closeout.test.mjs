import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
  ANTI_SPLIT_NEGATIVE_PROMPT,
  buildLastFramePrompt,
  buildPropSheetPromptDetailed,
  stripModernPropBoilerplate,
  stripUnlistedCharacterClauses,
  stripOrphanPositionClauses,
  stripSceneAppearanceFragments,
  sanitizeFramePrompt,
  formatPropScaleContract,
} from '../src/core/imagePromptLock.js';
import {
  buildImagePromptWithLocks,
  buildVideoPrompt,
  generateHuobaoDualPrompts,
} from '../src/core/huobaoPrompt.js';
import {
  inferPhotographyParams,
  batchInferShotPhotographyParams,
} from '../server/lightingPresets.mjs';
import {
  formatClipboardPrompt,
  dispatchBridgeJob,
  dispatchBridgeBatch,
} from '../server/webBridge.mjs';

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

function loadBrowserLightingRuntime({ fetchImpl } = {}) {
  const code = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-lighting-presets.js'), 'utf8');
  const storage = {};
  const loopbackBase = `http://${['127', '0', '0', '1'].join('.')}:8787`;
  const doc = {
    readyState: 'loading',
    addEventListener: () => {},
    getElementById: (id) => (id === 'sseBackendUrl' ? { value: loopbackBase } : null),
    createElement: () => ({ addEventListener: () => {}, appendChild: () => {}, querySelector: () => null, querySelectorAll: () => [] }),
  };
  const win = {
    document: doc,
    location: { protocol: 'http:', origin: loopbackBase },
  };
  const ctx = vm.createContext({
    window: win,
    document: doc,
    localStorage: {
      getItem: (k) => (k in storage ? storage[k] : null),
      setItem: (k, v) => { storage[k] = String(v); },
    },
    fetch: fetchImpl || undefined,
    URL,
    console,
    Math,
    Number,
    String,
    Array,
    Object,
    Date,
    Promise,
    JSON,
    RegExp,
    setTimeout: () => 0,
  });
  vm.runInContext(code, ctx, { filename: 'canvas/mvp-lighting-presets.js' });
  return win.ReelNodeLightingPresets;
}

test('C1: webBridge formatClipboardPrompt + dispatch + dispatch-batch attach ANTI_SPLIT_NEGATIVE_PROMPT (multi-ref only, deduped) and emit non-blocking warnings', () => {
  // Multi-ref non-sheet -> appends pure layout negative prompt line
  const multiClip = formatClipboardPrompt({
    providerLabel: 'Nano Banana 3',
    prompt: '雨夜走廊两人对峙',
    entityTags: ['@林默', '@顾沉'],
    cameraSpecs: '50mm',
  });
  assert.ok(multiClip.includes(`Negative prompt: ${ANTI_SPLIT_NEGATIVE_PROMPT}`));
  assert.doesNotMatch(ANTI_SPLIT_NEGATIVE_PROMPT, /\b(nsfw|nudity|violence|gore|blood)\b/i);

  // Deduplication: already contains ANTI_SPLIT_NEGATIVE_PROMPT -> not appended twice
  const alreadyHas = formatClipboardPrompt({
    providerLabel: 'Nano Banana 3',
    prompt: `雨夜走廊两人对峙\nNegative prompt: ${ANTI_SPLIT_NEGATIVE_PROMPT}`,
    entityTags: ['@林默', '@顾沉'],
  });
  const count = alreadyHas.toLowerCase().split(ANTI_SPLIT_NEGATIVE_PROMPT.toLowerCase()).length - 1;
  assert.equal(count, 1);

  // Single ref -> does NOT append
  const singleClip = formatClipboardPrompt({
    providerLabel: 'Nano Banana 3',
    prompt: '林默单人特写',
    entityTags: ['@林默'],
  });
  assert.equal(singleClip.includes('Negative prompt:'), false);

  // Grid sheet -> does NOT append even with multiple refs
  const sheetClip = formatClipboardPrompt({
    providerLabel: 'Nano Banana 3',
    prompt: '角色四视图设定表',
    entityTags: ['@林默', '@顾沉'],
    isGridSheet: true,
  });
  assert.equal(sheetClip.includes('Negative prompt:'), false);

  // Dispatch & dispatch-batch surface non-blocking contract warnings
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r95-wb-'));
  try {
    const dispMulti = dispatchBridgeJob(tmpDir, 'proj_c1', {
      nodeId: 'n1',
      providerId: 'nano-banana-3-web',
      prompt: '雨夜走廊两人对峙，没有契约句',
      entityTags: ['@林默', '@顾沉'],
      references: ['ref1.png', 'ref2.png'],
    });
    assert.equal(dispMulti.ok, true);
    assert.equal(dispMulti.negativePromptApplied, true);
    assert.ok(dispMulti.clipboardText.includes(`Negative prompt: ${ANTI_SPLIT_NEGATIVE_PROMPT}`));
    assert.ok(dispMulti.job.prompt.includes(`Negative prompt: ${ANTI_SPLIT_NEGATIVE_PROMPT}`));
    assert.ok(Array.isArray(dispMulti.warnings) && dispMulti.warnings.length > 0);
    assert.ok(dispMulti.warnings.some((w) => w.code === 'contract_missing_anti_split_screen'));
    assert.ok(dispMulti.job.warnings.some((w) => w.code === 'contract_missing_anti_split_screen'));

    const dispSingle = dispatchBridgeJob(tmpDir, 'proj_c1', {
      nodeId: 'n2',
      providerId: 'nano-banana-3-web',
      prompt: '单人立像',
      entityTags: ['@林默'],
    });
    assert.equal(dispSingle.ok, true);
    assert.equal(dispSingle.negativePromptApplied, false);
    // 画风负向进负向通道（单参考也带），但 anti-split 负向不带
    assert.equal(dispSingle.clipboardText.includes('Negative prompt:'), true);
    assert.equal(dispSingle.clipboardText.includes(ANTI_SPLIT_NEGATIVE_PROMPT), false);

    const batch = dispatchBridgeBatch(tmpDir, 'proj_c1', [
      {
        nodeId: 'b1',
        providerId: 'nano-banana-3-web',
        prompt: '古装大殿，24英寸平放于茶几上',
        entityTags: ['@林默', '@顾沉'],
        era: 'ancient',
      },
      {
        nodeId: 'b2',
        providerId: 'nano-banana-3-web',
        prompt: '角色设定表',
        entityTags: ['@林默', '@顾沉'],
        isGridSheet: true,
      },
    ]);
    assert.equal(batch.ok, true);
    assert.equal(batch.dispatchedCount, 2);
    assert.equal(batch.results[0].negativePromptApplied, true);
    assert.equal(batch.results[1].negativePromptApplied, false);
    assert.ok(batch.warnings.some((w) => w.code === 'modern_prop_boilerplate'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('C2 & C3: browser mvp-huobao-prompt keeps shot fields, builds [[PROP_LOCK]], uses era-adaptive prop scale, validates contracts, exports API, and fixes emptyTail + dialogue split', () => {
  const ui = loadBrowserHuobaoRuntime();

  // Required exports
  for (const fn of [
    'validatePromptContracts',
    'normalizeMovementType',
    'buildLastFramePrompt',
    'buildPropSheetPrompt',
    'buildPropSheetPromptDetailed',
    'inferPhotographyParams',
    'formatPropScaleContract',
    'detectEraFromText',
    'detectModernPropBoilerplate',
    'resolvePropLock',
  ]) {
    assert.equal(typeof ui[fn], 'function', `Missing browser export: ${fn}`);
  }

  // Shot normalization preserves props / movement / endFrameCamera / cameraEvolution,
  // emits [[PROP_LOCK]], uses era-adaptive ancient phrasing, and attaches contractValidation.
  const ancientRes = ui.generateDualPrompts({
    scene: '@青云大殿',
    characters: '@贺平生',
    era: 'ancient',
    shots: [
      {
        scene: '@青云大殿',
        camera: '中景',
        movement: 'push',
        endFrameCamera: '近景落点',
        cameraEvolution: '镜头由中景平滑推进至近景落点',
        action: '贺平生双手捧起破陶盆',
        dialogue: '这是一句没有标点的长台词用来测试不会腰斩',
        atmosphere: '烛火摇曳',
        props: [{ name: '破陶盆', material: '陶', color: '黑', size: '碗口大' }],
        durationSec: 6,
      },
      {
        scene: '@青云大殿',
        camera: '近景',
        action: '贺平生低头看陶盆',
        dialogue: '',
        atmosphere: '烛火摇曳',
        durationSec: 6,
      },
    ],
  });

  // [[PROP_LOCK]] injected
  assert.match(ancientRes.image_prompt, /\[\[PROP_LOCK:\s*破陶盆/);
  // Era-adaptive ancient scale contract (not static fallback)
  assert.match(ancientRes.image_prompt, /案几|书卷|掌心/);
  assert.match(ancientRes.image_prompt, /破陶盆/);
  // Camera evolution propagated from shot fields
  assert.match(ancientRes.video_prompt, /镜头由中景平滑推进至近景落点/);
  // Contract validation attached
  assert.ok(ancientRes.contractValidation);
  assert.equal(ancientRes.contractValidation.ok, true);
  // Inferred lighting used instead of hardcoded fallback
  assert.doesNotMatch(ancientRes.image_prompt, /自然主光与轮廓光，画面清晰稳定/);
  assert.match(ancientRes.image_prompt, /火光/);

  // C3: emptyTail guard advances beat & emits concrete soundscape instead of literal "无对白" or "延续动作与表情收束"
  const joinedSegs = ancientRes.segments.map((s) => s.text).join('\n');
  assert.doesNotMatch(joinedSegs, /延续动作与表情收束/);
  assert.doesNotMatch(joinedSegs, /\| 无对白 \|/);
  assert.match(joinedSegs, /声景：/);
  // Single unpunctuated dialogue clause is kept whole in the first sub-beat (never hard-sliced)
  assert.ok(ancientRes.segments[0].text.includes('这是一句没有标点的长台词用来测试不会腰斩'));
  assert.ok(!ancientRes.segments[1].text.includes('长台词用来'));

  // Modal UI contains minimal contract controls
  const src = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-huobao-prompt.js'), 'utf8');
  for (const id of ['hbMetaEra', 'hbMetaProps', 'hbMetaMovement', 'hbMetaGridSheet', 'hbMetaIsStatic', 'hbContractBadge']) {
    assert.ok(src.includes(id), `Missing modal control #${id}`);
  }
});

test('C4: buildLastFramePrompt reads opts.props and passes propNames to getPromptContractLines', () => {
  const res = buildLastFramePrompt(
    {
      scene: '@宗门大殿',
      characters: ['@贺平生'],
      camera: '中景缓推',
      durationSec: 5,
      action: '贺平生停步凝视玉佩',
      era: 'ancient',
    },
    {
      props: [{ name: '玄铁玉佩', material: '玉', color: '青黑', size: '寸许' }],
    },
  );
  assert.deepEqual(res.propNames, ['玄铁玉佩']);
  assert.match(res.prompt, /道具真实比例铁律（玄铁玉佩）/);
  assert.match(res.prompt, /案几|书卷|掌心/);
});

test('C5: inferPhotographyParams fully consumed (lighting_style, depth_of_field, movement) without overwriting manual values; server & browser batch-infer work', async () => {
  // Server re-export & batchInfer helper
  assert.equal(typeof inferPhotographyParams, 'function');
  const batchRes = batchInferShotPhotographyParams([
    { shotId: 's1', atmosphere: '霓虹雨夜', shot_type: '特写', camera: '缓推' },
    { shotId: 's2', lighting_style: '手填顶光', depth_of_field: '手填 f/8', movement: 'pull', atmosphere: '霓虹雨夜', shot_type: '大特写', camera: '急推' },
  ], { overwrite: false });
  assert.equal(batchRes.ok, true);
  assert.equal(batchRes.results[0].movement, 'push');
  assert.match(batchRes.results[0].depth_of_field, /浅景深/);
  assert.equal(batchRes.results[1].lighting_style, '手填顶光');
  assert.equal(batchRes.results[1].depth_of_field, '手填 f/8');
  assert.equal(batchRes.results[1].movement, 'pull');

  // image_prompt consumes depth_of_field in composition line
  const img = buildImagePromptWithLocks({
    scene: '@雨夜巷口',
    characters: ['@林默'],
    atmosphere: '霓虹雨夜',
    shot_type: '大特写',
    camera: '极特写镜头',
    action: '林默凝视信封',
  });
  assert.match(img.image_prompt, /构图景别：.*极浅景深/);
  assert.match(img.image_prompt, /光影影调：.*霓虹/);

  // Manual depth_of_field & movement strictly win over inferred values
  const imgManual = buildImagePromptWithLocks({
    scene: '@雨夜巷口',
    characters: ['@林默'],
    atmosphere: '霓虹雨夜',
    shot_type: '大特写',
    depth_of_field: '手填景深 f/5.6',
    camera: '中景',
    movement: 'static',
    action: '镜头急推林默',
  });
  assert.match(imgManual.image_prompt, /手填景深 f\/5\.6/);
  assert.doesNotMatch(imgManual.image_prompt, /极浅景深/);

  // buildVideoPrompt consumes inferred movement (from action), and manual movement='static' overrides
  const vidInferred = buildVideoPrompt({
    scene: '@雨夜巷口',
    characters: ['@林默'],
    shots: [{ scene: '@雨夜巷口', characters: ['@林默'], camera: '中景', action: '林默回头', durationSec: 4, movement: 'static' }],
  });
  assert.doesNotMatch(vidInferred, /首帧→尾帧运镜演化/);

  const vidPush = buildVideoPrompt({
    scene: '@雨夜巷口',
    characters: ['@林默'],
    shots: [{ scene: '@雨夜巷口', characters: ['@林默'], camera: '中景', action: '镜头缓推向林默', durationSec: 4 }],
  });
  assert.match(vidPush, /首帧→尾帧运镜演化/);

  // Browser mvp-lighting-presets batchInfer hits POST /api/lighting-presets/batch-infer and backfills state
  let calledUrl = '';
  const lpUi = loadBrowserLightingRuntime({
    fetchImpl: async (url, init) => {
      calledUrl = url;
      assert.equal(init.method, 'POST');
      return {
        ok: true,
        json: async () => ({
          ok: true,
          results: [{ shotId: 'shot_01', lighting_style: '霓虹冷暖', depth_of_field: '浅景深', movement: 'push' }],
        }),
      };
    },
  });
  const uiBatch = await lpUi.batchInfer();
  assert.equal(calledUrl, `http://${['127', '0', '0', '1'].join('.')}:8787/api/lighting-presets/batch-infer`);
  assert.equal(uiBatch.mode, 'server');
  assert.equal(lpUi.getState().shotsMap.shot_01.lighting_style, '霓虹冷暖');
  assert.equal(lpUi.getState().shotsMap.shot_01.depth_of_field, '浅景深');
  assert.equal(lpUi.getState().shotsMap.shot_01.movement, 'push');
});

test('C6: buildPropSheetPromptDetailed supports background options (default neutral light gray), aliases/orgNames/dialogue stripping, and baseline isolation without lists', () => {
  // Default neutral light gray + aliases/orgNames/quoted dialogue stripping
  const detailed = buildPropSheetPromptDetailed(
    {
      name: '阿默的透明玻璃瓶',
      material: '玻璃',
      color: '透明',
      size: '掌心高',
      description: '来自黑风寨，瓶身刻着“不准碰我”字样',
    },
    {
      aliases: ['阿默'],
      orgNames: ['黑风寨'],
    },
  );
  assert.equal(detailed.background, 'neutral_light_gray');
  assert.match(detailed.prompt, /中性浅灰/);
  assert.doesNotMatch(detailed.prompt, /阿默|黑风寨|不准碰我/);
  assert.ok(detailed.warnings.some((w) => w.code === 'PROP_SHEET_PROPER_NOUN_STRIPPED' && w.category === 'alias'));
  assert.ok(detailed.warnings.some((w) => w.code === 'PROP_SHEET_PROPER_NOUN_STRIPPED' && w.category === 'org'));
  assert.ok(detailed.warnings.some((w) => w.code === 'PROP_SHEET_DIALOGUE_STRIPPED'));

  // Explicit dark gray background option
  const darkRes = buildPropSheetPromptDetailed({ name: '白玉佩', material: '玉', color: '洁白', size: '寸许' }, { background: 'dark_gray', characterNames: ['林默'] });
  assert.equal(darkRes.background, 'dark_gray');
  assert.match(darkRes.prompt, /中性深灰/);

  // Explicit white background on transparent/white prop triggers contrast risk warning
  const whiteRisk = buildPropSheetPromptDetailed({ name: '白玉佩', material: '白玉', color: '纯白', size: '寸许' }, { background: 'white', characterNames: ['林默'] });
  assert.equal(whiteRisk.background, 'white');
  assert.ok(whiteRisk.warnings.some((w) => w.code === 'PROP_SHEET_WHITE_BG_CONTRAST_RISK'));

  // NO name lists passed -> NOT zero-isolation: strips quoted dialogue, warns possible person name & NO_ISOLATION_LIST
  const noList = buildPropSheetPromptDetailed({
    name: '林默的令牌',
    material: '铁',
    color: '黑',
    size: '巴掌大',
    description: '掌门说道：“把东西交出来！”',
  });
  assert.equal(noList.baselineIsolationOnly, true);
  assert.doesNotMatch(noList.prompt, /把东西交出来/);
  assert.ok(noList.warnings.some((w) => w.code === 'PROP_SHEET_NO_ISOLATION_LIST'));
  assert.ok(noList.warnings.some((w) => w.code === 'PROP_SHEET_DIALOGUE_STRIPPED'));
  assert.ok(noList.warnings.some((w) => w.code === 'PROP_SHEET_POSSIBLE_PROPER_NOUN'));
});

test('C7: frame prompt sanitizer suite cleans all 4 categories with hit reports, preserves [[CHAR_LOCK]] verbatim, and runs inside huobaoPrompt pipeline', () => {
  const dirty = [
    '[首帧静态画面 / image_prompt]',
    '[[CHAR_LOCK: 林默 | 年龄:28岁 | 外观:高挺鼻梁，左眉尾淡疤，利落短发 | 服装:黑袍 | fp=12345678]]',
    '场景锚点：@青云大殿（高挺鼻梁，利落短发，身穿黑袍）',
    '出场人物：@林默',
    '首帧画面：顾沉冷笑一声，左侧站着，65英寸平放于茶几上，旁边放着遥控器，林默抬眼看门。',
  ].join('\n');

  const res = sanitizeFramePrompt(dirty, {
    era: 'ancient',
    knownCharacters: ['林默', '顾沉'],
    listedCharacters: ['林默'],
  });

  // All 4 sanitizers hit and reported
  assert.ok(res.totalHits >= 4);
  assert.ok(res.report.modernPropBoilerplate.removed.length >= 1);
  assert.ok(res.report.unlistedCharacter.removed.length >= 1);
  assert.ok(res.report.orphanPosition.removed.length >= 1);
  assert.ok(res.report.sceneAppearance.removed.length >= 1);

  // Dirty fragments cleaned from body / scene line
  assert.doesNotMatch(res.text, /遥控器|茶几上|顾沉冷笑|左侧站着/);
  assert.match(res.text, /林默抬眼看门/);
  const sceneLine = res.text.split('\n').find((l) => l.startsWith('场景锚点：'));
  assert.doesNotMatch(sceneLine, /高挺鼻梁|利落短发|身穿黑袍/);

  // [[CHAR_LOCK]] preserved 100% verbatim!
  assert.ok(res.text.includes('[[CHAR_LOCK: 林默 | 年龄:28岁 | 外观:高挺鼻梁，左眉尾淡疤，利落短发 | 服装:黑袍 | fp=12345678]]'));

  // Individual exported helpers work directly
  assert.ok(stripModernPropBoilerplate('遥控器放在茶几上').removed.length >= 1);
  assert.ok(stripUnlistedCharacterClauses('张三冷笑，李四抬头。', { knownCharacters: ['张三', '李四'], listedCharacters: ['李四'] }).removed.length === 1);
  assert.ok(stripOrphanPositionClauses('左侧站着，林默看门。').removed.length === 1);
  assert.ok(stripSceneAppearanceFragments('场景描述：古老客栈，高挺鼻梁，利落短发').removed.length >= 1);

  // Real call inside huobaoPrompt.generateHuobaoDualPrompts / buildImagePromptWithLocks
  const dual = generateHuobaoDualPrompts(
    {
      scene: '@青云大殿',
      characters: ['@林默'],
      era: 'ancient',
      shots: [
        {
          scene: '@青云大殿',
          characters: ['@林默'],
          camera: '中景缓推',
          action: '顾沉冷笑，左侧站着，24英寸平放于茶几上，林默推开木门',
          durationSec: 4,
        },
        {
          scene: '@青云大殿',
          characters: ['@林默'],
          camera: '近景',
          action: '林默凝视桌面',
          durationSec: 4,
        },
      ],
    },
    {
      characterCards: [
        { id: 'c1', type: 'character_card', title: '林默', data: { slotTag: '林默', age: '28岁', lockChecklist: { appearance: '高挺鼻梁左眉尾淡疤', outfit: '黑袍' } } },
        { id: 'c2', type: 'character_card', title: '顾沉', data: { slotTag: '顾沉', age: '31岁', lockChecklist: { appearance: '偏分黑发', outfit: '青衫' } } },
      ],
    },
  );
  assert.ok(dual.sanitizeReport);
  assert.ok(dual.sanitizeReport.totalHits >= 2);
  assert.doesNotMatch(dual.image_prompt, /顾沉冷笑|茶几上|左侧站着/);
  assert.match(dual.image_prompt, /高挺鼻梁左眉尾淡疤/); // inside [[CHAR_LOCK]] untouched!
  assert.match(dual.image_prompt, /林默推开木门/);
  assert.ok(dual.warnings.some((w) => w.code.startsWith('sanitizer_')));
});
