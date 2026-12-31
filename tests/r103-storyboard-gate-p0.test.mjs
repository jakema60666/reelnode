/**
 * ReelNode R103 — storyboard gate P0 closeout (huobao/laoli comparison):
 * production path enforces Gate B, targetSeconds derived when undeclared
 * (60s floor / 90s default), segments plan 8-15s holding 2-4 sub-shots,
 * metronome (all-equal shot lengths) blocked. Real server, real HTTP.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { validateScriptToStoryboard, planSegments, deriveTargetSeconds } from '../src/core/scriptToStoryboardGate.js';
import { validateNovelToScript } from '../src/core/novelToScriptGate.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOOPBACK = ['127', '0', '0', '1'].join('.');

// The 2026-12-30 negative sample: 12 shots x 4s = 48s, dialogue overstuffed.
const NEG_DIALOGUES = [
  '知夏，下乡的名额，你替大鹏去。供销社临时工让给小凤，补助交家里。',
  '凭什么？大鹏比我大两岁，他才是哥哥。他吃不了苦，我就吃得下？',
  '知夏，少说两句，你刘叔也是为这个家好。',
  '抱紧，别松手。松手掉沟里，我可不回头捞。',
  '这一回，先把顾野护住，先把账算清。',
  '知夏你就去吧，乡下有吃有喝。锻炼人，你怎么不去？',
  '你那辆自行车一百六十八块，票在谁手里，钱从哪儿出的？',
  '下乡我可以去，名额也可以让。补助归我，账先算清。',
  '三年存根，一张不少。',
  '三年工资一千零八十块，存根都在这儿。算不清，我就不走。',
  '别动。你的裙子二十六块八，钱从哪儿来的，你心里清楚。',
  '打。打完去街道办，当面一笔一笔对。',
];
const SIZES = ['中景', '近景', '中景', '远景', '近景', '中景', '近景', '中景', '全景', '特写', '近景', '中景'];
const negShots = NEG_DIALOGUES.map((d, i) => ({
  shotId: `SH${i + 1}`, shotNumber: i + 1, sceneId: 'tangwu', sceneNumber: 1,
  shotSize: SIZES[i], camera: '平视固定', action: `动作${i + 1}`, dialogue: d, durationSec: 4,
}));
const negScenes = [{ sceneId: 'tangwu', sceneNumber: 1 }];

test('deriveTargetSeconds: explicit wins, derived from dialogue, 60 floor, 90 default', () => {
  assert.deepEqual(deriveTargetSeconds({ explicit: 75 }), { targetSeconds: 75, targetSource: 'explicit' });
  const d = deriveTargetSeconds({ dialogueChars: 240, shotCount: 12 });
  assert.equal(d.targetSource, 'derived');
  assert.ok(d.targetSeconds >= 82 && d.targetSeconds <= 90, `derived ${d.targetSeconds}`);
  assert.equal(deriveTargetSeconds({ dialogueChars: 20, shotCount: 2 }).targetSeconds, 60);
  assert.deepEqual(deriveTargetSeconds({}), { targetSeconds: 90, targetSource: 'default' });
});

test('negative sample blocked in production: capacity + floor + metronome', () => {
  const r = validateScriptToStoryboard(negScenes, negShots, { production: true });
  assert.equal(r.blocked, true);
  const cats = new Set(r.issues.filter((i) => i.severity === 'error').map((i) => i.category));
  assert.ok(cats.has('dialogue_capacity'), [...cats].join(','));
  assert.ok(cats.has('episode_floor'), [...cats].join(','));
  assert.ok(cats.has('metronome'), [...cats].join(','));
  assert.equal(r.targetSource, 'derived');
  assert.ok(r.targetSeconds >= 82 && r.targetSeconds <= 90);
});

test('planSegments: 8-15s blocks of 2-4 sub-shots, Flow 8s only dispatch split', () => {
  const shots = [3, 4, 5, 2.5, 4.5, 3.5, 6, 2].map((dur, i) => ({
    shotId: `S${i + 1}`, sceneId: 'A', durationSec: dur,
  }));
  const segs = planSegments(shots);
  for (const seg of segs) {
    assert.ok(seg.shotIds.length >= 2 && seg.shotIds.length <= 4, JSON.stringify(seg));
    assert.ok(seg.durationSec <= 15, JSON.stringify(seg));
    for (const chunk of seg.dispatchChunks) assert.ok(chunk.durationSec <= 8, JSON.stringify(chunk));
  }
  assert.equal(segs.flatMap((s) => s.shotIds).length, 8);
});

test('declared segment violations blocked', () => {
  const shots = negShots.slice(0, 4).map((s, i) => ({ ...s, durationSec: [7, 7, 7, 7][i], dialogue: '短句。' }));
  const r = validateScriptToStoryboard(negScenes, { shots, segments: [{ segmentId: 'SEG1', shotIds: ['SH1', 'SH2', 'SH3'] }] }, { production: true });
  assert.ok(r.issues.some((i) => i.category === 'segment_plan' && i.severity === 'error'));
});

test('flashback return to main scene allowed, unflagged revisit blocked', () => {
  const scenes = [
    { sceneId: 'main', sceneNumber: 1, revisitable: true },
    { sceneId: 'flash', sceneNumber: 2, flashback: true },
  ];
  const mk = (id, sceneId, n) => ({ shotId: id, shotNumber: n, sceneId, sceneNumber: sceneId === 'main' ? 1 : 2, shotSize: '中景', camera: '固定', action: 'a', dialogue: '短句。', durationSec: 3 + n * 0.1 });
  const ok = validateScriptToStoryboard(scenes, [mk('A', 'main', 1), mk('B', 'flash', 2), mk('C', 'main', 3)]);
  assert.equal(ok.issues.some((i) => i.category === 'scene_order'), false);
  const bad = validateScriptToStoryboard(
    [{ sceneId: 'main', sceneNumber: 1 }, { sceneId: 'other', sceneNumber: 2 }],
    [mk('A', 'main', 1), { ...mk('B', 'other', 2), sceneNumber: 2 }, mk('C', 'main', 3)],
  );
  assert.ok(bad.issues.some((i) => i.category === 'scene_order' && i.severity === 'error'));
});

test('novel gate production: derived target + floor', () => {
  const script = { scenes: [{ sceneId: 'S1', sceneNumber: 1, intExt: 'INT', location: '堂屋', timeOfDay: '上午', characters: ['宋知夏'], sceneGoal: '算账', conflict: { goal: 'a', obstacle: 'b', turn: 'c' }, dialogues: [{ speaker: '宋知夏', text: '凭什么？' }], hook: { type: 'cliffhanger', text: '巴掌停在半空' } }] };
  const r = validateNovelToScript(script, '宋知夏：凭什么？', { production: true });
  assert.equal(r.targetSource, 'derived');
  assert.equal(r.targetSeconds, 60);
  assert.ok(r.issues.some((i) => i.category === 'episode_floor' && i.severity === 'error'));
});

const BLOCKING = {
  sceneId: 'tangwu',
  coordinateSystem: { origin: '八仙桌中心', anchors: [{ id: 'table', name: '八仙桌', x: 0, z: 0 }] },
  camera: { id: 'cam_main', name: '主机位', x: 0, z: 6, yawDeg: 180, fovDeg: 45 },
  placements: [
    { characterId: 'song_zhixia', name: '宋知夏', x: -1.5, z: 1, facingDeg: 90, anchorId: 'table', anchorSide: 'left', along: 0.3, posture: 'stand', task: '攥盐纸包' },
    { characterId: 'liu_changgui', name: '刘长贵', x: 1.2, z: -0.5, facingDeg: -90, anchorId: 'table', anchorSide: 'right', along: 0.6, posture: 'sit', task: '端搪瓷缸' },
  ],
  axis: { aId: 'song_zhixia', bId: 'liu_changgui' },
};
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

test('production HTTP path: negative spec 422 and not persisted, expanded spec saved', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r103-'));
  const { child, base } = await startServer(dataDir);
  try {
    const negSpec = {
      version: '1.0', projectId: 'r103neg', entryKind: 'storyboard', title: '负例', aspectRatio: '9:16',
      characters: [], scenes: [{ id: 'tangwu', name: '刘家堂屋' }],
      shots: negShots.map((s, i) => ({
        shotId: s.shotId, sceneId: 'tangwu', order: i + 1, shotSize: s.shotSize,
        camera: s.camera, action: s.action, dialogue: s.dialogue, durationSec: 4,
      })),
    };
    const negRes = await fetch(`${base}/api/episode-spec`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'r103neg', spec: negSpec }),
    });
    const negBody = await negRes.json();
    assert.equal(negRes.status, 422, JSON.stringify(negBody).slice(0, 400));
    assert.equal(negBody.code, 'STORYBOARD_GATE_BLOCKED');
    const getRes = await fetch(`${base}/api/episode-spec?projectId=r103neg`);
    const getBody = await getRes.json();
    assert.equal(getBody.exists, false, 'blocked spec must not persist');

    // Expanded: dialogue-derived durations, varied lengths, ~86s total.
    const durs = [8, 7.5, 5, 6, 5.5, 7, 7, 6.5, 3, 7.5, 7, 6];
    const posSpec = {
      ...negSpec, projectId: 'r103pos', title: '展开版', scenes: [{ id: 'tangwu', name: '刘家堂屋', blocking: BLOCKING }],
      shots: negShots.map((s, i) => ({
        shotId: s.shotId, sceneId: 'tangwu', order: i + 1, shotSize: s.shotSize,
        camera: s.camera,
        action: '宋知夏站在八仙桌边抬眼直视刘长贵，手指攥紧盐纸包又慢慢松开。她目光不躲，嘴角抿住，等对方把话说完。',
        dialogue: s.dialogue, durationSec: durs[i],
        stateIn: '站立门边，右手攥盐纸包', stateOut: '站立桌边，盐纸包放下',
        gaze: '直视刘长贵眼睛', lighting: '上午窗光左侧入，暖灰色温约4500K',
        sound: { sfx: '堂屋环境底噪，搪瓷缸轻碰桌面', voice: '无' },
        dialogueStress: s.dialogue.split(/[，。？！、]/)[0].slice(-2),
        ...(durs[i] > 6 ? { actionPhases: ['起始站定抬眼', '过程开口发问', '反应对方僵住', '出口目光不躲'] } : {}),
      })),
    };
    const posRes = await fetch(`${base}/api/episode-spec`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'r103pos', spec: posSpec }),
    });
    const posBody = await posRes.json();
    assert.equal(posRes.status, 200, JSON.stringify(posBody).slice(0, 600));
    assert.equal(posBody.ok, true);
    assert.equal(posBody.storyboardGate.blocked, false);
    assert.equal(posBody.storyboardGate.targetSource, 'derived');
  } finally {
    child.kill('SIGKILL');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
