import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  validateVisualDescription,
  normalizeCharacterPassport,
  normalizeScenePassport,
  upsertCharacterPassport,
  upsertScenePassport,
  loadConsistencyState,
  compileIdentityBlock,
  composeScamPrompt,
  compileReferencePack,
  buildCharacterTurnaroundPreset,
  buildSceneAnchorGridPreset,
  evaluateContinuityQa,
  createConsistencyMcpHandlers,
} from '../server/consistencyEngine.mjs';
import { extractLastSharpFrame } from '../server/mediaFrames.mjs';
import { detectSystemBinary } from '../server/core.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');

function makeTempDir(prefix = 'reelnode-r13-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sampleHero() {
  return {
    id: 'lin_yue',
    name: 'Lin Yue',
    faceShape: 'sharp oval jaw',
    hair: 'shoulder-length matte black hair, side-swept bangs',
    eyes: 'dark amber narrow eyes',
    marks: ['tiny mole under left eye', 'faint scar on right brow'],
    build: 'lean athletic build, 170cm',
    wardrobe: 'charcoal cropped trench coat over cream turtleneck, dark trousers',
    colorPalette: ['#2B2D32', '#EDE6D6', '#8C5E3C'],
    voiceId: 'voice_lin_calm_01',
    negativeTraits: ['no glasses', 'no blonde hair', 'no beard'],
    masterAnchorPath: 'media/anchors/lin_yue_turnaround.png',
  };
}

function sampleScene() {
  return {
    id: 'rooftop_dusk',
    name: 'Rooftop Dusk',
    location: 'concrete apartment rooftop overlooking rain-slick city skyline',
    architecture: 'rusted steel railing, sloped stairwell hatch, overhead water tank',
    lighting: 'warm sodium stairwell practical light contrasted with cool dusk sky fill',
    timeOfDay: 'blue hour right after rain',
    colorGrading: 'muted teal shadows, amber highlights, subtle film grain',
    props: ['folded clear umbrella', 'metal thermos'],
    cameraStyle: '35mm anamorphic lens, shallow depth of field',
    negativeTraits: ['no bright midday sun', 'no snow'],
    masterAnchorPath: 'media/anchors/rooftop_9grid.png',
  };
}

test('deterministic identity block compiler produces byte-identical output across calls', () => {
  const heroNorm = normalizeCharacterPassport(sampleHero());
  const sceneNorm = normalizeScenePassport(sampleScene());
  assert.equal(heroNorm.ok, true);
  assert.equal(sceneNorm.ok, true);

  const b1 = compileIdentityBlock(heroNorm.passport, 'character');
  const b2 = compileIdentityBlock(heroNorm.passport, 'character');
  assert.equal(b1, b2);
  assert.match(b1, /\[IDENTITY_LOCK:lin_yue\]/);
  assert.match(b1, /tiny mole under left eye/);
  assert.match(b1, /Voice ID: voice_lin_calm_01/);
  assert.match(b1, /\[\/IDENTITY_LOCK\]/);

  const s1 = compileIdentityBlock(sceneNorm.passport, 'scene');
  const s2 = compileIdentityBlock(sceneNorm.passport, 'scene');
  assert.equal(s1, s2);
  assert.match(s1, /\[SCENE_LOCK:rooftop_dusk\]/);
  assert.match(s1, /blue hour right after rain/);
  assert.match(s1, /\[\/SCENE_LOCK\]/);
});

test('visual-only sanitizer warns or strips vague filler without mutating locked passport fields', () => {
  const dirtyText = 'An ethereal, breathtaking hero with cinematic vibes and 空灵 aura standing in rain.';
  const warned = validateVisualDescription(dirtyText, { mode: 'warn' });
  assert.equal(warned.hasWarnings, true);
  assert.ok(warned.warnings.length >= 3);
  assert.equal(warned.text, dirtyText);

  const stripped = validateVisualDescription(dirtyText, { mode: 'strip' });
  assert.equal(stripped.hasWarnings, true);
  assert.equal(/ethereal|breathtaking|空灵/i.test(stripped.text), false);

  const hero = sampleHero();
  hero.wardrobe = 'stunning charcoal trench coat';
  const norm = normalizeCharacterPassport(hero);
  assert.equal(norm.ok, true);
  assert.ok(norm.warnings.length > 0);
  // Locked passport field is never silently mutated
  assert.equal(norm.passport.wardrobe, 'stunning charcoal trench coat');
});

