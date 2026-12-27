/**
 * ReelNode - globalAssetLibrary.js
 * 全局素材库（纯函数、ESM、零依赖、不可变深冻结）。
 *
 * 职责：
 * 1. 母版（master）只存一份：角色卡 / 场景卡 / 道具 / 风格 / 声音 / BGM 等。
 * 2. 新集拖入已有素材时只写引用记录（reference），不复制母版 payload：
 *    引用只带 assetId + pinnedVersion + pinnedHash + 本集落点。
 * 3. 母版更新后，对仍钉在旧版本的引用给出更新提示（notice），
 *    不自动改引用；人工确认后 acceptMasterUpdate 才重新钉版。
 */

const FNV_OFFSET_BASIS_64 = 0xcbf29ce484222325n;
const FNV_PRIME_64 = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;
const TEXT_ENCODER = new TextEncoder();

export const GLOBAL_ASSET_LIBRARY_SCHEMA_VERSION = '1.0.0';

export const ASSET_KINDS = Object.freeze([
  'character',
  'scene',
  'prop',
  'style',
  'voice',
  'bgm',
  'other',
]);

export const ASSET_KIND_LABELS = Object.freeze({
  character: '角色卡',
  scene: '场景卡',
  prop: '道具',
  style: '风格',
  voice: '声音',
  bgm: 'BGM',
  other: '其他',
});

export const GLOBAL_ASSET_ERROR_CODES = Object.freeze({
  INVALID_INPUT: 'INVALID_INPUT',
  INVALID_KIND: 'INVALID_KIND',
  DUPLICATE_MASTER: 'DUPLICATE_MASTER',
  ASSET_NOT_FOUND: 'ASSET_NOT_FOUND',
  KIND_MISMATCH: 'KIND_MISMATCH',
  REFERENCE_NOT_FOUND: 'REFERENCE_NOT_FOUND',
});

const ASSET_KIND_SET = new Set(ASSET_KINDS);

// 引用记录允许携带的字段白名单：母版 payload 类字段永远不进引用。
const REFERENCE_FIELDS = Object.freeze([
  'referenceId',
  'episodeId',
  'assetId',
  'kind',
  'slotId',
  'pinnedVersion',
  'pinnedHash',
  'mode',
  'isCopy',
  'placement',
  'referencedAt',
]);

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

function deepClone(value) {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map((item) => deepClone(item));
  const out = {};
  for (const key of Object.keys(value)) out[key] = deepClone(value[key]);
  return out;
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

function compareStrings(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  if (sa < sb) return -1;
  if (sa > sb) return 1;
  return 0;
}

function stableStringify(value) {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'bigint') return JSON.stringify(value.toString());
    return JSON.stringify(value);
  }
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) {
    const items = value.map((item) => {
      const s = stableStringify(item);
      return s === undefined ? 'null' : s;
    });
    return `[${items.join(',')}]`;
  }
  const pairs = [];
  for (const key of Object.keys(value).sort()) {
    const s = stableStringify(value[key]);
    if (s !== undefined) pairs.push(`${JSON.stringify(key)}:${s}`);
  }
  return `{${pairs.join(',')}}`;
}

function fnvHash(value) {
  const bytes = TEXT_ENCODER.encode(stableStringify(value) ?? '');
  let hash = FNV_OFFSET_BASIS_64;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME_64) & MASK_64;
  }
  return hash.toString(16).padStart(16, '0');
}

function normalizeKind(raw) {
  const kind = cleanString(raw).toLowerCase();
  const aliases = {
    character_card: 'character',
    turnaround_4: 'character',
    scene_card: 'scene',
    prop_card: 'prop',
    style_card: 'style',
    style_pack: 'style',
    music: 'bgm',
  };
  const normalized = aliases[kind] ?? kind;
  return ASSET_KIND_SET.has(normalized) ? normalized : null;
}

