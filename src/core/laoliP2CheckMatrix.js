/**
 * ReelNode - src/core/laoliP2CheckMatrix.js
 * 漫剧老李 P2-C：C1-C41 机检矩阵长尾 + 每镜八重筛选。
 * 纯函数、零依赖、确定性判定，不调用模型；报告为中文。
 *
 * 规则来源（只读文本提炼规则，零抄码，2026-12-27）：
 *  - 差距清单第 17 项：缺 C1-C41 细粒度机检矩阵与每镜八重筛选，
 *    高频致命条（C17b/C27/C28a-c/C29/C32）已在 P0/P1 优先编译，
 *    本模块补其余长尾，并把 41 条全量登记成注册表防静默漏检。
 *  - 老李机检手册（sd-qc-engine/references/machine-check-manual.md）：
 *    C1-C41 每条语义、FAIL/WARN 级别与子码（C17b/C27a-d/C28a-c/C29/
 *    C32 画面段三要素/C33 焦段/C34 资产段/C35 多人物层次/C36 长镜
 *    连续动作/C37 群体同动/C38 段间桥接/C39 竖屏空镜/C40 群像行为/
 *    C41 旧口径残留等）。只提炼判据语义，未复制 validate_prompt.py 实现。
 *  - 老李分镜引擎（sd-storyboard-engine/SKILL.md）：每镜八重筛选八维度
 *    （场景适配/情绪匹配/视感配比/人物出现策略/人物表演/镜头经济性/
 *    衔接/画面质感）+ 表演三要素（叙事/动作/表情，缺一即废镜；
 *    纯空镜须声明叙事功能）。
 *  - agy 设计审查（gemini-helium-high，2026-12-27）采纳要点：
 *    ① 输入是结构化 shots/segments 而非七段式投喂稿文本，强绑定
 *    Seedance 版本语法/七段式栏位/画风锁段的条目标 notApplicable 并说明；
 *    ② C18j 固定镜占比照搬老李 ≤10% 会误伤自家情绪锚点的静态推荐，
 *    放宽为文戏 >45% 或连排 ≥3 才告警（我方量化）；
 *    ③ C18m 段缝景别落差与 12 项细节的景别差方向相反，只在尾帧接力
 *    （relayDecision='relay'）时判落差 ≤1 档，硬切不判；
 *    ④ C27 不重报 P0 的 0.8 字/秒下限，只补对话段识别门控下的
 *    2.0 字/秒严格档 warning、开口次数、同人连占与全跳过元告警；
 *    ⑤ C40 群像严禁全局默认，只在公共空间/摆位 ≥3/显式 crowd 时开门；
 *    ⑥ 词表类质量检查只扫 expression/visual/action/tone，永不扫台词原文，
 *    永不升级 error。
 *
 * 我方量化（老李语义查不到或需适配结构化输入处，逐处标注）：
 *  - 编号连续性（归 C3）：镜号重复/跳号 error；时间轴断档/重叠 >0.05s error。
 *  - 时长总和偏差（归 C1 补充）：与 targetDurationSec 偏差 >10% warning、
 *    >25% error。
 *  - 素材编号引用（C34 结构化变体）：引用编号不在资产登记表 error；
 *    有引用却无登记表/资产段声明 warning。
 *  - 提示词段数格式（归 C7 补充）：promptSegments 段数与期望不符 error、
 *    空段 error、段标题重复 warning。
 *  - 禁用词（归 C12 补充）：options.forbiddenWords 命中 error
 *    （默认不扫台词，includeDialogueInForbidden 时才扫）。
 *  - 画面描述空洞（归 C32）：visual ≤6 字，或 <20 字且无具体名词 → warning。
 *  - C18p 景别占比简化为任一景别组 >60% warning（老李六组预算表
 *    区间未逐档搬运，避免小样本噪声；镜数 <10 不判）。
 *
 * 输入（全部可选，宽容别名，缺字段不臆造）：
 *  - 数组：shots[]；或对象 { shots, segments, characters, assets,
 *    aspectRatio, targetDurationSec, worldAnchor|era }；
 *    segments[] 每段可带 shots[]，无 shots 时段本身按一镜计。
 *  - shot 字段：id|shotId|number|shotNumber, durationSec|duration,
 *    startSec|start, sceneId|scene, visual|description|画面, action|动作,
 *    expression|表情, dialogue|line|台词, speaker, tone|语气, voice|voiceType,
 *    characters（字符串或 {name}）, shotSize|scale|景别, cameraAngle|angle|机位,
 *    movement|camera|运镜, focalLengthMm|focal, lighting|光影, background|背景,
 *    narrativeGoal|storyBeat|beat|purpose|叙事功能, emotion|情绪,
 *    prompt, promptSegments, assetRefs|refs, isEmptyShot|emptyShot,
 *    intentionalEmpty, depthLayer, eyelineTarget, transition|bridge,
 *    physics: { cameraReachable }, space, axisCrossing, unfinishedAction,
 *    tailMarginSec, freezeDeclared, longTakeIntent, aspectRatio。
 *  - segment 字段：id, shots, aspectRatio, lighting（段级光影基准，
 *    C32 光线方向由此继承、镜行只判背景）, blocking|placedCharacters
 *    （摆位人物账：[{name, position, backgroundAnchor, exit, moved}]）,
 *    crowd|backgroundCharacters（[{name, task|事务}]）, route|sceneType,
 *    bridge|transition|hardCutDeclared, relayDecision, era|worldAnchor,
 *    noOtherCharacters, monologue, intent。
 *  - characters 登记表：[{ name|id, ageAnchor|age, appearance|外观, voice }]；
 *    assets 登记表：[{ id }] 或 id 字符串数组。
 *
 * 聚合返回对齐 P1：{ ok, errors[], warnings[], issues[], summary, report,
 * eightGate, registrySummary, skippedRules[] }。
 */

export const LAOLI_P2_CHECK_MATRIX_SCHEMA_VERSION = '1.0.0';
export const CHECK_MATRIX_MODULE = 'laoliP2CheckMatrix';

/**
 * C1-C41 注册表：41 条齐全不缺号。
 * coveredBy = 已有模块名（该条主判据已在该模块，本模块至多补子项，
 * 见 note）/ 'laoliP2CheckMatrix'（长尾在本模块编译）/
 * 'notApplicable'（强绑定投喂稿文本或 Seedance 版本语法，结构化输入
 * 不适用，note 说明）。severity 为老李原级别 FAIL/WARN。
 */
export const CHECK_MATRIX_REGISTRY = Object.freeze([
  { id: 'C1', name: '时长预算', severity: 'FAIL', coveredBy: 'huobaoRules', note: '段时长上限已按引擎分层（Flow 8s/H3·Seedance 15s）；本模块补总时长与目标偏差；C1b 整5秒分段粒度为 Seedance 2.5 语法，不适用' },
  { id: 'C2', name: '切镜上限', severity: 'FAIL/WARN', coveredBy: 'laoliP0Pipeline', note: '节奏时钟管镜数区间、语速反推管单镜承载；老李单镜<3s告警与自家快节奏时钟冲突，不搬；C2d 短镜全身位移过载本模块补 warning' },
  { id: 'C3', name: '时间轴连续性', severity: 'FAIL', coveredBy: 'laoliP2CheckMatrix', note: '相邻镜断档/重叠/倒挂；我方量化补镜号重复/跳号' },
  { id: 'C4', name: '字符预算', severity: 'FAIL', coveredBy: 'notApplicable', note: '投喂稿单文件/段级字符上限，结构化 shots 无单一投喂稿拼装长度' },
  { id: 'C5', name: '版本语法', severity: 'FAIL/WARN', coveredBy: 'notApplicable', note: 'Seedance 2.0/2.5 专属提示词语法（[SFX:] 等），ReelNode 主链路非该版本' },
  { id: 'C6', name: '画幅回填与一致性', severity: 'FAIL/WARN', coveredBy: 'laoliP2CheckMatrix', note: '结构化 aspectRatio 多处互校 + 横竖构图词越界；文本栏位三处互校不适用' },
  { id: 'C7', name: '七段式栏位齐备', severity: 'FAIL', coveredBy: 'laoliP0Pipeline', note: '结构化 9 字段校验替代七段式；C7b/C7c 正则解析元检查不适用；本模块补提示词段数格式' },
  { id: 'C8', name: '首尾帧禁用', severity: 'FAIL', coveredBy: 'notApplicable', note: 'Seedance 2.0 版本限制；ReelNode 反而依赖尾帧接力' },
  { id: 'C9', name: '平台高危词', severity: 'FAIL', coveredBy: 'sensitiveRewrite', note: '敏感词分类检测与改写建议已覆盖，不另维护第二套词表' },
  { id: 'C10', name: '单镜过长', severity: 'WARN', coveredBy: 'laoliP2CheckMatrix', note: '单镜 >6s talking head 风险；声明长镜意图豁免' },
  { id: 'C11', name: '接续状态残留与末镜定格', severity: 'FAIL/WARN', coveredBy: 'laoliP2CheckMatrix', note: '废止栏位残留 error；C11b 末镜稳停定格/尾帧余量 warning，硬切豁免' },
  { id: 'C12', name: '否定式/规则词/占位污染', severity: 'WARN', coveredBy: 'laoliP2CheckMatrix', note: 'C12b 占位符 error；工作流规则词/裸转场术语 warning；我方量化补禁用词表' },
  { id: 'C13', name: '镜长雷同', severity: 'WARN', coveredBy: 'laoliP0Pipeline', note: '节奏时钟已判同长占比与方差，阈值更严，不重复判' },
  { id: 'C14', name: '画外声配额与声画分离', severity: 'FAIL/WARN', coveredBy: 'laoliP2CheckMatrix', note: 'OS 开口 error；OS/VO 镜数与字数配额 warning（VO 闭口细节项已覆盖）' },
  { id: 'C15', name: '拉伸凑时', severity: 'WARN', coveredBy: 'laoliP2CheckMatrix', note: '无台词单镜 >5s / 全段无台词 >10s；打戏段豁免' },
  { id: 'C16', name: '对白语气', severity: 'WARN', coveredBy: 'laoliP2CheckMatrix', note: 'C16b 语气缺失占比 / C16c 空泛结果词 / C16d 强情绪配闲适动作；C16a 声音词错位误报高不判' },
  { id: 'C17', name: '摆位必入画与站位连续', severity: 'WARN', coveredBy: 'laoliP1CameraPrevis', note: 'C17b 长对白关系镜已判 error 不重复报；本模块补 C17 摆位未入画/C17c 背景锚点/C17d 跨段漂移/C17e 新面孔未交代/C17f 单一方位权威' },
  { id: 'C18', name: '首镜锚定·景别·运镜门', severity: 'FAIL/WARN', coveredBy: 'laoliP2CheckMatrix', note: 'C18a/f/g/h/i/j/k/l/m/n/o/p 长尾编译；姿态回退 C18b 归 P0 状态账、荷兰角/大仰俯名额归 P1 机位预算，不重复判；C18c/e 误报高不判' },
  { id: 'C19', name: '禁令失效与首镜主体优先', severity: 'WARN', coveredBy: 'laoliP2CheckMatrix', note: 'C19a 裸禁令词 / C19c 首镜环境先于人物；C19e 禁止项栏目纪律为七段式栏位不适用，C19b/d 渲染避坑词法不判' },
  { id: 'C20', name: '首镜单主体·防克隆·物理因果', severity: 'WARN', coveredBy: 'laoliP2CheckMatrix', note: 'C20b 悬空代词 / C20e 过肩前景左右 / C20f 单人镜点名画外他角 / C20k 手部局部镜带台词；其余子项语义句式误报双高，留语义审片' },
  { id: 'C21', name: '打戏激烈度硬护栏', severity: 'WARN', coveredBy: 'laoliP1CameraPrevis', note: '打戏路由与七态相位已覆盖接触/顶点理念；本模块补 C21d 连3镜机位签名相同；位移/接触语义无结构化标记不硬判' },
  { id: 'C22', name: '打戏节奏与渲染负载', severity: 'WARN', coveredBy: 'laoliP1CameraPrevis', note: '七态相位近似速度四拍；本模块补 C22d 全身景别占比/贴脸连排；IAU 动作单元无数据结构不判' },
  { id: 'C23', name: '画风锁机检', severity: 'FAIL/WARN', coveredBy: 'notApplicable', note: '强绑定七段式 STYLE/PERFORMANCE 段与风格登记协议；画风基底禁忌已由 P1 style_taboo 承担' },
  { id: 'C24', name: '禁项单点纪律', severity: 'FAIL/WARN', coveredBy: 'notApplicable', note: '强绑定七段式强制禁止项栏位布局，结构化 shot 不存该文本块' },
  { id: 'C25', name: '表演指导层', severity: 'WARN', coveredBy: 'laoliP2CheckMatrix', note: 'C25a 抽象神态词 / C25b 群演同步词 / C25c 假表演词 / C25d 特写动作过载；C25e 过程链需时序解析不判' },
  { id: 'C26', name: '锚点继承门', severity: 'WARN', coveredBy: 'laoliP2CheckMatrix', note: 'C26a 世界锚 / C26b 年代物证冲突 / C26d 人物外观缺失；C26c 年龄锚归 P0 年龄锁；C26e-g 全能参考 @ 语法不适用' },
  { id: 'C27', name: '对话戏节奏与台词密度下限', severity: 'WARN', coveredBy: 'laoliP0Pipeline', note: '密度下限与对话镜占比已覆盖不重报；本模块补 C27a 对话段门控下 2.0 字/秒严格档/C27c 开口次数/C27d 同人连占/C27x 全跳过元告警' },
  { id: 'C28', name: '台词机械化探测', severity: 'WARN', coveredBy: 'laoliP1DialogueFact', note: 'C28a-c 与同口吻识别已完整覆盖，只报不改' },
  { id: 'C29', name: '资产状态偏离探测', severity: 'WARN', coveredBy: 'laoliP0Pipeline', note: '动态状态账本已判年龄/持物/姿态/服装突变，只报不改' },
  { id: 'C30', name: '外挂指纹与交接探针', severity: 'WARN', coveredBy: 'laoliP2CheckMatrix', note: 'C30c 声线锁交接 / C30l 特写≥3人；打戏外挂词法指纹与回执头不适用结构化输入' },
  { id: 'C31', name: '全流程交付契约门', severity: 'FAIL', coveredBy: 'notApplicable', note: '包级/文件级交付契约审计，非单组 shots 纯函数职责；阶段门禁已在 P0/P1 各自承载' },
  { id: 'C32', name: '画面段最低三要素', severity: 'WARN', coveredBy: 'laoliP2CheckMatrix', note: '背景元素 + 光线方向（段级光影基准继承时镜行只判背景）；纯空镜/微距大特写豁免；我方量化补画面描述空洞' },
  { id: 'C33', name: '镜行未标注焦段', severity: 'WARN', coveredBy: 'laoliP2CheckMatrix', note: '每镜须标 mm 焦段，极低误报' },
  { id: 'C34', name: '引用资产未附资产段', severity: 'WARN', coveredBy: 'laoliP2CheckMatrix', note: '结构化变体：素材编号引用不存在 error；有引用无登记表/资产段声明 warning' },
  { id: 'C35', name: '多人物镜未标层次', severity: 'WARN', coveredBy: 'laoliP2CheckMatrix', note: '同镜 ≥2 人须标前景/后景/虚焦层次；全景建立镜豁免' },
  { id: 'C36', name: '长镜连续动作一句带过', severity: 'WARN', coveredBy: 'laoliP2CheckMatrix', note: '仅单镜 ≥6s 触发从A到B连续路径 warning' },
  { id: 'C37', name: '背景多人同动未点名', severity: 'WARN', coveredBy: 'laoliP2CheckMatrix', note: '群体动作须点到人头或声明其余静止' },
  { id: 'C38', name: '段间缺桥接声明', severity: 'WARN', coveredBy: 'laoliP2CheckMatrix', note: '相邻段间须有桥接手段或显式硬切声明；机检只拦没想过，不拦刻意' },
  { id: 'C39', name: '竖屏空镜冗余', severity: 'WARN', coveredBy: 'laoliP2CheckMatrix', note: '仅 9:16 触发，16:9/21:9 永不触发；刻意空镜豁免' },
  { id: 'C40', name: '群像行为缺失', severity: 'WARN', coveredBy: 'laoliP1CameraPrevis', note: '群像最小约束已覆盖；本模块补触发门（公共空间/摆位≥3/显式 crowd 才开，密闭双人关门）+ 事务缺失率/沉默校验' },
  { id: 'C41', name: '已废除旧口径残留', severity: 'WARN', coveredBy: 'laoliP2CheckMatrix', note: 'V6.x 硬性节奏约束残留，带追述豁免' },
].map((r) => Object.freeze(r)));

