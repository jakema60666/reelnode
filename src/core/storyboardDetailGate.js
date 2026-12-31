/**
 * ReelNode - src/core/storyboardDetailGate.js
 * Long-tail storyboard detail validation gate.
 *
 * Policy (backward-compatible):
 *   - Missing newly introduced detail fields emit `warning` (non-blocking).
 *   - Present fields with invalid type/range/enum/structure emit `error`.
 *
 * Validates:
 *   1. Shot-size rotation: >=4 consecutive identical sizes (warning);
 *      excessive jump between adjacent sizes e.g. ECU -> EWS (warning + suggestion).
 *   2. Focal length (`focalLengthMm`): valid range 12-200mm (error);
 *      obvious contradiction with shot size e.g. CU with 16mm (warning).
 *   3. Prop ledger (`propLedger` / `propEvents`): structural validation (error);
 *      unexplained appearance/disappearance without `stateIn`/`stateOut` or `propEvents` (warning).
 *   4. Transition enum (`transition`): canonical values with Chinese alias normalization;
 *      invalid value (error).
 *   5. Color grade (`colorGrade`): `{ temperatureK, tint, saturation, contrast }` bounds (error);
 *      conflict with optional `opts.styleRanges` (warning).
 *   6. Facial Action Coding System (`facs`): `{ au: { AU1: 0-5, ... }, emotion }`;
 *      invalid AU code or intensity outside 0-5 (error); invalid emotion enum (error).
 *
 * Issue schema (matches scriptToStoryboardGate.js):
 *   { sceneId, sceneNumber, shotId, shotNumber, category, severity: 'error'|'warning', message, suggestion }
 */

export const FOCAL_LENGTH_MIN_MM = 12;
export const FOCAL_LENGTH_MAX_MM = 200;

export const FOCAL_RANGES = Object.freeze({
  ECU: Object.freeze({ min: 65, max: 200 }),
  CU: Object.freeze({ min: 50, max: 135 }),
  MCU: Object.freeze({ min: 35, max: 100 }),
  MS: Object.freeze({ min: 28, max: 85 }),
  MLS: Object.freeze({ min: 24, max: 65 }),
  LS: Object.freeze({ min: 16, max: 50 }),
  EWS: Object.freeze({ min: 12, max: 35 }),
});

export const TRANSITIONS = Object.freeze([
  'cut',
  'dissolve',
  'fadeIn',
  'fadeOut',
  'wipe',
  'matchCut',
  'whipPan',
  'jCut',
  'lCut',
]);

export const TRANSITION_ALIASES = Object.freeze({
  cut: 'cut',
  hardcut: 'cut',
  'hard_cut': 'cut',
  'hard-cut': 'cut',
  '切': 'cut',
  '硬切': 'cut',
  '直切': 'cut',
  '切镜': 'cut',
  '剪辑切': 'cut',

  dissolve: 'dissolve',
  crossdissolve: 'dissolve',
  'cross_dissolve': 'dissolve',
  'cross-dissolve': 'dissolve',
  crossfade: 'dissolve',
  '叠化': 'dissolve',
  '溶解': 'dissolve',
  '溶镜': 'dissolve',
  '交叉叠化': 'dissolve',
  '交叉淡化': 'dissolve',
  '化入化出': 'dissolve',

  fadein: 'fadeIn',
  'fade_in': 'fadeIn',
  'fade-in': 'fadeIn',
  '淡入': 'fadeIn',
  '渐显': 'fadeIn',
  '黑场淡入': 'fadeIn',

  fadeout: 'fadeOut',
  'fade_out': 'fadeOut',
  'fade-out': 'fadeOut',
  '淡出': 'fadeOut',
  '渐隐': 'fadeOut',
  '黑场淡出': 'fadeOut',
  '淡黑': 'fadeOut',

  wipe: 'wipe',
  '划像': 'wipe',
  '划变': 'wipe',
  '划转': 'wipe',
  '擦除': 'wipe',
  '擦除转场': 'wipe',

  matchcut: 'matchCut',
  'match_cut': 'matchCut',
  'match-cut': 'matchCut',
  '匹配剪辑': 'matchCut',
  '匹配切': 'matchCut',
  '相似转场': 'matchCut',
  '动作匹配切': 'matchCut',
  '形状匹配切': 'matchCut',

  whippan: 'whipPan',
  'whip_pan': 'whipPan',
  'whip-pan': 'whipPan',
  swishpan: 'whipPan',
  '甩镜': 'whipPan',
  '甩拍': 'whipPan',
  '快摇': 'whipPan',
  '甩镜转场': 'whipPan',
  '闪甩': 'whipPan',

  jcut: 'jCut',
  'j_cut': 'jCut',
  'j-cut': 'jCut',
  'j切': 'jCut',
  'j剪辑': 'jCut',
  '声先入': 'jCut',
  '声音先入': 'jCut',

  lcut: 'lCut',
  'l_cut': 'lCut',
  'l-cut': 'lCut',
  'l切': 'lCut',
  'l剪辑': 'lCut',
  '声延出': 'lCut',
  '声音延续': 'lCut',
});

