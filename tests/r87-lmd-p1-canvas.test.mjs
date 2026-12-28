import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  planGroupRerun,
  isNodeApproved,
  isNodeStaleOrFailed,
  resolveNodeQueueModality,
} from '../src/core/graphEngine.js';
import {
  planCanvasVirtualization,
  computeViewportWorldRect,
} from '../src/core/canvasVirtualization.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LAYOUT_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-layout.js'), 'utf-8');
const RENDER_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-render.js'), 'utf-8');
const EVENTS_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-events.js'), 'utf-8');

function createClassList(initial = []) {
  const set = new Set(initial);
  return {
    add(...cls) { cls.forEach((c) => { if (c) set.add(c); }); },
    remove(...cls) { cls.forEach((c) => set.delete(c)); },
    toggle(c, force) {
      if (force === undefined) {
        if (set.has(c)) { set.delete(c); return false; }
        set.add(c); return true;
      }
      if (force) set.add(c);
      else set.delete(c);
      return Boolean(force);
    },
    contains(c) { return set.has(c); },
    toArray() { return Array.from(set); },
  };
}

function makeMockElement(tagName, opts = {}) {
  const listeners = new Map();
  let _innerHTML = '';
  const el = {
    tagName: String(tagName || 'div').toUpperCase(),
    nodeType: 1,
    id: opts.id || '',
    type: opts.type || '',
    name: opts.name || '',
    value: opts.value !== undefined ? String(opts.value) : '',
    textContent: opts.textContent !== undefined ? String(opts.textContent) : '',
    title: '',
    disabled: Boolean(opts.disabled),
    dataset: { ...(opts.dataset || {}) },
    style: {},
    isContentEditable: Boolean(opts.isContentEditable),
    offsetWidth: opts.offsetWidth !== undefined ? opts.offsetWidth : 276,
    offsetHeight: opts.offsetHeight !== undefined ? opts.offsetHeight : 220,
    clientWidth: opts.clientWidth || 1200,
    clientHeight: opts.clientHeight || 720,
    scrollTop: 0,
    scrollLeft: 0,
    children: [],
    parentNode: null,
    parentElement: null,
    attributes: {},
    classList: createClassList(opts.classes || []),
    get className() { return el.classList.toArray().join(' '); },
    set className(val) {
      el.classList = createClassList(String(val || '').split(/\s+/).filter(Boolean));
    },
    get nextSibling() {
      if (!el.parentNode) return null;
      const idx = el.parentNode.children.indexOf(el);
      return idx >= 0 && idx + 1 < el.parentNode.children.length ? el.parentNode.children[idx + 1] : null;
    },
    get innerHTML() { return _innerHTML; },
    set innerHTML(val) {
      _innerHTML = String(val || '');
      el.children = [];
      if (_innerHTML === '') return;
      const stack = [el];
      const tokenRe = /<(\/)?([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/g;
      let m;
      while ((m = tokenRe.exec(_innerHTML)) !== null) {
        if (m[4]) {
          const txt = m[4].trim();
          if (txt && stack.length > 0) {
            const cur = stack[stack.length - 1];
            cur.textContent = cur.textContent ? `${cur.textContent} ${txt}` : txt;
          }
          continue;
        }
        const isClose = Boolean(m[1]);
        const tag = m[2];
        const attrs = m[3] || '';
        if (isClose) {
          if (stack.length > 1) stack.pop();
          continue;
        }
        const selfClose = /\/\s*$/.test(attrs) || ['input', 'img', 'br', 'hr'].includes(tag.toLowerCase());
        const child = makeMockElement(tag);
        const attrRe = /([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g;
        let am;
        while ((am = attrRe.exec(attrs)) !== null) {
          const k = am[1];
          const v = am[2] !== undefined ? am[2] : 'true';
          if (k === 'class') child.className = v;
          else if (k === 'id') child.id = v;
          else if (k === 'type') child.type = v;
          else if (k === 'value') child.value = v;
          else if (k === 'title') child.title = v;
          else if (k === 'disabled') child.disabled = true;
          else if (k.startsWith('data-')) {
            const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            child.dataset[dk] = v;
          }
        }
        stack[stack.length - 1].appendChild(child);
        if (!selfClose) stack.push(child);
      }
    },
    appendChild(child) {
      if (!child) return child;
      child.parentNode = el;
      child.parentElement = el;
      el.children.push(child);
      return child;
    },
    insertBefore(newChild, refChild) {
      if (!refChild) return el.appendChild(newChild);
      const idx = el.children.indexOf(refChild);
      if (idx < 0) return el.appendChild(newChild);
      newChild.parentNode = el;
      newChild.parentElement = el;
      el.children.splice(idx, 0, newChild);
      return newChild;
    },
    replaceWith(next) {
      if (!el.parentNode) return;
      const idx = el.parentNode.children.indexOf(el);
      if (idx >= 0) {
        next.parentNode = el.parentNode;
        next.parentElement = el.parentNode;
        el.parentNode.children[idx] = next;
      }
    },
    remove() {
      if (!el.parentNode) return;
      el.parentNode.children = el.parentNode.children.filter((c) => c !== el);
      el.parentNode = null;
      el.parentElement = null;
    },
    setAttribute(k, v) { el.attributes[k] = String(v); },
    getAttribute(k) { return el.attributes[k] ?? null; },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: el.clientWidth, height: el.clientHeight };
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, evt = {}) {
      const list = listeners.get(type) || [];
      const e = {
        target: evt.target || el,
        currentTarget: el,
        clientX: 0,
        clientY: 0,
        touches: [],
        preventDefault() {},
        stopPropagation() {},
        ...evt,
      };
      list.forEach((fn) => fn(e));
    },
    closest(sel) {
      let cur = el;
      while (cur) {
        if (matchesSelector(cur, sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelector(sel) {
      return el.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      const out = [];
      const visit = (node) => {
        for (const ch of node.children || []) {
          if (matchesSelector(ch, sel)) out.push(ch);
          visit(ch);
        }
      };
      visit(el);
      return out;
    },
    focus() {},
    select() {},
    contains(other) {
      if (other === el) return true;
      for (const ch of el.children) {
        if (ch.contains && ch.contains(other)) return true;
      }
      return false;
    },
  };
  return el;
}

function matchesSelector(el, sel) {
  if (!el || !sel) return false;
  return sel.split(',').some((part) => {
    const s = part.trim();
    if (!s) return false;
    if (s.startsWith('.')) return el.classList && el.classList.contains(s.slice(1));
    if (s.startsWith('#')) return el.id === s.slice(1);
    const tagAttrM = /^([a-z0-9-]+)?\[([a-z0-9-]+)(?:="?([^"\]]*)"?)?\]$/i.exec(s);
    if (tagAttrM) {
      if (tagAttrM[1] && String(el.tagName || '').toUpperCase() !== tagAttrM[1].toUpperCase()) return false;
      const attr = tagAttrM[2];
      const val = tagAttrM[3];
      if (attr.startsWith('data-')) {
        const dk = attr.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        if (val === undefined) return el.dataset && el.dataset[dk] !== undefined;
        return el.dataset && String(el.dataset[dk]) === val;
      }
      const actual = el[attr] !== undefined ? String(el[attr]) : (el.attributes && el.attributes[attr]);
      if (val === undefined) return actual !== undefined && actual !== null && actual !== '';
      return String(actual) === val;
    }
    return /^[a-z0-9-]+$/i.test(s) && String(el.tagName || '').toUpperCase() === s.toUpperCase();
  });
}

function makeCanvasHarness(initialNodes = [], initialEdges = [], initialGroups = [], viewport = { x: 0, y: 0, zoom: 1 }) {
  const byId = new Map();
  const root = makeMockElement('body');
  const reg = (id, tag = 'div', opts = {}) => {
    const e = makeMockElement(tag, { id, ...opts });
    byId.set(id, e);
    root.appendChild(e);
    return e;
  };
  reg('viewport', 'div', { clientWidth: 1200, clientHeight: 720 });
  reg('gridLayer');
  reg('world');
  reg('groupsLayer');
  reg('nodesLayer');
  reg('edgesLayer', 'svg');
  reg('zoomLabel', 'span');
  reg('statsLabel', 'span');
  reg('btnGroup', 'button');
  const tb = reg('toolbarGroup', 'div');
  const btnGrp = byId.get('btnGroup');
  root.children = root.children.filter((c) => c !== btnGrp);
  tb.appendChild(btnGrp);

  const toasts = [];
  const logs = [];
  const savedCount = { value: 0 };
  const rafQueue = [];
  let rafSeq = 0;

  const findInTree = (node, predicate) => {
    for (const ch of node.children || []) {
      if (predicate(ch)) return ch;
      const deep = findInTree(ch, predicate);
      if (deep) return deep;
    }
    return null;
  };

  const doc = {
    visibilityState: 'visible',
    activeElement: null,
    createElement: (tag) => makeMockElement(tag),
    createElementNS: (_ns, tag) => makeMockElement(tag),
    getElementById: (id) => {
      if (byId.has(id)) return byId.get(id);
      return findInTree(root, (el) => el.id === id);
    },
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    addEventListener: (type, fn) => root.addEventListener(type, fn),
    dispatch: (type, evt) => root.dispatch(type, evt),
  };

  const winListeners = new Map();
  const win = {
    innerWidth: 1200,
    innerHeight: 720,
    confirm: () => true,
    enqueueUnifiedQueueTask: null,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    dispatch(type, evt = {}) {
      (winListeners.get(type) || []).forEach((fn) => fn({ preventDefault() {}, stopPropagation() {}, ...evt }));
    },
  };

  const sandbox = {
    console,
    Math,
    Date,
    Object,
    Array,
    Map,
    Set,
    WeakSet,
    Number,
    String,
    Boolean,
    JSON,
    RegExp,
    Error,
    TypeError,
    Promise,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    requestAnimationFrame(cb) {
      rafSeq += 1;
      const id = rafSeq;
      rafQueue.push({ id, cb });
      return id;
    },
    cancelAnimationFrame(id) {
      const idx = rafQueue.findIndex((item) => item.id === id);
      if (idx >= 0) rafQueue.splice(idx, 1);
    },
    document: doc,
    window: win,
    NODE_META: {
      script: { label: '剧本/分镜', color: '#8b5cf6', width: 620 },
      text: { label: '文本/提示词', color: '#f59e0b', width: 268 },
      image: { label: '图像节点', color: '#6366f1', width: 276 },
      video: { label: '视频节点', color: '#06b6d4', width: 280 },
      audio: { label: '音频节点', color: '#10b981', width: 268 },
      compose: { label: '视频合成', color: '#f43f5e', width: 290 },
      character_card: { label: '角色卡', color: '#f472b6', width: 272 },
      scene_card: { label: '场景卡', color: '#38bdf8', width: 280 },
    },
    SHOT_SIZES: ['ECU', 'CU', 'MCU', 'MS', 'LS'],
    CAMERA_MOVES: [{ id: 'push', label: '推进' }],
    STYLE_PRESETS: ['赛博朋克电影感'],
    TEXT_TEMPLATES: [],
    MAX_OMNI_REFS: 5,
    settings: { geminiKey: '', geminiVidModel: 'veo-3.1-generate-preview' },
    state: {
      nodes: initialNodes.map((n) => ({ ...n, data: { ...(n.data || {}) } })),
      edges: initialEdges.map((e) => ({ ...e })),
      groups: initialGroups.map((g) => ({ ...g, nodeIds: [...g.nodeIds] })),
      timelineOrder: [],
      viewport: { ...viewport },
      snapToGrid: true,
      nextId: 100,
    },
    selectedIds: new Set(),
    interaction: null,
    tempWire: null,
    activeInspTab: 'props',
    mediaCache: {},
    escapeHtml: (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])),
    escapeAttr: (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])),
    toast: (m) => toasts.push(String(m)),
    logActivity: (m, lvl) => logs.push({ m: String(m), lvl: lvl || 'info' }),
    saveLocal: () => { savedCount.value += 1; },
    pushHistory: () => {},
    snapVal: (v) => Math.round(v),
    screenToWorld: (x, y) => ({ x, y }),
    renderMinimap: () => {},
    renderInspector: () => {},
    renderTimeline: () => {},
    computeProjectCost: () => 0,
    syncTimelineFromGraph: () => {},
    isApiConfigured: () => false,
    generateDemoFrame: () => 'data:image/png;base64,',
    copyText: () => {},
    renderActivityLogs: () => {},
    buildTextBody: (body, node) => {
      const ta = makeMockElement('textarea', { dataset: { fieldKey: 'prompt' }, value: node.data.prompt || '' });
      body.appendChild(ta);
    },
    buildImageBody: (body, node) => {
      const inp = makeMockElement('input', { dataset: { fieldKey: 'lens' }, value: node.data.lens || '' });
      body.appendChild(inp);
    },
    buildVideoBody: (body, node) => {
      const inp = makeMockElement('input', { dataset: { fieldKey: 'refinePrompt' }, value: node.data.refinePrompt || '' });
      body.appendChild(inp);
    },
    buildAudioBody: (body) => { body.appendChild(makeMockElement('textarea')); },
    buildScriptBody: (body) => { body.appendChild(makeMockElement('textarea')); },
    buildComposeBody: (body) => { body.appendChild(makeMockElement('div')); },
    buildCharacterCardBody: (body) => { body.appendChild(makeMockElement('div')); },
    buildSceneCardBody: (body) => { body.appendChild(makeMockElement('div')); },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(LAYOUT_SRC, ctx, { filename: 'canvas/mvp-layout.js' });
  vm.runInContext(RENDER_SRC, ctx, { filename: 'canvas/mvp-render.js' });
  const flushRaf = () => {
    const batch = rafQueue.splice(0, rafQueue.length);
    batch.forEach((item) => item.cb(Date.now()));
  };
  return { ctx, doc, win, byId, toasts, logs, savedCount, rafQueue, flushRaf };
}

test('r87 graphEngine: planGroupRerun sorts topologically, skips approved by default, and filters STALE/failed', () => {
  const nodes = [
    { id: 'scr', type: 'script', title: '分镜', data: {} },
    { id: 'img_ok', type: 'image', title: '已批准首帧', data: { agentStatus: 'done', stale: true } },
    { id: 'img_stale', type: 'image', title: '失效首帧', data: { stale: true } },
    { id: 'vid_fail', type: 'video', title: '失败视频', data: { agentStatus: 'failed' } },
    { id: 'aud_fresh', type: 'audio', title: '正常配音', data: {} },
    { id: 'comp', type: 'compose', title: '合成', data: {} },
  ];
  const edges = [
    { from: 'scr', to: 'img_ok' },
    { from: 'scr', to: 'img_stale' },
    { from: 'img_stale', to: 'vid_fail' },
    { from: 'vid_fail', to: 'aud_fresh' },
    { from: 'aud_fresh', to: 'comp' },
  ];
  const group = { id: 'g1', label: '第一幕', nodeIds: ['comp', 'aud_fresh', 'vid_fail', 'img_stale', 'img_ok', 'scr'] };

  assert.equal(resolveNodeQueueModality(nodes[1]), 'image');
  assert.equal(resolveNodeQueueModality(nodes[3]), 'video');
  assert.equal(resolveNodeQueueModality(nodes[5]), null);
  assert.equal(isNodeApproved(nodes[1]), true);
  assert.equal(isNodeStaleOrFailed(nodes[2]), true);
  assert.equal(isNodeStaleOrFailed(nodes[3]), true);
  assert.equal(isNodeStaleOrFailed(nodes[4]), false);

  const full = planGroupRerun({ group, nodes, edges, onlyStaleOrFailed: false, skipApproved: true });
  assert.equal(full.ok, true);
  assert.deepEqual(full.nodeIds, ['scr', 'img_stale', 'vid_fail', 'aud_fresh']);
  assert.equal(full.skippedApproved.length, 1);
  assert.equal(full.skippedApproved[0].nodeId, 'img_ok');
  assert.equal(full.skippedNonRunnable.length, 1);
  assert.equal(full.skippedNonRunnable[0].nodeId, 'comp');
  assert.match(full.confirmMessage, /4 个节点/);

  const onlyStale = planGroupRerun({ group, nodes, edges, onlyStaleOrFailed: true, skipApproved: true });
  assert.equal(onlyStale.ok, true);
  assert.deepEqual(onlyStale.nodeIds, ['img_stale', 'vid_fail']);
  assert.equal(onlyStale.skippedApproved.length, 1);
  assert.equal(onlyStale.skippedNonStale.length, 2);
  assert.match(onlyStale.confirmMessage, /2 个节点/);
});

test('r87 graphEngine: handles empty group, missing group, and cycle cleanly', () => {
  const empty = planGroupRerun({ group: { id: 'g0', label: '空组', nodeIds: [] }, nodes: [], edges: [] });
  assert.equal(empty.ok, false);
  assert.equal(empty.reason, 'EMPTY_GROUP');

  const dangling = planGroupRerun({ group: { id: 'g_bad', label: '失效组', nodeIds: ['missing'] }, nodes: [], edges: [] });
  assert.equal(dangling.ok, false);
  assert.equal(dangling.reason, 'EMPTY_GROUP');

  const missing = planGroupRerun({ group: null, nodes: [], edges: [] });
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'NO_GROUP');

  const cyclic = planGroupRerun({
    group: { id: 'g_cyc', label: '环组', nodeIds: ['a', 'b'] },
    nodes: [{ id: 'a', type: 'image', data: {} }, { id: 'b', type: 'video', data: {} }],
    edges: [{ source: 'a', target: 'b' }, { source: 'b', target: 'a' }],
  });
  assert.equal(cyclic.ok, false);
  assert.equal(cyclic.reason, 'CYCLE_DETECTED');
});

test('r87 canvas group rerun: confirms with count, enqueues in topo order, preserves review gate & skips approved', async () => {
  const nodes = [
    { id: 'n_img_1', type: 'image', x: 0, y: 0, title: '首帧1', data: { prompt: 'p1', stale: true, requireReview: true } },
    { id: 'n_img_2', type: 'image', x: 300, y: 0, title: '已审首帧', data: { prompt: 'p2', agentStatus: 'done', requireReview: true } },
    { id: 'n_vid_1', type: 'video', x: 600, y: 0, title: '视频1', data: { prompt: 'v1', agentStatus: 'failed', requireReview: true } },
  ];
  const edges = [{ id: 'e1', from: 'n_img_1', to: 'n_vid_1' }];
  const groups = [{ id: 'g1', label: '测试组<script>', nodeIds: ['n_vid_1', 'n_img_2', 'n_img_1'] }];
  const { ctx, win, byId, toasts } = makeCanvasHarness(nodes, edges, groups);

  ctx.renderNodes();
  ctx.renderGroups();
  const groupHtml = byId.get('groupsLayer').children[0].querySelector('.group-label').innerHTML;
  assert.equal(groupHtml.includes('<script>'), false);
  assert.ok(groupHtml.includes('&lt;script&gt;'));

  const queued = [];
  let confirmPrompt = '';
  win.enqueueUnifiedQueueTask = async (modality, title, prompt, options) => {
    queued.push({ modality, title, prompt, options });
    return { id: `task_${queued.length}` };
  };

  // Cancel path: 0 tasks enqueued
  const cancelled = await ctx.confirmAndRerunGroup('g1', {
    confirm: (msg) => { confirmPrompt = msg; return false; },
  });
  assert.equal(cancelled.cancelled, true);
  assert.equal(queued.length, 0);
  assert.match(confirmPrompt, /2 个节点/);

  // Confirm path: topo order [n_img_1, n_vid_1], approved n_img_2 skipped, requireReview untouched
  const res = await ctx.confirmAndRerunGroup('g1', {
    confirm: () => true,
  });
  assert.equal(res.ok, true);
  assert.deepEqual(queued.map((q) => q.options.nodeId), ['n_img_1', 'n_vid_1']);
  assert.deepEqual(queued.map((q) => q.modality), ['image', 'video']);
  assert.equal(queued[0].options.topoLayer, 0);
  assert.equal(queued[1].options.topoLayer, 1);
  assert.equal(res.skippedApproved, 1);
  assert.equal(ctx.state.nodes.find((n) => n.id === 'n_img_2').data.agentStatus, 'done');
  assert.equal(ctx.state.nodes.find((n) => n.id === 'n_img_1').data.requireReview, true);
  assert.equal(ctx.state.nodes.find((n) => n.id === 'n_vid_1').data.requireReview, true);

  // Empty group explicitly warns
  const emptyRes = await ctx.confirmAndRerunGroup('missing_group');
  assert.equal(emptyRes.ok, false);
  assert.ok(toasts.length > 0);
});

test('r87 virtualization: core & canvas keep selected, editing, and edge-endpoint offscreen nodes mounted', () => {
  // Core ESM test with preserveProtected=true even above maxInitialMount
  const grid = Array.from({ length: 100 }, (_, i) => ({
    id: `n${i}`,
    type: 'image',
    x: (i % 10) * 320,
    y: Math.floor(i / 10) * 260,
    width: 240,
    height: 160,
  }));
  grid[95].selected = true;
  grid[96].editing = true;
  grid[97].edgeEndpoint = true;
  const corePlan = planCanvasVirtualization({
    nodes: grid,
    viewport: { x: 0, y: 0, width: 800, height: 600, zoom: 1 },
    maxInitialMount: 2,
    preserveProtected: true,
  });
  const mountedSet = new Set(corePlan.mounted.map((m) => m.nodeId));
  assert.equal(mountedSet.has('n95'), true);
  assert.equal(mountedSet.has('n96'), true);
  assert.equal(mountedSet.has('n97'), true);

  // Small canvas (< 40): identical non-virtualized behavior
  const smallHarness = makeCanvasHarness(grid.slice(0, 8), [], [], { x: 0, y: 0, zoom: 1 });
  smallHarness.ctx.renderNodes();
  assert.equal(smallHarness.ctx.getLastVirtualizationPlan(), null);
  assert.equal(smallHarness.doc.querySelectorAll('.node').length, 8);
  assert.equal(smallHarness.doc.querySelectorAll('.node-virtual-placeholder').length, 0);

  // Large canvas (100 nodes): offscreen nodes degrade, selected/editing/edgeEndpoint stay full .node
  const edges = [{ id: 'e_far', from: 'n98', to: 'n99' }];
  const bigHarness = makeCanvasHarness(grid, edges, [], { x: 0, y: 0, zoom: 1 });
  bigHarness.ctx.selectedIds = new Set(['n95']);
  bigHarness.ctx.setActiveEditing({
    nodeId: 'n96',
    fieldKey: 'lens',
    isFocused: true,
    composing: false,
    draftValue: '50mm',
  });
  bigHarness.ctx.renderNodes();

  const plan = bigHarness.ctx.getLastVirtualizationPlan();
  assert.ok(plan && plan.active);
  assert.ok(plan.summary.placeholderCount > 50);

  for (const id of ['n95', 'n96', 'n98', 'n99']) {
    const el = bigHarness.doc.getElementById(`node-${id}`);
    assert.ok(el, `expected protected node ${id} to exist`);
    assert.equal(el.dataset.virtualized, undefined, `protected node ${id} must not be virtualized`);
    assert.equal(el.classList.contains('node'), true);
  }
  const farPlain = bigHarness.doc.getElementById('node-n90');
  assert.ok(farPlain);
  assert.equal(farPlain.dataset.virtualized, 'true');
  assert.equal(farPlain.classList.contains('node-virtual-placeholder'), true);
  // updateNodePatch gracefully ignores virtualized stub
  assert.equal(bigHarness.ctx.updateNodePatch('n90'), false);

  // CSS translate viewport maps cleanly to world coords (panning right => negative translate => positive world x)
  const worldRect = bigHarness.ctx.computeCanvasWorldViewportRect({ x: -600, y: -200, zoom: 2 }, 1200, 800);
  const coreRect = computeViewportWorldRect({ x: 300, y: 100, width: 1200, height: 800, zoom: 2 });
  assert.deepEqual(
    { x: worldRect.x, y: worldRect.y, w: worldRect.width, h: worldRect.height },
    { x: coreRect.x, y: coreRect.y, w: coreRect.width, h: coreRect.height },
  );
});

test('r87 debounce & rAF: saveLocal debounces 400-600ms, flushes on page close, and drag coalesces via rAF', async () => {
  const nodes = [{ id: 'n1', type: 'image', x: 100, y: 100, title: 'Img', data: {} }];
  const groups = [{ id: 'g1', label: '编组1', nodeIds: ['n1'] }];
  const { ctx, doc, win, byId, savedCount, rafQueue, flushRaf } = makeCanvasHarness(nodes, [], groups);

  let renderEdgesCalls = 0;
  let renderGroupsCalls = 0;
  let renderMinimapCalls = 0;
  let applyViewportCalls = 0;
  ctx.renderEdges = () => { renderEdgesCalls += 1; };
  ctx.renderGroups = () => { renderGroupsCalls += 1; };
  ctx.renderMinimap = () => { renderMinimapCalls += 1; };
  ctx.applyViewport = () => { applyViewportCalls += 1; };
  ctx.buildDemoProject = () => {};
  ctx.loadLocal = () => true;
  ctx.updateModeBadge = () => {};
  ctx.renderActivityLogs = () => {};
  ctx.fitCanvasView = () => {};
  ctx.undo = () => {};
  ctx.redo = () => {};
  ctx.groupSelected = () => {};
  ctx.exportCsv = () => {};
  ctx.exportJson = () => {};
  ctx.autoLayoutLR = () => {};
  ctx.runBatchTopo = () => {};
  ctx.exportContactSheetPng = () => {};
  ctx.exportTimelineSrt = () => {};
  ctx.startTimelinePlayback = () => {};
  ctx.stopTimelinePlayback = () => {};
  ctx.addNode = () => {};
  ctx.drawPreviewFrame = () => {};
  ctx.deleteNode = () => {};
  ctx.duplicateSelected = () => {};
  ctx.fmtTime = (s) => String(s);
  ctx.validateHttpUrl = () => true;
  ctx.updateAccountPill = () => {};

  // Strip auto-init tail? No, run EVENTS_SRC cleanly with minimal mocked IDs
  const noopIds = [
    'btnUndo', 'btnRedo', 'btnSnap', 'btnFit', 'btnZoomIn', 'btnZoomOut',
    'btnExportCsv', 'btnExportJson', 'btnImportJson', 'jsonFileInput', 'btnResetDemo',
    'btnAutoLayout', 'btnBatchRun', 'btnContactSheet', 'btnExportSrt', 'costPill',
    'btnLogs', 'btnCloseLogs', 'btnClearLogs', 'btnToggleInsp', 'btnCloseR3',
    'btnCancelR3', 'btnApplyR3', 'btnTlPlay', 'btnTlStop', 'btnTlSync', 'btnTlToggle',
    'btnEmptyRestore', 'btnEmptyAddScript', 'btnTlMute', 'tlRuler', 'btnSettings',
    'btnCloseSettings', 'btnCancelSettings', 'btnSaveSettings', 'minimap',
  ];
  noopIds.forEach((id) => {
    if (!byId.has(id)) {
      const el = makeMockElement('button', { id });
      byId.set(id, el);
    }
  });
  vm.runInContext(EVENTS_SRC, ctx, { filename: 'canvas/mvp-events.js' });

  // 1) Debounce window in 400-600ms
  const delayMs = ctx.getSaveDebounceState().delayMs;
  assert.ok(delayMs >= 400 && delayMs <= 600);

  // 2) Rapid burst coalesces to 0 immediate writes, then 1 flush on pagehide/beforeunload
  const before = savedCount.value;
  for (let i = 0; i < 8; i += 1) ctx.saveLocal();
  assert.equal(savedCount.value, before);
  assert.equal(ctx.getSaveDebounceState().pending, true);
  assert.equal(ctx.getSaveDebounceState().dirty, true);

  win.dispatch('pagehide');
  assert.equal(savedCount.value, before + 1);
  assert.equal(ctx.getSaveDebounceState().pending, false);
  assert.equal(ctx.getSaveDebounceState().dirty, false);

  // Subsequent beforeunload without new edits is a no-op
  win.dispatch('beforeunload');
  assert.equal(savedCount.value, before + 1);

  // 3) visibilitychange -> hidden flushes dirty write
  ctx.saveLocal();
  ctx.saveLocal();
  doc.visibilityState = 'hidden';
  doc.dispatch('visibilitychange');
  assert.equal(savedCount.value, before + 2);

  // 4) Timer debounce fires once after delay
  ctx.saveLocal();
  ctx.saveLocal();
  await new Promise((r) => setTimeout(r, delayMs + 60));
  assert.equal(savedCount.value, before + 3);

  // 5) Drag mousemove burst coalesces into 1 rAF frame (drain any init rAFs first)
  flushRaf();
  ctx.interaction = { type: 'drag', startX: 0, startY: 0, startPositions: { n1: { x: 100, y: 100 } }, moved: false };
  renderEdgesCalls = 0;
  renderGroupsCalls = 0;
  renderMinimapCalls = 0;
  for (let i = 1; i <= 5; i += 1) {
    win.dispatch('mousemove', { clientX: i * 10, clientY: i * 5 });
  }
  assert.equal(renderEdgesCalls, 0);
  assert.equal(rafQueue.length, 1);
  flushRaf();
  assert.equal(renderEdgesCalls, 1);
  assert.equal(renderGroupsCalls, 1);
  assert.equal(renderMinimapCalls, 1);
  assert.equal(ctx.state.nodes[0].x, 150);
  assert.equal(ctx.state.nodes[0].y, 125);

  // Pan burst also coalesces to 1 rAF frame
  ctx.interaction = { type: 'pan', startX: 0, startY: 0, vx: 0, vy: 0 };
  applyViewportCalls = 0;
  win.dispatch('mousemove', { clientX: 20, clientY: 10 });
  win.dispatch('mousemove', { clientX: 40, clientY: 20 });
  assert.equal(applyViewportCalls, 0);
  assert.equal(rafQueue.length, 1);
  flushRaf();
  assert.equal(applyViewportCalls, 1);

  // 6) Toolbar button #btnGroupRerun disabled with no group selected, enabled when group selected
  const btnGroupRerun = doc.getElementById('btnGroupRerun');
  assert.ok(btnGroupRerun);
  assert.equal(btnGroupRerun.disabled, true);
  ctx.selectGroup('g1');
  assert.equal(btnGroupRerun.disabled, false);
});
