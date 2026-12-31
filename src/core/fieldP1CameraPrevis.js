/**
 * ReelNode - src/core/fieldP1CameraPrevis.js
 * 字段分镜 P1-B：机位物理 / P4.5 预演故事板 / 空间色彩与场景路由。
 * 纯函数、零依赖、确定性判定，不调用模型；报告为中文。
 *
 * 规则提炼来源（只读文本提炼规则，零抄码，2026-12-27）：
 *  - 差距清单第 7 项：物理 4 公理（实体守恒/方位归属/机位可达/时间因果）、
 *    情绪锚点锁 80% 核心组合、机位预算（侧 45° 默认、平视 ≤30%、
 *    荷兰角 ≤1/集、大仰/大俯各 ≤3）、影像基底禁忌（3D 禁特写平视正面、
 *    2D 同场机位 ≤2 种、真人激进机位配额 1/3）。
 *  - 第 8 项：P4.5 预演故事板段级 CLEAN_GRID（格数=镜数）、七态相位
 *    （起势/过程/接触/顶点/结果/反应/出口）、出口帧六项
 *    （人物/手位/道具状态/光影/轴线/未完成动作）=下段入口帧、
 *    SHOT_TEXT 俯视走位卡。
 *  - 第 9 项后半：空间类型 S1-S4/O1-O2/X（面积/层高）、题材色彩桶
 *    G1-G7 与色温一致性。
 *  - 第 10 项：文戏/打戏 combat/玄幻 xuanhuan 路由、长对白关系镜
 *    C17b（对白镜 ≥6 且摆位 ≥2 人须有过肩或同框关系镜）、
 *    群像行为层最小约束（背景人物须有自己的事务、禁抢戏）。
 *
 * 输入 segment 字段（全部可选，宽容别名，缺字段不臆造）：
 *  { id, sceneId|location, styleBase|画风基底, emotion|情绪,
 *    shotScale|size|景别, cameraAngle|angle|机位, pitchDeg, rollDeg,
 *    azimuthDeg, facing|朝向, movement|运镜,
 *    physics: { entityConservation|实体守恒, orientationOwnership|方位归属,
 *               cameraReachable|机位可达, temporalCausality|时间因果 },
 *    shots: [{ id, shotScale, cameraAngle, shotType|type, dialogue,
 *              isAction|action, phases|actionPhases, ... }],
 *    space: { areaSqm|面积, ceilingHeightM|层高, indoor, outdoor,
 *             enclosed|半封闭, special|异空间 },
 *    genre|题材, colorBucket, colorTempK|色温, saturation|饱和度,
 *    dialogueShotCount|dialogueLines, characters: [{ name, ... }],
 *    relationShot|hasRelationShot,
 *    crowd|backgroundCharacters: [{ name, behavior|task|事务,
 *                                   stealFocus|抢戏 }],
 *    blocking: { characters: [{ name, x, y, facing }],
 *                camera: { x, y }, axis },
 *    entryFrame|exitFrame: { 人物, 手位, 道具状态, 光影, 轴线, 未完成动作 },
 *    tags|route|sceneType, description|note }
 */

export const FIELD_P1_SCHEMA_VERSION = '1.0.0';

export const FIELD_P1_CATEGORIES = Object.freeze([
  'physics_axiom',
  'camera_budget',
  'style_taboo',
  'previs_board',
  'space_color',
  'scene_route',
  'dialogue_relation',
  'crowd_behavior',
]);

export const FIELD_P1_CATEGORY_LABELS = Object.freeze({
  physics_axiom: '物理公理',
  camera_budget: '机位预算',
  style_taboo: '画风基底禁忌',
  previs_board: 'P4.5预演故事板',
  space_color: '空间色彩',
  scene_route: '场景路由',
  dialogue_relation: '长对白关系镜C17b',
  crowd_behavior: '群像行为层',
});

// ---------------------------------------------------------------- 工具
function isSide45Azimuth(az) {
  if (az == null) return false;
  const norm = ((az % 360) + 360) % 360;
  return [45, 135, 225, 315].some((t) => Math.abs(norm - t) <= 15);
}
function cleanStr(v) {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}
function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function asArray(v) {
  return Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : [];
}
function segLabel(seg, idx) {
  return cleanStr(seg?.id || seg?.shotId || seg?.segmentId) || `S${idx + 1}`;
}
function sceneKey(seg) {
  return cleanStr(seg?.sceneId || seg?.location || seg?.scene);
}
function issue(list, category, severity, segmentId, message, suggestion) {
  list.push(Object.freeze({
    category,
    categoryLabel: FIELD_P1_CATEGORY_LABELS[category],
    severity,
    segmentId: segmentId || '',
    message,
    suggestion: suggestion || '',
  }));
}
function summarize(issues, extra = {}) {
  const byCategory = {};
  for (const cat of FIELD_P1_CATEGORIES) byCategory[cat] = { error: 0, warning: 0 };
  let errorCount = 0; let warningCount = 0;
  for (const it of issues) {
    if (byCategory[it.category]) byCategory[it.category][it.severity] += 1;
    if (it.severity === 'error') errorCount += 1; else warningCount += 1;
  }
  return Object.freeze({
    schemaVersion: FIELD_P1_SCHEMA_VERSION,
    ok: errorCount === 0,
    errorCount,
    warningCount,
    byCategory: Object.freeze(byCategory),
    issues: Object.freeze(issues),
    ...extra,
  });
}

// ================================================================ 1. 机位物理

export const PHYSICS_AXIOMS = Object.freeze([
  Object.freeze({ key: 'entityConservation', label: '实体守恒', aliases: Object.freeze(['实体守恒', 'entity_conservation']), hint: '实体不得凭空出现/消失，数量与身份跨镜守恒' }),
  Object.freeze({ key: 'orientationOwnership', label: '方位归属', aliases: Object.freeze(['方位归属', 'orientation_ownership']), hint: '左右/前后方位归属明确，不镜像翻转' }),
  Object.freeze({ key: 'cameraReachable', label: '机位可达', aliases: Object.freeze(['机位可达', 'camera_reachable']), hint: '机位在物理空间内可达，不穿墙、不悬空' }),
  Object.freeze({ key: 'temporalCausality', label: '时间因果', aliases: Object.freeze(['时间因果', 'temporal_causality']), hint: '动作与状态变化服从时间先后与因果' }),
]);

export const CAMERA_BUDGET = Object.freeze({
  eyeLevelMaxRatio: 0.3, // 常规平视 ≤30%
  dutchMaxPerEpisode: 1, // 荷兰角 ≤1/集
  extremeLowMax: 3, // 大仰 ≤3
  extremeHighMax: 3, // 大俯 ≤3
  side45MinRatio: 0.25, // 侧45°为默认机位，占比过低 warning
  minClassifiedForRatio: 4, // 可分类镜数不足时不判占比，避免小样本噪声
  liveAggressiveMaxRatio: 1 / 3, // 真人基底激进机位配额 1/3（提示）
  twoDSceneAngleMax: 2, // 2D 同场机位种类 ≤2
});

