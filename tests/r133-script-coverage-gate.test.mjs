import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SCRIPT_COVERAGE_GATE_SCHEMA,
  SCRIPT_COVERAGE_CODES,
  checkScriptCoverage,
} from '../src/core/scriptCoverageGate.js';

function assertEvidenceEnvelope(res) {
  assert.equal(res.schema, SCRIPT_COVERAGE_GATE_SCHEMA);
  assert.equal(res.evidenceOnly, true);
  assert.equal(res.approved, false);
  assert.equal(res.autoApproved, false);
  assert.equal(res.requiresHumanReview, true);
  for (const issue of res.issues) {
    assert.equal(issue.evidenceOnly, true);
    assert.equal(issue.approved, false);
    assert.equal(issue.requiresHumanReview, true);
  }
}

const codes = (res) => res.issues.map((i) => i.code);

const SOURCE = {
  lines: [
    { lineId: 'L1', speaker: '林晚', text: '我不会走的。', beatId: 'B001' },
    { lineId: 'L2', speaker: '沈舟', text: '那就把账本交出来！', beatId: 'B002' },
    { lineId: 'L3', speaker: '林晚', text: '账本不在我手里。', beatId: 'B003' },
  ],
  beats: [
    { beatId: 'B001', type: 'dialogue' },
    { beatId: 'B002', type: 'dialogue' },
    { beatId: 'B003', type: 'dialogue' },
  ],
};

test('1. 逐字全覆盖 + 拍认领完整有序 pass，证据信封恒定', () => {
  const res = checkScriptCoverage(SOURCE, {
    shots: [
      { shotId: 'S1', dialogue: '我不会走的。', sourceBeatIds: ['B001'] },
      { shotId: 'S2', dialogue: '那就把账本交出来！', sourceBeatIds: ['B002'] },
      { shotId: 'S3', dialogue: '账本不在我手里。', sourceBeatIds: ['B003'] },
    ],
  });
  assertEvidenceEnvelope(res);
  assert.equal(res.status, 'pass');
  assert.equal(res.ok, true);
  assert.equal(res.indeterminate, false);
  assert.equal(res.dialogueCoverage, 1);
  assert.equal(res.beatCoverage, 1);
  assert.equal(res.issues.length, 0);
  assert.ok(res.lines.every((l) => l.status === 'covered'));
});

test('2. 跨镜拆分拼接：一句拆三镜、多句挤一镜、说话人前缀与空台词标记不误杀', () => {
  const res = checkScriptCoverage(SOURCE, [
    { shotId: 'S1', dialogue: '林晚：我不会', sourceBeatIds: ['B001'] },
    { shotId: 'S2', dialogue: '走的。那就把账本', sourceBeatIds: ['B002'] },
    { shotId: 'S3', dialogue: '无' },
    { shotId: 'S4', dialogue: '交出来！账本不在我手里。', sourceBeatIds: ['B003'] },
  ]);
  assertEvidenceEnvelope(res);
  assert.equal(res.status, 'pass');
  assert.equal(res.dialogueCoverage, 1);
  assert.equal(res.beatCoverage, 1);
});

test('3. 漏句/漏字报 DIALOGUE_MISSING，覆盖率 <1 且不混报改/倒序', () => {
  const missingLine = checkScriptCoverage(SOURCE, [
    { shotId: 'S1', dialogue: '我不会走的。', sourceBeatIds: ['B001'] },
    { shotId: 'S3', dialogue: '账本不在我手里。', sourceBeatIds: ['B003'] },
  ]);
  assertEvidenceEnvelope(missingLine);
  assert.equal(missingLine.status, 'fail');
  assert.ok(codes(missingLine).includes(SCRIPT_COVERAGE_CODES.DIALOGUE_MISSING));
  assert.ok(!codes(missingLine).includes(SCRIPT_COVERAGE_CODES.DIALOGUE_ALTERED));
  assert.ok(!codes(missingLine).includes(SCRIPT_COVERAGE_CODES.DIALOGUE_OUT_OF_ORDER));
  assert.ok(missingLine.dialogueCoverage < 1);
  assert.equal(missingLine.lines.find((l) => l.lineId === 'L2').status, 'missing');

  const missingChar = checkScriptCoverage(
    { lines: [{ lineId: 'L1', speaker: '林晚', text: '我不会走的。' }] },
    [{ shotId: 'S1', dialogue: '我会走的。' }],
  );
  assert.equal(missingChar.status, 'fail');
  assert.ok(codes(missingChar).includes('DIALOGUE_MISSING'));
  assert.ok(!codes(missingChar).includes('DIALOGUE_ALTERED'));
});