export const CHECK_MATRIX_REGISTRY_BY_ID = Object.freeze(
  Object.fromEntries(CHECK_MATRIX_REGISTRY.map((r) => [r.id, r])),
);

/** 每镜八重筛选八维度：hard 不过 → error，soft 不过 → warning。 */
export const EIGHT_GATE_DIMENSIONS = Object.freeze([
  Object.freeze({ key: 'scene_fit', label: '场景适配', hard: true, hint: '物理可行性：机位可达、空间装得下景别' }),
  Object.freeze({ key: 'emotion_match', label: '情绪匹配', hard: false, hint: '运镜速度/景别与情绪锚点核心组合至少命中一项' }),
  Object.freeze({ key: 'visual_ratio', label: '视感配比', hard: false, hint: '人物为主、非人物点缀；竖屏空镜克制' }),
  Object.freeze({ key: 'character_strategy', label: '人物出现策略', hard: false, hint: '非人物占比点缀、忌连排无人物' }),
  Object.freeze({ key: 'performance', label: '人物表演', hard: true, hint: '表演三要素：叙事/动作/表情缺一即废镜' }),
  Object.freeze({ key: 'shot_economy', label: '镜头经济性', hard: false, hint: '一镜多信息、冗余删除、能并则并' }),
  Object.freeze({ key: 'continuity', label: '衔接', hard: true, hint: '180°轴线/未完成动作不硬接/视线匹配' }),
  Object.freeze({ key: 'texture', label: '画面质感', hard: false, hint: '光源动机/纵深层次/背景实物' }),
]);

export const CHECK_MATRIX_LIMITS = Object.freeze({
  timelineToleranceSec: 0.05,
  durationDeviationWarnRatio: 0.10,
  durationDeviationErrorRatio: 0.25,
  longShotWarnSec: 6,
  silentShotWarnSec: 5,
  silentSegmentWarnSec: 10,
  osMaxPerSegment: 2,
  voMaxPerSegment: 1,
  voiceOverCharsPer15s: 20,
  toneMissingWarnRatio: 0.5,
  fixedRatioWarn: 0.45, // 我方放宽（老李 ≤10% 与情绪锚点静态推荐冲突）
  fixedConsecutiveWarn: 3,
  movementFamilyConsecutiveWarn: 3,
  movementCoverageMin: 4,
  movementCoverageMinShots: 6,
  closeUpRatioMin: 0.25,
  closeUpRatioMax: 0.40,
  closeUpRatioMinShots: 6,
  scaleGroupMaxRatio: 0.60, // 我方简化（老李六组预算表）
  scaleGroupMinShots: 10,
  dialogueDensityStrictCharsPerSec: 2.0,
  dialogueOpeningsPer15s: 3,
  dialogueSegmentMinSec: 10,
  hollowVisualMaxChars: 6,
  hollowVisualSoftChars: 20,
  crowdTaskMissingWarnRatio: 0.5,
});

// ---------------------------------------------------------------- 工具
function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function cleanStr(v) {
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return '';
}
function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function asArray(v) {
  return Array.isArray(v) ? v : [];
}
function firstStr(obj, keys) {
  for (const k of keys) {
    const s = cleanStr(obj?.[k]);
    if (s) return s;
  }
  return '';
}
function charLen(s) {
  return cleanStr(s).replace(/\s/g, '').length;
}
function round2(n) {
  return Math.round(n * 100) / 100;
}
function namesOf(list) {
  return asArray(list).map((c) => (typeof c === 'string' ? c.trim() : firstStr(c, ['name', 'id', 'character']))).filter(Boolean);
}

const SCALE_RANKS = Object.freeze({
  '大远景': 1, '远景': 2, '全景': 3, '中全景': 4, '中景': 5,
  '中近景': 6, '近景': 7, '特写': 8, '大特写': 9, '微距': 9,
});
function scaleRank(scale) {
  const s = cleanStr(scale);
  for (const [k, v] of Object.entries(SCALE_RANKS)) if (s.includes(k)) return v;
  return null;
}
function scaleGroup(scale) {
  const r = scaleRank(scale);
  if (r == null) return '';
  if (r <= 2) return '远';
  if (r === 3) return '全';
  if (r <= 5) return '中';
  if (r === 6) return '中近';
  if (r === 7) return '近';
  return '特';
}
function isCloseUpScale(scale) {
  const s = cleanStr(scale);
  return s.includes('特写') || s.includes('微距');
}

const MOVEMENT_FAMILIES = [
  ['dolly_zoom', /(滑动变焦|希区柯克|dolly\s*zoom|vertigo)/i],
  ['orbit', /(环绕|弧形|orbit|arc)/i],
  ['snorricam', /(snorricam|身体绑定)/i],
  ['fisheye', /(鱼眼|fisheye)/i],
  ['crane', /(升降|摇臂|crane|jib)/i],
  ['pov', /(pov|主观视角|第一人称)/i],
  ['handheld_hard', /(手持剧烈|剧烈晃动|剧烈手持)/],
  ['whip', /(甩镜|甩摇|whip)/i],
  ['fixed', /(固定|静态|定镜|locked|static)/i],
  ['push', /(推近|推进|前推|push|dolly\s*in)/i],
  ['pull', /(拉远|后拉|拉开|pull|dolly\s*out)/i],
  ['pan', /(摇摄|平摇|横摇|摇镜|pan)/i],
  ['tilt', /(俯仰摇|纵摇|tilt)/i],
  ['track', /(跟移|跟随|跟拍|侧移|横移|移镜|track|follow)/i],
  ['handheld', /(手持|handheld)/i],
  ['zoom', /(变焦|zoom)/i],
];
function movementFamilies(text) {
  const s = cleanStr(text);
  if (!s) return [];
  const found = [];
  for (const [key, re] of MOVEMENT_FAMILIES) if (re.test(s)) found.push(key);
  return found;
}

const CONCRETE_NOUNS = [
  '前景', '背景', '身后', '窗', '门', '墙', '桌', '椅', '柜', '床', '灯', '街道', '巷',
  '桥', '河', '山', '树', '花', '草', '天空', '云', '雨', '雪', '雾', '招牌', '匾额',
  '台阶', '走廊', '院子', '屋顶', '地面', '地板', '书架', '灶台', '锅', '碗', '杯', '壶',
  '剑', '刀', '伞', '扇', '纸', '笔', '墨', '砚', '账本', '盆', '箱', '包', '车', '马',
  '船', '塔', '楼', '阁', '亭', '廊', '柱', '梁', '帘', '屏风', '镜子', '蜡烛', '火炉',
  '烟囱', '田野', '林子', '湖', '海', '沙滩', '岩石', '洞穴', '宫殿', '庙', '集市',
  '摊位', '柜台', '货架', '药柜', '算盘', '铜钱', '银票', '信封', '钥匙', '锁链',
  '绳索', '旗帜', '灯笼', '铺子', '店铺', '客栈', '酒馆', '茶馆', '教室', '黑板',
  '课桌', '操场', '广场', '车站', '码头', '港口', '田埂', '篱笆', '水井', '石碑',
];
function hasConcreteNoun(text) {
  const s = cleanStr(text);
  return CONCRETE_NOUNS.some((w) => s.includes(w));
}
const LIGHT_WORDS = /(光|影|阳光|月光|灯光|逆光|侧光|顶光|底光|轮廓光|眼神光|天光|霓虹|钨丝|丁达尔|色温|暖金|冷蓝|烛火|火光)/;

const PLACEHOLDER_WORDS = ['待补充', '待定', '占位符', '示例角色', '某角色', 'TBD', 'TODO', 'palette 默认', 'palette默认', '△0.0', 'Lorem'];
const RULE_WORDS = ['末态继承', '拼接节点', '换机位', 'J-cut', 'L-cut', 'Whip Pan', 'Match Cut', 'Sound Bridge', '视线匹配', '工作流', '提示词工程'];
const VAGUE_TONES = ['开心', '难过', '愤怒', '高兴', '伤心', '生气', '平静', '激动', '紧张', '害怕'];
const ABSTRACT_EXPRESSIONS = ['表情平静', '神色复杂', '面目表情', '面露', '眼神凌厉', '面无表情', '神情凝重', '神色凝重', '表情复杂', '眼神复杂', '神情复杂'];
const SYNC_WORDS = ['众人同时', '齐声', '异口同声', '整齐划一', '不约而同', '同时点头', '同时转头'];
const FAKE_ACTING_WORDS = ['突然瞪眼', '机械微笑', '大幅点头', '频繁摇头', '五官同时用力', '假哭', '眼神乱飘', '傻笑', '无意义甩头', '舞台剧式', '张嘴瞪眼', '默认爆哭', '默认吼'];
const BARE_BAN_WORDS = ['不发光', '面无笑意', '不要出现', '禁止出现', '不许出现', '没有笑容'];
const PUBLIC_SPACE_WORDS = ['教室', '食堂', '闹市', '大街', '街道', '广场', '集市', '朝堂', '客栈', '车站', '商场', '礼堂', '操场', '会场', '酒馆', '茶馆', '铺子', '庙会', '码头', '港口'];
const STATIC_ACTIONS = ['站着', '坐着', '站立', '坐着不动', '站着不动', '看着', '望着', '站着看', '坐着看'];

