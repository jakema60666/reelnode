/**
 * ReelNode P3 — Four-View Turnaround Image Generation & Backfill Protocol
 *
 * Extends existing `character_card` / `turnaround_4` workflow WITHOUT modifying
 * existing prompt templates (`buildCharacterSheetPrompt`) or P1 fixed engine mapping.
 *
 * - Image generation engine is locked to Gemini (`getFixedEngine('image')` -> `nano-banana-3-web`).
 * - Supports two backfill modes:
 *   1. `sheet`: single 4-in-1 turnaround sheet (front / 3/4 / side / back in one image)
 *   2. `angles`: individual slot images (`front`, `side`, `back`, `detail`)
 * - State machine:
 *   `pending_generation` -> `dispatched` -> `awaiting_backfill` -> `verified` | `rejected` | `stale`
 * - Enforces validation (URL/path safety, format, dimensions, aspect ratio, provenance, idempotencyKey).
 * - Preserves take history for rollback, manual verify/reject, and automatic `STALE` on `promptHash` drift.
 */

import { getFixedEngine } from './executorProtocol.js';

export const TURNAROUND_MODES = Object.freeze(['sheet', 'angles']);
export const TURNAROUND_ANGLES = Object.freeze(['front', 'side', 'back', 'detail']);

export const TURNAROUND_STATUSES = Object.freeze([
  'pending_generation',
  'dispatched',
  'awaiting_backfill',
  'verified',
  'rejected',
  'stale',
]);

export const TURNAROUND_ALLOWED_FORMATS = Object.freeze([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'svg',
  'svg+xml',
]);

export const TURNAROUND_TRANSITIONS = Object.freeze({
  pending_generation: Object.freeze(['dispatched', 'awaiting_backfill', 'rejected', 'stale']),
  dispatched: Object.freeze(['awaiting_backfill', 'rejected', 'stale', 'pending_generation']),
  awaiting_backfill: Object.freeze(['verified', 'rejected', 'stale', 'awaiting_backfill', 'pending_generation']),
  verified: Object.freeze(['rejected', 'stale', 'awaiting_backfill', 'pending_generation']),
  rejected: Object.freeze(['pending_generation', 'dispatched', 'awaiting_backfill', 'stale']),
  stale: Object.freeze(['pending_generation', 'dispatched', 'awaiting_backfill', 'rejected']),
});

export function getTurnaroundFixedEngine() {
  return getFixedEngine('image');
}

export function canTransitionTurnaroundStatus(fromStatus, toStatus) {
  if (fromStatus === toStatus) return true;
  const allowed = TURNAROUND_TRANSITIONS[fromStatus];
  return Array.isArray(allowed) && allowed.includes(toStatus);
}

/**
 * Pure-JS deterministic 64-bit hex hash (safe in both Node ESM and browser).
 * Produces a stable `ph_<16 hex>` fingerprint for `promptHash`.
 */
export function computeTurnaroundPromptHash(input) {
  const raw = typeof input === 'string'
    ? input.trim().replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ')
    : JSON.stringify(input || {});
  let h1 = 0xdeadbeef ^ raw.length;
  let h2 = 0x41c6ce57 ^ raw.length;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const p1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const p2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `ph_${p1}${p2}`;
}

function makeId(prefix = 'ta') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function normalizeTurnaroundMode(mode) {
  return String(mode || 'sheet').trim().toLowerCase() === 'angles' ? 'angles' : 'sheet';
}

function detectFormatFromUrl(url) {
  const s = String(url || '').trim().toLowerCase();
  if (s.startsWith('data:image/')) {
    const semi = s.indexOf(';');
    const comma = s.indexOf(',');
    const end = semi !== -1 ? semi : comma;
    if (end > 11) {
      return s.slice(11, end).trim();
    }
    return '';
  }
  const clean = s.split('?')[0].split('#')[0];
  const m = clean.match(/\.([a-z0-9]+)$/);
  return m ? m[1] : '';
}

