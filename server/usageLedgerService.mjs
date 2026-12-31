/**
 * ReelNode - usageLedgerService.mjs
 * 服务端 usage 账本持久化服务（JSONL + 串行写入队列 + 坏行跳过与计数）。
 *
 * 复用 src/core/usageLedger.js 的纯函数口径：
 * - 成功、失败、取消全部入账，失败事件不丢弃、不冒充成功。
 * - subscription 行不折算现金（cashMicro=null / cashEquivalentMicro=null，只记 includedUnits）。
 * - byok 行平台 cashMicro=null，providerCostMicro 单独计。
 * - metered 行按整数 micro 计价。
 *
 * 导出：
 *   createUsageLedgerService({ dataDir, priceBook?, currency?, onCorruptLine? })
 *     -> { record(event), list({ projectId, kind, status, limit }), summary({ projectId }), estimateBatch(targets) }
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  USAGE_LEDGER_SCHEMA_VERSION,
  USAGE_LEDGER_ERROR_CODES,
  createUsageLedger,
  recordUsageEvent,
  listUsageEvents,
  summarizeUsageLedger,
  estimateBatchUsage,
} from '../src/core/usageLedger.js';

export const USAGE_LEDGER_FILENAME = 'usage-ledger.jsonl';
const MAX_CORRUPT_SAMPLES = 20;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanString(value) {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

function normalizeLimit(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.floor(n);
}

function stripServiceMeta(row) {
  const { projectId: _projectId, recordedAt: _recordedAt, ...coreEvent } = row;
  return coreEvent;
}

function isSameCoreEvent(a, b) {
  return (
    a.kind === b.kind &&
    a.status === b.status &&
    a.billingMode === b.billingMode &&
    a.attemptedUnits === b.attemptedUnits &&
    a.billableUnits === b.billableUnits
  );
}

/**
 * 创建基于 JSONL 的服务端 usage 账本服务。
 * @param {object} options
 * @param {string} options.dataDir 账本所在数据目录（文件为 <dataDir>/usage-ledger.jsonl）
 * @param {Record<string, number>} [options.priceBook] 可选默认单价表（按 kind 给 unitPriceMicro）
 * @param {string} [options.currency] 默认币种（默认 'USD'）
 * @param {(info: { lineNumber: number, reason: string, raw: string, filePath: string }) => void} [options.onCorruptLine] 坏行回调
 */