const ANGLE_PATTERNS = [
  ['dutch', /(荷兰角|倾斜机位|dutch|canted)/i],
  ['extremeLow', /(大仰|极低机位|extreme[\s-]?low|worm)/i],
  ['extremeHigh', /(大俯|鸟瞰|极高机位|extreme[\s-]?high|bird)/i],
  ['side45', /(侧\s*45|45\s*度侧|side[\s-]?45|three[\s-]?quarter)/i],
  ['eyeLevel', /(平视|eye[\s-]?level)/i],
  ['low', /(仰拍|低机位|low[\s-]?angle)/i],
  ['high', /(俯拍|高机位|high[\s-]?angle)/i],
  ['front', /(正面|正打|front)/i],
  ['side', /(侧面|侧拍|profile|side)/i],
  ['back', /(背面|背拍|over[\s-]?back)/i],
];

export const CAMERA_ANGLE_LABELS = Object.freeze({
  eyeLevel: '平视', side45: '侧45°', dutch: '荷兰角',
  extremeLow: '大仰', extremeHigh: '大俯',
  low: '仰拍', high: '俯拍', front: '正面', side: '侧面', back: '背面',
  unknown: '未标注',
});

/**
 * 把一镜的机位归类。优先文字标注，其次 pitchDeg/rollDeg/azimuthDeg。
 * pitchDeg>0 为仰拍（机位低于主体向上），rollDeg 为画面倾斜。
 */
export function classifyCameraAngle(shot = {}) {
  const text = cleanStr(shot.cameraAngle || shot.angle || shot.机位 || shot.camera);
  for (const [key, re] of ANGLE_PATTERNS) {
    if (text && re.test(text)) return key;
  }
  const roll = num(shot.rollDeg);
  if (roll != null && Math.abs(roll) >= 8) return 'dutch';
  const pitch = num(shot.pitchDeg);
  if (pitch != null) {
    if (pitch >= 30) return 'extremeLow';
    if (pitch <= -30) return 'extremeHigh';
    if (Math.abs(pitch) <= 10) {
      const az = num(shot.azimuthDeg);
      if (isSide45Azimuth(az)) return 'side45';
      return 'eyeLevel';
    }
    return pitch > 0 ? 'low' : 'high';
  }
  const az = num(shot.azimuthDeg);
  if (isSide45Azimuth(az)) return 'side45';
  return 'unknown';
}

const CLOSE_SCALE_RE = /(特写|close)/i;
export function isCloseUp(shot = {}) {
  return CLOSE_SCALE_RE.test(cleanStr(shot.shotScale || shot.size || shot.shotSize || shot.景别));
}
export function isFrontFacing(shot = {}) {
  const text = cleanStr(shot.facing || shot.朝向 || shot.cameraAngle || shot.angle || shot.机位);
  if (/(正面|正对镜头|front)/i.test(text)) return true;
  const az = num(shot.azimuthDeg);
  return az != null && Math.abs(az) <= 10;
}

export function normalizeStyleBase(v) {
  const s = cleanStr(v).toLowerCase();
  if (!s) return '';
  if (/(^|[^a-z])3d|三维|cg/.test(s)) return '3d';
  if (/(^|[^a-z])2d|二维|手绘|番剧/.test(s)) return '2d';
  if (/真人|实拍|live/.test(s)) return 'live';
  if (/水墨|国风|ink/.test(s)) return 'ink';
  return s;
}
function styleBaseOf(seg, opts) {
  return normalizeStyleBase(seg?.styleBase || seg?.画风基底 || seg?.style || opts?.styleBase);
}

/** 展开一集的全部镜头：段有 shots 用 shots，否则段本身算一镜。 */
export function shotsOfEpisode(segments = []) {
  const out = [];
  asArray(segments).forEach((seg, i) => {
    const shots = asArray(seg.shots);
    if (shots.length) {
      shots.forEach((shot, j) => out.push({
        seg, segIndex: i, shot, shotIndex: j,
        id: cleanStr(shot.id || shot.shotId) || `${segLabel(seg, i)}-${j + 1}`,
      }));
    } else {
      out.push({ seg, segIndex: i, shot: seg, shotIndex: 0, id: segLabel(seg, i) });
    }
  });
  return out;
}

function physicsFlagsOf(seg) {
  const src = (seg && typeof seg.physics === 'object' && seg.physics) || seg || {};
  const flags = {};
  for (const ax of PHYSICS_AXIOMS) {
    let v = src[ax.key];
    if (v === undefined) {
      for (const alias of ax.aliases) {
        if (src[alias] !== undefined) { v = src[alias]; break; }
      }
    }
    if (v !== undefined) flags[ax.key] = v;
  }
  return flags;
}

/**
 * 机位物理校验：4 公理自检 + 机位预算 + 画风基底禁忌。
 * opts: { styleBase, budget: {…覆盖 CAMERA_BUDGET} }
 */
