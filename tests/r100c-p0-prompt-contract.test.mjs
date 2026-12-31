import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import * as imagePromptLock from '../src/core/imagePromptLock.js';
import * as protocolPromptCompiler from '../src/core/protocolPromptCompiler.js';
import {
  validateReferenceOrderSlots,
  REFERENCE_ORDER_TYPES,
} from '../src/core/tailFrameRelay.js';
import {
  computeInputHash,
  createBatchConfirmCode,
} from '../src/core/generationReceipts.js';
import {
  dispatchBridgeJob,
  dispatchBridgeBatch,
  applyBridgePromptContracts,
} from '../server/webBridge.mjs';
import { injectStyleIntoPrompt, getDefaultStylePack } from '../src/core/stylePacksAndViews.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.');

function makeMiniElement(id = '', tag = 'div') {
  const listeners = new Map();
  const children = [];
  const el = {
    id,
    tagName: tag.toUpperCase(),
    value: '',
    checked: false,
    dataset: {},
    style: {},
    className: '',
    textContent: '',
    _innerHTML: '',
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      contains(c) { return this._set.has(c); },
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(evt) {
      const e = typeof evt === 'string' ? { type: evt, target: el } : evt;
      const list = listeners.get(e.type) || [];
      for (const fn of list) fn(e);
    },
    click() {
      this.dispatchEvent({ type: 'click', target: el });
    },
    set innerHTML(html) {
      this._innerHTML = String(html);
      // Extract interactive button IDs so querySelector finds real rendered buttons
      this._byId = new Map();
      const idRe = /id="([^"]+)"/g;
      let m;
      while ((m = idRe.exec(this._innerHTML)) !== null) {
        if (!this._byId.has(m[1])) {
          this._byId.set(m[1], makeMiniElement(m[1], 'button'));
        }
      }
    },
    get innerHTML() { return this._innerHTML; },
    _byId: new Map(),
    querySelector(sel) {
      if (sel && sel.startsWith('#')) {
        const key = sel.slice(1);
        return this._byId.get(key) || null;
      }
      return null;
    },
    querySelectorAll() { return []; },
    appendChild(child) { children.push(child); return child; },
    prepend(child) { children.unshift(child); return child; },
    remove() {},
    select() {},
    setAttribute() {},
    getAttribute() { return ''; },
  };
  return el;
}

function loadCanvasLongSandbox(initialNodes = [], selected = []) {
  const byId = new Map([
    ['segmentPromptModal', makeMiniElement('segmentPromptModal', 'div')],
    ['segmentPromptBody', makeMiniElement('segmentPromptBody', 'div')],
  ]);
  let savedCount = 0;
  let rerenderedIds = [];
  const toasts = [];
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener() {},
  };
  const state = {
    projectId: 'proj_r100c',
    nodes: initialNodes,
    edges: [],
  };
  const sandbox = {
    window: win,
    state,
    selectedIds: new Set(selected),
    toasts,
    toast(msg, level) { toasts.push({ msg, level }); },
    saveLocal() { savedCount += 1; },
    rerenderSingleNode(id) { rerenderedIds.push(id); return true; },
    document: {
      readyState: 'complete',
      body: makeMiniElement('body', 'body'),
      getElementById(id) { return byId.get(id) || null; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      createElement(tag) { return makeMiniElement('', tag); },
      addEventListener() {},
    },
    navigator: { clipboard: { writeText: async () => {} } },
    console,
    setTimeout,
    clearTimeout,
    fetch,
    URL,
  };
  win.document = sandbox.document;
  win.saveLocal = sandbox.saveLocal;
  const ctx = vm.createContext(sandbox);
  const code = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-segment-prompt.js'), 'utf-8');
  vm.runInContext(code, ctx, { filename: 'canvas/mvp-segment-prompt.js' });
  return {
    api: win.ReelNodeSegmentPrompt,
    state,
    byId,
    toasts,
    getSavedCount: () => savedCount,
    getRerenderedIds: () => rerenderedIds,
  };
}

