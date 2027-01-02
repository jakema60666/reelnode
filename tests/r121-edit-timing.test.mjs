import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EDIT_TIMING_DEFAULTS,
  planPerformancePauses,
  planConstantGain,
  planJlCuts,
} from '../src/core/editTiming.js';

const codes = (warnings) => warnings.map((w) => w.code);

/* ---------------- planPerformancePauses ---------------- */

test('pauses: reveal and heavy reaction keep longer silence than dialogue/action', () => {
  const plan = planPerformancePauses([
    { id: 'a', dialogue: '我们走吧。', durationSec: 4, dialogueEndSec: 3.5 },
    { id: 'b', action: '她推门跑出院子', durationSec: 3 },
    { id: 'c', beatType: 'reveal', dialogue: '原来凶手竟然是他。', durationSec: 6, dialogueEndSec: 4 },
    { id: 'd', action: '他听完愣住，浑身颤抖', durationSec: 6, dialogueEndSec: 4 },
    { id: 'e', beatType: 'reveal', action: '她崩溃痛哭，泣不成声', durationSec: 8, dialogueEndSec: 5 },
  ]);
  assert.equal(plan.evidenceOnly, true);
  assert.equal(plan.approved, false);
  const byId = Object.fromEntries(plan.shots.map((s) => [s.shotId, s]));
  assert.equal(byId.a.kind, 'dialogue');
  assert.equal(byId.a.pauseAfterSec, 0.28);
  assert.equal(byId.b.kind, 'action');
  assert.equal(byId.b.pauseAfterSec, 0.14);
  assert.equal(byId.b.reactionHoldSec, 0);
  assert.ok(byId.c.pauseAfterSec >= 1.1, `reveal pause ${byId.c.pauseAfterSec}`);
  assert.ok(byId.d.pauseAfterSec >= 0.9, `heavy pause ${byId.d.pauseAfterSec}`);
  assert.ok(byId.e.pauseAfterSec > byId.c.pauseAfterSec);
  assert.ok(byId.e.pauseAfterSec > byId.d.pauseAfterSec);
  for (const s of plan.shots) {
    assert.ok(s.reactionHoldSec <= s.pauseAfterSec, `${s.shotId} hold within pause`);
    assert.ok(Array.isArray(s.warnings));
  }
  assert.equal(plan.totalPauseAfterSec,
    Math.round(plan.shots.reduce((sum, s) => sum + s.pauseAfterSec, 0) * 1000) / 1000);
});

test('pauses: accepts {segments} wrapper and segmentId', () => {
  const plan = planPerformancePauses({ segments: [{ segmentId: 's1', dialogue: '好。' }] });
  assert.equal(plan.shots.length, 1);
  assert.equal(plan.shots[0].shotId, 's1');
  assert.equal(plan.shots[0].isLast, true);
});

test('pauses: planned pause shorter than recommended warns EARLY_CUT_RISK with shortfall', () => {
  const plan = planPerformancePauses([
    { id: 'r', isReveal: true, dialogue: '真相大白。', plannedPauseAfterSec: 0.2, durationSec: 6, dialogueEndSec: 4 },
  ]);
  const s = plan.shots[0];
  assert.ok(codes(s.warnings).includes('EARLY_CUT_RISK'));
  const w = s.warnings.find((x) => x.code === 'EARLY_CUT_RISK');
  assert.equal(w.plannedPauseAfterSec, 0.2);
  assert.equal(w.shortfallSec, Math.round((s.pauseAfterSec - 0.2) * 1000) / 1000);
  assert.ok(codes(plan.warnings).includes('EARLY_CUT_RISK'));
});

test('pauses: excessive planned pause warns EXCESSIVE_PAUSE, adequate plan stays quiet', () => {
  const plan = planPerformancePauses([
    { id: 'x', dialogue: '嗯。', pauseAfterSec: 2.4 },
    { id: 'y', dialogue: '嗯。', pauseAfterSec: 0.3 },
  ]);
  assert.ok(codes(plan.shots[0].warnings).includes('EXCESSIVE_PAUSE'));
  assert.deepEqual(plan.shots[1].warnings, []);
});

test('pauses: tail too short for the hold warns INSUFFICIENT_TAIL', () => {
  const plan = planPerformancePauses([
    { id: 't', heavyReaction: true, durationSec: 4, dialogueEndSec: 3.8 },
  ]);
  const s = plan.shots[0];
  assert.equal(s.tailAvailableSec, 0.2);
  const w = s.warnings.find((x) => x.code === 'INSUFFICIENT_TAIL');
  assert.ok(w);
  assert.ok(w.shortfallSec > 0);
});