/**
 * 母版语义哈希：只算 kind/name/payload/tags，不算 version/updatedAt，
 * 因此纯改时间戳不会误报“母版已更新”。
 */
export function computeMasterHash(master) {
  if (!isPlainObject(master)) {
    fail(GLOBAL_ASSET_ERROR_CODES.INVALID_INPUT, 'master must be an object');
  }
  return fnvHash({
    domain: 'global-asset-master',
    kind: normalizeKind(master.kind) ?? cleanString(master.kind),
    name: cleanString(master.name),
    payload: master.payload ?? null,
    tags: Array.isArray(master.tags) ? [...master.tags].map(cleanString).sort() : [],
  });
}

function normalizeMaster(raw) {
  if (!isPlainObject(raw)) {
    fail(GLOBAL_ASSET_ERROR_CODES.INVALID_INPUT, 'master asset must be an object');
  }
  const id = cleanString(raw.id ?? raw.assetId);
  if (!id) fail(GLOBAL_ASSET_ERROR_CODES.INVALID_INPUT, 'master asset id is required');
  const kind = normalizeKind(raw.kind ?? raw.type);
  if (!kind) {
    fail(GLOBAL_ASSET_ERROR_CODES.INVALID_KIND, `unknown asset kind: ${cleanString(raw.kind ?? raw.type)}`);
  }
  const versionRaw = Number(raw.version ?? 1);
  const version = Number.isFinite(versionRaw) && versionRaw >= 1 ? Math.floor(versionRaw) : 1;
  const master = {
    id,
    kind,
    name: cleanString(raw.name) || id,
    version,
    payload: raw.payload === undefined ? null : deepClone(raw.payload),
    tags: Array.isArray(raw.tags) ? raw.tags.map(cleanString).filter(Boolean) : [],
    updatedAt: raw.updatedAt ?? null,
  };
  master.contentHash = computeMasterHash(master);
  return master;
}

function normalizeReference(raw) {
  if (!isPlainObject(raw)) {
    fail(GLOBAL_ASSET_ERROR_CODES.INVALID_INPUT, 'reference must be an object');
  }
  const episodeId = cleanString(raw.episodeId);
  const assetId = cleanString(raw.assetId);
  if (!episodeId || !assetId) {
    fail(GLOBAL_ASSET_ERROR_CODES.INVALID_INPUT, 'reference requires episodeId and assetId');
  }
  const slotId = cleanString(raw.slotId) || 'default';
  return {
    referenceId:
      cleanString(raw.referenceId) ||
      `ref-${fnvHash({ domain: 'asset-reference', episodeId, assetId, slotId }).slice(0, 12)}`,
    episodeId,
    assetId,
    kind: normalizeKind(raw.kind) ?? 'other',
    slotId,
    pinnedVersion: Math.max(1, Math.floor(Number(raw.pinnedVersion) || 1)),
    pinnedHash: cleanString(raw.pinnedHash),
    mode: 'reference',
    isCopy: false,
    placement: raw.placement === undefined ? null : deepClone(raw.placement),
    referencedAt: raw.referencedAt ?? null,
  };
}

function assertLibrary(library) {
  if (!isPlainObject(library) || !Array.isArray(library.masters) || !Array.isArray(library.references)) {
    fail(GLOBAL_ASSET_ERROR_CODES.INVALID_INPUT, 'library must be created by createGlobalAssetLibrary');
  }
}

function buildLibrary(masters, references) {
  return deepFreeze({
    schemaVersion: GLOBAL_ASSET_LIBRARY_SCHEMA_VERSION,
    masters: deepClone(masters),
    references: references.map((ref) => normalizeReference(ref)),
  });
}

/**
 * 建库：母版 id 不许重复（同一素材只存一份母版）。
 */