test('4. 改字/加词/改标点报 DIALOGUE_ALTERED，逐字口径不放水', () => {
  const altered = checkScriptCoverage(
    { lines: [{ lineId: 'L1', speaker: '林晚', text: '我不会走的。' }] },
    [{ shotId: 'S1', dialogue: '我不会留的。' }],
  );
  assertEvidenceEnvelope(altered);
  assert.equal(altered.status, 'fail');
  assert.ok(codes(altered).includes('DIALOGUE_ALTERED'));
  assert.ok(!codes(altered).includes('DIALOGUE_MISSING'));

  const extra = checkScriptCoverage(
    { lines: [{ lineId: 'L1', text: '我不会走的。' }] },
    [{ shotId: 'S1', dialogue: '我真的不会走的。' }],
  );
  assert.equal(extra.status, 'fail');
  assert.ok(codes(extra).includes('DIALOGUE_ALTERED'));
  assert.equal(extra.dialogueCoverage, 1); // 源字都在，但多字仍是改

  const punct = checkScriptCoverage(
    { lines: [{ lineId: 'L1', text: '我不会走的。' }] },
    [{ shotId: 'S1', dialogue: '我不会走的！' }],
  );
  assert.equal(punct.status, 'fail');
  assert.ok(codes(punct).includes('DIALOGUE_ALTERED'));

  const whitespaceOnly = checkScriptCoverage(
    { lines: [{ lineId: 'L1', text: '我不会走的。' }] },
    [{ shotId: 'S1', dialogue: ' 我不会 走的。 ' }],
  );
  assert.equal(whitespaceOnly.status, 'pass');
});

test('5. 台词倒序报 DIALOGUE_OUT_OF_ORDER，不误报漏/改', () => {
  const swapped = checkScriptCoverage(SOURCE, [
    { shotId: 'S1', dialogue: '那就把账本交出来！', sourceBeatIds: ['B002'] },
    { shotId: 'S2', dialogue: '我不会走的。', sourceBeatIds: ['B001'] },
    { shotId: 'S3', dialogue: '账本不在我手里。', sourceBeatIds: ['B003'] },
  ]);
  assertEvidenceEnvelope(swapped);
  assert.equal(swapped.status, 'fail');
  assert.ok(codes(swapped).includes('DIALOGUE_OUT_OF_ORDER'));
  assert.ok(!codes(swapped).includes('DIALOGUE_MISSING'));
  assert.ok(!codes(swapped).includes('DIALOGUE_ALTERED'));
  assert.equal(swapped.dialogueCoverage, 1); // 字都在，只是倒序

  const shuffledChars = checkScriptCoverage(
    { lines: [{ lineId: 'L1', text: '风雨欲来' }] },
    [{ shotId: 'S1', dialogue: '来欲雨风' }],
  );
  assert.equal(shuffledChars.status, 'fail');
  assert.deepEqual(codes(shuffledChars), ['DIALOGUE_OUT_OF_ORDER']);
});

test('6. 重复台词报改（多余），覆盖率封顶 1 仍 fail', () => {
  const res = checkScriptCoverage(SOURCE, [
    { shotId: 'S1', dialogue: '我不会走的。我不会走的。', sourceBeatIds: ['B001'] },
    { shotId: 'S2', dialogue: '那就把账本交出来！', sourceBeatIds: ['B002'] },
    { shotId: 'S3', dialogue: '账本不在我手里。', sourceBeatIds: ['B003'] },
  ]);
  assert.equal(res.status, 'fail');
  assert.ok(codes(res).includes('DIALOGUE_ALTERED'));
  assert.equal(res.dialogueCoverage, 1);
});

