/**
 * ReelNode - projectCenter.js
 * 多项目注册表 + 系列 → 集 层级（纯逻辑、ESM、零依赖、无 fs）。
 *
 * 数据模型（data/project-registry.json）：
 *   { version: 1,
 *     projects: [{ id, name, description, cover, seriesId, episodeNumber,
 *                  status: 'active' | 'trashed', createdAt, updatedAt, lastOpenedAt }],
 *     series:   [{ id, name, description, cover, stylePackId, aspectRatio, scriptMode,
 *                  cast: [{ name, voiceId, referenceAudioUrl, voiceDescriptionLabel }],
 *                  scenes: [{ name }], createdAt, updatedAt }] }
 *
 * 画布本体仍在 data/projects/<id>/project.json；注册表只存元数据。
 * 一集 = 一个 project；(seriesId, episodeNumber) 在非回收站项目中唯一。
 */

export const REGISTRY_VERSION = 1;
export const PROJECT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;
export const DEFAULT_PROJECT_ID = 'default';
export const DEFAULT_PROJECT_NAME = '默认项目';
export const PROJECT_STATUSES = Object.freeze(['active', 'archived', 'trashed']);
export const MEMBER_ROLES = Object.freeze(['owner', 'editor', 'viewer']);
export const ASPECT_RATIOS = Object.freeze(['9:16', '16:9', '1:1', '4:3', '3:4', '21:9']);
export const SCRIPT_MODES = Object.freeze(['field', 'long']);
export const DEFAULT_ASPECT_RATIO = '9:16';
export const DEFAULT_SCRIPT_MODE = 'field';
export const MAX_EPISODE_NUMBER = 9999;

const LIMITS = Object.freeze({
  name: 120,
  description: 2000,
  cover: 4096,
  stylePackId: 80,
  castName: 80,
  voiceId: 200,
  referenceAudioUrl: 2048,
  voiceDescriptionLabel: 200,
  sceneName: 120,
  castCount: 50,
  sceneCount: 100,
});

export const PROJECT_CENTER_ERROR_CODES = Object.freeze({
  PROJECT_ID_INVALID: 'PROJECT_ID_INVALID',
  PROJECT_NOT_FOUND: 'PROJECT_NOT_FOUND',
  PROJECT_DEFAULT_PROTECTED: 'PROJECT_DEFAULT_PROTECTED',
  PROJECT_ALREADY_IN_SERIES: 'PROJECT_ALREADY_IN_SERIES',
  PROJECT_TRASHED: 'PROJECT_TRASHED',
  SERIES_ID_INVALID: 'SERIES_ID_INVALID',
  SERIES_NOT_FOUND: 'SERIES_NOT_FOUND',
  NAME_REQUIRED: 'NAME_REQUIRED',
  NAME_TOO_LONG: 'NAME_TOO_LONG',
  DESCRIPTION_INVALID: 'DESCRIPTION_INVALID',
  COVER_INVALID: 'COVER_INVALID',
  STYLE_PACK_ID_INVALID: 'STYLE_PACK_ID_INVALID',
  ASPECT_RATIO_INVALID: 'ASPECT_RATIO_INVALID',
  SCRIPT_MODE_INVALID: 'SCRIPT_MODE_INVALID',
  CAST_INVALID: 'CAST_INVALID',
  CAST_NAME_REQUIRED: 'CAST_NAME_REQUIRED',
  CAST_NAME_DUPLICATE: 'CAST_NAME_DUPLICATE',
  SCENES_INVALID: 'SCENES_INVALID',
  SCENE_NAME_REQUIRED: 'SCENE_NAME_REQUIRED',
  EPISODE_NUMBER_INVALID: 'EPISODE_NUMBER_INVALID',
  EPISODE_NUMBER_CONFLICT: 'EPISODE_NUMBER_CONFLICT',
  PATCH_EMPTY: 'PATCH_EMPTY',
});

const C = PROJECT_CENTER_ERROR_CODES;

/* ---------------------------------------------------------------- helpers */

function isObj(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function str(v) {
  return typeof v === 'string' ? v.trim() : '';
}

function strOrNull(v) {
  const s = str(v);
  return s || null;
}

function isoOrNull(v) {
  const s = str(v);
  if (!s) return null;
  return Number.isNaN(Date.parse(s)) ? null : s;
}

function posIntOrNull(v) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= MAX_EPISODE_NUMBER ? n : null;
}

