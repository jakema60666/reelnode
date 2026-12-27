import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DETAIL_CATEGORIES,
  validateManjuDetails,
  formatManjuDetailReport,
  subtitleSafeArea,
  shotScaleRank,
} from '../src/core/manjuDetailContinuity.js';

const base = (over = {}) => ({
  id: 'S1', sceneId: '大殿', timeOfDay: '白天', durationSec: 8,
  shotScale: 'wide', subjectType: '双人', angleDeg: 0,
  characters: [
    { name: '贺平生', screenSide: 'left', eyeline: 'right', wardrobe: '粗布短打', hair: '束发', makeup: '素颜', ageBand: '少年', identityLock: 'LOCK-贺平生-少年束发' },
    { name: '张老大', screenSide: 'right', eyeline: 'left', wardrobe: '粗布短打敞怀', hair: '散发', makeup: '素颜', ageBand: '中年', identityLock: 'LOCK-张老大-中年散发' },
  ],
  twinBanDeclared: true,
  lighting: { landmark: '东窗', colorTempK: 5600 },
  audio: { roomProfile: '大空间短回响', reverb: '短回响' },
  tailFrame: { available: true },
  ...over,
});
const next = (over = {}) => base({
  id: 'S2', shotScale: 'close', angleDeg: 30, firstFrameRef: 'prev_tail_frame', ...over,
});
const cats = (r) => r.issues.map((i) => `${i.category}:${i.severity}`);

test('12 categories declared', () => {
  assert.equal(DETAIL_CATEGORIES.length, 12);
});

test('clean adjacent pair passes', () => {
  const r = validateManjuDetails([base(), next()]);
  assert.equal(r.ok, true, formatManjuDetailReport(r));
  assert.equal(r.errorCount, 0);
});

test('tail relay: scene change forced relay is error; same scene no relay warns', () => {
  const forced = validateManjuDetails([base(), next({ sceneId: '后山', transition: '空镜转场' })]);
  assert.ok(cats(forced).includes('tail_frame_relay:error'));
  const skipped = validateManjuDetails([base(), next({ firstFrameRef: '' })]);
  assert.ok(cats(skipped).includes('tail_frame_relay:warning'));
  const declared = validateManjuDetails([base(), next({ firstFrameRef: '', relayDecision: 'independent' })]);
  assert.ok(!cats(declared).some((c) => c.startsWith('tail_frame_relay')));
});

test('axis: both sides swapped is jump-axis error, crossing marker exempts', () => {
  const swappedChars = [
    { ...base().characters[0], screenSide: 'right', eyeline: 'left' },
    { ...base().characters[1], screenSide: 'left', eyeline: 'right' },
  ];
  const r = validateManjuDetails([base(), next({ characters: swappedChars })]);
  assert.ok(cats(r).includes('axis_blocking:error'));
  const ok = validateManjuDetails([base(), next({ characters: swappedChars, axisCrossing: true })]);
  assert.ok(!cats(ok).includes('axis_blocking:error'));
});

test('prop: damaged regression, vanish, holder jump, same-hand double hold', () => {
  const withProp = (p) => ({ props: [p] });
  const reg = validateManjuDetails([
    base(withProp({ name: '破陶盆', holder: '贺平生', hand: 'left', damaged: true })),
    next(withProp({ name: '破陶盆', holder: '贺平生', hand: 'left', damaged: false })),
  ]);
  assert.ok(cats(reg).includes('prop_state:error'));
  const vanish = validateManjuDetails([
    base(withProp({ name: '水桶', holder: '贺平生', hand: 'right' })), next(),
  ]);
  assert.ok(cats(vanish).includes('prop_state:error'));
  const jump = validateManjuDetails([
    base(withProp({ name: '扁担', holder: '贺平生', hand: 'right' })),
    next(withProp({ name: '扁担', holder: '张老大', hand: 'right' })),
  ]);
  assert.ok(cats(jump).includes('prop_state:error'));
  const dbl = validateManjuDetails([base({
    props: [
      { name: '水桶', holder: '贺平生', hand: 'left' },
      { name: '破陶盆', holder: '贺平生', hand: 'left' },
    ],
  })]);
  assert.ok(cats(dbl).includes('prop_state:error'));
});

test('wardrobe/hair/makeup sudden change and scar mirror', () => {
  const chars = [{ ...base().characters[0], wardrobe: '锦袍', scarSide: 'right' }, base().characters[1]];
  const prevChars = [{ ...base().characters[0], scarSide: 'left' }, base().characters[1]];
  const r = validateManjuDetails([base({ characters: prevChars }), next({ characters: chars })]);
  assert.equal(r.byCategory.wardrobe_hair_makeup.error, 2);
});

