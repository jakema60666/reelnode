/**
 * ReelNode R109 — downstream stale full-chain propagation + MCP contract
 * hardness (canvas SHA-256 optimistic lock, explicit run scope,
 * idempotency-key replay). Real handlers + real HTTP /mcp.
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
  markDownstreamStale, clearStaleFlags, collectStaleNodes, annotateArtifactStaleness,
} from '../src/core/stalePropagation.js';
import { createJsonProjectStore, createMcpHandlers, computeCanvasRevision } from '../server/core.mjs';
import { annotateStyleStaleness } from '../src/core/stylePacksAndViews.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOOPBACK = ['127', '0', '0', '1'].join('.');

const chainNodes = () => ([
  { id: 'char1', type: 'character_card', data: { title: '宋知夏' } },
  { id: 'script1', type: 'script', data: { shots: [] } },
  { id: 'img1', type: 'image', data: { status: 'done' } },
  { id: 'vid1', type: 'video', data: { status: 'done' } },
  { id: 'aud1', type: 'audio', data: {} },
  { id: 'solo', type: 'image', data: { status: 'done' } },
]);
const chainEdges = () => ([
  { source: 'char1', target: 'script1' },
  { source: 'script1', target: 'img1' },
  { from: 'img1', to: 'vid1' },
  { source: 'vid1', target: 'aud1' },
]);

test('stale: downstream chain marked with reason/since/staleBy, source untouched, no auto rerun', () => {
  const nodes = chainNodes();
  const out = markDownstreamStale(nodes, chainEdges(), ['char1'], {
    reason: 'character_outfit_changed', since: '2026-12-31T00:00:00.000Z',
  });
  assert.deepEqual(out.staleNodeIds, ['script1', 'img1', 'vid1', 'aud1']);
  const byId = Object.fromEntries(out.nodes.map((n) => [n.id, n]));
  assert.equal(byId.char1.data.stale, undefined);
  assert.equal(byId.solo.data.stale, undefined);
  assert.equal(byId.img1.data.stale, true);
  assert.equal(byId.img1.data.staleReason, 'character_outfit_changed');
  assert.equal(byId.img1.data.staleAt, '2026-12-31T00:00:00.000Z');
  assert.deepEqual(byId.vid1.data.staleBy, ['char1']);
  assert.equal(byId.vid1.data.staleVia, 'img1');
  assert.equal(byId.aud1.data.needsRegeneration, true);
  assert.equal(byId.aud1.data.autoRegenerate, false);
  // originals not mutated
  assert.equal(nodes[2].data.stale, undefined);
  assert.equal(collectStaleNodes(out.nodes).length, 4);
  const cleared = clearStaleFlags(out.nodes, ['img1']);
  assert.equal(cleared.find((n) => n.id === 'img1').data.stale, false);
  assert.equal(collectStaleNodes(cleared).length, 3);
});

test('stale: style_changed merges into unified artifact stale fields', () => {
  const job = annotateArtifactStaleness(
    annotateStyleStaleness({ jobId: 'j1', stylePackId: 'old_pack', stylePackVersion: 1 },
      { id: 'guoman_3d_default', version: 1 }),
  );
  assert.equal(job.style_changed, true);
  assert.equal(job.stale, true);
  assert.equal(job.needsRegeneration, true);
  assert.equal(job.autoRegenerate, false);
  assert.ok(job.staleReasons.length >= 1);
  const fresh = annotateArtifactStaleness(
    annotateStyleStaleness({ jobId: 'j2', stylePackId: 'guoman_3d_default', stylePackVersion: 1 },
      { id: 'guoman_3d_default', version: 1 }),
  );
  assert.equal(fresh.stale, false);
});

function withStore(fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r109-'));
  try {
    return fn(createMcpHandlers(createJsonProjectStore(tmpDir)), tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test('mcp contract: optimistic lock conflict, idempotent replay, key reuse, run scope', () => {
  withStore((mcp) => {
    const add = mcp.canvas_add_nodes({
      projectId: 'p1', nodes: chainNodes(), idempotencyKey: 'add-1',
    });
    assert.equal(add.ok, true);
    assert.equal(add.added, 6);
    assert.match(add.revision, /^[0-9a-f]{64}$/);

    // idempotent replay: same key + same args, no duplicate nodes
    const replay = mcp.canvas_add_nodes({
      projectId: 'p1', nodes: chainNodes(), idempotencyKey: 'add-1',
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(mcp.canvas_get_graph({ projectId: 'p1' }).nodes.length, 6);

    // same key, different args -> 409
    const reused = mcp.canvas_add_nodes({
      projectId: 'p1', nodes: [{ id: 'x', type: 'image', data: {} }], idempotencyKey: 'add-1',
    });
    assert.equal(reused.ok, false);
    assert.equal(reused.status, 409);
    assert.equal(reused.code, 'IDEMPOTENCY_KEY_REUSED');

    const graph = mcp.canvas_get_graph({ projectId: 'p1' });
    assert.equal(graph.revision, add.revision);

    // stale expectedRevision -> 409 conflict, no write
    const conflict = mcp.canvas_connect_edges({
      projectId: 'p1', edges: chainEdges(), expectedRevision: 'deadbeef',
    });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.status, 409);
    assert.equal(conflict.code, 'CANVAS_REVISION_CONFLICT');
    assert.equal(conflict.currentRevision, graph.revision);
    assert.equal(mcp.canvas_get_graph({ projectId: 'p1' }).edges.length, 0);

    // correct revision writes; new edges stale the target chain
    const conn = mcp.canvas_connect_edges({
      projectId: 'p1', edges: chainEdges(), expectedRevision: graph.revision,
    });
    assert.equal(conn.ok, true);
    assert.equal(conn.accepted.length, 4);
    assert.ok(conn.staleNodeIds.includes('script1'));
    assert.ok(conn.staleNodeIds.includes('aud1'));

    // updating an upstream node propagates stale downstream only
    const upd = mcp.canvas_add_nodes({
      projectId: 'p1',
      nodes: [{ id: 'char1', type: 'character_card', data: { title: '宋知夏·换装' } }],
    });
    assert.equal(upd.updated, 1);
    assert.deepEqual(
      [...upd.staleNodeIds].sort(), ['aud1', 'img1', 'script1', 'vid1'],
    );
    const after = mcp.canvas_get_graph({ projectId: 'p1' });
    assert.equal(after.staleNodes.length, 4);
    assert.equal(after.nodes.find((n) => n.id === 'char1').data.title, '宋知夏·换装');
    assert.notEqual(after.revision, graph.revision);

    // unbounded run refused; explicit scope and all:true work
    const unbounded = mcp.workflow_run_batch({ projectId: 'p1' });
    assert.equal(unbounded.ok, false);
    assert.equal(unbounded.code, 'RUN_SCOPE_REQUIRED');
    const unknown = mcp.workflow_run_batch({ projectId: 'p1', nodeIds: ['nope'] });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.code, 'RUN_SCOPE_UNKNOWN_NODE');
    const scoped = mcp.workflow_run_batch({ projectId: 'p1', nodeIds: ['img1', 'vid1'] });
    assert.equal(scoped.ok, true);
    assert.deepEqual(scoped.nodeIds.sort(), ['img1', 'vid1']);
    const all = mcp.workflow_run_batch({ projectId: 'p1', all: true });
    assert.equal(all.ok, true);
    assert.equal(all.nodeIds.length, 6);
  });
});

test('revision: graph hash ignores idempotency ledger and updatedAt', () => {
  const proj = { nodes: chainNodes(), edges: chainEdges(), timelineOrder: [] };
  const rev = computeCanvasRevision(proj);
  const withLedger = {
    ...proj, updatedAt: '2026-12-31T00:00:00.000Z',
    mcpIdempotency: { k: { tool: 'x', argsHash: 'y', result: {} } },
  };
  assert.equal(computeCanvasRevision(withLedger), rev);
  const changed = { ...proj, nodes: [...proj.nodes, { id: 'n2', type: 'image', data: {} }] };
  assert.notEqual(computeCanvasRevision(changed), rev);
});

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, LOOPBACK, () => { const a = srv.address(); srv.close(() => resolve(a.port)); });
    srv.on('error', reject);
  });
}

test('HTTP /mcp: stale propagation + contract over the wire', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r109-http-'));
  const port = await getFreePort();
  const proc = spawn(process.execPath, [path.join(REPO_ROOT, 'server/index.mjs')], {
    cwd: REPO_ROOT,
    env: { ...process.env, HOST: LOOPBACK, PORT: String(port), DATA_DIR: dataDir, REELNODE_ACCESS_TOKEN: '', REELNODE_CORS_ORIGIN: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://${LOOPBACK}:${port}`;
  const call = async (tool, params) => {
    const res = await fetch(`${base}/mcp`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tool, params }),
    });
    return { status: res.status, json: await res.json() };
  };
  try {
    for (let i = 0; i < 80; i += 1) {
      try { const r = await fetch(`${base}/api/bridge/jobs?projectId=probe`); if (r.ok) break; } catch { /* retry */ }
      await new Promise((r) => setTimeout(r, 120));
    }
    const add = await call('canvas_add_nodes', { projectId: 'http1', nodes: chainNodes() });
    assert.equal(add.json.result.ok, true);
    const rev = add.json.result.revision;
    const conn = await call('canvas_connect_edges', {
      projectId: 'http1', edges: chainEdges(), expectedRevision: rev,
    });
    assert.equal(conn.json.result.ok, true);
    const conflict = await call('canvas_add_nodes', {
      projectId: 'http1', expectedRevision: rev,
      nodes: [{ id: 'char1', type: 'character_card', data: { title: '改' } }],
    });
    assert.equal(conflict.json.result.ok, false);
    assert.equal(conflict.json.result.code, 'CANVAS_REVISION_CONFLICT');
    const unbounded = await call('workflow_run_batch', { projectId: 'http1' });
    assert.equal(unbounded.json.result.code, 'RUN_SCOPE_REQUIRED');
    const graph = await call('canvas_get_graph', { projectId: 'http1' });
    assert.ok(graph.json.result.staleNodes.length >= 4);
    // persisted on disk
    const saved = JSON.parse(fs.readFileSync(
      path.join(dataDir, 'projects', 'http1', 'project.json'), 'utf-8',
    ));
    assert.equal(saved.nodes.find((n) => n.id === 'vid1').data.stale, true);
    assert.equal(saved.nodes.find((n) => n.id === 'vid1').data.autoRegenerate, false);
  } finally {
    proc.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
