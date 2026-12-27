/**
 * ReelNode P0-7 — Node Run Lifecycle State Machine
 *
 * Pure ESM, zero dependencies. Never mutates inputs. Deterministic:
 * no Math.random(); timestamps are injected via `now` (ms), defaulting to Date.now().
 *
 * Models a single node execution run:
 *   idle -> queued -> running -> succeeded | failed | cancelled | interrupted
 *
 * Key invariants:
 *   - `stopRun` marks `cancelled`, sets `cancelRequested=true`, freezes `progress`,
 *     and releases the lease. On terminal states `stopRun` is idempotent.
 *   - `reportProgress` normalizes 0..1 or 0..100 percentages, clamps to [0, 1],
 *     enforces monotonic non-decreasing progress, and refreshes heartbeat.
 *   - `deserializeRun` keeps fresh running runs with `needsReattach=true`, and
 *     transitions stale-heartbeat or expired-lease running runs to `interrupted`
 *     with the lease released.
 */

export const NODE_RUN_SCHEMA_VERSION = '1.0.0';

export const NODE_RUN_STATUSES = Object.freeze([
  'idle',
  'queued',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'interrupted',
]);

export const TERMINAL_STATUSES = Object.freeze([
  'succeeded',
  'failed',
  'cancelled',
  'interrupted',
]);

export const DEFAULT_LEASE_TTL_MS = 60_000;
export const DEFAULT_HEARTBEAT_STALE_MS = 30_000;
export const MAX_HISTORY_ENTRIES = 50;

const VALID_STATUS_SET = new Set(NODE_RUN_STATUSES);
const TERMINAL_STATUS_SET = new Set(TERMINAL_STATUSES);

function resolveNow(now) {
  if (now !== undefined && now !== null) {
    const n = Number(now);
    if (Number.isFinite(n)) return n;
  }
  return Date.now();
}

function isValidRunObject(run) {
  return Boolean(
    run &&
    typeof run === 'object' &&
    typeof run.nodeId === 'string' &&
    run.nodeId.trim() !== '' &&
    typeof run.runId === 'string' &&
    run.runId.trim() !== '' &&
    VALID_STATUS_SET.has(run.status)
  );
}

function cloneLease(lease) {
  if (!lease || typeof lease !== 'object') return null;
  return {
    leaseId: String(lease.leaseId || ''),
    holder: String(lease.holder || ''),
    acquiredAt: Number(lease.acquiredAt),
    expiresAt: Number(lease.expiresAt),
  };
}

function clonePrecheck(precheck) {
  if (!precheck || typeof precheck !== 'object') return null;
  return {
    ...precheck,
    items: Array.isArray(precheck.items) ? precheck.items.map((item) => ({ ...item })) : [],
    blockingFailures: Array.isArray(precheck.blockingFailures) ? [...precheck.blockingFailures] : [],
    warnings: Array.isArray(precheck.warnings) ? [...precheck.warnings] : [],
  };
}

function cloneError(err) {
  if (err === null || err === undefined) return null;
  if (typeof err === 'object') return { ...err };
  return String(err);
}

function cloneRun(run) {
  return {
    ...run,
    lease: cloneLease(run.lease),
    releasedLease: cloneLease(run.releasedLease),
    precheck: clonePrecheck(run.precheck),
    error: cloneError(run.error),
    history: Array.isArray(run.history) ? run.history.map((h) => ({ ...h })) : [],
  };
}

function appendHistory(history, entry) {
  const list = Array.isArray(history) ? history.map((h) => ({ ...h })) : [];
  list.push(entry);
  if (list.length > MAX_HISTORY_ENTRIES) {
    return list.slice(list.length - MAX_HISTORY_ENTRIES);
  }
  return list;
}

function normalizeProgress(raw, current) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return current;
  const scaled = n > 1 ? n / 100 : n;
  const clamped = Math.max(0, Math.min(1, scaled));
  return Math.max(current, clamped);
}

/**
 * Create a new idle node run with a deterministic runId when omitted.
 *
 * @param {{nodeId: string, runId?: string, kind?: string, engine?: string|null, now?: number}} params
 * @returns {{ok: boolean, run?: object, error?: string}}
 */
