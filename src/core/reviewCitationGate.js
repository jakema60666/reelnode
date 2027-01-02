/**
 * ReelNode - src/core/reviewCitationGate.js
 *
 * 审稿引证门（纯函数、零外部依赖）：审稿结论必须附原文逐字引证，
 * 且引证能在源文本中逐字找到，否则丢弃该结论并把整体降级为
 * indeterminate。防的是审稿模型编造原文、改写引文、拿转述冒充引证。
 *
 * 定位与安全约束：
 * - 逐字 means 逐字：引证与源文本做精确子串匹配，不做空白折叠、
 *   标点归一、大小写折叠或 Unicode 归一化；改一个字、换一个标点、
 *   用省略号拼接非连续片段，都算找不到。仅容忍引证首尾空白与
 *   一层包裹引号（“…” / "…" / '…'），内文仍须逐字命中。
 * - 无源不假过：源文本缺失/为空、结论缺失、任一结论引证缺失/
 *   过短/找不到/偏移对不上/指向未知源，该结论进 dropped，
 *   整体 verdict='indeterminate'、ok=false。幸存结论只作证据保留，
 *   不因部分通过而放行整体。
 * - 只产证据不批准：即使全部结论引证核实，verdict 也只是
 *   'needs_human_review'；结果与每条结论恒为 evidenceOnly=true、
 *   approved=false、autoApproved=false、passed=false、
 *   requiresHumanReview=true、decision=null。输入里伪造的
 *   approved/passed/verdict 一律忽略、不透传。
 * - 不修改输入、不抛错：垃圾输入（null/数字/循环引用等）一律
 *   收敛为 indeterminate 结果。
 */

export const REVIEW_CITATION_GATE_SCHEMA = 'review-citation-gate/v1';

export const REVIEW_CITATION_VERDICTS = Object.freeze([
  'indeterminate',
  'needs_human_review',
]);

export const REVIEW_CITATION_DROP_CODES = Object.freeze({
  SOURCE_MISSING: 'SOURCE_MISSING',
  CONCLUSION_TEXT_MISSING: 'CONCLUSION_TEXT_MISSING',
  CITATION_MISSING: 'CITATION_MISSING',
  CITATION_INVALID: 'CITATION_INVALID',
  CITATION_TOO_SHORT: 'CITATION_TOO_SHORT',
  CITATION_NOT_FOUND: 'CITATION_NOT_FOUND',
  CITATION_OFFSET_MISMATCH: 'CITATION_OFFSET_MISMATCH',
  CITATION_SOURCE_UNKNOWN: 'CITATION_SOURCE_UNKNOWN',
});

export const DEFAULT_MIN_QUOTE_LENGTH = 4;

const MAX_OCCURRENCES_COUNTED = 10000;
const SEVERITIES = new Set(['info', 'minor', 'major', 'blocker', 'warning', 'error']);

const SOURCE_TEXT_KEYS = ['sourceText', 'originalText', 'source', 'text', 'manuscript', 'content'];
const CONCLUSION_LIST_KEYS = ['conclusions', 'findings', 'issues', 'claims', 'reviewConclusions', 'items'];
const CONCLUSION_TEXT_KEYS = ['conclusion', 'claim', 'text', 'message', 'title', 'finding', 'summary', 'description'];
const QUOTE_KEYS = [
  'quote',
  'verbatimQuote',
  'citationQuote',
  'sourceQuote',
  'evidenceQuote',
  'citation',
  'excerpt',
];

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

function cleanId(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function resolveMinQuoteLength(options) {
  const raw = isPlainObject(options) ? options.minQuoteLength : undefined;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.min(200, Math.max(1, Math.floor(raw)));
  }
  return DEFAULT_MIN_QUOTE_LENGTH;
}

/* ------------------------------------------------------------------ */
/* 源文本收集：单源字符串 / sources 数组 / id->文本 映射，统一成 [{id, text}] */
/* ------------------------------------------------------------------ */

function pushSource(list, seenIds, id, text) {
  if (typeof text !== 'string' || text.trim().length === 0) return;
  const sourceId = cleanId(id);
  // 同 id 重复出现时保留首个，避免后写源悄悄换掉被引的原文。
  if (sourceId !== null) {
    if (seenIds.has(sourceId)) return;
    seenIds.add(sourceId);
  }
  list.push({ id: sourceId, text });
}