test('pauses: heavy/reveal without tail evidence warns, ordinary shot does not', () => {
  const plan = planPerformancePauses([
    { id: 'h', heavyReaction: true },
    { id: 'n', dialogue: '走吧。' },
  ]);
  assert.ok(codes(plan.shots[0].warnings).includes('TAIL_EVIDENCE_MISSING'));
  assert.equal(codes(plan.shots[1].warnings).includes('TAIL_EVIDENCE_MISSING'), false);
});

test('pauses: intensity scales on both 0..1 and 0..10, requested floor honoured, cap clamps', () => {
  const plan = planPerformancePauses([
    { id: 'i1', isReaction: true, emotionIntensity: 0.8, durationSec: 6, dialogueEndSec: 4 },
    { id: 'i2', isReaction: true, emotionIntensity: 8, durationSec: 6, dialogueEndSec: 4 },
    { id: 'i3', isReaction: true, emotionIntensity: 0.2, durationSec: 6, dialogueEndSec: 4 },
    { id: 'req', dialogue: '停。', requestedPauseAfterSec: 1.6 },
    { id: 'cap', dialogue: '停。', requestedPauseAfterSec: 9 },
  ]);
  const byId = Object.fromEntries(plan.shots.map((s) => [s.shotId, s]));
  assert.equal(byId.i1.pauseAfterSec, byId.i2.pauseAfterSec);
  assert.ok(byId.i1.pauseAfterSec > byId.i3.pauseAfterSec);
  assert.equal(byId.req.pauseAfterSec, 1.6);
  assert.equal(byId.cap.pauseAfterSec, EDIT_TIMING_DEFAULTS.maxPauseAfterSec);
  assert.ok(codes(byId.cap.warnings).includes('PAUSE_CLAMPED_TO_MAX'));
});

test('pauses: fast cut shortens ordinary shots but never overrides a reveal hold', () => {
  const plan = planPerformancePauses([
    { id: 'f', dialogue: '快快快！', fastCut: true },
    { id: 'fr', isReveal: true, dialogue: '竟然是他！', fastCut: true, durationSec: 6, dialogueEndSec: 4 },
  ]);
  assert.ok(plan.shots[0].pauseAfterSec <= 0.16);
  assert.ok(plan.shots[1].pauseAfterSec >= 1.1);
  assert.ok(codes(plan.shots[1].warnings).includes('FAST_CUT_CONFLICTS_WITH_HOLD'));
});

test('pauses: empty and invalid input stay evidence-only with warnings, input not mutated', () => {
  for (const bad of [[], null, undefined, {}, { shots: [] }]) {
    const plan = planPerformancePauses(bad);
    assert.deepEqual(plan.shots, []);
    assert.equal(plan.approved, false);
    assert.ok(codes(plan.warnings).includes('EMPTY_INPUT'));
  }
  const frozen = Object.freeze([Object.freeze({ id: 'z', dialogue: '好。' }), null, 'junk']);
  const plan = planPerformancePauses(frozen);
  assert.equal(plan.shots.length, 3);
  assert.ok(codes(plan.shots[1].warnings).includes('INVALID_SHOT'));
  assert.equal(plan.shots[1].pauseAfterSec, 0);
  assert.equal(plan.shots[2].shotId, 'shot_3');
});

/* ---------------- planConstantGain ---------------- */

test('gain: plain boost to target with headroom needs no limiter', () => {
  const plan = planConstantGain({ measuredI: -20, measuredTP: -9, targetI: -14, targetTP: -1, maxGainDb: 12 });
  assert.equal(plan.ok, true);
  assert.equal(plan.evidenceOnly, true);
  assert.equal(plan.approved, false);
  assert.equal(plan.gainDb, 6);
  assert.equal(plan.requestedGainDb, 6);
  assert.equal(plan.gainCapped, false);
  assert.equal(plan.predictedI, -14);
  assert.equal(plan.predictedTpBeforeLimiter, -3);
  assert.equal(plan.predictedTP, -3);
  assert.equal(plan.limiterCeilingDb, -1);
  assert.equal(plan.limiterRequired, false);
  assert.equal(plan.overflow, false);
  assert.equal(plan.overflowDb, 0);
  assert.equal(plan.clippedSecEstimate, 0);
  assert.equal(plan.shortfallDb, 0);
  assert.deepEqual(plan.warnings, []);
});

