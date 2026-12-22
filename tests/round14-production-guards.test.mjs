import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { upsertCharacterPassport, upsertScenePassport } from '../server/consistencyEngine.mjs';
import {
  loadProductionState,
  preflightShotSubmission,
  preflightBatch,
  recordShotDraft,
  keepShotDraft,
  markDependentsStale,
  reconcileInFlightTasks,
  validateMediaIntegrity,
  createProductionMcpHandlers,
} from '../server/productionGuards.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');

function makeTempDir(prefix = 'reelnode-r14-') {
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

function makeTinyMp4Header() {
  const b = Buffer.alloc(24);
  b.writeUInt32BE(24, 0);
  b.write('ftypisom', 4, 'ascii');
  return b;
}

function seedAnchoredProject(dataDir, projectId = 'ep14') {
  upsertCharacterPassport(dataDir, projectId, {
    id: 'hero_lin',
    name: 'Lin',
    faceShape: 'oval',
    hair: 'short black hair',
    masterAnchorPath: 'media/anchors/hero_lin.png',
  });
  upsertCharacterPassport(dataDir, projectId, {
    id: 'hero_no_anchor',
    name: 'NoAnchor',
    faceShape: 'square',
    masterAnchorPath: '',
  });
  upsertScenePassport(dataDir, projectId, {
    id: 'scene_cafe',
    name: 'Cafe',
    location: 'corner cafe interior',
    lighting: 'warm morning window light',
    masterAnchorPath: 'media/anchors/scene_cafe.png',
  });
}

test('preflight rejects missing passport, missing master anchor, in-flight duplicate, and bad batch', () => {
  const dataDir = makeTempDir();
  const projectId = 'ep14_pf';
  try {
    seedAnchoredProject(dataDir, projectId);

    // Missing passport
    const rMissing = preflightShotSubmission(dataDir, projectId, {
      shotId: 'shot_01',
      characterIds: ['ghost_char'],
      sceneId: 'scene_cafe',
      aspectRatio: '9:16',
    });
    assert.equal(rMissing.ok, false);
    assert.equal(rMissing.error, 'MISSING_PASSPORT');

    // Missing master anchor
    const rNoAnchor = preflightShotSubmission(dataDir, projectId, {
      shotId: 'shot_01',
      characterIds: ['hero_no_anchor'],
      sceneId: 'scene_cafe',
      aspectRatio: '9:16',
    });
    assert.equal(rNoAnchor.ok, false);
    assert.equal(rNoAnchor.error, 'MISSING_MASTER_ANCHOR');

    // Valid preflight + register in-flight lock
    const rOk = preflightShotSubmission(
      dataDir,
      projectId,
      { shotId: 'shot_01', characterIds: ['hero_lin'], sceneId: 'scene_cafe', aspectRatio: '9:16', upstreamTaskId: 'up_1' },
      { registerInFlight: true }
    );
    assert.equal(rOk.ok, true);
    assert.equal(rOk.registeredInFlight, true);

    // Second submission for same shot blocked by single in-flight lock
    const rDup = preflightShotSubmission(dataDir, projectId, {
      shotId: 'shot_01',
      characterIds: ['hero_lin'],
      sceneId: 'scene_cafe',
      aspectRatio: '9:16',
    });
    assert.equal(rDup.ok, false);
    assert.equal(rDup.status, 409);
    assert.equal(rDup.error, 'SHOT_ALREADY_IN_FLIGHT');

    // Batch all-or-nothing: 1 valid + 1 invalid -> whole batch fails
    const rBatch = preflightBatch(dataDir, projectId, [
      { shotId: 'shot_02', characterIds: ['hero_lin'], sceneId: 'scene_cafe', aspectRatio: '9:16' },
      { shotId: 'shot_03', characterIds: ['ghost_char'], sceneId: 'scene_cafe', aspectRatio: '9:16' },
    ]);
    assert.equal(rBatch.ok, false);
    assert.equal(rBatch.error, 'BATCH_PREFLIGHT_FAILED');
    assert.equal(rBatch.failedCount, 1);

    // Batch duplicate shotId rejected
    const rBatchDup = preflightBatch(dataDir, projectId, [
      { shotId: 'shot_02', characterIds: ['hero_lin'], sceneId: 'scene_cafe', aspectRatio: '9:16' },
      { shotId: 'shot_02', characterIds: ['hero_lin'], sceneId: 'scene_cafe', aspectRatio: '9:16' },
    ]);
    assert.equal(rBatchDup.ok, false);
    assert.equal(rBatchDup.failedCount, 1);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Drafts -> Keep isolation preserves history and locks project aspect ratio on first keep', () => {
  const dataDir = makeTempDir();
  const projectId = 'ep14_drafts';
  const mediaDir = path.join(dataDir, 'projects', projectId, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  try {
    seedAnchoredProject(dataDir, projectId);
    fs.writeFileSync(path.join(mediaDir, 'take1.png'), makeTinyPng());
    fs.writeFileSync(path.join(mediaDir, 'take2.png'), makeTinyPng());

    const d1 = recordShotDraft(dataDir, projectId, {
      shotId: 'shot_01',
      mediaPath: 'take1.png',
      expectedKind: 'image',
      aspectRatio: '9:16',
      characterIds: ['hero_lin'],
      sceneId: 'scene_cafe',
    });
    assert.equal(d1.ok, true);
    assert.equal(d1.draft.draftNumber, 1);
    assert.equal(d1.draft.status, 'draft');
    assert.equal(d1.keptDraftId, null);

    const d2 = recordShotDraft(dataDir, projectId, {
      shotId: 'shot_01',
      mediaPath: 'take2.png',
      expectedKind: 'image',
      aspectRatio: '9:16',
      characterIds: ['hero_lin'],
    });
    assert.equal(d2.ok, true);
    assert.equal(d2.draft.draftNumber, 2);
    assert.equal(d2.draft.status, 'draft');
    assert.equal(d2.keptDraftId, null);

    // Promote draft 1 -> locks aspect ratio to 9:16
    const k1 = keepShotDraft(dataDir, projectId, 'shot_01', d1.draft.draftId);
    assert.equal(k1.ok, true);
    assert.equal(k1.lockedAspectRatio, '9:16');
    assert.equal(k1.draftCount, 2);

    // Subsequent shot with mismatched aspect ratio is blocked
    const rRatio = preflightShotSubmission(dataDir, projectId, {
      shotId: 'shot_02',
      characterIds: ['hero_lin'],
      sceneId: 'scene_cafe',
      aspectRatio: '16:9',
    });
    assert.equal(rRatio.ok, false);
    assert.equal(rRatio.status, 409);
    assert.equal(rRatio.error, 'ASPECT_RATIO_LOCKED');

    // Explicit override allowed
    const rOverride = preflightShotSubmission(
      dataDir,
      projectId,
      { shotId: 'shot_02', characterIds: ['hero_lin'], sceneId: 'scene_cafe', aspectRatio: '16:9' },
      { overrideAspectRatio: true }
    );
    assert.equal(rOverride.ok, true);

    // Promote draft 2 -> draft 1 preserved in history
    const k2 = keepShotDraft(dataDir, projectId, 'shot_01', d2.draft.draftId);
    assert.equal(k2.ok, true);
    const loaded = loadProductionState(dataDir, projectId);
    const drafts = loaded.state.shots.shot_01.drafts;
    assert.equal(drafts.length, 2);
    assert.equal(drafts[0].status, 'draft');
    assert.ok(drafts[0].supersededAt);
    assert.equal(drafts[1].status, 'kept');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('markDependentsStale cascades STALE to dependent shots with zero auto-rerun', () => {
  const dataDir = makeTempDir();
  const projectId = 'ep14_stale';
  const mediaDir = path.join(dataDir, 'projects', projectId, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  try {
    seedAnchoredProject(dataDir, projectId);
    fs.writeFileSync(path.join(mediaDir, 's1.png'), makeTinyPng());
    fs.writeFileSync(path.join(mediaDir, 's2.png'), makeTinyPng());

    const d1 = recordShotDraft(dataDir, projectId, { shotId: 'shot_01', mediaPath: 's1.png', characterIds: ['hero_lin'], sceneId: 'scene_cafe' });
    const d2 = recordShotDraft(dataDir, projectId, { shotId: 'shot_02', mediaPath: 's2.png', characterIds: ['hero_lin'] });
    keepShotDraft(dataDir, projectId, 'shot_01', d1.draft.draftId);
    keepShotDraft(dataDir, projectId, 'shot_02', d2.draft.draftId);

    const cascade = markDependentsStale(dataDir, projectId, 'hero_lin', 'wardrobe_changed');
    assert.equal(cascade.ok, true);
    assert.equal(cascade.autoRerunTriggered, false);
    assert.deepEqual(cascade.staleShots.sort(), ['shot_01', 'shot_02']);

    const state = loadProductionState(dataDir, projectId).state;
    assert.equal(state.shots.shot_01.status, 'STALE');
    assert.equal(state.shots.shot_01.staleReason, 'wardrobe_changed');
    assert.equal(state.shots.shot_02.status, 'STALE');
    assert.equal(Object.keys(state.inFlight).length, 0);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('reconcileInFlightTasks separates resume_poll vs SUBMISSION_UNCONFIRMED', () => {
  const dataDir = makeTempDir();
  const projectId = 'ep14_recover';
  try {
    seedAnchoredProject(dataDir, projectId);
    preflightShotSubmission(
      dataDir,
      projectId,
      { shotId: 'shot_with_id', characterIds: ['hero_lin'], sceneId: 'scene_cafe', upstreamTaskId: 'job_abc_123' },
      { registerInFlight: true }
    );
    preflightShotSubmission(
      dataDir,
      projectId,
      { shotId: 'shot_no_id', characterIds: ['hero_lin'], sceneId: 'scene_cafe' },
      { registerInFlight: true }
    );

    const rec = reconcileInFlightTasks(dataDir, projectId);
    assert.equal(rec.ok, true);
    assert.equal(rec.totalRecovered, 2);
    assert.equal(rec.resumePoll.length, 1);
    assert.equal(rec.resumePoll[0].shotId, 'shot_with_id');
    assert.equal(rec.resumePoll[0].status, 'resume_poll');
    assert.equal(rec.unconfirmed.length, 1);
    assert.equal(rec.unconfirmed[0].shotId, 'shot_no_id');
    assert.equal(rec.unconfirmed[0].status, 'SUBMISSION_UNCONFIRMED');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('validateMediaIntegrity rejects missing, 0-byte, and corrupt headers; accepts valid PNG and MP4', () => {
  const dir = makeTempDir();
  try {
    assert.equal(validateMediaIntegrity(path.join(dir, 'nope.png'), 'image').error, 'MEDIA_NOT_FOUND');

    const empty = path.join(dir, 'empty.png');
    fs.writeFileSync(empty, Buffer.alloc(0));
    assert.equal(validateMediaIntegrity(empty, 'image').error, 'MEDIA_EMPTY');

    const fakePng = path.join(dir, 'fake.png');
    fs.writeFileSync(fakePng, Buffer.from('not a real png file'));
    assert.equal(validateMediaIntegrity(fakePng, 'image').error, 'INVALID_IMAGE_HEADER');

    const fakeMp4 = path.join(dir, 'fake.mp4');
    fs.writeFileSync(fakeMp4, Buffer.from('corrupt video bytes'));
    assert.equal(validateMediaIntegrity(fakeMp4, 'video').error, 'INVALID_VIDEO_HEADER');

    const realPng = path.join(dir, 'real.png');
    fs.writeFileSync(realPng, makeTinyPng());
    const okPng = validateMediaIntegrity(realPng, 'image');
    assert.equal(okPng.ok, true);
    assert.equal(okPng.format, 'png');
    assert.equal(okPng.sha256.length, 64);

    const realMp4 = path.join(dir, 'real.mp4');
    fs.writeFileSync(realMp4, makeTinyMp4Header());
    const okMp4 = validateMediaIntegrity(realMp4, 'video');
    assert.equal(okMp4.ok, true);
    assert.equal(okMp4.format, 'mp4');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('HTTP production guard routes and automatic passport-update STALE cascade work end-to-end', async () => {
  const dataDir = makeTempDir();
  const projectId = 'http_r14';
  const mediaDir = path.join(dataDir, 'projects', projectId, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  fs.writeFileSync(path.join(mediaDir, 'take_a.png'), makeTinyPng());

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

    // Seed character passport
    const cp1 = await fetch(`${baseUrl}/api/consistency/passports`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId,
        kind: 'character',
        passport: { id: 'lin', name: 'Lin', faceShape: 'oval', masterAnchorPath: 'media/anchors/lin.png' },
      }),
    });
    assert.equal(cp1.status, 201);

    // Record draft via HTTP
    const dr = await fetch(`${baseUrl}/api/production/drafts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, shotId: 'shot_01', mediaPath: 'take_a.png', expectedKind: 'image', aspectRatio: '9:16', characterIds: ['lin'] }),
    });
    assert.equal(dr.status, 201);
    const drJson = await dr.json();

    // Keep draft via HTTP
    const kr = await fetch(`${baseUrl}/api/production/drafts/keep`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, shotId: 'shot_01', draftId: drJson.draft.draftId }),
    });
    assert.equal(kr.status, 200);
    const krJson = await kr.json();
    assert.equal(krJson.lockedAspectRatio, '9:16');

    // Update existing character passport -> triggers automatic STALE cascade on shot_01
    const cp2 = await fetch(`${baseUrl}/api/consistency/passports`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId,
        kind: 'character',
        passport: { id: 'lin', name: 'Lin', faceShape: 'oval', wardrobe: 'navy coat', masterAnchorPath: 'media/anchors/lin_v2.png' },
      }),
    });
    assert.equal(cp2.status, 201);
    const cp2Json = await cp2.json();
    assert.equal(cp2Json.updated, true);
    assert.equal(cp2Json.staleCascade.count, 1);
    assert.deepEqual(cp2Json.staleCascade.staleShots, ['shot_01']);

    // Verify GET /api/production/state reflects STALE and lockedAspectRatio
    const sr = await fetch(`${baseUrl}/api/production/state?projectId=${projectId}`);
    assert.equal(sr.status, 200);
    const state = await sr.json();
    assert.equal(state.shots.shot_01.status, 'STALE');
    assert.equal(state.lockedAspectRatio, '9:16');

    // MCP handlers sanity check
    const mcp = createProductionMcpHandlers(dataDir);
    const rec = mcp.production_recover_tasks({ projectId });
    assert.equal(rec.ok, true);
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
