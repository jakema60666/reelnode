/**
 * ReelNode - src/core/dialogueAsrCheck.js
 *
 * 对白 ASR 拼音级证据校验模块（纯函数、零外部依赖，仅复用 ./pronunciationScan.js）。
 *
 * 定位与安全约束：
 * - 比对 ASR 转写文本（transcript）与期望对白（expectedLines）的拼音发音差异。
 * - 同音不误杀：纯同音字替换（homophoneOnly）标记为 'homophone' 且 severe=false，
 *   不拖累整体结果（整体仍可 pass）。
 * - 真误读/漏句 severe：存在 hard_mismatch 替换（即便长句仅错一字）、句子错误率超阈值，
 *   或整句缺失/大部丢失时标记 severe，交人工复核。
 * - 只产证据不批准：所有返回结果与 issues 恒为 evidenceOnly=true、approved=false、
 *   autoApproved=false、requiresHumanReview=true，不修改任何输入对象。
 * - 整段对齐采用字级全局 DP（复用 comparePronunciation 做单字代价 oracle 并缓存），
 *   同句内插入并入该句 heard，句首前/句间/句尾后的多余字归入 skippedChars，
 *   漏句自然整句删除不偷下一句字。
 * - 无转写 indeterminate 不假过：transcript 或 expectedLines 缺失/无有效字符时返回
 *   status='indeterminate'、ok=false、phoneticErrorRate=null（绝不返回 0）。
 */

import { comparePronunciation, normalizePronunciationText } from './pronunciationScan.js';

export const DIALOGUE_ASR_CHECK_SCHEMA = 'dialogue-asr-check/v1';

const DEFAULT_FAIL_THRESHOLD = 0.25;
const OP_SUB = 1;
const OP_DEL = 2;
const OP_INS = 3;

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) {
      deepFreeze(value[key]);
    }
    Object.freeze(value);
  }
  return value;
}

function resolveFailThreshold(opts) {
  const raw = opts?.failThreshold;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return raw;
  return DEFAULT_FAIL_THRESHOLD;
}

function buildCompareOpts(failThreshold, opts) {
  return opts?.pinyinMap !== undefined
    ? { failThreshold, pinyinMap: opts.pinyinMap }
    : { failThreshold };
}

function makeIssue(code, severity, lineIndex, message) {
  return {
    code,
    severity,
    lineIndex,
    message,
    evidenceOnly: true,
    approved: false,
    requiresHumanReview: true,
  };
}


// ASR 常把中文数字转写成阿拉伯数字（三百二十 -> 320），比对前统一展开为中文读法，避免误杀。
const CN_DIGITS = ['零','一','二','三','四','五','六','七','八','九'];
function intToCn(n) {
  if (n === 0) return '零';
  const units = ['', '十', '百', '千'];
  const sections = ['', '万', '亿'];
  let out = ''; let sectionIdx = 0; let num = n;
  while (num > 0) {
    let section = num % 10000; const sectionStr0 = section;
    let sec = ''; let zeroPending = false;
    for (let i = 0; i < 4 && section > 0; i += 1) {
      const d = section % 10;
      if (d === 0) { if (sec) zeroPending = true; }
      else {
        if (zeroPending) { sec = '零' + sec; zeroPending = false; }
        sec = CN_DIGITS[d] + units[i] + sec;
      }
      section = Math.floor(section / 10);
    }
    if (sec) {
      if (sectionIdx > 0 && sectionStr0 < 1000 && out) sec = '零' + sec;
      out = sec + sections[sectionIdx] + out;
    }
    num = Math.floor(num / 10000); sectionIdx += 1;
  }
  return out.replace(/^一十/, '十');
}
export function expandArabicNumbers(text) {
  return String(text ?? '').replace(/\d+(?:\.\d+)?/g, (m) => {
    const [intPart, decPart] = m.split('.');
    let out = intToCn(Number(intPart));
    if (decPart) out += '点' + [...decPart].map((d) => CN_DIGITS[Number(d)]).join('');
    return out;
  });
}

