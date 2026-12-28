/**
 * 核心画布图引擎：环路检测、Kahn 拓扑排序并发调度、剪贴板 ID 重映射、对齐/分布与分组解组。
 */
export const CLIPBOARD_MAGIC = '__reelnode_studio_clip__';
export const CONCURRENCY_LIMITS = { veo: 2, omni: 2, image: 3, tts: 4, default: 2 };

export function wouldCreateCycle(edges, source, target) {
  if (source === target) return true;
  const adj = new Map();
  for (const e of edges) {
    if (!adj.has(e.source)) adj.set(e.source, []);
    adj.get(e.source).push(e.target);
  }
  const visited = new Set();
  const stack = [target];
  while (stack.length > 0) {
    const curr = stack.pop();
    if (curr === source) return true;
    if (visited.has(curr)) continue;
    visited.add(curr);
    for (const nxt of adj.get(curr) || []) stack.push(nxt);
  }
  return false;
}

/**
 * Kahn 拓扑分层排序（返回每一层可并行执行的节点 ID 数组）
 */
export function topoSortLayers(nodes, edges) {
  const inDegree = new Map();
  const adj = new Map();
  const nodeIds = new Set(nodes.map((n) => n.id));
  for (const id of nodeIds) {
    inDegree.set(id, 0);
    adj.set(id, []);
  }
  for (const e of edges) {
    if (!nodeIds.has(e.source) || !nodeIds.has(e.target)) continue;
    adj.get(e.source).push(e.target);
    inDegree.set(e.target, (inDegree.get(e.target) || 0) + 1);
  }
  let queue = [...inDegree.entries()].filter(([, d]) => d === 0).map(([id]) => id);
  const layers = [];
  let visitedCount = 0;
  while (queue.length > 0) {
    layers.push(queue);
    visitedCount += queue.length;
    const nextQueue = [];
    for (const u of queue) {
      for (const v of adj.get(u) || []) {
        const nd = (inDegree.get(v) || 0) - 1;
        inDegree.set(v, nd);
        if (nd === 0) nextQueue.push(v);
      }
    }
    queue = nextQueue;
  }
  if (visitedCount !== nodeIds.size) {
    return { ok: false, error: '工作流存在循环依赖，无法拓扑排序', layers: [] };
  }
  return { ok: true, layers };
}

/**
 * 按并发上限分批调度异步任务，支持 AbortController 与单调 generationRunId 防乱序覆盖
 */
export async function runBatchWithConcurrency({
  items,
  concurrency = 2,
  worker,
  signal,
  runId,
  getCurrentRunId,
  onlyFailedIds = null,
}) {
  const targets = onlyFailedIds ? items.filter((it) => onlyFailedIds.has(it.id)) : items;
  const results = [];
  let idx = 0;
  async function lane() {
    while (idx < targets.length) {
      if (signal?.aborted) break;
      if (getCurrentRunId && runId !== getCurrentRunId()) break;
      const item = targets[idx++];
      try {
        const value = await worker(item, signal);
        if (getCurrentRunId && runId !== getCurrentRunId()) {
          results.push({ id: item.id, status: 'stale' });
        } else {
          results.push({ id: item.id, status: 'ok', value });
        }
      } catch (err) {
        results.push({ id: item.id, status: signal?.aborted ? 'cancelled' : 'failed', error: err?.message || String(err) });
      }
    }
  }
  const laneCount = Math.max(1, Math.min(concurrency, targets.length || 1));
  await Promise.all(Array.from({ length: laneCount }, () => lane()));
  return results;
}

/**
 * 剪贴板序列化与粘贴（重映射全部节点与内部连线 ID，绝不冲突）
 */
export function serializeClipboard(nodes, edges, selectedIds) {
  const selSet = new Set(selectedIds);
  const pickedNodes = nodes.filter((n) => selSet.has(n.id));
  const pickedEdges = edges.filter((e) => selSet.has(e.source) && selSet.has(e.target));
  return JSON.stringify({ magic: CLIPBOARD_MAGIC, version: 1, nodes: pickedNodes, edges: pickedEdges });
}

export function remapClipboardPaste(rawText, offsetX, offsetY, idFactory) {
  let parsed;
  try { parsed = JSON.parse(rawText); } catch { return { ok: false, error: '剪贴板不是有效 JSON' }; }
  if (!parsed || parsed.magic !== CLIPBOARD_MAGIC || !Array.isArray(parsed.nodes)) {
    return { ok: false, error: '剪贴板不是 ReelNode 节点数据' };
  }
  const idMap = new Map();
  const newNodes = parsed.nodes.map((n) => {
    const newId = idFactory(n.type || 'node');
    idMap.set(n.id, newId);
    const x = (n.position ? n.position.x : n.x) + offsetX;
    const y = (n.position ? n.position.y : n.y) + offsetY;
    return {
      ...structuredClone(n),
      id: newId,
      position: { x, y },
      x,
      y,
      parentId: n.parentId && idMap.has(n.parentId) ? idMap.get(n.parentId) : undefined,
    };
  });
  const newEdges = (parsed.edges || [])
    .filter((e) => idMap.has(e.source) && idMap.has(e.target))
    .map((e) => ({
      ...e,
      id: idFactory('edge'),
      source: idMap.get(e.source),
      target: idMap.get(e.target),
    }));
  return { ok: true, newNodes, newEdges, idMap };
}

