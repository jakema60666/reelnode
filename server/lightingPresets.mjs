/**
 * ReelNode Q3 — Lighting Presets Atomic Persistence & Service Layer
 *
 * Persists per-project shot lighting preset bindings atomically (temp file + rename)
 * to `<dataDir>/lighting-presets/<projectId>.json`.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  getLightingCatalog,
  validateLightingSelection,
  composeLightingPrompt,
  stripLightingBlock,
  getKeyLightById,
  getRimLightById,
  inferPhotographyParams,
} from '../src/core/lightingPresets.js';

export { inferPhotographyParams };

function sanitizeProjectId(id) {
  return String(id || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'default';
}

function getStorePath(dataDir, projectId) {
  const dir = path.join(dataDir, 'lighting-presets');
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

export function loadLightingPresetsState(dataDir, projectId = 'default') {
  const pid = sanitizeProjectId(projectId);
  const storePath = getStorePath(dataDir, pid);
  if (!fs.existsSync(storePath)) {
    return {
      version: 1,
      projectId: pid,
      shots: {},
      updatedAt: null,
    };
  }
  const raw = JSON.parse(fs.readFileSync(storePath, 'utf8'));
  return {
    version: 1,
    projectId: pid,
    shots: raw && typeof raw.shots === 'object' && raw.shots ? raw.shots : {},
    updatedAt: raw && raw.updatedAt ? raw.updatedAt : null,
  };
}

export function saveLightingPresetsState(dataDir, projectId = 'default', state = {}) {
  const pid = sanitizeProjectId(projectId);
  const record = {
    version: 1,
    projectId: pid,
    shots: state && typeof state.shots === 'object' && state.shots ? state.shots : {},
    updatedAt: state.updatedAt || new Date().toISOString(),
  };
  writeFileAtomic(getStorePath(dataDir, pid), JSON.stringify(record, null, 2));
  return record;
}

export function getLightingCatalogResponse() {
  return {
    ok: true,
    ...getLightingCatalog(),
  };
}

export function getShotLightingPresets(dataDir, projectId = 'default', shotId = '') {
  const state = loadLightingPresetsState(dataDir, projectId);
  if (shotId) {
    const sid = String(shotId).trim();
    const entry = state.shots[sid] || null;
    return {
      ok: true,
      projectId: state.projectId,
      shotId: sid,
      shot: entry,
      updatedAt: state.updatedAt,
    };
  }
  return {
    ok: true,
    projectId: state.projectId,
    count: Object.keys(state.shots).length,
    shots: state.shots,
    updatedAt: state.updatedAt,
  };
}

export function applyShotLightingPreset(dataDir, projectId = 'default', payload = {}) {
  const shotId = String(payload.shotId || '').trim();
  if (!shotId) {
    return { ok: false, error: '缺少必填字段 shotId', code: 'MISSING_SHOT_ID' };
  }

  const check = validateLightingSelection({
    keyLightId: payload.keyLightId ?? null,
    rimLightId: payload.rimLightId ?? null,
  });
  if (!check.ok) return check;

  const state = loadLightingPresetsState(dataDir, projectId);
  const prev = state.shots[shotId] || {};
  const inputBase = payload.basePrompt !== undefined
    ? String(payload.basePrompt)
    : (payload.prompt !== undefined ? String(payload.prompt) : String(prev.basePrompt ?? prev.composedPrompt ?? ''));

  const composed = composeLightingPrompt(inputBase, {
    keyLightId: check.keyLightId,
    rimLightId: check.rimLightId,
  });
  if (!composed.ok) return composed;

  const now = new Date().toISOString();
  const entry = {
    shotId,
    keyLightId: check.keyLightId,
    rimLightId: check.rimLightId,
    keyLightName: check.keyLight ? check.keyLight.name : null,
    rimLightName: check.rimLight ? check.rimLight.name : null,
    basePrompt: composed.basePrompt,
    fragment: composed.fragment,
    composedPrompt: composed.composedPrompt,
    updatedAt: now,
  };

  state.shots[shotId] = entry;
  state.updatedAt = now;
  const saved = saveLightingPresetsState(dataDir, projectId, state);

  return {
    ok: true,
    projectId: saved.projectId,
    shot: entry,
    keyLight: check.keyLight,
    rimLight: check.rimLight,
    updatedAt: saved.updatedAt,
  };
}

export function clearShotLightingPreset(dataDir, projectId = 'default', payload = {}) {
  const shotId = String(payload.shotId || '').trim();
  if (!shotId) {
    return { ok: false, error: '缺少必填字段 shotId', code: 'MISSING_SHOT_ID' };
  }

  const state = loadLightingPresetsState(dataDir, projectId);
  const prev = state.shots[shotId] || {};
  const inputBase = payload.basePrompt !== undefined
    ? String(payload.basePrompt)
    : (payload.prompt !== undefined ? String(payload.prompt) : String(prev.basePrompt ?? prev.composedPrompt ?? ''));
  const cleaned = stripLightingBlock(inputBase);
  const now = new Date().toISOString();

  const entry = {
    shotId,
    keyLightId: null,
    rimLightId: null,
    keyLightName: null,
    rimLightName: null,
    basePrompt: cleaned,
    fragment: '',
    composedPrompt: cleaned,
    updatedAt: now,
  };

  state.shots[shotId] = entry;
  state.updatedAt = now;
  const saved = saveLightingPresetsState(dataDir, projectId, state);

  return {
    ok: true,
    projectId: saved.projectId,
    shot: entry,
    cleared: true,
    updatedAt: saved.updatedAt,
    previousKeyLight: prev.keyLightId ? getKeyLightById(prev.keyLightId) : null,
    previousRimLight: prev.rimLightId ? getRimLightById(prev.rimLightId) : null,
  };
}

/**
 * Batch deterministic photography inference helper (lighting_style / depth_of_field / movement).
 * Defaults to overwrite=false so manual values are strictly preserved.
 */
export function batchInferShotPhotographyParams(shots = [], opts = {}) {
  const list = Array.isArray(shots) ? shots : [];
  const overwrite = opts.overwrite === true;
  const results = list.map((shot, idx) => {
    const s = shot && typeof shot === 'object' ? shot : {};
    const shotId = String(s.shotId || s.id || `shot_${idx + 1}`).trim();
    const probe = overwrite
      ? { ...s, lighting_style: '', lighting: '', depth_of_field: '', depthOfField: '', movement: '' }
      : s;
    const inferred = inferPhotographyParams(probe);
    const lighting_style = overwrite
      ? (inferred.lighting_style || s.lighting_style || s.lighting || '')
      : (s.lighting_style || s.lighting || inferred.lighting_style || '');
    const depth_of_field = overwrite
      ? (inferred.depth_of_field || s.depth_of_field || s.depthOfField || '')
      : (s.depth_of_field || s.depthOfField || inferred.depth_of_field || '');
    const movement = overwrite
      ? (inferred.movement || s.movement || '')
      : (s.movement || inferred.movement || '');
    return {
      shotId,
      lighting_style,
      depth_of_field,
      movement,
      inferred: inferred.inferred,
      sources: inferred.sources,
      matchedRules: inferred.matchedRules,
    };
  });
  return {
    ok: true,
    overwrite,
    count: results.length,
    results,
  };
}
