import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SCHEDULE_SCHEMA_VERSION,
  DEFAULT_FPS,
  buildSchedule,
  deriveScheduleViews,
  validateScheduleConsistency,
  compareDurations,
  exportCapCutDraft,
  scheduleToSrt,
} from '../src/core/scheduleExport.js';

import {
  NODE_RUN_SCHEMA_VERSION,
  NODE_RUN_STATUSES,
  TERMINAL_STATUSES,
  DEFAULT_LEASE_TTL_MS,
  DEFAULT_HEARTBEAT_STALE_MS,
  createNodeRun,
  evaluatePrecheck,
  buildNodePrecheck,
  queueRun,
  startRun,
  reportProgress,
  heartbeat,
  isHeartbeatStale,
  isLeaseExpired,
  canAcquireLease,
  stopRun,
  completeRun,
  failRun,
  serializeRun,
  serializeRuns,
  deserializeRun,
  deserializeRuns,
} from '../src/core/nodeRunLifecycle.js';

/* ============================================================================
 * P0-6: scheduleExport.js
 * ============================================================================ */

test('schedule: frame quantization and exact accumulation without float drift', () => {
  const input = {
    fps: 30,
    shots: [
      { id: 's1', durationSec: 0.04, text: 'Flash', speaker: 'A', videoRef: 'clips/s1.mp4', voiceRef: 'vo/s1.wav' },
      { id: 's2', durationSec: 0.1, text: 'Line two', speaker: 'B', videoRef: 'clips/s2.mp4' },
      { id: 's3', durationFrames: 5, videoRef: 'clips/s3.mp4' },
    ],
  };
  const schedule = buildSchedule(input);

  assert.equal(schedule.schemaVersion, SCHEDULE_SCHEMA_VERSION);
  assert.equal(schedule.fps, 30);
  assert.equal(schedule.frameDurationSec, 1 / 30);
  assert.equal(schedule.totalFrames, 9); // 1 + 3 + 5
  assert.equal(schedule.totalDurationSec, 9 / 30);

  assert.deepEqual(
    schedule.segments.map((s) => [s.id, s.startFrame, s.endFrame, s.durationFrames]),
    [
      ['s1', 0, 1, 1],
      ['s2', 1, 4, 3],
      ['s3', 4, 9, 5],
    ]
  );
  assert.equal(schedule.segments[0].startSec, 0);
  assert.equal(schedule.segments[0].endSec, 1 / 30);
  assert.equal(schedule.segments[1].startSec, 1 / 30);
  assert.equal(schedule.segments[1].endSec, 4 / 30);
  assert.equal(schedule.segments[2].endSec, 9 / 30);

  // Zero drift across all views
  const check = validateScheduleConsistency(schedule);
  assert.equal(check.ok, true);
  assert.equal(check.errors.length, 0);
  assert.equal(check.maxDriftFrames, 0);
  assert.equal(check.maxDriftSec, 0);
  assert.equal(check.toleranceFrames, 1);
  assert.equal(check.fps, 30);
});

test('schedule: multi-segment with gapFrames maintains monotonic ranges and matching views', () => {
  const schedule = buildSchedule({
    fps: 24,
    gapFrames: 6,
    shots: [
      { id: 'shot_1', durationSec: 1, text: 'Opening' },
      { id: 'shot_2', durationSec: 2 },
      { id: 'shot_3', durationSec: 0.5, text: 'Ending', speaker: 'Narrator' },
    ],
  });

  assert.equal(schedule.gapFrames, 6);
  // 24 + 6 + 48 + 6 + 12 = 96 frames = 4.0s
  assert.equal(schedule.totalFrames, 96);
  assert.equal(schedule.totalDurationSec, 4);
  assert.deepEqual(
    schedule.segments.map((s) => [s.startFrame, s.endFrame]),
    [
      [0, 24],
      [30, 78],
      [84, 96],
    ]
  );

  // deriveScheduleViews matches embedded views exactly
  const rederived = deriveScheduleViews(schedule);
  assert.deepEqual(rederived, schedule.views);

  // Only segments with text appear in subtitles, and lie within parent segments
  assert.equal(schedule.views.subtitles.length, 2);
  assert.deepEqual(
    schedule.views.subtitles.map((sub) => [sub.shotId, sub.startFrame, sub.endFrame, sub.text, sub.speaker]),
    [
      ['shot_1', 0, 24, 'Opening', ''],
      ['shot_3', 84, 96, 'Ending', 'Narrator'],
    ]
  );
  assert.equal(schedule.views.subtitleTotalSec, 4);
  assert.equal(validateScheduleConsistency(schedule).ok, true);
});