export const COLOR_GRADE_RANGES = Object.freeze({
  temperatureK: Object.freeze({ min: 2500, max: 9000 }),
  tint: Object.freeze({ min: -100, max: 100 }),
  saturation: Object.freeze({ min: 0, max: 200 }),
  contrast: Object.freeze({ min: 0, max: 200 }),
});

export const FACS_VALID_AUS = Object.freeze([
  1, 2, 4, 5, 6, 7, 9, 10, 12, 14, 15, 17, 20, 23, 25, 26, 45,
]);
const FACS_VALID_AU_SET = new Set(FACS_VALID_AUS);

export const FACS_EMOTIONS = Object.freeze([
  'neutral',
  'happy',
  'sad',
  'angry',
  'fear',
  'surprise',
  'disgust',
  'contempt',
  'anxious',
  'determined',
  'confused',
  'embarrassed',
  'relief',
  'pain',
]);

const FACS_EMOTION_ALIASES = Object.freeze({
  neutral: 'neutral',
  '中性': 'neutral',
  '平静': 'neutral',
  '淡然': 'neutral',
  '无表情': 'neutral',

  happy: 'happy',
  joy: 'happy',
  joyful: 'happy',
  '高兴': 'happy',
  '开心': 'happy',
  '喜悦': 'happy',
  '愉快': 'happy',
  '微笑': 'happy',

  sad: 'sad',
  sadness: 'sad',
  '悲伤': 'sad',
  '难过': 'sad',
  '伤心': 'sad',
  '哀伤': 'sad',
  '低落': 'sad',

  angry: 'angry',
  anger: 'angry',
  '愤怒': 'angry',
  '生气': 'angry',
  '恼火': 'angry',
  '暴怒': 'angry',
  '怒': 'angry',

  fear: 'fear',
  fearful: 'fear',
  afraid: 'fear',
  '恐惧': 'fear',
  '害怕': 'fear',
  '惊恐': 'fear',
  '畏惧': 'fear',

  surprise: 'surprise',
  surprised: 'surprise',
  '惊讶': 'surprise',
  '吃惊': 'surprise',
  '震惊': 'surprise',
  '诧异': 'surprise',

  disgust: 'disgust',
  disgusted: 'disgust',
  '厌恶': 'disgust',
  '恶心': 'disgust',
  '嫌弃': 'disgust',
  '反感': 'disgust',

  contempt: 'contempt',
  '轻蔑': 'contempt',
  '不屑': 'contempt',
  '蔑视': 'contempt',
  '冷笑': 'contempt',

  anxious: 'anxious',
  anxiety: 'anxious',
  tense: 'anxious',
  '焦虑': 'anxious',
  '紧张': 'anxious',
  '不安': 'anxious',
  '担忧': 'anxious',

  determined: 'determined',
  resolve: 'determined',
  '坚定': 'determined',
  '决绝': 'determined',
  '严肃': 'determined',
  '冷峻': 'determined',

  confused: 'confused',
  confusion: 'confused',
  '困惑': 'confused',
  '疑惑': 'confused',
  '迷茫': 'confused',

  embarrassed: 'embarrassed',
  shy: 'embarrassed',
  '尴尬': 'embarrassed',
  '害羞': 'embarrassed',
  '羞涩': 'embarrassed',

  relief: 'relief',
  relieved: 'relief',
  '释然': 'relief',
  '安心': 'relief',

  pain: 'pain',
  '痛苦': 'pain',
  '疼痛': 'pain',
  '苦痛': 'pain',
});

const SHOT_SIZE_ORDER = Object.freeze(['ECU', 'CU', 'MCU', 'MS', 'MLS', 'LS', 'EWS']);
const SHOT_SIZE_CANONICAL_MAP = Object.freeze({
  ECU: 'ECU',
  XCU: 'ECU',
  '大特写': 'ECU',
  '极特写': 'ECU',
  CU: 'CU',
  '特写': 'CU',
  MCU: 'MCU',
  '近景': 'MCU',
  '中近景': 'MCU',
  MS: 'MS',
  '中景': 'MS',
  MLS: 'MLS',
  '中全景': 'MLS',
  LS: 'LS',
  WS: 'LS',
  '全景': 'LS',
  '远景': 'LS',
  EWS: 'EWS',
  '大远景': 'EWS',
});

const SHOT_SIZE_REPEAT_WARN_RUN = 4;
const SHOT_SIZE_JUMP_WARN_DIFF = 4;

