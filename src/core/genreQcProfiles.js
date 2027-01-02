/**
 * Genre-differentiated QC profiles.
 *
 * Six genres share one dimension set but weight it differently and enforce
 * different objective thresholds: an action shot is judged on motion and
 * effects volume, a romance shot on expression and lip sync, a suspense
 * shot on spatial axis and dark-detail legibility, and so on. The same
 * measured metrics can therefore pass under one profile and fail under
 * another — that differentiation is the point.
 *
 * API:
 *   listGenreQcProfiles() / getGenreQcProfile(genre)
 *   normalizeGenreId(raw) / inferGenreFromText(text)
 *   resolveGenreQcProfile({ genre, text })  -> profile + resolvedFrom
 *   scoreGenreQc(genreOrProfile, scores)    -> weighted score + verdict
 *   evaluateGenreQcMetrics(genreOrProfile, metrics) -> objective flags
 *   buildGenreQcRubric(genreOrProfile, context) -> rubric object + prompt
 */

export const GENRE_QC_SCHEMA = 'genre-qc-profile/v1';

export const GENRE_QC_DIMENSIONS = Object.freeze([
  Object.freeze({ id: 'identity', label: '人物一致性与解剖' }),
  Object.freeze({ id: 'motion', label: '动作连贯与物理交互' }),
  Object.freeze({ id: 'expression', label: '微表情与视线' }),
  Object.freeze({ id: 'camera', label: '运镜位移与空间轴线' }),
  Object.freeze({ id: 'lighting', label: '光线色温与画风稳定' }),
  Object.freeze({ id: 'effects', label: '特效体积与空间层次' }),
  Object.freeze({ id: 'audioSync', label: '口型与声画同步' }),
]);

const DIMENSION_IDS = GENRE_QC_DIMENSIONS.map((d) => d.id);

function profile(def) {
  return Object.freeze({
    ...def,
    weights: Object.freeze({ ...def.weights }),
    thresholds: Object.freeze({ ...def.thresholds }),
    dimensionFloors: Object.freeze({ ...def.dimensionFloors }),
    focusChecks: Object.freeze({ ...def.focusChecks }),
    tolerances: Object.freeze([...def.tolerances]),
    vetoRules: Object.freeze([...def.vetoRules]),
    hardFailCodes: Object.freeze([...def.hardFailCodes]),
  });
}

