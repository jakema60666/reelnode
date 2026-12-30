/* ReelNode MVP - mvp-core.js */
'use strict';

const STORAGE_KEY = 'reelnode_studio_mvp_v3';
const SETTINGS_KEY = 'reelnode_studio_settings_v1';

const NODE_META = {
  script:  { label: '剧本/分镜', color: '#8b5cf6', width: 620 },
  text:    { label: '文本/提示词', color: '#f59e0b', width: 268 },
  image:   { label: '图像节点', color: '#6366f1', width: 276 },
  video:   { label: '视频节点', color: '#06b6d4', width: 280 },
  audio:   { label: '音频节点', color: '#10b981', width: 268 },
  compose:        { label: '视频合成', color: '#f43f5e', width: 290 },
  character_card: { label: '角色卡', color: '#f472b6', width: 272 },
  scene_card:     { label: '场景卡', color: '#38bdf8', width: 280 },
  turnaround_4:   { label: '四视图', color: '#a78bfa', width: 320 },
  anchor_grid:    { label: '锚点格', color: '#2dd4bf', width: 340 },
};

// P1-8: Typed Port Compatibility Matrix (node type -> in/out semantic data types)
const NODE_PORT_TYPES = {
  script:         { in: ['TEXT', 'CHARACTER', 'SCENE', 'PROP'], out: ['SCRIPT', 'TEXT'] },
  text:           { in: ['SCRIPT', 'TEXT', 'CHARACTER', 'SCENE', 'PROP'], out: ['TEXT'] },
  image:          { in: ['SCRIPT', 'TEXT', 'IMAGE', 'CHARACTER', 'SCENE', 'PROP', 'TURNAROUND', 'ANCHOR'], out: ['IMAGE'] },
  video:          { in: ['SCRIPT', 'TEXT', 'IMAGE', 'CHARACTER', 'SCENE', 'PROP', 'TURNAROUND', 'ANCHOR', 'VIDEO'], out: ['VIDEO'] },
  audio:          { in: ['SCRIPT', 'TEXT', 'CHARACTER'], out: ['AUDIO'] },
  compose:        { in: ['VIDEO', 'AUDIO', 'IMAGE'], out: ['VIDEO'] },
  character_card: { in: ['TEXT', 'IMAGE'], out: ['CHARACTER', 'IMAGE'] },
  scene_card:     { in: ['TEXT', 'IMAGE'], out: ['SCENE', 'IMAGE'] },
  prop_card:      { in: ['TEXT', 'IMAGE'], out: ['PROP', 'IMAGE'] },
  turnaround_4:   { in: ['TEXT', 'CHARACTER', 'SCENE', 'PROP', 'IMAGE'], out: ['TURNAROUND', 'IMAGE'] },
  anchor_grid:    { in: ['TEXT', 'CHARACTER', 'SCENE', 'PROP', 'IMAGE', 'TURNAROUND'], out: ['ANCHOR', 'IMAGE'] },
};

function getNodePortSpec(type) {
  return NODE_PORT_TYPES[type] || { in: [], out: [] };
}

function isPortTypeCompatible(fromType, toType) {
  const src = getNodePortSpec(fromType);
  const dst = getNodePortSpec(toType);
  if (!src.out.length || !dst.in.length) return false;
  return src.out.some((t) => dst.in.includes(t));
}

function getCompatibleTargetTypes(fromType) {
  return Object.keys(NODE_META).filter((toType) => isPortTypeCompatible(fromType, toType));
}

if (typeof window !== 'undefined') {
  window.NODE_PORT_TYPES = NODE_PORT_TYPES;
  window.getNodePortSpec = getNodePortSpec;
  window.isPortTypeCompatible = isPortTypeCompatible;
  window.getCompatibleTargetTypes = getCompatibleTargetTypes;
}

