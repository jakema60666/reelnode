/**
 * ReelNode - gateGrading.js
 * 门禁四级分级（纯函数、ESM、零依赖、不可变深冻结）。
 *
 * 四级：ERROR（硬拦）/ WARNING（放行但须审查）/ REVIEW（人工复核）/ INFO（仅记录）。
 * 规则：
 * - 结构问题（缺字段、悬空引用、重复 id、schema 不合法）与安全问题 -> ERROR。
 * - 对白密度超标、敏感内容命中 -> WARNING + requiresReview，不硬拦但进审查队列。
 * - 沉默表演镜无对白 -> INFO 豁免，绝不硬拦（表演本身就是内容）。
 */

export const GATE_GRADING_SCHEMA_VERSION = '1.0.0';

export const GATE_LEVELS = Object.freeze(['ERROR', 'WARNING', 'REVIEW', 'INFO']);

export const GATE_LEVEL_RANK = Object.freeze({ ERROR: 3, WARNING: 2, REVIEW: 1, INFO: 0 });

export const GATE_CATEGORIES = Object.freeze([
  'structure',
  'safety',
  'density',
  'sensitive',
  'silent_performance',
  'continuity',
  'quality',
  'other',
]);

export const DEFAULT_DIALOGUE_DENSITY_LIMIT = Object.freeze({
  maxCharsPerSec: 4,
  maxDialogueRatio: 0.9,
});

const LEVEL_SET = new Set(GATE_LEVELS);

