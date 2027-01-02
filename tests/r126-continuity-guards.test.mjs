/**
 * ReelNode R126 — continuity guards tests.
 * Covers classifyUnexpectedCuts, suggestTailReanchor, normalizeCutKeyframes,
 * and buildSingleTakeGuard.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CONTINUITY_GUARDS_DEFAULTS,
  SINGLE_TAKE_EXCLUDED_MODES,
  classifyUnexpectedCuts,
  suggestTailReanchor,
  normalizeCutKeyframes,
  buildSingleTakeGuard,
} from '../src/core/continuityGuards.js';

function assertWarningContract(warning) {
  assert.equal(warning.severity, 'warning');
  assert.equal(warning.evidenceOnly, true);
  assert.equal(warning.approved, false);
  assert.equal(warning.autoApproved, false);
  assert.equal(typeof warning.code, 'string');
  assert.equal(typeof warning.message, 'string');
}

/* ------------------------------------------------------------------ */
/* classifyUnexpectedCuts                                              */
/* ------------------------------------------------------------------ */

test('r126.1 classifyUnexpectedCuts: default tolerance 0.35 excludes planned cuts and keeps unexpected cuts', () => {
  assert.equal(CONTINUITY_GUARDS_DEFAULTS.expectedCutToleranceSec, 0.35);

  const detected = [5.1, 2.35, 1.0, 7.36];
  const expected = [2.0, 7.0];
  const detectedCopy = [...detected];
  const expectedCopy = [...expected];

  const res = classifyUnexpectedCuts({
    detectedCutsSec: detected,
    expectedCutsSec: expected,
  });

  // Inputs untouched and output frozen.
  assert.deepEqual(detected, detectedCopy);
  assert.deepEqual(expected, expectedCopy);
  assert.equal(Object.isFrozen(res), true);
  assert.equal(Object.isFrozen(res.warnings), true);

  assert.equal(res.toleranceSec, 0.35);
  assert.equal(res.evidenceOnly, true);
  assert.equal(res.approved, false);
  assert.equal(res.autoApproved, false);

  // 2.35 is exactly +0.35s from 2.0 (excluded despite float precision); 7.36 is +0.36s (unexpected).
  assert.deepEqual(res.matched, [
    { detectedSec: 2.35, expectedSec: 2, deltaSec: 0.35 },
  ]);
  assert.deepEqual(res.unexpected, [1, 5.1, 7.36]);
  assert.equal(res.warnings.length, 3);
  for (const w of res.warnings) {
    assertWarningContract(w);
    assert.equal(w.code, 'UNEXPECTED_CUT');
  }
  assert.equal(res.warnings[2].cutSec, 7.36);
  assert.equal(res.warnings[2].nearestExpectedSec, 7);
  assert.equal(res.warnings[2].nearestDeltaSec, 0.36);
});

test('r126.2 classifyUnexpectedCuts: custom tolerance (including 0) and 1-to-1 matching', () => {
  const exactOnly = classifyUnexpectedCuts({
    detectedCutsSec: [2, 2.01, 4],
    expectedCutsSec: [2, 4],
    toleranceSec: 0,
  });
  assert.equal(exactOnly.toleranceSec, 0);
  assert.deepEqual(exactOnly.matched, [
    { detectedSec: 2, expectedSec: 2, deltaSec: 0 },
    { detectedSec: 4, expectedSec: 4, deltaSec: 0 },
  ]);
  assert.deepEqual(exactOnly.unexpected, [2.01]);
  assert.equal(exactOnly.warnings.length, 1);
  assertWarningContract(exactOnly.warnings[0]);

  // Two detections near one planned cut: only the closest consumes the planned cut.
  const doubleCut = classifyUnexpectedCuts({
    detectedCutsSec: [1.85, 2.05],
    expectedCutsSec: [2.0],
    toleranceSec: 0.35,
  });
  assert.deepEqual(doubleCut.matched, [
    { detectedSec: 2.05, expectedSec: 2, deltaSec: 0.05 },
  ]);
  assert.deepEqual(doubleCut.unexpected, [1.85]);
  assert.equal(doubleCut.warnings.length, 1);
  assertWarningContract(doubleCut.warnings[0]);
});