export function createNodeRun(params = {}) {
  if (!params || typeof params !== 'object') {
    return { ok: false, error: 'INVALID_NODE_ID' };
  }
  const nodeId = typeof params.nodeId === 'string' ? params.nodeId.trim() : '';
  if (!nodeId) {
    return { ok: false, error: 'INVALID_NODE_ID' };
  }
  const createdAt = resolveNow(params.now);
  const runId = params.runId && String(params.runId).trim()
    ? String(params.runId).trim()
    : `run_${nodeId}_${createdAt}`;

  const run = {
    schemaVersion: NODE_RUN_SCHEMA_VERSION,
    nodeId,
    runId,
    kind: params.kind ? String(params.kind) : 'generic',
    engine: params.engine ? String(params.engine) : null,
    status: 'idle',
    progress: 0,
    stage: null,
    message: '',
    lease: null,
    releasedLease: null,
    leaseReleasedAt: null,
    cancelRequested: false,
    createdAt,
    updatedAt: createdAt,
    startedAt: null,
    finishedAt: null,
    lastHeartbeatAt: null,
    heartbeatCount: 0,
    precheck: null,
    error: null,
    result: null,
    needsReattach: false,
    history: [{ status: 'idle', at: createdAt, reason: 'created' }],
  };

  return { ok: true, run };
}

/**
 * Normalize an array or map of precheck entries and compute `canStart`.
 *
 * Entries default to `severity: 'blocking'`. Only failed `blocking` items
 * prevent `canStart`.
 *
 * @param {Array<object>|Record<string, boolean|object>} checks
 * @param {{now?: number}} [opts={}]
 * @returns {{items: Array<object>, blockingFailures: Array<string>, warnings: Array<string>, canStart: boolean, checkedAt?: number}}
 */
export function evaluatePrecheck(checks, opts = {}) {
  const rawList = [];
  if (Array.isArray(checks)) {
    for (let i = 0; i < checks.length; i += 1) {
      const entry = checks[i];
      if (!entry || typeof entry !== 'object') continue;
      rawList.push({
        id: String(entry.id || `check_${i + 1}`),
        label: String(entry.label || entry.id || `check_${i + 1}`),
        ok: Boolean(entry.ok),
        severity: entry.severity === 'warning' ? 'warning' : 'blocking',
        detail: entry.detail !== undefined && entry.detail !== null ? String(entry.detail) : '',
      });
    }
  } else if (checks && typeof checks === 'object') {
    for (const [key, val] of Object.entries(checks)) {
      if (val && typeof val === 'object') {
        rawList.push({
          id: String(val.id || key),
          label: String(val.label || key),
          ok: Boolean(val.ok),
          severity: val.severity === 'warning' ? 'warning' : 'blocking',
          detail: val.detail !== undefined && val.detail !== null ? String(val.detail) : '',
        });
      } else {
        rawList.push({
          id: key,
          label: key,
          ok: Boolean(val),
          severity: 'blocking',
          detail: '',
        });
      }
    }
  }

  const blockingFailures = [];
  const warnings = [];
  for (const item of rawList) {
    if (!item.ok) {
      if (item.severity === 'blocking') blockingFailures.push(item.id);
      else warnings.push(item.id);
    }
  }

  const result = {
    items: rawList,
    blockingFailures,
    warnings,
    canStart: blockingFailures.length === 0,
  };
  if (opts && opts.now !== undefined && opts.now !== null) {
    result.checkedAt = resolveNow(opts.now);
  }
  return result;
}

/**
 * Build a standardized node generation precheck checklist from context.
 *
 * Missing/empty field policy:
 *   - `prompt`: blocking (must be a non-empty string)
 *   - `engine`: blocking (must be specified and `engineAvailable !== false`)
 *   - `inputs`: warning (some text-only nodes have no ref inputs)
 *   - `quota`: blocking when explicitly `false` (assumed ok when omitted)
 *   - `lease`: blocking when explicitly `false` (assumed free when omitted)
 *   - `duration`: warning when provided with non-positive/invalid value
 *
 * @param {object} [context={}]
 * @param {{now?: number}} [opts={}]
 * @returns {{items: Array<object>, blockingFailures: Array<string>, warnings: Array<string>, canStart: boolean, checkedAt?: number}}
 */