export function validateCameraPhysics(segments = [], opts = {}) {
  const segs = asArray(segments);
  const budget = { ...CAMERA_BUDGET, ...(opts.budget || {}) };
  const issues = [];
  const shots = shotsOfEpisode(segs);

  // 4 公理：输入标记为 false 即 error（段级与镜级都查）
  const checkAxioms = (holder, id) => {
    const flags = physicsFlagsOf(holder);
    for (const ax of PHYSICS_AXIOMS) {
      if (flags[ax.key] === false) {
        issue(issues, 'physics_axiom', 'error', id,
          `物理公理「${ax.label}」自检未通过（标记为 false）`,
          ax.hint);
      }
    }
  };
  segs.forEach((seg, i) => checkAxioms(seg, segLabel(seg, i)));
  for (const { seg, shot, id } of shots) {
    if (shot !== seg) checkAxioms(shot, id);
  }

  // 机位可达的派生检查：S1/S2 小空间禁大远景/远景/鸟瞰（层高不足、退不开）
  for (const { seg, shot, id } of shots) {
    const space = shot.space || seg.space;
    if (!space) continue;
    const cls = classifySpace(space);
    if (cls.code === 'S1' || cls.code === 'S2') {
      const scale = cleanStr(shot.shotScale || shot.size || shot.景别);
      const angle = classifyCameraAngle(shot);
      if (/(大远景|远景|extreme[\s-]?wide|wide)/i.test(scale) || angle === 'extremeHigh') {
        issue(issues, 'physics_axiom', 'error', id,
          `${cls.code} 小空间（${cls.label}）使用${angle === 'extremeHigh' ? '大俯/鸟瞰' : `「${scale}」`}，机位不可达`,
          '小空间改全景/中景，俯拍降级为 30°-45° 并找到真实高点');
      }
    }
  }

  // 机位预算
  const counts = {};
  for (const { shot } of shots) {
    const a = classifyCameraAngle(shot);
    counts[a] = (counts[a] || 0) + 1;
  }
  const classified = shots.length - (counts.unknown || 0);
  const ratio = (n) => (classified > 0 ? n / classified : 0);
  if ((counts.dutch || 0) > budget.dutchMaxPerEpisode) {
    issue(issues, 'camera_budget', 'error', '',
      `荷兰角 ${counts.dutch} 镜，超过 ≤${budget.dutchMaxPerEpisode}/集`,
      '荷兰角只留给失衡/崩溃的情绪顶点，其余改侧45°');
  }
  if ((counts.extremeLow || 0) > budget.extremeLowMax) {
    issue(issues, 'camera_budget', 'error', '',
      `大仰 ${counts.extremeLow} 镜，超过 ≤${budget.extremeLowMax}`,
      '大仰须由情绪买单（压迫/崇拜），常规仰拍降级为低机位');
  }
  if ((counts.extremeHigh || 0) > budget.extremeHighMax) {
    issue(issues, 'camera_budget', 'error', '',
      `大俯 ${counts.extremeHigh} 镜，超过 ≤${budget.extremeHighMax}`,
      '大俯须有真实高点，常规俯拍降级为高机位');
  }
  if (classified >= budget.minClassifiedForRatio) {
    if (ratio(counts.eyeLevel || 0) > budget.eyeLevelMaxRatio) {
      issue(issues, 'camera_budget', 'error', '',
        `平视占比 ${Math.round(ratio(counts.eyeLevel || 0) * 100)}%，超过 ≤${Math.round(budget.eyeLevelMaxRatio * 100)}%`,
        '常态改侧45°默认机位，平视只留对视/宣誓等正面时刻');
    }
    if (ratio(counts.side45 || 0) < budget.side45MinRatio) {
      issue(issues, 'camera_budget', 'warning', '',
        `侧45°占比仅 ${Math.round(ratio(counts.side45 || 0) * 100)}%，低于默认机位预期 ${Math.round(budget.side45MinRatio * 100)}%`,
        '无特殊情绪理由时回到侧45°默认组合，激进机位须情绪买单');
    }
  }

  // 画风基底禁忌
  const sceneAngles2d = new Map(); // sceneKey -> Set(angle)
  let liveShots = 0; let liveAggressive = 0;
  for (const { seg, shot, id } of shots) {
    const base = styleBaseOf(shot, {}) || styleBaseOf(seg, opts);
    const angle = classifyCameraAngle(shot);
    if (base === '3d' && isCloseUp(shot) && angle === 'eyeLevel' && isFrontFacing(shot)) {
      issue(issues, 'style_taboo', 'error', id,
        '3D 基底特写+平视+正面，恐怖谷正脸特写禁忌',
        '改侧45°或微仰/微俯，特写避开正脸平视');
    }
    if (base === '2d' && angle !== 'unknown') {
      const key = sceneKey(seg) || segLabel(seg, 0);
      if (!sceneAngles2d.has(key)) sceneAngles2d.set(key, new Set());
      sceneAngles2d.get(key).add(angle);
    }
    if (base === 'live') {
      liveShots += 1;
      if (angle === 'dutch' || angle === 'extremeLow' || angle === 'extremeHigh') liveAggressive += 1;
    }
  }
  for (const [scene, set] of sceneAngles2d) {
    if (set.size > budget.twoDSceneAngleMax) {
      issue(issues, 'style_taboo', 'error', scene,
        `2D 基底同场机位种类 ${set.size} 种（${[...set].map((a) => CAMERA_ANGLE_LABELS[a]).join('/')}），超过 ≤${budget.twoDSceneAngleMax}`,
        '2D 同场收敛到两种机位内，靠景别与运镜做变化，防透视崩坏');
    }
  }
  if (liveShots >= budget.minClassifiedForRatio
    && liveAggressive / liveShots > budget.liveAggressiveMaxRatio) {
    issue(issues, 'style_taboo', 'warning', '',
      `真人基底激进机位（荷兰角/大仰/大俯）占比 ${Math.round((liveAggressive / liveShots) * 100)}%，超过配额 1/3`,
      '真人基底激进机位配额 1/3，超出部分改侧45°/常规仰俯');
  }

  return summarize(issues, {
    checkedSegments: segs.length,
    checkedShots: shots.length,
    classifiedShots: classified,
    angleCounts: Object.freeze({ ...counts }),
  });
}

// 情绪锚点：情绪 → 景别/机位/运镜默认组合，80% 核心组合锁定、20% 辅助可变。
export const EMOTION_ANCHORS = Object.freeze([
  { emotion: '闲聊试探', keywords: ['试探', '闲聊', '套话'], shotScale: '中近景', cameraAngle: '过肩', movement: '静态', coreCombo: '长焦+大光圈+过肩静态' },
  { emotion: '害羞犹豫', keywords: ['害羞', '犹豫', '羞涩', '心虚'], shotScale: '近景', cameraAngle: '过肩', movement: '手持微动', coreCombo: '过肩+长焦+手持微动' },
  { emotion: '鼓起勇气', keywords: ['勇气', '告白', '下定决心'], shotScale: '近景', cameraAngle: '微仰', movement: '缓推', coreCombo: '长焦+仰拍+缓推' },
  { emotion: '决断接受', keywords: ['决断', '接受', '答应', '决绝'], shotScale: '特写', cameraAngle: '侧45°', movement: '静切动', coreCombo: '微距标点+静切动' },
  { emotion: '愤怒对峙', keywords: ['愤怒', '对峙', '质问', '吵架', '怒'], shotScale: '中近景', cameraAngle: '侧45°', movement: '缓推', coreCombo: '侧45°+缓推+正反打收紧' },
  { emotion: '压迫威胁', keywords: ['压迫', '威胁', '逼迫', '威慑'], shotScale: '中景', cameraAngle: '大仰', movement: '静态', coreCombo: '低机位大仰+前景遮挡+静态压迫' },
  { emotion: '悲伤崩溃', keywords: ['悲伤', '崩溃', '哭', '绝望'], shotScale: '特写', cameraAngle: '侧45°', movement: '手持微动', coreCombo: '侧45°特写+手持微动+留白' },
  { emotion: '恐惧惊慌', keywords: ['恐惧', '惊慌', '害怕', '惊恐'], shotScale: '近景', cameraAngle: '荷兰角', movement: '手持', coreCombo: '荷兰角+手持+快速推近（每集限1次）' },
  { emotion: '喜悦重逢', keywords: ['喜悦', '重逢', '开心', '惊喜'], shotScale: '中景', cameraAngle: '侧45°', movement: '环绕', coreCombo: '侧45°+环绕+双人同框' },
  { emotion: '暧昧心动', keywords: ['暧昧', '心动', '心跳'], shotScale: '近景', cameraAngle: '过肩', movement: '缓推', coreCombo: '过肩+长焦+缓推+浅景深' },
  { emotion: '孤独落寞', keywords: ['孤独', '落寞', '失落', '空虚'], shotScale: '远景', cameraAngle: '大俯', movement: '静态', coreCombo: '大俯远景+人物小占比+静态' },
  { emotion: '胜利爽感', keywords: ['胜利', '爽', '打脸', '逆袭', '扬眉'], shotScale: '中景', cameraAngle: '微仰', movement: '环绕', coreCombo: '微仰+环绕+群像反应镜' },
  { emotion: '悬疑发现', keywords: ['悬疑', '发现', '察觉', '不对劲'], shotScale: '特写', cameraAngle: '侧45°', movement: '缓推', coreCombo: '物件特写+缓推+反应镜' },
  { emotion: '日常温馨', keywords: ['温馨', '日常', '治愈'], shotScale: '中景', cameraAngle: '侧45°', movement: '静态', coreCombo: '侧45°+中景+静态生活流' },
].map((a) => Object.freeze({ ...a, keywords: Object.freeze(a.keywords), lockRatio: 0.8 })));

