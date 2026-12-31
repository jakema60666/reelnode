/**
 * ReelNode - projectCenter.mjs
 * 多项目注册表 fs 层：data/project-registry.json（原子写）+
 * data/projects/<id>/project.json（画布本体，沿用现有 store 布局）。
 *
 * 所有导出函数同步执行，第一参数为 dataDir；失败统一返回
 * { ok:false, status, code, message }，成功返回 { ok:true, ... }。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertSafeSegment, readJsonStrictSync, writeJsonAtomicSync } from './securityR2.mjs';
import { getCanvasTemplate, instantiateStoredTemplate } from './canvasTemplates.mjs';
import {
  DEFAULT_PROJECT_ID, DEFAULT_PROJECT_NAME, PROJECT_CENTER_ERROR_CODES as C,
  normalizeRegistry, validateProjectMeta, validateSeriesMeta, isValidProjectId,
  nextEpisodeNumber, episodeConflict, parseEpisodeNumber, buildEpisodeSeed,
  mergeTemplateIntoSeed, extractCastFromCanvas, mapSeriesCastToSlots, summarizeProjects,
  pickerProjects, searchProjects, authorizeProjectWrite,
} from '../src/core/projectCenter.js';

export const REGISTRY_FILENAME = 'project-registry.json';

/* ---------------------------------------------------------------- helpers */

function fail(status, code, message, extra = {}) {
  return { ok: false, status, code, error: code, message, ...extra };
}

function failFromValidation(check) {
  const first = check.errors[0] || { code: 'VALIDATION_FAILED', message: '参数无效' };
  return fail(422, first.code, check.errors.map((e) => e.message).join('；'), { errors: check.errors });
}

function nowIso() {
  return new Date().toISOString();
}

function checkId(id, code = C.PROJECT_ID_INVALID) {
  const raw = typeof id === 'string' ? id : '';
  const seg = assertSafeSegment(raw);
  if (!seg.ok || seg.value !== raw || !isValidProjectId(raw)) {
    return fail(400, code, `无效 ID：${raw.slice(0, 80)}`);
  }
  return null;
}

function genId(prefix) {
  return `${prefix}-${Date.now().toString(36)}${crypto.randomBytes(4).toString('hex')}`;
}

function registryPath(dataDir) {
  return path.join(dataDir, REGISTRY_FILENAME);
}

function projectsDir(dataDir) {
  return path.join(dataDir, 'projects');
}

function projectDir(dataDir, id) {
  return path.join(projectsDir(dataDir), id);
}

function projectFile(dataDir, id) {
  return path.join(projectDir(dataDir, id), 'project.json');
}

function saveRegistry(dataDir, registry) {
  fs.mkdirSync(dataDir, { recursive: true });
  writeJsonAtomicSync(registryPath(dataDir), normalizeRegistry(registry));
}

function emptyCanvas(id) {
  return { version: '2.0.0', id, nodes: [], edges: [], timelineOrder: [] };
}

/** 严格读画布（变更类操作用）：缺失返回空画布，损坏抛 CORRUPT_JSON。 */
function readCanvasStrict(dataDir, id) {
  const file = projectFile(dataDir, id);
  if (!fs.existsSync(file)) return emptyCanvas(id);
  return readJsonStrictSync(file);
}

/** 宽松读画布统计（列表用）：损坏不备份不抛，nodeCount=0 并标记。 */
function readCanvasStats(dataDir, id) {
  const file = projectFile(dataDir, id);
  try {
    if (!fs.existsSync(file)) return { nodeCount: 0, updatedAt: null, missing: true };
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
    const nodeCount = Array.isArray(parsed && parsed.nodes) ? parsed.nodes.length : 0;
    const updatedAt = typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : fs.statSync(file).mtime.toISOString();
    return { nodeCount, updatedAt };
  } catch {
    return { nodeCount: 0, updatedAt: null, corrupt: true };
  }
}

function writeCanvas(dataDir, id, canvas) {
  writeJsonAtomicSync(projectFile(dataDir, id), { ...canvas, id, updatedAt: nowIso() });
}

