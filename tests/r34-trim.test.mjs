import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_MAX_DRIFT_SEC,
  VALID_TRIM_MODES,
  buildEpisodeStitchArgs,
  hasFtypHeader,
  previewRenderPlan,
  probeClipMediaSync,
  renderEpisodeMp4,
  resolveClipTrimWindow,
} from '../server/episodeRenderer.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_ENTRY = path.join(REPO_ROOT, 'server', 'index.mjs');
const LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.');
const LOOPBACK_URL_RE = new RegExp(`http://${LOOPBACK_IPV4.replace(/\./g, '\\.')}:(\\d+)`);

function isFfmpegAvailable() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function makeColorMp4(outPath, color = 'blue', durationSec = 8, size = '160x120', fps = 15) {
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${size}:d=${durationSec}:r=${fps}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-g', '15', '-movflags', '+faststart',
    '-y', outPath,
  ], { stdio: 'ignore' });
}

function makeColorMp4WithAudio(outPath, color = 'navy', durationSec = 4, freq = 440, size = '160x120') {
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${size}:d=${durationSec}:r=15`,
    '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=${durationSec}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-ac', '2', '-ar', '44100',
    '-shortest', '-movflags', '+faststart',
    '-y', outPath,
  ], { stdio: 'ignore' });
}

function makeThreeBandMp4(outPath, bandSec = 1, size = '64x64', fps = 15) {
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `color=c=red:s=${size}:d=${bandSec}:r=${fps}`,
    '-f', 'lavfi', '-i', `color=c=green:s=${size}:d=${bandSec}:r=${fps}`,
    '-f', 'lavfi', '-i', `color=c=blue:s=${size}:d=${bandSec}:r=${fps}`,
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
    '-map', '[v]',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-g', String(fps), '-movflags', '+faststart',
    '-y', outPath,
  ], { stdio: 'ignore' });
}

function sampleMidFrameRgb(mp4Path) {
  const buf = execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-ss', '0.5',
    '-i', mp4Path,
    '-frames:v', '1',
    '-vf', 'scale=1:1',
    '-f', 'rawvideo',
    '-pix_fmt', 'rgb24',
    '-',
  ], { stdio: ['ignore', 'pipe', 'ignore'] });
  assert.ok(buf.length >= 3, 'Expected RGB24 pixel output');
  return [buf[0], buf[1], buf[2]];
}

async function startServer(dataDir, token) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER_ENTRY], {
      env: {
        ...process.env,
        PORT: '0',
        HOST: LOOPBACK_IPV4,
        DATA_DIR: dataDir,
        REELNODE_ACCESS_TOKEN: token,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Server start timeout. stdout=${out} stderr=${err}`));
    }, 8000);
    child.stdout.on('data', (chunk) => {
      out += chunk.toString();
      const m = LOOPBACK_URL_RE.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve({ child, baseUrl: `http://${LOOPBACK_IPV4}:${m[1]}` });
      }
    });
    child.stderr.on('data', (chunk) => { err += chunk.toString(); });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (!LOOPBACK_URL_RE.test(out)) {
        reject(new Error(`Server exited early (${code}): ${err}`));
      }
    });
  });
}