const SHOT_SIZES = ['ECU', 'CU', 'MCU', 'MS', 'LS'];
const SHOT_SIZE_LABELS = {
  ECU: 'ECU 大特写', CU: 'CU 特写', MCU: 'MCU 中近景', MS: 'MS 中景', LS: 'LS 远景'
};
const CAMERA_MOVES = [
  { id: 'push', label: '推进' },
  { id: 'pull', label: '拉远' },
  { id: 'pan', label: '横摇' },
  { id: 'tilt', label: '俯仰' },
  { id: 'orbit', label: '环绕' },
  { id: 'tracking', label: '跟随' },
];
const STYLE_PRESETS = [
  '赛博朋克电影感', '胶片复古 35mm', '新国风水墨动画', '皮克斯 3D', '写实商业广告', '黑色电影高反差'
];
const TEXT_TEMPLATES = [
  { name: '雨夜霓虹追击', text: '赛博朋克雨夜都市，潮湿柏油路倒映粉青霓虹，主角风衣飘动回眸，变形宽银幕光斑，景深浅，电影级调色。' },
  { name: '国风古巷清晨', text: '青石板古巷薄雾弥漫，金色晨光穿过飞檐，红灯笼轻晃，宋代美学低饱和色调，细腻空气颗粒。' },
  { name: '产品微距广告', text: '暗调极简棚拍，悬浮金属质感科技耳机，冷暖双色轮廓光，微距锐利对焦，水珠缓慢滑落。' },
];

// Runtime state
let state = {
  projectId: 'default',
  nodes: [],
  edges: [],
  groups: [],
  timelineOrder: [], // { nodeId, kind: 'video'|'audio', duration, trimStart }
  viewport: { x: 40, y: 40, zoom: 0.9 },
  snapToGrid: true,
  nextId: 100,
};

const LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.');

