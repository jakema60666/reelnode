/**
 * Web Subscription Bridge Watch Folder 引擎
 * 支持无 API Key 的 Gemini 网页（Nano Banana 3 / Veo）与 Google Flow（Omni / Veo）交接与自动收片入轨。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { assertSafeSegment } from './securityR2.mjs';
import { resolveWebBridgeProvider } from './videoRegistry.mjs';
import {
  createReceiptLedger,
  computeInputHash,
  dispatchTarget,
  settleGenerationResult,
  verifyBatchConfirmCode,
} from '../src/core/generationReceipts.js';
import {
  ANTI_SPLIT_NEGATIVE_PROMPT,
  validatePromptContracts,
  isGridSheetContext,
  sanitizeFramePrompt,
} from '../src/core/imagePromptLock.js';
import {
  compileVideoPrompt,
} from '../src/core/protocolPromptCompiler.js';
import {
  generateLongDualPrompts,
  buildImagePromptWithLocks,
} from '../src/core/segmentPrompt.js';
import {
  validateReferenceOrderSlots,
  hasRealReferenceBinding,
} from '../src/core/tailFrameRelay.js';
import {
  triageReworkFailure,
  classifyReworkIssueLayer,
} from '../src/core/reviewRework.js';
import {
  resolveStoryboardMode,
  compileStoryboardSheet,
  compileSketchStoryboard,
  renderSketchStoryboardSvg,
  hasStoryboardSheetBinding,
  buildStoryboardDispatchBinding,
} from '../src/core/storyboardSheet.js';
import {
  normalizeStyleReference,
  compileStyleReferenceDeclaration,
} from '../src/core/styleReference.js';
import {
  resolveScriptMode,
  compileLongVideoPrompt,
  validateAtMentionBindings,
} from '../src/core/scriptMode.js';
import {
  resolveDispatchStylePack,
  injectStyleIntoPrompt,
  validateStylePackRanges,
  checkShotLightingAgainstPack,
  annotateStyleStaleness,
} from '../src/core/stylePacksAndViews.js';
import { loadStylePacksState } from './stylePacks.mjs';
import { normalizeBlockingTable, compileBlockingDeclaration, blockingMapReference, validateBlocking } from '../src/core/blockingStage.js';
import { annotateArtifactStaleness } from '../src/core/stalePropagation.js';
import {
  normalizePrevisPlan, framingReference, previsVideoReference,
  compileCompositionDeclaration, compilePrevisDeclaration,
} from '../src/core/previsStage.js';
import { validateVoiceDispatchInputs } from './voicePipeline.mjs';

function loadStyleStateSafe(dataDir, projectId) {
  try {
    return loadStylePacksState(dataDir, projectId);
  } catch {
    return null;
  }
}

export const ALLOWED_INBOX_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.mp4', '.mov', '.webm', '.wav',
]);

/**
 * 凭据与敏感 query 脱敏工具（用于错误响应、持久化摘要与按任务日志）。
 */
export function maskSecrets(input) {
  if (input === null || input === undefined) return '';
  let s = typeof input === 'string' ? input : String(input);
  s = s.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]');
  s = s.replace(/(Authorization\s*[:=]\s*)(?:Basic|Bearer|Token)?\s*[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]');
  s = s.replace(/("(?:api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|token|secret|password|passwd|cookie|authorization|session[-_]?id)"\s*:\s*")([^"]*)(")/gi, '$1[REDACTED]$3');
  s = s.replace(/([?&;#\s]|^)(api[-_]?key|apikey|access[-_]?token|refresh[-_]?token|id[-_]?token|token|key|secret|password|passwd|cookie|session[-_]?id|signature|sig|x-amz-signature|x-amz-credential|x-goog-signature)=([^&\s"'`,;)}\]]+)/gi, '$1$2=[REDACTED]');
  s = s.replace(/\b(sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{10,}|ghp_[A-Za-z0-9]{10,}|xox[bp]-[A-Za-z0-9-]{8,})\b/g, '[REDACTED]');
  s = s.replace(/(https?:\/\/)[^/@\s:]+:[^/@\s]+@/gi, '$1[REDACTED]@');
  return s;
}

export function sanitizeLogUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const parsed = new URL(s);
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return maskSecrets(s.split(/[?#]/)[0]);
  }
}

export function mediaErrorMessage(err) {
  if (!err) return 'Unknown error';
  if (typeof err === 'string') return maskSecrets(err);
  const candidates = [
    err?.response?.data?.error?.message,
    err?.response?.data?.message,
    err?.data?.error?.message,
    err?.data?.message,
    err?.cause?.message,
    err?.error?.message,
    typeof err?.error === 'string' ? err.error : null,
    err?.message,
  ].filter((v) => typeof v === 'string' && v.trim());
  if (candidates.length > 0) return maskSecrets(candidates[0]);
  try {
    return maskSecrets(JSON.stringify(err));
  } catch {
    return maskSecrets(String(err));
  }
}

function backupCorruptJsonFile(filePath) {
  const backupPath = `${filePath}.corrupt`;
  try {
    fs.copyFileSync(filePath, backupPath);
  } catch {
    // if copy fails, keep error explicit anyway
  }
  return backupPath;
}

function safeFileSha256(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function atomicWriteJson(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

function getReceiptsPath(dataDir, projectId) {
  const projCheck = assertSafeSegment(projectId, 'projectId');
  if (!projCheck.ok) return projCheck;
  return {
    ok: true,
    projectId: projCheck.value,
    filePath: path.resolve(dataDir, 'projects', projCheck.value, 'receipts.json'),
  };
}

export function loadReceiptsLedger(dataDir, projectId) {
  const loc = getReceiptsPath(dataDir, projectId);
  if (!loc.ok) return loc;
  if (!fs.existsSync(loc.filePath)) {
    return { ok: true, projectId: loc.projectId, filePath: loc.filePath, ledger: createReceiptLedger() };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(loc.filePath, 'utf-8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new SyntaxError('receipts ledger root must be a JSON object');
    }
    return { ok: true, projectId: loc.projectId, filePath: loc.filePath, ledger: createReceiptLedger(raw) };
  } catch (err) {
    const backupPath = backupCorruptJsonFile(loc.filePath);
    return {
      ok: false,
      status: 500,
      error: 'CORRUPT_JSON',
      code: 'CORRUPT_JSON',
      projectId: loc.projectId,
      filePath: loc.filePath,
      backupPath,
      message: `receipts.json 损坏，已备份至 ${path.basename(backupPath)} 且未清空原文件：${mediaErrorMessage(err)}`,
    };
  }
}

function saveReceiptsLedger(dataDir, projectId, ledger) {
  const loc = getReceiptsPath(dataDir, projectId);
  if (!loc.ok) return loc;
  atomicWriteJson(loc.filePath, createReceiptLedger(ledger));
  return { ok: true, projectId: loc.projectId, filePath: loc.filePath };
}

function getReceiptsLockPath(dataDir, projectId) {
  const projCheck = assertSafeSegment(projectId, 'projectId');
  if (!projCheck.ok) return projCheck;
  return {
    ok: true,
    projectId: projCheck.value,
    lockPath: path.resolve(dataDir, 'locks', `${projCheck.value}.receipts.lock`),
  };
}

import { AsyncLocalStorage } from 'node:async_hooks';

const _receiptsMutexChains = new Map();
const _heldReceiptsLocks = new AsyncLocalStorage();

function getHeldLockSet() {
  return _heldReceiptsLocks.getStore() || null;
}

function tryAcquireFileLockOnce(lockPath, staleMs = 10000) {
  ensureDir(path.dirname(lockPath));
  try {
    const fd = fs.openSync(lockPath, 'wx');
    try {
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, ts: Date.now() }));
    } finally {
      fs.closeSync(fd);
    }
    return true;
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    try {
      const stat = fs.statSync(lockPath);
      if (Date.now() - stat.mtimeMs > staleMs) {
        fs.unlinkSync(lockPath);
        const fd = fs.openSync(lockPath, 'wx');
        try {
          fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, ts: Date.now() }));
        } finally {
          fs.closeSync(fd);
        }
        return true;
      }
    } catch {
      // released or reclaimed concurrently
    }
    return false;
  }
}

function releaseFileLock(lockPath) {
  try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
}

/**
 * 异步 Promise 队列互斥锁 + 非阻塞异步文件锁（零 Atomics.wait，行为等价不死锁）。
 */
export async function withReceiptsLockAsync(dataDir, projectId, fn, timeoutMs = 5000, staleMs = 10000) {
  const loc = getReceiptsLockPath(dataDir, projectId);
  if (!loc.ok) return loc;
  const key = loc.lockPath;
  const prev = _receiptsMutexChains.get(key) || Promise.resolve();
  let releaseMutex;
  const next = new Promise((resolve) => { releaseMutex = resolve; });
  const chained = prev.then(() => next);
  _receiptsMutexChains.set(key, chained);

  await prev;
  let acquired = false;
  try {
    const deadline = Date.now() + Math.max(100, Number(timeoutMs) || 5000);
    let delayMs = 10;
    while (!acquired) {
      acquired = tryAcquireFileLockOnce(loc.lockPath, staleMs);
      if (acquired) break;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        return { ok: false, status: 503, error: `RECEIPTS_LOCK_TIMEOUT:${loc.projectId}` };
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(remaining, delayMs)));
      delayMs = Math.min(80, delayMs * 2);
    }
    const held = new Set(getHeldLockSet() || []);
    held.add(key);
    return await _heldReceiptsLocks.run(held, () => fn());
  } finally {
    if (acquired) releaseFileLock(loc.lockPath);
    releaseMutex();
    if (_receiptsMutexChains.get(key) === chained) {
      _receiptsMutexChains.delete(key);
    }
  }
}

/**
 * 同步兼容非阻塞文件锁（已移除 Atomics.wait 同步自旋）。
 */
function withReceiptsLockSync(dataDir, projectId, fn, staleMs = 10000) {
  const loc = getReceiptsLockPath(dataDir, projectId);
  if (!loc.ok) return loc;
  const held = getHeldLockSet();
  if (held && held.has(loc.lockPath)) {
    return fn();
  }
  if (!tryAcquireFileLockOnce(loc.lockPath, staleMs)) {
    return { ok: false, status: 503, error: `RECEIPTS_LOCK_BUSY:${loc.projectId}` };
  }
  try {
    return fn();
  } finally {
    releaseFileLock(loc.lockPath);
  }
}

export function getBridgeReceipts(dataDir, projectId, options = {}) {
  const loaded = loadReceiptsLedger(dataDir, projectId);
  if (!loaded.ok) return loaded;
  const filterJobId = options && options.jobId ? String(options.jobId).trim() : '';
  if (filterJobId) {
    const inspected = inspectBridgeJob(dataDir, projectId, filterJobId);
    if (!inspected.ok) return inspected;
    return {
      ok: true,
      projectId: loaded.projectId,
      path: loaded.filePath,
      jobId: filterJobId,
      inFlightCount: Object.keys(loaded.ledger.inFlight || {}).length,
      receiptCount: (loaded.ledger.receipts || []).length,
      inspection: inspected,
      receipts: inspected.receipts,
      inFlight: inspected.inFlightEntry ? [inspected.inFlightEntry] : [],
      ledger: loaded.ledger,
    };
  }
  return {
    ok: true,
    projectId: loaded.projectId,
    path: loaded.filePath,
    inFlightCount: Object.keys(loaded.ledger.inFlight || {}).length,
    receiptCount: (loaded.ledger.receipts || []).length,
    receipts: Array.isArray(loaded.ledger.receipts) ? loaded.ledger.receipts : [],
    inFlight: Object.values(loaded.ledger.inFlight || {}),
    ledger: loaded.ledger,
  };
}

function findOutboxJobByReceiptId(outboxDir, receiptId) {
  if (!receiptId || !fs.existsSync(outboxDir)) return null;
  for (const name of fs.readdirSync(outboxDir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const filePath = path.join(outboxDir, name);
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      if (raw && (raw.receiptId === receiptId || raw.settlementReceiptId === receiptId)) return raw;
    } catch {
      // skip corrupt job file
    }
  }
  return null;
}

function findOutboxJobById(outboxDir, jobId) {
  const jobCheck = assertSafeSegment(jobId, 'jobId');
  if (!jobCheck.ok || !fs.existsSync(outboxDir)) return null;
  const jobFile = path.join(outboxDir, `${jobCheck.value}.json`);
  if (!fs.existsSync(jobFile)) return null;
  try {
    return JSON.parse(fs.readFileSync(jobFile, 'utf-8'));
  } catch {
    return null;
  }
}

