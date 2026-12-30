import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  QUEUE_MODALITIES,
  DEFAULT_CONCURRENCY_CAP,
  createQueueTask,
  extractQueueTopologyMeta,
  canStartNextTask,
  transitionQueueTask,
  summarizeQueue,
} from '../src/core/yingceParity.js';
import {
  DEFAULT_LEASE_MS,
  DEFAULT_MAX_ATTEMPTS,
  FIXED_MODALITY_ENGINES,
  ALLOWED_ENGINE_OVERRIDES,
  getFixedEngine,
  resolveTaskEngine,
  getEngineRetryOptions,
  normalizeExecutorFields,
  canClaimTask,
  isLeaseExpired,
  getRetryDecision,
  computeCheckpointResume,
} from '../src/core/executorProtocol.js';
import { maskSecrets, sanitizeLogUrl, mediaErrorMessage } from './webBridge.mjs';

function queueFilePath(dataDir) {
  return path.resolve(dataDir, 'task-queue.json');
}

function cancelMarkerPath(dataDir, taskId) {
  const safeId = String(taskId || '').replace(/[^A-Za-z0-9_.-]/g, '_');
  return path.resolve(dataDir, 'task-cancels', `${safeId}.cancel`);
}

function writeCancelMarker(dataDir, taskId, reason = '') {
  const marker = cancelMarkerPath(dataDir, taskId);
  fs.mkdirSync(path.dirname(marker), { recursive: true });
  const tmp = `${marker}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({
    taskId: String(taskId || ''),
    reason: maskSecrets(String(reason || '用户已取消')),
    cancelledAt: new Date().toISOString(),
  }, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, marker);
  return marker;
}

function hasCancelMarker(dataDir, taskId) {
  if (!taskId) return false;
  return fs.existsSync(cancelMarkerPath(dataDir, taskId));
}

function clearCancelMarker(dataDir, taskId) {
  const marker = cancelMarkerPath(dataDir, taskId);
  if (fs.existsSync(marker)) {
    try { fs.unlinkSync(marker); } catch { /* ignore */ }
  }
}

export function appendQueueTaskLog(dataDir, taskId, entry = {}) {
  const safeId = String(taskId || '').replace(/[^A-Za-z0-9_.-]/g, '_');
  if (!safeId) return { ok: false, error: 'TASK_ID_REQUIRED' };
  const logFile = path.resolve(dataDir, 'task-logs', `${safeId}.log.jsonl`);
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const sanitized = { ts: new Date().toISOString(), event: maskSecrets(String(entry.event || 'info')).slice(0, 80) };
  for (const [k, v] of Object.entries(entry || {})) {
    if (k === 'ts' || k === 'event' || v === undefined) continue;
    if (/^(?:api[-_]?key|apikey|token|access[-_]?token|refresh[-_]?token|authorization|cookie|secret|password|passwd|credential|session)$/i.test(k)) continue;
    if (/(?:url|uri|endpoint)$/i.test(k) && typeof v === 'string') sanitized[k] = sanitizeLogUrl(v);
    else if (typeof v === 'string') sanitized[k] = maskSecrets(v);
    else sanitized[k] = v;
  }
  fs.appendFileSync(logFile, JSON.stringify(sanitized) + '\n', 'utf-8');
  return { ok: true, logFile, entry: sanitized };
}

export function readQueueTaskLog(dataDir, taskId) {
  const safeId = String(taskId || '').replace(/[^A-Za-z0-9_.-]/g, '_');
  const logFile = path.resolve(dataDir, 'task-logs', `${safeId}.log.jsonl`);
  if (!fs.existsSync(logFile)) return { ok: true, logFile, entries: [] };
  const entries = [];
  for (const line of fs.readFileSync(logFile, 'utf-8').split('\n').filter(Boolean)) {
    try { entries.push(JSON.parse(line)); } catch { /* skip broken line */ }
  }
  return { ok: true, logFile, entries };
}

class CorruptQueueJsonError extends Error {
  constructor(filePath, backupPath, cause) {
    super(`task-queue.json 损坏，已备份至 ${path.basename(backupPath)} 且未清空原文件：${mediaErrorMessage(cause)}`);
    this.name = 'CorruptQueueJsonError';
    this.code = 'CORRUPT_JSON';
    this.status = 500;
    this.filePath = filePath;
    this.backupPath = backupPath;
  }
}

function corruptErrorResult(err) {
  return {
    ok: false,
    status: 500,
    error: 'CORRUPT_JSON',
    code: 'CORRUPT_JSON',
    filePath: err.filePath,
    backupPath: err.backupPath,
    message: err.message,
  };
}

function readQueueState(dataDir) {
  const file = queueFilePath(dataDir);
  if (!fs.existsSync(file)) return { tasks: [], executors: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new SyntaxError('task-queue.json root must be a JSON object');
    }
    const tasks = Array.isArray(parsed?.tasks) ? parsed.tasks.map(hydrateTask) : [];
    const executors = Array.isArray(parsed?.executors) ? parsed.executors : [];
    return { tasks, executors };
  } catch (err) {
    const backupPath = `${file}.corrupt`;
    try { fs.copyFileSync(file, backupPath); } catch { /* keep error explicit */ }
    throw new CorruptQueueJsonError(file, backupPath, err);
  }
}

function assertLeaseMatchFailClosed(current, executorId, leaseToken, { requireToken = true } = {}) {
  if (!executorId) {
    return { ok: false, status: 409, error: 'LEASE_OWNER_REQUIRED' };
  }
  const hasIssuedLease = Boolean(current.leaseToken);
  if (requireToken && hasIssuedLease && !leaseToken) {
    return { ok: false, status: 409, error: 'LEASE_TOKEN_REQUIRED' };
  }
  if (current.executorId && current.executorId !== executorId) {
    return { ok: false, status: 409, error: 'LEASE_OWNER_MISMATCH', holder: current.executorId };
  }
  if (hasIssuedLease && leaseToken && current.leaseToken !== leaseToken) {
    return { ok: false, status: 409, error: 'LEASE_TOKEN_MISMATCH' };
  }
  if (!hasIssuedLease && requireToken && current.executorId && !leaseToken) {
    return { ok: false, status: 409, error: 'LEASE_TOKEN_REQUIRED' };
  }
  return null;
}

function nowIso(nowInput) {
  if (nowInput === undefined || nowInput === null || nowInput === '') {
    return new Date().toISOString();
  }
  const d = new Date(nowInput);
  return Number.isFinite(d.getTime()) ? d.toISOString() : new Date().toISOString();
}

function nowMs(nowInput) {
  return Date.parse(nowIso(nowInput));
}

function hydrateTask(task) {
  if (!task || typeof task !== 'object') return task;
  const execFields = normalizeExecutorFields(task);
  return {
    ...task,
    ...execFields,
  };
}

function writeQueueStateAtomic(dataDir, state) {
  const file = queueFilePath(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  const tasks = (state.tasks || []).map(hydrateTask);
  const executors = Array.isArray(state.executors) ? state.executors : [];
  fs.writeFileSync(tmp, JSON.stringify({
    version: '1.1',
    concurrencyCap: DEFAULT_CONCURRENCY_CAP,
    fixedEngines: FIXED_MODALITY_ENGINES,
    allowedEngineOverrides: ALLOWED_ENGINE_OVERRIDES,
    updatedAt: new Date().toISOString(),
    executors,
    tasks,
  }, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, file);
}

const TERMINAL_QUEUE_STATUSES = new Set(['succeeded', 'completed', 'failed', 'cancelled']);

function isTopoLayerReady(tasks, candidate) {
  if (!candidate || !candidate.groupId || !Number.isInteger(candidate.topoLayer)) {
    return true;
  }
  const gid = candidate.groupId;
  const myLayer = candidate.topoLayer;
  if (myLayer <= 0) return true;
  for (const other of tasks) {
    if (!other || other.id === candidate.id) continue;
    if (other.groupId !== gid) continue;
    if (!Number.isInteger(other.topoLayer)) continue;
    if (other.topoLayer < myLayer && !TERMINAL_QUEUE_STATUSES.has(other.status)) {
      return false;
    }
  }
  return true;
}

function promoteQueuedTasks(tasks, caps = {}, nowInput, options = {}) {
  const ts = nowMs(nowInput);
  const tsIso = new Date(ts).toISOString();
  const leaseExpiresAt = new Date(ts + DEFAULT_LEASE_MS).toISOString();
  const promoted = [];
  for (const t of tasks) {
    if (t.status !== 'queued') continue;
    if (t.phase === 'retry_wait' && t.nextRetryAt && Date.parse(t.nextRetryAt) > ts) continue;
    if (!isTopoLayerReady(tasks, t)) continue;
    if (canStartNextTask(tasks, t.modality, caps)) {
      const executorId = String(t.executorId || options.promoteExecutorId || `scheduler_${process.pid}`).trim();
      const leaseToken = `lease_${crypto.randomBytes(8).toString('hex')}`;
      const tr = transitionQueueTask(t, 'running', {
        progress: Math.max(10, Number(t.progress) || 0),
        phase: 'running',
        nextRetryAt: '',
        executorId,
        leaseToken,
        heartbeatAt: tsIso,
        leaseExpiresAt,
      });
      if (tr.ok) {
        Object.assign(t, hydrateTask({
          ...tr.task,
          attempt: tr.task.attempts,
        }));
        promoted.push({
          taskId: t.id,
          executorId: t.executorId,
          leaseToken: t.leaseToken,
          leaseExpiresAt: t.leaseExpiresAt,
        });
      }
    }
  }
  return promoted;
}

function mergeCheckpoint(existing, patchCheckpoint, lastCompletedStep, tsIso) {
  const base = (existing && typeof existing === 'object')
    ? { ...existing, data: existing.data && typeof existing.data === 'object' ? { ...existing.data } : {} }
    : { step: 0, totalSteps: 3, lastCompletedStep: '', data: {}, updatedAt: tsIso };
  if (patchCheckpoint && typeof patchCheckpoint === 'object') {
    if (Number.isFinite(Number(patchCheckpoint.step))) {
      base.step = Math.max(base.step, Math.floor(Number(patchCheckpoint.step)));
    }
    if (Number.isFinite(Number(patchCheckpoint.totalSteps))) {
      base.totalSteps = Math.max(1, Math.floor(Number(patchCheckpoint.totalSteps)));
    }
    if (patchCheckpoint.lastCompletedStep !== undefined && String(patchCheckpoint.lastCompletedStep).trim()) {
      base.lastCompletedStep = String(patchCheckpoint.lastCompletedStep).trim();
    }
    if (patchCheckpoint.data && typeof patchCheckpoint.data === 'object') {
      base.data = { ...base.data, ...patchCheckpoint.data };
    }
  }
  if (lastCompletedStep !== undefined && String(lastCompletedStep).trim()) {
    base.lastCompletedStep = String(lastCompletedStep).trim();
  }
  base.updatedAt = tsIso;
  return base;
}

function touchExecutor(executors, executorId, tsIso, extra = {}) {
  const id = String(executorId || '').trim();
  if (!id) return executors;
  const idx = executors.findIndex((e) => e.executorId === id);
  const base = {
    executorId: id,
    label: String(extra.label || (idx >= 0 ? executors[idx].label : id)),
    kind: String(extra.kind || (idx >= 0 ? executors[idx].kind : 'worker')),
    modalities: Array.isArray(extra.modalities) && extra.modalities.length
      ? extra.modalities
      : (idx >= 0 && Array.isArray(executors[idx].modalities) ? executors[idx].modalities : ['text', 'image', 'video', 'audio']),
    lastHeartbeatAt: tsIso,
    registeredAt: idx >= 0 ? executors[idx].registeredAt : tsIso,
  };
  if (idx >= 0) executors[idx] = { ...executors[idx], ...base };
  else executors.push(base);
  return executors;
}

export function listExecutors(dataDir) {
  let state;
  try { state = readQueueState(dataDir); } catch (err) {
    if (err instanceof CorruptQueueJsonError) return corruptErrorResult(err);
    throw err;
  }
  const { tasks, executors } = state;
  const enriched = executors.map((ex) => {
    const activeTasks = tasks.filter((t) => t.executorId === ex.executorId && (t.status === 'running' || t.phase === 'claimed'));
    return {
      ...ex,
      activeCount: activeTasks.length,
      activeTaskIds: activeTasks.map((t) => t.id),
    };
  });
  return {
    ok: true,
    fixedEngines: FIXED_MODALITY_ENGINES,
    executors: enriched,
    summary: summarizeQueue(tasks),
  };
}

export function registerExecutor(dataDir, descriptor = {}) {
  const executorId = String(descriptor.executorId || descriptor.id || '').trim();
  if (!executorId) {
    return { ok: false, status: 400, error: 'EXECUTOR_ID_REQUIRED' };
  }
  let state;
  try { state = readQueueState(dataDir); } catch (err) {
    if (err instanceof CorruptQueueJsonError) return corruptErrorResult(err);
    throw err;
  }
  const tsIso = nowIso(descriptor.now);
  touchExecutor(state.executors, executorId, tsIso, descriptor);
  writeQueueStateAtomic(dataDir, state);
  const saved = state.executors.find((e) => e.executorId === executorId);
  return {
    ok: true,
    status: 200,
    executor: saved,
    fixedEngines: FIXED_MODALITY_ENGINES,
  };
}

export function listQueueTasks(dataDir, options = {}) {
  let state;
  try { state = readQueueState(dataDir); } catch (err) {
    if (err instanceof CorruptQueueJsonError) return corruptErrorResult(err);
    throw err;
  }
  const { tasks, executors } = state;
  const modality = String(options.modality || '').trim().toLowerCase();
  const filtered = modality ? tasks.filter((t) => t.modality === modality) : tasks;
  return {
    ok: true,
    modalities: QUEUE_MODALITIES,
    fixedEngines: FIXED_MODALITY_ENGINES,
    allowedEngineOverrides: ALLOWED_ENGINE_OVERRIDES,
    executors,
    summary: summarizeQueue(tasks, options.caps),
    tasks: filtered,
  };
}

export function enqueueQueueTask(dataDir, rawTask = {}, options = {}) {
  let state;
  try { state = readQueueState(dataDir); } catch (err) {
    if (err instanceof CorruptQueueJsonError) return corruptErrorResult(err);
    throw err;
  }
  const baseTask = createQueueTask({ ...rawTask, status: 'queued' });
  const resolved = resolveTaskEngine({
    modality: baseTask.modality,
    engineOverride: rawTask.engineOverride,
  });
  if (!resolved.ok) {
    return {
      ok: false,
      status: resolved.status || 400,
      code: resolved.code,
      error: resolved.error,
    };
  }
  const topoMeta = extractQueueTopologyMeta(rawTask);
  const task = hydrateTask({
    ...baseTask,
    provider: resolved.provider,
    engineId: resolved.engineId,
    engineLabel: resolved.engineLabel,
    effectiveEngine: resolved.effectiveEngine,
    displayLabel: resolved.displayLabel,
    engineOverride: resolved.engineOverride,
    overrideApplied: resolved.overrideApplied,
    mode: resolved.mode,
    nodeId: rawTask.nodeId ? String(rawTask.nodeId).trim() : (baseTask.nodeId || ''),
    ...(topoMeta.groupId ? { groupId: topoMeta.groupId } : {}),
    ...(topoMeta.topoLayer !== null ? { topoLayer: topoMeta.topoLayer } : {}),
    ...(topoMeta.source ? { source: topoMeta.source } : {}),
    ...(topoMeta.reason ? { reason: topoMeta.reason } : {}),
    maxAttempts: Math.max(1, Number(rawTask.maxAttempts ?? DEFAULT_MAX_ATTEMPTS) || DEFAULT_MAX_ATTEMPTS),
    phase: 'queued',
    checkpoint: rawTask.checkpoint || { step: 0, totalSteps: Number(rawTask.totalSteps) || 3, lastCompletedStep: '', data: {} },
    idempotencyKey: String(rawTask.idempotencyKey || '').trim(),
  });
  state.tasks.unshift(task);
  const promoted = (options.autoStart !== false && rawTask.autoStart !== false)
    ? promoteQueuedTasks(state.tasks, options.caps, options.now)
    : [];
  writeQueueStateAtomic(dataDir, state);
  const saved = state.tasks.find((t) => t.id === task.id) || task;
  return {
    ok: true,
    status: 201,
    task: saved,
    ...(promoted.length ? { promoted } : {}),
    summary: summarizeQueue(state.tasks, options.caps),
  };
}

export function claimQueueTask(dataDir, options = {}) {
  const executorId = String(options.executorId || '').trim();
  if (!executorId) {
    return { ok: false, status: 400, error: 'EXECUTOR_ID_REQUIRED' };
  }
  const leaseMs = Math.max(1000, Number(options.leaseMs ?? DEFAULT_LEASE_MS) || DEFAULT_LEASE_MS);
  const tsIso = nowIso(options.now);
  const ts = nowMs(options.now);
  const state = (() => {
    try { return readQueueState(dataDir); } catch (err) {
      if (err instanceof CorruptQueueJsonError) return err;
      throw err;
    }
  })();
  if (state instanceof CorruptQueueJsonError) return corruptErrorResult(state);
  const targetId = String(options.taskId || '').trim();
  const filterModality = String(options.modality || '').trim().toLowerCase();
  const allowedMods = Array.isArray(options.modalities) && options.modalities.length
    ? new Set(options.modalities.map((m) => String(m).toLowerCase()))
    : null;

  let idx = -1;
  let lastDenied = null;

  if (targetId) {
    idx = state.tasks.findIndex((t) => t.id === targetId);
    if (idx < 0) return { ok: false, status: 404, error: `TASK_NOT_FOUND:${targetId}` };
    if (state.tasks[idx].status === 'cancelled' || hasCancelMarker(dataDir, targetId)) {
      return { ok: false, status: 409, error: 'TASK_CANCELLED', cancelMarkerPresent: hasCancelMarker(dataDir, targetId) };
    }
    const check = canClaimTask(state.tasks[idx], executorId, ts);
    if (!check.ok) {
      return {
        ok: false,
        status: check.reason === 'LEASE_HELD' ? 409 : 409,
        error: check.reason,
        holder: check.holder || '',
        leaseExpiresAt: check.leaseExpiresAt || '',
        nextRetryAt: check.nextRetryAt || '',
        task: state.tasks[idx],
      };
    }
    if (!isTopoLayerReady(state.tasks, state.tasks[idx])) {
      return {
        ok: false,
        status: 409,
        error: 'TOPO_LAYER_BLOCKED',
        groupId: state.tasks[idx].groupId,
        topoLayer: state.tasks[idx].topoLayer,
        task: state.tasks[idx],
      };
    }
  } else {
    for (let i = 0; i < state.tasks.length; i += 1) {
      const candidate = state.tasks[i];
      if (candidate.status === 'cancelled' || hasCancelMarker(dataDir, candidate.id)) continue;
      if (filterModality && candidate.modality !== filterModality) continue;
      if (allowedMods && !allowedMods.has(candidate.modality)) continue;
      if (!isTopoLayerReady(state.tasks, candidate)) {
        lastDenied = { ok: false, reason: 'TOPO_LAYER_BLOCKED' };
        continue;
      }
      const check = canClaimTask(candidate, executorId, ts);
      if (check.ok) {
        idx = i;
        break;
      }
      lastDenied = check;
    }
    if (idx < 0) {
      return {
        ok: true,
        status: 200,
        claimed: false,
        task: null,
        reason: lastDenied?.reason || 'NO_CLAIMABLE_TASK',
        summary: summarizeQueue(state.tasks, options.caps),
      };
    }
  }

  const current = state.tasks[idx];
  const overrideInput = options.engineOverride !== undefined ? options.engineOverride : current.engineOverride;
  const resolved = resolveTaskEngine({
    modality: current.modality,
    engineOverride: overrideInput,
  });
  if (!resolved.ok) {
    return {
      ok: false,
      status: resolved.status || 400,
      code: resolved.code,
      error: resolved.error,
    };
  }
  const leaseToken = `lease_${crypto.randomBytes(8).toString('hex')}`;
  const leaseExpiresAt = new Date(ts + leaseMs).toISOString();
  const isRenewal = (current.status === 'running' || current.phase === 'claimed') && current.executorId === executorId && !isLeaseExpired(current, ts);
  const nextAttempts = isRenewal ? Math.max(1, Number(current.attempts) || 1) : (Number(current.attempts) || 0) + 1;
  const resumeInfo = computeCheckpointResume(current);

  const updated = hydrateTask({
    ...current,
    provider: resolved.provider,
    engineId: resolved.engineId,
    engineLabel: resolved.engineLabel,
    effectiveEngine: resolved.effectiveEngine,
    displayLabel: resolved.displayLabel,
    engineOverride: resolved.engineOverride,
    overrideApplied: resolved.overrideApplied,
    mode: resolved.mode,
    status: 'running',
    phase: 'claimed',
    executorId,
    leaseToken,
    leaseExpiresAt,
    heartbeatAt: tsIso,
    attempts: nextAttempts,
    attempt: nextAttempts,
    nextRetryAt: '',
    failureKind: '',
    failureLabel: '',
    failureAction: '',
    needsHuman: false,
    retryable: false,
    error: '',
    updatedAt: tsIso,
  });

  state.tasks[idx] = updated;
  touchExecutor(state.executors, executorId, tsIso, { modalities: options.modalities });
  writeQueueStateAtomic(dataDir, state);

  return {
    ok: true,
    status: 200,
    claimed: true,
    reclaimed: isLeaseExpired(current, ts),
    leaseToken,
    leaseExpiresAt,
    resumeFrom: resumeInfo,
    task: updated,
    summary: summarizeQueue(state.tasks, options.caps),
  };
}

export function heartbeatQueueTask(dataDir, taskId, options = {}) {
  const id = String(taskId || '').trim();
  const executorId = String(options.executorId || '').trim();
  const leaseToken = String(options.leaseToken || '').trim();
  const leaseMs = Math.max(1000, Number(options.leaseMs ?? DEFAULT_LEASE_MS) || DEFAULT_LEASE_MS);
  const tsIso = nowIso(options.now);
  const ts = nowMs(options.now);

  let state;
  try { state = readQueueState(dataDir); } catch (err) {
    if (err instanceof CorruptQueueJsonError) return corruptErrorResult(err);
    throw err;
  }
  const idx = state.tasks.findIndex((t) => t.id === id);
  if (idx < 0) return { ok: false, status: 404, error: `TASK_NOT_FOUND:${id}` };
  const current = state.tasks[idx];

  if (current.status === 'cancelled' || hasCancelMarker(dataDir, id)) {
    return { ok: false, status: 409, error: 'TASK_CANCELLED', cancelMarkerPresent: hasCancelMarker(dataDir, id) };
  }
  if (current.status !== 'running' && current.phase !== 'claimed') {
    return { ok: false, status: 409, error: `TASK_NOT_RUNNING:${current.status}` };
  }
  const leaseErr = assertLeaseMatchFailClosed(current, executorId, leaseToken, { requireToken: true });
  if (leaseErr) return leaseErr;

  const checkpoint = mergeCheckpoint(current.checkpoint, options.checkpoint, options.lastCompletedStep, tsIso);
  const progress = options.progress !== undefined
    ? Math.max(0, Math.min(100, Number(options.progress)))
    : Math.max(Number(current.progress) || 0, Math.round((checkpoint.step / checkpoint.totalSteps) * 100));
  const leaseExpiresAt = new Date(ts + leaseMs).toISOString();

  const updated = hydrateTask({
    ...current,
    status: 'running',
    phase: 'running',
    progress,
    heartbeatAt: tsIso,
    leaseExpiresAt,
    checkpoint,
    lastCompletedStep: checkpoint.lastCompletedStep,
    updatedAt: tsIso,
  });

  state.tasks[idx] = updated;
  if (executorId || current.executorId) {
    touchExecutor(state.executors, executorId || current.executorId, tsIso);
  }
  writeQueueStateAtomic(dataDir, state);

  return {
    ok: true,
    status: 200,
    leaseToken: updated.leaseToken,
    leaseExpiresAt,
    task: updated,
    summary: summarizeQueue(state.tasks, options.caps),
  };
}

export function completeQueueTask(dataDir, taskId, options = {}) {
  const id = String(taskId || '').trim();
  const executorId = String(options.executorId || '').trim();
  const leaseToken = String(options.leaseToken || '').trim();
  const idempotencyKey = String(options.idempotencyKey || '').trim();
  const tsIso = nowIso(options.now);

  let state;
  try { state = readQueueState(dataDir); } catch (err) {
    if (err instanceof CorruptQueueJsonError) return corruptErrorResult(err);
    throw err;
  }
  const idx = state.tasks.findIndex((t) => t.id === id);
  if (idx < 0) return { ok: false, status: 404, error: `TASK_NOT_FOUND:${id}` };
  const current = state.tasks[idx];

  // Cancel-marker guard: a late completion must NEVER overwrite a cancelled task
  if (current.status === 'cancelled' || hasCancelMarker(dataDir, id)) {
    return { ok: false, status: 409, error: 'TASK_CANCELLED', cancelMarkerPresent: hasCancelMarker(dataDir, id) };
  }

  // Idempotent callback check
  if (current.status === 'succeeded') {
    if (!idempotencyKey || !current.idempotencyKey || current.idempotencyKey === idempotencyKey) {
      return {
        ok: true,
        status: 200,
        idempotent: true,
        task: current,
        summary: summarizeQueue(state.tasks, options.caps),
      };
    }
    return { ok: false, status: 409, error: 'IDEMPOTENCY_KEY_CONFLICT', task: current };
  }

  if (current.status === 'running' || current.phase === 'claimed') {
    const leaseErr = assertLeaseMatchFailClosed(current, executorId, leaseToken, { requireToken: true });
    if (leaseErr) return leaseErr;
  } else if (current.status !== 'queued') {
    return { ok: false, status: 409, error: `CANNOT_COMPLETE_FROM_STATUS:${current.status}` };
  }

  const checkpoint = mergeCheckpoint(
    current.checkpoint,
    options.checkpoint || { step: current.checkpoint?.totalSteps || 3 },
    options.lastCompletedStep || 'completed',
    tsIso,
  );
  const resolvedComplete = resolveTaskEngine(current);
  const engineComplete = resolvedComplete.ok ? resolvedComplete : resolveTaskEngine(current.modality, '');
  const resultPayload = {
    ...(options.result && typeof options.result === 'object' ? options.result : { output: options.result ?? null }),
    completedAt: tsIso,
    idempotencyKey: idempotencyKey || current.idempotencyKey || '',
    provider: engineComplete.provider,
    engineId: engineComplete.engineId,
    effectiveEngine: engineComplete.effectiveEngine,
    engineOverride: engineComplete.engineOverride,
    overrideApplied: engineComplete.overrideApplied,
  };

  const updated = hydrateTask({
    ...current,
    status: 'succeeded',
    phase: 'completed',
    progress: 100,
    error: '',
    failureKind: '',
    failureLabel: '',
    failureAction: '',
    needsHuman: false,
    retryable: false,
    nextRetryAt: '',
    leaseToken: '',
    leaseExpiresAt: '',
    heartbeatAt: tsIso,
    checkpoint,
    lastCompletedStep: checkpoint.lastCompletedStep,
    idempotencyKey: idempotencyKey || current.idempotencyKey || '',
    result: resultPayload,
    updatedAt: tsIso,
  });

  state.tasks[idx] = updated;
  const promoted = options.autoStart !== false
    ? promoteQueuedTasks(state.tasks, options.caps, options.now)
    : [];
  writeQueueStateAtomic(dataDir, state);

  return {
    ok: true,
    status: 200,
    idempotent: false,
    task: updated,
    ...(promoted.length ? { promoted } : {}),
    summary: summarizeQueue(state.tasks, options.caps),
  };
}

export function failQueueTask(dataDir, taskId, options = {}) {
  const id = String(taskId || '').trim();
  const executorId = String(options.executorId || '').trim();
  const leaseToken = String(options.leaseToken || '').trim();
  const tsIso = nowIso(options.now);

  let state;
  try { state = readQueueState(dataDir); } catch (err) {
    if (err instanceof CorruptQueueJsonError) return corruptErrorResult(err);
    throw err;
  }
  const idx = state.tasks.findIndex((t) => t.id === id);
  if (idx < 0) return { ok: false, status: 404, error: `TASK_NOT_FOUND:${id}` };
  const current = state.tasks[idx];

  if (current.status === 'cancelled' || hasCancelMarker(dataDir, id)) {
    return { ok: false, status: 409, error: 'TASK_CANCELLED', cancelMarkerPresent: hasCancelMarker(dataDir, id) };
  }
  if (current.status === 'succeeded') {
    return { ok: false, status: 409, error: 'TASK_ALREADY_SUCCEEDED', task: current };
  }
  if (current.status === 'running' || current.phase === 'claimed') {
    const leaseErr = assertLeaseMatchFailClosed(current, executorId, leaseToken, { requireToken: true });
    if (leaseErr) return leaseErr;
  }

  const resolvedFail = resolveTaskEngine(current);
  const engineFail = resolvedFail.ok ? resolvedFail : resolveTaskEngine(current.modality, '');
  const failureEngineId = engineFail.overrideApplied ? engineFail.engineOverride : engineFail.provider;
  const effectiveAttempts = Math.max(1, Number(current.attempts) || 1);
  const maxAttempts = Math.max(1, Number(options.maxAttempts ?? current.maxAttempts ?? DEFAULT_MAX_ATTEMPTS) || DEFAULT_MAX_ATTEMPTS);
  const decision = getRetryDecision(
    {
      kind: options.kind || options.failureKind,
      code: options.code,
      statusCode: options.statusCode,
      message: mediaErrorMessage(options.error || options.message || ''),
    },
    effectiveAttempts,
    {
      maxAttempts,
      baseDelayMs: options.baseDelayMs,
      maxDelayMs: options.maxDelayMs,
      now: tsIso,
      engine: engineFail.overrideApplied ? engineFail.engineOverride : '',
    },
  );
  const retryOptions = getEngineRetryOptions(engineFail);

  const checkpoint = mergeCheckpoint(current.checkpoint, options.checkpoint, options.lastCompletedStep, tsIso);

  const updated = hydrateTask({
    ...current,
    status: decision.nextStatus,
    phase: decision.nextPhase,
    error: maskSecrets(decision.message),
    failureKind: decision.kind,
    failureEngine: failureEngineId,
    failureLabel: decision.label,
    failureAction: decision.action,
    retryable: decision.shouldAutoRetry,
    needsHuman: decision.needsHuman,
    retryOptions,
    attempts: effectiveAttempts,
    attempt: effectiveAttempts,
    maxAttempts,
    nextRetryAt: decision.nextRetryAt,
    leaseToken: '',
    leaseExpiresAt: '',
    checkpoint,
    lastCompletedStep: checkpoint.lastCompletedStep,
    updatedAt: tsIso,
  });

  state.tasks[idx] = updated;
  const promoted = (decision.nextStatus === 'failed' && options.autoStart !== false)
    ? promoteQueuedTasks(state.tasks, options.caps, options.now)
    : [];
  writeQueueStateAtomic(dataDir, state);
  appendQueueTaskLog(dataDir, id, {
    event: 'task_failed',
    kind: decision.kind,
    error: updated.error,
    nextStatus: decision.nextStatus,
  });

  return {
    ok: true,
    status: 200,
    decision,
    task: updated,
    ...(promoted.length ? { promoted } : {}),
    summary: summarizeQueue(state.tasks, options.caps),
  };
}

export function releaseQueueTaskLease(dataDir, taskId, options = {}) {
  const id = String(taskId || '').trim();
  const executorId = String(options.executorId || '').trim();
  const leaseToken = String(options.leaseToken || '').trim();
  const tsIso = nowIso(options.now);

  let state;
  try { state = readQueueState(dataDir); } catch (err) {
    if (err instanceof CorruptQueueJsonError) return corruptErrorResult(err);
    throw err;
  }
  const idx = state.tasks.findIndex((t) => t.id === id);
  if (idx < 0) return { ok: false, status: 404, error: `TASK_NOT_FOUND:${id}` };
  const current = state.tasks[idx];

  if (current.status === 'succeeded' || current.status === 'cancelled') {
    return { ok: false, status: 409, error: `TASK_TERMINAL:${current.status}` };
  }
  if (!options.force) {
    const leaseErr = assertLeaseMatchFailClosed(current, executorId, leaseToken, { requireToken: true });
    if (leaseErr) return leaseErr;
  }

  const updated = hydrateTask({
    ...current,
    status: 'queued',
    phase: 'queued',
    executorId: '',
    leaseToken: '',
    leaseExpiresAt: '',
    error: options.reason ? String(options.reason) : current.error,
    updatedAt: tsIso,
  });

  state.tasks[idx] = updated;
  writeQueueStateAtomic(dataDir, state);

  return {
    ok: true,
    status: 200,
    resumeFrom: computeCheckpointResume(updated),
    task: updated,
    summary: summarizeQueue(state.tasks, options.caps),
  };
}

export function resumeQueueTask(dataDir, taskId, options = {}) {
  const id = String(taskId || '').trim();
  const tsIso = nowIso(options.now);

  let state;
  try { state = readQueueState(dataDir); } catch (err) {
    if (err instanceof CorruptQueueJsonError) return corruptErrorResult(err);
    throw err;
  }
  const idx = state.tasks.findIndex((t) => t.id === id);
  if (idx < 0) return { ok: false, status: 404, error: `TASK_NOT_FOUND:${id}` };
  const current = state.tasks[idx];

  if (current.status === 'succeeded') {
    return { ok: false, status: 409, error: 'TASK_ALREADY_SUCCEEDED', task: current };
  }

  const hasHandle = Boolean(current.externalTaskUrl || current.externalHandle || current.externalTaskId);
  const expired = current.downloadExpired === true || current.phase === 'download_expired';
  const pollOnly = (hasHandle || expired) && options.forceResubmit !== true;

  const resumeOverride = options.fallbackToDefault === true
    ? ''
    : (options.engineOverride !== undefined ? options.engineOverride : current.engineOverride);
  const resolvedResume = resolveTaskEngine({
    modality: current.modality,
    engineOverride: resumeOverride,
  });
  if (!resolvedResume.ok) {
    return {
      ok: false,
      status: resolvedResume.status || 400,
      code: resolvedResume.code,
      error: resolvedResume.error,
    };
  }
  const resumeInfo = computeCheckpointResume(current);
  const progress = Math.max(
    Number(current.progress) || 0,
    Math.round((resumeInfo.completedStep / resumeInfo.totalSteps) * 100),
  );

  const updated = hydrateTask({
    ...current,
    provider: resolvedResume.provider,
    engineId: resolvedResume.engineId,
    engineLabel: resolvedResume.engineLabel,
    effectiveEngine: resolvedResume.effectiveEngine,
    displayLabel: resolvedResume.displayLabel,
    engineOverride: resolvedResume.engineOverride,
    overrideApplied: resolvedResume.overrideApplied,
    mode: resolvedResume.mode,
    status: 'queued',
    phase: pollOnly ? (expired ? 'refresh_link_only' : 'poll_status_only') : 'queued',
    ...(pollOnly ? {
      recoveryAction: expired ? 'refresh_status_only' : 'poll_status_only',
      resubmitAllowed: false,
    } : {
      recoveryAction: 'submit',
      resubmitAllowed: true,
    }),
    progress: current.status === 'cancelled' && !pollOnly ? 0 : progress,
    error: '',
    failureKind: '',
    failureEngine: '',
    failureLabel: '',
    failureAction: '',
    retryable: false,
    needsHuman: false,
    retryOptions: [],
    nextRetryAt: '',
    executorId: '',
    leaseToken: '',
    leaseExpiresAt: '',
    updatedAt: tsIso,
  });

  state.tasks[idx] = updated;
  writeQueueStateAtomic(dataDir, state);
  clearCancelMarker(dataDir, id);
  appendQueueTaskLog(dataDir, id, {
    event: pollOnly ? 'task_resume_poll_only' : 'task_resumed',
    externalTaskUrl: updated.externalTaskUrl || '',
    resubmitAllowed: !pollOnly,
  });

  return {
    ok: true,
    status: 200,
    pollOnly,
    resubmitAllowed: !pollOnly,
    action: pollOnly ? (expired ? 'refresh_status_only' : 'poll_status_only') : 'submit',
    resumeFrom: resumeInfo,
    task: updated,
    summary: summarizeQueue(state.tasks, options.caps),
  };
}

export function reclaimExpiredLeases(dataDir, options = {}) {
  const tsIso = nowIso(options.now);
  const ts = nowMs(options.now);
  const reclaimUnleased = options.reclaimUnleased !== false;
  let state;
  try { state = readQueueState(dataDir); } catch (err) {
    if (err instanceof CorruptQueueJsonError) return corruptErrorResult(err);
    throw err;
  }
  const reclaimedIds = [];

  for (let i = 0; i < state.tasks.length; i += 1) {
    const t = state.tasks[i];
    const isRunningOrClaimed = t.status === 'running' || t.phase === 'claimed';
    const missingLease = reclaimUnleased && !t.leaseExpiresAt;
    if (isRunningOrClaimed && (isLeaseExpired(t, ts) || missingLease)) {
      state.tasks[i] = hydrateTask({
        ...t,
        status: 'queued',
        phase: 'queued',
        executorId: '',
        leaseToken: '',
        leaseExpiresAt: '',
        error: missingLease
          ? '缺少租约的遗留运行中任务，已自动回收等待续跑'
          : '租约超时，已自动回收等待续跑',
        updatedAt: tsIso,
      });
      reclaimedIds.push(t.id);
    }
  }

  if (reclaimedIds.length > 0) {
    writeQueueStateAtomic(dataDir, state);
  }

  return {
    ok: true,
    status: 200,
    reclaimedCount: reclaimedIds.length,
    reclaimedIds,
    summary: summarizeQueue(state.tasks, options.caps),
  };
}

export function recordTaskExternalHandle(dataDir, taskId, handleInfo = {}) {
  const id = String(taskId || '').trim();
  let state;
  try { state = readQueueState(dataDir); } catch (err) {
    if (err instanceof CorruptQueueJsonError) return corruptErrorResult(err);
    throw err;
  }
  const idx = state.tasks.findIndex((t) => t.id === id);
  if (idx < 0) return { ok: false, status: 404, error: `TASK_NOT_FOUND:${id}` };
  const current = state.tasks[idx];
  const externalTaskUrl = handleInfo.externalTaskUrl ? sanitizeLogUrl(handleInfo.externalTaskUrl) : (current.externalTaskUrl || '');
  const externalHandle = handleInfo.externalHandle ? maskSecrets(String(handleInfo.externalHandle).trim()) : (current.externalHandle || '');
  const externalTaskId = handleInfo.externalTaskId ? maskSecrets(String(handleInfo.externalTaskId).trim()) : (current.externalTaskId || '');
  const updated = hydrateTask({
    ...current,
    externalTaskUrl,
    externalHandle,
    externalTaskId,
    resubmitAllowed: false,
    updatedAt: nowIso(handleInfo.now),
  });
  state.tasks[idx] = updated;
  writeQueueStateAtomic(dataDir, state);
  appendQueueTaskLog(dataDir, id, {
    event: 'external_handle_recorded',
    externalTaskUrl,
    externalHandle,
    externalTaskId,
  });
  return { ok: true, status: 200, task: updated, resubmitAllowed: false };
}

export function markTaskDownloadExpired(dataDir, taskId, info = {}) {
  const id = String(taskId || '').trim();
  let state;
  try { state = readQueueState(dataDir); } catch (err) {
    if (err instanceof CorruptQueueJsonError) return corruptErrorResult(err);
    throw err;
  }
  const idx = state.tasks.findIndex((t) => t.id === id);
  if (idx < 0) return { ok: false, status: 404, error: `TASK_NOT_FOUND:${id}` };
  const current = state.tasks[idx];
  const expiredAt = nowIso(info.now);
  const reason = maskSecrets(String(info.reason || 'MEDIA_ASSET_URL_EXPIRED'));
  const updated = hydrateTask({
    ...current,
    phase: 'download_expired',
    downloadExpired: true,
    downloadExpiredAt: expiredAt,
    downloadExpiredReason: reason,
    resubmitAllowed: false,
    recoveryAction: 'refresh_status_only',
    updatedAt: expiredAt,
  });
  state.tasks[idx] = updated;
  writeQueueStateAtomic(dataDir, state);
  appendQueueTaskLog(dataDir, id, {
    event: 'download_url_expired',
    reason,
    expiredUrl: info.expiredUrl || '',
    recoveryAction: 'refresh_status_only',
    resubmitAllowed: false,
  });
  return { ok: true, status: 200, task: updated, action: 'refresh_status_only', resubmitAllowed: false };
}

export function cancelQueueTask(dataDir, taskId, options = {}) {
  const id = String(taskId || '').trim();
  const reason = maskSecrets(options.reason || '用户已取消');
  // Placeholder-first cancel marker prevents out-of-order late completions from overwriting cancel state
  const markerPath = writeCancelMarker(dataDir, id, reason);
  let state;
  try { state = readQueueState(dataDir); } catch (err) {
    if (err instanceof CorruptQueueJsonError) return corruptErrorResult(err);
    throw err;
  }
  const idx = state.tasks.findIndex((t) => t.id === id);
  if (idx < 0) return { ok: false, status: 404, error: `TASK_NOT_FOUND:${id}`, cancelMarkerPath: markerPath };
  const tr = transitionQueueTask(state.tasks[idx], 'cancelled', {
    error: reason,
    phase: 'cancelled',
    leaseToken: '',
    leaseExpiresAt: '',
    nextRetryAt: '',
  });
  if (!tr.ok) return { ok: false, status: 409, error: tr.error, cancelMarkerPath: markerPath };
  state.tasks[idx] = hydrateTask(tr.task);
  const promoted = promoteQueuedTasks(state.tasks, options.caps, options.now);
  writeQueueStateAtomic(dataDir, state);
  appendQueueTaskLog(dataDir, id, { event: 'task_cancelled', reason });
  return {
    ok: true,
    status: 200,
    task: state.tasks[idx],
    ...(promoted.length ? { promoted } : {}),
    cancelMarkerPath: markerPath,
    summary: summarizeQueue(state.tasks, options.caps),
  };
}

export function retryQueueTask(dataDir, taskId, options = {}) {
  const id = String(taskId || '').trim();
  let state;
  try { state = readQueueState(dataDir); } catch (err) {
    if (err instanceof CorruptQueueJsonError) return corruptErrorResult(err);
    throw err;
  }
  const idx = state.tasks.findIndex((t) => t.id === id);
  if (idx < 0) return { ok: false, status: 404, error: `TASK_NOT_FOUND:${id}` };
  const current = state.tasks[idx];
  const retryOverride = options.fallbackToDefault === true
    ? ''
    : (options.engineOverride !== undefined ? options.engineOverride : current.engineOverride);
  const resolvedRetry = resolveTaskEngine({
    modality: current.modality,
    engineOverride: retryOverride,
  });
  if (!resolvedRetry.ok) {
    return {
      ok: false,
      status: resolvedRetry.status || 400,
      code: resolvedRetry.code,
      error: resolvedRetry.error,
    };
  }
  const hasHandle = Boolean(current.externalTaskUrl || current.externalHandle || current.externalTaskId);
  const expired = current.downloadExpired === true || current.phase === 'download_expired';
  const pollOnly = (hasHandle || expired) && options.forceResubmit !== true;
  const tr = transitionQueueTask(current, 'queued', {
    provider: resolvedRetry.provider,
    engineId: resolvedRetry.engineId,
    engineLabel: resolvedRetry.engineLabel,
    effectiveEngine: resolvedRetry.effectiveEngine,
    displayLabel: resolvedRetry.displayLabel,
    engineOverride: resolvedRetry.engineOverride,
    overrideApplied: resolvedRetry.overrideApplied,
    mode: resolvedRetry.mode,
    error: '',
    progress: pollOnly ? (Number(current.progress) || 0) : 0,
    phase: pollOnly ? (expired ? 'refresh_link_only' : 'poll_status_only') : 'queued',
    ...(pollOnly ? {
      recoveryAction: expired ? 'refresh_status_only' : 'poll_status_only',
      resubmitAllowed: false,
    } : {
      recoveryAction: 'submit',
      resubmitAllowed: true,
      externalTaskUrl: '',
      externalHandle: '',
      externalTaskId: '',
      downloadExpired: false,
    }),
    failureKind: '',
    failureEngine: '',
    failureLabel: '',
    failureAction: '',
    needsHuman: false,
    retryable: false,
    retryOptions: [],
    nextRetryAt: '',
    executorId: '',
    leaseToken: '',
    leaseExpiresAt: '',
  });
  if (!tr.ok) return { ok: false, status: 409, error: tr.error };
  state.tasks[idx] = hydrateTask(tr.task);
  const promoted = (!pollOnly && options.autoStart !== false)
    ? promoteQueuedTasks(state.tasks, options.caps, options.now)
    : [];
  writeQueueStateAtomic(dataDir, state);
  clearCancelMarker(dataDir, id);
  appendQueueTaskLog(dataDir, id, {
    event: pollOnly ? 'task_retry_poll_only' : 'task_retry_queued',
    externalTaskUrl: state.tasks[idx].externalTaskUrl || '',
    resubmitAllowed: !pollOnly,
  });
  return {
    ok: true,
    status: 200,
    pollOnly,
    resubmitAllowed: !pollOnly,
    action: pollOnly ? (expired ? 'refresh_status_only' : 'poll_status_only') : 'submit',
    task: state.tasks[idx],
    ...(promoted.length ? { promoted } : {}),
    summary: summarizeQueue(state.tasks, options.caps),
  };
}

export function updateQueueTaskStatus(dataDir, taskId, nextStatus, patch = {}, options = {}) {
  const id = String(taskId || '').trim();
  let state;
  try { state = readQueueState(dataDir); } catch (err) {
    if (err instanceof CorruptQueueJsonError) return corruptErrorResult(err);
    throw err;
  }
  const idx = state.tasks.findIndex((t) => t.id === id);
  if (idx < 0) return { ok: false, status: 404, error: `TASK_NOT_FOUND:${id}` };
  const current = state.tasks[idx];
  if (nextStatus !== 'cancelled' && (current.status === 'cancelled' || hasCancelMarker(dataDir, id))) {
    return { ok: false, status: 409, error: 'TASK_CANCELLED', cancelMarkerPresent: hasCancelMarker(dataDir, id) };
  }
  const nextPatch = { ...patch };
  if (patch && patch.engineOverride !== undefined) {
    const resolvedPatch = resolveTaskEngine({
      modality: current.modality,
      engineOverride: patch.engineOverride,
    });
    if (!resolvedPatch.ok) {
      return {
        ok: false,
        status: resolvedPatch.status || 400,
        code: resolvedPatch.code,
        error: resolvedPatch.error,
      };
    }
    nextPatch.provider = resolvedPatch.provider;
    nextPatch.engineId = resolvedPatch.engineId;
    nextPatch.engineLabel = resolvedPatch.engineLabel;
    nextPatch.effectiveEngine = resolvedPatch.effectiveEngine;
    nextPatch.displayLabel = resolvedPatch.displayLabel;
    nextPatch.engineOverride = resolvedPatch.engineOverride;
    nextPatch.overrideApplied = resolvedPatch.overrideApplied;
    nextPatch.mode = resolvedPatch.mode;
  }
  const tr = transitionQueueTask(current, nextStatus, nextPatch);
  if (!tr.ok) return { ok: false, status: 409, error: tr.error };
  state.tasks[idx] = hydrateTask(tr.task);
  const promoted = promoteQueuedTasks(state.tasks, options.caps, options.now);
  writeQueueStateAtomic(dataDir, state);
  return {
    ok: true,
    status: 200,
    task: state.tasks[idx],
    ...(promoted.length ? { promoted } : {}),
    summary: summarizeQueue(state.tasks, options.caps),
  };
}

/**
 * R101C 接线入口（供 server/index.mjs 路由调用，fail-closed、脱敏）。
 */
export function handleQueueExternalHandle(dataDir, taskId, handleInfo = {}) {
  const id = String(taskId || '').trim();
  if (!id) return { ok: false, status: 400, error: 'TASK_ID_REQUIRED' };
  if (!handleInfo || typeof handleInfo !== 'object') {
    return { ok: false, status: 400, error: 'INVALID_HANDLE_PAYLOAD' };
  }
  const hasAny = Boolean(
    (handleInfo.externalTaskUrl && String(handleInfo.externalTaskUrl).trim())
    || (handleInfo.externalHandle && String(handleInfo.externalHandle).trim())
    || (handleInfo.externalTaskId && String(handleInfo.externalTaskId).trim())
  );
  if (!hasAny) {
    return { ok: false, status: 400, error: 'EXTERNAL_HANDLE_REQUIRED' };
  }
  return recordTaskExternalHandle(dataDir, id, handleInfo);
}

export function handleQueueDownloadExpired(dataDir, taskId, info = {}) {
  const id = String(taskId || '').trim();
  if (!id) return { ok: false, status: 400, error: 'TASK_ID_REQUIRED' };
  return markTaskDownloadExpired(dataDir, id, info && typeof info === 'object' ? info : {});
}

export function handleQueueTaskLogRead(dataDir, taskId) {
  const id = String(taskId || '').trim();
  if (!id) return { ok: false, status: 400, error: 'TASK_ID_REQUIRED' };
  const res = readQueueTaskLog(dataDir, id);
  return res.ok ? { ...res, status: 200, taskId: id } : { ...res, status: 400 };
}

export function handleQueueTaskLogAppend(dataDir, taskId, entry = {}) {
  const id = String(taskId || '').trim();
  if (!id) return { ok: false, status: 400, error: 'TASK_ID_REQUIRED' };
  if (!entry || typeof entry !== 'object') {
    return { ok: false, status: 400, error: 'INVALID_LOG_ENTRY' };
  }
  const res = appendQueueTaskLog(dataDir, id, entry);
  return res.ok ? { ...res, status: 201, taskId: id } : { ...res, status: 400 };
}