test('gain: peak overflow sets limiter ceiling and reports overflow amount', () => {
  const plan = planConstantGain({
    measuredI: -20, measuredTP: -4, targetI: -14, targetTP: -1, maxGainDb: 12, peakExcessSec: 0.42, durationSec: 30,
  });
  assert.equal(plan.gainDb, 6);
  assert.equal(plan.predictedTpBeforeLimiter, 2);
  assert.equal(plan.predictedTP, -1);
  assert.equal(plan.limiterRequired, true);
  assert.equal(plan.overflow, true);
  assert.equal(plan.overflowDb, 3);
  assert.equal(plan.clippedSecEstimate, 0.42);
  assert.ok(codes(plan.warnings).includes('LIMITER_REQUIRED'));
  assert.equal(codes(plan.warnings).includes('HEAVY_LIMITING'), false);
  // Gain that would fit the peak target with no limiter at all.
  assert.equal(plan.gainDbForTp, 3);
});

test('gain: heavy limiting and unknown clipped seconds are warned, estimate stays null', () => {
  const plan = planConstantGain({ measuredI: -26, measuredTP: -2, targetI: -14, targetTP: -1, maxGainDb: 20 });
  assert.equal(plan.overflowDb, 11); // gain 12 dB: TP -2 -> 10, target -1
  assert.equal(plan.clippedSecEstimate, null);
  assert.ok(codes(plan.warnings).includes('HEAVY_LIMITING'));
  assert.ok(codes(plan.warnings).includes('CLIPPED_SEC_UNKNOWN'));
});

test('gain: maxGainDb caps boost and reports shortfall; null means uncapped', () => {
  const capped = planConstantGain({ measuredI: -30, measuredTP: -20, targetI: -14, targetTP: -1, maxGainDb: 6 });
  assert.equal(capped.requestedGainDb, 16);
  assert.equal(capped.gainDb, 6);
  assert.equal(capped.gainCapped, true);
  assert.equal(capped.predictedI, -24);
  assert.equal(capped.shortfallDb, 10);
  assert.ok(codes(capped.warnings).includes('GAIN_CAPPED'));

  const uncapped = planConstantGain({ measuredI: -30, measuredTP: -20, targetI: -14, targetTP: -1, maxGainDb: null });
  assert.equal(uncapped.gainDb, 16);
  assert.equal(uncapped.gainCapped, false);
  assert.equal(uncapped.maxGainDb, null);
});

test('gain: turning down is never capped by maxGainDb', () => {
  const plan = planConstantGain({ measuredI: -8, measuredTP: -0.5, targetI: -14, targetTP: -1, maxGainDb: 2 });
  assert.equal(plan.gainDb, -6);
  assert.equal(plan.gainCapped, false);
  assert.equal(plan.predictedI, -14);
  assert.equal(plan.predictedTP, -6.5);
  assert.equal(plan.overflow, false);
});

test('gain: defaults, target TP clamp, negative max gain clamp', () => {
  const plan = planConstantGain({ measuredI: -17, measuredTP: -6 });
  assert.equal(plan.targetI, EDIT_TIMING_DEFAULTS.targetI);
  assert.equal(plan.targetTP, EDIT_TIMING_DEFAULTS.targetTP);
  assert.equal(plan.gainDb, 3);

  const clamped = planConstantGain({ measuredI: -17, measuredTP: -6, targetI: -14, targetTP: 0.5, maxGainDb: -3 });
  assert.equal(clamped.targetTP, 0);
  assert.equal(clamped.limiterCeilingDb, 0);
  assert.equal(clamped.maxGainDb, 0);
  assert.equal(clamped.gainDb, 0);
  assert.ok(codes(clamped.warnings).includes('TARGET_TP_CLAMPED'));
  assert.ok(codes(clamped.warnings).includes('MAX_GAIN_CLAMPED'));
});

test('gain: missing or silent measurement plans zero gain and says so', () => {
  for (const bad of [{}, { measuredI: -Infinity, measuredTP: -3 }, { measuredI: -20 }, { measuredI: 'x', measuredTP: -3 }, null]) {
    const plan = planConstantGain(bad);
    assert.equal(plan.ok, false);
    assert.equal(plan.gainDb, 0);
    assert.equal(plan.approved, false);
    assert.ok(codes(plan.warnings).includes('INVALID_MEASUREMENT'));
  }
});

