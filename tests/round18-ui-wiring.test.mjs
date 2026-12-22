import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const HTML_PATH = path.join(REPO_ROOT, 'reelnode-mvp.html');
const CSS_PATH = path.join(REPO_ROOT, 'studio-r18.css');
const JS_PATH = path.join(REPO_ROOT, 'studio-r18.js');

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
];

test('studio-r18.js and reelnode-mvp.html inline scripts parse cleanly with zero syntax errors', () => {
  const js = fs.readFileSync(JS_PATH, 'utf-8');
  assert.doesNotThrow(() => {
    new vm.Script(js, { filename: 'studio-r18.js' });
  });

  const css = fs.readFileSync(CSS_PATH, 'utf-8');
  assert.ok(css.trim().length > 200, 'studio-r18.css must be non-empty');
  assert.ok(css.includes('.r18-studio-drawer'), 'studio-r18.css missing drawer selector');

  const html = fs.readFileSync(HTML_PATH, 'utf-8');
  const scriptMatches = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
  assert.ok(scriptMatches.length >= 1, 'Expected at least 1 inline script block');
  for (let i = 0; i < scriptMatches.length; i += 1) {
    const code = scriptMatches[i][1];
    if (!code.trim()) continue;
    assert.doesNotThrow(() => {
      new vm.Script(code, { filename: `reelnode-mvp.html#script-${i}` });
    });
  }
});

test('reelnode-mvp.html references studio-r18.css & studio-r18.js and wires all R13-R17 endpoints', () => {
  const html = fs.readFileSync(HTML_PATH, 'utf-8');
  const js = fs.readFileSync(JS_PATH, 'utf-8');

  assert.ok(html.includes('href="./studio-r18.css"'), 'Missing studio-r18.css link tag');
  assert.ok(html.includes('src="./studio-r18.js"'), 'Missing studio-r18.js script tag');
  assert.ok(html.includes('id="r18StudioDrawer"'), 'Missing collapsible Studio Inspector drawer');
  assert.ok(html.includes('id="btnToggleStudioR18"'), 'Missing toggle button for Studio Inspector');
  assert.ok(html.includes('/api/events'), 'Missing SSE /api/events wiring in reelnode-mvp.html');

  for (const ep of REQUIRED_ENDPOINTS) {
    assert.ok(js.includes(ep), `Missing wired endpoint in studio-r18.js: ${ep}`);
  }
});

test('studio-r18.js preserves HTML escaping XSS guard and offline demo fallback', () => {
  const html = fs.readFileSync(HTML_PATH, 'utf-8');
  const js = fs.readFileSync(JS_PATH, 'utf-8');

  assert.ok(html.includes('function escapeHtml('), 'Missing escapeHtml helper in reelnode-mvp.html');
  assert.ok(js.includes('window.escapeHtml') && js.includes('esc('), 'studio-r18.js must escape dynamic values');
  assert.ok(js.includes('offlineMode'), 'Missing offline demo fallback state');
  assert.ok(js.includes('离线演示'), 'Missing offline demo indicator text');
  assert.doesNotMatch(js, /eval\(|new Function\(/, 'studio-r18.js must not use eval/new Function');
});

test('studio-r18.css, studio-r18.js, and reelnode-mvp.html contain zero banned literals', () => {
  const banned = [
    ['127', '0', '0', '1'].join('.'),
    ['muse', 'ai'].join('.'),
    ['metadata', 'google', 'internal'].join('.'),
    ['lib', 'tv'].join(''),
    ['lib', 'lib'].join(''),
  ];
  for (const [label, filePath] of [['studio-r18.css', CSS_PATH], ['studio-r18.js', JS_PATH], ['reelnode-mvp.html', HTML_PATH]]) {
    const lower = fs.readFileSync(filePath, 'utf-8').toLowerCase();
    for (const token of banned) {
      assert.equal(lower.includes(token.toLowerCase()), false, `Found banned literal ${token} in ${label}`);
    }
  }
});
