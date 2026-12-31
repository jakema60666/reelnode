/**
 * ReelNode - src/core/segmentRules.js
 * Single Source of Truth (SSOT) for all 长集分镜 prompt engineering,
 * duration bounds, 3-second segment mapping, Chinese dialogue pacing,
 * and static/dynamic compliance rules.
 *
 * Shared by:
 *  - src/core/segmentPrompt.js
 *  - src/core/smartRoughCut.js
 *  - server/episodeSpec.mjs
 *  - server/minimaxH3Adapter.mjs
 *  - mvp-segment-prompt.js (synced browser constants verified by tests/r56)
 *
 * NOTE: Deliberately preserves current 3s segment / 4-12s shot / 8-15s block
 *       long contract (does NOT implement #6 Flow 8s chunking/merging).
 */

export const SEGMENT_SEC = 3;

// Flow video execution unit bounds (#6: single source of truth across planner, executor, export, and UI):
export const FLOW_CLIP_SEC = 8;
export const FLOW_CLIP_MIN_MERGE_SEC = 3;
// Deep-reference three-layer duration contract (segment/cut + long block):
// cut = in-segment edit point, segment = one generation task, block = storyboard paragraph.
export const CUT_DURATION_MIN_SEC = 2;
export const CUT_DURATION_MAX_SEC = 5;
export const CUT_DURATION_HARD_MIN_SEC = 1.5;
export const CUT_DURATION_HARD_MAX_SEC = 6;
export const SEGMENT_CAPS_SEC = Object.freeze({ flow: FLOW_CLIP_SEC, h3: 15, minimax_h3: 15, seedance: 15, long: 15 });
export function getSegmentCapSec(engine = 'flow') {
  const key = String(engine || 'flow').trim().toLowerCase().replace(/[\s-]/g, '_');
  return SEGMENT_CAPS_SEC[key] ?? FLOW_CLIP_SEC;
}
// Dialogue char caps per generation segment (aligned with emptyTailGuard:
// hard = floor((capSec - 1.5) * 4.5), recommended = floor((capSec - 2) * 4.0)).
export const FLOW_MAX_CHARS_HARD = Math.floor((FLOW_CLIP_SEC - 1.5) * 4.5); // 29 @ 8s
export const FLOW_MAX_CHARS_RECOMMENDED = Math.floor((FLOW_CLIP_SEC - 2.0) * 4.0); // 24 @ 8s
export function getSegmentCharCaps(engine = 'flow') {
  const capSec = getSegmentCapSec(engine);
  return {
    capSec,
    hard: Math.max(0, Math.floor((capSec - 1.5) * 4.5)),
    recommended: Math.max(0, Math.floor((capSec - 2.0) * 4.0)),
  };
}
export function classifyDurationLayer(durationSec, engine = 'flow') {
  const d = Number(durationSec);
  if (!Number.isFinite(d) || d <= 0) return { layer: 'invalid', ok: false, capSec: getSegmentCapSec(engine) };
  const capSec = getSegmentCapSec(engine);
  return { layer: d <= CUT_DURATION_HARD_MAX_SEC ? 'cut' : 'segment', ok: d <= capSec, capSec,
    cutAdvisory: d < CUT_DURATION_MIN_SEC || d > CUT_DURATION_MAX_SEC };
}

export const BLOCK_DURATION_MIN_SEC = 8;
export const BLOCK_DURATION_MAX_SEC = 15;
// Episode planning (field): single episode 60-180s, default 90s. A segment
// (block) plans 8-15s holding 2-4 sub-shots; the Flow 8s cap is only a
// dispatch constraint, never the planning value.
export const EPISODE_MIN_SEC = 60;
export const EPISODE_DEFAULT_SEC = 90;
export const EPISODE_MAX_SEC = 180;
export const SEGMENT_PLAN_MIN_SEC = BLOCK_DURATION_MIN_SEC;
export const SEGMENT_PLAN_MAX_SEC = BLOCK_DURATION_MAX_SEC;
export const SEGMENT_SUBSHOT_MIN = 2;
export const SEGMENT_SUBSHOT_MAX = 4;

// Dual script modes: field (default, 60-180s/default 90s episode) vs
// long (optional, one chapter = one long episode 300-390s).
// 长集口径 (长集分镜 storyboard-breaker SKILL): target =
// script chars / 500 chars-per-minute, segments ~= target / 12s ±20%,
// segment 8-15s holding 2-4 sub-shots of 2-6s each.
export const SCRIPT_MODES = Object.freeze(['field', 'long']);
export const SCRIPT_MODE_DEFAULT = 'field';
export const LONG_EPISODE_MIN_SEC = 300;
export const LONG_EPISODE_MAX_SEC = 390;
export const LONG_SCRIPT_CHARS_PER_MINUTE = 500;
export const LONG_SEGMENT_AVG_SEC = 12;
export const LONG_SEGMENT_COUNT_TOLERANCE = 0.20;
export const LONG_SUBSHOT_MIN_SEC = 2;
export const LONG_SUBSHOT_MAX_SEC = 6;

