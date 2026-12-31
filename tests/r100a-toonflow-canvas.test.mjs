import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const REPO_ROOT = process.cwd();
const readCanvas = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');

function createStorageMock(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get length() { return map.size; },
    key(i) { return Array.from(map.keys())[i] ?? null; },
    getItem(k) { return map.has(String(k)) ? map.get(String(k)) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(String(k)); },
    _dump() { return Object.fromEntries(map.entries()); },
  };
}

function createEl(tag = 'div', id = '') {
  const listeners = new Map();
  const classes = new Set();
  const attrs = new Map();
  const el = {
    tagName: String(tag).toUpperCase(),
    id,
    value: '',
    textContent: '',
    innerHTML: '',
    style: {},
    dataset: {},
    disabled: false,
    checked: false,
    children: [],
    parentNode: null,
    offsetWidth: 280,
    offsetHeight: 180,
    clientWidth: 1200,
    clientHeight: 700,
    files: [],
    classList: {
      add(...c) { c.forEach((x) => classes.add(x)); },
      remove(...c) { c.forEach((x) => classes.delete(x)); },
      contains(c) { return classes.has(c); },
      toggle(c, force) {
        if (force === true) { classes.add(c); return true; }
        if (force === false) { classes.delete(c); return false; }
        if (classes.has(c)) { classes.delete(c); return false; }
        classes.add(c); return true;
      },
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      if (!listeners.has(type)) return;
      listeners.set(type, listeners.get(type).filter((x) => x !== fn));
    },
    dispatch(type, ev = {}) {
      const fns = listeners.get(type) || [];
      fns.forEach((fn) => fn(Object.assign({
        target: el,
        currentTarget: el,
        preventDefault() {},
        stopPropagation() {},
        stopImmediatePropagation() { ev._stopped = true; },
      }, ev)));
    },
    _listenerCount(type) { return (listeners.get(type) || []).length; },
    appendChild(child) { child.parentNode = el; el.children.push(child); return child; },
    prepend(child) { child.parentNode = el; el.children.unshift(child); return child; },
    removeChild(child) { el.children = el.children.filter((x) => x !== child); },
    remove() { if (el.parentNode) el.parentNode.removeChild(el); },
    closest() { return null; },
    contains() { return false; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 1200, height: 700 }; },
    getContext() {
      return {
        fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: '',
        fillRect() {}, strokeRect() {}, clearRect() {}, fillText() {},
        beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, arc() {}, fill() {},
        drawImage() {}, save() {}, restore() {}, translate() {}, scale() {},
        createLinearGradient() { return { addColorStop() {} }; },
        createRadialGradient() { return { addColorStop() {} }; },
      };
    },
    toDataURL() { return 'data:image/png;base64,MOCK'; },
    click() { el.dispatch('click'); },
  };
  return el;
}

