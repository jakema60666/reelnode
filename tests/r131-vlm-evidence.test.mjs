import test from 'node:test';
import assert from 'node:assert/strict';

import {
  VLM_EVIDENCE_VERDICTS,
  VLM_SPEECH_TYPES,
  VLM_IMAGE_KEYS,
  buildVlmEvidencePackage,
} from '../src/core/vlmEvidence.js';
import { computeObjectiveFrameMetrics } from '../server/triImageDiagnostics.mjs';

const SHA_ANCHOR = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
const SHA_SEQ = 'b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1';
const SHA_ROI = 'c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2';

function makeValidDiagnostics(overrides = {}) {
  const baseMetrics = {
    sampleCount: 16,
    sampleIntervalSec: 0.5,
    samples: [],
    freeze: {
      detected: false,
      frozenRatio: 0,
      longestFrozenSec: 0,
    },
    brightnessJumps: {
      detected: false,
      jumpCount: 0,
      maxLumaStep: 0.02,
    },
    colorDrift: {
      detected: false,
      driftRms: 0.01,
    },
    issues: [],
  };

  const base = {
    ok: true,
    source: { durationSec: 12, width: 1280, height: 720, fps: 24 },
    images: {
      anchorGrid: {
        kind: 'anchor_grid_2x2',
        path: '/data/projects/p1/media/diagnostics/clip/anchor-grid-2x2.png',
        relPath: 'media/diagnostics/clip/anchor-grid-2x2.png',
        mediaUrl: '/api/media/p1/diagnostics/clip/anchor-grid-2x2.png',
        bytes: 4096,
        sha256: SHA_ANCHOR,
        width: 640,
        height: 360,
        columns: 2,
        rows: 2,
        timestampsSec: [0.6, 4.2, 7.8, 11.4],
      },
      sequenceStrip: {
        kind: 'sequence_strip_8',
        path: '/data/projects/p1/media/diagnostics/clip/sequence-strip-8.png',
        relPath: 'media/diagnostics/clip/sequence-strip-8.png',
        mediaUrl: '/api/media/p1/diagnostics/clip/sequence-strip-8.png',
        bytes: 8192,
        sha256: SHA_SEQ,
        width: 1280,
        height: 90,
        columns: 8,
        rows: 1,
        timestampsSec: [0.75, 2.25, 3.75, 5.25, 6.75, 8.25, 9.75, 11.25],
      },
      roiZoomStrip: {
        kind: 'roi_zoom_strip_4',
        path: '/data/projects/p1/media/diagnostics/clip/roi-zoom-strip-4.png',
        relPath: 'media/diagnostics/clip/roi-zoom-strip-4.png',
        mediaUrl: '/api/media/p1/diagnostics/clip/roi-zoom-strip-4.png',
        bytes: 6144,
        sha256: SHA_ROI,
        width: 1024,
        height: 256,
        columns: 4,
        rows: 1,
        timestampsSec: [1.5, 4.5, 7.5, 10.5],
      },
    },
    metrics: baseMetrics,
    issues: [],
    verdict: 'needs_human_review',
    approved: false,
  };

  return { ...base, ...overrides };
}

test('exports frozen constants with expected contracts', () => {
  assert.deepEqual(VLM_EVIDENCE_VERDICTS, ['indeterminate', 'needs_human_review']);
  assert.deepEqual(VLM_SPEECH_TYPES, ['voiceover', 'on_screen_dialogue', 'silent']);
  assert.deepEqual(VLM_IMAGE_KEYS, ['anchorGrid', 'sequenceStrip', 'roiZoomStrip']);
  assert.equal(Object.isFrozen(VLM_EVIDENCE_VERDICTS), true);
  assert.equal(Object.isFrozen(VLM_SPEECH_TYPES), true);
  assert.equal(Object.isFrozen(VLM_IMAGE_KEYS), true);
});

