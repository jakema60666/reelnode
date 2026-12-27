import test from 'node:test';
import assert from 'node:assert/strict';

import {
  validateDialogueNaturalization,
  validateAddressLedger,
  validateFactChain,
  validateOpeningHook,
  validateLaoliP1DialogueFact,
  formatLaoliP1DialogueFactReport,
  FACT_CLASSIFICATIONS,
  KEY_SETTING_KINDS,
} from '../src/core/laoliP1DialogueFact.js';

const codes = (res) => res.issues.map((i) => i.code);
const has = (res, code, severity) =>
  res.issues.some((i) => i.code === code && (!severity || i.severity === severity));

// ---------------- 称呼账本 ADDRESS_LEDGER ----------------

test('address: stable ledger with trigger change passes', () => {
  const res = validateAddressLedger({
    ledger: [
      { speaker: '林默', target: '陈默', address: '陈先生', stage: '初识', forbidden: ['老陈'] },
      { speaker: '林默', target: '陈默', address: '老陈', stage: '熟识', trigger: '共同经历生死后互认', behaviorChanged: true },
      { speaker: '苏晴', target: '陈默', address: '陈队', stage: '熟识' },
    ],
    usages: [{ speaker: '林默', target: '陈默', addressUsed: '老陈', stage: '熟识' }],
  });
  assert.equal(res.status, 'pass', JSON.stringify(res.issues));
});

test('address: same-stage drift is error', () => {
  const res = validateAddressLedger([
    { speaker: '林默', target: '陈默', address: '陈先生', stage: '初识' },
    { speaker: '林默', target: '陈默', address: '老陈', stage: '初识' },
  ]);
  assert.ok(has(res, 'ADDRESS_UNSTABLE_SAME_STAGE', 'error'));
  assert.equal(res.ok, false);
});

test('address: cross-stage change without trigger is error', () => {
  const res = validateAddressLedger([
    { speaker: '林默', target: '陈默', address: '陈先生', stage: '初识' },
    { speaker: '林默', target: '陈默', address: '老陈', stage: '熟识' },
  ]);
  assert.ok(has(res, 'ADDRESS_CHANGE_WITHOUT_TRIGGER', 'error'));
});

test('address: forbidden address in ledger is error', () => {
  const res = validateAddressLedger([
    { speaker: '林默', target: '陈默', address: '陈总', stage: '初识', forbidden: ['陈总'] },
  ]);
  assert.ok(has(res, 'FORBIDDEN_ADDRESS', 'error'));
});

test('address: forbidden address in actual usage is error', () => {
  const res = validateAddressLedger({
    ledger: [{ speaker: '林默', target: '陈默', address: '陈先生', stage: '初识', forbidden: ['老陈'] }],
    usages: [{ speaker: '林默', target: '陈默', addressUsed: '老陈', stage: '初识' }],
  });
  assert.ok(has(res, 'FORBIDDEN_ADDRESS', 'error'));
});

test('address: same address from different speakers warns (no distinction)', () => {
  const res = validateAddressLedger([
    { speaker: '林默', target: '陈默', address: '老陈', stage: '熟识' },
    { speaker: '苏晴', target: '陈默', address: '老陈', stage: '熟识' },
  ]);
  assert.ok(has(res, 'ADDRESS_NOT_DISTINGUISHED', 'warning'));
  assert.equal(res.ok, true);
});

test('address: ADDRESS_ONLY_SHIFT flagged when no behavior change', () => {
  const res = validateAddressLedger([
    { speaker: '林默', target: '陈默', address: '老陈', stage: '熟识', previousAddress: '陈先生', behaviorChanged: false },
  ]);
  assert.ok(has(res, 'ADDRESS_ONLY_SHIFT', 'warning'));
});

test('address: usage drift vs ledger warns; empty ledger warns not errors', () => {
  const drift = validateAddressLedger({
    ledger: [{ speaker: '林默', target: '陈默', address: '陈先生', stage: '初识' }],
    usages: [{ speaker: '林默', target: '陈默', addressUsed: '默哥', stage: '初识' }],
  });
  assert.ok(has(drift, 'ADDRESS_USAGE_DRIFT', 'warning'));
  const empty = validateAddressLedger({});
  assert.ok(has(empty, 'ADDRESS_LEDGER_EMPTY', 'warning'));
  assert.equal(empty.ok, true);
});

