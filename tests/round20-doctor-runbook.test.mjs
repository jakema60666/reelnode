import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runDoctorChecks } from '../server/doctor.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BANNED_TOKENS = [
  ['127', '0', '0', '1'].join('.'),
  ['muse', 'ai'].join('.'),
  ['metadata', 'google', 'internal'].join('.'),
  ['lib', 'tv'].join(''),
  ['lib', 'lib'].join(''),
];
const BANNED_RE = new RegExp(BANNED_TOKENS.map((t) => t.replace(/\./g, '\\.')).join('|'), 'i');

test('runDoctorChecks returns structured pass/warn/fail checks including MCP count = 39', async (t) => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-doctor-'));
  t.after(() => fs.rmSync(tmpData, { recursive: true, force: true }));

  const res = await runDoctorChecks({
    repoRoot: REPO_ROOT,
    dataDir: tmpData,
    port: 0,
  });

  assert.equal(res.ok, true, JSON.stringify(res));
  assert.ok(res.summary.total >= 6);
  assert.equal(res.summary.fail, 0);

  const byId = Object.fromEntries(res.checks.map((c) => [c.id, c]));
  assert.equal(byId.node_version.status, 'pass');
  assert.equal(byId.data_dir.status, 'pass');
  assert.ok(['pass', 'warn'].includes(byId.media_toolchain.status));
  assert.equal(byId.server_port.status, 'pass');
  assert.equal(byId.companion_manifest.status, 'pass');
  assert.equal(byId.mcp_tools.status, 'pass');
  assert.match(byId.mcp_tools.detail, /loaded=39/);

  // Temp probe file should be cleaned up
  assert.deepEqual(fs.readdirSync(tmpData), []);

  // CLI exits 0 and prints summary
  const stdout = execFileSync(process.execPath, [path.join(REPO_ROOT, 'server', 'doctor.mjs')], {
    env: { ...process.env, DATA_DIR: tmpData, PORT: '0' },
    encoding: 'utf-8',
  });
  assert.match(stdout, /ReelNode Doctor Pre-Flight Check/);
  assert.match(stdout, /loaded=39/);
  assert.match(stdout, /Summary:/);
});

test('canvas/studio-r18.js parses cleanly and wires Round 19 MP4 render endpoints with escapeHtml', () => {
  const jsPath = path.join(REPO_ROOT, 'canvas/studio-r18.js');
  const src = fs.readFileSync(jsPath, 'utf-8');
  assert.doesNotThrow(() => new vm.Script(src, { filename: 'canvas/studio-r18.js' }));

  assert.ok(src.includes('/api/exports/render-plan'));
  assert.ok(src.includes('/api/exports/render-mp4'));
  assert.ok(src.includes('r18RenderPlanBtn'));
  assert.ok(src.includes('r18RenderMp4Btn'));
  assert.ok(src.includes('r18RenderRatio'));
  assert.ok(src.includes('r18RenderSubMode'));
  assert.ok(src.includes('escapeHtml'));
  assert.ok(src.includes('offline_demo'));
  assert.equal(BANNED_RE.test(src), false, 'canvas/studio-r18.js contains banned literal');
});

test('AGENT_RUNBOOK.md and AGENT_RUNBOOK.zh-CN.md sync 39 MCP tools, render_episode_mp4, and doctor with zero banned literals', () => {
  for (const name of ['AGENT_RUNBOOK.md', 'AGENT_RUNBOOK.zh-CN.md']) {
    const content = fs.readFileSync(path.join(REPO_ROOT, name), 'utf-8');
    assert.ok(content.includes('39'), `${name} should mention 39 MCP tools`);
    assert.ok(content.includes('render_episode_mp4'), `${name} should mention render_episode_mp4`);
    assert.ok(content.includes('render_plan_preview'), `${name} should mention render_plan_preview`);
    assert.ok(content.includes('server/doctor.mjs'), `${name} should mention server/doctor.mjs`);
    assert.ok(content.includes('http://<host>:8787'), `${name} should use http://<host>:8787 placeholder`);
    assert.equal(BANNED_RE.test(content), false, `${name} contains banned literal`);
  }
});
