import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { detectSystemBinary } from '../server/core.mjs';
import { extractLastSharpFrame } from '../server/mediaFrames.mjs';
import {
  BREAK_REASONS,
  TAIL_FRAME_ERROR_CODES,
  TailFrameRelayError,
  resolveTailFrameAvailability,
  createTailFrameRelayCandidate,
  applyTailFrameRelayCandidate,
} from '../src/core/tailFrameRelay.js';
import {
  AUDIO_DEFAULT_MAX_ATEMPO,
  buildAtempoFilterChain,
  buildSingleSlotAudioAlignment,
  buildAudioFilterComplex,
} from '../server/audioGraph.mjs';
import {
  PROMPT_CONTRACTS as LOCK_PROMPT_CONTRACTS,
  validatePromptContracts as lockValidatePromptContracts,
  validateImagePromptLocks,
  composeLockedImagePrompt,
} from '../src/core/imagePromptLock.js';
import {
  PROMPT_CONTRACTS,
  formatPropScaleContract,
  validatePromptContracts,
  validatePromptCompliance,
  buildImagePromptWithLocks,
  buildVideoPrompt,
  generateHuobaoDualPrompts,
} from '../src/core/huobaoPrompt.js';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r89-'));
}

function makeSyntheticClip(clipPath) {
  execFileSync('ffmpeg', [
    '-y',
    '-f', 'lavfi',
    '-i', 'testsrc=duration=1:size=320x240:rate=12',
    '-pix_fmt', 'yuv420p',
    '-c:v', 'libx264',
    '-t', '1',
    clipPath,
  ], { stdio: 'ignore' });
}

const sampleNextAssets = () => ([
  { id: 'char_lin', name: '林岚', role: 'character', uri: 'file:///proj/lin.png' },
  { id: 'sb_s2', name: 'S2 分镜图', role: 'storyboard', uri: 'file:///proj/sb_s2.png' },
  { id: 'scene_hall', name: '走廊', role: 'scene', uri: 'file:///proj/hall.png' },
  { id: 'prop_key', name: '黄铜钥匙', role: 'prop', uri: 'file:///proj/key.png' },
]);

const userConfirm = (by = 'director_lin', extra = {}) => ({
  role: 'user',
  confirmedBy: by,
  confirmed: true,
  confirmedAt: '2026-12-28T12:00:00Z',
  ...extra,
});

/* ---------------------------------------------------------------------------
 * 1. 尾帧接力打通：mediaFrames → 候选绑定 → 用户确认门 / 防自批 / 换场断开 / 缺失阻断
 * ------------------------------------------------------------------------- */

