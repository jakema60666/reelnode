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
    focused: false,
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
    focus() { el.focused = true; },
    select() {},
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    addEventListener(type, fn, _opts) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      if (!listeners.has(type)) return;
      listeners.set(type, listeners.get(type).filter((x) => x !== fn));
    },
    dispatch(type, ev = {}) {
      let defaultPrevented = false;
      let stopped = false;
      const e = Object.assign({
        target: el,
        currentTarget: el,
        preventDefault() { defaultPrevented = true; },
        stopPropagation() { stopped = true; },
        stopImmediatePropagation() { stopped = true; },
      }, ev);
      const fns = (listeners.get(type) || []).slice();
      for (const fn of fns) {
        if (stopped) break;
        fn(e);
      }
      return { defaultPrevented, stopped, event: e };
    },
    _listenerCount(type) { return (listeners.get(type) || []).length; },
    appendChild(child) { child.parentNode = el; el.children.push(child); return child; },
    prepend(child) { child.parentNode = el; el.children.unshift(child); return child; },
    removeChild(child) { el.children = el.children.filter((x) => x !== child); },
    remove() { if (el.parentNode) el.parentNode.removeChild(el); },
    closest() { return null; },
    contains(target) { return target === el || el.children.includes(target); },
    querySelector(sel) {
      if (!el._qMap) return null;
      return el._qMap[sel] || null;
    },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 1200, height: 700 }; },
    getContext() {
      return {
        fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: '',
        fillRect() {}, strokeRect() {}, clearRect() {}, fillText() {},
        beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, arc() {}, fill() {},
        drawImage() {}, save() {}, restore() {}, translate() {}, scale() {},
        setLineDash() {}, closePath() {}, setTransform() {},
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
  const docListeners = new Map();
  const capturedBlobs = [];
  let intervalCalls = 0;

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
    addEventListener(type, fn, optsCapture) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push({ fn, capture: Boolean(optsCapture) });
    },
    removeEventListener(type, fn) {
      if (!docListeners.has(type)) return;
      docListeners.set(type, docListeners.get(type).filter((x) => x.fn !== fn));
    },
    dispatchDoc(type, ev = {}, captureOnly = false) {
      let stopped = false;
      let defaultPrevented = false;
      const e = Object.assign({
        target: doc.body,
        preventDefault() { defaultPrevented = true; },
        stopPropagation() { stopped = true; },
        stopImmediatePropagation() { stopped = true; },
      }, ev);
      const list = (docListeners.get(type) || []).filter((x) => !captureOnly || x.capture);
      for (const item of list) {
        if (stopped) break;
        item.fn(e);
      }
      return { stopped, defaultPrevented };
    },
  };

  class CaptureBlob {
    constructor(parts, options) {
      this.parts = parts;
      this.type = (options && options.type) || '';
      this.textContent = parts.map((p) => String(p)).join('');
      capturedBlobs.push(this);
    }
  }

  const win = {
    location: opts.location || { protocol: 'http:', origin: 'http://localhost:8787', hostname: 'localhost' },
    innerWidth: 1280,
    innerHeight: 800,
    localStorage: storage,
    confirm: opts.confirm || (() => true),
    getSelection: opts.getSelection || (() => ({ toString: () => '' })),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      if (!winListeners.has(type)) return;
      winListeners.set(type, winListeners.get(type).filter((x) => x !== fn));
    },
    dispatchWindow(type, ev = {}) {
      let defaultPrevented = false;
      let stopped = false;
      const e = Object.assign({
        target: doc.body,
        preventDefault() { defaultPrevented = true; },
        stopPropagation() { stopped = true; },
        stopImmediatePropagation() { stopped = true; },
      }, ev);
      const fns = (winListeners.get(type) || []).slice();
      for (const fn of fns) {
        if (stopped) break;
        fn(e);
      }
      return { defaultPrevented, stopped };
    },
    _winListeners: winListeners,
  };

  const urlObj = {
    createObjectURL: () => 'blob:http://localhost:8787/mock-export',
    revokeObjectURL: () => {},
  };

  const ctx = {
    window: win,
    document: doc,
    localStorage: storage,
    location: win.location,
    navigator: { clipboard: { writeText: async () => {} } },
    URL: Object.assign(function MockURL(s, b) { return new globalThis.URL(s, b); }, urlObj),
    Blob: CaptureBlob,
    fetch: opts.fetch || (async () => ({ ok: false, status: 503, json: async () => ({ error: 'offline' }) })),
    Image: opts.Image || class MockImage {
      set src(v) { this._src = v; queueMicrotask(() => this.onload && this.onload()); }
      get src() { return this._src; }
    },
    FileReader: opts.FileReader || class MockReader {
      readAsText(file) { this.result = file._content; if (this.onload) this.onload(); }
    },
    setTimeout: opts.setTimeout || (() => 1),
    clearTimeout: () => {},
    setInterval: () => { intervalCalls += 1; return intervalCalls; },
    clearInterval: () => {},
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
    WeakSet,
    RegExp,
    Error,
    Promise,
    encodeURIComponent,
    decodeURIComponent,
    parseInt,
    parseFloat,
    isFinite,
    toast: (m) => toasts.push(String(m)),
    _toasts: toasts,
    _els: els,
    _storage: storage,
    _capturedBlobs: capturedBlobs,
    get _intervalCalls() { return intervalCalls; },
  };
  win.URL = ctx.URL;
  win.fetch = ctx.fetch;
  win.toast = ctx.toast;
  win.requestAnimationFrame = ctx.requestAnimationFrame;
  win.cancelAnimationFrame = ctx.cancelAnimationFrame;
  win.document = doc;
  ctx.globalThis = ctx;
  ctx.self = ctx;
  return vm.createContext(ctx);
}

