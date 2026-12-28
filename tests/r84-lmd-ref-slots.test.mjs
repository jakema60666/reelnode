import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadMvpSandbox(initialState = {}, initialMediaCache = {}) {
  const toasts = [];
  const logs = [];
  const flyTargets = [];
  let renderNodesCount = 0;
  let renderEdgesCount = 0;
  let renderInspectorCount = 0;
  let historyCount = 0;

  const statsEl = { textContent: '' };
  const emptyEl = { classList: { toggle() {} } };

  const sandbox = {
    console,
    Math,
    Date,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    JSON,
    encodeURIComponent,
    decodeURIComponent,
    URL,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    MAX_OMNI_REFS: 5,
    CAMERA_MOVES: [{ id: 'push', label: '推进' }, { id: 'tracking', label: '跟随' }],
    GEMINI_VIDEO_PRESETS: [
      { id: 'veo-3.1-generate-preview', label: 'Veo 3.1', family: 'veo', maxDur: 8 },
      { id: 'gemini-omni-flow', label: 'Gemini Omni', family: 'omni', maxDur: 10 },
    ],
    TTS_VOICES: ['Kore'],
    activePolls: {},
    settings: { geminiVidModel: 'veo-3.1-generate-preview', geminiKey: '' },
    mediaCache: { ...initialMediaCache },
    selectedIds: new Set(),
    state: {
      nodes: [],
      edges: [],
      groups: [],
      timelineOrder: [],
      viewport: { x: 0, y: 0, zoom: 1 },
      nextId: 100,
      ...initialState,
    },
    window: {
      flyToNode(id) { flyTargets.push(id); },
    },
    document: {
      getElementById(id) {
        if (id === 'statsLabel') return statsEl;
        if (id === 'emptyState') return emptyEl;
        return null;
      },
      querySelectorAll() { return []; },
    },
    uid(prefix) {
      sandbox.state.nextId += 1;
      return `${prefix}_${sandbox.state.nextId}`;
    },
    wouldCreateCycle() { return false; },
    pushHistory() { historyCount += 1; },
    saveLocal() {},
    renderEdges() { renderEdgesCount += 1; },
    renderNodes() { renderNodesCount += 1; },
    renderInspector() { renderInspectorCount += 1; },
    renderTimeline() {},
    syncTimelineFromGraph() {},
    computeProjectCost() {},
    logActivity(msg, level = 'info') { logs.push({ msg, level }); },
    toast(msg) { toasts.push(String(msg)); },
    generateDemoFrame(seed, title) {
      return `data:image/png;base64,DEMO_${encodeURIComponent(String(seed || title || 'frame'))}`;
    },
  };

  vm.createContext(sandbox);
  const refSrc = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-reference.js'), 'utf-8');
  const nodesSrc = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-nodes.js'), 'utf-8');
  vm.runInContext(refSrc, sandbox, { filename: 'canvas/mvp-reference.js' });
  vm.runInContext(nodesSrc, sandbox, { filename: 'canvas/mvp-nodes.js' });

  return {
    ctx: sandbox,
    toasts,
    logs,
    flyTargets,
    getCounts: () => ({ renderNodesCount, renderEdgesCount, renderInspectorCount, historyCount }),
  };
}

function makeMockBody() {
  const listeners = new Map();
  const removeButtons = [];
  const thumbCards = [];
  let lastSyncedHtml = null;

  const body = {
    innerHTML: '',
    querySelector(sel) {
      if (sel === '.media-box') {
        return {
          querySelector() { return { addEventListener() {}, files: [] }; },
          addEventListener() {},
          classList: { add() {}, remove() {} },
        };
      }
      if (sel === '[data-act=import]' || sel === '[data-k=model]' || sel === '[data-k=nativeAudio]' || sel === '[data-k=refinePrompt]' || sel === 'input[type=range]' || sel === '[data-act=gen]') {
        return { addEventListener() {}, value: '1', checked: true };
      }
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '[data-act="remove-ref"]') return removeButtons;
      if (sel === '.ref-thumb-card') return thumbCards;
      return [];
    },
    _syncFromHtml() {
      if (lastSyncedHtml === body.innerHTML) return;
      lastSyncedHtml = body.innerHTML;
      removeButtons.length = 0;
      thumbCards.length = 0;
      const btnRe = /<button[^>]*class="ref-thumb-remove"[^>]*data-ref-node="([^"]+)"[^>]*>/g;
      let m;
      while ((m = btnRe.exec(body.innerHTML)) !== null) {
        const refNode = m[1];
        const btn = {
          dataset: { refNode },
          _handlers: {},
          addEventListener(type, fn) { btn._handlers[type] = fn; },
          click() {
            if (btn._handlers.click) btn._handlers.click({ stopPropagation() {}, target: btn });
          },
        };
        removeButtons.push(btn);
      }
      const cardRe = /<div[^>]*class="ref-thumb-card[^"]*"[^>]*data-ref-node="([^"]+)"[^>]*>/g;
      while ((m = cardRe.exec(body.innerHTML)) !== null) {
        const refNode = m[1];
        const card = {
          dataset: { refNode },
          _handlers: {},
          addEventListener(type, fn) { card._handlers[type] = fn; },
        };
        thumbCards.push(card);
      }
    },
    _getRemoveButtons() { return removeButtons; },
    _getListeners() { return listeners; },
  };
  return body;
}