test('1. complete diagnostics + voiceover produces needs_human_review evidence package', () => {
  const inputIssue = {
    code: 'COLOR_DRIFT_DETECTED',
    severity: 'warning',
    message: 'Mean colour drift RMS 0.09',
    detail: { driftRms: 0.09 },
  };
  const diagnostics = makeValidDiagnostics({
    issues: [inputIssue],
  });
  diagnostics.metrics.colorDrift = { detected: true, driftRms: 0.09 };
  diagnostics.metrics.issues = [{ ...inputIssue }]; // duplicate should be deduped

  const pkg = buildVlmEvidencePackage(diagnostics, {
    speechType: 'voiceover',
    shotId: 'shot-07',
    takeId: 3,
  });

  assert.equal(pkg.kind, 'vlm_evidence_package');
  assert.equal(pkg.version, 1);
  assert.equal(pkg.evidenceOnly, true);
  assert.equal(pkg.approved, false);
  assert.equal(pkg.autoApproved, false);
  assert.equal(pkg.requiresHumanReview, true);
  assert.equal(pkg.decision, null);
  assert.equal(pkg.verdict, 'needs_human_review');
  assert.deepEqual(pkg.missing, []);
  assert.equal(pkg.diagnosticsError, null);
  assert.deepEqual(pkg.shot, { shotId: 'shot-07', takeId: '3' });

  // Images order and sha256 preserved verbatim
  assert.deepEqual(pkg.images.map((i) => i.key), ['anchorGrid', 'sequenceStrip', 'roiZoomStrip']);
  assert.deepEqual(pkg.images.map((i) => i.sha256), [SHA_ANCHOR, SHA_SEQ, SHA_ROI]);

  // Temporal evidence strictly increasing representative timestamps
  const { before, during, after, durationSec } = pkg.temporalEvidence;
  assert.equal(durationSec, 12);
  assert.ok(before.frames.length > 0 && during.frames.length > 0 && after.frames.length > 0);
  assert.ok(before.representativeTimestampSec < during.representativeTimestampSec);
  assert.ok(during.representativeTimestampSec < after.representativeTimestampSec);
  assert.deepEqual(before.windowSec, [0, 4]);
  assert.deepEqual(during.windowSec, [4, 8]);
  assert.deepEqual(after.windowSec, [8, 12]);

  // Objective issues deduped & marked evidenceOnly / approved:false
  assert.equal(pkg.objectiveIssues.length, 1);
  assert.equal(pkg.objectiveIssues[0].code, 'COLOR_DRIFT_DETECTED');
  assert.equal(pkg.objectiveIssues[0].evidenceOnly, true);
  assert.equal(pkg.objectiveIssues[0].approved, false);
  assert.deepEqual(pkg.suppressedIssues, []);

  // Speech locking
  assert.equal(pkg.speech.type, 'voiceover');
  assert.equal(pkg.speech.locked, true);
  assert.equal(pkg.speech.lipSyncApplicable, false);
  assert.equal(pkg.speech.lipSyncCheck, 'not_applicable_voiceover');
  assert.match(pkg.speech.instruction, /旁白/);
  assert.match(pkg.speech.instruction, /口型/);
  assert.ok(pkg.speech.forbiddenJudgements.includes('lip_sync_mismatch'));
  assert.ok(pkg.speech.forbiddenJudgements.includes('mouth_not_moving'));
  assert.ok(pkg.vlmInstructions.includes(pkg.speech.instruction));
});

