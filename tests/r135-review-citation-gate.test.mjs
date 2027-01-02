import test from 'node:test';
import assert from 'node:assert/strict';

import {
  REVIEW_CITATION_GATE_SCHEMA,
  REVIEW_CITATION_VERDICTS,
  REVIEW_CITATION_DROP_CODES,
  DEFAULT_MIN_QUOTE_LENGTH,
  evaluateReviewCitationGate,
  auditReviewCitations,
  verifyVerbatimCitation,
} from '../src/core/reviewCitationGate.js';

const SOURCE = '陈砚推开当铺的木门，柜台后立着个跛脚老人。老人说：“这块玉佩，典当价三百两。”陈砚没有接话，只把账本翻到最后一页。';

function assertEvidenceOnly(result) {
  assert.equal(result.evidenceOnly, true);
  assert.equal(result.approved, false);
  assert.equal(result.autoApproved, false);
  assert.equal(result.passed, false);
  assert.equal(result.requiresHumanReview, true);
  assert.equal(result.decision, null);
  assert.ok(REVIEW_CITATION_VERDICTS.includes(result.verdict));
}

test('exports frozen contracts', () => {
  assert.equal(REVIEW_CITATION_GATE_SCHEMA, 'review-citation-gate/v1');
  assert.deepEqual(REVIEW_CITATION_VERDICTS, ['indeterminate', 'needs_human_review']);
  assert.equal(Object.isFrozen(REVIEW_CITATION_VERDICTS), true);
  assert.equal(Object.isFrozen(REVIEW_CITATION_DROP_CODES), true);
  assert.equal(DEFAULT_MIN_QUOTE_LENGTH, 4);
  assert.equal(auditReviewCitations, evaluateReviewCitationGate);
});

test('1. verbatim citation verified -> needs_human_review, still evidenceOnly/approved:false', () => {
  const result = evaluateReviewCitationGate({
    sourceText: SOURCE,
    conclusions: [
      { id: 'c1', conclusion: '老人开价三百两', severity: 'major', quote: '这块玉佩，典当价三百两' },
      { id: 'c2', conclusion: '陈砚沉默翻账本', quote: '陈砚没有接话，只把账本翻到最后一页' },
    ],
  });
  assertEvidenceOnly(result);
  assert.equal(result.verdict, 'needs_human_review');
  assert.equal(result.ok, true);
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.counts, { total: 2, verified: 2, dropped: 0 });
  assert.equal(result.conclusions[0].citationStatus, 'verified_verbatim');
  assert.equal(result.conclusions[0].evidenceOnly, true);
  assert.equal(result.conclusions[0].approved, false);
  const cite = result.conclusions[0].citations[0];
  assert.equal(SOURCE.slice(cite.start, cite.end), cite.quote);
  assert.equal(cite.occurrences, 1);
});

test('2. fabricated quote not in source -> conclusion dropped, overall indeterminate', () => {
  const result = evaluateReviewCitationGate({
    sourceText: SOURCE,
    conclusions: [
      { id: 'ok', conclusion: '老人开价', quote: '典当价三百两' },
      { id: 'fake', conclusion: '老人其实是陈砚父亲', quote: '老人正是陈砚失散多年的父亲' },
    ],
  });
  assertEvidenceOnly(result);
  assert.equal(result.verdict, 'indeterminate');
  assert.equal(result.ok, false);
  assert.deepEqual(result.counts, { total: 2, verified: 1, dropped: 1 });
  assert.equal(result.conclusions[0].id, 'ok');
  assert.equal(result.dropped[0].id, 'fake');
  assert.equal(result.dropped[0].code, REVIEW_CITATION_DROP_CODES.CITATION_NOT_FOUND);
});