// ---------------------------------------------------------------------------
// (a) Export secret stripping & legacy settings cleanup
// ---------------------------------------------------------------------------
test('r101a P0-2(a): envelope excludes settings/key keys, cleans legacy sections, deep-strips secrets on exportEnvelope & exportJson without touching localStorage', () => {
  const secretGemini = 'AIzaSECRET_GEMINI_PLAINTEXT_987654';
  const secretLlm = 'sk-SECRET_LLM_PLAINTEXT_123456';
  const secretNestedApiKey = 'NESTED_API_KEY_VALUE_ABC';
  const secretToken = 'BEARER_TOKEN_VALUE_XYZ';
  const secretPassword = 'MY_PASSWORD_VALUE_789';
  const secretCred = 'CRED_VALUE_000';

  const secretAccessKey = 'ACCESS_KEY_VALUE_321';
  const secretPrivateKey = 'PRIVATE_KEY_VALUE_654';
  const secretCustomKey = 'CUSTOM_KEY_VALUE_111';
  const secretSnakeApiKey = 'SNAKE_API_KEY_VALUE_222';
  const directorKeyframes = [
    { id: 'kf_1', entityId: 'ent_1', t: 0, x: 0, y: 1.5, z: 0, yaw: 0 },
    { id: 'kf_2', entityId: 'ent_1', t: 2.5, x: 3.2, y: 1.5, z: -1.4, yaw: 45 },
  ];

  const legacyEnv = {
    schemaVersion: 1,
    revision: 3,
    updatedAt: '2026-12-30T00:00:00.000Z',
    projectId: 'proj_sec',
    sections: {
      reelnode_studio_settings_v1: { geminiKey: secretGemini, llmKey: secretLlm },
      settings: { geminiKey: secretGemini },
      reelnode_custom_api_key_v1: { val: 'SHOULD_DROP' },
      reelnode_q1_timeline_state_v1: {
        zoom: 2,
        nested: {
          apiKey: secretNestedApiKey,
          geminiKey: secretGemini,
          llmKey: secretLlm,
          accessKey: secretAccessKey,
          privateKey: secretPrivateKey,
          customKey: secretCustomKey,
          api_key: secretSnakeApiKey,
          token: secretToken,
          secret: 'TOP_SECRET_VAL',
          password: secretPassword,
          credential: secretCred,
          keepMe: 'hello-world',
        },
      },
      directorStage: {
        keyframes: directorKeyframes,
        keyframe: { t: 0, easing: 'linear' },
        keyLight: { preset: 'rembrandt', intensity: 0.9 },
        keyPoints: [[0, 0], [1, 1]],
        geminiKey: secretGemini,
        llmKey: secretLlm,
        accessKey: secretAccessKey,
        privateKey: secretPrivateKey,
        customKey: secretCustomKey,
        api_key: secretSnakeApiKey,
      },
    },
  };

  const storage = createStorageMock({
    reelnode_active_project_id_v1: 'proj_sec',
    reelnode_studio_settings_v1: JSON.stringify({
      geminiKey: secretGemini,
      llmKey: secretLlm,
      geminiUrl: 'https://my-local-gemini.example',
    }),
    'reelnode_project_envelope_v1::proj_sec': JSON.stringify(legacyEnv),
  });

  const ctx = createBaseHarness({ storage });
  vm.runInContext(readCanvas('canvas/mvp-project-envelope.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-core.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-nodes.js'), ctx);

  const env = ctx.window.ReelNodeEnvelope;
  assert.equal(env.isExcludedKey('reelnode_studio_settings_v1'), true);
  assert.equal(env.isExcludedKey('reelnode_any_API_KEY_store'), true);
  assert.equal(env.isExcludedKey('reelnode_extra_Settings_v2'), true);
  assert.equal(env.isExcludedKey('reelnode_q1_timeline_state_v1'), false);
  assert.equal(env.isExcludedKey('reelnode_studio_mvp_v3'), false);

  // Mirroring settings / key keys into envelope must be ignored
  storage.setItem('reelnode_studio_settings_v1', JSON.stringify({ geminiKey: secretGemini, llmKey: secretLlm }));
  storage.setItem('reelnode_extra_key_blob', JSON.stringify({ value: 'SHOULD_NOT_MIRROR' }));
  const afterLoadEnv = env.getEnvelope('proj_sec');
  assert.equal(afterLoadEnv.sections.reelnode_studio_settings_v1, undefined);
  assert.equal(afterLoadEnv.sections.settings, undefined);
  assert.equal(afterLoadEnv.sections.reelnode_custom_api_key_v1, undefined);
  assert.equal(afterLoadEnv.sections.reelnode_extra_key_blob, undefined);

  // Persisted envelope on disk must also have had forbidden sections cleaned
  const diskEnv = JSON.parse(storage.getItem('reelnode_project_envelope_v1::proj_sec'));
  assert.equal(diskEnv.sections.reelnode_studio_settings_v1, undefined);
  assert.equal(diskEnv.sections.settings, undefined);

  // exportEnvelope strips deeply nested secrets + settings
  const exportedEnv = env.exportEnvelope({
    settings: { geminiKey: secretGemini },
    deepWrap: { inner: { apiKey: secretNestedApiKey, okField: 'safe' } },
  }, 'proj_sec');
  const exportedEnvStr = JSON.stringify(exportedEnv);
  assert.ok(!exportedEnvStr.includes(secretGemini));
  assert.ok(!exportedEnvStr.includes(secretLlm));
  assert.ok(!exportedEnvStr.includes(secretNestedApiKey));
  assert.ok(!exportedEnvStr.includes(secretToken));
  assert.ok(!exportedEnvStr.includes('TOP_SECRET_VAL'));
  assert.ok(!exportedEnvStr.includes(secretPassword));
  assert.ok(!exportedEnvStr.includes(secretCred));
  assert.ok(!exportedEnvStr.includes(secretAccessKey));
  assert.ok(!exportedEnvStr.includes(secretPrivateKey));
  assert.ok(!exportedEnvStr.includes(secretCustomKey));
  assert.ok(!exportedEnvStr.includes(secretSnakeApiKey));
  assert.equal(exportedEnv.sections.settings, undefined);
  assert.equal(exportedEnv.sections.reelnode_studio_settings_v1, undefined);
  assert.equal(exportedEnv.sections.reelnode_q1_timeline_state_v1.nested.keepMe, 'hello-world');
  assert.equal(exportedEnv.sections.directorStage.geminiKey, undefined);
  assert.equal(exportedEnv.sections.directorStage.llmKey, undefined);
  assert.equal(exportedEnv.sections.directorStage.accessKey, undefined);
  assert.equal(exportedEnv.sections.directorStage.privateKey, undefined);
  assert.equal(exportedEnv.sections.directorStage.customKey, undefined);
  assert.equal(exportedEnv.sections.directorStage.api_key, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(exportedEnv.sections.directorStage.keyframes)), directorKeyframes);
  assert.deepEqual(JSON.parse(JSON.stringify(exportedEnv.sections.directorStage.keyframe)), { t: 0, easing: 'linear' });
  assert.deepEqual(JSON.parse(JSON.stringify(exportedEnv.sections.directorStage.keyLight)), { preset: 'rembrandt', intensity: 0.9 });
  assert.deepEqual(JSON.parse(JSON.stringify(exportedEnv.sections.directorStage.keyPoints)), [[0, 0], [1, 1]]);

  // exportJson strips secrets inside nodes AND envelope while preserving director keyframes/keyLight/keyPoints
  vm.runInContext(`
    state.projectId = 'proj_sec';
    state.nodes = [{
      id: 'n1',
      type: 'text',
      title: 'Safe',
      x: 0,
      y: 0,
      data: {
        prompt: 'hi',
        geminiKey: '${secretGemini}',
        llmKey: '${secretLlm}',
        accessKey: '${secretAccessKey}',
        privateKey: '${secretPrivateKey}',
        customKey: '${secretCustomKey}',
        api_key: '${secretSnakeApiKey}',
        apiKey: '${secretNestedApiKey}',
        keyframes: ${JSON.stringify(directorKeyframes)},
        keyframe: { t: 0, easing: 'linear' },
        keyLight: { preset: 'rembrandt', intensity: 0.9 },
        keyPoints: [[0, 0], [1, 1]],
        deep: { token: '${secretToken}', settings: { geminiKey: '${secretGemini}' } }
      }
    }];
    state.edges = [];
    state.groups = [];
  `, ctx);
  ctx.exportJson();
  assert.equal(ctx._capturedBlobs.length, 1);
  const exportedJsonStr = ctx._capturedBlobs[0].textContent;
  assert.ok(!exportedJsonStr.includes(secretGemini));
  assert.ok(!exportedJsonStr.includes(secretLlm));
  assert.ok(!exportedJsonStr.includes(secretNestedApiKey));
  assert.ok(!exportedJsonStr.includes(secretAccessKey));
  assert.ok(!exportedJsonStr.includes(secretPrivateKey));
  assert.ok(!exportedJsonStr.includes(secretCustomKey));
  assert.ok(!exportedJsonStr.includes(secretSnakeApiKey));
  assert.ok(!exportedJsonStr.includes(secretToken));
  assert.ok(!exportedJsonStr.includes('settings'));
  const exportedJsonObj = JSON.parse(exportedJsonStr);
  assert.equal(exportedJsonObj.nodes[0].data.prompt, 'hi');
  assert.equal(exportedJsonObj.nodes[0].data.geminiKey, undefined);
  assert.deepEqual(exportedJsonObj.nodes[0].data.keyframes, directorKeyframes);
  assert.deepEqual(exportedJsonObj.nodes[0].data.keyframe, { t: 0, easing: 'linear' });
  assert.deepEqual(exportedJsonObj.nodes[0].data.keyLight, { preset: 'rembrandt', intensity: 0.9 });
  assert.deepEqual(exportedJsonObj.nodes[0].data.keyPoints, [[0, 0], [1, 1]]);
  assert.deepEqual(exportedJsonObj.envelope.sections.directorStage.keyframes, directorKeyframes);

  // exportJson fallback (when ReelNodeEnvelope is unavailable) must match the same rule
  const savedEnvelopeApi = ctx.window.ReelNodeEnvelope;
  ctx.window.ReelNodeEnvelope = undefined;
  try {
    ctx.exportJson();
  } finally {
    ctx.window.ReelNodeEnvelope = savedEnvelopeApi;
  }
  assert.equal(ctx._capturedBlobs.length, 2);
  const fallbackJsonStr = ctx._capturedBlobs[1].textContent;
  assert.ok(!fallbackJsonStr.includes(secretGemini));
  assert.ok(!fallbackJsonStr.includes(secretLlm));
  assert.ok(!fallbackJsonStr.includes(secretAccessKey));
  assert.ok(!fallbackJsonStr.includes(secretPrivateKey));
  assert.ok(!fallbackJsonStr.includes(secretCustomKey));
  assert.ok(!fallbackJsonStr.includes(secretSnakeApiKey));
  assert.ok(!fallbackJsonStr.includes(secretNestedApiKey));
  assert.ok(!fallbackJsonStr.includes(secretToken));
  const fallbackJsonObj = JSON.parse(fallbackJsonStr);
  assert.equal(fallbackJsonObj.nodes[0].data.geminiKey, undefined);
  assert.deepEqual(fallbackJsonObj.nodes[0].data.keyframes, directorKeyframes);
  assert.deepEqual(fallbackJsonObj.nodes[0].data.keyframe, { t: 0, easing: 'linear' });
  assert.deepEqual(fallbackJsonObj.nodes[0].data.keyLight, { preset: 'rembrandt', intensity: 0.9 });
  assert.deepEqual(fallbackJsonObj.nodes[0].data.keyPoints, [[0, 0], [1, 1]]);

  // Local localStorage settings MUST remain completely intact
  const localSettingsAfter = JSON.parse(storage.getItem('reelnode_studio_settings_v1'));
  assert.equal(localSettingsAfter.geminiKey, secretGemini);
  assert.equal(localSettingsAfter.llmKey, secretLlm);
});

