import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createEmptyTimeline, addClip } from '../src/core/timelineEditor.js';
import { buildTimelineFfmpegCommand } from '../server/timelineExport.mjs';
import { handleOrderRoutes } from '../server/routes/orderRoutes.mjs';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r124-')); }
function makeClip(dir, name, color, freq) {
  const out = path.join(dir, name);
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=180x320:r=24:d=2`, '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=2`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-y', out]);
  return out;
}
function timelineWith(dir) {
  const a = makeClip(dir, 'a.mp4', 'red', 440);
  const b = makeClip(dir, 'b.mp4', 'blue', 880);
  let tl = createEmptyTimeline({ projectId: 'r124' });
  tl = addClip(tl, { id: 'v1', trackId: 'track_video_1', startSec: 0, durationSec: 2, sourceInSec: 0, sourceOutSec: 2, sourceRef: a, dialogue: '真相揭晓', beatType: 'reveal', plannedPauseAfterSec: 0.1 }).timeline;
  tl = addClip(tl, { id: 'v2', trackId: 'track_video_1', startSec: 2, durationSec: 2, sourceInSec: 0, sourceOutSec: 2, sourceRef: b, cutType: 'jCut', offsetSec: 0.4, handleInSec: 1 }).timeline;
  return tl;
}

test('r124.1 constant gain + J-cut reach the real ffmpeg graph; pauses are evidence', () => {
  const dir = tmp();
  try {
    const tl = timelineWith(dir);
    const built = buildTimelineFfmpegCommand(tl, {
      dataDir: dir, subtitleMode: 'none', includeClipAudio: true,
      roughCut: { audioMode: 'constant_gain', measuredI: -20, measuredTP: -6, targetI: -14, targetTP: -1, duckingEnabled: false },
    });
    assert.equal(built.ok, true, JSON.stringify(built));
    assert.match(built.command, /adelay=1600:all=1/); // J: audio starts 0.4s before picture cut at 2s
    assert.match(built.command, /volume=6dB/);
    assert.match(built.command, /alimiter=limit=0\.8913/);
    assert.doesNotMatch(built.command, /loudnorm=/);
    assert.equal(built.editEvidence.approved, false);
    assert.ok(built.editEvidence.performancePauses.warnings.some((w) => w.code === 'EARLY_CUT_RISK'));
    // Execute the graph for real
    fs.mkdirSync(path.dirname(built.outputPath), { recursive: true });
    execFileSync('ffmpeg', built.args, { stdio: 'pipe' });
    assert.ok(fs.statSync(built.outputPath).size > 1000);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('r124.2 constant gain without measurement fails closed', () => {
  const dir = tmp();
  try {
    const tl = timelineWith(dir);
    const built = buildTimelineFfmpegCommand(tl, {
      dataDir: dir, subtitleMode: 'none', includeClipAudio: true,
      roughCut: { audioMode: 'constant_gain' },
    });
    assert.equal(built.ok, false);
    assert.equal(built.error, 'CONSTANT_GAIN_MEASUREMENT_MISSING');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('r124.3 order cut-evidence endpoint produces preview + dual plan, never approves', async () => {
  const dir = tmp();
  try {
    const projDir = path.join(dir, 'projects', 'r124p');
    fs.mkdirSync(path.join(dir, 'orders'), { recursive: true });
    fs.mkdirSync(projDir, { recursive: true });
    makeClip(projDir, 'final.mp4', 'green', 660);
    // extend to 4s for a mid cut
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=green:s=180x320:r=24:d=4', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-y', path.join(projDir, 'final.mp4')]);
    const order = { id: 'ord1', projectId: 'r124p', revision: 0, status: 'dispatched', tasks: [{ id: 't1', segmentId: 'SEG1', status: 'done', artifact: 'final.mp4' }] };
    fs.writeFileSync(path.join(dir, 'orders', 'ord1.json'), JSON.stringify(order));
    let sent = null;
    const body = { orderId: 'ord1', taskId: 'SEG1', cuts: [2], previous: { durationSec: 3.5, segments: [{ id: 'SEG1', startSec: 0, endSec: 3.5 }] }, segments: [{ id: 'SEG1', startSec: 0, endSec: 4 }] };
    const handled = await handleOrderRoutes({
      req: { method: 'POST', headers: {} },
      res: {},
      url: new URL('http://x/api/orders/cut-evidence'),
      config: { dataDir: dir },
      readJsonBody: async () => body,
      sendJson: (res, status, payload) => { sent = { status, payload }; },
    });
    assert.equal(handled, true);
    assert.equal(sent.status, 200, JSON.stringify(sent.payload).slice(0, 500));
    assert.equal(sent.payload.cutEvidence.approved, false);
    assert.ok(sent.payload.cutEvidence.preview.ok);
    assert.ok(sent.payload.cutEvidence.dualCompare);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'orders', 'ord1.json'), 'utf8'));
    assert.equal(saved.status, 'dispatched'); // unchanged: evidence only
    assert.ok(fs.existsSync(path.join(projDir, 'media', 'cut-evidence', 'SEG1', 'cut-preview-contact-sheet.png')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
