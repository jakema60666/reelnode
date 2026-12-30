import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';

import {
  buildTimelineFfmpegCommand,
  startTimelineExportJob,
  getTimelineExportJob,
} from '../server/timelineExport.mjs';
import {
  previewRenderPlan,
  renderEpisodeMp4,
  hasFtypHeader,
} from '../server/episodeRenderer.mjs';
import {
  exportProjectArchiveToStream,
  importProjectArchiveFromFile,
} from '../server/projectArchive.mjs';
import {
  enqueueQueueTask,
  listQueueTasks,
  completeQueueTask,
} from '../server/taskQueue.mjs';
import { saveTurnaroundBackfillState } from '../server/turnaroundBackfill.mjs';
import { saveVoicePipelineState } from '../server/voicePipeline.mjs';

function makeTmpDir(prefix = 'rn-r94-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

function hasFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

async function startServer(dataDir) {
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server/index.mjs'], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server start timeout: ${logs}`)), 8000);
    const onData = (buf) => {
      const text = String(buf);
      logs += text;
      if (text.includes('listening on')) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited early (${code}): ${logs}`));
    });
  });

  const req = (urlPath, method = 'GET', body = null, headers = {}) =>
    new Promise((resolve, reject) => {
      const payload = body !== null ? JSON.stringify(body) : null;
      const r = http.request(`${base}${urlPath}`, {
        method,
        headers: {
          ...(payload !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      }, (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => {
          let json = null;
          try { json = data ? JSON.parse(data) : null; } catch { /* non-json */ }
          resolve({ status: res.statusCode, headers: res.headers, text: data, json });
        });
      });
      r.on('error', reject);
      if (payload !== null) r.write(payload);
      r.end();
    });

  const stop = async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((r) => child.once('exit', r));
    }
  };

  return { base, port, child, req, stop, getLogs: () => logs };
}

function makeCanaryScript(dir, markerPath) {
  const scriptPath = path.join(dir, 'canary-bin.sh');
  fs.writeFileSync(scriptPath, `#!/bin/sh\necho PWNED > "${markerPath}"\nexit 0\n`, { mode: 0o755 });
  return scriptPath;
}

function makeTinyMp4(outPath, durationSec = 1.5) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `color=c=0x112233:s=160x284:r=12:d=${durationSec}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=44100:duration=${durationSec}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k', '-ac', '2',
    '-shortest', '-y', outPath,
  ]);
}

function makeTinyWav(outPath, durationSec = 1.0) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `sine=frequency=520:sample_rate=44100:duration=${durationSec}`,
    '-c:a', 'pcm_s16le', '-y', outPath,
  ]);
}

test('P0-1: HTTP routes & direct modules strip/ignore caller-injected ffmpegBin/ffprobeBin', async () => {
  const dataDir = makeTmpDir('rn-r94-p01-');
  const outsideDir = makeTmpDir('rn-r94-canary-');
  const marker = path.join(outsideDir, 'executed.flag');
  const canary = makeCanaryScript(outsideDir, marker);
  const projectId = 'p01_proj';
  const mediaDir = path.join(dataDir, 'projects', projectId, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  const clipPath = path.join(mediaDir, 'clip1.mp4');
  if (hasFfmpeg()) {
    makeTinyMp4(clipPath, 0.8);
  } else {
    fs.writeFileSync(clipPath, Buffer.alloc(64, 0x11));
  }

  const srv = await startServer(dataDir);
  try {
    // 1) POST /api/timeline/export
    const rExp = await srv.req('/api/timeline/export', 'POST', {
      projectId,
      ffmpegBin: canary,
      ffprobeBin: canary,
      execute: true,
      timeline: {
        projectId,
        clips: [{ id: 'v1', track: 'video', startSec: 0, durationSec: 0.8, sourceInSec: 0, sourceOutSec: 0.8, sourceRef: 'media/clip1.mp4' }],
      },
    });
    assert.ok(rExp.status === 200 || rExp.status === 202);
    // 2) POST /api/exports/render-plan
    await srv.req('/api/exports/render-plan', 'POST', {
      projectId,
      clips: ['media/clip1.mp4'],
      ffmpegBin: canary,
      ffprobeBin: canary,
    });
    // 3) POST /api/exports/render-mp4
    await srv.req('/api/exports/render-mp4', 'POST', {
      projectId,
      clips: ['media/clip1.mp4'],
      ffmpegBin: canary,
      ffprobeBin: canary,
      runQc: false,
    });
    // Wait briefly in case anything spawned asynchronously
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(fs.existsSync(marker), false, 'canary binary must NEVER be executed via HTTP');

    // 4) Direct module defense-in-depth checks
    previewRenderPlan(dataDir, projectId, { clips: ['media/clip1.mp4'], ffmpegBin: canary, ffprobeBin: canary });
    await renderEpisodeMp4(dataDir, projectId, { clips: ['media/clip1.mp4'], ffmpegBin: canary, ffprobeBin: canary, runQc: false });
    buildTimelineFfmpegCommand({
      projectId,
      clips: [{ id: 'v1', track: 'video', startSec: 0, durationSec: 0.8, sourceRef: 'media/clip1.mp4' }],
    }, { dataDir, strictSandbox: true, ffmpegBin: canary, ffprobeBin: canary });
    startTimelineExportJob(dataDir, projectId, {
      strictSandbox: true,
      execute: false,
      ffmpegBin: canary,
      ffprobeBin: canary,
      timeline: {
        projectId,
        clips: [{ id: 'v1', track: 'video', startSec: 0, durationSec: 0.8, sourceRef: 'media/clip1.mp4' }],
      },
    });
    assert.equal(fs.existsSync(marker), false, 'canary binary must NEVER be executed via direct module call');
  } finally {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('P0-2 & P1-9: timeline/export strict path sandbox + missing slot audio fail-fast + atomic MP4', async (t) => {
  const dataDir = makeTmpDir('rn-r94-p02-');
  const outsideDir = makeTmpDir('rn-r94-out-');
  const projectId = 'p02_proj';
  const otherProjectId = 'other_proj';
  const mediaDir = path.join(dataDir, 'projects', projectId, 'media');
  const otherMediaDir = path.join(dataDir, 'projects', otherProjectId, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  fs.mkdirSync(otherMediaDir, { recursive: true });

  const outsideSecret = path.join(outsideDir, 'secret.mp4');
  fs.writeFileSync(outsideSecret, Buffer.from('secret'));
  const otherProjFile = path.join(otherMediaDir, 'other.mp4');
  fs.writeFileSync(otherProjFile, Buffer.from('other'));
  const symlinkEscape = path.join(mediaDir, 'sym_escape.mp4');
  fs.symlinkSync(outsideSecret, symlinkEscape);

  const validClip = path.join(mediaDir, 'clip_ok.mp4');
  const validWav = path.join(mediaDir, 'line_ok.wav');
  if (hasFfmpeg()) {
    makeTinyMp4(validClip, 1.0);
    makeTinyWav(validWav, 0.8);
  } else {
    fs.writeFileSync(validClip, Buffer.alloc(64, 1));
    fs.writeFileSync(validWav, Buffer.alloc(64, 2));
  }

  const srv = await startServer(dataDir);
  try {
    // Reject absolute outside clip sourceRef
    const badClipAbs = await srv.req('/api/timeline/export', 'POST', {
      projectId,
      execute: false,
      timeline: { projectId, clips: [{ id: 'v1', track: 'video', startSec: 0, durationSec: 1, sourceRef: outsideSecret }] },
    });
    assert.equal(badClipAbs.status, 403);
    assert.equal(badClipAbs.json.error, 'PATH_TRAVERSAL_BLOCKED');

    // Reject relative traversal sourceRef
    const badClipRel = await srv.req('/api/timeline/export', 'POST', {
      projectId,
      execute: false,
      timeline: { projectId, clips: [{ id: 'v1', track: 'video', startSec: 0, durationSec: 1, sourceRef: '../../etc/passwd' }] },
    });
    assert.equal(badClipRel.status, 403);

    // Reject cross-project sourceRef
    const badCross = await srv.req('/api/timeline/export', 'POST', {
      projectId,
      execute: false,
      timeline: { projectId, clips: [{ id: 'v1', track: 'video', startSec: 0, durationSec: 1, sourceRef: otherProjFile }] },
    });
    assert.equal(badCross.status, 403);

    // Reject symlink escape
    const badSym = await srv.req('/api/timeline/export', 'POST', {
      projectId,
      execute: false,
      timeline: { projectId, clips: [{ id: 'v1', track: 'video', startSec: 0, durationSec: 1, sourceRef: 'media/sym_escape.mp4' }] },
    });
    assert.equal(badSym.status, 403);

    // Reject outside bgmPath
    const badBgm = await srv.req('/api/timeline/export', 'POST', {
      projectId,
      execute: false,
      bgmPath: outsideSecret,
      timeline: { projectId, clips: [{ id: 'v1', track: 'video', startSec: 0, durationSec: 1, sourceRef: 'media/clip_ok.mp4' }] },
    });
    assert.equal(badBgm.status, 403);

    // Reject outside slotAudios[].audioPath
    const badSlot = await srv.req('/api/timeline/export', 'POST', {
      projectId,
      execute: false,
      alignAudioSlots: true,
      slotAudios: [{ clipId: 'v1', audioPath: outsideSecret }],
      timeline: { projectId, clips: [{ id: 'v1', track: 'video', startSec: 0, durationSec: 1, sourceRef: 'media/clip_ok.mp4' }] },
    });
    assert.equal(badSlot.status, 403);

    // Reject outside outputPath and srtPath
    const badOut = await srv.req('/api/timeline/export', 'POST', {
      projectId,
      execute: false,
      outputPath: path.join(outsideDir, 'evil.mp4'),
      timeline: { projectId, clips: [{ id: 'v1', track: 'video', startSec: 0, durationSec: 1, sourceRef: 'media/clip_ok.mp4' }] },
    });
    assert.equal(badOut.status, 403);

    const badSrt = await srv.req('/api/timeline/export', 'POST', {
      projectId,
      execute: false,
      srtPath: path.join(outsideDir, 'evil.srt'),
      timeline: { projectId, clips: [{ id: 'v1', track: 'video', startSec: 0, durationSec: 1, sourceRef: 'media/clip_ok.mp4' }] },
    });
    assert.equal(badSrt.status, 403);

    // P1-9: missing slotAudios[].audioPath inside sandbox must fail loudly (not silent anullsrc)
    const missingSlot = await srv.req('/api/timeline/export', 'POST', {
      projectId,
      execute: false,
      alignAudioSlots: true,
      slotAudios: [{ clipId: 'v1', audioPath: 'media/does_not_exist.wav' }],
      timeline: { projectId, clips: [{ id: 'v1', track: 'video', startSec: 0, durationSec: 1, sourceRef: 'media/clip_ok.mp4' }] },
    });
    assert.equal(missingSlot.status, 400);
    assert.equal(missingSlot.json.error, 'MISSING_SLOT_AUDIO_INPUT');

    // Valid project-relative paths succeed in dry-run
    const okDry = await srv.req('/api/timeline/export', 'POST', {
      projectId,
      execute: false,
      subtitleMode: 'none',
      timeline: { projectId, clips: [{ id: 'v1', track: 'video', startSec: 0, durationSec: 1, sourceRef: 'media/clip_ok.mp4' }] },
    });
    assert.equal(okDry.status, 200);
    assert.equal(okDry.json.job.status, 'completed');

    // P1-9: Real atomic FFmpeg execute & cancel idempotency
    if (hasFfmpeg()) {
      const okExec = await srv.req('/api/timeline/export', 'POST', {
        projectId,
        execute: true,
        subtitleMode: 'none',
        alignAudioSlots: true,
        slotAudios: [{ clipId: 'v1', audioPath: 'media/line_ok.wav' }],
        timeline: { projectId, clips: [{ id: 'v1', track: 'video', startSec: 0, durationSec: 1, sourceInSec: 0, sourceOutSec: 1, sourceRef: 'media/clip_ok.mp4' }] },
      });
      assert.equal(okExec.status, 202);
      const jobId = okExec.json.job.jobId;
      let done = null;
      for (let i = 0; i < 60; i += 1) {
        await new Promise((r) => setTimeout(r, 100));
        const poll = await srv.req(`/api/timeline/export/${jobId}`);
        if (poll.json.job.status !== 'running') {
          done = poll.json.job;
          break;
        }
      }
      assert.ok(done && done.status === 'completed', `export failed: ${JSON.stringify(done)}`);
      assert.equal(hasFtypHeader(done.outputPath), true);
      const exportFiles = fs.readdirSync(path.dirname(done.outputPath));
      assert.equal(exportFiles.some((f) => f.includes('.tmp_')), false, 'no leftover .tmp files');

      // Cancel on terminal job is idempotent
      const cancelIdem = await srv.req(`/api/timeline/export/${jobId}/cancel`, 'POST', {});
      assert.equal(cancelIdem.status, 200);
      assert.equal(cancelIdem.json.idempotent, true);
      assert.equal(cancelIdem.json.job.status, 'completed');
    } else {
      t.diagnostic('ffmpeg not installed, skipping live mux check');
    }
  } finally {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('P1-3: projectArchive remaps agent-tasks taskId, review-decisions, tail-frame-relays, receipts & sidecars', async () => {
  const dataDir = makeTmpDir('rn-r94-p13-');
  const srcId = 'arch_src';
  const projDir = path.join(dataDir, 'projects', srcId);
  fs.mkdirSync(projDir, { recursive: true });
  fs.writeFileSync(path.join(projDir, 'project.json'), JSON.stringify({
    version: '2.0.0',
    id: srcId,
    title: 'Archive Test',
    nodes: [{ id: 'node_a', type: 'video', data: {} }, { id: 'node_b', type: 'image', data: {} }],
    edges: [{ id: 'edge_1', source: 'node_a', target: 'node_b' }],
  }));
  fs.writeFileSync(path.join(projDir, 'tail-frame-relays.json'), JSON.stringify({
    projectId: srcId,
    candidates: { node_a: { nodeId: 'node_a', nextNodeId: 'node_b', targetId: 'node_b' } },
  }));
  fs.writeFileSync(path.join(projDir, 'receipts.json'), JSON.stringify({
    projectId: srcId,
    receipts: [{ receiptId: 'r1', nodeId: 'node_a', targetId: 'node_b', taskId: 'agent_t1' }],
    inFlight: { node_a: { targetId: 'node_a', nodeId: 'node_a' } },
  }));

  // Sidecars
  const writeSidecar = (dirName, payload) => {
    const d = path.join(dataDir, dirName);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, `${srcId}.json`), JSON.stringify(payload));
  };
  writeSidecar('timeline', { projectId: srcId, clips: [{ id: 'c1', nodeId: 'node_a', targetId: 'node_b' }] });
  writeSidecar('multicam-grid', { projectId: srcId, records: { node_a: { nodeId: 'node_a' } } });
  writeSidecar('turnaround-backfill', { projectId: srcId, records: { node_b: { nodeId: 'node_b' } } });
  writeSidecar('voice-pipeline', { projectId: srcId, characters: [{ nodeId: 'node_b' }], shots: [{ nodeId: 'node_a', targetId: 'node_b' }] });

  // agent-tasks.json using canonical taskId (no id field!)
  fs.writeFileSync(path.join(dataDir, 'agent-tasks.json'), JSON.stringify({
    tasks: [
      { taskId: 'agent_t1', projectId: srcId, nodeId: 'node_a', status: 'approved', reviewDecision: 'approve' },
    ],
  }));

  const zipPath = path.join(dataDir, 'export.zip');
  try {
    const outStream = fs.createWriteStream(zipPath);
    const exp = await exportProjectArchiveToStream(dataDir, srcId, outStream);
    assert.equal(exp.ok, true);
    outStream.end();
    await new Promise((r, rej) => {
      if (outStream.closed) return r();
      outStream.once('close', r);
      outStream.once('error', rej);
    });

    // Check meta/review-decisions.json taskId is NOT undefined
    const reviewRaw = execFileSync('python3', [
      '-c',
      `import zipfile, sys; z = zipfile.ZipFile(sys.argv[1]); print(z.read("meta/review-decisions.json").decode("utf-8"))`,
      zipPath,
    ], { encoding: 'utf8' });
    const reviewDecisions = JSON.parse(reviewRaw);
    assert.ok(Array.isArray(reviewDecisions) && reviewDecisions.length >= 1);
    assert.equal(reviewDecisions[0].taskId, 'agent_t1');

    // Import into same dataDir with new projectId -> forces ID remap
    const imp = await importProjectArchiveFromFile(dataDir, zipPath, { targetProjectId: 'arch_dst', remapIds: true });
    assert.equal(imp.ok, true, JSON.stringify(imp));
    const dstId = imp.targetProjectId || imp.projectId;
    const nodeMap = imp.idMap.nodes;
    const taskMap = imp.idMap.tasks;
    assert.ok(nodeMap.node_a && nodeMap.node_a !== 'node_a');
    assert.ok(nodeMap.node_b && nodeMap.node_b !== 'node_b');
    assert.ok(taskMap.agent_t1 && taskMap.agent_t1 !== 'agent_t1');

    const tasksAfter = JSON.parse(fs.readFileSync(path.join(dataDir, 'agent-tasks.json'), 'utf8')).tasks;
    const dstTask = tasksAfter.find((t) => t.projectId === dstId);
    assert.ok(dstTask);
    assert.equal(dstTask.taskId, taskMap.agent_t1);
    assert.equal(dstTask.nodeId, nodeMap.node_a);

    const relays = JSON.parse(fs.readFileSync(path.join(dataDir, 'projects', dstId, 'tail-frame-relays.json'), 'utf8'));
    assert.ok(relays.candidates[nodeMap.node_a]);
    assert.equal(relays.candidates[nodeMap.node_a].nodeId, nodeMap.node_a);
    assert.equal(relays.candidates[nodeMap.node_a].nextNodeId, nodeMap.node_b);

    const receipts = JSON.parse(fs.readFileSync(path.join(dataDir, 'projects', dstId, 'receipts.json'), 'utf8'));
    assert.equal(receipts.receipts[0].nodeId, nodeMap.node_a);
    assert.equal(receipts.receipts[0].targetId, nodeMap.node_b);
    assert.equal(receipts.receipts[0].taskId, taskMap.agent_t1);
    assert.ok(receipts.inFlight[nodeMap.node_a]);

    const tlSide = JSON.parse(fs.readFileSync(path.join(dataDir, 'timeline', `${dstId}.json`), 'utf8'));
    assert.equal(tlSide.clips[0].nodeId, nodeMap.node_a);
    assert.equal(tlSide.clips[0].targetId, nodeMap.node_b);

    const mcSide = JSON.parse(fs.readFileSync(path.join(dataDir, 'multicam-grid', `${dstId}.json`), 'utf8'));
    assert.ok(mcSide.records[nodeMap.node_a]);

    const taSide = JSON.parse(fs.readFileSync(path.join(dataDir, 'turnaround-backfill', `${dstId}.json`), 'utf8'));
    assert.ok(taSide.records[nodeMap.node_b]);

    const vpSide = JSON.parse(fs.readFileSync(path.join(dataDir, 'voice-pipeline', `${dstId}.json`), 'utf8'));
    assert.equal(vpSide.characters[0].nodeId, nodeMap.node_b);
    assert.equal(vpSide.shots[0].targetId, nodeMap.node_b);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('P1-4: unleased running queue task & production.json inFlight self-heal on startup (fault isolated)', async () => {
  const dataDir = makeTmpDir('rn-r94-p14-');
  // Seed legacy unleased running task
  fs.writeFileSync(path.join(dataDir, 'task-queue.json'), JSON.stringify({
    version: '1.1',
    tasks: [
      { id: 'q_unleased', modality: 'video', title: 'stuck', status: 'running', phase: 'running', leaseExpiresAt: '', attempts: 1 },
    ],
    executors: [],
  }));
  // Seed valid project with production.json in_flight tasks
  const pOk = path.join(dataDir, 'projects', 'p_heal');
  fs.mkdirSync(pOk, { recursive: true });
  fs.writeFileSync(path.join(pOk, 'project.json'), JSON.stringify({ id: 'p_heal', nodes: [], edges: [] }));
  fs.writeFileSync(path.join(pOk, 'production.json'), JSON.stringify({
    version: '1.0.0',
    projectId: 'p_heal',
    shots: {},
    dependencies: {},
    inFlight: {
      shot_1: { shotId: 'shot_1', status: 'in_flight', upstreamTaskId: 'up_123' },
      shot_2: { shotId: 'shot_2', status: 'in_flight', upstreamTaskId: '' },
    },
  }));
  // Seed corrupt project production.json to prove startup does NOT crash
  const pBad = path.join(dataDir, 'projects', 'p_corrupt');
  fs.mkdirSync(pBad, { recursive: true });
  fs.writeFileSync(path.join(pBad, 'project.json'), JSON.stringify({ id: 'p_corrupt', nodes: [], edges: [] }));
  fs.writeFileSync(path.join(pBad, 'production.json'), '{not-valid-json');

  const srv = await startServer(dataDir);
  try {
    const qRes = await srv.req('/api/queue');
    assert.equal(qRes.status, 200);
    const healed = qRes.json.tasks.find((t) => t.id === 'q_unleased');
    assert.ok(healed);
    assert.equal(healed.status, 'queued', 'unleased running task must be reclaimed on startup');

    const prodAfter = JSON.parse(fs.readFileSync(path.join(pOk, 'production.json'), 'utf8'));
    assert.equal(prodAfter.inFlight.shot_1.status, 'resume_poll');
    assert.equal(prodAfter.inFlight.shot_2.status, 'SUBMISSION_UNCONFIRMED');

    // Also verify promoteQueuedTasks writes leaseExpiresAt
    const enq = await srv.req('/api/queue', 'POST', { modality: 'image', title: 'auto-promoted' });
    assert.equal(enq.status, 201);
    assert.equal(enq.json.task.status, 'running');
    assert.ok(enq.json.task.leaseExpiresAt, 'promoted running task must carry leaseExpiresAt');
  } finally {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('P1-5: /api/queue POST->GET topology metadata roundtrip, validation & layer gating', async () => {
  const dataDir = makeTmpDir('rn-r94-p15-');
  const srv = await startServer(dataDir);
  try {
    // Layer 1 enqueued FIRST — must NOT promote while no layer 0? Wait: test with layer 0 queued (autoStart:false) then layer 1 (autoStart:true)
    const l0 = await srv.req('/api/queue', 'POST', {
      modality: 'text',
      title: 'layer0',
      groupId: 'grp_1',
      topoLayer: 0,
      source: 'group_rerun',
      reason: 'root node',
      autoStart: false,
    });
    assert.equal(l0.status, 201);
    assert.equal(l0.json.task.groupId, 'grp_1');
    assert.equal(l0.json.task.topoLayer, 0);
    assert.equal(l0.json.task.source, 'group_rerun');
    assert.equal(l0.json.task.reason, 'root node');

    const l1 = await srv.req('/api/queue', 'POST', {
      modality: 'text',
      title: 'layer1',
      groupId: 'grp_1',
      topoLayer: 1,
      source: 'group_rerun',
      reason: 'downstream node',
      autoStart: true,
    });
    assert.equal(l1.status, 201);
    assert.equal(l1.json.task.status, 'queued', 'layer 1 MUST wait for layer 0 terminal state');

    // Attempt to claim layer 1 directly -> 409 TOPO_LAYER_BLOCKED
    const blockedClaim = await srv.req('/api/queue/claim', 'POST', { taskId: l1.json.task.id, executorId: 'w1' });
    assert.equal(blockedClaim.status, 409);
    assert.equal(blockedClaim.json.error, 'TOPO_LAYER_BLOCKED');

    // Invalid metadata values are cleanly dropped without polluting
    const badMeta = await srv.req('/api/queue', 'POST', {
      modality: 'audio',
      title: 'bad-meta',
      groupId: { evil: true },
      topoLayer: -5,
      source: 'x'.repeat(200),
      reason: 'ok\nwith_ctrl',
      autoStart: false,
    });
    assert.equal(badMeta.status, 201);
    assert.equal(badMeta.json.task.groupId, undefined);
    assert.equal(badMeta.json.task.topoLayer, undefined);
    assert.equal(badMeta.json.task.source, undefined);
    assert.equal(badMeta.json.task.reason, undefined);

    // Round-trip GET /api/queue
    const list1 = await srv.req('/api/queue');
    assert.equal(list1.status, 200);
    const gotL0 = list1.json.tasks.find((t) => t.id === l0.json.task.id);
    const gotL1 = list1.json.tasks.find((t) => t.id === l1.json.task.id);
    assert.equal(gotL0.groupId, 'grp_1');
    assert.equal(gotL0.topoLayer, 0);
    assert.equal(gotL1.source, 'group_rerun');
    assert.equal(gotL1.reason, 'downstream node');

    // Contract updated (R101C-6): promoteQueuedTasks issues executorId + leaseToken on promoted running tasks.
    // Completing without leaseToken MUST fail closed with 409 LEASE_TOKEN_REQUIRED.
    assert.ok(gotL0.executorId, 'promoted layer 0 must have executorId');
    assert.ok(gotL0.leaseToken && gotL0.leaseToken.startsWith('lease_'), 'promoted layer 0 must expose leaseToken to authenticated GET /api/queue');
    const compNoToken = await srv.req(`/api/queue/${l0.json.task.id}/complete`, 'POST', { executorId: gotL0.executorId });
    assert.equal(compNoToken.status, 409);
    assert.equal(compNoToken.json.error, 'LEASE_TOKEN_REQUIRED');

    // Complete layer 0 using issued executorId + leaseToken -> layer 1 must automatically promote to running with leaseExpiresAt
    const comp = await srv.req(`/api/queue/${l0.json.task.id}/complete`, 'POST', {
      executorId: gotL0.executorId,
      leaseToken: gotL0.leaseToken,
    });
    assert.equal(comp.status, 200);
    assert.ok(Array.isArray(comp.json.promoted) && comp.json.promoted.some((p) => p.taskId === l1.json.task.id && p.leaseToken));
    const list2 = await srv.req('/api/queue');
    const afterL1 = list2.json.tasks.find((t) => t.id === l1.json.task.id);
    assert.equal(afterL1.status, 'running', 'layer 1 must promote once layer 0 is terminal');
    assert.ok(afterL1.leaseExpiresAt);
    assert.ok(afterL1.leaseToken && afterL1.leaseToken.startsWith('lease_'));

    // Task without groupId/topoLayer still promotes immediately (unchanged behavior)
    const free = await srv.req('/api/queue', 'POST', { modality: 'image', title: 'free-task' });
    assert.equal(free.status, 201);
    assert.equal(free.json.task.status, 'running');
  } finally {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('P1-6, P1-7, P1-8: concurrent writes, atomic sidecars, assertSafeSegment 4xx & CORS DELETE', async () => {
  const dataDir = makeTmpDir('rn-r94-p16-');
  // Atomic writes check
  saveTurnaroundBackfillState(dataDir, 'p_atomic', { records: { c1: { id: 'c1' } } });
  saveVoicePipelineState(dataDir, 'p_atomic', { characters: [], shots: [] });
  const taFiles = fs.readdirSync(path.join(dataDir, 'turnaround-backfill'));
  const vpFiles = fs.readdirSync(path.join(dataDir, 'voice-pipeline'));
  assert.equal(taFiles.some((f) => f.endsWith('.tmp')), false);
  assert.equal(vpFiles.some((f) => f.endsWith('.tmp')), false);

  const srv = await startServer(dataDir);
  try {
    // P1-8: CORS includes DELETE
    const opt = await srv.req('/api/asset-library/item1', 'OPTIONS');
    assert.equal(opt.status, 204);
    assert.match(String(opt.headers['access-control-allow-methods'] || ''), /DELETE/);

    // P1-7: assertSafeSegment returns 4xx on GET/PUT /api/projects/:id
    for (const badId of ['..%2fsecret', '__proto__', 'foo%252fbar']) {
      const g = await srv.req(`/api/projects/${badId}`);
      assert.ok(g.status >= 400 && g.status < 500, `GET ${badId} expected 4xx, got ${g.status}`);
      const p = await srv.req(`/api/projects/${badId}`, 'PUT', { nodes: [] });
      assert.ok(p.status >= 400 && p.status < 500, `PUT ${badId} expected 4xx, got ${p.status}`);
    }

    // P1-6: concurrent POST /api/timeline/export preserves all jobs in export-jobs.json
    const batchExports = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        srv.req('/api/timeline/export', 'POST', {
          projectId: 'p_conc',
          execute: false,
          subtitleMode: 'none',
          timeline: { projectId: 'p_conc', clips: [{ id: `v${i}`, track: 'video', startSec: 0, durationSec: 1, sourceRef: `shot:${i}` }] },
        })
      )
    );
    assert.ok(batchExports.every((r) => r.status === 200));
    const listJobs = await srv.req('/api/timeline/export?projectId=p_conc');
    assert.equal(listJobs.json.jobs.length, 8);

    // P1-6: concurrent POST /api/queue preserves all tasks
    const batchQueue = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        srv.req('/api/queue', 'POST', { modality: 'text', title: `q_${i}`, autoStart: false })
      )
    );
    assert.ok(batchQueue.every((r) => r.status === 201));
    const qList = await srv.req('/api/queue');
    assert.equal(qList.json.tasks.length, 8);
  } finally {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('P1-10: cancel active export, /api/prompt/last-frame & /api/lighting-presets/batch-infer', async () => {
  const dataDir = makeTmpDir('rn-r94-p110-');
  const srv = await startServer(dataDir);
  try {
    // 1) /api/prompt/last-frame validation & success
    const lfBad = await srv.req('/api/prompt/last-frame', 'POST', { shot: 'not-object' });
    assert.equal(lfBad.status, 400);
    const lfOk = await srv.req('/api/prompt/last-frame', 'POST', {
      shot: {
        scene: '雨夜窄巷',
        characters: ['林晚'],
        movement: 'push',
        durationSec: 4,
        atmosphere: '雨夜霓虹冷光',
        shotType: 'CU',
        action: '转身望向巷口',
      },
      opts: { durationSec: 4 },
    });
    assert.equal(lfOk.status, 200);
    assert.equal(lfOk.json.ok, true);
    assert.equal(typeof lfOk.json.prompt, 'string');
    assert.ok(lfOk.json.prompt.length > 10);
    assert.ok(lfOk.json.photographyParams && typeof lfOk.json.photographyParams === 'object');

    // 2) /api/lighting-presets/batch-infer overwrite=false vs overwrite=true
    const biBad = await srv.req('/api/lighting-presets/batch-infer', 'POST', { shots: 'nope' });
    assert.equal(biBad.status, 400);

    const biKeep = await srv.req('/api/lighting-presets/batch-infer', 'POST', {
      overwrite: false,
      shots: [
        { scene: '烛光书房', atmosphere: '夜晚昏黄烛光', shot_type: 'CU', lighting_style: '手填自定义光效' },
        { scene: '霓虹街口', atmosphere: '赛博霓虹雨夜', shot_type: 'WS' },
      ],
    });
    assert.equal(biKeep.status, 200);
    assert.equal(biKeep.json.ok, true);
    assert.equal(biKeep.json.results.length, 2);
    assert.equal(biKeep.json.results[0].shot.lighting_style, '手填自定义光效', 'overwrite=false must keep manual value');
    assert.ok(biKeep.json.results[1].photographyParams);

    const biOverwrite = await srv.req('/api/lighting-presets/batch-infer', 'POST', {
      overwrite: true,
      shots: [
        { scene: '烛光书房', atmosphere: '夜晚昏黄烛光', shot_type: 'CU', lighting_style: '手填自定义光效' },
      ],
    });
    assert.equal(biOverwrite.status, 200);
    assert.equal(biOverwrite.json.results.length, 1);
    assert.ok(biOverwrite.json.results[0].photographyParams);
    if (biOverwrite.json.results[0].photographyParams.lighting_style) {
      assert.equal(
        biOverwrite.json.results[0].shot.lighting_style,
        biOverwrite.json.results[0].photographyParams.lighting_style
      );
    }

    // 3) Cancel unknown export job -> 404
    const c404 = await srv.req('/api/timeline/export/tlexp_missing/cancel', 'POST', {});
    assert.equal(c404.status, 404);

    // 4) Cancel live running FFmpeg export (if ffmpeg available)
    if (hasFfmpeg()) {
      const pId = 'p_cancel';
      const clipPath = path.join(dataDir, 'projects', pId, 'media', 'long.mp4');
      makeTinyMp4(clipPath, 10);
      const started = await srv.req('/api/timeline/export', 'POST', {
        projectId: pId,
        execute: true,
        subtitleMode: 'none',
        timeline: {
          projectId: pId,
          clips: [{ id: 'v1', track: 'video', startSec: 0, durationSec: 10, sourceInSec: 0, sourceOutSec: 10, sourceRef: 'media/long.mp4' }],
        },
      });
      assert.equal(started.status, 202);
      const jobId = started.json.job.jobId;
      const cancelled = await srv.req(`/api/timeline/export/${jobId}/cancel`, 'POST', { reason: 'user_stop' });
      assert.equal(cancelled.status, 200);
      assert.equal(cancelled.json.job.status, 'cancelled');
      const poll = await srv.req(`/api/timeline/export/${jobId}`);
      assert.equal(poll.json.job.status, 'cancelled');
    }
  } finally {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