function isLoopbackOrigin(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    return (u.protocol === 'http:' || u.protocol === 'https:')
      && [LOOPBACK_IPV4, 'localhost', '::1', '[::1]'].includes(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function getSafeLocalBackendBase(opts = {}) {
  const safeOpts = (opts && typeof opts === 'object') ? opts : {};
  const silent = Boolean(safeOpts.silent);
  const hasExplicitRaw = Object.prototype.hasOwnProperty.call(safeOpts, 'rawBase')
    && safeOpts.rawBase !== undefined
    && safeOpts.rawBase !== null
    && String(safeOpts.rawBase).trim() !== '';
  const sseInput = typeof document !== 'undefined' && typeof document.getElementById === 'function'
    ? document.getElementById('sseBackendUrl')
    : null;
  const raw = hasExplicitRaw
    ? String(safeOpts.rawBase).trim()
    : ((sseInput && sseInput.value && String(sseInput.value).trim()) || '');
  if (raw) {
    if (!isLoopbackOrigin(raw)) {
      const msg = `已拒绝非本机 loopback 后端地址（仅允许 localhost / ${LOOPBACK_IPV4} / ::1）`;
      if (!silent && typeof toast === 'function') toast(`⚠ ${msg}`);
      if (safeOpts.throwOnReject) {
        const err = new Error(`NON_LOOPBACK_BACKEND_REJECTED: ${msg}`);
        err.code = 'NON_LOOPBACK_BACKEND_REJECTED';
        throw err;
      }
      return '';
    }
    try {
      const u = new URL(raw);
      return `${u.origin}${u.pathname === '/' ? '' : u.pathname}`.replace(/\/+$/, '');
    } catch {
      return raw.replace(/\/+$/, '');
    }
  }
  if (safeOpts.allowEmpty) return '';
  if (typeof window !== 'undefined' && window.location && /^https?:/.test(window.location.protocol)) {
    const origin = String(window.location.origin || '').replace(/\/+$/, '');
    if (origin && isLoopbackOrigin(origin)) return origin;
    if (origin) {
      const msg = `已拒绝非本机 loopback 后端地址（仅允许 localhost / ${LOOPBACK_IPV4} / ::1）`;
      if (!silent && typeof toast === 'function') toast(`⚠ ${msg}`);
      if (safeOpts.throwOnReject) {
        const err = new Error(`NON_LOOPBACK_BACKEND_REJECTED: ${msg}`);
        err.code = 'NON_LOOPBACK_BACKEND_REJECTED';
        throw err;
      }
      return '';
    }
  }
  return `http://${LOOPBACK_IPV4}:8787`;
}

function getCurrentProjectId() {
  const raw = (typeof state === 'object' && state && state.projectId) ? String(state.projectId).trim() : '';
  return raw || 'default';
}

if (typeof window !== 'undefined') {
  window.isLoopbackOrigin = isLoopbackOrigin;
  window.getSafeLocalBackendBase = getSafeLocalBackendBase;
  window.getCurrentProjectId = getCurrentProjectId;
}
let settings = {
  geminiKey: '',
  geminiUrl: 'https://generativelanguage.googleapis.com/v1beta',
  geminiLlmModel: 'gemini-2.5-flash',
  geminiImgModel: 'gemini-2.5-flash-image',
  geminiVidModel: 'veo-3.1-generate-preview',
  geminiTtsModel: 'gemini-2.5-flash-preview-tts',
  omniUrl: '', bgmUrl: '',
  llmUrl: '', llmKey: '',
};


const GEMINI_VIDEO_PRESETS = [
  { id: 'veo-3.1-generate-preview', label: 'Veo 3.1', family: 'veo', maxDur: 8, env: 'GEMINI_API_KEY' },
  { id: 'veo-2.0-generate-001', label: 'Veo 2.0', family: 'veo', maxDur: 8, env: 'GEMINI_API_KEY' },
  { id: 'gemini-omni-flow', label: 'Gemini Omni', family: 'omni', maxDur: 10, env: 'GEMINI_API_KEY · 自定义端点' },
  { id: 'gemini-omni-flash-flow', label: 'Omni Flash', family: 'omni', maxDur: 10, env: 'GEMINI_API_KEY · 自定义端点' },
  { id: 'kling-3.0', label: 'Kling 3.0', family: 'byok', maxDur: 10, env: 'MISSING_ENV:KLING_API_KEY' },
  { id: 'seedance-2.0', label: 'Seedance 2.0', family: 'byok', maxDur: 10, env: 'MISSING_ENV:SEEDANCE_API_KEY' },
  { id: 'wan-2.6', label: 'Wan 2.6', family: 'byok', maxDur: 10, env: 'MISSING_ENV:WAN_API_KEY' },
];
const TTS_VOICES = ['Kore', 'Puck', 'Charon', 'Fenrir', 'Aoede', 'Zephyr'];
const MAX_OMNI_REFS = 5;
let tlMuted = false;
let activePolls = {}; // nodeId -> { timer, elapsed, status }

function wouldCreateCycle(fromId, toId) {
  if (fromId === toId) return true;
  const adj = new Map();
  state.edges.forEach(e => {
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from).push(e.to);
  });
  const visited = new Set();
  const stack = [toId];
  while (stack.length > 0) {
    const curr = stack.pop();
    if (curr === fromId) return true;
    if (visited.has(curr)) continue;
    visited.add(curr);
    (adj.get(curr) || []).forEach(n => stack.push(n));
  }
  return false;
}

function validateHttpUrl(url) {
  const t = String(url || '').trim();
  if (!t) return true;
  try {
    const u = new URL(t);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch { return false; }
}

function revokeNodeMedia(nodeId) {
  const entry = mediaCache[nodeId];
  if (!entry) return;
  if (entry.videoUrl && entry.videoUrl.startsWith('blob:')) {
    try { URL.revokeObjectURL(entry.videoUrl); } catch (e) {}
  }
  if (entry.audioUrl && entry.audioUrl.startsWith('blob:')) {
    try { URL.revokeObjectURL(entry.audioUrl); } catch (e) {}
  }
  delete mediaCache[nodeId];
}

function buildWavFromPcm(pcmBytes, sampleRate = 24000) {
  const dataSize = pcmBytes.byteLength;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);
  const ws = (o, str) => { for (let i = 0; i < str.length; i++) view.setUint8(o + i, str.charCodeAt(i)); };
  ws(0, 'RIFF'); view.setUint32(4, 36 + dataSize, true); ws(8, 'WAVE');
  ws(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true);
  view.setUint16(34, 16, true); ws(36, 'data'); view.setUint32(40, dataSize, true);
  new Uint8Array(buf, 44).set(pcmBytes);
  return new Uint8Array(buf);
}

let selectedIds = new Set();
let historyStack = [];
let redoStack = [];
let mediaCache = {}; // nodeId -> { imgUrl, videoUrl, audioUrl, fileName }
let activeAudioEl = null;
let audioCtx = null;

// Timeline playback state
let tlPlaying = false;
let tlElapsed = 0;
let tlRaf = null;
let tlLastTs = 0;

// Drag / wire / pan state
let interaction = null; // { type: 'pan'|'drag'|'wire'|'minimap', ... }
let tempWire = null; // { fromId, x2, y2 }
let videoSimAnimIds = {};

// Helper: Toast
function toast(msg) {
  const wrap = document.getElementById('toastWrap');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity 0.2s'; setTimeout(() => el.remove(), 220); }, 2400);
}

function uid(prefix) {
  state.nextId += 1;
  return `${prefix}_${state.nextId}`;
}

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

const RUNTIME_NODE_DATA_KEYS = new Set([
  'selected', 'dragging', 'isDragging', 'dimensions', 'measured',
  '_polling', '_temp', '_loading', '_transientError',
]);

function stripRuntimeFieldsFromNode(node) {
  if (!node || typeof node !== 'object') return node;
  const copy = deepClone(node);
  delete copy.selected;
  delete copy.dragging;
  delete copy.isDragging;
  delete copy.dimensions;
  delete copy.measured;
  if (copy.data && typeof copy.data === 'object') {
    RUNTIME_NODE_DATA_KEYS.forEach((k) => { delete copy.data[k]; });
  }
  return copy;
}

function buildHistorySnapshot() {
  return JSON.stringify({
    nodes: (Array.isArray(state.nodes) ? state.nodes : []).map(stripRuntimeFieldsFromNode),
    edges: state.edges,
    groups: state.groups,
    timelineOrder: state.timelineOrder,
  });
}

let _historyBatchDepth = 0;
let _historyBatchRecorded = false;

function beginHistoryBatch() {
  if (_historyBatchDepth === 0) _historyBatchRecorded = false;
  _historyBatchDepth += 1;
}

function endHistoryBatch() {
  if (_historyBatchDepth <= 0) {
    _historyBatchDepth = 0;
    _historyBatchRecorded = false;
    return;
  }
  _historyBatchDepth -= 1;
  if (_historyBatchDepth === 0) {
    const recorded = _historyBatchRecorded;
    _historyBatchRecorded = false;
    if (recorded) saveLocal();
  }
}

function withHistoryBatch(fn) {
  beginHistoryBatch();
  try {
    return typeof fn === 'function' ? fn() : undefined;
  } finally {
    endHistoryBatch();
  }
}

function pushHistory() {
  if (_historyBatchDepth > 0) {
    if (_historyBatchRecorded) return;
    _historyBatchRecorded = true;
    historyStack.push(buildHistorySnapshot());
    if (historyStack.length > 40) historyStack.shift();
    redoStack = [];
    return;
  }
  historyStack.push(buildHistorySnapshot());
  if (historyStack.length > 40) historyStack.shift();
  redoStack = [];
  saveLocal();
}

function formatAgentStatusLabel(status, percent) {
  const raw = String(status == null ? '' : status).trim();
  const key = raw.toLowerCase();
  const pct = Math.max(0, Math.min(100, Number(percent) || 0));
  if (!key || key === 'pending') return '待领取';
  if (key === 'claimed') return `已领取 · ${pct}%`;
  if (key === 'in_progress') return `生成中 · ${pct}%`;
  if (key === 'awaiting_review') return '待审片';
  if (key === 'done' || key === 'approved' || key === 'completed') return '已入轨';
  if (key === 'failed') return '失败';
  if (key === 'rejected') return '已打回';
  return `未知状态（${raw}）`;
}

function shouldCopyCanvasNodesOnCtrlC(selIds, winObj) {
  try {
    const w = winObj || (typeof window !== 'undefined' ? window : null);
    if (w && typeof w.getSelection === 'function') {
      const sel = w.getSelection();
      const text = sel ? String(typeof sel.toString === 'function' ? sel.toString() : sel) : '';
      if (text.length > 0) return false;
    }
  } catch { /* ignore */ }
  return Boolean(selIds && selIds.size > 0);
}

if (typeof window !== 'undefined') {
  window.beginHistoryBatch = beginHistoryBatch;
  window.endHistoryBatch = endHistoryBatch;
  window.withHistoryBatch = withHistoryBatch;
  window.pushHistory = pushHistory;
  window.formatAgentStatusLabel = formatAgentStatusLabel;
  window.shouldCopyCanvasNodesOnCtrlC = shouldCopyCanvasNodesOnCtrlC;
}

function setSaveIndicatorState(kind, detail) {
  const ind = typeof document !== 'undefined' ? document.getElementById('saveIndicator') : null;
  if (!ind) return;
  if (ind.classList && typeof ind.classList.remove === 'function') {
    ind.classList.remove('is-saving', 'is-saved', 'is-error');
  }
  if (ind.dataset) ind.dataset.saveState = kind || 'saved';
  if (kind === 'saving') {
    ind.textContent = detail || '保存中…';
    if (ind.classList && typeof ind.classList.add === 'function') ind.classList.add('is-saving');
    if (ind.style) ind.style.color = '';
  } else if (kind === 'error') {
    ind.textContent = detail || '保存失败（存储已满）';
    if (ind.classList && typeof ind.classList.add === 'function') ind.classList.add('is-error');
    if (ind.style) ind.style.color = '#f87171';
  } else {
    const now = new Date();
    ind.textContent = detail || `已保存 ${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}`;
    if (ind.classList && typeof ind.classList.add === 'function') ind.classList.add('is-saved');
    if (ind.style) ind.style.color = '';
  }
}

function saveLocal() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      projectId: typeof getCurrentProjectId === 'function' ? getCurrentProjectId() : (state.projectId || 'default'),
      nodes: state.nodes,
      edges: state.edges,
      groups: state.groups,
      timelineOrder: state.timelineOrder,
      viewport: state.viewport,
      snapToGrid: state.snapToGrid,
      nextId: state.nextId,
      referenceMeta: typeof buildReferenceMetaForSave === 'function' ? buildReferenceMetaForSave() : undefined,
    }));
    setSaveIndicatorState('saved');
  } catch (e) {
    setSaveIndicatorState('error', '保存失败（存储已满）');
  }
}

