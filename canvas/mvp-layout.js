/* ReelNode MVP - mvp-layout.js
 * Lightweight, zero-dependency stage-based swimlane layered auto-layout.
 * Mirrors src/core/swimlaneLayout.js for classic browser scripts.
 */
'use strict';

const SWIMLANE_GRID_SIZE = 16;

const SWIMLANE_COLUMNS = [
  { id: 'character', label: '角色卡列', minWidth: 320, accent: '#f472b6' },
  { id: 'scene', label: '场景卡列', minWidth: 320, accent: '#38bdf8' },
  { id: 'script', label: '剧本分镜列', minWidth: 660, accent: '#8b5cf6' },
  { id: 'keyframe', label: '首帧列', minWidth: 320, accent: '#6366f1' },
  { id: 'video', label: '视频列', minWidth: 320, accent: '#06b6d4' },
  { id: 'compose', label: '合成列', minWidth: 320, accent: '#f43f5e' },
];

const DEFAULT_NODE_HEIGHTS = {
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
  prop_card: 340,
  turnaround_4: 320,
  anchor_grid: 320,
};

const SWIMLANE_LAYOUT_DEFAULTS = {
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

function snapToGridVal(value, gridSize = SWIMLANE_GRID_SIZE) {
  const n = Number(value) || 0;
  const g = Math.max(1, Number(gridSize) || SWIMLANE_GRID_SIZE);
  return Math.round(n / g) * g;
}

function snapUpToGridVal(value, gridSize = SWIMLANE_GRID_SIZE) {
  const n = Number(value) || 0;
  const g = Math.max(1, Number(gridSize) || SWIMLANE_GRID_SIZE);
  return Math.ceil(n / g) * g;
}

function getSwimlaneColumnId(nodeOrType) {
  const isObj = nodeOrType && typeof nodeOrType === 'object';
  const type = String(isObj ? nodeOrType.type : nodeOrType || '').toLowerCase();
  const data = isObj && nodeOrType.data ? nodeOrType.data : {};
  const textHint = isObj ? `${nodeOrType.title || ''} ${data.slotTag || ''} ${data.mode || ''} ${data.kind || ''}` : '';

  if (type === 'character_card' || type === 'turnaround_4') return 'character';
  if (type === 'scene_card' || type === 'prop_card') return 'scene';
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

function getSwimlaneColumnIndex(nodeOrType) {
  const id = getSwimlaneColumnId(nodeOrType);
  const idx = SWIMLANE_COLUMNS.findIndex((c) => c.id === id);
  return idx >= 0 ? idx : SWIMLANE_COLUMNS.length - 1;
}

function measureNodeBox(node) {
  const el = node && node.id ? document.getElementById(`node-${node.id}`) : null;
  const isVirtualized = Boolean(el && el.dataset && el.dataset.virtualized === 'true');
  const meta = (typeof NODE_META !== 'undefined' && NODE_META[node?.type]) ? NODE_META[node.type] : null;
  const fallbackW = meta ? meta.width : 280;
  const fallbackH = DEFAULT_NODE_HEIGHTS[node?.type] || 240;
  return {
    w: !isVirtualized && el && el.offsetWidth > 0 ? el.offsetWidth : fallbackW,
    h: !isVirtualized && el && el.offsetHeight > 0 ? el.offsetHeight : fallbackH,
  };
}

/**
 * 将 CSS translate 形式的视口（state.viewport.x/y/zoom）换算为世界坐标矩形，
 * 与 src/core/canvasVirtualization.js 的 computeViewportWorldRect 语义保持一致。
 */
function computeCanvasWorldViewportRect(viewport, screenWidth, screenHeight) {
  const vp = viewport && typeof viewport === 'object' ? viewport : { x: 0, y: 0, zoom: 1 };
  const zoom = Number(vp.zoom);
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const vw = Math.max(0, Number(screenWidth) || 0);
  const vh = Math.max(0, Number(screenHeight) || 0);
  const worldX = -(Number(vp.x) || 0) / safeZoom;
  const worldY = -(Number(vp.y) || 0) / safeZoom;
  const worldW = vw / safeZoom;
  const worldH = vh / safeZoom;
  return {
    x: worldX,
    y: worldY,
    width: worldW,
    height: worldH,
    right: worldX + worldW,
    bottom: worldY + worldH,
    centerX: worldX + worldW / 2,
    centerY: worldY + worldH / 2,
    zoom: safeZoom,
  };
}

function aabbOverlap(a, b, padding = 0) {
  return !(
    a.x + a.w + padding <= b.x ||
    b.x + b.w + padding <= a.x ||
    a.y + a.h + padding <= b.y ||
    b.y + b.h + padding <= a.y
  );
}

function buildBezierEdgePath(p1, p2) {
  const x1 = Number(p1 && p1.x) || 0;
  const y1 = Number(p1 && p1.y) || 0;
  const x2 = Number(p2 && p2.x) || 0;
  const y2 = Number(p2 && p2.y) || 0;
  const span = x2 - x1;
  const dx = span >= 0 ? Math.max(64, Math.abs(span) * 0.5) : Math.max(96, Math.min(180, Math.abs(span) * 0.35 + 64));
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

function computeSwimlaneMetrics(nodes = [], options = {}) {
  const cfg = Object.assign({}, SWIMLANE_LAYOUT_DEFAULTS, options);
  const maxWidths = SWIMLANE_COLUMNS.map((c) => c.minWidth);

  (nodes || []).forEach((node) => {
    const colIdx = getSwimlaneColumnIndex(node);
    const size = measureNodeBox(node);
    const needed = snapUpToGridVal(size.w + cfg.lanePadX * 2, cfg.gridSize);
    if (needed > maxWidths[colIdx]) maxWidths[colIdx] = needed;
  });

  let curX = snapToGridVal(cfg.originX, cfg.gridSize);
  return SWIMLANE_COLUMNS.map((col, idx) => {
    const width = snapUpToGridVal(maxWidths[idx], cfg.gridSize);
    const out = {
      id: col.id,
      label: col.label,
      accent: col.accent,
      index: idx,
      x: curX,
      y: snapToGridVal(cfg.originY, cfg.gridSize),
      width,
      headerHeight: cfg.headerHeight,
      nodeX: snapToGridVal(curX + cfg.lanePadX, cfg.gridSize),
      nodeStartY: snapToGridVal(cfg.originY + cfg.nodeStartOffsetY, cfg.gridSize),
    };
    curX = snapToGridVal(curX + width + cfg.colGap, cfg.gridSize);
    return out;
  });
}

function computeSwimlaneLayout(nodes = [], options = {}) {
  const cfg = Object.assign({}, SWIMLANE_LAYOUT_DEFAULTS, options);
  const list = Array.isArray(nodes) ? nodes : [];
  const columns = computeSwimlaneMetrics(list, cfg);
  const colY = columns.map((c) => c.nodeStartY);
  const colCounts = columns.map(() => 0);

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
      const size = measureNodeBox(node);
      const x = snapToGridVal(col.x + Math.max(cfg.lanePadX, (col.width - size.w) / 2), cfg.gridSize);
      const y = snapToGridVal(colY[colIdx], cfg.gridSize);
      positions.set(node.id, { x, y, w: size.w, h: size.h, colId: col.id, colIndex: colIdx });
      colY[colIdx] = snapUpToGridVal(y + size.h + cfg.rowGap, cfg.gridSize);
      colCounts[colIdx] += 1;
    });
  });

  const maxColBottom = Math.max(
    cfg.originY + cfg.nodeStartOffsetY + 320,
    ...colY.map((y) => y - cfg.rowGap + cfg.lanePadBottom)
  );
  const laneHeight = snapUpToGridVal(maxColBottom - cfg.originY, cfg.gridSize);

  const lanes = columns.map((c, idx) => Object.assign({}, c, {
    height: laneHeight,
    count: colCounts[idx],
  }));

  return { positions, lanes, gridSize: cfg.gridSize };
}

