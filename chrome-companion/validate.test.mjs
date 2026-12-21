import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  sanitizeInboxFilename,
  parseExpectedFilename,
  createPendingMapping,
  isExpiredMapping,
  consumeDownloadMapping,
  ONE_SHOT_TTL_MS,
  STORAGE_KEY,
} from './background.js';
import { validateStudioUrl, isAllowedTargetUrl } from './popup.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));

test('manifest.json enforces MV3 least-privilege permissions and host allowlist', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(DIR, 'manifest.json'), 'utf-8'));
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions.sort(), ['activeTab', 'clipboardWrite', 'downloads', 'storage']);

  for (const forbidden of ['cookies', 'webRequest', 'webRequestBlocking', '<all_urls>']) {
    assert.equal(manifest.permissions.includes(forbidden), false, `Forbidden permission: ${forbidden}`);
    assert.equal(manifest.host_permissions.includes(forbidden), false, `Forbidden host permission: ${forbidden}`);
  }

  assert.deepEqual(manifest.host_permissions, [
    'http://127.0.0.1/*',
    'http://localhost/*',
    'https://gemini.google.com/*',
    'https://labs.google/*',
  ]);
});

test('all extension scripts and html contain zero innerHTML/outerHTML/eval/new Function', () => {
  const files = ['popup.html', 'popup.js', 'content.js', 'background.js'];
  const banned = [/\binnerHTML\b/, /\bouterHTML\b/, /\bdocument\.write\b/, /\beval\s*\(/, /\bnew\s+Function\b/];
  for (const f of files) {
    const src = fs.readFileSync(path.join(DIR, f), 'utf-8');
    for (const re of banned) {
      assert.equal(re.test(src), false, `Banned pattern ${re} found in ${f}`);
    }
  }
});

test('background filename sanitizer enforces allowlist, blocks traversal and Windows reserved names', () => {
  const ok = sanitizeInboxFilename({ nodeId: 'n_shot1', jobId: 'wb_123_abc', ext: '.PNG' });
  assert.equal(ok.ok, true);
  assert.equal(ok.filename, 'reelnode-inbox/n_shot1__wb_123_abc.png');

  assert.equal(sanitizeInboxFilename({ nodeId: '../evil', jobId: 'wb_1', ext: 'png' }).ok, false);
  assert.equal(sanitizeInboxFilename({ nodeId: 'n1', jobId: 'a/b', ext: 'mp4' }).ok, false);
  assert.equal(sanitizeInboxFilename({ nodeId: 'n1', jobId: 'a\\b', ext: 'mp4' }).ok, false);
  assert.equal(sanitizeInboxFilename({ nodeId: 'CON', jobId: 'wb_1', ext: 'png' }).ok, false);
  assert.equal(sanitizeInboxFilename({ nodeId: 'nul', jobId: 'wb_1', ext: 'png' }).ok, false);
  assert.equal(sanitizeInboxFilename({ nodeId: 'n1', jobId: 'wb_1', ext: 'exe' }).ok, false);
  assert.equal(sanitizeInboxFilename({ nodeId: 'n1', jobId: 'wb_1', ext: 'html' }).ok, false);

  const parsed = parseExpectedFilename('img_01__wb_999.mp4');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.filename, 'reelnode-inbox/img_01__wb_999.mp4');
  assert.equal(parseExpectedFilename('../evil__wb_999.mp4').ok, false);
});

test('one-shot download mapping expires after 10 minutes and clears after single use', async () => {
  const t0 = 1_700_000_000_000;
  const created = createPendingMapping({ nodeId: 'n1', jobId: 'wb_1', ext: 'webp' }, t0);
  assert.equal(created.ok, true);
  assert.equal(created.mapping.expiresAt - t0, ONE_SHOT_TTL_MS);
  assert.equal(isExpiredMapping(created.mapping, t0 + ONE_SHOT_TTL_MS - 1), false);
  assert.equal(isExpiredMapping(created.mapping, t0 + ONE_SHOT_TTL_MS), true);

  // Mock chrome.storage.local
  const store = { [STORAGE_KEY]: created.mapping };
  const area = {
    async get(key) { return { [key]: store[key] }; },
    async remove(key) { delete store[key]; },
  };
  const first = await consumeDownloadMapping(area, t0 + 1000);
  assert.equal(first, 'reelnode-inbox/n1__wb_1.webp');
  assert.equal(store[STORAGE_KEY], undefined);
  const second = await consumeDownloadMapping(area, t0 + 2000);
  assert.equal(second, null);

  // Expired mapping returns null and cleans up storage
  store[STORAGE_KEY] = created.mapping;
  const expired = await consumeDownloadMapping(area, t0 + ONE_SHOT_TTL_MS + 5);
  assert.equal(expired, null);
  assert.equal(store[STORAGE_KEY], undefined);
});

test('popup URL validators allow loopback Studio URLs and approved Gemini/Flow origins only', () => {
  assert.equal(validateStudioUrl('http://127.0.0.1:8787').ok, true);
  assert.equal(validateStudioUrl('http://localhost:9000/').origin, 'http://localhost:9000');
  assert.equal(validateStudioUrl('https://evil.example.com:8787').ok, false);
  assert.equal(validateStudioUrl('http://127.0.0.1@evil.com:8787').ok, false);
  assert.equal(validateStudioUrl('file:///etc/passwd').ok, false);

  assert.equal(isAllowedTargetUrl('https://gemini.google.com/u/0/app'), true);
  assert.equal(isAllowedTargetUrl('https://labs.google/fx/tools/flow?authuser=1'), true);
  assert.equal(isAllowedTargetUrl('http://gemini.google.com/app'), false);
  assert.equal(isAllowedTargetUrl('https://evil.example.com/'), false);
});
