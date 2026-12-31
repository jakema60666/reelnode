import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  computeInputHash,
  createBatchConfirmCode,
} from '../src/core/generationReceipts.js';
import {
  resolveCharacterLock,
  validateImagePromptLocks,
} from '../src/core/imagePromptLock.js';
import {
  detectSensitivePhrases,
  applyRewriteSuggestion,
  applyAllRewriteSuggestions,
} from '../src/core/sensitiveRewrite.js';
import {
  createTailFrameRelayCandidate,
  hasRealReferenceBinding,
  normalizeReferenceOrder,
} from '../src/core/tailFrameRelay.js';
import {
  buildBridgeDispatchParams,
  prepareBridgeDispatchPrompt,
  dispatchBridgeJob,
  dispatchBridgeJobAsync,
  dispatchBridgeBatch,
  scanBridgeInbox,
  upsertBridgeAccount,
  setActiveBridgeAccount,
  handleBridgeRecoveryPlan,
  handleBridgeExternalHandle,
  handleBridgeDownloadExpired,
  handleBridgeTaskLogAppend,
  handleBridgeTaskLogRead,
  handleBridgeInboxUpload,
  handleBridgeReleaseReceiptAsync,
  handleReworkTriage,
  withReceiptsLockAsync,
} from '../server/webBridge.mjs';
import {
  enqueueQueueTask,
  claimQueueTask,
  releaseQueueTaskLease,
  heartbeatQueueTask,
  handleQueueExternalHandle,
  handleQueueDownloadExpired,
  handleQueueTaskLogAppend,
  handleQueueTaskLogRead,
} from '../server/taskQueue.mjs';

function loadCanvasSensitiveRewrite() {
  const filePath = path.resolve(process.cwd(), 'canvas/mvp-sensitive-rewrite.js');
  const code = fs.readFileSync(filePath, 'utf-8');
  const sandbox = {
    window: {},
    module: { exports: {} },
    exports: {},
    console,
    setTimeout,
    clearTimeout,
    Set,
    RegExp,
    Array,
    Object,
    String,
    Number,
    Math,
    JSON,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox, { filename: filePath });
  return sandbox.module.exports;
}
const canvasSR = loadCanvasSensitiveRewrite();

function makeTmpDir(prefix = 'rn-r101c-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeMemoryStore(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get: (id) => map.get(id) || null,
    set: (id, doc) => { map.set(id, doc); return doc; },
    save: (id, doc) => { map.set(id, doc); return doc; },
  };
}