export function createGlobalAssetLibrary(input = {}) {
  if (!isPlainObject(input)) {
    fail(GLOBAL_ASSET_ERROR_CODES.INVALID_INPUT, 'createGlobalAssetLibrary input must be an object');
  }
  const rawMasters = input.masters ?? input.assets ?? [];
  if (!Array.isArray(rawMasters)) {
    fail(GLOBAL_ASSET_ERROR_CODES.INVALID_INPUT, 'masters must be an array');
  }
  const seen = new Set();
  const masters = rawMasters.map((raw) => {
    const master = normalizeMaster(raw);
    if (seen.has(master.id)) {
      fail(GLOBAL_ASSET_ERROR_CODES.DUPLICATE_MASTER, `duplicate master asset id: ${master.id}`);
    }
    seen.add(master.id);
    return master;
  });
  const references = Array.isArray(input.references) ? input.references : [];
  return buildLibrary(masters, references);
}

export function getMasterAsset(library, assetId) {
  assertLibrary(library);
  const id = cleanString(assetId);
  return library.masters.find((master) => master.id === id) ?? null;
}

function noticesForMaster(library, master) {
  return library.references
    .filter((ref) => ref.assetId === master.id && ref.pinnedHash !== master.contentHash)
    .map((ref) => buildNotice(ref, master));
}

function buildNotice(reference, master) {
  return {
    referenceId: reference.referenceId,
    episodeId: reference.episodeId,
    assetId: reference.assetId,
    kind: reference.kind,
    pinnedVersion: reference.pinnedVersion,
    latestVersion: master.version,
    pinnedHash: reference.pinnedHash,
    latestHash: master.contentHash,
    updateAvailable: true,
    autoApplied: false,
    action: 'review_and_accept',
    severity: master.version - reference.pinnedVersion > 1 ? 'major' : 'minor',
    message: `母版「${master.name}」已更新到 v${master.version}，本集引用仍钉在 v${reference.pinnedVersion}，请确认后再同步。`,
  };
}

/**
 * 新增或更新母版。语义内容没变则版本不动、不产生提示；
 * 变了则 version+1（或采用调用方给的更高 version），并返回受影响引用的提示。
 */
export function upsertMasterAsset(library, rawAsset) {
  assertLibrary(library);
  const incoming = normalizeMaster(rawAsset);
  const existing = library.masters.find((master) => master.id === incoming.id) ?? null;

  if (!existing) {
    const next = buildLibrary([...library.masters, incoming], library.references);
    return deepFreeze({ library: next, master: getMasterAsset(next, incoming.id), created: true, changed: true, notices: [] });
  }

  if (existing.contentHash === incoming.contentHash) {
    return deepFreeze({ library, master: existing, created: false, changed: false, notices: [] });
  }

  const nextVersion = Math.max(existing.version + 1, incoming.version);
  const updated = { ...incoming, version: nextVersion };
  updated.contentHash = computeMasterHash(updated);
  const masters = library.masters.map((master) => (master.id === updated.id ? updated : master));
  const next = buildLibrary(masters, library.references);
  return deepFreeze({
    library: next,
    master: getMasterAsset(next, updated.id),
    created: false,
    changed: true,
    previousVersion: existing.version,
    notices: noticesForMaster(next, getMasterAsset(next, updated.id)),
  });
}

export function updateMasterAsset(library, assetId, patch = {}) {
  assertLibrary(library);
  const existing = getMasterAsset(library, assetId);
  if (!existing) {
    fail(GLOBAL_ASSET_ERROR_CODES.ASSET_NOT_FOUND, `master asset not found: ${cleanString(assetId)}`);
  }
  if (!isPlainObject(patch)) {
    fail(GLOBAL_ASSET_ERROR_CODES.INVALID_INPUT, 'patch must be an object');
  }
  return upsertMasterAsset(library, {
    ...deepClone(existing),
    ...deepClone(patch),
    id: existing.id,
    kind: patch.kind ?? existing.kind,
  });
}

/**
 * 把已有素材拖进新集：只写引用记录，不复制母版 payload。
 * 同一集 + 同一素材 + 同一 slot 重复拖入是幂等的（返回既有引用）。
 */