function loadLocal() {
  try {
    const s = localStorage.getItem(SETTINGS_KEY);
    if (s) settings = Object.assign(settings, JSON.parse(s));
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed.nodes) && parsed.nodes.length > 0) {
        state = Object.assign(state, parsed);
        if (!state.projectId) state.projectId = 'default';
        try {
          if (typeof window !== 'undefined' && window.ReelNodeEnvelope && typeof window.ReelNodeEnvelope.syncProjectId === 'function') {
            window.ReelNodeEnvelope.syncProjectId(state.projectId);
          }
        } catch { /* ignore */ }
        return true;
      }
    }
  } catch (e) {}
  return false;
}

function isApiConfigured() {
  return Boolean((settings.geminiKey && settings.geminiKey.trim()) ||
                 (settings.llmKey && settings.llmKey.trim()));
}

let webBridgeMode = true;
const WEB_PROVIDERS = {
  'nano-banana-3-web': { label: 'Nano Banana 3 · Gemini 网页', url: 'https://gemini.google.com/app', ext: 'png', kind: 'image' },
  'gpt-image': { label: 'GPT Image · GPT 生图 (Override)', url: 'https://chatgpt.com/', ext: 'png', kind: 'image' },
  'veo-web': { label: 'Veo · Gemini 网页', url: 'https://gemini.google.com/app', ext: 'mp4', kind: 'video' },
  'omni-flow-web': { label: 'Omni · Google Flow', url: 'https://labs.google/fx/tools/flow', ext: 'mp4', kind: 'video' },
  'flow-veo-web': { label: 'Veo · Google Flow', url: 'https://labs.google/fx/tools/flow', ext: 'mp4', kind: 'video' },
};
function normalizeImageEngineOverride(val) {
  const v = String(val || '').trim().toLowerCase();
  if (v === 'gpt-image' || v === 'gpt-image-1' || v === 'gpt_image' || v === 'gptimage') return 'gpt-image';
  return '';
}
let wbDraft = null;
let wbAccounts = [
  { id: 'acc_0', label: '账号 A', authUserIndex: 0, chromeProfileName: 'Default', cdpPort: 9222, status: 'ready', dispatchesToday: 0 },
  { id: 'acc_1', label: '账号 B', authUserIndex: 1, chromeProfileName: 'Profile 1', cdpPort: 9223, status: 'ready', dispatchesToday: 0 },
];
let activeAccountId = 'acc_0';
function getActiveAcc() { return wbAccounts.find(a => a.id === activeAccountId) || wbAccounts[0]; }
function buildAccUrl(baseUrl, authIdx, pid) {
  const idx = Math.max(0, Math.min(9, Math.floor(Number(authIdx) || 0)));
  try {
    const u = new URL(baseUrl);
    if (u.hostname.includes('gemini.google.com') || pid === 'nano-banana-3-web' || pid === 'veo-web') {
      const cleanPath = u.pathname.replace(/^\/u\/\d+(?=\/|$)/, '') || '/app';
      u.pathname = `/u/${idx}${cleanPath.startsWith('/') ? cleanPath : '/' + cleanPath}`;
      return u.toString();
    }
    u.searchParams.set('authuser', String(idx));
    return u.toString();
  } catch {
    return baseUrl;
  }
}
function updateAccountPill() {
  const el = document.getElementById('accountPill');
  const a = getActiveAcc();
  if (!el || !a) return;
  el.textContent = `${a.label} /u/${a.authUserIndex}${a.status==='cooldown'?' (冷却)':''}`;
  el.style.color = a.status === 'cooldown' ? '#fbbf24' : '#7dd3fc';
}

