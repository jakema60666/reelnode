import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  SWIMLANE_GRID_SIZE,
  SWIMLANE_COLUMNS,
  getSwimlaneColumnId,
  computeSwimlaneLayout,
  findNextFreeSlot,
  computeFitView,
  buildBezierEdgePath,
  boxesOverlap,
  estimateNodeBox,
} from '../src/core/swimlaneLayout.js';

const DEMO_NODES = [
  { id: 'n_char_1', type: 'character_card', x: 500, y: 400, title: '林默 · 角色卡', data: {} },
  { id: 'n_scene_1', type: 'scene_card', x: 510, y: 410, title: '雨夜巷口 · 场景卡', data: {} },
  { id: 'n_turn_1', type: 'turnaround_4', x: 100, y: 120, title: '四视图', data: {} },
  { id: 'n_ag_scene', type: 'anchor_grid', x: 20, y: 20, title: '场景9宫格锚点', data: { mode: 'scene' } },
  { id: 'n_ag_char', type: 'anchor_grid', x: 20, y: 40, title: '角色三视图锚点', data: { mode: 'character' } },
  { id: 'n_script_1', type: 'script', x: 10, y: 10, title: '第一幕剧本', data: {} },
  { id: 'n_text_1', type: 'text', x: 30, y: 30, title: '风格提示词', data: {} },
  { id: 'n_img_1', type: 'image', x: 50, y: 50, title: '分镜01 首帧', data: {} },
  { id: 'n_img_2', type: 'image', x: 55, y: 55, title: '分镜02 首帧', data: {} },
  { id: 'n_vid_1', type: 'video', x: 60, y: 60, title: '分镜01 视频', data: {} },
  { id: 'n_vid_2', type: 'video', x: 65, y: 65, title: '分镜02 视频', data: {} },
  { id: 'n_audio_1', type: 'audio', x: 70, y: 70, title: '环境音', data: {} },
  { id: 'n_compose_1', type: 'compose', x: 75, y: 75, title: '成片合成', data: {} },
  { id: 'n_legacy_1', type: 'unknown_legacy_node', x: 0, y: 0, title: 'Legacy', data: {} },
];

test('r38: swimlane column assignment matches all stage columns and gracefully handles legacy types', () => {
  assert.deepEqual(
    SWIMLANE_COLUMNS.map((c) => c.label),
    ['角色卡列', '场景卡列', '剧本分镜列', '首帧列', '视频列', '合成列']
  );
  assert.equal(getSwimlaneColumnId('character_card'), 'character');
  assert.equal(getSwimlaneColumnId('turnaround_4'), 'character');
  assert.equal(getSwimlaneColumnId({ type: 'anchor_grid', data: { mode: 'character' } }), 'character');
  assert.equal(getSwimlaneColumnId('scene_card'), 'scene');
  assert.equal(getSwimlaneColumnId({ type: 'anchor_grid', data: { mode: 'scene' } }), 'scene');
  assert.equal(getSwimlaneColumnId({ type: 'anchor_grid', title: '雨夜场景9宫格' }), 'scene');
  assert.equal(getSwimlaneColumnId('script'), 'script');
  assert.equal(getSwimlaneColumnId('text'), 'script');
  assert.equal(getSwimlaneColumnId('image'), 'keyframe');
  assert.equal(getSwimlaneColumnId('video'), 'video');
  assert.equal(getSwimlaneColumnId('compose'), 'compose');
  assert.equal(getSwimlaneColumnId('export'), 'compose');
  assert.equal(getSwimlaneColumnId('audio'), 'compose');
  assert.equal(getSwimlaneColumnId('unknown_legacy_node'), 'compose');
});

test('r38: computeSwimlaneLayout produces zero AABB overlaps and snaps every position to grid', () => {
  const { positions, lanes, gridSize } = computeSwimlaneLayout(DEMO_NODES);
  assert.equal(gridSize, SWIMLANE_GRID_SIZE);
  assert.equal(lanes.length, 6);

  const boxes = DEMO_NODES.map((n) => {
    const p = positions.get(n.id);
    assert.ok(p, `missing position for ${n.id}`);
    assert.equal(p.x % gridSize, 0, `${n.id} x=${p.x} not snapped to ${gridSize}`);
    assert.equal(p.y % gridSize, 0, `${n.id} y=${p.y} not snapped to ${gridSize}`);
    return { id: n.id, x: p.x, y: p.y, w: p.w, h: p.h, colIndex: p.colIndex };
  });

  // Zero pairwise AABB overlap
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      assert.equal(
        boxesOverlap(boxes[i], boxes[j]),
        false,
        `overlap between ${boxes[i].id} and ${boxes[j].id}`
      );
    }
  }

  // Strictly increasing column X left-to-right
  for (let i = 1; i < lanes.length; i += 1) {
    assert.ok(lanes[i].x >= lanes[i - 1].x + lanes[i - 1].width, 'columns must not overlap horizontally');
  }
});