export function dragAssetIntoEpisode(library, input = {}) {
  assertLibrary(library);
  if (!isPlainObject(input)) {
    fail(GLOBAL_ASSET_ERROR_CODES.INVALID_INPUT, 'dragAssetIntoEpisode input must be an object');
  }
  const episodeId = cleanString(input.episodeId);
  const assetId = cleanString(input.assetId ?? input.id);
  if (!episodeId || !assetId) {
    fail(GLOBAL_ASSET_ERROR_CODES.INVALID_INPUT, 'episodeId and assetId are required');
  }
  const master = getMasterAsset(library, assetId);
  if (!master) {
    fail(GLOBAL_ASSET_ERROR_CODES.ASSET_NOT_FOUND, `master asset not found: ${assetId}`);
  }
  const expectedKind = input.expectedKind ? normalizeKind(input.expectedKind) : null;
  if (input.expectedKind && !expectedKind) {
    fail(GLOBAL_ASSET_ERROR_CODES.INVALID_KIND, `unknown expectedKind: ${cleanString(input.expectedKind)}`);
  }
  if (expectedKind && expectedKind !== master.kind) {
    fail(
      GLOBAL_ASSET_ERROR_CODES.KIND_MISMATCH,
      `asset ${assetId} is ${master.kind}, expected ${expectedKind}`,
    );
  }

  const slotId = cleanString(input.slotId) || 'default';
  const existing = library.references.find(
    (ref) => ref.episodeId === episodeId && ref.assetId === assetId && ref.slotId === slotId,
  );
  if (existing) {
    return deepFreeze({ library, reference: existing, created: false, isCopy: false });
  }

  const reference = normalizeReference({
    episodeId,
    assetId,
    kind: master.kind,
    slotId,
    pinnedVersion: master.version,
    pinnedHash: master.contentHash,
    placement: input.placement ?? null,
    referencedAt: input.referencedAt ?? null,
  });
  const next = buildLibrary(library.masters, [...library.references, reference]);
  const stored = next.references.find((ref) => ref.referenceId === reference.referenceId);
  return deepFreeze({ library: next, reference: stored, created: true, isCopy: false });
}

export const referenceAssetInEpisode = dragAssetIntoEpisode;

/**
 * 检查母版更新提示：逐条引用对比 pinnedHash 与母版当前 contentHash。
 * 母版被删的引用单独报 missing，不冒充“已是最新”。
 */
export function checkMasterUpdates(library, references = null) {
  assertLibrary(library);
  const refs = Array.isArray(references) ? references.map(normalizeReference) : library.references;
  const notices = [];
  const missing = [];
  let upToDateCount = 0;

  for (const ref of refs) {
    const master = getMasterAsset(library, ref.assetId);
    if (!master) {
      missing.push({
        referenceId: ref.referenceId,
        episodeId: ref.episodeId,
        assetId: ref.assetId,
        pinnedVersion: ref.pinnedVersion,
        updateAvailable: false,
        missingMaster: true,
        action: 'restore_or_remove_reference',
        message: `引用指向的母版 ${ref.assetId} 已不在全局素材库中。`,
      });
    } else if (ref.pinnedHash !== master.contentHash) {
      notices.push(buildNotice(ref, master));
    } else {
      upToDateCount += 1;
    }
  }

  notices.sort((a, b) => compareStrings(a.episodeId, b.episodeId) || compareStrings(a.assetId, b.assetId));
  return deepFreeze({
    notices,
    missing,
    staleCount: notices.length,
    missingCount: missing.length,
    upToDateCount,
    totalReferences: refs.length,
  });
}

/**
 * 人工确认后把引用重新钉到母版最新版。未确认前引用保持旧版不动。
 */
