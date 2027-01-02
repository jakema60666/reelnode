import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.');
const SERVER_PATH = fileURLToPath(new URL('../server/index.mjs', import.meta.url));
const FULL_QC = Object.freeze({
  transcriptChecked: true,
  framesChecked: true,
  continuityChecked: true,
});

function makeTempDir(prefix = 'reelnode-order-closure-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, LOOPBACK_IPV4, () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

async function startServer(dataDir, token = 'order-closure-token') {
  const port = await getFreePort();
  let stdout = '';
  let stderr = '';
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: {
      ...process.env,
      HOST: LOOPBACK_IPV4,
      PORT: String(port),
      DATA_DIR: dataDir,
      REELNODE_ACCESS_TOKEN: token,
      GEMINI_API_KEY: '',
      OPENAI_API_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`Server start timeout. stdout=${stdout} stderr=${stderr}`));
    }, 10000);
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
      if (stdout.includes('listening on')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early (${code}). stdout=${stdout} stderr=${stderr}`));
    });
  });

  const baseUrl = `http://${LOOPBACK_IPV4}:${port}`;
  const req = async (method, urlPath, body = undefined, extraHeaders = {}) => {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...extraHeaders,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* ignore */ }
    return { status: res.status, headers: res.headers, text, json };
  };

  const stop = () => new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 2000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });

  return { baseUrl, req, stop };
}

function makeTinyMp4(filePath, durationSec = 0.5, color = 'blue') {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  execFileSync('ffmpeg', [
    '-y',
    '-hide_banner',
    '-loglevel', 'error',
    '-f', 'lavfi',
    '-i', `color=c=${color}:s=160x120:r=15:d=${durationSec}`,
    '-f', 'lavfi',
    '-i', `anullsrc=r=44100:cl=mono:d=${durationSec}`,
    '-shortest',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-movflags', '+faststart',
    filePath,
  ], { timeout: 20000 });
  return filePath;
}

function probeDurationSec(filePath) {
  const out = execFileSync('ffprobe', [
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1',
    filePath,
  ], { encoding: 'utf-8', timeout: 8000 });
  return Number(out.trim());
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function hasFtyp(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(12);
    const n = fs.readSync(fd, buf, 0, 12, 0);
    return n >= 8 && buf.subarray(4, 8).toString('ascii') === 'ftyp';
  } finally {
    fs.closeSync(fd);
  }
}

function listTempFiles(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  return fs.readdirSync(dirPath).filter((f) => f.endsWith('.tmp'));
}

