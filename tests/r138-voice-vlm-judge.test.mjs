import test from 'node:test';
import assert from 'node:assert/strict';

import {
  REFERENCE_AUDIO_TRUTH_SCHEMA,
  REFERENCE_AUDIO_TRUTH_VERDICTS,
  REFERENCE_AUDIO_TRUTH_CODES,
  MIN_REFERENCE_SAMPLE_RATE,
  isLegalVoiceId,
  validateReferenceAudioTruth,
  auditReferenceAudioTruth,
} from '../src/core/referenceAudioTruth.js';
import {
  VLM_JUDGE_EVIDENCE_SCHEMA,
  VLM_JUDGE_VERDICTS,
  VLM_JUDGE_DROP_CODES,
  evaluateVlmJudgeEvidence,
  validateVlmJudgeEvidence,
} from '../src/core/vlmJudgeEvidence.js';

const SHA_A = 'a'.repeat(64);
const SHA_B = '0123456789abcdef'.repeat(4);

function assertEvidenceOnly(result, verdicts) {
  assert.equal(result.evidenceOnly, true);
  assert.equal(result.approved, false);
  assert.equal(result.autoApproved, false);
  assert.equal(result.passed, false);
  assert.equal(result.requiresHumanReview, true);
  assert.equal(result.decision, null);
  assert.ok(verdicts.includes(result.verdict), result.verdict);
}

const goodRef = (over = {}) => ({
  characterId: 'hero',
  url: 'https://cdn.example/hero.wav',
  sha256: SHA_A,
  durationSec: 6.5,
  sampleRate: 24000,
  channels: 1,
  verified: true,
  ...over,
});
const cast = [
  { id: 'hero', name: '主角', hasDialogue: true },
  { id: 'extra', name: '路人', hasDialogue: false },
];

/* ---------------- reference audio truth ---------------- */

test('exports frozen contracts', () => {
  assert.equal(REFERENCE_AUDIO_TRUTH_SCHEMA, 'reference-audio-truth/v1');
  assert.deepEqual(REFERENCE_AUDIO_TRUTH_VERDICTS, ['indeterminate', 'needs_human_review']);
  assert.equal(Object.isFrozen(REFERENCE_AUDIO_TRUTH_VERDICTS), true);
  assert.equal(Object.isFrozen(REFERENCE_AUDIO_TRUTH_CODES), true);
  assert.equal(MIN_REFERENCE_SAMPLE_RATE, 8000);
  assert.equal(auditReferenceAudioTruth, validateReferenceAudioTruth);
  assert.equal(isLegalVoiceId('voice_hero-01'), true);
  assert.equal(isLegalVoiceId('has space'), false);
  assert.equal(isLegalVoiceId('ab'), false);
  assert.equal(isLegalVoiceId(42), false);
});

test('production: verified ref backs dialogue character, silent needs none', () => {
  const result = validateReferenceAudioTruth({
    characters: cast, refs: [goodRef()], production: true,
  });
  assertEvidenceOnly(result, REFERENCE_AUDIO_TRUTH_VERDICTS);
  assert.equal(result.ok, true);
  assert.equal(result.verdict, 'needs_human_review');
  assert.deepEqual(result.errors, []);
  assert.equal(result.characters[0].status, 'satisfied');
  assert.equal(result.characters[0].route, 'reference_audio');
  assert.equal(result.characters[1].status, 'not_required');
  assert.deepEqual(result.counts, {
    characters: 2, dialogueCharacters: 1, satisfied: 1, unbacked: 0, refs: 1,
  });
});

test('production: legal voiceId (ref or character) is an alternative route', () => {
  const viaRef = validateReferenceAudioTruth({
    characters: cast,
    refs: [{ characterId: 'hero', voiceId: 'tts-voice-hero-01' }],
    mode: 'production',
  });
  assert.equal(viaRef.ok, true);
  assert.equal(viaRef.characters[0].route, 'voice_id');

  const viaCharacter = validateReferenceAudioTruth({
    characters: [{ id: 'hero', lines: ['走。'], voiceId: 'tts-voice-hero-01' }],
    refs: [],
    production: true,
  });
  assert.equal(viaCharacter.ok, true);
  assert.equal(viaCharacter.characters[0].route, 'voice_id');
});

