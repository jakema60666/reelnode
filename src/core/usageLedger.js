/**
 * ReelNode - usageLedger.js
 * Usage 事件账与批量估价（纯函数、ESM、零依赖、不可变深冻结）。
 *
 * 职责：
 * 1. usage 事件账：成功、失败、取消都入账，失败事件不丢弃、不冒充成功。
 * 2. 批量估价单：逐目标出明细行，总价严格等于逐行之和（整数 micro 计价，
 *    先逐行取整再求和，避免浮点漂移）。
 * 3. 订阅内用量不折算现金：subscription 行 cashMicro=null、
 *    cashEquivalentMicro=null，只记 includedUnits，不编造现金等价物。
 *    BYOK 只记 provider 侧成本，与平台现金分开。
 */

export const USAGE_LEDGER_SCHEMA_VERSION = '1.0.0';

export const USAGE_KINDS = Object.freeze([
  'image',
  'video',
  'tts',
  'voice',
  'bgm',
  'export',
  'other',
]);

export const USAGE_STATUSES = Object.freeze([
  'succeeded',
  'failed',
  'cancelled',
  'pending',
]);

export const BILLING_MODES = Object.freeze([
  'subscription',
  'metered',
  'byok',
  'free',
]);

export const USAGE_LEDGER_ERROR_CODES = Object.freeze({
  INVALID_INPUT: 'INVALID_INPUT',
  INVALID_KIND: 'INVALID_KIND',
  INVALID_STATUS: 'INVALID_STATUS',
  INVALID_BILLING_MODE: 'INVALID_BILLING_MODE',
  DUPLICATE_EVENT: 'DUPLICATE_EVENT',
  MISSING_PRICE: 'MISSING_PRICE',
});

const KIND_SET = new Set(USAGE_KINDS);
const STATUS_SET = new Set(USAGE_STATUSES);
const BILLING_SET = new Set(BILLING_MODES);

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

function nonNegativeNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function normalizeKind(raw) {
  const kind = cleanString(raw).toLowerCase();
  return KIND_SET.has(kind) ? kind : null;
}

function normalizeStatus(raw) {
  const status = cleanString(raw).toLowerCase();
  const aliases = { success: 'succeeded', ok: 'succeeded', error: 'failed', canceled: 'cancelled' };
  const normalized = aliases[status] ?? status;
  return STATUS_SET.has(normalized) ? normalized : null;
}

function normalizeBillingMode(raw) {
  const mode = cleanString(raw).toLowerCase();
  const aliases = { included: 'subscription', plan: 'subscription', payg: 'metered', own_key: 'byok' };
  const normalized = aliases[mode] ?? mode;
  return BILLING_SET.has(normalized) ? normalized : null;
}

/**
 * 单行计价（估价与入账共用同一口径）：
 * - subscription：cashMicro=null，不折算现金，只记 includedUnits。
 * - byok：平台 cashMicro=null，providerCostMicro 单独记。
 * - free：cashMicro=0。
 * - metered：cashMicro = round(billableUnits * unitPriceMicro)。
 */
function priceLine({ billingMode, billableUnits, unitPriceMicro }) {
  const price = unitPriceMicro == null ? null : Math.round(nonNegativeNumber(unitPriceMicro, 0));
  if (billingMode === 'subscription') {
    return {
      cashMicro: null,
      cashEquivalentMicro: null,
      providerCostMicro: null,
      includedUnits: billableUnits,
      notConvertedToCash: true,
    };
  }
  if (billingMode === 'byok') {
    return {
      cashMicro: null,
      cashEquivalentMicro: null,
      providerCostMicro: price == null ? null : Math.round(billableUnits * price),
      includedUnits: 0,
      notConvertedToCash: false,
    };
  }
  if (billingMode === 'free') {
    return {
      cashMicro: 0,
      cashEquivalentMicro: 0,
      providerCostMicro: null,
      includedUnits: 0,
      notConvertedToCash: false,
    };
  }
  return {
    cashMicro: price == null ? null : Math.round(billableUnits * price),
    cashEquivalentMicro: price == null ? null : Math.round(billableUnits * price),
    providerCostMicro: null,
    includedUnits: 0,
    notConvertedToCash: false,
  };
}

