/**
 * ReelNode - assetLinks.js
 * 全局资产库与跨项目/分集节点链接作用域（纯逻辑、ESM、零外部依赖、无 fs）。
 *
 * 数据模型：
 *   {
 *     version: 1,
 *     assets: [{ id, kind, name, fields, revision, createdAt, updatedAt }],
 *     links:  [{ assetId, projectId, nodeId, scope }]
 *   }
 *
 * - kind:  'character' | 'scene' | 'voice' | 'prop' | 'style'
 * - scope: 'project' | 'episode'
 * - 所有写操作返回 { ok: true, store, ... }（不修改入参 store），
 *   非法输入返回 { ok: false, error: CODE }。
 */

import { markDownstreamStale } from './stalePropagation.js';

export const ASSET_STORE_VERSION = 1;
export const ASSET_KINDS = Object.freeze(['character', 'scene', 'voice', 'prop', 'style']);
export const ASSET_SCOPES = Object.freeze(['project', 'episode']);
export const DEFAULT_LINK_SCOPE = 'project';

const ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;
const NODE_ID_PATTERN = /^[a-zA-Z0-9_.:-]{1,120}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const LIMITS = Object.freeze({
  name: 120,
});

export const ASSET_LINKS_ERROR_CODES = Object.freeze({
  ASSET_ID_INVALID: 'ASSET_ID_INVALID',
  ASSET_ID_DUPLICATE: 'ASSET_ID_DUPLICATE',
  ASSET_NOT_FOUND: 'ASSET_NOT_FOUND',
  ASSET_KIND_INVALID: 'ASSET_KIND_INVALID',
  NAME_REQUIRED: 'NAME_REQUIRED',
  NAME_TOO_LONG: 'NAME_TOO_LONG',
  FIELDS_INVALID: 'FIELDS_INVALID',
  PATCH_EMPTY: 'PATCH_EMPTY',
  PROJECT_ID_INVALID: 'PROJECT_ID_INVALID',
  NODE_ID_INVALID: 'NODE_ID_INVALID',
  LINK_SCOPE_INVALID: 'LINK_SCOPE_INVALID',
  LINK_ALREADY_EXISTS: 'LINK_ALREADY_EXISTS',
  LINK_NOT_FOUND: 'LINK_NOT_FOUND',
});

const C = ASSET_LINKS_ERROR_CODES;

/* ---------------------------------------------------------------- helpers */

function isObj(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function has(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function str(v) {
  return typeof v === 'string' ? v.trim() : '';
}

function isoOrNull(v) {
  const s = str(v);
  if (!s) return null;
  return Number.isNaN(Date.parse(s)) ? null : s;
}

function nowIso(opts) {
  if (isObj(opts) && opts.now !== undefined && opts.now !== null) {
    if (opts.now instanceof Date && !Number.isNaN(opts.now.getTime())) {
      return opts.now.toISOString();
    }
    if (typeof opts.now === 'string' && !Number.isNaN(Date.parse(opts.now))) {
      return opts.now.trim();
    }
    if (typeof opts.now === 'number' && Number.isFinite(opts.now)) {
      return new Date(opts.now).toISOString();
    }
  }
  return new Date().toISOString();
}

function isSafeId(id) {
  return typeof id === 'string' && ID_PATTERN.test(id) && !FORBIDDEN_KEYS.has(id);
}

function isSafeNodeId(id) {
  return typeof id === 'string' && NODE_ID_PATTERN.test(id) && !FORBIDDEN_KEYS.has(id);
}

function fnv32(text) {
  let h = 0x811c9dc5;
  const s = String(text);
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function safeSlug(raw, fallback = 'asset') {
  const source = str(String(raw ?? ''));
  const ascii = source
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
  const hasNonAscii = /[^\x00-\x7f]/.test(source);
  let out;
  if (ascii && !hasNonAscii) out = ascii;
  else if (source) out = ascii ? `${ascii}-${fnv32(source)}` : `u${fnv32(source)}`;
  else out = fallback;
  return out.slice(0, 50);
}

function generateAssetId(kind, name, existingIds) {
  const base = `${kind}-${safeSlug(name, 'item')}`.slice(0, 70);
  let candidate = base;
  let n = 2;
  while (existingIds.has(candidate) || FORBIDDEN_KEYS.has(candidate)) {
    const suffix = `-${n}`;
    candidate = `${base.slice(0, 80 - suffix.length)}${suffix}`;
    n += 1;
  }
  return candidate;
}

function cloneValue(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (seen.has(value)) return null;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => cloneValue(item, seen));
  }
  const out = {};
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    out[key] = cloneValue(value[key], seen);
  }
  return out;
}

