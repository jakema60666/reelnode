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

export function getBridgeReceipts(dataDir, projectId) {
  const loaded = loadReceiptsLedger(dataDir, projectId);
  if (!loaded.ok) return loaded;
  return {
    ok: true,
    projectId: loaded.projectId,
    path: loaded.filePath,
    inFlightCount: Object.keys(loaded.ledger.inFlight || {}).length,
    receiptCount: (loaded.ledger.receipts || []).length,
    ledger: loaded.ledger,
  };
}

function findOutboxJobByReceiptId(outboxDir, receiptId) {
  if (!receiptId || !fs.existsSync(outboxDir)) return null;
  for (const name of fs.readdirSync(outboxDir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(outboxDir, name), 'utf-8'));
      if (raw && raw.receiptId === receiptId) return raw;
    } catch {
      // skip corrupt job file
    }
  }
  return null;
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

export function formatClipboardPrompt({ providerLabel, prompt, entityTags = [], cameraSpecs = '', expectedFilename = '' }) {
  const lines = [
    `[${providerLabel}]`,
    String(prompt || '').trim(),
  ];
  if (Array.isArray(entityTags) && entityTags.length > 0) {
    lines.push(`参考主体: ${entityTags.join(' ')}`);
  }
  if (cameraSpecs) {
    lines.push(`镜头参数: ${cameraSpecs}`);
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

  // P0-3: (targetId, inputHash) in-flight deduplication before writing outbox
  const ledgerLoaded = loadReceiptsLedger(dataDir, dirs.projectId);
  if (!ledgerLoaded.ok) return ledgerLoaded;
  const dispatchOut = dispatchTarget(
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
      preview: payload.preview,
      blocked: payload.blocked,
      blockReason: payload.blockReason,
    },
    {
      now: Date.now(),
      requireBasisHash: Boolean(payload.requireBasisHash),
      requireMatchingBasis: Boolean(payload.requireMatchingBasis),
    }
  );
  const rcpt = dispatchOut.receipt;
  saveReceiptsLedger(dataDir, dirs.projectId, dispatchOut.ledger);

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
    prompt,
    entityTags,
    cameraSpecs,
    expectedFilename,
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
    cameraSpecs,
    expectedFilename,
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
  const ledgerLoaded = loadReceiptsLedger(dataDir, dirs.projectId);
  let ledger = ledgerLoaded.ok ? ledgerLoaded.ledger : createReceiptLedger();
  let ledgerDirty = false;
  let keptCount = 0;
  let candidatesCount = 0;
  const ingested = [];
  const skipped = [];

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
        results,
      };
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
    });
  }
  return { ok: true, projectId, strategy, dispatchedCount, duplicateCount, confirmVerification, results };
}
