/**
 * ReelNode P1 — Unified Executor Protocol (Fixed Engine Mapping)
 *
 * 1. Fixed engine mapping (hardcoded by design, subscription-first):
 *    - image -> Gemini (`nano-banana-3-web`)
 *    - video -> Flow (`flow-veo-web`)
 *    - text  -> Gemini (`gemini-web-text`)
 *    - audio -> Gemini (`gemini-web-audio`)
 * 2. Lifecycle phases: queued -> claimed -> running -> completed | retry_wait | paused | failed | cancelled
 * 3. Structured failure taxonomy & exponential backoff retry decisions
 * 4. Lease mutual exclusion & checkpoint/resume helpers
 */

export const DEFAULT_LEASE_MS = 120_000;
export const DEFAULT_MAX_ATTEMPTS = 3;
export const DEFAULT_BACKOFF_BASE_MS = 2_000;
export const DEFAULT_BACKOFF_MAX_MS = 60_000;

export const EXECUTOR_PHASES = [
  'queued',
  'claimed',
  'running',
  'completed',
  'retry_wait',
  'paused',
  'failed',
  'cancelled',
];

/**
 * Hardcoded fixed modality -> engine mapping.
 * Image generation is locked to Gemini; video generation is locked to Flow.
 */
export const FIXED_MODALITY_ENGINES = Object.freeze({
  image: Object.freeze({
    provider: 'gemini',
    engineId: 'nano-banana-3-web',
    label: 'Gemini（生图）',
    mode: 'subscription-first',
    requiresApiKey: false,
  }),
  video: Object.freeze({
    provider: 'flow',
    engineId: 'flow-veo-web',
    label: 'Flow（视频）',
    mode: 'subscription-first',
    requiresApiKey: false,
  }),
  text: Object.freeze({
    provider: 'gemini',
    engineId: 'gemini-web-text',
    label: 'Gemini（文本）',
    mode: 'subscription-first',
    requiresApiKey: false,
  }),
  audio: Object.freeze({
    provider: 'gemini',
    engineId: 'gemini-web-audio',
    label: 'Gemini（音频）',
    mode: 'subscription-first',
    requiresApiKey: false,
  }),
});

export function getFixedEngine(modality) {
  const key = String(modality || 'text').trim().toLowerCase();
  if (key === 'image') return FIXED_MODALITY_ENGINES.image;
  if (key === 'video') return FIXED_MODALITY_ENGINES.video;
  if (key === 'audio') return FIXED_MODALITY_ENGINES.audio;
  return FIXED_MODALITY_ENGINES.text;
}

export const FAILURE_KINDS = Object.freeze([
  'transient',
  'auth',
  'quota',
  'content_policy',
  'invalid_input',
  'unknown',
]);

export const FAILURE_META = Object.freeze({
  transient: Object.freeze({
    label: '瞬时故障',
    retryable: true,
    needsHuman: false,
    action: 'auto_retry',
    description: '网络抖动、限流或超时，可按指数退避自动重试',
  }),
  auth: Object.freeze({
    label: '登录态失效',
    retryable: false,
    needsHuman: true,
    action: 'manual_auth',
    description: '认证/登录态/权限异常，需人工处理，禁止盲目重试',
  }),
  quota: Object.freeze({
    label: '配额耗尽',
    retryable: false,
    needsHuman: true,
    action: 'pause_quota',
    description: '订阅额度或频次已耗尽，已暂停任务等待配额恢复或人工介入',
  }),
  content_policy: Object.freeze({
    label: '审核拦截',
    retryable: false,
    needsHuman: true,
    action: 'edit_prompt',
    description: '触发内容安全审核拦截，需修改提示词后重新提交',
  }),
  invalid_input: Object.freeze({
    label: '参数错误',
    retryable: false,
    needsHuman: true,
    action: 'fix_input',
    description: '输入参数或必填字段不合法，需修正后再提交',
  }),
  unknown: Object.freeze({
    label: '未知错误',
    retryable: false,
    needsHuman: true,
    action: 'inspect',
    description: '未能归类的执行错误，默认暂停待人工排查',
  }),
});

const VALID_FAILURE_KINDS = new Set(FAILURE_KINDS);

/**
 * Classifies an error string or structured error object into a normalized failure record.
 */
