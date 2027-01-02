import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const js = fs.readFileSync(path.join(root, 'canvas/mvp-dual-compare.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'canvas/mvp-dual-compare.css'), 'utf8');

function loadApi() {
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(js, sandbox);
  return sandbox.window.ReelNodeDualCompare;
}

test('r123: exposes window.ReelNodeDualCompare { open, close } contract', () => {
  assert.match(js, /window\.ReelNodeDualCompare\s*=/);
  const api = loadApi();
  assert.equal(typeof api.open, 'function');
  assert.equal(typeof api.close, 'function');
  // No document in this realm: open fails closed, close is a safe no-op.
  assert.equal(api.open({ currentUrl: 'a.mp4', previousUrl: 'b.mp4' }), false);
  assert.equal(api.close(), undefined);
});

test('r123: open accepts { currentUrl, previousUrl, cuts, segments }', () => {
  for (const key of ['currentUrl', 'previousUrl', 'cuts', 'segments']) {
    assert.ok(js.includes(key), `missing option: ${key}`);
  }
  assert.match(js, /normalizeCuts\(opts\.cuts\)/);
  assert.match(js, /normalizeSegments\(opts\.segments\)/);
});

test('r123: side-by-side players with synced play/pause/seek and drift correction', () => {
  assert.match(js, /data-dc-video="current"/);
  assert.match(js, /data-dc-video="previous"/);
  assert.match(js, /function playBoth\(\)/);
  assert.match(js, /function pauseBoth\(\)/);
  assert.match(js, /function seekBoth\(/);
  assert.match(js, /DRIFT_TOLERANCE_SEC/);
  assert.match(js, /syncDrift\(\)/);
  assert.match(css, /\.dc-stage\s*\{[^}]*grid-template-columns:\s*1fr 1fr/);
});

test('r123: cut-point jump and segment-difference list seek both players', () => {
  assert.match(js, /data-dc-cut/);
  assert.match(js, /seekBoth\(cut\.time\)/);
  assert.match(js, /data-dc-segment/);
  assert.match(js, /seekBoth\(seg\.start\)/);
  assert.ok(js.includes('切点跳转'));
  assert.ok(js.includes('段差异'));
  assert.ok(js.includes('无切点数据'));
  assert.ok(js.includes('无段差异数据'));
});

test('r123: listen-to-one-side mute switch is exclusive', () => {
  for (const label of ['听当前版', '听上一版', '都静音']) {
    assert.ok(js.includes(label), `missing listen label: ${label}`);
  }
  assert.match(js, /currentVideo\.muted = listenSide !== 'current'/);
  assert.match(js, /previousVideo\.muted = listenSide !== 'previous'/);
  assert.match(js, /aria-pressed/);
});

test('r123: evidence-only copy, no approval affordance', () => {
  assert.ok(js.includes('仅供对比取证，不构成批准或通过结论'));
  assert.ok(js.includes('审片批准仍由用户本人决定'));
  assert.doesNotMatch(js, /<button[^>]*>\s*(批准|通过|approve)/i);
  assert.doesNotMatch(js, /data-dc-(approve|pass|accept)/i);
});

test('r123: CSP-safe — addEventListener only, no inline handlers or style attributes', () => {
  assert.match(js, /addEventListener\('click'/);
  assert.match(js, /addEventListener\('input'/);
  assert.match(js, /addEventListener\('keydown'/);
  assert.doesNotMatch(js, /\son[a-z]+\s*=/i, 'inline event handler attribute or .on* assignment found');
  assert.doesNotMatch(js, /style\s*=/, 'inline style attribute found');
  assert.doesNotMatch(js, /\.style\b/, 'direct style manipulation found; presentation belongs in the CSS file');
  assert.doesNotMatch(css, /expression\s*\(|javascript:/i);
  for (const cls of ['.dc-overlay', '.dc-panel', '.dc-video', '.dc-controls', '.dc-cut', '.dc-segment', '.dc-listen-btn.is-active']) {
    assert.ok(css.includes(cls), `missing CSS class: ${cls}`);
  }
});

test('r123: XSS escaping and video URL scheme check', () => {
  const api = loadApi();
  assert.equal(
    api.escapeHtml('<img src=x onerror="alert(1)">\'&'),
    '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&#39;&amp;'
  );
  // Every caller-supplied string interpolated into innerHTML goes through escapeHtml.
  assert.match(js, /escapeHtml\(title\)/);
  assert.match(js, /escapeHtml\(cut\.label\)/);
  assert.match(js, /escapeHtml\(seg\.label\)/);
  assert.match(js, /escapeHtml\(seg\.note\)/);

  assert.equal(api._safeVideoUrl('javascript:alert(1)'), '');
  assert.equal(api._safeVideoUrl('JaVaScRiPt:alert(1)'), '');
  assert.equal(api._safeVideoUrl('data:text/html;base64,PHNjcmlwdD4='), '');
  assert.equal(api._safeVideoUrl('vbscript:msgbox'), '');
  assert.equal(api._safeVideoUrl('https://example.com/a.mp4'), 'https://example.com/a.mp4');
  assert.equal(api._safeVideoUrl('blob:https://example.com/id'), 'blob:https://example.com/id');
  assert.equal(api._safeVideoUrl('/media/current.mp4'), '/media/current.mp4');
  assert.equal(api._safeVideoUrl(''), '');
  assert.equal(api._safeVideoUrl(null), '');
});

test('r123: normalizeCuts sorts, dedupes and drops invalid entries', () => {
  const api = loadApi();
  const cuts = api._normalizeCuts([
    12.5,
    { time: 3, label: '开场' },
    { at: 12.5, label: '重复' },
    -1,
    'nope',
    null,
    { seconds: 7.25 },
  ]);
  // vm-realm objects: compare through JSON to avoid prototype mismatch.
  assert.deepEqual(JSON.parse(JSON.stringify(cuts)), [
    { time: 3, label: '开场' },
    { time: 7.25, label: '' },
    { time: 12.5, label: '' },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(api._normalizeCuts(undefined))), []);
});

test('r123: normalizeSegments computes duration delta from flexible shapes', () => {
  const api = loadApi();
  const segs = api._normalizeSegments([
    { id: 'SEG1', label: '钩子', start: 0, end: 4.5, previousDuration: 6, note: '收紧' },
    { name: '对峙', startSec: 4.5, currentDuration: 8, prevDuration: 8 },
    'junk',
  ]);
  assert.equal(segs.length, 2);
  assert.equal(segs[0].currentDuration, 4.5);
  assert.equal(segs[0].delta, -1.5);
  assert.equal(segs[0].note, '收紧');
  assert.equal(segs[1].delta, 0);

  const paired = api._normalizeSegments({
    current: [{ label: 'A', start: 0, duration: 5 }],
    previous: [{ label: 'A', duration: 4 }],
  });
  assert.equal(paired.length, 1);
  assert.equal(paired[0].delta, 1);

  assert.equal(api._formatTime(65.25), '01:05.2');
  assert.equal(api._formatTime(null), '--:--');
});