const DEFAULT_ANCHOR = Object.freeze({
  emotion: '默认', shotScale: '中景', cameraAngle: '侧45°', movement: '静态',
  coreCombo: '侧45°默认组合', lockRatio: 0.8, isDefault: true,
});

/** 情绪 → 默认景别/机位/运镜建议（80% 核心组合锁定）。未知情绪回默认组合。 */
export function emotionAnchor(emotion) {
  const text = cleanStr(emotion);
  if (text) {
    for (const a of EMOTION_ANCHORS) {
      if (a.emotion === text || a.keywords.some((k) => text.includes(k)) || text.includes(a.emotion)) {
        return Object.freeze({ ...a, isDefault: false, matchedEmotion: text });
      }
    }
  }
  return Object.freeze({ ...DEFAULT_ANCHOR, matchedEmotion: text });
}
export const suggestShotForEmotion = emotionAnchor;

// ================================================================ 2. P4.5 预演故事板

export const ACTION_PHASES = Object.freeze([
  Object.freeze({ key: 'setup', label: '起势' }),
  Object.freeze({ key: 'process', label: '过程' }),
  Object.freeze({ key: 'contact', label: '接触' }),
  Object.freeze({ key: 'apex', label: '顶点' }),
  Object.freeze({ key: 'result', label: '结果' }),
  Object.freeze({ key: 'reaction', label: '反应' }),
  Object.freeze({ key: 'exit', label: '出口' }),
]);

export const EXIT_FRAME_FIELDS = Object.freeze(['人物', '手位', '道具状态', '光影', '轴线', '未完成动作']);
const EXIT_FIELD_ALIASES = Object.freeze({
  人物: ['人物', 'characters', 'people'],
  手位: ['手位', 'hands', 'handPosition'],
  道具状态: ['道具状态', 'props', 'propState'],
  光影: ['光影', 'lighting', 'light'],
  轴线: ['轴线', 'axis'],
  未完成动作: ['未完成动作', 'unfinishedAction', 'pendingAction'],
});

const ACTION_RE = /(打斗|战斗|打戏|格斗|追逐|挥|砍|刺|踢|拳|掌|剑|刀|枪|爆炸|坠落|跳跃|冲撞|combat|fight|action)/i;
export function isActionShot(shot = {}, seg = {}) {
  if (shot.isAction === true || shot.actionShot === true) return true;
  if (shot.isAction === false) return false;
  const text = [shot.shotType, shot.type, shot.action?.type, shot.description, shot.note,
    seg.route, seg.sceneType].map(cleanStr).join(' ');
  return ACTION_RE.test(text);
}

function normalizePhases(shot, seg) {
  const raw = shot.phases || shot.actionPhases || shot.七态 || seg.phases || seg.actionPhases || {};
  const action = isActionShot(shot, seg);
  return ACTION_PHASES.map(({ key, label }) => {
    let v = Array.isArray(raw)
      ? raw.find((p) => p && (p.key === key || p.label === label || p.phase === label))
      : (raw[key] ?? raw[label]);
    if (v && typeof v === 'object') v = v.description || v.text || v.note || (v.present === false ? '' : v.present);
    const present = v === true || (typeof v === 'string' && v.trim() !== '');
    // 动作镜七态全必填；非动作镜接触/顶点可不适用，其余必填。
    const required = action || (key !== 'contact' && key !== 'apex');
    return Object.freeze({
      key, label, required,
      present,
      description: typeof v === 'string' ? v.trim() : '',
    });
  });
}

function frameFieldValue(frame, field) {
  if (!frame || typeof frame !== 'object') return '';
  for (const alias of EXIT_FIELD_ALIASES[field]) {
    const v = frame[alias];
    if (v != null && cleanStr(typeof v === 'object' ? JSON.stringify(v) : v)) {
      return cleanStr(typeof v === 'object' ? JSON.stringify(v) : v);
    }
  }
  return '';
}

function deriveExitFrame(seg, lastShot) {
  const declared = seg.exitFrame || seg.出口帧 || lastShot?.exitFrame || {};
  const chars = asArray(seg.characters).map((c) => cleanStr(c.name)).filter(Boolean);
  const props = asArray(seg.props).map((p) => `${cleanStr(p.name)}:${cleanStr(p.state) || '未标注'}`).filter((s) => !s.startsWith(':'));
  const derived = {
    人物: chars.join('、'),
    手位: cleanStr(seg.handPosition || lastShot?.handPosition),
    道具状态: props.join('；'),
    光影: cleanStr(seg.lighting?.landmark || seg.lighting?.direction
      || (seg.colorTempK ? `${seg.colorTempK}K` : '')),
    轴线: cleanStr(seg.axis || seg.blocking?.axis),
    未完成动作: cleanStr(seg.unfinishedAction || seg.action?.state),
  };
  const frame = {};
  for (const f of EXIT_FRAME_FIELDS) frame[f] = frameFieldValue(declared, f) || derived[f] || '';
  return Object.freeze(frame);
}

function normalizeEntryFrame(seg) {
  const declared = seg.entryFrame || seg.入口帧;
  if (!declared || typeof declared !== 'object') return null;
  const frame = {};
  for (const f of EXIT_FRAME_FIELDS) frame[f] = frameFieldValue(declared, f);
  return Object.freeze(frame);
}

/**
 * SHOT_TEXT 俯视走位卡：由 blocking 坐标产文本卡（结构化行 + ASCII 俯视图）。
 * blocking: { characters:[{name,x,y,facing}], camera:{x,y}, axis, props:[{name,x,y}] }
 */