function findInboxFilesByJobId(inboxDir, jobId) {
  if (!jobId || !fs.existsSync(inboxDir)) return [];
  const escaped = String(jobId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^[A-Za-z0-9_-]+__${escaped}\\.[A-Za-z0-9]+$`);
  return fs.readdirSync(inboxDir).filter((f) => ALLOWED_INBOX_EXTS.has(path.extname(f).toLowerCase()) && re.test(f));
}

export function inspectBridgeJob(dataDir, projectId, jobId) {
  const dirs = getBridgeDirs(dataDir, projectId);
  if (!dirs.ok) return dirs;
  const jobCheck = assertSafeSegment(jobId, 'jobId');
  if (!jobCheck.ok) return { ok: false, status: 400, error: jobCheck.error };

  const job = findOutboxJobById(dirs.outboxDir, jobCheck.value);
  const inboxFiles = findInboxFilesByJobId(dirs.inboxDir, jobCheck.value);
  const loaded = loadReceiptsLedger(dataDir, dirs.projectId);
  if (!loaded.ok) return loaded;
  const ledger = loaded.ledger;

  const receiptIds = new Set();
  if (job?.receiptId) receiptIds.add(String(job.receiptId));
  if (job?.settlementReceiptId) receiptIds.add(String(job.settlementReceiptId));

  const targetId = job?.targetId ? String(job.targetId) : '';
  const inputHash = job?.inputHash ? String(job.inputHash) : '';

  const matchedReceipts = (ledger.receipts || []).filter((r) => {
    if (!r) return false;
    if (receiptIds.has(String(r.receiptId || ''))) return true;
    if (r.outputId === `job_${jobCheck.value}` || r.outputId === `take_${jobCheck.value}`) return true;
    if (targetId && inputHash && r.targetId === targetId && r.inputHash === inputHash) return true;
    return false;
  });

  const inFlightEntry = Object.values(ledger.inFlight || {}).find((entry) => {
    if (!entry) return false;
    if (receiptIds.has(String(entry.receiptId || ''))) return true;
    if (targetId && inputHash && entry.targetId === targetId && entry.inputHash === inputHash) return true;
    return false;
  }) || null;

  const found = Boolean(job || matchedReceipts.length > 0 || inFlightEntry || inboxFiles.length > 0);
  if (!found) {
    return { ok: false, status: 404, error: 'BRIDGE_JOB_NOT_FOUND', projectId: dirs.projectId, jobId: jobCheck.value };
  }

  const dispatchReceipt = matchedReceipts.find((r) => r.kind === 'dispatch' && (!job?.receiptId || r.receiptId === job.receiptId))
    || matchedReceipts.find((r) => r.kind === 'dispatch')
    || null;
  const settlementReceipt = [...matchedReceipts].reverse().find((r) => r.kind === 'settlement') || null;
  const effectiveReceiptId = job?.receiptId || inFlightEntry?.receiptId || dispatchReceipt?.receiptId || settlementReceipt?.receiptId || null;

  return {
    ok: true,
    status: 200,
    projectId: dirs.projectId,
    jobId: jobCheck.value,
    found: true,
    receiptId: effectiveReceiptId,
    jobStatus: job?.status || settlementReceipt?.status || (inFlightEntry ? 'in_flight' : 'unknown'),
    inFlight: Boolean(inFlightEntry),
    canRelease: Boolean(inFlightEntry),
    inFlightEntry,
    receipt: dispatchReceipt,
    settlementReceipt,
    receipts: matchedReceipts,
    job,
    inboxFiles,
    inFlightCount: Object.keys(ledger.inFlight || {}).length,
  };
}

export function settleBridgeReceipt(dataDir, projectId, receiptId, payload = {}) {
  const dirs = getBridgeDirs(dataDir, projectId);
  if (!dirs.ok) return { ...dirs, status: 400 };
  const rawReceiptId = String(receiptId || '').trim();
  const rcptCheck = assertSafeSegment(rawReceiptId, 'receiptId');
  if (!rcptCheck.ok) return { ok: false, status: 400, error: rcptCheck.error };

  const rawStatus = String(payload.status || 'failed').trim().toLowerCase();
  const normalizedStatus = rawStatus === 'canceled' ? 'cancelled' : rawStatus;
  if (normalizedStatus !== 'failed' && normalizedStatus !== 'cancelled') {
    return {
      ok: false,
      status: 400,
      error: 'INVALID_SETTLE_STATUS',
      allowedStatuses: ['failed', 'cancelled'],
    };
  }

  const reasonText = maskSecrets(String(payload.reason || payload.error || '').trim().slice(0, 300)) || null;
  const fallbackJobId = payload.jobId ? String(payload.jobId).trim() : '';

  return withReceiptsLockSync(dataDir, dirs.projectId, () => {
    const ledgerLoaded = loadReceiptsLedger(dataDir, dirs.projectId);
    if (!ledgerLoaded.ok) return { ...ledgerLoaded, status: ledgerLoaded.status || 400 };
    const ledger = ledgerLoaded.ledger;

    const job = findOutboxJobByReceiptId(dirs.outboxDir, rcptCheck.value)
      || (fallbackJobId ? findOutboxJobById(dirs.outboxDir, fallbackJobId) : null);

    const inFlightEntries = Object.entries(ledger.inFlight || {});
    let matchedInFlight = inFlightEntries.find(([, e]) => e && e.receiptId === rcptCheck.value) || null;
    if (!matchedInFlight && job?.targetId && job?.inputHash) {
      matchedInFlight = inFlightEntries.find(([, e]) => e && e.targetId === job.targetId && e.inputHash === job.inputHash) || null;
    }

    const matchedReceipt = (ledger.receipts || []).find((r) => r && r.receiptId === rcptCheck.value) || null;
    const effectiveReceiptId = matchedInFlight?.[1]?.receiptId || matchedReceipt?.receiptId || job?.receiptId || rcptCheck.value;
    const targetId = String(matchedInFlight?.[1]?.targetId || matchedReceipt?.targetId || job?.targetId || payload.targetId || '').trim();
    const inputHash = String(matchedInFlight?.[1]?.inputHash || matchedReceipt?.inputHash || job?.inputHash || payload.inputHash || '').trim();

    if (!matchedInFlight && !matchedReceipt && !job) {
      return {
        ok: false,
        status: 404,
        error: 'RECEIPT_NOT_FOUND',
        projectId: dirs.projectId,
        receiptId: rcptCheck.value,
      };
    }

    if (!targetId) {
      return {
        ok: false,
        status: 400,
        error: 'MISSING_TARGET_ID',
        projectId: dirs.projectId,
        receiptId: rcptCheck.value,
      };
    }

    const existingSettlement = [...(ledger.receipts || [])]
      .reverse()
      .find((r) => r && r.kind === 'settlement' && r.targetId === targetId && (!inputHash || r.inputHash === inputHash));
    if (!matchedInFlight && existingSettlement && (existingSettlement.status === 'failed' || existingSettlement.status === 'cancelled' || existingSettlement.status === 'succeeded')) {
      return {
        ok: true,
        status: 200,
        alreadySettled: true,
        released: false,
        projectId: dirs.projectId,
        receiptId: effectiveReceiptId,
        settlementReceiptId: existingSettlement.receiptId,
        settledStatus: existingSettlement.status,
        targetId,
        inputHash: inputHash || null,
        inFlightCount: Object.keys(ledger.inFlight || {}).length,
        preservedExistingKeep: Boolean(ledger.keeps?.[targetId]),
        receipt: existingSettlement,
        jobUpdated: false,
      };
    }

    const settled = settleGenerationResult(ledger, {
      targetId,
      inputHash,
      receiptId: effectiveReceiptId,
      outputId: job?.jobId ? `job_${job.jobId}` : `manual_${effectiveReceiptId}`,
      status: normalizedStatus,
      error: reasonText,
      now: Date.now(),
    });
    saveReceiptsLedger(dataDir, dirs.projectId, settled.ledger);

    let jobUpdated = false;
    if (job && job.jobId) {
      const jobCheck = assertSafeSegment(job.jobId, 'jobId');
      if (jobCheck.ok) {
        const jobFile = path.join(dirs.outboxDir, `${jobCheck.value}.json`);
        if (fs.existsSync(jobFile)) {
          const settledAt = new Date().toISOString();
          const nextJob = {
            ...job,
            status: normalizedStatus,
            settleReason: settled.reason,
            settlementReceiptId: settled.receipt.receiptId,
            settledAt,
            error: reasonText,
          };
          atomicWriteJson(jobFile, nextJob);
          jobUpdated = true;
        }
      }
    }

    return {
      ok: true,
      status: 200,
      alreadySettled: false,
      released: Boolean(matchedInFlight),
      projectId: dirs.projectId,
      receiptId: effectiveReceiptId,
      settlementReceiptId: settled.receipt.receiptId,
      settledStatus: normalizedStatus,
      reason: settled.reason,
      targetId,
      inputHash: inputHash || null,
      inFlightCount: Object.keys(settled.ledger.inFlight || {}).length,
      preservedExistingKeep: settled.preservedExistingKeep,
      receipt: settled.receipt,
      jobId: job?.jobId || null,
      jobUpdated,
    };
  });
}

function getBridgeDirs(dataDir, projectId) {
  const projCheck = assertSafeSegment(projectId, 'projectId');
  if (!projCheck.ok) return projCheck;
  const baseDir = path.resolve(dataDir, 'projects', projCheck.value, 'bridge');
  return {
    ok: true,
    projectId: projCheck.value,
    baseDir,
    outboxDir: path.join(baseDir, 'outbox'),
    inboxDir: path.join(baseDir, 'inbox'),
    logsDir: path.join(baseDir, 'logs'),
  };
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

const LOG_SECRET_KEY_RE = /^(?:api[-_]?key|apikey|token|access[-_]?token|refresh[-_]?token|authorization|cookie|secret|password|passwd|credential|session)$/i;

/**
 * 按任务脱敏诊断日志（JSONL 落盘到 projects/<projectId>/bridge/logs/<jobId>.log.jsonl）。
 */
export function appendBridgeTaskLog(dataDir, projectId, jobId, entry = {}) {
  const dirs = getBridgeDirs(dataDir, projectId);
  if (!dirs.ok) return dirs;
  const jobCheck = assertSafeSegment(jobId, 'jobId');
  if (!jobCheck.ok) return jobCheck;
  ensureDir(dirs.logsDir);

  const sanitized = {
    ts: new Date().toISOString(),
    event: maskSecrets(String(entry.event || 'info')).slice(0, 80),
  };
  for (const [k, v] of Object.entries(entry || {})) {
    if (k === 'ts' || k === 'event') continue;
    if (LOG_SECRET_KEY_RE.test(k)) continue;
    if (v === undefined) continue;
    if (/(?:url|uri|endpoint)$/i.test(k) && typeof v === 'string') {
      sanitized[k] = sanitizeLogUrl(v);
    } else if (typeof v === 'string') {
      sanitized[k] = maskSecrets(v);
    } else if (v === null || typeof v === 'number' || typeof v === 'boolean') {
      sanitized[k] = v;
    } else if (Array.isArray(v) || typeof v === 'object') {
      try {
        sanitized[k] = JSON.parse(maskSecrets(JSON.stringify(v)));
      } catch {
        sanitized[k] = maskSecrets(String(v));
      }
    }
  }
  const logFile = path.join(dirs.logsDir, `${jobCheck.value}.log.jsonl`);
  fs.appendFileSync(logFile, JSON.stringify(sanitized) + '\n', 'utf-8');
  return { ok: true, logFile, entry: sanitized };
}

export function readBridgeTaskLog(dataDir, projectId, jobId) {
  const dirs = getBridgeDirs(dataDir, projectId);
  if (!dirs.ok) return dirs;
  const jobCheck = assertSafeSegment(jobId, 'jobId');
  if (!jobCheck.ok) return jobCheck;
  const logFile = path.join(dirs.logsDir, `${jobCheck.value}.log.jsonl`);
  if (!fs.existsSync(logFile)) return { ok: true, logFile, entries: [] };
  const lines = fs.readFileSync(logFile, 'utf-8').split('\n').filter(Boolean);
  const entries = [];
  for (const line of lines) {
    try { entries.push(JSON.parse(line)); } catch { /* skip broken line */ }
  }
  return { ok: true, logFile, entries };
}

/**
 * 持久化外部页面任务 URL/句柄（脱敏），用于崩溃/重试后只重查状态不重复提交。
 */
export function recordBridgeExternalHandle(dataDir, projectId, jobId, handleInfo = {}) {
  const dirs = getBridgeDirs(dataDir, projectId);
  if (!dirs.ok) return dirs;
  const jobCheck = assertSafeSegment(jobId, 'jobId');
  if (!jobCheck.ok) return jobCheck;
  const jobFile = path.join(dirs.outboxDir, `${jobCheck.value}.json`);
  if (!fs.existsSync(jobFile)) return { ok: false, status: 404, error: 'BRIDGE_JOB_NOT_FOUND' };
  let job;
  try {
    job = JSON.parse(fs.readFileSync(jobFile, 'utf-8'));
  } catch (err) {
    const backupPath = backupCorruptJsonFile(jobFile);
    return { ok: false, status: 500, error: 'CORRUPT_JSON', code: 'CORRUPT_JSON', filePath: jobFile, backupPath, message: mediaErrorMessage(err) };
  }
  const cleanUrl = handleInfo.externalTaskUrl ? sanitizeLogUrl(handleInfo.externalTaskUrl) : (job.externalTaskUrl || null);
  const cleanHandle = handleInfo.externalHandle ? maskSecrets(String(handleInfo.externalHandle).trim()) : (job.externalHandle || null);
  const cleanTaskId = handleInfo.externalTaskId ? maskSecrets(String(handleInfo.externalTaskId).trim()) : (job.externalTaskId || null);
  const nextJob = {
    ...job,
    ...(cleanUrl ? { externalTaskUrl: cleanUrl } : {}),
    ...(cleanHandle ? { externalHandle: cleanHandle } : {}),
    ...(cleanTaskId ? { externalTaskId: cleanTaskId } : {}),
    status: job.status === 'download_expired' ? 'download_expired' : (handleInfo.status || 'submitted_remote'),
    resubmitAllowed: false,
    handleRecordedAt: new Date().toISOString(),
  };
  atomicWriteJson(jobFile, nextJob);
  appendBridgeTaskLog(dataDir, dirs.projectId, jobCheck.value, {
    event: 'external_handle_recorded',
    externalTaskUrl: cleanUrl || '',
    externalHandle: cleanHandle || '',
    externalTaskId: cleanTaskId || '',
    status: nextJob.status,
  });
  return { ok: true, status: 200, job: nextJob, resubmitAllowed: false };
}

/**
 * 标记下载链接过期：仅允许重查状态/刷新链接，禁止重新提交生成任务。
 */
export function markBridgeDownloadExpired(dataDir, projectId, jobId, info = {}) {
  const dirs = getBridgeDirs(dataDir, projectId);
  if (!dirs.ok) return dirs;
  const jobCheck = assertSafeSegment(jobId, 'jobId');
  if (!jobCheck.ok) return jobCheck;
  const jobFile = path.join(dirs.outboxDir, `${jobCheck.value}.json`);
  if (!fs.existsSync(jobFile)) return { ok: false, status: 404, error: 'BRIDGE_JOB_NOT_FOUND' };
  let job;
  try {
    job = JSON.parse(fs.readFileSync(jobFile, 'utf-8'));
  } catch (err) {
    const backupPath = backupCorruptJsonFile(jobFile);
    return { ok: false, status: 500, error: 'CORRUPT_JSON', code: 'CORRUPT_JSON', filePath: jobFile, backupPath, message: mediaErrorMessage(err) };
  }
  const expiredAt = new Date().toISOString();
  const reason = maskSecrets(String(info.reason || 'MEDIA_ASSET_URL_EXPIRED'));
  const nextJob = {
    ...job,
    status: 'download_expired',
    downloadExpired: true,
    downloadExpiredAt: expiredAt,
    downloadExpiredReason: reason,
    resubmitAllowed: false,
    recommendedAction: 'refresh_status_only',
  };
  atomicWriteJson(jobFile, nextJob);
  appendBridgeTaskLog(dataDir, dirs.projectId, jobCheck.value, {
    event: 'download_url_expired',
    reason,
    expiredUrl: info.expiredUrl || '',
    recommendedAction: 'refresh_status_only',
    resubmitAllowed: false,
  });
  return {
    ok: true,
    status: 200,
    job: nextJob,
    action: 'refresh_status_only',
    resubmitAllowed: false,
  };
}

/**
 * 恢复策略判定：若任务已存在外部句柄/URL 或处于下载过期态，只允许重查状态，禁止重提。
 */
export function planBridgeRecovery(dataDir, projectId, jobId) {
  const dirs = getBridgeDirs(dataDir, projectId);
  if (!dirs.ok) return dirs;
  const jobCheck = assertSafeSegment(jobId, 'jobId');
  if (!jobCheck.ok) return jobCheck;
  const jobFile = path.join(dirs.outboxDir, `${jobCheck.value}.json`);
  if (!fs.existsSync(jobFile)) return { ok: false, status: 404, error: 'BRIDGE_JOB_NOT_FOUND' };
  let job;
  try {
    job = JSON.parse(fs.readFileSync(jobFile, 'utf-8'));
  } catch (err) {
    const backupPath = backupCorruptJsonFile(jobFile);
    return { ok: false, status: 500, error: 'CORRUPT_JSON', code: 'CORRUPT_JSON', filePath: jobFile, backupPath, message: mediaErrorMessage(err) };
  }
  const hasHandle = Boolean(job.externalTaskUrl || job.externalHandle || job.externalTaskId);
  const expired = job.status === 'download_expired' || job.downloadExpired === true;
  if (expired || hasHandle) {
    return {
      ok: true,
      action: expired ? 'refresh_status_only' : 'poll_status_only',
      resubmitAllowed: false,
      reason: expired ? 'DOWNLOAD_URL_EXPIRED_REFRESH_ONLY' : 'EXTERNAL_HANDLE_EXISTS',
      jobStatus: job.status,
      externalTaskUrl: job.externalTaskUrl || null,
      externalHandle: job.externalHandle || null,
      externalTaskId: job.externalTaskId || null,
    };
  }
  return {
    ok: true,
    action: 'needs_human_or_submit',
    resubmitAllowed: true,
    reason: 'NO_EXTERNAL_HANDLE',
    jobStatus: job.status,
    externalTaskUrl: null,
    externalHandle: null,
    externalTaskId: null,
  };
}

/**
 * 写入 inbox 回传文件：写前校验 expectedSha256（若提供），且同名不同内容拒绝覆盖。
 */
export function writeBridgeInboxFile(dataDir, projectId, filename, contentBuffer, options = {}) {
  const dirs = getBridgeDirs(dataDir, projectId);
  if (!dirs.ok) return dirs;
  const fileCheck = assertSafeSegment(filename, 'filename');
  if (!fileCheck.ok) return { ok: false, status: 400, error: fileCheck.error };
  const ext = path.extname(fileCheck.value).toLowerCase();
  if (!ALLOWED_INBOX_EXTS.has(ext)) {
    return { ok: false, status: 400, error: `DISALLOWED_EXT:${ext}` };
  }
  ensureDir(dirs.inboxDir);
  const realInbox = fs.realpathSync(dirs.inboxDir);
  const targetPath = path.join(realInbox, fileCheck.value);
  if (!targetPath.startsWith(realInbox + path.sep)) {
    return { ok: false, status: 400, error: 'PATH_TRAVERSAL_BLOCKED' };
  }
  const buf = Buffer.isBuffer(contentBuffer) ? contentBuffer : Buffer.from(contentBuffer || '');
  const actualSha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const expectedSha256 = options.expectedSha256 ? String(options.expectedSha256).trim().toLowerCase() : '';
  if (expectedSha256 && expectedSha256 !== actualSha256) {
    return {
      ok: false,
      status: 409,
      error: 'INBOX_SHA256_MISMATCH',
      code: 'INBOX_SHA256_MISMATCH',
      expectedSha256,
      actualSha256,
      message: '回传文件 sha256 与期望值不符，已拒收且未覆盖既有文件',
    };
  }
  if (fs.existsSync(targetPath)) {
    const existingSha256 = safeFileSha256(targetPath);
    if (existingSha256 === actualSha256) {
      return { ok: true, status: 200, unchanged: true, sha256: actualSha256, bytes: buf.length, path: targetPath };
    }
    return {
      ok: false,
      status: 409,
      error: 'INBOX_FILE_CONFLICT',
      code: 'INBOX_FILE_CONFLICT',
      existingSha256,
      actualSha256,
      message: '同名 inbox 文件已存在且内容 sha256 不同，拒绝静默覆盖',
    };
  }
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, buf);
  fs.renameSync(tmpPath, targetPath);
  return { ok: true, status: 201, unchanged: false, sha256: actualSha256, bytes: buf.length, path: targetPath };
}

export function applyBridgePromptContracts({
  prompt = '',
  entityTags = [],
  references = [],
  cameraSpecs = '',
  isGridSheet = undefined,
  sheetType = undefined,
  kind = 'image',
  era = '',
  propCount = undefined,
  props = undefined,
  isStatic = undefined,
  movement = undefined,
} = {}) {
  const rawPrompt = String(prompt || '').trim();
  const safeTags = Array.isArray(entityTags) ? entityTags.map((t) => String(t).trim()).filter(Boolean) : [];
  const safeRefs = Array.isArray(references) ? references.filter(Boolean) : [];
  const refCount = Math.max(safeRefs.length, safeTags.length);
  const gridSheet = isGridSheetContext({
    isGridSheet,
    sheetType,
    camera: cameraSpecs,
    prompt: rawPrompt,
  });

  // Validate contracts BEFORE appending negative prompt line (non-blocking warnings).
  const contractValidation = validatePromptContracts(rawPrompt, {
    kind,
    refCount,
    isGridSheet: gridSheet,
    camera: cameraSpecs,
    ...(era ? { era } : {}),
    ...(propCount !== undefined ? { propCount } : {}),
    ...(props !== undefined ? { props } : {}),
    ...(isStatic !== undefined ? { isStatic } : {}),
    ...(movement !== undefined ? { movement } : {}),
  });

  const shouldAppendNegative = refCount > 1 && !gridSheet;
  const alreadyHasAntiSplit = rawPrompt.toLowerCase().includes(ANTI_SPLIT_NEGATIVE_PROMPT.toLowerCase());
  const negativePromptApplied = shouldAppendNegative && !alreadyHasAntiSplit;
  const finalPrompt = negativePromptApplied
    ? (rawPrompt ? `${rawPrompt}\nNegative prompt: ${ANTI_SPLIT_NEGATIVE_PROMPT}` : `Negative prompt: ${ANTI_SPLIT_NEGATIVE_PROMPT}`)
    : rawPrompt;

  return {
    rawPrompt,
    prompt: finalPrompt,
    refCount,
    isGridSheet: gridSheet,
    shouldAppendNegative,
    alreadyHasAntiSplit,
    negativePromptApplied,
    antiSplitNegativePrompt: shouldAppendNegative ? ANTI_SPLIT_NEGATIVE_PROMPT : '',
    contractValidation,
    warnings: contractValidation.warnings,
  };
}

export function formatClipboardPrompt({
  providerLabel,
  prompt,
  finalPrompt = undefined,
  contractsAlreadyApplied = false,
  entityTags = [],
  references = [],
  cameraSpecs = '',
  expectedFilename = '',
  isGridSheet = undefined,
  sheetType = undefined,
  kind = 'image',
  era = '',
  propCount = undefined,
  props = undefined,
  isStatic = undefined,
  movement = undefined,
  warnings = undefined,
  includeContractWarnings = false,
}) {
  let effectivePrompt;
  let effectiveWarnings;
  if (contractsAlreadyApplied || finalPrompt !== undefined) {
    effectivePrompt = String(finalPrompt !== undefined ? finalPrompt : (prompt || '')).trim();
    effectiveWarnings = Array.isArray(warnings) ? warnings : [];
  } else {
    const checked = applyBridgePromptContracts({
      prompt,
      entityTags,
      references,
      cameraSpecs,
      isGridSheet,
      sheetType,
      kind,
      era,
      propCount,
      props,
      isStatic,
      movement,
    });
    effectivePrompt = checked.prompt;
    effectiveWarnings = checked.warnings;
  }
  const lines = [
    `[${providerLabel}]`,
    effectivePrompt,
  ];
  if (Array.isArray(entityTags) && entityTags.length > 0) {
    lines.push(`参考主体: ${entityTags.join(' ')}`);
  }
  if (cameraSpecs) {
    lines.push(`镜头参数: ${cameraSpecs}`);
  }
  if (includeContractWarnings && effectiveWarnings.length > 0) {
    lines.push(`契约告警: ${effectiveWarnings.map((w) => w.code).join(', ')}`);
  }
  if (expectedFilename) {
    lines.push(`建议保存文件名: ${expectedFilename}`);
  }
  return lines.filter(Boolean).join('\n');
}

export function buildBridgeDispatchParams({ ext = 'png', cameraSpecs = '', params = null } = {}) {
  return {
    expectedExt: ext,
    cameraSpecs,
    ...(params && typeof params === 'object' ? params : {}),
  };
}

/**
 * 统一编译/附加契约/槽位校验管线（单一事实源）：
 *   rawPrompt -> (optional protocolPromptCompiler / segmentPrompt) -> applyBridgePromptContracts (仅1次)
 *   -> finalPrompt -> sanitizeReport (只读) + validateReferenceOrderSlots (硬阻断，无供应商白名单)
 */
export function prepareBridgeDispatchPrompt(payload = {}, resolvedProviderId = 'nano-banana-3-web', ext = 'png', opts = {}) {
  const entityTags = Array.isArray(payload.entityTags)
    ? payload.entityTags.map((t) => String(t).trim()).filter(Boolean)
    : [];
  const cameraSpecs = String(payload.cameraSpecs || '').trim();
  const rawPrompt = String(payload.prompt || '').trim();
  const explicitReferences = Array.isArray(payload.references) ? payload.references : null;
  const references = explicitReferences !== null ? explicitReferences : entityTags;
  const inferredKind = payload.kind
    ? String(payload.kind).trim()
    : ((['mp4', 'mov', 'webm'].includes(ext) || /veo|omni|flow/i.test(resolvedProviderId)) ? 'video' : 'image');

  const lastFramePrompt = typeof payload.lastFramePrompt === 'string' ? payload.lastFramePrompt.trim() : '';
  const imagePromptField = typeof payload.image_prompt === 'string' ? payload.image_prompt.trim() : '';
  const videoPromptField = typeof payload.video_prompt === 'string' ? payload.video_prompt.trim() : '';

  let basePrompt = rawPrompt;
  let compiledProtocol = null;
  let compiledValidation = null;
  let longMeta = null;

  const hasExplicitProtocol = Boolean(
    (payload.protocol && String(payload.protocol).trim())
    || (payload.targetEngine && String(payload.targetEngine).trim())
    || (payload.cut && typeof payload.cut === 'object')
  );

  if (hasExplicitProtocol && (inferredKind === 'video' || /h3|seedance|flow/i.test(String(payload.protocol || payload.targetEngine || '')))) {
    const cutInput = payload.cut && typeof payload.cut === 'object'
      ? payload.cut
      : {
          action: rawPrompt,
          characters: Array.isArray(payload.characters) ? payload.characters : [],
          dialogue: payload.dialogue || '',
          sfx: payload.sfx || '',
          bgm: payload.bgm || '',
        };
    const protoName = String(payload.protocol || payload.targetEngine || resolvedProviderId).trim();
    try {
      const compiled = compileVideoPrompt(cutInput, {
        protocol: protoName,
        targetEngine: protoName,
        characterNames: Array.isArray(payload.characterNames) ? payload.characterNames : undefined,
        referenceImages: Array.isArray(payload.referenceImages)
          ? payload.referenceImages
          : (explicitReferences || []),
      });
      compiledProtocol = compiled.protocol;
      compiledValidation = compiled.validation;
      if (!rawPrompt || payload.useCompiledPrompt !== false) {
        basePrompt = compiled.prompt;
      }
    } catch (err) {
      return {
        ok: false,
        status: 400,
        error: 'PROTOCOL_COMPILE_FAILED',
        code: 'PROTOCOL_COMPILE_FAILED',
        message: err && err.message ? err.message : String(err),
      };
    }
  } else if (payload.longBlock && typeof payload.longBlock === 'object') {
    const longOpts = payload.longOpts && typeof payload.longOpts === 'object' ? payload.longOpts : {};
    const hbBlock = { ...payload.longBlock };
    if (typeof hbBlock.characters === 'string') {
      hbBlock.characters = hbBlock.characters.split(/[\s,，、]+/).map((s) => s.trim()).filter(Boolean);
    }
    let dual;
    try {
      dual = generateLongDualPrompts(hbBlock, {
        engine: String(payload.protocol || resolvedProviderId),
        ...longOpts,
      });
    } catch (err) {
      return {
        ok: false,
        status: 400,
        error: 'LONG_COMPILE_FAILED',
        code: 'LONG_COMPILE_FAILED',
        message: err && err.message ? err.message : String(err),
      };
    }
    longMeta = {
      ok: dual.ok,
      image_prompt: dual.image_prompt,
      video_prompt: dual.video_prompt,
      warnings: dual.warnings || [],
      errors: dual.errors || [],
    };
    const pickedPrompt = inferredKind === 'video'
      ? (dual.video_prompt || dual.image_prompt || '')
      : (dual.image_prompt || dual.video_prompt || '');
    if (pickedPrompt && (!rawPrompt || payload.useCompiledPrompt !== false)) {
      basePrompt = pickedPrompt;
    }
  } else if (inferredKind === 'image' && payload.lockContext && typeof payload.lockContext === 'object') {
    const locked = buildImagePromptWithLocks(
      { image_prompt: rawPrompt, ...(payload.shot && typeof payload.shot === 'object' ? payload.shot : {}) },
      payload.lockContext,
    );
    if (locked && locked.image_prompt) {
      basePrompt = locked.image_prompt;
      longMeta = {
        ok: locked.ok !== false,
        image_prompt: locked.image_prompt,
        lockHash: locked.lockHash || null,
        warnings: locked.warnings || [],
      };
    }
  }

  // Storyboard sheet mode (default off): image dispatch compiles the
  // segment's shots into a grid-painter contract page (Gemini web);
  // video dispatch is gated below on a user-approved sheet image.
  const storyboardMode = resolveStoryboardMode(payload.projectStoryboardMode, payload.storyboardMode);
  let storyboardSheetMeta = null;
  if (storyboardMode === 'sketch' && inferredKind === 'image' && Array.isArray(payload.storyboardShots)) {
    const compiledSketch = compileSketchStoryboard({
      shots: payload.storyboardShots,
      references: Array.isArray(payload.storyboardReferences) ? payload.storyboardReferences : [],
      aspect: payload.storyboardAspect || '16:9',
    });
    if (!compiledSketch.ok) {
      return {
        ok: false, status: 400,
        error: compiledSketch.error, code: compiledSketch.code,
        message: compiledSketch.message,
      };
    }
    const pageIndex = Math.min(
      Math.max(0, Math.floor(Number(payload.storyboardPageIndex) || 0)),
      compiledSketch.pageCount - 1,
    );
    const page = compiledSketch.pages[pageIndex];
    basePrompt = page.prompt;
    const svg = renderSketchStoryboardSvg(page, {
      title: String(payload.storyboardTitle || ''),
    });
    storyboardSheetMeta = {
      mode: 'sketch',
      variant: 'sketch',
      stage: 'sketch_image',
      grid_type: page.grid_type,
      cellCount: page.cellCount,
      pageIndex,
      pageCount: compiledSketch.pageCount,
      shotCount: compiledSketch.shotCount,
      cells: page.cells,
      legend: page.legend,
      svg,
      svgDataUri: `data:image/svg+xml;base64,${Buffer.from(svg, 'utf-8').toString('base64')}`,
    };
  }
  if (storyboardMode === 'sheet' && inferredKind === 'image' && Array.isArray(payload.storyboardShots)) {
    const compiledSheet = compileStoryboardSheet({
      shots: payload.storyboardShots,
      references: Array.isArray(payload.storyboardReferences) ? payload.storyboardReferences : [],
      style: payload.storyboardStyle || '',
      aspect: payload.storyboardAspect || '16:9',
    });
    if (!compiledSheet.ok) {
      return {
        ok: false,
        status: 400,
        error: compiledSheet.error,
        code: compiledSheet.code,
        message: compiledSheet.message,
      };
    }
    const pageIndex = Math.min(
      Math.max(0, Math.floor(Number(payload.storyboardPageIndex) || 0)),
      compiledSheet.pageCount - 1,
    );
    const page = compiledSheet.pages[pageIndex];
    basePrompt = page.prompt;
    storyboardSheetMeta = {
      mode: 'sheet',
      stage: 'sheet_image',
      grid_type: page.grid_type,
      cellCount: page.cellCount,
      pageIndex,
      pageCount: compiledSheet.pageCount,
      shotCount: compiledSheet.shotCount,
      cells: page.cells,
    };
  }

  // Dual script modes: project scriptMode (field default) with segment
  // override. long video dispatch compiles the segment into a 3s-line
  // video_prompt (6 slots/line, @名 from ID bindings verbatim) and the
  // @名一致性锁 blocks dispatch on any unbound/mismatched @名字.
  const scriptMode = resolveScriptMode(payload.projectScriptMode, payload.scriptMode);
  let longVideoPromptMeta = null;
  let effectiveVideoPrompt = videoPromptField;
  if (scriptMode === 'long' && inferredKind === 'video') {
    const segmentShots = [payload.longShots, payload.segmentShots, payload.shots, payload.storyboardShots]
      .find((x) => Array.isArray(x) && x.length > 0) || null;
    const bindings = {
      characters: payload.characters || payload.characterBindings || [],
      scenes: payload.sceneBindings || (payload.scene ? [payload.scene] : []),
      props: payload.propBindings || (Array.isArray(payload.props) ? payload.props : []),
    };
    if (segmentShots) {
      const compiled = compileLongVideoPrompt({
        shots: segmentShots,
        characters: bindings.characters,
        scenes: bindings.scenes,
        sceneName: payload.sceneName || '',
        props: bindings.props,
        atmosphere: payload.atmosphere || '',
        durationSec: Number(payload.segmentDurationSec) > 0 ? Number(payload.segmentDurationSec) : undefined,
      });
      longVideoPromptMeta = compiled;
      effectiveVideoPrompt = compiled.video_prompt;
      if (!rawPrompt || payload.useCompiledPrompt !== false) {
        basePrompt = compiled.video_prompt;
      }
    }
    const atCheck = validateAtMentionBindings({
      texts: [effectiveVideoPrompt, basePrompt].filter(Boolean),
      bindings,
      boundIds: [
        ...(Array.isArray(payload.characterIds) ? payload.characterIds : []),
        ...(Array.isArray(payload.propIds) ? payload.propIds : []),
        ...(segmentShots || []).flatMap((s) => [...(s?.characterIds || []), ...(s?.propIds || [])]),
      ],
    });
    if (!atCheck.ok) {
      return {
        ok: false,
        status: 422,
        error: 'LONG_AT_MENTION_MISMATCH',
        code: 'LONG_AT_MENTION_MISMATCH',
        message: atCheck.mismatches.map((m) => m.message).join('；'),
        mismatches: atCheck.mismatches,
        scriptMode,
      };
    }
    if (longVideoPromptMeta) longVideoPromptMeta = { ...longVideoPromptMeta, atMentionCheck: atCheck };
  }

  const contractMeta = applyBridgePromptContracts({
    prompt: basePrompt,
    entityTags,
    references,
    cameraSpecs,
    isGridSheet: payload.isGridSheet || storyboardMode === 'sheet' || storyboardMode === 'sketch',
    sheetType: payload.sheetType,
    kind: inferredKind,
    era: payload.era || '',
    propCount: payload.propCount,
    props: payload.props,
    isStatic: payload.isStatic,
    movement: payload.movement,
  });

  const contractFinalPrompt = contractMeta.prompt;

  // Frame prompt sanitizer: default is read-only reporting (never silently mutates user text).
  // When payload.applySanitizer === true, sanitized output becomes finalPrompt so finalPrompt,
  // sanitizeReport, inputHash, and outbox stay 100% consistent and traceable.
  const sanitizeRaw = sanitizeFramePrompt(contractFinalPrompt, {
    era: payload.era || '',
    knownCharacters: Array.isArray(payload.characterNames) ? payload.characterNames : [],
    listedCharacters: Array.isArray(payload.listedCharacters) ? payload.listedCharacters : undefined,
  });
  const applySanitizer = payload.applySanitizer === true;
  let finalPrompt = applySanitizer ? sanitizeRaw.text : contractFinalPrompt;
  const sanitizeRemoved = [
    ...(sanitizeRaw.report?.modernPropBoilerplate?.removed || []),
    ...(sanitizeRaw.report?.unlistedCharacter?.removed || []),
    ...(sanitizeRaw.report?.orphanPosition?.removed || []),
    ...(sanitizeRaw.report?.sceneAppearance?.removed || []),
  ];
  const sanitizeAmbiguous = sanitizeRaw.report?.unlistedCharacter?.ambiguous || [];
  const sanitizeReport = {
    ...sanitizeRaw,
    mode: applySanitizer ? 'applied' : 'report_only',
    applied: applySanitizer && sanitizeRaw.changed,
    wouldChange: sanitizeRaw.changed,
    originalText: contractFinalPrompt,
    cleanedText: sanitizeRaw.text,
    removed: sanitizeRemoved,
    ambiguous: sanitizeAmbiguous,
  };

  // 画风注入（发送时拼，不污染保存正文）：真实派发由 dispatchBridgeJob 传入
  // styleState 恒注入；未选风格走默认漫剧包兜底 + warning。纯函数直调且未给
  // 风格上下文时保持旧行为（无注入），避免离线编译预览被默认包改写。
  const styleState = opts.styleState || payload.styleState || null;
  const explicitPackId = String(payload.stylePackId || payload.packId || '').trim();
  let styleMeta = null;
  if (styleState || explicitPackId || opts.injectStyle === true) {
    const resolvedStyle = resolveDispatchStylePack(styleState || {}, {
      shotId: String(payload.shotId || payload.targetShotId || ''),
      explicitPackId,
    });
    const rangeCheck = validateStylePackRanges(resolvedStyle.pack);
    if (!rangeCheck.ok) {
      return {
        ok: false,
        status: 422,
        error: 'INVALID_STYLE_RANGE',
        code: 'INVALID_STYLE_RANGE',
        message: rangeCheck.errors.map((e) => e.message).join('；'),
        errors: rangeCheck.errors,
        finalPrompt,
        rawPrompt,
        sanitizeReport,
      };
    }
    const hasReferences = references.length > 0
      || (Array.isArray(payload.referenceOrder) && payload.referenceOrder.length > 0)
      || (Array.isArray(payload.referenceImages) && payload.referenceImages.length > 0);
    const injected = injectStyleIntoPrompt(finalPrompt, resolvedStyle.pack, {
      kind: inferredKind,
      hasReferences,
    });
    finalPrompt = injected.prompt;
    const shotLighting = payload.shotLighting || payload.lightingValues
      || (payload.cut && typeof payload.cut === 'object' ? payload.cut.lightingValues : null);
    styleMeta = {
      stylePackId: injected.stylePackId,
      stylePackVersion: injected.stylePackVersion,
      stylePackName: resolvedStyle.pack.name,
      styleSource: resolvedStyle.source,
      injectionMode: injected.mode,
      head: injected.head,
      tail: injected.tail,
      negativePrompt: injected.negativePrompt,
      avoid: injected.negativePrompt,
      assetKind: String(payload.assetKind || payload.targetKind || inferredKind),
      warnings: [
        ...resolvedStyle.warnings,
        ...checkShotLightingAgainstPack(resolvedStyle.pack, shotLighting || {}),
      ],
    };
  }
  const styleWarnings = styleMeta ? styleMeta.warnings : [];

  // P1-8: Tail-frame relay gate (user-only confirmation + real tail frame binding; never fabricate)
  const relayInput = payload.tailFrameRelay && typeof payload.tailFrameRelay === 'object'
    ? payload.tailFrameRelay
    : null;
  const relayRequested = Boolean(
    relayInput?.enabled === true
    || payload.enableTailFrameRelay === true
    || (relayInput && relayInput.mode === 'relay')
  );
  let effectiveRawOrder = payload.referenceOrder;
  let tailFrameRelayMeta = null;
  if (relayRequested) {
    const confirmation = relayInput?.confirmation || payload.tailFrameConfirmation || null;
    if (!confirmation || confirmation.role !== 'user' || confirmation.confirmed !== true) {
      return {
        ok: false,
        status: 403,
        error: 'TAIL_FRAME_CONFIRMATION_REQUIRED',
        code: 'TAIL_FRAME_CONFIRMATION_REQUIRED',
        message: "尾帧接力必须由用户明确确认（role='user', confirmed=true），拒绝自动/代理启用",
        finalPrompt,
        rawPrompt,
        sanitizeReport,
      };
    }
    // Never trust client-supplied role='user' alone: require server-side verification flag passed via opts
    // after verifying independent credential or same-origin human review intent in the HTTP route.
    if (!opts || opts.humanConfirmationVerified !== true) {
      return {
        ok: false,
        status: 403,
        error: 'TAIL_FRAME_HUMAN_PROOF_REQUIRED',
        code: 'TAIL_FRAME_HUMAN_PROOF_REQUIRED',
        message: '尾帧接力的人工确认必须经服务端独立凭据或同源人工意图校验（拒绝请求体自报 role=user）',
        finalPrompt,
        rawPrompt,
        sanitizeReport,
      };
    }
    const candidateFrame = relayInput?.tailFrame || payload.tailFrame || null;
    const isRealTailFrame = hasRealReferenceBinding(candidateFrame);
    if (!isRealTailFrame) {
      if (relayInput?.allowFallback === true) {
        tailFrameRelayMeta = {
          enabled: false,
          active: false,
          status: 'degraded_missing_frame',
          reason: 'TAIL_FRAME_MISSING',
          lastFramePrompt: lastFramePrompt || null,
          confirmation: {
            role: 'user',
            confirmed: true,
            humanConfirmationVerified: true,
            confirmedBy: confirmation.confirmedBy || null,
            confirmedAt: confirmation.confirmedAt || null,
          },
        };
      } else {
        return {
          ok: false,
          status: 400,
          error: 'TAIL_FRAME_MISSING',
          code: 'TAIL_FRAME_MISSING',
          message: '已确认启用尾帧接力，但缺少真实尾帧定位符（path/url/mediaUrl/relPath/uri/outputPath），已阻断派发且未伪造尾帧',
          finalPrompt,
          rawPrompt,
          sanitizeReport,
        };
      }
    } else {
      const tailEntry = {
        type: 'tail_frame',
        role: 'first_frame',
        ...(candidateFrame.id ? { id: String(candidateFrame.id).trim() } : {}),
        ...(candidateFrame.path ? { path: String(candidateFrame.path).trim() } : {}),
        ...(candidateFrame.url ? { url: String(candidateFrame.url).trim() } : {}),
        ...(candidateFrame.uri ? { uri: String(candidateFrame.uri).trim() } : {}),
        ...(candidateFrame.mediaUrl ? { mediaUrl: String(candidateFrame.mediaUrl).trim() } : {}),
        ...(candidateFrame.relPath ? { relPath: String(candidateFrame.relPath).trim() } : {}),
        ...(candidateFrame.outputPath ? { outputPath: String(candidateFrame.outputPath).trim() } : {}),
        ...(candidateFrame.sha256 ? { sha256: String(candidateFrame.sha256).trim() } : {}),
        name: String(candidateFrame.name || '上一段真实尾帧').trim(),
      };
      const baseOrder = Array.isArray(effectiveRawOrder) ? [...effectiveRawOrder] : [];
      const alreadyBound = baseOrder.some((entry) => entry && typeof entry === 'object'
        && (entry.type === 'tail_frame' || entry.role === 'first_frame')
        && (
          (tailEntry.path && entry.path === tailEntry.path)
          || (tailEntry.url && entry.url === tailEntry.url)
          || (tailEntry.uri && entry.uri === tailEntry.uri)
          || (tailEntry.mediaUrl && entry.mediaUrl === tailEntry.mediaUrl)
          || (tailEntry.relPath && entry.relPath === tailEntry.relPath)
          || (tailEntry.outputPath && entry.outputPath === tailEntry.outputPath)
        ));
      if (!alreadyBound) baseOrder.unshift(tailEntry);
      effectiveRawOrder = baseOrder;
      tailFrameRelayMeta = {
        enabled: true,
        active: true,
        status: 'active',
        reason: null,
        tailFrame: tailEntry,
        lastFramePrompt: lastFramePrompt || null,
        confirmation: {
          role: 'user',
          confirmed: true,
          humanConfirmationVerified: true,
          confirmedBy: confirmation.confirmedBy || null,
          confirmedAt: confirmation.confirmedAt || null,
        },
      };
    }
  }

  // Storyboard sheet video gate: sheet image must exist and be approved
  // by the user (independent credential verified server-side) before any
  // Flow dispatch. Approved sheet goes to referenceOrder[0], dispatch
  // header is prepended verbatim, first frame stays empty so the sheet
  // is never mistaken for a first frame.
  if ((storyboardMode === 'sheet' || storyboardMode === 'sketch') && inferredKind === 'video') {
    const sheet = payload.storyboardSheet && typeof payload.storyboardSheet === 'object'
      ? payload.storyboardSheet
      : null;
    if (!sheet || !hasStoryboardSheetBinding(sheet)) {
      return {
        ok: false,
        status: 400,
        error: 'STORYBOARD_SHEET_MISSING',
        code: 'STORYBOARD_SHEET_MISSING',
        message: '故事板模式派发视频需要已生成的故事板整页图绑定（storyboardSheet.image 的 path/url/id 等），已阻断且未伪造',
        finalPrompt,
        rawPrompt,
        sanitizeReport,
      };
    }
    const approval = sheet.approval || payload.storyboardApproval || null;
    if (!approval || approval.role !== 'user' || approval.approved !== true) {
      return {
        ok: false,
        status: 403,
        error: 'STORYBOARD_APPROVAL_REQUIRED',
        code: 'STORYBOARD_APPROVAL_REQUIRED',
        message: "故事板页必须经用户审片批准（role='user', approved=true）后才派发 Flow，拒绝自动/代理批准",
        finalPrompt,
        rawPrompt,
        sanitizeReport,
      };
    }
    if (!opts || opts.humanConfirmationVerified !== true) {
      return {
        ok: false,
        status: 403,
        error: 'STORYBOARD_HUMAN_PROOF_REQUIRED',
        code: 'STORYBOARD_HUMAN_PROOF_REQUIRED',
        message: '故事板审片批准必须经服务端独立凭据校验（拒绝请求体自报 role=user）',
        finalPrompt,
        rawPrompt,
        sanitizeReport,
      };
    }
    const binding = buildStoryboardDispatchBinding(sheet, storyboardMode);
    const baseOrder = Array.isArray(effectiveRawOrder) ? [...effectiveRawOrder] : [];
    const alreadyBound = baseOrder.some((entry) => entry && typeof entry === 'object'
      && entry.type === 'storyboard'
      && ['id', 'path', 'url', 'uri', 'mediaUrl', 'relPath', 'outputPath']
        .some((key) => binding.entry[key] && entry[key] === binding.entry[key]));
    if (!alreadyBound) baseOrder.unshift(binding.entry);
    else {
      const idx = baseOrder.findIndex((entry) => entry && entry.type === 'storyboard');
      if (idx > 0) baseOrder.unshift(baseOrder.splice(idx, 1)[0]);
    }
    effectiveRawOrder = baseOrder;
    if (!finalPrompt.startsWith(binding.header)) {
      finalPrompt = `${binding.header}\n${finalPrompt}`;
    }
    storyboardSheetMeta = {
      mode: storyboardMode,
      variant: storyboardMode === 'sketch' ? 'sketch' : 'sheet',
      stage: 'video_dispatch',
      sheet: binding.entry,
      header: binding.header,
      firstFrame: null,
      approval: {
        role: 'user',
        approved: true,
        humanConfirmationVerified: true,
        approvedBy: approval.approvedBy || null,
        approvedAt: approval.approvedAt || null,
      },
    };
  }

  // Deep blocking dispatch: declaration line (segment-head truth) is
  // injected at send time and the top-down blocking map rides
  // referenceOrder as a typed blocking_map entry. Invalid table blocks.
  let blockingMeta = null;
  const blockingInput = payload.blocking && typeof payload.blocking === 'object'
    ? payload.blocking
    : (payload.segment && typeof payload.segment === 'object' && payload.segment.blocking
      ? payload.segment.blocking : null);
  if (blockingInput) {
    const table = normalizeBlockingTable(blockingInput, {
      segmentId: String(payload.segmentId || blockingInput.segmentId || ''),
      sceneId: String(payload.sceneId || blockingInput.sceneId || ''),
    });
    const check = validateBlocking({
      scenes: [{ sceneId: table.sceneId, blocking: table }],
      shots: Array.isArray(payload.segmentShots) ? payload.segmentShots : [],
      segments: [{ segmentId: table.segmentId || 'SEG1', sceneId: table.sceneId,
        shotIds: (Array.isArray(payload.segmentShots) ? payload.segmentShots : []).map((sh) => sh.shotId || sh.id),
        blocking: table }],
      production: true,
    });
    const blockingErrors = check.issues.filter((i) => i.severity === 'error');
    if (blockingErrors.length > 0) {
      return {
        ok: false, status: 422, error: 'BLOCKING_GATE_BLOCKED', code: 'BLOCKING_GATE_BLOCKED',
        message: blockingErrors.map((i) => i.message).join('；'),
        errors: blockingErrors, finalPrompt, rawPrompt, sanitizeReport,
      };
    }
    const mapRef = blockingMapReference(table);
    const baseOrder = Array.isArray(effectiveRawOrder) ? [...effectiveRawOrder] : [];
    const already = baseOrder.some((e) => e && typeof e === 'object' && e.type === 'blocking_map' && e.id === mapRef.id);
    if (!already) baseOrder.push({
      type: 'blocking_map', role: 'blocking_reference', id: mapRef.id,
      name: mapRef.name, mimeType: mapRef.mimeType, dataUri: mapRef.dataUri,
      url: mapRef.dataUri,
    });
    effectiveRawOrder = baseOrder;
    const slot = baseOrder.findIndex((e) => e && e.type === 'blocking_map' && e.id === mapRef.id) + 1;
    const declaration = `${mapRef.declaration}\n站位俯视图见[图${slot}]，按图站位与朝向生成，俯视图本身不入画。`;
    if (!finalPrompt.includes('【站位声明')) {
      finalPrompt = `${declaration}\n${finalPrompt}`;
    }
    blockingMeta = {
      segmentId: table.segmentId, sceneId: table.sceneId,
      declaration, mapSlot: slot, mapId: mapRef.id,
      handoverCard: check.handoverCards[0] || null,
      warnings: check.issues.filter((i) => i.severity === 'warning'),
    };
  }

  // Previs channel: framing shot (camera-view composition baseline,
  // slot 1) + previs video (walk/camera timing reference). Both derive
  // from the same blocking table as the top-down map. Framing needs no
  // file (SVG rides dataUri like blocking_map); previs video must be a
  // real rendered MP4 path/url — never fabricated.
  let previsMeta = null;
  const previsInput = payload.previs === true ? {}
    : (payload.previs && typeof payload.previs === 'object' ? payload.previs : null);
  if (previsInput) {
    if (!blockingInput) {
      return {
        ok: false, status: 422, error: 'PREVIS_BLOCKING_REQUIRED', code: 'PREVIS_BLOCKING_REQUIRED',
        message: '预演/取景派发需要站位表（payload.blocking），无站位表不生成预演',
        finalPrompt, rawPrompt, sanitizeReport,
      };
    }
    const table = normalizeBlockingTable(blockingInput, {
      segmentId: String(payload.segmentId || blockingInput.segmentId || ''),
      sceneId: String(payload.sceneId || blockingInput.sceneId || ''),
    });
    const plan = normalizePrevisPlan(table, {
      durationSec: previsInput.durationSec ?? payload.segment?.durationSec ?? payload.durationSec,
      fps: previsInput.fps,
      width: previsInput.width, height: previsInput.height,
      walkKeyframes: previsInput.walkKeyframes,
      cameraKeyframes: previsInput.cameraKeyframes,
    });
    if (!plan.ok) {
      return {
        ok: false, status: 422, error: 'PREVIS_PLAN_INVALID', code: 'PREVIS_PLAN_INVALID',
        message: plan.errors.map((e) => e.message).join('；'),
        errors: plan.errors, finalPrompt, rawPrompt, sanitizeReport,
      };
    }
    const wantFraming = previsInput.framing !== false;
    const videoPath = String(previsInput.videoPath || previsInput.path || payload.previsVideoPath || '').trim();
    const videoUrl = String(previsInput.videoUrl || previsInput.url || '').trim();
    const wantVideo = previsInput.video === true || Boolean(videoPath || videoUrl);
    if (wantVideo && !videoPath && !videoUrl) {
      return {
        ok: false, status: 422, error: 'PREVIS_VIDEO_MISSING', code: 'PREVIS_VIDEO_MISSING',
        message: '预演视频派发需要已渲染 MP4（先 POST /api/previs/render 渲染，再带 previs.videoPath 派发），已阻断且未伪造',
        finalPrompt, rawPrompt, sanitizeReport,
      };
    }
    const order = Array.isArray(effectiveRawOrder) ? [...effectiveRawOrder] : [];
    let framingMeta = null;
    if (wantFraming) {
      const framing = framingReference(table);
      const existingIdx = order.findIndex((e) => e && typeof e === 'object' && e.type === 'framing_shot' && e.id === framing.id);
      if (existingIdx >= 0) order.splice(existingIdx, 1);
      // Slot 1 baseline; a storyboard sheet already bound at slot 1 keeps
      // its header semantics, framing follows it.
      const insertAt = order.length && order[0] && order[0].type === 'storyboard' ? 1 : 0;
      order.splice(insertAt, 0, {
        type: 'framing_shot', role: 'composition_reference', id: framing.id,
        name: framing.name, mimeType: framing.mimeType, dataUri: framing.dataUri,
        url: framing.dataUri,
      });
      const framingSlot = insertAt + 1;
      const characterSlots = {};
      order.forEach((e, i) => {
        if (e && typeof e === 'object' && (e.type === 'character' || e.type === 'character_card') && e.name) {
          characterSlots[String(e.name)] = i + 1;
        }
      });
      const declaration = compileCompositionDeclaration(table, {
        composition: framing.composition, framingSlot, characterSlots,
      });
      if (!finalPrompt.includes('【取景构图')) {
        finalPrompt = `${declaration}\n${finalPrompt}`;
      }
      framingMeta = {
        slot: framingSlot, id: framing.id, declaration,
        composition: framing.composition,
      };
      // Framing insertion shifts later slots: keep the blocking-map
      // declaration pointing at the map's real slot.
      if (blockingMeta && blockingMeta.mapSlot >= framingSlot) {
        const oldSlot = blockingMeta.mapSlot;
        blockingMeta.mapSlot = oldSlot + 1;
        blockingMeta.declaration = blockingMeta.declaration
          .replace(`站位俯视图见[图${oldSlot}]`, `站位俯视图见[图${oldSlot + 1}]`);
        finalPrompt = finalPrompt
          .replace(`站位俯视图见[图${oldSlot}]`, `站位俯视图见[图${oldSlot + 1}]`);
      }
    }
    let videoMeta = null;
    if (wantVideo) {
      const ref = previsVideoReference(table, plan, { path: videoPath, url: videoUrl });
      const existingIdx = order.findIndex((e) => e && typeof e === 'object' && e.type === 'previs_video' && e.id === ref.id);
      if (existingIdx >= 0) order.splice(existingIdx, 1);
      order.push({
        type: 'previs_video', role: 'previs_reference', id: ref.id,
        name: ref.name, mimeType: ref.mimeType,
        ...(videoPath ? { path: videoPath } : {}),
        ...(videoUrl ? { url: videoUrl } : {}),
      });
      const declaration = compilePrevisDeclaration(table, plan, { attachmentIndex: order.length });
      if (!finalPrompt.includes('【预演视频')) {
        finalPrompt = `${finalPrompt}\n${declaration}`;
      }
      videoMeta = {
        slot: order.length, id: ref.id, path: videoPath || null, url: videoUrl || null,
        durationSec: plan.durationSec, fps: plan.fps, frameCount: plan.frameCount,
        declaration,
      };
    }
    effectiveRawOrder = order;
    previsMeta = {
      segmentId: table.segmentId, sceneId: table.sceneId,
      plan: {
        durationSec: plan.durationSec, fps: plan.fps, frameCount: plan.frameCount,
        width: plan.width, height: plan.height,
        walkKeyframes: plan.walkKeyframes, cameraKeyframes: plan.cameraKeyframes,
      },
      framing: framingMeta, video: videoMeta,
    };
  }

  // Style reference image: typed reference riding dispatch beside the
  // style-pack text injection. Inserted after blocking/framing entries
  // and before previs_video so earlier slot declarations stay valid;
  // the previs declaration slot is renumbered when it shifts.
  let styleReferenceMeta = null;
  const styleRefInput = payload.styleReference ?? payload.styleReferences
    ?? payload.stylePackReference ?? null;
  if (styleRefInput !== null && styleRefInput !== undefined && styleRefInput !== false) {
    const normalized = normalizeStyleReference(styleRefInput);
    if (!normalized.ok) {
      return {
        ok: false, status: 422,
        error: normalized.error, code: normalized.code,
        message: normalized.message,
        finalPrompt, rawPrompt, sanitizeReport,
      };
    }
    const order = Array.isArray(effectiveRawOrder) ? [...effectiveRawOrder] : [];
    const existingIdx = order.findIndex((e) => e && typeof e === 'object'
      && e.type === 'style_reference' && e.id === normalized.reference.id);
    if (existingIdx >= 0) order.splice(existingIdx, 1);
    const previsIdx = order.findIndex((e) => e && typeof e === 'object' && e.type === 'previs_video');
    const insertAt = previsIdx >= 0 ? previsIdx : order.length;
    order.splice(insertAt, 0, normalized.reference);
    const slot = insertAt + 1;
    const declaration = compileStyleReferenceDeclaration(slot, {
      stylePackName: styleMeta ? styleMeta.stylePackName : '',
    });
    if (!finalPrompt.includes('【风格参考图')) {
      finalPrompt = `${finalPrompt}\n${declaration}`;
    }
    if (previsMeta && previsMeta.video && previsMeta.video.slot >= slot) {
      const oldSlot = previsMeta.video.slot;
      previsMeta.video.slot = oldSlot + 1;
      previsMeta.video.declaration = previsMeta.video.declaration
        .replace(`参考附件第${oldSlot}个`, `参考附件第${oldSlot + 1}个`);
      finalPrompt = finalPrompt
        .replace(`参考附件第${oldSlot}个`, `参考附件第${oldSlot + 1}个`);
    }
    effectiveRawOrder = order;
    styleReferenceMeta = {
      slot,
      id: normalized.reference.id,
      name: normalized.reference.name,
      declaration,
      extrasIgnored: normalized.extras,
      stylePackId: styleMeta ? styleMeta.stylePackId : null,
    };
  }

  // Hard validate {{ref N}} / [图N] slots against typed referenceOrder (NO provider whitelist)
  const fallbackForSlots = explicitReferences !== null ? explicitReferences : [];
  const refValidation = validateReferenceOrderSlots(finalPrompt, effectiveRawOrder, {
    references: fallbackForSlots,
    providerId: resolvedProviderId,
  });
  if (!refValidation.ok) {
    return {
      ok: false,
      status: 400,
      error: refValidation.error,
      code: refValidation.code,
      message: refValidation.message,
      violations: refValidation.violations,
      slots: refValidation.slots,
      referenceOrder: refValidation.referenceOrder,
      finalPrompt,
      rawPrompt,
      sanitizeReport,
    };
  }

  // Validate referenceAudioUrls + ttsVoiceIds so voice bindings enter dispatch honestly.
  const voiceCheck = validateVoiceDispatchInputs(payload, {
    dataDir: opts.dataDir || null,
    projectId: opts.projectId || null,
    ffprobeBin: opts.ffprobeBin,
    requireProbedAudio: opts.requireProbedAudio === true,
    minDurationSec: opts.minVoiceDurationSec,
    maxDurationSec: opts.maxVoiceDurationSec,
    requireVoiceBinding: opts.requireVoiceBinding === true,
  });
  if (!voiceCheck.ok) {
    return {
      ok: false,
      status: voiceCheck.status || 422,
      error: voiceCheck.error,
      code: voiceCheck.code,
      message: voiceCheck.message,
      ...(voiceCheck.details ? { details: voiceCheck.details } : {}),
      finalPrompt,
      rawPrompt,
      sanitizeReport,
    };
  }

  return {
    ok: true,
    rawPrompt,
    basePrompt,
    finalPrompt,
    entityTags,
    cameraSpecs,
    references,
    referenceOrder: refValidation.referenceOrder,
    explicitReferenceOrder: refValidation.explicitReferenceOrder,
    slots: refValidation.slots,
    referenceAudioUrls: voiceCheck.referenceAudioUrls,
    ttsVoiceIds: voiceCheck.ttsVoiceIds,
    voiceDispatch: voiceCheck.hasVoiceInputs
      ? {
          referenceAudioUrls: voiceCheck.referenceAudioUrls,
          ttsVoiceIds: voiceCheck.ttsVoiceIds,
          referenceAudioMeta: voiceCheck.referenceAudioMeta,
        }
      : null,
    inferredKind,
    lastFramePrompt: lastFramePrompt || null,
    image_prompt: imagePromptField || null,
    video_prompt: effectiveVideoPrompt || null,
    scriptMode,
    longVideoPrompt: longVideoPromptMeta,
    compiledProtocol,
    compiledValidation,
    longMeta,
    contractMeta,
    sanitizeReport,
    tailFrameRelay: tailFrameRelayMeta,
    storyboardMode,
    storyboardSheet: storyboardSheetMeta,
    style: styleMeta,
    blocking: blockingMeta,
    previs: previsMeta,
    styleReference: styleReferenceMeta,
    stylePackId: styleMeta ? styleMeta.stylePackId : null,
    stylePackVersion: styleMeta ? styleMeta.stylePackVersion : null,
    negativePrompt: styleMeta ? styleMeta.negativePrompt : '',
    warnings: [...contractMeta.warnings, ...styleWarnings, ...(blockingMeta ? blockingMeta.warnings : []), ...voiceCheck.warnings],
  };
}


const FORBIDDEN_ACCOUNT_KEY_RE = /(password|passwd|cookie|token|secret|credential|session|bearer|authorization)/i;

function getAccountsPath(dataDir) {
  return path.resolve(dataDir, 'bridge-accounts.json');
}

function defaultAccountsState() {
  return {
    activeAccountId: 'acc_0',
    accounts: [
      { id: 'acc_0', label: '账号 A', authUserIndex: 0, chromeProfileName: 'Default', cdpPort: 9222, status: 'ready', note: '主订阅账号', dispatchesToday: 0 },
      { id: 'acc_1', label: '账号 B', authUserIndex: 1, chromeProfileName: 'Profile 1', cdpPort: 9223, status: 'ready', note: '备用订阅账号', dispatchesToday: 0 },
    ],
  };
}

export function listBridgeAccounts(dataDir) {
  const file = getAccountsPath(dataDir);
  if (!fs.existsSync(file)) return { ok: true, ...defaultAccountsState() };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new SyntaxError('bridge-accounts.json root must be an object');
    }
    if (!Array.isArray(parsed.accounts) || parsed.accounts.length === 0) {
      return { ok: true, ...defaultAccountsState() };
    }
    return {
      ok: true,
      activeAccountId: parsed.activeAccountId || parsed.accounts[0].id,
      accounts: parsed.accounts,
    };
  } catch (err) {
    const backupPath = backupCorruptJsonFile(file);
    return {
      ok: false,
      status: 500,
      error: 'CORRUPT_JSON',
      code: 'CORRUPT_JSON',
      filePath: file,
      backupPath,
      message: `bridge-accounts.json 损坏，已备份至 ${path.basename(backupPath)} 且未清空原文件：${mediaErrorMessage(err)}`,
    };
  }
}

function saveAccountsState(dataDir, state) {
  atomicWriteJson(getAccountsPath(dataDir), state);
}

export function validateAccountSlot(input = {}) {
  if (!input || typeof input !== 'object') return { ok: false, error: 'INVALID_ACCOUNT_PAYLOAD' };
  for (const k of Object.keys(input)) {
    if (FORBIDDEN_ACCOUNT_KEY_RE.test(k)) {
      return { ok: false, error: `FORBIDDEN_SECRET_FIELD:${k}` };
    }
  }
  const idCheck = assertSafeSegment(input.id || `acc_${Date.now().toString(36)}`, 'accountId');
  if (!idCheck.ok) return idCheck;
  if (typeof input.authUserIndex === 'boolean' || input.authUserIndex === null || input.authUserIndex === '') {
    return { ok: false, error: 'INVALID_AUTH_USER_INDEX' };
  }
  const authIdx = input.authUserIndex === undefined ? 0 : Number(input.authUserIndex);
  if (!Number.isInteger(authIdx) || authIdx < 0 || authIdx > 9) {
    return { ok: false, error: 'INVALID_AUTH_USER_INDEX' };
  }
  let cdpPort = null;
  if (input.cdpPort !== undefined && input.cdpPort !== null && input.cdpPort !== '') {
    const portNum = Number(input.cdpPort);
    if (!Number.isInteger(portNum) || portNum < 9222 || portNum > 9299) {
      return { ok: false, error: 'INVALID_CDP_PORT' };
    }
    cdpPort = portNum;
  }
  const status = input.status === 'cooldown' ? 'cooldown' : 'ready';
  return {
    ok: true,
    account: {
      id: idCheck.value,
      label: String(input.label || `账号 /u/${authIdx}`).trim().slice(0, 40),
      authUserIndex: authIdx,
      chromeProfileName: String(input.chromeProfileName || `Profile ${authIdx}`).trim().slice(0, 60),
      cdpPort,
      status,
      note: String(input.note || '').trim().slice(0, 120),
      dispatchesToday: Math.max(0, Math.floor(Number(input.dispatchesToday || 0))),
      lastDispatchDate: String(input.lastDispatchDate || '').slice(0, 10) || new Date().toISOString().slice(0, 10),
    },
  };
}

export function upsertBridgeAccount(dataDir, input = {}) {
  const checked = validateAccountSlot(input);
  if (!checked.ok) return checked;
  const state = listBridgeAccounts(dataDir);
  if (!state.ok) return state;
  const idx = state.accounts.findIndex((a) => a.id === checked.account.id);
  if (idx >= 0) {
    state.accounts[idx] = { ...state.accounts[idx], ...checked.account };
  } else {
    state.accounts.push(checked.account);
  }
  saveAccountsState(dataDir, { activeAccountId: state.activeAccountId, accounts: state.accounts });
  const curActive = state.accounts.find((a) => a.id === state.activeAccountId);
  const warning = curActive && curActive.status === 'cooldown' ? 'ACTIVE_ACCOUNT_COOLDOWN' : null;
  const fallbackAcc = warning ? state.accounts.find((a) => a.status === 'ready' && a.id !== curActive.id) : null;
  return {
    ok: true,
    activeAccountId: state.activeAccountId,
    account: checked.account,
    accounts: state.accounts,
    warning,
    suggestedFallbackAccountId: fallbackAcc ? fallbackAcc.id : null,
  };
}

export function setActiveBridgeAccount(dataDir, accountId) {
  const state = listBridgeAccounts(dataDir);
  if (!state.ok) return state;
  const found = state.accounts.find((a) => a.id === accountId);
  if (!found) return { ok: false, error: `UNKNOWN_ACCOUNT:${accountId}` };
  saveAccountsState(dataDir, { activeAccountId: found.id, accounts: state.accounts });
  return { ok: true, activeAccountId: found.id, account: found, accounts: state.accounts };
}

export function buildAccountRoutedUrl(baseUrl, authUserIndex = 0, providerId = '') {
  const idx = Math.max(0, Math.min(9, Math.floor(Number(authUserIndex) || 0)));
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return baseUrl;
  }
  if (parsed.hostname.includes('gemini.google.com') || providerId === 'nano-banana-3-web' || providerId === 'veo-web') {
    const cleanPath = parsed.pathname.replace(/^\/u\/\d+(?=\/|$)/, '') || '/app';
    parsed.pathname = `/u/${idx}${cleanPath.startsWith('/') ? cleanPath : '/' + cleanPath}`;
    return parsed.toString();
  }
  parsed.searchParams.set('authuser', String(idx));
  return parsed.toString();
}

export function dispatchBridgeJob(dataDir, projectId, payload = {}, env = process.env, opts = {}) {
  const dirs = getBridgeDirs(dataDir, projectId);
  if (!dirs.ok) return dirs;

  // P1-7: Recovery guard — if resumeJobId points to a job with external handle or expired download URL,
  // return poll_status_only and NEVER resubmit generation.
  if (payload.resumeJobId) {
    const rec = planBridgeRecovery(dataDir, dirs.projectId, payload.resumeJobId);
    if (rec.ok && !rec.resubmitAllowed) {
      appendBridgeTaskLog(dataDir, dirs.projectId, payload.resumeJobId, {
        event: 'recovery_poll_only_blocked_resubmit',
        action: rec.action,
        reason: rec.reason,
        externalTaskUrl: rec.externalTaskUrl || '',
      });
      return {
        ok: true,
        status: rec.action,
        duplicate: true,
        resubmitted: false,
        resubmitAllowed: false,
        action: rec.action,
        reason: rec.reason,
        jobId: payload.resumeJobId,
        externalTaskUrl: rec.externalTaskUrl,
        externalHandle: rec.externalHandle,
        externalTaskId: rec.externalTaskId,
      };
    }
  }

  const nodeCheck = assertSafeSegment(payload.nodeId || 'node_1', 'nodeId');
  if (!nodeCheck.ok) return nodeCheck;

  const providerId = String(payload.providerId || 'nano-banana-3-web');
  const resolved = resolveWebBridgeProvider(providerId, env);
  if (!resolved.ok) return resolved;

  const accState = listBridgeAccounts(dataDir);
  if (!accState.ok) return accState;
  const reqAccId = payload.accountId ? String(payload.accountId) : accState.activeAccountId;
  const activeAcc = accState.accounts.find((a) => a.id === reqAccId) || accState.accounts[0] || { id: 'acc_0', label: '账号 A', authUserIndex: 0, cdpPort: 9222, status: 'ready', dispatchesToday: 0 };
  const routedUrl = buildAccountRoutedUrl(resolved.targetUrl, activeAcc.authUserIndex, resolved.providerId);

  const jobId = `wb_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const jobCheck = assertSafeSegment(jobId, 'jobId');
  if (!jobCheck.ok) return jobCheck;

  const ext = String(payload.expectedExt || resolved.meta.defaultExt || 'png').replace(/^\./, '').toLowerCase();
  if (!ALLOWED_INBOX_EXTS.has(`.${ext}`)) {
    return { ok: false, error: `DISALLOWED_EXT:.${ext}` };
  }

  const expectedFilename = `${nodeCheck.value}__${jobCheck.value}.${ext}`;
  const targetId = String(payload.targetId || nodeCheck.value).trim();
  const basisHash = String(payload.basisHash ?? payload.preview?.basisHash ?? '').trim();

  const prepared = prepareBridgeDispatchPrompt(payload, resolved.providerId, ext, {
    ...opts,
    dataDir,
    projectId: dirs.projectId,
    styleState: opts.styleState || loadStyleStateSafe(dataDir, dirs.projectId) || {},
  });
  if (!prepared.ok) {
    return prepared;
  }
  const {
    rawPrompt,
    finalPrompt,
    entityTags,
    cameraSpecs,
    references,
    referenceOrder,
    explicitReferenceOrder,
    referenceAudioUrls = [],
    ttsVoiceIds = [],
    voiceDispatch = null,
    lastFramePrompt,
    image_prompt: imagePromptField,
    video_prompt: videoPromptField,
    compiledProtocol,
    compiledValidation,
    longMeta,
    contractMeta,
    sanitizeReport,
    tailFrameRelay,
    storyboardMode,
    storyboardSheet,
    scriptMode,
    longVideoPrompt,
    style: styleMeta,
    warnings: preparedWarnings,
  } = prepared;
  const allWarnings = Array.isArray(preparedWarnings) ? preparedWarnings : contractMeta.warnings;

  const params = buildBridgeDispatchParams({ ext, cameraSpecs, params: payload.params });
  const hashParams = (referenceAudioUrls.length > 0 || ttsVoiceIds.length > 0)
    ? {
        ...params,
        ...(referenceAudioUrls.length > 0 ? { referenceAudioUrls } : {}),
        ...(ttsVoiceIds.length > 0 ? { ttsVoiceIds } : {}),
      }
    : params;
  const inputHash = payload.inputHash
    ? String(payload.inputHash).trim()
    : computeInputHash({
        targetId,
        prompt: finalPrompt,
        model: resolved.providerId,
        protocol: 'web_bridge',
        basisHash,
        references,
        params: hashParams,
        ...(explicitReferenceOrder || referenceOrder.length > 0 ? { referenceOrder } : {}),
      });

  // P0-3: (targetId, inputHash) in-flight deduplication before writing outbox (under unified receipts lock)
  const lockedDispatch = withReceiptsLockSync(dataDir, dirs.projectId, () => {
    const ledgerLoaded = loadReceiptsLedger(dataDir, dirs.projectId);
    if (!ledgerLoaded.ok) return ledgerLoaded;
    const out = dispatchTarget(
      ledgerLoaded.ledger,
      {
        targetId,
        inputHash,
        basisHash,
        currentBasisHash: payload.currentBasisHash ? String(payload.currentBasisHash).trim() : '',
        prompt: finalPrompt,
        model: resolved.providerId,
        protocol: 'web_bridge',
        references,
        params,
        preview: {
          ...(payload.preview && typeof payload.preview === 'object' ? payload.preview : {}),
          warnings: allWarnings,
          contractValidation: contractMeta.contractValidation,
          negativePromptApplied: contractMeta.negativePromptApplied,
        },
        blocked: payload.blocked,
        blockReason: payload.blockReason,
      },
      {
        now: Date.now(),
        requireBasisHash: Boolean(payload.requireBasisHash),
        requireMatchingBasis: Boolean(payload.requireMatchingBasis),
      }
    );
    saveReceiptsLedger(dataDir, dirs.projectId, out.ledger);
    return { ok: true, dispatchOut: out };
  });
  if (!lockedDispatch.ok) return lockedDispatch;
  const rcpt = lockedDispatch.dispatchOut.receipt;

  if (rcpt.status === 'duplicate') {
    const originalJob = findOutboxJobByReceiptId(dirs.outboxDir, rcpt.duplicateOf);
    return {
      ok: true,
      status: 'duplicate',
      duplicate: true,
      deduplicated: true,
      reason: rcpt.reason,
      receiptId: rcpt.receiptId,
      duplicateOf: rcpt.duplicateOf,
      originalReceiptId: rcpt.duplicateOf,
      targetId,
      inputHash,
      basisHash: basisHash || null,
      rawPrompt,
      finalPrompt,
      referenceOrder,
      referenceAudioUrls,
      ttsVoiceIds,
      voiceDispatch,
      sanitizeReport,
      compiledProtocol,
      compiledValidation,
      lastFramePrompt,
      receipt: rcpt,
      job: originalJob,
      targetUrl: originalJob?.targetUrl || routedUrl,
      expectedFilename: originalJob?.expectedFilename || null,
      inboxDir: dirs.inboxDir,
      warnings: allWarnings,
      contractValidation: contractMeta.contractValidation,
      negativePromptApplied: contractMeta.negativePromptApplied,
      antiSplitNegativePrompt: contractMeta.antiSplitNegativePrompt,
    };
  }

  if (rcpt.status === 'blocked') {
    return {
      ok: false,
      status: 'blocked',
      error: rcpt.reason || 'DISPATCH_BLOCKED',
      reason: rcpt.reason,
      receiptId: rcpt.receiptId,
      targetId,
      inputHash,
      basisHash: basisHash || null,
      rawPrompt,
      finalPrompt,
      referenceOrder,
      sanitizeReport,
      receipt: rcpt,
      diagnostics: rcpt.diagnostics,
      warnings: allWarnings,
      contractValidation: contractMeta.contractValidation,
    };
  }

  // Strictly zero secrets persisted in outbox JSON
  const job = {
    schema: 'reelnode-web-bridge-job/v1',
    jobId: jobCheck.value,
    projectId: dirs.projectId,
    nodeId: nodeCheck.value,
    targetId,
    receiptId: rcpt.receiptId,
    inputHash,
    basisHash: basisHash || null,
    providerId: resolved.providerId,
    providerLabel: resolved.meta.label,
    mode: 'WEB_BRIDGE',
    requiresApiKey: false,
    targetUrl: routedUrl,
    accountId: activeAcc.id,
    accountLabel: activeAcc.label,
    authUserIndex: activeAcc.authUserIndex,
    cdpEndpoint: activeAcc.cdpPort ? `http://127.0.0.1:${activeAcc.cdpPort}` : null,
    status: 'dispatched',
    prompt: finalPrompt,
    finalPrompt,
    rawPrompt,
    entityTags,
    referenceOrder,
    ...(referenceAudioUrls.length > 0 ? { referenceAudioUrls } : {}),
    ...(ttsVoiceIds.length > 0 ? { ttsVoiceIds } : {}),
    ...(voiceDispatch ? { voiceDispatch } : {}),
    cameraSpecs,
    expectedFilename,
    ...(lastFramePrompt ? { lastFramePrompt } : {}),
    ...(imagePromptField ? { image_prompt: imagePromptField } : {}),
    ...(videoPromptField ? { video_prompt: videoPromptField } : {}),
    ...(compiledProtocol ? { compiledProtocol, compiledValidation } : {}),
    ...(longMeta ? { longMeta } : {}),
    ...(tailFrameRelay ? { tailFrameRelay } : {}),
    ...(storyboardSheet ? { storyboardMode, storyboardSheet, firstFrame: null } : {}),
    scriptMode: scriptMode || 'field',
    ...(prepared.blocking ? { blocking: prepared.blocking } : {}),
    ...(prepared.previs ? { previs: prepared.previs } : {}),
    ...(prepared.styleReference ? { styleReference: prepared.styleReference } : {}),
    ...(longVideoPrompt ? { longVideoPrompt } : {}),
    ...(payload.externalTaskUrl ? { externalTaskUrl: sanitizeLogUrl(payload.externalTaskUrl) } : {}),
    ...(payload.externalHandle ? { externalHandle: maskSecrets(String(payload.externalHandle)) } : {}),
    ...(payload.externalTaskId ? { externalTaskId: maskSecrets(String(payload.externalTaskId)) } : {}),
    ...(payload.expectedSha256 ? { expectedSha256: String(payload.expectedSha256).trim().toLowerCase() } : {}),
    sanitizeReport,
    savedPrompt: rawPrompt,
    shotId: payload.shotId ? String(payload.shotId) : null,
    assetKind: styleMeta ? styleMeta.assetKind : String(payload.assetKind || payload.targetKind || ''),
    stylePackId: styleMeta ? styleMeta.stylePackId : null,
    stylePackVersion: styleMeta ? styleMeta.stylePackVersion : null,
    stylePackName: styleMeta ? styleMeta.stylePackName : null,
    styleSource: styleMeta ? styleMeta.styleSource : null,
    styleInjectionMode: styleMeta ? styleMeta.injectionMode : null,
    negativePrompt: styleMeta ? styleMeta.negativePrompt : '',
    avoid: styleMeta ? styleMeta.avoid : '',
    style_changed: false,
    stale: false,
    staleReasons: [],
    negativePromptApplied: contractMeta.negativePromptApplied,
    antiSplitNegativePrompt: contractMeta.antiSplitNegativePrompt || null,
    contractValidation: contractMeta.contractValidation,
    warnings: allWarnings,
    createdAt: new Date().toISOString(),
  };

  ensureDir(dirs.outboxDir);
  ensureDir(dirs.inboxDir);
  const outPath = path.join(dirs.outboxDir, `${job.jobId}.json`);
  atomicWriteJson(outPath, job);
  appendBridgeTaskLog(dataDir, dirs.projectId, job.jobId, {
    event: 'job_dispatched',
    providerId: job.providerId,
    targetUrl: job.targetUrl,
    externalTaskUrl: job.externalTaskUrl || '',
    sanitizeMode: sanitizeReport.mode,
    sanitizeHits: sanitizeReport.totalHits || 0,
    tailFrameRelayStatus: tailFrameRelay ? tailFrameRelay.status : null,
  });
  if (activeAcc && accState.accounts.some((a) => a.id === activeAcc.id)) {
    const today = new Date().toISOString().slice(0, 10);
    const nextAccounts = accState.accounts.map((a) => {
      if (a.id !== activeAcc.id) return a;
      const baseCount = a.lastDispatchDate === today ? Number(a.dispatchesToday || 0) : 0;
      return { ...a, dispatchesToday: baseCount + 1, lastDispatchDate: today };
    });
    saveAccountsState(dataDir, { activeAccountId: accState.activeAccountId, accounts: nextAccounts });
  }

  const clipboardText = formatClipboardPrompt({
    providerLabel: job.providerLabel,
    finalPrompt,
    contractsAlreadyApplied: true,
    entityTags,
    cameraSpecs,
    expectedFilename,
    warnings: allWarnings,
  });

  return {
    ok: true,
    status: 'accepted',
    receiptId: rcpt.receiptId,
    targetId,
    inputHash,
    basisHash: basisHash || null,
    rawPrompt,
    finalPrompt,
    referenceOrder,
    referenceAudioUrls,
    ttsVoiceIds,
    voiceDispatch,
    sanitizeReport,
    compiledProtocol,
    compiledValidation,
    lastFramePrompt,
    tailFrameRelay,
    storyboardMode,
    storyboardSheet,
    scriptMode: scriptMode || 'field',
    longVideoPrompt: longVideoPrompt || null,
    blocking: prepared.blocking || null,
    previs: prepared.previs || null,
    styleReference: prepared.styleReference || null,
    video_prompt: videoPromptField || null,
    receipt: rcpt,
    job,
    targetUrl: job.targetUrl,
    expectedFilename,
    clipboardText,
    inboxDir: dirs.inboxDir,
    negativePromptApplied: contractMeta.negativePromptApplied,
    antiSplitNegativePrompt: contractMeta.antiSplitNegativePrompt,
    contractValidation: contractMeta.contractValidation,
    warnings: allWarnings,
    style: styleMeta,
    stylePackId: styleMeta ? styleMeta.stylePackId : null,
    stylePackVersion: styleMeta ? styleMeta.stylePackVersion : null,
    negativePrompt: styleMeta ? styleMeta.negativePrompt : '',
  };
}

export function listBridgeJobs(dataDir, projectId) {
  const dirs = getBridgeDirs(dataDir, projectId);
  if (!dirs.ok) return dirs;
  ensureDir(dirs.outboxDir);
  ensureDir(dirs.inboxDir);

  const jobs = [];
  for (const name of fs.readdirSync(dirs.outboxDir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dirs.outboxDir, name), 'utf-8'));
      jobs.push(raw);
    } catch {
      // skip corrupt job file
    }
  }
  jobs.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  // 画风过期标记：与当前生效画风比对，不自动重生
  const styleState = loadStyleStateSafe(dataDir, dirs.projectId);
  const annotatedJobs = jobs.map((job) => {
    const current = resolveDispatchStylePack(styleState || {}, { shotId: job.shotId || '' }).pack;
    // 画风过期并入统一 stale 全链字段（产物/job 一处看全，不自动重生）
    return annotateArtifactStaleness(annotateStyleStaleness(job, current));
  });
  const staleCount = annotatedJobs.filter((j) => j.style_changed).length;
  const staleTotalCount = annotatedJobs.filter((j) => j.stale).length;
  const inboxFiles = fs.readdirSync(dirs.inboxDir).filter((f) => ALLOWED_INBOX_EXTS.has(path.extname(f).toLowerCase()));
  return {
    ok: true, projectId: dirs.projectId, jobs: annotatedJobs, inboxFiles,
    staleStyleCount: staleCount,
    staleCount: staleTotalCount,
    currentStylePackId: resolveDispatchStylePack(styleState || {}).pack.id,
  };
}