/**
 * 解组时将子节点相对坐标精确还原为画布绝对坐标
 */
export function ungroupChildren(groupNode, childNodes) {
  const gx = groupNode.position ? groupNode.position.x : (groupNode.x || 0);
  const gy = groupNode.position ? groupNode.position.y : (groupNode.y || 0);
  return childNodes.map((c) => {
    const cx = (c.position ? c.position.x : (c.x || 0)) + gx;
    const cy = (c.position ? c.position.y : (c.y || 0)) + gy;
    const next = { ...c, position: { x: cx, y: cy }, x: cx, y: cy };
    delete next.parentId;
    return next;
  });
}

/**
 * 多选对齐与等距分布算法
 */
export function alignNodes(nodes, mode) {
  if (nodes.length < 2) return nodes;
  const xs = nodes.map((n) => n.x);
  const ys = nodes.map((n) => n.y);
  const widths = nodes.map((n) => n.width || 260);
  const heights = nodes.map((n) => n.height || 180);
  const minX = Math.min(...xs);
  const maxRight = Math.max(...xs.map((x, i) => x + widths[i]));
  const minY = Math.min(...ys);
  const maxBottom = Math.max(...ys.map((y, i) => y + heights[i]));
  const centerX = (minX + maxRight) / 2;
  const centerY = (minY + maxBottom) / 2;

  return nodes.map((n, i) => {
    if (mode === 'left') return { ...n, x: minX };
    if (mode === 'right') return { ...n, x: maxRight - widths[i] };
    if (mode === 'center') return { ...n, x: Math.round(centerX - widths[i] / 2) };
    if (mode === 'top') return { ...n, y: minY };
    if (mode === 'bottom') return { ...n, y: maxBottom - heights[i] };
    if (mode === 'middle') return { ...n, y: Math.round(centerY - heights[i] / 2) };
    return n;
  });
}

export const RUNNABLE_QUEUE_MODALITY_MAP = Object.freeze({
  image: 'image',
  turnaround_4: 'image',
  anchor_grid: 'image',
  video: 'video',
  audio: 'audio',
  text: 'text',
  script: 'text',
});

export function resolveNodeQueueModality(node) {
  if (!node || typeof node !== 'object') return null;
  const type = String(node.type || '').trim().toLowerCase();
  return RUNNABLE_QUEUE_MODALITY_MAP[type] || null;
}

export function isNodeApproved(node) {
  const data = node && typeof node === 'object' && node.data && typeof node.data === 'object' ? node.data : {};
  const agentStatus = String(data.agentStatus || '').trim().toLowerCase();
  const reviewDecision = String(data.reviewDecision || '').trim().toLowerCase();
  const reviewStatus = String(data.reviewStatus || '').trim().toLowerCase();
  return (
    agentStatus === 'done'
    || data.approved === true
    || reviewDecision === 'approve'
    || reviewStatus === 'approved'
  );
}

export function isNodeStaleOrFailed(node) {
  const data = node && typeof node === 'object' && node.data && typeof node.data === 'object' ? node.data : {};
  if (Boolean(data.stale)) return true;
  const agentStatus = String(data.agentStatus || '').trim().toLowerCase();
  const status = String(data.status || '').trim().toLowerCase();
  const lastRunStatus = String(data.lastRunStatus || '').trim().toLowerCase();
  return (
    agentStatus === 'failed'
    || status === 'failed'
    || lastRunStatus === 'failed'
    || data.failed === true
  );
}

function normalizeGraphEdge(edge) {
  if (!edge || typeof edge !== 'object') return null;
  const source = edge.source ?? edge.from;
  const target = edge.target ?? edge.to;
  if (!source || !target) return null;
  return { source: String(source), target: String(target) };
}

/**
 * 规划编组整组重跑计划（纯函数，复用 Kahn topoSortLayers）。
 * - 默认跳过已批准节点（skipApproved !== false），不得绕过审片门禁。
 * - 可选 onlyStaleOrFailed 仅入队 STALE 或失败节点。
 * - 空组 / 环路返回 ok: false 并给出明确原因。
 */