test('r126.3 classifyUnexpectedCuts: empty and invalid inputs produce warnings with contract and never throw', () => {
  const empty = classifyUnexpectedCuts();
  assert.deepEqual(empty.unexpected, []);
  assert.deepEqual(empty.matched, []);
  assert.deepEqual(empty.warnings, []);
  assert.equal(empty.toleranceSec, 0.35);

  const noExpected = classifyUnexpectedCuts({
    detectedCutsSec: [3.2],
    expectedCutsSec: [],
  });
  assert.deepEqual(noExpected.unexpected, [3.2]);
  assert.equal(noExpected.warnings.length, 1);
  assertWarningContract(noExpected.warnings[0]);
  assert.equal(noExpected.warnings[0].nearestExpectedSec, null);
  assert.equal(noExpected.warnings[0].nearestDeltaSec, null);

  const malformed = classifyUnexpectedCuts({
    detectedCutsSec: [NaN, -1, 'bad', true, 2.0],
    expectedCutsSec: [Infinity, 'nope', 2.0],
    toleranceSec: -0.5,
  });
  assert.equal(malformed.toleranceSec, 0.35);
  assert.deepEqual(malformed.matched, [
    { detectedSec: 2, expectedSec: 2, deltaSec: 0 },
  ]);
  assert.deepEqual(malformed.unexpected, []);
  assert.ok(malformed.warnings.length >= 6);
  for (const w of malformed.warnings) {
    assertWarningContract(w);
  }
});

/* ------------------------------------------------------------------ */
/* suggestTailReanchor                                                 */
/* ------------------------------------------------------------------ */

test('r126.4 suggestTailReanchor: healthy relay does not suggest but keeps confirmation required', () => {
  const res = suggestTailReanchor({
    relayDepth: 2,
    tailSharpness: 7,
    keyframeSharpness: 20, // 0.35 * 20 = 7 -> boundary passes
    prevCharacters: ['林晚', '周沉'],
    nextCharacters: ['周沉'],
    sceneChanged: false,
  });

  assert.equal(Object.isFrozen(res), true);
  assert.equal(res.suggest, false);
  assert.deepEqual(res.reasons, []);
  assert.equal(res.requiresHumanConfirmation, true);
  assert.equal(res.autoApply, false);
  assert.equal(res.evidenceOnly, true);
  assert.equal(res.approved, false);
  assert.equal(res.autoApproved, false);
  assert.equal(res.action, 'keep_tail_relay');
  assert.deepEqual(res.metrics.sharedCharacters, ['周沉']);
  assert.equal(res.metrics.keyframeRatio, 0.35);
});

test('r126.5 suggestTailReanchor: each individual trigger sets suggest=true', () => {
  const byDepth = suggestTailReanchor({ relayDepth: 3 });
  assert.equal(byDepth.suggest, true);
  assert.deepEqual(byDepth.reasons, ['RELAY_DEPTH_LIMIT']);
  assert.equal(byDepth.requiresHumanConfirmation, true);
  assert.equal(byDepth.autoApply, false);

  const byLowSharpness = suggestTailReanchor({ tailSharpness: 3.99 });
  assert.equal(byLowSharpness.suggest, true);
  assert.deepEqual(byLowSharpness.reasons, ['TAIL_SHARPNESS_LOW']);

  const atSharpnessBoundary = suggestTailReanchor({ tailSharpness: 4 });
  assert.equal(atSharpnessBoundary.suggest, false);

  const byRatio = suggestTailReanchor({ tailSharpness: 6.99, keyframeSharpness: 20 });
  assert.equal(byRatio.suggest, true);
  assert.deepEqual(byRatio.reasons, ['TAIL_SHARPNESS_DROP']);

  const byNoOverlap = suggestTailReanchor({
    prevCharacters: ['林晚'],
    nextCharacters: ['周沉'],
  });
  assert.equal(byNoOverlap.suggest, true);
  assert.deepEqual(byNoOverlap.reasons, ['NO_CHARACTER_OVERLAP']);

  const caseInsensitiveOverlap = suggestTailReanchor({
    prevCharacters: [' Alice '],
    nextCharacters: ['alice'],
  });
  assert.equal(caseInsensitiveOverlap.suggest, false);

  const bySceneChange = suggestTailReanchor({ sceneChanged: true });
  assert.equal(bySceneChange.suggest, true);
  assert.deepEqual(bySceneChange.reasons, ['SCENE_CHANGED']);
});

