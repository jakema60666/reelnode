/**
 * ReelNode - src/core/novelIndex.js
 * Pure, zero-dependency, deterministic novel indexing, episode mapping,
 * foreshadow reconciliation, and agent task brief module (P0-8).
 *
 * Provides:
 *   - Chapter heading parsing (Arabic + Chinese numerals 一..九百九十九+)
 *   - Deterministic novel chapter indexing with duplicate/gap detection
 *   - Serializable resumable indexing checkpoints
 *   - Novel Brief & Story Engine normalization/validation
 *   - Automatic/manual episode map creation & validation
 *   - Foreshadow ledger creation & reconciliation
 *   - Agent task brief markdown generation
 *   - Aggregated novel package validation
 *
 * Issue schema:
 *   { field, category, severity: 'error'|'warning', message, suggestion, source? }
 */

const CHINESE_DIGITS = Object.freeze({
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
});

const CHINESE_UNITS = Object.freeze({
  十: 10, 百: 100, 千: 1000,
});

const CN_HEADING_RE = /^[ \t]*第\s*([0-9]+|[零〇一二两三四五六七八九十百千]+)\s*[章回卷](?:[ \t]*[:：、.\-—]?[ \t]*([^\r\n]*))?$/;
const EN_HEADING_RE = /^[ \t]*Chapter[ \t]+([0-9]+)(?:[ \t]*[:：.\-—]?[ \t]*([^\r\n]*))?$/i;

function round4(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 10000) / 10000;
}

function cleanStr(value) {
  return typeof value === 'string' ? value.trim() : (value === null || value === undefined ? '' : String(value).trim());
}

/**
 * Deterministic 64-bit-style hex hash built from two independent 32-bit FNV-1a passes.
 * @param {string} input
 * @returns {string} 16-char lowercase hex string
 */
function fnv1aHex(input) {
  const str = String(input ?? '');
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const p1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const p2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return p1 + p2;
}

/**
 * Parses Arabic or Chinese chapter numerals (e.g. 一=1, 十=10, 十二=12, 二十=20, 一百零三=103, 一百一十=110).
 * @param {string|number} raw
 * @returns {number}
 */
function parseChapterNumber(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const s = String(raw ?? '').trim();
  if (!s) return NaN;
  if (/^\d+$/.test(s)) return Number.parseInt(s, 10);

  let total = 0;
  let current = 0;
  let hasCurrent = false;

  for (const ch of s) {
    if (Object.prototype.hasOwnProperty.call(CHINESE_DIGITS, ch)) {
      current = CHINESE_DIGITS[ch];
      hasCurrent = true;
    } else if (Object.prototype.hasOwnProperty.call(CHINESE_UNITS, ch)) {
      const unit = CHINESE_UNITS[ch];
      if (!hasCurrent || current === 0) {
        total += unit;
      } else {
        total += current * unit;
      }
      current = 0;
      hasCurrent = false;
    } else {
      return NaN;
    }
  }
  total += current;
  return total > 0 ? total : NaN;
}

/**
 * Standalone quoted-dialogue counter (keeps novelIndex strictly zero-dependency).
 * @param {string} text
 * @returns {number}
 */
function countDialogues(text) {
  if (typeof text !== 'string' || !text) return 0;
  let count = 0;
  let i = 0;
  const pairs = [['“', '”'], ['「', '」'], ['『', '』'], ['"', '"']];
  while (i < text.length) {
    const ch = text[i];
    let closeCh = null;
    for (const [open, close] of pairs) {
      if (ch === open) {
        closeCh = close;
        break;
      }
    }
    if (!closeCh) {
      i += 1;
      continue;
    }
    const closeIdx = text.indexOf(closeCh, i + 1);
    const limit = ch === '"' ? text.indexOf('\n', i + 1) : text.indexOf('\n\n', i + 1);
    if (closeIdx === -1 || (limit !== -1 && closeIdx > limit)) {
      i += 1;
      continue;
    }
    if (closeIdx > i + 1) count += 1;
    i = closeIdx + 1;
  }
  return count;
}

/**
 * Parses line-start chapter headings from raw novel text.
 * Supports `第X章`/`回`/`卷` (Arabic or Chinese numerals) and `Chapter N`.
 * `start` and `end` are JS string indices (`end` is next chapter start or `text.length`).
 *
 * @param {string} text
 * @returns {Array<{ chapter: number, title: string, start: number, end: number }>}
 */
export function parseChapterHeadings(text) {
  if (typeof text !== 'string' || text.length === 0) return [];
  const headings = [];
  let offset = 0;

  while (offset < text.length) {
    const nl = text.indexOf('\n', offset);
    const lineEnd = nl === -1 ? text.length : nl;
    const rawLine = text.slice(offset, lineEnd).replace(/\r$/, '');

    const match = CN_HEADING_RE.exec(rawLine) || EN_HEADING_RE.exec(rawLine);
    if (match) {
      const chNum = parseChapterNumber(match[1]);
      if (Number.isFinite(chNum) && chNum >= 0) {
        headings.push({
          chapter: chNum,
          title: cleanStr(match[2]),
          start: offset,
          end: text.length,
        });
      }
    }

    if (nl === -1) break;
    offset = nl + 1;
  }

  for (let i = 0; i < headings.length - 1; i++) {
    headings[i].end = headings[i + 1].start;
  }

  return headings;
}