export const GENRE_QC_PROFILES = Object.freeze({
  general: profile({
    id: 'general',
    label: '通用剧情',
    description: '常规剧情集的均衡把关，七维权重接近，阈值取中。',
    weights: { identity: 0.22, motion: 0.20, expression: 0.16, camera: 0.14, lighting: 0.10, effects: 0.08, audioSync: 0.10 },
    dimensionFloors: { identity: 0.55, motion: 0.45, expression: 0.45, camera: 0.45, lighting: 0.40, effects: 0.35, audioSync: 0.45 },
    thresholds: {
      passScore: 0.72, warnScore: 0.60,
      minMotionEnergy: 1.2, maxFreezeRatio: 0.45, maxLumaJump: 30, maxColorDrift: 18,
      darkLumaFloor: 8, maxAudioDeltaSec: 0.85, maxSilenceRatio: 0.75,
      maxClippingRatio: 0.01, peakSyncWindowSec: 0.45,
      allowImpactBlur: false, requireDetailZoom: false,
    },
    focusChecks: {
      identity: '主角脸型、发型、服饰标志跨帧一致，四肢手指解剖合理。',
      motion: '动作有起势、发力、收势，不站桩、不尾段僵死。',
      expression: '表情贴合台词情绪，视线焦点明确。',
      camera: '运镜平滑，人物不滑步瞬移，双人不越轴。',
      lighting: '主光方向统一，无频闪与色温跳变。',
      effects: '光效烟火有体积与遮挡层次，无特效时按环境物理评。',
      audioSync: '口型贴合人声节奏，旁白时闭口。',
    },
    tolerances: ['允许一拍二/一拍三的低帧顿挫与短暂停顿。', '远景弱化五官细节，重轮廓与配色。'],
    vetoRules: ['乱码文字、多余字幕条、水印或拼贴白边。', '主角中段变脸或多余肢体。', '旁白镜头人物明显张嘴说话。'],
    hardFailCodes: ['IDENTITY_BREAK', 'EXTRA_LIMB', 'GARBLED_TEXT'],
  }),
  action: profile({
    id: 'action',
    label: '热血动作',
    description: '动作与特效体积权重最高，放宽冲击模糊与亮度峰值，收紧静止与尾段停滞。',
    weights: { identity: 0.16, motion: 0.27, expression: 0.07, camera: 0.15, lighting: 0.07, effects: 0.17, audioSync: 0.11 },
    dimensionFloors: { identity: 0.50, motion: 0.60, expression: 0.30, camera: 0.45, lighting: 0.35, effects: 0.55, audioSync: 0.45 },
    thresholds: {
      passScore: 0.74, warnScore: 0.62,
      minMotionEnergy: 1.9, maxFreezeRatio: 0.28, maxLumaJump: 48, maxColorDrift: 27,
      darkLumaFloor: 7, maxAudioDeltaSec: 0.65, maxSilenceRatio: 0.68,
      maxClippingRatio: 0.02, peakSyncWindowSec: 0.25,
      allowImpactBlur: true, requireDetailZoom: false,
    },
    focusChecks: {
      identity: '高速下主角辨识度与兵器形态稳定，不弯折分裂。',
      motion: '出招、闪避、受击轨迹清晰有力，禁止假动站桩与尾段定格。',
      expression: '怒吼咬牙等强张力表情不糊成色块。',
      camera: '跟拍环绕方向明确，背景透视不塌陷。',
      lighting: '闪光照亮人物轮廓，不是平面贴图。',
      effects: '火花、气浪、烟尘有体积层次与受击反馈，禁止扁平光条。',
      audioSync: '打击峰值与音效峰值紧凑对齐。',
    },
    tolerances: ['允许合理动态模糊、速度线与一至两帧冲击闪白。', '大招瞬间允许局部亮度峰值。'],
    vetoRules: ['关节反折、多长手臂、兵器穿模或凭空消失。', '只有背景在动、人物躯干定格的假动。', '爆光糊死攻防主体。'],
    hardFailCodes: ['STATIC_POSE_FX', 'TAIL_FREEZE', 'LOW_MOTION', 'EXTRA_LIMB'],
  }),
  romance: profile({
    id: 'romance',
    label: '言情日常',
    description: '微表情、眼神与口型权重最高，允许克制微动，收紧色温与光影漂移。',
    weights: { identity: 0.24, motion: 0.10, expression: 0.27, camera: 0.10, lighting: 0.12, effects: 0.04, audioSync: 0.13 },
    dimensionFloors: { identity: 0.60, motion: 0.30, expression: 0.62, camera: 0.40, lighting: 0.50, effects: 0.25, audioSync: 0.55 },
    thresholds: {
      passScore: 0.75, warnScore: 0.63,
      minMotionEnergy: 0.6, maxFreezeRatio: 0.68, maxLumaJump: 21, maxColorDrift: 13,
      darkLumaFloor: 9, maxAudioDeltaSec: 0.70, maxSilenceRatio: 0.82,
      maxClippingRatio: 0.008, peakSyncWindowSec: 0.50,
      allowImpactBlur: false, requireDetailZoom: true,
    },
    focusChecks: {
      identity: '五官比例、眼神光与发丝质感稳定，不路人化。',
      motion: '牵手、递物、拭泪等轻接触物理自然，不粘连融化。',
      expression: '含笑、委屈、泛泪等微表情精准，对视视线对齐。',
      camera: '推进摇移柔和克制，无抖动与景深乱跳。',
      lighting: '逆光柔光与色温跨帧高度稳定。',
      effects: '光斑花瓣融入景深，无塑料贴图感。',
      audioSync: '近景口型贴合停顿，内心独白闭口。',
    },
    tolerances: ['允许情绪特写保持呼吸感微动。'],
    vetoRules: ['情绪错位成惊悚笑或眼神空洞。', '拥抱牵手时脸部手指融化粘连。', '色温剧烈跳变。'],
    hardFailCodes: ['EXPRESSION_MISMATCH', 'IDENTITY_BREAK', 'LIP_SYNC_BREAK'],
  }),
  suspense: profile({
    id: 'suspense',
    label: '悬疑推理',
    description: '空间轴线、线索道具一致与暗部可读优先，允许低照度与长静默。',
    weights: { identity: 0.20, motion: 0.13, expression: 0.18, camera: 0.19, lighting: 0.12, effects: 0.06, audioSync: 0.12 },
    dimensionFloors: { identity: 0.58, motion: 0.35, expression: 0.50, camera: 0.58, lighting: 0.45, effects: 0.30, audioSync: 0.45 },
    thresholds: {
      passScore: 0.73, warnScore: 0.61,
      minMotionEnergy: 0.65, maxFreezeRatio: 0.64, maxLumaJump: 22, maxColorDrift: 14,
      darkLumaFloor: 4, maxAudioDeltaSec: 0.75, maxSilenceRatio: 0.88,
      maxClippingRatio: 0.01, peakSyncWindowSec: 0.35,
      allowImpactBlur: false, requireDetailZoom: true,
    },
    focusChecks: {
      identity: '角色外观与线索道具细节跨帧绝对一致。',
      motion: '潜行、回头、翻找节奏稳重，不滑步瞬移。',
      expression: '警觉疑虑克制真实，暗光下五官可辨。',
      camera: '门窗方位与一百八十度轴线连贯，推镜平稳。',
      lighting: '低照度保留暗部层次与主体轮廓。',
      effects: '雾气尘埃有空间层次，不浮在黑幕表层。',
      audioSync: '静音留白合理，突发音效与反应帧呼应。',
    },
    tolerances: ['允许低照度影调与大面积阴影留白。', '允许极缓慢压迫推镜与蓄力静默。'],
    vetoRules: ['关键道具或伤痕变形移位消失。', '暗部糊成死黑、主体不可辨。', '空间方位逻辑冲突或越轴。'],
    hardFailCodes: ['CLUE_PROP_MUTATION', 'AXIS_BREAK', 'DARK_UNREADABLE'],
  }),
  fantasy: profile({
    id: 'fantasy',
    label: '玄幻奇幻',
    description: '世界观资产统一与特效体积优先，容忍能量光效波动，收紧几何稳定。',
    weights: { identity: 0.18, motion: 0.17, expression: 0.10, camera: 0.13, lighting: 0.11, effects: 0.21, audioSync: 0.10 },
    dimensionFloors: { identity: 0.52, motion: 0.45, expression: 0.35, camera: 0.45, lighting: 0.45, effects: 0.60, audioSync: 0.40 },
    thresholds: {
      passScore: 0.74, warnScore: 0.62,
      minMotionEnergy: 1.1, maxFreezeRatio: 0.42, maxLumaJump: 42, maxColorDrift: 24,
      darkLumaFloor: 6, maxAudioDeltaSec: 0.80, maxSilenceRatio: 0.74,
      maxClippingRatio: 0.015, peakSyncWindowSec: 0.35,
      allowImpactBlur: true, requireDetailZoom: false,
    },
    focusChecks: {
      identity: '种族特征、法器与服饰体系统一，不串世界观。',
      motion: '御空、施法、腾挪有重量感与轨迹。',
      expression: '威压、惊愕等表情与能量状态匹配。',
      camera: '宏大远景几何稳定，遮挡层次分明。',
      lighting: '能量光源对环境有真实受光反馈。',
      effects: '法阵、灵气、粒子有体积、透视与衰减，禁止平面贴片。',
      audioSync: '吟唱与法术声效峰值对齐。',
    },
    tolerances: ['允许能量释放的亮度与色温波动。', '允许夸张透视与非写实比例。'],
    vetoRules: ['特效是无透视的平面光条或贴片。', '世界观资产串戏或建筑几何融化。', '法器形态中途突变。'],
    hardFailCodes: ['FLAT_EFFECT', 'WORLD_ASSET_DRIFT', 'IDENTITY_BREAK'],
  }),
  comedy: profile({
    id: 'comedy',
    label: '喜剧搞笑',
    description: '表情夸张度与节奏卡点优先，放宽形变与色漂，收紧笑点时序。',
    weights: { identity: 0.17, motion: 0.19, expression: 0.24, camera: 0.11, lighting: 0.08, effects: 0.07, audioSync: 0.14 },
    dimensionFloors: { identity: 0.45, motion: 0.45, expression: 0.55, camera: 0.38, lighting: 0.35, effects: 0.28, audioSync: 0.55 },
    thresholds: {
      passScore: 0.70, warnScore: 0.58,
      minMotionEnergy: 0.9, maxFreezeRatio: 0.50, maxLumaJump: 34, maxColorDrift: 22,
      darkLumaFloor: 8, maxAudioDeltaSec: 0.60, maxSilenceRatio: 0.70,
      maxClippingRatio: 0.012, peakSyncWindowSec: 0.30,
      allowImpactBlur: true, requireDetailZoom: false,
    },
    focusChecks: {
      identity: '夸张形变后仍认得出角色。',
      motion: '摔跌、弹跳、急停的物理笑点成立。',
      expression: '颜艺到位且可读，不糊成一团。',
      camera: '推近与急停服务笑点，不晕镜。',
      lighting: '明亮通透，色漂不抢戏。',
      effects: '夸张符号与粒子服务节奏，不遮脸。',
      audioSync: '吐槽与音效卡在笑点帧上。',
    },
    tolerances: ['允许夸张形变、比例拉伸与符号化表情。'],
    vetoRules: ['笑点帧被特效或糊块遮住。', '形变后角色不可辨认。', '音效与动作峰值明显错位。'],
    hardFailCodes: ['PUNCHLINE_OCCLUDED', 'AUDIO_PEAK_MISS'],
  }),
});

