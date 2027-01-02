/**
 * ReelNode - src/core/scriptCoverageGate.js
 *
 * 剧本覆盖门（纯函数、零外部依赖）：校验分镜（storyboard）是否逐字、按序、
 * 完整地承载源剧本的台词与节拍（beat）认领。
 *
 * 规则：
 * - 逐字台词 100% 覆盖：一句台词可跨多个镜头拆分，拼接后必须与源台词
 *   逐字一致；多句台词也可挤在同一镜头。仅空白差异不计（排版），标点、
 *   用字差异一律计为改动。镜头台词可带已知说话人前缀（如「林晚：……」），
 *   前缀不计入台词本体；显式空台词标记（无 / — / - / none）视为无台词。
 * - 漏 / 改 / 倒序细分码：DIALOGUE_MISSING（漏字/漏句）、
 *   DIALOGUE_ALTERED（改字/加词/重复多余）、DIALOGUE_OUT_OF_ORDER（倒序），
 *   互不混报；说话人被换另报 DIALOGUE_SPEAKER_MISMATCH。
 * - 拍级认领：源 beats 必须被镜头恰好认领一次且按源顺序认领；
 *   漏认领 BEAT_CLAIM_MISSING、重复认领 BEAT_CLAIM_DUPLICATE、
 *   倒序认领 BEAT_CLAIM_OUT_OF_ORDER、认领不存在的拍 BEAT_CLAIM_UNKNOWN。
 *   认领字段认 sourceBeatId(s) / claimedBeatId(s) / beatIds / claims /
 *   beatClaims；裸 beatId 仅在命中源拍时才算认领（避免把镜头自身 id 误报）。
 * - approvedTrims 仅 user：只有 approvedBy/actor/by/approver 明确为 'user'
 *   的删减才生效（从期望台词中扣除）；agent/system/无署名的删减一律不生效
 *   并报 TRIM_NOT_APPROVED_BY_USER，被删台词仍按漏报处理。user 删减的目标
 *   在源中找不到报 TRIM_TARGET_NOT_FOUND，不假装已删。
 * - 无源 indeterminate 不假过：源台词与源 beats 皆缺失（或源为空/垃圾输入）
 *   时 status='indeterminate'、ok=false、覆盖率为 null（绝不报 0 或 1 冒充结论）。
 *   有源无分镜则是全漏（覆盖率 0、fail），不是 indeterminate。
 * - 只产证据不批准：结果与每条 issue 恒为 evidenceOnly=true、approved=false、
 *   autoApproved=false、requiresHumanReview=true；不修改任何输入对象。
 *
 * 输入形状（宽容归一，垃圾输入不抛错）：
 * - source: { scenes:[{beats,dialogues}] } | { beats, lines|dialogues } |
 *   beats/lines/scenes 数组。scene 内同时有 beats 与 dialogues 时以 dialogues
 *   为台词源、beats 为拍源，不重复计数；只有 beats 时台词从 dialogue 拍派生。
 * - storyboard: shots 数组 | { shots } | { segments:[{shots|subShots}] }。
 * - 也可单对象调用：checkScriptCoverage({ source, storyboard, approvedTrims })。
 */

export const SCRIPT_COVERAGE_GATE_SCHEMA = 'script-coverage-gate/v1';

export const SCRIPT_COVERAGE_CODES = Object.freeze({
  SOURCE_MISSING: 'SOURCE_MISSING',
  DIALOGUE_MISSING: 'DIALOGUE_MISSING',
  DIALOGUE_ALTERED: 'DIALOGUE_ALTERED',
  DIALOGUE_OUT_OF_ORDER: 'DIALOGUE_OUT_OF_ORDER',
  DIALOGUE_SPEAKER_MISMATCH: 'DIALOGUE_SPEAKER_MISMATCH',
  BEAT_SOURCE_MISSING: 'BEAT_SOURCE_MISSING',
  BEAT_CLAIM_MISSING: 'BEAT_CLAIM_MISSING',
  BEAT_CLAIM_DUPLICATE: 'BEAT_CLAIM_DUPLICATE',
  BEAT_CLAIM_OUT_OF_ORDER: 'BEAT_CLAIM_OUT_OF_ORDER',
  BEAT_CLAIM_UNKNOWN: 'BEAT_CLAIM_UNKNOWN',
  SOURCE_BEAT_DUPLICATE: 'SOURCE_BEAT_DUPLICATE',
  TRIM_NOT_APPROVED_BY_USER: 'TRIM_NOT_APPROVED_BY_USER',
  TRIM_TARGET_NOT_FOUND: 'TRIM_TARGET_NOT_FOUND',
});

const C = SCRIPT_COVERAGE_CODES;
const EMPTY_DIALOGUE_MARKERS = new Set(['', '无', '—', '-', 'none', 'None', 'NONE', '无台词', '（无）', '(无)']);
const MAX_ALIGNMENT_CELLS = 9_000_000;

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