function collectSources(input, options) {
  const list = [];
  const seenIds = new Set();
  const containers = [input, isPlainObject(options) ? options : null];

  for (const container of containers) {
    if (!isPlainObject(container)) continue;

    const sources = container.sources;
    if (Array.isArray(sources)) {
      for (const entry of sources) {
        if (typeof entry === 'string') {
          pushSource(list, seenIds, null, entry);
        } else if (isPlainObject(entry)) {
          const text = SOURCE_TEXT_KEYS.map((k) => entry[k]).find((v) => typeof v === 'string');
          pushSource(list, seenIds, entry.id ?? entry.sourceId ?? entry.name, text);
        }
      }
    } else if (isPlainObject(sources)) {
      for (const [id, text] of Object.entries(sources)) pushSource(list, seenIds, id, text);
    }

    for (const key of SOURCE_TEXT_KEYS) {
      if (typeof container[key] === 'string' && container[key].length > 0) {
        pushSource(list, seenIds, container.sourceId ?? container.id ?? null, container[key]);
        break;
      }
    }
    if (list.length > 0) break;
  }
  return list;
}

/* ------------------------------------------------------------------ */
/* 引证提取：单引证字段 / citations 数组 / evidence 对象，统一成 [{quote, sourceId, start, end}] */
/* ------------------------------------------------------------------ */

function citationFromValue(value, fallbackSourceId) {
  if (typeof value === 'string') {
    return { quote: value, sourceId: fallbackSourceId, start: null, end: null };
  }
  if (isPlainObject(value)) {
    const quote = QUOTE_KEYS.map((k) => value[k]).find((v) => typeof v === 'string');
    if (typeof quote !== 'string') return { quote: null, sourceId: fallbackSourceId, start: null, end: null };
    return {
      quote,
      sourceId: cleanId(value.sourceId ?? value.source ?? value.id) ?? fallbackSourceId,
      start: Number.isInteger(value.start) && value.start >= 0 ? value.start : null,
      end: Number.isInteger(value.end) && value.end >= 0 ? value.end : null,
    };
  }
  return { quote: null, sourceId: fallbackSourceId, start: null, end: null };
}

function extractCitations(conclusion) {
  const fallbackSourceId = cleanId(conclusion.sourceId ?? conclusion.source);
  const citations = [];

  if (Array.isArray(conclusion.citations)) {
    for (const entry of conclusion.citations) citations.push(citationFromValue(entry, fallbackSourceId));
  }
  for (const key of QUOTE_KEYS) {
    if (typeof conclusion[key] === 'string') {
      citations.push({
        quote: conclusion[key],
        sourceId: fallbackSourceId,
        start: Number.isInteger(conclusion.start) && conclusion.start >= 0 ? conclusion.start : null,
        end: Number.isInteger(conclusion.end) && conclusion.end >= 0 ? conclusion.end : null,
      });
      break;
    }
  }
  if (citations.length === 0 && conclusion.evidence !== undefined) {
    citations.push(citationFromValue(conclusion.evidence, fallbackSourceId));
  }
  return citations;
}

/* ------------------------------------------------------------------ */
/* 逐字核实                                                            */
/* ------------------------------------------------------------------ */

const WRAPPER_PAIRS = [
  ['“', '”'],
  ['‘', '’'],
  ['「', '」'],
  ['『', '』'],
  ['"', '"'],
  ["'", "'"],
];

function unwrapQuote(trimmed) {
  for (const [open, close] of WRAPPER_PAIRS) {
    if (trimmed.length > open.length + close.length && trimmed.startsWith(open) && trimmed.endsWith(close)) {
      return trimmed.slice(open.length, trimmed.length - close.length).trim();
    }
  }
  return null;
}

function countOccurrences(text, quote) {
  let count = 0;
  let from = 0;
  for (;;) {
    const idx = text.indexOf(quote, from);
    if (idx === -1) break;
    count += 1;
    if (count >= MAX_OCCURRENCES_COUNTED) break;
    from = idx + 1;
  }
  return count;
}

/**
 * 在单个源文本中逐字核实一条引证。
 * 返回 { ok, code, quote, start, end, occurrences }；ok=false 时 code 为丢弃原因。
 */