const APPEAR_EVENT_RE = /^(appear|enter|introduce|reveal|pickup|pick_up|grab|take|draw|receive|give|create|spawn|in|show|出现|登场|入画|拿起|取出|掏出|接过|拔出|亮出|递入|显现|拾起|携带|原有|已有)$/i;
const DISAPPEAR_EVENT_RE = /^(disappear|exit|remove|drop|putdown|put_down|discard|hide|stow|pocket|break|destroy|consume|lose|lost|leave|out|gone|off|消失|离场|出画|放下|收起|放回|丢弃|扔掉|藏起|打碎|毁坏|消耗|遗失|交出|递出|送走|带走)$/i;
const ABSENT_STATE_RE = /^(无|未出现|不在|缺失|已移除|已离场|已放下|已收起|已丢弃|已打碎|已毁坏|已消耗|已遗失|已交出|none|absent|gone|removed|dropped|broken|destroyed|consumed|lost|exit|out|—|-)$/i;
const REMOVE_VERB_RE = /(放下|收起|放回|丢弃|扔掉|藏起|打碎|碎裂|毁坏|消耗|遗失|丢失|交出|递出|送走|带走|离场|出画|消失|移除|drop|put\s*down|put\s*away|stow|pocket|discard|hide|break|destroy|consume|lose|hand\s*over|exit|gone|removed)/i;

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function cleanStr(v) {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

function toFiniteNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const t = v.trim();
    if (!t) return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function normalizeShotSize(raw) {
  const s = cleanStr(raw);
  if (!s) return null;
  return SHOT_SIZE_CANONICAL_MAP[s] || SHOT_SIZE_CANONICAL_MAP[s.toUpperCase()] || null;
}

function shotSizeRank(canonical) {
  return canonical ? SHOT_SIZE_ORDER.indexOf(canonical) : -1;
}

export function normalizeTransition(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (TRANSITIONS.includes(trimmed)) return trimmed;
  const key = trimmed.toLowerCase().replace(/\s+/g, '');
  return TRANSITION_ALIASES[key] || TRANSITION_ALIASES[trimmed] || null;
}

function normalizeEmotion(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const key = trimmed.toLowerCase().replace(/\s+/g, '');
  return FACS_EMOTION_ALIASES[key] || FACS_EMOTION_ALIASES[trimmed] || null;
}

function getShotMeta(sh, idx) {
  const shotId = cleanStr(sh?.shotId || sh?.id) || `shot_${idx + 1}`;
  const rawNum = sh?.shotNumber ?? sh?.number ?? sh?.order ?? (idx + 1);
  const shotNumber = Number.isFinite(Number(rawNum)) && Number(rawNum) > 0 ? Number(rawNum) : idx + 1;
  const sceneId = cleanStr(sh?.sceneId || sh?.scene);
  const sceneNumber = sh?.sceneNumber != null && Number.isFinite(Number(sh.sceneNumber))
    ? Number(sh.sceneNumber)
    : null;
  return { sceneId, sceneNumber, shotId, shotNumber };
}

function makeIssue(meta, category, severity, message, suggestion) {
  return {
    sceneId: meta?.sceneId || '',
    sceneNumber: meta?.sceneNumber ?? null,
    shotId: meta?.shotId || '',
    shotNumber: meta?.shotNumber ?? null,
    category,
    severity: severity === 'warning' ? 'warning' : 'error',
    message,
    suggestion,
  };
}

function parseStyleRangeBound(entry) {
  if (Array.isArray(entry) && entry.length >= 2) {
    const min = toFiniteNumber(entry[0]);
    const max = toFiniteNumber(entry[1]);
    if (min !== null && max !== null) return { min, max };
  } else if (isPlainObject(entry)) {
    const min = toFiniteNumber(entry.min);
    const max = toFiniteNumber(entry.max);
    if (min !== null || max !== null) return { min, max };
  }
  return null;
}

function checkShotSizeRotation(shots, issues) {
  let runSize = null;
  let runStartIdx = -1;
  let runLength = 0;

  const flushRun = (endIdx) => {
    if (runLength >= SHOT_SIZE_REPEAT_WARN_RUN && runSize) {
      const startMeta = getShotMeta(shots[runStartIdx], runStartIdx);
      const endMeta = getShotMeta(shots[endIdx], endIdx);
      issues.push(makeIssue(
        endMeta,
        'shot_size_rotation',
        'warning',
        `景别连续重复：${startMeta.shotId} 至 ${endMeta.shotId} 连续 ${runLength} 镜均为 ${runSize}`,
        '建议每 2-3 镜穿插不同景别（如特写/反打/关系镜）以保持节奏层次。',
      ));
    }
  };

  let prevSize = null;
  let prevRank = -1;
  let prevMeta = null;

  shots.forEach((sh, idx) => {
    if (!isPlainObject(sh)) return;
    const meta = getShotMeta(sh, idx);
    const canon = normalizeShotSize(sh.shotSize || sh.size);
    const rank = shotSizeRank(canon);

    if (!canon) {
      flushRun(idx - 1);
      runSize = null;
      runStartIdx = -1;
      runLength = 0;
      prevSize = null;
      prevRank = -1;
      prevMeta = null;
      return;
    }

    if (canon === runSize) {
      runLength += 1;
    } else {
      flushRun(idx - 1);
      runSize = canon;
      runStartIdx = idx;
      runLength = 1;
    }

    if (prevSize !== null && prevRank >= 0) {
      const diff = Math.abs(rank - prevRank);
      if (diff >= SHOT_SIZE_JUMP_WARN_DIFF) {
        const midRank = Math.round((rank + prevRank) / 2);
        const bridgeSize = SHOT_SIZE_ORDER[midRank] || 'MS';
        issues.push(makeIssue(
          meta,
          'shot_size_rotation',
          'warning',
          `相邻镜景别跨度过大：${prevMeta.shotId}（${prevSize}）直跳 ${meta.shotId}（${canon}），跨度 ${diff} 档`,
          `建议在两者之间插入 ${bridgeSize} 过渡镜，或确认是否刻意制造强反差硬切。`,
        ));
      }
    }

    prevSize = canon;
    prevRank = rank;
    prevMeta = meta;
  });

  flushRun(shots.length - 1);
}

function checkFocalLength(sh, meta, issues) {
  const hasKey = Object.prototype.hasOwnProperty.call(sh, 'focalLengthMm');
  const raw = hasKey ? sh.focalLengthMm : (sh.focal ?? sh.focalMm);

  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    issues.push(makeIssue(
      meta,
      'focal_length',
      'warning',
      `镜头 ${meta.shotId} 缺少焦段字段 focalLengthMm`,
      `建议显式填写焦段（合法区间 ${FOCAL_LENGTH_MIN_MM}-${FOCAL_LENGTH_MAX_MM}mm），以锁定透视与景深。`,
    ));
    return;
  }

  const mm = toFiniteNumber(raw);
  if (mm === null || mm < FOCAL_LENGTH_MIN_MM || mm > FOCAL_LENGTH_MAX_MM) {
    issues.push(makeIssue(
      meta,
      'focal_length',
      'error',
      `镜头 ${meta.shotId} 焦段 focalLengthMm 非法（当前值：${String(raw)}），合法区间为 ${FOCAL_LENGTH_MIN_MM}-${FOCAL_LENGTH_MAX_MM}mm`,
      `将 focalLengthMm 修正为 ${FOCAL_LENGTH_MIN_MM}-${FOCAL_LENGTH_MAX_MM} 之间的数值（如 24/35/50/85）。`,
    ));
    return;
  }

  const canonSize = normalizeShotSize(sh.shotSize || sh.size);
  const range = canonSize ? FOCAL_RANGES[canonSize] : null;
  if (range && (mm < range.min || mm > range.max)) {
    issues.push(makeIssue(
      meta,
      'focal_length',
      'warning',
      `镜头 ${meta.shotId} 景别 ${canonSize} 与焦段 ${mm}mm 明显矛盾（建议区间 ${range.min}-${range.max}mm）`,
      `请核对构图意图：${canonSize} 常用 ${range.min}-${range.max}mm；若为刻意广角畸变或长焦压缩请保留并备注。`,
    ));
  }
}