function loadCanvasReferenceSandbox({ nodes = [], edges = [], mediaCache = {} } = {}) {
  const toasts = [];
  const activities = [];
  const win = { innerWidth: 1280, innerHeight: 800 };
  const sandbox = {
    window: win,
    state: { projectId: 'proj_r100c_srv', nodes, edges },
    selectedIds: new Set(),
    mediaCache,
    toasts,
    activities,
    toast(msg) { toasts.push(msg); },
    logActivity(msg, level) { activities.push({ msg, level }); },
    saveLocal() {},
    renderNodes() {},
    renderInspector() {},
    escapeHtml: (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])),
    escapeAttr: (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])),
    document: {
      readyState: 'complete',
      getElementById() { return null; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      createElement(tag) { return makeMiniElement('', tag); },
      addEventListener() {},
    },
    console,
    URL,
    fetch,
    encodeURIComponent,
    decodeURIComponent,
  };
  win.document = sandbox.document;
  const ctx = vm.createContext(sandbox);
  const code = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-reference.js'), 'utf-8');
  vm.runInContext(code, ctx, { filename: 'canvas/mvp-reference.js' });
  return {
    win,
    sandbox,
    toasts,
    activities,
  };
}

async function startRealServer(tmpDir, token) {
  const serverPath = fileURLToPath(new URL('../server/index.mjs', import.meta.url));
  const child = spawn(process.execPath, [serverPath], {
    env: {
      ...process.env,
      HOST: LOOPBACK_IPV4,
      PORT: '0',
      DATA_DIR: tmpDir,
      REELNODE_ACCESS_TOKEN: token,
      GEMINI_API_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const baseUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server start timeout')), 8000);
    let out = '';
    child.stdout.on('data', (chunk) => {
      out += String(chunk);
      const m = /listening on (http:\/\/[^\s]+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve(m[1].replace(/\/+$/, ''));
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited early with ${code}: ${out}`));
    });
  });
  return {
    baseUrl,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    async stop() {
      if (child.exitCode !== null) return;
      await new Promise((resolve) => {
        child.once('exit', resolve);
        child.kill('SIGTERM');
      });
    },
  };
}

test('P0-1: finalPrompt single source of truth across inputHash, batch confirmCode, outbox JSON, clipboardText, and compiler wiring', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r100c-p01-'));
  const srv = await startRealServer(tmpDir, 'r100c-token');
  try {
    // 1. Multi-ref non-sheet dispatch appends ANTI_SPLIT_NEGATIVE_PROMPT ONCE and ALL artifacts match finalPrompt
    const payloadMulti = {
      projectId: 'proj_p01',
      nodeId: 'n_multi',
      providerId: 'nano-banana-3-web',
      prompt: '雨夜走廊林默与顾沉对峙',
      entityTags: ['@林默', '@顾沉'],
      references: ['https://example.com/a.png', 'https://example.com/b.png'],
      cameraSpecs: '50mm f/1.8',
      basisHash: 'basis_p01',
      props: ['玉佩'],
      isStatic: false,
      movement: 'push',
      lastFramePrompt: '尾帧：林默特写停步',
      image_prompt: '首帧静态描述',
      video_prompt: '动态视频描述',
    };
    const rMulti = await fetch(`${srv.baseUrl}/api/bridge/dispatch`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify(payloadMulti),
    });
    assert.equal(rMulti.status, 200);
    const dMulti = await rMulti.json();
    assert.equal(dMulti.ok, true);
    assert.equal(dMulti.negativePromptApplied, true);
    assert.notEqual(dMulti.finalPrompt, dMulti.rawPrompt);
    assert.ok(dMulti.finalPrompt.includes(`Negative prompt: ${imagePromptLock.ANTI_SPLIT_NEGATIVE_PROMPT}`));

    // Outbox file on disk == finalPrompt & carries real contract/frame fields
    const outboxFile = path.join(tmpDir, 'projects', 'proj_p01', 'bridge', 'outbox', `${dMulti.job.jobId}.json`);
    const outboxJson = JSON.parse(fs.readFileSync(outboxFile, 'utf-8'));
    assert.equal(outboxJson.prompt, dMulti.finalPrompt);
    assert.equal(outboxJson.finalPrompt, dMulti.finalPrompt);
    assert.equal(outboxJson.lastFramePrompt, '尾帧：林默特写停步');
    assert.equal(outboxJson.image_prompt, '首帧静态描述');
    assert.equal(outboxJson.video_prompt, '动态视频描述');
    assert.ok(dMulti.sanitizeReport && typeof dMulti.sanitizeReport === 'object');

    // Clipboard contains exact finalPrompt with anti-split negative line EXACTLY ONCE
    assert.ok(dMulti.clipboardText.includes(dMulti.finalPrompt));
    const negHits = dMulti.clipboardText.toLowerCase().split(imagePromptLock.ANTI_SPLIT_NEGATIVE_PROMPT.toLowerCase()).length - 1;
    assert.equal(negHits, 1);

    // inputHash MUST match finalPrompt (NOT rawPrompt)
    const expectedHash = computeInputHash({
      targetId: 'n_multi',
      prompt: dMulti.finalPrompt,
      model: 'nano-banana-3-web',
      protocol: 'web_bridge',
      basisHash: 'basis_p01',
      references: payloadMulti.references,
      params: { expectedExt: 'png', cameraSpecs: '50mm f/1.8' },
      referenceOrder: dMulti.referenceOrder,
    });
    const rawOnlyHash = computeInputHash({
      targetId: 'n_multi',
      prompt: payloadMulti.prompt,
      model: 'nano-banana-3-web',
      protocol: 'web_bridge',
      basisHash: 'basis_p01',
      references: payloadMulti.references,
      params: { expectedExt: 'png', cameraSpecs: '50mm f/1.8' },
      referenceOrder: dMulti.referenceOrder,
    });
    assert.equal(dMulti.inputHash, expectedHash);
    assert.notEqual(dMulti.inputHash, rawOnlyHash);

    // Changing contract toggle (isGridSheet: true suppresses negative prompt) changes finalPrompt & inputHash
    const dSheet = dispatchBridgeJob(tmpDir, 'proj_p01_sheet', {
      ...payloadMulti,
      nodeId: 'n_multi',
      isGridSheet: true,
    });
    assert.equal(dSheet.ok, true);
    assert.equal(dSheet.negativePromptApplied, false);
    assert.notEqual(dSheet.finalPrompt, dMulti.finalPrompt);
    assert.notEqual(dSheet.inputHash, dMulti.inputHash);

    // 2. Batch confirm code MUST sign finalPrompt (not rawPrompt)
    const batchJobs = [
      {
        nodeId: 'b_multi',
        providerId: 'nano-banana-3-web',
        prompt: '雨夜双人走廊',
        entityTags: ['@林默', '@顾沉'],
        references: ['https://example.com/1.png', 'https://example.com/2.png'],
        basisHash: 'basis_batch_1',
      },
    ];
    const contractCheck = applyBridgePromptContracts({
      prompt: batchJobs[0].prompt,
      entityTags: batchJobs[0].entityTags,
      references: batchJobs[0].references,
      kind: 'image',
    });
    assert.notEqual(contractCheck.prompt, batchJobs[0].prompt);
    // 画风注入后才是派发 finalPrompt（未选走默认漫剧包）
    const expectedFinalPrompt = injectStyleIntoPrompt(contractCheck.prompt, getDefaultStylePack(), { kind: 'image', hasReferences: true }).prompt;

    const wrongSpec = {
      batchId: 'bt1',
      scope: 'batch_generate',
      expiresAt: null,
      nonce: 'nc1',
      targets: [{
        targetId: 'b_multi',
        inputHash: computeInputHash({
          targetId: 'b_multi',
          prompt: batchJobs[0].prompt, // OLD buggy rawPrompt
          model: 'nano-banana-3-web',
          protocol: 'web_bridge',
          basisHash: 'basis_batch_1',
          references: batchJobs[0].references,
          params: {},
        }),
        basisHash: 'basis_batch_1',
        model: 'nano-banana-3-web',
        protocol: 'web_bridge',
        prompt: batchJobs[0].prompt,
      }],
    };
    const badConfirm = createBatchConfirmCode(wrongSpec);
    const badBatch = dispatchBridgeBatch(tmpDir, 'proj_p01_batch', batchJobs, {
      batchId: 'bt1',
      scope: 'batch_generate',
      nonce: 'nc1',
      confirmCode: badConfirm.code,
      requireConfirmCode: true,
    });
    assert.equal(badBatch.ok, false);
    assert.equal(badBatch.status, 'blocked');

    const refOrderForBatch = validateReferenceOrderSlots(expectedFinalPrompt, undefined, { references: batchJobs[0].references }).referenceOrder;
    const goodSpec = {
      batchId: 'bt1',
      scope: 'batch_generate',
      expiresAt: null,
      nonce: 'nc1',
      targets: [{
        targetId: 'b_multi',
        inputHash: computeInputHash({
          targetId: 'b_multi',
          prompt: expectedFinalPrompt, // finalPrompt!
          model: 'nano-banana-3-web',
          protocol: 'web_bridge',
          basisHash: 'basis_batch_1',
          references: batchJobs[0].references,
          // Contract updated (R101): dispatch inputHash binds expectedExt and cameraSpecs via buildBridgeDispatchParams.
          params: { expectedExt: 'png', cameraSpecs: '' },
          referenceOrder: refOrderForBatch,
        }),
        basisHash: 'basis_batch_1',
        model: 'nano-banana-3-web',
        protocol: 'web_bridge',
        prompt: expectedFinalPrompt,
      }],
    };
    const goodConfirm = createBatchConfirmCode(goodSpec);
    const goodBatch = dispatchBridgeBatch(tmpDir, 'proj_p01_batch', batchJobs, {
      batchId: 'bt1',
      scope: 'batch_generate',
      nonce: 'nc1',
      confirmCode: goodConfirm.code,
      requireConfirmCode: true,
    });
    assert.equal(goodBatch.ok, true);
    assert.equal(goodBatch.dispatchedCount, 1);
    assert.equal(goodBatch.results[0].finalPrompt, expectedFinalPrompt);

    // 3. Real protocolPromptCompiler wiring (H3 Ref2VA & Seedance) and segmentPrompt wiring via HTTP
    const h3Resp = await fetch(`${srv.baseUrl}/api/bridge/dispatch`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        projectId: 'proj_p01_proto',
        nodeId: 'n_h3',
        providerId: 'flow-veo-web',
        kind: 'video',
        protocol: 'h3-ref2va',
        cut: { action: '林默拔剑向前迈步', characters: ['林默', '顾沉'], dialogue: '林默：住手！', sfx: '剑鸣', bgm: '紧张弦乐' },
        referenceImages: ['https://example.com/lin.png', 'https://example.com/gu.png'],
      }),
    });
    assert.equal(h3Resp.status, 200);
    const h3Data = await h3Resp.json();
    assert.equal(h3Data.ok, true);
    assert.equal(h3Data.compiledProtocol, 'h3-ref2va');
    assert.ok(h3Data.finalPrompt.includes('subject_definitions:'));
    assert.ok(h3Data.finalPrompt.includes('No subtitles, no on-screen text.'));
    assert.equal(h3Data.job.prompt, h3Data.finalPrompt);

    // H3 > 9 references fails cleanly via HTTP 400
    const h3TooMany = await fetch(`${srv.baseUrl}/api/bridge/dispatch`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        projectId: 'proj_p01_proto',
        nodeId: 'n_h3_err',
        providerId: 'flow-veo-web',
        kind: 'video',
        protocol: 'h3-ref2va',
        cut: { action: '测试超限' },
        referenceImages: Array.from({ length: 10 }, (_, i) => `https://example.com/${i}.png`),
      }),
    });
    assert.equal(h3TooMany.status, 400);
    const h3TooManyData = await h3TooMany.json();
    assert.equal(h3TooManyData.ok, false);
    assert.equal(h3TooManyData.error, 'PROTOCOL_COMPILE_FAILED');

    // Long block wiring
    const hbResp = await fetch(`${srv.baseUrl}/api/bridge/dispatch`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        projectId: 'proj_p01_proto',
        nodeId: 'n_hb',
        providerId: 'nano-banana-3-web',
        kind: 'image',
        longBlock: {
          scene: '@天台走廊',
          characters: '@林默',
          shots: [{ scene: '@天台走廊', camera: '中景固定', action: '林默停步回头', dialogue: '', durationSec: 5 }],
        },
      }),
    });
    assert.equal(hbResp.status, 200);
    const hbData = await hbResp.json();
    assert.equal(hbData.ok, true);
    assert.ok(hbData.finalPrompt.includes('[首帧静态画面 / image_prompt]'));
    assert.ok(hbData.job.longMeta && hbData.job.longMeta.image_prompt);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('P0-2: typed referenceOrder + {{ref N}}/[图N] server hard validation equally enforced across Flow & Gemini', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r100c-p02-'));
  const srv = await startRealServer(tmpDir, 'r100c-p02-token');
  try {
    // Rejects identically for BOTH Flow and Gemini (no supplier whitelist!)
    for (const providerId of ['flow-veo-web', 'nano-banana-3-web']) {
      // {{ref 2}} with only 1 bound item
      const r1 = await fetch(`${srv.baseUrl}/api/bridge/dispatch`, {
        method: 'POST',
        headers: srv.headers,
        body: JSON.stringify({
          projectId: 'proj_p02',
          nodeId: 'n_oob1',
          providerId,
          prompt: '{{ref 1}} 与 {{ref 2}} 在走廊对视',
          referenceOrder: [{ type: 'character', id: 'char_1', name: '林默' }],
        }),
      });
      assert.equal(r1.status, 400);
      const j1 = await r1.json();
      assert.equal(j1.ok, false);
      assert.equal(j1.error, 'REF_SLOT_OUT_OF_RANGE');

      // [图3] with NO bindings at all
      const r2 = await fetch(`${srv.baseUrl}/api/bridge/dispatch`, {
        method: 'POST',
        headers: srv.headers,
        body: JSON.stringify({
          projectId: 'proj_p02',
          nodeId: 'n_oob2',
          providerId,
          prompt: '按照 [图3] 的光影构图',
        }),
      });
      assert.equal(r2.status, 400);
      const j2 = await r2.json();
      assert.equal(j2.ok, false);
      assert.equal(j2.error, 'REF_SLOT_OUT_OF_RANGE');

      // name-only entry (no id/path/url) -> REF_SLOT_UNBOUND
      const r3 = await fetch(`${srv.baseUrl}/api/bridge/dispatch`, {
        method: 'POST',
        headers: srv.headers,
        body: JSON.stringify({
          projectId: 'proj_p02',
          nodeId: 'n_unbound',
          providerId,
          prompt: '主角 {{ref 1}} 缓步走来',
          referenceOrder: [{ type: 'image', name: '林默' }],
        }),
      });
      assert.equal(r3.status, 400);
      const j3 = await r3.json();
      assert.equal(j3.ok, false);
      assert.equal(j3.error, 'REF_SLOT_UNBOUND');

      // whitespace-only binding -> REF_SLOT_UNBOUND
      const r4 = await fetch(`${srv.baseUrl}/api/bridge/dispatch`, {
        method: 'POST',
        headers: srv.headers,
        body: JSON.stringify({
          projectId: 'proj_p02',
          nodeId: 'n_blank',
          providerId,
          prompt: '场景 [图1] 夜晚',
          referenceOrder: [{ type: 'scene', url: '   ', path: '' }],
        }),
      });
      assert.equal(r4.status, 400);
      const j4 = await r4.json();
      assert.equal(j4.ok, false);
      assert.equal(j4.error, 'REF_SLOT_UNBOUND');
    }

    // {{ref 0}} / [图0] rejected
    const rZero = validateReferenceOrderSlots('{{ref 0}} 测试', [{ type: 'image', id: 'a' }]);
    assert.equal(rZero.ok, false);
    assert.equal(rZero.error, 'REF_SLOT_OUT_OF_RANGE');

    // Empty slot at index 0 must NOT shift index 1 down!
    const rShift = validateReferenceOrderSlots('{{ref 1}}', [null, { type: 'image', id: 'b' }]);
    assert.equal(rShift.ok, false);
    assert.equal(rShift.error, 'REF_SLOT_UNBOUND');

    // Invalid type rejected
    const rType = validateReferenceOrderSlots('{{ref 1}}', [{ type: 'unknown_magic', id: 'x' }]);
    assert.equal(rType.ok, false);
    assert.equal(rType.error, 'INVALID_REFERENCE_ORDER_TYPE');
    assert.ok(REFERENCE_ORDER_TYPES.includes('tail_frame'));

    // Valid typed referenceOrder succeeds and persists
    const rOk = await fetch(`${srv.baseUrl}/api/bridge/dispatch`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        projectId: 'proj_p02',
        nodeId: 'n_valid',
        providerId: 'flow-veo-web',
        kind: 'video',
        prompt: '承接 {{ref 1}} 尾帧，[图2] 人物参考，{{ref 3}} 音色参考',
        referenceOrder: [
          { type: 'tail_frame', path: 'frames/shot1_last.png', name: '尾帧' },
          { type: 'character', id: 'char_lin', name: '林默' },
          { type: 'audio', url: 'https://example.com/lin.wav', name: '林默音色' },
        ],
      }),
    });
    assert.equal(rOk.status, 200);
    const jOk = await rOk.json();
    assert.equal(jOk.ok, true);
    assert.equal(jOk.referenceOrder.length, 3);
    assert.equal(jOk.referenceOrder[0].type, 'tail_frame');
    assert.equal(jOk.referenceOrder[0].bound, true);
    assert.equal(jOk.job.referenceOrder.length, 3);

    // Backward compatible: no slots & no referenceOrder -> accepted
    const rNoRef = await fetch(`${srv.baseUrl}/api/bridge/dispatch`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        projectId: 'proj_p02',
        nodeId: 'n_noref',
        providerId: 'nano-banana-3-web',
        prompt: '无参考槽位的普通画面',
      }),
    });
    assert.equal(rNoRef.status, 200);

    // References provided but prompt has no slots -> NOT falsely rejected
    const rUnused = await fetch(`${srv.baseUrl}/api/bridge/dispatch`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        projectId: 'proj_p02',
        nodeId: 'n_unused',
        providerId: 'nano-banana-3-web',
        prompt: '普通双人画面没有数字槽位',
        referenceOrder: [{ type: 'image', id: 'img_1' }, { type: 'image', id: 'img_2' }],
      }),
    });
    assert.equal(rUnused.status, 200);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('P0-3: core imagePromptLock + protocolPromptCompiler export sets match canvas mvp-segment-prompt mirror with identical behavior', () => {
  const { api } = loadCanvasLongSandbox();
  const coreIplKeys = Object.keys(imagePromptLock).sort();
  const corePpcKeys = Object.keys(protocolPromptCompiler).sort();

  const missingFromIpl = coreIplKeys.filter((k) => !(k in api));
  const missingFromPpc = corePpcKeys.filter((k) => !(k in api));
  assert.deepEqual(missingFromIpl, [], `Missing imagePromptLock exports on ReelNodeSegmentPrompt: ${missingFromIpl.join(', ')}`);
  assert.deepEqual(missingFromPpc, [], `Missing protocolPromptCompiler exports on ReelNodeSegmentPrompt: ${missingFromPpc.join(', ')}`);

  const sameData = (actual, expected, msg) => {
    assert.deepEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(expected)), msg);
  };

  // Behavioral parity checks (same input -> identical output)
  for (const p of ['前景山石 中景亭台 后景远山 出入口石阶 无人物空场景', '前景山石', '空场景 女子站立在门口']) {
    sameData(api.validateSceneSheetPrompt(p), imagePromptLock.validateSceneSheetPrompt(p));
  }

  const prevShot = { action: '林默拔剑', dialogue: '住手', stale: false };
  const nextShot = { action: '林默收剑', dialogue: '住手', stale: false };
  sameData(api.markShotStaleOnActionChange(prevShot, nextShot), imagePromptLock.markShotStaleOnActionChange(prevShot, nextShot));
  sameData(api.markShotStaleOnActionChange(prevShot, prevShot), imagePromptLock.markShotStaleOnActionChange(prevShot, prevShot));

  for (const t of ['深夜', '黄昏', '清晨', '正午']) {
    assert.equal(api.timeBucketOf(t), imagePromptLock.timeBucketOf(t));
  }
  assert.equal(api.deriveWardrobeFromLock('高大，灰色短打，布鞋'), imagePromptLock.deriveWardrobeFromLock('高大，灰色短打，布鞋'));
  sameData(api.extractPropsFromText('他握着破旧陶盆和黑色铁碗'), imagePromptLock.extractPropsFromText('他握着破旧陶盆和黑色铁碗'));
  sameData(
    api.mergePropRecords([{ name: '玉佩', color: '青' }, { name: '玉佩', material: '玉', color: '白' }]),
    imagePromptLock.mergePropRecords([{ name: '玉佩', color: '青' }, { name: '玉佩', material: '玉', color: '白' }]),
  );

  const lockOpts = {
    characters: [{ name: '林默', age: '28岁', appearance: '短发单眼皮', outfit: '深灰风衣' }],
    scene: { name: '天台', location: '天台走廊', timeOfDay: '黄昏', anchors: '铁栏杆' },
    props: [{ name: '玉佩', material: '玉', color: '青', size: '掌心' }],
  };
  sameData(api.resolveCharacterLock('林默', lockOpts), imagePromptLock.resolveCharacterLock('林默', lockOpts));
  sameData(api.resolveSceneLock('天台', lockOpts), imagePromptLock.resolveSceneLock('天台', lockOpts));
  const coreComposed = imagePromptLock.composeLockedImagePrompt('[首帧静态画面 / image_prompt]\n镜头画面', lockOpts);
  const canvasComposed = api.composeLockedImagePrompt('[首帧静态画面 / image_prompt]\n镜头画面', lockOpts);
  const stripLegacyMissing = (composed) => ({
    ...composed,
    propLocks: (composed.propLocks || []).map(({ missing, ...rest }) => rest),
  });
  sameData(stripLegacyMissing(canvasComposed), stripLegacyMissing(coreComposed));
  sameData(
    api.validateImagePromptLocks(coreComposed.image_prompt, lockOpts),
    imagePromptLock.validateImagePromptLocks(coreComposed.image_prompt, lockOpts),
  );
  sameData(
    api.checkCrossShotLockConsistency([coreComposed, canvasComposed]),
    imagePromptLock.checkCrossShotLockConsistency([coreComposed, canvasComposed]),
  );

  // Protocol compiler behavioral parity
  const cut = { action: '林默与顾沉对峙', characters: ['林默', '顾沉'], dialogue: '林默：把芯片给我', sfx: '风声', bgm: '低沉弦乐' };
  const pOpts = { characterNames: ['林默', '顾沉'], referenceImages: ['a.png', 'b.png'] };
  assert.equal(api.FRAME_CONSTRAINT, protocolPromptCompiler.FRAME_CONSTRAINT);
  assert.equal(api.ANTI_SPLIT_NEGATIVE_PROMPT, protocolPromptCompiler.ANTI_SPLIT_NEGATIVE_PROMPT);
  assert.equal(api.stripCharacterNames(cut.action, pOpts.characterNames), protocolPromptCompiler.stripCharacterNames(cut.action, pOpts.characterNames));
  sameData(api.validateVideoBodyNoNames('test 林默 <d>林默</d>', ['林默']), protocolPromptCompiler.validateVideoBodyNoNames('test 林默 <d>林默</d>', ['林默']));
  sameData(api.compileH3Ref2VA(cut, pOpts), protocolPromptCompiler.compileH3Ref2VA(cut, pOpts));
  sameData(api.compileSeedance(cut, pOpts), protocolPromptCompiler.compileSeedance(cut, pOpts));
  sameData(api.compileFlow(cut, pOpts), protocolPromptCompiler.compileFlow(cut, pOpts));
  sameData(api.compileVideoPrompt(cut, { ...pOpts, protocol: 'h3' }), protocolPromptCompiler.compileVideoPrompt(cut, { ...pOpts, protocol: 'h3' }));
  sameData(api.validateVoiceReferences('#林默 #未知', ['林默']), protocolPromptCompiler.validateVoiceReferences('#林默 #未知', ['林默']));
});

