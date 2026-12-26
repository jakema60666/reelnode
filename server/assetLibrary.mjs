import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ASSET_LIBRARY_CATEGORIES,
  validateAssetLibraryItem,
  findCanvasReferencesForLibraryItem,
} from '../src/core/yingceParity.js';

export const ASSET_LIBRARY_SCHEMA_VERSION = '2.0';
export const ASSET_LIBRARY_SNAPSHOT_SCHEMA = 'reelnode.asset_library.snapshot/v1';
export const CONFLICT_STRATEGIES = Object.freeze(['server', 'local', 'fork']);
const MAX_INLINE_DATA_URL_LEN = 4096;
const MAX_SNAPSHOT_DATA_URL_LEN = 262144; // 256KB hard guard against raw binary stuffing
const MAX_CHANGELOG_ENTRIES = 200;

function libraryFilePath(dataDir) {
  return path.resolve(dataDir, 'asset-library.json');
}

function sanitizeDeviceId(deviceId, fallback = 'server') {
  const clean = String(deviceId || '').trim().replace(/[^a-zA-Z0-9._:-]/g, '').slice(0, 64);
  return clean || fallback;
}

function stableSortValue(value) {
  if (Array.isArray(value)) return value.map(stableSortValue);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = stableSortValue(value[key]);
    }
    return out;
  }
  return value;
}