export function acceptMasterUpdate(library, referenceId) {
  assertLibrary(library);
  const id = cleanString(referenceId);
  const reference = library.references.find((ref) => ref.referenceId === id) ?? null;
  if (!reference) {
    fail(GLOBAL_ASSET_ERROR_CODES.REFERENCE_NOT_FOUND, `reference not found: ${id}`);
  }
  const master = getMasterAsset(library, reference.assetId);
  if (!master) {
    fail(GLOBAL_ASSET_ERROR_CODES.ASSET_NOT_FOUND, `master asset not found: ${reference.assetId}`);
  }
  if (reference.pinnedHash === master.contentHash) {
    return deepFreeze({ library, reference, changed: false });
  }
  const references = library.references.map((ref) =>
    ref.referenceId === id
      ? { ...ref, pinnedVersion: master.version, pinnedHash: master.contentHash }
      : ref,
  );
  const next = buildLibrary(library.masters, references);
  return deepFreeze({
    library: next,
    reference: next.references.find((ref) => ref.referenceId === id),
    changed: true,
    previousVersion: reference.pinnedVersion,
    latestVersion: master.version,
  });
}

/**
 * 解析引用：返回当前母版（活引用）与钉版状态。
 * 调用方拿到的是母版视图，引用记录本身始终不含 payload 副本。
 */
export function resolveAssetReference(library, referenceOrId) {
  assertLibrary(library);
  const reference = isPlainObject(referenceOrId)
    ? normalizeReference(referenceOrId)
    : library.references.find((ref) => ref.referenceId === cleanString(referenceOrId)) ?? null;
  if (!reference) {
    fail(GLOBAL_ASSET_ERROR_CODES.REFERENCE_NOT_FOUND, 'reference not found');
  }
  const master = getMasterAsset(library, reference.assetId);
  if (!master) {
    return deepFreeze({ reference, master: null, updateAvailable: false, missingMaster: true, notice: null });
  }
  const updateAvailable = reference.pinnedHash !== master.contentHash;
  return deepFreeze({
    reference,
    master,
    updateAvailable,
    missingMaster: false,
    notice: updateAvailable ? buildNotice(reference, master) : null,
  });
}

export function listEpisodeReferences(library, episodeId) {
  assertLibrary(library);
  const id = cleanString(episodeId);
  return deepFreeze(library.references.filter((ref) => ref.episodeId === id));
}

export function listAssetReferences(library, assetId) {
  assertLibrary(library);
  const id = cleanString(assetId);
  return deepFreeze(library.references.filter((ref) => ref.assetId === id));
}

/**
 * 判断一个对象是不是合格的“引用非副本”记录：
 * mode=reference、isCopy=false、且不携带 payload 类副本字段。
 */
export function isAssetReferenceRecord(value) {
  if (!isPlainObject(value)) return false;
  if (value.mode !== 'reference' || value.isCopy !== false) return false;
  if (!cleanString(value.assetId) || !cleanString(value.episodeId)) return false;
  const copyFields = ['payload', 'data', 'imageUrl', 'mediaUrl', 'content'];
  if (copyFields.some((field) => field in value)) return false;
  return Object.keys(value).every((key) => REFERENCE_FIELDS.includes(key));
}

export function summarizeGlobalAssetLibrary(library) {
  assertLibrary(library);
  const byKind = {};
  for (const kind of ASSET_KINDS) byKind[kind] = 0;
  for (const master of library.masters) byKind[master.kind] += 1;
  const check = checkMasterUpdates(library);
  const episodes = new Set(library.references.map((ref) => ref.episodeId));
  return deepFreeze({
    schemaVersion: GLOBAL_ASSET_LIBRARY_SCHEMA_VERSION,
    masterCount: library.masters.length,
    referenceCount: library.references.length,
    episodeCount: episodes.size,
    byKind,
    staleReferenceCount: check.staleCount,
    missingReferenceCount: check.missingCount,
    copyCount: library.references.filter((ref) => ref.isCopy).length,
  });
}
