import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SEMANTIC_CHECK_KINDS,
  SEMANTIC_CHECKS,
  createSemanticCheckTask,
  createSemanticCheckTasks,
  runSemanticChecks,
  validateSemanticCheckReport,
  applySemanticCheckReport,
} from '../src/core/semanticCheckCards.js';

import {
  FIVE_DOC_TYPES,
  canvasToFiveDocs,
  fiveDocsToCanvas,
  crossDocCheck,
  stableDocItemId,
} from '../src/core/fiveDocSync.js';

import {
  GATE_LEVELS,
  classifyGateIssue,
  gradeGateIssues,
  evaluateShotGate,
} from '../src/core/gateGrading.js';

import {
  DESIGN_CARD_TYPES,
  DESIGN_CARD_SPECS,
  createDesignCard,
  validateDesignCard,
  compileDesignCards,
  recordCompileDestinations,
  updateDesignCard,
  setDesignFieldStatus,
  getStaleShots,
} from '../src/core/designCards.js';

/* ================= 1. semanticCheckCards ================= */

const shotOk = {
  id: 'shot_1', sceneId: 'scene_cafe', order: 0,
  prompt: '林墨穿藏青风衣站在吧台前，手握铜钥匙',
  camera: '中景缓推', lighting: '暖黄侧光',
  dialogue: '你来了。',
  characters: [{ id: 'char_lin', wardrobe: '藏青风衣', lockedWardrobe: '藏青风衣' }],
  props: [{ id: 'prop_key', required: true, present: true }],
};

test('semantic: check_pre/check_post task kinds with fixed 6 checks', () => {
  assert.deepEqual([...SEMANTIC_CHECK_KINDS], ['check_pre', 'check_post']);
  assert.equal(SEMANTIC_CHECKS.length, 6);
  assert.equal(SEMANTIC_CHECKS[0].code, 'P01');
  assert.equal(SEMANTIC_CHECKS[5].code, 'R06');
  const [pre, post] = createSemanticCheckTasks({ shots: [shotOk] });
  assert.equal(pre.kind, 'check_pre');
  assert.equal(post.kind, 'check_post');
  assert.equal(pre.checks.length, 6);
  assert.ok(pre.checks.every((c) => c.status === 'pending'));
  assert.equal(pre.expectedReport.results.length, 6);
  assert.throws(() => createSemanticCheckTask({ kind: 'check_mid' }), TypeError);
});

test('semantic: deleting locked wardrobe reports P01 problem located at shot', () => {
  const edited = {
    ...shotOk,
    prompt: '林墨站在吧台前，手握铜钥匙', // 锁定服装被删
    characters: [{ id: 'char_lin', lockedWardrobe: '藏青风衣' }],
  };
  const result = runSemanticChecks({ kind: 'check_pre', shots: [edited] });
  assert.equal(result.ok, false);
  const p01 = result.issues.find((i) => i.code === 'P01');
  assert.ok(p01);
  assert.equal(p01.shotId, 'shot_1');
  assert.equal(p01.characterId, 'char_lin');
  assert.equal(p01.expected, '藏青风衣');
  assert.equal(result.results.find((r) => r.code === 'P01').status, 'fail');
});

test('semantic: locked wardrobe present passes P01 (input-level lock too)', () => {
  const result = runSemanticChecks({
    kind: 'check_post',
    shots: [shotOk],
    locks: [{ shotId: 'shot_1', characterId: 'char_lin', wardrobe: '藏青风衣' }],
  });
  assert.equal(result.results.find((r) => r.code === 'P01').status, 'pass');
  assert.equal(result.ok, true);
});

test('semantic: prop disappearance R06 locates the shot where it vanished', () => {
  const shot2 = {
    id: 'shot_2', sceneId: 'scene_cafe', order: 1,
    prompt: '林墨转身看向门口', camera: '近景', lighting: '暖黄侧光',
    dialogue: '谁？',
    characters: [{ id: 'char_lin', wardrobe: '藏青风衣', lockedWardrobe: '藏青风衣' }],
    props: [{ id: 'prop_cup', present: true }], // 铜钥匙无故消失
  };
  const result = runSemanticChecks({ kind: 'check_post', shots: [shotOk, shot2] });
  const r06 = result.issues.find((i) => i.code === 'R06');
  assert.ok(r06);
  assert.equal(r06.shotId, 'shot_2');
  assert.equal(r06.previousShotId, 'shot_1');
  assert.equal(r06.propId, 'prop_key');
  assert.equal(result.ok, false);
});