export const GENRE_IDS = Object.freeze(Object.keys(GENRE_QC_PROFILES));

const GENRE_ALIASES = new Map(Object.entries({
  general: 'general', default: 'general', drama: 'general', 通用: 'general', 剧情: 'general', 综合: 'general',
  action: 'action', battle: 'action', fight: 'action', shonen: 'action', 动作: 'action', 热血: 'action', 打斗: 'action', 武侠: 'action',
  romance: 'romance', daily: 'romance', slice_of_life: 'romance', 言情: 'romance', 恋爱: 'romance', 甜宠: 'romance', 日常: 'romance', 情感: 'romance', 都市: 'romance',
  suspense: 'suspense', thriller: 'suspense', mystery: 'suspense', horror: 'suspense', 悬疑: 'suspense', 推理: 'suspense', 惊悚: 'suspense', 刑侦: 'suspense',
  fantasy: 'fantasy', xianxia: 'fantasy', scifi: 'fantasy', 'sci-fi': 'fantasy', 玄幻: 'fantasy', 仙侠: 'fantasy', 修真: 'fantasy', 奇幻: 'fantasy', 科幻: 'fantasy',
  comedy: 'comedy', chibi: 'comedy', 喜剧: 'comedy', 搞笑: 'comedy', 沙雕: 'comedy', 萌系: 'comedy',
}));