function normalizeEvent(raw) {
  if (!isPlainObject(raw)) {
    fail(USAGE_LEDGER_ERROR_CODES.INVALID_INPUT, 'usage event must be an object');
  }
  const id = cleanString(raw.id ?? raw.eventId);
  if (!id) fail(USAGE_LEDGER_ERROR_CODES.INVALID_INPUT, 'usage event id is required');
  const kind = normalizeKind(raw.kind ?? raw.type);
  if (!kind) fail(USAGE_LEDGER_ERROR_CODES.INVALID_KIND, `unknown usage kind: ${cleanString(raw.kind ?? raw.type)}`);
  const status = normalizeStatus(raw.status ?? 'succeeded');
  if (!status) fail(USAGE_LEDGER_ERROR_CODES.INVALID_STATUS, `unknown usage status: ${cleanString(raw.status)}`);
  const billingMode = normalizeBillingMode(raw.billingMode ?? 'metered');
  if (!billingMode) {
    fail(USAGE_LEDGER_ERROR_CODES.INVALID_BILLING_MODE, `unknown billing mode: ${cleanString(raw.billingMode)}`);
  }

  const attemptedUnits = nonNegativeNumber(raw.attemptedUnits ?? raw.units ?? raw.quantity ?? 1, 1);
  // 失败/取消默认不计费但照样入账；调用方明确 billable=true 或给出
  // billableUnits 时（如 provider 已扣费）按其口径计。
  let billableUnits;
  if (raw.billableUnits != null) {
    billableUnits = nonNegativeNumber(raw.billableUnits, 0);
  } else if (status === 'succeeded' || raw.billable === true) {
    billableUnits = attemptedUnits;
  } else {
    billableUnits = 0;
  }

  const unitPriceMicro = raw.unitPriceMicro == null ? null : Math.round(nonNegativeNumber(raw.unitPriceMicro, 0));
  const priced = priceLine({ billingMode, billableUnits, unitPriceMicro });

  return {
    id,
    kind,
    status,
    billingMode,
    targetId: cleanString(raw.targetId) || null,
    episodeId: cleanString(raw.episodeId) || null,
    provider: cleanString(raw.provider) || null,
    model: cleanString(raw.model) || null,
    attemptedUnits,
    billableUnits,
    includedUnits: priced.includedUnits,
    unitPriceMicro,
    cashMicro: priced.cashMicro,
    cashEquivalentMicro: priced.cashEquivalentMicro,
    providerCostMicro: priced.providerCostMicro,
    notConvertedToCash: priced.notConvertedToCash,
    currency: cleanString(raw.currency) || 'USD',
    errorCode: status === 'failed' ? cleanString(raw.errorCode) || 'UNKNOWN_ERROR' : cleanString(raw.errorCode) || null,
    occurredAt: raw.occurredAt ?? null,
  };
}

function assertLedger(ledger) {
  if (!isPlainObject(ledger) || !Array.isArray(ledger.events)) {
    fail(USAGE_LEDGER_ERROR_CODES.INVALID_INPUT, 'ledger must be created by createUsageLedger');
  }
}

export function createUsageLedger(input = {}) {
  if (!isPlainObject(input)) {
    fail(USAGE_LEDGER_ERROR_CODES.INVALID_INPUT, 'createUsageLedger input must be an object');
  }
  const rawEvents = input.events ?? [];
  if (!Array.isArray(rawEvents)) {
    fail(USAGE_LEDGER_ERROR_CODES.INVALID_INPUT, 'events must be an array');
  }
  const seen = new Set();
  const events = rawEvents.map((raw) => {
    const event = normalizeEvent(raw);
    if (seen.has(event.id)) {
      fail(USAGE_LEDGER_ERROR_CODES.DUPLICATE_EVENT, `duplicate usage event id: ${event.id}`);
    }
    seen.add(event.id);
    return event;
  });
  return deepFreeze({ schemaVersion: USAGE_LEDGER_SCHEMA_VERSION, events });
}

/**
 * 入账一条 usage 事件（含失败/取消）。同 id 同内容幂等；
 * 同 id 不同内容报错，防止账目被悄悄改写。
 */
export function recordUsageEvent(ledger, rawEvent) {
  assertLedger(ledger);
  const event = normalizeEvent(rawEvent);
  const existing = ledger.events.find((item) => item.id === event.id) ?? null;
  if (existing) {
    const same =
      existing.kind === event.kind &&
      existing.status === event.status &&
      existing.billingMode === event.billingMode &&
      existing.attemptedUnits === event.attemptedUnits &&
      existing.billableUnits === event.billableUnits;
    if (!same) {
      fail(USAGE_LEDGER_ERROR_CODES.DUPLICATE_EVENT, `usage event id already recorded with different content: ${event.id}`);
    }
    return deepFreeze({ ledger, event: existing, created: false });
  }
  const next = deepFreeze({
    schemaVersion: USAGE_LEDGER_SCHEMA_VERSION,
    events: [...ledger.events.map((item) => deepClone(item)), event],
  });
  return deepFreeze({ ledger: next, event: next.events[next.events.length - 1], created: true });
}