test('schedule: validator detects tampered render duration (>=1 frame) and segment overlap', () => {
  const schedule = buildSchedule({
    fps: 30,
    shots: [
      { id: 'a', durationFrames: 30, text: 'Hello' },
      { id: 'b', durationFrames: 30, text: 'World' },
    ],
  });

  const tamperedDuration = structuredClone(schedule);
  tamperedDuration.views.render.totalDurationSec += 1 / 30;
  const resDur = validateScheduleConsistency(tamperedDuration);
  assert.equal(resDur.ok, false);
  assert.ok(resDur.errors.some((e) => e.code === 'DURATION_DRIFT_EXCEEDS_FRAME'));
  assert.ok(resDur.maxDriftFrames >= 1 - 1e-9);

  const tamperedOverlap = structuredClone(schedule);
  tamperedOverlap.segments[1].startFrame = 25;
  tamperedOverlap.segments[1].durationFrames = 35;
  const resOverlap = validateScheduleConsistency(tamperedOverlap);
  assert.equal(resOverlap.ok, false);
  assert.ok(resOverlap.errors.some((e) => e.code === 'SEGMENT_OVERLAP'));
});

test('schedule: compareDurations boundary (exact 1 frame fails, 0.9 frame passes)', () => {
  const fps = 30;
  const exactOne = compareDurations(
    { previewSec: 10, renderSec: 10 + 1 / fps, subtitleSec: 10 },
    fps
  );
  assert.equal(exactOne.ok, false);
  assert.equal(exactOne.errors[0].code, 'DURATION_DRIFT_EXCEEDS_FRAME');
  assert.ok(exactOne.maxDriftFrames >= 1 - 1e-9);

  const pointNine = compareDurations(
    { previewSec: 10, renderSec: 10 + 0.9 / fps, subtitleSec: 10 },
    fps
  );
  assert.equal(pointNine.ok, true);
  assert.equal(pointNine.errors.length, 0);
  assert.ok(Math.abs(pointNine.maxDriftFrames - 0.9) < 1e-6);

  const invalid = compareDurations({ previewSec: -1, renderSec: 1, subtitleSec: 1 }, fps);
  assert.equal(invalid.ok, false);
  assert.equal(invalid.errors[0].code, 'INVALID_DURATION');
});

test('schedule: empty shots, invalid fps fallback/clamp, and input immutability', () => {
  const empty = buildSchedule({ fps: 30, shots: [] });
  assert.equal(empty.totalFrames, 0);
  assert.equal(empty.totalDurationSec, 0);
  assert.deepEqual(empty.segments, []);
  assert.deepEqual(empty.views.subtitles, []);
  assert.equal(validateScheduleConsistency(empty).ok, true);

  assert.equal(buildSchedule({ fps: 0, shots: [] }).fps, DEFAULT_FPS);
  assert.equal(buildSchedule({ fps: -12, shots: [] }).fps, DEFAULT_FPS);
  assert.equal(buildSchedule({ fps: 'invalid', shots: [] }).fps, DEFAULT_FPS);
  assert.equal(buildSchedule({ fps: 0.2, shots: [] }).fps, 1);
  assert.equal(buildSchedule({ fps: 500, shots: [] }).fps, 120);

  const rawInput = Object.freeze({
    fps: 30,
    shots: Object.freeze([
      Object.freeze({ id: 'imm_1', durationSec: 1, text: 'Frozen' }),
    ]),
  });
  const built = buildSchedule(rawInput);
  assert.equal(built.totalFrames, 30);
  assert.equal(rawInput.shots[0].id, 'imm_1');
});

