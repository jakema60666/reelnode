import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertSafeSegment,
  resolveSafeMediaRealpath,
  assertSafeOutboundUrl,
  isBlockedIp,
  shouldAttachGeminiKey,
  verifyTokenSha256,
  escapeSrtPathForFfmpeg,
  RingBuffer64K,
} from '../server/securityR2.mjs';
import { writeWithOptimisticLock, withProjectLock } from '../server/concurrency.mjs';
import { GraphEventBus, applyIncomingEvent } from '../server/events.mjs';
import { buildAudioFilterComplex } from '../server/audioGraph.mjs';
import { resolveVideoAdapter, estimateVideoAdapterCost } from '../server/videoRegistry.mjs';
import { runHeadlessPipeline } from '../server/pipeline.mjs';
import {
  computeOutpaintGeometry,
  validateMaskPayload,
  buildOrbitMatrix,
  sanitizeTemplateExport,
} from '../src/lib/round2Features.js';

test('SSRF guards block loopback, RFC1918, metadata, and IPv4-mapped IPv6', () => {
  assert.equal(isBlockedIp('127.0.0.1'), true);
  assert.equal(isBlockedIp('::ffff:127.0.0.1'), true);
  assert.equal(isBlockedIp('10.0.0.1'), true);
  assert.equal(isBlockedIp('172.16.5.1'), true);
  assert.equal(isBlockedIp('192.168.1.10'), true);
  assert.equal(isBlockedIp('169.254.169.254'), true);
  assert.equal(isBlockedIp('8.8.8.8'), false);
  assert.equal(assertSafeOutboundUrl('http://metadata.google.internal/computeMetadata').ok, false);
  assert.equal(assertSafeOutboundUrl('https://127.0.0.1:8080/api').ok, false);
  assert.equal(assertSafeOutboundUrl('https://generativelanguage.googleapis.com/v1beta').ok, true);
});

test('shouldAttachGeminiKey only attaches server key to allowed Google hosts', () => {
  assert.equal(shouldAttachGeminiKey('https://generativelanguage.googleapis.com/v1beta/models'), true);
  assert.equal(shouldAttachGeminiKey('https://evil.example.com/steal'), false);
  assert.equal(shouldAttachGeminiKey('https://my-proxy.internal.example/v1', ['my-proxy.internal.example']), true);
});

test('assertSafeSegment rejects double-encoding, null bytes, dot-dot, trailing dot, and Windows reserved names', () => {
  assert.equal(assertSafeSegment('shot_01.mp4').ok, true);
  assert.equal(assertSafeSegment('%252e%252e').ok, false);
  assert.equal(assertSafeSegment('CON').ok, false);
  assert.equal(assertSafeSegment('nul.mp4').ok, false);
  assert.equal(assertSafeSegment('COM1').ok, false);
  assert.equal(assertSafeSegment('bad.').ok, false);
  assert.equal(assertSafeSegment('a/b').ok, false);
});

