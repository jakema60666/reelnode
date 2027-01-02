import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SEAM_CONTRACT_FIELDS,
  SEAM_CONTRACT_CODES,
  normalizeSeamContract,
  seamContractFromExitFrame,
  extractSeamContract,
  seamContractsEqual,
  validateSeamContract,
  validateSeamChain,
} from '../src/core/seamContract.js';

const codes = (list) => list.map((item) => item.code);

function contract(overrides = {}) {
  return {
    characters: ['宋知夏', '刘长贵'],
    handProps: ['宋知夏右手按桌沿', '盐纸包在桌面'],
    lighting: '上午窗光左侧入，暖灰约4500K',
    axis: '宋知夏左、刘长贵右，不越轴',
    unfinishedAction: '刘长贵未答话',
    ...overrides,
  };
}

function seg(id, seam, extra = {}) {
  return { segmentId: id, sceneId: 'sc_01', seamContract: seam, ...extra };
}

/* ---------------- normalization ---------------- */

test('seamContract: fields are the five contract fields', () => {
  assert.deepEqual([...SEAM_CONTRACT_FIELDS], [
    'characters',
    'handProps',
    'lighting',
    'axis',
    'unfinishedAction',
  ]);
});

test('seamContract: set fields split, dedupe and sort; scalars trim/case-fold', () => {
  const n = normalizeSeamContract({
    characters: '刘长贵、宋知夏，刘长贵',
    handProps: ['盐纸包在桌面', ' 宋知夏右手按桌沿 ', '盐纸包在桌面'],
    lighting: '  上午窗光左侧入，暖灰约4500K。 ',
    axis: '不越轴',
    unfinishedAction: '无',
  });
  assert.deepEqual(n.characters, ['刘长贵', '宋知夏'].sort());
  assert.deepEqual(n.handProps, ['宋知夏右手按桌沿', '盐纸包在桌面'].sort());
  assert.equal(n.lighting, '上午窗光左侧入，暖灰约4500k');
  assert.equal(n.unfinishedAction, '');
  assert.equal(normalizeSeamContract(null), null);
  assert.equal(normalizeSeamContract('x'), null);
});

test('seamContract: set items accept objects and delimited strings', () => {
  const n = normalizeSeamContract({
    characters: [{ name: '宋知夏' }, { characterId: 'char_liu' }],
    handProps: '盐纸包/存根;右手按桌沿',
  });
  assert.deepEqual(n.characters, ['char_liu', '宋知夏'].sort());
  assert.deepEqual(n.handProps, ['右手按桌沿', '存根', '盐纸包'].sort());
});

/* ---------------- equality / mismatch ---------------- */

test('seamContract: same scene equal contract passes, set order irrelevant', () => {
  const prev = seg('SEG1', contract());
  const next = seg('SEG2', contract({
    characters: ['刘长贵', '宋知夏'],
    handProps: '盐纸包在桌面、宋知夏右手按桌沿',
  }));
  const res = validateSeamContract(prev, next, { production: true });
  assert.equal(res.ok, true);
  assert.equal(res.checked, true);
  assert.equal(res.skipped, false);
  assert.deepEqual(res.errors, []);
  assert.deepEqual(res.mismatches, []);
});

test('seamContract: each field mismatch hard-blocks with SEAM_CONTRACT_MISMATCH', () => {
  const variants = {
    characters: ['宋知夏'],
    handProps: ['宋知夏右手按桌沿'],
    lighting: '夜里油灯',
    axis: '反打越轴',
    unfinishedAction: '无',
  };
  for (const field of SEAM_CONTRACT_FIELDS) {
    const res = validateSeamContract(
      seg('SEG1', contract()),
      seg('SEG2', contract({ [field]: variants[field] })),
      { production: true },
    );
    assert.equal(res.ok, false, field);
    assert.deepEqual(codes(res.errors), [SEAM_CONTRACT_CODES.MISMATCH], field);
    assert.equal(res.mismatches[0].field, field);
    assert.equal(res.mismatches[0].severity, 'error');
  }
});

test('seamContract: mismatch hard-blocks even outside production', () => {
  const res = validateSeamContract(seg('SEG1', contract()), seg('SEG2', contract({ axis: '越轴' })));
  assert.equal(res.ok, false);
  assert.deepEqual(codes(res.errors), ['SEAM_CONTRACT_MISMATCH']);
});

test('seamContract: explicit-empty tokens are equal across shapes', () => {
  const prev = seg('SEG1', contract({ unfinishedAction: '无' }));
  const next = seg('SEG2', contract({ unfinishedAction: 'none' }));
  assert.equal(validateSeamContract(prev, next, { production: true }).ok, true);
  assert.equal(seamContractsEqual(contract(), contract({ characters: '刘长贵，宋知夏' })), true);
  assert.equal(seamContractsEqual(contract(), contract({ axis: '别轴' })), false);
});