test('SCAM composer locks identity block, single-beat fields, and (no subtitles) tail', () => {
  const hero = normalizeCharacterPassport(sampleHero()).passport;
  const scene = normalizeScenePassport(sampleScene()).passport;

  const out = composeScamPrompt({
    characterPassports: [hero],
    scenePassport: scene,
    scam: {
      subject: 'Lin Yue holding the folded clear umbrella',
      composition: 'medium close-up, eye-level, rule-of-thirds left',
      action: 'turns her head slowly toward the stairwell hatch',
      mood: 'tense quiet stillness, wet specular reflections',
    },
    modelPreset: 'omni-flow-web',
    aspectRatio: '9:16',
    styleTail: 'realistic cinema texture',
  });

  assert.equal(out.ok, true);
  assert.equal(out.identityBlockCount, 2);
  assert.equal(out.noSubtitlesLocked, true);
  assert.match(out.prompt, /Subject: Lin Yue holding the folded clear umbrella/);
  assert.match(out.prompt, /Composition: medium close-up/);
  assert.match(out.prompt, /Action: turns her head slowly/);
  assert.match(out.prompt, /Mood: tense quiet stillness/);
  assert.match(out.prompt, /\[TECH_LOCK\] Model: omni-flow-web \| Aspect Ratio: 9:16 \| realistic cinema texture \| \(no subtitles\)/);
});

test('reference pack compiler enforces fixed @ImageN slot order, rejects duplicates, missing anchors, and >5 refs', () => {
  // Pass slots intentionally out of order -> must sort deterministically to hero, co_star, prop, location, last_frame
  const pack = compileReferencePack({
    modelPreset: 'omni-flow-web',
    slots: [
      { role: 'last_frame', path: 'media/shots/s01_last.png', label: 'Shot 1 End' },
      { role: 'location', path: 'media/anchors/rooftop_9grid.png', label: 'Rooftop' },
      { role: 'hero', path: 'media/anchors/lin_yue_turnaround.png', label: 'Lin Yue' },
      { role: 'prop', path: 'media/anchors/umbrella.png', label: 'Umbrella' },
      { role: 'co_star', path: 'media/anchors/chen_turnaround.png', label: 'Chen' },
    ],
  });
  assert.equal(pack.ok, true);
  assert.equal(pack.count, 5);
  assert.deepEqual(
    pack.slots.map((s) => `${s.token}:${s.role}`),
    ['@Image1:hero', '@Image2:co_star', '@Image3:prop', '@Image4:location', '@Image5:last_frame']
  );

  // Duplicate role conflict
  const dup = compileReferencePack({
    slots: [
      { role: 'hero', path: 'a.png' },
      { role: 'hero', path: 'b.png' },
    ],
  });
  assert.equal(dup.ok, false);
  assert.match(dup.error, /DUPLICATE_SLOT_ROLE:hero/);

  // Missing master anchor
  const missing = compileReferencePack({
    slots: [{ role: 'hero', path: '' }],
    requireMasterAnchors: true,
  });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /MISSING_MASTER_ANCHOR:hero/);

  // Exceeds Omni 5-ref limit (using maxRefs override with 6 valid-role check via >maxSlots)
  const over = compileReferencePack({
    modelPreset: 'veo-web', // maxRefs = 3
    slots: [
      { role: 'hero', path: 'a.png' },
      { role: 'co_star', path: 'b.png' },
      { role: 'prop', path: 'c.png' },
      { role: 'location', path: 'd.png' },
    ],
  });
  assert.equal(over.ok, false);
  assert.match(over.error, /REF_LIMIT_EXCEEDED:4>3/);
});

test('turnaround sheet and scene 9-panel anchor grid presets include required angles and locks', () => {
  const hero = normalizeCharacterPassport(sampleHero()).passport;
  const scene = normalizeScenePassport(sampleScene()).passport;

  const turnaround = buildCharacterTurnaroundPreset(hero, { aspectRatio: '16:9', styleTail: 'flat neutral studio' });
  assert.equal(turnaround.ok, true);
  assert.match(turnaround.prompt, /\[IDENTITY_LOCK:lin_yue\]/);
  assert.match(turnaround.prompt, /Single-image 4-view Character Turnaround Sheet/);
  assert.match(turnaround.prompt, /front \(正面\)/);
  assert.match(turnaround.prompt, /3\/4 three-quarter \(四分之三\)/);
  assert.match(turnaround.prompt, /side profile \(侧面\)/);
  assert.match(turnaround.prompt, /back \(背面\)/);
  assert.match(turnaround.prompt, /Equal height and shared baseline/);
  assert.match(turnaround.prompt, /solid neutral gray background/);
  assert.match(turnaround.prompt, /\(no subtitles\)/);

  const grid = buildSceneAnchorGridPreset(scene, { aspectRatio: '16:9' });
  assert.equal(grid.ok, true);
  assert.equal(grid.panels.length, 9);
  assert.match(grid.prompt, /\[SCENE_LOCK:rooftop_dusk\]/);
  assert.match(grid.prompt, /Establishing wide shot/);
  assert.match(grid.prompt, /Reverse angle wide shot/);
  assert.match(grid.prompt, /Over-the-shoulder axis A/);
  assert.match(grid.prompt, /Close-up lighting reference/);
  assert.match(grid.prompt, /\(no subtitles\)/);
});

