/**
 * ReelNode R115 — multi-project P1/P2: global asset link scope (one asset
 * across projects/episodes, update bumps revision and marks linked nodes +
 * downstream stale in every linked canvas), favorite/archive separated from
 * canvas revision (metaRevision only), minimal member roles, space project
 * picker list, cross-project search. Real temp DATA_DIR, real files.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { pickerProjects, searchProjects, normalizeRegistry } from '../src/core/projectCenter.js';
import { createAsset, linkAsset, updateAsset, markLinkedNodesStale } from '../src/core/assetLinks.js';
import {
  createProject, listProjectCenter, setProjectFavorite, archiveProject,
  unarchiveProject, projectPicker, searchProjectCenter, updateProjectMeta,
} from '../server/projectCenter.mjs';
import {
  createLinkedAsset, linkProjectAsset, updateLinkedAsset, listAssets, unlinkProjectAsset,
} from '../server/assetLinks.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r115-'));
const pFile = (d, id) => path.join(d, 'projects', id, 'project.json');
function writeCanvas(d, id, nodes, edges) {
  fs.mkdirSync(path.dirname(pFile(d, id)), { recursive: true });
  fs.writeFileSync(pFile(d, id), JSON.stringify({ id, nodes, edges, timelineOrder: [], revision: 7 }, null, 2));
}
const readCanvas = (d, id) => JSON.parse(fs.readFileSync(pFile(d, id), 'utf-8'));

test('r115 asset link core: one asset, many projects, revision + stale', () => {
  let r = createAsset(null, { id: 'hero', kind: 'character', name: '宋知夏', fields: { voiceId: 'v1' } });
  assert.equal(r.ok, true);
  let store = r.store;
  store = linkAsset(store, { assetId: 'hero', projectId: 'ep1', nodeId: 'cast-hero' }).store;
  store = linkAsset(store, { assetId: 'hero', projectId: 'ep2', nodeId: 'cast-hero', scope: 'episode' }).store;
  const dup = linkAsset(store, { assetId: 'hero', projectId: 'ep1', nodeId: 'cast-hero' });
  assert.equal(dup.ok, false);
  const upd = updateAsset(store, 'hero', { fields: { voiceId: 'v2' } });
  assert.equal(upd.ok, true);
  assert.equal(upd.asset.revision, 2);
  assert.equal(upd.asset.fields.voiceId, 'v2');
  assert.equal(upd.links.length, 2);
  const nodes = [
    { id: 'cast-hero', type: 'character', data: {} },
    { id: 'shot1', type: 'shot', data: {} },
    { id: 'other', type: 'shot', data: {} },
  ];
  const marked = markLinkedNodesStale(nodes, [{ source: 'cast-hero', target: 'shot1' }], upd.store, 'hero', { projectId: 'ep1' });
  assert.deepEqual(marked.staleNodeIds.sort(), ['cast-hero', 'shot1']);
  assert.match(marked.nodes[0].data.staleReason, /宋知夏@r2/);
});

test('r115 server: asset update marks stale across linked project canvases', () => {
  const d = tmp();
  const a = createProject(d, { name: '第一集' }).project;
  const b = createProject(d, { name: '第二集' }).project;
  writeCanvas(d, a.id, [{ id: 'cast-hero', type: 'character', data: {} }, { id: 's1', type: 'shot', data: {} }], [{ source: 'cast-hero', target: 's1' }]);
  writeCanvas(d, b.id, [{ id: 'cast-hero', type: 'character', data: {} }], []);
  assert.equal(createLinkedAsset(d, { id: 'hero', kind: 'character', name: '宋知夏', fields: {} }).ok, true);
  assert.equal(linkProjectAsset(d, { assetId: 'hero', projectId: a.id, nodeId: 'cast-hero' }).ok, true);
  assert.equal(linkProjectAsset(d, { assetId: 'hero', projectId: b.id, nodeId: 'cast-hero', scope: 'episode' }).ok, true);
  assert.equal(linkProjectAsset(d, { assetId: 'hero', projectId: '../evil', nodeId: 'x' }).ok, false);
  const upd = updateLinkedAsset(d, 'hero', { fields: { wardrobe: '蓝布衫' } });
  assert.equal(upd.ok, true);
  assert.deepEqual(upd.staleByProject[a.id].sort(), ['cast-hero', 's1']);
  assert.deepEqual(upd.staleByProject[b.id], ['cast-hero']);
  assert.equal(readCanvas(d, a.id).nodes[1].data.stale, true);
  assert.equal(readCanvas(d, a.id).revision, 7);
  assert.equal(listAssets(d, { projectId: a.id }).items.length, 1);
  assert.equal(unlinkProjectAsset(d, { assetId: 'hero', projectId: b.id, nodeId: 'cast-hero' }).ok, true);
});

test('r115 favorite/archive: metaRevision only, canvas untouched, picker order', () => {
  const d = tmp();
  const a = createProject(d, { name: '甲项目' }).project;
  const b = createProject(d, { name: '乙项目' }).project;
  const before = fs.readFileSync(pFile(d, a.id), 'utf-8');
  const fav = setProjectFavorite(d, b.id, true);
  assert.equal(fav.ok, true);
  assert.equal(fav.project.favorite, true);
  assert.equal(fav.project.metaRevision, 2);
  assert.equal(setProjectFavorite(d, b.id, 'yes').ok, false);
  const arc = archiveProject(d, a.id);
  assert.equal(arc.project.status, 'archived');
  assert.ok(arc.project.archivedAt);
  assert.equal(fs.readFileSync(pFile(d, a.id), 'utf-8'), before);
  // default list hides archived; picker excludes archived unless asked, favorite first
  assert.equal(listProjectCenter(d).projects.some((p) => p.id === a.id), false);
  assert.equal(listProjectCenter(d, { includeArchived: true }).projects.some((p) => p.id === a.id), true);
  const picker = projectPicker(d).projects;
  assert.equal(picker[0].id, b.id);
  assert.equal(picker.some((p) => p.id === a.id), false);
  assert.equal(projectPicker(d, { includeArchived: true }).projects.find((p) => p.id === a.id).archived, true);
  assert.equal(unarchiveProject(d, a.id).project.status, 'active');
});

test('r115 members minimal roles + cross-project search', () => {
  const d = tmp();
  const a = createProject(d, { name: '重生七六第一章' }).project;
  const b = createProject(d, { name: '聚宝仙盆' }).project;
  writeCanvas(d, a.id, [{ id: 'n1', type: 'character', data: { title: '宋知夏', text: '替兄下乡' } }], []);
  writeCanvas(d, b.id, [{ id: 'n2', type: 'scene', data: { title: '破盆水潭' } }], []);
  const m = updateProjectMeta(d, a.id, { members: [{ name: 'ma', role: 'owner' }, { name: '助手', role: 'editor' }] });
  assert.equal(m.ok, true);
  assert.deepEqual(m.project.members.map((x) => x.role), ['owner', 'editor']);
  assert.equal(updateProjectMeta(d, a.id, { members: [{ name: 'x', role: 'admin' }] }).ok, false);
  const hits = searchProjectCenter(d, '宋知夏');
  assert.equal(hits.ok, true);
  assert.equal(hits.hits.length, 1);
  assert.equal(hits.hits[0].projectId, a.id);
  assert.equal(hits.hits[0].kind, 'node');
  assert.equal(searchProjectCenter(d, '聚宝').hits[0].kind, 'project');
  assert.equal(searchProjectCenter(d, '').ok, false);
  // pure helpers
  const reg = normalizeRegistry({ projects: [{ id: 'p1', name: '甲', favorite: true }], series: [] });
  assert.equal(pickerProjects(reg)[0].favorite, true);
  assert.equal(searchProjects(reg, {}, '甲').hits.length, 1);
});
