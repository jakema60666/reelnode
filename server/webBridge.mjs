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
} from '../src/core/imagePromptLock.js';

export const ALLOWED_INBOX_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.mp4', '.mov', '.webm', '.wav',
]);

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
    return { ok: true, projectId: loc.projectId, filePath: loc.filePath, ledger: createReceiptLedger(raw) };
  } catch {
    return { ok: true, projectId: loc.projectId, filePath: loc.filePath, ledger: createReceiptLedger() };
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

const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms) {
  Atomics.wait(SLEEP_BUF, 0, 0, Math.max(1, ms));
}

function withReceiptsLockSync(dataDir, projectId, fn, timeoutMs = 5000, staleMs = 10000) {
  const loc = getReceiptsLockPath(dataDir, projectId);
  if (!loc.ok) return loc;
  ensureDir(path.dirname(loc.lockPath));
  const deadline = Date.now() + timeoutMs;
  let acquired = false;
  while (!acquired) {
    try {
      const fd = fs.openSync(loc.lockPath, 'wx');
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, ts: Date.now() }));
      fs.closeSync(fd);
      acquired = true;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      try {
        const stat = fs.statSync(loc.lockPath);
        if (Date.now() - stat.mtimeMs > staleMs) {
          fs.unlinkSync(loc.lockPath);
          continue;
        }
      } catch {
        // lock released concurrently
      }
      if (Date.now() >= deadline) {
        return { ok: false, status: 503, error: `RECEIPTS_LOCK_TIMEOUT:${loc.projectId}` };
      }
      sleepSync(15);
    }
  }
  try {
    return fn();
  } finally {
    try { fs.unlinkSync(loc.lockPath); } catch { /* ignore */ }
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

  const reasonText = String(payload.reason || payload.error || '').trim().slice(0, 300) || null;
  const fallbackJobId = payload.jobId ? String(payload.jobId).trim() : '';

  return withReceiptsLockSync(dataDir, dirs.projectId, () => {
    const ledgerLoaded = loadReceiptsLedger(dataDir, dirs.projectId);
    if (!ledgerLoaded.ok) return { ...ledgerLoaded, status: 400 };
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
  };
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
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
  includeContractWarnings = false,
}) {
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
  const lines = [
    `[${providerLabel}]`,
    checked.prompt,
  ];
  if (Array.isArray(entityTags) && entityTags.length > 0) {
    lines.push(`参考主体: ${entityTags.join(' ')}`);
  }
  if (cameraSpecs) {
    lines.push(`镜头参数: ${cameraSpecs}`);
  }
  if (includeContractWarnings && checked.warnings.length > 0) {
    lines.push(`契约告警: ${checked.warnings.map((w) => w.code).join(', ')}`);
  }
  if (expectedFilename) {
    lines.push(`建议保存文件名: ${expectedFilename}`);
  }
  return lines.filter(Boolean).join('\n');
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
    if (!Array.isArray(parsed.accounts) || parsed.accounts.length === 0) {
      return { ok: true, ...defaultAccountsState() };
    }
    return {
      ok: true,
      activeAccountId: parsed.activeAccountId || parsed.accounts[0].id,
      accounts: parsed.accounts,
    };
  } catch {
    return { ok: true, ...defaultAccountsState() };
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

export function dispatchBridgeJob(dataDir, projectId, payload = {}, env = process.env) {
  const dirs = getBridgeDirs(dataDir, projectId);
  if (!dirs.ok) return dirs;

  const nodeCheck = assertSafeSegment(payload.nodeId || 'node_1', 'nodeId');
  if (!nodeCheck.ok) return nodeCheck;

  const providerId = String(payload.providerId || 'nano-banana-3-web');
  const resolved = resolveWebBridgeProvider(providerId, env);
  if (!resolved.ok) return resolved;

  const accState = listBridgeAccounts(dataDir);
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
  const entityTags = Array.isArray(payload.entityTags)
    ? payload.entityTags.map((t) => String(t).trim()).filter(Boolean)
    : [];
  const cameraSpecs = String(payload.cameraSpecs || '').trim();
  const prompt = String(payload.prompt || '').trim();
  const targetId = String(payload.targetId || nodeCheck.value).trim();
  const basisHash = String(payload.basisHash ?? payload.preview?.basisHash ?? '').trim();
  const references = Array.isArray(payload.references) ? payload.references : entityTags;
  const inferredKind = payload.kind
    ? String(payload.kind).trim()
    : ((['mp4', 'mov', 'webm'].includes(ext) || /veo|omni|flow/i.test(resolved.providerId)) ? 'video' : 'image');
  const contractMeta = applyBridgePromptContracts({
    prompt,
    entityTags,
    references,
    cameraSpecs,
    isGridSheet: payload.isGridSheet,
    sheetType: payload.sheetType,
    kind: inferredKind,
    era: payload.era || '',
    propCount: payload.propCount,
    props: payload.props,
    isStatic: payload.isStatic,
    movement: payload.movement,
  });
  const params = {
    expectedExt: ext,
    cameraSpecs,
    ...(payload.params && typeof payload.params === 'object' ? payload.params : {}),
  };
  const inputHash = payload.inputHash
    ? String(payload.inputHash).trim()
    : computeInputHash({
        targetId,
        prompt,
        model: resolved.providerId,
        protocol: 'web_bridge',
        basisHash,
        references,
        params,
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
        prompt,
        model: resolved.providerId,
        protocol: 'web_bridge',
        references,
        params,
        preview: {
          ...(payload.preview && typeof payload.preview === 'object' ? payload.preview : {}),
          warnings: contractMeta.warnings,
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
      receipt: rcpt,
      job: originalJob,
      targetUrl: originalJob?.targetUrl || routedUrl,
      expectedFilename: originalJob?.expectedFilename || null,
      inboxDir: dirs.inboxDir,
      warnings: contractMeta.warnings,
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
      receipt: rcpt,
      diagnostics: rcpt.diagnostics,
      warnings: contractMeta.warnings,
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
    prompt: contractMeta.prompt,
    entityTags,
    cameraSpecs,
    expectedFilename,
    negativePromptApplied: contractMeta.negativePromptApplied,
    antiSplitNegativePrompt: contractMeta.antiSplitNegativePrompt || null,
    contractValidation: contractMeta.contractValidation,
    warnings: contractMeta.warnings,
    createdAt: new Date().toISOString(),
  };

  ensureDir(dirs.outboxDir);
  ensureDir(dirs.inboxDir);
  const outPath = path.join(dirs.outboxDir, `${job.jobId}.json`);
  atomicWriteJson(outPath, job);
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
    prompt,
    entityTags,
    references,
    cameraSpecs,
    expectedFilename,
    isGridSheet: payload.isGridSheet,
    sheetType: payload.sheetType,
    kind: inferredKind,
    era: payload.era || '',
    propCount: payload.propCount,
    props: payload.props,
    isStatic: payload.isStatic,
    movement: payload.movement,
  });

  return {
    ok: true,
    status: 'accepted',
    receiptId: rcpt.receiptId,
    targetId,
    inputHash,
    basisHash: basisHash || null,
    receipt: rcpt,
    job,
    targetUrl: job.targetUrl,
    expectedFilename,
    clipboardText,
    inboxDir: dirs.inboxDir,
    negativePromptApplied: contractMeta.negativePromptApplied,
    antiSplitNegativePrompt: contractMeta.antiSplitNegativePrompt,
    contractValidation: contractMeta.contractValidation,
    warnings: contractMeta.warnings,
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
  const inboxFiles = fs.readdirSync(dirs.inboxDir).filter((f) => ALLOWED_INBOX_EXTS.has(path.extname(f).toLowerCase()));
  return { ok: true, projectId: dirs.projectId, jobs, inboxFiles };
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
    let ledger = ledgerLoaded.ok ? ledgerLoaded.ledger : createReceiptLedger();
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
      saveReceiptsLedger(dataDir, dirs.projectId, ledger);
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
    const batchSpec = options.expectedBatch && typeof options.expectedBatch === 'object'
      ? options.expectedBatch
      : {
          batchId: options.batchId || '',
          scope: options.scope || 'batch_generate',
          expiresAt: options.expiresAt ?? null,
          nonce: options.nonce || '',
          targets: jobs.map((j) => {
            const targetId = String(j.targetId || j.nodeId || 'node_1').trim();
            const basisHash = String(j.basisHash ?? j.preview?.basisHash ?? '').trim();
            const providerId = String(j.providerId || 'nano-banana-3-web');
            const references = Array.isArray(j.references)
              ? j.references
              : (Array.isArray(j.entityTags) ? j.entityTags.map((t) => String(t).trim()).filter(Boolean) : []);
            const inputHash = j.inputHash
              ? String(j.inputHash).trim()
              : computeInputHash({
                  targetId,
                  prompt: String(j.prompt || '').trim(),
                  model: providerId,
                  protocol: 'web_bridge',
                  basisHash,
                  references,
                  params: j.params && typeof j.params === 'object' ? j.params : {},
                });
            return {
              targetId,
              inputHash,
              basisHash,
              model: providerId,
              protocol: 'web_bridge',
              prompt: String(j.prompt || '').trim(),
            };
          }),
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
      env
    );
    if (!res.ok) {
      return {
        ok: false,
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
