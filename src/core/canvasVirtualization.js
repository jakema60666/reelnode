/**
 * ReelNode - canvasVirtualization.js
 * 大画布视口虚拟化（纯函数、ESM、零依赖、不可变深冻结）。
 *
 * 职责：
 * 1. 按视口把节点分 visible / near（overscan）/ offscreen 三区。
 * 2. 首屏挂载数受限：initial mount 不超过 maxInitialMount，
 *    300 节点画布也不会一帧全挂。
 * 3. 视口外节点只出缩略图占位（thumbnail placeholder），不加载完整媒体；
 *    剩余节点按距视口中心远近分批给出挂载计划（batches），
 *    全部批次合起来恰好覆盖每个节点一次。
 */

export const CANVAS_VIRTUALIZATION_SCHEMA_VERSION = '1.0.0';

export const DEFAULT_MAX_INITIAL_MOUNT = 60;
export const DEFAULT_BATCH_SIZE = 40;
export const DEFAULT_OVERSCAN_PX = 400;

export const CANVAS_ZONES = Object.freeze(['visible', 'near', 'offscreen']);

export const CANVAS_VIRTUALIZATION_ERROR_CODES = Object.freeze({
  INVALID_INPUT: 'INVALID_INPUT',
  DUPLICATE_NODE: 'DUPLICATE_NODE',
  INVALID_NODE: 'INVALID_NODE',
  INVALID_VIEWPORT: 'INVALID_VIEWPORT',
});

function fail(code, message) {
  const err = new TypeError(message);
  err.code = code;
  throw err;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanString(value) {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
    return Object.freeze(value);
  }
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function finiteNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function positiveInt(value, fallback) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= 1 ? n : fallback;
}

/**
 * 视口世界坐标矩形：viewport.x/y 是世界坐标原点，
 * width/height 是屏幕像素，zoom 把屏幕尺寸换算成世界尺寸。
 */
export function computeViewportWorldRect(viewport = {}) {
  if (!isPlainObject(viewport)) {
    fail(CANVAS_VIRTUALIZATION_ERROR_CODES.INVALID_VIEWPORT, 'viewport must be an object');
  }
  const width = finiteNumber(viewport.width, NaN);
  const height = finiteNumber(viewport.height, NaN);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 0 || height < 0) {
    fail(CANVAS_VIRTUALIZATION_ERROR_CODES.INVALID_VIEWPORT, 'viewport width/height must be non-negative numbers');
  }
  const zoom = finiteNumber(viewport.zoom, 1);
  const safeZoom = zoom > 0 ? zoom : 1;
  const x = finiteNumber(viewport.x, 0);
  const y = finiteNumber(viewport.y, 0);
  const worldWidth = width / safeZoom;
  const worldHeight = height / safeZoom;
  return deepFreeze({
    x,
    y,
    width: worldWidth,
    height: worldHeight,
    right: x + worldWidth,
    bottom: y + worldHeight,
    centerX: x + worldWidth / 2,
    centerY: y + worldHeight / 2,
    zoom: safeZoom,
  });
}

function expandRect(rect, overscanWorld) {
  return {
    x: rect.x - overscanWorld,
    y: rect.y - overscanWorld,
    right: rect.right + overscanWorld,
    bottom: rect.bottom + overscanWorld,
  };
}

function rectsIntersect(a, b) {
  return a.x < b.right && a.right > b.x && a.y < b.bottom && a.bottom > b.y;
}