test('gain: clipped estimate never exceeds clip duration', () => {
  const plan = planConstantGain({
    measuredI: -20, measuredTP: -4, targetI: -14, targetTP: -1, maxGainDb: 12,
    peakExcessSec: 90, durationSec: 30,
  });
  assert.equal(plan.clippedSecEstimate, 30);
});

/* ---------------- planJlCuts ---------------- */

test('jl: J cut starts incoming audio early, L cut delays it, video never moves', () => {
  // The L handle lives on the outgoing clip (c2), the J handle on c2 as incoming.
  const plan = planJlCuts([
    { id: 'c1', durationSec: 4 },
    { id: 'c2', durationSec: 4, cutType: 'J', jCutSec: 0.4, handleInSec: 1, handleOutSec: 1 },
    { id: 'c3', durationSec: 4, cutType: 'L', lCutSec: 0.5 },
  ]);
  assert.equal(plan.evidenceOnly, true);
  assert.equal(plan.approved, false);
  assert.equal(plan.cuts.length, 2);
  const [j, l] = plan.cuts;
  assert.equal(j.type, 'J');
  assert.equal(j.audioStartOffsetSec, -0.4);
  assert.equal(j.videoStartOffsetSec, 0);
  assert.equal(j.videoCutSec, 4);
  assert.equal(j.audioStartSec, 3.6);
  assert.equal(j.crossfadeSec, 0.003);
  assert.equal(j.crossfadeMs, 3);
  assert.equal(j.clamped, false);
  assert.equal(l.type, 'L');
  assert.equal(l.audioStartOffsetSec, 0.5);
  assert.equal(l.videoStartOffsetSec, 0);
  assert.equal(l.audioStartSec, 8.5);
  assert.equal(plan.clips[0].audioStartOffsetSec, 0);
  assert.equal(plan.clips[1].audioStartOffsetSec, -0.4);
  assert.equal(plan.clips[2].cutTypeIn, 'L');
  assert.equal(plan.crossfadeSec, 0.003);
});

test('jl: hard cut default has zero offset but still gets the 3ms crossfade', () => {
  const plan = planJlCuts([{ id: 'a', durationSec: 2 }, { id: 'b', durationSec: 2 }]);
  assert.equal(plan.cuts[0].type, 'hard');
  assert.equal(plan.cuts[0].audioStartOffsetSec, 0);
  assert.equal(plan.cuts[0].crossfadeSec, 0.003);
  assert.deepEqual(plan.cuts[0].warnings, []);
});

test('jl: offset clamped by neighbour duration, source handle, and max offset', () => {
  const byNeighbour = planJlCuts([
    { id: 'a', durationSec: 0.5 },
    { id: 'b', durationSec: 4, cutType: 'J', jCutSec: 1.2, handleInSec: 5 },
  ]);
  assert.equal(byNeighbour.cuts[0].appliedOffsetSec, 0.38); // 0.5 - 0.12 remainder
  assert.equal(byNeighbour.cuts[0].clamped, true);
  const w1 = byNeighbour.cuts[0].warnings.find((w) => w.code === 'OFFSET_CLAMPED');
  assert.ok(w1.reasons.includes('neighbourDuration'));
  assert.ok(byNeighbour.cuts[0].audioStartSec >= 0);

  const byHandle = planJlCuts([
    { id: 'a', durationSec: 4, handleOutSec: 0.2 },
    { id: 'b', durationSec: 4, cutType: 'L', lCutSec: 0.9 },
  ]);
  assert.equal(byHandle.cuts[0].appliedOffsetSec, 0.2);
  assert.ok(byHandle.cuts[0].warnings.find((w) => w.code === 'OFFSET_CLAMPED').reasons.includes('sourceHandle'));

  const byMax = planJlCuts([
    { id: 'a', durationSec: 9 },
    { id: 'b', durationSec: 9, cutType: 'J', jCutSec: 4, handleInSec: 9 },
  ], { maxOffsetSec: 1.5 });
  assert.equal(byMax.cuts[0].appliedOffsetSec, 1.5);
  assert.ok(byMax.cuts[0].warnings.find((w) => w.code === 'OFFSET_CLAMPED').reasons.includes('maxOffsetSec'));
});