function normalizeExpectedLines(expectedLines) {
  if (typeof expectedLines === 'string') {
    return [{
      index: 0,
      id: null,
      speaker: '',
      text: expandArabicNumbers(expectedLines),
    }];
  }
  if (!Array.isArray(expectedLines)) return [];
  return expectedLines.map((item, index) => {
    if (typeof item === 'string') {
      return {
        index,
        id: null,
        speaker: '',
        text: expandArabicNumbers(item),
      };
    }
    if (item && typeof item === 'object') {
      return {
        index,
        id: item.id || item.shotId || null,
        speaker: item.speaker !== undefined && item.speaker !== null ? String(item.speaker) : '',
        text: expandArabicNumbers(String(item.text ?? item.dialogue ?? item.line ?? '')),
      };
    }
    return {
      index,
      id: null,
      speaker: '',
      text: '',
    };
  });
}

function normalizeTranscript(transcript) {
  if (transcript === null || transcript === undefined) {
    return { segments: [], isSegmented: false };
  }
  if (typeof transcript === 'string') {
    return { segments: [expandArabicNumbers(transcript)], isSegmented: false };
  }
  if (Array.isArray(transcript)) {
    const segments = transcript.map((item) => {
      if (typeof item === 'string') return expandArabicNumbers(item);
      if (item && typeof item === 'object') return expandArabicNumbers(String(item.text ?? ''));
      return '';
    });
    return { segments, isSegmented: true };
  }
  if (typeof transcript === 'object') {
    if (Array.isArray(transcript.segments)) {
      const segments = transcript.segments.map((seg) => {
        if (typeof seg === 'string') return expandArabicNumbers(seg);
        if (seg && typeof seg === 'object') return expandArabicNumbers(String(seg.text ?? ''));
        return '';
      });
      return { segments, isSegmented: true };
    }
    if (typeof transcript.text === 'string') {
      return { segments: [transcript.text], isSegmented: false };
    }
    return { segments: [], isSegmented: false };
  }
  return { segments: [], isSegmented: false };
}

function countChars(normalizedText) {
  return [...normalizedText].length;
}

/**
 * Char-level global DP aligning concatenated expected dialogue characters
 * against a normalized whole transcript.
 *
 * - Expected side: all normalized expected lines concatenated into expChars,
 *   with lineOfChar[idx] recording which line owns each expected character.
 * - Pair cost oracle: reuses comparePronunciation(a, b, compareOpts).phoneticErrorRate
 *   for single-char pairs (0 on exact match, cached in a Map keyed by `${a}\0${b}`).
 * - DP transitions (TypedArray storage):
 *   sub = dp[i - 1][j - 1] + pairCost, del = dp[i - 1][j] + 1, ins = dp[i][j - 1] + 1;
 *   ties break sub > del > ins (matching pronunciationScan).
 * - Backtracking attribution:
 *   sub/match appends hyp char to the expected char's line heard;
 *   del emits no heard char;
 *   ins appends hyp char to a line's heard only when strictly between two
 *   expected chars from the same line (intra-line insertion), otherwise it is
 *   recorded in skippedChars (leading, inter-line, or trailing extra speech).
 */
