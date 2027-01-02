/**
 * ReelNode R118 — tri-image diagnostics.
 * Real ffmpeg generates the test mp4s and real ffmpeg frame extraction /
 * tiling produces the three PNGs; assertions check PNG signature, non-empty
 * bytes, sha256 against the file on disk, layout dimensions, objective
 * metrics (freeze on a static clip, no freeze on a moving clip), path
 * safety, fail-closed behaviour without ffmpeg, and that nothing is ever
 * auto-approved.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

import {
  runTriImageDiagnostics,
  planTriImageTimestamps,
  computeObjectiveFrameMetrics,
} from '../server/triImageDiagnostics.mjs';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function hasFfmpegAndFfprobe() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function makeProject() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r118-'));
  const mediaDir = path.join(dataDir, 'projects', 'p1', 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  return { dataDir, mediaDir };
}

function generateMp4(outPath, lavfiSource) {
  execFileSync('ffmpeg', [
    '-hide_banner', '-nostats', '-y',
    '-f', 'lavfi', '-i', lavfiSource,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '24',
    outPath,
  ], { stdio: 'pipe' });
  assert.ok(fs.statSync(outPath).size > 0, 'generated mp4 must be non-empty');
}

function assertPngImage(image, expected) {
  assert.ok(image, 'image entry exists');
  assert.equal(image.columns, expected.columns);
  assert.equal(image.rows, expected.rows);
  assert.equal(image.timestampsSec.length, expected.columns * expected.rows);
  assert.equal(image.width, image.cellWidth * expected.columns);
  assert.equal(image.height, image.cellHeight * expected.rows);
  assert.ok(image.bytes > 0, 'reported bytes non-empty');
  assert.match(image.sha256, /^[0-9a-f]{64}$/);
  const buf = fs.readFileSync(image.path);
  assert.ok(buf.length > PNG_SIGNATURE.length, 'PNG file non-empty');
  assert.ok(
    buf.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE),
    'PNG signature header present',
  );
  assert.equal(buf.length, image.bytes);
  assert.equal(
    crypto.createHash('sha256').update(buf).digest('hex'),
    image.sha256,
    'sha256 matches file on disk',
  );
  // IHDR width/height must match the reported tiled dimensions.
  assert.equal(buf.readUInt32BE(16), image.width, 'IHDR width');
  assert.equal(buf.readUInt32BE(20), image.height, 'IHDR height');
}

test('r118.1 real ffmpeg tri-image diagnostics on a moving clip', async (t) => {
  if (!hasFfmpegAndFfprobe()) {
    t.skip('ffmpeg/ffprobe not installed');
    return;
  }
  const { dataDir, mediaDir } = makeProject();
  try {
    generateMp4(
      path.join(mediaDir, 'moving.mp4'),
      'testsrc2=size=320x240:rate=24:duration=2',
    );

    const res = await runTriImageDiagnostics(dataDir, 'p1', {
      filePath: 'media/moving.mp4',
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.source.width, 320);
    assert.equal(res.source.height, 240);
    assert.ok(res.source.durationSec > 1.8 && res.source.durationSec < 2.3);

    assertPngImage(res.images.anchorGrid, { columns: 2, rows: 2 });
    assertPngImage(res.images.sequenceStrip, { columns: 8, rows: 1 });
    assertPngImage(res.images.roiZoomStrip, { columns: 4, rows: 1 });
    assert.equal(res.images.anchorGrid.kind, 'anchor_grid_2x2');
    assert.equal(res.images.sequenceStrip.kind, 'sequence_strip_8');
    assert.equal(res.images.roiZoomStrip.kind, 'roi_zoom_strip_4');

    // Timestamps are ordered and inside the clip.
    for (const image of Object.values(res.images)) {
      const ts = image.timestampsSec;
      assert.deepEqual(ts, [...ts].sort((a, b) => a - b));
      assert.ok(ts[0] >= 0 && ts[ts.length - 1] < res.source.durationSec);
      assert.ok(image.relPath.startsWith('media/diagnostics/moving/'));
    }

    // Objective metrics from real decoded samples: moving picture, no freeze.
    assert.equal(res.metrics.sampleCount, 16);
    assert.equal(res.metrics.freeze.detected, false);
    assert.ok(res.metrics.freeze.frozenRatio < 0.5);
    assert.equal(typeof res.metrics.brightnessJumps.maxLumaStep, 'number');
    assert.equal(typeof res.metrics.colorDrift.driftRms, 'number');
    assert.ok(Array.isArray(res.issues));

    // Never auto-approved, however clean the metrics.
    assert.equal(res.approved, false);
    assert.equal(res.autoApproved, false);
    assert.equal(res.requiresHumanReview, true);
    assert.equal(res.decision, null);
    assert.equal(res.verdict, 'needs_human_review');
    assert.equal(res.approval.approved, false);

    // Short portrait clip: tail picks must still land on real frames.
    generateMp4(
      path.join(mediaDir, 'portrait.mp4'),
      'testsrc2=size=240x426:rate=24:duration=1',
    );
    const portrait = await runTriImageDiagnostics(dataDir, 'p1', {
      filePath: 'media/portrait.mp4',
      roi: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
    });
    assert.equal(portrait.ok, true, JSON.stringify(portrait));
    assertPngImage(portrait.images.anchorGrid, { columns: 2, rows: 2 });
    assertPngImage(portrait.images.sequenceStrip, { columns: 8, rows: 1 });
    assertPngImage(portrait.images.roiZoomStrip, { columns: 4, rows: 1 });
    assert.ok(portrait.images.anchorGrid.height > portrait.images.anchorGrid.cellWidth);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('r118.2 static clip is flagged frozen, still never approved', async (t) => {
  if (!hasFfmpegAndFfprobe()) {
    t.skip('ffmpeg/ffprobe not installed');
    return;
  }
  const { dataDir, mediaDir } = makeProject();
  try {
    generateMp4(
      path.join(mediaDir, 'static.mp4'),
      'color=c=0x336699:size=320x240:rate=24:duration=2',
    );
    const res = await runTriImageDiagnostics(dataDir, 'p1', {
      filePath: 'static.mp4', // bare filename resolves under media/
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    assertPngImage(res.images.anchorGrid, { columns: 2, rows: 2 });
    assertPngImage(res.images.sequenceStrip, { columns: 8, rows: 1 });
    assertPngImage(res.images.roiZoomStrip, { columns: 4, rows: 1 });
    assert.equal(res.metrics.freeze.detected, true);
    assert.ok(res.metrics.freeze.frozenRatio > 0.9);
    assert.ok(res.issues.some((i) => i.code === 'FREEZE_DETECTED'));
    assert.equal(res.approved, false);
    assert.equal(res.autoApproved, false);
    assert.equal(res.verdict, 'needs_human_review');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('r118.3 fail-closed without ffmpeg: explicit error, no fabricated images', async (t) => {
  if (!hasFfmpegAndFfprobe()) {
    t.skip('ffmpeg/ffprobe not installed');
    return;
  }
  const { dataDir, mediaDir } = makeProject();
  const prevEnv = process.env.FFMPEG_PATH;
  try {
    generateMp4(
      path.join(mediaDir, 'clip.mp4'),
      'testsrc2=size=160x120:rate=24:duration=1',
    );

    // Untrusted explicit binary is rejected outright.
    const untrusted = await runTriImageDiagnostics(dataDir, 'p1', {
      filePath: 'media/clip.mp4',
      ffmpegBin: '/tmp/evil-ffmpeg',
    });
    assert.equal(untrusted.ok, false);
    assert.equal(untrusted.status, 503);
    assert.equal(untrusted.error, 'FFMPEG_NOT_AVAILABLE');
    assert.equal(untrusted.approved, false);

    // Env-trusted but missing binary: explicit 503, nothing written.
    process.env.FFMPEG_PATH = '/nonexistent/reelnode-r118-ffmpeg';
    const missing = await runTriImageDiagnostics(dataDir, 'p1', {
      filePath: 'media/clip.mp4',
      ffmpegBin: '/nonexistent/reelnode-r118-ffmpeg',
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.status, 503);
    assert.equal(missing.error, 'FFMPEG_NOT_AVAILABLE');
    assert.equal(missing.images, undefined);
    assert.ok(
      !fs.existsSync(path.join(mediaDir, 'diagnostics')),
      'no diagnostic images fabricated when ffmpeg is unavailable',
    );
  } finally {
    if (prevEnv === undefined) delete process.env.FFMPEG_PATH;
    else process.env.FFMPEG_PATH = prevEnv;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('r118.4 path traversal and symlink escape are blocked', async (t) => {
  if (!hasFfmpegAndFfprobe()) {
    t.skip('ffmpeg/ffprobe not installed');
    return;
  }
  const { dataDir, mediaDir } = makeProject();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r118-out-'));
  try {
    generateMp4(
      path.join(outside, 'secret.mp4'),
      'testsrc2=size=160x120:rate=24:duration=1',
    );
    generateMp4(
      path.join(mediaDir, 'clip.mp4'),
      'testsrc2=size=160x120:rate=24:duration=1',
    );

    const traversal = await runTriImageDiagnostics(dataDir, 'p1', {
      filePath: '../secret.mp4',
    });
    assert.equal(traversal.ok, false);
    assert.equal(traversal.error, 'PATH_TRAVERSAL_BLOCKED');

    fs.symlinkSync(path.join(outside, 'secret.mp4'), path.join(mediaDir, 'link.mp4'));
    const symlink = await runTriImageDiagnostics(dataDir, 'p1', {
      filePath: 'media/link.mp4',
    });
    assert.equal(symlink.ok, false);
    assert.equal(symlink.error, 'PATH_TRAVERSAL_BLOCKED');

    const badOut = await runTriImageDiagnostics(dataDir, 'p1', {
      filePath: 'media/clip.mp4',
      outputRelDir: '../escape',
    });
    assert.equal(badOut.ok, false);
    assert.equal(badOut.error, 'PATH_TRAVERSAL_BLOCKED');
    assert.ok(!fs.existsSync(path.join(dataDir, 'projects', 'p1', 'escape')));

    const badRoi = await runTriImageDiagnostics(dataDir, 'p1', {
      filePath: 'media/clip.mp4',
      roi: { x: 0.9, y: 0, width: 0.5, height: 0.5 },
    });
    assert.equal(badRoi.ok, false);
    assert.equal(badRoi.error, 'INVALID_ROI');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('r118.5 pure helpers: timestamp plan and objective metrics', () => {
  const plan = planTriImageTimestamps(8);
  assert.equal(plan.anchorGrid.length, 4);
  assert.equal(plan.sequenceStrip.length, 8);
  assert.equal(plan.roiZoomStrip.length, 4);
  assert.equal(plan.metricSamples.length, 16);
  assert.ok(plan.anchorGrid[3] < 8);
  assert.equal(planTriImageTimestamps(0), null);
  assert.equal(planTriImageTimestamps('nope'), null);

  // Brightness jump + colour drift on synthetic sample statistics.
  const samples = Array.from({ length: 16 }, (_, i) => ({
    timestampSec: i * 0.5,
    meanRgb: i < 8 ? [40, 40, 40] : [220, 60, 40],
    meanAbsDiffFromPrev: i === 0 ? null : (i === 8 ? 0.4 : 0.05),
  }));
  const metrics = computeObjectiveFrameMetrics(samples);
  assert.equal(metrics.brightnessJumps.detected, true);
  assert.ok(metrics.brightnessJumps.jumpCount >= 1);
  assert.equal(metrics.colorDrift.detected, true);
  assert.ok(metrics.colorDrift.channelDelta[0] > 100);
  assert.equal(metrics.freeze.detected, false);
  assert.ok(metrics.issues.some((i) => i.code === 'BRIGHTNESS_JUMP_DETECTED'));
  assert.ok(metrics.issues.some((i) => i.code === 'COLOR_DRIFT_DETECTED'));
});