// ---------------------------------------------------------------- 输入归一
function dialogueOf(shot) {
  const d = shot?.dialogue ?? shot?.line ?? shot?.台词 ?? shot?.lines;
  if (typeof d === 'string') return { text: d.trim(), speaker: '' };
  if (Array.isArray(d)) {
    return {
      text: d.map((x) => (typeof x === 'string' ? x : cleanStr(x?.text || x?.line))).filter(Boolean).join(''),
      speaker: firstStr(d[0] || {}, ['speaker', 'character', 'name']),
    };
  }
  if (isPlainObject(d)) return { text: firstStr(d, ['text', 'line', 'content']), speaker: firstStr(d, ['speaker', 'character', 'name']) };
  return { text: '', speaker: '' };
}

function normalizeShot(raw, index, segment, segmentIndex) {
  const shot = isPlainObject(raw) ? raw : {};
  const seg = isPlainObject(segment) ? segment : {};
  const dlg = dialogueOf(shot);
  const characters = namesOf(shot.characters || shot.cast || shot.人物);
  const visual = firstStr(shot, ['visual', 'description', 'picture', '画面', '画面内容', 'shotDescription']);
  const action = firstStr(shot, ['action', '动作', 'performance']);
  const expression = firstStr(shot, ['expression', '表情', '神态']);
  const prompt = firstStr(shot, ['prompt', 'promptText', '提示词']);
  const movement = firstStr(shot, ['movement', 'cameraMovement', '运镜']) || firstStr(shot, ['camera']);
  const scale = firstStr(shot, ['shotSize', 'scale', 'size', '景别', 'shotScale']);
  const voiceTypeRaw = firstStr(shot, ['voiceType', 'voiceKind', '声型']).toLowerCase();
  const isOS = shot.isOS === true || voiceTypeRaw === 'os' || voiceTypeRaw.includes('画外音') || voiceTypeRaw.includes('内心');
  const isVO = shot.isVO === true || shot.voiceOver === true || voiceTypeRaw === 'vo' || voiceTypeRaw.includes('旁白');
  const emptyDeclared = shot.isEmptyShot === true || shot.emptyShot === true || shot.empty === true
    || /(空镜|无人物|一个人都没有)/.test(visual)
    || cleanStr(shot.subjectType).toLowerCase() === 'empty';
  const numberRaw = shot.number ?? shot.shotNumber ?? shot.index ?? shot.no;
  let number = num(numberRaw);
  const id = firstStr(shot, ['id', 'shotId', 'segmentId']) || `S${index + 1}`;
  if (number == null) {
    const m = id.match(/(?:镜头|shot[-_]?|镜)(\d+)$/i);
    if (m) number = Number(m[1]);
  }
  return {
    raw: shot,
    index,
    id,
    number,
    segmentIndex,
    segment: seg,
    segmentId: firstStr(seg, ['id', 'segmentId']) || (segmentIndex >= 0 ? `段${segmentIndex + 1}` : ''),
    durationSec: num(shot.durationSec ?? shot.duration ?? shot.时长),
    startSec: num(shot.startSec ?? shot.start ?? shot.startTimeSec),
    sceneId: firstStr(shot, ['sceneId', 'scene', 'location', '场景']) || firstStr(seg, ['sceneId', 'scene', 'location', '场景']),
    visual,
    action,
    expression,
    prompt,
    dialogue: dlg.text,
    speaker: firstStr(shot, ['speaker', '说话人']) || dlg.speaker,
    tone: firstStr(shot, ['tone', '语气', 'voiceTone']),
    voice: firstStr(shot, ['voice', '人声', 'voiceLock']),
    characters,
    scale,
    angle: firstStr(shot, ['cameraAngle', 'angle', '机位']),
    movement,
    focal: num(shot.focalLengthMm ?? shot.focal ?? shot.focalMm)
      ?? (cleanStr(shot.camera).match(/(\d+(?:\.\d+)?)\s*mm/i) ? Number(cleanStr(shot.camera).match(/(\d+(?:\.\d+)?)\s*mm/i)[1]) : null),
    lighting: firstStr(shot, ['lighting', '光影', 'light']) || (isPlainObject(shot.lighting) ? JSON.stringify(shot.lighting) : ''),
    background: firstStr(shot, ['background', '背景', 'backgroundElement']),
    narrative: firstStr(shot, ['narrativeGoal', 'storyBeat', 'beat', 'purpose', 'function', '叙事功能', 'narrative']),
    emotion: firstStr(shot, ['emotion', '情绪', 'mood']) || firstStr(seg, ['emotion', '情绪']),
    aspectRatio: firstStr(shot, ['aspectRatio', '画幅']) || firstStr(seg, ['aspectRatio', '画幅']),
    isOS,
    isVO,
    isEmpty: emptyDeclared,
    intentionalEmpty: shot.intentionalEmpty === true || shot.刻意空镜 === true || /(刻意空镜|必要空镜)/.test(visual),
    depthLayer: firstStr(shot, ['depthLayer', '层次', 'layering'])
      || (shot.foreground || shot.backgroundLayer ? '已标层次' : ''),
    eyelineTarget: firstStr(shot, ['eyelineTarget', '视线对象', 'lookAt']),
    transition: firstStr(shot, ['transition', 'bridge', '转场', '桥接']),
    route: firstStr(shot, ['route', 'sceneType', '类型']) || firstStr(seg, ['route', 'sceneType', '类型']),
    assetRefs: [
      ...asArray(shot.assetRefs || shot.refs || shot.materialRefs || shot.素材编号).map((x) => cleanStr(typeof x === 'string' ? x : x?.id)).filter(Boolean),
    ],
    promptSegments: asArray(shot.promptSegments || shot.promptParts),
    crowd: asArray(shot.crowd || shot.backgroundCharacters),
  };
}

function normalizeInput(input) {
  let shotsRaw = [];
  let segmentsRaw = [];
  let root = {};
  if (Array.isArray(input)) {
    shotsRaw = input;
  } else if (isPlainObject(input)) {
    root = input;
    segmentsRaw = asArray(input.segments);
    shotsRaw = asArray(input.shots || input.storyboard);
  }
  const shots = [];
  const segments = [];
  if (segmentsRaw.length) {
    segmentsRaw.forEach((seg, si) => {
      const segShots = asArray(seg?.shots);
      const startIdx = shots.length;
      if (segShots.length) {
        segShots.forEach((s) => shots.push(normalizeShot(s, shots.length, seg, si)));
      } else if (isPlainObject(seg) && (seg.visual || seg.description || seg.durationSec != null || seg.dialogue)) {
        shots.push(normalizeShot(seg, shots.length, seg, si));
      }
      segments.push({ raw: isPlainObject(seg) ? seg : {}, index: si, shotIndexes: shots.slice(startIdx).map((s) => s.index) });
    });
  }
  if (shotsRaw.length) {
    const base = shots.length;
    shotsRaw.forEach((s, i) => shots.push(normalizeShot(s, base + i, {}, -1)));
    if (!segments.length) segments.push({ raw: {}, index: 0, shotIndexes: shots.map((s) => s.index) });
  }
  if (!segments.length) segments.push({ raw: {}, index: 0, shotIndexes: [] });
  const characters = asArray(root.characters || root.cast).filter(isPlainObject);
  const assetsRaw = root.assets || root.assetRegistry || root.assetIds;
  const assetIds = Array.isArray(assetsRaw)
    ? assetsRaw.map((a) => cleanStr(typeof a === 'string' ? a : a?.id)).filter(Boolean)
    : null;
  return {
    root,
    shots,
    segments,
    explicitSegments: segmentsRaw.length > 0,
    characters,
    assetIds,
    assetSectionPresent: root.assetSectionPresent === true || root.hasAssetSection === true
      || cleanStr(root.assetSection).length > 0,
    aspectRatio: firstStr(root, ['aspectRatio', '画幅']),
    targetDurationSec: num(root.targetDurationSec ?? root.targetSec),
    era: firstStr(root, ['worldAnchor', 'era', '年代锚', '年代']),
  };
}

function placedOf(segmentRaw) {
  const seg = segmentRaw || {};
  const list = asArray(seg.placedCharacters || seg.blockingCharacters
    || (Array.isArray(seg.blocking) ? seg.blocking : seg.blocking?.characters)
    || seg.placement);
  return list.map((p) => (typeof p === 'string'
    ? { name: p.trim(), raw: {} }
    : { name: firstStr(p, ['name', 'id', 'character']), raw: p })).filter((p) => p.name);
}
function crowdOf(segmentRaw, shotsInSegment) {
  const seg = segmentRaw || {};
  const fromSeg = asArray(seg.crowd || seg.backgroundCharacters || seg.群像);
  const fromShots = shotsInSegment.flatMap((s) => s.crowd);
  return [...fromSeg, ...fromShots].filter((c) => c && typeof c === 'object');
}
function taskOf(entry) {
  return firstStr(entry, ['task', '事务', 'behavior', 'action', '手头事务', 'activity']);
}
function isCombat(shotOrSegRoute, segRaw) {
  const r = `${cleanStr(shotOrSegRoute)} ${firstStr(segRaw || {}, ['route', 'sceneType', '类型', 'tags'])}`;
  return /(combat|打戏|打斗|战斗|武戏)/i.test(r);
}

// ---------------------------------------------------------------- 问题收集
function makeCollector() {
  const issues = [];
  const skipped = [];
  return {
    issues,
    skipped,
    add(code, ruleId, severity, message, extra = {}) {
      issues.push(Object.freeze({
        code,
        ruleId,
        severity,
        shotId: extra.shotId || '',
        segmentId: extra.segmentId || '',
        message,
        suggestion: extra.suggestion || '',
      }));
    },
    skip(ruleId, reason) {
      skipped.push(Object.freeze({ ruleId, reason }));
    },
  };
}

