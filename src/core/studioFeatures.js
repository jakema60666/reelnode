import path from 'node:path';

export const MAX_OMNI_REF_IMAGES = 5;

export const DEFAULT_MODEL_PRICING_USD = Object.freeze({
  'gemini-omni-flow': 0.4,
  'veo-2.0-generate-001': 0.35,
  'veo-3.0-generate-001': 0.5,
  'gemini-2.5-flash-image': 0.04,
  'imagen-3.0-generate-002': 0.04,
  'gemini-2.5-flash-preview-tts': 0.01,
  'flow-veo-web': 0,
  'omni-flow-web': 0,
  'nano-banana-3-web': 0,
});

const CAMERA_CONFLICTS = [
  {
    motionRe: /aerial|drone|bird.?s.?eye|high.?altitude/i,
    shotRe: /^(ecu|extreme.?close.?up)$/i,
    message: 'Aerial/drone motion conflicts with ECU framing; widen shot size or switch to subtle push/pan.',
  },
  {
    motionRe: /whip.?pan|crash.?zoom/i,
    shotRe: /^(ecu|extreme.?close.?up)$/i,
    message: 'Rapid whip-pan/crash-zoom at ECU risks severe motion blur and subject loss.',
  },
];

export function detectCameraShotConflict(motion = '', shotSize = '') {
  const m = String(motion || '').trim();
  const s = String(shotSize || '').trim();
  if (!m || !s) return null;
  for (const rule of CAMERA_CONFLICTS) {
    if (rule.motionRe.test(m) && rule.shotRe.test(s)) {
      return { code: 'CAMERA_SHOT_CONFLICT', motion: m, shotSize: s, message: rule.message };
    }
  }
  return null;
}

export function appendTake(data = {}, take) {
  const existing = Array.isArray(data?.takes) ? [...data.takes] : [];
  if (!take || typeof take !== 'object' || !take.id) {
    return { ...data, takes: existing, activeTakeId: data?.activeTakeId ?? null };
  }
  const alreadyIdx = existing.findIndex((t) => t && t.id === take.id);
  if (alreadyIdx === -1) {
    existing.push({ ...take });
  }
  return {
    ...data,
    takes: existing,
    activeTakeId: take.id,
  };
}

export function stepTake(data = {}, delta = 1) {
  const takes = Array.isArray(data?.takes) ? data.takes : [];
  if (takes.length === 0) return { ...data, takes, activeTakeId: null };
  const step = Number.isFinite(Number(delta)) ? Math.trunc(Number(delta)) : 1;
  const currentIdx = Math.max(0, takes.findIndex((t) => t && t.id === data?.activeTakeId));
  const nextIdx = ((currentIdx + step) % takes.length + takes.length) % takes.length;
  return {
    ...data,
    takes,
    activeTakeId: takes[nextIdx].id,
  };
}

export function estimateBatchCost(nodes = [], pricingTable = DEFAULT_MODEL_PRICING_USD, budgetUsd = null) {
  const table = pricingTable && typeof pricingTable === 'object' ? pricingTable : DEFAULT_MODEL_PRICING_USD;
  const items = [];
  let rawTotal = 0;

  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (!node || typeof node !== 'object') continue;
    const type = String(node.type || '').toLowerCase();
    const model = String(node.data?.model || node.model || '').trim();
    const durationRaw = Number(node.data?.duration ?? node.data?.durationSec ?? 0);
    const duration = Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : 5;
    const unitRate = Number(table[model] ?? 0);

    let costUsd = 0;
    if (type === 'video') {
      costUsd = unitRate * duration;
    } else if (type === 'image' || type === 'audio' || type === 'tts') {
      costUsd = unitRate;
    }
    rawTotal += costUsd;
    if (costUsd > 0 || model) {
      items.push({ id: node.id || null, type, model, costUsd: Math.round(costUsd * 10000) / 10000 });
    }
  }

  const totalUsd = Math.round(rawTotal * 100) / 100;
  const budget = budgetUsd === null || budgetUsd === undefined ? null : Number(budgetUsd);
  const overBudget = budget !== null && Number.isFinite(budget) ? totalUsd > budget : false;

  return {
    ok: true,
    totalUsd,
    budgetUsd: budget !== null && Number.isFinite(budget) ? budget : null,
    overBudget,
    items,
  };
}

