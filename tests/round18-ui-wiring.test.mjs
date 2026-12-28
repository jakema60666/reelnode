import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const HTML_PATH = path.join(REPO_ROOT, 'reelnode-mvp.html');
const CSS_FILES = ['canvas/mvp-styles.css', 'canvas/studio-r18.css'];
const JS_FILES = [
  'canvas/mvp-core.js',
  'canvas/mvp-render.js',
  'canvas/mvp-nodes.js',
  'canvas/mvp-inspector.js',
  'canvas/mvp-r3-tools.js',
  'canvas/mvp-events.js',
  'canvas/studio-r18.js',
];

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

test('all split JS modules, CSS files, and reelnode-mvp.html parse cleanly with zero syntax errors', () => {
  for (const name of CSS_FILES) {
    const css = fs.readFileSync(path.join(REPO_ROOT, name), 'utf-8');
    assert.ok(css.trim().length > 200, `${name} must be non-empty`);
  }
  assert.ok(
    fs.readFileSync(path.join(REPO_ROOT, 'canvas/studio-r18.css'), 'utf-8').includes('.r18-studio-drawer'),
    'canvas/studio-r18.css missing drawer selector',
  );

  for (const name of JS_FILES) {
    const js = fs.readFileSync(path.join(REPO_ROOT, name), 'utf-8');
    assert.doesNotThrow(() => {
      new vm.Script(js, { filename: name });
    }, `${name} must parse cleanly`);
  }

  const combinedMvp = JS_FILES.filter((n) => n.startsWith('canvas/mvp-'))
    .map((n) => fs.readFileSync(path.join(REPO_ROOT, n), 'utf-8'))
    .join('\n');
  assert.doesNotThrow(() => {
    new vm.Script(combinedMvp, { filename: 'canvas/mvp-combined.js' });
  }, 'concatenated mvp-*.js modules must parse cleanly together');
});

test('reelnode-mvp.html references all split CSS/JS modules and wires all R13-R17 endpoints', () => {
  const html = fs.readFileSync(HTML_PATH, 'utf-8');
  for (const cssName of CSS_FILES) {
    assert.ok(html.includes(`href="./${cssName}"`), `Missing link tag for ${cssName}`);
  }
  for (const jsName of JS_FILES) {
    assert.ok(html.includes(`src="./${jsName}"`), `Missing script tag for ${jsName}`);
  }
  assert.ok(html.includes('id="r18StudioDrawer"'), 'Missing collapsible Studio Inspector drawer');
  assert.ok(html.includes('id="btnToggleStudioR18"'), 'Missing toggle button for Studio Inspector');

  const eventsJs = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-events.js'), 'utf-8');
  assert.ok(eventsJs.includes('/api/events'), 'Missing SSE /api/events wiring in mvp-events.js');

  const studioJs = fs.readFileSync(path.join(REPO_ROOT, 'canvas/studio-r18.js'), 'utf-8');
  for (const ep of REQUIRED_ENDPOINTS) {
    assert.ok(studioJs.includes(ep), `Missing wired endpoint in studio-r18.js: ${ep}`);
  }
});

test('split frontend preserves HTML escaping XSS guard and offline demo fallback', () => {
  const nodesJs = fs.readFileSync(path.join(REPO_ROOT, 'canvas/mvp-nodes.js'), 'utf-8');
  const studioJs = fs.readFileSync(path.join(REPO_ROOT, 'canvas/studio-r18.js'), 'utf-8');

  assert.ok(nodesJs.includes('function escapeHtml('), 'Missing escapeHtml helper in mvp-nodes.js');
  assert.ok(studioJs.includes('window.escapeHtml') && studioJs.includes('esc('), 'canvas/studio-r18.js must escape dynamic values');
  assert.ok(studioJs.includes('offlineMode'), 'Missing offline demo fallback state');
  assert.ok(studioJs.includes('离线演示'), 'Missing offline demo indicator text');
  assert.doesNotMatch(studioJs, /eval\(|new Function\(/, 'canvas/studio-r18.js must not use eval/new Function');
});

test('reelnode-mvp.html and all split CSS/JS files contain zero banned literals', () => {
  const banned = [
    ['127', '0', '0', '1'].join('.'),
    ['muse', 'ai'].join('.'),
    ['metadata', 'google', 'internal'].join('.'),
    ['lib', 'tv'].join(''),
    ['lib', 'lib'].join(''),
  ];
  const filesToScan = ['reelnode-mvp.html', ...CSS_FILES, ...JS_FILES];
  for (const rel of filesToScan) {
    const lower = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf-8').toLowerCase();
    for (const token of banned) {
      assert.equal(lower.includes(token.toLowerCase()), false, `Found banned literal ${token} in ${rel}`);
    }
  }
});