export function buildNodePrecheck(context = {}, opts = {}) {
  const ctx = context && typeof context === 'object' ? context : {};
  const promptText = typeof ctx.prompt === 'string' ? ctx.prompt.trim() : '';
  const engineName = typeof ctx.engine === 'string' ? ctx.engine.trim() : '';
  const engineAvailable = ctx.engineAvailable !== false;
  const refs = Array.isArray(ctx.inputs)
    ? ctx.inputs
    : (Array.isArray(ctx.refs) ? ctx.refs : null);

  const checks = [
    {
      id: 'prompt',
      label: 'Prompt provided',
      ok: promptText.length > 0,
      severity: 'blocking',
      detail: promptText.length > 0 ? 'Prompt ready' : 'Missing or empty prompt',
    },
    {
      id: 'engine',
      label: 'Engine available',
      ok: engineName.length > 0 && engineAvailable,
      severity: 'blocking',
      detail: !engineName
        ? 'Missing engine'
        : (!engineAvailable ? `Engine "${engineName}" unavailable` : `Engine "${engineName}" ready`),
    },
    {
      id: 'inputs',
      label: 'Reference inputs',
      ok: Boolean(refs && refs.length > 0),
      severity: 'warning',
      detail: refs && refs.length > 0 ? `${refs.length} input(s) attached` : 'No reference inputs provided',
    },
    {
      id: 'quota',
      label: 'Quota check',
      ok: ctx.quotaOk !== false,
      severity: 'blocking',
      detail: ctx.quotaOk === false ? 'Quota exceeded' : 'Quota available',
    },
    {
      id: 'lease',
      label: 'Node lease availability',
      ok: ctx.leaseFree !== false,
      severity: 'blocking',
      detail: ctx.leaseFree === false ? 'Lease currently held by another run' : 'Lease free',
    },
  ];

  if (ctx.durationSec !== undefined && ctx.durationSec !== null) {
    const dur = Number(ctx.durationSec);
    const durOk = Number.isFinite(dur) && dur > 0;
    checks.push({
      id: 'duration',
      label: 'Duration valid',
      ok: durOk,
      severity: 'warning',
      detail: durOk ? `${dur}s` : `Invalid durationSec: ${String(ctx.durationSec)}`,
    });
  }

  return evaluatePrecheck(checks, opts);
}

/**
 * Determine whether a run's lease is expired at `now`.
 * Returns `true` when no lease is present.
 *
 * @param {object} run
 * @param {{now?: number}} [opts={}]
 * @returns {boolean}
 */
export function isLeaseExpired(run, opts = {}) {
  if (!run || !run.lease || typeof run.lease !== 'object') return true;
  const expiresAt = Number(run.lease.expiresAt);
  if (!Number.isFinite(expiresAt)) return true;
  const now = resolveNow(opts?.now);
  return now >= expiresAt;
}

/**
 * Determine whether a run's heartbeat is stale at `now`.
 * Always returns `false` for non-`running` runs.
 *
 * @param {object} run
 * @param {{now?: number, staleMs?: number}} [opts={}]
 * @returns {boolean}
 */
export function isHeartbeatStale(run, opts = {}) {
  if (!run || run.status !== 'running') return false;
  const staleMs = opts?.staleMs !== undefined && Number.isFinite(Number(opts.staleMs)) && Number(opts.staleMs) >= 0
    ? Number(opts.staleMs)
    : DEFAULT_HEARTBEAT_STALE_MS;
  const lastBeat = run.lastHeartbeatAt ?? run.startedAt ?? run.updatedAt;
  if (lastBeat === null || lastBeat === undefined || !Number.isFinite(Number(lastBeat))) {
    return true;
  }
  const now = resolveNow(opts?.now);
  return (now - Number(lastBeat)) > staleMs;
}

/**
 * Check whether a caller can acquire a lease on `run` at `now`.
 * Free, expired, or same-holder leases return `true`; unexpired leases held by
 * another holder return `false`.
 *
 * @param {object} run
 * @param {{now?: number, holder?: string}} [opts={}]
 * @returns {boolean}
 */
export function canAcquireLease(run, opts = {}) {
  if (!run || !run.lease) return true;
  if (isLeaseExpired(run, { now: opts?.now })) return true;
  if (opts?.holder !== undefined && opts?.holder !== null && String(run.lease.holder) === String(opts.holder)) {
    return true;
  }
  return false;
}

/**
 * Transition an `idle` run to `queued`.
 *
 * @param {object} run
 * @param {{now?: number, reason?: string}} [opts={}]
 * @returns {{ok: boolean, run?: object, error?: string}}
 */
