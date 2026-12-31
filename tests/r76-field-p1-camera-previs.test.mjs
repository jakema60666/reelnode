import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PHYSICS_AXIOMS,
  ACTION_PHASES,
  EXIT_FRAME_FIELDS,
  classifyCameraAngle,
  emotionAnchor,
  validateCameraPhysics,
  buildPrevisualBoard,
  buildShotTextCard,
  validatePrevisualBoard,
  classifySpace,
  colorBucketForGenre,
  validateSpaceColor,
  routeScene,
  validateLongDialogueRelation,
  validateCrowdBehavior,
  validateFieldP1,
  formatFieldP1Report,
} from '../src/core/fieldP1CameraPrevis.js';

const seg = (over = {}) => ({
  id: 'S1', sceneId: '大殿', shotScale: '中景', cameraAngle: '侧45°',
  characters: [{ name: '贺平生' }, { name: '张老大' }],
  ...over,
});
const cats = (r) => r.issues.map((i) => `${i.category}:${i.severity}`);

// ---------------------------------------------------------- 机位物理
test('physics axioms: four declared, false flag is error, true/absent passes', () => {
  assert.equal(PHYSICS_AXIOMS.length, 4);
  const bad = validateCameraPhysics([seg({ physics: { cameraReachable: false, 实体守恒: false } })]);
  assert.equal(bad.errorCount, 2);
  assert.ok(cats(bad).every((c) => c === 'physics_axiom:error'));
  assert.match(formatFieldP1Report(bad), /机位可达/);
  const ok = validateCameraPhysics([seg({ physics: { cameraReachable: true } }), seg({ id: 'S2' })]);
  assert.equal(ok.errorCount, 0);
});

test('classifyCameraAngle: text, pitch, roll, azimuth', () => {
  assert.equal(classifyCameraAngle({ cameraAngle: '荷兰角' }), 'dutch');
  assert.equal(classifyCameraAngle({ pitchDeg: 35 }), 'extremeLow');
  assert.equal(classifyCameraAngle({ pitchDeg: -40 }), 'extremeHigh');
  assert.equal(classifyCameraAngle({ pitchDeg: 0 }), 'eyeLevel');
  assert.equal(classifyCameraAngle({ pitchDeg: 0, azimuthDeg: 45 }), 'side45');
  assert.equal(classifyCameraAngle({ rollDeg: 12 }), 'dutch');
  assert.equal(classifyCameraAngle({}), 'unknown');
});

test('camera budget: eye-level >30% error, dutch >1 error, extreme >3 error', () => {
  const eye = Array.from({ length: 10 }, (_, i) => seg({
    id: `E${i}`, cameraAngle: i < 5 ? '平视' : '侧45°',
  }));
  const r1 = validateCameraPhysics(eye);
  assert.ok(r1.issues.some((i) => i.category === 'camera_budget' && i.severity === 'error' && /平视占比 50%/.test(i.message)));

  const dutch = [seg({ id: 'D1', cameraAngle: '荷兰角' }), seg({ id: 'D2', cameraAngle: '荷兰角' })];
  assert.ok(validateCameraPhysics(dutch).issues.some((i) => /荷兰角 2 镜/.test(i.message)));

  const low = Array.from({ length: 4 }, (_, i) => seg({ id: `L${i}`, cameraAngle: '大仰' }));
  assert.ok(validateCameraPhysics(low).issues.some((i) => /大仰 4 镜/.test(i.message)));
  const high = Array.from({ length: 4 }, (_, i) => seg({ id: `H${i}`, cameraAngle: '大俯' }));
  assert.ok(validateCameraPhysics(high).issues.some((i) => /大俯 4 镜/.test(i.message)));
});

test('camera budget: side45 share too low warns; healthy mix passes', () => {
  const noSide = Array.from({ length: 10 }, (_, i) => seg({
    id: `N${i}`, cameraAngle: i < 3 ? '平视' : '仰拍',
  }));
  const r = validateCameraPhysics(noSide);
  assert.ok(r.issues.some((i) => i.severity === 'warning' && /侧45°占比/.test(i.message)));
  const healthy = Array.from({ length: 10 }, (_, i) => seg({
    id: `G${i}`, cameraAngle: i < 2 ? '平视' : i === 2 ? '荷兰角' : '侧45°',
  }));
  const ok = validateCameraPhysics(healthy);
  assert.equal(ok.ok, true, formatFieldP1Report(ok));
});

