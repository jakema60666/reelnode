import { ORBIT_PRESETS, buildOrbitMatrix } from '../lib/round2Features.js';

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
    label: '角色三视图/4格锚点',
    cols: 2,
    panels: Object.freeze([
      { id: 'front_hero', label: '1. 正面主像 (0°)' },
      { id: 'three_quarter', label: '2. 四分之三侧面 (45°)' },
      { id: 'side_profile', label: '3. 正侧面轮廓 (90°)' },
      { id: 'full_body', label: '4. 全身服装设定' },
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

export function createReferenceNodeData(type, overrides = {}) {
  const base = (() => {
    if (type === 'character_card') {
      return {
        slotTag: DEFAULT_SLOT_TAGS.character_card,
        locked: true,
        imageUrl: '',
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
        imageUrl: '',
        passportId: '',
        seed: 'scene_card',
        lockChecklist: {
          layout: '窄巷纵深构图，左侧铁楼梯，右侧霓虹灯牌墙',
          lighting: '雨夜低照度侧逆光，湿润柏油路镜面反光',
          colorTone: '青蓝冷调为主，玫红与琥珀高光点缀',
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
    if (['script', 'image', 'video'].includes(curr.type)) {
      curr.data.stale = true;
      curr.data.staleReason = reason;
      curr.data.staleAt = nowIso;
      const by = Array.isArray(curr.data.staleBy) ? curr.data.staleBy.slice() : [];
      if (!by.includes(sourceNodeId)) by.push(sourceNodeId);
      curr.data.staleBy = by;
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
      lockChecklist: n.data?.lockChecklist || null,
      lockNotes: n.data?.lockNotes || '',
      passportId: n.data?.passportId || '',
      imageUrl: n.data?.imageUrl || '',
      stale: Boolean(n.data?.stale),
    }));

  const referenceLinks = [];
  const staleNodes = [];
  for (const n of nodes) {
    const slots = collectReferenceSlotsForNode(nodes, edges, n.id);
    if (slots.length > 0) {
      referenceLinks.push({
        targetNodeId: n.id,
        targetType: n.type,
        targetTitle: n.title || n.id,
        slots: slots.map((s) => ({ nodeId: s.nodeId, type: s.type, slot: s.slot, locked: s.locked })),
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
      } else {
        characters.push({
          id,
          name: rn.title,
          stage: 'base',
          visualSummary: summary,
          voiceId: '',
          refAudioPath: '',
          voiceMode: 'native',
          defaultStyle: '',
        });
      }
    } else if (rn.type === 'scene_card') {
      const id = String(rn.passportId || rn.id);
      const existing = scenes.find((s) => s.id === id);
      const lighting = rn.lockChecklist?.lighting || '';
      if (existing) {
        existing.name = rn.title;
        if (lighting) existing.lighting = lighting;
      } else {
        scenes.push({
          id,
          name: rn.title,
          stage: 'base',
          lighting,
          timeOfDay: '',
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