test('7. 说话人被换单报 DIALOGUE_SPEAKER_MISMATCH', () => {
  const res = checkScriptCoverage(SOURCE, [
    { shotId: 'S1', dialogue: { speaker: '沈舟', text: '我不会走的。' }, sourceBeatIds: ['B001'] },
    { shotId: 'S2', dialogue: '那就把账本交出来！', sourceBeatIds: ['B002'] },
    { shotId: 'S3', dialogue: '账本不在我手里。', sourceBeatIds: ['B003'] },
  ]);
  assert.equal(res.status, 'fail');
  assert.deepEqual(codes(res), ['DIALOGUE_SPEAKER_MISMATCH']);
});

test('8. 拍级认领漏/重/倒序/未知各有细分码', () => {
  const full = '我不会走的。那就把账本交出来！账本不在我手里。';

  const missing = checkScriptCoverage(SOURCE, [
    { shotId: 'S1', dialogue: full, sourceBeatIds: ['B001', 'B003'] },
  ]);
  assertEvidenceEnvelope(missing);
  assert.equal(missing.status, 'fail');
  assert.ok(codes(missing).includes('BEAT_CLAIM_MISSING'));
  assert.deepEqual(missing.beats.missing, ['B002']);
  assert.ok(missing.beatCoverage < 1);
  assert.equal(missing.dialogueCoverage, 1);

  const duplicate = checkScriptCoverage(SOURCE, [
    { shotId: 'S1', dialogue: full, sourceBeatIds: ['B001', 'B002'] },
    { shotId: 'S2', dialogue: '无', sourceBeatIds: ['B002', 'B003'] },
  ]);
  assert.equal(duplicate.status, 'fail');
  assert.ok(codes(duplicate).includes('BEAT_CLAIM_DUPLICATE'));
  assert.deepEqual(duplicate.beats.duplicates, ['B002']);
  assert.ok(!codes(duplicate).includes('BEAT_CLAIM_OUT_OF_ORDER'));

  const outOfOrder = checkScriptCoverage(SOURCE, [
    { shotId: 'S1', dialogue: full, sourceBeatIds: ['B002', 'B001', 'B003'] },
  ]);
  assert.equal(outOfOrder.status, 'fail');
  assert.ok(codes(outOfOrder).includes('BEAT_CLAIM_OUT_OF_ORDER'));
  assert.ok(!codes(outOfOrder).includes('BEAT_CLAIM_MISSING'));
  assert.ok(!codes(outOfOrder).includes('BEAT_CLAIM_DUPLICATE'));

  const unknown = checkScriptCoverage(SOURCE, [
    { shotId: 'S1', dialogue: full, sourceBeatIds: ['B001', 'B002', 'B003', 'B999'] },
  ]);
  assert.equal(unknown.status, 'fail');
  assert.ok(codes(unknown).includes('BEAT_CLAIM_UNKNOWN'));
  assert.deepEqual(unknown.beats.unknown, ['B999']);
});

test('9. scenes 形状：beats+dialogues 不双计，动作拍也要认领', () => {
  const source = {
    scenes: [{
      sceneId: 'SC01',
      beats: [
        { beatId: 'B001', type: 'action', text: '林晚攥紧账本。', dialogue: '' },
        { beatId: 'B002', type: 'dialogue', speaker: '林晚', text: '我不会走的。', dialogue: '我不会走的。' },
      ],
      dialogues: [{ beatId: 'B002', speaker: '林晚', text: '我不会走的。' }],
    }],
  };
  const res = checkScriptCoverage(source, [
    { shotId: 'S1', dialogue: '无', sourceBeatId: 'B001' },
    { shotId: 'S2', dialogue: '我不会走的。', sourceBeatId: 'B002' },
  ]);
  assertEvidenceEnvelope(res);
  assert.equal(res.status, 'pass');
  assert.equal(res.summary.expectedLines, 1);
  assert.equal(res.summary.expectedBeats, 2);

  const unclaimedAction = checkScriptCoverage(source, [
    { shotId: 'S2', dialogue: '我不会走的。', sourceBeatId: 'B002' },
  ]);
  assert.equal(unclaimedAction.status, 'fail');
  assert.deepEqual(unclaimedAction.beats.missing, ['B001']);
});