function has(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

export function isValidProjectId(id) {
  return typeof id === 'string' && PROJECT_ID_PATTERN.test(id)
    && id !== '__proto__' && id !== 'constructor' && id !== 'prototype';
}

function fnv32(text) {
  let h = 0x811c9dc5;
  const s = String(text);
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * 节点 id 安全 slug：ASCII 小写 + 数字 + _-；非 ASCII 名称（如中文）
 * 回退为稳定哈希，保证同名角色在不同集得到同一节点 id。
 */
export function safeSlug(raw, fallback = 'item') {
  const source = str(String(raw ?? ''));
  const ascii = source.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '');
  const hasNonAscii = /[^\x00-\x7f]/.test(source);
  let out;
  if (ascii && !hasNonAscii) out = ascii;
  else if (source) out = ascii ? `${ascii}-${fnv32(source)}` : `u${fnv32(source)}`;
  else out = fallback;
  return out.slice(0, 60);
}

function uniqueSlug(base, used) {
  let candidate = base;
  let n = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${n}`;
    n += 1;
  }
  used.add(candidate);
  return candidate;
}

function checkCover(v) {
  const s = str(v);
  if (!s) return { ok: true, value: '' };
  if (s.length > LIMITS.cover) return { ok: false };
  if (/[\0\r\n]/.test(s)) return { ok: false };
  if (/^\s*(javascript|vbscript|file):/i.test(s)) return { ok: false };
  if (/^data:/i.test(s) && !/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(s)) return { ok: false };
  return { ok: true, value: s };
}

/* -------------------------------------------------------- normalization */

function normalizeCastEntry(raw) {
  if (typeof raw === 'string') {
    const name = str(raw).slice(0, LIMITS.castName);
    return name ? { name, voiceId: '', referenceAudioUrl: '', voiceDescriptionLabel: '' } : null;
  }
  if (!isObj(raw)) return null;
  const name = str(raw.name || raw.characterName || raw.title).slice(0, LIMITS.castName);
  if (!name) return null;
  return {
    name,
    voiceId: str(raw.voiceId || raw.ttsVoiceId).slice(0, LIMITS.voiceId),
    referenceAudioUrl: str(raw.referenceAudioUrl || raw.voice_audio_url || raw.voiceAudioUrl).slice(0, LIMITS.referenceAudioUrl),
    voiceDescriptionLabel: str(raw.voiceDescriptionLabel).slice(0, LIMITS.voiceDescriptionLabel),
  };
}

function normalizeSceneEntry(raw) {
  const name = str(typeof raw === 'string' ? raw : (isObj(raw) ? raw.name || raw.title : '')).slice(0, LIMITS.sceneName);
  return name ? { name } : null;
}

function dedupeByName(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || seen.has(item.name)) continue;
    seen.add(item.name);
    out.push(item);
  }
  return out;
}

export function normalizeCast(raw) {
  return dedupeByName((Array.isArray(raw) ? raw : []).map(normalizeCastEntry)).slice(0, LIMITS.castCount);
}

export function normalizeScenes(raw) {
  return dedupeByName((Array.isArray(raw) ? raw : []).map(normalizeSceneEntry)).slice(0, LIMITS.sceneCount);
}

export function normalizeMembers(raw) {
  const out = []; const seen = new Set();
  for (const item of Array.isArray(raw) ? raw : []) {
    const name = str(typeof item === 'string' ? item : (isObj(item) ? item.name : '')).slice(0, 80);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const role = isObj(item) && MEMBER_ROLES.includes(item.role) ? item.role : 'viewer';
    out.push({ name, role });
    if (out.length >= 50) break;
  }
  return out;
}

function normalizeProjectEntry(raw) {
  if (!isObj(raw) || !isValidProjectId(raw.id)) return null;
  const seriesId = isValidProjectId(raw.seriesId) ? raw.seriesId : null;
  const cover = checkCover(raw.cover);
  return {
    id: raw.id,
    name: str(raw.name).slice(0, LIMITS.name) || (raw.id === DEFAULT_PROJECT_ID ? DEFAULT_PROJECT_NAME : raw.id),
    description: str(raw.description).slice(0, LIMITS.description),
    cover: cover.ok ? cover.value : '',
    seriesId,
    episodeNumber: seriesId ? posIntOrNull(raw.episodeNumber) : null,
    status: PROJECT_STATUSES.includes(raw.status) ? raw.status : 'active',
    favorite: raw.favorite === true,
    archivedAt: raw.status === 'archived' ? isoOrNull(raw.archivedAt) : null,
    metaRevision: Number.isInteger(raw.metaRevision) && raw.metaRevision >= 1 ? raw.metaRevision : 1,
    members: normalizeMembers(raw.members),
    createdAt: isoOrNull(raw.createdAt),
    updatedAt: isoOrNull(raw.updatedAt),
    lastOpenedAt: isoOrNull(raw.lastOpenedAt),
  };
}

function normalizeSeriesEntry(raw) {
  if (!isObj(raw) || !isValidProjectId(raw.id)) return null;
  const cover = checkCover(raw.cover);
  return {
    id: raw.id,
    name: str(raw.name).slice(0, LIMITS.name) || raw.id,
    description: str(raw.description).slice(0, LIMITS.description),
    cover: cover.ok ? cover.value : '',
    stylePackId: strOrNull(raw.stylePackId) ? str(raw.stylePackId).slice(0, LIMITS.stylePackId) : null,
    aspectRatio: ASPECT_RATIOS.includes(str(raw.aspectRatio)) ? str(raw.aspectRatio) : DEFAULT_ASPECT_RATIO,
    scriptMode: SCRIPT_MODES.includes(str(raw.scriptMode)) ? str(raw.scriptMode) : DEFAULT_SCRIPT_MODE,
    cast: normalizeCast(raw.cast),
    scenes: normalizeScenes(raw.scenes),
    createdAt: isoOrNull(raw.createdAt),
    updatedAt: isoOrNull(raw.updatedAt),
  };
}

/**
 * 容错规整：丢弃无效/重复 id 条目；指向不存在系列的项目解除挂载；
 * 同系列重复集号（仅活跃项目）后者解除挂载，保证唯一性不变量。
 */
export function normalizeRegistry(raw) {
  const src = isObj(raw) ? raw : {};
  const series = [];
  const seriesIds = new Set();
  for (const item of Array.isArray(src.series) ? src.series : []) {
    const s = normalizeSeriesEntry(item);
    if (!s || seriesIds.has(s.id)) continue;
    seriesIds.add(s.id);
    series.push(s);
  }
  const projects = [];
  const projectIds = new Set();
  const episodeKeys = new Set();
  for (const item of Array.isArray(src.projects) ? src.projects : []) {
    const p = normalizeProjectEntry(item);
    if (!p || projectIds.has(p.id)) continue;
    if (p.seriesId && !seriesIds.has(p.seriesId)) {
      p.seriesId = null;
      p.episodeNumber = null;
    }
    if (p.seriesId && p.episodeNumber === null) p.seriesId = null;
    if (p.seriesId && p.status === 'active') {
      const key = `${p.seriesId}#${p.episodeNumber}`;
      if (episodeKeys.has(key)) {
        p.seriesId = null;
        p.episodeNumber = null;
      } else {
        episodeKeys.add(key);
      }
    }
    projectIds.add(p.id);
    projects.push(p);
  }
  return { version: REGISTRY_VERSION, projects, series };
}