function checkTransition(sh, meta, issues) {
  const raw = sh.transition;
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    issues.push(makeIssue(
      meta,
      'transition',
      'warning',
      `镜头 ${meta.shotId} 缺少转场字段 transition`,
      `建议填写标准转场枚举：${TRANSITIONS.join('/')}（支持中文别名）。`,
    ));
    return;
  }

  const normalized = normalizeTransition(raw);
  if (!normalized) {
    issues.push(makeIssue(
      meta,
      'transition',
      'error',
      `镜头 ${meta.shotId} 转场 transition 非法（当前值：${String(raw)}）`,
      `请使用合法转场枚举：${TRANSITIONS.join('/')}（或对应中文别名如 硬切/叠化/淡入/淡出/划像/匹配切/甩镜/J切/L切）。`,
    ));
  }
}

function checkColorGrade(sh, meta, styleRanges, issues) {
  const cg = sh.colorGrade;
  if (cg === undefined || cg === null) {
    issues.push(makeIssue(
      meta,
      'color_grade',
      'warning',
      `镜头 ${meta.shotId} 缺少色调子参 colorGrade`,
      '建议补充 colorGrade: { temperatureK, tint, saturation, contrast } 以锁定影调一致性。',
    ));
    return;
  }

  if (!isPlainObject(cg)) {
    issues.push(makeIssue(
      meta,
      'color_grade',
      'error',
      `镜头 ${meta.shotId} 的 colorGrade 结构非法（须为对象）`,
      '请传对象 { temperatureK: 2500-9000, tint: -100..100, saturation: 0-200, contrast: 0-200 }。',
    ));
    return;
  }

  const styleMap = isPlainObject(styleRanges)
    ? (isPlainObject(styleRanges.colorGrade) ? styleRanges.colorGrade : styleRanges)
    : null;

  for (const [key, bounds] of Object.entries(COLOR_GRADE_RANGES)) {
    const raw = cg[key];
    if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
      issues.push(makeIssue(
        meta,
        'color_grade',
        'warning',
        `镜头 ${meta.shotId} 的 colorGrade 缺少子参 ${key}`,
        `建议补齐 ${key}（合法区间 ${bounds.min}..${bounds.max}）。`,
      ));
      continue;
    }

    const val = toFiniteNumber(raw);
    if (val === null || val < bounds.min || val > bounds.max) {
      issues.push(makeIssue(
        meta,
        'color_grade',
        'error',
        `镜头 ${meta.shotId} 的 colorGrade.${key} 越界或非法（当前值：${String(raw)}，合法区间 ${bounds.min}..${bounds.max}）`,
        `将 ${key} 调整至 ${bounds.min}..${bounds.max} 范围内。`,
      ));
      continue;
    }

    if (styleMap && styleMap[key] !== undefined) {
      const styleBound = parseStyleRangeBound(styleMap[key]);
      if (styleBound) {
        const below = styleBound.min !== null && val < styleBound.min;
        const above = styleBound.max !== null && val > styleBound.max;
        if (below || above) {
          const rangeText = `${styleBound.min ?? bounds.min}..${styleBound.max ?? bounds.max}`;
          issues.push(makeIssue(
            meta,
            'color_grade',
            'warning',
            `镜头 ${meta.shotId} 的 colorGrade.${key}=${val} 与画风包建议区间（${rangeText}）冲突`,
            `建议回调至画风包区间 ${rangeText} 内，或确认本镜为刻意偏色。`,
          ));
        }
      }
    }
  }
}

