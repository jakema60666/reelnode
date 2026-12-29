/**
 * ReelNode Q3 — Lighting Presets Atomic Persistence & Service Layer
 *
 * Persists per-project shot lighting preset bindings atomically (temp file + rename)
 * to `<dataDir>/lighting-presets/<projectId>.json`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { assertSafeSegment } from './securityR2.mjs';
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

export function validateProjectId(id) {
  const raw = id === undefined || id === null || String(id) === '' ? 'default' : String(id);
  const check = assertSafeSegment(raw);
  if (!check.ok) {
    const err = new Error(`INVALID_PROJECT_ID: ${check.error}`);
    err.statusCode = 400;
    err.code = 'INVALID_PROJECT_ID';
    throw err;
  }
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(check.value)) {
    const err = new Error('INVALID_PROJECT_ID: projectId 仅允许字母、数字、下划线和连字符（长度 1-80）');
    err.statusCode = 400;
    err.code = 'INVALID_PROJECT_ID';
    throw err;
  }
  return check.value;
}

function getStorePath(dataDir, projectId) {
  const pid = validateProjectId(projectId);
  const dir = path.resolve(dataDir, 'lighting-presets');
  fs.mkdirSync(dir, { recursive: true });
  const target = path.resolve(dir, `${pid}.json`);
  if (!target.startsWith(dir + path.sep)) {
    const err = new Error('INVALID_PROJECT_ID: 路径越界被拦截');
    err.statusCode = 400;
    err.code = 'INVALID_PROJECT_ID';
    throw err;
  }
  return target;
}

function writeFileAtomic(targetPath, content) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, targetPath);
}

export function loadLightingPresetsState(dataDir, projectId = 'default') {
  const pid = validateProjectId(projectId);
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
  const pid = validateProjectId(projectId);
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

/**
 * Persist batch-inferred photography parameters into `<dataDir>/lighting-presets/<projectId>.json`
 * while preserving any existing shot lighting preset bindings.
 * When `overwrite=false`, existing non-empty stored values are kept.
 */
export function persistBatchInferPhotographyParams(dataDir, projectId, results = [], opts = {}) {
  const pid = validateProjectId(projectId);
  const overwrite = opts.overwrite === true;
  const state = loadLightingPresetsState(dataDir, pid);
  const now = new Date().toISOString();
  const list = Array.isArray(results) ? results : [];

  const mergedResults = list.map((item) => {
    const shotId = String(item?.shotId || '').trim();
    if (!shotId) return item;
    const prev = state.shots[shotId] && typeof state.shots[shotId] === 'object' ? state.shots[shotId] : {};
    const prevParams = prev.photographyParams && typeof prev.photographyParams === 'object' ? prev.photographyParams : {};
    const prevLighting = prev.lighting_style || prevParams.lighting_style || '';
    const prevDof = prev.depth_of_field || prevParams.depth_of_field || '';
    const prevMovement = prev.movement || prevParams.movement || '';

    const lighting_style = overwrite
      ? (item.lighting_style || '')
      : (prevLighting || item.lighting_style || '');
    const depth_of_field = overwrite
      ? (item.depth_of_field || '')
      : (prevDof || item.depth_of_field || '');
    const movement = overwrite
      ? (item.movement || '')
      : (prevMovement || item.movement || '');

    const photographyParams = {
      lighting_style,
      depth_of_field,
      movement,
      inferred: item.inferred,
      sources: item.sources,
      matchedRules: item.matchedRules,
    };

    state.shots[shotId] = {
      ...prev,
      shotId,
      lighting_style,
      depth_of_field,
      movement,
      photographyParams,
      updatedAt: now,
    };

    return {
      ...item,
      lighting_style,
      depth_of_field,
      movement,
      photographyParams,
    };
  });

  state.updatedAt = now;
  const saved = saveLightingPresetsState(dataDir, pid, state);
  return {
    ok: true,
    projectId: saved.projectId,
    persisted: true,
    updatedAt: saved.updatedAt,
    results: mergedResults,
  };
}
