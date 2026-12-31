import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';

import {
  BUILTIN_STYLE_PACKS,
  STYLE_TRACKS,
  STYLE_SLOT_KEYS,
  DEFAULT_STYLE_PACK_ID,
  validateStylePackRanges,
  checkShotLightingAgainstPack,
  validateStylePackInput,
  injectStyleIntoPrompt,
  stripStyleInjection,
  getStylePackById,
} from '../src/core/stylePacksAndViews.js';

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

async function waitForServer(baseUrl) {
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(`${baseUrl}/api/style-packs/state?projectId=probe`);
      if (res.ok) return;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('server did not start');
}

test('R107.1 laoli card structure: six tracks, 7 slots, parseable ranges, manju packs complete', () => {
  assert.equal(BUILTIN_STYLE_PACKS.length, 14);
  assert.equal(STYLE_TRACKS.length, 6);
  for (const track of STYLE_TRACKS) {
    assert.ok(BUILTIN_STYLE_PACKS.some((p) => p.track === track.id), `track ${track.id} has packs`);
  }
  const manju = BUILTIN_STYLE_PACKS.filter((p) => p.track === 'manju').map((p) => p.id);
  for (const id of ['guoman_3d_default', 'guoman_2d_handdrawn', 'hanman_polished', 'manju_3d_dark_cinematic']) {
    assert.ok(manju.includes(id), `manju pack ${id}`);
  }
  assert.equal(DEFAULT_STYLE_PACK_ID, 'guoman_3d_default');
  for (const pack of BUILTIN_STYLE_PACKS) {
    for (const key of STYLE_SLOT_KEYS) assert.ok(pack.slots[key], `${pack.id} slot ${key}`);
    assert.equal(validateStylePackRanges(pack).ok, true, `${pack.id} ranges legal`);
    assert.ok(pack.version >= 1 && Array.isArray(pack.palettePreview));
  }
});