export function scanBridgeInbox(dataDir, store, projectId, options = {}) {
  const dirs = getBridgeDirs(dataDir, projectId);
  if (!dirs.ok) return dirs;
  ensureDir(dirs.outboxDir);
  ensureDir(dirs.inboxDir);

  const realInbox = fs.realpathSync(dirs.inboxDir);
  const proj = store.get(dirs.projectId) || { id: dirs.projectId, nodes: [], edges: [], revision: 0 };
  const nodes = Array.isArray(proj.nodes) ? [...proj.nodes] : [];
  let keptCount = 0;
  let candidatesCount = 0;
  const ingested = [];
  const skipped = [];

  const scanLockResult = withReceiptsLockSync(dataDir, dirs.projectId, () => {
    const ledgerLoaded = loadReceiptsLedger(dataDir, dirs.projectId);
    if (!ledgerLoaded.ok) return ledgerLoaded;
    let ledger = ledgerLoaded.ledger;
    let ledgerDirty = false;

    for (const entry of fs.readdirSync(dirs.inboxDir)) {
      const segCheck = assertSafeSegment(entry, 'filename');
      if (!segCheck.ok) {
        skipped.push({ file: entry, reason: segCheck.error });
        continue;
      }
      const ext = path.extname(entry).toLowerCase();
      if (!ALLOWED_INBOX_EXTS.has(ext)) {
        skipped.push({ file: entry, reason: 'DISALLOWED_EXT' });
        continue;
      }

      const candidatePath = path.join(dirs.inboxDir, entry);
      let realCandidate;
      try {
        realCandidate = fs.realpathSync(candidatePath);
      } catch {
        skipped.push({ file: entry, reason: 'UNREADABLE' });
        continue;
      }
      if (!realCandidate.startsWith(realInbox + path.sep)) {
        skipped.push({ file: entry, reason: 'SYMLINK_ESCAPE' });
        continue;
      }
      const stat = fs.statSync(realCandidate);
      if (!stat.isFile()) {
        continue;
      }
      if (stat.size === 0) {
        skipped.push({ file: entry, reason: 'EMPTY_FILE' });
        continue;
      }

      const baseName = path.basename(entry, ext);
      const match = /^([A-Za-z0-9_-]+)__(wb_[A-Za-z0-9_-]+)$/.exec(baseName);
      if (!match) {
        skipped.push({ file: entry, reason: 'PATTERN_MISMATCH' });
        continue;
      }
      const [, nodeId, jobId] = match;
      const jobFile = path.join(dirs.outboxDir, `${jobId}.json`);
      let jobMeta = null;
      if (fs.existsSync(jobFile)) {
        try {
          jobMeta = JSON.parse(fs.readFileSync(jobFile, 'utf-8'));
        } catch {
          jobMeta = null;
        }
      }

      let node = nodes.find((n) => n.id === nodeId);
      if (!node) {
        if (options.strictNodeMatch) {
          skipped.push({ file: entry, reason: 'NODE_NOT_FOUND' });
          continue;
        }
        node = { id: nodeId, type: ['.mp4', '.mov', '.webm'].includes(ext) ? 'video' : 'image', title: nodeId, data: { takes: [] } };
        nodes.push(node);
      }
      if (!node.data) node.data = {};
      if (!Array.isArray(node.data.takes)) node.data.takes = [];

      const already = node.data.takes.some((t) => t.filename === entry);
      if (already) continue;

      const fileSha256 = safeFileSha256(realCandidate);
      const expectedSha = jobMeta?.expectedSha256
        ? String(jobMeta.expectedSha256).trim().toLowerCase()
        : (options.expectedSha256ByFile?.[entry] ? String(options.expectedSha256ByFile[entry]).trim().toLowerCase() : '');
      if (expectedSha && expectedSha !== fileSha256) {
        skipped.push({ file: entry, reason: 'SHA256_MISMATCH', expectedSha256: expectedSha, actualSha256: fileSha256 });
        appendBridgeTaskLog(dataDir, dirs.projectId, jobId, {
          event: 'inbox_sha256_mismatch',
          file: entry,
          expectedSha256: expectedSha,
          actualSha256: fileSha256,
        });
        continue;
      }

      const targetId = String(jobMeta?.targetId || nodeId).trim();
      const submittedBasisHash = String(jobMeta?.basisHash || '').trim();
      const currentBasisHash = String(
        (options.currentBasisHashes && (options.currentBasisHashes[targetId] ?? options.currentBasisHashes[nodeId]))
        ?? options.currentBasisHash
        ?? node.data?.basisHash
        ?? node.basisHash
        ?? ''
      ).trim();
      const resultBasisHash = String(
        (options.resultBasisHashes && (options.resultBasisHashes[jobId] ?? options.resultBasisHashes[targetId] ?? options.resultBasisHashes[nodeId]))
        ?? submittedBasisHash
      ).trim();

      const takeId = `take_${jobId}`;
      const mediaUrl = `/api/media/${dirs.projectId}/bridge/inbox/${entry}`;
      const ingestedAt = new Date().toISOString();

      const settled = settleGenerationResult(ledger, {
        targetId,
        inputHash: jobMeta?.inputHash || '',
        receiptId: jobMeta?.receiptId || '',
        outputId: takeId,
        status: 'succeeded',
        submittedBasisHash,
        resultBasisHash,
        currentBasisHash,
        promoteToKeep: options.promoteToKeep !== false,
        artifact: {
          jobId,
          nodeId,
          filename: entry,
          mediaUrl,
          providerId: jobMeta?.providerId || 'web-bridge',
        },
        now: Date.now(),
      });
      ledger = settled.ledger;
      ledgerDirty = true;

      const isCandidateOnly = settled.disposition === 'candidate_only';
      const isBasisMismatch = settled.reason === 'BASIS_MISMATCH';

      const take = {
        id: takeId,
        source: 'WEB_BRIDGE',
        providerId: jobMeta?.providerId || 'web-bridge',
        jobId,
        receiptId: settled.receipt.receiptId,
        filename: entry,
        sha256: fileSha256,
        mediaUrl,
        ingestedAt,
        disposition: settled.disposition,
        promotedToKeep: settled.promotedToKeep,
        basisMismatch: isBasisMismatch,
        mismatchReason: isBasisMismatch ? 'BASIS_MISMATCH' : null,
        submittedBasisHash: submittedBasisHash || null,
        currentBasisHash: currentBasisHash || null,
      };
      node.data.takes.push(take);

      if (settled.promotedToKeep) {
        node.data.activeTakeId = take.id;
        node.data.keptTakeId = take.id;
        keptCount += 1;
      } else {
        if (!Array.isArray(node.data.candidates)) node.data.candidates = [];
        node.data.candidates.push({
          takeId: take.id,
          jobId,
          filename: entry,
          receiptId: settled.receipt.receiptId,
          reason: settled.reason,
          submittedBasisHash: submittedBasisHash || null,
          currentBasisHash: currentBasisHash || null,
          recordedAt: ingestedAt,
        });
        if (isCandidateOnly) candidatesCount += 1;
      }

      if (jobMeta) {
        jobMeta.status = settled.promotedToKeep ? 'ingested' : 'candidate_only';
        jobMeta.disposition = settled.disposition;
        jobMeta.settleReason = settled.reason;
        jobMeta.settlementReceiptId = settled.receipt.receiptId;
        jobMeta.ingestedFile = entry;
        jobMeta.ingestedSha256 = fileSha256;
        jobMeta.ingestedAt = ingestedAt;
        atomicWriteJson(jobFile, jobMeta);
      }

      ingested.push({
        nodeId,
        targetId,
        jobId,
        filename: entry,
        take,
        disposition: settled.disposition,
        promotedToKeep: settled.promotedToKeep,
        preservedExistingKeep: settled.preservedExistingKeep,
        reason: settled.reason,
        settlementReceiptId: settled.receipt.receiptId,
      });
    }

    if (ledgerDirty) {
      const saved = saveReceiptsLedger(dataDir, dirs.projectId, ledger);
      if (saved && !saved.ok) return saved;
    }
    return { ok: true };
  });
  if (!scanLockResult || !scanLockResult.ok) return scanLockResult;

  let newRevision = Number(proj.revision || 0);
  if (ingested.length > 0) {
    newRevision += 1;
    const nextProj = { ...proj, id: dirs.projectId, nodes, revision: newRevision };
    if (typeof store.set === 'function') {
      store.set(dirs.projectId, nextProj);
    } else if (typeof store.save === 'function') {
      store.save(dirs.projectId, nextProj);
    }
  }

  return {
    ok: true,
    projectId: dirs.projectId,
    ingestedCount: ingested.length,
    keptCount,
    candidatesCount,
    ingested,
    skipped,
    revision: newRevision,
  };
}