// ---------------------------------------------------------------- 结构长尾
function checkStructural(ctx, opts, c) {
  const { shots, segments } = ctx;
  const L = CHECK_MATRIX_LIMITS;

  // C1 补充：总时长与目标偏差（我方量化）
  const target = num(opts.targetDurationSec) ?? ctx.targetDurationSec;
  const totalSec = shots.reduce((sum, s) => sum + (s.durationSec || 0), 0);
  if (target && target > 0 && totalSec > 0) {
    const dev = Math.abs(totalSec - target) / target;
    if (dev > L.durationDeviationErrorRatio) {
      c.add('C1_DURATION_DEVIATION', 'C1', 'error',
        `总时长 ${round2(totalSec)}s 与目标 ${target}s 偏差 ${(dev * 100).toFixed(0)}%（>25%）`,
        { suggestion: '增删镜或调整镜长回到目标时长附近' });
    } else if (dev > L.durationDeviationWarnRatio) {
      c.add('C1_DURATION_DEVIATION', 'C1', 'warning',
        `总时长 ${round2(totalSec)}s 与目标 ${target}s 偏差 ${(dev * 100).toFixed(0)}%（>10%）`,
        { suggestion: '微调镜长或确认目标时长是否变更' });
    }
  }

  // C3：编号连续性 + 时间轴断档/重叠/倒挂（我方量化编号部分）
  const numbered = shots.filter((s) => s.number != null);
  if (numbered.length >= 2) {
    const seen = new Map();
    for (const s of numbered) {
      if (seen.has(s.number)) {
        c.add('C3_DUPLICATE_SHOT_NUMBER', 'C3', 'error',
          `镜号 ${s.number} 重复（${seen.get(s.number)} 与 ${s.id}）`,
          { shotId: s.id, suggestion: '镜号须唯一，重新连续编号' });
      } else seen.set(s.number, s.id);
    }
    const sorted = [...seen.keys()].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i += 1) {
      if (sorted[i] !== sorted[i - 1] + 1) {
        c.add('C3_SHOT_NUMBER_GAP', 'C3', 'error',
          `镜号不连续：${sorted[i - 1]} 之后跳到 ${sorted[i]}，缺 ${sorted[i - 1] + 1}${sorted[i] - sorted[i - 1] > 2 ? `-${sorted[i] - 1}` : ''}`,
          { suggestion: '补齐缺号镜或整体重编连续镜号' });
      }
    }
  }
  for (let i = 1; i < shots.length; i += 1) {
    const prev = shots[i - 1];
    const cur = shots[i];
    if (prev.startSec == null || cur.startSec == null) continue;
    if (cur.startSec < prev.startSec) {
      c.add('C3_TIMELINE_INVERTED', 'C3', 'error',
        `${cur.id} 起始 ${cur.startSec}s 早于上一镜 ${prev.id} 起始 ${prev.startSec}s，时间轴倒挂`,
        { shotId: cur.id, suggestion: '按时间顺序重排或修正起始时码' });
    } else if (prev.durationSec != null) {
      const expected = prev.startSec + prev.durationSec;
      const diff = cur.startSec - expected;
      if (Math.abs(diff) > L.timelineToleranceSec) {
        c.add(diff > 0 ? 'C3_TIMELINE_GAP' : 'C3_TIMELINE_OVERLAP', 'C3', 'error',
          `${prev.id} 结束于 ${round2(expected)}s，${cur.id} 起始 ${cur.startSec}s，${diff > 0 ? `断档 ${round2(diff)}s` : `重叠 ${round2(-diff)}s`}`,
          { shotId: cur.id, suggestion: '相邻镜头须首尾相接，无断档无重叠' });
      }
    }
  }

  // C6：画幅多处互校 + 横竖构图词越界
  const aspects = new Set();
  if (ctx.aspectRatio) aspects.add(ctx.aspectRatio.replace('：', ':'));
  for (const s of shots) if (s.aspectRatio) aspects.add(s.aspectRatio.replace('：', ':'));
  if (opts.aspectRatio) aspects.add(cleanStr(opts.aspectRatio).replace('：', ':'));
  if (aspects.size > 1) {
    c.add('C6_ASPECT_MISMATCH', 'C6', 'error',
      `画幅声明不一致：${[...aspects].join(' / ')}`,
      { suggestion: '全片画幅锁死一处声明，其余处与之互校一致' });
  }
  const aspect = [...aspects][0] || '';
  const portrait = aspect === '9:16';
  const landscape = aspect === '16:9' || aspect === '21:9';
  for (const s of shots) {
    const text = `${s.visual} ${s.movement} ${s.angle}`;
    if (landscape && /(垂直安全区|竖向安全区|上下叠压|上下对峙|纵向落差)/.test(text)) {
      c.add('C6_COMPOSITION_WORD_BLEED', 'C6', 'warning',
        `${s.id} 横屏画幅却写竖屏构图词`, { shotId: s.id, suggestion: '横竖构图语汇不可混用，改横向构图描述' });
    }
    if (portrait && /(三分线左右站位|左右对峙|横向位移|左右推进|水平展开)/.test(text)) {
      c.add('C6_COMPOSITION_WORD_BLEED', 'C6', 'warning',
        `${s.id} 竖屏画幅却写横屏构图词`, { shotId: s.id, suggestion: '竖屏改上下/纵深构图描述' });
    }
  }

  // C7 补充：提示词段数格式（我方量化）
  const expectedParts = num(opts.expectedPromptSegments);
  for (const s of shots) {
    if (!s.promptSegments.length) continue;
    if (expectedParts && s.promptSegments.length !== expectedParts) {
      c.add('C7_PROMPT_SEGMENT_COUNT', 'C7', 'error',
        `${s.id} 提示词 ${s.promptSegments.length} 段，与期望 ${expectedParts} 段不符`,
        { shotId: s.id, suggestion: '按约定段数补齐或合并提示词段' });
    }
    const headings = new Set();
    s.promptSegments.forEach((part, pi) => {
      const text = typeof part === 'string' ? part : firstStr(part, ['text', 'content', 'body']);
      const heading = typeof part === 'string' ? '' : firstStr(part, ['heading', 'title', 'name']);
      if (!cleanStr(text)) {
        c.add('C7_PROMPT_SEGMENT_EMPTY', 'C7', 'error',
          `${s.id} 提示词第 ${pi + 1} 段为空`, { shotId: s.id, suggestion: '空段删除或补内容' });
      }
      if (heading) {
        if (headings.has(heading)) {
          c.add('C7_PROMPT_SEGMENT_DUPLICATE_HEADING', 'C7', 'warning',
            `${s.id} 提示词段标题「${heading}」重复`, { shotId: s.id, suggestion: '同名段合并，避免模型读到两份规则' });
        }
        headings.add(heading);
      }
    });
  }

  // C10 / C11 / C12 / C33 / C34 / C41 逐镜
  const forbidden = asArray(opts.forbiddenWords).map(cleanStr).filter(Boolean);
  const allRefs = [];
  for (const s of shots) {
    if (s.durationSec != null && s.durationSec > L.longShotWarnSec
      && s.raw.longTakeIntent !== true && !/(长镜|一镜到底|静场|留白)/.test(`${s.narrative} ${s.visual}`)) {
      c.add('C10_SHOT_TOO_LONG', 'C10', 'warning',
        `${s.id} 单镜 ${s.durationSec}s >6s，talking head 风险`,
        { shotId: s.id, suggestion: '拆镜或声明长镜意图（静场/留白/一镜到底）' });
    }
    const promptText = `${s.prompt} ${s.visual}`;
    if (promptText.includes('【接续状态】')) {
      c.add('C11_STALE_CONTINUITY_BLOCK', 'C11', 'error',
        `${s.id} 残留已废止的【接续状态】栏`, { shotId: s.id, suggestion: '删该栏，段末定格写进末镜行内' });
    }
    const scanText = `${s.visual} ${s.action} ${s.expression} ${s.prompt} ${s.tone} ${s.background}`;
    for (const w of PLACEHOLDER_WORDS) {
      if (scanText.includes(w)) {
        c.add('C12_PLACEHOLDER_RESIDUE', 'C12', 'error',
          `${s.id} 含占位/跨项目污染词「${w}」`, { shotId: s.id, suggestion: '占位语不得进投喂正文，补实内容' });
        break;
      }
    }
    for (const w of RULE_WORDS) {
      if (`${s.visual} ${s.prompt}`.includes(w)) {
        c.add('C12_WORKFLOW_WORD_LEAK', 'C12', 'warning',
          `${s.id} 正文混入工作流规则词「${w}」`, { shotId: s.id, suggestion: '转场/工作流术语只在分镜层标注，正文转译成画面描述' });
        break;
      }
    }
    for (const w of forbidden) {
      const hit = scanText.includes(w)
        || (opts.includeDialogueInForbidden === true && s.dialogue.includes(w));
      if (hit) {
        c.add('C12_FORBIDDEN_WORD', 'C12', 'error',
          `${s.id} 命中禁用词「${w}」`, { shotId: s.id, suggestion: '改写为合规表达' });
      }
    }
    // C2d 补充：2s 短镜全身大位移过载
    if (s.durationSec != null && s.durationSec <= 2
      && /(奔跑|冲过|翻越|跃过|横穿|跑完整)/.test(s.action)) {
      c.add('C2D_SHORT_SHOT_OVERLOAD', 'C2', 'warning',
        `${s.id} ${s.durationSec}s 短镜塞全身大位移，物理上装不下`,
        { shotId: s.id, suggestion: '延长镜长或把位移拆到相邻镜' });
    }
    // C33 焦段
    if (s.focal == null && !s.isEmpty && s.raw.transitionCard !== true) {
      c.add('C33_FOCAL_LENGTH_MISSING', 'C33', 'warning',
        `${s.id} 未标注焦段（mm）`, { shotId: s.id, suggestion: '按景别→焦段对照表标焦段，防模型自选镜头' });
    }
    // C34 素材引用收集（含文本 @ 编号）
    const textRefs = [...`${s.prompt} ${s.visual}`.matchAll(/@(?:\/\/)?(?:chr|scn|prp|CHR|SCN|PRP)[-/]([A-Za-z0-9_-]+)/g)]
      .map((m) => m[0].replace('@', ''));
    for (const ref of [...s.assetRefs, ...textRefs]) allRefs.push({ ref, shotId: s.id });
    // C41 旧口径残留（带追述豁免）
    const noteText = `${s.prompt} ${cleanStr(s.raw.note)} ${cleanStr(s.raw.constraints)}`;
    const legacy = noteText.match(/(一组\s*[34]\s*[~\-–]\s*[48]\s*镜|单镜\s*3\s*[~\-–]\s*[56]\s*s)/);
    if (legacy) {
      const at = noteText.indexOf(legacy[0]);
      const context = noteText.slice(Math.max(0, at - 20), at + legacy[0].length + 20);
      const isRetrospective = /(已废|废止|废弃|不再|旧版|旧口径|弃用|禁写|不采用|作废|历史)/.test(context);
      const needsConstraintWord = !legacy[0].startsWith('一组')
        && !/(约束|限制|规定|预算|上限|不得超过|必须|须|要求|控制在)/.test(context);
      if (!isRetrospective && !needsConstraintWord) {
        c.add('C41_LEGACY_CONSTRAINT_RESIDUE', 'C41', 'warning',
          `${s.id} 残留已废除旧口径「${legacy[0]}」`,
          { shotId: s.id, suggestion: '删硬约束句，改节奏意图声明，镜长跟台词走' });
      }
    }
  }
  // C34 判定
  if (allRefs.length) {
    if (ctx.assetIds) {
      const known = new Set(ctx.assetIds);
      for (const { ref, shotId } of allRefs) {
        const bare = ref.replace(/^(?:\/\/)?(?:chr|scn|prp|CHR|SCN|PRP)[-/]/, '');
        if (!known.has(ref) && !known.has(bare)) {
          c.add('C34_ASSET_REF_NOT_FOUND', 'C34', 'error',
            `${shotId} 引用的素材编号「${ref}」不在资产登记表中`,
            { shotId, suggestion: '补资产登记或修正引用编号' });
        }
      }
    } else if (!ctx.assetSectionPresent) {
      c.add('C34_ASSET_SECTION_MISSING', 'C34', 'warning',
        `引用了 ${allRefs.length} 处素材编号，但无资产登记表/资产段声明`,
        { suggestion: '同稿附资产段或声明资产另册，引用与被引用须同在' });
    }
  }
  // C11b 末镜定格（仅显式分段或显式要求时判，避免单镜预览噪声）
  if (ctx.explicitSegments || opts.checkTailFreeze === true) {
    for (const seg of segments) {
      const segShots = seg.shotIndexes.map((i) => shots[i]).filter(Boolean);
      const last = segShots[segShots.length - 1];
      if (!last || last.isEmpty) continue;
      const hardCut = seg.raw.hardCutDeclared === true || /(硬切|接口余量)/.test(`${last.transition} ${cleanStr(seg.raw.transition)}`);
      const frozen = last.raw.freezeDeclared === true
        || (num(last.raw.tailMarginSec) ?? 0) >= 0.5
        || /(定格|稳停|保持姿态)/.test(`${last.visual} ${last.action}`);
      if (!hardCut && !frozen) {
        c.add('C11B_TAIL_FREEZE_MISSING', 'C11', 'warning',
          `${last.id} 段末镜未写稳停定格/尾帧余量，末帧不可截`,
          { shotId: last.id, segmentId: last.segmentId, suggestion: '末镜写末0.5s稳停定格，或声明硬切接口余量' });
      }
    }
  }
  return { totalSec, aspect, portrait };
}