export function queueRun(run, opts = {}) {
  if (!isValidRunObject(run)) {
    return { ok: false, error: 'INVALID_RUN', run };
  }
  if (run.status !== 'idle') {
    return { ok: false, error: 'INVALID_TRANSITION', run };
  }
  const now = resolveNow(opts?.now);
  const next = cloneRun(run);
  next.status = 'queued';
  next.updatedAt = now;
  next.history = appendHistory(next.history, {
    status: 'queued',
    at: now,
    reason: String(opts?.reason || 'queued'),
  });
  return { ok: true, run: next };
}

/**
 * Transition an `idle` or `queued` run to `running`, acquiring a lease.
 * Blocks when `precheck.canStart === false`. Rejects already-running runs
 * with `ALREADY_RUNNING` and terminal runs with `INVALID_TRANSITION`.
 *
 * @param {object} run
 * @param {{now?: number, leaseId?: string, holder?: string, leaseTtlMs?: number, precheck?: object, reason?: string}} [opts={}]
 * @returns {{ok: boolean, run?: object, error?: string, precheck?: object}}
 */
export function startRun(run, opts = {}) {
  if (!isValidRunObject(run)) {
    return { ok: false, error: 'INVALID_RUN', run };
  }
  if (run.status === 'running') {
    return { ok: false, error: 'ALREADY_RUNNING', run };
  }
  if (run.status !== 'idle' && run.status !== 'queued') {
    return { ok: false, error: 'INVALID_TRANSITION', run };
  }

  const now = resolveNow(opts?.now);
  const precheck = opts?.precheck !== undefined ? opts.precheck : run.precheck;
  if (precheck && typeof precheck === 'object' && precheck.canStart === false) {
    return {
      ok: false,
      error: 'PRECHECK_BLOCKED',
      precheck: clonePrecheck(precheck),
      run,
    };
  }

  const holder = opts?.holder ? String(opts.holder) : `worker_${run.nodeId}`;
  if (!canAcquireLease(run, { now, holder })) {
    return { ok: false, error: 'LEASE_HELD', run };
  }

  const leaseTtlMs = opts?.leaseTtlMs !== undefined && Number.isFinite(Number(opts.leaseTtlMs)) && Number(opts.leaseTtlMs) > 0
    ? Number(opts.leaseTtlMs)
    : DEFAULT_LEASE_TTL_MS;
  const leaseId = opts?.leaseId ? String(opts.leaseId) : `lease_${run.runId}_${now}`;

  const next = cloneRun(run);
  next.status = 'running';
  next.progress = 0;
  next.startedAt = now;
  next.updatedAt = now;
  next.lastHeartbeatAt = now;
  next.finishedAt = null;
  next.cancelRequested = false;
  next.needsReattach = false;
  next.error = null;
  next.precheck = precheck ? clonePrecheck(precheck) : null;
  next.lease = {
    leaseId,
    holder,
    acquiredAt: now,
    expiresAt: now + leaseTtlMs,
  };
  next.history = appendHistory(next.history, {
    status: 'running',
    at: now,
    reason: String(opts?.reason || 'started'),
  });
  return { ok: true, run: next };
}

/**
 * Report progress for a `running` run. Accepts 0..1 or 0..100 percentages,
 * clamps to [0, 1], enforces monotonic non-decreasing progress, and refreshes heartbeat.
 *
 * @param {object} run
 * @param {{now?: number, progress: number, stage?: string|null, message?: string}} opts
 * @returns {{ok: boolean, run?: object, error?: string}}
 */
export function reportProgress(run, opts = {}) {
  if (!isValidRunObject(run)) {
    return { ok: false, error: 'INVALID_RUN', run };
  }
  if (run.status !== 'running') {
    return { ok: false, error: 'NOT_RUNNING', run };
  }
  const now = resolveNow(opts?.now);
  const next = cloneRun(run);
  next.progress = normalizeProgress(opts?.progress, Number(next.progress) || 0);
  if (opts?.stage !== undefined) {
    next.stage = opts.stage === null ? null : String(opts.stage);
  }
  if (opts?.message !== undefined) {
    next.message = String(opts.message);
  }
  next.lastHeartbeatAt = now;
  next.updatedAt = now;
  next.heartbeatCount = (Number(next.heartbeatCount) || 0) + 1;
  return { ok: true, run: next };
}