function checkFacs(sh, meta, issues) {
  const facs = sh.facs;
  if (facs === undefined || facs === null) {
    issues.push(makeIssue(
      meta,
      'facs',
      'warning',
      `镜头 ${meta.shotId} 缺少表情 FACS 字段 facs`,
      '建议补充 facs: { au: { AU1: 0-5, ... }, emotion } 以精确控制面部微表情。',
    ));
    return;
  }

  if (!isPlainObject(facs)) {
    issues.push(makeIssue(
      meta,
      'facs',
      'error',
      `镜头 ${meta.shotId} 的 facs 结构非法（须为对象）`,
      '请传对象 { au: { AU1: 0-5, ... }, emotion }。',
    ));
    return;
  }

  // emotion validation
  if (facs.emotion === undefined || facs.emotion === null || (typeof facs.emotion === 'string' && facs.emotion.trim() === '')) {
    issues.push(makeIssue(
      meta,
      'facs',
      'warning',
      `镜头 ${meta.shotId} 的 facs 缺少 emotion`,
      `建议填写情绪枚举：${FACS_EMOTIONS.join('/')}（支持中文别名）。`,
    ));
  } else if (!normalizeEmotion(facs.emotion)) {
    issues.push(makeIssue(
      meta,
      'facs',
      'error',
      `镜头 ${meta.shotId} 的 facs.emotion 非法（当前值：${String(facs.emotion)}）`,
      `请使用合法情绪枚举：${FACS_EMOTIONS.join('/')}（或对应中文情绪词）。`,
    ));
  }

  // au validation
  if (facs.au === undefined || facs.au === null) {
    issues.push(makeIssue(
      meta,
      'facs',
      'warning',
      `镜头 ${meta.shotId} 的 facs 缺少 au 动作单元表`,
      `建议填写合法 AU 编号（${FACS_VALID_AUS.join(',')}）与强度 0-5。`,
    ));
  } else if (!isPlainObject(facs.au)) {
    issues.push(makeIssue(
      meta,
      'facs',
      'error',
      `镜头 ${meta.shotId} 的 facs.au 结构非法（须为对象映射，如 { AU1: 2, AU4: 3 }）`,
      `使用对象形式登记 AU 编号与 0-5 强度，合法编号：${FACS_VALID_AUS.join(',')}。`,
    ));
  } else {
    for (const [auKey, intensityRaw] of Object.entries(facs.au)) {
      const m = /^AU0*(\d+)$/i.exec(auKey.trim());
      const auNum = m ? Number(m[1]) : NaN;
      if (!Number.isInteger(auNum) || !FACS_VALID_AU_SET.has(auNum)) {
        issues.push(makeIssue(
          meta,
          'facs',
          'error',
          `镜头 ${meta.shotId} 的 facs.au 包含非法 AU 编号「${auKey}」`,
          `合法 AU 编号集合为：${FACS_VALID_AUS.map((n) => `AU${n}`).join(', ')}。`,
        ));
        continue;
      }

      const intensity = toFiniteNumber(intensityRaw);
      if (intensity === null || intensity < 0 || intensity > 5) {
        issues.push(makeIssue(
          meta,
          'facs',
          'error',
          `镜头 ${meta.shotId} 的 facs.au.${auKey} 强度非法（当前值：${String(intensityRaw)}，合法区间 0-5）`,
          'AU 强度必须为 0 至 5 之间的数值。',
        ));
      }
    }
  }
}

function getPropName(item) {
  if (typeof item === 'string') return item.trim();
  if (isPlainObject(item)) return cleanStr(item.name ?? item.prop ?? item.id ?? item.propId);
  return '';
}

