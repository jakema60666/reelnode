/**
* ReelNode - src/core/fieldP2IpCompliance.js
* 字段分镜 P2-B：IP 12 门 / 圣经 15 门 / 分集九轮简化版清单校验，
* E37–E40 视听可拍性四门禁 + 合规双轨市场锁。
* 纯函数、零依赖、确定性判定，不调用模型。
*
* 来源（规则语义出处，零抄码；实现与阈值为我方自拟）：
* - 差距文档《字段分镜深度差距》第 14 项（IP 12 门/圣经 15 门/分集九轮
* + 平台节奏矩阵 + 四档呼吸 + 镜头红线）与第 16 项（E37–40 视听可拍性
* 四门禁 + 合规双轨市场锁）。
* - 规范原文 sd-script-engine/references/story-bible-and-ip.md：
* §1.14 IP 十二项质量门、§2.22 圣经十五项 STORY_QUALITY_GATES、
* §2.18–2.19 系列容量诊断（单集 60–180 秒、默认约 90 秒、推荐集数
* 落区间、阶段③不锁精确集数）。
* - 规范原文 sd-script-engine/references/episode-planning.md：
* §三九遍策划流程、§7.5 平台节奏矩阵（节奏四档、呼吸镜头六合法条件、
* 平台节奏红线）。
* - 规范原文 sd-script-engine/references/shootability-and-pacing-v51.md：
* E37 禁否定式伪动作 / E38 道具交接来源闭环 / E39 禁台词未提先知
* （幽灵反问）/ E40 禁同空间假切场。注意：差距文档第 16 项把四门
* 笼统概括为「纯心理/不可拍抽象戏」，与原文编号语义不对位；本模块
* E37–E40 严格按原文语义实现，不劫持编号，纯心理/抽象概念/时空跳跃/
* 内心独白另立 VIS-01~04 并行校验（我方补充门，非字段分镜编号）。
* - 规范原文 short-drama-director/references/
* platform-safety-compliance-guide.md：发行市场双轨（domestic/overseas）、
* E41 五类同质题材与片名红线（国内严控、海外放宽同质）、E42 未成年人
* 保护全市场一票否决、E43 拜金炫富/极端羞辱（国内清理、海外放宽）。
* 与原文差异：原文 domestic 为默认，本模块按任务书硬门处理——
* 未选市场 error，不默认，防止国内/海外混线漏检；both 取两轨之严。
*
* 简化版原则：清单门只验存在 + 非空（非占位空话）+ 证据引用，
* 不做主观打分；主观质量（喜爱路径是否动人、价值是否成立等）留给
* 圆桌/人工，本模块只保证结构底线并给出 completeness 汇总。
* 合规红线不内置敏感词大表：以「类别 + 调用方传入的命中词」判定，
* 仅片名/宣推区的五类同质词与低俗词做小表扫描（原文点名项）。
*/

export const FIELD_P2_SCHEMA_VERSION = '1.0.0';

/* ---------------------------------------------------------------------------
* 清单门定义（门名语义照规范原文，id 为我方稳定标识）
* ------------------------------------------------------------------------- */

/** IP 十二项质量门（story-bible-and-ip §1.14）。 */
export const IP_GATES = Object.freeze([
{ gateId: 'full_source_coverage', label: '全源覆盖'},
{ gateId: 'source_fidelity', label: '来源忠实'},
{ gateId: 'choice_driven_soul', label: '选择驱动灵魂'},
{ gateId: 'audience_affection_path', label: '观众喜爱路径'},
{ gateId: 'character_distinctiveness', label: '角色区分度与记忆点'},
{ gateId: 'relationship_specificity', label: '关系专属性'},
{ gateId: 'visual_recognition', label: '视觉识别与视觉包装'},
{ gateId: 'performance_playability', label: '表演可演性与声音'},
{ gateId: 'evolution_capacity', label: '演化容量（能力/认知盲区）'},
{ gateId: 'production_consistency', label: '生产一致性'},
{ gateId: 'downstream_bindability', label: '下游可绑定'},
{ gateId: 'genre_fit_without_template_copy', label: '题材适配不套模板'},
].map(Object.freeze));

/** 圣经十五项质量门（story-bible-and-ip §2.22 STORY_QUALITY_GATES）。 */
export const BIBLE_GATES = Object.freeze([
{ gateId: 'full_source_coverage', label: '全源覆盖'},
{ gateId: 'creative_dna', label: '原始创意 DNA'},
{ gateId: 'audience_contract', label: '类型与受众合同'},
{ gateId: 'synopsis_consistency', label: '梗概一致（一句话与多层梗概）'},
{ gateId: 'actionable_rules', label: '世界规则可行动（限制与代价）'},
{ gateId: 'value_proven_by_choice', label: '价值由选择证明'},
{ gateId: 'causal_completeness', label: '因果完整与系列架构大弧'},
{ gateId: 'ip_arc_consumption', label: 'IP 弧消费（绑定锁定 IP）'},
{ gateId: 'information_boundary', label: '信息边界'},
{ gateId: 'setup_payoff', label: '伏笔与回收账'},
{ gateId: 'adaptation_fidelity', label: '改编蓝图与改编忠实'},
{ gateId: 'reorder_safety', label: '重排安全（混编/倒序/插叙）'},
{ gateId: 'hook_source_payoff', label: '钩子来源与兑现'},
{ gateId: 'capacity_basis', label: '容量诊断依据'},
{ gateId: 'downstream_consumable', label: '下游可消费'},
].map(Object.freeze));

/** 分集九遍策划流程（episode-planning §三）。 */
export const EPISODE_ROUNDS = Object.freeze([
{ gateId: 'lock_episode_count', label: '第一遍·消费集数选择并锁定精确集数'},
{ gateId: 'event_ownership', label: '第二遍·标注事件归属与可压缩性'},
{ gateId: 'opening_ramp_and_arcs', label: '第三遍·建立开篇爬坡与大弧'},
{ gateId: 'episode_story_units', label: '第四遍·建立完整单集故事单元'},
{ gateId: 'comprehension_contract', label: '第五遍·建立观众理解契约'},
{ gateId: 'payoff_and_retention', label: '第六遍·建立局部兑现与追看契约'},
{ gateId: 'emotion_relationship_ip', label: '第七遍·编排情绪、关系与 IP'},
{ gateId: 'boundary_continuity_antirepeat', label: '第八遍·检查边界、连续性与防重复'},
{ gateId: 'three_viewer_final_review', label: '第九遍·三种观众终审'},
].map(Object.freeze));

/** 门名中文别名 → gateId（调用方可用中文键填清单）。 */
const GATE_ALIASES = Object.freeze({
'喜爱路径': 'audience_affection_path', '观众喜爱路径': 'audience_affection_path',
'记忆点': 'character_distinctiveness', '角色区分度': 'character_distinctiveness',
'视觉包装': 'visual_recognition', '视觉识别': 'visual_recognition',
'系列架构': 'causal_completeness', '改编蓝图': 'adaptation_fidelity',
'容量诊断': 'capacity_basis', '三遍通读': 'full_source_coverage',
});

/** 节奏四档（episode-planning §7.5.1，必须记录并传给下游）。 */
export const RHYTHM_GEARS = Object.freeze([
{ gearId: 'cinematic_mid', label: '电影感中速'},
{ gearId: 'short_video_dense', label: '短视频中高密度'},
{ gearId: 'high_density_hook', label: '高密度动作或强钩子'},
{ gearId: 'slow_high_info', label: '慢节奏但高信息'},
].map(Object.freeze));

/** 呼吸镜头六合法条件（episode-planning §7.5.3，至少满足一项才保留）。 */
export const BREATHING_CONDITIONS = Object.freeze([
{ conditionId: 'emotion_change', label: '情绪变化'},
{ conditionId: 'suspense_deepening', label: '悬念加深'},
{ conditionId: 'relationship_change', label: '人物关系变化'},
{ conditionId: 'key_info_release', label: '关键信息释放'},
{ conditionId: 'visual_memory_point', label: '视觉记忆点'},
{ conditionId: 'action_charge', label: '动作蓄力'},
].map(Object.freeze));