test('semantic: prop exit explained or scene change does not false-alarm R06', () => {
  const shot2 = {
    id: 'shot_2', sceneId: 'scene_cafe', order: 1,
    prompt: '林墨把铜钥匙放下', camera: '近景', lighting: '暖黄',
    characters: [{ id: 'char_lin', wardrobe: '藏青风衣', lockedWardrobe: '藏青风衣' }],
    props: [],
    removedProps: ['prop_key'],
  };
  const result = runSemanticChecks({ kind: 'check_post', shots: [shotOk, shot2] });
  assert.equal(result.issues.filter((i) => i.code === 'R06').length, 0);
});

test('semantic: agent report validation accepts a complete structured report', () => {
  const task = createSemanticCheckTask({ kind: 'check_pre', shots: [shotOk] });
  const report = {
    taskId: task.id,
    kind: 'check_pre',
    results: SEMANTIC_CHECKS.map((c) => ({
      code: c.code, status: 'pass', evidence: '已逐项核对', issues: [],
    })),
  };
  const validation = validateSemanticCheckReport(report, task);
  assert.equal(validation.ok, true);
  assert.deepEqual(validation.errors, []);
  const applied = applySemanticCheckReport(task, report);
  assert.equal(applied.ok, true);
  assert.equal(applied.card.status, 'passed');
  assert.ok(applied.card.checks.every((c) => c.status === 'pass'));
});

test('semantic: agent report validation rejects missing/duplicate/unlocated items per path', () => {
  const task = createSemanticCheckTask({ kind: 'check_post', shots: [shotOk] });
  const bad = {
    taskId: 'wrong_task',
    kind: 'check_pre',
    results: [
      { code: 'P01', status: 'fail', evidence: '', issues: [] },
      { code: 'P01', status: 'pass', evidence: 'x', issues: [] },
      {
        code: 'R06', status: 'fail', evidence: '道具不见了',
        issues: [{ code: 'R06', severity: 'error', message: '消失' }], // 缺 shotId
      },
      { code: 'X99', status: 'pass', evidence: 'x', issues: [] },
    ],
  };
  const validation = validateSemanticCheckReport(bad, task);
  assert.equal(validation.ok, false);
  const codes = validation.errors.map((e) => e.code);
  for (const expected of [
    'TASK_MISMATCH', 'KIND_MISMATCH', 'EVIDENCE_MISSING', 'FAIL_WITHOUT_ISSUE',
    'CHECK_CODE_DUPLICATE', 'ISSUE_SHOT_MISSING', 'CHECK_CODE_UNKNOWN', 'CHECK_MISSING',
  ]) {
    assert.ok(codes.includes(expected), `missing error code ${expected}`);
  }
  assert.ok(validation.errors.every((e) => e.path.startsWith('$')));
  assert.equal(applySemanticCheckReport(task, bad).ok, false);
});

/* ================= 2. fiveDocSync ================= */

const canvas = {
  id: 'proj_1',
  title: '咖啡馆一夜',
  customMeta: { aspect: '9:16' },
  nodes: [
    { id: 'outline_1', type: 'chapter', title: '第一章', text: '相遇', order: 0, data: { title: '第一章' } },
    { id: 'script_1', type: 'dialogue', title: '开场白', text: '你来了。', order: 1, data: { outlineId: 'outline_1', speaker: 'char_lin' } },
    {
      id: 'shot_1', type: 'shot', title: '镜头1', text: '中景缓推', order: 2, x: 120, y: 40,
      data: { scriptId: 'script_1', sceneId: 'scene_cafe', characterIds: ['char_lin'], propIds: ['prop_key'] },
    },
    { id: 'char_lin', type: 'character_card', title: '林墨', order: 3, data: { wardrobe: '藏青风衣' } },
    { id: 'scene_cafe', type: 'scene_card', title: '咖啡馆', order: 4, data: { lighting: '暖黄' } },
    { id: 'prop_key', type: 'prop_card', title: '铜钥匙', order: 5, data: {} },
    { id: 'review_1', type: 'review', title: 'P01检查', order: 6, data: { targetId: 'shot_1' } },
  ],
  edges: [
    { id: 'e1', source: 'char_lin', target: 'shot_1', purpose: 'character' },
    { id: 'e2', source: 'scene_cafe', target: 'shot_1', purpose: 'scene' },
  ],
};

