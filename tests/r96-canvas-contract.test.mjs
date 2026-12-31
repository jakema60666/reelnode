import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOOPBACK = ['127', '0', '0', '1'].join('.');

const SRC = {
  core: fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-core.js'), 'utf-8'),
  layout: fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-layout.js'), 'utf-8'),
  render: fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-render.js'), 'utf-8'),
  nodes: fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-nodes.js'), 'utf-8'),
  inspector: fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-inspector.js'), 'utf-8'),
  events: fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-events.js'), 'utf-8'),
  r18: fs.readFileSync(path.join(REPO_ROOT, 'canvas/studio-r18.js'), 'utf-8'),
  parity: fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-yingce-parity.js'), 'utf-8'),
  timeline: fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-timeline-editor.js'), 'utf-8'),
};

function makeClassList(initial = []) {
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

function unescapeAttr(s) {
  return String(s || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function matchesSelector(el, sel) {
  if (!el || !sel) return false;
  const s = sel.trim();
  if (s.startsWith('#')) return el.id === s.slice(1);
  if (s.startsWith('.')) return el.classList && el.classList.contains(s.slice(1));
  const compoundMatch = /^([a-zA-Z0-9_-]+)\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|([^\]]+)))?\]$/.exec(s);
  if (compoundMatch) {
    const [, tagName, attrName, qv, uv] = compoundMatch;
    if (el.tagName !== tagName.toUpperCase()) return false;
    const attrVal = qv !== undefined ? qv : uv;
    const actual = el.getAttribute(attrName);
    if (attrVal === undefined) return actual !== null && actual !== undefined;
    return String(actual) === attrVal;
  }
  const attrMatch = /^\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|([^\]]+)))?\]$/.exec(s);
  if (attrMatch) {
    const attrName = attrMatch[1];
    const attrVal = attrMatch[2] !== undefined ? attrMatch[2] : attrMatch[3];
    const actual = el.getAttribute(attrName);
    if (attrVal === undefined) return actual !== null && actual !== undefined;
    return String(actual) === attrVal;
  }
  return el.tagName === s.toUpperCase();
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
    files: [],
    dataset: { ...(opts.dataset || {}) },
    style: { setProperty() {} },
    attributes: {},
    children: [],
    parentNode: null,
    parentElement: null,
    offsetWidth: opts.offsetWidth ?? 280,
    offsetHeight: opts.offsetHeight ?? 200,
    clientWidth: opts.clientWidth ?? 1200,
    clientHeight: opts.clientHeight ?? 720,
    scrollTop: 0,
    scrollLeft: 0,
    classList: makeClassList(opts.classes || []),
    get className() { return el.classList.toArray().join(' '); },
    set className(v) { el.classList = makeClassList(String(v || '').split(/\s+/).filter(Boolean)); },
    get nextSibling() {
      if (!el.parentNode) return null;
      const i = el.parentNode.children.indexOf(el);
      return i >= 0 && i + 1 < el.parentNode.children.length ? el.parentNode.children[i + 1] : null;
    },
    get innerHTML() { return _html; },
    set innerHTML(val) {
      _html = String(val ?? '');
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
        const attrRe = /([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|([^\s>]+)))?/g;
        let am;
        while ((am = attrRe.exec(attrs)) !== null) {
          const k = am[1];
          const rawV = am[2] !== undefined ? am[2] : am[3];
          const v = rawV !== undefined ? unescapeAttr(rawV) : 'true';
          child.attributes[k] = v;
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
      if (child.parentNode && child.parentNode !== el) {
        const idx = child.parentNode.children.indexOf(child);
        if (idx >= 0) child.parentNode.children.splice(idx, 1);
      }
      child.parentNode = el;
      child.parentElement = el;
      if (!el.children.includes(child)) el.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      if (!ref) return el.appendChild(child);
      if (child.parentNode) {
        const oldIdx = child.parentNode.children.indexOf(child);
        if (oldIdx >= 0) child.parentNode.children.splice(oldIdx, 1);
      }
      const idx = el.children.indexOf(ref);
      child.parentNode = el;
      child.parentElement = el;
      if (idx >= 0) el.children.splice(idx, 0, child);
      else el.children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = el.children.indexOf(child);
      if (idx >= 0) el.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
      return child;
    },
    replaceChild(nextEl, oldEl) {
      const idx = el.children.indexOf(oldEl);
      if (idx >= 0) {
        el.children[idx] = nextEl;
        nextEl.parentNode = el;
        nextEl.parentElement = el;
        oldEl.parentNode = null;
        oldEl.parentElement = null;
      }
      return oldEl;
    },
    remove() {
      if (el.parentNode) el.parentNode.removeChild(el);
    },
    prepend(child) {
      return el.insertBefore(child, el.children[0] || null);
    },
    setAttribute(k, v) {
      el.attributes[k] = String(v);
      if (k === 'id') el.id = String(v);
      if (k === 'class') el.className = String(v);
      if (k === 'title') el.title = String(v);
      if (k.startsWith('data-')) {
        const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        el.dataset[dk] = String(v);
      }
    },
    getAttribute(k) {
      if (k === 'id') return el.id || null;
      if (k === 'class') return el.className || null;
      if (k === 'title') return el.title || null;
      if (k.startsWith('data-')) {
        const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        if (dk in el.dataset) return el.dataset[dk];
      }
      return k in el.attributes ? el.attributes[k] : null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    async dispatchEventAsync(type, ev = {}) {
      const eventObj = {
        type,
        target: el,
        currentTarget: el,
        preventDefault() {},
        stopPropagation() {},
        ...ev,
      };
      if (type === 'click' && typeof el.onclick === 'function') {
        await el.onclick(eventObj);
      }
      const list = listeners.get(type) || [];
      for (const fn of list) {
        await fn(eventObj);
      }
    },
    click() { return el.dispatchEventAsync('click'); },
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const ch of node.children || []) {
          if (matchesSelector(ch, sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(el);
      return out;
    },
    querySelector(sel) {
      return el.querySelectorAll(sel)[0] || null;
    },
    contains(target) {
      if (target === el) return true;
      for (const ch of el.children || []) {
        if (ch.contains && ch.contains(target)) return true;
      }
      return false;
    },
    closest() { return null; },
    getBoundingClientRect() { return { left: 0, top: 0, width: el.offsetWidth, height: el.offsetHeight }; },
    getContext() {
      return {
        fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: '',
        fillRect() {}, clearRect() {}, strokeRect() {}, beginPath() {}, moveTo() {}, lineTo() {},
        stroke() {}, fill() {}, arc() {}, fillText() {}, save() {}, restore() {}, translate() {}, scale() {},
        createLinearGradient() { return { addColorStop() {} }; },
        createRadialGradient() { return { addColorStop() {} }; },
      };
    },
    toDataURL() { return 'data:image/png;base64,'; },
    focus() {},
    setSelectionRange() {},
  };
  return el;
}

function createFakeDom(initialEls = {}) {
  const registry = new Map();
  const body = makeEl('body');
  const root = makeEl('div', { id: 'root' });
  const toastWrap = makeEl('div', { id: 'toastWrap' });
  body.appendChild(root);
  body.appendChild(toastWrap);
  registry.set('toastWrap', toastWrap);

  function register(el) {
    if (el && el.id) registry.set(el.id, el);
    for (const ch of (el && el.children) || []) register(ch);
    return el;
  }

  Object.entries(initialEls).forEach(([id, opts]) => {
    const el = opts && opts.tagName ? opts : makeEl(opts?.tag || 'div', { id, ...opts });
    if (!el.id) el.id = id;
    root.appendChild(el);
    register(el);
  });

  function findById(node, id) {
    if (node.id === id) return node;
    for (const ch of node.children || []) {
      const found = findById(ch, id);
      if (found) return found;
    }
    return null;
  }

  const docListeners = new Map();
  const document = {
    readyState: 'complete',
    body,
    activeElement: null,
    getElementById(id) {
      return findById(body, id) || registry.get(id) || null;
    },
    createElement(tag) { return makeEl(tag); },
    createElementNS(_ns, tag) { return makeEl(tag); },
    querySelectorAll(sel) { return body.querySelectorAll(sel); },
    querySelector(sel) { return body.querySelector(sel); },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener() {},
  };

  return { document, body, root, registry };
}

function makeLocalStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(String(k)); },
    clear() { map.clear(); },
    _dump() { return Object.fromEntries(map.entries()); },
  };
}

