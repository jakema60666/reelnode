/**
 * ReelNode R104 — field field-layer P0: production shots must carry
 * stateIn/stateOut/gaze/lighting(segment-inheritable)/sound{sfx,voice}/
 * dialogueStress, action granularity, >6s action phases, segment exit
 * frame six items with entry auto-inherit. Prompt compile carries fields.
 * Real server, real HTTP for the persistence block.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { validateScriptToStoryboard, planSegments } from '../src/core/scriptToStoryboardGate.js';
import { buildTimedSegments, buildImagePrompt } from '../src/core/segmentPrompt.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOOPBACK = ['127', '0', '0', '1'].join('.');
const BLOCKING = {
  sceneId: 'tangwu',
  coordinateSystem: { origin: '八仙桌中心', anchors: [{ id: 'table', name: '八仙桌', x: 0, z: 0 }], entrances: [{ id: 'door', name: '堂屋门', x: -2.5, z: 2 }] },
  camera: { id: 'cam_main', name: '主机位', x: 0, z: 6, yawDeg: 180, fovDeg: 45 },
  placements: [
    { characterId: 'song_zhixia', name: '宋知夏', x: -1.5, z: 1, facingDeg: 90, anchorId: 'table', anchorSide: 'left', along: 0.3, posture: 'stand', task: '攥盐纸包' },
    { characterId: 'liu_changgui', name: '刘长贵', x: 1.2, z: -0.5, facingDeg: -90, anchorId: 'table', anchorSide: 'right', along: 0.6, posture: 'sit', task: '端搪瓷缸' },
  ],
  axis: { aId: 'song_zhixia', bId: 'liu_changgui' },
};
const scenes = [{ sceneId: 'tangwu', sceneNumber: 1, blocking: BLOCKING }];

const fullShot = (i, over = {}) => ({
  shotId: `SH${i}`, shotNumber: i, sceneId: 'tangwu', sceneNumber: 1,
  shotSize: '中景', camera: '平视固定',
  action: '宋知夏站在八仙桌边抬眼直视刘长贵，手指攥紧盐纸包又慢慢松开。她目光不躲，嘴角抿住，等对方把话说完。',
  dialogue: '下乡我可以去，补助归我。', durationSec: 4 + (i % 3),
  characters: ['宋知夏', '刘长贵'],
  stateIn: '站立门边，右手攥盐纸包', stateOut: '站立桌边，盐纸包已放下',
  gaze: '直视刘长贵眼睛', lighting: '上午窗光左侧入，暖灰约4500K',
  sound: { sfx: '搪瓷缸轻碰桌面', voice: '无' }, dialogueStress: '补助',
  ...over,
});
const exitFrame = {
  characters: '宋知夏桌边站立，刘长贵坐八仙桌后', handPosition: '宋知夏右手按桌沿',
  props: '盐纸包在桌面，搪瓷缸在刘长贵手边', lighting: '上午窗光左侧入',
  axis: '宋知夏左、刘长贵右，不越轴', unfinishedAction: '无',
};

test('old thin sample blocked in production: field_layer errors', () => {
  const thin = Array.from({ length: 12 }, (_, i) => ({
    shotId: `SH${i + 1}`, shotNumber: i + 1, sceneId: 'tangwu', sceneNumber: 1,
    shotSize: '中景', camera: '平视固定', action: `动作${i + 1}`,
    dialogue: '短句。', durationSec: 3 + (i % 4),
  }));
  const r = validateScriptToStoryboard(scenes, thin, { production: true, targetSeconds: 48 });
  assert.equal(r.blocked, true);
  const fl = r.issues.filter((x) => x.category === 'field_layer' && x.severity === 'error');
  assert.ok(fl.length >= 12 * 5, `field_layer errors ${fl.length}`);
  // non-production stays advisory-free (no new warnings breaking canvas flow)
  const r2 = validateScriptToStoryboard(scenes, thin, {});
  assert.equal(r2.issues.some((x) => x.category === 'field_layer'), false);
});

test('full field layer passes; segment lighting inherited', () => {
  const shots = Array.from({ length: 12 }, (_, i) => {
    const sh = fullShot(i + 1);
    delete sh.lighting; // inherited from segment
    return sh;
  });
  const segments = [0, 1, 2, 3].map((k) => ({
    segmentId: `SEG${k + 1}`, shotIds: shots.slice(k * 3, k * 3 + 3).map((s) => s.shotId),
    lighting: '上午窗光左侧入，暖灰约4500K', exitFrame,
  }));
  const total = shots.reduce((a, s) => a + s.durationSec, 0);
  const r = validateScriptToStoryboard(scenes, { shots, segments }, { production: true, targetSeconds: total });
  assert.equal(r.issues.filter((x) => x.severity === 'error').length, 0,
    JSON.stringify(r.issues.filter((x) => x.severity === 'error')));
});

test('stress must come from dialogue; >6s needs phases; exit frame enforced', () => {
  const shots = Array.from({ length: 12 }, (_, i) => fullShot(i + 1));
  shots[0] = fullShot(1, { dialogueStress: '不存在' });
  shots[1] = fullShot(2, { durationSec: 6.5, dialogue: '你那辆自行车一百六十八块，票在谁手里，钱从哪儿出的？', dialogueStress: '一百六十八' });
  const total = shots.reduce((a, s) => a + s.durationSec, 0);
  const r = validateScriptToStoryboard(scenes,
    { shots, segments: [{ segmentId: 'SEG1', shotIds: ['SH1', 'SH2', 'SH3'] }] },
    { production: true, targetSeconds: total });
  const msgs = r.issues.filter((x) => x.severity === 'error').map((x) => x.message).join(' | ');
  assert.match(msgs, /重音「不存在」不在本句台词内/);
  assert.match(msgs, />6s 未拆动作相位/);
  assert.match(msgs, /出口帧六项缺失/);
  // entry frame conflicting with previous exit frame blocked
  const shots2 = Array.from({ length: 12 }, (_, i) => fullShot(i + 1));
  const segs = [0, 1].map((k) => ({
    segmentId: `SEG${k + 1}`, shotIds: shots2.slice(k * 3, k * 3 + 3).map((s) => s.shotId),
    exitFrame, ...(k === 1 ? { entryFrame: { ...exitFrame, axis: '反打越轴' } } : {}),
  }));
  const r2 = validateScriptToStoryboard(scenes, { shots: shots2, segments: segs },
    { production: true, targetSeconds: shots2.reduce((a, s) => a + s.durationSec, 0) });
  assert.ok(r2.issues.some((x) => x.category === 'exit_frame' && /入口帧与上段出口帧不一致/.test(x.message)));
});

test('planSegments derives exit frame and auto-inherits entry frame', () => {
  const shots = Array.from({ length: 6 }, (_, i) => fullShot(i + 1));
  const segs = planSegments(shots);
  assert.ok(segs.length >= 2);
  for (const seg of segs) {
    for (const f of ['characters', 'handPosition', 'props', 'lighting', 'axis', 'unfinishedAction']) {
      assert.ok(seg.exitFrame[f], `${seg.segmentId} exitFrame.${f}`);
    }
  }
  assert.deepEqual(segs[1].entryFrame, segs[0].exitFrame);
});

test('prompt compile carries field layer (image + video)', () => {
  const sh = { ...fullShot(1), scene: '刘家堂屋', actionPhases: ['起始站定', '过程开口', '出口目光不躲'] };
  const img = buildImagePrompt(sh, {});
  assert.match(img, /进镜状态：站立门边/);
  assert.match(img, /视线落点：直视刘长贵眼睛/);
  assert.match(img, /光影影调：上午窗光左侧入/);
  const built = buildTimedSegments({ scene: '刘家堂屋', shots: [sh] }, { engine: 'flow' });
  const text = built.segments.map((s) => s.text).join('\n');
  assert.match(text, /状态：站立门边，右手攥盐纸包→站立桌边/);
  assert.match(text, /重音「补助」/);
  assert.match(text, /音效：搪瓷缸轻碰桌面/);
  assert.match(text, /相位：起始站定→过程开口→出口目光不躲/);
});

function startServer(dataDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(REPO_ROOT, 'server/index.mjs')], {
      cwd: REPO_ROOT,
      env: { ...process.env, HOST: LOOPBACK, PORT: '0', DATA_DIR: dataDir, REELNODE_ACCESS_TOKEN: '', REELNODE_CORS_ORIGIN: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`server start timeout: ${out}`)); }, 20000);
    child.stdout.on('data', (d) => {
      out += d;
      const m = out.match(new RegExp(`http://${LOOPBACK.replace(/\./g, '\\.')}:(\\d+)`));
      if (m) { clearTimeout(timer); resolve({ child, base: `http://${LOOPBACK}:${m[1]}` }); }
    });
    child.stderr.on('data', (d) => { out += d; });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`server exited ${code}: ${out}`)); });
  });
}

test('HTTP production path: thin spec 422 not persisted, field-layer spec saved with fields intact', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r104-'));
  const { child, base } = await startServer(dataDir);
  try {
    const mkSpec = (projectId, withFields) => ({
      version: '1.0', projectId, entryKind: 'storyboard', title: '字段层', aspectRatio: '9:16',
      characters: [], scenes: [{ id: 'tangwu', name: '刘家堂屋', blocking: BLOCKING }],
      shots: Array.from({ length: 12 }, (_, i) => {
        const sh = fullShot(i + 1);
        const baseShot = {
          shotId: sh.shotId, sceneId: 'tangwu', order: i + 1, shotSize: sh.shotSize,
          camera: sh.camera, action: withFields ? sh.action : `动作${i + 1}`,
          dialogue: sh.dialogue, durationSec: sh.durationSec, characters: sh.characters,
        };
        return withFields ? { ...baseShot, stateIn: sh.stateIn, stateOut: sh.stateOut, gaze: sh.gaze,
          lighting: sh.lighting, sound: sh.sound, dialogueStress: sh.dialogueStress } : baseShot;
      }),
      ...(withFields ? { segments: [0, 1, 2, 3].map((k) => ({
        segmentId: `SEG${k + 1}`, shotIds: [1, 2, 3].map((n) => `SH${k * 3 + n}`),
        lighting: '上午窗光左侧入，暖灰约4500K', exitFrame,
      })) } : {}),
    });
    const thinRes = await fetch(`${base}/api/episode-spec`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'r104thin', spec: mkSpec('r104thin', false) }),
    });
    const thinBody = await thinRes.json();
    assert.equal(thinRes.status, 422, JSON.stringify(thinBody).slice(0, 400));
    assert.ok(thinBody.errors.some((e) => /字段层|stateIn|gaze|lighting|sound|dialogueStress/.test(e)),
      JSON.stringify(thinBody.errors).slice(0, 400));
    const getThin = await (await fetch(`${base}/api/episode-spec?projectId=r104thin`)).json();
    assert.equal(getThin.exists, false, 'blocked thin spec must not persist');

    const okRes = await fetch(`${base}/api/episode-spec`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'r104ok', spec: mkSpec('r104ok', true) }),
    });
    const okBody = await okRes.json();
    assert.equal(okRes.status, 200, JSON.stringify(okBody).slice(0, 600));
    assert.equal(okBody.storyboardGate.blocked, false);
    const saved = okBody.spec.shots[0];
    assert.equal(saved.stateIn, '站立门边，右手攥盐纸包');
    assert.equal(saved.gaze, '直视刘长贵眼睛');
    assert.deepEqual(saved.sound, { sfx: '搪瓷缸轻碰桌面', voice: '无' });
    assert.equal(okBody.spec.segments[0].exitFrame.axis, exitFrame.axis);
  } finally {
    child.kill('SIGKILL');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
