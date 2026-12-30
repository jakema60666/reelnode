import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CORE_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-core.js'), 'utf-8');
const EVENTS_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-events.js'), 'utf-8');
const NODES_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-nodes.js'), 'utf-8');
const REF_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-reference.js'), 'utf-8');
const RENDER_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-render.js'), 'utf-8');
const LAYOUT_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-layout.js'), 'utf-8');
const PARITY_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-yingce-parity.js'), 'utf-8');
const CSS_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-styles.css'), 'utf-8');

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

function makeMockEl(tagName = 'div', opts = {}) {
  const listeners = new Map();
  let _innerHTML = '';
  const el = {
    tagName: String(tagName).toUpperCase(),
    nodeType: 1,
    id: opts.id || '',
    type: opts.type || '',
    value: opts.value !== undefined ? String(opts.value) : '',
    textContent: opts.textContent !== undefined ? String(opts.textContent) : '',
    title: '',
    disabled: Boolean(opts.disabled),
    dataset: { ...(opts.dataset || {}) },
    style: {},
    isContentEditable: false,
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
    set className(val) { el.classList = createClassList(String(val || '').split(/\s+/).filter(Boolean)); },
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
        const child = makeMockEl(tag);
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
          else if (k === 'aria-disabled') child.attributes['aria-disabled'] = v;
          else if (k.startsWith('data-')) {
            const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            child.dataset[dk] = v;
          } else {
            child.attributes[k] = v;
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
    replaceChild(newChild, oldChild) {
      const idx = el.children.indexOf(oldChild);
      if (idx < 0) return oldChild;
      newChild.parentNode = el;
      newChild.parentElement = el;
      oldChild.parentNode = null;
      oldChild.parentElement = null;
      el.children[idx] = newChild;
      return oldChild;
    },
    removeChild(child) {
      const idx = el.children.indexOf(child);
      if (idx >= 0) el.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
      return child;
    },
    replaceWith(next) {
      if (el.parentNode) el.parentNode.replaceChild(next, el);
    },
    remove() {
      if (el.parentNode) el.parentNode.removeChild(el);
    },
    setAttribute(k, v) {
      el.attributes[k] = String(v);
      if (k === 'id') el.id = String(v);
      else if (k === 'class') el.className = String(v);
      else if (k === 'title') el.title = String(v);
      else if (k === 'disabled') el.disabled = true;
    },
    getAttribute(k) { return el.attributes[k] ?? null; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(ev) {
      const evt = { preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el, ...ev };
      (listeners.get(evt.type) || []).forEach((fn) => fn(evt));
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: el.clientWidth, height: el.clientHeight, right: el.clientWidth, bottom: el.clientHeight };
    },
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === el) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    closest() { return null; },
    focus() {},
    select() {},
    querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const parts = String(sel).split(',').map((s) => s.trim()).filter(Boolean);
      const matches = (node, s) => {
        if (!node) return false;
        const m = /^(\.[a-zA-Z0-9_-]+|#[a-zA-Z0-9_-]+|[a-zA-Z]+)?(\.[a-zA-Z0-9_-]+)*(\[[^\]]+\])?$/.exec(s);
        if (!m) {
          if (s.startsWith('.')) return node.classList.contains(s.slice(1));
          if (s.startsWith('#')) return node.id === s.slice(1);
          return node.tagName === s.toUpperCase();
        }
        const tok = s.match(/\.[a-zA-Z0-9_-]+|#[a-zA-Z0-9_-]+|\[[^\]]+\]|^[a-zA-Z]+/g) || [];
        return tok.every((t) => {
          if (t.startsWith('.')) return node.classList.contains(t.slice(1));
          if (t.startsWith('#')) return node.id === t.slice(1);
          if (t.startsWith('[')) {
            const am = /^\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]+)))?\]$/.exec(t);
            if (!am) return false;
            const attr = am[1];
            const val = am[2] !== undefined ? am[2] : (am[3] !== undefined ? am[3] : am[4]);
            if (attr === 'type') return val === undefined ? Boolean(node.type) : node.type === val;
            if (attr.startsWith('data-')) {
              const dk = attr.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
              return val === undefined ? node.dataset[dk] !== undefined : String(node.dataset[dk]) === val;
            }
            return val === undefined ? node.attributes[attr] !== undefined : node.attributes[attr] === val;
          }
          return node.tagName === t.toUpperCase();
        });
      };
      const out = [];
      const walk = (n) => {
        (n.children || []).forEach((c) => {
          if (parts.some((p) => matches(c, p))) out.push(c);
          walk(c);
        });
      };
      walk(el);
      return out;
    },
  };
  return el;
}

