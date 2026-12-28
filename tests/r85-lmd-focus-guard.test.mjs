import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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

function matchesSimpleSelector(el, sel) {
  const s = sel.trim();
  if (!el || !s) return false;
  if (s === '[contenteditable="true"]') {
    return Boolean(el.isContentEditable || (el.getAttribute && el.getAttribute('contenteditable') === 'true'));
  }
  if (s.startsWith('.')) {
    return Boolean(el.classList && el.classList.contains(s.slice(1)));
  }
  if (s.startsWith('#')) {
    return el.id === s.slice(1);
  }
  if (/^[a-zA-Z0-9_-]+$/.test(s)) {
    return String(el.tagName || '').toUpperCase() === s.toUpperCase();
  }
  if (s.startsWith('[data-k=')) {
    const m = /^\[data-k="?([^"\]]+)"?\]$/.exec(s);
    return Boolean(m && el.dataset && el.dataset.k === m[1]);
  }
  if (s === '[data-k]') {
    return Boolean(el.dataset && el.dataset.k !== undefined);
  }
  if (s === '.node-header .node-title') {
    return matchesSimpleSelector(el, '.node-title') && Boolean(el.parentElement && el.parentElement.classList && el.parentElement.classList.contains('node-header'));
  }
  if (s === '.node-header input') {
    return matchesSimpleSelector(el, 'input') && Boolean(el.closest && el.closest('.node-header'));
  }
  if (s === 'tbody tr') {
    return matchesSimpleSelector(el, 'tr');
  }
  return false;
}

