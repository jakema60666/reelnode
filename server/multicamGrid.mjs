/**
 * ReelNode Q2 — Multicam Grid Atomic Persistence & Service Layer
 *
 * Persists per-project 3x3 multicam grid state atomically (temp file + rename)
 * to `<dataDir>/multicam-grid/<projectId>.json`.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  CAMERA_SLOTS,
  MULTICAM_CELL_COUNT,
  DEFAULT_PADDING_RATIO,
  getMulticamFixedEngine,
  computeCellCropBox,
  buildAllCropBoxes,
  createEmptyMulticamState,
  summarizeMulticamState,
  enqueueMulticamGridTask,
  applyMulticamGridBackfill,
  selectCellAsFirstFrame,
  applySingleCellRegeneration,
  rollbackCellVersion,
  rollbackGridVersion,
} from '../src/core/multicamGrid.js';

function sanitizeProjectId(id) {
  return String(id || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'default';
}

function getStorePath(dataDir, projectId) {
  const dir = path.join(dataDir, 'multicam-grid');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${sanitizeProjectId(projectId)}.json`);
}

function writeFileAtomic(targetPath, content) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, targetPath);
}

export function loadMulticamGridState(dataDir, projectId = 'default') {
  const pid = sanitizeProjectId(projectId);
  const p = getStorePath(dataDir, pid);
  const engine = getMulticamFixedEngine();
  if (!fs.existsSync(p)) {
    const empty = createEmptyMulticamState(pid);
    return { ...empty, summary: summarizeMulticamState(empty) };
  }
  const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
  const state = {
    ...createEmptyMulticamState(pid),
    ...raw,
    projectId: pid,
    engine: engine.provider,
    engineId: engine.engineId,
    records: raw && typeof raw.records === 'object' && raw.records ? raw.records : {},
  };
  return { ...state, summary: summarizeMulticamState(state) };
}

export function saveMulticamGridState(dataDir, projectId = 'default', state = {}) {
  const pid = sanitizeProjectId(projectId);
  const engine = getMulticamFixedEngine();
  const record = {
    version: 1,
    projectId: pid,
    engine: engine.provider,
    engineId: engine.engineId,
    records: state && typeof state.records === 'object' && state.records ? state.records : {},
    updatedAt: state.updatedAt || new Date().toISOString(),
  };
  writeFileAtomic(getStorePath(dataDir, pid), JSON.stringify(record, null, 2));
  return { ...record, summary: summarizeMulticamState(record) };
}

export function getMulticamGridStatus(dataDir, projectId = 'default', shotId = '') {
  const state = loadMulticamGridState(dataDir, projectId);
  if (shotId) {
    const record = state.records[String(shotId)] || null;
    return {
      ok: true,
      projectId: state.projectId,
      engine: state.engine,
      engineId: state.engineId,
      cellCount: MULTICAM_CELL_COUNT,
      slots: CAMERA_SLOTS,
      record,
      summary: state.summary,
    };
  }
  return {
    ok: true,
    ...state,
    cellCount: MULTICAM_CELL_COUNT,
    slots: CAMERA_SLOTS,
  };
}

export function enqueueMulticamGrid(dataDir, projectId = 'default', payload = {}) {
  const state = loadMulticamGridState(dataDir, projectId);
  const out = enqueueMulticamGridTask(state, { ...payload, projectId });
  if (!out.ok) return out;
  const saved = saveMulticamGridState(dataDir, projectId, out.state);
  return {
    ok: true,
    task: out.task,
    record: out.record,
    summary: saved.summary,
    updatedAt: saved.updatedAt,
  };
}

export function backfillMulticamGrid(dataDir, projectId = 'default', payload = {}) {
  const state = loadMulticamGridState(dataDir, projectId);
  const out = applyMulticamGridBackfill(state, { ...payload, projectId });
  if (!out.ok) return out;
  const saved = out.duplicate
    ? state
    : saveMulticamGridState(dataDir, projectId, out.state);
  return {
    ok: true,
    duplicate: Boolean(out.duplicate),
    idempotent: Boolean(out.idempotent),
    record: out.record,
    gridEntry: out.gridEntry || null,
    summary: saved.summary,
    updatedAt: saved.updatedAt,
  };
}

export function selectMulticamFirstFrame(dataDir, projectId = 'default', payload = {}) {
  const state = loadMulticamGridState(dataDir, projectId);
  const out = selectCellAsFirstFrame(state, { ...payload, projectId });
  if (!out.ok) return out;
  const saved = out.duplicate
    ? state
    : saveMulticamGridState(dataDir, projectId, out.state);
  return {
    ok: true,
    duplicate: Boolean(out.duplicate),
    idempotent: Boolean(out.idempotent),
    binding: out.binding,
    record: out.record,
    summary: saved.summary,
    updatedAt: saved.updatedAt,
  };
}

export function regenerateMulticamCell(dataDir, projectId = 'default', payload = {}) {
  const state = loadMulticamGridState(dataDir, projectId);
  const out = applySingleCellRegeneration(state, { ...payload, projectId });
  if (!out.ok) return out;
  const saved = out.duplicate
    ? state
    : saveMulticamGridState(dataDir, projectId, out.state);
  return {
    ok: true,
    duplicate: Boolean(out.duplicate),
    idempotent: Boolean(out.idempotent),
    cell: out.cell,
    task: out.task || null,
    record: out.record,
    summary: saved.summary,
    updatedAt: saved.updatedAt,
  };
}

export function rollbackMulticamCell(dataDir, projectId = 'default', payload = {}) {
  const state = loadMulticamGridState(dataDir, projectId);
  const out = rollbackCellVersion(state, { ...payload, projectId });
  if (!out.ok) return out;
  const saved = saveMulticamGridState(dataDir, projectId, out.state);
  return {
    ok: true,
    cell: out.cell,
    entry: out.entry,
    restoredFromVersion: out.restoredFromVersion,
    record: out.record,
    summary: saved.summary,
    updatedAt: saved.updatedAt,
  };
}

export function rollbackMulticamGrid(dataDir, projectId = 'default', payload = {}) {
  const state = loadMulticamGridState(dataDir, projectId);
  const out = rollbackGridVersion(state, { ...payload, projectId });
  if (!out.ok) return out;
  const saved = saveMulticamGridState(dataDir, projectId, out.state);
  return {
    ok: true,
    gridEntry: out.gridEntry,
    restoredFromGridVersion: out.restoredFromGridVersion,
    record: out.record,
    summary: saved.summary,
    updatedAt: saved.updatedAt,
  };
}

export {
  CAMERA_SLOTS,
  MULTICAM_CELL_COUNT,
  DEFAULT_PADDING_RATIO,
  getMulticamFixedEngine,
  computeCellCropBox,
  buildAllCropBoxes,
};