test('r84: merges image nodes + 4 reference card types with strict payload order parity and source tags', () => {
  const nodes = [
    {
      id: 'n_char_1',
      type: 'character_card',
      title: '林默 · 角色卡',
      data: { slotTag: '林默', imageUrl: 'data:image/png;base64,CHAR_IMG', locked: true, lockChecklist: { appearance: '冷峻眼神' } },
    },
    {
      id: 'n_scene_1',
      type: 'scene_card',
      title: '雨夜巷口 · 场景卡',
      data: { slotTag: '雨夜巷口', imageUrl: 'data:image/png;base64,SCENE_IMG', locked: true, lockChecklist: { layout: '窄巷' } },
    },
    {
      id: 'n_turn_1',
      type: 'turnaround_4',
      title: '林默四视图',
      data: { slotTag: '林默四视图', imageUrl: 'data:image/png;base64,TURN_IMG', locked: true },
    },
    {
      id: 'n_img_1',
      type: 'image',
      title: '分镜01 关键帧',
      data: { prompt: '雨夜建立镜头', generated: true, seed: 's1' },
    },
    {
      id: 'n_text_1',
      type: 'text',
      title: '旁白文本',
      data: { prompt: '非图像参考节点不应占槽' },
    },
    {
      id: 'n_vid_1',
      type: 'video',
      title: '分镜01 视频',
      data: { caption: '@林默 在雨夜回眸，@雨夜巷口 霓虹闪烁' },
    },
  ];
  const edges = [
    { id: 'e_text', from: 'n_text_1', to: 'n_vid_1' },
    { id: 'e_img', from: 'n_img_1', to: 'n_vid_1' },
    { id: 'e_scene', from: 'n_scene_1', to: 'n_vid_1' },
    { id: 'e_turn', from: 'n_turn_1', to: 'n_vid_1' },
  ];

  const { ctx } = loadMvpSandbox(
    { nodes, edges },
    { n_img_1: { imgUrl: 'data:image/png;base64,CACHED_IMG_1' } },
  );

  const ordered = ctx.resolveOrderedReferencesForNode('n_vid_1');
  const payload = ctx.assembleOrderedReferencePayloadForNode('n_vid_1');

  // Strict order: @mentions first (林默, 雨夜巷口), then remaining incoming edges (image, turnaround_4).
  const plain = (v) => JSON.parse(JSON.stringify(v));
  assert.deepEqual(
    plain(ordered.map((r) => [r.tag, r.nodeId, r.source, r.sourceLabel])),
    [
      ['[图1]', 'n_char_1', 'mention', '@提及'],
      ['[图2]', 'n_scene_1', 'mention+edge', '@提及+连线'],
      ['[图3]', 'n_img_1', 'edge', '连线'],
      ['[图4]', 'n_turn_1', 'edge', '连线'],
    ],
  );
  // mediaCache overrides image node fallback demo frame
  assert.equal(ordered[2].imageUrl, 'data:image/png;base64,CACHED_IMG_1');
  assert.equal(ordered[1].edgeId, 'e_scene');
  assert.equal(ordered[2].edgeId, 'e_img');

  // Strict parity with assembleOrderedReferencePayloadForNode
  assert.deepEqual(plain(payload.references.map((r) => r.nodeId)), plain(ordered.map((r) => r.nodeId)));
  assert.deepEqual(plain(payload.references.map((r) => r.tag)), plain(ordered.map((r) => r.tag)));
  assert.deepEqual(plain(payload.referenceImages), plain(ordered.map((r) => r.imageUrl)));
  assert.ok(payload.referenceListText.includes('[图1] 角色 @林默'));
  assert.ok(payload.referenceListText.includes('[图3] 图像 @分镜01 关键帧'));
});

