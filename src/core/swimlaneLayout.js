/* ReelNode - src/core/swimlaneLayout.js
 * Lightweight, zero-dependency stage-based swimlane layered auto-layout.
 */

export const SWIMLANE_GRID_SIZE = 16;

export const SWIMLANE_COLUMNS = [
  { id: 'character', label: '角色卡列', minWidth: 320, accent: '#f472b6' },
  { id: 'scene', label: '场景卡列', minWidth: 320, accent: '#38bdf8' },
  { id: 'script', label: '剧本分镜列', minWidth: 660, accent: '#8b5cf6' },
  { id: 'keyframe', label: '首帧列', minWidth: 320, accent: '#6366f1' },
  { id: 'video', label: '视频列', minWidth: 320, accent: '#06b6d4' },
  { id: 'compose', label: '合成列', minWidth: 320, accent: '#f43f5e' },
];

export const DEFAULT_NODE_WIDTHS = {
  script: 620,
  text: 268,
  image: 276,
  video: 280,
  audio: 268,
  compose: 290,
  export: 290,
  timeline: 290,
  character_card: 272,
  scene_card: 280,
  turnaround_4: 320,
  anchor_grid: 340,
};

export const DEFAULT_NODE_HEIGHTS = {
  script: 320,
  text: 240,
  image: 320,
  video: 320,
  audio: 200,
  compose: 230,
  export: 230,
  timeline: 230,
  character_card: 380,
  scene_card: 410,
  turnaround_4: 320,
  anchor_grid: 320,
};

export const SWIMLANE_LAYOUT_DEFAULTS = {
  gridSize: SWIMLANE_GRID_SIZE,
  originX: 32,
  originY: 32,
  colGap: 64,
  lanePadX: 16,
  headerHeight: 48,
  nodeStartOffsetY: 64,
  rowGap: 32,
  lanePadBottom: 32,
};

export function snapToGrid(value, gridSize = SWIMLANE_GRID_SIZE) {
  const n = Number(value) || 0;
  const g = Math.max(1, Number(gridSize) || SWIMLANE_GRID_SIZE);
  return Math.round(n / g) * g;
}

export function snapUpToGrid(value, gridSize = SWIMLANE_GRID_SIZE) {
  const n = Number(value) || 0;
  const g = Math.max(1, Number(gridSize) || SWIMLANE_GRID_SIZE);
  return Math.ceil(n / g) * g;
}

export function getSwimlaneColumnId(nodeOrType) {
  const isObj = nodeOrType && typeof nodeOrType === 'object';
  const type = String(isObj ? nodeOrType.type : nodeOrType || '').toLowerCase();
  const data = isObj && nodeOrType.data ? nodeOrType.data : {};
  const textHint = isObj ? `${nodeOrType.title || ''} ${data.slotTag || ''} ${data.mode || ''} ${data.kind || ''}` : '';

  if (type === 'character_card' || type === 'turnaround_4') return 'character';
  if (type === 'scene_card') return 'scene';
  if (type === 'anchor_grid') {
    if (data.mode === 'scene' || data.kind === 'scene' || /场景|scene|9宫格|九宫格/i.test(textHint)) {
      return 'scene';
    }
    return 'character';
  }
  if (type === 'script' || type === 'storyboard' || type === 'text' || type === 'prompt') return 'script';
  if (type === 'image' || type === 'keyframe' || type === 'frame') return 'keyframe';
  if (type === 'video' || type === 'clip') return 'video';
  if (type === 'compose' || type === 'export' || type === 'timeline' || type === 'audio' || type === 'output') return 'compose';
  return 'compose';
}

export function getSwimlaneColumnIndex(nodeOrType) {
  const id = getSwimlaneColumnId(nodeOrType);
  const idx = SWIMLANE_COLUMNS.findIndex((c) => c.id === id);
  return idx >= 0 ? idx : SWIMLANE_COLUMNS.length - 1;
}