/* ---------------- missing ---------------- */

test('seamContract: production missing contract hard-blocks SEAM_CONTRACT_MISSING', () => {
  const res = validateSeamContract(seg('SEG1', contract()), { segmentId: 'SEG2', sceneId: 'sc_01' }, { production: true });
  assert.equal(res.ok, false);
  assert.deepEqual(codes(res.errors), ['SEAM_CONTRACT_MISSING']);
  assert.equal(res.errors[0].side, 'next');
  assert.deepEqual(res.errors[0].fields, [...SEAM_CONTRACT_FIELDS]);
});

test('seamContract: production partial field missing blocks, blank does not count as present', () => {
  const partial = contract();
  delete partial.axis;
  partial.unfinishedAction = '   ';
  const res = validateSeamContract(seg('SEG1', contract()), seg('SEG2', partial), { production: true });
  assert.equal(res.ok, false);
  assert.deepEqual(codes(res.errors), ['SEAM_CONTRACT_MISSING']);
  assert.deepEqual(res.errors[0].fields, ['axis', 'unfinishedAction']);
});

test('seamContract: non-production missing only warns and still compares present fields', () => {
  const partial = contract({ axis: '越轴' });
  delete partial.lighting;
  const res = validateSeamContract(seg('SEG1', contract()), seg('SEG2', partial));
  assert.equal(res.ok, false); // axis mismatch still hard-blocks
  assert.deepEqual(codes(res.warnings), ['SEAM_CONTRACT_MISSING']);
  assert.deepEqual(codes(res.errors), ['SEAM_CONTRACT_MISMATCH']);

  const warnOnly = validateSeamContract(
    seg('SEG1', contract()),
    { segmentId: 'SEG2', sceneId: 'sc_01' },
  );
  assert.equal(warnOnly.ok, true);
  assert.deepEqual(codes(warnOnly.warnings), ['SEAM_CONTRACT_MISSING']);
});

/* ---------------- skips ---------------- */

test('seamContract: scene change skips even with unequal/missing contracts', () => {
  const byId = validateSeamContract(
    seg('SEG1', contract()),
    { segmentId: 'SEG2', sceneId: 'sc_02' },
    { production: true },
  );
  assert.equal(byId.ok, true);
  assert.equal(byId.skipped, true);
  assert.equal(byId.skipReason, 'scene-change');

  const byFlag = validateSeamContract(
    seg('SEG1', contract()),
    seg('SEG2', contract({ axis: '越轴' }), { sceneChanged: true }),
    { production: true },
  );
  assert.equal(byFlag.skipped, true);
  assert.equal(byFlag.skipReason, 'scene-change');

  const byOption = validateSeamContract(seg('SEG1', contract()), seg('SEG2', contract({ axis: '越轴' })), {
    production: true,
    sameScene: false,
  });
  assert.equal(byOption.skipped, true);
});

test('seamContract: explicit seamBreak with reason skips; without reason it blocks', () => {
  const skipped = validateSeamContract(
    seg('SEG1', contract()),
    seg('SEG2', contract({ axis: '越轴' }), { seamBreak: true, seamBreakReason: '闪回插入' }),
    { production: true },
  );
  assert.equal(skipped.ok, true);
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.skipReason, 'seam-break');
  assert.equal(skipped.seamBreakReason, '闪回插入');

  const objectForm = validateSeamContract(
    seg('SEG1', contract()),
    seg('SEG2', contract({ axis: '越轴' }), { seamBreak: { reason: '蒙太奇跳切' } }),
    { production: true },
  );
  assert.equal(objectForm.skipped, true);

  const noReason = validateSeamContract(
    seg('SEG1', contract()),
    seg('SEG2', contract()),
    { production: true },
  );
  assert.equal(noReason.ok, true); // sanity: no break declared at all

  const bareBreak = validateSeamContract(
    seg('SEG1', contract()),
    seg('SEG2', contract(), { seamBreak: true }),
    { production: true },
  );
  assert.equal(bareBreak.ok, false);
  assert.equal(bareBreak.skipped, false);
  assert.deepEqual(codes(bareBreak.errors), ['SEAM_CONTRACT_MISMATCH']);
  assert.equal(bareBreak.errors[0].field, 'seamBreak');
});

test('seamContract: no previous segment skips (chain head)', () => {
  const res = validateSeamContract(null, seg('SEG1', contract()), { production: true });
  assert.equal(res.ok, true);
  assert.equal(res.skipped, true);
  assert.equal(res.skipReason, 'no-previous');
});

