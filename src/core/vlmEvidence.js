/**
 * ReelNode - src/core/vlmEvidence.js
 * Pure, zero-dependency VLM / human-review evidence packager for tri-image
 * video diagnostics produced by `server/triImageDiagnostics.mjs`.
 *
 * Evidence only — never approves:
 * - Always emits `evidenceOnly: true`, `approved: false`, `autoApproved: false`,
 *   `requiresHumanReview: true`, and `decision: null`, ignoring any forged
 *   approval/passed fields in inputs.
 * - `verdict` is strictly limited to `'indeterminate'` or `'needs_human_review'`.
 * - Never mutates inputs and never throws on malformed or garbage inputs.
 */

export const VLM_EVIDENCE_VERDICTS = Object.freeze([
  'indeterminate',
  'needs_human_review',
]);

export const VLM_SPEECH_TYPES = Object.freeze([
  'voiceover',
  'on_screen_dialogue',
  'silent',
]);

export const VLM_IMAGE_KEYS = Object.freeze([
  'anchorGrid',
  'sequenceStrip',
  'roiZoomStrip',
]);

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

const IMAGE_KEY_ORDER = new Map(VLM_IMAGE_KEYS.map((key, idx) => [key, idx]));

const SPEECH_ALIAS_MAP = new Map([
  ['voiceover', 'voiceover'],
  ['vo', 'voiceover'],
  ['narration', 'voiceover'],
  ['旁白', 'voiceover'],
  ['画外音', 'voiceover'],
  ['on_screen_dialogue', 'on_screen_dialogue'],
  ['dialogue', 'on_screen_dialogue'],
  ['on_screen', 'on_screen_dialogue'],
  ['onscreen', 'on_screen_dialogue'],
  ['台词', 'on_screen_dialogue'],
  ['对白', 'on_screen_dialogue'],
  ['silent', 'silent'],
  ['none', 'silent'],
  ['mute', 'silent'],
  ['无声', 'silent'],
  ['静音', 'silent'],
]);

function round3(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const r = Math.round((n + Number.EPSILON) * 1000) / 1000;
  return r === 0 ? 0 : r;
}

function finiteOrNull(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function isStrictFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function cleanStr(value) {
  if (typeof value === 'string') return value.trim();
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value).trim();
  return '';
}

function strOrNull(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function idStrOrNull(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return String(value);
  return null;
}

function boolOrNull(value) {
  return typeof value === 'boolean' ? value : null;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cloneValue(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return null;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => cloneValue(item, seen));
  }
  const out = {};
  for (const key of Object.keys(value)) {
    out[key] = cloneValue(value[key], seen);
  }
  return out;
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) {
      deepFreeze(value[key]);
    }
    Object.freeze(value);
  }
  return value;
}

/* ------------------------------------------------------------------ */
/* Speech type normalization & anti-false-positive policy              */
/* ------------------------------------------------------------------ */

function pickRawSpeechType(opts) {
  const keys = ['speechType', 'voiceType', 'speech_type'];
  for (const key of keys) {
    const val = opts[key];
    if (val === undefined || val === null) continue;
    if (typeof val === 'string' && val.trim() === '') continue;
    return val;
  }
  return undefined;
}

function normalizeSpeechPolicy(opts) {
  const raw = pickRawSpeechType(opts);
  const key = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  const type = key && SPEECH_ALIAS_MAP.has(key) ? SPEECH_ALIAS_MAP.get(key) : null;

  if (type === 'voiceover') {
    return {
      type,
      locked: true,
      lipSyncApplicable: false,
      lipSyncCheck: 'not_applicable_voiceover',
      instruction: '本镜为旁白/画外音，发声者不在画面内说话，口型不动或与旁白不对口不构成缺陷，禁止以口型不匹配或嘴不动判定失败。',
      forbiddenJudgements: ['lip_sync_mismatch', 'mouth_not_moving'],
    };
  }
  if (type === 'silent') {
    return {
      type,
      locked: true,
      lipSyncApplicable: false,
      lipSyncCheck: 'not_applicable_silent',
      instruction: '本镜无台词无旁白，不得以缺少对白或口型问题判定失败。',
      forbiddenJudgements: ['missing_dialogue', 'lip_sync_mismatch'],
    };
  }
  if (type === 'on_screen_dialogue') {
    return {
      type,
      locked: true,
      lipSyncApplicable: true,
      lipSyncCheck: 'applicable',
      instruction: '本镜为画面内人物说话，需核对口型与台词大体同步。',
      forbiddenJudgements: [],
    };
  }
  return {
    type: null,
    locked: false,
    lipSyncApplicable: false,
    lipSyncCheck: 'unknown_speech_type',
    instruction: '发声类型未锁定，不得对口型/对白下结论，先补齐发声类型。',
    forbiddenJudgements: ['lip_sync_mismatch'],
  };
}