test('2. LIP_SYNC_MISMATCH and MOUTH_* suppressed for voiceover/silent, kept for on_screen_dialogue', () => {
  const issues = [
    { code: 'LIP_SYNC_MISMATCH', severity: 'warning', message: 'Mouth lags audio by 180ms' },
    { code: 'MOUTH_NOT_MOVING', severity: 'warning', message: 'Lips closed during speech' },
    { code: 'BRIGHTNESS_JUMP_DETECTED', severity: 'warning', message: 'Luma jump 0.14' },
  ];
  const diag = makeValidDiagnostics({ issues });

  const voPkg = buildVlmEvidencePackage(diag, { speechType: 'voiceover' });
  assert.deepEqual(voPkg.objectiveIssues.map((i) => i.code), ['BRIGHTNESS_JUMP_DETECTED']);
  assert.deepEqual(voPkg.suppressedIssues.map((i) => i.code), ['LIP_SYNC_MISMATCH', 'MOUTH_NOT_MOVING']);
  for (const s of voPkg.suppressedIssues) {
    assert.equal(typeof s.suppressedReason, 'string');
    assert.match(s.suppressedReason, /voiceover/);
    assert.equal(s.approved, false);
    assert.equal(s.evidenceOnly, true);
  }

  const silentPkg = buildVlmEvidencePackage(diag, { speechType: 'silent' });
  assert.deepEqual(silentPkg.objectiveIssues.map((i) => i.code), ['BRIGHTNESS_JUMP_DETECTED']);
  assert.deepEqual(silentPkg.suppressedIssues.map((i) => i.code), ['LIP_SYNC_MISMATCH', 'MOUTH_NOT_MOVING']);
  assert.ok(silentPkg.speech.forbiddenJudgements.includes('missing_dialogue'));
  assert.ok(silentPkg.speech.forbiddenJudgements.includes('lip_sync_mismatch'));

  const dlgPkg = buildVlmEvidencePackage(diag, { speechType: 'on_screen_dialogue' });
  assert.equal(dlgPkg.speech.lipSyncApplicable, true);
  assert.equal(dlgPkg.speech.lipSyncCheck, 'applicable');
  assert.deepEqual(dlgPkg.speech.forbiddenJudgements, []);
  assert.deepEqual(
    dlgPkg.objectiveIssues.map((i) => i.code),
    ['LIP_SYNC_MISMATCH', 'MOUTH_NOT_MOVING', 'BRIGHTNESS_JUMP_DETECTED'],
  );
  assert.deepEqual(dlgPkg.suppressedIssues, []);
});

test('3. missing image, missing metrics, and invalid sha256 produce indeterminate with missing paths', () => {
  const diag = makeValidDiagnostics();
  delete diag.images.roiZoomStrip;
  diag.images.anchorGrid.sha256 = 'not-a-sha';
  diag.images.sequenceStrip.timestampsSec = [];
  diag.metrics = null;

  const pkg = buildVlmEvidencePackage(diag, { speechType: 'voiceover' });
  assert.equal(pkg.verdict, 'indeterminate');
  assert.equal(pkg.approved, false);
  assert.ok(pkg.missing.includes('images.anchorGrid.sha256'));
  assert.ok(pkg.missing.includes('images.sequenceStrip.timestampsSec'));
  assert.ok(pkg.missing.includes('images.roiZoomStrip'));
  assert.ok(pkg.missing.includes('metrics'));

  // Missing image entry is still present with null fields and empty timestampsSec
  assert.equal(pkg.images.length, 3);
  assert.deepEqual(pkg.images[2], {
    key: 'roiZoomStrip',
    kind: null,
    path: null,
    relPath: null,
    mediaUrl: null,
    sha256: null,
    bytes: null,
    width: null,
    height: null,
    columns: null,
    rows: null,
    timestampsSec: [],
  });
  // Missing metrics never guesses detected: false
  assert.equal(pkg.metricsSummary.freeze.detected, null);
  assert.equal(pkg.metricsSummary.brightnessJumps.detected, null);
  assert.equal(pkg.metricsSummary.colorDrift.detected, null);
});

