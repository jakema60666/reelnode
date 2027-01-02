import test from 'node:test';
import assert from 'node:assert/strict';
import { compileComposition } from '../src/core/previsStage.js';
import { buildFrustumBinding } from '../src/core/frustumBinding.js';
import { validateReferenceAudioHashes } from '../src/core/referenceAudioHash.js';

const codes = (list) => list.map((item) => item.code);

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const SHA_UPPER = 'ABCDEF0123456789'.repeat(4);

function makeTwoShotBlocking() {
  return {
    sceneId: 'sc_01',
    segmentId: 'seg_01',
    camera: { id: 'cam_main', x: 0, z: 6, y: 1.6, yawDeg: 180, fovDeg: 45 },
    placements: [
      {
        characterId: 'char_lin',
        name: '林墨',
        x: -1.1,
        z: 1.0,
        facingDeg: 20,
        posture: 'stand',
        task: '持伞',
        present: true,
      },
      {
        characterId: 'char_su',
        name: '苏晴',
        x: 1.1,
        z: 1.0,
        facingDeg: -20,
        posture: 'sit',
        task: '翻看信件',
        present: true,
      },
    ],
  };
}

/* ---------------- frustumBinding.js ---------------- */

test('frustumBinding: default framingSlot=1 binds @图2/@图3 and matches compileComposition exactly', () => {
  const blocking = makeTwoShotBlocking();
  const refs = [
    { characterId: 'char_lin', name: '林墨造型A', url: 'media/lin.png' },
    { name: '苏晴', url: 'media/su.png' },
  ];
  const blockingSnap = structuredClone(blocking);
  const refsSnap = structuredClone(refs);

  const comp = compileComposition(blocking, { aspectRatio: '16:9' });
  const res = buildFrustumBinding(blocking, refs, { aspectRatio: '16:9' });

  assert.equal(res.ok, true);
  assert.equal(res.framingSlot, 1);
  assert.equal(res.segmentId, 'seg_01');
  assert.equal(res.sceneId, 'sc_01');
  assert.equal(res.aspectRatio, '16:9');
  assert.deepEqual(res.camera, comp.camera);
  assert.equal(res.evidenceOnly, true);
  assert.equal(res.approved, false);
  assert.equal(res.autoApproved, false);
  assert.deepEqual(res.warnings, []);
  assert.equal(res.subjects.length, 2);

  for (let i = 0; i < comp.subjects.length; i += 1) {
    assert.equal(res.subjects[i].xPercent, comp.subjects[i].xPercent);
    assert.equal(res.subjects[i].centerYPercent, comp.subjects[i].centerYPercent);
    assert.equal(res.subjects[i].heightPercent, comp.subjects[i].heightPercent);
    assert.equal(res.subjects[i].depthM, comp.subjects[i].depthM);
    assert.equal(res.subjects[i].headYPercent, comp.subjects[i].headYPercent);
    assert.equal(res.subjects[i].feetYPercent, comp.subjects[i].feetYPercent);
    assert.deepEqual(res.subjects[i].color, comp.subjects[i].color);
    assert.equal(res.subjects[i].posture, comp.subjects[i].posture);
    assert.equal(res.subjects[i].task, comp.subjects[i].task);
  }

  assert.equal(res.subjects[0].slot, 2);
  assert.equal(res.subjects[0].refLabel, '@图2');
  assert.equal(res.subjects[0].bound, true);
  assert.equal(res.subjects[1].slot, 3);
  assert.equal(res.subjects[1].refLabel, '@图3');
  assert.equal(res.subjects[1].bound, true);

  assert.match(res.declaration, /@图1/);
  assert.match(res.declaration, /只锁构图/);
  assert.match(res.declaration, /人偶不入画/);
  assert.match(res.declaration, /@图2/);
  assert.match(res.declaration, /@图3/);
  assert.match(res.declaration, new RegExp(`${comp.subjects[0].xPercent}%`));
  assert.match(res.declaration, new RegExp(`${comp.subjects[0].centerYPercent}%`));
  assert.match(res.declaration, new RegExp(`${comp.subjects[0].heightPercent}%`));
  assert.match(res.declaration, new RegExp(`${comp.subjects[1].xPercent}%`));
  assert.match(res.declaration, /外貌服装/);

  // Inputs must not be mutated.
  assert.deepEqual(blocking, blockingSnap);
  assert.deepEqual(refs, refsSnap);
});