test('address: incomplete entry is error', () => {
  const res = validateAddressLedger([{ speaker: '林默', address: '老陈' }]);
  assert.ok(has(res, 'ADDRESS_LEDGER_INCOMPLETE', 'error'));
});

// ---------------- 台词拟人化 C28a-c ----------------

test('dialogue modern: natural colloquial lines pass', () => {
  const res = validateDialogueNaturalization({
    genre: '现代',
    dialogues: [
      { speaker: '林默', text: '哎，你先别走啊，等等我嘛。' },
      { speaker: '苏晴', text: '走走走，再不走就赶不上啦！' },
    ],
  });
  assert.equal(res.status, 'pass', JSON.stringify(res.issues));
});

test('dialogue modern: officialese is C28a warning', () => {
  const res = validateDialogueNaturalization({
    genre: 'modern',
    dialogues: [{ speaker: '林默', text: '综上所述，相关部门务必切实落实到位。' }],
  });
  assert.ok(has(res, 'OFFICIALESE_TONE', 'warning'));
});

test('dialogue modern: stacked written connectives warn, single one does not', () => {
  const stacked = validateDialogueNaturalization({
    genre: '都市',
    dialogues: [{ speaker: '林默', text: '因此，关于这件事是否以及如何处理，须再议。' }],
  });
  assert.ok(has(stacked, 'WRITTEN_CONNECTIVES', 'warning'));
  const single = validateDialogueNaturalization({
    genre: '都市',
    dialogues: [{ speaker: '林默', text: '因此我先走啦。' }],
  });
  assert.ok(!has(single, 'WRITTEN_CONNECTIVES'));
});

test('dialogue period: modern word intrusion warns, classical concision does not', () => {
  const bad = validateDialogueNaturalization({
    genre: '古装',
    dialogues: [{ speaker: '沈清璃', text: '此事逻辑漏洞颇多，情绪价值不足。' }],
  });
  assert.ok(has(bad, 'MODERN_WORD_IN_PERIOD', 'warning'));
  const good = validateDialogueNaturalization({
    genre: '古装',
    dialogues: [{ speaker: '沈清璃', text: '君既无意，妾便告辞。山高水长，后会无期。' }],
  });
  assert.ok(!has(good, 'MODERN_WORD_IN_PERIOD'));
  assert.equal(good.status, 'pass', JSON.stringify(good.issues));
});

test('dialogue: unknown genre skips genre wordlists (no fabrication)', () => {
  const res = validateDialogueNaturalization({
    dialogues: [{ speaker: '林默', text: '综上所述，逻辑漏洞很多呀。' }],
  });
  assert.equal(res.summary.genre, 'unknown');
  assert.ok(!has(res, 'OFFICIALESE_TONE'));
  assert.ok(!has(res, 'MODERN_WORD_IN_PERIOD'));
});

test('dialogue C28b: long line without fragments warns; with fragments passes', () => {
  const clean = '我已经把所有的事情都安排妥当了你只需要按照原来的计划一步一步往前走就不会出现任何问题。';
  assert.ok([...clean].length >= 40);
  const bad = validateDialogueNaturalization({ genre: '现代', dialogues: [{ speaker: '林默', text: clean }] });
  assert.ok(has(bad, 'NO_SPEECH_FRAGMENTS', 'warning'));
  const good = validateDialogueNaturalization({
    genre: '现代',
    dialogues: [{ speaker: '林默', text: '我吧，已经把事儿都安排好了，你就——你就按原计划走，啊，不会有事的。' }],
  });
  assert.ok(!has(good, 'NO_SPEECH_FRAGMENTS'));
});

test('dialogue C28b: verdict/silent-scene annotation exempts fragment check', () => {
  const clean = '我已经把所有的事情都安排妥当了你只需要按照原来的计划一步一步往前走就不会出现任何问题。';
  for (const line of [
    { speaker: '法官', text: clean, tags: ['宣判'] },
    { speaker: '法官', text: clean, sceneType: '静场' },
    { speaker: '法官', text: `【本段为静场宣判段·刻意书面】${clean}` },
    { speaker: '法官', text: clean, exempt: true },
  ]) {
    const res = validateDialogueNaturalization({ genre: '现代', dialogues: [line] });
    assert.ok(!has(res, 'NO_SPEECH_FRAGMENTS'), JSON.stringify(line));
    assert.equal(res.summary.exemptCount, 1);
  }
});

