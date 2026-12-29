import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  buildLastFramePrompt as coreBuildLastFramePrompt,
  stripUnlistedCharacterClauses as coreStripUnlisted,
} from '../src/core/imagePromptLock.js';
import {
  buildTimedSegments as coreBuildTimedSegments,
  buildVideoPrompt as coreBuildVideoPrompt,
  generateHuobaoDualPrompts as coreGenerateDualPrompts,
} from '../src/core/huobaoPrompt.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.');

const CORE_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-core.js'), 'utf-8');
const HUOBAO_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-huobao-prompt.js'), 'utf-8');
const LIGHTING_SRC = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-lighting-presets.js'), 'utf-8');

function makeTmpDir(prefix = 'rn-r99c-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, LOOPBACK_IPV4, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

async function startServer(dataDir) {
  const port = await getFreePort();
  const base = `http://${LOOPBACK_IPV4}:${port}`;
  const child = spawn(process.execPath, ['server/index.mjs'], {
    env: { ...process.env, PORT: String(port), HOST: LOOPBACK_IPV4, DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server start timeout: ${logs}`)), 8000);
    const onData = (buf) => {
      const text = String(buf);
      logs += text;
      if (text.includes('listening on')) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited early (${code}): ${logs}`));
    });
  });

  const stop = async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((r) => child.once('exit', r));
    }
  };

  return { base, port, child, stop, getLogs: () => logs };
}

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
  const byId = new Map();
  const byAttr = new Map();
  const byShotCards = [];
  const el = {
    tagName: String(tag).toUpperCase(),
    id: attrs.id || '',
    type: attrs.type || '',
    value: attrs.value !== undefined ? String(attrs.value) : '',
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
    _innerHTML: '',
    get innerHTML() { return this._innerHTML; },
    set innerHTML(val) {
      this._innerHTML = String(val ?? '');
      // Parse minimal id / data-hb-field / data-hb-shot controls so event binding works on real HTML.
      byId.clear();
      byAttr.clear();
      byShotCards.length = 0;
      const idRe = /<(input|select|textarea|button)\b([^>]*?)\bid="([^"]+)"([^>]*)>/gi;
      let m;
      while ((m = idRe.exec(this._innerHTML)) !== null) {
        const tagN = m[1].toLowerCase();
        const attrAll = `${m[2]} ${m[4]}`;
        const valM = /\bvalue="([^"]*)"/i.exec(attrAll);
        const child = makeMiniEl(tagN, {
          id: m[3],
          value: valM ? valM[1] : '',
          checked: /\bchecked\b/i.test(attrAll),
        });
        byId.set(m[3], child);
      }
      const shotRe = /<div\b[^>]*data-hb-shot="(\d+)"[^>]*>([\s\S]*?)<\/div>\s*<\/div>\s*<\/div>/gi;
      let sm;
      while ((sm = shotRe.exec(this._innerHTML)) !== null) {
        const idx = sm[1];
        const cardHtml = sm[2];
        const card = makeMiniEl('div', { 'data-hb-shot': idx });
        const fieldInputs = [];
        const fRe = /<input\b([^>]*?)data-hb-field="([^"]+)"([^>]*)>/gi;
        let fm;
        while ((fm = fRe.exec(cardHtml)) !== null) {
          const all = `${fm[1]} ${fm[3]}`;
          const vmMatch = /\bvalue="([^"]*)"/i.exec(all);
          const inp = makeMiniEl('input', {
            'data-hb-field': fm[2],
            value: vmMatch ? vmMatch[1] : '',
          });
          fieldInputs.push(inp);
          byAttr.set(`${idx}:${fm[2]}`, inp);
        }
        card._fieldInputs = fieldInputs;
        byShotCards.push(card);
      }
    },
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
    querySelector(sel) {
      if (sel.startsWith('#')) {
        const id = sel.slice(1);
        if (byId.has(id)) return byId.get(id);
        for (const ch of children) {
          const hit = ch.querySelector(sel);
          if (hit) return hit;
        }
      }
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '[data-hb-shot]') return byShotCards;
      if (sel === '[data-hb-field]') return el._fieldInputs || [];
      return [];
    },
    getAttribute(k) { return attrs[k] !== undefined ? String(attrs[k]) : null; },
    _getShotInput(idx, field) { return byAttr.get(`${idx}:${field}`) || null; },
  };
  return el;
}