function isLipOrMouthIssueCode(code) {
  const upper = cleanStr(code).toUpperCase();
  return upper.startsWith('LIP_SYNC') || upper.startsWith('MOUTH_');
}

/* ------------------------------------------------------------------ */
/* Image manifest & temporal bucketing                                 */
/* ------------------------------------------------------------------ */

function normalizeImages(rawImages, missing) {
  const sourceImages = isPlainObject(rawImages) ? rawImages : null;
  const list = [];

  for (const key of VLM_IMAGE_KEYS) {
    const raw = sourceImages && isPlainObject(sourceImages[key]) ? sourceImages[key] : null;
    if (!raw) {
      missing.push(`images.${key}`);
      list.push({
        key,
        kind: null,
        path: null,
        relPath: null,
        mediaUrl: null,
        sha256: null,
        bytes: null,
        width: null,
        height: null,
        columns: null,
        rows: null,
        timestampsSec: [],
      });
      continue;
    }

    const sha256 = strOrNull(raw.sha256);
    if (!sha256 || !SHA256_HEX_RE.test(sha256)) {
      missing.push(`images.${key}.sha256`);
    }

    const rawTimestamps = raw.timestampsSec;
    const timestampsValid = Array.isArray(rawTimestamps)
      && rawTimestamps.length > 0
      && rawTimestamps.every(isStrictFiniteNumber);
    if (!timestampsValid) {
      missing.push(`images.${key}.timestampsSec`);
    }
    const timestampsSec = Array.isArray(rawTimestamps)
      ? rawTimestamps.filter(isStrictFiniteNumber)
      : [];

    list.push({
      key,
      kind: strOrNull(raw.kind),
      path: strOrNull(raw.path),
      relPath: strOrNull(raw.relPath),
      mediaUrl: strOrNull(raw.mediaUrl),
      sha256,
      bytes: finiteOrNull(raw.bytes),
      width: finiteOrNull(raw.width),
      height: finiteOrNull(raw.height),
      columns: finiteOrNull(raw.columns),
      rows: finiteOrNull(raw.rows),
      timestampsSec,
    });
  }

  return list;
}

function medianOrNull(sortedNumbers) {
  const n = sortedNumbers.length;
  if (n === 0) return null;
  const mid = Math.floor(n / 2);
  if (n % 2 === 1) return sortedNumbers[mid];
  return round3((sortedNumbers[mid - 1] + sortedNumbers[mid]) / 2);
}

function buildTemporalEvidence(images, sourceObj) {
  const rawDuration = sourceObj ? finiteOrNull(sourceObj.durationSec) : null;
  const durationSec = rawDuration !== null && rawDuration > 0 ? rawDuration : null;

  const collected = [];
  for (const img of images) {
    img.timestampsSec.forEach((timestampSec, cellIndex) => {
      if (!isStrictFiniteNumber(timestampSec)) return;
      collected.push({
        imageKey: img.key,
        cellIndex,
        timestampSec,
      });
    });
  }

  collected.sort((a, b) => (
    (a.timestampSec - b.timestampSec)
    || ((IMAGE_KEY_ORDER.get(a.imageKey) ?? 0) - (IMAGE_KEY_ORDER.get(b.imageKey) ?? 0))
    || (a.cellIndex - b.cellIndex)
  ));

  const emptyBucket = (label) => ({
    label,
    windowSec: null,
    frames: [],
    representativeTimestampSec: null,
  });

  if (collected.length === 0) {
    return {
      durationSec,
      before: emptyBucket('before'),
      during: emptyBucket('during'),
      after: emptyBucket('after'),
    };
  }

  const spanStart = durationSec !== null ? 0 : collected[0].timestampSec;
  const spanEnd = durationSec !== null ? durationSec : collected[collected.length - 1].timestampSec;
  const span = spanEnd - spanStart;
  const cut1 = spanStart + span / 3;
  const cut2 = spanStart + (span * 2) / 3;

  const beforeFrames = [];
  const duringFrames = [];
  const afterFrames = [];

  for (const frame of collected) {
    if (frame.timestampSec < cut1) {
      beforeFrames.push(frame);
    } else if (frame.timestampSec < cut2) {
      duringFrames.push(frame);
    } else {
      afterFrames.push(frame);
    }
  }

  const makeBucket = (label, start, end, frames) => ({
    label,
    windowSec: [round3(start), round3(end)],
    frames,
    representativeTimestampSec: medianOrNull(frames.map((f) => f.timestampSec)),
  });

  return {
    durationSec,
    before: makeBucket('before', spanStart, cut1, beforeFrames),
    during: makeBucket('during', cut1, cut2, duringFrames),
    after: makeBucket('after', cut2, spanEnd, afterFrames),
  };
}

