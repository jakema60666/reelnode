/**
 * Pure normalization and subtitle planning for static-image fallback renders.
 * Used when video generation fails and shots must be assembled from still
 * images plus optional TTS audio tracks.
 */
import { formatSrtTimestamp, round3 } from './timelineEditor.js';

export const FALLBACK_PLAN_SCHEMA_VERSION = '1.0.0';
export const DEFAULT_CHARS_PER_SEC = 4;
export const MIN_FALLBACK_SHOT_DURATION_SEC = 2;

const IMAGE_DATA_URI_RE = /^data:image\/([a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/;
const STRIP_NON_SPOKEN_RE = /[\s\p{P}\p{S}]+/gu;

function hasControlChars(str) {
  return str.includes('\0') || /[\r\n]/.test(str);
}

function toPositiveNumber(value) {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
}

/**
 * Estimate speaking duration in seconds from dialogue text length.
 * Strips whitespace/punctuation and enforces a minimum duration floor.
 */
export function estimateDialogueDurationSec(
  text,
  charsPerSec = DEFAULT_CHARS_PER_SEC,
  minDurationSec = MIN_FALLBACK_SHOT_DURATION_SEC,
) {
  const rate = toPositiveNumber(charsPerSec) ?? DEFAULT_CHARS_PER_SEC;
  const floor = toPositiveNumber(minDurationSec) ?? MIN_FALLBACK_SHOT_DURATION_SEC;
  const cleaned = typeof text === 'string' ? text.replace(STRIP_NON_SPOKEN_RE, '') : '';
  const charCount = Array.from(cleaned).length;
  const estimated = charCount / rate;
  return round3(Math.max(floor, estimated));
}

function normalizeKenBurns(raw, index) {
  const defaultDirection = index % 2 === 0 ? 'in' : 'in';
  if (!raw || typeof raw !== 'object') {
    return { direction: defaultDirection, zoomAmount: 0.12 };
  }
  const dir = raw.direction === 'out' ? 'out' : 'in';
  const zoomRaw = Number(raw.zoomAmount);
  const zoomAmount = Number.isFinite(zoomRaw) && zoomRaw >= 0 && zoomRaw <= 0.5
    ? round3(zoomRaw)
    : 0.12;
  return { direction: dir, zoomAmount };
}

/**
 * Validate and normalize a fallback render input into a deterministic plan.
 *
 * Accepts `{ shots, charsPerSec?, minDurationSec? }` (or a shots array).
 * Each shot supports `{ imagePath | imageDataUri, durationSec?, dialogue?,
 * speaker?, ttsAudioPath?, subtitle?, shotId?, id?, kenBurns? }`.
 */
export function normalizeFallbackPlan(input) {
  const opts = Array.isArray(input)
    ? { shots: input }
    : (input && typeof input === 'object' ? input : {});
  const rawShots = Array.isArray(opts.shots) ? opts.shots : [];
  const charsPerSec = toPositiveNumber(opts.charsPerSec) ?? DEFAULT_CHARS_PER_SEC;
  const minDurationSec = toPositiveNumber(opts.minDurationSec) ?? MIN_FALLBACK_SHOT_DURATION_SEC;

  const errors = [];
  const shots = [];
  const subtitles = [];
  const ttsMissing = [];

  if (rawShots.length === 0) {
    errors.push({
      shotIndex: -1,
      shotNumber: null,
      shotId: null,
      code: 'NO_SHOTS',
      message: '至少需要一个镜头',
    });
    return {
      ok: false,
      schemaVersion: FALLBACK_PLAN_SCHEMA_VERSION,
      shots,
      subtitles,
      totalDurationSec: 0,
      ttsMissing,
      charsPerSec,
      minDurationSec,
      errors,
    };
  }

  let cursorSec = 0;

  for (let i = 0; i < rawShots.length; i += 1) {
    const raw = rawShots[i] && typeof rawShots[i] === 'object' ? rawShots[i] : {};
    const shotNumber = i + 1;
    const shotId = typeof raw.shotId === 'string' && raw.shotId.trim()
      ? raw.shotId.trim()
      : (typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `shot_${shotNumber}`);

    const imagePath = typeof raw.imagePath === 'string' ? raw.imagePath.trim() : '';
    const imageDataUri = typeof raw.imageDataUri === 'string' ? raw.imageDataUri.trim() : '';

    if (!imagePath && !imageDataUri) {
      errors.push({
        shotIndex: i,
        shotNumber,
        shotId,
        code: 'MISSING_IMAGE',
        message: `第 ${shotNumber} 镜缺少图片（需要 imagePath 或 imageDataUri）`,
      });
    } else {
      if (imagePath && hasControlChars(imagePath)) {
        errors.push({
          shotIndex: i,
          shotNumber,
          shotId,
          code: 'INVALID_IMAGE_PATH',
          message: `第 ${shotNumber} 镜 imagePath 含有非法字符`,
        });
      }
      if (!imagePath && imageDataUri && !IMAGE_DATA_URI_RE.test(imageDataUri)) {
        errors.push({
          shotIndex: i,
          shotNumber,
          shotId,
          code: 'INVALID_IMAGE_DATA_URI',
          message: `第 ${shotNumber} 镜 imageDataUri 格式无效（需为 data:image/...;base64,...）`,
        });
      }
    }

    const dialogue = typeof raw.dialogue === 'string' ? raw.dialogue.trim() : '';
    const speaker = typeof raw.speaker === 'string' ? raw.speaker.trim() : '';
    const subtitleRaw = typeof raw.subtitle === 'string' ? raw.subtitle.trim() : '';
    const subtitleText = subtitleRaw || dialogue;

    const ttsAudioPath = typeof raw.ttsAudioPath === 'string' ? raw.ttsAudioPath.trim() : '';
    if (ttsAudioPath && hasControlChars(ttsAudioPath)) {
      errors.push({
        shotIndex: i,
        shotNumber,
        shotId,
        code: 'INVALID_TTS_AUDIO_PATH',
        message: `第 ${shotNumber} 镜 ttsAudioPath 含有非法字符`,
      });
    }
    if (!ttsAudioPath) {
      ttsMissing.push(shotNumber);
    }

    let durationSec;
    let durationSource;
    const hasExplicitDuration = raw.durationSec !== undefined
      && raw.durationSec !== null
      && raw.durationSec !== '';
    if (hasExplicitDuration) {
      const parsed = Number(raw.durationSec);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        errors.push({
          shotIndex: i,
          shotNumber,
          shotId,
          code: 'INVALID_DURATION',
          message: `第 ${shotNumber} 镜 durationSec 必须为正数`,
        });
        durationSec = round3(minDurationSec);
        durationSource = 'fallback';
      } else {
        durationSec = round3(parsed);
        durationSource = 'explicit';
      }
    } else {
      durationSec = estimateDialogueDurationSec(dialogue || subtitleText, charsPerSec, minDurationSec);
      durationSource = 'derived';
    }

    const startSec = round3(cursorSec);
    const endSec = round3(cursorSec + durationSec);
    cursorSec = endSec;

    shots.push({
      index: i,
      shotNumber,
      shotId,
      imagePath: imagePath || null,
      imageDataUri: imageDataUri || null,
      durationSec,
      durationSource,
      startSec,
      endSec,
      dialogue,
      speaker,
      ttsAudioPath: ttsAudioPath || null,
      subtitle: subtitleText,
      kenBurns: normalizeKenBurns(raw.kenBurns, i),
    });

    if (subtitleText) {
      subtitles.push({
        index: subtitles.length + 1,
        shotNumber,
        shotId,
        startSec,
        endSec,
        text: subtitleText,
        speaker,
      });
    }
  }

  return {
    ok: errors.length === 0,
    schemaVersion: FALLBACK_PLAN_SCHEMA_VERSION,
    shots,
    subtitles,
    totalDurationSec: round3(cursorSec),
    ttsMissing,
    charsPerSec,
    minDurationSec,
    errors,
  };
}

/**
 * Serialize a normalized fallback plan's subtitle cues to SRT format.
 */
export function buildFallbackSrt(plan) {
  let cues = [];
  if (plan && Array.isArray(plan.subtitles)) {
    cues = plan.subtitles;
  } else if (plan && (Array.isArray(plan.shots) || Array.isArray(plan))) {
    cues = normalizeFallbackPlan(plan).subtitles;
  } else {
    return '';
  }

  const blocks = [];
  let seq = 1;
  for (const cue of cues) {
    if (!cue || typeof cue !== 'object') continue;
    const text = typeof cue.text === 'string'
      ? cue.text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
      : '';
    if (!text) continue;
    const startSec = Number(cue.startSec);
    const endSec = Number(cue.endSec);
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) continue;
    blocks.push(`${seq}\n${formatSrtTimestamp(startSec)} --> ${formatSrtTimestamp(endSec)}\n${text}`);
    seq += 1;
  }

  return blocks.length > 0 ? `${blocks.join('\n\n')}\n` : '';
}