test('dialogue C28c: long sentence without pause punctuation warns', () => {
  const res = validateDialogueNaturalization({
    genre: '现代',
    dialogues: [{ speaker: '林默', text: '他昨天晚上一个人悄悄去了城东那座废弃多年的旧仓库里面啊。' }],
  });
  assert.ok(has(res, 'LONG_SENTENCE_NO_PAUSE', 'warning'));
});

test('dialogue: same-voice speakers warn', () => {
  const mk = (speaker) => ([
    { speaker, text: '这件事情我已经想清楚了，明天就去处理。' },
    { speaker, text: '你不用担心后续的问题，我会全部安排好。' },
  ]);
  const res = validateDialogueNaturalization({
    genre: '现代',
    dialogues: [...mk('林默'), ...mk('苏晴')],
  });
  assert.ok(has(res, 'SAME_VOICE', 'warning'), JSON.stringify(res.issues));
});

test('dialogue: distinct voices do not warn same-voice', () => {
  const res = validateDialogueNaturalization({
    genre: '现代',
    dialogues: [
      { speaker: '林默', text: '啊？真的假的！' },
      { speaker: '林默', text: '哎哟喂，你可吓死我了嘛！' },
      { speaker: '苏晴', text: '合同第三条写得很清楚，违约方须在三十日内完成全部赔偿并承担相应责任。' },
      { speaker: '苏晴', text: '我已经核对过三遍账目，每一笔支出都有对应的凭证和审批记录可查。' },
    ],
  });
  assert.ok(!has(res, 'SAME_VOICE'), JSON.stringify(res.issues));
});

test('dialogue: embedded address ledger merges into naturalization result', () => {
  const res = validateDialogueNaturalization({
    genre: '现代',
    dialogues: [{ speaker: '林默', text: '老陈，你来啦。' }],
    addressLedger: [{ speaker: '林默', target: '陈默', address: '老陈', stage: '初识', forbidden: ['老陈'] }],
  });
  assert.ok(has(res, 'FORBIDDEN_ADDRESS', 'error'));
});

// ---------------- 事实权威链 ----------------

test('fact: well-formed five-class chain passes', () => {
  const res = validateFactChain({
    claims: [
      { id: 'F1', classification: 'FACT', text: '陈默是镖局少主', sourceRef: '原文第3章' },
      { id: 'I1', classification: 'INFERENCE', text: '他可能怕水', sourceRef: '原文第5章避水描写' },
      { id: 'A1', classification: 'ASSUMPTION', text: '假设镖局在城东' },
      { id: 'U1', classification: 'USER_OVERRIDE', text: '年龄改大两岁', approvedBy: '用户' },
      { id: 'O1', classification: 'OPEN_ITEM', text: '师父下落不明' },
    ],
    registeredSettings: [{ id: 'S1', name: '造化古匣' }],
    additions: [{ id: 'S1', kind: 'ability', name: '造化古匣' }],
    deletions: [{ id: 'D1', kind: 'keyEvent', name: '夜袭镖局', reason: '合并入第2集', approvedBy: '用户' }],
    sourceCharacters: [{ name: '陈默', main: true, evidence: ['第3章出场'] }],
    registeredCharacters: [{ name: '陈默', evidence: ['第3章出场'] }],
  });
  assert.equal(res.status, 'pass', JSON.stringify(res.issues));
  assert.equal(res.summary.characterCoverage, 1);
  assert.deepEqual(Object.keys(res.summary.byClassification).sort(), [...FACT_CLASSIFICATIONS].sort());
});

test('fact: FACT without sourceRef is error', () => {
  const res = validateFactChain({ claims: [{ id: 'F1', classification: 'FACT', text: '他是卧底' }] });
  assert.ok(has(res, 'FACT_WITHOUT_SOURCE', 'error'));
});