export function compileConsistentPrompt(rawPrompt = '', registry = [], camera = null) {
  const prompt = String(rawPrompt || '').trim();
  const entries = Array.isArray(registry) ? registry : [];
  const byTag = new Map();
  for (const entry of entries) {
    const cleanTag = String(entry?.tag || '').replace(/^@/, '').trim();
    if (cleanTag) byTag.set(cleanTag, entry);
  }

  const tagRe = /@([\p{L}\p{N}_-]+)/gu;
  const seen = new Set();
  const resolvedRefs = [];
  const missingRefs = [];
  const descriptors = [];

  for (const match of prompt.matchAll(tagRe)) {
    const tag = match[1];
    if (seen.has(tag)) continue;
    seen.add(tag);
    const entry = byTag.get(tag);
    if (!entry) {
      missingRefs.push(tag);
    } else {
      resolvedRefs.push({ tag, hasRefImage: Boolean(entry.hasRefImage) });
      if (entry.descriptor) descriptors.push(`${tag}: ${String(entry.descriptor).trim()}`);
    }
  }

  const parts = [prompt];
  if (descriptors.length > 0) {
    parts.push(`Consistency: ${descriptors.join('; ')}`);
  }
  if (camera && typeof camera === 'object') {
    const camParts = [camera.body, camera.lens, camera.focalLength, camera.aperture]
      .map((v) => String(v || '').trim())
      .filter(Boolean);
    if (camParts.length > 0) {
      parts.push(`Camera: ${camParts.join(', ')}`);
    }
  }

  return {
    compiledPrompt: parts.filter(Boolean).join('. '),
    resolvedRefs,
    missingRefs,
  };
}

export function computeGridSlices(imgWidth, imgHeight, cols = 3, gutter = 0, rowsArg = null) {
  const w = Number(imgWidth);
  const h = Number(imgHeight);
  const c = Math.max(1, Math.trunc(Number(cols) || 1));
  const r = Math.max(1, Math.trunc(Number(rowsArg ?? cols) || 1));
  const g = Math.max(0, Number(gutter) || 0);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return [];

  const cellW = Math.floor((w - (c - 1) * g) / c);
  const cellH = Math.floor((h - (r - 1) * g) / r);
  if (cellW <= 0 || cellH <= 0) return [];

  const cells = [];
  for (let row = 0; row < r; row += 1) {
    for (let col = 0; col < c; col += 1) {
      cells.push({
        index: row * c + col,
        row,
        col,
        sx: Math.round(col * (cellW + g)),
        sy: Math.round(row * (cellH + g)),
        sw: cellW,
        sh: cellH,
      });
    }
  }
  return cells;
}

export function validateOmniRefSlots(existingRefs = [], newRef = null) {
  const base = Array.isArray(existingRefs) ? existingRefs.filter((r) => r !== null && r !== undefined && String(r).trim() !== '') : [];
  const hasNew = newRef !== null && newRef !== undefined && String(newRef).trim() !== '';
  const combined = hasNew ? [...base, newRef] : [...base];

  if (combined.length > MAX_OMNI_REF_IMAGES) {
    return {
      ok: false,
      error: `OMNI_REF_LIMIT_EXCEEDED: maximum ${MAX_OMNI_REF_IMAGES} reference images allowed`,
      max: MAX_OMNI_REF_IMAGES,
      count: combined.length,
      refs: base.slice(0, MAX_OMNI_REF_IMAGES),
    };
  }
  return {
    ok: true,
    max: MAX_OMNI_REF_IMAGES,
    count: combined.length,
    refs: combined,
  };
}

export function splitTtsTextCjk(text = '', maxChars = 120) {
  const raw = String(text || '').trim();
  const limit = Math.max(1, Math.trunc(Number(maxChars) || 120));
  const stripped = raw.replace(/[\s\p{P}\p{S}]+/gu, '');
  if (!stripped) {
    return { ok: false, error: 'TTS_TEXT_EMPTY_OR_PUNCTUATION_ONLY', chunks: [] };
  }

  const segments = raw.match(/[^。！？；.!?;]+[。！？；.!?;]*/gu) || [raw];
  const chunks = [];
  let current = '';

  for (const seg of segments) {
    const piece = seg.trim();
    if (!piece) continue;
    if (piece.length > limit) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      for (let i = 0; i < piece.length; i += limit) {
        chunks.push(piece.slice(i, i + limit));
      }
    } else if (!current) {
      current = piece;
    } else if (current.length + piece.length <= limit) {
      current += piece;
    } else {
      chunks.push(current);
      current = piece;
    }
  }
  if (current) chunks.push(current);

  return { ok: true, chunks };
}

export function buildWavFromPcmDynamic(pcmInput, mimeType = 'audio/L16;rate=24000;channels=1') {
  if (!pcmInput) return { ok: false, error: 'PCM_EMPTY' };
  const pcm = pcmInput instanceof Uint8Array
    ? pcmInput
    : (Buffer.isBuffer(pcmInput) ? new Uint8Array(pcmInput) : new Uint8Array(pcmInput));

  if (pcm.byteLength === 0 || pcm.byteLength % 2 !== 0) {
    return { ok: false, error: 'PCM_INVALID_BYTE_LENGTH', byteLength: pcm.byteLength };
  }

  const mime = String(mimeType || '');
  const rateMatch = /rate\s*=\s*(\d+)/i.exec(mime);
  const chanMatch = /channels\s*=\s*(\d+)/i.exec(mime);
  const sampleRate = rateMatch ? Math.max(8000, Math.min(192000, Number(rateMatch[1]))) : 24000;
  const numChannels = chanMatch ? Math.max(1, Math.min(8, Number(chanMatch[1]))) : 1;
  const bitsPerSample = 16;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;

  const wav = new Uint8Array(44 + pcm.byteLength);
  const view = new DataView(wav.buffer);

  const writeStr = (offset, s) => {
    for (let i = 0; i < s.length; i += 1) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + pcm.byteLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, 'data');
  view.setUint32(40, pcm.byteLength, true);
  wav.set(pcm, 44);

  return { ok: true, wav, sampleRate, numChannels, bitsPerSample };
}

