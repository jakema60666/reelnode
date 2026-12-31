/**
 * ReelNode R61 — Novel-to-Script (Gate A) & Script-to-Storyboard (Gate B) Tests
 *
 * Strictly fixture-based unit & FSM gate tests. Zero FFmpeg / video rendering.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  validateNovelToScript,
  REQUIRED_SCENE_FIELDS,
  REQUIRED_CONFLICT_FIELDS,
} from '../src/core/novelToScriptGate.js';
import {
  validateScriptToStoryboard,
  REQUIRED_SHOT_FIELDS,
  VALID_SHOT_SIZES,
} from '../src/core/scriptToStoryboardGate.js';
import { FLOW_CLIP_SEC } from '../src/core/segmentRules.js';
import { WARN_RETENTION, BLOCK_RETENTION } from '../src/core/dialogueDensity.js';
import { evaluateStageGuards } from '../src/core/chapterPipelineFsm.js';

const SAMPLE_NOVEL = `
林默推开仓库铁门，雨水顺着衣角滴下。
林默：“硬盘在哪里？你答应过今晚交出来的。”
陈凯冷笑了一声，把钥匙扔进积水里。
陈凯：“急什么？先看看你身后是谁的人。”
林默猛然回头，门外亮起两道车灯。
林默：“你竟然出卖我？”
`;

function makeValidScript() {
  return {
    scenes: [
      {
        sceneId: 'S1',
        sceneNumber: 1,
        intExt: 'INT',
        location: '废旧仓库',
        timeOfDay: '夜',
        characters: ['林默', '陈凯'],
        sceneGoal: '林默逼陈凯交出关键硬盘',
        conflict: {
          goal: '拿到硬盘并全身而退',
          obstacle: '陈凯拒不交出并暗中设伏',
          turn: '门外突然亮起不明车灯，林默意识到被出卖',
        },
        dialogues: [
          { speaker: '林默', text: '硬盘在哪里？你答应过今晚交出来的。' },
          { speaker: '陈凯', text: '急什么？先看看你身后是谁的人。' },
          { speaker: '林默', text: '你竟然出卖我？' },
        ],
        hook: {
          type: 'cliffhanger',
          text: '门外两道车灯逼近，林默被堵死在仓库内',
        },
      },
    ],
  };
}

function makeMultiSceneScript() {
  return {
    scenes: [
      {
        sceneId: 'S1',
        sceneNumber: 1,
        intExt: 'INT',
        location: '废旧仓库',
        timeOfDay: '夜',
        characters: ['林默', '陈凯'],
        sceneGoal: '林默索要硬盘',
        conflict: {
          goal: '拿到硬盘',
          obstacle: '陈凯拖延并挑衅',
          turn: '门外车灯骤亮',
        },
        dialogues: [
          { speaker: '林默', text: '硬盘在哪里？你答应过今晚交出来的。' },
          { speaker: '陈凯', text: '急什么？先看看你身后是谁的人。' },
        ],
      },
      {
        sceneId: 'S2',
        sceneNumber: 2,
        intExt: 'EXT',
        location: '仓库外雨巷',
        timeOfDay: '夜',
        characters: ['林默', '黑衣人'],
        sceneGoal: '林默突出包围',
        conflict: {
          goal: '冲破雨巷封锁',
          obstacle: '黑衣人持棍拦路',
          turn: '林默亮出陈凯掉下的加密密钥',
        },
        dialogues: [
          { speaker: '林默', text: '你竟然出卖我？' },
        ],
        hook: '黑衣人身后传来第二辆车的急刹声',
      },
    ],
  };
}

function makeValidStoryboard() {
  return [
    {
      shotId: 'SH1',
      shotNumber: 1,
      sceneId: 'S1',
      sceneNumber: 1,
      shotSize: '中景',
      camera: '平视推镜',
      action: '林默推开铁门走进仓库，目光锁定陈凯',
      dialogue: '林默：“硬盘在哪里？你答应过今晚交出来的。”',
      durationSec: 5,
    },
    {
      shotId: 'SH2',
      shotNumber: 2,
      sceneId: 'S1',
      sceneNumber: 1,
      shotSize: '近景',
      camera: '低角度固定',
      action: '陈凯冷笑将钥匙扔进积水',
      dialogue: '陈凯：“急什么？先看看你身后是谁的人。”',
      durationSec: 4,
    },
    {
      shotId: 'SH3',
      shotNumber: 3,
      sceneId: 'S2',
      sceneNumber: 2,
      shotSize: '特写',
      camera: '手持跟拍',
      action: '门外雨巷两道车灯骤亮，林默猛然回头',
      dialogue: '林默：“你竟然出卖我？”',
      durationSec: 4,
    },
  ];
}

// ============================================================
// Gate A: Novel -> Script
// ============================================================

test('Gate A exports required scene & conflict constants', () => {
  assert.deepEqual([...REQUIRED_SCENE_FIELDS], [
    'sceneNumber', 'intExt', 'location', 'timeOfDay', 'characters', 'sceneGoal',
  ]);
  assert.deepEqual([...REQUIRED_CONFLICT_FIELDS], ['goal', 'obstacle', 'turn']);
});

test('Gate A passes complete script with full dialogue retention, conflict, hook, and 6 scene fields', () => {
  const res = validateNovelToScript(makeValidScript(), SAMPLE_NOVEL);
  assert.equal(res.ok, true);
  assert.equal(res.passed, true);
  assert.equal(res.blocked, false);
  assert.equal(res.errorCount, 0);
  assert.equal(res.warningCount, 0);
  assert.equal(res.hookFound, true);
  assert.equal(res.hookAtEnding, true);
  assert.equal(res.dialogueDensity.charRetention, 1);
  assert.equal(res.dialogueDensity.thresholds.WARN_RETENTION, WARN_RETENTION);
  assert.equal(res.dialogueDensity.thresholds.BLOCK_RETENTION, BLOCK_RETENTION);
});

test('Gate A blocks empty scenes list', () => {
  const res = validateNovelToScript({ scenes: [] }, SAMPLE_NOVEL);
  assert.equal(res.ok, false);
  assert.equal(res.blocked, true);
  assert.ok(res.issues.some((i) => i.field === 'scenes' && i.severity === 'error'));
});

test('Gate A blocks missing conflict fields (goal / obstacle / turn)', () => {
  const script = makeValidScript();
  script.scenes[0].conflict = { goal: '', obstacle: '', turn: '' };
  script.scenes[0].sceneGoal = '';
  const res = validateNovelToScript(script, SAMPLE_NOVEL);
  assert.equal(res.blocked, true);
  for (const field of ['conflict.goal', 'conflict.obstacle', 'conflict.turn']) {
    const issue = res.issues.find((i) => i.field === field && i.severity === 'error');
    assert.ok(issue, `Expected error for ${field}`);
    assert.equal(issue.sceneId, 'S1');
    assert.equal(issue.sceneNumber, 1);
    assert.equal(issue.category, 'conflict');
  }
});

test('Gate A blocks missing ending hook', () => {
  const script = makeValidScript();
  delete script.scenes[0].hook;
  const res = validateNovelToScript(script, SAMPLE_NOVEL);
  assert.equal(res.blocked, true);
  assert.equal(res.hookFound, false);
  const issue = res.issues.find((i) => i.category === 'hook' && i.severity === 'error');
  assert.ok(issue);
  assert.equal(issue.sceneId, 'S1');
});

test('Gate A warns when hook exists but is NOT at the ending scene', () => {
  const script = makeMultiSceneScript();
  script.scenes[0].hook = '前场提前抛出的悬念';
  delete script.scenes[1].hook;
  const res = validateNovelToScript(script, SAMPLE_NOVEL);
  assert.equal(res.ok, true);
  assert.equal(res.hookFound, true);
  assert.equal(res.hookAtEnding, false);
  assert.ok(res.issues.some((i) => i.category === 'hook' && i.severity === 'warning' && i.sceneId === 'S2'));
});

test('Gate A blocks missing 6 required scene structure fields', () => {
  const res = validateNovelToScript({
    scenes: [
      {
        sceneId: 'S_BAD',
        intExt: 'INVALID',
        location: '',
        timeOfDay: '',
        characters: [],
        sceneGoal: '',
        conflict: { goal: '', obstacle: 'o', turn: 't' },
        dialogues: [
          { speaker: '林默', text: '硬盘在哪里？你答应过今晚交出来的。' },
          { speaker: '陈凯', text: '急什么？先看看你身后是谁的人。' },
          { speaker: '林默', text: '你竟然出卖我？' },
        ],
        hook: '结尾悬念',
      },
    ],
  }, SAMPLE_NOVEL);
  assert.equal(res.blocked, true);
  for (const field of ['sceneNumber', 'intExt', 'location', 'timeOfDay', 'characters', 'sceneGoal']) {
    assert.ok(
      res.issues.some((i) => i.field === field && i.category === 'scene_structure' && i.severity === 'error'),
      `Expected scene_structure error for ${field}`
    );
  }
});

test('Gate A blocks summarized/dropped key dialogue via reused dialogueDensity.js SSOT', () => {
  const script = makeValidScript();
  // Silently delete most dialogue, leaving only one short line (< 75% retention)
  script.scenes[0].dialogues = [{ speaker: '林默', text: '你竟然出卖我？' }];
  const res = validateNovelToScript(script, SAMPLE_NOVEL);
  assert.equal(res.blocked, true);
  assert.ok(res.dialogueDensity.charRetention < BLOCK_RETENTION);
  assert.ok(res.issues.some((i) => i.category === 'dialogue_preservation' && i.severity === 'error'));
});

test('Gate A downgrades dialogue drop to warning when explicitly confirmedTrim + trimReason', () => {
  const script = makeValidScript();
  script.scenes[0].dialogues = [{ speaker: '林默', text: '你竟然出卖我？' }];
  script.confirmedTrim = true;
  script.trimReason = '竖屏节奏压缩，保留核心质问';
  const res = validateNovelToScript(script, SAMPLE_NOVEL);
  assert.equal(res.blocked, false);
  assert.ok(res.issues.some((i) => i.category === 'dialogue_preservation' && i.severity === 'warning'));
});

// ============================================================
// Gate B: Script -> Storyboard
// ============================================================

test('Gate B exports required shot fields and supports standard Chinese/English shot sizes', () => {
  assert.deepEqual([...REQUIRED_SHOT_FIELDS], ['shotSize', 'camera', 'action', 'dialogue', 'durationSec']);
  assert.ok(VALID_SHOT_SIZES.includes('特写'));
  assert.ok(VALID_SHOT_SIZES.includes('CU'));
  assert.equal(FLOW_CLIP_SEC, 8);
});

test('Gate B passes complete storyboard with 100% scene coverage, strict order, 5 fields, <=8s, and full dialogue', () => {
  const res = validateScriptToStoryboard(makeMultiSceneScript(), makeValidStoryboard());
  assert.equal(res.ok, true);
  assert.equal(res.blocked, false);
  assert.equal(res.errorCount, 0);
  assert.equal(res.sceneCoverage, 1);
  assert.equal(res.coveredSceneCount, 2);
  assert.equal(res.missingScenes.length, 0);
  assert.equal(res.dialogueDensity.charRetention, 1);
});

test('Gate B blocks missing scene coverage (< 100%)', () => {
  const shots = makeValidStoryboard().slice(0, 2); // Drops S2 completely
  const res = validateScriptToStoryboard(makeMultiSceneScript(), shots);
  assert.equal(res.blocked, true);
  assert.equal(res.sceneCoverage, 0.5);
  assert.equal(res.missingScenes.length, 1);
  assert.equal(res.missingScenes[0].sceneId, 'S2');
  assert.ok(res.issues.some((i) => i.category === 'scene_coverage' && i.sceneId === 'S2' && i.severity === 'error'));
});

test('Gate B blocks cross-scene mixing within a single shot', () => {
  const shots = makeValidStoryboard();
  shots[0].sceneIds = ['S1', 'S2'];
  const res = validateScriptToStoryboard(makeMultiSceneScript(), shots);
  assert.equal(res.blocked, true);
  assert.ok(res.issues.some((i) => i.category === 'cross_scene_mix' && i.shotId === 'SH1' && i.severity === 'error'));
});

test('Gate B blocks reversed scene order and reversed shot order', () => {
  const shots = [
    { ...makeValidStoryboard()[2], shotNumber: 2 }, // S2 comes first with shotNumber 2
    { ...makeValidStoryboard()[0], shotNumber: 1 }, // S1 comes second with shotNumber 1
    { ...makeValidStoryboard()[1], shotNumber: 3 },
  ];
  const res = validateScriptToStoryboard(makeMultiSceneScript(), shots);
  assert.equal(res.blocked, true);
  assert.ok(res.issues.some((i) => i.category === 'scene_order' && i.severity === 'error'));
  assert.ok(res.issues.some((i) => i.category === 'shot_order' && i.severity === 'error'));
});

test('Gate B blocks missing required 5 fields (shotSize / camera / action / dialogue / durationSec)', () => {
  const res = validateScriptToStoryboard(makeMultiSceneScript(), [
    {
      shotId: 'SH_BAD',
      shotNumber: 1,
      sceneId: 'S1',
      sceneNumber: 1,
      shotSize: '乱写景别',
      camera: '',
      action: '',
      // dialogue omitted (not empty string and not silent: true)
      durationSec: 0,
    },
  ]);
  assert.equal(res.blocked, true);
  const fieldErrs = res.issues.filter((i) => i.category === 'shot_fields' && i.severity === 'error');
  assert.ok(fieldErrs.length >= 4, `Expected >=4 shot_fields errors, got ${fieldErrs.length}`);
  assert.ok(res.issues.some((i) => i.category === 'duration_constraint' && i.severity === 'error'));
});

test('Gate B accepts explicit silent shot with empty dialogue string', () => {
  const script = makeMultiSceneScript();
  const shots = [
    ...makeValidStoryboard(),
    {
      shotId: 'SH4',
      shotNumber: 4,
      sceneId: 'S2',
      sceneNumber: 2,
      shotSize: '全景',
      camera: '高角度拉镜',
      action: '雨夜空巷中车灯逐渐逼近',
      dialogue: '',
      durationSec: 3,
    },
  ];
  const res = validateScriptToStoryboard(script, shots);
  assert.equal(res.ok, true);
  assert.equal(res.errorCount, 0);
});

test('Gate B blocks shot duration exceeding Flow 8s constraint', () => {
  const shots = makeValidStoryboard();
  shots[0].durationSec = 9.5;
  const res = validateScriptToStoryboard(makeMultiSceneScript(), shots);
  assert.equal(res.blocked, true);
  const err = res.issues.find((i) => i.category === 'duration_constraint' && i.shotId === 'SH1');
  assert.ok(err);
  assert.match(err.message, /8s/);
});

test('Gate B blocks dialogue loss relative to source script', () => {
  const shots = makeValidStoryboard().map((s, idx) => (idx < 2 ? { ...s, dialogue: '' } : s));
  const res = validateScriptToStoryboard(makeMultiSceneScript(), shots);
  assert.equal(res.blocked, true);
  assert.ok(res.dialogueDensity.charRetention < BLOCK_RETENTION);
  assert.ok(res.issues.some((i) => i.category === 'dialogue_fidelity' && i.severity === 'error'));
});

// ============================================================
// FSM Integration (assets_ready & storyboard_ready)
// ============================================================

test('FSM blocks assets_ready when novelToScriptReport is blocked, and passes when ok', () => {
  const badScript = makeValidScript();
  delete badScript.scenes[0].hook;
  const badReport = validateNovelToScript(badScript, SAMPLE_NOVEL);
  const blockedEval = evaluateStageGuards('assets_ready', {
    scriptLoaded: true,
    novelToScriptReport: badReport,
  });
  assert.equal(blockedEval.ok, false);
  assert.ok(blockedEval.checks.some((c) => c.id === 'novel_to_script_gate' && c.ok === false));

  const goodReport = validateNovelToScript(makeValidScript(), SAMPLE_NOVEL);
  const passEval = evaluateStageGuards('assets_ready', {
    scriptLoaded: true,
    novelToScriptReport: goodReport,
  });
  assert.equal(passEval.ok, true);
});

test('FSM blocks storyboard_ready when scriptToStoryboardReport is blocked, and passes when ok', () => {
  const badShots = makeValidStoryboard();
  badShots[0].durationSec = 10;
  const badReport = validateScriptToStoryboard(makeMultiSceneScript(), badShots);
  const blockedEval = evaluateStageGuards('storyboard_ready', {
    missingAssets: 0,
    turnaroundVerified: true,
    turnaroundPending: 0,
    turnaroundRejected: 0,
    scriptToStoryboardReport: badReport,
  });
  assert.equal(blockedEval.ok, false);
  assert.ok(blockedEval.checks.some((c) => c.id === 'script_to_storyboard_gate' && c.ok === false));

  const goodReport = validateScriptToStoryboard(makeMultiSceneScript(), makeValidStoryboard());
  const passEval = evaluateStageGuards('storyboard_ready', {
    missingAssets: 0,
    turnaroundVerified: true,
    turnaroundPending: 0,
    turnaroundRejected: 0,
    scriptToStoryboardReport: goodReport,
  });
  assert.equal(passEval.ok, true);
});
