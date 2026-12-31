/**
 * ReelNode Q5 — Style Packs & Dual View Order Atomic Persistence Layer
 *
 * Persists per-project custom style preset packs, project/shot style assignments,
 * and storyboard view order atomically (temp file + rename) to:
 *   `<dataDir>/style-packs/<projectId>.json`
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  BUILTIN_STYLE_PACKS,
  normalizeStylePacksState,
  createEmptyStylePacksState,
  saveCustomStylePack,
  applyStylePackToProject,
  applyStylePackToShot,
  clearStylePack,
  setViewModeOrder,
  getAllStylePacks,
  STYLE_TRACKS,
  DEFAULT_STYLE_PACK_ID,
  getDefaultStylePack,
  resolveDispatchStylePack,
  buildStyleInjection,
} from '../src/core/stylePacksAndViews.js';

function sanitizeProjectId(id) {
  return String(id || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'default';
}

function getStorePath(dataDir, projectId) {
  const dir = path.join(dataDir, 'style-packs');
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

export function loadStylePacksState(dataDir, projectId = 'default') {
  const pid = sanitizeProjectId(projectId);
  const storePath = getStorePath(dataDir, pid);
  if (!fs.existsSync(storePath)) {
    return createEmptyStylePacksState(pid);
  }
  const raw = JSON.parse(fs.readFileSync(storePath, 'utf8'));
  return normalizeStylePacksState(raw, pid);
}

export function saveStylePacksState(dataDir, projectId = 'default', state = {}) {
  const pid = sanitizeProjectId(projectId);
  const record = normalizeStylePacksState(
    {
      ...state,
      projectId: pid,
      updatedAt: state.updatedAt || new Date().toISOString(),
    },
    pid,
  );
  writeFileAtomic(getStorePath(dataDir, pid), JSON.stringify(record, null, 2));
  return record;
}

export function getStylePacksStateResponse(dataDir, projectId = 'default') {
  const state = loadStylePacksState(dataDir, projectId);
  return {
    ok: true,
    projectId: state.projectId,
    builtinCount: BUILTIN_STYLE_PACKS.length,
    tracks: STYLE_TRACKS,
    defaultStylePackId: DEFAULT_STYLE_PACK_ID,
    defaultPack: getDefaultStylePack(state.customPacks),
    effectivePack: resolveDispatchStylePack(state).pack,
    effectiveSource: resolveDispatchStylePack(state).source,
    styleWarnings: resolveDispatchStylePack(state).warnings,
    customCount: state.customPacks.length,
    builtinPacks: BUILTIN_STYLE_PACKS,
    customPacks: state.customPacks,
    allPacks: getAllStylePacks(state.customPacks),
    projectStylePackId: state.projectStylePackId,
    projectComposedPrompt: state.projectComposedPrompt,
    shotOverrides: state.shotOverrides,
    viewOrder: state.viewOrder,
    updatedAt: state.updatedAt,
  };
}

export function createCustomStylePack(dataDir, projectId = 'default', payload = {}) {
  const state = loadStylePacksState(dataDir, projectId);
  const out = saveCustomStylePack(state, payload);
  if (!out.ok) return out;
  const saved = saveStylePacksState(dataDir, projectId, out.state);
  return {
    ok: true,
    projectId: saved.projectId,
    pack: out.pack,
    customPacks: saved.customPacks,
    updatedAt: saved.updatedAt,
  };
}

export function applyProjectStylePack(dataDir, projectId = 'default', payload = {}) {
  const state = loadStylePacksState(dataDir, projectId);
  const packId = String(payload.packId || payload.stylePackId || '').trim();
  const basePrompt = payload.basePrompt !== undefined ? String(payload.basePrompt) : '';
  const out = applyStylePackToProject(state, packId, basePrompt);
  if (!out.ok) return out;
  const saved = saveStylePacksState(dataDir, projectId, out.state);
  return {
    ok: true,
    projectId: saved.projectId,
    pack: out.pack,
    projectStylePackId: saved.projectStylePackId,
    fragment: out.fragment,
    composedPrompt: out.composedPrompt,
    savedPrompt: saved.projectComposedPrompt,
    injectionPreview: buildStyleInjection(out.pack, { kind: 'image' }),
    updatedAt: saved.updatedAt,
  };
}

export function applyShotStylePack(dataDir, projectId = 'default', payload = {}) {
  const state = loadStylePacksState(dataDir, projectId);
  const shotId = String(payload.shotId || '').trim();
  const packId = String(payload.packId || payload.stylePackId || '').trim();
  const basePrompt = payload.basePrompt !== undefined ? String(payload.basePrompt) : '';
  const out = applyStylePackToShot(state, shotId, packId, basePrompt);
  if (!out.ok) return out;
  const saved = saveStylePacksState(dataDir, projectId, out.state);
  return {
    ok: true,
    projectId: saved.projectId,
    pack: out.pack,
    override: out.override,
    fragment: out.fragment,
    composedPrompt: out.composedPrompt,
    shotOverrides: saved.shotOverrides,
    updatedAt: saved.updatedAt,
  };
}

export function clearStylePackAssignment(dataDir, projectId = 'default', payload = {}) {
  const state = loadStylePacksState(dataDir, projectId);
  const scope = payload.scope === 'shot' || payload.shotId ? 'shot' : 'project';
  const out = clearStylePack(state, {
    scope,
    shotId: payload.shotId || '',
    basePrompt: payload.basePrompt !== undefined ? String(payload.basePrompt) : '',
  });
  if (!out.ok) return out;
  const saved = saveStylePacksState(dataDir, projectId, out.state);
  return {
    ok: true,
    projectId: saved.projectId,
    scope: out.scope,
    shotId: out.shotId || null,
    cleanedPrompt: out.cleanedPrompt,
    projectStylePackId: saved.projectStylePackId,
    shotOverrides: saved.shotOverrides,
    updatedAt: saved.updatedAt,
  };
}

export function updateViewModeOrder(dataDir, projectId = 'default', payload = {}) {
  const state = loadStylePacksState(dataDir, projectId);
  const orderedIds = Array.isArray(payload.order) ? payload.order : payload.viewOrder;
  const out = setViewModeOrder(state, orderedIds);
  if (!out.ok) return out;
  const saved = saveStylePacksState(dataDir, projectId, out.state);
  return {
    ok: true,
    projectId: saved.projectId,
    viewOrder: saved.viewOrder,
    updatedAt: saved.updatedAt,
  };
}