test('fact: missing/invalid classification is error', () => {
  const res = validateFactChain({ claims: [{ id: 'X1', text: '无分类' }, { id: 'X2', classification: 'GUESS', text: '乱分类' }] });
  assert.equal(codes(res).filter((c) => c === 'FACT_CLASSIFICATION_INVALID').length, 2);
});

test('fact: inference without basis and override without approver warn', () => {
  const res = validateFactChain({
    claims: [
      { id: 'I1', classification: 'INFERENCE', text: '推断' },
      { id: 'U1', classification: 'USER_OVERRIDE', text: '覆盖' },
    ],
  });
  assert.ok(has(res, 'INFERENCE_WITHOUT_BASIS', 'warning'));
  assert.ok(has(res, 'USER_OVERRIDE_WITHOUT_APPROVER', 'warning'));
  assert.equal(res.ok, true);
});

test('fact: OPEN_ITEM used as fact is error', () => {
  const res = validateFactChain({
    claims: [{ id: 'O1', classification: 'OPEN_ITEM', text: '谜底', usedAsFact: true }],
  });
  assert.ok(has(res, 'OPEN_ITEM_USED_AS_FACT', 'error'));
});

test('fact: unregistered key-setting additions error for all six kinds', () => {
  for (const kind of KEY_SETTING_KINDS) {
    const res = validateFactChain({ additions: [{ name: `私造${kind}`, kind }] });
    assert.ok(has(res, 'UNREGISTERED_KEY_SETTING', 'error'), kind);
  }
  const cn = validateFactChain({ additions: [{ name: '私造身份', kind: '身份' }] });
  assert.ok(has(cn, 'UNREGISTERED_KEY_SETTING', 'error'));
});

test('fact: registered key setting and non-key addition pass', () => {
  const res = validateFactChain({
    registeredSettings: ['古匣九纹'],
    additions: [
      { name: '古匣九纹', kind: 'ability' },
      { name: '路边茶摊', kind: 'location' },
      { name: '已登记关系', kind: 'relationship', registered: true },
    ],
  });
  assert.equal(res.status, 'pass', JSON.stringify(res.issues));
});

test('fact: new key claim inside claims also blocked when unregistered', () => {
  const res = validateFactChain({
    claims: [{ id: 'C1', classification: 'ASSUMPTION', text: '他其实是皇子', kind: 'identity', isNew: true }],
  });
  assert.ok(has(res, 'UNREGISTERED_KEY_SETTING', 'error'));
});

test('fact: deleting key event/foreshadowing without reason+approval is error', () => {
  for (const del of [
    { id: 'D1', kind: 'keyEvent', name: '夜袭' },
    { id: 'D2', kind: '伏笔', name: '断剑', reason: '太长' },
    { id: 'D3', critical: true, name: '决战', approvedBy: '用户' },
  ]) {
    const res = validateFactChain({ deletions: [del] });
    assert.ok(has(res, 'DELETION_WITHOUT_AUDIT', 'error'), JSON.stringify(del));
  }
  const okRes = validateFactChain({
    deletions: [{ id: 'D4', kind: 'foreshadowing', name: '断剑', reason: '改至第5集回收', approved: true }],
  });
  assert.equal(okRes.status, 'pass', JSON.stringify(okRes.issues));
});

test('fact: non-key deletion without reason warns only', () => {
  const res = validateFactChain({ deletions: [{ id: 'D1', name: '赶路过场' }] });
  assert.ok(has(res, 'DELETION_WITHOUT_REASON', 'warning'));
  assert.equal(res.ok, true);
});

test('fact: source character coverage grading (main error / minor warning)', () => {
  const res = validateFactChain({
    sourceCharacters: [
      { name: '陈默', main: true, evidence: ['出场'] },
      { name: '路人甲', evidence: ['出场'] },
      { name: '苏晴', main: true },
      { name: '店小二' },
    ],
    registeredCharacters: [{ name: '苏晴' }, { name: '店小二' }],
  });
  const byChar = Object.fromEntries(
    res.issues.filter((i) => i.character).map((i) => [i.character, `${i.code}:${i.severity}`]),
  );
  assert.equal(byChar['陈默'], 'SOURCE_CHARACTER_UNREGISTERED:error');
  assert.equal(byChar['路人甲'], 'SOURCE_CHARACTER_UNREGISTERED:warning');
  assert.equal(byChar['苏晴'], 'CHARACTER_WITHOUT_EVIDENCE:error');
  assert.equal(byChar['店小二'], 'CHARACTER_WITHOUT_EVIDENCE:warning');
  assert.equal(res.summary.characterCoverage, 0);
});

