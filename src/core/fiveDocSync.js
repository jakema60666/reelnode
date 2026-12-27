/**
 * ReelNode - fiveDocSync.js
 * 画布 ⇄ 五文档互转（纯函数、ESM、零依赖、不可变深冻结）。
 *
 * 五文档：outline（大纲）/ script（剧本）/ storyboard（分镜）/
 *         assets（资产）/ review（审查）。
 *
 * 稳定 ID：文档条目 id 与画布节点 id 一一对应、原样保留；无 id 节点按
 * 内容哈希生成确定性 id。往返零丢失：条目携带 canvasNode 原件、sync 段
 * 携带画布元信息与连线；文档侧对 title/text/data 的编辑在回转时生效，
 * 未编辑往返与原画布 deepEqual。
 *
 * crossDocCheck：跨文档引用逐条报错（重复 id、悬空引用、缺文档等），
 * 每条带 docType/itemId/refId/path，可直接定位。
 */

export const FIVE_DOC_SCHEMA_VERSION = '1.0.0';

export const FIVE_DOC_TYPES = Object.freeze([
  'outline',
  'script',
  'storyboard',
  'assets',
  'review',
]);

export const FIVE_DOC_LABELS = Object.freeze({
  outline: '大纲',
  script: '剧本',
  storyboard: '分镜',
  assets: '资产',
  review: '审查',
});

const DOC_TYPE_SET = new Set(FIVE_DOC_TYPES);

const NODE_TYPE_TO_DOC = Object.freeze({
  outline: 'outline', chapter: 'outline', act: 'outline', episode: 'outline',
  script: 'script', dialogue: 'script', line: 'script', narration: 'script', beat: 'script',
  storyboard: 'storyboard', shot: 'storyboard', frame: 'storyboard', camera: 'storyboard',
  assets: 'assets', asset: 'assets', character: 'assets', character_card: 'assets',
  scene: 'assets', scene_card: 'assets', prop: 'assets', prop_card: 'assets',
  style: 'assets', style_card: 'assets', style_pack: 'assets', reference: 'assets',
  review: 'review', qc: 'review', check: 'review', gate: 'review', comment: 'review',
});