function parseTinyHtmlInto(parent, html) {
  const stack = [parent];
  const tokenRe = /<(\/)?([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/g;
  let m;
  while ((m = tokenRe.exec(html)) !== null) {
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
    const attrRe = /([a-zA-Z0-9_-]+)\s*=\s*"([^"]*)"/g;
    let am;
    while ((am = attrRe.exec(attrs)) !== null) {
      const k = am[1];
      const v = am[2];
      if (k === 'class') child.className = v;
      else if (k === 'id') child.id = v;
      else if (k === 'type') child.type = v;
      else if (k === 'value') child.value = v;
      else if (k === 'title') child.title = v;
      else if (k === 'style') {
        v.split(';').forEach((pair) => {
          const idx = pair.indexOf(':');
          if (idx > 0) child.style[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
        });
      } else if (k.startsWith('data-')) {
        const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        child.dataset[dk] = v;
      }
    }
    stack[stack.length - 1].appendChild(child);
    if (!selfClose) stack.push(child);
  }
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
    dataset: { ...(opts.dataset || {}) },
    style: {},
    isContentEditable: Boolean(opts.isContentEditable),
    scrollTop: opts.scrollTop || 0,
    scrollLeft: opts.scrollLeft || 0,
    scrollHeight: opts.scrollHeight || 0,
    clientHeight: opts.clientHeight || 0,
    selectionStart: opts.selectionStart !== undefined ? opts.selectionStart : null,
    selectionEnd: opts.selectionEnd !== undefined ? opts.selectionEnd : null,
    selectionDirection: opts.selectionDirection || 'none',
    children: [],
    parentNode: null,
    parentElement: null,
    focusCalls: 0,
    selectionCalls: [],
    classList: createClassList(opts.classes || []),
    get className() { return el.classList.toArray().join(' '); },
    set className(val) {
      el.classList = createClassList(String(val || '').split(/\s+/).filter(Boolean));
    },
    get innerHTML() { return _innerHTML; },
    set innerHTML(val) {
      _innerHTML = String(val || '');
      if (_innerHTML === '') {
        el._onClear?.();
        el.children = [];
      } else {
        el.children = [];
        el.textContent = '';
        parseTinyHtmlInto(el, _innerHTML);
      }
    },
    get nextSibling() {
      if (!el.parentNode) return null;
      const idx = el.parentNode.children.indexOf(el);
      return idx >= 0 && idx + 1 < el.parentNode.children.length ? el.parentNode.children[idx + 1] : null;
    },
    setAttribute(k, v) {
      if (k === 'id') el.id = String(v);
      else if (k === 'class') el.className = String(v);
      else if (k === 'contenteditable') el.isContentEditable = String(v) === 'true';
    },
    getAttribute(k) {
      if (k === 'id') return el.id;
      if (k === 'contenteditable') return el.isContentEditable ? 'true' : null;
      return null;
    },
    appendChild(child) {
      if (!child) return child;
      child.parentNode = el;
      child.parentElement = el;
      el.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      if (!child) return child;
      child.parentNode = el;
      child.parentElement = el;
      const idx = ref ? el.children.indexOf(ref) : -1;
      if (idx >= 0) el.children.splice(idx, 0, child);
      else el.children.push(child);
      return child;
    },
    remove() {
      if (!el.parentNode) return;
      const idx = el.parentNode.children.indexOf(el);
      if (idx >= 0) el.parentNode.children.splice(idx, 1);
      el.parentNode = null;
      el.parentElement = null;
    },
    replaceWith(next) {
      if (!el.parentNode) return;
      const idx = el.parentNode.children.indexOf(el);
      if (idx >= 0) {
        next.parentNode = el.parentNode;
        next.parentElement = el.parentNode;
        el.parentNode.children.splice(idx, 1, next);
      }
      el.parentNode = null;
      el.parentElement = null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(type, ev = {}) {
      const event = { target: el, stopPropagation() {}, preventDefault() {}, ...ev };
      let cur = el;
      while (cur) {
        const fns = cur._listeners?.get(type) || [];
        fns.forEach((fn) => fn(event));
        cur = cur.parentElement;
      }
    },
    _listeners: listeners,
    closest(selectorList) {
      const sels = String(selectorList || '').split(',').map((s) => s.trim()).filter(Boolean);
      let cur = el;
      while (cur) {
        if (sels.some((s) => matchesSimpleSelector(cur, s))) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelectorAll(selectorList) {
      const sels = String(selectorList || '').split(',').map((s) => s.trim()).filter(Boolean);
      const out = [];
      const walk = (node) => {
        for (const ch of node.children || []) {
          if (sels.some((s) => matchesSimpleSelector(ch, s))) out.push(ch);
          walk(ch);
        }
      };
      walk(el);
      return out;
    },
    querySelector(sel) {
      return el.querySelectorAll(sel)[0] || null;
    },
    focus() {
      el.focusCalls += 1;
    },
    select() {},
    setSelectionRange(start, end, dir = 'none') {
      el.selectionStart = start;
      el.selectionEnd = end;
      el.selectionDirection = dir;
      el.selectionCalls.push({ start, end, dir });
    },
  };
  return el;
}

function loadRenderSandbox(initialNodes = []) {
  const nodesLayer = makeMockElement('div', { id: 'nodesLayer' });
  const elementsById = new Map([['nodesLayer', nodesLayer]]);
  const scheduled = [];
  let clearCount = 0;

  nodesLayer._onClear = () => {
    clearCount += 1;
    // Simulate real browser firing focusout on removed focused input
    const focused = nodesLayer.querySelectorAll('textarea, input, select').find((x) => x._simulatedFocused);
    if (focused) {
      focused._simulatedFocused = false;
      focused.dispatchEvent('focusout');
    }
    for (const [k] of elementsById) {
      if (k.startsWith('node-')) elementsById.delete(k);
    }
  };

  const origAppend = nodesLayer.appendChild.bind(nodesLayer);
  nodesLayer.appendChild = (child) => {
    if (child && child.id) elementsById.set(child.id, child);
    return origAppend(child);
  };

  const escapeHtml = (s) => String(s == null ? '' : s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

  const sandbox = {
    console,
    Math,
    Date,
    Set,
    Map,
    WeakSet,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    JSON,
    parseInt,
    parseFloat,
    setTimeout(fn) {
      scheduled.push(fn);
      return scheduled.length;
    },
    clearTimeout() {},
    requestAnimationFrame() {},
    escapeHtml,
    escapeAttr: escapeHtml,
    NODE_META: {
      text: { label: '文本', color: '#38bdf8', width: 280 },
      image: { label: '图像', color: '#818cf8', width: 280 },
      video: { label: '视频', color: '#a78bfa', width: 300 },
      script: { label: '剧本', color: '#f59e0b', width: 560 },
      audio: { label: '音频', color: '#10b981', width: 260 },
      compose: { label: '合成', color: '#f43f5e', width: 260 },
    },
    STYLE_PRESETS: ['电影感'],
    TEXT_TEMPLATES: [],
    SHOT_SIZES: ['MS', 'CU'],
    CAMERA_MOVES: [{ id: 'push', label: '推进' }],
    mediaCache: {},
    settings: {},
    selectedIds: new Set(),
    interaction: null,
    tempWire: null,
    state: {
      nodes: initialNodes.map((n) => ({ ...n, data: { ...(n.data || {}) } })),
      edges: [],
      groups: [],
      timelineOrder: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    },
    window: {
      getComputedStyle() { return { overflowY: 'visible' }; },
    },
    document: {
      getElementById(id) {
        if (elementsById.has(id)) return elementsById.get(id);
        return nodesLayer.children.find((ch) => ch.id === id) || null;
      },
      createElement(tag) { return makeMockElement(tag); },
      createElementNS(_ns, tag) { return makeMockElement(tag); },
      querySelectorAll(sel) {
        if (sel === '.node') return nodesLayer.children.filter((ch) => ch.classList.contains('node'));
        return nodesLayer.querySelectorAll(sel);
      },
    },
    saveLocal() {},
    pushHistory() {},
    renderEdges() {},
    renderGroups() {},
    renderTimeline() {},
    renderMinimap() {},
    renderInspector() {},
    computeProjectCost() {},
    syncTimelineFromGraph() {},
    toast() {},
    logActivity() {},
    copyText() {},
    isApiConfigured() { return false; },
    generateDemoFrame() { return 'data:image/png;base64,DEMO'; },
    clearNodeStaleFlag() {},
    resolveOrderedReferencesForNode() { return []; },
    buildAudioBody() {},
    buildComposeBody() {},
  };

  // Override buildTextBody after vm load? No, mvp-render.js defines buildTextBody which assigns innerHTML.
  // Provide a structured textarea node right after buildTextBody so we can inspect focus/value/selection/classes.
  vm.createContext(sandbox);
  vm.runInContext(RENDER_SRC, sandbox, { filename: 'canvas/mvp-render.js' });

  sandbox.buildTextBody = function mockBuildTextBody(body, node) {
    const ta = makeMockElement('textarea', {
      value: node.data.prompt || '',
      dataset: { fieldKey: 'prompt' },
      classes: ['textarea', 'nodrag', 'nowheel'],
    });
    const wrap = makeMockElement('div', { classes: ['shot-table-wrap'] });
    body.appendChild(ta);
    body.appendChild(wrap);
  };

  const origBuildImage = sandbox.buildImageBody;
  sandbox.buildImageBody = function mockBuildImageBody(body, node) {
    const inp = makeMockElement('input', {
      type: 'text',
      value: node.data.lens || '35mm',
      dataset: { k: 'lens', fieldKey: 'lens' },
    });
    const sel = makeMockElement('select', {
      value: node.data.ratio || '16:9',
      dataset: { k: 'ratio', fieldKey: 'ratio' },
    });
    body.appendChild(inp);
    body.appendChild(sel);
    void origBuildImage;
  };

  return {
    ctx: sandbox,
    nodesLayer,
    getClearCount: () => clearCount,
    flushTimers() {
      while (scheduled.length > 0) {
        const fn = scheduled.shift();
        fn();
      }
    },
  };
}

test('pure focus guard state transitions: focus -> compositionstart -> input -> compositionend -> blur', () => {
  const { ctx } = loadRenderSandbox();
  let s = ctx.createEditingState();
  assert.equal(s.nodeId, null);
  assert.equal(s.composing, false);
  assert.equal(s.isFocused, false);

  s = ctx.captureEditingSnapshot(s, 'focus', {
    nodeId: 'n1',
    fieldKey: 'prompt',
    selectionStart: 2,
    selectionEnd: 2,
    draftValue: '雨夜',
    updatedAt: 100,
  });
  assert.equal(s.isFocused, true);
  assert.equal(s.composing, false);
  assert.equal(s.nodeId, 'n1');
  assert.equal(s.fieldKey, 'prompt');
  assert.equal(s.draftValue, '雨夜');

  s = ctx.captureEditingSnapshot(s, 'compositionstart', {
    nodeId: 'n1',
    fieldKey: 'prompt',
    draftValue: '雨夜ni',
    selectionStart: 4,
    selectionEnd: 4,
    updatedAt: 110,
  });
  assert.equal(s.composing, true);
  assert.equal(s.draftValue, '雨夜ni');

  s = ctx.captureEditingSnapshot(s, 'input', {
    nodeId: 'n1',
    fieldKey: 'prompt',
    draftValue: '雨夜nihao',
    selectionStart: 7,
    selectionEnd: 7,
    updatedAt: 120,
  });
  assert.equal(s.composing, true, 'input during composition keeps composing=true');
  assert.equal(s.draftValue, '雨夜nihao');

  s = ctx.captureEditingSnapshot(s, 'compositionend', {
    nodeId: 'n1',
    fieldKey: 'prompt',
    draftValue: '雨夜你好',
    selectionStart: 4,
    selectionEnd: 4,
    updatedAt: 130,
  });
  assert.equal(s.composing, false);
  assert.equal(s.isFocused, true);
  assert.equal(s.draftValue, '雨夜你好');
  assert.equal(s.selectionStart, 4);
  assert.equal(s.selectionEnd, 4);

  // Blur from another field must NOT clear activeEditing
  const kept = ctx.captureEditingSnapshot(s, 'blur', { nodeId: 'n2', fieldKey: 'lens' });
  assert.equal(kept.nodeId, 'n1');
  assert.equal(kept.isFocused, true);

  // Blur from the same field clears state
  const cleared = ctx.captureEditingSnapshot(s, 'blur', { nodeId: 'n1', fieldKey: 'prompt' });
  assert.equal(cleared.isFocused, false);
  assert.equal(cleared.composing, false);
  assert.equal(cleared.nodeId, null);
  assert.equal(cleared.draftValue, '');
});

test('pure decision functions: non-editing, composing skip, restore after rerender, deleted node, clamp', () => {
  const { ctx } = loadRenderSandbox();

  // 1. Non-editing -> normal update
  const idleDecision = ctx.decideRenderFocusAction(ctx.createEditingState(), ['n1', 'n2']);
  assert.equal(idleDecision.mode, 'none');
  assert.equal(idleDecision.preserveDraft, false);
  assert.equal(idleDecision.restoreFocus, false);
  assert.equal(ctx.shouldDeferFullRender(ctx.createEditingState()), false);
  assert.deepEqual(
    JSON.parse(JSON.stringify(ctx.resolveFieldValueAfterRender('model text', ctx.createEditingState(), 'n1', 'prompt'))),
    { value: 'model text', preservedDraft: false, composing: false },
  );

  // 2. Composing -> defer_composing / skip overwrite
  const composingState = {
    nodeId: 'n1',
    fieldKey: 'prompt',
    composing: true,
    isFocused: true,
    selectionStart: 5,
    selectionEnd: 5,
    selectionDirection: 'none',
    draftValue: '中文pin',
  };
  assert.equal(ctx.shouldDeferFullRender(composingState), true);
  assert.equal(ctx.shouldDeferFullRender(composingState, { force: true }), false);
  const compDecision = ctx.decideRenderFocusAction(composingState, ['n1', 'n2']);
  assert.equal(compDecision.mode, 'defer_composing');
  assert.equal(compDecision.preserveDraft, true);
  assert.deepEqual(
    JSON.parse(JSON.stringify(ctx.resolveFieldValueAfterRender('stale model', composingState, 'n1', 'prompt'))),
    { value: '中文pin', preservedDraft: true, composing: true },
  );
  // Different field gets model value
  assert.deepEqual(
    JSON.parse(JSON.stringify(ctx.resolveFieldValueAfterRender('other model', composingState, 'n2', 'prompt'))),
    { value: 'other model', preservedDraft: false, composing: false },
  );

  // 3. Focused non-composing -> restore_focus
  const focusedState = {
    ...composingState,
    composing: false,
    draftValue: '已上屏草稿',
    selectionStart: 2,
    selectionEnd: 5,
  };
  assert.equal(ctx.shouldDeferFullRender(focusedState), false);
  const restoreDecision = ctx.decideRenderFocusAction(focusedState, ['n1']);
  assert.equal(restoreDecision.mode, 'restore_focus');
  assert.equal(restoreDecision.draftValue, '已上屏草稿');
  assert.equal(restoreDecision.selectionStart, 2);
  assert.equal(restoreDecision.selectionEnd, 5);

  // 4. Deleted node -> none
  const deletedDecision = ctx.decideRenderFocusAction(focusedState, ['n2']);
  assert.equal(deletedDecision.mode, 'none');

  // 5. Selection clamping
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.clampSelectionRange('abc', -4, 99))), { selectionStart: 0, selectionEnd: 3 });
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.clampSelectionRange('abcdef', 4, 2))), { selectionStart: 4, selectionEnd: 4 });
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.clampSelectionRange('hello', null, null))), { selectionStart: 5, selectionEnd: 5 });
});

