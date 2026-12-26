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

export const STYLE_PACK_CATALOG_VERSION = 1;
export const STYLE_PACK_MARKER_PREFIX = '[[STYLE_PACK:';
export const STYLE_PACK_MARKER_SUFFIX = ']]';
export const STYLE_PACK_BLOCK_REGEX = /\s*\[\[STYLE_PACK:[\s\S]*?\]\]\s*/gi;

const HEX_COLOR_REGEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export const BUILTIN_STYLE_PACKS = Object.freeze([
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
]);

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
        basePrompt: String(v.basePrompt || ''),
        fragment: String(v.fragment || ''),
        composedPrompt: String(v.composedPrompt || ''),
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
    projectComposedPrompt: String(raw.projectComposedPrompt || ''),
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
    projectComposedPrompt: composed.composedPrompt,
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
    basePrompt: composed.basePrompt,
    fragment: composed.fragment,
    composedPrompt: composed.composedPrompt,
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