export function buildShotTextCard(blocking = {}, opts = {}) {
  const chars = asArray(blocking?.characters);
  const cam = (blocking && typeof blocking.camera === 'object' && blocking.camera) || null;
  const lines = [`SHOT_TEXT 俯视走位卡${opts.segmentId ? `（${opts.segmentId}）` : ''}`];
  if (cleanStr(blocking?.axis)) lines.push(`轴线：${cleanStr(blocking.axis)}`);
  if (cam && num(cam.x) != null && num(cam.y) != null) {
    lines.push(`机位：(${num(cam.x)}, ${num(cam.y)})${cleanStr(cam.note) ? ` ${cleanStr(cam.note)}` : ''}`);
  } else {
    lines.push('机位：未标注坐标');
  }
  if (!chars.length) lines.push('人物：未标注站位');
  for (const c of chars) {
    const x = num(c.x); const y = num(c.y);
    const pos = x != null && y != null ? `(${x}, ${y})` : '坐标未标注';
    lines.push(`人物 ${cleanStr(c.name) || '未命名'}：${pos}${cleanStr(c.facing || c.朝向) ? ` 朝向${cleanStr(c.facing || c.朝向)}` : ''}`);
  }
  // ASCII 俯视图：确定性缩放，机位=C，人物=首字，北在上（y 大在上）
  const points = [];
  if (cam && num(cam.x) != null && num(cam.y) != null) points.push({ x: num(cam.x), y: num(cam.y), mark: 'C' });
  for (const c of chars) {
    if (num(c.x) != null && num(c.y) != null) {
      points.push({ x: num(c.x), y: num(c.y), mark: (cleanStr(c.name) || '?').slice(0, 1) });
    }
  }
  if (points.length) {
    const W = 17; const H = 7;
    const xs = points.map((p) => p.x); const ys = points.map((p) => p.y);
    const minX = Math.min(...xs); const maxX = Math.max(...xs);
    const minY = Math.min(...ys); const maxY = Math.max(...ys);
    const grid = Array.from({ length: H }, () => Array(W).fill('·'));
    for (const p of points) {
      const gx = maxX === minX ? Math.floor(W / 2) : Math.round(((p.x - minX) / (maxX - minX)) * (W - 1));
      const gy = maxY === minY ? Math.floor(H / 2) : Math.round((1 - (p.y - minY) / (maxY - minY)) * (H - 1));
      grid[gy][gx] = p.mark;
    }
    lines.push('俯视图（C=机位，字=人物，北在上）：');
    for (const row of grid) lines.push(row.join(' '));
  }
  return lines.join('\n');
}

/**
 * 生成段级 CLEAN_GRID 预演故事板规格：每段一板，格数=镜数，
 * 每格带七态相位；出口帧六项自动成为下段入口帧（段显式声明入口帧时保留声明，
 * 由 validatePrevisualBoard 核对一致性）。
 */
export function buildPrevisualBoard(segments = [], opts = {}) {
  const segs = asArray(segments);
  const boards = [];
  let prevExit = null;
  segs.forEach((seg, i) => {
    const id = segLabel(seg, i);
    const shots = asArray(seg.shots);
    const shotList = shots.length ? shots : [seg];
    const cells = shotList.map((shot, j) => Object.freeze({
      index: j + 1,
      shotId: cleanStr(shot.id || shot.shotId) || `${id}-${j + 1}`,
      shotScale: cleanStr(shot.shotScale || shot.size || shot.景别),
      cameraAngle: CAMERA_ANGLE_LABELS[classifyCameraAngle(shot)],
      isAction: isActionShot(shot, seg),
      phases: Object.freeze(normalizePhases(shot, seg)),
    }));
    const exitFrame = deriveExitFrame(seg, shotList[shotList.length - 1]);
    const declaredEntry = normalizeEntryFrame(seg);
    boards.push(Object.freeze({
      segmentId: id,
      sceneId: sceneKey(seg),
      kind: 'CLEAN_GRID',
      annotatedKind: 'ANNOTATED_GRID',
      cellCount: cells.length,
      shotCount: shotList.length,
      cells: Object.freeze(cells),
      entryFrame: declaredEntry || prevExit || Object.freeze(
        Object.fromEntries(EXIT_FRAME_FIELDS.map((f) => [f, ''])),
      ),
      entryDeclared: Boolean(declaredEntry),
      exitFrame,
      shotText: buildShotTextCard(seg.blocking || {}, { segmentId: id }),
    }));
    prevExit = exitFrame;
  });
  return Object.freeze({
    schemaVersion: FIELD_P1_SCHEMA_VERSION,
    kind: 'P45_PREVIS',
    boardCount: boards.length,
    boards: Object.freeze(boards),
  });
}

function boardsOf(board) {
  if (!board || typeof board !== 'object') return null;
  if (Array.isArray(board.boards)) return board.boards;
  if (Array.isArray(board)) return board;
  if (board.kind === 'CLEAN_GRID' || Array.isArray(board.cells)) return [board];
  return null;
}

/**
 * 校验预演板：缺板 error、格数≠镜数 error、动作镜缺接触/顶点 error、
 * 出口帧六项缺失 warning、出口/入口不一致 error。
 * board 可为 buildPrevisualBoard 结果 / 单板 / 板数组；segments 给定时核对缺板与镜数。
 */
export function validatePrevisualBoard(board, segments = []) {
  const segs = asArray(segments);
  const issues = [];
  const boards = boardsOf(board);
  if (!boards || boards.length === 0) {
    issue(issues, 'previs_board', 'error', '',
      '缺 P4.5 预演故事板（CLEAN_GRID），禁止静默跳过',
      '先 buildPrevisualBoard 生成段级预演板，锁图后再出视频');
    return summarize(issues, { checkedBoards: 0 });
  }
  const bySegment = new Map(boards.map((b) => [cleanStr(b.segmentId), b]));
  segs.forEach((seg, i) => {
    const id = segLabel(seg, i);
    const b = bySegment.get(id);
    if (!b) {
      issue(issues, 'previs_board', 'error', id,
        `段 ${id} 缺预演故事板`, '每段一张 CLEAN_GRID，格数=镜数');
      return;
    }
    const segShots = asArray(seg.shots);
    const shotCount = segShots.length || 1;
    if (segShots.length && Array.isArray(b.cells)) {
      const want = segShots.map((sh, j) => cleanStr(sh.id || sh.shotId) || `${id}-${j + 1}`);
      const got = b.cells.map((c) => cleanStr(c.shotId));
      if (want.length === got.length && want.some((w, j) => got[j] && got[j] !== w)) {
        issue(issues, 'previs_board', 'error', id,
          `预演板格序与镜序不一致（板：${got.join('/')}，镜：${want.join('/')}）`,
          '一镜一格且顺序一一对应');
      }
    }
    const cellCount = Array.isArray(b.cells) ? b.cells.length : num(b.cellCount);
    if (cellCount !== shotCount) {
      issue(issues, 'previs_board', 'error', id,
        `预演板格数 ${cellCount} ≠ 镜数 ${shotCount}`,
        '格数必须等于镜数，一镜一格');
    }
  });
  boards.forEach((b, bi) => {
    const id = cleanStr(b.segmentId) || `板${bi + 1}`;
    for (const cell of asArray(b.cells)) {
      if (!cell.isAction) continue;
      const phases = asArray(cell.phases);
      for (const key of ['contact', 'apex']) {
        const label = key === 'contact' ? '接触' : '顶点';
        const ph = phases.find((p) => p.key === key || p.label === label);
        const present = ph && (ph.present === true || cleanStr(ph.description));
        if (!present) {
          issue(issues, 'previs_board', 'error', id,
            `动作镜 ${cleanStr(cell.shotId) || cell.index} 缺七态相位「${label}」`,
            '动作镜七态必填，接触/顶点缺失会假打瞬移');
        }
      }
    }
    for (const cell of asArray(b.cells)) {
      const order = asArray(cell.phases)
        .map((p) => ACTION_PHASES.findIndex((a) => a.key === p.key || a.label === p.label))
        .filter((n) => n >= 0);
      if (order.some((n, j) => j > 0 && n < order[j - 1])) {
        issue(issues, 'previs_board', 'warning', id,
          `镜 ${cleanStr(cell.shotId) || cell.index} 七态相位顺序错乱`,
          '七态按起势→过程→接触→顶点→结果→反应→出口排列');
      }
    }
    const missing = EXIT_FRAME_FIELDS.filter((f) => !frameFieldValue(b.exitFrame, f));
    if (missing.length) {
      issue(issues, 'previs_board', 'warning', id,
        `出口帧六项缺：${missing.join('/')}`,
        '出口帧写全人物/手位/道具状态/光影/轴线/未完成动作');
    }
    if (bi + 1 < boards.length) {
      const next = boards[bi + 1];
      // 跨场/蒙太奇直切豁免严格继承（同段内才要求走位继承）
      const crossScene = cleanStr(b.sceneId) && cleanStr(next.sceneId)
        && cleanStr(b.sceneId) !== cleanStr(next.sceneId);
      const norm = (v) => v.replace(/\s+/g, '');
      const diffs = crossScene ? [] : EXIT_FRAME_FIELDS.filter(
        (f) => norm(frameFieldValue(b.exitFrame, f)) !== norm(frameFieldValue(next.entryFrame, f)),
      );
      if (diffs.length) {
        issue(issues, 'previs_board', 'error', cleanStr(next.segmentId) || id,
          `出口帧≠下段入口帧（不一致项：${diffs.join('/')}）`,
          '出口帧六项原样继承为下段入口帧，变化须有剧情交代并同步改两端');
      }
    }
  });
  return summarize(issues, { checkedBoards: boards.length });
}