export function selectNextAvailableAccount(accounts = [], strategy = 'least-dispatched', nowDate = new Date().toISOString().slice(0, 10)) {
  const ready = (Array.isArray(accounts) ? accounts : []).filter((a) => a && a.status !== 'cooldown');
  if (ready.length === 0) {
    return { ok: false, error: 'ALL_ACCOUNTS_COOLDOWN' };
  }
  const effectiveCount = (a) => (a.lastDispatchDate === nowDate ? Number(a.dispatchesToday || 0) : 0);
  if (strategy === 'first-ready') {
    return { ok: true, account: ready[0], effectiveDispatches: effectiveCount(ready[0]) };
  }
  // Default: least-dispatched (tie-break by authUserIndex)
  const sorted = [...ready].sort((a, b) => {
    const diff = effectiveCount(a) - effectiveCount(b);
    if (diff !== 0) return diff;
    return Number(a.authUserIndex || 0) - Number(b.authUserIndex || 0);
  });
  return { ok: true, account: sorted[0], effectiveDispatches: effectiveCount(sorted[0]) };
}

export function dispatchBridgeBatch(dataDir, projectId, jobs = [], options = {}, env = process.env) {
  if (!Array.isArray(jobs) || jobs.length === 0) {
    return { ok: false, error: 'EMPTY_BATCH' };
  }
  const shouldVerifyConfirm = options.requireConfirmCode === true
    || options.confirmCode !== undefined
    || options.expectedBatch !== undefined;
  let confirmVerification = null;
  if (shouldVerifyConfirm) {
    let computedTargets = null;
    if (!(options.expectedBatch && typeof options.expectedBatch === 'object')) {
      computedTargets = [];
      for (const j of jobs) {
        const targetId = String(j.targetId || j.nodeId || 'node_1').trim();
        const basisHash = String(j.basisHash ?? j.preview?.basisHash ?? '').trim();
        const providerId = String(j.providerId || 'nano-banana-3-web');
        const resolved = resolveWebBridgeProvider(providerId, env);
        if (!resolved.ok) {
          return {
            ok: false,
            status: 'blocked',
            error: resolved.error,
            dispatchedCount: 0,
            duplicateCount: 0,
            results: [],
          };
        }
        const ext = String(j.expectedExt || resolved.meta.defaultExt || 'png').replace(/^\./, '').toLowerCase();
        const prepared = prepareBridgeDispatchPrompt(j, resolved.providerId, ext, {
          humanConfirmationVerified: options.humanConfirmationVerified === true,
          dataDir,
          projectId,
          styleState: loadStyleStateSafe(dataDir, projectId) || {},
        });
        if (!prepared.ok) {
          return {
            ...prepared,
            status: 'blocked',
            dispatchedCount: 0,
            duplicateCount: 0,
            results: [],
          };
        }
        const batchParams = buildBridgeDispatchParams({
          ext,
          cameraSpecs: prepared.cameraSpecs,
          params: j.params,
        });
        const batchRefAudios = Array.isArray(prepared.referenceAudioUrls) ? prepared.referenceAudioUrls : [];
        const batchVoiceIds = Array.isArray(prepared.ttsVoiceIds) ? prepared.ttsVoiceIds : [];
        const batchHashParams = (batchRefAudios.length > 0 || batchVoiceIds.length > 0)
          ? {
              ...batchParams,
              ...(batchRefAudios.length > 0 ? { referenceAudioUrls: batchRefAudios } : {}),
              ...(batchVoiceIds.length > 0 ? { ttsVoiceIds: batchVoiceIds } : {}),
            }
          : batchParams;
        const inputHash = j.inputHash
          ? String(j.inputHash).trim()
          : computeInputHash({
              targetId,
              prompt: prepared.finalPrompt,
              model: resolved.providerId,
              protocol: 'web_bridge',
              basisHash,
              references: prepared.references,
              params: batchHashParams,
              ...(prepared.explicitReferenceOrder || prepared.referenceOrder.length > 0 ? { referenceOrder: prepared.referenceOrder } : {}),
            });
        computedTargets.push({
          targetId,
          inputHash,
          basisHash,
          model: resolved.providerId,
          protocol: 'web_bridge',
          prompt: prepared.finalPrompt,
        });
      }
    }
    const batchSpec = options.expectedBatch && typeof options.expectedBatch === 'object'
      ? options.expectedBatch
      : {
          batchId: options.batchId || '',
          scope: options.scope || 'batch_generate',
          expiresAt: options.expiresAt ?? null,
          nonce: options.nonce || '',
          targets: computedTargets,
        };
    confirmVerification = verifyBatchConfirmCode(options.confirmCode, batchSpec, { now: Date.now() });
    if (!confirmVerification.valid) {
      return {
        ok: false,
        status: 'blocked',
        error: confirmVerification.reason,
        confirmVerification,
        dispatchedCount: 0,
        duplicateCount: 0,
        results: [],
      };
    }
  }

  const strategy = String(options.strategy || 'least-dispatched');
  const results = [];
  const allWarnings = [];
  let dispatchedCount = 0;
  let duplicateCount = 0;
  for (const jobPayload of jobs) {
    const accState = listBridgeAccounts(dataDir);
    if (!accState.ok) return accState;
    const picked = selectNextAvailableAccount(accState.accounts, strategy);
    if (!picked.ok) {
      return {
        ok: false,
        error: picked.error,
        dispatchedCount,
        duplicateCount,
        warnings: allWarnings,
        results,
      };
    }
    const res = dispatchBridgeJob(
      dataDir,
      projectId,
      { ...jobPayload, accountId: jobPayload.accountId || picked.account.id },
      env,
      { humanConfirmationVerified: options.humanConfirmationVerified === true }
    );
    if (!res.ok) {
      return {
        ok: false,
        ...(Number.isInteger(res.status) ? { status: res.status } : {}),
        ...(res.code ? { code: res.code } : {}),
        ...(res.message ? { message: res.message } : {}),
        error: res.error,
        dispatchedCount,
        duplicateCount,
        warnings: allWarnings,
        results,
      };
    }
    const itemWarnings = Array.isArray(res.warnings) ? res.warnings : [];
    for (const w of itemWarnings) {
      allWarnings.push({ ...w, targetId: res.targetId, nodeId: jobPayload.nodeId || null });
    }
    if (res.status === 'duplicate') {
      duplicateCount += 1;
      results.push({
        status: 'duplicate',
        duplicate: true,
        receiptId: res.receiptId,
        duplicateOf: res.duplicateOf,
        jobId: res.job?.jobId || null,
        nodeId: jobPayload.nodeId || null,
        targetId: res.targetId,
        inputHash: res.inputHash,
        finalPrompt: res.finalPrompt,
        rawPrompt: res.rawPrompt,
        referenceOrder: res.referenceOrder,
        referenceAudioUrls: res.referenceAudioUrls,
        ttsVoiceIds: res.ttsVoiceIds,
        sanitizeReport: res.sanitizeReport,
        expectedFilename: res.expectedFilename || null,
        negativePromptApplied: res.negativePromptApplied,
        contractValidation: res.contractValidation,
        warnings: itemWarnings,
      });
      continue;
    }
    dispatchedCount += 1;
    results.push({
      status: 'accepted',
      receiptId: res.receiptId,
      targetId: res.targetId,
      inputHash: res.inputHash,
      finalPrompt: res.finalPrompt,
      rawPrompt: res.rawPrompt,
      referenceOrder: res.referenceOrder,
      referenceAudioUrls: res.referenceAudioUrls,
      ttsVoiceIds: res.ttsVoiceIds,
      sanitizeReport: res.sanitizeReport,
      jobId: res.job.jobId,
      nodeId: res.job.nodeId,
      accountId: res.job.accountId,
      accountLabel: res.job.accountLabel,
      routedUrl: res.targetUrl,
      expectedFilename: res.expectedFilename,
      clipboardText: res.clipboardText,
      negativePromptApplied: res.negativePromptApplied,
      antiSplitNegativePrompt: res.antiSplitNegativePrompt,
      contractValidation: res.contractValidation,
      warnings: itemWarnings,
    });
  }
  return { ok: true, projectId, strategy, dispatchedCount, duplicateCount, confirmVerification, warnings: allWarnings, results };
}