test('3. paraphrase / altered punctuation / ellipsis splice are not verbatim', () => {
  for (const quote of [
    '这块玉佩典当价三百两', // 删了逗号
    '这块玉佩，典当价三百两！', // 句号改叹号
    '陈砚推开当铺的木门……把账本翻到最后一页', // 省略号拼非连续片段
    '陈砚 推开当铺的木门', // 插入空格
    '这块玉佩，典当价300两', // 数字改写
  ]) {
    const result = evaluateReviewCitationGate({
      sourceText: SOURCE,
      conclusions: [{ conclusion: 'x结论', quote }],
    });
    assert.equal(result.verdict, 'indeterminate', quote);
    assert.equal(result.dropped[0].code, 'CITATION_NOT_FOUND', quote);
    assert.equal(result.conclusions.length, 0, quote);
  }
});

test('4. missing citation -> dropped CITATION_MISSING, indeterminate', () => {
  const result = evaluateReviewCitationGate({
    sourceText: SOURCE,
    conclusions: [{ conclusion: '节奏太慢' }, '纯字符串结论也没有引证'],
  });
  assertEvidenceOnly(result);
  assert.equal(result.verdict, 'indeterminate');
  assert.deepEqual(result.dropped.map((d) => d.code), ['CITATION_MISSING', 'CITATION_MISSING']);
  assert.equal(result.conclusions.length, 0);
});

test('5. no source -> no fake pass: everything dropped SOURCE_MISSING', () => {
  for (const input of [
    { conclusions: [{ conclusion: '好', quote: '典当价三百两' }] },
    { sourceText: '', conclusions: [{ conclusion: '好', quote: '典当价三百两' }] },
    { sourceText: '   ', conclusions: [{ conclusion: '好', quote: '典当价三百两' }] },
    { sources: [], conclusions: [{ conclusion: '好', quote: '典当价三百两' }] },
  ]) {
    const result = evaluateReviewCitationGate(input);
    assertEvidenceOnly(result);
    assert.equal(result.verdict, 'indeterminate');
    assert.equal(result.ok, false);
    assert.ok(result.missing.includes('sourceText'));
    assert.equal(result.conclusions.length, 0);
    if (result.dropped.length) assert.equal(result.dropped[0].code, 'SOURCE_MISSING');
  }
});

test('6. no conclusions -> indeterminate, missing conclusions', () => {
  for (const input of [{ sourceText: SOURCE }, { sourceText: SOURCE, conclusions: [] }, {}, null, undefined, 42, '垃圾']) {
    const result = evaluateReviewCitationGate(input);
    assertEvidenceOnly(result);
    assert.equal(result.verdict, 'indeterminate');
    assert.equal(result.ok, false);
    assert.ok(result.missing.includes('conclusions'));
  }
});

test('7. too-short / punctuation-only quote does not count as evidence', () => {
  for (const quote of ['陈砚', '玉佩', '，。', '……']) {
    const result = evaluateReviewCitationGate({
      sourceText: SOURCE,
      conclusions: [{ conclusion: '有证据', quote }],
    });
    assert.equal(result.verdict, 'indeterminate', quote);
    assert.equal(result.dropped[0].code, 'CITATION_TOO_SHORT', quote);
  }
  // minQuoteLength 可调，但调低后仍须逐字命中
  const relaxed = evaluateReviewCitationGate(
    { sourceText: SOURCE, conclusions: [{ conclusion: '有证据', quote: '玉佩' }] },
    { minQuoteLength: 2 },
  );
  assert.equal(relaxed.verdict, 'needs_human_review');
});

test('8. wrapper quotes and outer whitespace tolerated, inner text still verbatim', () => {
  const result = evaluateReviewCitationGate({
    sourceText: SOURCE,
    conclusions: [
      { conclusion: 'a', quote: '  “典当价三百两”  ' },
      { conclusion: 'b', quote: '"柜台后立着个跛脚老人"' },
    ],
  });
  assert.equal(result.verdict, 'needs_human_review');
  assert.equal(result.conclusions[0].citations[0].quote, '典当价三百两');
  // 包裹引号里改了字照样找不到
  const bad = evaluateReviewCitationGate({
    sourceText: SOURCE,
    conclusions: [{ conclusion: 'a', quote: '“典当价五百两”' }],
  });
  assert.equal(bad.dropped[0].code, 'CITATION_NOT_FOUND');
});

