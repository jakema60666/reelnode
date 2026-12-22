import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  validateEpisodeSpec,
  parseScriptToEpisodeSpec,
  normalizeSemanticText,
  diffEpisodeSpecs,
  getEpisodeSpec,
  saveEpisodeSpec,
  createEpisodeSpecMcpHandlers,
} from '../server/episodeSpec.mjs';

const LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.');
const SERVER_PATH = path.resolve('server/index.mjs');

function makeTempDir(prefix = 'reelnode-r22-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeBaseSpec(projectId = 'ep_demo') {
  return {
    version: '1.0',
    projectId,
    entryKind: 'script',
    title: 'Neon Rooftop',
    aspectRatio: '9:16',
    characters: [
      { id: 'lin', name: '林小雨', stage: 'base', visualSummary: 'black trench coat', voiceId: 'zh_f_01' },
      { id: 'chen', name: '陈默', stage: 'base', visualSummary: 'dark hoodie', voiceId: 'zh_m_01' },
    ],
    scenes: [
      { id: 'rooftop', name: '天台夜景', stage: 'base', lighting: 'neon rain', timeOfDay: 'night' },
      { id: 'corridor', name: '走廊', stage: 'base', lighting: 'cold fluorescent', timeOfDay: 'night' },
    ],
    voiceMap: { lin: 'zh_f_01', chen: 'zh_m_01' },
    shots: [
      {
        shotId: 'shot_001',
        sceneId: 'rooftop',
        order: 1,
        visualPrompt: 'Lin stands by the wet railing under neon signs',
        camera: 'medium wide',
        dialogue: '你真的不走了？',
        speakerId: 'lin',
        props: ['umbrella'],
        durationSec: 4,
        characterRefs: ['lin'],
        sceneRef: 'rooftop',
      },
      {
        shotId: 'shot_002',
        sceneId: 'corridor',
        order: 2,
        visualPrompt: 'Chen walks slowly down the empty corridor',
        camera: 'tracking shot',
        dialogue: '来不及了。',
        speakerId: 'chen',
        props: ['keycard'],
        durationSec: 3.5,
        characterRefs: ['chen'],
        sceneRef: 'corridor',
      },
    ],
  };
}

test('parseScriptToEpisodeSpec parses mixed Chinese/Fountain scenes, dialogue, and shot callouts', () => {
  const raw = `
INT. ROOFTOP BAR - NIGHT
CLOSE ON neon rain sliding down the glass railing
林小雨：你真的不走了？

第2场 走廊 - 夜
特写 门禁卡在冷光下闪了一下
ALICE: Keep moving, we are out of time.
`;
  const result = parseScriptToEpisodeSpec(raw, {
    projectId: 'ep_mixed',
    title: 'Mixed Pilot',
    aspectRatio: '9:16',
  });
  assert.equal(result.ok, true, (result.errors || []).join('; '));
  assert.equal(result.spec.scenes.length, 2);
  assert.equal(result.spec.shots.length, 2);
  assert.equal(result.spec.shots[0].camera, 'CLOSE ON');
  assert.equal(result.spec.shots[0].dialogue, '你真的不走了？');
  assert.equal(result.spec.shots[1].camera, '特写');
  assert.match(result.spec.shots[1].dialogue, /Keep moving/);
});

test('diffEpisodeSpecs treats punctuation and whitespace-only edits as impact none with zero staleTargets', () => {
  const prev = makeBaseSpec();
  const next = structuredClone(prev);
  next.shots[0].dialogue = '  你真的不走了！！！  ';
  next.shots[0].visualPrompt = 'Lin stands by the wet railing,   under neon signs...';

  assert.equal(normalizeSemanticText(prev.shots[0].dialogue), normalizeSemanticText(next.shots[0].dialogue));
  const diff = diffEpisodeSpecs(prev, next);
  assert.equal(diff.impact, 'none');
  assert.equal(diff.staleTargets.length, 0);
  assert.deepEqual(diff.modifiedShots, []);
  assert.deepEqual(diff.unchangedShots, ['shot_001', 'shot_002']);
});

test('diffEpisodeSpecs dialogue-only edit invalidates ONLY audio, captions, lipsync for that shot', () => {
  const prev = makeBaseSpec();
  const next = structuredClone(prev);
  next.shots[0].dialogue = '我等你到天亮';

  const diff = diffEpisodeSpecs(prev, next);
  assert.equal(diff.impact, 'partial');
  assert.equal(diff.staleTargets.length, 1);
  assert.equal(diff.staleTargets[0].shotId, 'shot_001');
  assert.deepEqual(diff.staleTargets[0].targets.sort(), ['audio', 'captions', 'lipsync']);
  assert.deepEqual(diff.unchangedShots, ['shot_002']);
});

test('diffEpisodeSpecs visual edit invalidates ONLY image and video for that shot', () => {
  const prev = makeBaseSpec();
  const next = structuredClone(prev);
  next.shots[1].visualPrompt = 'Chen sprints through the dark corridor with sparks flying';

  const diff = diffEpisodeSpecs(prev, next);
  assert.equal(diff.impact, 'partial');
  assert.equal(diff.staleTargets.length, 1);
  assert.equal(diff.staleTargets[0].shotId, 'shot_002');
  assert.deepEqual(diff.staleTargets[0].targets.sort(), ['image', 'video']);
  assert.deepEqual(diff.unchangedShots, ['shot_001']);
});

