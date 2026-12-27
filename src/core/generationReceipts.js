/**
 * ReelNode - generationReceipts.js
 * 生成回执、在途去重与批次确认引擎（纯函数、ESM、零依赖、不可变深拷贝）。
 *
 * 职责：
 * 1. 基于 targetId + inputHash 执行在途去重。
 * 2. 逐目标输出 accepted / duplicate / blocked 状态与可追溯回执。
 * 3. 结算时校验 basisHash 一致性：不一致仅进入候选区，绝不覆盖/抢占已有 Keep。
 * 4. 批次确认码绑定完整批次摘要，改动任意一字（确认码或批次内容）即失效。
 */

const FNV_OFFSET_BASIS_64 = 0xcbf29ce484222325n;
const FNV_PRIME_64 = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;
const TEXT_ENCODER = new TextEncoder();

export const RECEIPT_SCHEMA_VERSION = '1.0.0';

export const DISPATCH_STATUSES = Object.freeze([
  'accepted',
  'duplicate',
  'blocked',
]);

export const RESULT_DISPOSITIONS = Object.freeze([
  'promoted_keep',
  'candidate_only',
  'rejected',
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

function compareStrings(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  if (sa < sb) return -1;
  if (sa > sb) return 1;
  return 0;
}

/**
 * 确定性 JSON 序列化：递归排序对象键、数组保序。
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

function hashString64(str) {
  const bytes = TEXT_ENCODER.encode(str);
  let hash = FNV_OFFSET_BASIS_64;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME_64) & MASK_64;
  }
  return hash.toString(16).padStart(16, '0');
}

function safeEqualStrings(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * 计算确定性 FNV-1a 64 位输入哈希（16 位小写十六进制）。
 */
export function computeInputHash(input) {
  if (isPlainObject(input)) {
    const canonical = {
      targetId: cleanString(input.targetId ?? input.id),
      prompt: typeof input.prompt === 'string' ? input.prompt : '',
      model: cleanString(input.model),
      protocol: cleanString(input.protocol ?? 'default'),
      basisHash: cleanString(input.basisHash ?? input.preview?.basisHash),
      references: Array.isArray(input.references) ? deepClone(input.references) : [],
      params: isPlainObject(input.params) ? deepClone(input.params) : {},
    };
    return hashString64(stableStringify(canonical) ?? '');
  }
  return hashString64(stableStringify(input) ?? '');
}

/**
 * 生成无碰撞的 (targetId, inputHash) 去重键。
 */
export function buildDedupeKey(targetId, inputHash) {
  return JSON.stringify([cleanString(targetId), cleanString(inputHash)]);
}

function normalizeBatchTargets(targets = []) {
  if (!Array.isArray(targets)) return [];
  return targets
    .map((t) => {
      if (!isPlainObject(t)) return null;
      const targetId = cleanString(t.targetId ?? t.id);
      const inputHash = isNonEmptyString(t.inputHash)
        ? t.inputHash.trim()
        : (t.prompt !== undefined || t.references !== undefined || t.params !== undefined
          ? computeInputHash(t)
          : '');
      const basisHash = cleanString(t.basisHash ?? t.preview?.basisHash);
      return {
        targetId,
        inputHash,
        basisHash,
        model: cleanString(t.model),
        protocol: cleanString(t.protocol),
        prompt: typeof t.prompt === 'string' ? t.prompt : undefined,
      };
    })
    .filter(Boolean)
    .sort((a, b) => {
      const byTarget = compareStrings(a.targetId, b.targetId);
      if (byTarget !== 0) return byTarget;
      const byInput = compareStrings(a.inputHash, b.inputHash);
      if (byInput !== 0) return byInput;
      return compareStrings(a.basisHash, b.basisHash);
    });
}

function canonicalizeBatchSpec(batchSpec = {}) {
  const targets = normalizeBatchTargets(batchSpec.targets ?? batchSpec.requests ?? []);
  return {
    batchId: cleanString(batchSpec.batchId ?? ''),
    scope: cleanString(batchSpec.scope ?? 'batch_generate'),
    expiresAt: batchSpec.expiresAt !== undefined && batchSpec.expiresAt !== null
      ? Number(batchSpec.expiresAt)
      : null,
    nonce: cleanString(batchSpec.nonce ?? ''),
    targets,
  };
}

/**
 * 生成绑定批次内容的确定性确认码。改动确认码或批次任意一字都会导致校验失效。
 */
export function createBatchConfirmCode(batchSpec = {}) {
  if (!isPlainObject(batchSpec)) {
    throw new TypeError('batchSpec must be an object');
  }
  const canonical = canonicalizeBatchSpec(batchSpec);
  const payloadHash = hashString64(stableStringify(canonical) ?? '');
  const code = `RN-${payloadHash.toUpperCase()}`;
  return Object.freeze({
    code,
    payloadHash,
    batchId: canonical.batchId || null,
    scope: canonical.scope,
    expiresAt: canonical.expiresAt,
    targetCount: canonical.targets.length,
    targetIds: Object.freeze(canonical.targets.map((t) => t.targetId)),
  });
}

/**
 * 严格校验批次确认码：不做 trim/大小写宽容，改一字即失效。
 */
export function verifyBatchConfirmCode(providedCode, batchSpec, options = {}) {
  if (typeof providedCode !== 'string' || providedCode.length === 0) {
    return Object.freeze({
      valid: false,
      reason: 'MISSING_CODE',
      expectedPayloadHash: null,
    });
  }
  if (!isPlainObject(batchSpec)) {
    return Object.freeze({
      valid: false,
      reason: 'INVALID_BATCH_SPEC',
      expectedPayloadHash: null,
    });
  }

  const expected = createBatchConfirmCode(batchSpec);

  if (expected.expiresAt !== null && Number.isFinite(expected.expiresAt)) {
    const now = options.now !== undefined && options.now !== null ? Number(options.now) : null;
    if (now !== null && Number.isFinite(now) && now > expected.expiresAt) {
      return Object.freeze({
        valid: false,
        reason: 'EXPIRED',
        expectedPayloadHash: expected.payloadHash,
        expiresAt: expected.expiresAt,
      });
    }
  }

  const matched = safeEqualStrings(providedCode, expected.code);
  return Object.freeze({
    valid: matched,
    reason: matched ? 'OK' : 'CODE_MISMATCH',
    expectedPayloadHash: expected.payloadHash,
    expiresAt: expected.expiresAt,
  });
}

/**
 * 创建空的或基于快照恢复的不可变回执账本。
 */
export function createReceiptLedger(initial = {}) {
  const src = isPlainObject(initial) ? initial : {};
  const inFlight = isPlainObject(src.inFlight) ? deepClone(src.inFlight) : {};
  const receipts = Array.isArray(src.receipts) ? deepClone(src.receipts) : [];
  const keeps = isPlainObject(src.keeps) ? deepClone(src.keeps) : {};
  const candidates = isPlainObject(src.candidates) ? deepClone(src.candidates) : {};
  const batches = isPlainObject(src.batches) ? deepClone(src.batches) : {};

  return {
    schemaVersion: RECEIPT_SCHEMA_VERSION,
    inFlight,
    receipts,
    keeps,
    candidates,
    batches,
  };
}

function resolveRequestFields(request = {}) {
  const targetId = cleanString(request.targetId ?? request.id);
  const preview = isPlainObject(request.preview) ? request.preview : null;
  const basisHash = isNonEmptyString(request.basisHash)
    ? request.basisHash.trim()
    : (isNonEmptyString(preview?.basisHash) ? preview.basisHash.trim() : '');
  const currentBasisHash = isNonEmptyString(request.currentBasisHash)
    ? request.currentBasisHash.trim()
    : '';
  const hasPromptOrPayload = request.prompt !== undefined
    || request.references !== undefined
    || request.params !== undefined
    || preview !== null;
  const inputHash = isNonEmptyString(request.inputHash)
    ? request.inputHash.trim()
    : (hasPromptOrPayload
      ? computeInputHash({
        targetId,
        prompt: request.prompt ?? preview?.prompt ?? '',
        model: request.model ?? '',
        protocol: request.protocol ?? preview?.protocol ?? 'default',
        basisHash,
        references: request.references ?? preview?.references ?? [],
        params: request.params ?? {},
      })
      : '');
  return { targetId, inputHash, basisHash, currentBasisHash, preview };
}

function nextReceiptId(ledger, kind, targetId, inputHash) {
  const seq = ledger.receipts.length + 1;
  const shortHash = hashString64(`${kind}|${seq}|${targetId}|${inputHash}`).slice(0, 8);
  return `rcpt-${seq}-${shortHash}`;
}

/**
 * 评估单个目标的派发结果（只读，不修改账本）。
 */
export function evaluateTargetDispatch(ledger, request = {}, options = {}) {
  const safeLedger = isPlainObject(ledger) ? ledger : createReceiptLedger();
  const { targetId, inputHash, basisHash, currentBasisHash, preview } = resolveRequestFields(request);
  const diagnostics = [];

  if (!targetId) {
    diagnostics.push({
      code: 'MISSING_TARGET_ID',
      severity: 'error',
      message: '缺少有效的 targetId，已阻断派发',
    });
    return {
      targetId: null,
      inputHash: inputHash || null,
      basisHash: basisHash || null,
      status: 'blocked',
      reason: 'MISSING_TARGET_ID',
      duplicateOf: null,
      diagnostics,
    };
  }

  if (!inputHash) {
    diagnostics.push({
      code: 'MISSING_INPUT_HASH',
      severity: 'error',
      message: `目标「${targetId}」缺少 inputHash，无法执行在途去重，已阻断派发`,
    });
    return {
      targetId,
      inputHash: null,
      basisHash: basisHash || null,
      status: 'blocked',
      reason: 'MISSING_INPUT_HASH',
      duplicateOf: null,
      diagnostics,
    };
  }

  if (request.blocked === true) {
    const reason = cleanString(request.blockReason) || 'BLOCKED_BY_GUARD';
    diagnostics.push({
      code: reason,
      severity: 'error',
      message: `目标「${targetId}」被前置规则阻断（${reason}）`,
    });
    return {
      targetId,
      inputHash,
      basisHash: basisHash || null,
      status: 'blocked',
      reason,
      duplicateOf: null,
      diagnostics,
    };
  }

  if (preview && (preview.ok === false || preview.status === 'blocked')) {
    const reason = 'PREVIEW_BLOCKED';
    const previewDiag = Array.isArray(preview.diagnostics)
      ? preview.diagnostics.filter((d) => d.severity === 'error').map((d) => deepClone(d))
      : [];
    diagnostics.push(
      ...previewDiag,
      {
        code: reason,
        severity: 'error',
        message: `目标「${targetId}」编译预览未通过校验，已阻断派发`,
      }
    );
    return {
      targetId,
      inputHash,
      basisHash: basisHash || null,
      status: 'blocked',
      reason,
      duplicateOf: null,
      diagnostics,
    };
  }

  if (options.requireBasisHash && !basisHash) {
    diagnostics.push({
      code: 'MISSING_BASIS_HASH',
      severity: 'error',
      message: `目标「${targetId}」缺少 basisHash，已阻断派发`,
    });
    return {
      targetId,
      inputHash,
      basisHash: null,
      status: 'blocked',
      reason: 'MISSING_BASIS_HASH',
      duplicateOf: null,
      diagnostics,
    };
  }

  if (options.requireMatchingBasis && basisHash && currentBasisHash && basisHash !== currentBasisHash) {
    diagnostics.push({
      code: 'BASIS_MISMATCH',
      severity: 'error',
      message: `目标「${targetId}」basis 不一致（${basisHash} != ${currentBasisHash}），已阻断派发`,
    });
    return {
      targetId,
      inputHash,
      basisHash,
      status: 'blocked',
      reason: 'BASIS_MISMATCH',
      duplicateOf: null,
      diagnostics,
    };
  }

  const key = buildDedupeKey(targetId, inputHash);
  const existing = safeLedger.inFlight?.[key];
  if (existing) {
    diagnostics.push({
      code: 'IN_FLIGHT_DUPLICATE',
      severity: 'warning',
      message: `目标「${targetId}」存在相同 inputHash 的在途任务（${existing.receiptId}），已去重`,
    });
    return {
      targetId,
      inputHash,
      basisHash: basisHash || null,
      status: 'duplicate',
      reason: 'IN_FLIGHT_DUPLICATE',
      duplicateOf: existing.receiptId,
      diagnostics,
    };
  }

  return {
    targetId,
    inputHash,
    basisHash: basisHash || null,
    status: 'accepted',
    reason: null,
    duplicateOf: null,
    diagnostics,
  };
}

/**
 * 批量派发：先验证批次确认码（若启用），再逐目标顺序执行 targetId+inputHash 在途去重。
 */
export function dispatchBatch(ledger, requests = [], options = {}) {
  const nextLedger = createReceiptLedger(ledger);
  const items = Array.isArray(requests) ? requests : [];
  const batchId = isNonEmptyString(options.batchId)
    ? options.batchId.trim()
    : `batch-${Object.keys(nextLedger.batches).length + 1}`;
  const now = options.now !== undefined ? options.now : null;

  const shouldVerifyConfirm = options.requireConfirmCode === true
    || options.confirmCode !== undefined
    || options.expectedBatch !== undefined;

  let confirmVerification = null;
  if (shouldVerifyConfirm) {
    const batchSpec = isPlainObject(options.expectedBatch)
      ? options.expectedBatch
      : {
        batchId,
        scope: options.scope ?? 'batch_generate',
        expiresAt: options.expiresAt ?? null,
        nonce: options.nonce ?? '',
        targets: items,
      };
    confirmVerification = verifyBatchConfirmCode(options.confirmCode, batchSpec, { now });

    if (!confirmVerification.valid) {
      const results = items.map((req) => {
        const resolved = resolveRequestFields(req);
        const receiptId = nextReceiptId(nextLedger, 'blocked', resolved.targetId, resolved.inputHash);
        const entry = {
          receiptId,
          batchId,
          kind: 'dispatch',
          targetId: resolved.targetId || null,
          inputHash: resolved.inputHash || null,
          basisHash: resolved.basisHash || null,
          status: 'blocked',
          reason: confirmVerification.reason,
          duplicateOf: null,
          createdAt: now,
          diagnostics: [
            {
              code: confirmVerification.reason,
              severity: 'error',
              message: `批次确认码校验失败（${confirmVerification.reason}），整批未派发`,
            },
          ],
        };
        nextLedger.receipts.push(deepClone(entry));
        return entry;
      });

      return {
        ok: false,
        batchId,
        ledger: nextLedger,
        confirmVerification,
        results,
        summary: {
          total: results.length,
          accepted: 0,
          duplicate: 0,
          blocked: results.length,
        },
      };
    }
  }

  const results = [];
  let accepted = 0;
  let duplicate = 0;
  let blocked = 0;

  for (const req of items) {
    const evaluation = evaluateTargetDispatch(nextLedger, req, options);
    const receiptId = nextReceiptId(
      nextLedger,
      evaluation.status,
      evaluation.targetId || '',
      evaluation.inputHash || ''
    );
    const receipt = {
      receiptId,
      batchId,
      kind: 'dispatch',
      targetId: evaluation.targetId,
      inputHash: evaluation.inputHash,
      basisHash: evaluation.basisHash,
      status: evaluation.status,
      reason: evaluation.reason,
      duplicateOf: evaluation.duplicateOf,
      createdAt: now,
      diagnostics: evaluation.diagnostics,
    };

    if (evaluation.status === 'accepted') {
      const key = buildDedupeKey(evaluation.targetId, evaluation.inputHash);
      nextLedger.inFlight[key] = {
        receiptId,
        batchId,
        targetId: evaluation.targetId,
        inputHash: evaluation.inputHash,
        basisHash: evaluation.basisHash,
        status: 'in_flight',
        createdAt: now,
      };
      accepted += 1;
    } else if (evaluation.status === 'duplicate') {
      duplicate += 1;
    } else {
      blocked += 1;
    }

    nextLedger.receipts.push(deepClone(receipt));
    results.push(receipt);
  }

  nextLedger.batches[batchId] = {
    batchId,
    confirmCode: options.confirmCode ?? null,
    createdAt: now,
    summary: {
      total: results.length,
      accepted,
      duplicate,
      blocked,
    },
    receiptIds: results.map((r) => r.receiptId),
  };

  return {
    ok: true,
    batchId,
    ledger: nextLedger,
    confirmVerification,
    results,
    summary: {
      total: results.length,
      accepted,
      duplicate,
      blocked,
    },
  };
}

/**
 * 单目标派发便捷封装。
 */
export function dispatchTarget(ledger, request = {}, options = {}) {
  const batch = dispatchBatch(ledger, [request], options);
  const result = batch.results[0] ?? null;
  return {
    ok: batch.ok,
    ledger: batch.ledger,
    result,
    receipt: result,
  };
}

/**
 * 结算生成结果：
 * - 释放对应在途锁；
 * - 若 basis 不一致（提交基准、结果基准或当前基准任意不匹配），强制仅进候选区，绝不覆盖已有 Keep；
 * - 若 basis 一致，按 promoteToKeep（默认 true）晋升为 Keep 或进入候选区。
 */
export function settleGenerationResult(ledger, settlement = {}, options = {}) {
  if (!isPlainObject(settlement)) {
    throw new TypeError('settlement must be an object');
  }
  const nextLedger = createReceiptLedger(ledger);
  const targetId = cleanString(settlement.targetId ?? settlement.id);
  if (!targetId) {
    throw new TypeError('settlement.targetId must be a non-empty string');
  }
  const inputHash = cleanString(settlement.inputHash);
  const outputId = cleanString(settlement.outputId) || `out-${nextLedger.receipts.length + 1}`;
  const status = cleanString(settlement.status ?? 'succeeded').toLowerCase() || 'succeeded';
  const now = settlement.now !== undefined ? settlement.now : (options.now !== undefined ? options.now : null);

  // 查找并释放在途锁
  let inFlightKey = null;
  let inFlightEntry = null;
  if (inputHash) {
    const candidateKey = buildDedupeKey(targetId, inputHash);
    if (nextLedger.inFlight[candidateKey]) {
      inFlightKey = candidateKey;
      inFlightEntry = nextLedger.inFlight[candidateKey];
    }
  }
  if (!inFlightEntry && isNonEmptyString(settlement.receiptId)) {
    const targetReceiptId = settlement.receiptId.trim();
    for (const [k, entry] of Object.entries(nextLedger.inFlight)) {
      if (entry.receiptId === targetReceiptId && entry.targetId === targetId) {
        inFlightKey = k;
        inFlightEntry = entry;
        break;
      }
    }
  }
  if (inFlightKey) {
    delete nextLedger.inFlight[inFlightKey];
  }

  const effectiveInputHash = inputHash || inFlightEntry?.inputHash || '';
  const submittedBasisHash = cleanString(
    settlement.submittedBasisHash ?? settlement.basisHash ?? inFlightEntry?.basisHash
  ) || null;
  const resultBasisHash = cleanString(settlement.resultBasisHash ?? submittedBasisHash) || null;
  const currentBasisHash = cleanString(
    settlement.currentBasisHash ?? options.currentBasisHash
  ) || null;

  const existingKeep = nextLedger.keeps[targetId] ? deepClone(nextLedger.keeps[targetId]) : null;
  const receiptId = nextReceiptId(nextLedger, 'settle', targetId, effectiveInputHash);

  if (status === 'failed' || status === 'cancelled') {
    const reason = status === 'failed' ? 'GENERATION_FAILED' : 'GENERATION_CANCELLED';
    const receipt = {
      receiptId,
      kind: 'settlement',
      targetId,
      inputHash: effectiveInputHash || null,
      outputId,
      status,
      disposition: 'rejected',
      reason,
      promotedToKeep: false,
      preservedExistingKeep: Boolean(existingKeep),
      submittedBasisHash,
      resultBasisHash,
      currentBasisHash,
      error: settlement.error !== undefined ? deepClone(settlement.error) : null,
      settledAt: now,
    };
    nextLedger.receipts.push(deepClone(receipt));
    return {
      ok: true,
      ledger: nextLedger,
      receipt,
      disposition: 'rejected',
      promotedToKeep: false,
      preservedExistingKeep: Boolean(existingKeep),
      reason,
    };
  }

  // 检查 basis 一致性：任何一项不一致都视为失配，禁止抢占 Keep。
  let basisConsistent = true;
  let mismatchReason = null;

  if (submittedBasisHash && currentBasisHash && submittedBasisHash !== currentBasisHash) {
    basisConsistent = false;
    mismatchReason = 'BASIS_MISMATCH';
  } else if (resultBasisHash && submittedBasisHash && resultBasisHash !== submittedBasisHash) {
    basisConsistent = false;
    mismatchReason = 'BASIS_MISMATCH';
  } else if (resultBasisHash && currentBasisHash && resultBasisHash !== currentBasisHash) {
    basisConsistent = false;
    mismatchReason = 'BASIS_MISMATCH';
  } else if (options.requireBasisMatch === true && (!submittedBasisHash || !currentBasisHash)) {
    basisConsistent = false;
    mismatchReason = 'BASIS_UNKNOWN';
  }

  const artifact = settlement.artifact !== undefined ? deepClone(settlement.artifact) : null;
  const promoteRequested = options.promoteToKeep !== undefined
    ? Boolean(options.promoteToKeep)
    : (settlement.promoteToKeep !== undefined ? Boolean(settlement.promoteToKeep) : true);

  let disposition;
  let promotedToKeep = false;
  let reason = null;

  if (!basisConsistent) {
    disposition = 'candidate_only';
    promotedToKeep = false;
    reason = mismatchReason;
    if (!Array.isArray(nextLedger.candidates[targetId])) {
      nextLedger.candidates[targetId] = [];
    }
    nextLedger.candidates[targetId].push({
      receiptId,
      targetId,
      outputId,
      inputHash: effectiveInputHash || null,
      submittedBasisHash,
      resultBasisHash,
      currentBasisHash,
      reason,
      artifact,
      recordedAt: now,
    });
  } else if (promoteRequested) {
    disposition = 'promoted_keep';
    promotedToKeep = true;
    reason = 'BASIS_MATCHED';
    nextLedger.keeps[targetId] = {
      receiptId,
      targetId,
      outputId,
      inputHash: effectiveInputHash || null,
      basisHash: resultBasisHash ?? currentBasisHash ?? submittedBasisHash,
      artifact,
      promotedAt: now,
    };
  } else {
    disposition = 'candidate_only';
    promotedToKeep = false;
    reason = 'MANUAL_KEEP_REQUIRED';
    if (!Array.isArray(nextLedger.candidates[targetId])) {
      nextLedger.candidates[targetId] = [];
    }
    nextLedger.candidates[targetId].push({
      receiptId,
      targetId,
      outputId,
      inputHash: effectiveInputHash || null,
      submittedBasisHash,
      resultBasisHash,
      currentBasisHash,
      reason,
      artifact,
      recordedAt: now,
    });
  }

  const receipt = {
    receiptId,
    kind: 'settlement',
    targetId,
    inputHash: effectiveInputHash || null,
    outputId,
    status: 'succeeded',
    disposition,
    reason,
    promotedToKeep,
    preservedExistingKeep: Boolean(existingKeep) && !promotedToKeep,
    previousKeepOutputId: existingKeep ? existingKeep.outputId : null,
    submittedBasisHash,
    resultBasisHash,
    currentBasisHash,
    settledAt: now,
  };
  nextLedger.receipts.push(deepClone(receipt));

  return {
    ok: true,
    ledger: nextLedger,
    receipt,
    disposition,
    promotedToKeep,
    preservedExistingKeep: receipt.preservedExistingKeep,
    reason,
  };
}

/**
 * 将候选记录晋升为 Keep：默认校验 basisHash 一致性，不一致时拒绝抢占 Keep。
 */
export function promoteCandidateToKeep(ledger, input = {}) {
  if (!isPlainObject(input)) {
    throw new TypeError('promoteCandidateToKeep input must be an object');
  }
  const nextLedger = createReceiptLedger(ledger);
  const targetId = cleanString(input.targetId);
  const outputId = cleanString(input.outputId);
  const currentBasisHash = cleanString(input.currentBasisHash) || null;
  const force = Boolean(input.force);
  const now = input.now !== undefined ? input.now : null;

  const list = Array.isArray(nextLedger.candidates[targetId]) ? nextLedger.candidates[targetId] : [];
  const idx = list.findIndex((item) => item.outputId === outputId);
  if (idx === -1) {
    return {
      ok: false,
      reason: 'CANDIDATE_NOT_FOUND',
      ledger: nextLedger,
      promotedToKeep: false,
    };
  }

  const candidate = list[idx];
  const candidateBasis = candidate.resultBasisHash ?? candidate.submittedBasisHash ?? null;
  if (!force && candidateBasis && currentBasisHash && candidateBasis !== currentBasisHash) {
    return {
      ok: false,
      reason: 'BASIS_MISMATCH',
      ledger: nextLedger,
      promotedToKeep: false,
      candidateBasisHash: candidateBasis,
      currentBasisHash,
    };
  }

  list.splice(idx, 1);
  nextLedger.candidates[targetId] = list;
  nextLedger.keeps[targetId] = {
    receiptId: candidate.receiptId,
    targetId,
    outputId: candidate.outputId,
    inputHash: candidate.inputHash,
    basisHash: candidateBasis ?? currentBasisHash,
    artifact: deepClone(candidate.artifact),
    promotedAt: now,
  };

  return {
    ok: true,
    reason: force ? 'FORCED_PROMOTION' : 'BASIS_MATCHED',
    ledger: nextLedger,
    promotedToKeep: true,
    keep: deepClone(nextLedger.keeps[targetId]),
  };
}

/**
 * 查询某 (targetId, inputHash) 是否仍在途。
 */
export function isInFlight(ledger, targetId, inputHash) {
  if (!isPlainObject(ledger) || !isPlainObject(ledger.inFlight)) return false;
  return Boolean(ledger.inFlight[buildDedupeKey(targetId, inputHash)]);
}

/**
 * 查询指定 targetId 的当前 Keep（深拷贝）。
 */
export function getKeep(ledger, targetId) {
  const id = cleanString(targetId);
  if (!isPlainObject(ledger) || !isPlainObject(ledger.keeps) || !ledger.keeps[id]) {
    return null;
  }
  return deepClone(ledger.keeps[id]);
}

/**
 * 查询指定 targetId 的候选清单（深拷贝）。
 */
export function listCandidates(ledger, targetId) {
  const id = cleanString(targetId);
  if (!isPlainObject(ledger) || !isPlainObject(ledger.candidates) || !Array.isArray(ledger.candidates[id])) {
    return [];
  }
  return deepClone(ledger.candidates[id]);
}

/**
 * 按 receiptId 查询回执记录（深拷贝）。
 */
export function getReceipt(ledger, receiptId) {
  const id = cleanString(receiptId);
  if (!isPlainObject(ledger) || !Array.isArray(ledger.receipts)) return null;
  const found = ledger.receipts.find((r) => r.receiptId === id);
  return found ? deepClone(found) : null;
}
