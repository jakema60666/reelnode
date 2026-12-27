/**
 * ReelNode - tests/r64-source-novel.test.mjs
 * Comprehensive unit tests for P0-2 (sourceTrace.js) and P0-8 (novelIndex.js).
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createSourceSpan,
  normalizeSourceSpan,
  attachSourceSpan,
  validateSourceSpans,
  snapshotSceneBreakdown,
  diffSceneSnapshots,
  getShotSourceText,
  resolveShotSource,
  computeTextEdit,
  findAffectedShots,
  findAffectedShotsByTextChange,
  remapSourceSpansAfterEdit,
  extractDialogues,
  normalizeDialogueText,
  validateDialogueCorrespondence,
} from '../src/core/sourceTrace.js';

import {
  parseChapterHeadings,
  buildNovelIndex,
  createIndexCheckpoint,
  markChapterIndexed,
  getResumePoint,
  serializeCheckpoint,
  parseCheckpoint,
  indexChaptersResumable,
  createNovelBrief,
  createStoryEngine,
  buildEpisodeMap,
  createEpisodeMap,
  validateEpisodeMap,
  createForeshadowLedger,
  reconcileForeshadows,
  buildAgentTaskBrief,
  buildEpisodeTaskBrief,
  validateNovelPackage,
} from '../src/core/novelIndex.js';

const CH1 = '暴雨砸在旧仓库的铁皮顶上。林默推门进去，盯着桌上的黑色硬盘。林默：“谁动过这里？”黑暗里没人回应。苏晴低声说：“三分钟前锁刚被撬开。”';
const CH2 = '码头灯塔一明一灭。林默把硬盘塞进防水袋。他问道：“备份盘还在你手里吗？”苏晴点头：“在老地方。”';

// ---------------------------------------------------------------------------
// sourceTrace.js tests
// ---------------------------------------------------------------------------

test('createSourceSpan accepts valid number/string chapter and defaults version to null', () => {
  const s1 = createSourceSpan({ chapter: 1, start: 0, end: 13 });
  assert.deepEqual(s1, { chapter: 1, start: 0, end: 13, version: null });
  assert.equal(typeof s1.chapter, 'number');

  const s2 = createSourceSpan({ chapter: 'ch-02', start: 5, end: 20, version: 'v2' });
  assert.deepEqual(s2, { chapter: 'ch-02', start: 5, end: 20, version: 'v2' });
  assert.equal(typeof s2.chapter, 'string');

  const s3 = createSourceSpan({ chapter: 3, start: 1, end: 2, version: 7 });
  assert.equal(s3.version, 7);
});

test('createSourceSpan throws TypeError/RangeError on invalid inputs', () => {
  assert.throws(() => createSourceSpan(null), TypeError);
  assert.throws(() => createSourceSpan({ start: 0, end: 5 }), TypeError);
  assert.throws(() => createSourceSpan({ chapter: '  ', start: 0, end: 5 }), TypeError);
  assert.throws(() => createSourceSpan({ chapter: 1, start: 0.5, end: 5 }), TypeError);
  assert.throws(() => createSourceSpan({ chapter: 1, start: 0, end: '5' }), TypeError);
  assert.throws(() => createSourceSpan({ chapter: 1, start: -1, end: 5 }), RangeError);
  assert.throws(() => createSourceSpan({ chapter: 1, start: 5, end: 5 }), RangeError);
  assert.throws(() => createSourceSpan({ chapter: 1, start: 8, end: 5 }), RangeError);
});

test('normalizeSourceSpan returns copy for valid span and null without throwing for invalid', () => {
  const raw = { chapter: 2, start: 1, end: 9, version: 'v1' };
  const norm = normalizeSourceSpan(raw);
  assert.deepEqual(norm, raw);
  assert.notEqual(norm, raw);

  assert.equal(normalizeSourceSpan(undefined), null);
  assert.equal(normalizeSourceSpan({ chapter: 1, start: 5, end: 2 }), null);
  assert.equal(normalizeSourceSpan({ start: 0, end: 3 }), null);
  assert.equal(normalizeSourceSpan({ chapter: 1, start: -2, end: 3 }), null);
});

test('attachSourceSpan attaches normalized span without mutating original shot', () => {
  const original = { shotId: 'sh_1', visual: '林默推开仓库铁门' };
  const attached = attachSourceSpan(original, { chapter: 1, start: 0, end: 13, version: 'v1' });
  assert.equal(original.source_span, undefined);
  assert.deepEqual(attached.source_span, { chapter: 1, start: 0, end: 13, version: 'v1' });
  assert.equal(attached.shotId, 'sh_1');
  assert.equal(attached.visual, '林默推开仓库铁门');
});

test('validateSourceSpans detects missing span, out-of-bounds, version mismatch, and overlap warning', () => {
  const source = [{ chapter: 1, text: CH1, version: 'v2' }];
  const shots = [
    { shotId: 'ok_1', source_span: { chapter: 1, start: 0, end: 20, version: 'v2' } },
    { shotId: 'missing_2' },
    { shotId: 'oob_3', sourceSpan: { chapter: 1, start: 10, end: CH1.length + 5, version: 'v2' } },
    { shotId: 'ver_4', source_span: { chapter: 1, start: 20, end: 35, version: 'v1' } },
    { shotId: 'overlap_5', source_span: { chapter: 1, start: 15, end: 25, version: 'v2' } },
  ];

  const res = validateSourceSpans(shots, source);
  assert.equal(res.ok, false);
  assert.equal(res.blocked, true);
  assert.equal(res.checked, 5);
  assert.equal(res.missing, 1);

  assert.ok(res.issues.some((i) => i.shotId === 'missing_2' && i.category === 'missing_source_span' && i.severity === 'error'));
  assert.ok(res.issues.some((i) => i.shotId === 'oob_3' && i.category === 'span_out_of_bounds' && i.severity === 'error'));
  assert.ok(res.issues.some((i) => i.shotId === 'ver_4' && i.category === 'version_mismatch' && i.severity === 'error'));
  assert.ok(res.issues.some((i) => i.shotId === 'overlap_5' && i.category === 'span_overlap' && i.severity === 'warning'));

  // Disabling overlap warnings leaves only errors
  const noOverlap = validateSourceSpans(shots, source, { allowOverlap: true });
  assert.ok(!noOverlap.issues.some((i) => i.category === 'span_overlap'));
});

test('validateSourceSpans supports clean non-overlapping adjacent spans', () => {
  const source = { 1: { text: CH1, version: 'v1' } };
  const shots = [
    { shotId: 'a', source_span: { chapter: 1, start: 0, end: 13, version: 'v1' } },
    { shotId: 'b', source_span: { chapter: 1, start: 13, end: 28, version: 'v1' } },
  ];
  const res = validateSourceSpans(shots, source);
  assert.equal(res.ok, true);
  assert.equal(res.blocked, false);
  assert.equal(res.issues.length, 0);
});

test('snapshotSceneBreakdown deep-freezes snapshot and yields stable sensitive checksum', () => {
  const scenes = [
    {
      sceneId: 'sc_1',
      sceneNumber: 1,
      source_span: { chapter: 1, start: 0, end: 40, version: 'v1' },
      shots: [{ shotId: 'sh_1', source_span: { chapter: 1, start: 0, end: 13, version: 'v1' } }],
    },
  ];

  const snap1 = snapshotSceneBreakdown({ version: 'v1', chapter: 1, scenes, createdAt: '2026-01-01T00:00:00Z' });
  const snap2 = snapshotSceneBreakdown(scenes, { version: 'v1', chapter: 1, createdAt: '2026-01-02T00:00:00Z' });
  assert.equal(snap1.checksum, snap2.checksum);
  assert.equal(snap1.sceneCount, 1);
  assert.equal(snap1.shotCount, 1);
  assert.equal(Object.isFrozen(snap1), true);
  assert.equal(Object.isFrozen(snap1.scenes), true);
  assert.equal(Object.isFrozen(snap1.scenes[0]), true);
  assert.equal(Object.isFrozen(snap1.scenes[0].shots[0].source_span), true);
  assert.throws(() => { snap1.version = 'v99'; }, TypeError);

  const alteredScenes = [{ ...scenes[0], source_span: { chapter: 1, start: 0, end: 41, version: 'v1' } }];
  const snap3 = snapshotSceneBreakdown({ version: 'v1', chapter: 1, scenes: alteredScenes });
  assert.notEqual(snap1.checksum, snap3.checksum);
});

test('diffSceneSnapshots reports added, removed, changed, and unchanged scenes', () => {
  const before = snapshotSceneBreakdown({
    version: 'v1',
    scenes: [
      { sceneId: 'sc_1', sceneNumber: 1, source_span: { chapter: 1, start: 0, end: 20, version: 'v1' }, shots: [] },
      { sceneId: 'sc_2', sceneNumber: 2, source_span: { chapter: 1, start: 20, end: 40, version: 'v1' }, shots: [] },
      { sceneId: 'sc_3', sceneNumber: 3, source_span: { chapter: 1, start: 40, end: 60, version: 'v1' }, shots: [] },
    ],
  });
  const after = snapshotSceneBreakdown({
    version: 'v2',
    scenes: [
      { sceneId: 'sc_1', sceneNumber: 1, source_span: { chapter: 1, start: 0, end: 20, version: 'v1' }, shots: [] },
      { sceneId: 'sc_2', sceneNumber: 2, source_span: { chapter: 1, start: 20, end: 45, version: 'v2' }, shots: [{ shotId: 'sh_9', source_span: { chapter: 1, start: 20, end: 30, version: 'v2' } }] },
      { sceneId: 'sc_4', sceneNumber: 4, source_span: { chapter: 1, start: 60, end: 80, version: 'v2' }, shots: [] },
    ],
  });

  const diff = diffSceneSnapshots(before, after);
  assert.deepEqual(diff.unchanged, ['sc_1']);
  assert.deepEqual(diff.removed, ['sc_3']);
  assert.deepEqual(diff.added, ['sc_4']);
  assert.equal(diff.changed.length, 1);
  assert.equal(diff.changed[0].sceneId, 'sc_2');
  assert.deepEqual(diff.changed[0].fields.sort(), ['shots', 'source_span']);
});

test('getShotSourceText and resolveShotSource support string, array, Map, plain object, and missing chapter', () => {
  const shot = { shotId: 's1', source_span: { chapter: 1, start: 0, end: 13, version: 'v1' } };
  const expected = CH1.slice(0, 13);

  const rStr = getShotSourceText(shot, CH1);
  assert.equal(rStr.ok, true);
  assert.equal(rStr.text, expected);
  assert.equal(resolveShotSource, getShotSourceText);

  const rArr = getShotSourceText(shot, [{ chapter: 1, content: CH1, version: 'v1' }]);
  assert.equal(rArr.ok, true);
  assert.equal(rArr.text, expected);

  const rMap = getShotSourceText(shot, new Map([[1, { text: CH1, version: 'v1' }]]));
  assert.equal(rMap.ok, true);
  assert.equal(rMap.text, expected);

  const rObj = getShotSourceText(shot, { chapters: { 1: CH1 } });
  assert.equal(rObj.ok, true);
  assert.equal(rObj.text, expected);

  const rMissing = getShotSourceText({ shotId: 's2', source_span: { chapter: 9, start: 0, end: 5 } }, CH1);
  assert.equal(rMissing.ok, false);
  assert.equal(rMissing.text, '');
  assert.match(rMissing.error, /not found/i);

  const rOob = getShotSourceText({ shotId: 's3', source_span: { chapter: 1, start: 0, end: 9999 } }, CH1);
  assert.equal(rOob.ok, false);
  assert.equal(rOob.text, '');
  assert.match(rOob.error, /exceeds/i);
});

test('computeTextEdit computes minimal edit for replacement, insertion, and identical texts', () => {
  const replace = computeTextEdit('林默拿起黑色硬盘', '林默放下银色硬盘');
  assert.equal(replace.start, 2);
  assert.equal(replace.removed, '拿起黑');
  assert.equal(replace.inserted, '放下银');
  assert.equal(replace.delta, 0);

  const insert = computeTextEdit('仓库铁门', '仓库生锈铁门');
  assert.equal(insert.start, 2);
  assert.equal(insert.endOld, 2);
  assert.equal(insert.endNew, 4);
  assert.equal(insert.removed, '');
  assert.equal(insert.inserted, '生锈');
  assert.equal(insert.delta, 2);

  const same = computeTextEdit('旧仓库', '旧仓库');
  assert.deepEqual(same, { start: 3, endOld: 3, endNew: 3, removed: '', inserted: '', delta: 0 });
});

test('findAffectedShots classifies overlap, shifted, unaffected cross-chapter, and insertion boundaries', () => {
  const shots = [
    { shotId: 'before', source_span: { chapter: 1, start: 0, end: 10, version: 'v1' } },
    { shotId: 'inside', source_span: { chapter: 1, start: 10, end: 25, version: 'v1' } },
    { shotId: 'after', source_span: { chapter: 1, start: 30, end: 40, version: 'v1' } },
    { shotId: 'other_ch', source_span: { chapter: 2, start: 0, end: 40, version: 'v1' } },
  ];

  // Pure insertion strictly inside `inside` (at 15), before `after`
  const affectedInsert = findAffectedShots(shots, { chapter: 1, start: 15, end: 15, delta: 4, newVersion: 'v2' });
  assert.equal(affectedInsert.length, 2);
  assert.equal(affectedInsert[0].shotId, 'inside');
  assert.equal(affectedInsert[0].reason, 'overlap');
  assert.equal(affectedInsert[0].stale, true);
  assert.equal(affectedInsert[0].suggestedSpan, null);
  assert.equal(affectedInsert[1].shotId, 'after');
  assert.equal(affectedInsert[1].reason, 'shifted');
  assert.equal(affectedInsert[1].stale, false);
  assert.deepEqual(affectedInsert[1].suggestedSpan, { chapter: 1, start: 34, end: 44, version: 'v2' });

  // Pure insertion right before `inside.start` (index 10) shifts `inside` and `after`
  const atBoundary = findAffectedShots(shots, { chapter: 1, start: 10, end: 10, delta: 3, newVersion: 'v2' });
  assert.deepEqual(atBoundary.map((x) => [x.shotId, x.reason]), [
    ['inside', 'shifted'],
    ['after', 'shifted'],
  ]);
});

test('findAffectedShotsByTextChange traces real Chinese chapter edits', () => {
  const oldText = '夜雨降临仓库。林默推门而入。硬盘放在桌角。';
  const newText = '暴雨骤然降临破旧仓库。林默推门而入。硬盘放在桌角。';
  const s1Start = oldText.indexOf('林默推门而入。');
  const s2Start = oldText.indexOf('硬盘放在桌角。');
  const shots = [
    { shotId: 'sh_1', source_span: { chapter: 1, start: 0, end: s1Start, version: 'v1' } },
    { shotId: 'sh_2', source_span: { chapter: 1, start: s1Start, end: s2Start, version: 'v1' } },
    { shotId: 'sh_3', source_span: { chapter: 1, start: s2Start, end: oldText.length, version: 'v1' } },
  ];

  const affected = findAffectedShotsByTextChange(shots, 1, oldText, newText, { newVersion: 'v2' });
  assert.equal(affected.find((a) => a.shotId === 'sh_1').reason, 'overlap');
  const sh2 = affected.find((a) => a.shotId === 'sh_2');
  assert.equal(sh2.reason, 'shifted');
  assert.equal(newText.slice(sh2.suggestedSpan.start, sh2.suggestedSpan.end), '林默推门而入。');
});

test('remapSourceSpansAfterEdit shifts spans, marks overlaps stale, and does not mutate input', () => {
  const shots = [
    { shotId: 'sh_a', source_span: { chapter: 1, start: 5, end: 15, version: 'v1' } },
    { shotId: 'sh_b', source_span: { chapter: 1, start: 20, end: 30, version: 'v1' } },
    { shotId: 'sh_c', source_span: { chapter: 2, start: 20, end: 30, version: 'v1' } },
  ];
  const snapshot = structuredClone(shots);

  const remapped = remapSourceSpansAfterEdit(shots, { chapter: 1, start: 8, end: 12, delta: 5, newVersion: 'v2' });
  assert.deepEqual(shots, snapshot);
  assert.equal(remapped[0].stale, true);
  assert.deepEqual(remapped[0].source_span, { chapter: 1, start: 5, end: 15, version: 'v1' });
  assert.equal(remapped[1].stale, undefined);
  assert.deepEqual(remapped[1].source_span, { chapter: 1, start: 25, end: 35, version: 'v2' });
  assert.deepEqual(remapped[2].source_span, { chapter: 2, start: 20, end: 30, version: 'v1' });
});

test('extractDialogues captures Chinese quotes with speaker and without speaker', () => {
  const text = '林默：“谁动过这里？”一阵冷风吹过。「快把灯关掉！」苏晴低声喊道：“门外有人！”';
  const items = extractDialogues(text);
  assert.equal(items.length, 3);
  assert.equal(items[0].speaker, '林默');
  assert.equal(items[0].text, '谁动过这里？');
  assert.equal(text.slice(items[0].start, items[0].end), items[0].text);
  assert.equal(items[1].speaker, '');
  assert.equal(items[1].text, '快把灯关掉！');
  assert.equal(items[2].speaker, '苏晴');
  assert.equal(items[2].text, '门外有人！');
});

test('normalizeDialogueText strips speaker prefix, quotes, spaces, and punctuation', () => {
  assert.equal(
    normalizeDialogueText('林默：“谁动过 这里？！”'),
    normalizeDialogueText('谁动过这里'),
  );
  assert.equal(
    normalizeDialogueText('苏晴低声说：「三分钟前，锁刚被撬开。」'),
    '三分钟前锁刚被撬开',
  );
});

test('validateDialogueCorrespondence passes exact matches and catches rewrite, missing, order, and missing span', () => {
  const source = [{ chapter: 1, text: CH1, version: 'v1' }];
  const okShots = [
    {
      shotId: 'sh_ok',
      source_span: { chapter: 1, start: 0, end: CH1.length, version: 'v1' },
      dialogues: [
        { speaker: '林默', text: '谁动过这里？' },
        '苏晴：“三分钟前锁刚被撬开。”',
      ],
    },
  ];
  const okRes = validateDialogueCorrespondence(okShots, source);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.blocked, false);
  assert.equal(okRes.coverage, 1);
  assert.equal(okRes.matched.length, 2);
  assert.equal(okRes.orphan.length, 0);
  assert.equal(okRes.missing.length, 0);

  // Rewritten line -> blocked error
  const rewriteRes = validateDialogueCorrespondence([
    {
      shotId: 'sh_rw',
      source_span: { chapter: 1, start: 0, end: CH1.length, version: 'v1' },
      dialogues: ['林默：“是谁偷走了硬盘？”', '苏晴：“三分钟前锁刚被撬开。”'],
    },
  ], source);
  assert.equal(rewriteRes.ok, false);
  assert.equal(rewriteRes.blocked, true);
  assert.equal(rewriteRes.orphan.length, 1);
  assert.equal(rewriteRes.coverage, 0.5);
  assert.ok(rewriteRes.issues.some((i) => i.category === 'dialogue_mismatch' && i.severity === 'error'));

  // Missing source line -> warning by default
  const missingRes = validateDialogueCorrespondence([
    {
      shotId: 'sh_ms',
      source_span: { chapter: 1, start: 0, end: CH1.length, version: 'v1' },
      dialogues: ['林默：“谁动过这里？”'],
    },
  ], source);
  assert.equal(missingRes.ok, true);
  assert.equal(missingRes.missing.length, 1);
  assert.ok(missingRes.issues.some((i) => i.category === 'dialogue_missing' && i.severity === 'warning'));

  // Reversed order -> warning
  const orderRes = validateDialogueCorrespondence([
    {
      shotId: 'sh_ord',
      source_span: { chapter: 1, start: 0, end: CH1.length, version: 'v1' },
      dialogues: ['苏晴：“三分钟前锁刚被撬开。”', '林默：“谁动过这里？”'],
    },
  ], source);
  assert.equal(orderRes.ok, true);
  assert.ok(orderRes.issues.some((i) => i.category === 'dialogue_order_mismatch' && i.severity === 'warning'));

  // Missing source_span -> warning, skipped
  const noSpanRes = validateDialogueCorrespondence([
    { shotId: 'sh_nospan', dialogues: ['林默：“谁动过这里？”'] },
  ], source);
  assert.equal(noSpanRes.ok, true);
  assert.ok(noSpanRes.issues.some((i) => i.category === 'missing_source_span' && i.severity === 'warning'));
});

// ---------------------------------------------------------------------------
// novelIndex.js tests
// ---------------------------------------------------------------------------

test('parseChapterHeadings parses Arabic and Chinese numerals including compound numbers', () => {
  const novel = [
    '第一章 仓库暴雨',
    '林默打开铁门。',
    '第十章 暗流',
    '旧硬盘出现。',
    '第十二章 反转',
    '苏晴失联。',
    '第二十章 码头',
    '灯塔熄灭。',
    '第一百零三章 真相',
    '一切揭晓。',
    '第一百一十章 尾声',
    '天色微亮。',
    'Chapter 111 Aftermath',
    'Rain stops.',
  ].join('\n');

  const headings = parseChapterHeadings(novel);
  assert.deepEqual(headings.map((h) => h.chapter), [1, 10, 12, 20, 103, 110, 111]);
  assert.equal(headings[0].title, '仓库暴雨');
  assert.equal(headings[4].title, '真相');
  assert.equal(headings[0].end, headings[1].start);
  assert.equal(headings[headings.length - 1].end, novel.length);
  assert.deepEqual(parseChapterHeadings('这里没有章节标题，只有普通正文。'), []);
});

test('buildNovelIndex wraps headingless text as chapter 1', () => {
  const idx = buildNovelIndex(CH1, { version: 3 });
  assert.equal(idx.version, 3);
  assert.equal(idx.totalChapters, 1);
  assert.equal(idx.chapters[0].chapter, 1);
  assert.equal(idx.chapters[0].charCount, CH1.length);
  assert.equal(idx.chapters[0].dialogueCount, 2);
  assert.equal(idx.warnings.length, 0);
});

test('buildNovelIndex accepts chapter arrays and exposes duplicate/gap warnings', () => {
  const idx = buildNovelIndex([
    { chapter: 1, title: '起', text: '林默到达仓库。' },
    { chapter: 1, title: '重复', text: '另一段重复。' },
    { chapter: 3, title: '跳号', text: '硬盘已转移。' },
  ]);
  assert.equal(idx.totalChapters, 3);
  assert.ok(idx.warnings.some((w) => w.category === 'duplicate_chapter'));
  assert.ok(idx.warnings.some((w) => w.category === 'chapter_gap'));
});

test('checkpoint markChapterIndexed is idempotent, advances nextChapter, and never mutates', () => {
  const cp0 = createIndexCheckpoint(3, { version: 'v1', now: '2026-01-01T00:00:00Z' });
  assert.equal(cp0.status, 'pending');
  assert.equal(cp0.nextChapter, 1);

  const cp1 = markChapterIndexed(cp0, 1, { now: '2026-01-01T00:01:00Z' });
  assert.deepEqual(cp0.completed, []);
  assert.deepEqual(cp1.completed, [1]);
  assert.equal(cp1.nextChapter, 2);
  assert.equal(cp1.status, 'in_progress');

  // Idempotent repeat
  const cp1Again = markChapterIndexed(cp1, 1);
  assert.deepEqual(cp1Again.completed, [1]);
  assert.equal(cp1Again.nextChapter, 2);

  const cpDone = markChapterIndexed(markChapterIndexed(cp1, 3), 2);
  assert.deepEqual(cpDone.completed, [1, 2, 3]);
  assert.equal(cpDone.nextChapter, null);
  assert.equal(cpDone.status, 'complete');

  const resume = getResumePoint(cp1);
  assert.deepEqual(resume.remaining, [2, 3]);
  assert.equal(resume.done, false);
  assert.equal(resume.progress, 0.3333);
});

test('serializeCheckpoint and parseCheckpoint round-trip cleanly and reject invalid input', () => {
  const cp = markChapterIndexed(createIndexCheckpoint([10, 11, 12], { now: null }), 11);
  const raw = serializeCheckpoint(cp);
  const parsed = parseCheckpoint(raw);
  assert.deepEqual(parsed, cp);

  assert.throws(() => parseCheckpoint('not-json'), TypeError);
  assert.throws(() => parseCheckpoint('{}'), TypeError);
  assert.throws(() => parseCheckpoint('{"version":1,"totalChapters":2,"chapters":[1,2],"completed":[],"status":"bad"}'), TypeError);
});

test('indexChaptersResumable across batches + serialize/parse equals full buildNovelIndex', () => {
  const chapters = [
    { chapter: 1, title: '仓库', text: CH1 },
    { chapter: 2, title: '码头', text: CH2 },
    { chapter: 3, title: '暗室', text: '林默打开硬盘：“真相在这里。”' },
    { chapter: 4, title: '黎明', text: '雨停了，仓库恢复寂静。' },
  ];

  const full = buildNovelIndex(chapters, { version: 2 });

  const batch1 = indexChaptersResumable(chapters, { batchSize: 2, version: 2, now: 'T1' });
  assert.equal(batch1.done, false);
  assert.deepEqual(batch1.processed, [1, 2]);

  const saved = parseCheckpoint(serializeCheckpoint(batch1.checkpoint));
  const batch2 = indexChaptersResumable(chapters, { checkpoint: saved, batchSize: 2, version: 2, now: 'T2' });
  assert.equal(batch2.done, true);
  assert.deepEqual(batch2.processed, [3, 4]);

  assert.deepEqual([...batch1.entries, ...batch2.entries], full.chapters);
});

test('createNovelBrief and createStoryEngine report missing required fields', () => {
  const badBrief = createNovelBrief({ author: '无名' });
  assert.equal(badBrief.ok, false);
  assert.deepEqual(badBrief.issues.map((i) => i.field).sort(), ['logline', 'title']);

  const okBrief = createNovelBrief({ title: '暴雨仓库', logline: '林默追查失踪硬盘揭开码头秘密。', themes: '悬疑，友情' });
  assert.equal(okBrief.ok, true);
  assert.deepEqual(okBrief.brief.themes, ['悬疑', '友情']);

  const badEngine = createStoryEngine({ premise: '一盘丢失的硬盘' });
  assert.equal(badEngine.ok, false);
  assert.deepEqual(badEngine.issues.map((i) => i.field).sort(), ['obstacle', 'payoff', 'protagonistGoal']);
});

test('buildEpisodeMap covers all chapters without overlap or omission', () => {
  const idx = buildNovelIndex([
    { chapter: 1, title: '一', text: '甲乙丙' },
    { chapter: 2, title: '二', text: '丁戊' },
    { chapter: 3, title: '三', text: '己庚辛' },
    { chapter: 4, title: '四', text: '壬癸' },
    { chapter: 5, title: '五', text: '子丑' },
  ]);

  const mapByPer = buildEpisodeMap(idx, { chaptersPerEpisode: 2 });
  assert.equal(mapByPer.totalEpisodes, 3);
  assert.deepEqual(mapByPer.episodes.map((e) => e.chapters), [[1, 2], [3, 4], [5]]);
  assert.equal(mapByPer.episodes[0].charCount, 5);

  const mapByCount = buildEpisodeMap(idx, { episodeCount: 2 });
  assert.equal(mapByCount.totalEpisodes, 2);
  assert.deepEqual(mapByCount.episodes.map((e) => e.chapters), [[1, 2, 3], [4, 5]]);
});

test('validateEpisodeMap detects overlap, unassigned chapter, gap, invalid range, empty episode, and missing hook', () => {
  const idx = buildNovelIndex([
    { chapter: 1, text: 'a' },
    { chapter: 2, text: 'b' },
    { chapter: 3, text: 'c' },
    { chapter: 4, text: 'd' },
  ]);
  const badMap = createEpisodeMap([
    { episode: 1, chapters: [1, 2], chapterStart: 2, chapterEnd: 1, hook: '' },
    { episode: 3, chapters: [2], hook: '有钩子' },
    { episode: 4, chapters: [], hook: '空集' },
  ]);

  const res = validateEpisodeMap(badMap, idx);
  assert.equal(res.ok, false);
  assert.equal(res.blocked, true);
  assert.ok(res.issues.some((i) => i.category === 'chapter_overlap'));
  assert.ok(res.issues.some((i) => i.category === 'unassigned_chapter'));
  assert.ok(res.issues.some((i) => i.category === 'episode_gap'));
  assert.ok(res.issues.some((i) => i.category === 'invalid_chapter_range'));
  assert.ok(res.issues.some((i) => i.category === 'empty_episode'));
  assert.ok(res.issues.some((i) => i.category === 'missing_hook' && i.severity === 'warning'));
});

test('reconcileForeshadows catches payoff<plant, duplicate id, paid_off without payoff, and overdue items', () => {
  const ledger = createForeshadowLedger([
    { id: 'f_ok', title: '撬痕', plantedEpisode: 1, payoffEpisode: 3 },
    { id: 'f_ok', title: '重复', plantedEpisode: 1, payoffEpisode: 2 },
    { id: 'f_rev', title: '倒置', plantedEpisode: 4, payoffEpisode: 2 },
    { id: 'f_bad_status', title: '矛盾', plantedEpisode: 1, status: 'paid_off' },
    { id: 'f_open', title: '悬而未决', plantedEpisode: 2 },
    { id: 'f_late', title: '越界回收', plantedEpisode: 1, payoffEpisode: 9 },
  ]);

  const res = reconcileForeshadows(ledger, { totalEpisodes: 5 });
  assert.equal(res.ok, false);
  assert.equal(res.blocked, true);
  assert.ok(res.issues.some((i) => i.category === 'duplicate_foreshadow_id'));
  assert.ok(res.issues.some((i) => i.category === 'payoff_before_plant'));
  assert.ok(res.issues.some((i) => i.category === 'status_payoff_mismatch' && i.severity === 'error'));
  assert.ok(res.overdue.includes('f_open'));
  assert.ok(res.overdue.includes('f_late'));
  assert.ok(res.open.includes('f_open'));
  assert.ok(res.paidOff.includes('f_ok'));
});

test('buildAgentTaskBrief renders required sections and episode-scoped foreshadows', () => {
  assert.equal(buildEpisodeTaskBrief, buildAgentTaskBrief);
  assert.throws(() => buildAgentTaskBrief({ episode: { episode: 1 } }), TypeError);
  assert.throws(() => buildAgentTaskBrief({ brief: { title: 't', logline: 'l' } }), TypeError);

  const brief = createNovelBrief({ title: '暴雨仓库', logline: '追查被调包的黑色硬盘' }).brief;
  const engine = createStoryEngine({ protagonistGoal: '找到原盘', obstacle: '码头封锁', payoff: '当场揭穿内鬼' }).engine;
  const episode = { episode: 2, title: '夜探码头', chapters: [2, 3], chapterStart: 2, chapterEnd: 3, hook: '灯塔突然熄灭' };
  const foreshadows = createForeshadowLedger([
    { id: 'fs_1', title: '备用钥匙', plantedEpisode: 1, payoffEpisode: 2 },
    { id: 'fs_2', title: '潮汐时刻表', plantedEpisode: 2, payoffEpisode: 4 },
    { id: 'fs_3', title: '无关伏笔', plantedEpisode: 5, payoffEpisode: 6 },
  ]);

  const md = buildAgentTaskBrief({ brief, engine, episode, foreshadows });
  assert.match(md, /第 2 集：夜探码头/);
  assert.match(md, /暴雨仓库/);
  assert.match(md, /追查被调包的黑色硬盘/);
  assert.match(md, /找到原盘/);
  assert.match(md, /码头封锁/);
  assert.match(md, /当场揭穿内鬼/);
  assert.match(md, /第 2 章 — 第 3 章/);
  assert.match(md, /fs_2.*潮汐时刻表/);
  assert.match(md, /fs_1.*备用钥匙/);
  assert.doesNotMatch(md, /fs_3/);
  assert.match(md, /source_span/);
  assert.match(md, /snapshotSceneBreakdown/);
  assert.match(md, /findAffectedShots/);
  assert.match(md, /checkpoint/i);
});

test('validateNovelPackage aggregates issues across all layers with source tags', () => {
  const res = validateNovelPackage({
    brief: { title: '暴雨仓库' }, // missing logline
    engine: { protagonistGoal: '追回硬盘' }, // missing obstacle & payoff
    episodeMap: [{ episode: 1, chapters: [1], hook: '' }], // missing hook warning
    foreshadows: [{ id: 'f1', plantedEpisode: 3, payoffEpisode: 1 }], // payoff<plant error
  });

  assert.equal(res.ok, false);
  assert.equal(res.blocked, true);
  assert.ok(res.issues.some((i) => i.source === 'brief' && i.field === 'logline'));
  assert.ok(res.issues.some((i) => i.source === 'engine' && i.field === 'obstacle'));
  assert.ok(res.issues.some((i) => i.source === 'episodeMap' && i.category === 'missing_hook'));
  assert.ok(res.issues.some((i) => i.source === 'foreshadows' && i.category === 'payoff_before_plant'));
});

test('findAffectedShots does not emit version-only entries for positionally unaffected shots', () => {
  const shots = [
    { shotId: 'early', source_span: { chapter: 1, start: 0, end: 10, version: 'v1' } },
    { shotId: 'other', source_span: { chapter: 2, start: 0, end: 10, version: 'v1' } },
  ];
  const affected = findAffectedShots(shots, { chapter: 1, start: 20, end: 25, delta: 3, newVersion: 'v2' });
  assert.deepEqual(affected, []);
});

test('validateDialogueCorrespondence supports strictMissing and shot.dialogue / shot.lines shapes', () => {
  const source = { 1: { text: CH1, version: 'v1' } };
  const strictRes = validateDialogueCorrespondence([
    { shotId: 's_strict', source_span: { chapter: 1, start: 0, end: CH1.length, version: 'v1' }, dialogue: '林默：“谁动过这里？”' },
  ], source, { strictMissing: true });
  assert.equal(strictRes.ok, false);
  assert.equal(strictRes.blocked, true);
  assert.ok(strictRes.issues.some((i) => i.category === 'dialogue_missing' && i.severity === 'error'));

  const linesRes = validateDialogueCorrespondence([
    {
      shotId: 's_lines',
      source_span: { chapter: 1, start: 0, end: CH1.length, version: 'v1' },
      lines: [
        { speaker: '林默', text: '谁动过这里？' },
        { speaker: '苏晴', line: '三分钟前锁刚被撬开。' },
      ],
    },
  ], source);
  assert.equal(linesRes.ok, true);
  assert.equal(linesRes.coverage, 1);
  assert.equal(linesRes.matched.length, 2);
});

test('reconcileForeshadows reports payoff_without_plant and honors strictOverdue', () => {
  const res = reconcileForeshadows([
    { id: 'f_orphan', payoffEpisode: 2 },
    { id: 'f_open', plantedEpisode: 1 },
  ], { totalEpisodes: 3, strictOverdue: true });
  assert.equal(res.ok, false);
  assert.ok(res.issues.some((i) => i.category === 'payoff_without_plant' && i.severity === 'error'));
  assert.ok(res.issues.some((i) => i.category === 'foreshadow_overdue' && i.severity === 'error'));
});

test('parseChapterHeadings handles 卷/回 headings and optional leading indentation', () => {
  const text = '  第一回 雨夜来客\n内容一。\n第二卷 码头迷局\n内容二。';
  const headings = parseChapterHeadings(text);
  assert.deepEqual(headings.map((h) => [h.chapter, h.title]), [
    [1, '雨夜来客'],
    [2, '码头迷局'],
  ]);
  assert.equal(headings[0].start, 0);
  assert.equal(headings[0].end, headings[1].start);
  assert.equal(headings[1].end, text.length);
});

test('core modules have zero imports and contain no Date.now or Math.random', async () => {
  const { readFile } = await import('node:fs/promises');
  for (const rel of ['../src/core/sourceTrace.js', '../src/core/novelIndex.js']) {
    const src = await readFile(new URL(rel, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /^\s*import\s+/m);
    assert.doesNotMatch(src, /\bDate\.now\b/);
    assert.doesNotMatch(src, /\bMath\.random\b/);
  }
});