test('renderNodes skips DOM rebuild during IME composition, patches status live, then restores on compositionend', () => {
  const { ctx, nodesLayer, getClearCount, flushTimers } = loadRenderSandbox([
    { id: 'n1', type: 'text', x: 10, y: 20, title: '提示词', data: { prompt: '初始' } },
    { id: 'n2', type: 'image', x: 320, y: 20, title: '关键帧', data: { lens: '35mm', ratio: '16:9' } },
  ]);

  ctx.renderNodes();
  assert.equal(getClearCount(), 1);

  const node1El = ctx.document.getElementById('node-n1');
  const ta = node1El.querySelector('textarea');
  assert.ok(ta, 'textarea mounted');
  ta.value = '雨夜nih';
  ta.selectionStart = 5;
  ta.selectionEnd = 5;
  ta._simulatedFocused = true;

  ta.dispatchEvent('focusin');
  ta.dispatchEvent('compositionstart');
  ta.dispatchEvent('input', { isComposing: true });

  assert.equal(ctx.isActiveEditingComposing(), true);

  // Simulate SSE progress update on SAME node + STALE flag on sibling node, followed by renderNodes()
  ctx.state.nodes[0].data.agentStatus = 'in_progress';
  ctx.state.nodes[0].data.agentPercent = 60;
  ctx.state.nodes[0].data.agentMessage = 'Muse 生成中';
  ctx.state.nodes[1].data.stale = true;

  ctx.renderNodes();

  // Crucial: #nodesLayer must NOT be cleared during IME composition
  assert.equal(getClearCount(), 1, 'renderNodes deferred rebuild during IME composition');
  assert.equal(ctx.document.getElementById('node-n1'), node1El, 'node DOM element preserved');
  assert.equal(node1El.querySelector('textarea'), ta, 'active textarea instance preserved');
  assert.equal(ta.value, '雨夜nih', 'IME draft untouched');
  // Patch update still applied live status & STALE
  assert.ok(node1El.querySelector('.agent-status-bar'), 'agent status bar patched live while composing');
  assert.equal(ctx.document.getElementById('node-n2').classList.contains('node-stale'), true, 'sibling STALE patched live');

  // Now finish IME composition
  ta.value = '雨夜你好';
  ta.selectionStart = 4;
  ta.selectionEnd = 4;
  ta.dispatchEvent('compositionend');
  assert.equal(ctx.isActiveEditingComposing(), false);

  // Deferred full render flushes cleanly and restores draft + focus + cursor
  flushTimers();
  assert.equal(getClearCount(), 2, 'deferred full render ran after compositionend');
  const nextTa = ctx.document.getElementById('node-n1').querySelector('textarea');
  assert.equal(nextTa.value, '雨夜你好');
  assert.equal(nextTa.focusCalls, 1);
  assert.equal(nextTa.selectionStart, 4);
  assert.equal(nextTa.selectionEnd, 4);
});