function cleanStr(v) {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** 逐字归一：仅去空白（含全角）与首尾引号，标点/用字原样保留。 */
export function normalizeCoverageText(text) {
  let s = cleanStr(text).replace(/[\s\u3000]+/g, '');
  const pairs = [['「', '」'], ['『', '』'], ['“', '”'], ['"', '"'], ["'", "'"]];
  for (const [open, close] of pairs) {
    if (s.length >= 2 && s.startsWith(open) && s.endsWith(close)) {
      s = s.slice(open.length, s.length - close.length);
      break;
    }
  }
  return s;
}

function makeIssue(code, severity, category, message, extra = {}) {
  return {
    code,
    severity,
    category,
    message,
    lineId: extra.lineId ?? null,
    beatId: extra.beatId ?? null,
    shotId: extra.shotId ?? null,
    ...(extra.detail ? { detail: extra.detail } : {}),
    evidenceOnly: true,
    approved: false,
    requiresHumanReview: true,
  };
}

/* ---------------- 源归一 ---------------- */

function lineFromRaw(raw, fallbackId) {
  if (typeof raw === 'string') {
    return { lineId: fallbackId, speaker: '', text: raw, beatId: null };
  }
  if (!isObj(raw)) return null;
  const text = cleanStr(raw.text ?? raw.dialogue ?? raw.line ?? raw.content);
  return {
    lineId: cleanStr(raw.lineId ?? raw.id) || fallbackId,
    speaker: cleanStr(raw.speaker ?? raw.character ?? raw.role),
    text,
    beatId: cleanStr(raw.beatId ?? raw.sourceBeatId) || null,
  };
}

function beatFromRaw(raw, fallbackId) {
  if (typeof raw === 'string') return { beatId: raw.trim() || fallbackId, type: '', speaker: '', dialogue: '' };
  if (!isObj(raw)) return null;
  const type = cleanStr(raw.type ?? raw.kind);
  const dialogue = cleanStr(raw.dialogue ?? (type === 'dialogue' ? raw.text : ''));
  return {
    beatId: cleanStr(raw.beatId ?? raw.id) || fallbackId,
    type,
    speaker: cleanStr(raw.speaker ?? raw.character),
    dialogue,
  };
}

/**
 * 把一个容器（scene 或顶层 source 对象）的 beats/lines 收进 acc。
 * 容器内有显式 dialogues/lines 时用它们作台词源；否则从 dialogue 拍派生，
 * 避免 beats 与 dialogues 双份计数。
 */
function collectFromContainer(container, acc, label) {
  const rawBeats = Array.isArray(container.beats) ? container.beats : [];
  const beats = rawBeats
    .map((b, i) => beatFromRaw(b, `${label}B${i + 1}`))
    .filter(Boolean);
  acc.beats.push(...beats);

  const rawLines = Array.isArray(container.lines)
    ? container.lines
    : Array.isArray(container.dialogues)
      ? container.dialogues
      : null;
  if (rawLines) {
    rawLines.forEach((raw, i) => {
      const line = lineFromRaw(raw, `${label}L${i + 1}`);
      if (line) acc.lines.push(line);
    });
  } else {
    for (const beat of beats) {
      if (beat.dialogue) {
        acc.lines.push({
          lineId: beat.beatId,
          speaker: beat.speaker,
          text: beat.dialogue,
          beatId: beat.beatId,
        });
      }
    }
  }
}

function normalizeSource(source) {
  const acc = { lines: [], beats: [] };
  let root = source;
  if (isObj(root) && isObj(root.source) && !root.scenes && !root.beats && !root.lines && !root.dialogues) {
    root = root.source;
  }
  if (isObj(root) && isObj(root.script) && !root.scenes && !root.beats && !root.lines && !root.dialogues) {
    root = root.script;
  }

  if (Array.isArray(root)) {
    root.forEach((item, i) => {
      if (isObj(item) && (Array.isArray(item.beats) || Array.isArray(item.dialogues) || Array.isArray(item.lines))) {
        collectFromContainer(item, acc, `S${i + 1}_`);
      } else if (isObj(item) && (item.type === 'dialogue' || item.type === 'action' || (item.beatId && item.action !== undefined))) {
        collectFromContainer({ beats: [item] }, acc, '');
      } else {
        const line = lineFromRaw(item, `L${acc.lines.length + 1}`);
        if (line) acc.lines.push(line);
      }
    });
  } else if (isObj(root)) {
    if (Array.isArray(root.scenes) && root.scenes.length > 0) {
      root.scenes.forEach((scene, i) => {
        if (isObj(scene)) collectFromContainer(scene, acc, `SC${i + 1}_`);
      });
      // 顶层另有 beats/lines 时一并收（与 scenes 并存的调用方）
      if (Array.isArray(root.beats) || Array.isArray(root.lines) || Array.isArray(root.dialogues)) {
        collectFromContainer(root, acc, '');
      }
    } else {
      collectFromContainer(root, acc, '');
    }
  }

  // 台词行：去掉显式空行；保留原文供报告，norm 供逐字比对
  const lines = acc.lines
    .map((line, index) => ({ ...line, index, norm: normalizeCoverageText(line.text) }))
    .filter((line) => line.norm.length > 0 && !EMPTY_DIALOGUE_MARKERS.has(cleanStr(line.text)));
  lines.forEach((line, i) => { line.index = i; });

  // beats 去重：同 id 只认第一拍，重复 id 报源问题
  const seen = new Set();
  const beats = [];
  const duplicateBeatIds = [];
  for (const beat of acc.beats) {
    if (seen.has(beat.beatId)) {
      duplicateBeatIds.push(beat.beatId);
      continue;
    }
    seen.add(beat.beatId);
    beats.push({ ...beat, index: beats.length });
  }
  // 台词行带 beatId 但源没给 beats：按首次出现顺序派生拍表
  if (beats.length === 0) {
    for (const line of lines) {
      if (line.beatId && !seen.has(line.beatId)) {
        seen.add(line.beatId);
        beats.push({ beatId: line.beatId, type: 'dialogue', speaker: line.speaker, dialogue: line.text, index: beats.length });
      }
    }
  }
  return { lines, beats, duplicateBeatIds };
}

/* ---------------- 分镜归一 ---------------- */

function normalizeShots(storyboard) {
  let root = storyboard;
  if (isObj(root) && isObj(root.storyboard)) root = root.storyboard;
  let raw = [];
  if (Array.isArray(root)) raw = root;
  else if (isObj(root) && Array.isArray(root.shots)) raw = root.shots;
  else if (isObj(root) && Array.isArray(root.segments)) {
    for (const seg of root.segments) {
      if (!isObj(seg)) continue;
      const segShots = Array.isArray(seg.shots) ? seg.shots : Array.isArray(seg.subShots) ? seg.subShots : [];
      raw.push(...segShots);
    }
  }
  return raw.filter(isObj).map((shot, index) => ({
    raw: shot,
    index,
    shotId: cleanStr(shot.shotId ?? shot.id) || `shot_${index + 1}`,
    speaker: cleanStr(shot.speaker ?? shot.character),
  }));
}

function stripSpeakerPrefix(text, knownSpeakers, shotSpeaker) {
  const s = cleanStr(text);
  const m = s.match(/^([^：:（(]{1,12})(?:[（(][^）)]*[）)])?\s*[：:]\s*([\s\S]+)$/);
  if (m) {
    const prefix = m[1].trim();
    if (knownSpeakers.has(prefix) || (shotSpeaker && prefix === shotSpeaker)) return m[2];
  }
  return s;
}

/** 抽一个镜头的台词片段：[{speaker, text, norm, shotId}]，显式空标记跳过。 */
function shotDialoguePieces(shot, knownSpeakers) {
  const raw = shot.raw;
  const pieces = [];
  const push = (speaker, text) => {
    const cleaned = stripSpeakerPrefix(text, knownSpeakers, shot.speaker);
    if (EMPTY_DIALOGUE_MARKERS.has(cleanStr(cleaned))) return;
    const norm = normalizeCoverageText(cleaned);
    if (!norm) return;
    pieces.push({ speaker: cleanStr(speaker) || shot.speaker, text: cleanStr(cleaned), norm, shotId: shot.shotId });
  };
  const pushRaw = (item) => {
    if (typeof item === 'string') push('', item);
    else if (isObj(item)) push(item.speaker ?? item.character, item.text ?? item.dialogue ?? item.line ?? '');
  };

  const list = Array.isArray(raw.dialogues) ? raw.dialogues : Array.isArray(raw.lines) ? raw.lines : null;
  if (list && list.length > 0) {
    list.forEach(pushRaw);
  } else if (raw.dialogue !== undefined && raw.dialogue !== null) {
    pushRaw(raw.dialogue);
  } else if (raw.dialogueText !== undefined && raw.dialogueText !== null) {
    pushRaw(raw.dialogueText);
  } else if (Array.isArray(raw.beats)) {
    for (const beat of raw.beats) {
      if (isObj(beat) && cleanStr(beat.dialogue)) push(beat.speaker, beat.dialogue);
    }
  }
  return pieces;
}

const CLAIM_FIELDS = new Set([
  'sourceBeatIds', 'claimedBeatIds', 'beatIds', 'claims', 'beatClaims',
  'sourceBeatId', 'claimedBeatId',
]);

function shotBeatClaims(shot, sourceBeatIds) {
  const raw = shot.raw;
  const claims = [];
  const claimId = (v) => {
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (isObj(v)) return cleanStr(v.beatId ?? v.id ?? v.sourceBeatId) || null;
    return null;
  };
  // 按调用方写字段的先后取认领，避免混用别名字段时被固定字段序重排误报倒序；
  // 同一拍在多个别名字段重复出现只算一次认领，同一字段内重复才算重认。
  const seenInEarlierFields = new Set();
  for (const key of Object.keys(raw)) {
    if (!CLAIM_FIELDS.has(key)) continue;
    const value = raw[key];
    const ids = (Array.isArray(value) ? value : [value]).map(claimId).filter(Boolean);
    for (const id of ids) {
      if (!seenInEarlierFields.has(id)) claims.push(id);
    }
    ids.forEach((id) => seenInEarlierFields.add(id));
  }
  // 裸 beatId 可能是镜头自身 id：仅命中源拍时才算认领
  const bare = cleanStr(raw.beatId);
  if (bare && sourceBeatIds.has(bare) && !seenInEarlierFields.has(bare)) claims.push(bare);
  return claims.map((beatId) => ({ beatId, shotId: shot.shotId }));
}

/* ---------------- approvedTrims ---------------- */

function trimApprover(trim) {
  if (!isObj(trim)) return '';
  const raw = trim.approvedBy ?? trim.approver ?? trim.actor ?? trim.by ?? trim.approved_by ?? trim.role;
  if (typeof raw === 'string') return raw.trim().toLowerCase();
  if (isObj(raw)) return cleanStr(raw.type ?? raw.role ?? raw.id).toLowerCase();
  return '';
}

/**
 * 应用删减到期望行（就地改内部副本，不碰输入）。
 * 返回 { applied, rejected, issues, trimmedChars }。
 */
function applyTrims(lines, trims) {
  const applied = [];
  const rejected = [];
  const issues = [];
  let trimmedChars = 0;
  if (!Array.isArray(trims)) return { applied, rejected, issues, trimmedChars };

  for (const trim of trims) {
    if (!isObj(trim)) continue;
    const lineId = cleanStr(trim.lineId ?? trim.id) || null;
    const beatId = cleanStr(trim.beatId) || null;
    const text = cleanStr(trim.text ?? trim.dialogue ?? trim.line);
    const record = { lineId, beatId, text: text || null, approvedBy: trimApprover(trim) || null };

    if (trimApprover(trim) !== 'user' || trim.approved === false) {
      rejected.push({ ...record, reason: 'not_approved_by_user' });
      issues.push(makeIssue(
        C.TRIM_NOT_APPROVED_BY_USER, 'warning', 'trim',
        `删减未获 user 批准（approvedBy=${record.approvedBy ?? '无'}），不生效，被删台词仍须逐字覆盖`,
        { lineId, beatId },
      ));
      continue;
    }

    // 定位目标行：lineId 优先，其次 beatId 对应的行，再次全文搜 text
    let targets = lines.filter((l) => (lineId && l.lineId === lineId) || (beatId && l.beatId === beatId));
    if (targets.length === 0 && text) targets = lines.slice();
    const normText = text ? normalizeCoverageText(text) : '';
    let done = false;

    for (const line of targets) {
      if (line.norm.length === 0) continue;
      if (Number.isInteger(trim.start) && Number.isInteger(trim.end) && trim.end > trim.start) {
        const start = Math.max(0, trim.start);
        const end = Math.min(line.norm.length, trim.end);
        if (end > start) {
          trimmedChars += end - start;
          line.norm = line.norm.slice(0, start) + line.norm.slice(end);
          line.trimmed = true;
          done = true;
          break;
        }
      } else if (normText) {
        const at = line.norm.indexOf(normText);
        if (at >= 0) {
          trimmedChars += normText.length;
          line.norm = line.norm.slice(0, at) + line.norm.slice(at + normText.length);
          line.trimmed = true;
          done = true;
          break;
        }
      } else if (lineId || beatId) {
        trimmedChars += line.norm.length;
        line.norm = '';
        line.trimmed = true;
        done = true;
        break;
      }
    }

    if (done) {
      applied.push({ ...record, approvedBy: 'user' });
    } else {
      rejected.push({ ...record, reason: 'target_not_found' });
      issues.push(makeIssue(
        C.TRIM_TARGET_NOT_FOUND, 'warning', 'trim',
        'user 批准的删减目标在源台词中找不到，未扣除任何期望台词',
        { lineId, beatId },
      ));
    }
  }
  return { applied, rejected, issues, trimmedChars };
}

/* ---------------- 台词比对 ---------------- */

function multisetIntersectionSize(a, b) {
  const counts = new Map();
  for (const ch of a) counts.set(ch, (counts.get(ch) || 0) + 1);
  let n = 0;
  for (const ch of b) {
    const c = counts.get(ch) || 0;
    if (c > 0) {
      counts.set(ch, c - 1);
      n += 1;
    }
  }
  return n;
}

/**
 * 尝试把实际拼接串切成整句源台词（顺序任意）。成功返回行下标序列，
 * 失败返回 null。候选优先取「下一期望行」，使自然顺序切分优先。
 */
function segmentIntoLines(actual, lines) {
  const byFirstChar = new Map();
  lines.forEach((line, i) => {
    if (!line.norm) return;
    const key = line.norm[0];
    if (!byFirstChar.has(key)) byFirstChar.set(key, []);
    byFirstChar.get(key).push(i);
  });
  const memo = new Map();
  const dfs = (pos, cursor) => {
    if (pos === actual.length) return [];
    const key = `${pos}|${cursor}`;
    if (memo.has(key)) return memo.get(key);
    const candidates = (byFirstChar.get(actual[pos]) || [])
      .filter((i) => actual.startsWith(lines[i].norm, pos))
      .sort((x, y) => (x === cursor ? -1 : y === cursor ? 1 : x - y));
    let result = null;
    for (const i of candidates) {
      const rest = dfs(pos + lines[i].norm.length, i + 1);
      if (rest) {
        result = [i, ...rest];
        break;
      }
    }
    memo.set(key, result);
    return result;
  };
  return dfs(0, 0);
}

/** 字级编辑对齐（漏=删除、改=替换/插入），返回 ops 与每行缺/改字数。 */
function alignChars(expected, actual, lineSpans) {
  let prefix = 0;
  while (prefix < expected.length && prefix < actual.length && expected[prefix] === actual[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < expected.length - prefix
    && suffix < actual.length - prefix
    && expected[expected.length - 1 - suffix] === actual[actual.length - 1 - suffix]
  ) suffix += 1;
  const eMid = expected.slice(prefix, expected.length - suffix);
  const aMid = actual.slice(prefix, actual.length - suffix);

  const ops = []; // {kind:'missing'|'altered', eStart, eText, aText}
  const pushOp = (kind, eStart, eText, aText) => {
    const last = ops[ops.length - 1];
    if (last && last.kind === kind && last.eStart + last.eText.length === eStart) {
      last.eText += eText;
      last.aText += aText;
    } else {
      ops.push({ kind, eStart, eText, aText });
    }
  };

  if (eMid.length * aMid.length > MAX_ALIGNMENT_CELLS) {
    // 超大输入退化为行级判定，避免 O(n*m) 爆炸：整段中部按漏+改粗报
    if (eMid) pushOp('missing', prefix, eMid, '');
    if (aMid) pushOp('altered', prefix + eMid.length, '', aMid);
    return ops;
  }

  const n = eMid.length;
  const m = aMid.length;
  const dp = Array.from({ length: n + 1 }, (_, i) => {
    const row = new Array(m + 1);
    row[0] = i;
    return row;
  });
  for (let j = 0; j <= m; j += 1) dp[0][j] = j;
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      dp[i][j] = eMid[i - 1] === aMid[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j - 1], dp[i - 1][j], dp[i][j - 1]);
    }
  }
  let i = n;
  let j = m;
  const rev = [];
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && eMid[i - 1] === aMid[j - 1]) {
      i -= 1; j -= 1;
    } else if (i > 0 && j > 0 && dp[i][j] === dp[i - 1][j - 1] + 1) {
      rev.push({ kind: 'altered', eStart: prefix + i - 1, eText: eMid[i - 1], aText: aMid[j - 1] });
      i -= 1; j -= 1;
    } else if (i > 0 && dp[i][j] === dp[i - 1][j] + 1) {
      rev.push({ kind: 'missing', eStart: prefix + i - 1, eText: eMid[i - 1], aText: '' });
      i -= 1;
    } else {
      rev.push({ kind: 'altered', eStart: prefix + i, eText: '', aText: aMid[j - 1] });
      j -= 1;
    }
  }
  rev.reverse().forEach((op) => pushOp(op.kind, op.eStart, op.eText, op.aText));
  void lineSpans;
  return ops;
}