export function createUsageLedgerService(options = {}) {
  if (!isPlainObject(options)) {
    const err = new TypeError('createUsageLedgerService options must be an object');
    err.code = USAGE_LEDGER_ERROR_CODES.INVALID_INPUT;
    throw err;
  }
  const rawDataDir = cleanString(options.dataDir);
  if (!rawDataDir) {
    const err = new TypeError('dataDir is required');
    err.code = USAGE_LEDGER_ERROR_CODES.INVALID_INPUT;
    throw err;
  }

  const resolvedDataDir = path.resolve(rawDataDir);
  const filePath = path.join(resolvedDataDir, USAGE_LEDGER_FILENAME);
  const defaultPriceBook = isPlainObject(options.priceBook) ? { ...options.priceBook } : {};
  const defaultCurrency = cleanString(options.currency) || 'USD';
  const onCorruptLine = typeof options.onCorruptLine === 'function' ? options.onCorruptLine : null;

  // 串行队列：保证并发 record() append 顺序一致、不交错、不丢失。
  let queue = Promise.resolve();
  function enqueue(task) {
    const run = queue.then(task, task);
    queue = run.then(() => undefined, () => undefined);
    return run;
  }

  // 内存快照与磁盘 stat 签名，避免无变化时重复全量解析，同时能捕获外部追加/坏行。
  let loaded = false;
  let lastStatSig = null;
  let ledger = createUsageLedger({ events: [] });
  let rowsById = new Map();
  let rows = [];
  let corruptLines = 0;
  let corruptSamples = [];

  function recordCorrupt(lineNumber, reason, rawLine) {
    corruptLines += 1;
    const sample = {
      lineNumber,
      reason,
      preview: rawLine.length > 160 ? `${rawLine.slice(0, 160)}...` : rawLine,
    };
    if (corruptSamples.length < MAX_CORRUPT_SAMPLES) {
      corruptSamples.push(sample);
    }
    if (onCorruptLine) {
      onCorruptLine({ lineNumber, reason, raw: rawLine, filePath });
    }
  }

  function warnCorruptSummary(count) {
    if (count > 0 && !onCorruptLine) {
      console.warn(
        `[usageLedgerService] skipped ${count} corrupt line(s) in ${filePath}`
      );
    }
  }

  function resetState() {
    ledger = createUsageLedger({ events: [] });
    rowsById = new Map();
    rows = [];
    corruptLines = 0;
    corruptSamples = [];
  }

  function statSignature(stat) {
    if (!stat) return 'missing';
    return `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
  }

  async function statFileOrNull() {
    try {
      return await fsp.stat(filePath);
    } catch (err) {
      if (err && err.code === 'ENOENT') return null;
      throw err;
    }
  }

  async function syncFromDisk() {
    const stat = await statFileOrNull();
    const sig = statSignature(stat);
    if (loaded && sig === lastStatSig) return;

    resetState();
    if (!stat) {
      loaded = true;
      lastStatSig = sig;
      return;
    }

    const content = await fsp.readFile(filePath, 'utf-8');
    const lines = content.split(/\r?\n/);
    const seenIds = new Set();
    const validEvents = [];

    for (let i = 0; i < lines.length; i += 1) {
      const rawLine = lines[i];
      if (!rawLine || !rawLine.trim()) continue;
      const lineNumber = i + 1;

      let parsed;
      try {
        parsed = JSON.parse(rawLine);
      } catch (err) {
        recordCorrupt(lineNumber, `invalid JSON: ${err.message}`, rawLine);
        continue;
      }

      if (!isPlainObject(parsed)) {
        recordCorrupt(lineNumber, 'JSONL line must be a JSON object', rawLine);
        continue;
      }

      const projectId = cleanString(parsed.projectId) || null;
      const recordedAt = cleanString(parsed.recordedAt) || null;

      let normalized;
      try {
        const res = recordUsageEvent(createUsageLedger({ events: [] }), stripServiceMeta(parsed));
        normalized = res.event;
      } catch (err) {
        recordCorrupt(lineNumber, err.message || String(err), rawLine);
        continue;
      }

      if (seenIds.has(normalized.id)) {
        const prev = rowsById.get(normalized.id);
        if (prev && isSameCoreEvent(prev, normalized)) {
          // 幂等重放行直接去重，不算坏行。
          continue;
        }
        recordCorrupt(lineNumber, `conflicting duplicate event id: ${normalized.id}`, rawLine);
        continue;
      }

      seenIds.add(normalized.id);
      validEvents.push(normalized);
      const row = Object.freeze({ ...normalized, projectId, recordedAt });
      rowsById.set(normalized.id, row);
      rows.push(row);
    }

    ledger = createUsageLedger({ events: validEvents });
    loaded = true;
    lastStatSig = sig;
    warnCorruptSummary(corruptLines);
  }

  function buildCandidateEvent(rawEvent) {
    if (!isPlainObject(rawEvent)) {
      const err = new TypeError('usage event must be an object');
      err.code = USAGE_LEDGER_ERROR_CODES.INVALID_INPUT;
      throw err;
    }
    const existingId = cleanString(rawEvent.id ?? rawEvent.eventId);
    const id = existingId || `ev_${crypto.randomUUID()}`;
    const occurredAt = rawEvent.occurredAt ?? new Date().toISOString();
    const projectId = cleanString(rawEvent.projectId) || null;
    return {
      projectId,
      coreInput: {
        ...rawEvent,
        id,
        occurredAt,
      },
    };
  }

  function filterRows({ projectId, kind, status } = {}) {
    const targetProjectId = cleanString(projectId) || null;
    const baseFiltered = listUsageEvents(ledger, {
      kind: kind || undefined,
      status: status || undefined,
    });
    const allowedIds = new Set(baseFiltered.map((e) => e.id));
    return rows.filter((row) => {
      if (!allowedIds.has(row.id)) return false;
      if (targetProjectId && row.projectId !== targetProjectId) return false;
      return true;
    });
  }

  async function record(rawEvent) {
    return enqueue(async () => {
      await syncFromDisk();
      const { projectId, coreInput } = buildCandidateEvent(rawEvent);
      // 先通过 core 做完整校验、计价、幂等与冲突检查。
      const result = recordUsageEvent(ledger, coreInput);
      if (!result.created) {
        const existingRow = rowsById.get(result.event.id) || Object.freeze({
          ...result.event,
          projectId,
          recordedAt: null,
        });
        return {
          ok: true,
          created: false,
          event: existingRow,
          corruptLines,
        };
      }

      const recordedAt = new Date().toISOString();
      const storedRow = Object.freeze({
        ...result.event,
        projectId,
        recordedAt,
      });
      const line = `${JSON.stringify(storedRow)}\n`;
      const prevSize = lastStatSig && lastStatSig !== 'missing'
        ? Number(String(lastStatSig).split(':')[1])
        : 0;

      fs.mkdirSync(resolvedDataDir, { recursive: true });
      const handle = await fsp.open(filePath, 'a', 0o600);
      try {
        await handle.write(line, null, 'utf-8');
        const nextStat = await handle.stat();
        const byteLen = Buffer.byteLength(line, 'utf-8');
        if (nextStat.size === prevSize + byteLen) {
          lastStatSig = statSignature(nextStat);
        } else {
          // 外部并发写入导致文件大小超出预期，下次读取时强制重同步。
          lastStatSig = null;
        }
      } finally {
        await handle.close();
      }

      ledger = result.ledger;
      rowsById.set(storedRow.id, storedRow);
      rows.push(storedRow);

      return {
        ok: true,
        created: true,
        event: storedRow,
        corruptLines,
      };
    });
  }

  async function list(filter = {}) {
    return enqueue(async () => {
      await syncFromDisk();
      const safeFilter = isPlainObject(filter) ? filter : {};
      const matched = filterRows({
        projectId: safeFilter.projectId,
        kind: safeFilter.kind,
        status: safeFilter.status,
      });
      const limit = normalizeLimit(safeFilter.limit);
      const events = limit !== null && matched.length > limit
        ? matched.slice(-limit)
        : matched.slice();

      return {
        ok: true,
        schemaVersion: USAGE_LEDGER_SCHEMA_VERSION,
        events,
        total: matched.length,
        count: events.length,
        corruptLines,
        corruptSamples: corruptSamples.slice(),
      };
    });
  }

  async function summary(filter = {}) {
    return enqueue(async () => {
      await syncFromDisk();
      const safeFilter = isPlainObject(filter) ? filter : {};
      const targetProjectId = cleanString(safeFilter.projectId) || null;
      const matched = filterRows({
        projectId: targetProjectId,
        kind: safeFilter.kind,
        status: safeFilter.status,
      });
      const subLedger = createUsageLedger({
        events: matched.map((row) => stripServiceMeta(row)),
      });
      const coreSummary = summarizeUsageLedger(subLedger);

      return {
        ok: true,
        ...coreSummary,
        projectId: targetProjectId,
        corruptLines,
        corruptSamples: corruptSamples.slice(),
      };
    });
  }

  function estimateBatch(targetsOrInput, estimateOptions = {}) {
    if (Array.isArray(targetsOrInput)) {
      return estimateBatchUsage({
        targets: targetsOrInput,
        priceBook: isPlainObject(estimateOptions.priceBook) ? estimateOptions.priceBook : defaultPriceBook,
        currency: cleanString(estimateOptions.currency) || defaultCurrency,
      });
    }
    if (isPlainObject(targetsOrInput)) {
      return estimateBatchUsage({
        ...targetsOrInput,
        priceBook: isPlainObject(targetsOrInput.priceBook) ? targetsOrInput.priceBook : defaultPriceBook,
        currency: cleanString(targetsOrInput.currency) || defaultCurrency,
      });
    }
    return estimateBatchUsage(targetsOrInput);
  }

  return {
    record,
    list,
    summary,
    estimateBatch,
  };
}