test('resolveSafeMediaRealpath blocks symlink escapes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-sym-'));
  const mediaDir = path.join(root, 'projects', 'p1', 'media');
  const outsideFile = path.join(root, 'secret.txt');
  fs.mkdirSync(mediaDir, { recursive: true });
  fs.writeFileSync(outsideFile, 'secret');
  const linkPath = path.join(mediaDir, 'escape.txt');
  fs.symlinkSync(outsideFile, linkPath);
  try {
    assert.equal(resolveSafeMediaRealpath(root, 'p1', 'escape.txt').ok, false);
    const okFile = path.join(mediaDir, 'ok.mp4');
    fs.writeFileSync(okFile, 'ok');
    assert.equal(resolveSafeMediaRealpath(root, 'p1', 'ok.mp4').ok, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('SHA-256 constant-time token check and RingBuffer64K cap', () => {
  assert.equal(verifyTokenSha256('abc', 'abc'), true);
  assert.equal(verifyTokenSha256('abc', 'abcd'), false);
  const rb = new RingBuffer64K(16);
  rb.append('12345678901234567890');
  assert.equal(rb.toString().length, 16);
});

test('optimistic lock returns 409 on stale revision and lockfile serializes writes', async () => {
  let stored = { revision: 1, nodes: [] };
  const store = { get: () => stored, save: (_id, d) => { stored = d; } };
  assert.equal(writeWithOptimisticLock(store, 'p1', { nodes: [1] }, 0).status, 409);
  const ok = writeWithOptimisticLock(store, 'p1', { nodes: [1] }, 1);
  assert.equal(ok.status, 200);
  assert.equal(ok.revision, 2);

  const lockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-lock-'));
  try {
    const out = await withProjectLock(lockDir, 'p1', async () => 42);
    assert.equal(out, 42);
  } finally {
    fs.rmSync(lockDir, { recursive: true, force: true });
  }
});

test('SSE GraphEventBus tracks monotonic graphRevision, ignores echoes, and resyncs out-of-order', () => {
  const bus = new GraphEventBus();
  const ev = bus.emit('p1', { op: 'add' }, 'c1');
  assert.equal(ev.graphRevision, 1);
  assert.equal(applyIncomingEvent(0, 'c1', ev).action, 'ignore_echo');
  assert.equal(applyIncomingEvent(0, 'c2', ev).action, 'apply_patch');
  assert.equal(applyIncomingEvent(0, 'c2', { ...ev, graphRevision: 5 }).action, 'resync_snapshot');
});

test('buildAudioFilterComplex builds sidechain ducking, clamps afade, and escapes srt path', () => {
  const out = buildAudioFilterComplex({ hasDialogue: true, hasBgm: true, fadeOutSec: 99, totalDurationSec: 5, srtPath: "C:\\subs\\a:b'c.srt" });
  assert.ok(out.filterComplex.includes('sidechaincompress'));
  assert.equal(out.fadeOutStart, 0);
  assert.ok(escapeSrtPathForFfmpeg("a:b'c").includes('\\:'));
});

test('video adapter registry reports MISSING_ENV and estimates linear cost', () => {
  assert.equal(resolveVideoAdapter('kling-3.0', {}, false).error, 'MISSING_ENV:KLING_API_KEY');
  assert.equal(resolveVideoAdapter('kling-3.0', { KLING_API_KEY: 'x' }, false).ok, true);
  assert.equal(estimateVideoAdapterCost('gemini-omni-flash-flow', 10, '720p'), 1.2);
});

test('headless run-pipeline supports --dry-run (0 paid calls), resume skip, and budget halt', async () => {
  const proj = {
    nodes: [
      { id: 'v1', type: 'video', data: { status: 'done', model: 'veo-3.1-generate-preview', duration: 5 } },
      { id: 'v2', type: 'video', data: { status: 'pending', model: 'gemini-omni-flash-flow', duration: 5 } },
    ],
  };
  const dry = await runHeadlessPipeline(proj, { dryRun: true, budgetUsd: 10 });
  assert.equal(dry.ok, true);
  assert.equal(dry.paidCalls, 0);
  assert.deepEqual(dry.skipped, ['v1']);
  const halted = await runHeadlessPipeline(proj, { dryRun: false, budgetUsd: 0.1 });
  assert.equal(halted.ok, false);
  assert.equal(halted.reason, 'BUDGET_EXCEEDED');
});

test('outpaint geometry, mask validator, orbit matrix, and template sanitizer', () => {
  const geo = computeOutpaintGeometry(1000, 1000, '16:9', 'center');
  assert.ok(geo.outW > 1000);
  assert.equal(geo.padLeft + geo.padRight, geo.outW - 1000);
  assert.equal(validateMaskPayload({ featherPx: 40, strokes: [[0, 0]] }).ok, false);
  assert.equal(validateMaskPayload({ featherPx: 12, strokes: [[0, 0]] }).ok, true);
  const mat = buildOrbitMatrix('orbit8', ['a0', 'a90', 'a180']);
  assert.equal(mat.count, 3);
  const clean = sanitizeTemplateExport({
    apiKey: 'AIzaSecret123456789012345',
    REELNODE_ACCESS_TOKEN: 'tok',
    prompt: 'hello AIzaSecret123456789012345',
    localPath: '/Users/alice/video.mp4',
    img: 'data:image/png;base64,AAAA',
  });
  assert.equal(clean.apiKey, undefined);
  assert.equal(clean.REELNODE_ACCESS_TOKEN, undefined);
  assert.equal(clean.localPath, '');
  assert.equal(clean.img, '');
  assert.ok(!clean.prompt.includes('AIza'));
});