test('r38: findNextFreeSlot places new scene_card in scene column with zero overlap and grid alignment', () => {
  const { positions } = computeSwimlaneLayout(DEMO_NODES);
  const laidOut = DEMO_NODES.map((n) => {
    const p = positions.get(n.id);
    return { ...n, x: p.x, y: p.y };
  });

  const slot = findNextFreeSlot('scene_card', laidOut);
  assert.equal(slot.colId, 'scene');
  assert.equal(slot.x % SWIMLANE_GRID_SIZE, 0);
  assert.equal(slot.y % SWIMLANE_GRID_SIZE, 0);

  const newSize = estimateNodeBox({ type: 'scene_card' });
  const newBox = { x: slot.x, y: slot.y, w: newSize.w, h: newSize.h };
  for (const n of laidOut) {
    const ns = estimateNodeBox(n);
    assert.equal(boxesOverlap(newBox, { x: n.x, y: n.y, w: ns.w, h: ns.h }), false, `new slot overlaps ${n.id}`);
  }
});

test('r38: buildBezierEdgePath always exits right and enters left', () => {
  const fwd = buildBezierEdgePath({ x: 100, y: 200 }, { x: 460, y: 260 });
  const fwdMatch = fwd.match(/^M\s+([\d.-]+)\s+([\d.-]+)\s+C\s+([\d.-]+)\s+([\d.-]+),\s+([\d.-]+)\s+([\d.-]+),\s+([\d.-]+)\s+([\d.-]+)$/);
  assert.ok(fwdMatch, `invalid cubic bezier: ${fwd}`);
  assert.ok(Number(fwdMatch[3]) > 100, 'cp1 must exit right of source');
  assert.ok(Number(fwdMatch[5]) < 460, 'cp2 must enter left of target');

  const back = buildBezierEdgePath({ x: 600, y: 200 }, { x: 200, y: 260 });
  const backMatch = back.match(/^M\s+([\d.-]+)\s+([\d.-]+)\s+C\s+([\d.-]+)\s+([\d.-]+),\s+([\d.-]+)\s+([\d.-]+),\s+([\d.-]+)\s+([\d.-]+)$/);
  assert.ok(backMatch);
  assert.ok(Number(backMatch[3]) > 600, 'backward cp1 must still exit right');
  assert.ok(Number(backMatch[5]) < 200, 'backward cp2 must still enter left');
});

test('r38: computeFitView fits all nodes inside desktop and mobile viewports', () => {
  const { positions, lanes } = computeSwimlaneLayout(DEMO_NODES);
  const laidOut = DEMO_NODES.map((n) => {
    const p = positions.get(n.id);
    return { ...n, x: p.x, y: p.y };
  });

  for (const [vw, vh] of [[1440, 900], [390, 844]]) {
    const vp = computeFitView(laidOut, vw, vh, { lanes, padding: 24 });
    assert.ok(vp.zoom >= 0.12 && vp.zoom <= 1.15);
    for (const n of laidOut) {
      const sz = estimateNodeBox(n);
      const left = n.x * vp.zoom + vp.x;
      const top = n.y * vp.zoom + vp.y;
      const right = (n.x + sz.w) * vp.zoom + vp.x;
      const bottom = (n.y + sz.h) * vp.zoom + vp.y;
      assert.ok(left >= -1 && top >= -1, `${vw}x${vh} ${n.id} clipped top/left: (${left},${top})`);
      assert.ok(right <= vw + 1 && bottom <= vh + 1, `${vw}x${vh} ${n.id} clipped bottom/right: (${right},${bottom})`);
    }
  }
});

test('r38: browser mvp-layout.js stays zero-dependency and mirrors all column labels', () => {
  const src = fs.readFileSync(new URL('../canvas/mvp-layout.js', import.meta.url), 'utf8');
  for (const col of SWIMLANE_COLUMNS) {
    assert.ok(src.includes(col.label), `missing column label ${col.label}`);
  }
  assert.ok(!src.includes('elkjs') && !src.includes('dagre'));
});