function updateModeBadge() {
  const b = document.getElementById('modeBadge');
  if (!b) return;
  if (webBridgeMode) {
    b.textContent = '网页订阅模式 · 零API';
    b.style.background = 'rgba(16,185,129,0.18)';
    b.style.borderColor = 'rgba(16,185,129,0.5)';
    b.style.color = '#6ee7b7';
    b.classList.remove('api-on');
  } else if (isApiConfigured()) {
    b.textContent = 'API 备选模式（已配Key）';
    b.style.background = '';
    b.style.borderColor = '';
    b.style.color = '';
    b.classList.add('api-on');
  } else {
    b.textContent = 'API 备选模式（本地演示）';
    b.style.background = '';
    b.style.borderColor = '';
    b.style.color = '';
    b.classList.remove('api-on');
  }
}

// Generate stylish procedural storyboard art data URL (pure Canvas, zero external requests)
function generateDemoFrame(seed, title, ratio = '16:9', moveLabel = '') {
  const c = document.createElement('canvas');
  if (ratio === '9:16') { c.width = 270; c.height = 480; }
  else if (ratio === '3:4') { c.width = 300; c.height = 400; }
  else { c.width = 480; c.height = 270; }
  const ctx = c.getContext('2d');

  const palettes = [
    ['#090d1a', '#1e1b4b', '#06b6d4', '#f43f5e'],
    ['#0c0f16', '#312e81', '#8b5cf6', '#f59e0b'],
    ['#071419', '#0f766e', '#22d3ee', '#a78bfa'],
    ['#170b18', '#4c1d95', '#ec4899', '#38bdf8'],
    ['#0a1019', '#1e3a5f', '#10b981', '#fbbf24'],
  ];
  const p = palettes[Math.abs(hashStr(seed)) % palettes.length];
  const grad = ctx.createLinearGradient(0, 0, c.width, c.height);
  grad.addColorStop(0, p[0]);
  grad.addColorStop(0.55, p[1]);
  grad.addColorStop(1, '#05060a');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, c.width, c.height);

  // Subtle atmospheric glow
  const h = Math.abs(hashStr(seed + 'x'));
  const gx = c.width * (0.25 + (h % 50) / 100);
  const gy = c.height * (0.28 + ((h >> 3) % 40) / 100);
  const rad = ctx.createRadialGradient(gx, gy, 10, gx, gy, c.width * 0.52);
  rad.addColorStop(0, p[2] + '55');
  rad.addColorStop(0.5, p[3] + '22');
  rad.addColorStop(1, 'transparent');
  ctx.fillStyle = rad;
  ctx.fillRect(0, 0, c.width, c.height);

  // Stylized skyline / composition silhouettes
  ctx.fillStyle = 'rgba(5, 7, 13, 0.72)';
  const barCount = 9;
  for (let i = 0; i < barCount; i++) {
    const bw = c.width / barCount + 4;
    const bh = c.height * (0.18 + ((Math.abs(hashStr(seed + i)) % 45) / 100));
    ctx.fillRect(i * (c.width / barCount) - 2, c.height - bh, bw, bh);
  }

  // Rain / light streaks
  ctx.strokeStyle = p[2] + '44';
  ctx.lineWidth = 1.2;
  for (let i = 0; i < 22; i++) {
    const rx = ((h + i * 37) % c.width);
    const ry = ((h + i * 53) % c.height);
    ctx.beginPath();
    ctx.moveTo(rx, ry);
    ctx.lineTo(rx - 8, ry + 26);
    ctx.stroke();
  }

  // Safe frame border & reticle
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = 1;
  ctx.strokeRect(14, 14, c.width - 28, c.height - 28);

  // Title watermark inside frame (clean minimal cinema slate)
  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.font = '600 15px -apple-system, "PingFang SC", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(title || 'AI 关键帧预览', c.width / 2, c.height / 2 + 4);
  if (moveLabel) {
    ctx.fillStyle = p[2];
    ctx.font = '500 11px ui-monospace, monospace';
    ctx.fillText(moveLabel, c.width / 2, c.height / 2 + 24);
  }
  return c.toDataURL('image/png');
}