export function splitClipAtPlayhead(clip, playheadOffset, newClipId) {
  if (!clip || typeof clip !== 'object') return { ok: false, error: 'INVALID_CLIP' };
  const duration = Number(clip.duration ?? clip.durationSec ?? 0);
  const sourceIn = Number(clip.sourceIn ?? clip.startSec ?? 0);
  const offset = Number(playheadOffset);
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(offset) || offset <= 0 || offset >= duration) {
    return { ok: false, error: 'PLAYHEAD_OUT_OF_RANGE' };
  }
  const round = (n) => Math.round(n * 1000) / 1000;
  const leftDur = round(offset);
  const rightDur = round(duration - offset);
  const rightIn = round(sourceIn + offset);
  return {
    ok: true,
    left: { ...clip, sourceIn: round(sourceIn), duration: leftDur },
    right: { ...clip, id: newClipId || `${clip.id || 'clip'}_split`, sourceIn: rightIn, duration: rightDur },
  };
}

function formatSrtTime(secInput) {
  const sec = Math.max(0, Number(secInput) || 0);
  const totalMs = Math.round(sec * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
}

function parseSrtTime(str) {
  const m = /^\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})\s*$/.exec(String(str || ''));
  if (!m) return NaN;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
}

export function exportSubtitlesToSrt(cues = []) {
  if (!Array.isArray(cues) || cues.length === 0) return '';
  return cues
    .map((cue, idx) => {
      const start = formatSrtTime(cue?.start ?? cue?.startSec ?? 0);
      const end = formatSrtTime(cue?.end ?? cue?.endSec ?? 0);
      const text = String(cue?.text || '').trim();
      return `${idx + 1}\n${start} --> ${end}\n${text}`;
    })
    .join('\n\n') + '\n';
}

export function parseSrt(raw = '') {
  try {
    const str = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
    if (!str) return [];
    const blocks = str.split(/\n{2,}/);
    const out = [];
    for (const block of blocks) {
      const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
      if (lines.length < 2) continue;
      let timeLineIdx = 0;
      if (/^\d+$/.test(lines[0])) timeLineIdx = 1;
      const timeLine = lines[timeLineIdx];
      if (!timeLine || !timeLine.includes('-->')) continue;
      const [sRaw, eRaw] = timeLine.split('-->');
      const start = parseSrtTime(sRaw);
      const end = parseSrtTime(eRaw);
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
      const text = lines.slice(timeLineIdx + 1).join('\n').trim();
      out.push({ index: out.length + 1, start, end, text });
    }
    return out;
  } catch {
    return [];
  }
}

export function buildFfmpegFilterComplexArgs(clips = [], width = 1920, height = 1080, fps = 24) {
  const list = Array.isArray(clips) ? clips.filter((c) => c && c.filePath) : [];
  if (list.length === 0) {
    return { ok: false, error: 'NO_CLIPS', args: [] };
  }
  const w = Math.max(2, Math.round(Number(width) || 1920));
  const h = Math.max(2, Math.round(Number(height) || 1080));
  const r = Math.max(1, Math.round(Number(fps) || 24));

  const args = ['-y'];
  const filterParts = [];
  const concatInputs = [];

  for (let i = 0; i < list.length; i += 1) {
    const c = list[i];
    const sourceIn = Number(c.sourceIn ?? c.startSec ?? 0);
    const duration = Number(c.duration ?? c.durationSec ?? 0);
    if (Number.isFinite(sourceIn) && sourceIn > 0) args.push('-ss', String(sourceIn));
    if (Number.isFinite(duration) && duration > 0) args.push('-t', String(duration));
    args.push('-i', String(c.filePath));
    filterParts.push(
      `[${i}:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,fps=${r},format=yuv420p[v${i}]`
    );
    concatInputs.push(`[v${i}]`);
  }

  filterParts.push(`${concatInputs.join('')}concat=n=${list.length}:v=1:a=0[outv]`);
  const filterComplex = filterParts.join(';');
  args.push('-filter_complex', filterComplex, '-map', '[outv]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p');

  return { ok: true, args, filterComplex, clipCount: list.length };
}

export function isSafeRelativeMediaPath(rawPath) {
  if (typeof rawPath !== 'string') return false;
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('\\')) return false;
  if (trimmed.startsWith('/') || /^[a-zA-Z]:/.test(trimmed) || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return false;
  }
  const normalized = path.posix.normalize(trimmed);
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../') || path.posix.isAbsolute(normalized)) {
    return false;
  }
  if (trimmed.split('/').includes('..')) return false;
  return true;
}