// ---------------------------------------------------------------- 对白/声音长尾
function checkDialogue(ctx, opts, c) {
  const { shots, segments } = ctx;
  const L = CHECK_MATRIX_LIMITS;
  let dialogueSegments = 0;
  let skippedSegments = 0;

  for (const seg of segments) {
    const segShots = seg.shotIndexes.map((i) => shots[i]).filter(Boolean);
    if (!segShots.length) continue;
    const segSec = segShots.reduce((sum, s) => sum + (s.durationSec || 0), 0);
    const segId = segShots[0].segmentId;
    const combat = segShots.some((s) => isCombat(s.route, seg.raw));

    // C14 画外声配额
    const osShots = segShots.filter((s) => s.isOS);
    const voShots = segShots.filter((s) => s.isVO && !s.isOS);
    for (const s of osShots) {
      if (s.raw.mouthOpen === true || s.raw.lipsMoving === true || /(开口|张嘴说话|嘴唇开合)/.test(s.visual)) {
        c.add('C14_OS_MOUTH_OPEN', 'C14', 'error',
          `${s.id} OS 画外声镜画面却开口，声画分离红线`,
          { shotId: s.id, segmentId: segId, suggestion: 'OS 镜人物闭口，声音与口型分离' });
      }
    }
    if (osShots.length > L.osMaxPerSegment) {
      c.add('C14_OS_QUOTA_EXCEEDED', 'C14', 'warning',
        `${segId || '本段'} OS 镜 ${osShots.length} 个 >${L.osMaxPerSegment}`,
        { segmentId: segId, suggestion: '内心戏克制，改动作/表情外化' });
    }
    if (voShots.length > L.voMaxPerSegment) {
      c.add('C14_VO_QUOTA_EXCEEDED', 'C14', 'warning',
        `${segId || '本段'} VO 镜 ${voShots.length} 个 >${L.voMaxPerSegment}`,
        { segmentId: segId, suggestion: '旁白克制，能演的不说' });
    }
    const voiceChars = [...osShots, ...voShots].reduce((sum, s) => sum + charLen(s.dialogue), 0);
    if (segSec >= L.dialogueSegmentMinSec && voiceChars > Math.ceil((segSec / 15) * L.voiceOverCharsPer15s)) {
      c.add('C14_VOICEOVER_TOO_LONG', 'C14', 'warning',
        `${segId || '本段'} VO+OS 共 ${voiceChars} 字，超折算上限 ${Math.ceil((segSec / 15) * L.voiceOverCharsPer15s)} 字`,
        { segmentId: segId, suggestion: '画外声只补画面给不了的信息' });
    }

    // C15 拉伸凑时（打戏豁免）
    if (!combat) {
      for (const s of segShots) {
        if (!s.dialogue && s.durationSec != null && s.durationSec > L.silentShotWarnSec
          && !s.intentionalEmpty && s.raw.longTakeIntent !== true) {
          c.add('C15_SILENT_SHOT_STRETCHED', 'C15', 'warning',
            `${s.id} 无台词单镜 ${s.durationSec}s >5s，疑拉伸凑时`,
            { shotId: s.id, segmentId: segId, suggestion: '宁短勿拉：缩镜或给新信息/反应' });
        }
      }
      const anyDialogue = segShots.some((s) => s.dialogue);
      if (!anyDialogue && segSec > L.silentSegmentWarnSec) {
        c.add('C15_SILENT_SEGMENT_STRETCHED', 'C15', 'warning',
          `${segId || '本段'} 全段无台词 ${round2(segSec)}s >10s，纯氛围拉伸`,
          { segmentId: segId, suggestion: '加对手/电话/门外人声，或缩短段长' });
      }
    }

    // C27 补充：对话段门控 + 严格密度档/开口次数/同人连占
    const dialogueShots = segShots.filter((s) => s.dialogue);
    const segTypeText = `${firstStr(seg.raw, ['route', 'sceneType', '类型', 'intent', '段落意图'])}`;
    const exempt = combat || seg.raw.monologue === true
      || /(独白|静场|宣判|留白|对峙静默|空镜段|转场段)/.test(segTypeText)
      || dialogueShots.length < 2;
    if (exempt) {
      skippedSegments += 1;
    } else {
      dialogueSegments += 1;
      if (segSec >= L.dialogueSegmentMinSec) {
        const chars = dialogueShots.reduce((sum, s) => sum + charLen(s.dialogue), 0);
        const density = segSec > 0 ? chars / segSec : 0;
        if (density < L.dialogueDensityStrictCharsPerSec) {
          c.add('C27B_DIALOGUE_DENSITY_STRICT_LOW', 'C27', 'warning',
            `${segId || '本段'} 对话段台词密度 ${round2(density)} 字/秒 <2.0（严格档，P0 下限另判）`,
            { segmentId: segId, suggestion: '补回嘴/OS补位/短句化拆解，禁拉长文采凑字' });
        }
        const requiredOpenings = Math.max(L.dialogueOpeningsPer15s, Math.round((segSec / 15) * L.dialogueOpeningsPer15s));
        if (dialogueShots.length < requiredOpenings) {
          c.add('C27C_OPENINGS_TOO_FEW', 'C27', 'warning',
            `${segId || '本段'} 开口 ${dialogueShots.length} 次 <${requiredOpenings} 次（按段长折算）`,
            { segmentId: segId, suggestion: '按回合切镜，增加来回开口' });
        }
      }
      let runSpeaker = '';
      let runLen = 0;
      for (const s of segShots) {
        if (s.dialogue && s.speaker && s.speaker === runSpeaker) {
          runLen += 1;
          if (runLen === 2) {
            c.add('C27D_SAME_SPEAKER_DOMINATES', 'C27', 'warning',
              `${s.speaker} 连续 ≥2 镜独占开口（至 ${s.id}），站桩式对话`,
              { shotId: s.id, segmentId: segId, suggestion: '插入对方反应镜或换景别/角度/主体' });
          }
        } else if (s.dialogue && s.speaker) {
          runSpeaker = s.speaker;
          runLen = 1;
        } else if (!s.dialogue) {
          runSpeaker = '';
          runLen = 0;
        }
      }
    }
  }
  // C27x 全跳过元告警：防静默全绿
  const totalSec = shots.reduce((sum, s) => sum + (s.durationSec || 0), 0);
  if (segments.length >= 2 && dialogueSegments === 0 && skippedSegments >= 2 && totalSec >= 20) {
    c.add('C27X_ALL_SEGMENTS_SKIPPED', 'C27', 'warning',
      '全部段落都被判非对话段跳过 C27，密度考核静默失效，请人工确认段落类型标注',
      { suggestion: '核对 route/intent 标注，豁免只给真静场/独白/打戏' });
  }

  // C16 对白语气
  const dialogueShots = shots.filter((s) => s.dialogue);
  if (dialogueShots.length >= 2) {
    const missing = dialogueShots.filter((s) => !s.tone);
    if (missing.length / dialogueShots.length > L.toneMissingWarnRatio) {
      c.add('C16B_TONE_MISSING_RATIO', 'C16', 'warning',
        `有台词镜语气缺失 ${missing.length}/${dialogueShots.length}（>${L.toneMissingWarnRatio * 100}%）`,
        { suggestion: '台词镜标语气位，语气决定配音与口型' });
    }
  }
  for (const s of dialogueShots) {
    if (s.tone && VAGUE_TONES.includes(s.tone)) {
      c.add('C16C_TONE_VAGUE', 'C16', 'warning',
        `${s.id} 语气位「${s.tone}」是空泛结果词`,
        { shotId: s.id, suggestion: '改可执行语气描述（气息/重音/尾音处理）' });
    }
    if (/(宣判|怒斥|咆哮|厉声|断喝)/.test(s.tone) && /(把玩|摩挲|摆弄)/.test(s.action)) {
      c.add('C16D_TONE_ACTION_CONFLICT', 'C16', 'warning',
        `${s.id} 强情绪语气配闲适道具动作，表演打架`,
        { shotId: s.id, suggestion: '强情绪配收束性动作，或降语气强度' });
    }
  }
}

// ---------------------------------------------------------------- 人物账/群像长尾
function checkPeople(ctx, opts, c) {
  const { shots, segments, characters } = ctx;
  const L = CHECK_MATRIX_LIMITS;
  const knownNames = new Set([
    ...characters.map((ch) => firstStr(ch, ['name', 'id'])).filter(Boolean),
    ...shots.flatMap((s) => s.characters),
  ]);

  segments.forEach((seg, si) => {
    const segShots = seg.shotIndexes.map((i) => shots[i]).filter(Boolean);
    const segId = segShots[0]?.segmentId || `段${si + 1}`;
    const placed = placedOf(seg.raw);
    const crowd = crowdOf(seg.raw, segShots);

    // C17 补充（仅显式摆位段判人物账）
    if (placed.length >= 2) {
      const appeared = new Set(segShots.flatMap((s) => s.characters));
      for (const p of placed) {
        const exited = p.raw.exit === true || p.raw.offscreen === true
          || /(离画|退场|离场)/.test(firstStr(p.raw, ['note', '备注', 'status']));
        if (!appeared.has(p.name) && !exited) {
          c.add('C17_PLACED_NOT_IN_FRAME', 'C17', 'warning',
            `${segId} 摆位人物「${p.name}」全段未入画且无离画标记，凭空消失`,
            { segmentId: segId, suggestion: '至少带到一次（焦外身影/反应镜均算）或标段末离画' });
        }
        const isObjectEntry = isPlainObject(p.raw) && Object.keys(p.raw).length > 0;
        const anchor = firstStr(p.raw, ['backgroundAnchor', 'anchor', '背景锚点', '依托物']);
        if (isObjectEntry && !anchor) {
          c.add('C17C_BACKGROUND_ANCHOR_MISSING', 'C17', 'warning',
            `${segId}「${p.name}」站位未绑背景锚点（身后/背靠何物）`,
            { segmentId: segId, suggestion: '站位连续性靠人物相对背景不动，绑背景物' });
        }
      }
      // C17f 单一方位权威
      for (const s of segShots) {
        for (const p of placed) {
          if (s.visual.includes(p.name) && /(画面左|画面右)/.test(s.visual)) {
            c.add('C17F_ABSOLUTE_POSITION_REPEATED', 'C17', 'warning',
              `${s.id} 已摆位「${p.name}」镜行又写绝对画面左右，方位指令打架`,
              { shotId: s.id, segmentId: segId, suggestion: '镜行只写位移增量+依托物，禁重复绝对左右' });
            break;
          }
        }
      }
      // C40d 沉默校验（仅显式摆位段，我方门控）
      const anyTask = crowd.some((e) => taskOf(e));
      if (seg.raw.noOtherCharacters !== true && !anyTask && crowd.length === 0
        && opts.crowdSilenceCheck !== false) {
        c.add('C40D_CROWD_SILENCE', 'C40', 'warning',
          `${segId} 摆位 ≥2 人却既未声明无其他人物、也未派群像事务`,
          { segmentId: segId, suggestion: '密闭戏声明无其他人物；公共空间给背景人派差异化事务' });
      }
    }
    // C17d 跨段站位漂移 / C17e 新面孔未交代
    if (si > 0) {
      const prevPlaced = placedOf(segments[si - 1].raw);
      const prevByName = new Map(prevPlaced.map((p) => [p.name, p]));
      const sameScene = !segShots[0]?.sceneId
        || segShots[0].sceneId === (segments[si - 1].shotIndexes.map((i) => shots[i])[0]?.sceneId || '');
      for (const p of placed) {
        const prev = prevByName.get(p.name);
        if (prev && sameScene) {
          const posNow = firstStr(p.raw, ['position', '位置', 'screenSide']);
          const posPrev = firstStr(prev.raw, ['position', '位置', 'screenSide']);
          const anchorNow = firstStr(p.raw, ['backgroundAnchor', 'anchor', '背景锚点']);
          const anchorPrev = firstStr(prev.raw, ['backgroundAnchor', 'anchor', '背景锚点']);
          const moved = p.raw.moved === true || /(移动|走位|位移)/.test(firstStr(p.raw, ['note', '备注']));
          if (!moved && ((posNow && posPrev && posNow !== posPrev) || (anchorNow && anchorPrev && anchorNow !== anchorPrev))) {
            c.add('C17D_PLACEMENT_DRIFT', 'C17', 'warning',
              `「${p.name}」跨段站位/背景锚点变化却无移动交代（${segId}）`,
              { segmentId: segId, suggestion: '没写移动的人位置不得改变，或补位移声明' });
          }
        } else if (!prev && prevPlaced.length && placed.length) {
          const bridged = /(入画|走进|进门|推门|先声|传来|空镜|转场|桥接)/.test(
            `${firstStr(seg.raw, ['bridge', 'transition', '桥接', '转场'])} ${segShots[0]?.visual || ''} ${segShots[0]?.transition || ''}`);
          if (!bridged) {
            c.add('C17E_NEW_FACE_UNEXPLAINED', 'C17', 'warning',
              `${segId} 新增人物「${p.name}」无入画/先声/转场交代，观众读作跳了一段`,
              { segmentId: segId, suggestion: '补动作桥/声音桥/空镜叙事，或显式硬接理由' });
          }
        }
      }
    }

    // C40 触发门 + 事务缺失（严禁全局默认）
    const sceneText = `${segShots.map((s) => `${s.sceneId} ${s.visual}`).join(' ')} ${firstStr(seg.raw, ['scene', 'location', '场景'])}`;
    const publicSpace = PUBLIC_SPACE_WORDS.some((w) => sceneText.includes(w));
    const gateOpen = publicSpace || placed.length >= 3 || crowd.length > 0;
    const gateClosed = segShots.some((s) => isCombat(s.route, seg.raw))
      || /(四下无人|密闭|无人)/.test(sceneText);
    if (gateOpen && !gateClosed && crowd.length) {
      const missing = crowd.filter((e) => !taskOf(e));
      for (const e of missing) {
        c.add('C40A_BARE_PRESENCE', 'C40', 'warning',
          `${segId} 群像「${firstStr(e, ['name', 'id']) || '未命名'}」裸在场无手头事务，像人形立牌`,
          { segmentId: segId, suggestion: '每人一件不同的事（2-6字事务）' });
      }
      if (crowd.length >= 2 && missing.length / crowd.length >= L.crowdTaskMissingWarnRatio) {
        c.add('C40C_TASK_MISSING_RATIO', 'C40', 'warning',
          `${segId} 群像事务缺失率 ${missing.length}/${crowd.length} ≥50%`,
          { segmentId: segId, suggestion: '站位声明补手头事务要素' });
      }
    }
  });

  // C20 / C35 / C37 / C30l 逐镜
  for (const s of shots) {
    if (/(这只手|那只手|这双手|那张脸|这张脸)/.test(s.visual)
      && !s.characters.some((n) => s.visual.includes(n))) {
      c.add('C20B_DANGLING_PRONOUN', 'C20', 'warning',
        `${s.id} 悬空指示代词无归属定语`, { shotId: s.id, suggestion: '写明是谁的手/脸，防模型克隆肢体' });
    }
    const otsText = `${s.visual} ${s.angle} ${s.movement}`;
    if ((/过左肩/.test(otsText) && /左前景/.test(otsText)) || (/过右肩/.test(otsText) && /右前景/.test(otsText))) {
      c.add('C20E_OTS_FOREGROUND_SIDE_WRONG', 'C20', 'warning',
        `${s.id} 过肩镜头前景左右写反`, { shotId: s.id, suggestion: '后肩过左肩→右前景，过右肩→左前景' });
    }
    if (s.characters.length === 1) {
      for (const name of knownNames) {
        if (name !== s.characters[0] && name.length >= 2 && s.visual.includes(name)) {
          c.add('C20F_SINGLE_SHOT_NAMES_OFFSCREEN', 'C20', 'warning',
            `${s.id} 单人镜画面段点名画外人物「${name}」，易渲染出第二张脸`,
            { shotId: s.id, suggestion: '单人镜只写画内主体，画外人用视线方向交代' });
          break;
        }
      }
    }
    if (/(手部特写|手指特写|手特写)/.test(`${s.scale} ${s.visual}`) && s.dialogue) {
      c.add('C20K_HAND_CLOSEUP_WITH_DIALOGUE', 'C20', 'warning',
        `${s.id} 手部局部特写却排画内台词，口型无处落`,
        { shotId: s.id, suggestion: '台词改 OS 或切回带脸景别' });
    }
    if (s.characters.length >= 2 && !s.depthLayer
      && !/(前景|后景|虚焦|散焦|焦外)/.test(s.visual)
      && scaleRank(s.scale) !== 3 && scaleRank(s.scale) !== 2 && scaleRank(s.scale) !== 1) {
      c.add('C35_MULTI_CHARACTER_NO_DEPTH', 'C35', 'warning',
        `${s.id} 同镜 ${s.characters.length} 人未标层次，易铺成并排`,
        { shotId: s.id, suggestion: '标清晰主体+虚焦陪衬，陪衬不写独立动作' });
    }
    if (isCloseUpScale(s.scale) && s.characters.length >= 3) {
      c.add('C30L_CLOSEUP_TOO_MANY_PEOPLE', 'C30', 'error',
        `${s.id} 特写镜塞 ${s.characters.length} 人，脸必崩`,
        { shotId: s.id, suggestion: '特写只给主体，其余人退到画外/虚焦' });
    }
    const groupAction = s.visual.match(/(两个|三个|几个|一群|众人|大家|围观者?|同学们|路人们?)[^，。；]{0,24}(抬手|比划|点头|起哄|同时|转头|挥手|鼓掌)/);
    if (groupAction && !/(仅|一人|其余|静坐|不动)/.test(s.visual)) {
      c.add('C37_GROUP_ACTION_UNNAMED', 'C37', 'warning',
        `${s.id} 背景多人同动未点名，群体动作无主`,
        { shotId: s.id, suggestion: '点到人头：仅某人动作，其余静止' });
    }
  }
  // C37 补充：群像同事务齐动
  const crowdTasks = segments.flatMap((seg) => crowdOf(seg.raw, seg.shotIndexes.map((i) => shots[i]).filter(Boolean)))
    .map(taskOf).filter(Boolean);
  const taskCounts = new Map();
  for (const t of crowdTasks) taskCounts.set(t, (taskCounts.get(t) || 0) + 1);
  for (const [t, n] of taskCounts) {
    if (n >= 3) {
      c.add('C37_GROUP_ACTION_UNNAMED', 'C37', 'warning',
        `群像 ${n} 人同做「${t}」，齐动成排不成波`,
        { suggestion: '每人差异化事务，反应成波不成排' });
    }
  }

  // C26 锚点 + C30c 声线锁（仅登记表存在时判）
  if (characters.length) {
    const speakers = new Set(shots.map((s) => s.speaker).filter(Boolean));
    for (const ch of characters) {
      const name = firstStr(ch, ['name', 'id']);
      if (!name) continue;
      if (!firstStr(ch, ['appearance', '外观', 'look', '服装'])) {
        c.add('C26D_APPEARANCE_ANCHOR_MISSING', 'C26', 'warning',
          `角色「${name}」无可渲染外观锚点（服装形制/职业标识/体态）`,
          { suggestion: '补外观要素，防泛化人像' });
      }
      if (speakers.has(name) && !firstStr(ch, ['voice', '声线', '音色', 'voiceLock'])) {
        c.add('C30C_VOICE_LOCK_MISSING', 'C30', 'warning',
          `对话角色「${name}」未落声线锁，跨镜音色漂移`,
          { suggestion: '核心人物行落 Voice 声线/音色描述' });
      }
    }
  }
  const era = ctx.era || segments.map((seg) => firstStr(seg.raw, ['worldAnchor', 'era', '年代锚', '年代'])).find(Boolean) || '';
  if (opts.requireWorldAnchor === true && !era) {
    c.add('C26A_WORLD_ANCHOR_MISSING', 'C26', 'warning',
      '无世界/年代锚，模型回落默认年代', { suggestion: '声明年代/技术时代锚' });
  }
  if (era) {
    const ancientEra = /(古代|唐朝|宋朝|明朝|清朝|民国|战国|汉朝|修仙|武侠)/.test(era);
    const modernEra = /(现代|20\d\d|近未来|赛博|都市)/.test(era);
    const allVisual = shots.map((s) => s.visual).join(' ');
    if (ancientEra && /(智能手机|二维码|玻璃幕墙|电线杆|运动鞋|汽车|电脑)/.test(allVisual)) {
      c.add('C26B_ERA_ARTIFACT_CONFLICT', 'C26', 'warning',
        `年代锚「${era}」与画面现代物证冲突`, { suggestion: '锚点须传到每镜物证层' });
    }
    if (modernEra && /(马车|青砖|煤油灯|竹简|八抬大轿)/.test(allVisual)) {
      c.add('C26B_ERA_ARTIFACT_CONFLICT', 'C26', 'warning',
        `年代锚「${era}」与画面旧时代物证冲突`, { suggestion: '确认是年代戏还是物证写错' });
    }
  }
}