/**
 * 异步包装器：通过 Promise 队列互斥锁 + 非阻塞文件锁执行（零 Atomics.wait）。
 */
export async function dispatchBridgeJobAsync(dataDir, projectId, payload = {}, env = process.env, opts = {}) {
  return withReceiptsLockAsync(dataDir, projectId, () => dispatchBridgeJob(dataDir, projectId, payload, env, opts));
}

export async function settleBridgeReceiptAsync(dataDir, projectId, receiptId, payload = {}) {
  return withReceiptsLockAsync(dataDir, projectId, () => settleBridgeReceipt(dataDir, projectId, receiptId, payload));
}

export async function scanBridgeInboxAsync(dataDir, store, projectId, options = {}) {
  return withReceiptsLockAsync(dataDir, projectId, () => scanBridgeInbox(dataDir, store, projectId, options));
}

export async function dispatchBridgeBatchAsync(dataDir, projectId, jobs = [], options = {}, env = process.env) {
  return withReceiptsLockAsync(dataDir, projectId, () => dispatchBridgeBatch(dataDir, projectId, jobs, options, env));
}

/**
 * R101C 接线入口（供 server/index.mjs 路由调用，fail-closed、脱敏、真正走异步锁）：
 * 所有涉及人工确认的操作均只信任 opts.humanConfirmationVerified === true（严禁从请求体透传）。
 */