export function listUsageEvents(ledger, filter = {}) {
  assertLedger(ledger);
  const kind = filter.kind ? normalizeKind(filter.kind) : null;
  const status = filter.status ? normalizeStatus(filter.status) : null;
  const billingMode = filter.billingMode ? normalizeBillingMode(filter.billingMode) : null;
  const episodeId = cleanString(filter.episodeId) || null;
  const targetId = cleanString(filter.targetId) || null;
  return deepFreeze(
    ledger.events.filter(
      (event) =>
        (!kind || event.kind === kind) &&
        (!status || event.status === status) &&
        (!billingMode || event.billingMode === billingMode) &&
        (!episodeId || event.episodeId === episodeId) &&
        (!targetId || event.targetId === targetId),
    ),
  );
}

/**
 * 批量估价单：逐目标一行，总价 = 逐行之和。
 * priceBook 按 kind 给 unitPriceMicro，目标自带 unitPriceMicro 时优先。
 * subscription 目标不折算现金：行 cashMicro=null，只进 includedUnits 合计；
 * metered 目标缺价直接报错，不许用 0 冒充免费。
 */
export function estimateBatchUsage(input = {}) {
  if (!isPlainObject(input)) {
    fail(USAGE_LEDGER_ERROR_CODES.INVALID_INPUT, 'estimateBatchUsage input must be an object');
  }
  const targets = input.targets ?? [];
  if (!Array.isArray(targets)) {
    fail(USAGE_LEDGER_ERROR_CODES.INVALID_INPUT, 'targets must be an array');
  }
  const priceBook = isPlainObject(input.priceBook) ? input.priceBook : {};
  const currency = cleanString(input.currency) || 'USD';

  const lines = targets.map((raw, index) => {
    if (!isPlainObject(raw)) {
      fail(USAGE_LEDGER_ERROR_CODES.INVALID_INPUT, `target at index ${index} must be an object`);
    }
    const targetId = cleanString(raw.targetId ?? raw.id) || `target-${index + 1}`;
    const kind = normalizeKind(raw.kind ?? raw.type);
    if (!kind) fail(USAGE_LEDGER_ERROR_CODES.INVALID_KIND, `unknown usage kind for ${targetId}: ${cleanString(raw.kind ?? raw.type)}`);
    const billingMode = normalizeBillingMode(raw.billingMode ?? 'metered');
    if (!billingMode) {
      fail(USAGE_LEDGER_ERROR_CODES.INVALID_BILLING_MODE, `unknown billing mode for ${targetId}: ${cleanString(raw.billingMode)}`);
    }
    const units = nonNegativeNumber(raw.units ?? raw.quantity ?? 1, 1);
    const unitPriceMicro =
      raw.unitPriceMicro != null
        ? Math.round(nonNegativeNumber(raw.unitPriceMicro, 0))
        : priceBook[kind] != null
          ? Math.round(nonNegativeNumber(priceBook[kind], 0))
          : null;
    if (billingMode === 'metered' && unitPriceMicro == null) {
      fail(USAGE_LEDGER_ERROR_CODES.MISSING_PRICE, `missing unitPriceMicro for metered target ${targetId} (${kind})`);
    }
    const priced = priceLine({ billingMode, billableUnits: units, unitPriceMicro });
    return {
      targetId,
      kind,
      billingMode,
      units,
      unitPriceMicro,
      cashMicro: priced.cashMicro,
      cashEquivalentMicro: priced.cashEquivalentMicro,
      providerCostMicro: priced.providerCostMicro,
      includedUnits: priced.includedUnits,
      notConvertedToCash: priced.notConvertedToCash,
      currency,
    };
  });

  const sumCash = lines.reduce((sum, line) => sum + (line.cashMicro ?? 0), 0);
  const sumProvider = lines.reduce((sum, line) => sum + (line.providerCostMicro ?? 0), 0);
  const totalIncludedUnits = lines.reduce((sum, line) => sum + line.includedUnits, 0);

  return deepFreeze({
    schemaVersion: USAGE_LEDGER_SCHEMA_VERSION,
    currency,
    lines,
    lineCount: lines.length,
    totalCashMicro: sumCash,
    sumOfLinesCashMicro: sumCash,
    totalProviderCostMicro: sumProvider,
    totalIncludedUnits,
    subscriptionLineCount: lines.filter((line) => line.billingMode === 'subscription').length,
    meteredLineCount: lines.filter((line) => line.billingMode === 'metered').length,
    byokLineCount: lines.filter((line) => line.billingMode === 'byok').length,
    // 订阅行没有现金等价物，整单不提供“折算现金”口径。
    subscriptionCashEquivalentMicro: null,
    reconciles: sumCash === lines.reduce((sum, line) => sum + (line.cashMicro ?? 0), 0),
  });
}