function validatePropEventsArray(events, meta, label, issues) {
  if (!Array.isArray(events)) {
    issues.push(makeIssue(
      meta,
      'prop_ledger',
      'error',
      `${label} 的 propEvents 结构非法（须为数组）`,
      'propEvents 须为对象数组，每项包含 { prop, type/action }。',
    ));
    return [];
  }

  const valid = [];
  events.forEach((ev, idx) => {
    if (!isPlainObject(ev)) {
      issues.push(makeIssue(
        meta,
        'prop_ledger',
        'error',
        `${label} 的 propEvents[${idx}] 结构非法（须为对象）`,
        '每条道具事件须为对象 { prop: "道具名", type: "appear|disappear|..." }。',
      ));
      return;
    }
    const name = getPropName(ev);
    const kind = cleanStr(ev.type ?? ev.action ?? ev.event);
    if (!name || !kind) {
      issues.push(makeIssue(
        meta,
        'prop_ledger',
        'error',
        `${label} 的 propEvents[${idx}] 缺少必填字段 prop/name 或 type/action`,
        '为每条道具事件写明道具名（prop/name）与动作类型（type/action）。',
      ));
      return;
    }
    valid.push({ name, kind, raw: ev });
  });
  return valid;
}

function validatePropLedgerShape(ledger, meta, label, issues) {
  if (ledger === undefined || ledger === null) return { valid: false, entries: [], events: [], stateIn: '', stateOut: '' };

  if (Array.isArray(ledger)) {
    const entries = [];
    ledger.forEach((item, idx) => {
      if (!isPlainObject(item) || !getPropName(item)) {
        issues.push(makeIssue(
          meta,
          'prop_ledger',
          'error',
          `${label} 的 propLedger[${idx}] 结构非法（须为含 name/prop/id 的对象）`,
          '道具账条目格式：{ name: "道具名", stateIn?: "...", stateOut?: "...", propEvents?: [...] }。',
        ));
        return;
      }
      if (item.propEvents !== undefined) {
        validatePropEventsArray(item.propEvents, meta, `${label} propLedger[${idx}]`, issues);
      }
      entries.push(item);
    });
    return { valid: true, entries, events: [], stateIn: '', stateOut: '' };
  }

  if (!isPlainObject(ledger)) {
    issues.push(makeIssue(
      meta,
      'prop_ledger',
      'error',
      `${label} 的 propLedger 结构非法（须为对象或数组）`,
      '请传对象 { props/items, stateIn, stateOut, propEvents } 或道具条目数组。',
    ));
    return { valid: false, entries: [], events: [], stateIn: '', stateOut: '' };
  }

  const entries = [];
  const listKey = Array.isArray(ledger.props) ? 'props'
    : (Array.isArray(ledger.items) ? 'items' : (Array.isArray(ledger.entries) ? 'entries' : null));
  for (const k of ['props', 'items', 'entries']) {
    if (ledger[k] !== undefined && !Array.isArray(ledger[k])) {
      issues.push(makeIssue(
        meta,
        'prop_ledger',
        'error',
        `${label} 的 propLedger.${k} 结构非法（须为数组）`,
        `将 propLedger.${k} 改为道具条目数组。`,
      ));
    }
  }
  if (listKey) {
    ledger[listKey].forEach((item, idx) => {
      if (typeof item === 'string' && item.trim()) {
        entries.push({ name: item.trim() });
      } else if (isPlainObject(item) && getPropName(item)) {
        if (item.propEvents !== undefined) {
          validatePropEventsArray(item.propEvents, meta, `${label} propLedger.${listKey}[${idx}]`, issues);
        }
        entries.push(item);
      } else {
        issues.push(makeIssue(
          meta,
          'prop_ledger',
          'error',
          `${label} 的 propLedger.${listKey}[${idx}] 结构非法`,
          '道具条目须为非空字符串或含 name/prop/id 的对象。',
        ));
      }
    });
  }

  let events = [];
  if (ledger.propEvents !== undefined) {
    events = validatePropEventsArray(ledger.propEvents, meta, label, issues);
  } else if (ledger.events !== undefined) {
    events = validatePropEventsArray(ledger.events, meta, label, issues);
  }

  const parseStateText = (field, val) => {
    if (val === undefined || val === null) return '';
    if (typeof val === 'string') return val.trim();
    if (Array.isArray(val)) return val.map(getPropName).filter(Boolean).join('、');
    issues.push(makeIssue(
      meta,
      'prop_ledger',
      'error',
      `${label} 的 propLedger.${field} 结构非法（须为字符串或数组）`,
      `将 propLedger.${field} 改为状态描述字符串或道具名数组。`,
    ));
    return '';
  };

  const stateIn = parseStateText('stateIn', ledger.stateIn);
  const stateOut = parseStateText('stateOut', ledger.stateOut);
  return { valid: true, entries, events, stateIn, stateOut };
}

function stateIsAbsent(text) {
  const s = cleanStr(text);
  if (!s) return false;
  return ABSENT_STATE_RE.test(s) || REMOVE_VERB_RE.test(s);
}