function alignWholeSegment(expectedNorms, wholeTranscriptNorm, compareOpts) {
  const numLines = expectedNorms.length;
  const expChars = [];
  const lineOfCharList = [];

  for (let lineIdx = 0; lineIdx < numLines; lineIdx += 1) {
    const chars = [...expectedNorms[lineIdx]];
    for (let k = 0; k < chars.length; k += 1) {
      expChars.push(chars[k]);
      lineOfCharList.push(lineIdx);
    }
  }

  const expLen = expChars.length;
  const lineOfChar = Int32Array.from(lineOfCharList);
  const hypChars = [...wholeTranscriptNorm];
  const hypLen = hypChars.length;

  const costCache = new Map();
  const getPairCost = (a, b) => {
    if (a === b) return 0;
    const key = `${a}\0${b}`;
    const cached = costCache.get(key);
    if (cached !== undefined) return cached;
    const cost = comparePronunciation(a, b, compareOpts).phoneticErrorRate;
    costCache.set(key, cost);
    return cost;
  };

  const cols = hypLen + 1;
  let prevRow = new Float64Array(cols);
  let currRow = new Float64Array(cols);
  const back = new Uint8Array((expLen + 1) * cols);

  for (let j = 1; j <= hypLen; j += 1) {
    prevRow[j] = j;
    back[j] = OP_INS;
  }

  for (let i = 1; i <= expLen; i += 1) {
    const rowOffset = i * cols;
    const expCh = expChars[i - 1];
    currRow[0] = i;
    back[rowOffset] = OP_DEL;

    for (let j = 1; j <= hypLen; j += 1) {
      const sub = prevRow[j - 1] + getPairCost(expCh, hypChars[j - 1]);
      const del = prevRow[j] + 1;
      const ins = currRow[j - 1] + 1;

      if (sub <= del && sub <= ins) {
        currRow[j] = sub;
        back[rowOffset + j] = OP_SUB;
      } else if (del <= ins) {
        currRow[j] = del;
        back[rowOffset + j] = OP_DEL;
      } else {
        currRow[j] = ins;
        back[rowOffset + j] = OP_INS;
      }
    }

    const tmp = prevRow;
    prevRow = currRow;
    currRow = tmp;
  }

  const lineChars = Array.from({ length: numLines }, () => []);
  const skippedChars = [];
  let i = expLen;
  let j = hypLen;

  while (i > 0 || j > 0) {
    const op = back[i * cols + j];
    if (op === OP_SUB) {
      lineChars[lineOfChar[i - 1]].push(hypChars[j - 1]);
      i -= 1;
      j -= 1;
    } else if (op === OP_DEL) {
      i -= 1;
    } else if (op === OP_INS) {
      if (i > 0 && i < expLen && lineOfChar[i - 1] === lineOfChar[i]) {
        lineChars[lineOfChar[i - 1]].push(hypChars[j - 1]);
      } else {
        skippedChars.push(hypChars[j - 1]);
      }
      j -= 1;
    } else {
      break;
    }
  }

  const spans = lineChars.map((chars) => chars.reverse().join(''));
  skippedChars.reverse();
  return { spans, skippedChars };
}

function buildIndeterminateResult(expected, reason, issueMessage) {
  const lines = expected.map((line) => ({
    index: line.index,
    id: line.id,
    speaker: line.speaker,
    expected: line.text,
    heard: '',
    status: 'indeterminate',
    severe: false,
    missing: false,
    homophoneOnly: false,
    phoneticErrorRate: null,
    substitutions: [],
    deletions: [],
    insertions: [],
  }));

  return deepFreeze({
    schema: DIALOGUE_ASR_CHECK_SCHEMA,
    status: 'indeterminate',
    ok: false,
    indeterminate: true,
    reason,
    alignment: 'none',
    phoneticErrorRate: null,
    lines,
    summary: {
      expectedLines: expected.length,
      checkedLines: 0,
      severeLines: 0,
      missingLines: 0,
      homophoneLines: 0,
      hardSubstitutions: 0,
    },
    issues: [
      makeIssue('ASR_TRANSCRIPT_MISSING', 'indeterminate', null, issueMessage),
    ],
    evidenceOnly: true,
    approved: false,
    autoApproved: false,
    requiresHumanReview: true,
  });
}