const STRUCTURE_PATTERNS = [
  /structure|schema|missing|required|invalid|duplicate|dangling|broken|orphan|empty_shot|no_scene|ref_/i,
  /结构|缺失|必填|不合法|重复|悬空|断链/,
];
const SAFETY_PATTERNS = [
  /safety|security|secret|credential|token|password|unsafe|minor|child_safety|injection|path_traversal/i,
  /安全|密钥|凭证|未成年|注入/,
];
const DENSITY_PATTERNS = [
  /density|too_fast|chars_per_sec|dialogue.*(fast|dense|overload)|overload/i,
  /密度|语速|对白过密/,
];
const SENSITIVE_PATTERNS = [
  /sensitive|moderation|policy|prohibited|banned_word/i,
  /敏感|违禁|审核词/,
];
const NO_DIALOGUE_PATTERNS = [
  /no_dialogue|missing_dialogue|dialogue_missing|empty_dialogue|silent/i,
  /无对白|缺对白|沉默/,
];

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanString(value) {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

function deepClone(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(deepClone);
  const out = {};
  for (const key of Object.keys(value)) out[key] = deepClone(value[key]);
  return out;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function matchesAny(text, patterns) {
  return patterns.some((p) => p.test(text));
}

export function isSilentPerformanceShot(shot) {
  if (!isPlainObject(shot)) return false;
  return shot.silentPerformance === true
    || cleanString(shot.performance).toLowerCase() === 'silent'
    || cleanString(shot.shotKind).toLowerCase() === 'silent_performance'
    || cleanString(shot.kind).toLowerCase() === 'silent_performance';
}

function issueText(issue) {
  return [issue.code, issue.category, issue.kind, issue.type, issue.message, issue.title]
    .map(cleanString).join(' ');
}

function inferCategory(issue, shot) {
  const explicit = cleanString(issue.category ?? issue.kind).toLowerCase();
  if (GATE_CATEGORIES.includes(explicit)) return explicit;
  const text = issueText(issue);
  if (isSilentPerformanceShot(shot) && matchesAny(text, NO_DIALOGUE_PATTERNS)) return 'silent_performance';
  if (matchesAny(text, SAFETY_PATTERNS)) return 'safety';
  if (matchesAny(text, DENSITY_PATTERNS)) return 'density';
  if (matchesAny(text, SENSITIVE_PATTERNS)) return 'sensitive';
  if (matchesAny(text, STRUCTURE_PATTERNS)) return 'structure';
  if (/continuity|prop|wardrobe|连续性|道具|服装/i.test(text)) return 'continuity';
  return 'other';
}

/**
 * 给单条问题定级。显式 level 优先，但沉默表演镜的无对白问题强制降为 INFO 豁免；
 * 密度/敏感强制至少 WARNING 且 requiresReview=true。
 */
export function classifyGateIssue(issue = {}, context = {}) {
  if (!isPlainObject(issue)) throw new TypeError('classifyGateIssue issue must be an object');
  const shot = isPlainObject(context.shot) ? context.shot
    : isPlainObject(issue.shot) ? issue.shot : null;
  const category = inferCategory(issue, shot);
  const explicitLevel = cleanString(issue.level ?? issue.severity).toUpperCase();
  let level = LEVEL_SET.has(explicitLevel) ? explicitLevel : null;
  let requiresReview = issue.requiresReview === true;
  let waived = false;
  let reason = '';

  if (category === 'silent_performance') {
    level = 'INFO';
    requiresReview = false;
    waived = true;
    reason = '沉默表演镜无对白属设计意图，豁免不硬拦';
  } else if (category === 'structure' || category === 'safety') {
    level = 'ERROR';
    reason = category === 'structure' ? '结构问题硬拦' : '安全问题硬拦';
  } else if (category === 'density' || category === 'sensitive') {
    if (!level || GATE_LEVEL_RANK[level] < GATE_LEVEL_RANK.WARNING) level = 'WARNING';
    if (level === 'WARNING') requiresReview = true;
    reason = category === 'density' ? '对白密度超标：警告并送审查' : '敏感内容命中：警告并送审查';
  } else if (!level) {
    level = category === 'continuity' ? 'REVIEW' : 'INFO';
    requiresReview = level === 'REVIEW';
    reason = level === 'REVIEW' ? '连续性问题需人工复核' : '仅记录';
  }
  if (level === 'REVIEW') requiresReview = true;

  return deepFreeze({
    ...deepClone(issue),
    code: cleanString(issue.code) || 'GATE_ISSUE',
    message: cleanString(issue.message ?? issue.title),
    shotId: cleanString(issue.shotId ?? shot?.id) || null,
    category,
    level,
    severity: level.toLowerCase(),
    blocking: level === 'ERROR',
    requiresReview,
    waived,
    gradingReason: reason,
  });
}

export function isBlockingLevel(level) {
  return cleanString(level).toUpperCase() === 'ERROR';
}

/** 批量定级并给出门禁裁决：blocked / pass_with_review / pass。 */
export function gradeGateIssues(issues = [], context = {}) {
  if (!Array.isArray(issues)) throw new TypeError('gradeGateIssues issues must be an array');
  const shotsById = new Map(
    (Array.isArray(context.shots) ? context.shots : [])
      .filter(isPlainObject)
      .map((s) => [cleanString(s.id ?? s.shotId), s]),
  );
  const graded = issues.map((issue) => classifyGateIssue(issue, {
    shot: shotsById.get(cleanString(issue?.shotId)) ?? context.shot ?? null,
  }));
  const counts = { ERROR: 0, WARNING: 0, REVIEW: 0, INFO: 0 };
  for (const issue of graded) counts[issue.level] += 1;
  const blockingIssues = graded.filter((i) => i.blocking);
  const reviewQueue = graded.filter((i) => i.requiresReview && !i.blocking);
  const decision = blockingIssues.length > 0
    ? 'blocked'
    : reviewQueue.length > 0 ? 'pass_with_review' : 'pass';
  return deepFreeze({
    schemaVersion: GATE_GRADING_SCHEMA_VERSION,
    ok: decision !== 'blocked',
    decision,
    blocking: blockingIssues.length > 0,
    counts,
    issues: graded,
    blockingIssues,
    reviewQueue,
  });
}

function dialogueChars(shot) {
  const text = cleanString(shot.dialogue ?? shot.line ?? shot.text);
  return [...text.replace(/\s/g, '')].length;
}

/**
 * 从结构化镜头直接派生门禁问题并定级：
 * 缺 id/场景（结构 ERROR）、unsafe 标记（安全 ERROR）、
 * 对白密度超标（WARNING+审查）、敏感命中（WARNING+审查）、
 * 沉默表演镜无对白（INFO 豁免）。
 */
export function evaluateShotGate(input = {}) {
  if (!isPlainObject(input)) throw new TypeError('evaluateShotGate input must be an object');
  const shots = Array.isArray(input.shots) ? input.shots.filter(isPlainObject)
    : isPlainObject(input.shot) ? [input.shot] : [];
  const limit = {
    ...DEFAULT_DIALOGUE_DENSITY_LIMIT,
    ...(isPlainObject(input.densityLimit) ? input.densityLimit : {}),
  };
  const issues = [];
  shots.forEach((shot, index) => {
    const shotId = cleanString(shot.id ?? shot.shotId) || null;
    if (!shotId) {
      issues.push({
        code: 'STRUCTURE_SHOT_ID_MISSING', category: 'structure', shotId: null,
        message: `第 ${index + 1} 个镜头缺少 id`,
      });
    }
    if (shot.sceneId !== undefined && !cleanString(shot.sceneId)) {
      issues.push({
        code: 'STRUCTURE_SCENE_MISSING', category: 'structure', shotId,
        message: `镜头 ${shotId ?? index + 1} 缺少场景引用 sceneId`,
      });
    }
    if (shot.unsafe === true || shot.safetyViolation === true) {
      issues.push({
        code: 'SAFETY_VIOLATION', category: 'safety', shotId,
        message: `镜头 ${shotId ?? index + 1} 命中安全规则`,
      });
    }
    const sensitiveHits = [
      ...(Array.isArray(shot.sensitiveHits) ? shot.sensitiveHits : []),
      ...(Array.isArray(shot.sensitiveWords) ? shot.sensitiveWords : []),
    ].map(cleanString).filter(Boolean);
    if (shot.sensitive === true || sensitiveHits.length > 0) {
      issues.push({
        code: 'SENSITIVE_CONTENT', category: 'sensitive', shotId,
        message: `镜头 ${shotId ?? index + 1} 命中敏感内容${sensitiveHits.length ? `：${sensitiveHits.join('、')}` : ''}，送审查`,
        details: { hits: sensitiveHits },
      });
    }
    const chars = dialogueChars(shot);
    const durationSec = Number(shot.durationSec ?? shot.duration);
    if (chars > 0 && Number.isFinite(durationSec) && durationSec > 0) {
      const charsPerSec = chars / durationSec;
      if (charsPerSec > limit.maxCharsPerSec) {
        issues.push({
          code: 'DIALOGUE_DENSITY_TOO_FAST', category: 'density', shotId,
          message: `镜头 ${shotId ?? index + 1} 对白密度 ${charsPerSec.toFixed(2)} 字/秒，超过 ${limit.maxCharsPerSec} 字/秒，送审查`,
          details: { chars, durationSec, charsPerSec },
        });
      }
    }
    if (chars === 0) {
      if (isSilentPerformanceShot(shot)) {
        issues.push({
          code: 'SILENT_PERFORMANCE_NO_DIALOGUE', category: 'silent_performance', shotId,
          message: `镜头 ${shotId ?? index + 1} 为沉默表演镜，无对白属设计意图`,
        });
      } else if (shot.dialogueRequired === true) {
        issues.push({
          code: 'STRUCTURE_DIALOGUE_MISSING', category: 'structure', shotId,
          message: `镜头 ${shotId ?? index + 1} 要求对白但对白为空`,
        });
      }
    }
  });
  const graded = gradeGateIssues([...issues, ...(Array.isArray(input.issues) ? input.issues : [])], { shots });
  return deepFreeze({ ...graded, shotIds: shots.map((s) => cleanString(s.id ?? s.shotId) || null) });
}

export const evaluateGate = evaluateShotGate;