test('4. missing/invalid speechType locks nothing and aliases normalize properly', () => {
  const diag = makeValidDiagnostics();

  const missingPkg = buildVlmEvidencePackage(diag, {});
  assert.equal(missingPkg.verdict, 'indeterminate');
  assert.ok(missingPkg.missing.includes('speechType'));
  assert.equal(missingPkg.speech.type, null);
  assert.equal(missingPkg.speech.locked, false);
  assert.equal(missingPkg.speech.lipSyncCheck, 'unknown_speech_type');

  const invalidPkg = buildVlmEvidencePackage(diag, { speechType: 'singing_in_rain' });
  assert.equal(invalidPkg.verdict, 'indeterminate');
  assert.ok(invalidPkg.missing.includes('speechType'));
  assert.equal(invalidPkg.speech.type, null);
  assert.equal(invalidPkg.speech.locked, false);
  assert.equal(invalidPkg.speech.lipSyncCheck, 'unknown_speech_type');

  assert.equal(buildVlmEvidencePackage(diag, { speechType: ' 旁白 ' }).speech.type, 'voiceover');
  assert.equal(buildVlmEvidencePackage(diag, { voiceType: ' VO ' }).speech.type, 'voiceover');
  assert.equal(buildVlmEvidencePackage(diag, { speech_type: '画外音' }).speech.type, 'voiceover');
  assert.equal(buildVlmEvidencePackage(diag, { speechType: '台词' }).speech.type, 'on_screen_dialogue');
  assert.equal(buildVlmEvidencePackage(diag, { voiceType: 'Dialogue' }).speech.type, 'on_screen_dialogue');
  assert.equal(buildVlmEvidencePackage(diag, { speechType: '无声' }).speech.type, 'silent');
  assert.equal(buildVlmEvidencePackage(diag, { speech_type: ' MUTE ' }).speech.type, 'silent');
});

test('5. null, garbage, and ok:false diagnostics never throw and report indeterminate', () => {
  for (const bad of [null, undefined, 42, 'oops', [], true]) {
    const pkg = buildVlmEvidencePackage(bad, null);
    assert.equal(pkg.verdict, 'indeterminate');
    assert.equal(pkg.approved, false);
    assert.equal(pkg.evidenceOnly, true);
    assert.ok(pkg.missing.includes('diagnostics'));
    assert.equal(pkg.images.length, 3);
    assert.deepEqual(pkg.temporalEvidence.before.frames, []);
    assert.deepEqual(pkg.temporalEvidence.during.frames, []);
    assert.deepEqual(pkg.temporalEvidence.after.frames, []);
  }

  const failed = buildVlmEvidencePackage(
    { ok: false, status: 503, error: 'FFMPEG_NOT_AVAILABLE', verdict: 'passed', approved: true },
    { speechType: 'silent' },
  );
  assert.equal(failed.verdict, 'indeterminate');
  assert.equal(failed.approved, false);
  assert.ok(failed.missing.includes('diagnostics'));
  assert.equal(failed.diagnosticsError, 'FFMPEG_NOT_AVAILABLE');
});

test('6. forged verdict:passed and approved:true with clean metrics are ignored', () => {
  const diag = makeValidDiagnostics({
    verdict: 'passed',
    approved: true,
    autoApproved: true,
    decision: 'approve',
    issues: [],
  });

  const pkg = buildVlmEvidencePackage(diag, { speechType: 'on_screen_dialogue' });
  assert.equal(pkg.verdict, 'needs_human_review');
  assert.equal(pkg.approved, false);
  assert.equal(pkg.autoApproved, false);
  assert.equal(pkg.decision, null);

  const json = JSON.stringify(pkg);
  assert.equal(json.includes('"verdict":"passed"'), false);
  assert.equal(json.includes('"approved":true'), false);
});

test('7. metrics.freeze.detected true backfills FREEZE_DETECTED when issues is empty', () => {
  const diag = makeValidDiagnostics({ issues: [] });
  diag.metrics.freeze = { detected: true, frozenRatio: 0.4, longestFrozenSec: 2.5 };
  diag.metrics.brightnessJumps = { detected: true, jumpCount: 2, maxLumaStep: 0.15 };
  diag.metrics.colorDrift = { detected: true, driftRms: 0.11 };
  diag.metrics.issues = [];

  const pkg = buildVlmEvidencePackage(diag, { speechType: 'voiceover' });
  const codes = pkg.objectiveIssues.map((i) => i.code);
  assert.ok(codes.includes('FREEZE_DETECTED'));
  assert.ok(codes.includes('BRIGHTNESS_JUMP_DETECTED'));
  assert.ok(codes.includes('COLOR_DRIFT_DETECTED'));

  const freezeIssue = pkg.objectiveIssues.find((i) => i.code === 'FREEZE_DETECTED');
  assert.match(freezeIssue.message, /0\.4/);
  assert.match(freezeIssue.message, /2\.5/);
  assert.equal(freezeIssue.evidenceOnly, true);
  assert.equal(freezeIssue.approved, false);
});