function createBaseHarness(opts = {}) {
  const els = new Map();
  const getEl = (id) => {
    if (!els.has(id)) els.set(id, createEl('div', id));
    return els.get(id);
  };
  const storage = opts.storage || createStorageMock();
  const toasts = [];
  const winListeners = new Map();
  const doc = {
    readyState: 'complete',
    activeElement: null,
    body: createEl('body', 'body'),
    visibilityState: 'visible',
    getElementById: (id) => getEl(id),
    createElement: (tag) => createEl(tag),
    createElementNS: (_ns, tag) => createEl(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  };
  const win = {
    location: opts.location || { protocol: 'http:', origin: 'http://localhost:8787', hostname: 'localhost' },
    innerWidth: 1280,
    innerHeight: 800,
    localStorage: storage,
    confirm: opts.confirm || (() => true),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      if (!winListeners.has(type)) return;
      winListeners.set(type, winListeners.get(type).filter((x) => x !== fn));
    },
    dispatchWindow(type, ev = {}) {
      (winListeners.get(type) || []).forEach((fn) => fn(ev));
    },
    _winListeners: winListeners,
  };
  const ctx = {
    window: win,
    document: doc,
    localStorage: storage,
    location: win.location,
    navigator: { clipboard: { writeText: async () => {} } },
    URL: globalThis.URL,
    Blob: globalThis.Blob,
    fetch: opts.fetch || (async () => ({ ok: false, status: 503, json: async () => ({ error: 'offline' }) })),
    Image: opts.Image || class MockImage {
      set src(v) {
        this._src = v;
        queueMicrotask(() => this.onload && this.onload());
      }
      get src() { return this._src; }
    },
    FileReader: opts.FileReader || class MockReader {
      readAsText(file) {
        this.result = file._content;
        if (this.onload) this.onload();
      }
    },
    setTimeout: opts.setTimeout || ((fn) => { return 1; }),
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: (id) => { if (opts.onClearInterval) opts.onClearInterval(id); },
    requestAnimationFrame: (cb) => { cb(Date.now()); return 1; },
    cancelAnimationFrame: () => {},
    performance: { now: () => 0 },
    console,
    Date,
    Math,
    JSON,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Set,
    Map,
    RegExp,
    Error,
    Promise,
    encodeURIComponent,
    decodeURIComponent,
    parseInt,
    parseFloat,
    isFinite,
    Number,
    toast: (m) => toasts.push(m),
    _toasts: toasts,
    _els: els,
    _storage: storage,
  };
  win.URL = ctx.URL;
  win.fetch = ctx.fetch;
  win.toast = ctx.toast;
  ctx.globalThis = ctx;
  ctx.self = ctx;
  return vm.createContext(ctx);
}

test('r100a P1-6: escapeHtml & escapeAttr escape all 5 chars, asset-sync & dual-view no longer downgrade, CSP present', () => {
  const ctx = createBaseHarness();
  vm.runInContext(readCanvas('canvas/mvp-core.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-nodes.js'), ctx);
  const payload = `<script>"'&</script>`;
  const expected = `&lt;script&gt;&quot;&#39;&amp;&lt;/script&gt;`;
  assert.equal(ctx.escapeHtml(payload), expected);
  assert.equal(ctx.escapeAttr(payload), expected);

  // Asset sync safeHtml must not lose quote escaping even when global escapeHtml exists
  const assetSrc = readCanvas('canvas/mvp-asset-sync.js');
  const safeHtmlMatch = assetSrc.match(/function safeHtml\(s\) \{[\s\S]*?\n  \}/);
  assert.ok(safeHtmlMatch, 'safeHtml exists in mvp-asset-sync.js');
  const testFn = vm.runInContext(`(${safeHtmlMatch[0]})`, ctx);
  assert.equal(testFn(payload), expected);

  // Dual-view esc() must escape single quotes too
  const dvSrc = readCanvas('canvas/mvp-dual-view-style.js');
  const escMatch = dvSrc.match(/function esc\(str\) \{[\s\S]*?\n  \}/);
  assert.ok(escMatch, 'esc exists in mvp-dual-view-style.js');
  const dvEsc = vm.runInContext(`(${escMatch[0]})`, ctx);
  assert.equal(dvEsc(payload), expected);

  // CSP meta tag in reelnode-mvp.html with script-src 'self' (no unsafe-inline)
  const html = readCanvas('reelnode-mvp.html');
  assert.match(html, /http-equiv="Content-Security-Policy"/i);
  assert.match(html, /script-src 'self'( 'sha256-[A-Za-z0-9+/=]+')?;/);
  assert.match(html, /canvas\/mvp-project-envelope\.js/);
  assert.ok(html.indexOf('mvp-project-envelope.js') < html.indexOf('mvp-core.js'), 'envelope loads before mvp-core.js');
});