export function verifyVerbatimCitation(quote, sourceText, options = {}) {
  const minQuoteLength = resolveMinQuoteLength(options);
  const fail = (code, cleaned = null) => ({
    ok: false,
    code,
    quote: cleaned,
    start: null,
    end: null,
    occurrences: 0,
    evidenceOnly: true,
    approved: false,
  });

  if (typeof sourceText !== 'string' || sourceText.trim().length === 0) {
    return fail(REVIEW_CITATION_DROP_CODES.SOURCE_MISSING);
  }
  if (typeof quote !== 'string') return fail(REVIEW_CITATION_DROP_CODES.CITATION_INVALID);

  const trimmed = quote.trim();
  if (!trimmed) return fail(REVIEW_CITATION_DROP_CODES.CITATION_MISSING);

  // 先按原样（含包裹引号）找；找不到再剥一层包裹引号找内文。
  // 内文仍须逐字命中，剥壳不放松任何内文字符。
  const candidates = [trimmed];
  const unwrapped = unwrapQuote(trimmed);
  if (unwrapped && unwrapped !== trimmed) candidates.push(unwrapped);

  for (const candidate of candidates) {
    if ([...candidate].length < minQuoteLength) continue;
    // 纯标点/空白的“引证”在任何文本里都能撞上，不构成证据。
    if (!/[\p{L}\p{N}]/u.test(candidate)) continue;
    const start = sourceText.indexOf(candidate);
    if (start !== -1) {
      return {
        ok: true,
        code: null,
        quote: candidate,
        start,
        end: start + candidate.length,
        occurrences: countOccurrences(sourceText, candidate),
        evidenceOnly: true,
        approved: false,
      };
    }
  }

  const longest = candidates.reduce((a, b) => ([...b].length > [...a].length ? b : a), trimmed);
  if ([...longest].length < minQuoteLength || !/[\p{L}\p{N}]/u.test(longest)) {
    return fail(REVIEW_CITATION_DROP_CODES.CITATION_TOO_SHORT, trimmed);
  }
  return fail(REVIEW_CITATION_DROP_CODES.CITATION_NOT_FOUND, trimmed);
}

function verifyCitationAgainstSources(citation, sources, minQuoteLength) {
  const fail = (code) => ({ ok: false, code, quote: typeof citation.quote === 'string' ? citation.quote.trim() || null : null });

  let pool = sources;
  if (citation.sourceId !== null && citation.sourceId !== undefined) {
    pool = sources.filter((s) => s.id === citation.sourceId);
    if (pool.length === 0) return fail(REVIEW_CITATION_DROP_CODES.CITATION_SOURCE_UNKNOWN);
  }

  let lastFailure = null;
  for (const source of pool) {
    const result = verifyVerbatimCitation(citation.quote, source.text, { minQuoteLength });
    if (!result.ok) {
      lastFailure = result;
      continue;
    }
    // 审稿若自报偏移，偏移处必须正是这段引文；对不上说明引证定位造假，
    // 即使引文在别处存在也丢弃，不替它改定位。
    if (citation.start !== null || citation.end !== null) {
      const startOk = citation.start === null || citation.start === result.start
        || source.text.slice(citation.start, citation.start + result.quote.length) === result.quote;
      const endOk = citation.end === null
        || (citation.start !== null && citation.end === citation.start + result.quote.length)
        || citation.end === result.end;
      if (!startOk || !endOk) return fail(REVIEW_CITATION_DROP_CODES.CITATION_OFFSET_MISMATCH);
      const start = citation.start !== null ? citation.start : result.start;
      return {
        ok: true,
        quote: result.quote,
        sourceId: source.id,
        start,
        end: start + result.quote.length,
        occurrences: result.occurrences,
      };
    }
    return {
      ok: true,
      quote: result.quote,
      sourceId: source.id,
      start: result.start,
      end: result.end,
      occurrences: result.occurrences,
    };
  }
  return fail(lastFailure ? lastFailure.code : REVIEW_CITATION_DROP_CODES.CITATION_NOT_FOUND);
}

/* ------------------------------------------------------------------ */
/* 主门                                                                */
/* ------------------------------------------------------------------ */

function extractConclusionList(input) {
  if (Array.isArray(input)) return input;
  if (!isPlainObject(input)) return null;
  for (const key of CONCLUSION_LIST_KEYS) {
    if (Array.isArray(input[key])) return input[key];
  }
  if (isPlainObject(input.review)) return extractConclusionList(input.review);
  return null;
}

function conclusionTextOf(entry) {
  if (typeof entry === 'string') return entry.trim() || null;
  if (!isPlainObject(entry)) return null;
  for (const key of CONCLUSION_TEXT_KEYS) {
    if (typeof entry[key] === 'string' && entry[key].trim()) return entry[key].trim();
  }
  return null;
}

