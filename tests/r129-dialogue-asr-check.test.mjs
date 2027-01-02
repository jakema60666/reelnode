import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DIALOGUE_ASR_CHECK_SCHEMA,
  checkDialogueTranscript,
} from '../src/core/dialogueAsrCheck.js';

function assertEvidenceEnvelope(res) {
  assert.equal(res.schema, DIALOGUE_ASR_CHECK_SCHEMA);
  assert.equal(res.evidenceOnly, true);
  assert.equal(res.approved, false);
  assert.equal(res.autoApproved, false);
  assert.equal(res.requiresHumanReview, true);
  for (const issue of res.issues) {
    assert.equal(issue.evidenceOnly, true);
    assert.equal(issue.approved, false);
    assert.equal(issue.requiresHumanReview, true);
  }
}

test('1. 同音不误杀：纯同音替换 pass 且 severeLines=0', () => {
  const expected = ['他在家里等我'];
  const transcript = '她再家里等我';
  const res = checkDialogueTranscript(expected, transcript);

  assertEvidenceEnvelope(res);
  assert.equal(res.status, 'pass');
  assert.equal(res.ok, true);
  assert.equal(res.indeterminate, false);
  assert.equal(res.alignment, 'whole-segment');
  assert.equal(res.summary.expectedLines, 1);
  assert.equal(res.summary.checkedLines, 1);
  assert.equal(res.summary.severeLines, 0);
  assert.equal(res.summary.missingLines, 0);
  assert.equal(res.summary.homophoneLines, 1);
  assert.equal(res.summary.hardSubstitutions, 0);

  const line = res.lines[0];
  assert.equal(line.status, 'homophone');
  assert.equal(line.homophoneOnly, true);
  assert.equal(line.severe, false);
  assert.equal(line.missing, false);
  assert.ok(res.issues.some((i) => i.code === 'DIALOGUE_HOMOPHONE_ONLY'));
});

test('2. 真误读 severe：语义完全偏离时 severe 且含 DIALOGUE_MISREAD', () => {
  const expected = ['他去学校上课'];
  const transcript = '他去医院看病';
  const res = checkDialogueTranscript(expected, transcript);

  assertEvidenceEnvelope(res);
  assert.equal(res.status, 'severe');
  assert.equal(res.ok, false);
  assert.equal(res.indeterminate, false);
  assert.equal(res.lines[0].severe, true);
  assert.equal(res.lines[0].status, 'severe');
  assert.equal(res.lines[0].homophoneOnly, false);
  assert.ok(res.summary.severeLines >= 1);
  assert.ok(res.summary.hardSubstitutions >= 1);
  assert.ok(res.issues.some((i) => i.code === 'DIALOGUE_MISREAD' && i.severity === 'severe'));
});

test('3. 漏句 severe（整段对齐）：中间漏句 k=0 不偷第三句字，第一/三句不 severe', () => {
  const expected = ['我们现在就出发', '带上那把钥匙', '天黑之前赶回来'];
  const transcript = '我们现在就出发天黑之前赶回来';
  const res = checkDialogueTranscript(expected, transcript);

  assertEvidenceEnvelope(res);
  assert.equal(res.alignment, 'whole-segment');
  assert.equal(res.status, 'severe');
  assert.equal(res.ok, false);
  assert.equal(res.summary.expectedLines, 3);
  assert.equal(res.summary.missingLines, 1);

  assert.equal(res.lines[0].severe, false);
  assert.equal(res.lines[0].missing, false);
  assert.equal(res.lines[0].heard, '我们现在就出发');

  assert.equal(res.lines[1].missing, true);
  assert.equal(res.lines[1].severe, true);
  assert.equal(res.lines[1].status, 'missing');
  assert.equal(res.lines[1].heard, '');

  assert.equal(res.lines[2].severe, false);
  assert.equal(res.lines[2].missing, false);
  assert.equal(res.lines[2].heard, '天黑之前赶回来');

  assert.ok(res.issues.some((i) => i.code === 'DIALOGUE_LINE_MISSING' && i.lineIndex === 1));
});

