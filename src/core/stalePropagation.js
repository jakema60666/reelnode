/**
 * 下游 stale 全链传播（纯函数，画布与服务端共用口径）。
 *
 * 改一个节点（角色卡/场景卡/剧本/参考图/画风等上游）后，沿连线把
 * 下游节点统一标 stale + reason + since + staleBy，不自动重跑：
 * 重生与否由人决定，审片批准不被绕过。画风过期（style_changed）
 * 并入同一套 stale 字段，产物/分镜/派发 job 一处看全。
 */

export function normalizeStaleEdge(edge) {
  if (!edge || typeof edge !== 'object') return null;
  const source = edge.source ?? edge.from;
  const target = edge.target ?? edge.to;
  if (!source || !target) return null;
  return { source: String(source), target: String(target) };
}

/**
 * 沿连线 BFS 标记下游 stale。
 * - changedIds 本身默认不标（includeChanged=true 时连同标记，用于新连边目标）。
 * - 穿透所有节点类型继续传播；group 编组节点不标（只是容器）。
 * - 已 stale 的节点更新 reason/since 并累积 staleBy，不重复计数外的新增。
 * 返回 { nodes（新数组，未受影响节点保持原引用）, staleNodeIds, stale[] }。
 */
export function markDownstreamStale(nodes = [], edges = [], changedIds = [], opts = {}) {
  const reason = String(opts.reason || 'upstream_updated');
  const since = String(opts.since || new Date().toISOString());
  const includeChanged = opts.includeChanged === true;
  const nodeList = Array.isArray(nodes) ? nodes : [];
  const nodeMap = new Map();
  for (const n of nodeList) {
    if (n && n.id != null) nodeMap.set(String(n.id), n);
  }
  const adj = new Map();
  for (const e of Array.isArray(edges) ? edges : []) {
    const norm = normalizeStaleEdge(e);
    if (!norm || !nodeMap.has(norm.source) || !nodeMap.has(norm.target)) continue;
    if (!adj.has(norm.source)) adj.set(norm.source, []);
    adj.get(norm.source).push(norm.target);
  }

  const sources = [...new Set((Array.isArray(changedIds) ? changedIds : [changedIds])
    .map((id) => String(id ?? '')).filter((id) => nodeMap.has(id)))];

  // BFS：记录每个下游节点的来源与经由父节点、深度
  const reached = new Map(); // id -> { sourceId, via, depth }
  const queue = [];
  for (const src of sources) {
    if (includeChanged && !reached.has(src)) {
      reached.set(src, { sourceId: src, via: null, depth: 0 });
    }
    for (const nxt of adj.get(src) || []) {
      if (!reached.has(nxt)) {
        reached.set(nxt, { sourceId: src, via: src, depth: 1 });
        queue.push(nxt);
      }
    }
  }
  const visited = new Set(sources);
  while (queue.length > 0) {
    const curr = queue.shift();
    if (visited.has(curr) && !includeChanged) {
      // 已作为变更源访问过：仍需继续向其下游传播（入队时已处理则跳过重复）
    }
    visited.add(curr);
    const info = reached.get(curr);
    for (const nxt of adj.get(curr) || []) {
      if (reached.has(nxt)) continue;
      reached.set(nxt, { sourceId: info.sourceId, via: curr, depth: info.depth + 1 });
      queue.push(nxt);
    }
  }
  // 变更源本身（未 includeChanged）不标，即使被其他源的下游链绕回
  if (!includeChanged) {
    for (const src of sources) reached.delete(src);
  }

  const stale = [];
  const outNodes = nodeList.map((node) => {
    if (!node || node.id == null) return node;
    const id = String(node.id);
    const info = reached.get(id);
    if (!info) return node;
    if (String(node.type || '') === 'group') return node;
    const data = node.data && typeof node.data === 'object' ? node.data : {};
    const staleBy = Array.isArray(data.staleBy) ? [...data.staleBy] : [];
    if (!staleBy.includes(info.sourceId)) staleBy.push(info.sourceId);
    const next = {
      ...node,
      data: {
        ...data,
        stale: true,
        staleReason: reason,
        staleAt: since,
        staleBy,
        staleVia: info.via,
        needsRegeneration: true,
        autoRegenerate: false,
      },
    };
    stale.push({
      nodeId: id,
      type: node.type || '',
      reason,
      since,
      sourceId: info.sourceId,
      via: info.via,
      depth: info.depth,
    });
    return next;
  });

  return {
    nodes: outNodes,
    staleNodeIds: stale.map((s) => s.nodeId),
    stale,
    reason,
    since,
    autoRegenerate: false,
  };
}

/** 清除指定节点（或全部）的 stale 标记，返回新数组。 */
export function clearStaleFlags(nodes = [], nodeIds = null) {
  const target = nodeIds == null ? null : new Set(nodeIds.map((id) => String(id)));
  return (Array.isArray(nodes) ? nodes : []).map((node) => {
    if (!node || node.id == null) return node;
    if (target && !target.has(String(node.id))) return node;
    const data = node.data && typeof node.data === 'object' ? node.data : null;
    if (!data || !data.stale) return node;
    const nextData = { ...data, stale: false, staleBy: [], needsRegeneration: false };
    delete nextData.staleReason;
    delete nextData.staleAt;
    delete nextData.staleVia;
    return { ...node, data: nextData };
  });
}

/** 收集当前 stale 节点清单（审片台/队列可见）。 */
export function collectStaleNodes(nodes = []) {
  const out = [];
  for (const node of Array.isArray(nodes) ? nodes : []) {
    const data = node && node.data && typeof node.data === 'object' ? node.data : null;
    if (!data || !data.stale) continue;
    out.push({
      nodeId: String(node.id),
      type: node.type || '',
      reason: data.staleReason || 'upstream_updated',
      since: data.staleAt || null,
      staleBy: Array.isArray(data.staleBy) ? [...data.staleBy] : [],
      via: data.staleVia || null,
      needsRegeneration: true,
      autoRegenerate: false,
    });
  }
  return out;
}

/**
 * 产物/job 级 stale 统一标注：把画风过期（style_changed）与既有
 * stale 原因并入同一套字段，不自动重生。
 */
export function annotateArtifactStaleness(artifact = {}, extraReasons = []) {
  const reasons = [];
  if (artifact && artifact.style_changed) {
    reasons.push(String(artifact.styleStaleReason || 'style_changed'));
  }
  if (artifact && artifact.stale && artifact.staleReason) {
    reasons.push(String(artifact.staleReason));
  }
  for (const r of Array.isArray(extraReasons) ? extraReasons : []) {
    if (r) reasons.push(String(r));
  }
  const unique = [...new Set(reasons)];
  const stale = unique.length > 0 || Boolean(artifact && artifact.stale);
  return {
    ...artifact,
    stale,
    staleReasons: unique,
    staleReason: unique[0] || null,
    needsRegeneration: stale,
    autoRegenerate: false,
  };
}