test('r84: enforces slot limit across all reference types and allows upgrading @mention to mention+edge', () => {
  const nodes = [
    { id: 'c1', type: 'character_card', title: '角色1', data: { slotTag: '角色1', imageUrl: 'data:image/png;base64,C1' } },
    { id: 's1', type: 'scene_card', title: '场景1', data: { slotTag: '场景1', imageUrl: 'data:image/png;base64,S1' } },
    { id: 't1', type: 'turnaround_4', title: '四视图1', data: { slotTag: '四视图1', imageUrl: 'data:image/png;base64,T1' } },
    { id: 'a1', type: 'anchor_grid', title: '锚点1', data: { slotTag: '锚点1', imageUrl: 'data:image/png;base64,A1' } },
    { id: 'i1', type: 'image', title: '关键帧1', data: { generated: true, seed: 'i1' } },
    { id: 'i2', type: 'image', title: '关键帧2', data: { generated: true, seed: 'i2' } },
    { id: 'c2', type: 'character_card', title: '角色2', data: { slotTag: '角色2', imageUrl: 'data:image/png;base64,C2' } },
    { id: 'v1', type: 'video', title: '目标视频', data: { caption: '@角色1 出场' } },
  ];
  const edges = [
    { id: 'e1', from: 's1', to: 'v1' },
    { id: 'e2', from: 't1', to: 'v1' },
    { id: 'e3', from: 'a1', to: 'v1' },
    { id: 'e4', from: 'i1', to: 'v1' },
  ];
  // Currently v1 has 5 unique refs: c1 (@mention) + s1, t1, a1, i1 (edge).

  const { ctx, toasts, logs, getCounts } = loadMvpSandbox({ nodes, edges });

  // Pure helper: slot computation caps at 5 and reports overflow
  const sixRefs = ctx.resolveOrderedReferencesFromGraph(
    nodes,
    [...edges, { id: 'e_extra', from: 'i2', to: 'v1' }],
    'v1',
  );
  const slotState = ctx.computeVideoReferenceSlots(sixRefs, 5);
  assert.equal(slotState.totalCount, 6);
  assert.equal(slotState.usedCount, 5);
  assert.equal(slotState.isOverLimit, true);
  assert.equal(slotState.overflowCount, 1);
  assert.equal(slotState.isEmpty, false);

  // Connecting a 6th image node is blocked
  const blockImg = ctx.checkVideoRefConnectionLimit(nodes, edges, 'i2', 'v1', 5);
  assert.equal(blockImg.allowed, false);
  assert.equal(blockImg.reason, 'REF_SLOT_LIMIT_EXCEEDED');

  // Connecting a 6th character_card is also blocked
  const blockChar = ctx.checkVideoRefConnectionLimit(nodes, edges, 'c2', 'v1', 5);
  assert.equal(blockChar.allowed, false);

  // Runtime connectNodes refuses 6th edge and emits toast + error log
  ctx.connectNodes('c2', 'v1');
  assert.equal(ctx.state.edges.length, 4);
  assert.ok(toasts.some((t) => t.includes('参考图槽位已满')));
  assert.ok(logs.some((l) => l.level === 'err'));

  // Connecting c1 (already bound via @mention) is ALLOWED and upgrades source to mention+edge
  const allowUpgrade = ctx.checkVideoRefConnectionLimit(nodes, edges, 'c1', 'v1', 5);
  assert.equal(allowUpgrade.allowed, true);
  assert.equal(allowUpgrade.alreadyBound, true);
  ctx.connectNodes('c1', 'v1');
  assert.equal(ctx.state.edges.length, 5);
  const upgraded = ctx.resolveOrderedReferencesForNode('v1').find((r) => r.nodeId === 'c1');
  assert.equal(upgraded.source, 'mention+edge');
  assert.ok(getCounts().renderNodesCount >= 1);
});

