import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';

import {
  BUILTIN_STYLE_PACKS,
  validateStylePackInput,
  getAllStylePacks,
  getStylePackById,
  stripStylePackBlock,
  composeStylePackPrompt,
  createEmptyStylePacksState,
  saveCustomStylePack,
  applyStylePackToProject,
  applyStylePackToShot,
  clearStylePack,
  resolveEffectiveStylePack,
  extractStoryboardShots,
  moveStoryboardShot,
  applyStoryboardEditToProject,
  setViewModeOrder,
} from '../src/core/stylePacksAndViews.js';

import {
  loadStylePacksState,
  getStylePacksStateResponse,
  createCustomStylePack,
  applyProjectStylePack,
  applyShotStylePack,
  clearStylePackAssignment,
  updateViewModeOrder,
} from '../server/stylePacks.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r51-stylepacks-'));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

async function waitForServer(baseUrl, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/style-packs/state?projectId=probe`);
      if (res.ok) return;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('Server did not start in time');
}

test('R51.1 built-in style preset packs catalog completeness (14 packs, six tracks)', () => {
  assert.ok(BUILTIN_STYLE_PACKS.length >= 12 && BUILTIN_STYLE_PACKS.length <= 24);
  assert.equal(BUILTIN_STYLE_PACKS.length, 14);
  const ids = new Set();
  for (const p of BUILTIN_STYLE_PACKS) {
    assert.ok(p.id && !ids.has(p.id), `duplicate or empty id: ${p.id}`);
    ids.add(p.id);
    assert.ok(p.name && p.nameEn && p.artStyle && p.lightingMood && p.texture);
    assert.ok(p.aspectHint && p.negativePrompt && p.promptTag && p.promptDesc);
    assert.equal(p.isBuiltin, true);
    assert.ok(Array.isArray(p.colorPalette) && p.colorPalette.length >= 4);
    for (const c of p.colorPalette) {
      assert.match(c, /^#[0-9a-f]{6}$/i);
    }
  }
  assert.equal(getStylePackById('neon_cyber_dark')?.name, '霓虹赛博暗调');
  assert.equal(getStylePackById('ink_gongbi_china')?.name, '水墨国风工笔');
});

test('R51.2 custom style pack validation, builtin conflict rejection, and creation', () => {
  const badName = validateStylePackInput({ artStyle: '写实' });
  assert.equal(badName.ok, false);
  assert.equal(badName.code, 'MISSING_NAME');

  const badHex = validateStylePackInput({
    name: '坏色板',
    artStyle: '写实',
    colorPalette: ['#0f172a', 'not-a-hex'],
  });
  assert.equal(badHex.ok, false);
  assert.equal(badHex.code, 'INVALID_COLOR');

  const conflict = validateStylePackInput({
    id: 'neon_cyber_dark',
    name: '冲突包',
    artStyle: '写实',
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, 'BUILTIN_ID_CONFLICT');

  let state = createEmptyStylePacksState('proj_custom');
  const saved = saveCustomStylePack(state, {
    name: '暮蓝雨巷',
    artStyle: '低饱和电影写实',
    colorPalette: '#0f172a, #1e3a8a, #38bdf8, #f59e0b',
    lightingMood: '冷暖对冲逆光',
    texture: '35mm 细颗粒',
    aspectHint: '2.39:1',
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.pack.isBuiltin, false);
  assert.equal(saved.pack.colorPalette.length, 4);
  assert.equal(getAllStylePacks(saved.state.customPacks).length, 15);
});

test('R51.3 idempotent [[STYLE_PACK: ...]] composition coexists with Q3/Q4 markers', () => {
  const baseWithQ3Q4 =
    '雨夜追击特写, [[IDENTITY_LOCK: 左眼泪痣; 利落短发]], [[OUTFIT: 黑色风衣 v2]], [[LIGHTING: key=rembrandt_left; rim=cyan_back]]';

  const first = composeStylePackPrompt(baseWithQ3Q4, 'retro_hk_film');
  assert.equal(first.ok, true);
  assert.match(first.composedPrompt, /\[\[STYLE_PACK:/);
  assert.match(first.composedPrompt, /\[\[LIGHTING: key=rembrandt_left; rim=cyan_back\]\]/);
  assert.match(first.composedPrompt, /\[\[IDENTITY_LOCK: 左眼泪痣; 利落短发\]\]/);
  assert.match(first.composedPrompt, /\[\[OUTFIT: 黑色风衣 v2\]\]/);

  // Re-applying same or different pack must be idempotent (exactly 1 STYLE_PACK block)
  const second = composeStylePackPrompt(first.composedPrompt, 'retro_hk_film');
  assert.equal(second.composedPrompt, first.composedPrompt);
  const replaced = composeStylePackPrompt(first.composedPrompt, 'shinkai_clear_anime');
  const matches = replaced.composedPrompt.match(/\[\[STYLE_PACK:/g) || [];
  assert.equal(matches.length, 1);
  assert.match(replaced.composedPrompt, /id=shinkai_clear_anime/);
  assert.match(replaced.composedPrompt, /\[\[LIGHTING:/);
  assert.match(replaced.composedPrompt, /\[\[IDENTITY_LOCK:/);
  assert.match(replaced.composedPrompt, /\[\[OUTFIT:/);

  const stripped = stripStylePackBlock(replaced.composedPrompt);
  assert.doesNotMatch(stripped, /\[\[STYLE_PACK:/);
  assert.match(stripped, /\[\[LIGHTING:/);
  assert.match(stripped, /\[\[IDENTITY_LOCK:/);
  assert.match(stripped, /\[\[OUTFIT:/);
});

test('R51.4 project-level vs per-shot style override and clear semantics', () => {
  let state = createEmptyStylePacksState('proj_scope');
  const projRes = applyStylePackToProject(state, 'neon_cyber_dark', '天台对峙');
  assert.equal(projRes.ok, true);
  state = projRes.state;
  assert.equal(resolveEffectiveStylePack(state, 'shot_1').source, 'project');
  assert.equal(resolveEffectiveStylePack(state, 'shot_1').pack.id, 'neon_cyber_dark');

  const shotRes = applyStylePackToShot(state, 'shot_1', 'warm_gold_storybook', '回忆画面');
  assert.equal(shotRes.ok, true);
  state = shotRes.state;
  assert.equal(resolveEffectiveStylePack(state, 'shot_1').source, 'shot');
  assert.equal(resolveEffectiveStylePack(state, 'shot_1').pack.id, 'warm_gold_storybook');
  assert.equal(resolveEffectiveStylePack(state, 'shot_2').pack.id, 'neon_cyber_dark');

  const clearShot = clearStylePack(state, { scope: 'shot', shotId: 'shot_1' });
  assert.equal(clearShot.ok, true);
  state = clearShot.state;
  assert.equal(resolveEffectiveStylePack(state, 'shot_1').source, 'project');

  const clearProj = clearStylePack(state, { scope: 'project' });
  assert.equal(clearProj.ok, true);
  assert.equal(resolveEffectiveStylePack(clearProj.state, 'shot_1').source, 'none');
});

test('R51.5 Storyboard ↔ Canvas same-source adapter preserves coordinates, edges, and edits', () => {
  const project = {
    nodes: [
      { id: 'n1', type: 'script', x: 120, y: 240, title: '开场雨夜', data: { text: '林晚奔跑', shotSize: 'LS' } },
      { id: 'n2', type: 'script', x: 820, y: 260, title: '街角回眸', data: { text: '灯光扫过', shotSize: 'CU' } },
      { id: 'n3', type: 'image', x: 1500, y: 260, title: '参考图', data: {} },
    ],
    edges: [
      { id: 'e1', from: 'n1', to: 'n2' },
      { id: 'e2', from: 'n2', to: 'n3' },
    ],
  };

  let shots = extractStoryboardShots(project);
  assert.equal(shots.length, 2);
  assert.equal(shots[0].id, 'n1');
  assert.equal(shots[1].id, 'n2');

  shots = moveStoryboardShot(shots, 'n2', 'up');
  assert.equal(shots[0].id, 'n2');
  assert.equal(shots[0].shotIndex, 1);
  assert.equal(shots[1].id, 'n1');

  const orderState = setViewModeOrder(createEmptyStylePacksState('proj_dv'), shots.map((s) => s.id));
  assert.equal(orderState.ok, true);
  const reloaded = extractStoryboardShots(project, orderState.order);
  assert.equal(reloaded[0].id, 'n2');

  const edited = applyStoryboardEditToProject(project, 'n1', {
    title: '开场暴雨霓虹',
    dialogue: '她突然停下脚步',
    shotSize: 'MS',
  });
  assert.equal(edited.ok, true);
  const n1 = edited.project.nodes.find((n) => n.id === 'n1');
  assert.equal(n1.x, 120);
  assert.equal(n1.y, 240);
  assert.equal(n1.title, '开场暴雨霓虹');
  assert.equal(n1.data.text, '她突然停下脚步');
  assert.equal(n1.data.shotSize, 'MS');
  assert.equal(edited.project.edges.length, 2);
  assert.equal(edited.project.nodes.length, 3);
});

test('R51.6 server atomic persistence & HTTP API endpoints with isolated DATA_DIR', async () => {
  const tmpDir = makeTempDir();
  const projectId = 'q5_http_proj';

  // Unit-level persistence checks
  const c1 = createCustomStylePack(tmpDir, projectId, {
    name: '冷钢赛博',
    artStyle: '硬表面科幻',
    colorPalette: ['#0b1020', '#1d4ed8', '#38bdf8', '#94a3b8'],
  });
  assert.equal(c1.ok, true);
  assert.equal(applyProjectStylePack(tmpDir, projectId, { packId: c1.pack.id, basePrompt: '机甲出舱' }).ok, true);
  assert.equal(applyShotStylePack(tmpDir, projectId, { shotId: 's1', packId: 'bw_noir_detective', basePrompt: '特写' }).ok, true);
  assert.equal(updateViewModeOrder(tmpDir, projectId, { order: ['s2', 's1'] }).ok, true);

  const loaded = loadStylePacksState(tmpDir, projectId);
  assert.equal(loaded.projectStylePackId, c1.pack.id);
  assert.equal(loaded.shotOverrides.s1.stylePackId, 'bw_noir_detective');
  assert.deepEqual(loaded.viewOrder, ['s2', 's1']);
  assert.equal(getStylePacksStateResponse(tmpDir, projectId).builtinCount, 14);

  // Spawn real HTTP server with isolated DATA_DIR
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), DATA_DIR: tmpDir, HOST: '127.0.0.1' },
    stdio: 'ignore',
  });

  try {
    await waitForServer(baseUrl);
    const getRes = await fetch(`${baseUrl}/api/style-packs/state?projectId=${projectId}`);
    assert.equal(getRes.status, 200);
    const stateJson = await getRes.json();
    assert.equal(stateJson.ok, true);
    assert.equal(stateJson.builtinCount, 14);
    assert.equal(stateJson.customCount, 1);

    const postCustom = await fetch(`${baseUrl}/api/style-packs/custom`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, name: 'HTTP测试风格', artStyle: '厚涂插画', colorPalette: ['#111111', '#ff5500'] }),
    });
    assert.equal(postCustom.status, 200);
    const customJson = await postCustom.json();
    assert.equal(customJson.ok, true);

    const postProj = await fetch(`${baseUrl}/api/style-packs/apply-project`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, packId: 'pixar_3d_render', basePrompt: '街景 [[LIGHTING: key=soft]]' }),
    });
    const projJson = await postProj.json();
    assert.equal(projJson.ok, true);
    assert.match(projJson.composedPrompt, /\[\[STYLE_PACK:/);
    assert.match(projJson.composedPrompt, /\[\[LIGHTING: key=soft\]\]/);

    const postOrder = await fetch(`${baseUrl}/api/view-mode/order`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, order: ['n3', 'n1', 'n2'] }),
    });
    const orderJson = await postOrder.json();
    assert.equal(orderJson.ok, true);
    assert.deepEqual(orderJson.viewOrder, ['n3', 'n1', 'n2']);

    const postClear = await fetch(`${baseUrl}/api/style-packs/clear`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, scope: 'shot', shotId: 's1' }),
    });
    const clearJson = await postClear.json();
    assert.equal(clearJson.ok, true);
    assert.equal(clearJson.shotOverrides.s1, undefined);
  } finally {
    proc.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('R51.7 static contract: reelnode-mvp.html & frontend assets wired properly', () => {
  const html = fs.readFileSync('reelnode-mvp.html', 'utf8');
  assert.match(html, /mvp-dual-view-style\.css/);
  assert.match(html, /mvp-dual-view-style\.js/);
  assert.match(html, /id="btnViewCanvas"/);
  assert.match(html, /id="btnViewStoryboard"/);
  assert.match(html, /id="storyboardView"/);
  assert.match(html, /id="btnStylePacks"/);
  assert.match(html, /id="stylePacksModal"/);

  const serverSrc = fs.readFileSync('server/index.mjs', 'utf8');
  assert.match(serverSrc, /\/api\/style-packs\/state/);
  assert.match(serverSrc, /\/api\/style-packs\/custom/);
  assert.match(serverSrc, /\/api\/style-packs\/apply-project/);
  assert.match(serverSrc, /\/api\/style-packs\/apply-shot/);
  assert.match(serverSrc, /\/api\/style-packs\/clear/);
  assert.match(serverSrc, /\/api\/view-mode\/order/);

  // Ensure existing Q3/Q4 routes remain intact
  assert.match(serverSrc, /\/api\/lighting-presets\/catalog/);
  assert.match(serverSrc, /\/api\/wardrobe\/state/);

  // CI workflow exists (added in PR #49)
  assert.equal(fs.existsSync('.github/workflows/ci-and-release.yml'), true);
});
