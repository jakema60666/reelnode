import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';

import {
  KEY_LIGHT_PRESETS,
  RIM_LIGHT_PRESETS,
  KEY_LIGHT_COUNT,
  RIM_LIGHT_COUNT,
  getLightingCatalog,
  validateLightingSelection,
  composeLightingPrompt,
  stripLightingBlock,
  applyLightingToShot,
  clearLightingFromShot,
  computePlotPosition,
} from '../src/core/lightingPresets.js';

import {
  loadLightingPresetsState,
  applyShotLightingPreset,
  clearShotLightingPreset,
  getShotLightingPresets,
} from '../server/lightingPresets.mjs';

function makeTempDir(prefix = 'reelnode-lp-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

test('Q3 catalog: exact 24 key lights and 9 rim lights with unique IDs and full metadata', () => {
  const catalog = getLightingCatalog();
  assert.equal(catalog.keyCount, 24);
  assert.equal(catalog.rimCount, 9);
  assert.equal(KEY_LIGHT_PRESETS.length, KEY_LIGHT_COUNT);
  assert.equal(RIM_LIGHT_PRESETS.length, RIM_LIGHT_COUNT);

  const keyIds = new Set();
  for (const k of KEY_LIGHT_PRESETS) {
    assert.ok(k.id && typeof k.id === 'string', 'key light id');
    assert.ok(!keyIds.has(k.id), `duplicate key light id: ${k.id}`);
    keyIds.add(k.id);
    for (const field of ['name', 'nameEn', 'promptTag', 'promptDesc']) {
      assert.ok(typeof k[field] === 'string' && k[field].trim().length > 0, `${k.id}.${field}`);
    }
    assert.equal(typeof k.azimuthDeg, 'number');
    assert.equal(typeof k.elevationDeg, 'number');
    assert.ok(['soft', 'medium', 'hard'].includes(k.hardness), `${k.id}.hardness`);
    assert.ok(Number.isFinite(k.colorTempK) && k.colorTempK >= 1500 && k.colorTempK <= 12000, `${k.id}.colorTempK`);
  }

  const rimIds = new Set();
  for (const r of RIM_LIGHT_PRESETS) {
    assert.ok(r.id && typeof r.id === 'string', 'rim light id');
    assert.ok(!rimIds.has(r.id), `duplicate rim light id: ${r.id}`);
    rimIds.add(r.id);
    for (const field of ['name', 'nameEn', 'promptTag', 'promptDesc', 'colorHex']) {
      assert.ok(typeof r[field] === 'string' && r[field].trim().length > 0, `${r.id}.${field}`);
    }
    assert.equal(typeof r.azimuthDeg, 'number');
    assert.equal(typeof r.elevationDeg, 'number');
    assert.ok(['soft', 'medium', 'hard'].includes(r.hardness), `${r.id}.hardness`);
    assert.ok(Number.isFinite(r.colorTempK) && r.colorTempK >= 1500 && r.colorTempK <= 12000, `${r.id}.colorTempK`);
  }

  const p0 = computePlotPosition(0, 40, 50, 50);
  assert.equal(p0.x, 50);
  assert.equal(p0.y, 90);
  const p180 = computePlotPosition(180, 40, 50, 50);
  assert.equal(p180.x, 50);
  assert.equal(p180.y, 10);
});

test('Q3 selection: single key, single rim, combo, clear, and invalid ID rejection', () => {
  const base = 'rainy cyberpunk alley, detective holding umbrella';

  // Single key
  const singleKey = composeLightingPrompt(base, { keyLightId: 'key_rembrandt_left', rimLightId: null });
  assert.equal(singleKey.ok, true);
  assert.match(singleKey.composedPrompt, /Rembrandt Left/);
  assert.doesNotMatch(singleKey.composedPrompt, /Rim\(/);

  // Single rim
  const singleRim = composeLightingPrompt(base, { keyLightId: null, rimLightId: 'rim_cool_cyan' });
  assert.equal(singleRim.ok, true);
  assert.doesNotMatch(singleRim.composedPrompt, /Key\(/);
  assert.match(singleRim.composedPrompt, /Cool Cyan Rim/);

  // Combo
  const combo = composeLightingPrompt(base, { keyLightId: 'key_neon_duotone', rimLightId: 'rim_neon_magenta' });
  assert.equal(combo.ok, true);
  assert.match(combo.composedPrompt, /Neon Duotone/);
  assert.match(combo.composedPrompt, /Neon Magenta Rim/);

  // Clear
  const cleared = composeLightingPrompt(combo.composedPrompt, { keyLightId: null, rimLightId: null });
  assert.equal(cleared.ok, true);
  assert.equal(cleared.composedPrompt, base);
  assert.equal(cleared.fragment, '');

  // Invalid IDs
  assert.equal(validateLightingSelection({ keyLightId: 'key_does_not_exist' }).ok, false);
  assert.equal(validateLightingSelection({ rimLightId: 'rim_does_not_exist' }).ok, false);
  assert.equal(composeLightingPrompt(base, { keyLightId: 'bad_id' }).ok, false);
});

test('Q3 prompt composition: idempotent replacement without duplicate stacking or breaking shot fields', () => {
  const baseShot = {
    shotId: 'shot_01',
    prompt: 'detective standing under streetlamp, wet pavement',
    image_prompt: 'still frame: detective under streetlamp, 35mm lens',
    video_prompt: '[0-3s] detective turns head slowly [3-6s] rain intensifies',
    huobaoSegments: [{ startSec: 0, endSec: 3, visual: 'turn head' }],
  };

  const first = applyLightingToShot(baseShot, {
    keyLightId: 'key_low_key_noir',
    rimLightId: 'rim_warm_amber',
  });
  assert.equal(first.ok, true);
  assert.equal((first.shot.composedPrompt.match(/\[\[LIGHTING:/g) || []).length, 1);
  assert.equal((first.shot.image_prompt.match(/\[\[LIGHTING:/g) || []).length, 1);
  assert.equal((first.shot.video_prompt.match(/\[\[LIGHTING:/g) || []).length, 1);
  assert.deepEqual(first.shot.huobaoSegments, baseShot.huobaoSegments);
  assert.match(first.shot.video_prompt, /\[0-3s\] detective turns head slowly/);

  // Re-apply different preset on already-composed shot -> strictly 1 LIGHTING block
  const second = applyLightingToShot(first.shot, {
    keyLightId: 'key_golden_hour_side',
    rimLightId: 'rim_soft_halo',
  });
  assert.equal(second.ok, true);
  assert.equal((second.shot.composedPrompt.match(/\[\[LIGHTING:/g) || []).length, 1);
  assert.equal((second.shot.image_prompt.match(/\[\[LIGHTING:/g) || []).length, 1);
  assert.equal((second.shot.video_prompt.match(/\[\[LIGHTING:/g) || []).length, 1);
  assert.doesNotMatch(second.shot.composedPrompt, /Low-Key Noir/);
  assert.match(second.shot.composedPrompt, /Golden Hour Side/);
  assert.match(second.shot.composedPrompt, /Soft Halo Backlight/);

  // Clear leaves original prompt intact
  const cleared = clearLightingFromShot(second.shot);
  assert.equal(cleared.ok, true);
  assert.equal(cleared.shot.keyLightId, null);
  assert.equal(cleared.shot.rimLightId, null);
  assert.equal(cleared.shot.composedPrompt, baseShot.prompt);
  assert.equal(stripLightingBlock(second.shot.composedPrompt), baseShot.prompt);
});

test('Q3 server atomic persistence: writes <dataDir>/lighting-presets/<projectId>.json cleanly', () => {
  const dataDir = makeTempDir();
  try {
    const applied = applyShotLightingPreset(dataDir, 'proj_q3', {
      shotId: 'shot_01',
      keyLightId: 'key_butterfly',
      rimLightId: 'rim_back_right',
      basePrompt: 'close-up portrait in studio',
    });
    assert.equal(applied.ok, true);
    assert.equal(applied.shot.keyLightId, 'key_butterfly');
    assert.equal(applied.shot.rimLightId, 'rim_back_right');

    const jsonPath = path.join(dataDir, 'lighting-presets', 'proj_q3.json');
    assert.ok(fs.existsSync(jsonPath), 'persisted JSON file exists');
    const tmpFiles = fs.readdirSync(path.join(dataDir, 'lighting-presets')).filter((f) => f.includes('.tmp.'));
    assert.equal(tmpFiles.length, 0, 'no leftover temp files after atomic rename');

    const loaded = loadLightingPresetsState(dataDir, 'proj_q3');
    assert.equal(loaded.shots.shot_01.keyLightId, 'key_butterfly');
    assert.equal(loaded.shots.shot_01.rimLightId, 'rim_back_right');
    assert.ok(loaded.shots.shot_01.updatedAt);

    const rejected = applyShotLightingPreset(dataDir, 'proj_q3', {
      shotId: 'shot_01',
      keyLightId: 'key_fake',
    });
    assert.equal(rejected.ok, false);

    const cleared = clearShotLightingPreset(dataDir, 'proj_q3', { shotId: 'shot_01' });
    assert.equal(cleared.ok, true);
    assert.equal(cleared.shot.keyLightId, null);
    assert.equal(cleared.shot.rimLightId, null);

    const after = getShotLightingPresets(dataDir, 'proj_q3', 'shot_01');
    assert.equal(after.shot.keyLightId, null);
    assert.equal(after.shot.composedPrompt, 'close-up portrait in studio');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Q3 HTTP API endpoints: catalog, shots, apply, invalid rejection, clear', async () => {
  const dataDir = makeTempDir();
  const port = await getFreePort();
  const child = spawn(process.execPath, ['server/index.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    // Wait for server startup
    let ready = false;
    for (let i = 0; i < 40; i += 1) {
      try {
        const res = await fetch(`${baseUrl}/api/lighting-presets/catalog`);
        if (res.ok) { ready = true; break; }
      } catch (_e) { /* retry */ }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(ready, 'server started and responded to /api/lighting-presets/catalog');

    const catRes = await fetch(`${baseUrl}/api/lighting-presets/catalog`);
    const catData = await catRes.json();
    assert.equal(catRes.status, 200);
    assert.equal(catData.ok, true);
    assert.equal(catData.keyCount, 24);
    assert.equal(catData.rimCount, 9);

    const badRes = await fetch(`${baseUrl}/api/lighting-presets/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'api_p1', shotId: 's1', keyLightId: 'invalid_key' }),
    });
    assert.equal(badRes.status, 400);

    const applyRes = await fetch(`${baseUrl}/api/lighting-presets/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'api_p1',
        shotId: 's1',
        keyLightId: 'key_window_slat_left',
        rimLightId: 'rim_cool_cyan',
        basePrompt: 'noir office interior',
      }),
    });
    const applyData = await applyRes.json();
    assert.equal(applyRes.status, 200);
    assert.equal(applyData.ok, true);
    assert.equal(applyData.shot.keyLightId, 'key_window_slat_left');
    assert.equal(applyData.shot.rimLightId, 'rim_cool_cyan');
    assert.match(applyData.shot.composedPrompt, /Window Slat Left/);
    assert.match(applyData.shot.composedPrompt, /Cool Cyan Rim/);

    const shotsRes = await fetch(`${baseUrl}/api/lighting-presets/shots?projectId=api_p1&shotId=s1`);
    const shotsData = await shotsRes.json();
    assert.equal(shotsRes.status, 200);
    assert.equal(shotsData.shot.keyLightId, 'key_window_slat_left');

    const clearRes = await fetch(`${baseUrl}/api/lighting-presets/clear`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'api_p1', shotId: 's1' }),
    });
    const clearData = await clearRes.json();
    assert.equal(clearRes.status, 200);
    assert.equal(clearData.ok, true);
    assert.equal(clearData.shot.keyLightId, null);
    assert.equal(clearData.shot.composedPrompt, 'noir office interior');
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Q3 frontend static contract: HTML, CSS, JS wiring intact', () => {
  const html = fs.readFileSync('reelnode-mvp.html', 'utf8');
  assert.match(html, /mvp-lighting-presets\.css/);
  assert.match(html, /mvp-lighting-presets\.js/);
  assert.match(html, /id="btnLightingPresets"/);
  assert.match(html, /id="lightingPresetsModal"/);

  const js = fs.readFileSync('canvas/mvp-lighting-presets.js', 'utf8');
  assert.match(js, /reelnode_lighting_presets_v1/);
  assert.match(js, /lpAzimuthDial/);
  assert.match(js, /btnApplyLighting/);
  assert.match(js, /btnClearLighting/);
  assert.match(js, /\/api\/lighting-presets\/apply/);
  assert.match(js, /\/api\/lighting-presets\/clear/);

  const css = fs.readFileSync('canvas/mvp-lighting-presets.css', 'utf8');
  assert.match(css, /#lightingPresetsModal \.rn-lp-dialog/);
  assert.match(css, /\.rn-lp-node-badge/);
});