// Legacy persisted values from before the functional rename; read-only
// migration, new writes always use 'field' / 'long'.
const LEGACY_SCRIPT_MODES = Object.freeze({ laoli: 'field', huobao: 'long' });
export function normalizeScriptMode(value) {
  const mode = String(value ?? '').trim().toLowerCase();
  if (SCRIPT_MODES.includes(mode)) return mode;
  return LEGACY_SCRIPT_MODES[mode] || SCRIPT_MODE_DEFAULT;
}

/** Segment-level scriptMode wins over project-level; unknown -> field. */
export function resolveScriptMode(projectMode, segmentMode) {
  const segment = String(segmentMode ?? '').trim().toLowerCase();
  if (SCRIPT_MODES.includes(segment) || LEGACY_SCRIPT_MODES[segment]) return normalizeScriptMode(segment);
  return normalizeScriptMode(projectMode);
}

/**
 * Derive an episode target when targetSeconds is not declared:
 * dialogue chars / 4.5 chars-per-sec + 55% performance margin
 * (pauses, reactions, action beats) + 0.5s buffer per shot,
 * floored at EPISODE_MIN_SEC. ~240 effective chars / 12 shots -> ~84s.
 */
export function deriveTargetSeconds({ dialogueChars = 0, shotCount = 0, explicit = null, scriptMode = null, scriptChars = 0 } = {}) {
  const exp = Number(explicit);
  if (Number.isFinite(exp) && exp > 0) return { targetSeconds: exp, targetSource: 'explicit' };
  if (normalizeScriptMode(scriptMode) === 'long') {
    // long: 目标总时长 = 剧本字数 ÷ 500字/分钟, clamped to the
    // 300-390s long-episode band. No script chars -> band floor.
    const chars = Math.max(0, Number(scriptChars) || 0);
    if (chars <= 0) return { targetSeconds: LONG_EPISODE_MIN_SEC, targetSource: 'long-default' };
    const derived = Math.round((chars / LONG_SCRIPT_CHARS_PER_MINUTE) * 60);
    return {
      targetSeconds: Math.min(LONG_EPISODE_MAX_SEC, Math.max(LONG_EPISODE_MIN_SEC, derived)),
      targetSource: 'long-derived',
    };
  }
  const chars = Math.max(0, Number(dialogueChars) || 0);
  const shots = Math.max(0, Number(shotCount) || 0);
  if (chars <= 0 && shots <= 0) return { targetSeconds: EPISODE_DEFAULT_SEC, targetSource: 'default' };
  const derived = Math.ceil((chars / CHINESE_CHARS_PER_SEC_MAX) * 1.55 + shots * 0.5);
  return { targetSeconds: Math.max(EPISODE_MIN_SEC, derived), targetSource: 'derived' };
}

export const SHOT_DURATION_MIN_SEC = 4;
export const SHOT_DURATION_MAX_SEC = 12;
export const SHOT_DURATION_DEFAULT_SEC = 6;

// Single-shot segment mapping:
// - Recommended tight pacing: 1-2 x 3s segments (3-6s).
// - Hard ceiling derived from SHOT_DURATION_MAX_SEC / SEGMENT_SEC: 4 x 3s segments (12s).
//   Shots of 7-12s are valid within SHOT_DURATION_MAX_SEC but emit an advisory pacing warning.
export const SHOT_SEGMENT_RECOMMENDED_MIN = 1;
export const SHOT_SEGMENT_RECOMMENDED_MAX = 2;
export const SHOT_SEGMENT_HARD_MIN = Math.max(1, Math.ceil(SHOT_DURATION_MIN_SEC / SEGMENT_SEC));
export const SHOT_SEGMENT_HARD_MAX = Math.max(1, Math.ceil(SHOT_DURATION_MAX_SEC / SEGMENT_SEC));

// Scope boundary for cross-scene rule:
// - Within a single storyboard block (8-15s), all shots MUST share the same scene.
// - At the episode level (episodeSpec), multiple scenes across different blocks are allowed.
export const BLOCK_SINGLE_SCENE_ONLY = true;
export const EPISODE_MULTI_SCENE_ALLOWED = true;