function hashStr(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h;
}

// Default Rich Demo Project
function buildDemoProject() {
  const charSheetUrl = typeof buildCharacterSheetSvgDataUri === 'function'
    ? buildCharacterSheetSvgDataUri('林默 · 角色卡')
    : '';
  const sceneSheetUrl = typeof buildSceneSheetSvgDataUri === 'function'
    ? buildSceneSheetSvgDataUri('雨夜巷口 · 场景卡', { subtitle: '窄巷纵深 · 湿润柏油反光 · 青蓝玫红霓虹' })
    : '';

  state.nodes = [
    {
      id: 'n_char_1', type: 'character_card', x: 24, y: 24, title: '林默 · 角色卡',
      data: {
        slotTag: '林默',
        locked: true,
        sheetLayout: 'horizontal_4view',
        views: ['正面', '四分之三', '侧面', '背面'],
        includeFaceCloseUpRow: true,
        background: 'neutral_gray',
        seed: 'char_linmo',
        imageUrl: charSheetUrl,
        lockChecklist: {
          appearance: '鹅蛋脸，冷峻眼神，左眉尾细小疤痕',
          outfit: '黑色透明雨衣，深灰机能高领内搭',
          hair: '齐耳利落短发，微湿碎发贴额',
        },
        lockNotes: '单图4视图设定表：正面 / 四分之三 / 侧面 / 背面（等高·同基线·灰底）',
        stale: false,
      }
    },
    {
      id: 'n_scene_1', type: 'scene_card', x: 24, y: 420, title: '雨夜巷口 · 场景卡',
      data: {
        slotTag: '雨夜巷口',
        locked: true,
        sheetLayout: 'single_scene_sheet',
        seed: 'scene_rain_alley',
        imageUrl: sceneSheetUrl,
        lockChecklist: {
          layout: '窄巷纵深构图，左侧铁楼梯，右侧霓虹灯牌墙',
          lighting: '雨夜低照度侧逆光，湿润柏油路镜面反光',
          colorTone: '青蓝冷调为主，玫红与琥珀高光点缀',
          timeOfDay: '雨夜',
          anchors: '左侧铁楼梯、右侧霓虹灯牌墙、积水井盖、街角卷帘门',
        },
        lockNotes: '单图场景设定表，锁定空间透视与主光方向',
        stale: false,
      }
    },
    {
      id: 'n_text_1', type: 'text', x: 348, y: 24, title: '视觉风格提示词',
      data: {
        prompt: '赛博朋克雨夜都市，潮湿柏油路倒映青蓝与玫红霓虹，变形宽银幕镜头，浅景深光斑，高对比电影调色。',
        style: '赛博朋克电影感',
      }
    },
    {
      id: 'n_script_1', type: 'script', x: 348, y: 360, title: '剧本分镜表 ·《雨夜追击》',
      data: {
        shots: [
          { num: '01', size: 'LS', move: 'push', duration: 3, imgPrompt: '@雨夜巷口 高空俯拍霓虹雨夜高架桥与巷口，车流光轨', vidPrompt: '镜头缓慢推向雨夜中的黑色摩托', sfx: '远雷轰鸣 / 雨声' },
          { num: '02', size: 'MCU', move: 'tracking', duration: 4, imgPrompt: '@林默 在 @雨夜巷口 疾奔回头，霓虹反光掠过脸颊', vidPrompt: '手持跟随奔跑，霓虹反光掠过脸颊', sfx: '急促喘息 / 脚步溅水' },
          { num: '03', size: 'CU', move: 'orbit', duration: 3, imgPrompt: '@林默 特写手中发光数据芯片，水珠滑落', vidPrompt: '微距环绕芯片，警笛红蓝光闪烁', sfx: '电子提示音「加密已解除」' },
        ]
      }
    },
    {
      id: 'n_img_1', type: 'image', x: 672, y: 24, title: '分镜01 关键帧',
      data: {
        ratio: '16:9', lens: '35mm · f/1.8', prompt: '@雨夜巷口 高空俯拍霓虹雨夜高架桥与窄巷入口，车流光轨',
        generated: true, seed: 'shot_01_city'
      }
    },
    {
      id: 'n_img_2', type: 'image', x: 996, y: 24, title: '分镜02 关键帧',
      data: {
        ratio: '16:9', lens: '50mm · f/1.4', prompt: '@林默 穿透明雨衣在 @雨夜巷口 疾奔回头，霓虹反光掠过脸颊',
        generated: true, seed: 'shot_02_run'
      }
    },
    {
      id: 'n_vid_1', type: 'video', x: 1020, y: 360, title: '分镜01 视频',
      data: {
        move: 'push', duration: 3, generated: true, seed: 'shot_01_city', caption: '镜头 01 · 雨夜高架推进'
      }
    },
    {
      id: 'n_vid_2', type: 'video', x: 1344, y: 24, title: '分镜02 视频',
      data: {
        move: 'tracking', duration: 4, generated: true, seed: 'shot_02_run', caption: '镜头 02 · 巷口霓虹跟拍'
      }
    },
    {
      id: 'n_audio_1', type: 'audio', x: 1344, y: 516, title: '环境音 / BGM 配乐',
      data: {
        mode: 'BGM', text: '低沉合成器脉冲 + 雨夜氛围环境音', duration: 7
      }
    },
    {
      id: 'n_compose_1', type: 'compose', x: 1680, y: 180, title: '成片时间轴合成',
      data: { resolution: '1920×1080 · 24fps', note: '已自动汇集相连的视频与音频节点' }
    },
  ];

  state.edges = [
    { id: 'e_ref_char_img2', from: 'n_char_1', to: 'n_img_2' },
    { id: 'e_ref_scene_img1', from: 'n_scene_1', to: 'n_img_1' },
    { id: 'e_ref_scene_img2', from: 'n_scene_1', to: 'n_img_2' },
    { id: 'e_1', from: 'n_text_1', to: 'n_img_1' },
    { id: 'e_2', from: 'n_script_1', to: 'n_img_2' },
    { id: 'e_3', from: 'n_img_1', to: 'n_vid_1' },
    { id: 'e_4', from: 'n_img_2', to: 'n_vid_2' },
    { id: 'e_5', from: 'n_vid_1', to: 'n_compose_1' },
    { id: 'e_6', from: 'n_vid_2', to: 'n_compose_1' },
    { id: 'e_7', from: 'n_audio_1', to: 'n_compose_1' },
  ];

  state.groups = [
    { id: 'g_1', label: '第一幕 · 雨夜追击素材组', nodeIds: ['n_img_1', 'n_img_2'] }
  ];

  state.viewport = { x: 18, y: 14, zoom: 0.50 };
  state.nextId = 200;
  syncTimelineFromGraph(true);
  saveLocal();
}