test('lighting: landmark move, color temp jump, time jump', () => {
  const r = validateManjuDetails([base(), next({
    lighting: { landmark: '西门', colorTempK: 3200 }, timeOfDay: '夜晚',
  })]);
  assert.equal(r.byCategory.lighting_color_time.error, 3);
});

test('shot scale: jump-cut trio and 3-run rhythm', () => {
  const jump = validateManjuDetails([base(), next({ shotScale: 'medium', angleDeg: 10 })]);
  assert.ok(cats(jump).includes('shot_scale:error'));
  const run = validateManjuDetails([
    base({ id: 'A', shotScale: 'medium' }),
    next({ id: 'B', shotScale: 'medium', subjectType: '单人', tailFrame: { available: false } }),
    next({ id: 'C', shotScale: 'medium', subjectType: '道具', firstFrameRef: '', relayDecision: 'independent' }),
  ]);
  assert.ok(cats(run).includes('shot_scale:warning'));
  assert.equal(shotScaleRank({ shotScale: '特写' }), 4);
});

test('eyeline: left character looking left at partner is error', () => {
  const chars = [{ ...base().characters[0], eyeline: 'left' }, base().characters[1]];
  const r = validateManjuDetails([base(), next({ characters: chars })]);
  assert.ok(cats(r).includes('eyeline:error'));
});

test('action: cross-segment unfinished hard relay is error; margins warn', () => {
  const r = validateManjuDetails([
    base({ action: { phase: 'unfinished', state: '抬手' } }),
    next({ action: { phase: 'stable', state: '落手' }, headMarginSec: 0.1 }),
  ]);
  assert.ok(cats(r).includes('action_relay:error'));
  assert.ok(cats(r).includes('action_relay:warning'));
});

test('audio: room change, bgm fades, ducking, loudness, peak', () => {
  const r = validateManjuDetails([base(), next({
    dialogueSpeakers: ['贺平生'],
    audio: {
      roomProfile: '贴麦无房间感', reverb: '无',
      loudnessLufs: -14, truePeakDbtp: -0.5,
      bgm: { fadeInSec: 5, fadeOutSec: 5, duckDb: -6, abruptCut: true },
    },
  })]);
  assert.ok(r.byCategory.audio_room_bgm.warning >= 5, formatManjuDetailReport(r));
});

test('subtitle safe area, line length, read time, VO lips, multi speaker', () => {
  assert.equal(subtitleSafeArea({ aspectRatio: '9:16' }).bottomPct, 24);
  assert.equal(subtitleSafeArea({ aspectRatio: '16:9' }).bottomPct, 9);
  const r = validateManjuDetails([base({
    aspectRatio: '9:16', voiceOver: true, lipsMoving: true,
    dialogueSpeakers: ['贺平生', '张老大'],
    subtitle: { bottomPct: 5, lines: [{ text: '这是一句明显超过十二个字的字幕台词啊', durationSec: 0.5 }] },
  })]);
  assert.ok(cats(r).includes('subtitle_lipsync:error'));
  assert.ok(r.byCategory.subtitle_lipsync.warning >= 3, formatManjuDetailReport(r));
});

test('transition: scene change bare warns; insert with people errors', () => {
  const bare = validateManjuDetails([base(), next({ sceneId: '后山', firstFrameRef: '', relayDecision: 'independent' })]);
  assert.ok(cats(bare).includes('transition_insert:warning'));
  const insert = validateManjuDetails([base({ isInsert: true, durationSec: 0.3 })]);
  assert.ok(cats(insert).includes('transition_insert:error'));
  assert.ok(cats(insert).includes('transition_insert:warning'));
});

test('identity: face score, age drift, lock paraphrase, multi-view board, twin ban', () => {
  const chars = [{ ...base().characters[0], faceScore: 1, ageBand: '青年', identityLock: '改写过的锁' }, base().characters[1]];
  const r = validateManjuDetails([base(), next({ characters: chars, referenceKind: 'multi_view_board', twinBanDeclared: false })]);
  assert.ok(r.byCategory.identity_age_qc.error >= 3, formatManjuDetailReport(r));
  assert.ok(r.byCategory.identity_age_qc.warning >= 2);
});

test('report format and empty input', () => {
  assert.equal(validateManjuDetails([]).ok, true);
  const text = formatManjuDetailReport(validateManjuDetails([base(), next()]));
  assert.match(text, /12 项细节全部通过/);
});