export function planGroupRerun({
  group,
  nodes = [],
  edges = [],
  onlyStaleOrFailed = false,
  skipApproved = true,
} = {}) {
  const emptyResult = (reason, message, extra = {}) => ({
    ok: false,
    reason,
    message,
    error: message,
    groupId: group && group.id ? String(group.id) : '',
    groupLabel: group && group.label ? String(group.label) : '',
    totalGroupNodes: 0,
    orderedNodes: [],
    nodeIds: [],
    layers: [],
    skippedApproved: [],
    skippedNonStale: [],
    skippedNonRunnable: [],
    onlyStaleOrFailed: Boolean(onlyStaleOrFailed),
    skipApproved: skipApproved !== false,
    empty: true,
    confirmMessage: '',
    ...extra,
  });

  if (!group || typeof group !== 'object') {
    return emptyResult('NO_GROUP', '未选中编组，请先选择编组');
  }
  const rawMemberIds = Array.isArray(group.nodeIds) ? group.nodeIds : [];
  if (rawMemberIds.length === 0) {
    return emptyResult('EMPTY_GROUP', `编组「${group.label || group.id || '未命名'}」为空，无可重跑节点`);
  }

  const nodeMap = new Map();
  for (const n of Array.isArray(nodes) ? nodes : []) {
    if (n && n.id != null) nodeMap.set(String(n.id), n);
  }

  const seen = new Set();
  const subNodes = [];
  for (const rawId of rawMemberIds) {
    const id = String(rawId);
    if (seen.has(id)) continue;
    seen.add(id);
    const live = nodeMap.get(id);
    if (live) subNodes.push(live);
  }

  if (subNodes.length === 0) {
    return emptyResult('EMPTY_GROUP', `编组「${group.label || group.id || '未命名'}」内无有效节点`);
  }

  const subIdSet = new Set(subNodes.map((n) => String(n.id)));
  const subEdges = [];
  for (const e of Array.isArray(edges) ? edges : []) {
    const norm = normalizeGraphEdge(e);
    if (norm && subIdSet.has(norm.source) && subIdSet.has(norm.target)) {
      subEdges.push(norm);
    }
  }

  const topo = topoSortLayers(subNodes, subEdges);
  if (!topo.ok) {
    return emptyResult('CYCLE_DETECTED', topo.error || '编组内存在循环依赖，无法拓扑排序', {
      totalGroupNodes: subNodes.length,
    });
  }

  const enforceSkipApproved = skipApproved !== false;
  const onlyStale = Boolean(onlyStaleOrFailed);
  const orderedNodes = [];
  const skippedApproved = [];
  const skippedNonStale = [];
  const skippedNonRunnable = [];
  const filteredLayers = [];

  topo.layers.forEach((layer, layerIndex) => {
    const keptInLayer = [];
    for (const id of layer) {
      const node = nodeMap.get(String(id));
      if (!node) continue;
      const modality = resolveNodeQueueModality(node);
      if (!modality) {
        skippedNonRunnable.push({ nodeId: String(node.id), title: node.title || String(node.id), type: node.type || '' });
        continue;
      }
      const approved = isNodeApproved(node);
      const stale = Boolean(node.data && node.data.stale);
      const staleOrFailed = isNodeStaleOrFailed(node);
      const failed = staleOrFailed && !stale;
      if (enforceSkipApproved && approved) {
        skippedApproved.push({ nodeId: String(node.id), title: node.title || String(node.id), stale, failed });
        continue;
      }
      if (onlyStale && !staleOrFailed) {
        skippedNonStale.push({ nodeId: String(node.id), title: node.title || String(node.id) });
        continue;
      }
      orderedNodes.push({
        nodeId: String(node.id),
        title: node.title || String(node.id),
        type: node.type || '',
        modality,
        layerIndex,
        stale,
        failed,
        approved,
      });
      keptInLayer.push(String(node.id));
    }
    if (keptInLayer.length > 0) filteredLayers.push(keptInLayer);
  });

  const groupLabel = String(group.label || group.id || '未命名编组');
  const confirmMessage = [
    `确认整组重跑「${groupLabel}」？`,
    `将按拓扑序入队 ${orderedNodes.length} 个节点（组内共 ${subNodes.length} 个节点）。`,
    `过滤模式：${onlyStale ? '仅 STALE/失败节点' : '全部待重跑节点'}；默认跳过已批准：${skippedApproved.length} 个；跳过未失效：${skippedNonStale.length} 个；跳过非执行节点：${skippedNonRunnable.length} 个。`,
    '已批准节点与审片门禁不会被绕过。',
  ].join('\n');

  return {
    ok: true,
    reason: orderedNodes.length > 0 ? 'OK' : 'NO_RUNNABLE_NODES',
    groupId: String(group.id || ''),
    groupLabel,
    totalGroupNodes: subNodes.length,
    orderedNodes,
    nodeIds: orderedNodes.map((n) => n.nodeId),
    layers: filteredLayers,
    skippedApproved,
    skippedNonStale,
    skippedNonRunnable,
    onlyStaleOrFailed: onlyStale,
    skipApproved: enforceSkipApproved,
    empty: orderedNodes.length === 0,
    confirmMessage,
  };
}