test('schedule: exportCapCutDraft produces deterministic three-track JSON aligned to microseconds', () => {
  const schedule = buildSchedule({
    fps: 30,
    shots: [
      { id: 'c1', durationFrames: 1, videoRef: 'v1.mp4', voiceRef: 'a1.wav', text: 'One', speaker: 'Hero' },
      { id: 'c2', durationFrames: 2, videoRef: 'v2.mp4' },
      { id: 'c3', durationFrames: 3, videoRef: 'v3.mp4', voiceRef: 'a3.wav', text: 'Three', speaker: 'Villain' },
    ],
  });

  const opts = { name: 'Ep01', width: 1080, height: 1920, ratio: '9:16', idPrefix: 'ep01' };
  const draftA = exportCapCutDraft(schedule, opts);
  const draftB = exportCapCutDraft(schedule, opts);
  assert.deepEqual(draftA, draftB);

  assert.equal(draftA.name, 'Ep01');
  assert.equal(draftA.fps, 30);
  assert.deepEqual(draftA.canvas_config, { width: 1080, height: 1920, ratio: '9:16' });
  assert.equal(draftA.duration, 200_000); // 6 frames @ 30fps = 0.2s = 200000us

  const videoTrack = draftA.tracks.find((t) => t.type === 'video');
  const audioTrack = draftA.tracks.find((t) => t.type === 'audio');
  const textTrack = draftA.tracks.find((t) => t.type === 'text');
  assert.ok(videoTrack && audioTrack && textTrack);
  assert.equal(videoTrack.segments.length, 3);
  assert.equal(audioTrack.segments.length, 2);
  assert.equal(textTrack.segments.length, 2);

  // Adjacent video segments connect exactly and sum to draft.duration
  let cursor = 0;
  for (const seg of videoTrack.segments) {
    assert.equal(seg.target_timerange.start, cursor);
    assert.equal(seg.source_timerange.start, 0);
    assert.equal(seg.source_timerange.duration, seg.target_timerange.duration);
    assert.equal(seg.speed, 1);
    assert.equal(seg.volume, 1);
    assert.ok(draftA.materials.videos.some((m) => m.id === seg.material_id));
    cursor += seg.target_timerange.duration;
  }
  assert.equal(cursor, draftA.duration);

  // Audio and text segments reference materials
  for (const seg of audioTrack.segments) {
    assert.ok(draftA.materials.audios.some((m) => m.id === seg.material_id));
  }
  for (const seg of textTrack.segments) {
    assert.ok(draftA.materials.texts.some((m) => m.id === seg.material_id));
  }
  assert.equal(draftA.materials.texts[0].content, 'One');
  assert.equal(draftA.materials.texts[1].content, 'Three');
  assert.equal(draftA.materials.videos[0].path, 'v1.mp4');
});

test('schedule: exportCapCutDraft with no voice and no subtitles keeps empty audio/text tracks', () => {
  const schedule = buildSchedule({
    fps: 30,
    shots: [{ id: 'silent', durationFrames: 30, videoRef: 'silent.mp4' }],
  });
  const draft = exportCapCutDraft(schedule, { idPrefix: 'sil' });
  const audioTrack = draft.tracks.find((t) => t.type === 'audio');
  const textTrack = draft.tracks.find((t) => t.type === 'text');
  assert.deepEqual(audioTrack.segments, []);
  assert.deepEqual(textTrack.segments, []);
  assert.deepEqual(draft.materials.audios, []);
  assert.deepEqual(draft.materials.texts, []);
  assert.equal(draft.duration, 1_000_000);
});

test('schedule: scheduleToSrt formats HH:MM:SS,mmm timestamps accurately', () => {
  const schedule = buildSchedule({
    fps: 30,
    shots: [
      { id: 't1', durationFrames: 45, text: 'First line' }, // 0.000 -> 1.500
      { id: 't2', durationFrames: 30 }, // silent gap in SRT
      { id: 't3', durationFrames: 60, text: 'Second line' }, // 2.500 -> 4.500
    ],
  });
  const srt = scheduleToSrt(schedule);
  assert.equal(
    srt,
    '1\n00:00:00,000 --> 00:00:01,500\nFirst line\n\n2\n00:00:02,500 --> 00:00:04,500\nSecond line'
  );
  assert.equal(scheduleToSrt(buildSchedule({ shots: [] })), '');
});

