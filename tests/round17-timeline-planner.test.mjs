import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  sliceShotIntoWindows,
  compileThreePassPrompt,
  alignClipsToBeats,
  buildTimelineJson,
  checkMediaToolchain,
  createTimelineMcpHandlers,
} from '../server/timelinePlanner.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.');
const LOOPBACK_URL_RE = new RegExp(`http://${LOOPBACK_IPV4.replace(/\./g, '\\.')}:(\\d+)`);

function makeTempDir(prefix = 'reelnode-r17-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('sliceShotIntoWindows respects minSec/maxSec and distributes beats across windows', () => {
  const res = sliceShotIntoWindows(
    {
      shotId: 'shot_chase',
      totalDurationSec: 18,
      actions: [
        'opens neon door',
        'steps onto wet pavement',
        'turns toward footsteps',
        'runs down alley',
        'hides behind crate',
        'checks pocket watch',
      ],
      dialogue: ['Wait!', 'Did you hear that?', 'Keep moving.'],
      camera: ['wide establish', 'dolly tracking', 'tight close-up'],
      sfx: ['door creak', 'rain splash', 'watch tick'],
      ambience: ['city hum', 'distant siren', 'quiet drip'],
    },
    { minSec: 4, maxSec: 8, overlapSec: 0.5 }
  );

  assert.equal(res.ok, true);
  assert.equal(res.windowCount, 3);
  for (const w of res.windows) {
    assert.ok(w.durationSec >= 4 && w.durationSec <= 8, `window duration out of bounds: ${w.durationSec}`);
  }
  assert.equal(res.windows[0].carryLastFrame, false);
  assert.equal(res.windows[0].overlapSec, 0);
  assert.equal(res.windows[1].carryLastFrame, true);
  assert.equal(res.windows[1].overlapSec, 0.5);
  assert.equal(res.windows[2].carryLastFrame, true);

  // Verify Window 1 does NOT receive all actions or dialogue
  assert.equal(res.windows[0].actions.length, 2);
  assert.equal(res.windows[1].actions.length, 2);
  assert.equal(res.windows[2].actions.length, 2);
  assert.equal(res.windows[0].dialogue.length, 1);
  assert.equal(res.windows[1].dialogue.length, 1);
  assert.equal(res.windows[2].dialogue.length, 1);
  assert.equal(res.windows[2].camera[0], 'tight close-up');
});

test('compileThreePassPrompt separates identity anchor from motion beats and appends (no subtitles)', () => {
  const res = compileThreePassPrompt({
    shotId: 'shot_02',
    characterAnchor: 'young woman, black bob hair, silver raincoat, runs fast shouting "Hello!"',
    sceneAnchor: 'neon convenience store doorway, wet asphalt, pans slowly',
    actions: ['holds clear umbrella', 'turns head toward camera'],
    camera: ['medium close-up'],
    dialogue: ['Stay right there.'],
    sfx: ['rain patter'],
    ambience: ['soft neon buzz'],
    modelPreset: 'omni-flow-web',
    aspectRatio: '9:16',
    durationSec: 6,
  });

  assert.equal(res.ok, true);
  assert.equal(res.pass1_beats.shotId, 'shot_02');
  assert.equal(res.pass1_beats.actions.length, 2);

  // pass2_simpleAnchor must be stripped of motion verbs and quoted dialogue
  assert.doesNotMatch(res.pass2_simpleAnchor, /\b(runs|shouting|pans)\b/i);
  assert.doesNotMatch(res.pass2_simpleAnchor, /Hello!/);
  assert.match(res.pass2_simpleAnchor, /silver raincoat/);

  // pass3_modelPolish includes anchor, local beats, aspect ratio, and (no subtitles)
  assert.match(res.pass3_modelPolish, /LOCKED_ANCHOR:/);
  assert.match(res.pass3_modelPolish, /ACTION: holds clear umbrella; turns head toward camera/);
  assert.match(res.pass3_modelPolish, /ASPECT: 9:16/);
  assert.match(res.pass3_modelPolish, /\(no subtitles\)$/);
});