test('resolveClipTrimWindow and buildEpisodeStitchArgs handle head/center/tail/none and invalid options', () => {
  assert.deepEqual(VALID_TRIM_MODES, ['head', 'center', 'tail', 'none']);
  assert.equal(DEFAULT_MAX_DRIFT_SEC, 0.5);

  const head = resolveClipTrimWindow({ targetDurationSec: 5, probedDurationSec: 8, trimMode: 'head', alignToSpec: true });
  assert.equal(head.startSec, undefined);
  assert.equal(head.durationSec, 5);
  assert.equal(head.effectiveStartSec, 0);
  assert.equal(head.effectiveDurationSec, 5);
  assert.equal(head.trimmed, true);

  const center = resolveClipTrimWindow({ targetDurationSec: 5, probedDurationSec: 8, trimMode: 'center', alignToSpec: true });
  assert.equal(center.startSec, 1.5);
  assert.equal(center.durationSec, 5);
  assert.equal(center.effectiveStartSec, 1.5);
  assert.equal(center.trimmed, true);

  const tail = resolveClipTrimWindow({ targetDurationSec: 5, probedDurationSec: 8, trimMode: 'tail', alignToSpec: true });
  assert.equal(tail.startSec, 3);
  assert.equal(tail.durationSec, 5);
  assert.equal(tail.effectiveStartSec, 3);
  assert.equal(tail.trimmed, true);

  const none = resolveClipTrimWindow({ targetDurationSec: 5, probedDurationSec: 8, trimMode: 'none', alignToSpec: true });
  assert.equal(none.startSec, undefined);
  assert.equal(none.durationSec, undefined);
  assert.equal(none.effectiveDurationSec, 8);
  assert.equal(none.trimmed, false);

  const disabled = resolveClipTrimWindow({ targetDurationSec: 5, probedDurationSec: 8, trimMode: 'center', alignToSpec: false });
  assert.equal(disabled.startSec, undefined);
  assert.equal(disabled.durationSec, undefined);
  assert.equal(disabled.trimmed, false);

  const shorter = resolveClipTrimWindow({ targetDurationSec: 8, probedDurationSec: 6.2, trimMode: 'center', alignToSpec: true });
  assert.equal(shorter.startSec, undefined);
  assert.equal(shorter.durationSec, undefined);
  assert.equal(shorter.effectiveDurationSec, 6.2);
  assert.equal(shorter.trimmed, false);

  // buildEpisodeStitchArgs emits pure argv -ss / -t for center trim
  const stitch = buildEpisodeStitchArgs({
    clips: [{ path: '/tmp/shot1.mp4', targetDurationSec: 5, probedDurationSec: 8 }],
    outputPath: '/tmp/out.mp4',
    trimMode: 'center',
    alignToSpec: true,
  });
  assert.equal(stitch.ok, true);
  const ssIdx = stitch.args.indexOf('-ss');
  const tIdx = stitch.args.indexOf('-t');
  const iIdx = stitch.args.indexOf('-i');
  assert.ok(ssIdx >= 0 && stitch.args[ssIdx + 1] === '1.5');
  assert.ok(tIdx >= 0 && stitch.args[tIdx + 1] === '5');
  assert.ok(ssIdx < iIdx && tIdx < iIdx);

  // Explicit startSec preserved when no spec override
  const preserved = resolveClipTrimWindow({
    startSec: 2,
    durationSec: 4,
    probedDurationSec: 10,
    trimMode: 'tail',
    alignToSpec: true,
    hasExplicitStart: true,
    hasExplicitDuration: true,
    hasSpecOverride: false,
  });
  assert.equal(preserved.startSec, 2);
  assert.equal(preserved.durationSec, 4);

  // Invalid trimMode rejected
  const badMode = buildEpisodeStitchArgs({
    clips: ['/tmp/shot1.mp4'],
    outputPath: '/tmp/out.mp4',
    trimMode: 'warp',
  });
  assert.equal(badMode.ok, false);
  assert.equal(badMode.error, 'INVALID_TRIM_MODE');
});