// Chinese dialogue speaking rate & buffers (unified across prompt, rough-cut, and server QC):
export const CHINESE_CHARS_PER_SEC_MIN = 3.5;
export const CHINESE_CHARS_PER_SEC_MAX = 4.5;
export const CHINESE_CHARS_PER_SEC_NOMINAL = 4.0; // midpoint of [3.5, 4.5], swallow-risk threshold
export const DEFAULT_ACTION_BUFFER_SEC = 1.0; // storyboard shot action start/end buffer
export const DIALOGUE_CUT_BUFFER_SEC = 0.25; // smart rough-cut clip head/tail dialogue padding
export const LATIN_WORD_TO_CJK_WEIGHT = 1.5; // 1 English/digit token ~= 1.5 CJK chars

export const PSYCHOLOGY_TERMS = Object.freeze([
  '心中暗想',
  '内心',
  '感到',
  '觉得',
  '意识到',
  '思绪',
  '暗自',
  '心想',
  '心里',
  '仿佛觉得',
  '暗想',
  '心头一紧',
  '心中一惊',
  '脑海里',
  '恍然大悟',
  '犹豫不决地想',
]);

export const METAPHOR_PATTERNS = Object.freeze([
  { id: 'rutong', label: '如同', regex: /如同/g },
  { id: 'wanru', label: '宛如', regex: /宛如/g },
  { id: 'youru', label: '犹如', regex: /犹如/g },
  { id: 'haosi', label: '好似', regex: /好似/g },
  { id: 'fangfu', label: '仿佛', regex: /仿佛/g },
  { id: 'wanruo', label: '宛若', regex: /宛若/g },
  { id: 'qiasi', label: '恰似', regex: /恰似/g },
  { id: 'xiang_yiyang', label: '像…一样', regex: /像[^，。！？；\n]{1,14}一样/g },
  { id: 'si_ban', label: '似…般', regex: /似[^，。！？；\n]{1,14}般/g },
  { id: 'ru_ban', label: '如…般', regex: /如[^，。！？；\n]{1,14}般/g },
]);

export const STATIC_IMAGE_MOTION_TERMS = Object.freeze([
  '转身跑',
  '飞快',
  '猛地推开',
  '急速',
  '一边走一边',
  '逐渐',
  '缓缓走来',
  '开口说',
  '说完',
  '然后',
  '接着',
]);

// Regex for lock metadata lines exempt from psychology/metaphor/motion lexical scans
const LOCK_BLOCK_EXEMPT_RE = /\[\[(?:CHAR_LOCK|SCENE_LOCK|PROP_LOCK|IDENTITY_LOCK|OUTFIT|LIGHTING|STYLE_PACK):[\s\S]*?\]\]/gi;
const NEGATIVE_CONSTRAINT_LINE_RE = /^[ \t]*画面约束：[^\n]*$/gim;