test('r100a P0-5: project envelope migrates legacy keys, backfills missing keys, detects revision conflict with backup, persists subjectVault & cameraConfig', () => {
  const storage = createStorageMock({
    reelnode_studio_mvp_v3: JSON.stringify({ projectId: 'proj_alpha', nodes: [{ id: 'n1', type: 'text', title: 'T', x: 0, y: 0, data: { prompt: 'hi' } }], edges: [] }),
    reelnode_q1_timeline_state_v1: JSON.stringify({ zoom: 2 }),
  });
  const ctx = createBaseHarness({ storage });
  vm.runInContext(readCanvas('canvas/mvp-project-envelope.js'), ctx);

  const env = ctx.window.ReelNodeEnvelope;
  assert.ok(env, 'ReelNodeEnvelope exposed');
  env.syncProjectId('proj_alpha');
  const initialEnv = env.getEnvelope('proj_alpha');
  assert.equal(initialEnv.schemaVersion, 1);
  assert.equal(initialEnv.projectId, 'proj_alpha');
  assert.ok(initialEnv.revision >= 1);
  assert.equal(initialEnv.sections.reelnode_q1_timeline_state_v1.zoom, 2);

  // Legacy key write mirrors into envelope
  storage.setItem('reelnode_lighting_presets_v1', JSON.stringify({ keyLight: 'rim' }));
  assert.equal(env.getSection('reelnode_lighting_presets_v1').keyLight, 'rim');

  // Backfill when legacy key missing but present in envelope
  storage.removeItem('reelnode_q1_timeline_state_v1');
  const beforeBackfill = env.getEnvelope('proj_alpha');
  // Re-insert section directly without legacy key
  env.setSection('reelnode_q1_timeline_state_v1', { zoom: 3 }, { projectId: 'proj_alpha' });
  const rawStore = storage._dump();
  delete rawStore.reelnode_q1_timeline_state_v1;
  const freshStorage = createStorageMock(rawStore);
  const ctx2 = createBaseHarness({ storage: freshStorage });
  vm.runInContext(readCanvas('canvas/mvp-project-envelope.js'), ctx2);
  ctx2.window.ReelNodeEnvelope.syncProjectId('proj_alpha');
  assert.deepEqual(JSON.parse(freshStorage.getItem('reelnode_q1_timeline_state_v1')), { zoom: 3 });

  // subjectVault & cameraConfig persist via inspector helpers
  vm.runInContext(readCanvas('canvas/mvp-core.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-nodes.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-inspector.js'), ctx);
  ctx.window.setSubjectVault([{ tag: '林默', kind: '角色', descriptor: '雨衣短发', voice: 'Aoede', hasRef: true }]);
  ctx.window.setCameraConfig({ body: 'Sony Venice 2', lens: '85mm f/1.4', focal: '85mm', aperture: 'T1.4' });
  const exported = env.exportEnvelope();
  assert.equal(exported.sections.subjectVault[0].tag, '林默');
  assert.equal(exported.sections.cameraConfig.body, 'Sony Venice 2');

  // Revision conflict: simulate external tab bumping revision on disk
  const diskEnv = env.getEnvelope('proj_alpha');
  const bumpedRev = diskEnv.revision + 5;
  const rawEnvKey = env.envelopeKey('proj_alpha');
  const directDump = JSON.parse(storage.getItem(rawEnvKey));
  directDump.revision = bumpedRev;
  directDump.sections.externalNote = 'from-other-tab';
  // Write bypassing wrapper via setKnownRevision mismatch
  env.setKnownRevision(diskEnv.revision, 'proj_alpha');
  // Manually overwrite in storage using internal key via fresh mock write
  const conflictStorage = createStorageMock({
    [rawEnvKey]: JSON.stringify(directDump),
  });
  const ctxC = createBaseHarness({ storage: conflictStorage });
  vm.runInContext(readCanvas('canvas/mvp-project-envelope.js'), ctxC);
  const envC = ctxC.window.ReelNodeEnvelope;
  envC.setKnownRevision(diskEnv.revision, 'proj_alpha'); // older revision
  const res = envC.setSection('cameraConfig', { body: 'Leica SL3' }, { projectId: 'proj_alpha' });
  assert.equal(res.ok, false);
  assert.equal(res.conflict, true);
  assert.equal(res.actualRevision, bumpedRev);
  assert.ok(res.backupKey.startsWith(envC.CONFLICT_BACKUP_PREFIX));
  assert.ok(conflictStorage.getItem(res.backupKey), 'conflict backup saved');
  // Stored external change must NOT be overwritten
  assert.equal(JSON.parse(conflictStorage.getItem(rawEnvKey)).sections.externalNote, 'from-other-tab');
  assert.ok(beforeBackfill.revision >= 1);
});