test('11x8s approved takes align to 73s episode-spec with drift <= 0.5s and render-plan exposes targetDurationSec', {
  skip: !isFfmpegAvailable(),
}, async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r34-73s-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const projectId = 'ep73';
  const projDir = path.join(tmpDir, 'projects', projectId);
  const mediaDir = path.join(projDir, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });

  // Generate one 8s clip and copy for all 11 shots (88s total raw)
  const baseClip = path.join(mediaDir, 'shot_01.mp4');
  makeColorMp4(baseClip, 'navy', 8, '128x96', 15);
  const durations = [6, 7, 5, 8, 6, 7, 6, 8, 7, 6, 7]; // sum = 73s
  assert.equal(durations.reduce((a, b) => a + b, 0), 73);

  const nodes = [];
  const shots = [];
  const timelineOrder = [];

  for (let i = 0; i < durations.length; i += 1) {
    const num = String(i + 1).padStart(2, '0');
    const filename = `shot_${num}.mp4`;
    if (i > 0) {
      fs.copyFileSync(baseClip, path.join(mediaDir, filename));
    }
    const shotId = `s${num}`;
    const nodeId = `node_${num}`;
    timelineOrder.push(nodeId);
    shots.push({
      shotId,
      order: i + 1,
      durationSec: durations[i],
    });
    nodes.push({
      id: nodeId,
      type: 'video',
      data: {
        shotId,
        agentStatus: 'done',
        activeTakeId: `t_${num}`,
        takes: [{ id: `t_${num}`, mediaType: 'video', relPath: `media/${filename}`, filename }],
      },
    });
  }

  fs.writeFileSync(path.join(projDir, 'project.json'), JSON.stringify({ id: projectId, timelineOrder, nodes }, null, 2));
  fs.writeFileSync(path.join(projDir, 'episode-spec.json'), JSON.stringify({
    version: '1.0',
    projectId,
    title: '73s Trim Test',
    aspectRatio: '16:9',
    shots,
  }, null, 2));

  // Render plan exposes targetDurationSec and durationReport
  const plan = previewRenderPlan(tmpDir, projectId, {
    aspectRatio: '16:9',
    width: 128,
    height: 96,
    fps: 15,
    outputName: 'ep73_plan',
  });
  assert.equal(plan.ok, true, JSON.stringify(plan));
  assert.equal(plan.source, 'project.json');
  assert.equal(plan.specSource, 'episode-spec.json');
  assert.equal(plan.clipCount, 11);
  assert.equal(plan.targetDurationSec, 73);
  assert.equal(plan.durationReport.expectedSec, 73);
  assert.equal(plan.durationReport.plannedSec, 73);
  assert.equal(plan.durationReport.actualSec, null);
  assert.equal(plan.durationReport.driftSec, 0);
  assert.equal(plan.durationReport.withinTolerance, true);
  assert.equal(plan.durationReport.trimmedCount, 9); // 2 shots already 8s
  assert.equal(plan.durationReport.clips.length, 11);

  // Check each trimmed shot emits -t right before -i in pure argv array
  const tCount = plan.ffmpegArgs.filter((a) => a === '-t').length;
  assert.equal(tCount, 9);

  // Execute real FFmpeg render
  const rendered = await renderEpisodeMp4(tmpDir, projectId, {
    aspectRatio: '16:9',
    width: 128,
    height: 96,
    fps: 15,
    outputName: 'ep73_trimmed',
    alignToSpec: true,
    trimMode: 'head',
    maxDriftSec: 0.5,
  });
  assert.equal(rendered.ok, true, JSON.stringify(rendered));
  assert.equal(hasFtypHeader(rendered.outputPath), true);
  assert.equal(rendered.targetDurationSec, 73);
  assert.equal(rendered.durationReport.expectedSec, 73);
  assert.ok(rendered.durationReport.actualSec !== null);
  assert.ok(
    Math.abs(rendered.durationReport.driftSec) <= 0.5,
    `Expected drift <= 0.5s, got ${rendered.durationReport.driftSec}s (actual=${rendered.durationReport.actualSec}s)`
  );
  assert.equal(rendered.durationReport.withinTolerance, true);

  // Independent ffprobe confirmation
  const probed = probeClipMediaSync(rendered.outputPath);
  assert.ok(probed.durationSec !== null && Math.abs(probed.durationSec - 73) <= 0.5, `Probed ${probed.durationSec}s`);

  // trimMode: 'none' keeps full 88s raw duration and flags out-of-tolerance
  const untrimmedPlan = previewRenderPlan(tmpDir, projectId, {
    aspectRatio: '16:9',
    trimMode: 'none',
    outputName: 'ep73_raw',
  });
  assert.equal(untrimmedPlan.ok, true);
  assert.equal(untrimmedPlan.targetDurationSec, 73);
  assert.equal(untrimmedPlan.durationReport.plannedSec, 88);
  assert.equal(untrimmedPlan.durationReport.driftSec, 15);
  assert.equal(untrimmedPlan.durationReport.withinTolerance, false);
  assert.equal(untrimmedPlan.durationReport.trimmedCount, 0);
  assert.equal(untrimmedPlan.ffmpegArgs.includes('-t'), false);

  // HTTP /api/exports/render-plan also exposes targetDurationSec & durationReport
  const token = 'test-token-r34';
  const { child, baseUrl } = await startServer(tmpDir, token);
  t.after(() => child.kill('SIGTERM'));
  const res = await fetch(`${baseUrl}/api/exports/render-plan`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId, aspectRatio: '16:9', trimMode: 'center', outputName: 'http_ep73' }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.targetDurationSec, 73);
  assert.equal(body.durationReport.expectedSec, 73);
  assert.equal(body.durationReport.trimMode, 'center');
});

