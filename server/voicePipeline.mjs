import fs from 'node:fs';
import path from 'node:path';
import {
  validateVoiceSample,
  normalizeCharacterVoice,
  normalizeShotVoiceBinding,
  syncVoiceBetweenCanvasAndSpec,
  runVoiceQc,
} from '../src/core/voicePipeline.js';

function sanitizeProjectId(id) {
  return String(id || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'default';
}

function getStorePath(dataDir, projectId) {
  const dir = path.join(dataDir, 'voice-pipeline');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${sanitizeProjectId(projectId)}.json`);
}

export function loadVoicePipelineState(dataDir, projectId = 'default') {
  const p = getStorePath(dataDir, projectId);
  if (!fs.existsSync(p)) {
    return {
      projectId: sanitizeProjectId(projectId),
      characters: [],
      shots: [],
      updatedAt: null,
      qc: runVoiceQc({ characters: [], shots: [] }),
    };
  }
  const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
  const characters = (Array.isArray(raw.characters) ? raw.characters : []).map(normalizeCharacterVoice);
  const shots = (Array.isArray(raw.shots) ? raw.shots : []).map(normalizeShotVoiceBinding);
  return {
    projectId: sanitizeProjectId(projectId),
    characters,
    shots,
    updatedAt: raw.updatedAt || null,
    qc: runVoiceQc({ characters, shots }),
  };
}

export function saveVoicePipelineState(dataDir, projectId = 'default', payload = {}) {
  const pid = sanitizeProjectId(projectId);
  const characters = (Array.isArray(payload.characters) ? payload.characters : []).map(normalizeCharacterVoice);
  const shots = (Array.isArray(payload.shots) ? payload.shots : []).map(normalizeShotVoiceBinding);
  const qc = runVoiceQc({
    characters,
    shots,
    toleranceSec: payload.toleranceSec,
    toleranceRatio: payload.toleranceRatio,
  });
  const record = {
    projectId: pid,
    characters,
    shots,
    updatedAt: new Date().toISOString(),
  };
  const target = getStorePath(dataDir, pid);
  const tmp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2), 'utf8');
  fs.renameSync(tmp, target);
  return { ...record, qc };
}

export {
  validateVoiceSample,
  syncVoiceBetweenCanvasAndSpec,
  runVoiceQc,
};