function cloneFields(raw) {
  return isObj(raw) ? cloneValue(raw) : {};
}

function cloneAsset(asset) {
  return {
    id: asset.id,
    kind: asset.kind,
    name: asset.name,
    fields: cloneFields(asset.fields),
    revision: asset.revision,
    createdAt: asset.createdAt,
    updatedAt: asset.updatedAt,
  };
}

function cloneLink(link) {
  return {
    assetId: link.assetId,
    projectId: link.projectId,
    nodeId: link.nodeId,
    scope: link.scope,
  };
}

function linkKey(assetId, projectId, nodeId) {
  return `${assetId}\0${projectId}\0${nodeId}`;
}

function fail(error) {
  return { ok: false, error };
}

/* -------------------------------------------------------- normalization */

function normalizeAssetEntry(raw) {
  if (!isObj(raw) || !isSafeId(raw.id)) return null;
  const kind = str(raw.kind);
  if (!ASSET_KINDS.includes(kind)) return null;
  const rev = Number(raw.revision);
  return {
    id: raw.id,
    kind,
    name: str(raw.name).slice(0, LIMITS.name) || raw.id,
    fields: cloneFields(raw.fields),
    revision: Number.isInteger(rev) && rev >= 1 ? rev : 1,
    createdAt: isoOrNull(raw.createdAt),
    updatedAt: isoOrNull(raw.updatedAt),
  };
}

function normalizeLinkEntry(raw) {
  if (!isObj(raw)) return null;
  if (!isSafeId(raw.assetId) || !isSafeId(raw.projectId) || !isSafeNodeId(raw.nodeId)) return null;
  const rawScope = str(raw.scope);
  const scope = ASSET_SCOPES.includes(rawScope) ? rawScope : DEFAULT_LINK_SCOPE;
  return {
    assetId: raw.assetId,
    projectId: raw.projectId,
    nodeId: raw.nodeId,
    scope,
  };
}

/**
 * 容错规整资产仓库：丢弃无效/重复 id 资产，丢弃无效/重复/悬空链接，返回新对象。
 */
export function normalizeAssetStore(raw) {
  const src = isObj(raw) ? raw : {};
  const assets = [];
  const assetIds = new Set();
  for (const item of Array.isArray(src.assets) ? src.assets : []) {
    const entry = normalizeAssetEntry(item);
    if (!entry || assetIds.has(entry.id)) continue;
    assetIds.add(entry.id);
    assets.push(entry);
  }
  const links = [];
  const seenLinks = new Set();
  for (const item of Array.isArray(src.links) ? src.links : []) {
    const link = normalizeLinkEntry(item);
    if (!link || !assetIds.has(link.assetId)) continue;
    const key = linkKey(link.assetId, link.projectId, link.nodeId);
    if (seenLinks.has(key)) continue;
    seenLinks.add(key);
    links.push(link);
  }
  return { version: ASSET_STORE_VERSION, assets, links };
}

/* ----------------------------------------------------------- asset CRUD */

/**
 * 新增全局资产（revision 从 1 开始）。
 * input: { id?, kind, name, fields? }
 */
export function createAsset(store, input, opts = {}) {
  const base = normalizeAssetStore(store);
  if (!isObj(input)) return fail(C.ASSET_KIND_INVALID);

  const kind = str(input.kind);
  if (!ASSET_KINDS.includes(kind)) return fail(C.ASSET_KIND_INVALID);

  const name = str(input.name);
  if (!name) return fail(C.NAME_REQUIRED);
  if (name.length > LIMITS.name) return fail(C.NAME_TOO_LONG);

  if (input.fields !== undefined && input.fields !== null && !isObj(input.fields)) {
    return fail(C.FIELDS_INVALID);
  }
  const fields = cloneFields(input.fields);

  const existingIds = new Set(base.assets.map((a) => a.id));
  let id;
  if (has(input, 'id') && input.id !== undefined && input.id !== null && input.id !== '') {
    if (!isSafeId(input.id)) return fail(C.ASSET_ID_INVALID);
    if (existingIds.has(input.id)) return fail(C.ASSET_ID_DUPLICATE);
    id = input.id;
  } else {
    id = generateAssetId(kind, name, existingIds);
  }

  const ts = nowIso(opts);
  const asset = {
    id,
    kind,
    name,
    fields,
    revision: 1,
    createdAt: ts,
    updatedAt: ts,
  };
  const nextStore = {
    version: ASSET_STORE_VERSION,
    assets: [...base.assets, asset],
    links: base.links,
  };
  return { ok: true, store: nextStore, asset: cloneAsset(asset) };
}