// ================================================================ 3. 空间色彩 + 路由

export const SPACE_TYPES = Object.freeze({
  S1: Object.freeze({ label: '室内封闭小空间', maxShotScale: '全景', note: '≤20㎡/层高≤2.8m，禁大远景远景、禁鸟瞰升降' }),
  S2: Object.freeze({ label: '室内中型空间', maxShotScale: '全景', note: '20-60㎡/层高≤3m，禁大远景远景、禁鸟瞰升降' }),
  S3: Object.freeze({ label: '室内大型空间', maxShotScale: '远景', note: '60-200㎡/层高3-6m，鸟瞰须层高≥5m' }),
  S4: Object.freeze({ label: '室内超大型空间', maxShotScale: '大远景', note: '>200㎡/层高>6m' }),
  O1: Object.freeze({ label: '室外开阔场景', maxShotScale: '大远景', note: '无遮挡、视野开阔' }),
  O2: Object.freeze({ label: '室外半封闭/狭窄', maxShotScale: '远景', note: '有围墙/建筑夹持' }),
  X: Object.freeze({ label: '异空间/特殊空间', maxShotScale: '按设定', note: '梦境/幻境/异界，物理规则须显式声明' }),
});

/** 按面积/层高/室内外分 S1-S4/O1-O2/X。字段宽容，无法判定回 X 并标注待确认。 */
export function classifySpace(space = {}) {
  const s = space && typeof space === 'object' ? space : {};
  const declared = cleanStr(s.code || s.type || s.空间类型).toUpperCase();
  if (declared in SPACE_TYPES) {
    return Object.freeze({ code: declared, ...SPACE_TYPES[declared], declared: true });
  }
  if (s.special === true || s.异空间 === true || /(异空间|幻境|梦境|异界|结界)/.test(cleanStr(s.note || s.name))) {
    return Object.freeze({ code: 'X', ...SPACE_TYPES.X, declared: false });
  }
  const outdoor = s.outdoor === true || s.indoor === false || /(室外|户外|outdoor)/i.test(cleanStr(s.kind));
  if (outdoor) {
    const enclosed = s.enclosed === true || s.半封闭 === true || /(半封闭|狭窄|巷|夹)/.test(cleanStr(s.note || s.name));
    const code = enclosed ? 'O2' : 'O1';
    return Object.freeze({ code, ...SPACE_TYPES[code], declared: false });
  }
  const area = num(s.areaSqm ?? s.area ?? s.面积);
  const height = num(s.ceilingHeightM ?? s.ceilingHeight ?? s.heightM ?? s.层高);
  let code = null;
  if (area != null) {
    if (area <= 20) code = 'S1';
    else if (area <= 60) code = 'S2';
    else if (area <= 200) code = 'S3';
    else code = 'S4';
  }
  if (height != null) {
    // 层高与面积冲突时取更受限的一档（机位可达按短板算）
    const byHeight = height <= 2.8 ? 'S1' : height <= 3 ? 'S2' : height <= 6 ? 'S3' : 'S4';
    if (!code || byHeight < code) code = byHeight;
  }
  if (!code) {
    return Object.freeze({ code: 'X', ...SPACE_TYPES.X, declared: false, undetermined: true });
  }
  return Object.freeze({ code, ...SPACE_TYPES[code], declared: false });
}

export const COLOR_BUCKETS = Object.freeze({
  G1: Object.freeze({ label: '冷峻纪实/正剧', tempRangeK: Object.freeze([4500, 6500]), saturationMax: 0.45, note: '低饱和克制，禁失控HDR/广告级鲜艳' }),
  G2: Object.freeze({ label: '科幻史诗', tempRangeK: Object.freeze([5000, 7500]), saturationMax: 0.55, note: '去饱和+胶片高光滚降，禁蓝橙滤镜套路' }),
  G3: Object.freeze({ label: '胶片诗意/浪漫', tempRangeK: Object.freeze([3200, 5600]), saturationMax: 0.65, note: '放行暖调halation/柔和flare，禁均匀提亮' }),
  G4: Object.freeze({ label: '霓虹/高对比发光', tempRangeK: Object.freeze([3000, 9000]), saturationMin: 0.55, note: '放行高饱和彩色光溢出，禁均匀提亮暗部' }),
  G5: Object.freeze({ label: '都市情感/现代短剧', tempRangeK: Object.freeze([4000, 6000]), saturationMax: 0.6, note: '自然肤色/生活化布光，禁网红滤镜/过度磨皮' }),
  G6: Object.freeze({ label: '恐怖/惊悚', tempRangeK: Object.freeze([3000, 6500]), saturationMax: 0.4, note: '放行欠曝死黑低饱和，禁为可见度补光' }),
  G7: Object.freeze({ label: '动作大片', tempRangeK: Object.freeze([3500, 6000]), saturationMax: 0.7, note: '放行胶片颗粒/深阴影，禁合成感光照' }),
});

