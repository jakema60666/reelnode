/**
 * ReelNode Q5 — Dual View (Storyboard ↔ Canvas) Adapter & Style Preset Packs Core
 *
 * Pure ESM, zero-dependency module providing:
 *   1. 8 built-in cohesive style preset packs (artStyle, colorPalette, lightingMood,
 *      texture, aspectHint, negativePrompt, promptTag, promptDesc, isBuiltin).
 *   2. Custom style preset pack validation & creation (`isBuiltin: false`).
 *   3. Project-level and per-shot style pack binding & clear operations.
 *   4. Idempotent `[[STYLE_PACK: ...]]` prompt composition that coexists cleanly
 *      with Q3 `[[LIGHTING: ...]]` and Q4 `[[IDENTITY_LOCK: ...]]` / `[[OUTFIT: ...]]`.
 *   5. Same-source Storyboard ↔ Canvas adapter preserving node `(x, y)` coordinates,
 *      edges, and edits across view switches and shot reordering.
 */

export const STYLE_PACK_CATALOG_VERSION = 2;
export const DEFAULT_STYLE_PACK_ID = 'guoman_3d_default';
export const STYLE_TRACKS = Object.freeze([
  Object.freeze({ id: 'manju', name: '漫剧' }),
  Object.freeze({ id: 'live_action', name: '真人短剧' }),
  Object.freeze({ id: 'anime', name: '日漫动画' }),
  Object.freeze({ id: 'guofeng', name: '国风东方' }),
  Object.freeze({ id: 'cinema', name: '电影写实' }),
  Object.freeze({ id: 'storybook', name: '绘本插画' }),
]);
export const STYLE_SLOT_KEYS = Object.freeze([
  'imagingBase', 'physique', 'tonalRange', 'colorRange', 'atmosphere', 'materialResponse', 'effectsLanguage',
]);
export const STYLE_SLOT_LABELS = Object.freeze({
  imagingBase: '成像底层', physique: '形体骨相', tonalRange: '影调区间', colorRange: '色彩区间',
  atmosphere: '空气介质', materialResponse: '材质响应', effectsLanguage: '特效语言',
});
export const STYLE_PACK_MARKER_PREFIX = '[[STYLE_PACK:';
export const STYLE_PACK_MARKER_SUFFIX = ']]';
export const STYLE_PACK_BLOCK_REGEX = /\s*\[\[STYLE_PACK:[\s\S]*?\]\]\s*/gi;

const HEX_COLOR_REGEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

const RAW_BUILTIN_STYLE_PACKS = [
  Object.freeze({
    id: 'neon_cyber_dark',
    name: '霓虹赛博暗调',
    nameEn: 'Neon Cyber Dark',
    artStyle: '赛博朋克写实电影',
    colorPalette: Object.freeze(['#090d16', '#1b264f', '#00f0ff', '#ff2a85', '#7b2cbf']),
    lightingMood: '潮湿暗夜霓虹反光 + 青品双色轮廓光',
    texture: '变形宽银幕光斑、细腻雨雾颗粒、高反差暗部',
    aspectHint: '2.39:1 / 16:9',
    negativePrompt: 'low contrast, flat lighting, pastel daylight, washed out colors, blurry text',
    promptTag: 'cyberpunk-neon-dark',
    promptDesc: 'dark cyberpunk cinema, wet asphalt reflecting cyan and magenta neon, anamorphic lens flare, subtle rain mist, deep shadows, crisp rim light',
    isBuiltin: true,
  }),
  Object.freeze({
    id: 'shinkai_clear_anime',
    name: '新海诚清透日系',
    nameEn: 'Shinkai Clear Anime',
    artStyle: '高细节日系剧场版动画',
    colorPalette: Object.freeze(['#1d3557', '#457b9d', '#7cc6fe', '#ffd166', '#ff9f68']),
    lightingMood: '通透逆光云隙丁达尔效应 + 夕暮金橙过渡',
    texture: '锐利干净赛璐璐边缘、清澈积雨云层次、微光尘埃',
    aspectHint: '16:9',
    negativePrompt: 'muddy colors, heavy film grain, dark horror shadow, distorted proportions, photoreal skin pores',
    promptTag: 'shinkai-clear-anime',
    promptDesc: 'makoto shinkai inspired anime feature film, crystalline cumulus clouds, god rays through skylight, vibrant azure to amber dusk gradient, crisp cel shading, floating luminous dust',
    isBuiltin: true,
  }),
  Object.freeze({
    id: 'retro_hk_film',
    name: '复古港片胶片',
    nameEn: 'Retro HK Film',
    artStyle: '90年代王家卫风香港电影',
    colorPalette: Object.freeze(['#10201b', '#264d42', '#d97706', '#b91c1c', '#f3e2c7']),
    lightingMood: '琥珀暖黄钨丝灯混搭墨绿冷影',
    texture: '35mm 柯达胶片粗颗粒、轻微光晕溢色、慢门拖影感',
    aspectHint: '4:3 / 1.85:1',
    negativePrompt: 'clean digital render, neon cyan cyber, glossy plastic, sharp HDR, modern sterile lighting',
    promptTag: 'retro-hk-35mm',
    promptDesc: '1990s Hong Kong cinema 35mm film aesthetic, warm tungsten amber and deep emerald green shadows, Kodak film grain, soft halation glow, nostalgic moody atmosphere',
    isBuiltin: true,
  }),
  Object.freeze({
    id: 'ink_gongbi_china',
    name: '水墨国风工笔',
    nameEn: 'Ink Gongbi China',
    artStyle: '宋代美学工笔重彩水墨动画',
    colorPalette: Object.freeze(['#1f2421', '#4a5759', '#94a89a', '#d8c3a5', '#9e2a2b']),
    lightingMood: '薄雾散射天光 + 柔和留白晕染',
    texture: '宣纸纤维肌理、墨色干湿浓淡、细腻工笔勾线',
    aspectHint: '16:9 / 9:16',
    negativePrompt: '3D CGI plastic, neon glow, western comic ink, harsh specular highlights, oversaturated',
    promptTag: 'ink-gongbi-guofeng',
    promptDesc: 'traditional Chinese gongbi ink wash painting animation, Song dynasty muted mineral palette, textured xuan paper fibers, delicate brushwork outlines, misty atmospheric negative space',
    isBuiltin: true,
  }),
  Object.freeze({
    id: 'gritty_realism_noir',
    name: '硬核写实悬疑',
    nameEn: 'Gritty Realism Thriller',
    artStyle: '写实犯罪悬疑电影摄影',
    colorPalette: Object.freeze(['#121619', '#2b343b', '#52606d', '#8c969e', '#b8860b']),
    lightingMood: '低压阴天顶光 + 局部冷硬侧光',
    texture: '去饱和自然肤质、手持纪实微颤感、轻微镜头暗角',
    aspectHint: '2.39:1 / 16:9',
    negativePrompt: 'anime, cartoon, glossy beauty filter, oversaturated neon, cheerful fairytale lighting',
    promptTag: 'gritty-realism-thriller',
    promptDesc: 'gritty photorealistic thriller cinematography, desaturated slate and muted ochre tones, overcast top-down ambient light with hard directional side shadows, natural skin texture, subtle vignette',
    isBuiltin: true,
  }),
  Object.freeze({
    id: 'pixar_3d_render',
    name: '皮克斯 3D 渲染',
    nameEn: 'Pixar 3D Render',
    artStyle: '电影级风格化 3D 动画渲染',
    colorPalette: Object.freeze(['#22335c', '#3d7be8', '#ff6b6b', '#ffd93d', '#f8f5f0']),
    lightingMood: '明亮三点柔光 + 次表面散射通透肤感',
    texture: '细腻织物绒毛、柔和景深虚化、圆润精致材质',
    aspectHint: '16:9 / 2.39:1',
    negativePrompt: 'uncanny valley, harsh horror grain, flat 2D sketch, muddy monochrome, noisy low-poly',
    promptTag: 'pixar-3d-stylized',
    promptDesc: 'stylized 3D animated feature film look, expressive lighting with soft bounce fill, subsurface scattering skin, tactile micro-fabric textures, rich cinematic bokeh, clean polished shading',
    isBuiltin: true,
  }),
  Object.freeze({
    id: 'bw_noir_detective',
    name: '黑白诺尔侦探',
    nameEn: 'B&W Noir Detective',
    artStyle: '经典黑白黑色电影 (Film Noir)',
    colorPalette: Object.freeze(['#050505', '#262626', '#666666', '#b3b3b3', '#f2f2f2']),
    lightingMood: '高反差硬光百叶窗条纹 + 深沉剪影',
    texture: '黑白银盐颗粒、锐利阴影切割、雾气光束',
    aspectHint: '4:3 / 2.39:1',
    negativePrompt: 'color, rainbow, soft pastel, flat even lighting, modern glossy digital',
    promptTag: 'bw-film-noir',
    promptDesc: 'classic black and white film noir cinematography, dramatic chiaroscuro contrast, Venetian blind shadow stripes, silver gelatin film grain, smoky volumetric streetlamp beams',
    isBuiltin: true,
  }),
  Object.freeze({
    id: 'warm_gold_storybook',
    name: '暖金治愈绘本',
    nameEn: 'Warm Gold Storybook',
    artStyle: '水彩与彩铅融合治愈插画风',
    colorPalette: Object.freeze(['#4a3728', '#8d6346', '#e09f3e', '#f4d58d', '#fff3e2']),
    lightingMood: '午后黄金时刻暖阳 + 柔光漫射',
    texture: '水彩晕染纸纹、手绘彩铅笔触、温润边缘',
    aspectHint: '16:9 / 4:5',
    negativePrompt: 'cold metallic, dark horror, harsh neon, sterile CGI, sharp cyberpunk edges',
    promptTag: 'warm-gold-storybook',
    promptDesc: 'warm golden hour storybook illustration, soft watercolor wash blended with colored pencil strokes, cold-press cotton paper texture, cozy sunlit ambience, gentle nostalgic palette',
    isBuiltin: true,
  }),
];

