/**
 * ReelNode R122 — cut-point preview + dual-version compare evidence.
 * Real ffmpeg generates the test mp4 (red shot | blue shot) and real
 * ffmpeg frame extraction / tiling produces the strips; assertions
 * check PNG signature/IHDR/sha256, that before-cells are red and
 * after-cells are blue (frames really straddle the cut), plan
 * boundaries (clip head/tail clamping, duplicates, invalid input),
 * dual-compare add/remove/modify + sync offsets + cut mapping, and
 * fail-closed behaviour without ffmpeg / without the input file.
 * Nothing is ever auto-approved.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

import {
  buildCutPreviewPlan,
  runCutPreview,
  buildDualComparePlan,
  CUT_PREVIEW_FRAMES_PER_SIDE,
} from '../server/cutEvidence.mjs';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function hasFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function assertNeverApproved(res) {
  assert.equal(res.approved, false);
  assert.equal(res.autoApproved, false);
  assert.equal(res.requiresHumanReview, true);
  assert.equal(res.decision, null);
  assert.equal(res.evidenceOnly, true);
  assert.equal(res.verdict, 'needs_human_review');
}

function assertPng(image, expectedWidth, expectedHeight) {
  assert.ok(image, 'image entry exists');
  assert.equal(image.width, expectedWidth);
  assert.equal(image.height, expectedHeight);
  assert.ok(image.bytes > 0, 'reported bytes non-empty');
  assert.match(image.sha256, /^[0-9a-f]{64}$/);
  const buf = fs.readFileSync(image.path);
  assert.ok(buf.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE), 'PNG signature');
  assert.equal(buf.length, image.bytes);
  assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), image.sha256);
  assert.equal(buf.readUInt32BE(16), expectedWidth, 'IHDR width');
  assert.equal(buf.readUInt32BE(20), expectedHeight, 'IHDR height');
}

/** Mean RGB of one cell of a strip PNG, decoded by real ffmpeg. */
function meanRgbOfCell(pngPath, cellIndex, cellWidth, cellHeight) {
  const stdout = execFileSync('ffmpeg', [
    '-hide_banner', '-nostats',
    '-i', pngPath,
    '-vf', `crop=${cellWidth}:${cellHeight}:${cellIndex * cellWidth}:0,scale=1:1`,
    '-frames:v', '1',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24',
    'pipe:1',
  ], { stdio: 'pipe' });
  assert.ok(stdout.length >= 3, 'cell decode returned rgb bytes');
  return [stdout[0], stdout[1], stdout[2]];
}