test('frustumBinding: framingSlot=false and framingSlot=2 skip occupied slot properly', () => {
  const blocking = makeTwoShotBlocking();
  const refs = ['林墨', '苏晴'];

  const noFraming = buildFrustumBinding(blocking, refs, { framingSlot: false });
  assert.equal(noFraming.ok, true);
  assert.equal(noFraming.framingSlot, null);
  assert.equal(noFraming.subjects[0].slot, 1);
  assert.equal(noFraming.subjects[0].refLabel, '@图1');
  assert.equal(noFraming.subjects[1].slot, 2);
  assert.equal(noFraming.subjects[1].refLabel, '@图2');

  const slot2 = buildFrustumBinding(blocking, refs, { framingSlot: 2 });
  assert.equal(slot2.ok, true);
  assert.equal(slot2.framingSlot, 2);
  assert.equal(slot2.subjects[0].slot, 1);
  assert.equal(slot2.subjects[0].refLabel, '@图1');
  assert.equal(slot2.subjects[1].slot, 3);
  assert.equal(slot2.subjects[1].refLabel, '@图3');
  assert.match(slot2.declaration, /@图2为取景图/);
});

test('frustumBinding: explicit slot honored and collision with framingSlot warns', () => {
  const blocking = makeTwoShotBlocking();
  const refs = [
    { characterId: 'char_lin', name: '不同名字', slot: 1 },
    { characterId: 'char_su', name: '苏晴', slot: 5 },
  ];
  const res = buildFrustumBinding(blocking, refs, { framingSlot: 1 });
  assert.equal(res.ok, false);
  assert.equal(res.subjects[0].slot, 1);
  assert.equal(res.subjects[0].refLabel, '@图1');
  assert.equal(res.subjects[1].slot, 5);
  assert.equal(res.subjects[1].refLabel, '@图5');
  assert.ok(codes(res.warnings).includes('FRAMING_SLOT_COLLISION'));
});

test('frustumBinding: off-frame character declares off-screen even when bound; unbound warns', () => {
  const blocking = {
    sceneId: 'sc_02',
    segmentId: 'seg_02',
    camera: { id: 'cam_main', x: 0, z: 6, y: 1.6, yawDeg: 180, fovDeg: 45 },
    placements: [
      { characterId: 'char_lin', name: '林墨', x: 0, z: 1.0, posture: 'stand', present: true },
      { characterId: 'char_behind', name: '画外甲', x: 0, z: 8.5, posture: 'stand', present: true },
      { characterId: 'char_unbound', name: '无图乙', x: 0.6, z: 1.5, posture: 'stand', present: true },
    ],
  };
  const refs = [
    { character: { id: 'char_lin', name: 'Lin' } },
    { characterId: 'char_behind', label: '画外甲参考' },
  ];

  const res = buildFrustumBinding(blocking, refs);
  assert.equal(res.ok, false);

  const byId = Object.fromEntries(res.subjects.map((s) => [s.characterId, s]));
  assert.equal(byId.char_lin.inFrame, true);
  assert.equal(byId.char_lin.bound, true);
  assert.equal(byId.char_lin.refLabel, '@图2');

  assert.equal(byId.char_behind.inFrame, false);
  assert.equal(byId.char_behind.bound, true);
  assert.equal(byId.char_behind.refLabel, '@图3');
  assert.match(res.declaration, /画外甲.*画外.*不入画.*勿凭空添加/);
  assert.match(res.declaration, /即使已绑定@图3参考图也不因此入画/);

  assert.equal(byId.char_unbound.inFrame, true);
  assert.equal(byId.char_unbound.bound, false);
  assert.equal(byId.char_unbound.slot, null);
  assert.equal(byId.char_unbound.refLabel, null);
  assert.match(res.declaration, /无图乙（未绑定参考图）/);

  const unboundWarn = res.warnings.find((w) => w.code === 'UNBOUND_CHARACTER');
  assert.ok(unboundWarn);
  assert.equal(unboundWarn.characterId, 'char_unbound');
  assert.equal(unboundWarn.name, '无图乙');
});

