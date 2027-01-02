import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { runEpisodeQc } from '../server/episodeQc.mjs';

function makeProjectDir(prefix = 'reelnode-r128-cut-qc-') {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const projectId = 'ep128';
  const exportsDir = path.join(dataDir, 'projects', projectId, 'exports');
  fs.mkdirSync(exportsDir, { recursive: true });
  return { dataDir, projectId, exportsDir };
}

function makeSolidMp4(outPath, {
  color = '0x3366cc',
  size = '320x180',
  durationSec = 2,
  fps = 24,
} = {}) {
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${size}:d=${durationSec}:r=${fps}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${durationSec}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k', '-ac', '2', '-shortest',
    '-movflags', '+faststart', '-y', outPath,
  ], { stdio: 'ignore' });
}

function makeTwoColorCutMp4(outPath, {
  colorA = '0xff0000',
  colorB = '0x00ff00',
  segDurationSec = 1.5,
  size = '320x180',
  fps = 24,
} = {}) {
  const dir = path.dirname(outPath);
  const segA = path.join(dir, '_seg_a.mp4');
  const segB = path.join(dir, '_seg_b.mp4');
  const listFile = path.join(dir, '_concat.txt');

  makeSolidMp4(segA, { color: colorA, size, durationSec: segDurationSec, fps });
  makeSolidMp4(segB, { color: colorB, size, durationSec: segDurationSec, fps });

  const esc = (p) => p.replace(/'/g, "'\\''");
  fs.writeFileSync(listFile, `file '${esc(segA)}'\nfile '${esc(segB)}'\n`);

  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'concat', '-safe', '0', '-i', listFile,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k', '-ac', '2',
    '-movflags', '+faststart', '-y', outPath,
  ], { stdio: 'ignore' });
}

test('r128: two-color concat detects unexpected cut as evidence-only warning without blocking passed', async (t) => {
  const { dataDir, projectId, exportsDir } = makeProjectDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const videoPath = path.join(exportsDir, 'two_colors.mp4');
  makeTwoColorCutMp4(videoPath, { segDurationSec: 1.5 });

  const res = await runEpisodeQc(dataDir, projectId, {
    filePath: 'exports/two_colors.mp4',
    expectedAspectRatio: '16:9',
  });

  assert.equal(res.ok, true);
  assert.equal(res.passed, true);
  assert.equal(res.blocked, false);
  assert.equal(res.deliveryStatus, 'ready');
  assert.equal(res.verdict, 'warn');

  const cutIssues = res.issues.filter((i) => i.code === 'UNEXPECTED_CUT');
  assert.ok(cutIssues.length >= 1, `expected UNEXPECTED_CUT issue, got: ${JSON.stringify(res.issues)}`);
  for (const iss of cutIssues) {
    assert.equal(iss.severity, 'warning');
    assert.equal(iss.evidenceOnly, true);
    assert.equal(iss.approved, false);
    assert.notEqual(iss.severity, 'error');
  }
  assert.ok(res.metrics.detectedCutsSec.some((sec) => Math.abs(sec - 1.5) <= 0.25));
  assert.ok(res.metrics.unexpectedCutsSec.some((sec) => Math.abs(sec - 1.5) <= 0.25));
  assert.equal(res.metrics.unexpectedCutCount, res.metrics.unexpectedCutsSec.length);
});

test('r128: expectedCutsSec covering cut within 0.35s tolerance emits no unexpected cut warning', async (t) => {
  const { dataDir, projectId, exportsDir } = makeProjectDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const videoPath = path.join(exportsDir, 'planned_cut.mp4');
  makeTwoColorCutMp4(videoPath, { segDurationSec: 1.5 });

  const resExact = await runEpisodeQc(dataDir, projectId, {
    filePath: 'exports/planned_cut.mp4',
    expectedAspectRatio: '16:9',
    expectedCutsSec: [1.5],
  });
  assert.equal(resExact.ok, true);
  assert.equal(resExact.passed, true);
  assert.equal(resExact.verdict, 'pass');
  assert.equal(resExact.issues.filter((i) => i.code === 'UNEXPECTED_CUT').length, 0);
  assert.equal(resExact.metrics.unexpectedCutCount, 0);
  assert.equal(resExact.metrics.matchedCuts.length, 1);

  const resWithinTol = await runEpisodeQc(dataDir, projectId, {
    filePath: 'exports/planned_cut.mp4',
    expectedAspectRatio: '16:9',
    expectedCutsSec: [1.8], // 0.3s away <= 0.35s tolerance
  });
  assert.equal(resWithinTol.ok, true);
  assert.equal(resWithinTol.passed, true);
  assert.equal(resWithinTol.verdict, 'pass');
  assert.equal(resWithinTol.issues.filter((i) => i.code === 'UNEXPECTED_CUT').length, 0);
  assert.equal(resWithinTol.metrics.unexpectedCutCount, 0);
});