// ---------------------------------------------------------------------------
// (b) Import never overwrites local settings or writes imported keys
// ---------------------------------------------------------------------------
test('r101a P0-2(b): importEnvelope and yingce-parity JSON import never overwrite local settings or persist imported keys', () => {
  const localSettings = {
    geminiKey: 'LOCAL_GEMINI_KEEP',
    llmKey: 'LOCAL_LLM_KEEP',
    geminiUrl: 'https://local.example/gemini',
    llmUrl: 'https://local.example/llm',
  };
  const maliciousPayload = {
    projectId: 'proj_imp',
    settings: { geminiKey: 'EVIL_GEMINI', llmKey: 'EVIL_LLM', geminiUrl: 'https://evil.example' },
    nodes: [{ id: 'n_101', type: 'text', title: 'Imported', x: 0, y: 0, data: { prompt: 'ok' } }],
    edges: [],
    envelope: {
      schemaVersion: 1,
      projectId: 'proj_imp',
      sections: {
        reelnode_studio_settings_v1: { geminiKey: 'EVIL_GEMINI', geminiUrl: 'https://evil.example' },
        settings: { llmKey: 'EVIL_LLM' },
        reelnode_custom_key_v1: { val: 'EVIL_KEY' },
        reelnode_q1_timeline_state_v1: {
          zoom: 4,
          geminiKey: 'EVIL_GEMINI',
          geminiUrl: 'https://evil.example',
          llmUrl: 'https://evil.example/llm',
          omniUrl: 'https://evil.example/omni',
          bgmUrl: 'https://evil.example/bgm',
        },
      },
    },
  };

  // Case 1: Local already has settings
  const storageWithLocal = createStorageMock({
    reelnode_studio_settings_v1: JSON.stringify(localSettings),
  });
  const ctx1 = createBaseHarness({ storage: storageWithLocal });
  vm.runInContext(readCanvas('canvas/mvp-project-envelope.js'), ctx1);
  vm.runInContext(readCanvas('canvas/mvp-core.js'), ctx1);
  vm.runInContext(readCanvas('canvas/mvp-nodes.js'), ctx1);
  ctx1.renderAll = () => {};
  ctx1.fitCanvasView = () => {};
  vm.runInContext(readCanvas('canvas/mvp-yingce-parity.js'), ctx1);

  const inp1 = ctx1._els.get('jsonFileInput');
  inp1.files = [{ _content: JSON.stringify(maliciousPayload) }];
  inp1.dispatch('change', { target: inp1, files: inp1.files });

  assert.deepEqual(JSON.parse(storageWithLocal.getItem('reelnode_studio_settings_v1')), localSettings);
  const env1Str = JSON.stringify(ctx1.window.ReelNodeEnvelope.getEnvelope('proj_imp'));
  assert.ok(!env1Str.includes('EVIL_GEMINI'));
  assert.ok(!env1Str.includes('EVIL_LLM'));
  assert.ok(!env1Str.includes('https://evil.example'));
  assert.equal(ctx1.window.ReelNodeEnvelope.getSection('reelnode_q1_timeline_state_v1', null, 'proj_imp').zoom, 4);

  // Case 2: Local has NO settings -> imported keys must NOT hit localStorage or envelope
  const storageEmpty = createStorageMock({});
  const ctx2 = createBaseHarness({ storage: storageEmpty });
  vm.runInContext(readCanvas('canvas/mvp-project-envelope.js'), ctx2);
  ctx2.window.ReelNodeEnvelope.importEnvelope(maliciousPayload.envelope, { projectId: 'proj_imp', force: true, silent: true });
  assert.equal(storageEmpty.getItem('reelnode_studio_settings_v1'), null);
  const dump2 = JSON.stringify(storageEmpty._dump());
  assert.ok(!dump2.includes('EVIL_GEMINI'));
  assert.ok(!dump2.includes('EVIL_LLM'));
  assert.ok(!dump2.includes('https://evil.example'));
});