test('renderNodes restores draft, focus, cursor, and scroll after full rebuild when focused (non-composing)', () => {
  const { ctx, getClearCount } = loadRenderSandbox([
    { id: 'n1', type: 'text', x: 0, y: 0, title: 'T1', data: { prompt: 'old model text' } },
  ]);

  ctx.renderNodes();
  const ta1 = ctx.document.getElementById('node-n1').querySelector('textarea');
  ta1.value = '用户未保存草稿12345';
  ta1.selectionStart = 3;
  ta1.selectionEnd = 7;
  ta1.scrollTop = 42;
  ta1._simulatedFocused = true;
  ta1.dispatchEvent('focusin');
  ta1.dispatchEvent('input', { isComposing: false });

  // Model still holds old text; full renderNodes() must restore user draft & selection
  ctx.renderNodes();
  assert.equal(getClearCount(), 2);

  const ta2 = ctx.document.getElementById('node-n1').querySelector('textarea');
  assert.equal(ta2.value, '用户未保存草稿12345');
  assert.equal(ta2.focusCalls, 1);
  assert.deepEqual(
    JSON.parse(JSON.stringify(ta2.selectionCalls[0])),
    { start: 3, end: 7, dir: 'none' },
  );
  assert.equal(ta2.scrollTop, 42);
  assert.equal(vm.runInContext('activeEditing.isFocused', ctx), true, 'tear-down focusout during rebuild must not wipe activeEditing');
});