test('alignClipsToBeats snaps to BPM and buildTimelineJson produces deterministic checksum', () => {
  const dataDir = makeTempDir();
  const projectId = 'ep17_timeline';
  try {
    const aligned = alignClipsToBeats(
      [
        { id: 'c1', startSec: 0.04, endSec: 1.97 },
        { id: 'c2', startSec: 2.05, endSec: 4.02 },
      ],
      {
        bpm: 120,
        offsetSec: 0,
        toleranceSec: 0.2,
        sections: [
          { name: 'verse', startSec: 0, endSec: 2 },
          { name: 'chorus', startSec: 2, endSec: 6 },
        ],
      }
    );
    assert.equal(aligned.ok, true);
    assert.equal(aligned.clips[0].startSec, 0);
    assert.equal(aligned.clips[0].endSec, 2);
    assert.equal(aligned.clips[0].section, 'verse');
    assert.equal(aligned.clips[1].startSec, 2);
    assert.equal(aligned.clips[1].endSec, 4);
    assert.equal(aligned.clips[1].section, 'chorus');
    assert.ok(aligned.beatMarkers.length >= 2);

    const input = {
      fps: 24,
      aspectRatio: '9:16',
      beatSpec: { bpm: 120, offsetSec: 0 },
      videoClips: [
        { id: 'c1', shotId: 's1', path: 'clips/s1.mp4', startSec: 0.03, endSec: 2.02 },
        { id: 'c2', shotId: 's2', path: 'clips/s2.mp4', startSec: 2.02, endSec: 3.98 },
      ],
      captionCues: [{ startSec: 0, endSec: 1.8, text: 'Opening line' }],
      audioTrack: { path: 'audio/bgm.mp3', bpm: 120, volume: 0.8 },
    };

    const run1 = buildTimelineJson(dataDir, projectId, input);
    const run2 = buildTimelineJson(dataDir, projectId, input);
    assert.equal(run1.ok, true);
    assert.equal(run2.ok, true);
    assert.equal(run1.checksum, run2.checksum);
    assert.equal(run1.beatAligned, true);
    assert.ok(fs.existsSync(run1.path));

    const persisted = JSON.parse(fs.readFileSync(run1.path, 'utf-8'));
    assert.equal(persisted.checksum, run1.checksum);
    assert.equal(persisted.version, '1.0');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('checkMediaToolchain safely probes ffmpeg/ffprobe without shell execution', () => {
  const res = checkMediaToolchain();
  assert.equal(res.ok, true);
  assert.equal(typeof res.ready, 'boolean');
  assert.equal(res.ffmpeg.command, 'ffmpeg');
  assert.equal(res.ffprobe.command, 'ffprobe');
  if (res.ready) {
    assert.equal(res.ffmpeg.available, true);
    assert.equal(res.ffprobe.available, true);
    assert.ok(res.ffmpeg.version);
  }
});

test('HTTP timeline routes work end-to-end on ephemeral server', async () => {
  const dataDir = makeTempDir();
  const projectId = 'http_r17';
  const child = spawn(process.execPath, [path.join(REPO_ROOT, 'server/index.mjs')], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      HOST: LOOPBACK_IPV4,
      PORT: '0',
      DATA_DIR: dataDir,
      REELNODE_ACCESS_TOKEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const baseUrl = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('server start timeout')), 8000);
      child.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf-8');
        const m = LOOPBACK_URL_RE.exec(buf);
        if (m) {
          clearTimeout(timer);
          resolve(`http://${LOOPBACK_IPV4}:${m[1]}`);
        }
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`server exited early with code ${code}: ${buf}`));
      });
    });

    // 1. GET /api/timeline/toolchain
    const tc = await fetch(`${baseUrl}/api/timeline/toolchain`).then((r) => r.json());
    assert.equal(tc.ok, true);
    assert.equal(typeof tc.ready, 'boolean');

    // 2. POST /api/timeline/slice-windows
    const sw = await fetch(`${baseUrl}/api/timeline/slice-windows`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shotSpec: { totalDurationSec: 12, actions: ['beat 1', 'beat 2'], dialogue: ['hi', 'bye'] },
        modelLimits: { minSec: 4, maxSec: 6 },
      }),
    }).then((r) => r.json());
    assert.equal(sw.ok, true);
    assert.equal(sw.windowCount, 2);

    // 3. POST /api/timeline/three-pass-prompt
    const tp = await fetch(`${baseUrl}/api/timeline/three-pass-prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        characterAnchor: 'detective in trench coat',
        sceneAnchor: 'rainy rooftop',
        actions: ['looks across skyline'],
      }),
    }).then((r) => r.json());
    assert.equal(tp.ok, true);
    assert.match(tp.pass3_modelPolish, /\(no subtitles\)$/);

    // 4. POST /api/timeline/build
    const bl = await fetch(`${baseUrl}/api/timeline/build`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId,
        fps: 24,
        aspectRatio: '9:16',
        videoClips: [{ id: 'c1', startSec: 0, endSec: 4 }],
      }),
    }).then((r) => r.json());
    assert.equal(bl.ok, true);
    assert.ok(bl.checksum);

    // 5. GET /api/timeline/state
    const st = await fetch(`${baseUrl}/api/timeline/state?projectId=${projectId}`).then((r) => r.json());
    assert.equal(st.ok, true);
    assert.equal(st.exists, true);
    assert.equal(st.timeline.checksum, bl.checksum);

    // MCP handler smoke
    const mcp = createTimelineMcpHandlers(dataDir);
    assert.equal(mcp.timeline_check_toolchain().ok, true);
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