function normalizeChapterInputList(input) {
  if (typeof input === 'string') {
    const headings = parseChapterHeadings(input);
    if (headings.length === 0) {
      if (input.length === 0) return [];
      return [{
        chapter: 1,
        title: '',
        start: 0,
        end: input.length,
        text: input,
      }];
    }
    return headings.map((h) => ({
      chapter: h.chapter,
      title: h.title,
      start: h.start,
      end: h.end,
      text: input.slice(h.start, h.end),
    }));
  }

  const rawList = Array.isArray(input)
    ? input
    : (input && typeof input === 'object' && Array.isArray(input.chapters) ? input.chapters : []);

  let cursor = 0;
  return rawList.map((item, idx) => {
    const chObj = item && typeof item === 'object' ? item : {};
    const rawNum = chObj.chapter !== undefined
      ? chObj.chapter
      : (chObj.chapterNumber !== undefined ? chObj.chapterNumber : idx + 1);
    const parsedNum = parseChapterNumber(rawNum);
    const chapter = Number.isFinite(parsedNum) ? parsedNum : rawNum;
    const text = typeof chObj.text === 'string'
      ? chObj.text
      : (typeof chObj.content === 'string' ? chObj.content : '');
    const start = Number.isInteger(chObj.start) ? chObj.start : cursor;
    const end = Number.isInteger(chObj.end) ? chObj.end : start + text.length;
    cursor = Math.max(cursor + text.length, end);
    return {
      chapter,
      title: cleanStr(chObj.title),
      start,
      end,
      text,
    };
  });
}

function buildChapterEntry(ch) {
  return {
    chapter: ch.chapter,
    title: ch.title,
    start: ch.start,
    end: ch.end,
    charCount: ch.text.length,
    dialogueCount: countDialogues(ch.text),
    checksum: fnv1aHex(`${ch.chapter}|${ch.title}|${ch.text}`),
  };
}

function detectChapterNumberWarnings(entries) {
  const warnings = [];
  const seen = new Set();
  const numeric = [];

  for (const e of entries) {
    const key = String(e.chapter);
    if (seen.has(key)) {
      warnings.push({
        field: 'chapters',
        category: 'duplicate_chapter',
        severity: 'warning',
        message: `Duplicate chapter number detected: ${e.chapter}.`,
        suggestion: 'Ensure each chapter carries a unique chapter number.',
      });
    } else {
      seen.add(key);
    }
    if (typeof e.chapter === 'number' && Number.isInteger(e.chapter)) {
      numeric.push(e.chapter);
    }
  }

  const sortedUnique = Array.from(new Set(numeric)).sort((a, b) => a - b);
  for (let i = 1; i < sortedUnique.length; i++) {
    const prev = sortedUnique[i - 1];
    const cur = sortedUnique[i];
    if (cur - prev > 1) {
      const missingList = [];
      for (let m = prev + 1; m < cur; m++) missingList.push(m);
      warnings.push({
        field: 'chapters',
        category: 'chapter_gap',
        severity: 'warning',
        message: `Chapter sequence gap between ${prev} and ${cur} (missing: ${missingList.join(', ')}).`,
        suggestion: 'Verify whether chapters were skipped or misnumbered.',
      });
    }
  }

  return warnings;
}

/**
 * Builds a deterministic chapter index from a full novel string, chapter array, or `{ chapters }`.
 * @param {string|Array<object>|{ chapters: Array<object> }} input
 * @param {{ version?: string|number }} [opts]
 * @returns {{ version: string|number, totalChapters: number, totalChars: number, chapters: Array<object>, warnings: Array<object> }}
 */
export function buildNovelIndex(input, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const version = options.version !== undefined ? options.version : 1;
  const normalized = normalizeChapterInputList(input);
  const chapters = normalized.map(buildChapterEntry);
  const totalChars = chapters.reduce((acc, ch) => acc + ch.charCount, 0);
  const warnings = detectChapterNumberWarnings(chapters);

  return {
    version,
    totalChapters: chapters.length,
    totalChars,
    chapters,
    warnings,
  };
}

function extractChapterIds(indexOrTotal) {
  if (typeof indexOrTotal === 'number' && Number.isInteger(indexOrTotal) && indexOrTotal >= 0) {
    const list = [];
    for (let i = 1; i <= indexOrTotal; i++) list.push(i);
    return list;
  }
  if (Array.isArray(indexOrTotal)) {
    return indexOrTotal.map((item, idx) => {
      if (typeof item === 'number' || typeof item === 'string') return item;
      if (item && typeof item === 'object') {
        return item.chapter !== undefined
          ? item.chapter
          : (item.chapterNumber !== undefined ? item.chapterNumber : idx + 1);
      }
      return idx + 1;
    });
  }
  if (indexOrTotal && typeof indexOrTotal === 'object' && Array.isArray(indexOrTotal.chapters)) {
    return extractChapterIds(indexOrTotal.chapters);
  }
  throw new TypeError('createIndexCheckpoint expects a novel index, chapter array, or non-negative integer');
}

function sortChaptersByOrder(list, referenceOrder) {
  const orderMap = new Map();
  referenceOrder.forEach((ch, i) => {
    if (!orderMap.has(String(ch))) orderMap.set(String(ch), i);
  });
  return [...list].sort((a, b) => {
    const ai = orderMap.has(String(a)) ? orderMap.get(String(a)) : Number.MAX_SAFE_INTEGER;
    const bi = orderMap.has(String(b)) ? orderMap.get(String(b)) : Number.MAX_SAFE_INTEGER;
    if (ai !== bi) return ai - bi;
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return String(a).localeCompare(String(b));
  });
}

function deriveCheckpointStatus(chapters, completed) {
  const completedKeys = new Set(completed.map((c) => String(c)));
  const remaining = chapters.filter((c) => !completedKeys.has(String(c)));
  const nextChapter = remaining.length > 0 ? remaining[0] : null;
  let status = 'pending';
  if (chapters.length === 0 || remaining.length === 0) {
    status = 'complete';
  } else if (completed.length > 0) {
    status = 'in_progress';
  }
  return { nextChapter, status, remaining };
}