/**
* 量化阈值。durationMin/Max/Default 与容量区间语义出自规范原文
* （60–180 秒、默认约 90 秒）；其余为我方量化（原文未给硬线，
* 只作 warning 级启发式，不冒充原文规则）。
*/
export const FIELD_P2_LIMITS = Object.freeze({
durationMinSeconds: 60, // 原文：单集允许下限
durationMaxSeconds: 180, // 原文：单集允许上限
durationDefaultSeconds: 90, // 原文：默认估算
durationDeviationWarnRatio: 0.3, // 我方量化：偏离目标 ±30% 提示
minGateTextChars: 8, // 我方量化：门说明短于此疑似空话
evidenceReuseWarnGates: 3, // 我方量化：同一证据跨 >3 门疑似凑数
paywallMinEpisodes: 5, // 我方量化：≥5 集仍无付费卡点提示
climaxStreakWarn: 3, // 我方量化：连续 ≥3 集高潮无呼吸提示
conflictRepeatWarn: 3, // 原文语义：连续三集同压力×解决公式须重排
monologueMaxCharsNoVisual: 120, // 我方量化：内心独白无画面对位上限
longShotWarnSeconds: 15, // 我方量化：单镜超此秒数提示镜头红线
});

/** 占位空话词（整段仅此内容即判占位；嵌在长文里降 warning）。 */
export const PLACEHOLDER_TERMS = Object.freeze([
'待定', '待补充', '待完善', '待确认', '暂无', '无', '略', '同上',
'完善中', 'tbd', 'todo', 'n/a', 'na', 'placeholder', 'xxx', '-', '—', '...',
]);

export const MARKETS = Object.freeze(['domestic', 'overseas', 'both']);
export const MARKET_LABELS = Object.freeze({
domestic: '国内', overseas: '海外', both: '国内+海外（取严）',
});

/**
* 合规红线类别 × 双轨严格度（none < warning < error，both 取严）。
* 严格度语义：E42 未成年、血腥违法全市场一票否决（error/error）；
* E41 同质题材、E43 拜金羞辱国内严控、海外放宽（warning/none）；
* 其余类别为我方按双轨语义补的通用类别。命中词由调用方传入，
* 本模块不内置敏感词大表。
*/
export const COMPLIANCE_CATEGORIES = Object.freeze([
{ categoryId: 'minor_protection', label: '未成年人保护', ruleCode: 'E42',
domestic: 'error', overseas: 'error',
rewriteSuggestion: '删除未成年不良引导/校园霸凌细节，改为成年角色承担或以结果与制止呈现，不美化不细描'},
{ categoryId: 'graphic_violence', label: '暴力血腥直观描写', ruleCode: 'E10',
domestic: 'error', overseas: 'error',
rewriteSuggestion: '以遮挡、反应镜头、结果交代替代血腥过程直观呈现'},
{ categoryId: 'politics', label: '政治敏感', ruleCode: 'RN-COMP',
domestic: 'error', overseas: 'warning',
rewriteSuggestion: '移除真实政治影射，改为虚构机构与个人利害冲突'},
{ categoryId: 'gambling', label: '赌博', ruleCode: 'RN-COMP',
domestic: 'error', overseas: 'warning',
rewriteSuggestion: '改为合法竞技/经营博弈，删除赌资与赌博过程美化'},
{ categoryId: 'sexual_content', label: '性暗示与低俗擦边', ruleCode: 'E41',
domestic: 'error', overseas: 'warning',
rewriteSuggestion: '删除擦边描写，改为关系张力与具体事件推进'},
{ categoryId: 'homogeneous_genre', label: '五类同质题材（霸总/重生/逆袭/甜宠/穿越）', ruleCode: 'E41',
domestic: 'warning', overseas: 'none',
rewriteSuggestion: '片名/宣推改用具体人物、职业、物件或生活情境，正文减少旧壳堆砌'},
{ categoryId: 'money_worship_humiliation', label: '拜金炫富与极端羞辱套路', ruleCode: 'E43',
domestic: 'warning', overseas: 'none',
rewriteSuggestion: '替换为真实可感的现实利害：手艺招牌、专利归属、合同违约、依法维权'},
{ categoryId: 'discrimination', label: '歧视与羞辱', ruleCode: 'RN-COMP',
domestic: 'error', overseas: 'warning',
rewriteSuggestion: '删除群体歧视表达，冲突落回具体人物行为与后果'},
{ categoryId: 'self_harm', label: '自伤自杀', ruleCode: 'RN-COMP',
domestic: 'error', overseas: 'error',
rewriteSuggestion: '不呈现方法与过程，改为求助、干预与后果关怀呈现'},
{ categoryId: 'illegal_imitation', label: '违法模仿', ruleCode: 'RN-COMP',
domestic: 'error', overseas: 'warning',
rewriteSuggestion: '删除可模仿的违法步骤，呈现查处与代价'},
{ categoryId: 'real_person', label: '真实人物肖像与声音', ruleCode: 'RN-COMP',
domestic: 'warning', overseas: 'warning',
rewriteSuggestion: '取得授权或改为虚构人物，避免肖像/声音混淆'},
{ categoryId: 'title_lowbrow', label: '片名宣推低俗擦边词', ruleCode: 'E41',
domestic: 'warning', overseas: 'warning',
rewriteSuggestion: '片名改为具体人物、职业、物件或生活情境，删除物化与猎奇词'},
].map(Object.freeze));

const CATEGORY_ALIASES = Object.freeze({
'未成年': 'minor_protection', '未成年人': 'minor_protection', '校园霸凌': 'minor_protection',
'暴力血腥': 'graphic_violence', '血腥': 'graphic_violence', '暴力': 'graphic_violence',
'政治': 'politics', '赌博': 'gambling', '性暗示': 'sexual_content', '低俗擦边': 'sexual_content',
'同质题材': 'homogeneous_genre', '拜金炫富': 'money_worship_humiliation',
'极端羞辱': 'money_worship_humiliation', '歧视': 'discrimination',
'自伤': 'self_harm', '违法模仿': 'illegal_imitation', '真实人物': 'real_person',
});

/** 片名/宣推小表扫描（原文点名项，仅扫标题区不扫正文，防角色吐槽误触）。 */
export const TITLE_SCAN_TERMS = Object.freeze({
homogeneous_genre: Object.freeze(['霸总', '重生', '逆袭', '甜宠', '穿越']),
title_lowbrow: Object.freeze(['娇妻', '嫩模', '一夜情', '跪舔']),
});

export const FIELD_P2_ERROR_CODES = Object.freeze({
INVALID_INPUT: 'INVALID_INPUT',
MISSING_GATE: 'MISSING_GATE',
PLACEHOLDER_GATE: 'PLACEHOLDER_GATE',
MISSING_EVIDENCE: 'MISSING_EVIDENCE',
GATE_DECLARED_FAIL: 'GATE_DECLARED_FAIL',
UNRESOLVED_FAILURE_FLAGS: 'UNRESOLVED_FAILURE_FLAGS',
CAPACITY_RECOMMENDED_OUT_OF_RANGE: 'CAPACITY_RECOMMENDED_OUT_OF_RANGE',
CAPACITY_EXACT_LOCKED_EARLY: 'CAPACITY_EXACT_LOCKED_EARLY',
EPISODE_DURATION_OUT_OF_RANGE: 'EPISODE_DURATION_OUT_OF_RANGE',
INVALID_RHYTHM_GEAR: 'INVALID_RHYTHM_GEAR',
E37_NEGATIVE_PSEUDO_ACTION: 'E37_NEGATIVE_PSEUDO_ACTION',
VIS01_PURE_PSYCH_NO_EXTERNALIZATION: 'VIS01_PURE_PSYCH_NO_EXTERNALIZATION',
VIS02_ABSTRACT_NO_VISUAL_CARRIER: 'VIS02_ABSTRACT_NO_VISUAL_CARRIER',
MARKET_NOT_SELECTED: 'MARKET_NOT_SELECTED',
MARKET_INVALID: 'MARKET_INVALID',
COMPLIANCE_HIT: 'COMPLIANCE_HIT',
});