test('fact: empty chain warns, does not fabricate', () => {
  const res = validateFactChain({});
  assert.ok(has(res, 'FACT_CHAIN_EMPTY', 'warning'));
  assert.equal(res.ok, true);
});

// ---------------- 第 1 集首 10 秒 ----------------

const GOOD_OPENING = {
  episodeNumber: 1,
  opening: {
    explosion: { text: '婚礼现场新郎被当众揭穿重婚', atSec: 2 },
    situation: '女主怀着孕被婆家赶出门，身无分文',
    actionQuestion: '她能否在今晚拿到证据并保住孩子？',
    whyNow: '证据硬盘今晚就会被销毁',
    localPayoff: '她当场播放录音，渣男下跪求饶',
    cliffhanger: '门外站着自称孩子生父的男人',
    sequence: ['explosion', 'localPayoff', 'cliffhanger'],
  },
};

test('opening: complete four elements + payoff before hook passes', () => {
  const res = validateOpeningHook(GOOD_OPENING);
  assert.equal(res.status, 'pass', JSON.stringify(res.issues));
  assert.equal(res.summary.payoffBeforeHook, true);
});

test('opening: missing explosion/situation/whyNow/payoff are errors', () => {
  const res = validateOpeningHook({ episodeNumber: 1, opening: { actionQuestion: '怎么办？', cliffhanger: '钩' } });
  for (const code of ['OPENING_MISSING_EXPLOSION', 'OPENING_MISSING_SITUATION', 'OPENING_MISSING_WHY_NOW', 'OPENING_MISSING_LOCAL_PAYOFF']) {
    assert.ok(has(res, code, 'error'), code);
  }
  assert.equal(res.ok, false);
});

test('opening: missing action question / cliffhanger are warnings', () => {
  const opening = { ...GOOD_OPENING.opening };
  delete opening.actionQuestion;
  delete opening.cliffhanger;
  delete opening.sequence;
  const res = validateOpeningHook({ episodeNumber: 1, opening });
  assert.ok(has(res, 'OPENING_MISSING_ACTION_QUESTION', 'warning'));
  assert.ok(has(res, 'OPENING_MISSING_CLIFFHANGER', 'warning'));
  assert.equal(res.ok, true);
});

test('opening: hook before payoff is error (sequence, seconds, boolean)', () => {
  const bySeq = validateOpeningHook({
    episodeNumber: 1,
    opening: { ...GOOD_OPENING.opening, sequence: ['cliffhanger', 'localPayoff'] },
  });
  assert.ok(has(bySeq, 'PAYOFF_AFTER_HOOK', 'error'));
  const bySec = validateOpeningHook({
    episodeNumber: 1,
    opening: {
      ...GOOD_OPENING.opening,
      sequence: [],
      localPayoff: { text: '兑现', atSec: 80 },
      cliffhanger: { text: '钩', atSec: 60 },
    },
  });
  assert.ok(has(bySec, 'PAYOFF_AFTER_HOOK', 'error'));
  const byBool = validateOpeningHook({
    episodeNumber: 1,
    opening: { ...GOOD_OPENING.opening, sequence: [], payoffBeforeHook: false },
  });
  assert.ok(has(byBool, 'PAYOFF_AFTER_HOOK', 'error'));
});

test('opening: element later than 10s warns', () => {
  const res = validateOpeningHook({
    episodeNumber: 1,
    opening: { ...GOOD_OPENING.opening, explosion: { text: '爆点', atSec: 15 } },
  });
  assert.ok(has(res, 'OPENING_ELEMENT_LATE', 'warning'));
});

test('opening: non-first episode skipped unless batch-first', () => {
  const skipped = validateOpeningHook({ episodeNumber: 5, opening: {} });
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.status, 'pass');
  const batchFirst = validateOpeningHook({ episodeNumber: 5, isBatchFirst: true, opening: {} });
  assert.equal(batchFirst.skipped, undefined);
  assert.ok(has(batchFirst, 'OPENING_MISSING_EXPLOSION', 'error'));
});