/**
 * Refresh heartbeat timestamp and count for a `queued` or `running` run
 * without modifying progress.
 *
 * @param {object} run
 * @param {{now?: number}} [opts={}]
 * @returns {{ok: boolean, run?: object, error?: string}}
 */
export function heartbeat(run, opts = {}) {
  if (!isValidRunObject(run)) {
    return { ok: false, error: 'INVALID_RUN', run };
  }
  if (run.status !== 'running' && run.status !== 'queued') {
    return { ok: false, error: 'INVALID_TRANSITION', run };
  }
  const now = resolveNow(opts?.now);
  const next = cloneRun(run);
  next.lastHeartbeatAt = now;
  next.updatedAt = now;
  next.heartbeatCount = (Number(next.heartbeatCount) || 0) + 1;
  return { ok: true, run: next };
}

/**
 * Cancel a `queued` or `running` run, freeze progress, and release its lease.
 * Idempotent on already-terminal runs (`{ ok: true, run, idempotent: true }`).
 *
 * @param {object} run
 * @param {{now?: number, reason?: string}} [opts={}]
 * @returns {{ok: boolean, run?: object, idempotent?: boolean, error?: string}}
 */
export function stopRun(run, opts = {}) {
  if (!isValidRunObject(run)) {
    return { ok: false, error: 'INVALID_RUN', run };
  }
  if (TERMINAL_STATUS_SET.has(run.status)) {
    return { ok: true, run: cloneRun(run), idempotent: true };
  }
  if (run.status !== 'queued' && run.status !== 'running') {
    return { ok: false, error: 'INVALID_TRANSITION', run };
  }
  const now = resolveNow(opts?.now);
  const next = cloneRun(run);
  const hadLease = Boolean(next.lease);
  next.releasedLease = hadLease ? cloneLease(next.lease) : next.releasedLease;
  next.leaseReleasedAt = hadLease ? now : next.leaseReleasedAt;
  next.lease = null;
  next.status = 'cancelled';
  next.cancelRequested = true;
  next.needsReattach = false;
  next.finishedAt = now;
  next.updatedAt = now;
  next.history = appendHistory(next.history, {
    status: 'cancelled',
    at: now,
    reason: String(opts?.reason || 'cancelled'),
  });
  return { ok: true, run: next, idempotent: false };
}

/**
 * Transition a `running` run to `succeeded`, set `progress=1`, and release its lease.
 *
 * @param {object} run
 * @param {{now?: number, result?: any, reason?: string}} [opts={}]
 * @returns {{ok: boolean, run?: object, error?: string}}
 */
export function completeRun(run, opts = {}) {
  if (!isValidRunObject(run)) {
    return { ok: false, error: 'INVALID_RUN', run };
  }
  if (run.status !== 'running') {
    return { ok: false, error: 'INVALID_TRANSITION', run };
  }
  const now = resolveNow(opts?.now);
  const next = cloneRun(run);
  const hadLease = Boolean(next.lease);
  next.releasedLease = hadLease ? cloneLease(next.lease) : next.releasedLease;
  next.leaseReleasedAt = hadLease ? now : next.leaseReleasedAt;
  next.lease = null;
  next.status = 'succeeded';
  next.progress = 1;
  next.needsReattach = false;
  next.finishedAt = now;
  next.updatedAt = now;
  if (opts?.result !== undefined) {
    next.result = opts.result;
  }
  next.history = appendHistory(next.history, {
    status: 'succeeded',
    at: now,
    reason: String(opts?.reason || 'completed'),
  });
  return { ok: true, run: next };
}

/**
 * Transition a `queued` or `running` run to `failed`, record error, and release its lease.
 *
 * @param {object} run
 * @param {{now?: number, error?: string|object, reason?: string}} [opts={}]
 * @returns {{ok: boolean, run?: object, error?: string}}
 */