test('r100a P0-1: #modeBadge and #accountPill bind immediately in bindEvents() and never duplicate on save', () => {
  const ctx = createBaseHarness();
  vm.runInContext(readCanvas('canvas/mvp-core.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-nodes.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-inspector.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-render.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-r3-tools.js'), ctx);
  // Load mvp-events.js without auto-executing init()/bindAgentConsole()
  const eventsSrc = readCanvas('canvas/mvp-events.js').replace(/\ninit\(\);\nbindAgentConsole\(\);\s*$/, '');
  vm.runInContext(eventsSrc, ctx);
  ctx.renderNodes = () => {};
  ctx.renderEdges = () => {};
  ctx.renderGroups = () => {};
  ctx.renderAll = () => {};
  ctx.applyViewport = () => {};
  ctx.openR3Modal = (mode) => { ctx._openedModal = mode; };
  ctx.bindEvents();

  const modeBadge = ctx._els.get('modeBadge');
  const accountPill = ctx._els.get('accountPill');
  assert.equal(modeBadge._listenerCount('click'), 1);
  assert.equal(accountPill._listenerCount('click'), 1);

  // Clicking modeBadge works immediately on first screen!
  const beforeMode = vm.runInContext('webBridgeMode', ctx);
  modeBadge.dispatch('click');
  assert.equal(vm.runInContext('webBridgeMode', ctx), !beforeMode);

  // Clicking accountPill opens accounts modal immediately
  accountPill.dispatch('click');
  assert.equal(ctx._openedModal, 'accounts');

  // Saving settings multiple times must NOT add duplicate listeners
  ctx.document.getElementById('cfgGeminiUrl').value = 'https://generativelanguage.googleapis.com/v1beta';
  ctx.document.getElementById('cfgOmniUrl').value = '';
  ctx.document.getElementById('cfgBgmUrl').value = '';
  ctx.document.getElementById('cfgLlmUrl').value = '';
  ctx.document.getElementById('btnSaveSettings').dispatch('click');
  ctx.document.getElementById('btnSaveSettings').dispatch('click');
  assert.equal(modeBadge._listenerCount('click'), 1);
  assert.equal(accountPill._listenerCount('click'), 1);
});

