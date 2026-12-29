import fs from 'node:fs';
import path from 'node:path';
import {
  TURNAROUND_MODES,
  TURNAROUND_ANGLES,
  TURNAROUND_STATUSES,
  getTurnaroundFixedEngine,
  computeTurnaroundPromptHash,
  createEmptyTurnaroundState,
  summarizeTurnaroundState,
  enqueueTurnaroundRecord,
  dispatchTurnaroundRecord,
  applyTurnaroundBackfill,
  verifyTurnaroundRecord,
  rejectTurnaroundRecord,
  rollbackTurnaroundTake,
  checkAndMarkStale,
  validateTurnaroundBackfillPayload,
} from '../src/core/turnaroundBackfill.js';

function sanitizeProjectId(id) {
  return String(id || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'default';
}

function getStorePath(dataDir, projectId) {
  const dir = path.join(dataDir, 'turnaround-backfill');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${sanitizeProjectId(projectId)}.json`);
}

export function loadTurnaroundBackfillState(dataDir, projectId = 'default') {
  const pid = sanitizeProjectId(projectId);
  const p = getStorePath(dataDir, pid);
  if (!fs.existsSync(p)) {
    const empty = createEmptyTurnaroundState(pid);
    return { ...empty, summary: summarizeTurnaroundState(empty) };
  }
  const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
  const state = {
    ...createEmptyTurnaroundState(pid),
    ...raw,
    projectId: pid,
    engine: getTurnaroundFixedEngine().provider,
    engineId: getTurnaroundFixedEngine().engineId,
    records: raw && typeof raw.records === 'object' && raw.records ? raw.records : {},
  };
  return { ...state, summary: summarizeTurnaroundState(state) };
}

export function saveTurnaroundBackfillState(dataDir, projectId = 'default', state = {}) {
  const pid = sanitizeProjectId(projectId);
  const engine = getTurnaroundFixedEngine();
  const record = {
    version: 1,
    projectId: pid,
    engine: engine.provider,
    engineId: engine.engineId,
    records: state && typeof state.records === 'object' && state.records ? state.records : {},
    updatedAt: state.updatedAt || new Date().toISOString(),
  };
  const target = getStorePath(dataDir, pid);
  const tmp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2), 'utf8');
  fs.renameSync(tmp, target);
  return { ...record, summary: summarizeTurnaroundState(record) };
}

export function getTurnaroundStatus(dataDir, projectId = 'default', characterId = '') {
  const state = loadTurnaroundBackfillState(dataDir, projectId);
  if (characterId) {
    const record = state.records[String(characterId)] || null;
    if (!record) {
      return { ok: true, projectId: state.projectId, engine: state.engine, engineId: state.engineId, record: null, summary: state.summary };
    }
    return { ok: true, projectId: state.projectId, engine: state.engine, engineId: state.engineId, record, summary: state.summary };
  }
  return { ok: true, ...state };
}

export function enqueueTurnaround(dataDir, projectId = 'default', payload = {}) {
  const state = loadTurnaroundBackfillState(dataDir, projectId);
  const out = enqueueTurnaroundRecord(state, { ...payload, projectId });
  if (!out.ok) return out;
  const saved = saveTurnaroundBackfillState(dataDir, projectId, out.state);
  return { ok: true, record: out.record, summary: saved.summary, updatedAt: saved.updatedAt };
}

export function dispatchTurnaround(dataDir, projectId = 'default', payload = {}) {
  const state = loadTurnaroundBackfillState(dataDir, projectId);
  const out = dispatchTurnaroundRecord(state, { ...payload, projectId });
  if (!out.ok) return out;
  const saved = saveTurnaroundBackfillState(dataDir, projectId, out.state);
  return { ok: true, record: out.record, summary: saved.summary, updatedAt: saved.updatedAt };
}

export function backfillTurnaround(dataDir, projectId = 'default', payload = {}) {
  const state = loadTurnaroundBackfillState(dataDir, projectId);
  const out = applyTurnaroundBackfill(state, { ...payload, projectId });
  if (!out.ok) return out;
  if (!out.duplicate) {
    saveTurnaroundBackfillState(dataDir, projectId, out.state);
  }
  return {
    ok: true,
    idempotent: out.idempotent,
    duplicate: out.duplicate,
    record: out.record,
    take: out.take,
    validation: out.validation || (out.take ? out.take.validation : null),
    summary: out.summary,
  };
}

export function verifyTurnaround(dataDir, projectId = 'default', payload = {}) {
  const state = loadTurnaroundBackfillState(dataDir, projectId);
  const out = verifyTurnaroundRecord(state, { ...payload, projectId });
  if (!out.ok) return out;
  const saved = saveTurnaroundBackfillState(dataDir, projectId, out.state);
  return { ok: true, record: out.record, summary: saved.summary, updatedAt: saved.updatedAt };
}

export function rejectTurnaround(dataDir, projectId = 'default', payload = {}) {
  const state = loadTurnaroundBackfillState(dataDir, projectId);
  const out = rejectTurnaroundRecord(state, { ...payload, projectId });
  if (!out.ok) return out;
  const saved = saveTurnaroundBackfillState(dataDir, projectId, out.state);
  return { ok: true, record: out.record, summary: saved.summary, updatedAt: saved.updatedAt };
}

export function rollbackTurnaround(dataDir, projectId = 'default', payload = {}) {
  const state = loadTurnaroundBackfillState(dataDir, projectId);
  const out = rollbackTurnaroundTake(state, { ...payload, projectId });
  if (!out.ok) return out;
  const saved = saveTurnaroundBackfillState(dataDir, projectId, out.state);
  return { ok: true, record: out.record, take: out.take, summary: saved.summary, updatedAt: saved.updatedAt };
}

export function checkTurnaroundStale(dataDir, projectId = 'default', payload = {}) {
  const state = loadTurnaroundBackfillState(dataDir, projectId);
  const out = checkAndMarkStale(state, { ...payload, projectId });
  if (!out.ok) return out;
  const saved = saveTurnaroundBackfillState(dataDir, projectId, out.state);
  return { ok: true, stale: out.stale, record: out.record, summary: saved.summary, updatedAt: saved.updatedAt };
}

export {
  TURNAROUND_MODES,
  TURNAROUND_ANGLES,
  TURNAROUND_STATUSES,
  getTurnaroundFixedEngine,
  computeTurnaroundPromptHash,
  validateTurnaroundBackfillPayload,
};