test('Continuity QA checklist gate returns PASS or REWORK with reworkFeedback and blocks previous_take drift', () => {
  const drift = evaluateContinuityQa({
    masterAnchorRef: 'media/anchors/lin_yue_turnaround.png',
    comparedAgainst: 'previous_take',
    checks: { face_identity: true },
  });
  assert.equal(drift.ok, false);
  assert.match(drift.error, /DRIFT_PREVENTION_VIOLATION/);

  const pass = evaluateContinuityQa({
    projectId: 'ep01',
    shotId: 'shot_01',
    nodeId: 'n_shot_01',
    takeId: 'take_1',
    masterAnchorRef: 'media/anchors/lin_yue_turnaround.png',
    checks: {
      face_identity: true,
      hair_marks: true,
      wardrobe_palette: true,
      scene_lighting_layout: true,
      props_continuity: true,
      subtitle_free: true,
    },
  });
  assert.equal(pass.ok, true);
  assert.equal(pass.verdict, 'PASS');
  assert.equal(pass.driftItems.length, 0);
  assert.equal(pass.reworkFeedback, '');

  const rework = evaluateContinuityQa({
    projectId: 'ep01',
    shotId: 'shot_02',
    nodeId: 'n_shot_02',
    takeId: 'take_2',
    masterAnchorRef: 'media/anchors/lin_yue_turnaround.png',
    checks: {
      face_identity: true,
      hair_marks: { pass: false, note: 'missing mole under left eye' },
      wardrobe_palette: true,
      scene_lighting_layout: true,
      props_continuity: true,
      subtitle_free: { pass: false, note: 'burned-in caption at bottom' },
    },
  });
  assert.equal(rework.ok, true);
  assert.equal(rework.verdict, 'REWORK');
  assert.equal(rework.driftItems.length, 2);
  assert.match(rework.reworkFeedback, /missing mole under left eye/);
  assert.match(rework.reworkFeedback, /burned-in caption at bottom/);
});

