/**
 * ReelNode - compilePreview.js
 * 编译预览与参考引用校验引擎（纯函数、ESM、零依赖、不可变深冻结）。
 *
 * 职责：
 * 1. 参考引用校验：检查 adopted 状态与端口用途（character / scene / prop / style）。
 * 2. 缺场景连线报错：精确指出缺少哪张场景卡（id 与名称）。
 * 3. 编译预览：输出完整 prompt 全文、参考有序清单 [图N]、诊断列表及冻结的 basisHash。
 * 4. 护照变更检测：对比冻结 basis / 护照快照，发生语义变更时标记 basisChanged / passportChanged。
 */

const FNV_OFFSET_BASIS_64 = 0xcbf29ce484222325n;
const FNV_PRIME_64 = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;
const TEXT_ENCODER = new TextEncoder();

export const COMPILE_PREVIEW_SCHEMA_VERSION = '1.0.0';

export const REF_PURPOSES = Object.freeze([
  'character',
  'scene',
  'prop',
  'style',
]);

export const REF_PURPOSE_LABELS = Object.freeze({
  character: '角色',
  scene: '场景',
  prop: '道具',
  style: '风格',
});

const REF_PURPOSE_SET = new Set(REF_PURPOSES);

const PURPOSE_SORT_ORDER = Object.freeze({
  character: 0,
  scene: 1,
  prop: 2,
  style: 3,
});

const CARD_TYPE_TO_PURPOSE = Object.freeze({
  character: 'character',
  character_card: 'character',
  turnaround_4: 'character',
  scene: 'scene',
  scene_card: 'scene',
  prop: 'prop',
  prop_card: 'prop',
  style: 'style',
  style_card: 'style',
  style_pack: 'style',
});

export const DIAGNOSTIC_CODES = Object.freeze({
  REF_MISSING_NODE: 'REF_MISSING_NODE',
  REF_NOT_ADOPTED: 'REF_NOT_ADOPTED',
  REF_INVALID_PURPOSE: 'REF_INVALID_PURPOSE',
  REF_PURPOSE_MISMATCH: 'REF_PURPOSE_MISMATCH',
  REF_MISSING_ASSET: 'REF_MISSING_ASSET',
  DUPLICATE_REF_CONNECTION: 'DUPLICATE_REF_CONNECTION',
  MISSING_SCENE_CONNECTION: 'MISSING_SCENE_CONNECTION',
  PROMPT_EMPTY: 'PROMPT_EMPTY',
  BASIS_CHANGED: 'BASIS_CHANGED',
  PASSPORT_CHANGED: 'PASSPORT_CHANGED',
});

// 仅用于过滤纯 UI 布局/交互字段，避免坐标拖动等非语义操作触发 basisChanged。
const TRANSIENT_UI_KEYS = new Set([
  'x',
  'y',
  'position',
  'positionAbsolute',
  'selected',
  'dragging',
  'viewport',
  'width',
  'height',
  'zIndex',
  'expanded',
  'hovered',
  'focused',
]);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function cleanString(value) {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

function deepClone(value) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (Array.isArray(value)) {
    return value.map((item) => deepClone(item));
  }
  const out = {};
  for (const key of Object.keys(value)) {
    out[key] = deepClone(value[key]);
  }
  return out;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Object.isFrozen(value)) {
    return value;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreeze(item);
    }
    return Object.freeze(value);
  }
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return Object.freeze(value);
}

function compareStrings(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  if (sa < sb) return -1;
  if (sa > sb) return 1;
  return 0;
}

/**
 * 确定性 JSON 序列化：递归排序对象键、数组保持顺序。
 */