test('style taboo: 3D close-up eye-level front is error; side45 close-up ok', () => {
  const bad = validateCameraPhysics(
    [seg({ shotScale: '特写', cameraAngle: '平视', facing: '正面' })],
    { styleBase: '3d' },
  );
  assert.ok(cats(bad).includes('style_taboo:error'));
  const ok = validateCameraPhysics(
    [seg({ shotScale: '特写', cameraAngle: '侧45°' })],
    { styleBase: '3D' },
  );
  assert.equal(ok.errorCount, 0);
});

test('style taboo: 2D same-scene angle variety >2 error; live aggressive quota warns', () => {
  const twoD = ['侧45°', '平视', '仰拍'].map((a, i) => seg({ id: `T${i}`, cameraAngle: a }));
  const r = validateCameraPhysics(twoD, { styleBase: '2d' });
  assert.ok(r.issues.some((i) => i.category === 'style_taboo' && i.severity === 'error' && /2D/.test(i.message)));
  const live = Array.from({ length: 6 }, (_, i) => seg({
    id: `V${i}`, cameraAngle: i < 3 ? '大仰' : '侧45°',
  }));
  const rl = validateCameraPhysics(live, { styleBase: '真人' });
  assert.ok(rl.issues.some((i) => i.severity === 'warning' && /配额 1\/3/.test(i.message)));
});

test('emotion anchor: known emotion locks 80% combo, unknown falls back to side45', () => {
  const a = emotionAnchor('害羞犹豫');
  assert.equal(a.isDefault, false);
  assert.equal(a.lockRatio, 0.8);
  assert.match(a.coreCombo, /过肩/);
  assert.ok(a.shotScale && a.cameraAngle && a.movement);
  const fuzzy = emotionAnchor('他很愤怒');
  assert.equal(fuzzy.emotion, '愤怒对峙');
  const d = emotionAnchor('说不清');
  assert.equal(d.isDefault, true);
  assert.equal(d.cameraAngle, '侧45°');
});

// ---------------------------------------------------------- P4.5 预演板
const actionSeg = (over = {}) => seg({
  id: 'A1', description: '打斗',
  shots: [
    { id: 'A1-1', shotScale: '全景', cameraAngle: '侧45°', isAction: true,
      phases: { 起势: '拔剑', 过程: '前冲', 接触: '剑锋相交', 顶点: '火花迸溅', 结果: '对方退步', 反应: '瞪眼', 出口: '收剑侧立' } },
    { id: 'A1-2', shotScale: '近景', cameraAngle: '侧45°' },
  ],
  characters: [{ name: '贺平生' }, { name: '张老大' }],
  props: [{ name: '长剑', state: '出鞘' }],
  lighting: { landmark: '东窗' }, axis: '南北轴', handPosition: '右手持剑',
  unfinishedAction: '无',
  blocking: {
    axis: '南北轴',
    camera: { x: 0, y: -4 },
    characters: [
      { name: '贺平生', x: -1, y: 0, facing: '东' },
      { name: '张老大', x: 1, y: 0, facing: '西' },
    ],
  },
  ...over,
});

test('previsual board: cells = shots, seven phases per cell, exit frame six fields', () => {
  assert.equal(ACTION_PHASES.length, 7);
  assert.equal(EXIT_FRAME_FIELDS.length, 6);
  const board = buildPrevisualBoard([actionSeg(), seg({ id: 'A2' })]);
  assert.equal(board.boardCount, 2);
  const [b1, b2] = board.boards;
  assert.equal(b1.kind, 'CLEAN_GRID');
  assert.equal(b1.cellCount, 2);
  assert.equal(b1.cells[0].phases.length, 7);
  assert.ok(b1.cells[0].phases.every((p) => p.present));
  assert.deepEqual(Object.keys(b1.exitFrame), [...EXIT_FRAME_FIELDS]);
  assert.equal(b1.exitFrame.人物, '贺平生、张老大');
  // 出口帧 = 下段入口帧
  assert.deepEqual(b2.entryFrame, b1.exitFrame);
  assert.match(b1.shotText, /SHOT_TEXT 俯视走位卡/);
  const r = validatePrevisualBoard(board, [actionSeg(), seg({ id: 'A2' })]);
  assert.equal(r.ok, true, formatFieldP1Report(r));
});