const GENRE_BUCKET_RULES = [
  ['G6', /(恐怖|惊悚|灵异|horror)/i],
  ['G4', /(霓虹|赛博|cyber|夜店)/i],
  ['G2', /(科幻|星际|机甲|sci[\s-]?fi)/i],
  ['G7', /(动作|武侠|江湖|action)/i],
  ['G3', /(浪漫|爱情|仙侠|玄幻|古风|诗意|romance)/i],
  ['G5', /(都市|现代|情感|职场|家庭)/i],
  ['G1', /(正剧|纪实|年代|历史|战争|严肃)/i],
];

/** 题材 → 色彩桶。显式 G1-G7 优先，其次题材关键词，未知回 null。 */
export function colorBucketForGenre(genre) {
  const text = cleanStr(genre);
  if (!text) return null;
  const declared = text.toUpperCase().match(/\bG[1-7]\b/);
  if (declared) return Object.freeze({ code: declared[0], ...COLOR_BUCKETS[declared[0]] });
  for (const [code, re] of GENRE_BUCKET_RULES) {
    if (re.test(text)) return Object.freeze({ code, ...COLOR_BUCKETS[code] });
  }
  return null;
}

/**
 * 空间+色彩校验：空间分类提示、题材色彩桶与色温/饱和度一致性 warning、
 * 同场色温漂移 warning。opts: { genre, colorBucket, colorTempDriftWarnK }
 */
export function validateSpaceColor(segments = [], opts = {}) {
  const segs = asArray(segments);
  const issues = [];
  const sceneTemps = new Map();
  const classifications = [];
  segs.forEach((seg, i) => {
    const id = segLabel(seg, i);
    if (seg.space) {
      const cls = classifySpace(seg.space);
      classifications.push(Object.freeze({ segmentId: id, code: cls.code, label: cls.label }));
      if (cls.undetermined) {
        issue(issues, 'space_color', 'warning', id,
          '空间类型无法判定（缺面积/层高/室内外），暂按 X 处理',
          '补面积㎡与层高m，或显式声明 S1-S4/O1-O2/X');
      }
    }
    const bucket = colorBucketForGenre(seg.colorBucket || seg.genre || seg.题材
      || opts.colorBucket || opts.genre);
    const tempK = num(seg.colorTempK ?? seg.色温 ?? seg.lighting?.colorTempK);
    let saturation = num(seg.saturation ?? seg.饱和度);
    if (saturation != null && saturation > 1) saturation /= 100; // 0-100 百分比口径归一
    if (bucket && tempK != null) {
      const [lo, hi] = bucket.tempRangeK;
      if (tempK < lo || tempK > hi) {
        issue(issues, 'space_color', 'warning', id,
          `色温 ${tempK}K 超出题材色彩桶 ${bucket.code}（${bucket.label}）建议 ${lo}-${hi}K`,
          bucket.note);
      }
    }
    if (bucket && saturation != null) {
      if (bucket.saturationMax != null && saturation > bucket.saturationMax) {
        issue(issues, 'space_color', 'warning', id,
          `饱和度 ${saturation} 超出色彩桶 ${bucket.code}（${bucket.label}）上限 ${bucket.saturationMax}`,
          bucket.note);
      }
      if (bucket.saturationMin != null && saturation < bucket.saturationMin) {
        issue(issues, 'space_color', 'warning', id,
          `饱和度 ${saturation} 低于色彩桶 ${bucket.code}（${bucket.label}）下限 ${bucket.saturationMin}`,
          bucket.note);
      }
    }
    if (tempK != null) {
      const key = sceneKey(seg);
      if (key) {
        if (!sceneTemps.has(key)) sceneTemps.set(key, []);
        sceneTemps.get(key).push({ id, tempK });
      }
    }
  });
  const driftWarnK = num(opts.colorTempDriftWarnK) ?? 800;
  for (const [scene, list] of sceneTemps) {
    if (list.length < 2) continue;
    const temps = list.map((x) => x.tempK);
    const spread = Math.max(...temps) - Math.min(...temps);
    if (spread > driftWarnK) {
      issue(issues, 'space_color', 'warning', scene,
        `同场「${scene}」色温漂移 ${spread}K（${Math.min(...temps)}-${Math.max(...temps)}K），超过 ${driftWarnK}K`,
        '同场光源结构与色温基准锁定，变化须有时间推移/剧情理由');
    }
  }
  return summarize(issues, {
    checkedSegments: segs.length,
    classifications: Object.freeze(classifications),
  });
}

const COMBAT_RE = /(打斗|战斗|打戏|格斗|追逐|围攻|决斗|刀光|拳脚|combat|fight)/i;
const XUANHUAN_RE = /(玄幻|修仙|仙侠|法术|灵力|御剑|阵法|渡劫|灵兽|法宝|xuanhuan|magic)/i;

export const SCENE_ROUTES = Object.freeze({
  wenxi: Object.freeze({
    label: '文戏', params: Object.freeze({
      focus: '关系镜+侧45°默认机位', relationShot: '长对白必备过肩/双人（C17b）',
      movement: '静态/缓推为主', previs: 'CLEAN_GRID+走位卡',
    }),
  }),
  combat: Object.freeze({
    label: '打戏', params: Object.freeze({
      focus: '七态相位全必填', relationShot: '接触/顶点格必出',
      movement: '跟拍/手持，路径须可达', previs: '七态拆格+抽卡预算≤2',
    }),
  }),
  xuanhuan: Object.freeze({
    label: '玄幻', params: Object.freeze({
      focus: '特效锚点+空间层级', relationShot: '法术释放须有起势/接触/结果',
      movement: '环绕/升降须空间可达', previs: 'CLEAN_GRID+特效相位标注',
    }),
  }),
  mixed: Object.freeze({
    label: '文打交织', params: Object.freeze({
      focus: '文戏段与打戏段分工路由', relationShot: '对白段守C17b、动作段守七态',
      movement: '按子段切换', previs: '分段出板，出口帧接力',
    }),
  }),
});

/** 场景路由判定：文戏 wenxi / 打戏 combat / 玄幻 xuanhuan / 交织 mixed。 */
export function routeScene(scene = {}) {
  const s = scene && typeof scene === 'object' ? scene : {};
  const declared = cleanStr(s.route || s.sceneType || s.路由).toLowerCase();
  const rawText = [s.genre, s.题材, s.description, s.note, s.title,
    ...(Array.isArray(s.tags) ? s.tags : [])].map(cleanStr).join(' ');
  // 剥离否定语境（没有打斗/无战斗/非法术）再判信号，防误路由
  const text = rawText.replace(/(没有|并非|不是|无|非|不)[^，。；、\s]{0,3}(打斗|战斗|打戏|格斗|追逐|法术|灵力|玄幻|修仙)/g, '');
  const reasons = [];
  let combat = declared === 'combat' || COMBAT_RE.test(text);
  let xuanhuan = declared === 'xuanhuan' || XUANHUAN_RE.test(text);
  if (declared === 'wenxi' || declared === '文戏') { combat = false; xuanhuan = false; reasons.push('显式声明文戏'); }
  if (combat) reasons.push('命中打戏信号');
  if (xuanhuan) reasons.push('命中玄幻信号');
  const dialogueHeavy = (num(s.dialogueShotCount ?? s.dialogueLines) ?? 0) >= 6;
  let route = 'wenxi';
  if (combat && xuanhuan) route = 'mixed';
  else if (combat && dialogueHeavy) route = 'mixed';
  else if (combat) route = 'combat';
  else if (xuanhuan) route = 'xuanhuan';
  if (route === 'wenxi' && !reasons.length) reasons.push('无打戏/玄幻信号，默认文戏');
  if (route === 'mixed' && dialogueHeavy && combat && !xuanhuan) reasons.push('打戏段含长对白，文打交织');
  return Object.freeze({
    route,
    label: SCENE_ROUTES[route].label,
    params: SCENE_ROUTES[route].params,
    reasons: Object.freeze(reasons),
  });
}