test('renderNodes in non-editing state performs normal update without focus theft', () => {
  const { ctx, getClearCount } = loadRenderSandbox([
    { id: 'n1', type: 'text', x: 0, y: 0, title: 'T1', data: { prompt: 'first' } },
  ]);
  ctx.renderNodes();
  ctx.state.nodes[0].data.prompt = 'second';
  ctx.renderNodes();

  assert.equal(getClearCount(), 2);
  const ta = ctx.document.getElementById('node-n1').querySelector('textarea');
  assert.equal(ta.value, 'second');
  assert.equal(ta.focusCalls, 0);
  assert.equal(ta.selectionCalls.length, 0);
});

test('updateNodePatch updates single node badge/status/STALE without rebuilding layer or body', () => {
  const { ctx, getClearCount } = loadRenderSandbox([
    { id: 'n1', type: 'text', x: 10, y: 20, title: '镜头1', data: { prompt: '草稿' } },
  ]);
  ctx.renderNodes();
  assert.equal(getClearCount(), 1);

  assert.equal(ctx.updateNodePatch('missing'), false);

  const nodeEl = ctx.document.getElementById('node-n1');
  const bodyEl = nodeEl.querySelector('.node-body');
  const ta = nodeEl.querySelector('textarea');
  ta.value = '正在编辑的文本';

  // Apply progress + STALE + title update
  ctx.state.nodes[0].title = '镜头1-改名';
  ctx.state.nodes[0].data.agentStatus = 'awaiting_review';
  ctx.state.nodes[0].data.agentPercent = 100;
  ctx.state.nodes[0].data.agentMessage = '等待人工审片';
  ctx.state.nodes[0].data.stale = true;

  const ok = ctx.updateNodePatch('n1');
  assert.equal(ok, true);
  assert.equal(getClearCount(), 1, 'updateNodePatch must never wipe nodesLayer');
  assert.equal(nodeEl.querySelector('.node-body'), bodyEl, '.node-body preserved');
  assert.equal(nodeEl.querySelector('textarea'), ta, 'textarea preserved');
  assert.equal(ta.value, '正在编辑的文本', 'unsaved textarea value preserved');
  assert.equal(nodeEl.querySelector('.node-title').textContent, '镜头1-改名');
  assert.equal(nodeEl.classList.contains('node-stale'), true);
  assert.equal(nodeEl.dataset.stale, 'true');
  assert.ok(nodeEl.querySelector('.node-stale-bar'));
  assert.ok(nodeEl.querySelector('.agent-status-bar'));

  // Remove STALE & agent status cleanly
  ctx.state.nodes[0].data.stale = false;
  ctx.state.nodes[0].data.agentStatus = '';
  assert.equal(ctx.updateNodePatch('n1'), true);
  assert.equal(nodeEl.classList.contains('node-stale'), false);
  assert.equal(nodeEl.dataset.stale, undefined);
  assert.equal(nodeEl.querySelector('.node-stale-bar'), null);
  assert.equal(nodeEl.querySelector('.agent-status-bar'), null);
});

