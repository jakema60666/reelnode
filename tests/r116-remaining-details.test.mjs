/**
 * ReelNode R116 — remaining details: sketch storyboard shaded mannequin
 * base layer (no stick figures), server 3D render lighting upgrade with
 * honest WebGL gap note, member authorization enforced on project writes
 * (viewer read-only, editor no admin, local no-actor defaults to owner).
 * Real temp DATA_DIR, real HTTP.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { compileSketchStoryboard, renderSketchStoryboardSvg } from '../src/core/storyboardSheet.js';
import { normalizeBlockingTable } from '../src/core/blockingStage.js';
import { authorizeProjectWrite, resolveProjectRole } from '../src/core/projectCenter.js';
import { normalizePrevisPlan } from '../src/core/previsStage.js';
import { rasterizeStage3dFrame, stage3dRenderNotes } from '../server/stage3dRender.mjs';
import {
  createProject, updateProjectMeta, trashProject, setProjectFavorite,
} from '../server/projectCenter.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOOPBACK = ['127', '0', '0', '1'].join('.');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r116-'));

test('sketch base layer: shaded mannequins + scene props, no stick figures', () => {
  const shots = [
    { text: '宋知夏推开堂屋门走入', dialogue: '知夏，下乡的名额，你替大鹏去。', speaker: '刘长贵', camera: '固定机位', scene: '刘家堂屋' },
    { text: '八仙桌边对峙，窗光打进来', dialogue: '四百二十六块八，一分不少。', speaker: '宋知夏', camera: '快速推近', scene: '堂屋桌边' },
    { text: '山路林场远景', dialogue: '', camera: '横移', scene: '山路' },
  ];
  const compiled = compileSketchStoryboard({ shots });
  assert.equal(compiled.ok, true, JSON.stringify(compiled));
  const svg = renderSketchStoryboardSvg(compiled.pages[0], { title: 'SEG1' });
  assert.ok((svg.match(/data-sketch-figure="mannequin"/g) || []).length >= 6, '每格双人偶');
  assert.ok((svg.match(/data-sketch-scene="backdrop"/g) || []).length >= 3);
  assert.match(svg, /data-sketch-prop="door"/);
  assert.match(svg, /data-sketch-prop="table"/);
  assert.match(svg, /data-sketch-prop="landscape"/);
  assert.match(svg, /pencilHatch/, '排线阴影');
  assert.match(svg, /知夏，下乡的名额/);
  // deterministic: same input, same bytes
  assert.equal(renderSketchStoryboardSvg(compiled.pages[0], { title: 'SEG1' }), svg);
});

test('server 3D render: lit frame rasterizes, notes state WebGL gap', () => {
  const table = normalizeBlockingTable({
    sceneId: 'tangwu', segmentId: 'SEG1',
    coordinateSystem: {
      origin: '八仙桌中心',
      anchors: [{ id: 'table', name: '八仙桌', x: 0, z: 0 }],
      entrances: [{ id: 'door_in', name: '堂屋门', x: -2.5, z: 2 }],
      fixedProps: ['八仙桌'],
    },
    camera: { id: 'cam', x: 0, z: 6, y: 1.6, yawDeg: 180, fovDeg: 45 },
    placements: [
      { characterId: 'a', name: '宋知夏', x: -1.5, z: 1, facingDeg: 90, anchorId: 'table', anchorSide: 'left', along: 0.3, posture: 'stand', task: '攥盐纸包' },
      { characterId: 'b', name: '刘长贵', x: 0.8, z: -0.9, facingDeg: -60, anchorId: 'table', anchorSide: 'back', along: 0.6, posture: 'sit', task: '端搪瓷缸' },
    ],
    axis: { aId: 'a', bId: 'b' },
  });
  const plan = normalizePrevisPlan(table, { width: 270, height: 480, durationSec: 6, fps: 12 });
  const buf = rasterizeStage3dFrame(table, plan, 1);
  assert.equal(buf.length, 270 * 480 * 3);
  const distinct = new Set();
  for (let i = 0; i < buf.length; i += 997) distinct.add(buf.readUIntBE(i, 3));
  assert.ok(distinct.size > 24, `明暗层次丰富 distinct=${distinct.size}`);
  // vignette: corner darker than centre-top sky
  const px = (x, y) => { const i = (y * 270 + x) * 3; return buf[i] + buf[i + 1] + buf[i + 2]; };
  assert.ok(px(2, 2) < px(135, 30), '暗角生效');
  const notes = stage3dRenderNotes({ scene: {}, camera: {} });
  assert.ok(notes.some((n) => /WebGL/.test(n) && /差距/.test(n)), '诚实标注差距');
});

test('member authorization: roles, local default owner, server enforcement', () => {
  const project = { members: [
    { name: '老板', role: 'owner' }, { name: '小编', role: 'editor' }, { name: '看客', role: 'viewer' },
  ] };
  assert.equal(resolveProjectRole(project, ''), 'owner', '本地无 actor 不锁死');
  assert.equal(resolveProjectRole({ members: [] }, '任何人'), 'owner', '无成员项目默认 owner');
  assert.equal(authorizeProjectWrite(project, '看客', 'read').ok, true);
  assert.equal(authorizeProjectWrite(project, '看客', 'write').ok, false);
  assert.equal(authorizeProjectWrite(project, '小编', 'write').ok, true);
  assert.equal(authorizeProjectWrite(project, '小编', 'admin').ok, false);
  assert.equal(authorizeProjectWrite(project, '老板', 'admin').ok, true);
  assert.equal(authorizeProjectWrite(project, '陌生人', 'write').code, 'MEMBER_FORBIDDEN');

  const d = tmp();
  const p = createProject(d, { name: '成员项目' }).project;
  // local default (no actor) can set members
  assert.equal(updateProjectMeta(d, p.id, { members: project.members }).ok, true);
  const viewerRename = updateProjectMeta(d, p.id, { name: '看客改名' }, '看客');
  assert.equal(viewerRename.ok, false);
  assert.equal(viewerRename.status, 403);
  assert.equal(viewerRename.code, 'MEMBER_FORBIDDEN');
  assert.equal(updateProjectMeta(d, p.id, { name: '小编改名' }, '小编').ok, true);
  // editor cannot change members (admin) nor trash (admin)
  assert.equal(updateProjectMeta(d, p.id, { members: [] }, '小编').status, 403);
  assert.equal(trashProject(d, p.id, '小编').status, 403);
  assert.equal(setProjectFavorite(d, p.id, true, '看客').status, 403);
  assert.equal(setProjectFavorite(d, p.id, true, '小编').ok, true);
  assert.equal(trashProject(d, p.id, '老板').ok, true);
});

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, LOOPBACK, () => { const a = srv.address(); srv.close(() => resolve(a.port)); });
    srv.on('error', reject);
  });
}

test('HTTP: actor header enforced on project writes', async () => {
  const dataDir = tmp();
  const port = await getFreePort();
  const proc = spawn(process.execPath, [path.join(REPO_ROOT, 'server/index.mjs')], {
    cwd: REPO_ROOT,
    env: { ...process.env, HOST: LOOPBACK, PORT: String(port), DATA_DIR: dataDir, REELNODE_ACCESS_TOKEN: '', REELNODE_CORS_ORIGIN: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://${LOOPBACK}:${port}`;
  const call = async (method, url, body, actor) => {
    const res = await fetch(`${base}${url}`, {
      method,
      headers: { 'content-type': 'application/json', ...(actor ? { 'x-reelnode-actor': encodeURIComponent(actor) } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  try {
    for (let i = 0; i < 80; i += 1) {
      try { const r = await fetch(`${base}/api/project-center`); if (r.ok) break; } catch (_) {}
      await new Promise((r) => setTimeout(r, 120));
    }
    const created = await call('POST', '/api/project-center/projects', { name: 'HTTP成员项目' });
    assert.equal(created.status, 201, JSON.stringify(created.json).slice(0, 300));
    const id = created.json.project.id;
    const members = [
      { name: 'boss', role: 'owner' }, { name: 'ed', role: 'editor' }, { name: 'vw', role: 'viewer' },
    ];
    assert.equal((await call('PATCH', `/api/project-center/projects/${id}`, { members })).status, 200);
    const viewer = await call('PATCH', `/api/project-center/projects/${id}`, { name: 'x' }, 'vw');
    assert.equal(viewer.status, 403);
    assert.equal(viewer.json.code, 'MEMBER_FORBIDDEN');
    assert.equal((await call('PATCH', `/api/project-center/projects/${id}`, { name: 'ed改名' }, 'ed')).status, 200);
    assert.equal((await call('POST', `/api/project-center/projects/${id}/trash`, {}, 'ed')).status, 403);
    assert.equal((await call('POST', `/api/project-center/projects/${id}/trash`, {}, 'boss')).status, 200);
    // no actor header: local owner, never locked out
    assert.equal((await call('POST', `/api/project-center/projects/${id}/restore`, {})).status, 200);
  } finally {
    proc.kill('SIGTERM');
  }
});