function lineAtOffset(spans, offset) {
  for (const span of spans) {
    if (offset >= span.start && offset < span.end) return span.line;
  }
  return spans.length ? spans[spans.length - 1].line : null;
}

/**
 * 台词维度校验。lines 为删减后的期望行（含 norm 可能为空的整行删减行），
 * pieces 为分镜台词片段（按镜头顺序）。
 */
function checkDialogue(lines, pieces) {
  const issues = [];
  const active = lines.filter((l) => l.norm.length > 0);
  const expected = active.map((l) => l.norm).join('');
  const actual = pieces.map((p) => p.norm).join('');
  const spans = [];
  let offset = 0;
  for (const line of active) {
    spans.push({ line, start: offset, end: offset + line.norm.length });
    offset += line.norm.length;
  }
  const lineState = new Map(lines.map((l) => [l, {
    status: l.norm.length === 0 ? 'trimmed' : 'covered',
    missingChars: 0,
    alteredChars: 0,
  }]));

  const presentChars = multisetIntersectionSize(expected, actual);
  const coverage = expected.length === 0 ? null : presentChars / expected.length;

  if (expected.length === 0) {
    if (actual.length > 0) {
      issues.push(makeIssue(
        C.DIALOGUE_ALTERED, 'error', 'dialogue',
        `源剧本无台词（或已全数经 user 删减），分镜却出现台词「${actual.slice(0, 40)}」，属多余改动`,
        { detail: { actualText: actual } },
      ));
      return { status: 'fail', ok: false, coverage, expectedChars: 0, presentChars: 0, actualChars: actual.length, issues, lineState };
    }
    return { status: 'not_applicable', ok: null, coverage: null, expectedChars: 0, presentChars: 0, actualChars: 0, issues, lineState };
  }

  if (actual === expected) {
    return { status: 'pass', ok: true, coverage: 1, expectedChars: expected.length, presentChars, actualChars: actual.length, issues, lineState };
  }

  const seq = actual.length > 0 ? segmentIntoLines(actual, active) : null;
  if (seq) {
    const seenCount = new Map();
    for (const idx of seq) seenCount.set(idx, (seenCount.get(idx) || 0) + 1);
    active.forEach((line, idx) => {
      const count = seenCount.get(idx) || 0;
      if (count === 0) {
        lineState.get(line).status = 'missing';
        lineState.get(line).missingChars = line.norm.length;
        issues.push(makeIssue(
          C.DIALOGUE_MISSING, 'error', 'dialogue',
          `台词整句漏失：${line.speaker ? `${line.speaker}：` : ''}「${line.norm.slice(0, 40)}」未出现在任何镜头`,
          { lineId: line.lineId, beatId: line.beatId, detail: { expectedText: line.norm } },
        ));
      } else if (count > 1) {
        lineState.get(line).status = 'altered';
        lineState.get(line).alteredChars = line.norm.length * (count - 1);
        issues.push(makeIssue(
          C.DIALOGUE_ALTERED, 'error', 'dialogue',
          `台词重复出现 ${count} 次（多余 ${count - 1} 次）：「${line.norm.slice(0, 40)}」`,
          { lineId: line.lineId, beatId: line.beatId, detail: { expectedText: line.norm, occurrences: count } },
        ));
      }
    });
    const firstOccurrence = [...new Set(seq)];
    const inverted = firstOccurrence.some((v, i) => i > 0 && v < firstOccurrence[i - 1]);
    if (inverted) {
      for (const idx of firstOccurrence) {
        if (lineState.get(active[idx]).status === 'covered') lineState.get(active[idx]).status = 'out_of_order';
      }
      issues.push(makeIssue(
        C.DIALOGUE_OUT_OF_ORDER, 'error', 'dialogue',
        `台词顺序倒置：分镜顺序为 ${seq.map((i) => active[i].lineId).join(' → ')}，与源顺序不符`,
        { detail: { actualLineOrder: seq.map((i) => active[i].lineId) } },
      ));
    }
    return { status: 'fail', ok: false, coverage, expectedChars: expected.length, presentChars, actualChars: actual.length, issues, lineState };
  }

  if (actual.length === expected.length && presentChars === expected.length) {
    // 字数与字集全同但顺序不同：纯倒序，不误报漏/改
    for (const line of active) lineState.get(line).status = 'out_of_order';
    issues.push(makeIssue(
      C.DIALOGUE_OUT_OF_ORDER, 'error', 'dialogue',
      '台词用字与源完全一致但顺序倒置（逐字覆盖不成立）',
      { detail: { expectedText: expected, actualText: actual } },
    ));
    return { status: 'fail', ok: false, coverage, expectedChars: expected.length, presentChars, actualChars: actual.length, issues, lineState };
  }

  // 字级对齐：漏与改分开报
  const ops = alignChars(expected, actual, spans);
  for (const op of ops) {
    const line = lineAtOffset(spans, Math.min(op.eStart, Math.max(0, expected.length - 1)));
    if (op.kind === 'missing') {
      if (line) {
        lineState.get(line).missingChars += op.eText.length;
      }
      issues.push(makeIssue(
        C.DIALOGUE_MISSING, 'error', 'dialogue',
        `台词漏字：「${op.eText.slice(0, 40)}」未出现在分镜拼接中`,
        { lineId: line?.lineId ?? null, beatId: line?.beatId ?? null, detail: { missingText: op.eText } },
      ));
    } else {
      if (line) lineState.get(line).alteredChars += Math.max(op.eText.length, op.aText.length);
      issues.push(makeIssue(
        C.DIALOGUE_ALTERED, 'error', 'dialogue',
        op.eText
          ? `台词被改：「${op.eText.slice(0, 40)}」→「${op.aText.slice(0, 40)}」`
          : `台词多出源中没有的字：「${op.aText.slice(0, 40)}」`,
        {
          lineId: line?.lineId ?? null,
          beatId: line?.beatId ?? null,
          detail: { expectedText: op.eText, actualText: op.aText },
        },
      ));
    }
  }
  for (const line of active) {
    const st = lineState.get(line);
    if (st.missingChars >= line.norm.length && st.alteredChars === 0) st.status = 'missing';
    else if (st.alteredChars > 0) st.status = 'altered';
    else if (st.missingChars > 0) st.status = 'partial';
  }

  // 整句都在、但位置倒置（同时还有漏/改时也要把倒序单列）
  const positions = active
    .map((line, idx) => ({ idx, line, at: line.norm.length >= 2 ? actual.indexOf(line.norm) : -1 }))
    .filter((p) => p.at >= 0);
  let orderInverted = false;
  for (let a = 0; a < positions.length && !orderInverted; a += 1) {
    for (let b = a + 1; b < positions.length; b += 1) {
      if (positions[a].at > positions[b].at) orderInverted = true;
    }
  }
  if (orderInverted) {
    issues.push(makeIssue(
      C.DIALOGUE_OUT_OF_ORDER, 'error', 'dialogue',
      '多句台词整句出现在分镜中但先后顺序与源倒置',
      { detail: { actualLineOrder: positions.slice().sort((x, y) => x.at - y.at).map((p) => p.line.lineId) } },
    ));
  }

  return { status: 'fail', ok: false, coverage, expectedChars: expected.length, presentChars, actualChars: actual.length, issues, lineState };
}