const EXTRA_BUILTIN_STYLE_PACKS = [
  {
    id: 'guoman_3d_default', name: '国漫3D默认', nameEn: 'Guoman 3D Default',
    artStyle: '国漫3D漫剧渲染', colorPalette: ['#1b2a4a', '#3e6fb0', '#e8b34b', '#c94f3d', '#f5efe4'],
    lightingMood: '电影级三点布光 + 暖金轮廓光', texture: '细腻PBR材质、柔和景深、干净描边',
    aspectHint: '9:16 / 16:9',
    negativePrompt: 'flat 2D sketch, western comic ink, uncanny valley, muddy colors, extra fingers, watermark text',
    promptTag: 'guoman-3d-default',
    promptDesc: 'Chinese 3D animated drama (guoman) render, cinematic three-point lighting, warm golden rim light, clean stylized characters with refined facial features, rich PBR materials, soft depth of field',
    isBuiltin: true,
  },
  {
    id: 'guoman_2d_handdrawn', name: '国漫2D手绘', nameEn: 'Guoman 2D Hand-drawn',
    artStyle: '国漫2D手绘动画', colorPalette: ['#243447', '#5b8e7d', '#f2c14e', '#d96c47', '#faf3e3'],
    lightingMood: '清透天光 + 柔和赛璐璐阴影', texture: '手绘线条、平涂加渐变、纸感颗粒',
    aspectHint: '9:16 / 16:9',
    negativePrompt: '3D CGI plastic, photoreal skin, western comic ink, oversaturated neon, watermark text',
    promptTag: 'guoman-2d-handdrawn',
    promptDesc: 'Chinese 2D hand-drawn animated drama, clean line art, cel shading with soft gradients, luminous daylight, delicate paper grain',
    isBuiltin: true,
  },
  {
    id: 'hanman_polished', name: '韩漫精修厚涂', nameEn: 'Hanman Polished Painting',
    artStyle: '韩漫精修厚涂', colorPalette: ['#2a2135', '#7a5c9e', '#e8a2bf', '#f6d8c3', '#fdf6ec'],
    lightingMood: '柔焦逆光 + 珍珠高光', texture: '厚涂笔触、精修面部、发丝高光',
    aspectHint: '9:16',
    negativePrompt: 'rough sketch, flat colors, distorted hands, dull skin, watermark text',
    promptTag: 'hanman-polished',
    promptDesc: 'Korean webtoon polished thick-painting style, refined beautiful faces, glossy hair highlights, soft backlight with pearl glow, romantic vertical composition',
    isBuiltin: true,
  },
  {
    id: 'manju_3d_dark_cinematic', name: '漫剧3D暗黑电影', nameEn: 'Manju 3D Dark Cinematic',
    artStyle: '暗黑系3D漫剧电影渲染', colorPalette: ['#0d1117', '#27364a', '#8a3324', '#c9a227', '#e6e1d3'],
    lightingMood: '低调硬光 + 血色点缀光', texture: '体积雾、粗粝金属、深邃暗部',
    aspectHint: '9:16 / 2.39:1',
    negativePrompt: 'bright pastel, cute chibi, flat lighting, cheerful colors, watermark text',
    promptTag: 'manju-3d-dark',
    promptDesc: 'dark cinematic 3D animated drama, low-key hard lighting, volumetric fog, deep shadows with crimson accent light, gritty metal textures',
    isBuiltin: true,
  },
  {
    id: 'zhenren_short_drama', name: '真人短剧写实', nameEn: 'Live-action Short Drama',
    artStyle: '真人短剧影视写实', colorPalette: ['#232323', '#5a4a3a', '#b08968', '#d9c7a7', '#f4efe6'],
    lightingMood: '自然窗光 + 影视柔光箱', texture: '真实肤质、浅景深、轻微胶片感',
    aspectHint: '9:16',
    negativePrompt: 'anime, cartoon, CGI render, beauty filter plastic skin, watermark text',
    promptTag: 'live-action-short-drama',
    promptDesc: 'photorealistic live-action vertical short drama, natural window light with softbox fill, real skin texture, shallow depth of field, subtle film feel',
    isBuiltin: true,
  },
  {
    id: 'guofeng_25d', name: '国风2.5D', nameEn: 'Guofeng 2.5D',
    artStyle: '国风2.5D动画', colorPalette: ['#1f2a2e', '#3f6b5c', '#c8a24a', '#a63d40', '#efe6d0'],
    lightingMood: '云雾天光 + 金箔点光', texture: '工笔勾线叠2.5D体积、矿物颜料',
    aspectHint: '9:16 / 16:9',
    negativePrompt: 'western fantasy armor, neon cyber, photoreal, flat vector, watermark text',
    promptTag: 'guofeng-25d',
    promptDesc: 'Chinese guofeng 2.5D animation, gongbi line work over soft volumetric shading, mineral pigment palette, misty skylight with gold-leaf accents',
    isBuiltin: true,
  },
];

