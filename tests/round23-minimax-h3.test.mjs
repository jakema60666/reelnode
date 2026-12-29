import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  H3_COMPUTE_PROFILES,
  H3_LIMITS,
  recommendH3Profile,
  compileH3JobSpec,
  checkH3EndpointHealth,
  checkH3RegionNotice,
  createH3McpHandlers,
} from '../server/minimaxH3Adapter.mjs';

const LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.');
const SERVER_PATH = path.resolve('server/index.mjs');

function makeTempDir(prefix = 'reelnode-r23-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('recommendH3Profile selects expected tiers for 24gb, apple_silicon, datacenter, and 8gb', () => {
  const r24 = recommendH3Profile({ vramGb: 24, gpu: 'RTX 4090' });
  assert.equal(r24.profile.tier, '24gb');
  assert.match(r24.profile.quantization, /pruned_int8_convrot/);
  assert.equal(r24.profile.textEncoder, 'nvfp4_awq');
  assert.equal(r24.profile.steps, 8);

  const rApple = recommendH3Profile({ platform: 'apple_silicon', gpu: 'M3 Max' });
  assert.equal(rApple.profile.tier, 'apple_silicon');
  assert.equal(rApple.profile.target, 'local_metal');
  assert.match(rApple.profile.label, /antirez\/h3\.c/);

  const rDc = recommendH3Profile({ gpu: 'H200', vramGb: 141 });
  assert.equal(rDc.profile.tier, 'datacenter');
  assert.match(rDc.profile.label, /vdn-minimax-h3/);

  const r8 = recommendH3Profile({ vramGb: 8 });
  assert.equal(r8.profile.tier, '8gb');
  assert.equal(r8.profile.experimental, true);
  assert.ok(H3_COMPUTE_PROFILES['12-16gb']);
  assert.ok(H3_COMPUTE_PROFILES['48gb+']);
});

test('compileH3JobSpec enforces FL2VA keyframe cap (<=2) and Ref2VA ordered limits (<=9 img, <=3 vid, <=3 aud, <=12 total)', () => {
  const badFl2va = compileH3JobSpec({
    mode: 'fl2va',
    prompt: 'Rainy street shot',
    keyframes: ['k1.png', 'k2.png', 'k3.png'],
  });
  assert.equal(badFl2va.ok, false);
  assert.match(badFl2va.error, /at most 2 keyframes/);

  const badRefTotal = compileH3JobSpec({
    mode: 'ref2va',
    prompt: 'Group dance sequence',
    refImages: ['1', '2', '3', '4', '5', '6', '7', '8', '9'],
    refVideos: ['v1', 'v2'],
    refAudio: ['a1', 'a2'],
  });
  assert.equal(badRefTotal.ok, false);
  assert.match(badRefTotal.error, /at most 12 total/);

  const badRefImg = compileH3JobSpec({
    mode: 'ref2va',
    prompt: 'Too many images',
    refImages: Array.from({ length: 10 }, (_, i) => `img_${i}.png`),
  });
  assert.equal(badRefImg.ok, false);
  assert.match(badRefImg.error, /at most 9 images/);

  const okRef = compileH3JobSpec({
    mode: 'ref2va',
    prompt: 'Hero walks through neon alley',
    refImages: ['hero_front.png', 'alley.png'],
    refVideos: ['walk_ref.mp4'],
    refAudio: ['footsteps.wav'],
    durationSec: 6,
  });
  assert.equal(okRef.ok, true);
  assert.equal(okRef.job.orderedRefs.length, 4);
  assert.deepEqual(
    okRef.job.orderedRefs.map((r) => [r.slot, r.kind, r.ref]),
    [
      [1, 'image', 'hero_front.png'],
      [2, 'image', 'alley.png'],
      [3, 'video', 'walk_ref.mp4'],
      [4, 'audio', 'footsteps.wav'],
    ]
  );
  assert.equal(H3_LIMITS.ref2vaMaxTotal, 12);
});

test('compileH3JobSpec validates 4-15s bounds, computes 24fps frames, injects [background_audio], and returns region notice', () => {
  const tooShort = compileH3JobSpec({ prompt: 'Clip', durationSec: 3 });
  assert.equal(tooShort.ok, false);
  assert.match(tooShort.error, /between 4 and 15/);

  const tooLong = compileH3JobSpec({ prompt: 'Clip', durationSec: 16 });
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.error, /between 4 and 15/);

  const ok = compileH3JobSpec({
    mode: 't2va',
    target: 'cloud_runpod',
    prompt: 'A quiet night train crosses a bridge',
    durationSec: 7.5,
    qualityTier: 'standard',
    backgroundAudio: ['steady rain', 'distant thunder'],
    region: 'US',
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.job.fps, 24);
  assert.equal(ok.job.frames, Math.round(7.5 * 24));
  assert.equal(ok.job.megapixels, 0.98);
  assert.match(ok.job.prompt, /\[background_audio\] steady rain, distant thunder/);
  assert.equal(ok.job.licenseNotice.inExcludedTerritory, true);
  assert.equal(ok.job.licenseNotice.blocking, false);

  const eu = checkH3RegionNotice('EU');
  assert.equal(eu.inExcludedTerritory, true);
  assert.equal(eu.blocking, false);
  const sg = checkH3RegionNotice('SG');
  assert.equal(sg.inExcludedTerritory, false);
});

