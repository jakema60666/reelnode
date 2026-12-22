import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  registerAsset,
  listAssets,
  markAssetUsed,
  removeAsset,
  formatSrt,
  formatVtt,
  exportSceneEditingPackage,
  createAssetPoolMcpHandlers,
} from '../server/assetPool.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');

function makeTempDir(prefix = 'reelnode-r15-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeTinyPng() {
  return Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
    0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
    0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
    0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d,
    0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
    0x44, 0xae, 0x42, 0x60, 0x82,
  ]);
}

test('asset pool register/list/mark-used protection blocks delete with 409 ASSET_IN_USE unless force', () => {
  const dataDir = makeTempDir();
  const projectId = 'ep15_pool';
  const mediaDir = path.join(dataDir, 'projects', projectId, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  try {
    fs.writeFileSync(path.join(mediaDir, 'hero.png'), makeTinyPng());

    const r1 = registerAsset(dataDir, projectId, {
      id: 'hero_anchor',
      kind: 'image',
      label: 'Hero Anchor',
      sceneId: 'scene-01',
      shotId: 'shot_01',
      path: 'media/hero.png',
      tags: ['hero', 'anchor'],
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.status, 201);
    assert.equal(r1.revision, 1);
    assert.equal(r1.asset.protected, false);
    assert.equal(r1.asset.sha256.length, 64);

    // Filter list
    const filtered = listAssets(dataDir, projectId, { kind: 'image', tag: 'hero' });
    assert.equal(filtered.ok, true);
    assert.equal(filtered.count, 1);
    assert.equal(filtered.revision, 1);

    // Mark used by canvas node -> becomes protected
    const used = markAssetUsed(dataDir, projectId, 'hero_anchor', 'node_shot_01');
    assert.equal(used.ok, true);
    assert.equal(used.revision, 2);
    assert.equal(used.asset.protected, true);
    assert.equal(used.asset.refCount, 1);

    // Delete without force -> 409 ASSET_IN_USE
    const blocked = removeAsset(dataDir, projectId, 'hero_anchor');
    assert.equal(blocked.ok, false);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.error, 'ASSET_IN_USE');
    assert.equal(blocked.currentRevision, 2);

    // Delete with force -> succeeds
    const forced = removeAsset(dataDir, projectId, 'hero_anchor', { force: true });
    assert.equal(forced.ok, true);
    assert.equal(forced.forced, true);
    assert.equal(forced.revision, 3);
    assert.equal(listAssets(dataDir, projectId).count, 0);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('optimistic concurrency expectedRevision rejects stale writes with 409 REVISION_CONFLICT', () => {
  const dataDir = makeTempDir();
  const projectId = 'ep15_rev';
  try {
    const r1 = registerAsset(dataDir, projectId, { id: 'a1', kind: 'image', path: 'a1.png' }, { expectedRevision: 0 });
    assert.equal(r1.ok, true);
    assert.equal(r1.revision, 1);

    const staleReg = registerAsset(dataDir, projectId, { id: 'a2', kind: 'image', path: 'a2.png' }, { expectedRevision: 0 });
    assert.equal(staleReg.ok, false);
    assert.equal(staleReg.status, 409);
    assert.equal(staleReg.error, 'REVISION_CONFLICT');
    assert.equal(staleReg.currentRevision, 1);

    const staleUse = markAssetUsed(dataDir, projectId, 'a1', 'n1', { expectedRevision: 0 });
    assert.equal(staleUse.ok, false);
    assert.equal(staleUse.status, 409);
    assert.equal(staleUse.error, 'REVISION_CONFLICT');

    const okUse = markAssetUsed(dataDir, projectId, 'a1', 'n1', { expectedRevision: 1 });
    assert.equal(okUse.ok, true);
    assert.equal(okUse.revision, 2);

    const staleDel = removeAsset(dataDir, projectId, 'a1', { expectedRevision: 1, force: true });
    assert.equal(staleDel.ok, false);
    assert.equal(staleDel.status, 409);
    assert.equal(staleDel.error, 'REVISION_CONFLICT');
    assert.equal(staleDel.currentRevision, 2);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('formatSrt and formatVtt produce deterministic timestamps, clamp durations, and strip CR/LF injection', () => {
  const captions = [
    { startSec: -2, endSec: -1, speaker: 'Lin', text: 'First\r\nline injected' },
    { startSec: 1.5, endSec: 3.25, text: 'Second cue' },
    { startSec: 3.25, endSec: 3.0, text: 'Clamped end' },
    { startSec: 4, endSec: 5, text: '   ' }, // blank skipped
  ];

  const srt = formatSrt(captions);
  assert.match(srt, /^1\n00:00:00,000 --> 00:00:00,100\nLin: First line injected\n\n/);
  assert.match(srt, /2\n00:00:01,500 --> 00:00:03,250\nSecond cue\n\n/);
  assert.match(srt, /3\n00:00:03,250 --> 00:00:03,350\nClamped end\n$/);

  const vtt = formatVtt(captions);
  assert.match(vtt, /^WEBVTT\n\n00:00:00\.000 --> 00:00:00\.100\nLin: First line injected\n\n/);
  assert.match(vtt, /00:00:01\.500 --> 00:00:03\.250\nSecond cue\n\n/);
  assert.match(vtt, /00:00:03\.250 --> 00:00:03\.350\nClamped end\n$/);
});

test('exportSceneEditingPackage creates scene-ordered folders, manifest, srt, vtt and rejects traversal/0-byte', () => {
  const dataDir = makeTempDir();
  const projectId = 'ep15_export';
  const mediaDir = path.join(dataDir, 'projects', projectId, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  try {
    fs.writeFileSync(path.join(mediaDir, 'clip_a.png'), makeTinyPng());
    fs.writeFileSync(path.join(mediaDir, 'clip_b.png'), makeTinyPng());
    fs.writeFileSync(path.join(mediaDir, 'empty.png'), Buffer.alloc(0));

    // Reject path traversal
    const badExport = exportSceneEditingPackage(dataDir, projectId, {
      exportName: '../escape',
      items: [{ sceneId: 'scene-01', shotOrder: 1, mediaPath: 'clip_a.png' }],
    });
    assert.equal(badExport.ok, false);
    assert.equal(badExport.status, 400);

    const badMedia = exportSceneEditingPackage(dataDir, projectId, {
      exportName: 'pkg_bad_media',
      items: [{ sceneId: 'scene-01', shotOrder: 1, mediaPath: '../../etc/passwd' }],
    });
    assert.equal(badMedia.ok, false);
    assert.equal(badMedia.status, 400);

    // Reject 0-byte media in strict mode
    const badZero = exportSceneEditingPackage(dataDir, projectId, {
      exportName: 'pkg_zero',
      items: [{ sceneId: 'scene-01', shotOrder: 1, mediaPath: 'empty.png' }],
      strict: true,
    });
    assert.equal(badZero.ok, false);
    assert.equal(badZero.error, 'MEDIA_EMPTY');

    // Valid scene-ordered export (passed out of order on purpose)
    const exp = exportSceneEditingPackage(dataDir, projectId, {
      exportName: 'cut_v1',
      items: [
        { sceneId: 'scene-02', shotId: 's02', shotOrder: 2, label: 'Rooftop Reveal', mediaPath: 'clip_b.png', kind: 'image' },
        { sceneId: 'scene-01', shotId: 's01', shotOrder: 1, label: 'Opening Shot', mediaPath: 'clip_a.png', kind: 'image' },
      ],
      captions: [
        { startSec: 0, endSec: 2.5, speaker: 'Lin', text: 'Rain is stopping.' },
      ],
    });
    assert.equal(exp.ok, true);
    assert.equal(exp.manifest.fileCount, 2);
    assert.equal(exp.manifest.captionCount, 1);
    assert.equal(exp.manifest.files[0].relPath, 'scene-01/shot-001_Opening_Shot.png');
    assert.equal(exp.manifest.files[1].relPath, 'scene-02/shot-002_Rooftop_Reveal.png');
    assert.ok(fs.existsSync(path.join(exp.exportDir, 'scene-01/shot-001_Opening_Shot.png')));
    assert.ok(fs.existsSync(path.join(exp.exportDir, 'scene-02/shot-002_Rooftop_Reveal.png')));
    assert.ok(fs.existsSync(exp.manifestPath));
    assert.ok(fs.existsSync(exp.srtPath));
    assert.ok(fs.existsSync(exp.vttPath));
    assert.match(fs.readFileSync(exp.vttPath, 'utf-8'), /^WEBVTT/);

    // Verify no .zip file was created
    const entries = fs.readdirSync(exp.exportDir);
    assert.equal(entries.some((e) => e.endsWith('.zip')), false);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('HTTP asset pool & editing-package export routes work end-to-end', async () => {
  const dataDir = makeTempDir();
  const projectId = 'http_r15';
  const mediaDir = path.join(dataDir, 'projects', projectId, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  fs.writeFileSync(path.join(mediaDir, 'shot_1.png'), makeTinyPng());

  const child = spawn('node', [path.join(REPO_ROOT, 'server/index.mjs')], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      HOST: 'localhost',
      PORT: '0',
      DATA_DIR: dataDir,
      REELNODE_ACCESS_TOKEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const baseUrl = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('server start timeout')), 8000);
      child.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf-8');
        const m = /localhost:(\d+)/.exec(buf);
        if (m) {
          clearTimeout(timer);
          resolve(`http://localhost:${m[1]}`);
        }
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`server exited early with code ${code}: ${buf}`));
      });
    });

    // POST /api/assets
    const postRes = await fetch(`${baseUrl}/api/assets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId,
        expectedRevision: 0,
        asset: { id: 'img_1', kind: 'image', label: 'Shot 1', sceneId: 'scene-01', shotOrder: 1, path: 'media/shot_1.png' },
      }),
    });
    assert.equal(postRes.status, 201);
    const postJson = await postRes.json();
    assert.equal(postJson.revision, 1);

    // GET /api/assets
    const getRes = await fetch(`${baseUrl}/api/assets?projectId=${projectId}`);
    assert.equal(getRes.status, 200);
    const getJson = await getRes.json();
    assert.equal(getJson.count, 1);

    // POST /api/assets/use
    const useRes = await fetch(`${baseUrl}/api/assets/use`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, assetId: 'img_1', usedByNodeId: 'canvas_n1', expectedRevision: 1 }),
    });
    assert.equal(useRes.status, 200);

    // POST /api/assets/remove without force -> 409 ASSET_IN_USE
    const remBlocked = await fetch(`${baseUrl}/api/assets/remove`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, assetId: 'img_1' }),
    });
    assert.equal(remBlocked.status, 409);

    // POST /api/exports/editing-package
    const expRes = await fetch(`${baseUrl}/api/exports/editing-package`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId,
        exportName: 'http_pkg',
        captions: [{ startSec: 0, endSec: 1.2, text: 'Hello ReelNode' }],
      }),
    });
    assert.equal(expRes.status, 200);
    const expJson = await expRes.json();
    assert.equal(expJson.manifest.fileCount, 1);
    assert.equal(expJson.manifest.captionCount, 1);

    // MCP handler smoke
    const mcp = createAssetPoolMcpHandlers(dataDir);
    assert.equal(mcp.asset_list({ projectId }).count, 1);
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