function evaluateLine(line, heard, compareOpts, failThreshold) {
  const expNorm = normalizePronunciationText(line.text);
  const expLen = countChars(expNorm);
  const heardNorm = normalizePronunciationText(heard);
  const cmp = comparePronunciation(line.text, heard, compareOpts);
  const hardSubstitutions = cmp.substitutions.filter((sub) => sub.kind === 'hard_mismatch');

  if (expLen === 0) {
    const hasExtra = heardNorm.length > 0;
    return {
      result: {
        index: line.index,
        id: line.id,
        speaker: line.speaker,
        expected: line.text,
        heard,
        status: hasExtra ? 'warning' : 'ok',
        severe: false,
        missing: false,
        homophoneOnly: false,
        phoneticErrorRate: cmp.phoneticErrorRate,
        substitutions: [...cmp.substitutions],
        deletions: [...cmp.deletions],
        insertions: [...cmp.insertions],
      },
      hardCount: 0,
      lineIssues: hasExtra
        ? [makeIssue('DIALOGUE_EXTRA_SPEECH', 'warning', line.index, `第 ${line.index + 1} 句期望为空，但转写出现多余内容「${heard}」`)]
        : [],
    };
  }

  const missing = heardNorm.length === 0
    || (cmp.deletions.length * 2 >= expLen && cmp.phoneticErrorRate > failThreshold);

  const homophoneOnly = !missing && cmp.homophoneOnly;
  const isSevere = !missing && !homophoneOnly && (cmp.severe || hardSubstitutions.length > 0);
  const hasMinorDiff = !missing && !homophoneOnly && !isSevere
    && (cmp.substitutions.length > 0 || cmp.deletions.length > 0 || cmp.insertions.length > 0);

  let status = 'ok';
  if (missing) status = 'missing';
  else if (homophoneOnly) status = 'homophone';
  else if (isSevere) status = 'severe';
  else if (hasMinorDiff) status = 'warning';

  const severe = missing || isSevere;
  const lineIssues = [];

  if (missing) {
    lineIssues.push(makeIssue(
      'DIALOGUE_LINE_MISSING',
      'severe',
      line.index,
      heardNorm.length === 0
        ? `第 ${line.index + 1} 句漏读/缺失：未匹配到转写内容（期望「${line.text}」）`
        : `第 ${line.index + 1} 句大部缺失（删除 ${cmp.deletions.length}/${expLen} 字，拼音错误率 ${cmp.phoneticErrorRate}）`,
    ));
  } else if (homophoneOnly) {
    lineIssues.push(makeIssue(
      'DIALOGUE_HOMOPHONE_ONLY',
      'info',
      line.index,
      `第 ${line.index + 1} 句仅存在同音字差异（${cmp.substitutions.map((s) => `${s.expected}→${s.heard}`).join('、')}），不判定为误读`,
    ));
  } else if (isSevere) {
    const hardDesc = hardSubstitutions.length > 0
      ? `硬错字：${hardSubstitutions.map((s) => `${s.expected}→${s.heard}`).join('、')}`
      : `拼音错误率 ${cmp.phoneticErrorRate} 超过阈值 ${failThreshold}`;
    lineIssues.push(makeIssue(
      'DIALOGUE_MISREAD',
      'severe',
      line.index,
      `第 ${line.index + 1} 句疑似真误读（${hardDesc}），需人工复核`,
    ));
  } else if (hasMinorDiff) {
    const hasNonInsertion = cmp.substitutions.length > 0 || cmp.deletions.length > 0;
    if (hasNonInsertion) {
      lineIssues.push(makeIssue(
        'DIALOGUE_MISREAD',
        'warning',
        line.index,
        `第 ${line.index + 1} 句存在轻微发音差异（声调/近音或少量漏字，错误率 ${cmp.phoneticErrorRate}），仅提示复核`,
      ));
    }
    if (cmp.insertions.length > 0) {
      lineIssues.push(makeIssue(
        'DIALOGUE_EXTRA_SPEECH',
        'warning',
        line.index,
        `第 ${line.index + 1} 句存在多余字词「${cmp.insertions.join('')}」，仅提示复核`,
      ));
    }
  }

  return {
    result: {
      index: line.index,
      id: line.id,
      speaker: line.speaker,
      expected: line.text,
      heard,
      status,
      severe,
      missing,
      homophoneOnly,
      phoneticErrorRate: cmp.phoneticErrorRate,
      substitutions: [...cmp.substitutions],
      deletions: [...cmp.deletions],
      insertions: [...cmp.insertions],
    },
    hardCount: hardSubstitutions.length,
    lineIssues,
  };
}

/**
 * Check ASR transcript against expected dialogue lines at the pinyin level.
 * Produces evidence only; never approves or mutates inputs.
 *
 * @param {string|string[]|Array<{id?:string,shotId?:string,speaker?:string,text?:string,dialogue?:string,line?:string}>} expectedLines
 * @param {string|string[]|Array<{text?:string}>|{text?:string}|{segments?:Array<{text?:string,start?:number,end?:number}>}|null|undefined} transcript
 * @param {{failThreshold?:number, pinyinMap?:Record<string,string|string[]>}} [opts]
 */