export function classifyFailure(input) {
  const obj = (input && typeof input === 'object') ? input : { message: String(input || '') };
  const explicitKind = String(obj.kind || '').trim().toLowerCase();
  const statusCode = Number(obj.statusCode || obj.status || 0);
  const rawCode = String(obj.code || '').trim();
  const message = String(obj.message || obj.error || '').trim();
  const haystack = `${rawCode} ${message}`.toLowerCase();

  let kind = 'unknown';
  if (VALID_FAILURE_KINDS.has(explicitKind)) {
    kind = explicitKind;
  } else if (
    statusCode === 401 || statusCode === 403 ||
    /unauth|forbidden|login|sign[- ]?in|session expired|cookie|token expired|credential|登录|未授权|权限|认证/.test(haystack)
  ) {
    kind = 'auth';
  } else if (
    /quota|credit|insufficient|billing|daily limit|exhaust|配额|额度|积分不足|次数用完/.test(haystack)
  ) {
    kind = 'quota';
  } else if (
    /content[_ -]?policy|safety|moderation|nsfw|blocked|prohibited|violat|审核|违规|敏感|安全拦截/.test(haystack)
  ) {
    kind = 'content_policy';
  } else if (
    statusCode === 400 || statusCode === 422 ||
    /invalid[_ -]?input|bad request|missing prompt|validation|schema|invalid param|参数错误|缺少必填|格式无效/.test(haystack)
  ) {
    kind = 'invalid_input';
  } else if (
    statusCode === 408 || statusCode === 429 || statusCode === 500 || statusCode === 502 || statusCode === 503 || statusCode === 504 ||
    /transient|timeout|timed out|etimedout|econnreset|econnrefused|enotfound|network|rate[_ -]?limit|too many requests|429|503|502|504|500|temporar|overloaded|超时|网络|限流|暂时不可用/.test(haystack)
  ) {
    kind = 'transient';
  }

  const meta = FAILURE_META[kind] || FAILURE_META.unknown;
  return {
    kind,
    label: meta.label,
    retryable: meta.retryable,
    needsHuman: meta.needsHuman,
    action: meta.action,
    code: rawCode || kind.toUpperCase(),
    message: message || meta.description,
    statusCode: statusCode || null,
  };
}

/**
 * Computes exponential backoff delay (ms) for a given attempt number (1-indexed).
 */
export function computeBackoffDelayMs(attempt, options = {}) {
  const base = Math.max(100, Number(options.baseDelayMs ?? DEFAULT_BACKOFF_BASE_MS) || DEFAULT_BACKOFF_BASE_MS);
  const max = Math.max(base, Number(options.maxDelayMs ?? DEFAULT_BACKOFF_MAX_MS) || DEFAULT_BACKOFF_MAX_MS);
  const exp = Math.max(0, Math.floor(Number(attempt) || 1) - 1);
  return Math.min(max, base * (2 ** exp));
}

/**
 * Computes the nextRetryAt ISO timestamp for an auto-retryable failure.
 */
export function computeNextRetryAt(attempt, nowMs = Date.now(), options = {}) {
  const delayMs = computeBackoffDelayMs(attempt, options);
  return {
    delayMs,
    nextRetryAt: new Date(nowMs + delayMs).toISOString(),
  };
}

/**
 * Evaluates whether a failed task should be auto-retried or paused/failed for human review.
 */
export function getRetryDecision(failureInput, attempt = 1, options = {}) {
  const classified = classifyFailure(failureInput);
  const maxAttempts = Math.max(1, Number(options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS) || DEFAULT_MAX_ATTEMPTS);
  const currentAttempt = Math.max(1, Number(attempt) || 1);
  const nowMs = options.now !== undefined ? new Date(options.now).getTime() : Date.now();

  if (classified.kind === 'transient' && currentAttempt < maxAttempts) {
    const { delayMs, nextRetryAt } = computeNextRetryAt(currentAttempt, nowMs, options);
    return {
      ...classified,
      shouldAutoRetry: true,
      nextStatus: 'queued',
      nextPhase: 'retry_wait',
      needsHuman: false,
      delayMs,
      nextRetryAt,
      attempt: currentAttempt,
      maxAttempts,
    };
  }

  const exhausted = classified.kind === 'transient' && currentAttempt >= maxAttempts;
  const nextPhase = classified.kind === 'quota' ? 'paused' : 'failed';
  return {
    ...classified,
    shouldAutoRetry: false,
    exhausted,
    nextStatus: 'failed',
    nextPhase,
    needsHuman: true,
    delayMs: 0,
    nextRetryAt: '',
    attempt: currentAttempt,
    maxAttempts,
  };
}

/**
 * Checks whether a task lease is expired relative to `nowMs`.
 */
export function isLeaseExpired(task, nowMs = Date.now()) {
  if (!task || !task.leaseExpiresAt) return false;
  const exp = Date.parse(task.leaseExpiresAt);
  if (!Number.isFinite(exp)) return false;
  return exp <= nowMs;
}

/**
 * Checks whether a task is currently in retry cooldown (`nextRetryAt` in the future).
 */
export function isInRetryCooldown(task, nowMs = Date.now()) {
  if (!task || !task.nextRetryAt) return false;
  const next = Date.parse(task.nextRetryAt);
  if (!Number.isFinite(next)) return false;
  return next > nowMs;
}

/**
 * Determines whether a task can be claimed by `executorId` at `nowMs`.
 */