export async function handleBridgeRecoveryPlan(dataDir, projectId, jobId) {
  const dirs = getBridgeDirs(dataDir, projectId);
  if (!dirs.ok) return { ok: false, status: 400, error: dirs.error };
  const jobCheck = assertSafeSegment(jobId, 'jobId');
  if (!jobCheck.ok) return { ok: false, status: 400, error: jobCheck.error };
  return withReceiptsLockAsync(dataDir, dirs.projectId, () => {
    const plan = planBridgeRecovery(dataDir, dirs.projectId, jobCheck.value);
    if (!plan.ok) return { ...plan, status: plan.status || 400 };
    return { ...plan, status: 200, projectId: dirs.projectId, jobId: jobCheck.value };
  });
}

export async function handleBridgeExternalHandle(dataDir, projectId, jobId, payload = {}) {
  const dirs = getBridgeDirs(dataDir, projectId);
  if (!dirs.ok) return { ok: false, status: 400, error: dirs.error };
  const jobCheck = assertSafeSegment(jobId, 'jobId');
  if (!jobCheck.ok) return { ok: false, status: 400, error: jobCheck.error };
  if (!payload || typeof payload !== 'object') {
    return { ok: false, status: 400, error: 'INVALID_HANDLE_PAYLOAD' };
  }
  const hasAny = Boolean(
    (payload.externalTaskUrl && String(payload.externalTaskUrl).trim())
    || (payload.externalHandle && String(payload.externalHandle).trim())
    || (payload.externalTaskId && String(payload.externalTaskId).trim())
  );
  if (!hasAny) {
    return { ok: false, status: 400, error: 'EXTERNAL_HANDLE_REQUIRED' };
  }
  return withReceiptsLockAsync(dataDir, dirs.projectId, () =>
    recordBridgeExternalHandle(dataDir, dirs.projectId, jobCheck.value, payload)
  );
}