test('fiveDoc: canvas splits into five docs with stable ids preserved', () => {
  const docs = canvasToFiveDocs(canvas);
  assert.deepEqual([...FIVE_DOC_TYPES], ['outline', 'script', 'storyboard', 'assets', 'review']);
  assert.deepEqual(docs.outline.items.map((i) => i.id), ['outline_1']);
  assert.deepEqual(docs.script.items.map((i) => i.id), ['script_1']);
  assert.deepEqual(docs.storyboard.items.map((i) => i.id), ['shot_1']);
  assert.deepEqual(docs.assets.items.map((i) => i.id), ['char_lin', 'scene_cafe', 'prop_key']);
  assert.deepEqual(docs.review.items.map((i) => i.id), ['review_1']);
});

test('fiveDoc: canvas -> docs -> canvas round-trip is zero-loss (deepEqual)', () => {
  const docs = canvasToFiveDocs(canvas);
  const restored = fiveDocsToCanvas(docs);
  assert.deepEqual(restored, canvas);
  // 再次往返仍稳定
  assert.deepEqual(fiveDocsToCanvas(canvasToFiveDocs(restored)), canvas);
});

test('fiveDoc: doc-side edits take effect on the way back; deletion drops node+edges', () => {
  const docs = structuredClone(canvasToFiveDocs(canvas));
  docs.storyboard.items[0].title = '镜头1-改';
  docs.assets.items = docs.assets.items.filter((i) => i.id !== 'prop_key');
  const restored = fiveDocsToCanvas(docs);
  assert.equal(restored.nodes.find((n) => n.id === 'shot_1').title, '镜头1-改');
  assert.equal(restored.nodes.some((n) => n.id === 'prop_key'), false);
  assert.equal(restored.edges.length, 2); // prop_key 本无连线
});

test('fiveDoc: missing node id gets deterministic stable id', () => {
  const a = stableDocItemId('assets', { name: 'x' }, 0);
  const b = stableDocItemId('assets', { name: 'x' }, 0);
  assert.equal(a, b);
  const docs = canvasToFiveDocs({ id: 'p', nodes: [{ type: 'shot', title: '无id镜头' }] });
  assert.ok(docs.storyboard.items[0].id.startsWith('storyboard_'));
  assert.equal(fiveDocsToCanvas(docs).nodes[0].id, docs.storyboard.items[0].id);
});

test('fiveDoc: crossDocCheck passes a consistent set', () => {
  const check = crossDocCheck(canvasToFiveDocs(canvas));
  assert.equal(check.ok, true, JSON.stringify(check.issues));
  assert.equal(check.totalItems, 7);
});

test('fiveDoc: crossDocCheck reports each problem item by item', () => {
  const docs = structuredClone(canvasToFiveDocs(canvas));
  docs.storyboard.items[0].data.sceneId = 'scene_ghost'; // 悬空
  docs.script.items[0].data.outlineId = 'shot_1'; // 落错文档
  docs.review.items.push({ id: 'shot_1', docType: 'review', title: '重复id', data: {} });
  docs.outline.items.push({ docType: 'outline', title: '无id条目', data: {} });
  delete docs.assets;
  const check = crossDocCheck(docs);
  assert.equal(check.ok, false);
  const codes = check.issues.map((i) => i.code);
  for (const expected of ['REF_DANGLING', 'REF_WRONG_DOC', 'ITEM_ID_DUPLICATE', 'ITEM_ID_MISSING', 'DOC_MISSING']) {
    assert.ok(codes.includes(expected), `missing ${expected}: ${codes.join(',')}`);
  }
  const dangling = check.issues.find((i) => i.code === 'REF_DANGLING');
  assert.equal(dangling.itemId, 'shot_1');
  assert.equal(dangling.refId, 'scene_ghost');
  assert.equal(dangling.docType, 'storyboard');
});

test('fiveDoc: duplicate canvas node id is rejected', () => {
  assert.throws(
    () => canvasToFiveDocs({ nodes: [{ id: 'a', type: 'shot' }, { id: 'a', type: 'shot' }] }),
    /duplicate canvas node id/,
  );
});

/* ================= 3. gateGrading ================= */

test('gate: four levels exist and structure/safety are ERROR blocking', () => {
  assert.deepEqual([...GATE_LEVELS], ['ERROR', 'WARNING', 'REVIEW', 'INFO']);
  const structure = classifyGateIssue({ code: 'REF_DANGLING', message: '引用悬空' });
  assert.equal(structure.level, 'ERROR');
  assert.equal(structure.blocking, true);
  const safety = classifyGateIssue({ code: 'SECRET_IN_PROMPT', category: 'safety', message: '提示词含密钥' });
  assert.equal(safety.level, 'ERROR');
  assert.equal(safety.blocking, true);
});

