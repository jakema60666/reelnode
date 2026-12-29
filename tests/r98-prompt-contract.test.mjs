import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

import {
  stripModernPropBoilerplate,
  stripSceneAppearanceFragments,
  validatePromptContracts,
  sanitizeFramePrompt,
} from '../src/core/imagePromptLock.js';
import {
  buildImagePromptWithLocks,
  buildVideoPrompt,
  generateHuobaoDualPrompts,
} from '../src/core/huobaoPrompt.js';
import { ANTI_SPLIT_NEGATIVE_PROMPT } from '../src/core/protocolPromptCompiler.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.');

const LIGHTING_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-lighting-presets.js'), 'utf-8');
const HUOBAO_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-huobao-prompt.js'), 'utf-8');
const REF_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-reference.js'), 'utf-8');

function createStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(String(k)); },
    _map: map,
  };
}

function makeMiniEl(tag = 'div', attrs = {}) {
  const listeners = new Map();
  const children = [];
  const el = {
    tagName: String(tag).toUpperCase(),
    id: attrs.id || '',
    type: attrs.type || '',
    value: attrs.value || '',
    checked: Boolean(attrs.checked),
    dataset: { ...(attrs.dataset || {}) },
    style: {},
    className: attrs.className || '',
    classList: {
      _set: new Set(String(attrs.className || '').split(/\s+/).filter(Boolean)),
      add(...cs) { cs.forEach((c) => this._set.add(c)); },
      remove(...cs) { cs.forEach((c) => this._set.delete(c)); },
      contains(c) { return this._set.has(c); },
    },
    innerHTML: '',
    textContent: '',
    children,
    parentNode: null,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(ev) {
      const e = ev || { type: 'click', target: el };
      if (!e.target) e.target = el;
      const list = listeners.get(e.type) || [];
      list.forEach((fn) => fn(e));
    },
    click() { this.dispatchEvent({ type: 'click', target: el }); },
    appendChild(child) {
      child.parentNode = el;
      children.push(child);
      return child;
    },
    prepend(child) {
      child.parentNode = el;
      children.unshift(child);
      return child;
    },
    querySelector(sel) {
      if (sel === '#inspMarkStale') return findById(el, 'inspMarkStale');
      if (sel === '#inspVoiceSampleUrl') return findById(el, 'inspVoiceSampleUrl');
      if (sel === '#inspDispatchBridge') return findById(el, 'inspDispatchBridge');
      if (sel.startsWith('#')) return findById(el, sel.slice(1));
      if (sel === '.media-box') return el._mediaBox || (el._mediaBox = makeMiniEl('div'));
      if (sel === '[data-k=locked]') return el._lockedEl || (el._lockedEl = makeMiniEl('input', { type: 'checkbox' }));
      if (sel === '[data-act=link-shot]') return el._linkEl || (el._linkEl = makeMiniEl('button'));
      if (sel === '[data-k=lockNotes]') return makeMiniEl('input');
      if (sel === '[data-act="copy-prop-prompt"]') return makeMiniEl('button');
      if (sel === '[data-voice="dubbingInstruction"]') return makeMiniEl('input');
      if (sel === '[data-act=save-lib]') return makeMiniEl('button');
      return null;
    },
    querySelectorAll() { return []; },
    getAttribute(k) { return attrs[k] || null; },
  };
  return el;
}

function findById(root, id) {
  if (!root) return null;
  if (root._byId && root._byId[id]) return root._byId[id];
  for (const ch of root.children || []) {
    if (ch.id === id) return ch;
    const hit = findById(ch, id);
    if (hit) return hit;
  }
  return null;
}