export function normalizeGenreId(raw) {
  if (!raw) return 'general';
  const key = String(raw).trim().toLowerCase();
  return GENRE_ALIASES.get(key) || GENRE_ALIASES.get(String(raw).trim()) || 'general';
}

export function getGenreQcProfile(genre) {
  if (genre && typeof genre === 'object' && genre.weights) return genre;
  return GENRE_QC_PROFILES[normalizeGenreId(genre)];
}

export function listGenreQcProfiles() {
  return GENRE_IDS.map((id) => GENRE_QC_PROFILES[id]);
}

// Small inference lexicon of our own; explicit genre always wins over text.
const INFERENCE_SIGNALS = Object.freeze([
  ['action', ['挥拳', '踢击', '追逐', '爆破', '格斗', '冲锋', '对决']],
  ['suspense', ['命案', '密室', '证物', '监控', '嫌疑', '潜行', '线索']],
  ['fantasy', ['灵气', '法阵', '宗门', '御剑', '星舰', '魔法', '异界']],
  ['romance', ['告白', '牵手', '拥抱', '暗恋', '心动', '对视']],
  ['comedy', ['吐槽', '颜艺', '滑稽', '大笑', '摔倒']],
]);

export function inferGenreFromText(text) {
  const blob = String(text || '');
  let best = 'general';
  let bestHits = 0;
  for (const [genre, signals] of INFERENCE_SIGNALS) {
    const hits = signals.filter((s) => blob.includes(s)).length;
    if (hits > bestHits) { best = genre; bestHits = hits; }
  }
  return best;
}