test('gate: density and sensitive are WARNING + review, not blocking', () => {
  const density = classifyGateIssue({ code: 'DIALOGUE_DENSITY_TOO_FAST', message: '语速过快' });
  assert.equal(density.level, 'WARNING');
  assert.equal(density.requiresReview, true);
  assert.equal(density.blocking, false);
  const sensitive = classifyGateIssue({ code: 'SENSITIVE_CONTENT', message: '命中敏感词' });
  assert.equal(sensitive.level, 'WARNING');
  assert.equal(sensitive.requiresReview, true);
  const graded = gradeGateIssues([
    { code: 'DIALOGUE_DENSITY_TOO_FAST', shotId: 's1' },
    { code: 'SENSITIVE_CONTENT', shotId: 's2' },
  ]);
  assert.equal(graded.decision, 'pass_with_review');
  assert.equal(graded.ok, true);
  assert.equal(graded.reviewQueue.length, 2);
  assert.equal(graded.counts.WARNING, 2);
});

test('gate: silent performance shot without dialogue is never hard-blocked', () => {
  const graded = evaluateShotGate({
    shots: [{ id: 's_silent', sceneId: 'scene_cafe', silentPerformance: true, dialogue: '' }],
  });
  assert.equal(graded.decision, 'pass');
  assert.equal(graded.blocking, false);
  const info = graded.issues.find((i) => i.code === 'SILENT_PERFORMANCE_NO_DIALOGUE');
  assert.equal(info.level, 'INFO');
  assert.equal(info.waived, true);
  // 即使上游把无对白报成 ERROR，沉默表演镜也强制降级豁免
  const forced = classifyGateIssue(
    { code: 'NO_DIALOGUE', level: 'ERROR', shotId: 's_silent' },
    { shot: { id: 's_silent', silentPerformance: true } },
  );
  assert.equal(forced.level, 'INFO');
  assert.equal(forced.blocking, false);
});

test('gate: evaluateShotGate derives structure/safety/density/sensitive from shots', () => {
  const graded = evaluateShotGate({
    shots: [
      { id: 's1', sceneId: '', dialogue: '好' },
      { id: 's2', sceneId: 'scene_a', unsafe: true },
      { id: 's3', sceneId: 'scene_a', dialogue: '这是一句非常非常长的对白啊啊啊啊', durationSec: 2 },
      { id: 's4', sceneId: 'scene_a', dialogue: '嗯', durationSec: 2, sensitiveHits: ['违禁词'] },
    ],
  });
  assert.equal(graded.decision, 'blocked');
  assert.equal(graded.counts.ERROR, 2);
  assert.equal(graded.counts.WARNING, 2);
  assert.deepEqual(graded.blockingIssues.map((i) => i.shotId), ['s1', 's2']);
  assert.deepEqual(graded.reviewQueue.map((i) => i.shotId), ['s3', 's4']);
});

/* ================= 4. designCards ================= */

test('design: 8 high-frequency direction card types with specs', () => {
  assert.deepEqual([...DESIGN_CARD_TYPES], [
    'performance', 'blocking', 'continuity', 'camera',
    'lighting', 'wardrobe', 'prop', 'emotion',
  ]);
  for (const type of DESIGN_CARD_TYPES) {
    const spec = DESIGN_CARD_SPECS[type];
    assert.ok(spec.label.length > 0);
    assert.ok(spec.compileTarget.length > 0);
    assert.ok(spec.fields.some((f) => f.required));
  }
});

test('design: field statuses tracked; missing required makes card incomplete', () => {
  const card = createDesignCard({
    id: 'dc_perf_1', type: 'performance', title: '吧台对峙表演',
    shotIds: ['shot_1'],
    fields: { action: { value: '手指敲击吧台', status: 'confirmed' } },
  });
  assert.equal(card.fields.action.status, 'confirmed');
  assert.equal(card.fields.expression.status, 'missing');
  assert.equal(card.status, 'ready'); // 必填已确认，可选字段缺失不阻塞
  const incomplete = createDesignCard({ type: 'camera', shotIds: ['shot_1'], fields: {} });
  assert.equal(incomplete.status, 'incomplete');
  assert.equal(validateDesignCard(incomplete).ok, false);
  assert.equal(validateDesignCard(card).ok, true);
  const locked = setDesignFieldStatus(card, 'action', 'locked');
  assert.equal(locked.fields.action.status, 'locked');
  assert.throws(() => createDesignCard({ type: 'unknown_type' }), TypeError);
});