test('R107.2 range gate: illegal pack range = error, shot lighting out of range = warning', () => {
  const bad = validateStylePackInput({
    name: '坏区间包', artStyle: '测试',
    ranges: { lightRatio: [9, 2], colorTempK: [4000, 6000], saturation: [0.3, 0.7] },
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'INVALID_STYLE_RANGE');

  const pack = getStylePackById('guoman_3d_default');
  const warnings = checkShotLightingAgainstPack(pack, {
    lightRatio: '1:9', colorTempK: '3000K', saturation: '90%',
  });
  assert.equal(warnings.length, 3);
  assert.ok(warnings.every((w) => w.code === 'STYLE_LIGHTING_OUT_OF_RANGE' && w.level === 'warning'));
  assert.equal(checkShotLightingAgainstPack(pack, { lightRatio: '1:4', colorTempK: 5000, saturation: 0.6 }).length, 0);
});

test('R107.3 injection shape: head+tail+negative, video with refs short anchor only', () => {
  const pack = getStylePackById('hanman_polished');
  const img = injectStyleIntoPrompt('少女回眸', pack, { kind: 'image' });
  assert.ok(img.prompt.startsWith('【画风·最高优先级】韩漫精修厚涂'));
  assert.match(img.prompt, /【画风重申】/);
  assert.match(img.prompt, /Negative prompt: .*rough sketch/);
  assert.equal(stripStyleInjection(img.prompt), '少女回眸');

  const vidRef = injectStyleIntoPrompt('少女转身', pack, { kind: 'video', hasReferences: true });
  assert.match(vidRef.prompt, /【画风锚】/);
  assert.doesNotMatch(vidRef.prompt, /成像底层/);
  const vidNoRef = injectStyleIntoPrompt('少女转身', pack, { kind: 'video', hasReferences: false });
  assert.match(vidNoRef.prompt, /【画风·最高优先级】/);
  assert.match(vidNoRef.prompt, /成像底层/);
});

test('R107.4 real HTTP: dispatch injection, clean saved body, unselected warning, style_changed stale', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r107-'));
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), DATA_DIR: tmpDir, HOST: '127.0.0.1' },
    stdio: 'ignore',
  });
  const post = async (route, body) => {
    const res = await fetch(`${base}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  };
  try {
    await waitForServer(base);
    const projectId = 'r107_proj';

    // 未选风格：默认漫剧包兜底 + warning
    const unselected = await post('/api/bridge/dispatch', {
      projectId, nodeId: 'n_unselected', targetId: 't_unselected',
      assetKind: 'character', kind: 'image', prompt: '角色卡：少女正面全身',
    });
    assert.equal(unselected.json.ok, true, JSON.stringify(unselected.json));
    assert.equal(unselected.json.stylePackId, 'guoman_3d_default');
    assert.ok(unselected.json.warnings.some((w) => w.code === 'STYLE_PACK_NOT_SELECTED'));
    assert.match(unselected.json.finalPrompt, /【画风·最高优先级】国漫3D默认/);
    assert.equal(unselected.json.rawPrompt, '角色卡：少女正面全身');
    assert.doesNotMatch(unselected.json.job.savedPrompt, /画风·最高优先级/);

    // 选韩漫包（保存正文干净）
    const applied = await post('/api/style-packs/apply-project', {
      projectId, packId: 'hanman_polished', basePrompt: '桥上少女',
    });
    assert.equal(applied.json.ok, true);
    assert.equal(applied.json.savedPrompt, '桥上少女');
    const savedState = JSON.parse(fs.readFileSync(
      path.join(tmpDir, 'style-packs', `${projectId}.json`), 'utf8',
    ));
    assert.doesNotMatch(JSON.stringify(savedState), /画风·最高优先级|STYLE_PACK:/);

    // 四类派发：角色卡/场景卡/首帧全文，视频带参考短锚，视频无参考全文
    const cases = [
      { nodeId: 'n_char', assetKind: 'character', kind: 'image', prompt: '角色卡正文', full: true },
      { nodeId: 'n_scene', assetKind: 'scene', kind: 'image', prompt: '场景卡正文', full: true },
      { nodeId: 'n_frame', assetKind: 'first_frame', kind: 'image', prompt: '首帧正文', full: true },
      {
        nodeId: 'n_vid_ref', assetKind: 'video', kind: 'video', expectedExt: 'mp4',
        prompt: '视频正文带参考', references: ['ref_char.png'], full: false,
      },
      {
        nodeId: 'n_vid', assetKind: 'video', kind: 'video', expectedExt: 'mp4',
        prompt: '视频正文无参考', full: true,
      },
    ];
    for (const c of cases) {
      const out = await post('/api/bridge/dispatch', {
        projectId, targetId: `t_${c.nodeId}`, shotLighting: { lightRatio: '1:9' }, ...c,
      });
      assert.equal(out.json.ok, true, `${c.nodeId}: ${JSON.stringify(out.json)}`);
      assert.equal(out.json.stylePackId, 'hanman_polished');
      assert.equal(out.json.job.stylePackVersion, 1);
      assert.match(out.json.finalPrompt, /【画风重申】/);
      assert.match(out.json.finalPrompt, /Negative prompt: .*rough sketch/);
      assert.equal(out.json.negativePrompt.includes('rough sketch'), true);
      assert.doesNotMatch(out.json.rawPrompt, /画风/);
      assert.doesNotMatch(out.json.job.savedPrompt, /画风/);
      if (c.full) assert.match(out.json.finalPrompt, /【画风·最高优先级】韩漫精修厚涂/);
      else {
        assert.match(out.json.finalPrompt, /【画风锚】韩漫精修厚涂/);
        assert.doesNotMatch(out.json.finalPrompt, /成像底层/);
      }
      // 镜级光比 1:9 超韩漫区间 [1:2,1:3.5] -> warning 不阻断
      assert.ok(out.json.warnings.some((w) => w.code === 'STYLE_LIGHTING_OUT_OF_RANGE'), c.nodeId);
    }

    // 换风格 -> 旧产物标 style_changed，不自动重生
    const switched = await post('/api/style-packs/apply-project', {
      projectId, packId: 'guoman_2d_handdrawn', basePrompt: '桥上少女',
    });
    assert.equal(switched.json.ok, true);
    const jobsRes = await fetch(`${base}/api/bridge/jobs?projectId=${projectId}`);
    const jobsJson = await jobsRes.json();
    assert.equal(jobsJson.ok, true);
    assert.ok(jobsJson.staleStyleCount >= 5, `stale=${jobsJson.staleStyleCount}`);
    const stale = jobsJson.jobs.filter((j) => j.style_changed);
    assert.ok(stale.length >= 5);
    assert.ok(stale.every((j) => j.needsRegeneration === true && j.autoRegenerate === false));
    assert.ok(stale.every((j) => j.currentStylePackId === 'guoman_2d_handdrawn'));

    // 非法区间自定义包 HTTP error
    const badCustom = await post('/api/style-packs/custom', {
      projectId, name: '坏区间', artStyle: '测试',
      ranges: { lightRatio: [9, 2], colorTempK: [4000, 6000], saturation: [0.3, 0.7] },
    });
    assert.equal(badCustom.status, 400);
    assert.equal(badCustom.json.code, 'INVALID_STYLE_RANGE');
  } finally {
    proc.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