/* ------------------------------------------------------------ validation */

function validateCommonMeta(input, errors, value, partial) {
  if (!partial || has(input, 'name')) {
    const name = str(input.name);
    if (!name) errors.push({ code: C.NAME_REQUIRED, message: '名称不能为空' });
    else if (name.length > LIMITS.name) errors.push({ code: C.NAME_TOO_LONG, message: `名称不能超过 ${LIMITS.name} 字` });
    else value.name = name;
  }
  if (!partial || has(input, 'description')) {
    const d = input.description;
    if (d !== undefined && d !== null && typeof d !== 'string') {
      errors.push({ code: C.DESCRIPTION_INVALID, message: '描述必须是字符串' });
    } else if (str(d).length > LIMITS.description) {
      errors.push({ code: C.DESCRIPTION_INVALID, message: `描述不能超过 ${LIMITS.description} 字` });
    } else {
      value.description = str(d);
    }
  }
  if (!partial || has(input, 'cover')) {
    const c = input.cover;
    const check = c === undefined || c === null || typeof c === 'string' ? checkCover(c) : { ok: false };
    if (!check.ok) errors.push({ code: C.COVER_INVALID, message: '封面地址无效（仅支持 http(s)/相对路径/图片 data URI）' });
    else value.cover = check.value;
  }
}