test('production: unbacked dialogue character is an error, draft only warns', () => {
  const prod = validateReferenceAudioTruth({ characters: cast, refs: [], production: true });
  assertEvidenceOnly(prod, REFERENCE_AUDIO_TRUTH_VERDICTS);
  assert.equal(prod.ok, false);
  assert.equal(prod.verdict, 'indeterminate');
  assert.ok(prod.errors.some((e) => e.code === 'DIALOGUE_CHARACTER_UNBACKED'));
  assert.ok(prod.missing.includes('characters.hero.referenceAudio'));

  const draft = validateReferenceAudioTruth({ characters: cast, refs: [] });
  assert.equal(draft.ok, true);
  assert.ok(draft.warnings.some((w) => w.code === 'DIALOGUE_CHARACTER_UNBACKED'));
});

test('each missing leg of verified+sha+duration+sampleRate fails production', () => {
  const variants = [
    { verified: false },
    { sha256: undefined },
    { sha256: 'abc123' },
    { durationSec: 0 },
    { durationSec: undefined },
    { sampleRate: 4000 },
    { sampleRate: undefined },
    { url: '' },
  ];
  for (const over of variants) {
    const result = validateReferenceAudioTruth({
      characters: cast, refs: [goodRef(over)], production: true,
    });
    assert.equal(result.ok, false, JSON.stringify(over));
    assert.equal(result.verdict, 'indeterminate', JSON.stringify(over));
    assert.equal(result.characters[0].status, 'unbacked', JSON.stringify(over));
  }
  // Boundary: exactly 8000 Hz passes.
  const edge = validateReferenceAudioTruth({
    characters: cast, refs: [goodRef({ sampleRate: 8000 })], production: true,
  });
  assert.equal(edge.ok, true);
});

test('verified=true without full evidence is a false claim, error in any mode', () => {
  const result = validateReferenceAudioTruth({
    characters: cast,
    refs: [goodRef({ sha256: undefined, durationSec: undefined })],
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(
    (e) => e.code === REFERENCE_AUDIO_TRUTH_CODES.VERIFIED_WITHOUT_EVIDENCE,
  ));
});

test('same url with different hashes is a hard error; same hash is fine', () => {
  const conflict = validateReferenceAudioTruth({
    characters: cast,
    refs: [goodRef(), goodRef({ sha256: SHA_B })],
    production: true,
  });
  assert.equal(conflict.ok, false);
  const issue = conflict.errors.find((e) => e.code === 'CONFLICTING_AUDIO_HASH');
  assert.ok(issue);
  assert.deepEqual(issue.indexes, [0, 1]);
  assert.deepEqual([...issue.hashes].sort(), [SHA_A, SHA_B].sort());

  const same = validateReferenceAudioTruth({
    characters: cast, refs: [goodRef(), goodRef()], production: true,
  });
  assert.equal(same.ok, true);
});

test('malformed measurements and voiceIds are errors, not silent passes', () => {
  const result = validateReferenceAudioTruth({
    characters: [{ id: 'hero', hasDialogue: true, voiceId: 'bad voice!' }],
    refs: [goodRef({ channels: 0, durationSec: -1, sampleRate: 'loud' })],
    production: true,
  });
  const codes = result.errors.map((e) => e.code);
  assert.ok(codes.includes('VOICE_ID_INVALID'));
  assert.ok(codes.includes('REFERENCE_AUDIO_CHANNELS_INVALID'));
  assert.ok(codes.includes('REFERENCE_AUDIO_DURATION_INVALID'));
  assert.ok(codes.includes('REFERENCE_AUDIO_SAMPLE_RATE_INVALID'));
});

test('dialogue detection from lines/dialogueCount; unknown status blocks production', () => {
  const unknown = validateReferenceAudioTruth({
    characters: [{ id: 'mystery' }], refs: [], production: true,
  });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.characters[0].hasDialogue, null);
  assert.ok(unknown.missing.includes('characters.mystery.hasDialogue'));

  const silent = validateReferenceAudioTruth({
    characters: [{ id: 'a', dialogueCount: 0 }, { id: 'b', lines: [] }],
    refs: [],
    production: true,
  });
  assert.equal(silent.ok, true);
  assert.equal(silent.counts.dialogueCharacters, 0);
});