function removeProjectDirQuietly(dataDir, id) {
  try {
    const dir = projectDir(dataDir, id);
    const root = path.resolve(projectsDir(dataDir));
    if (path.dirname(path.resolve(dir)) === root) fs.rmSync(dir, { recursive: true, force: true });
  } catch { /* best effort rollback */ }
}

function newProjectEntry(id, meta = {}) {
  const ts = nowIso();
  return {
    id,
    name: meta.name || id,
    description: meta.description || '',
    cover: meta.cover || '',
    seriesId: meta.seriesId || null,
    episodeNumber: meta.episodeNumber || null,
    status: 'active',
    favorite: meta.favorite === true,
    archivedAt: null,
    metaRevision: 1,
    members: Array.isArray(meta.members) ? meta.members : [],
    createdAt: ts,
    updatedAt: ts,
    lastOpenedAt: null,
  };
}

function uniqueProjectId(dataDir, registry, prefix) {
  for (let i = 0; i < 20; i += 1) {
    const id = genId(prefix);
    const taken = registry.projects.some((p) => p.id === id) || registry.series.some((s) => s.id === id);
    if (!taken && !fs.existsSync(projectDir(dataDir, id))) return id;
  }
  throw new Error('无法生成唯一项目 ID');
}

/**
 * 写新项目（画布 + 注册表）。注册表写失败时回滚画布目录，不留半成品。
 */
function commitNewProject(dataDir, registry, entry, canvas) {
  writeCanvas(dataDir, entry.id, canvas);
  try {
    registry.projects.push(entry);
    saveRegistry(dataDir, registry);
  } catch (err) {
    removeProjectDirQuietly(dataDir, entry.id);
    throw err;
  }
}

function findProject(registry, id) {
  return registry.projects.find((p) => p.id === id) || null;
}

function guardMember(registry, id, actor, action = 'write') {
  const project = findProject(registry, id);
  if (!project) return fail(404, C.PROJECT_NOT_FOUND, `项目不存在：${id}`);
  const auth = authorizeProjectWrite(project, actor, action);
  return auth.ok ? null : fail(403, auth.code, auth.message, { role: auth.role, action });
}

function findSeries(registry, id) {
  return registry.series.find((s) => s.id === id) || null;
}

/* --------------------------------------------------------------- registry */

/**
 * 读注册表并自动登记存量：扫描 data/projects/<id>/project.json，
 * 未登记的补登；default 即便尚无画布也登记为首个项目。变更时原子写回。
 */
export function loadRegistry(dataDir) {
  const file = registryPath(dataDir);
  const exists = fs.existsSync(file);
  const registry = normalizeRegistry(exists ? readJsonStrictSync(file) : null);
  let changed = !exists;
  const known = new Set(registry.projects.map((p) => p.id));
  const seriesIds = new Set(registry.series.map((s) => s.id));
  const register = (id, mtime) => {
    const ts = mtime || nowIso();
    registry.projects.push({
      id,
      name: id === DEFAULT_PROJECT_ID ? DEFAULT_PROJECT_NAME : id,
      description: '',
      cover: '',
      seriesId: null,
      episodeNumber: null,
      status: 'active',
      createdAt: ts,
      updatedAt: ts,
      lastOpenedAt: null,
    });
    known.add(id);
    changed = true;
  };

  if (!known.has(DEFAULT_PROJECT_ID)) {
    let mtime = null;
    try { mtime = fs.statSync(projectFile(dataDir, DEFAULT_PROJECT_ID)).mtime.toISOString(); } catch { /* absent */ }
    // default 放在最前：它是首个项目
    register(DEFAULT_PROJECT_ID, mtime);
    registry.projects.unshift(registry.projects.pop());
  }

  const dir = projectsDir(dataDir);
  if (fs.existsSync(dir)) {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    for (const id of entries) {
      if (known.has(id) || seriesIds.has(id) || !isValidProjectId(id)) continue;
      const file = projectFile(dataDir, id);
      if (!fs.existsSync(file)) continue;
      let mtime = null;
      try { mtime = fs.statSync(file).mtime.toISOString(); } catch { /* ignore */ }
      register(id, mtime);
    }
  }

  if (changed) saveRegistry(dataDir, registry);
  return registry;
}