/**
 * 项目元数据校验。opts.partial=true 时仅校验出现的字段（PATCH 用）。
 */
export function validateProjectMeta(input, opts = {}) {
  const partial = Boolean(opts.partial);
  const src = isObj(input) ? input : {};
  const errors = [];
  const value = {};
  validateCommonMeta(src, errors, value, partial);
  if (has(src, 'favorite')) {
    if (typeof src.favorite !== 'boolean') errors.push({ code: 'FAVORITE_INVALID', message: 'favorite 必须是布尔' });
    else value.favorite = src.favorite;
  }
  if (has(src, 'members')) {
    if (!Array.isArray(src.members)) errors.push({ code: 'MEMBERS_INVALID', message: 'members 必须是数组' });
    else if (src.members.some((m) => !isObj(m) || !str(m.name) || (m.role !== undefined && !MEMBER_ROLES.includes(m.role)))) {
      errors.push({ code: 'MEMBER_INVALID', message: '成员需 name 且 role 为 owner/editor/viewer' });
    } else value.members = normalizeMembers(src.members);
  }
  if (partial && errors.length === 0 && Object.keys(value).length === 0) {
    errors.push({ code: C.PATCH_EMPTY, message: '没有可更新的字段（name/description/cover/favorite/members）' });
  }
  return { ok: errors.length === 0, errors, value };
}

function validateCastInput(raw, errors) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    errors.push({ code: C.CAST_INVALID, message: 'cast 必须是数组' });
    return [];
  }
  if (raw.length > LIMITS.castCount) {
    errors.push({ code: C.CAST_INVALID, message: `cast 不能超过 ${LIMITS.castCount} 人` });
    return [];
  }
  const out = [];
  const seen = new Set();
  raw.forEach((item, i) => {
    const entry = normalizeCastEntry(item);
    if (!entry) {
      errors.push({ code: C.CAST_NAME_REQUIRED, message: `cast[${i}] 缺少角色名` });
      return;
    }
    if (seen.has(entry.name)) {
      errors.push({ code: C.CAST_NAME_DUPLICATE, message: `cast 角色名重复：${entry.name}` });
      return;
    }
    seen.add(entry.name);
    out.push(entry);
  });
  return out;
}

function validateScenesInput(raw, errors) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    errors.push({ code: C.SCENES_INVALID, message: 'scenes 必须是数组' });
    return [];
  }
  if (raw.length > LIMITS.sceneCount) {
    errors.push({ code: C.SCENES_INVALID, message: `scenes 不能超过 ${LIMITS.sceneCount} 个` });
    return [];
  }
  const out = [];
  const seen = new Set();
  raw.forEach((item, i) => {
    const entry = normalizeSceneEntry(item);
    if (!entry) {
      errors.push({ code: C.SCENE_NAME_REQUIRED, message: `scenes[${i}] 缺少场景名` });
      return;
    }
    if (seen.has(entry.name)) return;
    seen.add(entry.name);
    out.push(entry);
  });
  return out;
}

/**
 * 系列元数据校验。opts.partial=true 时仅校验出现的字段（PATCH 用）。
 */