function normalizeNode(raw, index) {
  if (!isPlainObject(raw)) {
    fail(CANVAS_VIRTUALIZATION_ERROR_CODES.INVALID_NODE, `node at index ${index} must be an object`);
  }
  const id = cleanString(raw.id ?? raw.nodeId);
  if (!id) fail(CANVAS_VIRTUALIZATION_ERROR_CODES.INVALID_NODE, `node at index ${index} requires id`);
  const position = isPlainObject(raw.position) ? raw.position : {};
  const x = finiteNumber(raw.x ?? position.x, NaN);
  const y = finiteNumber(raw.y ?? position.y, NaN);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    fail(CANVAS_VIRTUALIZATION_ERROR_CODES.INVALID_NODE, `node ${id} requires numeric x/y`);
  }
  const width = Math.max(1, finiteNumber(raw.width, 240));
  const height = Math.max(1, finiteNumber(raw.height, 160));
  return {
    id,
    kind: cleanString(raw.kind ?? raw.type) || 'node',
    label: cleanString(raw.label ?? raw.title ?? raw.name) || id,
    x,
    y,
    width,
    height,
    right: x + width,
    bottom: y + height,
    centerX: x + width / 2,
    centerY: y + height / 2,
    selected: raw.selected === true,
    focused: raw.focused === true,
    editing: raw.editing === true,
    edgeEndpoint: raw.edgeEndpoint === true,
    pinned: raw.pinned === true,
    thumbnailUrl: cleanString(raw.thumbnailUrl) || null,
  };
}

function thumbnailDescriptor(node) {
  return {
    mode: 'thumbnail_placeholder',
    placeholderKind: node.thumbnailUrl ? 'thumbnail' : 'skeleton',
    url: node.thumbnailUrl,
    mediaLoaded: false,
    fullMediaLoaded: false,
    label: node.label,
    kind: node.kind,
  };
}

function zoneOf(node, visibleRect, nearRect) {
  if (rectsIntersect(node, visibleRect)) return 'visible';
  if (rectsIntersect(node, nearRect)) return 'near';
  return 'offscreen';
}

const ZONE_RANK = Object.freeze({ visible: 0, near: 1, offscreen: 2 });

/**
 * 生成虚拟化计划。
 * input: { nodes, viewport, overscanPx?, maxInitialMount?, batchSize? }
 * - mounted：首屏真正挂载的节点（visible 优先，其次 near），数量受限。
 * - placeholders：其余节点全部以缩略图占位呈现，完整媒体不加载。
 * - batches：batch 0 = 首屏挂载；后续批次按优先级分批，
 *   mountOn=viewport_approach（near）或 idle（offscreen）。
 */
