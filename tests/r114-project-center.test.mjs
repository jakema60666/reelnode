/**
 * ReelNode R114 — multi-project center: registry auto-registration of
 * legacy canvases, project create / rename / duplicate / soft-delete +
 * restore, default-project protection, series with cast + style pack,
 * episodes seeded with cast/scene cards + style + voice, episode number
 * auto-increment + 409 conflict, stored canvas template instantiated
 * into a new episode (all-or-nothing), single project promoted to a
 * series (cast extracted from canvas), list metadata (nodeCount /
 * episodeCount). Real temp DATA_DIR, real files on disk.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  normalizeRegistry, validateProjectMeta, validateSeriesMeta,
  nextEpisodeNumber, episodeConflict, buildEpisodeSeed, summarizeProjects,
} from '../src/core/projectCenter.js';
import {
  loadRegistry, listProjectCenter, createProject, renameProject, updateProjectMeta,
  duplicateProject, trashProject, restoreProject, createSeries, updateSeries,
  createEpisode, promoteProjectToSeries,
} from '../server/projectCenter.mjs';
import { saveCanvasTemplate } from '../server/canvasTemplates.mjs';

const SAFE_NODE_ID = /^[^\s/\\<>"'`]+$/;

function tmpDataDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r114-'));
}

function projectFile(dataDir, id) {
  return path.join(dataDir, 'projects', id, 'project.json');
}

function writeCanvas(dataDir, id, doc) {
  fs.mkdirSync(path.dirname(projectFile(dataDir, id)), { recursive: true });
  fs.writeFileSync(projectFile(dataDir, id), JSON.stringify({ id, edges: [], timelineOrder: [], ...doc }, null, 2));
}

function readCanvas(dataDir, id) {
  return JSON.parse(fs.readFileSync(projectFile(dataDir, id), 'utf-8'));
}

function readRegistryFile(dataDir) {
  return JSON.parse(fs.readFileSync(path.join(dataDir, 'project-registry.json'), 'utf-8'));
}

function projectIdOf(result) {
  return ((result && (result.project || result.episode)) || {}).id;
}

function assertFail(result, status, code) {
  assert.equal(result.ok, false, `expected failure, got ${JSON.stringify(result)}`);
  if (status !== undefined) assert.equal(result.status, status);
  if (code !== undefined) assert.equal(result.code, code);
  assert.equal(typeof result.message, 'string');
  assert.ok(result.message.length > 0);
}

const seriesInput = () => ({
  name: '盐铺风云',
  description: '八十年代小镇盐铺对账短剧',
  cover: '',
  stylePackId: 'guoman_3d_default',
  aspectRatio: '9:16',
  scriptMode: 'field',
  cast: [
    { name: 'Lin Xia', voiceId: 'tts-lin-xia', referenceAudioUrl: 'https://example.invalid/lin.wav', voiceDescriptionLabel: '清冷少女' },
    { name: 'Lin-Xia', voiceId: 'tts-lin-xia-2', referenceAudioUrl: '', voiceDescriptionLabel: '同名替身' },
    { name: '刘长贵', voiceId: 'tts-liu', referenceAudioUrl: '', voiceDescriptionLabel: '粗犷中年男' },
  ],
  scenes: [{ name: '堂屋' }, { name: 'Salt Shop' }],
});

// ---------------------------------------------------------------- core

test('core: normalizeRegistry tolerates garbage and keeps shape', () => {
  for (const raw of [null, undefined, 42, 'x', [], { projects: 'nope', series: null }]) {
    const reg = normalizeRegistry(raw);
    assert.equal(reg.version, 1);
    assert.ok(Array.isArray(reg.projects));
    assert.ok(Array.isArray(reg.series));
  }
  const reg = normalizeRegistry({
    version: 1,
    projects: [{ id: 'p1', name: 'P1', status: 'active' }],
    series: [{ id: 's1', name: 'S1', cast: [], scenes: [] }],
  });
  assert.equal(reg.projects.length, 1);
  assert.equal(reg.projects[0].id, 'p1');
  assert.equal(reg.series[0].id, 's1');
});

test('core: validateProjectMeta / validateSeriesMeta', () => {
  const bad = validateProjectMeta({ name: '' });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.length > 0);
  assert.ok(bad.errors.every((e) => typeof e.code === 'string' && typeof e.message === 'string'));
  const good = validateProjectMeta({ name: '  我的项目  ', description: 'd' });
  assert.equal(good.ok, true);
  assert.deepEqual(good.errors, []);
  assert.equal(good.value.name, '我的项目');

  const badSeries = validateSeriesMeta({ name: '' });
  assert.equal(badSeries.ok, false);
  assert.ok(badSeries.errors.length > 0);
  const goodSeries = validateSeriesMeta(seriesInput());
  assert.equal(goodSeries.ok, true);
  assert.equal(goodSeries.value.name, '盐铺风云');
  assert.equal(goodSeries.value.stylePackId, 'guoman_3d_default');
  assert.equal(goodSeries.value.cast.length, 3);
});

test('core: nextEpisodeNumber / episodeConflict ignore trashed and excluded', () => {
  const reg = normalizeRegistry({
    version: 1,
    projects: [
      { id: 'e1', name: 'E1', seriesId: 's1', episodeNumber: 1, status: 'active' },
      { id: 'e2', name: 'E2', seriesId: 's1', episodeNumber: 2, status: 'active' },
      { id: 'e5', name: 'E5', seriesId: 's1', episodeNumber: 5, status: 'trashed' },
      { id: 'x1', name: 'X1', seriesId: 's2', episodeNumber: 9, status: 'active' },
    ],
    series: [{ id: 's1', name: 'S1' }, { id: 's2', name: 'S2' }, { id: 's3', name: 'S3' }],
  });
  assert.equal(nextEpisodeNumber(reg, 's1'), 3);
  assert.equal(nextEpisodeNumber(reg, 's3'), 1);
  assert.equal(episodeConflict(reg, 's1', 2), true);
  assert.equal(episodeConflict(reg, 's1', 2, 'e2'), false);
  assert.equal(episodeConflict(reg, 's1', 5), false, 'trashed episodes do not hold their number');
  assert.equal(episodeConflict(reg, 's2', 2), false);
});

test('core: buildEpisodeSeed carries cast/scene cards with safe deduped ids', () => {
  const series = { id: 's1', ...seriesInput() };
  const seed = buildEpisodeSeed(series, { id: 'ep-1', episodeNumber: 1, name: '第1集' });
  assert.equal(seed.version, '2.0.0');
  assert.equal(seed.id, 'ep-1');
  assert.equal(seed.seriesId, 's1');
  assert.equal(seed.episodeNumber, 1);
  assert.equal(seed.stylePackId, 'guoman_3d_default');
  assert.equal(seed.aspectRatio, '9:16');
  assert.equal(seed.scriptMode, 'field');
  assert.deepEqual(seed.edges, []);
  assert.deepEqual(seed.timelineOrder, []);
  assert.equal(seed.seriesCast.length, 3);
  assert.equal(seed.seriesScenes.length, 2);

  const castNodes = seed.nodes.filter((n) => n.type === 'character_card');
  const sceneNodes = seed.nodes.filter((n) => n.type === 'scene_card');
  assert.equal(castNodes.length, 3);
  assert.equal(sceneNodes.length, 2);
  const ids = seed.nodes.map((n) => n.id);
  assert.equal(new Set(ids).size, ids.length, 'node ids must be unique (Lin Xia / Lin-Xia dedupe)');
  for (const node of castNodes) {
    assert.match(node.id, /^cast-/);
    assert.match(node.id, SAFE_NODE_ID);
    assert.equal(typeof node.position.x, 'number');
    assert.equal(typeof node.position.y, 'number');
    assert.equal(node.data.fromSeries, true);
  }
  for (const node of sceneNodes) {
    assert.match(node.id, SAFE_NODE_ID);
    assert.equal(node.data.fromSeries, true);
  }
  const lin = castNodes.find((n) => n.data.name === 'Lin Xia');
  assert.equal(lin.data.voiceId, 'tts-lin-xia');
  assert.equal(lin.data.referenceAudioUrl, 'https://example.invalid/lin.wav');
  assert.equal(lin.data.voiceDescriptionLabel, '清冷少女');
  assert.ok(sceneNodes.some((n) => n.data.name === '堂屋'));
});

test('core: summarizeProjects exposes nodeCount / episodeCount / updatedAt', () => {
  const reg = normalizeRegistry({
    version: 1,
    projects: [
      { id: 'solo', name: 'Solo', status: 'active', updatedAt: '2026-01-01T00:00:00.000Z' },
      { id: 'e1', name: 'E1', seriesId: 's1', episodeNumber: 1, status: 'active', updatedAt: '2026-01-02T00:00:00.000Z' },
      { id: 'e2', name: 'E2', seriesId: 's1', episodeNumber: 2, status: 'active', updatedAt: '2026-01-03T00:00:00.000Z' },
    ],
    series: [{ id: 's1', name: 'S1', updatedAt: '2026-01-03T00:00:00.000Z' }],
  });
  const out = summarizeProjects(reg, {
    solo: { nodeCount: 3, updatedAt: '2026-02-01T00:00:00.000Z' },
    e1: { nodeCount: 5, updatedAt: '2026-02-02T00:00:00.000Z' },
  });
  const items = Array.isArray(out) ? out : [...(out.projects || []), ...(out.series || [])];
  const solo = items.find((i) => i.id === 'solo');
  assert.ok(solo, 'solo project listed');
  assert.equal(solo.nodeCount, 3);
  assert.ok(solo.updatedAt);
  const e2 = items.find((i) => i.id === 'e2');
  if (e2) assert.equal(e2.nodeCount, 0, 'missing canvas stats count as 0 nodes');
  const s1 = items.find((i) => i.id === 's1');
  assert.ok(s1, 'series listed');
  assert.equal(s1.episodeCount, 2);
});

// ---------------------------------------------------------------- server

test('server: empty data dir registers default project and writes registry atomically', async () => {
  const dataDir = tmpDataDir();
  const reg = await loadRegistry(dataDir);
  assert.equal(reg.version, 1);
  const def = reg.projects.find((p) => p.id === 'default');
  assert.ok(def, 'default registered even without a canvas');
  assert.equal(def.name, '默认项目');
  assert.equal(def.status, 'active');
  const onDisk = readRegistryFile(dataDir);
  assert.ok(onDisk.projects.some((p) => p.id === 'default'));
  const leftovers = fs.readdirSync(dataDir).filter((f) => f.includes('.tmp'));
  assert.deepEqual(leftovers, [], 'no temp files left behind');
});

test('server: legacy canvases on disk are auto-registered once', async () => {
  const dataDir = tmpDataDir();
  writeCanvas(dataDir, 'default', { nodes: [{ id: 'n1', type: 'video', position: { x: 0, y: 0 }, data: {} }] });
  writeCanvas(dataDir, 'legacy-a', { nodes: [] });
  const reg = await loadRegistry(dataDir);
  const def = reg.projects.find((p) => p.id === 'default');
  const legacy = reg.projects.find((p) => p.id === 'legacy-a');
  assert.equal(def.name, '默认项目');
  assert.equal(legacy.name, 'legacy-a');
  assert.equal(legacy.status, 'active');

  const again = await loadRegistry(dataDir);
  assert.equal(again.projects.filter((p) => p.id === 'legacy-a').length, 1, 'not registered twice');
  assert.equal(again.projects.filter((p) => p.id === 'default').length, 1);

  const listed = await listProjectCenter(dataDir);
  assert.equal(listed.ok, true);
  assert.equal(listed.projects.find((p) => p.id === 'default').nodeCount, 1);
  assert.equal(listed.projects.find((p) => p.id === 'legacy-a').nodeCount, 0);
});

test('server: create / rename / update / duplicate / trash / restore project', async () => {
  const dataDir = tmpDataDir();
  const created = await createProject(dataDir, { name: '测试项目', description: '描述', cover: '' });
  assert.equal(created.ok, true);
  const id = created.project.id;
  assert.match(id, /^proj-[a-z0-9]+/);
  assert.match(id, /^[a-zA-Z0-9_-]{1,80}$/);
  assert.equal(created.project.name, '测试项目');
  assert.equal(created.project.status, 'active');
  assert.ok(fs.existsSync(projectFile(dataDir, id)), 'empty canvas created');
  const canvas = readCanvas(dataDir, id);
  assert.ok(Array.isArray(canvas.nodes));
  assert.equal(canvas.nodes.length, 0);

  const second = await createProject(dataDir, { name: '另一个' });
  assert.notEqual(second.project.id, id, 'ids are unique');

  const bad = await createProject(dataDir, { name: '' });
  assertFail(bad);

  const renamed = await renameProject(dataDir, id, { name: '改名后' });
  assert.equal(renamed.ok, true);
  const updated = await updateProjectMeta(dataDir, id, { description: '新描述', cover: 'https://example.invalid/c.png' });
  assert.equal(updated.ok, true);
  let listed = await listProjectCenter(dataDir);
  let meta = listed.projects.find((p) => p.id === id);
  assert.equal(meta.name, '改名后');
  assert.equal(meta.description, '新描述');
  assert.equal(meta.cover, 'https://example.invalid/c.png');

  assertFail(await renameProject(dataDir, '../escape', { name: 'x' }));
  assertFail(await renameProject(dataDir, 'missing-project', { name: 'x' }));

  writeCanvas(dataDir, id, {
    nodes: [
      { id: 'a', type: 'video', position: { x: 0, y: 0 }, data: { prompt: '走入' } },
      { id: 'b', type: 'image', position: { x: 100, y: 0 }, data: {} },
    ],
    edges: [{ id: 'e', source: 'a', target: 'b' }],
    mcpIdempotency: { 'key-1': { result: 'cached' } },
  });
  const dup = await duplicateProject(dataDir, id, { name: '副本' });
  assert.equal(dup.ok, true);
  const dupId = dup.project.id;
  assert.notEqual(dupId, id);
  assert.equal(dup.project.name, '副本');
  const dupCanvas = readCanvas(dataDir, dupId);
  assert.equal(dupCanvas.id, dupId);
  assert.equal(dupCanvas.nodes.length, 2);
  assert.equal(dupCanvas.edges.length, 1);
  assert.equal(dupCanvas.mcpIdempotency, undefined, 'idempotency cache stripped');
  assert.ok(readCanvas(dataDir, id).mcpIdempotency, 'source untouched');

  const trashed = await trashProject(dataDir, id);
  assert.equal(trashed.ok, true);
  listed = await listProjectCenter(dataDir);
  assert.equal(listed.projects.some((p) => p.id === id), false, 'trashed hidden by default');
  const withTrash = await listProjectCenter(dataDir, { includeTrashed: true });
  meta = withTrash.projects.find((p) => p.id === id);
  assert.equal(meta.status, 'trashed');
  assert.ok(fs.existsSync(projectFile(dataDir, id)), 'soft delete keeps canvas');

  const restored = await restoreProject(dataDir, id);
  assert.equal(restored.ok, true);
  listed = await listProjectCenter(dataDir);
  assert.equal(listed.projects.find((p) => p.id === id).status, 'active');
  assert.equal(readRegistryFile(dataDir).projects.find((p) => p.id === id).status, 'active');
});

test('server: default project cannot be trashed', async () => {
  const dataDir = tmpDataDir();
  writeCanvas(dataDir, 'default', { nodes: [] });
  await loadRegistry(dataDir);
  const result = await trashProject(dataDir, 'default');
  assertFail(result, 422, 'PROJECT_DEFAULT_PROTECTED');
  const listed = await listProjectCenter(dataDir);
  assert.equal(listed.projects.find((p) => p.id === 'default').status, 'active');
});

test('server: series with cast/style; episodes seeded, numbered, conflict 409', async () => {
  const dataDir = tmpDataDir();
  const s = await createSeries(dataDir, seriesInput());
  assert.equal(s.ok, true);
  const seriesId = s.series.id;
  assert.match(seriesId, /^[a-zA-Z0-9_-]{1,80}$/);
  assert.equal(s.series.stylePackId, 'guoman_3d_default');
  assert.equal(s.series.cast.length, 3);
  assert.equal(s.series.scenes.length, 2);

  assertFail(await createSeries(dataDir, { name: '' }));

  const up = await updateSeries(dataDir, seriesId, { description: '更新后的简介' });
  assert.equal(up.ok, true);

  const ep1 = await createEpisode(dataDir, seriesId, { title: '对账' });
  assert.equal(ep1.ok, true);
  const ep1Id = projectIdOf(ep1);
  const ep1Canvas = readCanvas(dataDir, ep1Id);
  assert.equal(ep1Canvas.seriesId, seriesId);
  assert.equal(ep1Canvas.episodeNumber, 1);
  assert.equal(ep1Canvas.stylePackId, 'guoman_3d_default');
  assert.equal(ep1Canvas.aspectRatio, '9:16');
  const castNodes = ep1Canvas.nodes.filter((n) => n.type === 'character_card');
  assert.equal(castNodes.length, 3);
  const liu = castNodes.find((n) => n.data.name === '刘长贵');
  assert.equal(liu.data.voiceId, 'tts-liu');
  assert.equal(liu.data.voiceDescriptionLabel, '粗犷中年男');
  assert.equal(liu.data.fromSeries, true);
  assert.equal(ep1Canvas.nodes.filter((n) => n.type === 'scene_card').length, 2);

  const ep2 = await createEpisode(dataDir, seriesId, {});
  assert.equal(ep2.ok, true);
  const ep2Id = projectIdOf(ep2);
  assert.equal(readCanvas(dataDir, ep2Id).episodeNumber, 2, 'auto-increment');

  const clash = await createEpisode(dataDir, seriesId, { episodeNumber: 2 });
  assertFail(clash, 409, 'EPISODE_NUMBER_CONFLICT');

  const ep7 = await createEpisode(dataDir, seriesId, { episodeNumber: 7 });
  assert.equal(ep7.ok, true);
  const ep8 = await createEpisode(dataDir, seriesId, {});
  assert.equal(readCanvas(dataDir, projectIdOf(ep8)).episodeNumber, 8);

  assert.equal((await trashProject(dataDir, ep2Id)).ok, true);
  const reuse = await createEpisode(dataDir, seriesId, { episodeNumber: 2 });
  assert.equal(reuse.ok, true, 'trashed episode frees its number');

  assertFail(await createEpisode(dataDir, 'no-such-series', {}));

  const listed = await listProjectCenter(dataDir);
  const seriesMeta = listed.series.find((x) => x.id === seriesId);
  assert.equal(seriesMeta.description, '更新后的简介');
  assert.equal(seriesMeta.episodeCount, 4, 'ep1, ep7, ep8, new ep2 (trashed excluded)');
  const nums = seriesMeta.episodes.map((e) => e.episodeNumber).sort((a, b) => a - b);
  assert.deepEqual(nums, [1, 2, 7, 8]);
  for (const e of seriesMeta.episodes) {
    assert.ok(e.id);
    assert.equal(typeof e.name, 'string');
    assert.equal(e.status, 'active');
  }
  const ep1Meta = listed.projects.find((p) => p.id === ep1Id);
  if (ep1Meta) {
    assert.equal(ep1Meta.seriesId, seriesId);
    assert.equal(ep1Meta.episodeNumber, 1);
    assert.equal(ep1Meta.nodeCount, 5, '3 cast + 2 scene cards');
  }
});

test('server: stored template is instantiated into a new series episode', async () => {
  const dataDir = tmpDataDir();
  const saved = saveCanvasTemplate(dataDir, {
    id: 'salt-episode',
    name: '盐铺单集骨架',
    stylePackId: 'template_style_should_be_overridden',
    scriptMode: 'field',
    castSlots: [{ slotId: 'lin-xia', role: '女主', nodeId: 'heroine', required: false }],
    nodes: [
      { id: 'heroine', type: 'character_card', position: { x: 0, y: 0 }, data: { characterId: 'lin-xia', name: '旧女主' } },
      { id: 'seg1', type: 'video', position: { x: 400, y: 0 }, data: { prompt: '把纸包拍在桌上' } },
      { id: 'cast-lin-xia', type: 'note', position: { x: 800, y: 0 }, data: { text: '冲突 id 探针' } },
    ],
    edges: [{ id: 'e1', source: 'heroine', target: 'seg1' }],
  });
  assert.equal(saved.ok, true, JSON.stringify(saved));

  const s = await createSeries(dataDir, seriesInput());
  const seriesId = s.series.id;
  const ep = await createEpisode(dataDir, seriesId, { title: '模板集', templateId: 'salt-episode' });
  assert.equal(ep.ok, true, JSON.stringify(ep));
  const canvas = readCanvas(dataDir, projectIdOf(ep));
  assert.equal(canvas.stylePackId, 'guoman_3d_default', 'series style wins');
  assert.equal(canvas.seriesId, seriesId);
  assert.equal(canvas.episodeNumber, 1);

  const ids = canvas.nodes.map((n) => n.id);
  assert.equal(new Set(ids).size, ids.length, 'no duplicate node ids after merge');
  assert.equal(canvas.nodes.filter((n) => n.type === 'character_card' && n.data.fromSeries === true).length, 3,
    'series cast cards still present');
  const seg = canvas.nodes.find((n) => n.type === 'video' && n.data.prompt === '把纸包拍在桌上');
  assert.ok(seg, 'template video node merged');
  assert.ok(canvas.nodes.some((n) => n.type === 'note'), 'template note merged despite id collision');
  assert.ok(canvas.edges.length >= 1, 'template edge merged');
  const nodeIds = new Set(ids);
  for (const edge of canvas.edges) {
    assert.ok(nodeIds.has(edge.source), `edge source exists: ${edge.source}`);
    assert.ok(nodeIds.has(edge.target), `edge target exists: ${edge.target}`);
  }
  assert.ok(canvas.edges.some((e) => e.target === seg.id), 'edge points at remapped template node');
  for (const node of canvas.nodes.filter((n) => n.data && n.data.castSlotId)) {
    assert.ok(seriesInput().cast.some((c) => c.name === node.data.name), 'bound slot uses a series cast member');
  }

  // all-or-nothing: unknown template leaves no half-built episode behind
  const beforeReg = readRegistryFile(dataDir).projects.length;
  const beforeDirs = fs.readdirSync(path.join(dataDir, 'projects')).sort();
  const failed = await createEpisode(dataDir, seriesId, { title: '坏模板', templateId: 'does-not-exist' });
  assertFail(failed);
  assert.equal(readRegistryFile(dataDir).projects.length, beforeReg, 'registry unchanged');
  assert.deepEqual(fs.readdirSync(path.join(dataDir, 'projects')).sort(), beforeDirs, 'no orphan canvas dir');
  const next = await createEpisode(dataDir, seriesId, {});
  assert.equal(readCanvas(dataDir, projectIdOf(next)).episodeNumber, 2, 'failed attempt consumed no number');
});

test('server: single project promoted to series extracts cast from canvas', async () => {
  const dataDir = tmpDataDir();
  const created = await createProject(dataDir, { name: '独立短片' });
  const pid = created.project.id;
  writeCanvas(dataDir, pid, {
    nodes: [
      { id: 'c1', type: 'character_card', position: { x: 0, y: 0 }, data: { name: '宋知夏', voiceId: 'tts-song', referenceAudioUrl: 'https://example.invalid/song.wav' } },
      { id: 'c2', type: 'character_card', position: { x: 0, y: 200 }, data: { name: '刘长贵', voiceId: '', referenceAudioUrl: '' } },
      { id: 'v1', type: 'video', position: { x: 400, y: 0 }, data: { prompt: '对峙' } },
    ],
  });

  const promoted = await promoteProjectToSeries(dataDir, pid, { name: '知夏系列', stylePackId: 'guoman_3d_default' });
  assert.equal(promoted.ok, true, JSON.stringify(promoted));
  const listed = await listProjectCenter(dataDir);
  const series = listed.series.find((x) => x.name === '知夏系列');
  assert.ok(series, 'series created');
  assert.equal(series.cast.length, 2);
  const song = series.cast.find((c) => c.name === '宋知夏');
  assert.equal(song.voiceId, 'tts-song');
  assert.equal(song.referenceAudioUrl, 'https://example.invalid/song.wav');
  assert.ok(series.cast.some((c) => c.name === '刘长贵'));
  assert.equal(series.episodeCount, 1);
  assert.equal(series.episodes[0].id, pid);
  assert.equal(series.episodes[0].episodeNumber, 1);

  const regProject = readRegistryFile(dataDir).projects.find((p) => p.id === pid);
  assert.equal(regProject.seriesId, series.id);
  assert.equal(regProject.episodeNumber, 1);
  assert.equal(readCanvas(dataDir, pid).nodes.length, 3, 'promotion keeps the canvas intact');

  const ep2 = await createEpisode(dataDir, series.id, {});
  assert.equal(ep2.ok, true);
  const ep2Canvas = readCanvas(dataDir, projectIdOf(ep2));
  assert.equal(ep2Canvas.episodeNumber, 2);
  const songCard = ep2Canvas.nodes.find((n) => n.type === 'character_card' && n.data.name === '宋知夏');
  assert.ok(songCard, 'extracted cast seeds the next episode');
  assert.equal(songCard.data.voiceId, 'tts-song');

  assertFail(await promoteProjectToSeries(dataDir, 'missing-project', { name: 'x' }));
});