/* ------------------------------------------------------------------ */
/* Metrics summary & normalized objective issues                       */
/* ------------------------------------------------------------------ */

function normalizeMetricsSummary(rawMetrics, missing) {
  if (!isPlainObject(rawMetrics)) {
    missing.push('metrics');
    return {
      sampleCount: null,
      freeze: { detected: null, frozenRatio: null, longestFrozenSec: null },
      brightnessJumps: { detected: null, jumpCount: null, maxLumaStep: null },
      colorDrift: { detected: null, driftRms: null },
    };
  }

  const sampleCount = finiteOrNull(rawMetrics.sampleCount);
  if (sampleCount === null || sampleCount <= 0) {
    missing.push('metrics.sampleCount');
  }

  const rawFreeze = isPlainObject(rawMetrics.freeze) ? rawMetrics.freeze : null;
  if (!rawFreeze) missing.push('metrics.freeze');

  const rawJumps = isPlainObject(rawMetrics.brightnessJumps) ? rawMetrics.brightnessJumps : null;
  if (!rawJumps) missing.push('metrics.brightnessJumps');

  const rawDrift = isPlainObject(rawMetrics.colorDrift) ? rawMetrics.colorDrift : null;
  if (!rawDrift) missing.push('metrics.colorDrift');

  return {
    sampleCount,
    freeze: {
      detected: rawFreeze ? boolOrNull(rawFreeze.detected) : null,
      frozenRatio: rawFreeze ? finiteOrNull(rawFreeze.frozenRatio) : null,
      longestFrozenSec: rawFreeze ? finiteOrNull(rawFreeze.longestFrozenSec) : null,
    },
    brightnessJumps: {
      detected: rawJumps ? boolOrNull(rawJumps.detected) : null,
      jumpCount: rawJumps ? finiteOrNull(rawJumps.jumpCount) : null,
      maxLumaStep: rawJumps ? finiteOrNull(rawJumps.maxLumaStep) : null,
    },
    colorDrift: {
      detected: rawDrift ? boolOrNull(rawDrift.detected) : null,
      driftRms: rawDrift ? finiteOrNull(rawDrift.driftRms) : null,
    },
  };
}

function normalizeIssueItem(raw) {
  if (!isPlainObject(raw)) return null;
  const code = strOrNull(raw.code);
  const message = cleanStr(raw.message);
  if (!code && !message) return null;
  const detail = raw.detail === undefined || raw.detail === null
    ? null
    : cloneValue(raw.detail);
  return {
    code: code || 'UNSPECIFIED_ISSUE',
    severity: strOrNull(raw.severity) || 'warning',
    message,
    detail,
    evidenceOnly: true,
    approved: false,
  };
}

