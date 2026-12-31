import { ORBIT_PRESETS, buildOrbitMatrix } from '../lib/round2Features.js';
import { compileVoiceStripPromptLines, normalizeVoiceIdentity } from './voicePipeline.js';

export { ORBIT_PRESETS, buildOrbitMatrix };

export const REFERENCE_NODE_TYPES = Object.freeze([
  'character_card',
  'scene_card',
  'turnaround_4',
  'anchor_grid',
]);

export const DEFAULT_SLOT_TAGS = Object.freeze({
  character_card: '角色',
  scene_card: '场景',
  turnaround_4: '四视图',
  anchor_grid: '锚点',
});

export const ANCHOR_GRID_PRESETS = Object.freeze({
  character_turnaround: Object.freeze({
    id: 'character_turnaround',
    label: '角色单图4视图设定表 (正面/3/4/侧面/背面)',
    cols: 4,
    panels: Object.freeze([
      { id: 'front_hero', label: '1. 正面 (0°)' },
      { id: 'three_quarter', label: '2. 四分之三 (45°)' },
      { id: 'side_profile', label: '3. 侧面 (90°)' },
      { id: 'back_view', label: '4. 背面 (180°)' },
    ]),
  }),
  scene_9_grid: Object.freeze({
    id: 'scene_9_grid',
    label: '场景9宫格锚点',
    cols: 3,
    panels: Object.freeze([
      { id: 'establishing', label: '1. 建立远景' },
      { id: 'reverse_wide', label: '2. 反打远景' },
      { id: 'ots_a', label: '3. 过肩轴 A' },
      { id: 'ots_b', label: '4. 过肩轴 B' },
      { id: 'mid_focal', label: '5. 中景核心区' },
      { id: 'lighting_cu', label: '6. 光影特写' },
      { id: 'prop_cu', label: '7. 关键道具' },
      { id: 'high_overview', label: '8. 高机位调度' },
      { id: 'low_atmo', label: '9. 低机位氛围' },
    ]),
  }),
});

