import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GLOBAL_ASSET_LIBRARY_SCHEMA_VERSION,
  createGlobalAssetLibrary,
  upsertMasterAsset,
  updateMasterAsset,
  dragAssetIntoEpisode,
  checkMasterUpdates,
  acceptMasterUpdate,
  resolveAssetReference,
  listEpisodeReferences,
  isAssetReferenceRecord,
  summarizeGlobalAssetLibrary,
} from '../src/core/globalAssetLibrary.js';

import {
  USAGE_LEDGER_SCHEMA_VERSION,
  createUsageLedger,
  recordUsageEvent,
  listUsageEvents,
  estimateBatchUsage,
  summarizeUsageLedger,
  reconcileEstimate,
} from '../src/core/usageLedger.js';

import {
  AUDIO_SKELETON_SCHEMA_VERSION,
  BYOK_EXECUTOR_SLOTS,
  declareByokExecutors,
  buildAudioSkeleton,
  editSubtitleCue,
  editVoiceCue,
  planByokExecution,
  skeletonToSrt,
  validateAudioSkeleton,
  computeVoiceHash,
  computeSubtitleHash,
} from '../src/core/audioSkeleton.js';

import {
  CANVAS_VIRTUALIZATION_SCHEMA_VERSION,
  DEFAULT_MAX_INITIAL_MOUNT,
  computeViewportWorldRect,
  planCanvasVirtualization,
  isNodeInViewport,
} from '../src/core/canvasVirtualization.js';

/* ============================================================================
 * P1-3a: globalAssetLibrary.js — 引用非副本 / 母版更新提示 / 拖入新集
 * ========================================================================== */

function seedLibrary() {
  return createGlobalAssetLibrary({
    masters: [
      {
        id: 'char-lin',
        kind: 'character',
        name: '林长安',
        payload: { sheetUrl: 'assets/lin-sheet.png', locks: ['黑发', '青衫'] },
        tags: ['主角'],
      },
      { id: 'scene-inn', kind: 'scene', name: '江湖客栈', payload: { sheetUrl: 'assets/inn.png' } },
    ],
  });
}

test('library: dragging an existing character card into a new episode writes a reference, not a copy', () => {
  const library = seedLibrary();
  const { library: next, reference, created, isCopy } = dragAssetIntoEpisode(library, {
    episodeId: 'ep-002',
    assetId: 'char-lin',
    expectedKind: 'character',
    placement: { x: 120, y: 80 },
  });

  assert.equal(created, true);
  assert.equal(isCopy, false);
  assert.equal(reference.mode, 'reference');
  assert.equal(reference.isCopy, false);
  assert.equal(reference.assetId, 'char-lin');
  assert.equal(reference.episodeId, 'ep-002');
  assert.equal(reference.pinnedVersion, 1);
  assert.ok(reference.pinnedHash);
  // 引用记录不携带母版 payload 副本
  assert.equal('payload' in reference, false);
  assert.equal(JSON.stringify(reference).includes('lin-sheet.png'), false);
  assert.equal(isAssetReferenceRecord(reference), true);
  // 母版仍只有一份，引用挂在库上
  assert.equal(next.masters.length, 2);
  assert.equal(next.references.length, 1);
  assert.equal(listEpisodeReferences(next, 'ep-002').length, 1);
  // 原库不可变
  assert.equal(library.references.length, 0);
  assert.equal(Object.isFrozen(next), true);
});

test('library: dragging the same asset into the same episode slot is idempotent', () => {
  const first = dragAssetIntoEpisode(seedLibrary(), { episodeId: 'ep-002', assetId: 'char-lin' });
  const second = dragAssetIntoEpisode(first.library, { episodeId: 'ep-002', assetId: 'char-lin' });
  assert.equal(second.created, false);
  assert.equal(second.reference.referenceId, first.reference.referenceId);
  assert.equal(second.library.references.length, 1);
  // 换一集则是一条新引用，仍指向同一母版
  const other = dragAssetIntoEpisode(first.library, { episodeId: 'ep-003', assetId: 'char-lin' });
  assert.equal(other.created, true);
  assert.notEqual(other.reference.referenceId, first.reference.referenceId);
  assert.equal(other.library.masters.length, 2);
});

