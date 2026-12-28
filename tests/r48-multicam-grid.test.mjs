import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import {
  CAMERA_SLOTS,
  MULTICAM_CELL_COUNT,
  getMulticamFixedEngine,
  computeCellCropBox,
  buildAllCropBoxes,
  createEmptyMulticamState,
  enqueueMulticamGridTask,
  applyMulticamGridBackfill,
  selectCellAsFirstFrame,
  enqueueSingleCellRegenTask,
  applySingleCellRegeneration,
  rollbackCellVersion,
  rollbackGridVersion,
} from '../src/core/multicamGrid.js';
import { getFixedEngine } from '../src/core/executorProtocol.js';
import {
  loadMulticamGridState,
  saveMulticamGridState,
  getMulticamGridStatus,
  enqueueMulticamGrid,
  backfillMulticamGrid,
  selectMulticamFirstFrame,
  regenerateMulticamCell,
  rollbackMulticamCell,
} from '../server/multicamGrid.mjs';

function makeTmpDir(prefix = 'rn-r48-') {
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

function reqJson(port, method, reqPath, body = null) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers: data
        ? { 'Content-Type': 'application/json', 'Content-Length': data.length }
        : {},
    }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, json: JSON.parse(raw) });
        } catch (err) {
          reject(new Error(`Invalid JSON (${res.statusCode}): ${raw}`));
        }
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

test('Q2 core: 3x3 camera slots and pure geometric cropBox with paddingRatio inset', () => {
  assert.equal(MULTICAM_CELL_COUNT, 9);
  assert.equal(CAMERA_SLOTS.length, 9);
  assert.deepEqual(CAMERA_SLOTS.map((s) => s.cellIndex), [0, 1, 2, 3, 4, 5, 6, 7, 8]);

  const rawCenter = computeCellCropBox(4, { paddingRatio: 0 });
  assert.equal(rawCenter.row, 1);
  assert.equal(rawCenter.col, 1);
  assert.ok(Math.abs(rawCenter.x - 1 / 3) < 1e-5);
  assert.ok(Math.abs(rawCenter.y - 1 / 3) < 1e-5);
  assert.ok(Math.abs(rawCenter.w - 1 / 3) < 1e-5);
  assert.ok(Math.abs(rawCenter.h - 1 / 3) < 1e-5);

  const padded = computeCellCropBox(4, { paddingRatio: 0.03, imageWidth: 1920, imageHeight: 1080 });
  assert.ok(padded.x > rawCenter.x, 'paddingRatio must shift x inward');
  assert.ok(padded.y > rawCenter.y, 'paddingRatio must shift y inward');
  assert.ok(padded.w < rawCenter.w, 'paddingRatio must shrink w');
  assert.ok(padded.h < rawCenter.h, 'paddingRatio must shrink h');
  assert.ok(padded.pixelBox);
  assert.equal(padded.pixelBox.imageWidth, 1920);
  assert.equal(padded.pixelBox.imageHeight, 1080);
  assert.ok(padded.pixelBox.x > 640 && padded.pixelBox.x + padded.pixelBox.w < 1280);

  const all = buildAllCropBoxes({ paddingRatio: 0.02 });
  assert.equal(all.length, 9);
  assert.throws(() => computeCellCropBox(9), RangeError);
  assert.throws(() => computeCellCropBox(-1), RangeError);
});

test('Q2 core: enqueue task is locked to P1 fixed Gemini engine (nano-banana-3-web)', () => {
  const fixed = getFixedEngine('image');
  assert.equal(fixed.provider, 'gemini');
  assert.equal(fixed.engineId, 'nano-banana-3-web');
  assert.deepEqual(getMulticamFixedEngine(), fixed);

  const s0 = createEmptyMulticamState('proj_q2');
  const enq = enqueueMulticamGridTask(s0, {
    shotId: 'shot_01',
    shotTitle: '雨夜街口',
    prompt: 'rainy neon alley',
    provider: 'openai', // must be ignored in favor of P1 fixed Gemini
  });
  assert.equal(enq.ok, true);
  assert.equal(enq.task.modality, 'image');
  assert.equal(enq.task.provider, 'gemini');
  assert.equal(enq.task.engineId, 'nano-banana-3-web');
  assert.equal(enq.task.kind, 'multicam_grid_3x3');
  assert.equal(enq.task.requiresApiKey, false);
  assert.ok(enq.task.promptHash.startsWith('ph_'));

  const cellTask = enqueueSingleCellRegenTask(enq.state, {
    shotId: 'shot_01',
    cellIndex: 4,
    instruction: '更强眼神光',
  });
  assert.equal(cellTask.ok, true);
  assert.equal(cellTask.task.provider, 'gemini');
  assert.equal(cellTask.task.engineId, 'nano-banana-3-web');
  assert.equal(cellTask.task.kind, 'multicam_cell_regen');
  assert.equal(cellTask.task.cellIndex, 4);
});