function findNextFreeSwimlaneSlot(nodeOrType, existingNodes = [], options = {}) {
  const cfg = Object.assign({}, SWIMLANE_LAYOUT_DEFAULTS, options);
  const targetNode = typeof nodeOrType === 'object' ? nodeOrType : { type: nodeOrType };
  const list = Array.isArray(existingNodes) ? existingNodes : [];
  const columns = computeSwimlaneMetrics(list.concat([targetNode]), cfg);
  const colIdx = getSwimlaneColumnIndex(targetNode);
  const col = columns[colIdx];
  const size = measureNodeBox(targetNode);

  const x = snapToGridVal(col.x + Math.max(cfg.lanePadX, (col.width - size.w) / 2), cfg.gridSize);
  const occupied = list.map((n) => {
    const ns = measureNodeBox(n);
    return { x: Number(n.x) || 0, y: Number(n.y) || 0, w: ns.w, h: ns.h };
  });

  let y = col.nodeStartY;
  for (let i = 0; i < 100; i += 1) {
    const candidate = { x, y, w: size.w, h: size.h };
    const hit = occupied.find((b) => aabbOverlap(candidate, b, 12));
    if (!hit) break;
    y = snapUpToGridVal(hit.y + hit.h + cfg.rowGap, cfg.gridSize);
  }

  return { x: snapToGridVal(x, cfg.gridSize), y: snapToGridVal(y, cfg.gridSize), colId: col.id, colIndex: colIdx };
}