test('frustumBinding: ambiguous matches and duplicate binding warn deterministically', () => {
  const blocking = {
    sceneId: 'sc_03',
    segmentId: 'seg_03',
    camera: { x: 0, z: 6, y: 1.6, yawDeg: 180, fovDeg: 45 },
    placements: [
      { characterId: 'char_a', name: '阿甲', x: -0.8, z: 1, present: true },
      { characterId: 'char_a', name: '阿甲分身', x: 0.8, z: 1, present: true },
    ],
  };
  const refs = [
    { characterId: 'char_a', name: '阿甲图1' },
    { characterId: 'char_a', name: '阿甲图2' },
  ];

  const res = buildFrustumBinding(blocking, refs);
  assert.equal(res.ok, false);
  assert.equal(res.subjects[0].slot, 2);
  assert.equal(res.subjects[1].slot, 2);
  assert.ok(codes(res.warnings).includes('AMBIGUOUS_REFERENCE_MATCH'));
  assert.ok(codes(res.warnings).includes('DUPLICATE_REFERENCE_BINDING'));
});

/* ---------------- referenceAudioHash.js ---------------- */

test('referenceAudioHash: valid verified local entry is ok and uppercase sha normalizes to lowercase', () => {
  const input = [
    { path: 'media/lin.wav', verification: 'local_file_exists', verified: true, sha256: SHA_UPPER },
  ];
  const snap = structuredClone(input);

  const res = validateReferenceAudioHashes(input, { production: true });
  assert.equal(res.ok, true);
  assert.equal(res.production, true);
  assert.equal(res.evidenceOnly, true);
  assert.equal(res.approved, false);
  assert.equal(res.autoApproved, false);
  assert.deepEqual(res.errors, []);
  assert.deepEqual(res.warnings, []);
  assert.equal(res.items[0].kind, 'local');
  assert.equal(res.items[0].sha256, SHA_UPPER.toLowerCase());
  assert.equal(res.items[0].verified, true);
  assert.deepEqual(input, snap);
});

test('referenceAudioHash: invalid sha format and verified without sha always error', () => {
  const res = validateReferenceAudioHashes([
    { path: 'media/bad.wav', sha256: 'not-a-sha', verified: false },
    { path: 'media/fake.wav', verified: true },
    { url: 'https://cdn.example.com/a.mp3', verified: true, sha256: '' },
    { verified: false },
  ]);
  assert.equal(res.ok, false);
  assert.equal(res.items[3].kind, 'unknown');
  assert.ok(codes(res.errors).includes('REFERENCE_AUDIO_SHA256_INVALID'));
  assert.equal(res.errors.filter((e) => e.code === 'REFERENCE_AUDIO_VERIFIED_WITHOUT_HASH').length, 2);
  assert.ok(codes(res.errors).includes('REFERENCE_AUDIO_LOCATOR_MISSING'));
});