test('Q2 core: full grid backfill, idempotency, and first-frame binding idempotency', () => {
  const s0 = createEmptyMulticamState('proj_q2');
  const enq = enqueueMulticamGridTask(s0, { shotId: 'shot_01', prompt: 'cyberpunk rooftop' });
  const bf1 = applyMulticamGridBackfill(enq.state, {
    shotId: 'shot_01',
    gridImageUrl: 'https://example.com/grid-v1.png',
    idempotencyKey: 'grid-key-1',
    paddingRatio: 0.02,
  });
  assert.equal(bf1.ok, true);
  assert.equal(bf1.duplicate, false);
  assert.equal(bf1.record.gridVersion, 1);
  assert.equal(bf1.record.cells.length, 9);
  assert.equal(bf1.record.gridHistory.length, 1);
  assert.ok(bf1.record.cells.every((c) => c.currentVersion === 1 && c.status === 'ready' && c.history.length === 1));

  // Duplicate backfill with same idempotencyKey must be a no-op
  const bfDup = applyMulticamGridBackfill(bf1.state, {
    shotId: 'shot_01',
    gridImageUrl: 'https://example.com/grid-v1.png',
    idempotencyKey: 'grid-key-1',
  });
  assert.equal(bfDup.ok, true);
  assert.equal(bfDup.duplicate, true);
  assert.equal(bfDup.record.gridVersion, 1);

  // Select cell 4 as first frame
  const ff1 = selectCellAsFirstFrame(bf1.state, {
    shotId: 'shot_01',
    cellIndex: 4,
    idempotencyKey: 'ff-key-4',
  });
  assert.equal(ff1.ok, true);
  assert.equal(ff1.duplicate, false);
  assert.equal(ff1.binding.shotId, 'shot_01');
  assert.equal(ff1.binding.cellIndex, 4);
  assert.equal(ff1.binding.cameraLabel, '人物特写');
  assert.equal(ff1.binding.engine, 'gemini');
  assert.equal(ff1.binding.engineId, 'nano-banana-3-web');
  assert.equal(ff1.binding.gridVersion, 1);
  assert.equal(ff1.binding.idempotencyKey, 'ff-key-4');
  assert.ok(ff1.binding.cropBox && typeof ff1.binding.cropBox.x === 'number');

  // Repeat with same idempotencyKey
  const ffDup = selectCellAsFirstFrame(ff1.state, {
    shotId: 'shot_01',
    cellIndex: 4,
    idempotencyKey: 'ff-key-4',
  });
  assert.equal(ffDup.ok, true);
  assert.equal(ffDup.duplicate, true);
});