test('10. approvedTrims 仅 user 生效：整句删/局部删后 pass 并留痕', () => {
  const wholeLine = checkScriptCoverage(SOURCE, [
    { shotId: 'S1', dialogue: '我不会走的。', sourceBeatIds: ['B001'] },
    { shotId: 'S3', dialogue: '账本不在我手里。', sourceBeatIds: ['B002', 'B003'] },
  ], { approvedTrims: [{ lineId: 'L2', approvedBy: 'user' }] });
  assertEvidenceEnvelope(wholeLine);
  assert.equal(wholeLine.status, 'pass');
  assert.equal(wholeLine.dialogueCoverage, 1);
  assert.equal(wholeLine.appliedTrims.length, 1);
  assert.equal(wholeLine.lines.find((l) => l.lineId === 'L2').status, 'trimmed');

  const partial = checkScriptCoverage(
    { lines: [{ lineId: 'L1', text: '我真的不会走的。' }] },
    [{ shotId: 'S1', dialogue: '我不会走的。' }],
    { approvedTrims: [{ lineId: 'L1', text: '真的', approvedBy: 'user' }] },
  );
  assert.equal(partial.status, 'pass');
  assert.equal(partial.dialogue.trimmedChars, 2);
});

test('11. 非 user 删减不生效：agent/system/无署名删了仍按漏报', () => {
  for (const approvedBy of ['agent', 'system', 'director', undefined]) {
    const res = checkScriptCoverage(SOURCE, [
      { shotId: 'S1', dialogue: '我不会走的。', sourceBeatIds: ['B001'] },
      { shotId: 'S3', dialogue: '账本不在我手里。', sourceBeatIds: ['B002', 'B003'] },
    ], { approvedTrims: [{ lineId: 'L2', approvedBy }] });
    assertEvidenceEnvelope(res);
    assert.equal(res.status, 'fail', `approvedBy=${approvedBy}`);
    assert.ok(codes(res).includes('TRIM_NOT_APPROVED_BY_USER'));
    assert.ok(codes(res).includes('DIALOGUE_MISSING'));
    assert.equal(res.appliedTrims.length, 0);
    assert.equal(res.rejectedTrims.length, 1);
  }
});

test('12. user 删减目标找不到不假装已删；删了却仍出现在分镜报改', () => {
  const notFound = checkScriptCoverage(SOURCE, [
    { shotId: 'S1', dialogue: '我不会走的。那就把账本交出来！账本不在我手里。', sourceBeatIds: ['B001', 'B002', 'B003'] },
  ], { approvedTrims: [{ lineId: 'L9', text: '不存在的话', approvedBy: 'user' }] });
  assert.equal(notFound.status, 'pass'); // 台词本就全覆盖，删减未生效只警告
  assert.ok(codes(notFound).includes('TRIM_TARGET_NOT_FOUND'));
  assert.equal(notFound.appliedTrims.length, 0);

  const keptAnyway = checkScriptCoverage(SOURCE, [
    { shotId: 'S1', dialogue: '我不会走的。那就把账本交出来！账本不在我手里。', sourceBeatIds: ['B001', 'B002', 'B003'] },
  ], { approvedTrims: [{ lineId: 'L2', approvedBy: 'user' }] });
  assert.equal(keptAnyway.status, 'fail');
  assert.ok(codes(keptAnyway).includes('DIALOGUE_ALTERED'));
});

test('13. 无源 indeterminate 不假过：覆盖率 null、ok=false', () => {
  for (const source of [null, undefined, '', [], {}, { lines: [] }, { scenes: [] }, 42, '只有一段散文没有结构']) {
    const res = checkScriptCoverage(source, [
      { shotId: 'S1', dialogue: '我不会走的。', sourceBeatIds: ['B001'] },
    ]);
    assertEvidenceEnvelope(res);
    assert.equal(res.status, 'indeterminate', JSON.stringify(source));
    assert.equal(res.ok, false);
    assert.equal(res.indeterminate, true);
    assert.equal(res.dialogueCoverage, null);
    assert.equal(res.beatCoverage, null);
    assert.ok(codes(res).includes('SOURCE_MISSING'));
  }
});

test('14. 有源无分镜是全漏 fail（覆盖率 0），不是 indeterminate', () => {
  for (const board of [null, undefined, [], { shots: [] }, 'garbage']) {
    const res = checkScriptCoverage(SOURCE, board);
    assertEvidenceEnvelope(res);
    assert.equal(res.status, 'fail');
    assert.equal(res.indeterminate, false);
    assert.equal(res.dialogueCoverage, 0);
    assert.equal(res.beatCoverage, 0);
    assert.ok(codes(res).includes('DIALOGUE_MISSING'));
    assert.ok(codes(res).includes('BEAT_CLAIM_MISSING'));
  }
});