test('R101C-1: dispatchBridgeBatch confirm code inputHash matches single dispatch outbox & receipt when cameraSpecs + non-default expectedExt are set', () => {
  const tmpDir = makeTmpDir('rn-r101c-hash-');
  try {
    const projectId = 'proj_hash_parity';
    const jobPayload = {
      nodeId: 'shot_cam_1',
      targetId: 'shot_cam_1',
      providerId: 'nano-banana-3-web',
      prompt: '深夜雨水石板巷，主角转身回望灯笼',
      cameraSpecs: '35mm, f/1.8, low-angle dolly-in',
      expectedExt: 'webp',
      basisHash: 'basis_cam_01',
      params: { seed: 42, aspectRatio: '9:16' },
    };

    // Compute confirm code using the shared params builder
    const expectedParams = buildBridgeDispatchParams({
      ext: 'webp',
      cameraSpecs: jobPayload.cameraSpecs,
      params: jobPayload.params,
    });
    const expectedFinalPrompt = prepareBridgeDispatchPrompt(jobPayload, 'nano-banana-3-web', 'webp', { styleState: {} }).finalPrompt;
    const expectedInputHash = computeInputHash({
      targetId: jobPayload.targetId,
      prompt: expectedFinalPrompt,
      model: 'nano-banana-3-web',
      protocol: 'web_bridge',
      basisHash: jobPayload.basisHash,
      references: [],
      params: expectedParams,
    });

    // Old buggy spec omitting cameraSpecs/expectedExt MUST be rejected
    const buggySpec = {
      batchId: 'bt_cam',
      scope: 'batch_generate',
      expiresAt: null,
      nonce: 'nc_cam',
      targets: [{
        targetId: jobPayload.targetId,
        inputHash: computeInputHash({
          targetId: jobPayload.targetId,
          prompt: jobPayload.prompt,
          model: 'nano-banana-3-web',
          protocol: 'web_bridge',
          basisHash: jobPayload.basisHash,
          references: [],
          params: jobPayload.params,
        }),
        basisHash: jobPayload.basisHash,
        model: 'nano-banana-3-web',
        protocol: 'web_bridge',
        prompt: jobPayload.prompt,
      }],
    };
    const buggyConfirm = createBatchConfirmCode(buggySpec);
    const badBatch = dispatchBridgeBatch(tmpDir, projectId, [jobPayload], {
      batchId: 'bt_cam',
      scope: 'batch_generate',
      nonce: 'nc_cam',
      confirmCode: buggyConfirm.code,
      requireConfirmCode: true,
    });
    assert.equal(badBatch.ok, false);
    assert.equal(badBatch.status, 'blocked');

    // Correct spec using shared params builder MUST succeed and match single dispatch outbox + receipt
    const goodSpec = {
      batchId: 'bt_cam',
      scope: 'batch_generate',
      expiresAt: null,
      nonce: 'nc_cam',
      targets: [{
        targetId: jobPayload.targetId,
        inputHash: expectedInputHash,
        basisHash: jobPayload.basisHash,
        model: 'nano-banana-3-web',
        protocol: 'web_bridge',
        prompt: expectedFinalPrompt,
      }],
    };
    const goodConfirm = createBatchConfirmCode(goodSpec);
    const batchOut = dispatchBridgeBatch(tmpDir, projectId, [jobPayload], {
      batchId: 'bt_cam',
      scope: 'batch_generate',
      nonce: 'nc_cam',
      confirmCode: goodConfirm.code,
      requireConfirmCode: true,
    });
    assert.equal(batchOut.ok, true);
    assert.equal(batchOut.dispatchedCount, 1);
    assert.equal(batchOut.results[0].inputHash, expectedInputHash);

    // Real outbox JSON & receipts.json on disk must share the exact same inputHash
    const outboxPath = path.join(tmpDir, 'projects', projectId, 'bridge', 'outbox', `${batchOut.results[0].jobId}.json`);
    const outboxJob = JSON.parse(fs.readFileSync(outboxPath, 'utf-8'));
    assert.equal(outboxJob.inputHash, expectedInputHash);
    assert.ok(outboxJob.expectedFilename.endsWith('.webp'));

    const receiptsPath = path.join(tmpDir, 'projects', projectId, 'receipts.json');
    const ledger = JSON.parse(fs.readFileSync(receiptsPath, 'utf-8'));
    const receipt = ledger.receipts.find((r) => r.receiptId === batchOut.results[0].receiptId);
    assert.ok(receipt);
    assert.equal(receipt.inputHash, expectedInputHash);

    // Single dispatch on a fresh target with identical shape produces the exact same inputHash
    const singleOut = dispatchBridgeJob(tmpDir, 'proj_hash_single', jobPayload);
    assert.equal(singleOut.ok, true);
    assert.equal(singleOut.inputHash, expectedInputHash);
    const singleDiskJob = JSON.parse(
      fs.readFileSync(path.join(tmpDir, 'projects', 'proj_hash_single', 'bridge', 'outbox', `${singleOut.job.jobId}.json`), 'utf-8')
    );
    assert.equal(singleDiskJob.inputHash, batchOut.results[0].inputHash);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('R101C-2: sensitive rewrite protects all lock blocks (core & canvas), protects dialogue verbatim, syncs CHAR_LOCK with recomputed lockHash, replaces exact offset, and escapes single quotes', () => {
  // 1. Non-CHAR lock blocks MUST be blocked on BOTH core and canvas (no bare slice mutation)
  const lockedText = [
    '[[SCENE_LOCK: 14岁少年旧房间，赤膊雕像靠墙]]',
    '[[PROP_LOCK: 12岁留下的旧木剑]]',
    '[[IDENTITY_LOCK: 15岁少年轮廓]]',
    '[[OUTFIT: 赤裸上半身短打]]',
    '对白：“我今年十四岁！”',
    '正文：地上鲜血四溅。',
  ].join('\n');

  const coreDet = detectSensitivePhrases(lockedText);
  const coreSceneHit = coreDet.findings.find((f) => f.ruleId === 'mr_minor_exact_age' && f.match === '14岁');
  const corePropHit = coreDet.findings.find((f) => f.ruleId === 'mr_minor_exact_age' && f.match === '12岁');
  const coreIdHit = coreDet.findings.find((f) => f.ruleId === 'mr_minor_exact_age' && f.match === '15岁');
  const coreOutfitHit = coreDet.findings.find((f) => f.ruleId === 'ec_bare_chest');
  const coreDlgHit = coreDet.findings.find((f) => f.inDialogue === true);
  assert.ok(coreSceneHit && corePropHit && coreIdHit && coreOutfitHit && coreDlgHit);
  assert.equal(coreDlgHit.autoRewriteAllowed, false);

  for (const [hit, expectedTag] of [
    [coreSceneHit, 'SCENE_LOCK'],
    [corePropHit, 'PROP_LOCK'],
    [coreIdHit, 'IDENTITY_LOCK'],
    [coreOutfitHit, 'OUTFIT'],
  ]) {
    const res = applyRewriteSuggestion(lockedText, hit, coreDet.findings);
    assert.equal(res.applied, false);
    assert.equal(res.lockType, expectedTag);
    assert.equal(res.text, lockedText);
  }
  const coreDlgRes = applyRewriteSuggestion(lockedText, coreDlgHit, coreDet.findings);
  assert.equal(coreDlgRes.applied, false);
  assert.equal(coreDlgRes.reason, 'dialogue_verbatim_protected');

  const coreBatch = applyAllRewriteSuggestions(lockedText, coreDet.findings);
  assert.equal(coreBatch.appliedCount, 1); // ONLY body 鲜血四溅
  assert.ok(coreBatch.text.includes('[[SCENE_LOCK: 14岁少年旧房间，赤膊雕像靠墙]]'));
  assert.ok(coreBatch.text.includes('[[PROP_LOCK: 12岁留下的旧木剑]]'));
  assert.ok(coreBatch.text.includes('[[IDENTITY_LOCK: 15岁少年轮廓]]'));
  assert.ok(coreBatch.text.includes('[[OUTFIT: 赤裸上半身短打]]'));
  assert.ok(coreBatch.text.includes('“我今年十四岁！”'));
  assert.ok(!coreBatch.text.includes('鲜血四溅'));
  assert.ok(coreBatch.blockedFindings.length >= 4);

  // Canvas mirror enforces the exact same semantics
  const cvDet = canvasSR.detectSensitivePhrases(lockedText);
  const cvDlgHit = cvDet.findings.find((f) => f.inDialogue === true);
  assert.ok(cvDlgHit);
  assert.equal(cvDlgHit.autoRewriteAllowed, false);
  const cvDlgRes = canvasSR.applyOne(lockedText, cvDlgHit);
  assert.equal(cvDlgRes.applied, false);
  assert.equal(cvDlgRes.reason, 'dialogue_verbatim_protected');

  const cvBatch = canvasSR.applyAll(lockedText, cvDet.findings);
  assert.equal(cvBatch.appliedCount, 1);
  assert.ok(cvBatch.text.includes('[[SCENE_LOCK: 14岁少年旧房间，赤膊雕像靠墙]]'));
  assert.ok(cvBatch.text.includes('[[PROP_LOCK: 12岁留下的旧木剑]]'));
  assert.ok(cvBatch.text.includes('[[IDENTITY_LOCK: 15岁少年轮廓]]'));
  assert.ok(cvBatch.text.includes('[[OUTFIT: 赤裸上半身短打]]'));
  assert.ok(cvBatch.text.includes('“我今年十四岁！”'));
  assert.ok(!cvBatch.text.includes('鲜血四溅'));
  assert.ok(cvBatch.blockedFindings.length >= 4);

  // 2. Exact-offset replacement inside CHAR_LOCK (duplicate word in same field: only second hit replaced!)
  const dupCard = {
    name: '阿山',
    age: '25岁',
    appearance: '石像赤膊轮廓，本人赤膊站立',
    outfit: '粗布短裤',
  };
  const dupLock = resolveCharacterLock(dupCard);
  const dupPrompt = `${dupLock.block}\n画面静默。`;
  const dupDet = detectSensitivePhrases(dupPrompt);
  const bareHits = dupDet.findings.filter((f) => f.ruleId === 'ec_bare_chest');
  assert.equal(bareHits.length, 2);

  // Single rewrite without card -> blocked on both core and canvas
  assert.equal(applyRewriteSuggestion(dupPrompt, bareHits[1], dupDet.findings).applied, false);
  const cvDupDet = canvasSR.detectSensitivePhrases(dupPrompt);
  const cvBareHits = cvDupDet.findings.filter((f) => f.ruleId === 'ec_bare_chest');
  assert.equal(canvasSR.applyOne(dupPrompt, cvBareHits[1]).applied, false);

  // Single rewrite of SECOND occurrence WITH card -> FIRST occurrence remains untouched, lockHash changes & validates
  const secondOnlyCore = applyRewriteSuggestion(dupPrompt, bareHits[1], dupDet.findings, { characters: [dupCard] });
  assert.equal(secondOnlyCore.applied, true);
  assert.equal(secondOnlyCore.lockHashRecomputed, true);
  assert.notEqual(secondOnlyCore.lockHash, dupLock.lockHash);
  assert.ok(secondOnlyCore.updatedCharacterCard.appearance.startsWith('石像赤膊轮廓，本人粗布短打敞怀'));
  assert.equal(validateImagePromptLocks(secondOnlyCore.text, { characters: secondOnlyCore.updatedCharacters }).ok, true);

  // Canvas CHAR_LOCK sync matches core lockHash verbatim
  const secondOnlyCanvas = canvasSR.applyOne(dupPrompt, cvBareHits[1], { characters: [dupCard] });
  assert.equal(secondOnlyCanvas.applied, true);
  assert.equal(secondOnlyCanvas.lockHashRecomputed, true);
  assert.equal(secondOnlyCanvas.lockHash, secondOnlyCore.lockHash);
  assert.equal(secondOnlyCanvas.updatedBlock, secondOnlyCore.updatedBlock);

  // 3. escHtml escapes single quotes
  assert.equal(canvasSR.escHtml(`a'b"c<d>e&f`), 'a&#39;b&quot;c&lt;d&gt;e&amp;f');
});

test('R101C-3: CORRUPT_JSON fails closed without overwriting receipts.json and returns structured error on bridge-accounts.json', () => {
  const tmpDir = makeTmpDir('rn-r101c-corrupt-');
  try {
    const projectId = 'proj_corrupt_rcpt';
    const projDir = path.join(tmpDir, 'projects', projectId);
    const inboxDir = path.join(projDir, 'bridge', 'inbox');
    fs.mkdirSync(inboxDir, { recursive: true });
    const corruptReceiptsBytes = Buffer.from('{bad-receipts-json!!!', 'utf-8');
    const receiptsPath = path.join(projDir, 'receipts.json');
    fs.writeFileSync(receiptsPath, corruptReceiptsBytes);
    fs.writeFileSync(path.join(inboxDir, 'shot1__wb_100_abc.png'), Buffer.from('fake-png-bytes'));

    const store = makeMemoryStore({ [projectId]: { id: projectId, nodes: [], edges: [], revision: 0 } });
    const scanRes = scanBridgeInbox(tmpDir, store, projectId);
    assert.equal(scanRes.ok, false);
    assert.equal(scanRes.error, 'CORRUPT_JSON');
    assert.equal(scanRes.code, 'CORRUPT_JSON');
    // Original corrupt receipts.json MUST keep exact bytes (never overwritten!)
    assert.deepEqual(fs.readFileSync(receiptsPath), corruptReceiptsBytes);
    assert.ok(fs.existsSync(`${receiptsPath}.corrupt`));
    // Store must not have been mutated with ingested takes
    assert.equal(store.get(projectId).revision, 0);

    // Corrupt bridge-accounts.json -> upsert/setActive/dispatchBridgeBatch return structured CORRUPT_JSON (never throw TypeError)
    const accountsPath = path.join(tmpDir, 'bridge-accounts.json');
    const corruptAccountsBytes = Buffer.from('{"accounts": [BROKEN', 'utf-8');
    fs.writeFileSync(accountsPath, corruptAccountsBytes);

    const upRes = upsertBridgeAccount(tmpDir, { id: 'acc_x', label: 'X', authUserIndex: 2 });
    assert.equal(upRes.ok, false);
    assert.equal(upRes.error, 'CORRUPT_JSON');

    const actRes = setActiveBridgeAccount(tmpDir, 'acc_0');
    assert.equal(actRes.ok, false);
    assert.equal(actRes.error, 'CORRUPT_JSON');

    const batchRes = dispatchBridgeBatch(tmpDir, 'proj_acc_corrupt', [
      { nodeId: 'n1', providerId: 'nano-banana-3-web', prompt: 'test prompt' },
    ]);
    assert.equal(batchRes.ok, false);
    assert.equal(batchRes.error, 'CORRUPT_JSON');
    assert.deepEqual(fs.readFileSync(accountsPath), corruptAccountsBytes);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('R101C-4 & R101C-5: tailFrameRelay preserves mediaFrames locator fields, rejects synthetic-only id, and rejects self-reported role=user without server proof', () => {
  const tmpDir = makeTmpDir('rn-r101c-tail-');
  try {
    // 1. Real candidate shape produced by createTailFrameRelayCandidate (no `path` or `url`!)
    const fakeSha = crypto.createHash('sha256').update('tail-frame-bytes').digest('hex');
    const candidate = createTailFrameRelayCandidate(
      {
        ok: true,
        id: 'seg1_tail_frame',
        uri: '/api/media/proj_tf/frames/seg1_last.png',
        mediaUrl: '/api/media/proj_tf/frames/seg1_last.png',
        relPath: 'frames/seg1_last.png',
        outputPath: path.join(tmpDir, 'frames', 'seg1_last.png'),
        sha256: fakeSha,
      },
      { id: 'seg1', sceneId: 'scene_a', location: '码头', timeOfDay: '夜' },
      { id: 'seg2', sceneId: 'scene_a', location: '码头', timeOfDay: '夜' },
    );
    assert.equal(hasRealReferenceBinding(candidate.tailFrame), true);

    // Isolated synthetic id with NO real locator MUST be rejected
    assert.equal(hasRealReferenceBinding({ id: 'fake_tail_frame' }), false);
    assert.equal(hasRealReferenceBinding({ id: 'seg1_tail_frame', name: '伪造尾帧' }), false);
    assert.equal(hasRealReferenceBinding({ id: 'seg1_tail_frame', path: '   ', url: '' }), false);

    // Self-reported confirmation.role === 'user' WITHOUT server opts.humanConfirmationVerified -> 403
    const spoofed = dispatchBridgeJob(tmpDir, 'proj_tf', {
      nodeId: 'n_spoof',
      providerId: 'flow-veo-web',
      kind: 'video',
      prompt: '承接 {{ref 1}} 继续前进',
      tailFrameRelay: {
        enabled: true,
        confirmation: { role: 'user', confirmed: true, confirmedBy: 'attacker' },
        tailFrame: candidate.tailFrame,
      },
    });
    assert.equal(spoofed.ok, false);
    assert.equal(spoofed.status, 403);
    assert.equal(spoofed.error, 'TAIL_FRAME_HUMAN_PROOF_REQUIRED');

    // Also spoofed flag inside payload body itself MUST NOT bypass verification
    const spoofedBodyFlag = dispatchBridgeJob(tmpDir, 'proj_tf', {
      nodeId: 'n_spoof_flag',
      providerId: 'flow-veo-web',
      kind: 'video',
      prompt: '承接 {{ref 1}} 继续前进',
      humanConfirmationVerified: true,
      tailFrameRelay: {
        enabled: true,
        confirmation: { role: 'user', confirmed: true },
        tailFrame: candidate.tailFrame,
      },
    });
    assert.equal(spoofedBodyFlag.ok, false);
    assert.equal(spoofedBodyFlag.status, 403);
    assert.equal(spoofedBodyFlag.error, 'TAIL_FRAME_HUMAN_PROOF_REQUIRED');

    // With server proof, synthetic-only id is STILL rejected as TAIL_FRAME_MISSING
    const fakeIdRejected = dispatchBridgeJob(
      tmpDir,
      'proj_tf',
      {
        nodeId: 'n_fake_id',
        providerId: 'flow-veo-web',
        kind: 'video',
        prompt: '承接 {{ref 1}} 继续前进',
        tailFrameRelay: {
          enabled: true,
          confirmation: { role: 'user', confirmed: true, confirmedBy: 'director' },
          tailFrame: { id: 'fake_tail_frame' },
        },
      },
      process.env,
      { humanConfirmationVerified: true },
    );
    assert.equal(fakeIdRejected.ok, false);
    assert.equal(fakeIdRejected.status, 400);
    assert.equal(fakeIdRejected.error, 'TAIL_FRAME_MISSING');

    // With server proof + real mediaFrames tailFrame -> succeeds and preserves uri/mediaUrl/relPath/outputPath/sha256
    const okRes = dispatchBridgeJob(
      tmpDir,
      'proj_tf',
      {
        nodeId: 'n_real_tf',
        providerId: 'flow-veo-web',
        kind: 'video',
        prompt: '承接 {{ref 1}} 继续前进',
        tailFrameRelay: {
          enabled: true,
          confirmation: { role: 'user', confirmed: true, confirmedBy: 'director' },
          tailFrame: candidate.tailFrame,
        },
      },
      process.env,
      { humanConfirmationVerified: true },
    );
    assert.equal(okRes.ok, true);
    assert.equal(okRes.tailFrameRelay.active, true);
    assert.equal(okRes.tailFrameRelay.tailFrame.uri, candidate.tailFrame.uri);
    assert.equal(okRes.tailFrameRelay.tailFrame.mediaUrl, candidate.tailFrame.mediaUrl);
    assert.equal(okRes.tailFrameRelay.tailFrame.relPath, candidate.tailFrame.relPath);
    assert.equal(okRes.tailFrameRelay.tailFrame.outputPath, candidate.tailFrame.outputPath);
    assert.equal(okRes.tailFrameRelay.tailFrame.sha256, fakeSha);
    assert.equal(okRes.referenceOrder[0].type, 'tail_frame');
    assert.equal(okRes.referenceOrder[0].bound, true);
    assert.equal(okRes.referenceOrder[0].uri, candidate.tailFrame.uri);
    assert.equal(okRes.referenceOrder[0].mediaUrl, candidate.tailFrame.mediaUrl);
    assert.equal(okRes.referenceOrder[0].relPath, candidate.tailFrame.relPath);
    assert.equal(okRes.referenceOrder[0].outputPath, candidate.tailFrame.outputPath);
    assert.equal(okRes.referenceOrder[0].sha256, fakeSha);

    const norm = normalizeReferenceOrder([candidate.tailFrame]);
    assert.equal(norm.entries[0].bound, true);
    assert.equal(norm.entries[0].sha256, fakeSha);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('R101C-6: promoteQueuedTasks issues executorId/leaseToken and releaseQueueTaskLease enforces token fail-closed', () => {
  const tmpDir = makeTmpDir('rn-r101c-lease-');
  try {
    // autoStart: true triggers promoteQueuedTasks immediately
    const enq = enqueueQueueTask(tmpDir, { modality: 'image', title: '自动提权租约测试', autoStart: true });
    assert.equal(enq.ok, true);
    assert.equal(enq.task.status, 'running');
    assert.ok(enq.task.executorId, 'promoted task must have executorId');
    assert.ok(enq.task.leaseToken && enq.task.leaseToken.startsWith('lease_'), 'promoted task must have leaseToken');
    assert.ok(enq.task.heartbeatAt);
    assert.ok(enq.task.leaseExpiresAt);

    // Release without token or with wrong token MUST be rejected
    const noTok = releaseQueueTaskLease(tmpDir, enq.task.id, { executorId: enq.task.executorId });
    assert.equal(noTok.ok, false);
    assert.equal(noTok.error, 'LEASE_TOKEN_REQUIRED');

    const badTok = releaseQueueTaskLease(tmpDir, enq.task.id, { executorId: enq.task.executorId, leaseToken: 'lease_wrong' });
    assert.equal(badTok.ok, false);
    assert.equal(badTok.error, 'LEASE_TOKEN_MISMATCH');

    const badOwner = releaseQueueTaskLease(tmpDir, enq.task.id, { executorId: 'other-worker', leaseToken: enq.task.leaseToken });
    assert.equal(badOwner.ok, false);
    assert.equal(badOwner.error, 'LEASE_OWNER_MISMATCH');

    // Correct owner + token succeeds
    const okRel = releaseQueueTaskLease(tmpDir, enq.task.id, {
      executorId: enq.task.executorId,
      leaseToken: enq.task.leaseToken,
      reason: 'clean handoff',
    });
    assert.equal(okRel.ok, true);
    assert.equal(okRel.task.status, 'queued');

    // Claimed task also enforces leaseToken on release & heartbeat
    const claimed = claimQueueTask(tmpDir, { taskId: enq.task.id, executorId: 'worker-a' });
    assert.equal(claimed.ok, true);
    assert.equal(heartbeatQueueTask(tmpDir, enq.task.id, { executorId: 'worker-a' }).error, 'LEASE_TOKEN_REQUIRED');
    assert.equal(releaseQueueTaskLease(tmpDir, enq.task.id, { executorId: 'worker-a' }).error, 'LEASE_TOKEN_REQUIRED');
    const rel2 = releaseQueueTaskLease(tmpDir, enq.task.id, { executorId: 'worker-a', leaseToken: claimed.leaseToken });
    assert.equal(rel2.ok, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('R101C-7: exported recovery, redaction, inbox upload, release, rework triage, queue handlers & async lock all execute cleanly', async () => {
  const tmpDir = makeTmpDir('rn-r101c-handlers-');
  try {
    const projectId = 'proj_handlers';
    // 1. Concurrent async dispatches under withReceiptsLockAsync do not corrupt receipts.json
    const [d1, d2] = await Promise.all([
      dispatchBridgeJobAsync(tmpDir, projectId, { nodeId: 'n_a', providerId: 'nano-banana-3-web', prompt: '镜头A' }),
      dispatchBridgeJobAsync(tmpDir, projectId, { nodeId: 'n_b', providerId: 'nano-banana-3-web', prompt: '镜头B' }),
    ]);
    assert.equal(d1.ok, true);
    assert.equal(d2.ok, true);
    const jobId = d1.job.jobId;
    const receiptId = d1.receiptId;

    // 2. External handle + recovery plan + download expired (async locked)
    const emptyHandle = await handleBridgeExternalHandle(tmpDir, projectId, jobId, {});
    assert.equal(emptyHandle.ok, false);
    assert.equal(emptyHandle.error, 'EXTERNAL_HANDLE_REQUIRED');

    const recHandle = await handleBridgeExternalHandle(tmpDir, projectId, jobId, {
      externalTaskUrl: 'https://labs.google/fx/task/123?access_token=SUPER_SECRET_TOKEN&sig=XYZ',
      externalHandle: 'handle_abc',
    });
    assert.equal(recHandle.ok, true);
    assert.ok(!recHandle.job.externalTaskUrl.includes('SUPER_SECRET_TOKEN'));

    const plan1 = await handleBridgeRecoveryPlan(tmpDir, projectId, jobId);
    assert.equal(plan1.ok, true);
    assert.equal(plan1.action, 'poll_status_only');
    assert.equal(plan1.resubmitAllowed, false);

    const exp = await handleBridgeDownloadExpired(tmpDir, projectId, jobId, {
      reason: 'expired Bearer SECRET_EXP_999',
      expiredUrl: 'https://cdn.example.com/v.mp4?signature=LEAK',
    });
    assert.equal(exp.ok, true);
    assert.equal(exp.action, 'refresh_status_only');
    const plan2 = await handleBridgeRecoveryPlan(tmpDir, projectId, jobId);
    assert.equal(plan2.action, 'refresh_status_only');

    // 3. Task log append/read redacts secrets
    const logWrite = handleBridgeTaskLogAppend(tmpDir, projectId, jobId, {
      event: 'probe',
      message: 'failed with Bearer REAL_BEARER_12345',
      token: 'SHOULD_BE_DROPPED',
      callbackUrl: 'https://example.com/cb?api_key=DROP_ME',
    });
    assert.equal(logWrite.ok, true);
    const logRead = handleBridgeTaskLogRead(tmpDir, projectId, jobId);
    assert.equal(logRead.ok, true);
    const probeEntry = logRead.entries.find((e) => e.event === 'probe');
    assert.ok(probeEntry);
    assert.equal(probeEntry.token, undefined);
    assert.ok(!JSON.stringify(probeEntry).includes('REAL_BEARER_12345'));
    assert.ok(!JSON.stringify(probeEntry).includes('DROP_ME'));

    // 4. Inbox upload rejects bad base64, checks sha256, rejects conflicting overwrite
    const badB64 = await handleBridgeInboxUpload(tmpDir, projectId, `n_a__${jobId}.png`, '!!!not-base64!!!');
    assert.equal(badB64.ok, false);
    assert.equal(badB64.error, 'INVALID_BASE64_CONTENT');

    const payloadBytes = Buffer.from('real-image-content-v1');
    const payloadSha = crypto.createHash('sha256').update(payloadBytes).digest('hex');
    const mismatch = await handleBridgeInboxUpload(tmpDir, projectId, `n_a__${jobId}.png`, payloadBytes.toString('base64'), {
      expectedSha256: '0'.repeat(64),
    });
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.error, 'INBOX_SHA256_MISMATCH');

    const uploaded = await handleBridgeInboxUpload(tmpDir, projectId, `n_a__${jobId}.png`, payloadBytes.toString('base64'), {
      expectedSha256: payloadSha,
    });
    assert.equal(uploaded.ok, true);
    assert.equal(uploaded.sha256, payloadSha);

    const conflict = await handleBridgeInboxUpload(tmpDir, projectId, `n_a__${jobId}.png`, Buffer.from('tampered-v2'));
    assert.equal(conflict.ok, false);
    assert.equal(conflict.error, 'INBOX_FILE_CONFLICT');

    // 5. Release receipt requires human proof
    const deniedRel = await handleBridgeReleaseReceiptAsync(tmpDir, projectId, receiptId, { status: 'failed' });
    assert.equal(deniedRel.ok, false);
    assert.equal(deniedRel.status, 403);
    assert.equal(deniedRel.error, 'HUMAN_PROOF_REQUIRED');

    const okRel = await handleBridgeReleaseReceiptAsync(
      tmpDir,
      projectId,
      receiptId,
      { status: 'cancelled', reason: 'manual stop Bearer XYZ' },
      { humanConfirmationVerified: true },
    );
    assert.equal(okRel.ok, true);
    assert.equal(okRel.released, true);

    // 6. 5-tier rework triage with 3-strike stop-loss
    const missingIssue = handleReworkTriage({});
    assert.equal(missingIssue.ok, false);
    assert.equal(missingIssue.error, 'ISSUE_TYPE_REQUIRED');

    const triage = handleReworkTriage({ issueType: 'face_drift', samePromptRetries: 3, previousTier: 1 });
    assert.equal(triage.ok, true);
    assert.equal(triage.layer.layer, 'identity');
    assert.equal(triage.triage.stopLoss, true);
    assert.equal(triage.triage.mustStopSamePrompt, true);
    assert.equal(triage.triage.allowSamePromptRetry, false);
    assert.equal(triage.triage.tier, 2);

    // 7. Queue handlers (external handle / download expired / redacted log)
    const qEnq = enqueueQueueTask(tmpDir, { modality: 'video', title: '队列恢复句柄测试', autoStart: false });
    const qBad = handleQueueExternalHandle(tmpDir, qEnq.task.id, {});
    assert.equal(qBad.ok, false);
    assert.equal(qBad.error, 'EXTERNAL_HANDLE_REQUIRED');

    const qHandle = handleQueueExternalHandle(tmpDir, qEnq.task.id, {
      externalTaskUrl: 'https://labs.google/fx/q/99?token=Q_SECRET',
    });
    assert.equal(qHandle.ok, true);
    assert.ok(!qHandle.task.externalTaskUrl.includes('Q_SECRET'));

    const qExp = handleQueueDownloadExpired(tmpDir, qEnq.task.id, { reason: '410 gone api_key=Q_KEY' });
    assert.equal(qExp.ok, true);
    assert.equal(qExp.action, 'refresh_status_only');

    handleQueueTaskLogAppend(tmpDir, qEnq.task.id, { event: 'q_diag', note: 'cookie=Q_COOKIE', secret: 'DROP' });
    const qLogs = handleQueueTaskLogRead(tmpDir, qEnq.task.id);
    assert.equal(qLogs.ok, true);
    assert.ok(!JSON.stringify(qLogs.entries).includes('Q_COOKIE'));
    assert.ok(!JSON.stringify(qLogs.entries).includes('DROP'));

    // 8. Direct withReceiptsLockAsync serialization sanity check
    const order = [];
    await Promise.all([
      withReceiptsLockAsync(tmpDir, projectId, async () => {
        order.push('a1');
        await new Promise((r) => setTimeout(r, 20));
        order.push('a2');
      }),
      withReceiptsLockAsync(tmpDir, projectId, async () => {
        order.push('b1');
        order.push('b2');
      }),
    ]);
    assert.deepEqual(order, ['a1', 'a2', 'b1', 'b2']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('R101C-8: HTTP integration for newly wired bridge/queue/rework routes, humanProof & code rotation, and %ZZ 400', async () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const serverPath = path.join(repoRoot, 'server/index.mjs');
  const loopback = ['127', '0', '0', '1'].join('.');
  const token = 'r101c-http-token';
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r101c-http-'));
  const urlRe = new RegExp(`http://${loopback.replace(/\./g, '\\.')}:(\\d+)`);

  const child = spawn(process.execPath, [serverPath], {
    cwd: repoRoot,
    env: {
      ...process.env,
      HOST: loopback,
      PORT: '0',
      DATA_DIR: tmpDir,
      REELNODE_ACCESS_TOKEN: token,
      REELNODE_HUMAN_REVIEW_TOKEN: '',
      REELNODE_CORS_ORIGIN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const baseUrl = await new Promise((resolve, reject) => {
    let out = '';
    let err = '';
    const t = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Server start timeout: ${out} ${err}`));
    }, 8000);
    child.stdout.on('data', (chunk) => {
      out += chunk.toString();
      const m = urlRe.exec(out);
      if (m) {
        clearTimeout(t);
        resolve(`http://${loopback}:${m[1]}`);
      }
    });
    child.stderr.on('data', (chunk) => { err += chunk.toString(); });
    child.on('exit', (code) => {
      clearTimeout(t);
      if (!urlRe.test(out)) reject(new Error(`Server exited early (${code}): ${err}`));
    });
  });

  const authHeaders = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
  const codePath = path.join(tmpDir, '.human-review-code');
  const readCode = () => fs.readFileSync(codePath, 'utf-8').trim();
  const projectId = 'proj_r101c_http';

  try {
    // Unauthenticated call to new routes MUST return 401
    const unauth = await fetch(`${baseUrl}/api/rework/triage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ issueType: 'face_drift' }),
    });
    assert.equal(unauth.status, 401);

    // Malformed %ZZ path segment returns 400 INVALID_PATH_ENCODING without crashing
    const badEnc = await fetch(`${baseUrl}/api/bridge/jobs/%ZZ/recovery?projectId=${projectId}`, {
      headers: authHeaders,
    });
    assert.equal(badEnc.status, 400);
    assert.equal((await badEnc.json()).code, 'INVALID_PATH_ENCODING');

    // Dispatch a bridge job -> test handle, recovery, download-expired, logs, inbox upload
    const disp = await fetch(`${baseUrl}/api/bridge/dispatch`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        projectId,
        nodeId: 'n_http_1',
        providerId: 'nano-banana-3-web',
        prompt: '室内人物站姿定妆照',
      }),
    });
    assert.equal(disp.status, 200);
    const dispJson = await disp.json();
    const jobId = dispJson.job.jobId;
    const receiptId = dispJson.receipt.receiptId;

    const handleRes = await fetch(`${baseUrl}/api/bridge/jobs/${encodeURIComponent(jobId)}/handle`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        projectId,
        externalTaskUrl: 'https://gemini.google.com/app/job42?token=DROP_ME',
      }),
    });
    assert.equal(handleRes.status, 200);
    const handleJson = await handleRes.json();
    assert.ok(!handleJson.job.externalTaskUrl.includes('DROP_ME'));

    const recRes = await fetch(`${baseUrl}/api/bridge/jobs/${encodeURIComponent(jobId)}/recovery?projectId=${projectId}`, {
      headers: authHeaders,
    });
    assert.equal(recRes.status, 200);
    const recJson = await recRes.json();
    assert.equal(recJson.action, 'poll_status_only');
    assert.equal(recJson.resubmitAllowed, false);

    const expRes = await fetch(`${baseUrl}/api/bridge/jobs/${encodeURIComponent(jobId)}/download-expired`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ projectId, reason: '410 expired api_key=HIDE_ME' }),
    });
    assert.equal(expRes.status, 200);
    const expJson = await expRes.json();
    assert.equal(expJson.action, 'refresh_status_only');

    const logPost = await fetch(`${baseUrl}/api/bridge/jobs/${encodeURIComponent(jobId)}/logs`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ projectId, event: 'http_note', note: 'Bearer SECRET123', token: 'DROP' }),
    });
    assert.equal(logPost.status, 201);

    const logGet = await fetch(`${baseUrl}/api/bridge/jobs/${encodeURIComponent(jobId)}/logs?projectId=${projectId}`, {
      headers: authHeaders,
    });
    assert.equal(logGet.status, 200);
    const logJson = await logGet.json();
    assert.ok(logJson.entries.some((e) => e.event === 'http_note'));
    assert.ok(!JSON.stringify(logJson.entries).includes('SECRET123'));

    // Inbox upload with sha256 check
    const rawBuf = Buffer.from('r101c-http-media-bytes');
    const sha = crypto.createHash('sha256').update(rawBuf).digest('hex');
    const upRes = await fetch(`${baseUrl}/api/bridge/inbox/upload`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        projectId,
        filename: `n_http_1__${jobId}.png`,
        contentBase64: rawBuf.toString('base64'),
        expectedSha256: sha,
      }),
    });
    assert.equal(upRes.status, 201);
    assert.equal((await upRes.json()).sha256, sha);

    // Receipt release MUST reject body-spoofed humanConfirmationVerified & succeed + rotate code with header
    const relSpoof = await fetch(`${baseUrl}/api/bridge/receipts/${encodeURIComponent(receiptId)}/release`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        projectId,
        status: 'cancelled',
        humanConfirmationVerified: true,
        humanProof: true,
      }),
    });
    assert.equal(relSpoof.status, 403);
    assert.equal((await relSpoof.json()).error, 'HUMAN_PROOF_REQUIRED');

    const codeBefore = readCode();
    const relOk = await fetch(`${baseUrl}/api/bridge/receipts/${encodeURIComponent(receiptId)}/release`, {
      method: 'POST',
      headers: {
        ...authHeaders,
        'x-reelnode-human-confirmation': codeBefore,
      },
      body: JSON.stringify({ projectId, status: 'cancelled', reason: 'http manual release' }),
    });
    assert.equal(relOk.status, 200);
    assert.equal((await relOk.json()).released, true);
    assert.notEqual(readCode(), codeBefore, 'confirmation_code must rotate after successful release');

    // Rework triage route
    const triRes = await fetch(`${baseUrl}/api/rework/triage`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ issueType: 'face_drift', samePromptRetries: 3, previousTier: 1 }),
    });
    assert.equal(triRes.status, 200);
    const triJson = await triRes.json();
    assert.equal(triJson.triage.stopLoss, true);

    // Queue handle / download-expired / logs routes
    const enqRes = await fetch(`${baseUrl}/api/queue`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ modality: 'video', title: 'HTTP queue recovery', autoStart: false }),
    });
    assert.equal(enqRes.status, 201);
    const taskId = (await enqRes.json()).task.id;

    const qHandleRes = await fetch(`${baseUrl}/api/queue/${encodeURIComponent(taskId)}/handle`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ externalTaskUrl: 'https://labs.google/fx/t/1?token=QHIDE' }),
    });
    assert.equal(qHandleRes.status, 200);
    assert.ok(!(await qHandleRes.json()).task.externalTaskUrl.includes('QHIDE'));

    const qExpRes = await fetch(`${baseUrl}/api/queue/${encodeURIComponent(taskId)}/download-expired`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ reason: '410 gone' }),
    });
    assert.equal(qExpRes.status, 200);
    assert.equal((await qExpRes.json()).action, 'refresh_status_only');

    const qLogPost = await fetch(`${baseUrl}/api/queue/${encodeURIComponent(taskId)}/logs`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ event: 'q_http', note: 'cookie=QDROP' }),
    });
    assert.equal(qLogPost.status, 201);

    const qLogGet = await fetch(`${baseUrl}/api/queue/${encodeURIComponent(taskId)}/logs`, {
      headers: authHeaders,
    });
    assert.equal(qLogGet.status, 200);
    const qLogJson = await qLogGet.json();
    assert.ok(qLogJson.entries.some((e) => e.event === 'q_http'));
    assert.ok(!JSON.stringify(qLogJson.entries).includes('QDROP'));

    // batch dispatch with tailFrameRelay rejects body spoof and rotates confirmation code on success
    const codeBatchBefore = readCode();
    const batchSpoof = await fetch(`${baseUrl}/api/bridge/dispatch-batch`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        projectId,
        humanConfirmationVerified: true,
        jobs: [{
          nodeId: 'n_batch_tf',
          providerId: 'flow-veo-web',
          kind: 'video',
          prompt: '承接 {{ref 1}} 前进',
          tailFrameRelay: {
            enabled: true,
            confirmation: { role: 'user', confirmed: true },
            tailFrame: { path: 'frames/shot1_last.png' },
          },
        }],
      }),
    });
    assert.equal(batchSpoof.status, 403);
    assert.equal((await batchSpoof.json()).error, 'TAIL_FRAME_HUMAN_PROOF_REQUIRED');

    const batchOk = await fetch(`${baseUrl}/api/bridge/dispatch-batch`, {
      method: 'POST',
      headers: {
        ...authHeaders,
        'x-reelnode-human-confirmation': codeBatchBefore,
      },
      body: JSON.stringify({
        projectId,
        jobs: [{
          nodeId: 'n_batch_tf',
          providerId: 'flow-veo-web',
          kind: 'video',
          prompt: '承接 {{ref 1}} 前进',
          tailFrameRelay: {
            enabled: true,
            confirmation: { role: 'user', confirmed: true },
            tailFrame: { path: 'frames/shot1_last.png' },
          },
        }],
      }),
    });
    assert.equal(batchOk.status, 200);
    assert.notEqual(readCode(), codeBatchBefore, 'confirmation_code must rotate after successful batch dispatch');
  } finally {
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