test('library: master update surfaces a notice and does not auto-apply to pinned references', () => {
  const dragged = dragAssetIntoEpisode(seedLibrary(), { episodeId: 'ep-002', assetId: 'char-lin' });
  const updated = updateMasterAsset(dragged.library, 'char-lin', {
    payload: { sheetUrl: 'assets/lin-sheet-v2.png', locks: ['黑发', '青衫', '玉佩'] },
  });

  assert.equal(updated.changed, true);
  assert.equal(updated.master.version, 2);
  assert.equal(updated.notices.length, 1);
  const notice = updated.notices[0];
  assert.equal(notice.episodeId, 'ep-002');
  assert.equal(notice.pinnedVersion, 1);
  assert.equal(notice.latestVersion, 2);
  assert.equal(notice.updateAvailable, true);
  assert.equal(notice.autoApplied, false);
  assert.match(notice.message, /林长安/);

  // 引用仍钉在 v1，直到人工确认
  const check = checkMasterUpdates(updated.library);
  assert.equal(check.staleCount, 1);
  assert.equal(check.upToDateCount, 0);
  const resolved = resolveAssetReference(updated.library, dragged.reference.referenceId);
  assert.equal(resolved.updateAvailable, true);
  assert.equal(resolved.reference.pinnedVersion, 1);
  assert.equal(resolved.master.version, 2);

  const accepted = acceptMasterUpdate(updated.library, dragged.reference.referenceId);
  assert.equal(accepted.changed, true);
  assert.equal(accepted.reference.pinnedVersion, 2);
  assert.equal(checkMasterUpdates(accepted.library).staleCount, 0);
  // 重复确认是 no-op
  assert.equal(acceptMasterUpdate(accepted.library, dragged.reference.referenceId).changed, false);
});

test('library: semantic no-op master update keeps version and emits no notice', () => {
  const dragged = dragAssetIntoEpisode(seedLibrary(), { episodeId: 'ep-002', assetId: 'char-lin' });
  const touched = updateMasterAsset(dragged.library, 'char-lin', { updatedAt: '2026-12-27T00:00:00Z' });
  assert.equal(touched.changed, false);
  assert.equal(touched.master.version, 1);
  assert.equal(touched.notices.length, 0);
});

test('library: kind mismatch, missing asset and duplicate master are rejected', () => {
  const library = seedLibrary();
  assert.throws(
    () => dragAssetIntoEpisode(library, { episodeId: 'ep-002', assetId: 'scene-inn', expectedKind: 'character' }),
    (err) => err.code === 'KIND_MISMATCH',
  );
  assert.throws(
    () => dragAssetIntoEpisode(library, { episodeId: 'ep-002', assetId: 'nope' }),
    (err) => err.code === 'ASSET_NOT_FOUND',
  );
  assert.throws(
    () =>
      createGlobalAssetLibrary({
        masters: [
          { id: 'a', kind: 'character', name: 'A' },
          { id: 'a', kind: 'character', name: 'A2' },
        ],
      }),
    (err) => err.code === 'DUPLICATE_MASTER',
  );
  const summary = summarizeGlobalAssetLibrary(library);
  assert.equal(summary.schemaVersion, GLOBAL_ASSET_LIBRARY_SCHEMA_VERSION);
  assert.equal(summary.masterCount, 2);
  assert.equal(summary.copyCount, 0);
  assert.equal(summary.byKind.character, 1);
});

test('library: upsert adds a new master and missing-master references are reported separately', () => {
  const added = upsertMasterAsset(seedLibrary(), { id: 'prop-jade', kind: 'prop', name: '玉佩' });
  assert.equal(added.created, true);
  const dragged = dragAssetIntoEpisode(added.library, { episodeId: 'ep-002', assetId: 'prop-jade' });
  const orphanLibrary = createGlobalAssetLibrary({ masters: [], references: [dragged.reference] });
  const check = checkMasterUpdates(orphanLibrary);
  assert.equal(check.missingCount, 1);
  assert.equal(check.staleCount, 0);
  assert.equal(resolveAssetReference(orphanLibrary, dragged.reference.referenceId).missingMaster, true);
});