test('4. 无转写 indeterminate：null / 空串 / 空数组 / 空 segments / 仅标点空白不假过', () => {
  const expected = ['他在家里等我'];
  const emptyInputs = [null, undefined, '', '   ', '，。！？…', [], { segments: [] }, { text: '  ' }];

  for (const transcript of emptyInputs) {
    const res = checkDialogueTranscript(expected, transcript);
    assertEvidenceEnvelope(res);
    assert.equal(res.status, 'indeterminate');
    assert.equal(res.indeterminate, true);
    assert.equal(res.ok, false);
    assert.equal(res.phoneticErrorRate, null);
    assert.equal(res.alignment, 'none');
    assert.equal(res.summary.checkedLines, 0);
    assert.equal(res.lines[0].status, 'indeterminate');
    assert.equal(res.lines[0].phoneticErrorRate, null);
    assert.ok(res.issues.some((i) => i.code === 'ASR_TRANSCRIPT_MISSING'));
  }

  const noExpected = checkDialogueTranscript([], '他在家里等我');
  assertEvidenceEnvelope(noExpected);
  assert.equal(noExpected.status, 'indeterminate');
  assert.equal(noExpected.indeterminate, true);
  assert.equal(noExpected.ok, false);
  assert.equal(noExpected.phoneticErrorRate, null);
  assert.equal(noExpected.alignment, 'none');
  assert.ok(noExpected.reason.length > 0);
});

test('5. 逐句对齐：数组条数相等时 alignment=per-line，一句同音一句正常 => pass', () => {
  const expected = ['他在家里等我', '今天天气很好'];
  const transcript = ['她再家里等我', '今天天气很好'];
  const res = checkDialogueTranscript(expected, transcript);

  assertEvidenceEnvelope(res);
  assert.equal(res.alignment, 'per-line');
  assert.equal(res.status, 'pass');
  assert.equal(res.ok, true);
  assert.equal(res.summary.severeLines, 0);
  assert.equal(res.summary.homophoneLines, 1);
  assert.equal(res.lines[0].status, 'homophone');
  assert.equal(res.lines[0].homophoneOnly, true);
  assert.equal(res.lines[1].status, 'ok');
  assert.equal(res.lines[1].homophoneOnly, false);
});

test('6. segments 形态与精确一致：phoneticErrorRate 为 0 且 status=pass', () => {
  const expected = [
    { shotId: 's1', speaker: '甲', dialogue: '我们现在就出发' },
    { id: 's2', speaker: '乙', line: '天黑之前赶回来' },
  ];
  const transcript = {
    segments: [
      { text: '我们现在就出发', start: 0, end: 2.1 },
      { text: '天黑之前赶回来', start: 2.2, end: 4.5 },
    ],
  };
  const res = checkDialogueTranscript(expected, transcript);

  assertEvidenceEnvelope(res);
  assert.equal(res.alignment, 'per-line');
  assert.equal(res.status, 'pass');
  assert.equal(res.ok, true);
  assert.equal(res.phoneticErrorRate, 0);
  assert.equal(res.lines[0].id, 's1');
  assert.equal(res.lines[0].speaker, '甲');
  assert.equal(res.lines[1].id, 's2');
  assert.equal(res.lines[1].speaker, '乙');
  assert.equal(res.issues.length, 0);
});

test('7. 长句单字 hard_mismatch 仍判 severe（证据级交人工复核）', () => {
  const expected = ['我们明天早上在门口集合然后一起去山上'];
  const transcript = '我们明天早上在门口集合然后一起去病上';
  const res = checkDialogueTranscript(expected, transcript);

  assertEvidenceEnvelope(res);
  assert.ok(res.phoneticErrorRate <= 0.25);
  assert.equal(res.status, 'severe');
  assert.equal(res.ok, false);
  assert.equal(res.lines[0].status, 'severe');
  assert.equal(res.lines[0].severe, true);
  assert.equal(res.summary.hardSubstitutions, 1);
  assert.ok(res.issues.some((i) => i.code === 'DIALOGUE_MISREAD' && i.severity === 'severe'));
});

test('8. 声调差异/近音与少量插入只 warning，不 severe', () => {
  const toneRes = checkDialogueTranscript(['我喜欢你'], '我洗欢你', {
    pinyinMap: { 喜: 'xi3', 洗: 'xi2' },
  });
  assertEvidenceEnvelope(toneRes);
  assert.equal(toneRes.status, 'warn');
  assert.equal(toneRes.ok, true);
  assert.equal(toneRes.lines[0].status, 'warning');
  assert.equal(toneRes.lines[0].severe, false);

  const insertRes = checkDialogueTranscript(['我们明天早上集合'], '我们明天早上集合啊');
  assertEvidenceEnvelope(insertRes);
  assert.equal(insertRes.status, 'warn');
  assert.equal(insertRes.ok, true);
  assert.equal(insertRes.lines[0].severe, false);
  assert.ok(insertRes.issues.some((i) => i.code === 'DIALOGUE_EXTRA_SPEECH' && i.severity === 'warning'));
});