test('r100a P0-2: runBatchTopo uses real Kahn topo order & errors loudly when backend unavailable; exportContactSheetPng awaits drawImage & handles errors', async () => {
  const calls = [];
  const ctx = createBaseHarness({
    fetch: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return { ok: true, status: 200, json: async () => ({ task: { id: 'srv_' + calls.length, status: 'queued' } }) };
    },
  });
  vm.runInContext(readCanvas('canvas/mvp-core.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-nodes.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-inspector.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-render.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-r3-tools.js'), ctx);

  vm.runInContext(`
    state.nodes = [
      { id: 'v1', type: 'video', title: 'Vid', x: 0, y: 0, data: {} },
      { id: 'i1', type: 'image', title: 'Img', x: 0, y: 0, data: {} },
      { id: 't1', type: 'text',  title: 'Txt', x: 0, y: 0, data: { prompt: 'hello' } },
    ];
    state.edges = [
      { id: 'e1', from: 't1', to: 'i1' },
      { id: 'e2', from: 'i1', to: 'v1' },
    ];
  `, ctx);

  // Success with backend: exact Kahn topo order t1 -> i1 -> v1
  const okRes = await ctx.runBatchTopo();
  assert.equal(okRes.ok, true);
  assert.deepEqual(Array.from(okRes.orderedIds), ['t1', 'i1', 'v1']);
  assert.deepEqual(calls.map((c) => c.body.nodeId), ['t1', 'i1', 'v1']);
  assert.ok(calls.every((c) => c.url.endsWith('/api/queue')));

  // Backend failure: must NOT fake success!
  ctx.fetch = async () => ({ ok: false, status: 500, json: async () => ({ error: 'SERVER_DOWN' }) });
  ctx.window.fetch = ctx.fetch;
  const failRes = await ctx.runBatchTopo();
  assert.equal(failRes.ok, false);
  assert.equal(failRes.reason, 'ENQUEUE_FAILED');
  assert.ok(failRes.failed.length === 3);

  // Offline file://: explicit BACKEND_UNAVAILABLE error, zero fake completion
  ctx.window.location = { protocol: 'file:', origin: 'null', hostname: '' };
  ctx.location = ctx.window.location;
  const offRes = await ctx.runBatchTopo();
  assert.equal(offRes.ok, false);
  assert.equal(offRes.reason, 'BACKEND_UNAVAILABLE');

  // exportContactSheetPng awaits image load, calls drawImage on success, draws failure label on error
  const drawn = [];
  const texts = [];
  const origCreate = ctx.document.createElement;
  ctx.document.createElement = (tag) => {
    const el = origCreate(tag);
    if (tag === 'canvas') {
      el.getContext = () => ({
        fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: '',
        fillRect() {}, strokeRect() {},
        fillText(txt) { texts.push(txt); },
        drawImage(_img, x, y, w, h) { drawn.push({ x, y, w, h }); },
        createLinearGradient() { return { addColorStop() {} }; },
        createRadialGradient() { return { addColorStop() {} }; },
        beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
      });
    }
    return el;
  };
  ctx.Image = class TestImg {
    set src(v) {
      this._src = v;
      queueMicrotask(() => {
        if (String(v).includes('BROKEN')) this.onerror && this.onerror();
        else this.onload && this.onload();
      });
    }
    get src() { return this._src; }
  };
  vm.runInContext(`
    state.nodes = [
      { id: 'img_ok', type: 'image', title: 'OK', data: { imageUrl: 'data:image/png;base64,OK' } },
      { id: 'img_bad', type: 'image', title: 'BAD', data: { imageUrl: 'https://example.invalid/BROKEN.png' } },
    ];
  `, ctx);
  const sheetRes = await ctx.exportContactSheetPng();
  assert.equal(sheetRes.drawnCount, 1);
  assert.equal(sheetRes.failedCount, 1);
  assert.equal(drawn.length, 1);
  assert.ok(texts.some((t) => t.includes('图片加载失败')));
});