export function failRun(run, opts = {}) {
  if (!isValidRunObject(run)) {
    return { ok: false, error: 'INVALID_RUN', run };
  }
  if (run.status !== 'running' && run.status !== 'queued') {
    return { ok: false, error: 'INVALID_TRANSITION', run };
  }
  const now = resolveNow(opts?.now);
  const next = cloneRun(run);
  const hadLease = Boolean(next.lease);
  next.releasedLease = hadLease ? cloneLease(next.lease) : next.releasedLease;
  next.leaseReleasedAt = hadLease ? now : next.leaseReleasedAt;
  next.lease = null;
  next.status = 'failed';
  next.error = cloneError(opts?.error ?? 'FAILED');
  next.needsReattach = false;
  next.finishedAt = now;
  next.updatedAt = now;
  next.history = appendHistory(next.history, {
    status: 'failed',
    at: now,
    reason: String(opts?.reason || (typeof next.error === 'string' ? next.error : next.error?.message || 'failed')),
  });
  return { ok: true, run: next };
}

/**
 * Serialize a single run inside a versioned JSON envelope `{ schemaVersion, savedAt, run }`.
 *
 * @param {object} run
 * @param {{now?: number}} [opts={}]
 * @returns {string}
 */
export function serializeRun(run, opts = {}) {
  const savedAt = opts?.now !== undefined ? resolveNow(opts.now) : (run?.updatedAt ?? Date.now());
  return JSON.stringify({
    schemaVersion: NODE_RUN_SCHEMA_VERSION,
    savedAt,
    run,
  });
}

/**
 * Serialize a map or array of runs inside a versioned JSON envelope `{ schemaVersion, savedAt, runs }`.
 *
 * @param {Array<object>|Record<string, object>} runsByNodeIdOrArray
 * @param {{now?: number}} [opts={}]
 * @returns {string}
 */
export function serializeRuns(runsByNodeIdOrArray, opts = {}) {
  const runsMap = {};
  if (Array.isArray(runsByNodeIdOrArray)) {
    for (let i = 0; i < runsByNodeIdOrArray.length; i += 1) {
      const r = runsByNodeIdOrArray[i];
      if (!r || typeof r !== 'object') continue;
      const key = r.nodeId ? String(r.nodeId) : `run_${i}`;
      runsMap[key] = r;
    }
  } else if (runsByNodeIdOrArray && typeof runsByNodeIdOrArray === 'object') {
    for (const [key, r] of Object.entries(runsByNodeIdOrArray)) {
      runsMap[key] = r;
    }
  }
  const savedAt = opts?.now !== undefined ? resolveNow(opts.now) : Date.now();
  return JSON.stringify({
    schemaVersion: NODE_RUN_SCHEMA_VERSION,
    savedAt,
    runs: runsMap,
  });
}

function recoverSingleRunObject(rawRun, opts = {}) {
  if (!isValidRunObject(rawRun)) {
    return { ok: false, error: 'CORRUPT_STATE', detail: 'Run object missing required fields (nodeId, runId, valid status)' };
  }
  if (!Number.isFinite(Number(rawRun.progress))) {
    return { ok: false, error: 'CORRUPT_STATE', detail: 'Run progress must be a finite number' };
  }

  const now = resolveNow(opts?.now);
  const staleMs = opts?.staleMs !== undefined && Number.isFinite(Number(opts.staleMs)) && Number(opts.staleMs) >= 0
    ? Number(opts.staleMs)
    : DEFAULT_HEARTBEAT_STALE_MS;

  const cloned = cloneRun(rawRun);

  if (TERMINAL_STATUS_SET.has(cloned.status)) {
    return { ok: true, run: cloned, recovered: 'terminal' };
  }

  if (cloned.status === 'idle') {
    cloned.needsReattach = false;
    return { ok: true, run: cloned, recovered: 'idle' };
  }

  if (cloned.status === 'running') {
    const stale = isHeartbeatStale(cloned, { now, staleMs });
    const leaseExpired = isLeaseExpired(cloned, { now });
    if (!stale && !leaseExpired) {
      cloned.needsReattach = true;
      return { ok: true, run: cloned, recovered: 'running' };
    }
    const reason = stale && leaseExpired
      ? 'heartbeat_stale_and_lease_expired'
      : (stale ? 'heartbeat_stale' : 'lease_expired');
    const hadLease = Boolean(cloned.lease);
    cloned.releasedLease = hadLease ? cloneLease(cloned.lease) : cloned.releasedLease;
    cloned.leaseReleasedAt = hadLease ? now : cloned.leaseReleasedAt;
    cloned.lease = null;
    cloned.status = 'interrupted';
    cloned.needsReattach = false;
    cloned.finishedAt = now;
    cloned.updatedAt = now;
    cloned.error = { code: 'INTERRUPTED', reason };
    cloned.history = appendHistory(cloned.history, {
      status: 'interrupted',
      at: now,
      reason,
    });
    return { ok: true, run: cloned, recovered: 'interrupted', reason };
  }

  // status === 'queued'
  const hasExpiredLease = cloned.lease !== null && isLeaseExpired(cloned, { now });
  const hbStale = cloned.lastHeartbeatAt !== null &&
    cloned.lastHeartbeatAt !== undefined &&
    Number.isFinite(Number(cloned.lastHeartbeatAt)) &&
    (now - Number(cloned.lastHeartbeatAt)) > staleMs;
  if (hasExpiredLease || hbStale) {
    const reason = hasExpiredLease && hbStale
      ? 'heartbeat_stale_and_lease_expired'
      : (hbStale ? 'heartbeat_stale' : 'lease_expired');
    const hadLease = Boolean(cloned.lease);
    cloned.releasedLease = hadLease ? cloneLease(cloned.lease) : cloned.releasedLease;
    cloned.leaseReleasedAt = hadLease ? now : cloned.leaseReleasedAt;
    cloned.lease = null;
    cloned.status = 'interrupted';
    cloned.needsReattach = false;
    cloned.finishedAt = now;
    cloned.updatedAt = now;
    cloned.error = { code: 'INTERRUPTED', reason };
    cloned.history = appendHistory(cloned.history, {
      status: 'interrupted',
      at: now,
      reason,
    });
    return { ok: true, run: cloned, recovered: 'interrupted', reason };
  }

  return { ok: true, run: cloned, recovered: 'queued' };
}

