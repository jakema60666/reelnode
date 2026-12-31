import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  stripUnlistedCharacterClauses,
  stripSceneAppearanceFragments,
  sanitizeFramePrompt,
  resolveCharacterLock,
  validateImagePromptLocks,
} from '../src/core/imagePromptLock.js';
import { stripStyleInjection } from '../src/core/stylePacksAndViews.js';
import {
  stripCharacterNames,
  compileSeedance,
  compileH3Ref2VA,
  SEEDANCE_BLOCK_ORDER,
  SEEDANCE_CAMERA_NON_INHERIT_LINE,
  H3_CAMERA_MOVEMENTS,
  H3_RETENTION_TERMS,
  mapH3CameraMovement,
  mapH3RetentionTerm,
} from '../src/core/protocolPromptCompiler.js';
import {
  detectSensitivePhrases,
  applyRewriteSuggestion,
  applyAllRewriteSuggestions,
} from '../src/core/sensitiveRewrite.js';
import {
  REWORK_TRIAGE_TIERS,
  REWORK_STOP_LOSS_SAME_PROMPT_LIMIT,
  classifyReworkIssueLayer,
  triageReworkFailure,
} from '../src/core/reviewRework.js';
import { compileH3JobSpec } from '../server/minimaxH3Adapter.mjs';
import {
  maskSecrets,
  sanitizeLogUrl,
  mediaErrorMessage,
  loadReceiptsLedger,
  listBridgeAccounts,
  dispatchBridgeJob,
  dispatchBridgeJobAsync,
  withReceiptsLockAsync,
  recordBridgeExternalHandle,
  markBridgeDownloadExpired,
  planBridgeRecovery,
  writeBridgeInboxFile,
  scanBridgeInbox,
  appendBridgeTaskLog,
  readBridgeTaskLog,
} from '../server/webBridge.mjs';
import {
  enqueueQueueTask,
  listQueueTasks,
  claimQueueTask,
  heartbeatQueueTask,
  completeQueueTask,
  failQueueTask,
  cancelQueueTask,
  retryQueueTask,
  resumeQueueTask,
  recordTaskExternalHandle,
  markTaskDownloadExpired,
  readQueueTaskLog,
} from '../server/taskQueue.mjs';
import { createJsonProjectStore } from '../server/core.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.');

function makeTmpDir(prefix = 'rn-r100c2-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeMiniEl(id = '', tag = 'div') {
  return {
    id,
    tagName: tag.toUpperCase(),
    value: '',
    innerHTML: '',
    textContent: '',
    style: {},
    classList: { add() {}, remove() {}, contains() { return false; } },
    addEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    appendChild(c) { return c; },
    prepend(c) { return c; },
  };
}