test('design: compile records destinations per card/field/target/shot', () => {
  const wardrobe = createDesignCard({
    id: 'dc_ward_1', type: 'wardrobe', shotIds: ['shot_1', 'shot_2'],
    fields: { outfit: { value: '藏青风衣', status: 'locked' }, accessories: '铜钥匙挂坠' },
  });
  const camera = createDesignCard({
    id: 'dc_cam_1', type: 'camera', shotIds: ['shot_1'],
    fields: { shotSize: '中景', movement: '缓推' },
  });
  const compiled = compileDesignCards([wardrobe, camera], { shotId: 'shot_1' });
  assert.ok(compiled.sections.wardrobe.some((l) => l.includes('藏青风衣')));
  assert.ok(compiled.sections.camera.some((l) => l.includes('中景')));
  assert.ok(compiled.destinations.every((d) => d.target && d.basisHash && d.shotIds.includes('shot_1')));
  const outfitDest = compiled.destinations.find((d) => d.cardId === 'dc_ward_1' && d.field === 'outfit');
  assert.equal(outfitDest.target, 'wardrobe');

  const recorded = recordCompileDestinations([wardrobe, camera], compiled);
  const recordedWardrobe = recorded.find((c) => c.id === 'dc_ward_1');
  assert.ok(recordedWardrobe.compileDestinations.length >= 2);
  assert.equal(recordedWardrobe.compiledBasisByShot.shot_1.basisHash, recordedWardrobe.basisHash);
  assert.equal(recordedWardrobe.basisStatus, 'fresh');
});

test('design: editing one card expires related shots basis until recompiled', () => {
  const wardrobe = createDesignCard({
    id: 'dc_ward_2', type: 'wardrobe', shotIds: ['shot_1', 'shot_2'],
    fields: { outfit: '藏青风衣' },
  });
  const compiled = compileDesignCards([wardrobe]);
  const [recorded] = recordCompileDestinations([wardrobe], compiled);
  assert.equal(recorded.basisStatus, 'fresh');
  assert.deepEqual(getStaleShots([recorded]), []);

  const updated = updateDesignCard(recorded, { fields: { outfit: '黑色长风衣' } });
  assert.equal(updated.ok, true);
  assert.equal(updated.changed, true);
  assert.deepEqual([...updated.staleShotIds].sort(), ['shot_1', 'shot_2']);
  assert.equal(updated.card.basisStatus, 'stale');
  assert.equal(updated.invalidatedBasis.length, 2);
  assert.notEqual(
    updated.invalidatedBasis[0].previousBasisHash,
    updated.invalidatedBasis[0].currentBasisHash,
  );
  assert.deepEqual(
    getStaleShots([updated.card]).map((s) => s.shotId),
    ['shot_1', 'shot_2'],
  );

  // 重新编译并记录后恢复 fresh
  const recompiled = compileDesignCards([updated.card]);
  const [fresh] = recordCompileDestinations([updated.card], recompiled);
  assert.equal(fresh.basisStatus, 'fresh');
  assert.deepEqual(getStaleShots([fresh]), []);
});

test('design: locked field cannot be rewritten; no-op edit keeps basis fresh', () => {
  const card = createDesignCard({
    id: 'dc_ward_3', type: 'wardrobe', shotIds: ['shot_1'],
    fields: { outfit: { value: '藏青风衣', status: 'locked' } },
  });
  const [recorded] = recordCompileDestinations([card], compileDesignCards([card]));
  const rejected = updateDesignCard(recorded, { fields: { outfit: '红色外套' } });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.errors[0].code, 'FIELD_LOCKED');
  assert.equal(rejected.card.fields.outfit.value, '藏青风衣');

  const noop = updateDesignCard(recorded, { fields: { outfit: { value: '藏青风衣', status: 'locked' } } });
  assert.equal(noop.ok, true);
  assert.equal(noop.changed, false);
  assert.deepEqual(noop.staleShotIds, []);
  assert.equal(noop.card.basisStatus, 'fresh');
});

test('design: outputs are deep-frozen and inputs are not mutated', () => {
  const input = {
    id: 'dc_emo_1', type: 'emotion', shotIds: ['shot_1'],
    fields: { arc: '克制到爆发' },
  };
  const card = createDesignCard(input);
  assert.ok(Object.isFrozen(card));
  assert.ok(Object.isFrozen(card.fields));
  assert.equal(input.fields.arc, '克制到爆发');
  assert.throws(() => { card.title = 'x'; }, TypeError);
});
