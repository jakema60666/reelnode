import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ORBIT_PRESETS as ROUND2_ORBIT_PRESETS } from '../src/lib/round2Features.js';
import {
  REFERENCE_NODE_TYPES,
  ORBIT_PRESETS,
  ANCHOR_GRID_PRESETS,
  isReferenceNodeType,
  createReferenceNodeData,
  getReferenceSlotBadge,
  collectReferenceSlotsForNode,
  propagateStaleFromReference,
  clearStaleFlag,
  syncReferenceNodesToEpisodeSpec,
  getTouchDistance,
  getTouchMidpoint,
  computePinchZoom,
  computePinchPan,
  isMobileViewport,
} from '../src/core/referenceNodes.js';
import { createJsonProjectStore } from '../server/core.mjs';
import {
  getCanvasPresets,
  getProjectReferenceNodes,
  syncProjectReferenceNodes,
  propagateProjectStale,
} from '../server/referenceNodes.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('r35: reference node types, ORBIT_PRESETS parity, and anchor presets', () => {
  assert.deepEqual(REFERENCE_NODE_TYPES, ['character_card', 'scene_card', 'turnaround_4', 'anchor_grid']);
  assert.deepEqual(ORBIT_PRESETS, ROUND2_ORBIT_PRESETS);
  assert.equal(ORBIT_PRESETS.turnaround4.length, 4);
  assert.equal(ORBIT_PRESETS.orbit8.length, 8);
  assert.equal(ORBIT_PRESETS.cinematic12.length, 12);

  assert.equal(ANCHOR_GRID_PRESETS.character_turnaround.panels.length, 4);
  assert.equal(ANCHOR_GRID_PRESETS.scene_9_grid.panels.length, 9);
  assert.equal(ANCHOR_GRID_PRESETS.scene_9_grid.cols, 3);

  for (const t of REFERENCE_NODE_TYPES) {
    assert.equal(isReferenceNodeType(t), true);
  }
  assert.equal(isReferenceNodeType('video'), false);

  const charData = createReferenceNodeData('character_card', { lockChecklist: { hair: '长直黑发' } });
  assert.equal(charData.locked, true);
  assert.equal(charData.lockChecklist.hair, '长直黑发');
  assert.ok(charData.lockChecklist.appearance);
  assert.ok(charData.lockChecklist.outfit);

  const turnData = createReferenceNodeData('turnaround_4', { preset: 'orbit8' });
  assert.equal(turnData.preset, 'orbit8');
  assert.equal(turnData.angles.length, 8);

  const anchorData = createReferenceNodeData('anchor_grid', { preset: 'scene_9_grid' });
  assert.equal(anchorData.preset, 'scene_9_grid');
  assert.equal(anchorData.panels.length, 9);
});