export function listProjectCenter(dataDir, opts = {}) {
  const registry = loadRegistry(dataDir);
  const stats = {};
  for (const p of registry.projects) stats[p.id] = readCanvasStats(dataDir, p.id);
  const summary = summarizeProjects(registry, stats, { includeTrashed: Boolean(opts && opts.includeTrashed), includeArchived: Boolean(opts && opts.includeArchived) });
  const projects = summary.projects.map((p) => ({
    ...p,
    ...(stats[p.id]?.corrupt ? { canvasCorrupt: true } : {}),
  }));
  return { ok: true, projects, series: summary.series };
}

export function getProjectMeta(dataDir, id) {
  const bad = checkId(id);
  if (bad) return bad;
  const registry = loadRegistry(dataDir);
  const project = findProject(registry, id);
  if (!project) return fail(404, C.PROJECT_NOT_FOUND, `项目不存在：${id}`);
  return { ok: true, project };
}

/* --------------------------------------------------------------- projects */

export function createProject(dataDir, input = {}) {
  const check = validateProjectMeta(input || {});
  if (!check.ok) return failFromValidation(check);
  const registry = loadRegistry(dataDir);
  const id = uniqueProjectId(dataDir, registry, 'proj');
  const entry = newProjectEntry(id, check.value);
  commitNewProject(dataDir, registry, entry, emptyCanvas(id));
  return { ok: true, project: entry };
}

export function updateProjectMeta(dataDir, id, patch = {}, actor = '') {
  const bad = checkId(id);
  if (bad) return bad;
  const src = patch && typeof patch === 'object' ? patch : {};
  const picked = {};
  for (const key of ['name', 'description', 'cover', 'favorite', 'members']) {
    if (Object.prototype.hasOwnProperty.call(src, key)) picked[key] = src[key];
  }
  const check = validateProjectMeta(picked, { partial: true });
  if (!check.ok) return failFromValidation(check);
  const registry = loadRegistry(dataDir);
  const project = findProject(registry, id);
  if (!project) return fail(404, C.PROJECT_NOT_FOUND, `项目不存在：${id}`);
  const denied = guardMember(registry, id, actor, Object.prototype.hasOwnProperty.call(picked, 'members') ? 'admin' : 'write');
  if (denied) return denied;
  Object.assign(project, check.value, { updatedAt: nowIso(), metaRevision: (project.metaRevision || 1) + 1 });
  saveRegistry(dataDir, registry);
  return { ok: true, project };
}

export function renameProject(dataDir, id, nameOrPatch) {
  const patch = typeof nameOrPatch === 'string' ? { name: nameOrPatch } : { name: nameOrPatch?.name };
  return updateProjectMeta(dataDir, id, patch);
}

export function markProjectOpened(dataDir, id) {
  const bad = checkId(id);
  if (bad) return bad;
  const registry = loadRegistry(dataDir);
  const project = findProject(registry, id);
  if (!project) return fail(404, C.PROJECT_NOT_FOUND, `项目不存在：${id}`);
  project.lastOpenedAt = nowIso();
  saveRegistry(dataDir, registry);
  return { ok: true, project };
}