export function validateSeriesMeta(input, opts = {}) {
  const partial = Boolean(opts.partial);
  const src = isObj(input) ? input : {};
  const errors = [];
  const value = {};
  validateCommonMeta(src, errors, value, partial);
  if (!partial || has(src, 'stylePackId')) {
    const raw = src.stylePackId;
    const s = str(raw);
    if (raw !== undefined && raw !== null && typeof raw !== 'string') {
      errors.push({ code: C.STYLE_PACK_ID_INVALID, message: '画风 id 必须是字符串' });
    } else if (s && (s.length > LIMITS.stylePackId || !/^[a-zA-Z0-9_.:-]+$/.test(s))) {
      errors.push({ code: C.STYLE_PACK_ID_INVALID, message: `画风 id 无效：${s.slice(0, 40)}` });
    } else {
      value.stylePackId = s || null;
    }
  }
  if (!partial || has(src, 'aspectRatio')) {
    const s = str(src.aspectRatio);
    if (s && !ASPECT_RATIOS.includes(s)) {
      errors.push({ code: C.ASPECT_RATIO_INVALID, message: `画幅不支持：${s}（可选 ${ASPECT_RATIOS.join(' / ')}）` });
    } else {
      value.aspectRatio = s || DEFAULT_ASPECT_RATIO;
    }
  }
  if (!partial || has(src, 'scriptMode')) {
    const s = str(src.scriptMode);
    if (s && !SCRIPT_MODES.includes(s)) {
      errors.push({ code: C.SCRIPT_MODE_INVALID, message: `剧本模式不支持：${s}（可选 ${SCRIPT_MODES.join(' / ')}）` });
    } else {
      value.scriptMode = s || DEFAULT_SCRIPT_MODE;
    }
  }
  if (!partial || has(src, 'cast')) value.cast = validateCastInput(src.cast, errors);
  if (!partial || has(src, 'scenes')) value.scenes = validateScenesInput(src.scenes, errors);
  if (partial && errors.length === 0 && Object.keys(value).length === 0) {
    errors.push({ code: C.PATCH_EMPTY, message: '没有可更新的系列字段' });
  }
  return { ok: errors.length === 0, errors, value };
}

/* --------------------------------------------------------------- episodes */

function activeEpisodes(registry, seriesId) {
  const projects = isObj(registry) && Array.isArray(registry.projects) ? registry.projects : [];
  return projects.filter((p) => p && p.seriesId === seriesId && p.status !== 'trashed');
}

export function nextEpisodeNumber(registry, seriesId) {
  let max = 0;
  for (const p of activeEpisodes(registry, seriesId)) {
    const n = Number(p.episodeNumber);
    if (Number.isInteger(n) && n > max) max = n;
  }
  return max + 1;
}

export function episodeConflict(registry, seriesId, episodeNumber, excludeId) {
  const n = Number(episodeNumber);
  return activeEpisodes(registry, seriesId)
    .some((p) => p.id !== excludeId && Number(p.episodeNumber) === n);
}

export function parseEpisodeNumber(raw) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: null };
  const n = posIntOrNull(raw);
  if (n === null || String(Number(raw)) !== String(raw).trim()) {
    return {
      ok: false,
      error: { code: C.EPISODE_NUMBER_INVALID, message: `集号必须是 1-${MAX_EPISODE_NUMBER} 的整数` },
    };
  }
  return { ok: true, value: n };
}

const CARD_SPACING_X = 280;
const CAST_ROW_Y = 0;
const SCENE_ROW_Y = 360;
export const TEMPLATE_ROW_OFFSET_Y = 720;

/**
 * 系列新集画布种子：每个 cast 一个 character_card，每个 scene 一个 scene_card，
 * 带系列画风/画幅/剧本模式与声线，节点 id 安全化并去重。
 * episode: { id, episodeNumber, title? }
 */
export function buildEpisodeSeed(series, episode) {
  const s = normalizeSeriesEntry(isObj(series)
    ? { ...series, id: isValidProjectId(series.id) ? series.id : 'series' }
    : { id: 'series' })
    || { cast: [], scenes: [], stylePackId: null, aspectRatio: DEFAULT_ASPECT_RATIO, scriptMode: DEFAULT_SCRIPT_MODE };
  const ep = isObj(episode) ? episode : {};
  const used = new Set();
  const nodes = [];
  s.cast.forEach((member, i) => {
    const id = uniqueSlug(`cast-${safeSlug(member.name, `member-${i + 1}`)}`, used);
    nodes.push({
      id,
      type: 'character_card',
      position: { x: i * CARD_SPACING_X, y: CAST_ROW_Y },
      data: {
        name: member.name,
        voiceId: member.voiceId,
        referenceAudioUrl: member.referenceAudioUrl,
        voiceDescriptionLabel: member.voiceDescriptionLabel,
        fromSeries: true,
      },
    });
  });
  s.scenes.forEach((scene, i) => {
    const id = uniqueSlug(`scene-${safeSlug(scene.name, `scene-${i + 1}`)}`, used);
    nodes.push({
      id,
      type: 'scene_card',
      position: { x: i * CARD_SPACING_X, y: SCENE_ROW_Y },
      data: { name: scene.name, fromSeries: true },
    });
  });
  return {
    version: '2.0.0',
    id: str(ep.id),
    nodes,
    edges: [],
    timelineOrder: [],
    seriesId: isObj(series) && isValidProjectId(series.id) ? series.id : null,
    episodeNumber: posIntOrNull(ep.episodeNumber),
    stylePackId: s.stylePackId,
    aspectRatio: s.aspectRatio,
    scriptMode: s.scriptMode,
    seriesCast: s.cast.map((m) => ({ ...m })),
    seriesScenes: s.scenes.map((sc) => ({ ...sc })),
  };
}