test('r100a P0-3: review decision sends human header & body, refuses fake success on failure, queue empty state is []', async () => {
  const requests = [];
  const ctx = createBaseHarness({
    fetch: async (url, init) => {
      requests.push({ url, method: init.method, headers: init.headers, body: JSON.parse(init.body) });
      return { ok: false, status: 403, json: async () => ({ error: 'HUMAN_TOKEN_REQUIRED' }) };
    },
    confirm: () => true,
  });
  vm.runInContext(readCanvas('canvas/mvp-core.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-nodes.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-inspector.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-render.js'), ctx);
  const eventsSrc = readCanvas('canvas/mvp-events.js').replace(/\ninit\(\);\nbindAgentConsole\(\);\s*$/, '');
  vm.runInContext(eventsSrc, ctx);
  ctx.renderNodes = () => {};
  ctx.updateNodePatch = () => true;

  // Prepare selected awaiting_review node and mock inspector card DOM
  vm.runInContext(`
    state.projectId = 'ep001';
    state.nodes = [{ id: 'n_rev_1', type: 'image', title: 'Shot 1', x: 0, y: 0, data: { agentStatus: 'awaiting_review', agentPercent: 100 } }];
    selectedIds = new Set(['n_rev_1']);
  `, ctx);
  const fbInput = createEl('input', 'agentReviewFeedback');
  fbInput.value = '构图很好';
  const btnApp = createEl('button', 'btnAgentApprove');
  const btnRej = createEl('button', 'btnAgentReject');
  const chk = createEl('input', 'chkRequireReview');
  const card = createEl('div', 'agentGateCard');
  card.querySelector = (sel) => {
    if (sel === '#chkRequireReview') return chk;
    if (sel === '#btnAgentApprove') return btnApp;
    if (sel === '#btnAgentReject') return btnRej;
    if (sel === '#agentReviewFeedback') return fbInput;
    return null;
  };
  const origCreate = ctx.document.createElement;
  ctx.document.createElement = (tag) => (tag === 'div' && !ctx._cardUsed ? (ctx._cardUsed = true, card) : origCreate(tag));
  ctx.injectInspectorReviewCard();

  // Failure path: 403 must keep awaiting_review intact!
  // Contract updated (R101): spoofable X-ReelNode-Review-Intent header was removed from canvas;
  // only independent human credential headers are sent when entered in the in-memory inputs.
  const failOut = await ctx.window._lastSubmitReviewDecision('approve');
  assert.equal(failOut.ok, false);
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /\/api\/agent\/reviews\/n_rev_1\/decision$/);
  assert.equal(requests[0].headers['X-ReelNode-Review-Intent'], undefined);
  assert.equal(requests[0].headers['x-reelnode-human-confirmation'], undefined);
  assert.equal(requests[0].headers['x-reelnode-human-review-token'], undefined);
  assert.deepEqual(requests[0].body, {
    decision: 'approve',
    feedback: '构图很好',
    projectId: 'ep001',
    reviewerId: 'human-user',
    reviewerType: 'human',
  });
  assert.equal(vm.runInContext('state.nodes[0].data.agentStatus', ctx), 'awaiting_review');

  // Success path updates state to done
  ctx.renderInspector = () => {};
  ctx.fetch = async (url, init) => {
    requests.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  ctx.window.fetch = ctx.fetch;
  const okOut = await ctx.window._lastSubmitReviewDecision('approve');
  assert.equal(okOut.ok, true);
  assert.equal(vm.runInContext('state.nodes[0].data.agentStatus', ctx), 'done');

  // Empty queue returns [] honestly (no fake seeded tasks)
  const paritySrc = readCanvas('canvas/mvp-yingce-parity.js');
  const seedMatch = paritySrc.match(/function seedDefaultQueueIfEmpty\(\) \{[\s\S]*?\n  \}/);
  assert.ok(seedMatch, 'seedDefaultQueueIfEmpty exists');
  const seedFn = vm.runInContext(`(() => { const loadLocalQueue = () => []; ${seedMatch[0]} return seedDefaultQueueIfEmpty; })()`, ctx);
  const seeded = seedFn();
  assert.deepEqual(Array.from(seeded), []);
});

test('r100a P0-4: templates, storyimport, plan_storyboard use unified field contracts and geminiKey/llmKey', () => {
  const ctx = createBaseHarness();
  vm.runInContext(readCanvas('canvas/mvp-core.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-nodes.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-inspector.js'), ctx);
  ctx.renderAll = () => {};
  ctx.applyViewport = () => {};

  ctx.loadStarterTemplate('product');
  let nodes = vm.runInContext('state.nodes', ctx);
  assert.equal(nodes.find((n) => n.id === 'p_vid').data.move, 'orbit');
  assert.equal(nodes.find((n) => n.id === 'p_vid').data.cameraMove, undefined);
  assert.equal(nodes.find((n) => n.id === 'p_tts').data.mode, 'TTS');
  const pShot = nodes.find((n) => n.id === 'p_scr').data.shots[0];
  assert.equal(pShot.num, '01');
  assert.ok('imgPrompt' in pShot && 'vidPrompt' in pShot && 'sfx' in pShot);

  ctx.loadStarterTemplate('comic34');
  nodes = vm.runInContext('state.nodes', ctx);
  assert.equal(nodes.find((n) => n.id === 'c_txt').data.prompt.includes('@char_main'), true);
  assert.equal(nodes.find((n) => n.id === 'c_txt').data.text, undefined);
  assert.equal(nodes.find((n) => n.id === 'c_vid').data.move, 'push');
  assert.equal(nodes.find((n) => n.id === 'c_tts').data.mode, 'TTS');

  // buildImageBody checks geminiKey/llmKey (not dead settings.imgKey)
  vm.runInContext(readCanvas('canvas/mvp-render.js'), ctx);
  const bodyEl = createEl('div', 'imgBody');
  const fakeBtn = createEl('button');
  const fakeSel = createEl('select');
  const fakeInp = createEl('input');
  bodyEl.querySelector = (s) => {
    if (s === '.media-box') { const b = createEl('div'); b.querySelector = () => fakeInp; return b; }
    if (s === '[data-k=ratio]') return fakeSel;
    if (s === '[data-k=lens]') return fakeInp;
    if (s === '[data-act=gen]') return fakeBtn;
    return fakeInp;
  };
  vm.runInContext(`settings.geminiKey = 'test_placeholder_key';`, ctx);
  ctx.buildImageBody(bodyEl, { id: 'i1', type: 'image', title: 'T', data: { ratio: '16:9' } });
  assert.match(bodyEl.innerHTML, /API 生成图像/);
  assert.doesNotMatch(readCanvas('canvas/mvp-render.js'), /settings\.imgKey/);
});