/* ---------------- legacy exitFrame mapping ---------------- */

test('seamContract: legacy exitFrame handPosition+props maps into handProps set', () => {
  const exitFrame = {
    characters: '宋知夏、刘长贵',
    handPosition: '宋知夏右手按桌沿',
    props: '盐纸包在桌面',
    lighting: '上午窗光左侧入，暖灰约4500K',
    axis: '宋知夏左、刘长贵右，不越轴',
    unfinishedAction: '刘长贵未答话',
  };
  const mapped = seamContractFromExitFrame(exitFrame);
  assert.deepEqual(mapped.handProps, ['宋知夏右手按桌沿', '盐纸包在桌面'].sort());
  assert.deepEqual(mapped.characters, ['刘长贵', '宋知夏'].sort());

  // legacy exit vs new entry contract: equal
  const res = validateSeamContract(
    { segmentId: 'SEG1', sceneId: 'sc_01', exitFrame },
    seg('SEG2', contract()),
    { production: true },
  );
  assert.equal(res.ok, true);
  assert.deepEqual(res.errors, []);

  // legacy exit vs legacy entry with props reordered/split differently: equal
  const res2 = validateSeamContract(
    { segmentId: 'SEG1', sceneId: 'sc_01', exitFrame: { ...exitFrame, props: '存根、盐纸包在桌面' } },
    { segmentId: 'SEG2', sceneId: 'sc_01', entryFrame: { ...exitFrame, props: '盐纸包在桌面、存根' } },
    { production: true },
  );
  assert.equal(res2.ok, true);

  // legacy prop state change still mismatches
  const res3 = validateSeamContract(
    { segmentId: 'SEG1', sceneId: 'sc_01', exitFrame },
    { segmentId: 'SEG2', sceneId: 'sc_01', entryFrame: { ...exitFrame, props: '盐纸包已拆开' } },
    { production: true },
  );
  assert.equal(res3.ok, false);
  assert.equal(res3.mismatches[0].field, 'handProps');
});

test('seamContract: legacy props 无 counts present and equals empty handProps side', () => {
  const exitFrame = {
    characters: '宋知夏',
    handPosition: '双手垂放',
    props: '无',
    lighting: '窗光',
    axis: '不越轴',
    unfinishedAction: '无',
  };
  const ex = extractSeamContract({ exitFrame }, 'exit');
  assert.equal(ex.source, 'exitFrame');
  assert.deepEqual(ex.missing, []);
  assert.deepEqual(ex.contract.handProps, ['双手垂放']);
});

test('seamContract: extract prefers nested exit/entry over generic contract', () => {
  const segment = {
    seamContract: { exit: contract(), entry: contract({ axis: '入口轴' }), ...contract({ axis: '通用轴' }) },
  };
  assert.equal(extractSeamContract(segment, 'exit').contract.axis, contract().axis.toLowerCase());
  assert.equal(extractSeamContract(segment, 'entry').contract.axis, '入口轴');
  assert.equal(extractSeamContract({}, 'exit').contract, null);
});

/* ---------------- chain + purity ---------------- */

test('seamContract: chain validates every adjacent pair and aggregates errors', () => {
  const chain = validateSeamChain(
    [
      seg('SEG1', contract()),
      seg('SEG2', contract()),
      seg('SEG3', contract({ lighting: '夜里油灯' })),
      { segmentId: 'SEG4', sceneId: 'sc_02' },
    ],
    { production: true },
  );
  assert.equal(chain.ok, false);
  assert.equal(chain.results.length, 3);
  assert.equal(chain.results[0].ok, true);
  assert.equal(chain.results[1].ok, false);
  assert.equal(chain.results[1].fromSegmentId, 'SEG2');
  assert.equal(chain.results[1].toSegmentId, 'SEG3');
  assert.equal(chain.results[2].skipReason, 'scene-change');
  assert.deepEqual(codes(chain.errors), ['SEAM_CONTRACT_MISMATCH']);
  assert.equal(chain.errors[0].index, 2);
  assert.deepEqual(validateSeamChain([], { production: true }), { ok: true, results: [], errors: [] });
});

test('seamContract: inputs are never mutated', () => {
  const prev = seg('SEG1', contract());
  const next = seg('SEG2', contract({ characters: ['刘长贵', '宋知夏'] }));
  const snapPrev = structuredClone(prev);
  const snapNext = structuredClone(next);
  validateSeamContract(prev, next, { production: true });
  validateSeamChain([prev, next], { production: true });
  assert.deepEqual(prev, snapPrev);
  assert.deepEqual(next, snapNext);
});