/**
 * Deserialize and recover a single run from a JSON string (or parsed object).
 * Never throws on malformed JSON or missing fields.
 *
 * @param {string|object} json
 * @param {{now?: number, staleMs?: number}} [opts={}]
 * @returns {{ok: boolean, run?: object, recovered?: string, reason?: string, error?: string, detail?: string}}
 */
export function deserializeRun(json, opts = {}) {
  let parsed = json;
  if (typeof json === 'string') {
    try {
      parsed = JSON.parse(json);
    } catch (err) {
      return { ok: false, error: 'CORRUPT_STATE', detail: `Invalid JSON: ${err.message}` };
    }
  }
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: 'CORRUPT_STATE', detail: 'Serialized run payload must be an object' };
  }
  const candidate = parsed.run && typeof parsed.run === 'object' ? parsed.run : parsed;
  return recoverSingleRunObject(candidate, opts);
}

/**
 * Deserialize and recover a batch of runs from a JSON string (or parsed object).
 * Never throws on malformed JSON or invalid entries.
 *
 * @param {string|object} json
 * @param {{now?: number, staleMs?: number}} [opts={}]
 * @returns {{ok: boolean, runs?: Record<string, object>, results?: Record<string, object>, errors?: Array<object>, error?: string, detail?: string}}
 */
export function deserializeRuns(json, opts = {}) {
  let parsed = json;
  if (typeof json === 'string') {
    try {
      parsed = JSON.parse(json);
    } catch (err) {
      return { ok: false, error: 'CORRUPT_STATE', detail: `Invalid JSON: ${err.message}` };
    }
  }
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: 'CORRUPT_STATE', detail: 'Serialized runs payload must be an object' };
  }
  const rawRuns = parsed.runs;
  if (!rawRuns || typeof rawRuns !== 'object') {
    return { ok: false, error: 'CORRUPT_STATE', detail: 'Missing runs container' };
  }

  const runs = {};
  const results = {};
  const errors = [];

  if (Array.isArray(rawRuns)) {
    for (let i = 0; i < rawRuns.length; i += 1) {
      const entry = rawRuns[i];
      const key = entry && entry.nodeId ? String(entry.nodeId) : `run_${i}`;
      const res = recoverSingleRunObject(entry, opts);
      results[key] = res;
      if (res.ok) runs[key] = res.run;
      else errors.push({ key, error: res.error, detail: res.detail });
    }
  } else {
    for (const [key, entry] of Object.entries(rawRuns)) {
      const res = recoverSingleRunObject(entry, opts);
      results[key] = res;
      if (res.ok) runs[key] = res.run;
      else errors.push({ key, error: res.error, detail: res.detail });
    }
  }

  return {
    ok: true,
    runs,
    results,
    errors,
  };
}