// ---------------------------------------------------------------------------
// (c) 5-char HTML escaping incl. single quote + director-stage/inspector/nodes
// ---------------------------------------------------------------------------
test('r101a P0-4(c): director-stage escapes attrs/color style injection, inspector escapes kind/voice, nodes escapes mode, and all modified helper modules escape single quote', async () => {
  const rawXss = `a'"><&b`;
  const escaped = `a&#39;&quot;&gt;&lt;&amp;b`;

  // 1. mvp-director-stage.js real openModal render path
  const badScene = {
    projectId: 'default',
    targetShotId: `shot'"><&1`,
    durationSec: 12,
    entities: [
      {
        id: `ent'"><&1`,
        type: `custom'"><&`,
        name: rawXss,
        color: `red;background-image:url(javascript:alert(1))`,
        x: 0, y: 0, z: 0, yaw: 0,
      },
    ],
    keyframes: [
      { id: `kf'"><&1`, entityId: `ent'"><&1`, t: 1.5, easing: `ease'"><&`, x: 0, y: 0, z: 0, yaw: 0 },
    ],
  };
  const dsStorage = createStorageMock({
    reelnode_director_stage_v1_default: JSON.stringify(badScene),
  });
  const ctxDs = createBaseHarness({ storage: dsStorage });
  vm.runInContext(readCanvas('canvas/mvp-core.js'), ctxDs);
  vm.runInContext(`state.nodes = [{ id: "shot'\\"><&1", type: 'video', title: "Shot 'Title' <x>", x: 0, y: 0, data: {} }];`, ctxDs);
  ctxDs.window.state = vm.runInContext('state', ctxDs);
  vm.runInContext(readCanvas('canvas/mvp-director-stage.js'), ctxDs);
  ctxDs._els.get('btnDirectorStage').dispatch('click');
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  const entHtml = ctxDs._els.get('dsEntityList').innerHTML;
  const selHtml = ctxDs._els.get('dsTargetShot').innerHTML;
  const kfHtml = ctxDs._els.get('dsKfList').innerHTML;
  assert.ok(entHtml.includes(escaped), `entity HTML must escape payload: ${entHtml}`);
  assert.ok(entHtml.includes('background:#38bdf8'), `malicious color must fallback to safe #38bdf8: ${entHtml}`);
  assert.ok(!entHtml.includes('javascript:'), 'style injection must be rejected');
  assert.ok(selHtml.includes(`value="shot&#39;&quot;&gt;&lt;&amp;1"`), `option value must be escaped: ${selHtml}`);
  assert.ok(selHtml.includes(`Shot &#39;Title&#39; &lt;x&gt;`), `option label must be escaped: ${selHtml}`);
  assert.ok(kfHtml.includes(`data-kf-del="kf&#39;&quot;&gt;&lt;&amp;1"`), `kf-del must be escaped: ${kfHtml}`);

  // 2. mvp-inspector.js real renderInspector vault tab
  const ctxInsp = createBaseHarness();
  vm.runInContext(readCanvas('canvas/mvp-core.js'), ctxInsp);
  vm.runInContext(readCanvas('canvas/mvp-nodes.js'), ctxInsp);
  vm.runInContext(readCanvas('canvas/mvp-inspector.js'), ctxInsp);
  ctxInsp.window.setSubjectVault([{ tag: 't1', kind: rawXss, descriptor: rawXss, voice: rawXss, hasRef: true }]);
  ctxInsp.document.getElementById('inspectorBody')._qMap = { '#btnAddEnt': createEl('button', 'btnAddEnt') };
  vm.runInContext(`activeInspTab = 'vault';`, ctxInsp);
  ctxInsp.renderInspector();
  const inspHtml = ctxInsp._els.get('inspectorBody').innerHTML;
  assert.ok(inspHtml.includes(`<span class="node-badge">${escaped}</span>`), 'e.kind escaped');
  assert.ok(inspHtml.includes(`音色 ${escaped}`), 'e.voice escaped');

  // 3. mvp-nodes.js real renderTimeline audio mode
  ctxInsp.drawPreviewFrame = () => {};
  const audioLane = ctxInsp.document.getElementById('tlAudioLane');
  const createdClips = [];
  const origCreate = ctxInsp.document.createElement;
  ctxInsp.document.createElement = (tag) => {
    const el = origCreate(tag);
    createdClips.push(el);
    return el;
  };
  vm.runInContext(`
    state.nodes = [{ id: 'a1', type: 'audio', title: 'Aud', data: { mode: "a'\\"><&b" } }];
    state.timelineOrder = [{ nodeId: 'a1', kind: 'audio', duration: 5, trimStart: 0 }];
  `, ctxInsp);
  ctxInsp.renderTimeline();
  const clipHtml = createdClips.map((e) => e.innerHTML).join('\n');
  assert.ok(clipHtml.includes(`${escaped} · 5.0s`), `timeline mode must be escaped: ${clipHtml}`);
  assert.ok(!audioLane.innerHTML.includes(rawXss));

  // 4. All 8 modified helper modules escape single quote when executed directly
  const helperSpecs = [
    { file: 'canvas/mvp-voice-pipeline.js', fn: 'esc' },
    { file: 'canvas/mvp-turnaround-backfill.js', fn: 'esc' },
    { file: 'canvas/mvp-smart-rough-cut.js', fn: 'escapeHtml' },
    { file: 'canvas/mvp-quality-gates.js', fn: 'esc' },
    { file: 'canvas/mvp-lighting-presets.js', fn: 'escapeHtml' },
    { file: 'canvas/mvp-character-wardrobe.js', fn: 'escHtml' },
    { file: 'canvas/mvp-flow-planner.js', fn: 'escHtml' },
    { file: 'canvas/mvp-segment-prompt.js', fn: 'safeHtml' },
  ];
  for (const spec of helperSpecs) {
    const src = readCanvas(spec.file);
    // Load the real helper function into an isolated VM WITHOUT global escapeHtml so fallback branches are exercised too
    const match = src.match(new RegExp(`function ${spec.fn}\\([^)]*\\)\\s*\\{[\\s\\S]*?\\n  \\}`));
    assert.ok(match, `${spec.fn} found in ${spec.file}`);
    const isoCtx = vm.createContext({ String, Object, Array });
    const fn = vm.runInContext(`(${match[0]})`, isoCtx);
    assert.equal(fn(rawXss), escaped, `${spec.file}:${spec.fn} must escape all 5 chars including single quote`);
  }
});