function loadCanvasHuobaoApi() {
  const win = { innerWidth: 1280, innerHeight: 800, addEventListener() {} };
  const sandbox = {
    window: win,
    state: { projectId: 'proj_c2', nodes: [], edges: [] },
    selectedIds: new Set(),
    toast() {},
    saveLocal() {},
    document: {
      readyState: 'complete',
      body: makeMiniEl('body', 'body'),
      getElementById() { return null; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      createElement(t) { return makeMiniEl('', t); },
      addEventListener() {},
    },
    console,
    setTimeout,
    clearTimeout,
    fetch,
    URL,
  };
  win.document = sandbox.document;
  vm.runInContext(
    fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-huobao-prompt.js'), 'utf-8'),
    vm.createContext(sandbox),
    { filename: 'canvas/mvp-huobao-prompt.js' },
  );
  return win.ReelNodeHuobaoPrompt;
}

function loadCanvasReferenceApi(nodes = [], edges = []) {
  const win = { innerWidth: 1280, innerHeight: 800 };
  const sandbox = {
    window: win,
    state: { projectId: 'proj_ref_p18', nodes, edges },
    selectedIds: new Set(),
    mediaCache: {},
    toast() {},
    logActivity() {},
    saveLocal() {},
    renderNodes() {},
    renderInspector() {},
    escapeHtml: (s) => String(s ?? ''),
    escapeAttr: (s) => String(s ?? ''),
    document: {
      readyState: 'complete',
      getElementById() { return null; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      createElement(t) { return makeMiniEl('', t); },
      addEventListener() {},
    },
    console,
    URL,
    fetch,
    encodeURIComponent,
    decodeURIComponent,
  };
  win.document = sandbox.document;
  vm.runInContext(
    fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-reference.js'), 'utf-8'),
    vm.createContext(sandbox),
    { filename: 'canvas/mvp-reference.js' },
  );
  return win;
}

async function startRealServer(tmpDir, token) {
  const serverPath = fileURLToPath(new URL('../server/index.mjs', import.meta.url));
  const child = spawn(process.execPath, [serverPath], {
    env: { ...process.env, HOST: LOOPBACK_IPV4, PORT: '0', DATA_DIR: tmpDir, REELNODE_ACCESS_TOKEN: token },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const baseUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server start timeout')), 8000);
    let out = '';
    child.stdout.on('data', (chunk) => {
      out += String(chunk);
      const m = /listening on (http:\/\/[^\s]+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve(m[1].replace(/\/+$/, ''));
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited early ${code}: ${out}`));
    });
  });
  return {
    baseUrl,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    async stop() {
      if (child.exitCode !== null) return;
      await new Promise((resolve) => {
        child.once('exit', resolve);
        child.kill('SIGTERM');
      });
    },
  };
}

test('P1-4: sanitizer boundary matching prevents false-positive stripping, keeps scene non-garment text, removes Chinese "the character", and exposes webBridge sanitizeReport', async () => {
  const canvasApi = loadCanvasHuobaoApi();

  // 1. Single-char names (明/小/风/月/林) MUST NOT delete clauses containing 明亮/小心/微风/月光/树林
  const sampleText = '画面：明亮的厅堂，小心推开木门，微风拂过窗棂，月光洒在树林边缘，@顾沉 站在阴影处。';
  const cleanOpts = {
    listedCharacters: ['林默'],
    knownCharacters: ['明', '小', '风', '月', '林', '顾沉', '林深'],
  };
  const coreRes = stripUnlistedCharacterClauses(sampleText, cleanOpts);
  const canvasRes = canvasApi.stripUnlistedCharacterClauses(sampleText, cleanOpts);

  for (const word of ['明亮的厅堂', '小心推开木门', '微风拂过窗棂', '月光洒在树林边缘']) {
    assert.ok(coreRes.text.includes(word), `core must preserve "${word}"`);
    assert.ok(canvasRes.text.includes(word), `canvas mirror must preserve "${word}"`);
  }
  assert.ok(!coreRes.text.includes('顾沉'), 'real unlisted @full-name must be stripped');
  assert.ok(!canvasRes.text.includes('顾沉'), 'canvas mirror must strip real unlisted @full-name');
  assert.ok(coreRes.warnings.length > 0 && coreRes.ambiguous.length > 0, 'single-char matches reported as warnings');
  assert.ok(coreRes.warnings.every((w) => w.code === 'sanitizer_ambiguous_character_match'));

  // 2. Multi-char name embedded inside compound word (树林深处 contains 林深) -> warn only, DO NOT strip
  const embedded = '远景：树林深处雾气弥漫，林深站在石阶上。';
  const embRes = stripUnlistedCharacterClauses(embedded, {
    listedCharacters: [],
    knownCharacters: ['林深'],
  });
  assert.ok(embRes.text.includes('树林深处雾气弥漫'), 'embedded compound must stay intact');
  assert.ok(!embRes.text.includes('林深站在石阶上'), 'bounded full-name clause must be stripped');
  assert.ok(embRes.ambiguous.some((a) => a.character === '林深' && a.reason === 'ambiguous_boundary'));

  // 3. SCENE_APPEARANCE_FRAGMENT_RES requires garment noun (no swallowing non-garment text after 身着/穿着)
  const sceneText = '场景：古镇石壁，身着复古气息的门楣雕刻，穿着讲究的木桌，身穿青色长袍。';
  const scCore = stripSceneAppearanceFragments(sceneText, { target: 'scene' });
  const scCanvas = canvasApi.stripSceneAppearanceFragments(sceneText, { target: 'scene' });
  assert.ok(scCore.text.includes('身着复古气息的门楣雕刻'), 'non-garment after 身着 must NOT be swallowed');
  assert.ok(scCore.text.includes('穿着讲究的木桌'), 'non-garment after 穿着 must NOT be swallowed');
  assert.ok(!scCore.text.includes('身穿青色长袍'), 'actual garment fragment must still be stripped');
  assert.equal(scCanvas.text, scCore.text);

  // 4. protocolPromptCompiler replaces Chinese names with Chinese placeholders (NO "the character") & preserves 明亮/微风
  const strippedZh = stripCharacterNames('明在明亮大厅里看着林深，微风吹动@顾沉的衣袖', ['明', '林深', '顾沉']);
  assert.ok(!strippedZh.includes('the character'), 'must not insert English "the character"');
  assert.ok(strippedZh.includes('明亮大厅'), 'single-char 明 must not corrupt 明亮');
  assert.ok(strippedZh.includes('角色B'), '林深 should map to Chinese placeholder');
  assert.ok(strippedZh.includes('角色C') || strippedZh.includes('角色'), '@顾沉 should map to Chinese placeholder');

  // 5. webBridge sanitizeFramePrompt report_only vs explicit applySanitizer:true consistency over REAL HTTP
  const tmpDir = makeTmpDir('rn-r100c2-p14-');
  const srv = await startRealServer(tmpDir, 'tok-p14');
  try {
    const rawPrompt = '场景：石阶走廊，明亮的灯光，身穿青色长袍，顾沉站在门口。';
    const rReport = await fetch(`${srv.baseUrl}/api/bridge/dispatch`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        projectId: 'proj_p14',
        nodeId: 'n_rep',
        providerId: 'nano-banana-3-web',
        prompt: rawPrompt,
        characterNames: ['明', '顾沉'],
        listedCharacters: ['林默'],
      }),
    });
    assert.equal(rReport.status, 200);
    const dReport = await rReport.json();
    assert.equal(dReport.sanitizeReport.mode, 'report_only');
    assert.equal(dReport.sanitizeReport.applied, false);
    assert.equal(dReport.sanitizeReport.wouldChange, true);
    assert.equal(stripStyleInjection(dReport.finalPrompt), rawPrompt, 'report_only must NOT silently mutate user prompt (style injection is dispatch-only)');
    assert.match(dReport.finalPrompt, /【画风·最高优先级】/);
    assert.ok(dReport.sanitizeReport.removed.length > 0);
    assert.ok(dReport.sanitizeReport.ambiguous.length > 0);

    // Explicit opt-in applySanitizer:true -> finalPrompt == cleanedText == outbox JSON
    const dApplied = dispatchBridgeJob(tmpDir, 'proj_p14', {
      nodeId: 'n_app',
      providerId: 'nano-banana-3-web',
      prompt: rawPrompt,
      characterNames: ['明', '顾沉'],
      listedCharacters: ['林默'],
      applySanitizer: true,
    });
    assert.equal(dApplied.ok, true);
    assert.equal(dApplied.sanitizeReport.mode, 'applied');
    assert.equal(dApplied.sanitizeReport.applied, true);
    assert.equal(stripStyleInjection(dApplied.finalPrompt), dApplied.sanitizeReport.cleanedText);
    assert.ok(dApplied.finalPrompt.includes('明亮的灯光'));
    assert.ok(!dApplied.finalPrompt.includes('顾沉站在门口'));
    const diskJob = JSON.parse(
      fs.readFileSync(path.join(tmpDir, 'projects', 'proj_p14', 'bridge', 'outbox', `${dApplied.job.jobId}.json`), 'utf-8'),
    );
    assert.equal(diskJob.finalPrompt, dApplied.finalPrompt);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('P1-5: mr_minor_exact_age rewrite inside CHAR_LOCK either syncs card + recomputes lockHash (passes validation) or blocks cleanly', () => {
  const card = {
    name: '贺平生',
    age: '14岁',
    appearance: '十四岁少年，面色清秀',
    outfit: '粗布短打',
  };
  const lock = resolveCharacterLock(card);
  const prompt = `${lock.block}\n首帧画面：他低头站立。`;

  // Verify initially valid
  assert.equal(validateImagePromptLocks(prompt, { characters: [card] }).ok, true);

  const det = detectSensitivePhrases(prompt);
  const ageFindings = det.findings.filter((f) => f.ruleId === 'mr_minor_exact_age');
  assert.ok(ageFindings.length >= 1, 'should detect minor exact age inside CHAR_LOCK');

  // 1. Without characterCard -> explicitly BLOCKED (no silent hash corruption!)
  const blockedSingle = applyRewriteSuggestion(prompt, ageFindings[0], det.findings);
  assert.equal(blockedSingle.applied, false);
  assert.equal(blockedSingle.reason, 'char_lock_requires_card_update');
  assert.equal(blockedSingle.text, prompt);
  assert.ok(blockedSingle.message.includes('角色卡'));

  const blockedBatch = applyAllRewriteSuggestions(prompt, det.findings);
  assert.equal(blockedBatch.appliedCount, 0);
  assert.ok(blockedBatch.blockedFindings.length >= 1);
  assert.equal(blockedBatch.text, prompt);

  // 2. With characterCard -> syncs card fields & recomputes lockHash so validateImagePromptLocks PASSES
  const syncedBatch = applyAllRewriteSuggestions(prompt, det.findings, { characters: [card] });
  assert.ok(syncedBatch.appliedCount >= 1);
  assert.equal(syncedBatch.lockHashRecomputed, true);
  assert.equal(syncedBatch.updatedCharacters[0].age, '少年');
  assert.ok(!syncedBatch.text.includes('14岁'));
  assert.ok(!syncedBatch.text.includes('十四岁'));
  assert.ok(!syncedBatch.text.includes('少年少年'), 'must avoid duplicated 少年少年');

  const revalidated = validateImagePromptLocks(syncedBatch.text, { characters: syncedBatch.updatedCharacters });
  assert.equal(revalidated.ok, true, `validateImagePromptLocks must pass after sync: ${JSON.stringify(revalidated.missing)}`);
  assert.notEqual(syncedBatch.updatedCharacters[0].lockHash, lock.lockHash);
  // Original card object must remain unmutated
  assert.equal(card.age, '14岁');
});

test('P1-6: Seedance 13-block order, H3 3-key/6-key + <d> lip-lock + fixed vocab, and 5-tier rework triage with 3-strike stop-loss', () => {
  // 1. Seedance 13-block structured output
  const sd = compileSeedance({
    scene: '深夜天台',
    action: '林默拔剑向前迈步',
    characters: ['林默', '顾沉'],
    dialogue: '林默：站住',
    sfx: '狂风呼啸',
    bgm: '低沉鼓点',
    shotSize: '近景',
    durationSec: 6,
  }, { referenceImages: ['a.png', 'b.png'], hasSceneRef: true });

  assert.equal(SEEDANCE_BLOCK_ORDER.length, 13);
  assert.equal(sd.blockOrder.length, 13);
  assert.ok(sd.blocks.length >= 9);
  for (let i = 1; i < sd.blocks.length; i += 1) {
    assert.ok(sd.blocks[i].index > sd.blocks[i - 1].index, 'blocks must stay strictly ordered');
  }
  assert.equal(sd.diagonalFovLock.fovDeg, 29);
  assert.ok(sd.prompt.includes(sd.diagonalFovLock.lockLine));
  assert.ok(sd.prompt.includes(sd.diagonalFovLock.checkLine));
  assert.ok(sd.prompt.includes(SEEDANCE_CAMERA_NON_INHERIT_LINE));
  assert.equal(sd.negativeBlock, null, 'negative block must stay separated/off by default');
  assert.ok(sd.positiveLocks.length >= 3);
  assert.ok(!sd.prompt.includes('the character'));

  // Negative block enabled only when repeated >= 3 times
  const sdNeg = compileSeedance({ action: '走过长廊' }, { repeatSymptomCount: 3, repeatedSymptoms: ['多出水印'] });
  assert.ok(sdNeg.negativeBlock && sdNeg.negativeBlock.includes('【负向】'));

  // 2. H3 compiler: 3-key vs 6-key + <d> lip-lock + fixed English vocab
  const h3Three = compileH3Ref2VA(
    { action: '林默停步抬头', characters: ['林默'], movement: '推镜头', dialogue: '林默：来了' },
    { schemaKeys: 3 },
  );
  assert.equal(h3Three.keyMode, '3-key');
  assert.deepEqual(h3Three.keys, ['integrated_multimodal_description', 'overall_soundscape', 'non_diegetic_music']);
  assert.equal(h3Three.cameraMovement, 'Push In');
  assert.ok(h3Three.prompt.includes('<d>[Chinese] 来了</d>'));
  assert.ok(h3Three.prompt.includes('嘴唇闭合'));

  const h3Six = compileH3Ref2VA(
    { action: '林默与顾沉对峙', characters: ['林默', '顾沉'], movement: '固定' },
    { referenceImages: ['a.png', 'b.png'], referenceAudio: ['v.wav'], visualRetention: 'partially_preserved', audioRetention: 'reference' },
  );
  assert.equal(h3Six.keyMode, '6-key');
  assert.deepEqual(h3Six.keys, [
    'subject_definitions',
    'summary',
    'retention_analysis',
    'detailed_description',
    'overall_soundscape',
    'non_diegetic_music',
  ]);
  assert.equal(h3Six.cameraMovement, 'Static Shot');
  assert.equal(h3Six.retention.visual, 'partially_preserved');
  assert.equal(h3Six.retention.audio, 'reference');
  assert.ok(h3Six.prompt.includes('无台词，嘴唇全程闭合'));

  // Fixed English vocab mapping
  assert.equal(mapH3CameraMovement('右摇'), 'Pan Right');
  assert.equal(mapH3CameraMovement('tracking'), 'Tracking Shot');
  assert.equal(mapH3CameraMovement('不存在的运镜词'), 'Static Shot');
  assert.equal(mapH3RetentionTerm('invalid_term', 'visual'), 'fully_preserved');
  assert.ok(Object.values(H3_CAMERA_MOVEMENTS).includes('Static Shot'));
  assert.ok(H3_RETENTION_TERMS.visual.includes('attribute_transfer'));

  // 3. minimaxH3Adapter compileH3JobSpec outputs 3-key / 6-key + lipLock + fixed vocab
  const ad3 = compileH3JobSpec({ mode: 't2va', prompt: '雨夜霓虹街道', durationSec: 5, movement: '左横移' });
  assert.equal(ad3.ok, true);
  assert.equal(ad3.job.keyMode, '3-key');
  assert.equal(ad3.job.cameraMovement, 'Truck Left');
  assert.ok(ad3.job.prompt.includes('integrated_multimodal_description:'));

  const ad6 = compileH3JobSpec({
    mode: 'ref2va',
    prompt: '走廊对视',
    durationSec: 6,
    dialogue: '站住别动',
    refImages: ['img1.png'],
    refAudio: ['voice1.wav'],
    visualRetention: 'attribute_transfer',
    audioRetention: 'fully_copy',
  });
  assert.equal(ad6.ok, true);
  assert.equal(ad6.job.keyMode, '6-key');
  assert.equal(ad6.job.retention.visual, 'attribute_transfer');
  assert.equal(ad6.job.retention.audio, 'fully_copy');
  assert.equal(ad6.job.lipLock.hasDialogue, true);
  assert.ok(ad6.job.prompt.includes('<d>[Chinese] 站住别动</d>'));
  assert.ok(ad6.job.prompt.includes('嘴唇闭合'));
  assert.equal(ad6.job.voiceLockSlot, '<Audio 1>');

  // 4. 5-tier rework triage + 3-strike same-prompt stop-loss
  assert.equal(REWORK_TRIAGE_TIERS.length, 5);
  assert.equal(REWORK_STOP_LOSS_SAME_PROMPT_LIMIT, 3);
  const layer = classifyReworkIssueLayer('identity_drift');
  assert.equal(layer.layer, 'identity');

  const t1 = triageReworkFailure({ issueType: 'optics_distortion', samePromptRetries: 0, failureCount: 1 });
  assert.equal(t1.tier, 1);
  assert.equal(t1.stopLoss, false);
  assert.equal(t1.allowSamePromptRetry, true);

  const t3Stop = triageReworkFailure({ issueType: 'identity_drift', samePromptRetries: 3, failureCount: 3, previousTier: 1 });
  assert.equal(t3Stop.stopLoss, true);
  assert.equal(t3Stop.mustStopSamePrompt, true);
  assert.equal(t3Stop.allowSamePromptRetry, false);
  assert.equal(t3Stop.tier, 2);

  const tPrior = triageReworkFailure({ issueType: 'flat_lighting', samePromptRetries: 2, failureCount: 4, repeatedAcrossVersions: true });
  assert.equal(tPrior.tier, 5);
  assert.equal(tPrior.stopLoss, true);

  const tVaried = triageReworkFailure({ issueType: 'physics_float', samePromptRetries: 1, failureCount: 3, failurePattern: 'varied' });
  assert.equal(tVaried.tier, 4);
  assert.equal(tVaried.stopLoss, true);

  const tAbandon = triageReworkFailure({ issueType: 'space_axis_break', samePromptRetries: 4, failureCount: 10 });
  assert.equal(tAbandon.abandonShot, true);
  assert.equal(tAbandon.tier, 5);
});

test('P1-7: secret masking, per-task redacted log, external handle & download-expired poll-only recovery, and inbox sha256 anti-overwrite', () => {
  const tmpDir = makeTmpDir('rn-r100c2-p17-');
  try {
    // 1. maskSecrets / sanitizeLogUrl / mediaErrorMessage
    const leakyErr = {
      response: {
        data: {
          error: {
            message: 'HTTP 401 Bearer eyJhbGciOiJIUzI1NiJ9.secret Authorization: Bearer tok123 https://api.example.com/v1/gen?api_key=sk-1234567890abcdef&token=abc999',
          },
        },
      },
    };
    const safeMsg = mediaErrorMessage(leakyErr);
    assert.ok(!safeMsg.includes('eyJhbGciOiJIUzI1NiJ9'));
    assert.ok(!safeMsg.includes('sk-1234567890abcdef'));
    assert.ok(!safeMsg.includes('abc999'));
    assert.ok(safeMsg.includes('[REDACTED]'));
    assert.equal(sanitizeLogUrl('https://user:pass@flow.example.com/job/42?token=secret123#frag'), 'https://flow.example.com/job/42');
    assert.ok(!maskSecrets('key=AIzaSyAbCdEfGhIjKlMnOpQrSt').includes('AIzaSyAbCdEfGhIjKlMnOpQrSt'));

    // 2. Dispatch -> record external handle -> resumeJobId blocks resubmit -> mark download_expired stays refresh-only
    const disp = dispatchBridgeJob(tmpDir, 'proj_p17', {
      nodeId: 'n_rec',
      providerId: 'flow-veo-web',
      kind: 'video',
      prompt: '夜雨街道',
    });
    assert.equal(disp.ok, true);
    const jobId = disp.job.jobId;

    const hRec = recordBridgeExternalHandle(tmpDir, 'proj_p17', jobId, {
      externalTaskUrl: 'https://labs.google/fx/tools/flow/job/999?token=SUPER_SECRET_TOKEN',
      externalHandle: 'handle_999',
      externalTaskId: 'ext_999',
    });
    assert.equal(hRec.ok, true);
    assert.equal(hRec.resubmitAllowed, false);
    assert.ok(!hRec.job.externalTaskUrl.includes('SUPER_SECRET_TOKEN'));

    const plan1 = planBridgeRecovery(tmpDir, 'proj_p17', jobId);
    assert.equal(plan1.action, 'poll_status_only');
    assert.equal(plan1.resubmitAllowed, false);

    // Attempting dispatch with resumeJobId MUST NOT create a new submission
    const noResub = dispatchBridgeJob(tmpDir, 'proj_p17', {
      resumeJobId: jobId,
      nodeId: 'n_rec',
      providerId: 'flow-veo-web',
      kind: 'video',
      prompt: '夜雨街道',
    });
    assert.equal(noResub.ok, true);
    assert.equal(noResub.resubmitted, false);
    assert.equal(noResub.action, 'poll_status_only');

    const expRes = markBridgeDownloadExpired(tmpDir, 'proj_p17', jobId, {
      reason: '403 signed url expired token=SECRET_EXP',
      expiredUrl: 'https://cdn.example.com/out.mp4?signature=SIG_SECRET',
    });
    assert.equal(expRes.ok, true);
    assert.equal(expRes.action, 'refresh_status_only');
    assert.equal(expRes.resubmitAllowed, false);
    assert.equal(planBridgeRecovery(tmpDir, 'proj_p17', jobId).action, 'refresh_status_only');

    // Per-task redacted log check
    appendBridgeTaskLog(tmpDir, 'proj_p17', jobId, {
      event: 'http_error',
      requestUrl: 'https://flow.example.com/api?api_key=MY_KEY_123',
      authorization: 'Bearer SHOULD_DROP',
      message: 'Failed with token=SECRET_MSG',
    });
    const logs = readBridgeTaskLog(tmpDir, 'proj_p17', jobId);
    assert.equal(logs.ok, true);
    const rawLogText = fs.readFileSync(logs.logFile, 'utf-8');
    assert.ok(!rawLogText.includes('SUPER_SECRET_TOKEN'));
    assert.ok(!rawLogText.includes('SECRET_EXP'));
    assert.ok(!rawLogText.includes('SIG_SECRET'));
    assert.ok(!rawLogText.includes('MY_KEY_123'));
    assert.ok(!rawLogText.includes('SHOULD_DROP'));
    assert.ok(!rawLogText.includes('SECRET_MSG'));

    // 3. Task queue external handle + download expired + masked error + taskLog
    const enq = enqueueQueueTask(tmpDir, { modality: 'video', title: '长镜头', autoStart: false });
    const tid = enq.task.id;
    recordTaskExternalHandle(tmpDir, tid, { externalTaskUrl: 'https://flow.example.com/t/1?token=QT_SECRET', externalTaskId: 'qt1' });
    const rq = retryQueueTask(tmpDir, tid);
    assert.equal(rq.ok, true);
    assert.equal(rq.pollOnly, true);
    assert.equal(rq.resubmitAllowed, false);

    markTaskDownloadExpired(tmpDir, tid, { reason: 'expired api_key=QT_EXP' });
    const resq = resumeQueueTask(tmpDir, tid);
    assert.equal(resq.ok, true);
    assert.equal(resq.action, 'refresh_status_only');
    assert.equal(resq.resubmitAllowed, false);
    const qLogRaw = fs.readFileSync(readQueueTaskLog(tmpDir, tid).logFile, 'utf-8');
    assert.ok(!qLogRaw.includes('QT_SECRET'));
    assert.ok(!qLogRaw.includes('QT_EXP'));

    // 4. Inbox sha256 verification & anti-overwrite
    const goodBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]);
    const goodSha = crypto.createHash('sha256').update(goodBuf).digest('hex');
    const badBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x99]);
    const fname = `n_sha__${jobId}.png`;

    const badFirst = writeBridgeInboxFile(tmpDir, 'proj_p17', fname, badBuf, { expectedSha256: goodSha });
    assert.equal(badFirst.ok, false);
    assert.equal(badFirst.error, 'INBOX_SHA256_MISMATCH');

    const okWrite = writeBridgeInboxFile(tmpDir, 'proj_p17', fname, goodBuf, { expectedSha256: goodSha });
    assert.equal(okWrite.ok, true);
    assert.equal(okWrite.sha256, goodSha);

    // Same filename, different content MUST NOT overwrite
    const conflict = writeBridgeInboxFile(tmpDir, 'proj_p17', fname, badBuf);
    assert.equal(conflict.ok, false);
    assert.equal(conflict.error, 'INBOX_FILE_CONFLICT');
    assert.deepEqual(fs.readFileSync(okWrite.path), goodBuf);

    // Same filename, identical content -> idempotent ok
    const sameAgain = writeBridgeInboxFile(tmpDir, 'proj_p17', fname, goodBuf, { expectedSha256: goodSha });
    assert.equal(sameAgain.ok, true);
    assert.equal(sameAgain.unchanged, true);

    // scanBridgeInbox rejects tampered file when job expects different sha256
    const store = createJsonProjectStore(tmpDir);
    store.save('proj_sha_scan', { id: 'proj_sha_scan', revision: 0, nodes: [{ id: 'n_s', type: 'image', data: { takes: [] } }], edges: [] });
    const dSha = dispatchBridgeJob(tmpDir, 'proj_sha_scan', {
      nodeId: 'n_s',
      providerId: 'nano-banana-3-web',
      prompt: '测试校验',
      expectedSha256: goodSha,
    });
    fs.writeFileSync(path.join(dSha.inboxDir, dSha.expectedFilename), badBuf);
    const sc = scanBridgeInbox(tmpDir, store, 'proj_sha_scan');
    assert.equal(sc.ingestedCount, 0);
    assert.ok(sc.skipped.some((s) => s.reason === 'SHA256_MISMATCH'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('P1-8: tailFrameRelay user-only gate wired into webBridge & canvas mvp-reference', async () => {
  const tmpDir = makeTmpDir('rn-r100c2-p18-');
  const srv = await startRealServer(tmpDir, 'tok-p18');
  try {
    // 1. Unconfirmed (or agent role) -> HARD REJECT (server/index.mjs maps dispatch errors to HTTP 400 with body.status === 403)
    const unconf = await fetch(`${srv.baseUrl}/api/bridge/dispatch`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        projectId: 'proj_p18',
        nodeId: 'n_t1',
        providerId: 'flow-veo-web',
        kind: 'video',
        prompt: '承接 {{ref 1}} 继续前进',
        lastFramePrompt: '尾帧定格在门口',
        tailFrameRelay: {
          enabled: true,
          confirmation: { role: 'agent', confirmed: true },
          tailFrame: { path: 'frames/shot1_last.png' },
        },
      }),
    });
    assert.equal(unconf.status, 403); // HTTP status now passes through result.status
    const jUnconf = await unconf.json();
    assert.equal(jUnconf.status, 403);
    assert.equal(jUnconf.error, 'TAIL_FRAME_CONFIRMATION_REQUIRED');
    const unconfDirect = dispatchBridgeJob(tmpDir, 'proj_p18', {
      nodeId: 'n_t1_direct',
      providerId: 'flow-veo-web',
      kind: 'video',
      prompt: '承接 {{ref 1}} 继续前进',
      tailFrameRelay: {
        enabled: true,
        confirmation: { role: 'agent', confirmed: true },
        tailFrame: { path: 'frames/shot1_last.png' },
      },
    });
    assert.equal(unconfDirect.status, 403);
    assert.equal(unconfDirect.error, 'TAIL_FRAME_CONFIRMATION_REQUIRED');

    // 2. Contract updated (R101 P0-1): self-reported confirmation.role === 'user' WITHOUT independent
    // human credential MUST be rejected 403 TAIL_FRAME_HUMAN_PROOF_REQUIRED.
    const missingNoProof = await fetch(`${srv.baseUrl}/api/bridge/dispatch`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        projectId: 'proj_p18',
        nodeId: 'n_t2',
        providerId: 'flow-veo-web',
        kind: 'video',
        prompt: '续写镜头',
        tailFrameRelay: {
          enabled: true,
          confirmation: { role: 'user', confirmed: true, confirmedBy: 'director' },
        },
      }),
    });
    assert.equal(missingNoProof.status, 403);
    const jMissingNoProof = await missingNoProof.json();
    assert.equal(jMissingNoProof.error, 'TAIL_FRAME_HUMAN_PROOF_REQUIRED');

    // 2b. With independent human confirmation code credential, missing real tail frame -> BLOCKED 400 (never fabricates fake frame)
    const humanCodePath = path.join(tmpDir, '.human-review-code');
    const readHumanCode = () => fs.readFileSync(humanCodePath, 'utf-8').trim();
    const missing = await fetch(`${srv.baseUrl}/api/bridge/dispatch`, {
      method: 'POST',
      headers: {
        ...srv.headers,
        'x-reelnode-human-confirmation': readHumanCode(),
      },
      body: JSON.stringify({
        projectId: 'proj_p18',
        nodeId: 'n_t2',
        providerId: 'flow-veo-web',
        kind: 'video',
        prompt: '续写镜头',
        tailFrameRelay: {
          enabled: true,
          confirmation: { role: 'user', confirmed: true, confirmedBy: 'director' },
        },
      }),
    });
    assert.equal(missing.status, 400);
    const jMissing = await missing.json();
    assert.equal(jMissing.error, 'TAIL_FRAME_MISSING');

    // 3. Confirmed user + allowFallback -> explicit degrade without fabricating tail frame (direct call passes verified opt)
    const degraded = dispatchBridgeJob(tmpDir, 'proj_p18', {
      nodeId: 'n_t2b',
      providerId: 'flow-veo-web',
      kind: 'video',
      prompt: '独立续写镜头',
      tailFrameRelay: {
        enabled: true,
        allowFallback: true,
        confirmation: { role: 'user', confirmed: true, confirmedBy: 'director' },
      },
    }, process.env, { humanConfirmationVerified: true });
    assert.equal(degraded.ok, true);
    assert.equal(degraded.tailFrameRelay.status, 'degraded_missing_frame');
    assert.equal(degraded.referenceOrder.length, 0);

    // 4. Canvas builds real payload & live server binds tail frame into referenceOrder slot 1
    const node = {
      id: 'n_t3',
      type: 'video',
      title: '镜2 接力',
      data: {
        prompt: '承接 {{ref 1}} 继续回头',
        lastFramePrompt: '尾帧：人物回眸停步',
        tailFrameRelay: {
          enabled: true,
          confirmation: { role: 'user', confirmed: true, confirmedBy: 'director' },
          tailFrame: { path: 'frames/shot1_last.png', name: '镜1真实尾帧' },
        },
      },
    };
    const refWin = loadCanvasReferenceApi([node], []);
    const builtPayload = refWin.buildBridgeDispatchPayloadForNode(node);
    assert.equal(builtPayload.tailFrameRelay.enabled, true);
    assert.equal(builtPayload.lastFramePrompt, '尾帧：人物回眸停步');

    const okResp = await fetch(`${srv.baseUrl}/api/bridge/dispatch`, {
      method: 'POST',
      headers: {
        ...srv.headers,
        'x-reelnode-human-confirmation': readHumanCode(),
      },
      body: JSON.stringify({ ...builtPayload, providerId: 'flow-veo-web' }),
    });
    assert.equal(okResp.status, 200);
    const jOk = await okResp.json();
    assert.equal(jOk.ok, true);
    assert.equal(jOk.tailFrameRelay.active, true);
    assert.equal(jOk.referenceOrder[0].type, 'tail_frame');
    assert.equal(jOk.referenceOrder[0].path, 'frames/shot1_last.png');
    assert.equal(jOk.lastFramePrompt, '尾帧：人物回眸停步');

    const diskJob = JSON.parse(
      fs.readFileSync(path.join(tmpDir, 'projects', 'proj_ref_p18', 'bridge', 'outbox', `${jOk.job.jobId}.json`), 'utf-8'),
    );
    assert.equal(diskJob.referenceOrder[0].type, 'tail_frame');
    assert.equal(diskJob.tailFrameRelay.active, true);
    assert.equal(diskJob.lastFramePrompt, '尾帧：人物回眸停步');
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('B-extra: taskQueue fail-closed lease + cancel placeholder anti-reorder, corrupt JSON .corrupt backup, and async promise-queue lock', async () => {
  const tmpDir = makeTmpDir('rn-r100c2-b-');
  try {
    // 1. Lease fail-closed (missing executorId / leaseToken on running task MUST be rejected)
    const enq = enqueueQueueTask(tmpDir, { modality: 'image', title: '锁测试', autoStart: false });
    const tid = enq.task.id;
    const claim = claimQueueTask(tmpDir, { taskId: tid, executorId: 'worker-1' });
    assert.equal(claim.ok, true);

    assert.equal(heartbeatQueueTask(tmpDir, tid, { executorId: 'worker-1' }).error, 'LEASE_TOKEN_REQUIRED');
    assert.equal(heartbeatQueueTask(tmpDir, tid, { leaseToken: claim.leaseToken }).error, 'LEASE_OWNER_REQUIRED');
    assert.equal(completeQueueTask(tmpDir, tid, { executorId: 'worker-1' }).error, 'LEASE_TOKEN_REQUIRED');
    assert.equal(completeQueueTask(tmpDir, tid, { leaseToken: claim.leaseToken }).error, 'LEASE_OWNER_REQUIRED');
    assert.equal(failQueueTask(tmpDir, tid, { executorId: 'worker-1', error: 'err' }).error, 'LEASE_TOKEN_REQUIRED');
    assert.equal(failQueueTask(tmpDir, tid, { leaseToken: claim.leaseToken, error: 'err' }).error, 'LEASE_OWNER_REQUIRED');
    assert.equal(failQueueTask(tmpDir, tid, {
      executorId: 'worker-1',
      leaseToken: 'wrong',
      error: 'Bearer SECRET_FAIL_TOKEN',
    }).error, 'LEASE_TOKEN_MISMATCH');

    // Secret masking on real failure
    const maskedFail = failQueueTask(tmpDir, tid, {
      executorId: 'worker-1',
      leaseToken: claim.leaseToken,
      kind: 'invalid_input',
      error: 'bad token=FAIL_SECRET_XYZ',
    });
    assert.equal(maskedFail.ok, true);
    assert.ok(!maskedFail.task.error.includes('FAIL_SECRET_XYZ'));
    assert.ok(maskedFail.task.error.includes('[REDACTED]'));

    // 2. Placeholder-first cancel prevents late completion overwrite
    const enq2 = enqueueQueueTask(tmpDir, { modality: 'video', title: '取消防乱序', autoStart: false });
    const tid2 = enq2.task.id;
    const claim2 = claimQueueTask(tmpDir, { taskId: tid2, executorId: 'worker-2' });
    const cancelRes = cancelQueueTask(tmpDir, tid2, { reason: '用户止损取消' });
    assert.equal(cancelRes.ok, true);
    assert.ok(fs.existsSync(cancelRes.cancelMarkerPath));

    const lateComplete = completeQueueTask(tmpDir, tid2, {
      executorId: 'worker-2',
      leaseToken: claim2.leaseToken,
      result: { url: '/late.mp4' },
    });
    assert.equal(lateComplete.ok, false);
    assert.equal(lateComplete.error, 'TASK_CANCELLED');
    assert.equal(lateComplete.cancelMarkerPresent, true);
    assert.equal(listQueueTasks(tmpDir).tasks.find((t) => t.id === tid2).status, 'cancelled');

    // 3. Corrupt JSON protection (task-queue.json, receipts.json, bridge-accounts.json)
    const queueFile = path.join(tmpDir, 'task-queue.json');
    fs.writeFileSync(queueFile, '{CORRUPT_QUEUE_JSON', 'utf-8');
    const qBad = listQueueTasks(tmpDir);
    assert.equal(qBad.ok, false);
    assert.equal(qBad.error, 'CORRUPT_JSON');
    assert.ok(fs.existsSync(`${queueFile}.corrupt`));
    assert.equal(fs.readFileSync(queueFile, 'utf-8'), '{CORRUPT_QUEUE_JSON');

    const receiptsFile = path.join(tmpDir, 'projects', 'proj_corrupt', 'receipts.json');
    fs.mkdirSync(path.dirname(receiptsFile), { recursive: true });
    fs.writeFileSync(receiptsFile, '{CORRUPT_RECEIPTS', 'utf-8');
    const rBad = loadReceiptsLedger(tmpDir, 'proj_corrupt');
    assert.equal(rBad.ok, false);
    assert.equal(rBad.error, 'CORRUPT_JSON');
    assert.ok(fs.existsSync(`${receiptsFile}.corrupt`));
    assert.equal(fs.readFileSync(receiptsFile, 'utf-8'), '{CORRUPT_RECEIPTS');

    const accountsFile = path.join(tmpDir, 'bridge-accounts.json');
    fs.writeFileSync(accountsFile, '{CORRUPT_ACCOUNTS', 'utf-8');
    const aBad = listBridgeAccounts(tmpDir);
    assert.equal(aBad.ok, false);
    assert.equal(aBad.error, 'CORRUPT_JSON');
    assert.ok(fs.existsSync(`${accountsFile}.corrupt`));
    assert.equal(fs.readFileSync(accountsFile, 'utf-8'), '{CORRUPT_ACCOUNTS');

    // 4. Async promise-queue mutex serializes concurrent callers without deadlock or Atomics.wait
    const tmpAsync = makeTmpDir('rn-r100c2-async-');
    try {
      const order = [];
      await Promise.all([
        withReceiptsLockAsync(tmpAsync, 'proj_mutex', async () => {
          order.push('a-start');
          await new Promise((r) => setTimeout(r, 25));
          order.push('a-end');
        }),
        withReceiptsLockAsync(tmpAsync, 'proj_mutex', async () => {
          order.push('b-start');
          await new Promise((r) => setTimeout(r, 5));
          order.push('b-end');
        }),
      ]);
      assert.deepEqual(order, ['a-start', 'a-end', 'b-start', 'b-end']);

      const parallelDispatches = await Promise.all([
        dispatchBridgeJobAsync(tmpAsync, 'proj_mutex', { nodeId: 'n1', providerId: 'nano-banana-3-web', prompt: '画面一' }),
        dispatchBridgeJobAsync(tmpAsync, 'proj_mutex', { nodeId: 'n2', providerId: 'nano-banana-3-web', prompt: '画面二' }),
        dispatchBridgeJobAsync(tmpAsync, 'proj_mutex', { nodeId: 'n3', providerId: 'nano-banana-3-web', prompt: '画面三' }),
      ]);
      assert.ok(parallelDispatches.every((d) => d.ok));
      const finalLedger = loadReceiptsLedger(tmpAsync, 'proj_mutex');
      assert.equal(finalLedger.ok, true);
      assert.equal(finalLedger.ledger.receipts.length, 3);
    } finally {
      fs.rmSync(tmpAsync, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