function computeFitViewForCanvas(nodes = [], lanes = null, options = {}) {
  const vpEl = document.getElementById('viewport');
  const rect = vpEl ? vpEl.getBoundingClientRect() : { width: 1280, height: 720 };
  const viewportWidth = Math.max(200, rect.width || window.innerWidth || 1280);
  const viewportHeight = Math.max(200, rect.height || window.innerHeight || 720);
  const padding = Number.isFinite(Number(options.padding)) ? Number(options.padding) : 24;
  const minZoom = Number.isFinite(Number(options.minZoom)) ? Number(options.minZoom) : 0.12;
  const maxZoom = Number.isFinite(Number(options.maxZoom)) ? Number(options.maxZoom) : 1.05;

  if (!nodes || nodes.length === 0) return { x: 40, y: 40, zoom: 0.9 };

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  nodes.forEach((n) => {
    const size = measureNodeBox(n);
    const nx = Number(n.x) || 0;
    const ny = Number(n.y) || 0;
    if (nx < minX) minX = nx;
    if (ny < minY) minY = ny;
    if (nx + size.w > maxX) maxX = nx + size.w;
    if (ny + size.h > maxY) maxY = ny + size.h;
  });

  if (Array.isArray(lanes) && lanes.length > 0) {
    lanes.forEach((lane) => {
      if (lane.x < minX) minX = lane.x;
      if (lane.y < minY) minY = lane.y;
      if (lane.x + lane.width > maxX) maxX = lane.x + lane.width;
      if (lane.y + lane.height > maxY) maxY = lane.y + lane.height;
    });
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

function renderSwimlanes() {
  const layer = document.getElementById('swimlanesLayer');
  if (!layer) return;
  const layout = computeSwimlaneLayout(state.nodes);
  layer.innerHTML = layout.lanes.map((lane) => `
    <div class="swimlane-band" data-lane="${lane.id}" style="left:${lane.x}px;top:${lane.y}px;width:${lane.width}px;height:${lane.height}px;--lane-accent:${lane.accent};">
      <div class="swimlane-header">
        <span class="swimlane-dot" style="background:${lane.accent};"></span>
        <span class="swimlane-title">${lane.label}</span>
        <span class="swimlane-count">${lane.count}</span>
      </div>
    </div>
  `).join('');
}

function fitCanvasView(lanesOverride = null) {
  const layout = lanesOverride ? { lanes: lanesOverride } : computeSwimlaneLayout(state.nodes);
  state.viewport = computeFitViewForCanvas(state.nodes, layout.lanes);
  applyViewport();
  saveLocal();
}

function applySwimlaneLayout({ recordHistory = true, silent = false } = {}) {
  if (recordHistory && typeof pushHistory === 'function') pushHistory();
  const layout = computeSwimlaneLayout(state.nodes);
  state.nodes.forEach((n) => {
    const pos = layout.positions.get(n.id);
    if (pos) {
      n.x = pos.x;
      n.y = pos.y;
    }
  });
  renderAll();
  // Re-measure with actual DOM node heights so zero AABB overlap is guaranteed
  const measured = computeSwimlaneLayout(state.nodes);
  state.nodes.forEach((n) => {
    const pos = measured.positions.get(n.id);
    if (pos) {
      n.x = pos.x;
      n.y = pos.y;
    }
  });
  renderSwimlanes();
  renderGroups();
  renderNodes({ preserveFocus: true });
  renderEdges();
  fitCanvasView(measured.lanes);
  renderMinimap();
  if (!silent) {
    if (typeof logActivity === 'function') logActivity('已完成泳道分层自动排版 (LR) 并自适应视图');
    if (typeof toast === 'function') toast('已完成泳道自动排版');
  }
}