test('P0-1 canvas end-to-end: long mode writes dual prompts into node data & mvp-reference dispatches real fields + typed referenceOrder to live server', async () => {
  const videoNode = {
    id: 'n_vid_e2e',
    type: 'video',
    title: '镜1 天台对峙',
    data: {
      prompt: '旧草稿',
      era: 'modern',
      props: ['玉佩'],
      isStatic: false,
      movement: 'push',
      lastFramePrompt: '尾帧：特写停顿',
    },
  };
  const imgNode = {
    id: 'n_img_e2e',
    type: 'image',
    title: '首帧图',
    data: {},
  };

  // 1. Real vm run of canvas/mvp-segment-prompt.js: openModal -> click #btnApplyPromptsToNode
  const hb = loadCanvasLongSandbox([videoNode, imgNode], [videoNode.id]);
  hb.api.openModal(videoNode.id);
  const bodyEl = hb.byId.get('segmentPromptBody');
  const applyBtn = bodyEl.querySelector('#btnApplyPromptsToNode');
  const copyImgBtn = bodyEl.querySelector('#btnCopyImgPrompt');
  const copyVidBtn = bodyEl.querySelector('#btnCopyVidPrompt');
  assert.ok(applyBtn, '#btnApplyPromptsToNode must be rendered');
  assert.ok(copyImgBtn, '#btnCopyImgPrompt must be preserved');
  assert.ok(copyVidBtn, '#btnCopyVidPrompt must be preserved');

  applyBtn.click();
  assert.ok(videoNode.data.image_prompt.includes('[首帧静态画面 / image_prompt]'));
  assert.ok(videoNode.data.video_prompt.includes('时间分段：'));
  assert.equal(videoNode.data.prompt, videoNode.data.video_prompt);
  assert.ok(hb.getSavedCount() >= 1);
  assert.ok(hb.getRerenderedIds().includes(videoNode.id));

  // Image node writeback sets prompt = image_prompt
  const imgApply = hb.api.applyDualPromptsToNode(imgNode.id, {
    image_prompt: '首帧静态',
    video_prompt: '视频动态',
  });
  assert.equal(imgApply.ok, true);
  assert.equal(imgNode.data.prompt, '首帧静态');
  assert.equal(imgNode.data.image_prompt, '首帧静态');
  assert.equal(imgNode.data.video_prompt, '视频动态');

  // 2. Real vm run of canvas/mvp-reference.js -> REAL HTTP /api/bridge/dispatch
  const charNode = {
    id: 'c_lin',
    type: 'character_card',
    title: '林默·角色卡',
    data: { slotTag: '林默', imageUrl: 'https://example.com/lin.png' },
  };
  const sceneNode = {
    id: 's_roof',
    type: 'scene_card',
    title: '天台走廊·场景卡',
    data: { slotTag: '天台走廊', imageUrl: 'https://example.com/roof.png' },
  };
  const plainNode = {
    id: 'n_plain',
    type: 'image',
    title: '极简节点',
    data: { prompt: '单人静态图' },
  };

  const refSb = loadCanvasReferenceSandbox({
    nodes: [videoNode, charNode, sceneNode, plainNode],
    edges: [
      { id: 'e1', from: charNode.id, to: videoNode.id },
      { id: 'e2', from: sceneNode.id, to: videoNode.id },
    ],
  });

  const fullPayload = refSb.win.buildBridgeDispatchPayloadForNode(videoNode);
  assert.deepEqual(fullPayload.props, ['玉佩']);
  assert.equal(fullPayload.isStatic, false);
  assert.equal(fullPayload.movement, 'push');
  assert.equal(fullPayload.lastFramePrompt, '尾帧：特写停顿');
  assert.equal(fullPayload.image_prompt, videoNode.data.image_prompt);
  assert.equal(fullPayload.video_prompt, videoNode.data.video_prompt);
  assert.equal(fullPayload.referenceOrder.length, 2);
  assert.equal(fullPayload.referenceOrder[0].type, 'character');
  assert.equal(fullPayload.referenceOrder[0].id, 'c_lin');
  assert.equal(fullPayload.referenceOrder[1].type, 'scene');
  assert.equal(fullPayload.referenceOrder[1].id, 's_roof');

  // Missing optional fields must NOT be fabricated
  const plainPayload = refSb.win.buildBridgeDispatchPayloadForNode(plainNode);
  assert.equal('props' in plainPayload, false);
  assert.equal('isStatic' in plainPayload, false);
  assert.equal('movement' in plainPayload, false);
  assert.equal('lastFramePrompt' in plainPayload, false);
  assert.equal('image_prompt' in plainPayload, false);
  assert.equal('video_prompt' in plainPayload, false);

  // Send built payload to REAL server
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r100c-e2e-'));
  const srv = await startRealServer(tmpDir, 'r100c-e2e-token');
  try {
    // Wrap fetch with Bearer auth header just for the test server
    const origFetch = refSb.sandbox.fetch;
    refSb.sandbox.fetch = (url, init = {}) => origFetch(url, {
      ...init,
      headers: { ...(init.headers || {}), ...srv.headers },
    });
    const dispatched = await refSb.win.dispatchBridgeJobFromCanvas({
      ...fullPayload,
      backendBase: srv.baseUrl,
      providerId: 'flow-veo-web',
    });
    assert.equal(dispatched.ok, true);
    assert.equal(dispatched.job.lastFramePrompt, '尾帧：特写停顿');
    assert.equal(dispatched.job.image_prompt, videoNode.data.image_prompt);
    assert.equal(dispatched.job.video_prompt, videoNode.data.video_prompt);
    assert.equal(dispatched.job.referenceOrder.length, 2);
    assert.equal(dispatched.job.referenceOrder[0].type, 'character');
    assert.equal(dispatched.job.referenceOrder[1].type, 'scene');

    const outboxPath = path.join(tmpDir, 'projects', fullPayload.projectId, 'bridge', 'outbox', `${dispatched.job.jobId}.json`);
    const diskJob = JSON.parse(fs.readFileSync(outboxPath, 'utf-8'));
    assert.equal(diskJob.finalPrompt, dispatched.finalPrompt);
    assert.equal(diskJob.prompt, dispatched.finalPrompt);
    assert.equal(diskJob.lastFramePrompt, '尾帧：特写停顿');
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