export function planCanvasVirtualization(input = {}) {
  if (!isPlainObject(input)) {
    fail(CANVAS_VIRTUALIZATION_ERROR_CODES.INVALID_INPUT, 'planCanvasVirtualization input must be an object');
  }
  const rawNodes = input.nodes ?? [];
  if (!Array.isArray(rawNodes)) {
    fail(CANVAS_VIRTUALIZATION_ERROR_CODES.INVALID_INPUT, 'nodes must be an array');
  }
  const viewportRect = computeViewportWorldRect(input.viewport ?? {});
  const overscanPx = Math.max(0, finiteNumber(input.overscanPx, DEFAULT_OVERSCAN_PX));
  const overscanWorld = overscanPx / viewportRect.zoom;
  const nearRect = expandRect(viewportRect, overscanWorld);
  const maxInitialMount = positiveInt(input.maxInitialMount, DEFAULT_MAX_INITIAL_MOUNT);
  const batchSize = positiveInt(input.batchSize, DEFAULT_BATCH_SIZE);

  const seen = new Set();
  const nodes = rawNodes.map((raw, index) => {
    const node = normalizeNode(raw, index);
    if (seen.has(node.id)) {
      fail(CANVAS_VIRTUALIZATION_ERROR_CODES.DUPLICATE_NODE, `duplicate node id: ${node.id}`);
    }
    seen.add(node.id);
    const zone = zoneOf(node, viewportRect, nearRect);
    const dx = node.centerX - viewportRect.centerX;
    const dy = node.centerY - viewportRect.centerY;
    const keepCritical = node.focused || node.editing || node.selected;
    const priorityBoost = keepCritical || node.edgeEndpoint || node.pinned;
    return {
      ...node,
      zone,
      distanceToViewportCenter: Math.sqrt(dx * dx + dy * dy),
      keepCritical,
      priorityBoost,
    };
  });

  // 优先级：focused/editing/selected 最前，其次 edgeEndpoint/pinned，然后 visible > near > offscreen，
  // 同区按距视口中心距离，最后按 id 保证确定性。
  const prioritized = [...nodes].sort((a, b) => {
    if (a.keepCritical !== b.keepCritical) return a.keepCritical ? -1 : 1;
    if (a.priorityBoost !== b.priorityBoost) return a.priorityBoost ? -1 : 1;
    if (ZONE_RANK[a.zone] !== ZONE_RANK[b.zone]) return ZONE_RANK[a.zone] - ZONE_RANK[b.zone];
    if (a.distanceToViewportCenter !== b.distanceToViewportCenter) {
      return a.distanceToViewportCenter - b.distanceToViewportCenter;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  // 首屏只从 visible/near 里取（外加 priorityBoost 的 offscreen 节点，
  // 保证选中/编辑中/连线端点节点不被虚拟化掉），且默认总数不超过 maxInitialMount。
  // 当 preserveProtected=true 时，即使受保护节点总数超过 maxInitialMount 也不裁掉它们。
  const preserveProtected = input.preserveProtected === true;
  const initialCandidates = prioritized.filter((node) => node.zone !== 'offscreen' || node.priorityBoost);
  const initial = preserveProtected
    ? prioritized.filter((node) => node.priorityBoost).concat(
      initialCandidates.filter((node) => !node.priorityBoost).slice(
        0,
        Math.max(0, maxInitialMount - prioritized.filter((node) => node.priorityBoost).length),
      ),
    )
    : initialCandidates.slice(0, maxInitialMount);
  const initialIds = new Set(initial.map((node) => node.id));
  const deferred = prioritized.filter((node) => !initialIds.has(node.id));

  const mounted = initial.map((node) => ({
    nodeId: node.id,
    kind: node.kind,
    label: node.label,
    mode: 'mounted',
    zone: node.zone,
    batchIndex: 0,
    bounds: { x: node.x, y: node.y, width: node.width, height: node.height },
    thumbnail: thumbnailDescriptor(node),
  }));

  const placeholders = deferred.map((node, index) => ({
    nodeId: node.id,
    kind: node.kind,
    label: node.label,
    mode: 'placeholder',
    zone: node.zone,
    batchIndex: 1 + Math.floor(index / batchSize),
    bounds: { x: node.x, y: node.y, width: node.width, height: node.height },
    thumbnail: thumbnailDescriptor(node),
  }));

  const batches = [
    {
      index: 0,
      mode: 'initial',
      mountOn: 'immediate',
      nodeIds: initial.map((node) => node.id),
      count: initial.length,
    },
  ];
  for (let start = 0; start < deferred.length; start += batchSize) {
    const chunk = deferred.slice(start, start + batchSize);
    batches.push({
      index: batches.length,
      mode: 'deferred',
      mountOn: chunk.some((node) => node.zone === 'near' || node.zone === 'visible')
        ? 'viewport_approach'
        : 'idle',
      nodeIds: chunk.map((node) => node.id),
      count: chunk.length,
    });
  }

  const visibleCount = nodes.filter((node) => node.zone === 'visible').length;
  const nearCount = nodes.filter((node) => node.zone === 'near').length;
  const offscreenCount = nodes.filter((node) => node.zone === 'offscreen').length;

  return deepFreeze({
    schemaVersion: CANVAS_VIRTUALIZATION_SCHEMA_VERSION,
    viewportWorldRect: viewportRect,
    overscanPx,
    maxInitialMount,
    batchSize,
    mounted,
    placeholders,
    batches,
    summary: {
      totalNodes: nodes.length,
      visibleCount,
      nearCount,
      offscreenCount,
      initialMountCount: mounted.length,
      placeholderCount: placeholders.length,
      batchCount: batches.length,
      initialMountCapped: initialCandidates.length > maxInitialMount,
    },
  });
}

export const planMountBatches = planCanvasVirtualization;

/**
 * 单节点是否落在视口（+overscan）内，供滚动时增量判断。
 */
export function isNodeInViewport(node, viewport, overscanPx = 0) {
  const normalized = normalizeNode(node, 0);
  const rect = computeViewportWorldRect(viewport ?? {});
  const expanded = expandRect(rect, Math.max(0, finiteNumber(overscanPx, 0)) / rect.zoom);
  return rectsIntersect(normalized, expanded);
}
