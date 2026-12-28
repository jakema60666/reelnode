import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  TURNAROUND_ANGLES,
  getTurnaroundFixedEngine,
  computeTurnaroundPromptHash,
  createEmptyTurnaroundState,
  enqueueTurnaroundRecord,
  dispatchTurnaroundRecord,
  applyTurnaroundBackfill,
  verifyTurnaroundRecord,
  rejectTurnaroundRecord,
  rollbackTurnaroundTake,
  checkAndMarkStale,
  validateTurnaroundBackfillPayload,
} from '../src/core/turnaroundBackfill.js';
import {
  loadTurnaroundBackfillState,
  enqueueTurnaround,
  dispatchTurnaround,
  backfillTurnaround,
  verifyTurnaround,
  rejectTurnaround,
  rollbackTurnaround,
  checkTurnaroundStale,
} from '../server/turnaroundBackfill.mjs';

test('r43: enqueue is hardcoded to Gemini fixed image engine and rejects override', () => {
  const engine = getTurnaroundFixedEngine();
  assert.equal(engine.provider, 'gemini');
  assert.equal(engine.engineId, 'nano-banana-3-web');

  const state0 = createEmptyTurnaroundState('proj_p3');
  const blocked = enqueueTurnaroundRecord(state0, {
    characterId: 'n_char_1',
    characterName: '林默',
    engine: 'midjourney',
    prompt: '林默四视图',
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'engine_locked');

  const enq = enqueueTurnaroundRecord(state0, {
    characterId: 'n_char_1',
    characterName: '林默',
    mode: 'sheet',
    prompt: '林默，26岁都市刑警，深蓝风衣',
  });
  assert.equal(enq.ok, true);
  assert.equal(enq.record.engine, 'gemini');
  assert.equal(enq.record.engineId, 'nano-banana-3-web');
  assert.equal(enq.record.status, 'pending_generation');
  assert.match(enq.record.promptHash, /^ph_[0-9a-f]{16}$/);
});

test('r43: full state machine flow (sheet mode) + idempotency + verify', () => {
  let state = createEmptyTurnaroundState('proj_flow');
  const enq = enqueueTurnaroundRecord(state, {
    characterId: 'c1',
    characterName: '林默',
    mode: 'sheet',
    prompt: '林默正面/3/4/侧面/背面四视图',
  });
  assert.equal(enq.ok, true);
  state = enq.state;

  const disp = dispatchTurnaroundRecord(state, { characterId: 'c1', workerId: 'gemini-worker-1' });
  assert.equal(disp.ok, true);
  assert.equal(disp.record.status, 'dispatched');
  state = disp.state;

  const bf1 = applyTurnaroundBackfill(state, {
    characterId: 'c1',
    mode: 'sheet',
    idempotencyKey: 'idem_sheet_001',
    sheet: {
      url: 'https://example.com/turnaround/linmo-sheet-v1.png',
      format: 'png',
      width: 1280,
      height: 720,
    },
  });
  assert.equal(bf1.ok, true);
  assert.equal(bf1.duplicate, false);
  assert.equal(bf1.record.status, 'awaiting_backfill');
  assert.equal(bf1.record.takes.length, 1);
  assert.equal(bf1.take.engine, 'gemini');
  assert.equal(bf1.take.artifacts.sheet.aspectRatio, 1.778);
  state = bf1.state;

  // Idempotency: repeat with same key must NOT overwrite or add take
  const bfDup = applyTurnaroundBackfill(state, {
    characterId: 'c1',
    mode: 'sheet',
    idempotencyKey: 'idem_sheet_001',
    sheet: {
      url: 'https://example.com/turnaround/should-not-overwrite.png',
      format: 'png',
      width: 1280,
      height: 720,
    },
  });
  assert.equal(bfDup.ok, true);
  assert.equal(bfDup.duplicate, true);
  assert.equal(bfDup.idempotent, true);
  assert.equal(bfDup.record.takes.length, 1);
  assert.equal(bfDup.record.takes[0].artifacts.sheet.url, 'https://example.com/turnaround/linmo-sheet-v1.png');

  const ver = verifyTurnaroundRecord(state, { characterId: 'c1', verifiedBy: 'qa_lead', note: '外观一致' });
  assert.equal(ver.ok, true);
  assert.equal(ver.record.status, 'verified');
  assert.equal(ver.record.takes[0].reviewStatus, 'verified');
});

test('r43: angles mode backfill (front/side/back/detail) and missing angle rejection', () => {
  let state = createEmptyTurnaroundState('proj_angles');
  const enq = enqueueTurnaroundRecord(state, {
    characterId: 'c2',
    characterName: '苏晚',
    mode: 'angles',
    prompt: '苏晚分角度四视图设定',
  });
  state = enq.state;

  // Missing detail angle must fail validation
  const missing = applyTurnaroundBackfill(state, {
    characterId: 'c2',
    mode: 'angles',
    idempotencyKey: 'idem_ang_bad',
    angles: {
      front: { url: 'https://example.com/f.webp', format: 'webp', width: 512, height: 512 },
      side: { url: 'https://example.com/s.webp', format: 'webp', width: 512, height: 512 },
      back: { url: 'https://example.com/b.webp', format: 'webp', width: 512, height: 512 },
    },
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.error, 'validation_failed');

  const fullAngles = Object.fromEntries(
    TURNAROUND_ANGLES.map((ang) => [ang, {
      url: `https://example.com/suwan/${ang}.png`,
      format: 'png',
      width: 512,
      height: 512,
    }])
  );
  const okRes = applyTurnaroundBackfill(state, {
    characterId: 'c2',
    mode: 'angles',
    idempotencyKey: 'idem_ang_ok',
    angles: fullAngles,
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.take.mode, 'angles');
  assert.deepEqual(Object.keys(okRes.take.artifacts.angles).sort(), ['back', 'detail', 'front', 'side']);
});

test('r43: illegal format, unsafe URL, missing image, and too-small dimensions are rejected', () => {
  const unsafe = validateTurnaroundBackfillPayload({
    mode: 'sheet',
    sheet: { url: 'javascript:alert(1)', format: 'png', width: 1280, height: 720 },
  });
  assert.equal(unsafe.ok, false);

  const badFmt = validateTurnaroundBackfillPayload({
    mode: 'sheet',
    sheet: { url: 'https://example.com/bad.bmp', format: 'bmp', width: 1280, height: 720 },
  });
  assert.equal(badFmt.ok, false);

  const small = validateTurnaroundBackfillPayload({
    mode: 'sheet',
    sheet: { url: 'https://example.com/tiny.png', format: 'png', width: 120, height: 80 },
  });
  assert.equal(small.ok, false);

  const missing = validateTurnaroundBackfillPayload({ mode: 'sheet' });
  assert.equal(missing.ok, false);

  const engineMismatch = validateTurnaroundBackfillPayload({
    mode: 'sheet',
    engine: 'flow',
    sheet: { url: 'https://example.com/ok.png', format: 'png', width: 1280, height: 720 },
  });
  assert.equal(engineMismatch.ok, false);
});

test('r43: take history, rollback, reject/requeue, and promptHash STALE auto-marking', () => {
  let state = createEmptyTurnaroundState('proj_hist');
  const enq = enqueueTurnaroundRecord(state, {
    characterId: 'c3',
    characterName: '陆沉',
    mode: 'sheet',
    prompt: '陆沉初始设定：黑衣短发',
  });
  state = enq.state;

  const v1 = applyTurnaroundBackfill(state, {
    characterId: 'c3',
    idempotencyKey: 'k_v1',
    sheet: { url: 'https://example.com/v1.png', format: 'png', width: 1024, height: 512 },
  });
  state = v1.state;
  const v2 = applyTurnaroundBackfill(state, {
    characterId: 'c3',
    idempotencyKey: 'k_v2',
    sheet: { url: 'https://example.com/v2.png', format: 'png', width: 1280, height: 720 },
  });
  state = v2.state;
  assert.equal(state.records.c3.takes.length, 2);
  assert.equal(state.records.c3.activeTakeVersion, 2);

  // Reject with requeue
  const rej = rejectTurnaroundRecord(state, { characterId: 'c3', reason: '侧面比例偏差', requeue: true });
  assert.equal(rej.ok, true);
  assert.equal(rej.record.status, 'pending_generation');
  assert.equal(rej.record.lastRejectReason, '侧面比例偏差');
  state = rej.state;

  // Rollback to v1
  const rb = rollbackTurnaroundTake(state, { characterId: 'c3', version: 1 });
  assert.equal(rb.ok, true);
  assert.equal(rb.record.activeTakeVersion, 1);
  state = rb.state;

  // promptHash change triggers STALE
  const staleRes = checkAndMarkStale(state, {
    characterId: 'c3',
    prompt: '陆沉更新设定：白衣长发带疤',
  });
  assert.equal(staleRes.ok, true);
  assert.equal(staleRes.stale, true);
  assert.equal(staleRes.record.status, 'stale');
  assert.equal(staleRes.record.staleReason, 'prompt_hash_mismatch');
  assert.notEqual(staleRes.record.currentPromptHash, staleRes.record.promptHash);

  // Cannot verify a STALE record
  const verBlocked = verifyTurnaroundRecord(staleRes.state, { characterId: 'c3' });
  assert.equal(verBlocked.ok, false);
  assert.equal(verBlocked.error, 'record_stale');
});

test('r43: server persistence stores state in <dataDir>/turnaround-backfill/<projectId>.json', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-p3-'));
  try {
    const projectId = 'ep01_demo';
    const enq = enqueueTurnaround(tmpDir, projectId, {
      characterId: 'n_char_1',
      characterName: '林默',
      prompt: '林默四视图基准提示词',
      mode: 'sheet',
    });
    assert.equal(enq.ok, true);

    const filePath = path.join(tmpDir, 'turnaround-backfill', `${projectId}.json`);
    assert.equal(fs.existsSync(filePath), true);

    assert.equal(dispatchTurnaround(tmpDir, projectId, { characterId: 'n_char_1' }).ok, true);
    const bf = backfillTurnaround(tmpDir, projectId, {
      characterId: 'n_char_1',
      idempotencyKey: 'srv_idem_1',
      sheet: { url: 'https://example.com/linmo.png', format: 'png', width: 1280, height: 720 },
    });
    assert.equal(bf.ok, true);
    assert.equal(verifyTurnaround(tmpDir, projectId, { characterId: 'n_char_1' }).ok, true);
    assert.equal(rejectTurnaround(tmpDir, projectId, { characterId: 'n_char_1', reason: '重绘', requeue: false }).ok, true);
    assert.equal(rollbackTurnaround(tmpDir, projectId, { characterId: 'n_char_1', version: 1 }).ok, true);
    const stale = checkTurnaroundStale(tmpDir, projectId, { characterId: 'n_char_1', prompt: '新造型提示词' });
    assert.equal(stale.stale, true);

    const reloaded = loadTurnaroundBackfillState(tmpDir, projectId);
    assert.equal(reloaded.records.n_char_1.status, 'stale');
    assert.equal(reloaded.summary.stale, 1);
    assert.equal(computeTurnaroundPromptHash('新造型提示词'), reloaded.records.n_char_1.currentPromptHash);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('r43: server/index.mjs HTTP routes and frontend static contract', () => {
  const srv = fs.readFileSync('server/index.mjs', 'utf8');
  for (const route of [
    '/api/turnaround/status',
    '/api/turnaround/enqueue',
    '/api/turnaround/backfill',
    '/api/turnaround/verify',
    '/api/turnaround/reject',
    '/api/turnaround/rollback',
    '/api/turnaround/check-stale',
  ]) {
    assert.ok(srv.includes(route), `Missing route ${route} in server/index.mjs`);
  }

  const html = fs.readFileSync('reelnode-mvp.html', 'utf8');
  assert.ok(html.includes('canvas/mvp-turnaround-backfill.css'));
  assert.ok(html.includes('canvas/mvp-turnaround-backfill.js'));
  assert.ok(html.includes('id="btnTurnaroundBackfill"'));
  assert.ok(html.includes('id="turnaroundBackfillModal"'));
  assert.ok(html.includes('id="turnaroundBackfillBody"'));

  const js = fs.readFileSync('canvas/mvp-turnaround-backfill.js', 'utf8');
  assert.ok(js.includes('nano-banana-3-web'));
  assert.ok(js.includes('localStorage'));
  assert.ok(js.includes('STALE'));
  assert.ok(fs.existsSync('canvas/mvp-turnaround-backfill.css'));
});