async function startMockServer(handler) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const rawBody = Buffer.concat(chunks);
    const contentType = String(req.headers['content-type'] || '');
    let json = null;
    if (contentType.includes('application/json') && rawBody.length > 0) {
      try { json = JSON.parse(rawBody.toString('utf-8')); } catch { json = null; }
    }
    const url = new URL(req.url || '/', `http://${LOOPBACK}`);
    requests.push({ method: req.method, path: url.pathname, search: url.search, url: req.url, headers: req.headers, rawBody, json });
    const sendJson = (status, obj) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    await handler({ req, res, url, rawBody, json, sendJson, requests });
  });
  await new Promise((resolve) => server.listen(0, LOOPBACK, resolve));
  const addr = server.address();
  const baseUrl = `http://${LOOPBACK}:${addr.port}`;
  return {
    baseUrl,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function createSandbox({ dom, fetchImpl, locationObj, confirmImpl, toasts, setIntervalImpl, clearIntervalImpl }) {
  const localStorage = makeLocalStorage();
  const win = {
    location: locationObj || { protocol: 'http:', origin: `http://${LOOPBACK}:8787`, href: `http://${LOOPBACK}:8787/` },
    innerWidth: 1280,
    innerHeight: 800,
    confirm: confirmImpl || (() => true),
    alert: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {},
    toast: (msg) => toasts.push(String(msg)),
  };
  const sandbox = {
    window: win,
    document: dom.document,
    localStorage,
    fetch: fetchImpl || globalThis.fetch,
    URL,
    Blob,
    CustomEvent: class CustomEvent { constructor(type, opts) { this.type = type; this.detail = opts?.detail; } },
    EventSource: class FakeEventSource { close() {} },
    FileReader: class FakeFileReader { readAsText() {} },
    Image: class FakeImage {},
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    setTimeout,
    clearTimeout,
    setInterval: setIntervalImpl || setInterval,
    clearInterval: clearIntervalImpl || clearInterval,
    console,
    Math,
    Date,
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
    parseInt,
    parseFloat,
    encodeURIComponent,
    decodeURIComponent,
    toast: (msg) => toasts.push(String(msg)),
  };
  win.document = dom.document;
  win.fetch = sandbox.fetch;
  win.localStorage = localStorage;
  sandbox.globalThis = sandbox;
  sandbox.location = win.location;
  vm.createContext(sandbox);
  return sandbox;
}

const flush = (ms = 25) => new Promise((r) => setTimeout(r, ms));
const vmGet = (sb, expr) => vm.runInContext(expr, sb);
const loadCore = (sb, toasts) => {
  vm.runInContext(SRC.core, sb);
  sb.toast = (msg) => toasts.push(String(msg));
  sb.window.toast = sb.toast;
};

// ---------------------------------------------------------------------------
// P0-1: studio-r18.js tail frame relay 3-way contract over real HTTP
// ---------------------------------------------------------------------------
test('P0-1: studio-r18 unwraps entry.candidate, recognizes status=relayed, reads relayCandidate, sends confirmed:true', async () => {
  const srv = await startMockServer(({ req, url, json, sendJson }) => {
    if (url.pathname === '/api/media/relay-tail-frame' && req.method === 'GET') {
      return sendJson(200, {
        ok: true,
        projectId: url.searchParams.get('projectId'),
        candidates: {
          'seg_01->seg_02': {
            candidateId: 'cand_01',
            key: 'seg_01->seg_02',
            candidate: { fromSegmentId: 'seg_01', toSegmentId: 'seg_02', status: 'candidate', active: false },
          },
          'seg_02->seg_03': {
            candidateId: 'cand_02',
            key: 'seg_02->seg_03',
            candidate: { fromSegmentId: 'seg_02', toSegmentId: 'seg_03', status: 'relayed', active: true },
          },
        },
      });
    }
    if (url.pathname === '/api/media/extract-last-frame' && req.method === 'POST') {
      return sendJson(200, {
        ok: true,
        outputRelPath: 'frames/seg03_last.png',
        relayCandidate: {
          candidateId: 'cand_ext_03',
          fromSegmentId: 'seg_03',
          toSegmentId: 'seg_04',
          status: 'candidate',
          active: false,
        },
      });
    }
    if (url.pathname === '/api/media/relay-tail-frame/confirm' && req.method === 'POST') {
      if (json?.confirmed !== true && json?.approved !== true) {
        return sendJson(400, { ok: false, error: 'INVALID_INPUT: missing confirmed' });
      }
      return sendJson(200, { ok: true, candidateId: json.candidateId, status: 'relayed', active: true });
    }
    return sendJson(200, { ok: true });
  });

  try {
    const dom = createFakeDom({
      sseBackendUrl: { tag: 'input', value: srv.baseUrl },
      r18StudioDrawer: { tag: 'div', classes: ['hidden'] },
      r18StudioBody: { tag: 'div' },
      r18ModePill: { tag: 'span' },
      btnToggleStudioR18: { tag: 'button' },
      r18BtnClose: { tag: 'button' },
      r18BtnRefresh: { tag: 'button' },
    });
    const toasts = [];
    const sb = createSandbox({ dom, toasts, locationObj: { protocol: 'http:', origin: srv.baseUrl } });
    loadCore(sb, toasts);
    const st = vmGet(sb, 'state');
    const selIds = vmGet(sb, 'selectedIds');
    st.projectId = 'proj_alpha';
    st.nodes = [{ id: 'vid_1', type: 'video', data: { videoRelPath: 'clips/seg_03.mp4', segmentId: 'seg_03' } }];
    selIds.add('vid_1');
    vm.runInContext(SRC.r18, sb);

    // Open drawer -> triggers initial renderTab() + refreshAllLive()
    await dom.document.getElementById('btnToggleStudioR18').click();
    await flush(40);

    // Load relay candidates via real GET /api/media/relay-tail-frame
    const loadBtn = dom.document.getElementById('r18LoadRelayCandidates');
    assert.ok(loadBtn, 'r18LoadRelayCandidates button should be rendered');
    await loadBtn.click();
    await flush(40);

    const bodyHtml = dom.document.getElementById('r18StudioBody').innerHTML;
    assert.match(bodyHtml, /seg_01 → seg_02/, 'should unwrap nested entry.candidate from/to segments');
    assert.match(bodyHtml, /seg_02 → seg_03/, 'should unwrap second candidate');
    assert.match(bodyHtml, /data-r18-confirm-relay="cand_01"/, 'unconfirmed candidate must show confirm button');
    assert.doesNotMatch(bodyHtml, /data-r18-confirm-relay="cand_02"/, 'relayed candidate must show 已确认 badge, not confirm button');

    const getReq = srv.requests.find((r) => r.path === '/api/media/relay-tail-frame' && r.method === 'GET');
    assert.equal(getReq.search, '?projectId=proj_alpha', 'should use state.projectId, not hardcoded default');

    // Click confirm button for cand_01 -> must send confirmed: true
    const confirmBtn = dom.document.getElementById('r18StudioBody').querySelector('[data-r18-confirm-relay="cand_01"]');
    assert.ok(confirmBtn);
    await confirmBtn.click();
    await flush(40);

    const confirmReq = srv.requests.find((r) => r.path === '/api/media/relay-tail-frame/confirm');
    assert.ok(confirmReq, 'confirm POST should have been sent');
    assert.equal(confirmReq.json.confirmed, true, 'confirm request body MUST include confirmed: true');
    assert.equal(confirmReq.json.role, 'user');
    assert.equal(confirmReq.json.projectId, 'proj_alpha');
    assert.equal(confirmReq.json.candidateId, 'cand_01');
    assert.doesNotMatch(dom.document.getElementById('r18StudioBody').innerHTML, /data-r18-confirm-relay="cand_01"/, 'confirmed item should switch to 已确认 badge');

    // Extract last frame -> must read res.data.relayCandidate
    const extractBtn = dom.document.getElementById('r18ExtractFrame');
    await extractBtn.click();
    await flush(40);
    assert.match(dom.document.getElementById('r18StudioBody').innerHTML, /cand_ext_03/, 'extract must read res.data.relayCandidate');
    assert.match(dom.document.getElementById('r18StudioBody').innerHTML, /seg_03 → seg_04/);
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// P0-2: mvp-yingce-parity.js reads both data.ledger.{receipts,inFlight} and top-level
// ---------------------------------------------------------------------------
test('P0-2: refreshBridgeReceipts handles ledger shape + top-level shape and links to queue drawer open', async () => {
  let mode = 'ledger';
  const srv = await startMockServer(({ url, sendJson }) => {
    if (url.pathname === '/api/bridge/receipts') {
      if (mode === 'ledger') {
        return sendJson(200, {
          ok: true,
          projectId: url.searchParams.get('projectId'),
          ledger: {
            receipts: [{ receiptId: 'rec_ledger_1', targetId: 'node_a', status: 'dispatched' }],
            inFlight: { k1: { receiptId: 'rec_inflight_1', targetId: 'node_b' } },
          },
        });
      }
      return sendJson(200, {
        ok: true,
        projectId: url.searchParams.get('projectId'),
        receipts: [{ receiptId: 'rec_top_1', targetId: 'node_c', status: 'in_flight' }],
        inFlight: [{ receiptId: 'rec_top_2', targetId: 'node_d' }],
      });
    }
    if (url.pathname === '/api/queue') return sendJson(200, { ok: true, tasks: [] });
    return sendJson(200, { ok: true });
  });

  try {
    const dom = createFakeDom({
      sseBackendUrl: { tag: 'input', value: srv.baseUrl },
      btnQueuePanel: { tag: 'button' },
      queueDrawer: { tag: 'div' },
      queueDrawerBody: { tag: 'div' },
      btnCloseQueue: { tag: 'button' },
    });
    const toasts = [];
    const sb = createSandbox({ dom, toasts, locationObj: { protocol: 'http:', origin: srv.baseUrl } });
    loadCore(sb, toasts);
    vmGet(sb, 'state').projectId = 'proj_beta';
    vm.runInContext(SRC.parity, sb);

    // Opening queue drawer must automatically invoke refreshBridgeReceipts()
    await dom.document.getElementById('btnQueuePanel').click();
    for (let i = 0; i < 150 && !/rec_ledger_1/.test(dom.document.getElementById('queueDrawerBody').innerHTML); i += 1) {
      await flush(20);
    }

    const recReq = srv.requests.find((r) => r.path === '/api/bridge/receipts');
    assert.ok(recReq, 'opening queue drawer must trigger GET /api/bridge/receipts');
    assert.equal(recReq.search, '?projectId=proj_beta');

    const htmlLedger = dom.document.getElementById('queueDrawerBody').innerHTML;
    assert.match(htmlLedger, /rec_ledger_1/, 'ledger.receipts item must render');
    assert.match(htmlLedger, /rec_inflight_1/, 'ledger.inFlight item must merge and render');
    assert.match(htmlLedger, /data-receipt-settle="rec_ledger_1"/, 'active receipt must expose settle button');
    assert.match(htmlLedger, /data-receipt-settle="rec_inflight_1"/, 'inFlight entry must expose settle button');

    // Now test top-level receipts/inFlight shape
    mode = 'toplevel';
    const list = await sb.window.refreshBridgeReceipts();
    assert.equal(list.length, 2);
    const htmlTop = dom.document.getElementById('queueDrawerBody').innerHTML;
    assert.match(htmlTop, /rec_top_1/);
    assert.match(htmlTop, /rec_top_2/);
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// P0-3: #sseBackendUrl loopback guard blocks non-loopback across all A-lane modules
// ---------------------------------------------------------------------------
test('P0-3: non-loopback #sseBackendUrl is rejected with zero fetch calls across all A-lane entrypoints', async () => {
  const fetchCalls = [];
  const spyFetch = async (url, opts) => {
    fetchCalls.push({ url: String(url), opts });
    throw new Error('SHOULD_NOT_FETCH_NON_LOOPBACK');
  };
  const badUrl = 'https://evil.example.com/exfil';
  const dom = createFakeDom({
    sseBackendUrl: { tag: 'input', value: badUrl },
    btnImportJson: { tag: 'button' },
    btnExportCsv: { tag: 'button' },
    btnExportJson: { tag: 'button' },
    jsonFileInput: { tag: 'input', type: 'file' },
    btnResetDemo: { tag: 'button' },
    btnAutoLayout: { tag: 'button' },
    btnBatchRun: { tag: 'button' },
    btnContactSheet: { tag: 'button' },
    btnExportSrt: { tag: 'button' },
    costPill: { tag: 'div' },
    btnLogs: { tag: 'button' },
    btnCloseLogs: { tag: 'button' },
    btnClearLogs: { tag: 'button' },
    btnToggleInsp: { tag: 'button' },
    btnCloseR3: { tag: 'button' },
    btnCancelR3: { tag: 'button' },
    btnApplyR3: { tag: 'button' },
    btnTlPlay: { tag: 'button' },
    btnTlStop: { tag: 'button' },
    btnTlSync: { tag: 'button' },
    btnTlToggle: { tag: 'button' },
    btnZoomIn: { tag: 'button' },
    btnZoomOut: { tag: 'button' },
    r18StudioDrawer: { tag: 'div' },
    r18StudioBody: { tag: 'div' },
    r18ModePill: { tag: 'span' },
    btnToggleStudioR18: { tag: 'button' },
    r18BtnClose: { tag: 'button' },
    r18BtnRefresh: { tag: 'button' },
    queueDrawerBody: { tag: 'div' },
    timelineEditorModal: { tag: 'div' },
    btnTimelineEditor: { tag: 'button' },
  });
  const toasts = [];
  const sb = createSandbox({
    dom,
    toasts,
    fetchImpl: spyFetch,
    locationObj: { protocol: 'file:', origin: 'null' },
  });
  // Minimal no-ops for unrelated listeners in mvp-events.js
  Object.assign(sb, {
    scheduleCanvasFrame: () => {},
    exportCsv: () => {},
    exportJson: () => {},
    autoLayoutLR: () => {},
    runBatchTopo: () => {},
    exportContactSheetPng: () => {},
    exportTimelineSrt: () => {},
    renderActivityLogs: () => {},
    renderInspector: () => {},
    startTimelinePlayback: () => {},
    stopTimelinePlayback: () => {},
    buildDemoProject: () => {},
    renderAll: () => {},
    applyViewport: () => {},
    renderTimeline: () => {},
    renderNodes: () => {},
    rerenderSingleNode: () => true,
    updateModeBadge: () => {},
    updateAccountPill: () => {},
    computeProjectCost: () => 0,
    logActivity: () => {},
    undo: () => {},
    redo: () => {},
    duplicateSelected: () => {},
    groupSelected: () => {},
    fitCanvasView: () => {},
    activePolls: {},
  });

  loadCore(sb, toasts);
  assert.equal(sb.window.isLoopbackOrigin(badUrl), false);
  assert.equal(sb.window.isLoopbackOrigin(`http://${LOOPBACK}:8787`), true);
  assert.equal(sb.window.isLoopbackOrigin('http://localhost:9000'), true);
  assert.equal(sb.window.isLoopbackOrigin(`http://${LOOPBACK}.evil.com:8787`), false);
  assert.equal(sb.window.getSafeLocalBackendBase(), '');

  // 1) generateLastFramePromptForNode
  vm.runInContext(SRC.nodes, sb);
  const lfRes = await sb.generateLastFramePromptForNode({ id: 'v1', type: 'video', title: 'S1', data: { move: 'push', duration: 4 } });
  assert.equal(lfRes.ok, false);
  assert.match(lfRes.error, /NON_LOOPBACK_BACKEND_REJECTED/);

  // 2) r18Fetch via refresh button
  vm.runInContext(SRC.r18, sb);
  await dom.document.getElementById('r18BtnRefresh').click();
  await flush(20);

  // 3) Archive export/import buttons
  // Execute only the archive/events section via calling bind or running safe slice? Load mvp-events helper directly
  // Ensure missing unrelated IDs return dummy elements so full mvp-events.js loads cleanly
  const origGetById = dom.document.getElementById.bind(dom.document);
  const dynamicSkip = new Set(['btnExportArchive', 'btnImportArchive', 'archiveFileInput']);
  const dummyCache = new Map();
  dom.document.getElementById = (id) => {
    const real = origGetById(id);
    if (real) return real;
    if (dynamicSkip.has(id)) return null;
    if (!dummyCache.has(id)) dummyCache.set(id, makeEl('div', { id }));
    return dummyCache.get(id);
  };
  vm.runInContext(SRC.events, sb);
  dom.document.getElementById = origGetById;

  const expArch = dom.document.getElementById('btnExportArchive');
  assert.ok(expArch, 'btnExportArchive should be mounted');
  await expArch.click();
  const impInput = dom.document.getElementById('archiveFileInput');
  assert.ok(impInput, 'archiveFileInput should be mounted');
  impInput.files = [new Blob(['PK'])];
  await impInput.dispatchEventAsync('change', { target: impInput });

  // 4) refreshBridgeReceipts
  vm.runInContext(SRC.parity, sb);
  const recs = await sb.window.refreshBridgeReceipts();
  assert.equal(recs.length, 0);

  // 5) Timeline editor export
  vm.runInContext(SRC.timeline, sb);
  sb.window.ReelNodeTimelineEditor.open();
  await dom.document.getElementById('tlBtnExport').click();
  await flush(20);
  assert.match(dom.document.getElementById('tlExportStatus').textContent, /loopback|拒绝/);

  assert.equal(fetchCalls.length, 0, `expected 0 fetch calls for non-loopback URL, got: ${JSON.stringify(fetchCalls)}`);
  assert.ok(toasts.some((t) => /loopback|本机/.test(t)), 'should toast explicit loopback rejection');
});

// ---------------------------------------------------------------------------
// P1-1: Archive import upload-first (failure preserves activePolls) + reloads canvas
// ---------------------------------------------------------------------------
test('P1-1: archive import does not clear activePolls on failure, reloads imported project & updates state.projectId on success', async () => {
  let failImport = true;
  const srv = await startMockServer(({ req, url, sendJson }) => {
    if (url.pathname === '/api/projects/archive/import' && req.method === 'POST') {
      if (failImport) return sendJson(500, { ok: false, error: 'CORRUPT_ARCHIVE' });
      return sendJson(201, { ok: true, projectId: 'proj_imported_99', remapped: true });
    }
    if (url.pathname === '/api/projects/proj_imported_99' && req.method === 'GET') {
      return sendJson(200, {
        projectId: 'proj_imported_99',
        nodes: [{ id: 'n_imp_1', type: 'image', x: 50, y: 60, title: '导入镜头 01', data: {} }],
        edges: [{ id: 'e_imp_1', from: 'n_imp_1', to: 'n_imp_1' }],
        groups: [{ id: 'g_imp_1', label: '导入组', nodeIds: ['n_imp_1'] }],
      });
    }
    return sendJson(200, { ok: true });
  });

  try {
    const dom = createFakeDom({
      sseBackendUrl: { tag: 'input', value: srv.baseUrl },
      btnImportJson: { tag: 'button' },
    });
    const origGetById = dom.document.getElementById.bind(dom.document);
    const dynamicSkip = new Set(['btnExportArchive', 'btnImportArchive', 'archiveFileInput']);
    const dummyCache = new Map();
    dom.document.getElementById = (id) => {
      const real = origGetById(id);
      if (real) return real;
      if (dynamicSkip.has(id)) return null;
      if (!dummyCache.has(id)) dummyCache.set(id, makeEl('div', { id }));
      return dummyCache.get(id);
    };

    const toasts = [];
    let renderAllCount = 0;
    const sb = createSandbox({ dom, toasts, locationObj: { protocol: 'http:', origin: srv.baseUrl } });
    Object.assign(sb, {
      scheduleCanvasFrame: () => {},
      exportCsv: () => {},
      exportJson: () => {},
      autoLayoutLR: () => {},
      runBatchTopo: () => {},
      exportContactSheetPng: () => {},
      exportTimelineSrt: () => {},
      renderActivityLogs: () => {},
      renderInspector: () => {},
      startTimelinePlayback: () => {},
      stopTimelinePlayback: () => {},
      buildDemoProject: () => {},
      applyViewport: () => {},
      renderTimeline: () => {},
      renderNodes: () => {},
      updateModeBadge: () => {},
      updateAccountPill: () => {},
      computeProjectCost: () => 0,
      logActivity: () => {},
      undo: () => {},
      redo: () => {},
      duplicateSelected: () => {},
      groupSelected: () => {},
      fitCanvasView: () => {},
      renderAll: () => { renderAllCount += 1; },
    });
    loadCore(sb, toasts);
    let cleared = false;
    sb.clearInterval = () => { cleared = true; };

    vm.runInContext(SRC.events, sb);
    dom.document.getElementById = origGetById;

    const st = vmGet(sb, 'state');
    st.projectId = 'proj_old';
    st.nodes = [{ id: 'old_1', type: 'image', title: 'Old Node', data: {} }];
    vm.runInContext('activePolls = { old_1: { timer: { id: 1 }, elapsed: 1, status: "running" } }', sb);

    const impInput = dom.document.getElementById('archiveFileInput');
    // Case 1: failed upload must NOT clear activePolls or replace nodes
    failImport = true;
    impInput.files = [new Blob(['BAD'])];
    await impInput.dispatchEventAsync('change', { target: impInput });
    await flush(40);
    assert.equal(cleared, false, 'failed archive upload must NOT destroy activePolls');
    assert.ok(vmGet(sb, 'activePolls.old_1'), 'activePolls entry must remain intact after failed import');
    assert.equal(vmGet(sb, 'state.projectId'), 'proj_old');
    assert.equal(vmGet(sb, 'state.nodes[0].id'), 'old_1');

    // Case 2: successful upload fetches project, clears activePolls, reloads canvas & updates state.projectId
    failImport = false;
    impInput.files = [new Blob(['GOOD_ZIP'])];
    await impInput.dispatchEventAsync('change', { target: impInput });
    await flush(50);
    assert.equal(cleared, true, 'successful import should clear old activePolls on replace');
    assert.equal(vmGet(sb, 'state.projectId'), 'proj_imported_99');
    assert.equal(vmGet(sb, 'state.nodes.length'), 1);
    assert.equal(vmGet(sb, 'state.nodes[0].id'), 'n_imp_1');
    assert.equal(vmGet(sb, 'state.edges.length'), 1);
    assert.equal(vmGet(sb, 'state.groups.length'), 1);
    assert.ok(renderAllCount >= 1, 'renderAll must be called to reload canvas');
    const saved = JSON.parse(sb.localStorage.getItem('reelnode_studio_mvp_v3'));
    assert.equal(saved.projectId, 'proj_imported_99', 'saveLocal must persist projectId');
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// P1-2: loadStarterTemplate + storyimport confirm guard + shouldDeferFullRender default
// ---------------------------------------------------------------------------
test('P1-2: loadStarterTemplate and storyimport honor confirmReplaceCanvasState; shouldDeferFullRender defers focused edits on preserveFocus/external triggers (r85 default restore)', async () => {
  const dom = createFakeDom({
    nodesLayer: { tag: 'div' },
    btnImportJson: { tag: 'button' },
    btnApplyR3: { tag: 'button' },
    storyImportInput: { tag: 'textarea', value: '镜1 雨夜街角\n镜2 霓虹追击' },
    r3Modal: { tag: 'div' },
  });
  const origGetById = dom.document.getElementById.bind(dom.document);
  const dynamicSkip = new Set(['btnExportArchive', 'btnImportArchive', 'archiveFileInput']);
  const dummyCache = new Map();
  dom.document.getElementById = (id) => {
    const real = origGetById(id);
    if (real) return real;
    if (dynamicSkip.has(id)) return null;
    if (!dummyCache.has(id)) dummyCache.set(id, makeEl('div', { id }));
    return dummyCache.get(id);
  };

  let confirmAnswer = false;
  const confirmCalls = [];
  const toasts = [];
  const sb = createSandbox({
    dom,
    toasts,
    confirmImpl: (msg) => { confirmCalls.push(String(msg)); return confirmAnswer; },
  });
  Object.assign(sb, {
    scheduleCanvasFrame: () => {},
    exportCsv: () => {},
    exportJson: () => {},
    autoLayoutLR: () => {},
    runBatchTopo: () => {},
    exportContactSheetPng: () => {},
    exportTimelineSrt: () => {},
    renderActivityLogs: () => {},
    renderInspector: () => {},
    startTimelinePlayback: () => {},
    stopTimelinePlayback: () => {},
    buildDemoProject: () => { vmGet(sb, 'state').nodes = [{ id: 'demo_1', type: 'image', data: {} }]; },
    applyViewport: () => {},
    renderTimeline: () => {},
    renderMinimap: () => {},
    undo: () => {},
    redo: () => {},
    duplicateSelected: () => {},
    groupSelected: () => {},
    fitCanvasView: () => {},
    escapeHtml: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    escapeAttr: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'),
    updateModeBadge: () => {},
    updateAccountPill: () => {},
    computeProjectCost: () => 0,
    logActivity: () => {},
    renderAll: () => {},
  });

  loadCore(sb, toasts);
  vm.runInContext(SRC.layout, sb);
  vm.runInContext(SRC.render, sb);
  vm.runInContext(SRC.nodes, sb);
  vm.runInContext(SRC.inspector, sb);
  vm.runInContext(SRC.events, sb);

  vmGet(sb, 'state').nodes = [{ id: 'prot_1', type: 'video', title: '运行中视频', data: { agentStatus: 'in_progress' } }];
  let clearedCount = 0;
  vm.runInContext('activePolls = { prot_1: { timer: { id: 9 }, elapsed: 2, status: "running" } }', sb);
  sb.clearInterval = () => { clearedCount += 1; };

  // 1) loadStarterTemplate cancelled -> preserved
  confirmAnswer = false;
  sb.loadStarterTemplate('product');
  assert.equal(vmGet(sb, 'state.nodes[0].id'), 'prot_1');
  assert.equal(clearedCount, 0);
  assert.ok(confirmCalls.length >= 1);

  // 2) storyimport cancelled -> preserved
  vm.runInContext('r3Mode = { mode: "storyimport", imgNode: null }', sb);
  await dom.document.getElementById('btnApplyR3').click();
  assert.equal(vmGet(sb, 'state.nodes[0].id'), 'prot_1');
  assert.equal(clearedCount, 0);

  // 3) storyimport confirmed -> clears activePolls and replaces
  confirmAnswer = true;
  await dom.document.getElementById('btnApplyR3').click();
  assert.equal(clearedCount, 1);
  assert.equal(vmGet(sb, 'state.nodes[0].id'), 'n_story_scr');

  // 4) r85 contract: default focused non-composing -> false (restore focus); preserveFocus/external -> true; force -> false
  const focusedNonComposing = {
    isFocused: true,
    composing: false,
    nodeId: 'n_1',
    fieldKey: 'prompt',
    draftValue: 'abc',
  };
  assert.equal(sb.shouldDeferFullRender(focusedNonComposing), false, 'default manual render retains r85 restore_focus'); assert.equal(sb.shouldDeferFullRender(focusedNonComposing, { preserveFocus: true }), true, 'preserveFocus call sites must defer'); assert.equal(sb.shouldDeferFullRender(focusedNonComposing, { external: true }), true, 'external triggers must defer');
  assert.equal(sb.shouldDeferFullRender(focusedNonComposing, { force: true }), false, 'force must override defer');
});

// ---------------------------------------------------------------------------
// P1-3: Timeline XSS escaping + guarded base + job.jobId + closeModal stops polling
// ---------------------------------------------------------------------------
test('P1-3: timeline escapes XSS fields, uses guarded #sseBackendUrl & job.jobId, and closeModal stops export polling', async () => {
  let pollHits = 0;
  const srv = await startMockServer(({ req, url, sendJson }) => {
    if (url.pathname === '/api/timeline/state' && req.method === 'GET') {
      return sendJson(200, { ok: true, editorTimeline: null });
    }
    if (url.pathname === '/api/timeline/export' && req.method === 'POST') {
      return sendJson(200, {
        ok: true,
        job: { jobId: 'tljob_only_jobid_1', status: 'running', progress: 25, subtitleMode: 'soft', command: 'ffmpeg ...' },
      });
    }
    if (url.pathname === '/api/timeline/export/tljob_only_jobid_1' && req.method === 'GET') {
      pollHits += 1;
      return sendJson(200, {
        ok: true,
        job: { jobId: 'tljob_only_jobid_1', status: 'running', progress: 50, subtitleMode: 'soft', command: 'ffmpeg ...' },
      });
    }
    return sendJson(200, { ok: true });
  });

  try {
    const dom = createFakeDom({
      sseBackendUrl: { tag: 'input', value: srv.baseUrl },
      timelineEditorModal: { tag: 'div' },
      btnTimelineEditor: { tag: 'button' },
    });
    const toasts = [];
    const sb = createSandbox({
      dom,
      toasts,
      locationObj: { protocol: 'file:', origin: 'null' }, // prove guarded #sseBackendUrl works even from file://
    });
    vm.runInContext(SRC.core, sb);
    vm.runInContext(SRC.timeline, sb);

    const api = sb.window.ReelNodeTimelineEditor;
    api.open();
    api.setState({
      schemaVersion: '1.0.0',
      projectId: 'proj_tl',
      fps: 24,
      aspectRatio: '9:16',
      playheadSec: 0,
      zoomPxPerSec: 80,
      snapEnabled: true,
      tracks: [{ id: 'tr"><img src=x>', name: '<b>Track & "1"</b>', type: 'subtitle', order: 0, muted: false, locked: false }],
      clips: [{
        id: 'cl"<script>alert(1)</script>',
        trackId: 'tr"><img src=x>',
        startSec: 0,
        durationSec: 3,
        text: '<img src=x onerror="evil()"> & "quote"',
      }],
    }, { persist: false });

    const headersHtml = dom.document.getElementById('tlTrackHeaders').innerHTML;
    const lanesHtml = dom.document.getElementById('tlLanes').innerHTML;
    assert.doesNotMatch(headersHtml, /<img|<b>/, 'track name/id must not inject raw HTML tags');
    assert.match(headersHtml, /&lt;b&gt;Track &amp; &quot;1&quot;&lt;\/b&gt;/);
    assert.doesNotMatch(lanesHtml, /<img|<script>/, 'clip id/text must not inject raw HTML tags');
    assert.match(lanesHtml, /&lt;img src=x onerror=&quot;evil\(\)&quot;&gt; &amp; &quot;quote&quot;/);

    // Start export using guarded #sseBackendUrl; backend returns only job.jobId
    await dom.document.getElementById('tlBtnExport').click();
    await flush(30);
    assert.match(dom.document.getElementById('tlExportStatus').textContent, /tljob_only_jobid_1/, 'must read job.jobId');

    // Wait briefly for 1 poll, then close modal and ensure polling stops
    await flush(1150);
    const hitsBeforeClose = pollHits;
    assert.ok(hitsBeforeClose >= 1, 'export polling should hit guarded loopback server');

    api.close();
    await flush(1200);
    assert.equal(pollHits, hitsBeforeClose, 'closeModal() MUST stop export polling timer');
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// P1-4: prop_card swimlane mapping + renderEdges O(E+N) via nodeMap
// ---------------------------------------------------------------------------
test('P1-4: prop_card maps to scene reference swimlane and renderEdges uses nodeMap without O(E*N) state.nodes.find', () => {
  const dom = createFakeDom({
    edgesLayer: { tag: 'svg' },
  });
  const toasts = [];
  const sb = createSandbox({ dom, toasts });
  loadCore(sb, toasts);
  vm.runInContext(SRC.layout, sb);
  vm.runInContext(SRC.render, sb);

  assert.equal(sb.getSwimlaneColumnId('prop_card'), 'scene');
  assert.equal(sb.getSwimlaneColumnId({ type: 'prop_card', title: '宝剑' }), 'scene');
  assert.notEqual(sb.getSwimlaneColumnId('prop_card'), 'compose');

  const st = vmGet(sb, 'state');
  st.nodes = Array.from({ length: 8 }, (_, i) => ({ id: `n_${i}`, type: 'image', x: i * 100, y: 50, data: {} }));
  st.edges = Array.from({ length: 12 }, (_, i) => ({ id: `e_${i}`, from: `n_${i % 7}`, to: `n_${(i % 7) + 1}` }));
  let findCalls = 0;
  const origFind = Array.prototype.find;
  st.nodes.find = function (...args) {
    findCalls += 1;
    return origFind.apply(this, args);
  };
  sb.renderEdges();
  assert.equal(findCalls, 0, 'renderEdges / getPortPosition must reuse nodeMap instead of calling state.nodes.find');
});

// ---------------------------------------------------------------------------
// P1-5: generateLastFramePromptForNode opts + connected context + detail + photographyParams + offline fallback
// ---------------------------------------------------------------------------
test('P1-5: generateLastFramePromptForNode sends opts & connected refs, stores detail & photographyParams, falls back offline', async () => {
  const srv = await startMockServer(({ url, json, sendJson }) => {
    if (url.pathname === '/api/prompt/last-frame') {
      return sendJson(200, {
        ok: true,
        prompt: 'BACKEND_LAST_FRAME_PROMPT',
        photographyParams: { lighting_style: 'cyber neon rim', depth_of_field: 'shallow' },
        detail: {
          movement: 'tracking',
          durationSec: 6,
          intensityTier: 'moderate',
          startCamera: 'MCU',
          endCamera: 'MS',
          evolutionRule: 'follow subject',
        },
      });
    }
    return sendJson(200, { ok: true });
  });

  try {
    const dom = createFakeDom({
      sseBackendUrl: { tag: 'input', value: srv.baseUrl },
    });
    const toasts = [];
    const sb = createSandbox({ dom, toasts, locationObj: { protocol: 'http:', origin: srv.baseUrl } });
    sb.rerenderSingleNode = () => true;
    loadCore(sb, toasts);
    vm.runInContext(SRC.nodes, sb);

    const vid = {
      id: 'vid_99',
      type: 'video',
      title: '镜99 视频',
      data: { move: 'tracking', duration: 6, prompt: '[[CHAR_LOCK:林默]] 首帧画面', era: 'modern' },
    };
    const st = vmGet(sb, 'state');
    st.nodes = [
      { id: 'c1', type: 'character_card', title: '林默', data: { slotTag: '林默' } },
      { id: 's1', type: 'scene_card', title: '雨夜巷口', data: { slotTag: '雨夜巷口' } },
      { id: 'p1', type: 'prop_card', title: '数据芯片', data: { slotTag: '数据芯片' } },
      vid,
    ];
    st.edges = [
      { id: 'e1', from: 'c1', to: 'vid_99' },
      { id: 'e2', from: 's1', to: 'vid_99' },
      { id: 'e3', from: 'p1', to: 'vid_99' },
    ];

    const res = await sb.generateLastFramePromptForNode(vid);
    assert.equal(res.ok, true);
    assert.equal(res.prompt, 'BACKEND_LAST_FRAME_PROMPT');
    assert.deepEqual(vid.data.lastFramePhotographyParams, { lighting_style: 'cyber neon rim', depth_of_field: 'shallow' });
    assert.equal(vid.data.lastFramePromptMeta.intensityTier, 'moderate');
    assert.equal(vid.data.lastFramePromptMeta.endCamera, 'MS');

    const lfReq = srv.requests.find((r) => r.path === '/api/prompt/last-frame');
    assert.equal(lfReq.json.opts.movement, 'tracking');
    assert.equal(lfReq.json.opts.durationSec, 6);
    assert.equal(lfReq.json.opts.firstFramePrompt, '[[CHAR_LOCK:林默]] 首帧画面');
    assert.equal(lfReq.json.opts.scene, '雨夜巷口');
    assert.deepEqual(lfReq.json.opts.characters, ['林默']);
    assert.deepEqual(lfReq.json.opts.props, ['数据芯片']);
    assert.equal(lfReq.json.opts.era, 'modern');
    assert.equal(lfReq.json.opts.refCount, 3);

    // Offline fallback test
    sb.fetch = async () => { throw new TypeError('fetch failed'); };
    sb.window.ReelNodeSegmentPrompt = {
      buildLastFramePrompt(shot, opts) {
        return {
          prompt: `OFFLINE:${opts.scene}:${opts.characters.join(',')}:${opts.props.join(',')}`,
          movement: opts.movement,
          durationSec: opts.durationSec,
          intensityTier: 'moderate',
          photographyParams: { lighting_style: 'offline_fallback_light' },
        };
      },
    };
    const fbRes = await sb.generateLastFramePromptForNode(vid);
    assert.equal(fbRes.ok, true);
    assert.equal(fbRes.offlineFallback, true);
    assert.equal(fbRes.prompt, 'OFFLINE:雨夜巷口:林默:数据芯片');
    assert.equal(vid.data.lastFramePromptMeta.source, 'offline_fallback');
    assert.deepEqual(vid.data.lastFramePhotographyParams, { lighting_style: 'offline_fallback_light' });
  } finally {
    await srv.close();
  }
});