export function computeAssetContentHash(item = {}) {
  const payload = {
    category: String(item.category || '').trim().toLowerCase(),
    title: String(item.title || '').trim(),
    slotTag: String(item.slotTag || '').trim().replace(/^@+/, ''),
    summary: String(item.summary || '').trim(),
    imageUrl: String(item.imageUrl || '').trim(),
    tags: Array.isArray(item.tags) ? item.tags.map((t) => String(t).trim()).filter(Boolean) : [],
    data: item.data && typeof item.data === 'object' ? item.data : {},
  };
  const canonical = JSON.stringify(stableSortValue(payload));
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

function normalizeStoredItem(raw, defaultRevision = 1, defaultDevice = 'server') {
  if (!raw || typeof raw !== 'object') return null;
  const now = new Date().toISOString();
  const normalized = {
    ...raw,
    id: String(raw.id || '').trim(),
    category: String(raw.category || '').trim().toLowerCase(),
    title: String(raw.title || '').trim(),
    slotTag: String(raw.slotTag || raw.title || '').trim().replace(/^@+/, ''),
    summary: String(raw.summary || '').trim(),
    imageUrl: String(raw.imageUrl || '').trim(),
    tags: Array.isArray(raw.tags) ? raw.tags.map((t) => String(t).trim()).filter(Boolean) : [],
    data: raw.data && typeof raw.data === 'object' ? JSON.parse(JSON.stringify(raw.data)) : {},
    createdAt: raw.createdAt || now,
    updatedAt: raw.updatedAt || now,
    updatedByDevice: sanitizeDeviceId(raw.updatedByDevice, defaultDevice),
    version: Number.isInteger(raw.version) && raw.version > 0 ? raw.version : 1,
    revision: Number.isInteger(raw.revision) && raw.revision >= 0 ? raw.revision : defaultRevision,
    deletedAt: raw.deletedAt ? String(raw.deletedAt) : null,
  };
  normalized.contentHash = String(raw.contentHash || '').trim() || computeAssetContentHash(normalized);
  return normalized;
}

function readLibraryStore(dataDir) {
  const file = libraryFilePath(dataDir);
  if (!fs.existsSync(file)) {
    return {
      schemaVersion: ASSET_LIBRARY_SCHEMA_VERSION,
      version: ASSET_LIBRARY_SCHEMA_VERSION,
      revision: 0,
      updatedAt: null,
      updatedByDevice: 'server',
      items: [],
      changelog: [],
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
    const rawItems = Array.isArray(parsed?.items) ? parsed.items : [];
    const baseRev = Number.isInteger(parsed?.revision) && parsed.revision >= 0
      ? parsed.revision
      : (rawItems.length > 0 ? 1 : 0);
    const items = rawItems
      .map((item) => normalizeStoredItem(item, baseRev, parsed?.updatedByDevice || 'server'))
      .filter((item) => item && item.id);
    const maxItemRev = items.reduce((acc, i) => Math.max(acc, i.revision || 0), 0);
    const revision = Math.max(baseRev, maxItemRev);
    return {
      schemaVersion: ASSET_LIBRARY_SCHEMA_VERSION,
      version: ASSET_LIBRARY_SCHEMA_VERSION,
      revision,
      updatedAt: parsed?.updatedAt || null,
      updatedByDevice: sanitizeDeviceId(parsed?.updatedByDevice, 'server'),
      items,
      changelog: Array.isArray(parsed?.changelog) ? parsed.changelog.slice(-MAX_CHANGELOG_ENTRIES) : [],
    };
  } catch {
    return {
      schemaVersion: ASSET_LIBRARY_SCHEMA_VERSION,
      version: ASSET_LIBRARY_SCHEMA_VERSION,
      revision: 0,
      updatedAt: null,
      updatedByDevice: 'server',
      items: [],
      changelog: [],
    };
  }
}

function writeLibraryStoreAtomic(dataDir, store, deviceId = 'server') {
  const file = libraryFilePath(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const now = new Date().toISOString();
  const nextStore = {
    schemaVersion: ASSET_LIBRARY_SCHEMA_VERSION,
    version: ASSET_LIBRARY_SCHEMA_VERSION,
    revision: Number.isInteger(store.revision) ? store.revision : 0,
    updatedAt: now,
    updatedByDevice: sanitizeDeviceId(deviceId, store.updatedByDevice || 'server'),
    items: Array.isArray(store.items) ? store.items : [],
    changelog: Array.isArray(store.changelog) ? store.changelog.slice(-MAX_CHANGELOG_ENTRIES) : [],
  };
  const nonce = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
  const tmp = `${file}.${nonce}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(nextStore, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, file);
  return nextStore;
}

function appendChangelog(store, entry) {
  if (!Array.isArray(store.changelog)) store.changelog = [];
  store.changelog.push({
    revision: entry.revision,
    itemId: entry.itemId,
    op: entry.op,
    deviceId: entry.deviceId,
    contentHash: entry.contentHash || '',
    at: entry.at || new Date().toISOString(),
  });
  if (store.changelog.length > MAX_CHANGELOG_ENTRIES) {
    store.changelog = store.changelog.slice(-MAX_CHANGELOG_ENTRIES);
  }
}

function activeItemsOf(store) {
  return (store.items || []).filter((i) => !i.deletedAt);
}

function buildCounts(active) {
  return {
    all: active.length,
    character: active.filter((i) => i.category === 'character').length,
    scene: active.filter((i) => i.category === 'scene').length,
    style: active.filter((i) => i.category === 'style').length,
  };
}

function stripLargeBinaryFromItem(item, maxLen = MAX_INLINE_DATA_URL_LEN) {
  let stripped = 0;
  const clone = JSON.parse(JSON.stringify(item));
  const cleanStr = (v) => {
    if (typeof v === 'string' && v.startsWith('data:') && v.length > maxLen) {
      stripped += 1;
      return '';
    }
    return v;
  };
  clone.imageUrl = cleanStr(clone.imageUrl);
  const walk = (obj) => {
    if (!obj || typeof obj !== 'object') return;
    if (Array.isArray(obj)) {
      for (let i = 0; i < obj.length; i++) {
        if (typeof obj[i] === 'string') obj[i] = cleanStr(obj[i]);
        else walk(obj[i]);
      }
      return;
    }
    for (const k of Object.keys(obj)) {
      if (typeof obj[k] === 'string') obj[k] = cleanStr(obj[k]);
      else walk(obj[k]);
    }
  };
  walk(clone.data);
  return { item: clone, stripped };
}

function findOversizedBinaryField(obj, trail = 'item') {
  if (!obj || typeof obj !== 'object') return null;
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (typeof v === 'string' && v.startsWith('data:') && v.length > MAX_SNAPSHOT_DATA_URL_LEN) {
      return `${trail}.${k} (${v.length} bytes)`;
    }
    if (v && typeof v === 'object') {
      const hit = findOversizedBinaryField(v, `${trail}.${k}`);
      if (hit) return hit;
    }
  }
  return null;
}

export function listAssetLibrary(dataDir, category = '', options = {}) {
  const store = readLibraryStore(dataDir);
  const active = activeItemsOf(store);
  const source = options.includeDeleted ? store.items : active;
  const cat = String(category || '').trim().toLowerCase();
  const items = cat ? source.filter((i) => i.category === cat) : source;
  return {
    ok: true,
    schemaVersion: store.schemaVersion,
    revision: store.revision,
    updatedAt: store.updatedAt,
    updatedByDevice: store.updatedByDevice,
    categories: ASSET_LIBRARY_CATEGORIES,
    items,
    counts: buildCounts(active),
    tombstoneCount: store.items.length - active.length,
  };
}

export function upsertAssetLibraryItem(dataDir, rawItem = {}, options = {}) {
  const checked = validateAssetLibraryItem(rawItem);
  if (!checked.ok) return { ok: false, status: 400, error: checked.error };

  const deviceId = sanitizeDeviceId(options.deviceId || rawItem.updatedByDevice || rawItem.deviceId, 'server');
  const expectedRevision = options.expectedRevision ?? rawItem.expectedRevision;
  const expectedVersion = options.expectedVersion ?? rawItem.expectedVersion;
  const force = Boolean(options.force);

  const store = readLibraryStore(dataDir);
  const idx = store.items.findIndex((i) => i.id === checked.item.id);
  const existing = idx >= 0 ? store.items[idx] : null;
  const contentHash = computeAssetContentHash(checked.item);

  // Optimistic locking conflict detection
  if (!force && existing) {
    const revMismatch = expectedRevision !== undefined && expectedRevision !== null && Number(expectedRevision) !== existing.revision;
    const verMismatch = expectedVersion !== undefined && expectedVersion !== null && Number(expectedVersion) !== existing.version;
    if ((revMismatch || verMismatch) && existing.contentHash !== contentHash) {
      return {
        ok: false,
        status: 409,
        code: 'REVISION_CONFLICT',
        error: `并发冲突：资产「${existing.title}」已被其他设备更新`,
        revision: store.revision,
        conflict: {
          id: existing.id,
          reason: 'REVISION_CONFLICT',
          expectedRevision: expectedRevision !== undefined ? Number(expectedRevision) : null,
          currentRevision: existing.revision,
          expectedVersion: expectedVersion !== undefined ? Number(expectedVersion) : null,
          serverVersion: existing.version,
          serverItem: existing,
          clientItem: { ...checked.item, contentHash, updatedByDevice: deviceId },
        },
      };
    }
  }

  // Idempotency: exact same content and still active
  if (existing && !existing.deletedAt && existing.contentHash === contentHash) {
    return {
      ok: true,
      status: 200,
      noop: true,
      revision: store.revision,
      item: existing,
      total: activeItemsOf(store).length,
    };
  }

  const nextRevision = store.revision + 1;
  const now = new Date().toISOString();
  const nextItem = {
    ...checked.item,
    createdAt: existing?.createdAt || checked.item.createdAt || now,
    updatedAt: now,
    updatedByDevice: deviceId,
    version: existing ? existing.version + 1 : 1,
    revision: nextRevision,
    contentHash,
    deletedAt: null,
  };

  if (idx >= 0) {
    store.items[idx] = nextItem;
  } else {
    store.items.unshift(nextItem);
  }
  store.revision = nextRevision;
  appendChangelog(store, {
    revision: nextRevision,
    itemId: nextItem.id,
    op: existing ? 'update' : 'create',
    deviceId,
    contentHash,
    at: now,
  });
  writeLibraryStoreAtomic(dataDir, store, deviceId);

  return {
    ok: true,
    status: existing ? 200 : 201,
    noop: false,
    revision: nextRevision,
    item: nextItem,
    total: activeItemsOf(store).length,
  };
}

export function removeAssetLibraryItem(dataDir, id, options = {}) {
  const targetId = String(id || '').trim();
  if (!targetId) return { ok: false, status: 400, error: 'Asset library item id is required' };
  const deviceId = sanitizeDeviceId(options.deviceId, 'server');
  const store = readLibraryStore(dataDir);
  const idx = store.items.findIndex((i) => i.id === targetId && !i.deletedAt);
  if (idx < 0) return { ok: false, status: 404, error: `ASSET_NOT_FOUND:${targetId}` };
  const item = store.items[idx];
  const nodes = Array.isArray(options.nodes) ? options.nodes : [];
  const references = findCanvasReferencesForLibraryItem(item, nodes);
  if (references.length > 0 && !options.force) {
    return {
      ok: false,
      status: 409,
      code: 'REFERENCE_PROTECTED',
      warning: true,
      error: `资产「${item.title}」仍被画布中 ${references.length} 个节点引用`,
      references,
    };
  }

  const nextRevision = store.revision + 1;
  const now = new Date().toISOString();
  const tombstone = {
    ...item,
    deletedAt: now,
    updatedAt: now,
    updatedByDevice: deviceId,
    version: (item.version || 1) + 1,
    revision: nextRevision,
  };
  store.items[idx] = tombstone;
  store.revision = nextRevision;
  appendChangelog(store, {
    revision: nextRevision,
    itemId: targetId,
    op: 'delete',
    deviceId,
    contentHash: tombstone.contentHash,
    at: now,
  });
  writeLibraryStoreAtomic(dataDir, store, deviceId);

  return {
    ok: true,
    status: 200,
    removedId: targetId,
    tombstone: true,
    deletedAt: now,
    revision: nextRevision,
    references,
    remaining: activeItemsOf(store).length,
  };
}

export function pullAssetLibrarySync(dataDir, options = {}) {
  const store = readLibraryStore(dataDir);
  const rawSince = options.sinceRevision ?? options.since ?? 0;
  const sinceRevision = Math.max(0, Number.isFinite(Number(rawSince)) ? Math.floor(Number(rawSince)) : 0);
  const cat = String(options.category || '').trim().toLowerCase();
  const changed = store.items
    .filter((item) => (item.revision || 0) > sinceRevision)
    .filter((item) => !cat || item.category === cat)
    .sort((a, b) => (a.revision || 0) - (b.revision || 0));

  const active = activeItemsOf(store);
  const tombstones = changed.filter((i) => Boolean(i.deletedAt));

  return {
    ok: true,
    schemaVersion: store.schemaVersion,
    revision: store.revision,
    sinceRevision,
    cursor: store.revision,
    hasMore: false,
    serverTime: new Date().toISOString(),
    updatedByDevice: store.updatedByDevice,
    items: changed,
    tombstones,
    counts: buildCounts(active),
    tombstoneCount: store.items.length - active.length,
  };
}

export function pushAssetLibrarySync(dataDir, payload = {}) {
  const deviceId = sanitizeDeviceId(payload.deviceId, 'unknown-device');
  const baseRevision = payload.baseRevision !== undefined && payload.baseRevision !== null
    ? Number(payload.baseRevision)
    : null;
  const changes = Array.isArray(payload.changes) ? payload.changes : [];

  const store = readLibraryStore(dataDir);
  const applied = [];
  const noop = [];
  const conflicts = [];
  let mutated = false;

  for (const change of changes) {
    if (!change || typeof change !== 'object') continue;
    const op = String(change.op || 'upsert').toLowerCase();
    const rawItem = change.item || {};
    const targetId = String(change.id || rawItem.id || '').trim();

    if (op === 'delete') {
      if (!targetId) {
        conflicts.push({ id: '', reason: 'INVALID_ID', error: 'Asset library item id is required' });
        continue;
      }
      const idx = store.items.findIndex((i) => i.id === targetId);
      if (idx < 0) {
        noop.push({ id: targetId, op: 'delete', reason: 'NOT_FOUND' });
        continue;
      }
      const existing = store.items[idx];
      if (existing.deletedAt) {
        noop.push({ id: targetId, op: 'delete', reason: 'ALREADY_DELETED', revision: existing.revision });
        continue;
      }
      const expectedRev = change.expectedRevision ?? change.expectedVersion;
      const revConflict = (change.expectedRevision !== undefined && Number(change.expectedRevision) !== existing.revision)
        || (change.expectedVersion !== undefined && Number(change.expectedVersion) !== existing.version)
        || (expectedRev === undefined && baseRevision !== null && existing.revision > baseRevision && existing.updatedByDevice !== deviceId);
      if (revConflict && !change.force) {
        conflicts.push({
          id: targetId,
          op: 'delete',
          reason: 'REVISION_CONFLICT',
          serverItem: existing,
          clientItem: { ...existing, deletedAt: new Date().toISOString() },
          currentRevision: existing.revision,
          expectedRevision: change.expectedRevision ?? baseRevision,
          serverVersion: existing.version,
        });
        continue;
      }
      const nodes = Array.isArray(change.nodes) ? change.nodes : [];
      const refs = findCanvasReferencesForLibraryItem(existing, nodes);
      if (refs.length > 0 && !change.force) {
        conflicts.push({
          id: targetId,
          op: 'delete',
          reason: 'REFERENCE_PROTECTED',
          error: `资产「${existing.title}」仍被画布中 ${refs.length} 个节点引用`,
          references: refs,
          serverItem: existing,
        });
        continue;
      }
      const nextRevision = store.revision + 1;
      const now = new Date().toISOString();
      const tomb = {
        ...existing,
        deletedAt: now,
        updatedAt: now,
        updatedByDevice: deviceId,
        version: (existing.version || 1) + 1,
        revision: nextRevision,
      };
      store.items[idx] = tomb;
      store.revision = nextRevision;
      mutated = true;
      appendChangelog(store, {
        revision: nextRevision,
        itemId: targetId,
        op: 'delete',
        deviceId,
        contentHash: tomb.contentHash,
        at: now,
      });
      applied.push({ id: targetId, op: 'delete', revision: nextRevision, item: tomb });
      continue;
    }

    // upsert
    const checked = validateAssetLibraryItem({ ...rawItem, id: targetId || rawItem.id });
    if (!checked.ok) {
      conflicts.push({ id: targetId, op: 'upsert', reason: 'VALIDATION_ERROR', error: checked.error });
      continue;
    }
    const contentHash = computeAssetContentHash(checked.item);
    const idx = store.items.findIndex((i) => i.id === checked.item.id);
    const existing = idx >= 0 ? store.items[idx] : null;

    if (existing && !existing.deletedAt && existing.contentHash === contentHash) {
      noop.push({ id: existing.id, op: 'upsert', reason: 'UNCHANGED', revision: existing.revision, contentHash });
      continue;
    }

    if (existing && !change.force) {
      const hasExpectedRev = change.expectedRevision !== undefined && change.expectedRevision !== null;
      const hasExpectedVer = change.expectedVersion !== undefined && change.expectedVersion !== null;
      const revMismatch = hasExpectedRev && Number(change.expectedRevision) !== existing.revision;
      const verMismatch = hasExpectedVer && Number(change.expectedVersion) !== existing.version;
      const baseMismatch = !hasExpectedRev && !hasExpectedVer && baseRevision !== null && Number.isFinite(baseRevision)
        && existing.revision > baseRevision
        && existing.updatedByDevice !== deviceId
        && (change.baseContentHash ? change.baseContentHash !== existing.contentHash : true);

      if (revMismatch || verMismatch || baseMismatch) {
        conflicts.push({
          id: existing.id,
          op: 'upsert',
          reason: 'REVISION_CONFLICT',
          expectedRevision: hasExpectedRev ? Number(change.expectedRevision) : baseRevision,
          currentRevision: existing.revision,
          expectedVersion: hasExpectedVer ? Number(change.expectedVersion) : null,
          serverVersion: existing.version,
          serverItem: existing,
          clientItem: {
            ...checked.item,
            contentHash,
            updatedByDevice: deviceId,
            version: (existing.version || 1) + 1,
          },
        });
        continue;
      }
    }

    const nextRevision = store.revision + 1;
    const now = new Date().toISOString();
    const saved = {
      ...checked.item,
      createdAt: existing?.createdAt || checked.item.createdAt || now,
      updatedAt: now,
      updatedByDevice: deviceId,
      version: existing ? (existing.version || 1) + 1 : 1,
      revision: nextRevision,
      contentHash,
      deletedAt: null,
    };
    if (idx >= 0) {
      store.items[idx] = saved;
    } else {
      store.items.unshift(saved);
    }
    store.revision = nextRevision;
    mutated = true;
    appendChangelog(store, {
      revision: nextRevision,
      itemId: saved.id,
      op: existing ? 'update' : 'create',
      deviceId,
      contentHash,
      at: now,
    });
    applied.push({ id: saved.id, op: 'upsert', revision: nextRevision, item: saved });
  }

  if (mutated) {
    writeLibraryStoreAtomic(dataDir, store, deviceId);
  }

  const hasConflict = conflicts.length > 0;
  return {
    ok: !hasConflict,
    status: hasConflict ? 409 : 200,
    revision: store.revision,
    applied,
    noop,
    conflicts,
    serverTime: new Date().toISOString(),
  };
}

export function resolveAssetLibraryConflict(dataDir, payload = {}) {
  const strategy = String(payload.strategy || '').trim().toLowerCase();
  if (!CONFLICT_STRATEGIES.includes(strategy)) {
    return { ok: false, status: 400, error: `无效冲突解决策略: ${strategy || '(空)'}（仅支持 server / local / fork）` };
  }
  const deviceId = sanitizeDeviceId(payload.deviceId, 'server');
  const targetId = String(payload.id || payload.serverItem?.id || payload.localItem?.id || '').trim();
  if (!targetId) {
    return { ok: false, status: 400, error: '冲突资产 id 不能为空' };
  }

  const store = readLibraryStore(dataDir);
  const idx = store.items.findIndex((i) => i.id === targetId);
  const serverItem = idx >= 0 ? store.items[idx] : null;

  if (strategy === 'server') {
    if (!serverItem) {
      return { ok: false, status: 404, error: `ASSET_NOT_FOUND:${targetId}` };
    }
    return {
      ok: true,
      status: 200,
      strategy: 'server',
      revision: store.revision,
      item: serverItem,
    };
  }

  const rawLocal = payload.localItem || {};
  if (strategy === 'local') {
    if (rawLocal.deletedAt) {
      const nextRevision = store.revision + 1;
      const now = new Date().toISOString();
      const base = serverItem || normalizeStoredItem({ ...rawLocal, id: targetId }, nextRevision, deviceId);
      const tomb = {
        ...base,
        deletedAt: now,
        updatedAt: now,
        updatedByDevice: deviceId,
        version: (serverItem?.version || 0) + 1,
        revision: nextRevision,
      };
      if (idx >= 0) store.items[idx] = tomb;
      else store.items.unshift(tomb);
      store.revision = nextRevision;
      appendChangelog(store, { revision: nextRevision, itemId: targetId, op: 'resolve_local_delete', deviceId, contentHash: tomb.contentHash, at: now });
      writeLibraryStoreAtomic(dataDir, store, deviceId);
      return { ok: true, status: 200, strategy: 'local', revision: nextRevision, item: tomb };
    }
    const checked = validateAssetLibraryItem({ ...rawLocal, id: targetId });
    if (!checked.ok) return { ok: false, status: 400, error: checked.error };
    const nextRevision = store.revision + 1;
    const now = new Date().toISOString();
    const contentHash = computeAssetContentHash(checked.item);
    const saved = {
      ...checked.item,
      createdAt: serverItem?.createdAt || checked.item.createdAt || now,
      updatedAt: now,
      updatedByDevice: deviceId,
      version: (serverItem?.version || 0) + 1,
      revision: nextRevision,
      contentHash,
      deletedAt: null,
    };
    if (idx >= 0) store.items[idx] = saved;
    else store.items.unshift(saved);
    store.revision = nextRevision;
    appendChangelog(store, { revision: nextRevision, itemId: targetId, op: 'resolve_local', deviceId, contentHash, at: now });
    writeLibraryStoreAtomic(dataDir, store, deviceId);
    return { ok: true, status: 200, strategy: 'local', revision: nextRevision, item: saved };
  }

  // strategy === 'fork'
  const forkSuffix = `${Date.now().toString(36).slice(-4)}_${Math.random().toString(36).slice(2, 5)}`;
  const deviceTag = deviceId.replace(/^dev_/, '').slice(0, 8) || 'local';
  const forkBase = {
    ...rawLocal,
    id: `${targetId}_fork_${forkSuffix}`,
    title: `${String(rawLocal.title || serverItem?.title || '未命名资产').trim()}（副本·${deviceTag}）`,
  };
  const checked = validateAssetLibraryItem(forkBase);
  if (!checked.ok) return { ok: false, status: 400, error: checked.error };

  const nextRevision = store.revision + 1;
  const now = new Date().toISOString();
  const contentHash = computeAssetContentHash(checked.item);
  const forkedItem = {
    ...checked.item,
    createdAt: now,
    updatedAt: now,
    updatedByDevice: deviceId,
    version: 1,
    revision: nextRevision,
    contentHash,
    deletedAt: null,
  };
  store.items.unshift(forkedItem);
  store.revision = nextRevision;
  appendChangelog(store, { revision: nextRevision, itemId: forkedItem.id, op: 'resolve_fork', deviceId, contentHash, at: now });
  writeLibraryStoreAtomic(dataDir, store, deviceId);

  return {
    ok: true,
    status: 201,
    strategy: 'fork',
    revision: nextRevision,
    serverItem,
    forkedItem,
  };
}

export function exportAssetLibrarySnapshot(dataDir, options = {}) {
  const store = readLibraryStore(dataDir);
  const includeDeleted = Boolean(options.includeDeleted);
  const rawList = includeDeleted ? store.items : activeItemsOf(store);
  let strippedBinaryCount = 0;
  const items = rawList.map((item) => {
    const res = stripLargeBinaryFromItem(item, MAX_INLINE_DATA_URL_LEN);
    strippedBinaryCount += res.stripped;
    return res.item;
  });
  const active = activeItemsOf(store);
  return {
    ok: true,
    schema: ASSET_LIBRARY_SNAPSHOT_SCHEMA,
    schemaVersion: ASSET_LIBRARY_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    deviceId: sanitizeDeviceId(options.deviceId, store.updatedByDevice || 'server'),
    revision: store.revision,
    counts: buildCounts(active),
    strippedBinaryCount,
    items,
  };
}

export function importAssetLibrarySnapshot(dataDir, snapshot, options = {}) {
  if (!snapshot || typeof snapshot !== 'object') {
    return { ok: false, status: 400, error: '快照数据必须是有效的 JSON 对象' };
  }
  if (snapshot.schema !== ASSET_LIBRARY_SNAPSHOT_SCHEMA) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_SNAPSHOT_SCHEMA',
      error: `无效快照 schema：期望 ${ASSET_LIBRARY_SNAPSHOT_SCHEMA}，实际 ${String(snapshot.schema || '(空)')}`,
    };
  }
  if (!Array.isArray(snapshot.items)) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_SNAPSHOT_ITEMS',
      error: '快照 items 字段必须是数组',
    };
  }
  for (let i = 0; i < snapshot.items.length; i++) {
    const binaryHit = findOversizedBinaryField(snapshot.items[i], `items[${i}]`);
    if (binaryHit) {
      return {
        ok: false,
        status: 400,
        code: 'BINARY_PAYLOAD_TOO_LARGE',
        error: `快照包含过大内联二进制字段（请仅同步引用 URL 或元数据）：${binaryHit}`,
      };
    }
  }

  const mode = options.mode === 'replace' ? 'replace' : 'merge';
  const deviceId = sanitizeDeviceId(options.deviceId || snapshot.deviceId, 'snapshot-import');
  const store = readLibraryStore(dataDir);
  if (mode === 'replace') {
    store.items = [];
  }

  let imported = 0;
  let skipped = 0;
  const conflicts = [];

  for (const raw of snapshot.items) {
    if (raw && raw.deletedAt) {
      const id = String(raw.id || '').trim();
      if (!id) { skipped += 1; continue; }
      const idx = store.items.findIndex((i) => i.id === id);
      if (idx >= 0 && !store.items[idx].deletedAt) {
        const nextRev = store.revision + 1;
        const now = new Date().toISOString();
        store.items[idx] = {
          ...store.items[idx],
          deletedAt: raw.deletedAt,
          updatedAt: now,
          updatedByDevice: deviceId,
          version: (store.items[idx].version || 1) + 1,
          revision: nextRev,
        };
        store.revision = nextRev;
        imported += 1;
      } else {
        skipped += 1;
      }
      continue;
    }

    const checked = validateAssetLibraryItem(raw);
    if (!checked.ok) {
      conflicts.push({ id: String(raw?.id || ''), reason: 'VALIDATION_ERROR', error: checked.error });
      continue;
    }
    const contentHash = computeAssetContentHash(checked.item);
    const idx = store.items.findIndex((i) => i.id === checked.item.id);
    const existing = idx >= 0 ? store.items[idx] : null;
    if (existing && !existing.deletedAt && existing.contentHash === contentHash) {
      skipped += 1;
      continue;
    }
    const nextRev = store.revision + 1;
    const now = new Date().toISOString();
    const saved = {
      ...checked.item,
      createdAt: existing?.createdAt || checked.item.createdAt || now,
      updatedAt: now,
      updatedByDevice: deviceId,
      version: existing ? (existing.version || 1) + 1 : 1,
      revision: nextRev,
      contentHash,
      deletedAt: null,
    };
    if (idx >= 0) store.items[idx] = saved;
    else store.items.unshift(saved);
    store.revision = nextRev;
    appendChangelog(store, { revision: nextRev, itemId: saved.id, op: 'snapshot_import', deviceId, contentHash, at: now });
    imported += 1;
  }

  writeLibraryStoreAtomic(dataDir, store, deviceId);
  const active = activeItemsOf(store);
  return {
    ok: true,
    status: 200,
    mode,
    revision: store.revision,
    imported,
    skipped,
    conflicts,
    counts: buildCounts(active),
  };
}