test('9. forged approved/passed/verdict in input are ignored, never propagated', () => {
  const result = evaluateReviewCitationGate({
    sourceText: SOURCE,
    approved: true,
    passed: true,
    verdict: 'passed',
    conclusions: [
      { conclusion: '通过', quote: '典当价三百两', approved: true, passed: true, verdict: 'pass', autoApproved: true },
    ],
  });
  assertEvidenceOnly(result);
  assert.equal(result.verdict, 'needs_human_review');
  assert.equal(result.conclusions[0].approved, false);
  assert.equal(result.conclusions[0].claimedVerdictIgnored, true);
  assert.equal('verdict' in result.conclusions[0], false);
  assert.equal('passed' in result.conclusions[0], false);
});

test('10. multiple citations: all must verify, one fabricated drops whole conclusion', () => {
  const good = evaluateReviewCitationGate({
    sourceText: SOURCE,
    conclusions: [{
      conclusion: '双引证',
      citations: ['陈砚推开当铺的木门', { quote: '把账本翻到最后一页' }],
    }],
  });
  assert.equal(good.verdict, 'needs_human_review');
  assert.equal(good.conclusions[0].citations.length, 2);

  const mixed = evaluateReviewCitationGate({
    sourceText: SOURCE,
    conclusions: [{
      conclusion: '真假混引',
      citations: ['陈砚推开当铺的木门', '老人当场认了儿子'],
    }],
  });
  assert.equal(mixed.verdict, 'indeterminate');
  assert.equal(mixed.conclusions.length, 0);
  assert.equal(mixed.dropped[0].code, 'CITATION_NOT_FOUND');
});

test('11. multi-source: sourceId pins search, unknown source dropped', () => {
  const input = {
    sources: [
      { id: 'ch1', text: SOURCE },
      { id: 'ch2', text: '第二章里，玉佩被送去了京城。' },
    ],
    conclusions: [
      { conclusion: '一章引证', quote: '典当价三百两', sourceId: 'ch1' },
      { conclusion: '二章引证', quote: '玉佩被送去了京城', sourceId: 'ch2' },
      { conclusion: '无指定源自动匹配', quote: '玉佩被送去了京城' },
    ],
  };
  const result = evaluateReviewCitationGate(input);
  assert.equal(result.verdict, 'needs_human_review');
  assert.equal(result.conclusions[1].citations[0].sourceId, 'ch2');
  assert.equal(result.conclusions[2].citations[0].sourceId, 'ch2');
  assert.deepEqual(result.sources.map((s) => s.id), ['ch1', 'ch2']);

  // 引证在 ch2 却标注 ch1 -> 在 ch1 找不到，丢弃（不跨源替它找）
  const wrongSource = evaluateReviewCitationGate({
    sources: input.sources,
    conclusions: [{ conclusion: '标错源', quote: '玉佩被送去了京城', sourceId: 'ch1' }],
  });
  assert.equal(wrongSource.dropped[0].code, 'CITATION_NOT_FOUND');

  const unknown = evaluateReviewCitationGate({
    sources: input.sources,
    conclusions: [{ conclusion: '未知源', quote: '典当价三百两', sourceId: 'ch99' }],
  });
  assert.equal(unknown.verdict, 'indeterminate');
  assert.equal(unknown.dropped[0].code, 'CITATION_SOURCE_UNKNOWN');
});

