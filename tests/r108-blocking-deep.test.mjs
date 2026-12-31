/**
 * ReelNode R108 — deep blocking: coordinate registry + five-element
 * placements (field) + geometric axis crossing / neutral / mirror /
 * projection spacing (blocking geometry) + anchor/along/cast gates (anchor staging) +
 * top-down map reference + handover cards + 3D stage roundtrip.
 * Real server, real HTTP for persistence + dispatch.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  normalizeBlockingTable, compileBlockingDeclaration, buildTopDownBlockingSvg,
  blockingMapReference, axisGeometry, mirrorAcrossAxis, findAxisCrossings,
  validateBlocking, deriveHandoverCard, stageSceneToBlockingTable,
  blockingTableToStageScene, facingLabel,
} from '../src/core/blockingStage.js';
import { validateScriptToStoryboard } from '../src/core/scriptToStoryboardGate.js';
import { buildDirectorStageWriteback, createDefaultStageScene } from '../src/core/directorStage3d.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOOPBACK = ['127', '0', '0', '1'].join('.');

const table = (over = {}) => normalizeBlockingTable({
  sceneId: 'tangwu', segmentId: 'SEG1',
  coordinateSystem: {
    origin: '八仙桌中心',
    anchors: [{ id: 'table', name: '八仙桌', x: 0, z: 0 }, { id: 'door', name: '堂屋门', x: -2.5, z: 2 }],
    entrances: [{ id: 'door_in', name: '堂屋门', x: -2.5, z: 2 }],
    fixedProps: ['八仙桌', '条凳'],
  },
  camera: { id: 'cam_main', name: '主机位', x: 0, z: 6, yawDeg: 180, fovDeg: 45 },
  placements: [
    { characterId: 'song_zhixia', name: '宋知夏', x: -1.5, z: 1, facingDeg: 90, anchorId: 'table', anchorSide: 'left', along: 0.3, posture: 'stand', task: '攥盐纸包' },
    { characterId: 'liu_changgui', name: '刘长贵', x: 1.2, z: -0.5, facingDeg: -90, anchorId: 'table', anchorSide: 'right', along: 0.6, posture: 'sit', task: '端搪瓷缸' },
  ],
  axis: { aId: 'song_zhixia', bId: 'liu_changgui' },
  ...over,
});

test('geometry: axis side, neutral <0.3m, mirror keeps axis', () => {
  const t = table();
  const [a, b] = t.placements;
  const geo = axisGeometry(t.camera, a, b);
  assert.equal(geo.side, 'left');
  assert.ok(geo.dist > 0.3);
  // camera on the A-B line extension midpoint offset 0.1m -> neutral
  const mid = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
  const neutralCam = { x: mid.x + 0.05, z: mid.z + 0.05, yawDeg: 180 };
  assert.equal(axisGeometry(neutralCam, a, b).side, 'neutral');
  const mirrored = mirrorAcrossAxis(t.camera, a, b);
  assert.equal(axisGeometry({ ...t.camera, ...mirrored }, a, b).side, 'right');
  assert.equal(facingLabel(90), '朝东');
  assert.equal(facingLabel(-90), '朝西');
  assert.equal(facingLabel(0), '朝南');
  assert.equal(facingLabel(180), '朝北');
});

test('crossings: flip without path flagged, neutral/group/changePath exempt', () => {
  const seg1 = table({ segmentId: 'SEG1' });
  const flipped = table({ segmentId: 'SEG2', camera: { x: 0, z: -6, yawDeg: 0, fovDeg: 45 } });
  const crossings = findAxisCrossings([seg1, flipped]);
  assert.equal(crossings.length, 1);
  assert.equal(crossings[0].hasChangePath, false);
  assert.ok(crossings[0].mirrorCamera);
  const withPath = table({
    segmentId: 'SEG2', camera: { x: 0, z: -6, yawDeg: 0 },
    axis: { aId: 'song_zhixia', bId: 'liu_changgui', changePath: '机位绕桌北侧 dolly 过轴，人物不动' },
  });
  assert.equal(findAxisCrossings([seg1, withPath])[0].hasChangePath, true);
  // group scene >=3 does not count
  const group = table({
    segmentId: 'SEG2', camera: { x: 0, z: -6, yawDeg: 0 },
    placements: [...table().placements,
      { characterId: 'song_guilan', name: '宋桂兰', x: -2, z: -1, facingDeg: 90, anchorId: 'door', anchorSide: 'beside', along: 0.5, posture: 'stand', task: '捏围裙角' }],
  });
  assert.equal(findAxisCrossings([seg1, group]).length, 0);
});

test('declaration + top-down map + handover card derive from same numbers', () => {
  const t = table();
  const decl = compileBlockingDeclaration(t);
  assert.match(decl, /【站位声明·段首唯一真相源】/);
  assert.match(decl, /宋知夏：画面左.*依托八仙桌左侧·朝东90°·站立·攥盐纸包（坐标-1\.5,1）/);
  assert.match(decl, /轴线：宋知夏左、刘长贵右.*禁越轴/);
  const svg = buildTopDownBlockingSvg(t);
  assert.match(svg, /站位俯视图/);
  assert.match(svg, /宋知夏/);
  assert.match(svg, /180°轴线/);
  assert.match(svg, /主机位/);
  const ref = blockingMapReference(t);
  assert.equal(ref.type, 'blocking_map');
  assert.match(ref.dataUri, /^data:image\/svg\+xml;base64,/);
  const card = deriveHandoverCard(t);
  assert.equal(card.axisSide, 'left');
  assert.equal(card.placements.length, 2);
  assert.equal(card.declaration, decl);
});

test('validateBlocking gates: cast, along, overlap, drift, handover, crossing', () => {
  const shots = [{ shotId: 'SH1', characters: ['宋知夏', '刘长贵'] }];
  const ok = validateBlocking({
    scenes: [{ sceneId: 'tangwu' }], shots,
    segments: [{ segmentId: 'SEG1', sceneId: 'tangwu', shotIds: ['SH1'], blocking: table() }],
    production: true,
  });
  assert.equal(ok.ok, true, JSON.stringify(ok.issues));

  // missing table in production
  const missing = validateBlocking({
    scenes: [{ sceneId: 'tangwu' }], shots,
    segments: [{ segmentId: 'SEG1', sceneId: 'tangwu', shotIds: ['SH1'] }],
    production: true,
  });
  assert.ok(missing.issues.some((i) => i.category === 'blocking_missing' && i.severity === 'error'));

  // cast mismatch + along overlap + character overlap
  const bad = table({
    placements: [
      { characterId: 'song_zhixia', name: '宋知夏', x: -1.5, z: 1, facingDeg: 90, anchorId: 'table', anchorSide: 'left', along: 0.30, posture: 'stand', task: '攥盐包' },
      { characterId: 'liu_changgui', name: '刘长贵', x: -1.4, z: 1.05, facingDeg: -90, anchorId: 'table', anchorSide: 'left', along: 0.35, posture: 'sit', task: '端缸' },
      { characterId: 'extra_guest', name: '没名宾客', x: 2.5, z: 2, facingDeg: 180, anchorId: 'door', anchorSide: 'beside', along: 0.5, posture: 'stand', task: '无' },
    ],
  });
  const badCheck = validateBlocking({
    scenes: [{ sceneId: 'tangwu' }], shots,
    segments: [{ segmentId: 'SEG1', sceneId: 'tangwu', shotIds: ['SH1'], blocking: bad }],
    production: true,
  });
  const cats = badCheck.issues.map((i) => i.category);
  assert.ok(cats.includes('blocking_cast'), cats.join(','));
  assert.ok(cats.includes('blocking_along'), cats.join(','));
  assert.ok(cats.includes('blocking_overlap'), cats.join(','));

  // cross-segment teleport drift + axis crossing without path
  const seg2 = table({
    segmentId: 'SEG2', camera: { x: 0, z: -6, yawDeg: 0 },
    placements: [
      { characterId: 'song_zhixia', name: '宋知夏', x: -3, z: 2.5, facingDeg: 90, anchorId: 'door', anchorSide: 'beside', along: 0.8, posture: 'stand', task: '攥盐包' },
      { characterId: 'liu_changgui', name: '刘长贵', x: 1.2, z: -0.5, facingDeg: -90, anchorId: 'table', anchorSide: 'right', along: 0.6, posture: 'sit', task: '端缸' },
    ],
  });
  const drift = validateBlocking({
    scenes: [{ sceneId: 'tangwu' }],
    shots: [...shots, { shotId: 'SH2', characters: ['宋知夏', '刘长贵'] }],
    segments: [
      { segmentId: 'SEG1', sceneId: 'tangwu', shotIds: ['SH1'], blocking: table() },
      { segmentId: 'SEG2', sceneId: 'tangwu', shotIds: ['SH2'], blocking: seg2,
        entryBlocking: { placements: [{ characterId: 'song_zhixia', name: '宋知夏', x: 9, z: 9 }] } },
    ],
    production: true,
  });
  const dcats = drift.issues.map((i) => i.category);
  assert.ok(dcats.includes('blocking_drift'), dcats.join(','));
  assert.ok(dcats.includes('blocking_axis_crossing'), dcats.join(','));
  assert.ok(dcats.includes('blocking_handover'), dcats.join(','));
  assert.equal(drift.handoverCards.length, 2);
});

test('3D stage roundtrip: scene -> table -> scene, writeback carries blocking', () => {
  const scene = createDefaultStageScene('r108');
  const t = stageSceneToBlockingTable(scene, { segmentId: 'SEG1', sceneId: 'tangwu' });
  assert.equal(t.placements.length, 2);
  assert.ok(t.coordinateSystem.anchors.length >= 1);
  assert.equal(t.camera.id, 'cam_main');
  const back = blockingTableToStageScene(t, scene);
  assert.equal(back.entities.filter((e) => e.type === 'character').length, 2);
  assert.equal(back.entities.find((e) => e.type === 'character').x, t.placements[0].x);
  const wb = buildDirectorStageWriteback(scene, {});
  assert.ok(wb.blocking && wb.blocking.placements.length === 2);
  assert.match(wb.blockingDeclaration, /站位声明/);
  assert.equal(wb.blockingMap.type, 'blocking_map');
  assert.ok(wb.handoverCard);
  assert.match(wb.promptAnchorText, /站位声明/);
});

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, LOOPBACK, () => { const a = srv.address(); srv.close(() => resolve(a.port)); });
    srv.on('error', reject);
  });
}

test('HTTP: episode-spec blocking gate + dispatch declaration/map reference', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r108-'));
  const port = await getFreePort();
  const proc = spawn(process.execPath, [path.join(REPO_ROOT, 'server/index.mjs')], {
    cwd: REPO_ROOT,
    env: { ...process.env, HOST: LOOPBACK, PORT: String(port), DATA_DIR: dataDir, REELNODE_ACCESS_TOKEN: '', REELNODE_CORS_ORIGIN: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://${LOOPBACK}:${port}`;
  const post = async (url, body) => {
    const res = await fetch(`${base}${url}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  };
  try {
    for (let i = 0; i < 80; i += 1) {
      try { const r = await fetch(`${base}/api/bridge/jobs?projectId=probe`); if (r.ok) break; } catch (_) {}
      await new Promise((r) => setTimeout(r, 120));
    }
    const shot = (i) => ({
      shotId: `SH${i}`, sceneId: 'tangwu', order: i, shotSize: '中景', camera: '平视固定',
      action: '宋知夏站在八仙桌边抬眼直视刘长贵，手指攥紧盐纸包又慢慢松开。她目光不躲，嘴角抿住，等对方把话说完。',
      dialogue: '下乡我可以去，补助归我。', durationSec: 4 + (i % 3),
      characters: ['宋知夏', '刘长贵'],
      stateIn: '站立门边，右手攥盐纸包', stateOut: '站立桌边，盐纸包已放下',
      gaze: '直视刘长贵眼睛', lighting: '上午窗光左侧入，暖灰约4500K',
      sound: { sfx: '搪瓷缸轻碰桌面', voice: '无' }, dialogueStress: '补助',
    });
    const exitFrame = {
      characters: '宋知夏左、刘长贵右', handPosition: '右手按桌沿', props: '盐纸包桌面',
      lighting: '上午窗光左侧入', axis: '宋知夏左、刘长贵右，不越轴', unfinishedAction: '无',
    };
    const characters = [
      { id: 'song_zhixia', name: '宋知夏', voiceDescription: 'A calm young female voice with clear diction. She speaks steadily and turns sharp when settling accounts.', voiceDescriptionLabel: 'calm young female, clear diction', waveformAnchor: 'wave-song-v1', voiceId: 'tts_song' },
      { id: 'liu_changgui', name: '刘长贵', voiceDescription: 'A gruff middle-aged male voice with a commanding tone. He blusters in short orders and falters at the ledger.', voiceDescriptionLabel: 'gruff commanding middle-aged male', waveformAnchor: 'wave-liu-v1', voiceId: 'tts_liu' },
    ];
    const mkSpec = (projectId, withBlocking) => ({
      version: '1.0', projectId, entryKind: 'storyboard', title: '站位', aspectRatio: '9:16',
      characters,
      scenes: [{ id: 'tangwu', name: '刘家堂屋', ...(withBlocking ? { blocking: table() } : {}) }],
      shots: Array.from({ length: 12 }, (_, i) => shot(i + 1)),
      segments: [0, 1, 2, 3].map((k) => ({
        segmentId: `SEG${k + 1}`, shotIds: [1, 2, 3].map((n) => `SH${k * 3 + n}`), exitFrame,
      })),
    });
    const neg = await post('/api/episode-spec', { projectId: 'r108neg', spec: mkSpec('r108neg', false) });
    assert.equal(neg.status, 422, JSON.stringify(neg.json).slice(0, 500));
    assert.ok(neg.json.errors.some((e) => /站位表/.test(e)), JSON.stringify(neg.json.errors));
    const negGet = await (await fetch(`${base}/api/episode-spec?projectId=r108neg`)).json();
    assert.equal(negGet.exists, false);

    const pos = await post('/api/episode-spec', { projectId: 'r108ok', spec: mkSpec('r108ok', true) });
    assert.equal(pos.status, 200, JSON.stringify(pos.json).slice(0, 700));
    assert.equal(pos.json.storyboardGate.blocked, false);
    assert.equal(pos.json.storyboardGate.blockingCheck.handoverCards.length, 4);
    assert.match(pos.json.storyboardGate.blockingCheck.declarations.SEG1, /站位声明/);
    assert.equal(pos.json.spec.scenes[0].blocking.placements.length, 2);

    // dispatch: declaration injected + blocking_map reference slot
    const disp = await post('/api/bridge/dispatch', {
      projectId: 'r108ok', targetId: 'seg1_video', kind: 'video',
      prompt: '宋知夏站在桌边开口，刘长贵坐着不动。',
      blocking: table(),
    });
    assert.equal(disp.json.ok, true, JSON.stringify(disp.json).slice(0, 700));
    assert.match(disp.json.finalPrompt, /【站位声明·段首唯一真相源】/);
    assert.match(disp.json.finalPrompt, /站位俯视图见\[图1\]/);
    const mapEntry = (disp.json.referenceOrder || []).find((e) => e.type === 'blocking_map');
    assert.ok(mapEntry && mapEntry.bound, JSON.stringify(disp.json.referenceOrder));
    assert.equal(disp.json.blocking.mapSlot, 1);
    assert.ok(disp.json.blocking.handoverCard);

    // dispatch invalid blocking (overlap) blocks 422
    const badTable = table({
      placements: [
        { characterId: 'song_zhixia', name: '宋知夏', x: 0, z: 0, facingDeg: 90, anchorId: 'table', anchorSide: 'left', along: 0.3, posture: 'stand', task: '攥盐包' },
        { characterId: 'liu_changgui', name: '刘长贵', x: 0.1, z: 0.05, facingDeg: -90, anchorId: 'table', anchorSide: 'right', along: 0.6, posture: 'sit', task: '端缸' },
      ],
    });
    const badDisp = await post('/api/bridge/dispatch', {
      projectId: 'r108ok', targetId: 'seg1_bad', kind: 'video',
      prompt: '两人同框。', blocking: badTable,
    });
    assert.equal(badDisp.status, 422, JSON.stringify(badDisp.json).slice(0, 500));
    assert.equal(badDisp.json.code, 'BLOCKING_GATE_BLOCKED');

    // director stage writeback over HTTP carries blocking
    const wb = await post('/api/director-stage/writeback', { projectId: 'r108ok' });
    assert.equal(wb.json.ok, true, JSON.stringify(wb.json).slice(0, 500));
    assert.ok(wb.json.writeback.blocking.placements.length >= 2);
    assert.match(wb.json.writeback.blockingDeclaration, /站位声明/);
  } finally {
    proc.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('cross-scene segment: blockingTables one table per scene', () => {
  const chai = normalizeBlockingTable({
    sceneId: 'chai_fang', segmentId: 'SEG6',
    coordinateSystem: { origin: '床板中心', anchors: [{ id: 'bed', name: '床板', x: 0, z: -0.8 }] },
    camera: { id: 'cam_chai', name: '柴房机位', x: 0, z: 3.5, yawDeg: 180, fovDeg: 45 },
    placements: [
      { characterId: 'song_zhixia', name: '宋知夏', x: -0.6, z: 0.6, facingDeg: 180, anchorId: 'bed', anchorSide: 'front', along: 0.4, posture: 'crouch', task: '摸铁皮盒' },
    ],
    axis: {},
  });
  const check = validateBlocking({
    scenes: [{ sceneId: 'tangwu' }, { sceneId: 'chai_fang' }],
    shots: [
      { shotId: 'SH16', scene: 'chai_fang', characters: ['宋知夏'] },
      { shotId: 'SH18', scene: 'tangwu', characters: ['宋知夏', '刘长贵'] },
    ],
    segments: [{ segmentId: 'SEG6', shotIds: ['SH16', 'SH18'], blockingTables: [chai, table({ segmentId: 'SEG6' })] }],
    production: true,
  });
  assert.equal(check.ok, true, JSON.stringify(check.issues));
  assert.equal(check.tables.length, 2);
  assert.match(check.declarations['SEG6:chai_fang'], /床板/);
  assert.match(check.declarations.SEG6, /八仙桌/);
  // one table for two scenes is blocked
  const short = validateBlocking({
    scenes: [{ sceneId: 'tangwu' }, { sceneId: 'chai_fang' }],
    shots: [
      { shotId: 'SH16', scene: 'chai_fang', characters: ['宋知夏'] },
      { shotId: 'SH18', scene: 'tangwu', characters: ['宋知夏', '刘长贵'] },
    ],
    segments: [{ segmentId: 'SEG6', shotIds: ['SH16', 'SH18'], blockingTables: [table({ segmentId: 'SEG6' })] }],
    production: true,
  });
  assert.ok(short.issues.some((i) => i.category === 'blocking_missing'));
});