/* ============================================================================
 * P1-3b: usageLedger.js — 事件账 / 批量估价=逐目标和 / 失败入账 / 订阅不折现金
 * ========================================================================== */

test('usage: batch estimate total equals the sum of per-target lines', () => {
  const estimate = estimateBatchUsage({
    priceBook: { image: 40000, video: 250000, tts: 15000 },
    targets: [
      { targetId: 'shot-1-img', kind: 'image', units: 3 },
      { targetId: 'shot-1-vid', kind: 'video', units: 1.5 },
      { targetId: 'shot-2-img', kind: 'image', units: 2, unitPriceMicro: 33333 },
      { targetId: 'shot-2-tts', kind: 'tts', units: 1, billingMode: 'subscription' },
      { targetId: 'shot-3-vid', kind: 'video', units: 1, billingMode: 'byok', unitPriceMicro: 200000 },
    ],
  });

  assert.equal(estimate.schemaVersion, USAGE_LEDGER_SCHEMA_VERSION);
  assert.equal(estimate.lineCount, 5);
  const lineSum = estimate.lines.reduce((sum, line) => sum + (line.cashMicro ?? 0), 0);
  assert.equal(estimate.totalCashMicro, lineSum);
  assert.equal(estimate.sumOfLinesCashMicro, lineSum);
  assert.equal(estimate.reconciles, true);
  // 逐行口径：3*40000 + round(1.5*250000) + 2*33333
  assert.equal(estimate.totalCashMicro, 120000 + 375000 + 66666);
  assert.equal(estimate.totalProviderCostMicro, 200000);
  assert.equal(estimate.totalIncludedUnits, 1);
});

test('usage: subscription usage is never converted to cash', () => {
  const estimate = estimateBatchUsage({
    targets: [
      { targetId: 'a', kind: 'image', units: 10, billingMode: 'subscription' },
      { targetId: 'b', kind: 'video', units: 2, billingMode: 'subscription' },
    ],
  });
  for (const line of estimate.lines) {
    assert.equal(line.cashMicro, null);
    assert.equal(line.cashEquivalentMicro, null);
    assert.equal(line.notConvertedToCash, true);
  }
  assert.equal(estimate.totalCashMicro, 0);
  assert.equal(estimate.subscriptionCashEquivalentMicro, null);
  assert.equal(estimate.totalIncludedUnits, 12);

  let ledger = createUsageLedger();
  ledger = recordUsageEvent(ledger, {
    id: 'evt-sub-1',
    kind: 'image',
    status: 'succeeded',
    billingMode: 'subscription',
    units: 10,
    unitPriceMicro: 40000,
  }).ledger;
  const summary = summarizeUsageLedger(ledger);
  assert.equal(summary.includedUnits, 10);
  assert.equal(summary.totalCashMicro, 0);
  assert.equal(summary.subscriptionCashMicro, null);
  assert.equal(summary.subscriptionCashEquivalentMicro, null);
});

test('usage: failed events are recorded in the ledger, not dropped or billed by default', () => {
  let ledger = createUsageLedger();
  ledger = recordUsageEvent(ledger, {
    id: 'evt-ok',
    kind: 'video',
    status: 'succeeded',
    billingMode: 'metered',
    targetId: 'shot-1',
    units: 1,
    unitPriceMicro: 250000,
  }).ledger;
  const failed = recordUsageEvent(ledger, {
    id: 'evt-fail',
    kind: 'video',
    status: 'failed',
    billingMode: 'metered',
    targetId: 'shot-2',
    units: 1,
    unitPriceMicro: 250000,
    errorCode: 'PROVIDER_TIMEOUT',
  });
  ledger = failed.ledger;

  assert.equal(failed.created, true);
  assert.equal(failed.event.status, 'failed');
  assert.equal(failed.event.attemptedUnits, 1);
  assert.equal(failed.event.billableUnits, 0);
  assert.equal(failed.event.cashMicro, 0);
  assert.equal(failed.event.errorCode, 'PROVIDER_TIMEOUT');

  const summary = summarizeUsageLedger(ledger);
  assert.equal(summary.eventCount, 2);
  assert.equal(summary.byStatus.failed, 1);
  assert.equal(summary.failedCount, 1);
  assert.deepEqual(summary.failedEventIds, ['evt-fail']);
  assert.equal(summary.attemptedUnits, 2);
  assert.equal(summary.totalCashMicro, 250000);
  assert.equal(listUsageEvents(ledger, { status: 'failed' }).length, 1);

  // provider 已扣费的失败可显式 billable，仍是失败事件
  const charged = recordUsageEvent(ledger, {
    id: 'evt-fail-charged',
    kind: 'image',
    status: 'failed',
    billingMode: 'metered',
    units: 2,
    unitPriceMicro: 40000,
    billable: true,
    errorCode: 'CONTENT_FILTER',
  });
  assert.equal(charged.event.billableUnits, 2);
  assert.equal(charged.event.cashMicro, 80000);
});