/**
 * 把模板实例化出的 nodes/edges 合并进种子画布（返回新对象，不改入参）。
 * 节点 id 与种子冲突时加 tpl- 前缀（必要时继续加），连线端点同步重映射；
 * 模板节点整体下移，避免与 cast/scene 卡片行重叠。
 */
export function mergeTemplateIntoSeed(seed, instance, opts = {}) {
  const base = isObj(seed) ? seed : {};
  const inst = isObj(instance) ? instance : {};
  const offsetY = Number.isFinite(Number(opts.offsetY)) ? Number(opts.offsetY) : TEMPLATE_ROW_OFFSET_Y;
  const baseNodes = Array.isArray(base.nodes) ? base.nodes.map((n) => JSON.parse(JSON.stringify(n))) : [];
  const baseEdges = Array.isArray(base.edges) ? base.edges.map((e) => JSON.parse(JSON.stringify(e))) : [];
  const usedNodeIds = new Set(baseNodes.map((n) => n.id));
  const usedEdgeIds = new Set(baseEdges.map((e) => e.id));
  const idMap = new Map();
  const added = [];
  for (const raw of Array.isArray(inst.nodes) ? inst.nodes : []) {
    if (!isObj(raw) || !str(raw.id)) continue;
    let id = str(raw.id);
    while (usedNodeIds.has(id)) id = `tpl-${id}`;
    usedNodeIds.add(id);
    idMap.set(str(raw.id), id);
    const node = JSON.parse(JSON.stringify(raw));
    node.id = id;
    const pos = isObj(raw.position) ? raw.position : {};
    node.position = { x: Number(pos.x) || 0, y: (Number(pos.y) || 0) + offsetY };
    added.push(node);
  }
  const addedEdges = [];
  for (const raw of Array.isArray(inst.edges) ? inst.edges : []) {
    if (!isObj(raw)) continue;
    const source = idMap.get(str(raw.source));
    const target = idMap.get(str(raw.target));
    if (!source || !target) continue;
    let id = str(raw.id) || `e-${source}-${target}`;
    while (usedEdgeIds.has(id)) id = `tpl-${id}`;
    usedEdgeIds.add(id);
    addedEdges.push({ ...JSON.parse(JSON.stringify(raw)), id, source, target });
  }
  return { ...base, nodes: [...baseNodes, ...added], edges: [...baseEdges, ...addedEdges] };
}

function isCharacterCard(node) {
  if (!isObj(node)) return false;
  const kind = str(node.type || node.kind || (isObj(node.data) ? node.data.kind : '')).toLowerCase();
  return kind === 'character_card' || kind === 'character' || kind === 'cast' || kind.includes('character');
}

function isSceneCard(node) {
  if (!isObj(node)) return false;
  const kind = str(node.type || node.kind || (isObj(node.data) ? node.data.kind : '')).toLowerCase();
  return kind === 'scene_card' || kind === 'scene' || kind === 'location';
}

/**
 * 从现有画布提取系列 cast（character_card 节点 name/voiceId/referenceAudioUrl）与场景。
 */
export function extractCastFromCanvas(canvas) {
  const nodes = isObj(canvas) && Array.isArray(canvas.nodes) ? canvas.nodes : [];
  const cast = [];
  const scenes = [];
  for (const node of nodes) {
    const data = isObj(node.data) ? node.data : {};
    if (isCharacterCard(node)) {
      const entry = normalizeCastEntry({
        name: data.name || data.characterName || data.title || data.label,
        voiceId: data.voiceId || data.ttsVoiceId,
        referenceAudioUrl: data.referenceAudioUrl || data.voice_audio_url || data.voiceAudioUrl,
        voiceDescriptionLabel: data.voiceDescriptionLabel,
      });
      if (entry) cast.push(entry);
    } else if (isSceneCard(node)) {
      const entry = normalizeSceneEntry({ name: data.name || data.title || data.label });
      if (entry) scenes.push(entry);
    }
  }
  return {
    cast: dedupeByName(cast).slice(0, LIMITS.castCount),
    scenes: dedupeByName(scenes).slice(0, LIMITS.sceneCount),
  };
}