test('Q2 core: single-cell regen strictly preserves the other 8 cells and supports immutable history rollback', () => {
  const s0 = createEmptyMulticamState('proj_q2');
  const bf = applyMulticamGridBackfill(s0, {
    shotId: 'shot_02',
    gridImageUrl: 'https://example.com/shot02-grid-v1.png',
    idempotencyKey: 'bf-shot02-v1',
  });
  const beforeCells = bf.record.cells;
  const origCell4Hash = beforeCells[4].cellHash;
  const origCell4Url = beforeCells[4].imageUrl;

  const regen = applySingleCellRegeneration(bf.state, {
    shotId: 'shot_02',
    cellIndex: 4,
    imageUrl: 'https://example.com/shot02-c4-v2.png',
    instruction: '眼神更锐利',
    idempotencyKey: 'regen-c4-v2',
  });
  assert.equal(regen.ok, true);
  assert.equal(regen.cell.currentVersion, 2);
  assert.equal(regen.cell.history.length, 2);
  assert.notEqual(regen.cell.cellHash, origCell4Hash);
  assert.equal(regen.cell.imageUrl, 'https://example.com/shot02-c4-v2.png');

  // STRICT ISOLATION: other 8 cells must be exact same object ref, hash, url, version, history
  for (let i = 0; i < 9; i += 1) {
    if (i === 4) continue;
    assert.strictEqual(regen.record.cells[i], beforeCells[i], `cell ${i} object reference must be untouched`);
    assert.equal(regen.record.cells[i].cellHash, beforeCells[i].cellHash);
    assert.equal(regen.record.cells[i].imageUrl, beforeCells[i].imageUrl);
    assert.equal(regen.record.cells[i].currentVersion, 1);
    assert.equal(regen.record.cells[i].history.length, 1);
  }

  // Roll back cell 4 to version 1 — immutable history grows to 3
  const rb = rollbackCellVersion(regen.state, {
    shotId: 'shot_02',
    cellIndex: 4,
    version: 1,
  });
  assert.equal(rb.ok, true);
  assert.equal(rb.restoredFromVersion, 1);
  assert.equal(rb.cell.currentVersion, 3);
  assert.equal(rb.cell.source, 'rollback');
  assert.equal(rb.cell.imageUrl, origCell4Url);
  assert.equal(rb.cell.cellHash, origCell4Hash);
  assert.equal(rb.cell.history.length, 3);
  assert.equal(rb.cell.history[0].version, 1);
  assert.equal(rb.cell.history[1].version, 2);
  assert.equal(rb.cell.history[2].restoredFromVersion, 1);

  // Full grid rollback
  const bf2 = applyMulticamGridBackfill(rb.state, {
    shotId: 'shot_02',
    gridImageUrl: 'https://example.com/shot02-grid-v2.png',
    idempotencyKey: 'bf-shot02-v2',
  });
  assert.equal(bf2.record.gridVersion, 2);
  const grb = rollbackGridVersion(bf2.state, { shotId: 'shot_02', version: 1 });
  assert.equal(grb.ok, true);
  assert.equal(grb.record.gridVersion, 3);
  assert.equal(grb.record.currentGridImageUrl, 'https://example.com/shot02-grid-v1.png');
  assert.equal(grb.record.gridHistory.length, 3);
});

