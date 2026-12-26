/**
 * ReelNode Q4 — Character Wardrobe Atomic Persistence & Service Layer
 *
 * Persists per-project character wardrobe state (immutable signature traits,
 * multi-outfits, immutable version history, and shot bindings) atomically
 * (temp file + rename) to `<dataDir>/character-wardrobe/<projectId>.json`.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  normalizeWardrobeState,
  createDefaultDemoWardrobeState,
  upsertSignatureTraits,
  createOutfit,
  createOutfitVersion,
  rollbackOutfitVersion,
  setActiveOutfit,
  applyWardrobeToShot,
  composeWardrobePrompt,
  listOutfitsSummary,
} from '../src/core/characterWardrobe.js';

function sanitizeProjectId(id) {
  return String(id || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'default';
}

function getStorePath(dataDir, projectId) {
  const dir = path.join(dataDir, 'character-wardrobe');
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

export function loadWardrobeState(dataDir, projectId = 'default', options = {}) {
  const pid = sanitizeProjectId(projectId);
  const storePath = getStorePath(dataDir, pid);
  if (!fs.existsSync(storePath)) {
    return options.seedDemo
      ? createDefaultDemoWardrobeState(pid)
      : normalizeWardrobeState({ projectId: pid, characters: {}, shotBindings: {} }, pid);
  }
  const raw = JSON.parse(fs.readFileSync(storePath, 'utf8'));
  return normalizeWardrobeState(raw, pid);
}

export function saveWardrobeState(dataDir, projectId = 'default', state = {}) {
  const pid = sanitizeProjectId(projectId);
  const record = normalizeWardrobeState(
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

export function getWardrobeStateResponse(dataDir, projectId = 'default', characterId = '', options = {}) {
  const state = loadWardrobeState(dataDir, projectId, { seedDemo: options.seedDemo === true });
  if (characterId) {
    const cid = String(characterId).trim();
    const character = state.characters[cid] || null;
    return {
      ok: true,
      projectId: state.projectId,
      characterId: cid,
      character,
      outfitsSummary: character ? listOutfitsSummary(character) : [],
      shotBindings: state.shotBindings,
      updatedAt: state.updatedAt,
    };
  }
  return {
    ok: true,
    projectId: state.projectId,
    characterCount: Object.keys(state.characters).length,
    characters: state.characters,
    shotBindings: state.shotBindings,
    updatedAt: state.updatedAt,
  };
}

export function updateCharacterTraits(dataDir, projectId = 'default', payload = {}) {
  const state = loadWardrobeState(dataDir, projectId);
  const traits = payload.traits !== undefined ? payload.traits : (payload.trait ? [payload.trait] : []);
  const out = upsertSignatureTraits(state, payload.characterId, traits, {
    characterName: payload.characterName || payload.name,
    role: payload.role,
    allowUpdateLocked: Boolean(payload.allowUpdateLocked),
  });
  if (!out.ok) return out;
  const saved = saveWardrobeState(dataDir, projectId, out.state);
  return {
    ok: true,
    projectId: saved.projectId,
    character: saved.characters[payload.characterId],
    rejected: out.rejected,
    updatedAt: saved.updatedAt,
  };
}

export function createCharacterOutfit(dataDir, projectId = 'default', payload = {}) {
  const state = loadWardrobeState(dataDir, projectId);
  const out = createOutfit(state, payload.characterId, payload, {
    characterName: payload.characterName,
    role: payload.role,
  });
  if (!out.ok) return out;
  const saved = saveWardrobeState(dataDir, projectId, out.state);
  return {
    ok: true,
    projectId: saved.projectId,
    character: saved.characters[out.character.characterId],
    outfit: out.outfit,
    updatedAt: saved.updatedAt,
  };
}

export function saveCharacterOutfitVersion(dataDir, projectId = 'default', payload = {}) {
  const state = loadWardrobeState(dataDir, projectId);
  const out = createOutfitVersion(
    state,
    payload.characterId,
    payload.outfitId,
    payload.fields || payload.patch || payload,
    payload.note || '',
  );
  if (!out.ok) return out;
  const saved = saveWardrobeState(dataDir, projectId, out.state);
  return {
    ok: true,
    projectId: saved.projectId,
    character: saved.characters[out.character.characterId],
    outfit: out.outfit,
    version: out.version,
    updatedAt: saved.updatedAt,
  };
}

export function rollbackCharacterOutfitVersion(dataDir, projectId = 'default', payload = {}) {
  const state = loadWardrobeState(dataDir, projectId);
  const out = rollbackOutfitVersion(
    state,
    payload.characterId,
    payload.outfitId,
    payload.targetVersion ?? payload.version,
    payload.note || '',
  );
  if (!out.ok) return out;
  const saved = saveWardrobeState(dataDir, projectId, out.state);
  return {
    ok: true,
    projectId: saved.projectId,
    character: saved.characters[out.character.characterId],
    outfit: out.outfit,
    version: out.version,
    rolledBackFrom: out.rolledBackFrom,
    updatedAt: saved.updatedAt,
  };
}

export function setActiveCharacterOutfit(dataDir, projectId = 'default', payload = {}) {
  const state = loadWardrobeState(dataDir, projectId);
  const out = setActiveOutfit(
    state,
    payload.characterId,
    payload.outfitId,
    payload.version ?? null,
  );
  if (!out.ok) return out;
  const saved = saveWardrobeState(dataDir, projectId, out.state);
  return {
    ok: true,
    projectId: saved.projectId,
    character: saved.characters[out.character.characterId],
    outfit: out.outfit,
    activeVersion: out.activeVersion,
    updatedAt: saved.updatedAt,
  };
}

export function applyWardrobeShotBinding(dataDir, projectId = 'default', payload = {}) {
  const state = loadWardrobeState(dataDir, projectId);
  const out = applyWardrobeToShot(state, payload);
  if (!out.ok) return out;
  const saved = saveWardrobeState(dataDir, projectId, out.state);
  return {
    ok: true,
    projectId: saved.projectId,
    binding: out.binding,
    composedPrompt: out.composedPrompt,
    shotBindings: saved.shotBindings,
    updatedAt: saved.updatedAt,
  };
}

export { composeWardrobePrompt };