/**
 * Resolve a profile, remembering whether it was explicit or inferred.
 * Hard-fail enforcement should key off explicit resolution only, so a
 * keyword guess never promotes a quiet scene into a strict profile.
 */
export function resolveGenreQcProfile({ genre, text } = {}) {
  if (genre) return { ...getGenreQcProfile(genre), resolvedFrom: 'explicit' };
  const inferred = inferGenreFromText(text);
  return { ...GENRE_QC_PROFILES[inferred], resolvedFrom: inferred === 'general' ? 'default' : 'inferred' };
}

export function shouldEnforceHardFails(profileOrGenre) {
  const p = getGenreQcProfile(profileOrGenre);
  if (!p) return false;
  // Plain genre ids and explicitly resolved profiles enforce; inferred do not.
  return profileOrGenre?.resolvedFrom === undefined || profileOrGenre.resolvedFrom === 'explicit';
}

function clamp01(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.min(1, Math.max(0, n > 1 ? n / 100 : n));
}

/**
 * Weighted score over the seven dimensions. Scores may be 0-1 or 0-100.
 * Missing dimensions are excluded and weights renormalized, but reported.
 */
export function scoreGenreQc(genreOrProfile, scores = {}, options = {}) {
  const p = getGenreQcProfile(genreOrProfile);
  const perDimension = [];
  let weighted = 0;
  let weightSum = 0;
  const floorBreaches = [];
  for (const dim of GENRE_QC_DIMENSIONS) {
    const score = clamp01(scores?.[dim.id]);
    const weight = p.weights[dim.id];
    const floor = p.dimensionFloors[dim.id];
    perDimension.push({ id: dim.id, label: dim.label, weight, floor, score });
    if (score === null) continue;
    weighted += score * weight;
    weightSum += weight;
    if (score < floor) floorBreaches.push({ id: dim.id, label: dim.label, score, floor });
  }
  const total = weightSum > 0 ? weighted / weightSum : 0;
  const missing = perDimension.filter((d) => d.score === null).map((d) => d.id);
  let verdict = 'fail';
  if (total >= p.thresholds.passScore && floorBreaches.length === 0) verdict = 'pass';
  else if (total >= p.thresholds.warnScore) verdict = 'warn';
  if (options.hardFailCodes?.some((code) => p.hardFailCodes.includes(code)) && shouldEnforceHardFails(genreOrProfile)) {
    verdict = 'fail';
  }
  return {
    schema: GENRE_QC_SCHEMA,
    profileId: p.id,
    label: p.label,
    score: Math.round(total * 10000) / 10000,
    verdict,
    ok: verdict === 'pass',
    perDimension,
    floorBreaches,
    missingDimensions: missing,
    thresholds: { passScore: p.thresholds.passScore, warnScore: p.thresholds.warnScore },
  };
}

const METRIC_RULES = Object.freeze([
  { metric: 'motionEnergy', threshold: 'minMotionEnergy', code: 'LOW_MOTION', dimension: 'motion', breach: (v, limit) => v < limit, describe: (v, limit) => `运动能量 ${v} 低于下限 ${limit}` },
  { metric: 'freezeRatio', threshold: 'maxFreezeRatio', code: 'FREEZE_RATIO_HIGH', dimension: 'motion', breach: (v, limit) => v > limit, describe: (v, limit) => `静止帧占比 ${v} 超过上限 ${limit}` },
  { metric: 'lumaJump', threshold: 'maxLumaJump', code: 'LUMA_JUMP', dimension: 'lighting', breach: (v, limit) => v > limit, describe: (v, limit) => `亮度跳变 ${v} 超过上限 ${limit}` },
  { metric: 'colorDrift', threshold: 'maxColorDrift', code: 'COLOR_DRIFT', dimension: 'lighting', breach: (v, limit) => v > limit, describe: (v, limit) => `色温漂移 ${v} 超过上限 ${limit}` },
  { metric: 'meanLuma', threshold: 'darkLumaFloor', code: 'DARK_OR_BLANK', dimension: 'lighting', breach: (v, limit) => v < limit, describe: (v, limit) => `平均亮度 ${v} 低于暗部下限 ${limit}` },
  { metric: 'audioDeltaSec', threshold: 'maxAudioDeltaSec', code: 'AUDIO_DURATION_MISMATCH', dimension: 'audioSync', breach: (v, limit) => Math.abs(v) > limit, describe: (v, limit) => `声画时长差 ${v}s 超过上限 ${limit}s` },
  { metric: 'silenceRatio', threshold: 'maxSilenceRatio', code: 'AUDIO_SILENCE_HIGH', dimension: 'audioSync', breach: (v, limit) => v > limit, describe: (v, limit) => `静音占比 ${v} 超过上限 ${limit}` },
  { metric: 'clippingRatio', threshold: 'maxClippingRatio', code: 'AUDIO_CLIPPING', dimension: 'audioSync', breach: (v, limit) => v > limit, describe: (v, limit) => `削波占比 ${v} 超过上限 ${limit}` },
  { metric: 'peakOffsetSec', threshold: 'peakSyncWindowSec', code: 'AUDIO_PEAK_MISS', dimension: 'audioSync', breach: (v, limit) => Math.abs(v) > limit, describe: (v, limit) => `音画峰值错位 ${v}s 超过窗口 ${limit}s` },
]);

