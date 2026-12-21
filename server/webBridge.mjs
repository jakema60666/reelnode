/**
 * Web Subscription Bridge Watch Folder 引擎
 * 支持无 API Key 的 Gemini 网页（Nano Banana 3 / Veo）与 Google Flow（Omni / Veo）交接与自动收片入轨。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { assertSafeSegment } from './securityR2.mjs';
import { resolveWebBridgeProvider } from './videoRegistry.mjs';

export const ALLOWED_INBOX_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.mp4', '.mov', '.webm', '.wav',
]);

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
  ensureDir(path.resolve(dataDir));
  fs.writeFileSync(getAccountsPath(dataDir), JSON.stringify(state, null, 2), 'utf-8');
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

  // Strictly zero secrets persisted in outbox JSON
  const job = {
    schema: 'reelnode-web-bridge-job/v1',
    jobId: jobCheck.value,
    projectId: dirs.projectId,
    nodeId: nodeCheck.value,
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
  fs.writeFileSync(outPath, JSON.stringify(job, null, 2), 'utf-8');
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

    const take = {
      id: `take_${jobId}`,
      source: 'WEB_BRIDGE',
      providerId: jobMeta?.providerId || 'web-bridge',
      jobId,
      filename: entry,
      mediaUrl: `/api/media/${dirs.projectId}/bridge/inbox/${entry}`,
      ingestedAt: new Date().toISOString(),
    };
    node.data.takes.push(take);
    node.data.activeTakeId = take.id;

    if (jobMeta) {
      jobMeta.status = 'ingested';
      jobMeta.ingestedFile = entry;
      jobMeta.ingestedAt = take.ingestedAt;
      fs.writeFileSync(jobFile, JSON.stringify(jobMeta, null, 2), 'utf-8');
    }

    ingested.push({ nodeId, jobId, filename: entry, take });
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
  const strategy = String(options.strategy || 'least-dispatched');
  const results = [];
  for (const jobPayload of jobs) {
    const accState = listBridgeAccounts(dataDir);
    const picked = selectNextAvailableAccount(accState.accounts, strategy);
    if (!picked.ok) {
      return {
        ok: false,
        error: picked.error,
        dispatchedCount: results.length,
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
        dispatchedCount: results.length,
        results,
      };
    }
    results.push({
      jobId: res.job.jobId,
      nodeId: res.job.nodeId,
      accountId: res.job.accountId,
      accountLabel: res.job.accountLabel,
      routedUrl: res.targetUrl,
      expectedFilename: res.expectedFilename,
      clipboardText: res.clipboardText,
    });
  }
  return { ok: true, projectId, strategy, dispatchedCount: results.length, results };
}