/**
 * 审稿引证门主入口。
 *
 * @param {object|Array} input
 *   { sourceText | sources, conclusions: [{ id?, conclusion, quote|citations, sourceId?, severity? }] }
 *   也接受 findings/issues/claims 等别名字段；options 里可传 sourceText/sources/minQuoteLength。
 * @returns 冻结的结果对象：verdict 仅 'indeterminate' | 'needs_human_review'，
 *   conclusions 为引证核实通过的结论（证据），dropped 为被丢弃结论及原因。
 */
export function evaluateReviewCitationGate(input = {}, options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const minQuoteLength = resolveMinQuoteLength(opts);
  const sources = collectSources(isPlainObject(input) ? input : {}, opts);
  const rawConclusions = extractConclusionList(input);

  const missing = [];
  if (sources.length === 0) missing.push('sourceText');
  if (!rawConclusions || rawConclusions.length === 0) missing.push('conclusions');

  const conclusions = [];
  const dropped = [];

  if (rawConclusions) {
    rawConclusions.forEach((entry, index) => {
      const id = isPlainObject(entry) ? cleanId(entry.id ?? entry.conclusionId) : null;
      const text = conclusionTextOf(entry);
      const drop = (code, quote = null) => {
        dropped.push({
          index,
          id,
          code,
          conclusion: text,
          quote,
          evidenceOnly: true,
          approved: false,
        });
      };

      if (sources.length === 0) {
        drop(REVIEW_CITATION_DROP_CODES.SOURCE_MISSING);
        return;
      }
      if (!text) {
        drop(REVIEW_CITATION_DROP_CODES.CONCLUSION_TEXT_MISSING);
        return;
      }
      if (!isPlainObject(entry)) {
        drop(REVIEW_CITATION_DROP_CODES.CITATION_MISSING);
        return;
      }

      const citations = extractCitations(entry);
      if (citations.length === 0) {
        drop(REVIEW_CITATION_DROP_CODES.CITATION_MISSING);
        return;
      }

      // 多条引证须全部逐字核实：一条编造混在真引证里，整条结论丢弃。
      const verified = [];
      let failure = null;
      for (const citation of citations) {
        const result = verifyCitationAgainstSources(citation, sources, minQuoteLength);
        if (!result.ok) {
          failure = result;
          break;
        }
        verified.push({
          quote: result.quote,
          sourceId: result.sourceId,
          start: result.start,
          end: result.end,
          occurrences: result.occurrences,
          evidenceOnly: true,
          approved: false,
        });
      }
      if (failure) {
        drop(failure.code, failure.quote ?? null);
        return;
      }

      const severityRaw = typeof entry.severity === 'string' ? entry.severity.trim().toLowerCase() : '';
      conclusions.push({
        index,
        id,
        conclusion: text,
        severity: SEVERITIES.has(severityRaw) ? severityRaw : null,
        citations: verified,
        citationStatus: 'verified_verbatim',
        // 输入自报的 verdict/approved/passed 不透传，只标记曾被忽略。
        claimedVerdictIgnored: ['verdict', 'approved', 'passed', 'autoApproved'].some((k) => k in entry),
        evidenceOnly: true,
        approved: false,
        requiresHumanReview: true,
      });
    });
  }

  const total = rawConclusions ? rawConclusions.length : 0;
  // 任一结论被丢弃或材料缺失，整体降级 indeterminate；全核实也只到人工复核。
  const verdict = missing.length === 0 && dropped.length === 0 && conclusions.length > 0
    ? 'needs_human_review'
    : 'indeterminate';

  return deepFreeze({
    kind: 'review_citation_gate',
    schema: REVIEW_CITATION_GATE_SCHEMA,
    version: 1,
    verdict,
    ok: verdict === 'needs_human_review',
    passed: false,
    evidenceOnly: true,
    approved: false,
    autoApproved: false,
    requiresHumanReview: true,
    decision: null,
    missing,
    minQuoteLength,
    sources: sources.map((s) => ({ id: s.id, charLength: s.text.length })),
    counts: { total, verified: conclusions.length, dropped: dropped.length },
    conclusions,
    dropped,
    instruction: verdict === 'needs_human_review'
      ? '全部审稿结论均附逐字引证且已在源文本中核实；仍为证据包，须人工复核后才能采信或批准。'
      : '存在无源、缺引证或引证无法在源文本中逐字核实的结论，已丢弃并降级 indeterminate，不得据此通过或批准。',
  });
}

export const auditReviewCitations = evaluateReviewCitationGate;
