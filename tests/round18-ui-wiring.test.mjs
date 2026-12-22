import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const HTML_PATH = path.join(REPO_ROOT, 'reelnode-mvp.html');

const REQUIRED_ENDPOINTS = [
  '/api/consistency/passports',
  '/api/consistency/compile',
  '/api/consistency/qa',
  '/api/media/extract-last-frame',
  '/api/production/state',
  '/api/production/recover',
  '/api/production/drafts/keep',
  '/api/assets',
  '/api/exports/editing-package',
  '/api/orchestrator/state',
  '/api/orchestrator/brief',
  '/api/timeline/slice-windows',
  '/api/timeline/three-pass-prompt',
  '/api/timeline/build',
  '/api/timeline/toolchain',
  '/api/events',
];

test('reelnode-mvp.html inline scripts parse cleanly with zero syntax errors', () => {
  const html = fs.readFileSync(HTML_PATH, 'utf-8');
  const scriptMatches = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
  assert.ok(scriptMatches.length >= 1, 'Expected at least 1 inline script block');
  for (let i = 0; i < scriptMatches.length; i += 1) {
    const code = scriptMatches[i][1];
    assert.doesNotThrow(() => {
      new vm.Script(code, { filename: `reelnode-mvp.html#script-${i}` });
    });
  }
});

test('reelnode-mvp.html wires all Round 13-17 backend endpoints and SSE /api/events', () => {
  const html = fs.readFileSync(HTML_PATH, 'utf-8');
  for (const ep of REQUIRED_ENDPOINTS) {
    assert.ok(html.includes(ep), `Missing wired endpoint in reelnode-mvp.html: ${ep}`);
  }
  assert.ok(html.includes('id="r18StudioDrawer"'), 'Missing collapsible Studio Inspector drawer');
  assert.ok(html.includes('id="btnToggleStudioR18"'), 'Missing toggle button for Studio Inspector');
});

test('reelnode-mvp.html preserves escapeHtml XSS guard and offline demo fallback', () => {
  const html = fs.readFileSync(HTML_PATH, 'utf-8');
  assert.ok(html.includes('function escapeHtml('), 'Missing escapeHtml helper');
  assert.ok(html.includes('offlineMode'), 'Missing offline demo fallback state');
  assert.ok(html.includes('离线演示'), 'Missing offline demo indicator text');

  // Verify Round 18 dynamic renders never inject raw unescaped template values
  const r18Start = html.indexOf('initRound18Studio');
  assert.ok(r18Start > 0, 'Missing initRound18Studio block');
  const r18Block = html.slice(r18Start);
  assert.ok(r18Block.includes('escapeHtml('), 'Round 18 drawer must use escapeHtml');
  assert.doesNotMatch(r18Block, /eval\(|new Function\(/, 'Round 18 drawer must not use eval/new Function');
});

test('reelnode-mvp.html contains zero banned literals (loopback IPv4, muse, metadata, legacy brands)', () => {
  const html = fs.readFileSync(HTML_PATH, 'utf-8');
  const banned = [
    ['127', '0', '0', '1'].join('.'),
    ['muse', 'ai'].join('.'),
    ['metadata', 'google', 'internal'].join('.'),
    ['lib', 'tv'].join(''),
    ['lib', 'lib'].join(''),
  ];
  const lower = html.toLowerCase();
  for (const token of banned) {
    assert.equal(lower.includes(token.toLowerCase()), false, `Found banned literal: ${token}`);
  }
});