export function stableStringify(value) {
  if (value === undefined) {
    return undefined;
  }
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'bigint') {
      return JSON.stringify(value.toString());
    }
    return JSON.stringify(value);
  }
  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }
  if (Array.isArray(value)) {
    const items = value.map((item) => {
      const s = stableStringify(item);
      return s === undefined ? 'null' : s;
    });
    return `[${items.join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  const pairs = [];
  for (const key of keys) {
    const s = stableStringify(value[key]);
    if (s !== undefined) {
      pairs.push(`${JSON.stringify(key)}:${s}`);
    }
  }
  return `{${pairs.join(',')}}`;
}

/**
 * 计算确定性 FNV-1a 64 位哈希（16 位小写十六进制）。
 */
export function computeBasisHash(value) {
  const serialized = stableStringify(value) ?? '';
  const bytes = TEXT_ENCODER.encode(serialized);
  let hash = FNV_OFFSET_BASIS_64;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME_64) & MASK_64;
  }
  return hash.toString(16).padStart(16, '0');
}

function stripTransientFields(value) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripTransientFields(item));
  }
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (TRANSIENT_UI_KEYS.has(key)) continue;
    const v = value[key];
    if (v !== undefined) {
      out[key] = stripTransientFields(v);
    }
  }
  return out;
}

function normalizePurpose(raw) {
  const normalized = cleanString(raw).toLowerCase();
  if (!normalized) return null;
  return REF_PURPOSE_SET.has(normalized) ? normalized : null;
}

function inferRefCardPurpose(ref) {
  if (!ref || typeof ref !== 'object') return null;
  const candidates = [ref.purpose, ref.role, ref.category, ref.type, ref.kind];
  for (const raw of candidates) {
    const normalized = cleanString(raw).toLowerCase();
    if (normalized && Object.prototype.hasOwnProperty.call(CARD_TYPE_TO_PURPOSE, normalized)) {
      return CARD_TYPE_TO_PURPOSE[normalized];
    }
  }
  return null;
}

function isRefAdopted(ref) {
  if (!ref || typeof ref !== 'object') return false;
  if (ref.adopted === true) return true;
  if (ref.adopted === false) return false;
  const status = cleanString(ref.status).toLowerCase();
  return status === 'adopted';
}

function getRefStatus(ref) {
  if (!ref || typeof ref !== 'object') return 'missing';
  if (isNonEmptyString(ref.status)) return cleanString(ref.status).toLowerCase();
  if (ref.adopted === true) return 'adopted';
  if (ref.adopted === false) return 'unadopted';
  return 'unadopted';
}

function getRefAsset(ref) {
  if (!ref || typeof ref !== 'object') return null;
  const raw = ref.assetRef ?? ref.imageUrl ?? ref.imagePath ?? ref.uri ?? ref.url ?? null;
  return isNonEmptyString(raw) ? raw.trim() : null;
}

function getRefDisplayName(ref, fallbackId) {
  if (!ref || typeof ref !== 'object') return cleanString(fallbackId) || '未命名';
  const name = ref.name ?? ref.title ?? ref.label;
  return isNonEmptyString(name) ? name.trim() : (cleanString(fallbackId) || '未命名');
}

function indexById(collection, idKeys = ['id', 'refId', 'passportId']) {
  const map = new Map();
  if (!collection) return map;
  if (Array.isArray(collection)) {
    for (const item of collection) {
      if (!item || typeof item !== 'object') continue;
      let id = '';
      for (const k of idKeys) {
        if (isNonEmptyString(item[k])) {
          id = item[k].trim();
          break;
        }
      }
      if (id) {
        map.set(id, deepClone(item));
      }
    }
    return map;
  }
  if (isPlainObject(collection)) {
    for (const [key, item] of Object.entries(collection)) {
      if (!item || typeof item !== 'object') continue;
      const id = cleanString(item.id ?? item.refId ?? item.passportId ?? key);
      if (id) {
        map.set(id, deepClone({ ...item, id }));
      }
    }
  }
  return map;
}

/**
 * 归一化护照集合，过滤纯 UI 字段并按 id 稳定排序。
 */
export function canonicalizePassportSnapshot(passports, filterIds = null) {
  const map = indexById(passports, ['id', 'passportId', 'refId']);
  const allowSet = filterIds ? new Set([...filterIds].map((id) => cleanString(id)).filter(Boolean)) : null;
  const out = {};
  const ids = [...map.keys()]
    .filter((id) => !allowSet || allowSet.has(id))
    .sort(compareStrings);
  for (const id of ids) {
    out[id] = stripTransientFields(map.get(id));
  }
  return out;
}

function resolvePassportForRef(ref, passportMap) {
  if (!ref || passportMap.size === 0) return null;
  const candidateIds = [
    ref.passportId,
    ref.id,
    ref.refId,
  ].map(cleanString).filter(Boolean);
  for (const cid of candidateIds) {
    if (passportMap.has(cid)) {
      return { id: cid, data: passportMap.get(cid) };
    }
  }
  return null;
}

function summarizePassportAnchor(passportData) {
  if (!passportData || typeof passportData !== 'object') return '';
  const parts = [];
  const fields = [
    ['anchor', '锚点'],
    ['appearance', '外形'],
    ['wardrobe', '服装'],
    ['outfit', '服装'],
    ['lighting', '光影'],
    ['environment', '环境'],
    ['style', '风格'],
    ['description', '描述'],
    ['material', '材质'],
  ];
  for (const [key, label] of fields) {
    if (isNonEmptyString(passportData[key])) {
      parts.push(`${label}：${passportData[key].trim()}`);
    }
  }
  return parts.join('；');
}

function extractRequiredScenes(target, refMap) {
  const seen = new Map();
  const addScene = (entry) => {
    if (!entry) return;
    if (typeof entry === 'string') {
      const id = entry.trim();
      if (!id || seen.has(id)) return;
      const card = refMap.get(id);
      seen.set(id, {
        id,
        name: card ? getRefDisplayName(card, id) : id,
      });
      return;
    }
    if (isPlainObject(entry)) {
      const id = cleanString(entry.id ?? entry.sceneId ?? entry.refId);
      if (!id || seen.has(id)) return;
      const card = refMap.get(id);
      const explicitName = entry.name ?? entry.title ?? entry.label;
      seen.set(id, {
        id,
        name: isNonEmptyString(explicitName)
          ? explicitName.trim()
          : (card ? getRefDisplayName(card, id) : id),
      });
    }
  };

  if (target && typeof target === 'object') {
    if (Array.isArray(target.requiredScenes)) {
      for (const s of target.requiredScenes) addScene(s);
    }
    if (Array.isArray(target.requiredSceneIds)) {
      for (const id of target.requiredSceneIds) addScene(id);
    }
    if (target.requiredScene) {
      addScene(target.requiredScene);
    }
    if (isNonEmptyString(target.sceneId)) {
      addScene(target.sceneId);
    }
  }

  return [...seen.values()].sort((a, b) => compareStrings(a.id, b.id));
}

function getEdgeSourceId(edge) {
  return cleanString(edge?.source ?? edge?.sourceId ?? edge?.from ?? edge?.refId);
}

function getEdgeTargetId(edge) {
  return cleanString(edge?.target ?? edge?.targetId ?? edge?.to);
}

function getEdgeRawPurpose(edge) {
  const raw = edge?.purpose ?? edge?.port ?? edge?.role ?? edge?.targetHandle;
  return raw === undefined || raw === null ? '' : String(raw).trim();
}

function compareOrderedRefs(a, b) {
  const ao = Number.isFinite(a.order) ? a.order : Number.POSITIVE_INFINITY;
  const bo = Number.isFinite(b.order) ? b.order : Number.POSITIVE_INFINITY;
  if (ao !== bo) return ao - bo;
  const ap = PURPOSE_SORT_ORDER[a.purpose] ?? 99;
  const bp = PURPOSE_SORT_ORDER[b.purpose] ?? 99;
  if (ap !== bp) return ap - bp;
  const byRef = compareStrings(a.refId, b.refId);
  if (byRef !== 0) return byRef;
  return compareStrings(a.edgeId, b.edgeId);
}

/**
 * 校验目标的参考连线：adopted 状态 + 端口用途(character/scene/prop/style) + 缺场景连线检测。
 */
export function validateReferences(input = {}) {
  if (!isPlainObject(input)) {
    throw new TypeError('validateReferences input must be an object');
  }

  const target = isPlainObject(input.target) ? deepClone(input.target) : {};
  const targetId = cleanString(target.id ?? input.targetId ?? '');
  const requireScene = input.requireScene !== undefined
    ? Boolean(input.requireScene)
    : (target.requireScene !== undefined ? Boolean(target.requireScene) : true);
  const requireAsset = Boolean(input.requireAsset);

  const refMap = indexById(input.references, ['id', 'refId']);
  const passportMap = indexById(input.passports, ['id', 'passportId', 'refId']);
  const rawEdges = Array.isArray(input.edges) ? input.edges : [];

  const relevantEdges = rawEdges.filter((edge) => {
    if (!isPlainObject(edge)) return false;
    const edgeTarget = getEdgeTargetId(edge);
    if (!edgeTarget || !targetId) return true;
    return edgeTarget === targetId;
  });

  const diagnostics = [];
  const validCandidates = [];
  const rejectedRefs = [];
  const seenRefPurpose = new Map();

  for (let i = 0; i < relevantEdges.length; i += 1) {
    const edge = relevantEdges[i];
    const edgeId = cleanString(edge.id ?? `edge_${i + 1}`);
    const refId = getEdgeSourceId(edge);
    const rawPurpose = getEdgeRawPurpose(edge);
    const portPurpose = normalizePurpose(rawPurpose);

    if (!portPurpose) {
      const msg = rawPurpose
        ? `参考连线「${edgeId}」端口用途无效：「${rawPurpose}」，仅允许 ${REF_PURPOSES.join('/')}`
        : `参考连线「${edgeId}」缺少端口用途，仅允许 ${REF_PURPOSES.join('/')}`;
      diagnostics.push({
        code: DIAGNOSTIC_CODES.REF_INVALID_PURPOSE,
        severity: 'error',
        message: msg,
        edgeId,
        refId: refId || null,
        port: rawPurpose || null,
        targetId: targetId || null,
      });
      rejectedRefs.push({
        edgeId,
        refId: refId || null,
        port: rawPurpose || null,
        reason: DIAGNOSTIC_CODES.REF_INVALID_PURPOSE,
      });
      continue;
    }

    const ref = refId ? refMap.get(refId) : null;
    if (!ref) {
      diagnostics.push({
        code: DIAGNOSTIC_CODES.REF_MISSING_NODE,
        severity: 'error',
        message: `参考连线「${edgeId}」指向的参考卡不存在：${refId || '(空)'}`,
        edgeId,
        refId: refId || null,
        port: portPurpose,
        targetId: targetId || null,
      });
      rejectedRefs.push({
        edgeId,
        refId: refId || null,
        port: portPurpose,
        reason: DIAGNOSTIC_CODES.REF_MISSING_NODE,
      });
      continue;
    }

    const refName = getRefDisplayName(ref, refId);
    const cardPurpose = inferRefCardPurpose(ref);

    if (cardPurpose && cardPurpose !== portPurpose) {
      diagnostics.push({
        code: DIAGNOSTIC_CODES.REF_PURPOSE_MISMATCH,
        severity: 'error',
        message: `参考卡「${refName}」(${refId}) 用途为 ${cardPurpose}，与端口用途 ${portPurpose} 不匹配`,
        edgeId,
        refId,
        port: portPurpose,
        targetId: targetId || null,
        details: { cardPurpose, portPurpose },
      });
      rejectedRefs.push({
        edgeId,
        refId,
        name: refName,
        port: portPurpose,
        cardPurpose,
        reason: DIAGNOSTIC_CODES.REF_PURPOSE_MISMATCH,
      });
      continue;
    }

    if (!isRefAdopted(ref)) {
      const status = getRefStatus(ref);
      diagnostics.push({
        code: DIAGNOSTIC_CODES.REF_NOT_ADOPTED,
        severity: 'error',
        message: `参考卡「${refName}」(${refId}) 未处于 adopted 状态（当前：${status}），禁止进入编译`,
        edgeId,
        refId,
        port: portPurpose,
        targetId: targetId || null,
        details: { status },
      });
      rejectedRefs.push({
        edgeId,
        refId,
        name: refName,
        port: portPurpose,
        status,
        reason: DIAGNOSTIC_CODES.REF_NOT_ADOPTED,
      });
      continue;
    }

    const assetRef = getRefAsset(ref);
    if (requireAsset && !assetRef) {
      diagnostics.push({
        code: DIAGNOSTIC_CODES.REF_MISSING_ASSET,
        severity: 'error',
        message: `参考卡「${refName}」(${refId}) 缺少可用图片/素材引用`,
        edgeId,
        refId,
        port: portPurpose,
        targetId: targetId || null,
      });
      rejectedRefs.push({
        edgeId,
        refId,
        name: refName,
        port: portPurpose,
        reason: DIAGNOSTIC_CODES.REF_MISSING_ASSET,
      });
      continue;
    }

    const dedupeKey = `${portPurpose}::${refId}`;
    if (seenRefPurpose.has(dedupeKey)) {
      diagnostics.push({
        code: DIAGNOSTIC_CODES.DUPLICATE_REF_CONNECTION,
        severity: 'warning',
        message: `参考卡「${refName}」(${refId}) 在 ${portPurpose} 端口重复连线，已按首次连线去重`,
        edgeId,
        refId,
        port: portPurpose,
        targetId: targetId || null,
        details: { firstEdgeId: seenRefPurpose.get(dedupeKey) },
      });
      continue;
    }
    seenRefPurpose.set(dedupeKey, edgeId);

    const passportEntry = resolvePassportForRef(ref, passportMap);
    const passportHash = passportEntry ? computeBasisHash(stripTransientFields(passportEntry.data)) : null;

    validCandidates.push({
      edgeId,
      refId,
      name: refName,
      purpose: portPurpose,
      purposeLabel: REF_PURPOSE_LABELS[portPurpose],
      order: Number.isFinite(edge.order) ? Number(edge.order) : null,
      adopted: true,
      version: ref.version ?? ref.rev ?? null,
      assetRef,
      assetHash: isNonEmptyString(ref.assetHash) ? ref.assetHash.trim() : (assetRef ? computeBasisHash(assetRef) : null),
      passportId: passportEntry ? passportEntry.id : null,
      passportHash,
      passportSummary: passportEntry ? summarizePassportAnchor(passportEntry.data) : '',
    });
  }

  validCandidates.sort(compareOrderedRefs);
  const validRefs = validCandidates.map((item, idx) => ({
    index: idx + 1,
    tag: `[图${idx + 1}]`,
    ...item,
  }));

  // 检查场景连线是否缺失，并明确指出缺少哪张场景卡。
  const connectedSceneIds = new Set(
    validRefs.filter((r) => r.purpose === 'scene').map((r) => r.refId)
  );
  const attemptedSceneIds = new Set(
    relevantEdges
      .filter((edge) => normalizePurpose(getEdgeRawPurpose(edge)) === 'scene')
      .map((edge) => getEdgeSourceId(edge))
      .filter(Boolean)
  );

  const requiredScenes = extractRequiredScenes(target, refMap);
  const missingScenes = [];

  if (requiredScenes.length > 0) {
    for (const scene of requiredScenes) {
      if (connectedSceneIds.has(scene.id)) continue;
      const attemptedButInvalid = attemptedSceneIds.has(scene.id);
      const reason = attemptedButInvalid
        ? 'SCENE_REF_INVALID_OR_UNADOPTED'
        : 'SCENE_NOT_CONNECTED';
      missingScenes.push({
        id: scene.id,
        name: scene.name,
        reason,
      });
      const label = scene.name !== scene.id
        ? `「${scene.name}」(${scene.id})`
        : `「${scene.id}」`;
      diagnostics.push({
        code: DIAGNOSTIC_CODES.MISSING_SCENE_CONNECTION,
        severity: 'error',
        message: attemptedButInvalid
          ? `缺少有效场景连线：场景卡${label}已连线但未通过校验（未采用或存在错误）`
          : `缺少场景连线：未连接场景卡${label}`,
        refId: scene.id,
        port: 'scene',
        targetId: targetId || null,
        details: { missingSceneId: scene.id, missingSceneName: scene.name, reason },
      });
    }
  } else if (requireScene && connectedSceneIds.size === 0) {
    const catalogScenes = [...refMap.entries()]
      .filter(([, ref]) => inferRefCardPurpose(ref) === 'scene')
      .map(([id, ref]) => ({ id, name: getRefDisplayName(ref, id) }))
      .sort((a, b) => compareStrings(a.id, b.id));

    if (catalogScenes.length > 0) {
      for (const scene of catalogScenes) {
        const attemptedButInvalid = attemptedSceneIds.has(scene.id);
        missingScenes.push({
          id: scene.id,
          name: scene.name,
          reason: attemptedButInvalid ? 'SCENE_REF_INVALID_OR_UNADOPTED' : 'SCENE_NOT_CONNECTED',
        });
      }
      const namesList = catalogScenes
        .map((s) => (s.name !== s.id ? `「${s.name}」(${s.id})` : `「${s.id}」`))
        .join('、');
      diagnostics.push({
        code: DIAGNOSTIC_CODES.MISSING_SCENE_CONNECTION,
        severity: 'error',
        message: `缺少场景连线：未连接可用场景卡（候选：${namesList}）`,
        port: 'scene',
        targetId: targetId || null,
        details: { missingScenes: catalogScenes },
      });
    } else {
      missingScenes.push({
        id: null,
        name: null,
        reason: 'NO_SCENE_CONNECTED',
      });
      diagnostics.push({
        code: DIAGNOSTIC_CODES.MISSING_SCENE_CONNECTION,
        severity: 'error',
        message: '缺少场景连线：未指定且未连接任何场景卡',
        port: 'scene',
        targetId: targetId || null,
        details: { missingScenes: [] },
      });
    }
  }

  const ok = !diagnostics.some((d) => d.severity === 'error');
  return {
    ok,
    targetId: targetId || null,
    validRefs,
    rejectedRefs,
    missingScenes,
    diagnostics,
  };
}

/**
 * 格式化参考有序清单行文本，形如 `[图1] 角色 · 林墨 (char_lin)`。
 */
export function formatReferenceManifest(orderedRefs = []) {
  if (!Array.isArray(orderedRefs) || orderedRefs.length === 0) {
    return '';
  }
  return orderedRefs
    .map((ref) => {
      const label = ref.purposeLabel ?? REF_PURPOSE_LABELS[ref.purpose] ?? ref.purpose;
      const summary = ref.passportSummary ? ` — ${ref.passportSummary}` : '';
      return `${ref.tag} ${label} · ${ref.name} (${ref.refId})${summary}`;
    })
    .join('\n');
}

function resolvePromptBody(target, input) {
  if (isNonEmptyString(input.prompt)) {
    return input.prompt.trim();
  }
  const parts = [];
  if (isNonEmptyString(target.prompt)) {
    parts.push(target.prompt.trim());
  } else {
    if (isNonEmptyString(target.action)) parts.push(target.action.trim());
    if (isNonEmptyString(target.visual)) parts.push(target.visual.trim());
  }
  if (isNonEmptyString(target.camera)) {
    parts.push(`镜头：${target.camera.trim()}`);
  }
  if (isNonEmptyString(target.lighting)) {
    parts.push(`光影：${target.lighting.trim()}`);
  }
  if (isNonEmptyString(target.dialogue)) {
    parts.push(`对白：${target.dialogue.trim()}`);
  }
  return parts.join('\n');
}

function replaceRefPlaceholders(body, orderedRefs) {
  if (!body || orderedRefs.length === 0) return body;
  const tagByRefId = new Map();
  for (const ref of orderedRefs) {
    if (!tagByRefId.has(ref.refId)) {
      tagByRefId.set(ref.refId, ref.tag);
    }
  }
  return body
    .replace(/\{\{ref:([^}\s]+)\}\}/g, (match, id) => tagByRefId.get(id) ?? match)
    .replace(/@([A-Za-z0-9_.-]+)/g, (match, id) => tagByRefId.get(id) ?? match);
}

function assembleFullPrompt(resolvedBody, orderedRefs, input) {
  const sections = [];
  if (orderedRefs.length > 0) {
    sections.push(`【参考图清单】\n${formatReferenceManifest(orderedRefs)}`);
  }
  if (resolvedBody) {
    sections.push(`【画面提示词】\n${resolvedBody}`);
  }
  const constraints = Array.isArray(input.constraints)
    ? input.constraints.map(cleanString).filter(Boolean)
    : (isNonEmptyString(input.constraints) ? [input.constraints.trim()] : []);
  if (constraints.length > 0) {
    sections.push(`【约束】\n${constraints.join('；')}`);
  }
  return sections.join('\n\n');
}

function collectRelevantPassportIds(validRefs, target) {
  const ids = new Set();
  for (const ref of validRefs) {
    if (ref.passportId) ids.add(ref.passportId);
  }
  if (target && Array.isArray(target.passportIds)) {
    for (const id of target.passportIds) {
      if (isNonEmptyString(id)) ids.add(id.trim());
    }
  }
  return ids;
}

/**
 * 编译预览：返回冻结的 prompt 全文、参考有序清单 [图N]、诊断信息、basisHash 及 basisChanged 标记。
 */
export function compilePreview(input = {}) {
  if (!isPlainObject(input)) {
    throw new TypeError('compilePreview input must be an object');
  }

  const target = isPlainObject(input.target) ? deepClone(input.target) : {};
  const targetId = cleanString(target.id ?? input.targetId ?? '');
  const protocol = cleanString(input.protocol ?? input.targetEngine ?? 'default').toLowerCase() || 'default';
  const validation = validateReferences({ ...input, target, targetId });
  const diagnostics = deepClone(validation.diagnostics);

  const rawPromptBody = resolvePromptBody(target, input);
  const resolvedPromptBody = replaceRefPlaceholders(rawPromptBody, validation.validRefs);
  if (!resolvedPromptBody) {
    diagnostics.push({
      code: DIAGNOSTIC_CODES.PROMPT_EMPTY,
      severity: 'warning',
      message: '编译预览提示词正文为空',
      targetId: targetId || null,
    });
  }

  const prompt = assembleFullPrompt(resolvedPromptBody, validation.validRefs, input);

  // 只纳入本镜头实际关联的护照，避免无关角色修改引发误报。
  const relevantPassportIds = collectRelevantPassportIds(validation.validRefs, target);
  const passportSnapshot = canonicalizePassportSnapshot(input.passports, relevantPassportIds);
  const passportHash = computeBasisHash(passportSnapshot);

  const basis = {
    version: COMPILE_PREVIEW_SCHEMA_VERSION,
    targetId: targetId || null,
    protocol,
    promptBody: resolvedPromptBody,
    orderedRefs: validation.validRefs.map((ref) => ({
      index: ref.index,
      tag: ref.tag,
      refId: ref.refId,
      purpose: ref.purpose,
      version: ref.version,
      assetHash: ref.assetHash,
      passportId: ref.passportId,
      passportHash: ref.passportHash,
    })),
    passportSnapshot,
    missingSceneIds: validation.missingScenes.map((s) => s.id).filter(Boolean).sort(compareStrings),
  };

  const basisHash = computeBasisHash(basis);

  const previousPreview = isPlainObject(input.previousPreview) ? input.previousPreview : null;
  const previousBasisHash = isNonEmptyString(input.previousBasisHash)
    ? input.previousBasisHash.trim()
    : (isNonEmptyString(input.frozenBasisHash)
      ? input.frozenBasisHash.trim()
      : (isNonEmptyString(previousPreview?.basisHash) ? previousPreview.basisHash.trim() : null));

  const previousPassportHash = isNonEmptyString(input.previousPassportHash)
    ? input.previousPassportHash.trim()
    : (isNonEmptyString(previousPreview?.passportHash) ? previousPreview.passportHash.trim() : null);

  const basisChanged = previousBasisHash !== null && previousBasisHash !== basisHash;
  const passportChanged = previousPassportHash !== null && previousPassportHash !== passportHash;

  if (passportChanged) {
    diagnostics.push({
      code: DIAGNOSTIC_CODES.PASSPORT_CHANGED,
      severity: 'warning',
      message: `关联护照已变更（${previousPassportHash} -> ${passportHash}），请确认后再重新生成`,
      targetId: targetId || null,
      details: { previousPassportHash, passportHash },
    });
  }

  if (basisChanged) {
    diagnostics.push({
      code: DIAGNOSTIC_CODES.BASIS_CHANGED,
      severity: 'warning',
      message: passportChanged
        ? `编译基准已变更（因护照变更：${previousBasisHash} -> ${basisHash}）`
        : `编译基准已变更（${previousBasisHash} -> ${basisHash}）`,
      targetId: targetId || null,
      details: { previousBasisHash, basisHash, passportChanged },
    });
  }

  const ok = !diagnostics.some((d) => d.severity === 'error');
  const frozenAt = input.frozenAt !== undefined
    ? input.frozenAt
    : (input.now !== undefined ? input.now : null);

  const preview = {
    schemaVersion: COMPILE_PREVIEW_SCHEMA_VERSION,
    ok,
    status: ok ? 'ready' : 'blocked',
    targetId: targetId || null,
    protocol,
    prompt,
    promptBody: resolvedPromptBody,
    references: validation.validRefs,
    referenceTags: validation.validRefs.map((ref) => ref.tag),
    rejectedRefs: validation.rejectedRefs,
    missingScenes: validation.missingScenes,
    diagnostics,
    basis,
    basisHash,
    passportHash,
    previousBasisHash,
    previousPassportHash,
    basisChanged,
    passportChanged,
    frozen: true,
    frozenAt,
  };

  return deepFreeze(preview);
}

/**
 * 对比已冻结的预览与当前输入/护照状态，列出变更的护照并标记 basisChanged。
 */
export function detectBasisChange(frozenPreview, currentInput = {}) {
  if (!isPlainObject(frozenPreview) || !isNonEmptyString(frozenPreview.basisHash)) {
    throw new TypeError('frozenPreview must be a valid preview object with basisHash');
  }
  const preview = compilePreview({
    ...currentInput,
    previousPreview: frozenPreview,
  });

  const beforePassports = isPlainObject(frozenPreview.basis?.passportSnapshot)
    ? frozenPreview.basis.passportSnapshot
    : {};
  const afterPassports = isPlainObject(preview.basis?.passportSnapshot)
    ? preview.basis.passportSnapshot
    : {};

  const allIds = [...new Set([...Object.keys(beforePassports), ...Object.keys(afterPassports)])]
    .sort(compareStrings);
  const changedPassports = [];

  for (const id of allIds) {
    const hasBefore = Object.prototype.hasOwnProperty.call(beforePassports, id);
    const hasAfter = Object.prototype.hasOwnProperty.call(afterPassports, id);
    if (!hasBefore && hasAfter) {
      changedPassports.push({
        id,
        reason: 'added',
        beforeHash: null,
        afterHash: computeBasisHash(afterPassports[id]),
      });
    } else if (hasBefore && !hasAfter) {
      changedPassports.push({
        id,
        reason: 'removed',
        beforeHash: computeBasisHash(beforePassports[id]),
        afterHash: null,
      });
    } else {
      const beforeHash = computeBasisHash(beforePassports[id]);
      const afterHash = computeBasisHash(afterPassports[id]);
      if (beforeHash !== afterHash) {
        changedPassports.push({
          id,
          reason: 'modified',
          beforeHash,
          afterHash,
        });
      }
    }
  }

  return deepFreeze({
    basisChanged: preview.basisChanged,
    passportChanged: preview.passportChanged,
    frozenBasisHash: frozenPreview.basisHash,
    currentBasisHash: preview.basisHash,
    frozenPassportHash: frozenPreview.passportHash ?? null,
    currentPassportHash: preview.passportHash,
    changedPassports,
    diagnostics: preview.diagnostics,
    preview,
  });
}
