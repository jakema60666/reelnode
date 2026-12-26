import fs from 'node:fs';
import path from 'node:path';
import {
  QUEUE_MODALITIES,
  DEFAULT_CONCURRENCY_CAP,
  createQueueTask,
  canStartNextTask,
  transitionQueueTask,
  summarizeQueue,
} from '../src/core/yingceParity.js';

function queueFilePath(dataDir) {
  return path.resolve(dataDir, 'task-queue.json');
}

function readQueueTasks(dataDir) {
  const file = queueFilePath(dataDir);
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return Array.isArray(parsed?.tasks) ? parsed.tasks : [];
  } catch {
    return [];
  }
}

function writeQueueTasksAtomic(dataDir, tasks) {
  const file = queueFilePath(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({
    version: '1.0',
    concurrencyCap: DEFAULT_CONCURRENCY_CAP,
    updatedAt: new Date().toISOString(),
    tasks,
  }, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, file);
}

function promoteQueuedTasks(tasks, caps = {}) {
  for (const t of tasks) {
    if (t.status !== 'queued') continue;
    if (canStartNextTask(tasks, t.modality, caps)) {
      const tr = transitionQueueTask(t, 'running', { progress: Math.max(10, Number(t.progress) || 0) });
      if (tr.ok) Object.assign(t, tr.task);
    }
  }
  return tasks;
}

export function listQueueTasks(dataDir, options = {}) {
  const tasks = readQueueTasks(dataDir);
  const modality = String(options.modality || '').trim().toLowerCase();
  const filtered = modality ? tasks.filter((t) => t.modality === modality) : tasks;
  return {
    ok: true,
    modalities: QUEUE_MODALITIES,
    summary: summarizeQueue(tasks, options.caps),
    tasks: filtered,
  };
}

export function enqueueQueueTask(dataDir, rawTask = {}, options = {}) {
  const tasks = readQueueTasks(dataDir);
  const task = createQueueTask({ ...rawTask, status: 'queued' });
  tasks.unshift(task);
  if (options.autoStart !== false) {
    promoteQueuedTasks(tasks, options.caps);
  }
  writeQueueTasksAtomic(dataDir, tasks);
  const saved = tasks.find((t) => t.id === task.id) || task;
  return {
    ok: true,
    status: 201,
    task: saved,
    summary: summarizeQueue(tasks, options.caps),
  };
}

export function cancelQueueTask(dataDir, taskId, options = {}) {
  const id = String(taskId || '').trim();
  const tasks = readQueueTasks(dataDir);
  const idx = tasks.findIndex((t) => t.id === id);
  if (idx < 0) return { ok: false, status: 404, error: `TASK_NOT_FOUND:${id}` };
  const tr = transitionQueueTask(tasks[idx], 'cancelled', { error: options.reason || '用户已取消' });
  if (!tr.ok) return { ok: false, status: 409, error: tr.error };
  tasks[idx] = tr.task;
  promoteQueuedTasks(tasks, options.caps);
  writeQueueTasksAtomic(dataDir, tasks);
  return {
    ok: true,
    status: 200,
    task: tasks[idx],
    summary: summarizeQueue(tasks, options.caps),
  };
}

export function retryQueueTask(dataDir, taskId, options = {}) {
  const id = String(taskId || '').trim();
  const tasks = readQueueTasks(dataDir);
  const idx = tasks.findIndex((t) => t.id === id);
  if (idx < 0) return { ok: false, status: 404, error: `TASK_NOT_FOUND:${id}` };
  const tr = transitionQueueTask(tasks[idx], 'queued', { error: '', progress: 0 });
  if (!tr.ok) return { ok: false, status: 409, error: tr.error };
  tasks[idx] = tr.task;
  if (options.autoStart !== false) {
    promoteQueuedTasks(tasks, options.caps);
  }
  writeQueueTasksAtomic(dataDir, tasks);
  return {
    ok: true,
    status: 200,
    task: tasks[idx],
    summary: summarizeQueue(tasks, options.caps),
  };
}

export function updateQueueTaskStatus(dataDir, taskId, nextStatus, patch = {}, options = {}) {
  const id = String(taskId || '').trim();
  const tasks = readQueueTasks(dataDir);
  const idx = tasks.findIndex((t) => t.id === id);
  if (idx < 0) return { ok: false, status: 404, error: `TASK_NOT_FOUND:${id}` };
  const tr = transitionQueueTask(tasks[idx], nextStatus, patch);
  if (!tr.ok) return { ok: false, status: 409, error: tr.error };
  tasks[idx] = tr.task;
  promoteQueuedTasks(tasks, options.caps);
  writeQueueTasksAtomic(dataDir, tasks);
  return {
    ok: true,
    status: 200,
    task: tasks[idx],
    summary: summarizeQueue(tasks, options.caps),
  };
}