// laoli 影调卡结构: 六赛道 + 7 槽位 + 可解析区间
// ranges: lightRatio 为 1:N 的 N 区间; colorTempK 开尔文; saturation 0..1
const STYLE_CARD_ENRICHMENT = {
  guoman_3d_default: ['manju', ['国漫3D引擎渲染，电影级布光', '修长比例，精致五官，清晰骨相', '中高调，暗部保留细节', '暖金主调，青蓝环境色', '轻薄体积光，尘埃微粒', 'PBR织物与金属，次表面散射肤感', '金色粒子与光晕点缀'], [3, 5, 4200, 6000, 0.45, 0.75]],
  guoman_2d_handdrawn: ['manju', ['2D手绘赛璐璐', '清秀比例，线条干净', '高调明亮', '清透自然色', '通透空气，云影流动', '平涂加纸感颗粒', '手绘速度线与花瓣'], [2, 4, 5000, 6500, 0.4, 0.7]],
  hanman_polished: ['manju', ['韩漫厚涂精修', '精致小脸，长睫高光眼', '柔高中调', '粉紫珍珠色', '柔焦光晕', '厚涂笔触与发丝高光', '星芒与花瓣粒子'], [2, 3.5, 4500, 5800, 0.35, 0.65]],
  manju_3d_dark_cinematic: ['manju', ['暗黑3D电影渲染', '锋利骨相，压迫感体态', '低调深暗', '冷灰加血色点缀', '浓雾体积光', '粗粝金属与湿石', '火星与血雾'], [5, 9, 3200, 4800, 0.25, 0.55]],
  pixar_3d_render: ['manju', ['风格化3D动画渲染', '圆润可爱比例', '明亮高调', '糖果色高饱和', '清澈柔光空气', '绒毛织物与圆润材质', '柔和光斑'], [2, 3.5, 4800, 6200, 0.55, 0.85]],
  zhenren_short_drama: ['live_action', ['真人影视摄影', '真实人体比例与肤质', '自然中调', '肤色优先的自然色', '真实空气透视', '真实织物与皮肤', '无特效，实景光影'], [2, 4, 4000, 5600, 0.3, 0.6]],
  gritty_realism_noir: ['live_action', ['写实犯罪摄影', '真实骨相，疲惫感', '低调阴沉', '去饱和灰蓝', '阴天压抑空气', '自然肤质与粗糙表面', '无特效'], [4, 8, 3800, 5200, 0.15, 0.4]],
  shinkai_clear_anime: ['anime', ['日系剧场版动画', '清秀少年比例', '通透高调', '天蓝到琥珀渐变', '积雨云与光尘', '锐利赛璐璐边缘', '丁达尔光束'], [2, 4, 5200, 6800, 0.5, 0.8]],
  ink_gongbi_china: ['guofeng', ['工笔重彩水墨动画', '宋代人物比例，含蓄骨相', '留白中调', '矿物颜料低饱和', '薄雾散射', '宣纸纤维与墨色干湿', '墨晕与飞白'], [1.5, 3, 4500, 6000, 0.2, 0.45]],
  guofeng_25d: ['guofeng', ['国风2.5D动画', '东方骨相，衣纹飘逸', '中调云雾', '青绿金朱矿物色', '云雾天光', '工笔勾线叠体积', '金箔与云纹粒子'], [2.5, 4.5, 4400, 5800, 0.35, 0.65]],
  neon_cyber_dark: ['cinema', ['赛博朋克写实电影', '硬朗骨相，义体线条', '暗夜低调高反差', '青品霓虹', '雨雾颗粒', '湿沥青与金属反光', '霓虹光晕与雨丝'], [5, 10, 3000, 6500, 0.55, 0.9]],
  retro_hk_film: ['cinema', ['35mm胶片摄影', '年代感真实比例', '暖暗中低调', '琥珀加墨绿', '烟雾与光晕', '柯达粗颗粒', '慢门拖影'], [3, 6, 2800, 4200, 0.35, 0.65]],
  bw_noir_detective: ['cinema', ['黑白银盐摄影', '雕塑感骨相', '极端高反差', '纯黑白灰阶', '烟雾光束', '银盐颗粒', '百叶窗条纹影'], [6, 12, 3200, 5600, 0, 0.05]],
  warm_gold_storybook: ['storybook', ['水彩彩铅插画', '柔和圆润比例', '黄金时刻高调', '暖金奶油色', '午后暖阳漫射', '水彩纸纹与铅笔触', '光尘与花瓣'], [1.5, 3, 3500, 5000, 0.4, 0.7]],
};

function enrichStylePack(pack) {
  const meta = STYLE_CARD_ENRICHMENT[pack.id];
  const track = meta ? meta[0] : (pack.track || 'manju');
  const slotValues = meta ? meta[1] : STYLE_SLOT_KEYS.map(() => '');
  const r = meta ? meta[2] : [2, 5, 4000, 6000, 0.3, 0.7];
  const slots = {};
  STYLE_SLOT_KEYS.forEach((key, i) => {
    slots[key] = (pack.slots && pack.slots[key]) || slotValues[i] || '';
  });
  const ranges = pack.ranges && typeof pack.ranges === 'object' ? pack.ranges : {
    lightRatio: [r[0], r[1]], colorTempK: [r[2], r[3]], saturation: [r[4], r[5]],
  };
  return Object.freeze({
    ...pack,
    track,
    version: Number(pack.version) > 0 ? Number(pack.version) : 1,
    slots: Object.freeze(slots),
    ranges: Object.freeze({
      lightRatio: Object.freeze([...ranges.lightRatio]),
      colorTempK: Object.freeze([...ranges.colorTempK]),
      saturation: Object.freeze([...ranges.saturation]),
    }),
    thumbnail: pack.thumbnail || null,
    palettePreview: Object.freeze([...(pack.colorPalette || [])]),
  });
}

export const BUILTIN_STYLE_PACKS = Object.freeze(
  [...RAW_BUILTIN_STYLE_PACKS, ...EXTRA_BUILTIN_STYLE_PACKS].map(enrichStylePack),
);

export function getDefaultStylePack(customPacks = []) {
  return getStylePackById(DEFAULT_STYLE_PACK_ID, customPacks) || BUILTIN_STYLE_PACKS[0];
}

