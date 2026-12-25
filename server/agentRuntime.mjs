/**
 * Agent Autonomous Execution Protocol (Subscription-First Live Studio)
 * Provides locked task lifecycle management, strict file validation,
 * Human-in-the-Loop review gates, and a 200-entry action event ring buffer.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { assertSafeSegment } from './securityR2.mjs';

export const ALLOWED_AGENT_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.mp4', '.mov', '.webm', '.wav', '.mp3', '.srt', '.json',
]);

export const ALLOWED_REVIEWER_TYPES = new Set(['human', 'qa_agent', 'agent']);

export const MAX_AGENT_EVENTS = 200;

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function getTasksPath(dataDir) {
  return path.resolve(dataDir, 'agent-tasks.json');
}

function getEventsPath(dataDir) {
  return path.resolve(dataDir, 'agent-events.json');
}

function loadTasksState(dataDir) {
  const file = getTasksPath(dataDir);
  if (!fs.existsSync(file)) return { tasks: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return { tasks: Array.isArray(parsed?.tasks) ? parsed.tasks : [] };
  } catch {
    return { tasks: [] };
  }
}

function saveTasksState(dataDir, state) {
  ensureDir(path.resolve(dataDir));
  const file = getTasksPath(dataDir);
  const tmp = `${file}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf-8');
  fs.renameSync(tmp, file);
}

function loadEventsList(dataDir) {
  const file = getEventsPath(dataDir);
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function appendAgentEvent(dataDir, eventType, payload = {}) {
  const events = loadEventsList(dataDir);
  const entry = {
    id: `ev_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
    type: String(eventType || 'agent.event'),
    ts: new Date().toISOString(),
    ...payload,
  };
  events.push(entry);
  const capped = events.length > MAX_AGENT_EVENTS ? events.slice(events.length - MAX_AGENT_EVENTS) : events;
  ensureDir(path.resolve(dataDir));
  const file = getEventsPath(dataDir);
  const tmp = `${file}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(capped, null, 2), 'utf-8');
  fs.renameSync(tmp, file);
  return entry;
}

export function listAgentEvents(dataDir, { limit = MAX_AGENT_EVENTS, projectId = '' } = {}) {
  const max = Math.max(1, Math.min(MAX_AGENT_EVENTS, Number(limit) || MAX_AGENT_EVENTS));
  let events = loadEventsList(dataDir);
  if (projectId) {
    events = events.filter((e) => e.projectId === projectId);
  }
  return { ok: true, events: events.slice(-max) };
}

export function createAgentTask(dataDir, input = {}) {
  const projCheck = assertSafeSegment(String(input.projectId || 'default'));
  if (!projCheck.ok) return { ok: false, status: 400, error: projCheck.error };
  const nodeCheck = assertSafeSegment(String(input.nodeId || 'node_1'));
  if (!nodeCheck.ok) return { ok: false, status: 400, error: nodeCheck.error };

  const taskId = input.taskId
    ? String(input.taskId)
    : `task_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const idCheck = assertSafeSegment(taskId);
  if (!idCheck.ok) return { ok: false, status: 400, error: idCheck.error };

  const state = loadTasksState(dataDir);
  if (state.tasks.some((t) => t.taskId === idCheck.value)) {
    return { ok: false, status: 409, error: `TASK_EXISTS:${idCheck.value}` };
  }

  const now = new Date().toISOString();
  const task = {
    taskId: idCheck.value,
    projectId: projCheck.value,
    nodeId: nodeCheck.value,
    nodeTitle: String(input.nodeTitle || nodeCheck.value).slice(0, 80),
    kind: String(input.kind || 'generate').slice(0, 40),
    prompt: String(input.prompt || '').trim(),
    requireReview: Boolean(input.requireReview),
    status: 'pending',
    claimedBy: null,
    leaseExpiresAt: null,
    percent: 0,
    stage: 'queued',
    message: String(input.message || '待领取').slice(0, 200),
    lastFeedback: '',
    reviewSummary: '',
    reviewHistory: [],
    submittedAsset: null,
    createdAt: now,
    updatedAt: now,
  };

  state.tasks.push(task);
  saveTasksState(dataDir, state);
  return { ok: true, status: 201, task };
}

export function seedAgentTasksFromProject(dataDir, store, projectId, { requireReviewDefault = false, onlyTypes = ['image', 'video', 'audio'] } = {}) {
  const projCheck = assertSafeSegment(String(projectId || 'default'));
  if (!projCheck.ok) return { ok: false, status: 400, error: projCheck.error };
  const proj = store.get(projCheck.value);
  const nodes = Array.isArray(proj?.nodes) ? proj.nodes : [];
  if (nodes.length === 0) return { ok: true, status: 200, projectId: projCheck.value, createdCount: 0, skippedCount: 0, tasks: [] };

  const typeSet = new Set(onlyTypes);
  const state = loadTasksState(dataDir);
  const existingActive = new Set(
    state.tasks
      .filter((t) => t.projectId === projCheck.value && t.status !== 'done')
      .map((t) => t.nodeId)
  );
  const created = [];
  let skippedCount = 0;
  const now = new Date().toISOString();

  for (const n of nodes) {
    if (!n || !n.id || !typeSet.has(n.type)) continue;
    if (existingActive.has(n.id)) {
      skippedCount++;
      continue;
    }
    const task = {
      taskId: `task_${projCheck.value}_${n.id}_${crypto.randomBytes(3).toString('hex')}`,
      projectId: projCheck.value,
      nodeId: String(n.id),
      nodeTitle: String(n.title || n.id).slice(0, 80),
      kind: String(n.type),
      prompt: String(n.data?.prompt || n.data?.text || '').trim(),
      requireReview: Boolean(n.data?.requireReview ?? requireReviewDefault),
      status: 'pending',
      claimedBy: null,
      leaseExpiresAt: null,
      percent: 0,
      stage: 'queued',
      message: '待领取',
      lastFeedback: String(n.data?.lastReviewFeedback || ''),
      reviewSummary: '',
      reviewHistory: [],
      submittedAsset: null,
      createdAt: now,
      updatedAt: now,
    };
    state.tasks.push(task);
    created.push(task);
    existingActive.add(n.id);
  }
  if (created.length > 0) saveTasksState(dataDir, state);
  return { ok: true, status: 201, projectId: projCheck.value, createdCount: created.length, skippedCount, tasks: created };
}

export function listAgentTasks(dataDir, { status = '', projectId = '' } = {}) {
  let { tasks } = loadTasksState(dataDir);
  if (status) tasks = tasks.filter((t) => t.status === status);
  if (projectId) tasks = tasks.filter((t) => t.projectId === projectId);
  return { ok: true, tasks };
}

export function claimAgentTask(dataDir, taskId, { agentId, leaseSec = 300 } = {}) {
  const idCheck = assertSafeSegment(String(taskId || ''));
  if (!idCheck.ok) return { ok: false, status: 400, error: idCheck.error };
  const cleanAgentId = String(agentId || '').trim();
  if (!cleanAgentId) return { ok: false, status: 400, error: 'MISSING_AGENT_ID' };

  const state = loadTasksState(dataDir);
  const task = state.tasks.find((t) => t.taskId === idCheck.value);
  if (!task) return { ok: false, status: 404, error: 'TASK_NOT_FOUND' };

  const nowMs = Date.now();
  const leaseActive = task.leaseExpiresAt && Date.parse(task.leaseExpiresAt) > nowMs;
  if ((task.status === 'claimed' || task.status === 'in_progress') && leaseActive) {
    return {
      ok: false,
      status: 409,
      error: `TASK_ALREADY_CLAIMED:${task.claimedBy}`,
      claimedBy: task.claimedBy,
      leaseExpiresAt: task.leaseExpiresAt,
    };
  }
  if (task.status === 'done' || task.status === 'awaiting_review') {
    return { ok: false, status: 409, error: `TASK_NOT_CLAIMABLE:${task.status}` };
  }

  const reclaimedFrom = ((task.status === 'claimed' || task.status === 'in_progress') && task.claimedBy) ? task.claimedBy : null;
  const clampedLease = Math.max(1, Math.min(3600, Math.floor(Number(leaseSec) || 300)));
  task.status = 'claimed';
  task.claimedBy = cleanAgentId.slice(0, 64);
  task.leaseExpiresAt = new Date(nowMs + clampedLease * 1000).toISOString();
  task.percent = 0;
  task.stage = 'claimed';
  task.reclaimedFrom = reclaimedFrom;
  task.message = reclaimedFrom ? `${task.claimedBy} 从过期租约(${reclaimedFrom})接管任务` : (task.lastFeedback ? `${task.claimedBy} 已领取返工任务：${task.lastFeedback}` : `${task.claimedBy} 已接管任务`);
  task.updatedAt = new Date(nowMs).toISOString();

  saveTasksState(dataDir, state);
  const event = appendAgentEvent(dataDir, 'agent.claimed', {
    projectId: task.projectId,
    taskId: task.taskId,
    nodeId: task.nodeId,
    agentId: task.claimedBy,
    leaseExpiresAt: task.leaseExpiresAt,
    reclaimedFrom,
    reworkFeedback: task.lastFeedback || '',
    message: task.message,
  });
  return { ok: true, status: 200, task, event };
}

export function reportAgentProgress(dataDir, taskId, { agentId, percent, stage = '', message = '' } = {}) {
  const idCheck = assertSafeSegment(String(taskId || ''));
  if (!idCheck.ok) return { ok: false, status: 400, error: idCheck.error };

  const numPct = Number(percent);
  if (percent === undefined || percent === null || percent === '' || typeof percent === 'boolean' || !Number.isFinite(numPct) || numPct < 0 || numPct > 100) {
    return { ok: false, status: 400, error: 'INVALID_PERCENT' };
  }

  const state = loadTasksState(dataDir);
  const task = state.tasks.find((t) => t.taskId === idCheck.value);
  if (!task) return { ok: false, status: 404, error: 'TASK_NOT_FOUND' };

  if (task.status === 'done' || task.status === 'awaiting_review') {
    return { ok: false, status: 409, error: `TASK_ALREADY_FINALIZED:${task.status}` };
  }
  const cleanAgentId = String(agentId || '').trim();
  if (task.claimedBy && task.claimedBy !== cleanAgentId) {
    return { ok: false, status: 409, error: `CLAIMED_BY_OTHER_AGENT:${task.claimedBy}` };
  }

  task.status = 'in_progress';
  if (cleanAgentId && !task.claimedBy) task.claimedBy = cleanAgentId.slice(0, 64);
  task.percent = Math.round(numPct);
  task.stage = String(stage || task.stage || 'generating').slice(0, 60);
  task.message = String(message || `${task.stage} · ${task.percent}%`).slice(0, 200);
  task.updatedAt = new Date().toISOString();

  saveTasksState(dataDir, state);
  const event = appendAgentEvent(dataDir, 'agent.progress', {
    projectId: task.projectId,
    taskId: task.taskId,
    nodeId: task.nodeId,
    agentId: task.claimedBy || cleanAgentId || 'agent',
    percent: task.percent,
    stage: task.stage,
    message: task.message,
  });
  return { ok: true, status: 200, task, event };
}

function resolveSafeSubmittedFile(dataDir, projectId, rawFilePath) {
  if (!rawFilePath || typeof rawFilePath !== 'string') {
    return { ok: false, status: 400, error: 'EMPTY_FILE_PATH' };
  }
  const normalized = rawFilePath.replace(/\\/g, '/').trim();
  if (!normalized || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized) || normalized.includes('\0')) {
    return { ok: false, status: 400, error: 'UNSAFE_FILE_PATH' };
  }
  const parts = normalized.split('/');
  if (parts.length === 0) return { ok: false, status: 400, error: 'UNSAFE_FILE_PATH' };
  const safeParts = [];
  for (const part of parts) {
    const chk = assertSafeSegment(part);
    if (!chk.ok) return { ok: false, status: 400, error: chk.error };
    safeParts.push(chk.value);
  }

  const projectRoot = path.resolve(dataDir, 'projects', projectId);
  if (!fs.existsSync(projectRoot)) {
    return { ok: false, status: 404, error: 'PROJECT_DIR_NOT_FOUND' };
  }
  const realRoot = fs.realpathSync(projectRoot);
  const candidate = path.resolve(projectRoot, ...safeParts);
  if (!candidate.startsWith(projectRoot + path.sep)) {
    return { ok: false, status: 400, error: 'PATH_TRAVERSAL_BLOCKED' };
  }
  if (!fs.existsSync(candidate)) {
    return { ok: false, status: 404, error: 'FILE_NOT_FOUND' };
  }
  const realTarget = fs.realpathSync(candidate);
  if (!realTarget.startsWith(realRoot + path.sep)) {
    return { ok: false, status: 403, error: 'SYMLINK_ESCAPE_BLOCKED' };
  }
  const stat = fs.statSync(realTarget);
  if (!stat.isFile()) {
    return { ok: false, status: 400, error: 'NOT_A_FILE' };
  }
  if (stat.size === 0) {
    return { ok: false, status: 400, error: 'EMPTY_FILE' };
  }
  const ext = path.extname(realTarget).toLowerCase();
  if (!ALLOWED_AGENT_EXTS.has(ext)) {
    return { ok: false, status: 400, error: `DISALLOWED_EXT:${ext}` };
  }
  return {
    ok: true,
    realPath: realTarget,
    relPath: safeParts.join('/'),
    filename: path.basename(realTarget),
    size: stat.size,
    ext,
  };
}

export function submitAgentAsset(dataDir, store, taskId, { agentId, filePath, mediaType = '' } = {}) {
  const idCheck = assertSafeSegment(String(taskId || ''));
  if (!idCheck.ok) return { ok: false, status: 400, error: idCheck.error };

  const state = loadTasksState(dataDir);
  const task = state.tasks.find((t) => t.taskId === idCheck.value);
  if (!task) return { ok: false, status: 404, error: 'TASK_NOT_FOUND' };

  if (task.status === 'done') {
    return { ok: false, status: 409, error: 'TASK_ALREADY_DONE' };
  }
  const cleanAgentId = String(agentId || task.claimedBy || 'agent').trim();
  if (task.claimedBy && agentId && task.claimedBy !== String(agentId).trim()) {
    return { ok: false, status: 409, error: `CLAIMED_BY_OTHER_AGENT:${task.claimedBy}` };
  }

  const fileCheck = resolveSafeSubmittedFile(dataDir, task.projectId, filePath);
  if (!fileCheck.ok) return fileCheck;

  const proj = store.get(task.projectId) || { id: task.projectId, nodes: [], edges: [], revision: 0 };
  const nodes = Array.isArray(proj.nodes) ? [...proj.nodes] : [];
  let node = nodes.find((n) => n.id === task.nodeId);
  if (!node) {
    const inferredType = ['.mp4', '.mov', '.webm'].includes(fileCheck.ext) ? 'video' : 'image';
    node = { id: task.nodeId, type: inferredType, title: task.nodeTitle || task.nodeId, data: { takes: [] } };
    nodes.push(node);
  }
  if (!node.data) node.data = {};
  if (!Array.isArray(node.data.takes)) node.data.takes = [];

  const resolvedMediaType = String(
    mediaType || (['.mp4', '.mov', '.webm'].includes(fileCheck.ext) ? 'video' : ['.wav', '.mp3'].includes(fileCheck.ext) ? 'audio' : 'image')
  );
  const take = {
    id: `take_${task.taskId}_${node.data.takes.length + 1}`,
    source: 'AGENT',
    agentId: cleanAgentId,
    taskId: task.taskId,
    mediaType: resolvedMediaType,
    filename: fileCheck.filename,
    relPath: fileCheck.relPath,
    size: fileCheck.size,
    mediaUrl: `/api/media/${task.projectId}/${fileCheck.relPath.replace(/^media\//, '')}`,
    submittedAt: new Date().toISOString(),
  };
  node.data.takes.push(take);
  node.data.activeTakeId = take.id;

  const needsReview = Boolean(node.data.requireReview || task.requireReview);
  node.data.agentStatus = needsReview ? 'awaiting_review' : 'done';
  node.data.agentPercent = 100;

  const nextRevision = Number(proj.revision || 0) + 1;
  store.save(task.projectId, { ...proj, id: task.projectId, nodes, revision: nextRevision });

  task.claimedBy = cleanAgentId;
  task.leaseExpiresAt = null;
  task.percent = 100;
  task.submittedAsset = take;
  task.status = needsReview ? 'awaiting_review' : 'done';
  task.stage = needsReview ? 'awaiting_review' : 'done';
  task.message = needsReview ? '已提交成片，等待人工审片' : '已入轨完成';
  task.updatedAt = take.submittedAt;

  saveTasksState(dataDir, state);
  const event = appendAgentEvent(dataDir, 'agent.submitted', {
    projectId: task.projectId,
    taskId: task.taskId,
    nodeId: task.nodeId,
    agentId: cleanAgentId,
    status: task.status,
    filename: fileCheck.filename,
    takeId: take.id,
    needsReview,
    message: task.message,
  });
  return { ok: true, status: 200, task, take, revision: nextRevision, event };
}

export function requestAgentReview(dataDir, taskId, { agentId = '', summary = '' } = {}) {
  const idCheck = assertSafeSegment(String(taskId || ''));
  if (!idCheck.ok) return { ok: false, status: 400, error: idCheck.error };

  const state = loadTasksState(dataDir);
  const task = state.tasks.find((t) => t.taskId === idCheck.value);
  if (!task) return { ok: false, status: 404, error: 'TASK_NOT_FOUND' };

  const cleanAgentId = String(agentId || task.claimedBy || 'agent').trim();
  const explicitRequester = String(agentId || task.claimedBy || '').trim().slice(0, 64);
  task.status = 'awaiting_review';
  task.stage = 'awaiting_review';
  task.reviewRequestedBy = explicitRequester || null;
  task.reviewSummary = String(summary || '').trim().slice(0, 400);
  task.message = task.reviewSummary || '等待人工审片确认';
  task.leaseExpiresAt = null;
  task.updatedAt = new Date().toISOString();

  saveTasksState(dataDir, state);
  const event = appendAgentEvent(dataDir, 'agent.review_requested', {
    projectId: task.projectId,
    taskId: task.taskId,
    nodeId: task.nodeId,
    agentId: cleanAgentId,
    summary: task.reviewSummary,
    message: task.message,
  });
  return { ok: true, status: 200, task, event };
}

export function decideAgentReview(
  dataDir,
  store,
  nodeId,
  {
    decision,
    feedback = '',
    projectId = '',
    reviewerId = '',
    reviewerType = '',
    requireReviewerId = false,
  } = {}
) {
  const nodeCheck = assertSafeSegment(String(nodeId || ''));
  if (!nodeCheck.ok) return { ok: false, status: 400, error: nodeCheck.error };
  if (decision !== 'approve' && decision !== 'reject') {
    return { ok: false, status: 400, error: 'INVALID_DECISION' };
  }

  const cleanReviewerId = String(reviewerId || '').trim().slice(0, 64);
  const rawReviewerType = String(reviewerType || '').trim().toLowerCase();
  if (rawReviewerType && !ALLOWED_REVIEWER_TYPES.has(rawReviewerType)) {
    return { ok: false, status: 400, error: 'INVALID_REVIEWER_TYPE' };
  }
  if (requireReviewerId && !cleanReviewerId) {
    return { ok: false, status: 400, error: 'MISSING_REVIEWER_ID' };
  }
  const resolvedReviewerType = rawReviewerType || 'human';

  const state = loadTasksState(dataDir);
  const candidates = state.tasks.filter(
    (t) => t.nodeId === nodeCheck.value && (!projectId || t.projectId === projectId)
  );
  const task = [...candidates].reverse().find((t) => t.status === 'awaiting_review') || candidates[candidates.length - 1];
  if (!task) return { ok: false, status: 404, error: 'REVIEW_TASK_NOT_FOUND' };

  const proj = store.get(task.projectId);
  const node = proj && Array.isArray(proj.nodes)
    ? proj.nodes.find((n) => n.id === task.nodeId)
    : null;
  const requiresHumanReview = Boolean(task.requireReview || node?.data?.requireReview);

  if (decision === 'approve') {
    const submitterIds = new Set(
      [task.submittedAsset?.agentId, task.claimedBy, task.reviewRequestedBy]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean)
    );
    const primarySubmittedBy = String(
      task.submittedAsset?.agentId || task.claimedBy || task.reviewRequestedBy || ''
    ).trim();
    const isSelfSubmitter = Boolean(cleanReviewerId && submitterIds.has(cleanReviewerId.toLowerCase()));

    let blockError = '';
    let blockMessage = '';
    if (resolvedReviewerType === 'agent' || isSelfSubmitter) {
      blockError = 'SELF_APPROVAL_BLOCKED';
      blockMessage = isSelfSubmitter
        ? `禁止自审自批：提交者 ${cleanReviewerId} 不能批准自己的任务`
        : '禁止自审自批：agent 类型不能执行批准操作';
    } else if (requiresHumanReview && resolvedReviewerType !== 'human') {
      blockError = 'HUMAN_REVIEW_REQUIRED';
      blockMessage = `该任务需要人工审片（当前 reviewerType=${resolvedReviewerType}）`;
    }

    if (blockError) {
      const event = appendAgentEvent(dataDir, 'agent.review_blocked', {
        projectId: task.projectId,
        taskId: task.taskId,
        nodeId: task.nodeId,
        decision,
        reason: blockError,
        reviewerId: cleanReviewerId || null,
        reviewerType: resolvedReviewerType,
        submittedBy: primarySubmittedBy || null,
        requiresReview: requiresHumanReview,
        message: blockMessage,
      });
      return {
        ok: false,
        status: 403,
        error: blockError,
        reviewerId: cleanReviewerId || null,
        reviewerType: resolvedReviewerType,
        submittedBy: primarySubmittedBy || null,
        message: blockMessage,
        event,
      };
    }
  }

  const cleanFeedback = String(feedback || '').trim().slice(0, 500);
  const now = new Date().toISOString();
  task.reviewHistory = Array.isArray(task.reviewHistory) ? task.reviewHistory : [];
  task.reviewHistory.push({
    decision,
    feedback: cleanFeedback,
    reviewerId: cleanReviewerId || null,
    reviewerType: resolvedReviewerType,
    ts: now,
  });
  task.lastFeedback = cleanFeedback;
  task.updatedAt = now;

  if (decision === 'approve') {
    task.status = 'done';
    task.stage = 'approved';
    task.percent = 100;
    task.leaseExpiresAt = null;
    task.message = cleanFeedback ? `已通过：${cleanFeedback}` : '已通过审片并入轨';
  } else {
    task.status = 'pending';
    task.stage = 'rework_requested';
    task.percent = 0;
    task.claimedBy = null;
    task.reviewRequestedBy = null;
    task.leaseExpiresAt = null;
    task.message = cleanFeedback ? `已打回重做：${cleanFeedback}` : '已打回重做，等待 Agent 重新领取';
  }

  saveTasksState(dataDir, state);

  // Sync node status in project store
  if (node) {
    node.data = {
      ...(node.data || {}),
      agentStatus: task.status === 'done' ? 'done' : 'pending',
      agentPercent: task.percent,
      lastReviewDecision: decision,
      lastReviewFeedback: cleanFeedback,
    };
    store.save(task.projectId, { ...proj, revision: Number(proj.revision || 0) + 1 });
  }

  const event = appendAgentEvent(dataDir, 'agent.review_decided', {
    projectId: task.projectId,
    taskId: task.taskId,
    nodeId: task.nodeId,
    decision,
    feedback: cleanFeedback,
    reviewerId: cleanReviewerId || null,
    reviewerType: resolvedReviewerType,
    status: task.status,
    message: task.message,
  });
  return { ok: true, status: 200, task, event };
}

export function createAgentMcpHandlers(dataDir, store, eventBus = null) {
  const emitIf = (res) => {
    if (eventBus && res?.ok && res?.event) {
      eventBus.emit(res.event.projectId, res.event, res.event.agentId || 'mcp');
    }
    return res;
  };
  return {
    list_pending_tasks(params = {}) {
      return listAgentTasks(dataDir, { status: 'pending', projectId: params.projectId || '' });
    },
    claim_task(params = {}) {
      return emitIf(claimAgentTask(dataDir, params.taskId, { agentId: params.agentId, leaseSec: params.leaseSec }));
    },
    report_progress(params = {}) {
      return emitIf(reportAgentProgress(dataDir, params.taskId, {
        agentId: params.agentId,
        percent: params.percent,
        stage: params.stage,
        message: params.message,
      }));
    },
    submit_asset(params = {}) {
      return emitIf(submitAgentAsset(dataDir, store, params.taskId, {
        agentId: params.agentId,
        filePath: params.filePath,
        mediaType: params.mediaType,
      }));
    },
    request_review(params = {}) {
      return emitIf(requestAgentReview(dataDir, params.taskId, {
        agentId: params.agentId,
        summary: params.summary,
      }));
    },
  };
}