test('r35: @引用槽位 collection, STALE propagation (cycle-safe), and EpisodeSpec sync', () => {
  const nodes = [
    { id: 'c1', type: 'character_card', title: '林默', data: createReferenceNodeData('character_card') },
    { id: 's1', type: 'scene_card', title: '雨夜巷口', data: createReferenceNodeData('scene_card', { slotTag: '主场景' }) },
    { id: 't1', type: 'turnaround_4', title: '主角四视图', data: createReferenceNodeData('turnaround_4') },
    { id: 'a1', type: 'anchor_grid', title: '9宫格锚点', data: createReferenceNodeData('anchor_grid', { preset: 'scene_9_grid' }) },
    { id: 'scr1', type: 'script', title: '第一场分镜', data: { shots: [] } },
    { id: 'img1', type: 'image', title: '镜01关键帧', data: {} },
    { id: 'vid1', type: 'video', title: '镜01视频', data: {} },
  ];
  const edges = [
    { id: 'e1', from: 'c1', to: 'img1' },
    { id: 'e2', from: 's1', to: 'img1' },
    { id: 'e3', from: 't1', to: 'img1' },
    { id: 'e4', from: 'a1', to: 'scr1' },
    { id: 'e5', from: 'img1', to: 'vid1' },
    // Intentional cycle to ensure BFS terminates cleanly
    { id: 'e6', from: 'vid1', to: 'img1' },
  ];

  assert.equal(getReferenceSlotBadge(nodes[0]), '@角色');
  assert.equal(getReferenceSlotBadge(nodes[1]), '@主场景');
  assert.equal(getReferenceSlotBadge(nodes[2]), '@四视图');
  assert.equal(getReferenceSlotBadge(nodes[3]), '@锚点');

  const slots = collectReferenceSlotsForNode(nodes, edges, 'img1');
  assert.equal(slots.length, 3);
  assert.deepEqual(slots.map((x) => x.slot), ['@角色', '@主场景', '@四视图']);

  const prop = propagateStaleFromReference(nodes, edges, 'c1', 'character_outfit_changed');
  assert.equal(prop.ok, true);
  assert.deepEqual(prop.staleNodeIds.sort(), ['img1', 'vid1']);
  assert.equal(nodes.find((n) => n.id === 'img1').data.stale, true);
  assert.equal(nodes.find((n) => n.id === 'vid1').data.stale, true);
  assert.equal(nodes.find((n) => n.id === 'scr1').data.stale, undefined);

  const cleared = clearStaleFlag(nodes, 'img1');
  assert.equal(cleared.ok, true);
  assert.equal(nodes.find((n) => n.id === 'img1').data.stale, false);

  const ep = syncReferenceNodesToEpisodeSpec(nodes, edges, null);
  assert.equal(ep.characters.length, 1);
  assert.equal(ep.scenes.length, 1);
  assert.equal(ep.referenceMeta.referenceNodes.length, 4);
  assert.equal(ep.referenceMeta.staleNodes.length, 1);
});

test('r35: mobile touch geometry helpers (pinch-to-zoom, pan, breakpoint)', () => {
  const dist = getTouchDistance({ clientX: 0, clientY: 0 }, { clientX: 30, clientY: 40 });
  assert.equal(dist, 50);

  const mid = getTouchMidpoint({ clientX: 10, clientY: 20 }, { clientX: 50, clientY: 60 });
  assert.deepEqual(mid, { x: 30, y: 40 });

  assert.equal(computePinchZoom(100, 150, 1.0, 0.35, 2.0), 1.5);
  assert.equal(computePinchZoom(100, 500, 1.0, 0.35, 2.0), 2.0);
  assert.equal(computePinchZoom(100, 10, 1.0, 0.35, 2.0), 0.35);

  const vp = computePinchPan({ x: 100, y: 100 }, { x: 120, y: 110 }, { x: 0, y: 0 }, 1.0, 1.5);
  assert.equal(vp.zoom, 1.5);
  assert.equal(vp.x, -30);
  assert.equal(vp.y, -40);

  assert.equal(isMobileViewport(375), true);
  assert.equal(isMobileViewport(768), true);
  assert.equal(isMobileViewport(1280), false);
});