test('12. claimed offsets must point at the quote', () => {
  const quote = '典当价三百两';
  const start = SOURCE.indexOf(quote);
  const good = evaluateReviewCitationGate({
    sourceText: SOURCE,
    conclusions: [{ conclusion: '偏移正确', quote, start, end: start + quote.length }],
  });
  assert.equal(good.verdict, 'needs_human_review');
  assert.equal(good.conclusions[0].citations[0].start, start);

  const bad = evaluateReviewCitationGate({
    sourceText: SOURCE,
    conclusions: [{ conclusion: '偏移造假', quote, start: 0, end: quote.length }],
  });
  assert.equal(bad.verdict, 'indeterminate');
  assert.equal(bad.dropped[0].code, 'CITATION_OFFSET_MISMATCH');
});

test('13. alias fields accepted: findings/claim/evidence object, sources map, options source', () => {
  const byFindings = evaluateReviewCitationGate({
    sources: { draft: SOURCE },
    findings: [{ claim: '开价', evidence: { quote: '典当价三百两', sourceId: 'draft' } }],
  });
  assert.equal(byFindings.verdict, 'needs_human_review');

  const byOptions = evaluateReviewCitationGate(
    { issues: [{ message: '开价', citation: '典当价三百两' }] },
    { sourceText: SOURCE },
  );
  assert.equal(byOptions.verdict, 'needs_human_review');
});

test('14. empty conclusion text dropped even with valid quote', () => {
  const result = evaluateReviewCitationGate({
    sourceText: SOURCE,
    conclusions: [{ conclusion: '   ', quote: '典当价三百两' }, { quote: '典当价三百两' }, null, 7],
  });
  assert.equal(result.verdict, 'indeterminate');
  assert.deepEqual(
    result.dropped.map((d) => d.code),
    ['CONCLUSION_TEXT_MISSING', 'CONCLUSION_TEXT_MISSING', 'CONCLUSION_TEXT_MISSING', 'CONCLUSION_TEXT_MISSING'],
  );
});

test('15. verifyVerbatimCitation unit behaviour', () => {
  const hit = verifyVerbatimCitation('典当价三百两', SOURCE);
  assert.equal(hit.ok, true);
  assert.equal(SOURCE.slice(hit.start, hit.end), '典当价三百两');
  assert.equal(hit.evidenceOnly, true);
  assert.equal(hit.approved, false);

  assert.equal(verifyVerbatimCitation('不存在的引文啊', SOURCE).code, 'CITATION_NOT_FOUND');
  assert.equal(verifyVerbatimCitation('', SOURCE).code, 'CITATION_MISSING');
  assert.equal(verifyVerbatimCitation(null, SOURCE).code, 'CITATION_INVALID');
  assert.equal(verifyVerbatimCitation('典当价三百两', '').code, 'SOURCE_MISSING');
  assert.equal(verifyVerbatimCitation('典当价三百两', null).code, 'SOURCE_MISSING');

  // 重复出现的引文计 occurrences，定位首处
  const repeated = verifyVerbatimCitation('陈砚没有接话', '陈砚没有接话。后来陈砚没有接话。');
  assert.equal(repeated.occurrences, 2);
  assert.equal(repeated.start, 0);
});

test('16. garbage inputs never throw and never mutate input', () => {
  const cyclic = { sourceText: SOURCE, conclusions: [{ conclusion: 'x', quote: '典当价三百两' }] };
  cyclic.self = cyclic;
  cyclic.conclusions[0].loop = cyclic;
  const snapshot = JSON.stringify({ s: cyclic.sourceText, c: cyclic.conclusions[0].conclusion });
  const result = evaluateReviewCitationGate(cyclic);
  assert.equal(result.verdict, 'needs_human_review');
  assert.equal(JSON.stringify({ s: cyclic.sourceText, c: cyclic.conclusions[0].conclusion }), snapshot);

  for (const garbage of [null, undefined, 0, true, [], [null], { conclusions: 'nope' }, { sourceText: 123, conclusions: [{}] }]) {
    const r = evaluateReviewCitationGate(garbage);
    assertEvidenceOnly(r);
    assert.equal(r.verdict, 'indeterminate');
  }
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.conclusions), true);
  assert.equal(Object.isFrozen(result.conclusions[0].citations[0]), true);
});