test('persistence helpers and MCP handlers save/load consistency.json safely', () => {
  const dataDir = makeTempDir();
  try {
    const cRes = upsertCharacterPassport(dataDir, 'ep_demo', sampleHero());
    assert.equal(cRes.ok, true);
    const sRes = upsertScenePassport(dataDir, 'ep_demo', sampleScene());
    assert.equal(sRes.ok, true);

    const badProj = loadConsistencyState(dataDir, '../escape');
    assert.equal(badProj.ok, false);

    const handlers = createConsistencyMcpHandlers(dataDir);
    const compiled = handlers.consistency_compile_shot({
      projectId: 'ep_demo',
      characterIds: ['lin_yue'],
      sceneId: 'rooftop_dusk',
      scam: { subject: 'Lin Yue', composition: 'wide', action: 'stands still', mood: 'calm' },
      slots: [
        { role: 'location', path: 'media/anchors/rooftop_9grid.png' },
        { role: 'hero', path: 'media/anchors/lin_yue_turnaround.png' },
      ],
    });
    assert.equal(compiled.ok, true);
    assert.equal(compiled.referencePack.slots[0].token, '@Image1');
    assert.equal(compiled.referencePack.slots[0].role, 'hero');
    assert.equal(compiled.referencePack.slots[1].role, 'location');

    const qa = handlers.consistency_evaluate_qa({
      projectId: 'ep_demo',
      shotId: 's1',
      masterAnchorRef: 'media/anchors/lin_yue_turnaround.png',
      checks: {
        face_identity: true,
        hair_marks: true,
        wardrobe_palette: true,
        scene_lighting_layout: true,
        props_continuity: true,
        subtitle_free: true,
      },
    });
    assert.equal(qa.verdict, 'PASS');
    const loaded = loadConsistencyState(dataDir, 'ep_demo');
    assert.equal(loaded.state.qaHistory.length, 1);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('extractLastSharpFrame rejects path traversal, handles missing/empty files, and extracts real PNG via FFmpeg', async () => {
  const dataDir = makeTempDir();
  const projectId = 'frame_proj';
  const mediaDir = path.join(dataDir, 'projects', projectId, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });

  try {
    // Path traversal rejection
    const travIn = await extractLastSharpFrame(dataDir, {
      projectId,
      videoRelPath: '../../etc/passwd',
    });
    assert.equal(travIn.ok, false);
    assert.equal(travIn.status, 400);

    const travOut = await extractLastSharpFrame(dataDir, {
      projectId,
      videoRelPath: 'clip.mp4',
      outputRelPath: '../escape.png',
    });
    assert.equal(travOut.ok, false);
    assert.equal(travOut.status, 400);

    if (!detectSystemBinary('ffmpeg')) {
      return;
    }

    // Missing video file
    const missing = await extractLastSharpFrame(dataDir, {
      projectId,
      videoRelPath: 'does_not_exist.mp4',
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.error, 'VIDEO_NOT_FOUND');

    // Empty 0-byte video file
    const emptyPath = path.join(mediaDir, 'empty.mp4');
    fs.writeFileSync(emptyPath, Buffer.alloc(0));
    const emptyRes = await extractLastSharpFrame(dataDir, {
      projectId,
      videoRelPath: 'empty.mp4',
    });
    assert.equal(emptyRes.ok, false);
    assert.equal(emptyRes.error, 'VIDEO_EMPTY');

    // Real synthetic 1-second mp4 via FFmpeg
    const clipPath = path.join(mediaDir, 'shot_01.mp4');
    execFileSync('ffmpeg', [
      '-y',
      '-f', 'lavfi',
      '-i', 'testsrc=duration=1:size=320x240:rate=12',
      '-pix_fmt', 'yuv420p',
      '-c:v', 'libx264',
      '-t', '1',
      clipPath,
    ], { stdio: 'ignore' });

    const extracted = await extractLastSharpFrame(dataDir, {
      projectId,
      videoRelPath: 'shot_01.mp4',
      outputRelPath: 'shots/shot_01_last.png',
      offsetSec: 0.08,
      backtrackFrames: 2,
    });
    assert.equal(extracted.ok, true);
    assert.equal(extracted.status, 200);
    assert.equal(extracted.candidatesChecked, 3);
    assert.equal(extracted.mediaUrl, `/api/media/${projectId}/shots/shot_01_last.png`);
    assert.ok(fs.existsSync(extracted.outputPath));
    const header = fs.readFileSync(extracted.outputPath).subarray(0, 4);
    assert.deepEqual([...header], [0x89, 0x50, 0x4e, 0x47]); // PNG magic bytes
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('HTTP consistency endpoints work end-to-end on ephemeral server', async () => {
  const dataDir = makeTempDir();
  const child = spawn('node', [path.join(REPO_ROOT, 'server/index.mjs')], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      HOST: 'localhost',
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
        const m = /localhost:(\d+)/.exec(buf);
        if (m) {
          clearTimeout(timer);
          resolve(`http://localhost:${m[1]}`);
        }
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`server exited early with code ${code}: ${buf}`));
      });
    });

    const postHero = await fetch(`${baseUrl}/api/consistency/passports`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'http_ep', kind: 'character', passport: sampleHero() }),
    });
    assert.equal(postHero.status, 201);

    const postScene = await fetch(`${baseUrl}/api/consistency/passports`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'http_ep', kind: 'scene', passport: sampleScene() }),
    });
    assert.equal(postScene.status, 201);

    const compileRes = await fetch(`${baseUrl}/api/consistency/compile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'http_ep',
        characterIds: ['lin_yue'],
        sceneId: 'rooftop_dusk',
        scam: { subject: 'Lin Yue', composition: 'MCU', action: 'looks up', mood: 'rain dusk' },
        slots: [
          { role: 'location', path: 'media/anchors/rooftop_9grid.png' },
          { role: 'hero', path: 'media/anchors/lin_yue_turnaround.png' },
        ],
      }),
    });
    assert.equal(compileRes.status, 200);
    const compiled = await compileRes.json();
    assert.equal(compiled.ok, true);
    assert.match(compiled.prompt, /\(no subtitles\)/);
    assert.equal(compiled.referencePack.slots[0].token, '@Image1');

    const qaRes = await fetch(`${baseUrl}/api/consistency/qa`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'http_ep',
        shotId: 'shot_03',
        masterAnchorRef: 'media/anchors/lin_yue_turnaround.png',
        checks: {
          face_identity: true,
          hair_marks: true,
          wardrobe_palette: { pass: false, note: 'wrong coat color' },
          scene_lighting_layout: true,
          props_continuity: true,
          subtitle_free: true,
        },
      }),
    });
    assert.equal(qaRes.status, 200);
    const qa = await qaRes.json();
    assert.equal(qa.verdict, 'REWORK');
    assert.match(qa.reworkFeedback, /wrong coat color/);
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