test('usage: duplicate event id is idempotent for same content and rejected for different content', () => {
  const first = recordUsageEvent(createUsageLedger(), {
    id: 'evt-1',
    kind: 'tts',
    status: 'succeeded',
    billingMode: 'subscription',
    units: 1,
  });
  const again = recordUsageEvent(first.ledger, {
    id: 'evt-1',
    kind: 'tts',
    status: 'succeeded',
    billingMode: 'subscription',
    units: 1,
  });
  assert.equal(again.created, false);
  assert.equal(again.ledger.events.length, 1);
  assert.throws(
    () =>
      recordUsageEvent(first.ledger, {
        id: 'evt-1',
        kind: 'tts',
        status: 'failed',
        billingMode: 'subscription',
        units: 1,
      }),
    (err) => err.code === 'DUPLICATE_EVENT',
  );
});

test('usage: metered target without a price fails loudly instead of estimating zero', () => {
  assert.throws(
    () => estimateBatchUsage({ targets: [{ targetId: 'x', kind: 'image', units: 1 }] }),
    (err) => err.code === 'MISSING_PRICE',
  );
});

test('usage: estimate reconciles against actual ledger including failures', () => {
  const estimate = estimateBatchUsage({
    priceBook: { video: 250000 },
    targets: [
      { targetId: 'shot-1', kind: 'video', units: 1 },
      { targetId: 'shot-2', kind: 'video', units: 1 },
    ],
  });
  let ledger = createUsageLedger();
  ledger = recordUsageEvent(ledger, {
    id: 'e1', kind: 'video', status: 'succeeded', billingMode: 'metered',
    targetId: 'shot-1', units: 1, unitPriceMicro: 250000,
  }).ledger;
  ledger = recordUsageEvent(ledger, {
    id: 'e2', kind: 'video', status: 'failed', billingMode: 'metered',
    targetId: 'shot-2', units: 1, unitPriceMicro: 250000, errorCode: 'TIMEOUT',
  }).ledger;

  const reconciliation = reconcileEstimate(ledger, estimate);
  assert.equal(reconciliation.reconcilesWithEstimateTotal, true);
  assert.equal(reconciliation.estimatedCashMicro, 500000);
  assert.equal(reconciliation.actualCashMicro, 250000);
  assert.equal(reconciliation.cashDeltaMicro, -250000);
  assert.equal(reconciliation.rows[1].failedEventCount, 1);
});

/* ============================================================================
 * P1-3c: audioSkeleton.js — 三轨骨架 / BYOK 声明 / 字幕配音解耦
 * ========================================================================== */

function seedSkeleton(extra = {}) {
  return buildAudioSkeleton({
    episodeId: 'ep-002',
    segments: [
      {
        id: 'seg-1', startSec: 0, endSec: 3, speaker: '林长安', voiceId: 'voice-lin',
        text: '这账，我认。',
      },
      {
        id: 'seg-2', startSec: 3, endSec: 6.5, speaker: '苏蔓', voiceId: 'voice-su',
        ttsText: '你认的，是哪一笔？', subtitleText: '你认的，是那一笔？',
      },
    ],
    bgm: { assetId: 'bgm-main', title: '主旋律', startSec: 0, endSec: 8, gainDb: -18 },
    ...extra,
  });
}