export function checkDialogueTranscript(expectedLines, transcript, opts = {}) {
  const failThreshold = resolveFailThreshold(opts);
  const compareOpts = buildCompareOpts(failThreshold, opts);
  const expected = normalizeExpectedLines(expectedLines);
  const expectedNorms = expected.map((line) => normalizePronunciationText(line.text));
  const allExpectedJoined = expectedNorms.join('');

  if (expected.length === 0 || allExpectedJoined.length === 0) {
    return buildIndeterminateResult(
      expected,
      expected.length === 0
        ? '期望对白为空，无法执行 ASR 拼音校验'
        : '期望对白仅含标点或空白，无法执行 ASR 拼音校验',
      expected.length === 0
        ? '缺少期望对白（expectedLines 为空），结果 indeterminate'
        : '期望对白无有效字符（仅标点或空白），结果 indeterminate',
    );
  }

  const { segments, isSegmented } = normalizeTranscript(transcript);
  const wholeTranscript = segments.join('');
  const wholeTranscriptNorm = normalizePronunciationText(wholeTranscript);

  if (segments.length === 0 || wholeTranscriptNorm.length === 0) {
    return buildIndeterminateResult(
      expected,
      '缺少有效 ASR 转写文本，不能判定通过',
      'ASR 转写为空或仅含标点空白，结果 indeterminate，需补齐转写后人工复核',
    );
  }

  let alignment;
  let heardPerLine;
  let skippedChars = [];

  if (isSegmented && segments.length === expected.length) {
    alignment = 'per-line';
    heardPerLine = segments;
  } else {
    alignment = 'whole-segment';
    const aligned = alignWholeSegment(expectedNorms, wholeTranscriptNorm, compareOpts);
    heardPerLine = aligned.spans;
    skippedChars = aligned.skippedChars;
  }

  const overallCmp = comparePronunciation(allExpectedJoined, wholeTranscriptNorm, compareOpts);
  const overallRate = overallCmp.phoneticErrorRate;

  const lines = [];
  const issues = [];
  let hardSubstitutions = 0;

  for (let i = 0; i < expected.length; i += 1) {
    const evaluated = evaluateLine(expected[i], heardPerLine[i], compareOpts, failThreshold);
    lines.push(evaluated.result);
    hardSubstitutions += evaluated.hardCount;
    issues.push(...evaluated.lineIssues);
  }

  if (skippedChars.length > 0) {
    issues.push(makeIssue(
      'DIALOGUE_EXTRA_SPEECH',
      'warning',
      null,
      `整段转写存在未归属的多余字词「${skippedChars.join('')}」，仅提示人工复核`,
    ));
  }

  const severeLines = lines.filter((line) => line.severe).length;
  const missingLines = lines.filter((line) => line.missing).length;
  const homophoneLines = lines.filter((line) => line.homophoneOnly).length;
  const hasWarningLine = lines.some((line) => line.status === 'warning') || skippedChars.length > 0;
  const overallExceeded = overallRate > failThreshold;

  let status;
  let ok;
  let reason;

  if (severeLines > 0 || missingLines > 0 || overallExceeded) {
    status = 'severe';
    ok = false;
    if (missingLines > 0 && severeLines > missingLines) {
      reason = `检测到 ${missingLines} 句缺失及 ${severeLines - missingLines} 句疑似真误读（整体错误率 ${overallRate}），需人工复核`;
    } else if (missingLines > 0) {
      reason = `检测到 ${missingLines} 句缺失（整体错误率 ${overallRate}），需人工复核`;
    } else if (severeLines > 0) {
      reason = `检测到 ${severeLines} 句疑似真误读（硬错字 ${hardSubstitutions} 处，整体错误率 ${overallRate}），需人工复核`;
    } else {
      reason = `整体拼音错误率 ${overallRate} 超过阈值 ${failThreshold}，需人工复核`;
    }
  } else if (hasWarningLine) {
    status = 'warn';
    ok = true;
    reason = `未发现真误读或漏句，但存在轻微发音差异或多余字词（整体错误率 ${overallRate}），建议人工复核`;
  } else {
    status = 'pass';
    ok = true;
    reason = homophoneLines > 0
      ? `发音校验通过（含 ${homophoneLines} 句纯同音字差异，未误杀；整体错误率 ${overallRate}），仍需人工复核`
      : `发音校验通过（整体错误率 ${overallRate}），仍需人工复核`;
  }

  return deepFreeze({
    schema: DIALOGUE_ASR_CHECK_SCHEMA,
    status,
    ok,
    indeterminate: false,
    reason,
    alignment,
    phoneticErrorRate: overallRate,
    lines,
    summary: {
      expectedLines: expected.length,
      checkedLines: lines.length,
      severeLines,
      missingLines,
      homophoneLines,
      hardSubstitutions,
    },
    issues,
    evidenceOnly: true,
    approved: false,
    autoApproved: false,
    requiresHumanReview: true,
  });
}