test('r128: expectedCutsSec outside 0.35s tolerance still emits evidence-only warning', async (t) => {
  const { dataDir, projectId, exportsDir } = makeProjectDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const videoPath = path.join(exportsDir, 'off_cut.mp4');
  makeTwoColorCutMp4(videoPath, { segDurationSec: 1.5 });

  const res = await runEpisodeQc(dataDir, projectId, {
    filePath: 'exports/off_cut.mp4',
    expectedAspectRatio: '16:9',
    expectedCutsSec: [2.2], // 0.7s away > 0.35s tolerance
  });

  assert.equal(res.ok, true);
  assert.equal(res.passed, true);
  assert.equal(res.verdict, 'warn');
  const cutIssues = res.issues.filter((i) => i.code === 'UNEXPECTED_CUT');
  assert.equal(cutIssues.length, 1);
  assert.equal(cutIssues[0].severity, 'warning');
  assert.equal(cutIssues[0].evidenceOnly, true);
  assert.equal(cutIssues[0].approved, false);
});

test('r128: single solid color clip produces no unexpected cut warning', async (t) => {
  const { dataDir, projectId, exportsDir } = makeProjectDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const videoPath = path.join(exportsDir, 'solid.mp4');
  makeSolidMp4(videoPath, { color: '0x2288ee', durationSec: 2 });

  const res = await runEpisodeQc(dataDir, projectId, {
    filePath: 'exports/solid.mp4',
    expectedAspectRatio: '16:9',
  });

  assert.equal(res.ok, true);
  assert.equal(res.passed, true);
  assert.equal(res.verdict, 'pass');
  assert.equal(res.issues.length, 0);
  assert.deepEqual(res.metrics.detectedCutsSec, []);
  assert.deepEqual(res.metrics.unexpectedCutsSec, []);
  assert.equal(res.metrics.unexpectedCutCount, 0);
});

test('r128: unexpected cut detection failure degrades to warning without failing passed or faking cuts', async (t) => {
  const { dataDir, projectId, exportsDir } = makeProjectDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const videoPath = path.join(exportsDir, 'degrade.mp4');
  makeSolidMp4(videoPath, { color: '0x2288ee', durationSec: 1.5 });

  // JS shim that fails only on the scene-cut detection invocation (contains showinfo).
  const shimPath = path.join(dataDir, 'ffmpeg-cut-fail.mjs');
  fs.writeFileSync(
    shimPath,
    `#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2);
if (args.some((a) => String(a).includes('showinfo'))) {
  process.stderr.write('simulated scene filter error\\n');
  process.exit(1);
}
const r = spawnSync('ffmpeg', args, { stdio: 'inherit' });
process.exit(r.status ?? 1);
`,
    { mode: 0o755 },
  );

  const prevFfmpegPath = process.env.FFMPEG_PATH;
  process.env.FFMPEG_PATH = shimPath;
  let res;
  try {
    res = await runEpisodeQc(dataDir, projectId, {
      filePath: 'exports/degrade.mp4',
      expectedAspectRatio: '16:9',
      ffmpegBin: shimPath,
    });
  } finally {
    if (prevFfmpegPath === undefined) delete process.env.FFMPEG_PATH;
    else process.env.FFMPEG_PATH = prevFfmpegPath;
  }

  assert.equal(res.ok, true);
  assert.equal(res.passed, true);
  assert.equal(res.blocked, false);
  assert.equal(res.verdict, 'warn');
  assert.equal(res.issues.filter((i) => i.code === 'UNEXPECTED_CUT').length, 0);
  const skipIssues = res.issues.filter((i) => i.code === 'UNEXPECTED_CUT_DETECTION_SKIPPED');
  assert.equal(skipIssues.length, 1);
  assert.equal(skipIssues[0].severity, 'warning');
  assert.equal(skipIssues[0].evidenceOnly, true);
  assert.equal(skipIssues[0].approved, false);
  assert.deepEqual(res.metrics.unexpectedCutsSec, []);
});