test('order closure: atomic persist, real backfill check, real ffmpeg stitch, finish immutability', async (t) => {
  const dataDir = makeTempDir();
  const srv = await startServer(dataDir);
  t.after(async () => {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const projRes = await srv.req('POST', '/api/project-center/projects', { name: 'Order Closure Test' });
  assert.equal(projRes.status, 201);
  const projectId = projRes.json.project.id;

  const projDir = path.join(dataDir, 'projects', projectId);
  makeTinyMp4(path.join(projDir, 'media', 'seg1.mp4'), 0.5, 'red');
  makeTinyMp4(path.join(projDir, 'media', 'seg2.mp4'), 0.6, 'green');

  const createRes = await srv.req('POST', '/api/orders', {
    id: 'ord-happy-1',
    projectId,
    segments: [
      { id: 'SEG1', firstFrame: 'a.png', shots: [{ dialogue: '第一句', dialogueVerbatim: '第一句' }] },
      { id: 'SEG2', firstFrame: 'b.png', shots: [{ dialogue: '第二句', dialogueVerbatim: '第二句' }] },
    ],
  });
  assert.equal(createRes.status, 200);
  assert.equal(createRes.json.order.status, 'dispatched');
  assert.equal(createRes.json.order.revision, 1);
  assert.equal(createRes.json.etag, '"rev-1"');

  // Duplicate create rejected
  const dupRes = await srv.req('POST', '/api/orders', {
    id: 'ord-happy-1',
    projectId,
    segments: [{ id: 'SEG1', firstFrame: 'a.png', shots: [] }],
  });
  assert.equal(dupRes.status, 409);
  assert.equal(dupRes.json.code, 'ORDER_ALREADY_EXISTS');

  // Backfill both real clips
  const r1 = await srv.req('POST', '/api/orders/result', {
    orderId: 'ord-happy-1',
    taskId: 'SEG1',
    artifact: 'media/seg1.mp4',
  });
  assert.equal(r1.status, 200);
  assert.equal(r1.json.order.status, 'running');
  assert.equal(r1.json.order.revision, 2);
  assert.ok(r1.json.order.tasks[0].artifactMeta.durationSec > 0.3);

  const r2 = await srv.req('POST', '/api/orders/result', {
    orderId: 'ord-happy-1',
    taskId: 'SEG2',
    artifact: 'media/seg2.mp4',
  });
  assert.equal(r2.status, 200);
  assert.equal(r2.json.order.status, 'qc');
  assert.equal(r2.json.order.revision, 3);

  // QC gate still blocks finish before stitching
  const noQcRes = await srv.req('POST', '/api/orders/finish', {
    orderId: 'ord-happy-1',
    qc: { transcriptChecked: true },
  });
  assert.equal(noQcRes.status, 422);
  assert.equal(noQcRes.json.code, 'FINAL_QC_BLOCKED');

  // Real FFmpeg stitch finish
  const finRes = await srv.req('POST', '/api/orders/finish', {
    orderId: 'ord-happy-1',
    qc: FULL_QC,
    width: 160,
    height: 120,
    fps: 15,
  });
  assert.equal(finRes.status, 200);
  assert.equal(finRes.json.order.status, 'stitched');
  assert.equal(finRes.json.order.revision, 4);

  const outPath = finRes.json.stitch.path;
  assert.ok(fs.existsSync(outPath), 'stitched output file must exist on disk');
  assert.ok(fs.statSync(outPath).size > 0, 'stitched output must be non-empty');
  assert.equal(hasFtyp(outPath), true, 'stitched output must have valid ftyp header');
  const actualDur = probeDurationSec(outPath);
  assert.ok(actualDur > 0.9, `expected stitched duration > 0.9s, got ${actualDur}`);
  assert.equal(finRes.json.stitch.sha256, sha256File(outPath));

  // No leftover temp files in orders or exports
  assert.deepEqual(listTempFiles(path.join(dataDir, 'orders')), []);
  assert.deepEqual(listTempFiles(path.join(projDir, 'exports')), []);

  // Re-finish and post-finish backfill rejected
  const reFin = await srv.req('POST', '/api/orders/finish', { orderId: 'ord-happy-1', qc: FULL_QC });
  assert.equal(reFin.status, 409);
  assert.equal(reFin.json.code, 'ORDER_ALREADY_FINISHED');

  const reRes = await srv.req('POST', '/api/orders/result', {
    orderId: 'ord-happy-1',
    taskId: 'SEG1',
    artifact: 'media/seg1.mp4',
  });
  assert.equal(reRes.status, 409);
  assert.equal(reRes.json.code, 'ORDER_ALREADY_FINISHED');

  // Persisted GET matches disk
  const getRes = await srv.req('GET', '/api/orders?id=ord-happy-1');
  assert.equal(getRes.status, 200);
  assert.equal(getRes.json.order.status, 'stitched');
  assert.equal(getRes.json.order.output.sha256, finRes.json.stitch.sha256);
});

test('order closure: concurrent backfills serialized by lock with optimistic revision check', async (t) => {
  const dataDir = makeTempDir();
  const srv = await startServer(dataDir);
  t.after(async () => {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const projRes = await srv.req('POST', '/api/project-center/projects', { name: 'Concurrency Test' });
  const projectId = projRes.json.project.id;
  const projDir = path.join(dataDir, 'projects', projectId);

  const count = 6;
  const segments = [];
  for (let i = 1; i <= count; i += 1) {
    makeTinyMp4(path.join(projDir, 'media', `clip${i}.mp4`), 0.3, i % 2 === 0 ? 'blue' : 'yellow');
    segments.push({ id: `SEG${i}`, firstFrame: `f${i}.png`, shots: [] });
  }

  const createRes = await srv.req('POST', '/api/orders', {
    id: 'ord-race-1',
    projectId,
    segments,
  });
  assert.equal(createRes.status, 200);

  // Fire all 6 backfills concurrently against the real server
  const results = await Promise.all(
    segments.map((seg, idx) => srv.req('POST', '/api/orders/result', {
      orderId: 'ord-race-1',
      taskId: seg.id,
      artifact: `media/clip${idx + 1}.mp4`,
    })),
  );
  for (const r of results) {
    assert.equal(r.status, 200, `expected 200, got ${r.status}: ${r.text}`);
  }

  const getRes = await srv.req('GET', '/api/orders?id=ord-race-1');
  assert.equal(getRes.status, 200);
  assert.equal(getRes.json.order.status, 'qc');
  assert.equal(getRes.json.order.revision, 1 + count);
  assert.ok(getRes.json.order.tasks.every((task) => task.status === 'done' && task.artifact));

  // No leftover locks or temp files
  assert.deepEqual(listTempFiles(path.join(dataDir, 'orders')), []);
  const lockDir = path.join(dataDir, 'locks');
  const leftoverLocks = fs.existsSync(lockDir) ? fs.readdirSync(lockDir).filter((f) => f.endsWith('.lock')) : [];
  assert.deepEqual(leftoverLocks, []);

  // Optimistic revision check (stale rejected, matching accepted)
  const staleRes = await srv.req('POST', '/api/orders/result', {
    orderId: 'ord-race-1',
    taskId: 'SEG1',
    artifact: 'media/clip1.mp4',
    expectedRevision: 1,
  });
  assert.equal(staleRes.status, 409);
  assert.equal(staleRes.json.code, 'REVISION_CONFLICT');
  assert.equal(staleRes.json.currentRevision, 1 + count);

  const matchRes = await srv.req('POST', '/api/orders/result', {
    orderId: 'ord-race-1',
    taskId: 'SEG1',
    artifact: 'media/clip1.mp4',
  }, { 'If-Match': `"rev-${1 + count}"` });
  assert.equal(matchRes.status, 200);
  assert.equal(matchRes.json.order.revision, 2 + count);
});

test('order closure: member write/read permissions enforced via project registry', async (t) => {
  const dataDir = makeTempDir();
  const srv = await startServer(dataDir);
  t.after(async () => {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const projRes = await srv.req('POST', '/api/project-center/projects', {
    name: 'RBAC Project',
    members: [
      { name: 'owner1', role: 'owner' },
      { name: 'editor1', role: 'editor' },
      { name: 'viewer1', role: 'viewer' },
    ],
  });
  assert.equal(projRes.status, 201);
  const projectId = projRes.json.project.id;
  makeTinyMp4(path.join(dataDir, 'projects', projectId, 'media', 's1.mp4'), 0.4, 'purple');

  const payload = {
    id: 'ord-rbac-1',
    projectId,
    segments: [{ id: 'SEG1', firstFrame: 'a.png', shots: [] }],
  };

  // viewer & outsider blocked from creating order
  const viewerCreate = await srv.req('POST', '/api/orders', payload, { 'x-reelnode-actor': 'viewer1' });
  assert.equal(viewerCreate.status, 403);
  assert.equal(viewerCreate.json.code, 'MEMBER_FORBIDDEN');

  const outsiderCreate = await srv.req('POST', '/api/orders', payload, { 'x-reelnode-actor': 'outsider' });
  assert.equal(outsiderCreate.status, 403);
  assert.equal(outsiderCreate.json.code, 'MEMBER_FORBIDDEN');

  // editor allowed to create
  const editorCreate = await srv.req('POST', '/api/orders', payload, { 'x-reelnode-actor': 'editor1' });
  assert.equal(editorCreate.status, 200);

  // outsider blocked from reading; viewer allowed to read
  const outsiderGet = await srv.req('GET', '/api/orders?id=ord-rbac-1', undefined, { 'x-reelnode-actor': 'outsider' });
  assert.equal(outsiderGet.status, 403);
  assert.equal(outsiderGet.json.code, 'MEMBER_FORBIDDEN');

  const viewerGet = await srv.req('GET', '/api/orders?id=ord-rbac-1', undefined, { 'x-reelnode-actor': 'viewer1' });
  assert.equal(viewerGet.status, 200);

  // viewer & outsider blocked from backfill
  const viewerResult = await srv.req('POST', '/api/orders/result', {
    orderId: 'ord-rbac-1',
    taskId: 'SEG1',
    artifact: 'media/s1.mp4',
  }, { 'x-reelnode-actor': 'viewer1' });
  assert.equal(viewerResult.status, 403);
  assert.equal(viewerResult.json.code, 'MEMBER_FORBIDDEN');

  // projectId mismatch blocked
  const mismatch = await srv.req('POST', '/api/orders/result', {
    orderId: 'ord-rbac-1',
    projectId: 'other-project',
    taskId: 'SEG1',
    artifact: 'media/s1.mp4',
  }, { 'x-reelnode-actor': 'editor1' });
  assert.equal(mismatch.status, 403);
  assert.equal(mismatch.json.code, 'PROJECT_MISMATCH');

  // editor backfills and owner finishes
  const okResult = await srv.req('POST', '/api/orders/result', {
    orderId: 'ord-rbac-1',
    taskId: 'SEG1',
    artifact: 'media/s1.mp4',
  }, { 'x-reelnode-actor': 'editor1' });
  assert.equal(okResult.status, 200);

  const viewerFinish = await srv.req('POST', '/api/orders/finish', {
    orderId: 'ord-rbac-1',
    qc: FULL_QC,
  }, { 'x-reelnode-actor': 'viewer1' });
  assert.equal(viewerFinish.status, 403);
  assert.equal(viewerFinish.json.code, 'MEMBER_FORBIDDEN');

  const okFinish = await srv.req('POST', '/api/orders/finish', {
    orderId: 'ord-rbac-1',
    qc: FULL_QC,
    width: 160,
    height: 120,
    fps: 15,
  }, { 'x-reelnode-actor': 'owner1' });
  assert.equal(okFinish.status, 200);
  assert.equal(okFinish.json.order.status, 'stitched');
});

test('order closure: artifact checks, symlink escape block, and finish rejects missing/corrupt outputs', async (t) => {
  const dataDir = makeTempDir();
  const outsideDir = makeTempDir('reelnode-outside-');
  const srv = await startServer(dataDir);
  t.after(async () => {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  });

  const projRes = await srv.req('POST', '/api/project-center/projects', { name: 'Validation Test' });
  const projectId = projRes.json.project.id;
  const projDir = path.join(dataDir, 'projects', projectId);
  const mediaDir = path.join(projDir, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });

  // Prepare bad fixtures + one real video + outside symlink target
  fs.writeFileSync(path.join(mediaDir, 'empty.mp4'), Buffer.alloc(0));
  fs.writeFileSync(path.join(mediaDir, 'fake.mp4'), 'this is not a video');
  const outsideVideo = makeTinyMp4(path.join(outsideDir, 'secret.mp4'), 0.4, 'white');
  fs.symlinkSync(outsideVideo, path.join(mediaDir, 'escape.mp4'));
  const realClip = makeTinyMp4(path.join(mediaDir, 'real.mp4'), 0.5, 'cyan');

  const createRes = await srv.req('POST', '/api/orders', {
    id: 'ord-val-1',
    projectId,
    segments: [{ id: 'SEG1', firstFrame: 'a.png', shots: [] }],
  });
  assert.equal(createRes.status, 200);

  // Missing artifact
  const missingRes = await srv.req('POST', '/api/orders/result', {
    orderId: 'ord-val-1',
    taskId: 'SEG1',
    artifact: 'media/does-not-exist.mp4',
  });
  assert.equal(missingRes.status, 422);
  assert.equal(missingRes.json.code, 'ARTIFACT_NOT_FOUND');

  // Empty artifact
  const emptyRes = await srv.req('POST', '/api/orders/result', {
    orderId: 'ord-val-1',
    taskId: 'SEG1',
    artifact: 'media/empty.mp4',
  });
  assert.equal(emptyRes.status, 422);
  assert.equal(emptyRes.json.code, 'ARTIFACT_EMPTY');

  // Corrupt/fake mp4
  const fakeRes = await srv.req('POST', '/api/orders/result', {
    orderId: 'ord-val-1',
    taskId: 'SEG1',
    artifact: 'media/fake.mp4',
  });
  assert.equal(fakeRes.status, 422);
  assert.equal(fakeRes.json.code, 'ARTIFACT_INVALID_MEDIA');

  // Directory instead of file
  const dirRes = await srv.req('POST', '/api/orders/result', {
    orderId: 'ord-val-1',
    taskId: 'SEG1',
    artifact: 'media',
  });
  assert.equal(dirRes.status, 422);
  assert.equal(dirRes.json.code, 'ARTIFACT_NOT_A_FILE');

  // Traversal & symlink escape
  const travRes = await srv.req('POST', '/api/orders/result', {
    orderId: 'ord-val-1',
    taskId: 'SEG1',
    artifact: '../../secret.mp4',
  });
  assert.equal(travRes.status, 403);
  assert.equal(travRes.json.code, 'PATH_TRAVERSAL_BLOCKED');

  const symRes = await srv.req('POST', '/api/orders/result', {
    orderId: 'ord-val-1',
    taskId: 'SEG1',
    artifact: 'media/escape.mp4',
  });
  assert.equal(symRes.status, 403);
  assert.equal(symRes.json.code, 'PATH_TRAVERSAL_BLOCKED');

  // Finish blocked while task incomplete
  const incFin = await srv.req('POST', '/api/orders/finish', { orderId: 'ord-val-1', qc: FULL_QC });
  assert.equal(incFin.status, 422);
  assert.equal(incFin.json.code, 'ORDER_TASKS_INCOMPLETE');

  // Valid backfill now succeeds
  const okBackfill = await srv.req('POST', '/api/orders/result', {
    orderId: 'ord-val-1',
    taskId: 'SEG1',
    artifact: 'media/real.mp4',
  });
  assert.equal(okBackfill.status, 200);

  // Explicit missing / empty / corrupt outputPath must FAIL (never false pass)
  const missOut = await srv.req('POST', '/api/orders/finish', {
    orderId: 'ord-val-1',
    qc: FULL_QC,
    outputPath: 'exports/not-there.mp4',
  });
  assert.equal(missOut.status, 422);
  assert.equal(missOut.json.code, 'STITCH_OUTPUT_NOT_FOUND');

  const emptyOut = await srv.req('POST', '/api/orders/finish', {
    orderId: 'ord-val-1',
    qc: FULL_QC,
    outputPath: 'media/empty.mp4',
  });
  assert.equal(emptyOut.status, 422);
  assert.equal(emptyOut.json.code, 'STITCH_OUTPUT_EMPTY');

  const fakeOut = await srv.req('POST', '/api/orders/finish', {
    orderId: 'ord-val-1',
    qc: FULL_QC,
    outputPath: 'media/fake.mp4',
  });
  assert.equal(fakeOut.status, 422);
  assert.equal(fakeOut.json.code, 'STITCH_OUTPUT_INVALID_MEDIA');

  // Delete artifact before finish -> must fail, NOT falsely mark stitched
  fs.unlinkSync(realClip);
  const deletedArtFin = await srv.req('POST', '/api/orders/finish', {
    orderId: 'ord-val-1',
    qc: FULL_QC,
  });
  assert.equal(deletedArtFin.status, 422);
  assert.equal(deletedArtFin.json.code, 'ARTIFACT_NOT_FOUND');

  const stillQc = await srv.req('GET', '/api/orders?id=ord-val-1');
  assert.equal(stillQc.json.order.status, 'qc');

  // Restore real clip and verify explicit valid outputPath passes
  makeTinyMp4(realClip, 0.5, 'cyan');
  const verifiedOut = makeTinyMp4(path.join(projDir, 'exports', 'manual-final.mp4'), 0.7, 'magenta');
  const explicitOk = await srv.req('POST', '/api/orders/finish', {
    orderId: 'ord-val-1',
    qc: FULL_QC,
    outputPath: 'exports/manual-final.mp4',
  });
  assert.equal(explicitOk.status, 200);
  assert.equal(explicitOk.json.order.status, 'stitched');
  assert.equal(explicitOk.json.stitch.path, fs.realpathSync(verifiedOut));
  assert.ok(explicitOk.json.stitch.durationSec > 0.5);
});

test('order closure: unscoped order stitches real mp4 and corrupt json fails closed', async (t) => {
  const dataDir = makeTempDir();
  const srv = await startServer(dataDir);
  t.after(async () => {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  makeTinyMp4(path.join(dataDir, 'media', 'u1.mp4'), 0.4, 'orange');
  const createRes = await srv.req('POST', '/api/orders', {
    id: 'ord-unscoped-1',
    segments: [{ id: 'SEG1', firstFrame: 'a.png', shots: [] }],
  });
  assert.equal(createRes.status, 200);

  const resBackfill = await srv.req('POST', '/api/orders/result', {
    orderId: 'ord-unscoped-1',
    taskId: 'SEG1',
    artifact: 'media/u1.mp4',
  });
  assert.equal(resBackfill.status, 200);

  const resFinish = await srv.req('POST', '/api/orders/finish', {
    orderId: 'ord-unscoped-1',
    qc: FULL_QC,
    width: 160,
    height: 120,
    fps: 15,
  });
  assert.equal(resFinish.status, 200);
  assert.equal(resFinish.json.order.status, 'stitched');
  const outPath = resFinish.json.stitch.path;
  assert.ok(fs.existsSync(outPath));
  assert.equal(hasFtyp(outPath), true);
  assert.ok(probeDurationSec(outPath) > 0.25);

  // Corrupt JSON fails strictly instead of silently returning empty state
  const badFile = path.join(dataDir, 'orders', 'bad-corrupt.json');
  fs.writeFileSync(badFile, '{broken-json', 'utf-8');
  const badGet = await srv.req('GET', '/api/orders?id=bad-corrupt');
  assert.equal(badGet.status, 500);
  assert.equal(badGet.json.code, 'CORRUPT_JSON');
});