/**
 * 更新全局资产：revision + 1，并返回受影响 links。
 * patch 支持 { name?, kind?, fields? }；默认浅合并 fields（opts.replaceFields=true 时整体替换）。
 */
export function updateAsset(store, id, patch, opts = {}) {
  if (!isSafeId(id)) return fail(C.ASSET_ID_INVALID);
  const base = normalizeAssetStore(store);
  const idx = base.assets.findIndex((a) => a.id === id);
  if (idx < 0) return fail(C.ASSET_NOT_FOUND);
  if (!isObj(patch)) return fail(C.PATCH_EMPTY);

  const existing = base.assets[idx];
  let changedKeys = 0;
  let nextKind = existing.kind;
  let nextName = existing.name;
  let nextFields = cloneFields(existing.fields);

  if (has(patch, 'kind')) {
    const k = str(patch.kind);
    if (!ASSET_KINDS.includes(k)) return fail(C.ASSET_KIND_INVALID);
    nextKind = k;
    changedKeys += 1;
  }
  if (has(patch, 'name')) {
    const n = str(patch.name);
    if (!n) return fail(C.NAME_REQUIRED);
    if (n.length > LIMITS.name) return fail(C.NAME_TOO_LONG);
    nextName = n;
    changedKeys += 1;
  }
  if (has(patch, 'fields')) {
    if (!isObj(patch.fields)) return fail(C.FIELDS_INVALID);
    const incoming = cloneFields(patch.fields);
    nextFields = opts && opts.replaceFields === true
      ? incoming
      : { ...nextFields, ...incoming };
    changedKeys += 1;
  }

  if (changedKeys === 0) return fail(C.PATCH_EMPTY);

  const updated = {
    id: existing.id,
    kind: nextKind,
    name: nextName,
    fields: nextFields,
    revision: existing.revision + 1,
    createdAt: existing.createdAt,
    updatedAt: nowIso(opts),
  };
  const nextAssets = base.assets.slice();
  nextAssets[idx] = updated;
  const affectedLinks = base.links.filter((l) => l.assetId === id).map(cloneLink);
  const nextStore = {
    version: ASSET_STORE_VERSION,
    assets: nextAssets,
    links: base.links,
  };
  return {
    ok: true,
    store: nextStore,
    asset: cloneAsset(updated),
    links: affectedLinks,
  };
}

/**
 * 删除全局资产并级联移除其所有链接。
 */
export function deleteAsset(store, id) {
  if (!isSafeId(id)) return fail(C.ASSET_ID_INVALID);
  const base = normalizeAssetStore(store);
  const existing = base.assets.find((a) => a.id === id);
  if (!existing) return fail(C.ASSET_NOT_FOUND);

  const removedLinks = base.links.filter((l) => l.assetId === id).map(cloneLink);
  const nextStore = {
    version: ASSET_STORE_VERSION,
    assets: base.assets.filter((a) => a.id !== id),
    links: base.links.filter((l) => l.assetId !== id),
  };
  return {
    ok: true,
    store: nextStore,
    asset: cloneAsset(existing),
    removedLinks,
  };
}

/* ---------------------------------------------------------------- links */

/**
 * 创建资产与项目节点之间的链接。
 * input: { assetId, projectId, nodeId, scope? }
 */