test('checkH3EndpointHealth rejects userinfo @ URLs and fails gracefully when unreachable', async () => {
  const badAuth = await checkH3EndpointHealth('https://user:pass@example.invalid/health');
  assert.equal(badAuth.ok, false);
  assert.equal(badAuth.status, 'invalid_url');
  assert.match(badAuth.error, /userinfo/);

  const dead = await checkH3EndpointHealth(`http://${LOOPBACK_IPV4}:1`, {
    target: 'local_comfyui',
    allowLocalEndpoint: true,
    timeoutMs: 400,
  });
  assert.equal(dead.ok, false);
  assert.ok(['unreachable', 'timeout'].includes(dead.status));
  assert.equal(dead.progress, null);
});

test('createH3McpHandlers exposes h3_recommend_profile and h3_compile_job', async () => {
  const handlers = createH3McpHandlers();
  const prof = await handlers.h3_recommend_profile({ vramGb: 24 });
  assert.equal(prof.ok, true);
  assert.equal(prof.profile.tier, '24gb');

  const job = await handlers.h3_compile_job({ prompt: 'Test clip', durationSec: 5 });
  assert.equal(job.ok, true);
  assert.equal(job.job.frames, 120);
});

async function startServer(dataDir) {
  const port = 19100 + Math.floor(Math.random() * 700);
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: {
      ...process.env,
      HOST: LOOPBACK_IPV4,
      PORT: String(port),
      DATA_DIR: dataDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const baseUrl = `http://${LOOPBACK_IPV4}:${port}`;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) return { child, baseUrl };
    } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  child.kill('SIGTERM');
  throw new Error('Server did not start in time');
}

test('HTTP end-to-end smoke check on /api/h3/profile and /api/h3/compile', async (t) => {
  const dataDir = makeTempDir('reelnode-r23-http-');
  const { child, baseUrl } = await startServer(dataDir);
  t.after(() => {
    child.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const pRes = await fetch(`${baseUrl}/api/h3/profile`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ vramGb: 24, region: 'US' }),
  });
  assert.equal(pRes.status, 200);
  const pJson = await pRes.json();
  assert.equal(pJson.ok, true);
  assert.equal(pJson.profile.tier, '24gb');
  assert.equal(pJson.licenseNotice.inExcludedTerritory, true);

  const cRes = await fetch(`${baseUrl}/api/h3/compile`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      mode: 'fl2va',
      target: 'local_comfyui',
      prompt: 'Neon rooftop shot',
      durationSec: 5,
      keyframes: ['start.png', 'end.png'],
      backgroundAudio: ['city hum'],
    }),
  });
  assert.equal(cRes.status, 200);
  const cJson = await cRes.json();
  assert.equal(cJson.ok, true);
  assert.equal(cJson.job.frames, 120);
  assert.match(cJson.job.prompt, /\[background_audio\] city hum/);
});

test('compileH3JobSpec flags fast Chinese dialogue, sets <Audio 1> voice lock, and hints local 768p upscale', () => {
  const fastLocal = compileH3JobSpec({
    mode: 'ref2va',
    target: 'local_comfyui',
    prompt: 'Hero delivers urgent warning in rain',
    dialogue: '你必须马上离开这里否则一切都来不及了快走吧',
    durationSec: 4,
    qualityTier: 'standard',
    refImages: ['hero.png'],
    refAudio: ['hero_voice.wav'],
  });
  assert.equal(fastLocal.ok, true);
  assert.equal(fastLocal.job.voiceLockSlot, '<Audio 1>');
  assert.match(fastLocal.job.audioGuidance, /<Audio 1>/);
  assert.equal(fastLocal.job.upscaleRecommended, true);
  assert.ok(fastLocal.warnings.some((w) => w.code === 'DIALOGUE_TOO_FAST_SWALLOW_RISK' && w.charsPerSec > 4.0));
  assert.ok(fastLocal.warnings.some((w) => w.code === 'LOCAL_768P_UPSCALE_RECOMMENDED'));

  const normalCloud = compileH3JobSpec({
    mode: 't2va',
    target: 'cloud_runpod',
    prompt: 'Quiet night window shot',
    dialogue: '你终于来了',
    durationSec: 5,
    qualityTier: 'high',
  });
  assert.equal(normalCloud.ok, true);
  assert.equal(normalCloud.job.voiceLockSlot, null);
  assert.equal(normalCloud.job.upscaleRecommended, false);
  assert.equal(normalCloud.warnings.length, 0);
});