test('r35: server/referenceNodes.mjs persistence & STALE propagation', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r35-'));
  try {
    const store = createJsonProjectStore(tmpDir);
    const presets = getCanvasPresets();
    assert.equal(presets.ok, true);
    assert.equal(presets.referenceNodeTypes.length, 4);

    const synced = syncProjectReferenceNodes(tmpDir, store, 'demo_r35', {
      syncEpisodeSpec: true,
      nodes: [
        { id: 'c1', type: 'character_card', title: '女主', data: createReferenceNodeData('character_card') },
        { id: 'img1', type: 'image', title: '镜01', data: {} },
      ],
      edges: [{ id: 'e1', from: 'c1', to: 'img1' }],
    });
    assert.equal(synced.ok, true);
    assert.equal(synced.referenceNodes.length, 1);
    assert.equal(synced.episodeSpecSynced, true);

    const fetched = getProjectReferenceNodes(tmpDir, store, 'demo_r35');
    assert.equal(fetched.ok, true);
    assert.equal(fetched.referenceLinks.length, 1);
    assert.equal(fetched.staleNodes.length, 0);

    const staleOut = propagateProjectStale(tmpDir, store, 'demo_r35', 'c1', 'hair_updated');
    assert.equal(staleOut.ok, true);
    assert.deepEqual(staleOut.staleNodeIds, ['img1']);

    const epFile = path.join(tmpDir, 'projects', 'demo_r35', 'episode-spec.json');
    assert.equal(fs.existsSync(epFile), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('r35: MVP HTML/JS/CSS parity checks for new nodes & mobile adaptation', () => {
  const html = fs.readFileSync(path.join(REPO_ROOT, 'reelnode-mvp.html'), 'utf-8');
  const mvpRef = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-reference.js'), 'utf-8');
  const mvpCss = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-styles.css'), 'utf-8');
  const mvpEvents = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-events.js'), 'utf-8');

  for (const t of REFERENCE_NODE_TYPES) {
    assert.ok(html.includes(`data-add="${t}"`), `palette missing ${t}`);
  }
  assert.ok(html.includes('canvas/mvp-reference.js'));
  assert.ok(html.includes('id="mobileBottomBar"'));
  assert.ok(html.includes('id="inspBackdrop"'));

  assert.ok(mvpRef.includes('turnaround4'));
  assert.ok(mvpRef.includes('orbit8'));
  assert.ok(mvpRef.includes('cinematic12'));
  assert.ok(mvpRef.includes('character_turnaround'));
  assert.ok(mvpRef.includes('scene_9_grid'));

  assert.ok(mvpCss.includes('touch-action: none'));
  assert.ok(mvpCss.includes('.mobile-bottom-bar'));
  assert.ok(mvpCss.includes('.inspector.mobile-open'));
  assert.ok(mvpCss.includes('.node.node-stale'));

  assert.ok(mvpEvents.includes('touchPinch'));
  assert.ok(mvpEvents.includes('computePinchZoom'));
  assert.ok(mvpEvents.includes('openMobileInspectorDrawer'));
});

test('r35: live server HTTP API endpoints for canvas reference nodes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r35-srv-'));
  const port = 18795 + Math.floor(Math.random() * 500);
  const child = spawn(process.execPath, [path.join(REPO_ROOT, 'server', 'index.mjs')], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: tmpDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Server start timeout')), 5000);
      child.stdout.on('data', (buf) => {
        if (String(buf).includes('listening')) { clearTimeout(timer); resolve(); }
      });
      child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Server exited ${code}`)); });
    });

    const base = `http://127.0.0.1:${port}`;
    const pRes = await fetch(`${base}/api/canvas/presets`);
    assert.equal(pRes.status, 200);
    const pJson = await pRes.json();
    assert.equal(pJson.orbitPresets.turnaround4.length, 4);
    assert.equal(pJson.anchorGridPresets.scene_9_grid.panels.length, 9);

    const sRes = await fetch(`${base}/api/canvas/reference-nodes/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'http_r35',
        syncEpisodeSpec: true,
        nodes: [
          { id: 'c_http', type: 'character_card', title: '林默', data: createReferenceNodeData('character_card') },
          { id: 'v_http', type: 'video', title: '镜头01视频', data: {} },
        ],
        edges: [{ id: 'e_http', from: 'c_http', to: 'v_http' }],
      }),
    });
    assert.equal(sRes.status, 200);
    const sJson = await sRes.json();
    assert.equal(sJson.ok, true);
    assert.equal(sJson.referenceNodes.length, 1);

    const stRes = await fetch(`${base}/api/canvas/reference-nodes/stale`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'http_r35', sourceNodeId: 'c_http', reason: 'outfit_edited' }),
    });
    assert.equal(stRes.status, 200);
    const stJson = await stRes.json();
    assert.deepEqual(stJson.staleNodeIds, ['v_http']);

    const gRes = await fetch(`${base}/api/canvas/reference-nodes?projectId=http_r35`);
    assert.equal(gRes.status, 200);
    const gJson = await gRes.json();
    assert.equal(gJson.staleNodes.length, 1);
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
