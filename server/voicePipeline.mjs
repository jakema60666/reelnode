import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import {
  validateVoiceSample,
  normalizeCharacterVoice,
  normalizeShotVoiceBinding,
  syncVoiceBetweenCanvasAndSpec,
  runVoiceQc,
  normalizeVoiceDispatchInputs,
  SUPPORTED_AUDIO_FORMATS,
  VOICE_REFERENCE_FORMATS,
  VOICE_REFERENCE_MAX_BYTES,
} from '../src/core/voicePipeline.js';
import { probeAudioDurationSync, probeAudioDurationAsync } from './audioGraph.mjs';
import {
  assertSafeSegment,
  checkSymlinkEscape,
  resolveSafeMediaRealpath,
  writeJsonAtomicSync,
} from './securityR2.mjs';

const execFileAsync = promisify(execFile);
const SUPPORTED_AUDIO_FORMAT_SET = new Set(SUPPORTED_AUDIO_FORMATS);
const VOICE_REF_FORMAT_SET = new Set(VOICE_REFERENCE_FORMATS);
const VOICE_REF_ROUTE_RE = /^\/api\/voice-pipeline\/reference-audio\/([^/]+)\/([^/]+)$/;
const VOICE_REF_MIME = { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac' };
const SAFE_VOICE_ID_RE = /^[A-Za-z0-9._:@/-]{1,200}$/;
const SAFE_RATE_RE = /^[+-]\d{1,3}%$/;
const SAFE_PITCH_RE = /^[+-]\d{1,3}Hz$/i;
const DEFAULT_TTS_TIMEOUT_MS = 60000;
const DEFAULT_EDGE_TTS_VOICE = 'zh-CN-XiaoxiaoNeural';
const DEFAULT_SILENCE_THRESHOLD_DB = -60;
const DEFAULT_MIN_REF_DURATION_SEC = 0.05;
const DEFAULT_AUDIO_PROBE_TIMEOUT_MS = 8000;
export const ALLOWED_TTS_ENGINES = new Set([
  'auto',
  'edge-tts',
  'edge-tts-python',
  'piper',
  'espeak-ng',
  'espeak',
  'say',
  'openai-tts',
]);

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath) {
  return sha256Buffer(fs.readFileSync(filePath));
}

function voiceRefMetaPath(audioPath) {
  return `${audioPath}.meta.json`;
}

function readVoiceRefMeta(audioPath) {
  const metaPath = voiceRefMetaPath(audioPath);
  try {
    if (!fs.existsSync(metaPath)) return null;
    const raw = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    return raw && typeof raw === 'object' ? raw : null;
  } catch {
    return null;
  }
}

function writeVoiceRefMeta(audioPath, meta) {
  const metaPath = voiceRefMetaPath(audioPath);
  writeJsonAtomicSync(metaPath, meta);
  return metaPath;
}

/**
 * Detects audio container/stream magic bytes from a Buffer (fail-closed on mismatch).
 */
export function detectAudioMagic(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  // WAV: RIFF....WAVE
  if (
    buf.length >= 12
    && buf.subarray(0, 4).toString('ascii') === 'RIFF'
    && buf.subarray(8, 12).toString('ascii') === 'WAVE'
  ) {
    return 'wav';
  }
  // FLAC: fLaC
  if (buf.subarray(0, 4).toString('ascii') === 'fLaC') return 'flac';
  // OGG: OggS
  if (buf.subarray(0, 4).toString('ascii') === 'OggS') return 'ogg';
  // WebM/Matroska: EBML header 1A 45 DF A3
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'webm';
  // MP4 / M4A / AAC-in-MP4: ....ftyp
  if (buf.length >= 8 && buf.subarray(4, 8).toString('ascii') === 'ftyp') return 'm4a';
  // MP3 with ID3v2 header
  if (buf.subarray(0, 3).toString('ascii') === 'ID3') return 'mp3';
  // ADTS AAC frame sync: 11111111 1111x00x (layer == 00)
  if (buf[0] === 0xff && (buf[1] & 0xf6) === 0xf0) return 'aac';
  // MPEG Audio frame sync (MP3 / MP2 / MP1): 11111111 111xxxxx (layer != 00)
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0 && (buf[1] & 0x06) !== 0x00) return 'mp3';
  return null;
}

export function isMagicCompatibleWithExt(magicFormat, ext) {
  const m = String(magicFormat || '').toLowerCase();
  const e = String(ext || '').toLowerCase().replace(/^\./, '');
  if (!m || !e) return false;
  if (m === e) return true;
  if (e === 'aac' && m === 'm4a') return true;
  if (e === 'mp4' && m === 'm4a') return true;
  return false;
}

function resolveBinOpt(opts, key, envKey, fallback) {
  const raw = opts && typeof opts === 'object' ? opts[key] : undefined;
  return String(raw || process.env[envKey] || fallback).trim() || fallback;
}

/**
 * Probes real audio stream metadata (codec, sampleRate, channels, durationSec) via ffprobe.
 */