test('8. does not mutate diagnostics or opts inputs', () => {
  const diag = makeValidDiagnostics({
    issues: [
      { code: 'LIP_SYNC_MISMATCH', severity: 'warning', message: 'offset', detail: { nested: [1, 2] } },
    ],
  });
  const opts = { speechType: 'voiceover', shotId: 's1', takeId: 't1' };
  const diagSnapshot = structuredClone(diag);
  const optsSnapshot = structuredClone(opts);

  const pkg = buildVlmEvidencePackage(diag, opts);
  assert.deepEqual(diag, diagSnapshot);
  assert.deepEqual(opts, optsSnapshot);
  // Ensure input detail was not frozen by deepFreeze on output
  diag.issues[0].detail.nested.push(3);
  assert.deepEqual(diag.issues[0].detail.nested, [1, 2, 3]);
  assert.equal(Object.isFrozen(pkg), true);
});

test('9. consumes real computeObjectiveFrameMetrics output with synthetic samples', () => {
  // Construct 12 samples: frozen tail, sharp brightness jump mid-clip, and strong colour drift.
  const samples = Array.from({ length: 12 }, (_, i) => {
    const t = i * 0.5;
    if (i < 4) return { timestampSec: t, meanRgb: [40, 40, 60], meanAbsDiffFromPrev: i === 0 ? null : 0.04 };
    if (i === 4) return { timestampSec: t, meanRgb: [190, 180, 140], meanAbsDiffFromPrev: 0.45 };
    return { timestampSec: t, meanRgb: [200, 120, 60], meanAbsDiffFromPrev: 0.0005 };
  });

  const metrics = computeObjectiveFrameMetrics(samples);
  assert.equal(metrics.freeze.detected, true);
  assert.equal(metrics.brightnessJumps.detected, true);
  assert.equal(metrics.colorDrift.detected, true);
  assert.equal(metrics.issues.length, 3);

  const diag = makeValidDiagnostics({
    source: { durationSec: 6, width: 1280, height: 720, fps: 24 },
    metrics,
    issues: metrics.issues,
  });

  const pkg = buildVlmEvidencePackage(diag, { speechType: 'on_screen_dialogue' });
  assert.equal(pkg.verdict, 'needs_human_review');
  assert.deepEqual(pkg.missing, []);
  assert.equal(pkg.metricsSummary.sampleCount, metrics.sampleCount);
  assert.equal(pkg.metricsSummary.freeze.detected, metrics.freeze.detected);
  assert.equal(pkg.metricsSummary.freeze.frozenRatio, metrics.freeze.frozenRatio);
  assert.equal(pkg.metricsSummary.freeze.longestFrozenSec, metrics.freeze.longestFrozenSec);
  assert.equal(pkg.metricsSummary.brightnessJumps.detected, metrics.brightnessJumps.detected);
  assert.equal(pkg.metricsSummary.brightnessJumps.jumpCount, metrics.brightnessJumps.jumpCount);
  assert.equal(pkg.metricsSummary.brightnessJumps.maxLumaStep, metrics.brightnessJumps.maxLumaStep);
  assert.equal(pkg.metricsSummary.colorDrift.detected, metrics.colorDrift.detected);
  assert.equal(pkg.metricsSummary.colorDrift.driftRms, metrics.colorDrift.driftRms);
  assert.deepEqual(
    pkg.objectiveIssues.map((i) => i.code),
    metrics.issues.map((i) => i.code),
  );
  assert.equal(pkg.objectiveIssues.every((i) => i.evidenceOnly === true && i.approved === false), true);
});