test('jl: missing handle evidence is warned but timeline clamp still applies', () => {
  const plan = planJlCuts([
    { id: 'a', durationSec: 4 },
    { id: 'b', durationSec: 4, cutType: 'j-cut', jCutSec: 0.3 },
  ]);
  assert.equal(plan.cuts[0].type, 'J');
  assert.equal(plan.cuts[0].appliedOffsetSec, 0.3);
  assert.ok(codes(plan.cuts[0].warnings).includes('HANDLE_EVIDENCE_MISSING'));
  assert.ok(codes(plan.warnings).includes('HANDLE_EVIDENCE_MISSING'));
});

test('jl: signed offset with wrong sign is corrected and warned', () => {
  const plan = planJlCuts([
    { id: 'a', durationSec: 4 },
    { id: 'b', durationSec: 4, cutType: 'J', audioStartOffsetSec: 0.35, handleInSec: 1 },
  ]);
  assert.equal(plan.cuts[0].audioStartOffsetSec, -0.35);
  assert.ok(codes(plan.cuts[0].warnings).includes('OFFSET_SIGN_MISMATCH'));
});

test('jl: J at start, L at end, unknown type, and video offset requests are neutralised', () => {
  const plan = planJlCuts([
    { id: 'a', durationSec: 3, cutType: 'J', jCutSec: 0.4 },
    { id: 'b', durationSec: 3, cutType: 'wipe', videoStartOffsetSec: 0.2 },
    { id: 'c', durationSec: 3, transitionOut: 'L', lCutSec: 0.4 },
  ]);
  assert.equal(plan.clips[0].audioStartOffsetSec, 0);
  assert.ok(codes(plan.clips[0].warnings).includes('J_CUT_AT_START'));
  assert.equal(plan.cuts[0].type, 'hard');
  assert.ok(codes(plan.cuts[0].warnings).includes('UNKNOWN_CUT_TYPE'));
  assert.ok(codes(plan.cuts[0].warnings).includes('VIDEO_OFFSET_IGNORED'));
  assert.equal(plan.cuts[0].videoStartOffsetSec, 0);
  assert.ok(codes(plan.clips[2].warnings).includes('L_CUT_AT_END'));
  assert.ok(codes(plan.warnings).includes('L_CUT_AT_END'));
});

test('jl: transition declared on the outgoing clip is honoured', () => {
  const plan = planJlCuts([
    { id: 'a', durationSec: 4, transitionOut: 'L', handleOutSec: 1 },
    { id: 'b', durationSec: 4, lCutSec: 0.45 },
  ]);
  assert.equal(plan.cuts[0].type, 'L');
  assert.equal(plan.cuts[0].audioStartOffsetSec, 0.45);
});

test('jl: invalid durations zero the offset and warn; tiny clips clamp the crossfade', () => {
  const plan = planJlCuts([
    { id: 'a', durationSec: 4 },
    { id: 'b', cutType: 'J', jCutSec: 0.4, handleInSec: 1 },
    { id: 'c', durationSec: 0.002 },
  ]);
  assert.equal(plan.cuts[0].appliedOffsetSec, 0);
  assert.ok(codes(plan.cuts[0].warnings).includes('INVALID_DURATION'));
  assert.equal(plan.clips[1].durationSec, null);

  const tiny = planJlCuts([{ id: 'a', durationSec: 0.002 }, { id: 'b', durationSec: 2 }]);
  assert.equal(tiny.cuts[0].crossfadeSec, 0.002);
  assert.ok(codes(tiny.cuts[0].warnings).includes('CROSSFADE_CLAMPED'));
});

test('jl: empty input, single clip, explicit startSec, and frozen input', () => {
  for (const bad of [[], null, {}]) {
    const plan = planJlCuts(bad);
    assert.deepEqual(plan.cuts, []);
    assert.equal(plan.approved, false);
    assert.ok(codes(plan.warnings).includes('EMPTY_INPUT'));
  }
  const single = planJlCuts([{ id: 'only', durationSec: 5 }]);
  assert.equal(single.cuts.length, 0);
  assert.equal(single.clips[0].audioStartSec, 0);

  const frozen = Object.freeze([
    Object.freeze({ id: 'a', durationSec: 2, startSec: 10 }),
    Object.freeze({ id: 'b', durationSec: 2, cutType: 'J', jCutSec: 0.25, handleInSec: 1 }),
  ]);
  const plan = planJlCuts(frozen);
  assert.equal(plan.cuts[0].videoCutSec, 12);
  assert.equal(plan.cuts[0].audioStartSec, 11.75);
});