test('r126.6 suggestTailReanchor: multiple triggers combined and safe defaults for empty inputs', () => {
  const all = suggestTailReanchor({
    relayDepth: 4,
    tailSharpness: 2.5,
    keyframeSharpness: 10,
    prevCharacters: ['A'],
    nextCharacters: ['B'],
    sceneChanged: true,
  });
  assert.equal(all.suggest, true);
  assert.deepEqual(all.reasons, [
    'RELAY_DEPTH_LIMIT',
    'TAIL_SHARPNESS_LOW',
    'TAIL_SHARPNESS_DROP',
    'NO_CHARACTER_OVERLAP',
    'SCENE_CHANGED',
  ]);
  assert.equal(all.details.length, 5);
  assert.equal(all.requiresHumanConfirmation, true);
  assert.equal(all.autoApply, false);

  const empty = suggestTailReanchor();
  assert.equal(empty.suggest, false);
  assert.deepEqual(empty.reasons, []);
  assert.equal(empty.requiresHumanConfirmation, true);
  assert.equal(empty.autoApply, false);

  const zeroKeyframe = suggestTailReanchor({ tailSharpness: 5, keyframeSharpness: 0 });
  assert.equal(zeroKeyframe.suggest, false);
  assert.equal(zeroKeyframe.metrics.keyframeRatio, null);

  const stringSceneFalse = suggestTailReanchor({ sceneChanged: 'false' });
  assert.equal(stringSceneFalse.suggest, false);
});

/* ------------------------------------------------------------------ */
/* normalizeCutKeyframes                                               */
/* ------------------------------------------------------------------ */

test('r126.7 normalizeCutKeyframes: optional field handles null/undefined cleanly', () => {
  for (const input of [undefined, null, []]) {
    const res = normalizeCutKeyframes(input);
    assert.deepEqual(res.keyframes, []);
    assert.deepEqual(res.warnings, []);
    assert.equal(res.planningOnly, true);
    assert.equal(res.entersReferenceOrder, false);
    assert.equal(res.entersFirstFrame, false);
    assert.equal(res.optional, true);
    assert.equal(Object.isFrozen(res), true);
  }
});

test('r126.8 normalizeCutKeyframes: normalizes, sorts, and forces planning-only isolation', () => {
  const raw = [
    {
      cutId: 'c2',
      timeSec: 5.25,
      shotId: 'S2',
      title: '切点二',
      imagePath: 'frames/c2.png',
      planningOnly: false,
      entersReferenceOrder: true,
      entersFirstFrame: true,
    },
    {
      id: 'c1',
      atSec: 1.5,
      label: '切点一',
      assetId: 'asset_01',
      description: '开场动作',
    },
  ];

  const res = normalizeCutKeyframes(raw);
  assert.equal(res.planningOnly, true);
  assert.equal(res.entersReferenceOrder, false);
  assert.equal(res.entersFirstFrame, false);
  assert.equal(res.keyframes.length, 2);

  assert.equal(res.keyframes[0].id, 'c1');
  assert.equal(res.keyframes[0].atSec, 1.5);
  assert.equal(res.keyframes[0].label, '切点一');
  assert.equal(res.keyframes[0].assetId, 'asset_01');
  assert.equal(res.keyframes[0].note, '开场动作');
  assert.equal(res.keyframes[0].planningOnly, true);
  assert.equal(res.keyframes[0].entersReferenceOrder, false);
  assert.equal(res.keyframes[0].entersFirstFrame, false);

  assert.equal(res.keyframes[1].id, 'c2');
  assert.equal(res.keyframes[1].atSec, 5.25);
  assert.equal(res.keyframes[1].shotId, 'S2');
  assert.equal(res.keyframes[1].label, '切点二');
  assert.equal(res.keyframes[1].framePath, 'frames/c2.png');
  assert.equal(res.keyframes[1].planningOnly, true);
  assert.equal(res.keyframes[1].entersReferenceOrder, false);
  assert.equal(res.keyframes[1].entersFirstFrame, false);

  assert.equal(res.warnings.length, 1);
  assertWarningContract(res.warnings[0]);
  assert.equal(res.warnings[0].code, 'PLANNING_ONLY_ENFORCED');
  assert.equal(Object.isFrozen(res.keyframes[0]), true);
});