test('r84: empty state detection and video node thumbnail rendering + remove button behavior', () => {
  // 1) Empty state
  const emptyHarness = loadMvpSandbox({
    nodes: [{ id: 'v_empty', type: 'video', title: '空视频节点', data: {} }],
    edges: [],
  });
  const emptySlots = JSON.parse(JSON.stringify(emptyHarness.ctx.computeVideoReferenceSlots([], 5)));
  assert.deepEqual(emptySlots, {
    slots: [],
    totalCount: 0,
    usedCount: 0,
    maxSlots: 5,
    isEmpty: true,
    isOverLimit: false,
    overflowCount: 0,
  });

  const emptyBody = makeMockBody();
  emptyHarness.ctx.buildVideoBody(emptyBody, emptyHarness.ctx.state.nodes[0]);
  assert.ok(emptyBody.innerHTML.includes('class="ref-thumb-empty"'));
  assert.ok(emptyBody.innerHTML.includes('从图像/角色卡/场景卡拖线至此，或在提示词输入 @ 引用'));
  assert.equal(emptyBody.innerHTML.includes('ref-thumb-card'), false);

  // 2) Populated thumbnail grid + remove edge vs remove @mention
  const nodes = [
    { id: 'n_char', type: 'character_card', title: '林默 · 主角', data: { slotTag: '林默', imageUrl: 'data:image/png;base64,CHAR' } },
    { id: 'n_img', type: 'image', title: '关键帧A', data: { generated: true, seed: 'kf_a' } },
    { id: 'n_bad', type: 'image', title: '不安全URL', data: { imageUrl: 'javascript:alert(1)' } },
    { id: 'n_vid', type: 'video', title: '镜头视频', data: { caption: '@林默 奔跑特写' } },
  ];
  const edges = [
    { id: 'e_img_a', from: 'n_img', to: 'n_vid' },
    { id: 'e_bad', from: 'n_bad', to: 'n_vid' },
  ];
  const harness = loadMvpSandbox({ nodes, edges });
  const body = makeMockBody();
  const origQsa = body.querySelectorAll.bind(body);
  body.querySelectorAll = (sel) => {
    body._syncFromHtml();
    return origQsa(sel);
  };
  harness.ctx.buildVideoBody(body, harness.ctx.state.nodes[3]);

  assert.ok(body.innerHTML.includes('class="ref-thumb-grid"'));
  assert.ok(body.innerHTML.includes('[图1]'));
  assert.ok(body.innerHTML.includes('[图2]'));
  assert.ok(body.innerHTML.includes('[图3]'));
  assert.ok(body.innerHTML.includes('@提及'));
  assert.ok(body.innerHTML.includes('连线'));
  assert.ok(body.innerHTML.includes('data:image/png;base64,CHAR'));
  assert.equal(body.innerHTML.includes('javascript:alert(1)'), false, 'unsafe image URL must be sanitized');

  // Click × on edge-sourced ref (n_img) -> disconnects edge
  const removeImgBtn = body._getRemoveButtons().find((b) => b.dataset.refNode === 'n_img');
  assert.ok(removeImgBtn);
  removeImgBtn.click();
  assert.equal(harness.ctx.state.edges.some((e) => e.id === 'e_img_a'), false);
  assert.equal(harness.ctx.state.edges.some((e) => e.id === 'e_bad'), true);
  assert.ok(harness.toasts.some((t) => t.includes('已断开参考图')));

  // Click × on pure @mention ref (n_char) -> does NOT corrupt prompt; calls flyToNode + toast
  const removeCharBtn = body._getRemoveButtons().find((b) => b.dataset.refNode === 'n_char');
  assert.ok(removeCharBtn);
  removeCharBtn.click();
  assert.equal(harness.ctx.state.nodes[3].data.caption, '@林默 奔跑特写');
  assert.deepEqual(harness.flyTargets, ['n_char']);
  assert.ok(harness.toasts.some((t) => t.includes('提示词 @提及')));

  // Overflow banner & one-shot toast when prompt mentions exceed MAX_OMNI_REFS
  const ovNodes = [
    ...Array.from({ length: 6 }, (_, i) => ({
      id: `ov_c${i}`,
      type: i % 2 === 0 ? 'character_card' : 'anchor_grid',
      title: `参考${i + 1}`,
      data: { slotTag: `参考${i + 1}`, imageUrl: `data:image/png;base64,OV${i}` },
    })),
    {
      id: 'ov_vid',
      type: 'video',
      title: '超限视频',
      data: { caption: '@参考1 @参考2 @参考3 @参考4 @参考5 @参考6' },
    },
  ];
  const ovHarness = loadMvpSandbox({ nodes: ovNodes, edges: [] });
  const ovBody = makeMockBody();
  ovHarness.ctx.buildVideoBody(ovBody, ovNodes[6]);
  assert.ok(ovBody.innerHTML.includes('class="ref-slot-overflow"'));
  assert.ok(ovBody.innerHTML.includes('data-ref-overflow="1"'));
  assert.equal(ovHarness.toasts.filter((t) => t.includes('超出上限')).length, 1);
  // Repeated render with same overflow count should not spam toast
  ovHarness.ctx.buildVideoBody(ovBody, ovNodes[6]);
  assert.equal(ovHarness.toasts.filter((t) => t.includes('超出上限')).length, 1);
});

test('r84: CSS provides responsive 2-col thumbnail grid, dashed empty state, and mobile overflow guards', () => {
  const css = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-styles.css'), 'utf-8');
  assert.ok(css.includes('.ref-thumb-grid'));
  assert.ok(css.includes('repeat(2, minmax(0, 1fr))'));
  assert.ok(css.includes('.ref-thumb-empty'));
  assert.ok(css.includes('dashed'));
  assert.ok(css.includes('max-width: calc(100vw - 24px)'));
  assert.ok(css.includes('.ref-thumb-remove'));
});