export function canClaimTask(task, executorId, nowMs = Date.now()) {
  if (!task) return { ok: false, reason: 'TASK_NOT_FOUND' };
  if (task.status === 'succeeded' || task.status === 'cancelled') {
    return { ok: false, reason: `TASK_TERMINAL:${task.status}` };
  }
  if (task.status === 'failed' || task.phase === 'paused') {
    return { ok: false, reason: task.needsHuman ? 'NEEDS_HUMAN_INTERVENTION' : 'TASK_FAILED' };
  }
  if (task.status === 'queued') {
    if (isInRetryCooldown(task, nowMs)) {
      return { ok: false, reason: 'RETRY_COOLDOWN', nextRetryAt: task.nextRetryAt };
    }
    return { ok: true, reason: 'READY' };
  }
  if (task.status === 'running' || task.phase === 'claimed') {
    if (task.executorId && task.executorId !== executorId && !isLeaseExpired(task, nowMs)) {
      return { ok: false, reason: 'LEASE_HELD', holder: task.executorId, leaseExpiresAt: task.leaseExpiresAt };
    }
    if (isLeaseExpired(task, nowMs)) {
      return { ok: true, reason: 'LEASE_EXPIRED_RECLAIM' };
    }
    return { ok: true, reason: 'RENEW_SAME_EXECUTOR' };
  }
  return { ok: false, reason: `UNCLAIMABLE_STATUS:${task.status}` };
}

/**
 * Computes resume metadata from a persisted task checkpoint.
 */
export function computeCheckpointResume(task) {
  const checkpoint = (task && task.checkpoint && typeof task.checkpoint === 'object')
    ? task.checkpoint
    : { step: 0, totalSteps: 3, data: {} };
  const lastCompletedStep = String(task?.lastCompletedStep || checkpoint.lastCompletedStep || '').trim();
  const completedStepNum = Math.max(0, Number(checkpoint.step) || 0);
  const totalSteps = Math.max(1, Number(checkpoint.totalSteps) || 3);
  const resumeFromStep = Math.min(totalSteps, completedStepNum + (completedStepNum < totalSteps ? 1 : 0));
  return {
    lastCompletedStep,
    completedStep: completedStepNum,
    totalSteps,
    resumeFromStep,
    checkpointData: checkpoint.data && typeof checkpoint.data === 'object' ? { ...checkpoint.data } : {},
  };
}

/**
 * Enriches any raw queue task with normalized executor protocol fields
 * while preserving the fixed hardcoded modality -> engine mapping.
 */
export function normalizeExecutorFields(raw = {}) {
  const engine = getFixedEngine(raw.modality);
  const status = String(raw.status || 'queued').toLowerCase();
  const defaultPhase = status === 'succeeded'
    ? 'completed'
    : (status === 'cancelled'
      ? 'cancelled'
      : (status === 'failed'
        ? 'failed'
        : (status === 'running' ? 'running' : 'queued')));
  const rawPhase = String(raw.phase || defaultPhase).toLowerCase();
  const phase = EXECUTOR_PHASES.includes(rawPhase) ? rawPhase : defaultPhase;
  const attempts = Math.max(0, Number(raw.attempts ?? raw.attempt ?? 0) || 0);
  const maxAttempts = Math.max(1, Number(raw.maxAttempts ?? DEFAULT_MAX_ATTEMPTS) || DEFAULT_MAX_ATTEMPTS);
  const checkpoint = (raw.checkpoint && typeof raw.checkpoint === 'object')
    ? {
      step: Math.max(0, Number(raw.checkpoint.step) || 0),
      totalSteps: Math.max(1, Number(raw.checkpoint.totalSteps) || 3),
      lastCompletedStep: String(raw.checkpoint.lastCompletedStep || raw.lastCompletedStep || '').trim(),
      data: raw.checkpoint.data && typeof raw.checkpoint.data === 'object' ? { ...raw.checkpoint.data } : {},
      updatedAt: raw.checkpoint.updatedAt || raw.updatedAt || new Date().toISOString(),
    }
    : {
      step: 0,
      totalSteps: 3,
      lastCompletedStep: String(raw.lastCompletedStep || '').trim(),
      data: {},
      updatedAt: raw.updatedAt || new Date().toISOString(),
    };
  const failureKind = raw.failureKind && VALID_FAILURE_KINDS.has(raw.failureKind) ? raw.failureKind : '';
  const failureMeta = failureKind ? FAILURE_META[failureKind] : null;

  return {
    provider: engine.provider,
    engineId: engine.engineId,
    engineLabel: engine.label,
    mode: engine.mode,
    phase,
    executorId: String(raw.executorId || '').trim(),
    leaseToken: String(raw.leaseToken || '').trim(),
    leaseExpiresAt: String(raw.leaseExpiresAt || '').trim(),
    heartbeatAt: String(raw.heartbeatAt || '').trim(),
    attempts,
    attempt: attempts,
    maxAttempts,
    nextRetryAt: String(raw.nextRetryAt || '').trim(),
    failureKind,
    failureLabel: String(raw.failureLabel || (failureMeta ? failureMeta.label : '')),
    failureAction: String(raw.failureAction || (failureMeta ? failureMeta.action : '')),
    retryable: Boolean(raw.retryable ?? (failureMeta ? failureMeta.retryable : false)),
    needsHuman: Boolean(raw.needsHuman ?? (failureMeta ? failureMeta.needsHuman : false)),
    lastCompletedStep: String(raw.lastCompletedStep || checkpoint.lastCompletedStep || '').trim(),
    checkpoint,
    idempotencyKey: String(raw.idempotencyKey || '').trim(),
    result: raw.result && typeof raw.result === 'object' ? raw.result : null,
  };
}