const RELATION_SHOT_RE = /(过肩|双人|关系镜|同框|ots|over[\s-]?the[\s-]?shoulder|two[\s-]?shot)/i;
function hasRelationShot(seg) {
  if (seg.relationShot === true || seg.hasRelationShot === true) return true;
  const texts = [seg.shotType, seg.type, seg.cameraAngle, seg.机位, seg.description];
  for (const shot of asArray(seg.shots)) {
    texts.push(shot.shotType, shot.type, shot.cameraAngle, shot.机位, shot.description);
    if (shot.relationShot === true) return true;
  }
  return RELATION_SHOT_RE.test(texts.map(cleanStr).join(' '));
}
function dialogueShotCountOf(seg) {
  const declared = num(seg.dialogueShotCount ?? seg.dialogueLines ?? seg.对白镜数);
  if (declared != null) return declared;
  const shots = asArray(seg.shots);
  if (shots.length) return shots.filter((s) => s.dialogue === true || cleanStr(s.dialogueText || s.line)).length;
  return cleanStr(seg.dialogueText || seg.line) ? 1 : 0;
}

/** C17b：长对白段（对白镜≥6 且摆位≥2人）无过肩/双人关系镜 → error。 */
export function validateLongDialogueRelation(segments = [], opts = {}) {
  const segs = asArray(segments);
  const minDialogueShots = num(opts.minDialogueShots) ?? 6;
  const issues = [];
  segs.forEach((seg, i) => {
    const count = dialogueShotCountOf(seg);
    const people = asArray(seg.characters).length || num(seg.characterCount) || 0;
    if (count >= minDialogueShots && people >= 2 && !hasRelationShot(seg)) {
      issue(issues, 'dialogue_relation', 'error', segLabel(seg, i),
        `长对白段对白镜 ${count}、摆位 ${people} 人，全段无过肩/双人关系镜（C17b）`,
        '补过肩反打或双人同框关系镜，防正反打大头贴乒乓球');
    }
  });
  return summarize(issues, { checkedSegments: segs.length });
}

/** 群像行为层最小约束：背景人物无行为声明 warning，抢戏标记 error。 */
export function validateCrowdBehavior(segments = []) {
  const segs = asArray(segments);
  const issues = [];
  segs.forEach((seg, i) => {
    const id = segLabel(seg, i);
    const crowd = [...asArray(seg.crowd), ...asArray(seg.backgroundCharacters), ...asArray(seg.群像)];
    for (const person of crowd) {
      const name = cleanStr(person.name) || '背景人物';
      if (person.stealFocus === true || person.抢戏 === true) {
        issue(issues, 'crowd_behavior', 'error', id,
          `背景人物「${name}」标记抢戏`,
          '群像只做事务层陪衬，焦点动作归主角；抢戏者删动作或降幅度');
      }
      const behavior = cleanStr(person.behavior || person.task || person.事务 || person.action);
      if (!behavior) {
        issue(issues, 'crowd_behavior', 'warning', id,
          `背景人物「${name}」无行为声明（事务句缺失）`,
          '每人一件自己的事：手上事务+幅度+视线归属，禁聚合词站桩');
      }
    }
    const bgCount = num(seg.backgroundCount ?? seg.crowdCount) ?? 0;
    if (bgCount > 0 && crowd.length === 0 && seg.crowdBehaviorDeclared !== true) {
      issue(issues, 'crowd_behavior', 'warning', id,
        `背景人物 ${bgCount} 人但无逐人行为声明`,
        '逐人写事务句，或显式声明 crowdBehaviorDeclared');
    }
  });
  return summarize(issues, { checkedSegments: segs.length });
}

// ================================================================ 聚合与报告

/**
 * P1-B 全量校验：机位物理 + 预演板 + 空间色彩 + 路由提示 + C17b + 群像。
 * opts: { styleBase, genre, colorBucket, board（已有预演板，缺省自动生成后校验
 *         结构；传 board:null 且 requireBoard 时报缺板）, requireBoard }
 */
export function validateFieldP1(segments = [], opts = {}) {
  const segs = asArray(segments);
  const camera = validateCameraPhysics(segs, opts);
  const board = opts.board !== undefined ? opts.board : buildPrevisualBoard(segs, opts);
  const previs = segs.length
    ? validatePrevisualBoard(board, segs)
    : summarize([], { checkedBoards: 0 });
  const spaceColor = validateSpaceColor(segs, opts);
  const dialogue = validateLongDialogueRelation(segs, opts);
  const crowd = validateCrowdBehavior(segs);
  const routes = segs.map((seg, i) => Object.freeze({
    segmentId: segLabel(seg, i), ...routeScene(seg),
  }));
  const issues = [
    ...camera.issues, ...previs.issues, ...spaceColor.issues,
    ...dialogue.issues, ...crowd.issues,
  ];
  return summarize(issues, {
    checkedSegments: segs.length,
    checkedShots: camera.checkedShots,
    angleCounts: camera.angleCounts,
    classifications: spaceColor.classifications,
    routes: Object.freeze(routes),
    board,
  });
}

export function formatFieldP1Report(result) {
  if (!result || typeof result !== 'object') return '无校验结果';
  const lines = [
    `字段分镜P1-B校验：${result.checkedSegments ?? 0} 段 / ${result.checkedShots ?? 0} 镜，error ${result.errorCount}，warning ${result.warningCount}`,
  ];
  for (const cat of FIELD_P1_CATEGORIES) {
    const c = result.byCategory?.[cat];
    if (c && (c.error || c.warning)) {
      lines.push(`- ${FIELD_P1_CATEGORY_LABELS[cat]}：error ${c.error} / warning ${c.warning}`);
    }
  }
  if (result.routes?.length) {
    lines.push(`路由：${result.routes.map((r) => `${r.segmentId}=${r.label}`).join('，')}`);
  }
  for (const it of result.issues || []) {
    lines.push(`[${it.severity}] ${it.categoryLabel}${it.segmentId ? ` ${it.segmentId}` : ''}：${it.message}（修复：${it.suggestion}）`);
  }
  if (!result.issues?.length) lines.push('P1-B 全部通过。');
  return lines.join('\n');
}