function cleanStr(v) {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

/**
 * Strips immutable lock metadata tags and negative constraint lines before
 * lexical compliance checks (psychology / metaphor / static motion words),
 * preventing false-positive self-collisions on default templates or card locks.
 */
export function stripNonComplianceMetadata(text = '') {
  return String(text ?? '')
    .replace(LOCK_BLOCK_EXEMPT_RE, '')
    .replace(NEGATIVE_CONSTRAINT_LINE_RE, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Computes how many 3-second segments a shot maps to.
 */
export function getSegmentCountForShot(durationSec) {
  const d = Number(durationSec);
  if (!Number.isFinite(d) || d <= 0) return 1;
  return Math.max(1, Math.ceil(d / SEGMENT_SEC));
}

/**
 * Counts spoken Chinese characters and English/digit tokens inside dialogue.
 */
export function countDialogueUnits(dialogue = '') {
  const raw = cleanStr(dialogue);
  const text = raw.replace(/[「」『』“”"'，。！？；：、,.!?;:()（）\-—…\s]/g, '');
  if (!text) return { cjkChars: 0, latinTokens: 0, effectiveChars: 0, cleanText: '' };
  const cjkMatches = text.match(/[\u4e00-\u9fff]/g) || [];
  const latinMatches = raw.match(/[A-Za-z0-9]+/g) || [];
  const cjkChars = cjkMatches.length;
  const latinTokens = latinMatches.length;
  return {
    cjkChars,
    latinTokens,
    effectiveChars: Math.round((cjkChars + latinTokens * LATIN_WORD_TO_CJK_WEIGHT) * 1000) / 1000,
    cleanText: text,
  };
}

/**
 * Estimates speaking duration for a dialogue line using the unified
 * CHINESE_CHARS_PER_SEC_MIN..MAX range and DEFAULT_ACTION_BUFFER_SEC.
 */
export function estimateDialogueDuration(dialogue = '', opts = {}) {
  const minRate = Number(opts.minCharsPerSec ?? CHINESE_CHARS_PER_SEC_MIN);
  const maxRate = Number(opts.maxCharsPerSec ?? CHINESE_CHARS_PER_SEC_MAX);
  const bufferSec = Number(opts.actionBufferSec ?? DEFAULT_ACTION_BUFFER_SEC);
  const units = countDialogueUnits(dialogue);
  const pauseSec = Math.round(((String(dialogue).match(/[，、]/g)||[]).length*0.15
    + (String(dialogue).match(/[。！？；]/g)||[]).length*0.25
    + (String(dialogue).match(/……|——/g)||[]).length*0.4)*100)/100;
  if (units.effectiveChars === 0) {
    const base = Math.max(0, Math.round(bufferSec * 10) / 10);
    return {
      cjkChars: units.cjkChars,
      latinTokens: units.latinTokens,
      effectiveChars: units.effectiveChars,
      actionBufferSec: bufferSec,
      minRate,
      maxRate,
      minSec: base,
      maxSec: base,
      recommendedSec: Math.max(SHOT_DURATION_MIN_SEC, base), pauseSec,
    };
  }
  const minSec = Math.round((units.effectiveChars / maxRate + bufferSec) * 10) / 10;
  const maxSec = Math.round((units.effectiveChars / minRate + bufferSec) * 10) / 10;
  const recommendedSec = Math.round(((minSec + maxSec) / 2) * 10) / 10;
  return {
    cjkChars: units.cjkChars,
    latinTokens: units.latinTokens,
    effectiveChars: units.effectiveChars,
    actionBufferSec: bufferSec,
    minRate,
    maxRate,
    minSec,
    maxSec,
    recommendedSec, pauseSec,
  };
}

export const LONG_RULES = Object.freeze({
  SEGMENT_SEC,
  FLOW_CLIP_SEC,
  FLOW_CLIP_MIN_MERGE_SEC, CUT_DURATION_MIN_SEC, CUT_DURATION_MAX_SEC,
  CUT_DURATION_HARD_MIN_SEC, CUT_DURATION_HARD_MAX_SEC, SEGMENT_CAPS_SEC,
  BLOCK_DURATION_MIN_SEC,
  BLOCK_DURATION_MAX_SEC,
  SHOT_DURATION_MIN_SEC,
  SHOT_DURATION_MAX_SEC,
  SHOT_DURATION_DEFAULT_SEC,
  SHOT_SEGMENT_RECOMMENDED_MIN,
  SHOT_SEGMENT_RECOMMENDED_MAX,
  SHOT_SEGMENT_HARD_MIN,
  SHOT_SEGMENT_HARD_MAX,
  BLOCK_SINGLE_SCENE_ONLY,
  EPISODE_MULTI_SCENE_ALLOWED,
  CHINESE_CHARS_PER_SEC_MIN,
  CHINESE_CHARS_PER_SEC_MAX,
  CHINESE_CHARS_PER_SEC_NOMINAL,
  DEFAULT_ACTION_BUFFER_SEC,
  DIALOGUE_CUT_BUFFER_SEC,
  LATIN_WORD_TO_CJK_WEIGHT,
  PSYCHOLOGY_TERMS,
  METAPHOR_PATTERNS,
  STATIC_IMAGE_MOTION_TERMS,
});

export const LONG_RULES_SUMMARY = Object.freeze({
  blockRangeLabel: `${BLOCK_DURATION_MIN_SEC}-${BLOCK_DURATION_MAX_SEC}s`,
  shotRangeLabel: `${SHOT_DURATION_MIN_SEC}-${SHOT_DURATION_MAX_SEC}s`,
  segmentMappingLabel: `推荐 ${SHOT_SEGMENT_RECOMMENDED_MIN}-${SHOT_SEGMENT_RECOMMENDED_MAX}×${SEGMENT_SEC}s 段（≤${SHOT_SEGMENT_RECOMMENDED_MAX * SEGMENT_SEC}s），长镜上限 ${SHOT_SEGMENT_HARD_MAX} 段（${SHOT_DURATION_MAX_SEC}s）`,
  speechRateLabel: `${CHINESE_CHARS_PER_SEC_MIN}-${CHINESE_CHARS_PER_SEC_MAX} 字/秒（中值 ${CHINESE_CHARS_PER_SEC_NOMINAL.toFixed(1)}，缓冲 ${DEFAULT_ACTION_BUFFER_SEC.toFixed(1)}s）`,
  flowUnitLabel: `Flow 单段上限 ${FLOW_CLIP_SEC}s（相邻同场 <${FLOW_CLIP_MIN_MERGE_SEC}s 可合并）`,
});