export function duplicateProject(dataDir, id, input = {}, actor = '') {
  const bad = checkId(id);
  if (bad) return bad;
  const registry = loadRegistry(dataDir);
  const source = findProject(registry, id);
  if (!source) return fail(404, C.PROJECT_NOT_FOUND, `项目不存在：${id}`);
  const deniedDup = guardMember(registry, id, actor, 'write');
  if (deniedDup) return deniedDup;
  const opts = input && typeof input === 'object' ? input : {};
  const check = validateProjectMeta({
    name: typeof opts.name === 'string' && opts.name.trim() ? opts.name : `${source.name} 副本`.slice(0, 120),
    description: opts.description !== undefined ? opts.description : source.description,
    cover: opts.cover !== undefined ? opts.cover : source.cover,
  });
  if (!check.ok) return failFromValidation(check);
  const canvas = JSON.parse(JSON.stringify(readCanvasStrict(dataDir, id)));
  delete canvas.mcpIdempotency;
  // 副本是独立项目：不继承集身份，避免 (seriesId, episodeNumber) 冲突
  delete canvas.seriesId;
  delete canvas.episodeNumber;
  const newId = uniqueProjectId(dataDir, registry, 'proj');
  const entry = newProjectEntry(newId, check.value);
  commitNewProject(dataDir, registry, entry, { ...canvas, id: newId, duplicatedFrom: id });
  return { ok: true, project: entry, sourceId: id };
}

export function trashProject(dataDir, id, actor = '') {
  const bad = checkId(id);
  if (bad) return bad;
  if (id === DEFAULT_PROJECT_ID) {
    return fail(422, C.PROJECT_DEFAULT_PROTECTED, '默认项目不可删除');
  }
  const registry = loadRegistry(dataDir);
  const project = findProject(registry, id);
  if (!project) return fail(404, C.PROJECT_NOT_FOUND, `项目不存在：${id}`);
  const deniedTrash = guardMember(registry, id, actor, 'admin');
  if (deniedTrash) return deniedTrash;
  if (project.status !== 'trashed') {
    project.status = 'trashed';
    project.updatedAt = nowIso();
    project.metaRevision = (project.metaRevision || 1) + 1;
    saveRegistry(dataDir, registry);
  }
  return { ok: true, project };
}

export function restoreProject(dataDir, id, actor = '') {
  const bad = checkId(id);
  if (bad) return bad;
  const registry = loadRegistry(dataDir);
  const project = findProject(registry, id);
  if (!project) return fail(404, C.PROJECT_NOT_FOUND, `项目不存在：${id}`);
  const deniedRestore = guardMember(registry, id, actor, 'write');
  if (deniedRestore) return deniedRestore;
  if (project.status === 'trashed') {
    if (project.seriesId && episodeConflict(registry, project.seriesId, project.episodeNumber, project.id)) {
      return fail(409, C.EPISODE_NUMBER_CONFLICT,
        `恢复失败：系列中第 ${project.episodeNumber} 集已被其他项目占用，请先调整集号`);
    }
    project.status = 'active';
    project.archivedAt = null;
    project.updatedAt = nowIso();
    project.metaRevision = (project.metaRevision || 1) + 1;
    saveRegistry(dataDir, registry);
  }
  return { ok: true, project };
}

/* ----------------------------------------------------------------- series */

export function createSeries(dataDir, input = {}) {
  const check = validateSeriesMeta(input || {});
  if (!check.ok) return failFromValidation(check);
  const registry = loadRegistry(dataDir);
  const id = uniqueProjectId(dataDir, registry, 'series');
  const ts = nowIso();
  const series = { id, ...check.value, createdAt: ts, updatedAt: ts };
  registry.series.push(series);
  saveRegistry(dataDir, registry);
  return { ok: true, series: findSeries(normalizeRegistry(registry), id) };
}

export function updateSeries(dataDir, id, patch = {}) {
  const bad = checkId(id, C.SERIES_ID_INVALID);
  if (bad) return bad;
  const check = validateSeriesMeta(patch || {}, { partial: true });
  if (!check.ok) return failFromValidation(check);
  const registry = loadRegistry(dataDir);
  const series = findSeries(registry, id);
  if (!series) return fail(404, C.SERIES_NOT_FOUND, `系列不存在：${id}`);
  Object.assign(series, check.value, { updatedAt: nowIso() });
  saveRegistry(dataDir, registry);
  return { ok: true, series };
}

/**
 * 系列下新建一集：集号缺省取 next，冲突 409；画布种子带系列 cast/场景/画风/声线。
 * templateId 给定时实例化存储模板并合并进种子；任一步失败整体失败，不留半成品。
 */
