/**
 * ReelNode R106 — dual script/storyboard modes (field default + long):
 * project scriptMode with segment override, long 300-390s long episode
 * (script chars / 500 per minute), segment 8-15s of 2-4 sub-shots (2-6s),
 * segment count ~= target/12s ±20% (warning), 3s-line 6-slot video_prompt
 * compile into dispatch payload, ID binding + @名逐字匹配 lock, retention /
 * narration downgrade in long. Real server, real HTTP, both modes
 * positive + negative.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { validateScriptToStoryboard, planSegments, deriveTargetSeconds } from '../src/core/scriptToStoryboardGate.js';
import { validateNovelToScript } from '../src/core/novelToScriptGate.js';
import {
  normalizeScriptMode, resolveScriptMode, compileLongVideoPrompt,
  validateAtMentionBindings, LONG_VIDEO_PROMPT_SLOTS,
} from '../src/core/scriptMode.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOOPBACK = ['127', '0', '0', '1'].join('.');

const CHARACTERS = [
  {
    id: 'song_zhixia', name: '宋知夏',
    voiceDescription: 'A calm young female voice with a clear northern accent. She speaks at a measured pace, restrained until the accounting turns sharp.',
    voiceDescriptionLabel: 'calm young female, clear northern accent',
    waveformAnchor: 'wave-song-zhixia-v1', voiceId: 'tts_song_001',
  },
  {
    id: 'liu_changgui', name: '刘长贵',
    voiceDescription: 'A gruff middle-aged male voice with a heavy local accent. He blusters loudly, then falters when the ledger appears.',
    voiceDescriptionLabel: 'gruff middle-aged male, heavy accent',
    waveformAnchor: 'wave-liu-changgui-v1', voiceId: 'tts_liu_001',
  },
];
const DIALOGUES = ['凭什么？', '补助归我。', '账先算清。', '存根在这。', '别想糊弄。', '当面说清。'];
const SIZES = ['中景', '近景', '特写', '中景', '近景', '全景'];
const PATTERNS = [[3.5, 4.5, 4], [4.5, 3.5, 4], [4, 3, 5], [5, 4, 3]]; // each segment 12s

function longShots(segmentCount = 28, patterns = PATTERNS) {
  const shots = [];
  const segments = [];
  for (let seg = 0; seg < segmentCount; seg += 1) {
    const pattern = patterns[seg % patterns.length];
    const shotIds = [];
    pattern.forEach((dur, j) => {
      const n = shots.length + 1;
      const dialogue = DIALOGUES[n % DIALOGUES.length];
      const shotId = `SH${n}`;
      shotIds.push(shotId);
      shots.push({
        shotId, shotNumber: n, sceneId: 'tangwu', sceneNumber: 1,
        shotSize: SIZES[n % SIZES.length], camera: '平视固定',
        action: '宋知夏站在八仙桌边抬眼直视刘长贵，手指攥紧盐纸包又慢慢松开。她目光不躲，嘴角抿住，等对方把话说完。',
        dialogue, durationSec: dur,
        characterIds: ['song_zhixia', 'liu_changgui'],
        characters: ['宋知夏', '刘长贵'],
        stateIn: '站立门边，右手攥盐纸包', stateOut: '站立桌边，盐纸包放下',
        gaze: '直视刘长贵眼睛', lighting: '上午窗光左侧入，暖灰色温约4500K',
        sound: { sfx: '堂屋环境底噪，搪瓷缸轻碰桌面', voice: '无' },
        dialogueStress: dialogue.replace(/[，。？！]/g, '').slice(-2),
      });
    });
    segments.push({
      segmentId: `SEG${seg + 1}`, shotIds, characterIds: ['song_zhixia'],
      exitFrame: {
        characters: '宋知夏、刘长贵', handPosition: '右手按在存根上', props: '盐纸包、存根',
        lighting: '上午窗光左侧入', axis: '桌边双人轴线', unfinishedAction: '刘长贵未答话',
      },
    });
  }
  return { shots, segments };
}
const BLOCKING = {
  sceneId: 'tangwu',
  coordinateSystem: { origin: '八仙桌中心', anchors: [{ id: 'table', name: '八仙桌', x: 0, z: 0 }], entrances: [{ id: 'door', name: '堂屋门', x: -2.5, z: 2 }] },
  camera: { id: 'cam_main', name: '主机位', x: 0, z: 6, yawDeg: 180, fovDeg: 45 },
  placements: [
    { characterId: 'song_zhixia', name: '宋知夏', x: -1.5, z: 1, facingDeg: 90, anchorId: 'table', anchorSide: 'left', along: 0.3, posture: 'stand', task: '攥盐纸包' },
    { characterId: 'liu_changgui', name: '刘长贵', x: 1.2, z: -0.5, facingDeg: -90, anchorId: 'table', anchorSide: 'right', along: 0.6, posture: 'sit', task: '端搪瓷缸' },
  ],
  axis: { aId: 'song_zhixia', bId: 'liu_changgui' },
};
function longScenes(shots) {
  return [{
    sceneId: 'tangwu', sceneNumber: 1, name: '刘家堂屋', blocking: BLOCKING,
    dialogues: shots.map((s) => ({ speaker: '宋知夏', text: s.dialogue })),
  }];
}

test('scriptMode resolve: field default, segment override wins, unknown falls back', () => {
  assert.equal(normalizeScriptMode(undefined), 'field');
  assert.equal(normalizeScriptMode('bogus'), 'field');
  assert.equal(resolveScriptMode('long', 'field'), 'field');
  assert.equal(resolveScriptMode('field', 'long'), 'long');
  assert.equal(resolveScriptMode('long', 'bogus'), 'long');
  assert.equal(resolveScriptMode('bogus', null), 'field');
});

test('long target derivation: script chars / 500 per minute, clamp 300-390', () => {
  assert.deepEqual(
    deriveTargetSeconds({ scriptMode: 'long', scriptChars: 2800 }),
    { targetSeconds: 336, targetSource: 'long-derived' },
  );
  assert.equal(deriveTargetSeconds({ scriptMode: 'long', scriptChars: 1000 }).targetSeconds, 300);
  assert.equal(deriveTargetSeconds({ scriptMode: 'long', scriptChars: 9000 }).targetSeconds, 390);
  assert.equal(deriveTargetSeconds({ scriptMode: 'long' }).targetSeconds, 300);
  // field derivation untouched
  assert.deepEqual(deriveTargetSeconds({}), { targetSeconds: 90, targetSource: 'default' });
  assert.equal(deriveTargetSeconds({ dialogueChars: 20, shotCount: 2 }).targetSeconds, 60);
});

test('compileLongVideoPrompt: header + 3s lines with 6 slots and verbatim @名', () => {
  const compiled = compileLongVideoPrompt({
    characters: CHARACTERS,
    scene: { id: 'tangwu', name: '刘家堂屋' },
    shots: [
      { shotId: 'A', durationSec: 4, shotSize: '中景', camera: '平视固定', action: '宋知夏抬眼直视，手指攥紧盐纸包', dialogue: '凭什么？', characterIds: ['song_zhixia'], lighting: '窗光左侧入', sound: { sfx: '环境底噪', voice: '无' } },
      { shotId: 'B', durationSec: 4, shotSize: '近景', camera: '固定', action: '刘长贵僵住，目光躲闪', dialogue: '', characterIds: ['liu_changgui'] },
      { shotId: 'C', durationSec: 4, shotSize: '特写', camera: '推镜', action: '宋知夏把存根拍在桌上', dialogue: '存根在这。', characterIds: ['song_zhixia'] },
    ],
  });
  assert.equal(compiled.header, '出场人物：@宋知夏、@刘长贵；场景：@刘家堂屋。');
  assert.equal(compiled.lineCount, 4); // 12s / 3s
  assert.deepEqual(compiled.slots, [...LONG_VIDEO_PROMPT_SLOTS]);
  assert.match(compiled.lines[0], /^0-3秒：场景@刘家堂屋；景别\/运镜：中景，平视固定；主体动作·表情：@宋知夏，/);
  assert.match(compiled.lines[0], /对白\/旁白：宋知夏说：「凭什么？」；声音\/转场·氛围光线：/);
  assert.match(compiled.lines[3], /^9-12秒：/);
  const check = validateAtMentionBindings({
    texts: [compiled.video_prompt],
    bindings: { characters: CHARACTERS, scenes: [{ id: 'tangwu', name: '刘家堂屋' }] },
  });
  assert.equal(check.ok, true, JSON.stringify(check.mismatches));
  const bad = validateAtMentionBindings({
    texts: ['@知夏，站在桌边'],
    bindings: { characters: CHARACTERS },
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.mismatches[0].mention, '知夏');
  // long mode writes @小明低头看手机 with no separator: bound-name prefix matches
  const prefix = validateAtMentionBindings({
    texts: ['@宋知夏站在八仙桌边抬眼直视'],
    bindings: { characters: CHARACTERS },
  });
  assert.equal(prefix.ok, true, JSON.stringify(prefix.mismatches));
});

test('long gate positive: 28 segments x 12s = 336s long episode passes production', () => {
  const { shots, segments } = longShots(28);
  const r = validateScriptToStoryboard(longScenes(shots), { shots, segments }, {
    production: true, scriptMode: 'long', scriptChars: 2800, characters: CHARACTERS,
  });
  assert.equal(r.scriptMode, 'long');
  assert.equal(r.targetSeconds, 336);
  assert.equal(r.targetSource, 'long-derived');
  assert.equal(r.totalDurationSec, 336);
  assert.equal(r.segmentCountCheck.actualSegments, 28);
  assert.equal(r.segmentCountCheck.withinTolerance, true);
  assert.equal(r.blocked, false, JSON.stringify(r.issues.filter((i) => i.severity === 'error').slice(0, 3)));
});

test('long gate negatives: short episode, @名 mismatch, sub-shot >6s all block', () => {
  const { shots, segments } = longShots(4); // 48s: field floor fails, long band fails harder
  const short = validateScriptToStoryboard(longScenes(shots), { shots, segments }, {
    production: true, scriptMode: 'long', scriptChars: 2800, characters: CHARACTERS,
  });
  assert.equal(short.blocked, true);
  assert.ok(short.issues.some((i) => i.category === 'episode_floor' && i.severity === 'error' && /300-390/.test(i.message)));

  const full = longShots(28);
  full.segments[0].video_prompt = '出场人物：@知夏；场景：@刘家堂屋。\n0-3秒：@知夏站在桌边。';
  const atBad = validateScriptToStoryboard(longScenes(full.shots), full, {
    production: true, scriptMode: 'long', scriptChars: 2800, characters: CHARACTERS,
  });
  assert.equal(atBad.blocked, true);
  assert.ok(atBad.issues.some((i) => i.category === 'long_at_mention' && i.severity === 'error'));

  const long = longShots(28);
  long.shots[0].durationSec = 7;
  const subBad = validateScriptToStoryboard(longScenes(long.shots), long, {
    production: true, scriptMode: 'long', scriptChars: 2800, characters: CHARACTERS,
  });
  assert.ok(subBad.issues.some((i) => i.category === 'long_subshot_duration' && i.severity === 'error'));
});

test('long segment count deviation is a warning, not a block', () => {
  const { shots, segments } = longShots(42, [[2.5, 2.5, 3]]); // 42 x 8s = 336s, expected 28 segments
  const r = validateScriptToStoryboard(longScenes(shots), { shots, segments }, {
    production: true, scriptMode: 'long', scriptChars: 2800, characters: CHARACTERS,
  });
  assert.equal(r.segmentCountCheck.withinTolerance, false);
  assert.ok(r.issues.some((i) => i.category === 'long_segment_count' && i.severity === 'warning'));
  assert.equal(r.issues.some((i) => i.category === 'long_segment_count' && i.severity === 'error'), false);
});

test('retention + narration: field blocks/warns, long downgrades to hint', () => {
  const { shots, segments } = longShots(28);
  const scenes = [{
    sceneId: 'tangwu', sceneNumber: 1, name: '刘家堂屋',
    dialogues: [
      ...Array.from({ length: 60 }, () => ({
        speaker: '宋知夏',
        text: '这一段原文台词非常长，长到分镜里根本没有保留下来，保留率必然跌破阻断线。',
      })),
      { speaker: '旁白', text: '这一段旁白也非常非常长，超过了十二个字的配额上限还要继续写。' },
      { speaker: '旁白', text: '第二处旁白同样很长很长，继续超过配额上限不停地写下去。' },
    ],
  }];
  const long = validateScriptToStoryboard(scenes, { shots, segments }, {
    production: true, scriptMode: 'long', scriptChars: 2800, characters: CHARACTERS,
  });
  assert.equal(long.issues.some((i) => i.category === 'dialogue_fidelity' && i.severity === 'error'), false);
  assert.ok(long.issues.some((i) => i.category === 'dialogue_fidelity' && i.severity === 'warning'));
  assert.equal(long.issues.some((i) => i.category === 'narration_quota'), false);
  assert.ok(long.narrationQuota.voCount >= 2);

  const field = validateScriptToStoryboard(scenes, { shots, segments }, {
    production: true, targetSeconds: 336, characters: CHARACTERS,
  });
  assert.equal(field.scriptMode, 'field');
  assert.ok(field.issues.some((i) => i.category === 'dialogue_fidelity' && i.severity === 'error'));
  assert.ok(field.issues.some((i) => i.category === 'narration_quota' && i.severity === 'warning'));
});

test('novel gate long: target from script chars, retention hint only', () => {
  const script = {
    scriptMode: 'long', scriptChars: 2800,
    scenes: [{
      sceneId: 'S1', sceneNumber: 1, intExt: 'INT', location: '堂屋', timeOfDay: '上午',
      characters: ['宋知夏'], sceneGoal: '算账', conflict: { goal: 'a', obstacle: 'b', turn: 'c' },
      dialogues: [{ speaker: '宋知夏', text: '凭什么？' }],
      hook: { type: 'cliffhanger', text: '巴掌停在半空' },
    }],
  };
  const r = validateNovelToScript(script, '宋知夏：这一句原文台词很长很长很长，剧本里只保留了三个字，保留率很低。', { production: true });
  assert.equal(r.scriptMode, 'long');
  assert.equal(r.targetSeconds, 336);
  assert.equal(r.targetSource, 'long-derived');
  assert.equal(r.issues.some((i) => i.category === 'dialogue_preservation' && i.severity === 'error'), false);
  assert.equal(r.issues.some((i) => i.category === 'episode_floor'), false);
});

test('planSegments tags scriptMode and keeps 8-15s / 2-4 sub-shots in both modes', () => {
  const shots = [3, 4, 5, 2.5, 4.5, 3.5, 6, 2].map((dur, i) => ({ shotId: `S${i + 1}`, sceneId: 'A', durationSec: dur }));
  for (const mode of ['field', 'long']) {
    const segs = planSegments(shots, { scriptMode: mode });
    assert.ok(segs.every((s) => s.scriptMode === mode));
    assert.ok(segs.every((s) => s.shotIds.length >= 2 && s.shotIds.length <= 4 && s.durationSec <= 15));
  }
});

function startServer(dataDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(REPO_ROOT, 'server/index.mjs')], {
      cwd: REPO_ROOT,
      env: { ...process.env, HOST: LOOPBACK, PORT: '0', DATA_DIR: dataDir, REELNODE_ACCESS_TOKEN: '', REELNODE_CORS_ORIGIN: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`server start timeout: ${out}`)); }, 20000);
    child.stdout.on('data', (d) => {
      out += d;
      const m = out.match(new RegExp(`http://${LOOPBACK.replace(/\./g, '\\.')}:(\\d+)`));
      if (m) { clearTimeout(timer); resolve({ child, base: `http://${LOOPBACK}:${m[1]}` }); }
    });
    child.stderr.on('data', (d) => { out += d; });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`server exited ${code}: ${out}`)); });
  });
}

function longSpec(projectId, segmentCount = 28) {
  const { shots, segments } = longShots(segmentCount);
  return {
    version: '1.0', projectId, entryKind: 'storyboard', title: '重生七六第一章 长集',
    aspectRatio: '9:16', scriptMode: 'long', scriptChars: 2800,
    characters: CHARACTERS, scenes: [{ id: 'tangwu', name: '刘家堂屋', blocking: BLOCKING }],
    shots: shots.map((s) => ({ ...s, order: s.shotNumber })),
    segments,
  };
}
function fieldSpec(projectId, durations) {
  const dialogues = ['知夏，下乡名额你替大鹏去。', '凭什么？他才是哥哥。', '少说两句，为这个家好。', '补助归我，账先算清。'];
  return {
    version: '1.0', projectId, entryKind: 'storyboard', title: '短集',
    aspectRatio: '9:16', characters: CHARACTERS, scenes: [{ id: 'tangwu', name: '刘家堂屋', blocking: BLOCKING }],
    shots: durations.map((dur, i) => ({
      shotId: `SH${i + 1}`, sceneId: 'tangwu', order: i + 1, shotSize: SIZES[i % SIZES.length],
      camera: '平视固定',
      action: '宋知夏站在八仙桌边抬眼直视刘长贵，手指攥紧盐纸包又慢慢松开。她目光不躲，嘴角抿住，等对方把话说完。',
      dialogue: dialogues[i % dialogues.length], durationSec: dur,
      stateIn: '站立门边，右手攥盐纸包', stateOut: '站立桌边，盐纸包放下',
      gaze: '直视刘长贵眼睛', lighting: '上午窗光左侧入，暖灰色温约4500K',
      sound: { sfx: '堂屋环境底噪', voice: '无' },
      dialogueStress: dialogues[i % dialogues.length].replace(/[，。？！]/g, '').slice(-2),
      ...(dur > 6 ? { actionPhases: ['起始站定抬眼', '过程开口发问', '反应对方僵住', '出口目光不躲'] } : {}),
    })),
  };
}

test('HTTP episode-spec: field pos/neg and long pos/neg through production gate', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r106-'));
  const { child, base } = await startServer(dataDir);
  const post = async (projectId, spec) => {
    const res = await fetch(`${base}/api/episode-spec`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId, spec }),
    });
    return { status: res.status, body: await res.json() };
  };
  try {
    // field positive: ~84s expanded episode passes, mode defaults to field
    const fieldPos = await post('r106field', fieldSpec('r106field', [8, 7.5, 5, 6, 5.5, 7, 7, 6.5, 3, 7.5]));
    assert.equal(fieldPos.status, 200, JSON.stringify(fieldPos.body).slice(0, 500));
    assert.equal(fieldPos.body.spec.scriptMode, 'field');
    assert.equal(fieldPos.body.storyboardGate.scriptMode, 'field');

    // field negative: 48s metronome episode blocked, not persisted
    const fieldNeg = await post('r106fieldneg', fieldSpec('r106fieldneg', Array(12).fill(4)));
    assert.equal(fieldNeg.status, 422, JSON.stringify(fieldNeg.body).slice(0, 400));
    assert.equal(fieldNeg.body.code, 'STORYBOARD_GATE_BLOCKED');
    const fieldNegGet = await (await fetch(`${base}/api/episode-spec?projectId=r106fieldneg`)).json();
    assert.equal(fieldNegGet.exists, false);

    // long positive: 336s long episode passes and persists scriptMode
    const longPos = await post('r106long', longSpec('r106long'));
    assert.equal(longPos.status, 200, JSON.stringify(longPos.body).slice(0, 600));
    assert.equal(longPos.body.spec.scriptMode, 'long');
    assert.equal(longPos.body.storyboardGate.targetSeconds, 336);
    assert.equal(longPos.body.storyboardGate.blocked, false);
    const longGet = await (await fetch(`${base}/api/episode-spec?projectId=r106long`)).json();
    assert.equal(longGet.spec.scriptMode, 'long');
    assert.equal(longGet.spec.scriptChars, 2800);

    // long negative 1: @名 mismatch blocks, not persisted
    const atSpec = longSpec('r106longneg');
    atSpec.segments[0].video_prompt = '出场人物：@知夏；场景：@刘家堂屋。\n0-3秒：@知夏站在桌边。';
    const atNeg = await post('r106longneg', atSpec);
    assert.equal(atNeg.status, 422, JSON.stringify(atNeg.body).slice(0, 500));
    assert.ok(atNeg.body.storyboardGate.issues.some((i) => i.category === 'long_at_mention' && i.severity === 'error'));
    const atGet = await (await fetch(`${base}/api/episode-spec?projectId=r106longneg`)).json();
    assert.equal(atGet.exists, false);

    // long negative 2: short episode (48s) blocks on the 300-390 band
    const shortNeg = await post('r106longshort', longSpec('r106longshort', 4));
    assert.equal(shortNeg.status, 422, JSON.stringify(shortNeg.body).slice(0, 500));
    assert.ok(shortNeg.body.storyboardGate.issues.some((i) => i.category === 'episode_floor' && i.severity === 'error'));
  } finally {
    child.kill('SIGKILL');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('HTTP bridge dispatch: long compiles video_prompt, @名 mismatch 422', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r106-dispatch-'));
  const { child, base } = await startServer(dataDir);
  const dispatch = async (body) => {
    const res = await fetch(`${base}/api/bridge/dispatch`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  try {
    const ok = await dispatch({
      projectId: 'r106dispatch', nodeId: 'seg1', kind: 'video', providerId: 'omni-flow-web',
      prompt: '', projectScriptMode: 'long',
      characters: CHARACTERS, scene: { id: 'tangwu', name: '刘家堂屋' },
      segmentShots: [
        { shotId: 'A', durationSec: 4, shotSize: '中景', camera: '平视固定', action: '宋知夏抬眼直视，手指攥紧盐纸包', dialogue: '凭什么？', characterIds: ['song_zhixia'] },
        { shotId: 'B', durationSec: 4, shotSize: '近景', camera: '固定', action: '刘长贵僵住，目光躲闪', dialogue: '', characterIds: ['liu_changgui'] },
        { shotId: 'C', durationSec: 4, shotSize: '特写', camera: '推镜', action: '宋知夏把存根拍在桌上', dialogue: '存根在这。', characterIds: ['song_zhixia'] },
      ],
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.body).slice(0, 600));
    assert.equal(ok.body.scriptMode, 'long');
    assert.match(ok.body.job.video_prompt, /^出场人物：@宋知夏、@刘长贵；场景：@刘家堂屋。/m);
    assert.match(ok.body.job.video_prompt, /^0-3秒：场景@刘家堂屋；景别\/运镜：/m);
    assert.match(ok.body.job.video_prompt, /^9-12秒：/m);
    assert.equal(ok.body.job.scriptMode, 'long');
    const onDisk = JSON.parse(fs.readFileSync(
      path.join(dataDir, 'projects', 'r106dispatch', 'bridge', 'outbox', `${ok.body.job.jobId}.json`), 'utf8'));
    assert.equal(onDisk.video_prompt, ok.body.job.video_prompt);

    const bad = await dispatch({
      projectId: 'r106dispatch', nodeId: 'seg2', kind: 'video', providerId: 'omni-flow-web',
      prompt: '@知夏站在桌边', projectScriptMode: 'long',
      video_prompt: '出场人物：@知夏。\n0-3秒：@知夏站在桌边。',
      characters: CHARACTERS,
    });
    assert.equal(bad.status, 422, JSON.stringify(bad.body).slice(0, 500));
    assert.equal(bad.body.code, 'LONG_AT_MENTION_MISMATCH');

    // segment override: project field + segment long compiles too;
    // unknown mode falls back to field and does not compile/block.
    const override = await dispatch({
      projectId: 'r106dispatch', nodeId: 'seg3', kind: 'video', providerId: 'omni-flow-web',
      prompt: '', projectScriptMode: 'field', scriptMode: 'long',
      characters: CHARACTERS, scene: { id: 'tangwu', name: '刘家堂屋' },
      segmentShots: [
        { shotId: 'A', durationSec: 6, shotSize: '中景', camera: '固定', action: '宋知夏抬眼直视', dialogue: '凭什么？', characterIds: ['song_zhixia'] },
        { shotId: 'B', durationSec: 6, shotSize: '近景', camera: '固定', action: '刘长贵僵住', dialogue: '', characterIds: ['liu_changgui'] },
      ],
    });
    assert.equal(override.status, 200, JSON.stringify(override.body).slice(0, 500));
    assert.equal(override.body.scriptMode, 'long');

    const fallback = await dispatch({
      projectId: 'r106dispatch', nodeId: 'seg4', kind: 'video', providerId: 'omni-flow-web',
      prompt: '@知夏站在桌边开口说话', scriptMode: 'bogus',
    });
    assert.equal(fallback.status, 200, JSON.stringify(fallback.body).slice(0, 500));
    assert.equal(fallback.body.scriptMode, 'field');
  } finally {
    child.kill('SIGKILL');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('R106 legacy scriptMode values migrate to functional names', () => {
  assert.equal(normalizeScriptMode('laoli'), 'field');
  assert.equal(normalizeScriptMode('huobao'), 'long');
  assert.equal(normalizeScriptMode('field'), 'field');
  assert.equal(normalizeScriptMode('long'), 'long');
  assert.equal(resolveScriptMode('huobao', undefined), 'long');
  assert.equal(resolveScriptMode('long', 'laoli'), 'field');
  assert.equal(deriveTargetSeconds({ scriptMode: 'huobao', scriptChars: 3000 }).targetSource, 'long-derived');
});