// 跨文档引用字段 -> 期望所在文档（null 表示任意文档均可）。
const REF_FIELDS = Object.freeze([
  ['outlineId', 'outline'],
  ['scriptId', 'script'],
  ['shotId', 'storyboard'],
  ['storyboardId', 'storyboard'],
  ['sceneId', 'assets'],
  ['characterId', 'assets'],
  ['propId', 'assets'],
  ['assetId', 'assets'],
  ['reviewId', 'review'],
  ['targetId', null],
  ['parentId', null],
]);
const REF_LIST_FIELDS = Object.freeze([
  ['characterIds', 'assets'],
  ['propIds', 'assets'],
  ['assetIds', 'assets'],
  ['shotIds', 'storyboard'],
  ['scriptIds', 'script'],
  ['refIds', null],
  ['refs', null],
]);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanString(value) {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

function deepClone(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(deepClone);
  const out = {};
  for (const key of Object.keys(value)) out[key] = deepClone(value[key]);
  return out;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function stableStringify(value) {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v) ?? 'null').join(',')}]`;
  const pairs = [];
  for (const key of Object.keys(value).sort()) {
    const s = stableStringify(value[key]);
    if (s !== undefined) pairs.push(`${JSON.stringify(key)}:${s}`);
  }
  return `{${pairs.join(',')}}`;
}

function hashOf(value) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(stableStringify(value) ?? '')) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, '0');
}

/** 无 id 时的确定性稳定 id：同内容同 id，不依赖随机数/时间。 */
export function stableDocItemId(docType, seed, index = 0) {
  const doc = DOC_TYPE_SET.has(cleanString(docType)) ? cleanString(docType) : 'outline';
  return `${doc}_${hashOf({ doc, seed, index }).slice(0, 12)}`;
}

export function docTypeForNode(node) {
  if (!isPlainObject(node)) return 'outline';
  const explicit = cleanString(node.docType ?? node.data?.docType).toLowerCase();
  if (DOC_TYPE_SET.has(explicit)) return explicit;
  const type = cleanString(node.type ?? node.kind).toLowerCase();
  return NODE_TYPE_TO_DOC[type] ?? 'outline';
}

function nodeTitle(node) {
  return cleanString(node.title ?? node.name ?? node.label ?? node.data?.title ?? node.data?.name);
}

function nodeText(node) {
  const raw = node.text ?? node.content ?? node.data?.text ?? node.data?.content ?? node.data?.prompt;
  return typeof raw === 'string' ? raw : '';
}

/**
 * 画布 -> 五文档。节点按类型分发，id 原样保留为条目 id；
 * 未知类型落 outline 但 nodeType 原样保留，回转不丢。
 */
export function canvasToFiveDocs(canvas = {}) {
  if (!isPlainObject(canvas)) throw new TypeError('canvasToFiveDocs canvas must be an object');
  const nodes = Array.isArray(canvas.nodes) ? canvas.nodes : [];
  const docs = {};
  for (const docType of FIVE_DOC_TYPES) {
    docs[docType] = {
      docType,
      label: FIVE_DOC_LABELS[docType],
      schemaVersion: FIVE_DOC_SCHEMA_VERSION,
      projectId: cleanString(canvas.id ?? canvas.projectId) || null,
      title: cleanString(canvas.title) || null,
      items: [],
    };
  }
  const seen = new Set();
  const nodeOrder = [];
  nodes.forEach((rawNode, index) => {
    if (!isPlainObject(rawNode)) throw new TypeError(`canvas node at index ${index} must be an object`);
    const node = deepClone(rawNode);
    const docType = docTypeForNode(node);
    const id = cleanString(node.id) || stableDocItemId(docType, node, index);
    if (seen.has(id)) throw new TypeError(`duplicate canvas node id: ${id}`);
    seen.add(id);
    nodeOrder.push(id);
    // 文档原生的条目（docs->canvas 时写入 sourceDocItem）优先还原，保证反向往返零丢失。
    const source = isPlainObject(node.sourceDocItem) ? deepClone(node.sourceDocItem) : null;
    const item = source && cleanString(source.id) === id
      ? {
        ...source, docType,
        title: nodeTitle(node) || source.title || '',
        text: nodeText(node) || source.text || '',
        ...(isPlainObject(node.data) ? { data: deepClone(node.data) } : {}),
        ...(Number.isFinite(node.order) ? { order: node.order } : {}),
      }
      : {
        id,
        docType,
        nodeType: cleanString(node.type ?? node.kind) || null,
        title: nodeTitle(node),
        text: nodeText(node),
        order: Number.isFinite(node.order) ? node.order : index,
        data: isPlainObject(node.data) ? deepClone(node.data) : {},
        canvasNode: { ...node, id },
      };
    docs[docType].items.push(item);
  });
  for (const docType of FIVE_DOC_TYPES) {
    docs[docType].items.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }
  const { nodes: _nodes, edges, ...canvasMeta } = deepClone(canvas);
  return deepFreeze({
    schemaVersion: FIVE_DOC_SCHEMA_VERSION,
    projectId: cleanString(canvas.id ?? canvas.projectId) || null,
    title: cleanString(canvas.title) || null,
    ...docs,
    sync: {
      canvasMeta,
      edges: Array.isArray(edges) ? deepClone(edges) : [],
      hasEdges: 'edges' in canvas,
      nodeOrder,
    },
  });
}

export const exportFiveDocs = canvasToFiveDocs;

function itemsOfDoc(docs, docType) {
  const doc = docs?.[docType];
  if (Array.isArray(doc)) return doc;
  if (isPlainObject(doc) && Array.isArray(doc.items)) return doc.items;
  if (isPlainObject(doc) && Array.isArray(doc.entries)) return doc.entries;
  return null;
}

function itemToNode(item, docType, index) {
  const id = cleanString(item.id) || stableDocItemId(docType, item, index);
  if (isPlainObject(item.canvasNode)) {
    const node = deepClone(item.canvasNode);
    node.id = id;
    // 文档侧编辑生效：title/text/data 覆盖原件对应字段，其余原样保留。
    if (typeof item.title === 'string' && item.title !== nodeTitle(node)) {
      node.title = item.title;
      if (isPlainObject(node.data)) node.data = { ...node.data, title: item.title };
    }
    if (typeof item.text === 'string' && item.text !== nodeText(node)) {
      node.text = item.text;
      if (isPlainObject(node.data)) node.data = { ...node.data, text: item.text };
    }
    if (isPlainObject(item.data)) {
      const before = isPlainObject(node.data) ? node.data : {};
      if (stableStringify(item.data) !== stableStringify(before)) {
        node.data = { ...before, ...deepClone(item.data) };
      }
    }
    if (Number.isFinite(item.order) && item.order !== node.order && node.order !== undefined) {
      node.order = item.order;
    }
    return node;
  }
  // 手写文档条目：建节点并保留 sourceDocItem，反向往返可还原。
  const nodeType = cleanString(item.nodeType ?? item.type)
    || { outline: 'outline', script: 'script', storyboard: 'shot', assets: 'asset', review: 'review' }[docType];
  return {
    id,
    type: nodeType,
    title: cleanString(item.title ?? item.name),
    text: typeof item.text === 'string' ? item.text : '',
    order: Number.isFinite(item.order) ? item.order : index,
    data: isPlainObject(item.data) ? deepClone(item.data) : {},
    sourceDocItem: { ...deepClone(item), id, docType },
  };
}

/**
 * 五文档 -> 画布。未编辑往返与原画布 deepEqual；
 * 条目删除则节点与相关连线一并消失，新增条目生成新节点。
 */
export function fiveDocsToCanvas(docs = {}) {
  if (!isPlainObject(docs)) throw new TypeError('fiveDocsToCanvas docs must be an object');
  const nodesById = new Map();
  for (const docType of FIVE_DOC_TYPES) {
    const items = itemsOfDoc(docs, docType) ?? [];
    items.forEach((item, index) => {
      if (!isPlainObject(item)) throw new TypeError(`${docType} item at index ${index} must be an object`);
      const node = itemToNode(item, docType, index);
      if (nodesById.has(node.id)) throw new TypeError(`duplicate doc item id across five docs: ${node.id}`);
      nodesById.set(node.id, node);
    });
  }
  const sync = isPlainObject(docs.sync) ? docs.sync : null;
  let nodes = [...nodesById.values()];
  if (sync && Array.isArray(sync.nodeOrder)) {
    const rank = new Map(sync.nodeOrder.map((id, i) => [id, i]));
    nodes.sort((a, b) => (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER)
      - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER));
  }
  const edges = (sync && Array.isArray(sync.edges) ? deepClone(sync.edges) : [])
    .filter((edge) => {
      if (!isPlainObject(edge)) return false;
      const source = cleanString(edge.source ?? edge.sourceId ?? edge.from);
      const target = cleanString(edge.target ?? edge.targetId ?? edge.to);
      // 无端点信息的连线原样保留；端点节点被删的连线随之消失。
      if (!source && !target) return true;
      return (!source || nodesById.has(source)) && (!target || nodesById.has(target));
    });
  if (sync && isPlainObject(sync.canvasMeta)) {
    const restored = { ...deepClone(sync.canvasMeta), nodes };
    if (sync.hasEdges !== false) restored.edges = edges;
    return deepFreeze(restored);
  }
  return deepFreeze({
    id: cleanString(docs.projectId ?? docs.id) || null,
    title: cleanString(docs.title) || null,
    nodes,
    edges,
  });
}

export const importFiveDocs = fiveDocsToCanvas;

function collectRefs(item) {
  const refs = [];
  const sources = [item, isPlainObject(item.data) ? item.data : {}];
  for (const source of sources) {
    for (const [field, expectedDoc] of REF_FIELDS) {
      const refId = cleanString(source[field]);
      if (refId) refs.push({ field, refId, expectedDoc });
    }
    for (const [field, expectedDoc] of REF_LIST_FIELDS) {
      if (!Array.isArray(source[field])) continue;
      for (const raw of source[field]) {
        const refId = typeof raw === 'string' ? raw.trim() : cleanString(raw?.id ?? raw?.refId);
        if (refId) refs.push({ field, refId, expectedDoc });
      }
    }
  }
  // 同一引用在 item 与 data 两处重复出现只报一次。
  const seen = new Set();
  return refs.filter((r) => {
    const key = `${r.field}::${r.refId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * 跨文档一致性检查，逐条报错：
 * 缺文档、条目缺 id、跨文档重复 id、悬空引用、引用落错文档、
 * storyboard 条目缺 script/scene 引用（warning）。
 */
export function crossDocCheck(docs = {}) {
  if (!isPlainObject(docs)) throw new TypeError('crossDocCheck docs must be an object');
  const issues = [];
  const push = (issue) => issues.push({ severity: 'error', ...issue });
  const locationById = new Map();

  for (const docType of FIVE_DOC_TYPES) {
    const items = itemsOfDoc(docs, docType);
    if (items === null) {
      push({
        code: 'DOC_MISSING', docType, itemId: null, path: `$.${docType}`,
        message: `缺少文档 ${docType}（${FIVE_DOC_LABELS[docType]}）`,
      });
      continue;
    }
    items.forEach((item, index) => {
      const path = `$.${docType}.items[${index}]`;
      if (!isPlainObject(item)) {
        push({ code: 'ITEM_NOT_OBJECT', docType, itemId: null, path, message: `${docType} 第 ${index + 1} 条不是对象` });
        return;
      }
      const id = cleanString(item.id);
      if (!id) {
        push({ code: 'ITEM_ID_MISSING', docType, itemId: null, path: `${path}.id`, message: `${docType} 第 ${index + 1} 条缺少稳定 id` });
        return;
      }
      if (locationById.has(id)) {
        const first = locationById.get(id);
        push({
          code: 'ITEM_ID_DUPLICATE', docType, itemId: id, path: `${path}.id`,
          message: `id「${id}」在 ${first.docType} 与 ${docType} 重复，稳定 ID 必须全局唯一`,
          details: { firstDocType: first.docType },
        });
        return;
      }
      locationById.set(id, { docType, item, path });
    });
  }

  for (const [id, { docType, item, path }] of locationById) {
    for (const ref of collectRefs(item)) {
      if (ref.refId === id) {
        push({
          code: 'REF_SELF', docType, itemId: id, refId: ref.refId, path: `${path}.${ref.field}`,
          message: `${docType} 条目「${id}」通过 ${ref.field} 引用了自己`,
        });
        continue;
      }
      const target = locationById.get(ref.refId);
      if (!target) {
        push({
          code: 'REF_DANGLING', docType, itemId: id, refId: ref.refId, path: `${path}.${ref.field}`,
          message: `${docType} 条目「${id}」的 ${ref.field} 指向不存在的「${ref.refId}」`,
        });
      } else if (ref.expectedDoc && target.docType !== ref.expectedDoc) {
        push({
          code: 'REF_WRONG_DOC', docType, itemId: id, refId: ref.refId, path: `${path}.${ref.field}`,
          message: `${docType} 条目「${id}」的 ${ref.field} 应指向 ${ref.expectedDoc}，实际「${ref.refId}」在 ${target.docType}`,
          details: { expectedDoc: ref.expectedDoc, actualDoc: target.docType },
        });
      }
    }
    if (docType === 'storyboard') {
      const refs = collectRefs(item);
      if (!refs.some((r) => r.expectedDoc === 'script')) {
        push({
          code: 'SHOT_WITHOUT_SCRIPT_REF', severity: 'warning', docType, itemId: id, path,
          message: `storyboard 镜头「${id}」未引用任何 script 条目`,
        });
      }
      if (!refs.some((r) => r.field === 'sceneId')) {
        push({
          code: 'SHOT_WITHOUT_SCENE_REF', severity: 'warning', docType, itemId: id, path,
          message: `storyboard 镜头「${id}」未引用场景资产（sceneId）`,
        });
      }
    }
    if (docType === 'review' && collectRefs(item).length === 0) {
      push({
        code: 'REVIEW_WITHOUT_TARGET', severity: 'warning', docType, itemId: id, path,
        message: `review 条目「${id}」未指向任何审查对象`,
      });
    }
  }

  const counts = {};
  for (const docType of FIVE_DOC_TYPES) counts[docType] = itemsOfDoc(docs, docType)?.length ?? 0;
  return deepFreeze({
    ok: !issues.some((i) => i.severity === 'error'),
    issues,
    errors: issues.filter((i) => i.severity === 'error'),
    warnings: issues.filter((i) => i.severity === 'warning'),
    counts,
    totalItems: locationById.size,
  });
}
