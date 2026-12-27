/**
 * ReelNode - documentView.js
 * 文档面板：剧本与节点双向定位 / 对白同步 / 多画布索引
 * （纯函数、ESM、零依赖、不可变深冻结）。
 *
 * 职责：
 * 1. 剧本行 ⇄ 画布节点双向定位：点剧本行找到节点，点节点找到剧本行，
 *    未映射的行/节点单独列出，不静默吞掉。
 * 2. 改对白同步：改剧本行对白只同步到绑定节点的对白字段，
 *    节点的 prompt / 机位 / 时长等其他字段与无关行一字不动；反向亦然。
 * 3. 多画布资产/分集索引：同一资产出现在哪些画布、每集有哪些画布与资产。
 */

export const DOCUMENT_VIEW_SCHEMA_VERSION = '1.0.0';

export const DOCUMENT_VIEW_DIAGNOSTIC_CODES = Object.freeze({
  LINE_NOT_FOUND: 'LINE_NOT_FOUND',
  NODE_NOT_FOUND: 'NODE_NOT_FOUND',
  LINE_UNMAPPED: 'LINE_UNMAPPED',
  NODE_UNMAPPED: 'NODE_UNMAPPED',
  DIALOGUE_EMPTY: 'DIALOGUE_EMPTY',
  CANVAS_ID_MISSING: 'CANVAS_ID_MISSING',
});

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanString(value) {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

function deepClone(value) {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map((item) => deepClone(item));
  const out = {};
  for (const key of Object.keys(value)) out[key] = deepClone(value[key]);
  return out;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function diagnostic(code, message, details = {}) {
  return { code, severity: 'error', message, ...details };
}

function scriptLinesOf(document) {
  if (Array.isArray(document?.script?.lines)) return document.script.lines;
  if (Array.isArray(document?.lines)) return document.lines;
  if (Array.isArray(document?.script)) return document.script;
  return [];
}

function nodesOf(document) {
  if (Array.isArray(document?.nodes)) return document.nodes;
  if (Array.isArray(document?.shots)) return document.shots;
  return [];
}

function lineIdOf(line) {
  return cleanString(line?.lineId ?? line?.id ?? '');
}

function nodeIdOf(node) {
  return cleanString(node?.nodeId ?? node?.id ?? node?.shotId ?? '');
}

function lineNodeIds(line) {
  const ids = [line?.nodeId, line?.shotId, line?.boundNodeId];
  if (Array.isArray(line?.nodeIds)) ids.push(...line.nodeIds);
  return [...new Set(ids.map(cleanString).filter(Boolean))];
}

function nodeLineIds(node) {
  const ids = [node?.lineId, node?.scriptLineId, node?.data?.lineId, node?.data?.scriptLineId];
  if (Array.isArray(node?.lineIds)) ids.push(...node.lineIds);
  if (Array.isArray(node?.data?.lineIds)) ids.push(...node.data.lineIds);
  return [...new Set(ids.map(cleanString).filter(Boolean))];
}

/**
 * 建立剧本行 ⇄ 节点双向索引。映射来源（任一命中即绑定）：
 * 行侧 line.nodeId / shotId / nodeIds，节点侧 node.lineId / lineIds / data.lineId。
 */
export function buildScriptNodeIndex(document = {}) {
  const lines = scriptLinesOf(document);
  const nodes = nodesOf(document);
  const nodeById = new Map(nodes.map((node) => [nodeIdOf(node), node]).filter(([id]) => id));
  const lineById = new Map(lines.map((line) => [lineIdOf(line), line]).filter(([id]) => id));

  const byLineId = {};
  const byNodeId = {};
  const bind = (lineId, nodeId) => {
    if (!lineById.has(lineId) || !nodeById.has(nodeId)) return;
    byLineId[lineId] = [...new Set([...(byLineId[lineId] ?? []), nodeId])];
    byNodeId[nodeId] = [...new Set([...(byNodeId[nodeId] ?? []), lineId])];
  };
  for (const line of lines) for (const nodeId of lineNodeIds(line)) bind(lineIdOf(line), nodeId);
  for (const node of nodes) for (const lineId of nodeLineIds(node)) bind(lineId, nodeIdOf(node));

  const unmappedLineIds = lines.map(lineIdOf).filter((id) => id && !byLineId[id]);
  const unmappedNodeIds = nodes.map(nodeIdOf).filter((id) => id && !byNodeId[id]);
  const diagnostics = [
    ...unmappedLineIds.map((lineId) => ({
      code: DOCUMENT_VIEW_DIAGNOSTIC_CODES.LINE_UNMAPPED,
      severity: 'warning',
      message: `剧本行 ${lineId} 未绑定任何节点`,
      lineId,
    })),
    ...unmappedNodeIds.map((nodeId) => ({
      code: DOCUMENT_VIEW_DIAGNOSTIC_CODES.NODE_UNMAPPED,
      severity: 'warning',
      message: `节点 ${nodeId} 未绑定任何剧本行`,
      nodeId,
    })),
  ];

  return deepFreeze({
    schemaVersion: DOCUMENT_VIEW_SCHEMA_VERSION,
    byLineId,
    byNodeId,
    unmappedLineIds,
    unmappedNodeIds,
    lineCount: lines.length,
    nodeCount: nodes.length,
    diagnostics,
  });
}

/** 点剧本行 → 定位节点（含画布/分集归属，供面板跳转高亮）。 */
export function locateNodesForScriptLine(document = {}, lineId) {
  const targetLineId = cleanString(lineId);
  const lines = scriptLinesOf(document);
  const line = lines.find((item) => lineIdOf(item) === targetLineId) ?? null;
  if (!line) {
    return deepFreeze({
      ok: false,
      line: null,
      nodes: [],
      diagnostics: [diagnostic(DOCUMENT_VIEW_DIAGNOSTIC_CODES.LINE_NOT_FOUND, `剧本行不存在：${targetLineId}`, { lineId: targetLineId })],
    });
  }
  const index = buildScriptNodeIndex(document);
  const nodeIds = index.byLineId[targetLineId] ?? [];
  const nodes = nodesOf(document)
    .filter((node) => nodeIds.includes(nodeIdOf(node)))
    .map((node) => ({
      nodeId: nodeIdOf(node),
      canvasId: cleanString(node.canvasId ?? node.data?.canvasId ?? '') || null,
      episodeId: cleanString(node.episodeId ?? node.data?.episodeId ?? line.episodeId ?? '') || null,
      type: cleanString(node.type ?? '') || null,
    }));
  return deepFreeze({
    ok: nodes.length > 0,
    line: deepClone(line),
    nodes,
    diagnostics: nodes.length > 0 ? [] : [diagnostic(DOCUMENT_VIEW_DIAGNOSTIC_CODES.LINE_UNMAPPED, `剧本行 ${targetLineId} 未绑定任何节点`, { lineId: targetLineId })],
  });
}

/** 点节点 → 定位剧本行。 */
export function locateScriptLinesForNode(document = {}, nodeId) {
  const targetNodeId = cleanString(nodeId);
  const node = nodesOf(document).find((item) => nodeIdOf(item) === targetNodeId) ?? null;
  if (!node) {
    return deepFreeze({
      ok: false,
      node: null,
      lines: [],
      diagnostics: [diagnostic(DOCUMENT_VIEW_DIAGNOSTIC_CODES.NODE_NOT_FOUND, `节点不存在：${targetNodeId}`, { nodeId: targetNodeId })],
    });
  }
  const index = buildScriptNodeIndex(document);
  const lineIds = index.byNodeId[targetNodeId] ?? [];
  const lines = scriptLinesOf(document)
    .filter((line) => lineIds.includes(lineIdOf(line)))
    .map((line) => deepClone(line));
  return deepFreeze({
    ok: lines.length > 0,
    node: deepClone(node),
    lines,
    diagnostics: lines.length > 0 ? [] : [diagnostic(DOCUMENT_VIEW_DIAGNOSTIC_CODES.NODE_UNMAPPED, `节点 ${targetNodeId} 未绑定任何剧本行`, { nodeId: targetNodeId })],
  });
}

const DIALOGUE_KEYS = ['dialogue', 'line', 'text'];

function dialogueKeyOf(record) {
  return DIALOGUE_KEYS.find((key) => typeof record?.[key] === 'string') ?? 'dialogue';
}

function setNodeDialogue(node, dialogue) {
  const changedFields = [];
  let touched = false;
  for (const key of DIALOGUE_KEYS) {
    if (typeof node[key] === 'string') {
      node[key] = dialogue;
      changedFields.push(key);
      touched = true;
    }
  }
  if (isPlainObject(node.data)) {
    for (const key of DIALOGUE_KEYS) {
      if (typeof node.data[key] === 'string') {
        node.data[key] = dialogue;
        changedFields.push(`data.${key}`);
        touched = true;
      }
    }
  }
  if (!touched) {
    node.dialogue = dialogue;
    changedFields.push('dialogue');
  }
  return changedFields;
}

/**
 * 改剧本行对白并同步到绑定节点：只写对白字段，
 * 节点其他字段（prompt/机位/时长/位置等）与无关行保持原值。
 * 返回新 document（深冻结），入参不被修改。
 */
export function applyDialogueEdit(document = {}, edit = {}) {
  const lineId = cleanString(edit.lineId ?? edit.id ?? '');
  const dialogue = typeof edit.dialogue === 'string' ? edit.dialogue : cleanString(edit.dialogue ?? edit.text ?? '');
  const next = deepClone(isPlainObject(document) ? document : {});
  const lines = scriptLinesOf(next);
  const line = lines.find((item) => lineIdOf(item) === lineId) ?? null;
  if (!line) {
    return deepFreeze({
      ok: false,
      document: next,
      changedNodeIds: [],
      diagnostics: [diagnostic(DOCUMENT_VIEW_DIAGNOSTIC_CODES.LINE_NOT_FOUND, `剧本行不存在：${lineId}`, { lineId })],
    });
  }
  if (!dialogue.trim()) {
    return deepFreeze({
      ok: false,
      document: next,
      changedNodeIds: [],
      diagnostics: [diagnostic(DOCUMENT_VIEW_DIAGNOSTIC_CODES.DIALOGUE_EMPTY, `剧本行 ${lineId} 对白改为空，已拦截`, { lineId })],
    });
  }

  const index = buildScriptNodeIndex(document);
  const boundNodeIds = index.byLineId[lineId] ?? [];
  line[dialogueKeyOf(line)] = dialogue;

  const changedNodeIds = [];
  const changedFields = [`line.${dialogueKeyOf(line)}`];
  for (const node of nodesOf(next)) {
    if (!boundNodeIds.includes(nodeIdOf(node))) continue;
    for (const field of setNodeDialogue(node, dialogue)) changedFields.push(`node:${nodeIdOf(node)}.${field}`);
    changedNodeIds.push(nodeIdOf(node));
  }

  return deepFreeze({
    ok: true,
    document: next,
    lineId,
    dialogue,
    changedNodeIds,
    changedFields,
    diagnostics: changedNodeIds.length > 0 ? [] : [{
      code: DOCUMENT_VIEW_DIAGNOSTIC_CODES.LINE_UNMAPPED,
      severity: 'warning',
      message: `剧本行 ${lineId} 未绑定节点，对白只改了剧本侧`,
      lineId,
    }],
  });
}

/** 改节点对白并反向同步到绑定剧本行，同样只动对白字段。 */
export function applyNodeDialogueEdit(document = {}, edit = {}) {
  const nodeId = cleanString(edit.nodeId ?? edit.id ?? '');
  const dialogue = typeof edit.dialogue === 'string' ? edit.dialogue : cleanString(edit.dialogue ?? edit.text ?? '');
  const next = deepClone(isPlainObject(document) ? document : {});
  const node = nodesOf(next).find((item) => nodeIdOf(item) === nodeId) ?? null;
  if (!node) {
    return deepFreeze({
      ok: false,
      document: next,
      changedLineIds: [],
      diagnostics: [diagnostic(DOCUMENT_VIEW_DIAGNOSTIC_CODES.NODE_NOT_FOUND, `节点不存在：${nodeId}`, { nodeId })],
    });
  }
  if (!dialogue.trim()) {
    return deepFreeze({
      ok: false,
      document: next,
      changedLineIds: [],
      diagnostics: [diagnostic(DOCUMENT_VIEW_DIAGNOSTIC_CODES.DIALOGUE_EMPTY, `节点 ${nodeId} 对白改为空，已拦截`, { nodeId })],
    });
  }

  const index = buildScriptNodeIndex(document);
  const boundLineIds = index.byNodeId[nodeId] ?? [];
  const changedFields = setNodeDialogue(node, dialogue).map((field) => `node:${nodeId}.${field}`);
  const changedLineIds = [];
  for (const line of scriptLinesOf(next)) {
    if (!boundLineIds.includes(lineIdOf(line))) continue;
    line[dialogueKeyOf(line)] = dialogue;
    changedLineIds.push(lineIdOf(line));
    changedFields.push(`line.${dialogueKeyOf(line)}`);
  }

  return deepFreeze({
    ok: true,
    document: next,
    nodeId,
    dialogue,
    changedLineIds,
    changedFields,
    diagnostics: changedLineIds.length > 0 ? [] : [{
      code: DOCUMENT_VIEW_DIAGNOSTIC_CODES.NODE_UNMAPPED,
      severity: 'warning',
      message: `节点 ${nodeId} 未绑定剧本行，对白只改了节点侧`,
      nodeId,
    }],
  });
}

function assetIdsOfCanvas(canvas) {
  const ids = [];
  for (const asset of Array.isArray(canvas.assets) ? canvas.assets : []) {
    ids.push(cleanString(isPlainObject(asset) ? asset.id ?? asset.assetId : asset));
  }
  for (const node of Array.isArray(canvas.nodes) ? canvas.nodes : []) {
    if (!isPlainObject(node)) continue;
    ids.push(cleanString(node.assetId ?? node.data?.assetId ?? ''));
    if (Array.isArray(node.assetRefs)) {
      for (const ref of node.assetRefs) ids.push(cleanString(isPlainObject(ref) ? ref.assetId ?? ref.passportId : ref));
    }
  }
  return [...new Set(ids.filter(Boolean))];
}

/**
 * 多画布索引：canvases = [{ id, name?, episodeId?, assets?, nodes? }]
 * 输出 byCanvasId / byAssetId（资产出现在哪些画布与分集）/
 * byEpisodeId（每集的画布、资产、节点清单）。
 */
export function buildMultiCanvasIndex(canvases = []) {
  const diagnostics = [];
  const byCanvasId = {};
  const byAssetId = {};
  const byEpisodeId = {};

  for (const canvas of Array.isArray(canvases) ? canvases : []) {
    if (!isPlainObject(canvas)) continue;
    const canvasId = cleanString(canvas.id ?? canvas.canvasId ?? '');
    if (!canvasId) {
      diagnostics.push(diagnostic(DOCUMENT_VIEW_DIAGNOSTIC_CODES.CANVAS_ID_MISSING, '画布缺少 id，已跳过索引'));
      continue;
    }
    const episodeId = cleanString(canvas.episodeId ?? '') || null;
    const assetIds = assetIdsOfCanvas(canvas);
    const nodeIds = (Array.isArray(canvas.nodes) ? canvas.nodes : []).map(nodeIdOf).filter(Boolean);
    byCanvasId[canvasId] = {
      canvasId,
      name: cleanString(canvas.name ?? '') || null,
      episodeId,
      assetIds,
      nodeIds,
    };
    for (const assetId of assetIds) {
      const entry = byAssetId[assetId] ?? { assetId, canvasIds: [], episodeIds: [] };
      entry.canvasIds = [...new Set([...entry.canvasIds, canvasId])];
      if (episodeId) entry.episodeIds = [...new Set([...entry.episodeIds, episodeId])];
      byAssetId[assetId] = entry;
    }
    if (episodeId) {
      const entry = byEpisodeId[episodeId] ?? { episodeId, canvasIds: [], assetIds: [], nodeIds: [] };
      entry.canvasIds = [...new Set([...entry.canvasIds, canvasId])];
      entry.assetIds = [...new Set([...entry.assetIds, ...assetIds])];
      entry.nodeIds = [...new Set([...entry.nodeIds, ...nodeIds])];
      byEpisodeId[episodeId] = entry;
    }
  }

  const episodeIds = Object.keys(byEpisodeId).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return deepFreeze({
    schemaVersion: DOCUMENT_VIEW_SCHEMA_VERSION,
    byCanvasId,
    byAssetId,
    byEpisodeId,
    canvasIds: Object.keys(byCanvasId),
    episodeIds,
    diagnostics,
  });
}

export function listEpisodeAssets(canvasesOrIndex, episodeId) {
  const index = isPlainObject(canvasesOrIndex) && canvasesOrIndex.byEpisodeId
    ? canvasesOrIndex
    : buildMultiCanvasIndex(canvasesOrIndex);
  const entry = index.byEpisodeId[cleanString(episodeId)] ?? null;
  return deepFreeze(entry ? deepClone(entry) : { episodeId: cleanString(episodeId), canvasIds: [], assetIds: [], nodeIds: [] });
}

export function findAssetCanvases(canvasesOrIndex, assetId) {
  const index = isPlainObject(canvasesOrIndex) && canvasesOrIndex.byAssetId
    ? canvasesOrIndex
    : buildMultiCanvasIndex(canvasesOrIndex);
  const entry = index.byAssetId[cleanString(assetId)] ?? null;
  return deepFreeze(entry ? deepClone(entry) : { assetId: cleanString(assetId), canvasIds: [], episodeIds: [] });
}
