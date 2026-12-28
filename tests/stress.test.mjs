import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { topoSortLayers, alignNodes, serializeClipboard, remapClipboardPaste } from '../src/core/graphEngine.js';
import { parseSrt, validateOmniRefSlots } from '../src/core/studioFeatures.js';
import { validateMaskPayload } from '../src/lib/round2Features.js';
import { assertSafeSegment, assertSafeOutboundUrl } from '../server/securityR2.mjs';
import { buildAudioFilterComplex } from '../server/audioGraph.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_ENTRY = path.join(REPO_ROOT, 'server', 'index.mjs');
const CLI_ENTRY = path.join(REPO_ROOT, 'bin', 'reelnode-cli.mjs');

test('Real FFmpeg + ffprobe E2E MP4 export with sidechaincompress ducking, afade, concat, and CJK SRT burn-in', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-sandbox-e2e-'));
  try {
    const c1 = path.join(work, 'clip1.mp4');
    const c2 = path.join(work, 'clip2.mp4');
    const dlg = path.join(work, 'dialogue.wav');
    const bgm = path.join(work, 'bgm.wav');
    const srt = path.join(work, 'sub.srt');
    const out = path.join(work, 'final.mp4');

    // Generate synthetic media using lavfi
    assert.equal(spawnSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=640x360:rate=24', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', c1], { stdio: 'ignore' }).status, 0);
    assert.equal(spawnSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=640x360:rate=24', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', c2], { stdio: 'ignore' }).status, 0);
    assert.equal(spawnSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-ar', '24000', dlg], { stdio: 'ignore' }).status, 0);
    assert.equal(spawnSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=4', '-ar', '24000', bgm], { stdio: 'ignore' }).status, 0);
    fs.writeFileSync(srt, '1\n00:00:00,000 --> 00:00:02,000\n赛博雨夜 · 追击开始\n\n2\n00:00:02,000 --> 00:00:04,000\n加密已解除\n', 'utf-8');

    const audioGraph = buildAudioFilterComplex({
      hasDialogue: true,
      hasBgm: true,
      bgmVolume: 0.6,
      fadeInSec: 0.3,
      fadeOutSec: 0.5,
      totalDurationSec: 4,
      srtPath: 'sub.srt',
    });

    // Build combined video concat + subtitle + audio ducking graph (input 0=dlg, 1=bgm, 2=c1, 3=c2)
    const videoFilter = `[2:v][3:v]concat=n=2:v=1:a=0,subtitles='sub.srt'[outv]`;
    const audioFilter = audioGraph.filterComplex.replace(`;${audioGraph.subtitleFilter}`, '');
    const combined = `${videoFilter};${audioFilter}`;

    const ff = spawnSync('ffmpeg', [
      '-y', '-i', dlg, '-i', bgm, '-i', c1, '-i', c2,
      '-filter_complex', combined,
      '-map', '[outv]', '-map', '[outa]',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k',
      '-shortest', out,
    ], { cwd: work, encoding: 'utf-8' });
    assert.equal(ff.status, 0, `FFmpeg failed: ${ff.stderr}`);
    assert.ok(fs.statSync(out).size > 1000);

    const probe = spawnSync('ffprobe', [
      '-v', 'error',
      '-show_entries', 'stream=codec_type,codec_name:format=duration,size',
      '-of', 'json',
      out,
    ], { encoding: 'utf-8' });
    assert.equal(probe.status, 0);
    const meta = JSON.parse(probe.stdout);
    const vStream = meta.streams.find((s) => s.codec_type === 'video');
    const aStream = meta.streams.find((s) => s.codec_type === 'audio');
    assert.equal(vStream?.codec_name, 'h264');
    assert.equal(aStream?.codec_name, 'aac');
    const dur = Number(meta.format.duration);
    assert.ok(dur >= 3.5 && dur <= 4.5, `Unexpected duration: ${dur}`);
    console.log(`[E2E FFmpeg] OK size=${meta.format.size}B duration=${dur.toFixed(2)}s video=${vStream.codec_name} audio=${aStream.codec_name}`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test('200-node DAG stress: topo sort, align, clipboard clone, latency check', () => {
  const t0 = performance.now();
  const nodes = Array.from({ length: 200 }, (_, i) => ({
    id: `n_${i}`, type: i % 2 === 0 ? 'image' : 'video', x: (i % 10) * 300, y: Math.floor(i / 10) * 200, position: { x: (i % 10) * 300, y: Math.floor(i / 10) * 200 }, width: 260,
  }));
  const edges = Array.from({ length: 199 }, (_, i) => ({ id: `e_${i}`, source: `n_${i}`, target: `n_${i + 1}` }));
  const sorted = topoSortLayers(nodes, edges);
  assert.equal(sorted.ok, true);
  assert.equal(sorted.layers.length, 200);
  const aligned = alignNodes(nodes, 'left');
  assert.ok(aligned.every((n) => n.x === 0));
  const raw = serializeClipboard(nodes, edges, nodes.map((n) => n.id));
  let seq = 0;
  const cloned = remapClipboardPaste(raw, 40, 40, (p) => `${p}_c_${++seq}`);
  assert.equal(cloned.ok, true);
  assert.equal(cloned.newNodes.length, 200);
  assert.equal(cloned.newEdges.length, 199);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 1000, `200-node stress took too long: ${elapsed}ms`);
  console.log(`[Stress 200-node] OK elapsed=${elapsed.toFixed(1)}ms`);
});

test('20 concurrent writers race against live server: zero corruption, expected 409s', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-race-'));
  const token = 'race-secret-tok';
  const proc = spawn(process.execPath, [SERVER_ENTRY], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', DATA_DIR: tmpDir, REELNODE_ACCESS_TOKEN: token },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    const baseUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout')), 30000);
      proc.stdout.on('data', (c) => {
        const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(String(c));
        if (m) { clearTimeout(timer); resolve(`http://127.0.0.1:${m[1]}`); }
      });
    });

    // 10 racing PUTs all asserting If-Match: "rev-0" -> exactly 1 should succeed, 9 should get 409
    const puts = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      fetch(`${baseUrl}/api/projects/race1`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'If-Match': '"rev-0"' },
        body: JSON.stringify({ writer: i, nodes: [], edges: [] }),
      })
    ));
    const okCount = puts.filter((r) => r.status === 200).length;
    const conflictCount = puts.filter((r) => r.status === 409).length;
    assert.equal(okCount, 1);
    assert.equal(conflictCount, 9);

    // 10 concurrent MCP mutations -> all serialized cleanly by .lock
    const mcps = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool: 'canvas_add_nodes', params: { projectId: 'race1', nodes: [{ id: `m_${i}`, type: 'image', data: {} }] } }),
      })
    ));
    assert.ok(mcps.every((r) => r.status === 200));
    const finalProj = await fetch(`${baseUrl}/api/projects/race1`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json());
    assert.equal(finalProj.nodes.length, 10);
    console.log(`[Race 20 writers] OK PUT 200=${okCount} 409=${conflictCount} MCP nodes=${finalProj.nodes.length}`);
  } finally {
    proc.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Adversarial fuzz: safe segments, SSRF URLs, SRT parser, mask validator, audio graph', () => {
  const nasty = ['', '   ', '🚀中文', "a'b:c[d]", '%252e%252e', 'a\0b', '../etc/passwd', 'CON', 'NUL.txt', 'LPT1', 'a.', 'x'.repeat(300)];
  for (const s of nasty) {
    // Must never throw
    const segRes = assertSafeSegment(s);
    assert.equal(typeof segRes.ok, 'boolean');
    const urlRes = assertSafeOutboundUrl(s);
    assert.equal(typeof urlRes.ok, 'boolean');
    const srtRes = parseSrt(s);
    assert.ok(Array.isArray(srtRes));
    const fgRes = buildAudioFilterComplex({ srtPath: s, fadeOutSec: -999, totalDurationSec: -5 });
    assert.ok(fgRes.fadeOutStart >= 0);
  }
  assert.equal(validateMaskPayload({ featherPx: -1, strokes: [[0, 0]] }).ok, false);
  assert.equal(validateMaskPayload({ featherPx: 999, strokes: [[0, 0]] }).ok, false);
  assert.equal(validateOmniRefSlots(['1', '2', '3', '4', '5'], '6').ok, false);
});

test('Full headless Muse CLI E2E flow against temp DATA_DIR', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-cli-e2e-'));
  const run = (args) => {
    const r = spawnSync(process.execPath, [CLI_ENTRY, ...args], { env: { ...process.env, DATA_DIR: tmpDir }, encoding: 'utf-8' });
    assert.equal(r.status, 0, `CLI failed (${args.join(' ')}): ${r.stderr}`);
    return JSON.parse(r.stdout);
  };
  try {
    assert.equal(run(['status']).ok, true);
    assert.equal(run(['project', 'create', 'film1']).projectId, 'film1');
    assert.equal(run(['shot', 'add', 'film1', '雨夜霓虹追逐']).shotCount, 1);
    assert.equal(run(['graph', 'get', 'film1']).nodes.length, 1);
    assert.equal(run(['cost', 'estimate', 'film1']).ok, true);
    const pipe = run(['run-pipeline', 'film1', '--dry-run', '--budget', '10']);
    assert.equal(pipe.ok, true);
    assert.equal(pipe.paidCalls, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
