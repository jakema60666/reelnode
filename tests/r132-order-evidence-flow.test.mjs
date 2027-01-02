import test from 'node:test';
import assert from 'node:assert/strict';
import { createOrder, acceptResult, finishOrder } from '../src/core/orderPipeline.js';

const QC = { transcriptChecked: true, framesChecked: true, continuityChecked: true };
const STITCH = { exists: true, path: 'out.mp4', bytes: 2048, durationSec: 8 };
const blocking = {
  sceneId: 'tangwu', segmentId: 'SEG1',
  coordinateSystem: { origin: '桌', anchors: [{ id: 'table', name: '八仙桌', x: 0, z: 0 }], entrances: [], fixedProps: [] },
  camera: { id: 'cam', x: 0, z: 6, yawDeg: 180, fovDeg: 45 },
  placements: [
    { characterId: 'song', name: '宋知夏', x: -1.5, z: 1, facingDeg: 90, anchorId: 'table', anchorSide: 'left', along: 0.3, posture: 'stand' },
    { characterId: 'liu', name: '刘长贵', x: 0.8, z: -0.9, facingDeg: -60, anchorId: 'table', anchorSide: 'back', along: 0.6, posture: 'sit' },
  ],
  axis: { aId: 'song', bId: 'liu' },
};
function makeOrder() {
  const r = createOrder({
    id: 'ep-evidence',
    segments: [{
      id: 'SEG1', firstFrame: 'a.png', blocking,
      referenceImages: [{ name: '宋知夏', path: 'song.png' }, { name: '刘长贵', path: 'liu.png' }],
      shots: [{ id: 'S1', dialogue: '他在家里等我', dialogueVerbatim: '他在家里等我' }],
    }],
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.order;
}

test('frustum binding enters video task dispatch with @图 slots', () => {
  const order = makeOrder();
  const video = order.tasks.find((t) => t.type === 'video');
  assert.ok(video.frustumBinding, 'frustumBinding attached');
  assert.equal(video.frustumBinding.approved, false);
  const song = video.frustumBinding.subjects.find((s) => s.name === '宋知夏');
  assert.ok(song.slot >= 2 && song.refLabel.includes(String(song.slot)));
  assert.ok(song.xPercent < 50);
  assert.match(video.frustumDeclaration, /宋知夏/);
  assert.equal(video.dispatch.frustumBinding, video.frustumBinding);
});

test('reference audio hash: verified without sha blocks, with sha passes', () => {
  const pkg = {
    id: 'ep-hash',
    segments: [{ id: 'SEG1', firstFrame: 'a.png', referenceAudioUrls: ['media/ref.wav'],
      shots: [{ id: 'S1', dialogue: '你好', dialogueVerbatim: '你好' }] }],
  };
  const bad = createOrder(pkg, { verifiedVoiceMetaByUrl: { 'media/ref.wav': { verified: true } } });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'REFERENCE_AUDIO_HASH_INVALID');
  const good = createOrder(pkg, { verifiedVoiceMetaByUrl: { 'media/ref.wav': { verified: true, sha256: 'a'.repeat(64) } } });
  assert.equal(good.ok, true, JSON.stringify(good));
});

test('finish: homophone transcript passes, misread blocks, vlm evidence attached never approved', () => {
  const order = makeOrder();
  acceptResult(order, 'SEG1:previs', 'previs.mp4', { artifactMeta: { exists: true, bytes: 100, ftyp: true, durationSec: 8, format: 'mp4' } }); acceptResult(order, 'SEG1', 'seg1.mp4');
  const diag = {
    ok: true,
    images: {
      anchorGrid: { path: 'a.png', sha256: 'a'.repeat(64), timestampsSec: [0.5, 2, 4, 6] },
      sequenceStrip: { path: 'b.png', sha256: 'b'.repeat(64), timestampsSec: [0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5] },
      roiZoomStrip: { path: 'c.png', sha256: 'c'.repeat(64), timestampsSec: [1, 3, 5, 7] },
    },
    metrics: { sampleCount: 16, freeze: { detected: false }, brightnessJumps: { detected: false }, colorDrift: { detected: false } },
    issues: [],
  };
  const fin = finishOrder(order, { ...QC, transcript: '她再家里等我', diagnostics: diag, requireVlmEvidence: true }, STITCH);
  assert.equal(fin.ok, true, JSON.stringify(fin));
  assert.equal(order.dialogueAsrCheck.approved, false);
  assert.ok(order.vlmEvidence);
  assert.equal(order.vlmEvidence.approved, false);
  assert.notEqual(order.vlmEvidence.verdict, 'passed');

  const order2 = makeOrder();
  acceptResult(order2, 'SEG1:previs', 'previs.mp4', { artifactMeta: { exists: true, bytes: 100, ftyp: true, durationSec: 8, format: 'mp4' } }); acceptResult(order2, 'SEG1', 'seg1.mp4');
  const blocked = finishOrder(order2, { ...QC, transcript: '他去医院看病了' }, STITCH);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'DIALOGUE_ASR_MISMATCH');
  assert.equal(order2.status === 'stitched', false);
});

test('ASR arabic numerals match chinese numeral dialogue', async () => {
  const { checkDialogueTranscript } = await import('../src/core/dialogueAsrCheck.js');
  assert.equal(checkDialogueTranscript(['三百二十元补助必须归我'], '320元补助必须归我').status, 'pass');
});