test('forged approval ignored; garbage never throws; input not mutated', () => {
  const input = {
    characters: cast, refs: [], production: true,
    approved: true, passed: true, autoApproved: true,
  };
  const snapshot = JSON.stringify(input);
  const result = validateReferenceAudioTruth(input);
  assertEvidenceOnly(result, REFERENCE_AUDIO_TRUTH_VERDICTS);
  assert.equal(result.ok, false);
  assert.equal(JSON.stringify(input), snapshot);
  assert.equal(Object.isFrozen(result), true);

  for (const garbage of [null, undefined, 42, 'x', {}, { characters: 'no' }, { characters: [null] }]) {
    const r = validateReferenceAudioTruth(garbage);
    assertEvidenceOnly(r, REFERENCE_AUDIO_TRUTH_VERDICTS);
    assert.equal(r.verdict, 'indeterminate');
  }
  // Positional form.
  assert.equal(validateReferenceAudioTruth(cast, [goodRef()], { production: true }).ok, true);
});

/* ---------------- VLM judge evidence ---------------- */

const diagnostics = { ok: true, durationSec: 8, metrics: { sampleCount: 24 } };
const judge = (over = {}) => ({
  model: 'vlm-judge-1',
  verdict: 'fail',
  findings: [{
    code: 'IDENTITY_DRIFT', severity: 'major',
    quote: '第3秒人物面孔变成另一人', atSec: 3.2,
  }],
  images: [{ url: 'https://cdn.example/grid.jpg', sha256: SHA_A }],
  ...over,
});

test('vlm exports frozen contracts', () => {
  assert.equal(VLM_JUDGE_EVIDENCE_SCHEMA, 'vlm-judge-evidence/v1');
  assert.deepEqual(VLM_JUDGE_VERDICTS, ['indeterminate', 'needs_human_review']);
  assert.equal(Object.isFrozen(VLM_JUDGE_VERDICTS), true);
  assert.equal(validateVlmJudgeEvidence, evaluateVlmJudgeEvidence);
});

test('supported severe finding -> needs_human_review, never a pass/fail verdict', () => {
  const result = evaluateVlmJudgeEvidence({ judgeResult: judge(), diagnostics });
  assertEvidenceOnly(result, VLM_JUDGE_VERDICTS);
  assert.equal(result.ok, true);
  assert.equal(result.verdict, 'needs_human_review');
  assert.equal(result.claimedVerdict, 'claimed_fail');
  assert.equal(result.hasSevereFindings, true);
  assert.equal(result.findings[0].isSevere, true);
  assert.equal(result.findings[0].atSec, 3.2);
  assert.ok(result.warnings.some((w) => w.code === 'SEVERE_FINDING_PRESENT'));
});

test('finding without quote or without atSec is dropped -> indeterminate', () => {
  for (const finding of [
    { code: 'X', severity: 'minor', atSec: 1 },
    { code: 'X', severity: 'minor', quote: '画面冻结' },
    { code: 'X', severity: 'minor', quote: ' ', atSec: 'soon' },
    { severity: 'minor', quote: '画面冻结', atSec: 1 },
    { code: 'X', severity: 'minor', quote: '画面冻结', atSec: 99 },
  ]) {
    const result = evaluateVlmJudgeEvidence({
      judgeResult: judge({ findings: [finding] }), diagnostics,
    });
    assertEvidenceOnly(result, VLM_JUDGE_VERDICTS);
    assert.equal(result.verdict, 'indeterminate', JSON.stringify(finding));
    assert.equal(result.dropped.length, 1);
    assert.equal(result.findings.length, 0);
  }
  const noQuote = evaluateVlmJudgeEvidence({
    judgeResult: judge({ findings: [{ code: 'X', atSec: 1 }] }), diagnostics,
  });
  assert.deepEqual(noQuote.dropped[0].reasons, [VLM_JUDGE_DROP_CODES.QUOTE_MISSING]);
  // evidence string / nested evidence also counts as the quote.
  const viaEvidence = evaluateVlmJudgeEvidence({
    judgeResult: judge({
      findings: [{ code: 'X', severity: 'low', evidence: { quote: '字幕错位' }, timestampSec: 2 }],
    }),
    diagnostics,
  });
  assert.equal(viaEvidence.verdict, 'needs_human_review');
});

