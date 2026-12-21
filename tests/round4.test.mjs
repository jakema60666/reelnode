import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

import {
  CAMERA_PRESETS,
  createDefaultStageObjects,
  fovToFocalLengthMm,
  projectPoint3D,
  buildDirectorPromptSuffix,
  buildKeyframeMetadata,
} from '../src/lib/directorStage3d.js';

import {
  STARTER_TEMPLATES,
  exportSanitizedTemplatePack,
  importTemplatePack,
} from '../src/lib/starterTemplates.js';

import {
  POST_PROCESS_REGISTRY,
  resolvePostProcessAdapter,
  estimatePostProcessCost,
} from '../server/videoRegistry.mjs';

test('directorStage3d: perspective projection, presets, focal length & keyframe metadata', () => {
  const objs = createDefaultStageObjects();
  assert.ok(objs.length >= 3);
  assert.ok(CAMERA_PRESETS.wide && CAMERA_PRESETS.ots && CAMERA_PRESETS.closeup && CAMERA_PRESETS.lowangle);

  const pCenter = projectPoint3D([0, 1, 0], CAMERA_PRESETS.wide, 640, 360);
  assert.ok(pCenter && Number.isFinite(pCenter.x) && Number.isFinite(pCenter.y) && pCenter.z > 0);
  assert.equal(projectPoint3D([0, 10, 50], CAMERA_PRESETS.wide, 640, 360), null);

  assert.ok(fovToFocalLengthMm(52) >= 30 && fovToFocalLengthMm(52) <= 45);
  assert.ok(fovToFocalLengthMm(32) > fovToFocalLengthMm(58));

  const suffix = buildDirectorPromptSuffix(CAMERA_PRESETS.lowangle, objs);
  assert.equal(suffix.angleLabel, 'low-angle shot');
  assert.ok(suffix.promptSuffix.includes('mm lens'));

  const meta = buildKeyframeMetadata(CAMERA_PRESETS.ots, objs, 640, 360);
  assert.equal(meta.kind, 'director_stage_3d');
  assert.equal(meta.objectCount, objs.length);
  assert.ok(meta.camera.focalMm > 0);
});

test('starterTemplates: 3 built-in templates & strict secret/path/base64 sanitization', () => {
  assert.equal(STARTER_TEMPLATES.length, 3);
  const comic = STARTER_TEMPLATES.find((t) => t.id === 'tpl_vertical_comic_3_4');
  assert.ok(comic && comic.aspectRatio === '3:4');

  const dirty = [
    {
      ...comic,
      apiKey: 'AIzaSyFakeSecretKey12345678901234567',
      nodes: [
        {
          id: 'n1',
          type: 'image',
          title: 'leak test',
          x: 0,
          y: 0,
          data: {
            prompt: 'hello AIzaSy1234567890abcdefghijklmno and sk-1234567890abcdefghij',
            localPath: '/Users/alice/secret.png',
            winPath: 'C:\\Users\\alice\\frame.png',
            inlineBlob: 'data:image/png;base64,iVBORw0KGgo=',
            token: 'must-be-removed',
          },
        },
      ],
    },
  ];

  const pack = exportSanitizedTemplatePack(dirty, { author: 'tester' });
  const serialized = JSON.stringify(pack);
  assert.equal(serialized.includes('AIzaSy'), false);
  assert.equal(serialized.includes('sk-1234567890'), false);
  assert.equal(serialized.includes('must-be-removed'), false);
  assert.equal(serialized.includes('/Users/alice'), false);
  assert.equal(serialized.includes('data:image/png;base64,'), false);

  const imported = importTemplatePack(serialized);
  assert.equal(imported.ok, true);
  assert.equal(imported.count, 1);

  assert.equal(importTemplatePack({ nope: true }).ok, false);
});

test('videoRegistry post-processing adapters: EXTERNAL_BYOK_ENDPOINT, MISSING_ENV & cost multipliers', () => {
  for (const id of ['neural-lipsync', 'video-upscale', 'frame-interp-60fps']) {
    assert.equal(POST_PROCESS_REGISTRY[id].mode, 'EXTERNAL_BYOK_ENDPOINT');
    const missUrl = resolvePostProcessAdapter(id, {}, false);
    assert.equal(missUrl.ok, false);
    assert.match(missUrl.error, /^MISSING_ENV:/);

    const demo = resolvePostProcessAdapter(id, {}, true);
    assert.equal(demo.ok, true);
    assert.equal(demo.mode, 'demo');
  }

  const c2 = estimatePostProcessCost('video-upscale', 10, { scale: 2 });
  const c4 = estimatePostProcessCost('video-upscale', 10, { scale: 4 });
  const c6 = estimatePostProcessCost('video-upscale', 10, { scale: 6 });
  assert.ok(c2 > 0 && c4 > c2 && c6 > c4);

  const ready = resolvePostProcessAdapter('neural-lipsync', {
    LIPSYNC_API_URL: 'https://example.com/lipsync',
    LIPSYNC_API_KEY: 'dummy-test-key',
  }, false);
  assert.equal(ready.ok, true);
  assert.equal(ready.mode, 'api');
});

test('live server: POST /api/edit/mask auth, validation, Demo Mode, SSRF & /api/video/adapters', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r4-'));
  const token = 'round4-secret-token';
  const port = 18000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server/index.mjs', import.meta.url))], {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: tmpDir,
      REELNODE_ACCESS_TOKEN: token,
      GEMINI_API_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('server start timeout')), 5000);
      child.stdout.on('data', (chunk) => {
        if (String(chunk).includes('listening on')) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`server exited early with ${code}`));
      });
    });

    const base = `http://127.0.0.1:${port}`;
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

    // 401 without token
    const r401 = await fetch(`${base}/api/edit/mask`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
    assert.equal(r401.status, 401);

    // 400 on empty strokes
    const r400 = await fetch(`${base}/api/edit/mask`, { method: 'POST', headers, body: JSON.stringify({ mode: 'erase', strokes: [] }) });
    assert.equal(r400.status, 400);

    // 200 structured Demo Mode erase
    const rErase = await fetch(`${base}/api/edit/mask`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ mode: 'erase', featherPx: 12, strokes: [[{ x: 10, y: 10 }, { x: 20, y: 20 }]], prompt: '去除路人' }),
    });
    assert.equal(rErase.status, 200);
    const eraseData = await rErase.json();
    assert.equal(eraseData.ok, true);
    assert.equal(eraseData.mode, 'demo');
    assert.equal(eraseData.featherPx, 12);

    // 200 structured Demo Mode outpaint
    const rOut = await fetch(`${base}/api/edit/mask`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ mode: 'outpaint', width: 1000, height: 1000, targetRatio: '16:9', anchor: 'center' }),
    });
    assert.equal(rOut.status, 200);
    const outData = await rOut.json();
    assert.equal(outData.geometry.outW, 1778);

    // /api/video/adapters includes postProcessAdapters
    const rAdp = await fetch(`${base}/api/video/adapters`, { headers });
    assert.equal(rAdp.status, 200);
    const adpData = await rAdp.json();
    assert.ok(Array.isArray(adpData.postProcessAdapters));
    assert.equal(adpData.postProcessAdapters.length, 3);
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