/* ============================================================================
 * P0-7: nodeRunLifecycle.js
 * ============================================================================ */

test('lifecycle: constants and createNodeRun deterministic initial idle state', () => {
  assert.deepEqual(NODE_RUN_STATUSES, ['idle', 'queued', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted']);
  assert.deepEqual(TERMINAL_STATUSES, ['succeeded', 'failed', 'cancelled', 'interrupted']);
  assert.equal(DEFAULT_LEASE_TTL_MS, 60_000);
  assert.equal(DEFAULT_HEARTBEAT_STALE_MS, 30_000);

  const created = createNodeRun({ nodeId: 'node_A', kind: 'video', engine: 'flow', now: 1000 });
  assert.equal(created.ok, true);
  assert.equal(created.run.schemaVersion, NODE_RUN_SCHEMA_VERSION);
  assert.equal(created.run.nodeId, 'node_A');
  assert.equal(created.run.runId, 'run_node_A_1000');
  assert.equal(created.run.status, 'idle');
  assert.equal(created.run.progress, 0);
  assert.equal(created.run.lease, null);
  assert.equal(created.run.cancelRequested, false);
  assert.equal(created.run.createdAt, 1000);
  assert.equal(created.run.history.length, 1);

  // Deterministic across identical calls
  const again = createNodeRun({ nodeId: 'node_A', kind: 'video', engine: 'flow', now: 1000 });
  assert.deepEqual(created.run, again.run);

  // Missing nodeId fails gracefully
  assert.equal(createNodeRun({ nodeId: '' }).ok, false);
  assert.equal(createNodeRun({ nodeId: '' }).error, 'INVALID_NODE_ID');
});

test('lifecycle: evaluatePrecheck blocking vs warning and buildNodePrecheck missing prompt', () => {
  const warnOnly = evaluatePrecheck([
    { id: 'prompt', ok: true, severity: 'blocking' },
    { id: 'refs', ok: false, severity: 'warning', detail: 'no refs' },
  ], { now: 2000 });
  assert.equal(warnOnly.canStart, true);
  assert.deepEqual(warnOnly.blockingFailures, []);
  assert.deepEqual(warnOnly.warnings, ['refs']);
  assert.equal(warnOnly.checkedAt, 2000);

  const blocked = evaluatePrecheck({
    prompt: { ok: false, severity: 'blocking' },
    quota: false,
  });
  assert.equal(blocked.canStart, false);
  assert.deepEqual(blocked.blockingFailures, ['prompt', 'quota']);

  const missingPrompt = buildNodePrecheck({ engine: 'gemini', inputs: ['img1'], quotaOk: true, leaseFree: true });
  assert.equal(missingPrompt.canStart, false);
  assert.ok(missingPrompt.blockingFailures.includes('prompt'));
  assert.equal(missingPrompt.warnings.length, 0);

  const ready = buildNodePrecheck({ prompt: 'Close-up rain', engine: 'flow', inputs: [], quotaOk: true, leaseFree: true, durationSec: 4 });
  assert.equal(ready.canStart, true);
  assert.deepEqual(ready.warnings, ['inputs']);
});

test('lifecycle: queueRun, startRun lease acquisition, precheck block, and ALREADY_RUNNING guard', () => {
  const { run: idle } = createNodeRun({ nodeId: 'n1', now: 1000 });
  const queued = queueRun(idle, { now: 1100 });
  assert.equal(queued.ok, true);
  assert.equal(queued.run.status, 'queued');
  assert.equal(idle.status, 'idle'); // input not mutated

  const badPrecheck = buildNodePrecheck({ prompt: '', engine: 'flow' });
  const blocked = startRun(queued.run, { now: 1200, precheck: badPrecheck });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'PRECHECK_BLOCKED');
  assert.equal(queued.run.status, 'queued');

  const started = startRun(queued.run, {
    now: 1200,
    leaseId: 'L1',
    holder: 'worker_1',
    leaseTtlMs: 10_000,
  });
  assert.equal(started.ok, true);
  assert.equal(started.run.status, 'running');
  assert.deepEqual(started.run.lease, {
    leaseId: 'L1',
    holder: 'worker_1',
    acquiredAt: 1200,
    expiresAt: 11_200,
  });
  assert.equal(started.run.startedAt, 1200);
  assert.equal(started.run.lastHeartbeatAt, 1200);

  const dup = startRun(started.run, { now: 1300 });
  assert.equal(dup.ok, false);
  assert.equal(dup.error, 'ALREADY_RUNNING');
});

test('lifecycle: reportProgress normalizes percentages, clamps [0,1], enforces monotonic progress', () => {
  const { run: idle } = createNodeRun({ nodeId: 'n2', now: 1000 });
  assert.equal(reportProgress(idle, { now: 1001, progress: 0.5 }).ok, false);
  assert.equal(reportProgress(idle, { now: 1001, progress: 0.5 }).error, 'NOT_RUNNING');

  const { run: running } = startRun(idle, { now: 1000 });
  const p1 = reportProgress(running, { now: 2000, progress: 40, stage: 'render', message: '40%' });
  assert.equal(p1.ok, true);
  assert.equal(p1.run.progress, 0.4);
  assert.equal(p1.run.stage, 'render');
  assert.equal(p1.run.message, '40%');
  assert.equal(p1.run.lastHeartbeatAt, 2000);
  assert.equal(p1.run.heartbeatCount, 1);

  // Backwards progress is clamped to current value (0.4)
  const p2 = reportProgress(p1.run, { now: 3000, progress: 0.2 });
  assert.equal(p2.run.progress, 0.4);
  assert.equal(p2.run.heartbeatCount, 2);

  // >100% clamped to 1
  const p3 = reportProgress(p2.run, { now: 4000, progress: 150 });
  assert.equal(p3.run.progress, 1);
  assert.equal(running.progress, 0); // original not mutated
});

test('lifecycle: heartbeat updates timestamp/count without altering progress, stale check works', () => {
  const { run: idle } = createNodeRun({ nodeId: 'n3', now: 0 });
  assert.equal(isHeartbeatStale(idle, { now: 100_000 }), false);

  const { run: running } = startRun(idle, { now: 1000, leaseTtlMs: 60_000 });
  const p = reportProgress(running, { now: 5000, progress: 0.5 }).run;
  const hb = heartbeat(p, { now: 20_000 });
  assert.equal(hb.ok, true);
  assert.equal(hb.run.progress, 0.5);
  assert.equal(hb.run.lastHeartbeatAt, 20_000);
  assert.equal(hb.run.heartbeatCount, 2);

  assert.equal(isHeartbeatStale(hb.run, { now: 49_000, staleMs: 30_000 }), false);
  assert.equal(isHeartbeatStale(hb.run, { now: 50_001, staleMs: 30_000 }), true);
});

test('lifecycle: stopRun cancels, freezes progress, releases lease, is idempotent, allows new run', () => {
  const { run: idle } = createNodeRun({ nodeId: 'n4', now: 1000 });
  const { run: running } = startRun(idle, { now: 1000, leaseId: 'leaseA', holder: 'h1', leaseTtlMs: 60_000 });
  const mid = reportProgress(running, { now: 2000, progress: 0.65 }).run;

  const stopped = stopRun(mid, { now: 3000, reason: 'user_clicked_stop' });
  assert.equal(stopped.ok, true);
  assert.equal(stopped.idempotent, false);
  assert.equal(stopped.run.status, 'cancelled');
  assert.equal(stopped.run.cancelRequested, true);
  assert.equal(stopped.run.progress, 0.65);
  assert.equal(stopped.run.lease, null);
  assert.equal(stopped.run.releasedLease.leaseId, 'leaseA');
  assert.equal(stopped.run.leaseReleasedAt, 3000);
  assert.equal(stopped.run.finishedAt, 3000);

  // Idempotent on terminal state
  const stoppedAgain = stopRun(stopped.run, { now: 4000 });
  assert.equal(stoppedAgain.ok, true);
  assert.equal(stoppedAgain.idempotent, true);
  assert.deepEqual(stoppedAgain.run, stopped.run);

  // Can create and start a new run for the same node immediately
  const nextCreated = createNodeRun({ nodeId: 'n4', now: 5000 });
  const nextStarted = startRun(nextCreated.run, { now: 5000, holder: 'h2' });
  assert.equal(nextStarted.ok, true);
  assert.equal(nextStarted.run.status, 'running');
});

test('lifecycle: canAcquireLease and isLeaseExpired enforcement', () => {
  const { run: idle } = createNodeRun({ nodeId: 'n5', now: 1000 });
  assert.equal(canAcquireLease(idle, { now: 1000, holder: 'h1' }), true);
  assert.equal(isLeaseExpired(idle, { now: 1000 }), true);

  const { run: running } = startRun(idle, { now: 1000, holder: 'h1', leaseTtlMs: 5000 });
  assert.equal(isLeaseExpired(running, { now: 5999 }), false);
  assert.equal(isLeaseExpired(running, { now: 6000 }), true);
  assert.equal(canAcquireLease(running, { now: 2000, holder: 'h1' }), true);
  assert.equal(canAcquireLease(running, { now: 2000, holder: 'h2' }), false);
  assert.equal(canAcquireLease(running, { now: 6000, holder: 'h2' }), true);
});

test('lifecycle: completeRun and failRun release leases and guard illegal transitions', () => {
  const { run: idle } = createNodeRun({ nodeId: 'n6', now: 1000 });
  assert.equal(completeRun(idle, { now: 1100 }).error, 'INVALID_TRANSITION');
  assert.equal(failRun(idle, { now: 1100, error: 'boom' }).error, 'INVALID_TRANSITION');

  const { run: running } = startRun(idle, { now: 1000, leaseId: 'Lc' });
  const done = completeRun(running, { now: 2000, result: { assetId: 'a1' } });
  assert.equal(done.ok, true);
  assert.equal(done.run.status, 'succeeded');
  assert.equal(done.run.progress, 1);
  assert.equal(done.run.lease, null);
  assert.equal(done.run.releasedLease.leaseId, 'Lc');
  assert.deepEqual(done.run.result, { assetId: 'a1' });

  // Illegal transition from terminal does not mutate
  const restartAfterDone = startRun(done.run, { now: 3000 });
  assert.equal(restartAfterDone.ok, false);
  assert.equal(restartAfterDone.error, 'INVALID_TRANSITION');
  assert.equal(done.run.status, 'succeeded');

  const { run: running2 } = startRun(createNodeRun({ nodeId: 'n7', now: 1000 }).run, { now: 1000, leaseId: 'Lf' });
  const failed = failRun(running2, { now: 2500, error: 'TIMEOUT' });
  assert.equal(failed.ok, true);
  assert.equal(failed.run.status, 'failed');
  assert.equal(failed.run.error, 'TIMEOUT');
  assert.equal(failed.run.lease, null);
  assert.equal(failed.run.releasedLease.leaseId, 'Lf');
});

test('lifecycle: serialize/deserialize terminal, fresh running (needsReattach), stale running (interrupted)', () => {
  const { run: rTerm } = completeRun(startRun(createNodeRun({ nodeId: 't1', now: 1000 }).run, { now: 1000 }).run, { now: 2000 });
  const recTerm = deserializeRun(serializeRun(rTerm, { now: 2000 }), { now: 999_999 });
  assert.equal(recTerm.ok, true);
  assert.equal(recTerm.recovered, 'terminal');
  assert.equal(recTerm.run.status, 'succeeded');

  const { run: rFresh } = startRun(createNodeRun({ nodeId: 't2', now: 1000 }).run, {
    now: 1000,
    leaseTtlMs: 60_000,
  });
  const recFresh = deserializeRun(serializeRun(rFresh, { now: 5000 }), { now: 10_000, staleMs: 30_000 });
  assert.equal(recFresh.ok, true);
  assert.equal(recFresh.recovered, 'running');
  assert.equal(recFresh.run.status, 'running');
  assert.equal(recFresh.run.needsReattach, true);

  const { run: rStale } = startRun(createNodeRun({ nodeId: 't3', now: 1000 }).run, {
    now: 1000,
    leaseId: 'staleL',
    leaseTtlMs: 60_000,
  });
  const recStale = deserializeRun(serializeRun(rStale, { now: 2000 }), { now: 40_000, staleMs: 30_000 });
  assert.equal(recStale.ok, true);
  assert.equal(recStale.recovered, 'interrupted');
  assert.equal(recStale.run.status, 'interrupted');
  assert.equal(recStale.run.lease, null);
  assert.equal(recStale.run.releasedLease.leaseId, 'staleL');
  assert.equal(recStale.reason, 'heartbeat_stale');
});

test('lifecycle: corrupt JSON returns CORRUPT_STATE without throwing, batch serialize/deserialize works', () => {
  const bad1 = deserializeRun('{not valid json');
  assert.equal(bad1.ok, false);
  assert.equal(bad1.error, 'CORRUPT_STATE');

  const bad2 = deserializeRun(JSON.stringify({ run: { nodeId: 'x' } }));
  assert.equal(bad2.ok, false);
  assert.equal(bad2.error, 'CORRUPT_STATE');

  const badBatch = deserializeRuns('broken');
  assert.equal(badBatch.ok, false);
  assert.equal(badBatch.error, 'CORRUPT_STATE');

  const rA = startRun(createNodeRun({ nodeId: 'a', now: 1000 }).run, { now: 1000, leaseTtlMs: 60_000 }).run;
  const rB = stopRun(startRun(createNodeRun({ nodeId: 'b', now: 1000 }).run, { now: 1000 }).run, { now: 2000 }).run;
  const rC = startRun(createNodeRun({ nodeId: 'c', now: 1000 }).run, { now: 1000, leaseTtlMs: 5_000 }).run;

  const json = serializeRuns([rA, rB, rC], { now: 2000 });
  const recovered = deserializeRuns(json, { now: 10_000, staleMs: 30_000 });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.errors.length, 0);
  assert.equal(recovered.runs.a.status, 'running');
  assert.equal(recovered.runs.a.needsReattach, true);
  assert.equal(recovered.runs.b.status, 'cancelled');
  assert.equal(recovered.results.b.recovered, 'terminal');
  assert.equal(recovered.runs.c.status, 'interrupted');
  assert.equal(recovered.runs.c.lease, null);
  assert.equal(recovered.results.c.reason, 'lease_expired');
});