/**
 * 把系列 cast 映射到模板 cast 槽位：先按 slotId/角色名精确匹配，
 * 剩余槽位按 cast 顺序依次填充。返回 instantiate 用的 bindings.cast。
 */
export function mapSeriesCastToSlots(castSlots, seriesCast) {
  const slots = Array.isArray(castSlots) ? castSlots : [];
  const cast = normalizeCast(seriesCast);
  const used = new Set();
  const assigned = new Map();
  const toBinding = (m) => ({
    characterId: safeSlug(m.name, 'cast'),
    name: m.name,
    voiceId: m.voiceId,
    referenceAudioUrl: m.referenceAudioUrl,
    ...(m.voiceDescriptionLabel ? { voiceDescriptionLabel: m.voiceDescriptionLabel } : {}),
  });
  for (const slot of slots) {
    if (!isObj(slot) || !str(slot.slotId)) continue;
    const idx = cast.findIndex((m, i) => !used.has(i)
      && (m.name === str(slot.role) || safeSlug(m.name, '') === str(slot.slotId) || m.name === str(slot.slotId)));
    if (idx >= 0) {
      used.add(idx);
      assigned.set(slot.slotId, cast[idx]);
    }
  }
  for (const slot of slots) {
    if (!isObj(slot) || !str(slot.slotId) || assigned.has(slot.slotId)) continue;
    const idx = cast.findIndex((_, i) => !used.has(i));
    if (idx < 0) break;
    used.add(idx);
    assigned.set(slot.slotId, cast[idx]);
  }
  const out = {};
  for (const [slotId, member] of assigned) out[slotId] = toBinding(member);
  return out;
}

/* ---------------------------------------------------------------- summary */

/**
 * 列表视图：项目附 nodeCount/canvasUpdatedAt/seriesName，
 * 系列附 episodeCount（仅活跃集）+ 按集号排序的 episodes。
 * canvasStatsById: { [projectId]: { nodeCount, updatedAt } }
 */
