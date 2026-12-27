/**
 * ReelNode - documentRevision.js
 * P0-5 文档修订与数据一致性引擎（纯函数、零依赖、不可变深拷贝）。
 *
 * 职责：
 * 1. 提供确定性 JSON 序列化（stableStringify）与 FNV-1a 64 位完整性哈希（integrityHash）。
 * 2. 管理文档 revision、CAS 乐观锁、requestId 幂等回放与冲突检测。
 * 3. 提供快照历史与恢复、镜头软删除回收站与原位恢复。
 * 4. 提供带完整性校验的项目包导出/导入，以及三方合并（mergeDocumentEdits）。
 */

const FNV_OFFSET_BASIS_64 = 0xcbf29ce484222325n;
const FNV_PRIME_64 = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;
const TEXT_ENCODER = new TextEncoder();

const PACKAGE_FORMAT = 'reelnode-project';
const PACKAGE_VERSION = 1;

/**
 * 内部深拷贝工具，确保所有输入与输出互不共享可变引用。
 */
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

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * 递归排序对象键、数组保序的确定性 JSON 序列化。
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
      const serialized = stableStringify(item);
      return serialized === undefined ? 'null' : serialized;
    });
    return `[${items.join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  const pairs = [];
  for (const key of keys) {
    const serialized = stableStringify(value[key]);
    if (serialized !== undefined) {
      pairs.push(`${JSON.stringify(key)}:${serialized}`);
    }
  }
  return `{${pairs.join(',')}}`;
}

/**
 * 对 stableStringify 结果计算 FNV-1a 64 位哈希（BigInt），返回 16 位小写 hex 字符串。
 * 相同内容但键序不同的对象生成完全相同的哈希。
 */
export function integrityHash(value) {
  const serialized = stableStringify(value) ?? '';
  const bytes = TEXT_ENCODER.encode(serialized);
  let hash = FNV_OFFSET_BASIS_64;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME_64) & MASK_64;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * 创建初始文档状态（revision=1，附带初始快照）。
 */
export function createDocumentState(input) {
  if (!input || typeof input !== 'object') {
    throw new TypeError('Document state input must be an object');
  }
  const {
    id,
    projectId = null,
    data = {},
    shots = [],
    createdAt = null,
  } = input;

  if (!isNonEmptyString(id)) {
    throw new TypeError('Document id must be a non-empty string');
  }

  const clonedData = deepClone(data);
  const clonedShots = deepClone(shots);

  return {
    id,
    projectId: projectId ?? null,
    revision: 1,
    data: clonedData,
    shots: clonedShots,
    trash: [],
    snapshots: [
      {
        revision: 1,
        requestId: null,
        actorId: null,
        createdAt: createdAt ?? null,
        data: deepClone(clonedData),
        shots: deepClone(clonedShots),
      },
    ],
    processedRequests: {},
  };
}

/**
 * 统一的幂等 + CAS 前置校验（幂等判断优先于 CAS，保证过期 baseRevision 重放仍返回原回执）。
 */
function checkRequestGuards(state, requestId, baseRevision, payloadHash) {
  if (!isNonEmptyString(requestId)) {
    return {
      done: true,
      result: {
        ok: false,
        status: 400,
        code: 'REQUEST_ID_REQUIRED',
        message: 'requestId is required',
        state: deepClone(state),
      },
    };
  }

  const processed = state?.processedRequests || {};
  if (hasOwn(processed, requestId)) {
    const existing = processed[requestId];
    if (existing.payloadHash === payloadHash) {
      return {
        done: true,
        result: {
          ok: true,
          status: 200,
          idempotentReplay: true,
          state: deepClone(state),
          receipt: deepClone(existing.receipt),
        },
      };
    }
    return {
      done: true,
      result: {
        ok: false,
        status: 409,
        code: 'REQUEST_ID_REUSED',
        message: `requestId "${requestId}" was already used with a different payload`,
        state: deepClone(state),
      },
    };
  }

  if (baseRevision !== state.revision) {
    return {
      done: true,
      result: {
        ok: false,
        status: 409,
        code: 'REVISION_CONFLICT',
        message: `Expected revision ${baseRevision}, current revision is ${state.revision}`,
        currentRevision: state.revision,
        state: deepClone(state),
      },
    };
  }

  return { done: false };
}

function commitMutation(state, { requestId, actorId = null, now = null, payloadHash, data, shots, trash }) {
  const nextRevision = state.revision + 1;
  const nextData = deepClone(data);
  const nextShots = deepClone(shots);
  const nextTrash = deepClone(trash);
  const nextSnapshots = deepClone(state.snapshots);
  const nextProcessed = deepClone(state.processedRequests);

  const receipt = {
    requestId,
    revision: nextRevision,
    actorId: actorId ?? null,
    appliedAt: now ?? null,
  };

  nextSnapshots.push({
    revision: nextRevision,
    requestId,
    actorId: actorId ?? null,
    createdAt: now ?? null,
    data: deepClone(nextData),
    shots: deepClone(nextShots),
  });

  nextProcessed[requestId] = {
    payloadHash,
    receipt: deepClone(receipt),
  };

  const nextState = {
    id: state.id,
    projectId: state.projectId ?? null,
    revision: nextRevision,
    data: nextData,
    shots: nextShots,
    trash: nextTrash,
    snapshots: nextSnapshots,
    processedRequests: nextProcessed,
  };

  return {
    ok: true,
    status: 200,
    idempotentReplay: false,
    state: nextState,
    receipt,
  };
}

/**
 * 应用文档 patch（data 浅合并、shotUpserts 按 id 替换或追加、shotRemovals 按 id 删除）。
 */
export function applyRevision(state, options = {}) {
  const {
    requestId,
    baseRevision,
    actorId = null,
    now = null,
    patch = {},
  } = options || {};

  const payloadHash = integrityHash({ op: 'applyRevision', baseRevision, patch });
  const guard = checkRequestGuards(state, requestId, baseRevision, payloadHash);
  if (guard.done) return guard.result;

  const nextData = deepClone(state.data);
  if (isPlainObject(patch?.data)) {
    for (const key of Object.keys(patch.data)) {
      nextData[key] = deepClone(patch.data[key]);
    }
  }

  const nextShots = deepClone(state.shots);
  if (Array.isArray(patch?.shotUpserts)) {
    for (const shot of patch.shotUpserts) {
      if (!shot || typeof shot !== 'object' || !isNonEmptyString(shot.id)) {
        return {
          ok: false,
          status: 400,
          code: 'SHOT_ID_REQUIRED',
          message: 'Every shot in shotUpserts must have a non-empty id',
          state: deepClone(state),
        };
      }
      const idx = nextShots.findIndex((s) => s.id === shot.id);
      if (idx >= 0) {
        nextShots[idx] = deepClone(shot);
      } else {
        nextShots.push(deepClone(shot));
      }
    }
  }

  if (Array.isArray(patch?.shotRemovals) && patch.shotRemovals.length > 0) {
    const removeSet = new Set(patch.shotRemovals);
    for (let i = nextShots.length - 1; i >= 0; i -= 1) {
      if (removeSet.has(nextShots[i].id)) {
        nextShots.splice(i, 1);
      }
    }
  }

  return commitMutation(state, {
    requestId,
    actorId,
    now,
    payloadHash,
    data: nextData,
    shots: nextShots,
    trash: state.trash,
  });
}

/**
 * 列出所有快照（深拷贝，按 revision 升序）。
 */
export function listSnapshots(state) {
  const snapshots = Array.isArray(state?.snapshots) ? deepClone(state.snapshots) : [];
  snapshots.sort((a, b) => (a.revision ?? 0) - (b.revision ?? 0));
  return snapshots;
}

/**
 * 将指定快照的 data/shots 恢复为新的 revision（revision 单调递增不回退）。
 */
export function restoreSnapshot(state, options = {}) {
  const {
    requestId,
    baseRevision,
    actorId = null,
    now = null,
    revision,
  } = options || {};

  const payloadHash = integrityHash({ op: 'restoreSnapshot', baseRevision, revision });
  const guard = checkRequestGuards(state, requestId, baseRevision, payloadHash);
  if (guard.done) return guard.result;

  const target = (state.snapshots || []).find((snap) => snap.revision === revision);
  if (!target) {
    return {
      ok: false,
      status: 404,
      code: 'SNAPSHOT_NOT_FOUND',
      message: `Snapshot not found for revision ${revision}`,
      state: deepClone(state),
    };
  }

  return commitMutation(state, {
    requestId,
    actorId,
    now,
    payloadHash,
    data: target.data,
    shots: target.shots,
    trash: state.trash,
  });
}

/**
 * 将指定镜头软删除移入回收站，记录 originalIndex。
 */
export function softDeleteShot(state, options = {}) {
  const {
    requestId,
    baseRevision,
    actorId = null,
    now = null,
    shotId,
  } = options || {};

  const payloadHash = integrityHash({ op: 'softDeleteShot', baseRevision, shotId });
  const guard = checkRequestGuards(state, requestId, baseRevision, payloadHash);
  if (guard.done) return guard.result;

  const nextShots = deepClone(state.shots);
  const idx = nextShots.findIndex((shot) => shot.id === shotId);
  if (idx === -1) {
    return {
      ok: false,
      status: 404,
      code: 'SHOT_NOT_FOUND',
      message: `Shot not found: ${shotId}`,
      state: deepClone(state),
    };
  }

  const [removed] = nextShots.splice(idx, 1);
  const nextTrash = deepClone(state.trash);
  nextTrash.push({
    shot: deepClone(removed),
    deletedAt: now ?? null,
    deletedBy: actorId ?? null,
    originalIndex: idx,
  });

  return commitMutation(state, {
    requestId,
    actorId,
    now,
    payloadHash,
    data: state.data,
    shots: nextShots,
    trash: nextTrash,
  });
}

/**
 * 将镜头从回收站恢复至 originalIndex（clamp 到 [0, shots.length]）。
 */
export function restoreFromTrash(state, options = {}) {
  const {
    requestId,
    baseRevision,
    actorId = null,
    now = null,
    shotId,
  } = options || {};

  const payloadHash = integrityHash({ op: 'restoreFromTrash', baseRevision, shotId });
  const guard = checkRequestGuards(state, requestId, baseRevision, payloadHash);
  if (guard.done) return guard.result;

  const nextTrash = deepClone(state.trash);
  const trashIdx = nextTrash.findIndex((item) => item?.shot?.id === shotId);
  if (trashIdx === -1) {
    return {
      ok: false,
      status: 404,
      code: 'TRASH_ITEM_NOT_FOUND',
      message: `Trash item not found: ${shotId}`,
      state: deepClone(state),
    };
  }

  const nextShots = deepClone(state.shots);
  if (nextShots.some((shot) => shot.id === shotId)) {
    return {
      ok: false,
      status: 409,
      code: 'SHOT_ALREADY_EXISTS',
      message: `Shot already exists in active shots: ${shotId}`,
      state: deepClone(state),
    };
  }

  const [entry] = nextTrash.splice(trashIdx, 1);
  const rawIndex = typeof entry.originalIndex === 'number' ? entry.originalIndex : nextShots.length;
  const insertIndex = Math.max(0, Math.min(rawIndex, nextShots.length));
  nextShots.splice(insertIndex, 0, deepClone(entry.shot));

  return commitMutation(state, {
    requestId,
    actorId,
    now,
    payloadHash,
    data: state.data,
    shots: nextShots,
    trash: nextTrash,
  });
}

/**
 * 导出带 FNV-1a 64 位完整性校验的项目包。
 */
export function exportProjectPackage(state, { exportedAt = null } = {}) {
  const payload = {
    id: state.id,
    projectId: state.projectId ?? null,
    revision: state.revision,
    data: deepClone(state.data),
    shots: deepClone(state.shots),
    trash: deepClone(state.trash),
    snapshots: deepClone(state.snapshots),
    processedRequests: deepClone(state.processedRequests),
  };

  return {
    format: PACKAGE_FORMAT,
    version: PACKAGE_VERSION,
    exportedAt: exportedAt ?? null,
    payload,
    integrityHash: integrityHash(payload),
  };
}

/**
 * 校验并导入项目包，篡改 payload 或格式/版本不匹配时拒绝。
 */
export function importProjectPackage(pkg) {
  if (
    !isPlainObject(pkg)
    || pkg.format !== PACKAGE_FORMAT
    || pkg.version !== PACKAGE_VERSION
    || !isPlainObject(pkg.payload)
  ) {
    return {
      ok: false,
      status: 422,
      code: 'INVALID_PACKAGE',
      message: 'Package format or version is invalid',
    };
  }

  if (typeof pkg.integrityHash !== 'string' || integrityHash(pkg.payload) !== pkg.integrityHash) {
    return {
      ok: false,
      status: 422,
      code: 'HASH_MISMATCH',
      message: 'Package payload integrity hash mismatch',
    };
  }

  return {
    ok: true,
    status: 200,
    state: deepClone(pkg.payload),
  };
}

function entryEquals(hasA, valA, hasB, valB) {
  if (hasA !== hasB) return false;
  if (!hasA) return true;
  return stableStringify(valA) === stableStringify(valB);
}

/**
 * 三方合并：{data, shots}。
 * shots 按 id 比对并保持 base 存活顺序 -> local 新增顺序 -> remote 新增顺序；
 * data 按顶层键比对。冲突返回 409 MERGE_CONFLICT。
 */
export function mergeDocumentEdits(base = {}, local = {}, remote = {}) {
  const baseData = isPlainObject(base?.data) ? base.data : {};
  const localData = isPlainObject(local?.data) ? local.data : {};
  const remoteData = isPlainObject(remote?.data) ? remote.data : {};

  const conflicts = [];
  const mergedData = {};

  const allDataKeys = Array.from(new Set([
    ...Object.keys(baseData),
    ...Object.keys(localData),
    ...Object.keys(remoteData),
  ])).sort();

  for (const field of allDataKeys) {
    const hasB = hasOwn(baseData, field);
    const hasL = hasOwn(localData, field);
    const hasR = hasOwn(remoteData, field);
    const valB = baseData[field];
    const valL = localData[field];
    const valR = remoteData[field];

    if (entryEquals(hasL, valL, hasR, valR)) {
      if (hasL) mergedData[field] = deepClone(valL);
    } else if (entryEquals(hasB, valB, hasL, valL)) {
      if (hasR) mergedData[field] = deepClone(valR);
    } else if (entryEquals(hasB, valB, hasR, valR)) {
      if (hasL) mergedData[field] = deepClone(valL);
    } else {
      conflicts.push({
        field,
        base: hasB ? deepClone(valB) : null,
        local: hasL ? deepClone(valL) : null,
        remote: hasR ? deepClone(valR) : null,
      });
    }
  }

  const baseShots = Array.isArray(base?.shots) ? base.shots : [];
  const localShots = Array.isArray(local?.shots) ? local.shots : [];
  const remoteShots = Array.isArray(remote?.shots) ? remote.shots : [];

  const baseMap = new Map(baseShots.map((s) => [s.id, s]));
  const localMap = new Map(localShots.map((s) => [s.id, s]));
  const remoteMap = new Map(remoteShots.map((s) => [s.id, s]));

  const orderedIds = [];
  const seenIds = new Set();
  for (const s of baseShots) {
    if (!seenIds.has(s.id)) {
      seenIds.add(s.id);
      orderedIds.push(s.id);
    }
  }
  for (const s of localShots) {
    if (!seenIds.has(s.id)) {
      seenIds.add(s.id);
      orderedIds.push(s.id);
    }
  }
  for (const s of remoteShots) {
    if (!seenIds.has(s.id)) {
      seenIds.add(s.id);
      orderedIds.push(s.id);
    }
  }

  const mergedShots = [];

  for (const shotId of orderedIds) {
    const hasB = baseMap.has(shotId);
    const hasL = localMap.has(shotId);
    const hasR = remoteMap.has(shotId);
    const valB = baseMap.get(shotId);
    const valL = localMap.get(shotId);
    const valR = remoteMap.get(shotId);

    if (entryEquals(hasL, valL, hasR, valR)) {
      if (hasL) mergedShots.push(deepClone(valL));
    } else if (entryEquals(hasB, valB, hasL, valL)) {
      if (hasR) mergedShots.push(deepClone(valR));
    } else if (entryEquals(hasB, valB, hasR, valR)) {
      if (hasL) mergedShots.push(deepClone(valL));
    } else {
      conflicts.push({
        shotId,
        base: hasB ? deepClone(valB) : null,
        local: hasL ? deepClone(valL) : null,
        remote: hasR ? deepClone(valR) : null,
      });
    }
  }

  if (conflicts.length > 0) {
    return {
      ok: false,
      status: 409,
      code: 'MERGE_CONFLICT',
      conflicts,
      document: null,
    };
  }

  return {
    ok: true,
    status: 200,
    document: {
      data: mergedData,
      shots: mergedShots,
    },
    conflicts: [],
  };
}