test('nodrag/nowheel guards protect form controls & scroll areas and leave canvas/header free', () => {
  const { ctx } = loadRenderSandbox([
    { id: 'n1', type: 'image', x: 0, y: 0, title: 'Img', data: { lens: '50mm', ratio: '16:9' } },
  ]);
  ctx.renderNodes();
  const nodeEl = ctx.document.getElementById('node-n1');
  const inp = nodeEl.querySelector('input');
  const sel = nodeEl.querySelector('select');
  assert.equal(inp.classList.contains('nodrag'), true);
  assert.equal(inp.classList.contains('nowheel'), true);
  assert.equal(sel.classList.contains('nodrag'), true);
  assert.equal(sel.classList.contains('nowheel'), true);

  assert.equal(ctx.shouldGuardCanvasDrag(inp), true);
  assert.equal(ctx.shouldGuardCanvasWheel(inp), true);
  assert.equal(ctx.shouldGuardCanvasDrag(sel), true);
  assert.equal(ctx.shouldGuardCanvasWheel(sel), true);

  const canvasBg = makeMockElement('div', { id: 'gridLayer' });
  assert.equal(ctx.shouldGuardCanvasDrag(canvasBg), false);
  assert.equal(ctx.shouldGuardCanvasWheel(canvasBg), false);

  const header = nodeEl.querySelector('.node-header');
  assert.equal(ctx.shouldGuardCanvasDrag(header), false);
  assert.equal(ctx.shouldGuardCanvasWheel(header), false);

  const ce = makeMockElement('div', { isContentEditable: true });
  assert.equal(ctx.shouldGuardCanvasDrag(ce), true);
  assert.equal(ctx.shouldGuardCanvasWheel(ce), true);
});

test('canvas/mvp-events.js wires P0-2 guards and preserves review gate controls', () => {
  assert.match(EVENTS_SRC, /shouldGuardCanvasDrag\(e\.target\)/);
  assert.match(EVENTS_SRC, /shouldGuardCanvasWheel\(e\.target\)/);
  assert.match(EVENTS_SRC, /e\.isComposing \|\| e\.keyCode === 229 \|\| \(typeof isActiveEditingComposing === 'function' && isActiveEditingComposing\(\)\)/);
  assert.match(EVENTS_SRC, /updateNodePatch\(node\.id\)/);
  assert.match(EVENTS_SRC, /updateNodePatch\(sel\.id\)/);
  // Review gate controls untouched
  assert.match(EVENTS_SRC, /id="btnAgentApprove"/);
  assert.match(EVENTS_SRC, /id="btnAgentReject"/);
  assert.match(EVENTS_SRC, /agentGateCard/);
});