test('audio: skeleton has voice/subtitle/bgm tracks and generates nothing by itself', () => {
  const skeleton = seedSkeleton();
  assert.equal(skeleton.schemaVersion, AUDIO_SKELETON_SCHEMA_VERSION);
  assert.equal(skeleton.tracks.voice.length, 2);
  assert.equal(skeleton.tracks.subtitle.length, 2);
  assert.equal(skeleton.tracks.bgm.length, 1);
  for (const cue of skeleton.tracks.voice) {
    assert.equal(cue.audioUrl, null);
    assert.equal(cue.generated, false);
    assert.ok(cue.voiceHash);
  }
  // BGM 闪避窗覆盖两段人声
  assert.equal(skeleton.tracks.bgm[0].duckWindows.length, 2);
  assert.equal(skeleton.tracks.bgm[0].duckGainDb, -24);
  assert.equal(validateAudioSkeleton(skeleton).ok, true);
  assert.match(skeletonToSrt(skeleton), /00:00:03,000 --> 00:00:06,500/);
});

test('audio: fixing a subtitle typo does not invalidate dubbing', () => {
  const skeleton = seedSkeleton();
  const before = skeleton.segments.find((segment) => segment.id === 'seg-2');
  // 字幕「那」是错字，改回「哪」；配音文本本来就是对的
  const edited = editSubtitleCue(skeleton, 'seg-2', '你认的，是哪一笔？');

  assert.equal(edited.changed, true);
  assert.equal(edited.requiresRedub, false);
  assert.equal(edited.ttsInvalidated, false);
  assert.equal(edited.voiceHashAfter, edited.voiceHashBefore);
  assert.equal(edited.voiceHashBefore, before.voiceHash);
  assert.notEqual(edited.subtitleHashAfter, edited.subtitleHashBefore);

  const after = edited.skeleton.segments.find((segment) => segment.id === 'seg-2');
  assert.equal(after.voiceHash, before.voiceHash);
  assert.notEqual(after.subtitleHash, before.subtitleHash);
  const voiceCue = edited.skeleton.tracks.voice.find((cue) => cue.segmentId === 'seg-2');
  assert.equal(voiceCue.ttsText, '你认的，是哪一笔？');
  // 原骨架不可变
  assert.equal(
    skeleton.tracks.subtitle.find((cue) => cue.segmentId === 'seg-2').subtitleText,
    '你认的，是那一笔？',
  );
});

test('audio: voice and subtitle hashes are domain-separated', () => {
  const voiceA = computeVoiceHash({ ttsText: '同一句话', voiceId: 'v1' });
  const voiceB = computeVoiceHash({ ttsText: '同一句话', voiceId: 'v2' });
  assert.notEqual(voiceA, voiceB);
  const subA = computeSubtitleHash({ subtitleText: '同一句话', startSec: 0, endSec: 2 });
  const subB = computeSubtitleHash({ subtitleText: '同一句话', startSec: 0, endSec: 3 });
  assert.notEqual(subA, subB);
  assert.notEqual(voiceA, subA);

  // 改配音只失效该条，字幕哈希不动
  const edited = editVoiceCue(seedSkeleton(), 'seg-1', { ttsText: '这账，我全认。' });
  assert.equal(edited.requiresRedub, true);
  assert.deepEqual(edited.redubSegmentIds, ['seg-1']);
  assert.equal(edited.subtitleHashAfter, edited.subtitleHashBefore);
  assert.notEqual(edited.voiceHashAfter, edited.voiceHashBefore);
});

test('audio: BYOK declaration allows one image, one video, one TTS executor and stores no raw key', () => {
  const declared = declareByokExecutors({
    image: { provider: 'img-provider', model: 'img-1', keyRef: 'vault:image' },
    video: { provider: 'vid-provider', model: 'vid-1', apiKey: 'sk-should-not-be-stored' },
    tts: { provider: 'tts-provider', model: 'tts-1', hasKey: true },
  });
  assert.deepEqual([...BYOK_EXECUTOR_SLOTS], ['image', 'video', 'tts']);
  assert.equal(declared.declaredCount, 3);
  assert.equal(declared.hasAnyKey, true);
  assert.equal(declared.slots.video.hasKey, true);
  assert.equal(JSON.stringify(declared).includes('sk-should-not-be-stored'), false);
  assert.equal(declared.diagnostics.some((d) => d.code === 'RAW_KEY_NOT_STORED'), true);

  assert.throws(
    () =>
      declareByokExecutors({
        tts: [
          { provider: 'a', hasKey: true },
          { provider: 'b', hasKey: true },
        ],
      }),
    (err) => err.code === 'BYOK_SLOT_DUPLICATE',
  );
});

