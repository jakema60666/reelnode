import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import {
  runEpisodeQc,
  resolveSafeQcInput,
  createEpisodeQcMcpHandlers,
} from '../server/episodeQc.mjs';

function makeProjectDir(prefix = 'reelnode-r34-qc-') {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const projectId = 'ep01';
  const exportsDir = path.join(dataDir, 'projects', projectId, 'exports');
  fs.mkdirSync(exportsDir, { recursive: true });
  return { dataDir, projectId, exportsDir };
}

function makeTestMp4(outPath, {
  color = '0x3366cc',
  size = '320x180',
  durationSec = 2,
  withAudio = true,
  silent = false,
  fps = 24,
} = {}) {
  const args = [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${size}:d=${durationSec}:r=${fps}`,
  ];
  if (withAudio) {
    const audioInput = silent
      ? `anullsrc=r=44100:cl=stereo`
      : `sine=frequency=440:duration=${durationSec}`;
    args.push('-f', 'lavfi', '-i', audioInput);
    args.push('-c:a', 'aac', '-b:a', '64k', '-ac', '2', '-shortest');
  }
  args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-y', outPath);
  execFileSync('ffmpeg', args, { stdio: 'ignore' });
}

test('runEpisodeQc passes a valid 16:9 clip with audio, duration match, no black frames, no silence', async (t) => {
  const { dataDir, projectId, exportsDir } = makeProjectDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const videoPath = path.join(exportsDir, 'good.mp4');
  makeTestMp4(videoPath, { color: '0x2288ee', size: '320x180', durationSec: 2, withAudio: true, silent: false });

  const res = await runEpisodeQc(dataDir, projectId, {
    filePath: 'exports/good.mp4',
    expectedDurationSec: 2,
    maxDurationDriftSec: 0.5,
    expectedAspectRatio: '16:9',
  });

  assert.equal(res.ok, true);
  assert.equal(res.passed, true);
  assert.equal(res.verdict, 'pass');
  assert.equal(res.relativePath, 'exports/good.mp4');
  assert.equal(res.metrics.hasVideo, true);
  assert.equal(res.metrics.hasAudio, true);
  assert.equal(res.metrics.hasFtyp, true);
  assert.equal(res.metrics.width, 320);
  assert.equal(res.metrics.height, 180);
  assert.equal(res.metrics.aspectRatio, '16:9');
  assert.ok(res.metrics.durationSec >= 1.8 && res.metrics.durationSec <= 2.3);
  assert.ok(res.metrics.durationDriftSec <= 0.5);
  assert.equal(res.metrics.blackRatio, 0);
  assert.equal(res.metrics.silenceRatio, 0);
  assert.equal(res.issues.length, 0);
});

test('runEpisodeQc fails on duration drift / maxDurationSec overrun', async (t) => {
  const { dataDir, projectId, exportsDir } = makeProjectDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const videoPath = path.join(exportsDir, 'long.mp4');
  makeTestMp4(videoPath, { color: '0x44aa44', size: '320x180', durationSec: 3, withAudio: true });

  const res = await runEpisodeQc(dataDir, projectId, {
    filePath: 'exports/long.mp4',
    expectedDurationSec: 2,
    maxDurationDriftSec: 0.5,
    maxDurationSec: 2.5,
  });

  assert.equal(res.ok, true);
  assert.equal(res.passed, false);
  assert.equal(res.verdict, 'fail');
  const codes = res.issues.map((i) => i.code);
  assert.ok(codes.includes('DURATION_DRIFT_EXCEEDED'));
  assert.ok(codes.includes('DURATION_TOO_LONG'));
  assert.ok(res.metrics.durationDriftSec > 0.5);
});

test('runEpisodeQc fails on black screen', async (t) => {
  const { dataDir, projectId, exportsDir } = makeProjectDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const videoPath = path.join(exportsDir, 'black.mp4');
  makeTestMp4(videoPath, { color: 'black', size: '320x180', durationSec: 2, withAudio: true, silent: false });

  const res = await runEpisodeQc(dataDir, projectId, {
    filePath: 'exports/black.mp4',
    expectedAspectRatio: '16:9',
    blackMinDurationSec: 0.5,
    maxBlackRatio: 0.25,
  });

  assert.equal(res.ok, true);
  assert.equal(res.passed, false);
  assert.equal(res.verdict, 'fail');
  assert.ok(res.metrics.blackSegments.length >= 1);
  assert.ok(res.metrics.blackRatio >= 0.8);
  const blackIssue = res.issues.find((i) => i.code === 'BLACK_FRAMES_DETECTED');
  assert.ok(blackIssue);
  assert.equal(blackIssue.severity, 'error');
});

test('runEpisodeQc fails on full silence and missing audio stream', async (t) => {
  const { dataDir, projectId, exportsDir } = makeProjectDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const silentPath = path.join(exportsDir, 'silent.mp4');
  makeTestMp4(silentPath, { color: '0xaa4444', size: '320x180', durationSec: 2, withAudio: true, silent: true });

  const silentRes = await runEpisodeQc(dataDir, projectId, {
    filePath: 'exports/silent.mp4',
    silenceMinDurationSec: 0.5,
    maxSilenceRatio: 0.8,
  });
  assert.equal(silentRes.ok, true);
  assert.equal(silentRes.passed, false);
  assert.equal(silentRes.verdict, 'fail');
  assert.ok(silentRes.metrics.silenceSegments.length >= 1);
  assert.ok(silentRes.metrics.silenceRatio >= 0.8);
  const silenceIssue = silentRes.issues.find((i) => i.code === 'SILENCE_DETECTED');
  assert.ok(silenceIssue);
  assert.equal(silenceIssue.severity, 'error');

  const noAudioPath = path.join(exportsDir, 'no_audio.mp4');
  makeTestMp4(noAudioPath, { color: '0x4488aa', size: '320x180', durationSec: 1.5, withAudio: false });

  const noAudioRes = await runEpisodeQc(dataDir, projectId, {
    filePath: 'exports/no_audio.mp4',
    requireAudio: true,
  });
  assert.equal(noAudioRes.ok, true);
  assert.equal(noAudioRes.passed, false);
  assert.equal(noAudioRes.metrics.hasAudio, false);
  assert.ok(noAudioRes.issues.some((i) => i.code === 'MISSING_AUDIO_STREAM' && i.severity === 'error'));
});

test('runEpisodeQc detects aspect ratio mismatch', async (t) => {
  const { dataDir, projectId, exportsDir } = makeProjectDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const videoPath = path.join(exportsDir, 'landscape.mp4');
  makeTestMp4(videoPath, { color: '0x6644aa', size: '320x180', durationSec: 1.5, withAudio: true });

  const res = await runEpisodeQc(dataDir, projectId, {
    filePath: 'exports/landscape.mp4',
    expectedAspectRatio: '9:16',
  });
  assert.equal(res.ok, true);
  assert.equal(res.passed, false);
  assert.equal(res.verdict, 'fail');
  assert.equal(res.metrics.aspectRatio, '16:9');
  assert.ok(res.issues.some((i) => i.code === 'ASPECT_RATIO_MISMATCH' && i.severity === 'error'));
});

test('runEpisodeQc blocks path traversal, encoded traversal, null bytes, symlink escape, and empty files', async (t) => {
  const { dataDir, projectId, exportsDir } = makeProjectDir();
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r34-out-'));
  t.after(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  });

  const secretPath = path.join(outsideDir, 'outside.mp4');
  fs.writeFileSync(secretPath, 'not-allowed');
  const linkPath = path.join(exportsDir, 'escape.mp4');
  fs.symlinkSync(secretPath, linkPath);

  const emptyPath = path.join(exportsDir, 'empty.mp4');
  fs.writeFileSync(emptyPath, '');

  const traversal = await runEpisodeQc(dataDir, projectId, { filePath: '../../etc/passwd' });
  assert.equal(traversal.ok, false);
  assert.equal(traversal.status, 403);
  assert.equal(traversal.error, 'PATH_TRAVERSAL_BLOCKED');

  const encodedTraversal = await runEpisodeQc(dataDir, projectId, { filePath: 'exports/%2e%2e/%2e%2e/secret.mp4' });
  assert.equal(encodedTraversal.ok, false);
  assert.equal(encodedTraversal.status, 403);
  assert.equal(encodedTraversal.error, 'PATH_TRAVERSAL_BLOCKED');

  const absOutside = await runEpisodeQc(dataDir, projectId, { filePath: secretPath });
  assert.equal(absOutside.ok, false);
  assert.equal(absOutside.status, 403);
  assert.equal(absOutside.error, 'PATH_TRAVERSAL_BLOCKED');

  const nullByte = await runEpisodeQc(dataDir, projectId, { filePath: 'exports/good.mp4\0.txt' });
  assert.equal(nullByte.ok, false);
  assert.equal(nullByte.status, 400);
  assert.equal(nullByte.error, 'PATH_TRAVERSAL_BLOCKED');

  const symlinkEscape = await runEpisodeQc(dataDir, projectId, { filePath: 'exports/escape.mp4' });
  assert.equal(symlinkEscape.ok, false);
  assert.equal(symlinkEscape.status, 403);
  assert.equal(symlinkEscape.error, 'PATH_TRAVERSAL_BLOCKED');

  const emptyCheck = resolveSafeQcInput(dataDir, projectId, 'exports/empty.mp4');
  assert.equal(emptyCheck.ok, false);
  assert.equal(emptyCheck.status, 400);
  assert.equal(emptyCheck.error, 'INPUT_FILE_EMPTY');

  const badProject = await runEpisodeQc(dataDir, '../escape', { filePath: 'exports/empty.mp4' });
  assert.equal(badProject.ok, false);
  assert.equal(badProject.status, 400);
});

test('runEpisodeQc handles missing ffprobe and MCP handler strips binary overrides', async (t) => {
  const { dataDir, projectId, exportsDir } = makeProjectDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const videoPath = path.join(exportsDir, 'mcp.mp4');
  makeTestMp4(videoPath, { color: '0x22aa88', size: '180x320', durationSec: 1.5, withAudio: true });

  const missingBin = await runEpisodeQc(dataDir, projectId, {
    filePath: 'exports/mcp.mp4',
    ffprobeBin: 'definitely_nonexistent_ffprobe_bin_xyz',
  });
  assert.equal(missingBin.ok, false);
  assert.equal(missingBin.status, 503);
  assert.equal(missingBin.error, 'FFPROBE_NOT_AVAILABLE');

  const handlers = createEpisodeQcMcpHandlers(dataDir);
  assert.equal(typeof handlers.episode_qc_check, 'function');
  const mcpRes = await handlers.episode_qc_check({
    projectId,
    filePath: 'exports/mcp.mp4',
    expectedAspectRatio: '9:16',
    ffprobeBin: 'definitely_nonexistent_ffprobe_bin_xyz',
    ffmpegBin: 'definitely_nonexistent_ffmpeg_bin_xyz',
  });
  assert.equal(mcpRes.ok, true);
  assert.equal(mcpRes.passed, true);
  assert.equal(mcpRes.verdict, 'pass');
  assert.equal(mcpRes.metrics.aspectRatio, '9:16');
});

test('runEpisodeQc returns 504 on ffprobe timeout and honors strict maxDurationDriftSec = 0', async (t) => {
  const { dataDir, projectId, exportsDir } = makeProjectDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const videoPath = path.join(exportsDir, 'timeout.mp4');
  makeTestMp4(videoPath, { color: '0x2288ee', size: '320x180', durationSec: 1.1, withAudio: true });

  const slowBin = path.join(dataDir, 'slow-ffprobe.mjs');
  fs.writeFileSync(slowBin, '#!/usr/bin/env node\nsetTimeout(() => {}, 5000);\n', { mode: 0o755 });

  const prevFfprobePath = process.env.FFPROBE_PATH;
  process.env.FFPROBE_PATH = slowBin;
  let timeoutRes;
  try {
    timeoutRes = await runEpisodeQc(dataDir, projectId, {
      filePath: 'exports/timeout.mp4',
      ffprobeBin: slowBin,
      timeoutMs: 100,
    });
  } finally {
    if (prevFfprobePath === undefined) delete process.env.FFPROBE_PATH;
    else process.env.FFPROBE_PATH = prevFfprobePath;
  }
  assert.equal(timeoutRes.ok, false);
  assert.equal(timeoutRes.status, 504);
  assert.equal(timeoutRes.error, 'QC_PROBE_TIMEOUT');

  const strictDriftRes = await runEpisodeQc(dataDir, projectId, {
    filePath: 'exports/timeout.mp4',
    expectedDurationSec: 1.0,
    maxDurationDriftSec: 0,
  });
  assert.equal(strictDriftRes.ok, true);
  assert.equal(strictDriftRes.passed, false);
  assert.ok(strictDriftRes.issues.some((i) => i.code === 'DURATION_DRIFT_EXCEEDED'));
});