function checkPropLedgers(shots, opts, issues) {
  const segLedgerRaw = opts?.propLedger;
  const anyShotHasLedger = shots.some((sh) => isPlainObject(sh) && (
    sh.propLedger !== undefined || sh.propEvents !== undefined
  ));

  if ((segLedgerRaw === undefined || segLedgerRaw === null) && !anyShotHasLedger) {
    issues.push(makeIssue(
      getShotMeta(shots[0], 0),
      'prop_ledger',
      'warning',
      '未提供道具账（propLedger / propEvents），无法校验道具出现与消失连续性',
      '建议在段级 opts.propLedger 或镜级 shot.propLedger / propEvents 登记关键道具流转。',
    ));
    return;
  }

  // Validate segment-level ledger shape & collect seeded props/events
  const segSeededProps = new Set();
  const segEventAppear = new Set();
  const segEventDisappear = new Set();
  if (segLedgerRaw !== undefined && segLedgerRaw !== null) {
    const segParsed = validatePropLedgerShape(segLedgerRaw, { sceneId: '', sceneNumber: null, shotId: '', shotNumber: null }, '段级', issues);
    for (const entry of segParsed.entries) {
      const name = getPropName(entry);
      if (!name) continue;
      const inState = cleanStr(entry.stateIn);
      const outState = cleanStr(entry.stateOut);
      if (inState && !ABSENT_STATE_RE.test(inState)) segSeededProps.add(name);
      const evs = Array.isArray(entry.propEvents) ? entry.propEvents : [];
      for (const ev of evs) {
        const k = cleanStr(ev?.type ?? ev?.action ?? ev?.event);
        if (APPEAR_EVENT_RE.test(k)) segEventAppear.add(name);
        if (DISAPPEAR_EVENT_RE.test(k)) segEventDisappear.add(name);
      }
      if (!inState && !outState && evs.length === 0) segSeededProps.add(name);
    }
    for (const ev of segParsed.events) {
      if (APPEAR_EVENT_RE.test(ev.kind)) segEventAppear.add(ev.name);
      if (DISAPPEAR_EVENT_RE.test(ev.kind)) segEventDisappear.add(ev.name);
    }
  }

  let prevSceneId = null;
  let prevTracked = null;
  let prevMeta = null;

  shots.forEach((sh, idx) => {
    if (!isPlainObject(sh)) return;
    const meta = getShotMeta(sh, idx);
    const ledgerParsed = validatePropLedgerShape(sh.propLedger, meta, `镜头 ${meta.shotId}`, issues);
    const directEvents = sh.propEvents !== undefined
      ? validatePropEventsArray(sh.propEvents, meta, `镜头 ${meta.shotId}`, issues)
      : [];

    const allEvents = [...ledgerParsed.events, ...directEvents];
    const localEventAppear = new Set();
    const localEventDisappear = new Set();
    const eventAppear = new Set(segEventAppear);
    const eventDisappear = new Set(segEventDisappear);
    const currentProps = new Set();
    const entryStateIn = new Map();
    const entryStateOut = new Map();
    const entryHasEvent = new Set();

    for (const ev of allEvents) {
      if (APPEAR_EVENT_RE.test(ev.kind)) {
        localEventAppear.add(ev.name);
        eventAppear.add(ev.name);
      }
      if (DISAPPEAR_EVENT_RE.test(ev.kind)) {
        localEventDisappear.add(ev.name);
        eventDisappear.add(ev.name);
      }
      entryHasEvent.add(ev.name);
    }

    for (const entry of ledgerParsed.entries) {
      const name = getPropName(entry);
      if (!name) continue;
      const inState = cleanStr(entry.stateIn);
      const outState = cleanStr(entry.stateOut);
      if (inState) entryStateIn.set(name, inState);
      if (outState) entryStateOut.set(name, outState);
      const entryEvents = Array.isArray(entry.propEvents) ? entry.propEvents : [];
      for (const ev of entryEvents) {
        const kind = cleanStr(ev?.type ?? ev?.action ?? ev?.event);
        if (APPEAR_EVENT_RE.test(kind)) {
          localEventAppear.add(name);
          eventAppear.add(name);
        }
        if (DISAPPEAR_EVENT_RE.test(kind)) {
          localEventDisappear.add(name);
          eventDisappear.add(name);
        }
        if (name) entryHasEvent.add(name);
      }

      // Single-shot entry stateIn -> stateOut contradiction check
      const inAbsent = ABSENT_STATE_RE.test(inState);
      const outAbsent = stateIsAbsent(outState);
      const hasEv = entryHasEvent.has(name);
      if (inState && outState && inAbsent && !outAbsent && !hasEv) {
        issues.push(makeIssue(
          meta,
          'prop_ledger',
          'warning',
          `镜头 ${meta.shotId} 道具「${name}」凭空出现（stateIn="${inState}" → stateOut="${outState}"，缺少 propEvents 交代）`,
          '在 propEvents 中补充该道具的入画/拿起/交接事件，或修正 stateIn。',
        ));
      } else if (inState && outState && !inAbsent && outAbsent && !hasEv && !localEventDisappear.has(name)) {
        issues.push(makeIssue(
          meta,
          'prop_ledger',
          'warning',
          `镜头 ${meta.shotId} 道具「${name}」无交代消失（stateIn="${inState}" → stateOut="${outState}"，缺少 propEvents 交代）`,
          '在 propEvents 中补充该道具的放下/收起/离场/损坏事件，或修正 stateOut。',
        ));
      }

      // Consider prop active entering/staying unless explicitly absent in both
      if (!inAbsent || !outAbsent) {
        currentProps.add(name);
      }
    }

    if (Array.isArray(sh.props)) {
      for (const p of sh.props) {
        const name = getPropName(p);
        if (name) currentProps.add(name);
      }
    }

    const shotStateInText = [cleanStr(sh.stateIn), ledgerParsed.stateIn].filter(Boolean).join(' ');
    const shotStateOutText = [cleanStr(sh.stateOut), ledgerParsed.stateOut].filter(Boolean).join(' ');

    const sameScene = prevTracked !== null && (
      (!prevSceneId && !meta.sceneId) || (prevSceneId === meta.sceneId)
    );

    if (sameScene) {
      // Unexplained disappearance from prev shot -> current shot
      for (const propName of prevTracked.props) {
        if (currentProps.has(propName)) continue;
        const explainedByPrevOut = stateIsAbsent(prevTracked.entryStateOut.get(propName))
          || (prevTracked.shotStateOut.includes(propName) && REMOVE_VERB_RE.test(prevTracked.shotStateOut));
        const explainedByEvent = prevTracked.eventDisappear.has(propName) || eventDisappear.has(propName);
        if (!explainedByPrevOut && !explainedByEvent) {
          issues.push(makeIssue(
            meta,
            'prop_ledger',
            'warning',
            `道具「${propName}」无交代消失：上一镜 ${prevMeta.shotId} 存在，本镜 ${meta.shotId} 消失且无 stateOut/propEvents 交代`,
            `在 ${prevMeta.shotId} 的 stateOut/propEvents 或本镜 propEvents 中交代「${propName}」的去向。`,
          ));
        }
      }

      // Unexplained appearance in current shot (absent in prev shot)
      for (const propName of currentProps) {
        if (prevTracked.props.has(propName)) continue;
        const inText = entryStateIn.get(propName) || '';
        const explainedByIn = Boolean(inText && !ABSENT_STATE_RE.test(inText))
          || shotStateInText.includes(propName)
          || segSeededProps.has(propName);
        const explainedByEvent = eventAppear.has(propName);
        if (!explainedByIn && !explainedByEvent) {
          issues.push(makeIssue(
            meta,
            'prop_ledger',
            'warning',
            `道具「${propName}」凭空出现：上一镜 ${prevMeta.shotId} 未出现，本镜 ${meta.shotId} 出现且无 stateIn/propEvents 交代`,
            `在本镜 stateIn 或 propEvents 中交代「${propName}」如何入画/被拿起，或登记到段级 propLedger。`,
          ));
        }
      }
    }

    // Track props still present at exit of this shot for next comparison
    const exitProps = new Set();
    for (const propName of currentProps) {
      const outText = entryStateOut.get(propName) || '';
      const removedHere = stateIsAbsent(outText) || localEventDisappear.has(propName);
      if (!removedHere) exitProps.add(propName);
    }

    prevSceneId = meta.sceneId;
    prevMeta = meta;
    prevTracked = {
      props: exitProps,
      entryStateOut,
      shotStateOut: shotStateOutText,
      eventDisappear: localEventDisappear,
    };
  });
}