test('audio: without a TTS key behavior is unchanged and nothing is fake-generated', () => {
  const skeleton = seedSkeleton();
  const plan = planByokExecution(skeleton);
  assert.equal(plan.mode, 'skeleton_only');
  assert.equal(plan.behaviorUnchanged, true);
  assert.equal(plan.fakeGeneration, false);
  assert.equal(plan.generated, false);
  assert.equal(plan.jobCount, 2);
  for (const job of plan.jobs) {
    assert.equal(job.status, 'awaiting_existing_pipeline');
    assert.equal(job.audioUrl, null);
    assert.equal(job.generated, false);
  }

  // 声明了 provider 但没 key，同样不假生成
  const noKey = planByokExecution(skeleton, { tts: { provider: 'tts-provider', model: 'tts-1' } });
  assert.equal(noKey.mode, 'skeleton_only');
  assert.equal(noKey.behaviorUnchanged, true);

  // 有 key 也只是计划，纯函数不产出音频
  const withKey = planByokExecution(skeleton, {
    image: { provider: 'img', keyRef: 'vault:image' },
    video: { provider: 'vid', keyRef: 'vault:video' },
    tts: { provider: 'tts-provider', model: 'tts-1', keyRef: 'vault:tts' },
  });
  assert.equal(withKey.mode, 'byok_planned');
  assert.equal(withKey.behaviorUnchanged, false);
  assert.equal(withKey.generated, false);
  assert.equal(withKey.executors.declaredCount, 3);
  for (const job of withKey.jobs) {
    assert.equal(job.status, 'planned_byok');
    assert.equal(job.audioUrl, null);
    assert.equal(job.generated, false);
  }
});

/* ============================================================================
 * P1-3d: canvasVirtualization.js — 视口虚拟化 / 分批挂载 / 缩略图占位
 * ========================================================================== */

function gridNodes(count, cols = 20, gapX = 300, gapY = 220) {
  return Array.from({ length: count }, (_, i) => ({
    id: `node-${String(i).padStart(3, '0')}`,
    kind: i % 3 === 0 ? 'character' : 'shot',
    label: `节点${i}`,
    x: (i % cols) * gapX,
    y: Math.floor(i / cols) * gapY,
    width: 240,
    height: 160,
    thumbnailUrl: i % 2 === 0 ? `thumbs/${i}.jpg` : null,
  }));
}

test('canvas: 300-node canvas caps first-screen mounts and placeholders the rest', () => {
  const plan = planCanvasVirtualization({
    nodes: gridNodes(300),
    viewport: { x: 0, y: 0, width: 1600, height: 900, zoom: 1 },
  });
  assert.equal(plan.schemaVersion, CANVAS_VIRTUALIZATION_SCHEMA_VERSION);
  assert.equal(plan.summary.totalNodes, 300);
  assert.ok(plan.summary.initialMountCount <= DEFAULT_MAX_INITIAL_MOUNT);
  assert.ok(plan.mounted.length <= DEFAULT_MAX_INITIAL_MOUNT);
  assert.equal(plan.mounted.length + plan.placeholders.length, 300);
  assert.ok(plan.summary.offscreenCount > 200);
  // 首屏挂载的都是 visible/near，不挂远处节点
  for (const item of plan.mounted) {
    assert.ok(item.zone === 'visible' || item.zone === 'near');
    assert.equal(item.mode, 'mounted');
    assert.equal(item.batchIndex, 0);
  }
  // 视口外只出缩略图占位，不加载完整媒体
  for (const item of plan.placeholders) {
    assert.equal(item.mode, 'placeholder');
    assert.equal(item.thumbnail.mode, 'thumbnail_placeholder');
    assert.equal(item.thumbnail.fullMediaLoaded, false);
    assert.equal(item.thumbnail.mediaLoaded, false);
  }
  const withThumb = plan.placeholders.find((item) => item.thumbnail.url);
  const withoutThumb = plan.placeholders.find((item) => !item.thumbnail.url);
  assert.equal(withThumb.thumbnail.placeholderKind, 'thumbnail');
  assert.equal(withoutThumb.thumbnail.placeholderKind, 'skeleton');
});