/** 说话人被换：片段带显式说话人、且文本只归属一句源台词时才判定，避免误杀。 */
function checkSpeakers(lines, pieces) {
  const issues = [];
  const active = lines.filter((l) => l.norm.length > 0 && l.speaker);
  for (const piece of pieces) {
    if (!piece.speaker) continue;
    const owners = active.filter((l) => l.norm.includes(piece.norm));
    if (owners.length === 1 && owners[0].speaker !== piece.speaker) {
      issues.push(makeIssue(
        C.DIALOGUE_SPEAKER_MISMATCH, 'error', 'dialogue',
        `台词说话人被换：源为「${owners[0].speaker}」，分镜标为「${piece.speaker}」（「${piece.norm.slice(0, 40)}」）`,
        { lineId: owners[0].lineId, beatId: owners[0].beatId, shotId: piece.shotId },
      ));
    }
  }
  return issues;
}

/* ---------------- 拍级认领 ---------------- */

function checkBeats(beats, claims, requireBeatClaims) {
  const issues = [];
  if (beats.length === 0) {
    if (requireBeatClaims) {
      issues.push(makeIssue(
        C.BEAT_SOURCE_MISSING, 'indeterminate', 'beat',
        '要求拍级认领校验但源剧本无 beats，无法判定，不假过',
      ));
    } else if (claims.length > 0) {
      issues.push(makeIssue(
        C.BEAT_SOURCE_MISSING, 'warning', 'beat',
        '分镜认领了节拍但源剧本无 beats，认领无从核对',
      ));
    }
    return {
      status: 'indeterminate', ok: null, coverage: null,
      expected: [], claimed: claims.map((c) => c.beatId),
      missing: [], duplicates: [], unknown: [], outOfOrder: [],
      issues,
    };
  }

  const indexById = new Map(beats.map((b) => [b.beatId, b.index]));
  const claimCount = new Map();
  const unknown = [];
  for (const claim of claims) {
    if (!indexById.has(claim.beatId)) {
      if (!unknown.includes(claim.beatId)) unknown.push(claim.beatId);
      issues.push(makeIssue(
        C.BEAT_CLAIM_UNKNOWN, 'error', 'beat',
        `镜头 ${claim.shotId} 认领了源中不存在的拍 ${claim.beatId}`,
        { beatId: claim.beatId, shotId: claim.shotId },
      ));
    } else {
      claimCount.set(claim.beatId, (claimCount.get(claim.beatId) || 0) + 1);
    }
  }

  const missing = [];
  const duplicates = [];
  for (const beat of beats) {
    const count = claimCount.get(beat.beatId) || 0;
    if (count === 0) {
      missing.push(beat.beatId);
      issues.push(makeIssue(
        C.BEAT_CLAIM_MISSING, 'error', 'beat',
        `节拍 ${beat.beatId} 未被任何镜头认领`,
        { beatId: beat.beatId },
      ));
    } else if (count > 1) {
      duplicates.push(beat.beatId);
      issues.push(makeIssue(
        C.BEAT_CLAIM_DUPLICATE, 'error', 'beat',
        `节拍 ${beat.beatId} 被重复认领 ${count} 次（每拍只能认领一次，延续镜头不得重认）`,
        { beatId: beat.beatId, detail: { claimCount: count } },
      ));
    }
  }

  const firstOccurrence = [];
  const seenClaim = new Set();
  for (const claim of claims) {
    if (indexById.has(claim.beatId) && !seenClaim.has(claim.beatId)) {
      seenClaim.add(claim.beatId);
      firstOccurrence.push(claim.beatId);
    }
  }
  const outOfOrder = [];
  for (let i = 1; i < firstOccurrence.length; i += 1) {
    if (indexById.get(firstOccurrence[i]) < indexById.get(firstOccurrence[i - 1])) {
      outOfOrder.push(firstOccurrence[i - 1], firstOccurrence[i]);
    }
  }
  if (outOfOrder.length > 0) {
    issues.push(makeIssue(
      C.BEAT_CLAIM_OUT_OF_ORDER, 'error', 'beat',
      `节拍认领顺序倒置：认领顺序为 ${firstOccurrence.join(' → ')}，与源拍序不符`,
      { detail: { actualBeatOrder: firstOccurrence.slice() } },
    ));
  }

  const claimedUnique = beats.filter((b) => (claimCount.get(b.beatId) || 0) > 0).length;
  const coverage = claimedUnique / beats.length;
  const ok = issues.every((i) => i.severity !== 'error');
  return {
    status: ok ? 'pass' : 'fail',
    ok,
    coverage,
    expected: beats.map((b) => b.beatId),
    claimed: claims.map((c) => c.beatId),
    missing,
    duplicates,
    unknown,
    outOfOrder: [...new Set(outOfOrder)],
    issues,
  };
}