test('referenceAudioHash: missing sha severity depends on kind and production mode', () => {
  const local = [{ relPath: 'media/local.wav' }];
  const localDev = validateReferenceAudioHashes(local, { production: false });
  assert.equal(localDev.ok, true);
  assert.deepEqual(codes(localDev.warnings), ['REFERENCE_AUDIO_SHA256_MISSING']);
  assert.equal(localDev.items[0].kind, 'local');

  const localProd = validateReferenceAudioHashes(local, { mode: 'production' });
  assert.equal(localProd.ok, false);
  assert.deepEqual(codes(localProd.errors), ['REFERENCE_AUDIO_SHA256_MISSING']);

  const route = [{ url: '/api/voice-pipeline/reference-audio/ep1/11111111-1111-1111-1111-111111111111.wav', verification: 'route_shape' }];
  const routeProd = validateReferenceAudioHashes(route, { production: true });
  assert.equal(routeProd.ok, false);
  assert.equal(routeProd.items[0].kind, 'route');
  assert.deepEqual(codes(routeProd.errors), ['REFERENCE_AUDIO_SHA256_MISSING']);

  const remote = [{ url: 'https://cdn.example.com/ref.mp3' }];
  const remoteProd = validateReferenceAudioHashes(remote, { production: true });
  assert.equal(remoteProd.ok, true);
  assert.equal(remoteProd.items[0].kind, 'remote');
  assert.deepEqual(remoteProd.errors, []);
  assert.deepEqual(codes(remoteProd.warnings), ['REFERENCE_AUDIO_SHA256_MISSING']);

  const inline = [{ url: 'data:audio/wav;base64,[128B]' }];
  const inlineProd = validateReferenceAudioHashes(inline, { production: true });
  assert.equal(inlineProd.ok, true);
  assert.equal(inlineProd.items[0].kind, 'inline');
  assert.deepEqual(codes(inlineProd.warnings), ['REFERENCE_AUDIO_SHA256_MISSING']);
});

test('referenceAudioHash: present sha with verified!==true errors in production, warns otherwise', () => {
  const input = [{ path: 'media/unverified.wav', sha256: SHA_A, verified: false }];
  const dev = validateReferenceAudioHashes(input, { production: false });
  assert.equal(dev.ok, true);
  assert.deepEqual(codes(dev.warnings), ['REFERENCE_AUDIO_HASH_UNVERIFIED']);

  const prod = validateReferenceAudioHashes(input, { production: true });
  assert.equal(prod.ok, false);
  assert.deepEqual(codes(prod.errors), ['REFERENCE_AUDIO_HASH_UNVERIFIED']);
});

test('referenceAudioHash: duplicate hash across urls warns, same hash+url quiet, conflicting hash errors', () => {
  const samePair = validateReferenceAudioHashes([
    { path: 'media/a.wav', sha256: SHA_A, verified: true },
    { path: 'media/a.wav', sha256: SHA_A.toUpperCase(), verified: true },
  ], { production: true });
  assert.equal(samePair.ok, true);
  assert.deepEqual(samePair.warnings, []);
  assert.deepEqual(samePair.errors, []);

  const dupDifferentUrl = validateReferenceAudioHashes([
    { path: 'media/a.wav', sha256: SHA_A, verified: true },
    { path: 'media/b.wav', sha256: SHA_A, verified: true },
  ], { production: true });
  assert.equal(dupDifferentUrl.ok, true);
  const dupWarn = dupDifferentUrl.warnings.find((w) => w.code === 'DUPLICATE_AUDIO_HASH');
  assert.ok(dupWarn);
  assert.deepEqual(dupWarn.indexes, [0, 1]);
  assert.deepEqual(dupWarn.urls, ['media/a.wav', 'media/b.wav']);

  const conflict = validateReferenceAudioHashes([
    { path: 'media/a.wav', sha256: SHA_A, verified: true },
    { path: 'media/a.wav', sha256: SHA_B, verified: true },
  ], { production: true });
  assert.equal(conflict.ok, false);
  const conflictErr = conflict.errors.find((e) => e.code === 'CONFLICTING_AUDIO_HASH');
  assert.ok(conflictErr);
  assert.deepEqual(conflictErr.indexes, [0, 1]);
  assert.deepEqual(conflictErr.urls, ['media/a.wav']);
});

test('referenceAudioHash: non-array input returns ok:false without throwing', () => {
  for (const bad of [null, undefined, 'str', 123, {}]) {
    const res = validateReferenceAudioHashes(bad, { production: true });
    assert.equal(res.ok, false);
    assert.ok(res.errors.length > 0);
    assert.equal(res.evidenceOnly, true);
    assert.equal(res.approved, false);
    assert.equal(res.autoApproved, false);
    assert.deepEqual(res.items, []);
  }
});