test('opening: flat fields and Chinese keys accepted', () => {
  const res = validateOpeningHook({
    episode: 1,
    爆点: '开场爆炸',
    处境: '主角被困火场',
    行动问题: '如何逃生',
    WHY_NOW: '火势三分钟蔓延全楼',
    局部兑现: '救出孩子',
    结尾钩: '纵火者就在人群中',
    payoffBeforeHook: true,
  });
  assert.equal(res.status, 'pass', JSON.stringify(res.issues));
});

// ---------------- 聚合与报告 ----------------

test('aggregate + Chinese report lists sections, exports, verdict', () => {
  const input = {
    genre: '现代',
    dialogues: [{ speaker: '林默', text: '老陈，你来啦，等等我嘛。' }],
    addressLedger: [{ speaker: '林默', target: '陈默', address: '老陈', stage: '熟识' }],
    factChain: { claims: [{ id: 'F1', classification: 'FACT', text: '事实', sourceRef: '原文' }] },
    ...GOOD_OPENING,
  };
  const agg = validateLaoliP1DialogueFact(input);
  assert.equal(agg.status, 'pass', JSON.stringify(agg.issues));
  const report = formatLaoliP1DialogueFactReport(input);
  for (const needle of ['台词拟人化', '称呼账本', '事实权威链', '首 10 秒', 'validateAddressLedger', '总判定：通过']) {
    assert.ok(report.includes(needle), needle);
  }
  // 报告也可直接吃聚合结果，且不重复计数称呼问题。
  const bad = {
    ...input,
    addressLedger: [{ speaker: '林默', target: '陈默', address: '老陈', stage: '初识', forbidden: ['老陈'] }],
  };
  const badAgg = validateLaoliP1DialogueFact(bad);
  assert.equal(badAgg.summary.errorCount, 1, JSON.stringify(badAgg.issues));
  assert.ok(formatLaoliP1DialogueFactReport(badAgg).includes('FORBIDDEN_ADDRESS'));
  assert.ok(formatLaoliP1DialogueFactReport(bad).includes('不通过'));
});

test('determinism: same input yields identical issues', () => {
  const input = { genre: '现代', dialogues: [{ speaker: '林默', text: '综上所述，务必落实到位。' }] };
  assert.deepEqual(validateDialogueNaturalization(input), validateDialogueNaturalization(input));
});

test('agy-review fixes: openingHook in sequence is not the end hook; empty atSec ignored', () => {
  const res = validateOpeningHook({
    episodeNumber: 1,
    opening: {
      ...GOOD_OPENING.opening,
      sequence: ['openingHook', 'localPayoff', 'cliffhanger'],
      localPayoff: { text: '兑现', atSec: 5 },
      cliffhanger: { text: '钩', atSec: '' },
    },
  });
  assert.ok(!has(res, 'PAYOFF_AFTER_HOOK'), JSON.stringify(res.issues));
});

test('agy-review fixes: 兹 inside ordinary words and weak words across sentences do not warn', () => {
  const res = validateDialogueNaturalization({
    genre: '现代',
    dialogues: [
      { speaker: '林默', text: '他念兹在兹的，是那台赫兹表呀。' },
      { speaker: '苏晴', text: '关于明天的事，我再想想。同时你也别急。或者先吃饭吧。' },
    ],
  });
  assert.ok(!has(res, 'OFFICIALESE_TONE'), JSON.stringify(res.issues));
  assert.ok(!has(res, 'WRITTEN_CONNECTIVES'), JSON.stringify(res.issues));
});

test('agy-review fixes: usage in unledgered stage does not drift-compare to other stage', () => {
  const res = validateAddressLedger({
    ledger: [{ speaker: '林默', target: '陈默', address: '陈先生', stage: '初识' }],
    usages: [{ speaker: '林默', target: '陈默', addressUsed: '老陈', stage: '熟识' }],
  });
  assert.ok(!has(res, 'ADDRESS_USAGE_DRIFT'), JSON.stringify(res.issues));
});
