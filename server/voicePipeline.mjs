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

// ---------------------------------------------------------------------------
// Character reference audio (huobao-style): upload / unbind / serve.
// Files land under <dataDir>/voice-references/<projectId>/<uuid>.<ext>;
// unbind only clears the binding fields, the file is kept on disk.
// ---------------------------------------------------------------------------
import crypto from 'node:crypto';
import { VOICE_REFERENCE_FORMATS, VOICE_REFERENCE_MAX_BYTES } from '../src/core/voicePipeline.js';

const VOICE_REF_MIME = { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac' };

function voiceRefDir(dataDir, projectId) {
  const dir = path.join(dataDir, 'voice-references', sanitizeProjectId(projectId));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function saveVoiceReferenceAudio(dataDir, projectId, { filename = '', contentBase64 = '' } = {}) {
  const displayName = String(filename || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 255);
  const ext = (displayName.split('.').pop() || '').toLowerCase();
  if (!displayName || !VOICE_REFERENCE_FORMATS.includes(ext)) {
    return { ok: false, status: 400, error: `参考音频仅支持 ${VOICE_REFERENCE_FORMATS.join('/')}（收到：${displayName || '无文件名'}）` };
  }
  const b64 = String(contentBase64 || '').replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
  if (!b64) return { ok: false, status: 400, error: '参考音频内容为空' };
  let buf;
  try { buf = Buffer.from(b64, 'base64'); } catch { buf = Buffer.alloc(0); }
  if (!buf.length) return { ok: false, status: 400, error: '参考音频内容为空或 base64 无效' };
  if (buf.length > VOICE_REFERENCE_MAX_BYTES) {
    return { ok: false, status: 413, error: `参考音频超过 20MB 上限（${buf.length} bytes）` };
  }
  const stored = `${crypto.randomUUID()}.${ext}`;
  const target = path.join(voiceRefDir(dataDir, projectId), stored);
  fs.writeFileSync(target, buf);
  const voice_audio_url = `/api/voice-pipeline/reference-audio/${encodeURIComponent(sanitizeProjectId(projectId))}/${stored}`;
  return { ok: true, status: 201, voice_audio_url, voice_audio_name: displayName, bytes: buf.length };
}

export function resolveVoiceReferenceFile(dataDir, projectId, storedName) {
  const name = String(storedName || '');
  if (!/^[a-f0-9-]{36}\.(mp3|wav|m4a|aac)$/i.test(name)) return null;
  const target = path.join(dataDir, 'voice-references', sanitizeProjectId(projectId), name);
  if (!fs.existsSync(target)) return null;
  return { path: target, mime: VOICE_REF_MIME[name.split('.').pop().toLowerCase()] || 'application/octet-stream' };
}

export function unbindVoiceReference() {
  // huobao semantics: clear binding fields only, keep the file on disk.
  return { ok: true, voice_audio_url: null, voice_audio_name: null };
}