test('r126.9 normalizeCutKeyframes: invalid items and invalid top-level input warn without throwing', () => {
  const mixed = normalizeCutKeyframes([
    null,
    'bad',
    [1, 2],
    {},
    { atSec: -0.5 },
    { atSec: NaN },
    { atSec: true },
    { atSec: 3.1, label: 'ok' },
  ]);
  assert.equal(mixed.keyframes.length, 1);
  assert.equal(mixed.keyframes[0].atSec, 3.1);
  assert.equal(mixed.warnings.length, 7);
  for (const w of mixed.warnings) {
    assertWarningContract(w);
  }

  for (const bad of ['str', 42, { atSec: 1 }]) {
    const res = normalizeCutKeyframes(bad);
    assert.deepEqual(res.keyframes, []);
    assert.equal(res.planningOnly, true);
    assert.equal(res.entersReferenceOrder, false);
    assert.equal(res.entersFirstFrame, false);
    assert.equal(res.warnings.length, 1);
    assertWarningContract(res.warnings[0]);
    assert.equal(res.warnings[0].code, 'INVALID_CUT_KEYFRAMES_INPUT');
  }
});

/* ------------------------------------------------------------------ */
/* buildSingleTakeGuard                                                */
/* ------------------------------------------------------------------ */

test('r126.10 buildSingleTakeGuard: returns whitelist + no-bystander + no-internal-cut text only when active', () => {
  assert.deepEqual([...SINGLE_TAKE_EXCLUDED_MODES], ['sheet', 'sketch', 'storyboard']);

  const chars = ['林晚', ' 周沉 ', '林晚', { name: '陈伯' }, ''];
  const charsCopy = [...chars];
  const text = buildSingleTakeGuard({
    allowInternalCut: false,
    mode: 'video',
    characters: chars,
  });
  assert.deepEqual(chars, charsCopy);
  assert.ok(text.length > 0);
  assert.match(text, /白名单/);
  assert.match(text, /林晚、周沉、陈伯/);
  assert.match(text, /路人/);
  assert.match(text, /镜内切/);
  assert.equal((text.match(/林晚/g) || []).length, 1, 'dedupes character names');

  const noMode = buildSingleTakeGuard({
    allowInternalCut: false,
    characters: ['林晚'],
  });
  assert.ok(noMode.includes('林晚'));

  const noChars = buildSingleTakeGuard({
    allowInternalCut: false,
    mode: 'clip',
    characters: [],
  });
  assert.match(noChars, /白名单/);
  assert.match(noChars, /无/);
  assert.match(noChars, /路人/);
  assert.match(noChars, /镜内切/);
});

test('r126.11 buildSingleTakeGuard: returns empty string for excluded modes or non-false allowInternalCut', () => {
  for (const mode of ['sheet', 'sketch', 'storyboard', 'SHEET', ' Sketch ', 'StoryBoard']) {
    assert.equal(
      buildSingleTakeGuard({ allowInternalCut: false, mode, characters: ['林晚'] }),
      '',
      `excluded mode=${mode}`,
    );
  }

  for (const flag of [true, undefined, null, 0, '', 'false']) {
    assert.equal(
      buildSingleTakeGuard({ allowInternalCut: flag, mode: 'video', characters: ['林晚'] }),
      '',
      `allowInternalCut=${String(flag)}`,
    );
  }

  assert.equal(buildSingleTakeGuard(), '');
});