test('Q2 server: atomic persistence under <dataDir>/multicam-grid/<projectId>.json', () => {
  const dataDir = makeTmpDir('rn-r48-store-');
  try {
    const empty = getMulticamGridStatus(dataDir, 'demo_proj');
    assert.equal(empty.ok, true);
    assert.equal(empty.cellCount, 9);
    assert.equal(empty.engineId, 'nano-banana-3-web');

    const enq = enqueueMulticamGrid(dataDir, 'demo_proj', { shotId: 's1', prompt: 'hero shot' });
    assert.equal(enq.ok, true);

    const bf = backfillMulticamGrid(dataDir, 'demo_proj', {
      shotId: 's1',
      gridImageUrl: 'https://example.com/s1-grid.png',
      idempotencyKey: 's1-g1',
    });
    assert.equal(bf.ok, true);

    const storeFile = path.join(dataDir, 'multicam-grid', 'demo_proj.json');
    assert.ok(fs.existsSync(storeFile));
    // Ensure no leftover temp files
    const leftovers = fs.readdirSync(path.join(dataDir, 'multicam-grid')).filter((f) => f.includes('.tmp.'));
    assert.equal(leftovers.length, 0);

    const reloaded = loadMulticamGridState(dataDir, 'demo_proj');
    assert.equal(reloaded.records.s1.gridVersion, 1);

    const ff = selectMulticamFirstFrame(dataDir, 'demo_proj', { shotId: 's1', cellIndex: 0 });
    assert.equal(ff.ok, true);
    assert.equal(ff.binding.cellIndex, 0);

    const reg = regenerateMulticamCell(dataDir, 'demo_proj', {
      shotId: 's1',
      cellIndex: 2,
      imageUrl: 'https://example.com/s1-c2-v2.png',
    });
    assert.equal(reg.ok, true);
    assert.equal(reg.cell.currentVersion, 2);
    assert.equal(reg.record.cells[3].currentVersion, 1);

    const rb = rollbackMulticamCell(dataDir, 'demo_proj', { shotId: 's1', cellIndex: 2, version: 1 });
    assert.equal(rb.ok, true);
    assert.equal(rb.cell.imageUrl, 'https://example.com/s1-grid.png');

    saveMulticamGridState(dataDir, 'demo_proj', reloaded);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Q2 server HTTP API: all 6 mounted /api/multicam-grid/* endpoints work end-to-end', async () => {
  const dataDir = makeTmpDir('rn-r48-http-');
  const port = await getFreePort();
  const srv = spawn(process.execPath, ['server/index.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Server start timeout')), 10000);
      srv.stdout.on('data', (chunk) => {
        if (chunk.toString('utf8').includes('http://') || chunk.toString('utf8').includes(String(port))) {
          clearTimeout(timer);
          resolve();
        }
      });
      srv.stderr.on('data', () => { /* keep running */ });
      srv.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Server exited early with code ${code}`));
      });
    });

    const st0 = await reqJson(port, 'GET', '/api/multicam-grid/status?projectId=http_q2');
    assert.equal(st0.status, 200);
    assert.equal(st0.json.ok, true);
    assert.equal(st0.json.engineId, 'nano-banana-3-web');

    const enq = await reqJson(port, 'POST', '/api/multicam-grid/enqueue', {
      projectId: 'http_q2',
      shotId: 's_http',
      prompt: 'dramatic hallway',
    });
    assert.equal(enq.status, 200);
    assert.equal(enq.json.task.provider, 'gemini');
    assert.equal(enq.json.task.engineId, 'nano-banana-3-web');

    const bf = await reqJson(port, 'POST', '/api/multicam-grid/backfill-grid', {
      projectId: 'http_q2',
      shotId: 's_http',
      gridImageUrl: 'https://example.com/http-grid-v1.png',
      idempotencyKey: 'http-bf-1',
    });
    assert.equal(bf.status, 200);
    assert.equal(bf.json.record.gridVersion, 1);

    const ff = await reqJson(port, 'POST', '/api/multicam-grid/select-first-frame', {
      projectId: 'http_q2',
      shotId: 's_http',
      cellIndex: 5,
      idempotencyKey: 'http-ff-1',
    });
    assert.equal(ff.status, 200);
    assert.equal(ff.json.binding.cellIndex, 5);
    assert.equal(ff.json.binding.engine, 'gemini');

    const reg = await reqJson(port, 'POST', '/api/multicam-grid/regenerate-cell', {
      projectId: 'http_q2',
      shotId: 's_http',
      cellIndex: 5,
      imageUrl: 'https://example.com/http-c5-v2.png',
    });
    assert.equal(reg.status, 200);
    assert.equal(reg.json.cell.currentVersion, 2);
    assert.equal(reg.json.record.cells[4].currentVersion, 1);

    const rb = await reqJson(port, 'POST', '/api/multicam-grid/rollback-cell', {
      projectId: 'http_q2',
      shotId: 's_http',
      cellIndex: 5,
      version: 1,
    });
    assert.equal(rb.status, 200);
    assert.equal(rb.json.restoredFromVersion, 1);
    assert.equal(rb.json.cell.currentVersion, 3);
    assert.equal(rb.json.cell.imageUrl, 'https://example.com/http-grid-v1.png');
  } finally {
    srv.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 200));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Q2 frontend static contract: reelnode-mvp.html, mvp-multicam-grid.js, and mvp-multicam-grid.css', () => {
  const html = fs.readFileSync('reelnode-mvp.html', 'utf8');
  const js = fs.readFileSync('canvas/mvp-multicam-grid.js', 'utf8');
  const css = fs.readFileSync('canvas/mvp-multicam-grid.css', 'utf8');

  assert.ok(html.includes('id="btnMulticamGrid"'));
  assert.ok(html.includes('id="multicamGridModal"'));
  assert.ok(html.includes('./canvas/mvp-multicam-grid.css'));
  assert.ok(html.includes('./canvas/mvp-multicam-grid.js'));

  assert.ok(js.includes('nano-banana-3-web'));
  assert.ok(js.includes('mcGridCanvas'));
  assert.ok(js.includes('mcCropCanvas'));
  assert.ok(js.includes('localStorage'));
  assert.ok(js.includes('/api/multicam-grid/select-first-frame'));
  assert.ok(js.includes('/api/multicam-grid/regenerate-cell'));
  assert.ok(js.includes('/api/multicam-grid/rollback-cell'));

  assert.ok(css.includes('#multicamGridModal .rn-mc-dialog'));
  assert.ok(css.includes('.rn-mc-cell-overlay'));
  assert.ok(css.includes('.rn-mc-history-row'));
});