// ---------------------------------------------------------------- 机位/表演/画面长尾
function checkCameraAndVisual(ctx, opts, c, portrait) {
  const { shots, segments } = ctx;
  const L = CHECK_MATRIX_LIMITS;
  if (!shots.length) return;

  // C18a / C19c 首镜
  const first = shots[0];
  if (!first.characters.length && !first.isEmpty) {
    c.add('C18A_FIRST_SHOT_NO_SUBJECT', 'C18', 'warning',
      `${first.id} 段首镜无人物且未声明空镜，易出空场景`,
      { shotId: first.id, suggestion: '首镜锚定主体，或显式声明空镜叙事功能' });
  }
  if (first.characters.length && first.visual) {
    const envFirst = /^(街道|巷子|屋内|室内|室外|天空|远山|城门|集市|院子|房间|大厅|夜色|清晨|黄昏)/.test(first.visual);
    const nameAt = Math.min(...first.characters.map((n) => {
      const i = first.visual.indexOf(n);
      return i < 0 ? Infinity : i;
    }));
    if (envFirst && nameAt > 8) {
      c.add('C19C_FIRST_SHOT_ENV_BEFORE_SUBJECT', 'C19', 'warning',
        `${first.id} 首镜环境先于人物，主体后置`,
        { shotId: first.id, suggestion: '首镜主体优先，环境作背景带' });
    }
  }

  const familiesPerShot = shots.map((s) => movementFamilies(`${s.movement} ${s.angle}`));
  shots.forEach((s, i) => {
    // C18f 景别越界
    if (isCloseUpScale(s.scale) && /(全身|腰部以下|下半身|双腿|双脚|鞋子)/.test(`${s.visual} ${s.action}`)) {
      c.add('C18F_SCALE_OVERFLOW', 'C18', 'warning',
        `${s.id} 特写承载全身/下半身内容，景别装不下`,
        { shotId: s.id, suggestion: '景别只能写它装得下的东西' });
    }
    if (/(近景|中近景)/.test(s.scale) && !isCloseUpScale(s.scale)
      && /(全身|完整站位|整个人)/.test(`${s.visual} ${s.action}`)) {
      c.add('C18F_SCALE_OVERFLOW', 'C18', 'warning',
        `${s.id} 近景承载全身站位，景别装不下`,
        { shotId: s.id, suggestion: '拉到中全景以上或删全身描述' });
    }
    // C18g/h/i 运镜标注
    if (!s.movement && !s.isEmpty) {
      c.add('C18G_MOVEMENT_MISSING', 'C18', 'warning',
        `${s.id} 未标注运镜（固定也是合法运镜词）`,
        { shotId: s.id, suggestion: '镜行头标景别·视角·运镜' });
    }
    if (familiesPerShot[i].length > 2) {
      c.add('C18H_MULTIPLE_MOVEMENTS', 'C18', 'warning',
        `${s.id} 一镜并列 ${familiesPerShot[i].length} 种运镜族，指令冲突`,
        { shotId: s.id, suggestion: '一镜一主运镜' });
    }
    if (/(无动机|毫无动机|没有动机|乱晃|胡乱晃动|随机甩|疯狂甩动|乱切|无理由晃动)/.test(`${s.movement} ${s.visual}`)) {
      c.add('C18I_UNMOTIVATED_MOVEMENT', 'C18', 'error',
        `${s.id} 无动机运镜`, { shotId: s.id, suggestion: '运镜必须有动机：推=逼近/移=跟随/摇=揭示，没动机就不动' });
    }
    // C19a 裸禁令词
    for (const w of BARE_BAN_WORDS) {
      if (`${s.visual} ${s.prompt}`.includes(w)) {
        c.add('C19A_BARE_BAN_WORD', 'C19', 'warning',
          `${s.id} 裸禁令词「${w}」留在正文`, { shotId: s.id, suggestion: '改写正面画面结果，禁令只进禁止项' });
        break;
      }
    }
    // C25 表演词表（只扫表演字段，不扫台词）
    const perfText = `${s.expression} ${s.visual}`;
    for (const w of ABSTRACT_EXPRESSIONS) {
      if (perfText.includes(w)) {
        c.add('C25A_ABSTRACT_EXPRESSION', 'C25', 'warning',
          `${s.id} 抽象神态词「${w}」，写了状态没写肌肉`,
          { shotId: s.id, suggestion: '改具象肌肉动作与呼吸' });
        break;
      }
    }
    for (const w of SYNC_WORDS) {
      if (perfText.includes(w)) {
        c.add('C25B_GROUP_SYNC_WORD', 'C25', 'warning',
          `${s.id} 群演同步词「${w}」，反应成排不成波`,
          { shotId: s.id, suggestion: '群体反应给先后与强度差' });
        break;
      }
    }
    for (const w of FAKE_ACTING_WORDS) {
      if (`${perfText} ${s.action}`.includes(w)) {
        c.add('C25C_FAKE_ACTING_WORD', 'C25', 'warning',
          `${s.id} AIGC 假表演词「${w}」，该镜行需重写`,
          { shotId: s.id, suggestion: '改具体可见的肌肉动作' });
        break;
      }
    }
    if (isCloseUpScale(s.scale) && /(挥臂|跨步|咆哮大吼|五官扭曲|大喊大叫)/.test(s.action)) {
      c.add('C25D_CLOSEUP_ACTION_OVERLOAD', 'C25', 'warning',
        `${s.id} 特写动作过载，镜头越紧动得越少`,
        { shotId: s.id, suggestion: '特写收动作，幅度给中景' });
    }
    // C32 画面段三要素 + 空洞（段级光影基准继承）
    const segLighting = firstStr(s.segment, ['lighting', '光影', '时段光影']);
    const macro = /(微距|大特写)/.test(s.scale);
    if (!s.isEmpty && !macro) {
      const backgroundOk = Boolean(s.background) || hasConcreteNoun(s.visual);
      const lightOk = Boolean(segLighting) || Boolean(s.lighting) || LIGHT_WORDS.test(s.visual);
      if (!backgroundOk || !lightOk) {
        const missing = [!backgroundOk && '背景元素', !lightOk && '光线方向'].filter(Boolean).join('、');
        c.add('C32_PICTURE_ELEMENTS_MISSING', 'C32', 'warning',
          `${s.id} 画面段缺${missing}，模型自配背景易跨镜穿帮`,
          { shotId: s.id, suggestion: '前景/背景各一处真实物件 + 光线绑光源锚点（段级有基准可继承光线）' });
      }
    }
    const visualLen = charLen(s.visual);
    if (s.visual && (visualLen <= L.hollowVisualMaxChars
      || (visualLen < L.hollowVisualSoftChars && !hasConcreteNoun(s.visual)))) {
      c.add('C32_VISUAL_HOLLOW', 'C32', 'warning',
        `${s.id} 画面描述空洞（${visualLen} 字${hasConcreteNoun(s.visual) ? '' : '、无具体名词'}）`,
        { shotId: s.id, suggestion: '写具体物件/环境行为，不写空泛状态' });
    }
    // C36 长镜连续路径
    if (s.durationSec != null && s.durationSec >= 6
      && /从[^，。；]{1,12}(摸|抚|蹭|拂|扫|划)[^，。；]{0,12}到/.test(`${s.visual} ${s.action}`)) {
      c.add('C36_LONG_SHOT_CONTINUOUS_PATH', 'C36', 'warning',
        `${s.id} 长镜连续动作一句带过，中间过程会被跳帧`,
        { shotId: s.id, suggestion: '拆离散落点镜，一区一镜' });
    }
    // C39 竖屏空镜
    if (portrait && s.isEmpty && !s.intentionalEmpty) {
      c.add('C39_PORTRAIT_EMPTY_SHOT', 'C39', 'warning',
        `${s.id} 9:16 竖屏非刻意空镜，拖快节奏`,
        { shotId: s.id, suggestion: '竖屏衔接用台词钩/抢白；确需空镜标刻意并压时长' });
    }
  });

  // C18j/k 固定与运镜单调（我方放宽占比）
  const primaryFamily = familiesPerShot.map((f) => f[0] || '');
  const fixedCount = primaryFamily.filter((f) => f === 'fixed').length;
  if (shots.length >= L.movementCoverageMinShots && fixedCount / shots.length > L.fixedRatioWarn) {
    c.add('C18J_FIXED_SHOTS_EXCESSIVE', 'C18', 'warning',
      `固定镜占比 ${fixedCount}/${shots.length} >45%（我方放宽口径）`,
      { suggestion: '情绪递进/走位处给缓慢推拉或跟移' });
  }
  let fixedRun = 0;
  let sameRun = 0;
  let prevFamily = '';
  shots.forEach((s, i) => {
    const fam = primaryFamily[i];
    fixedRun = fam === 'fixed' ? fixedRun + 1 : 0;
    if (fixedRun === L.fixedConsecutiveWarn) {
      c.add('C18J_FIXED_SHOTS_EXCESSIVE', 'C18', 'warning',
        `连续 ${L.fixedConsecutiveWarn} 镜纯固定（至 ${s.id}）`,
        { shotId: s.id, suggestion: '固定是语法不是偷懒，但连排须有静场理由' });
    }
    sameRun = fam && fam === prevFamily ? sameRun + 1 : 1;
    if (fam && fam !== 'fixed' && sameRun === L.movementFamilyConsecutiveWarn) {
      c.add('C18K_MOVEMENT_MONOTONE', 'C18', 'warning',
        `连续 ${L.movementFamilyConsecutiveWarn} 镜同族运镜（至 ${s.id}）`,
        { shotId: s.id, suggestion: '运镜族轮换或改固定' });
    }
    prevFamily = fam;
  });
  const coverage = new Set(primaryFamily.filter(Boolean));
  if (shots.length >= L.movementCoverageMinShots && coverage.size > 0 && coverage.size < L.movementCoverageMin) {
    c.add('C18K_MOVEMENT_MONOTONE', 'C18', 'warning',
      `运镜族覆盖仅 ${coverage.size} 种 <${L.movementCoverageMin}`,
      { suggestion: '按情绪给运镜变化，不为过检编花式运镜' });
  }
  // C18l 重技法名额（荷兰角/大仰俯归 P1，不重复）
  const heavyQuotas = { dolly_zoom: 1, orbit: 3, snorricam: 1, fisheye: 2, crane: 2, pov: 3, handheld_hard: 3 };
  const heavyLabels = { dolly_zoom: '滑动变焦', orbit: '环绕', snorricam: 'Snorricam', fisheye: '鱼眼', crane: '升降/摇臂', pov: 'POV', handheld_hard: '手持剧烈晃动' };
  for (const [fam, quota] of Object.entries(heavyQuotas)) {
    const n = familiesPerShot.filter((f) => f.includes(fam)).length;
    if (n > quota) {
      c.add('C18L_HEAVY_TECHNIQUE_QUOTA', 'C18', 'warning',
        `${heavyLabels[fam]} ${n} 次超名额 ${quota}`,
        { suggestion: '重技法须情绪买单，超名额删减' });
    }
  }
  // C18m 段缝景别落差（仅尾帧接力段）
  segments.forEach((seg, si) => {
    if (si === 0) return;
    const relay = seg.raw.relayDecision === 'relay' || seg.raw.tailFrameRelay === true;
    if (!relay) return;
    const prevSegShots = segments[si - 1].shotIndexes.map((i) => shots[i]).filter(Boolean);
    const segShots = seg.shotIndexes.map((i) => shots[i]).filter(Boolean);
    const prevLast = prevSegShots[prevSegShots.length - 1];
    const curFirst = segShots[0];
    if (!prevLast || !curFirst) return;
    const r1 = scaleRank(prevLast.scale);
    const r2 = scaleRank(curFirst.scale);
    if (r1 != null && r2 != null && Math.abs(r2 - r1) > 1) {
      c.add('C18M_SEGMENT_SEAM_SCALE_DROP', 'C18', 'warning',
        `尾帧接力段缝景别落差 ${Math.abs(r2 - r1)} 档（${prevLast.id} ${prevLast.scale} → ${curFirst.id} ${curFirst.scale}），尾帧参考对不上`,
        { shotId: curFirst.id, suggestion: '接力段首镜景别与前段末镜同档或差 ≤1 档' });
    }
  });
  // C18n 人物特写占比 / C18p 景别组占比（小样本不判）
  if (shots.length >= L.closeUpRatioMinShots) {
    const personCloseUps = shots.filter((s) => isCloseUpScale(s.scale) && s.characters.length).length;
    const ratio = personCloseUps / shots.length;
    if (ratio < L.closeUpRatioMin || ratio > L.closeUpRatioMax) {
      c.add('C18N_CLOSEUP_RATIO', 'C18', 'warning',
        `人物特写占比 ${(ratio * 100).toFixed(0)}% 不在 25%-40%（纯物件特写不计）`,
        { suggestion: ratio < L.closeUpRatioMin ? '情绪落点给特写' : '特写滥用致人脸廉价化，收回中近景' });
    }
  } else {
    c.skip('C18', `镜数 ${shots.length} <${L.closeUpRatioMinShots}，C18n 特写占比不判`);
  }
  if (shots.length >= L.scaleGroupMinShots) {
    const groups = {};
    for (const s of shots) {
      const g = scaleGroup(s.scale);
      if (g) groups[g] = (groups[g] || 0) + 1;
    }
    for (const [g, n] of Object.entries(groups)) {
      if (n / shots.length > L.scaleGroupMaxRatio) {
        c.add('C18P_SCALE_GROUP_DOMINANT', 'C18', 'warning',
          `景别组「${g}」占比 ${(n / shots.length * 100).toFixed(0)}% >60%（我方简化口径）`,
          { suggestion: '景别六组拉开分布' });
      }
    }
  } else {
    c.skip('C18', `镜数 ${shots.length} <${L.scaleGroupMinShots}，C18p 景别占比不判`);
  }
  // C18o 时段光影基准
  const anyLighting = shots.some((s) => s.lighting || LIGHT_WORDS.test(s.visual))
    || segments.some((seg) => firstStr(seg.raw, ['lighting', '光影', '时段光影']));
  if (shots.length >= 2 && !anyLighting) {
    c.add('C18O_LIGHTING_BASELINE_MISSING', 'C18', 'warning',
      '整段无时段光影基准也无镜行光影词，AI 不知光从哪打',
      { suggestion: '段首立时段光影基准，镜行只写增量' });
  }
  // C21d / C22d 打戏结构（仅打戏段）
  segments.forEach((seg) => {
    const segShots = seg.shotIndexes.map((i) => shots[i]).filter(Boolean);
    if (!segShots.some((s) => isCombat(s.route, seg.raw))) return;
    let sigRun = 0;
    let prevSig = '';
    let closeRun = 0;
    for (const s of segShots) {
      const sig = `${s.scale}|${s.angle}`;
      sigRun = sig === prevSig ? sigRun + 1 : 1;
      if (sigRun === 3) {
        c.add('C21D_COMBAT_FRAMING_UNCHANGED', 'C21', 'warning',
          `打戏连续 3 镜机位签名相同（至 ${s.id}），构图未变`,
          { shotId: s.id, suggestion: '换景别/角度给攻守变化' });
      }
      prevSig = sig;
      closeRun = isCloseUpScale(s.scale) ? closeRun + 1 : 0;
      if (closeRun === 3) {
        c.add('C22D_COMBAT_FACE_HUGGING', 'C22', 'warning',
          `打戏贴脸特写连排 >2 镜（至 ${s.id}），看不见重心位移`,
          { shotId: s.id, suggestion: '拉回全身/中景交代位移' });
      }
    }
    if (segShots.length >= 4) {
      const fullBody = segShots.filter((s) => (scaleRank(s.scale) ?? 99) <= 4).length;
      if (fullBody / segShots.length < 0.5) {
        c.add('C22D_COMBAT_FULL_BODY_INSUFFICIENT', 'C22', 'warning',
          `打戏全身档景别 ${fullBody}/${segShots.length} <50%`,
          { suggestion: '全身景别交代重心与位移幅度' });
      }
    }
  });
  // C38 段间桥接
  if (ctx.explicitSegments && segments.length >= 2) {
    segments.forEach((seg, si) => {
      if (si === 0) return;
      const segShots = seg.shotIndexes.map((i) => shots[i]).filter(Boolean);
      const bridged = seg.raw.hardCutDeclared === true
        || firstStr(seg.raw, ['bridge', 'transition', '桥接', '转场', 'bridgeNote'])
        || segShots[0]?.transition
        || /(承接|接住|声音桥|反应镜|硬切跳|刻意跳切|时间锚)/.test(`${cleanStr(seg.raw.note)} ${segShots[0]?.visual || ''}`);
      if (!bridged) {
        c.add('C38_SEGMENT_BRIDGE_MISSING', 'C38', 'warning',
          `段${si + 1} 与上一段之间无桥接声明也无硬切声明，情绪断在半空`,
          { segmentId: segShots[0]?.segmentId || `段${si + 1}`, suggestion: '段尾反应镜/声音先入/时间锚，刻意跳切就写明' });
      }
    });
  }
}

