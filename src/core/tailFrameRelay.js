/**
 * ReelNode - tailFrameRelay.js
 * Seedance 尾帧接力与真实槽位素材职责绑定引擎（纯函数、ESM、零依赖、不可变深冻结）。
 *
 * 深度参考：
 *  - shuohao/skills/novel-storyboard/references/seedance-prompt.md
 *    · 分镜路径传分镜图 + 上一段尾帧，每张只承担「素材职责」指定用途
 *    · 素材总数建议 4–5 个，不要用满上限，越需要精准参考的素材越靠前
 *    · 不用三视图/多视图当人物参考，避免 ID 漂移与「双胞胎」
 *    · 真实附件顺序决定编号，不在正文硬编码 @图片N
 *  - Toonflow-app/packages/skills/workflow/references/methods/formatRules/seedance.md
 *    · 默认每段独立生成（对齐光向、几何与开场状态），不默认接力
 *    · 尾帧接力是条件式、非默认：拆条后接不上且接头为近景时才推荐；宽景收益小，改为重写光向与几何
 *    · 启用尾帧接力前必须经用户确认（仅 role='user'）
 *    · 参考绑定 {{ref N}}：图片/视频/音频共用一套连号，每段从 1 起；未就绪标注「待补」
 *    · 汇总行 + 范围句 + 逐张职责（拥有什么、不拥有什么）；地点参考声明不继承机位
 *
 * 核心规则：
 *  1. 上一段尾帧作下一段首帧参考（tail_frame / first_frame）
 *  2. 换场断开（sceneId / location / time 变化或显式断点）
 *  3. 条件式非默认：近景推荐、中景可选、宽景不推荐
 *  4. 须用户确认（拒绝 agent / system / auto 自批）
 *  5. 真实槽位绑定用途标注（{{ref 1}}..{{ref N}} 连号、无虚构槽位）
 *  6. 素材职责分工总数建议 4–5 个（超 5 告警，strictAssetCount 可阻断）
 *  7. 尾帧缺失阻断并降级为独立生成（不静默伪造首帧参考）
 *  8. 产出完整接力链（chains）与断点原因（breaks）
 */

export const TAIL_FRAME_RELAY_SCHEMA_VERSION = '1.0.0';

export const RELAY_MODES = Object.freeze([
  'independent',
  'relay',
]);

export const RELAY_STATUSES = Object.freeze([
  'independent',
  'pending_confirmation',
  'relayed',
  'declined',
  'blocked_downgraded',
  'broken',
]);

export const RELAY_DECISIONS = Object.freeze([
  'recommended',
  'optional',
  'not_recommended',
  'disallowed',
]);

export const RELAY_DECISION_LABELS = Object.freeze({
  recommended: '推荐（仍须用户确认）',
  optional: '可选（默认不接力，须用户确认）',
  not_recommended: '不推荐（宽景接头建议重写光向与几何）',
  disallowed: '禁止接力（必须断开）',
});

export const BREAK_REASONS = Object.freeze({
  FIRST_SEGMENT: 'FIRST_SEGMENT',
  SCENE_CHANGE: 'SCENE_CHANGE',
  EXPLICIT_BREAK: 'EXPLICIT_BREAK',
  WIDE_SHOT_NOT_RECOMMENDED: 'WIDE_SHOT_NOT_RECOMMENDED',
  NOT_REQUESTED: 'NOT_REQUESTED',
  AWAITING_USER_CONFIRMATION: 'AWAITING_USER_CONFIRMATION',
  USER_DECLINED: 'USER_DECLINED',
  MISSING_TAIL_FRAME: 'MISSING_TAIL_FRAME',
  INVALID_PREVIOUS_SEGMENT: 'INVALID_PREVIOUS_SEGMENT',
});

export const BREAK_REASON_LABELS = Object.freeze({
  FIRST_SEGMENT: '首段无上一段尾帧',
  SCENE_CHANGE: '换场断开：场景/地点/时间变化',
  EXPLICIT_BREAK: '显式断点：已标记断开接力',
  WIDE_SHOT_NOT_RECOMMENDED: '宽景接头不推荐：收益小，建议重写光向与几何',
  NOT_REQUESTED: '默认非接力模式：独立生成并重写光向与几何',
  AWAITING_USER_CONFIRMATION: '待用户确认：未获用户确认前不自动启用尾帧接力',
  USER_DECLINED: '用户已拒绝启用尾帧接力',
  MISSING_TAIL_FRAME: '尾帧缺失：阻断接力并降级为独立生成',
  INVALID_PREVIOUS_SEGMENT: '上一段无效或不可用',
});

export const ASSET_ROLE_TYPES = Object.freeze([
  'tail_frame',
  'character',
  'storyboard',
  'scene',
  'prop',
  'motion_video',
  'audio',
  'style',
]);

export const ASSET_ROLE_LABELS = Object.freeze({
  tail_frame: '首帧参考（上一段尾帧）',
  character: '角色参考',
  storyboard: '分镜图（构图参考）',
  scene: '场景参考',
  prop: '道具参考',
  motion_video: '视频参考',
  audio: '音频参考',
  style: '风格参考',
});

/** 越需要精准参考的素材越靠前；尾帧为首帧连续性锚点居首，其次身份/构图/空间/道具/动作/音频/风格。 */
export const ASSET_ROLE_PRIORITY = Object.freeze({
  tail_frame: 0,
  character: 1,
  storyboard: 2,
  scene: 3,
  prop: 4,
  motion_video: 5,
  audio: 6,
  style: 7,
});

export const ASSET_COUNT_POLICY = Object.freeze({
  recommendedMin: 4,
  recommendedMax: 5,
  defaultHardCap: 9,
});

export const USAGE_MODES = Object.freeze(['first_frame', 'reference', 'copy']);

export const USAGE_MODE_LABELS = Object.freeze({
  first_frame: '首帧参考',
  reference: '参考',
  copy: '复制',
});

export const REFERENCE_SCOPE_LINE =
  '图片与视频参考只控制身份、几何与外观，不控制构图、裁切、机位高度与角度。';

export const SCENE_CAMERA_LOCK_LINE =
  '机位角度不继承——场景图只提供"这个地方"，不提供相机。';

export const TAIL_FRAME_ERROR_CODES = Object.freeze({
  INVALID_INPUT: 'INVALID_INPUT',
  INVALID_ASSET_ROLE: 'INVALID_ASSET_ROLE',
  DUPLICATE_ASSET_ID: 'DUPLICATE_ASSET_ID',
  DUPLICATE_SLOT: 'DUPLICATE_SLOT',
  CONFIRMATION_USER_ONLY: 'CONFIRMATION_USER_ONLY',
  RELAY_NOT_CONFIRMABLE: 'RELAY_NOT_CONFIRMABLE',
  ASSET_COUNT_EXCEEDED: 'ASSET_COUNT_EXCEEDED',
});

const ASSET_ROLE_SET = new Set(ASSET_ROLE_TYPES);
const USAGE_MODE_SET = new Set(USAGE_MODES);
const MULTI_VIEW_RE = /(?:三视图|四视图|多视图|设定表|turnaround|multi[\s-]?view|three[\s-]?view|3[\s-]?view|4[\s-]?view|character[\s-]?sheet)/i;

// 景别分类：注意匹配顺序（如“中近景”先于“中景”，“中全景”先于“全景”/“中景”）
const CLOSE_SHOT_RE = /^(?:ecu|xcu|cu|mcu|extreme[\s_-]?close[\s_-]?up|close[\s_-]?up|closeup|medium[\s_-]?close[\s_-]?up|大特写|极特写|特写|中近景|近景)$/i;
const WIDE_SHOT_RE = /^(?:mls|ws|ls|ews|xws|wide|wide[\s_-]?shot|long[\s_-]?shot|extreme[\s_-]?wide|establishing|medium[\s_-]?long[\s_-]?shot|中全景|建立远景|大远景|全景|远景|宽景)$/i;
const MEDIUM_SHOT_RE = /^(?:ms|medium|medium[\s_-]?shot|中景)$/i;

const CLOSE_TEXT_RE = /(?:大特写|极特写|特写|中近景|近景|extreme[\s_-]?close[\s_-]?up|medium[\s_-]?close[\s_-]?up|close[\s_-]?up|\b(?:ecu|xcu|cu|mcu)\b)/i;
const WIDE_TEXT_RE = /(?:中全景|建立远景|大远景|全景|远景|宽景|extreme[\s_-]?wide|medium[\s_-]?long|establishing|wide[\s_-]?shot|long[\s_-]?shot|\b(?:mls|ews|xws|ws|ls)\b)/i;
const MEDIUM_TEXT_RE = /(?:中景|medium[\s_-]?shot|\bms\b)/i;

const ROLE_ALIAS_MAP = Object.freeze({
  tail_frame: 'tail_frame',
  tailframe: 'tail_frame',
  last_frame: 'tail_frame',
  lastframe: 'tail_frame',
  first_frame: 'tail_frame',
  prev_tail_frame: 'tail_frame',
  尾帧: 'tail_frame',
  上一段尾帧: 'tail_frame',
  首帧参考: 'tail_frame',
  character: 'character',
  character_card: 'character',
  char: 'character',
  角色: 'character',
  人物: 'character',
  storyboard: 'storyboard',
  storyboard_frame: 'storyboard',
  frame: 'storyboard',
  分镜: 'storyboard',
  分镜图: 'storyboard',
  scene: 'scene',
  scene_card: 'scene',
  location: 'scene',
  场景: 'scene',
  地点: 'scene',
  prop: 'prop',
  prop_card: 'prop',
  道具: 'prop',
  motion_video: 'motion_video',
  video: 'motion_video',
  ref_video: 'motion_video',
  视频: 'motion_video',
  动作视频: 'motion_video',
  audio: 'audio',
  voice: 'audio',
  bgm: 'audio',
  sfx: 'audio',
  音频: 'audio',
  声音: 'audio',
  style: 'style',
  style_card: 'style',
  style_pack: 'style',
  风格: 'style',
});

const DEFAULT_ROLE_OWNS = Object.freeze({
  tail_frame: '上一段末帧的主体姿态、位置与光向连续性基准',
  character: '脸、发型、体型与服装',
  storyboard: '本镜构图、主体占位与景别',
  scene: '建筑、空间结构与材质',
  prop: '物件结构、比例与外观',
  motion_video: '动作节奏与运镜轨迹',
  audio: '音色与节拍',
  style: '色比与本场质感',
});

const DEFAULT_ROLE_EXCLUDES = Object.freeze({
  tail_frame: '后续动作演变与新增事件由提示词给出',
  character: '机位与动作由提示词给出',
  storyboard: '角色身份细节与材质由对应参考提供',
  scene: SCENE_CAMERA_LOCK_LINE,
  prop: '位置与交互动作由提示词给出',
  motion_video: '其余由提示词给出',
  audio: '画面动作与它对位，不反过来',
  style: '不覆盖身份与主光向',
});