export async function handleBridgeDownloadExpired(dataDir, projectId, jobId, payload = {}) {
  const dirs = getBridgeDirs(dataDir, projectId);
  if (!dirs.ok) return { ok: false, status: 400, error: dirs.error };
  const jobCheck = assertSafeSegment(jobId, 'jobId');
  if (!jobCheck.ok) return { ok: false, status: 400, error: jobCheck.error };
  return withReceiptsLockAsync(dataDir, dirs.projectId, () =>
    markBridgeDownloadExpired(dataDir, dirs.projectId, jobCheck.value, payload && typeof payload === 'object' ? payload : {})
  );
}

export function handleBridgeTaskLogRead(dataDir, projectId, jobId) {
  const dirs = getBridgeDirs(dataDir, projectId);
  if (!dirs.ok) return { ok: false, status: 400, error: dirs.error };
  const jobCheck = assertSafeSegment(jobId, 'jobId');
  if (!jobCheck.ok) return { ok: false, status: 400, error: jobCheck.error };
  const res = readBridgeTaskLog(dataDir, dirs.projectId, jobCheck.value);
  return res.ok ? { ...res, status: 200, projectId: dirs.projectId, jobId: jobCheck.value } : { ...res, status: 400 };
}

export function handleBridgeTaskLogAppend(dataDir, projectId, jobId, entry = {}) {
  const dirs = getBridgeDirs(dataDir, projectId);
  if (!dirs.ok) return { ok: false, status: 400, error: dirs.error };
  const jobCheck = assertSafeSegment(jobId, 'jobId');
  if (!jobCheck.ok) return { ok: false, status: 400, error: jobCheck.error };
  if (!entry || typeof entry !== 'object') {
    return { ok: false, status: 400, error: 'INVALID_LOG_ENTRY' };
  }
  const res = appendBridgeTaskLog(dataDir, dirs.projectId, jobCheck.value, entry);
  return res.ok ? { ...res, status: 201, projectId: dirs.projectId, jobId: jobCheck.value } : { ...res, status: 400 };
}