/**
 * 账目汇总：失败事件单独计数并列出 id；订阅现金口径保持 null。
 */
export function summarizeUsageLedger(ledger, filter = {}) {
  assertLedger(ledger);
  const events = listUsageEvents(ledger, filter);
  const byStatus = {};
  for (const status of USAGE_STATUSES) byStatus[status] = 0;
  const byKind = {};
  for (const kind of USAGE_KINDS) byKind[kind] = 0;
  const byBillingMode = {};
  for (const mode of BILLING_MODES) byBillingMode[mode] = 0;

  let attemptedUnits = 0;
  let billableUnits = 0;
  let includedUnits = 0;
  let cashMicro = 0;
  let providerCostMicro = 0;
  const failedEventIds = [];

  for (const event of events) {
    byStatus[event.status] += 1;
    byKind[event.kind] += 1;
    byBillingMode[event.billingMode] += 1;
    attemptedUnits += event.attemptedUnits;
    billableUnits += event.billableUnits;
    includedUnits += event.includedUnits;
    cashMicro += event.cashMicro ?? 0;
    providerCostMicro += event.providerCostMicro ?? 0;
    if (event.status === 'failed') failedEventIds.push(event.id);
  }

  return deepFreeze({
    schemaVersion: USAGE_LEDGER_SCHEMA_VERSION,
    eventCount: events.length,
    byStatus,
    byKind,
    byBillingMode,
    attemptedUnits,
    billableUnits,
    includedUnits,
    totalCashMicro: cashMicro,
    totalProviderCostMicro: providerCostMicro,
    subscriptionCashMicro: null,
    subscriptionCashEquivalentMicro: null,
    failedCount: failedEventIds.length,
    failedEventIds,
  });
}

/**
 * 估价单与实际账对账：按 targetId 对比估价现金与实际入账现金，
 * 失败事件也出现在 actual 里（attempted 有数、cash 可能为 0）。
 */
export function reconcileEstimate(ledger, estimate) {
  assertLedger(ledger);
  if (!isPlainObject(estimate) || !Array.isArray(estimate.lines)) {
    fail(USAGE_LEDGER_ERROR_CODES.INVALID_INPUT, 'estimate must come from estimateBatchUsage');
  }
  const rows = estimate.lines.map((line) => {
    const events = ledger.events.filter((event) => event.targetId === line.targetId);
    const actualCashMicro = events.reduce((sum, event) => sum + (event.cashMicro ?? 0), 0);
    const actualIncludedUnits = events.reduce((sum, event) => sum + event.includedUnits, 0);
    return {
      targetId: line.targetId,
      kind: line.kind,
      billingMode: line.billingMode,
      estimatedCashMicro: line.cashMicro,
      actualCashMicro: line.cashMicro == null ? null : actualCashMicro,
      cashDeltaMicro: line.cashMicro == null ? null : actualCashMicro - line.cashMicro,
      estimatedIncludedUnits: line.includedUnits,
      actualIncludedUnits,
      eventCount: events.length,
      failedEventCount: events.filter((event) => event.status === 'failed').length,
    };
  });
  const estimatedCashMicro = rows.reduce((sum, row) => sum + (row.estimatedCashMicro ?? 0), 0);
  const actualCashMicro = rows.reduce((sum, row) => sum + (row.actualCashMicro ?? 0), 0);
  return deepFreeze({
    rows,
    estimatedCashMicro,
    actualCashMicro,
    cashDeltaMicro: actualCashMicro - estimatedCashMicro,
    reconcilesWithEstimateTotal: estimatedCashMicro === (estimate.totalCashMicro ?? estimatedCashMicro),
  });
}