test('r122.1 cut preview plan: 3 frames before + 3 after, boundaries clamped and flagged', () => {
  assert.equal(CUT_PREVIEW_FRAMES_PER_SIDE, 3);

  const plan = buildCutPreviewPlan({ durationSec: 2, cuts: [1], fps: 24 });
  assert.equal(plan.ok, true, JSON.stringify(plan));
  assert.equal(plan.cutCount, 1);
  assert.equal(plan.framesPerCut, 6);
  const [cut] = plan.cuts;
  assert.deepEqual(cut.frames.map((f) => f.frameOffset), [-3, -2, -1, 0, 1, 2]);
  assert.deepEqual(
    cut.frames.map((f) => f.side),
    ['before', 'before', 'before', 'after', 'after', 'after'],
  );
  // Six consecutive frame starts straddling the boundary at 1.0s.
  const expected = [1 - 3 / 24, 1 - 2 / 24, 1 - 1 / 24, 1, 1 + 1 / 24, 1 + 2 / 24];
  cut.timestampsSec.forEach((t, i) => {
    assert.ok(Math.abs(t - expected[i]) < 1e-6, `frame ${i}: ${t} vs ${expected[i]}`);
  });
  assert.equal(cut.beforeTimestampsSec.length, 3);
  assert.equal(cut.afterTimestampsSec.length, 3);
  assert.equal(cut.hasClampedFrames, false);
  assertNeverApproved(plan);

  // Head boundary: cut at 0 clamps the before-frames to 0, flagged.
  const head = buildCutPreviewPlan({ durationSec: 2, cuts: [0], fps: 24 });
  assert.equal(head.ok, true);
  assert.deepEqual(head.cuts[0].beforeTimestampsSec, [0, 0, 0]);
  assert.equal(head.cuts[0].hasClampedFrames, true);
  assert.ok(head.cuts[0].frames.slice(0, 3).every((f) => f.clamped));
  assert.ok(head.cuts[0].frames[0].requestedTimestampSec < 0);
  assert.ok(head.cuts[0].afterTimestampsSec[2] > 0);

  // Tail boundary: cut at duration clamps to the last frame start.
  const tail = buildCutPreviewPlan({ durationSec: 2, cuts: [2], fps: 24 });
  assert.equal(tail.ok, true);
  const lastFrameStart = 2 - 1 / 24;
  assert.ok(tail.cuts[0].timestampsSec.every((t) => t <= lastFrameStart + 1e-9));
  assert.deepEqual(tail.cuts[0].afterTimestampsSec, [
    Number(lastFrameStart.toFixed(6)),
    Number(lastFrameStart.toFixed(6)),
    Number(lastFrameStart.toFixed(6)),
  ]);
  assert.equal(tail.cuts[0].hasClampedFrames, true);

  // Out-of-range + duplicate cuts are flagged, order is sorted,
  // original indexes are preserved.
  const messy = buildCutPreviewPlan({
    durationSec: 4,
    cuts: [{ atSec: 3, id: 'c2' }, 1, 1, 99],
    fps: 25,
  });
  assert.equal(messy.ok, true);
  assert.deepEqual(messy.cuts.map((c) => c.cutSec), [1, 1, 3, 99]);
  assert.deepEqual(messy.cuts.map((c) => c.originalIndex), [1, 2, 0, 3]);
  assert.equal(messy.cuts[2].id, 'c2');
  assert.equal(messy.cuts[1].duplicate, true);
  assert.equal(messy.cuts[3].outOfRange, true);
  assert.ok(messy.issues.some((i) => i.code === 'DUPLICATE_CUT'));
  assert.ok(messy.issues.some((i) => i.code === 'CUT_OUT_OF_RANGE'));
  assert.ok(messy.cuts[3].timestampsSec.every((t) => t <= 4 - 1 / 25 + 1e-9));

  // fps omitted -> assumed and disclosed; empty cuts -> empty plan.
  const assumed = buildCutPreviewPlan({ durationSec: 2, cuts: [1] });
  assert.equal(assumed.fpsAssumed, true);
  assert.ok(assumed.issues.some((i) => i.code === 'FPS_ASSUMED'));
  const empty = buildCutPreviewPlan({ durationSec: 2, cuts: [], fps: 24 });
  assert.equal(empty.ok, true);
  assert.equal(empty.cutCount, 0);
  assert.ok(empty.issues.some((i) => i.code === 'NO_CUTS'));

  // Invalid input fails closed, never approved.
  for (const bad of [
    { durationSec: 0, cuts: [1], fps: 24 },
    { durationSec: 'nope', cuts: [1], fps: 24 },
    { durationSec: 2, cuts: [1], fps: 0 },
    { durationSec: 2, cuts: [1], fps: 9999 },
    { durationSec: 2, cuts: ['nope'], fps: 24 },
    { durationSec: 2, cuts: 'not-an-array', fps: 24 },
    { durationSec: 2, cuts: Array.from({ length: 65 }, (_, i) => i / 10), fps: 24 },
  ]) {
    const res = buildCutPreviewPlan(bad);
    assert.equal(res.ok, false, JSON.stringify(bad));
    assertNeverApproved(res);
  }
});