/**
 * Creates a deterministic indexing checkpoint.
 * @param {object|Array<object|number|string>|number} indexOrTotal
 * @param {{ version?: string|number, now?: string|number|null }} [opts]
 * @returns {{ version: string|number, totalChapters: number, chapters: Array<number|string>, completed: Array<number|string>, nextChapter: number|string|null, status: 'pending'|'in_progress'|'complete', updatedAt: string|number|null }}
 */
export function createIndexCheckpoint(indexOrTotal, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const chapters = extractChapterIds(indexOrTotal);
  const version = options.version !== undefined
    ? options.version
    : (indexOrTotal && typeof indexOrTotal === 'object' && !Array.isArray(indexOrTotal) && indexOrTotal.version !== undefined
      ? indexOrTotal.version
      : 1);
  const { nextChapter, status } = deriveCheckpointStatus(chapters, []);

  return {
    version,
    totalChapters: chapters.length,
    chapters,
    completed: [],
    nextChapter,
    status,
    updatedAt: options.now !== undefined ? options.now : null,
  };
}

/**
 * Marks a chapter as indexed on a new checkpoint copy (idempotent, never mutates input).
 * @param {object} checkpoint
 * @param {number|string} chapter
 * @param {{ now?: string|number|null }} [opts]
 * @returns {object}
 */
export function markChapterIndexed(checkpoint, chapter, opts = {}) {
  if (!checkpoint || typeof checkpoint !== 'object' || !Array.isArray(checkpoint.chapters)) {
    throw new TypeError('markChapterIndexed expects a valid checkpoint object');
  }
  const options = opts && typeof opts === 'object' ? opts : {};
  const seen = new Set(checkpoint.completed.map((c) => String(c)));
  const nextCompleted = [...checkpoint.completed];
  if (!seen.has(String(chapter))) {
    nextCompleted.push(chapter);
  }
  const sorted = sortChaptersByOrder(nextCompleted, checkpoint.chapters);
  const { nextChapter, status } = deriveCheckpointStatus(checkpoint.chapters, sorted);

  return {
    version: checkpoint.version,
    totalChapters: checkpoint.totalChapters,
    chapters: [...checkpoint.chapters],
    completed: sorted,
    nextChapter,
    status,
    updatedAt: options.now !== undefined ? options.now : (checkpoint.updatedAt ?? null),
  };
}

/**
 * Computes the current resume position and progress for a checkpoint.
 * @param {object} checkpoint
 * @returns {{ nextChapter: number|string|null, remaining: Array<number|string>, done: boolean, progress: number }}
 */
export function getResumePoint(checkpoint) {
  if (!checkpoint || typeof checkpoint !== 'object' || !Array.isArray(checkpoint.chapters) || !Array.isArray(checkpoint.completed)) {
    throw new TypeError('getResumePoint expects a valid checkpoint object');
  }
  const completedKeys = new Set(checkpoint.completed.map((c) => String(c)));
  const remaining = checkpoint.chapters.filter((c) => !completedKeys.has(String(c)));
  const knownCompleted = checkpoint.chapters.length - remaining.length;
  const progress = checkpoint.chapters.length === 0 ? 1 : round4(knownCompleted / checkpoint.chapters.length);

  return {
    nextChapter: remaining.length > 0 ? remaining[0] : null,
    remaining,
    done: remaining.length === 0,
    progress,
  };
}

/**
 * Serializes a checkpoint to a deterministic JSON string.
 * @param {object} checkpoint
 * @returns {string}
 */
export function serializeCheckpoint(checkpoint) {
  if (!checkpoint || typeof checkpoint !== 'object' || !Array.isArray(checkpoint.chapters) || !Array.isArray(checkpoint.completed)) {
    throw new TypeError('serializeCheckpoint expects a valid checkpoint object');
  }
  return JSON.stringify({
    version: checkpoint.version,
    totalChapters: checkpoint.totalChapters,
    chapters: checkpoint.chapters,
    completed: checkpoint.completed,
    nextChapter: checkpoint.nextChapter ?? null,
    status: checkpoint.status,
    updatedAt: checkpoint.updatedAt ?? null,
  });
}

/**
 * Parses and validates a serialized checkpoint JSON string. Throws TypeError on invalid input.
 * @param {string} json
 * @returns {object}
 */