test('r89-01 mediaFrames extraction auto-generates pending relay candidate bound to {{ref 1}} first_frame slot', async () => {
  if (!detectSystemBinary('ffmpeg')) return;
  const dataDir = makeTempDir();
  const projectId = 'r89_proj';
  const mediaDir = path.join(dataDir, 'projects', projectId, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });

  try {
    const clipPath = path.join(mediaDir, 'seg01.mp4');
    makeSyntheticClip(clipPath);

    const extracted = await extractLastSharpFrame(dataDir, {
      projectId,
      videoRelPath: 'seg01.mp4',
      outputRelPath: 'frames/seg01_tail.png',
      prevSegment: { id: 'S1', sceneId: '走廊·夜', shotSize: '近景', aspectRatio: '16:9' },
      nextSegment: { id: 'S2', sceneId: '走廊·夜', shotSize: '特写', aspectRatio: '16:9' },
      nextAssets: sampleNextAssets(),
      targetAspectRatio: '16:9',
    });

    assert.equal(extracted.ok, true);
    assert.equal(extracted.mediaUrl, `/api/media/${projectId}/frames/seg01_tail.png`);

    const cand = extracted.relayCandidate;
    assert.ok(cand, 'relayCandidate must be attached');
    assert.equal(cand.fromSegmentId, 'S1');
    assert.equal(cand.toSegmentId, 'S2');
    // 未确认前严格保持独立生成、非激活、待确认
    assert.equal(cand.mode, 'independent');
    assert.equal(cand.status, 'pending_confirmation');
    assert.equal(cand.active, false);
    assert.equal(cand.pendingConfirmation, true);
    assert.equal(cand.requiresUserConfirmation, true);
    assert.equal(cand.breakReason, BREAK_REASONS.AWAITING_USER_CONFIRMATION);

    // 真实槽位引用：{{ref 1}} 为刚刚提取的尾帧，共 5 个参考符合 4–5 建议区间
    assert.equal(cand.tailFrameSlot.token, '{{ref 1}}');
    assert.equal(cand.tailFrameSlot.role, 'tail_frame');
    assert.equal(cand.tailFrameSlot.usageMode, 'first_frame');
    assert.equal(cand.tailFrameSlot.uri, extracted.mediaUrl);
    assert.equal(cand.tailFrameSlot.bound, true);
    assert.equal(cand.tailFrameSlot.active, false);
    assert.equal(cand.tailFrameSlot.pendingConfirmation, true);

    assert.equal(cand.candidateSlotBinding.totalCount, 5);
    assert.equal(cand.candidateSlotBinding.withinRecommendedRange, true);
    assert.deepEqual(
      cand.candidateSlotBinding.slots.map((s) => [s.slot, s.role]),
      [[1, 'tail_frame'], [2, 'character'], [3, 'storyboard'], [4, 'scene'], [5, 'prop']],
    );
    // 生效前槽位中不包含未经确认的 tail_frame
    assert.equal(cand.effectiveSlotBinding.slots.some((s) => s.role === 'tail_frame'), false);

    // resolveTailFrameAvailability 也能直接识别 mediaFrames 提取结果
    const avail = resolveTailFrameAvailability({ id: 'S1', tailFrame: extracted });
    assert.equal(avail.available, true);
    assert.equal(avail.tailFrame.uri, extracted.mediaUrl);

    // 防自批：拒绝 agent / system / 缺少 confirmedBy
    assert.throws(
      () => applyTailFrameRelayCandidate(cand, { role: 'agent', confirmedBy: 'bot', confirmed: true }),
      (err) => err instanceof TailFrameRelayError && err.code === TAIL_FRAME_ERROR_CODES.CONFIRMATION_USER_ONLY,
    );
    assert.throws(
      () => applyTailFrameRelayCandidate(cand, { role: 'system', confirmedBy: 'auto', confirmed: true }),
      (err) => err instanceof TailFrameRelayError && err.code === TAIL_FRAME_ERROR_CODES.CONFIRMATION_USER_ONLY,
    );
    assert.throws(
      () => applyTailFrameRelayCandidate(cand, { role: 'user', confirmedBy: '', confirmed: true }),
      (err) => err instanceof TailFrameRelayError && err.code === TAIL_FRAME_ERROR_CODES.CONFIRMATION_USER_ONLY,
    );

    // 用户拒绝 → 保持独立生成
    const declined = applyTailFrameRelayCandidate(cand, userConfirm('director_lin', { confirmed: false }));
    assert.equal(declined.mode, 'independent');
    assert.equal(declined.status, 'declined');
    assert.equal(declined.active, false);
    assert.equal(declined.tailFrameSlot, null);

    // 用户确认 → 接力正式生效，真实槽位 {{ref 1}} 激活
    const approved = applyTailFrameRelayCandidate(cand, userConfirm('director_lin'));
    assert.equal(approved.mode, 'relay');
    assert.equal(approved.status, 'relayed');
    assert.equal(approved.active, true);
    assert.equal(approved.pendingConfirmation, false);
    assert.equal(approved.tailFrameSlot.token, '{{ref 1}}');
    assert.equal(approved.tailFrameSlot.active, true);
    assert.equal(approved.tailFrameSlot.pendingConfirmation, false);
    assert.equal(approved.effectiveSlotBinding.slots[0].token, '{{ref 1}}');
    assert.equal(approved.effectiveSlotBinding.slots[0].role, 'tail_frame');
    assert.equal(approved.effectiveSlotBinding.slots[0].uri, extracted.mediaUrl);
    assert.equal(approved.confirmation.role, 'user');
    assert.equal(approved.confirmation.confirmedBy, 'director_lin');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('r89-02 scene change automatically breaks relay candidate even with valid extracted tail frame', async () => {
  if (!detectSystemBinary('ffmpeg')) return;
  const dataDir = makeTempDir();
  const projectId = 'r89_scene_break';
  const mediaDir = path.join(dataDir, 'projects', projectId, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });

  try {
    const clipPath = path.join(mediaDir, 'seg01.mp4');
    makeSyntheticClip(clipPath);

    const extracted = await extractLastSharpFrame(dataDir, {
      projectId,
      videoRelPath: 'seg01.mp4',
      prevSegment: { id: 'S1', sceneId: '走廊·夜', shotSize: '近景' },
      nextSegment: { id: 'S2', sceneId: '码头·清晨', shotSize: '近景' },
      nextAssets: sampleNextAssets(),
    });

    assert.equal(extracted.ok, true);
    const cand = extracted.relayCandidate;
    assert.equal(cand.status, 'broken');
    assert.equal(cand.mode, 'independent');
    assert.equal(cand.active, false);
    assert.equal(cand.sceneChanged, true);
    assert.equal(cand.breakReason, BREAK_REASONS.SCENE_CHANGE);
    assert.equal(cand.tailFrameSlot, null);
    assert.equal(cand.candidateSlotBinding.slots.some((s) => s.role === 'tail_frame'), false);

    // 换场禁止即使用户强行确认
    assert.throws(
      () => applyTailFrameRelayCandidate(cand, userConfirm('director_lin')),
      (err) => err instanceof TailFrameRelayError && err.code === TAIL_FRAME_ERROR_CODES.RELAY_NOT_CONFIRMABLE,
    );
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('r89-03 missing or empty tail frame explicitly blocks and downgrades (no silent skip or fake ref)', async () => {
  if (!detectSystemBinary('ffmpeg')) return;
  const dataDir = makeTempDir();
  const projectId = 'r89_missing';
  const mediaDir = path.join(dataDir, 'projects', projectId, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });

  try {
    const missing = await extractLastSharpFrame(dataDir, {
      projectId,
      videoRelPath: 'nonexistent.mp4',
      prevSegment: { id: 'S1', sceneId: '走廊·夜', shotSize: '近景' },
      nextSegment: { id: 'S2', sceneId: '走廊·夜', shotSize: '特写' },
      nextAssets: sampleNextAssets(),
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.error, 'VIDEO_NOT_FOUND');
    assert.equal(missing.relayCandidate.status, 'blocked_downgraded');
    assert.equal(missing.relayCandidate.mode, 'independent');
    assert.equal(missing.relayCandidate.blocked, true);
    assert.equal(missing.relayCandidate.downgradedFrom, 'relay');
    assert.equal(missing.relayCandidate.breakReason, BREAK_REASONS.MISSING_TAIL_FRAME);
    assert.equal(missing.relayCandidate.tailFrameSlot, null);
    assert.equal(missing.relayCandidate.candidateSlotBinding.slots.some((s) => s.role === 'tail_frame'), false);
    assert.ok(missing.relayCandidate.warnings.some((w) => w.code === 'MISSING_TAIL_FRAME_DOWNGRADED' && w.severity === 'error'));

    // 确认也无法激活缺失尾帧，仍维持阻断降级
    const tryConfirm = applyTailFrameRelayCandidate(missing.relayCandidate, userConfirm('director_lin'));
    assert.equal(tryConfirm.status, 'blocked_downgraded');
    assert.equal(tryConfirm.mode, 'independent');
    assert.equal(tryConfirm.active, false);
    assert.equal(tryConfirm.tailFrameSlot, null);

    // 0 字节空视频同样明确阻断降级
    fs.writeFileSync(path.join(mediaDir, 'empty.mp4'), Buffer.alloc(0));
    const emptyRes = await extractLastSharpFrame(dataDir, {
      projectId,
      videoRelPath: 'empty.mp4',
      prevSegment: { id: 'S1', sceneId: '走廊·夜', shotSize: '近景' },
      nextSegment: { id: 'S2', sceneId: '走廊·夜', shotSize: '特写' },
    });
    assert.equal(emptyRes.ok, false);
    assert.equal(emptyRes.error, 'VIDEO_EMPTY');
    assert.equal(emptyRes.relayCandidate.status, 'blocked_downgraded');
    assert.equal(emptyRes.relayCandidate.blocked, true);

    // 纯函数入口：传入 null / 无 URI 也必须阻断降级
    const nullCand = createTailFrameRelayCandidate(
      null,
      { id: 'S1', sceneId: '走廊·夜', shotSize: '近景' },
      { id: 'S2', sceneId: '走廊·夜', shotSize: '近景' },
    );
    assert.equal(nullCand.status, 'blocked_downgraded');
    assert.equal(nullCand.blocked, true);
    assert.equal(nullCand.tailFrameSlot, null);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

/* ---------------------------------------------------------------------------
 * 2. 单槽音频对齐三策略：atempo / apad / anullsrc + 超限警告不硬切台词
 * ------------------------------------------------------------------------- */

test('r89-04 single-slot audio alignment covers atempo, over-limit non-truncating warning, apad, and anullsrc', () => {
  // 策略 1a：atempo 安全范围内保音调变速对齐
  const fast = buildSingleSlotAudioAlignment({
    shotDurationSec: 6,
    audioDurationSec: 7.2,
    slotRole: 'dialogue',
  });
  assert.equal(fast.ok, true);
  assert.equal(fast.strategy, 'atempo');
  assert.equal(fast.atempoFactor, 1.2);
  assert.equal(fast.overLimit, false);
  assert.equal(fast.truncatedDialogue, false);
  assert.equal(fast.warnings.length, 0);
  assert.match(fast.filter, /atempo=1\.2000/);
  assert.match(fast.filter, /atrim=0:6\.000/);

  // 策略 1b：atempo 超限 → 明确警告且绝不硬切台词（无 atrim、trimArgs 为空）
  const over = buildSingleSlotAudioAlignment({
    shotDurationSec: 5,
    audioDurationSec: 12,
    slotRole: 'dialogue',
  });
  assert.equal(over.ok, true);
  assert.equal(over.strategy, 'atempo');
  assert.equal(over.overLimit, true);
  assert.equal(over.atempoFactor, AUDIO_DEFAULT_MAX_ATEMPO);
  assert.equal(over.requiredAtempo, 2.4);
  assert.equal(over.truncatedDialogue, false);
  assert.equal(over.hardCut, false);
  assert.equal(over.preserveFullDialogue, true);
  assert.equal(over.effectiveDurationSec, 8);
  assert.equal(over.suggestedShotDurationSec, 8);
  assert.match(over.filter, /atempo=1\.5000/);
  assert.doesNotMatch(over.filter, /atrim=/);
  assert.deepEqual(over.trimArgs, []);
  assert.ok(over.warnings.some((w) => w.code === 'AUDIO_DURATION_OVER_LIMIT' && w.severity === 'warning'));

  // 策略 2：apad 补静音对齐
  const pad = buildSingleSlotAudioAlignment({
    shotDurationSec: 6,
    audioDurationSec: 3.5,
    slotRole: 'sfx',
  });
  assert.equal(pad.ok, true);
  assert.equal(pad.strategy, 'apad');
  assert.equal(pad.padDurationSec, 2.5);
  assert.equal(pad.effectiveDurationSec, 6);
  assert.equal(pad.truncatedDialogue, false);
  assert.match(pad.filter, /apad=pad_dur=2\.500,atrim=0:6\.000/);

  // 策略 2b：过短音频触发静音占比提示
  const longPad = buildSingleSlotAudioAlignment({
    shotDurationSec: 8,
    audioDurationSec: 1.5,
    slotRole: 'dialogue',
  });
  assert.equal(longPad.strategy, 'apad');
  assert.ok(longPad.warnings.some((w) => w.code === 'AUDIO_PAD_LONG_SILENCE'));

  // 策略 3：anullsrc 空轨兜底（hasAudio=false 或 audioDurationSec<=0）
  const empty1 = buildSingleSlotAudioAlignment({
    shotDurationSec: 5,
    hasAudio: false,
    slotRole: 'dialogue',
  });
  assert.equal(empty1.ok, true);
  assert.equal(empty1.strategy, 'anullsrc');
  assert.equal(empty1.effectiveDurationSec, 5);
  assert.match(empty1.filter, /anullsrc=channel_layout=stereo:sample_rate=48000:d=5\.000,atrim=0:5\.000/);
  assert.deepEqual(empty1.inputArgs.slice(0, 3), ['-f', 'lavfi', '-i']);
  assert.ok(empty1.warnings.some((w) => w.code === 'AUDIO_SLOT_EMPTY_FALLBACK'));

  const empty2 = buildSingleSlotAudioAlignment({
    shotDurationSec: 4,
    audioDurationSec: 0,
    slotRole: 'sfx',
  });
  assert.equal(empty2.strategy, 'anullsrc');

  // 容差内精确匹配 + 多段 atempo 链拆分
  const exact = buildSingleSlotAudioAlignment({ shotDurationSec: 5, audioDurationSec: 5.02 });
  assert.equal(exact.strategy, 'passthrough');
  assert.equal(buildAtempoFilterChain(2.5), 'atempo=2.0000,atempo=1.2500');
  assert.equal(buildAtempoFilterChain(0.25), 'atempo=0.5000,atempo=0.5000');

  // 无效镜头时长报错不崩
  const bad = buildSingleSlotAudioAlignment({ shotDurationSec: -2, audioDurationSec: 3 });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'INVALID_SHOT_DURATION');
});

test('r89-05 buildAudioFilterComplex integrates single-slot alignment and preserves full dialogue on over-limit', () => {
  const overRes = buildAudioFilterComplex({
    hasDialogue: true,
    hasBgm: true,
    totalDurationSec: 5,
    audioDurationSec: 10,
  });
  assert.match(overRes.filterComplex, /atempo=1\.5000/);
  assert.match(overRes.filterComplex, /sidechaincompress/);
  assert.deepEqual(overRes.trimArgs, []);
  assert.equal(overRes.slotAlignment.overLimit, true);
  assert.ok(overRes.warnings.some((w) => w.code === 'AUDIO_DURATION_OVER_LIMIT'));

  const emptySlotRes = buildAudioFilterComplex({
    hasDialogue: false,
    hasBgm: false,
    alignSingleSlot: true,
    totalDurationSec: 6,
  });
  assert.match(emptySlotRes.filterComplex, /anullsrc=/);
  assert.match(emptySlotRes.filterComplex, /\[outa\]/);
  assert.equal(emptySlotRes.slotAlignment.strategy, 'anullsrc');
});

/* ---------------------------------------------------------------------------
 * 3. Prompt 契约三件：单一事实来源 + 模板注入 + 缺失警告机检
 * ------------------------------------------------------------------------- */

test('r89-06 prompt contracts share a single source of truth across imagePromptLock and huobaoPrompt', () => {
  assert.equal(PROMPT_CONTRACTS, LOCK_PROMPT_CONTRACTS);
  assert.equal(validatePromptContracts, lockValidatePromptContracts);
  assert.equal(Object.isFrozen(PROMPT_CONTRACTS), true);
  assert.equal(Object.isFrozen(PROMPT_CONTRACTS.propScaleSecondary), true);
  assert.equal(Object.isFrozen(PROMPT_CONTRACTS.antiSplitScreen), true);
  assert.equal(Object.isFrozen(PROMPT_CONTRACTS.firstToLastMotion), true);

  // 门控开启：有道具（propLocks>0）+ 多参考图非设定表（refCount>1）+ 非 static 运镜 -> 三契约必须注入
  const propKey = { name: '黄铜钥匙', material: '黄铜', color: '暗金', size: '掌心长' };
  const expectedPropLine = formatPropScaleContract({ era: 'unknown', propNames: ['黄铜钥匙'] });
  const blockWithProps = {
    scene: '@天台走廊',
    characters: ['@林默'],
    endFrameCamera: '特写微仰落点',
    shots: [
      {
        shotId: 's1',
        scene: '@天台走廊',
        characters: ['@林默'],
        props: [propKey],
        camera: '中景缓推',
        action: '林默握住黄铜钥匙停步',
        dialogue: '门锁没换。',
        durationSec: 4,
      },
      {
        shotId: 's2',
        scene: '@天台走廊',
        characters: ['@林默'],
        camera: '近景反打',
        action: '林默抬手将钥匙抵向锁孔',
        dialogue: '跟我来。',
        durationSec: 4,
      },
    ],
  };

  const out = generateHuobaoDualPrompts(blockWithProps, {
    sourceDialogues: ['门锁没换。', '跟我来。'],
  });
  assert.equal(out.ok, true);
  assert.equal(out.imagePromptLocks.propLocks.length, 1);
  assert.equal(out.contractValidation.ok, true);
  assert.equal(out.contractValidation.warnings.length, 0);
  // 不触发心理词 / 比喻词 / 静态动作词误报
  assert.equal(out.compliance.warnings.length, 0);

  // image_prompt 含 ①道具真实比例次要元素铁律（SSOT 时代自适应句）+ ②多参考图防分屏负向词
  assert.ok(out.image_prompt.includes(expectedPropLine));
  assert.ok(out.image_prompt.includes(PROMPT_CONTRACTS.antiSplitScreen.text));
  assert.match(out.image_prompt, /\[图N\]/);

  // video_prompt 含 ① + ② + ③同镜首帧→尾帧运镜演化（含起止机位）
  assert.ok(out.video_prompt.includes(expectedPropLine));
  assert.ok(out.video_prompt.includes(PROMPT_CONTRACTS.antiSplitScreen.text));
  assert.match(out.video_prompt, /首帧→尾帧运镜演化：镜头从首帧（中景缓推）连续运镜演化到尾帧（特写微仰落点）/);
  assert.match(out.video_prompt, /防定格/);
  assert.match(out.video_prompt, /防跳切/);

  // 重复 composeLockedImagePrompt 保持幂等
  const once = buildImagePromptWithLocks(blockWithProps);
  const twice = composeLockedImagePrompt(once.image_prompt, {
    scene: '@天台走廊',
    characters: ['@林默'],
    props: [propKey],
  });
  assert.equal(once.image_prompt, twice.image_prompt);

  // 门控豁免 1：无道具（propLocks===0）但多参考图且非 static -> 不注入 ①，仍注入 ② 与 video ③
  const blockNoProps = {
    scene: '@天台走廊',
    characters: ['@林默'],
    endFrameCamera: '特写微仰落点',
    shots: [
      {
        shotId: 's1',
        scene: '@天台走廊',
        characters: ['@林默'],
        camera: '中景缓推',
        action: '林默停步抬头',
        dialogue: '门锁没换。',
        durationSec: 4,
      },
      {
        shotId: 's2',
        scene: '@天台走廊',
        characters: ['@林默'],
        camera: '近景反打',
        action: '林默走向门前',
        dialogue: '跟我来。',
        durationSec: 4,
      },
    ],
  };
  const outNoProps = generateHuobaoDualPrompts(blockNoProps, {
    sourceDialogues: ['门锁没换。', '跟我来。'],
  });
  assert.equal(outNoProps.ok, true);
  assert.equal(outNoProps.imagePromptLocks.propLocks.length, 0);
  assert.equal(outNoProps.contractValidation.ok, true);
  assert.equal(outNoProps.contractValidation.warnings.length, 0);
  assert.equal(outNoProps.image_prompt.includes('道具真实比例铁律'), false);
  assert.equal(outNoProps.video_prompt.includes('道具真实比例铁律'), false);
  assert.ok(outNoProps.image_prompt.includes(PROMPT_CONTRACTS.antiSplitScreen.text));
  assert.ok(outNoProps.video_prompt.includes(PROMPT_CONTRACTS.antiSplitScreen.text));
  assert.match(outNoProps.video_prompt, /首帧→尾帧运镜演化：镜头从首帧（中景缓推）连续运镜演化到尾帧（特写微仰落点）/);
  assert.equal(outNoProps.contractValidation.image.required.includes('prop_scale_secondary'), false);
  assert.equal(outNoProps.contractValidation.video.required.includes('prop_scale_secondary'), false);

  // 门控豁免 2：单参考图（refCount===1，无道具、无场景）-> 不注入 ① ②，非 static 仍注入 ③
  const outSingleRef = generateHuobaoDualPrompts({
    characters: ['@林默'],
    shots: [
      { characters: ['@林默'], camera: '中景缓推', action: '林默转身看向镜头', durationSec: 4 },
    ],
  });
  assert.equal(outSingleRef.contractValidation.ok, true);
  assert.equal(outSingleRef.image_prompt.includes('道具真实比例铁律'), false);
  assert.equal(outSingleRef.image_prompt.includes(PROMPT_CONTRACTS.antiSplitScreen.text), false);
  assert.equal(outSingleRef.video_prompt.includes(PROMPT_CONTRACTS.antiSplitScreen.text), false);
  assert.match(outSingleRef.video_prompt, /首帧→尾帧运镜演化/);

  // 门控豁免 3：多参考图设定表（isGridSheet: true）-> 不注入 ② 防分屏
  const outSheet = generateHuobaoDualPrompts({
    scene: '@天台走廊',
    characters: ['@林默'],
    isGridSheet: true,
    refCount: 4,
    shots: [
      { scene: '@天台走廊', characters: ['@林默'], camera: '角色四视图设定表', action: '林默正面站立', durationSec: 4 },
    ],
  });
  assert.equal(outSheet.contractValidation.ok, true);
  assert.equal(outSheet.image_prompt.includes(PROMPT_CONTRACTS.antiSplitScreen.text), false);
  assert.equal(outSheet.video_prompt.includes(PROMPT_CONTRACTS.antiSplitScreen.text), false);

  // 门控豁免 4：static 固定镜头 + 无道具 + 单图 -> 三契约均不注入且机检不误报
  const outStatic = generateHuobaoDualPrompts({
    characters: ['@林默'],
    shots: [
      { characters: ['@林默'], camera: '中景固定镜头', action: '林默静立凝视前方', durationSec: 4 },
    ],
  });
  assert.equal(outStatic.contractValidation.ok, true);
  assert.equal(outStatic.contractValidation.warnings.length, 0);
  assert.equal(outStatic.image_prompt.includes('道具真实比例铁律'), false);
  assert.equal(outStatic.image_prompt.includes(PROMPT_CONTRACTS.antiSplitScreen.text), false);
  assert.equal(outStatic.video_prompt.includes('道具真实比例铁律'), false);
  assert.equal(outStatic.video_prompt.includes(PROMPT_CONTRACTS.antiSplitScreen.text), false);
  assert.doesNotMatch(outStatic.video_prompt, /首帧→尾帧运镜演化/);
});

test('r89-07 machine checker detects missing prompt contracts and emits explicit warnings', () => {
  // 未传门控参数时保持全量检查：三件全缺
  const emptyCheck = validatePromptContracts('中景固定镜头，林默站在门前。');
  assert.equal(emptyCheck.ok, false);
  assert.deepEqual(emptyCheck.missingCodes, [
    'contract_missing_prop_scale_secondary',
    'contract_missing_anti_split_screen',
    'contract_missing_first_to_last_motion',
  ]);
  assert.ok(emptyCheck.warnings.every((w) => w.severity === 'warning'));

  // 显式门控开启时，逐项缺失必须检出
  const gatedOn = validatePromptContracts('中景缓推，林默握住钥匙停步。', {
    kind: 'video',
    propCount: 1,
    refCount: 2,
    isGridSheet: false,
    camera: '中景缓推',
  });
  assert.equal(gatedOn.ok, false);
  assert.deepEqual(gatedOn.missingCodes, [
    'contract_missing_prop_scale_secondary',
    'contract_missing_anti_split_screen',
    'contract_missing_first_to_last_motion',
  ]);

  // 显式门控豁免时，机检不得误报（无道具 / 单图 / 设定表 / static）
  assert.equal(validatePromptContracts('林默站在门前。', {
    kind: 'video',
    propCount: 0,
    refCount: 1,
    camera: '中景固定镜头',
  }).ok, true);
  assert.equal(validatePromptContracts('角色四视图设定表。', {
    kind: 'image',
    propCount: 0,
    refCount: 4,
    isGridSheet: true,
  }).ok, true);
  assert.equal(validatePromptContracts('中景固定镜头，林默凝视门缝。', {
    kind: 'video',
    propCount: 0,
    refCount: 1,
    movement: 'static',
  }).ok, true);

  // 仅缺 ②（分屏负向词缺少 [图N] 只作参考不拼版）
  const partial = [
    PROMPT_CONTRACTS.propScaleSecondary.text,
    '禁止分屏、拼贴、多宫格与边框',
    PROMPT_CONTRACTS.firstToLastMotion.text,
  ].join('\n');
  const partialCheck = validatePromptContracts(partial, { kind: 'video' });
  assert.equal(partialCheck.ok, false);
  assert.deepEqual(partialCheck.missingCodes, ['contract_missing_anti_split_screen']);
  assert.deepEqual(partialCheck.checks.anti_split_screen.missingParts, ['ref_slot_no_collage']);

  // 仅缺 ③（防定格/防跳切缺失）
  const noFreezeGuard = [
    PROMPT_CONTRACTS.propScaleSecondary.text,
    PROMPT_CONTRACTS.antiSplitScreen.text,
    '首帧→尾帧运镜演化：镜头推进到近景，主体动作连贯衔接。',
  ].join('\n');
  const noFreezeCheck = validatePromptContracts(noFreezeGuard, { kind: 'video' });
  assert.equal(noFreezeCheck.ok, false);
  assert.deepEqual(noFreezeCheck.missingCodes, ['contract_missing_first_to_last_motion']);
  assert.deepEqual(noFreezeCheck.checks.first_to_last_motion.missingParts, ['anti_freeze_anti_jumpcut']);

  // generateHuobaoDualPrompts 对手写缺失契约且有道具/多参考图的 image_prompt 产生机检警告
  const customOut = generateHuobaoDualPrompts({
    scene: '@天台走廊',
    characters: ['@林默'],
    shots: [
      {
        scene: '@天台走廊',
        characters: ['@林默'],
        props: [{ name: '黄铜钥匙', material: '黄铜', color: '暗金', size: '掌心长' }],
        camera: '中景缓推',
        action: '林默停步',
        image_prompt: '[首帧静态画面 / image_prompt]\n场景锚点：@天台走廊\n人物站在门口',
        durationSec: 4,
      },
      {
        scene: '@天台走廊',
        characters: ['@林默'],
        camera: '近景',
        action: '林默抬头',
        durationSec: 4,
      },
    ],
  });
  assert.equal(customOut.contractValidation.ok, false);
  assert.equal(customOut.contractValidation.image.ok, false);
  assert.equal(customOut.contractValidation.video.ok, true);
  assert.ok(customOut.warnings.some((w) => w.code === 'contract_missing_prop_scale_secondary' && w.target === 'image_prompt'));
  assert.ok(customOut.warnings.some((w) => w.code === 'contract_missing_anti_split_screen' && w.target === 'image_prompt'));

  // generateHuobaoDualPrompts 对手写无道具/单参考图/static 的 image_prompt 不误报
  const exemptCustomOut = generateHuobaoDualPrompts({
    characters: ['@林默'],
    shots: [
      {
        characters: ['@林默'],
        camera: '中景固定镜头',
        action: '林默停步',
        image_prompt: '[首帧静态画面 / image_prompt]\n人物站在门口',
        durationSec: 4,
      },
    ],
  });
  assert.equal(exemptCustomOut.contractValidation.ok, true);
  assert.equal(exemptCustomOut.contractValidation.image.ok, true);
  assert.equal(exemptCustomOut.contractValidation.video.ok, true);
  assert.equal(exemptCustomOut.contractValidation.warnings.length, 0);

  // generateHuobaoDualPrompts 对手写无道具/设定表（isGridSheet: true, refCount>1）不误报防分屏
  const sheetCustomOut = generateHuobaoDualPrompts({
    scene: '@天台走廊',
    characters: ['@林默'],
    isGridSheet: true,
    refCount: 4,
    shots: [
      {
        scene: '@天台走廊',
        characters: ['@林默'],
        camera: '角色四视图设定表',
        action: '林默站立',
        image_prompt: '[首帧静态画面 / image_prompt]\n角色四视图设定表',
        durationSec: 4,
      },
    ],
  });
  assert.equal(sheetCustomOut.contractValidation.ok, true);
  assert.equal(sheetCustomOut.contractValidation.warnings.length, 0);

  // validatePromptCompliance 开启 checkContracts 后（未传门控）报告三项缺失警告；门控豁免时不误报
  const comp = validatePromptCompliance('林默站在走廊中央。', { checkContracts: true });
  assert.equal(comp.ok, false);
  assert.equal(comp.hasWarnings, true);
  assert.ok(comp.warnings.some((w) => w.code === 'contract_missing_prop_scale_secondary'));
  assert.ok(comp.warnings.some((w) => w.code === 'contract_missing_anti_split_screen'));
  assert.ok(comp.warnings.some((w) => w.code === 'contract_missing_first_to_last_motion'));

  const compExempt = validatePromptCompliance('林默站在走廊中央。', {
    checkContracts: true,
    propCount: 0,
    refCount: 1,
    camera: '中景固定镜头',
  });
  assert.equal(compExempt.ok, true);
  assert.equal(compExempt.warnings.length, 0);

  // validateImagePromptLocks 透出 contractValidation 与 contractWarnings（未传门控查 2 项；门控豁免 0 误报）
  const lockCheck = validateImagePromptLocks('仅包含最简描述的首帧', { characters: [], scene: null });
  assert.equal(lockCheck.ok, true); // 锁项本身 0 待检项
  assert.equal(lockCheck.contractValidation.ok, false);
  assert.equal(lockCheck.contractWarnings.length, 2);

  const lockCheckExempt = validateImagePromptLocks('仅包含最简描述的首帧', {
    characters: [],
    scene: null,
    propCount: 0,
    refCount: 1,
  });
  assert.equal(lockCheckExempt.ok, true);
  assert.equal(lockCheckExempt.contractValidation.ok, true);
  assert.equal(lockCheckExempt.contractWarnings.length, 0);

  // buildVideoPrompt 单独调用：有道具/多参考图/非 static 携带三契约；无道具/单图/static 不注入且不误报
  const vpFull = buildVideoPrompt({
    scene: '@走廊',
    characters: ['@林默'],
    shots: [
      {
        scene: '@走廊',
        characters: ['@林默'],
        props: [{ name: '黄铜钥匙', material: '黄铜', color: '暗金', size: '掌心长' }],
        camera: '中景缓推',
        action: '林默迈步',
        durationSec: 4,
      },
    ],
  });
  assert.ok(vpFull.includes('道具真实比例铁律'));
  assert.ok(vpFull.includes(PROMPT_CONTRACTS.antiSplitScreen.text));
  assert.match(vpFull, /首帧→尾帧运镜演化/);
  assert.equal(validatePromptContracts(vpFull, {
    kind: 'video',
    propCount: 1,
    refCount: 3,
    camera: '中景缓推',
  }).ok, true);

  const vpBareStatic = buildVideoPrompt({
    characters: ['@林默'],
    shots: [{ characters: ['@林默'], camera: '中景固定镜头', action: '林默静立', durationSec: 4 }],
  });
  assert.equal(vpBareStatic.includes('道具真实比例铁律'), false);
  assert.equal(vpBareStatic.includes(PROMPT_CONTRACTS.antiSplitScreen.text), false);
  assert.doesNotMatch(vpBareStatic, /首帧→尾帧运镜演化/);
  assert.equal(validatePromptContracts(vpBareStatic, {
    kind: 'video',
    propCount: 0,
    refCount: 1,
    camera: '中景固定镜头',
  }).ok, true);
});
