/**
 * ReelNode - r63-compile-receipts.test.mjs
 * Tests for src/core/compilePreview.js and src/core/generationReceipts.js.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  REF_PURPOSES,
  DIAGNOSTIC_CODES,
  computeBasisHash,
  validateReferences,
  compilePreview,
  detectBasisChange,
  formatReferenceManifest,
} from '../src/core/compilePreview.js';

import {
  DISPATCH_STATUSES,
  computeInputHash,
  buildDedupeKey,
  createBatchConfirmCode,
  verifyBatchConfirmCode,
  createReceiptLedger,
  evaluateTargetDispatch,
  dispatchTarget,
  dispatchBatch,
  settleGenerationResult,
  promoteCandidateToKeep,
  isInFlight,
  getKeep,
  listCandidates,
  getReceipt,
} from '../src/core/generationReceipts.js';

function makeBaseFixture() {
  const references = [
    {
      id: 'char_lin',
      name: '林墨',
      type: 'character_card',
      adopted: true,
      assetRef: 'assets/char_lin.png',
      version: 2,
    },
    {
      id: 'scene_bamboo',
      name: '雪夜竹林',
      type: 'scene_card',
      adopted: true,
      assetRef: 'assets/scene_bamboo.png',
      version: 1,
    },
    {
      id: 'prop_sword',
      name: '青锋长剑',
      type: 'prop_card',
      adopted: true,
      assetRef: 'assets/prop_sword.png',
      version: 1,
    },
    {
      id: 'style_ink',
      name: '冷峻水墨',
      type: 'style_card',
      adopted: true,
      assetRef: 'assets/style_ink.png',
      version: 1,
    },
  ];

  const edges = [
    { id: 'e_style', source: 'style_ink', target: 'shot_1', purpose: 'style' },
    { id: 'e_prop', source: 'prop_sword', target: 'shot_1', purpose: 'prop' },
    { id: 'e_scene', source: 'scene_bamboo', target: 'shot_1', purpose: 'scene' },
    { id: 'e_char', source: 'char_lin', target: 'shot_1', purpose: 'character' },
  ];

  const passports = {
    char_lin: {
      id: 'char_lin',
      name: '林墨',
      appearance: '黑发束冠，右眉微疤',
      wardrobe: '青灰暗纹长袍',
    },
    scene_bamboo: {
      id: 'scene_bamboo',
      name: '雪夜竹林',
      lighting: '冷月侧逆光',
      environment: '积雪竹海与石径',
    },
  };

  const target = {
    id: 'shot_1',
    name: '雪夜拔剑',
    sceneId: 'scene_bamboo',
    action: '@char_lin 在 {{ref:scene_bamboo}} 中拔出 {{ref:prop_sword}}，保持 @style_ink 质感。',
    camera: '中景缓推',
    dialogue: '林墨：来者何人。',
  };

  return { target, references, edges, passports };
}

// ==================== compilePreview.js ====================

test('compilePreview: validates adopted refs across all 4 port purposes and builds ordered [图N] manifest', () => {
  assert.deepEqual([...REF_PURPOSES], ['character', 'scene', 'prop', 'style']);

  const fixture = makeBaseFixture();
  const snapshotBefore = JSON.stringify(fixture);
  const preview = compilePreview({
    ...fixture,
    constraints: ['无字幕', '无水印'],
    frozenAt: 1700000000000,
  });

  // 不修改调用方输入
  assert.equal(JSON.stringify(fixture), snapshotBefore);

  assert.equal(preview.ok, true);
  assert.equal(preview.status, 'ready');
  assert.equal(preview.basisChanged, false);
  assert.equal(preview.passportChanged, false);
  assert.equal(preview.frozen, true);
  assert.equal(preview.frozenAt, 1700000000000);
  assert.match(preview.basisHash, /^[0-9a-f]{16}$/);

  // 确定性排序：character -> scene -> prop -> style
  assert.deepEqual(preview.referenceTags, ['[图1]', '[图2]', '[图3]', '[图4]']);
  assert.deepEqual(
    preview.references.map((r) => [r.tag, r.purpose, r.refId]),
    [
      ['[图1]', 'character', 'char_lin'],
      ['[图2]', 'scene', 'scene_bamboo'],
      ['[图3]', 'prop', 'prop_sword'],
      ['[图4]', 'style', 'style_ink'],
    ]
  );

  // prompt 全文包含参考有序清单、占位符替换后的正文、镜头、对白与约束
  assert.match(preview.prompt, /【参考图清单】/);
  assert.match(preview.prompt, /\[图1\] 角色 · 林墨 \(char_lin\)/);
  assert.match(preview.prompt, /\[图2\] 场景 · 雪夜竹林 \(scene_bamboo\)/);
  assert.match(preview.prompt, /\[图3\] 道具 · 青锋长剑 \(prop_sword\)/);
  assert.match(preview.prompt, /\[图4\] 风格 · 冷峻水墨 \(style_ink\)/);
  assert.match(preview.prompt, /\[图1\] 在 \[图2\] 中拔出 \[图3\]，保持 \[图4\] 质感。/);
  assert.match(preview.prompt, /镜头：中景缓推/);
  assert.match(preview.prompt, /对白：林墨：来者何人。/);
  assert.match(preview.prompt, /无字幕；无水印/);

  const manifest = formatReferenceManifest(preview.references);
  assert.ok(manifest.includes('[图1] 角色 · 林墨 (char_lin)'));

  // 预览对象与 basisHash 不可变冻结
  assert.equal(Object.isFrozen(preview), true);
  assert.equal(Object.isFrozen(preview.references), true);
  assert.equal(Object.isFrozen(preview.basis), true);
  assert.throws(() => {
    preview.basisHash = '0000000000000000';
  }, TypeError);
});

test('compilePreview: rejects unadopted refs, invalid port purposes, and card/port mismatches', () => {
  const fixture = makeBaseFixture();
  fixture.references[0].adopted = false;
  fixture.references[0].status = 'draft';
  fixture.references[2].status = 'stale';
  delete fixture.references[2].adopted;
  fixture.edges.push({ id: 'e_bad_port', source: 'style_ink', target: 'shot_1', purpose: 'video' });
  fixture.edges.push({ id: 'e_mismatch', source: 'char_lin', target: 'shot_1', purpose: 'prop' });
  fixture.edges.push({ id: 'e_missing', source: 'ghost_card', target: 'shot_1', purpose: 'prop' });

  const validation = validateReferences(fixture);
  assert.equal(validation.ok, false);

  const codes = new Set(validation.diagnostics.map((d) => d.code));
  assert.equal(codes.has(DIAGNOSTIC_CODES.REF_NOT_ADOPTED), true);
  assert.equal(codes.has(DIAGNOSTIC_CODES.REF_INVALID_PURPOSE), true);
  assert.equal(codes.has(DIAGNOSTIC_CODES.REF_PURPOSE_MISMATCH), true);
  assert.equal(codes.has(DIAGNOSTIC_CODES.REF_MISSING_NODE), true);

  // 未采用及错误引用不进入 [图N] 有序清单
  assert.deepEqual(
    validation.validRefs.map((r) => r.refId),
    ['scene_bamboo', 'style_ink']
  );
});

test('compilePreview: missing scene connection error explicitly names which scene card is missing', () => {
  const fixture = makeBaseFixture();
  // 移除 scene 连线
  fixture.edges = fixture.edges.filter((e) => e.purpose !== 'scene');

  const preview = compilePreview(fixture);
  assert.equal(preview.ok, false);
  assert.equal(preview.status, 'blocked');
  assert.equal(preview.missingScenes.length, 1);
  assert.equal(preview.missingScenes[0].id, 'scene_bamboo');
  assert.equal(preview.missingScenes[0].name, '雪夜竹林');

  const sceneError = preview.diagnostics.find(
    (d) => d.code === DIAGNOSTIC_CODES.MISSING_SCENE_CONNECTION
  );
  assert.ok(sceneError);
  assert.equal(sceneError.severity, 'error');
  assert.ok(sceneError.message.includes('雪夜竹林'));
  assert.ok(sceneError.message.includes('scene_bamboo'));

  // 多场景要求时，只连了一张，报错准确指出缺的是哪张
  fixture.references.push({
    id: 'scene_temple',
    name: '古刹大殿',
    type: 'scene_card',
    adopted: true,
  });
  fixture.edges.push({ id: 'e_scene_1', source: 'scene_bamboo', target: 'shot_1', purpose: 'scene' });
  fixture.target.requiredScenes = [
    { id: 'scene_bamboo', name: '雪夜竹林' },
    { id: 'scene_temple', name: '古刹大殿' },
  ];
  const partialPreview = compilePreview(fixture);
  assert.equal(partialPreview.ok, false);
  assert.deepEqual(
    partialPreview.missingScenes.map((s) => s.id),
    ['scene_temple']
  );
  const partialErr = partialPreview.diagnostics.find(
    (d) => d.code === DIAGNOSTIC_CODES.MISSING_SCENE_CONNECTION
  );
  assert.ok(partialErr.message.includes('古刹大殿'));
  assert.ok(partialErr.message.includes('scene_temple'));

  // 未显式指定 sceneId，且无 scene 连线时，列出目录里缺失的场景卡候选
  const implicitFixture = makeBaseFixture();
  delete implicitFixture.target.sceneId;
  implicitFixture.edges = implicitFixture.edges.filter((e) => e.purpose !== 'scene');
  const implicitPreview = compilePreview(implicitFixture);
  assert.equal(implicitPreview.ok, false);
  const implicitErr = implicitPreview.diagnostics.find(
    (d) => d.code === DIAGNOSTIC_CODES.MISSING_SCENE_CONNECTION
  );
  assert.ok(implicitErr.message.includes('雪夜竹林'));
  assert.ok(implicitErr.message.includes('scene_bamboo'));
});

test('compilePreview: duplicate edges deduplicate with warning, requireAsset & empty prompt diagnostics work', () => {
  const fixture = makeBaseFixture();
  fixture.edges.push({ id: 'e_char_dup', source: 'char_lin', target: 'shot_1', purpose: 'character' });
  fixture.references[1].assetRef = '';
  fixture.target = { id: 'shot_1', sceneId: 'scene_bamboo' };

  const preview = compilePreview({ ...fixture, requireAsset: true });
  assert.equal(preview.ok, false);
  const codes = new Set(preview.diagnostics.map((d) => d.code));
  assert.equal(codes.has(DIAGNOSTIC_CODES.DUPLICATE_REF_CONNECTION), true);
  assert.equal(codes.has(DIAGNOSTIC_CODES.REF_MISSING_ASSET), true);
  assert.equal(codes.has(DIAGNOSTIC_CODES.PROMPT_EMPTY), true);
  assert.equal(codes.has(DIAGNOSTIC_CODES.MISSING_SCENE_CONNECTION), true);
});

test('compilePreview: basisHash is deterministic across key order and flags basisChanged on passport edits', () => {
  assert.equal(
    computeBasisHash({ b: 2, a: { y: 'hi', x: 1 } }),
    computeBasisHash({ a: { x: 1, y: 'hi' }, b: 2 })
  );

  const fixture = makeBaseFixture();
  const frozen = compilePreview(fixture);

  // 未修改任何语义内容（仅改动纯 UI 坐标 & 无关角色护照）-> basisChanged=false
  const unchanged = detectBasisChange(frozen, {
    ...fixture,
    passports: {
      char_lin: { ...fixture.passports.char_lin, x: 120, y: 340, selected: true },
      scene_bamboo: { ...fixture.passports.scene_bamboo, position: { x: 1, y: 2 } },
      char_other: { id: 'char_other', name: '路人甲', wardrobe: '粗布短衣' },
    },
  });
  assert.equal(unchanged.basisChanged, false);
  assert.equal(unchanged.passportChanged, false);
  assert.equal(unchanged.currentBasisHash, frozen.basisHash);
  assert.deepEqual(unchanged.changedPassports, []);

  // 修改关联角色护照的服装 -> basisChanged=true, passportChanged=true
  const modified = detectBasisChange(frozen, {
    ...fixture,
    passports: {
      ...fixture.passports,
      char_lin: { ...fixture.passports.char_lin, wardrobe: '玄黑披风' },
    },
  });
  assert.equal(modified.basisChanged, true);
  assert.equal(modified.passportChanged, true);
  assert.notEqual(modified.currentBasisHash, frozen.basisHash);
  assert.equal(modified.changedPassports.length, 1);
  assert.equal(modified.changedPassports[0].id, 'char_lin');
  assert.equal(modified.changedPassports[0].reason, 'modified');
  const modCodes = new Set(modified.diagnostics.map((d) => d.code));
  assert.equal(modCodes.has(DIAGNOSTIC_CODES.PASSPORT_CHANGED), true);
  assert.equal(modCodes.has(DIAGNOSTIC_CODES.BASIS_CHANGED), true);
  assert.equal(modified.preview.basisChanged, true);
  assert.equal(modified.preview.passportChanged, true);

  // 仅修改 prompt -> basisChanged=true, passportChanged=false
  const promptChanged = detectBasisChange(frozen, {
    ...fixture,
    target: { ...fixture.target, action: '新动作描述' },
  });
  assert.equal(promptChanged.basisChanged, true);
  assert.equal(promptChanged.passportChanged, false);
});

// ==================== generationReceipts.js ====================

test('generationReceipts: targetId + inputHash in-flight deduplication and per-target accepted/duplicate/blocked', () => {
  assert.deepEqual([...DISPATCH_STATUSES], ['accepted', 'duplicate', 'blocked']);

  const ledger0 = createReceiptLedger();
  const h1 = computeInputHash({ targetId: 'shot_1', prompt: '雪夜拔剑', model: 'veo-3' });
  const h2 = computeInputHash({ targetId: 'shot_1', prompt: '雪夜收剑', model: 'veo-3' });

  // 键序不同仍得相同 inputHash
  assert.equal(
    computeInputHash({ model: 'veo-3', prompt: '雪夜拔剑', targetId: 'shot_1' }),
    h1
  );
  assert.notEqual(h1, h2);
  assert.notEqual(buildDedupeKey('a::b', 'c'), buildDedupeKey('a', 'b::c'));

  const batch1 = dispatchBatch(ledger0, [
    { targetId: 'shot_1', inputHash: h1, basisHash: 'aaaa1111aaaa1111' },
    { targetId: 'shot_1', inputHash: h1, basisHash: 'aaaa1111aaaa1111' }, // 同批重复 -> duplicate
    { targetId: 'shot_1', inputHash: h2, basisHash: 'aaaa1111aaaa1111' }, // 不同 inputHash -> accepted
    { targetId: 'shot_2', inputHash: h1, basisHash: 'bbbb2222bbbb2222' }, // 不同 targetId -> accepted
    { targetId: 'shot_3', inputHash: 'cccc', preview: { ok: false, status: 'blocked', diagnostics: [{ code: 'MISSING_SCENE_CONNECTION', severity: 'error', message: '缺场景' }] } },
    { targetId: '', inputHash: 'dddd' },
    { targetId: 'shot_4' }, // 缺 inputHash -> blocked
  ], { batchId: 'b1', now: 1000 });

  assert.equal(batch1.ok, true);
  assert.deepEqual(batch1.summary, {
    total: 7,
    accepted: 3,
    duplicate: 1,
    blocked: 3,
  });

  assert.deepEqual(
    batch1.results.map((r) => r.status),
    ['accepted', 'duplicate', 'accepted', 'accepted', 'blocked', 'blocked', 'blocked']
  );
  assert.equal(batch1.results[1].duplicateOf, batch1.results[0].receiptId);
  assert.equal(batch1.results[4].reason, 'PREVIEW_BLOCKED');
  assert.equal(batch1.results[5].reason, 'MISSING_TARGET_ID');
  assert.equal(batch1.results[6].reason, 'MISSING_INPUT_HASH');

  // 原账本未被修改
  assert.equal(Object.keys(ledger0.inFlight).length, 0);
  assert.equal(ledger0.receipts.length, 0);

  // 在途状态下再次派发同一 (targetId, inputHash) -> duplicate
  assert.equal(isInFlight(batch1.ledger, 'shot_1', h1), true);
  const dupCheck = evaluateTargetDispatch(batch1.ledger, { targetId: 'shot_1', inputHash: h1 });
  assert.equal(dupCheck.status, 'duplicate');
  assert.equal(dupCheck.duplicateOf, batch1.results[0].receiptId);

  const retryWhileInFlight = dispatchTarget(batch1.ledger, { targetId: 'shot_1', inputHash: h1 });
  assert.equal(retryWhileInFlight.result.status, 'duplicate');
  assert.ok(getReceipt(retryWhileInFlight.ledger, batch1.results[0].receiptId));

  // 失败结算释放在途锁，之后允许重新派发
  const failedSettle = settleGenerationResult(batch1.ledger, {
    targetId: 'shot_1',
    inputHash: h1,
    status: 'failed',
    error: 'timeout',
    now: 2000,
  });
  assert.equal(failedSettle.disposition, 'rejected');
  assert.equal(isInFlight(failedSettle.ledger, 'shot_1', h1), false);

  const retryAfterFail = dispatchTarget(failedSettle.ledger, {
    targetId: 'shot_1',
    inputHash: h1,
    basisHash: 'aaaa1111aaaa1111',
  });
  assert.equal(retryAfterFail.result.status, 'accepted');
});

test('generationReceipts: basis mismatch lands in candidates only and never steals Keep', () => {
  const basisV1 = '1111111111111111';
  const basisV2 = '2222222222222222';
  const h1 = computeInputHash({ targetId: 'shot_1', prompt: 'v1', basisHash: basisV1 });
  const h2 = computeInputHash({ targetId: 'shot_1', prompt: 'v2', basisHash: basisV2 });

  const d1 = dispatchTarget(createReceiptLedger(), {
    targetId: 'shot_1',
    inputHash: h1,
    basisHash: basisV1,
    now: 100,
  });
  assert.equal(d1.result.status, 'accepted');

  // 基准一致 -> 晋升为 Keep
  const s1 = settleGenerationResult(d1.ledger, {
    targetId: 'shot_1',
    inputHash: h1,
    outputId: 'out_keep_v1',
    resultBasisHash: basisV1,
    currentBasisHash: basisV1,
    artifact: { path: 'takes/v1.mp4' },
    now: 200,
  });
  assert.equal(s1.disposition, 'promoted_keep');
  assert.equal(s1.promotedToKeep, true);
  assert.equal(getKeep(s1.ledger, 'shot_1').outputId, 'out_keep_v1');
  assert.equal(listCandidates(s1.ledger, 'shot_1').length, 0);

  // 派发另一个在途任务（携带旧 basisV1），返回时当前项目已变为 basisV2
  const hOld = computeInputHash({ targetId: 'shot_1', prompt: 'v1-retry', basisHash: basisV1 });
  const d2 = dispatchTarget(s1.ledger, {
    targetId: 'shot_1',
    inputHash: hOld,
    basisHash: basisV1,
    now: 300,
  });
  const sStale = settleGenerationResult(d2.ledger, {
    targetId: 'shot_1',
    inputHash: hOld,
    outputId: 'out_stale_candidate',
    submittedBasisHash: basisV1,
    resultBasisHash: basisV1,
    currentBasisHash: basisV2,
    artifact: { path: 'takes/stale.mp4' },
    now: 400,
  });

  // 只能进候选，绝不抢占已有 Keep
  assert.equal(sStale.disposition, 'candidate_only');
  assert.equal(sStale.promotedToKeep, false);
  assert.equal(sStale.preservedExistingKeep, true);
  assert.equal(sStale.reason, 'BASIS_MISMATCH');
  assert.equal(getKeep(sStale.ledger, 'shot_1').outputId, 'out_keep_v1');
  assert.deepEqual(
    listCandidates(sStale.ledger, 'shot_1').map((c) => [c.outputId, c.reason]),
    [['out_stale_candidate', 'BASIS_MISMATCH']]
  );

  // 手动晋升失配候选同样被拒绝，不抢 Keep
  const badPromote = promoteCandidateToKeep(sStale.ledger, {
    targetId: 'shot_1',
    outputId: 'out_stale_candidate',
    currentBasisHash: basisV2,
  });
  assert.equal(badPromote.ok, false);
  assert.equal(badPromote.reason, 'BASIS_MISMATCH');
  assert.equal(getKeep(badPromote.ledger, 'shot_1').outputId, 'out_keep_v1');

  // resultBasisHash 与 submittedBasisHash 不一致也只进候选
  const d3 = dispatchTarget(sStale.ledger, {
    targetId: 'shot_1',
    inputHash: h2,
    basisHash: basisV2,
  });
  const sDrift = settleGenerationResult(d3.ledger, {
    targetId: 'shot_1',
    inputHash: h2,
    outputId: 'out_drifted',
    resultBasisHash: basisV1,
    currentBasisHash: basisV2,
  });
  assert.equal(sDrift.disposition, 'candidate_only');
  assert.equal(getKeep(sDrift.ledger, 'shot_1').outputId, 'out_keep_v1');

  // requireBasisMatch 且缺失 basis 时同样保守进候选
  const sUnknown = settleGenerationResult(sDrift.ledger, {
    targetId: 'shot_2',
    inputHash: 'unknown_h',
    outputId: 'out_unknown_basis',
  }, { requireBasisMatch: true });
  assert.equal(sUnknown.disposition, 'candidate_only');
  assert.equal(sUnknown.reason, 'BASIS_UNKNOWN');
  assert.equal(getKeep(sUnknown.ledger, 'shot_2'), null);

  // 派发阶段开启 requireMatchingBasis 时直接阻断失配派发
  const blockedMismatch = dispatchTarget(sDrift.ledger, {
    targetId: 'shot_1',
    inputHash: 'mismatch_h',
    basisHash: basisV1,
    currentBasisHash: basisV2,
  }, { requireMatchingBasis: true });
  assert.equal(blockedMismatch.result.status, 'blocked');
  assert.equal(blockedMismatch.result.reason, 'BASIS_MISMATCH');
});

test('generationReceipts: batch confirm code invalidates on any single-char change', () => {
  const requests = [
    { targetId: 'shot_1', inputHash: 'h1', basisHash: 'b1', prompt: '雪夜竹林拔剑' },
    { targetId: 'shot_2', inputHash: 'h2', basisHash: 'b2', prompt: '古刹钟声回荡' },
  ];
  const batchSpec = {
    batchId: 'batch-confirm-1',
    scope: 'batch_generate',
    expiresAt: 10_000,
    targets: requests,
  };

  const issued = createBatchConfirmCode(batchSpec);
  assert.match(issued.code, /^RN-[0-9A-F]{16}$/);

  // 原样匹配通过
  const okCheck = verifyBatchConfirmCode(issued.code, batchSpec, { now: 5_000 });
  assert.equal(okCheck.valid, true);
  assert.equal(okCheck.reason, 'OK');

  // 确认码改任意一字（末位替换 / 小写 / 前缀改字 / 末尾加空格 / 删一字）全部失效
  const lastChar = issued.code.at(-1);
  const flippedLast = lastChar === '0' ? '1' : '0';
  const tamperedCodes = [
    issued.code.slice(0, -1) + flippedLast,
    issued.code.slice(0, 3) + issued.code.slice(3).toLowerCase(),
    `RM-${issued.code.slice(3)}`,
    `${issued.code} `,
    issued.code.slice(0, -1),
    '',
  ];
  for (const bad of tamperedCodes) {
    const res = verifyBatchConfirmCode(bad, batchSpec, { now: 5_000 });
    assert.equal(res.valid, false, `expected invalid for code: ${JSON.stringify(bad)}`);
  }

  // 批次内容改任意一字全部失效
  const alteredPromptSpec = {
    ...batchSpec,
    targets: [
      { ...requests[0], prompt: '雪夜竹林拔刀' },
      requests[1],
    ],
  };
  assert.equal(verifyBatchConfirmCode(issued.code, alteredPromptSpec, { now: 5_000 }).valid, false);
  assert.equal(verifyBatchConfirmCode(issued.code, alteredPromptSpec, { now: 5_000 }).reason, 'CODE_MISMATCH');

  // 过期失效
  const expired = verifyBatchConfirmCode(issued.code, batchSpec, { now: 10_001 });
  assert.equal(expired.valid, false);
  assert.equal(expired.reason, 'EXPIRED');

  // dispatchBatch 遇到篡改确认码时整批阻断，不写入在途
  const tamperedDispatch = dispatchBatch(createReceiptLedger(), requests, {
    batchId: batchSpec.batchId,
    scope: batchSpec.scope,
    expiresAt: batchSpec.expiresAt,
    confirmCode: issued.code.slice(0, -1) + flippedLast,
    requireConfirmCode: true,
    now: 5_000,
  });
  assert.equal(tamperedDispatch.ok, false);
  assert.deepEqual(tamperedDispatch.summary, { total: 2, accepted: 0, duplicate: 0, blocked: 2 });
  assert.equal(Object.keys(tamperedDispatch.ledger.inFlight).length, 0);

  // 正确确认码正常整批派发
  const validDispatch = dispatchBatch(createReceiptLedger(), requests, {
    batchId: batchSpec.batchId,
    scope: batchSpec.scope,
    expiresAt: batchSpec.expiresAt,
    confirmCode: issued.code,
    requireConfirmCode: true,
    now: 5_000,
  });
  assert.equal(validDispatch.ok, true);
  assert.deepEqual(validDispatch.summary, { total: 2, accepted: 2, duplicate: 0, blocked: 0 });
  assert.equal(Object.keys(validDispatch.ledger.inFlight).length, 2);
});

test('integration: compilePreview -> passport change -> confirm batch -> stale settle protects Keep', () => {
  const fixture = makeBaseFixture();
  const previewV1 = compilePreview(fixture);
  assert.equal(previewV1.ok, true);

  const reqV1 = {
    targetId: 'shot_1',
    preview: previewV1,
    basisHash: previewV1.basisHash,
    prompt: previewV1.prompt,
  };
  const confirmV1 = createBatchConfirmCode({ batchId: 'b_int', targets: [reqV1] });
  const dispatched = dispatchBatch(createReceiptLedger(), [reqV1], {
    batchId: 'b_int',
    confirmCode: confirmV1.code,
    requireConfirmCode: true,
  });
  assert.equal(dispatched.ok, true);
  assert.equal(dispatched.summary.accepted, 1);

  const keepV1 = settleGenerationResult(dispatched.ledger, {
    targetId: 'shot_1',
    inputHash: dispatched.results[0].inputHash,
    outputId: 'take_1',
    resultBasisHash: previewV1.basisHash,
    currentBasisHash: previewV1.basisHash,
  });
  assert.equal(getKeep(keepV1.ledger, 'shot_1').outputId, 'take_1');

  // 护照变更后重新编译，basisChanged=true
  const updated = detectBasisChange(previewV1, {
    ...fixture,
    passports: {
      ...fixture.passports,
      scene_bamboo: { ...fixture.passports.scene_bamboo, lighting: '黎明柔光' },
    },
  });
  assert.equal(updated.basisChanged, true);
  assert.equal(updated.passportChanged, true);

  // 旧基准迟到结果返回 -> 只进候选，不抢占 take_1
  const lateSettle = settleGenerationResult(keepV1.ledger, {
    targetId: 'shot_1',
    inputHash: 'late_input',
    outputId: 'take_late',
    submittedBasisHash: previewV1.basisHash,
    resultBasisHash: previewV1.basisHash,
    currentBasisHash: updated.currentBasisHash,
  });
  assert.equal(lateSettle.disposition, 'candidate_only');
  assert.equal(lateSettle.preservedExistingKeep, true);
  assert.equal(getKeep(lateSettle.ledger, 'shot_1').outputId, 'take_1');
  assert.equal(listCandidates(lateSettle.ledger, 'shot_1')[0].outputId, 'take_late');
});