// ---------------------------------------------------------------- 八重筛选
const EMOTION_ANCHOR_HINTS = [
  { re: /(爆发|崩溃|愤怒|对峙|压迫|质问|宣判)/, scales: [7, 8, 9], moves: ['push', 'fixed', 'handheld'], label: '近/特写或推镜/固定压迫' },
  { re: /(温馨|日常|闲聊|试探|暧昧)/, scales: [5, 6, 7], moves: ['fixed', 'track', 'pan'], label: '中/中近景平稳运镜' },
  { re: /(孤独|落寞|失落|等待|怀念)/, scales: [1, 2, 3, 5], moves: ['fixed', 'pull'], label: '远/全景或拉远留白' },
  { re: /(惊恐|悬疑|恐惧|危机|追逐)/, scales: [7, 8, 9], moves: ['handheld', 'push', 'track', 'whip'], label: '近/特写或手持跟随' },
  { re: /(喜悦|胜利|狂欢|庆祝)/, scales: [3, 4, 5, 6], moves: ['orbit', 'crane', 'track', 'pan'], label: '全/中景开放运镜' },
];

function eightGateForShot(ctx, shot, prev, portrait) {
  const dims = [];
  const push = (key, pass, reason) => {
    const def = EIGHT_GATE_DIMENSIONS.find((d) => d.key === key);
    dims.push(Object.freeze({ key, label: def.label, hard: def.hard, pass, reason }));
  };
  const seg = shot.segment || {};
  const combat = isCombat(shot.route, seg);

  // 1 场景适配（硬）
  {
    const physics = isPlainObject(shot.raw.physics) ? shot.raw.physics : {};
    const space = isPlainObject(shot.raw.space) ? shot.raw.space : (isPlainObject(seg.space) ? seg.space : {});
    const area = num(space.areaSqm ?? space.面积);
    const spaceType = cleanStr(space.type || space.spaceType || seg.spaceType);
    if (physics.cameraReachable === false || physics.机位可达 === false) {
      push('scene_fit', false, '机位不可达（穿墙/悬空），物理上拍不了');
    } else if ((spaceType === 'S1' || (area != null && area < 10)) && (scaleRank(shot.scale) ?? 99) <= 2) {
      push('scene_fit', false, `小空间（${spaceType || `${area}㎡`}）装不下${shot.scale}`);
    } else {
      push('scene_fit', true, '机位可达、空间与景别无冲突');
    }
  }
  // 2 情绪匹配（软）
  {
    const hint = EMOTION_ANCHOR_HINTS.find((h) => h.re.test(shot.emotion));
    if (!shot.emotion) push('emotion_match', true, '未声明情绪，不判匹配');
    else if (!hint) push('emotion_match', true, `情绪「${shot.emotion}」未建模锚点，不判`);
    else {
      const scaleOk = hint.scales.includes(scaleRank(shot.scale));
      const moveOk = movementFamilies(shot.movement).some((f) => hint.moves.includes(f));
      push('emotion_match', scaleOk || moveOk,
        scaleOk || moveOk ? `情绪「${shot.emotion}」命中锚点组合（${hint.label}）`
          : `情绪「${shot.emotion}」景别/运镜均未命中锚点组合（应 ${hint.label}）`);
    }
  }
  // 3 视感配比（软）：重技法单镜滥用
  {
    const heavy = movementFamilies(shot.movement).filter((f) => ['dolly_zoom', 'fisheye', 'snorricam'].includes(f));
    const dutch = /(荷兰角|倾斜机位|dutch)/i.test(`${shot.angle} ${shot.movement}`);
    if ((heavy.length || dutch) && !/(爆发|崩溃|失衡|眩晕|压迫|危机)/.test(shot.emotion)
      && shot.raw.heavyTechniqueJustified !== true) {
      push('visual_ratio', false, '重技法/荷兰角无情绪理由，激进机位须情绪买单');
    } else {
      push('visual_ratio', true, '机位配比无滥用');
    }
  }
  // 4 人物出现策略（软）
  {
    if (shot.isEmpty && portrait && !shot.intentionalEmpty) {
      push('character_strategy', false, '竖屏空镜非点缀反拖节奏');
    } else if (shot.isEmpty && prev?.isEmpty && !shot.intentionalEmpty) {
      push('character_strategy', false, '连续无人物镜，非人物占比超点缀');
    } else {
      push('character_strategy', true, shot.isEmpty ? '空镜作点缀' : '人物为主体');
    }
  }
  // 5 人物表演（硬）：三要素叙事/动作/表情
  {
    const missing = [];
    const narrativeOk = Boolean(shot.narrative) || Boolean(shot.dialogue)
      || combat || shot.raw.isAction === true
      || (shot.isEmpty && shot.intentionalEmpty);
    if (!narrativeOk) missing.push('叙事（无新信息/关系变化/决策，也无台词推进）');
    const actionOk = shot.isEmpty ? narrativeOk
      : Boolean(shot.action) && !STATIC_ACTIONS.includes(shot.action.replace(/[。；;]$/, ''));
    if (!actionOk) missing.push('动作（无可见身体动作或纯静态站桩）');
    if (shot.characters.length && !shot.expression) missing.push('表情（有人物却无具体神态）');
    push('performance', missing.length === 0,
      missing.length === 0 ? '叙事/动作/表情三要素齐备' : `表演三要素缺：${missing.join('、')}`);
  }
  // 6 镜头经济性（软）
  {
    const duplicate = prev && !shot.dialogue && !prev.dialogue
      && shot.sceneId && shot.sceneId === prev.sceneId
      && shot.scale && shot.scale === prev.scale
      && shot.movement && shot.movement === prev.movement
      && shot.characters.join() === prev.characters.join()
      && shot.action === prev.action;
    if (duplicate) {
      push('shot_economy', false, '与上一镜同场景同主体同景别同机位且无新信息，能并则并');
    } else if (!shot.dialogue && !combat && shot.durationSec != null
      && shot.durationSec > CHECK_MATRIX_LIMITS.silentShotWarnSec && !shot.intentionalEmpty) {
      push('shot_economy', false, `无台词 ${shot.durationSec}s 拉伸凑时，一镜信息量不足`);
    } else {
      push('shot_economy', true, '有新信息或时长与信息量匹配');
    }
  }
  // 7 衔接（硬）
  {
    if (shot.raw.axisCrossing === true && shot.raw.axisEstablished !== true) {
      push('continuity', false, '越轴且无建立过程，空间关系翻转');
    } else if (shot.raw.unfinishedAction === true && /(硬切|hard)/i.test(shot.transition)) {
      push('continuity', false, '未完成动作跨段硬接，动作断裂');
    } else {
      push('continuity', true, '轴线/动作衔接无硬伤');
    }
  }
  // 8 画面质感（软）
  {
    const segLighting = firstStr(seg, ['lighting', '光影', '时段光影']);
    const lightOk = Boolean(segLighting) || Boolean(shot.lighting) || LIGHT_WORDS.test(shot.visual);
    const backgroundOk = Boolean(shot.background) || hasConcreteNoun(shot.visual);
    if (!shot.isEmpty && !lightOk && !backgroundOk) {
      push('texture', false, '无光源动机也无背景实物，画面质感无锚');
    } else if (/(雾|烟尘|尘雾)/.test(shot.visual) && !lightOk) {
      push('texture', false, '有雾无光源交互，物理雾双检不过');
    } else {
      push('texture', true, '光源/背景至少一锚在场');
    }
  }
  const hardFailures = dims.filter((d) => d.hard && !d.pass);
  const softFailures = dims.filter((d) => !d.hard && !d.pass);
  return Object.freeze({
    shotId: shot.id,
    segmentId: shot.segmentId,
    dimensions: Object.freeze(dims),
    pass: hardFailures.length === 0 && softFailures.length === 0,
    hardPass: hardFailures.length === 0,
    hardFailures: Object.freeze(hardFailures.map((d) => d.key)),
    softFailures: Object.freeze(softFailures.map((d) => d.key)),
  });
}