test('r100a P1-8: typed port matrix rejects incompatible connectNodes and filters wire-drop compatible types', () => {
  const ctx = createBaseHarness();
  vm.runInContext(readCanvas('canvas/mvp-core.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-nodes.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-inspector.js'), ctx);
  ctx.renderEdges = () => {};
  ctx.renderNodes = () => {};
  ctx.syncTimelineFromGraph = () => {};
  ctx.renderInspector = () => {};

  assert.equal(ctx.isPortTypeCompatible('audio', 'image'), false);
  assert.equal(ctx.isPortTypeCompatible('image', 'video'), true);
  assert.equal(ctx.isPortTypeCompatible('audio', 'compose'), true);
  const audioTargets = ctx.getCompatibleTargetTypes('audio');
  assert.ok(audioTargets.includes('compose'));
  assert.ok(!audioTargets.includes('image'));

  vm.runInContext(`
    state.nodes = [
      { id: 'a1', type: 'audio', title: 'Audio', x: 0, y: 0, data: {} },
      { id: 'i1', type: 'image', title: 'Image', x: 300, y: 0, data: {} },
      { id: 'v1', type: 'video', title: 'Video', x: 600, y: 0, data: {} },
    ];
    state.edges = [];
  `, ctx);

  const rejected = ctx.connectNodes('a1', 'i1');
  assert.equal(rejected, false);
  assert.equal(vm.runInContext('state.edges.length', ctx), 0);

  const accepted = ctx.connectNodes('i1', 'v1');
  assert.equal(accepted, true);
  assert.equal(vm.runInContext('state.edges.length', ctx), 1);
});