// ---------------------------------------------------------------------------
// (d) sanitizeImageUrl & mvp-reference turnaround/anchor grids
// ---------------------------------------------------------------------------
test('r101a P0-4(d): sanitizeImageUrl blocks javascript/data:text/html/vbscript/file/protocol-relative and allows http/https/data:image/blob/relative', () => {
  const ctx = createBaseHarness();
  vm.runInContext(readCanvas('canvas/mvp-core.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-nodes.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-reference.js'), ctx);
  const sanitize = ctx.window.sanitizeImageUrl;
  assert.equal(typeof sanitize, 'function');

  // Negative cases
  assert.equal(sanitize('javascript:alert(1)'), '');
  assert.equal(sanitize('JAVASCRIPT:alert(1)'), '');
  assert.equal(sanitize('java\tscript:alert(1)'), '');
  assert.equal(sanitize('data:text/html,<script>alert(1)</script>'), '');
  assert.equal(sanitize('vbscript:msgbox(1)'), '');
  assert.equal(sanitize('file:///etc/passwd'), '');
  assert.equal(sanitize('//evil.example/x.png'), '');
  assert.equal(sanitize('a\\b.png'), '');

  // Positive cases
  assert.equal(sanitize('http://example.com/a.png'), 'http://example.com/a.png');
  assert.equal(sanitize('https://example.com/a.png'), 'https://example.com/a.png');
  assert.equal(sanitize('data:image/png;base64,AAAA'), 'data:image/png;base64,AAAA');
  assert.equal(sanitize('blob:http://localhost:8787/abc-123'), 'blob:http://localhost:8787/abc-123');
  assert.equal(sanitize('/assets/a.png'), '/assets/a.png');
  assert.equal(sanitize('./assets/a.png'), './assets/a.png');
  assert.equal(sanitize('../assets/a.png'), '../assets/a.png');
  assert.equal(sanitize('assets/a.png'), 'assets/a.png');

  // Real render output of buildTurnaround4Body & buildAnchorGridBody must strip malicious frame URLs
  ctx.generateDemoFrame = () => 'javascript:alert(1)';
  const tBody = createEl('div');
  tBody.querySelector = () => createEl('div');
  ctx.buildTurnaround4Body(tBody, { id: 't1', type: 'turnaround_4', title: 'T', data: { preset: 'turnaround4' } });
  assert.ok(!tBody.innerHTML.includes('javascript:'), 'turnaround_4 must block javascript: img src');
  assert.ok(!tBody.innerHTML.includes('<img'), 'turnaround_4 must omit img when sanitized src is empty');

  ctx.generateDemoFrame = () => 'data:text/html,<h1>x</h1>';
  const aBody = createEl('div');
  aBody.querySelector = () => createEl('div');
  ctx.buildAnchorGridBody(aBody, { id: 'a1', type: 'anchor_grid', title: 'A', data: { preset: 'character_turnaround' } });
  assert.ok(!aBody.innerHTML.includes('data:text/html'), 'anchor_grid must block data:text/html img src');
  assert.ok(!aBody.innerHTML.includes('<img'), 'anchor_grid must omit img when sanitized src is empty');
});