/**
 * 每镜八重筛选：逐镜八维度过/不过+原因，汇总通过率。
 * 返回 { shots[], summary: { shotCount, dimensionPassRate, shotPassRate,
 * hardPassRate, byDimension } }。
 */
export function evaluateEightGateScreening(input, options = {}) {
  const ctx = normalizeInput(input);
  const aspect = ctx.aspectRatio || ctx.shots.find((s) => s.aspectRatio)?.aspectRatio || cleanStr(options.aspectRatio);
  const portrait = aspect.replace('：', ':') === '9:16';
  const results = ctx.shots.map((shot, i) => eightGateForShot(ctx, shot, ctx.shots[i - 1] || null, portrait));
  const byDimension = {};
  for (const def of EIGHT_GATE_DIMENSIONS) {
    const total = results.length;
    const passed = results.filter((r) => r.dimensions.find((d) => d.key === def.key)?.pass).length;
    byDimension[def.key] = Object.freeze({
      label: def.label,
      hard: def.hard,
      passed,
      total,
      passRate: total ? round2(passed / total) : 1,
    });
  }
  const totalChecks = results.length * EIGHT_GATE_DIMENSIONS.length;
  const passedChecks = results.reduce((sum, r) => sum + r.dimensions.filter((d) => d.pass).length, 0);
  return Object.freeze({
    shots: Object.freeze(results),
    summary: Object.freeze({
      shotCount: results.length,
      dimensionPassRate: totalChecks ? round2(passedChecks / totalChecks) : 1,
      shotPassRate: results.length ? round2(results.filter((r) => r.pass).length / results.length) : 1,
      hardPassRate: results.length ? round2(results.filter((r) => r.hardPass).length / results.length) : 1,
      byDimension: Object.freeze(byDimension),
    }),
  });
}

// ---------------------------------------------------------------- 聚合
export function registrySummary() {
  const byCoveredBy = {};
  for (const r of CHECK_MATRIX_REGISTRY) byCoveredBy[r.coveredBy] = (byCoveredBy[r.coveredBy] || 0) + 1;
  return Object.freeze({
    total: CHECK_MATRIX_REGISTRY.length,
    byCoveredBy: Object.freeze(byCoveredBy),
    longTail: byCoveredBy[CHECK_MATRIX_MODULE] || 0,
    coveredElsewhere: CHECK_MATRIX_REGISTRY.length - (byCoveredBy[CHECK_MATRIX_MODULE] || 0) - (byCoveredBy.notApplicable || 0),
    notApplicable: byCoveredBy.notApplicable || 0,
  });
}

/**
 * P2-C 全量校验：C1-C41 长尾机检 + 每镜八重筛选。
 * options: { targetDurationSec, aspectRatio, forbiddenWords,
 *   includeDialogueInForbidden, expectedPromptSegments, checkTailFreeze,
 *   requireWorldAnchor, crowdSilenceCheck, eightGate（默认 true） }
 * 返回 { ok, errors, warnings, issues, summary, report, eightGate,
 *   registrySummary, skippedRules }，对齐 P1 聚合形状。
 */
export function validateLaoliP2CheckMatrix(input = {}, options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const ctx = normalizeInput(input);
  const c = makeCollector();
  for (const r of CHECK_MATRIX_REGISTRY) {
    if (r.coveredBy === 'notApplicable') c.skip(r.id, r.note);
  }
  if (!ctx.shots.length) {
    c.add('NO_SHOTS', 'C3', 'error', '无镜头输入，机检无从判定（防假 PASS）',
      { suggestion: '传入 shots 数组或 segments[].shots' });
  }
  const { totalSec, portrait } = checkStructural(ctx, opts, c);
  checkDialogue(ctx, opts, c);
  checkPeople(ctx, opts, c);
  checkCameraAndVisual(ctx, opts, c, portrait);

  let eightGate = null;
  if (opts.eightGate !== false && ctx.shots.length) {
    eightGate = evaluateEightGateScreening(input, opts);
    for (const result of eightGate.shots) {
      for (const dim of result.dimensions) {
        if (dim.pass) continue;
        c.add(`EIGHT_GATE_${dim.key.toUpperCase()}`, '八重筛选', dim.hard ? 'error' : 'warning',
          `${result.shotId} 八重筛选「${dim.label}」${dim.hard ? '硬维度' : '软维度'}不过：${dim.reason}`,
          { shotId: result.shotId, segmentId: result.segmentId, suggestion: EIGHT_GATE_DIMENSIONS.find((d) => d.key === dim.key)?.hint || '' });
      }
    }
  }

  const errors = c.issues.filter((i) => i.severity === 'error');
  const warnings = c.issues.filter((i) => i.severity === 'warning');
  const byRule = {};
  for (const i of c.issues) {
    byRule[i.ruleId] = byRule[i.ruleId] || { error: 0, warning: 0 };
    byRule[i.ruleId][i.severity] += 1;
  }
  const summary = Object.freeze({
    schemaVersion: LAOLI_P2_CHECK_MATRIX_SCHEMA_VERSION,
    shotCount: ctx.shots.length,
    segmentCount: ctx.segments.length,
    totalDurationSec: round2(totalSec),
    errorCount: errors.length,
    warningCount: warnings.length,
    byRule: Object.freeze(byRule),
    eightGate: eightGate ? eightGate.summary : null,
    registry: registrySummary(),
  });
  const result = {
    ok: errors.length === 0,
    errors: Object.freeze(errors),
    warnings: Object.freeze(warnings),
    issues: Object.freeze(c.issues),
    summary,
    eightGate,
    registrySummary: summary.registry,
    skippedRules: Object.freeze(c.skipped),
    report: '',
  };
  result.report = formatLaoliP2CheckMatrixReport(result);
  return Object.freeze(result);
}

/** 中文报告：入参为 validateLaoliP2CheckMatrix 结果（或原始输入自动校验）。 */
export function formatLaoliP2CheckMatrixReport(input = {}) {
  const result = isPlainObject(input) && Array.isArray(input.issues) && input.summary
    ? input
    : validateLaoliP2CheckMatrix(input);
  const { summary } = result;
  const verdict = summary.errorCount ? '不通过（有 error 阻断废镜进生成）'
    : summary.warningCount ? '有条件通过（warning 逐条处理或书面说明）' : '通过';
  const lines = [
    '# 漫剧老李 P2-C 机检矩阵（C1-C41 长尾 + 每镜八重筛选）报告',
    '',
    `总判定：${verdict}；${summary.shotCount} 镜 / ${summary.segmentCount} 段 / ${summary.totalDurationSec}s，error ${summary.errorCount} 项，warning ${summary.warningCount} 项。`,
    `注册表：C1-C41 共 ${summary.registry.total} 条，长尾本模块 ${summary.registry.longTail} 条、已有模块覆盖 ${summary.registry.coveredElsewhere} 条、notApplicable ${summary.registry.notApplicable} 条。`,
  ];
  if (summary.eightGate) {
    const eg = summary.eightGate;
    lines.push(`八重筛选：维度通过率 ${(eg.dimensionPassRate * 100).toFixed(0)}%，全过镜占比 ${(eg.shotPassRate * 100).toFixed(0)}%，硬维度通过镜占比 ${(eg.hardPassRate * 100).toFixed(0)}%。`);
    for (const def of EIGHT_GATE_DIMENSIONS) {
      const d = eg.byDimension[def.key];
      if (d && d.passed < d.total) {
        lines.push(`- ${def.label}（${def.hard ? '硬' : '软'}）：${d.passed}/${d.total} 过`);
      }
    }
  }
  lines.push('');
  if (!result.issues.length) lines.push('长尾机检与八重筛选全部通过。');
  for (const i of result.issues) {
    lines.push(`- [${i.severity === 'error' ? '错误' : '警告'}] ${i.code}（${i.ruleId}）${i.shotId ? ` ${i.shotId}` : ''}：${i.message}${i.suggestion ? `（修复：${i.suggestion}）` : ''}`);
  }
  const naIds = new Set(CHECK_MATRIX_REGISTRY.filter((r) => r.coveredBy === 'notApplicable').map((r) => r.id));
  const na = (result.skippedRules || []).filter((s) => naIds.has(s.ruleId));
  if (na.length) {
    lines.push('', `不适用条目（结构化输入）：${na.map((s) => s.ruleId).join('、')}，理由见注册表 note。`);
  }
  return lines.join('\n');
}

export const LAOLI_P2_CHECK_MATRIX_EXPORTS = Object.freeze([
  'CHECK_MATRIX_REGISTRY',
  'EIGHT_GATE_DIMENSIONS',
  'evaluateEightGateScreening',
  'validateLaoliP2CheckMatrix',
  'formatLaoliP2CheckMatrixReport',
  'registrySummary',
]);