export function summarizeProjects(registry, canvasStatsById = {}, opts = {}) {
  const reg = normalizeRegistry(registry);
  const stats = isObj(canvasStatsById) ? canvasStatsById : {};
  const includeTrashed = Boolean(opts.includeTrashed);
  const seriesById = new Map(reg.series.map((s) => [s.id, s]));
  const includeArchived = Boolean(opts.includeArchived);
  const visible = reg.projects.filter((p) => (includeTrashed || p.status !== 'trashed') && (includeArchived || p.status !== 'archived'));
  const projects = visible.map((p) => {
    const st = isObj(stats[p.id]) ? stats[p.id] : {};
    const nodeCount = Number.isInteger(st.nodeCount) ? st.nodeCount : 0;
    const canvasUpdatedAt = isoOrNull(st.updatedAt);
    const series = p.seriesId ? seriesById.get(p.seriesId) : null;
    return {
      ...p,
      seriesName: series ? series.name : null,
      nodeCount,
      canvasUpdatedAt,
      updatedAt: p.updatedAt || canvasUpdatedAt,
    };
  });
  projects.sort((a, b) => (Number(b.favorite) - Number(a.favorite)) || String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  const series = reg.series.map((s) => {
    const eps = reg.projects
      .filter((p) => p.seriesId === s.id && (includeTrashed || p.status !== 'trashed'))
      .sort((a, b) => (a.episodeNumber || 0) - (b.episodeNumber || 0));
    return {
      ...s,
      episodeCount: eps.filter((p) => p.status !== 'trashed').length,
      episodes: eps.map((p) => ({ id: p.id, episodeNumber: p.episodeNumber, name: p.name, status: p.status })),
    };
  });
  return { projects, series };
}

/* ------------------------------------------- picker + cross-project search */

/** 空间/画布项目选择器轻量清单：收藏置顶、最近打开优先，回收站不入选。 */
export function pickerProjects(registry, opts = {}) {
  const reg = normalizeRegistry(registry);
  const includeArchived = Boolean(opts.includeArchived);
  const seriesById = new Map(reg.series.map((x) => [x.id, x]));
  return reg.projects
    .filter((p) => p.status !== 'trashed' && (includeArchived || p.status !== 'archived'))
    .map((p) => ({
      id: p.id, name: p.name, cover: p.cover, favorite: p.favorite,
      archived: p.status === 'archived', seriesId: p.seriesId,
      seriesName: p.seriesId ? (seriesById.get(p.seriesId)?.name || null) : null,
      episodeNumber: p.episodeNumber, metaRevision: p.metaRevision,
      updatedAt: p.updatedAt, lastOpenedAt: p.lastOpenedAt,
    }))
    .sort((a, b) => (Number(b.favorite) - Number(a.favorite))
      || String(b.lastOpenedAt || b.updatedAt || '').localeCompare(String(a.lastOpenedAt || a.updatedAt || '')));
}

function nodeSearchText(node) {
  const d = isObj(node?.data) ? node.data : {};
  const parts = [node?.id, node?.type, d.title, d.name, d.label, d.text, d.prompt, d.description, d.characterName, d.sceneName];
  return parts.filter((x) => typeof x === 'string' && x).join(' ');
}

/** 跨项目搜索：项目/系列名 + 各画布节点文本。canvasesById: {projectId: canvas}。 */
export function searchProjects(registry, canvasesById = {}, query = '', opts = {}) {
  const q = str(query).toLowerCase();
  if (!q) return { ok: false, error: 'SEARCH_QUERY_REQUIRED', hits: [] };
  const limit = Math.min(200, Math.max(1, Number(opts.limit) || 50));
  const reg = normalizeRegistry(registry);
  const seriesById = new Map(reg.series.map((x) => [x.id, x]));
  const hits = [];
  for (const p of reg.projects) {
    if (p.status === 'trashed' && !opts.includeTrashed) continue;
    const base = { projectId: p.id, projectName: p.name, seriesName: p.seriesId ? (seriesById.get(p.seriesId)?.name || null) : null, episodeNumber: p.episodeNumber, archived: p.status === 'archived', favorite: p.favorite };
    if (`${p.name} ${p.description} ${base.seriesName || ''}`.toLowerCase().includes(q)) {
      hits.push({ ...base, kind: 'project', title: p.name, snippet: p.description.slice(0, 120) });
    }
    const canvas = isObj(canvasesById[p.id]) ? canvasesById[p.id] : null;
    for (const node of Array.isArray(canvas?.nodes) ? canvas.nodes : []) {
      const text = nodeSearchText(node);
      if (text.toLowerCase().includes(q)) {
        const d = isObj(node.data) ? node.data : {};
        hits.push({ ...base, kind: 'node', nodeId: String(node.id), nodeType: node.type || '', title: str(d.title || d.name || d.label) || String(node.id), snippet: text.slice(0, 160) });
      }
      if (hits.length >= limit) return { ok: true, query: q, hits };
    }
    if (hits.length >= limit) break;
  }
  return { ok: true, query: q, hits: hits.slice(0, limit) };
}

/* ---- Member authorization (minimal usable) ----
   Roles: owner (all), editor (write, not admin), viewer (read only).
   Local single-user default: no actor named, or project has no members,
   resolves to owner so the local user never locks themselves out.
   A named actor who is not a member of a membered project gets no write. */
export const PROJECT_ACTIONS = Object.freeze(['read', 'write', 'admin']);
export function resolveProjectRole(project, actor) {
  const name = str(actor).slice(0, 80);
  const members = normalizeMembers(project && project.members);
  if (!name || members.length === 0) return 'owner';
  const hit = members.find((m) => m.name === name);
  return hit ? hit.role : 'none';
}
export function authorizeProjectWrite(project, actor, action = 'write') {
  const role = resolveProjectRole(project, actor);
  const allowed = action === 'read' ? role !== 'none'
    : action === 'admin' ? role === 'owner'
      : role === 'owner' || role === 'editor';
  return {
    ok: allowed,
    role,
    action,
    ...(allowed ? {} : {
      status: 403,
      code: 'MEMBER_FORBIDDEN',
      error: 'MEMBER_FORBIDDEN',
      message: `成员「${str(actor) || '未命名'}」角色 ${role} 无权执行 ${action}`,
    }),
  };
}