export function createEpisode(dataDir, seriesId, input = {}) {
  const bad = checkId(seriesId, C.SERIES_ID_INVALID);
  if (bad) return bad;
  const opts = input && typeof input === 'object' ? input : {};
  const registry = loadRegistry(dataDir);
  const series = findSeries(registry, seriesId);
  if (!series) return fail(404, C.SERIES_NOT_FOUND, `系列不存在：${seriesId}`);

  const parsed = parseEpisodeNumber(opts.episodeNumber);
  if (!parsed.ok) return fail(422, parsed.error.code, parsed.error.message);
  const episodeNumber = parsed.value ?? nextEpisodeNumber(registry, seriesId);
  if (episodeConflict(registry, seriesId, episodeNumber, null)) {
    return fail(409, C.EPISODE_NUMBER_CONFLICT, `系列「${series.name}」第 ${episodeNumber} 集已存在`);
  }

  const title = typeof opts.title === 'string' ? opts.title.trim() : '';
  const nameCheck = validateProjectMeta({
    name: title || `${series.name} 第${episodeNumber}集`.slice(0, 120),
    description: opts.description,
    cover: opts.cover,
  });
  if (!nameCheck.ok) return failFromValidation(nameCheck);

  const id = uniqueProjectId(dataDir, registry, 'proj');
  let canvas = buildEpisodeSeed(series, { id, episodeNumber, title });
  const warnings = [];

  const templateId = typeof opts.templateId === 'string' ? opts.templateId.trim() : '';
  if (templateId) {
    const template = getCanvasTemplate(dataDir, templateId);
    if (!template) return fail(404, 'TEMPLATE_NOT_FOUND', `模板不存在：${templateId}`);
    const result = instantiateStoredTemplate(dataDir, {
      template,
      episodeId: id,
      title: nameCheck.value.name,
      stylePackId: series.stylePackId || undefined,
      scriptMode: series.scriptMode,
      cast: mapSeriesCastToSlots(template.castSlots, series.cast),
    });
    if (!result.ok) {
      return fail(result.status || 422, result.error || 'TEMPLATE_INSTANTIATE_FAILED',
        `模板实例化失败：${result.message || '未知错误'}`, result.errors ? { errors: result.errors } : {});
    }
    canvas = mergeTemplateIntoSeed(canvas, result.episode);
    canvas.templateRef = result.episode.templateRef;
    if (!canvas.stylePackId && result.episode.stylePackId) canvas.stylePackId = result.episode.stylePackId;
    if (Array.isArray(result.warnings)) warnings.push(...result.warnings);
  }

  const entry = newProjectEntry(id, { ...nameCheck.value, seriesId, episodeNumber });
  commitNewProject(dataDir, registry, entry, canvas);
  return {
    ok: true,
    project: entry,
    series,
    episodeNumber,
    nodeCount: canvas.nodes.length,
    ...(warnings.length ? { warnings } : {}),
  };
}

/**
 * 现有单项目升级为系列第一集：cast/场景从画布 character_card / scene_card 提取。
 */