export function parseCheckpoint(json) {
  if (typeof json !== 'string' || !json.trim()) {
    throw new TypeError('parseCheckpoint expects a non-empty JSON string');
  }
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch (err) {
    throw new TypeError(`Invalid checkpoint JSON: ${err.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TypeError('Checkpoint JSON must decode to an object');
  }
  if (!Array.isArray(parsed.chapters) || !Array.isArray(parsed.completed)) {
    throw new TypeError('Checkpoint must include chapters and completed arrays');
  }
  if (typeof parsed.totalChapters !== 'number' || !Number.isInteger(parsed.totalChapters) || parsed.totalChapters < 0) {
    throw new TypeError('Checkpoint.totalChapters must be a non-negative integer');
  }
  if (!['pending', 'in_progress', 'complete'].includes(parsed.status)) {
    throw new TypeError('Checkpoint.status must be pending, in_progress, or complete');
  }
  if (parsed.version === undefined) {
    throw new TypeError('Checkpoint.version is required');
  }
  const { nextChapter, status } = deriveCheckpointStatus(parsed.chapters, parsed.completed);
  return {
    version: parsed.version,
    totalChapters: parsed.totalChapters,
    chapters: [...parsed.chapters],
    completed: sortChaptersByOrder(parsed.completed, parsed.chapters),
    nextChapter,
    status,
    updatedAt: parsed.updatedAt !== undefined ? parsed.updatedAt : null,
  };
}

/**
 * Resumably indexes chapters in batches. Concatenating `entries` across batches equals
 * `buildNovelIndex(chapters).chapters` exactly (including offsets and checksums).
 *
 * @param {string|Array<object>|{ chapters: Array<object> }} chapters
 * @param {{ checkpoint?: object, batchSize?: number, version?: string|number, now?: string|number|null }} [opts]
 * @returns {{ entries: Array<object>, checkpoint: object, done: boolean, processed: Array<number|string> }}
 */
export function indexChaptersResumable(chapters, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const normalized = normalizeChapterInputList(chapters);
  let checkpoint = options.checkpoint
    ? {
      ...options.checkpoint,
      chapters: [...options.checkpoint.chapters],
      completed: [...options.checkpoint.completed],
    }
    : createIndexCheckpoint(normalized, {
      version: options.version !== undefined ? options.version : 1,
      now: options.now !== undefined ? options.now : null,
    });

  const completedKeys = new Set(checkpoint.completed.map((c) => String(c)));
  const pending = normalized.filter((ch) => !completedKeys.has(String(ch.chapter)));
  const batchLimit = Number.isInteger(options.batchSize) && options.batchSize > 0
    ? options.batchSize
    : pending.length;
  const batch = pending.slice(0, batchLimit);

  const entries = [];
  const processed = [];
  for (const ch of batch) {
    entries.push(buildChapterEntry(ch));
    processed.push(ch.chapter);
    checkpoint = markChapterIndexed(checkpoint, ch.chapter, { now: options.now });
  }

  const resume = getResumePoint(checkpoint);
  return {
    entries,
    checkpoint,
    done: resume.done,
    processed,
  };
}

/**
 * Normalizes and validates a novel brief.
 * @param {object} input
 * @returns {{ ok: boolean, brief: object, issues: Array<object> }}
 */
export function createNovelBrief(input) {
  const src = input && typeof input === 'object' ? input : {};
  const themes = Array.isArray(src.themes)
    ? src.themes.map((t) => cleanStr(t)).filter(Boolean)
    : (typeof src.themes === 'string' && src.themes.trim()
      ? src.themes.split(/[，,、;；/]+/).map((s) => s.trim()).filter(Boolean)
      : []);

  const brief = {
    title: cleanStr(src.title),
    author: cleanStr(src.author),
    genre: cleanStr(src.genre),
    logline: cleanStr(src.logline),
    protagonist: cleanStr(src.protagonist),
    coreConflict: cleanStr(src.coreConflict),
    themes,
    targetEpisodes: Number.isFinite(Number(src.targetEpisodes)) && Number(src.targetEpisodes) > 0
      ? Number(src.targetEpisodes)
      : null,
    targetEpisodeSeconds: Number.isFinite(Number(src.targetEpisodeSeconds)) && Number(src.targetEpisodeSeconds) > 0
      ? Number(src.targetEpisodeSeconds)
      : null,
    sourceVersion: src.sourceVersion !== undefined ? src.sourceVersion : null,
  };

  const issues = [];
  if (!brief.title) {
    issues.push({
      field: 'title',
      category: 'missing_required_field',
      severity: 'error',
      message: 'Novel brief is missing title.',
      suggestion: 'Provide the novel or adaptation project title.',
    });
  }
  if (!brief.logline) {
    issues.push({
      field: 'logline',
      category: 'missing_required_field',
      severity: 'error',
      message: 'Novel brief is missing logline.',
      suggestion: 'Add a one-sentence logline capturing protagonist, conflict, and stakes.',
    });
  }

  return {
    ok: !issues.some((i) => i.severity === 'error'),
    brief,
    issues,
  };
}

/**
 * Normalizes and validates a story engine definition.
 * @param {object} input
 * @returns {{ ok: boolean, engine: object, issues: Array<object> }}
 */
export function createStoryEngine(input) {
  const src = input && typeof input === 'object' ? input : {};
  const engine = {
    engineId: cleanStr(src.engineId) || null,
    premise: cleanStr(src.premise),
    protagonistGoal: cleanStr(src.protagonistGoal),
    obstacle: cleanStr(src.obstacle),
    escalation: cleanStr(src.escalation),
    payoff: cleanStr(src.payoff),
    repeatableBeat: cleanStr(src.repeatableBeat),
  };

  const issues = [];
  for (const field of ['protagonistGoal', 'obstacle', 'payoff']) {
    if (!engine[field]) {
      issues.push({
        field,
        category: 'missing_required_field',
        severity: 'error',
        message: `Story engine is missing "${field}".`,
        suggestion: `Define "${field}" so each episode drives a coherent dramatic loop.`,
      });
    }
  }

  return {
    ok: !issues.some((i) => i.severity === 'error'),
    engine,
    issues,
  };
}

/**
 * Automatically builds an episode map from a novel index (or chapter array),
 * covering every chapter once without overlap or omission.
 *
 * @param {object|Array<object>} index
 * @param {{ chaptersPerEpisode?: number, episodeCount?: number }} [opts]
 * @returns {{ episodes: Array<object>, totalEpisodes: number }}
 */
export function buildEpisodeMap(index, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const chapters = Array.isArray(index)
    ? index
    : (index && typeof index === 'object' && Array.isArray(index.chapters) ? index.chapters : []);

  if (chapters.length === 0) {
    return { episodes: [], totalEpisodes: 0 };
  }

  const groups = [];
  if (Number.isInteger(options.episodeCount) && options.episodeCount > 0) {
    const targetCount = Math.min(options.episodeCount, chapters.length);
    const baseSize = Math.floor(chapters.length / targetCount);
    const remainder = chapters.length % targetCount;
    let cursor = 0;
    for (let i = 0; i < targetCount; i++) {
      const size = baseSize + (i < remainder ? 1 : 0);
      groups.push(chapters.slice(cursor, cursor + size));
      cursor += size;
    }
  } else {
    const perEp = Number.isInteger(options.chaptersPerEpisode) && options.chaptersPerEpisode > 0
      ? options.chaptersPerEpisode
      : 1;
    for (let i = 0; i < chapters.length; i += perEp) {
      groups.push(chapters.slice(i, i + perEp));
    }
  }

  const episodes = groups.map((group, idx) => {
    const chapterIds = group.map((c) => c.chapter);
    const charCount = group.reduce((acc, c) => {
      if (typeof c.charCount === 'number') return acc + c.charCount;
      if (typeof c.text === 'string') return acc + c.text.length;
      if (typeof c.content === 'string') return acc + c.content.length;
      return acc;
    }, 0);
    return {
      episode: idx + 1,
      title: `第${idx + 1}集`,
      chapters: chapterIds,
      chapterStart: chapterIds[0],
      chapterEnd: chapterIds[chapterIds.length - 1],
      charCount,
      hook: '',
    };
  });

  return {
    episodes,
    totalEpisodes: episodes.length,
  };
}

/**
 * Normalizes a manual episode map (accepts array or `{ episodes }`).
 * @param {Array<object>|{ episodes: Array<object> }} episodes
 * @param {object} [opts]
 * @returns {{ ok: boolean, episodes: Array<object>, totalEpisodes: number, issues: Array<object> }}
 */
export function createEpisodeMap(episodes, opts = {}) {
  void opts;
  const rawList = Array.isArray(episodes)
    ? episodes
    : (episodes && typeof episodes === 'object' && Array.isArray(episodes.episodes) ? episodes.episodes : []);

  const normalized = rawList.map((ep, idx) => {
    const src = ep && typeof ep === 'object' ? ep : {};
    const epNum = src.episode !== undefined && src.episode !== null ? src.episode : idx + 1;
    const chList = Array.isArray(src.chapters) ? [...src.chapters] : [];
    const chapterStart = src.chapterStart !== undefined && src.chapterStart !== null
      ? src.chapterStart
      : (chList.length > 0 ? chList[0] : null);
    const chapterEnd = src.chapterEnd !== undefined && src.chapterEnd !== null
      ? src.chapterEnd
      : (chList.length > 0 ? chList[chList.length - 1] : null);

    return {
      episode: epNum,
      title: cleanStr(src.title) || `第${epNum}集`,
      chapters: chList,
      chapterStart,
      chapterEnd,
      hook: cleanStr(src.hook),
      foreshadowPlants: Array.isArray(src.foreshadowPlants) ? [...src.foreshadowPlants] : [],
      foreshadowPayoffs: Array.isArray(src.foreshadowPayoffs) ? [...src.foreshadowPayoffs] : [],
    };
  });

  const validation = validateEpisodeMap({ episodes: normalized });
  return {
    ok: validation.ok,
    episodes: normalized,
    totalEpisodes: normalized.length,
    issues: validation.issues,
  };
}

/**
 * Validates an episode map for duplicate/gap episode numbers, overlapping or missing chapter
 * assignments, invalid chapter ranges, empty episodes, and missing hooks.
 *
 * @param {{ episodes: Array<object> }|Array<object>} episodeMap
 * @param {object} [index]
 * @returns {{ ok: boolean, blocked: boolean, issues: Array<object> }}
 */
export function validateEpisodeMap(episodeMap, index = undefined) {
  const episodes = Array.isArray(episodeMap)
    ? episodeMap
    : (episodeMap && typeof episodeMap === 'object' && Array.isArray(episodeMap.episodes) ? episodeMap.episodes : []);

  const issues = [];
  const seenEpisodes = new Set();
  const numericEpisodes = [];
  const assignedChapters = new Map();

  for (let i = 0; i < episodes.length; i++) {
    const ep = episodes[i] && typeof episodes[i] === 'object' ? episodes[i] : {};
    const epId = ep.episode !== undefined && ep.episode !== null ? ep.episode : i + 1;
    const epKey = String(epId);

    if (seenEpisodes.has(epKey)) {
      issues.push({
        field: 'episode',
        category: 'duplicate_episode',
        severity: 'error',
        message: `Duplicate episode number detected: ${epId}.`,
        suggestion: 'Assign a unique sequential episode number to each episode.',
      });
    } else {
      seenEpisodes.add(epKey);
    }
    if (typeof epId === 'number' && Number.isInteger(epId)) {
      numericEpisodes.push(epId);
    }

    const chList = Array.isArray(ep.chapters) ? ep.chapters : [];
    if (chList.length === 0) {
      issues.push({
        field: 'chapters',
        category: 'empty_episode',
        severity: 'error',
        message: `Episode ${epId} has no assigned chapters.`,
        suggestion: 'Assign at least one chapter to every episode.',
      });
    }

    if (
      typeof ep.chapterStart === 'number'
      && typeof ep.chapterEnd === 'number'
      && ep.chapterStart > ep.chapterEnd
    ) {
      issues.push({
        field: 'chapterStart',
        category: 'invalid_chapter_range',
        severity: 'error',
        message: `Episode ${epId} has chapterStart (${ep.chapterStart}) > chapterEnd (${ep.chapterEnd}).`,
        suggestion: 'Ensure chapterStart is less than or equal to chapterEnd.',
      });
    }

    for (const ch of chList) {
      const chKey = String(ch);
      if (assignedChapters.has(chKey)) {
        issues.push({
          field: 'chapters',
          category: 'chapter_overlap',
          severity: 'error',
          message: `Chapter ${ch} is assigned to both episode ${assignedChapters.get(chKey)} and episode ${epId}.`,
          suggestion: 'Assign each chapter to exactly one episode.',
        });
      } else {
        assignedChapters.set(chKey, epId);
      }
    }

    if (!cleanStr(ep.hook)) {
      issues.push({
        field: 'hook',
        category: 'missing_hook',
        severity: 'warning',
        message: `Episode ${epId} is missing an ending hook.`,
        suggestion: 'Add a cliffhanger, reversal, or open question to retain viewers into the next episode.',
      });
    }
  }

  const sortedEps = Array.from(new Set(numericEpisodes)).sort((a, b) => a - b);
  for (let i = 1; i < sortedEps.length; i++) {
    const prev = sortedEps[i - 1];
    const cur = sortedEps[i];
    if (cur - prev > 1) {
      issues.push({
        field: 'episode',
        category: 'episode_gap',
        severity: 'error',
        message: `Episode sequence gap between ${prev} and ${cur}.`,
        suggestion: 'Keep episode numbering contiguous without gaps.',
      });
    }
  }

  if (index && typeof index === 'object' && Array.isArray(index.chapters)) {
    for (const ch of index.chapters) {
      const chKey = String(ch.chapter);
      if (!assignedChapters.has(chKey)) {
        issues.push({
          field: 'chapters',
          category: 'unassigned_chapter',
          severity: 'error',
          message: `Chapter ${ch.chapter} from the novel index is not assigned to any episode.`,
          suggestion: 'Add the missing chapter to an episode so coverage is complete.',
        });
      }
    }
  }

  const blocked = issues.some((i) => i.severity === 'error');
  return {
    ok: !blocked,
    blocked,
    issues,
  };
}

/**
 * Normalizes a foreshadow ledger (accepts array or `{ entries }`).
 * @param {Array<object>|{ entries: Array<object> }} entries
 * @returns {{ ok: boolean, entries: Array<object>, issues: Array<object> }}
 */
export function createForeshadowLedger(entries) {
  const rawList = Array.isArray(entries)
    ? entries
    : (entries && typeof entries === 'object' && Array.isArray(entries.entries) ? entries.entries : []);

  const issues = [];
  const normalized = rawList.map((item, idx) => {
    const src = item && typeof item === 'object' ? item : {};
    const id = cleanStr(src.id);
    if (!id) {
      issues.push({
        field: 'id',
        category: 'missing_required_field',
        severity: 'error',
        message: `Foreshadow entry at index ${idx} is missing id.`,
        suggestion: 'Provide a unique identifier for each foreshadow entry.',
      });
    }

    const plantedEpisode = src.plantedEpisode !== undefined && src.plantedEpisode !== null ? src.plantedEpisode : null;
    const payoffEpisode = src.payoffEpisode !== undefined && src.payoffEpisode !== null ? src.payoffEpisode : null;
    const plantedChapter = src.plantedChapter !== undefined && src.plantedChapter !== null ? src.plantedChapter : null;
    const payoffChapter = src.payoffChapter !== undefined && src.payoffChapter !== null ? src.payoffChapter : null;

    let status;
    if (src.status === 'planted' || src.status === 'paid_off' || src.status === 'open') {
      status = src.status;
    } else {
      status = payoffEpisode !== null ? 'paid_off' : 'open';
    }

    return {
      id,
      title: cleanStr(src.title),
      description: cleanStr(src.description),
      plantedEpisode,
      plantedChapter,
      payoffEpisode,
      payoffChapter,
      status,
    };
  });

  return {
    ok: !issues.some((i) => i.severity === 'error'),
    entries: normalized,
    issues,
  };
}

/**
 * Reconciles foreshadow plants and payoffs for logical consistency and overdue items.
 * @param {Array<object>|{ entries: Array<object> }} ledgerOrEntries
 * @param {{ totalEpisodes?: number, strictOverdue?: boolean }} [opts]
 * @returns {{ ok: boolean, blocked: boolean, issues: Array<object>, open: string[], paidOff: string[], overdue: string[] }}
 */
export function reconcileForeshadows(ledgerOrEntries, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const entries = Array.isArray(ledgerOrEntries)
    ? ledgerOrEntries
    : (ledgerOrEntries && typeof ledgerOrEntries === 'object' && Array.isArray(ledgerOrEntries.entries)
      ? ledgerOrEntries.entries
      : []);

  const hasTotalEpisodes = Number.isInteger(options.totalEpisodes) && options.totalEpisodes > 0;
  const totalEpisodes = hasTotalEpisodes ? options.totalEpisodes : null;
  const strictOverdue = Boolean(options.strictOverdue);

  const issues = [];
  const seenIds = new Set();
  const open = [];
  const paidOff = [];
  const overdue = [];

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] && typeof entries[i] === 'object' ? entries[i] : {};
    const id = cleanStr(entry.id) || `foreshadow_${i + 1}`;
    const plantedEpisode = entry.plantedEpisode !== undefined && entry.plantedEpisode !== null ? entry.plantedEpisode : null;
    const payoffEpisode = entry.payoffEpisode !== undefined && entry.payoffEpisode !== null ? entry.payoffEpisode : null;
    const status = entry.status || (payoffEpisode !== null ? 'paid_off' : 'open');

    if (seenIds.has(id)) {
      issues.push({
        field: 'id',
        category: 'duplicate_foreshadow_id',
        severity: 'error',
        message: `Duplicate foreshadow id detected: "${id}".`,
        suggestion: 'Give each foreshadow setup/payoff a distinct id.',
      });
    } else {
      seenIds.add(id);
    }

    if (payoffEpisode !== null && plantedEpisode === null) {
      issues.push({
        field: 'plantedEpisode',
        category: 'payoff_without_plant',
        severity: 'error',
        message: `Foreshadow "${id}" specifies payoffEpisode (${payoffEpisode}) without a plantedEpisode.`,
        suggestion: 'Record where the foreshadow is planted before paying it off.',
      });
    }

    if (plantedEpisode !== null && payoffEpisode !== null && payoffEpisode < plantedEpisode) {
      issues.push({
        field: 'payoffEpisode',
        category: 'payoff_before_plant',
        severity: 'error',
        message: `Foreshadow "${id}" pays off in episode ${payoffEpisode} before it is planted in episode ${plantedEpisode}.`,
        suggestion: 'Adjust plantedEpisode or payoffEpisode so payoff occurs on or after plant.',
      });
    }

    if (status === 'paid_off' && payoffEpisode === null) {
      issues.push({
        field: 'status',
        category: 'status_payoff_mismatch',
        severity: 'error',
        message: `Foreshadow "${id}" is marked "paid_off" but has no payoffEpisode.`,
        suggestion: 'Set payoffEpisode or revert status to "open"/"planted".',
      });
    } else if (status !== 'paid_off' && payoffEpisode !== null) {
      issues.push({
        field: 'status',
        category: 'status_payoff_mismatch',
        severity: 'warning',
        message: `Foreshadow "${id}" has payoffEpisode (${payoffEpisode}) but status is "${status}".`,
        suggestion: 'Update status to "paid_off" if the payoff is finalized.',
      });
    }

    if (status === 'paid_off' && payoffEpisode !== null) {
      paidOff.push(id);
    } else {
      open.push(id);
    }

    if (totalEpisodes !== null) {
      const exceedsRange = payoffEpisode !== null && payoffEpisode > totalEpisodes;
      const unresolvedInRange = payoffEpisode === null
        && status !== 'paid_off'
        && plantedEpisode !== null
        && plantedEpisode <= totalEpisodes;
      if (exceedsRange || unresolvedInRange) {
        overdue.push(id);
        issues.push({
          field: 'payoffEpisode',
          category: 'foreshadow_overdue',
          severity: strictOverdue ? 'error' : 'warning',
          message: exceedsRange
            ? `Foreshadow "${id}" payoffEpisode (${payoffEpisode}) exceeds totalEpisodes (${totalEpisodes}).`
            : `Foreshadow "${id}" planted in episode ${plantedEpisode} remains unresolved within totalEpisodes (${totalEpisodes}).`,
          suggestion: 'Schedule a payoff within the episode range or intentionally mark it for a later season.',
        });
      }
    }
  }

  const blocked = issues.some((i) => i.severity === 'error');
  return {
    ok: !blocked,
    blocked,
    issues,
    open,
    paidOff,
    overdue,
  };
}

/**
 * Generates a structured markdown task brief for an external agent adapting a single episode.
 * Throws TypeError when `brief` or `episode` is missing.
 *
 * @param {{ brief: object, engine?: object, episode: object, episodeMap?: object, index?: object, chapters?: Array<object>, foreshadows?: object|Array<object>, constraints?: Array<string> }} input
 * @returns {string}
 */
export function buildAgentTaskBrief(input) {
  if (!input || typeof input !== 'object') {
    throw new TypeError('buildAgentTaskBrief expects a config object');
  }
  const briefObj = input.brief && input.brief.brief ? input.brief.brief : input.brief;
  const episodeObj = input.episode;
  if (!briefObj || typeof briefObj !== 'object') {
    throw new TypeError('buildAgentTaskBrief requires brief');
  }
  if (!episodeObj || typeof episodeObj !== 'object') {
    throw new TypeError('buildAgentTaskBrief requires episode');
  }
  const engineObj = input.engine && input.engine.engine ? input.engine.engine : (input.engine || {});
  const epNum = episodeObj.episode ?? '?';
  const epTitle = cleanStr(episodeObj.title) || `第${epNum}集`;

  const epChapters = Array.isArray(episodeObj.chapters) && episodeObj.chapters.length > 0
    ? [...episodeObj.chapters]
    : (Array.isArray(input.chapters) ? input.chapters.map((c) => (typeof c === 'object' ? c.chapter : c)) : []);
  const chStart = episodeObj.chapterStart ?? (epChapters.length > 0 ? epChapters[0] : '?');
  const chEnd = episodeObj.chapterEnd ?? (epChapters.length > 0 ? epChapters[epChapters.length - 1] : '?');

  const ledgerEntries = Array.isArray(input.foreshadows)
    ? input.foreshadows
    : (input.foreshadows && Array.isArray(input.foreshadows.entries) ? input.foreshadows.entries : []);

  const plants = [];
  const payoffs = [];
  for (const f of ledgerEntries) {
    if (!f || typeof f !== 'object') continue;
    const label = `${cleanStr(f.id) || '未命名'}${f.title || f.description ? `：${cleanStr(f.title || f.description)}` : ''}`;
    if (f.plantedEpisode === epNum) plants.push(label);
    if (f.payoffEpisode === epNum) payoffs.push(label);
  }
  if (Array.isArray(episodeObj.foreshadowPlants)) {
    for (const p of episodeObj.foreshadowPlants) plants.push(String(p));
  }
  if (Array.isArray(episodeObj.foreshadowPayoffs)) {
    for (const p of episodeObj.foreshadowPayoffs) payoffs.push(String(p));
  }

  const lines = [
    `# Agent 任务书 — 第 ${epNum} 集：${epTitle}`,
    '',
    '## 1. 故事概要（Novel Brief）',
    `- 书名/项目：${cleanStr(briefObj.title) || '（未填）'}`,
    `- 一句话梗概：${cleanStr(briefObj.logline) || '（未填）'}`,
  ];
  if (briefObj.genre) lines.push(`- 类型：${cleanStr(briefObj.genre)}`);
  if (briefObj.protagonist) lines.push(`- 主角：${cleanStr(briefObj.protagonist)}`);
  if (briefObj.coreConflict) lines.push(`- 核心冲突：${cleanStr(briefObj.coreConflict)}`);
  if (briefObj.sourceVersion !== null && briefObj.sourceVersion !== undefined) {
    lines.push(`- 原文版本：${briefObj.sourceVersion}`);
  }

  lines.push(
    '',
    '## 2. 故事引擎（Story Engine）',
    `- 主角目标：${cleanStr(engineObj.protagonistGoal) || '（未填）'}`,
    `- 核心阻碍：${cleanStr(engineObj.obstacle) || '（未填）'}`,
    `- 阶段回报/兑现：${cleanStr(engineObj.payoff) || '（未填）'}`,
  );
  if (engineObj.premise) lines.push(`- 前提设定：${cleanStr(engineObj.premise)}`);
  if (engineObj.escalation) lines.push(`- 冲突升级：${cleanStr(engineObj.escalation)}`);

  lines.push(
    '',
    '## 3. 本集章节范围',
    `- 集号：第 ${epNum} 集（${epTitle}）`,
    `- 章节区间：第 ${chStart} 章 — 第 ${chEnd} 章`,
    `- 章节清单：${epChapters.length > 0 ? epChapters.join(', ') : '（待补充）'}`,
  );
  if (episodeObj.hook) lines.push(`- 集尾钩子：${cleanStr(episodeObj.hook)}`);

  lines.push(
    '',
    '## 4. 本集伏笔任务',
    `- 本集埋设（Plant）：${plants.length > 0 ? plants.join('；') : '无'}`,
    `- 本集回收（Payoff）：${payoffs.length > 0 ? payoffs.join('；') : '无'}`,
  );

  lines.push(
    '',
    '## 5. 硬约束（Hard Constraints）',
    '- 每个镜头必须携带 `source_span: { chapter, start, end, version }`（JS 字符偏移，end 不含）。',
    '- 对白必须逐句对应原文，不得擅自改写、删减或凭空添加台词。',
    '- 场次划分完成后必须产出不可变版本快照（`snapshotSceneBreakdown`）及确定性校验和。',
    '- 修改原文前必须先列出受影响镜头（`findAffectedShots`），确认 `overlap`/`stale` 与 `shifted` 项。',
  );
  if (Array.isArray(input.constraints)) {
    for (const c of input.constraints) {
      if (cleanStr(c)) lines.push(`- ${cleanStr(c)}`);
    }
  }

  lines.push(
    '',
    '## 6. 输出格式（JSON 结构示意）',
    '```json',
    '{',
    `  "episode": ${JSON.stringify(epNum)},`,
    '  "scenes": [',
    '    {',
    '      "sceneId": "ep1_sc1",',
    '      "sceneNumber": 1,',
    '      "source_span": { "chapter": 1, "start": 0, "end": 120, "version": "v1" },',
    '      "shots": [',
    '        {',
    '          "shotId": "ep1_sc1_sh1",',
    '          "source_span": { "chapter": 1, "start": 0, "end": 48, "version": "v1" },',
    '          "dialogues": [{ "speaker": "角色名", "text": "原文对白" }]',
    '        }',
    '      ]',
    '    }',
    '  ]',
    '}',
    '```',
    '',
    '## 7. Checkpoint 与断点续跑说明',
    `- 使用 \`createIndexCheckpoint\` / \`indexChaptersResumable\` 分批处理本集章节：[${epChapters.join(', ')}]。`,
    '- 每完成一章即调用 `markChapterIndexed` 并通过 `serializeCheckpoint` 持久化，确保中断后可从 `getResumePoint` 无损续跑。',
  );

  return lines.join('\n');
}

/** Alias of `buildAgentTaskBrief`. */
export const buildEpisodeTaskBrief = buildAgentTaskBrief;

/**
 * Aggregates validation across brief, story engine, episode map, and foreshadow ledger.
 * Each issue includes a `source` tag indicating the originating layer.
 *
 * @param {{ brief?: object, engine?: object, episodeMap?: object|Array<object>, foreshadows?: object|Array<object>, index?: object }} pkg
 * @returns {{ ok: boolean, blocked: boolean, issues: Array<object> }}
 */
export function validateNovelPackage(pkg = {}) {
  const input = pkg && typeof pkg === 'object' ? pkg : {};
  const issues = [];
  const pushWithSource = (source, list) => {
    for (const issue of list) {
      issues.push({ ...issue, source });
    }
  };

  if (input.brief !== undefined) {
    const briefInput = input.brief && input.brief.brief ? input.brief.brief : input.brief;
    const res = createNovelBrief(briefInput);
    pushWithSource('brief', res.issues);
  }

  if (input.engine !== undefined) {
    const engineInput = input.engine && input.engine.engine ? input.engine.engine : input.engine;
    const res = createStoryEngine(engineInput);
    pushWithSource('engine', res.issues);
  }

  let totalEpisodes = null;
  if (input.episodeMap !== undefined) {
    const mapRes = validateEpisodeMap(input.episodeMap, input.index);
    pushWithSource('episodeMap', mapRes.issues);
    const eps = Array.isArray(input.episodeMap)
      ? input.episodeMap
      : (input.episodeMap && Array.isArray(input.episodeMap.episodes) ? input.episodeMap.episodes : []);
    if (eps.length > 0) totalEpisodes = eps.length;
  }

  if (input.foreshadows !== undefined) {
    const ledgerRes = createForeshadowLedger(input.foreshadows);
    pushWithSource('foreshadows', ledgerRes.issues);
    const reconcileRes = reconcileForeshadows(ledgerRes.entries, totalEpisodes ? { totalEpisodes } : {});
    pushWithSource('foreshadows', reconcileRes.issues);
  }

  const blocked = issues.some((i) => i.severity === 'error');
  return {
    ok: !blocked,
    blocked,
    issues,
  };
}