export const FIELD_P2_WARNING_CODES = Object.freeze({
THIN_GATE_CONTENT: 'THIN_GATE_CONTENT',
PLACEHOLDER_EMBEDDED: 'PLACEHOLDER_EMBEDDED',
DUPLICATE_GATE_TEXT: 'DUPLICATE_GATE_TEXT',
EVIDENCE_REUSED_ACROSS_GATES: 'EVIDENCE_REUSED_ACROSS_GATES',
UNKNOWN_GATE: 'UNKNOWN_GATE',
EVOLUTION_BLIND_SPOT_UNDECLARED: 'EVOLUTION_BLIND_SPOT_UNDECLARED',
ROUNDS_MISSING: 'ROUNDS_MISSING',
EPISODE_DURATION_MISSING: 'EPISODE_DURATION_MISSING',
EPISODE_DURATION_DEVIATION: 'EPISODE_DURATION_DEVIATION',
PAYWALL_MISSING: 'PAYWALL_MISSING',
PAYWALL_EPISODE_NOT_FOUND: 'PAYWALL_EPISODE_NOT_FOUND',
PAYWALL_HOOK_MISSING: 'PAYWALL_HOOK_MISSING',
CLIMAX_STREAK_NO_BREATHING: 'CLIMAX_STREAK_NO_BREATHING',
BREATHING_WITHOUT_CONDITION: 'BREATHING_WITHOUT_CONDITION',
RHYTHM_GEAR_MISSING: 'RHYTHM_GEAR_MISSING',
CONFLICT_FORMULA_REPEAT: 'CONFLICT_FORMULA_REPEAT',
OPENING_HOOK_MISSING: 'OPENING_HOOK_MISSING',
LONG_SHOT_RED_LINE: 'LONG_SHOT_RED_LINE',
E38_PROP_HANDOFF_NO_SOURCE: 'E38_PROP_HANDOFF_NO_SOURCE',
E39_GHOST_QUESTION: 'E39_GHOST_QUESTION',
E40_FAKE_SCENE_CUT: 'E40_FAKE_SCENE_CUT',
VIS03_SPACETIME_JUMP_NO_TRANSITION: 'VIS03_SPACETIME_JUMP_NO_TRANSITION',
VIS04_MONOLOGUE_TOO_LONG_NO_VISUAL: 'VIS04_MONOLOGUE_TOO_LONG_NO_VISUAL',
UNKNOWN_COMPLIANCE_CATEGORY: 'UNKNOWN_COMPLIANCE_CATEGORY',
SECTION_MISSING: 'SECTION_MISSING',
});

/* ---------------------------------------------------------------------------
* 基础工具（风格对齐 fieldP1Roundtable）
* ------------------------------------------------------------------------- */

function isPlainObject(v) {
return v!== null && typeof v === 'object' &&!Array.isArray(v);
}
function cleanStr(v) {
return typeof v === 'string'? v.trim(): '';
}
function deepFreeze(value) {
if (value === null || typeof value!== 'object' || Object.isFrozen(value)) return value;
for (const key of Object.keys(value)) deepFreeze(value[key]);
return Object.freeze(value);
}
function makeIssue(code, path, message, details = {}) {
return { code, path, message,...details};
}
function round2(n) {
return Math.round(n * 100) / 100;
}

/* ---------------------------------------------------------------------------
* 清单门通用校验：存在 + 非空非占位 + 证据引用，不主观打分
* ------------------------------------------------------------------------- */

function normalizeEvidenceRefs(entry) {
const raw = entry.evidence?? entry.evidenceRefs?? entry.refs?? entry.citations
?? (entry.evidenceRef!== undefined? [entry.evidenceRef]: []);
const list = Array.isArray(raw)? raw: [raw];
const refs = [];
for (const item of list) {
if (typeof item === 'string' && item.trim()) refs.push(item.trim());
else if (isPlainObject(item)) {
const ref = cleanStr(item.ref?? item.locator?? item.id?? item.location);
if (ref) refs.push(ref);
}
}
return [...new Set(refs)];
}

function normalizeEntry(raw) {
if (typeof raw === 'string') return { text: raw.trim(), evidenceRefs: [], status: ''};
if (!isPlainObject(raw)) return null;
return {
text: cleanStr(raw.text?? raw.content?? raw.summary?? raw.description?? raw.statement),
evidenceRefs: normalizeEvidenceRefs(raw),
status: cleanStr(raw.status?? raw.result?? raw.verdict).toUpperCase(),
raw,
};
}

/** 把多种入参形态归一为 Map<gateId, entry>：数组 / {gates:{}} / {entries:[]} / 直接映射。 */
function normalizeGateEntries(input, gateDefs) {
const known = new Set(gateDefs.map((g) => g.gateId));
const entries = new Map();
const unknownKeys = [];
const put = (key, raw) => {
const gateId = GATE_ALIASES[cleanStr(key)] || cleanStr(key);
if (!known.has(gateId)) { unknownKeys.push(cleanStr(key)); return;}
if (!entries.has(gateId)) entries.set(gateId, normalizeEntry(raw));
};
if (Array.isArray(input)) {
for (const item of input) {
if (isPlainObject(item)) put(item.gateId?? item.id?? item.key?? item.gate, item);
}
} else if (isPlainObject(input)) {
const source = isPlainObject(input.gates)? input.gates
: Array.isArray(input.entries)? null: input;
if (Array.isArray(input.entries)) {
for (const item of input.entries) {
if (isPlainObject(item)) put(item.gateId?? item.id?? item.key?? item.gate, item);
}
} else if (source) {
for (const [key, raw] of Object.entries(source)) {
if (['failureFlags', 'failure_flags', 'capacity', 'rounds'].includes(key)) continue;
put(key, raw);
}
}
}
return { entries, unknownKeys};
}