export function isReferenceNodeType(type) {
  return REFERENCE_NODE_TYPES.includes(String(type || ''));
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Generates an offline inline SVG data URI representing a single-image 4-view horizontal
 * character turnaround sheet (正面 / 四分之三 / 侧面 / 背面), equal height, shared baseline,
 * solid neutral gray background, with optional face close-up row.
 */
export function buildCharacterSheetSvgDataUri(title = '角色卡', { includeFaceRow = true, accent = '#f472b6' } = {}) {
  const safeTitle = escapeXml(title);
  const views = ['正面', '四分之三', '侧面', '背面'];
  const panelW = 148;
  const gap = 10;
  const startX = 16;
  const mainY = includeFaceRow ? 42 : 42;
  const mainH = includeFaceRow ? 186 : 244;
  const baselineY = mainY + mainH - 18;
  const panels = views.map((label, idx) => {
    const x = startX + idx * (panelW + gap);
    const cx = x + panelW / 2;
    const headRx = idx === 2 ? 12 : 14;
    const bodyW = idx === 2 ? 22 : (idx === 1 ? 30 : 34);
    return `
      <rect x="${x}" y="${mainY}" width="${panelW}" height="${mainH}" rx="4" fill="#7a808a" stroke="#5f6670" stroke-width="1"/>
      <ellipse cx="${cx}" cy="${mainY + 42}" rx="${headRx}" ry="17" fill="#3a3f47"/>
      <rect x="${cx - bodyW / 2}" y="${mainY + 61}" width="${bodyW}" height="58" rx="8" fill="#2d323b"/>
      <line x1="${cx - bodyW * 0.28}" y1="${mainY + 119}" x2="${cx - bodyW * 0.24}" y2="${baselineY}" stroke="#2d323b" stroke-width="8" stroke-linecap="round"/>
      <line x1="${cx + bodyW * 0.28}" y1="${mainY + 119}" x2="${cx + bodyW * 0.24}" y2="${baselineY}" stroke="#2d323b" stroke-width="8" stroke-linecap="round"/>
      <text x="${cx}" y="${mainY + mainH - 5}" text-anchor="middle" font-size="11" font-weight="600" fill="#f3f4f6" font-family="sans-serif">${label}</text>
    `;
  }).join('');

  const faceRow = includeFaceRow ? `
    <g>
      <rect x="16" y="238" width="622" height="58" rx="4" fill="#707680" stroke="#5a616b" stroke-width="1"/>
      <text x="28" y="255" font-size="10" fill="#e5e7eb" font-family="sans-serif">面部特写行（可选）：中性 / 专注 / 警惕</text>
      <circle cx="140" cy="274" r="14" fill="#3a3f47"/>
      <circle cx="327" cy="274" r="14" fill="#3a3f47"/>
      <circle cx="514" cy="274" r="14" fill="#3a3f47"/>
    </g>
  ` : '';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="654" height="312" viewBox="0 0 654 312">
    <rect width="654" height="312" fill="#80858f"/>
    <rect x="0" y="0" width="654" height="30" fill="#2b303a"/>
    <circle cx="18" cy="15" r="5" fill="${accent}"/>
    <text x="30" y="20" font-size="12" font-weight="700" fill="#f8fafc" font-family="sans-serif">${safeTitle} · 单图4视图设定表（等高 · 同基线 · 灰底）</text>
    ${panels}
    <line x1="16" y1="${baselineY}" x2="638" y2="${baselineY}" stroke="#fde047" stroke-width="1.2" stroke-dasharray="6 4" opacity="0.8"/>
    <text x="634" y="${baselineY - 4}" text-anchor="end" font-size="9" fill="#fef08a" font-family="monospace">baseline</text>
    ${faceRow}
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * Generates an offline inline SVG data URI representing a single-image scene setting sheet.
 */
export function buildSceneSheetSvgDataUri(title = '场景卡', { subtitle = '空间布局 · 光影方向 · 色调氛围', accent = '#38bdf8' } = {}) {
  const safeTitle = escapeXml(title);
  const safeSub = escapeXml(subtitle);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">
    <defs>
      <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#0f172a"/>
        <stop offset="55%" stop-color="#164e63"/>
        <stop offset="100%" stop-color="#082f49"/>
      </linearGradient>
    </defs>
    <rect width="640" height="360" fill="url(#sky)"/>
    <rect x="0" y="0" width="640" height="34" fill="rgba(15,23,42,0.88)"/>
    <circle cx="18" cy="17" r="5" fill="${accent}"/>
    <text x="30" y="22" font-size="12" font-weight="700" fill="#f8fafc" font-family="sans-serif">${safeTitle} · 单图场景设定表</text>
    <polygon points="0,360 190,115 270,115 120,360" fill="#1e293b" opacity="0.85"/>
    <polygon points="640,360 450,115 370,115 520,360" fill="#0f172a" opacity="0.9"/>
    <line x1="320" y1="120" x2="120" y2="360" stroke="#38bdf8" stroke-width="1" opacity="0.35"/>
    <line x1="320" y1="120" x2="520" y2="360" stroke="#f472b6" stroke-width="1" opacity="0.35"/>
    <rect x="445" y="135" width="46" height="90" rx="3" fill="rgba(244,114,182,0.32)" stroke="#f472b6" stroke-width="1.5"/>
    <rect x="135" y="145" width="54" height="72" rx="3" fill="rgba(56,189,248,0.28)" stroke="#38bdf8" stroke-width="1.5"/>
    <rect x="20" y="294" width="600" height="46" rx="6" fill="rgba(15,23,42,0.72)" stroke="rgba(56,189,248,0.35)"/>
    <text x="320" y="322" text-anchor="middle" font-size="13" font-weight="600" fill="#e0f2fe" font-family="sans-serif">${safeSub}</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function buildCharacterSheetPrompt(nodeOrData = {}, { includeFaceRow = true, aspectRatio = '16:9' } = {}) {
  const title = nodeOrData?.title || nodeOrData?.name || '角色';
  const d = nodeOrData?.data && typeof nodeOrData.data === 'object' ? nodeOrData.data : nodeOrData;
  const lc = d?.lockChecklist || {};
  const details = [
    lc.appearance ? `外观五官：${lc.appearance}` : '',
    lc.outfit ? `服装配色：${lc.outfit}` : '',
    lc.hair ? `发型：${lc.hair}` : '',
    d?.lockNotes ? `补充说明：${d.lockNotes}` : '',
  ].filter(Boolean).join('；');

  return [
    `【单图四视图角色设定表】${title}`,
    details ? `角色锁定特征：${details}` : '',
    '版式要求：single image containing 4 horizontal turnaround views (front, 3/4, side, back / 正面、四分之三、侧面、背面) arranged side-by-side horizontally in one image.',
    '一致性要求：equal height and shared baseline (等高、同一基线), same character and same outfit (同一角色、同一服装造型).',
    `背景与光影：solid neutral gray background (纯中性灰背景), flat even studio lighting${includeFaceRow ? '; include an optional face close-up row (下方可选面部特写行)' : ''}.`,
    ...compileVoiceStripPromptLines(d || {}),
    `Aspect Ratio: ${aspectRatio}`,
  ].filter(Boolean).join('\n');
}

export function normalizeSceneAnchorsList(rawAnchors) {
  if (Array.isArray(rawAnchors)) {
    return rawAnchors.map((x) => String(x || '').trim()).filter(Boolean);
  }
  if (typeof rawAnchors === 'string') {
    return rawAnchors.split(/[,，、;；]/).map((x) => x.trim()).filter(Boolean);
  }
  return [];
}

export function buildSceneSheetPrompt(nodeOrData = {}, { aspectRatio = '16:9' } = {}) {
  const title = nodeOrData?.title || nodeOrData?.name || '场景';
  const d = nodeOrData?.data && typeof nodeOrData.data === 'object' ? nodeOrData.data : nodeOrData;
  const lc = d?.lockChecklist || {};
  const anchorsList = normalizeSceneAnchorsList(lc.anchors ?? d?.anchors);
  const timeOfDay = String(lc.timeOfDay || d?.timeOfDay || '').trim() || '待填';
  const lighting = String(lc.lighting || '').trim() || '待填';
  const layout = String(lc.layout || '').trim() || '待填';
  const colorTone = String(lc.colorTone || '').trim() || '待填';
  const lockNotes = String(d?.lockNotes || '').trim() || '待填';
  const details = [
    `空间布局：${layout}`,
    `时段（timeOfDay）：${timeOfDay}`,
    `光源方向与时段阴影：${lighting}`,
    `材质色板：${colorTone}`,
    `补充说明：${lockNotes}`,
  ].join('；');
  const anchorsLine = anchorsList.length > 0
    ? `一致性锚点物（${anchorsList.length} 个）：${anchorsList.join('、')}（全镜头固定位置与造型）。`
    : '一致性锚点物：待填（请填写 3-5 个固定锚点物，全镜头固定位置与造型）。';

  return [
    `【单图场景设定表 / Location Bible】${title}`,
    `场景类型：空镜无人（empty shot, strictly no people, no characters, no hands），wide master 全景建立镜头（single-image scene setting sheet, geometry & spatial depth locked）。`,
    `场景锁定要素：${details}`,
    anchorsLine,
    `机位高度焦段：眼平/微仰机位（eye-level / slight low angle），24mm-35mm wide lens，保留完整地平线与空间比例。`,
    `反打方向说明：reverse-angle / counter-shot 切换至对立轴线时，锚点物左右镜像关系与主光源方向、时段（${timeOfDay}）阴影逻辑必须保持物理一致。`,
    `输出规范：支持 ${timeOfDay} 及昼夜时段光影变体推导；无字无水印（no text, no labels, no watermark）。`,
    `Aspect Ratio: ${aspectRatio}`,
  ].filter(Boolean).join('\n');
}

export function createReferenceNodeData(type, overrides = {}) {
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
        seed: 'char_card',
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
        seed: 'scene_card',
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
    if (type === 'turnaround_4') {
      return {
        slotTag: DEFAULT_SLOT_TAGS.turnaround_4,
        locked: true,
        preset: 'turnaround4',
        seed: 'turnaround_4',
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
        seed: 'anchor_grid',
        imageUrl: '',
        panels: def.panels.map((p) => ({ ...p })),
        stale: false,
      };
    }
    return {};
  })();

  const merged = {
    ...base,
    ...overrides,
  };
  if (base.lockChecklist && overrides.lockChecklist && typeof overrides.lockChecklist === 'object') {
    merged.lockChecklist = { ...base.lockChecklist, ...overrides.lockChecklist };
  }
  if (type === 'turnaround_4') {
    const presetKey = ORBIT_PRESETS[merged.preset] ? merged.preset : 'turnaround4';
    merged.preset = presetKey;
    merged.angles = ORBIT_PRESETS[presetKey].map((a) => ({ ...a }));
  }
  if (type === 'anchor_grid') {
    const presetKey = ANCHOR_GRID_PRESETS[merged.preset] ? merged.preset : 'character_turnaround';
    merged.preset = presetKey;
    merged.panels = ANCHOR_GRID_PRESETS[presetKey].panels.map((p) => ({ ...p }));
  }
  return merged;
}

export function getReferenceSlotBadge(node) {
  if (!node || !isReferenceNodeType(node.type)) return '';
  const custom = String(node.data?.slotTag || '').trim().replace(/^@+/, '');
  const tag = custom || DEFAULT_SLOT_TAGS[node.type] || '参考';
  return `@${tag}`;
}

export function getReferenceDescription(node) {
  if (!node || !isReferenceNodeType(node.type)) return '';
  const d = node.data || {};
  const lc = d.lockChecklist || {};
  if (node.type === 'character_card') {
    return [
      lc.appearance,
      lc.outfit,
      lc.hair,
      d.dubbingInstruction ? `配音指令：${d.dubbingInstruction}` : '',
      d.voiceSampleUrl ? `声音样本：${d.voiceSampleLabel || '已上传音频'}` : '',
      d.lockNotes,
    ].filter(Boolean).join('；');
  }
  if (node.type === 'scene_card') {
    return [
      lc.timeOfDay ? `时段：${lc.timeOfDay}` : '',
      lc.layout,
      lc.lighting,
      lc.colorTone,
      lc.anchors ? `锚点物：${Array.isArray(lc.anchors) ? lc.anchors.join('、') : lc.anchors}` : '',
      d.lockNotes,
    ].filter(Boolean).join('；');
  }
  return d.lockNotes || node.title || '';
}

function getNodePromptText(node) {
  if (!node || !node.data) return '';
  const parts = [];
  if (node.data.prompt) parts.push(String(node.data.prompt));
  if (node.data.storyPrompt) parts.push(String(node.data.storyPrompt));
  if (node.data.caption) parts.push(String(node.data.caption));
  if (Array.isArray(node.data.shots)) {
    for (const s of node.data.shots) {
      if (s?.imgPrompt) parts.push(String(s.imgPrompt));
      if (s?.vidPrompt) parts.push(String(s.vidPrompt));
    }
  }
  return parts.join('\n');
}

function getReferenceMatchNames(node) {
  const names = [];
  const rawSlot = String(node?.data?.slotTag || '').trim().replace(/^@+/, '');
  if (rawSlot) names.push(rawSlot);
  const title = String(node?.title || '').trim();
  if (title) {
    names.push(title);
    const shortTitle = title.split(/[·|\-（(]/)[0].trim();
    if (shortTitle && shortTitle !== title) names.push(shortTitle);
  }
  if (node?.id) names.push(String(node.id));
  return [...new Set(names.filter(Boolean))];
}

function getReferenceKindLabel(type) {
  return DEFAULT_SLOT_TAGS[type] || '参考';
}

/**
 * Resolves an ordered reference list (`[图1]`, `[图2]`, ...) for a target shot/storyboard/image/video node
 * by matching `@name` mentions in deterministic order first, then appending any edge-connected reference nodes.
 */
export function resolveOrderedReferences(nodes = [], edges = [], targetNodeId = '', imageLookup = null) {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const target = nodeMap.get(targetNodeId);
  if (!target) return [];

  const refNodes = nodes.filter((n) => isReferenceNodeType(n.type) && n.id !== targetNodeId);
  const promptText = getNodePromptText(target);
  const ordered = [];
  const byId = new Map();

  const appendRef = (refNode, source) => {
    if (!refNode) return;
    if (byId.has(refNode.id)) {
      const existing = byId.get(refNode.id);
      if (existing.source !== source && existing.source !== 'mention+edge') {
        existing.source = 'mention+edge';
      }
      return;
    }
    const imageUrl = (typeof imageLookup === 'function' ? imageLookup(refNode) : '')
      || refNode.data?.imageUrl
      || '';
    const entry = {
      index: ordered.length + 1,
      tag: `[图${ordered.length + 1}]`,
      nodeId: refNode.id,
      type: refNode.type,
      kindLabel: getReferenceKindLabel(refNode.type),
      title: refNode.title || refNode.id,
      slot: getReferenceSlotBadge(refNode),
      description: getReferenceDescription(refNode),
      imageUrl,
      locked: refNode.data?.locked !== false,
      stale: Boolean(refNode.data?.stale),
      voiceSampleUrl: refNode.type === 'character_card' ? String(refNode.data?.voiceSampleUrl || refNode.data?.voice_audio_url || '') : '',
      voiceSampleLabel: refNode.type === 'character_card' ? String(refNode.data?.voiceSampleLabel || '') : '',
      ...(refNode.type === 'character_card' ? normalizeVoiceIdentity(refNode.data || {}) : {}),
      dubbingInstruction: refNode.type === 'character_card' ? String(refNode.data?.dubbingInstruction || '') : '',
      source,
    };
    ordered.push(entry);
    byId.set(refNode.id, entry);
  };

  // 1. Parse @name mentions in prompt order
  if (promptText) {
    const mentionRegex = /@([^\s@，。、；：！？,.;:!?\(\)（）\[\]]+)/g;
    let match;
    while ((match = mentionRegex.exec(promptText)) !== null) {
      const token = match[1].trim();
      if (!token) continue;
      const found = refNodes.find((rn) => getReferenceMatchNames(rn).some((name) => name === token));
      if (found) appendRef(found, 'mention');
    }
  }

  // 2. Append any edge-connected reference nodes not already added by @name
  for (const e of edges) {
    if (e.to !== targetNodeId) continue;
    const src = nodeMap.get(e.from);
    if (!src || !isReferenceNodeType(src.type)) continue;
    appendRef(src, 'edge');
  }

  return ordered;
}

export function assembleOrderedReferencePayload(nodes = [], edges = [], targetNodeId = '', imageLookup = null) {
  const target = nodes.find((n) => n.id === targetNodeId);
  const references = resolveOrderedReferences(nodes, edges, targetNodeId, imageLookup);
  const referenceImages = references.map((r) => r.imageUrl).filter(Boolean);
  const referenceListText = references
    .map((r) => `${r.tag} ${r.kindLabel} ${r.slot}${r.description ? `：${r.description}` : ''}`)
    .join('\n');
  const basePrompt = getNodePromptText(target).trim();
  const promptWithRefs = referenceListText
    ? `${referenceListText}${basePrompt ? `\n\n${basePrompt}` : ''}`
    : basePrompt;

  const referenceAudioUrls = [...new Set(
    references.map((r) => r.voice_audio_url || r.voiceSampleUrl).filter(Boolean),
  )];
  const ttsVoiceIds = references
    .filter((r) => r.ttsVoiceId || r.voiceId)
    .map((r) => ({ nodeId: r.nodeId, title: r.title, voiceId: r.voiceId || r.ttsVoiceId, ttsVoiceId: r.ttsVoiceId || r.voiceId }));
  return {
    targetNodeId,
    references,
    referenceImages,
    referenceAudioUrls,
    ttsVoiceIds,
    referenceListText,
    promptWithRefs,
  };
}

export function collectReferenceSlotsForNode(nodes = [], edges = [], targetNodeId = '') {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const result = [];
  const seen = new Set();

  for (const e of edges) {
    if (e.to !== targetNodeId) continue;
    const src = nodeMap.get(e.from);
    if (!src || !isReferenceNodeType(src.type)) continue;
    if (seen.has(src.id)) continue;
    seen.add(src.id);
    result.push({
      edgeId: e.id || '',
      nodeId: src.id,
      type: src.type,
      title: src.title || src.id,
      slot: getReferenceSlotBadge(src),
      locked: src.data?.locked !== false,
      preset: src.data?.preset || '',
      stale: Boolean(src.data?.stale),
    });
  }
  return result;
}

export function propagateStaleFromReference(nodes = [], edges = [], sourceNodeId = '', reason = 'reference_updated') {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const srcNode = nodeMap.get(sourceNodeId);
  if (!srcNode) {
    return { ok: false, error: `NODE_NOT_FOUND:${sourceNodeId}`, staleNodeIds: [], updatedCount: 0 };
  }

  const adj = new Map();
  for (const e of edges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from).push(e.to);
  }

  const visited = new Set([sourceNodeId]);
  const queue = [...(adj.get(sourceNodeId) || [])];
  const staleNodeIds = [];
  const nowIso = new Date().toISOString();

  while (queue.length > 0) {
    const currId = queue.shift();
    if (visited.has(currId)) continue;
    visited.add(currId);
    const curr = nodeMap.get(currId);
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

    for (const nextId of adj.get(currId) || []) {
      if (!visited.has(nextId)) queue.push(nextId);
    }
  }

  return {
    ok: true,
    sourceNodeId,
    reason,
    staleNodeIds,
    updatedCount: staleNodeIds.length,
    staleAt: nowIso,
  };
}

export function clearStaleFlag(nodes = [], nodeId = '') {
  const target = nodes.find((n) => n.id === nodeId);
  if (!target) return { ok: false, error: `NODE_NOT_FOUND:${nodeId}` };
  if (!target.data || typeof target.data !== 'object') target.data = {};
  target.data.stale = false;
  delete target.data.staleReason;
  delete target.data.staleAt;
  delete target.data.staleVia;
  target.data.needsRegeneration = false;
  target.data.staleBy = [];
  return { ok: true, nodeId };
}

export function buildReferenceSnapshot(nodes = [], edges = []) {
  const referenceNodes = nodes
    .filter((n) => isReferenceNodeType(n.type))
    .map((n) => ({
      id: n.id,
      type: n.type,
      title: n.title || n.id,
      slot: getReferenceSlotBadge(n),
      locked: n.data?.locked !== false,
      preset: n.data?.preset || '',
      sheetLayout: n.data?.sheetLayout || '',
      lockChecklist: n.data?.lockChecklist || null,
      lockNotes: n.data?.lockNotes || '',
      passportId: n.data?.passportId || '',
      imageUrl: n.data?.imageUrl || '',
      voiceSampleUrl: n.type === 'character_card' ? String(n.data?.voiceSampleUrl || n.data?.voice_audio_url || '') : '',
      voiceSampleLabel: n.type === 'character_card' ? String(n.data?.voiceSampleLabel || '') : '',
      ...(n.type === 'character_card' ? normalizeVoiceIdentity(n.data || {}) : {}),
      dubbingInstruction: n.type === 'character_card' ? String(n.data?.dubbingInstruction || '') : '',
      stale: Boolean(n.data?.stale),
    }));

  const referenceLinks = [];
  const staleNodes = [];
  for (const n of nodes) {
    const slots = collectReferenceSlotsForNode(nodes, edges, n.id);
    const orderedPayload = assembleOrderedReferencePayload(nodes, edges, n.id);
    if (slots.length > 0 || orderedPayload.references.length > 0) {
      referenceLinks.push({
        targetNodeId: n.id,
        targetType: n.type,
        targetTitle: n.title || n.id,
        slots: slots.map((s) => ({ nodeId: s.nodeId, type: s.type, slot: s.slot, locked: s.locked })),
        orderedReferences: orderedPayload.references.map((r) => ({
          index: r.index,
          tag: r.tag,
          nodeId: r.nodeId,
          type: r.type,
          kindLabel: r.kindLabel,
          slot: r.slot,
          title: r.title,
          description: r.description,
          imageUrl: r.imageUrl,
          source: r.source,
        })),
        referenceImages: orderedPayload.referenceImages,
        referenceListText: orderedPayload.referenceListText,
      });
    }
    if (n.data?.stale) {
      staleNodes.push({
        nodeId: n.id,
        type: n.type,
        reason: n.data.staleReason || 'reference_updated',
        staleBy: Array.isArray(n.data.staleBy) ? n.data.staleBy : [],
        staleAt: n.data.staleAt || null,
      });
    }
  }

  return { referenceNodes, referenceLinks, staleNodes };
}

export function syncReferenceNodesToEpisodeSpec(nodes = [], edges = [], existingSpec = null) {
  const snapshot = buildReferenceSnapshot(nodes, edges);
  const baseSpec = existingSpec && typeof existingSpec === 'object'
    ? { ...existingSpec }
    : { version: '1.0', projectId: 'default', entryKind: 'storyboard', title: 'Canvas Episode', aspectRatio: '9:16', characters: [], scenes: [], voiceMap: {}, shots: [] };

  const characters = Array.isArray(baseSpec.characters) ? baseSpec.characters.map((c) => ({ ...c })) : [];
  const scenes = Array.isArray(baseSpec.scenes) ? baseSpec.scenes.map((s) => ({ ...s })) : [];

  for (const rn of snapshot.referenceNodes) {
    if (rn.type === 'character_card') {
      const id = String(rn.passportId || rn.id);
      const summary = rn.lockChecklist
        ? [rn.lockChecklist.appearance, rn.lockChecklist.hair, rn.lockChecklist.outfit].filter(Boolean).join('；')
        : rn.lockNotes || '';
      const existing = characters.find((c) => c.id === id);
      if (existing) {
        existing.name = rn.title;
        if (summary) existing.visualSummary = summary;
        if (rn.imageUrl) existing.sheetImageUrl = rn.imageUrl;
        if (rn.voiceSampleUrl !== undefined) existing.voiceSampleUrl = rn.voiceSampleUrl;
        if (rn.voiceSampleLabel !== undefined) existing.voiceSampleLabel = rn.voiceSampleLabel;
        for (const f of ['voiceDescription','voiceDescriptionLabel','waveformAnchor','reuseVoiceFrom','voice_audio_url','voice_audio_name','voiceId','ttsVoiceId']) {
          if (rn[f]) existing[f] = rn[f];
        }
        if (rn.voice_audio_url) existing.refAudioPath = rn.voice_audio_url;
        if (rn.dubbingInstruction !== undefined) existing.dubbingInstruction = rn.dubbingInstruction;
      } else {
        characters.push({
          id,
          name: rn.title,
          stage: 'base',
          visualSummary: summary,
          sheetImageUrl: rn.imageUrl || '',
          sheetLayout: rn.sheetLayout || 'horizontal_4view',
          voiceId: rn.voiceId || '',
          ttsVoiceId: rn.ttsVoiceId || rn.voiceId || '',
          voiceDescription: rn.voiceDescription || '',
          voiceDescriptionLabel: rn.voiceDescriptionLabel || '',
          waveformAnchor: rn.waveformAnchor || '',
          reuseVoiceFrom: rn.reuseVoiceFrom || '',
          voice_audio_url: rn.voice_audio_url || rn.voiceSampleUrl || '',
          voice_audio_name: rn.voice_audio_name || '',
          refAudioPath: rn.voice_audio_url || rn.voiceSampleUrl || '',
          voiceSampleUrl: rn.voiceSampleUrl || '',
          voiceSampleLabel: rn.voiceSampleLabel || '',
          dubbingInstruction: rn.dubbingInstruction || '',
          voiceMode: 'native',
          defaultStyle: '',
        });
      }
    } else if (rn.type === 'scene_card') {
      const id = String(rn.passportId || rn.id);
      const existing = scenes.find((s) => s.id === id);
      const lighting = rn.lockChecklist?.lighting || '';
      const timeOfDay = rn.lockChecklist?.timeOfDay || '';
      const anchors = normalizeSceneAnchorsList(rn.lockChecklist?.anchors);
      if (existing) {
        existing.name = rn.title;
        if (lighting) existing.lighting = lighting;
        if (timeOfDay) existing.timeOfDay = timeOfDay;
        if (anchors.length > 0) existing.anchors = anchors;
        if (rn.imageUrl) existing.sheetImageUrl = rn.imageUrl;
      } else {
        scenes.push({
          id,
          name: rn.title,
          stage: 'base',
          lighting,
          sheetImageUrl: rn.imageUrl || '',
          sheetLayout: rn.sheetLayout || 'single_scene_sheet',
          timeOfDay,
          anchors,
        });
      }
    }
  }

  return {
    ...baseSpec,
    characters,
    scenes,
    referenceMeta: {
      syncedAt: new Date().toISOString(),
      ...snapshot,
    },
  };
}

// Pure mobile touch helpers (shared logic for unit testing & browser events)
export function getTouchDistance(t1, t2) {
  if (!t1 || !t2) return 0;
  return Math.hypot(Number(t2.clientX) - Number(t1.clientX), Number(t2.clientY) - Number(t1.clientY));
}

export function getTouchMidpoint(t1, t2) {
  if (!t1 || !t2) return { x: 0, y: 0 };
  return {
    x: (Number(t1.clientX) + Number(t2.clientX)) / 2,
    y: (Number(t1.clientY) + Number(t2.clientY)) / 2,
  };
}

export function computePinchZoom(startDist, currentDist, startZoom, minZoom = 0.35, maxZoom = 2) {
  const d0 = Number(startDist);
  const d1 = Number(currentDist);
  const z0 = Number(startZoom) || 1;
  if (!Number.isFinite(d0) || d0 <= 0 || !Number.isFinite(d1) || d1 <= 0) {
    return Math.min(maxZoom, Math.max(minZoom, z0));
  }
  const scaled = z0 * (d1 / d0);
  return Number(Math.min(maxZoom, Math.max(minZoom, scaled)).toFixed(4));
}

export function computePinchPan(startMid, currentMid, startViewport, startZoom, nextZoom) {
  const sx = Number(startMid?.x) || 0;
  const sy = Number(startMid?.y) || 0;
  const cx = Number(currentMid?.x) || 0;
  const cy = Number(currentMid?.y) || 0;
  const vx = Number(startViewport?.x) || 0;
  const vy = Number(startViewport?.y) || 0;
  const z0 = Number(startZoom) || 1;
  const z1 = Number(nextZoom) || z0;
  const ratio = z1 / z0;
  return {
    x: cx - (sx - vx) * ratio,
    y: cy - (sy - vy) * ratio,
    zoom: z1,
  };
}

export function isMobileViewport(width, breakpoint = 768) {
  return Number(width) <= Number(breakpoint);
}