// ---------------------------------------------------------------------------
// (e) Agent status label mapping & (f) Review credentials UI (incl. file://)
// ---------------------------------------------------------------------------
test('r101a P1(e)(f): status labels never misreport failed/rejected/unknown as 已入轨; review card uses in-memory password credentials and focuses on 403 HUMAN_PROOF_REQUIRED', async () => {
  const requests = [];
  const storage = createStorageMock({});
  const ctx = createBaseHarness({
    storage,
    location: { protocol: 'file:', origin: 'null', hostname: '' },
    confirm: () => true,
    fetch: async (url, init) => {
      requests.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return { ok: false, status: 403, json: async () => ({ error: 'HUMAN_PROOF_REQUIRED' }) };
    },
  });
  vm.runInContext(readCanvas('canvas/mvp-core.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-nodes.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-inspector.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-render.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-r3-tools.js'), ctx);
  const eventsSrc = readCanvas('canvas/mvp-events.js').replace(/\ninit\(\);\nbindAgentConsole\(\);\s*$/, '');
  vm.runInContext(eventsSrc, ctx);
  ctx.renderNodes = () => {};
  ctx.updateNodePatch = () => true;

  // Status label mapping via both formatAgentStatusLabel and getAgentStatusMeta
  const fmt = ctx.window.formatAgentStatusLabel;
  assert.equal(fmt('done', 100), '已入轨');
  assert.equal(fmt('approved', 100), '已入轨');
  assert.equal(fmt('completed', 100), '已入轨');
  assert.equal(fmt('failed', 0), '失败');
  assert.equal(fmt('rejected', 0), '已打回');
  assert.equal(fmt('pending', 0), '待领取');
  assert.match(fmt('claimed', 25), /已领取/);
  assert.match(fmt('in_progress', 60), /生成中.*60%/);
  assert.equal(fmt('awaiting_review', 100), '待审片');
  assert.match(fmt('mystery_state', 0), /未知状态.*mystery_state/);
  assert.notEqual(ctx.getAgentStatusMeta({ data: { agentStatus: 'failed' } }).badgeLabel, '已入轨');
  assert.notEqual(ctx.getAgentStatusMeta({ data: { agentStatus: 'rejected' } }).badgeLabel, '已入轨');
  assert.ok(!ctx.getAgentStatusMeta({ data: { agentStatus: 'weird' } }).badgeLabel.includes('已入轨'));

  // File:// with explicit backend URL + credential inputs
  ctx.document.getElementById('sseBackendUrl').value = 'http://localhost:8787';
  vm.runInContext(`
    state.projectId = 'ep_rev';
    state.nodes = [{ id: 'n_rev', type: 'image', title: 'Shot', x: 0, y: 0, data: { agentStatus: 'awaiting_review', agentPercent: 100 } }];
    selectedIds = new Set(['n_rev']);
  `, ctx);

  const fbInput = createEl('input', 'agentReviewFeedback');
  const confirmInput = createEl('input', 'agentHumanConfirmation');
  const tokenInput = createEl('input', 'agentHumanReviewToken');
  const btnApp = createEl('button', 'btnAgentApprove');
  const btnRej = createEl('button', 'btnAgentReject');
  const chk = createEl('input', 'chkRequireReview');
  const card = createEl('div', 'agentGateCard');
  card._qMap = {
    '#chkRequireReview': chk,
    '#btnAgentApprove': btnApp,
    '#btnAgentReject': btnRej,
    '#agentReviewFeedback': fbInput,
    '#agentHumanConfirmation': confirmInput,
    '#agentHumanReviewToken': tokenInput,
  };
  const origCreate = ctx.document.createElement;
  ctx.document.createElement = (tag) => (tag === 'div' && !ctx._cardUsed ? (ctx._cardUsed = true, card) : origCreate(tag));
  ctx.injectInspectorReviewCard();

  assert.match(card.innerHTML, /id="agentHumanConfirmation"[^>]*type="password"[^>]*autocomplete="off"/);
  assert.match(card.innerHTML, /id="agentHumanReviewToken"[^>]*type="password"[^>]*autocomplete="off"/);

  // Empty credentials -> no cred headers, no X-ReelNode-Review-Intent, 403 focuses confirmation input
  const resEmpty = await ctx.window._lastSubmitReviewDecision('approve');
  assert.equal(resEmpty.ok, false);
  assert.equal(resEmpty.error, 'HUMAN_PROOF_REQUIRED');
  assert.equal(requests[0].headers['x-reelnode-human-confirmation'], undefined);
  assert.equal(requests[0].headers['x-reelnode-human-review-token'], undefined);
  assert.equal(requests[0].headers['X-ReelNode-Review-Intent'], undefined);
  assert.equal(confirmInput.focused, true);
  const toastTexts = (ctx._els.get('toastWrap').children || []).map((c) => c.textContent);
  assert.ok(toastTexts.some((m) => m.includes('需填写人工确认码或审片 token 后重试')), `expected toast, got: ${JSON.stringify(toastTexts)}`);

  // Filled credentials -> headers sent, NOT written to localStorage
  confirmInput.value = 'CONF-9988';
  tokenInput.value = 'TOK-7766';
  ctx.renderInspector = () => {};
  ctx.fetch = async (url, init) => {
    requests.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  ctx.window.fetch = ctx.fetch;
  const resOk = await ctx.window._lastSubmitReviewDecision('approve');
  assert.equal(resOk.ok, true);
  assert.equal(requests[1].headers['x-reelnode-human-confirmation'], 'CONF-9988');
  assert.equal(requests[1].headers['x-reelnode-human-review-token'], 'TOK-7766');
  const dumped = JSON.stringify(storage._dump());
  assert.ok(!dumped.includes('CONF-9988'));
  assert.ok(!dumped.includes('TOK-7766'));
});

// ---------------------------------------------------------------------------
// (g) Fake generators replaced with honest errors
// ---------------------------------------------------------------------------
test('r101a P1(g): ai-shots, buildImageBody gen, buildVideoBody gen, and webbridge simulated ingest report honestly without mutating node data', () => {
  const ctx = createBaseHarness();
  vm.runInContext(readCanvas('canvas/mvp-core.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-nodes.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-inspector.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-render.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-r3-tools.js'), ctx);
  const eventsSrc = readCanvas('canvas/mvp-events.js').replace(/\ninit\(\);\nbindAgentConsole\(\);\s*$/, '');
  vm.runInContext(eventsSrc, ctx);
  ctx.renderNodes = () => {};
  ctx.renderAll = () => {};
  ctx.applyViewport = () => {};
  ctx.bindEvents();

  vm.runInContext(`settings.geminiKey = 'REAL_KEY_PRESENT';`, ctx);

  // 1. ai-shots does NOT append fake shots
  const scrNode = { id: 's1', type: 'script', title: 'S', data: { shots: [{ num: '01', size: 'MS', move: 'push', duration: 3, imgPrompt: 'a' }] } };
  const scrBody = createEl('div');
  const aiBtn = createEl('button');
  const origCreate = ctx.document.createElement;
  ctx.document.createElement = (tag) => {
    const el = origCreate(tag);
    el.children = [origCreate('button'), origCreate('button')];
    el.querySelector = (s) => (s === '[data-act=ai-shots]' ? aiBtn : createEl('input'));
    return el;
  };
  ctx.buildScriptBody(scrBody, scrNode);
  aiBtn.dispatch('click');
  assert.equal(scrNode.data.shots.length, 1);

  // 2. buildImageBody gen does NOT set generated=true
  const imgNode = { id: 'i1', type: 'image', title: 'I', data: { ratio: '16:9', generated: false } };
  const imgBody = createEl('div');
  const imgGenBtn = createEl('button');
  const boxEl = createEl('div');
  boxEl._qMap = { 'input[type=file]': createEl('input') };
  imgBody._qMap = {
    '.media-box': boxEl,
    '[data-k=ratio]': createEl('select'),
    '[data-k=lens]': createEl('input'),
    '[data-act=gen]': imgGenBtn,
  };
  ctx.buildImageBody(imgBody, imgNode);
  imgGenBtn.dispatch('click');
  assert.equal(imgNode.data.generated, false);
  assert.equal(imgNode.data.seed, undefined);

  // 3. buildVideoBody gen does NOT start setInterval or set generated=true
  const vidNode = { id: 'v1', type: 'video', title: 'V', data: { move: 'push', duration: 3, generated: false } };
  const vidBody = createEl('div');
  const vidGenBtn = createEl('button');
  const vidBox = createEl('div');
  vidBox._qMap = { 'input[type=file]': createEl('input') };
  vidBody._qMap = {
    '.media-box': vidBox,
    '[data-act=import]': createEl('button'),
    'input[type=file]': createEl('input'),
    '[data-k=model]': createEl('select'),
    '[data-k=nativeAudio]': createEl('input'),
    '[data-k=refinePrompt]': createEl('input'),
    'input[type=range]': createEl('input'),
    '[data-act=gen]': vidGenBtn,
  };
  ctx.buildVideoBody(vidBody, vidNode);
  const beforeIntervals = ctx._intervalCalls;
  vidGenBtn.dispatch('click');
  assert.equal(ctx._intervalCalls, beforeIntervals);
  assert.equal(vidNode.data.generated, false);

  // 4. mvp-events webbridge apply does NOT push fake Take or set generated=true
  vm.runInContext(`
    r3Mode = { mode: 'webbridge', imgNode: { id: 'wb1', type: 'image', title: 'WB', data: { generated: false, takes: [] } } };
    wbDraft = { jid: 'j1', expectedFile: 'wb1__j1.png' };
  `, ctx);
  ctx._els.get('btnApplyR3').dispatch('click');
  assert.equal(vm.runInContext('r3Mode.imgNode.data.generated', ctx), false);
  assert.equal(vm.runInContext('r3Mode.imgNode.data.takes.length', ctx), 0);

  // 5. mvp-inspector #btnWbSimIngest labeled test-only & does NOT mutate node data
  vm.runInContext(`
    state.nodes = [{ id: 'i_wb', type: 'image', title: 'WBImg', x: 0, y: 0, data: { generated: false, takes: [{ id: 't0', label: 'Base' }] } }];
    selectedIds = new Set(['i_wb']);
    activeInspTab = 'props';
  `, ctx);
  const inspEl = ctx.document.getElementById('inspectorBody');
  const simBtn = createEl('button', 'btnWbSimIngest');
  inspEl._qMap = {
    '#camBody': createEl('select'),
    '#camLens': createEl('select'),
    '#btnTakePrev': createEl('button'),
    '#btnTakeNext': createEl('button'),
    '#btnTakeAdd': createEl('button'),
    '#btnTakeBranch': createEl('button'),
    '#btnWbSimIngest': simBtn,
  };
  ctx.renderInspector();
  assert.match(inspEl.innerHTML, /仅测试·模拟收片/);
  simBtn.dispatch('click');
  assert.equal(vm.runInContext('state.nodes[0].data.generated', ctx), false);
  assert.equal(vm.runInContext('state.nodes[0].data.takes.length', ctx), 1);
});

// ---------------------------------------------------------------------------
// (h) Undo batch + loadLocal syncProjectId + (i) Ctrl+C selection / v-spacing / paste coords
// ---------------------------------------------------------------------------
test('r101a P1(h)(i): withHistoryBatch collapses multi-push & recovers from throw; loadLocal syncs projectId; Ctrl+C respects text selection; vertical spacing & paste coords work', () => {
  const storage = createStorageMock({
    reelnode_studio_mvp_v3: JSON.stringify({
      projectId: 'proj_sync_42',
      nodes: [
        { id: 'n1', type: 'text', title: 'A', x: 0, y: 0, data: {} },
        { id: 'n2', type: 'image', title: 'B', x: 300, y: 0, data: {} },
      ],
      edges: [],
    }),
  });
  let selectedText = 'user highlighted text';
  const ctx = createBaseHarness({
    storage,
    getSelection: () => ({ toString: () => selectedText }),
  });
  vm.runInContext(readCanvas('canvas/mvp-project-envelope.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-core.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-nodes.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-inspector.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-render.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-r3-tools.js'), ctx);
  vm.runInContext(readCanvas('canvas/mvp-canvas-ux.js'), ctx);
  const eventsSrc = readCanvas('canvas/mvp-events.js').replace(/\ninit\(\);\nbindAgentConsole\(\);\s*$/, '');
  vm.runInContext(eventsSrc, ctx);
  ctx.renderAll = () => {};
  ctx.syncTimelineFromGraph = () => {};

  // loadLocal must call ReelNodeEnvelope.syncProjectId(state.projectId)
  const loaded = ctx.loadLocal();
  assert.equal(loaded, true);
  assert.equal(storage.getItem('reelnode_active_project_id_v1'), 'proj_sync_42');

  // withHistoryBatch: nested + thrown exception -> exactly 1 snapshot, undo restores pre-batch state
  assert.throws(() => {
    ctx.window.withHistoryBatch(() => {
      ctx.pushHistory();
      vm.runInContext(`state.nodes.push({ id: 'n3', type: 'video', title: 'C', x: 0, y: 0, data: {} });`, ctx);
      ctx.window.withHistoryBatch(() => {
        ctx.pushHistory();
        vm.runInContext(`state.nodes.push({ id: 'n4', type: 'audio', title: 'D', x: 0, y: 0, data: {} });`, ctx);
      });
      throw new Error('boom');
    });
  }, /boom/);
  assert.equal(vm.runInContext('historyStack.length', ctx), 1);
  // Ensure batch cleanly exited after exception so next pushHistory records normally
  ctx.undo();
  assert.equal(vm.runInContext('state.nodes.length', ctx), 2);

  // Ctrl+C with non-empty text selection MUST NOT hijack / preventDefault
  vm.runInContext(`selectedIds = new Set(['n1', 'n2']);`, ctx);
  assert.equal(ctx.window.shouldCopyCanvasNodesOnCtrlC(vm.runInContext('selectedIds', ctx), ctx.window), false);
  ctx.bindEvents();
  const resWithSel = ctx.window.dispatchWindow('keydown', { ctrlKey: true, key: 'c' });
  assert.equal(resWithSel.defaultPrevented, false);
  assert.equal(ctx.window.hasClipboardNodes(), false);

  // Ctrl+C with empty text selection copies nodes
  selectedText = '';
  assert.equal(ctx.window.shouldCopyCanvasNodesOnCtrlC(vm.runInContext('selectedIds', ctx), ctx.window), true);
  const resNoSel = ctx.window.dispatchWindow('keydown', { ctrlKey: true, key: 'c' });
  assert.equal(resNoSel.defaultPrevented, true);
  assert.equal(ctx.window.hasClipboardNodes(), true);

  // Paste at explicit world coordinates preserves relative offsets
  const pasted = ctx.window.pasteNodesFromClipboard({ worldX: 500, worldY: 400 });
  assert.equal(pasted.ok, true);
  assert.equal(pasted.nodes[0].x, 500);
  assert.equal(pasted.nodes[0].y, 400);
  assert.equal(pasted.nodes[1].x, 800);
  assert.equal(pasted.nodes[1].y, 400);

  // Context menu bulk delete collapses into ONE undo snapshot
  ctx.window.deleteNode = ctx.deleteNode;
  vm.runInContext(`historyStack = []; selectedIds = new Set(['${pasted.nodes[0].id}', '${pasted.nodes[1].id}']);`, ctx);
  const createdBtns = [];
  const origCreate = ctx.document.createElement;
  ctx.document.createElement = (tag) => {
    const el = origCreate(tag);
    if (tag === 'button') createdBtns.push(el);
    return el;
  };
  ctx.window.openContextMenu(100, 100, null);
  const delBtn = createdBtns.find((b) => b.textContent === '删除选中');
  assert.ok(delBtn, '删除选中 menu item present');
  delBtn.dispatch('click');
  assert.equal(vm.runInContext('historyStack.length', ctx), 1, 'bulk delete must create exactly 1 undo snapshot');

  // Vertical equal-spacing detection
  const vNodes = [
    { id: 'v1', type: 'image', x: 0, y: 0 },
    { id: 'v2', type: 'image', x: 0, y: 220 }, // h=180 -> gap 40
    { id: 'v3', type: 'image', x: 0, y: 441 }, // gap 41 (within tolerance 4 of 40)
  ];
  const vGuides = ctx.window.computeAlignGuidesData(['v3'], vNodes);
  assert.equal(vGuides.spacings.filter((s) => s.axis === 'v').length, 2);
});