test('9. 纯函数不修改输入且返回结果冻结', () => {
  const expected = [{ id: 'L1', speaker: 'A', text: '他在家里等我' }];
  const transcript = { segments: [{ text: '她再家里等我', start: 0, end: 1 }] };
  const expSnapshot = JSON.stringify(expected);
  const trSnapshot = JSON.stringify(transcript);

  const res = checkDialogueTranscript(expected, transcript);
  assert.equal(JSON.stringify(expected), expSnapshot);
  assert.equal(JSON.stringify(transcript), trSnapshot);
  assert.equal(Object.isFrozen(res), true);
  assert.equal(Object.isFrozen(res.lines), true);
  assert.equal(Object.isFrozen(res.issues), true);
});

test('10. 整段尾部多说不吞句：归入 skippedChars/DIALOGUE_EXTRA_SPEECH，该句不判 misread severe', () => {
  const expected = ['我们明天早上在门口集合然后一起出发'];
  const transcript = '我们明天早上在门口集合然后一起出发快一点啊';
  const res = checkDialogueTranscript(expected, transcript);

  assertEvidenceEnvelope(res);
  assert.equal(res.alignment, 'whole-segment');
  assert.ok(res.phoneticErrorRate <= 0.25);
  assert.equal(res.status, 'warn');
  assert.equal(res.ok, true);
  assert.equal(res.lines[0].severe, false);
  assert.equal(res.lines[0].heard, '我们明天早上在门口集合然后一起出发');
  assert.ok(res.issues.some((i) => i.code === 'DIALOGUE_EXTRA_SPEECH' && i.severity === 'warning'));
  assert.ok(!res.issues.some((i) => i.code === 'DIALOGUE_MISREAD' && i.severity === 'severe'));
});

test('11. 多句整段精确对齐：20 句整段拼接（含 1 句同音）逐句准确且 severeLines=0', () => {
  const expected = [
    '今天清晨阳光洒满窗台',
    '我推开木门走向青石小巷',
    '街角老茶馆已经飘出清香',
    '掌柜笑着招呼熟客快进来',
    '昨夜刚下过一场细雨',
    '路边青苔显得格外鲜绿',
    '远处钟声缓缓传来回响',
    '集市摊位摆满新鲜瓜果',
    '孩子们追着风筝欢快奔跑',
    '他在家里等我一起出发',
    '书架上放着那本旧地图',
    '桌上茶杯还冒着淡淡热气',
    '窗外柳枝轻轻拂过河面',
    '桥边小船随波纹慢慢摇晃',
    '渔人收起渔网准备回家',
    '晚风吹散白日留下的燥热',
    '灯笼次第亮起映照石桥',
    '归家脚步声渐渐远去',
    '夜幕降临星光铺满天空',
    '明天清晨我们再相约出发',
  ];
  const homophoneLineIdx = 9;
  const homophoneHeard = '她再家里等我一起出发';
  const expectedHeard = expected.map((line, idx) => (idx === homophoneLineIdx ? homophoneHeard : line));
  const transcript = expectedHeard.join('');

  const res = checkDialogueTranscript(expected, transcript);

  assertEvidenceEnvelope(res);
  assert.equal(res.alignment, 'whole-segment');
  assert.equal(res.status, 'pass');
  assert.equal(res.ok, true);
  assert.equal(res.summary.expectedLines, 20);
  assert.equal(res.summary.checkedLines, 20);
  assert.equal(res.summary.severeLines, 0);
  assert.equal(res.summary.missingLines, 0);
  assert.equal(res.summary.homophoneLines, 1);

  for (let i = 0; i < expected.length; i += 1) {
    assert.equal(res.lines[i].heard, expectedHeard[i], `line ${i} heard mismatch`);
  }
  assert.equal(res.lines[homophoneLineIdx].status, 'homophone');
  assert.equal(res.lines[homophoneLineIdx].homophoneOnly, true);
});