test('trimMode head/center/tail extract exact RGB segment from 3-band clip and trim embedded audio', {
  skip: !isFfmpegAvailable(),
}, async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r34-modes-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const projectId = 'modes';
  const projDir = path.join(tmpDir, 'projects', projectId);
  const mediaDir = path.join(projDir, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });

  makeThreeBandMp4(path.join(mediaDir, 'rgb.mp4'), 1, '64x64', 15);
  makeColorMp4WithAudio(path.join(mediaDir, 'av.mp4'), 'teal', 4, 440, '128x96');

  // Auto-collect from project.json node.data.durationSec without episode-spec.json
  fs.writeFileSync(path.join(projDir, 'project.json'), JSON.stringify({
    id: projectId,
    nodes: [{
      id: 'n1',
      type: 'video',
      data: {
        agentStatus: 'done',
        durationSec: 1,
        activeTakeId: 't1',
        takes: [{ id: 't1', mediaType: 'video', relPath: 'media/rgb.mp4', filename: 'rgb.mp4' }],
      },
    }],
  }, null, 2));

  const rHead = await renderEpisodeMp4(tmpDir, projectId, { width: 64, height: 64, fps: 15, trimMode: 'head', outputName: 'm_head' });
  const rCenter = await renderEpisodeMp4(tmpDir, projectId, { width: 64, height: 64, fps: 15, trimMode: 'center', outputName: 'm_center' });
  const rTail = await renderEpisodeMp4(tmpDir, projectId, { width: 64, height: 64, fps: 15, trimMode: 'tail', outputName: 'm_tail' });

  for (const r of [rHead, rCenter, rTail]) {
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.targetDurationSec, 1);
    assert.ok(Math.abs(r.durationReport.actualSec - 1) <= 0.25, `got ${r.durationReport.actualSec}`);
  }
  assert.equal(rHead.durationReport.clips[0].startSec, 0);
  assert.equal(rCenter.durationReport.clips[0].startSec, 1);
  assert.equal(rTail.durationReport.clips[0].startSec, 2);

  const [hr, hg, hb] = sampleMidFrameRgb(rHead.outputPath);
  const [cr, cg, cb] = sampleMidFrameRgb(rCenter.outputPath);
  const [tr, tg, tb] = sampleMidFrameRgb(rTail.outputPath);
  assert.ok(hr > hg + 80 && hr > hb + 80, `Expected red head, got [${hr},${hg},${hb}]`);
  assert.ok(cg > cr + 50 && cg > cb + 50, `Expected green center, got [${cr},${cg},${cb}]`);
  assert.ok(tb > tr + 80 && tb > tg + 80, `Expected blue tail, got [${tr},${tg},${tb}]`);

  // Trim audio+video clip 4s -> 1.5s
  const rAv = await renderEpisodeMp4(tmpDir, projectId, {
    clips: [{ path: 'media/av.mp4', targetDurationSec: 1.5 }],
    trimMode: 'center',
    width: 128,
    height: 96,
    fps: 15,
    outputName: 'av_trim',
  });
  assert.equal(rAv.ok, true, JSON.stringify(rAv));
  assert.equal(rAv.hasAudio, true);
  assert.equal(rAv.durationReport.clips[0].startSec, 1.25);
  assert.ok(Math.abs(rAv.durationReport.actualSec - 1.5) <= 0.3, `got ${rAv.durationReport.actualSec}`);
});

test('path traversal, escaping episode-spec symlink, and invalid trim parameters are blocked', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r34-sec-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const projectId = 'sec34';
  const projDir = path.join(tmpDir, 'projects', projectId);
  const mediaDir = path.join(projDir, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });

  const outsideClip = path.join(tmpDir, 'evil.mp4');
  const outsideSpec = path.join(tmpDir, 'outside-spec.json');
  fs.writeFileSync(outsideClip, 'outside');
  fs.writeFileSync(outsideSpec, JSON.stringify({ shots: [{ shotId: 's1', durationSec: 1 }] }));
  fs.writeFileSync(path.join(mediaDir, 'ok.mp4'), 'placeholder-bytes');

  const travClip = await renderEpisodeMp4(tmpDir, projectId, { clips: ['../../evil.mp4'] });
  assert.equal(travClip.ok, false);
  assert.equal(travClip.status, 403);
  assert.equal(travClip.error, 'PATH_TRAVERSAL_BLOCKED');

  const travSpec = await renderEpisodeMp4(tmpDir, projectId, {
    clips: ['media/ok.mp4'],
    specPath: '../../outside-spec.json',
  });
  assert.equal(travSpec.ok, false);
  assert.equal(travSpec.status, 403);
  assert.equal(travSpec.error, 'PATH_TRAVERSAL_BLOCKED');

  fs.symlinkSync(outsideSpec, path.join(projDir, 'episode-spec.json'));
  const symSpec = await previewRenderPlan(tmpDir, projectId, { clips: ['media/ok.mp4'] });
  assert.equal(symSpec.ok, false);
  assert.equal(symSpec.status, 403);
  assert.equal(symSpec.error, 'PATH_TRAVERSAL_BLOCKED');
  fs.unlinkSync(path.join(projDir, 'episode-spec.json'));

  const badTrim = previewRenderPlan(tmpDir, projectId, { clips: ['media/ok.mp4'], trimMode: 'stretch' });
  assert.equal(badTrim.ok, false);
  assert.equal(badTrim.status, 400);
  assert.equal(badTrim.error, 'INVALID_TRIM_MODE');

  const badDrift = previewRenderPlan(tmpDir, projectId, { clips: ['media/ok.mp4'], maxDriftSec: -1 });
  assert.equal(badDrift.ok, false);
  assert.equal(badDrift.status, 400);
  assert.equal(badDrift.error, 'INVALID_MAX_DRIFT_SEC');
});