test('canvas: explicit small cap is respected even when many nodes are visible', () => {
  // 300 个节点全挤进视口，首屏也只挂上限数
  const dense = gridNodes(300, 30, 50, 30).map((node) => ({ ...node, width: 40, height: 24 }));
  const plan = planCanvasVirtualization({
    nodes: dense,
    viewport: { x: 0, y: 0, width: 1600, height: 900, zoom: 1 },
    maxInitialMount: 24,
    batchSize: 50,
  });
  assert.equal(plan.summary.visibleCount, 300);
  assert.equal(plan.summary.initialMountCount, 24);
  assert.equal(plan.summary.initialMountCapped, true);
  assert.equal(plan.placeholders.length, 276);
});

test('canvas: mount batches cover every node exactly once in priority order', () => {
  const plan = planCanvasVirtualization({
    nodes: gridNodes(300),
    viewport: { x: 0, y: 0, width: 1600, height: 900, zoom: 1 },
    batchSize: 40,
  });
  const batched = plan.batches.flatMap((batch) => batch.nodeIds);
  assert.equal(batched.length, 300);
  assert.equal(new Set(batched).size, 300);
  assert.deepEqual(plan.batches[0].nodeIds, plan.mounted.map((item) => item.nodeId));
  assert.equal(plan.batches[0].mountOn, 'immediate');
  for (const batch of plan.batches.slice(1)) {
    assert.ok(batch.count <= 40);
    assert.ok(batch.mountOn === 'viewport_approach' || batch.mountOn === 'idle');
  }
  // 占位 batchIndex 与批次表一致
  for (const item of plan.placeholders) {
    assert.ok(plan.batches[item.batchIndex].nodeIds.includes(item.nodeId));
  }
});

test('canvas: selected offscreen node is never virtualized away; zoom maps viewport to world', () => {
  const nodes = gridNodes(300);
  nodes[299] = { ...nodes[299], selected: true };
  const plan = planCanvasVirtualization({
    nodes,
    viewport: { x: 0, y: 0, width: 1600, height: 900, zoom: 1 },
    maxInitialMount: 10,
  });
  assert.ok(plan.mounted.some((item) => item.nodeId === 'node-299'));
  assert.ok(plan.mounted.length <= 10);

  const rect = computeViewportWorldRect({ x: 100, y: 50, width: 1600, height: 900, zoom: 2 });
  assert.equal(rect.width, 800);
  assert.equal(rect.height, 450);
  assert.equal(rect.right, 900);
  assert.equal(isNodeInViewport({ id: 'n', x: 150, y: 100, width: 100, height: 80 }, { x: 100, y: 50, width: 1600, height: 900, zoom: 2 }), true);
  assert.equal(isNodeInViewport({ id: 'n', x: 5000, y: 100, width: 100, height: 80 }, { x: 100, y: 50, width: 1600, height: 900, zoom: 2 }), false);
  // overscan 把近处节点算进来
  assert.equal(
    isNodeInViewport({ id: 'n', x: 1000, y: 100, width: 100, height: 80 }, { x: 100, y: 50, width: 1600, height: 900, zoom: 2 }, 400),
    true,
  );
});

test('canvas: moving the viewport replans deterministically around the new center', () => {
  const nodes = gridNodes(300);
  const viewport = { x: 3000, y: 2200, width: 1600, height: 900, zoom: 1 };
  const a = planCanvasVirtualization({ nodes, viewport });
  const b = planCanvasVirtualization({ nodes, viewport });
  assert.deepEqual(
    a.mounted.map((item) => item.nodeId),
    b.mounted.map((item) => item.nodeId),
  );
  assert.ok(a.summary.visibleCount > 0);
  assert.ok(a.mounted.every((item) => item.zone === 'visible' || item.zone === 'near'));
  assert.throws(
    () => planCanvasVirtualization({ nodes: [nodes[0], nodes[0]], viewport }),
    (err) => err.code === 'DUPLICATE_NODE',
  );
});