test('r122.2 dual compare: added/removed/modified, duration delta, sync offsets, cut mapping', () => {
  // Previous: A(2s) B(2s) C(2s) = 6s.
  // Current:  A(2s) B(3s, modified) D(1s, added) C(2s) = 8s, and the
  // previous-only segment E was dropped from between B and C... E sits
  // after C in previous to keep the arithmetic readable.
  const previous = {
    durationSec: 7,
    segments: [
      { id: 'A', startSec: 0, endSec: 2 },
      { id: 'B', startSec: 2, endSec: 4 },
      { id: 'C', startSec: 4, endSec: 6 },
      { id: 'E', startSec: 6, endSec: 7 },
    ],
  };
  const current = {
    durationSec: 8,
    segments: [
      { id: 'A', startSec: 0, endSec: 2 },
      { id: 'B', startSec: 2, endSec: 5 },
      { id: 'D', startSec: 5, endSec: 6 },
      { id: 'C', startSec: 6, endSec: 8 },
    ],
  };
  const plan = buildDualComparePlan({ current, previous, cuts: [2, 5.5, 7] });
  assert.equal(plan.ok, true, JSON.stringify(plan));
  assert.equal(plan.matchingBasis, 'segment_identity');
  assert.equal(plan.durationDeltaSec, 1);
  assert.deepEqual(plan.segmentCounts, { added: 1, removed: 1, modified: 1, unchanged: 2 });
  assert.deepEqual(plan.added.map((r) => r.current.id), ['D']);
  assert.deepEqual(plan.removed.map((r) => r.previous.id), ['E']);
  assert.deepEqual(plan.modified.map((r) => r.current.id), ['B']);
  assert.equal(plan.modified[0].durationDeltaSec, 1);
  assert.ok(plan.modified[0].reasons.includes('duration_changed'));
  assert.deepEqual(plan.unchanged.map((r) => r.current.id), ['A', 'C']);

  // C is unchanged as a segment but sits 2s later: sync offset, not a
  // modification. Offset changes once, at C.
  const cRow = plan.alignedSegments.find((r) => r.current?.id === 'C');
  assert.equal(cRow.status, 'unchanged');
  assert.equal(cRow.syncOffsetSec, 2);
  assert.equal(plan.sync.initialOffsetSec, 0);
  assert.equal(plan.sync.finalOffsetSec, 2);
  assert.equal(plan.sync.maxAbsSyncOffsetSec, 2);
  assert.equal(plan.sync.tailDriftSec, 1);
  assert.equal(plan.sync.offsetChanges.length, 1);
  assert.equal(plan.sync.offsetChanges[0].atCurrentSec, 6);
  assert.equal(plan.sync.offsetChanges[0].offsetDeltaSec, 2);

  // Cut mapping: boundary at B start maps 2->2; cut inside added D
  // reports the previous insertion point (end of B = 4); cut inside C
  // maps back by the 2s offset (7->5).
  assert.equal(plan.cutMappings.length, 3);
  assert.equal(plan.cutMappings[0].previousCutSec, 2);
  assert.equal(plan.cutMappings[0].mappingStatus, 'aligned_segment');
  assert.equal(plan.cutMappings[1].mappingStatus, 'added_segment_insertion_point');
  assert.equal(plan.cutMappings[1].previousCutSec, 4);
  assert.equal(plan.cutMappings[1].segmentStatus, 'added');
  assert.equal(plan.cutMappings[2].previousCutSec, 5);
  assert.equal(plan.cutMappings[2].syncOffsetSec, 2);
  assertNeverApproved(plan);
  assert.equal(plan.approval.approved, false);

  // Identical versions: all unchanged, zero delta — still not approved.
  const same = buildDualComparePlan({ current: previous, previous, cuts: [] });
  assert.equal(same.ok, true);
  assert.equal(same.durationDeltaSec, 0);
  assert.deepEqual(same.segmentCounts, { added: 0, removed: 0, modified: 0, unchanged: 4 });
  assert.equal(same.sync.maxAbsSyncOffsetSec, 0);
  assertNeverApproved(same);

  // No segments: duration-only evidence, cuts honestly unmapped
  // unless the caller provides previousSec.
  const bare = buildDualComparePlan({
    current: { durationSec: 10 },
    previous: { durationSec: 9.5 },
    cuts: [5, { atSec: 8, previousSec: 7.5 }],
  });
  assert.equal(bare.ok, true);
  assert.equal(bare.durationDeltaSec, 0.5);
  assert.equal(bare.alignedSegments.length, 0);
  assert.equal(bare.cutMappings[0].mappingStatus, 'unmapped_no_segments');
  assert.equal(bare.cutMappings[0].previousCutSec, null);
  assert.equal(bare.cutMappings[1].mappingStatus, 'provided');
  assert.equal(bare.cutMappings[1].syncOffsetSec, 0.5);

  // Positional matching when segments carry no identity; duration
  // inference from neighbours.
  const positional = buildDualComparePlan({
    current: { segments: [{ durationSec: 2 }, { durationSec: 3 }] },
    previous: { segments: [{ durationSec: 2 }, { durationSec: 2 }] },
  });
  assert.equal(positional.ok, true, JSON.stringify(positional));
  assert.equal(positional.matchingBasis, 'positional');
  assert.equal(positional.current.durationSec, 5);
  assert.deepEqual(positional.segmentCounts, { added: 0, removed: 0, modified: 1, unchanged: 1 });

  // Hash change alone marks a segment modified.
  const hashed = buildDualComparePlan({
    current: { durationSec: 2, segments: [{ id: 'A', startSec: 0, endSec: 2, hash: 'bbb' }] },
    previous: { durationSec: 2, segments: [{ id: 'A', startSec: 0, endSec: 2, hash: 'aaa' }] },
  });
  assert.equal(hashed.segmentCounts.modified, 1);
  assert.ok(hashed.modified[0].reasons.includes('content_hash_changed'));

  // Invalid versions fail closed.
  for (const bad of [
    { current: { durationSec: 0 }, previous: { durationSec: 1 } },
    { current: { durationSec: 1 }, previous: null },
    {
      current: { durationSec: 2, segments: [{ id: 'A', startSec: 2, endSec: 1 }] },
      previous: { durationSec: 2, segments: [] },
    },
    { current: { durationSec: 2 }, previous: { durationSec: 2 }, cuts: ['x'] },
  ]) {
    const res = buildDualComparePlan(bad);
    assert.equal(res.ok, false, JSON.stringify(bad));
    assertNeverApproved(res);
  }
});