/**
 * Validate long-tail storyboard detail fields across an array of shots.
 *
 * @param {Array<object>} shots  Storyboard shot list
 * @param {object} [opts]
 * @param {object|Array} [opts.propLedger]  Optional segment-level prop ledger
 * @param {object} [opts.styleRanges]  Optional style-pack colorGrade bounds `{ temperatureK: { min, max }, ... }`
 * @returns {Array<{sceneId:string,sceneNumber:number|null,shotId:string,shotNumber:number|null,category:string,severity:'error'|'warning',message:string,suggestion:string}>}
 */
export function validateStoryboardDetails(shots = [], opts = {}) {
  const issues = [];
  if (!Array.isArray(shots) || shots.length === 0) return issues;

  // 1. Shot-size rotation & jump check
  checkShotSizeRotation(shots, issues);

  // 2, 4, 5, 6. Per-shot checks
  shots.forEach((sh, idx) => {
    if (!isPlainObject(sh)) return;
    const meta = getShotMeta(sh, idx);
    checkFocalLength(sh, meta, issues);
    checkTransition(sh, meta, issues);
    checkColorGrade(sh, meta, opts?.styleRanges, issues);
    checkFacs(sh, meta, issues);
  });

  // 3. Prop ledger validation & continuity
  checkPropLedgers(shots, opts, issues);

  return issues;
}
