import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';

import {
  createEmptyWardrobeState,
  upsertSignatureTraits,
  createOutfit,
  createOutfitVersion,
  rollbackOutfitVersion,
  setActiveOutfit,
  composeWardrobePrompt,
  stripWardrobeBlocks,
  applyWardrobeToShot,
  listOutfitsSummary,
  createDefaultDemoWardrobeState,
} from '../src/core/characterWardrobe.js';

import {
  loadWardrobeState,
  updateCharacterTraits,
  createCharacterOutfit,
  saveCharacterOutfitVersion,
  rollbackCharacterOutfitVersion,
  setActiveCharacterOutfit,
  applyWardrobeShotBinding,
} from '../server/characterWardrobe.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r50-wardrobe-'));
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
      const res = await fetch(`${baseUrl}/api/wardrobe/state?projectId=probe`);
      if (res.ok) return;
    } catch (_) {
      // retry
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('Server did not start in time');
}

test('R50.1 signature traits default to locked and resist silent overwrite', () => {
  let state = createEmptyWardrobeState('proj_traits');
  const r1 = upsertSignatureTraits(
    state,
    'char_a',
    [
      { id: 't_mole', label: '左眼泪痣', category: 'mark', promptTag: '左眼下小巧泪痣' },
      { id: 't_face', label: '清冷骨相', category: 'face', promptTag: '高挺鼻梁与清晰下颌线' },
    ],
    { characterName: '林晚' },
  );
  assert.equal(r1.ok, true);
  assert.equal(r1.character.traits.length, 2);
  assert.equal(r1.character.traits[0].locked, true);
  assert.equal(r1.character.traits[1].locked, true);

  // Attempting to overwrite a locked trait without allowUpdateLocked must be rejected
  const r2 = upsertSignatureTraits(r1.state, 'char_a', [
    { id: 't_mole', label: '右眼泪痣', category: 'mark', promptTag: '被篡改特征' },
  ]);
  assert.equal(r2.ok, true);
  assert.equal(r2.rejected.length, 1);
  assert.equal(r2.character.traits.find((t) => t.id === 't_mole').promptTag, '左眼下小巧泪痣');
});

test('R50.2 multi-outfit CRUD, immutable version history, and audit-preserving rollback', () => {
  let state = createEmptyWardrobeState('proj_ver');
  state = upsertSignatureTraits(state, 'char_a', [
    { id: 't_mole', label: '左眼泪痣', category: 'mark', promptTag: '左眼下泪痣', locked: true },
  ], { characterName: '林晚' }).state;

  const c1 = createOutfit(state, 'char_a', {
    name: '常服',
    clothing: '米白色针织开衫',
    palette: ['#E8E1D5', '#3B4252'],
    note: '初版常服',
  });
  assert.equal(c1.ok, true);
  assert.equal(c1.outfit.currentVersion, 1);
  assert.equal(c1.character.activeOutfitId, c1.outfit.outfitId);

  const c2 = createOutfit(c1.state, 'char_a', {
    name: '雨夜风衣',
    clothing: '卡其灰风衣',
    hair: '黑色中长发',
    palette: ['#6B7280'],
  });
  assert.equal(c2.ok, true);
  assert.equal(listOutfitsSummary(c2.character).length, 2);

  // Save v2 and v3; verify v1 snapshot stays immutable
  const v2 = createOutfitVersion(c2.state, 'char_a', c2.outfit.outfitId, {
    clothing: '深炭灰双排扣风衣',
    accessories: '透明长柄伞',
  }, '深化风衣颜色');
  assert.equal(v2.ok, true);
  assert.equal(v2.outfit.currentVersion, 2);
  assert.equal(v2.outfit.history.length, 2);
  assert.equal(v2.outfit.history[0].fields.clothing, '卡其灰风衣');
  assert.equal(v2.outfit.history[1].fields.clothing, '深炭灰双排扣风衣');

  const v3 = createOutfitVersion(v2.state, 'char_a', c2.outfit.outfitId, {
    clothing: '纯黑皮质长风衣',
  }, '改成皮衣');
  assert.equal(v3.ok, true);
  assert.equal(v3.outfit.history.length, 3);

  // Rollback to v1 MUST create a new revision v4 preserving v1, v2, v3 history
  const rb = rollbackOutfitVersion(v3.state, 'char_a', c2.outfit.outfitId, 1, '回退至初版卡其灰');
  assert.equal(rb.ok, true);
  assert.equal(rb.version.version, 4);
  assert.equal(rb.version.rolledBackFrom, 1);
  assert.equal(rb.outfit.history.length, 4);
  assert.equal(rb.outfit.fields.clothing, '卡其灰风衣');
  assert.equal(rb.outfit.history[1].fields.clothing, '深炭灰双排扣风衣');
  assert.equal(rb.outfit.history[2].fields.clothing, '纯黑皮质长风衣');

  // Set active outfit
  const act = setActiveOutfit(rb.state, 'char_a', c2.outfit.outfitId);
  assert.equal(act.ok, true);
  assert.equal(act.character.activeOutfitId, c2.outfit.outfitId);
  assert.equal(act.activeVersion, 4);
});