test('r100a P1-9: Undo strips runtime fields & cleans activePolls/mediaCache; JSON import syncs projectId & nextId', () => {
  const clearedIntervals = [];
  const revokedUrls = [];
  const ctx = createBaseHarness({ onClearInterval: (id) => clearedIntervals.push(id) });
  ctx.URL = Object.assign({}, globalThis.URL, { revokeObjectURL: (u) => revokedUrls.push(u) });
  vm.runInContext(readCanvas('canvas/mvp-core.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-nodes.js'), ctx);
  ctx.renderAll = () => {};
  ctx.saveLocal = () => {};

  vm.runInContext(`
    state.nodes = [{ id: 'n1', type: 'image', title: 'Base', x: 0, y: 0, isDragging: true, data: { _polling: true, prompt: 'a' } }];
    pushHistory();
    state.nodes.push({ id: 'n_temp', type: 'video', title: 'Temp', x: 100, y: 0, data: {} });
    activePolls['n_temp'] = { timer: 42, status: 'running' };
    mediaCache['n_temp'] = { videoUrl: 'blob:temp-video-1' };
  `, ctx);
  const snap = JSON.parse(vm.runInContext('historyStack[0]', ctx));
  assert.equal(snap.nodes[0].isDragging, undefined);
  assert.equal(snap.nodes[0].data._polling, undefined);

  ctx.undo();
  assert.equal(vm.runInContext('state.nodes.length', ctx), 1);
  assert.deepEqual(clearedIntervals, [42]);
  assert.deepEqual(revokedUrls, ['blob:temp-video-1']);
  assert.equal(vm.runInContext('activePolls.n_temp', ctx), undefined);
  assert.equal(vm.runInContext('mediaCache.n_temp', ctx), undefined);

  // JSON import syncs projectId and nextId > max numeric id
  vm.runInContext(readCanvas('canvas/mvp-yingce-parity.js'), ctx);
  const inp = ctx._els.get('jsonFileInput');
  inp.files = [{
    _content: JSON.stringify({
      projectId: 'imported_ep09',
      nodes: [
        { id: 'n_img_550', type: 'image', title: 'Imported', x: 10, y: 20, data: {} },
        { id: 'n_vid_720', type: 'video', title: 'Imported Vid', x: 400, y: 20, data: {} },
      ],
      edges: [{ id: 'e_888', from: 'n_img_550', to: 'n_vid_720' }],
    }),
  }];
  inp.dispatch('change', { target: inp, files: inp.files });
  assert.equal(vm.runInContext('state.projectId', ctx), 'imported_ep09');
  assert.ok(vm.runInContext('state.nextId', ctx) > 888, 'nextId must exceed max imported numeric id');
});

test('r100a P1-10 & P1-11: clipboard copies only internal edges with offset; alignment & equal-spacing guides detect exact snaps', () => {
  const ctx = createBaseHarness();
  vm.runInContext(readCanvas('canvas/mvp-core.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-nodes.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-canvas-ux.js'), ctx);
  ctx.renderAll = () => {};
  ctx.syncTimelineFromGraph = () => {};
  ctx.saveLocal = () => {};

  vm.runInContext(`
    state.nodes = [
      { id: 'n1', type: 'text', title: 'A', x: 0, y: 0, data: {} },
      { id: 'n2', type: 'image', title: 'B', x: 320, y: 0, data: {} },
      { id: 'n3', type: 'video', title: 'C', x: 640, y: 0, data: {} },
    ];
    state.edges = [
      { id: 'e12', from: 'n1', to: 'n2' }, // internal to {n1, n2}
      { id: 'e23', from: 'n2', to: 'n3' }, // cross-boundary, MUST NOT be copied
    ];
    selectedIds = new Set(['n1', 'n2']);
  `, ctx);

  const copied = ctx.window.copySelectedNodesToClipboard();
  assert.equal(copied.ok, true);
  assert.equal(copied.count, 2);
  assert.equal(copied.edgeCount, 1);

  const pasted = ctx.window.pasteNodesFromClipboard();
  assert.equal(pasted.ok, true);
  assert.equal(pasted.nodes.length, 2);
  assert.equal(pasted.edges.length, 1);
  assert.equal(pasted.nodes[0].x, 48);
  assert.equal(pasted.nodes[0].y, 48);
  assert.notEqual(pasted.nodes[0].id, 'n1');
  assert.equal(pasted.edges[0].from, pasted.nodes[0].id);
  assert.equal(pasted.edges[0].to, pasted.nodes[1].id);

  // Alignment & equal spacing guides
  const allNodes = [
    { id: 'g1', type: 'image', x: 0, y: 0 },
    { id: 'g2', type: 'image', x: 320, y: 0 }, // gap = 40 (assuming default w=280)
    { id: 'g3', type: 'image', x: 641, y: 3 }, // near equal gap 41 & near y=0 (diff 3 <= 6)
  ];
  const gRes = ctx.window.computeAlignGuidesData(['g3'], allNodes);
  assert.equal(gRes.dy, -3);
  assert.ok(gRes.lines.some((l) => l.orientation === 'h' && l.pos === 0));
  assert.equal(gRes.spacings.length, 2);
});
