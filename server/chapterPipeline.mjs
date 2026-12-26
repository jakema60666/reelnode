/**
 * ReelNode P4 — Chapter Pipeline Server Persistence
 *
 * Stores per-project FSM state, audit logs, and checkpoint snapshots under:
 *   <dataDir>/chapter-pipeline/<projectId>.json
 * Uses atomic write (temp file + rename).
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  createInitialChapterPipelineState,
  summarizeChapterPipeline,
  transitionChapterStage,
  blockChapterStage,
  unblockChapterStage,
  rollbackChapterStage,
  resetChapterPipeline,
  getPipelineEngineBadges,
} from '../src/core/chapterPipelineFsm.js';

function sanitizeProjectId(id) {
  return String(id || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'default';
}

function getStoreDir(dataDir) {
  const dir = path.join(dataDir, 'chapter-pipeline');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getStorePath(dataDir, projectId) {
  return path.join(getStoreDir(dataDir), `${sanitizeProjectId(projectId)}.json`);
}

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function loadChapterPipelineState(dataDir, projectId = 'default', opts = {}) {
  const pid = sanitizeProjectId(projectId);
  const filePath = getStorePath(dataDir, pid);
  if (!fs.existsSync(filePath)) {
    return createInitialChapterPipelineState(pid, opts);
  }
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const base = createInitialChapterPipelineState(pid, opts);
  return {
    ...base,
    ...raw,
    projectId: pid,
    engines: getPipelineEngineBadges(),
    gateContext: { ...base.gateContext, ...(raw?.gateContext || {}) },
    auditLog: Array.isArray(raw?.auditLog) ? raw.auditLog : base.auditLog,
    snapshots: Array.isArray(raw?.snapshots) ? raw.snapshots : base.snapshots,
    blockers: Array.isArray(raw?.blockers) ? raw.blockers : [],
  };
}

export function saveChapterPipelineState(dataDir, projectId = 'default', state) {
  const pid = sanitizeProjectId(projectId);
  const filePath = getStorePath(dataDir, pid);
  const record = {
    ...state,
    projectId: pid,
    engines: getPipelineEngineBadges(),
    updatedAt: state?.updatedAt || new Date().toISOString(),
  };
  atomicWriteJson(filePath, record);
  return record;
}

export function getChapterPipelineStatus(dataDir, projectId = 'default', opts = {}) {
  const state = loadChapterPipelineState(dataDir, projectId, opts);
  return {
    ok: true,
    state,
    summary: summarizeChapterPipeline(state),
  };
}

export function transitionChapterPipeline(dataDir, projectId = 'default', payload = {}) {
  const current = loadChapterPipelineState(dataDir, projectId, payload);
  const result = transitionChapterStage(current, payload);
  // Persist both successful transitions and guard-blocked audit records
  if (result.state && result.state !== current) {
    saveChapterPipelineState(dataDir, projectId, result.state);
  }
  return result;
}

export function blockChapterPipeline(dataDir, projectId = 'default', payload = {}) {
  const current = loadChapterPipelineState(dataDir, projectId, payload);
  const result = blockChapterStage(current, payload);
  if (result.ok) {
    saveChapterPipelineState(dataDir, projectId, result.state);
  }
  return result;
}

export function unblockChapterPipeline(dataDir, projectId = 'default', payload = {}) {
  const current = loadChapterPipelineState(dataDir, projectId, payload);
  const result = unblockChapterStage(current, payload);
  if (result.ok) {
    saveChapterPipelineState(dataDir, projectId, result.state);
  }
  return result;
}

export function rollbackChapterPipeline(dataDir, projectId = 'default', payload = {}) {
  const current = loadChapterPipelineState(dataDir, projectId, payload);
  const result = rollbackChapterStage(current, payload);
  if (result.ok) {
    saveChapterPipelineState(dataDir, projectId, result.state);
  }
  return result;
}

export function resetChapterPipelineStore(dataDir, projectId = 'default', payload = {}) {
  const current = loadChapterPipelineState(dataDir, projectId, payload);
  const result = resetChapterPipeline(current, payload);
  if (result.ok) {
    saveChapterPipelineState(dataDir, projectId, result.state);
  }
  return result;
}