/** Objective metric flags under a genre profile's thresholds. */
export function evaluateGenreQcMetrics(genreOrProfile, metrics = {}) {
  const p = getGenreQcProfile(genreOrProfile);
  const flags = [];
  for (const rule of METRIC_RULES) {
    const value = Number(metrics?.[rule.metric]);
    if (!Number.isFinite(value)) continue;
    const limit = p.thresholds[rule.threshold];
    if (!rule.breach(value, limit)) continue;
    const hard = p.hardFailCodes.includes(rule.code) && shouldEnforceHardFails(genreOrProfile);
    flags.push({
      code: rule.code,
      dimension: rule.dimension,
      severity: hard ? 'error' : 'warning',
      metric: rule.metric,
      value,
      limit,
      message: rule.describe(value, limit),
    });
  }
  return {
    schema: GENRE_QC_SCHEMA,
    profileId: p.id,
    ok: !flags.some((f) => f.severity === 'error'),
    flags,
  };
}

/**
 * Build a reviewer rubric (structured + prompt text) for one genre.
 * Context may carry shotId / scene description; it is echoed, not judged.
 */
export function buildGenreQcRubric(genreOrProfile, context = {}) {
  const p = getGenreQcProfile(genreOrProfile);
  const dimensions = GENRE_QC_DIMENSIONS.map((dim) => ({
    id: dim.id,
    label: dim.label,
    weight: p.weights[dim.id],
    floor: p.dimensionFloors[dim.id],
    check: p.focusChecks[dim.id],
  }));
  const lines = [
    `你是严格的成片质检员，按「${p.label}」题材标准评审${context.shotId ? `镜头 ${context.shotId}` : '本镜头'}。`,
    p.description,
    context.scene ? `场景：${context.scene}` : '',
    '逐维打分（0 到 1），权重与硬性下限如下：',
    ...dimensions.map((d) => `- ${d.id} ${d.label}（权重 ${d.weight}，下限 ${d.floor}）：${d.check}`),
    `加权总分达到 ${p.thresholds.passScore} 且无维度跌破下限才算通过；低于 ${p.thresholds.warnScore} 直接判失败。`,
    '容忍项（不要因此扣分）：',
    ...p.tolerances.map((t) => `- ${t}`),
    '一票否决（出现任意一条直接判失败）：',
    ...p.vetoRules.map((v) => `- ${v}`),
    '只输出 JSON：{"scores":{七个维度 id 各填 0 到 1},"verdict":"pass|warn|fail","issues":[{"dimension":"...","issue":"...","fix":"..."}]}',
  ].filter(Boolean);
  return {
    schema: GENRE_QC_SCHEMA,
    profileId: p.id,
    label: p.label,
    dimensions,
    thresholds: { ...p.thresholds },
    tolerances: [...p.tolerances],
    vetoRules: [...p.vetoRules],
    hardFailCodes: [...p.hardFailCodes],
    prompt: lines.join('\n'),
  };
}

export { DIMENSION_IDS as GENRE_QC_DIMENSION_IDS };