test('previsual validate: missing board / cell mismatch / action phase / frame mismatch errors', () => {
  assert.ok(cats(validatePrevisualBoard(null, [seg()])).includes('previs_board:error'));
  const board = buildPrevisualBoard([actionSeg()]);
  const wrongCells = validatePrevisualBoard(board, [actionSeg({ shots: [{ id: 'x' }] })]);
  assert.ok(wrongCells.issues.some((i) => /格数 2 ≠ 镜数 1/.test(i.message)));

  const noContact = buildPrevisualBoard([actionSeg({
    shots: [{ id: 'A1-1', isAction: true, phases: { 起势: '拔剑', 顶点: '火花' } }],
  })]);
  const r2 = validatePrevisualBoard(noContact, [actionSeg({ shots: [{ id: 'A1-1' }] })]);
  assert.ok(r2.issues.some((i) => i.severity === 'error' && /缺七态相位「接触」/.test(i.message)));

  const mismatch = buildPrevisualBoard([
    actionSeg(),
    seg({ id: 'A2', entryFrame: { 人物: '只有贺平生', 手位: '右手持剑', 道具状态: '长剑:出鞘', 光影: '东窗', 轴线: '南北轴', 未完成动作: '无' } }),
  ]);
  const r3 = validatePrevisualBoard(mismatch, [actionSeg(), seg({ id: 'A2' })]);
  assert.ok(r3.issues.some((i) => i.severity === 'error' && /出口帧≠下段入口帧/.test(i.message)));
});

test('shot text card: coordinates, camera, axis, ascii top view; tolerant empty', () => {
  const card = buildShotTextCard(actionSeg().blocking, { segmentId: 'A1' });
  assert.match(card, /机位：\(0, -4\)/);
  assert.match(card, /贺平生：\(-1, 0\) 朝向东/);
  assert.match(card, /俯视图/);
  assert.match(card, /C/);
  const empty = buildShotTextCard({});
  assert.match(empty, /未标注/);
});

// ---------------------------------------------------------- 空间色彩+路由
test('classifySpace: S1-S4 by area/height, O1/O2 outdoor, X special/unknown', () => {
  assert.equal(classifySpace({ areaSqm: 15, ceilingHeightM: 2.6 }).code, 'S1');
  assert.equal(classifySpace({ areaSqm: 40, ceilingHeightM: 2.9 }).code, 'S2');
  assert.equal(classifySpace({ areaSqm: 120, ceilingHeightM: 4.5 }).code, 'S3');
  assert.equal(classifySpace({ areaSqm: 300, ceilingHeightM: 8 }).code, 'S4');
  // 层高短板优先：大面积但低层高按 S2
  assert.equal(classifySpace({ areaSqm: 120, ceilingHeightM: 2.9 }).code, 'S2');
  assert.equal(classifySpace({ outdoor: true }).code, 'O1');
  assert.equal(classifySpace({ outdoor: true, enclosed: true }).code, 'O2');
  assert.equal(classifySpace({ special: true }).code, 'X');
  assert.equal(classifySpace({}).undetermined, true);
  assert.equal(classifySpace({ code: 'S3' }).code, 'S3');
});

test('space reachability: S1 wide/birdseye is physics error', () => {
  const r = validateCameraPhysics([seg({
    shotScale: '大远景', space: { areaSqm: 12, ceilingHeightM: 2.5 },
  })]);
  assert.ok(r.issues.some((i) => i.category === 'physics_axiom' && i.severity === 'error'));
});

test('color buckets: genre mapping and temp/saturation/drift warnings', () => {
  assert.equal(colorBucketForGenre('恐怖惊悚').code, 'G6');
  assert.equal(colorBucketForGenre('都市情感').code, 'G5');
  assert.equal(colorBucketForGenre('G4').code, 'G4');
  assert.equal(colorBucketForGenre('未知题材'), null);

  const hot = validateSpaceColor([seg({ genre: '恐怖', colorTempK: 9000, saturation: 0.9 })]);
  assert.equal(hot.warningCount, 2);
  assert.ok(cats(hot).every((c) => c === 'space_color:warning'));

  const drift = validateSpaceColor([
    seg({ id: 'C1', colorTempK: 3200 }),
    seg({ id: 'C2', colorTempK: 5600 }),
  ]);
  assert.ok(drift.issues.some((i) => /色温漂移 2400K/.test(i.message)));

  const ok = validateSpaceColor([seg({ genre: '都市情感', colorTempK: 5000, saturation: 0.4 })]);
  assert.equal(ok.warningCount, 0);
});