function makeRenderHarness(nodes, edges = [], groups = [], viewport = { x: 0, y: 0, zoom: 1 }) {
  const byId = new Map();
  const makeTracked = (tag, id, opts = {}) => {
    const e = makeMockEl(tag, { id, ...opts });
    byId.set(id, e);
    return e;
  };
  makeTracked('div', 'viewport', { clientWidth: 1000, clientHeight: 600 });
  makeTracked('div', 'world');
  makeTracked('div', 'gridLayer');
  makeTracked('div', 'groupsLayer');
  makeTracked('div', 'nodesLayer');
  makeTracked('svg', 'edgesLayer');
  makeTracked('span', 'zoomLabel');
  makeTracked('span', 'statsLabel');
  makeTracked('span', 'saveIndicator');
  makeTracked('div', 'emptyState');

  const docListeners = new Map();
  const winListeners = new Map();
  const toasts = [];
  const logs = [];
  const rafQueue = [];

  const doc = {
    body: makeMockEl('body'),
    activeElement: null,
    visibilityState: 'visible',
    createElement: (tag) => makeMockEl(tag),
    createElementNS: (_ns, tag) => makeMockEl(tag),
    getElementById(id) {
      if (byId.has(id)) return byId.get(id);
      if (String(id).startsWith('node-')) {
        return byId.get('nodesLayer').children.find((c) => c.id === id) || null;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      byId.get('nodesLayer').querySelectorAll(sel).forEach((x) => out.push(x));
      return out;
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatch(type, ev = {}) {
      (docListeners.get(type) || []).forEach((fn) => fn(ev));
    },
  };

  const win = {
    innerWidth: 1000,
    innerHeight: 600,
    confirm: () => false,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    dispatch(type, ev = {}) {
      (winListeners.get(type) || []).forEach((fn) => fn(ev));
    },
  };

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    requestAnimationFrame: (cb) => { const id = rafQueue.length + 1; rafQueue.push({ id, cb }); return id; },
    cancelAnimationFrame: () => {},
    Date,
    Math,
    JSON,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Promise,
    document: doc,
    window: win,
    location: { protocol: 'file:', origin: '' },
    localStorage: {
      store: new Map(),
      getItem(k) { return this.store.has(k) ? this.store.get(k) : null; },
      setItem(k, v) { this.store.set(k, String(v)); },
    },
    NODE_META: {
      script: { label: '分镜', color: '#38bdf8', width: 320 },
      text: { label: '文本', color: '#a78bfa', width: 260 },
      image: { label: '图像', color: '#22d3ee', width: 276 },
      video: { label: '视频', color: '#f472b6', width: 276 },
      audio: { label: '音频', color: '#34d399', width: 260 },
      compose: { label: '合成', color: '#fbbf24', width: 260 },
      character_card: { label: '角色卡', color: '#fb923c', width: 260 },
      scene_card: { label: '场景卡', color: '#60a5fa', width: 260 },
    },
    DEFAULT_NODE_HEIGHTS: { image: 200, video: 200, script: 220, text: 180 },
    state: { nodes, edges, groups, timelineOrder: [], viewport, snapToGrid: false, nextId: 100 },
    settings: {},
    selectedIds: new Set(),
    mediaCache: {},
    activePolls: {},
    interaction: null,
    tempWire: null,
    MAX_OMNI_REFS: 5,
    CAMERA_MOVES: [{ id: 'push', label: '推镜' }],
    GEMINI_VIDEO_PRESETS: [{ id: 'veo-3.1-generate-preview', label: 'Veo 3.1', family: 'veo' }],
    TTS_VOICES: ['Kore'],
    STYLE_PRESETS: ['电影感'],
    TEXT_TEMPLATES: [],
    SHOT_SIZES: ['MS'],
    escapeHtml: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    escapeAttr: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    isApiConfigured: () => false,
    generateDemoFrame: () => 'data:image/svg+xml,<svg/>',
    toast: (m) => toasts.push(m),
    logActivity: (m, lvl) => logs.push({ m, lvl }),
    pushHistory: () => {},
    saveLocal: () => {},
    revokeNodeMedia: () => {},
    syncTimelineFromGraph: () => {},
    renderTimeline: () => {},
    renderMinimap: () => {},
    renderInspector: () => {},
    computeProjectCost: () => {},
    resolveOrderedReferencesForNode: () => ([
      { nodeId: 'c1', type: 'character_card', slot: '林默', title: '林默', tag: '[图1]', kindLabel: '角色', source: 'edge', sourceLabel: '连线' },
    ]),
    buildScriptBody: (body) => { body.appendChild(makeMockEl('div')); },
    buildTextBody: (body) => { body.appendChild(makeMockEl('div')); },
    buildImageBody: (body) => { body.appendChild(makeMockEl('div')); },
    buildVideoBody: (body) => { body.appendChild(makeMockEl('div', { classes: ['omni-box'] })); },
    buildAudioBody: (body) => { body.appendChild(makeMockEl('div')); },
    buildComposeBody: (body) => { body.appendChild(makeMockEl('div')); },
    snapVal: (v) => v,
    uid: (p) => `${p}_${Date.now()}`,
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(LAYOUT_SRC, ctx, { filename: 'canvas/mvp-layout.js' });
  vm.runInContext(RENDER_SRC, ctx, { filename: 'canvas/mvp-render.js' });
  const flushRaf = () => {
    const batch = rafQueue.splice(0, rafQueue.length);
    batch.forEach((x) => x.cb(Date.now()));
  };
  return { ctx, doc, win, byId, toasts, logs, rafQueue, flushRaf, sandbox };
}

test('r90-1: old coarse minimap click listener removed; exact panToMinimapPoint retained', () => {
  assert.equal(EVENTS_SRC.includes('-fx * 1100 + 260'), false, 'old coarse minimap X jump must be deleted');
  assert.equal(EVENTS_SRC.includes('-fy * 700 + 180'), false, 'old coarse minimap Y jump must be deleted');
  assert.equal(
    /getElementById\(['"]minimap['"]\)\.addEventListener\(['"]click['"]/.test(EVENTS_SRC),
    false,
    'old minimap click listener must be deleted from mvp-events.js',
  );
  assert.ok(PARITY_SRC.includes('const panToMinimapPoint ='), 'exact panToMinimapPoint must remain in mvp-yingce-parity.js');
});

test('r90-2: enqueueLocalTask preserves group rerun metadata and planGroupRerun cache avoids redundant topo sorts', () => {
  // Static check: enqueueLocalTask extracts & forwards groupId/topoLayer/source/reason
  for (const key of ['groupId', 'topoLayer', 'source', 'reason']) {
    assert.ok(PARITY_SRC.includes(`${key}: meta`), `enqueueLocalTask must store ${key} on local task object`);
    assert.ok(
      new RegExp(`${key}:\\s*(?:meta[A-Z]\\w*)\\s*!==?\\s*undefined|${key}:\\s*meta[A-Z]\\w*\\s*\\|\\|\\s*undefined`).test(PARITY_SRC),
      `enqueueLocalTask must forward ${key} in POST /api/queue body`,
    );
  }
  assert.ok(RENDER_SRC.includes('getCachedGroupRerunPlan('), 'renderGroups must use cached planGroupRerun');
  assert.ok(EVENTS_SRC.includes('getCachedGroupRerunPlan'), 'syncGroupRerunToolbarState must prefer cached planGroupRerun');

  // Behavioral check: cache hit on pure drag move (x/y change), invalidate on stale/agentStatus/edges/groups change
  const nodes = [
    { id: 'n1', type: 'image', x: 0, y: 0, title: 'Img1', data: { stale: true } },
    { id: 'n2', type: 'video', x: 300, y: 0, title: 'Vid1', data: {} },
  ];
  const edges = [{ id: 'e1', from: 'n1', to: 'n2' }];
  const groups = [{ id: 'g1', label: '第一组', nodeIds: ['n1', 'n2'] }];
  const { ctx } = makeRenderHarness(nodes, edges, groups);

  ctx.renderGroups();
  const s1 = ctx.getGroupRerunCacheStats();
  assert.equal(s1.misses, 2, 'initial renderGroups computes full + stale plans once each');

  // Simulate dragging node position only -> must hit cache, 0 new misses
  nodes[0].x += 50;
  nodes[0].y += 25;
  ctx.renderGroups();
  const s2 = ctx.getGroupRerunCacheStats();
  assert.equal(s2.misses, s1.misses, 'dragging node x/y must not invalidate planGroupRerun cache');
  assert.equal(s2.hits, s1.hits + 2, 'drag frame must reuse both cached plans');

  // Mutate stale -> must invalidate cache
  nodes[1].data.stale = true;
  ctx.renderGroups();
  const s3 = ctx.getGroupRerunCacheStats();
  assert.equal(s3.misses, s2.misses + 2, 'changing stale must invalidate cache');

  // Mutate agentStatus -> must invalidate cache
  nodes[0].data.agentStatus = 'done';
  ctx.renderGroups();
  const s4 = ctx.getGroupRerunCacheStats();
  assert.equal(s4.misses, s3.misses + 2, 'changing agentStatus must invalidate cache');

  // Mutate edges -> must invalidate cache
  edges.length = 0;
  ctx.renderGroups();
  const s5 = ctx.getGroupRerunCacheStats();
  assert.equal(s5.misses, s4.misses + 2, 'changing edges must invalidate cache');

  // Mutate groups -> must invalidate cache
  groups[0].label = '第一组(改)';
  ctx.renderGroups();
  const s6 = ctx.getGroupRerunCacheStats();
  assert.equal(s6.misses, s5.misses + 2, 'changing groups must invalidate cache');
});

test('r90-3: incremental virtualization avoids innerHTML wipe and pan/zoom/wheel/pinch coalesce via scheduleCanvasFrame', () => {
  assert.ok(RENDER_SRC.includes('function applyIncrementalVirtualization('), 'incremental virtualization helper must exist');
  assert.ok(RENDER_SRC.includes('if (!applyIncrementalVirtualization()) renderNodes();'), 'scheduleVirtualizationRender must use incremental virtualization');
  assert.ok(EVENTS_SRC.includes("document.getElementById('btnZoomIn').addEventListener('click', () => {\n    state.viewport.zoom = Math.min(2, state.viewport.zoom * 1.15); scheduleCanvasFrame({ viewport: true });"), 'btnZoomIn must use scheduleCanvasFrame');
  assert.ok(EVENTS_SRC.includes("document.getElementById('btnZoomOut').addEventListener('click', () => {\n    state.viewport.zoom = Math.max(0.12, state.viewport.zoom * 0.85); scheduleCanvasFrame({ viewport: true });"), 'btnZoomOut must use scheduleCanvasFrame');
  assert.equal((EVENTS_SRC.match(/scheduleCanvasFrame\(\{\s*viewport:\s*true\s*\}\)/g) || []).length >= 5, true, 'pan, touch pan, pinch, wheel, zoomIn/Out must use scheduleCanvasFrame');

  // Behavioral check: 45 nodes spread across world; pan right keeps overlapping mounted node DOM identity intact,
  // mounts newly-entering node, and downgrades leaving node to placeholder without clearing layer.innerHTML
  const nodes = Array.from({ length: 45 }, (_, i) => ({
    id: `n${i}`,
    type: 'image',
    x: i * 400,
    y: 0,
    title: `Node ${i}`,
    data: {},
  }));
  const { ctx, byId } = makeRenderHarness(nodes, [], [], { x: 0, y: 0, zoom: 1 });
  ctx.renderNodes();
  const layer = byId.get('nodesLayer');
  const stayElBefore = layer.children.find((c) => c.id === 'node-n3');
  const leaveElBefore = layer.children.find((c) => c.id === 'node-n0');
  const enterElBefore = layer.children.find((c) => c.id === 'node-n6');
  assert.equal(stayElBefore.dataset.virtualized, undefined);
  assert.equal(leaveElBefore.dataset.virtualized, undefined);
  assert.equal(enterElBefore.dataset.virtualized, 'true');

  // Pan viewport to show world x=1600..2600 (near overscan x=1200..3000):
  // n0 (0..276) leaves, n3 (1200..1476) stays in overscan, n6 (2400..2676) enters
  ctx.state.viewport.x = -1600;
  const ok = ctx.applyIncrementalVirtualization();
  assert.equal(ok, true);

  const stayElAfter = layer.children.find((c) => c.id === 'node-n3');
  const leaveElAfter = layer.children.find((c) => c.id === 'node-n0');
  const enterElAfter = layer.children.find((c) => c.id === 'node-n6');
  assert.equal(stayElAfter === stayElBefore, true, 'already-mounted visible node must keep its DOM element (no full innerHTML rebuild)');
  assert.equal(leaveElAfter.dataset.virtualized, 'true', 'node leaving viewport must degrade to placeholder');
  assert.equal(enterElAfter.dataset.virtualized, undefined, 'node entering viewport must mount full DOM');
});

test('r90-4: refinePrompt included in getNodePromptText, video top ref-slot-bar removed, demo poll uses updateNodePatch', () => {
  // 1) refinePrompt in getNodePromptText
  const refFnStart = REF_SRC.indexOf('function getNodePromptText(');
  assert.ok(refFnStart >= 0);
  const refFnBody = REF_SRC.slice(refFnStart, REF_SRC.indexOf('\nfunction ', refFnStart + 10));
  assert.ok(refFnBody.includes('node.data.refinePrompt'), 'getNodePromptText must include node.data.refinePrompt');
  const refCtx = vm.createContext({});
  vm.runInContext(refFnBody, refCtx);
  const promptText = refCtx.getNodePromptText({ data: { refinePrompt: '@林默 推近镜头' } });
  assert.ok(promptText.includes('@林默'), 'refinePrompt @mention must be returned by getNodePromptText');

  // 2) video node skips duplicate top ref-slot-bar
  const { ctx } = makeRenderHarness([
    { id: 'v1', type: 'video', x: 0, y: 0, title: 'Vid', data: {} },
    { id: 'i1', type: 'image', x: 0, y: 0, title: 'Img', data: {} },
  ]);
  assert.equal(ctx.buildRefSlotBarEl({ id: 'v1', type: 'video' }), null, 'video node must not render duplicate top ref-slot-bar');
  assert.ok(ctx.buildRefSlotBarEl({ id: 'i1', type: 'image' }), 'image node must keep ref-slot-bar');

  // updateNodePatch also removes any stale lingering .ref-slot-bar on video nodes
  ctx.renderNodes();
  const vidEl = ctx.document.getElementById('node-v1');
  const staleSlot = makeMockEl('div', { classes: ['ref-slot-bar'] });
  vidEl.appendChild(staleSlot);
  assert.ok(vidEl.querySelector('.ref-slot-bar'));
  ctx.updateNodePatch('v1');
  assert.equal(vidEl.querySelector('.ref-slot-bar'), null, 'updateNodePatch must remove lingering ref-slot-bar on video node');

  // 3) Contract updated (R101A): fake demo video poll was removed from buildVideoBody [data-act=gen];
  // clicking generate now reports honestly without starting a fake poll or writing fake takes/frames.
  const genIdx = NODES_SRC.indexOf("body.querySelector('[data-act=gen]').addEventListener('click'");
  const genEnd = NODES_SRC.indexOf('function _resolveSafeLocalBaseForNodes(', genIdx);
  assert.ok(genIdx >= 0 && genEnd > genIdx, 'video gen click handler must exist');
  const genBlock = NODES_SRC.slice(genIdx, genEnd);
  assert.equal(genBlock.includes('activePolls[node.id] ='), false, 'video gen must not start fake demo poll');
  assert.ok(genBlock.includes('未启动假轮询'), 'video gen must honestly report no fake poll');
  assert.equal(/^\s*renderNodes\(\);\s*$/m.test(genBlock), false, 'video gen must not unconditionally call full renderNodes()');
});

test('r90-5: delete protection blocks claimed/in_progress/awaiting_review nodes on button, Delete key, and deleteNode', () => {
  // Static assertions for Delete key guard + disabled CSS
  assert.ok(EVENTS_SRC.includes('getNodeDeleteProtection'), 'Delete/Backspace handler must consult getNodeDeleteProtection');
  assert.ok(EVENTS_SRC.includes("e.preventDefault()"), 'Delete/Backspace handler must preventDefault when blocking protected node');
  assert.ok(CSS_SRC.includes('.node-icon-btn.del:disabled'), 'CSS must style disabled delete button');

  // Behavioral check: load deleteNode + buildCanvasNodeEl + updateNodePatch
  const nodes = [
    { id: 'n_claimed', type: 'image', x: 0, y: 0, title: '已领任务', data: { agentStatus: 'claimed' } },
    { id: 'n_run', type: 'video', x: 300, y: 0, title: '运行中镜头', data: { agentStatus: 'in_progress' } },
    { id: 'n_rev', type: 'image', x: 600, y: 0, title: '待审片镜头', data: { agentStatus: 'awaiting_review' } },
    { id: 'n_done', type: 'image', x: 900, y: 0, title: '已完成镜头', data: { agentStatus: 'done' } },
  ];
  const { ctx, toasts } = makeRenderHarness(nodes);
  // Extract delete protection & deleteNode from mvp-nodes.js
  const delStart = NODES_SRC.indexOf('const PROTECTED_DELETE_STATUSES =');
  const delEnd = NODES_SRC.indexOf('function addNode(', delStart);
  vm.runInContext(NODES_SRC.slice(delStart, delEnd), ctx, { filename: 'canvas/mvp-nodes.js#deleteGuard' });

  for (const id of ['n_claimed', 'n_run', 'n_rev']) {
    const n = ctx.state.nodes.find((x) => x.id === id);
    const guard = ctx.getNodeDeleteProtection(n);
    assert.equal(guard.protected, true, `${id} must be protected`);
    assert.match(guard.confirmMessage, /二次确认/);
    assert.equal(ctx.deleteNode(id), false, `${id} must be blocked from deletion`);
    assert.ok(ctx.state.nodes.some((x) => x.id === id), `${id} must remain in state`);
  }
  assert.ok(toasts.length >= 3);

  // Force delete with declined confirm stays blocked
  assert.equal(ctx.deleteNode('n_run', { force: true, confirm: () => false }), false);
  assert.ok(ctx.state.nodes.some((x) => x.id === 'n_run'));

  // Render buttons: protected nodes disabled, done node enabled
  ctx.renderNodes();
  assert.equal(ctx.document.getElementById('node-n_claimed').querySelector('.del').disabled, true);
  assert.equal(ctx.document.getElementById('node-n_run').querySelector('.del').disabled, true);
  assert.equal(ctx.document.getElementById('node-n_rev').querySelector('.del').disabled, true);
  assert.equal(ctx.document.getElementById('node-n_done').querySelector('.del').disabled, false);

  // Live transition awaiting_review -> done unlocks delete button via updateNodePatch
  ctx.state.nodes.find((x) => x.id === 'n_rev').data.agentStatus = 'done';
  ctx.updateNodePatch('n_rev');
  assert.equal(ctx.document.getElementById('node-n_rev').querySelector('.del').disabled, false);

  // Unprotected node deletes cleanly
  assert.equal(ctx.deleteNode('n_done'), true);
  assert.equal(ctx.state.nodes.some((x) => x.id === 'n_done'), false);
});

test('r90-6: three-state save indicator shows 保存中… during debounce, 已保存 HH:MM on success, and red on failure', async () => {
  assert.ok(CSS_SRC.includes('.save-pill.is-saving'), 'CSS must define .save-pill.is-saving');
  assert.ok(CSS_SRC.includes('.save-pill.is-error'), 'CSS must define .save-pill.is-error');
  assert.ok(CSS_SRC.includes('#f87171'), 'CSS error save pill must be red');

  const ind = makeMockEl('span', { id: 'saveIndicator', classes: ['save-pill'] });
  let shouldFailWrite = false;
  const storage = {
    getItem: () => null,
    setItem: () => { if (shouldFailWrite) throw new Error('QuotaExceededError'); },
  };
  const ctx = vm.createContext({
    console,
    Date,
    JSON,
    Math,
    String,
    Number,
    Boolean,
    setTimeout,
    clearTimeout,
    STORAGE_KEY: 'rn_test_r90',
    state: { nodes: [], edges: [], groups: [], timelineOrder: [], viewport: { x: 0, y: 0, zoom: 1 }, snapToGrid: false, nextId: 1 },
    localStorage: storage,
    document: {
      visibilityState: 'visible',
      getElementById: (id) => (id === 'saveIndicator' ? ind : null),
      addEventListener: () => {},
    },
    window: { addEventListener: () => {} },
  });

  // Load setSaveIndicatorState + saveLocal from mvp-core.js
  const coreStart = CORE_SRC.indexOf('function setSaveIndicatorState(');
  const coreEnd = CORE_SRC.indexOf('function loadLocal(', coreStart);
  vm.runInContext(CORE_SRC.slice(coreStart, coreEnd), ctx, { filename: 'canvas/mvp-core.js#save' });

  // Load debounce wrapper from mvp-events.js
  const evStart = EVENTS_SRC.indexOf('const SAVE_DEBOUNCE_MS =');
  const evEnd = EVENTS_SRC.indexOf('// ===== P1: rAF frame coalescing', evStart);
  vm.runInContext(EVENTS_SRC.slice(evStart, evEnd), ctx, { filename: 'canvas/mvp-events.js#debounce' });
  ctx.installSaveLocalDebounce();

  // 1) Debounce pending -> 保存中…
  ctx.saveLocal();
  assert.equal(ind.textContent, '保存中…');
  assert.equal(ind.dataset.saveState, 'saving');
  assert.equal(ind.classList.contains('is-saving'), true);

  // 2) Flush success -> 已保存 HH:MM
  ctx.flushSaveLocal();
  assert.match(ind.textContent, /^已保存 \d{2}:\d{2}$/);
  assert.equal(ind.dataset.saveState, 'saved');
  assert.equal(ind.classList.contains('is-saved'), true);

  // 3) Failure -> red error text
  shouldFailWrite = true;
  ctx.saveLocal();
  assert.equal(ind.textContent, '保存中…');
  ctx.flushSaveLocal();
  assert.match(ind.textContent, /保存失败/);
  assert.equal(ind.dataset.saveState, 'error');
  assert.equal(ind.classList.contains('is-error'), true);
  assert.equal(ind.style.color, '#f87171');
});