test('15. 只有台词源、无 beats：拍维度 indeterminate 明示；强制要求认领则整体 indeterminate', () => {
  const source = { lines: [{ lineId: 'L1', speaker: '林晚', text: '我不会走的。' }] };
  const board = [{ shotId: 'S1', dialogue: '我不会走的。' }];

  const res = checkScriptCoverage(source, board);
  assert.equal(res.status, 'pass');
  assert.equal(res.beats.status, 'indeterminate');
  assert.equal(res.beatCoverage, null);

  const strict = checkScriptCoverage(source, board, { requireBeatClaims: true });
  assertEvidenceEnvelope(strict);
  assert.equal(strict.status, 'indeterminate');
  assert.equal(strict.ok, false);
  assert.ok(codes(strict).includes('BEAT_SOURCE_MISSING'));
});

test('16. 纯动作拍源：无台词不假漏，分镜多出台词报改', () => {
  const source = { beats: [{ beatId: 'B001', type: 'action', text: '林晚推门而入。', dialogue: '' }] };
  const silent = checkScriptCoverage(source, [
    { shotId: 'S1', dialogue: '无', sourceBeatIds: ['B001'] },
  ]);
  assert.equal(silent.status, 'pass');
  assert.equal(silent.dialogue.status, 'not_applicable');
  assert.equal(silent.dialogueCoverage, null);

  const talky = checkScriptCoverage(source, [
    { shotId: 'S1', dialogue: '有人吗？', sourceBeatIds: ['B001'] },
  ]);
  assert.equal(talky.status, 'fail');
  assert.ok(codes(talky).includes('DIALOGUE_ALTERED'));
});

test('17. 单对象调用 + segments 展平 + 输入不被改动、结果冻结', () => {
  const input = {
    source: SOURCE,
    storyboard: {
      segments: [
        { shots: [{ shotId: 'S1', dialogue: '我不会走的。那就把账本交出来！', sourceBeatIds: ['B001', 'B002'] }] },
        { subShots: [{ shotId: 'S2', dialogue: '账本不在我手里。', sourceBeatIds: ['B003'] }] },
      ],
    },
    approvedTrims: [{ lineId: 'L2', approvedBy: 'agent' }],
  };
  const snapshot = JSON.stringify(input);
  const res = checkScriptCoverage(input);
  assertEvidenceEnvelope(res);
  assert.equal(res.status, 'pass');
  assert.equal(JSON.stringify(input), snapshot);
  assert.ok(Object.isFrozen(res));
  assert.ok(Object.isFrozen(res.issues));
});

test('18. 认领别名字段混用不重排、不重认：claims+beatIds 同镜按书写序', () => {
  const res = checkScriptCoverage(
    {
      lines: [
        { lineId: 'L1', text: '甲。', beatId: 'B1' },
        { lineId: 'L2', text: '乙。', beatId: 'B2' },
      ],
      beats: [{ beatId: 'B1' }, { beatId: 'B2' }],
    },
    [{ shotId: 'S1', dialogue: '甲。', claims: [{ beatId: 'B1' }], beatIds: ['B1', 'B2'] }],
    { approvedTrims: [{ beatId: 'B2', approvedBy: 'user' }] },
  );
  assertEvidenceEnvelope(res);
  assert.equal(res.status, 'pass');
  assert.deepEqual(res.beats.claimed, ['B1', 'B2']);
});

test('19. 垃圾输入不抛错', () => {
  for (const [src, board] of [
    [null, null],
    [{ lines: [null, 42, { text: null }] }, [{ dialogue: 42 }, null, 'x']],
    [{ beats: [null, { beatId: null }] }, { shots: 'nope' }],
    [{ scenes: [null, { beats: 'nope', dialogues: [{}] }] }, [{ sourceBeatIds: [null, {}] }]],
  ]) {
    const res = checkScriptCoverage(src, board, { approvedTrims: [null, 'x', { approvedBy: 'user' }] });
    assertEvidenceEnvelope(res);
    assert.equal(res.ok, false);
  }
});