test('r122.3 real ffmpeg cut preview: strips straddle the cut, contact sheet tiled', async (t) => {
  if (!hasFfmpeg()) {
    t.skip('ffmpeg not installed');
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r122-'));
  try {
    const videoPath = path.join(dir, 'red-blue.mp4');
    // 1s red shot hard-cut to 1s blue shot, 320x240 @ 24fps.
    execFileSync('ffmpeg', [
      '-hide_banner', '-nostats', '-y',
      '-f', 'lavfi', '-i', 'color=c=red:size=320x240:rate=24:duration=1',
      '-f', 'lavfi', '-i', 'color=c=blue:size=320x240:rate=24:duration=1',
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[out]',
      '-map', '[out]',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '24',
      videoPath,
    ], { stdio: 'pipe' });
    assert.ok(fs.statSync(videoPath).size > 0);

    const outputDir = path.join(dir, 'previews');
    const res = await runCutPreview({
      videoPath,
      outputDir,
      cuts: [0.5, 1.0, 1.5],
      fps: 24,
      ffmpegBin: 'ffmpeg',
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.source.width, 320);
    assert.equal(res.source.height, 240);
    assert.ok(res.source.durationSec > 1.8 && res.source.durationSec < 2.3);
    assert.equal(res.strips.length, 3);

    for (const strip of res.strips) {
      // 6 cells of 160x120 in one row.
      assertPng(strip, 960, 120);
      assert.equal(strip.columns, 6);
      assert.equal(strip.rows, 1);
      assert.equal(strip.framesPerSide, 3);
      assert.equal(strip.timestampsSec.length, 6);
      assert.deepEqual(strip.timestampsSec, [...strip.timestampsSec].sort((a, b) => a - b));
      assert.equal(strip.beforeTimestampsSec.length, 3);
      assert.equal(strip.afterTimestampsSec.length, 3);
    }
    assertPng(res.contactSheet, 960, 360);
    assert.equal(res.contactSheet.rows, 3);
    assert.equal(res.contactSheet.timestampsSec.length, 18);

    // The strip at the real cut (1.0s): before-cells decode red,
    // after-cells decode blue — frames truly straddle the boundary.
    const cutStrip = res.strips[1];
    assert.equal(cutStrip.cutSec, 1);
    const beforeRgb = meanRgbOfCell(cutStrip.path, 2, cutStrip.cellWidth, cutStrip.cellHeight);
    const afterRgb = meanRgbOfCell(cutStrip.path, 3, cutStrip.cellWidth, cutStrip.cellHeight);
    assert.ok(beforeRgb[0] > 150 && beforeRgb[2] < 100, `before cell red: ${beforeRgb}`);
    assert.ok(afterRgb[2] > 150 && afterRgb[0] < 100, `after cell blue: ${afterRgb}`);

    // No temp files left behind.
    assert.ok(fs.readdirSync(outputDir).every((name) => !name.includes('.tmp.')));
    assertNeverApproved(res);
    assert.equal(res.approval.approved, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('r122.4 fail-closed: missing file / missing or untrusted ffmpeg fabricate nothing', async (t) => {
  if (!hasFfmpeg()) {
    t.skip('ffmpeg not installed');
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r122-fail-'));
  const prevEnv = process.env.FFMPEG_PATH;
  try {
    const videoPath = path.join(dir, 'clip.mp4');
    execFileSync('ffmpeg', [
      '-hide_banner', '-nostats', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=24:duration=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '24',
      videoPath,
    ], { stdio: 'pipe' });

    // Missing input file: explicit 404, output dir never created.
    const missingOut = path.join(dir, 'out-missing-file');
    const missingFile = await runCutPreview({
      videoPath: path.join(dir, 'nope.mp4'),
      outputDir: missingOut,
      cuts: [0.5],
      fps: 24,
    });
    assert.equal(missingFile.ok, false);
    assert.equal(missingFile.status, 404);
    assert.equal(missingFile.error, 'INPUT_FILE_NOT_FOUND');
    assert.ok(!fs.existsSync(missingOut), 'no output fabricated for missing file');
    assertNeverApproved(missingFile);

    // Untrusted explicit binary is rejected outright.
    const untrustedOut = path.join(dir, 'out-untrusted');
    const untrusted = await runCutPreview({
      videoPath,
      outputDir: untrustedOut,
      cuts: [0.5],
      fps: 24,
      ffmpegBin: '/tmp/evil-ffmpeg',
    });
    assert.equal(untrusted.ok, false);
    assert.equal(untrusted.status, 503);
    assert.equal(untrusted.error, 'FFMPEG_NOT_AVAILABLE');
    assert.ok(!fs.existsSync(untrustedOut));

    // Env-trusted but missing binary: explicit 503, nothing written.
    process.env.FFMPEG_PATH = '/nonexistent/reelnode-r122-ffmpeg';
    const missingBinOut = path.join(dir, 'out-missing-bin');
    const missingBin = await runCutPreview({
      videoPath,
      outputDir: missingBinOut,
      cuts: [0.5],
      fps: 24,
      ffmpegBin: '/nonexistent/reelnode-r122-ffmpeg',
    });
    assert.equal(missingBin.ok, false);
    assert.equal(missingBin.status, 503);
    assert.equal(missingBin.error, 'FFMPEG_NOT_AVAILABLE');
    assert.equal(missingBin.strips, undefined);
    assert.ok(!fs.existsSync(missingBinOut), 'no images fabricated without ffmpeg');
    assertNeverApproved(missingBin);
    delete process.env.FFMPEG_PATH;

    // Empty cuts / bad extension / bad paths fail before any writing.
    const noCuts = await runCutPreview({
      videoPath, outputDir: path.join(dir, 'out-nocuts'), cuts: [], fps: 24,
    });
    assert.equal(noCuts.ok, false);
    assert.equal(noCuts.error, 'NO_CUTS');
    assert.ok(!fs.existsSync(path.join(dir, 'out-nocuts')));

    const badExt = await runCutPreview({
      videoPath: path.join(dir, 'clip.txt'),
      outputDir: path.join(dir, 'out-badext'),
      cuts: [0.5],
    });
    assert.equal(badExt.ok, false);
    assert.equal(badExt.error, 'UNSUPPORTED_VIDEO_EXTENSION');

    const badPath = await runCutPreview({ videoPath: '', outputDir: dir, cuts: [0.5] });
    assert.equal(badPath.ok, false);
    assert.equal(badPath.error, 'INVALID_VIDEO_PATH');
  } finally {
    if (prevEnv === undefined) delete process.env.FFMPEG_PATH;
    else process.env.FFMPEG_PATH = prevEnv;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