export function estimateNodeBox(node, measureFn = null) {
  if (typeof measureFn === 'function') {
    const m = measureFn(node);
    if (m && Number(m.w) > 0 && Number(m.h) > 0) {
      return { w: Number(m.w), h: Number(m.h) };
    }
  }
  const type = String(node?.type || '').toLowerCase();
  return {
    w: DEFAULT_NODE_WIDTHS[type] || 280,
    h: DEFAULT_NODE_HEIGHTS[type] || 240,
  };
}

export function boxesOverlap(a, b, padding = 0) {
  return !(
    a.x + a.w + padding <= b.x ||
    b.x + b.w + padding <= a.x ||
    a.y + a.h + padding <= b.y ||
    b.y + b.h + padding <= a.y
  );
}

export function buildBezierEdgePath(p1, p2) {
  const x1 = Number(p1?.x) || 0;
  const y1 = Number(p1?.y) || 0;
  const x2 = Number(p2?.x) || 0;
  const y2 = Number(p2?.y) || 0;
  const span = x2 - x1;
  const dx = span >= 0 ? Math.max(64, Math.abs(span) * 0.5) : Math.max(96, Math.min(180, Math.abs(span) * 0.35 + 64));
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

export function computeSwimlaneMetrics(nodes = [], options = {}) {
  const cfg = { ...SWIMLANE_LAYOUT_DEFAULTS, ...options };
  const measureFn = options.measureFn || null;
  const maxWidths = SWIMLANE_COLUMNS.map((c) => c.minWidth);

  for (const node of nodes || []) {
    const colIdx = getSwimlaneColumnIndex(node);
    const { w } = estimateNodeBox(node, measureFn);
    const needed = snapUpToGrid(w + cfg.lanePadX * 2, cfg.gridSize);
    if (needed > maxWidths[colIdx]) maxWidths[colIdx] = needed;
  }

  let curX = snapToGrid(cfg.originX, cfg.gridSize);
  const columns = SWIMLANE_COLUMNS.map((col, idx) => {
    const width = snapUpToGrid(maxWidths[idx], cfg.gridSize);
    const out = {
      id: col.id,
      label: col.label,
      accent: col.accent,
      index: idx,
      x: curX,
      y: snapToGrid(cfg.originY, cfg.gridSize),
      width,
      headerHeight: cfg.headerHeight,
      nodeX: snapToGrid(curX + cfg.lanePadX, cfg.gridSize),
      nodeStartY: snapToGrid(cfg.originY + cfg.nodeStartOffsetY, cfg.gridSize),
    };
    curX = snapToGrid(curX + width + cfg.colGap, cfg.gridSize);
    return out;
  });

  return columns;
}

export function computeSwimlaneLayout(nodes = [], options = {}) {
  const cfg = { ...SWIMLANE_LAYOUT_DEFAULTS, ...options };
  const measureFn = options.measureFn || null;
  const list = Array.isArray(nodes) ? nodes : [];
  const columns = computeSwimlaneMetrics(list, { ...cfg, measureFn });
  const colY = columns.map((c) => c.nodeStartY);
  const colCounts = columns.map(() => 0);

  // Stable order: preserve existing vertical intent when nodes share a column
  const buckets = columns.map(() => []);
  list.forEach((node, idx) => {
    const colIdx = getSwimlaneColumnIndex(node);
    buckets[colIdx].push({ node, idx });
  });

  const positions = new Map();
  buckets.forEach((bucket, colIdx) => {
    const col = columns[colIdx];
    bucket.sort((a, b) => {
      const ay = Number.isFinite(Number(a.node.y)) ? Number(a.node.y) : a.idx;
      const by = Number.isFinite(Number(b.node.y)) ? Number(b.node.y) : b.idx;
      if (ay !== by) return ay - by;
      return a.idx - b.idx;
    });
    bucket.forEach(({ node }) => {
      const { w, h } = estimateNodeBox(node, measureFn);
      const x = snapToGrid(col.x + Math.max(cfg.lanePadX, (col.width - w) / 2), cfg.gridSize);
      const y = snapToGrid(colY[colIdx], cfg.gridSize);
      positions.set(node.id, { x, y, w, h, colId: col.id, colIndex: colIdx });
      colY[colIdx] = snapUpToGrid(y + h + cfg.rowGap, cfg.gridSize);
      colCounts[colIdx] += 1;
    });
  });

  const maxColBottom = Math.max(
    cfg.originY + cfg.nodeStartOffsetY + 320,
    ...colY.map((y) => y - cfg.rowGap + cfg.lanePadBottom)
  );
  const laneHeight = snapUpToGrid(maxColBottom - cfg.originY, cfg.gridSize);

  const lanes = columns.map((c, idx) => ({
    ...c,
    height: laneHeight,
    count: colCounts[idx],
  }));

  return { positions, lanes, gridSize: cfg.gridSize };
}

export function findNextFreeSlot(nodeOrType, existingNodes = [], options = {}) {
  const cfg = { ...SWIMLANE_LAYOUT_DEFAULTS, ...options };
  const measureFn = options.measureFn || null;
  const targetNode = typeof nodeOrType === 'object' ? nodeOrType : { type: nodeOrType };
  const list = Array.isArray(existingNodes) ? existingNodes : [];
  const allForMetrics = [...list, targetNode];
  const columns = computeSwimlaneMetrics(allForMetrics, { ...cfg, measureFn });
  const colIdx = getSwimlaneColumnIndex(targetNode);
  const col = columns[colIdx];
  const size = estimateNodeBox(targetNode, measureFn);

  const x = snapToGrid(col.x + Math.max(cfg.lanePadX, (col.width - size.w) / 2), cfg.gridSize);
  const occupied = list.map((n) => {
    const ns = estimateNodeBox(n, measureFn);
    return { x: Number(n.x) || 0, y: Number(n.y) || 0, w: ns.w, h: ns.h };
  });

  let y = col.nodeStartY;
  for (let i = 0; i < 100; i += 1) {
    const candidate = { x, y, w: size.w, h: size.h };
    const hit = occupied.find((b) => boxesOverlap(candidate, b, 12));
    if (!hit) break;
    y = snapUpToGrid(hit.y + hit.h + cfg.rowGap, cfg.gridSize);
  }

  return { x: snapToGrid(x, cfg.gridSize), y: snapToGrid(y, cfg.gridSize), colId: col.id, colIndex: colIdx };
}

export function computeFitView(nodes = [], viewportWidth = 1280, viewportHeight = 720, options = {}) {
  const measureFn = options.measureFn || null;
  const padding = Number.isFinite(Number(options.padding)) ? Number(options.padding) : 28;
  const minZoom = Number.isFinite(Number(options.minZoom)) ? Number(options.minZoom) : 0.12;
  const maxZoom = Number.isFinite(Number(options.maxZoom)) ? Number(options.maxZoom) : 1.15;
  const includeLanes = options.lanes || null;

  if (!nodes || nodes.length === 0) {
    return { x: 40, y: 40, zoom: 0.9 };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const n of nodes) {
    const { w, h } = estimateNodeBox(n, measureFn);
    const nx = Number(n.x) || 0;
    const ny = Number(n.y) || 0;
    if (nx < minX) minX = nx;
    if (ny < minY) minY = ny;
    if (nx + w > maxX) maxX = nx + w;
    if (ny + h > maxY) maxY = ny + h;
  }

  if (Array.isArray(includeLanes) && includeLanes.length > 0) {
    for (const lane of includeLanes) {
      if (lane.x < minX) minX = lane.x;
      if (lane.y < minY) minY = lane.y;
      if (lane.x + lane.width > maxX) maxX = lane.x + lane.width;
      if (lane.y + lane.height > maxY) maxY = lane.y + lane.height;
    }
  }

  const contentW = Math.max(1, maxX - minX);
  const contentH = Math.max(1, maxY - minY);
  const availW = Math.max(64, viewportWidth - padding * 2);
  const availH = Math.max(64, viewportHeight - padding * 2);

  const rawZoom = Math.min(availW / contentW, availH / contentH);
  const zoom = Math.max(minZoom, Math.min(maxZoom, Number(rawZoom.toFixed(4))));

  const x = Math.round((viewportWidth - contentW * zoom) / 2 - minX * zoom);
  const y = Math.round((viewportHeight - contentH * zoom) / 2 - minY * zoom);

  return { x, y, zoom };
}
