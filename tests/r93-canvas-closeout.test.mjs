import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CORE_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-core.js'), 'utf-8');
const REF_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-reference.js'), 'utf-8');
const HUOBAO_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-huobao-prompt.js'), 'utf-8');
const RENDER_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-render.js'), 'utf-8');
const NODES_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-nodes.js'), 'utf-8');
const INSPECTOR_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-inspector.js'), 'utf-8');
const EVENTS_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-events.js'), 'utf-8');
const PARITY_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-yingce-parity.js'), 'utf-8');
const TIMELINE_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-timeline-editor.js'), 'utf-8');
const R18_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/studio-r18.js'), 'utf-8');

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

function makeEl(tag = 'div', opts = {}) {
  const listeners = new Map();
  let _html = '';
  const el = {
    tagName: String(tag).toUpperCase(),
    nodeType: 1,
    id: opts.id || '',
    type: opts.type || '',
    value: opts.value !== undefined ? String(opts.value) : '',
    textContent: opts.textContent !== undefined ? String(opts.textContent) : '',
    title: '',
    disabled: false,
    dataset: { ...(opts.dataset || {}) },
    style: {},
    attributes: {},
    children: [],
    parentNode: null,
    parentElement: null,
    offsetWidth: opts.offsetWidth ?? 276,
    offsetHeight: opts.offsetHeight ?? 200,
    clientWidth: opts.clientWidth ?? 1200,
    clientHeight: opts.clientHeight ?? 720,
    scrollTop: 0,
    scrollLeft: 0,
    classList: createClassList(opts.classes || []),
    get className() { return el.classList.toArray().join(' '); },
    set className(v) { el.classList = createClassList(String(v || '').split(/\s+/).filter(Boolean)); },
    get nextSibling() {
      if (!el.parentNode) return null;
      const i = el.parentNode.children.indexOf(el);
      return i >= 0 && i + 1 < el.parentNode.children.length ? el.parentNode.children[i + 1] : null;
    },
    get innerHTML() { return _html; },
    set innerHTML(val) {
      el._innerHtmlSets = (el._innerHtmlSets || 0) + 1;
      _html = String(val || '');
      el.children = [];
      if (!_html) return;
      const stack = [el];
      const tokenRe = /<(\/)?([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/g;
      let m;
      while ((m = tokenRe.exec(_html)) !== null) {
        if (m[4]) {
          const txt = m[4].trim();
          if (txt && stack.length > 0) {
            const cur = stack[stack.length - 1];
            cur.textContent = cur.textContent ? `${cur.textContent} ${txt}` : txt;
          }
          continue;
        }
        const isClose = Boolean(m[1]);
        const tagName = m[2];
        const attrs = m[3] || '';
        if (isClose) {
          if (stack.length > 1) stack.pop();
          continue;
        }
        const selfClose = /\/\s*$/.test(attrs) || ['input', 'img', 'br', 'hr'].includes(tagName.toLowerCase());
        const child = makeEl(tagName);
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
    prepend(child) {
      if (!child) return child;
      child.parentNode = el;
      child.parentElement = el;
      el.children.unshift(child);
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
    removeChild(child) {
      const idx = el.children.indexOf(child);
      if (idx >= 0) { el.children.splice(idx, 1); child.parentNode = null; child.parentElement = null; }
      return child;
    },
    replaceChild(next, old) {
      const idx = el.children.indexOf(old);
      if (idx < 0) return old;
      next.parentNode = el;
      next.parentElement = el;
      old.parentNode = null;
      old.parentElement = null;
      el.children[idx] = next;
      return old;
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
      if (k === 'class') el.className = String(v);
      if (k.startsWith('data-')) {
        const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        el.dataset[dk] = String(v);
      }
    },
    getAttribute(k) { return el.attributes[k] ?? null; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, evt = {}) {
      const list = listeners.get(type) || [];
      list.forEach((fn) => fn({ target: el, currentTarget: el, stopPropagation() {}, preventDefault() {}, ...evt }));
    },
    matches(sel) {
      return String(sel).split(',').map((s) => s.trim()).filter(Boolean).some((part) => {
        if (part.startsWith('#')) return el.id === part.slice(1);
        const comboMatch = part.match(/^([a-zA-Z0-9_-]+)?\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|([^\]]+)))?\]$/);
        if (comboMatch) {
          const tPart = comboMatch[1];
          if (tPart && tPart.toUpperCase() !== el.tagName) return false;
          const k = comboMatch[2];
          const v = comboMatch[3] !== undefined ? comboMatch[3] : comboMatch[4];
          if (k === 'type') return v === undefined ? Boolean(el.type) : el.type === v;
          if (k.startsWith('data-')) {
            const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            return v === undefined ? (dk in el.dataset) : el.dataset[dk] === v;
          }
          return v === undefined ? (k in el.attributes) : el.attributes[k] === v;
        }
        const clsMatches = part.match(/\.[a-zA-Z0-9_-]+/g) || [];
        const tagPart = part.replace(/\.[a-zA-Z0-9_-]+/g, '').trim();
        if (tagPart && tagPart.toUpperCase() !== el.tagName) return false;
        return clsMatches.every((c) => el.classList.contains(c.slice(1)));
      });
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        n.children.forEach((c) => {
          if (c.matches(sel)) out.push(c);
          walk(c);
        });
      };
      walk(el);
      return out;
    },
    querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
    closest(sel) {
      let cur = el;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    focus() {},
    select() {},
    getBoundingClientRect() {
      return opts.rect || { left: 0, top: 0, width: 1200, height: 720 };
    },
    getContext() {
      return {
        clearRect() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
        fillRect() {},
        strokeRect() {},
        save() {},
        restore() {},
        translate() {},
        scale() {},
        drawImage() {},
      };
    },
  };
  return el;
}

function makeSandbox(opts = {}) {
  const byId = new Map();
  const reg = (tag, id, extra = {}) => {
    const el = makeEl(tag, { id, ...extra });
    byId.set(id, el);
    return el;
  };
  reg('div', 'viewport', { rect: { left: 0, top: 0, width: 1200, height: 720 } });
  reg('div', 'nodesLayer');
  reg('svg', 'edgesLayer');
  reg('div', 'groupsLayer');
  reg('div', 'statsLabel');
  reg('div', 'emptyState');
  reg('div', 'inspectorBody');
  reg('div', 'minimap', { rect: opts.minimapRect || { left: 0, top: 0, width: 200, height: 140 } });
  reg('canvas', 'minimapCanvas');
  byId.get('minimapCanvas').width = 200;
  byId.get('minimapCanvas').height = 140;

  const toasts = [];
  const doc = {
    readyState: 'complete',
    activeElement: null,
    body: makeEl('body'),
    getElementById(id) {
      if (byId.has(id)) return byId.get(id);
      const findIn = (root) => {
        if (!root) return null;
        if (root.id === id) return root;
        for (const c of root.children || []) {
          const hit = findIn(c);
          if (hit) return hit;
        }
        return null;
      };
      for (const root of byId.values()) {
        const hit = findIn(root);
        if (hit) return hit;
      }
      return null;
    },
    querySelector(sel) {
      for (const root of byId.values()) {
        if (root.matches(sel)) return root;
        const hit = root.querySelector(sel);
        if (hit) return hit;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      for (const root of byId.values()) {
        if (root.matches(sel)) out.push(root);
        out.push(...root.querySelectorAll(sel));
      }
      return out;
    },
    createElement(tag) { return makeEl(tag); },
    createElementNS(_ns, tag) { return makeEl(tag); },
    addEventListener() {},
  };

  const sandbox = {
    console,
    Math, Date, JSON, Set, Map, Array, Object, Number, String, Boolean, RegExp, Error, Promise, WeakSet,
    setTimeout, clearTimeout, setInterval, clearInterval,
    requestAnimationFrame: (cb) => { cb(); return 1; },
    cancelAnimationFrame() {},
    document: doc,
    window: null,
    localStorage: { getItem: () => null, setItem() {} },
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    fetch: opts.fetch || (async () => ({ ok: true, json: async () => ({}) })),
    toast: (msg) => toasts.push(String(msg)),
    logActivity: () => {},
    saveLocal: () => {},
    pushHistory: () => {},
    syncTimelineFromGraph: () => {},
    renderTimeline: () => {},
    renderInspector: () => {},
    computeProjectCost: () => 0,
    generateDemoFrame: (seed, title) => `data:image/svg+xml,<svg>${title || seed}</svg>`,
    isApiConfigured: () => false,
    mediaCache: {},
    selectedIds: new Set(),
    historyStack: [],
    redoStack: [],
    tempWire: null,
    interaction: null,
    tlMuted: false,
    audioCtx: null,
    activeAudioEl: null,
  };
  sandbox.window = sandbox;
  sandbox.window.confirm = opts.confirm || (() => false);
  sandbox.window.innerWidth = 1280;
  sandbox.window.innerHeight = 720;
  vm.createContext(sandbox);
  vm.runInContext(CORE_SRC, sandbox, { filename: 'mvp-core.js' });
  vm.runInContext('window.state = state; window.NODE_META = NODE_META; window.activePolls = activePolls;', sandbox);
  sandbox.toast = (msg) => toasts.push(String(msg));
  sandbox.generateDemoFrame = (seed, title) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg>${title || seed}</svg>`)}`;
  vm.runInContext('toast = window.toast; generateDemoFrame = window.generateDemoFrame;', sandbox);
  vm.runInContext(REF_SRC, sandbox, { filename: 'mvp-reference.js' });
  vm.runInContext(HUOBAO_SRC, sandbox, { filename: 'mvp-huobao-prompt.js' });
  vm.runInContext(RENDER_SRC, sandbox, { filename: 'mvp-render.js' });
  vm.runInContext(NODES_SRC, sandbox, { filename: 'mvp-nodes.js' });
  return { sandbox, doc, byId, toasts };
}

test('A1: shouldDeferFullRender protects focused non-composing edits on external async triggers while keeping default r85 contract', () => {
  const { sandbox, byId } = makeSandbox();
  const focused = { nodeId: 'n1', fieldKey: 'prompt', composing: false, isFocused: true, draftValue: '草稿' };
  assert.equal(sandbox.shouldDeferFullRender(focused), false, 'default manual render retains r85 restore_focus behavior');
  assert.equal(sandbox.shouldDeferFullRender(focused, { external: true }), true);
  assert.equal(sandbox.shouldDeferFullRender(focused, { reason: 'sse' }), true);
  assert.equal(sandbox.shouldDeferFullRender(focused, { reason: 'poll' }), true);
  assert.equal(sandbox.shouldDeferFullRender(focused, { reason: 'virtualize' }), true);
  assert.equal(sandbox.shouldDeferFullRender(focused, { preserveFocus: true }), true);
  assert.equal(sandbox.shouldDeferFullRender(focused, { external: true, force: true }), false);

  sandbox.state.nodes = [
    { id: 'n1', type: 'text', x: 0, y: 0, title: 'T1', data: { prompt: 'hello' } },
    { id: 'n2', type: 'image', x: 300, y: 0, title: 'I1', data: { ratio: '16:9', lens: '35mm' } },
  ];
  sandbox.renderNodes();
  const layer = byId.get('nodesLayer');
  const clearsBefore = layer._innerHtmlSets || 0;
  const n2ElBefore = docEl(sandbox, 'node-n2');
  sandbox.setActiveEditing(focused);
  sandbox.renderNodes({ reason: 'sse' });
  assert.equal(layer._innerHtmlSets || 0, clearsBefore, 'SSE trigger must NOT wipe nodesLayer innerHTML while focused');
  assert.equal(docEl(sandbox, 'node-n2'), n2ElBefore, 'sibling DOM node must be preserved');

  // Single-node rerender must not wipe nodesLayer
  sandbox.setActiveEditing(sandbox.createEditingState());
  const ok = sandbox.rerenderSingleNode('n2');
  assert.equal(ok, true);
  assert.equal(layer._innerHtmlSets || 0, clearsBefore, 'rerenderSingleNode must not wipe nodesLayer');
});

function docEl(sb, id) {
  return sb.document.getElementById(id);
}

test('A2: confirmAndRerunGroup honors server topoLayer and marks downstream layers as waiting instead of running', async () => {
  const { sandbox } = makeSandbox();
  sandbox.state.nodes = [
    { id: 'img1', type: 'image', x: 0, y: 0, title: '图1', data: {} },
    { id: 'vid1', type: 'video', x: 300, y: 0, title: '视1', data: {} },
  ];
  sandbox.state.edges = [{ id: 'e1', from: 'img1', to: 'vid1' }];
  sandbox.state.groups = [{ id: 'g1', label: '第一幕', nodeIds: ['img1', 'vid1'] }];

  const res = await sandbox.confirmAndRerunGroup('g1', {
    confirmed: true,
    enqueue: async (_mod, _title, _prompt, opts) => ({
      id: `task_${opts.nodeId}`,
      status: opts.topoLayer > 0 ? 'queued' : 'running',
      topoLayer: opts.topoLayer,
      waitingForLayer: opts.topoLayer > 0,
    }),
  });
  assert.equal(res.ok, true);
  assert.equal(res.enqueued.length, 2);
  const vidNode = sandbox.state.nodes.find((n) => n.id === 'vid1');
  assert.equal(vidNode.data.agentStatus, 'pending');
  assert.match(vidNode.data.agentMessage, /等待前驱层/);
  assert.ok(PARITY_SRC.includes('等待前驱层'), 'queue panel must surface waiting-for-previous-layer state');
});

test('A3: renderEdges and renderGroups reuse DOM elements; renderMinimap uses nodeMap; panToMinimapPoint guards zero rect', () => {
  const { sandbox, byId } = makeSandbox();
  sandbox.state.nodes = [
    { id: 'a', type: 'image', x: 10, y: 20, title: 'A', data: {} },
    { id: 'b', type: 'video', x: 360, y: 20, title: 'B', data: {} },
  ];
  sandbox.state.edges = [{ id: 'e_ab', from: 'a', to: 'b' }];
  sandbox.state.groups = [{ id: 'g1', label: 'G1', nodeIds: ['a', 'b'] }];

  sandbox.renderEdges();
  sandbox.renderGroups();
  const svg = byId.get('edgesLayer');
  const gLayer = byId.get('groupsLayer');
  const defs1 = svg.children.find((c) => c.tagName === 'DEFS');
  const path1 = svg.children.find((c) => c.dataset.edgeId === 'e_ab');
  const box1 = gLayer.children.find((c) => c.dataset.groupId === 'g1');
  assert.ok(defs1 && path1 && box1);

  // Move node and re-render edges/groups: DOM instances must be reused!
  sandbox.state.nodes[1].x = 500;
  sandbox.renderEdges();
  sandbox.renderGroups();
  const defs2 = svg.children.find((c) => c.tagName === 'DEFS');
  const path2 = svg.children.find((c) => c.dataset.edgeId === 'e_ab');
  const box2 = gLayer.children.find((c) => c.dataset.groupId === 'g1');
  assert.equal(defs2, defs1, 'defs must be reused');
  assert.equal(path2, path1, 'edge path must be reused by edge.id');
  assert.equal(box2, box1, 'group frame must be reused by groupId');
  assert.match(box2.style.transform, /^translate\(/, 'group frame must update via transform');

  // Minimap nodeMap O(E+N)
  assert.ok(NODES_SRC.includes('const nodeMap = new Map()'), 'renderMinimap must build nodeMap');
  sandbox.renderMinimap();
  assert.ok(sandbox.window._lastMinimapTransform.scale > 0);

  // panToMinimapPoint zero-rect guard & scheduleCanvasFrame
  assert.match(PARITY_SRC, /rect\.width > 0[\s\S]*rect\.height > 0/, 'panToMinimapPoint must guard zero rect');
  assert.match(PARITY_SRC, /scheduleCanvasFrame\(\{\s*viewport:\s*true\s*\}\)/, 'panToMinimapPoint must coalesce via scheduleCanvasFrame');
});

test('A4: >5 @mention references show consistent active-5 vs overflow-N wording on video card and Inspector', () => {
  const { sandbox } = makeSandbox();
  const chars = Array.from({ length: 6 }, (_, i) => ({
    id: `c${i + 1}`,
    type: 'character_card',
    x: 0,
    y: i * 100,
    title: `角色${i + 1}`,
    data: { slotTag: `R${i + 1}`, locked: true, lockChecklist: {} },
  }));
  const vid = {
    id: 'v1',
    type: 'video',
    x: 400,
    y: 0,
    title: '视频1',
    data: { refinePrompt: '@R1 @R2 @R3 @R4 @R5 @R6', move: 'push', duration: 4 },
  };
  sandbox.state.nodes = [...chars, vid];
  sandbox.state.edges = [];

  const vBody = makeEl('div');
  sandbox.buildVideoBody(vBody, vid);
  assert.match(vBody.innerHTML, /生效 5\/5/);
  assert.match(vBody.innerHTML, /溢出 1 张未计入/);

  const insp = makeEl('div');
  sandbox.renderReferenceInspectorSection(insp, vid);
  assert.ok(insp.children.length > 0, 'inspector card must be prepended');
  const cardHtml = insp.children[0].innerHTML;
  assert.match(cardHtml, /已生效前 5 槽/);
  assert.match(cardHtml, /溢出 1 张未计入/);
  assert.match(cardHtml, /未计入/);
});

test('A5: getNodeDeleteProtection covers activePolls and running queue tasks, clearAllActivePolls cleans timers', () => {
  let clearedTimer = false;
  const { sandbox } = makeSandbox();
  sandbox.state.nodes = [
    { id: 'n_poll', type: 'video', x: 0, y: 0, title: '轮询中节点', data: {} },
    { id: 'n_q', type: 'image', x: 0, y: 0, title: '队列中节点', data: {} },
    { id: 'n_ok', type: 'text', x: 0, y: 0, title: '普通节点', data: {} },
  ];
  sandbox.activePolls.n_poll = { status: 'Veo 轮询中', elapsed: 1, timer: { fake: true } };
  const origClear = sandbox.clearInterval;
  sandbox.clearInterval = () => { clearedTimer = true; };
  sandbox.window.getRunningQueueTaskForNode = (id) => (id === 'n_q' ? { id: 'q_run_1', status: 'running' } : null);

  const gPoll = sandbox.getNodeDeleteProtection(sandbox.state.nodes[0]);
  assert.equal(gPoll.protected, true);
  assert.equal(gPoll.source, 'activePolls');
  assert.equal(sandbox.deleteNode('n_poll'), false);

  const gQ = sandbox.getNodeDeleteProtection(sandbox.state.nodes[1]);
  assert.equal(gQ.protected, true);
  assert.equal(gQ.source, 'queue');
  assert.equal(sandbox.deleteNode('n_q'), false);

  assert.equal(sandbox.getNodeDeleteProtection(sandbox.state.nodes[2]).protected, false);

  const clearedCount = sandbox.clearAllActivePolls();
  assert.equal(clearedCount, 1);
  assert.equal(clearedTimer, true);
  assert.equal(Object.keys(sandbox.activePolls).length, 0);
  sandbox.clearInterval = origClear;

  // Source wiring checks for import/reset/restore & row delete confirm & force UI
  assert.ok(EVENTS_SRC.includes('_confirmReplaceCanvasState'), 'reset/restore/import must guard protected nodes');
  assert.ok(PARITY_SRC.includes('confirmReplaceCanvasState'), 'validated JSON import must also guard protected nodes');
  assert.match(RENDER_SRC, /确认删除镜号/, 'script row delete must require confirmation');
  assert.ok(INSPECTOR_SRC.includes('btnForceDeleteProtected'), 'inspector must wire force delete secondary confirm UI');
});

test('A6: explicit data-field-key on refinePrompt/cards/storyboard and inline nodrag nowheel on audio textarea', () => {
  assert.match(NODES_SRC, /data-k="refinePrompt"\s+data-field-key="refinePrompt"/);
  assert.match(NODES_SRC, /<textarea class="textarea nodrag nowheel" data-field-key="text"/);
  assert.match(RENDER_SRC, /data-k="imgPrompt"\s+data-field-key="shot:\$\{idx\}:imgPrompt"/);
  assert.match(RENDER_SRC, /inp\.addEventListener\('input'/, 'storyboard row must debounce-write on input');
  assert.match(REF_SRC, /data-lc="appearance"\s+data-field-key="lc:appearance"/);
  assert.match(REF_SRC, /data-lc="layout"\s+data-field-key="lc:layout"/);
  assert.match(REF_SRC, /data-lc="material"\s+data-field-key="lc:material"/);
});

test('A7: prop_card registration and white-model prompt enforce zero-support-surface constraints and strip canvas proper nouns', () => {
  const { sandbox } = makeSandbox();
  assert.equal(sandbox.isReferenceNodeType('prop_card'), true);
  assert.ok(sandbox.NODE_META.prop_card, 'NODE_META.prop_card must be registered');

  sandbox.state.nodes = [
    { id: 'c1', type: 'character_card', x: 0, y: 0, title: '林默', data: { slotTag: '林默', lockChecklist: {} } },
    { id: 's1', type: 'scene_card', x: 0, y: 100, title: '雨夜巷口', data: { slotTag: '雨夜巷口', lockChecklist: {} } },
    {
      id: 'p1',
      type: 'prop_card',
      x: 0,
      y: 200,
      title: '加密芯片',
      data: sandbox.createReferenceNodeData('prop_card', {
        lockChecklist: { material: '拉丝金属', color: '冷蓝', size: '5x3cm', wear: '轻微划痕' },
        lockNotes: '林默在雨夜巷口捡到的发光芯片',
      }),
    },
  ];

  const propRes = sandbox.buildPropSheetPrompt(sandbox.state.nodes[2]);
  assert.match(propRes.prompt, /无支撑面/);
  assert.match(propRes.prompt, /无倒影/);
  assert.match(propRes.prompt, /无阴影/);
  assert.match(propRes.prompt, /no tabletop/i);
  assert.match(propRes.prompt, /no shadow/i);
  assert.match(propRes.prompt, /no reflection/i);
  assert.ok(!propRes.prompt.includes('林默'), 'character name must be stripped from prop prompt');
  assert.ok(!propRes.prompt.includes('雨夜巷口'), 'scene name must be stripped from prop prompt');
  assert.ok(propRes.warnings.length >= 2, 'stripping proper nouns must emit warnings');
});

test('A8: timeline execute/cancel, studio-r18 dynamic relay, archive buttons, bridge receipts settle, and last-frame prompt wiring', () => {
  // Timeline export execute:true + polling + cancel route
  assert.match(TIMELINE_SRC, /execute:\s*true/);
  assert.ok(!TIMELINE_SRC.includes('execute: false'));
  assert.ok(TIMELINE_SRC.includes('/cancel'));
  assert.ok(TIMELINE_SRC.includes('tlBtnCancelExport'));

  // Studio-r18 removes hardcoded clips/shot_01.mp4 and wires relay GET + confirm with role:'user'
  assert.equal(R18_SRC.includes("clips/shot_01.mp4"), false, 'hardcoded clips/shot_01.mp4 must be removed');
  assert.ok(R18_SRC.includes('/api/media/relay-tail-frame?projectId='));
  assert.ok(R18_SRC.includes('/api/media/relay-tail-frame/confirm'));
  assert.match(R18_SRC, /role:\s*'user'/);
  assert.ok(R18_SRC.includes('confirmedBy'));

  // Archive export/import buttons
  assert.ok(EVENTS_SRC.includes('/archive/export'));
  assert.ok(EVENTS_SRC.includes('/api/projects/archive/import'));
  assert.ok(EVENTS_SRC.includes('btnExportArchive'));
  assert.ok(EVENTS_SRC.includes('btnImportArchive'));

  // Bridge receipts list + settle
  assert.ok(PARITY_SRC.includes('/api/bridge/receipts'));
  assert.ok(PARITY_SRC.includes('/settle'));
  assert.ok(PARITY_SRC.includes('data-receipt-settle'));

  // Last-frame prompt generation button & distinction copy
  assert.ok(NODES_SRC.includes('/api/prompt/last-frame'));
  assert.ok(NODES_SRC.includes('同镜首帧→尾帧'));
  assert.ok(INSPECTOR_SRC.includes('btnInspGenLastFrame'));
  assert.ok(INSPECTOR_SRC.includes('跨段尾帧接力'));
});