export function linkAsset(store, input) {
  if (!isObj(input)) return fail(C.ASSET_ID_INVALID);
  if (!isSafeId(input.assetId)) return fail(C.ASSET_ID_INVALID);
  if (!isSafeId(input.projectId)) return fail(C.PROJECT_ID_INVALID);
  if (!isSafeNodeId(input.nodeId)) return fail(C.NODE_ID_INVALID);

  let scope = DEFAULT_LINK_SCOPE;
  if (input.scope !== undefined && input.scope !== null && input.scope !== '') {
    if (typeof input.scope !== 'string') return fail(C.LINK_SCOPE_INVALID);
    const s = str(input.scope);
    if (!ASSET_SCOPES.includes(s)) return fail(C.LINK_SCOPE_INVALID);
    scope = s;
  }

  const base = normalizeAssetStore(store);
  if (!base.assets.some((a) => a.id === input.assetId)) return fail(C.ASSET_NOT_FOUND);

  const key = linkKey(input.assetId, input.projectId, input.nodeId);
  if (base.links.some((l) => linkKey(l.assetId, l.projectId, l.nodeId) === key)) {
    return fail(C.LINK_ALREADY_EXISTS);
  }

  const link = {
    assetId: input.assetId,
    projectId: input.projectId,
    nodeId: input.nodeId,
    scope,
  };
  const nextStore = {
    version: ASSET_STORE_VERSION,
    assets: base.assets,
    links: [...base.links, link],
  };
  return { ok: true, store: nextStore, link: cloneLink(link) };
}

/**
 * 解除资产与项目节点之间的链接。
 * input: { assetId, projectId, nodeId }
 */
export function unlinkAsset(store, input) {
  if (!isObj(input)) return fail(C.ASSET_ID_INVALID);
  if (!isSafeId(input.assetId)) return fail(C.ASSET_ID_INVALID);
  if (!isSafeId(input.projectId)) return fail(C.PROJECT_ID_INVALID);
  if (!isSafeNodeId(input.nodeId)) return fail(C.NODE_ID_INVALID);

  const base = normalizeAssetStore(store);
  const key = linkKey(input.assetId, input.projectId, input.nodeId);
  const idx = base.links.findIndex((l) => linkKey(l.assetId, l.projectId, l.nodeId) === key);
  if (idx < 0) return fail(C.LINK_NOT_FOUND);

  const removed = base.links[idx];
  const nextStore = {
    version: ASSET_STORE_VERSION,
    assets: base.assets,
    links: base.links.filter((_, i) => i !== idx),
  };
  return { ok: true, store: nextStore, link: cloneLink(removed) };
}

/* -------------------------------------------------------------- queries */

/**
 * 查询某项目关联的全部资产（返回 [{ asset, link }]，均为副本）。
 */
export function assetsForProject(store, projectId) {
  if (!isSafeId(projectId)) return [];
  const base = normalizeAssetStore(store);
  const assetById = new Map(base.assets.map((a) => [a.id, a]));
  const out = [];
  for (const link of base.links) {
    if (link.projectId !== projectId) continue;
    const asset = assetById.get(link.assetId);
    if (!asset) continue;
    out.push({ asset: cloneAsset(asset), link: cloneLink(link) });
  }
  return out;
}

/**
 * 查询某资产的全部链接（返回副本数组）。
 */
export function linksForAsset(store, assetId) {
  if (!isSafeId(assetId)) return [];
  const base = normalizeAssetStore(store);
  return base.links.filter((l) => l.assetId === assetId).map(cloneLink);
}

/* ---------------------------------------------------- stale propagation */

/**
 * 当全局资产变更时，复用 markDownstreamStale 把该资产链接的节点及其下游全部标 stale。
 * - opts.projectId 可选，限定只标记该项目的链接节点。
 * - reason 包含资产名与 revision。
 */
export function markLinkedNodesStale(nodes = [], edges = [], store, assetId, opts = {}) {
  if (!isSafeId(assetId)) return fail(C.ASSET_ID_INVALID);
  const base = normalizeAssetStore(store);
  const asset = base.assets.find((a) => a.id === assetId);
  if (!asset) return fail(C.ASSET_NOT_FOUND);

  const options = isObj(opts) ? opts : {};
  let projectId = null;
  if (options.projectId !== undefined && options.projectId !== null && options.projectId !== '') {
    if (!isSafeId(options.projectId)) return fail(C.PROJECT_ID_INVALID);
    projectId = options.projectId;
  }

  const matchedLinks = base.links.filter((l) => (
    l.assetId === assetId && (projectId === null || l.projectId === projectId)
  ));
  const linkedNodeIds = [...new Set(matchedLinks.map((l) => l.nodeId))];

  const reasonBase = options.reason ? str(options.reason) : 'asset_updated';
  const reason = `${reasonBase}:${asset.name}@r${asset.revision}`;
  const result = markDownstreamStale(nodes, edges, linkedNodeIds, {
    reason,
    since: options.since,
    includeChanged: true,
  });

  return {
    ok: true,
    ...result,
    assetId: asset.id,
    assetName: asset.name,
    revision: asset.revision,
    linkedNodeIds,
  };
}