test('bare claimed pass with no evidence anchor downgrades to indeterminate', () => {
  const bare = evaluateVlmJudgeEvidence({
    judgeResult: judge({ verdict: 'passed', findings: [] }), diagnostics,
  });
  assert.equal(bare.verdict, 'indeterminate');
  assert.ok(bare.errors.some((e) => e.code === 'CONCLUSION_WITHOUT_EVIDENCE'));

  const anchored = evaluateVlmJudgeEvidence({
    judgeResult: judge({
      verdict: 'passed', findings: [], quote: '全程人物服装一致', atSec: 4,
    }),
    diagnostics,
  });
  assertEvidenceOnly(anchored, VLM_JUDGE_VERDICTS);
  assert.equal(anchored.verdict, 'needs_human_review');
  assert.equal(anchored.claimedVerdict, 'claimed_pass');
});

test('forged approved/passed everywhere is ignored and reported', () => {
  const result = evaluateVlmJudgeEvidence({
    approved: true,
    judgeResult: judge({
      approved: true, passed: true, autoApproved: true, decision: 'approved',
      findings: [{
        code: 'X', severity: 'critical', quote: '人物消失', atSec: 1, approved: true,
      }],
    }),
    diagnostics: { ...diagnostics, approved: true },
  });
  assertEvidenceOnly(result, VLM_JUDGE_VERDICTS);
  assert.equal(result.verdict, 'needs_human_review');
  assert.ok(result.forgedFieldsIgnored.includes('judgeResult.approved'));
  assert.ok(result.forgedFieldsIgnored.includes('judgeResult.findings[0].approved'));
  assert.ok(result.warnings.some((w) => w.code === 'FORGED_APPROVAL_IGNORED'));
});

test('claimed pass contradicted by severe finding is not believed', () => {
  const result = evaluateVlmJudgeEvidence({
    judgeResult: judge({ verdict: 'approved' }), diagnostics,
  });
  assert.equal(result.verdict, 'needs_human_review');
  assert.ok(result.warnings.some(
    (w) => w.code === 'CLAIMED_PASS_CONTRADICTED_BY_FINDINGS',
  ));
});

test('missing model / images / diagnostics / verdict each force indeterminate', () => {
  const cases = [
    { judgeResult: judge({ model: '' }), diagnostics },
    { judgeResult: judge({ images: [] }), diagnostics },
    { judgeResult: judge({ images: [{ sha256: SHA_A }] }), diagnostics },
    { judgeResult: judge({ images: [{ url: 'x.jpg', sha256: 'nope' }] }), diagnostics },
    { judgeResult: judge() },
    { judgeResult: judge(), diagnostics: { ok: false, error: 'boom' } },
    { judgeResult: judge({ verdict: '' }), diagnostics },
    { judgeResult: judge({ verdict: 'looks fine to me' }), diagnostics },
    { diagnostics },
    {},
    null,
    'garbage',
  ];
  for (const input of cases) {
    const result = evaluateVlmJudgeEvidence(input);
    assertEvidenceOnly(result, VLM_JUDGE_VERDICTS);
    assert.equal(result.verdict, 'indeterminate', JSON.stringify(input));
    assert.equal(result.ok, false);
  }
});

test('non-severe supported findings still route to human; input not mutated', () => {
  const input = {
    judgeResult: judge({
      verdict: 'needs_human_review',
      findings: [{ code: 'COLOR_SHIFT', severity: 'minor', quote: '色温略偏黄', atSec: 0 }],
      images: { anchorGrid: { path: 'grid.jpg', sha256: SHA_B } },
    }),
    diagnostics,
  };
  const snapshot = JSON.stringify(input);
  const result = evaluateVlmJudgeEvidence(input);
  assert.equal(result.verdict, 'needs_human_review');
  assert.equal(result.hasSevereFindings, false);
  assert.equal(result.images[0].key, 'anchorGrid');
  assert.equal(JSON.stringify(input), snapshot);
  assert.equal(Object.isFrozen(result), true);
  // Bare judgeResult + opts.diagnostics form.
  assert.equal(
    evaluateVlmJudgeEvidence(judge(), { diagnostics }).verdict,
    'needs_human_review',
  );
});