test('schedule: validator detects subtitle out of segment range', () => {
  const schedule = buildSchedule({
    fps: 30,
    shots: [
      { id: 's1', durationFrames: 30, text: 'First' },
      { id: 's2', durationFrames: 30, text: 'Second' },
    ],
  });
  const tampered = structuredClone(schedule);
  tampered.views.subtitles[0].endFrame = 35; // exceeds s1 [0, 30)
  const check = validateScheduleConsistency(tampered);
  assert.equal(check.ok, false);
  assert.ok(check.errors.some((e) => e.code === 'SUBTITLE_OUT_OF_RANGE'));
});

test('lifecycle: history truncates to 50 entries and frozen inputs are never mutated', () => {
  let current = createNodeRun({ nodeId: 'hist', now: 0 }).run;
  current = Object.freeze(current);
  let r = startRun(current, { now: 1 });
  assert.equal(r.ok, true);
  assert.equal(current.status, 'idle');

  // Synthesize a run with 49 prior history entries and perform 2 transitions
  const seeded = Object.freeze({
    ...r.run,
    history: Object.freeze(
      Array.from({ length: 49 }, (_, i) => Object.freeze({ status: 'running', at: i, reason: `step_${i}` }))
    ),
  });
  const done = completeRun(seeded, { now: 100 });
  assert.equal(done.ok, true);
  assert.equal(done.run.history.length, 50);
  assert.equal(done.run.history[0].reason, 'step_0');
  assert.equal(done.run.history[49].status, 'succeeded');

  // Over 50 entries drops oldest
  const seededFull = Object.freeze({
    ...r.run,
    history: Object.freeze(
      Array.from({ length: 50 }, (_, i) => Object.freeze({ status: 'running', at: i, reason: `step_${i}` }))
    ),
  });
  const doneFull = failRun(seededFull, { now: 200, error: 'ERR' });
  assert.equal(doneFull.ok, true);
  assert.equal(doneFull.run.history.length, 50);
  assert.equal(doneFull.run.history[0].reason, 'step_1');
  assert.equal(doneFull.run.history[49].status, 'failed');
  assert.equal(seededFull.status, 'running');
});