export async function handleBridgeInboxUpload(dataDir, projectId, filename, contentBufferOrBase64, options = {}) {
  const dirs = getBridgeDirs(dataDir, projectId);
  if (!dirs.ok) return { ok: false, status: 400, error: dirs.error };
  const fileCheck = assertSafeSegment(filename, 'filename');
  if (!fileCheck.ok) return { ok: false, status: 400, error: fileCheck.error };
  let buf;
  if (Buffer.isBuffer(contentBufferOrBase64)) {
    buf = contentBufferOrBase64;
  } else if (typeof contentBufferOrBase64 === 'string') {
    const cleanB64 = contentBufferOrBase64.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
    if (!cleanB64) return { ok: false, status: 400, error: 'EMPTY_INBOX_CONTENT' };
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleanB64) || cleanB64.length % 4 !== 0) {
      return { ok: false, status: 400, error: 'INVALID_BASE64_CONTENT' };
    }
    buf = Buffer.from(cleanB64, 'base64');
  } else {
    return { ok: false, status: 400, error: 'INVALID_INBOX_CONTENT' };
  }
  if (!buf || buf.length === 0) {
    return { ok: false, status: 400, error: 'EMPTY_INBOX_CONTENT' };
  }
  return withReceiptsLockAsync(dataDir, dirs.projectId, () =>
    writeBridgeInboxFile(dataDir, dirs.projectId, fileCheck.value, buf, options && typeof options === 'object' ? options : {})
  );
}

export async function handleBridgeReleaseReceiptAsync(dataDir, projectId, receiptId, payload = {}, opts = {}) {
  if (!opts || opts.humanConfirmationVerified !== true) {
    return {
      ok: false,
      status: 403,
      error: 'HUMAN_PROOF_REQUIRED',
      code: 'HUMAN_PROOF_REQUIRED',
      message: '人工释放/核销 receipt 必须经服务端独立人工凭据或同源人工意图校验',
    };
  }
  return withReceiptsLockAsync(dataDir, projectId, () =>
    settleBridgeReceipt(dataDir, projectId, receiptId, payload && typeof payload === 'object' ? payload : {})
  );
}

export function handleReworkTriage(payload = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, status: 400, error: 'INVALID_TRIAGE_PAYLOAD' };
  }
  const issueType = String(payload.issueType ?? payload.symptom ?? '').trim();
  if (!issueType) {
    return { ok: false, status: 400, error: 'ISSUE_TYPE_REQUIRED' };
  }
  const layer = classifyReworkIssueLayer(issueType);
  const triage = triageReworkFailure({ ...payload, issueType });
  return {
    ok: true,
    status: 200,
    layer,
    triage,
  };
}