function collectNormalizedIssues(diagIssues, metricIssues, metricsSummary) {
  const seen = new Set();
  const codesPresent = new Set();
  const merged = [];

  const pushUnique = (item) => {
    const key = `${item.code}\0${item.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    codesPresent.add(item.code);
    merged.push(item);
  };

  for (const list of [diagIssues, metricIssues]) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const norm = normalizeIssueItem(raw);
      if (norm) pushUnique(norm);
    }
  }

  // Synthesize missing objective issue entries when metric flags are true.
  if (metricsSummary.freeze.detected === true && !codesPresent.has('FREEZE_DETECTED')) {
    const ratio = metricsSummary.freeze.frozenRatio;
    const longest = metricsSummary.freeze.longestFrozenSec;
    pushUnique({
      code: 'FREEZE_DETECTED',
      severity: 'warning',
      message: `Frozen picture detected (frozenRatio=${ratio ?? 'unknown'}, longestFrozenSec=${longest ?? 'unknown'}s)`,
      detail: { frozenRatio: ratio, longestFrozenSec: longest },
      evidenceOnly: true,
      approved: false,
    });
  }

  if (metricsSummary.brightnessJumps.detected === true && !codesPresent.has('BRIGHTNESS_JUMP_DETECTED')) {
    const jumpCount = metricsSummary.brightnessJumps.jumpCount;
    const maxLumaStep = metricsSummary.brightnessJumps.maxLumaStep;
    pushUnique({
      code: 'BRIGHTNESS_JUMP_DETECTED',
      severity: 'warning',
      message: `Brightness jump detected (jumpCount=${jumpCount ?? 'unknown'}, maxLumaStep=${maxLumaStep ?? 'unknown'})`,
      detail: { jumpCount, maxLumaStep },
      evidenceOnly: true,
      approved: false,
    });
  }

  if (metricsSummary.colorDrift.detected === true && !codesPresent.has('COLOR_DRIFT_DETECTED')) {
    const driftRms = metricsSummary.colorDrift.driftRms;
    pushUnique({
      code: 'COLOR_DRIFT_DETECTED',
      severity: 'warning',
      message: `Color drift detected (driftRms=${driftRms ?? 'unknown'})`,
      detail: { driftRms },
      evidenceOnly: true,
      approved: false,
    });
  }

  return merged;
}

/* ------------------------------------------------------------------ */
/* Public builder                                                      */
/* ------------------------------------------------------------------ */

/**
 * Package `triImageDiagnostics` output into an evidence-only bundle for
 * VLM / human review. Pure, non-mutating, never throws, never approves.
 */
export function buildVlmEvidencePackage(diagnostics, opts = {}) {
  const safeOpts = isPlainObject(opts) ? opts : {};
  const missing = [];

  const diagIsObject = isPlainObject(diagnostics);
  const diagFailed = diagIsObject && diagnostics.ok === false;
  if (!diagIsObject || diagFailed) {
    missing.push('diagnostics');
  }
  const diagnosticsError = diagFailed ? strOrNull(diagnostics.error) : null;

  const images = normalizeImages(diagIsObject ? diagnostics.images : null, missing);
  const sourceObj = diagIsObject && isPlainObject(diagnostics.source) ? diagnostics.source : null;
  const temporalEvidence = buildTemporalEvidence(images, sourceObj);

  const rawMetrics = diagIsObject ? diagnostics.metrics : null;
  const metricsSummary = normalizeMetricsSummary(rawMetrics, missing);

  const speech = normalizeSpeechPolicy(safeOpts);
  if (speech.type === null) {
    missing.push('speechType');
  }

  const allIssues = collectNormalizedIssues(
    diagIsObject ? diagnostics.issues : null,
    isPlainObject(rawMetrics) ? rawMetrics.issues : null,
    metricsSummary,
  );

  const shouldSuppressLipMouth = speech.type === 'voiceover' || speech.type === 'silent';
  const objectiveIssues = [];
  const suppressedIssues = [];

  for (const issue of allIssues) {
    if (shouldSuppressLipMouth && isLipOrMouthIssueCode(issue.code)) {
      suppressedIssues.push({
        ...issue,
        suppressedReason: speech.type === 'voiceover'
          ? '发声类型为旁白/画外音（voiceover），口型/嘴部动作不构成缺陷，已抑制避免误杀。'
          : '发声类型为无声（silent），口型/嘴部动作不构成缺陷，已抑制避免误杀。',
      });
    } else {
      objectiveIssues.push(issue);
    }
  }

  const verdict = missing.length > 0 ? 'indeterminate' : 'needs_human_review';

  const vlmInstructions = [
    '本证据包仅作客观审片证据（evidenceOnly: true），不代表通过或批准任何镜头。',
    '输出结论只能是 indeterminate 或 needs_human_review，严禁给出 passed / approved 类通过或批准结论。',
    '请按 before / during / after 时间顺序，结合 anchorGrid、sequenceStrip、roiZoomStrip 三张诊断图核对人物身份、服装道具与场景连续性。',
    speech.instruction,
  ];
  if (missing.length > 0) {
    vlmInstructions.push(`证据包存在缺失项（${missing.join(', ')}），结论必须保持 indeterminate，补齐后再由人工复核。`);
  }
  if (suppressedIssues.length > 0) {
    vlmInstructions.push(`已按发声类型（${speech.type}）抑制 ${suppressedIssues.length} 条口型/嘴部问题，禁止将其作为失败依据。`);
  }

  const shot = {
    shotId: idStrOrNull(safeOpts.shotId),
    takeId: idStrOrNull(safeOpts.takeId),
  };

  return deepFreeze({
    kind: 'vlm_evidence_package',
    version: 1,
    evidenceOnly: true,
    approved: false,
    autoApproved: false,
    requiresHumanReview: true,
    decision: null,
    verdict,
    missing,
    diagnosticsError,
    shot,
    images,
    temporalEvidence,
    metricsSummary,
    objectiveIssues,
    suppressedIssues,
    speech,
    vlmInstructions,
  });
}