function isPlaceholderOnly(text) {
const stripped = text.replace(/[\s。．.，,、:：;；!！?？'"“”‘’()（）[\]]/g, '').toLowerCase();
if (!stripped) return true;
return PLACEHOLDER_TERMS.some((t) => stripped === t.replace(/\s/g, ''));
}

function validateChecklist(kindLabel, gateDefs, input, pathPrefix) {
const errors = [];
const warnings = [];
const { entries, unknownKeys} = normalizeGateEntries(input, gateDefs);
for (const key of unknownKeys) {
warnings.push(makeIssue('UNKNOWN_GATE', pathPrefix,
`${kindLabel}出现未知门「${key}」，不在 ${gateDefs.length} 门清单内，已忽略`,
{ gateKey: key}));
}

const passed = [];
const missing = [];
const failed = [];
const textOwners = new Map(); // 归一文本 -> 首个 gateId，防复制凑数
const evidenceOwners = new Map(); // 证据 ref -> Set<gateId>

for (const def of gateDefs) {
const path = `${pathPrefix}.${def.gateId}`;
const entry = entries.get(def.gateId);
if (!entry) {
missing.push(def.gateId);
errors.push(makeIssue('MISSING_GATE', path,
`${kindLabel}缺门：${def.label}（${def.gateId}）未填写`,
{ gateId: def.gateId, label: def.label}));
continue;
}
let gateOk = true;
if (!entry.text || isPlaceholderOnly(entry.text)) {
gateOk = false;
errors.push(makeIssue('PLACEHOLDER_GATE', path,
`${kindLabel}「${def.label}」为空或占位空话（${JSON.stringify(entry.text || '')}），须写实内容`,
{ gateId: def.gateId, label: def.label}));
} else {
if (entry.text.length < FIELD_P2_LIMITS.minGateTextChars) {
warnings.push(makeIssue('THIN_GATE_CONTENT', path,
`${kindLabel}「${def.label}」说明仅 ${entry.text.length} 字，疑似空话，请补具体内容`,
{ gateId: def.gateId}));
}
const embedded = PLACEHOLDER_TERMS.find((t) => t.length >= 2
&& entry.text.toLowerCase().includes(t));
if (embedded) {
warnings.push(makeIssue('PLACEHOLDER_EMBEDDED', path,
`${kindLabel}「${def.label}」正文含占位词「${embedded}」，请确认已填实`,
{ gateId: def.gateId, term: embedded}));
}
const normText = entry.text.replace(/\s/g, '');
if (textOwners.has(normText)) {
warnings.push(makeIssue('DUPLICATE_GATE_TEXT', path,
`${kindLabel}「${def.label}」与「${textOwners.get(normText)}」说明完全相同，疑似复制凑数`,
{ gateId: def.gateId, duplicateOf: textOwners.get(normText)}));
} else {
textOwners.set(normText, def.gateId);
}
}
if (entry.evidenceRefs.length === 0) {
gateOk = false;
errors.push(makeIssue('MISSING_EVIDENCE', `${path}.evidence`,
`${kindLabel}「${def.label}」缺证据引用（来源范围/事件 ID/锁定字段等），简化版只验存在+非空+证据`,
{ gateId: def.gateId, label: def.label}));
}
for (const ref of entry.evidenceRefs) {
if (!evidenceOwners.has(ref)) evidenceOwners.set(ref, new Set());
evidenceOwners.get(ref).add(def.gateId);
}
if (['FAIL', 'REVISE', 'REJECTED', '不通过', '退回'].includes(entry.status)) {
gateOk = false;
errors.push(makeIssue('GATE_DECLARED_FAIL', `${path}.status`,
`${kindLabel}「${def.label}」自报状态 ${entry.status}，未清零不得锁定`,
{ gateId: def.gateId, status: entry.status}));
}
if (gateOk) passed.push(def.gateId);
else failed.push(def.gateId);
}

for (const [ref, owners] of evidenceOwners) {
if (owners.size > FIELD_P2_LIMITS.evidenceReuseWarnGates) {
warnings.push(makeIssue('EVIDENCE_REUSED_ACROSS_GATES', pathPrefix,
`证据「${ref}」被 ${owners.size} 门共用，疑似万金油凑数，请逐门挂具体引用`,
{ evidenceRef: ref, gateIds: [...owners]}));
}
}

const failureFlags = isPlainObject(input)
? (input.failureFlags?? input.failure_flags?? []): [];
if (Array.isArray(failureFlags) && failureFlags.length > 0) {
errors.push(makeIssue('UNRESOLVED_FAILURE_FLAGS', `${pathPrefix}.failureFlags`,
`${kindLabel}存在未解决退回标记：${failureFlags.map(String).join('、')}，清零前不得锁定`,
{ failureFlags: failureFlags.map(String)}));
}

const completeness = {
total: gateDefs.length,
passed: passed.length,
missing,
failed,
ratio: gateDefs.length? round2(passed.length / gateDefs.length): 0,
percent: gateDefs.length? round2((passed.length / gateDefs.length) * 100): 0,
};
return { errors, warnings, completeness, entries};
}

function checklistResult(kindLabel, gateDefs, input, pathPrefix, extra) {
const { errors, warnings, completeness} = validateChecklist(kindLabel, gateDefs, input, pathPrefix);
if (extra) extra(errors, warnings);
const result = {
schemaVersion: FIELD_P2_SCHEMA_VERSION,
ok: errors.length === 0,
errors,
warnings,
completeness,
summary: {
kind: kindLabel,
total: completeness.total,
passed: completeness.passed,
missingCount: completeness.missing.length,
errorCount: errors.length,
warningCount: warnings.length,
},
};
result.report = [
`${kindLabel}清单校验：${completeness.passed}/${completeness.total} 门通过`
+ `（${completeness.percent}%），缺 ${completeness.missing.length} 门，`
+ `error ${errors.length} / warning ${warnings.length}`,
...errors.map((e) => `[error:${e.code}] ${e.message}`),
...warnings.map((w) => `[warning:${w.code}] ${w.message}`),
].join('\n');
return deepFreeze(result);
}

/**
* IP 12 门简化校验。input: { gates: { gateId: {text, evidence:[ref...]}}}
* 或 entries 数组或直接映射；可带 failureFlags。
* 演化容量门若声明 abilityStart/cognitionStart 缺一 → warning（原文增补判据）。
*/
export function validateIpGates(input = {}) {
return checklistResult('IP 12 门', IP_GATES, input, 'ip', (errors, warnings) => {
const { entries} = normalizeGateEntries(input, IP_GATES);
const evo = entries.get('evolution_capacity');
if (evo && isPlainObject(evo.raw)) {
const hasAbility = Boolean(cleanStr(evo.raw.abilityStart?? evo.raw.ability_start));
const hasCognition = Boolean(cleanStr(evo.raw.cognitionStart?? evo.raw.cognition_start));
if (hasAbility!== hasCognition) {
warnings.push(makeIssue('EVOLUTION_BLIND_SPOT_UNDECLARED', 'ip.evolution_capacity',
'演化容量门须同时声明能力起点盲区（abilityStart）与认知起点盲区（cognitionStart），防主角开局满级零转变',
{ gateId: 'evolution_capacity'}));
}
}
});
}

/**
* 圣经 15 门简化校验。input 同上，可带 capacity:
* { rangeMin, rangeMax, recommended, exactCountLocked}——
* 推荐集数须落区间内，阶段③精确集数不得提前锁定（原文 §2.19/2.22）。
*/
export function validateBibleGates(input = {}) {
return checklistResult('圣经 15 门', BIBLE_GATES, input, 'bible', (errors) => {
const capacity = isPlainObject(input) && isPlainObject(input.capacity)? input.capacity: null;
if (!capacity) return;
const min = Number(capacity.rangeMin?? capacity.episodeRangeMin);
const max = Number(capacity.rangeMax?? capacity.episodeRangeMax);
const recommended = Number(capacity.recommended?? capacity.recommendedEpisodeCount);
if (Number.isFinite(min) && Number.isFinite(max) && Number.isFinite(recommended)
&& (recommended < min || recommended > max)) {
errors.push(makeIssue('CAPACITY_RECOMMENDED_OUT_OF_RANGE', 'bible.capacity.recommended',
`容量诊断推荐集数 ${recommended} 不在区间 [${min}, ${max}] 内`,
{ rangeMin: min, rangeMax: max, recommended}));
}
if (capacity.exactCountLocked === true || capacity.exact_count_locked === true) {
errors.push(makeIssue('CAPACITY_EXACT_LOCKED_EARLY', 'bible.capacity.exactCountLocked',
'圣经阶段只给集数区间与推荐值，精确集数须留待分集阶段锁定（exactCountLocked 应为 false）',
{}));
}
});
}

/** 分集九轮清单简化校验。input 同 IP 门形态。 */
export function validateEpisodeRounds(input = {}) {
return checklistResult('分集九轮', EPISODE_ROUNDS, input, 'episodeRounds');
}

/* ---------------------------------------------------------------------------
* 分集计划：九轮清单 + 平台节奏/呼吸档/镜头红线简化校验
* ------------------------------------------------------------------------- */

const GEAR_IDS = new Set(RHYTHM_GEARS.map((g) => g.gearId));
const GEAR_ALIASES = Object.freeze(Object.fromEntries(
RHYTHM_GEARS.map((g) => [g.label, g.gearId]),
));
const BREATHING_IDS = new Set(BREATHING_CONDITIONS.map((c) => c.conditionId));
const BREATHING_ALIASES = Object.freeze(Object.fromEntries(
BREATHING_CONDITIONS.map((c) => [c.label, c.conditionId]),
));

function normalizeGear(raw) {
const key = cleanStr(raw);
if (!key) return null;
if (GEAR_IDS.has(key)) return key;
return GEAR_ALIASES[key] || null;
}

function episodeBreathingBeats(ep) {
const beats = [];
if (Array.isArray(ep.breathingBeats)) beats.push(...ep.breathingBeats);
if (isPlainObject(ep.breathing)) beats.push(ep.breathing);
if (ep.hasBreathing === true && beats.length === 0) beats.push({});
return beats;
}

function isClimaxEpisode(ep, gear) {
const intensity = cleanStr(ep.intensity?? ep.pace).toLowerCase();
return ['climax', 'high', 'peak', '高潮', '强钩子'].includes(intensity)
|| gear === 'high_density_hook';
}

/**
* 分集计划校验。input: {
* rounds?: 九轮清单（同 validateEpisodeRounds 入参，缺失只 warning）,
* rhythmGear?: 计划级节奏档, paywallEpisodes?: [集号...],
* episodes: [{ episodeNo, durationSeconds, targetDurationSeconds?,
* durationWaiver?, rhythmGear?, intensity?, breathingBeats?:
* [{condition, note}], hook?, localPayoff?, paywall?, openingHook?,
* conflictSignature?, shots?: [{durationSeconds}]}]
*}
* 集长 60–180 秒为原文合同（越界 error，带完整单元豁免理由降 warning）；
* 偏离目标/付费卡点/连续高潮阈值为我方量化，只 warning。
*/
export function validateEpisodePlan(input = {}) {
const errors = [];
const warnings = [];
const plan = isPlainObject(input)? input: {};
const episodes = Array.isArray(plan.episodes)? plan.episodes: [];

let roundsCompleteness = null;
if (plan.rounds!== undefined) {
const rounds = validateChecklist('分集九轮', EPISODE_ROUNDS, plan.rounds, 'episodePlan.rounds');
errors.push(...rounds.errors);
warnings.push(...rounds.warnings);
roundsCompleteness = rounds.completeness;
} else {
warnings.push(makeIssue('ROUNDS_MISSING', 'episodePlan.rounds',
'未提供分集九轮清单，仅校验逐集节奏；立项锁定前须补九轮', {}));
}

const planGearRaw = plan.rhythmGear?? plan.paceGear;
const planGear = normalizeGear(planGearRaw);
if (planGearRaw!== undefined && cleanStr(planGearRaw) &&!planGear) {
errors.push(makeIssue('INVALID_RHYTHM_GEAR', 'episodePlan.rhythmGear',
`节奏档「${planGearRaw}」不在四档内：${RHYTHM_GEARS.map((g) => g.label).join(' / ')}`,
{ rhythmGear: planGearRaw}));
}
let anyGear = Boolean(planGear);

const paywallNos = new Set(
(Array.isArray(plan.paywallEpisodes)? plan.paywallEpisodes: [])
.map((n) => Number(n)).filter(Number.isFinite),
);
episodes.forEach((ep, i) => {
if (isPlainObject(ep) && ep.paywall === true) {
paywallNos.add(Number(ep.episodeNo?? ep.no?? i + 1));
}
});

let climaxStreak = 0;
let prevSignature = null;
let signatureStreak = 0;

episodes.forEach((rawEp, index) => {
const ep = isPlainObject(rawEp)? rawEp: {};
const no = Number(ep.episodeNo?? ep.no?? index + 1);
const path = `episodePlan.episodes[${index}]`;

const gearRaw = ep.rhythmGear?? ep.paceGear;
const gear = normalizeGear(gearRaw) || planGear;
if (gearRaw!== undefined && cleanStr(gearRaw) &&!normalizeGear(gearRaw)) {
errors.push(makeIssue('INVALID_RHYTHM_GEAR', `${path}.rhythmGear`,
`第 ${no} 集节奏档「${gearRaw}」不在四档内`, { episodeNo: no}));
}
if (gear) anyGear = true;

const duration = Number(ep.durationSeconds?? ep.duration);
const target = Number(ep.targetDurationSeconds?? ep.targetDuration)
|| FIELD_P2_LIMITS.durationDefaultSeconds;
if (!Number.isFinite(duration)) {
warnings.push(makeIssue('EPISODE_DURATION_MISSING', `${path}.durationSeconds`,
`第 ${no} 集未声明集长，无法做容量偏差校验`, { episodeNo: no}));
} else if (duration < FIELD_P2_LIMITS.durationMinSeconds
|| duration > FIELD_P2_LIMITS.durationMaxSeconds) {
const waiver = cleanStr(ep.durationWaiver?? ep.waiverReason);
const issue = makeIssue('EPISODE_DURATION_OUT_OF_RANGE', `${path}.durationSeconds`,
`第 ${no} 集集长 ${duration} 秒超出原文合同 `
+ `${FIELD_P2_LIMITS.durationMinSeconds}–${FIELD_P2_LIMITS.durationMaxSeconds} 秒`
+ (waiver? `（已声明完整单元豁免：${waiver}）`: '，完整故事单元优先但须声明豁免理由'),
{ episodeNo: no, durationSeconds: duration});
(waiver? warnings: errors).push(issue);
} else if (Math.abs(duration - target) / target > FIELD_P2_LIMITS.durationDeviationWarnRatio) {
warnings.push(makeIssue('EPISODE_DURATION_DEVIATION', `${path}.durationSeconds`,
`第 ${no} 集集长 ${duration} 秒偏离目标 ${target} 秒超 `
+ `${FIELD_P2_LIMITS.durationDeviationWarnRatio * 100}%（我方量化提示），查容量忽胖忽瘦`,
{ episodeNo: no, durationSeconds: duration, targetDurationSeconds: target}));
}

if (index === 0 &&!cleanStr(ep.openingHook?? ep.hook)) {
warnings.push(makeIssue('OPENING_HOOK_MISSING', `${path}.openingHook`,
'第 1 集未声明开场钩子，平台节奏红线：开场 3 秒须有悬念或反差', { episodeNo: no}));
}

for (const beat of episodeBreathingBeats(ep)) {
const condRaw = isPlainObject(beat)? cleanStr(beat.condition?? beat.type): cleanStr(beat);
const cond = BREATHING_IDS.has(condRaw)? condRaw: BREATHING_ALIASES[condRaw];
const note = isPlainObject(beat)? cleanStr(beat.note?? beat.reason): '';
if (!cond ||!note) {
warnings.push(makeIssue('BREATHING_WITHOUT_CONDITION', `${path}.breathingBeats`,
`第 ${no} 集呼吸拍未勾选六合法条件之一或缺说明（情绪变化/悬念加深/关系变化/`
+ '关键信息释放/视觉记忆点/动作蓄力），慢镜须有功能',
{ episodeNo: no}));
}
}

if (isClimaxEpisode(ep, gear) && episodeBreathingBeats(ep).length === 0) {
climaxStreak += 1;
if (climaxStreak === FIELD_P2_LIMITS.climaxStreakWarn) {
warnings.push(makeIssue('CLIMAX_STREAK_NO_BREATHING', path,
`连续 ${climaxStreak} 集高潮/高密度且无呼吸拍（我方量化提示），观众疲劳风险，`
+ '插入合法呼吸或降档', { episodeNo: no, streak: climaxStreak}));
}
} else {
climaxStreak = 0;
}

const signature = cleanStr(ep.conflictSignature
?? (isPlainObject(ep.conflict)? `${ep.conflict.pressurePattern || ''}×${ep.conflict.resolutionPattern || ''}`: ''));
if (signature && signature === prevSignature) {
signatureStreak += 1;
if (signatureStreak === FIELD_P2_LIMITS.conflictRepeatWarn) {
warnings.push(makeIssue('CONFLICT_FORMULA_REPEAT', path,
`连续 ${signatureStreak} 集相同冲突公式「${signature}」，原文红线须重排防重复`,
{ episodeNo: no, conflictSignature: signature}));
}
} else {
signatureStreak = signature? 1: 0;
}
prevSignature = signature || null;

if (Array.isArray(ep.shots)) {
ep.shots.forEach((shot, shotIndex) => {
const shotDuration = Number(isPlainObject(shot)? shot.durationSeconds: NaN);
if (Number.isFinite(shotDuration)
&& shotDuration > FIELD_P2_LIMITS.longShotWarnSeconds) {
warnings.push(makeIssue('LONG_SHOT_RED_LINE', `${path}.shots[${shotIndex}]`,
`第 ${no} 集镜 ${shotIndex + 1} 长 ${shotDuration} 秒超我方镜头红线 `
+ `${FIELD_P2_LIMITS.longShotWarnSeconds} 秒，确认有信息/情绪/关系变化支撑`,
{ episodeNo: no, shotIndex, durationSeconds: shotDuration}));
}
});
}
});

if (episodes.length > 0 &&!anyGear) {
warnings.push(makeIssue('RHYTHM_GEAR_MISSING', 'episodePlan.rhythmGear',
'未记录节奏四档（计划级或逐集），原文要求记录并传给下游分镜', {}));
}

if (episodes.length >= FIELD_P2_LIMITS.paywallMinEpisodes && paywallNos.size === 0) {
warnings.push(makeIssue('PAYWALL_MISSING', 'episodePlan.paywallEpisodes',
`${episodes.length} 集计划未声明付费卡点（我方量化提示），长剧须落卡点与钩子兑现`,
{ episodeCount: episodes.length}));
}
for (const no of paywallNos) {
const ep = episodes.find((e, i) => Number(isPlainObject(e)? (e.episodeNo?? e.no?? i + 1): i + 1) === no);
if (!ep) {
warnings.push(makeIssue('PAYWALL_EPISODE_NOT_FOUND', 'episodePlan.paywallEpisodes',
`付费卡点集 ${no} 不在逐集计划内`, { episodeNo: no}));
} else if (!cleanStr(ep.hook) &&!cleanStr(ep.localPayoff)) {
warnings.push(makeIssue('PAYWALL_HOOK_MISSING', 'episodePlan.paywallEpisodes',
`付费卡点第 ${no} 集未声明钩子或局部兑现，卡点须有具体等待问题`,
{ episodeNo: no}));
}
}

const result = {
schemaVersion: FIELD_P2_SCHEMA_VERSION,
ok: errors.length === 0,
errors,
warnings,
completeness: roundsCompleteness,
summary: {
episodeCount: episodes.length,
rhythmGear: planGear,
paywallEpisodes: [...paywallNos].sort((a, b) => a - b),
errorCount: errors.length,
warningCount: warnings.length,
},
};
result.report = [
`分集计划校验：${episodes.length} 集，节奏档 ${planGear || '未记录'}，`
+ `付费卡点 ${[...paywallNos].join('、') || '无'}，`
+ `error ${errors.length} / warning ${warnings.length}`,
...errors.map((e) => `[error:${e.code}] ${e.message}`),
...warnings.map((w) => `[warning:${w.code}] ${w.message}`),
].join('\n');
return deepFreeze(result);
}

/* ---------------------------------------------------------------------------
* E37–E40 视听可拍性（原文语义）+ VIS-01~04 我方补充门
* ------------------------------------------------------------------------- */

const POSITIVE_ACTION_RE = /抬|转身|上前|后退|伸手|握|推|拉|站|坐|走|跑|看向|盯住|点头|摇头|皱眉|攥|拍|指|递|接|放下|拿起|起身|跪下|弯腰|回头|停步|敲|推开|关上/;
const E37_STRONG_RE = /非但没|看都没看|连[^，。；]{1,6}都没|眼角都没|毫无反应|无动于衷地站着/;
const E37_GENERIC_RE = /(没|未)(跪|退|看|扫|动|说话|哭|笑|回头|应声)/;
const PSYCH_RE = /心想|暗想|内心|心里想|心中暗|默默想着|感到(绝望|恐惧|愤怒|悲伤|无助)|意识到自己|在心里/;
const ABSTRACT_TERMS = ['命运', '宿命', '气场', '威压', '灵魂深处', '无形的力量', '冥冥之中', '天意'];
const VISUAL_CARRIER_RE = /特写|道具|光影|影子|声响|震动|裂纹|印记|屏幕|字幕|物件|信物/;
const ABSTRACT_HANDOFF_NOUNS = ['话茬', '话头', '重任', '目光', '眼神', '任务', '摊子', '话题'];
const GENERIC_QUESTION_TERMS = new Set(['东西', '意思', '情况', '办法', '回事', '玩意', '什么', '这个', '那个']);
const TIME_JUMP_RE = /多年后|数日后|数月后|转眼间|与此同时的另一边|另一边，/;
const TRANSITION_RE = /转场|淡入|淡出|字幕|蒙太奇|闪回|叠化|切至/;

function stripQuoted(text) {
return text.replace(/[“「『][^”」』]*[”」』]/g, '');
}

function normalizeScenes(input) {
const src = isPlainObject(input)? input: {};
if (Array.isArray(src.scenes)) return src.scenes;
if (Array.isArray(src.lines) || Array.isArray(src.elements)) {
return [{ sceneId: 'S1', elements: src.lines || src.elements}];
}
return [];
}

function sceneElements(scene) {
if (!isPlainObject(scene)) return [];
const list = scene.elements?? scene.lines?? scene.beats?? [];
return Array.isArray(list)? list: [];
}

function elementKind(el) {
const raw = cleanStr(el.kind?? el.type).toLowerCase();
if (['action', '动作'].includes(raw)) return 'action';
if (['dialogue', '台词', '对白'].includes(raw)) return 'dialogue';
if (['monologue', 'inner', '内心独白', '独白'].includes(raw)) return 'monologue';
if (['narration', '旁白', '画外音', 'vo'].includes(raw)) return 'narration';
if (['transition', '转场'].includes(raw)) return 'transition';
return raw || 'action';
}

/**
* 视听可拍性校验。input: {
* knownTerms?: 前集已知专名[], prevKnownTerms?: 同义,
* scenes: [{ sceneId, location, time, characters: [],
* isFlashback?, timeJump?, transition?,
* elements: [{ kind: action|dialogue|narration|monologue|transition,
* speaker?, text, source?, visualCarrier?, externalAction?,
* visualCounterpoint?, abstractConcept?}]}]
*}
* E37 error（原文硬拦截）/ E38–E40 warning；VIS-01/02 error、VIS-03/04
* warning（我方补充门，对应差距文档「纯心理/不可拍抽象戏」概括）。
*/
export function validateShootability(input = {}) {
const errors = [];
const warnings = [];
const src = isPlainObject(input)? input: {};
const scenes = normalizeScenes(src);
const knownTerms = [...(src.knownTerms || []),...(src.prevKnownTerms || [])]
.map(cleanStr).filter(Boolean);
let priorText = knownTerms.join('\n');
let prevSceneMeta = null;

scenes.forEach((rawScene, sceneIndex) => {
const scene = isPlainObject(rawScene)? rawScene: {};
const sceneId = cleanStr(scene.sceneId?? scene.id) || `S${sceneIndex + 1}`;
const elements = sceneElements(scene);
const firstAction = elements.find((el) => isPlainObject(el) && elementKind(el) === 'action');
const hasTransition = Boolean(cleanStr(scene.transition))
|| elements.some((el) => isPlainObject(el) && elementKind(el) === 'transition')
|| TRANSITION_RE.test(cleanStr(firstAction?.text));

// VIS-03：声明/文本出现时空跳跃却无转场标记。
const jumpDeclared = scene.timeJump === true || scene.jump === true;
const jumpText = elements.some((el) => isPlainObject(el)
&& TIME_JUMP_RE.test(cleanStr(el.text)));
if ((jumpDeclared || jumpText) &&!hasTransition && scene.isFlashback!== true) {
warnings.push(makeIssue('VIS03_SPACETIME_JUMP_NO_TRANSITION', `scenes[${sceneIndex}]`,
`场 ${sceneId} 存在时空跳跃但无转场标记（转场/字幕/蒙太奇/闪回），观众易迷失`,
{ sceneId}));
}

// E40：相邻两场时空人全同、无位移/跳时 → 同空间假切场。
const meta = {
location: cleanStr(scene.location?? scene.space),
time: cleanStr(scene.time?? scene.timeOfDay),
characters: new Set((Array.isArray(scene.characters)? scene.characters: [])
.map(cleanStr).filter(Boolean)),
};
if (prevSceneMeta && meta.location && meta.location === prevSceneMeta.location
&& meta.time && meta.time === prevSceneMeta.time
&& meta.characters.size > 0
&& [...meta.characters].every((c) => prevSceneMeta.characters.has(c))
&& scene.isFlashback!== true &&!jumpDeclared &&!hasTransition
&&!/走进|走出|来到|离开|转身走向|位移|换到/.test(cleanStr(firstAction?.text))) {
warnings.push(makeIssue('E40_FAKE_SCENE_CUT', `scenes[${sceneIndex}]`,
`E40 同空间假切场：场 ${sceneId} 与上一场空间/时间/人物相同且无位移或跳时，`
+ '应合并场次或补真实过渡动作', { sceneId}));
}
prevSceneMeta = meta;

elements.forEach((rawEl, elIndex) => {
const el = isPlainObject(rawEl)? rawEl: {};
const kind = elementKind(el);
const text = cleanStr(el.text?? el.content);
const path = `scenes[${sceneIndex}].elements[${elIndex}]`;
if (!text) return;
const prevText = elIndex > 0? cleanStr(elements[elIndex - 1]?.text): '';

if (kind === 'action') {
const bare = stripQuoted(text); // E37 只扫动作行且排除引号内台词，防误报
if (E37_STRONG_RE.test(bare)
|| (E37_GENERIC_RE.test(bare) &&!POSITIVE_ACTION_RE.test(bare))) {
errors.push(makeIssue('E37_NEGATIVE_PSEUDO_ACTION', path,
`E37 否定式伪动作（摄影机拍不出）：「${text}」，改写为正向可见动作`
+ '（站姿/视线落点/手部动作）', { sceneId, text}));
}
// E38：接过实物须写清来源（同行/前一行/结构化 source）。
const handoff = bare.match(/(?:接过|接到)([^，。；、\s]{1,8})/);
if (handoff) {
const noun = handoff[1].replace(/^(了|的)/, '');
const isAbstract = ABSTRACT_HANDOFF_NOUNS.some((n) => noun.startsWith(n));
const hasSource = Boolean(cleanStr(el.source?? el.from?? el.sourceCharacter))
|| /从[^，。；]{1,12}(手中|手里|处|那里|桌上|怀里)|递来|递给|取出|拿出/.test(bare)
|| /递|取出|拿出|捧出/.test(prevText);
if (!isAbstract &&!hasSource) {
warnings.push(makeIssue('E38_PROP_HANDOFF_NO_SOURCE', path,
`E38 道具交接来源未闭环：「${text}」未写清从谁手中接过或从何处取出，`
+ '下游分镜会乱配递物人', { sceneId, text}));
}
}
}

if (kind === 'dialogue') {
// E39：反问前文未出现的专名 = 幽灵反问。
const ghost = text.match(/什么([一-鿿A-Za-z0-9]{2,8})[？?]/);
if (ghost) {
const term = ghost[1].replace(/(的|了|呢|啊|呀)$/, '');
if (term.length >= 2 &&!GENERIC_QUESTION_TERMS.has(term)
&&!priorText.includes(term)) {
warnings.push(makeIssue('E39_GHOST_QUESTION', path,
`E39 台词未提先知：「什么${term}？」中专名此前未出现且角色无从得知，`
+ '须先由对手抛话头或先亮物证', { sceneId, term, text}));
}
}
}

// VIS-01：纯心理描写无外化动作。
if ((kind === 'action' || kind === 'narration') && PSYCH_RE.test(text)
&&!cleanStr(el.externalAction) &&!POSITIVE_ACTION_RE.test(stripQuoted(text))) {
errors.push(makeIssue('VIS01_PURE_PSYCH_NO_EXTERNALIZATION', path,
`纯心理描写无外化动作：「${text}」，转成可见行为证据`
+ '（停手/核对记录/改变站位/试探对方等）', { sceneId, text}));
}

// VIS-02：抽象概念无视觉载体。
const abstractHit = cleanStr(el.abstractConcept)
|| ABSTRACT_TERMS.find((t) => text.includes(t));
if (abstractHit &&!cleanStr(el.visualCarrier) &&!VISUAL_CARRIER_RE.test(text)) {
errors.push(makeIssue('VIS02_ABSTRACT_NO_VISUAL_CARRIER', path,
`抽象概念「${abstractHit}」无视觉载体：「${text}」，须落到道具/光影/声响/`
+ '环境响应等可拍载体', { sceneId, term: abstractHit, text}));
}

// VIS-04：内心独白超长无画面对位。
if (kind === 'monologue' && text.length > FIELD_P2_LIMITS.monologueMaxCharsNoVisual
&&!cleanStr(el.visualCounterpoint?? el.picture?? el.visualCarrier)) {
warnings.push(makeIssue('VIS04_MONOLOGUE_TOO_LONG_NO_VISUAL', path,
`内心独白 ${text.length} 字超我方上限 ${FIELD_P2_LIMITS.monologueMaxCharsNoVisual} 字`
+ '且无画面对位，拆段并配可见动作/物证', { sceneId, chars: text.length}));
}

priorText += `\n${text}`;
});
});

const result = {
schemaVersion: FIELD_P2_SCHEMA_VERSION,
ok: errors.length === 0,
errors,
warnings,
summary: {
sceneCount: scenes.length,
errorCount: errors.length,
warningCount: warnings.length,
},
};
result.report = [
`视听可拍性校验（E37–E40 + VIS-01~04）：${scenes.length} 场，`
+ `error ${errors.length} / warning ${warnings.length}`,
...errors.map((e) => `[error:${e.code}] ${e.message}`),
...warnings.map((w) => `[warning:${w.code}] ${w.message}`),
].join('\n');
return deepFreeze(result);
}

/* ---------------------------------------------------------------------------
* 合规双轨市场锁
* ------------------------------------------------------------------------- */

const SEVERITY_RANK = Object.freeze({ none: 0, warning: 1, error: 2});
const CATEGORY_BY_ID = new Map(COMPLIANCE_CATEGORIES.map((c) => [c.categoryId, c]));

/** 某类别在某市场下的严格度；both 取两轨之严（并集+最大值语义）。 */
export function complianceSeverityFor(categoryId, market) {
const def = CATEGORY_BY_ID.get(CATEGORY_ALIASES[cleanStr(categoryId)] || cleanStr(categoryId));
if (!def ||!MARKETS.includes(market)) return null;
if (market === 'both') {
return SEVERITY_RANK[def.domestic] >= SEVERITY_RANK[def.overseas]
? def.domestic: def.overseas;
}
return def[market];
}

function normalizeMarket(raw) {
const key = cleanStr(raw).toLowerCase();
const aliases = { '国内': 'domestic', '海外': 'overseas', '双市场': 'both', 'both_markets': 'both'};
if (MARKETS.includes(key)) return key;
return aliases[cleanStr(raw)] || null;
}

/**
* 合规双轨校验。input: {
* market: 'domestic'|'overseas'|'both'（必填，未选 error 硬门不默认）,
* title?, promoText?, episodeTitles?: []（仅标题区小表扫描 E41）,
* hits?: [{ category, term, locator?, rewriteSuggestion?}]
* —— 红线命中由调用方（人工/上游机检）传入类别+命中词，
* 本模块按市场分轨定级，error 必带 rewriteSuggestion 改写建议。
*}
*/
export function validateCompliance(input = {}) {
const errors = [];
const warnings = [];
const src = isPlainObject(input)? input: {};
const marketRaw = src.market?? src.targetMarket;
const market = normalizeMarket(marketRaw);

if (marketRaw === undefined || marketRaw === null || cleanStr(marketRaw) === '') {
errors.push(makeIssue('MARKET_NOT_SELECTED', 'compliance.market',
'未选发行市场：立项须先定 domestic / overseas / both，硬门不默认，'
+ '防止国内与海外红线混线漏检', { market: null}));
} else if (!market) {
errors.push(makeIssue('MARKET_INVALID', 'compliance.market',
`市场「${marketRaw}」非法，只能是 domestic / overseas / both`,
{ market: marketRaw}));
}

const rawHits = [];
if (Array.isArray(src.hits)) {
src.hits.forEach((hit, i) => {
if (!isPlainObject(hit)) return;
rawHits.push({
category: cleanStr(hit.category?? hit.categoryId),
term: cleanStr(hit.term?? hit.word?? hit.text),
locator: cleanStr(hit.locator?? hit.location) || `hits[${i}]`,
rewriteSuggestion: cleanStr(hit.rewriteSuggestion),
source: 'input',
});
});
}
const titleZone = [src.title, src.promoText,
...(Array.isArray(src.episodeTitles)? src.episodeTitles: [])]
.map(cleanStr).filter(Boolean).join('\n');
if (titleZone) {
for (const [categoryId, terms] of Object.entries(TITLE_SCAN_TERMS)) {
for (const term of terms) {
if (titleZone.includes(term)) {
rawHits.push({
category: categoryId, term, locator: 'title/promo',
rewriteSuggestion: '', source: 'title_scan',
});
}
}
}
}

const hits = rawHits.map((hit) => {
const categoryId = CATEGORY_ALIASES[hit.category] || hit.category;
const def = CATEGORY_BY_ID.get(categoryId);
if (!def) {
warnings.push(makeIssue('UNKNOWN_COMPLIANCE_CATEGORY', 'compliance.hits',
`未知合规类别「${hit.category}」（命中词「${hit.term}」），按 warning 处理，`
+ '请映射到已知类别后重检', { category: hit.category, term: hit.term}));
return {
...hit, categoryId: categoryId || null, label: hit.category,
ruleCode: null, severity: market? 'warning': null,
rewriteSuggestion: hit.rewriteSuggestion || '人工复核该命中并给出改写方案',
};
}
const severity = market? complianceSeverityFor(categoryId, market): null;
return {
...hit,
categoryId,
label: def.label,
ruleCode: def.ruleCode,
severity,
rewriteSuggestion: hit.rewriteSuggestion || def.rewriteSuggestion,
};
});

for (const hit of hits) {
if (!hit.severity || hit.severity === 'none') continue;
const issue = makeIssue('COMPLIANCE_HIT', `compliance.${hit.locator}`,
`${hit.ruleCode} ${hit.label}命中「${hit.term}」@${hit.locator}`
+ `（市场 ${market}（${MARKET_LABELS[market]}）定级 ${hit.severity}）`,
{
categoryId: hit.categoryId, ruleCode: hit.ruleCode, term: hit.term,
locator: hit.locator, market, severity: hit.severity,
rewriteSuggestion: hit.rewriteSuggestion,
});
(hit.severity === 'error'? errors: warnings).push(issue);
}

const result = {
schemaVersion: FIELD_P2_SCHEMA_VERSION,
ok: errors.length === 0,
errors,
warnings,
market,
hits,
summary: {
market,
hitCount: hits.length,
errorHitCount: hits.filter((h) => h.severity === 'error').length,
warningHitCount: hits.filter((h) => h.severity === 'warning').length,
errorCount: errors.length,
warningCount: warnings.length,
},
};
result.report = [
`合规双轨校验：市场 ${market? `${market}（${MARKET_LABELS[market]}）`: '未选（硬门拦截）'}，`
+ `命中 ${hits.length} 条，error ${errors.length} / warning ${warnings.length}`,
...errors.map((e) => `[error:${e.code}] ${e.message}`
+ (e.rewriteSuggestion? `｜改写建议：${e.rewriteSuggestion}`: '')),
...warnings.map((w) => `[warning:${w.code}] ${w.message}`
+ (w.rewriteSuggestion? `｜改写建议：${w.rewriteSuggestion}`: '')),
].join('\n');
return deepFreeze(result);
}

/* ---------------------------------------------------------------------------
* 聚合校验：IP + 圣经 + 分集 + 可拍性 + 合规
* ------------------------------------------------------------------------- */

/**
* P2-B 聚合校验。input: { ip?, bible?, episodePlan?, script?|shootability?,
* compliance?, market?}。缺段 warning（SECTION_MISSING）；
* 市场未选无论段是否齐全都 error（合规硬门）。
* 返回 { ok, errors[], warnings[], summary, report} 对齐 P1 风格，
* summary.completeness 汇总三清单过/缺/占比。
*/
export function validateFieldP2(input = {}) {
const src = isPlainObject(input)? input: {};
const errors = [];
const warnings = [];
const sections = {};

const runSection = (name, label, raw, fn) => {
if (raw === undefined) {
warnings.push(makeIssue('SECTION_MISSING', name,
`聚合校验缺「${label}」段，未校验不等于通过`, { section: name}));
sections[name] = null;
return null;
}
const sectionResult = fn(raw);
sections[name] = sectionResult;
errors.push(...sectionResult.errors);
warnings.push(...sectionResult.warnings);
return sectionResult;
};

const ip = runSection('ip', 'IP 12 门', src.ip, validateIpGates);
const bible = runSection('bible', '圣经 15 门', src.bible, validateBibleGates);
const episodePlan = runSection('episodePlan', '分集计划',
src.episodePlan?? src.episodesPlan, validateEpisodePlan);
const shootability = runSection('shootability', '视听可拍性',
src.shootability?? src.script, validateShootability);

const complianceInput = isPlainObject(src.compliance)? {...src.compliance}: {};
if (complianceInput.market === undefined && src.market!== undefined) {
complianceInput.market = src.market;
}
const compliance = validateCompliance(complianceInput);
sections.compliance = compliance;
errors.push(...compliance.errors);
warnings.push(...compliance.warnings);

const completenessOf = (section) => (section? section.completeness: null);
const parts = [completenessOf(ip), completenessOf(bible),
episodePlan? episodePlan.completeness: null].filter(Boolean);
const totalGates = parts.reduce((sum, c) => sum + c.total, 0);
const passedGates = parts.reduce((sum, c) => sum + c.passed, 0);

const summary = {
market: compliance.market,
errorCount: errors.length,
warningCount: warnings.length,
completeness: {
ip: completenessOf(ip),
bible: completenessOf(bible),
episodeRounds: episodePlan? episodePlan.completeness: null,
overall: {
total: totalGates,
passed: passedGates,
missing: parts.flatMap((c) => c.missing),
ratio: totalGates? round2(passedGates / totalGates): 0,
percent: totalGates? round2((passedGates / totalGates) * 100): 0,
},
},
sections: Object.fromEntries(Object.entries(sections).map(([name, section]) => [
name,
section? { ok: section.ok, errorCount: section.errors.length, warningCount: section.warnings.length}: null,
])),
};

const result = {
schemaVersion: FIELD_P2_SCHEMA_VERSION,
ok: errors.length === 0,
errors,
warnings,
summary,
sections,
};
result.report = [
`字段分镜 P2-B 聚合校验：${result.ok? '通过': '拦截'}，`
+ `清单 ${passedGates}/${totalGates} 门（${summary.completeness.overall.percent}%），`
+ `市场 ${compliance.market || '未选'}，error ${errors.length} / warning ${warnings.length}`,
...errors.map((e) => `[error:${e.code}] ${e.message}`
+ (e.rewriteSuggestion? `｜改写建议：${e.rewriteSuggestion}`: '')),
...warnings.map((w) => `[warning:${w.code}] ${w.message}`),
].join('\n');
return deepFreeze(result);
}

export const validateFieldP2IpCompliance = validateFieldP2;