export class TailFrameRelayError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'TailFrameRelayError';
    this.code = code;
    this.details = deepFreeze(deepClone(details));
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanString(value) {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function deepClone(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => deepClone(item));
  const out = {};
  for (const key of Object.keys(value)) out[key] = deepClone(value[key]);
  return out;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function makeDiagnostic(code, severity, message, details = {}) {
  return { code, severity, message, ...details };
}

function normalizeRole(rawRole) {
  const key = cleanString(rawRole).toLowerCase().replace(/[\s-]+/g, '_');
  if (ASSET_ROLE_SET.has(key)) return key;
  if (ROLE_ALIAS_MAP[key]) return ROLE_ALIAS_MAP[key];
  const raw = cleanString(rawRole);
  if (ROLE_ALIAS_MAP[raw]) return ROLE_ALIAS_MAP[raw];
  return null;
}

function inferKindFromRole(role, explicitKind) {
  const k = cleanString(explicitKind).toLowerCase();
  if (k === 'image' || k === 'video' || k === 'audio') return k;
  if (role === 'motion_video') return 'video';
  if (role === 'audio') return 'audio';
  return 'image';
}

function normalizeUsageMode(role, rawMode) {
  const m = cleanString(rawMode).toLowerCase().replace(/[\s-]+/g, '_');
  if (USAGE_MODE_SET.has(m)) return m;
  if (m === '复制') return 'copy';
  if (m === '参考') return 'reference';
  if (m === '首帧' || m === '首帧参考') return 'first_frame';
  return role === 'tail_frame' ? 'first_frame' : 'reference';
}

function extractSegmentId(segment, fallbackIndex = 0) {
  if (!isPlainObject(segment)) return `S${fallbackIndex + 1}`;
  return cleanString(segment.segmentId || segment.id || segment.shotId) || `S${fallbackIndex + 1}`;
}

function extractSceneMeta(segment) {
  if (!isPlainObject(segment)) {
    return { sceneId: '', location: '', time: '', hasMeta: false };
  }
  const sceneId = cleanString(segment.sceneId || segment.scene || segment.sceneName);
  let location = cleanString(segment.location);
  let time = cleanString(segment.time || segment.timeOfDay);
  if ((!location || !time) && sceneId.includes('·')) {
    const parts = sceneId.split('·').map((s) => s.trim());
    if (!location && parts[0]) location = parts[0];
    if (!time && parts[1]) time = parts[1];
  }
  return {
    sceneId,
    location,
    time,
    hasMeta: Boolean(sceneId || location || time),
  };
}

function hasAnyRefUri(asset) {
  if (!isPlainObject(asset)) return false;
  return Boolean(
    cleanString(asset.uri) ||
    cleanString(asset.url) ||
    cleanString(asset.mediaUrl) ||
    cleanString(asset.relPath) ||
    cleanString(asset.outputPath) ||
    cleanString(asset.path) ||
    cleanString(asset.dataUri) ||
    cleanString(asset.filePath),
  );
}

/* ---------------------------------------------------------------------------
 * 1. 景别分类
 * ------------------------------------------------------------------------- */

/**
 * 将中文或英文景别归类为 'close' | 'medium' | 'wide' | 'unknown'。
 */
export function classifyShotScale(shotSize = '') {
  const raw = cleanString(shotSize);
  if (!raw) {
    return deepFreeze({ raw: '', scale: 'unknown' });
  }
  if (CLOSE_SHOT_RE.test(raw)) return deepFreeze({ raw, scale: 'close' });
  if (WIDE_SHOT_RE.test(raw)) return deepFreeze({ raw, scale: 'wide' });
  if (MEDIUM_SHOT_RE.test(raw)) return deepFreeze({ raw, scale: 'medium' });
  if (CLOSE_TEXT_RE.test(raw)) return deepFreeze({ raw, scale: 'close' });
  if (WIDE_TEXT_RE.test(raw)) return deepFreeze({ raw, scale: 'wide' });
  if (MEDIUM_TEXT_RE.test(raw)) return deepFreeze({ raw, scale: 'medium' });
  return deepFreeze({ raw, scale: 'unknown' });
}

/* ---------------------------------------------------------------------------
 * 2. 换场检测
 * ------------------------------------------------------------------------- */

/**
 * 判断相邻两段之间是否发生换场。
 * 只要 sceneId、location、time 之一变化，或显式标记 sceneChanged / cutType='scene_change'，
 * 即判定为换场，必须断开尾帧接力。
 */
export function isSceneChanged(prevSegment, currSegment) {
  const prev = extractSceneMeta(prevSegment);
  const curr = extractSceneMeta(currSegment);
  const reasons = [];

  if (isPlainObject(currSegment)) {
    if (currSegment.sceneChanged === true) reasons.push('显式标记换场（sceneChanged=true）');
    if (cleanString(currSegment.cutType).toLowerCase() === 'scene_change') {
      reasons.push('切点类型为换场（cutType=scene_change）');
    }
  }
  if (isPlainObject(prevSegment) && prevSegment.sceneChangeAfter === true) {
    reasons.push('上一段标记段尾换场（sceneChangeAfter=true）');
  }

  if (prev.sceneId && curr.sceneId && prev.sceneId !== curr.sceneId) {
    reasons.push(`场景编号变化：${prev.sceneId} → ${curr.sceneId}`);
  }
  if (prev.location && curr.location && prev.location !== curr.location) {
    reasons.push(`地点变化：${prev.location} → ${curr.location}`);
  }
  if (prev.time && curr.time && prev.time !== curr.time) {
    reasons.push(`时间变化：${prev.time} → ${curr.time}`);
  }

  return deepFreeze({
    changed: reasons.length > 0,
    reasons,
    details: {
      prevScene: prev.sceneId,
      currScene: curr.sceneId,
      prevLocation: prev.location,
      currLocation: curr.location,
      prevTime: prev.time,
      currTime: curr.time,
    },
  });
}

/* ---------------------------------------------------------------------------
 * 3. 尾帧可用性检测
 * ------------------------------------------------------------------------- */

/**
 * 检查某一段是否拥有真实、可用的尾帧资产。
 * 仅接受具备真实 uri/url/path/dataUri 且未标记 missing/pending/ready=false 的尾帧。
 */
export function resolveTailFrameAvailability(segment) {
  if (!isPlainObject(segment)) {
    return deepFreeze({ available: false, reason: '段数据无效', tailFrame: null });
  }
  const raw = segment.tailFrame;
  if (raw === null || raw === undefined || raw === false) {
    return deepFreeze({ available: false, reason: '未提取或未提供上一段尾帧', tailFrame: null });
  }
  if (typeof raw === 'string') {
    const uri = cleanString(raw);
    if (!uri) {
      return deepFreeze({ available: false, reason: '尾帧路径为空', tailFrame: null });
    }
    const segId = extractSegmentId(segment);
    return deepFreeze({
      available: true,
      reason: '尾帧可用',
      tailFrame: {
        id: `${segId}_tail_frame`,
        name: `${segId} 尾帧`,
        uri,
        aspectRatio: cleanString(segment.aspectRatio),
        status: 'ready',
        ready: true,
        sourceSegmentId: segId,
      },
    });
  }
  if (!isPlainObject(raw)) {
    return deepFreeze({ available: false, reason: '尾帧描述符格式无效', tailFrame: null });
  }

  const status = cleanString(raw.status).toLowerCase();
  if (raw.ok === false || status === 'missing' || status === 'failed' || status === 'error') {
    const errDetail = cleanString(raw.error) || status || 'missing';
    return deepFreeze({ available: false, reason: `尾帧状态不可用（${errDetail}）`, tailFrame: null });
  }
  if (raw.ready === false || status === 'pending') {
    return deepFreeze({ available: false, reason: '尾帧尚未就绪（pending/ready=false）', tailFrame: null });
  }
  const uri = cleanString(raw.uri || raw.url || raw.mediaUrl || raw.relPath || raw.outputPath || raw.path || raw.dataUri || raw.filePath);
  if (!uri) {
    return deepFreeze({ available: false, reason: '尾帧缺少真实资源路径（uri/url/mediaUrl/relPath/path）', tailFrame: null });
  }
  const segId = extractSegmentId(segment);
  const normalizedStatus = (status && !/^\d+$/.test(status)) ? status : 'ready';
  return deepFreeze({
    available: true,
    reason: '尾帧可用',
    tailFrame: {
      id: cleanString(raw.id || raw.assetId) || `${segId}_tail_frame`,
      name: cleanString(raw.name || raw.label) || `${segId} 尾帧`,
      uri,
      ...(cleanString(raw.mediaUrl) ? { mediaUrl: cleanString(raw.mediaUrl) } : {}),
      ...(cleanString(raw.relPath) ? { relPath: cleanString(raw.relPath) } : {}),
      ...(cleanString(raw.outputPath) ? { outputPath: cleanString(raw.outputPath) } : {}),
      ...(Number.isFinite(raw.timestampSec) ? { timestampSec: raw.timestampSec } : {}),
      ...(Number.isFinite(raw.offsetSec) ? { offsetSec: raw.offsetSec } : {}),
      aspectRatio: cleanString(raw.aspectRatio || segment.aspectRatio),
      width: Number.isFinite(raw.width) ? raw.width : undefined,
      height: Number.isFinite(raw.height) ? raw.height : undefined,
      sha256: cleanString(raw.sha256) || undefined,
      status: normalizedStatus,
      ready: true,
      sourceSegmentId: segId,
    },
  });
}

/* ---------------------------------------------------------------------------
 * 4. 条件式尾帧接力评估（非默认）
 * ------------------------------------------------------------------------- */

/**
 * 评估相邻两段是否适合启用尾帧接力。
 * 遵循原则：默认独立生成（isDefault: false）；换场/首段/显式断点禁止；
 * 近景推荐（仍须用户确认）；宽景不推荐（改用重写光向与几何）；中景可选。
 */
export function evaluateTailFrameEligibility(prevSegment, currSegment, options = {}) {
  if (!isPlainObject(currSegment)) {
    throw new TailFrameRelayError(
      TAIL_FRAME_ERROR_CODES.INVALID_INPUT,
      'currSegment 必须是对象',
      { currSegment },
    );
  }

  const currId = extractSegmentId(currSegment);
  const prevId = isPlainObject(prevSegment) ? extractSegmentId(prevSegment) : null;
  const warnings = [];

  const prevScaleInfo = classifyShotScale(
    isPlainObject(prevSegment) ? (prevSegment.endShotSize || prevSegment.shotSize) : '',
  );
  const currScaleInfo = classifyShotScale(
    currSegment.startShotSize || currSegment.shotSize,
  );
  const tailAvailability = resolveTailFrameAvailability(prevSegment);

  // 拼接点运动状态检查（Toonflow：拼接点选在动作停顿或切点上，不选在运动中间）
  const prevMotion = isPlainObject(prevSegment) ? cleanString(prevSegment.motionState || prevSegment.cutPoint).toLowerCase() : '';
  const currMotion = cleanString(currSegment.motionState || currSegment.cutPoint).toLowerCase();
  if (prevMotion === 'mid_motion' || currMotion === 'mid_motion') {
    warnings.push(
      makeDiagnostic(
        'MOTION_MID_CUT',
        'warning',
        '拼接点位于运动中间：建议改在动作停顿或切点上再拆分或接力',
        { fromSegmentId: prevId, toSegmentId: currId },
      ),
    );
  }

  const base = {
    schemaVersion: TAIL_FRAME_RELAY_SCHEMA_VERSION,
    fromSegmentId: prevId,
    toSegmentId: currId,
    isDefault: false,
    defaultMode: 'independent',
    requiresUserConfirmation: true,
    prevShotScale: prevScaleInfo.scale,
    currShotScale: currScaleInfo.scale,
    tailFrameAvailable: tailAvailability.available,
    tailFrameReason: tailAvailability.reason,
    tailFrame: tailAvailability.tailFrame,
    warnings,
  };

  if (!prevSegment || !isPlainObject(prevSegment)) {
    return deepFreeze({
      ...base,
      decision: 'disallowed',
      decisionLabel: RELAY_DECISION_LABELS.disallowed,
      recommended: false,
      jointScale: currScaleInfo.scale,
      sceneChanged: false,
      sceneChangeReasons: [],
      breakReason: BREAK_REASONS.FIRST_SEGMENT,
      breakReasonLabel: BREAK_REASON_LABELS.FIRST_SEGMENT,
      fallbackStrategy: 'independent_generation',
      rationale: '首段没有上一段尾帧，作为独立段起始。',
    });
  }

  if (currSegment.explicitBreak === true || currSegment.breakRelay === true || options.forceBreak === true) {
    return deepFreeze({
      ...base,
      decision: 'disallowed',
      decisionLabel: RELAY_DECISION_LABELS.disallowed,
      recommended: false,
      jointScale: currScaleInfo.scale,
      sceneChanged: false,
      sceneChangeReasons: [],
      breakReason: BREAK_REASONS.EXPLICIT_BREAK,
      breakReasonLabel: BREAK_REASON_LABELS.EXPLICIT_BREAK,
      fallbackStrategy: 'rewrite_lighting_and_geometry',
      rationale: '已显式标记断开接力，按独立段重新对齐光向与几何。',
    });
  }

  const sceneCheck = isSceneChanged(prevSegment, currSegment);
  if (sceneCheck.changed) {
    return deepFreeze({
      ...base,
      decision: 'disallowed',
      decisionLabel: RELAY_DECISION_LABELS.disallowed,
      recommended: false,
      jointScale: currScaleInfo.scale,
      sceneChanged: true,
      sceneChangeReasons: sceneCheck.reasons,
      breakReason: BREAK_REASONS.SCENE_CHANGE,
      breakReasonLabel: BREAK_REASON_LABELS.SCENE_CHANGE,
      fallbackStrategy: 'rewrite_lighting_and_geometry',
      rationale: `检测到换场（${sceneCheck.reasons.join('；')}），尾帧接力强制断开。`,
    });
  }

  // 判断接头景别
  let jointScale = 'unknown';
  if (prevScaleInfo.scale === 'wide' || currScaleInfo.scale === 'wide') {
    jointScale = 'wide';
  } else if (prevScaleInfo.scale === 'close' || currScaleInfo.scale === 'close') {
    jointScale = 'close';
  } else if (prevScaleInfo.scale === 'medium' || currScaleInfo.scale === 'medium') {
    jointScale = 'medium';
  }

  const continuityGap = Boolean(currSegment.continuityGap || prevSegment.continuityGap || options.continuityGap);

  if (jointScale === 'wide') {
    return deepFreeze({
      ...base,
      decision: 'not_recommended',
      decisionLabel: RELAY_DECISION_LABELS.not_recommended,
      recommended: false,
      jointScale,
      sceneChanged: false,
      sceneChangeReasons: [],
      breakReason: BREAK_REASONS.WIDE_SHOT_NOT_RECOMMENDED,
      breakReasonLabel: BREAK_REASON_LABELS.WIDE_SHOT_NOT_RECOMMENDED,
      fallbackStrategy: 'rewrite_lighting_and_geometry',
      rationale: '宽景接头尾帧接力收益很小，默认不推荐，改为重写光向与几何。',
    });
  }

  if (jointScale === 'close') {
    const missingWarn = !tailAvailability.available
      ? [
          ...warnings,
          makeDiagnostic(
            'MISSING_TAIL_FRAME',
            'warning',
            `近景接头推荐尾帧接力，但上一段尾帧缺失（${tailAvailability.reason}），启用时将阻断并降级为独立生成`,
            { fromSegmentId: prevId, toSegmentId: currId },
          ),
        ]
      : warnings;
    return deepFreeze({
      ...base,
      warnings: missingWarn,
      decision: 'recommended',
      decisionLabel: RELAY_DECISION_LABELS.recommended,
      recommended: true,
      recommendationPriority: continuityGap ? 'high' : 'normal',
      jointScale,
      sceneChanged: false,
      sceneChangeReasons: [],
      breakReason: tailAvailability.available
        ? BREAK_REASONS.AWAITING_USER_CONFIRMATION
        : BREAK_REASONS.MISSING_TAIL_FRAME,
      breakReasonLabel: tailAvailability.available
        ? BREAK_REASON_LABELS.AWAITING_USER_CONFIRMATION
        : BREAK_REASON_LABELS.MISSING_TAIL_FRAME,
      fallbackStrategy: 'rewrite_lighting_and_geometry',
      rationale: continuityGap
        ? '同场拆条接不上且接头为近景，推荐启用尾帧接力；但非默认，须先由用户确认。'
        : '同场近景接头适合条件式尾帧接力，但非默认，须先由用户确认。',
    });
  }

  // medium 或 unknown
  return deepFreeze({
    ...base,
    decision: 'optional',
    decisionLabel: RELAY_DECISION_LABELS.optional,
    recommended: false,
    jointScale,
    sceneChanged: false,
    sceneChangeReasons: [],
    breakReason: BREAK_REASONS.NOT_REQUESTED,
    breakReasonLabel: BREAK_REASON_LABELS.NOT_REQUESTED,
    fallbackStrategy: 'rewrite_lighting_and_geometry',
    rationale: jointScale === 'medium'
      ? '中景接头默认独立生成；仅在拆条后确实接不上且用户确认后可启用尾帧接力。'
      : '未标注景别，默认独立生成；确认接头为近景并经用户确认后方可启用尾帧接力。',
  });
}

/* ---------------------------------------------------------------------------
 * 5. 用户确认门控（须 role='user'）
 * ------------------------------------------------------------------------- */

/**
 * 执行尾帧接力用户确认。
 * - 拒绝非用户角色（agent / system / assistant 等）自确认，抛 CONFIRMATION_USER_ONLY
 * - 禁止对 disallowed（首段 / 换场 / 显式断点）强行确认，抛 RELAY_NOT_CONFIRMABLE
 * - 宽景默认不推荐，若用户未显式 overrideWide=true 则保持独立生成并给出原因
 * - 尾帧缺失时阻断接力并降级为独立生成（status='blocked_downgraded'），绝不伪造首帧参考
 */
export function confirmTailFrameRelay(evaluation, confirmation = {}) {
  if (!isPlainObject(evaluation) || !evaluation.decision) {
    throw new TailFrameRelayError(
      TAIL_FRAME_ERROR_CODES.INVALID_INPUT,
      'evaluation 必须是 evaluateTailFrameEligibility 的返回对象',
    );
  }
  if (!isPlainObject(confirmation)) {
    throw new TailFrameRelayError(
      TAIL_FRAME_ERROR_CODES.INVALID_INPUT,
      'confirmation 必须是对象',
    );
  }

  const role = cleanString(confirmation.role).toLowerCase();
  const confirmedBy = cleanString(confirmation.confirmedBy || confirmation.by || confirmation.userId);
  const confirmedAt = cleanString(confirmation.confirmedAt) || undefined;
  const note = cleanString(confirmation.note) || undefined;

  if (role !== 'user') {
    throw new TailFrameRelayError(
      TAIL_FRAME_ERROR_CODES.CONFIRMATION_USER_ONLY,
      `尾帧接力必须由用户确认（role='user'），拒绝来自 '${role || 'unknown'}' 的自动/代理确认`,
      { role: role || 'unknown', toSegmentId: evaluation.toSegmentId },
    );
  }
  if (!confirmedBy) {
    throw new TailFrameRelayError(
      TAIL_FRAME_ERROR_CODES.CONFIRMATION_USER_ONLY,
      '用户确认必须提供 confirmedBy 标识',
      { toSegmentId: evaluation.toSegmentId },
    );
  }

  const approved = confirmation.confirmed === true || confirmation.approved === true;
  const declined = confirmation.confirmed === false || confirmation.approved === false;
  if (!approved && !declined) {
    throw new TailFrameRelayError(
      TAIL_FRAME_ERROR_CODES.INVALID_INPUT,
      'confirmation 必须显式指定 confirmed/approved 为 true 或 false',
      { toSegmentId: evaluation.toSegmentId },
    );
  }

  const audit = {
    role: 'user',
    confirmedBy,
    confirmed: approved,
    ...(confirmedAt ? { confirmedAt } : {}),
    ...(note ? { note } : {}),
  };

  if (declined) {
    return deepFreeze({
      fromSegmentId: evaluation.fromSegmentId,
      toSegmentId: evaluation.toSegmentId,
      mode: 'independent',
      status: 'declined',
      breakReason: BREAK_REASONS.USER_DECLINED,
      breakReasonLabel: BREAK_REASON_LABELS.USER_DECLINED,
      fallbackStrategy: 'rewrite_lighting_and_geometry',
      tailFrameAvailable: evaluation.tailFrameAvailable,
      tailFrame: null,
      confirmation: audit,
      warnings: evaluation.warnings || [],
    });
  }

  // 禁止强行对换场/首段/显式断点启用接力
  if (evaluation.decision === 'disallowed') {
    throw new TailFrameRelayError(
      TAIL_FRAME_ERROR_CODES.RELAY_NOT_CONFIRMABLE,
      `当前断点不可启用尾帧接力：${evaluation.breakReasonLabel}`,
      {
        fromSegmentId: evaluation.fromSegmentId,
        toSegmentId: evaluation.toSegmentId,
        breakReason: evaluation.breakReason,
      },
    );
  }

  // 宽景默认不推荐：除非用户明确 overrideWide=true，否则保持独立生成
  const warnings = [...(evaluation.warnings || [])];
  if (evaluation.decision === 'not_recommended' && confirmation.overrideWide !== true) {
    return deepFreeze({
      fromSegmentId: evaluation.fromSegmentId,
      toSegmentId: evaluation.toSegmentId,
      mode: 'independent',
      status: 'broken',
      breakReason: BREAK_REASONS.WIDE_SHOT_NOT_RECOMMENDED,
      breakReasonLabel: BREAK_REASON_LABELS.WIDE_SHOT_NOT_RECOMMENDED,
      fallbackStrategy: 'rewrite_lighting_and_geometry',
      tailFrameAvailable: evaluation.tailFrameAvailable,
      tailFrame: null,
      confirmation: audit,
      warnings: [
        ...warnings,
        makeDiagnostic(
          'WIDE_SHOT_NOT_RECOMMENDED',
          'warning',
          '宽景接头收益小，未传入 overrideWide=true，保持独立生成并重写光向与几何',
          { toSegmentId: evaluation.toSegmentId },
        ),
      ],
    });
  }

  // 尾帧缺失 -> 阻断降级为独立生成
  if (!evaluation.tailFrameAvailable || !evaluation.tailFrame) {
    return deepFreeze({
      fromSegmentId: evaluation.fromSegmentId,
      toSegmentId: evaluation.toSegmentId,
      mode: 'independent',
      status: 'blocked_downgraded',
      downgradedFrom: 'relay',
      breakReason: BREAK_REASONS.MISSING_TAIL_FRAME,
      breakReasonLabel: BREAK_REASON_LABELS.MISSING_TAIL_FRAME,
      fallbackStrategy: 'rewrite_lighting_and_geometry',
      tailFrameAvailable: false,
      tailFrame: null,
      confirmation: audit,
      warnings: [
        ...warnings,
        makeDiagnostic(
          'MISSING_TAIL_FRAME_DOWNGRADED',
          'error',
          `尾帧缺失（${evaluation.tailFrameReason || '无可用尾帧'}），已阻断接力并降级为独立生成`,
          { fromSegmentId: evaluation.fromSegmentId, toSegmentId: evaluation.toSegmentId },
        ),
      ],
    });
  }

  if (evaluation.decision === 'not_recommended' && confirmation.overrideWide === true) {
    warnings.push(
      makeDiagnostic(
        'WIDE_SHOT_OVERRIDE_USED',
        'warning',
        '用户显式覆写宽景不推荐规则启用了尾帧接力，请留意收益有限与构图僵化风险',
        { toSegmentId: evaluation.toSegmentId },
      ),
    );
  }

  return deepFreeze({
    fromSegmentId: evaluation.fromSegmentId,
    toSegmentId: evaluation.toSegmentId,
    mode: 'relay',
    status: 'relayed',
    breakReason: null,
    breakReasonLabel: null,
    fallbackStrategy: null,
    tailFrameAvailable: true,
    tailFrame: evaluation.tailFrame,
    confirmation: audit,
    warnings,
  });
}

/* ---------------------------------------------------------------------------
 * 6. 真实槽位绑定 & 素材职责分工（建议总数 4–5）
 * ------------------------------------------------------------------------- */

function buildSlotStatement(slot) {
  const token = slot.token;
  if (!slot.bound) {
    return `${token} 待补：${slot.name}（${slot.roleLabel}尚未就绪，不当成已绑定参考）`;
  }
  const usageTag = slot.kind === 'video' || slot.kind === 'audio'
    ? `（${slot.usageLabel}）`
    : slot.role === 'tail_frame'
      ? '（首帧参考）'
      : slot.role === 'storyboard'
        ? '（构图参考）'
        : '';
  const head = slot.role === 'tail_frame' || slot.role === 'storyboard'
    ? `${token}——${slot.name}${usageTag}`
    : `${token}——${slot.name}${slot.kind === 'image' ? '参考' : ''}${usageTag}`;
  if (slot.role === 'scene' && !slot.customExcludes) {
    return `${head}：只提供${slot.owns}；${SCENE_CAMERA_LOCK_LINE}`;
  }
  return `${head}：只提供${slot.owns}；${slot.excludes}。`.replace(/。。$/, '。');
}

/**
 * 为单段绑定真实参考槽位与素材职责分工：
 * - 图片/视频/音频共用一套连号 {{ref 1}}..{{ref N}}，每段从 1 起
 * - 越需要精准参考的素材越靠前（tail_frame → character → storyboard → scene → prop → motion_video → audio → style）
 * - 素材总数建议 4–5 个；超出 5 个发出告警，strictAssetCount=true 时标记 ok=false
 * - 人物参考检测三视图/多视图风险
 * - 未就绪素材标为「待补」，绝不伪装成已绑定
 */
export function bindReferenceSlots(assets = [], options = {}) {
  if (!Array.isArray(assets)) {
    throw new TailFrameRelayError(
      TAIL_FRAME_ERROR_CODES.INVALID_INPUT,
      'assets 必须是数组',
    );
  }

  const preserveOrder = options.preserveOrder === true;
  const strictAssetCount = options.strictAssetCount === true;
  const hardCap = Number.isInteger(options.hardCap) && options.hardCap > 0
    ? options.hardCap
    : ASSET_COUNT_POLICY.defaultHardCap;
  const targetAspectRatio = cleanString(options.targetAspectRatio);

  const normalized = [];
  const seenIds = new Set();
  const diagnostics = [];

  for (let i = 0; i < assets.length; i += 1) {
    const raw = assets[i];
    if (!isPlainObject(raw)) {
      throw new TailFrameRelayError(
        TAIL_FRAME_ERROR_CODES.INVALID_INPUT,
        `assets[${i}] 必须是对象`,
      );
    }
    const role = normalizeRole(raw.role || raw.purpose || raw.type);
    if (!role) {
      throw new TailFrameRelayError(
        TAIL_FRAME_ERROR_CODES.INVALID_ASSET_ROLE,
        `assets[${i}] 未知素材职责类型：${cleanString(raw.role || raw.purpose || raw.type) || '(empty)'}`,
        { index: i, validRoles: ASSET_ROLE_TYPES },
      );
    }
    const id = cleanString(raw.id || raw.assetId) || `${role}_${i + 1}`;
    if (seenIds.has(id)) {
      throw new TailFrameRelayError(
        TAIL_FRAME_ERROR_CODES.DUPLICATE_ASSET_ID,
        `重复的素材 id：${id}`,
        { id },
      );
    }
    seenIds.add(id);

    const name = cleanString(raw.name || raw.label) || id;
    const kind = inferKindFromRole(role, raw.kind);
    const usageMode = normalizeUsageMode(role, raw.usageMode || raw.mode);
    const status = cleanString(raw.status).toLowerCase();
    const hasUri = hasAnyRefUri(raw);
    const bound = hasUri && raw.ready !== false && status !== 'pending' && status !== 'missing' && status !== 'failed';
    const owns = cleanString(raw.owns || raw.provides) || DEFAULT_ROLE_OWNS[role];
    const customExcludes = cleanString(raw.excludes);
    const excludes = customExcludes || DEFAULT_ROLE_EXCLUDES[role];
    const explicitPriority = Number.isFinite(raw.priority) ? raw.priority : ASSET_ROLE_PRIORITY[role];
    const aspectRatio = cleanString(raw.aspectRatio);
    const uri = hasUri
      ? cleanString(raw.uri || raw.url || raw.mediaUrl || raw.relPath || raw.outputPath || raw.path || raw.dataUri || raw.filePath)
      : '';

    normalized.push({
      originalIndex: i,
      id,
      name,
      role,
      roleLabel: ASSET_ROLE_LABELS[role],
      kind,
      usageMode,
      usageLabel: USAGE_MODE_LABELS[usageMode],
      uri: bound ? uri : (uri || null),
      bound,
      status: bound ? (status || 'ready') : (status || (hasUri ? 'pending' : 'missing')),
      owns,
      excludes,
      customExcludes: Boolean(customExcludes),
      priority: explicitPriority,
      aspectRatio: aspectRatio || undefined,
      sourceSegmentId: cleanString(raw.sourceSegmentId) || undefined,
      isMultiView: raw.isMultiView === true || raw.isThreeView === true,
      note: cleanString(raw.note) || undefined,
    });
  }

  const ordered = preserveOrder
    ? normalized
    : [...normalized].sort((a, b) => (a.priority - b.priority) || (a.originalIndex - b.originalIndex));

  const roleDistribution = {};
  for (const r of ASSET_ROLE_TYPES) roleDistribution[r] = 0;

  const slots = ordered.map((item, idx) => {
    const slotNumber = idx + 1;
    const token = `{{ref ${slotNumber}}}`;
    roleDistribution[item.role] = (roleDistribution[item.role] || 0) + 1;

    const slot = {
      slot: slotNumber,
      token,
      id: item.id,
      name: item.name,
      role: item.role,
      roleLabel: item.roleLabel,
      kind: item.kind,
      usageMode: item.usageMode,
      usageLabel: item.usageLabel,
      bound: item.bound,
      status: item.status,
      uri: item.bound ? item.uri : null,
      owns: item.owns,
      excludes: item.excludes,
      customExcludes: item.customExcludes,
      priority: item.priority,
      ...(item.aspectRatio ? { aspectRatio: item.aspectRatio } : {}),
      ...(item.sourceSegmentId ? { sourceSegmentId: item.sourceSegmentId } : {}),
      ...(item.note ? { note: item.note } : {}),
    };
    const statement = buildSlotStatement(slot);

    // 风险诊断
    if (!slot.bound) {
      diagnostics.push(
        makeDiagnostic(
          slot.role === 'tail_frame' ? 'MISSING_TAIL_FRAME' : 'REF_SLOT_PENDING',
          slot.role === 'tail_frame' ? 'error' : 'warning',
          slot.role === 'tail_frame'
            ? `${token} 上一段尾帧缺失或未就绪，禁止伪装成已绑定首帧参考`
            : `${token}「${slot.name}」尚未就绪，已在汇总行标注待补`,
          { slot: slotNumber, token, assetId: slot.id, role: slot.role },
        ),
      );
    }

    if (slot.role === 'character' && (item.isMultiView || MULTI_VIEW_RE.test(`${slot.name} ${item.note || ''}`))) {
      diagnostics.push(
        makeDiagnostic(
          'CHARACTER_MULTIVIEW_RISK',
          'warning',
          `${token}「${slot.name}」疑似三视图/多视图角色参考：易被识别成多个主体导致 ID 漂移与双胞胎，建议改用单视角大头照+全身照`,
          { slot: slotNumber, token, assetId: slot.id },
        ),
      );
    }

    if (
      slot.bound &&
      slot.role === 'tail_frame' &&
      targetAspectRatio &&
      slot.aspectRatio &&
      slot.aspectRatio !== targetAspectRatio
    ) {
      diagnostics.push(
        makeDiagnostic(
          'FIRST_FRAME_ASPECT_RATIO_MISMATCH',
          'warning',
          `${token} 首帧画幅（${slot.aspectRatio}）与目标画幅（${targetAspectRatio}）不一致：图生视频常按原图比例输出，请先补画布或改用首尾帧模式并写明画幅`,
          { slot: slotNumber, token, assetId: slot.id, assetAspectRatio: slot.aspectRatio, targetAspectRatio },
        ),
      );
    }

    return {
      slot: slot.slot,
      token: slot.token,
      id: slot.id,
      name: slot.name,
      role: slot.role,
      roleLabel: slot.roleLabel,
      kind: slot.kind,
      usageMode: slot.usageMode,
      usageLabel: slot.usageLabel,
      bound: slot.bound,
      status: slot.status,
      uri: slot.uri,
      owns: slot.owns,
      excludes: slot.excludes,
      priority: slot.priority,
      ...(slot.aspectRatio ? { aspectRatio: slot.aspectRatio } : {}),
      ...(slot.sourceSegmentId ? { sourceSegmentId: slot.sourceSegmentId } : {}),
      ...(slot.note ? { note: slot.note } : {}),
      summaryLabel: slot.bound ? `${token} ${slot.name}` : `${token} 待补：${slot.name}`,
      statement,
    };
  });

  const totalCount = slots.length;
  const boundCount = slots.filter((s) => s.bound).length;
  const pendingCount = totalCount - boundCount;
  const withinRecommendedRange = totalCount >= ASSET_COUNT_POLICY.recommendedMin &&
    totalCount <= ASSET_COUNT_POLICY.recommendedMax;
  const overRecommended = totalCount > ASSET_COUNT_POLICY.recommendedMax;
  const underRecommended = totalCount > 0 && totalCount < ASSET_COUNT_POLICY.recommendedMin;
  const overHardCap = totalCount > hardCap;

  if (overHardCap) {
    diagnostics.push(
      makeDiagnostic(
        'ASSET_COUNT_OVER_CAP',
        'error',
        `素材总数 ${totalCount} 超过平台上限 ${hardCap}`,
        { totalCount, hardCap },
      ),
    );
  } else if (overRecommended) {
    diagnostics.push(
      makeDiagnostic(
        'OVER_RECOMMENDED_ASSET_COUNT',
        strictAssetCount ? 'error' : 'warning',
        `素材总数 ${totalCount} 超过建议区间 4–5 个：不要用满上限，多了模型分不清优先级`,
        { totalCount, recommendedMin: ASSET_COUNT_POLICY.recommendedMin, recommendedMax: ASSET_COUNT_POLICY.recommendedMax },
      ),
    );
  } else if (underRecommended) {
    diagnostics.push(
      makeDiagnostic(
        'UNDER_RECOMMENDED_ASSET_COUNT',
        'info',
        `素材总数 ${totalCount} 少于建议区间 4–5 个（简单镜头可用较少参考，关键参考需确保已绑定）`,
        { totalCount, recommendedMin: ASSET_COUNT_POLICY.recommendedMin, recommendedMax: ASSET_COUNT_POLICY.recommendedMax },
      ),
    );
  }

  const summaryLine = totalCount > 0
    ? `本段共 ${totalCount} 个参考：${slots.map((s) => s.summaryLabel).join('、')}。`
    : '本段无激活参考。';
  const scopeLine = totalCount > 0 ? REFERENCE_SCOPE_LINE : '';
  const hasError = diagnostics.some((d) => d.severity === 'error');

  return deepFreeze({
    schemaVersion: TAIL_FRAME_RELAY_SCHEMA_VERSION,
    ok: !hasError,
    slots,
    totalCount,
    boundCount,
    pendingCount,
    recommendedMin: ASSET_COUNT_POLICY.recommendedMin,
    recommendedMax: ASSET_COUNT_POLICY.recommendedMax,
    hardCap,
    withinRecommendedRange,
    overRecommended,
    underRecommended,
    overHardCap,
    roleDistribution,
    summaryLine,
    scopeLine,
    statements: slots.map((s) => s.statement),
    diagnostics,
  });
}

/* ---------------------------------------------------------------------------
 * 7. 接力链与断点构建
 * ------------------------------------------------------------------------- */

/**
 * 为有序分镜段列表构建尾帧接力链（chains）、断点列表（breaks）及每段真实槽位绑定。
 *
 * 参数 options:
 *  - confirmations: { [segmentId]: { role: 'user', confirmedBy, confirmed: boolean, overrideWide?: boolean } }
 *  - requestedSegmentIds: string[]  // 仅标记“请求接力”，未获用户确认仍保持独立生成
 *  - assetsBySegment: { [segmentId]: Asset[] }
 *  - strictAssetCount: boolean
 *  - hardCap: number
 *  - targetAspectRatio: string
 */
export function buildRelayChain(segments = [], options = {}) {
  if (!Array.isArray(segments)) {
    throw new TailFrameRelayError(
      TAIL_FRAME_ERROR_CODES.INVALID_INPUT,
      'segments 必须是数组',
    );
  }

  const confirmations = isPlainObject(options.confirmations) ? options.confirmations : {};
  const assetsBySegment = isPlainObject(options.assetsBySegment) ? options.assetsBySegment : {};
  const requestedSet = new Set(
    Array.isArray(options.requestedSegmentIds)
      ? options.requestedSegmentIds.map(cleanString).filter(Boolean)
      : [],
  );

  const segmentResults = [];
  const breaks = [];
  const chains = [];
  let currentChain = null;

  for (let i = 0; i < segments.length; i += 1) {
    const curr = segments[i];
    if (!isPlainObject(curr)) {
      throw new TailFrameRelayError(
        TAIL_FRAME_ERROR_CODES.INVALID_INPUT,
        `segments[${i}] 必须是对象`,
      );
    }
    const prev = i > 0 ? segments[i - 1] : null;
    const currId = extractSegmentId(curr, i);
    const prevId = prev ? extractSegmentId(prev, i - 1) : null;

    const evaluation = evaluateTailFrameEligibility(prev, curr, {
      continuityGap: curr.continuityGap,
      forceBreak: curr.forceBreak,
    });

    const confirmation = confirmations[currId] || curr.relayConfirmation || null;
    const explicitlyRequested = curr.requestRelay === true || requestedSet.has(currId);

    let mode = 'independent';
    let status = 'independent';
    let breakReason = evaluation.breakReason;
    let breakReasonLabel = evaluation.breakReasonLabel;
    let fallbackStrategy = evaluation.fallbackStrategy;
    let downgradedFrom = null;
    let appliedConfirmation = null;
    let activeTailFrame = null;
    const warnings = [...evaluation.warnings];

    if (confirmation) {
      if (evaluation.decision === 'disallowed') {
        // 换场/首段/显式断点即使用户传入确认也必须断开，并记录阻断原因
        const confRole = cleanString(confirmation.role).toLowerCase();
        if (confRole !== 'user') {
          throw new TailFrameRelayError(
            TAIL_FRAME_ERROR_CODES.CONFIRMATION_USER_ONLY,
            `尾帧接力必须由用户确认（role='user'），拒绝来自 '${confRole || 'unknown'}' 的确认`,
            { toSegmentId: currId, role: confRole || 'unknown' },
          );
        }
        status = 'broken';
        mode = 'independent';
        breakReason = evaluation.breakReason;
        breakReasonLabel = evaluation.breakReasonLabel;
        warnings.push(
          makeDiagnostic(
            'RELAY_BLOCKED_BY_DISALLOWED_BOUNDARY',
            'warning',
            `段 ${currId} 不可启用尾帧接力：${evaluation.breakReasonLabel}`,
            { fromSegmentId: prevId, toSegmentId: currId, breakReason: evaluation.breakReason },
          ),
        );
      } else {
        const applied = confirmTailFrameRelay(evaluation, confirmation);
        mode = applied.mode;
        status = applied.status;
        breakReason = applied.breakReason;
        breakReasonLabel = applied.breakReasonLabel;
        fallbackStrategy = applied.fallbackStrategy;
        downgradedFrom = applied.downgradedFrom || null;
        appliedConfirmation = applied.confirmation;
        activeTailFrame = applied.tailFrame;
        warnings.splice(0, warnings.length, ...applied.warnings);
      }
    } else if (explicitlyRequested) {
      if (evaluation.decision === 'disallowed') {
        status = 'broken';
        breakReason = evaluation.breakReason;
        breakReasonLabel = evaluation.breakReasonLabel;
      } else if (evaluation.decision === 'not_recommended') {
        status = 'broken';
        breakReason = BREAK_REASONS.WIDE_SHOT_NOT_RECOMMENDED;
        breakReasonLabel = BREAK_REASON_LABELS.WIDE_SHOT_NOT_RECOMMENDED;
      } else if (!evaluation.tailFrameAvailable) {
        status = 'blocked_downgraded';
        downgradedFrom = 'relay';
        breakReason = BREAK_REASONS.MISSING_TAIL_FRAME;
        breakReasonLabel = BREAK_REASON_LABELS.MISSING_TAIL_FRAME;
        warnings.push(
          makeDiagnostic(
            'MISSING_TAIL_FRAME_DOWNGRADED',
            'error',
            `段 ${currId} 请求尾帧接力但上一段尾帧缺失，已阻断并降级为独立生成`,
            { fromSegmentId: prevId, toSegmentId: currId },
          ),
        );
      } else {
        status = 'pending_confirmation';
        breakReason = BREAK_REASONS.AWAITING_USER_CONFIRMATION;
        breakReasonLabel = BREAK_REASON_LABELS.AWAITING_USER_CONFIRMATION;
      }
    } else {
      // 未请求、未确认：严格保持默认独立生成
      mode = 'independent';
      if (evaluation.decision === 'recommended') {
        status = 'pending_confirmation';
        breakReason = evaluation.tailFrameAvailable
          ? BREAK_REASONS.AWAITING_USER_CONFIRMATION
          : BREAK_REASONS.MISSING_TAIL_FRAME;
        breakReasonLabel = evaluation.tailFrameAvailable
          ? BREAK_REASON_LABELS.AWAITING_USER_CONFIRMATION
          : BREAK_REASON_LABELS.MISSING_TAIL_FRAME;
      } else if (evaluation.decision === 'disallowed') {
        status = i === 0 ? 'independent' : 'broken';
        breakReason = evaluation.breakReason;
        breakReasonLabel = evaluation.breakReasonLabel;
      } else {
        status = 'independent';
        breakReason = evaluation.breakReason;
        breakReasonLabel = evaluation.breakReasonLabel;
      }
    }

    // 真实槽位绑定：仅当 mode === 'relay' 且有真实尾帧时才把上一段尾帧绑为 {{ref 1}}
    const baseAssets = Array.isArray(assetsBySegment[currId])
      ? assetsBySegment[currId]
      : Array.isArray(curr.assets)
        ? curr.assets
        : [];

    let slotBinding = null;
    if (baseAssets.length > 0 || (mode === 'relay' && activeTailFrame)) {
      const mergedAssets = [];
      const tailId = activeTailFrame ? activeTailFrame.id : null;
      if (mode === 'relay' && activeTailFrame) {
        mergedAssets.push({
          id: activeTailFrame.id,
          name: activeTailFrame.name,
          role: 'tail_frame',
          kind: 'image',
          usageMode: 'first_frame',
          uri: activeTailFrame.uri,
          aspectRatio: activeTailFrame.aspectRatio,
          sourceSegmentId: activeTailFrame.sourceSegmentId,
          ready: true,
          status: 'ready',
        });
      }
      for (const a of baseAssets) {
        if (!isPlainObject(a)) {
          throw new TailFrameRelayError(
            TAIL_FRAME_ERROR_CODES.INVALID_INPUT,
            `段 ${currId} 的素材项必须是对象`,
          );
        }
        const aId = cleanString(a.id || a.assetId);
        // 若传入资产里已包含同一尾帧 ID，避免重复绑定
        if (tailId && aId && aId === tailId) continue;
        // 非接力模式下禁止静默保留伪造的 tail_frame 槽位
        const normalizedRole = normalizeRole(a.role || a.purpose || a.type);
        if (mode !== 'relay' && normalizedRole === 'tail_frame') {
          warnings.push(
            makeDiagnostic(
              'UNBOUND_TAIL_FRAME_SKIPPED',
              'warning',
              `段 ${currId} 处于独立生成模式，已跳过未生效的 tail_frame 素材绑定`,
              { toSegmentId: currId, assetId: aId || undefined },
            ),
          );
          continue;
        }
        mergedAssets.push(a);
      }

      slotBinding = bindReferenceSlots(mergedAssets, {
        strictAssetCount: options.strictAssetCount === true,
        hardCap: options.hardCap,
        targetAspectRatio: cleanString(curr.aspectRatio || options.targetAspectRatio),
      });
    }

    // 维护接力链与断点
    if (mode === 'relay' && currentChain) {
      currentChain.segmentIds.push(currId);
    } else {
      currentChain = {
        chainIndex: chains.length + 1,
        segmentIds: [currId],
      };
      chains.push(currentChain);

      if (i > 0) {
        breaks.push({
          fromSegmentId: prevId,
          toSegmentId: currId,
          reasonCode: breakReason,
          reasonLabel: breakReasonLabel,
          status,
          decision: evaluation.decision,
          sceneChanged: evaluation.sceneChanged,
          sceneChangeReasons: evaluation.sceneChangeReasons,
          jointScale: evaluation.jointScale,
          tailFrameAvailable: evaluation.tailFrameAvailable,
          fallbackStrategy,
          ...(downgradedFrom ? { downgradedFrom } : {}),
        });
      }
    }

    segmentResults.push({
      index: i,
      segmentId: currId,
      fromSegmentId: prevId,
      mode,
      status,
      decision: evaluation.decision,
      decisionLabel: evaluation.decisionLabel,
      recommended: evaluation.recommended,
      isDefault: mode === 'independent' && !confirmation && !explicitlyRequested,
      sceneChanged: evaluation.sceneChanged,
      jointScale: evaluation.jointScale,
      tailFrameAvailable: evaluation.tailFrameAvailable,
      tailFrame: activeTailFrame,
      breakReason,
      breakReasonLabel,
      fallbackStrategy,
      ...(downgradedFrom ? { downgradedFrom } : {}),
      confirmation: appliedConfirmation,
      slotBinding,
      warnings,
    });
  }

  const finalChains = chains.map((c) => ({
    chainIndex: c.chainIndex,
    chainId: `C${c.chainIndex}`,
    segmentIds: c.segmentIds,
    length: c.segmentIds.length,
    isRelayed: c.segmentIds.length > 1,
  }));

  const relayedCount = segmentResults.filter((s) => s.mode === 'relay').length;
  const independentCount = segmentResults.filter((s) => s.mode === 'independent').length;
  const pendingConfirmationCount = segmentResults.filter((s) => s.status === 'pending_confirmation').length;
  const blockedDowngradedCount = segmentResults.filter((s) => s.status === 'blocked_downgraded').length;

  return deepFreeze({
    schemaVersion: TAIL_FRAME_RELAY_SCHEMA_VERSION,
    totalSegments: segmentResults.length,
    relayedCount,
    independentCount,
    pendingConfirmationCount,
    blockedDowngradedCount,
    chainCount: finalChains.length,
    breakCount: breaks.length,
    segments: segmentResults,
    chains: finalChains,
    breaks,
    summary: {
      defaultMode: 'independent',
      relayPolicy: 'conditional_non_default_user_confirmed',
      assetCountRecommended: `${ASSET_COUNT_POLICY.recommendedMin}-${ASSET_COUNT_POLICY.recommendedMax}`,
    },
  });
}

/* ---------------------------------------------------------------------------
 * 8. 接力链不变量校验
 * ------------------------------------------------------------------------- */

/**
 * 校验接力计划的不变量：
 *  - 首段不得处于接力模式
 *  - 换场边界不得处于接力模式
 *  - 接力模式必须有 role='user' 的确认记录
 *  - 接力模式必须有真实可用尾帧
 *  - 槽位编号必须从 1 连续且无重复
 */
export function validateRelayChain(plan) {
  if (!isPlainObject(plan) || !Array.isArray(plan.segments)) {
    throw new TailFrameRelayError(
      TAIL_FRAME_ERROR_CODES.INVALID_INPUT,
      'plan 必须是包含 segments 数组的对象',
    );
  }

  const errors = [];
  const warnings = [];

  for (let i = 0; i < plan.segments.length; i += 1) {
    const seg = plan.segments[i];
    const segId = cleanString(seg?.segmentId) || `S${i + 1}`;

    if (seg?.mode === 'relay') {
      if (i === 0) {
        errors.push(makeDiagnostic('FIRST_SEGMENT_RELAY_ACTIVE', 'error', `首段 ${segId} 不得启用尾帧接力`, { segmentId: segId }));
      }
      if (seg.sceneChanged === true) {
        errors.push(makeDiagnostic('SCENE_CHANGE_RELAY_ACTIVE', 'error', `段 ${segId} 发生换场，不得处于尾帧接力模式`, { segmentId: segId }));
      }
      if (!seg.confirmation || seg.confirmation.role !== 'user' || seg.confirmation.confirmed !== true) {
        errors.push(makeDiagnostic('UNCONFIRMED_RELAY_ACTIVE', 'error', `段 ${segId} 处于尾帧接力模式但缺少有效用户确认`, { segmentId: segId }));
      }
      if (seg.tailFrameAvailable !== true || !seg.tailFrame) {
        errors.push(makeDiagnostic('MISSING_TAIL_FRAME_RELAY_ACTIVE', 'error', `段 ${segId} 处于尾帧接力模式但缺少可用尾帧`, { segmentId: segId }));
      }
      if (seg.decision === 'not_recommended') {
        warnings.push(makeDiagnostic('WIDE_SHOT_RELAY_WARNING', 'warning', `段 ${segId} 为宽景接头，接力收益较小`, { segmentId: segId }));
      }
    }

    if (seg?.slotBinding && Array.isArray(seg.slotBinding.slots)) {
      const slots = seg.slotBinding.slots;
      const seenSlots = new Set();
      for (let j = 0; j < slots.length; j += 1) {
        const s = slots[j];
        if (seenSlots.has(s.slot)) {
          errors.push(makeDiagnostic('DUPLICATE_SLOT', 'error', `段 ${segId} 存在重复槽位编号 ${s.slot}`, { segmentId: segId, slot: s.slot }));
        }
        seenSlots.add(s.slot);
        if (s.slot !== j + 1) {
          errors.push(makeDiagnostic('NON_CONSECUTIVE_SLOTS', 'error', `段 ${segId} 槽位未从 1 连号（期望 ${j + 1}，实际 ${s.slot}）`, { segmentId: segId, expected: j + 1, actual: s.slot }));
        }
      }
      for (const diag of seg.slotBinding.diagnostics || []) {
        if (diag.severity === 'error') {
          errors.push({ segmentId: segId, ...diag });
        } else if (diag.severity === 'warning') {
          warnings.push({ segmentId: segId, ...diag });
        }
      }
    }
  }

  return deepFreeze({
    ok: errors.length === 0,
    errors,
    warnings,
    stats: {
      totalSegments: plan.segments.length,
      errorCount: errors.length,
      warningCount: warnings.length,
    },
  });
}

/* ---------------------------------------------------------------------------
 * 9. 可读中文接力报告
 * ------------------------------------------------------------------------- */

/**
 * 输出接力链、断点原因及每段真实槽位分工的中文报告文本。
 */
export function formatRelayReport(plan) {
  if (!isPlainObject(plan) || !Array.isArray(plan.chains) || !Array.isArray(plan.breaks)) {
    throw new TailFrameRelayError(
      TAIL_FRAME_ERROR_CODES.INVALID_INPUT,
      'plan 必须是 buildRelayChain 的返回对象',
    );
  }

  const lines = [
    `# 尾帧接力报告（共 ${plan.totalSegments} 段｜接力 ${plan.relayedCount}｜独立 ${plan.independentCount}｜待确认 ${plan.pendingConfirmationCount}｜降级阻断 ${plan.blockedDowngradedCount}）`,
    '',
    '## 接力链',
  ];

  if (plan.chains.length === 0) {
    lines.push('- （无）');
  } else {
    for (const c of plan.chains) {
      lines.push(`- ${c.chainId}：${c.segmentIds.join(' → ')}${c.isRelayed ? `（连续接力 ${c.length} 段）` : '（独立段）'}`);
    }
  }

  lines.push('', '## 断点与原因');
  if (plan.breaks.length === 0) {
    lines.push('- （无断点）');
  } else {
    for (const b of plan.breaks) {
      const extra = b.sceneChangeReasons?.length ? `（${b.sceneChangeReasons.join('；')}）` : '';
      lines.push(`- ${b.fromSegmentId} ↛ ${b.toSegmentId}：[${b.reasonCode}] ${b.reasonLabel}${extra}`);
    }
  }

  const withSlots = (plan.segments || []).filter((s) => s.slotBinding && s.slotBinding.totalCount > 0);
  if (withSlots.length > 0) {
    lines.push('', '## 真实槽位绑定与素材职责分工');
    for (const seg of withSlots) {
      const sb = seg.slotBinding;
      const budgetTag = sb.withinRecommendedRange
        ? '✓ 4–5 推荐区间'
        : sb.overRecommended
          ? '⚠ 超出建议上限 5'
          : 'ℹ 少于建议区间 4–5';
      lines.push(`### ${seg.segmentId}（${seg.mode === 'relay' ? '尾帧接力' : '独立生成'}｜${sb.totalCount} 个参考｜${budgetTag}）`);
      lines.push(sb.summaryLine);
      if (sb.scopeLine) lines.push(sb.scopeLine);
      for (const st of sb.statements) lines.push(`- ${st}`);
    }
  }

  return lines.join('\n');
}

/* ---------------------------------------------------------------------------
 * 10. mediaFrames 尾帧提取 → 接力候选自动绑定与用户确认生效（R89 P1）
 * ------------------------------------------------------------------------- */

/**
 * 将 mediaFrames 提取结果（成功或缺失/失败）转换为下一段的首帧参考接力候选。
 *
 * 不变量：
 *  1. 提取成功后自动生成接力候选，并把真实槽位 {{ref 1}}（tail_frame / first_frame）绑定到下一段候选槽位；
 *  2. 候选默认处于 pending_confirmation / mode='independent' / active=false，必须经用户确认（role='user'）才生效；
 *  3. 换场（sceneId / location / time 变化或显式断点）自动断开，不生成尾帧槽位绑定；
 *  4. 尾帧缺失/提取失败明确阻断并降级为独立生成（status='blocked_downgraded', blocked=true），绝不静默跳过或伪造首帧。
 */
export function createTailFrameRelayCandidate(extractionResult, prevSegment = {}, nextSegment = {}, options = {}) {
  const prevBase = isPlainObject(prevSegment) ? prevSegment : {};
  const nextBase = isPlainObject(nextSegment) ? nextSegment : {};
  const prevId = extractSegmentId(prevBase, 0);
  const nextId = extractSegmentId(nextBase, 1);

  const ext = isPlainObject(extractionResult) ? extractionResult : null;
  const extFailed = !ext || ext.ok === false || (typeof ext.status === 'string' && ['missing', 'failed', 'error'].includes(ext.status.toLowerCase()));
  const extUri = ext && !extFailed
    ? cleanString(ext.mediaUrl || ext.uri || ext.url || ext.relPath || ext.outputPath || ext.path || ext.dataUri || ext.filePath)
    : '';
  const tailReady = Boolean(ext && !extFailed && extUri);

  const prevWithTail = {
    ...prevBase,
    id: prevBase.id || prevBase.segmentId || prevId,
    tailFrame: tailReady
      ? {
          id: cleanString(ext.id || ext.assetId) || `${prevId}_tail_frame`,
          name: cleanString(ext.name || ext.label) || `${prevId} 尾帧`,
          uri: extUri,
          ...(cleanString(ext.mediaUrl) ? { mediaUrl: cleanString(ext.mediaUrl) } : {}),
          ...(cleanString(ext.relPath) ? { relPath: cleanString(ext.relPath) } : {}),
          ...(cleanString(ext.outputPath) ? { outputPath: cleanString(ext.outputPath) } : {}),
          ...(Number.isFinite(ext.timestampSec) ? { timestampSec: ext.timestampSec } : {}),
          ...(Number.isFinite(ext.offsetSec) ? { offsetSec: ext.offsetSec } : {}),
          aspectRatio: cleanString(ext.aspectRatio || prevBase.aspectRatio),
          width: Number.isFinite(ext.width) ? ext.width : undefined,
          height: Number.isFinite(ext.height) ? ext.height : undefined,
          sha256: cleanString(ext.sha256) || undefined,
          status: 'ready',
          ready: true,
          sourceSegmentId: prevId,
        }
      : {
          status: 'missing',
          ready: false,
          error: cleanString(ext?.error) || 'MISSING_TAIL_FRAME',
        },
  };

  const nextNormalized = {
    ...nextBase,
    id: nextBase.id || nextBase.segmentId || nextId,
  };

  const evaluation = evaluateTailFrameEligibility(prevWithTail, nextNormalized, {
    continuityGap: options.continuityGap ?? nextNormalized.continuityGap,
    forceBreak: options.forceBreak === true,
  });

  const rawNextAssets = Array.isArray(options.nextAssets)
    ? options.nextAssets
    : Array.isArray(nextNormalized.assets)
      ? nextNormalized.assets
      : [];
  const filteredNextAssets = [];
  const warnings = [...evaluation.warnings];
  const tailAssetId = evaluation.tailFrame?.id || `${prevId}_tail_frame`;

  for (const a of rawNextAssets) {
    if (!isPlainObject(a)) continue;
    const aId = cleanString(a.id || a.assetId);
    const aRole = normalizeRole(a.role || a.purpose || a.type);
    if (aId && aId === tailAssetId) continue;
    if (aRole === 'tail_frame') {
      warnings.push(
        makeDiagnostic(
          'UNBOUND_TAIL_FRAME_SKIPPED',
          'warning',
          `段 ${nextId} 待确认前不静默保留既有 tail_frame 槽位，统一由候选评估管控`,
          { toSegmentId: nextId, assetId: aId || undefined },
        ),
      );
      continue;
    }
    filteredNextAssets.push(a);
  }

  const targetAspectRatio = cleanString(options.targetAspectRatio || nextNormalized.aspectRatio);
  const bindOpts = {
    strictAssetCount: options.strictAssetCount === true,
    hardCap: options.hardCap,
    targetAspectRatio,
  };

  // 独立/生效前槽位绑定（绝不含未经确认的 tail_frame）
  const activeSlotBinding = filteredNextAssets.length > 0
    ? bindReferenceSlots(filteredNextAssets, bindOpts)
    : null;

  const extractionMeta = {
    ok: tailReady,
    error: tailReady ? null : (cleanString(ext?.error) || 'MISSING_TAIL_FRAME'),
    mediaUrl: tailReady ? (cleanString(ext.mediaUrl) || null) : null,
    relPath: tailReady ? (cleanString(ext.relPath) || null) : null,
    outputPath: tailReady ? (cleanString(ext.outputPath) || null) : null,
    timestampSec: tailReady && Number.isFinite(ext.timestampSec) ? ext.timestampSec : null,
    offsetSec: tailReady && Number.isFinite(ext.offsetSec) ? ext.offsetSec : null,
  };

  // 1) 换场 / 显式断点 / 首段：自动断开，不生成尾帧槽位候选
  if (evaluation.decision === 'disallowed') {
    return deepFreeze({
      schemaVersion: TAIL_FRAME_RELAY_SCHEMA_VERSION,
      fromSegmentId: prevId,
      toSegmentId: nextId,
      mode: 'independent',
      status: 'broken',
      active: false,
      blocked: true,
      pendingConfirmation: false,
      requiresUserConfirmation: false,
      downgradedFrom: null,
      breakReason: evaluation.breakReason,
      breakReasonLabel: evaluation.breakReasonLabel,
      fallbackStrategy: evaluation.fallbackStrategy,
      decision: evaluation.decision,
      sceneChanged: evaluation.sceneChanged,
      sceneChangeReasons: evaluation.sceneChangeReasons,
      tailFrameAvailable: evaluation.tailFrameAvailable,
      tailFrame: null,
      tailFrameSlot: null,
      candidateSlotBinding: activeSlotBinding,
      effectiveSlotBinding: activeSlotBinding,
      extraction: extractionMeta,
      evaluation,
      confirmation: null,
      warnings,
    });
  }

  // 2) 尾帧缺失/提取失败：明确阻断并降级为独立生成，不静默跳过、不伪造首帧参考
  if (!tailReady || !evaluation.tailFrameAvailable || !evaluation.tailFrame) {
    warnings.push(
      makeDiagnostic(
        'MISSING_TAIL_FRAME_DOWNGRADED',
        'error',
        `尾帧缺失（${extractionMeta.error || evaluation.tailFrameReason}），已明确阻断接力并降级为独立生成，不静默跳过`,
        { fromSegmentId: prevId, toSegmentId: nextId },
      ),
    );
    return deepFreeze({
      schemaVersion: TAIL_FRAME_RELAY_SCHEMA_VERSION,
      fromSegmentId: prevId,
      toSegmentId: nextId,
      mode: 'independent',
      status: 'blocked_downgraded',
      active: false,
      blocked: true,
      pendingConfirmation: false,
      requiresUserConfirmation: false,
      downgradedFrom: 'relay',
      breakReason: BREAK_REASONS.MISSING_TAIL_FRAME,
      breakReasonLabel: BREAK_REASON_LABELS.MISSING_TAIL_FRAME,
      fallbackStrategy: 'rewrite_lighting_and_geometry',
      decision: evaluation.decision,
      sceneChanged: false,
      sceneChangeReasons: [],
      tailFrameAvailable: false,
      tailFrame: null,
      tailFrameSlot: null,
      candidateSlotBinding: activeSlotBinding,
      effectiveSlotBinding: activeSlotBinding,
      extraction: extractionMeta,
      evaluation,
      confirmation: null,
      warnings,
    });
  }

  // 3) 真实尾帧可用：构造 {{ref 1}} 首帧参考候选槽位（未确认前 active=false, mode='independent'）
  const tailAsset = {
    id: evaluation.tailFrame.id,
    name: evaluation.tailFrame.name,
    role: 'tail_frame',
    kind: 'image',
    usageMode: 'first_frame',
    uri: evaluation.tailFrame.uri,
    ...(evaluation.tailFrame.mediaUrl ? { mediaUrl: evaluation.tailFrame.mediaUrl } : {}),
    ...(evaluation.tailFrame.relPath ? { relPath: evaluation.tailFrame.relPath } : {}),
    ...(evaluation.tailFrame.outputPath ? { outputPath: evaluation.tailFrame.outputPath } : {}),
    ...(evaluation.tailFrame.aspectRatio ? { aspectRatio: evaluation.tailFrame.aspectRatio } : {}),
    sourceSegmentId: prevId,
    ready: true,
    status: 'ready',
  };

  const candidateSlotBinding = bindReferenceSlots([tailAsset, ...filteredNextAssets], bindOpts);
  const rawTailSlot = candidateSlotBinding.slots.find((s) => s.role === 'tail_frame') || null;
  const tailFrameSlot = rawTailSlot
    ? {
        ...rawTailSlot,
        active: false,
        pendingConfirmation: true,
        targetSegmentId: nextId,
      }
    : null;

  const isWide = evaluation.decision === 'not_recommended';
  return deepFreeze({
    schemaVersion: TAIL_FRAME_RELAY_SCHEMA_VERSION,
    fromSegmentId: prevId,
    toSegmentId: nextId,
    mode: 'independent',
    status: isWide ? 'independent' : 'pending_confirmation',
    active: false,
    blocked: false,
    pendingConfirmation: !isWide,
    requiresUserConfirmation: true,
    downgradedFrom: null,
    breakReason: isWide ? BREAK_REASONS.WIDE_SHOT_NOT_RECOMMENDED : BREAK_REASONS.AWAITING_USER_CONFIRMATION,
    breakReasonLabel: isWide ? BREAK_REASON_LABELS.WIDE_SHOT_NOT_RECOMMENDED : BREAK_REASON_LABELS.AWAITING_USER_CONFIRMATION,
    fallbackStrategy: evaluation.fallbackStrategy,
    decision: evaluation.decision,
    sceneChanged: false,
    sceneChangeReasons: [],
    tailFrameAvailable: true,
    tailFrame: evaluation.tailFrame,
    tailFrameSlot,
    candidateSlotBinding,
    effectiveSlotBinding: activeSlotBinding,
    extraction: extractionMeta,
    evaluation,
    confirmation: null,
    warnings,
  });
}

/**
 * 执行尾帧接力候选确认：复用 confirmTailFrameRelay 的全部用户门控与防自批规则。
 * 只有 role='user' 且 confirmed=true 且无换场/缺失阻断时，候选槽位 {{ref 1}} 才转为 active=true。
 */
export function applyTailFrameRelayCandidate(candidate, confirmation = {}) {
  if (!isPlainObject(candidate) || !isPlainObject(candidate.evaluation)) {
    throw new TailFrameRelayError(
      TAIL_FRAME_ERROR_CODES.INVALID_INPUT,
      'candidate 必须是 createTailFrameRelayCandidate 的返回对象',
    );
  }

  const applied = confirmTailFrameRelay(candidate.evaluation, confirmation);
  const activated = applied.mode === 'relay' && applied.status === 'relayed' && Boolean(candidate.tailFrameSlot);
  const activeTailSlot = activated
    ? { ...candidate.tailFrameSlot, active: true, pendingConfirmation: false }
    : null;

  return deepFreeze({
    ...candidate,
    mode: applied.mode,
    status: applied.status,
    active: activated,
    blocked: applied.status === 'blocked_downgraded',
    pendingConfirmation: false,
    downgradedFrom: applied.downgradedFrom || null,
    breakReason: applied.breakReason,
    breakReasonLabel: applied.breakReasonLabel,
    fallbackStrategy: applied.fallbackStrategy,
    tailFrame: activated ? applied.tailFrame : null,
    tailFrameSlot: activeTailSlot,
    effectiveSlotBinding: activated ? candidate.candidateSlotBinding : candidate.effectiveSlotBinding,
    confirmation: applied.confirmation,
    warnings: [...(applied.warnings || [])],
  });
}

/**
 * Typed referenceOrder 协议与 {{ref N}} / [图N] 槽位硬校验（无供应商白名单，Flow/Gemini 等同等生效）。
 */
export const REFERENCE_ORDER_TYPES = Object.freeze([
  'image',
  'video',
  'audio',
  'tail_frame',
  'character',
  'scene',
  'prop',
  'storyboard',
  'style',
  'motion_video',
  'blocking_map',
]);

const REF_ORDER_TYPE_SET = new Set(REFERENCE_ORDER_TYPES);
const REF_ORDER_TYPE_ALIAS = Object.freeze({
  character_card: 'character',
  scene_card: 'scene',
  prop_card: 'prop',
  turnaround_4: 'image',
  anchor_grid: 'image',
  last_frame: 'tail_frame',
  first_frame: 'tail_frame',
  voice: 'audio',
  bgm: 'audio',
  sfx: 'audio',
  img: 'image',
  vid: 'video',
  aud: 'audio',
});

function hasRealBindingValue(val) {
  return typeof val === 'string' && val.trim().length > 0;
}

function isUrlLike(str) {
  return /^(?:https?:|data:|blob:|\/api\/)/i.test(str);
}

function isPathLike(str) {
  return /[\\/]|\.(?:png|jpe?g|webp|gif|mp4|mov|webm|wav|mp3|ogg|flac)$/i.test(str);
}

export function hasRealReferenceBinding(entry) {
  if (!isPlainObject(entry)) return false;
  // Require at least one real locator; an isolated synthetic `id` is NOT a real binding.
  return (
    hasRealBindingValue(entry.path)
    || hasRealBindingValue(entry.url)
    || hasRealBindingValue(entry.mediaUrl)
    || hasRealBindingValue(entry.relPath)
    || hasRealBindingValue(entry.uri)
    || hasRealBindingValue(entry.outputPath)
  );
}

/**
 * 将入参 referenceOrder（或旧版 references 数组）标准化为保留索引位置、带类型与 bound 标记的数组。
 * 注意：绝不静默 filter/丢弃空位，防止槽位下标错位。
 */
export function normalizeReferenceOrder(rawOrder, fallbackReferences = []) {
  const sourceIsExplicit = Array.isArray(rawOrder);
  const src = sourceIsExplicit
    ? rawOrder
    : (Array.isArray(fallbackReferences) ? fallbackReferences : []);
  const typeErrors = [];
  const entries = src.map((item, idx) => {
    const slot = idx + 1;
    if (isPlainObject(item)) {
      const rawType = cleanString(item.type || item.kind || '').toLowerCase();
      let type = 'image';
      let typeValid = true;
      if (rawType) {
        if (REF_ORDER_TYPE_SET.has(rawType)) {
          type = rawType;
        } else if (REF_ORDER_TYPE_ALIAS[rawType]) {
          type = REF_ORDER_TYPE_ALIAS[rawType];
        } else {
          type = rawType;
          typeValid = false;
          typeErrors.push({
            code: 'INVALID_REFERENCE_ORDER_TYPE',
            index: slot,
            type: rawType,
            message: `referenceOrder[${idx}] 的 type「${rawType}」非法，允许类型：${REFERENCE_ORDER_TYPES.join(', ')}`,
          });
        }
      }
      const id = hasRealBindingValue(item.id)
        ? item.id.trim()
        : (hasRealBindingValue(item.nodeId) ? item.nodeId.trim() : '');
      const refPath = hasRealBindingValue(item.path) ? item.path.trim() : '';
      const url = hasRealBindingValue(item.url)
        ? item.url.trim()
        : (hasRealBindingValue(item.imageUrl) ? item.imageUrl.trim() : '');
      const uri = hasRealBindingValue(item.uri) ? item.uri.trim() : '';
      const mediaUrl = hasRealBindingValue(item.mediaUrl) ? item.mediaUrl.trim() : '';
      const relPath = hasRealBindingValue(item.relPath) ? item.relPath.trim() : '';
      const outputPath = hasRealBindingValue(item.outputPath) ? item.outputPath.trim() : '';
      const sha256 = hasRealBindingValue(item.sha256) ? item.sha256.trim() : '';
      const name = cleanString(item.name || item.slot || item.label || item.title || '');
      const role = cleanString(item.role || '');
      const tag = cleanString(item.tag || '');
      return {
        index: slot,
        type,
        ...(role ? { role } : {}),
        ...(id ? { id } : {}),
        ...(refPath ? { path: refPath } : {}),
        ...(url ? { url } : {}),
        ...(uri ? { uri } : {}),
        ...(mediaUrl ? { mediaUrl } : {}),
        ...(relPath ? { relPath } : {}),
        ...(outputPath ? { outputPath } : {}),
        ...(sha256 ? { sha256 } : {}),
        ...(cleanString(item.dataUri) ? { dataUri: cleanString(item.dataUri) } : {}),
        ...(cleanString(item.mimeType) ? { mimeType: cleanString(item.mimeType) } : {}),
        ...(name ? { name } : {}),
        ...(tag ? { tag } : {}),
        bound: Boolean(id || refPath || url || uri || mediaUrl || relPath || outputPath),
        typeValid,
      };
    }
    if (typeof item === 'string') {
      const s = item.trim();
      if (!s) {
        return { index: slot, type: 'image', bound: false, typeValid: true, empty: true };
      }
      if (isUrlLike(s)) {
        return { index: slot, type: 'image', url: s, bound: true, typeValid: true };
      }
      if (isPathLike(s)) {
        return { index: slot, type: 'image', path: s, bound: true, typeValid: true };
      }
      if (s.startsWith('@') && !sourceIsExplicit) {
        return { index: slot, type: 'image', name: s, bound: false, typeValid: true };
      }
      return { index: slot, type: 'image', id: s, bound: true, typeValid: true };
    }
    return { index: slot, type: 'image', bound: false, typeValid: true, empty: true };
  });

  return {
    explicit: sourceIsExplicit,
    entries,
    typeErrors,
  };
}

/**
 * 提取提示词中的所有数值型 {{ref N}} 与 [图N] 槽位引用。
 * 泛指占位符（如 {{ref N}} / [图N]）不计入数值越界检查。
 */
export function extractPromptReferenceSlots(promptText = '') {
  const src = typeof promptText === 'string' ? promptText : String(promptText ?? '');
  const slots = [];
  const mustacheRe = /\{\{\s*ref\s+(-?\d+)\s*\}\}/gi;
  let m;
  while ((m = mustacheRe.exec(src)) !== null) {
    slots.push({
      raw: m[0],
      kind: 'mustache_ref',
      index: Number(m[1]),
      position: m.index,
    });
  }
  const bracketRe = /\[\s*图\s*(-?\d+)\s*\]/g;
  while ((m = bracketRe.exec(src)) !== null) {
    slots.push({
      raw: m[0],
      kind: 'bracket_tu',
      index: Number(m[1]),
      position: m.index,
    });
  }
  slots.sort((a, b) => a.position - b.position);
  return slots;
}

/**
 * 服务端硬校验：finalPrompt 中每个 {{ref N}} 与 [图N] 必须在 referenceOrder[N-1] 中存在
 * 且拥有真实非空 id / path / url 绑定。
 * 无引用时不要求 referenceOrder；有 references 但 prompt 无槽位时不误拒。
 * 不按供应商白名单区别对待（Flow / Gemini / 任意 executor 同等校验）。
 */
export function validateReferenceOrderSlots(promptText = '', rawOrder = undefined, opts = {}) {
  const fallbackRefs = Array.isArray(opts.references) ? opts.references : [];
  const normalized = normalizeReferenceOrder(rawOrder, fallbackRefs);
  const slots = extractPromptReferenceSlots(promptText);
  const violations = [...normalized.typeErrors];

  for (const slot of slots) {
    if (!Number.isInteger(slot.index) || slot.index < 1) {
      violations.push({
        code: 'REF_SLOT_OUT_OF_RANGE',
        slot: slot.raw,
        kind: slot.kind,
        index: slot.index,
        available: normalized.entries.length,
        message: `引用槽位 ${slot.raw} 非法：下标必须为 >= 1 的正整数（当前 referenceOrder 长度 ${normalized.entries.length}）`,
      });
      continue;
    }
    if (slot.index > normalized.entries.length) {
      violations.push({
        code: 'REF_SLOT_OUT_OF_RANGE',
        slot: slot.raw,
        kind: slot.kind,
        index: slot.index,
        available: normalized.entries.length,
        message: `引用槽位 ${slot.raw} 越界：需要第 ${slot.index} 个参考附件，但仅绑定了 ${normalized.entries.length} 个`,
      });
      continue;
    }
    const entry = normalized.entries[slot.index - 1];
    if (!entry || !entry.bound) {
      violations.push({
        code: 'REF_SLOT_UNBOUND',
        slot: slot.raw,
        kind: slot.kind,
        index: slot.index,
        available: normalized.entries.length,
        entry: entry || null,
        message: `引用槽位 ${slot.raw} 未真实绑定：referenceOrder[${slot.index - 1}] 缺少有效 id/path/url`,
      });
    }
  }

  if (violations.length > 0) {
    const primary = violations[0];
    return {
      ok: false,
      error: primary.code,
      code: primary.code,
      message: primary.message,
      slots,
      referenceOrder: normalized.entries,
      explicitReferenceOrder: normalized.explicit,
      violations,
    };
  }

  return {
    ok: true,
    error: null,
    code: null,
    message: null,
    slots,
    referenceOrder: normalized.entries,
    explicitReferenceOrder: normalized.explicit,
    violations: [],
  };
}