test('R50.3 idempotent prompt composition preserves immutable traits and Q3 LIGHTING block', () => {
  const demo = createDefaultDemoWardrobeState('proj_prompt');
  const ch = demo.characters.char_linwan;
  const baseWithLighting = '雨夜霓虹巷口中景镜头，角色回眸 [[LIGHTING: 主光: 伦勃朗光 | 轮廓光: 冷蓝轮廓光]]';

  const trench = ch.outfits.find((o) => o.outfitId === 'outfit_rain_trench');
  const gala = ch.outfits.find((o) => o.outfitId === 'outfit_gala_dress');

  const p1 = composeWardrobePrompt(baseWithLighting, ch, trench, 2);
  assert.match(p1.composedPrompt, /\[\[IDENTITY_LOCK: 林晚 \| .*左眼下方小巧泪痣.*\]\]/);
  assert.match(p1.composedPrompt, /\[\[OUTFIT: 雨夜风衣 v2 \|/);
  assert.match(p1.composedPrompt, /\[\[LIGHTING: 主光: 伦勃朗光 \| 轮廓光: 冷蓝轮廓光\]\]/);

  // Re-composing on already-composed prompt must be idempotent (no duplication)
  const p2 = composeWardrobePrompt(p1.composedPrompt, ch, trench, 2);
  assert.equal(p2.composedPrompt, p1.composedPrompt);
  assert.equal((p2.composedPrompt.match(/\[\[IDENTITY_LOCK:/g) || []).length, 1);
  assert.equal((p2.composedPrompt.match(/\[\[OUTFIT:/g) || []).length, 1);
  assert.equal((p2.composedPrompt.match(/\[\[LIGHTING:/g) || []).length, 1);

  // Switching outfit to gala MUST keep immutable signature traits intact
  const p3 = composeWardrobePrompt(p2.composedPrompt, ch, gala, 1);
  assert.match(p3.composedPrompt, /\[\[IDENTITY_LOCK: 林晚 \| .*左眼下方小巧泪痣.*\]\]/);
  assert.match(p3.composedPrompt, /\[\[OUTFIT: 晚宴礼服 v1 \|/);
  assert.doesNotMatch(p3.composedPrompt, /雨夜风衣 v2/);
  assert.match(p3.composedPrompt, /\[\[LIGHTING: 主光: 伦勃朗光 \| 轮廓光: 冷蓝轮廓光\]\]/);

  // Stripping wardrobe blocks must leave LIGHTING untouched
  const stripped = stripWardrobeBlocks(p3.composedPrompt);
  assert.doesNotMatch(stripped, /\[\[IDENTITY_LOCK:/);
  assert.doesNotMatch(stripped, /\[\[OUTFIT:/);
  assert.match(stripped, /雨夜霓虹巷口中景镜头，角色回眸/);
  assert.match(stripped, /\[\[LIGHTING: 主光: 伦勃朗光 \| 轮廓光: 冷蓝轮廓光\]\]/);
});

test('R50.4 applyWardrobeToShot binds shotId and preserves existing shot prompt fields', () => {
  const demo = createDefaultDemoWardrobeState('proj_shot');
  const existingShot = {
    id: 'shot_02',
    image_prompt: '咖啡馆内双人对话 [[LIGHTING: 主光: 蝶形光]]',
    video_prompt: '慢推镜头，女主抬眸 [[LIGHTING: 主光: 蝶形光]]',
  };
  const out = applyWardrobeToShot(demo, {
    shotId: 'shot_02',
    characterId: 'char_linwan',
    outfitId: 'outfit_daily',
    version: 1,
    existingShot,
  });
  assert.equal(out.ok, true);
  assert.equal(out.binding.shotId, 'shot_02');
  assert.equal(out.binding.outfitName, '常服');
  assert.match(out.shot.image_prompt, /\[\[IDENTITY_LOCK: 林晚/);
  assert.match(out.shot.image_prompt, /\[\[OUTFIT: 常服 v1/);
  assert.match(out.shot.image_prompt, /\[\[LIGHTING: 主光: 蝶形光\]\]/);
  assert.match(out.shot.video_prompt, /\[\[LIGHTING: 主光: 蝶形光\]\]/);
});

test('R50.5 atomic server persistence and live HTTP /api/wardrobe/* endpoints', async () => {
  const dataDir = makeTempDir();
  const projectId = 'r50_api_proj';

  // Direct service layer persistence
  const tOut = updateCharacterTraits(dataDir, projectId, {
    characterId: 'char_linwan',
    characterName: '林晚',
    traits: [{ id: 't_mole', label: '左眼泪痣', category: 'mark', promptTag: '左眼泪痣', locked: true }],
  });
  assert.equal(tOut.ok, true);

  const oOut = createCharacterOutfit(dataDir, projectId, {
    characterId: 'char_linwan',
    name: '风衣造型',
    clothing: '灰风衣',
  });
  assert.equal(oOut.ok, true);

  const vOut = saveCharacterOutfitVersion(dataDir, projectId, {
    characterId: 'char_linwan',
    outfitId: oOut.outfit.outfitId,
    fields: { clothing: '深灰防水风衣' },
    note: '加深防水质感',
  });
  assert.equal(vOut.ok, true);
  assert.equal(vOut.version.version, 2);

  const rbOut = rollbackCharacterOutfitVersion(dataDir, projectId, {
    characterId: 'char_linwan',
    outfitId: oOut.outfit.outfitId,
    targetVersion: 1,
  });
  assert.equal(rbOut.ok, true);
  assert.equal(rbOut.version.version, 3);
  assert.equal(rbOut.version.rolledBackFrom, 1);

  const actOut = setActiveCharacterOutfit(dataDir, projectId, {
    characterId: 'char_linwan',
    outfitId: oOut.outfit.outfitId,
    version: 3,
  });
  assert.equal(actOut.ok, true);

  const bindOut = applyWardrobeShotBinding(dataDir, projectId, {
    shotId: 'shot_99',
    characterId: 'char_linwan',
    outfitId: oOut.outfit.outfitId,
    version: 3,
    basePrompt: '街角特写 [[LIGHTING: 主光: 伦勃朗光]]',
  });
  assert.equal(bindOut.ok, true);
  assert.match(bindOut.composedPrompt, /\[\[IDENTITY_LOCK: 林晚 \| 左眼泪痣\]\]/);
  assert.match(bindOut.composedPrompt, /\[\[LIGHTING: 主光: 伦勃朗光\]\]/);

  // Verify atomic file exists on disk with no leftover .tmp files
  const storeDir = path.join(dataDir, 'character-wardrobe');
  const files = fs.readdirSync(storeDir);
  assert.deepEqual(files, [`${projectId}.json`]);
  const reloaded = loadWardrobeState(dataDir, projectId);
  assert.equal(reloaded.shotBindings.shot_99.version, 3);

  // Live HTTP server integration test
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server/index.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir },
    stdio: 'ignore',
  });

  try {
    await waitForServer(baseUrl);
    const resState = await fetch(`${baseUrl}/api/wardrobe/state?projectId=${projectId}`);
    assert.equal(resState.status, 200);
    const stateJson = await resState.json();
    assert.equal(stateJson.ok, true);
    assert.equal(stateJson.characters.char_linwan.outfits[0].history.length, 3);

    const resVer = await fetch(`${baseUrl}/api/wardrobe/outfits/version`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId,
        characterId: 'char_linwan',
        outfitId: oOut.outfit.outfitId,
        fields: { clothing: '炭黑双排扣风衣' },
        note: 'HTTP API v4',
      }),
    });
    assert.equal(resVer.status, 200);
    const verJson = await resVer.json();
    assert.equal(verJson.version.version, 4);
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('R50.6 frontend static contract for reelnode-mvp.html and wardrobe assets', () => {
  const html = fs.readFileSync('reelnode-mvp.html', 'utf8');
  const css = fs.readFileSync('canvas/mvp-character-wardrobe.css', 'utf8');
  const js = fs.readFileSync('canvas/mvp-character-wardrobe.js', 'utf8');

  assert.match(html, /id="btnCharacterWardrobe"/);
  assert.match(html, /id="characterWardrobeModal"/);
  assert.match(html, /mvp-character-wardrobe\.css/);
  assert.match(html, /mvp-character-wardrobe\.js/);

  assert.match(css, /#characterWardrobeModal \.cw-modal/);
  assert.match(css, /overflow-x:\s*hidden/);

  assert.match(js, /localStorage/);
  assert.match(js, /\/api\/wardrobe\/state/);
  assert.match(js, /\/api\/wardrobe\/outfits\/rollback/);
  assert.match(js, /\[\[IDENTITY_LOCK:/);
  assert.match(js, /\[\[OUTFIT:/);
  assert.match(js, /\[\[LIGHTING:/);
  assert.match(js, /window\.ReelNodeWardrobe/);
});