export function promoteProjectToSeries(dataDir, projectId, input = {}, actor = '') {
  const bad = checkId(projectId);
  if (bad) return bad;
  const opts = input && typeof input === 'object' ? input : {};
  const registry = loadRegistry(dataDir);
  const project = findProject(registry, projectId);
  if (!project) return fail(404, C.PROJECT_NOT_FOUND, `项目不存在：${projectId}`);
  const deniedPromote = guardMember(registry, projectId, actor, 'admin');
  if (deniedPromote) return deniedPromote;
  if (project.status === 'trashed') return fail(409, C.PROJECT_TRASHED, '回收站中的项目不能升级为系列，请先恢复');
  if (project.seriesId) return fail(409, C.PROJECT_ALREADY_IN_SERIES, '该项目已属于一个系列');

  const canvas = readCanvasStrict(dataDir, projectId);
  const extracted = extractCastFromCanvas(canvas);
  const pick = (key, fallback) => (opts[key] !== undefined ? opts[key] : fallback);
  const check = validateSeriesMeta({
    name: typeof opts.name === 'string' && opts.name.trim() ? opts.name : project.name,
    description: pick('description', project.description),
    cover: pick('cover', project.cover),
    stylePackId: pick('stylePackId', typeof canvas.stylePackId === 'string' ? canvas.stylePackId : null),
    aspectRatio: pick('aspectRatio', typeof canvas.aspectRatio === 'string' ? canvas.aspectRatio : undefined),
    scriptMode: pick('scriptMode', typeof canvas.scriptMode === 'string' ? canvas.scriptMode : undefined),
    cast: Array.isArray(opts.cast) ? opts.cast : extracted.cast,
    scenes: Array.isArray(opts.scenes) ? opts.scenes : extracted.scenes,
  });
  if (!check.ok) return failFromValidation(check);

  const seriesId = uniqueProjectId(dataDir, registry, 'series');
  const ts = nowIso();
  const series = { id: seriesId, ...check.value, createdAt: ts, updatedAt: ts };
  registry.series.push(series);
  project.seriesId = seriesId;
  project.episodeNumber = 1;
  project.updatedAt = ts;
  saveRegistry(dataDir, registry);

  // 画布侧同步集身份（不改 nodes/edges，画布 revision 不变）
  try {
    writeCanvas(dataDir, projectId, {
      ...canvas,
      seriesId,
      episodeNumber: 1,
      seriesCast: series.cast.map((m) => ({ ...m })),
      seriesScenes: series.scenes.map((s) => ({ ...s })),
    });
  } catch (err) {
    // 回滚注册表，避免元数据与画布不一致
    registry.series = registry.series.filter((s) => s.id !== seriesId);
    project.seriesId = null;
    project.episodeNumber = null;
    saveRegistry(dataDir, registry);
    throw err;
  }
  return { ok: true, series, project };
}

/* --------------------------------- favorite / archive / picker / search
   收藏与归档只动注册表元数据（metaRevision+1），不触碰画布本体与
   画布 revision —— 元数据版本与内容版本分离。 */

function mutateMeta(dataDir, id, fn, actor = '') {
  const bad = checkId(id);
  if (bad) return bad;
  const registry = loadRegistry(dataDir);
  const project = findProject(registry, id);
  if (!project) return fail(404, C.PROJECT_NOT_FOUND, `项目不存在：${id}`);
  const denied = guardMember(registry, id, actor, 'write');
  if (denied) return denied;
  const err = fn(project, registry);
  if (err) return err;
  project.updatedAt = nowIso();
  project.metaRevision = (project.metaRevision || 1) + 1;
  saveRegistry(dataDir, registry);
  return { ok: true, project: findProject(loadRegistry(dataDir), id) };
}

export function setProjectFavorite(dataDir, id, favorite, actor = '') {
  if (typeof favorite !== 'boolean') return fail(422, 'FAVORITE_INVALID', 'favorite 必须是布尔');
  return mutateMeta(dataDir, id, (p) => { p.favorite = favorite; }, actor);
}

export function archiveProject(dataDir, id, actor = '') {
  return mutateMeta(dataDir, id, (p) => {
    if (p.status === 'trashed') return fail(422, C.PROJECT_TRASHED, '回收站项目不能归档');
    p.status = 'archived'; p.archivedAt = nowIso();
  }, actor);
}

export function unarchiveProject(dataDir, id, actor = '') {
  return mutateMeta(dataDir, id, (p) => {
    if (p.status === 'archived') { p.status = 'active'; p.archivedAt = null; }
  }, actor);
}

export function projectPicker(dataDir, opts = {}) {
  const registry = loadRegistry(dataDir);
  return { ok: true, projects: pickerProjects(registry, opts) };
}

export function searchProjectCenter(dataDir, query, opts = {}) {
  const registry = loadRegistry(dataDir);
  const canvases = {};
  for (const p of registry.projects) {
    try { canvases[p.id] = readCanvasStrict(dataDir, p.id); } catch { canvases[p.id] = null; }
  }
  const result = searchProjects(registry, canvases, query, opts);
  if (!result.ok) return fail(422, result.error, '搜索词不能为空');
  return result;
}
