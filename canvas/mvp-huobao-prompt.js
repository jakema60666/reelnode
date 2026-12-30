/* ReelNode MVP - mvp-huobao-prompt.js
 * Browser runtime & UI panel for huobao-drama (chatfire-AI) prompt rules:
 *  1. Timed 3-second segment video_prompt format
 *  2. 8-15s storyboard block (same-scene constraint) & 【镜头N】 -> 1-2 x 3s segment mapping
 *  3. bgmPrompt / sfx / emotionBeat metadata completion
 *  4. Dual prompts: image_prompt (static first frame) vs. video_prompt (dynamic timeline)
 *  5. Single-shot 4-12s duration estimation & validation from dialogue length
 *  6. Compliance validator (psychology terms, literary metaphors, unapproved dialogue)
 */
'use strict';

(function () {
  // Mirrors src/core/huobaoRules.js (Single Source of Truth); strictly verified by tests/r56-huobao-rule-consistency.test.mjs
  const _SHARED = (typeof window !== 'undefined' && window.ReelNodeHuobaoRules) || null;
  const SEGMENT_SEC = _SHARED ? _SHARED.SEGMENT_SEC : 3;
  const FLOW_CLIP_SEC = _SHARED ? _SHARED.FLOW_CLIP_SEC : 8;
  const FLOW_CLIP_MIN_MERGE_SEC = _SHARED ? _SHARED.FLOW_CLIP_MIN_MERGE_SEC : 3;
  const BLOCK_MIN_SEC = _SHARED ? _SHARED.BLOCK_DURATION_MIN_SEC : 8;
  const BLOCK_MAX_SEC = _SHARED ? _SHARED.BLOCK_DURATION_MAX_SEC : 15;
  const SHOT_MIN_SEC = _SHARED ? _SHARED.SHOT_DURATION_MIN_SEC : 4;
  const SHOT_MAX_SEC = _SHARED ? _SHARED.SHOT_DURATION_MAX_SEC : 12;
  const SHOT_DEFAULT_SEC = _SHARED ? _SHARED.SHOT_DURATION_DEFAULT_SEC : 6;
  const SHOT_SEG_REC_MIN = _SHARED ? _SHARED.SHOT_SEGMENT_RECOMMENDED_MIN : 1;
  const SHOT_SEG_REC_MAX = _SHARED ? _SHARED.SHOT_SEGMENT_RECOMMENDED_MAX : 2;
  const SHOT_SEG_HARD_MAX = _SHARED ? _SHARED.SHOT_SEGMENT_HARD_MAX : Math.max(1, Math.ceil(SHOT_MAX_SEC / SEGMENT_SEC));
  const CJK_CPS_MIN = _SHARED ? _SHARED.CHINESE_CHARS_PER_SEC_MIN : 3.5;
  const CJK_CPS_MAX = _SHARED ? _SHARED.CHINESE_CHARS_PER_SEC_MAX : 4.5;
  const CJK_CPS_NOMINAL = _SHARED ? _SHARED.CHINESE_CHARS_PER_SEC_NOMINAL : 4.0;
  const ACTION_BUFFER_SEC = _SHARED ? _SHARED.DEFAULT_ACTION_BUFFER_SEC : 1.0;
  const LATIN_WORD_TO_CJK_WEIGHT = _SHARED ? _SHARED.LATIN_WORD_TO_CJK_WEIGHT : 1.5;

  const PSYCHOLOGY_TERMS = _SHARED ? _SHARED.PSYCHOLOGY_TERMS : [
    '心中暗想', '内心', '感到', '觉得', '意识到', '思绪',
    '暗自', '心想', '心里', '仿佛觉得', '暗想', '心头一紧', '心中一惊', '脑海里',
    '恍然大悟', '犹豫不决地想',
  ];
  const METAPHOR_PATTERNS = _SHARED ? _SHARED.METAPHOR_PATTERNS.map((p) => p.regex) : [
    /如同/g, /宛如/g, /犹如/g, /好似/g, /仿佛/g, /宛若/g, /恰似/g,
    /像[^，。！？；\n]{1,14}一样/g,
    /似[^，。！？；\n]{1,14}般/g,
    /如[^，。！？；\n]{1,14}般/g,
  ];
  const STATIC_MOTION_TERMS = _SHARED ? _SHARED.STATIC_IMAGE_MOTION_TERMS : [
    '转身跑', '飞快', '猛地推开', '急速', '一边走一边', '逐渐', '缓缓走来', '开口说', '说完', '然后', '接着',
  ];

  // Mirrors src/core/imagePromptLock.js & src/core/protocolPromptCompiler.js (SSOT); verified by tests/r92-prompt-recheck.test.mjs & tests/r100c*.test.mjs
  const CHAR_LOCK_BLOCK_REGEX = /\[\[CHAR_LOCK:[\s\S]*?\]\]/gi;
  const SCENE_LOCK_BLOCK_REGEX = /\[\[SCENE_LOCK:[\s\S]*?\]\]/gi;
  const PROP_LOCK_BLOCK_REGEX = /\[\[PROP_LOCK:[\s\S]*?\]\]/gi;
  const FRAME_CONSTRAINT = 'No text, no watermark, no borders — a single clean full-bleed frame.';
  const ANTI_SPLIT_NEGATIVE_PROMPT = 'split panels, side-by-side layout, collage, diptych, triptych, grid layout, multiple panels, comparison view, composite image, two images in one frame';
  const PROMPT_CONTRACTS = Object.freeze({
    propScaleSecondary: Object.freeze({
      id: 'prop_scale_secondary',
      label: '道具真实比例与次要元素铁律',
      appliesTo: Object.freeze(['image', 'video']),
      text: '道具真实比例铁律：道具严格按真实物理尺寸比例与人物手部及身形比例呈现，严禁夸大畸变或反客为主；角色为唯一首要视觉焦点，次要元素与背景物件保持克制，不抢主体视觉焦点。',
    }),
    antiSplitScreen: Object.freeze({
      id: 'anti_split_screen',
      label: '多参考图防分屏负向词',
      appliesTo: Object.freeze(['image', 'video']),
      text: '多参考图防分屏：禁止分屏、拼贴、多宫格、画框与边框分割，[图N] 只作参考不拼版，保持单一完整画幅。',
    }),
    firstToLastMotion: Object.freeze({
      id: 'first_to_last_motion',
      label: '同镜首帧→尾帧运镜演化',
      appliesTo: Object.freeze(['video']),
      text: '首帧→尾帧运镜演化：镜头从首帧机位连续运镜演化到尾帧落点，主体动作与视线连贯衔接，防定格、防跳切、不突然中断。',
    }),
  });
  const _GRID_SHEET_RE = /(?:四视图|三视图|九宫格|多视图|多宫格|设定表|角色设定图|场景设定图|turnaround|character\s*sheet|scene\s*sheet|grid\s*sheet|model\s*sheet|ref\s*sheet|4[- ]?view|9[- ]?grid)/i;
  const _STATIC_CAM_EXACT_RE = /(?:static|fixed|locked[-_\s]*off|tripod|固定|定格|静止|机位不动|三脚架固定)/i;
  const _DYNAMIC_CAM_RE = /(?:push|pull|dolly|zoom|pan|tilt|track|orbit|arc|handheld|shake|whip|推镜|缓推|推进|急推|前推|慢推|推近|拉镜|后拉|拉远|拉出|退镜|慢拉|缓拉|横摇|摇镜|左摇|右摇|平摇|平移|纵摇|跟拍|横移|环绕|弧线|绕拍|手持|晃动|微摇|摇晃|旋转)/i;

  function isGridSheetContext(ctx) {
    if (!ctx || typeof ctx !== 'object') return false;
    if (ctx.isGridSheet === true || ctx.gridSheet === true || ctx.isSheet === true) return true;
    if (ctx.isGridSheet === false) return false;
    const sheetType = cleanStr(ctx.sheetType || '');
    if (sheetType && /(?:character|scene|prop|turnaround|four_view|nine_grid|grid|sheet)/i.test(sheetType)) return true;
    const probe = [ctx.camera, ctx.composition, ctx.shotType, ctx.prompt, ctx.title].filter(Boolean).join(' ');
    return _GRID_SHEET_RE.test(probe);
  }

  function isStaticCamera(cameraOrMovement) {
    const s = cleanStr(cameraOrMovement);
    if (!s) return false;
    if (_DYNAMIC_CAM_RE.test(s)) return false;
    return _STATIC_CAM_EXACT_RE.test(s);
  }

  function formatFirstToLastMotionRule(ctx) {
    const c = ctx && typeof ctx === 'object' ? ctx : {};
    const start = cleanStr(c.startCamera);
    const end = cleanStr(c.endCamera);
    const evo = cleanStr(c.evolution);
    const move = cleanStr(c.movement);
    const staticExempt = c.isStatic === true
      || (c.isStatic !== false && !evo && (!end || end === start) && (isStaticCamera(move) || (!move && isStaticCamera(start))));
    if (staticExempt) return '';
    if (evo) return `首帧→尾帧运镜演化：${evo}，主体动作与视线连贯衔接，防定格、防跳切、不突然中断。`;
    if (start && end && start !== end) return `首帧→尾帧运镜演化：镜头从首帧（${start}）连续运镜演化到尾帧（${end}），主体动作与视线连贯衔接，防定格、防跳切、不突然中断。`;
    if (start) return `首帧→尾帧运镜演化：镜头从首帧（${start}）连续运镜演化到尾帧落点，主体动作与视线连贯衔接，防定格、防跳切、不突然中断。`;
    return PROMPT_CONTRACTS.firstToLastMotion.text;
  }

  const ANCIENT_ERA_RE = /(?:古代|古装|古风|仙侠|武侠|修仙|玄幻|宫廷|江湖|宗门|汉服|长衫|长袍|短打|客栈|大殿|驿站|案几|书卷|竹简|衙门|朝堂|前朝|ancient|period|wuxia|xianxia|dynasty|historical)/i;
  const MODERN_ERA_RE = /(?:现代|当代|都市|写字楼|电梯|地铁|高铁|办公室|公寓|商场|咖啡馆|学校|医院|街道|汽车|赛博|未来|科幻|modern|contemporary|urban|cyberpunk|sci[- ]?fi)/i;

  function detectEraFromText(text) {
    const src = cleanStr(text);
    if (!src) return 'unknown';
    const isAncient = ANCIENT_ERA_RE.test(src);
    const isModern = MODERN_ERA_RE.test(src);
    if (isAncient && !isModern) return 'ancient';
    if (isModern && !isAncient) return 'modern';
    if (/^(?:ancient|period|wuxia|xianxia|historical|古装|古代|古风)$/i.test(src)) return 'ancient';
    if (/^(?:modern|contemporary|urban|sci[- ]?fi|现代|都市|当代)$/i.test(src)) return 'modern';
    return 'unknown';
  }

  const MODERN_PROP_BOILERPLATE_PATTERNS = [
    { id: 'inch_on_coffee_table', label: '英寸平放于茶几上', regex: /\d*\s*英寸(?:的)?[^，。；\n]{0,12}(?:平放|摆放|置于|放在)(?:于|在)?茶几上/gi },
    { id: 'remote_control', label: '遥控器', regex: /遥控器/g },
    { id: 'lcd_tv', label: '液晶电视', regex: /(?:液晶电视|智能电视|电视机)/g },
    { id: 'coffee_table', label: '茶几', regex: /现代茶几|玻璃茶几|茶几上/g },
    { id: 'smartphone', label: '智能手机', regex: /(?:智能手机|iPhone|手机屏幕|充电器|数据线)/gi },
    { id: 'appliance_misc', label: '现代家电', regex: /(?:微波炉|电饭煲|空调遥控|路由器|Wi[- ]?Fi|蓝牙音箱)/gi },
  ];

  function detectModernPropBoilerplate(text) {
    const src = cleanStr(text);
    if (!src) return { hasHits: false, hits: [], matches: [] };
    const matches = [];
    for (const pat of MODERN_PROP_BOILERPLATE_PATTERNS) {
      const found = src.match(pat.regex);
      if (found && found.length > 0) {
        for (const m of found) matches.push({ id: pat.id, label: pat.label, text: m });
      }
    }
    return { hasHits: matches.length > 0, hits: uniqueList(matches.map((m) => m.text)), matches };
  }

  function stripModernPropBoilerplate(text) {
    let out = cleanStr(text);
    const removed = [];
    if (!out) return { text: '', removed };
    for (const pat of MODERN_PROP_BOILERPLATE_PATTERNS) {
      const re = new RegExp(pat.regex.source, pat.regex.flags);
      out = out.replace(re, (m) => { removed.push(m); return ''; });
    }
    out = out
      .replace(/[，,、；;]{2,}/g, '，')
      .replace(/^[，,、；;\s]+|[，,、；;\s]+$/g, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n[ \t]+/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return { text: out, removed: uniqueList(removed) };
  }

  function formatPropScaleContract(opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const resolvedEra = detectEraFromText(o.era || '') !== 'unknown'
      ? detectEraFromText(o.era)
      : detectEraFromText(o.contextText || '');
    const propNames = Array.isArray(o.propNames) ? uniqueList(o.propNames).slice(0, 4) : [];
    const propHint = propNames.length > 0 ? `（${propNames.join('、')}）` : '';
    const scaleGuide = resolvedEra === 'ancient'
      ? '按古代案几、书卷、器皿与掌心真实物理尺度自然陈设或持握，严禁无故立起或夸大占主导'
      : resolvedEra === 'modern'
        ? '按现代桌面、边桌、手掌与日常物件真实物理比例自然放置或持握，严禁夸张放大占主导'
        : '严格按真实物理尺寸比例与人物手部及身形比例呈现，严禁夸大畸变或反客为主';
    return `道具真实比例铁律${propHint}：道具${scaleGuide}；角色为唯一首要视觉焦点，次要元素与背景物件保持克制，不抢主体视觉焦点。`;
  }

  function normalizeMovementType(raw) {
    const s = cleanStr(raw);
    if (!s) return 'static';
    if (/(?:orbit|arc|环绕|弧线|绕拍|旋转镜)/i.test(s)) return 'orbit';
    if (/(?:handheld|shake|手持|晃动|摇晃|颤动)/i.test(s)) return 'handheld';
    if (/(?:push(?:[-_\s]*in)?|dolly[-_\s]*in|zoom[-_\s]*in|缓推|推进|推镜|急推|前推|慢推|推近|拉近)/i.test(s)) return 'push';
    if (/(?:pull(?:[-_\s]*out)?|dolly[-_\s]*out|zoom[-_\s]*out|拉镜|后拉|拉远|拉出|退镜|慢拉|缓拉)/i.test(s)) return 'pull';
    if (/(?:pan|tilt|track(?:ing)?|whip|横摇|摇镜|左摇|右摇|平摇|平移|纵摇|俯仰摇|横移|跟拍|微摇)/i.test(s)) return 'pan';
    if (_STATIC_CAM_EXACT_RE.test(s)) return 'static';
    return 'static';
  }

  const GENERIC_LIGHTING_PLACEHOLDER_RE = /^(?:待填|自然侧光主照|侧逆暖光点亮轮廓|自然主光与层次轮廓光)$/;
  const INFER_LIGHTING_RULES = [
    { id: 'neon_duotone', style: '霓虹赛博双色光，冷青与洋红反光交错', regex: /(?:霓虹|赛博|cyberpunk|neon|酒吧灯|迪厅|电玩|灯箱倒影)/i },
    { id: 'candle_oil_warm', style: '低位暖色火光主照，近亮远暗快速衰减', regex: /(?:烛光|烛火|蜡烛|油灯|煤油灯|灯笼|火光|篝火|火把|壁炉|炉火|candle|lantern|firelight)/i },
    { id: 'moonlight_cool', style: '清冷月光高侧逆照，银蓝高光与静谧暗部', regex: /(?:月光|月色|满月|银白月|残月|月影|moonlight)/i },
    { id: 'streetlamp_sodium', style: '街灯钠黄顶斜光，局部暖琥珀光池与深暗街影', regex: /(?:路灯|街灯|钠灯|巷灯|昏黄灯光|streetlamp|sodium)/i },
    { id: 'overhead_fluorescent', style: '冷白顶置硬光，眼窝微暗的写实压迫感', regex: /(?:日光灯|荧光灯|冷白灯|审讯|无影灯|手术灯|电梯顶灯|医院走廊|顶灯直打|overhead|fluorescent)/i },
    { id: 'window_slat', style: '百叶窗/格栅斜射硬光，明暗条纹切割层次', regex: /(?:百叶窗|窗格光|光栅|斑驳树影|斜射光束|破窗光束|gobo|blinds)/i },
    { id: 'golden_hour', style: '黄金时刻低角度暖侧光，长影与琥珀色轮廓', regex: /(?:黄昏|夕阳|日落|落日|晚霞|暮色|余晖|天黑前|黄金时刻|golden\s*hour|sunset|dusk)/i },
    { id: 'dawn_morning', style: '清晨破晓低角度柔逆光，冷暖过渡通透', regex: /(?:清晨|黎明|破晓|晨光|朝霞|朝阳|日出|拂晓|dawn|sunrise|morning\s*mist)/i },
    { id: 'overcast_fog', style: '阴天/雨雾漫射柔光，低饱和冷灰无硬影', regex: /(?:阴天|阴雨|暴雨|大雨|细雨|雨幕|浓雾|薄雾|雾气|雾霭|雪天|大雪|灰蒙|overcast|fog|mist|rain)/i },
    { id: 'low_key_noir', style: '低调高反差侧逆光，深邃负补光与清晰明暗交界', regex: /(?:深夜|午夜|半夜|黑夜|夜晚|夜里|入夜|天黑后|夜幕|漆黑|地牢|地下室|隧道|暗巷|惊悚|悬疑|诡异|阴森|压抑|noir|low[- ]?key|night)/i },
    { id: 'high_key_bright', style: '高调明亮均匀光，低反差通透肤色', regex: /(?:高调|明亮|阳光明媚|晴朗|晴空|正午|烈日|艳阳|雪地|沙滩|白昼|high[- ]?key|bright\s*day)/i },
    { id: 'natural_day_soft', style: '柔和自然侧光，明暗层次平衡过渡', regex: /(?:白天|午后|上午|下午|室内|客厅|书房|教室|办公室|走廊|庭院|院落|自然光|天光|daylight)/i },
  ];
  const INFER_DOF_RULES = [
    { id: 'extreme_shallow', value: '极浅景深（f/1.4-f/2.0，背景强烈虚化）', regex: /(?:大特写|极特写|微距|眼部特写|唇部特写|手部特写|细节特写|extreme\s*close|macro|\bECU\b)/i },
    { id: 'shallow', value: '浅景深（f/2.0-f/2.8，主体清晰背景柔化）', regex: /(?:特写|近景|中近景|背景虚化|浅景深|bokeh|shallow|close[- ]?up|\bMCU\b|\bCU\b)/i },
    { id: 'deep', value: '深景深（f/8.0-f/11，前中后景通透）', regex: /(?:大远景|远景|全景|建立镜|广角|航拍|鸟瞰|深景深|wide\s*shot|establishing|\bEWS\b|\bELS\b|\bWS\b)/i },
    { id: 'medium', value: '中等景深（f/4.0-f/5.6，主体与近景锚点清晰）', regex: /(?:中景|半身|双人|过肩|medium\s*shot|\bMS\b|\bOTS\b)/i },
  ];
  const INFER_MOVEMENT_RULES = [
    { id: 'orbit', value: 'orbit', regex: /(?:orbit|arc\s*(?:shot|move)?|环绕|弧线移|绕拍|旋转镜)/i },
    { id: 'handheld', value: 'handheld', regex: /(?:handheld|shake|晃动|手持|摇晃|颤动|呼吸感跟拍)/i },
    { id: 'push', value: 'push', regex: /(?:push(?:[-_\s]*in)?|dolly[-_\s]*in|zoom[-_\s]*in|缓推|推进|推镜|急推|前推|慢推|推近|拉近)/i },
    { id: 'pull', value: 'pull', regex: /(?:pull(?:[-_\s]*out)?|dolly[-_\s]*out|zoom[-_\s]*out|拉镜|后拉|拉远|拉出|退镜|慢拉|缓拉)/i },
    { id: 'pan', value: 'pan', regex: /(?:pan|tilt|track(?:ing)?|whip\s*pan|横摇|摇镜|左摇|右摇|平摇|平移|纵摇|俯仰摇|横移|跟拍)/i },
    { id: 'static', value: 'static', regex: /(?:static|fixed|locked[-_\s]*off|固定|定格|静止|机位不动|三脚架)/i },
  ];

  function inferPhotographyParams(shot, opts) {
    const s = shot && typeof shot === 'object' ? shot : {};
    const o = opts && typeof opts === 'object' ? opts : {};
    const pick = (...vals) => {
      for (const v of vals) {
        const str = typeof v === 'string' ? v.trim() : (v == null ? '' : String(v).trim());
        if (str) return str;
      }
      return '';
    };
    const manualL = pick(s.lighting_style, s.lighting, o.lighting_style, o.lighting);
    const manualD = pick(s.depth_of_field, s.depthOfField, o.depth_of_field, o.depthOfField);
    const manualM = pick(s.movement, o.movement);
    const hasL = Boolean(manualL) && !GENERIC_LIGHTING_PLACEHOLDER_RE.test(manualL);
    const hasD = Boolean(manualD) && manualD !== '待填';
    const hasM = Boolean(manualM) && manualM !== '待填';
    const lightCorpus = [s.atmosphere, o.atmosphere, s.time, s.timeOfDay, o.time, o.timeOfDay, s.description, s.visual, s.action, s.scene, s.location].filter(Boolean).join(' ');
    const frameCorpus = [s.shot_type, s.shotType, s.shotSize, s.camera, s.angle, s.angle_s, s.composition, s.description, s.action].filter(Boolean).join(' ');
    const moveCorpus = [s.movement, s.camera, s.angle, s.angle_s, s.shot_type, s.shotType, s.description, s.action].filter(Boolean).join(' ');
    let lighting_style = manualL;
    let lightingRule = null;
    if (!hasL) {
      for (const rule of INFER_LIGHTING_RULES) {
        if (rule.regex.test(lightCorpus)) { lighting_style = rule.style; lightingRule = rule.id; break; }
      }
      if (!lightingRule) lighting_style = '';
    }
    let depth_of_field = manualD;
    let dofRule = null;
    if (!hasD) {
      for (const rule of INFER_DOF_RULES) {
        if (rule.regex.test(frameCorpus)) { depth_of_field = rule.value; dofRule = rule.id; break; }
      }
      if (!dofRule) depth_of_field = '';
    }
    let movement = manualM;
    let movementRule = null;
    if (!hasM) {
      for (const rule of INFER_MOVEMENT_RULES) {
        if (rule.regex.test(moveCorpus)) { movement = rule.value; movementRule = rule.id; break; }
      }
      if (!movementRule) movement = '';
    }
    return {
      lighting_style,
      depth_of_field,
      movement,
      inferred: { lighting_style: !hasL && Boolean(lightingRule), depth_of_field: !hasD && Boolean(dofRule), movement: !hasM && Boolean(movementRule) },
      sources: { lighting_style: hasL ? 'manual' : (lightingRule ? 'inferred' : 'none'), depth_of_field: hasD ? 'manual' : (dofRule ? 'inferred' : 'none'), movement: hasM ? 'manual' : (movementRule ? 'inferred' : 'none') },
      matchedRules: { lighting_style: lightingRule, depth_of_field: dofRule, movement: movementRule },
    };
  }

  function getPromptContractLines(kind, ctx) {
    const c = ctx && typeof ctx === 'object' ? ctx : {};
    const lines = [];
    let propCount = 0;
    if (Array.isArray(c.propLocks)) propCount = c.propLocks.length;
    else if (Array.isArray(c.props)) propCount = c.props.length;
    else if (Number.isFinite(Number(c.propCount))) propCount = Number(c.propCount);
    else if (c.hasProps === true) propCount = 1;
    if (propCount > 0) {
      const useEraForm = Boolean(cleanStr(c.era || '') || (Array.isArray(c.propNames) && c.propNames.length > 0) || cleanStr(c.contextText || ''));
      lines.push(useEraForm
        ? formatPropScaleContract({ era: c.era || '', propNames: c.propNames || [], contextText: c.contextText || '' })
        : PROMPT_CONTRACTS.propScaleSecondary.text);
    }

    let refCount = 0;
    if (c.refCount !== undefined && Number.isFinite(Number(c.refCount))) refCount = Number(c.refCount);
    else if (Array.isArray(c.referenceImages)) refCount = c.referenceImages.length;
    else if (Array.isArray(c.refSlots)) refCount = c.refSlots.length;
    if (refCount > 1 && !isGridSheetContext(c)) lines.push(PROMPT_CONTRACTS.antiSplitScreen.text);

    if (kind === 'video') {
      const mLine = formatFirstToLastMotionRule(c);
      if (mLine) lines.push(mLine);
    }
    return lines;
  }

  const _LAST_FRAME_EVOLUTION_MATRIX = {
    push: {
      subtle: '主体在画幅中的占比小幅增大，背景透视轻微压缩，主体五官/姿态保持连贯',
      moderate: '主体占比明显增大、景别收紧一档，背景纵深压缩并略微收窄两侧环境',
      strong: '镜头大幅推进至更近景别，主体成为压迫性视觉中心，背景强烈压缩、边缘元素自然出画',
    },
    pull: {
      subtle: '主体略微缩小，周边紧邻环境开始展露，保持空间轴线连续',
      moderate: '主体占比明显减小、景别放宽一档，周围环境锚点与空间关系展开',
      strong: '镜头大幅拉远至全景/远景尺度，大范围环境元素入画，突出人物与空间纵深关系',
    },
    handheld: {
      subtle: '机位呈现轻微呼吸式偏移，构图中心微幅松动，保持临场自然感',
      moderate: '机位产生自然手持偏移与微倾，主体相对画幅位置有轻微位移呼吸',
      strong: '连续手持跟移带来明显视角偏移与景别浮动，边缘元素动态微变，强化纪实动感',
    },
    pan: {
      subtle: '机位小幅摇移，一侧画幅边缘元素略微进出，视线方向自然过渡',
      moderate: '机位平稳横摇/移镜，原侧边缘元素出画、新侧环境锚点清晰入画',
      strong: '大幅度摇移完成空间或主体重心转移，起落画幅背景布局明显切换',
    },
    orbit: {
      subtle: '机位小幅弧线环绕，主体侧脸与肩部透视轻转，前景微有视差',
      moderate: '机位绕主体中幅弧线移动，主体受光面与前后景视差明显重组',
      strong: '大角度弧线环绕切换至新象限视角，背景方位全面转换，保持主体形态连续',
    },
    static: {
      static: '固定机位稳定取景，豁免强制景别演化；仅允许主体呼吸微动、衣袂轻摆及光影细微延续',
    },
  };

  function buildLastFramePrompt(shot, opts) {
    const s = shot && typeof shot === 'object' ? shot : {};
    const o = opts && typeof opts === 'object' ? opts : {};
    const manualMove = cleanStr(o.movement || s.movement || '');
    const inferred = inferPhotographyParams({
      ...s,
      movement: manualMove,
      lighting: cleanStr(o.lighting || s.lighting || s.lighting_style || ''),
      depth_of_field: cleanStr(o.depth_of_field || o.depthOfField || s.depth_of_field || s.depthOfField || ''),
      atmosphere: cleanStr(o.atmosphere || s.atmosphere || ''),
    });
    const rawMove = cleanStr(manualMove || inferred.movement || s.camera || s.shotType || s.shot_type || '');
    const movement = normalizeMovementType(rawMove);
    const durRaw = Number(o.durationSec ?? s.durationSec ?? s.duration ?? 4);
    const durationSec = Number.isFinite(durRaw) && durRaw > 0 ? durRaw : 4;
    const isStatic = movement === 'static';
    const intensityTier = isStatic ? 'static' : (durationSec <= 3 ? 'subtle' : (durationSec <= 6 ? 'moderate' : 'strong'));
    const evolutionRule = _LAST_FRAME_EVOLUTION_MATRIX[movement][intensityTier];
    const startCamera = cleanStr(o.startCamera || s.camera || s.shotSize || '首帧机位');
    const endCamera = cleanStr(o.endCamera || s.endFrameCamera || (isStatic ? startCamera : `${startCamera}→${movement}落点`));
    const firstPrompt = cleanStr(o.firstFramePrompt || s.image_prompt || '');
    const locksPreserved = firstPrompt ? uniqueList(firstPrompt.match(/\[\[(?:SCENE_LOCK|CHAR_LOCK|PROP_LOCK):[\s\S]*?\]\]/gi) || []) : [];
    const sceneText = cleanStr(s.scene || s.location || o.scene || '');
    const chars = Array.isArray(s.characters) ? uniqueList(s.characters.map((c) => (typeof c === 'string' ? c : c && c.name || '')).filter(Boolean)) : [];
    const endAction = cleanStr(o.endAction || s.endAction || s.exitAction || s.action || s.firstFrameAction || '');
    const lighting = cleanStr(o.lighting || s.lighting || s.lighting_style || inferred.lighting_style || s.atmosphere || '');
    const propList = Array.isArray(o.propLocks) && o.propLocks.length > 0
      ? o.propLocks
      : (Array.isArray(o.props) ? o.props : (Array.isArray(s.props) ? s.props : []));
    const propNames = uniqueList(propList.map((p) => (typeof p === 'string' ? stripAt(p) : stripAt(p && (p.name || p.propId || p.id) || ''))).filter(Boolean));
    const refCount = Number.isFinite(Number(o.refCount)) ? Number(o.refCount) : (chars.length + (sceneText ? 1 : 0) + (firstPrompt ? 1 : 0));
    const lines = [
      '[尾帧静态画面 / last_frame_prompt]',
      ...locksPreserved,
      ...(sceneText ? [`场景锚点：${sceneText}`] : []),
      ...(chars.length > 0 ? [`出场人物：${chars.join(' ')}`] : []),
      `运镜与时长：${movement} × ${durationSec}s（强度档：${intensityTier}，起：${startCamera} → 落：${endCamera}）`,
      `景别演化指引：${evolutionRule}`,
      ...(endAction ? [`尾帧落点姿态：${endAction}`] : []),
      ...(lighting ? [`光影延续：${lighting}`] : []),
      isStatic
        ? '尾帧约束：保持角色外貌服装与场景核心锚点连续一致，固定机位静止落点，无多余动态残影。'
        : '尾帧约束：保持角色外貌服装、核心站位关系与场景锚点连续一致，允许随运镜自然产生景别、视差与背景元素进出变化（不做死板同构图锁死），无动态残影与过程拖影。',
      ...getPromptContractLines('image', {
        propCount: propList.length,
        propNames,
        refCount,
        isGridSheet: isGridSheetContext({ ...o, camera: rawMove }),
        era: o.era || s.era || '',
        contextText: [sceneText, endAction].filter(Boolean).join(' '),
      }),
    ];
    return {
      movement,
      durationSec,
      intensityTier,
      isStatic,
      evolutionRule,
      endFrameGuidance: evolutionRule,
      startCamera,
      endCamera,
      locksPreserved,
      propNames,
      photographyParams: inferred,
      prompt: lines.join('\n'),
    };
  }

  function _escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function buildPropSheetPromptDetailed(prop, opts) {
    const p = prop && typeof prop === 'object' ? prop : { name: cleanStr(prop) };
    const o = opts && typeof opts === 'object' ? opts : {};
    const bgRaw = cleanStr(o.background ?? o.bgColor ?? p.background ?? '').toLowerCase();
    const bg = /(?:dark|charcoal|深灰|深色|黑灰)/.test(bgRaw)
      ? { key: 'dark_gray', label: '中性深灰', zh: '单一无缝中性深灰棚拍背景（高对比纯色无渐变，突出浅色与半透明道具轮廓）', en: 'neutral dark gray seamless studio backdrop' }
      : /(?:white|纯白|^白$)/.test(bgRaw)
        ? { key: 'white', label: '纯白', zh: '单一无缝纯白棚拍背景', en: 'pure white seamless studio backdrop' }
        : { key: 'neutral_light_gray', label: '中性浅灰', zh: '单一无缝中性浅灰棚拍背景（浅灰纯色无渐变，避免白色与透明道具融边）', en: 'neutral light gray seamless studio backdrop' };
    const flatAliases = (raw) => {
      if (!raw) return [];
      if (Array.isArray(raw)) return uniqueList(raw.map(stripAt).filter(Boolean));
      if (typeof raw === 'object') {
        const out = [];
        Object.keys(raw).forEach((k) => {
          out.push(stripAt(k));
          const v = raw[k];
          if (Array.isArray(v)) v.forEach((item) => out.push(stripAt(item)));
          else if (typeof v === 'string') out.push(stripAt(v));
        });
        return uniqueList(out.filter(Boolean));
      }
      return [];
    };
    const characterNames = uniqueList([...(Array.isArray(o.characterNames) ? o.characterNames : []), ...(Array.isArray(p.characterNames) ? p.characterNames : [])].map(stripAt));
    const aliases = uniqueList([...flatAliases(o.aliases), ...flatAliases(p.aliases)]);
    const placeNames = uniqueList([...(Array.isArray(o.placeNames) ? o.placeNames : []), ...(Array.isArray(p.placeNames) ? p.placeNames : [])].map(stripAt));
    const orgNames = uniqueList([...(Array.isArray(o.orgNames) ? o.orgNames : []), ...(Array.isArray(p.orgNames) ? p.orgNames : [])].map(stripAt));
    const hasExplicitList = (characterNames.length + aliases.length + placeNames.length + orgNames.length) > 0;
    const namedEntries = [
      ...characterNames.map((term) => ({ category: 'character', term })),
      ...aliases.map((term) => ({ category: 'alias', term })),
      ...placeNames.map((term) => ({ category: 'place', term })),
      ...orgNames.map((term) => ({ category: 'org', term })),
    ].sort((a, b) => b.term.length - a.term.length);
    const warnings = [];
    const strippedTerms = [];
    if (!hasExplicitList) {
      warnings.push({ code: 'PROP_SHEET_NO_ISOLATION_LIST', severity: 'warning', message: '未传入角色/别名/地点/组织名单；已启用基础隔离（自动剥离引号台词并检测疑似人名模式）' });
    }
    const labels = { character: '角色', alias: '别名', place: '地点', org: '组织' };
    const nonPersonPrefixRe = /^(?:破旧|古老|金色|银色|黑色|白色|红色|青铜|乌黑|光滑|沉重|锋利|精致|残破|崭新|神秘|透明|玻璃|纯白|深灰|浅灰|陶瓷|木质|铁质|铜质|玉石|竹制|布制|皮质|金属|塑料|青白|暗金|黄铜|玄铁|翡翠|琉璃|水晶|白玉|青玉)$/;
    const personPatternRes = [
      /(?:掌门|长老|师兄|师姐|师弟|师妹|师父|师傅|公子|小姐|少爷|夫人|老爷|大人|老板|先生|女士|总管|管事|侍卫|士兵|丫鬟|少年|少女|男子|女子|老者)/g,
      /(?:^|[，,。；;\s])([\u4e00-\u9fff]{2,3})(?:说|道|喊|笑|冷笑|低语|拿着|握着|手持|捧着|递给|交出)/g,
    ];
    const cleanField = (val, field) => {
      let out = cleanStr(val);
      out = out.replace(/[“「『"]([^”」』"\n]+)[”」』"]/g, (full, inner) => {
        const t = cleanStr(inner) || full;
        strippedTerms.push({ category: 'dialogue', term: t, field });
        warnings.push({ code: 'PROP_SHEET_DIALOGUE_STRIPPED', severity: 'warning', category: 'dialogue', term: t, field, message: `道具白模图已自动剔除引号台词「${t}」` });
        return '';
      });
      namedEntries.forEach(({ category, term }) => {
        const re = new RegExp(_escapeRegExp(term), 'gi');
        if (re.test(out)) {
          out = out.replace(re, '');
          strippedTerms.push({ category, term, field });
          warnings.push({ code: 'PROP_SHEET_PROPER_NOUN_STRIPPED', severity: 'warning', category, term, field, message: `道具白模图已剥离${labels[category] || '专有'}名词「${term}」（字段：${field}）` });
        }
      });
      out = out.replace(/[（(]\s*[)）]/g, '').replace(/[，,、；;]{2,}/g, '，').replace(/^[，,、；;\s的]+|[，,、；;\s]+$/g, '').replace(/[ \t]{2,}/g, ' ').trim();
      if (!hasExplicitList && out) {
        const matched = new Set();
        personPatternRes.forEach((pat) => {
          const re = new RegExp(pat.source, pat.flags);
          let m;
          while ((m = re.exec(out)) !== null) {
            const token = cleanStr(m[1] || m[0]);
            if (token && !nonPersonPrefixRe.test(token)) matched.add(token);
          }
        });
        const poss = field === 'name' ? /^([\u4e00-\u9fff]{2,3})的/.exec(out) : null;
        if (poss && !nonPersonPrefixRe.test(poss[1])) matched.add(poss[1]);
        matched.forEach((term) => {
          warnings.push({ code: 'PROP_SHEET_POSSIBLE_PROPER_NOUN', severity: 'warning', category: 'heuristic_person', term, field, message: `未提供名单时检测到疑似人名/称谓「${term}」` });
        });
      }
      return out;
    };
    const sanitized = {
      ...p,
      name: cleanField(p.name || p.propId || p.id || '', 'name'),
      material: cleanField(p.material || '', 'material'),
      color: cleanField(p.color || '', 'color'),
      size: cleanField(p.size || p.scale || '', 'size'),
      wear: cleanField(p.wear || p.condition || '', 'wear'),
    };
    const description = cleanField(p.description || p.notes || p.extra || '', 'description');
    if (bg.key === 'white' && /(?:白|透明|玻璃|水晶|冰|瓷白|雪|白玉|羊脂|琉璃)/.test([sanitized.name, sanitized.material, sanitized.color, description].join(' '))) {
      warnings.push({ code: 'PROP_SHEET_WHITE_BG_CONTRAST_RISK', severity: 'warning', message: '白色/浅色/透明道具使用纯白背景易融边，建议改用中性浅灰或深灰背景' });
    }
    const lock = resolvePropLock(sanitized, o);
    const propLabel = lock.name || '未命名道具';
    const lines = [
      ...(lock.block ? [lock.block] : []),
      `${bg.zh}单品静物，物体孤立悬浮无支撑面，无桌面、无台面、无地面、无倒影、无阴影、无景深虚化，标准产品摄影视角，边缘完整无裁切，比例准确，无手无人物，背景不承载叙事。道具：${propLabel}，材质${lock.material || '待填'}，颜色${lock.color || '待填'}，尺寸${lock.size || '待填'}${lock.wear ? `，磨损${lock.wear}` : ''}${description ? `，特征：${description}` : ''}。${bg.en}, no text, no watermark, no tabletop, no floor, no shadow, no reflection, no bokeh.`,
    ];
    return { prompt: lines.join('\n'), lock, background: bg.key, backgroundLabel: bg.label, baselineIsolationOnly: !hasExplicitList, warnings, strippedTerms };
  }

  function validateSceneSheetPrompt(prompt = '') {
    const text = cleanStr(prompt);
    const issues = [];
    if (!/无人物|空场景|没有任何人物/.test(text)) {
      issues.push({ code: 'scene_sheet_not_empty', severity: 'error', message: '场景设定图缺少「无人物/空场景」声明' });
    }
    const layers = ['前景', '中景', '后景', '出入口'].filter((k) => text.includes(k));
    if (layers.length < 3) {
      issues.push({ code: 'scene_sheet_layers', severity: 'warning', message: `场景设定图前/中/后景/出入口仅覆盖 ${layers.length}/4` });
    }
    if (/(男子|女子|少年|少女|老人|路人)(站|走|坐|跑)/.test(text)) {
      issues.push({ code: 'scene_sheet_person_action', severity: 'warning', message: '场景设定图疑似混入人物动作' });
    }
    return { ok: !issues.some((i) => i.severity === 'error'), layers, issues };
  }

  function markShotStaleOnActionChange(prevShot = {}, nextShot = {}) {
    const changed = cleanStr(prevShot.action) !== cleanStr(nextShot.action)
      || cleanStr(prevShot.dialogue) !== cleanStr(nextShot.dialogue);
    if (!changed) return { ...nextShot, stale: Boolean(nextShot.stale), staleFields: nextShot.staleFields || [] };
    return {
      ...nextShot,
      stale: true,
      staleFields: ['image_prompt', 'video_prompt', 'sfx'],
      actionHash: computeLockHash(cleanStr(nextShot.action) + '|' + cleanStr(nextShot.dialogue)),
    };
  }

  function timeBucketOf(timeOfDay = '') {
    const s = cleanStr(timeOfDay);
    if (/(?:天黑后|入夜|夜晚|夜里|深夜|午夜|半夜|夜幕|凌晨|^夜$)/.test(s)) return 'NIGHT';
    if (/(?:傍晚|黄昏|日落|天黑前|暮色)/.test(s)) return 'DUSK';
    if (/(?:清晨|破晓|黎明|晨光|晓)/.test(s)) return 'DAWN';
    return 'DAY';
  }

  const _WARDROBE_PHRASE_RE = /(?:短打|长衫|长袍|长褂|袍子|长裤|短裤|裤子|裙|衣衫|衣裳|上衣|外衣|衫|褂|甲胄|铠甲|披风|斗篷|大衣|风衣|外套|马甲|坎肩|背心|围裙|腰带|束带|僧衣|道袍|校服|制服|西装|衬衫|布鞋|草鞋|皮靴|靴子|鞋履|冠帽|帽子|头巾|手套|赤裸上半身|赤裸上身|赤膊|光着膀子|光膀子|坦胸)/;
  function deriveWardrobeFromLock(lockText = '') {
    const clauses = cleanStr(lockText).split(/[，,；;。]+/).map(cleanStr).filter(Boolean);
    return uniqueList(clauses.filter((c) => _WARDROBE_PHRASE_RE.test(c))).join('、');
  }

  const _PROP_LEXICON = Object.freeze([
    ['破陶盆', ['破旧陶盆', '破陶盆', '陶盆', '破盆']],
    ['铁碗', ['铁制大碗', '铁大碗', '铁碗']],
    ['水缸', ['巨大水缸', '大水缸', '水缸']],
    ['水桶', ['大水桶', '水桶']],
    ['扁担', ['扁担']],
    ['油灯', ['煤油灯', '油灯']],
    ['灯笼', ['灯笼']],
    ['铁索', ['铁索', '铁链']],
    ['绳索', ['绳索', '麻绳']],
    ['匕首', ['匕首']],
    ['令牌', ['令牌']],
    ['玉佩', ['玉佩']],
    ['账册', ['账册', '账本']],
    ['钥匙', ['钥匙']],
    ['锄头', ['锄头']],
    ['斧头', ['斧头']],
    ['铜盆', ['铜盆']],
    ['瓷碗', ['瓷碗']],
    ['木碗', ['木碗']],
    ['酒壶', ['酒壶']],
    ['茶壶', ['茶壶']],
    ['木箱', ['木箱']],
    ['包袱', ['包袱']],
    ['雨伞', ['雨伞', '油纸伞']],
    ['拐杖', ['拐杖']],
    ['竹篙', ['竹篙']],
    ['宝剑', ['宝剑', '长剑']],
    ['短刀', ['短刀']],
    ['玉简', ['玉简']],
    ['符箓', ['符箓']],
    ['古匣', ['造化古匣', '古匣']],
  ]);
  const _PROP_MATERIAL_RE = /(黑陶|青瓷|陶|瓷|铁制|生铁|熟铁|铁|青铜|铜|木|竹|石|玉|金|银|布|麻|皮)/;
  const _PROP_COLOR_RE = /(黑乎乎|漆黑|黝黑|黑|灰|青灰|青|白|朱红|红|昏黄|黄|金|银|棕|褐|绿|蓝)/;
  const _PROP_SIZE_RE = /(巨大|庞大|硕大|一人高|大|小)/;
  const _PROP_WEAR_RE = /(破旧|陈旧|生锈|锈蚀|裂纹|缺口|压弯|破|旧)/;
  function extractPropsFromText(text = '') {
    const src = cleanStr(text);
    if (!src) return [];
    const found = new Map();
    for (const [name, aliases] of _PROP_LEXICON) {
      for (const alias of aliases) {
        let from = 0;
        for (;;) {
          const idx = src.indexOf(alias, from);
          if (idx < 0) break;
          from = idx + alias.length;
          const before = src.slice(Math.max(0, idx - 8), idx).split(/[，。！？；：、\s]/).pop() || '';
          const after = src.slice(idx + alias.length, idx + alias.length + 4);
          const windowText = `${before}${alias}`;
          const rec = found.get(name) || { name, material: '', color: '', size: '', wear: '', firstIndex: idx };
          rec.firstIndex = Math.min(rec.firstIndex, idx);
          if (!rec.material) rec.material = (_PROP_MATERIAL_RE.exec(windowText) || [])[1] || '';
          if (rec.material === '铁制') rec.material = '铁';
          if (!rec.color) rec.color = (_PROP_COLOR_RE.exec(before) || [])[1] || '';
          if (!rec.size) rec.size = (_PROP_SIZE_RE.exec(windowText) || [])[1] || '';
          if (!rec.wear) rec.wear = (_PROP_WEAR_RE.exec(`${before}${after}`) || [])[1] || '';
          found.set(name, rec);
        }
      }
    }
    return [...found.values()]
      .sort((a, b) => a.firstIndex - b.firstIndex)
      .map(({ firstIndex, ...rest }) => rest);
  }

  function mergePropRecords(records = []) {
    const byName = new Map();
    for (const r of records || []) {
      if (!r || !cleanStr(r.name)) continue;
      const name = stripAt(r.name);
      const cur = byName.get(name) || { name, material: '', color: '', size: '', wear: '' };
      for (const f of ['material', 'color', 'size', 'wear']) {
        if (!cur[f] && cleanStr(r[f])) cur[f] = cleanStr(r[f]);
      }
      byName.set(name, cur);
    }
    return [...byName.values()];
  }

  function _formatAnchors(raw) {
    if (Array.isArray(raw)) return uniqueList(raw).join('、');
    return cleanStr(raw);
  }

  function _buildOutfitSummaryFromWardrobe(outfit, version) {
    if (!outfit || typeof outfit !== 'object') return '';
    let fields = outfit.fields || {};
    let verNum = outfit.currentVersion || null;
    if (Array.isArray(outfit.history) && outfit.history.length > 0) {
      const targetVer = version != null ? Number(version) : Number(outfit.currentVersion || 0);
      const snap = outfit.history.find((s) => Number(s.version) === targetVer)
        || outfit.history[outfit.history.length - 1];
      if (snap) {
        fields = snap.fields || fields;
        verNum = snap.version || verNum;
      }
    }
    const parts = [];
    if (outfit.name) parts.push(verNum ? `${outfit.name} v${verNum}` : cleanStr(outfit.name));
    if (cleanStr(fields.clothing)) parts.push(`服装:${cleanStr(fields.clothing)}`);
    if (cleanStr(fields.hair)) parts.push(`发型:${cleanStr(fields.hair)}`);
    if (cleanStr(fields.accessories)) parts.push(`配饰:${cleanStr(fields.accessories)}`);
    if (cleanStr(fields.makeup)) parts.push(`妆容:${cleanStr(fields.makeup)}`);
    if (cleanStr(fields.shoes)) parts.push(`鞋履:${cleanStr(fields.shoes)}`);
    if (Array.isArray(fields.palette) && fields.palette.length > 0) {
      parts.push(`色调:${uniqueList(fields.palette).join('/')}`);
    }
    if (!parts.length && cleanStr(fields.extraPrompt)) parts.push(cleanStr(fields.extraPrompt));
    return parts.join('，');
  }

  function _findCharacterRecord(ref, context = {}) {
    if (ref && typeof ref === 'object') return ref;
    const key = normKey(ref);
    if (!key) return null;
    const lists = [];
    if (Array.isArray(context.characterCards)) lists.push(...context.characterCards);
    if (Array.isArray(context.characters)) lists.push(...context.characters);
    if (Array.isArray(context.manifest?.characters)) lists.push(...context.manifest.characters);
    if (Array.isArray(context.nodes)) lists.push(...context.nodes.filter((n) => n && n.type === 'character_card'));
    for (const item of lists) {
      if (!item || typeof item !== 'object') continue;
      const candidates = [
        item.name, item.characterId, item.id, item.slotTag,
        item.data?.slotTag, item.data?.name,
        item.title ? cleanStr(item.title).replace(/\s*[·\-]\s*角色卡.*$/, '') : '',
        ...(Array.isArray(item.aliases) ? item.aliases : []),
        ...(Array.isArray(item.data?.aliases) ? item.data.aliases : []),
      ].map(normKey).filter(Boolean);
      if (candidates.includes(key)) return item;
    }
    if (context.wardrobeState && context.wardrobeState.characters) {
      for (const entry of Object.values(context.wardrobeState.characters)) {
        if (!entry) continue;
        if (normKey(entry.name) === key || normKey(entry.characterId) === key) return entry;
      }
    }
    return null;
  }

  function _findWardrobeCharacter(ref, keyName, context = {}) {
    const ws = context.wardrobeState;
    if (!ws || !ws.characters || typeof ws.characters !== 'object') return null;
    const targetKeys = uniqueList([normKey(ref), normKey(keyName)].filter(Boolean));
    for (const entry of Object.values(ws.characters)) {
      if (!entry) continue;
      const ek = [normKey(entry.characterId), normKey(entry.name)].filter(Boolean);
      if (ek.some((k) => targetKeys.includes(k))) return entry;
    }
    return null;
  }

  function _findSceneRecord(ref, context = {}) {
    if (ref && typeof ref === 'object') return ref;
    const key = normKey(ref);
    if (!key) return null;
    const lists = [];
    if (context.scene && typeof context.scene === 'object') lists.push(context.scene);
    if (context.sceneBible && typeof context.sceneBible === 'object') {
      if (Array.isArray(context.sceneBible)) lists.push(...context.sceneBible);
      else lists.push(context.sceneBible);
    }
    if (context.sceneInfo && typeof context.sceneInfo === 'object') lists.push(context.sceneInfo);
    if (Array.isArray(context.sceneCards)) lists.push(...context.sceneCards);
    if (Array.isArray(context.scenes)) lists.push(...context.scenes);
    if (Array.isArray(context.manifest?.scenes)) lists.push(...context.manifest.scenes);
    if (Array.isArray(context.nodes)) lists.push(...context.nodes.filter((n) => n && n.type === 'scene_card'));
    const matches = lists.filter((item) => {
      if (!item || typeof item !== 'object') return false;
      const candidates = [
        item.name, item.location, item.sceneId, item.id, item.slotTag,
        item.data?.slotTag, item.data?.location, item.data?.name,
        item.title ? cleanStr(item.title).replace(/\s*[·\-]\s*场景卡.*$/, '') : '',
      ].map(normKey).filter(Boolean);
      return candidates.includes(key)
        || candidates.some((c) => key.startsWith(`${c}·`) || key.startsWith(`${c}・`));
    });
    if (matches.length <= 1) return matches[0] || null;
    const shotTime = cleanStr(context.sceneTimeOfDay || '');
    if (shotTime) {
      const bucket = timeBucketOf(shotTime);
      const exact = matches.find((item) => timeBucketOf(item.timeOfDay ?? item.time ?? item.data?.timeOfDay ?? '') === bucket);
      if (exact) return exact;
    }
    return matches[0];
  }

  function resolveCharacterLock(refOrObj, context = {}) {
    const card = _findCharacterRecord(refOrObj, context);
    const rawName = typeof refOrObj === 'string'
      ? stripAt(refOrObj)
      : stripAt(
        refOrObj?.name || refOrObj?.data?.slotTag || refOrObj?.slotTag
        || (refOrObj?.title ? cleanStr(refOrObj.title).replace(/\s*[·\-]\s*角色卡.*$/, '') : '')
        || refOrObj?.characterId || refOrObj?.id || ''
      );
    const name = stripAt(
      card?.name || card?.data?.slotTag || card?.slotTag
      || (card?.title ? cleanStr(card.title).replace(/\s*[·\-]\s*角色卡.*$/, '') : '')
      || rawName
    );
    const wardrobeChar = _findWardrobeCharacter(card?.characterId || card?.id || rawName, name, context);
    const lockText = cleanStr(card?.lock ?? card?.data?.lock ?? '');
    let age = cleanStr(
      card?.age ?? card?.data?.age ?? card?.lockChecklist?.age ?? card?.data?.lockChecklist?.age ?? wardrobeChar?.age ?? ''
    );
    if (/^\d{1,3}$/.test(age)) age = `${age}岁`;
    if (!age && lockText) {
      const m = /(\d{1,3}|[一二三四五六七八九十]{1,3})\s*岁/.exec(lockText);
      if (m) age = `${m[1]}岁`;
      else if (/(?:老年|老者|老人)/.test(lockText)) age = '老年';
      else if (/(?:中年|壮年|粗壮汉子)/.test(lockText)) age = '中年';
      else if (/(?:少年|少女)/.test(lockText)) age = '少年';
      else if (/(?:青年|年轻)/.test(lockText)) age = '青年';
    }
    if (!age) age = cleanStr(card?.ageBand ?? card?.data?.ageBand ?? '');
    const lockedTraitsSource = Array.isArray(wardrobeChar?.traits)
      ? wardrobeChar.traits
      : (Array.isArray(card?.traits) ? card.traits : []);
    const lockedTraitTags = lockedTraitsSource
      .filter((t) => t && t.locked !== false && (t.promptTag || t.label))
      .map((t) => cleanStr(t.promptTag || t.label))
      .filter(Boolean);
    const rawAppearance = cleanStr(
      card?.appearance ?? card?.data?.appearance ?? card?.lockChecklist?.appearance ?? card?.data?.lockChecklist?.appearance ?? ''
    ) || lockText || cleanStr(card?.description ?? card?.data?.description ?? '');
    const appearanceParts = uniqueList([
      ...(rawAppearance ? [rawAppearance] : []),
      ...lockedTraitTags.filter((tag) => !rawAppearance.includes(tag)),
    ]);
    const appearance = appearanceParts.join('，');
    let outfit = '';
    const shotId = cleanStr(context.shotId || '');
    const shotBinding = shotId && context.wardrobeState?.shotBindings?.[shotId];
    if (
      wardrobeChar && shotBinding
      && (normKey(shotBinding.characterId) === normKey(wardrobeChar.characterId) || normKey(shotBinding.characterName) === normKey(wardrobeChar.name))
      && Array.isArray(wardrobeChar.outfits)
    ) {
      const bound = wardrobeChar.outfits.find((o) => o.outfitId === shotBinding.outfitId);
      if (bound) outfit = _buildOutfitSummaryFromWardrobe(bound, shotBinding.version);
    }
    if (!outfit && wardrobeChar && Array.isArray(wardrobeChar.outfits) && wardrobeChar.outfits.length > 0) {
      const active = wardrobeChar.activeOutfitId
        ? wardrobeChar.outfits.find((o) => o.outfitId === wardrobeChar.activeOutfitId)
        : wardrobeChar.outfits[0];
      if (active) outfit = _buildOutfitSummaryFromWardrobe(active, wardrobeChar.activeVersion);
    }
    if (!outfit) {
      outfit = cleanStr(
        card?.outfit ?? card?.costume ?? card?.data?.outfit ?? card?.lockChecklist?.outfit ?? card?.data?.lockChecklist?.outfit ?? ''
      );
    }
    if (!outfit) {
      const wardrobeRaw = card?.wardrobe ?? card?.data?.wardrobe;
      outfit = cleanStr(Array.isArray(wardrobeRaw) ? wardrobeRaw.join('、') : wardrobeRaw)
        || deriveWardrobeFromLock(lockText)
        || cleanStr(context.shotStyling ?? '');
    }
    const missingFields = [];
    if (!age) missingFields.push({ code: 'missing_character_age', field: 'age', entity: name || '未命名角色', message: `角色「${name || '未命名角色'}」缺少年龄锁定值（保持待填，未编造默认值）` });
    if (!appearance) missingFields.push({ code: 'missing_character_appearance', field: 'appearance', entity: name || '未命名角色', message: `角色「${name || '未命名角色'}」缺少外观/不可变特征锁定值（保持待填，未编造默认值）` });
    if (!outfit) missingFields.push({ code: 'missing_character_outfit', field: 'outfit', entity: name || '未命名角色', message: `角色「${name || '未命名角色'}」缺少服装/造型锁定值（保持待填，未编造默认值）` });
    const lockHash = computeLockHash(`CHAR|${name}|age=${age}|appearance=${appearance}|outfit=${outfit}`);
    const block = name
      ? `[[CHAR_LOCK: ${name} | 年龄:${age || '待填'} | 外观:${appearance || '待填'} | 服装:${outfit || '待填'} | fp=${lockHash}]]`
      : '';
    return { entityType: 'character', name, age, appearance, lockedTraits: lockedTraitTags, outfit, missingFields, complete: missingFields.length === 0, lockHash, block };
  }

  function resolveSceneLock(refOrObj, context = {}) {
    const card = _findSceneRecord(refOrObj, context);
    const rawName = typeof refOrObj === 'string'
      ? stripAt(refOrObj)
      : stripAt(
        refOrObj?.name || refOrObj?.location || refOrObj?.data?.slotTag || refOrObj?.slotTag
        || (refOrObj?.title ? cleanStr(refOrObj.title).replace(/\s*[·\-]\s*场景卡.*$/, '') : '')
        || ''
      );
    const name = stripAt(
      card?.name || card?.data?.name || card?.data?.slotTag || card?.slotTag
      || (card?.title ? cleanStr(card.title).replace(/\s*[·\-]\s*场景卡.*$/, '') : '')
      || rawName
    );
    const location = cleanStr(
      card?.location ?? card?.data?.location ?? card?.data?.lockChecklist?.layout ?? card?.lockChecklist?.layout
      ?? card?.data?.slotTag ?? card?.slotTag ?? rawName ?? name ?? ''
    );
    const cardTimeOfDay = cleanStr(
      card?.timeOfDay ?? card?.time ?? card?.data?.timeOfDay ?? card?.data?.time
      ?? card?.data?.lockChecklist?.timeOfDay ?? card?.lockChecklist?.timeOfDay ?? ''
    );
    const shotTimeOfDay = cleanStr(context.sceneTimeOfDay ?? '');
    const preferShot = context.preferShotTimeOfDay !== false;
    const timeOfDay = (preferShot && shotTimeOfDay) ? shotTimeOfDay : (cardTimeOfDay || shotTimeOfDay);
    const warnings = [];
    if (shotTimeOfDay && cardTimeOfDay && timeBucketOf(shotTimeOfDay) !== timeBucketOf(cardTimeOfDay)) {
      warnings.push({
        code: 'scene_time_conflict', field: 'timeOfDay', entity: name || location || '场景',
        message: `场景「${name || location}」卡片时间「${cardTimeOfDay}」与本镜时间「${shotTimeOfDay}」冲突，已按本镜时间锁定，建议拆分时段变体场景卡`,
        cardTimeOfDay, shotTimeOfDay,
      });
    }
    const sceneLockText = cleanStr(card?.lock ?? card?.data?.lock ?? '');
    let anchors = _formatAnchors(
      card?.anchors ?? card?.data?.anchors ?? card?.data?.lockChecklist?.anchors ?? card?.lockChecklist?.anchors ?? context.sceneAnchor ?? ''
    );
    if (!anchors && sceneLockText) {
      const m = /(?:空镜)?锚点\s*[：:]\s*([^\n。]+)/.exec(sceneLockText);
      if (m) anchors = uniqueList(m[1].split(/[/、，,]+/)).join('、');
    }
    const lighting = cleanStr(card?.lighting ?? card?.data?.lighting ?? context.sceneLighting ?? '');
    const missingFields = [];
    if (!location) missingFields.push({ code: 'missing_scene_location', field: 'location', entity: name || '未命名场景', message: `场景「${name || '未命名场景'}」缺少地点锁定值（保持待填，未编造默认值）` });
    if (!timeOfDay) missingFields.push({ code: 'missing_scene_time', field: 'timeOfDay', entity: name || '未命名场景', message: `场景「${name || '未命名场景'}」缺少时间锁定值（保持待填，未编造默认值）` });
    if (!anchors) missingFields.push({ code: 'missing_scene_anchors', field: 'anchors', entity: name || '未命名场景', message: `场景「${name || '未命名场景'}」缺少关键锚点锁定值（保持待填，未编造默认值）` });
    const label = name || location;
    const canonical = `SCENE|${label}|location=${location}|time=${timeOfDay}|anchors=${anchors}${lighting ? `|lighting=${lighting}` : ''}`;
    const lockHash = computeLockHash(canonical);
    const block = label || location || timeOfDay || anchors
      ? `[[SCENE_LOCK: ${label || '未填场景'} | 地点:${location || '待填'} | 时间:${timeOfDay || '待填'} | 锚点:${anchors || '待填'} | fp=${lockHash}]]`
      : '';
    return { entityType: 'scene', name: label, location, timeOfDay, anchors, lighting, warnings, missingFields, complete: missingFields.length === 0, lockHash, block };
  }

  function validateImagePromptLocks(imagePrompt = '', opts = {}) {
    const prompt = cleanStr(imagePrompt);
    const charInputs = Array.isArray(opts.characters) ? opts.characters : [];
    const seen = new Set();
    const resolvedChars = [];
    for (const ch of charInputs) {
      const lock = resolveCharacterLock(ch, opts);
      const key = normKey(lock.name);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      resolvedChars.push(lock);
    }
    const resolvedScene = opts.scene ? resolveSceneLock(opts.scene, opts) : null;
    const missing = [];
    const checkedItems = [];
    for (const ch of resolvedChars) {
      if (!ch.block || !prompt.includes(ch.block)) {
        missing.push({ code: 'unapplied_character_lock', field: 'char_lock', entity: ch.name, message: `image_prompt 缺少角色「${ch.name}」的 [[CHAR_LOCK]] 锁定块或指纹不一致` });
      }
      if (!ch.age) missing.push(...ch.missingFields.filter((m) => m.field === 'age'));
      else if (!prompt.includes(ch.age)) missing.push({ code: 'missing_character_age_in_prompt', field: 'age', entity: ch.name, message: `image_prompt 未带入角色「${ch.name}」年龄：${ch.age}` });
      else checkedItems.push({ entity: ch.name, field: 'age', ok: true });
      if (!ch.appearance) missing.push(...ch.missingFields.filter((m) => m.field === 'appearance'));
      else if (!prompt.includes(ch.appearance)) missing.push({ code: 'missing_character_appearance_in_prompt', field: 'appearance', entity: ch.name, message: `image_prompt 未带入角色「${ch.name}」外观/不可变特征：${ch.appearance}` });
      else checkedItems.push({ entity: ch.name, field: 'appearance', ok: true });
      if (!ch.outfit) missing.push(...ch.missingFields.filter((m) => m.field === 'outfit'));
      else if (!prompt.includes(ch.outfit)) missing.push({ code: 'missing_character_outfit_in_prompt', field: 'outfit', entity: ch.name, message: `image_prompt 未带入角色「${ch.name}」服装/造型：${ch.outfit}` });
      else checkedItems.push({ entity: ch.name, field: 'outfit', ok: true });
    }
    if (resolvedScene) {
      if (!resolvedScene.block || !prompt.includes(resolvedScene.block)) {
        missing.push({ code: 'unapplied_scene_lock', field: 'scene_lock', entity: resolvedScene.name || '场景', message: `image_prompt 缺少场景「${resolvedScene.name || '场景'}」的 [[SCENE_LOCK]] 锁定块或指纹不一致` });
      }
      if (!resolvedScene.location) missing.push(...resolvedScene.missingFields.filter((m) => m.field === 'location'));
      else if (!prompt.includes(resolvedScene.location)) missing.push({ code: 'missing_scene_location_in_prompt', field: 'location', entity: resolvedScene.name, message: `image_prompt 未带入场景地点：${resolvedScene.location}` });
      else checkedItems.push({ entity: resolvedScene.name, field: 'location', ok: true });
      if (!resolvedScene.timeOfDay) missing.push(...resolvedScene.missingFields.filter((m) => m.field === 'timeOfDay'));
      else if (!prompt.includes(resolvedScene.timeOfDay)) missing.push({ code: 'missing_scene_time_in_prompt', field: 'timeOfDay', entity: resolvedScene.name, message: `image_prompt 未带入场景时间：${resolvedScene.timeOfDay}` });
      else checkedItems.push({ entity: resolvedScene.name, field: 'timeOfDay', ok: true });
      if (!resolvedScene.anchors) missing.push(...resolvedScene.missingFields.filter((m) => m.field === 'anchors'));
      else if (!prompt.includes(resolvedScene.anchors)) missing.push({ code: 'missing_scene_anchors_in_prompt', field: 'anchors', entity: resolvedScene.name, message: `image_prompt 未带入场景关键锚点：${resolvedScene.anchors}` });
      else checkedItems.push({ entity: resolvedScene.name, field: 'anchors', ok: true });
    }
    const propInputs = mergePropRecords(
      (Array.isArray(opts.props) ? opts.props : (Array.isArray(opts.manifest?.props) ? opts.manifest.props : []))
        .map((pr) => (typeof pr === 'string' ? { name: pr } : pr))
    );
    const resolvedProps = [];
    for (const pr of propInputs) {
      const lock = resolvePropLock(pr, opts);
      if (!lock.name) continue;
      resolvedProps.push(lock);
      if (!prompt.includes(lock.block)) missing.push({ code: 'unapplied_prop_lock', field: 'prop_lock', entity: lock.name, message: `image_prompt 缺少道具「${lock.name}」的 [[PROP_LOCK]] 锁定块` });
      else checkedItems.push({ entity: lock.name, field: 'prop_lock', ok: true });
      if (opts.strictPropFields === true) missing.push(...lock.missingFields);
    }
    if (opts.sceneSheet) {
      const sheet = validateSceneSheetPrompt(prompt);
      for (const i of sheet.issues) if (i.severity === 'error') missing.push({ code: i.code, field: 'scene_sheet', entity: resolvedScene?.name || '场景', message: i.message });
    }
    const totalChecks = resolvedChars.length * 3 + (resolvedScene ? 3 : 0) + propInputs.length;
    const passedChecks = checkedItems.length;
    const consistencyScore = totalChecks > 0 ? Math.round((passedChecks / totalChecks) * 100) : 100;
    const hasCharacterLock = /\[\[CHAR_LOCK:[\s\S]*?\]\]/i.test(prompt);
    const hasSceneLock = /\[\[SCENE_LOCK:[\s\S]*?\]\]/i.test(prompt);
    const sortedCharHashes = [...resolvedChars].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')).map((c) => `${c.name}:${c.lockHash}`);
    const sortedPropHashes = [...resolvedProps].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')).map((p) => `${p.name}:${p.lockHash}`);
    const lockHash = computeLockHash([
      resolvedScene ? `S:${resolvedScene.name}:${resolvedScene.lockHash}` : 'S:',
      ...sortedCharHashes.map((h) => `C:${h}`),
      ...sortedPropHashes.map((h) => `P:${h}`),
    ].join('|'));
    const contractValidation = validatePromptContracts(prompt, {
      kind: opts.contractKind || 'image',
      ...(opts.propLocks !== undefined ? { propLocks: opts.propLocks } : {}),
      ...(opts.props !== undefined ? { props: opts.props } : {}),
      ...(opts.propCount !== undefined ? { propCount: opts.propCount } : {}),
      ...(opts.hasProps !== undefined ? { hasProps: opts.hasProps } : {}),
      ...(opts.refCount !== undefined ? { refCount: opts.refCount } : {}),
      ...(opts.referenceImages !== undefined ? { referenceImages: opts.referenceImages } : {}),
      ...(opts.refSlots !== undefined ? { refSlots: opts.refSlots } : {}),
      ...(opts.isGridSheet !== undefined ? { isGridSheet: opts.isGridSheet } : {}),
      ...(opts.sheetType !== undefined ? { sheetType: opts.sheetType } : {}),
      ...(opts.era !== undefined ? { era: opts.era } : {}),
    });
    const locksOk = missing.length === 0;
    const contractsOk = contractValidation.ok;
    return {
      ok: locksOk, locksOk, contractsOk, allOk: locksOk && contractsOk,
      consistencyScore, totalChecks, passedChecks,
      hasCharacterLock, hasSceneLock, lockHash,
      missing, warnings: [...missing, ...contractValidation.warnings],
      contractValidation, contractWarnings: contractValidation.warnings,
    };
  }

  function composeLockedImagePrompt(basePrompt = '', opts = {}) {
    const rawBase = stripImagePromptLocks(basePrompt);
    const charInputs = Array.isArray(opts.characters) ? opts.characters : [];
    const seenCharKeys = new Set();
    const characterLocks = [];
    for (const ch of charInputs) {
      const lock = resolveCharacterLock(ch, opts);
      const key = normKey(lock.name);
      if (!key || seenCharKeys.has(key)) continue;
      seenCharKeys.add(key);
      characterLocks.push(lock);
    }
    const sceneLock = opts.scene ? resolveSceneLock(opts.scene, opts) : null;
    const propInputs = Array.isArray(opts.props) ? opts.props : (Array.isArray(opts.manifest?.props) ? opts.manifest.props : []);
    const propLocks = mergePropRecords(propInputs.map((pr) => (typeof pr === 'string' ? { name: pr } : pr)))
      .map((pr) => resolvePropLock(pr, opts)).filter((pr) => pr.name);
    const lockBlocks = [
      ...(sceneLock && sceneLock.block ? [sceneLock.block] : []),
      ...characterLocks.map((c) => c.block).filter(Boolean),
      ...propLocks.map((pr) => pr.block).filter(Boolean),
    ];
    let image_prompt = rawBase;
    if (lockBlocks.length > 0) {
      const headerRegex = /^(\[首帧静态画面\s*\/\s*image_prompt\][^\n]*)/;
      if (headerRegex.test(rawBase)) image_prompt = rawBase.replace(headerRegex, `$1\n${lockBlocks.join('\n')}`);
      else if (rawBase) image_prompt = `${lockBlocks.join('\n')}\n${rawBase}`;
      else image_prompt = lockBlocks.join('\n');
    }
    const sortedCharHashes = [...characterLocks].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')).map((c) => `${c.name}:${c.lockHash}`);
    const sortedPropHashes = [...propLocks].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')).map((p) => `${p.name}:${p.lockHash}`);
    const lockHash = computeLockHash([
      sceneLock ? `S:${sceneLock.name}:${sceneLock.lockHash}` : 'S:',
      ...sortedCharHashes.map((h) => `C:${h}`),
      ...sortedPropHashes.map((h) => `P:${h}`),
    ].join('|'));
    const warnings = [
      ...(sceneLock ? sceneLock.missingFields : []),
      ...(sceneLock?.warnings || []),
      ...characterLocks.flatMap((c) => c.missingFields),
      ...propLocks.flatMap((p) => p.missingFields),
    ];
    const validation = validateImagePromptLocks(image_prompt, { ...opts, characters: charInputs, scene: opts.scene || null });
    return { image_prompt, characterLocks, sceneLock, propLocks, lockHash, warnings, validation };
  }

  function checkCrossShotLockConsistency(shotLockResults = []) {
    const byCharacter = {};
    const byScene = {};
    const byProp = {};
    const drifts = [];
    shotLockResults.forEach((res, idx) => {
      const shotLabel = res.shotId || `shot_${idx + 1}`;
      for (const ch of (res.characterLocks || [])) {
        const key = normKey(ch.name);
        if (!key) continue;
        if (!byCharacter[key]) byCharacter[key] = { name: ch.name, lockHash: ch.lockHash, block: ch.block, shots: [shotLabel] };
        else {
          byCharacter[key].shots.push(shotLabel);
          if (byCharacter[key].lockHash !== ch.lockHash || byCharacter[key].block !== ch.block) {
            drifts.push({ entityType: 'character', name: ch.name, shot: shotLabel, expectedHash: byCharacter[key].lockHash, actualHash: ch.lockHash, message: `角色「${ch.name}」在 ${shotLabel} 中的锁定指纹发生漂移（${byCharacter[key].lockHash} -> ${ch.lockHash}）` });
          }
        }
      }
      for (const pr of (res.propLocks || [])) {
        const key = normKey(pr.name);
        if (!key) continue;
        if (!byProp[key]) byProp[key] = { name: pr.name, lockHash: pr.lockHash, block: pr.block, shots: [shotLabel] };
        else {
          byProp[key].shots.push(shotLabel);
          if (byProp[key].lockHash !== pr.lockHash || byProp[key].block !== pr.block) {
            drifts.push({ entityType: 'prop', name: pr.name, shot: shotLabel, expectedHash: byProp[key].lockHash, actualHash: pr.lockHash, message: `道具「${pr.name}」在 ${shotLabel} 中的锁定指纹发生漂移（${byProp[key].lockHash} -> ${pr.lockHash}）` });
          }
        }
      }
      if (res.sceneLock && res.sceneLock.name) {
        const key = `${normKey(res.sceneLock.name)}|${timeBucketOf(res.sceneLock.timeOfDay || '')}`;
        if (!byScene[key]) byScene[key] = { name: res.sceneLock.name, lockHash: res.sceneLock.lockHash, block: res.sceneLock.block, shots: [shotLabel] };
        else {
          byScene[key].shots.push(shotLabel);
          if (byScene[key].lockHash !== res.sceneLock.lockHash || byScene[key].block !== res.sceneLock.block) {
            drifts.push({ entityType: 'scene', name: res.sceneLock.name, shot: shotLabel, expectedHash: byScene[key].lockHash, actualHash: res.sceneLock.lockHash, message: `场景「${res.sceneLock.name}」在 ${shotLabel} 中的锁定指纹发生漂移（${byScene[key].lockHash} -> ${res.sceneLock.lockHash}）` });
          }
        }
      }
    });
    return { consistent: drifts.length === 0, drifts, byCharacter, byScene, byProp };
  }

  // Mirrors src/core/protocolPromptCompiler.js (SSOT)
  const _PPC_LEFT_BOUNDARY_RE = /^$|[\s,，。；;！!？?：:、（）()「」『』“”"'@与和及跟由让被向朝对把给将替为从找见看望陪拉扶拦追随等着过]/;
  const _PPC_RIGHT_BOUNDARY_RE = /^$|[\s,，。；;！!？?：:、（）()「」『』“”"'的在正已刚将把被向朝对与和及跟也又还只就都却仍并从于到去来坐站立蹲跪跑走停转伸抬低皱眨张闭微轻猛突忽缓制冷沉淡默笑说道问答喊叫推拉拿握抱盯看望转身点头摇头嘴手眼脸眉身旁身后身边面前手里手中手上心中离退进出起落回开关]/;
  const _PPC_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const SEEDANCE_BLOCK_ORDER = Object.freeze([
    Object.freeze({ index: 1, key: 'scene_bg', label: '场景背景', optional: false }),
    Object.freeze({ index: 2, key: 'active_refs', label: '激活参考', optional: true }),
    Object.freeze({ index: 3, key: 'shoot_mode', label: '拍摄模式', optional: false }),
    Object.freeze({ index: 4, key: 'spatial_geo', label: '空间地理', optional: true }),
    Object.freeze({ index: 5, key: 'opening_state', label: '开场状态', optional: false }),
    Object.freeze({ index: 6, key: 'optics', label: '光学镜头', optional: true }),
    Object.freeze({ index: 7, key: 'style', label: '风格', optional: true }),
    Object.freeze({ index: 8, key: 'camera_move', label: '运镜', optional: false }),
    Object.freeze({ index: 9, key: 'action_timeline', label: '动作时间轴', optional: false }),
    Object.freeze({ index: 10, key: 'lighting', label: '光照', optional: false }),
    Object.freeze({ index: 11, key: 'physics', label: '物理', optional: true }),
    Object.freeze({ index: 12, key: 'audio', label: '音频', optional: false }),
    Object.freeze({ index: 13, key: 'positive_locks', label: '正向锁定', optional: false }),
  ]);
  const SEEDANCE_CAMERA_NON_INHERIT_LINE = '机位角度不继承——场景参考仅提供环境与空间结构，机位与构图由提示词独立指定。';
  const SEEDANCE_REF_SCOPE_LINE = '图片与视频参考仅约束主体身份与外观结构，不接管构图、裁切与机位角度。';
  const H3_TASK_TYPES = Object.freeze([
    'keyframe completion',
    'reference generation',
    'video editing',
    'video continuation',
    'audio reuse',
    'audio reference',
  ]);
  const H3_RETENTION_TERMS = Object.freeze({
    visual: Object.freeze(['fully_preserved', 'partially_preserved', 'attribute_transfer', 'weak_reference']),
    audio: Object.freeze(['fully_copy', 'partially_copy', 'reference', 'weak_reference']),
  });
  const H3_CAMERA_MOVEMENTS = Object.freeze({
    zoom_in: 'Zoom In', zoom_out: 'Zoom Out',
    push_in: 'Push In', push: 'Push In',
    pull_out: 'Pull Out', pull: 'Pull Out',
    truck_left: 'Truck Left', truck_right: 'Truck Right',
    pedestal_up: 'Pedestal Up', pedestal_down: 'Pedestal Down',
    pan_left: 'Pan Left', pan_right: 'Pan Right',
    tilt_up: 'Tilt Up', tilt_down: 'Tilt Down',
    arc: 'Arc Shot', orbit: 'Arc Shot',
    tracking: 'Tracking Shot', track: 'Tracking Shot', follow: 'Tracking Shot',
    pov: 'POV',
    roll_cw: 'Roll Clockwise', roll_ccw: 'Roll Counterclockwise',
    shake_slight: 'Shake Slightly', shake_strong: 'Shake Strongly',
    static: 'Static Shot', fixed: 'Static Shot',
  });
  const _H3_CAMERA_ZH_ALIASES = Object.freeze([
    ['推镜头', 'Push In'], ['缓推', 'Push In'], ['推近', 'Push In'],
    ['拉镜头', 'Pull Out'], ['拉远', 'Pull Out'],
    ['左横移', 'Truck Left'], ['右横移', 'Truck Right'],
    ['升镜头', 'Pedestal Up'], ['降镜头', 'Pedestal Down'],
    ['左摇', 'Pan Left'], ['右摇', 'Pan Right'],
    ['上摇', 'Tilt Up'], ['下摇', 'Tilt Down'],
    ['环绕', 'Arc Shot'], ['跟拍', 'Tracking Shot'], ['跟随', 'Tracking Shot'],
    ['主观', 'POV'], ['轻抖', 'Shake Slightly'], ['剧烈抖动', 'Shake Strongly'],
    ['固定', 'Static Shot'], ['静止', 'Static Shot'],
    ['变焦拉近', 'Zoom In'], ['变焦拉远', 'Zoom Out'],
  ]);
  const _H3_VALID_CAMERA_SET = new Set(Object.values(H3_CAMERA_MOVEMENTS));
  function mapH3CameraMovement(raw = '') {
    const s = cleanStr(raw);
    if (!s) return 'Static Shot';
    if (_H3_VALID_CAMERA_SET.has(s)) return s;
    const key = s.toLowerCase().replace(/[\s-]+/g, '_');
    if (H3_CAMERA_MOVEMENTS[key]) return H3_CAMERA_MOVEMENTS[key];
    for (const [zh, term] of _H3_CAMERA_ZH_ALIASES) {
      if (s.includes(zh)) return term;
    }
    const lower = s.toLowerCase();
    for (const [k, term] of Object.entries(H3_CAMERA_MOVEMENTS)) {
      if (lower.includes(k.replace(/_/g, ' ')) || lower.includes(k)) return term;
    }
    return 'Static Shot';
  }
  function mapH3RetentionTerm(raw = '', kind = 'visual') {
    const allowed = kind === 'audio' ? H3_RETENTION_TERMS.audio : H3_RETENTION_TERMS.visual;
    const s = cleanStr(raw).toLowerCase().replace(/[\s-]+/g, '_');
    if (allowed.includes(s)) return s;
    return kind === 'audio' ? 'reference' : 'fully_preserved';
  }
  function _escapeRegexLit(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  function _namesOfCut(cut, opts) {
    const list = [...((opts && opts.characterNames) || []), ...((cut && cut.characters) || []).map((c) => (typeof c === 'string' ? c : c?.name))]
      .map(cleanStr)
      .filter(Boolean);
    return [...new Set(list)];
  }
  function _ppcPlaceholder(index, mode) {
    if (mode === 'subject') return `<Subject ${index + 1}>`;
    return `角色${_PPC_ALPHA[index] || String(index + 1)}`;
  }
  function _replaceNameWithBoundary(text, name, placeholder) {
    if (!name) return text;
    const isSingleChar = Array.from(name).length < 2;
    const escaped = _escapeRegexLit(name);
    const out = text.replace(new RegExp(`@${escaped}(?![A-Za-z0-9_])`, 'g'), placeholder);
    const re = new RegExp(escaped, 'g');
    let result = '';
    let lastIndex = 0;
    let m;
    while ((m = re.exec(out)) !== null) {
      const idx = m.index;
      const prev = idx > 0 ? out[idx - 1] : '';
      const nextIdx = idx + name.length;
      const next = nextIdx < out.length ? out[nextIdx] : '';
      const bounded = _PPC_LEFT_BOUNDARY_RE.test(prev) && _PPC_RIGHT_BOUNDARY_RE.test(next);
      const shouldReplace = isSingleChar ? bounded : (bounded || (!/[\u4e00-\u9fff]/.test(prev) && !/[\u4e00-\u9fff]/.test(next)));
      result += out.slice(lastIndex, idx) + (shouldReplace ? placeholder : m[0]);
      lastIndex = nextIdx;
      if (m.index === re.lastIndex) re.lastIndex += 1;
    }
    return result + out.slice(lastIndex);
  }
  function stripCharacterNames(text = '', names = [], opts = {}) {
    let out = cleanStr(text);
    const mode = cleanStr(opts && (opts.mode || opts.placeholderMode) || 'zh').toLowerCase();
    const uniqueNames = [...new Set((Array.isArray(names) ? names : []).map(cleanStr).filter(Boolean))];
    const placeholderMap = new Map();
    uniqueNames.forEach((n, idx) => {
      const custom = opts && opts.placeholders && opts.placeholders[n];
      placeholderMap.set(n, cleanStr(custom) || _ppcPlaceholder(idx, mode));
    });
    const sortedNames = [...uniqueNames].sort((a, b) => Array.from(b).length - Array.from(a).length);
    for (const n of sortedNames) {
      out = _replaceNameWithBoundary(out, n, placeholderMap.get(n));
    }
    const mentionFallback = cleanStr(opts && opts.mentionPlaceholder) || (mode === 'subject' ? '<Subject 1>' : '角色');
    return out.replace(/@[^\s，。；、：:！？（）()]+/g, mentionFallback);
  }
  function _hasBoundedNameOccurrence(text, name) {
    if (!name || !text.includes(name)) return false;
    const isSingleChar = Array.from(name).length < 2;
    const re = new RegExp(_escapeRegexLit(name), 'g');
    let m;
    while ((m = re.exec(text)) !== null) {
      const prev = m.index > 0 ? text[m.index - 1] : '';
      const nextIdx = m.index + name.length;
      const next = nextIdx < text.length ? text[nextIdx] : '';
      if (_PPC_LEFT_BOUNDARY_RE.test(prev) && _PPC_RIGHT_BOUNDARY_RE.test(next)) return true;
      if (!isSingleChar && (!/[\u4e00-\u9fff]/.test(prev) || !/[\u4e00-\u9fff]/.test(next))) return true;
      if (m.index === re.lastIndex) re.lastIndex += 1;
    }
    return false;
  }
  function validateVideoBodyNoNames(text = '', names = []) {
    const outside = cleanStr(text).replace(/<d>[\s\S]*?<\/d>/g, '').replace(/\{[^}]*\}/g, '');
    const hits = [...new Set((Array.isArray(names) ? names : []).map(cleanStr).filter(Boolean))]
      .filter((n) => _hasBoundedNameOccurrence(outside, n));
    return { ok: hits.length === 0, hits };
  }
  function compileH3Ref2VA(cut = {}, opts = {}) {
    const names = _namesOfCut(cut, opts);
    const dialogue = cleanStr(cut.dialogue);
    const refs = Array.isArray(opts.referenceImages) ? opts.referenceImages : [];
    if (refs.length > 9) throw new Error(`H3 Ref2VA reference images ${refs.length} exceeds cap 9`);
    const refVideos = Array.isArray(opts.referenceVideos) ? opts.referenceVideos : [];
    const refAudio = Array.isArray(opts.referenceAudio) ? opts.referenceAudio : [];
    const cameraMovement = mapH3CameraMovement(opts.cameraMovement || cut.movement || cut.camera || '');
    const rawTaskType = cleanStr(opts.taskType || (refs.length > 0 || refVideos.length > 0 ? 'reference generation' : 'keyframe completion')).toLowerCase();
    const taskType = H3_TASK_TYPES.includes(rawTaskType) ? rawTaskType : 'reference generation';
    const visualRetention = mapH3RetentionTerm(opts.visualRetention || 'fully_preserved', 'visual');
    const audioRetention = mapH3RetentionTerm(opts.audioRetention || 'reference', 'audio');
    const body = stripCharacterNames(cut.action || cut.visual || '', names, { mode: 'subject' });
    const closingAction = cleanStr(opts.closingAction || cut.closingAction || '微微收眼停顿');
    const cleanDlg = dialogue.replace(/^[^：:]+[：:]/, '').replace(/[“”「」]/g, '').trim();
    const dlgLang = cleanStr(opts.dialogueLanguage || 'Chinese');
    const closedLipsPhrase = cleanDlg ? `${closingAction}，嘴唇闭合` : '无台词，嘴唇全程闭合';
    const speakerTag = '(S1)';
    const dlgSegment = cleanDlg
      ? ` ${speakerTag}: <d>[${dlgLang}] ${cleanDlg}</d> ${closedLipsPhrase}。${names.length >= 2 ? ' 其余出镜角色嘴唇闭合。' : ''}`
      : ` ${closedLipsPhrase}。`;
    const twin = (cut.characters?.length || names.length) >= 2
      ? ' No identical twins: every person must differ in face, outfit and accessories.'
      : '';
    const soundscape = cleanStr(cut.sfx) || 'Natural ambient sound.';
    const bgm = cleanStr(cut.bgm) || 'N/A';
    const forceThreeKey = opts.schemaKeys === 3 || (opts.autoKeyMode === true && refs.length === 0 && refVideos.length === 0 && refAudio.length === 0 && opts.schemaKeys !== 6);
    const keyMode = forceThreeKey ? '3-key' : '6-key';
    let prompt;
    let keys;
    if (forceThreeKey) {
      keys = ['integrated_multimodal_description', 'overall_soundscape', 'non_diegetic_music'];
      prompt = [
        `integrated_multimodal_description: [Shot 1] ${cameraMovement}. ${body}${dlgSegment}${twin} No subtitles, no on-screen text.`,
        `overall_soundscape: ${soundscape}`,
        `non_diegetic_music: ${bgm}`,
      ].join('\n');
    } else {
      keys = ['subject_definitions', 'summary', 'retention_analysis', 'detailed_description', 'overall_soundscape', 'non_diegetic_music'];
      const subjects = names.length
        ? names.map((_, i) => `<Subject ${i + 1}> generic identity reference from <Picture ${i + 1}>, appears in [Shot 1]`).join('\n')
        : '<Subject 1> generic identity reference, appears in [Shot 1]';
      const retentionLines = [`${visualRetention}: identity, outfit, scene anchors.`];
      if (refAudio.length > 0) retentionLines.push(`<Audio 1> ${audioRetention}: speaker timbre.`);
      prompt = [
        'subject_definitions:', subjects,
        'summary:', `[${taskType}] A single continuous shot.`,
        'retention_analysis:', retentionLines.join(' '),
        'detailed_description:', `[Shot 1] ${cameraMovement}. ${body}${dlgSegment}${twin} No subtitles, no on-screen text.`,
        'overall_soundscape:', soundscape,
        'non_diegetic_music:', bgm,
      ].join('\n');
    }
    return {
      protocol: 'h3-ref2va',
      keyMode,
      keys,
      taskType,
      cameraMovement,
      retention: { visual: visualRetention, ...(refAudio.length > 0 ? { audio: audioRetention } : {}) },
      lipLock: {
        hasDialogue: Boolean(cleanDlg),
        speakerTag: cleanDlg ? speakerTag : null,
        closingAction: cleanDlg ? closingAction : null,
        closedLipsPhrase,
      },
      prompt,
      validation: validateVideoBodyNoNames(prompt, names),
    };
  }
  function _inferDiagonalFovDeg(cut = {}, opts = {}) {
    const explicit = Number(opts.fovDeg ?? cut.fovDeg);
    if (Number.isFinite(explicit) && explicit >= 10 && explicit <= 120) return Math.round(explicit);
    const scaleText = `${cleanStr(cut.shotSize)} ${cleanStr(cut.camera)} ${cleanStr(opts.shotSize)}`;
    if (/特写|近景|长焦|close/i.test(scaleText)) return 29;
    if (/全景|远景|广角|wide/i.test(scaleText)) return 63;
    return 47;
  }
  function compileSeedance(cut = {}, opts = {}) {
    const names = _namesOfCut(cut, opts);
    const body = stripCharacterNames(cut.action || cut.visual || '', names, { mode: 'zh' })
      .replace(/\d+\s*[-~]\s*\d+\s*秒/g, '')
      .replace(/【镜头\d+】/g, '')
      .replace(/@[^\s，。；、：:！？（）()]+/g, '角色')
      .replace(/[{}<>]/g, '');
    const dialogue = cleanStr(cut.dialogue).replace(/^[^：:]+[：:]/, '').replace(/[“”「」]/g, '').trim();
    const sfx = cleanStr(cut.sfx) || '环境同期声';
    const bgm = cleanStr(cut.bgm) || '无配乐';
    const durationSec = Math.max(1, Math.round(Number(opts.durationSec ?? cut.durationSec ?? 5) || 5));
    const refs = Array.isArray(opts.referenceImages) ? opts.referenceImages : [];
    const hasSceneRef = Boolean(opts.hasSceneRef || cleanStr(cut.scene));
    const fovDeg = _inferDiagonalFovDeg(cut, opts);
    const fovLockLine = `镜头锁：约 ${fovDeg}° 对角视角`;
    const fovCheckLine = `镜头检查：${fovDeg}° 保持，无漂移`;
    const multiChar = (cut.characters?.length || names.length) >= 2;
    const refSummaryItems = refs.map((_, idx) => `{{ref ${idx + 1}}}`);
    const activeRefsContent = refSummaryItems.length > 0
      ? `本段共 ${refSummaryItems.length} 个参考：${refSummaryItems.join('、')}。${SEEDANCE_REF_SCOPE_LINE} ${SEEDANCE_CAMERA_NON_INHERIT_LINE}`
      : (hasSceneRef ? SEEDANCE_CAMERA_NON_INHERIT_LINE : '');
    const positiveLocks = [
      multiChar ? '同框角色外形、着装、配饰彼此明确区分' : '画面主体身份与服装保持一致',
      '保持无字幕无水印',
      '机位与视角锁保持稳定不继承场景参考图角度',
    ];
    if (dialogue && multiChar) positiveLocks.push('说话角色开口时其余角色嘴唇闭合');
    if (Array.isArray(opts.positiveLocks)) {
      for (const item of opts.positiveLocks) {
        const s = cleanStr(item);
        if (s && !positiveLocks.includes(s)) positiveLocks.push(s);
      }
    }
    const repeatSymptomCount = Number(opts.repeatSymptomCount || 0);
    const repeatedSymptoms = Array.isArray(opts.repeatedSymptoms) ? opts.repeatedSymptoms.map(cleanStr).filter(Boolean) : [];
    const negativeBlock = repeatSymptomCount >= 3 && repeatedSymptoms.length > 0
      ? `【负向】${repeatedSymptoms.join(' · ')}`
      : null;
    const blockValues = {
      scene_bg: cleanStr(cut.sceneBg || cut.scene || body.slice(0, 60)) || '单一连续场次画面交付',
      active_refs: activeRefsContent,
      shoot_mode: `1 镜。总时长约 ${durationSec} 秒。`,
      spatial_geo: cleanStr(cut.spatialGeo || cut.scene || ''),
      opening_state: `主体已就位：${body || '画面主体保持开场站位'}`,
      optics: `${fovLockLine}。${fovCheckLine}。`,
      style: cleanStr(cut.style || ''),
      camera_move: cleanStr(cut.movement || cut.camera || '机位固定'),
      action_timeline: `${body || '动作连贯展开'}${dialogue ? ` {${dialogue}}` : ''}`,
      lighting: cleanStr(cut.lighting || '单一动机主光，明暗层次清晰，允许合理暗部'),
      physics: cleanStr(cut.physics || ''),
      audio: `底噪与现场声：${sfx}。音乐：${bgm}。`,
      positive_locks: positiveLocks.join(' · '),
    };
    const blocks = SEEDANCE_BLOCK_ORDER
      .map((def) => ({ index: def.index, key: def.key, label: def.label, content: blockValues[def.key] || '' }))
      .filter((b) => Boolean(b.content));
    const promptParts = blocks.map((b) => `【${b.label}】${b.content}`);
    if (negativeBlock) promptParts.push(negativeBlock);
    const prompt = promptParts.join('\n');
    return {
      protocol: 'seedance',
      prompt,
      blocks,
      blockOrder: SEEDANCE_BLOCK_ORDER.map((b) => b.key),
      diagonalFovLock: { fovDeg, lockLine: fovLockLine, checkLine: fovCheckLine },
      cameraNonInheritLine: SEEDANCE_CAMERA_NON_INHERIT_LINE,
      positiveLocks,
      negativeBlock,
      validation: validateVideoBodyNoNames(prompt, names),
    };
  }
  function compileFlow(cut = {}, opts = {}) {
    const dialogue = cleanStr(cut.dialogue);
    const twin = (cut.characters?.length || 0) >= 2 ? ' 禁止双胞胎：同框人物外形着装必须不同。' : '';
    return { protocol: 'flow', prompt: `${cleanStr(cut.action || cut.visual)}${dialogue ? ` 对白：${dialogue}` : ''} 无字幕无水印。${twin}`.trim(), validation: { ok: true, hits: [] } };
  }
  function compileVideoPrompt(cut = {}, opts = {}) {
    const p = cleanStr(opts.protocol || opts.targetEngine || 'flow').toLowerCase();
    if (p.includes('h3')) return compileH3Ref2VA(cut, opts);
    if (p.includes('seedance')) return compileSeedance(cut, opts);
    return compileFlow(cut, opts);
  }
  function validateVoiceReferences(text = '', boundCharacters = []) {
    const bound = new Set(boundCharacters.map((c) => cleanStr(typeof c === 'string' ? c : c?.name || c?.characterId)));
    const refs = [...cleanStr(text).matchAll(/#([^\s#，。；、]+)/g)].map((m) => m[1]).filter((r) => !/^\d+$/.test(r));
    const missing = refs.filter((r) => !bound.has(r));
    return { ok: missing.length === 0, refs, missing };
  }

  function buildPropSheetPrompt(prop, opts) {
    const detailed = buildPropSheetPromptDetailed(prop, opts);
    if (opts && opts.detailed === true) return detailed;
    return detailed.prompt;
  }

  const _PROP_REAL_SCALE_RE = /(?:道具.{0,16}(?:真实.{0,6}比例|真实尺寸|物理尺寸|物理尺度|尺寸比例)|真实物理尺寸比例|真实物理尺度|真实尺寸比例)/;
  const _SECONDARY_ELEMENT_RE = /(?:次要元素|背景物件|次要物件).{0,16}(?:不抢|克制|弱化|不压过|主次分明)/;
  const _ANTI_SPLIT_NEG_RE = /(?:禁止|严禁|无|避免|防).{0,12}(?:分屏|拼贴|多宫格|宫格|拼版|边框)|\bno\s+(?:split\s+panels?|side-by-side(?:\s+layout)?|collage|diptych|triptych|grid\s+layout|multiple\s+panels|comparison\s+view|composite\s+image)\b|negative\s*prompt\s*:[^\n]*\b(?:split\s+panels?|side-by-side(?:\s+layout)?|collage|diptych|triptych|grid\s+layout|multiple\s+panels|comparison\s+view|composite\s+image)\b/i;
  const _ANTI_SPLIT_TERMS = ['分屏', '拼贴', '多宫格', '边框'];
  const _ANTI_SPLIT_EN_TERMS = ['split panel', 'side-by-side', 'collage', 'diptych', 'triptych', 'grid layout', 'multiple panels', 'comparison view', 'composite image', 'two images in one frame'];
  const _REF_ONLY_RE = /(?:\[图\s*(?:N|\d+)\]|图\s*(?:N|\d+)|参考图|\{\{\s*ref\s*(?:N|\d+)\s*\}\}).{0,20}(?:只作|仅作|仅用于|不拼版|不拼贴|参考|only\s+as\s+ref|for\s+reference|no\s+collage|no\s+split)/i;
  const _EN_NO_SPLIT_PANELS_RE = /(?:\bno\s+split\s+panels?\b|negative\s*prompt\s*:[^\n]*\bsplit\s+panels?\b)/i;
  const _FIRST_TO_LAST_EVO_RE = /(?:首帧\s*(?:→|->|到|至)\s*尾帧|从首帧.{0,20}尾帧).{0,24}(?:运镜|演化|过渡|衔接|连续)|运镜演化/;
  const _MOTION_CONT_RE = /(?:连续|连贯|衔接)/;
  const _ANTI_FREEZE_CUT_RE = /(?:防定格|禁止定格|严禁定格|不定格|防跳切|禁止跳切|严禁跳切|不跳切|防冻结)/;

  function validatePromptContracts(text, opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const kind = cleanStr(o.kind || 'both').toLowerCase();
    const src = cleanStr(text);
    const hasPropSignal = o.propLocks !== undefined || o.props !== undefined || o.propCount !== undefined || o.hasProps !== undefined;
    let propCount = 0;
    if (Array.isArray(o.propLocks)) propCount = o.propLocks.length;
    else if (Array.isArray(o.props)) propCount = o.props.length;
    else if (Number.isFinite(Number(o.propCount))) propCount = Number(o.propCount);
    else if (o.hasProps === true) propCount = 1;
    const needPropScale = hasPropSignal ? propCount > 0 : false;
    const hasRefSignal = o.refCount !== undefined || o.referenceImages !== undefined || o.refSlots !== undefined || o.isGridSheet !== undefined || o.gridSheet !== undefined || o.isSheet !== undefined || o.sheetType !== undefined;
    let refCount = 0;
    if (o.refCount !== undefined && Number.isFinite(Number(o.refCount))) refCount = Number(o.refCount);
    else if (Array.isArray(o.referenceImages)) refCount = o.referenceImages.length;
    else if (Array.isArray(o.refSlots)) refCount = o.refSlots.length;
    const needAntiSplit = refCount > 1 && !isGridSheetContext(o);
    const hasStaticSignal = o.isStatic !== undefined || o.movement !== undefined || o.camera !== undefined || o.startCamera !== undefined;
    const evo = cleanStr(o.evolution || '');
    const start = cleanStr(o.startCamera || o.camera || '');
    const end = cleanStr(o.endCamera || '');
    const isStatic = o.isStatic === true || (o.isStatic !== false && !evo && (!end || end === start) && (isStaticCamera(o.movement || '') || (!cleanStr(o.movement || '') && isStaticCamera(start))));
    const needFirstToLast = !isStatic;

    const required = [];
    if (!hasPropSignal || needPropScale) required.push('prop_scale_secondary');
    if (!hasRefSignal || needAntiSplit) required.push('anti_split_screen');
    if (kind !== 'image' && (!hasStaticSignal || needFirstToLast)) required.push('first_to_last_motion');

    const checks = {};
    const warnings = [];
    if (required.includes('prop_scale_secondary')) {
      const hasPropScale = _PROP_REAL_SCALE_RE.test(src);
      const hasSecondaryRule = _SECONDARY_ELEMENT_RE.test(src);
      const missingParts = [];
      if (!hasPropScale) missingParts.push('prop_real_scale');
      if (!hasSecondaryRule) missingParts.push('secondary_non_competing');
      checks.prop_scale_secondary = { ok: missingParts.length === 0, hasPropScale, hasSecondaryRule, missingParts };
      if (missingParts.length) warnings.push({ code: 'contract_missing_prop_scale_secondary', severity: 'warning', contractId: PROMPT_CONTRACTS.propScaleSecondary.id, missingParts, message: `缺少「${PROMPT_CONTRACTS.propScaleSecondary.label}」（缺失：${missingParts.join('、')}）——应写明道具按真实尺寸比例且次要元素不抢主体` });
    }
    if (required.includes('anti_split_screen')) {
      const hasNegDirective = _ANTI_SPLIT_NEG_RE.test(src);
      const lower = src.toLowerCase();
      const matchedTerms = [..._ANTI_SPLIT_TERMS.filter((t) => src.includes(t)), ..._ANTI_SPLIT_EN_TERMS.filter((t) => lower.includes(t))];
      const hasRefOnly = _REF_ONLY_RE.test(src) || _EN_NO_SPLIT_PANELS_RE.test(src);
      const missingParts = [];
      if (!hasNegDirective || matchedTerms.length < 2) missingParts.push('anti_split_negative_terms');
      if (!hasRefOnly) missingParts.push('ref_slot_no_collage');
      checks.anti_split_screen = { ok: missingParts.length === 0, hasNegDirective, matchedTerms, hasRefOnly, missingParts };
      if (missingParts.length) warnings.push({ code: 'contract_missing_anti_split_screen', severity: 'warning', contractId: PROMPT_CONTRACTS.antiSplitScreen.id, missingParts, message: `缺少「${PROMPT_CONTRACTS.antiSplitScreen.label}」（缺失：${missingParts.join('、')}）——应禁止分屏/拼贴/多宫格/边框并声明 [图N]/{{ref N}} 只作参考不拼版` });
    }
    if (required.includes('first_to_last_motion')) {
      const hasEvolution = _FIRST_TO_LAST_EVO_RE.test(src);
      const hasContinuity = _MOTION_CONT_RE.test(src);
      const hasAntiFreezeCut = _ANTI_FREEZE_CUT_RE.test(src);
      const missingParts = [];
      if (!hasEvolution) missingParts.push('first_to_last_evolution');
      if (!hasContinuity) missingParts.push('continuous_action');
      if (!hasAntiFreezeCut) missingParts.push('anti_freeze_anti_jumpcut');
      checks.first_to_last_motion = { ok: missingParts.length === 0, hasEvolution, hasContinuity, hasAntiFreezeCut, missingParts };
      if (missingParts.length) warnings.push({ code: 'contract_missing_first_to_last_motion', severity: 'warning', contractId: PROMPT_CONTRACTS.firstToLastMotion.id, missingParts, message: `缺少「${PROMPT_CONTRACTS.firstToLastMotion.label}」（缺失：${missingParts.join('、')}）——应描述镜头如何从首帧演化到尾帧、主体动作连续、防定格防跳切` });
    }
    const detectedEra = detectEraFromText(o.era || '') !== 'unknown' ? detectEraFromText(o.era) : detectEraFromText(`${o.contextText || ''} ${src}`);
    if (o.checkModernProps === true || detectedEra === 'ancient') {
      const mp = detectModernPropBoilerplate(src);
      checks.modern_prop_boilerplate = { ok: !mp.hasHits, era: detectedEra, hits: mp.hits };
      if (mp.hasHits) warnings.push({ code: 'modern_prop_boilerplate', severity: 'warning', era: detectedEra, hits: mp.hits, message: `检测到跨时代现代道具套话：${mp.hits.join('、')}（古代/古风场景应剥离或改写为符合时代的器物）` });
    }
    return { ok: warnings.length === 0, kind, required, checks, warnings, missingCodes: warnings.map((w) => w.code) };
  }

  function stripNonComplianceMetadata(text) {
    return String(text ?? '')
      .replace(/\[\[(?:CHAR_LOCK|SCENE_LOCK|PROP_LOCK|IDENTITY_LOCK|OUTFIT|LIGHTING|STYLE_PACK):[\s\S]*?\]\]/gi, '')
      .replace(/^[ \t]*画面约束：[^\n]*$/gim, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function cleanStr(v) {
    return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
  }
  function safeHtml(s) {
    return typeof escapeHtml === 'function'
      ? escapeHtml(s)
      : String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function safeAttr(s) {
    return typeof escapeAttr === 'function' ? escapeAttr(s) : safeHtml(s);
  }
  function normalizeAt(name) {
    const s = cleanStr(name);
    if (!s) return '';
    return s.startsWith('@') ? s : '@' + s;
  }
  function uniqueList(arr) {
    const seen = new Set();
    const out = [];
    for (const item of arr || []) {
      const s = cleanStr(item);
      if (!s || seen.has(s)) continue;
      seen.add(s);
      out.push(s);
    }
    return out;
  }

  function countDialogueUnits(dialogue) {
    const raw = cleanStr(dialogue);
    if (!raw) return { cjkChars: 0, latinTokens: 0, effectiveChars: 0 };
    const cjk = (raw.match(/[\u4e00-\u9fff]/g) || []).length;
    const latin = (raw.match(/[A-Za-z0-9]+/g) || []).length;
    return { cjkChars: cjk, latinTokens: latin, effectiveChars: Math.round((cjk + latin * LATIN_WORD_TO_CJK_WEIGHT) * 1000) / 1000 };
  }

  function estimateDialogueDuration(dialogue) {
    const u = countDialogueUnits(dialogue);
    if (u.effectiveChars === 0) {
      return { ...u, minSec: ACTION_BUFFER_SEC, maxSec: ACTION_BUFFER_SEC, recommendedSec: SHOT_MIN_SEC };
    }
    const minSec = Math.round((u.effectiveChars / CJK_CPS_MAX + ACTION_BUFFER_SEC) * 10) / 10;
    const maxSec = Math.round((u.effectiveChars / CJK_CPS_MIN + ACTION_BUFFER_SEC) * 10) / 10;
    return { ...u, minSec, maxSec, recommendedSec: Math.round(((minSec + maxSec) / 2) * 10) / 10 };
  }

  function extractQuotes(text) {
    const s = cleanStr(text);
    const out = [];
    const re = /[“「『"]([^”」』"\n]+)[”」』"]/g;
    let m;
    while ((m = re.exec(s)) !== null) {
      const q = cleanStr(m[1]);
      if (q) out.push(q);
    }
    return out;
  }

  function normMatch(s) {
    return cleanStr(s).replace(/[，。！？；：、,.!?;:（）()【】\[\]「」『』“”"'\s—…-]/g, '').toLowerCase();
  }


  function stripAt(v) {
    return cleanStr(v).replace(/^@+/, '').trim();
  }
  function normKey(v) {
    return stripAt(v).toLowerCase().replace(/\s+/g, '');
  }
  function computeLockHash(input) {
    const str = cleanStr(input);
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }
  function stripImagePromptLocks(prompt) {
    return String(prompt ?? '')
      .replace(/^[ \t]*\[\[(?:CHAR_LOCK|SCENE_LOCK|PROP_LOCK):[\s\S]*?\]\][ \t]*\r?\n?/gim, '')
      .replace(/\[\[CHAR_LOCK:[\s\S]*?\]\]/gi, '')
      .replace(/\[\[SCENE_LOCK:[\s\S]*?\]\]/gi, '')
      .replace(/\[\[PROP_LOCK:[\s\S]*?\]\]/gi, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
  function resolveCharLock(nameOrRef, block) {
    const name = stripAt(nameOrRef);
    const profiles = (block && block.characterProfiles) || {};
    const prof = profiles[name] || profiles[normKey(name)] || {};
    let nodeCard = null;
    if (typeof state !== 'undefined' && state && Array.isArray(state.nodes)) {
      nodeCard = state.nodes.find((n) => n && n.type === 'character_card' && (
        normKey(n.data && n.data.slotTag) === normKey(name)
        || normKey((n.title || '').replace(/\s*[·\-]\s*角色卡.*$/, '')) === normKey(name)
      ));
    }
    const age = cleanStr(prof.age || (nodeCard && nodeCard.data && nodeCard.data.age) || '');
    const appearance = cleanStr(
      prof.appearance
        || (nodeCard && nodeCard.data && nodeCard.data.lockChecklist && nodeCard.data.lockChecklist.appearance)
        || (nodeCard && nodeCard.data && nodeCard.data.appearance)
        || ''
    );
    const outfit = cleanStr(
      prof.outfit
        || (nodeCard && nodeCard.data && nodeCard.data.lockChecklist && nodeCard.data.lockChecklist.outfit)
        || (nodeCard && nodeCard.data && nodeCard.data.outfit)
        || ''
    );
    const missing = [];
    if (!age) missing.push({ code: 'missing_character_age', message: `角色「${name}」缺少年龄锁定值（保持待填）` });
    if (!appearance) missing.push({ code: 'missing_character_appearance', message: `角色「${name}」缺少外观/不可变特征（保持待填）` });
    if (!outfit) missing.push({ code: 'missing_character_outfit', message: `角色「${name}」缺少服装/造型（保持待填）` });
    const lockHash = computeLockHash(`CHAR|${name}|age=${age}|appearance=${appearance}|outfit=${outfit}`);
    const blockText = name
      ? `[[CHAR_LOCK: ${name} | 年龄:${age || '待填'} | 外观:${appearance || '待填'} | 服装:${outfit || '待填'} | fp=${lockHash}]]`
      : '';
    return { name, age, appearance, outfit, missing, complete: missing.length === 0, lockHash, block: blockText };
  }
  function resolveBlockSceneLock(sceneRef, block) {
    const name = stripAt(sceneRef);
    const prof = (block && block.sceneProfile) || {};
    let nodeCard = null;
    if (typeof state !== 'undefined' && state && Array.isArray(state.nodes)) {
      nodeCard = state.nodes.find((n) => n && n.type === 'scene_card' && (
        normKey(n.data && n.data.slotTag) === normKey(name)
        || normKey(n.data && n.data.location) === normKey(name)
        || normKey((n.title || '').replace(/\s*[·\-]\s*场景卡.*$/, '')) === normKey(name)
      ));
    }
    const location = cleanStr(prof.location || (nodeCard && nodeCard.data && nodeCard.data.location) || name || '');
    // Shot-level time wins over the scene-card default (day shot in a
    // night-carded location must not inherit night).
    const shotTime = cleanStr((block && (block.timeOfDay || block.time))
      || (block && Array.isArray(block.shots) && block.shots[0] && (block.shots[0].timeOfDay || block.shots[0].time)) || '');
    const timeOfDay = shotTime || cleanStr(prof.timeOfDay || (nodeCard && nodeCard.data && (nodeCard.data.time || (nodeCard.data.lockChecklist && nodeCard.data.lockChecklist.timeOfDay))) || '');
    const anchors = cleanStr(prof.anchors || (nodeCard && nodeCard.data && nodeCard.data.lockChecklist && nodeCard.data.lockChecklist.anchors) || '');
    const missing = [];
    if (!location) missing.push({ code: 'missing_scene_location', message: `场景「${name || '未命名'}」缺少地点锁定值（保持待填）` });
    if (!timeOfDay) missing.push({ code: 'missing_scene_time', message: `场景「${name || '未命名'}」缺少时间锁定值（保持待填）` });
    if (!anchors) missing.push({ code: 'missing_scene_anchors', message: `场景「${name || '未命名'}」缺少关键锚点（保持待填）` });
    const label = name || location;
    const lockHash = computeLockHash(`SCENE|${label}|location=${location}|time=${timeOfDay}|anchors=${anchors}`);
    const blockText = label || location || timeOfDay || anchors
      ? `[[SCENE_LOCK: ${label || '未填场景'} | 地点:${location || '待填'} | 时间:${timeOfDay || '待填'} | 锚点:${anchors || '待填'} | fp=${lockHash}]]`
      : '';
    return { name: label, location, timeOfDay, anchors, missing, complete: missing.length === 0, lockHash, block: blockText };
  }
  function resolvePropLock(refOrObj, context) {
    const ctx = context && typeof context === 'object' ? context : {};
    let obj = refOrObj && typeof refOrObj === 'object' ? refOrObj : { name: cleanStr(refOrObj) };
    const lookupName = stripAt(obj.name || obj.propId || obj.id || '');
    const propProfiles = ctx.propProfiles || {};
    const prof = propProfiles[lookupName] || propProfiles[normKey(lookupName)] || null;
    const cardLists = [
      ...(Array.isArray(ctx.props) ? ctx.props : []),
      ...(Array.isArray(ctx.propCards) ? ctx.propCards : []),
    ];
    let card = cardLists.find((c) => c && typeof c === 'object' && normKey(c.name || c.propId || c.id) === normKey(lookupName)) || null;
    if (!card && typeof state !== 'undefined' && state && Array.isArray(state.nodes)) {
      const nCard = state.nodes.find((n) => n && n.type === 'prop_card' && (
        normKey(n.data && n.data.slotTag) === normKey(lookupName)
        || normKey(n.data && n.data.name) === normKey(lookupName)
        || normKey((n.title || '').replace(/\s*[·\-]\s*道具卡.*$/, '')) === normKey(lookupName)
      ));
      if (nCard && nCard.data) {
        const lc = (nCard.data.lockChecklist && typeof nCard.data.lockChecklist === 'object') ? nCard.data.lockChecklist : {};
        card = {
          name: nCard.data.name || nCard.data.propName || nCard.data.slotTag || lookupName,
          ...nCard.data,
          material: cleanStr(lc.material || nCard.data.material),
          color: cleanStr(lc.color || nCard.data.color),
          size: cleanStr(lc.size || nCard.data.size || nCard.data.scale),
          wear: cleanStr(lc.wear || nCard.data.wear || nCard.data.condition),
        };
      }
    }
    const base = { ...(prof || {}), ...(card || {}) };
    const merged = { ...base };
    Object.keys(obj).forEach((k) => {
      if (cleanStr(obj[k])) merged[k] = obj[k];
    });
    const name = stripAt(merged.name || merged.propId || merged.id || lookupName);
    const material = cleanStr(merged.material);
    const color = cleanStr(merged.color);
    const size = cleanStr(merged.size || merged.scale);
    const wear = cleanStr(merged.wear || merged.condition);
    const missingFields = [];
    if (!material) missingFields.push({ code: 'missing_prop_field', field: 'material', entity: name, message: `道具「${name}」缺少 material 锁定字段` });
    if (!color) missingFields.push({ code: 'missing_prop_field', field: 'color', entity: name, message: `道具「${name}」缺少 color 锁定字段` });
    if (!size) missingFields.push({ code: 'missing_prop_field', field: 'size', entity: name, message: `道具「${name}」缺少 size 锁定字段` });
    const lockHash = computeLockHash([name, material, color, size, wear].join('|'));
    const blockText = name
      ? `[[PROP_LOCK: ${name} | 材质:${material || '待填'} | 颜色:${color || '待填'} | 尺寸:${size || '待填'}${wear ? ` | 磨损:${wear}` : ''} | #${lockHash}]]`
      : '';
    return { name, material, color, size, wear, missingFields, missing: missingFields, complete: missingFields.length === 0, lockHash, block: blockText };
  }

  function normalizePropsInput(rawProps) {
    if (!rawProps) return [];
    if (Array.isArray(rawProps)) return rawProps.filter((p) => p != null && (typeof p === 'object' ? Boolean(cleanStr(p.name || p.propId || p.id)) : Boolean(cleanStr(p))));
    const s = cleanStr(rawProps);
    if (!s) return [];
    if (s.startsWith('[')) {
      try {
        const parsed = JSON.parse(s);
        if (Array.isArray(parsed)) return normalizePropsInput(parsed);
      } catch (_) {}
    }
    return uniqueList(s.split(/[,，、;；\n]+/).map(stripAt).filter(Boolean)).map((name) => ({ name }));
  }

  function composeImagePromptLocks(basePrompt, chars, sceneRef, block, opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const cleaned = stripImagePromptLocks(basePrompt);
    const seen = new Set();
    const characterLocks = [];
    (chars || []).forEach((c) => {
      const k = normKey(c);
      if (!k || seen.has(k)) return;
      seen.add(k);
      characterLocks.push(resolveCharLock(c, block));
    });
    const sceneLock = sceneRef ? resolveBlockSceneLock(sceneRef, block) : null;
    const propRaw = Array.isArray(o.props) ? o.props : (Array.isArray(block && block.props) ? block.props : normalizePropsInput(block && block.props));
    const seenProps = new Set();
    const propLocks = [];
    propRaw.forEach((pr) => {
      const lock = resolvePropLock(pr, { ...(block || {}), ...o });
      const pk = normKey(lock.name);
      if (!pk || seenProps.has(pk)) return;
      seenProps.add(pk);
      propLocks.push(lock);
    });
    const lines = [
      ...(sceneLock && sceneLock.block ? [sceneLock.block] : []),
      ...characterLocks.map((c) => c.block).filter(Boolean),
      ...propLocks.map((p) => p.block).filter(Boolean),
    ];
    let composed = cleaned;
    if (lines.length) {
      const re = /^(\[首帧静态画面\s*\/\s*image_prompt\][^\n]*)/;
      composed = re.test(cleaned)
        ? cleaned.replace(re, `$1\n${lines.join('\n')}`)
        : `${lines.join('\n')}\n${cleaned}`;
    }
    const sorted = [...characterLocks].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')).map((c) => `${c.name}:${c.lockHash}`);
    const sortedProps = [...propLocks].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')).map((p) => `${p.name}:${p.lockHash}`);
    const lockHash = computeLockHash([
      sceneLock ? `S:${sceneLock.name}:${sceneLock.lockHash}` : 'S:',
      ...sorted.map((s) => `C:${s}`),
      ...sortedProps.map((s) => `P:${s}`),
    ].join('|'));
    const warnings = [
      ...(sceneLock ? sceneLock.missing : []),
      ...characterLocks.flatMap((c) => c.missing),
      ...propLocks.flatMap((p) => p.missing),
    ];
    return { image_prompt: composed, characterLocks, sceneLock, propLocks, lockHash, warnings };
  }

  function splitDialogue(dialogue, segCount) {
    const s = cleanStr(dialogue);
    if (!s || segCount <= 1) return [s];
    let clauses = s.split(/(?<=[，。！？；,.!?;])/).map((c) => c.trim()).filter(Boolean);
    if (clauses.length <= 1) {
      clauses = s.split(/(?<=[，,、：:])/).map((c) => c.trim()).filter(Boolean);
    }
    if (clauses.length <= 1) {
      // Single unpunctuated clause: keep it whole in the first sub-beat (never hard-slice mid-phrase).
      const out = Array.from({ length: segCount }, () => '');
      out[0] = s;
      return out;
    }
    const out = Array.from({ length: segCount }, () => '');
    clauses.forEach((c, idx) => {
      const b = Math.min(segCount - 1, Math.floor((idx * segCount) / clauses.length));
      out[b] = out[b] ? out[b] + c : c;
    });
    return out;
  }

  function mergePropLists(lists) {
    const out = [];
    const idxByKey = new Map();
    (lists || []).forEach((list) => {
      normalizePropsInput(list).forEach((raw) => {
        const item = typeof raw === 'object' ? { ...raw } : { name: cleanStr(raw) };
        const key = normKey(item.name || item.propId || item.id || '');
        if (!key) return;
        if (!idxByKey.has(key)) {
          idxByKey.set(key, out.length);
          out.push(item);
        } else {
          const prev = out[idxByKey.get(key)];
          Object.keys(item).forEach((k) => {
            if (cleanStr(item[k]) && !cleanStr(prev[k])) prev[k] = item[k];
          });
        }
      });
    });
    return out;
  }

  // Mirrors src/core/imagePromptLock.js Frame Prompt Sanitizer Suite (C7)
  const _PROTECTED_BLOCK_RE = /\[\[(?:CHAR_LOCK|SCENE_LOCK|PROP_LOCK|IDENTITY_LOCK|OUTFIT|LIGHTING|STYLE_PACK):[\s\S]*?\]\]/gi;
  const _SANITIZE_HEADER_SKIP_RE = /^(?:\[首帧静态画面|\[尾帧静态画面|出场人物：|画面约束：|道具真实比例铁律|多参考图防分屏|首帧→尾帧运镜演化|时间分段：|BGM：|音效：|情绪落点：|镜头映射：)/;
  const _SANITIZE_SCENE_LINE_RE = /^(?:场景锚点：|场景描述：|场景：|背景：)/;
  const _ORPHAN_POSITION_CLAUSE_RE = /^(?:画面|镜头)?(?:左侧|右侧|左边|右边|前景|后景|中央|角落|身旁|身侧|身后|对面|一旁|其旁|他身旁|她身旁)(?:站着|坐着|立着|蹲着|跪着|倚着|靠着|伫立着|站立着|另有)(?:的)?(?:一人|身影|模糊人影)?[。；，、]?$/;
  const _ORPHAN_DANGLING_FRAGMENT_RE = /^(?:站着|坐着|立着|蹲着|和|与|及|跟|面对|面向|看着|望着|对视)(?:[，。；、\s]*)$/;
  const _EMPTY_CAST_INTERACTION_RE = /(?:二人对视|两人对视|面对面站立|左侧站着|右侧站着|彼此对视|双方对峙)/;
  const _SCENE_APPEARANCE_RES = [
    /高挺鼻梁|单眼皮|双眼皮|剑眉|柳叶眉|浓眉|左眉尾.{0,4}疤|右眉尾.{0,4}疤|眉尾.{0,4}疤|瓜子脸|方脸|圆脸|下颌线|五官[\u4e00-\u9fff]{1,6}|眼神[\u4e00-\u9fff]{1,6}|眸光[\u4e00-\u9fff]{1,6}/g,
    /长发披肩|利落短发|高马尾|低马尾|乌黑长发|黑发|白发|短发|长发|鬓角[\u4e00-\u9fff]{0,4}|胡茬/g,
    /(?:穿着|身穿|身着)[\u4e00-\u9fff]{1,10}(?:衣|袍|衫|裙|装|甲|服|靴|帽)/g,
    /一身[\u4e00-\u9fff]{1,8}(?:衣|袍|衫|裙|装|甲|服)/g,
  ];
  const _DEFAULT_PLACEHOLDER_CHAR_NAMES = new Set(['角色', '场景', '道具', '四视图', '锚点', '未命名', '默认角色']);
  const _COMMON_WORD_NAME_GUARD = new Set(['明亮', '小心', '微风', '月光', '树林', '阳光', '灯光', '天空', '风雨', '雨水', '清晨', '深夜', '黄昏', '夕阳', '山林', '清风', '明月']);
  function _classifyUnlistedNameMatch(clause, name) {
    if (!name || !clause.includes(name)) return { matched: false, action: 'none', reason: null };
    if (Array.from(name).length < 2) return { matched: true, action: 'warn', reason: 'single_char_name' };
    const escaped = _escapeRegexLit(name);
    if (new RegExp(`@${escaped}(?![A-Za-z0-9_])`).test(clause)) return { matched: true, action: 'remove', reason: 'at_mention' };
    if (_COMMON_WORD_NAME_GUARD.has(name)) return { matched: true, action: 'warn', reason: 'common_word_name' };
    const re = new RegExp(escaped, 'g');
    let m;
    let sawUnbounded = false;
    while ((m = re.exec(clause)) !== null) {
      const prev = m.index > 0 ? clause[m.index - 1] : '';
      const nextIdx = m.index + name.length;
      const next = nextIdx < clause.length ? clause[nextIdx] : '';
      if (_PPC_LEFT_BOUNDARY_RE.test(prev) && _PPC_RIGHT_BOUNDARY_RE.test(next)) {
        return { matched: true, action: 'remove', reason: 'bounded_name' };
      }
      sawUnbounded = true;
      if (m.index === re.lastIndex) re.lastIndex += 1;
    }
    return sawUnbounded ? { matched: true, action: 'warn', reason: 'ambiguous_boundary' } : { matched: false, action: 'none', reason: null };
  }
  let _hbShieldNonce = 0;

  function _shieldBlocks(text) {
    const blocks = [];
    const tag = `HB_LOCK_${++_hbShieldNonce}`;
    const shielded = String(text ?? '').replace(_PROTECTED_BLOCK_RE, (m) => {
      const tok = `__${tag}_${blocks.length}__`;
      blocks.push(m);
      return tok;
    });
    return { shielded, blocks, tag };
  }
  function _restoreBlocks(text, blocks, tag) {
    if (!blocks || !blocks.length || !tag) return String(text ?? '');
    return String(text ?? '').replace(new RegExp(`__${tag}_(\\d+)__`, 'g'), (_, idx) => blocks[Number(idx)] ?? '');
  }
  const _ANY_HB_SHIELD_RE = /^__HB_LOCK_\d+_\d+__$/;
  function _cleanupSanitizePunct(text) {
    return String(text ?? '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/([：:])[，,、；;]+/g, '$1')
      .replace(/[，,、；;]{2,}/g, '，')
      .replace(/^[，,、；;\s]+/gm, '')
      .replace(/[，,、；;]+$/gm, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
  function _normalizeKnownCharName(raw) {
    const s = stripAt(typeof raw === 'string' ? raw : (raw && raw.name) || '')
      .replace(/\s*[·\-]\s*角色卡.*$/, '')
      .trim();
    return (!s || _DEFAULT_PLACEHOLDER_CHAR_NAMES.has(s)) ? '' : s;
  }
  function _collectCanvasKnownCharacters(opts, block) {
    const fromOpts = Array.isArray(opts && opts.knownCharacters) ? opts.knownCharacters : [];
    const fromBlock = block && block.characterProfiles ? Object.keys(block.characterProfiles) : [];
    const fromNodes = (typeof state !== 'undefined' && state && Array.isArray(state.nodes))
      ? state.nodes.filter((n) => n && n.type === 'character_card').map((n) => (n.data && n.data.slotTag) || n.title || '')
      : [];
    return uniqueList([...fromOpts, ...fromBlock, ...fromNodes].map(_normalizeKnownCharName).filter(Boolean));
  }
  function stripUnlistedCharacterClauses(text, opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const { shielded, blocks, tag } = _shieldBlocks(text);
    const listed = new Set((Array.isArray(o.listedCharacters) ? o.listedCharacters : []).map((c) => normKey(typeof c === 'string' ? c : (c && c.name) || '')).filter(Boolean));
    const known = uniqueList((Array.isArray(o.knownCharacters) ? o.knownCharacters : []).map(_normalizeKnownCharName).filter(Boolean));
    const unlisted = known.filter((n) => !listed.has(normKey(n))).sort((a, b) => Array.from(b).length - Array.from(a).length);
    if (!unlisted.length) return { text: String(text ?? ''), hits: [], removed: [], ambiguous: [], warnings: [] };
    const hits = [];
    const removed = [];
    const ambiguous = [];
    const warnings = [];
    const lines = shielded.split('\n').map((line) => {
      const trimmed = line.trim();
      if (!trimmed || _ANY_HB_SHIELD_RE.test(trimmed) || _SANITIZE_HEADER_SKIP_RE.test(trimmed)) return line;
      const pm = /^([^：:]{1,12}[：:])\s*/.exec(line);
      const prefix = pm ? pm[0] : '';
      const body = prefix ? line.slice(prefix.length) : line;
      const clauses = body.split(/(?<=[，。！？；])/).filter((s) => s !== '');
      const kept = [];
      clauses.forEach((clause) => {
        let removeMatch = null;
        const warnMatches = [];
        for (const n of unlisted) {
          const res = _classifyUnlistedNameMatch(clause, n);
          if (res.action === 'remove') {
            removeMatch = { name: n, reason: res.reason };
            break;
          }
          if (res.action === 'warn') warnMatches.push({ name: n, reason: res.reason });
        }
        if (removeMatch) {
          const c = clause.trim();
          hits.push({ character: removeMatch.name, clause: c, reason: removeMatch.reason });
          removed.push(c);
        } else {
          kept.push(clause);
          warnMatches.forEach((wm) => {
            const c = clause.trim();
            ambiguous.push({ character: wm.name, clause: c, reason: wm.reason });
            warnings.push({
              code: 'sanitizer_ambiguous_character_match',
              severity: 'warning',
              character: wm.name,
              reason: wm.reason,
              clause: c,
              message: `未自动删除疑似未出场角色「${wm.name}」匹配（${wm.reason}）：${c}`,
            });
          });
        }
      });
      const nextBody = kept.join('').replace(/^[，,、；;\s]+|[，,、；;]+$/g, '').trim();
      if (prefix && !nextBody) return '';
      return prefix ? `${prefix}${nextBody}` : nextBody;
    });
    return {
      text: _cleanupSanitizePunct(_restoreBlocks(lines.filter((l) => l !== '').join('\n'), blocks, tag)),
      hits,
      removed: uniqueList(removed),
      ambiguous,
      warnings,
    };
  }
  function stripOrphanPositionClauses(text, opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const { shielded, blocks, tag } = _shieldBlocks(text);
    const emptyCast = (Array.isArray(o.listedCharacters) && o.listedCharacters.length === 0) || o.characterCount === 0;
    const hits = [];
    const removed = [];
    const lines = shielded.split('\n').map((line) => {
      const trimmed = line.trim();
      if (!trimmed || _ANY_HB_SHIELD_RE.test(trimmed) || _SANITIZE_HEADER_SKIP_RE.test(trimmed)) return line;
      if (/^站位视线[：:]\s*$/.test(trimmed)) {
        hits.push({ reason: 'empty_blocking_line', clause: trimmed });
        removed.push(trimmed);
        return '';
      }
      const pm = /^([^：:]{1,12}[：:])\s*/.exec(line);
      const prefix = pm ? pm[0] : '';
      const body = prefix ? line.slice(prefix.length) : line;
      const clauses = body.split(/(?<=[，。！？；])/).filter((s) => s !== '');
      const kept = [];
      clauses.forEach((clause) => {
        const cTrim = clause.replace(/[，。！？；\s]+$/g, '').trim();
        const fullTrim = clause.trim();
        if (!cTrim) return;
        const isOrphan = _ORPHAN_POSITION_CLAUSE_RE.test(fullTrim) || _ORPHAN_POSITION_CLAUSE_RE.test(cTrim) || _ORPHAN_DANGLING_FRAGMENT_RE.test(cTrim) || (emptyCast && _EMPTY_CAST_INTERACTION_RE.test(cTrim));
        if (isOrphan) {
          hits.push({ reason: emptyCast && _EMPTY_CAST_INTERACTION_RE.test(cTrim) ? 'empty_cast_interaction' : 'orphan_position', clause: fullTrim });
          removed.push(fullTrim);
        } else kept.push(clause);
      });
      const nextBody = kept.join('').replace(/^[，,、；;\s]+|[，,、；;]+$/g, '').trim();
      if (prefix && !nextBody) return '';
      return prefix ? `${prefix}${nextBody}` : nextBody;
    });
    return { text: _cleanupSanitizePunct(_restoreBlocks(lines.filter((l) => l !== '').join('\n'), blocks, tag)), hits, removed: uniqueList(removed) };
  }
  function stripSceneAppearanceFragments(text, opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    if (o.stripSceneAppearance === false) return { text: String(text ?? ''), hits: [], removed: [] };
    const { shielded, blocks, tag } = _shieldBlocks(text);
    const wholeScene = o.target === 'scene' || o.sceneOnly === true;
    const hits = [];
    const removed = [];
    const lines = shielded.split('\n').map((line) => {
      const trimmed = line.trim();
      if (!trimmed || _ANY_HB_SHIELD_RE.test(trimmed)) return line;
      if (!wholeScene && !_SANITIZE_SCENE_LINE_RE.test(trimmed)) return line;
      const pm = /^([^：:]{1,12}[：:])\s*/.exec(line);
      const prefix = pm ? pm[0] : '';
      let body = prefix ? line.slice(prefix.length) : line;
      _SCENE_APPEARANCE_RES.forEach((pat) => {
        body = body.replace(new RegExp(pat.source, pat.flags), (m) => {
          hits.push({ fragment: m, line: trimmed });
          removed.push(m);
          return '';
        });
      });
      body = body.replace(/[（(][，,、；;\s]*[)）]/g, '').replace(/[，,、；;]{2,}/g, '，').replace(/^[，,、；;\s]+|[，,、；;\s]+$/g, '').trim();
      if (prefix && !body) return `${prefix}待填`;
      return prefix ? `${prefix}${body}` : body;
    });
    return { text: _cleanupSanitizePunct(_restoreBlocks(lines.join('\n'), blocks, tag)), hits, removed: uniqueList(removed) };
  }
  function sanitizeFramePrompt(text, opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const original = String(text ?? '');
    const { shielded, blocks, tag } = _shieldBlocks(original);
    const era = detectEraFromText(o.era || '') !== 'unknown' ? detectEraFromText(o.era) : detectEraFromText(`${o.contextText || ''} ${shielded}`);
    let working = shielded;
    const warnings = [];
    let modernReport = { hits: [], removed: [] };
    if (era === 'ancient' || o.stripModernProps === true) {
      const det = detectModernPropBoilerplate(working);
      if (det.hasHits) {
        const stripped = stripModernPropBoilerplate(working);
        working = stripped.text;
        modernReport = { hits: det.matches, removed: stripped.removed };
        warnings.push({ code: 'sanitizer_modern_prop_boilerplate', severity: 'warning', hits: stripped.removed, message: `帧提示词清洗器已剥离现代道具套话：${stripped.removed.join('、')}` });
      }
    }
    const unlistedRes = stripUnlistedCharacterClauses(working, o);
    working = unlistedRes.text;
    if (unlistedRes.removed.length) warnings.push({ code: 'sanitizer_unlisted_character', severity: 'warning', hits: unlistedRes.removed, message: `帧提示词清洗器已剔除未出场角色子句：${unlistedRes.removed.join(' | ')}` });
    if (Array.isArray(unlistedRes.warnings) && unlistedRes.warnings.length) warnings.push(...unlistedRes.warnings);
    const orphanRes = stripOrphanPositionClauses(working, o);
    working = orphanRes.text;
    if (orphanRes.removed.length) warnings.push({ code: 'sanitizer_orphan_position', severity: 'warning', hits: orphanRes.removed, message: `帧提示词清洗器已剔除孤立站位句：${orphanRes.removed.join(' | ')}` });
    const sceneAppRes = stripSceneAppearanceFragments(working, o);
    working = sceneAppRes.text;
    if (sceneAppRes.removed.length) warnings.push({ code: 'sanitizer_scene_appearance', severity: 'warning', hits: sceneAppRes.removed, message: `帧提示词清洗器已剔除场景外貌碎片：${sceneAppRes.removed.join('、')}` });
    const restored = _restoreBlocks(working, blocks, tag);
    const totalHits = modernReport.removed.length + unlistedRes.removed.length + orphanRes.removed.length + sceneAppRes.removed.length;
    return {
      text: restored,
      changed: restored !== original,
      era,
      totalHits,
      warnings,
      report: {
        modernPropBoilerplate: modernReport,
        unlistedCharacter: {
          hits: unlistedRes.hits,
          removed: unlistedRes.removed,
          ambiguous: unlistedRes.ambiguous || [],
          warnings: unlistedRes.warnings || [],
        },
        orphanPosition: { hits: orphanRes.hits, removed: orphanRes.removed },
        sceneAppearance: { hits: sceneAppRes.hits, removed: sceneAppRes.removed },
      },
    };
  }

  function generateDualPrompts(block, opts = {}) {
    const defaultScene = normalizeAt(block.scene || '');
    const defaultChars = uniqueList((block.characters || '').split(/[\s,，、]+/).map(normalizeAt).filter(Boolean));
    const shots = (block.shots || []).map((sh, i) => ({
      shotIndex: i + 1,
      scene: normalizeAt(sh.scene || defaultScene),
      characters: uniqueList(
        (cleanStr(sh.characters) ? cleanStr(sh.characters).split(/[\s,，、]+/).map(normalizeAt) : defaultChars).filter(Boolean)
      ),
      camera: cleanStr(sh.camera || '中景固定镜头'),
      action: cleanStr(sh.action || ''),
      reactionAction: cleanStr(sh.reactionAction || ''),
      exitAction: cleanStr(sh.exitAction || ''),
      sfx: cleanStr(sh.sfx || ''),
      soundscape: cleanStr(sh.soundscape || ''),
      dialogue: cleanStr(sh.dialogue || ''),
      atmosphere: cleanStr(sh.atmosphere || block.atmosphere || '环境光影稳定'),
      durationSec: Number(sh.durationSec) || SHOT_DEFAULT_SEC,
      composition: cleanStr(sh.composition || ''),
      depth_of_field: cleanStr(sh.depth_of_field || sh.depthOfField || ''),
      lighting: cleanStr(sh.lighting || sh.lighting_style || ''),
      timeOfDay: cleanStr(sh.timeOfDay || sh.time || ''),
      props: normalizePropsInput(sh.props),
      movement: cleanStr(sh.movement || ''),
      endFrameCamera: cleanStr(sh.endFrameCamera || sh.tailFrameCamera || ''),
      tailFrameCamera: cleanStr(sh.tailFrameCamera || sh.endFrameCamera || ''),
      cameraEvolution: cleanStr(sh.cameraEvolution || ''),
    }));

    const engine = cleanStr(opts.engine || block.engine || '').toLowerCase();
    const alignActual = engine === 'flow' || opts.alignToActualDuration === true;
    const segments = [];
    const shotMappings = [];
    let cursor = 0;
    const fmtSec = (n) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));

    shots.forEach((sh, i) => {
      const segCount = Math.max(1, Math.ceil(sh.durationSec / SEGMENT_SEC));
      const partsD = sh.dialogue && segCount > 1 ? splitDialogue(sh.dialogue, segCount) : [sh.dialogue];
      const assigned = [];
      for (let k = 0; k < segCount; k += 1) {
        const subDur = alignActual ? sh.durationSec / segCount : SEGMENT_SEC;
        const start = Math.round(cursor * 1000) / 1000;
        const end = Math.round((cursor + subDur) * 1000) / 1000;
        cursor = end;
        const range = `${fmtSec(start)}-${fmtSec(end)}s`;
        assigned.push(range);
        const charTxt = sh.characters.join(' ');
        const beatPhases = [
          (sh.action || `${charTxt ? `${charTxt} ` : ''}迈步入镜并抬手触发动作`).trim(),
          sh.reactionAction || '切到对方反应：转头看向说话人，手上动作不停',
          sh.exitAction || '结果落地：迈步走向下一处，动作进行中切出',
        ];
        const actionTxt = beatPhases[Math.min(k, beatPhases.length - 1)];
        const segSound = sh.sfx || sh.soundscape || cleanStr(block.sfx) || '环境底噪持续，衣物摩擦与脚步声随动作响起';
        const dTxt = partsD[k] ? `对白：“${partsD[k]}”` : `声景：${segSound}`;
        segments.push({
          timeRange: range,
          shotLabel: `【镜头${i + 1}】`,
          sceneRef: sh.scene,
          text: [range, sh.scene || '@未填场景', sh.camera, `${charTxt} ${actionTxt}`.trim(), dTxt, `氛围：${sh.atmosphere}`].join(' | '),
        });
      }
      shotMappings.push({
        shotLabel: `【镜头${i + 1}】`,
        durationSec: sh.durationSec,
        segmentCount: assigned.length,
        segments: assigned,
        mappingText: `【镜头${i + 1}】 -> ${assigned.join(', ')}`,
      });
    });

    const totalSec = shots.reduce((a, s) => a + s.durationSec, 0);
    const scenesUsed = uniqueList(shots.map((s) => s.scene).filter(Boolean));
    const headerChars = uniqueList(shots.flatMap((s) => s.characters).concat(defaultChars));
    const first = shots[0] || { camera: '中景固定', scene: defaultScene, characters: defaultChars, atmosphere: '', props: [] };

    const firstProps = mergePropLists([opts.props, block.props, first.props]);
    const allVideoProps = mergePropLists([opts.props, block.props, ...shots.map((s) => s.props)]);
    const firstPropNames = uniqueList(firstProps.map((p) => (typeof p === 'string' ? stripAt(p) : stripAt(p.name || p.propId || p.id || ''))).filter(Boolean));
    const allVideoPropNames = uniqueList(allVideoProps.map((p) => (typeof p === 'string' ? stripAt(p) : stripAt(p.name || p.propId || p.id || ''))).filter(Boolean));
    const explicitRefCount = (opts.refCount !== undefined && Number.isFinite(Number(opts.refCount)))
      ? Number(opts.refCount)
      : ((block.refCount !== undefined && Number.isFinite(Number(block.refCount))) ? Number(block.refCount) : null);
    const imgRefCount = explicitRefCount !== null
      ? explicitRefCount
      : (first.characters.length + (first.scene ? 1 : 0) + firstProps.length);
    const imgIsGridSheet = isGridSheetContext({
      isGridSheet: opts.isGridSheet ?? block.isGridSheet,
      sheetType: opts.sheetType ?? block.sheetType,
      camera: first.camera,
      composition: first.composition,
    });
    const era = cleanStr(opts.era || block.era || '')
      || detectEraFromText([first.scene, first.action, ...shots.map((s) => s.action)].filter(Boolean).join(' '));
    const contextText = [first.scene, first.action].filter(Boolean).join(' ');
    const manualMovement = cleanStr(opts.movement || block.movement || first.movement || '');
    const inferredPhoto = inferPhotographyParams({
      ...first,
      movement: manualMovement,
      lighting: cleanStr(first.lighting || ''),
      depth_of_field: cleanStr(first.depth_of_field || ''),
      atmosphere: cleanStr(first.atmosphere || block.atmosphere || ''),
      timeOfDay: cleanStr(first.timeOfDay || block.timeOfDay || ''),
      scene: first.scene || '',
    });
    const lightingLine = first.lighting || inferredPhoto.lighting_style || first.atmosphere || '环境光影自然清晰';
    const baseComp = first.composition || `${first.camera}，静态首帧构图`;
    const compLine = inferredPhoto.depth_of_field && !baseComp.includes(inferredPhoto.depth_of_field) && !/景深/.test(baseComp)
      ? `${baseComp}，${inferredPhoto.depth_of_field}`
      : baseComp;

    const raw_image_prompt = [
      '[首帧静态画面 / image_prompt]',
      `场景锚点：${first.scene || '待填'}`,
      `出场人物：${first.characters.length ? first.characters.join(' ') : '待填'}`,
      `构图景别：${compLine}`,
      `光影影调：${lightingLine}`,
      '画面约束：静止首帧，无动态残影与过程动作词',
      ...getPromptContractLines('image', {
        propCount: firstProps.length,
        propNames: firstPropNames,
        refCount: imgRefCount,
        isGridSheet: imgIsGridSheet,
        era,
        contextText,
      }),
    ].join('\n');
    const knownCharacters = _collectCanvasKnownCharacters(opts, block);
    const imgListedChars = first.characters.map((c) => stripAt(c)).filter(Boolean);
    const imageSanitizeReport = sanitizeFramePrompt(raw_image_prompt, {
      era,
      contextText,
      stripModernProps: opts.stripModernProps,
      knownCharacters: opts.disableUnlistedStrip ? [] : knownCharacters,
      listedCharacters: opts.disableUnlistedStrip ? undefined : imgListedChars,
      stripSceneAppearance: opts.stripSceneAppearance,
    });
    const sanitized_image_base = imageSanitizeReport.text;
    const lockResult = composeImagePromptLocks(sanitized_image_base, first.characters, first.scene, block, { props: firstProps });
    const image_prompt = lockResult.image_prompt;
    const shotLockResults = shots.map((sh) => {
      const sRaw = [
        '[首帧静态画面 / image_prompt]',
        `场景锚点：${sh.scene || '待填'}`,
        `出场人物：${sh.characters.length ? sh.characters.join(' ') : '待填'}`,
        `构图景别：${sh.composition || `${sh.camera}，静态首帧构图`}`,
      ].join('\n');
      const lr = composeImagePromptLocks(sRaw, sh.characters, sh.scene, block, { props: sh.props.length ? sh.props : firstProps });
      return { shotIndex: sh.shotIndex, ...lr };
    });
    const byEntity = {};
    let crossConsistent = true;
    shotLockResults.forEach((lr) => {
      lr.characterLocks.forEach((c) => {
        const k = 'C:' + normKey(c.name);
        if (byEntity[k] && byEntity[k] !== c.lockHash) crossConsistent = false;
        byEntity[k] = c.lockHash;
      });
      if (lr.sceneLock && lr.sceneLock.name) {
        const k = 'S:' + normKey(lr.sceneLock.name);
        if (byEntity[k] && byEntity[k] !== lr.sceneLock.lockHash) crossConsistent = false;
        byEntity[k] = lr.sceneLock.lockHash;
      }
    });

    const vLines = [
      `出场人物：${headerChars.length ? headerChars.join(' ') : '待填'}`,
      `场景：${scenesUsed[0] || '@未填场景'}`,
      '时间分段：',
      ...segments.map((s) => `- ${s.text}`),
      '镜头映射：',
      ...shotMappings.map((m) => `- ${m.mappingText}（${m.durationSec}s）`),
    ];
    if (cleanStr(block.bgmPrompt)) vLines.push(`BGM：${cleanStr(block.bgmPrompt)}`);
    if (cleanStr(block.sfx)) vLines.push(`音效：${cleanStr(block.sfx)}`);
    if (cleanStr(block.emotionBeat)) vLines.push(`情绪落点：${cleanStr(block.emotionBeat)}`);
    const vidRefCount = explicitRefCount !== null
      ? explicitRefCount
      : (headerChars.length + (scenesUsed.length > 0 ? 1 : 0) + allVideoProps.length);
    const firstCam = (shots[0] && shots[0].camera) || '';
    const lastCam = (shots[shots.length - 1] && shots[shots.length - 1].camera) || firstCam;
    const endCam = cleanStr(opts.endFrameCamera || block.endFrameCamera || block.tailFrameCamera || first.endFrameCamera || lastCam);
    const effectiveMovement = manualMovement || inferredPhoto.movement || '';
    const effectiveStatic = opts.isStatic !== undefined ? opts.isStatic : block.isStatic;
    const effectiveEvo = cleanStr(opts.cameraEvolution || block.cameraEvolution || first.cameraEvolution || '');
    vLines.push(...getPromptContractLines('video', {
      propCount: allVideoProps.length,
      propNames: allVideoPropNames,
      refCount: vidRefCount,
      isGridSheet: imgIsGridSheet,
      startCamera: firstCam,
      endCamera: endCam,
      evolution: effectiveEvo,
      movement: effectiveMovement,
      isStatic: effectiveStatic,
      era,
      contextText,
    }));
    const raw_video_prompt = vLines.join('\n');
    const vidListedChars = headerChars.map((c) => stripAt(c)).filter(Boolean);
    const videoSanitizeReport = sanitizeFramePrompt(raw_video_prompt, {
      era,
      contextText,
      stripModernProps: opts.stripModernProps,
      knownCharacters: opts.disableUnlistedStrip ? [] : knownCharacters,
      listedCharacters: opts.disableUnlistedStrip ? undefined : vidListedChars,
      stripSceneAppearance: opts.stripSceneAppearance,
    });
    const video_prompt = videoSanitizeReport.text;

    const imageContractValidation = validatePromptContracts(image_prompt, {
      kind: 'image',
      propCount: firstProps.length,
      refCount: imgRefCount,
      isGridSheet: imgIsGridSheet,
      era,
      checkModernProps: opts.checkModernProps,
    });
    const videoContractValidation = validatePromptContracts(video_prompt, {
      kind: 'video',
      propCount: allVideoProps.length,
      refCount: vidRefCount,
      isGridSheet: imgIsGridSheet,
      startCamera: firstCam,
      endCamera: endCam,
      evolution: effectiveEvo,
      movement: effectiveMovement,
      isStatic: effectiveStatic,
      era,
      checkModernProps: opts.checkModernProps,
    });
    const contractWarnings = [
      ...imageContractValidation.warnings.map((w) => ({ ...w, target: 'image_prompt' })),
      ...videoContractValidation.warnings.map((w) => ({ ...w, target: 'video_prompt' })),
    ];

    const errors = [];
    const warnings = [];

    if (totalSec < BLOCK_MIN_SEC || totalSec > BLOCK_MAX_SEC) {
      errors.push({ code: 'BLOCK_DURATION_OUT_OF_RANGE', message: `段落总时长 ${totalSec}s 超出 ${BLOCK_MIN_SEC}-${BLOCK_MAX_SEC}s` });
    }
    if (scenesUsed.length > 1) {
      errors.push({ code: 'CROSS_SCENE_FORBIDDEN', message: `禁止跨场景：检测到 ${scenesUsed.join('、')}` });
    }
    shotMappings.forEach((m) => {
      if (m.segmentCount < SHOT_SEG_REC_MIN || m.segmentCount > SHOT_SEG_REC_MAX) {
        warnings.push({ code: 'SHOT_SEGMENT_MAPPING_INVALID', message: `${m.shotLabel} 映射 ${m.segmentCount} 个 ${SEGMENT_SEC} 秒段（推荐 ${SHOT_SEG_REC_MIN}-${SHOT_SEG_REC_MAX} 段 ≤${SHOT_SEG_REC_MAX * SEGMENT_SEC}s，长镜上限 ${SHOT_SEG_HARD_MAX} 段 / ${SHOT_MAX_SEC}s）` });
      }
    });

    const shotEstimates = shots.map((sh) => {
      const est = estimateDialogueDuration(sh.dialogue);
      if (sh.durationSec < SHOT_MIN_SEC || sh.durationSec > SHOT_MAX_SEC) {
        errors.push({ code: 'SHOT_DURATION_OUT_OF_RANGE', message: `【镜头${sh.shotIndex}】时长 ${sh.durationSec}s 超出 ${SHOT_MIN_SEC}-${SHOT_MAX_SEC}s` });
      }
      if (est.effectiveChars > 0 && sh.durationSec < est.minSec) {
        errors.push({ code: 'DIALOGUE_TOO_LONG_FOR_DURATION', message: `【镜头${sh.shotIndex}】台词 ${est.cjkChars} 字至少需 ${est.minSec}s，当前 ${sh.durationSec}s` });
      } else if (est.effectiveChars > 0 && sh.durationSec < est.maxSec) {
        warnings.push({ code: 'DIALOGUE_TIGHT_PACING', message: `【镜头${sh.shotIndex}】语速偏紧（建议 ${est.minSec}-${est.maxSec}s）` });
      }
      return est;
    });

    const combined = stripNonComplianceMetadata(`${image_prompt}\n${video_prompt}`);
    const imageScan = stripNonComplianceMetadata(image_prompt);
    const psychHits = PSYCHOLOGY_TERMS.filter((t) => combined.includes(t));
    if (psychHits.length) {
      warnings.push({ code: 'psychology_forbidden', message: `心理描写词：${psychHits.join('、')}` });
    }
    const metaHits = [];
    METAPHOR_PATTERNS.forEach((re) => {
      const ms = combined.match(re);
      if (ms) metaHits.push(...ms);
    });
    const uniqMeta = uniqueList(metaHits);
    if (uniqMeta.length) {
      warnings.push({ code: 'metaphor_forbidden', message: `文学比喻词：${uniqMeta.join('、')}` });
    }
    const motionHits = STATIC_MOTION_TERMS.filter((t) => imageScan.includes(t));
    if (motionHits.length) {
      warnings.push({ code: 'static_image_motion_term', message: `首帧含过程词：${motionHits.join('、')}` });
    }

    const srcLinesRaw = cleanStr(opts.sourceScript ?? block.sourceScript ?? '');
    if (srcLinesRaw) {
      const allowedNorm = srcLinesRaw.split(/\n+/).map(normMatch).filter(Boolean);
      const allowedAll = allowedNorm.join('');
      const unapproved = [];
      shots.forEach((sh) => {
        if (!sh.dialogue) return;
        const nq = normMatch(sh.dialogue);
        if (!nq) return;
        const ok = allowedNorm.some((a) => a.includes(nq)) || allowedAll.includes(nq);
        if (!ok) unapproved.push(sh.dialogue);
      });
      if (unapproved.length) {
        errors.push({ code: 'unapproved_dialogue', message: `新增未授权台词：${unapproved.map((d) => `「${d}」`).join('、')}` });
      }
    }

    lockResult.warnings.forEach((lw) => warnings.push(lw));
    imageSanitizeReport.warnings.forEach((sw) => warnings.push({ ...sw, target: 'image_prompt' }));
    videoSanitizeReport.warnings.forEach((sw) => warnings.push({ ...sw, target: 'video_prompt' }));
    contractWarnings.forEach((cw) => warnings.push(cw));

    return {
      ok: errors.length === 0,
      image_prompt,
      imagePromptLocks: { ...lockResult, crossConsistent, shotLockResults },
      video_prompt,
      photographyParams: inferredPhoto,
      sanitizeReport: imageSanitizeReport,
      videoSanitizeReport,
      contractValidation: {
        ok: contractWarnings.length === 0,
        image: imageContractValidation,
        video: videoContractValidation,
        warnings: contractWarnings,
      },
      segments,
      shotMappings,
      shotEstimates,
      totalSec,
      timelineSec: cursor,
      scenesUsed,
      errors,
      warnings,
    };
  }

  const PRESET_CLEAN = {
    scene: '@天台走廊',
    characters: '@林默 @顾沉',
    sceneProfile: {
      location: '废弃写字楼顶层天台走廊',
      timeOfDay: '黄昏',
      anchors: '锈蚀铁栏杆、半开消防通道门、积水反光水泥地',
    },
    characterProfiles: {
      林默: {
        age: '28岁',
        appearance: '利落短发，左眉尾淡疤，冷峻单眼皮',
        outfit: '深灰色长款风衣，黑色高领毛衣，皮质斜挎包',
      },
      顾沉: {
        age: '31岁',
        appearance: '偏分黑发，金丝半框眼镜，瘦削下颌线',
        outfit: '藏青色双排扣西装，浅灰衬衫，银色腕表',
      },
    },
    bgmPrompt: '低频脉冲悬疑弦乐，渐强后留白',
    sfx: '皮鞋轻踏水泥地，远处电梯提示音，轻微风声',
    emotionBeat: '强度 7/10 · 压迫、警惕、对峙升级',
    sourceScript: '资料我只带了一半。\n另一半在你手里？',
    shots: [
      {
        scene: '@天台走廊',
        camera: '中近景缓推',
        action: '林默停步侧身，右手按住风衣口袋，目光直视顾沉',
        dialogue: '资料我只带了一半。',
        atmosphere: '冷青色顶灯与斜射暖黄夕阳交界',
        durationSec: 5,
      },
      {
        scene: '@天台走廊',
        camera: '反打特写微摇',
        action: '顾沉抬起左手看表，嘴角收平，缓缓迈近半步',
        dialogue: '另一半在你手里？',
        atmosphere: '阴影拉长，空气安静克制',
        durationSec: 5,
      },
    ],
  };

  const PRESET_VIOLATION = {
    scene: '@天台走廊',
    characters: '@林默 @顾沉',
    bgmPrompt: '急促打击乐叠加高频蜂鸣',
    sfx: '玻璃轻响、急促呼吸声',
    emotionBeat: '强度 9/10 · 惊疑、冲突爆发',
    sourceScript: '把芯片交出来。',
    shots: [
      {
        scene: '@天台走廊',
        camera: '急推近景',
        action: '林默心中暗想对方早有埋伏，眼神如同刀锋一样冰冷',
        dialogue: '把芯片交出来，不然我现在就毁了它。',
        atmosphere: '冷暖强烈对撞，仿佛风暴将至',
        durationSec: 4,
      },
      {
        scene: '@地下车库',
        camera: '手持晃动中景',
        action: '顾沉内心感到不安，往后退了一步',
        dialogue: '你根本不知道你在跟谁作对。',
        atmosphere: '昏黄钠灯频闪',
        durationSec: 5,
      },
    ],
  };

  let currentBlock = JSON.parse(JSON.stringify(PRESET_CLEAN));
  let activeNodeId = null;
  let showLockCompare = true;

  function formatPropsValue(raw) {
    if (typeof raw === 'string') return raw;
    if (Array.isArray(raw)) {
      return raw
        .map((p) => (typeof p === 'string' ? p : (p && (p.name || p.propId || p.id)) || ''))
        .filter(Boolean)
        .join('，');
    }
    return '';
  }

  function saveCanvasState() {
    if (typeof saveLocal === 'function') {
      try { saveLocal(); } catch (_) {}
    } else if (typeof window !== 'undefined' && typeof window.saveLocal === 'function') {
      try { window.saveLocal(); } catch (_) {}
    }
  }

  function resolveActiveNode() {
    if (typeof state === 'undefined' || !state || !Array.isArray(state.nodes)) return null;
    if (activeNodeId !== null && activeNodeId !== undefined && activeNodeId !== '') {
      const hit = state.nodes.find((n) => n && String(n.id) === String(activeNodeId));
      if (hit) return hit;
    }
    if (typeof selectedIds !== 'undefined' && selectedIds && selectedIds.size === 1) {
      const onlyId = Array.from(selectedIds)[0];
      const sel = state.nodes.find((n) => n && String(n.id) === String(onlyId) && (n.type === 'video' || n.type === 'script'));
      if (sel) return sel;
    }
    return null;
  }

  function loadBlockFromNode(nodeOrId) {
    let node = nodeOrId;
    if (typeof nodeOrId === 'string' || typeof nodeOrId === 'number') {
      node = (typeof state !== 'undefined' && state && Array.isArray(state.nodes))
        ? state.nodes.find((n) => n && String(n.id) === String(nodeOrId))
        : null;
    }
    if (!node || typeof node !== 'object') return false;
    activeNodeId = node.id;
    const d = node.data && typeof node.data === 'object' ? node.data : {};
    if (d.scene !== undefined) currentBlock.scene = d.scene;
    if (d.characters !== undefined) currentBlock.characters = d.characters;
    if (d.bgmPrompt !== undefined) currentBlock.bgmPrompt = d.bgmPrompt;
    if (d.sfx !== undefined) currentBlock.sfx = d.sfx;
    if (d.emotionBeat !== undefined) currentBlock.emotionBeat = d.emotionBeat;
    if (d.era !== undefined) currentBlock.era = d.era;
    if (d.props !== undefined) currentBlock.props = Array.isArray(d.props) ? JSON.parse(JSON.stringify(d.props)) : d.props;
    if (d.movement !== undefined) currentBlock.movement = d.movement;
    if (d.isGridSheet !== undefined) currentBlock.isGridSheet = Boolean(d.isGridSheet);
    if (d.isStatic !== undefined) currentBlock.isStatic = Boolean(d.isStatic);
    if (d.endFrameCamera !== undefined) currentBlock.endFrameCamera = d.endFrameCamera;
    if (d.cameraEvolution !== undefined) currentBlock.cameraEvolution = d.cameraEvolution;
    if (d.sourceScript !== undefined) currentBlock.sourceScript = d.sourceScript;
    if (d.sceneProfile && typeof d.sceneProfile === 'object') {
      currentBlock.sceneProfile = JSON.parse(JSON.stringify(d.sceneProfile));
    }
    if (d.characterProfiles && typeof d.characterProfiles === 'object') {
      currentBlock.characterProfiles = JSON.parse(JSON.stringify(d.characterProfiles));
    }
    if (Array.isArray(d.shots) && d.shots.length > 0) {
      currentBlock.shots = JSON.parse(JSON.stringify(d.shots));
    }
    return true;
  }

  function persistCurrentBlockToNode(targetNodeOrId) {
    let target = null;
    if (targetNodeOrId !== undefined && targetNodeOrId !== null) {
      if (typeof targetNodeOrId === 'object') target = targetNodeOrId;
      else if (typeof state !== 'undefined' && state && Array.isArray(state.nodes)) {
        target = state.nodes.find((n) => n && String(n.id) === String(targetNodeOrId)) || null;
      }
    } else {
      target = resolveActiveNode();
    }
    if (!target || typeof target !== 'object') return { ok: false, persisted: false };
    activeNodeId = target.id;
    const d = target.data || (target.data = {});
    const scalarKeys = ['scene', 'characters', 'bgmPrompt', 'sfx', 'emotionBeat', 'era', 'movement', 'sourceScript', 'endFrameCamera', 'cameraEvolution'];
    scalarKeys.forEach((k) => {
      if (currentBlock[k] !== undefined) d[k] = currentBlock[k];
    });
    if (currentBlock.props !== undefined) {
      d.props = Array.isArray(currentBlock.props) ? JSON.parse(JSON.stringify(currentBlock.props)) : currentBlock.props;
    }
    if (currentBlock.isGridSheet !== undefined) d.isGridSheet = Boolean(currentBlock.isGridSheet);
    if (currentBlock.isStatic !== undefined) d.isStatic = Boolean(currentBlock.isStatic);
    if (currentBlock.sceneProfile && typeof currentBlock.sceneProfile === 'object') {
      d.sceneProfile = JSON.parse(JSON.stringify(currentBlock.sceneProfile));
    }
    if (currentBlock.characterProfiles && typeof currentBlock.characterProfiles === 'object') {
      d.characterProfiles = JSON.parse(JSON.stringify(currentBlock.characterProfiles));
    }
    if (Array.isArray(currentBlock.shots)) {
      d.shots = JSON.parse(JSON.stringify(currentBlock.shots));
    }
    saveCanvasState();
    return { ok: true, persisted: true, nodeId: target.id };
  }

  function applyDualPromptsToNode(targetNodeOrId, dualResult) {
    let target = null;
    if (targetNodeOrId !== undefined && targetNodeOrId !== null) {
      if (typeof targetNodeOrId === 'object') target = targetNodeOrId;
      else if (typeof state !== 'undefined' && state && Array.isArray(state.nodes)) {
        target = state.nodes.find((n) => n && String(n.id) === String(targetNodeOrId)) || null;
      }
    } else {
      target = resolveActiveNode();
    }
    if (!target || typeof target !== 'object') {
      return { ok: false, applied: false, reason: 'NO_ACTIVE_NODE' };
    }
    const res = (dualResult && typeof dualResult === 'object')
      ? dualResult
      : generateDualPrompts(currentBlock);
    activeNodeId = target.id;
    const d = target.data || (target.data = {});
    const imgP = typeof res.image_prompt === 'string' ? res.image_prompt : '';
    const vidP = typeof res.video_prompt === 'string' ? res.video_prompt : '';
    d.image_prompt = imgP;
    d.video_prompt = vidP;
    d.prompt = target.type === 'image' ? (imgP || vidP) : (vidP || imgP);
    if (typeof res.lastFramePrompt === 'string' && res.lastFramePrompt.trim()) {
      d.lastFramePrompt = res.lastFramePrompt.trim();
    }
    saveCanvasState();
    if (typeof updateNodePatch === 'function') {
      try { updateNodePatch(target.id); } catch (_) {}
    } else if (typeof rerenderSingleNode === 'function') {
      try { rerenderSingleNode(target.id); } catch (_) {}
    } else if (typeof renderNodes === 'function') {
      try { renderNodes(); } catch (_) {}
    }
    return {
      ok: true,
      applied: true,
      nodeId: target.id,
      prompt: d.prompt,
      image_prompt: d.image_prompt,
      video_prompt: d.video_prompt,
    };
  }

  function copyText(text, label) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => {
        if (typeof toast === 'function') toast(`已复制 ${label}`, 'ok');
      }).catch(() => {});
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (_) {}
      ta.remove();
      if (typeof toast === 'function') toast(`已复制 ${label}`, 'ok');
    }
  }

  function renderModal() {
    const body = document.getElementById('huobaoPromptBody');
    if (!body) return;
    const res = generateDualPrompts(currentBlock);

    const statusBadge = res.errors.length
      ? `<span class="hb-badge err">校验未通过 · ${res.errors.length} 错误 / ${res.warnings.length} 警告</span>`
      : res.warnings.length
        ? `<span class="hb-badge warn">可生成 · ${res.warnings.length} 警告</span>`
        : `<span class="hb-badge ok">校验通过 · 0 错误 / 0 警告</span>`;

    const shotsHtml = (currentBlock.shots || []).map((sh, idx) => {
      const map = res.shotMappings[idx];
      const est = res.shotEstimates[idx];
      const estBadge = est.effectiveChars > 0
        ? `<span class="hb-badge ${sh.durationSec < est.minSec ? 'err' : sh.durationSec < est.maxSec ? 'warn' : 'ok'}">估时 ${est.minSec}-${est.maxSec}s（${est.cjkChars}字）</span>`
        : `<span class="hb-badge info">无台词</span>`;
      return `
        <div class="hb-shot-card" data-hb-shot="${idx}">
          <div class="hb-shot-head">
            <span class="hb-shot-title">【镜头${idx + 1}】</span>
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              <span class="hb-badge info">${safeHtml(map ? map.mappingText : '')}</span>
              ${estBadge}
            </div>
          </div>
          <div class="hb-shot-grid">
            <div class="hb-field"><label>时长(${SHOT_MIN_SEC}-${SHOT_MAX_SEC}s)</label><input class="hb-input" type="number" min="${SHOT_MIN_SEC}" max="${SHOT_MAX_SEC}" step="1" data-hb-field="durationSec" value="${safeAttr(sh.durationSec)}"></div>
            <div class="hb-field"><label>场景@</label><input class="hb-input" data-hb-field="scene" value="${safeAttr(sh.scene)}"></div>
            <div class="hb-field"><label>景别运镜</label><input class="hb-input" data-hb-field="camera" value="${safeAttr(sh.camera)}"></div>
            <div class="hb-field"><label>角色动作表情</label><input class="hb-input" data-hb-field="action" value="${safeAttr(sh.action)}"></div>
            <div class="hb-field"><label>对白</label><input class="hb-input" data-hb-field="dialogue" value="${safeAttr(sh.dialogue)}"></div>
            <div class="hb-field"><label>氛围</label><input class="hb-input" data-hb-field="atmosphere" value="${safeAttr(sh.atmosphere)}"></div>
            <div class="hb-field"><label>尾帧机位 (endFrameCamera)</label><input class="hb-input" data-hb-field="endFrameCamera" value="${safeAttr(sh.endFrameCamera || '')}" placeholder="例：特写落点"></div>
            <div class="hb-field"><label>运镜演化 (cameraEvolution)</label><input class="hb-input" data-hb-field="cameraEvolution" value="${safeAttr(sh.cameraEvolution || '')}" placeholder="例：由中景缓推至面部特写"></div>
            <div class="hb-field"><label>单镜道具 (props)</label><input class="hb-input" data-hb-field="props" value="${safeAttr(formatPropsValue(sh.props))}" placeholder="例：折扇，玉佩"></div>
          </div>
        </div>
      `;
    }).join('');

    const valChips = [
      ...res.errors.map((e) => `<span class="hb-badge err">[${safeHtml(e.code)}] ${safeHtml(e.message)}</span>`),
      ...res.warnings.map((w) => `<span class="hb-badge warn">[${safeHtml(w.code)}] ${safeHtml(w.message)}</span>`),
    ];
    if (valChips.length === 0) {
      valChips.push(`<span class="hb-badge ok">全部 6 项规则校验通过：同场景 / ${BLOCK_MIN_SEC}-${BLOCK_MAX_SEC}s / ${SHOT_MIN_SEC}-${SHOT_MAX_SEC}s 估时（${CJK_CPS_MIN}-${CJK_CPS_MAX} 字/秒，中值 ${CJK_CPS_NOMINAL.toFixed(1)}，缓冲 ${ACTION_BUFFER_SEC.toFixed(1)}s）/ 推荐 ${SHOT_SEG_REC_MIN}-${SHOT_SEG_REC_MAX}×${SEGMENT_SEC}s 段（上限 ${SHOT_SEG_HARD_MAX} 段）/ 禁心理与比喻 / 无新增台词</span>`);
    }

    body.innerHTML = `
      <div class="hb-toolbar">
        <div class="hb-toolbar-group">
          <button class="btn" id="btnHbPresetClean" type="button">合规样例</button>
          <button class="btn" id="btnHbPresetWarn" type="button">告警演示样例</button>
          <button class="btn" id="btnHbAddShot" type="button">+ 添加镜头</button>
        </div>
        <div class="hb-toolbar-group">
          <span class="hb-badge info">段落总时长：${res.totalSec}s（要求 ${BLOCK_MIN_SEC}-${BLOCK_MAX_SEC}s）</span>
          ${statusBadge}
        </div>
      </div>

      <div class="hb-grid-meta">
        <div class="hb-field"><label>场景 @引用</label><input class="hb-input" id="hbMetaScene" value="${safeAttr(currentBlock.scene)}"></div>
        <div class="hb-field"><label>出场人物 @引用</label><input class="hb-input" id="hbMetaChars" value="${safeAttr(currentBlock.characters)}"></div>
        <div class="hb-field"><label>BGM 提示 (bgmPrompt)</label><input class="hb-input" id="hbMetaBgm" value="${safeAttr(currentBlock.bgmPrompt)}"></div>
        <div class="hb-field"><label>音效 (sfx)</label><input class="hb-input" id="hbMetaSfx" value="${safeAttr(currentBlock.sfx)}"></div>
        <div class="hb-field"><label>情绪落点 (emotionBeat)</label><input class="hb-input" id="hbMetaEmotion" value="${safeAttr(currentBlock.emotionBeat)}"></div>
      </div>

      <div class="hb-grid-meta" id="hbContractControls">
        <div class="hb-field">
          <label>时代背景 (era)</label>
          <select class="hb-input" id="hbMetaEra">
            <option value=""${!currentBlock.era ? ' selected' : ''}>自动检测</option>
            <option value="ancient"${currentBlock.era === 'ancient' ? ' selected' : ''}>古装 (ancient)</option>
            <option value="modern"${currentBlock.era === 'modern' ? ' selected' : ''}>现代 (modern)</option>
          </select>
        </div>
        <div class="hb-field"><label>道具 (props，逗号分隔或 JSON)</label><input class="hb-input" id="hbMetaProps" value="${safeAttr(formatPropsValue(currentBlock.props))}" placeholder="例：玉佩，折扇"></div>
        <div class="hb-field">
          <label>运镜类型 (movement)</label>
          <select class="hb-input" id="hbMetaMovement">
            <option value=""${!currentBlock.movement ? ' selected' : ''}>自动推断</option>
            <option value="static"${currentBlock.movement === 'static' ? ' selected' : ''}>static 固定</option>
            <option value="push"${currentBlock.movement === 'push' ? ' selected' : ''}>push 推镜</option>
            <option value="pull"${currentBlock.movement === 'pull' ? ' selected' : ''}>pull 拉镜</option>
            <option value="pan"${currentBlock.movement === 'pan' ? ' selected' : ''}>pan 摇/移镜</option>
            <option value="orbit"${currentBlock.movement === 'orbit' ? ' selected' : ''}>orbit 环绕</option>
            <option value="handheld"${currentBlock.movement === 'handheld' ? ' selected' : ''}>handheld 手持</option>
          </select>
        </div>
        <div class="hb-field" style="flex-direction:row;align-items:center;gap:12px;padding-top:16px;">
          <label style="display:flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="hbMetaGridSheet"${currentBlock.isGridSheet ? ' checked' : ''}> 设定表 (isGridSheet)</label>
          <label style="display:flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="hbMetaIsStatic"${currentBlock.isStatic ? ' checked' : ''}> 固定镜 (isStatic)</label>
        </div>
        <div class="hb-field" style="justify-content:flex-end;">
          ${res.contractValidation && !res.contractValidation.ok
            ? `<span class="hb-badge warn" id="hbContractBadge">契约告警 ${res.contractValidation.warnings.length} 项</span>`
            : `<span class="hb-badge ok" id="hbContractBadge">契约校验通过</span>`}
        </div>
      </div>

      <div class="hb-shots-list">${shotsHtml}</div>

      <div class="hb-field">
        <label>源剧本台词白名单（每行一句，用于 unapproved_dialogue 新增台词拦截）</label>
        <textarea class="hb-textarea" id="hbSourceScript" rows="2">${safeHtml(currentBlock.sourceScript || '')}</textarea>
      </div>

      ${(() => {
        const lr = res.imagePromptLocks || { characterLocks: [], sceneLock: null, lockHash: '', crossConsistent: true, shotLockResults: [] };
        const charAllOk = lr.characterLocks.length > 0 && lr.characterLocks.every((c) => c.complete);
        const sceneOk = Boolean(lr.sceneLock && lr.sceneLock.complete);
        const charBadge = charAllOk
          ? `<span class="hb-badge ok" data-testid="badge-char-lock">角色锁定 ✓ (${lr.characterLocks.length})</span>`
          : `<span class="hb-badge warn" data-testid="badge-char-lock">角色锁定 缺字段</span>`;
        const sceneBadge = sceneOk
          ? `<span class="hb-badge ok" data-testid="badge-scene-lock">场景锁定 ✓</span>`
          : `<span class="hb-badge warn" data-testid="badge-scene-lock">场景锁定 缺字段</span>`;
        const hashBadge = lr.crossConsistent
          ? `<span class="hb-badge ok" data-testid="badge-lock-hash">跨镜一致 ${safeHtml(lr.lockHash)}</span>`
          : `<span class="hb-badge err" data-testid="badge-lock-hash">跨镜漂移 ${safeHtml(lr.lockHash)}</span>`;
        const sp = currentBlock.sceneProfile || {};
        const charCardsHtml = lr.characterLocks.map((c) => `
          <div class="hb-lock-entity" data-hb-char="${safeAttr(c.name)}">
            <div class="hb-lock-entity-title">
              <span>@${safeHtml(c.name)}</span>
              <span class="hb-badge ${c.complete ? 'ok' : 'warn'}">${c.complete ? '完整' : '缺字段'} · fp=${safeHtml(c.lockHash)}</span>
            </div>
            <div class="hb-lock-grid">
              <div class="hb-field"><label>年龄</label><input class="hb-input" data-hb-char-field="age" value="${safeAttr(c.age)}" placeholder="待填"></div>
              <div class="hb-field"><label>外观/不可变特征</label><input class="hb-input" data-hb-char-field="appearance" value="${safeAttr(c.appearance)}" placeholder="待填"></div>
              <div class="hb-field"><label>服装/造型</label><input class="hb-input" data-hb-char-field="outfit" value="${safeAttr(c.outfit)}" placeholder="待填"></div>
            </div>
          </div>
        `).join('');
        const compareRowsHtml = (lr.shotLockResults || []).map((sr) => `
          <div class="hb-lock-compare-row">
            <span>【镜头${sr.shotIndex}】场景:${safeHtml(sr.sceneLock ? sr.sceneLock.name : '待填')} · 角色:${safeHtml(sr.characterLocks.map((c) => c.name).join('/') || '待填')}</span>
            <span class="hb-fp">fp=${safeHtml(sr.lockHash)}</span>
          </div>
        `).join('');
        return `
        <div class="hb-lock-panel" id="hbLockPanel">
          <div class="hb-lock-head">
            <span class="hb-lock-title">image_prompt 跨镜一致性锁定（#3）</span>
            <div class="hb-lock-badges">
              ${charBadge}
              ${sceneBadge}
              ${hashBadge}
              <button class="btn" id="btnHbRebuildLocks" type="button" style="padding:2px 8px;font-size:11px;">重新组装锁定</button>
              <button class="btn" id="btnHbToggleLockCompare" type="button" style="padding:2px 8px;font-size:11px;">多分镜锁定对比</button>
            </div>
          </div>
          <div class="hb-lock-entity">
            <div class="hb-lock-entity-title">
              <span>场景锁定 @${safeHtml(lr.sceneLock ? lr.sceneLock.name : '未填')}</span>
              <span class="hb-badge ${sceneOk ? 'ok' : 'warn'}">${sceneOk ? '完整' : '缺字段'} · fp=${safeHtml(lr.sceneLock ? lr.sceneLock.lockHash : '--------')}</span>
            </div>
            <div class="hb-lock-grid">
              <div class="hb-field"><label>地点 (location)</label><input class="hb-input" id="hbSceneLoc" value="${safeAttr(sp.location || (lr.sceneLock ? lr.sceneLock.location : ''))}" placeholder="待填"></div>
              <div class="hb-field"><label>时间 (timeOfDay)</label><input class="hb-input" id="hbSceneTime" value="${safeAttr(sp.timeOfDay || (lr.sceneLock ? lr.sceneLock.timeOfDay : ''))}" placeholder="待填"></div>
              <div class="hb-field"><label>关键锚点 (anchors)</label><input class="hb-input" id="hbSceneAnchors" value="${safeAttr(sp.anchors || (lr.sceneLock ? lr.sceneLock.anchors : ''))}" placeholder="待填"></div>
            </div>
          </div>
          ${charCardsHtml}
          <div class="hb-lock-compare" id="hbLockCompareBox" style="display:${showLockCompare ? 'flex' : 'none'};">
            <div style="font-size:11px;font-weight:700;color:#e2e8f0;">多分镜锁定指纹对比（同角色/场景须完全一致）</div>
            ${compareRowsHtml}
          </div>
        </div>`;
      })()}
      <div class="hb-val-box">
        <div style="font-size:11.5px;font-weight:700;color:#e2e8f0;">结构化校验结果</div>
        <div class="hb-val-list">${valChips.join('')}</div>
      </div>

      <div class="hb-dual-grid">
        <div class="hb-preview-card">
          <div class="hb-preview-head">
            <span>image_prompt（首帧静态画面）</span>
            <div style="display:flex;gap:6px;align-items:center;">
              <button class="btn" id="btnApplyPromptsToNode" type="button" style="padding:2px 8px;font-size:11px;">写入当前节点</button>
              <button class="btn" id="btnCopyImgPrompt" type="button" style="padding:2px 8px;font-size:11px;">复制 image_prompt</button>
            </div>
          </div>
          <pre class="hb-pre" id="hbImagePromptOut">${safeHtml(res.image_prompt)}</pre>
        </div>
        <div class="hb-preview-card">
          <div class="hb-preview-head">
            <span>video_prompt（每 ${SEGMENT_SEC} 秒连续分段 + 【镜头N】映射，推荐 ${SHOT_SEG_REC_MIN}-${SHOT_SEG_REC_MAX} 段 / 上限 ${SHOT_SEG_HARD_MAX} 段）</span>
            <button class="btn" id="btnCopyVidPrompt" type="button" style="padding:2px 8px;font-size:11px;">复制 video_prompt</button>
          </div>
          <pre class="hb-pre" id="hbVideoPromptOut">${safeHtml(res.video_prompt)}</pre>
        </div>
      </div>
    `;

    body.querySelector('#btnHbPresetClean')?.addEventListener('click', () => {
      currentBlock = JSON.parse(JSON.stringify(PRESET_CLEAN));
      persistCurrentBlockToNode();
      renderModal();
    });
    body.querySelector('#btnHbPresetWarn')?.addEventListener('click', () => {
      currentBlock = JSON.parse(JSON.stringify(PRESET_VIOLATION));
      persistCurrentBlockToNode();
      renderModal();
    });
    body.querySelector('#btnHbAddShot')?.addEventListener('click', () => {
      currentBlock.shots.push({
        scene: currentBlock.scene,
        camera: '中景固定',
        action: '角色停住脚步看向门外',
        dialogue: '',
        atmosphere: '环境光稳定',
        durationSec: 4,
      });
      persistCurrentBlockToNode();
      renderModal();
    });
    body.querySelector('#btnCopyImgPrompt')?.addEventListener('click', () => copyText(res.image_prompt, 'image_prompt'));
    body.querySelector('#btnCopyVidPrompt')?.addEventListener('click', () => copyText(res.video_prompt, 'video_prompt'));
    body.querySelector('#btnApplyPromptsToNode')?.addEventListener('click', () => {
      const applied = applyDualPromptsToNode(undefined, res);
      if (applied.ok) {
        if (typeof toast === 'function') toast(`已写入节点 ${applied.nodeId} 的 prompt / image_prompt / video_prompt`, 'ok');
      } else {
        if (typeof toast === 'function') toast('请先在画布中选中一个视频或剧本节点', 'warn');
      }
    });
    body.querySelector('#btnHbRebuildLocks')?.addEventListener('click', () => {
      renderModal();
      if (typeof toast === 'function') toast('已重新组装 image_prompt 锁定块', 'ok');
    });
    body.querySelector('#btnHbToggleLockCompare')?.addEventListener('click', () => {
      showLockCompare = !showLockCompare;
      renderModal();
    });
    const bindSceneProf = (id, key) => {
      body.querySelector(id)?.addEventListener('change', (e) => {
        if (!currentBlock.sceneProfile) currentBlock.sceneProfile = {};
        currentBlock.sceneProfile[key] = e.target.value;
        persistCurrentBlockToNode();
        renderModal();
      });
    };
    bindSceneProf('#hbSceneLoc', 'location');
    bindSceneProf('#hbSceneTime', 'timeOfDay');
    bindSceneProf('#hbSceneAnchors', 'anchors');
    body.querySelectorAll('[data-hb-char]').forEach((card) => {
      const cname = card.getAttribute('data-hb-char');
      card.querySelectorAll('[data-hb-char-field]').forEach((inp) => {
        inp.addEventListener('change', (e) => {
          const field = e.target.getAttribute('data-hb-char-field');
          if (!currentBlock.characterProfiles) currentBlock.characterProfiles = {};
          if (!currentBlock.characterProfiles[cname]) currentBlock.characterProfiles[cname] = {};
          currentBlock.characterProfiles[cname][field] = e.target.value;
          persistCurrentBlockToNode();
          renderModal();
        });
      });
    });

    const bindMeta = (id, key) => {
      body.querySelector(id)?.addEventListener('change', (e) => {
        currentBlock[key] = e.target.value;
        persistCurrentBlockToNode();
        renderModal();
      });
    };
    bindMeta('#hbMetaScene', 'scene');
    bindMeta('#hbMetaChars', 'characters');
    bindMeta('#hbMetaBgm', 'bgmPrompt');
    bindMeta('#hbMetaSfx', 'sfx');
    bindMeta('#hbMetaEmotion', 'emotionBeat');
    bindMeta('#hbSourceScript', 'sourceScript');
    bindMeta('#hbMetaEra', 'era');
    bindMeta('#hbMetaProps', 'props');
    bindMeta('#hbMetaMovement', 'movement');
    body.querySelector('#hbMetaGridSheet')?.addEventListener('change', (e) => {
      currentBlock.isGridSheet = Boolean(e.target.checked);
      persistCurrentBlockToNode();
      renderModal();
    });
    body.querySelector('#hbMetaIsStatic')?.addEventListener('change', (e) => {
      currentBlock.isStatic = Boolean(e.target.checked);
      persistCurrentBlockToNode();
      renderModal();
    });

    body.querySelectorAll('[data-hb-shot]').forEach((card) => {
      const idx = Number(card.getAttribute('data-hb-shot'));
      card.querySelectorAll('[data-hb-field]').forEach((inp) => {
        inp.addEventListener('change', (e) => {
          const field = e.target.getAttribute('data-hb-field');
          currentBlock.shots[idx][field] = field === 'durationSec' ? Number(e.target.value) : e.target.value;
          persistCurrentBlockToNode();
          renderModal();
        });
      });
    });
  }

  function openModal(nodeOrId) {
    const modal = document.getElementById('huobaoPromptModal');
    if (nodeOrId !== undefined && nodeOrId !== null) {
      loadBlockFromNode(nodeOrId);
    } else {
      const autoNode = resolveActiveNode();
      if (autoNode) loadBlockFromNode(autoNode);
    }
    if (!modal) return;
    modal.classList.add('open');
    renderModal();
  }

  function closeModal() {
    const modal = document.getElementById('huobaoPromptModal');
    if (modal) modal.classList.remove('open');
  }

  function renderHuobaoInspectorSection(body, sel) {
    if (!body || !sel || sel.type !== 'video') return;
    const data = sel.data || (sel.data = {});
    const box = document.createElement('div');
    box.className = 'hb-insp-box';
    box.innerHTML = `
      <div class="hb-insp-title">
        <span>分镜增强字段 & 双提示词</span>
        <button class="btn" type="button" id="btnInspOpenHuobao" style="padding:2px 6px;font-size:10.5px;">分段生成</button>
      </div>
      <div class="hb-field"><label>BGM 提示 (bgmPrompt)</label><input class="hb-input" id="inspHbBgm" value="${safeAttr(data.bgmPrompt || '')}" placeholder="例：低频悬疑弦乐，渐强后留白"></div>
      <div class="hb-field"><label>音效 (sfx)</label><input class="hb-input" id="inspHbSfx" value="${safeAttr(data.sfx || '')}" placeholder="例：脚步声、雨滴声"></div>
      <div class="hb-field"><label>情绪落点 (emotionBeat)</label><input class="hb-input" id="inspHbEmotion" value="${safeAttr(data.emotionBeat || '')}" placeholder="例：强度 7/10 · 警惕、对峙"></div>
      <div class="hb-field">
        <label>时代背景 (era)</label>
        <select class="hb-input" id="inspHbEra">
          <option value=""${!data.era ? ' selected' : ''}>自动检测</option>
          <option value="ancient"${data.era === 'ancient' ? ' selected' : ''}>古装 (ancient)</option>
          <option value="modern"${data.era === 'modern' ? ' selected' : ''}>现代 (modern)</option>
        </select>
      </div>
      <div class="hb-field"><label>道具 (props)</label><input class="hb-input" id="inspHbProps" value="${safeAttr(formatPropsValue(data.props))}" placeholder="例：玉佩，折扇"></div>
      <div class="hb-field">
        <label>运镜类型 (movement)</label>
        <select class="hb-input" id="inspHbMovement">
          <option value=""${!data.movement ? ' selected' : ''}>自动推断</option>
          <option value="static"${data.movement === 'static' ? ' selected' : ''}>static 固定</option>
          <option value="push"${data.movement === 'push' ? ' selected' : ''}>push 推镜</option>
          <option value="pull"${data.movement === 'pull' ? ' selected' : ''}>pull 拉镜</option>
          <option value="pan"${data.movement === 'pan' ? ' selected' : ''}>pan 摇/移镜</option>
          <option value="orbit"${data.movement === 'orbit' ? ' selected' : ''}>orbit 环绕</option>
          <option value="handheld"${data.movement === 'handheld' ? ' selected' : ''}>handheld 手持</option>
        </select>
      </div>
    `;
    body.appendChild(box);
    const bindInspField = (id, key) => {
      box.querySelector(id)?.addEventListener('change', (e) => {
        data[key] = e.target.value;
        if (activeNodeId !== null && String(activeNodeId) === String(sel.id)) {
          currentBlock[key] = data[key];
        }
        saveCanvasState();
      });
    };
    bindInspField('#inspHbBgm', 'bgmPrompt');
    bindInspField('#inspHbSfx', 'sfx');
    bindInspField('#inspHbEmotion', 'emotionBeat');
    bindInspField('#inspHbEra', 'era');
    bindInspField('#inspHbProps', 'props');
    bindInspField('#inspHbMovement', 'movement');
    box.querySelector('#btnInspOpenHuobao')?.addEventListener('click', () => {
      openModal(sel.id);
    });
  }

  function init() {
    document.getElementById('btnHuobaoPrompt')?.addEventListener('click', openModal);
    document.getElementById('btnCloseHuobaoPrompt')?.addEventListener('click', closeModal);
    document.getElementById('huobaoPromptModal')?.addEventListener('click', (e) => {
      if (e.target.id === 'huobaoPromptModal') closeModal();
    });
  }

  window.ReelNodeHuobaoPrompt = {
    generateDualPrompts,
    composeImagePromptLocks,
    composeLockedImagePrompt,
    computeLockHash,
    estimateDialogueDuration,
    stripNonComplianceMetadata,
    stripImagePromptLocks,
    CHAR_LOCK_BLOCK_REGEX,
    SCENE_LOCK_BLOCK_REGEX,
    PROP_LOCK_BLOCK_REGEX,
    PROMPT_CONTRACTS,
    FRAME_CONSTRAINT,
    ANTI_SPLIT_NEGATIVE_PROMPT,
    SEEDANCE_BLOCK_ORDER,
    SEEDANCE_CAMERA_NON_INHERIT_LINE,
    SEEDANCE_REF_SCOPE_LINE,
    H3_TASK_TYPES,
    H3_RETENTION_TERMS,
    H3_CAMERA_MOVEMENTS,
    mapH3CameraMovement,
    mapH3RetentionTerm,
    timeBucketOf,
    deriveWardrobeFromLock,
    extractPropsFromText,
    mergePropRecords,
    resolveCharacterLock,
    resolveSceneLock,
    resolvePropLock,
    validateImagePromptLocks,
    checkCrossShotLockConsistency,
    validateSceneSheetPrompt,
    markShotStaleOnActionChange,
    formatFirstToLastMotionRule,
    getPromptContractLines,
    formatPropScaleContract,
    detectEraFromText,
    detectModernPropBoilerplate,
    stripModernPropBoilerplate,
    stripUnlistedCharacterClauses,
    stripOrphanPositionClauses,
    stripSceneAppearanceFragments,
    sanitizeFramePrompt,
    validatePromptContracts,
    normalizeMovementType,
    buildLastFramePrompt,
    buildPropSheetPrompt,
    buildPropSheetPromptDetailed,
    inferPhotographyParams,
    isGridSheetContext,
    isStaticCamera,
    stripCharacterNames,
    validateVideoBodyNoNames,
    compileH3Ref2VA,
    compileSeedance,
    compileFlow,
    compileVideoPrompt,
    validateVoiceReferences,
    openModal,
    closeModal,
    renderModal,
    loadBlockFromNode,
    persistCurrentBlockToNode,
    applyDualPromptsToNode,
    getCurrentBlock: () => JSON.parse(JSON.stringify(currentBlock)),
    setCurrentBlock: (next, nodeOrId) => {
      if (next && typeof next === 'object') currentBlock = JSON.parse(JSON.stringify(next));
      if (nodeOrId !== undefined) persistCurrentBlockToNode(nodeOrId);
      return JSON.parse(JSON.stringify(currentBlock));
    },
    PRESET_CLEAN,
    PRESET_VIOLATION,
    RULES: {
      SEGMENT_SEC,
      FLOW_CLIP_SEC,
      FLOW_CLIP_MIN_MERGE_SEC,
      BLOCK_MIN_SEC,
      BLOCK_MAX_SEC,
      SHOT_MIN_SEC,
      SHOT_MAX_SEC,
      SHOT_DEFAULT_SEC,
      SHOT_SEG_REC_MIN,
      SHOT_SEG_REC_MAX,
      SHOT_SEG_HARD_MAX,
      CJK_CPS_MIN,
      CJK_CPS_MAX,
      CJK_CPS_NOMINAL,
      ACTION_BUFFER_SEC,
      LATIN_WORD_TO_CJK_WEIGHT,
      PSYCHOLOGY_TERMS,
      STATIC_MOTION_TERMS,
    },
  };
  window.renderHuobaoInspectorSection = renderHuobaoInspectorSection;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