function makeCanvasSandbox({ loadRef = false, loadHuobao = false, loadLighting = false, customFetch = null } = {}) {
  const storage = createStorage();
  const toasts = [];
  const logs = [];
  let canvasSaveCalls = 0;
  let renderNodesCalls = 0;
  let updateNodePatchCalls = [];
  let rerenderSingleNodeCalls = [];
  const elements = new Map();

  const document = {
    readyState: 'complete',
    body: makeMiniEl('body'),
    getElementById(id) { return elements.get(id) || null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement(tag) { return makeMiniEl(tag); },
    addEventListener() {},
  };

  const sandbox = {
    console,
    Date,
    Math,
    JSON,
    URL,
    RegExp,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Set,
    Map,
    Promise,
    Error,
    parseInt,
    parseFloat,
    isFinite,
    encodeURIComponent,
    decodeURIComponent,
    setTimeout: () => 0,
    clearTimeout: () => {},
    localStorage: storage,
    document,
    navigator: {},
    location: { protocol: 'http:', host: `${LOOPBACK_IPV4}:8787`, origin: `http://${LOOPBACK_IPV4}:8787` },
    innerWidth: 1280,
    NODE_META: {},
    mediaCache: {},
    state: { projectId: 'proj_test', nodes: [], edges: [] },
    saveLocal() { canvasSaveCalls += 1; },
    renderNodes() { renderNodesCalls += 1; },
    renderAll() {},
    renderInspector() {},
    updateNodePatch(id) { updateNodePatchCalls.push(id); return true; },
    rerenderSingleNode(id) { rerenderSingleNodeCalls.push(id); return true; },
    toast(msg) { toasts.push(String(msg)); },
    logActivity(msg, level) { logs.push({ msg: String(msg), level: level || 'info' }); },
    escapeHtml(s) {
      return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    },
    escapeAttr(s) {
      return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    },
    copyText() {},
    generateDemoFrame(seed, label) { return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(label || seed || '')}`; },
    fetch: customFetch || globalThis.fetch,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  if (loadRef) vm.runInContext(REF_SRC, sandbox, { filename: 'mvp-reference.js' });
  if (loadHuobao) vm.runInContext(HUOBAO_SRC, sandbox, { filename: 'mvp-huobao-prompt.js' });
  if (loadLighting) vm.runInContext(LIGHTING_SRC, sandbox, { filename: 'mvp-lighting-presets.js' });

  return {
    sandbox,
    storage,
    toasts,
    logs,
    elements,
    getCanvasSaveCalls: () => canvasSaveCalls,
    getRenderNodesCalls: () => renderNodesCalls,
    getUpdateNodePatchCalls: () => updateNodePatchCalls,
    getRerenderSingleNodeCalls: () => rerenderSingleNodeCalls,
  };
}

test('P1-1: lighting getShotCatalog forwards shot fields and applyBatchInferResults backfills new & legacy shapes and calls saveLocal', () => {
  const ctx = makeCanvasSandbox({ loadLighting: true });
  const { sandbox, storage } = ctx;

  sandbox.state.nodes = [
    {
      id: 'shot_a',
      type: 'script',
      title: 'S01 · 雨夜巷口',
      data: {
        description: '主角停步回望',
        atmosphere: '雨夜霓虹',
        shotType: '特写',
        camera: '慢推近景',
        movement: '',
      },
    },
    {
      id: 'shot_b',
      type: 'script',
      title: 'S02 · 黎明走廊',
      data: { description: '全景建立镜头' },
    },
  ];

  const catalog = sandbox.ReelNodeLightingPresets.getShotCatalog();
  const shotA = catalog.find((s) => s.shotId === 'shot_a');
  assert.ok(shotA);
  assert.equal(shotA.atmosphere, '雨夜霓虹');
  assert.equal(shotA.shotType, '特写');
  assert.equal(shotA.camera, '慢推近景');
  assert.equal(shotA.movement, '');

  // Real backend shape from server/lightingPresets.mjs batchInferShotPhotographyParams
  const updated1 = sandbox.ReelNodeLightingPresets.applyBatchInferResults([
    {
      shotId: 'shot_a',
      lighting_style: '霓虹赛博双色光，冷青与洋红反光交错',
      depth_of_field: '浅景深（f/2.0-f/2.8，主体清晰背景柔化）',
      movement: 'push',
      inferred: { lighting_style: true, depth_of_field: true, movement: true },
      sources: { lighting_style: 'inferred', depth_of_field: 'inferred', movement: 'inferred' },
      matchedRules: { lighting_style: 'neon_duotone', depth_of_field: 'shallow', movement: 'push' },
    },
  ]);
  assert.equal(updated1, 1);
  assert.equal(sandbox.state.nodes[0].data.lighting_style, '霓虹赛博双色光，冷青与洋红反光交错');
  assert.equal(sandbox.state.nodes[0].data.depth_of_field, '浅景深（f/2.0-f/2.8，主体清晰背景柔化）');
  assert.equal(sandbox.state.nodes[0].data.movement, 'push');
  assert.ok(ctx.getCanvasSaveCalls() >= 1, 'canvas window.saveLocal must be called');
  assert.ok(storage.getItem('reelnode_lighting_presets_v1'), 'lighting localStorage must be persisted');

  // Re-applying identical data must not falsely inflate updatedCount
  const updatedRepeat = sandbox.ReelNodeLightingPresets.applyBatchInferResults([
    {
      shotId: 'shot_a',
      lighting_style: '霓虹赛博双色光，冷青与洋红反光交错',
      depth_of_field: '浅景深（f/2.0-f/2.8，主体清晰背景柔化）',
      movement: 'push',
    },
  ]);
  assert.equal(updatedRepeat, 0);

  // Legacy shape compatibility ({ index, photographyParams, shot })
  const updatedLegacy = sandbox.ReelNodeLightingPresets.applyBatchInferResults([
    {
      index: 1,
      shot: { shotId: 'shot_b' },
      photographyParams: {
        lighting_style: '清晨破晓低角度柔逆光，冷暖过渡通透',
        depth_of_field: '深景深（f/8.0-f/11，前中后景通透）',
        movement: 'static',
      },
    },
  ]);
  assert.equal(updatedLegacy, 1);
  assert.equal(sandbox.state.nodes[1].data.lighting_style, '清晨破晓低角度柔逆光，冷暖过渡通透');
  assert.equal(sandbox.state.nodes[1].data.movement, 'static');
});

test('P1-2: mvp-reference delegates prop white-model prompt to Huobao, sanitizes cachedImg/voiceSampleUrl, avoids full renderNodes, and guards loopback sync', async () => {
  let fetchCalled = false;
  const ctx = makeCanvasSandbox({
    loadRef: true,
    loadHuobao: true,
    customFetch: async () => { fetchCalled = true; return { ok: true, json: async () => ({ ok: true }) }; },
  });
  const { sandbox } = ctx;

  // White-model delegates to window.ReelNodeHuobaoPrompt.buildPropSheetPromptDetailed
  const origBuild = sandbox.ReelNodeHuobaoPrompt.buildPropSheetPromptDetailed;
  let delegatedCalls = 0;
  sandbox.ReelNodeHuobaoPrompt.buildPropSheetPromptDetailed = function (prop, opts) {
    delegatedCalls += 1;
    return origBuild(prop, opts);
  };

  const propNode = {
    id: 'p1',
    type: 'prop_card',
    title: '林默的白玉佩',
    data: {
      slotTag: '玉佩',
      locked: true,
      background: 'white',
      imageUrl: 'javascript:alert(1)" onerror="alert(2)',
      aliases: ['小默'],
      lockChecklist: { material: '白玉', color: '乳白', size: '5x4cm', wear: '全新' },
      lockNotes: '林默喊“快拿来”时交给小默的吊坠',
    },
  };
  sandbox.state.nodes = [
    { id: 'c1', type: 'character_card', title: '林默 · 角色卡', data: { slotTag: '林默', lockChecklist: {} } },
    propNode,
  ];

  const propBody = makeMiniEl('div');
  sandbox.buildPropCardBody(propBody, propNode);
  assert.ok(delegatedCalls >= 1, 'buildPropCardBody must delegate to ReelNodeHuobaoPrompt.buildPropSheetPromptDetailed');
  assert.ok(!/javascript:/i.test(propBody.innerHTML), 'javascript: URL must be rejected in img src');
  assert.ok(!/onerror=/i.test(propBody.innerHTML), 'attribute breakout onerror= must be escaped/rejected');
  assert.match(propBody.innerHTML, /data:image\/svg\+xml/i, 'rejected imageUrl must fall back to safe built-in SVG data URI');

  const compiled = sandbox.buildPropSheetPrompt(propNode);
  assert.equal(compiled.background, 'white');
  assert.ok(compiled.lock && compiled.lock.lockHash, 'lockHash must be present');
  assert.ok(compiled.warnings.some((w) => w.code === 'PROP_SHEET_WHITE_BG_CONTRAST_RISK'));
  assert.ok(compiled.warnings.some((w) => w.code === 'PROP_SHEET_DIALOGUE_STRIPPED'));
  assert.ok(!compiled.prompt.includes('快拿来'), 'quoted dialogue must be stripped');
  assert.ok(!compiled.prompt.includes('小默'), 'alias must be stripped');

  // Default background is neutral_light_gray + no isolation list warning
  const soloNode = { id: 'p_solo', type: 'prop_card', title: '铜镜', data: { lockChecklist: { material: '青铜', color: '古铜', size: '12cm' } } };
  sandbox.state.nodes = [soloNode];
  const soloCompiled = sandbox.buildPropSheetPrompt(soloNode);
  assert.equal(soloCompiled.background, 'neutral_light_gray');
  assert.match(soloCompiled.prompt, /中性浅灰/);
  assert.ok(soloCompiled.warnings.some((w) => w.code === 'PROP_SHEET_NO_ISOLATION_LIST'));

  // voiceSampleUrl protocol whitelist on character card & ordered refs
  const charNode = {
    id: 'c_bad',
    type: 'character_card',
    title: '反派',
    data: {
      slotTag: '反派',
      imageUrl: 'data:text/html,<script>alert(1)</script>',
      voiceSampleUrl: 'javascript:alert(9)',
      lockChecklist: {},
    },
  };
  const charBody = makeMiniEl('div');
  sandbox.buildCharacterCardBody(charBody, charNode);
  assert.ok(!/javascript:/i.test(charBody.innerHTML), 'javascript: voiceSampleUrl must not render in <audio>');
  assert.ok(!/data:text\/html/i.test(charBody.innerHTML), 'data:text/html imageUrl must not render in <img>');

  const charGood = {
    id: 'c_good',
    type: 'character_card',
    title: '女主',
    data: { slotTag: '女主', voiceSampleUrl: 'https://example.com/voice.mp3', lockChecklist: {} },
  };
  const charGoodBody = makeMiniEl('div');
  sandbox.buildCharacterCardBody(charGoodBody, charGood);
  assert.match(charGoodBody.innerHTML, /<audio[^>]+src="https:\/\/example\.com\/voice\.mp3"/);

  // syncReferenceNodesToBackend blocks non-loopback via inline guard
  ctx.elements.set('sseBackendUrl', { value: 'https://evil.example.com' });
  const syncRes = await sandbox.syncReferenceNodesToBackend('c_good');
  assert.equal(syncRes.ok, false);
  assert.equal(syncRes.error, 'BLOCKED_NON_LOOPBACK_BACKEND');
  assert.equal(fetchCalled, false, 'non-loopback backend URL must never trigger fetch');

  // syncReferenceNodesToBackend prefers window.getSafeLocalBackendBase if exported
  let guardSaw = '';
  sandbox.getSafeLocalBackendBase = (u) => { guardSaw = u; return null; };
  ctx.elements.set('sseBackendUrl', { value: `http://${LOOPBACK_IPV4}:8787` });
  const syncGuarded = await sandbox.syncReferenceNodesToBackend('c_good');
  assert.equal(guardSaw.rawBase, `http://${LOOPBACK_IPV4}:8787`);
  assert.equal(guardSaw.silent, true);
  assert.equal(syncGuarded.ok, false);
  assert.equal(fetchCalled, false);

  // inspMarkStale uses single-node patch instead of full renderNodes
  const scriptNode = { id: 's1', type: 'script', title: 'S1', data: {} };
  sandbox.state.nodes = [charGood, scriptNode];
  sandbox.state.edges = [{ id: 'e1', from: 'c_good', to: 's1' }];
  sandbox.updateNodePatch = undefined;
  const inspBody = makeMiniEl('div');
  const markBtn = makeMiniEl('button', { id: 'inspMarkStale' });
  const origCreate = sandbox.document.createElement;
  sandbox.document.createElement = (tag) => {
    const el = origCreate(tag);
    el._byId = {
      inspRefLock: makeMiniEl('input', { id: 'inspRefLock', type: 'checkbox' }),
      inspSlotTag: makeMiniEl('input', { id: 'inspSlotTag' }),
      inspMarkStale: markBtn,
      inspSyncBackend: makeMiniEl('button', { id: 'inspSyncBackend' }),
    };
    return el;
  };
  sandbox.renderReferenceInspectorSection(inspBody, charGood);
  markBtn.click();
  assert.equal(ctx.getRenderNodesCalls(), 0, 'inspMarkStale must not trigger unconditional full renderNodes');
  assert.deepEqual(ctx.getRerenderSingleNodeCalls(), ['s1']);
});

test('P1-3: resolvePropLock reads prop_card.data.lockChecklist, generateDualPrompts merges block.props + shot.props and strips modern boilerplate', () => {
  const ctx = makeCanvasSandbox({ loadHuobao: true });
  const { sandbox } = ctx;

  sandbox.state.nodes = [
    {
      id: 'prop_jade',
      type: 'prop_card',
      title: '玉佩 · 道具卡',
      data: {
        slotTag: '玉佩',
        lockChecklist: {
          material: '和田青白玉',
          color: '温润青白',
          size: '6×4×0.6cm',
          wear: '边缘微磨',
        },
      },
    },
  ];

  const lock = sandbox.ReelNodeHuobaoPrompt.resolvePropLock('玉佩');
  assert.equal(lock.material, '和田青白玉');
  assert.equal(lock.color, '温润青白');
  assert.equal(lock.size, '6×4×0.6cm');
  assert.equal(lock.wear, '边缘微磨');
  assert.equal(lock.complete, true);
  assert.ok(!lock.block.includes('待填'), 'PROP_LOCK must not degrade lockChecklist fields to 待填');

  const dual = sandbox.ReelNodeHuobaoPrompt.generateDualPrompts({
    scene: '@古风大殿',
    characters: '@林默',
    era: 'ancient',
    props: '玉佩',
    shots: [
      {
        scene: '@古风大殿',
        camera: '中景缓推',
        action: '林默站在案几旁，手中拿着折扇，桌上放着遥控器与液晶电视',
        props: '折扇',
        dialogue: '',
        atmosphere: '烛光摇曳',
        durationSec: 5,
      },
    ],
  });

  assert.match(dual.image_prompt, /玉佩/, 'block.props must be preserved in image_prompt');
  assert.match(dual.image_prompt, /折扇/, 'shot.props must be merged (not shadowed) in image_prompt');
  assert.match(dual.video_prompt, /玉佩/, 'block.props must be preserved in video_prompt');
  assert.match(dual.video_prompt, /折扇/, 'shot.props must be merged (not shadowed) in video_prompt');
  assert.ok(!dual.video_prompt.includes('遥控器'), 'modern prop boilerplate must be stripped in ancient generateDualPrompts video_prompt');
  assert.ok(!dual.video_prompt.includes('液晶电视'), 'modern prop boilerplate must be stripped in ancient generateDualPrompts video_prompt');
});

test('P1-4: sanitizers preserve newlines, do not strip appearance on non-scene lines, ignore placeholder 角色, and run on buildVideoPrompt & browser', () => {
  // 1) stripModernPropBoilerplate preserves line breaks
  const multi = '第一行：古装长袍\n\n第二行：遥控器放于桌上\n第三行：烛火通明';
  const stripped = stripModernPropBoilerplate(multi);
  assert.ok(stripped.text.includes('\n\n'), 'blank line must be preserved');
  assert.ok(stripped.text.includes('\n第三行：'), 'line break before third line must be preserved');
  assert.ok(!stripped.text.includes('遥控器'));

  // 2) stripSceneAppearanceFragments separates target === 'scene' from stripSceneAppearance: true
  const frameTxt = [
    '场景锚点：@大殿，高挺鼻梁，身穿黑袍，石柱林立',
    '出场人物：@林默（高挺鼻梁，身穿黑袍）',
    '首帧画面：林默单眼皮冷峻站在门前',
  ].join('\n');
  const scoped = stripSceneAppearanceFragments(frameTxt, { stripSceneAppearance: true });
  assert.ok(!scoped.text.split('\n')[0].includes('高挺鼻梁'), 'scene line appearance fragment must be stripped');
  assert.ok(scoped.text.includes('出场人物：@林默（高挺鼻梁，身穿黑袍）'), 'non-scene character line must NOT be stripped');
  assert.ok(scoped.text.includes('首帧画面：林默单眼皮冷峻站在门前'), 'non-scene first-frame line must NOT be stripped');

  const whole = stripSceneAppearanceFragments(frameTxt, { target: 'scene' });
  assert.ok(!whole.text.includes('高挺鼻梁'), 'target=scene must strip across entire text');

  // 3) knownCharacters filters default placeholder '角色' and strips '· 角色卡' suffix
  const block = {
    scene: '@古风大殿',
    characters: ['@顾沉'],
    shots: [
      {
        scene: '@古风大殿',
        camera: '中景固定',
        action: '角色缓慢转身，林默在旁观察，顾沉抬手示意',
        dialogue: '',
        durationSec: 5,
      },
    ],
  };
  const cardOpts = {
    characterCards: [
      { id: 'c0', title: '角色卡', data: { slotTag: '角色' } },
      { id: 'c1', title: '林默 · 角色卡', data: { slotTag: '' } },
    ],
  };
  const imgRes = buildImagePromptWithLocks(block, cardOpts);
  assert.ok(imgRes.image_prompt.includes('角色缓慢转身'), "default placeholder '角色' must NOT cause false stripping");
  assert.ok(!imgRes.image_prompt.includes('林默在旁观察'), "suffixed '林默 · 角色卡' must normalize to '林默' and strip unlisted clause");
  assert.ok(imgRes.image_prompt.includes('顾沉抬手示意'));

  // 4) buildVideoPrompt truly runs sanitizeFramePrompt (modern prop boilerplate + unlisted char)
  const vidBlock = {
    scene: '@古风客栈',
    era: 'ancient',
    characters: ['@顾沉'],
    shots: [
      {
        scene: '@古风客栈',
        camera: '中景缓推',
        action: '顾沉端起茶杯，桌上放着遥控器，角色点头致意',
        dialogue: '',
        durationSec: 5,
      },
    ],
  };
  const vidPrompt = buildVideoPrompt(vidBlock, null, cardOpts);
  assert.ok(!vidPrompt.includes('遥控器'), 'buildVideoPrompt must sanitize modern prop boilerplate');
  assert.ok(vidPrompt.includes('角色点头致意'), "buildVideoPrompt must not strip default placeholder '角色'");

  const dualCore = generateHuobaoDualPrompts(vidBlock, cardOpts);
  assert.ok(dualCore.videoSanitizeReport && dualCore.videoSanitizeReport.totalHits >= 1, 'generateHuobaoDualPrompts must return videoSanitizeReport with real hits');

  // 5) Browser sanitizer preserves [[CHAR_LOCK]] verbatim & ignores placeholder '角色'
  const ctx = makeCanvasSandbox({ loadHuobao: true });
  const brSan = ctx.sandbox.ReelNodeHuobaoPrompt.sanitizeFramePrompt(
    '[[CHAR_LOCK: 林默 | 外观:高挺鼻梁]]\n场景锚点：客栈，身穿黑袍\n首帧画面：角色转身，苏婉离开',
    {
      knownCharacters: ['角色', '苏婉 · 角色卡'],
      listedCharacters: ['林默'],
      stripSceneAppearance: true,
    }
  );
  assert.ok(brSan.text.includes('[[CHAR_LOCK: 林默 | 外观:高挺鼻梁]]'));
  assert.ok(!brSan.text.split('\n')[1].includes('身穿黑袍'));
  assert.ok(brSan.text.includes('角色转身'));
  assert.ok(!brSan.text.includes('苏婉离开'));
});

test('P1-5: ANTI_SPLIT_NEG_RE recognizes Negative prompt: split panels... line in both core and browser validators', () => {
  const dispatchedPrompt = `Two characters standing in rain courtyard\nNegative prompt: ${ANTI_SPLIT_NEGATIVE_PROMPT}`;

  const coreCheck = validatePromptContracts(dispatchedPrompt, {
    kind: 'image',
    refCount: 2,
    isGridSheet: false,
    propCount: 0,
  });
  assert.equal(coreCheck.ok, true, `core validator must accept dispatched Negative prompt line, got: ${JSON.stringify(coreCheck.warnings)}`);
  assert.equal(coreCheck.missingCodes.includes('contract_missing_anti_split_screen'), false);

  const ctx = makeCanvasSandbox({ loadHuobao: true });
  const brCheck = ctx.sandbox.ReelNodeHuobaoPrompt.validatePromptContracts(dispatchedPrompt, {
    kind: 'image',
    refCount: 2,
    isGridSheet: false,
    propCount: 0,
  });
  assert.equal(brCheck.ok, true, `browser validator must accept dispatched Negative prompt line, got: ${JSON.stringify(brCheck.warnings)}`);
  assert.equal(brCheck.missingCodes.includes('contract_missing_anti_split_screen'), false);
});

test('P1-6: dispatchBridgeJobFromCanvas blocks non-loopback, surfaces HTTP errors, and posts to real loopback /api/bridge/dispatch', async () => {
  const received = [];
  let failNext = false;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf-8')) : {};
      received.push({ method: req.method, url: req.url, body });
      res.setHeader('Content-Type', 'application/json');
      if (failNext) {
        res.writeHead(400);
        res.end(JSON.stringify({ ok: false, error: 'INVALID_PAYLOAD' }));
        return;
      }
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true, job: { jobId: 'job_test_001', nodeId: body.nodeId } }));
    });
  });

  await new Promise((resolve) => server.listen(0, LOOPBACK_IPV4, resolve));
  const { port } = server.address();
  const baseUrl = `http://${LOOPBACK_IPV4}:${port}`;

  try {
    const ctx = makeCanvasSandbox({ loadRef: true });
    const { sandbox, toasts } = ctx;

    // Non-loopback blocked before any network call
    const blocked = await sandbox.dispatchBridgeJobFromCanvas({
      backendBase: 'https://evil.example.com',
      projectId: 'proj_test',
      nodeId: 'n1',
      prompt: 'test',
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.error, 'BLOCKED_NON_LOOPBACK_BACKEND');
    assert.equal(received.length, 0);

    // Real loopback success
    const okRes = await sandbox.dispatchBridgeJobFromCanvas({
      backendBase: baseUrl,
      projectId: 'proj_test',
      nodeId: 'n_img_1',
      kind: 'image',
      prompt: '雨夜对峙',
      entityTags: ['@林默', '@顾沉'],
      references: ['data:image/png;base64,AA=='],
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.job.jobId, 'job_test_001');
    assert.equal(received.length, 1);
    assert.equal(received[0].method, 'POST');
    assert.equal(received[0].url, '/api/bridge/dispatch');
    assert.equal(received[0].body.nodeId, 'n_img_1');
    assert.deepEqual(received[0].body.entityTags, ['@林默', '@顾沉']);

    // Clear error reporting on HTTP 400
    failNext = true;
    const errRes = await sandbox.dispatchBridgeJobFromCanvas({
      backendBase: baseUrl,
      projectId: 'proj_test',
      nodeId: 'n_img_2',
      prompt: 'fail test',
    });
    assert.equal(errRes.ok, false);
    assert.equal(errRes.status, 400);
    assert.ok(toasts.some((t) => t.includes('派发失败') && t.includes('400')));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