function normalizeFormat(fmt, url = '') {
  const raw = String(fmt || '').trim().toLowerCase().replace(/^image\//, '');
  if (raw) return raw === 'jpg' ? 'jpeg' : raw;
  const detected = detectFormatFromUrl(url);
  return detected === 'jpg' ? 'jpeg' : detected;
}

export function isSafeImageUrlOrPath(url) {
  const s = String(url || '').trim();
  if (!s) return { valid: false, reason: 'missing_url' };
  const lower = s.toLowerCase();
  if (lower.startsWith('javascript:') || lower.startsWith('vbscript:') || lower.startsWith('data:text/html')) {
    return { valid: false, reason: 'unsafe_scheme' };
  }
  if (lower.startsWith('http://') || lower.startsWith('https://')) {
    return { valid: true, kind: 'remote_url' };
  }
  if (lower.startsWith('data:image/')) {
    if (!s.includes(',')) return { valid: false, reason: 'malformed_data_uri' };
    return { valid: true, kind: 'data_uri' };
  }
  if (s.includes('..')) {
    return { valid: false, reason: 'path_traversal' };
  }
  if (s.startsWith('/') || s.startsWith('./') || /^[a-zA-Z0-9._-]+\//.test(s) || /^[a-zA-Z0-9._-]+\.(png|jpe?g|webp|svg)$/i.test(s)) {
    return { valid: true, kind: 'local_path' };
  }
  return { valid: false, reason: 'invalid_url_or_path' };
}

export function validateImageAsset(asset = {}, options = {}) {
  const {
    slot = 'sheet',
    mode = 'sheet',
    requireDimensions = true,
  } = options;
  const errors = [];
  const warnings = [];
  const url = String(asset.url || asset.imageUrl || asset.path || '').trim();
  const urlCheck = isSafeImageUrlOrPath(url);
  if (!urlCheck.valid) {
    errors.push({ code: urlCheck.reason, slot, message: `图片地址非法或缺失 (${urlCheck.reason})` });
  }

  const format = normalizeFormat(asset.format || asset.mimeType, url);
  const allowedSet = new Set(TURNAROUND_ALLOWED_FORMATS.map((f) => (f === 'jpg' ? 'jpeg' : f)));
  if (!format || !allowedSet.has(format)) {
    errors.push({
      code: 'invalid_format',
      slot,
      message: `不支持的图片格式: ${format || 'unknown'}（仅支持 png/jpeg/webp/svg）`,
    });
  }

  const width = Number(asset.width);
  const height = Number(asset.height);
  const hasWidth = Number.isFinite(width) && width > 0;
  const hasHeight = Number.isFinite(height) && height > 0;
  let aspectRatio = null;

  if (requireDimensions && (!hasWidth || !hasHeight)) {
    errors.push({
      code: 'invalid_dimensions',
      slot,
      message: `缺少有效尺寸元数据 (width=${asset.width}, height=${asset.height})`,
    });
  } else if (hasWidth && hasHeight) {
    aspectRatio = Number((width / height).toFixed(3));
    const minW = mode === 'sheet' ? 512 : 256;
    const minH = mode === 'sheet' ? 256 : 256;
    if (width < minW || height < minH) {
      errors.push({
        code: 'dimensions_too_small',
        slot,
        message: `尺寸过小 (${width}x${height})，${mode === 'sheet' ? '四视图拼板' : '分角度'}至少需要 ${minW}x${minH}`,
      });
    }
    if (mode === 'sheet' && aspectRatio < 1.2) {
      warnings.push({
        code: 'aspect_ratio_narrow',
        slot,
        message: `四视图拼板建议横版宽高比 >= 1.2（当前 ${aspectRatio}）`,
      });
    }
  }

  return {
    ok: errors.length === 0,
    slot,
    url,
    urlKind: urlCheck.kind || null,
    format: format || null,
    width: hasWidth ? width : null,
    height: hasHeight ? height : null,
    aspectRatio,
    errors,
    warnings,
  };
}

export function validateTurnaroundBackfillPayload(payload = {}, options = {}) {
  const mode = normalizeTurnaroundMode(payload.mode || options.mode || 'sheet');
  const errors = [];
  const warnings = [];
  const slotResults = {};

  if (mode === 'sheet') {
    const asset = payload.sheet || payload.artifact || payload.image || (payload.url ? payload : null);
    if (!asset) {
      errors.push({ code: 'missing_sheet', slot: 'sheet', message: '缺少四视图拼板图片产物' });
    } else {
      const check = validateImageAsset(asset, { slot: 'sheet', mode: 'sheet', requireDimensions: options.requireDimensions !== false });
      slotResults.sheet = check;
      errors.push(...check.errors);
      warnings.push(...check.warnings);
    }
  } else {
    const rawAngles = payload.angles || payload.slots || {};
    for (const angle of TURNAROUND_ANGLES) {
      const asset = rawAngles[angle];
      if (!asset) {
        errors.push({ code: 'missing_angle', slot: angle, message: `缺少分角度图片: ${angle}` });
        continue;
      }
      const check = validateImageAsset(asset, { slot: angle, mode: 'angles', requireDimensions: options.requireDimensions !== false });
      slotResults[angle] = check;
      errors.push(...check.errors);
      warnings.push(...check.warnings);
    }
  }

  const fixedEngine = getTurnaroundFixedEngine();
  if (payload.engine && String(payload.engine).trim().toLowerCase() !== fixedEngine.provider) {
    errors.push({
      code: 'engine_mismatch',
      slot: 'provenance',
      message: `生图引擎固定为 ${fixedEngine.provider} (${fixedEngine.engineId})，收到 ${payload.engine}`,
    });
  }

  return {
    ok: errors.length === 0,
    mode,
    errors,
    warnings,
    slots: slotResults,
  };
}

export function createTurnaroundRecord(input = {}) {
  const engine = getTurnaroundFixedEngine();
  const mode = normalizeTurnaroundMode(input.mode);
  const promptText = String(input.prompt || input.promptText || '');
  const promptHash = input.promptHash
    ? String(input.promptHash)
    : computeTurnaroundPromptHash(promptText || input.characterName || input.characterId || 'turnaround');
  const now = input.now || new Date().toISOString();

  return {
    characterId: String(input.characterId || 'char_default'),
    characterName: String(input.characterName || input.characterId || '未命名角色'),
    nodeId: String(input.nodeId || ''),
    mode,
    engine: engine.provider,
    engineId: engine.engineId,
    engineLabel: engine.label,
    taskId: String(input.taskId || makeId('ta_task')),
    status: 'pending_generation',
    promptHash,
    currentPromptHash: promptHash,
    promptSnapshot: promptText.slice(0, 600),
    activeTakeId: null,
    activeTakeVersion: 0,
    takes: [],
    usedIdempotencyKeys: [],
    validation: null,
    stale: false,
    staleReason: null,
    staleDetectedAt: null,
    lastRejectReason: null,
    createdAt: now,
    updatedAt: now,
    history: [
      {
        action: 'enqueued',
        status: 'pending_generation',
        taskId: String(input.taskId || ''),
        engine: engine.provider,
        engineId: engine.engineId,
        promptHash,
        at: now,
      },
    ],
  };
}

export function createEmptyTurnaroundState(projectId = 'default') {
  return {
    version: 1,
    projectId: String(projectId || 'default'),
    engine: getTurnaroundFixedEngine().provider,
    engineId: getTurnaroundFixedEngine().engineId,
    records: {},
    updatedAt: null,
  };
}

export function summarizeTurnaroundState(state = {}) {
  const records = Object.values(state.records || {});
  const counts = {
    total: records.length,
    pending_generation: 0,
    dispatched: 0,
    awaiting_backfill: 0,
    verified: 0,
    rejected: 0,
    stale: 0,
  };
  for (const r of records) {
    if (r && counts[r.status] !== undefined) counts[r.status]++;
  }
  return {
    ...counts,
    engine: getTurnaroundFixedEngine().provider,
    engineId: getTurnaroundFixedEngine().engineId,
  };
}

export function enqueueTurnaroundRecord(state, input = {}) {
  const base = state && typeof state === 'object' ? state : createEmptyTurnaroundState(input.projectId);
  const characterId = String(input.characterId || '').trim();
  if (!characterId) {
    return { ok: false, error: 'missing_character_id', message: '缺少 characterId' };
  }
  const engine = getTurnaroundFixedEngine();
  if (input.engine && String(input.engine).trim().toLowerCase() !== engine.provider) {
    return {
      ok: false,
      error: 'engine_locked',
      message: `生图引擎固定为 ${engine.provider} (${engine.engineId})，不允许切换为 ${input.engine}`,
    };
  }
  const now = input.now || new Date().toISOString();
  const mode = normalizeTurnaroundMode(input.mode);
  const promptText = String(input.prompt || input.promptText || '');
  const promptHash = input.promptHash
    ? String(input.promptHash)
    : computeTurnaroundPromptHash(promptText || input.characterName || characterId);
  const taskId = String(input.taskId || makeId('ta_task'));

  const existing = base.records[characterId];
  let record;
  if (!existing) {
    record = createTurnaroundRecord({
      ...input,
      characterId,
      mode,
      taskId,
      promptText,
      promptHash,
      now,
    });
  } else {
    record = {
      ...existing,
      characterName: String(input.characterName || existing.characterName || characterId),
      nodeId: String(input.nodeId || existing.nodeId || ''),
      mode,
      engine: engine.provider,
      engineId: engine.engineId,
      engineLabel: engine.label,
      taskId,
      status: 'pending_generation',
      promptHash,
      currentPromptHash: promptHash,
      promptSnapshot: promptText ? promptText.slice(0, 600) : existing.promptSnapshot,
      stale: false,
      staleReason: null,
      staleDetectedAt: null,
      updatedAt: now,
      history: [
        ...(Array.isArray(existing.history) ? existing.history : []),
        {
          action: 'enqueued',
          status: 'pending_generation',
          taskId,
          engine: engine.provider,
          engineId: engine.engineId,
          promptHash,
          at: now,
        },
      ],
    };
  }

  record.history[record.history.length - 1].taskId = taskId;
  const nextState = {
    ...base,
    engine: engine.provider,
    engineId: engine.engineId,
    records: {
      ...base.records,
      [characterId]: record,
    },
    updatedAt: now,
  };
  return { ok: true, state: nextState, record, summary: summarizeTurnaroundState(nextState) };
}

export function dispatchTurnaroundRecord(state, input = {}) {
  const base = state && typeof state === 'object' ? state : createEmptyTurnaroundState(input.projectId);
  const characterId = String(input.characterId || '').trim();
  const record = base.records[characterId];
  if (!record) {
    return { ok: false, error: 'not_found', message: `未找到角色四视图记录: ${characterId}` };
  }
  const targetStatus = input.awaitingBackfill ? 'awaiting_backfill' : 'dispatched';
  if (!canTransitionTurnaroundStatus(record.status, targetStatus)) {
    return { ok: false, error: 'invalid_transition', message: `不能从 ${record.status} 流转到 ${targetStatus}` };
  }
  const now = input.now || new Date().toISOString();
  const workerId = String(input.workerId || 'gemini-web-worker');
  const updated = {
    ...record,
    status: targetStatus,
    dispatchedTo: workerId,
    dispatchedAt: now,
    updatedAt: now,
    history: [
      ...(Array.isArray(record.history) ? record.history : []),
      {
        action: targetStatus === 'awaiting_backfill' ? 'awaiting_backfill' : 'dispatched',
        status: targetStatus,
        workerId,
        taskId: record.taskId,
        at: now,
      },
    ],
  };
  const nextState = {
    ...base,
    records: { ...base.records, [characterId]: updated },
    updatedAt: now,
  };
  return { ok: true, state: nextState, record: updated, summary: summarizeTurnaroundState(nextState) };
}

export function applyTurnaroundBackfill(state, input = {}) {
  const base = state && typeof state === 'object' ? state : createEmptyTurnaroundState(input.projectId);
  const characterId = String(input.characterId || '').trim();
  let record = base.records[characterId];
  if (!record) {
    return { ok: false, error: 'not_found', message: `未找到角色四视图记录: ${characterId}` };
  }

  const engine = getTurnaroundFixedEngine();
  const idempotencyKey = String(input.idempotencyKey || '').trim();
  if (!idempotencyKey) {
    return { ok: false, error: 'missing_idempotency_key', message: '回填必须提供 idempotencyKey 防重复覆盖' };
  }

  // Idempotency guard: do not duplicate or overwrite
  const usedKeys = Array.isArray(record.usedIdempotencyKeys) ? record.usedIdempotencyKeys : [];
  if (usedKeys.includes(idempotencyKey)) {
    const existingTake = (record.takes || []).find((t) => t.idempotencyKey === idempotencyKey) || null;
    return {
      ok: true,
      idempotent: true,
      duplicate: true,
      state: base,
      record,
      take: existingTake,
      summary: summarizeTurnaroundState(base),
    };
  }

  const mode = normalizeTurnaroundMode(input.mode || record.mode);
  const validation = validateTurnaroundBackfillPayload({ ...input, mode }, {
    requireDimensions: input.requireDimensions !== false,
  });
  if (!validation.ok) {
    return {
      ok: false,
      error: 'validation_failed',
      message: validation.errors.map((e) => e.message).join('；'),
      validation,
    };
  }

  const now = input.now || new Date().toISOString();
  const generatedAt = String(input.generatedAt || now);
  const taskId = String(input.taskId || record.taskId);
  const promptHash = String(input.promptHash || record.currentPromptHash || record.promptHash);
  const isPromptMismatch = Boolean(record.currentPromptHash && promptHash !== record.currentPromptHash);
  const nextStatus = isPromptMismatch ? 'stale' : 'awaiting_backfill';

  const takes = Array.isArray(record.takes) ? record.takes : [];
  const nextVersion = takes.length > 0 ? Math.max(...takes.map((t) => Number(t.version) || 0)) + 1 : 1;
  const takeId = `take_v${nextVersion}_${Date.now().toString(36)}`;

  const artifacts = mode === 'sheet'
    ? {
        sheet: {
          url: validation.slots.sheet.url,
          format: validation.slots.sheet.format,
          width: validation.slots.sheet.width,
          height: validation.slots.sheet.height,
          aspectRatio: validation.slots.sheet.aspectRatio,
        },
        angles: {},
      }
    : {
        sheet: null,
        angles: Object.fromEntries(
          TURNAROUND_ANGLES.map((angle) => {
            const s = validation.slots[angle];
            return [angle, {
              url: s.url,
              format: s.format,
              width: s.width,
              height: s.height,
              aspectRatio: s.aspectRatio,
            }];
          })
        ),
      };

  const newTake = {
    takeId,
    version: nextVersion,
    mode,
    idempotencyKey,
    taskId,
    characterId,
    engine: engine.provider,
    engineId: engine.engineId,
    generatedAt,
    backfilledAt: now,
    promptHash,
    artifacts,
    validation: {
      ok: true,
      mode,
      warnings: validation.warnings,
      slots: validation.slots,
    },
    reviewStatus: 'pending',
    reviewNote: '',
  };

  const updated = {
    ...record,
    mode,
    taskId,
    engine: engine.provider,
    engineId: engine.engineId,
    status: nextStatus,
    activeTakeId: takeId,
    activeTakeVersion: nextVersion,
    takes: [...takes, newTake],
    usedIdempotencyKeys: [...usedKeys, idempotencyKey],
    validation: newTake.validation,
    stale: isPromptMismatch,
    staleReason: isPromptMismatch ? 'prompt_hash_mismatch' : null,
    staleDetectedAt: isPromptMismatch ? now : null,
    updatedAt: now,
    history: [
      ...(Array.isArray(record.history) ? record.history : []),
      {
        action: 'backfilled',
        status: nextStatus,
        takeId,
        version: nextVersion,
        idempotencyKey,
        taskId,
        promptHash,
        at: now,
      },
    ],
  };

  const nextState = {
    ...base,
    records: { ...base.records, [characterId]: updated },
    updatedAt: now,
  };

  return {
    ok: true,
    idempotent: false,
    duplicate: false,
    state: nextState,
    record: updated,
    take: newTake,
    validation: newTake.validation,
    summary: summarizeTurnaroundState(nextState),
  };
}

export function verifyTurnaroundRecord(state, input = {}) {
  const base = state && typeof state === 'object' ? state : createEmptyTurnaroundState(input.projectId);
  const characterId = String(input.characterId || '').trim();
  const record = base.records[characterId];
  if (!record) {
    return { ok: false, error: 'not_found', message: `未找到角色四视图记录: ${characterId}` };
  }
  if (!record.activeTakeId || !Array.isArray(record.takes) || record.takes.length === 0) {
    return { ok: false, error: 'no_backfill_take', message: '尚无已回填的四视图产物，无法校验通过' };
  }
  if (record.stale) {
    return { ok: false, error: 'record_stale', message: '当前产物已 STALE（提示词哈希不一致），请重新生成后再通过' };
  }
  if (!canTransitionTurnaroundStatus(record.status, 'verified')) {
    return { ok: false, error: 'invalid_transition', message: `不能从 ${record.status} 流转到 verified` };
  }
  const now = input.now || new Date().toISOString();
  const note = String(input.note || '').trim();
  const verifiedBy = String(input.verifiedBy || 'reviewer');

  const takes = record.takes.map((t) =>
    t.takeId === record.activeTakeId
      ? { ...t, reviewStatus: 'verified', reviewNote: note, verifiedBy, verifiedAt: now }
      : t
  );
  const updated = {
    ...record,
    status: 'verified',
    takes,
    verifiedAt: now,
    verifiedBy,
    lastRejectReason: null,
    updatedAt: now,
    history: [
      ...(Array.isArray(record.history) ? record.history : []),
      {
        action: 'verified',
        status: 'verified',
        takeId: record.activeTakeId,
        verifiedBy,
        note,
        at: now,
      },
    ],
  };

  const nextState = {
    ...base,
    records: { ...base.records, [characterId]: updated },
    updatedAt: now,
  };
  return { ok: true, state: nextState, record: updated, summary: summarizeTurnaroundState(nextState) };
}

export function rejectTurnaroundRecord(state, input = {}) {
  const base = state && typeof state === 'object' ? state : createEmptyTurnaroundState(input.projectId);
  const characterId = String(input.characterId || '').trim();
  const record = base.records[characterId];
  if (!record) {
    return { ok: false, error: 'not_found', message: `未找到角色四视图记录: ${characterId}` };
  }
  const now = input.now || new Date().toISOString();
  const reason = String(input.reason || '人工打回重跑').trim();
  const rejectedBy = String(input.rejectedBy || 'reviewer');
  const requeue = Boolean(input.requeue);

  const takes = (record.takes || []).map((t) =>
    t.takeId === record.activeTakeId
      ? { ...t, reviewStatus: 'rejected', reviewNote: reason, rejectedBy, rejectedAt: now }
      : t
  );
  const nextTaskId = requeue ? makeId('ta_task') : record.taskId;
  const nextStatus = requeue ? 'pending_generation' : 'rejected';

  const history = [
    ...(Array.isArray(record.history) ? record.history : []),
    {
      action: 'rejected',
      status: 'rejected',
      takeId: record.activeTakeId,
      rejectedBy,
      reason,
      at: now,
    },
  ];
  if (requeue) {
    history.push({
      action: 'requeued',
      status: 'pending_generation',
      taskId: nextTaskId,
      reason,
      at: now,
    });
  }

  const updated = {
    ...record,
    status: nextStatus,
    taskId: nextTaskId,
    takes,
    lastRejectReason: reason,
    updatedAt: now,
    history,
  };
  const nextState = {
    ...base,
    records: { ...base.records, [characterId]: updated },
    updatedAt: now,
  };
  return { ok: true, state: nextState, record: updated, summary: summarizeTurnaroundState(nextState) };
}

export function rollbackTurnaroundTake(state, input = {}) {
  const base = state && typeof state === 'object' ? state : createEmptyTurnaroundState(input.projectId);
  const characterId = String(input.characterId || '').trim();
  const record = base.records[characterId];
  if (!record) {
    return { ok: false, error: 'not_found', message: `未找到角色四视图记录: ${characterId}` };
  }
  const targetTake = (record.takes || []).find(
    (t) => (input.takeId && t.takeId === input.takeId) || (input.version && Number(t.version) === Number(input.version))
  );
  if (!targetTake) {
    return { ok: false, error: 'take_not_found', message: '未找到指定的历史版本' };
  }
  const now = input.now || new Date().toISOString();
  const isHashMismatch = Boolean(record.currentPromptHash && targetTake.promptHash !== record.currentPromptHash);
  const nextStatus = isHashMismatch
    ? 'stale'
    : (targetTake.reviewStatus === 'verified' ? 'verified' : 'awaiting_backfill');

  const updated = {
    ...record,
    mode: targetTake.mode,
    activeTakeId: targetTake.takeId,
    activeTakeVersion: targetTake.version,
    status: nextStatus,
    validation: targetTake.validation || record.validation,
    stale: isHashMismatch,
    staleReason: isHashMismatch ? 'prompt_hash_mismatch' : null,
    staleDetectedAt: isHashMismatch ? now : null,
    updatedAt: now,
    history: [
      ...(Array.isArray(record.history) ? record.history : []),
      {
        action: 'rollback',
        status: nextStatus,
        takeId: targetTake.takeId,
        version: targetTake.version,
        at: now,
      },
    ],
  };

  const nextState = {
    ...base,
    records: { ...base.records, [characterId]: updated },
    updatedAt: now,
  };
  return { ok: true, state: nextState, record: updated, take: targetTake, summary: summarizeTurnaroundState(nextState) };
}

export function checkAndMarkStale(state, input = {}) {
  const base = state && typeof state === 'object' ? state : createEmptyTurnaroundState(input.projectId);
  const characterId = String(input.characterId || '').trim();
  const record = base.records[characterId];
  if (!record) {
    return { ok: false, error: 'not_found', message: `未找到角色四视图记录: ${characterId}` };
  }
  const newHash = input.promptHash
    ? String(input.promptHash)
    : computeTurnaroundPromptHash(input.prompt || input.promptText || '');
  const now = input.now || new Date().toISOString();
  const isStale = Boolean(record.promptHash && newHash !== record.promptHash);

  const updated = {
    ...record,
    currentPromptHash: newHash,
    stale: isStale,
    status: isStale ? 'stale' : record.status,
    staleReason: isStale ? 'prompt_hash_mismatch' : null,
    staleDetectedAt: isStale ? now : null,
    updatedAt: now,
    history: isStale
      ? [
          ...(Array.isArray(record.history) ? record.history : []),
          {
            action: 'marked_stale',
            status: 'stale',
            previousHash: record.promptHash,
            newHash,
            at: now,
          },
        ]
      : record.history,
  };

  const nextState = {
    ...base,
    records: { ...base.records, [characterId]: updated },
    updatedAt: now,
  };
  return { ok: true, stale: isStale, state: nextState, record: updated, summary: summarizeTurnaroundState(nextState) };
}