export function sanitizeId(raw, fallback = 'item') {
  const s = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return s || fallback;
}

export function normalizeHexColor(value) {
  const v = String(value || '').trim();
  if (!HEX_COLOR_REGEX.test(v)) return null;
  if (v.length === 4) {
    return `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`.toLowerCase();
  }
  return v.toLowerCase();
}

export function getAllStylePacks(customPacks = []) {
  const custom = Array.isArray(customPacks) ? customPacks.filter(Boolean) : [];
  return [...BUILTIN_STYLE_PACKS, ...custom];
}

export function getStylePackById(packId, customPacks = []) {
  const id = String(packId || '').trim();
  if (!id) return null;
  return getAllStylePacks(customPacks).find((p) => p.id === id) || null;
}

export function validateStylePackInput(input = {}, existingCustomPacks = []) {
  const name = String(input.name || '').trim();
  if (!name) {
    return { ok: false, error: '风格包名称不能为空', code: 'MISSING_NAME' };
  }
  if (name.length > 48) {
    return { ok: false, error: '风格包名称不能超过 48 字', code: 'NAME_TOO_LONG' };
  }

  const artStyle = String(input.artStyle || '').trim();
  if (!artStyle) {
    return { ok: false, error: '画风（artStyle）不能为空', code: 'MISSING_ART_STYLE' };
  }

  let rawPalette = input.colorPalette;
  if (typeof rawPalette === 'string') {
    rawPalette = rawPalette
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (!Array.isArray(rawPalette) || rawPalette.length === 0) {
    rawPalette = ['#0f172a', '#334155', '#38bdf8', '#f59e0b', '#f8fafc'];
  }
  const colorPalette = [];
  for (const c of rawPalette) {
    const hex = normalizeHexColor(c);
    if (!hex) {
      return { ok: false, error: `非法色板 hex 值: ${String(c)}`, code: 'INVALID_COLOR' };
    }
    if (!colorPalette.includes(hex)) colorPalette.push(hex);
  }
  if (colorPalette.length > 8) {
    return { ok: false, error: '色板颜色最多支持 8 个', code: 'TOO_MANY_COLORS' };
  }

  const lightingMood = String(input.lightingMood || '自然电影柔光').trim();
  const texture = String(input.texture || '细腻电影胶片颗粒').trim();
  const aspectHint = String(input.aspectHint || '16:9').trim();
  const negativePrompt = String(input.negativePrompt || '').trim();
  const nameEn = String(input.nameEn || '').trim() || name;
  const promptTag = String(input.promptTag || '').trim() || sanitizeId(nameEn, 'custom_style');

  const rawId = input.id ? sanitizeId(input.id, '') : `custom_${sanitizeId(nameEn, 'pack')}`;
  if (BUILTIN_STYLE_PACKS.some((b) => b.id === rawId)) {
    return { ok: false, error: `风格包 ID 与内置预设冲突: ${rawId}`, code: 'BUILTIN_ID_CONFLICT' };
  }

  let id = rawId || `custom_${Date.now().toString(36)}`;
  const existingIds = new Set((Array.isArray(existingCustomPacks) ? existingCustomPacks : []).map((p) => p.id));
  if (existingIds.has(id) && !input.allowOverwrite) {
    id = `${id}_${existingIds.size + 1}`;
  }

  const promptDesc = String(input.promptDesc || '').trim()
    || `${artStyle}, palette ${colorPalette.join('/')}, lighting: ${lightingMood}, texture: ${texture}`;

  const track = STYLE_TRACKS.some((t) => t.id === input.track) ? input.track : 'manju';
  const slots = {};
  for (const key of STYLE_SLOT_KEYS) {
    slots[key] = String((input.slots && input.slots[key]) || '').trim();
  }
  if (!slots.imagingBase) slots.imagingBase = artStyle;
  if (!slots.tonalRange) slots.tonalRange = lightingMood;
  if (!slots.materialResponse) slots.materialResponse = texture;
  const ranges = normalizeStyleRanges(input.ranges);
  const rangeCheck = validateStylePackRanges({ ranges });
  if (!rangeCheck.ok) {
    return { ok: false, error: rangeCheck.errors[0].message, code: 'INVALID_STYLE_RANGE', errors: rangeCheck.errors };
  }
  const prevSame = (Array.isArray(existingCustomPacks) ? existingCustomPacks : []).find((x) => x.id === id);
  const pack = {
    id,
    name,
    nameEn,
    artStyle,
    colorPalette,
    lightingMood,
    texture,
    aspectHint,
    negativePrompt,
    promptTag,
    promptDesc,
    track,
    slots,
    ranges,
    version: prevSame ? (Number(prevSame.version) || 1) + 1 : (Number(input.version) > 0 ? Number(input.version) : 1),
    thumbnail: typeof input.thumbnail === 'string' && input.thumbnail ? input.thumbnail : null,
    palettePreview: [...colorPalette],
    isBuiltin: false,
    createdAt: input.createdAt || new Date().toISOString(),
  };

  return { ok: true, pack };
}

/**
 * Strip ONLY [[STYLE_PACK: ...]] marker blocks without touching
 * [[LIGHTING: ...]], [[IDENTITY_LOCK: ...]], [[OUTFIT: ...]] or user text.
 */
export function stripStylePackBlock(prompt = '') {
  return String(prompt ?? '')
    .replace(STYLE_PACK_BLOCK_REGEX, ' ')
    .replace(/,\s*,+/g, ',')
    .replace(/\s+,/g, ',')
    .replace(/^\s*,\s*|\s*,\s*$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function buildStylePackFragment(pack) {
  if (!pack) return '';
  const palette = Array.isArray(pack.colorPalette) ? pack.colorPalette.join('/') : '';
  const parts = [
    `id=${pack.id}`,
    `name=${pack.name}`,
    `art=${pack.artStyle}`,
    palette ? `palette=${palette}` : '',
    pack.lightingMood ? `lighting=${pack.lightingMood}` : '',
    pack.texture ? `texture=${pack.texture}` : '',
    pack.promptDesc ? `desc=${pack.promptDesc}` : '',
  ].filter(Boolean);
  return `${STYLE_PACK_MARKER_PREFIX} ${parts.join('; ')} ${STYLE_PACK_MARKER_SUFFIX}`;
}

/**
 * Idempotently compose [[STYLE_PACK: ...]] onto a base prompt while keeping
 * existing Q3 [[LIGHTING: ...]] and Q4 [[IDENTITY_LOCK: ...]] / [[OUTFIT: ...]] intact.
 */
export function composeStylePackPrompt(basePrompt = '', packOrId = null, customPacks = []) {
  const pack = typeof packOrId === 'string'
    ? getStylePackById(packOrId, customPacks)
    : packOrId;

  const cleaned = stripStylePackBlock(basePrompt);
  if (!pack) {
    return {
      ok: true,
      pack: null,
      basePrompt: cleaned,
      fragment: '',
      composedPrompt: cleaned,
      changed: cleaned !== String(basePrompt ?? '').trim(),
    };
  }

  const fragment = buildStylePackFragment(pack);
  const composedPrompt = cleaned ? `${cleaned}, ${fragment}` : fragment;
  return {
    ok: true,
    pack,
    basePrompt: cleaned,
    fragment,
    composedPrompt,
    changed: composedPrompt !== String(basePrompt ?? '').trim(),
  };
}

export function createEmptyStylePacksState(projectId = 'default') {
  return {
    version: STYLE_PACK_CATALOG_VERSION,
    projectId: String(projectId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'default',
    customPacks: [],
    projectStylePackId: null,
    projectComposedPrompt: '',
    shotOverrides: {},
    viewOrder: [],
    updatedAt: null,
  };
}

export function normalizeStylePacksState(raw = {}, projectId = 'default') {
  const base = createEmptyStylePacksState(projectId);
  if (!raw || typeof raw !== 'object') return base;
  const customPacks = Array.isArray(raw.customPacks)
    ? raw.customPacks
        .filter((p) => p && typeof p === 'object' && p.id && p.name)
        .map((p) => ({
          id: String(p.id),
          name: String(p.name),
          nameEn: String(p.nameEn || p.name),
          artStyle: String(p.artStyle || ''),
          colorPalette: Array.isArray(p.colorPalette) ? p.colorPalette.map(String) : [],
          lightingMood: String(p.lightingMood || ''),
          texture: String(p.texture || ''),
          aspectHint: String(p.aspectHint || '16:9'),
          negativePrompt: String(p.negativePrompt || ''),
          promptTag: String(p.promptTag || p.id),
          promptDesc: String(p.promptDesc || ''),
          track: STYLE_TRACKS.some((t) => t.id === p.track) ? p.track : 'manju',
          slots: Object.fromEntries(STYLE_SLOT_KEYS.map((k) => [k, String((p.slots && p.slots[k]) || '')])),
          ranges: normalizeStyleRanges(p.ranges),
          version: Number(p.version) > 0 ? Number(p.version) : 1,
          thumbnail: typeof p.thumbnail === 'string' && p.thumbnail ? p.thumbnail : null,
          palettePreview: Array.isArray(p.colorPalette) ? p.colorPalette.map(String) : [],
          isBuiltin: false,
          createdAt: p.createdAt || null,
        }))
    : [];

  const shotOverrides = {};
  if (raw.shotOverrides && typeof raw.shotOverrides === 'object') {
    for (const [k, v] of Object.entries(raw.shotOverrides)) {
      if (!v || typeof v !== 'object') continue;
      shotOverrides[String(k)] = {
        shotId: String(v.shotId || k),
        stylePackId: v.stylePackId ? String(v.stylePackId) : null,
        stylePackName: v.stylePackName ? String(v.stylePackName) : null,
        basePrompt: stripStyleInjection(String(v.basePrompt || '')),
        fragment: '',
        composedPrompt: stripStyleInjection(String(v.basePrompt || v.composedPrompt || '')),
        updatedAt: v.updatedAt || null,
      };
    }
  }

  const viewOrder = Array.isArray(raw.viewOrder)
    ? raw.viewOrder.map((id) => String(id).trim()).filter(Boolean)
    : [];

  return {
    version: STYLE_PACK_CATALOG_VERSION,
    projectId: base.projectId,
    customPacks,
    projectStylePackId: raw.projectStylePackId ? String(raw.projectStylePackId) : null,
    projectComposedPrompt: stripStyleInjection(String(raw.projectComposedPrompt || '')),
    shotOverrides,
    viewOrder,
    updatedAt: raw.updatedAt || null,
  };
}

export function saveCustomStylePack(state, input = {}) {
  const cur = normalizeStylePacksState(state, state?.projectId);
  const check = validateStylePackInput(input, cur.customPacks);
  if (!check.ok) return check;
  const filtered = cur.customPacks.filter((p) => p.id !== check.pack.id);
  const next = {
    ...cur,
    customPacks: [...filtered, check.pack],
    updatedAt: new Date().toISOString(),
  };
  return { ok: true, state: next, pack: check.pack };
}

export function applyStylePackToProject(state, packId, basePrompt = '') {
  const cur = normalizeStylePacksState(state, state?.projectId);
  const pack = getStylePackById(packId, cur.customPacks);
  if (!pack) {
    return { ok: false, error: `未找到风格预设包: ${packId}`, code: 'STYLE_PACK_NOT_FOUND' };
  }
  const composed = composeStylePackPrompt(basePrompt || cur.projectComposedPrompt, pack, cur.customPacks);
  const now = new Date().toISOString();
  const next = {
    ...cur,
    projectStylePackId: pack.id,
    // 发送时拼（ArcReel 口径）：保存正文只留干净 base，注入块只进派发 payload
    projectComposedPrompt: composed.basePrompt,
    updatedAt: now,
  };
  return {
    ok: true,
    state: next,
    pack,
    fragment: composed.fragment,
    composedPrompt: composed.composedPrompt,
  };
}

export function applyStylePackToShot(state, shotId, packId, basePrompt = '') {
  const sid = String(shotId || '').trim();
  if (!sid) {
    return { ok: false, error: '缺少必填字段 shotId', code: 'MISSING_SHOT_ID' };
  }
  const cur = normalizeStylePacksState(state, state?.projectId);
  const pack = getStylePackById(packId, cur.customPacks);
  if (!pack) {
    return { ok: false, error: `未找到风格预设包: ${packId}`, code: 'STYLE_PACK_NOT_FOUND' };
  }
  const prev = cur.shotOverrides[sid] || {};
  const sourcePrompt = basePrompt !== undefined && basePrompt !== ''
    ? String(basePrompt)
    : String(prev.basePrompt ?? prev.composedPrompt ?? '');
  const composed = composeStylePackPrompt(sourcePrompt, pack, cur.customPacks);
  const now = new Date().toISOString();
  const override = {
    shotId: sid,
    stylePackId: pack.id,
    stylePackName: pack.name,
    stylePackVersion: pack.version || 1,
    basePrompt: composed.basePrompt,
    fragment: '',
    composedPrompt: composed.basePrompt,
    updatedAt: now,
  };
  const next = {
    ...cur,
    shotOverrides: {
      ...cur.shotOverrides,
      [sid]: override,
    },
    updatedAt: now,
  };
  return {
    ok: true,
    state: next,
    pack,
    override,
    fragment: composed.fragment,
    composedPrompt: composed.composedPrompt,
  };
}

export function clearStylePack(state, { scope = 'project', shotId = '', basePrompt = '' } = {}) {
  const cur = normalizeStylePacksState(state, state?.projectId);
  const now = new Date().toISOString();
  if (scope === 'shot') {
    const sid = String(shotId || '').trim();
    if (!sid) {
      return { ok: false, error: '清除分镜风格时必须提供 shotId', code: 'MISSING_SHOT_ID' };
    }
    const prev = cur.shotOverrides[sid] || {};
    const cleaned = stripStylePackBlock(basePrompt || prev.basePrompt || prev.composedPrompt || '');
    const shotOverrides = { ...cur.shotOverrides };
    delete shotOverrides[sid];
    return {
      ok: true,
      scope: 'shot',
      shotId: sid,
      cleanedPrompt: cleaned,
      state: { ...cur, shotOverrides, updatedAt: now },
    };
  }
  const cleaned = stripStylePackBlock(basePrompt || cur.projectComposedPrompt || '');
  return {
    ok: true,
    scope: 'project',
    cleanedPrompt: cleaned,
    state: {
      ...cur,
      projectStylePackId: null,
      projectComposedPrompt: cleaned,
      updatedAt: now,
    },
  };
}

export function resolveEffectiveStylePack(state, shotId = '') {
  const cur = normalizeStylePacksState(state, state?.projectId);
  const sid = String(shotId || '').trim();
  const override = sid ? cur.shotOverrides[sid] : null;
  if (override && override.stylePackId) {
    const pack = getStylePackById(override.stylePackId, cur.customPacks);
    if (pack) return { source: 'shot', pack, override };
  }
  if (cur.projectStylePackId) {
    const pack = getStylePackById(cur.projectStylePackId, cur.customPacks);
    if (pack) return { source: 'project', pack, override: null };
  }
  return { source: 'none', pack: null, override: null };
}

export function setViewModeOrder(state, orderedIds = []) {
  const cur = normalizeStylePacksState(state, state?.projectId);
  if (!Array.isArray(orderedIds)) {
    return { ok: false, error: 'order 必须为数组', code: 'INVALID_ORDER' };
  }
  const cleaned = [];
  const seen = new Set();
  for (const id of orderedIds) {
    const s = String(id || '').trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    cleaned.push(s);
  }
  return {
    ok: true,
    order: cleaned,
    state: {
      ...cur,
      viewOrder: cleaned,
      updatedAt: new Date().toISOString(),
    },
  };
}

/**
 * Dual-view same-source adapter (Canvas ↔ Storyboard).
 * Extracts storyboard shot list from project `{ nodes, shots, edges }` without
 * mutating or dropping canvas coordinates `(x, y)` or edges.
 */
export function extractStoryboardShots(project = {}, viewOrder = [], styleState = null) {
  const nodes = Array.isArray(project?.nodes) ? project.nodes : [];
  const edges = Array.isArray(project?.edges) ? project.edges : [];
  const rawShots = Array.isArray(project?.shots) ? project.shots : [];

  const edgeCountMap = new Map();
  for (const e of edges) {
    if (e?.from) edgeCountMap.set(e.from, (edgeCountMap.get(e.from) || 0) + 1);
    if (e?.to) edgeCountMap.set(e.to, (edgeCountMap.get(e.to) || 0) + 1);
  }

  const orderIndexMap = new Map();
  if (Array.isArray(viewOrder)) {
    viewOrder.forEach((id, idx) => orderIndexMap.set(String(id), idx));
  }

  const sourceList = [];
  // Prefer explicit `shots` array if provided; otherwise derive from `script` nodes
  // (or fallback to all nodes if no `script` node exists yet).
  if (rawShots.length > 0) {
    rawShots.forEach((s, idx) => {
      sourceList.push({ item: s, kind: 'shot', rawIdx: idx });
    });
  } else {
    const scriptNodes = nodes.filter((n) => n && n.type === 'script');
    const candidateNodes = scriptNodes.length > 0 ? scriptNodes : nodes;
    candidateNodes.forEach((n, idx) => {
      sourceList.push({ item: n, kind: 'node', rawIdx: idx });
    });
  }

  const mapped = sourceList.map(({ item, kind, rawIdx }) => {
    const id = String(item.id || `shot_${rawIdx + 1}`);
    const data = item.data && typeof item.data === 'object' ? item.data : {};
    const title = String(item.title || data.title || data.name || `分镜 #${rawIdx + 1}`);
    const dialogue = String(item.dialogue ?? data.dialogue ?? data.text ?? data.script ?? item.prompt ?? '');
    const shotSize = String(item.shotSize || data.shotSize || data.size || 'MS');
    const cameraMove = String(item.cameraMove || data.cameraMove || data.camera || 'static');
    const duration = Number(item.duration ?? data.duration ?? 3) || 3;
    const thumbnail = item.thumbnail || data.thumbnail || data.imgUrl || '';
    const prompt = String(item.prompt ?? data.prompt ?? data.image_prompt ?? '');
    const hasExplicitOrder = Number.isFinite(Number(item.order));
    const hasShotIndex = Number.isFinite(Number(item.shotIndex ?? data.shotIndex));
    const sortRank = orderIndexMap.has(id)
      ? orderIndexMap.get(id)
      : (hasExplicitOrder ? Number(item.order) : (hasShotIndex ? Number(item.shotIndex ?? data.shotIndex) : rawIdx));

    const effective = styleState ? resolveEffectiveStylePack(styleState, id) : { source: 'none', pack: null };
    const lightingMatch = prompt.match(/\[\[LIGHTING:\s*([^\]|;]+)/i);
    const outfitMatch = prompt.match(/\[\[OUTFIT:\s*([^\]|;]+)/i);

    return {
      id,
      kind,
      title,
      dialogue,
      shotSize,
      cameraMove,
      duration,
      thumbnail,
      prompt,
      x: Number.isFinite(Number(item.x)) ? Number(item.x) : null,
      y: Number.isFinite(Number(item.y)) ? Number(item.y) : null,
      order: sortRank,
      shotIndex: sortRank + 1,
      edgeCount: edgeCountMap.get(id) || 0,
      stylePackId: effective.pack ? effective.pack.id : (item.stylePackId || data.stylePackId || null),
      stylePackName: effective.pack ? effective.pack.name : null,
      styleSource: effective.source,
      lightingBadge: item.lightingBadge || data.lightingBadge || (lightingMatch ? lightingMatch[1].trim() : null),
      wardrobeBadge: item.wardrobeBadge || data.wardrobeBadge || (outfitMatch ? outfitMatch[1].trim() : null),
      _rawIdx: rawIdx,
    };
  });

  mapped.sort((a, b) => (a.order - b.order) || (a._rawIdx - b._rawIdx));
  return mapped.map((s, idx) => {
    const { _rawIdx, ...rest } = s;
    return { ...rest, order: idx, shotIndex: idx + 1 };
  });
}

export function reorderStoryboardShots(shots = [], fromIndex, toIndex) {
  const list = Array.isArray(shots) ? [...shots] : [];
  if (fromIndex < 0 || fromIndex >= list.length || toIndex < 0 || toIndex >= list.length || fromIndex === toIndex) {
    return list.map((s, idx) => ({ ...s, order: idx, shotIndex: idx + 1 }));
  }
  const [moved] = list.splice(fromIndex, 1);
  list.splice(toIndex, 0, moved);
  return list.map((s, idx) => ({ ...s, order: idx, shotIndex: idx + 1 }));
}

export function moveStoryboardShot(shots = [], shotId, direction) {
  const list = Array.isArray(shots) ? [...shots] : [];
  const idx = list.findIndex((s) => String(s.id) === String(shotId));
  if (idx === -1) return list;
  const target = direction === 'up' ? idx - 1 : (direction === 'down' ? idx + 1 : idx);
  if (target < 0 || target >= list.length) return list;
  return reorderStoryboardShots(list, idx, target);
}

/**
 * Apply storyboard card edits back into the SAME source project object,
 * strictly preserving all node `(x, y)` coordinates and `edges`.
 */
export function applyStoryboardEditToProject(project = {}, shotId, patch = {}) {
  const sid = String(shotId || '').trim();
  if (!sid) return { ok: false, error: '缺少 shotId', code: 'MISSING_SHOT_ID' };

  const nodes = Array.isArray(project.nodes) ? project.nodes.map((n) => ({ ...n })) : [];
  const edges = Array.isArray(project.edges) ? project.edges.map((e) => ({ ...e })) : [];
  const shots = Array.isArray(project.shots) ? project.shots.map((s) => ({ ...s })) : undefined;

  let updated = false;
  const patchFields = (target) => {
    const nextData = target.data && typeof target.data === 'object' ? { ...target.data } : undefined;
    if (patch.title !== undefined) {
      target.title = String(patch.title);
      if (nextData) nextData.title = String(patch.title);
    }
    if (patch.dialogue !== undefined) {
      if (nextData) nextData.text = String(patch.dialogue);
      else target.dialogue = String(patch.dialogue);
    }
    if (patch.shotSize !== undefined) {
      if (nextData) nextData.shotSize = String(patch.shotSize);
      else target.shotSize = String(patch.shotSize);
    }
    if (patch.prompt !== undefined) {
      if (nextData) nextData.prompt = String(patch.prompt);
      else target.prompt = String(patch.prompt);
    }
    if (patch.order !== undefined && Number.isFinite(Number(patch.order))) {
      target.order = Number(patch.order);
      target.shotIndex = Number(patch.order) + 1;
    }
    if (patch.stylePackId !== undefined) {
      if (nextData) nextData.stylePackId = patch.stylePackId;
      else target.stylePackId = patch.stylePackId;
    }
    if (nextData) target.data = nextData;
    return target;
  };

  for (let i = 0; i < nodes.length; i += 1) {
    if (String(nodes[i].id) === sid) {
      const origX = nodes[i].x;
      const origY = nodes[i].y;
      nodes[i] = patchFields(nodes[i]);
      // Guarantee coordinates are never dropped or mutated by storyboard edits
      nodes[i].x = origX;
      nodes[i].y = origY;
      updated = true;
    }
  }

  if (shots) {
    for (let i = 0; i < shots.length; i += 1) {
      if (String(shots[i].id) === sid) {
        shots[i] = patchFields(shots[i]);
        updated = true;
      }
    }
  }

  if (!updated) {
    return { ok: false, error: `未找到分镜/节点: ${sid}`, code: 'NOT_FOUND' };
  }

  const nextProject = { ...project, nodes, edges };
  if (shots) nextProject.shots = shots;
  return { ok: true, project: nextProject };
}

/* ------------------------------------------------------------------ */
/* laoli 影调卡区间 gate + LMD 注入 + ArcReel 过期标记                  */
/* 口径：包区间非法 = error（建包/派发前拦）；镜级光影越界 = warning。 */
/* ------------------------------------------------------------------ */

export const DEFAULT_STYLE_RANGES = Object.freeze({
  lightRatio: Object.freeze([2, 5]),
  colorTempK: Object.freeze([4000, 6000]),
  saturation: Object.freeze([0.3, 0.7]),
});

function toRangePair(value, fallback) {
  if (Array.isArray(value) && value.length >= 2) {
    const a = Number(value[0]);
    const b = Number(value[1]);
    if (Number.isFinite(a) && Number.isFinite(b)) return [a, b];
    return [NaN, NaN];
  }
  if (value && typeof value === 'object') {
    const a = Number(value.min);
    const b = Number(value.max);
    if (Number.isFinite(a) && Number.isFinite(b)) return [a, b];
    return [NaN, NaN];
  }
  if (value === undefined || value === null) return [...fallback];
  return [NaN, NaN];
}

export function normalizeStyleRanges(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    lightRatio: toRangePair(src.lightRatio, DEFAULT_STYLE_RANGES.lightRatio),
    colorTempK: toRangePair(src.colorTempK, DEFAULT_STYLE_RANGES.colorTempK),
    saturation: toRangePair(src.saturation, DEFAULT_STYLE_RANGES.saturation),
  };
}

export function validateStylePackRanges(pack) {
  const ranges = normalizeStyleRanges(pack && pack.ranges);
  const errors = [];
  const check = (key, label, lo, hi) => {
    const [min, max] = ranges[key];
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      errors.push({ code: 'INVALID_STYLE_RANGE', field: key, message: `${label}区间不可解析: ${JSON.stringify(ranges[key])}` });
    } else if (min > max) {
      errors.push({ code: 'INVALID_STYLE_RANGE', field: key, message: `${label}区间下限大于上限: [${min}, ${max}]` });
    } else if (min < lo || max > hi) {
      errors.push({ code: 'INVALID_STYLE_RANGE', field: key, message: `${label}区间超出合法域 [${lo}, ${hi}]: [${min}, ${max}]` });
    }
  };
  check('lightRatio', '光比(1:N)', 1, 32);
  check('colorTempK', '色温(K)', 1000, 12000);
  check('saturation', '饱和度', 0, 1);
  return { ok: errors.length === 0, errors, ranges };
}

/** 解析镜级光影值："1:4" / 4 / "5500K" / "60%" / 0.6 */
export function parseLightingValue(field, value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value).trim();
  if (field === 'lightRatio') {
    const m = text.match(/^1\s*[:：]\s*([\d.]+)$/);
    if (m) return Number(m[1]);
  }
  if (field === 'saturation' && text.endsWith('%')) {
    const n = Number(text.slice(0, -1));
    return Number.isFinite(n) ? n / 100 : null;
  }
  const n = Number(text.replace(/[kK]$/, ''));
  return Number.isFinite(n) ? n : null;
}

/** 镜级光影 vs 包区间：越界 warning（不阻断派发，提示调回区间内） */
export function checkShotLightingAgainstPack(pack, shotLighting = {}) {
  const warnings = [];
  if (!pack || !shotLighting || typeof shotLighting !== 'object') return warnings;
  const ranges = normalizeStyleRanges(pack.ranges);
  const labels = { lightRatio: '光比', colorTempK: '色温', saturation: '饱和度' };
  const fmt = (field, v) => (field === 'lightRatio' ? `1:${v}` : field === 'colorTempK' ? `${v}K` : String(v));
  for (const field of Object.keys(labels)) {
    const raw = shotLighting[field];
    if (raw === undefined || raw === null || raw === '') continue;
    const value = parseLightingValue(field, raw);
    if (value === null) {
      warnings.push({
        code: 'STYLE_LIGHTING_UNPARSEABLE', level: 'warning', field,
        message: `镜级${labels[field]}不可解析（${String(raw)}），无法与画风包「${pack.name}」区间校验`,
      });
      continue;
    }
    const [min, max] = ranges[field];
    if (value < min || value > max) {
      warnings.push({
        code: 'STYLE_LIGHTING_OUT_OF_RANGE', level: 'warning', field, value, range: [min, max],
        message: `镜级${labels[field]} ${fmt(field, value)} 超出画风包「${pack.name}」区间 [${fmt(field, min)}, ${fmt(field, max)}]`,
      });
    }
  }
  return warnings;
}

/**
 * 派发用风格解析：显式 > 单镜覆盖 > 项目 > 默认漫剧包兜底。
 * 未选时不裸奔：默认包注入 + STYLE_PACK_NOT_SELECTED warning 注明兜底。
 */
export function resolveDispatchStylePack(state, { shotId = '', explicitPackId = '' } = {}) {
  const cur = normalizeStylePacksState(state || {}, state?.projectId);
  const warnings = [];
  if (explicitPackId) {
    const pack = getStylePackById(explicitPackId, cur.customPacks);
    if (pack) return { pack, source: 'explicit', warnings };
    warnings.push({
      code: 'STYLE_PACK_NOT_FOUND', level: 'warning',
      message: `指定的画风包不存在（${explicitPackId}），已回退项目/默认画风`,
    });
  }
  const effective = resolveEffectiveStylePack(cur, shotId);
  if (effective.pack) return { pack: effective.pack, source: effective.source, warnings };
  const fallback = getDefaultStylePack(cur.customPacks);
  warnings.push({
    code: 'STYLE_PACK_NOT_SELECTED', level: 'warning',
    message: `未选择画风包，已用默认漫剧包「${fallback.name}」兜底注入；请在顶栏「画风」选择`,
    fallbackPackId: fallback.id,
  });
  return { pack: fallback, source: 'default', warnings };
}

function formatRangesText(pack) {
  const r = normalizeStyleRanges(pack.ranges);
  return `光比1:${r.lightRatio[0]}–1:${r.lightRatio[1]}，色温${r.colorTempK[0]}–${r.colorTempK[1]}K，饱和度${r.saturation[0]}–${r.saturation[1]}`;
}

/**
 * LMD 式自然语言画风块。视频带参考图只带短锚（Toonflow 口径），
 * 无参考/图片类（角色卡/场景卡/首帧）带全文。negativePrompt 独立通道返回。
 */
export function buildStyleInjection(pack, { kind = 'image', hasReferences = false } = {}) {
  if (!pack) return { head: '', tail: '', anchor: '', negativePrompt: '', mode: 'none' };
  const palette = (pack.colorPalette || []).join('/');
  const anchor = `【画风锚】${pack.name} · ${pack.artStyle}${palette ? ` · 色板${palette}` : ''}`;
  const negativePrompt = String(pack.negativePrompt || '').trim();
  if (kind === 'video' && hasReferences) {
    return {
      head: `${anchor}（参考图已带画风，文字只作短锚）`,
      tail: `【画风重申】保持「${pack.name}」画风与参考图一致，不漂移。`,
      anchor, negativePrompt, mode: 'short_anchor',
    };
  }
  const slotText = STYLE_SLOT_KEYS
    .map((key) => (pack.slots && pack.slots[key] ? `${STYLE_SLOT_LABELS[key]}：${pack.slots[key]}` : ''))
    .filter(Boolean)
    .join('；');
  const head = `【画风·最高优先级】${pack.name}：${pack.promptDesc || pack.artStyle}。`
    + (slotText ? `${slotText}。` : '')
    + `区间：${formatRangesText(pack)}${palette ? `；色板${palette}` : ''}。`;
  const tail = `【画风重申】全程保持「${pack.name}」画风（${pack.artStyle}），色板、光影与材质不漂移。`;
  return { head, tail, anchor, negativePrompt, mode: 'full' };
}

/** 剥掉已注入的画风块/标记，恢复干净保存正文（幂等重注入与落盘清洗共用） */
export function stripStyleInjection(prompt = '') {
  const raw = String(prompt ?? '');
  const hadInjection = /【画风·最高优先级】|【画风锚】|【画风重申】/.test(raw);
  let text = stripStylePackBlock(raw);
  text = text
    .replace(/【画风·最高优先级】[^\n]*\n?/g, '')
    .replace(/【画风锚】[^\n]*\n?/g, '')
    .replace(/\n?【画风重申】[^\n]*/g, '');
  if (hadInjection) {
    text = text.replace(/\nNegative prompt:[^\n]*$/m, '');
  }
  return text.trim();
}

/**
 * 发送时拼：head 置顶 + 正文 + tail 重申 + negativePrompt 进负向通道。
 * 返回的 prompt 只进派发 payload；调用方保存的正文保持 strip 后的干净版。
 */
export function injectStyleIntoPrompt(prompt = '', pack, opts = {}) {
  const body = stripStyleInjection(prompt);
  const injection = buildStyleInjection(pack, opts);
  if (!pack) {
    return { prompt: body, body, ...injection, stylePackId: null, stylePackVersion: null };
  }
  let composed = [injection.head, body, injection.tail].filter(Boolean).join('\n');
  if (injection.negativePrompt && !composed.includes(injection.negativePrompt)) {
    if (/^Negative prompt:/m.test(composed)) {
      composed = composed.replace(/^Negative prompt:.*$/m, (line) => `${line}, ${injection.negativePrompt}`);
    } else {
      composed = `${composed}\nNegative prompt: ${injection.negativePrompt}`;
    }
  }
  return {
    prompt: composed,
    body,
    ...injection,
    stylePackId: pack.id,
    stylePackVersion: pack.version || 1,
  };
}

/**
 * ArcReel 式过期标记：产物/派发记录带 stylePackId+版本，与当前生效包比对，
 * 不一致标 style_changed 提示重生；不自动重生、不静默复用。
 */
export function annotateStyleStaleness(artifact, currentPack) {
  const recordedId = artifact && artifact.stylePackId ? String(artifact.stylePackId) : null;
  const recordedVersion = artifact && Number(artifact.stylePackVersion) > 0
    ? Number(artifact.stylePackVersion) : null;
  const currentId = currentPack ? currentPack.id : null;
  const currentVersion = currentPack ? (currentPack.version || 1) : null;
  let styleChanged = false;
  let reason = null;
  if (!recordedId) {
    styleChanged = true;
    reason = '产物未记录生成时画风（旧产物），无法确认与当前画风一致';
  } else if (recordedId !== currentId) {
    styleChanged = true;
    reason = `生成时画风 ${recordedId} 与当前画风 ${currentId} 不一致`;
  } else if (recordedVersion !== null && currentVersion !== null && recordedVersion !== currentVersion) {
    styleChanged = true;
    reason = `画风包版本已更新（v${recordedVersion} → v${currentVersion}）`;
  }
  return {
    ...artifact,
    style_changed: styleChanged,
    styleStaleReason: reason,
    needsRegeneration: styleChanged,
    autoRegenerate: false,
    currentStylePackId: currentId,
    currentStylePackVersion: currentVersion,
  };
}

export function annotateStyleStalenessList(artifacts = [], currentPack) {
  return (Array.isArray(artifacts) ? artifacts : []).map((a) => annotateStyleStaleness(a, currentPack));
}