/* ---------------- 主入口 ---------------- */

/**
 * @param {object|Array} source 源剧本（scenes/beats/lines，见文件头）
 * @param {object|Array} [storyboard] 分镜（shots 数组或 {shots}/{segments}）
 * @param {{approvedTrims?: Array, requireBeatClaims?: boolean}} [opts]
 *        单对象调用时 approvedTrims/requireBeatClaims 可放在第一参。
 */
export function checkScriptCoverage(source, storyboard, opts = {}) {
  let src = source;
  let board = storyboard;
  let options = isObj(opts) ? opts : {};
  if (isObj(source) && (source.source !== undefined || source.storyboard !== undefined || source.shots !== undefined)
    && storyboard === undefined) {
    src = source.source;
    board = source.storyboard ?? (source.shots ? { shots: source.shots } : undefined);
    options = { ...source, ...options };
  }

  const { lines, beats, duplicateBeatIds } = normalizeSource(src);
  const shots = normalizeShots(board);
  const knownSpeakers = new Set(lines.map((l) => l.speaker).filter(Boolean));
  const pieces = shots.flatMap((shot) => shotDialoguePieces(shot, knownSpeakers));
  const sourceBeatIds = new Set(beats.map((b) => b.beatId));
  const claims = shots.flatMap((shot) => shotBeatClaims(shot, sourceBeatIds));

  const trims = options.approvedTrims
    ?? (isObj(src) ? src.approvedTrims : undefined)
    ?? (isObj(board) ? board.approvedTrims : undefined);
  // 删减作用于内部副本，输入行对象不被改动
  const workLines = lines.map((l) => ({ ...l, trimmed: false }));
  const trimResult = applyTrims(workLines, trims);

  const issues = [...trimResult.issues];
  for (const beatId of duplicateBeatIds) {
    issues.push(makeIssue(
      C.SOURCE_BEAT_DUPLICATE, 'error', 'source',
      `源剧本节拍 id 重复：${beatId}（只认第一拍，其余无法被认领核对）`,
      { beatId },
    ));
  }

  const hasSource = lines.length > 0 || beats.length > 0;
  const requireBeatClaims = options.requireBeatClaims === true;

  let dialogue;
  let beatResult;
  if (!hasSource) {
    issues.push(makeIssue(
      C.SOURCE_MISSING, 'indeterminate', 'source',
      '无源剧本台词与节拍（source 缺失/为空），覆盖率无法判定，结果 indeterminate，不假过',
    ));
    dialogue = {
      status: 'indeterminate', ok: null, coverage: null,
      expectedChars: 0, presentChars: 0, actualChars: pieces.reduce((n, p) => n + p.norm.length, 0),
      issues: [], lineState: new Map(),
    };
    beatResult = {
      status: 'indeterminate', ok: null, coverage: null,
      expected: [], claimed: claims.map((c) => c.beatId),
      missing: [], duplicates: [], unknown: [], outOfOrder: [], issues: [],
    };
  } else {
    dialogue = checkDialogue(workLines, pieces);
    issues.push(...dialogue.issues, ...checkSpeakers(workLines, pieces));
    beatResult = checkBeats(beats, claims, requireBeatClaims);
    issues.push(...beatResult.issues);
  }

  const hasError = issues.some((i) => i.severity === 'error');
  const indeterminate = !hasSource || (requireBeatClaims && beats.length === 0);
  const status = indeterminate ? 'indeterminate' : hasError ? 'fail' : 'pass';
  const ok = status === 'pass';

  const lineReports = workLines.map((line) => {
    const st = dialogue.lineState.get(line) || { status: 'indeterminate', missingChars: 0, alteredChars: 0 };
    return {
      lineId: line.lineId,
      index: line.index,
      speaker: line.speaker,
      beatId: line.beatId,
      expectedText: line.text,
      status: hasSource ? st.status : 'indeterminate',
      trimmed: Boolean(line.trimmed),
      missingChars: st.missingChars,
      alteredChars: st.alteredChars,
    };
  });

  const reason = status === 'pass'
    ? '台词逐字 100% 覆盖且节拍认领完整有序（证据结论，仍需人工复核）'
    : status === 'indeterminate'
      ? '源材料不足，覆盖结论 indeterminate，不假过，需补齐源剧本后复核'
      : `覆盖门未过：${issues.filter((i) => i.severity === 'error').length} 项错误，见 issues`;

  return deepFreeze({
    schema: SCRIPT_COVERAGE_GATE_SCHEMA,
    status,
    ok,
    indeterminate,
    reason,
    dialogueCoverage: dialogue.coverage,
    beatCoverage: beatResult.coverage,
    dialogue: {
      status: dialogue.status,
      ok: dialogue.ok,
      coverage: dialogue.coverage,
      expectedLines: workLines.length,
      expectedChars: dialogue.expectedChars,
      presentChars: dialogue.presentChars,
      actualChars: dialogue.actualChars,
      trimmedChars: trimResult.trimmedChars,
    },
    beats: {
      status: beatResult.status,
      ok: beatResult.ok,
      coverage: beatResult.coverage,
      expected: beatResult.expected,
      claimed: beatResult.claimed,
      missing: beatResult.missing,
      duplicates: beatResult.duplicates,
      unknown: beatResult.unknown,
      outOfOrder: beatResult.outOfOrder,
    },
    lines: lineReports,
    summary: {
      expectedLines: workLines.length,
      expectedBeats: beats.length,
      shots: shots.length,
      errorCount: issues.filter((i) => i.severity === 'error').length,
      warningCount: issues.filter((i) => i.severity === 'warning').length,
    },
    appliedTrims: trimResult.applied,
    rejectedTrims: trimResult.rejected,
    issues,
    evidenceOnly: true,
    approved: false,
    autoApproved: false,
    requiresHumanReview: true,
  });
}

export const validateScriptCoverage = checkScriptCoverage;
export const evaluateScriptCoverage = checkScriptCoverage;
