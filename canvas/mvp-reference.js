/* ReelNode MVP - mvp-reference.js
 * Reference / Asset / Turnaround / Anchor Grid nodes, @引用槽位, STALE propagation, and mobile touch helpers.
 */
'use strict';

/* Storyboard sheet mode (故事板整页): project-level toggle, default off.
 * Stored under a reelnode_* key so the project envelope mirrors it.
 * Segment/node data.storyboardMode overrides the project setting. */
const STORYBOARD_MODE_KEY = 'reelnode_storyboard_mode_v1';
function getProjectStoryboardMode() {
  try {
    const saved = localStorage.getItem(STORYBOARD_MODE_KEY);
    return (saved === 'sheet' || saved === 'sketch') ? saved : 'off';
  } catch (_e) { return 'off'; }
}
function setProjectStoryboardMode(mode) {
  const next = (mode === 'sheet' || mode === 'sketch') ? mode : 'off';
  try { localStorage.setItem(STORYBOARD_MODE_KEY, next); } catch (_e) { /* storage unavailable */ }
  renderStoryboardModePill();
  return next;
}
function renderStoryboardModePill() {
  if (typeof document === 'undefined') return;
  const pill = document.getElementById('storyboardModePill');
  if (!pill) return;
  const mode = getProjectStoryboardMode();
  pill.textContent = mode === 'sheet' ? '故事板：宫格' : mode === 'sketch' ? '故事板：素描' : '故事板：关';
  pill.style.borderColor = mode !== 'off' ? 'rgba(245,158,11,0.6)' : '';
  pill.style.color = mode !== 'off' ? '#fbbf24' : '';
}
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('DOMContentLoaded', () => {
    renderStoryboardModePill();
    const pill = document.getElementById('storyboardModePill');
    if (pill && pill.dataset.boundClick !== '1') {
      pill.dataset.boundClick = '1';
      pill.addEventListener('click', () => {
        const order = ['off', 'sheet', 'sketch'];
        const next = setProjectStoryboardMode(order[(order.indexOf(getProjectStoryboardMode()) + 1) % order.length]);
        if (typeof toast === 'function') {
          toast(next === 'sheet'
            ? '故事板宫格模式：每段一页写实联系表，审片批准后派 Flow'
            : next === 'sketch'
              ? '故事板素描模式：铅笔多格+五色标注+气泡+图例，审片批准后派 Flow'
              : '故事板已关：恢复逐镜首帧流程');
        }
      });
    }
  });
}

/* Script mode (转剧本/分镜双模式): project-level toggle, field default /
 * long optional. Stored under a reelnode_* key so the project envelope
 * mirrors it. Segment/node data.scriptMode overrides the project setting;
 * unknown values fall back to field. */
const SCRIPT_MODE_KEY = 'reelnode_script_mode_v1';
function getProjectScriptMode() {
  try {
    const saved = localStorage.getItem(SCRIPT_MODE_KEY);
    return (saved === 'long' || saved === 'huobao') ? 'long' : 'field'; // legacy value migrates on next write
  } catch (_e) { return 'field'; }
}
function setProjectScriptMode(mode) {
  const next = mode === 'long' ? 'long' : 'field';
  try { localStorage.setItem(SCRIPT_MODE_KEY, next); } catch (_e) { /* storage unavailable */ }
  renderScriptModePill();
  return next;
}
function renderScriptModePill() {
  if (typeof document === 'undefined') return;
  const pill = document.getElementById('scriptModePill');
  if (!pill) return;
  const long = getProjectScriptMode() === 'long';
  pill.textContent = long ? '剧本：长集' : '剧本：短集';
  pill.style.borderColor = long ? 'rgba(56,189,248,0.6)' : '';
  pill.style.color = long ? '#7dd3fc' : '';
}
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('DOMContentLoaded', () => {
    renderScriptModePill();
    const pill = document.getElementById('scriptModePill');
    if (pill && pill.dataset.boundClick !== '1') {
      pill.dataset.boundClick = '1';
      pill.addEventListener('click', () => {
        const next = setProjectScriptMode(getProjectScriptMode() === 'long' ? 'field' : 'long');
        if (typeof toast === 'function') {
          toast(next === 'long'
            ? '长集模式：一章一集 300-390s，段 8-15s 装 2-4 子镜，3s 一行 video_prompt，@名一致性锁'
            : '短集模式（默认）：单集 60-180s 默认 90s，保留率 90% 告警/75% 阻断');
        }
      });
    }
  });
}

/* Script mode (转剧本/分镜双模式): project-level toggle, field default /
 * long optional. Stored under a reelnode_* key so the project envelope
 * mirrors it. Segment/node data.scriptMode overrides the project setting;
 * unknown values fall back to field. */
const SCRIPT_MODE_KEY = 'reelnode_script_mode_v1';
function getProjectScriptMode() {
  try {
    const saved = localStorage.getItem(SCRIPT_MODE_KEY);
    return (saved === 'long' || saved === 'huobao') ? 'long' : 'field'; // legacy value migrates on next write
  } catch (_e) { return 'field'; }
}
function setProjectScriptMode(mode) {
  const next = mode === 'long' ? 'long' : 'field';
  try { localStorage.setItem(SCRIPT_MODE_KEY, next); } catch (_e) { /* storage unavailable */ }
  renderScriptModePill();
  return next;
}
function renderScriptModePill() {
  if (typeof document === 'undefined') return;
  const pill = document.getElementById('scriptModePill');
  if (!pill) return;
  const long = getProjectScriptMode() === 'long';
  pill.textContent = long ? '剧本：长集' : '剧本：短集';
  pill.style.borderColor = long ? 'rgba(56,189,248,0.6)' : '';
  pill.style.color = long ? '#7dd3fc' : '';
}
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('DOMContentLoaded', () => {
    renderScriptModePill();
    const pill = document.getElementById('scriptModePill');
    if (pill && pill.dataset.boundClick !== '1') {
      pill.dataset.boundClick = '1';
      pill.addEventListener('click', () => {
        const next = setProjectScriptMode(getProjectScriptMode() === 'long' ? 'field' : 'long');
        if (typeof toast === 'function') {
          toast(next === 'long'
            ? '长集模式：一章一集 300-390s，段 8-15s 装 2-4 子镜，3s 一行 video_prompt，@名一致性锁'
            : '短集模式（默认）：单集 60-180s 默认 90s，保留率 90% 告警/75% 阻断');
        }
      });
    }
  });
}

const REFERENCE_NODE_TYPES = ['character_card', 'scene_card', 'prop_card', 'turnaround_4', 'anchor_grid'];

const DEFAULT_SLOT_TAGS = {
  character_card: '角色',
  scene_card: '场景',
  prop_card: '道具',
  turnaround_4: '四视图',
  anchor_grid: '锚点',
};

if (typeof NODE_META !== 'undefined' && NODE_META && !NODE_META.prop_card) {
  NODE_META.prop_card = { label: '道具卡', color: '#fbbf24', width: 276 };
}

// Mirrors src/lib/round2Features.js ORBIT_PRESETS exactly
const ORBIT_PRESETS = {
  turnaround4: [
    { id: 'front', label: '正面 0°' }, { id: 'right', label: '右侧 90°' },
    { id: 'back', label: '背面 180°' }, { id: 'left', label: '左侧 270°' },
  ],
  orbit8: [
    { id: 'a0', label: '0°' }, { id: 'a45', label: '45°' }, { id: 'a90', label: '90°' }, { id: 'a135', label: '135°' },
    { id: 'a180', label: '180°' }, { id: 'a225', label: '225°' }, { id: 'a270', label: '270°' }, { id: 'a315', label: '315°' },
  ],
  cinematic12: Array.from({ length: 12 }, (_, i) => ({ id: `c_${i}`, label: `角度 ${i + 1}` })),
};

// Mirrors server/consistencyEngine.mjs buildCharacterTurnaroundPreset / buildSceneAnchorGridPreset
const ANCHOR_GRID_PRESETS = {
  character_turnaround: {
    id: 'character_turnaround',
    label: '角色三视图/4格锚点',
    cols: 2,
    panels: [
      { id: 'front_hero', label: '1. 正面主像 (0°)' },
      { id: 'three_quarter', label: '2. 四分之三侧面 (45°)' },
      { id: 'side_profile', label: '3. 正侧面轮廓 (90°)' },
      { id: 'full_body', label: '4. 全身服装设定' },
    ],
  },
  scene_9_grid: {
    id: 'scene_9_grid',
    label: '场景9宫格锚点',
    cols: 3,
    panels: [
      { id: 'establishing', label: '1. 建立远景' },
      { id: 'reverse_wide', label: '2. 反打远景' },
      { id: 'ots_a', label: '3. 过肩轴 A' },
      { id: 'ots_b', label: '4. 过肩轴 B' },
      { id: 'mid_focal', label: '5. 中景核心区' },
      { id: 'lighting_cu', label: '6. 光影特写' },
      { id: 'prop_cu', label: '7. 关键道具' },
      { id: 'high_overview', label: '8. 高机位调度' },
      { id: 'low_atmo', label: '9. 低机位氛围' },
    ],
  },
};