test('routeScene: wenxi / combat / xuanhuan / mixed', () => {
  assert.equal(routeScene({ description: '茶馆谈判' }).route, 'wenxi');
  assert.equal(routeScene({ description: '巷口打斗追逐' }).route, 'combat');
  assert.equal(routeScene({ genre: '修仙', description: '御剑渡劫' }).route, 'xuanhuan');
  assert.equal(routeScene({ description: '法术对轰的战斗' }).route, 'mixed');
  assert.equal(routeScene({ description: '打斗', dialogueShotCount: 8 }).route, 'mixed');
  assert.equal(routeScene({ route: 'wenxi', description: '打斗' }).route, 'wenxi');
  assert.ok(routeScene({}).params.focus);
});

test('C17b: long dialogue without relation shot errors; with ots passes; short passes', () => {
  const bad = validateLongDialogueRelation([seg({ dialogueShotCount: 8 })]);
  assert.ok(cats(bad).includes('dialogue_relation:error'));
  const ok = validateLongDialogueRelation([seg({
    dialogueShotCount: 8,
    shots: [{ shotType: '过肩反打', dialogue: true }],
  })]);
  assert.equal(ok.errorCount, 0);
  const short = validateLongDialogueRelation([seg({ dialogueShotCount: 3 })]);
  assert.equal(short.errorCount, 0);
  const solo = validateLongDialogueRelation([seg({
    dialogueShotCount: 9, characters: [{ name: '贺平生' }],
  })]);
  assert.equal(solo.errorCount, 0);
});

test('crowd behavior: missing behavior warns, steal-focus errors, declared passes', () => {
  const r = validateCrowdBehavior([seg({
    crowd: [
      { name: '路人甲' },
      { name: '路人乙', behavior: '低头擦桌，小幅度，视线看桌面', stealFocus: true },
      { name: '路人丙', behavior: '端茶慢走，视线看路' },
    ],
  })]);
  assert.ok(cats(r).includes('crowd_behavior:warning'));
  assert.ok(cats(r).includes('crowd_behavior:error'));
  const countOnly = validateCrowdBehavior([seg({ backgroundCount: 5 })]);
  assert.equal(countOnly.warningCount, 1);
  const ok = validateCrowdBehavior([seg({
    crowd: [{ name: '路人甲', behavior: '扫地，视线看地面' }],
  })]);
  assert.equal(ok.issues.length, 0);
});

test('aggregate validateFieldP1 + Chinese report; empty input tolerant', () => {
  const r = validateFieldP1([actionSeg(), seg({ id: 'A2', dialogueShotCount: 7 })], { genre: '武侠' });
  assert.equal(r.checkedSegments, 2);
  assert.equal(r.routes[0].route, 'combat');
  assert.ok(cats(r).includes('dialogue_relation:error')); // A2 长对白无关系镜
  const report = formatFieldP1Report(r);
  assert.match(report, /字段分镜P1-B校验/);
  assert.match(report, /路由/);
  const empty = validateFieldP1([]);
  assert.equal(empty.ok, true);
  assert.match(formatFieldP1Report(empty), /全部通过/);
  assert.equal(formatFieldP1Report(null), '无校验结果');
});

test('agy review fixes: azimuth quadrants, cross-scene frame exempt, saturation %, route negation', () => {
  assert.equal(classifyCameraAngle({ azimuthDeg: 135 }), 'side45');
  assert.equal(classifyCameraAngle({ azimuthDeg: -45 }), 'side45');
  assert.equal(classifyCameraAngle({ azimuthDeg: 90 }), 'unknown');
  const cross = buildPrevisualBoard([
    actionSeg(),
    seg({ id: 'B2', sceneId: '茶馆', entryFrame: { 人物: '路人', 手位: '空手', 道具状态: '无', 光影: '西窗', 轴线: '东西轴', 未完成动作: '无' } }),
  ]);
  const rc = validatePrevisualBoard(cross, [actionSeg(), seg({ id: 'B2', sceneId: '茶馆' })]);
  assert.ok(!rc.issues.some((i) => /出口帧≠下段入口帧/.test(i.message)));
  const sat = validateSpaceColor([seg({ genre: '都市情感', saturation: 40 })]);
  assert.equal(sat.warningCount, 0); // 40% 归一为 0.4
  assert.equal(routeScene({ description: '没有打斗，只有谈判' }).route, 'wenxi');
  assert.equal(routeScene({ description: '无战斗的日常' }).route, 'wenxi');
});