function makeCanvasSandbox({ loadHuobao = false, loadLighting = false, customFetch = null, locationProtocol = 'http:', locationOrigin = `http://${LOOPBACK_IPV4}:8787` } = {}) {
  const storage = createStorage();
  const elements = new Map();
  const toasts = [];
  let saveCalls = 0;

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
    location: { protocol: locationProtocol, origin: locationOrigin, host: locationOrigin.replace(/^https?:\/\//, '') },
    innerWidth: 1280,
    toast(msg) { toasts.push(String(msg)); },
    escapeHtml(s) {
      return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    },
    escapeAttr(s) {
      return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    },
    fetch: customFetch || globalThis.fetch,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  // Load real mvp-core.js so window.getSafeLocalBackendBase & window.getCurrentProjectId are real.
  vm.runInContext(CORE_SRC, sandbox, { filename: 'canvas/mvp-core.js' });
  // Spy on saveLocal after mvp-core loads (still calls original safely when possible).
  const origSaveLocal = sandbox.saveLocal;
  sandbox.saveLocal = function (...args) {
    saveCalls += 1;
    try {
      if (typeof origSaveLocal === 'function') return origSaveLocal.apply(this, args);
    } catch (_) { /* ignore missing DOM elements during headless save */ }
    return undefined;
  };
  sandbox.window.saveLocal = sandbox.saveLocal;

  if (loadHuobao) vm.runInContext(HUOBAO_SRC, sandbox, { filename: 'canvas/mvp-huobao-prompt.js' });
  if (loadLighting) vm.runInContext(LIGHTING_SRC, sandbox, { filename: 'canvas/mvp-lighting-presets.js' });

  return {
    sandbox,
    storage,
    elements,
    toasts,
    getSaveCalls: () => saveCalls,
    resetSaveCalls: () => { saveCalls = 0; },
  };
}

test('NF-1: browser & core preserve [[PROP_LOCK]]/[[CHAR_LOCK]] verbatim while stripping modern prop hits outside locks', () => {
  const ctx = makeCanvasSandbox({ loadHuobao: true });
  const br = ctx.sandbox.ReelNodeHuobaoPrompt;

  const propLock = '[[PROP_LOCK: 秘宝匣 | 材质:古木 | 颜色:暗棕 | 尺寸:20cm | 备注:内含遥控器与液晶电视残片 | #abcd1234]]';
  const charLock = '[[CHAR_LOCK: 林默 | 年龄:28岁 | 外观:手持遥控器虚影 | 服装:古装长袍 | fp=1234abcd]]';

  const block = {
    scene: '@古风大殿',
    characters: ['@林默'],
    era: 'ancient',
    sfx: `环境风声，${propLock}，桌上另有液晶电视杂音`,
    shots: [
      {
        scene: '@古风大殿',
        camera: '中景缓推',
        action: `${charLock}，林默站在案几旁，案上放着遥控器和液晶电视`,
        dialogue: '',
        atmosphere: '烛火摇曳',
        durationSec: 5,
      },
    ],
  };

  const brBlock = {
    ...block,
    characters: '@林默',
  };

  // Browser generateDualPrompts (exercises both image_prompt and video_prompt paths)
  const identityLock = '[[IDENTITY_LOCK: 林默 | 特征:手持遥控器虚影 | fp=99887766]]';
  const brDual = br.generateDualPrompts(
    {
      ...brBlock,
      shots: [{
        ...brBlock.shots[0],
        composition: `中景缓推，${propLock}，${charLock}，${identityLock}，案上另有遥控器和液晶电视`,
      }],
    },
    { era: 'ancient', stripModernProps: true },
  );
  // sanitizeReport.text holds the exact output of sanitizeFramePrompt before composeImagePromptLocks re-emits canonical lock headers.
  assert.ok(brDual.sanitizeReport.text.includes(propLock), 'browser image sanitizeReport must preserve [[PROP_LOCK]] verbatim');
  assert.ok(brDual.sanitizeReport.text.includes(charLock), 'browser image sanitizeReport must preserve [[CHAR_LOCK]] verbatim');
  assert.ok(brDual.image_prompt.includes(identityLock), 'browser image_prompt must preserve [[IDENTITY_LOCK]] verbatim');
  const brOutsideDualImg = brDual.image_prompt.replaceAll(identityLock, '').replaceAll(propLock, '').replaceAll(charLock, '');
  assert.ok(!brOutsideDualImg.includes('遥控器'), 'browser generateDualPrompts image_prompt must strip 遥控器 outside lock blocks');
  assert.ok(!brOutsideDualImg.includes('液晶电视'), 'browser generateDualPrompts image_prompt must strip 液晶电视 outside lock blocks');
  assert.ok(brDual.video_prompt.includes(propLock), 'browser video_prompt must preserve [[PROP_LOCK]] verbatim');
  assert.ok(brDual.video_prompt.includes(charLock), 'browser video_prompt must preserve [[CHAR_LOCK]] verbatim');
  const brOutsideVid = brDual.video_prompt.replaceAll(propLock, '').replaceAll(charLock, '');
  assert.ok(!brOutsideVid.includes('遥控器'), 'browser video_prompt must strip 遥控器 outside lock blocks');
  assert.ok(!brOutsideVid.includes('液晶电视'), 'browser video_prompt must strip 液晶电视 outside lock blocks');

  // Browser sanitizeFramePrompt on image_prompt-shaped text with [[PROP_LOCK]] and [[CHAR_LOCK]]
  const rawImg = `[首帧静态画面 / image_prompt]\n${propLock}\n${charLock}\n场景锚点：@古风大殿，茶几上摆着遥控器和液晶电视`;
  const brImgSan = br.sanitizeFramePrompt(rawImg, { era: 'ancient', stripModernProps: true });
  assert.ok(brImgSan.text.includes(propLock), 'browser image_prompt sanitize must preserve [[PROP_LOCK]] verbatim');
  assert.ok(brImgSan.text.includes(charLock), 'browser image_prompt sanitize must preserve [[CHAR_LOCK]] verbatim');
  const brOutsideImg = brImgSan.text.replaceAll(propLock, '').replaceAll(charLock, '');
  assert.ok(!brOutsideImg.includes('遥控器'), 'browser image_prompt must strip 遥控器 outside lock blocks');
  assert.ok(!brOutsideImg.includes('液晶电视'), 'browser image_prompt must strip 液晶电视 outside lock blocks');

  // Core generateHuobaoDualPrompts must behave identically
  const coreDual = coreGenerateDualPrompts(
    {
      ...block,
      shots: [{
        ...block.shots[0],
        image_prompt: rawImg,
      }],
    },
    { era: 'ancient', stripModernProps: true, enforceLocks: false },
  );
  assert.ok(coreDual.image_prompt.includes(propLock), 'core image_prompt must preserve [[PROP_LOCK]] verbatim');
  assert.ok(coreDual.image_prompt.includes(charLock), 'core image_prompt must preserve [[CHAR_LOCK]] verbatim');
  const coreOutsideImg = coreDual.image_prompt.replaceAll(propLock, '').replaceAll(charLock, '');
  assert.ok(!coreOutsideImg.includes('遥控器'), 'core image_prompt must strip 遥控器 outside lock blocks');
  assert.ok(!coreOutsideImg.includes('液晶电视'), 'core image_prompt must strip 液晶电视 outside lock blocks');

  assert.ok(coreDual.video_prompt.includes(propLock), 'core video_prompt must preserve [[PROP_LOCK]] verbatim');
  assert.ok(coreDual.video_prompt.includes(charLock), 'core video_prompt must preserve [[CHAR_LOCK]] verbatim');
  const coreOutsideVid = coreDual.video_prompt.replaceAll(propLock, '').replaceAll(charLock, '');
  assert.ok(!coreOutsideVid.includes('遥控器'), 'core video_prompt must strip 遥控器 outside lock blocks');
  assert.ok(!coreOutsideVid.includes('液晶电视'), 'core video_prompt must strip 液晶电视 outside lock blocks');
});

test('NF-2: batchInfer hits real server/index.mjs via loopback base with real projectId, respects overwrite false/true, scans video nodes, and fails closed on remote URL', async () => {
  const dataDir = makeTmpDir('rn-r99c-nf2-');
  const srv = await startServer(dataDir);
  const requests = [];
  const forwardingFetch = async (url, init) => {
    const body = init && init.body ? JSON.parse(String(init.body)) : null;
    requests.push({ url: String(url), method: (init && init.method) || 'GET', body });
    return globalThis.fetch(url, init);
  };

  try {
    const ctx = makeCanvasSandbox({ loadLighting: true, customFetch: forwardingFetch });
    const { sandbox, storage } = ctx;
    const lp = sandbox.ReelNodeLightingPresets;

    // Configure real state.projectId and #sseBackendUrl pointing at our real server
    vm.runInContext("state.projectId = 'proj_r99c_real';", sandbox);
    ctx.elements.set('sseBackendUrl', { value: srv.base });
    vm.runInContext(`
      state.nodes = [
        {
          id: 'shot_script_1',
          type: 'script',
          title: 'S01 · 烛光书房',
          data: {
            description: '夜晚昏黄烛光书房特写',
            atmosphere: '烛光摇曳',
            shotType: 'CU',
            lighting_style: '手填初始光效',
            depth_of_field: '',
            movement: '',
          },
        },
        {
          id: 'shot_video_2',
          type: 'video',
          title: 'S02 · 霓虹雨巷视频',
          data: {
            caption: '赛博霓虹雨夜慢推近景',
            atmosphere: '霓虹雨夜',
            move: 'push',
            lighting_style: '',
            depth_of_field: '',
            movement: '',
          },
        },
        {
          id: 'node_audio_1',
          type: 'audio',
          title: 'BGM',
          data: { prompt: '背景音乐' },
        },
      ];
    `, sandbox);

    // getShotCatalog scans both script and video nodes, excludes audio node
    const catalog = lp.getShotCatalog();
    assert.ok(catalog.some((s) => s.shotId === 'shot_script_1'), 'catalog must include script node');
    assert.ok(catalog.some((s) => s.shotId === 'shot_video_2'), 'catalog must include video node');
    assert.ok(!catalog.some((s) => s.shotId === 'node_audio_1'), 'catalog must exclude non-shot audio node');

    // 1) overwrite: false -> preserves manual lighting_style, fills empty fields on script & video
    ctx.resetSaveCalls();
    const resKeep = await lp.batchInfer({ overwrite: false });
    assert.equal(resKeep.ok, true);
    assert.equal(resKeep.mode, 'server');
    assert.equal(resKeep.overwrite, false);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, `${srv.base}/api/lighting-presets/batch-infer`);
    assert.equal(requests[0].body.projectId, 'proj_r99c_real');
    assert.equal(requests[0].body.overwrite, false);

    const nodesAfterKeep = vm.runInContext('state.nodes', sandbox);
    assert.equal(nodesAfterKeep[0].data.lighting_style, '手填初始光效', 'overwrite=false must keep existing lighting_style');
    assert.ok(nodesAfterKeep[0].data.depth_of_field, 'overwrite=false must fill empty depth_of_field');
    assert.ok(nodesAfterKeep[1].data.lighting_style, 'video node lighting_style must be backfilled');
    assert.ok(nodesAfterKeep[1].data.movement, 'video node movement must be backfilled');
    assert.ok(ctx.getSaveCalls() >= 1, 'canvas saveLocal must be called');
    assert.ok(storage.getItem('reelnode_lighting_presets_v1').includes('proj_r99c_real'), 'localStorage must store real projectId');

    // 2) overwrite: true -> overwrites manual lighting_style with real server inference
    const resOw = await lp.batchInfer({ overwrite: true });
    assert.equal(resOw.ok, true);
    assert.equal(resOw.mode, 'server');
    assert.equal(resOw.overwrite, true);
    assert.equal(requests.length, 2);
    assert.equal(requests[1].url, `${srv.base}/api/lighting-presets/batch-infer`);
    assert.equal(requests[1].body.projectId, 'proj_r99c_real');
    assert.equal(requests[1].body.overwrite, true);

    const nodesAfterOw = vm.runInContext('state.nodes', sandbox);
    assert.notEqual(nodesAfterOw[0].data.lighting_style, '手填初始光效', 'overwrite=true must replace existing lighting_style');
    assert.match(nodesAfterOw[0].data.lighting_style, /火光|烛|暖/, 'inferred value must come from real server candlelight rule');

    // 3) Remote non-loopback #sseBackendUrl -> fail-closed, ZERO network requests
    const beforeRemoteCount = requests.length;
    ctx.elements.set('sseBackendUrl', { value: 'https://remote.evil.example.com' });
    const resBlocked = await lp.batchInfer({ overwrite: true });
    assert.equal(resBlocked.ok, false);
    assert.equal(resBlocked.blocked, true);
    assert.equal(resBlocked.error, 'NON_LOOPBACK_BACKEND_REJECTED');
    assert.equal(requests.length, beforeRemoteCount, 'remote non-loopback URL must trigger ZERO fetch requests');
  } finally {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('C-1b: Modal renders per-shot endFrameCamera/cameraEvolution/props, Inspector syncs era/props/movement, edits persist to node data + saveLocal', () => {
  const ctx = makeCanvasSandbox({ loadHuobao: true });
  const { sandbox } = ctx;
  const br = sandbox.ReelNodeHuobaoPrompt;

  vm.runInContext(`
    state.nodes = [
      {
        id: 'vid_c1b',
        type: 'video',
        title: 'S01 视频',
        data: {
          era: 'ancient',
          props: '玉佩',
          movement: 'push',
          bgmPrompt: '古琴低吟',
          sfx: '风吹窗棂',
          emotionBeat: '强度 6/10',
          shots: [
            {
              scene: '@大殿',
              camera: '中景缓推',
              endFrameCamera: '特写落点',
              cameraEvolution: '从案几前缓推至眉眼',
              props: '折扇，玉佩',
              action: '林默握紧折扇',
              dialogue: '',
              atmosphere: '烛光',
              durationSec: 5,
            },
          ],
        },
      },
    ];
  `, sandbox);

  const videoNode = vm.runInContext('state.nodes[0]', sandbox);

  // 1) Inspector section renders and edits era / props / movement + triggers saveLocal
  const inspBody = makeMiniEl('div');
  sandbox.renderHuobaoInspectorSection(inspBody, videoNode);
  const inspBox = inspBody.children[0];
  assert.ok(inspBox, 'inspector box must be appended');
  assert.match(inspBox.innerHTML, /id="inspHbEra"/);
  assert.match(inspBox.innerHTML, /id="inspHbProps"/);
  assert.match(inspBox.innerHTML, /id="inspHbMovement"/);
  assert.match(inspBox.innerHTML, /value="玉佩"/);

  ctx.resetSaveCalls();
  inspBox.querySelector('#inspHbEra').dispatchEvent({ type: 'change', target: { value: 'modern' } });
  inspBox.querySelector('#inspHbProps').dispatchEvent({ type: 'change', target: { value: '钢笔，文件袋' } });
  inspBox.querySelector('#inspHbMovement').dispatchEvent({ type: 'change', target: { value: 'orbit' } });
  assert.equal(videoNode.data.era, 'modern');
  assert.equal(videoNode.data.props, '钢笔，文件袋');
  assert.equal(videoNode.data.movement, 'orbit');
  assert.equal(ctx.getSaveCalls(), 3, 'each inspector field edit must call saveLocal');

  // 2) Modal renders per-shot endFrameCamera / cameraEvolution / props and persists edits to node.data
  const modal = makeMiniEl('div', { id: 'huobaoPromptModal' });
  const modalBody = makeMiniEl('div', { id: 'huobaoPromptBody' });
  ctx.elements.set('huobaoPromptModal', modal);
  ctx.elements.set('huobaoPromptBody', modalBody);

  br.openModal('vid_c1b');
  assert.match(modalBody.innerHTML, /data-hb-field="endFrameCamera"/);
  assert.match(modalBody.innerHTML, /value="特写落点"/);
  assert.match(modalBody.innerHTML, /data-hb-field="cameraEvolution"/);
  assert.match(modalBody.innerHTML, /value="从案几前缓推至眉眼"/);
  assert.match(modalBody.innerHTML, /data-hb-field="props"/);
  assert.match(modalBody.innerHTML, /value="折扇，玉佩"/);

  ctx.resetSaveCalls();
  modalBody._getShotInput('0', 'endFrameCamera').dispatchEvent({
    type: 'change',
    target: { value: '大特写定格', getAttribute: (k) => (k === 'data-hb-field' ? 'endFrameCamera' : null) },
  });
  assert.equal(videoNode.data.shots[0].endFrameCamera, '大特写定格');
  assert.ok(ctx.getSaveCalls() >= 1, 'modal shot edit must call saveLocal');

  // Also test data-layer setCurrentBlock/persistCurrentBlockToNode
  ctx.resetSaveCalls();
  const next = br.getCurrentBlock();
  next.era = 'ancient';
  next.shots[0].props = '青铜灯，折扇';
  next.shots[0].cameraEvolution = '缓推转微环绕';
  br.setCurrentBlock(next, 'vid_c1b');
  assert.equal(videoNode.data.era, 'ancient');
  assert.equal(videoNode.data.shots[0].props, '青铜灯，折扇');
  assert.equal(videoNode.data.shots[0].cameraEvolution, '缓推转微环绕');
  assert.ok(ctx.getSaveCalls() >= 1);
});

test('N-1 & NF-3/NF-5: depth_of_field parity, segSound block.sfx fallback, Flow alignToActualDuration, stripUnlisted placeholder safety, and cleanField newline preservation', () => {
  const ctx = makeCanvasSandbox({ loadHuobao: true });
  const br = ctx.sandbox.ReelNodeHuobaoPrompt;

  // 1) buildLastFramePrompt forwards depth_of_field in both core and browser
  const shotInput = {
    scene: '@古风庭院',
    camera: '中景缓推',
    movement: 'push',
    depth_of_field: '极浅景深（f/1.4）',
    durationSec: 5,
    action: '林默驻足回望',
  };
  const coreLF = coreBuildLastFramePrompt(shotInput, {});
  const brLF = br.buildLastFramePrompt(shotInput, {});
  assert.equal(coreLF.photographyParams.depth_of_field, '极浅景深（f/1.4）');
  assert.equal(brLF.photographyParams.depth_of_field, '极浅景深（f/1.4）');
  assert.equal(coreLF.photographyParams.sources.depth_of_field, 'manual');
  assert.equal(brLF.photographyParams.sources.depth_of_field, 'manual');

  // 2) segSound falls back to block.sfx in both core and browser
  const sfxBlock = {
    scene: '@雨巷',
    characters: ['@林默'],
    sfx: '檐角滴水声与远处铜锣声',
    shots: [
      { scene: '@雨巷', camera: '中景固定', action: '林默静立', dialogue: '', durationSec: 5 },
      { scene: '@雨巷', camera: '特写', action: '雨滴落肩', dialogue: '', durationSec: 5 },
    ],
  };
  const coreVid = coreBuildVideoPrompt(sfxBlock);
  const brDualSfx = br.generateDualPrompts({ ...sfxBlock, characters: '@林默' });
  assert.match(coreVid, /声景：檐角滴水声与远处铜锣声/, 'core segSound must fall back to block.sfx');
  assert.match(brDualSfx.video_prompt, /声景：檐角滴水声与远处铜锣声/, 'browser segSound must fall back to block.sfx');

  // 3) alignToActualDuration / engine: 'flow' matches between core and browser
  const flowBlock = {
    scene: '@屋檐下',
    characters: ['@林默'],
    engine: 'flow',
    shots: [
      { scene: '@屋檐下', camera: '中景缓推', action: '林默抬头望雨', dialogue: '', durationSec: 5 },
    ],
  };
  const coreSegs = coreBuildTimedSegments(flowBlock, { engine: 'flow' });
  const brFlow = br.generateDualPrompts({ ...flowBlock, characters: '@林默' }, { engine: 'flow' });
  assert.equal(coreSegs.timelineDurationSec, 5);
  assert.equal(brFlow.timelineSec, 5);
  assert.deepEqual(
    Array.from(brFlow.segments, (s) => s.timeRange),
    coreSegs.segments.map((s) => s.timeRange),
  );
  assert.deepEqual(Array.from(brFlow.segments, (s) => s.timeRange), ['0-2.5s', '2.5-5s']);

  // 4) core stripUnlistedCharacterClauses filters placeholder '角色' and strips ' · 角色卡'
  const coreUnlisted = coreStripUnlisted('角色抬手示意，苏婉在旁观看，林默微笑点头', {
    knownCharacters: ['角色', '苏婉 · 角色卡'],
    listedCharacters: ['林默'],
  });
  assert.ok(coreUnlisted.text.includes('角色抬手示意'), "placeholder '角色' must not trigger false stripping");
  assert.ok(!coreUnlisted.text.includes('苏婉在旁观看'), "suffixed '苏婉 · 角色卡' must normalize and strip");
  assert.ok(coreUnlisted.text.includes('林默微笑点头'));

  // 5) browser buildPropSheetPromptDetailed cleanField preserves newlines
  const propRes = br.buildPropSheetPromptDetailed({
    name: '青铜香炉',
    material: '青铜',
    color: '古铜绿',
    size: '15cm',
    description: '第一行：三足鼎耳\n第二行：炉盖镂空',
  });
  assert.ok(propRes.prompt.includes('第一行：三足鼎耳\n第二行：炉盖镂空'), 'cleanField must preserve newlines');
});