// Timeline Sync: collect video & audio nodes connected to compose node (or all if none connected)
function syncTimelineFromGraph(silent = false) {
  const composeNode = state.nodes.find(n => n.type === 'compose');
  let connectedIds = new Set();
  if (composeNode) {
    state.edges.forEach(e => { if (e.to === composeNode.id) connectedIds.add(e.from); });
  }
  const candidateVideos = state.nodes.filter(n => n.type === 'video' && (connectedIds.size === 0 || connectedIds.has(n.id)));
  const candidateAudios = state.nodes.filter(n => n.type === 'audio' && (connectedIds.size === 0 || connectedIds.has(n.id)));

  const existingMap = new Map(state.timelineOrder.map(c => [c.nodeId, c]));
  const nextOrder = [];

  candidateVideos.forEach(n => {
    const old = existingMap.get(n.id);
    nextOrder.push({
      nodeId: n.id, kind: 'video',
      duration: old ? old.duration : (Number(n.data.duration) || 3),
      trimStart: old ? old.trimStart : 0,
    });
  });
  candidateAudios.forEach(n => {
    const old = existingMap.get(n.id);
    nextOrder.push({
      nodeId: n.id, kind: 'audio',
      duration: old ? old.duration : (Number(n.data.duration) || 6),
      trimStart: old ? old.trimStart : 0,
    });
  });
  state.timelineOrder = nextOrder;
  renderTimeline();
  if (!silent) toast(`已同步 ${candidateVideos.length} 个视频片段、${candidateAudios.length} 条音频轨`);
}

// Canvas transform