function isReferenceNodeType(type) {
  return REFERENCE_NODE_TYPES.includes(String(type || ''));
}
function isOrderedRefSourceType(type) {
  const t = String(type || '');
  return isReferenceNodeType(t) || t === 'image';
}
function getShortRefLabel(refNode) {
  if (!refNode) return '参考';
  const rawSlot = String((refNode.data && refNode.data.slotTag) || '').trim().replace(/^@+/, '');
  if (rawSlot) return rawSlot;
  const title = String(refNode.title || '').trim();
  if (title) {
    const shortTitle = title.split(/[·|\-（(]/)[0].trim();
    if (shortTitle) return shortTitle;
  }
  if (refNode.type === 'image') return '图像';
  return DEFAULT_SLOT_TAGS[refNode.type] || '参考';
}
function getRefSourceDisplayLabel(source) {
  if (source === 'mention+edge') return '@提及+连线';
  if (source === 'mention') return '@提及';
  return '连线';
}
function escapeSvgXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeImageUrl(rawUrl) {
  const s = String(rawUrl == null ? '' : rawUrl).trim();
  if (!s || /[\u0000-\u001f\u007f]/.test(s)) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (/^data:image\//i.test(s)) return s;
  if (/^blob:/i.test(s)) return s;
  // Reject protocol-relative URLs (//evil.example/...)
  if (/^\/\//.test(s)) return '';
  // Reject backslashes that browsers may normalize as slashes
  if (s.includes('\\')) return '';
  // Allow explicit relative paths (/, ./, ../)
  if (/^(?:\/|\.\.?\/)/.test(s)) return s;
  // Allow scheme-less relative paths; reject any explicit scheme (javascript:, vbscript:, data:text/html, file:, etc.)
  const beforeDelim = s.split(/[/?#]/, 1)[0];
  if (beforeDelim.includes(':')) return '';
  return s;
}
if (typeof window !== 'undefined') window.sanitizeImageUrl = sanitizeImageUrl;

function sanitizeAudioUrl(rawUrl) {
  const s = String(rawUrl == null ? '' : rawUrl).trim();
  if (!s || /[\u0000-\u001f\u007f]/.test(s)) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (/^data:audio\//i.test(s)) return s;
  if (/^\/api\/voice-pipeline\/reference-audio\/[A-Za-z0-9_-]+\/[a-f0-9-]{36}\.(mp3|wav|m4a|aac)$/i.test(s)) return s;
  return '';
}

function resolveSafeLocalBackendBase(rawBase) {
  const fallbackBase = 'http://' + ['127', '0', '0', '1'].join('.') + ':8787';
  const candidate = String(rawBase || '').trim().replace(/\/+$/, '') || fallbackBase;
  const isLoopFn = (typeof window !== 'undefined' && typeof window.isLoopbackOrigin === 'function')
    ? window.isLoopbackOrigin
    : (raw) => {
        try {
          const u = new URL(String(raw || '').trim());
          const host = String(u.hostname || '').toLowerCase();
          return (u.protocol === 'http:' || u.protocol === 'https:')
            && (host === 'localhost' || host === ['127', '0', '0', '1'].join('.') || host === '::1' || host === '[::1]');
        } catch (_e) {
          return false;
        }
      };
  if (!isLoopFn(candidate)) return null;
  if (typeof window !== 'undefined' && typeof window.getSafeLocalBackendBase === 'function') {
    const safe = window.getSafeLocalBackendBase({ rawBase: candidate, silent: true });
    return safe || null;
  }
  try {
    const u = new URL(candidate);
    return `${u.origin}${u.pathname === '/' ? '' : u.pathname}`.replace(/\/+$/, '');
  } catch (_e) {
    return null;
  }
}

function buildCharacterSheetSvgDataUri(title = '角色卡', opts = {}) {
  const includeFaceRow = opts.includeFaceRow !== false;
  const accent = opts.accent || '#f472b6';
  const safeTitle = escapeSvgXml(title);
  const views = ['正面', '四分之三', '侧面', '背面'];
  const panelW = 148;
  const gap = 10;
  const startX = 16;
  const mainY = 42;
  const mainH = includeFaceRow ? 186 : 244;
  const baselineY = mainY + mainH - 18;
  const panels = views.map((label, idx) => {
    const x = startX + idx * (panelW + gap);
    const cx = x + panelW / 2;
    const headRx = idx === 2 ? 12 : 14;
    const bodyW = idx === 2 ? 22 : (idx === 1 ? 30 : 34);
    return '<rect x="' + x + '" y="' + mainY + '" width="' + panelW + '" height="' + mainH + '" rx="4" fill="#7a808a" stroke="#5f6670" stroke-width="1"/>'
      + '<ellipse cx="' + cx + '" cy="' + (mainY + 42) + '" rx="' + headRx + '" ry="17" fill="#3a3f47"/>'
      + '<rect x="' + (cx - bodyW / 2) + '" y="' + (mainY + 61) + '" width="' + bodyW + '" height="58" rx="8" fill="#2d323b"/>'
      + '<line x1="' + (cx - bodyW * 0.28) + '" y1="' + (mainY + 119) + '" x2="' + (cx - bodyW * 0.24) + '" y2="' + baselineY + '" stroke="#2d323b" stroke-width="8" stroke-linecap="round"/>'
      + '<line x1="' + (cx + bodyW * 0.28) + '" y1="' + (mainY + 119) + '" x2="' + (cx + bodyW * 0.24) + '" y2="' + baselineY + '" stroke="#2d323b" stroke-width="8" stroke-linecap="round"/>'
      + '<text x="' + cx + '" y="' + (mainY + mainH - 5) + '" text-anchor="middle" font-size="11" font-weight="600" fill="#f3f4f6" font-family="sans-serif">' + label + '</text>';
  }).join('');
  const faceRow = includeFaceRow
    ? '<rect x="16" y="238" width="622" height="58" rx="4" fill="#707680" stroke="#5a616b" stroke-width="1"/>'
      + '<text x="28" y="255" font-size="10" fill="#e5e7eb" font-family="sans-serif">面部特写行（可选）：中性 / 专注 / 警惕</text>'
      + '<circle cx="140" cy="274" r="14" fill="#3a3f47"/>'
      + '<circle cx="327" cy="274" r="14" fill="#3a3f47"/>'
      + '<circle cx="514" cy="274" r="14" fill="#3a3f47"/>'
    : '';
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="654" height="312" viewBox="0 0 654 312">'
    + '<rect width="654" height="312" fill="#80858f"/>'
    + '<rect x="0" y="0" width="654" height="30" fill="#2b303a"/>'
    + '<circle cx="18" cy="15" r="5" fill="' + accent + '"/>'
    + '<text x="30" y="20" font-size="12" font-weight="700" fill="#f8fafc" font-family="sans-serif">' + safeTitle + ' · 单图4视图设定表（等高 · 同基线 · 灰底）</text>'
    + panels
    + '<line x1="16" y1="' + baselineY + '" x2="638" y2="' + baselineY + '" stroke="#fde047" stroke-width="1.2" stroke-dasharray="6 4" opacity="0.8"/>'
    + '<text x="634" y="' + (baselineY - 4) + '" text-anchor="end" font-size="9" fill="#fef08a" font-family="monospace">baseline</text>'
    + faceRow
    + '</svg>';
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

function buildSceneSheetSvgDataUri(title = '场景卡', opts = {}) {
  const subtitle = opts.subtitle || '空间布局 · 光影方向 · 色调氛围';
  const accent = opts.accent || '#38bdf8';
  const safeTitle = escapeSvgXml(title);
  const safeSub = escapeSvgXml(subtitle);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">'
    + '<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">'
    + '<stop offset="0%" stop-color="#0f172a"/><stop offset="55%" stop-color="#164e63"/><stop offset="100%" stop-color="#082f49"/>'
    + '</linearGradient></defs>'
    + '<rect width="640" height="360" fill="url(#sky)"/>'
    + '<rect x="0" y="0" width="640" height="34" fill="rgba(15,23,42,0.88)"/>'
    + '<circle cx="18" cy="17" r="5" fill="' + accent + '"/>'
    + '<text x="30" y="22" font-size="12" font-weight="700" fill="#f8fafc" font-family="sans-serif">' + safeTitle + ' · 单图场景设定表</text>'
    + '<polygon points="0,360 190,115 270,115 120,360" fill="#1e293b" opacity="0.85"/>'
    + '<polygon points="640,360 450,115 370,115 520,360" fill="#0f172a" opacity="0.9"/>'
    + '<line x1="320" y1="120" x2="120" y2="360" stroke="#38bdf8" stroke-width="1" opacity="0.35"/>'
    + '<line x1="320" y1="120" x2="520" y2="360" stroke="#f472b6" stroke-width="1" opacity="0.35"/>'
    + '<rect x="445" y="135" width="46" height="90" rx="3" fill="rgba(244,114,182,0.32)" stroke="#f472b6" stroke-width="1.5"/>'
    + '<rect x="135" y="145" width="54" height="72" rx="3" fill="rgba(56,189,248,0.28)" stroke="#38bdf8" stroke-width="1.5"/>'
    + '<rect x="20" y="294" width="600" height="46" rx="6" fill="rgba(15,23,42,0.72)" stroke="rgba(56,189,248,0.35)"/>'
    + '<text x="320" y="322" text-anchor="middle" font-size="13" font-weight="600" fill="#e0f2fe" font-family="sans-serif">' + safeSub + '</text>'
    + '</svg>';
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

function buildCharacterSheetPrompt(node, opts = {}) {
  const title = (node && node.title) || '角色';
  const d = (node && node.data) || {};
  const lc = d.lockChecklist || {};
  const includeFaceRow = opts.includeFaceRow !== false;
  const details = [
    lc.appearance ? '外观五官：' + lc.appearance : '',
    lc.outfit ? '服装配色：' + lc.outfit : '',
    lc.hair ? '发型：' + lc.hair : '',
    d.lockNotes ? '补充说明：' + d.lockNotes : '',
  ].filter(Boolean).join('；');
  return [
    '【单图四视图角色设定表】' + title,
    details ? '角色锁定特征：' + details : '',
    '版式要求：single image containing 4 horizontal turnaround views (front, 3/4, side, back / 正面、四分之三、侧面、背面) arranged side-by-side horizontally in one image.',
    '一致性要求：equal height and shared baseline (等高、同一基线), same character and same outfit (同一角色、同一服装造型).',
    '背景与光影：solid neutral gray background (纯中性灰背景), flat even studio lighting' + (includeFaceRow ? '; include an optional face close-up row (下方可选面部特写行)' : '') + '.',
    d.reuseVoiceFrom
      ? '图底横向细节条（换装造型，高度≤画面6%）：仅沿用第一套造型同一条声纹波形/频谱可视化图形，不重复渲染音色速览标签，全图零文字。'
      : '图底横向细节条（高度≤画面6%）：左侧声纹波形/频谱可视化图形（voiceprint waveform anchor），右侧英文音色速览标签「' + (d.voiceDescriptionLabel || '<voiceDescriptionLabel ≤8 English words>') + '」——全图唯一允许入图的文字；除图底条外无字无水印，完整 Voice Description 纯文本不进图。',
  ].filter(Boolean).join('\n');
}

function normalizeSceneAnchorsList(rawAnchors) {
  if (Array.isArray(rawAnchors)) {
    return rawAnchors.map((x) => String(x || '').trim()).filter(Boolean);
  }
  if (typeof rawAnchors === 'string') {
    return rawAnchors.split(/[,，、;；]/).map((x) => x.trim()).filter(Boolean);
  }
  return [];
}

function buildPropSheetSvgDataUri(title = '道具卡', opts = {}) {
  const accent = opts.accent || '#fbbf24';
  const safeTitle = escapeSvgXml(title);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="270" viewBox="0 0 480 270">'
    + '<rect width="480" height="270" fill="#e5e7eb"/>'
    + '<rect x="0" y="0" width="480" height="28" fill="#1f2937"/>'
    + '<circle cx="16" cy="14" r="4.5" fill="' + accent + '"/>'
    + '<text x="28" y="18" font-size="11" font-weight="700" fill="#f8fafc" font-family="sans-serif">' + safeTitle + ' · 道具白模图（无支撑面/无阴影）</text>'
    + '<rect x="190" y="84" width="100" height="100" rx="14" fill="#d1d5db" stroke="#9ca3af" stroke-width="2"/>'
    + '<circle cx="240" cy="134" r="24" fill="#9ca3af" opacity="0.65"/>'
    + '<text x="240" y="232" text-anchor="middle" font-size="11" fill="#4b5563" font-family="sans-serif">纯白中性底 · 孤立悬浮 · 无倒影无阴影</text>'
    + '</svg>';
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

function _propEscapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function _propUniqueStrings(list) {
  const seen = new Set();
  const out = [];
  (Array.isArray(list) ? list : []).forEach((item) => {
    const s = String(item || '').trim().replace(/^@+/, '');
    if (!s || seen.has(s)) return;
    seen.add(s);
    out.push(s);
  });
  return out;
}

function _propStripNamesFromText(text, namedEntries, field, warnings, strippedTerms) {
  let out = String(text || '').trim();
  if (!out || !namedEntries.length) return out;
  namedEntries.forEach(({ category, term }) => {
    const re = new RegExp(_propEscapeRegExp(term), 'gi');
    if (re.test(out)) {
      out = out.replace(re, '');
      strippedTerms.push({ category, term, field });
      warnings.push({
        code: 'PROP_SHEET_PROPER_NOUN_STRIPPED',
        severity: 'warning',
        category,
        term,
        field,
        message: `道具白模图已剥离${category === 'character' ? '角色' : category === 'place' ? '地点' : '组织'}专有名词「${term}」（字段：${field}）`,
      });
    }
  });
  return out
    .replace(/[（(]\s*[)）]/g, '')
    .replace(/[，,、；;]{2,}/g, '，')
    .replace(/^[，,、；;\s的]+|[，,、；;\s]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function collectCanvasProperNounStripLists(nodes) {
  const list = Array.isArray(nodes) ? nodes : (typeof state !== 'undefined' && state && Array.isArray(state.nodes) ? state.nodes : []);
  const characterNames = [];
  const placeNames = [];
  list.forEach((n) => {
    if (!n || typeof n !== 'object') return;
    const rawSlot = String((n.data && n.data.slotTag) || '').trim().replace(/^@+/, '');
    const title = String(n.title || '').trim();
    const shortTitle = title ? title.split(/[·|\-（(]/)[0].trim() : '';
    const candidates = [rawSlot, title, shortTitle].filter((s) => s && !['角色', '场景', '道具', '四视图', '锚点'].includes(s));
    if (n.type === 'character_card') characterNames.push(...candidates);
    else if (n.type === 'scene_card') placeNames.push(...candidates);
  });
  return {
    characterNames: _propUniqueStrings(characterNames),
    placeNames: _propUniqueStrings(placeNames),
  };
}

function _propNormalizeAliases(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return _propUniqueStrings(raw);
  if (typeof raw === 'object') {
    const out = [];
    Object.keys(raw).forEach((k) => {
      out.push(k);
      const v = raw[k];
      if (Array.isArray(v)) out.push(...v);
      else if (typeof v === 'string') out.push(v);
    });
    return _propUniqueStrings(out);
  }
  if (typeof raw === 'string') return _propUniqueStrings(raw.split(/[,，、;；]/));
  return [];
}

function buildPropSheetPromptDetailedClient(prop = {}, opts = {}) {
  const p = prop && typeof prop === 'object' ? prop : {};
  const o = opts && typeof opts === 'object' ? opts : {};
  const autoLists = o.nodes ? collectCanvasProperNounStripLists(o.nodes) : collectCanvasProperNounStripLists();
  const characterNames = _propUniqueStrings([
    ...(Array.isArray(o.characterNames) ? o.characterNames : autoLists.characterNames),
    ...(Array.isArray(p.characterNames) ? p.characterNames : []),
  ]);
  const aliases = _propUniqueStrings([
    ..._propNormalizeAliases(o.aliases),
    ..._propNormalizeAliases(p.aliases),
  ]);
  const placeNames = _propUniqueStrings([
    ...(Array.isArray(o.placeNames) ? o.placeNames : autoLists.placeNames),
    ...(Array.isArray(p.placeNames) ? p.placeNames : []),
  ]);
  const orgNames = _propUniqueStrings([
    ...(Array.isArray(o.orgNames) ? o.orgNames : []),
    ...(Array.isArray(p.orgNames) ? p.orgNames : []),
  ]);

  if (typeof window !== 'undefined' && window.ReelNodeSegmentPrompt && typeof window.ReelNodeSegmentPrompt.buildPropSheetPromptDetailed === 'function') {
    return window.ReelNodeSegmentPrompt.buildPropSheetPromptDetailed(p, {
      ...o,
      characterNames,
      aliases,
      placeNames,
      orgNames,
    });
  }

  const err = new Error('PROP_PROMPT_DELEGATE_MISSING: ReelNodeSegmentPrompt.buildPropSheetPromptDetailed is not loaded');
  err.code = 'PROP_PROMPT_DELEGATE_MISSING';
  throw err;
}

function buildPropSheetPrompt(node, opts = {}) {
  const d = (node && node.data) || {};
  const lc = d.lockChecklist || {};
  return buildPropSheetPromptDetailedClient({
    name: d.propName || d.name || (node && node.title) || '未命名道具',
    material: lc.material || d.material || '',
    color: lc.color || d.color || '',
    size: lc.size || d.size || '',
    wear: lc.wear || d.wear || '',
    description: d.lockNotes || d.description || '',
    background: opts.background || d.background || '',
    aliases: _propNormalizeAliases(d.aliases),
    orgNames: typeof d.orgNames === 'string'
      ? d.orgNames.split(/[,，、;；]/).map((s) => s.trim()).filter(Boolean)
      : (Array.isArray(d.orgNames) ? d.orgNames : []),
  }, opts);
}

function buildSceneSheetPrompt(node) {
  const title = (node && node.title) || '场景';
  const d = (node && node.data) || {};
  const lc = d.lockChecklist || {};
  const anchorsList = normalizeSceneAnchorsList(lc.anchors != null ? lc.anchors : d.anchors);
  const timeOfDay = String(lc.timeOfDay || d.timeOfDay || '').trim() || '待填';
  const lighting = String(lc.lighting || '').trim() || '待填';
  const layout = String(lc.layout || '').trim() || '待填';
  const colorTone = String(lc.colorTone || '').trim() || '待填';
  const lockNotes = String(d.lockNotes || '').trim() || '待填';
  const details = [
    '空间布局：' + layout,
    '时段（timeOfDay）：' + timeOfDay,
    '光源方向与时段阴影：' + lighting,
    '材质色板：' + colorTone,
    '补充说明：' + lockNotes,
  ].join('；');
  const anchorsLine = anchorsList.length > 0
    ? '一致性锚点物（' + anchorsList.length + ' 个）：' + anchorsList.join('、') + '（全镜头固定位置与造型）。'
    : '一致性锚点物：待填（请填写 3-5 个固定锚点物，全镜头固定位置与造型）。';
  return [
    '【单图场景设定表 / Location Bible】' + title,
    '场景类型：空镜无人（empty shot, strictly no people, no characters, no hands），wide master 全景建立镜头（single-image scene setting sheet, geometry & spatial depth locked）。',
    '场景锁定要素：' + details,
    anchorsLine,
    '机位高度焦段：眼平/微仰机位（eye-level / slight low angle），24mm-35mm wide lens，保留完整地平线与空间比例。',
    '反打方向说明：reverse-angle / counter-shot 切换至对立轴线时，锚点物左右镜像关系与主光源方向、时段（' + timeOfDay + '）阴影逻辑必须保持物理一致。',
    '输出规范：支持 ' + timeOfDay + ' 及昼夜时段光影变体推导；无字无水印（no text, no labels, no watermark）。',
  ].filter(Boolean).join('\n');
}

function getReferenceDescription(node) {
  if (!node) return '';
  if (!isReferenceNodeType(node.type)) {
    if (node.type === 'image') {
      const d = node.data || {};
      return String(d.prompt || node.title || '').trim();
    }
    return '';
  }
  const d = node.data || {};
  const lc = d.lockChecklist || {};
  if (node.type === 'character_card') {
    return [
      lc.appearance,
      lc.outfit,
      lc.hair,
      d.dubbingInstruction ? ('配音指令：' + d.dubbingInstruction) : '',
      d.voiceSampleUrl ? ('声音样本：' + (d.voiceSampleLabel || '已上传音频')) : '',
      d.lockNotes,
    ].filter(Boolean).join('；');
  }
  if (node.type === 'scene_card') {
    const aText = lc.anchors ? (Array.isArray(lc.anchors) ? lc.anchors.join('、') : lc.anchors) : '';
    return [
      lc.timeOfDay ? '时段：' + lc.timeOfDay : '',
      lc.layout,
      lc.lighting,
      lc.colorTone,
      aText ? '锚点物：' + aText : '',
      d.lockNotes,
    ].filter(Boolean).join('；');
  }
  if (node.type === 'prop_card') {
    return [
      lc.material ? '材质：' + lc.material : '',
      lc.color ? '颜色：' + lc.color : '',
      lc.size ? '尺寸：' + lc.size : '',
      lc.wear ? '磨损：' + lc.wear : '',
      d.lockNotes,
    ].filter(Boolean).join('；');
  }
  return d.lockNotes || node.title || '';
}

function getNodePromptText(node) {
  if (!node || !node.data) return '';
  const parts = [];
  if (node.data.prompt) parts.push(String(node.data.prompt));
  if (node.data.refinePrompt) parts.push(String(node.data.refinePrompt));
  if (node.data.storyPrompt) parts.push(String(node.data.storyPrompt));
  if (node.data.caption) parts.push(String(node.data.caption));
  if (Array.isArray(node.data.shots)) {
    node.data.shots.forEach((sh) => {
      if (sh && sh.imgPrompt) parts.push(String(sh.imgPrompt));
      if (sh && sh.vidPrompt) parts.push(String(sh.vidPrompt));
    });
  }
  return parts.join('\n');
}

function getReferenceMatchNames(node) {
  const names = [];
  const rawSlot = String((node && node.data && node.data.slotTag) || '').trim().replace(/^@+/, '');
  if (rawSlot) names.push(rawSlot);
  const title = String((node && node.title) || '').trim();
  if (title) {
    names.push(title);
    const shortTitle = title.split(/[·|\-（(]/)[0].trim();
    if (shortTitle && shortTitle !== title) names.push(shortTitle);
  }
  if (node && node.id) names.push(String(node.id));
  return Array.from(new Set(names.filter(Boolean)));
}

function getReferenceImageUrl(refNode, mediaMap) {
  if (!refNode) return '';
  const cacheObj = mediaMap && typeof mediaMap === 'object'
    ? mediaMap
    : (typeof mediaCache !== 'undefined' && mediaCache ? mediaCache : null);
  if (cacheObj && cacheObj[refNode.id] && cacheObj[refNode.id].imgUrl) {
    const safeCached = sanitizeImageUrl(cacheObj[refNode.id].imgUrl);
    if (safeCached) return safeCached;
  }
  if (refNode.data && refNode.data.imageUrl) {
    const safeDataImg = sanitizeImageUrl(refNode.data.imageUrl);
    if (safeDataImg) return safeDataImg;
  }
  if (refNode.type === 'character_card') return buildCharacterSheetSvgDataUri(refNode.title || '角色卡');
  if (refNode.type === 'scene_card') return buildSceneSheetSvgDataUri(refNode.title || '场景卡');
  if (refNode.type === 'prop_card') return buildPropSheetSvgDataUri(refNode.title || '道具卡');
  if (refNode.type === 'image') {
    if (refNode.data && refNode.data.generated && typeof generateDemoFrame === 'function') {
      return generateDemoFrame(refNode.data.seed || refNode.id, refNode.title || '图像节点', refNode.data.ratio || '16:9');
    }
    return '';
  }
  if (refNode.type === 'turnaround_4' && typeof generateDemoFrame === 'function') {
    return generateDemoFrame((refNode.data && refNode.data.seed) || refNode.id, refNode.title || '四视图', '16:9', '四视图');
  }
  if (refNode.type === 'anchor_grid' && typeof generateDemoFrame === 'function') {
    return generateDemoFrame((refNode.data && refNode.data.seed) || refNode.id, refNode.title || '锚点格', '16:9', '锚点格');
  }
  return '';
}

function resolveOrderedReferencesFromGraph(nodes, edges, targetNodeId, opts = {}) {
  const listNodes = Array.isArray(nodes) ? nodes : [];
  const listEdges = Array.isArray(edges) ? edges : [];
  const target = listNodes.find((n) => n && n.id === targetNodeId);
  if (!target) return [];
  const refNodes = listNodes.filter((n) => n && n.id !== targetNodeId && isOrderedRefSourceType(n.type));
  const promptText = getNodePromptText(target);
  const mediaMap = (opts && opts.mediaCache) || (typeof mediaCache !== 'undefined' && mediaCache ? mediaCache : null);
  const ordered = [];
  const byId = new Map();

  const appendRef = (refNode, source, edgeId = '') => {
    if (!refNode) return;
    if (byId.has(refNode.id)) {
      const ex = byId.get(refNode.id);
      if (ex.source !== source && ex.source !== 'mention+edge') {
        ex.source = 'mention+edge';
        ex.sourceLabel = getRefSourceDisplayLabel(ex.source);
      }
      if (edgeId) {
        if (!ex.edgeId) ex.edgeId = edgeId;
        if (!ex.edgeIds.includes(edgeId)) ex.edgeIds.push(edgeId);
      }
      return;
    }
    const idx = ordered.length + 1;
    const isCard = isReferenceNodeType(refNode.type);
    const shortLabel = getShortRefLabel(refNode);
    const kindLabel = refNode.type === 'image' ? '图像' : (DEFAULT_SLOT_TAGS[refNode.type] || '参考');
    const entry = {
      index: idx,
      tag: '[图' + idx + ']',
      nodeId: refNode.id,
      type: refNode.type,
      kindLabel,
      shortLabel,
      title: refNode.title || refNode.id,
      slot: isCard ? getReferenceSlotBadge(refNode) : ('@' + shortLabel),
      description: getReferenceDescription(refNode),
      imageUrl: getReferenceImageUrl(refNode, mediaMap),
      locked: isCard ? !(refNode.data && refNode.data.locked === false) : false,
      stale: Boolean(refNode.data && refNode.data.stale),
      voiceSampleUrl: refNode.type === 'character_card' ? sanitizeAudioUrl((refNode.data && (refNode.data.voiceSampleUrl || refNode.data.voice_audio_url)) || '') : '',
      voiceSampleLabel: refNode.type === 'character_card' ? String((refNode.data && refNode.data.voiceSampleLabel) || '') : '',
      voice_audio_url: refNode.type === 'character_card' ? sanitizeAudioUrl((refNode.data && (refNode.data.voice_audio_url || refNode.data.voiceSampleUrl)) || '') : '',
      voice_audio_name: refNode.type === 'character_card' ? String((refNode.data && refNode.data.voice_audio_name) || '') : '',
      voiceId: refNode.type === 'character_card' ? String((refNode.data && (refNode.data.voiceId || refNode.data.ttsVoiceId)) || '') : '',
      ttsVoiceId: refNode.type === 'character_card' ? String((refNode.data && (refNode.data.ttsVoiceId || refNode.data.voiceId)) || '') : '',
      voiceDescription: refNode.type === 'character_card' ? String((refNode.data && refNode.data.voiceDescription) || '') : '',
      voiceDescriptionLabel: refNode.type === 'character_card' ? String((refNode.data && refNode.data.voiceDescriptionLabel) || '') : '',
      dubbingInstruction: refNode.type === 'character_card' ? String((refNode.data && refNode.data.dubbingInstruction) || '') : '',
      edgeId: edgeId || '',
      edgeIds: edgeId ? [edgeId] : [],
      source,
      sourceLabel: getRefSourceDisplayLabel(source),
    };
    ordered.push(entry);
    byId.set(refNode.id, entry);
  };

  if (promptText) {
    const re = /@([^\s@，。、；：！？,.;:!?\(\)（）\[\]]+)/g;
    let m;
    while ((m = re.exec(promptText)) !== null) {
      const token = m[1].trim();
      if (!token) continue;
      const found = refNodes.find((rn) => getReferenceMatchNames(rn).includes(token));
      if (found) appendRef(found, 'mention', '');
    }
  }

  listEdges.forEach((e) => {
    if (!e || e.to !== targetNodeId) return;
    const src = listNodes.find((n) => n && n.id === e.from);
    if (!src || !isOrderedRefSourceType(src.type)) return;
    appendRef(src, 'edge', e.id || '');
  });

  return ordered;
}

function resolveOrderedReferencesForNode(targetNodeId) {
  return resolveOrderedReferencesFromGraph(state.nodes, state.edges, targetNodeId);
}

function assembleOrderedReferencePayloadForNode(targetNodeId) {
  const target = state.nodes.find((n) => n.id === targetNodeId);
  const references = resolveOrderedReferencesForNode(targetNodeId);
  const referenceImages = references.map((r) => r.imageUrl).filter(Boolean);
  const referenceListText = references
    .map((r) => r.tag + ' ' + r.kindLabel + ' ' + r.slot + (r.description ? '：' + r.description : ''))
    .join('\n');
  const basePrompt = getNodePromptText(target).trim();
  const promptWithRefs = referenceListText
    ? referenceListText + (basePrompt ? '\n\n' + basePrompt : '')
    : basePrompt;
  const referenceAudioUrls = [...new Set(references.map((r) => r.voice_audio_url).filter(Boolean))];
  const ttsVoiceIds = references.filter((r) => r.ttsVoiceId).map((r) => ({ nodeId: r.nodeId, title: r.title, voiceId: r.voiceId, ttsVoiceId: r.ttsVoiceId }));
  return { targetNodeId, references, referenceImages, referenceAudioUrls, ttsVoiceIds, referenceListText, promptWithRefs };
}


function createReferenceNodeData(type, overrides = {}) {
  const base = (() => {
    if (type === 'character_card') {
      return {
        slotTag: DEFAULT_SLOT_TAGS.character_card,
        locked: true,
        sheetLayout: 'horizontal_4view',
        views: ['正面', '四分之三', '侧面', '背面'],
        includeFaceCloseUpRow: true,
        background: 'neutral_gray',
        imageUrl: '',
        voiceSampleUrl: '',
        voiceSampleLabel: '',
        voiceDescription: '',
        voiceDescriptionLabel: '',
        waveformAnchor: '',
        reuseVoiceFrom: '',
        voice_audio_url: '',
        voice_audio_name: '',
        voiceId: '',
        ttsVoiceId: '',
        dubbingInstruction: '',
        passportId: '',
        seed: `char_${Date.now().toString(36)}`,
        lockChecklist: {
          appearance: '鹅蛋脸，冷峻眼神，左眉尾细小疤痕',
          outfit: '黑色透明雨衣，深灰机能高领内搭',
          hair: '齐耳利落短发，微湿碎发贴额',
        },
        lockNotes: '',
        stale: false,
      };
    }
    if (type === 'scene_card') {
      return {
        slotTag: DEFAULT_SLOT_TAGS.scene_card,
        locked: true,
        sheetLayout: 'single_scene_sheet',
        imageUrl: '',
        passportId: '',
        seed: `scene_${Date.now().toString(36)}`,
        lockChecklist: {
          layout: '',
          lighting: '',
          colorTone: '',
          timeOfDay: '',
          anchors: '',
        },
        lockNotes: '',
        stale: false,
      };
    }
    if (type === 'prop_card') {
      return {
        slotTag: DEFAULT_SLOT_TAGS.prop_card,
        locked: true,
        sheetLayout: 'prop_white_model',
        imageUrl: '',
        passportId: '',
        seed: `prop_${Date.now().toString(36)}`,
        orgNames: '',
        lockChecklist: {
          material: '',
          color: '',
          size: '',
          wear: '',
        },
        lockNotes: '',
        stale: false,
      };
    }
    if (type === 'turnaround_4') {
      return {
        slotTag: DEFAULT_SLOT_TAGS.turnaround_4,
        locked: true,
        preset: 'turnaround4',
        seed: `turn_${Date.now().toString(36)}`,
        imageUrl: '',
        angles: ORBIT_PRESETS.turnaround4.map((a) => ({ ...a })),
        stale: false,
      };
    }
    if (type === 'anchor_grid') {
      const def = ANCHOR_GRID_PRESETS.character_turnaround;
      return {
        slotTag: DEFAULT_SLOT_TAGS.anchor_grid,
        locked: true,
        preset: def.id,
        seed: `anchor_${Date.now().toString(36)}`,
        imageUrl: '',
        panels: def.panels.map((p) => ({ ...p })),
        stale: false,
      };
    }
    return {};
  })();
  return Object.assign({}, base, overrides);
}

function getReferenceSlotBadge(node) {
  if (!node || !isReferenceNodeType(node.type)) return '';
  const raw = String((node.data && node.data.slotTag) || '').trim().replace(/^@+/, '');
  return `@${raw || DEFAULT_SLOT_TAGS[node.type] || '参考'}`;
}

function collectReferenceSlotsForNode(targetNodeId) {
  const seen = new Set();
  const out = [];
  state.edges.forEach((e) => {
    if (e.to !== targetNodeId) return;
    const src = state.nodes.find((n) => n.id === e.from);
    if (!src || !isReferenceNodeType(src.type) || seen.has(src.id)) return;
    seen.add(src.id);
    out.push({
      edgeId: e.id,
      nodeId: src.id,
      type: src.type,
      title: src.title,
      slot: getReferenceSlotBadge(src),
      locked: !(src.data && src.data.locked === false),
    });
  });
  return out;
}

function propagateStaleFromReference(sourceNodeId, reason = 'reference_updated') {
  const srcNode = state.nodes.find((n) => n.id === sourceNodeId);
  if (!srcNode) return { staleNodeIds: [], updatedCount: 0 };

  const adj = new Map();
  state.edges.forEach((e) => {
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from).push(e.to);
  });

  const visited = new Set([sourceNodeId]);
  const queue = [...(adj.get(sourceNodeId) || [])];
  const staleNodeIds = [];
  const nowIso = new Date().toISOString();

  while (queue.length > 0) {
    const currId = queue.shift();
    if (visited.has(currId)) continue;
    visited.add(currId);
    const curr = state.nodes.find((n) => n.id === currId);
    if (!curr) continue;
    if (!curr.data || typeof curr.data !== 'object') curr.data = {};
    if (curr.type !== 'group') {
      curr.data.stale = true;
      curr.data.staleReason = reason;
      curr.data.staleAt = nowIso;
      const by = Array.isArray(curr.data.staleBy) ? curr.data.staleBy.slice() : [];
      if (!by.includes(sourceNodeId)) by.push(sourceNodeId);
      curr.data.staleBy = by;
      curr.data.needsRegeneration = true;
      curr.data.autoRegenerate = false;
      staleNodeIds.push(curr.id);
    }
    (adj.get(currId) || []).forEach((nxt) => { if (!visited.has(nxt)) queue.push(nxt); });
  }

  saveLocal();
  if (staleNodeIds.length > 0) {
    logActivity(`参考节点「${srcNode.title}」已更新，已将 ${staleNodeIds.length} 个下游分镜/画面节点标记为 STALE`, 'warn');
  }
  return { staleNodeIds, updatedCount: staleNodeIds.length };
}

function clearNodeStaleFlag(nodeId) {
  const n = state.nodes.find((x) => x.id === nodeId);
  if (!n || !n.data) return;
  n.data.stale = false;
  delete n.data.staleReason;
  delete n.data.staleAt;
  delete n.data.staleVia;
  n.data.needsRegeneration = false;
  n.data.staleBy = [];
  saveLocal();
  renderAll();
  toast(`已清除「${n.title}」STALE 标记`);
}

function buildReferenceMetaForSave() {
  const referenceNodes = state.nodes
    .filter((n) => isReferenceNodeType(n.type))
    .map((n) => ({
      id: n.id,
      type: n.type,
      title: n.title,
      slot: getReferenceSlotBadge(n),
      locked: !(n.data && n.data.locked === false),
      preset: (n.data && n.data.preset) || '',
      lockChecklist: (n.data && n.data.lockChecklist) || null,
      lockNotes: (n.data && n.data.lockNotes) || '',
      passportId: (n.data && n.data.passportId) || '',
      stale: Boolean(n.data && n.data.stale),
    }));
  const referenceLinks = [];
  const staleNodes = [];
  state.nodes.forEach((n) => {
    const slots = collectReferenceSlotsForNode(n.id);
    const orderedPayload = assembleOrderedReferencePayloadForNode(n.id);
    if (slots.length > 0 || orderedPayload.references.length > 0) {
      referenceLinks.push({ targetNodeId: n.id, slots, orderedReferences: orderedPayload.references, referenceImages: orderedPayload.referenceImages, referenceListText: orderedPayload.referenceListText });
    }
    if (n.data && n.data.stale) {
      staleNodes.push({
        nodeId: n.id,
        reason: n.data.staleReason || 'reference_updated',
        staleBy: Array.isArray(n.data.staleBy) ? n.data.staleBy : [],
      });
    }
  });
  return { referenceNodes, referenceLinks, staleNodes };
}

function markReferenceUpdated(node, reason = 'reference_updated', rerender = false) {
  const res = propagateStaleFromReference(node.id, reason);
  if (rerender || res.updatedCount > 0) {
    if (typeof updateNodePatch === 'function') {
      const ids = [node.id, ...(res.staleNodeIds || [])];
      let missed = false;
      ids.forEach((nid) => {
        if (!updateNodePatch(nid)) missed = true;
      });
      if (missed) {
        if (typeof rerenderSingleNode === 'function') rerenderSingleNode(node.id);
        else renderNodes({ external: true, reason: 'stale' });
      }
    } else {
      renderNodes();
    }
    renderInspector();
  }
}

function connectRefToTarget(refNode) {
  const target = state.nodes.find((n) => n.id !== refNode.id && (n.type === 'script' || n.type === 'image' || n.type === 'video'));
  if (!target) { toast('画布上暂无分镜/图像/视频节点'); return; }
  if (state.edges.some((e) => e.from === refNode.id && e.to === target.id)) {
    toast(`已连接到「${target.title}」`);
    return;
  }
  connectNodes(refNode.id, target.id);
  if (typeof rerenderSingleNode === 'function') {
    if (!rerenderSingleNode(target.id)) renderNodes();
  } else {
    renderNodes();
  }
  renderInspector();
}

function attachRefImageHandlers(box, node) {
  const fileInp = box.querySelector('input[type=file]');
  if (!fileInp) return;
  box.addEventListener('click', () => fileInp.click());
  box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('dragover'); });
  box.addEventListener('dragleave', () => box.classList.remove('dragover'));
  box.addEventListener('drop', (e) => {
    e.preventDefault();
    box.classList.remove('dragover');
    const f = e.dataTransfer.files[0];
    if (f && f.type.startsWith('image/')) {
      loadLocalImage(node, f);
      markReferenceUpdated(node, `${node.type}_image_updated`, true);
    }
  });
  fileInp.addEventListener('change', () => {
    if (fileInp.files[0]) {
      loadLocalImage(node, fileInp.files[0]);
      markReferenceUpdated(node, `${node.type}_image_updated`, true);
    }
  });
}

function buildCharacterCardBody(body, node) {
  if (!node.data.lockChecklist) node.data.lockChecklist = { appearance: '', outfit: '', hair: '' };
  const lc = node.data.lockChecklist;
  const locked = node.data.locked !== false;
  const slot = getReferenceSlotBadge(node);
  const rawCachedImg = (mediaCache[node.id] && mediaCache[node.id].imgUrl)
    || node.data.imageUrl
    || '';
  const cachedImg = sanitizeImageUrl(rawCachedImg) || buildCharacterSheetSvgDataUri(node.title);
  const safeVoiceUrl = sanitizeAudioUrl(node.data.voiceSampleUrl || '');

  body.innerHTML = `
    <div class="media-box r-16-9 ref-card-preview ref-sheet-4view" title="单图4视图角色设定表（正面/四分之三/侧面/背面，点击或拖拽替换）">
      <img src="${escapeAttr(cachedImg)}" alt="${escapeAttr(node.title)}">
      <span class="media-overlay-tag">${escapeHtml(slot)} · 单图4视图</span>
      <input type="file" accept="image/*" style="display:none">
    </div>
    <div class="ref-sheet-caption">单图4视图：正面 / 四分之三 / 侧面 / 背面（等高·同基线·灰底）</div>
    <div class="ref-lock-row">
      <label class="ref-lock-toggle">
        <input type="checkbox" data-k="locked" ${locked ? 'checked' : ''}>
        <span>${locked ? '🔒 角色特征已锁定' : '🔓 未锁定'}</span>
      </label>
      <span class="ref-slot-tag">${escapeHtml(slot)}</span>
    </div>
    <div class="ref-field">
      <div class="field-label">外观 / 五官</div>
      <input class="input nodrag nowheel" data-lc="appearance" data-field-key="lc:appearance" value="${escapeAttr(lc.appearance || '')}" placeholder="脸型、瞳色、特征疤痕...">
    </div>
    <div class="ref-field">
      <div class="field-label">服装 / 配色</div>
      <input class="input nodrag nowheel" data-lc="outfit" data-field-key="lc:outfit" value="${escapeAttr(lc.outfit || '')}" placeholder="外套、内搭、主色调...">
    </div>
    <div class="ref-field">
      <div class="field-label">发型</div>
      <input class="input nodrag nowheel" data-lc="hair" data-field-key="lc:hair" value="${escapeAttr(lc.hair || '')}" placeholder="发色、长度、刘海...">
    </div>
    <div class="ref-voice-box">
      <div class="field-label" style="margin:0;">
        <span>声音样本</span>
        <span class="voice-state-badge ${safeVoiceUrl ? 'has-audio' : 'no-audio'}">${safeVoiceUrl ? '● 有音频' : '○ 无音频'}</span>
      </div>
      ${safeVoiceUrl ? `<div class="voice-preview-row"><audio controls preload="none" src="${escapeAttr(safeVoiceUrl)}"></audio></div>` : ''}
      <input class="input nodrag nowheel" data-voice="dubbingInstruction" data-field-key="dubbingInstruction" value="${escapeAttr(node.data.dubbingInstruction || '')}" placeholder="配音指令 / 声线说明（留空表示待填）">
    </div>
    <div class="row">
      <button class="btn btn-sm" data-act="link-shot">连至分镜节点</button>
      <button class="btn btn-sm" data-act="save-lib">存入角色库</button>
    </div>
  `;
  attachRefImageHandlers(body.querySelector('.media-box'), node);
  body.querySelector('[data-k=locked]').addEventListener('change', (e) => {
    node.data.locked = e.target.checked;
    markReferenceUpdated(node, 'character_lock_toggled', true);
  });
  body.querySelectorAll('[data-lc]').forEach((inp) => {
    inp.addEventListener('change', () => {
      node.data.lockChecklist[inp.dataset.lc] = inp.value;
      markReferenceUpdated(node, `character_${inp.dataset.lc}_changed`, false);
    });
  });
  const dubInp = body.querySelector('[data-voice="dubbingInstruction"]');
  if (dubInp) {
    dubInp.addEventListener('change', () => {
      node.data.dubbingInstruction = dubInp.value.trim();
      markReferenceUpdated(node, 'character_dubbing_changed', true);
    });
  }
  body.querySelector('[data-act=link-shot]').addEventListener('click', () => connectRefToTarget(node));
  const saveLibBtn = body.querySelector('[data-act=save-lib]');
  if (saveLibBtn) saveLibBtn.addEventListener('click', () => {
    if (typeof saveCanvasNodeToAssetLibrary === 'function') saveCanvasNodeToAssetLibrary(node.id);
  });
}

function buildSceneCardBody(body, node) {
  if (!node.data.lockChecklist) node.data.lockChecklist = { layout: '', lighting: '', colorTone: '', timeOfDay: '', anchors: '' };
  const lc = node.data.lockChecklist;
  const locked = node.data.locked !== false;
  const slot = getReferenceSlotBadge(node);
  const rawCachedImg = (mediaCache[node.id] && mediaCache[node.id].imgUrl)
    || node.data.imageUrl
    || '';
  const cachedImg = sanitizeImageUrl(rawCachedImg) || buildSceneSheetSvgDataUri(node.title);

  body.innerHTML = `
    <div class="media-box r-16-9 ref-card-preview ref-sheet-scene" title="单图场景设定表（点击或拖拽替换）">
      <img src="${escapeAttr(cachedImg)}" alt="${escapeAttr(node.title)}">
      <span class="media-overlay-tag">${escapeHtml(slot)} · 单图场景表</span>
      <input type="file" accept="image/*" style="display:none">
    </div>
    <div class="ref-lock-row">
      <label class="ref-lock-toggle">
        <input type="checkbox" data-k="locked" ${locked ? 'checked' : ''}>
        <span>${locked ? '🔒 场景要素已锁定' : '🔓 未锁定'}</span>
      </label>
      <span class="ref-slot-tag scene">${escapeHtml(slot)}</span>
    </div>
    <div class="ref-field">
      <div class="field-label">空间布局</div>
      <input class="input nodrag nowheel" data-lc="layout" data-field-key="lc:layout" value="${escapeAttr(lc.layout || '')}" placeholder="景深、建筑结构、门窗位置...">
    </div>
    <div class="ref-field">
      <div class="field-label">光影方向</div>
      <input class="input nodrag nowheel" data-lc="lighting" data-field-key="lc:lighting" value="${escapeAttr(lc.lighting || '')}" placeholder="主光方向、时段、反射...">
    </div>
    <div class="ref-field">
      <div class="field-label">材质色板 / 色调</div>
      <input class="input nodrag nowheel" data-lc="colorTone" data-field-key="lc:colorTone" value="${escapeAttr(lc.colorTone || '')}" placeholder="材质与主辅色板...">
    </div>
    <div class="ref-field">
      <div class="field-label">时段 (timeOfDay)</div>
      <input class="input nodrag nowheel" data-lc="timeOfDay" data-field-key="lc:timeOfDay" value="${escapeAttr(lc.timeOfDay || '')}" placeholder="雨夜 / 黄昏 / 清晨 / 正午...">
    </div>
    <div class="ref-field">
      <div class="field-label">锚点物 (3-5个)</div>
      <input class="input nodrag nowheel" data-lc="anchors" data-field-key="lc:anchors" value="${escapeAttr(Array.isArray(lc.anchors) ? lc.anchors.join('、') : (lc.anchors || ''))}" placeholder="铁楼梯、灯牌墙、井盖、卷帘门...">
    </div>
    <div class="row">
      <button class="btn btn-sm" data-act="link-shot">连至分镜节点</button>
    </div>
  `;
  attachRefImageHandlers(body.querySelector('.media-box'), node);
  body.querySelector('[data-k=locked]').addEventListener('change', (e) => {
    node.data.locked = e.target.checked;
    markReferenceUpdated(node, 'scene_lock_toggled', true);
  });
  body.querySelectorAll('[data-lc]').forEach((inp) => {
    inp.addEventListener('change', () => {
      node.data.lockChecklist[inp.dataset.lc] = inp.value;
      markReferenceUpdated(node, `scene_${inp.dataset.lc}_changed`, false);
    });
  });
  body.querySelector('[data-act=link-shot]').addEventListener('click', () => connectRefToTarget(node));
}

function buildPropCardBody(body, node) {
  if (!node.data.lockChecklist) node.data.lockChecklist = { material: '', color: '', size: '', wear: '' };
  const lc = node.data.lockChecklist;
  const locked = node.data.locked !== false;
  const slot = getReferenceSlotBadge(node);
  const rawCachedImg = (typeof mediaCache !== 'undefined' && mediaCache[node.id] && mediaCache[node.id].imgUrl)
    || node.data.imageUrl
    || '';
  const cachedImg = sanitizeImageUrl(rawCachedImg) || buildPropSheetSvgDataUri(node.title);
  const compiled = buildPropSheetPrompt(node);
  const warnHtml = compiled.warnings.length
    ? `<div class="warn-banner" data-prop-strip-warn="${compiled.warnings.length}" style="font-size:9.5px;margin-top:4px;">⚠ ${escapeHtml(compiled.warnings.map((w) => w.message).join('；'))}</div>`
    : '';

  body.innerHTML = `
    <div class="media-box r-16-9 ref-card-preview" title="道具白模设定图（点击或拖拽替换）">
      <img src="${escapeAttr(cachedImg)}" alt="${escapeAttr(node.title)}">
      <span class="media-overlay-tag">${escapeHtml(slot)} · 道具白模图</span>
      <input type="file" accept="image/*" style="display:none">
    </div>
    <div class="ref-lock-row">
      <label class="ref-lock-toggle">
        <input type="checkbox" data-k="locked" ${locked ? 'checked' : ''}>
        <span>${locked ? '🔒 道具特征已锁定' : '🔓 未锁定'}</span>
      </label>
      <span class="ref-slot-tag prop">${escapeHtml(slot)}</span>
    </div>
    <div class="ref-field">
      <div class="field-label">材质</div>
      <input class="input nodrag nowheel" data-lc="material" data-field-key="lc:material" value="${escapeAttr(lc.material || '')}" placeholder="拉丝金属 / 旧皮革 / 透明亚克力...">
    </div>
    <div class="ref-field">
      <div class="field-label">颜色</div>
      <input class="input nodrag nowheel" data-lc="color" data-field-key="lc:color" value="${escapeAttr(lc.color || '')}" placeholder="主辅色与表面光泽...">
    </div>
    <div class="ref-field">
      <div class="field-label">尺寸 / 比例</div>
      <input class="input nodrag nowheel" data-lc="size" data-field-key="lc:size" value="${escapeAttr(lc.size || '')}" placeholder="约 12×8×3cm（手掌大小）...">
    </div>
    <div class="ref-field">
      <div class="field-label">磨损 / 状态</div>
      <input class="input nodrag nowheel" data-lc="wear" data-field-key="lc:wear" value="${escapeAttr(lc.wear || '')}" placeholder="边缘轻微划痕、全新...">
    </div>
    <div class="ref-field">
      <div class="field-label">补充特征（自动剥离角色/场景名）</div>
      <input class="input nodrag nowheel" data-k="lockNotes" data-field-key="lockNotes" value="${escapeAttr(node.data.lockNotes || '')}" placeholder="刻纹、发光点等...">
    </div>
    ${warnHtml}
    <div class="row" style="margin-top:4px;">
      <button class="btn btn-sm" data-act="copy-prop-prompt">复制白模提示词</button>
      <button class="btn btn-sm" data-act="link-shot">连至分镜节点</button>
    </div>
  `;
  attachRefImageHandlers(body.querySelector('.media-box'), node);
  body.querySelector('[data-k=locked]').addEventListener('change', (e) => {
    node.data.locked = e.target.checked;
    markReferenceUpdated(node, 'prop_lock_toggled', true);
  });
  const debouncedSaveTimers = new Map();
  const schedulePropSave = (key, applyFn, reason) => {
    if (debouncedSaveTimers.has(key)) clearTimeout(debouncedSaveTimers.get(key));
    const timer = setTimeout(() => {
      debouncedSaveTimers.delete(key);
      applyFn();
      markReferenceUpdated(node, reason, true);
    }, 250);
    debouncedSaveTimers.set(key, timer);
  };
  const flushPropSave = (key, applyFn, reason) => {
    if (debouncedSaveTimers.has(key)) {
      clearTimeout(debouncedSaveTimers.get(key));
      debouncedSaveTimers.delete(key);
    }
    applyFn();
    markReferenceUpdated(node, reason, true);
  };
  body.querySelectorAll('[data-lc]').forEach((inp) => {
    const k = inp.dataset.lc;
    const applyVal = () => { node.data.lockChecklist[k] = inp.value; };
    inp.addEventListener('input', () => {
      schedulePropSave(`lc:${k}`, applyVal, `prop_${k}_changed`);
    });
    inp.addEventListener('change', () => {
      flushPropSave(`lc:${k}`, applyVal, `prop_${k}_changed`);
    });
  });
  const notesInp = body.querySelector('[data-k=lockNotes]');
  if (notesInp) {
    const applyNotes = () => { node.data.lockNotes = notesInp.value; };
    notesInp.addEventListener('input', () => {
      schedulePropSave('lockNotes', applyNotes, 'prop_notes_changed');
    });
    notesInp.addEventListener('change', () => {
      flushPropSave('lockNotes', applyNotes, 'prop_notes_changed');
    });
  }
  const copyBtn = body.querySelector('[data-act="copy-prop-prompt"]');
  if (copyBtn) {
    copyBtn.addEventListener('click', () => {
      const latest = buildPropSheetPrompt(node);
      if (typeof window !== 'undefined') window.__lastCopiedSheetPrompt = latest.prompt;
      if (typeof copyText === 'function') copyText(latest.prompt);
      toast(latest.warnings.length
        ? `已复制道具白模提示词（已自动剥离 ${latest.warnings.length} 处专有名词）`
        : '已复制道具白模提示词');
    });
  }
  body.querySelector('[data-act=link-shot]').addEventListener('click', () => connectRefToTarget(node));
}

function buildTurnaround4Body(body, node) {
  const presetKey = ORBIT_PRESETS[node.data.preset] ? node.data.preset : 'turnaround4';
  const angles = ORBIT_PRESETS[presetKey];
  const locked = node.data.locked !== false;
  const slot = getReferenceSlotBadge(node);
  const cols = presetKey === 'turnaround4' ? 2 : (presetKey === 'orbit8' ? 4 : 4);

  body.innerHTML = `
    <div class="ref-lock-row">
      <label class="ref-lock-toggle">
        <input type="checkbox" data-k="locked" ${locked ? 'checked' : ''}>
        <span>${locked ? '🔒 视角矩阵锁定' : '🔓 未锁定'}</span>
      </label>
      <span class="ref-slot-tag turnaround">${escapeHtml(slot)}</span>
    </div>
    <select class="select" data-k="preset">
      <option value="turnaround4" ${presetKey === 'turnaround4' ? 'selected' : ''}>四视图 turnaround4 (0°/90°/180°/270°)</option>
      <option value="orbit8" ${presetKey === 'orbit8' ? 'selected' : ''}>8向环绕 orbit8 (45°步进)</option>
      <option value="cinematic12" ${presetKey === 'cinematic12' ? 'selected' : ''}>12机位 cinematic12</option>
    </select>
    <div class="turnaround-grid" style="grid-template-columns:repeat(${cols}, 1fr);">
      ${angles.map((a) => {
        const frame = sanitizeImageUrl(generateDemoFrame(`${node.data.seed || node.id}_${a.id}`, a.label, '1:1'));
        return `<div class="turnaround-cell" title="${escapeAttr(a.label)}">${frame ? `<img src="${escapeAttr(frame)}" alt="${escapeAttr(a.label)}">` : ''}<span>${escapeHtml(a.label)}</span></div>`;
      }).join('')}
    </div>
    <div class="row">
      <button class="btn btn-sm" data-act="link-shot">连至分镜节点</button>
    </div>
  `;
  body.querySelector('[data-k=locked]').addEventListener('change', (e) => {
    node.data.locked = e.target.checked;
    markReferenceUpdated(node, 'turnaround_lock_toggled', true);
  });
  body.querySelector('[data-k=preset]').addEventListener('change', (e) => {
    node.data.preset = e.target.value;
    node.data.angles = (ORBIT_PRESETS[e.target.value] || ORBIT_PRESETS.turnaround4).map((a) => ({ ...a }));
    markReferenceUpdated(node, `turnaround_preset_${e.target.value}`, true);
    toast(`已切换至 ${e.target.value} 预设`);
  });
  body.querySelector('[data-act=link-shot]').addEventListener('click', () => connectRefToTarget(node));
}

function buildAnchorGridBody(body, node) {
  const presetKey = ANCHOR_GRID_PRESETS[node.data.preset] ? node.data.preset : 'character_turnaround';
  const preset = ANCHOR_GRID_PRESETS[presetKey];
  const locked = node.data.locked !== false;
  const slot = getReferenceSlotBadge(node);

  body.innerHTML = `
    <div class="ref-lock-row">
      <label class="ref-lock-toggle">
        <input type="checkbox" data-k="locked" ${locked ? 'checked' : ''}>
        <span>${locked ? '🔒 锚点表已锁定' : '🔓 未锁定'}</span>
      </label>
      <span class="ref-slot-tag anchor">${escapeHtml(slot)}</span>
    </div>
    <select class="select" data-k="preset">
      <option value="character_turnaround" ${presetKey === 'character_turnaround' ? 'selected' : ''}>角色三视图/4格 (character_turnaround)</option>
      <option value="scene_9_grid" ${presetKey === 'scene_9_grid' ? 'selected' : ''}>场景9宫格 (scene_9_grid)</option>
    </select>
    <div class="anchor-grid-9" style="grid-template-columns:repeat(${preset.cols}, 1fr);">
      ${preset.panels.map((p) => {
        const frame = sanitizeImageUrl(generateDemoFrame(`${node.data.seed || node.id}_${p.id}`, p.label, '16:9'));
        return `<div class="anchor-cell" title="${escapeAttr(p.label)}">${frame ? `<img src="${escapeAttr(frame)}" alt="${escapeAttr(p.label)}">` : ''}<span>${escapeHtml(p.label)}</span></div>`;
      }).join('')}
    </div>
    <div class="row">
      <button class="btn btn-sm" data-act="link-shot">连至分镜节点</button>
    </div>
  `;
  body.querySelector('[data-k=locked]').addEventListener('change', (e) => {
    node.data.locked = e.target.checked;
    markReferenceUpdated(node, 'anchor_lock_toggled', true);
  });
  body.querySelector('[data-k=preset]').addEventListener('change', (e) => {
    const p = ANCHOR_GRID_PRESETS[e.target.value] || ANCHOR_GRID_PRESETS.character_turnaround;
    node.data.preset = p.id;
    node.data.panels = p.panels.map((x) => ({ ...x }));
    markReferenceUpdated(node, `anchor_preset_${p.id}`, true);
    toast(`已切换至 ${p.label}`);
  });
  body.querySelector('[data-act=link-shot]').addEventListener('click', () => connectRefToTarget(node));
}

function renderReferenceInspectorSection(body, sel) {
  if (!sel) return;
  const card = document.createElement('div');
  card.className = 'insp-card';
  card.style.borderColor = 'rgba(56,189,248,0.45)';

  if (isReferenceNodeType(sel.type)) {
    const locked = sel.data.locked !== false;
    const slotTag = String(sel.data.slotTag || DEFAULT_SLOT_TAGS[sel.type] || '参考').replace(/^@+/, '');
    const downstream = state.edges
      .filter((e) => e.from === sel.id)
      .map((e) => state.nodes.find((n) => n.id === e.to))
      .filter(Boolean);

    let extraFields = '';
    if (sel.type === 'character_card') {
      const lc = sel.data.lockChecklist || {};
      const safeInspVoiceUrl = sanitizeAudioUrl(sel.data.voiceSampleUrl || '');
      extraFields = `
        <div class="field-label">外观锁定</div>
        <input class="input" data-insp-lc="appearance" value="${escapeAttr(lc.appearance || '')}">
        <div class="field-label">服装锁定</div>
        <input class="input" data-insp-lc="outfit" value="${escapeAttr(lc.outfit || '')}">
        <div class="field-label">发型锁定</div>
        <input class="input" data-insp-lc="hair" value="${escapeAttr(lc.hair || '')}">
        <div class="field-label" style="margin-top:6px;">
          <span>声音样本</span>
          <span class="voice-state-badge ${safeInspVoiceUrl ? 'has-audio' : 'no-audio'}">${safeInspVoiceUrl ? '● 有音频' : '○ 无音频'}</span>
        </div>
        <input class="input" id="inspVoiceSampleUrl" value="${escapeAttr(safeInspVoiceUrl)}" placeholder="音频 URL（https://... 或本地 data:audio/...）">
        <div class="field-label">声音样本标签</div>
        <input class="input" id="inspVoiceSampleLabel" value="${escapeAttr(sel.data.voiceSampleLabel || '')}" placeholder="例如：林默-冷峻低音-5s">
        ${safeInspVoiceUrl ? `<div class="voice-preview-row"><audio controls preload="none" data-character-voice src="${escapeAttr(safeInspVoiceUrl)}"></audio></div>` : ''}
        <div class="field-label">参考音频（mp3/wav/m4a/aac，≤20MB）</div>
        <input type="file" class="input" id="inspVoiceRefFile" accept=".mp3,.wav,.m4a,.aac,audio/mpeg,audio/wav,audio/mp4,audio/aac">
        ${sel.data.voice_audio_name ? `<div class="field-label">${escapeHtml(sel.data.voice_audio_name)} <button type="button" id="inspVoiceRefRemove">移除参考音频</button></div>` : ''}
        <div class="field-label">TTS 音频 ID（voiceId）</div>
        <input class="input" id="inspTtsVoiceId" value="${escapeAttr(sel.data.ttsVoiceId || sel.data.voiceId || '')}" placeholder="例如：tts_voice_001">
        <div class="field-label">图底音色速览标签（≤8 词英文，唯一入图文字）</div>
        <input class="input" id="inspVoiceDescLabel" value="${escapeAttr(sel.data.voiceDescriptionLabel || '')}" placeholder="calm young female, clear northern accent">
        <div class="field-label">完整 Voice Description（2–4 句英文，不进图）</div>
        <textarea class="textarea" id="inspVoiceDesc" rows="3" placeholder="A calm young female voice with a clear northern accent. She speaks at a measured pace with restrained emotion.">${escapeHtml(sel.data.voiceDescription || '')}</textarea>
        <div class="field-label">声纹波形锚 / 换装沿用首套角色 ID</div>
        <input class="input" id="inspWaveformAnchor" value="${escapeAttr(sel.data.waveformAnchor || '')}" placeholder="waveform-anchor-id">
        <input class="input" id="inspReuseVoiceFrom" value="${escapeAttr(sel.data.reuseVoiceFrom || '')}" placeholder="换装造型填首套角色 ID，留空=首套">
        <div class="field-label">配音指令 / 声线说明</div>
        <textarea class="textarea" id="inspDubbingInstruction" rows="2" placeholder="语速、情绪、停顿、口音说明...">${escapeHtml(sel.data.dubbingInstruction || '')}</textarea>
      `;
    } else if (sel.type === 'scene_card') {
      const lc = sel.data.lockChecklist || {};
      extraFields = `
        <div class="field-label">空间布局</div>
        <input class="input" data-insp-lc="layout" value="${escapeAttr(lc.layout || '')}">
        <div class="field-label">光影方向</div>
        <input class="input" data-insp-lc="lighting" value="${escapeAttr(lc.lighting || '')}">
        <div class="field-label">材质色板 / 色调</div>
        <input class="input" data-insp-lc="colorTone" value="${escapeAttr(lc.colorTone || '')}">
        <div class="field-label">时段 (timeOfDay)</div>
        <input class="input" data-insp-lc="timeOfDay" value="${escapeAttr(lc.timeOfDay || '')}" placeholder="雨夜 / 黄昏 / 清晨 / 正午">
        <div class="field-label">锚点物 (3-5个)</div>
        <input class="input" data-insp-lc="anchors" value="${escapeAttr(Array.isArray(lc.anchors) ? lc.anchors.join('、') : (lc.anchors || ''))}" placeholder="用顿号或逗号分隔 3-5 个锚点物">
      `;
    } else if (sel.type === 'prop_card') {
      const lc = sel.data.lockChecklist || {};
      const propCompiled = buildPropSheetPrompt(sel);
      extraFields = `
        <div class="field-label">材质</div>
        <input class="input nodrag nowheel" data-insp-lc="material" data-field-key="lc:material" value="${escapeAttr(lc.material || '')}">
        <div class="field-label">颜色</div>
        <input class="input nodrag nowheel" data-insp-lc="color" data-field-key="lc:color" value="${escapeAttr(lc.color || '')}">
        <div class="field-label">尺寸 / 比例</div>
        <input class="input nodrag nowheel" data-insp-lc="size" data-field-key="lc:size" value="${escapeAttr(lc.size || '')}">
        <div class="field-label">磨损 / 状态</div>
        <input class="input nodrag nowheel" data-insp-lc="wear" data-field-key="lc:wear" value="${escapeAttr(lc.wear || '')}">
        <div class="field-label">额外剥离组织名（逗号分隔）</div>
        <input class="input nodrag nowheel" id="inspPropOrgNames" data-field-key="orgNames" value="${escapeAttr(Array.isArray(sel.data.orgNames) ? sel.data.orgNames.join('、') : (sel.data.orgNames || ''))}">
        ${propCompiled.warnings.length ? `<div class="warn-banner">⚠ ${escapeHtml(propCompiled.warnings.map((w) => w.message).join('；'))}</div>` : ''}
        <div class="field-label">白模提示词预览</div>
        <pre style="font-size:9.5px;white-space:pre-wrap;color:var(--text-secondary);background:rgba(15,23,42,0.55);padding:6px;border-radius:5px;">${escapeHtml(propCompiled.prompt)}</pre>
      `;
    } else if (sel.type === 'turnaround_4') {
      const pk = sel.data.preset || 'turnaround4';
      extraFields = `
        <div class="field-label">环绕视角预设</div>
        <select class="select" data-insp-preset="1">
          <option value="turnaround4" ${pk === 'turnaround4' ? 'selected' : ''}>turnaround4 (4视角)</option>
          <option value="orbit8" ${pk === 'orbit8' ? 'selected' : ''}>orbit8 (8视角)</option>
          <option value="cinematic12" ${pk === 'cinematic12' ? 'selected' : ''}>cinematic12 (12视角)</option>
        </select>
      `;
    } else if (sel.type === 'anchor_grid') {
      const pk = sel.data.preset || 'character_turnaround';
      extraFields = `
        <div class="field-label">锚点网格预设</div>
        <select class="select" data-insp-anchor="1">
          <option value="character_turnaround" ${pk === 'character_turnaround' ? 'selected' : ''}>character_turnaround (4格)</option>
          <option value="scene_9_grid" ${pk === 'scene_9_grid' ? 'selected' : ''}>scene_9_grid (9宫格)</option>
        </select>
      `;
    }

    card.innerHTML = `
      <div class="insp-title"><span>一致性引用锁定</span><span class="ref-slot-tag">@${escapeHtml(slotTag)}</span></div>
      <div class="ref-lock-row">
        <label class="ref-lock-toggle">
          <input type="checkbox" id="inspRefLock" ${locked ? 'checked' : ''}>
          <span>${locked ? '已锁定（修改将传播 STALE）' : '未锁定'}</span>
        </label>
      </div>
      <div class="field-label">@引用槽位标签</div>
      <input class="input" id="inspSlotTag" value="${escapeAttr(slotTag)}" placeholder="例如：角色 / 主角A / 场景">
      ${extraFields}
      <div class="field-label">已引用下游节点 (${downstream.length})</div>
      <div style="font-size:10.5px;color:var(--text-secondary);">
        ${downstream.length ? downstream.map((d) => `${escapeHtml(d.title)}${d.data && d.data.stale ? ' <span class="stale-badge">STALE</span>' : ''}`).join('<br>') : '尚未连接到分镜/图像/视频节点'}
      </div>
      <div class="row" style="margin-top:4px;">
        <button class="btn btn-sm btn-primary" id="inspMarkStale">传播 STALE</button>
        <button class="btn btn-sm" id="inspCopySheetPrompt">复制设定表提示词</button>
        <button class="btn btn-sm" id="inspSyncBackend">同步后端</button>
      </div>
    `;
    body.prepend(card);

    card.querySelector('#inspRefLock').addEventListener('change', (e) => {
      sel.data.locked = e.target.checked;
      markReferenceUpdated(sel, 'lock_toggled_inspector', true);
    });
    card.querySelector('#inspSlotTag').addEventListener('change', (e) => {
      sel.data.slotTag = e.target.value.trim().replace(/^@+/, '') || DEFAULT_SLOT_TAGS[sel.type];
      saveLocal();
      if (typeof rerenderSingleNode === 'function') {
        if (!rerenderSingleNode(sel.id)) renderNodes();
      } else renderNodes();
      renderInspector();
    });
    const propOrgInp = card.querySelector('#inspPropOrgNames');
    if (propOrgInp) {
      propOrgInp.addEventListener('change', () => {
        sel.data.orgNames = propOrgInp.value.trim();
        markReferenceUpdated(sel, 'prop_org_names_edited', true);
      });
    }
    card.querySelectorAll('[data-insp-lc]').forEach((inp) => {
      inp.addEventListener('change', () => {
        if (!sel.data.lockChecklist) sel.data.lockChecklist = {};
        sel.data.lockChecklist[inp.dataset.inspLc] = inp.value;
        markReferenceUpdated(sel, `${sel.type}_${inp.dataset.inspLc}_edited`, true);
      });
    });
    const vUrl = card.querySelector('#inspVoiceSampleUrl');
    if (vUrl) vUrl.addEventListener('change', () => {
      const raw = vUrl.value.trim();
      if (raw && !sanitizeAudioUrl(raw)) {
        vUrl.value = sanitizeAudioUrl(sel.data.voiceSampleUrl || '');
        if (typeof toast === 'function') toast('声音样本 URL 仅允许 http://、https:// 或 data:audio/');
        return;
      }
      sel.data.voiceSampleUrl = raw ? sanitizeAudioUrl(raw) : '';
      markReferenceUpdated(sel, 'character_voice_sample_edited', true);
    });
    const vLbl = card.querySelector('#inspVoiceSampleLabel');
    if (vLbl) vLbl.addEventListener('change', () => {
      sel.data.voiceSampleLabel = vLbl.value.trim();
      markReferenceUpdated(sel, 'character_voice_label_edited', true);
    });
    const dIns = card.querySelector('#inspDubbingInstruction');
    if (dIns) dIns.addEventListener('change', () => {
      sel.data.dubbingInstruction = dIns.value.trim();
      markReferenceUpdated(sel, 'character_dubbing_edited', true);
    });
    const bindVoiceField = (sel2, field, reason) => {
      const el = card.querySelector(sel2);
      if (el) el.addEventListener('change', () => {
        sel.data[field] = el.value.trim();
        if (field === 'ttsVoiceId') sel.data.voiceId = sel.data.ttsVoiceId;
        markReferenceUpdated(sel, reason, true);
      });
    };
    bindVoiceField('#inspTtsVoiceId', 'ttsVoiceId', 'character_tts_voice_id_edited');
    bindVoiceField('#inspVoiceDescLabel', 'voiceDescriptionLabel', 'character_voice_label_strip_edited');
    bindVoiceField('#inspVoiceDesc', 'voiceDescription', 'character_voice_description_edited');
    bindVoiceField('#inspWaveformAnchor', 'waveformAnchor', 'character_waveform_anchor_edited');
    bindVoiceField('#inspReuseVoiceFrom', 'reuseVoiceFrom', 'character_reuse_voice_edited');
    const refFile = card.querySelector('#inspVoiceRefFile');
    if (refFile) refFile.addEventListener('change', async () => {
      const file = refFile.files && refFile.files[0];
      if (!file) return;
      if (!/\.(mp3|wav|m4a|aac)$/i.test(file.name) || file.size === 0 || file.size > 20 * 1024 * 1024) {
        if (typeof toast === 'function') toast('参考音频仅支持 mp3/wav/m4a/aac 且 ≤20MB');
        return;
      }
      const buf = await file.arrayBuffer();
      let bin = '';
      const bytes = new Uint8Array(buf);
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      const resp = await fetch('/api/voice-pipeline/reference-audio', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: 'default', filename: file.name, contentBase64: btoa(bin) }),
      });
      const out = await resp.json().catch(() => ({}));
      if (!resp.ok || !out.voice_audio_url) {
        if (typeof toast === 'function') toast('参考音频上传失败：' + (out.error || resp.status));
        return;
      }
      sel.data.voice_audio_url = out.voice_audio_url;
      sel.data.voice_audio_name = out.voice_audio_name;
      sel.data.voiceSampleUrl = out.voice_audio_url;
      markReferenceUpdated(sel, 'character_voice_reference_uploaded', true);
      if (typeof renderInspector === 'function') renderInspector();
    });
    const refRemove = card.querySelector('#inspVoiceRefRemove');
    if (refRemove) refRemove.addEventListener('click', async () => {
      await fetch('/api/voice-pipeline/reference-audio', { method: 'DELETE' }).catch(() => null);
      sel.data.voice_audio_url = '';
      sel.data.voice_audio_name = '';
      sel.data.voiceSampleUrl = '';
      markReferenceUpdated(sel, 'character_voice_reference_removed', true);
      if (typeof renderInspector === 'function') renderInspector();
    });
    card.querySelectorAll('audio[data-character-voice]').forEach((a) => {
      a.addEventListener('play', () => {
        document.querySelectorAll('audio[data-character-voice]').forEach((o) => { if (o !== a) o.pause(); });
      });
    });
    const presetSel = card.querySelector('[data-insp-preset]');
    if (presetSel) presetSel.addEventListener('change', (e) => {
      sel.data.preset = e.target.value;
      sel.data.angles = (ORBIT_PRESETS[e.target.value] || ORBIT_PRESETS.turnaround4).map((a) => ({ ...a }));
      markReferenceUpdated(sel, `turnaround_preset_${e.target.value}`, true);
    });
    const anchorSel = card.querySelector('[data-insp-anchor]');
    if (anchorSel) anchorSel.addEventListener('change', (e) => {
      const p = ANCHOR_GRID_PRESETS[e.target.value] || ANCHOR_GRID_PRESETS.character_turnaround;
      sel.data.preset = p.id;
      sel.data.panels = p.panels.map((x) => ({ ...x }));
      markReferenceUpdated(sel, `anchor_preset_${p.id}`, true);
    });
    card.querySelector('#inspMarkStale').addEventListener('click', () => {
      const r = propagateStaleFromReference(sel.id, 'manual_reference_update');
      const ids = Array.isArray(r.staleNodeIds) ? r.staleNodeIds : [];
      if (typeof updateNodePatch === 'function') {
        ids.forEach((nid) => updateNodePatch(nid));
      } else if (typeof rerenderSingleNode === 'function') {
        ids.forEach((nid) => rerenderSingleNode(nid));
      } else if (typeof scheduleRenderNodes === 'function') {
        scheduleRenderNodes({ reason: 'stale' });
      }
      renderInspector();
      toast(`已标记 ${r.updatedCount} 个下游节点为 STALE`);
    });
    const copyPromptBtn = card.querySelector('#inspCopySheetPrompt');
    if (copyPromptBtn) copyPromptBtn.addEventListener('click', () => {
      let txt = sel.title;
      if (sel.type === 'character_card') txt = buildCharacterSheetPrompt(sel);
      else if (sel.type === 'scene_card') txt = buildSceneSheetPrompt(sel);
      else if (sel.type === 'prop_card') txt = buildPropSheetPrompt(sel).prompt;
      copyPromptBtn.dataset.lastPrompt = txt;
      window.__lastCopiedSheetPrompt = txt;
      if (typeof copyText === 'function') copyText(txt);
      toast(sel.type === 'prop_card' ? '已复制道具白模图提示词' : '已复制单图设定表生成提示词');
    });
    card.querySelector('#inspSyncBackend').addEventListener('click', () => syncReferenceNodesToBackend(sel.id));
    return;
  }

  // For storyboard / image / video nodes: show ordered [图1]/[图2] @name references & STALE status
  const orderedRefs = resolveOrderedReferencesForNode(sel.id);
  const isStale = Boolean(sel.data && sel.data.stale);
  if (orderedRefs.length === 0 && !isStale) return;

  const maxSlots = (typeof MAX_OMNI_REFS === 'number' && MAX_OMNI_REFS > 0) ? MAX_OMNI_REFS : 5;
  const activeCount = Math.min(orderedRefs.length, maxSlots);
  const overflowCount = Math.max(0, orderedRefs.length - maxSlots);
  const countBadgeText = overflowCount > 0
    ? `已生效前 ${activeCount} 槽 · 溢出 ${overflowCount} 张未计入`
    : `${activeCount} 图已装配（上限 ${maxSlots}）`;

  const refItemsHtml = orderedRefs.map((r, idx) => {
    const isOverflow = idx >= maxSlots;
    const tagCls = r.type === 'scene_card' ? 'scene' : (r.type === 'prop_card' ? 'prop' : (r.type === 'turnaround_4' ? 'turnaround' : (r.type === 'anchor_grid' ? 'anchor' : (r.type === 'image' ? 'image' : ''))));
    const srcLabel = r.sourceLabel || getRefSourceDisplayLabel(r.source);
    const safeRefImg = sanitizeImageUrl(r.imageUrl);
    return `
    <div class="ordered-ref-item${isOverflow ? ' is-overflow' : ''}" data-ref-node="${escapeAttr(r.nodeId)}" data-ref-overflow="${isOverflow ? '1' : '0'}" style="${isOverflow ? 'opacity:0.58;border:1px dashed rgba(251,113,133,0.45);' : ''}">
      ${safeRefImg ? `<img class="ordered-ref-thumb" src="${escapeAttr(safeRefImg)}" alt="${escapeAttr(r.title)}">` : ''}
      <div class="ordered-ref-meta">
        <div class="ordered-ref-head">
          <span class="ordered-ref-idx">${escapeHtml(r.tag)}</span>
          <span class="ref-slot-tag ${tagCls}">${escapeHtml(r.kindLabel)} ${escapeHtml(r.slot)}</span>
          <span class="ref-thumb-src src-${escapeAttr(r.source === 'mention+edge' ? 'both' : (r.source === 'mention' ? 'mention' : 'edge'))}">${escapeHtml(srcLabel)}</span>
          ${isOverflow ? '<span class="stale-badge" style="background:rgba(244,63,94,0.25);color:#fda4af;">未计入</span>' : ''}
        </div>
        <div class="ordered-ref-desc">${escapeHtml(r.description || r.title)}</div>
        ${r.type === 'character_card' ? `<div class="ordered-ref-voice"><span class="voice-state-badge ${r.voiceSampleUrl ? 'has-audio' : 'no-audio'}">${r.voiceSampleUrl ? '● 有音频' : '○ 无音频'}</span>${r.dubbingInstruction ? `<span class="voice-dub-chip">配音：${escapeHtml(r.dubbingInstruction)}</span>` : ''}</div>` : ''}
      </div>
    </div>
  `;
  }).join('');

  card.innerHTML = `
    <div class="insp-title"><span>有序 @引用列表（与模型载荷一致）</span>${isStale ? '<span class="stale-badge">STALE</span>' : `<span class="node-badge" data-insp-ref-summary="1" style="${overflowCount > 0 ? 'background:rgba(244,63,94,0.22);color:#fda4af;' : ''}">${escapeHtml(countBadgeText)}</span>`}</div>
    ${overflowCount > 0 ? `<div class="stale-banner" data-insp-ref-overflow="${overflowCount}" style="border-color:rgba(244,63,94,0.45);color:#fda4af;">⚠ 共 ${orderedRefs.length} 张参考，已生效前 ${activeCount} 槽，溢出 ${overflowCount} 张未计入模型载荷（请断开旧连线或删除多余 @提及）</div>` : ''}
    ${isStale ? `<div class="stale-banner">⚠ 上游参考已变更（${escapeHtml(sel.data.staleReason || 'reference_updated')}），建议重新生成</div>` : ''}
    <div class="ordered-ref-list">${refItemsHtml || '<span style="font-size:10.5px;color:var(--text-muted);">无直接引用槽位</span>'}</div>
    <div class="row" style="margin-top:4px;">
      <button class="btn btn-sm btn-primary" id="inspDispatchBridge">派发到 Bridge</button>
      ${isStale ? '<button class="btn btn-sm" id="inspClearStale">清除 STALE 标记</button>' : ''}
    </div>
  `;
  body.prepend(card);
  const clearBtn = card.querySelector('#inspClearStale');
  if (clearBtn) clearBtn.addEventListener('click', () => clearNodeStaleFlag(sel.id));
  const dispatchBtn = card.querySelector('#inspDispatchBridge');
  if (dispatchBtn) {
    dispatchBtn.addEventListener('click', () => {
      dispatchBridgeJobFromCanvas(buildBridgeDispatchPayloadForNode(sel));
    });
  }
}

function mapNodeTypeToRefOrderType(nodeType) {
  const t = String(nodeType || '').trim().toLowerCase();
  if (t === 'tail_frame' || t === 'last_frame' || t === 'first_frame') return 'tail_frame';
  if (t === 'video' || t === 'motion_video') return 'video';
  if (t === 'audio' || t === 'voice' || t === 'bgm' || t === 'sfx') return 'audio';
  if (t === 'character_card') return 'character';
  if (t === 'scene_card') return 'scene';
  if (t === 'prop_card') return 'prop';
  if (t === 'storyboard') return 'storyboard';
  if (t === 'style') return 'style';
  return 'image';
}

function buildReferenceOrderFromEntries(entries = []) {
  return (Array.isArray(entries) ? entries : []).map((r, i) => {
    const out = {
      index: i + 1,
      type: mapNodeTypeToRefOrderType(r && r.type),
    };
    if (r && r.type) out.role = String(r.type);
    if (r && r.nodeId) out.id = String(r.nodeId);
    if (r && r.imageUrl) out.url = String(r.imageUrl);
    if (r && r.path) out.path = String(r.path);
    if (r && (r.slot || r.shortLabel || r.title)) out.name = String(r.slot || r.shortLabel || r.title);
    if (r && r.tag) out.tag = String(r.tag);
    return out;
  });
}

function buildBridgeDispatchPayloadForNode(sel) {
  const node = sel && typeof sel === 'object' ? sel : {};
  const d = node.data && typeof node.data === 'object' ? node.data : {};
  const payload = node.id ? assembleOrderedReferencePayloadForNode(node.id) : { references: [], referenceImages: [], promptWithRefs: '' };
  const entityTags = payload.references.map((r) => r.slot).filter(Boolean);
  const referenceOrder = buildReferenceOrderFromEntries(payload.references);
  const movementVal = (typeof d.movement === 'string' && d.movement.trim())
    ? d.movement.trim()
    : ((typeof d.move === 'string' && d.move.trim()) ? d.move.trim() : '');
  const hasProps = d.props !== undefined && d.props !== null && !(typeof d.props === 'string' && d.props.trim() === '');
  const jobPayload = {
    projectId: (typeof state !== 'undefined' && state && state.projectId) || 'default',
    nodeId: node.id || '',
    kind: node.type === 'video' ? 'video' : 'image',
    prompt: payload.promptWithRefs || getNodePromptText(node),
    entityTags,
    references: payload.referenceImages,
    referenceOrder,
  };
  if (d.camera) jobPayload.cameraSpecs = d.camera;
  if (d.era) jobPayload.era = d.era;
  if (d.isGridSheet !== undefined) jobPayload.isGridSheet = Boolean(d.isGridSheet);
  if (hasProps) jobPayload.props = d.props;
  if (d.isStatic !== undefined) jobPayload.isStatic = Boolean(d.isStatic);
  if (movementVal) jobPayload.movement = movementVal;
  if (typeof d.lastFramePrompt === 'string' && d.lastFramePrompt.trim()) jobPayload.lastFramePrompt = d.lastFramePrompt.trim();
  if (typeof d.image_prompt === 'string' && d.image_prompt.trim()) jobPayload.image_prompt = d.image_prompt.trim();
  if (typeof d.video_prompt === 'string' && d.video_prompt.trim()) jobPayload.video_prompt = d.video_prompt.trim();
  if (d.propCount !== undefined && Number.isFinite(Number(d.propCount))) jobPayload.propCount = Number(d.propCount);
  if (d.protocol) jobPayload.protocol = d.protocol;
  if (d.applySanitizer === true) jobPayload.applySanitizer = true;
  if (d.tailFrameRelay && typeof d.tailFrameRelay === 'object') {
    jobPayload.tailFrameRelay = d.tailFrameRelay;
  }
  if (d.tailFrameConfirmation && typeof d.tailFrameConfirmation === 'object') {
    jobPayload.tailFrameConfirmation = d.tailFrameConfirmation;
  }
  if (d.tailFrame && typeof d.tailFrame === 'object') {
    jobPayload.tailFrame = d.tailFrame;
  }
  jobPayload.projectStoryboardMode = getProjectStoryboardMode();
  if (d.storyboardMode === 'sheet' || d.storyboardMode === 'off') {
    jobPayload.storyboardMode = d.storyboardMode;
  }
  jobPayload.projectScriptMode = getProjectScriptMode();
  if (['long', 'field', 'huobao', 'laoli'].includes(d.scriptMode)) {
    jobPayload.scriptMode = (d.scriptMode === 'long' || d.scriptMode === 'huobao') ? 'long' : 'field';
  }
  if (Array.isArray(d.longShots)) jobPayload.longShots = d.longShots;
  if (Array.isArray(d.segmentShots)) jobPayload.segmentShots = d.segmentShots;
  if (Array.isArray(d.characters)) jobPayload.characters = d.characters;
  if (d.scene && typeof d.scene === 'object') jobPayload.scene = d.scene;
  if (Array.isArray(d.characterIds)) jobPayload.characterIds = d.characterIds;
  if (Array.isArray(d.storyboardShots)) jobPayload.storyboardShots = d.storyboardShots;
  if (Array.isArray(d.storyboardReferences)) jobPayload.storyboardReferences = d.storyboardReferences;
  if (typeof d.storyboardStyle === 'string' && d.storyboardStyle.trim()) jobPayload.storyboardStyle = d.storyboardStyle.trim();
  if (d.storyboardSheet && typeof d.storyboardSheet === 'object') {
    jobPayload.storyboardSheet = d.storyboardSheet;
  }
  if (d.storyboardApproval && typeof d.storyboardApproval === 'object') {
    jobPayload.storyboardApproval = d.storyboardApproval;
  }
  return jobPayload;
}

async function dispatchBridgeJobFromCanvas(jobOpts = {}) {
  const opts = jobOpts && typeof jobOpts === 'object' ? jobOpts : {};
  const urlInput = typeof document !== 'undefined' ? document.getElementById('sseBackendUrl') : null;
  const fallbackBase = 'http://' + ['127', '0', '0', '1'].join('.') + ':8787';
  const rawBase = opts.backendBase || (urlInput && urlInput.value.trim()) || fallbackBase;
  const base = resolveSafeLocalBackendBase(rawBase);
  if (!base) {
    const errMsg = `拒绝向非本机 loopback 地址派发任务：${rawBase}`;
    if (typeof toast === 'function') toast(errMsg);
    if (typeof logActivity === 'function') logActivity(errMsg, 'error');
    return { ok: false, error: 'BLOCKED_NON_LOOPBACK_BACKEND', message: errMsg };
  }
  const body = {
    projectId: String(opts.projectId || 'default'),
    nodeId: String(opts.nodeId || ''),
    kind: String(opts.kind || 'image'),
    prompt: String(opts.prompt || ''),
    entityTags: Array.isArray(opts.entityTags) ? opts.entityTags : [],
    references: Array.isArray(opts.references) ? opts.references : [],
    ...(Array.isArray(opts.referenceOrder) ? { referenceOrder: opts.referenceOrder } : {}),
    ...(opts.provider ? { provider: opts.provider } : {}),
    ...(opts.providerId ? { providerId: opts.providerId } : {}),
    ...(opts.protocol ? { protocol: opts.protocol } : {}),
    ...(opts.cut && typeof opts.cut === 'object' ? { cut: opts.cut } : {}),
    ...(opts.cameraSpecs ? { cameraSpecs: opts.cameraSpecs } : {}),
    ...(opts.era ? { era: opts.era } : {}),
    ...(opts.isGridSheet !== undefined ? { isGridSheet: Boolean(opts.isGridSheet) } : {}),
    ...(opts.props !== undefined ? { props: opts.props } : {}),
    ...(opts.propCount !== undefined ? { propCount: opts.propCount } : {}),
    ...(opts.isStatic !== undefined ? { isStatic: Boolean(opts.isStatic) } : {}),
    ...(opts.movement ? { movement: opts.movement } : {}),
    ...(opts.lastFramePrompt ? { lastFramePrompt: opts.lastFramePrompt } : {}),
    ...(opts.image_prompt ? { image_prompt: opts.image_prompt } : {}),
    ...(opts.video_prompt ? { video_prompt: opts.video_prompt } : {}),
    ...(opts.applySanitizer === true ? { applySanitizer: true } : {}),
    ...(opts.tailFrameRelay && typeof opts.tailFrameRelay === 'object' ? { tailFrameRelay: opts.tailFrameRelay } : {}),
    ...(opts.tailFrameConfirmation && typeof opts.tailFrameConfirmation === 'object' ? { tailFrameConfirmation: opts.tailFrameConfirmation } : {}),
    ...(opts.tailFrame && typeof opts.tailFrame === 'object' ? { tailFrame: opts.tailFrame } : {}),
    ...(opts.projectStoryboardMode ? { projectStoryboardMode: opts.projectStoryboardMode } : {}),
    ...(opts.storyboardMode ? { storyboardMode: opts.storyboardMode } : {}),
    ...(opts.projectScriptMode ? { projectScriptMode: opts.projectScriptMode } : {}),
    ...(opts.scriptMode ? { scriptMode: opts.scriptMode } : {}),
    ...(Array.isArray(opts.longShots) ? { longShots: opts.longShots } : {}),
    ...(Array.isArray(opts.segmentShots) ? { segmentShots: opts.segmentShots } : {}),
    ...(Array.isArray(opts.characters) ? { characters: opts.characters } : {}),
    ...(opts.scene && typeof opts.scene === 'object' ? { scene: opts.scene } : {}),
    ...(Array.isArray(opts.characterIds) ? { characterIds: opts.characterIds } : {}),
    ...(Array.isArray(opts.storyboardShots) ? { storyboardShots: opts.storyboardShots } : {}),
    ...(Array.isArray(opts.storyboardReferences) ? { storyboardReferences: opts.storyboardReferences } : {}),
    ...(opts.storyboardStyle ? { storyboardStyle: opts.storyboardStyle } : {}),
    ...(opts.storyboardSheet && typeof opts.storyboardSheet === 'object' ? { storyboardSheet: opts.storyboardSheet } : {}),
    ...(opts.storyboardApproval && typeof opts.storyboardApproval === 'object' ? { storyboardApproval: opts.storyboardApproval } : {}),
  };
  const dispatchHeaders = { 'Content-Type': 'application/json' };
  // Human review credential (memory only) so server-side verification can
  // approve storyboard-sheet / tail-frame gates; body fields never count.
  const creds = (typeof _reviewCredentials !== 'undefined' && _reviewCredentials) ? _reviewCredentials : {};
  const confirmEl = typeof document !== 'undefined' ? document.getElementById('agentHumanConfirmation') : null;
  const tokenEl = typeof document !== 'undefined' ? document.getElementById('agentHumanReviewToken') : null;
  const humanConfirmation = String((confirmEl ? confirmEl.value : creds.confirmation) || '').trim();
  const humanReviewToken = String((tokenEl ? tokenEl.value : creds.reviewToken) || '').trim();
  if (humanConfirmation) dispatchHeaders['x-reelnode-human-confirmation'] = humanConfirmation;
  if (humanReviewToken) dispatchHeaders['x-reelnode-human-review-token'] = humanReviewToken;
  try {
    const resp = await fetch(`${base}/api/bridge/dispatch`, {
      method: 'POST',
      headers: dispatchHeaders,
      body: JSON.stringify(body),
    });
    let data = null;
    try { data = await resp.json(); } catch (_e) { data = null; }
    if (!resp.ok || !data || data.ok === false) {
      const msg = `派发失败（HTTP ${resp.status}）：${(data && (data.error || data.message)) || '服务端拒绝或返回异常'}`;
      if (typeof toast === 'function') toast(msg);
      if (typeof logActivity === 'function') logActivity(msg, 'error');
      return { ok: false, status: resp.status, error: (data && data.error) || `HTTP_${resp.status}`, data };
    }
    const okMsg = `已派发至 Bridge Outbox${data.job && data.job.jobId ? '：' + data.job.jobId : ''}`;
    if (typeof toast === 'function') toast(okMsg);
    if (typeof logActivity === 'function') logActivity(okMsg);
    return data;
  } catch (err) {
    const msg = `派发请求失败：${err && err.message ? err.message : String(err)}`;
    if (typeof toast === 'function') toast(msg);
    if (typeof logActivity === 'function') logActivity(msg, 'error');
    return { ok: false, error: msg };
  }
}

async function syncReferenceNodesToBackend(editedRefId = '') {
  const urlInput = document.getElementById('sseBackendUrl');
  const fallbackBase = 'http://' + ['127', '0', '0', '1'].join('.') + ':8787';
  const rawBase = ((urlInput && urlInput.value.trim()) || fallbackBase).replace(/\/+$/, '');
  const base = resolveSafeLocalBackendBase(rawBase);
  if (!base) {
    const msg = `已拦截非本机 loopback 后端同步地址：${rawBase}`;
    if (typeof toast === 'function') toast(msg);
    if (typeof logActivity === 'function') logActivity(msg, 'error');
    return { ok: false, error: 'BLOCKED_NON_LOOPBACK_BACKEND' };
  }
  try {
    const resp = await fetch(`${base}/api/canvas/reference-nodes/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'default',
        nodes: state.nodes,
        edges: state.edges,
        editedReferenceNodeId: editedRefId || undefined,
        syncEpisodeSpec: true,
      }),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    toast('已同步参考节点与 STALE 状态至后端');
    logActivity('已同步参考节点与 EpisodeSpec 至后端');
    return { ok: true };
  } catch (err) {
    toast('本地已保存（后端离线时仅存 localStorage）');
    logActivity(`后端同步未连接：${err.message}`, 'warn');
    return { ok: false, error: err.message };
  }
}

// Pure mobile touch helpers (matching src/core/referenceNodes.js)
function getTouchDistance(t1, t2) {
  if (!t1 || !t2) return 0;
  return Math.hypot(Number(t2.clientX) - Number(t1.clientX), Number(t2.clientY) - Number(t1.clientY));
}

function getTouchMidpoint(t1, t2) {
  if (!t1 || !t2) return { x: 0, y: 0 };
  return { x: (Number(t1.clientX) + Number(t2.clientX)) / 2, y: (Number(t1.clientY) + Number(t2.clientY)) / 2 };
}

function computePinchZoom(startDist, currentDist, startZoom, minZoom = 0.35, maxZoom = 2) {
  const d0 = Number(startDist);
  const d1 = Number(currentDist);
  const z0 = Number(startZoom) || 1;
  if (!Number.isFinite(d0) || d0 <= 0 || !Number.isFinite(d1) || d1 <= 0) {
    return Math.min(maxZoom, Math.max(minZoom, z0));
  }
  const scaled = z0 * (d1 / d0);
  return Number(Math.min(maxZoom, Math.max(minZoom, scaled)).toFixed(4));
}

function computePinchPan(startMid, currentMid, startViewport, startZoom, nextZoom) {
  const sx = Number(startMid && startMid.x) || 0;
  const sy = Number(startMid && startMid.y) || 0;
  const cx = Number(currentMid && currentMid.x) || 0;
  const cy = Number(currentMid && currentMid.y) || 0;
  const vx = Number(startViewport && startViewport.x) || 0;
  const vy = Number(startViewport && startViewport.y) || 0;
  const z0 = Number(startZoom) || 1;
  const z1 = Number(nextZoom) || z0;
  const ratio = z1 / z0;
  return { x: cx - (sx - vx) * ratio, y: cy - (sy - vy) * ratio, zoom: z1 };
}

function isMobileViewport() {
  return window.innerWidth <= 768;
}

function openMobileInspectorDrawer() {
  const panel = document.getElementById('inspectorPanel');
  const backdrop = document.getElementById('inspBackdrop');
  if (!panel) return;
  panel.classList.remove('collapsed');
  if (isMobileViewport()) {
    panel.classList.add('mobile-open');
    if (backdrop) backdrop.classList.add('open');
  }
}

function closeMobileInspectorDrawer() {
  const panel = document.getElementById('inspectorPanel');
  const backdrop = document.getElementById('inspBackdrop');
  if (panel) panel.classList.remove('mobile-open');
  if (backdrop) backdrop.classList.remove('open');
}

function ensurePropCardPaletteButton() {
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return null;
  const existing = document.querySelector('.palette-btn[data-add="prop_card"]');
  if (existing) return existing;
  const anchor = document.querySelector('.palette-btn[data-add="scene_card"]') || document.querySelector('.palette');
  if (!anchor || typeof document.createElement !== 'function') return null;
  const parent = anchor.classList && anchor.classList.contains('palette') ? anchor : anchor.parentNode;
  if (!parent) return null;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'palette-btn';
  btn.dataset.add = 'prop_card';
  btn.title = '添加道具卡（道具白模图 / 剥离专有名词）';
  btn.innerHTML = '<span class="palette-dot" style="background:#fbbf24"></span><span>道具卡</span>';
  btn.addEventListener('click', () => {
    if (typeof addNode === 'function') addNode('prop_card');
  });
  if (anchor !== parent && anchor.nextSibling) parent.insertBefore(btn, anchor.nextSibling);
  else parent.appendChild(btn);
  return btn;
}

if (typeof window !== 'undefined') {
  window.dispatchBridgeJobFromCanvas = dispatchBridgeJobFromCanvas;
  window.buildBridgeDispatchPayloadForNode = buildBridgeDispatchPayloadForNode;
  window.buildReferenceOrderFromEntries = buildReferenceOrderFromEntries;
  window.ReelNodeBridgeDispatch = {
    dispatch: dispatchBridgeJobFromCanvas,
    buildPayloadForNode: buildBridgeDispatchPayloadForNode,
    buildReferenceOrder: buildReferenceOrderFromEntries,
    mapNodeTypeToRefOrderType,
    resolveSafeLocalBackendBase,
  };
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading' && typeof document.addEventListener === 'function') {
    document.addEventListener('DOMContentLoaded', ensurePropCardPaletteButton);
  } else {
    ensurePropCardPaletteButton();
  }
}
