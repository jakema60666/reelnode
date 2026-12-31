/* Q3: Visual Lighting Preset Picker Interactive Controller
 * Works seamlessly both with backend HTTP API (/api/lighting-presets/*)
 * and offline under file:// via localStorage.
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'reelnode_lighting_presets_v1';
  var LIGHTING_BLOCK_REGEX = /\s*\[\[LIGHTING:[\s\S]*?\]\]\s*/g;

  var KEY_LIGHT_PRESETS = [
    { id: 'key_rembrandt_left', name: '伦勃朗光（左）', nameEn: 'Rembrandt Left', azimuthDeg: -45, elevationDeg: 45, hardness: 'medium', colorTempK: 4200, colorHex: '#fde68a', promptTag: '伦勃朗左45°', promptDesc: 'Rembrandt lighting from camera-left 45° elevated key, classic cheek triangle highlight, sculpted shadow side' },
    { id: 'key_rembrandt_right', name: '伦勃朗光（右）', nameEn: 'Rembrandt Right', azimuthDeg: 45, elevationDeg: 45, hardness: 'medium', colorTempK: 4200, colorHex: '#fde68a', promptTag: '伦勃朗右45°', promptDesc: 'Rembrandt lighting from camera-right 45° elevated key, classic cheek triangle highlight, sculpted shadow side' },
    { id: 'key_butterfly', name: '蝴蝶光（派拉蒙）', nameEn: 'Butterfly / Paramount', azimuthDeg: 0, elevationDeg: 55, hardness: 'soft', colorTempK: 5200, colorHex: '#fef3c7', promptTag: '正面高柔光', promptDesc: 'butterfly paramount lighting high directly in front, subtle butterfly shadow under nose, flattering cheekbone glow' },
    { id: 'key_loop_left', name: '环形光（左）', nameEn: 'Loop Left', azimuthDeg: -30, elevationDeg: 35, hardness: 'soft', colorTempK: 5000, colorHex: '#fef9c3', promptTag: '左前30°柔光', promptDesc: 'loop lighting from camera-left 30° slightly elevated, soft short shadow beside nose, balanced portrait modeling' },
    { id: 'key_loop_right', name: '环形光（右）', nameEn: 'Loop Right', azimuthDeg: 30, elevationDeg: 35, hardness: 'soft', colorTempK: 5000, colorHex: '#fef9c3', promptTag: '右前30°柔光', promptDesc: 'loop lighting from camera-right 30° slightly elevated, soft short shadow beside nose, balanced portrait modeling' },
    { id: 'key_split_left', name: '分割光（左）', nameEn: 'Split Left', azimuthDeg: -90, elevationDeg: 10, hardness: 'hard', colorTempK: 3800, colorHex: '#fcd34d', promptTag: '左90°半明半暗', promptDesc: 'dramatic split lighting strictly from camera-left 90°, half face brightly lit and half plunged in deep shadow' },
    { id: 'key_split_right', name: '分割光（右）', nameEn: 'Split Right', azimuthDeg: 90, elevationDeg: 10, hardness: 'hard', colorTempK: 3800, colorHex: '#fcd34d', promptTag: '右90°半明半暗', promptDesc: 'dramatic split lighting strictly from camera-right 90°, half face brightly lit and half plunged in deep shadow' },
    { id: 'key_front_flat', name: '正面顺光', nameEn: 'Front Flat Key', azimuthDeg: 0, elevationDeg: 15, hardness: 'soft', colorTempK: 5600, colorHex: '#f8fafc', promptTag: '均匀顺光', promptDesc: 'even front flat soft key light aligned with camera axis, minimal harsh shadows, clean editorial clarity' },
    { id: 'key_side_back_left', name: '左侧逆光', nameEn: 'Side-Back Left', azimuthDeg: -135, elevationDeg: 30, hardness: 'hard', colorTempK: 4000, colorHex: '#fed7aa', promptTag: '左后逆光', promptDesc: 'strong three-quarter side-backlight from rear-left, bright grazing contour along cheek and shoulder, moody front falloff' },
    { id: 'key_side_back_right', name: '右侧逆光', nameEn: 'Side-Back Right', azimuthDeg: 135, elevationDeg: 30, hardness: 'hard', colorTempK: 4000, colorHex: '#fed7aa', promptTag: '右后逆光', promptDesc: 'strong three-quarter side-backlight from rear-right, bright grazing contour along cheek and shoulder, moody front falloff' },
    { id: 'key_top_overhead', name: '戏剧顶光', nameEn: 'Top Overhead', azimuthDeg: 0, elevationDeg: 85, hardness: 'hard', colorTempK: 4500, colorHex: '#e2e8f0', promptTag: '垂直顶光', promptDesc: 'harsh overhead top-down spotlight, deep eye socket shadows, tense theatrical cinema atmosphere' },
    { id: 'key_under_horror', name: '低位底光', nameEn: 'Under / Uplight', azimuthDeg: 0, elevationDeg: -40, hardness: 'hard', colorTempK: 3200, colorHex: '#fdba74', promptTag: '低位反打', promptDesc: 'eerie low-angle uplight rising from beneath the chin, inverted facial shadows, suspenseful dramatic mood' },
    { id: 'key_high_key_beauty', name: '高调柔光', nameEn: 'High-Key Soft', azimuthDeg: 15, elevationDeg: 30, hardness: 'soft', colorTempK: 5800, colorHex: '#f1f5f9', promptTag: '明亮高调', promptDesc: 'high-key diffused studio lighting, low contrast ratio, airy bright highlights, clean translucent skin tones' },
    { id: 'key_low_key_noir', name: '低调黑色电影', nameEn: 'Low-Key Noir', azimuthDeg: -70, elevationDeg: 40, hardness: 'hard', colorTempK: 3600, colorHex: '#cbd5e1', promptTag: '高反差低调', promptDesc: 'low-key film noir hard key light, steep shadow ratio, deep ink-black negative fill, crisp silver-halide contrast' },
    { id: 'key_window_slat_left', name: '窗格百叶斜射', nameEn: 'Window Slat Left', azimuthDeg: -60, elevationDeg: 32, hardness: 'hard', colorTempK: 4800, colorHex: '#e0f2fe', promptTag: '百叶窗影', promptDesc: 'angled window Venetian blind gobo light from camera-left, crisp parallel shadow stripes across face and background' },
    { id: 'key_neon_duotone', name: '霓虹双色主光', nameEn: 'Neon Duotone', azimuthDeg: -50, elevationDeg: 20, hardness: 'medium', colorTempK: 7500, colorHex: '#38bdf8', promptTag: '赛博双色', promptDesc: 'stylized neon duotone key lighting with cyan-blue wash from left and subtle magenta bounce, glossy cyberpunk ambience' },
    { id: 'key_golden_hour_side', name: '黄金时刻侧光', nameEn: 'Golden Hour Side', azimuthDeg: 75, elevationDeg: 12, hardness: 'soft', colorTempK: 3200, colorHex: '#fbbf24', promptTag: '暖金低角度', promptDesc: 'low-angle golden hour sunlight raking from the right, warm amber skin glow, long poetic atmospheric shadows' },
    { id: 'key_overcast_diffuse', name: '阴天漫射光', nameEn: 'Overcast Diffuse', azimuthDeg: 0, elevationDeg: 65, hardness: 'soft', colorTempK: 6500, colorHex: '#dbeafe', promptTag: '自然柔漫射', promptDesc: 'soft overcast natural daylight overhead, wraparound shadowless diffusion, subtle cool neutral cinematic palette' },
    { id: 'key_moonlight_cool', name: '月光冷调', nameEn: 'Moonlight Cool', azimuthDeg: 120, elevationDeg: 48, hardness: 'medium', colorTempK: 8000, colorHex: '#93c5fd', promptTag: '清冷月色', promptDesc: 'cool blue moonlight key from upper rear-right, silver-blue highlights, quiet nocturnal shadows' },
    { id: 'key_candle_warm', name: '烛火暖晕', nameEn: 'Candlelight Warm', azimuthDeg: -25, elevationDeg: -10, hardness: 'soft', colorTempK: 2200, colorHex: '#fb923c', promptTag: '低位暖烛光', promptDesc: 'intimate warm candlelight glow from low front-left, rapid golden falloff into deep cozy darkness' },
    { id: 'key_streetlamp_sodium', name: '街灯钠黄顶斜', nameEn: 'Sodium Streetlamp', azimuthDeg: 40, elevationDeg: 70, hardness: 'hard', colorTempK: 2700, colorHex: '#f59e0b', promptTag: '复古钠黄灯', promptDesc: 'steep overhead sodium-vapor streetlamp pool of light, gritty amber-ochre tone, deep urban night shadows' },
    { id: 'key_chiaroscuro_side', name: '明暗对比侧光', nameEn: 'Chiaroscuro Side', azimuthDeg: -80, elevationDeg: 25, hardness: 'hard', colorTempK: 3400, colorHex: '#fcd34d', promptTag: '油画强对比', promptDesc: 'painterly chiaroscuro strong side key light, luminous warm highlights carved directly against rich velvety darkness' },
    { id: 'key_short_light_dramatic', name: '短光立体塑形', nameEn: 'Short Light', azimuthDeg: 55, elevationDeg: 38, hardness: 'medium', colorTempK: 4600, colorHex: '#fde68a', promptTag: '窄面塑形', promptDesc: 'cinematic short lighting illuminating the far side of the face turned from camera, slimming sculpted three-dimensional depth' },
    { id: 'key_broad_light_open', name: '宽光开阔明亮', nameEn: 'Broad Light', azimuthDeg: -35, elevationDeg: 28, hardness: 'soft', colorTempK: 5400, colorHex: '#fef3c7', promptTag: '宽面柔和', promptDesc: 'broad portrait lighting hitting the camera-facing side of the face, open expressive illumination with gentle falloff' },
  ];

  var RIM_LIGHT_PRESETS = [
    { id: 'rim_back_left', name: '左后轮廓光', nameEn: 'Back-Left Rim', azimuthDeg: -140, elevationDeg: 30, hardness: 'medium', colorTempK: 5600, colorHex: '#e0f2fe', promptTag: '左后白边', promptDesc: 'crisp back-left rim light separating left jawline, hair, and shoulder from dark background' },
    { id: 'rim_back_right', name: '右后轮廓光', nameEn: 'Back-Right Rim', azimuthDeg: 140, elevationDeg: 30, hardness: 'medium', colorTempK: 5600, colorHex: '#e0f2fe', promptTag: '右后白边', promptDesc: 'crisp back-right rim light separating right jawline, hair, and shoulder from dark background' },
    { id: 'rim_top_back', name: '正后顶逆光', nameEn: 'Top-Back Hair Light', azimuthDeg: 180, elevationDeg: 60, hardness: 'soft', colorTempK: 5400, colorHex: '#f8fafc', promptTag: '发丝顶逆', promptDesc: 'soft top-back hair light crowning head and shoulders directly from behind for clean figure-ground separation' },
    { id: 'rim_double_edge', name: '双侧对称轮廓光', nameEn: 'Dual Edge Rim', azimuthDeg: 130, secondaryAzimuthDeg: -130, elevationDeg: 25, hardness: 'hard', colorTempK: 5600, colorHex: '#bae6fd', promptTag: '双侧勾边', promptDesc: 'symmetric dual edge kicker rim lights from both rear-left and rear-right outlining silhouette cleanly' },
    { id: 'rim_cool_cyan', name: '冷青色轮廓光', nameEn: 'Cool Cyan Rim', azimuthDeg: 150, elevationDeg: 28, hardness: 'hard', colorTempK: 8500, colorHex: '#22d3ee', promptTag: '冷青霓虹边', promptDesc: 'razor-sharp cool cyan rim light tracing hair and shoulder edges for sci-fi depth contrast' },
    { id: 'rim_warm_amber', name: '暖琥珀轮廓光', nameEn: 'Warm Amber Rim', azimuthDeg: -150, elevationDeg: 22, hardness: 'medium', colorTempK: 2900, colorHex: '#fbbf24', promptTag: '暖金勾边', promptDesc: 'warm golden-amber rim light grazing rear-left silhouette like sunset backlight' },
    { id: 'rim_neon_magenta', name: '霓虹洋红轮廓光', nameEn: 'Neon Magenta Rim', azimuthDeg: 135, elevationDeg: 18, hardness: 'hard', colorTempK: 9000, colorHex: '#f472b6', promptTag: '洋红赛博边', promptDesc: 'vivid neon magenta rim light carving electric edge highlights along hair and coat collar' },
    { id: 'rim_hard_crisp', name: '强硬锐利勾边', nameEn: 'Hard Crisp Edge', azimuthDeg: -125, elevationDeg: 35, hardness: 'hard', colorTempK: 6000, colorHex: '#f1f5f9', promptTag: '强硬切边', promptDesc: 'high-intensity narrow hard specular rim light creating a stark graphic outline on shadow side' },
    { id: 'rim_soft_halo', name: '柔雾发丝光', nameEn: 'Soft Halo Backlight', azimuthDeg: 175, elevationDeg: 50, hardness: 'soft', colorTempK: 4800, colorHex: '#fde68a', promptTag: '柔雾光晕', promptDesc: 'dreamy soft halo rim backlight wrapping delicately through hair strands with gentle atmospheric bloom' },
  ];

  var DEFAULT_SHOTS = [
    { shotId: 'shot_01', title: 'S01 · 雨夜霓虹街口对峙', basePrompt: 'rainy cyberpunk alley, detective facing silhouette under neon sign, wet reflections' },
    { shotId: 'shot_02', title: 'S02 · 天台风衣转身回望', basePrompt: 'rooftop at midnight, wind blowing trench coat, glowing skyline bokeh behind' },
    { shotId: 'shot_03', title: 'S03 · 咖啡馆窗边递交密信', basePrompt: 'warm moody cafe window, raindrops on glass, envelope sliding across wooden table' },
  ];

  var KEY_MAP = {};
  KEY_LIGHT_PRESETS.forEach(function (p) { KEY_MAP[p.id] = p; });
  var RIM_MAP = {};
  RIM_LIGHT_PRESETS.forEach(function (p) { RIM_MAP[p.id] = p; });

  var ui = {
    projectId: 'default',
    selectedShotId: 'shot_01',
    draftKeyId: null,
    draftRimId: null,
    shotsMap: {},
    backendOnline: false,
    statusMessage: '',
  };

  var GENERIC_LIGHTING_PLACEHOLDER_RE = /^(?:待填|自然侧光主照|侧逆暖光点亮轮廓|自然主光与层次轮廓光)$/;
  var INFER_LIGHTING_RULES = [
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
  var INFER_DOF_RULES = [
    { id: 'extreme_shallow', value: '极浅景深（f/1.4-f/2.0，背景强烈虚化）', regex: /(?:大特写|极特写|微距|眼部特写|唇部特写|手部特写|细节特写|extreme\s*close|macro|\bECU\b)/i },
    { id: 'shallow', value: '浅景深（f/2.0-f/2.8，主体清晰背景柔化）', regex: /(?:特写|近景|中近景|背景虚化|浅景深|bokeh|shallow|close[- ]?up|\bMCU\b|\bCU\b)/i },
    { id: 'deep', value: '深景深（f/8.0-f/11，前中后景通透）', regex: /(?:大远景|远景|全景|建立镜|广角|航拍|鸟瞰|深景深|wide\s*shot|establishing|\bEWS\b|\bELS\b|\bWS\b)/i },
    { id: 'medium', value: '中等景深（f/4.0-f/5.6，主体与近景锚点清晰）', regex: /(?:中景|半身|双人|过肩|medium\s*shot|\bMS\b|\bOTS\b)/i },
  ];
  var INFER_MOVEMENT_RULES = [
    { id: 'orbit', value: 'orbit', regex: /(?:orbit|arc\s*(?:shot|move)?|环绕|弧线移|绕拍|旋转镜)/i },
    { id: 'handheld', value: 'handheld', regex: /(?:handheld|shake|晃动|手持|摇晃|颤动|呼吸感跟拍)/i },
    { id: 'push', value: 'push', regex: /(?:push(?:[-_\s]*in)?|dolly[-_\s]*in|zoom[-_\s]*in|缓推|推进|推镜|急推|前推|慢推|推近|拉近)/i },
    { id: 'pull', value: 'pull', regex: /(?:pull(?:[-_\s]*out)?|dolly[-_\s]*out|zoom[-_\s]*out|拉镜|后拉|拉远|拉出|退镜|慢拉|缓拉)/i },
    { id: 'pan', value: 'pan', regex: /(?:pan|tilt|track(?:ing)?|whip\s*pan|横摇|摇镜|左摇|右摇|平摇|平移|纵摇|俯仰摇|横移|跟拍)/i },
    { id: 'static', value: 'static', regex: /(?:static|fixed|locked[-_\s]*off|固定|定格|静止|机位不动|三脚架)/i },
  ];

  function inferPhotographyParamsLocal(shot, opts) {
    var s = shot && typeof shot === 'object' ? shot : {};
    var o = opts && typeof opts === 'object' ? opts : {};
    var pick = function () {
      for (var i = 0; i < arguments.length; i += 1) {
        var v = arguments[i];
        var str = typeof v === 'string' ? v.trim() : (v == null ? '' : String(v).trim());
        if (str) return str;
      }
      return '';
    };
    var manualL = pick(s.lighting_style, s.lighting, o.lighting_style, o.lighting);
    var manualD = pick(s.depth_of_field, s.depthOfField, o.depth_of_field, o.depthOfField);
    var manualM = pick(s.movement, o.movement);
    var hasL = Boolean(manualL) && !GENERIC_LIGHTING_PLACEHOLDER_RE.test(manualL);
    var hasD = Boolean(manualD) && manualD !== '待填';
    var hasM = Boolean(manualM) && manualM !== '待填';
    var lightCorpus = [s.atmosphere, o.atmosphere, s.time, s.timeOfDay, o.time, o.timeOfDay, s.description, s.visual, s.action, s.scene, s.location, s.basePrompt].filter(Boolean).join(' ');
    var frameCorpus = [s.shot_type, s.shotType, s.shotSize, s.camera, s.angle, s.angle_s, s.composition, s.description, s.action, s.title, s.basePrompt].filter(Boolean).join(' ');
    var moveCorpus = [s.movement, s.camera, s.angle, s.angle_s, s.shot_type, s.shotType, s.description, s.action, s.title, s.basePrompt].filter(Boolean).join(' ');
    var lighting_style = manualL;
    var lightingRule = null;
    if (!hasL) {
      for (var li = 0; li < INFER_LIGHTING_RULES.length; li += 1) {
        if (INFER_LIGHTING_RULES[li].regex.test(lightCorpus)) {
          lighting_style = INFER_LIGHTING_RULES[li].style;
          lightingRule = INFER_LIGHTING_RULES[li].id;
          break;
        }
      }
      if (!lightingRule) lighting_style = '';
    }
    var depth_of_field = manualD;
    var dofRule = null;
    if (!hasD) {
      for (var di = 0; di < INFER_DOF_RULES.length; di += 1) {
        if (INFER_DOF_RULES[di].regex.test(frameCorpus)) {
          depth_of_field = INFER_DOF_RULES[di].value;
          dofRule = INFER_DOF_RULES[di].id;
          break;
        }
      }
      if (!dofRule) depth_of_field = '';
    }
    var movement = manualM;
    var movementRule = null;
    if (!hasM) {
      for (var mi = 0; mi < INFER_MOVEMENT_RULES.length; mi += 1) {
        if (INFER_MOVEMENT_RULES[mi].regex.test(moveCorpus)) {
          movement = INFER_MOVEMENT_RULES[mi].value;
          movementRule = INFER_MOVEMENT_RULES[mi].id;
          break;
        }
      }
      if (!movementRule) movement = '';
    }
    return {
      lighting_style: lighting_style,
      depth_of_field: depth_of_field,
      movement: movement,
      inferred: { lighting_style: !hasL && Boolean(lightingRule), depth_of_field: !hasD && Boolean(dofRule), movement: !hasM && Boolean(movementRule) },
      sources: { lighting_style: hasL ? 'manual' : (lightingRule ? 'inferred' : 'none'), depth_of_field: hasD ? 'manual' : (dofRule ? 'inferred' : 'none'), movement: hasM ? 'manual' : (movementRule ? 'inferred' : 'none') },
      matchedRules: { lighting_style: lightingRule, depth_of_field: dofRule, movement: movementRule },
    };
  }

  function isFileProtocol() {
    return typeof window !== 'undefined' && window.location && window.location.protocol === 'file:';
  }

  function resolveProjectId() {
    if (typeof window !== 'undefined' && typeof window.getCurrentProjectId === 'function') {
      var id = String(window.getCurrentProjectId() || '').trim();
      if (id) return id;
    }
    if (typeof state !== 'undefined' && state && state.projectId) {
      var sid = String(state.projectId).trim();
      if (sid) return sid;
    }
    return 'default';
  }

  function getRawBackendInput() {
    var sseEl = (typeof document !== 'undefined' && typeof document.getElementById === 'function')
      ? document.getElementById('sseBackendUrl')
      : null;
    return (sseEl && sseEl.value && String(sseEl.value).trim()) || '';
  }

  function resolveBackendBase() {
    if (typeof window !== 'undefined' && typeof window.getSafeLocalBackendBase === 'function') {
      return window.getSafeLocalBackendBase({ silent: true }) || '';
    }
    var raw = getRawBackendInput();
    var loopbackIp = ['127', '0', '0', '1'].join('.');
    if (raw) {
      try {
        var u = new URL(raw);
        var h = u.hostname.toLowerCase();
        if ((u.protocol === 'http:' || u.protocol === 'https:') && (h === loopbackIp || h === 'localhost' || h === '::1' || h === '[::1]')) {
          return (u.origin + (u.pathname === '/' ? '' : u.pathname)).replace(/\/+$/, '');
        }
      } catch (_e) { /* invalid url */ }
      return '';
    }
    if (isFileProtocol()) return '';
    if (typeof window !== 'undefined' && window.location && /^https?:/.test(window.location.protocol)) {
      var origin = String(window.location.origin || '').replace(/\/+$/, '');
      try {
        var ou = new URL(origin);
        var oh = ou.hostname.toLowerCase();
        if (oh === loopbackIp || oh === 'localhost' || oh === '::1' || oh === '[::1]') return origin;
      } catch (_e2) { /* invalid origin */ }
      return '';
    }
    return '';
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function plotPos(azimuthDeg, radius, cx, cy) {
    var rad = (Number(azimuthDeg || 0) * Math.PI) / 180;
    return {
      x: Math.round((cx + Math.sin(rad) * radius) * 100) / 100,
      y: Math.round((cy + Math.cos(rad) * radius) * 100) / 100,
    };
  }

  function stripLightingBlock(prompt) {
    return String(prompt == null ? '' : prompt)
      .replace(LIGHTING_BLOCK_REGEX, ' ')
      .replace(/,\s*,+/g, ', ')
      .replace(/,\s*$/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  function buildFragment(keyId, rimId) {
    var parts = [];
    var k = keyId ? KEY_MAP[keyId] : null;
    var r = rimId ? RIM_MAP[rimId] : null;
    if (k) {
      parts.push('Key(' + k.nameEn + ', ' + k.azimuthDeg + '°/' + k.elevationDeg + '°, ' + k.colorTempK + 'K): ' + k.promptDesc);
    }
    if (r) {
      parts.push('Rim(' + r.nameEn + ', ' + r.azimuthDeg + '°/' + r.elevationDeg + '°, ' + r.colorTempK + 'K): ' + r.promptDesc);
    }
    if (!parts.length) return '';
    return '[[LIGHTING: ' + parts.join('; ') + ']]';
  }

  function composePrompt(basePrompt, keyId, rimId) {
    var cleaned = stripLightingBlock(basePrompt);
    var frag = buildFragment(keyId, rimId);
    if (!frag) return { cleaned: cleaned, fragment: '', composed: cleaned };
    return {
      cleaned: cleaned,
      fragment: frag,
      composed: cleaned ? (cleaned + ', ' + frag) : frag,
    };
  }

  function loadLocal() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return {};
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? (parsed.shots || {}) : {};
    } catch (_e) {
      return {};
    }
  }

  function saveLocalPresets(shotsMap) {
    try {
      ui.projectId = resolveProjectId();
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        version: 1,
        projectId: ui.projectId,
        shots: shotsMap,
        updatedAt: new Date().toISOString(),
      }));
    } catch (_e) { /* ignore quota errors */ }
  }

  function saveLocal(shotsMap) {
    saveLocalPresets(shotsMap);
    if (typeof window !== 'undefined' && typeof window.saveLocal === 'function') {
      try { window.saveLocal(); } catch (_e) { /* ignore canvas persist errors */ }
    }
  }

  function getShotCatalog() {
    var list = [];
    var seen = {};
    if (typeof state !== 'undefined' && state && Array.isArray(state.nodes)) {
      state.nodes.forEach(function (n) {
        if (!n) return;
        var d = n.data && typeof n.data === 'object' ? n.data : {};
        var hasShotsArr = Array.isArray(d.shots) && d.shots.length > 0;
        if (n.type !== 'script' && n.type !== 'video' && !hasShotsArr) return;
        var sid = String(n.id);
        seen[sid] = true;
        list.push({
          shotId: sid,
          nodeType: n.type,
          title: (n.title || sid),
          basePrompt: stripLightingBlock((d.prompt || d.text || d.description || d.caption) || n.title || ''),
          atmosphere: String(d.atmosphere || '').trim(),
          shotType: String(d.shotType || d.shot_type || d.shotSize || '').trim(),
          camera: String(d.camera || (n.type === 'video' ? d.move : '') || '').trim(),
          movement: String(d.movement || '').trim(),
          timeOfDay: String(d.timeOfDay || d.time || '').trim(),
          lighting_style: String(d.lighting_style || d.lighting || '').trim(),
          depth_of_field: String(d.depth_of_field || d.depthOfField || '').trim(),
        });
      });
    }
    DEFAULT_SHOTS.forEach(function (s) {
      if (!seen[s.shotId]) list.push(s);
    });
    return list;
  }

  function getSelectedShotInfo() {
    var shots = getShotCatalog();
    for (var i = 0; i < shots.length; i += 1) {
      if (shots[i].shotId === ui.selectedShotId) return shots[i];
    }
    return shots[0];
  }

  function badgeLabelForEntry(entry) {
    if (!entry || (!entry.keyLightId && !entry.rimLightId)) return '未设置';
    var k = entry.keyLightId ? KEY_MAP[entry.keyLightId] : null;
    var r = entry.rimLightId ? RIM_MAP[entry.rimLightId] : null;
    if (k && r) return k.name + ' + ' + r.name;
    if (k) return k.name;
    if (r) return r.name;
    return '未设置';
  }

  function hardnessLabel(h) {
    if (h === 'hard') return '硬光';
    if (h === 'soft') return '柔光';
    return '柔硬适中';
  }

  function miniIconSvg(preset, kind) {
    var isRim = kind === 'rim';
    var cx = 17;
    var cy = 17;
    var r = 12;
    var pos = plotPos(preset.azimuthDeg, r, cx, cy);
    var color = preset.colorHex || (isRim ? '#22d3ee' : '#fbbf24');
    var extra = '';
    if (preset.secondaryAzimuthDeg != null) {
      var pos2 = plotPos(preset.secondaryAzimuthDeg, r, cx, cy);
      extra = '<line x1="' + pos2.x + '" y1="' + pos2.y + '" x2="' + cx + '" y2="' + cy + '" stroke="' + color + '" stroke-width="1.4" stroke-opacity="0.7" />'
        + '<circle cx="' + pos2.x + '" cy="' + pos2.y + '" r="3" fill="' + color + '" />';
    }
    return ''
      + '<svg class="rn-lp-mini-svg" viewBox="0 0 34 34" aria-hidden="true">'
      + '<circle cx="17" cy="17" r="14" fill="#0a0f17" stroke="rgba(148,163,184,0.28)" stroke-width="1"/>'
      + '<line x1="' + pos.x + '" y1="' + pos.y + '" x2="' + cx + '" y2="' + cy + '" stroke="' + color + '" stroke-width="1.5" stroke-opacity="0.75"/>'
      + extra
      + '<circle cx="17" cy="17" r="4.2" fill="#334155" stroke="#94a3b8" stroke-width="1"/>'
      + '<circle cx="' + pos.x + '" cy="' + pos.y + '" r="3.2" fill="' + color + '"/>'
      + '</svg>';
  }

  function buildDialSvg(keyPreset, rimPreset) {
    var cx = 120;
    var cy = 120;
    var radius = 84;
    var parts = [];
    parts.push('<svg class="rn-lp-dial" id="lpAzimuthDial" viewBox="0 0 240 240" role="img" aria-label="灯光俯视方位示意图">');
    parts.push('<defs>');
    if (keyPreset) {
      parts.push('<radialGradient id="lpKeyGlow" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="' + keyPreset.colorHex + '" stop-opacity="0.75"/><stop offset="100%" stop-color="' + keyPreset.colorHex + '" stop-opacity="0"/></radialGradient>');
    }
    if (rimPreset) {
      parts.push('<radialGradient id="lpRimGlow" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="' + rimPreset.colorHex + '" stop-opacity="0.75"/><stop offset="100%" stop-color="' + rimPreset.colorHex + '" stop-opacity="0"/></radialGradient>');
    }
    parts.push('</defs>');

    // Concentric rings and axes
    parts.push('<circle cx="120" cy="120" r="102" fill="#090d14" stroke="rgba(148,163,184,0.16)" stroke-width="1"/>');
    parts.push('<circle cx="120" cy="120" r="84" fill="none" stroke="rgba(148,163,184,0.28)" stroke-dasharray="3 4" stroke-width="1"/>');
    parts.push('<circle cx="120" cy="120" r="50" fill="none" stroke="rgba(148,163,184,0.16)" stroke-width="1"/>');
    parts.push('<line x1="120" y1="22" x2="120" y2="218" stroke="rgba(148,163,184,0.14)" stroke-width="1"/>');
    parts.push('<line x1="22" y1="120" x2="218" y2="120" stroke="rgba(148,163,184,0.14)" stroke-width="1"/>');

    // Degree labels
    parts.push('<text x="120" y="15" text-anchor="middle" fill="#64748b" font-size="9.5">后方 180°</text>');
    parts.push('<text x="120" y="233" text-anchor="middle" fill="#94a3b8" font-size="9.5">镜头 0°</text>');
    parts.push('<text x="12" y="123" text-anchor="start" fill="#64748b" font-size="9">-90°</text>');
    parts.push('<text x="228" y="123" text-anchor="end" fill="#64748b" font-size="9">+90°</text>');

    // Rim light beam(s)
    if (rimPreset) {
      var rimAngles = [rimPreset.azimuthDeg];
      if (rimPreset.secondaryAzimuthDeg != null) rimAngles.push(rimPreset.secondaryAzimuthDeg);
      rimAngles.forEach(function (ang) {
        var rp = plotPos(ang, radius, cx, cy);
        parts.push('<line x1="' + rp.x + '" y1="' + rp.y + '" x2="120" y2="120" stroke="' + rimPreset.colorHex + '" stroke-width="2.5" stroke-dasharray="5 3" stroke-opacity="0.88"/>');
        parts.push('<circle cx="' + rp.x + '" cy="' + rp.y + '" r="17" fill="url(#lpRimGlow)"/>');
        parts.push('<circle cx="' + rp.x + '" cy="' + rp.y + '" r="7" fill="' + rimPreset.colorHex + '" stroke="#090d14" stroke-width="2"/>');
        parts.push('<text x="' + rp.x + '" y="' + (rp.y - 10) + '" text-anchor="middle" fill="' + rimPreset.colorHex + '" font-size="9" font-weight="600">RIM</text>');
      });
    }

    // Key light beam
    if (keyPreset) {
      var kp = plotPos(keyPreset.azimuthDeg, radius, cx, cy);
      var perpRad = ((Number(keyPreset.azimuthDeg) + 90) * Math.PI) / 180;
      var spread = keyPreset.hardness === 'soft' ? 24 : (keyPreset.hardness === 'medium' ? 16 : 9);
      var x1 = (120 + Math.sin(perpRad) * spread).toFixed(1);
      var y1 = (120 + Math.cos(perpRad) * spread).toFixed(1);
      var x2 = (120 - Math.sin(perpRad) * spread).toFixed(1);
      var y2 = (120 - Math.cos(perpRad) * spread).toFixed(1);
      parts.push('<polygon points="' + kp.x + ',' + kp.y + ' ' + x1 + ',' + y1 + ' ' + x2 + ',' + y2 + '" fill="' + keyPreset.colorHex + '" fill-opacity="0.22"/>');
      parts.push('<line x1="' + kp.x + '" y1="' + kp.y + '" x2="120" y2="120" stroke="' + keyPreset.colorHex + '" stroke-width="2.5" stroke-opacity="0.92"/>');
      parts.push('<circle cx="' + kp.x + '" cy="' + kp.y + '" r="20" fill="url(#lpKeyGlow)"/>');
      parts.push('<circle cx="' + kp.x + '" cy="' + kp.y + '" r="8.5" fill="' + keyPreset.colorHex + '" stroke="#090d14" stroke-width="2"/>');
      parts.push('<text x="' + kp.x + '" y="' + (kp.y - 12) + '" text-anchor="middle" fill="' + keyPreset.colorHex + '" font-size="9.5" font-weight="700">KEY</text>');
    }

    // Center subject silhouette (top-down shoulders + head)
    parts.push('<ellipse cx="120" cy="121" rx="22" ry="11" fill="#1e293b" stroke="#64748b" stroke-width="1.5"/>');
    parts.push('<circle cx="120" cy="120" r="10.5" fill="#334155" stroke="#cbd5e1" stroke-width="1.5"/>');
    // Nose indicator facing camera (0 deg, bottom)
    parts.push('<polygon points="116,129 124,129 120,136" fill="#cbd5e1"/>');

    // Camera icon at bottom (0 deg)
    parts.push('<rect x="111" y="206" width="18" height="11" rx="2.5" fill="#334155" stroke="#94a3b8" stroke-width="1.2"/>');
    parts.push('<polygon points="116,206 124,206 127,201 113,201" fill="#475569" stroke="#94a3b8" stroke-width="1"/>');

    parts.push('</svg>');
    return parts.join('');
  }

  function syncBadgesOnCanvas() {
    if (typeof document === 'undefined') return;
    var nodesLayer = document.getElementById('nodesLayer');
    if (!nodesLayer) return;
    var nodes = nodesLayer.querySelectorAll('[data-id], [data-node-id]');
    nodes.forEach(function (el) {
      var sid = el.getAttribute('data-id') || el.getAttribute('data-node-id');
      if (!sid) return;
      var entry = ui.shotsMap[sid];
      var existing = el.querySelector('.rn-lp-node-badge');
      var hasLighting = entry && (entry.keyLightId || entry.rimLightId);
      if (!hasLighting) {
        if (existing) existing.remove();
        return;
      }
      var label = '💡 ' + badgeLabelForEntry(entry);
      if (!existing) {
        existing = document.createElement('div');
        existing.className = 'rn-lp-node-badge';
        el.appendChild(existing);
      }
      existing.textContent = label;
      existing.title = entry.composedPrompt || label;
    });
  }

  function syncShotNodeData(shotId, entry) {
    if (typeof state === 'undefined' || !state || !Array.isArray(state.nodes)) return;
    for (var i = 0; i < state.nodes.length; i += 1) {
      var n = state.nodes[i];
      if (String(n.id) === String(shotId)) {
        n.data = n.data || {};
        n.data.lightingPreset = entry ? {
          keyLightId: entry.keyLightId,
          rimLightId: entry.rimLightId,
          fragment: entry.fragment,
          composedPrompt: entry.composedPrompt,
          updatedAt: entry.updatedAt,
        } : null;
        if (entry && entry.composedPrompt) {
          n.data.lightingComposedPrompt = entry.composedPrompt;
        }
        break;
      }
    }
    syncBadgesOnCanvas();
  }

  function renderModal() {
    var modal = document.getElementById('lightingPresetsModal');
    if (!modal) return;

    var shots = getShotCatalog();
    var shot = getSelectedShotInfo();
    if (shot) ui.selectedShotId = shot.shotId;
    var bound = ui.shotsMap[ui.selectedShotId] || null;
    var keyPreset = ui.draftKeyId ? KEY_MAP[ui.draftKeyId] : null;
    var rimPreset = ui.draftRimId ? RIM_MAP[ui.draftRimId] : null;
    var preview = composePrompt((bound && bound.basePrompt) || (shot ? shot.basePrompt : ''), ui.draftKeyId, ui.draftRimId);

    var shotOptionsHtml = shots.map(function (s) {
      var e = ui.shotsMap[s.shotId];
      var tag = e && (e.keyLightId || e.rimLightId) ? ' · ' + badgeLabelForEntry(e) : '';
      return '<option value="' + escapeHtml(s.shotId) + '"' + (s.shotId === ui.selectedShotId ? ' selected' : '') + '>' + escapeHtml(s.title + tag) + '</option>';
    }).join('');

    var keyCardsHtml = KEY_LIGHT_PRESETS.map(function (p) {
      var sel = ui.draftKeyId === p.id ? ' selected-key' : '';
      return ''
        + '<button type="button" class="rn-lp-card' + sel + '" data-lp-key="' + escapeHtml(p.id) + '" title="' + escapeHtml(p.promptDesc) + '">'
        + miniIconSvg(p, 'key')
        + '<div class="rn-lp-card-info">'
        + '<div class="rn-lp-card-name">' + escapeHtml(p.name) + '</div>'
        + '<div class="rn-lp-card-tag">' + escapeHtml(p.promptTag + ' · ' + p.colorTempK + 'K') + '</div>'
        + '</div>'
        + '</button>';
    }).join('');

    var rimCardsHtml = RIM_LIGHT_PRESETS.map(function (p) {
      var sel = ui.draftRimId === p.id ? ' selected-rim' : '';
      return ''
        + '<button type="button" class="rn-lp-card' + sel + '" data-lp-rim="' + escapeHtml(p.id) + '" title="' + escapeHtml(p.promptDesc) + '">'
        + miniIconSvg(p, 'rim')
        + '<div class="rn-lp-card-info">'
        + '<div class="rn-lp-card-name">' + escapeHtml(p.name) + '</div>'
        + '<div class="rn-lp-card-tag">' + escapeHtml(p.promptTag + ' · ' + p.colorTempK + 'K') + '</div>'
        + '</div>'
        + '</button>';
    }).join('');

    var boundLabel = badgeLabelForEntry(bound);
    var boundClass = bound && (bound.keyLightId || bound.rimLightId) ? 'rn-lp-bound-badge active' : 'rn-lp-bound-badge';

    modal.innerHTML = ''
      + '<div class="rn-lp-dialog" role="dialog" aria-modal="true" aria-labelledby="lpModalTitle">'
      + '  <div class="rn-lp-header">'
      + '    <div class="rn-lp-title-wrap">'
      + '      <h3 class="rn-lp-title" id="lpModalTitle">💡 灯光预设选择器（24 主光位 + 9 轮廓光）</h3>'
      + '      <span class="rn-lp-pill ' + (ui.backendOnline ? 'mode-online' : 'mode-offline') + '" id="lpModePill">' + (ui.backendOnline ? '服务端持久化' : '离线 localStorage') + '</span>'
      + '    </div>'
      + '    <button type="button" class="rn-lp-btn" id="btnCloseLightingPresets" aria-label="关闭灯光预设选择器">✕ 关闭</button>'
      + '  </div>'
      + '  <div class="rn-lp-toolbar">'
      + '    <div class="rn-lp-toolbar-left">'
      + '      <span class="rn-lp-label">目标分镜</span>'
      + '      <select class="rn-lp-select" id="lpShotSelect">' + shotOptionsHtml + '</select>'
      + '      <span class="' + boundClass + '" id="lpCurrentBadge">当前已应用：' + escapeHtml(boundLabel) + '</span>'
      + '    </div>'
      + '    <div class="rn-lp-toolbar-right">'
      + '      <button type="button" class="rn-lp-btn" id="btnBatchInferLighting">一键推断摄影参数</button>'
      + '      <button type="button" class="rn-lp-btn rn-lp-btn-danger" id="btnClearLighting">清除灯光</button>'
      + '      <button type="button" class="rn-lp-btn rn-lp-btn-primary" id="btnApplyLighting">应用到分镜</button>'
      + '    </div>'
      + '  </div>'
      + '  <div class="rn-lp-body">'
      + '    <div class="rn-lp-left">'
      + '      <div class="rn-lp-stage-card">'
      + '        <div class="rn-lp-stage-head"><span>俯视灯位方位图</span><span style="color:#64748b;font-weight:400;">0°=镜头 · 180°=正后</span></div>'
      +          buildDialSvg(keyPreset, rimPreset)
      + '        <div class="rn-lp-legend">'
      + '          <span><i class="rn-lp-legend-dot" style="background:#fbbf24;"></i>主光 Key</span>'
      + '          <span><i class="rn-lp-legend-dot" style="background:#22d3ee;"></i>轮廓光 Rim</span>'
      + '          <span><i class="rn-lp-legend-dot" style="background:#cbd5e1;"></i>人物朝向</span>'
      + '        </div>'
      + '        <div class="rn-lp-selection-meta">'
      + '          <div class="rn-lp-meta-box">'
      + '            <div class="rn-lp-meta-k">已选主光</div>'
      + '            <div class="rn-lp-meta-v">' + escapeHtml(keyPreset ? keyPreset.name : '未选择') + '</div>'
      + '            <div class="rn-lp-meta-sub">' + escapeHtml(keyPreset ? (keyPreset.azimuthDeg + '°/' + keyPreset.elevationDeg + '° · ' + keyPreset.colorTempK + 'K · ' + hardnessLabel(keyPreset.hardness)) : '点击右侧预设') + '</div>'
      + '          </div>'
      + '          <div class="rn-lp-meta-box">'
      + '            <div class="rn-lp-meta-k">已选轮廓光</div>'
      + '            <div class="rn-lp-meta-v">' + escapeHtml(rimPreset ? rimPreset.name : '未选择') + '</div>'
      + '            <div class="rn-lp-meta-sub">' + escapeHtml(rimPreset ? (rimPreset.azimuthDeg + '°/' + rimPreset.elevationDeg + '° · ' + rimPreset.colorTempK + 'K · ' + hardnessLabel(rimPreset.hardness)) : '点击右侧预设') + '</div>'
      + '          </div>'
      + '        </div>'
      + (bound && (bound.lighting_style || bound.depth_of_field || bound.movement)
        ? ('        <div class="rn-lp-meta-box" id="lpInferredParamsBox" style="margin-top:8px;">'
          + '          <div class="rn-lp-meta-k">摄影推断参数（不覆盖手填）</div>'
          + '          <div class="rn-lp-meta-sub">光影：' + escapeHtml(bound.lighting_style || '—') + '</div>'
          + '          <div class="rn-lp-meta-sub">景深：' + escapeHtml(bound.depth_of_field || '—') + '</div>'
          + '          <div class="rn-lp-meta-sub">运镜：' + escapeHtml(bound.movement || '—') + '</div>'
          + '        </div>')
        : '')
      + '      </div>'
      + '      <div class="rn-lp-preview-card">'
      + '        <div class="rn-lp-preview-label"><span>拼进提示词实时预览（幂等替换）</span><span style="color:#64748b;">' + escapeHtml(preview.fragment ? '已注入灯光块' : '无灯光块') + '</span></div>'
      + '        <div class="rn-lp-preview-text" id="lpPromptPreview">' + escapeHtml(preview.composed || '（当前分镜无基础提示词）') + '</div>'
      + '      </div>'
      + '    </div>'
      + '    <div class="rn-lp-right">'
      + '      <div>'
      + '        <div class="rn-lp-section-head"><h4 class="rn-lp-section-title">主光位预设（24 项）</h4><span class="rn-lp-section-sub">点击选中，再次点击可取消</span></div>'
      + '        <div class="rn-lp-grid-key" id="lpKeyGrid">' + keyCardsHtml + '</div>'
      + '      </div>'
      + '      <div>'
      + '        <div class="rn-lp-section-head"><h4 class="rn-lp-section-title">轮廓光预设（9 项）</h4><span class="rn-lp-section-sub">可与主光自由组合或单独使用</span></div>'
      + '        <div class="rn-lp-grid-rim" id="lpRimGrid">' + rimCardsHtml + '</div>'
      + '      </div>'
      + '    </div>'
      + '  </div>'
      + '  <div class="rn-lp-footer-note">'
      + '    <span id="lpStatusNote">' + escapeHtml(ui.statusMessage || '提示：应用后将幂等替换旧 [[LIGHTING: ...]] 块，不会破坏现有 segmentPrompt / image_prompt / video_prompt 结构。') + '</span>'
      + '    <span>Q3 · 24 Key + 9 Rim</span>'
      + '  </div>'
      + '</div>';

    bindModalEvents(modal);
  }

  function applyDraftToShot() {
    var shot = getSelectedShotInfo();
    if (!shot) return;
    var prev = ui.shotsMap[shot.shotId] || {};
    var basePrompt = prev.basePrompt || shot.basePrompt || '';
    var res = composePrompt(basePrompt, ui.draftKeyId, ui.draftRimId);
    var now = new Date().toISOString();
    var entry = {
      shotId: shot.shotId,
      keyLightId: ui.draftKeyId,
      rimLightId: ui.draftRimId,
      keyLightName: ui.draftKeyId && KEY_MAP[ui.draftKeyId] ? KEY_MAP[ui.draftKeyId].name : null,
      rimLightName: ui.draftRimId && RIM_MAP[ui.draftRimId] ? RIM_MAP[ui.draftRimId].name : null,
      basePrompt: res.cleaned,
      fragment: res.fragment,
      composedPrompt: res.composed,
      updatedAt: now,
    };

    ui.shotsMap[shot.shotId] = entry;
    saveLocal(ui.shotsMap);
    syncShotNodeData(shot.shotId, entry);
    ui.statusMessage = '已应用到 ' + shot.title + '：' + badgeLabelForEntry(entry);

    var applyBackendBase = resolveBackendBase();
    var applyProjectId = resolveProjectId();
    ui.projectId = applyProjectId;
    if (ui.backendOnline && applyBackendBase && !(isFileProtocol() && !getRawBackendInput())) {
      fetch(applyBackendBase + '/api/lighting-presets/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: applyProjectId,
          shotId: shot.shotId,
          keyLightId: ui.draftKeyId,
          rimLightId: ui.draftRimId,
          basePrompt: res.cleaned,
        }),
      }).then(function (r) { return r.json(); }).then(function (data) {
        if (data && data.ok && data.shot) {
          ui.shotsMap[shot.shotId] = data.shot;
          saveLocal(ui.shotsMap);
          renderModal();
        }
      }).catch(function () { /* local fallback already persisted */ });
    }
    renderModal();
  }

  function clearShotLighting() {
    var shot = getSelectedShotInfo();
    if (!shot) return;
    var prev = ui.shotsMap[shot.shotId] || {};
    var cleaned = stripLightingBlock(prev.basePrompt || shot.basePrompt || '');
    ui.draftKeyId = null;
    ui.draftRimId = null;
    var entry = {
      shotId: shot.shotId,
      keyLightId: null,
      rimLightId: null,
      keyLightName: null,
      rimLightName: null,
      basePrompt: cleaned,
      fragment: '',
      composedPrompt: cleaned,
      updatedAt: new Date().toISOString(),
    };
    ui.shotsMap[shot.shotId] = entry;
    saveLocal(ui.shotsMap);
    syncShotNodeData(shot.shotId, entry);
    ui.statusMessage = '已清除 ' + shot.title + ' 的灯光预设。';

    var clearBackendBase = resolveBackendBase();
    var clearProjectId = resolveProjectId();
    ui.projectId = clearProjectId;
    if (ui.backendOnline && clearBackendBase && !(isFileProtocol() && !getRawBackendInput())) {
      fetch(clearBackendBase + '/api/lighting-presets/clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: clearProjectId,
          shotId: shot.shotId,
          basePrompt: cleaned,
        }),
      }).catch(function () { /* local fallback already persisted */ });
    }
    renderModal();
  }

  function loadDraftFromShot(shotId) {
    ui.selectedShotId = shotId;
    var bound = ui.shotsMap[shotId];
    ui.draftKeyId = bound && bound.keyLightId ? bound.keyLightId : null;
    ui.draftRimId = bound && bound.rimLightId ? bound.rimLightId : null;
  }

  function applyBatchInferResults(results, opts) {
    var overwrite = Boolean(opts && opts.overwrite === true);
    var updatedCount = 0;
    var catalog = getShotCatalog();
    (Array.isArray(results) ? results : []).forEach(function (item) {
      if (!item || typeof item !== 'object') return;
      var legacyShot = item.shot && typeof item.shot === 'object' ? item.shot : null;
      var legacyParams = item.photographyParams && typeof item.photographyParams === 'object' ? item.photographyParams : null;
      var rawShotId = item.shotId || (legacyShot && (legacyShot.shotId || legacyShot.id)) || '';
      if (!rawShotId && typeof item.index === 'number' && catalog[item.index]) {
        rawShotId = catalog[item.index].shotId;
      }
      if (!rawShotId) return;
      var sid = String(rawShotId);
      var rawL = item.lighting_style || (legacyParams && legacyParams.lighting_style) || (legacyShot && legacyShot.lighting_style) || '';
      var rawD = item.depth_of_field || (legacyParams && legacyParams.depth_of_field) || (legacyShot && legacyShot.depth_of_field) || '';
      var rawM = item.movement || (legacyParams && legacyParams.movement) || (legacyShot && legacyShot.movement) || '';
      var prev = ui.shotsMap[sid] || { shotId: sid };
      var nextL = overwrite ? (rawL || prev.lighting_style || '') : (prev.lighting_style || rawL || '');
      var nextD = overwrite ? (rawD || prev.depth_of_field || '') : (prev.depth_of_field || rawD || '');
      var nextM = overwrite ? (rawM || prev.movement || '') : (prev.movement || rawM || '');
      var mapChanged = (Boolean(rawL) && nextL !== (prev.lighting_style || ''))
        || (Boolean(rawD) && nextD !== (prev.depth_of_field || ''))
        || (Boolean(rawM) && nextM !== (prev.movement || ''));
      var nodeChanged = false;
      var next = Object.assign({}, prev, {
        shotId: sid,
        lighting_style: nextL,
        depth_of_field: nextD,
        movement: nextM,
        inferredAt: new Date().toISOString(),
      });
      if (typeof state !== 'undefined' && state && Array.isArray(state.nodes)) {
        for (var i = 0; i < state.nodes.length; i += 1) {
          var n = state.nodes[i];
          if (String(n.id) === sid) {
            n.data = n.data || {};
            if (next.lighting_style && (overwrite ? n.data.lighting_style !== next.lighting_style : !n.data.lighting_style)) {
              n.data.lighting_style = next.lighting_style;
              nodeChanged = true;
            }
            if (next.depth_of_field && (overwrite ? n.data.depth_of_field !== next.depth_of_field : !n.data.depth_of_field)) {
              n.data.depth_of_field = next.depth_of_field;
              nodeChanged = true;
            }
            if (next.movement && (overwrite ? n.data.movement !== next.movement : !n.data.movement)) {
              n.data.movement = next.movement;
              nodeChanged = true;
            }
            break;
          }
        }
      }
      if (mapChanged || nodeChanged) {
        ui.shotsMap[sid] = next;
        updatedCount += 1;
      }
    });
    saveLocal(ui.shotsMap);
    return updatedCount;
  }

  function batchInferShots(opts) {
    var o = opts && typeof opts === 'object' ? opts : {};
    var overwrite = o.overwrite === true;
    var projectId = resolveProjectId();
    ui.projectId = projectId;
    var shots = getShotCatalog().map(function (s) {
      var prev = ui.shotsMap[s.shotId] || {};
      return {
        shotId: s.shotId,
        title: s.title,
        description: s.basePrompt || '',
        atmosphere: s.atmosphere || '',
        shotType: s.shotType || '',
        camera: s.camera || '',
        timeOfDay: s.timeOfDay || '',
        lighting_style: prev.lighting_style || s.lighting_style || '',
        depth_of_field: prev.depth_of_field || s.depth_of_field || '',
        movement: prev.movement || s.movement || '',
      };
    });
    var localFallback = function () {
      var inferred = shots.map(function (s) {
        var r = inferPhotographyParamsLocal(overwrite ? Object.assign({}, s, { lighting_style: '', depth_of_field: '', movement: '' }) : s);
        return {
          shotId: s.shotId,
          lighting_style: overwrite ? (r.lighting_style || s.lighting_style) : (s.lighting_style || r.lighting_style),
          depth_of_field: overwrite ? (r.depth_of_field || s.depth_of_field) : (s.depth_of_field || r.depth_of_field),
          movement: overwrite ? (r.movement || s.movement) : (s.movement || r.movement),
          inferred: r.inferred,
          sources: r.sources,
        };
      });
      var count = applyBatchInferResults(inferred, { overwrite: overwrite });
      ui.statusMessage = overwrite
        ? ('已本地推断并覆盖更新 ' + count + ' 个分镜的摄影参数（光影/景深/运镜）')
        : ('已本地推断并回填 ' + count + ' 个分镜的摄影参数（光影/景深/运镜，不覆盖手填值）');
      renderModal();
      return { ok: true, mode: 'local', overwrite: overwrite, projectId: projectId, count: count, results: inferred };
    };
    var rawSse = getRawBackendInput();
    var backendBase = resolveBackendBase();
    if (rawSse && !backendBase) {
      ui.backendOnline = false;
      ui.statusMessage = '已拒绝非本机 loopback 后端地址，未发送批量推断请求。';
      renderModal();
      return Promise.resolve({ ok: false, blocked: true, error: 'NON_LOOPBACK_BACKEND_REJECTED' });
    }
    if (isFileProtocol() && !rawSse) {
      return Promise.resolve(localFallback());
    }
    if (!backendBase) {
      ui.backendOnline = false;
      ui.statusMessage = '已拒绝非本机 loopback 后端地址，未发送批量推断请求。';
      renderModal();
      return Promise.resolve({ ok: false, blocked: true, error: 'NON_LOOPBACK_BACKEND_REJECTED' });
    }
    if (typeof fetch !== 'function') {
      return Promise.resolve(localFallback());
    }
    return fetch(backendBase + '/api/lighting-presets/batch-infer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: projectId,
        overwrite: overwrite,
        shots: shots,
      }),
    }).then(function (r) {
      if (!r.ok) throw new Error('batch-infer offline');
      return r.json();
    }).then(function (data) {
      var list = (data && (data.results || data.shots || data.items)) || [];
      if (!data || !data.ok || !Array.isArray(list)) return localFallback();
      ui.backendOnline = true;
      var count = applyBatchInferResults(list, { overwrite: overwrite });
      ui.statusMessage = overwrite
        ? ('已从服务端批量推断并覆盖更新 ' + count + ' 个分镜的摄影参数')
        : ('已从服务端批量推断并回填 ' + count + ' 个分镜的摄影参数（不覆盖手填值）');
      renderModal();
      return { ok: true, mode: 'server', overwrite: overwrite, projectId: projectId, count: count, results: list };
    }).catch(function () {
      return localFallback();
    });
  }

  function bindModalEvents(modal) {
    var btnClose = modal.querySelector('#btnCloseLightingPresets');
    if (btnClose) btnClose.onclick = closeModal;

    var btnInfer = modal.querySelector('#btnBatchInferLighting');
    if (btnInfer) btnInfer.onclick = function () { batchInferShots({ overwrite: false }); };

    var shotSelect = modal.querySelector('#lpShotSelect');
    if (shotSelect) {
      shotSelect.onchange = function () {
        loadDraftFromShot(shotSelect.value);
        ui.statusMessage = '';
        renderModal();
      };
    }

    var btnApply = modal.querySelector('#btnApplyLighting');
    if (btnApply) btnApply.onclick = applyDraftToShot;

    var btnClear = modal.querySelector('#btnClearLighting');
    if (btnClear) btnClear.onclick = clearShotLighting;

    modal.querySelectorAll('[data-lp-key]').forEach(function (el) {
      el.onclick = function () {
        var id = el.getAttribute('data-lp-key');
        ui.draftKeyId = ui.draftKeyId === id ? null : id;
        renderModal();
      };
    });

    modal.querySelectorAll('[data-lp-rim]').forEach(function (el) {
      el.onclick = function () {
        var id = el.getAttribute('data-lp-rim');
        ui.draftRimId = ui.draftRimId === id ? null : id;
        renderModal();
      };
    });
  }

  function openModal() {
    var modal = document.getElementById('lightingPresetsModal');
    if (!modal) return;
    ui.shotsMap = loadLocal();
    loadDraftFromShot(ui.selectedShotId || getShotCatalog()[0].shotId);
    modal.classList.add('open');
    renderModal();
    syncBadgesOnCanvas();

    var openProjectId = resolveProjectId();
    ui.projectId = openProjectId;
    var openBackendBase = resolveBackendBase();
    if (openBackendBase && !(isFileProtocol() && !getRawBackendInput())) {
      fetch(openBackendBase + '/api/lighting-presets/shots?projectId=' + encodeURIComponent(openProjectId))
        .then(function (r) {
          if (!r.ok) throw new Error('offline');
          return r.json();
        })
        .then(function (data) {
          if (data && data.ok && data.shots) {
            ui.backendOnline = true;
            ui.shotsMap = Object.assign({}, ui.shotsMap, data.shots);
            saveLocal(ui.shotsMap);
            loadDraftFromShot(ui.selectedShotId);
            renderModal();
            syncBadgesOnCanvas();
          }
        })
        .catch(function () {
          ui.backendOnline = false;
        });
    }
  }

  function closeModal() {
    var modal = document.getElementById('lightingPresetsModal');
    if (modal) modal.classList.remove('open');
  }

  function init() {
    ui.shotsMap = loadLocal();
    var btn = document.getElementById('btnLightingPresets');
    if (btn) btn.addEventListener('click', openModal);

    var modal = document.getElementById('lightingPresetsModal');
    if (modal) {
      modal.addEventListener('click', function (ev) {
        if (ev.target === modal) closeModal();
      });
    }

    document.addEventListener('keydown', function (ev) {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') closeModal();
    });

    setTimeout(syncBadgesOnCanvas, 300);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // Expose minimal API for testing and cross-module integration
  window.ReelNodeLightingPresets = {
    open: openModal,
    close: closeModal,
    getState: function () { return Object.assign({}, ui, { projectId: resolveProjectId() }); },
    getCatalog: function () {
      return { keyLights: KEY_LIGHT_PRESETS.slice(), rimLights: RIM_LIGHT_PRESETS.slice() };
    },
    composePrompt: composePrompt,
    inferPhotographyParams: inferPhotographyParamsLocal,
    applyBatchInferResults: applyBatchInferResults,
    batchInfer: batchInferShots,
    getShotCatalog: getShotCatalog,
  };
})();