test('diffEpisodeSpecs character stage, scene stage, and voiceMap changes scope strictly to referencing shots', () => {
  const prev = makeBaseSpec();
  const next = structuredClone(prev);
  next.characters[0].stage = 'stage_2';
  next.voiceMap.chen = 'zh_m_02';

  const diff = diffEpisodeSpecs(prev, next);
  assert.equal(diff.impact, 'partial');
  const byShot = Object.fromEntries(diff.staleTargets.map((s) => [s.shotId, s.targets.sort()]));
  assert.deepEqual(byShot.shot_001, ['image', 'video']);
  assert.deepEqual(byShot.shot_002, ['audio', 'captions', 'lipsync']);
});

test('saveEpisodeSpec, getEpisodeSpec, validateEpisodeSpec, and MCP handlers enforce atomic storage and validation', async (t) => {
  const dataDir = makeTempDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const bad = validateEpisodeSpec({ version: '2.0', projectId: '../evil', entryKind: 'unknown', title: '', shots: 'nope' });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.length >= 4);

  const spec = makeBaseSpec('ep_store');
  const r1 = saveEpisodeSpec(dataDir, 'ep_store', spec);
  assert.equal(r1.ok, true);
  assert.equal(r1.revision, 1);
  assert.equal(r1.diff.impact, 'structural');

  const loaded = getEpisodeSpec(dataDir, 'ep_store');
  assert.equal(loaded.ok, true);
  assert.equal(loaded.exists, true);
  assert.equal(loaded.revision, 1);
  assert.equal(loaded.spec.title, 'Neon Rooftop');

  const mcp = createEpisodeSpecMcpHandlers(dataDir);
  const patched = structuredClone(spec);
  patched.shots[0].durationSec = 6;
  const diffRes = await mcp.episode_spec_diff({ projectId: 'ep_store', nextSpec: patched });
  assert.equal(diffRes.ok, true);
  assert.deepEqual(diffRes.diff.staleTargets[0].targets.sort(), ['timeline', 'video']);

  const upsertRes = await mcp.episode_spec_upsert({ projectId: 'ep_store', spec: patched });
  assert.equal(upsertRes.ok, true);
  assert.equal(upsertRes.revision, 2);
});

async function startServer(dataDir) {
  const port = 18800 + Math.floor(Math.random() * 1000);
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

test('HTTP end-to-end smoke check on GET/POST /api/episode-spec and /api/episode-spec/parse-script', async (t) => {
  const dataDir = makeTempDir('reelnode-r22-http-');
  const { child, baseUrl } = await startServer(dataDir);
  t.after(() => {
    child.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  // Parse script
  const parseRes = await fetch(`${baseUrl}/api/episode-spec/parse-script`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      projectId: 'ep_http',
      title: 'HTTP Smoke',
      rawText: '场景1 天台 - 夜\n特写 雨滴\n林小雨：你来了。',
    }),
  });
  assert.equal(parseRes.status, 200);
  const parsed = await parseRes.json();
  assert.equal(parsed.ok, true);
  assert.equal(parsed.spec.shots.length, 1);

  // Save initial spec
  const save1 = await fetch(`${baseUrl}/api/episode-spec`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: 'ep_http', spec: parsed.spec }),
  });
  assert.equal(save1.status, 200);
  const s1 = await save1.json();
  assert.equal(s1.ok, true);
  assert.equal(s1.revision, 1);

  // GET saved spec
  const getRes = await fetch(`${baseUrl}/api/episode-spec?projectId=ep_http`);
  assert.equal(getRes.status, 200);
  const g1 = await getRes.json();
  assert.equal(g1.exists, true);
  assert.equal(g1.spec.title, 'HTTP Smoke');

  // Punctuation-only update -> impact none
  const nextSpec = structuredClone(parsed.spec);
  nextSpec.shots[0].dialogue = '你来了！！！';
  const save2 = await fetch(`${baseUrl}/api/episode-spec`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: 'ep_http', spec: nextSpec }),
  });
  assert.equal(save2.status, 200);
  const s2 = await save2.json();
  assert.equal(s2.revision, 2);
  assert.equal(s2.diff.impact, 'none');
  assert.equal(s2.diff.staleTargets.length, 0);
});

test('validateEpisodeSpec warns on fast Chinese dialogue (> 4 chars/sec) without blocking valid specs', () => {
  const fastSpec = makeBaseSpec('ep_fast');
  fastSpec.shots[0].dialogue = '你必须马上离开这里否则一切都来不及了快走吧';
  fastSpec.shots[0].durationSec = 4;
  fastSpec.shots[1].dialogue = '慢慢来';
  fastSpec.shots[1].durationSec = 4;

  const res = validateEpisodeSpec(fastSpec);
  assert.equal(res.ok, true);
  assert.equal(res.valid, true);
  assert.equal(res.errors.length, 0);
  assert.equal(res.warnings.length, 1);
  assert.equal(res.warnings[0].code, 'DIALOGUE_TOO_FAST_SWALLOW_RISK');
  assert.equal(res.warnings[0].shotId, 'shot_001');
  assert.ok(res.warnings[0].charsPerSec > 4.0);
  assert.ok(res.warnings[0].suggestedMinSec >= 5);

  const normalSpec = makeBaseSpec('ep_normal');
  const normalRes = validateEpisodeSpec(normalSpec);
  assert.equal(normalRes.ok, true);
  assert.equal(normalRes.valid, true);
  assert.equal(normalRes.warnings.length, 0);
});
