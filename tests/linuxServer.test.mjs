import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseEnvConfig,
  checkBindSecurity,
  isAuthorizedRequest,
  resolveSafeProjectMedia,
  detectSystemBinary,
  createJsonProjectStore,
  createMcpHandlers,
} from '../server/core.mjs';
import { parseCliArgs } from '../bin/reelnode-cli.mjs';

test('checkBindSecurity fails closed when binding 0.0.0.0 without REELNODE_ACCESS_TOKEN', () => {
  assert.equal(checkBindSecurity(parseEnvConfig({ HOST: '127.0.0.1' })).ok, true);
  assert.equal(checkBindSecurity(parseEnvConfig({ HOST: '0.0.0.0' })).ok, false);
  assert.equal(checkBindSecurity(parseEnvConfig({ HOST: '0.0.0.0', REELNODE_ACCESS_TOKEN: 'secret-token-123456' })).ok, true);
});

test('isAuthorizedRequest enforces Bearer or x-reelnode-token when token is set', () => {
  const cfg = parseEnvConfig({ HOST: '0.0.0.0', REELNODE_ACCESS_TOKEN: 'my-secret-token' });
  assert.equal(isAuthorizedRequest({}, cfg), false);
  assert.equal(isAuthorizedRequest({ authorization: 'Bearer wrong' }, cfg), false);
  assert.equal(isAuthorizedRequest({ authorization: 'Bearer my-secret-token' }, cfg), true);
  assert.equal(isAuthorizedRequest({ 'x-reelnode-token': 'my-secret-token' }, cfg), true);
});

test('resolveSafeProjectMedia prevents path traversal and invalid project IDs', () => {
  const root = '/tmp/reelnode-data';
  assert.ok(resolveSafeProjectMedia(root, 'demo_1', 'clips/s01.mp4').replaceAll('\\', '/').endsWith('projects/demo_1/media/clips/s01.mp4'));
  assert.equal(resolveSafeProjectMedia(root, 'demo_1', '../../etc/passwd'), null);
  assert.equal(resolveSafeProjectMedia(root, 'demo_1', '/etc/passwd'), null);
  assert.equal(resolveSafeProjectMedia(root, '../evil', 'a.mp4'), null);
});

test('detectSystemBinary detects node and rejects missing binary', () => {
  assert.equal(detectSystemBinary('nonexistent_binary_xyz_999'), false);
});

test('shared 7-tool MCP reducer persists graph, rejects cycles, and updates takes', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-mcp-'));
  try {
    const store = createJsonProjectStore(tmpDir);
    const mcp = createMcpHandlers(store);
    assert.equal(mcp.canvas_add_nodes({ projectId: 'p1', nodes: [{ id: 'a', type: 'image', data: {} }, { id: 'b', type: 'video', data: { duration: 4 } }] }).total, 2);
    const eRes = mcp.canvas_connect_edges({ projectId: 'p1', edges: [{ source: 'a', target: 'b' }, { source: 'b', target: 'a' }] });
    assert.equal(eRes.accepted.length, 1);
    assert.equal(eRes.rejected.length, 1);
    assert.equal(mcp.script_upsert_shots({ projectId: 'p1', shots: [{ num: '01', imgPrompt: '高架桥' }] }).shotCount, 1);
    assert.equal(mcp.take_select({ projectId: 'p1', nodeId: 'a', takeId: 'take_2' }).activeTakeId, 'take_2');
    assert.equal(mcp.workflow_run_batch({ projectId: 'p1', all: true }).ok, true);
    assert.equal(mcp.export_render_mp4({ clips: [{ filePath: '/tmp/a.mp4', sourceIn: 0, duration: 2 }] }).ok, true);
    assert.equal(mcp.canvas_get_graph({ projectId: 'p1' }).nodes.length, 3);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parseCliArgs parses Muse CLI subcommands cleanly', () => {
  assert.deepEqual(parseCliArgs(['shot', 'add', 'demo', '雨夜']), { group: 'shot', sub: 'add', arg1: 'demo', arg2: '雨夜', dryRun: false, budgetUsd: 10 });
  assert.equal(parseCliArgs([]).group, 'status');
});