export function probeAudioDetailsSync(filePath, opts = {}) {
  const target = String(filePath || '').trim();
  if (!target) return { ok: false, hasAudio: false, codec: null, sampleRate: null, channels: null, durationSec: null, error: 'AUDIO_PATH_EMPTY' };
  if (!fs.existsSync(target)) return { ok: false, hasAudio: false, codec: null, sampleRate: null, channels: null, durationSec: null, error: 'FILE_NOT_FOUND' };
  const ffprobeBin = resolveBinOpt(opts, 'ffprobeBin', 'FFPROBE_PATH', 'ffprobe');
  const rawTimeout = Number(opts && opts.timeoutMs);
  const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0
    ? Math.max(500, Math.min(60000, Math.round(rawTimeout)))
    : DEFAULT_AUDIO_PROBE_TIMEOUT_MS;
  const res = spawnSync(ffprobeBin, [
    '-v', 'error',
    '-show_entries', 'stream=codec_type,codec_name,sample_rate,channels,duration:format=duration',
    '-of', 'json',
    target,
  ], {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 2 * 1024 * 1024,
    windowsHide: true,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (res.error) {
    if (res.error.code === 'ENOENT') {
      return { ok: false, hasAudio: false, codec: null, sampleRate: null, channels: null, durationSec: null, error: 'FFPROBE_UNAVAILABLE' };
    }
    if (res.error.code === 'ETIMEDOUT' || res.signal === 'SIGTERM') {
      return { ok: false, hasAudio: false, codec: null, sampleRate: null, channels: null, durationSec: null, error: 'FFPROBE_TIMEOUT' };
    }
    return { ok: false, hasAudio: false, codec: null, sampleRate: null, channels: null, durationSec: null, error: 'FFPROBE_FAILED' };
  }
  if (res.status !== 0) {
    return { ok: false, hasAudio: false, codec: null, sampleRate: null, channels: null, durationSec: null, error: 'FFPROBE_FAILED' };
  }
  try {
    const parsed = JSON.parse(String(res.stdout || '{}'));
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const audioStream = streams.find((s) => s && s.codec_type === 'audio') || null;
    if (!audioStream) {
      return { ok: true, hasAudio: false, codec: null, sampleRate: null, channels: null, durationSec: null, error: 'NO_AUDIO_STREAM' };
    }
    const rawDur = Number(audioStream.duration ?? parsed.format?.duration);
    const durationSec = Number.isFinite(rawDur) && rawDur > 0 ? round3(rawDur) : null;
    const rawRate = Number(audioStream.sample_rate);
    const sampleRate = Number.isInteger(rawRate) && rawRate > 0 ? rawRate : null;
    const rawCh = Number(audioStream.channels);
    const channels = Number.isInteger(rawCh) && rawCh > 0 ? rawCh : null;
    const codec = audioStream.codec_name ? String(audioStream.codec_name).trim() : null;
    if (durationSec === null) {
      return { ok: true, hasAudio: true, codec, sampleRate, channels, durationSec: null, error: 'AUDIO_DURATION_UNAVAILABLE' };
    }
    if (sampleRate === null) {
      return { ok: true, hasAudio: true, codec, sampleRate: null, channels, durationSec, error: 'AUDIO_SAMPLE_RATE_UNAVAILABLE' };
    }
    return { ok: true, hasAudio: true, codec, sampleRate, channels, durationSec, error: null };
  } catch {
    return { ok: false, hasAudio: false, codec: null, sampleRate: null, channels: null, durationSec: null, error: 'FFPROBE_PARSE_FAILED' };
  }
}

/**
 * Checks whether an audio file is non-silent using ffmpeg volumedetect (pure argv array).
 */
export function detectAudioSilenceSync(filePath, opts = {}) {
  const target = String(filePath || '').trim();
  if (!target) return { ok: false, silent: null, maxVolumeDb: null, meanVolumeDb: null, samples: 0, error: 'AUDIO_PATH_EMPTY' };
  if (!fs.existsSync(target)) return { ok: false, silent: null, maxVolumeDb: null, meanVolumeDb: null, samples: 0, error: 'FILE_NOT_FOUND' };
  const ffmpegBin = resolveBinOpt(opts, 'ffmpegBin', 'FFMPEG_PATH', 'ffmpeg');
  const threshold = Number.isFinite(Number(opts.silenceThresholdDb))
    ? Number(opts.silenceThresholdDb)
    : DEFAULT_SILENCE_THRESHOLD_DB;
  const rawTimeout = Number(opts && opts.timeoutMs);
  const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0
    ? Math.max(500, Math.min(60000, Math.round(rawTimeout)))
    : 15000;
  const res = spawnSync(ffmpegBin, [
    '-hide_banner',
    '-nostats',
    '-i', target,
    '-af', 'volumedetect',
    '-f', 'null',
    '-',
  ], {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
    shell: false,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  if (res.error) {
    if (res.error.code === 'ENOENT') {
      return { ok: false, silent: null, maxVolumeDb: null, meanVolumeDb: null, samples: 0, silenceThresholdDb: threshold, error: 'FFMPEG_UNAVAILABLE' };
    }
    if (res.error.code === 'ETIMEDOUT' || res.signal === 'SIGTERM') {
      return { ok: false, silent: null, maxVolumeDb: null, meanVolumeDb: null, samples: 0, silenceThresholdDb: threshold, error: 'FFMPEG_TIMEOUT' };
    }
    return { ok: false, silent: null, maxVolumeDb: null, meanVolumeDb: null, samples: 0, silenceThresholdDb: threshold, error: 'FFMPEG_FAILED' };
  }
  if (res.status !== 0) {
    return { ok: false, silent: null, maxVolumeDb: null, meanVolumeDb: null, samples: 0, silenceThresholdDb: threshold, error: 'FFMPEG_FAILED' };
  }
  const stderr = String(res.stderr || '');
  const sampleMatches = [...stderr.matchAll(/n_samples:\s*(\d+)/gi)];
  const samples = sampleMatches.reduce((max, m) => Math.max(max, Number(m[1]) || 0), 0);
  const parseDb = (name) => {
    const m = new RegExp(`${name}:\\s*(-?inf|-?\\d+(?:\\.\\d+)?)\\s*dB`, 'i').exec(stderr);
    if (!m) return null;
    if (m[1].toLowerCase() === '-inf') return -Infinity;
    const n = Number(m[1]);
    return Number.isFinite(n) ? n : null;
  };
  const maxVolumeDb = parseDb('max_volume');
  const meanVolumeDb = parseDb('mean_volume');
  if (samples <= 0) {
    return { ok: true, silent: true, maxVolumeDb, meanVolumeDb, samples, silenceThresholdDb: threshold, error: null };
  }
  if (maxVolumeDb === null) {
    return { ok: false, silent: null, maxVolumeDb: null, meanVolumeDb, samples, silenceThresholdDb: threshold, error: 'VOLUME_DETECT_MISSING' };
  }
  const silent = maxVolumeDb === -Infinity || maxVolumeDb <= threshold;
  return {
    ok: true,
    silent,
    maxVolumeDb: maxVolumeDb === -Infinity ? -Infinity : round3(maxVolumeDb),
    meanVolumeDb: meanVolumeDb === -Infinity ? -Infinity : (meanVolumeDb !== null ? round3(meanVolumeDb) : null),
    samples,
    silenceThresholdDb: threshold,
    error: null,
  };
}

/**
 * Full ground-truth verification for a reference audio file:
 * magic bytes -> size cap -> ffprobe duration/sampleRate/channels/codec -> sha256 -> non-silence.
 */
export function verifyReferenceAudioFile(filePath, opts = {}) {
  const target = String(filePath || '').trim();
  let stat;
  try {
    stat = fs.statSync(target);
  } catch {
    return { ok: false, status: 422, code: 'VOICE_REFERENCE_AUDIO_NOT_FOUND', error: 'VOICE_REFERENCE_AUDIO_NOT_FOUND', message: '参考音频文件不存在' };
  }
  if (!stat.isFile()) {
    return { ok: false, status: 422, code: 'VOICE_REFERENCE_AUDIO_INVALID', error: 'VOICE_REFERENCE_AUDIO_INVALID', message: '参考音频路径不是有效文件' };
  }
  if (stat.size <= 0) {
    return { ok: false, status: 422, code: 'VOICE_REFERENCE_AUDIO_EMPTY', error: 'VOICE_REFERENCE_AUDIO_EMPTY', message: '参考音频文件为空' };
  }
  if (stat.size > VOICE_REFERENCE_MAX_BYTES) {
    return { ok: false, status: 413, code: 'VOICE_REFERENCE_AUDIO_TOO_LARGE', error: 'VOICE_REFERENCE_AUDIO_TOO_LARGE', message: `参考音频超过 20MB 上限（${stat.size} bytes）` };
  }

  const headerLen = Math.min(32, stat.size);
  const headerBuf = Buffer.alloc(headerLen);
  let fd;
  try {
    fd = fs.openSync(target, 'r');
    fs.readSync(fd, headerBuf, 0, headerLen, 0);
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
  const expectedExt = String(opts.expectedExt || path.extname(target).slice(1) || '').toLowerCase();
  const magicFormat = detectAudioMagic(headerBuf);
  if (!magicFormat || (expectedExt && !isMagicCompatibleWithExt(magicFormat, expectedExt))) {
    return {
      ok: false,
      status: 422,
      code: 'VOICE_REFERENCE_AUDIO_MAGIC_INVALID',
      error: 'VOICE_REFERENCE_AUDIO_MAGIC_INVALID',
      message: `参考音频魔数校验失败（期望 .${expectedExt || '?'}，实际识别：${magicFormat || 'unknown'}）`,
    };
  }

  const probe = probeAudioDetailsSync(target, { ffprobeBin: opts.ffprobeBin, timeoutMs: opts.timeoutMs });
  if (!probe.ok) {
    const unavailable = probe.error === 'FFPROBE_UNAVAILABLE';
    return {
      ok: false,
      status: unavailable ? 503 : 422,
      code: unavailable ? 'FFPROBE_UNAVAILABLE' : 'VOICE_REFERENCE_AUDIO_INVALID',
      error: unavailable ? 'FFPROBE_UNAVAILABLE' : (probe.error || 'VOICE_REFERENCE_AUDIO_INVALID'),
      message: `无法通过 ffprobe 读取有效音频流（${probe.error || 'unknown'}）`,
    };
  }
  if (!probe.hasAudio || probe.durationSec === null || probe.sampleRate === null) {
    return {
      ok: false,
      status: 422,
      code: probe.error || 'VOICE_REFERENCE_AUDIO_INVALID',
      error: probe.error || 'VOICE_REFERENCE_AUDIO_INVALID',
      message: `参考音频缺少有效音频流、时长或采样率（${probe.error || 'unknown'}）`,
    };
  }
  const minDur = Number.isFinite(Number(opts.minDurationSec))
    ? Number(opts.minDurationSec)
    : DEFAULT_MIN_REF_DURATION_SEC;
  if (probe.durationSec < minDur) {
    return {
      ok: false,
      status: 422,
      code: 'VOICE_REFERENCE_AUDIO_DURATION_INVALID',
      error: 'VOICE_REFERENCE_AUDIO_DURATION_INVALID',
      message: `参考音频时长 ${probe.durationSec}s 短于下限 ${minDur}s`,
    };
  }
  if (Number.isFinite(Number(opts.maxDurationSec)) && probe.durationSec > Number(opts.maxDurationSec)) {
    return {
      ok: false,
      status: 422,
      code: 'VOICE_REFERENCE_AUDIO_DURATION_INVALID',
      error: 'VOICE_REFERENCE_AUDIO_DURATION_INVALID',
      message: `参考音频时长 ${probe.durationSec}s 超过上限 ${opts.maxDurationSec}s`,
    };
  }

  const sha256 = sha256File(target);
  const silence = detectAudioSilenceSync(target, {
    ffmpegBin: opts.ffmpegBin,
    silenceThresholdDb: opts.silenceThresholdDb,
    timeoutMs: opts.timeoutMs,
  });
  if (!silence.ok) {
    const unavailable = silence.error === 'FFMPEG_UNAVAILABLE';
    return {
      ok: false,
      status: unavailable ? 503 : 422,
      code: unavailable ? 'FFMPEG_UNAVAILABLE' : 'VOICE_REFERENCE_AUDIO_SILENCE_CHECK_FAILED',
      error: unavailable ? 'FFMPEG_UNAVAILABLE' : (silence.error || 'VOICE_REFERENCE_AUDIO_SILENCE_CHECK_FAILED'),
      message: `参考音频非静音校验失败（${silence.error || 'unknown'}）`,
    };
  }
  if (silence.silent) {
    return {
      ok: false,
      status: 422,
      code: 'VOICE_REFERENCE_AUDIO_SILENT',
      error: 'VOICE_REFERENCE_AUDIO_SILENT',
      message: `参考音频为静音或电平过低（max_volume=${silence.maxVolumeDb}dB <= ${silence.silenceThresholdDb}dB）`,
    };
  }

  return {
    ok: true,
    status: 200,
    verification: {
      verified: true,
      bytes: stat.size,
      format: expectedExt || magicFormat,
      magicFormat,
      codec: probe.codec,
      sampleRate: probe.sampleRate,
      channels: probe.channels,
      durationSec: probe.durationSec,
      durationSource: 'ffprobe',
      sha256,
      silent: false,
      maxVolumeDb: silence.maxVolumeDb,
      meanVolumeDb: silence.meanVolumeDb,
      silenceThresholdDb: silence.silenceThresholdDb,
      verifiedAt: new Date().toISOString(),
    },
  };
}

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
// Character reference audio (long-style): upload / unbind / serve.
// Files land under <dataDir>/voice-references/<projectId>/<uuid>.<ext>;
// unbind only clears the binding fields, the file is kept on disk.
// ---------------------------------------------------------------------------

function voiceRefDir(dataDir, projectId) {
  const dir = path.join(dataDir, 'voice-references', sanitizeProjectId(projectId));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function saveVoiceReferenceAudio(dataDir, projectId, { filename = '', contentBase64 = '' } = {}, opts = {}) {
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
  const magicFormat = detectAudioMagic(buf);
  if (!magicFormat || !isMagicCompatibleWithExt(magicFormat, ext)) {
    return {
      ok: false,
      status: 422,
      code: 'VOICE_REFERENCE_AUDIO_MAGIC_INVALID',
      error: 'VOICE_REFERENCE_AUDIO_MAGIC_INVALID',
      message: `参考音频魔数校验失败（文件名 .${ext}，实际识别：${magicFormat || 'unknown'}）`,
    };
  }
  const stored = `${crypto.randomUUID()}.${ext}`;
  const dir = voiceRefDir(dataDir, projectId);
  const target = path.resolve(dir, stored);
  const tmpPath = path.resolve(dir, `.tmp_${process.pid}_${crypto.randomUUID()}_${stored}`);
  const symCheck = checkSymlinkEscape(target, dir);
  if (!symCheck.ok) {
    return { ok: false, status: 403, code: 'PATH_TRAVERSAL_BLOCKED', error: 'PATH_TRAVERSAL_BLOCKED', message: symCheck.error };
  }
  let promoted = false;
  try {
    fs.writeFileSync(tmpPath, buf);
    const verified = verifyReferenceAudioFile(tmpPath, { ...opts, expectedExt: ext });
    if (!verified.ok) {
      return verified;
    }
    fs.renameSync(tmpPath, target);
    promoted = true;
    const verification = verified.verification;
    writeVoiceRefMeta(target, {
      ...verification,
      filename: stored,
      displayName,
      projectId: sanitizeProjectId(projectId),
    });
    const voice_audio_url = `/api/voice-pipeline/reference-audio/${encodeURIComponent(sanitizeProjectId(projectId))}/${stored}`;
    return {
      ok: true,
      status: 201,
      voice_audio_url,
      voice_audio_name: displayName,
      bytes: buf.length,
      verified: true,
      verification,
      sha256: verification.sha256,
      durationSec: verification.durationSec,
      sampleRate: verification.sampleRate,
      channels: verification.channels,
      codec: verification.codec,
      magicFormat: verification.magicFormat,
      silent: false,
      maxVolumeDb: verification.maxVolumeDb,
      meanVolumeDb: verification.meanVolumeDb,
    };
  } finally {
    if (!promoted && fs.existsSync(tmpPath)) {
      try { fs.unlinkSync(tmpPath); } catch { /* best-effort cleanup */ }
    }
  }
}

/**
 * Resolves and ground-truth verifies a local reference audio URL (uploaded route
 * or project-relative `media/...`). Detects post-upload tampering via sidecar sha256.
 */
export function verifyVoiceReferenceAudio(dataDir, projectId, rawUrl, opts = {}) {
  const url = String(rawUrl || '').trim();
  if (!url) {
    return { ok: false, status: 400, code: 'VOICE_REFERENCE_AUDIO_INVALID', error: 'VOICE_REFERENCE_AUDIO_INVALID', message: '参考音频 URL 为空' };
  }
  if (hasPathTraversal(url) && !/^https?:\/\//i.test(url) && !/^data:audio\//i.test(url)) {
    return { ok: false, status: 400, code: 'VOICE_REFERENCE_AUDIO_INVALID', error: 'VOICE_REFERENCE_AUDIO_INVALID', message: `参考音频路径存在越界或非法字符：${url}` };
  }

  let resolvedPath = null;
  let ext = '';
  const routeMatch = VOICE_REF_ROUTE_RE.exec(url);
  if (routeMatch) {
    const refProj = safeDecodeSegment(routeMatch[1]);
    const storedName = safeDecodeSegment(routeMatch[2]);
    if (!refProj || !storedName || hasPathTraversal(refProj) || hasPathTraversal(storedName)) {
      return { ok: false, status: 400, code: 'VOICE_REFERENCE_AUDIO_INVALID', error: 'VOICE_REFERENCE_AUDIO_INVALID', message: `参考音频地址格式非法：${url}` };
    }
    ext = extractUrlExt(storedName);
    if (!VOICE_REF_FORMAT_SET.has(ext) || !/^[a-f0-9-]{36}\.(mp3|wav|m4a|aac)$/i.test(storedName)) {
      return { ok: false, status: 400, code: 'VOICE_REFERENCE_AUDIO_INVALID', error: 'VOICE_REFERENCE_AUDIO_INVALID', message: `参考音频文件名或格式非法：${storedName}` };
    }
    const resolved = resolveVoiceReferenceFile(dataDir, refProj, storedName);
    if (!resolved) {
      return { ok: false, status: 422, code: 'VOICE_REFERENCE_AUDIO_NOT_FOUND', error: 'VOICE_REFERENCE_AUDIO_NOT_FOUND', message: `参考音频文件不存在或不可访问：${url}` };
    }
    resolvedPath = resolved.path;
  } else if (/^https?:\/\//i.test(url) || /^data:audio\//i.test(url)) {
    return { ok: false, status: 422, code: 'VOICE_REFERENCE_NOT_VERIFIED', error: 'VOICE_REFERENCE_NOT_VERIFIED', message: `参考音频未经过本地真值校验：${url}` };
  } else if (path.isAbsolute(url) || /^[a-z][a-z0-9+.-]*:/i.test(url)) {
    return { ok: false, status: 400, code: 'VOICE_REFERENCE_AUDIO_INVALID', error: 'VOICE_REFERENCE_AUDIO_INVALID', message: `不允许的参考音频路径或协议：${url}` };
  } else {
    ext = extractUrlExt(url);
    if (!ext || !SUPPORTED_AUDIO_FORMAT_SET.has(ext)) {
      return { ok: false, status: 400, code: 'VOICE_REFERENCE_AUDIO_INVALID', error: 'VOICE_REFERENCE_AUDIO_INVALID', message: `参考音频文件格式不受支持：${url}` };
    }
    if (!projectId) {
      return { ok: false, status: 400, code: 'VOICE_REFERENCE_AUDIO_INVALID', error: 'VOICE_REFERENCE_AUDIO_INVALID', message: `无法在无项目上下文下校验相对参考音频路径：${url}` };
    }
    const safeMedia = resolveSafeMediaRealpath(dataDir, projectId, url.replace(/^media[\\/]/i, ''));
    if (!safeMedia.ok) {
      return { ok: false, status: 400, code: 'VOICE_REFERENCE_AUDIO_INVALID', error: 'VOICE_REFERENCE_AUDIO_INVALID', message: safeMedia.error || `参考音频路径非法：${url}` };
    }
    resolvedPath = safeMedia.path;
  }

  let stat;
  try {
    stat = fs.statSync(resolvedPath);
  } catch {
    return { ok: false, status: 422, code: 'VOICE_REFERENCE_AUDIO_NOT_FOUND', error: 'VOICE_REFERENCE_AUDIO_NOT_FOUND', message: `参考音频文件不存在：${url}` };
  }
  if (!stat.isFile()) {
    return { ok: false, status: 422, code: 'VOICE_REFERENCE_AUDIO_INVALID', error: 'VOICE_REFERENCE_AUDIO_INVALID', message: `参考音频不是有效文件：${url}` };
  }
  if (stat.size <= 0) {
    return { ok: false, status: 422, code: 'VOICE_REFERENCE_AUDIO_EMPTY', error: 'VOICE_REFERENCE_AUDIO_EMPTY', message: `参考音频文件为空：${url}` };
  }
  if (stat.size > VOICE_REFERENCE_MAX_BYTES) {
    return { ok: false, status: 413, code: 'VOICE_REFERENCE_AUDIO_TOO_LARGE', error: 'VOICE_REFERENCE_AUDIO_TOO_LARGE', message: `参考音频超过 20MB 上限（${stat.size} bytes）` };
  }

  const sidecar = readVoiceRefMeta(resolvedPath);
  if (sidecar && sidecar.verified === true && sidecar.sha256 && !opts.forceReverify) {
    const actualSha = sha256File(resolvedPath);
    if (actualSha !== sidecar.sha256) {
      return {
        ok: false,
        status: 422,
        code: 'VOICE_REFERENCE_AUDIO_HASH_MISMATCH',
        error: 'VOICE_REFERENCE_AUDIO_HASH_MISMATCH',
        message: `参考音频哈希不匹配（疑似被篡改）：${url}`,
      };
    }
    if (sidecar.silent === true) {
      return {
        ok: false,
        status: 422,
        code: 'VOICE_REFERENCE_AUDIO_SILENT',
        error: 'VOICE_REFERENCE_AUDIO_SILENT',
        message: `参考音频为静音：${url}`,
      };
    }
    return {
      ok: true,
      status: 200,
      url,
      path: resolvedPath,
      verification: {
        verified: true,
        bytes: stat.size,
        format: sidecar.format || ext,
        magicFormat: sidecar.magicFormat || null,
        codec: sidecar.codec || null,
        sampleRate: sidecar.sampleRate ?? null,
        channels: sidecar.channels ?? null,
        durationSec: sidecar.durationSec ?? null,
        durationSource: sidecar.durationSource || 'ffprobe',
        sha256: actualSha,
        silent: false,
        maxVolumeDb: sidecar.maxVolumeDb ?? null,
        meanVolumeDb: sidecar.meanVolumeDb ?? null,
        silenceThresholdDb: sidecar.silenceThresholdDb ?? DEFAULT_SILENCE_THRESHOLD_DB,
        verifiedAt: sidecar.verifiedAt || new Date().toISOString(),
      },
    };
  }

  const verified = verifyReferenceAudioFile(resolvedPath, { ...opts, expectedExt: ext });
  if (!verified.ok) return { ...verified, url };
  return {
    ok: true,
    status: 200,
    url,
    path: resolvedPath,
    verification: verified.verification,
  };
}

export function resolveVoiceReferenceFile(dataDir, projectId, storedName) {
  const name = String(storedName || '');
  if (!/^[a-f0-9-]{36}\.(mp3|wav|m4a|aac)$/i.test(name)) return null;
  const dir = path.resolve(dataDir, 'voice-references', sanitizeProjectId(projectId));
  const target = path.resolve(dir, name);
  if (!target.startsWith(dir + path.sep)) return null;
  const sym = checkSymlinkEscape(target, dir);
  if (!sym.ok) return null;
  if (!fs.existsSync(target)) return null;
  const realRoot = fs.existsSync(dir) ? fs.realpathSync(dir) : dir;
  const realTarget = fs.realpathSync(target);
  if (!realTarget.startsWith(realRoot + path.sep)) return null;
  return { path: realTarget, mime: VOICE_REF_MIME[name.split('.').pop().toLowerCase()] || 'application/octet-stream' };
}

export function unbindVoiceReference() {
  // long semantics: clear binding fields only, keep the file on disk.
  return { ok: true, voice_audio_url: null, voice_audio_name: null };
}

// ---------------------------------------------------------------------------
// Dispatch reference audio + TTS voice ID validation
// ---------------------------------------------------------------------------

function extractUrlExt(rawUrl) {
  const clean = String(rawUrl || '').split('#')[0].split('?')[0];
  const m = /\.([a-z0-9]{2,5})$/i.exec(clean);
  return m ? m[1].toLowerCase() : '';
}

function safeDecodeSegment(raw) {
  try {
    return decodeURIComponent(String(raw || ''));
  } catch {
    return null;
  }
}

function hasPathTraversal(raw) {
  const decoded = safeDecodeSegment(raw);
  if (decoded === null) return true;
  return decoded.includes('..') || decoded.includes('\\') || decoded.includes('\0');
}

function inspectLocalAudioFile(filePath, { ffprobeBin, minDurationSec, maxDurationSec, requireProbedAudio } = {}) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return { ok: false, status: 422, code: 'VOICE_REFERENCE_AUDIO_NOT_FOUND', error: 'VOICE_REFERENCE_AUDIO_NOT_FOUND', message: '参考音频文件不存在' };
  }
  if (!stat.isFile()) {
    return { ok: false, status: 422, code: 'VOICE_REFERENCE_AUDIO_INVALID', error: 'VOICE_REFERENCE_AUDIO_INVALID', message: '参考音频路径不是有效文件' };
  }
  if (stat.size <= 0) {
    return { ok: false, status: 422, code: 'VOICE_REFERENCE_AUDIO_EMPTY', error: 'VOICE_REFERENCE_AUDIO_EMPTY', message: '参考音频文件为空' };
  }
  if (stat.size > VOICE_REFERENCE_MAX_BYTES) {
    return { ok: false, status: 413, code: 'VOICE_REFERENCE_AUDIO_TOO_LARGE', error: 'VOICE_REFERENCE_AUDIO_TOO_LARGE', message: `参考音频超过 20MB 上限（${stat.size} bytes）` };
  }
  const probe = probeAudioDurationSync(filePath, { ffprobeBin });
  if (requireProbedAudio && (!probe.ok || !probe.hasAudio || probe.durationSec === null)) {
    return {
      ok: false,
      status: 422,
      code: probe.error || 'VOICE_REFERENCE_AUDIO_INVALID',
      error: probe.error || 'VOICE_REFERENCE_AUDIO_INVALID',
      message: `无法通过 ffprobe 读取有效音频流（${probe.error || 'unknown'}）`,
    };
  }
  if (probe.ok && probe.hasAudio && probe.durationSec !== null) {
    if (Number.isFinite(minDurationSec) && probe.durationSec < minDurationSec) {
      return {
        ok: false,
        status: 422,
        code: 'VOICE_REFERENCE_AUDIO_DURATION_INVALID',
        error: 'VOICE_REFERENCE_AUDIO_DURATION_INVALID',
        message: `参考音频时长 ${probe.durationSec}s 短于下限 ${minDurationSec}s`,
      };
    }
    if (Number.isFinite(maxDurationSec) && probe.durationSec > maxDurationSec) {
      return {
        ok: false,
        status: 422,
        code: 'VOICE_REFERENCE_AUDIO_DURATION_INVALID',
        error: 'VOICE_REFERENCE_AUDIO_DURATION_INVALID',
        message: `参考音频时长 ${probe.durationSec}s 超过上限 ${maxDurationSec}s`,
      };
    }
  }
  return {
    ok: true,
    bytes: stat.size,
    durationSec: probe.ok && probe.hasAudio ? probe.durationSec : null,
    durationSource: probe.ok && probe.hasAudio && probe.durationSec !== null ? 'ffprobe' : null,
    probeError: probe.error || null,
  };
}

/**
 * Validates referenceAudioUrls + ttsVoiceIds before dispatch (fail-closed).
 * - Uploaded `/api/voice-pipeline/reference-audio/<projectId>/<uuid>.<ext>` files
 *   must exist inside `<dataDir>/voice-references/<projectId>/` with no symlink escape.
 * - Project-relative `media/...` paths must exist inside `<dataDir>/projects/<projectId>/media/`.
 * - Remote `http(s)://` URLs and `data:audio/...;base64,...` URIs are strictly validated.
 * - Arbitrary local paths, path traversal, blank/invalid TTS voice IDs are rejected.
 */
export function validateVoiceDispatchInputs(payload = {}, opts = {}) {
  const normalized = normalizeVoiceDispatchInputs(payload);
  const warnings = [];
  const referenceAudioMeta = [];

  if (normalized.invalidReferenceAudioUrls.length > 0) {
    return {
      ok: false,
      status: 400,
      code: 'VOICE_REFERENCE_AUDIO_INVALID',
      error: 'VOICE_REFERENCE_AUDIO_INVALID',
      message: 'referenceAudioUrls 包含无效条目',
      details: { invalidReferenceAudioUrls: normalized.invalidReferenceAudioUrls },
    };
  }
  if (normalized.invalidTtsVoiceIds.length > 0) {
    return {
      ok: false,
      status: 422,
      code: 'VOICE_TTS_ID_INVALID',
      error: 'VOICE_TTS_ID_INVALID',
      message: 'ttsVoiceIds 包含无效或空音色 ID',
      details: { invalidTtsVoiceIds: normalized.invalidTtsVoiceIds },
    };
  }

  for (const url of normalized.referenceAudioUrls) {
    if (hasPathTraversal(url) && !/^https?:\/\//i.test(url) && !/^data:audio\//i.test(url)) {
      return {
        ok: false,
        status: 400,
        code: 'VOICE_REFERENCE_AUDIO_INVALID',
        error: 'VOICE_REFERENCE_AUDIO_INVALID',
        message: `参考音频路径存在越界或非法字符：${url}`,
      };
    }

    // 1) Uploaded voice-pipeline reference audio route
    const routeMatch = VOICE_REF_ROUTE_RE.exec(url);
    if (routeMatch) {
      const refProj = safeDecodeSegment(routeMatch[1]);
      const storedName = safeDecodeSegment(routeMatch[2]);
      if (!refProj || !storedName || hasPathTraversal(refProj) || hasPathTraversal(storedName)) {
        return {
          ok: false,
          status: 400,
          code: 'VOICE_REFERENCE_AUDIO_INVALID',
          error: 'VOICE_REFERENCE_AUDIO_INVALID',
          message: `参考音频地址格式非法：${url}`,
        };
      }
      const ext = extractUrlExt(storedName);
      if (!VOICE_REF_FORMAT_SET.has(ext) || !/^[a-f0-9-]{36}\.(mp3|wav|m4a|aac)$/i.test(storedName)) {
        return {
          ok: false,
          status: 400,
          code: 'VOICE_REFERENCE_AUDIO_INVALID',
          error: 'VOICE_REFERENCE_AUDIO_INVALID',
          message: `参考音频文件名或格式非法：${storedName}`,
        };
      }
      if (!opts.dataDir) {
        referenceAudioMeta.push({ url, verification: 'route_shape', exists: null, format: ext, durationSec: null });
        continue;
      }
      const resolved = resolveVoiceReferenceFile(opts.dataDir, refProj, storedName);
      if (!resolved) {
        return {
          ok: false,
          status: 422,
          code: 'VOICE_REFERENCE_AUDIO_NOT_FOUND',
          error: 'VOICE_REFERENCE_AUDIO_NOT_FOUND',
          message: `参考音频文件不存在或不可访问：${url}`,
        };
      }
      const sidecar = readVoiceRefMeta(resolved.path);
      if (sidecar && sidecar.verified === true && sidecar.sha256) {
        const actualSha = sha256File(resolved.path);
        if (actualSha !== sidecar.sha256) {
          return {
            ok: false,
            status: 422,
            code: 'VOICE_REFERENCE_AUDIO_HASH_MISMATCH',
            error: 'VOICE_REFERENCE_AUDIO_HASH_MISMATCH',
            message: `参考音频哈希不匹配（疑似被篡改）：${url}`,
            url,
          };
        }
        referenceAudioMeta.push({
          url,
          verification: 'local_file_exists',
          verified: true,
          exists: true,
          format: sidecar.format || ext,
          magicFormat: sidecar.magicFormat || null,
          codec: sidecar.codec || null,
          sampleRate: sidecar.sampleRate ?? null,
          channels: sidecar.channels ?? null,
          bytes: fs.statSync(resolved.path).size,
          durationSec: sidecar.durationSec ?? null,
          durationSource: sidecar.durationSource || 'ffprobe',
          sha256: actualSha,
          silent: Boolean(sidecar.silent),
          maxVolumeDb: sidecar.maxVolumeDb ?? null,
          meanVolumeDb: sidecar.meanVolumeDb ?? null,
          verifiedAt: sidecar.verifiedAt || null,
        });
        continue;
      }
      if (opts.verifyReferenceTruth !== false) {
        const truth = verifyReferenceAudioFile(resolved.path, { ...opts, expectedExt: ext });
        if (!truth.ok) return { ...truth, url };
        const v = truth.verification;
        referenceAudioMeta.push({
          url,
          verification: 'local_file_exists',
          verified: true,
          exists: true,
          format: v.format,
          magicFormat: v.magicFormat,
          codec: v.codec,
          sampleRate: v.sampleRate,
          channels: v.channels,
          bytes: v.bytes,
          durationSec: v.durationSec,
          durationSource: v.durationSource,
          sha256: v.sha256,
          silent: v.silent,
          maxVolumeDb: v.maxVolumeDb,
          meanVolumeDb: v.meanVolumeDb,
          verifiedAt: v.verifiedAt,
        });
        continue;
      }
      const inspected = inspectLocalAudioFile(resolved.path, opts);
      if (!inspected.ok) return { ...inspected, url };
      if (inspected.probeError) {
        warnings.push({ code: 'VOICE_REFERENCE_AUDIO_PROBE_INCOMPLETE', url, detail: inspected.probeError });
      }
      referenceAudioMeta.push({
        url,
        verification: 'local_file_exists',
        exists: true,
        format: ext,
        bytes: inspected.bytes,
        durationSec: inspected.durationSec,
        durationSource: inspected.durationSource,
      });
      continue;
    }

    // 2) Remote HTTP(S) URL
    if (/^https?:\/\//i.test(url)) {
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        return {
          ok: false,
          status: 400,
          code: 'VOICE_REFERENCE_AUDIO_INVALID',
          error: 'VOICE_REFERENCE_AUDIO_INVALID',
          message: `参考音频 URL 无效：${url}`,
        };
      }
      if (parsed.username || parsed.password) {
        return {
          ok: false,
          status: 400,
          code: 'VOICE_REFERENCE_AUDIO_INVALID',
          error: 'VOICE_REFERENCE_AUDIO_INVALID',
          message: '参考音频 URL 不允许内嵌凭据',
        };
      }
      const ext = extractUrlExt(parsed.pathname);
      if (ext && !SUPPORTED_AUDIO_FORMAT_SET.has(ext)) {
        return {
          ok: false,
          status: 400,
          code: 'VOICE_REFERENCE_AUDIO_INVALID',
          error: 'VOICE_REFERENCE_AUDIO_INVALID',
          message: `参考音频格式不受支持：.${ext}`,
        };
      }
      referenceAudioMeta.push({ url, verification: 'url_scheme', exists: null, format: ext || null, durationSec: null });
      continue;
    }

    // 3) Inline data:audio/*;base64,...
    if (/^data:audio\//i.test(url)) {
      const m = /^data:(audio\/[a-z0-9.+-]+)(?:;[^,]*)?;base64,([A-Za-z0-9+/=\s]+)$/i.exec(url);
      if (!m) {
        return {
          ok: false,
          status: 400,
          code: 'VOICE_REFERENCE_AUDIO_INVALID',
          error: 'VOICE_REFERENCE_AUDIO_INVALID',
          message: '参考音频 data URI 格式非法（需为 base64 编码 audio/*）',
        };
      }
      const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
      if (!buf.length) {
        return {
          ok: false,
          status: 422,
          code: 'VOICE_REFERENCE_AUDIO_EMPTY',
          error: 'VOICE_REFERENCE_AUDIO_EMPTY',
          message: '参考音频 data URI 内容为空',
        };
      }
      if (buf.length > VOICE_REFERENCE_MAX_BYTES) {
        return {
          ok: false,
          status: 413,
          code: 'VOICE_REFERENCE_AUDIO_TOO_LARGE',
          error: 'VOICE_REFERENCE_AUDIO_TOO_LARGE',
          message: `参考音频超过 20MB 上限（${buf.length} bytes）`,
        };
      }
      referenceAudioMeta.push({ url: `data:${m[1].toLowerCase()};base64,[${buf.length}B]`, verification: 'data_uri', exists: true, bytes: buf.length, durationSec: null });
      continue;
    }

    // 4) Disallow arbitrary absolute paths & unsafe schemes
    if (path.isAbsolute(url) || /^[a-z][a-z0-9+.-]*:/i.test(url)) {
      return {
        ok: false,
        status: 400,
        code: 'VOICE_REFERENCE_AUDIO_INVALID',
        error: 'VOICE_REFERENCE_AUDIO_INVALID',
        message: `不允许的参考音频路径或协议：${url}`,
      };
    }

    // 5) Project-relative media path inside <dataDir>/projects/<projectId>/media/
    const ext = extractUrlExt(url);
    if (!ext || !SUPPORTED_AUDIO_FORMAT_SET.has(ext)) {
      return {
        ok: false,
        status: 400,
        code: 'VOICE_REFERENCE_AUDIO_INVALID',
        error: 'VOICE_REFERENCE_AUDIO_INVALID',
        message: `参考音频文件格式不受支持：${url}`,
      };
    }
    if (!opts.dataDir || !opts.projectId) {
      return {
        ok: false,
        status: 400,
        code: 'VOICE_REFERENCE_AUDIO_INVALID',
        error: 'VOICE_REFERENCE_AUDIO_INVALID',
        message: `无法在无项目上下文下校验相对参考音频路径：${url}`,
      };
    }
    const rel = url.replace(/^media[\\/]/i, '');
    const safeMedia = resolveSafeMediaRealpath(opts.dataDir, opts.projectId, rel);
    if (!safeMedia.ok) {
      return {
        ok: false,
        status: 400,
        code: 'VOICE_REFERENCE_AUDIO_INVALID',
        error: 'VOICE_REFERENCE_AUDIO_INVALID',
        message: safeMedia.error || `参考音频路径非法：${url}`,
      };
    }
    if (opts.verifyReferenceTruth !== false) {
      const truth = verifyReferenceAudioFile(safeMedia.path, { ...opts, expectedExt: ext });
      if (!truth.ok) return { ...truth, url };
      const v = truth.verification;
      referenceAudioMeta.push({
        url,
        verification: 'local_file_exists',
        verified: true,
        exists: true,
        format: v.format,
        magicFormat: v.magicFormat,
        codec: v.codec,
        sampleRate: v.sampleRate,
        channels: v.channels,
        bytes: v.bytes,
        durationSec: v.durationSec,
        durationSource: v.durationSource,
        sha256: v.sha256,
        silent: v.silent,
        maxVolumeDb: v.maxVolumeDb,
        meanVolumeDb: v.meanVolumeDb,
        verifiedAt: v.verifiedAt,
      });
      continue;
    }
    const inspected = inspectLocalAudioFile(safeMedia.path, opts);
    if (!inspected.ok) return { ...inspected, url };
    if (inspected.probeError) {
      warnings.push({ code: 'VOICE_REFERENCE_AUDIO_PROBE_INCOMPLETE', url, detail: inspected.probeError });
    }
    referenceAudioMeta.push({
      url,
      verification: 'local_file_exists',
      exists: true,
      format: ext,
      bytes: inspected.bytes,
      durationSec: inspected.durationSec,
      durationSource: inspected.durationSource,
    });
  }

  if (opts.requireVoiceBinding && normalized.referenceAudioUrls.length === 0 && normalized.ttsVoiceIds.length === 0) {
    return {
      ok: false,
      status: 422,
      code: 'VOICE_BINDING_MISSING',
      error: 'VOICE_BINDING_MISSING',
      message: '缺少 referenceAudioUrls 或 ttsVoiceIds，无法完成音色绑定派发',
    };
  }

  return {
    ok: true,
    hasVoiceInputs: normalized.hasVoiceInputs,
    referenceAudioUrls: normalized.referenceAudioUrls,
    ttsVoiceIds: normalized.ttsVoiceIds,
    referenceAudioMeta,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Real TTS engine probing, synthesis & ffprobe duration backfill
// ---------------------------------------------------------------------------

function probeCommandAvailable(bin, args = ['--version'], timeoutMs = 2500) {
  if (!bin) return { ok: false, reason: 'EMPTY_BIN' };
  try {
    const res = spawnSync(bin, args, { stdio: 'ignore', timeout: timeoutMs, shell: false });
    if (res.error) return { ok: false, reason: res.error.code || 'SPAWN_ERROR' };
    if (res.status === 0) return { ok: true, reason: 'ok' };
    return { ok: false, reason: `EXIT_${res.status}` };
  } catch (err) {
    return { ok: false, reason: err?.code || 'EXCEPTION' };
  }
}

/**
 * Probes real local/configured TTS engines (no fake/mock fallback).
 * Priority in auto mode:
 *   edge-tts CLI -> python3 -m edge_tts -> piper (with model) -> espeak-ng -> espeak -> say -> openai-compatible HTTP.
 */
export function detectTtsEngine(env = process.env, opts = {}) {
  const requested = String(opts.engine || env.TTS_ENGINE || 'auto').trim().toLowerCase() || 'auto';
  const probed = [];
  const allow = (name) => requested === 'auto' || requested === name;

  const tryRecord = (entry, ok, reason) => {
    probed.push({ engine: entry.engine, bin: entry.bin || null, available: ok, reason });
    return ok ? { available: true, requestedEngine: requested, ...entry, probed } : null;
  };

  if (allow('edge-tts')) {
    const bin = String(opts.edgeTtsBin || env.EDGE_TTS_BIN || 'edge-tts').trim();
    const res = probeCommandAvailable(bin, ['--version']);
    const fallback = !res.ok && res.reason !== 'ENOENT' ? probeCommandAvailable(bin, ['--help']) : res;
    const hit = tryRecord(
      { engine: 'edge-tts', bin, mode: 'local_cli', outputExt: 'mp3', defaultVoice: DEFAULT_EDGE_TTS_VOICE },
      fallback.ok,
      fallback.reason,
    );
    if (hit) return hit;
  }

  if (allow('edge-tts-python') || requested === 'edge-tts') {
    for (const pyBin of [opts.pythonBin, env.PYTHON_BIN, 'python3', 'python'].filter(Boolean)) {
      const res = probeCommandAvailable(pyBin, ['-c', 'import edge_tts']);
      const hit = tryRecord(
        { engine: 'edge-tts-python', bin: pyBin, mode: 'local_python', outputExt: 'mp3', defaultVoice: DEFAULT_EDGE_TTS_VOICE },
        res.ok,
        res.reason,
      );
      if (hit) return hit;
      if (res.reason !== 'ENOENT') break;
    }
  }

  if (allow('piper')) {
    const bin = String(opts.piperBin || env.PIPER_BIN || 'piper').trim();
    const modelPath = String(opts.piperModel || env.PIPER_MODEL || '').trim();
    if (!modelPath || !fs.existsSync(modelPath)) {
      probed.push({ engine: 'piper', bin, available: false, reason: 'PIPER_MODEL_MISSING' });
    } else {
      const res = probeCommandAvailable(bin, ['--help']);
      const hit = tryRecord(
        { engine: 'piper', bin, modelPath, mode: 'local_cli', outputExt: 'wav', defaultVoice: '' },
        res.ok,
        res.reason,
      );
      if (hit) return hit;
    }
  }

  if (allow('espeak-ng')) {
    const bin = String(opts.espeakNgBin || env.ESPEAK_NG_BIN || 'espeak-ng').trim();
    const res = probeCommandAvailable(bin, ['--version']);
    const hit = tryRecord(
      { engine: 'espeak-ng', bin, mode: 'local_cli', outputExt: 'wav', defaultVoice: '' },
      res.ok,
      res.reason,
    );
    if (hit) return hit;
  }

  if (allow('espeak')) {
    const bin = String(opts.espeakBin || env.ESPEAK_BIN || 'espeak').trim();
    const res = probeCommandAvailable(bin, ['--version']);
    const hit = tryRecord(
      { engine: 'espeak', bin, mode: 'local_cli', outputExt: 'wav', defaultVoice: '' },
      res.ok,
      res.reason,
    );
    if (hit) return hit;
  }

  if (allow('say')) {
    const bin = String(opts.sayBin || 'say').trim();
    const res = process.platform === 'darwin'
      ? probeCommandAvailable(bin, ['-v', '?'])
      : { ok: false, reason: 'NOT_DARWIN' };
    const hit = tryRecord(
      { engine: 'say', bin, mode: 'local_cli', outputExt: 'wav', defaultVoice: '' },
      res.ok,
      res.reason,
    );
    if (hit) return hit;
  }

  if (allow('openai-tts')) {
    const apiUrl = String(opts.apiUrl || env.TTS_API_URL || '').trim();
    const openaiKey = String(opts.apiKey || env.OPENAI_API_KEY || '').trim();
    const openaiBase = String(opts.baseUrl || env.OPENAI_BASE_URL || 'https://api.openai.com/v1').trim().replace(/\/+$/, '');
    if (apiUrl) {
      return {
        available: true,
        requestedEngine: requested,
        engine: 'openai-tts',
        bin: null,
        mode: 'http_api',
        endpoint: apiUrl,
        apiKey: openaiKey,
        model: String(opts.model || env.TTS_MODEL || 'tts-1').trim(),
        outputExt: 'mp3',
        defaultVoice: 'alloy',
        probed: [...probed, { engine: 'openai-tts', endpoint: apiUrl, available: true, reason: 'configured' }],
      };
    }
    if (openaiKey && opts.allowRemote !== false) {
      const endpoint = `${openaiBase}/audio/speech`;
      return {
        available: true,
        requestedEngine: requested,
        engine: 'openai-tts',
        bin: null,
        mode: 'http_api',
        endpoint,
        apiKey: openaiKey,
        model: String(opts.model || env.TTS_MODEL || 'tts-1').trim(),
        outputExt: 'mp3',
        defaultVoice: 'alloy',
        probed: [...probed, { engine: 'openai-tts', endpoint, available: true, reason: 'configured' }],
      };
    }
    probed.push({ engine: 'openai-tts', endpoint: null, available: false, reason: 'NOT_CONFIGURED' });
  }

  return {
    available: false,
    code: 'TTS_ENGINE_UNAVAILABLE',
    error: 'TTS_ENGINE_UNAVAILABLE',
    requestedEngine: requested,
    probed,
    message: `未检测到可用 TTS 引擎（requested=${requested}，已探测: ${probed.map((p) => `${p.engine}:${p.reason}`).join(', ') || 'none'}）`,
  };
}

function buildCliArgsForEngine(detected, { text, voiceId, rate, pitch, outFile }) {
  if (detected.engine === 'edge-tts' || detected.engine === 'edge-tts-python') {
    const args = detected.engine === 'edge-tts-python' ? ['-m', 'edge_tts'] : [];
    args.push('--voice', voiceId || detected.defaultVoice || DEFAULT_EDGE_TTS_VOICE);
    args.push('--text', text);
    args.push('--write-media', outFile);
    if (rate) args.push(`--rate=${rate}`);
    if (pitch) args.push(`--pitch=${pitch}`);
    return args;
  }
  if (detected.engine === 'espeak-ng' || detected.engine === 'espeak') {
    const args = ['-w', outFile];
    if (voiceId) args.push('-v', voiceId);
    args.push('--', text);
    return args;
  }
  if (detected.engine === 'say') {
    const args = ['-o', outFile, '--data-format=LEI16@22050'];
    if (voiceId) args.push('-v', voiceId);
    args.push('--', text);
    return args;
  }
  return null;
}

/**
 * Executes a real TTS engine, writes audio atomically under
 * `<dataDir>/voice-references/<projectId>/<uuid>.<ext>`, and backfills duration via ffprobe.
 * Fails explicitly with `TTS_ENGINE_UNAVAILABLE` when no real engine exists — never mocks success.
 */
export async function synthesizeVoiceTts(dataDir, projectId, input = {}, opts = {}) {
  const projCheck = assertSafeSegment(projectId || 'default', 'projectId');
  if (!projCheck.ok) {
    return { ok: false, status: 400, code: 'INVALID_PROJECT_ID', error: 'INVALID_PROJECT_ID', message: projCheck.error };
  }
  const pid = projCheck.value;

  const text = String(input.text ?? input.dialogue ?? '').trim();
  if (!text) {
    return { ok: false, status: 400, code: 'TTS_TEXT_EMPTY', error: 'TTS_TEXT_EMPTY', message: 'TTS 合成文本为空' };
  }

  const rawVoiceId = String(input.ttsVoiceId ?? input.voiceId ?? '').trim();
  if (rawVoiceId && (rawVoiceId.startsWith('-') || !SAFE_VOICE_ID_RE.test(rawVoiceId))) {
    return { ok: false, status: 422, code: 'VOICE_TTS_ID_INVALID', error: 'VOICE_TTS_ID_INVALID', message: `无效音色 ID：${rawVoiceId}` };
  }

  const rate = String(input.rate ?? '').trim();
  if (rate && !SAFE_RATE_RE.test(rate)) {
    return { ok: false, status: 400, code: 'TTS_PARAM_INVALID', error: 'TTS_PARAM_INVALID', message: `rate 参数格式非法（示例 +10% / -5%）：${rate}` };
  }
  const pitch = String(input.pitch ?? '').trim();
  if (pitch && !SAFE_PITCH_RE.test(pitch)) {
    return { ok: false, status: 400, code: 'TTS_PARAM_INVALID', error: 'TTS_PARAM_INVALID', message: `pitch 参数格式非法（示例 +2Hz / -4Hz）：${pitch}` };
  }

  // Validate any attached reference audio / ttsVoiceIds before running synthesis
  const voiceCheck = validateVoiceDispatchInputs(input, {
    dataDir,
    projectId: pid,
    ffprobeBin: opts.ffprobeBin,
    requireProbedAudio: opts.requireProbedAudio === true,
  });
  if (!voiceCheck.ok) return voiceCheck;

  const requestedEngine = opts.engine !== undefined ? String(opts.engine || '').trim().toLowerCase() : '';
  if (requestedEngine && !ALLOWED_TTS_ENGINES.has(requestedEngine)) {
    return {
      ok: false,
      status: 400,
      code: 'TTS_ENGINE_INVALID',
      error: 'TTS_ENGINE_INVALID',
      message: `不支持的 TTS 引擎：${requestedEngine}`,
    };
  }

  const detected = detectTtsEngine(opts.env || process.env, opts);
  if (!detected.available) {
    return {
      ok: false,
      status: 503,
      code: 'TTS_ENGINE_UNAVAILABLE',
      error: 'TTS_ENGINE_UNAVAILABLE',
      engine: null,
      probed: detected.probed,
      message: detected.message,
    };
  }

  const ext = detected.outputExt || 'mp3';
  const stored = `${crypto.randomUUID()}.${ext}`;
  const dir = voiceRefDir(dataDir, pid);
  const targetPath = path.resolve(dir, stored);
  const tmpPath = path.resolve(dir, `${stored}.${process.pid}.${Date.now()}.tmp`);
  const symCheck = checkSymlinkEscape(targetPath, dir);
  if (!symCheck.ok) {
    return { ok: false, status: 403, code: 'PATH_TRAVERSAL_BLOCKED', error: 'PATH_TRAVERSAL_BLOCKED', message: symCheck.error };
  }

  const effectiveVoiceId = rawVoiceId || detected.defaultVoice || '';
  const timeoutMs = Number.isFinite(Number(opts.timeoutMs)) && Number(opts.timeoutMs) > 0
    ? Math.max(1000, Math.min(180000, Math.round(Number(opts.timeoutMs))))
    : DEFAULT_TTS_TIMEOUT_MS;

  try {
    if (detected.mode === 'http_api') {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const headers = { 'Content-Type': 'application/json' };
        if (detected.apiKey) headers.Authorization = `Bearer ${detected.apiKey}`;
        const speedNum = Number(input.speed);
        const res = await fetch(detected.endpoint, {
          method: 'POST',
          headers,
          signal: controller.signal,
          body: JSON.stringify({
            model: detected.model || 'tts-1',
            input: text,
            voice: effectiveVoiceId || 'alloy',
            response_format: ext,
            speed: Number.isFinite(speedNum) && speedNum > 0 ? speedNum : 1.0,
          }),
        });
        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          return {
            ok: false,
            status: res.status >= 400 && res.status < 600 ? res.status : 502,
            code: 'TTS_SYNTHESIS_FAILED',
            error: 'TTS_SYNTHESIS_FAILED',
            engine: detected.engine,
            message: `TTS HTTP ${res.status}: ${errText.slice(0, 300)}`,
          };
        }
        const buf = Buffer.from(await res.arrayBuffer());
        if (!buf.length) {
          return { ok: false, status: 502, code: 'TTS_OUTPUT_EMPTY', error: 'TTS_OUTPUT_EMPTY', engine: detected.engine, message: 'TTS 返回空音频' };
        }
        fs.writeFileSync(tmpPath, buf);
      } finally {
        clearTimeout(timer);
      }
    } else if (detected.engine === 'piper') {
      await new Promise((resolve, reject) => {
        const child = execFile(
          detected.bin,
          ['--model', detected.modelPath, '--output_file', tmpPath],
          { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, shell: false },
          (err) => (err ? reject(err) : resolve()),
        );
        child.stdin.end(text, 'utf8');
      });
    } else {
      const args = buildCliArgsForEngine(detected, {
        text,
        voiceId: effectiveVoiceId,
        rate,
        pitch,
        outFile: tmpPath,
      });
      await execFileAsync(detected.bin, args, {
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        shell: false,
      });
    }

    if (!fs.existsSync(tmpPath) || fs.statSync(tmpPath).size <= 0) {
      return { ok: false, status: 500, code: 'TTS_OUTPUT_EMPTY', error: 'TTS_OUTPUT_EMPTY', engine: detected.engine, message: 'TTS 引擎未产出有效音频文件' };
    }

    // Backfill real duration via ffprobe before promoting temp file
    const probe = await probeAudioDurationAsync(tmpPath, { ffprobeBin: opts.ffprobeBin });
    if (!probe.ok || !probe.hasAudio || probe.durationSec === null) {
      return {
        ok: false,
        status: 500,
        code: probe.error || 'TTS_AUDIO_PROBE_FAILED',
        error: probe.error || 'TTS_AUDIO_PROBE_FAILED',
        engine: detected.engine,
        message: `ffprobe 无法读取合成音频时长（${probe.error || 'unknown'}）`,
      };
    }

    const details = probeAudioDetailsSync(tmpPath, { ffprobeBin: opts.ffprobeBin });
    const bytes = fs.statSync(tmpPath).size;
    const sha256 = crypto.createHash('sha256').update(fs.readFileSync(tmpPath)).digest('hex');
    fs.renameSync(tmpPath, targetPath);

    const voiceAudioUrl = `/api/voice-pipeline/reference-audio/${encodeURIComponent(pid)}/${stored}`;
    if (input.persist && input.shotId) {
      const state = loadVoicePipelineState(dataDir, pid);
      const shotId = String(input.shotId).trim();
      const updated = state.shots.some((s) => s.shotId === shotId);
      const nextShots = updated
        ? state.shots.map((s) => (
            s.shotId === shotId
              ? { ...s, voiceAudioUrl, voiceDurationSec: probe.durationSec, voiceStatus: 'ready', voiceTakeId: stored }
              : s
          ))
        : [...state.shots, { shotId, dialogue: text, voiceAudioUrl, voiceDurationSec: probe.durationSec, voiceStatus: 'ready', voiceTakeId: stored }];
      saveVoicePipelineState(dataDir, pid, { characters: state.characters, shots: nextShots });
    }

    return {
      ok: true,
      status: 201,
      engine: detected.engine,
      voiceId: effectiveVoiceId,
      audioPath: targetPath,
      voiceAudioUrl,
      voice_audio_url: voiceAudioUrl,
      filename: stored,
      format: ext,
      bytes,
      durationSec: details.ok && details.durationSec ? details.durationSec : probe.durationSec,
      voiceDurationSec: details.ok && details.durationSec ? details.durationSec : probe.durationSec,
      sampleRate: details.ok ? details.sampleRate : null,
      channels: details.ok ? details.channels : null,
      codec: details.ok ? details.codec : null,
      durationSource: 'ffprobe',
      sha256,
      referenceAudioUrls: voiceCheck.referenceAudioUrls,
      ttsVoiceIds: voiceCheck.ttsVoiceIds,
    };
  } catch (err) {
    return {
      ok: false,
      status: err && err.killed ? 504 : 500,
      code: err && err.killed ? 'TTS_TIMEOUT' : 'TTS_SYNTHESIS_FAILED',
      error: err && err.killed ? 'TTS_TIMEOUT' : 'TTS_SYNTHESIS_FAILED',
      engine: detected.engine,
      message: err && err.message ? err.message : String(err),
    };
  } finally {
    if (fs.existsSync(tmpPath)) {
      try { fs.unlinkSync(tmpPath); } catch { /* best-effort cleanup */ }
    }
  }
}

/**
 * Backfills `voiceDurationSec` for shots using real `ffprobe` measurements.
 */
export async function backfillVoiceAudioDurations(dataDir, projectId = 'default', opts = {}) {
  const pid = sanitizeProjectId(projectId);
  const state = loadVoicePipelineState(dataDir, pid);
  const inputShots = Array.isArray(opts.shots) ? opts.shots : state.shots;
  const updated = [];
  const skipped = [];
  const nextShots = [];

  for (const shot of inputShots) {
    const url = String(shot.voiceAudioUrl || '').trim();
    if (!url) {
      skipped.push({ shotId: shot.shotId, reason: 'NO_AUDIO_URL' });
      nextShots.push(shot);
      continue;
    }
    if (opts.onlyMissing && Number.isFinite(Number(shot.voiceDurationSec)) && Number(shot.voiceDurationSec) > 0) {
      skipped.push({ shotId: shot.shotId, reason: 'ALREADY_HAS_DURATION' });
      nextShots.push(shot);
      continue;
    }
    let resolvedPath = null;
    const routeMatch = VOICE_REF_ROUTE_RE.exec(url);
    if (routeMatch) {
      const refProj = safeDecodeSegment(routeMatch[1]);
      const storedName = safeDecodeSegment(routeMatch[2]);
      const file = refProj && storedName ? resolveVoiceReferenceFile(dataDir, refProj, storedName) : null;
      if (file) resolvedPath = file.path;
    } else if (!/^https?:\/\//i.test(url) && !/^data:/i.test(url) && !path.isAbsolute(url)) {
      const safeMedia = resolveSafeMediaRealpath(dataDir, pid, url.replace(/^media[\\/]/i, ''));
      if (safeMedia.ok && fs.existsSync(safeMedia.path)) resolvedPath = safeMedia.path;
    }
    if (!resolvedPath) {
      skipped.push({ shotId: shot.shotId, url, reason: 'FILE_NOT_RESOLVED' });
      nextShots.push(shot);
      continue;
    }
    const probe = await probeAudioDurationAsync(resolvedPath, { ffprobeBin: opts.ffprobeBin });
    if (!probe.ok || !probe.hasAudio || probe.durationSec === null) {
      skipped.push({ shotId: shot.shotId, url, reason: probe.error || 'PROBE_FAILED' });
      nextShots.push(shot);
      continue;
    }
    updated.push({ shotId: shot.shotId, url, previousDurationSec: shot.voiceDurationSec ?? null, durationSec: probe.durationSec });
    nextShots.push({ ...shot, voiceDurationSec: probe.durationSec });
  }

  let qc = state.qc;
  if (opts.persist !== false && updated.length > 0) {
    const saved = saveVoicePipelineState(dataDir, pid, { characters: state.characters, shots: nextShots });
    qc = saved.qc;
  }

  return { ok: true, projectId: pid, updated, skipped, shots: nextShots, qc };
}
