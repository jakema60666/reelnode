/**
 * ReelNode - src/core/sourceTrace.js
 * Pure, zero-dependency, deterministic source-text traceability module (P0-2).
 *
 * Provides:
 *   - Character-offset source span creation, normalization, attachment, validation
 *   - Scene breakdown version snapshots (deep-frozen, deterministic FNV-1a checksum) & diff
 *   - Shot -> original source text resolution across multiple source container shapes
 *   - Minimal text edit computation, affected-shot impact analysis, span remapping
 *   - Dialogue extraction, normalization, and shot-vs-source correspondence validation
 *
 * Offset convention:
 *   `shot.source_span = { chapter, start, end, version }`
 *   `start` / `end` are JS string indices (UTF-16 code units), `end` exclusive.
 *   Also reads legacy/camelCase `shot.sourceSpan` when inspecting shots.
 *
 * Issue schema:
 *   { shotId?, sceneId?, field, category, severity: 'error'|'warning', message, suggestion }
 */

const NON_SPEAKER_KEYS = new Set([
  '角色', '人物', '场景', '场次', '镜头', '镜号', '分镜', '时间', '地点',
  '内景', '外景', '内', '外', '道具', '备注', '说明', '注', '提示', '标题',
  '剧名', '作者', '编剧', '音乐', '音效', '字幕', '特效', '转场', '淡入', '淡出',
  '动作', '画面', '描述', 'scene', 'shot', 'character', 'action', 'note', 'sfx', 'bgm',
]);

const SPEECH_VERB_RE = /(?:低声|轻声|冷声|沉声|大声|小声|急忙|连忙|缓缓|淡淡|冷冷|笑着|叹着|怒声|柔声|咬牙|压低声音)?(?:说道|问道|喊道|答道|叫道|笑道|叹道|吼道|骂道|喃喃道|低语道|回应道|追问道|反问道|接话道|开口道|说|道|问|喊|答|叫|笑|叹|吼|骂|喃喃|低语|回应|追问|反问|接话|开口)$/;

const QUOTE_PAIRS = Object.freeze([
  ['“', '”'],
  ['「', '」'],
  ['『', '』'],
  ['"', '"'],
]);

function round4(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 10000) / 10000;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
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
 * Recursively freezes objects and arrays without mutating references outside the owned clone.
 * @template T
 * @param {T} value
 * @returns {Readonly<T>}
 */
function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

function readRawSpan(shot) {
  if (!shot || typeof shot !== 'object') return undefined;
  return shot.source_span !== undefined ? shot.source_span : shot.sourceSpan;
}

function getShotId(shot, fallbackIndex) {
  if (shot && typeof shot === 'object') {
    if (shot.shotId !== undefined && shot.shotId !== null && String(shot.shotId).trim() !== '') {
      return String(shot.shotId).trim();
    }
    if (shot.id !== undefined && shot.id !== null && String(shot.id).trim() !== '') {
      return String(shot.id).trim();
    }
  }
  return `shot_${fallbackIndex + 1}`;
}

function chapterKey(chapter) {
  return String(chapter);
}

/**
 * Normalizes any supported source container into a Map keyed by `String(chapter)`.
 * Supported shapes:
 *   - string (treated as chapter 1)
 *   - Array<{ chapter|chapterNumber|id, text|content, version? }>
 *   - Map<chapterId, string | { text|content, version?, chapter? }>
 *   - plain object { chapterId: string | { text|content, version? } }
 *   - { chapters: <any of the above>, version? }
 *
 * @param {unknown} source
 * @param {string|number|null} [inheritedVersion=null]
 * @returns {Map<string, { chapter: string|number, text: string, version: string|number|null }>}
 */
function normalizeSourceMap(source, inheritedVersion = null) {
  const map = new Map();
  if (source === null || source === undefined) return map;

  if (typeof source === 'string') {
    map.set('1', { chapter: 1, text: source, version: inheritedVersion });
    return map;
  }

  if (source instanceof Map) {
    for (const [key, val] of source.entries()) {
      if (typeof val === 'string') {
        map.set(chapterKey(key), { chapter: key, text: val, version: inheritedVersion });
      } else if (val && typeof val === 'object') {
        const text = typeof val.text === 'string'
          ? val.text
          : (typeof val.content === 'string' ? val.content : null);
        if (text !== null) {
          const ch = val.chapter !== undefined ? val.chapter : key;
          const ver = val.version !== undefined ? val.version : inheritedVersion;
          map.set(chapterKey(key), { chapter: ch, text, version: ver ?? null });
        }
      }
    }
    return map;
  }

  if (Array.isArray(source)) {
    for (let i = 0; i < source.length; i++) {
      const item = source[i];
      if (!item || typeof item !== 'object') continue;
      const ch = item.chapter !== undefined
        ? item.chapter
        : (item.chapterNumber !== undefined ? item.chapterNumber : item.id);
      if (ch === undefined || ch === null || String(ch).trim() === '') continue;
      const text = typeof item.text === 'string'
        ? item.text
        : (typeof item.content === 'string' ? item.content : null);
      if (text === null) continue;
      const ver = item.version !== undefined ? item.version : inheritedVersion;
      map.set(chapterKey(ch), { chapter: ch, text, version: ver ?? null });
    }
    return map;
  }

  if (isPlainObject(source)) {
    if (Object.prototype.hasOwnProperty.call(source, 'chapters') && source.chapters !== undefined) {
      const nextVersion = source.version !== undefined ? source.version : inheritedVersion;
      return normalizeSourceMap(source.chapters, nextVersion);
    }
    for (const [key, val] of Object.entries(source)) {
      if (typeof val === 'string') {
        map.set(chapterKey(key), { chapter: key, text: val, version: inheritedVersion });
      } else if (val && typeof val === 'object') {
        const text = typeof val.text === 'string'
          ? val.text
          : (typeof val.content === 'string' ? val.content : null);
        if (text !== null) {
          const ch = val.chapter !== undefined ? val.chapter : key;
          const ver = val.version !== undefined ? val.version : inheritedVersion;
          map.set(chapterKey(key), { chapter: ch, text, version: ver ?? null });
        }
      }
    }
  }

  return map;
}

/**
 * Creates a validated, normalized source span. Throws TypeError or RangeError on invalid input.
 * @param {{ chapter: number|string, start: number, end: number, version?: string|number|null }} input
 * @returns {{ chapter: number|string, start: number, end: number, version: string|number|null }}
 */
export function createSourceSpan(input) {
  if (!input || typeof input !== 'object') {
    throw new TypeError('source_span must be an object with { chapter, start, end }');
  }
  const { chapter, start, end, version = null } = input;

  let normalizedChapter;
  if (typeof chapter === 'number' && Number.isFinite(chapter)) {
    normalizedChapter = chapter;
  } else if (typeof chapter === 'string' && chapter.trim() !== '') {
    normalizedChapter = chapter.trim();
  } else {
    throw new TypeError('source_span.chapter must be a finite number or non-empty string');
  }

  if (typeof start !== 'number' || !Number.isInteger(start)) {
    throw new TypeError('source_span.start must be an integer');
  }
  if (typeof end !== 'number' || !Number.isInteger(end)) {
    throw new TypeError('source_span.end must be an integer');
  }
  if (start < 0) {
    throw new RangeError('source_span.start must be >= 0');
  }
  if (end <= start) {
    throw new RangeError('source_span.end must be > start');
  }

  let normalizedVersion = null;
  if (version === undefined || version === null) {
    normalizedVersion = null;
  } else if (typeof version === 'string' || (typeof version === 'number' && Number.isFinite(version))) {
    normalizedVersion = version;
  } else {
    throw new TypeError('source_span.version must be a string, finite number, or null');
  }

  return {
    chapter: normalizedChapter,
    start,
    end,
    version: normalizedVersion,
  };
}

/**
 * Normalizes a source span; returns a fresh copy when valid, or `null` when invalid (never throws).
 * @param {unknown} span
 * @returns {{ chapter: number|string, start: number, end: number, version: string|number|null } | null}
 */
export function normalizeSourceSpan(span) {
  try {
    return createSourceSpan(span);
  } catch {
    return null;
  }
}

/**
 * Returns a new shot object with a normalized `source_span` attached (never mutates `shot`).
 * @template T
 * @param {T} shot
 * @param {{ chapter: number|string, start: number, end: number, version?: string|number|null }} span
 * @returns {T & { source_span: { chapter: number|string, start: number, end: number, version: string|number|null } }}
 */
export function attachSourceSpan(shot, span) {
  if (!shot || typeof shot !== 'object') {
    throw new TypeError('shot must be an object');
  }
  const normalized = createSourceSpan(span);
  return {
    ...shot,
    source_span: normalized,
  };
}

/**
 * Validates `source_span` presence, bounds, version consistency, and intra-chapter overlaps.
 * @param {Array<object>} shots
 * @param {unknown} [source]
 * @param {{ expectedVersion?: string|number|null, allowOverlap?: boolean }} [opts]
 * @returns {{ ok: boolean, blocked: boolean, issues: Array<object>, checked: number, missing: number }}
 */
export function validateSourceSpans(shots, source = undefined, opts = {}) {
  const list = Array.isArray(shots) ? shots : [];
  const options = opts && typeof opts === 'object' ? opts : {};
  const allowOverlap = Boolean(options.allowOverlap);
  const hasSource = source !== undefined && source !== null;
  const sourceMap = hasSource ? normalizeSourceMap(source) : null;

  const issues = [];
  const spansByChapter = new Map();
  let checked = 0;
  let missing = 0;

  for (let i = 0; i < list.length; i++) {
    const shot = list[i];
    const shotId = getShotId(shot, i);
    checked += 1;

    const rawSpan = readRawSpan(shot);
    if (rawSpan === undefined || rawSpan === null) {
      missing += 1;
      issues.push({
        shotId,
        field: 'source_span',
        category: 'missing_source_span',
        severity: 'error',
        message: `Shot "${shotId}" is missing source_span.`,
        suggestion: 'Attach a valid { chapter, start, end, version } span pointing to the source chapter text.',
      });
      continue;
    }

    const span = normalizeSourceSpan(rawSpan);
    if (!span) {
      issues.push({
        shotId,
        field: 'source_span',
        category: 'invalid_source_span',
        severity: 'error',
        message: `Shot "${shotId}" has an invalid source_span.`,
        suggestion: 'Ensure chapter is set, start/end are integers, start >= 0, and end > start.',
      });
      continue;
    }

    if (sourceMap) {
      const chEntry = sourceMap.get(chapterKey(span.chapter));
      if (!chEntry) {
        issues.push({
          shotId,
          field: 'source_span',
          category: 'chapter_not_found',
          severity: 'error',
          message: `Source chapter "${span.chapter}" for shot "${shotId}" was not found.`,
          suggestion: 'Verify the chapter identifier exists in the provided source.',
        });
      } else {
        if (span.end > chEntry.text.length) {
          issues.push({
            shotId,
            field: 'source_span',
            category: 'span_out_of_bounds',
            severity: 'error',
            message: `Shot "${shotId}" span [${span.start}, ${span.end}) exceeds chapter "${span.chapter}" length (${chEntry.text.length}).`,
            suggestion: 'Re-slice or clamp end offset to stay within the chapter length.',
          });
        }

        const expectedVersion = options.expectedVersion !== undefined
          ? options.expectedVersion
          : chEntry.version;
        if (expectedVersion !== null && expectedVersion !== undefined) {
          if (span.version === null || String(span.version) !== String(expectedVersion)) {
            issues.push({
              shotId,
              field: 'source_span.version',
              category: 'version_mismatch',
              severity: 'error',
              message: `Shot "${shotId}" span version (${span.version}) does not match expected version (${expectedVersion}).`,
              suggestion: 'Review source changes and re-anchor or update the shot source_span version.',
            });
          }
        }
      }
    } else if (options.expectedVersion !== null && options.expectedVersion !== undefined) {
      if (span.version === null || String(span.version) !== String(options.expectedVersion)) {
        issues.push({
          shotId,
          field: 'source_span.version',
          category: 'version_mismatch',
          severity: 'error',
          message: `Shot "${shotId}" span version (${span.version}) does not match expected version (${options.expectedVersion}).`,
          suggestion: 'Review source changes and re-anchor or update the shot source_span version.',
        });
      }
    }

    const key = chapterKey(span.chapter);
    if (!spansByChapter.has(key)) spansByChapter.set(key, []);
    spansByChapter.get(key).push({ shotId, span, index: i });
  }

  if (!allowOverlap) {
    for (const [key, items] of spansByChapter.entries()) {
      items.sort((a, b) => a.span.start - b.span.start || a.span.end - b.span.end || a.index - b.index);
      const active = [];
      for (const current of items) {
        for (let j = active.length - 1; j >= 0; j--) {
          if (active[j].span.end <= current.span.start) {
            active.splice(j, 1);
          }
        }
        for (const prev of active) {
          if (prev.span.end > current.span.start) {
            issues.push({
              shotId: current.shotId,
              field: 'source_span',
              category: 'span_overlap',
              severity: 'warning',
              message: `Shot "${current.shotId}" [${current.span.start}, ${current.span.end}) overlaps with shot "${prev.shotId}" [${prev.span.start}, ${prev.span.end}) in chapter "${key}".`,
              suggestion: 'Confirm whether intentional cross-cut reuse is desired, or adjust span boundaries.',
            });
          }
        }
        active.push(current);
      }
    }
  }

  const blocked = issues.some((issue) => issue.severity === 'error');
  return {
    ok: !blocked,
    blocked,
    issues,
    checked,
    missing,
  };
}

function getSceneKey(scene, fallbackIndex) {
  if (scene && typeof scene === 'object') {
    if (scene.sceneId !== undefined && scene.sceneId !== null && String(scene.sceneId).trim() !== '') {
      return String(scene.sceneId).trim();
    }
    if (scene.id !== undefined && scene.id !== null && String(scene.id).trim() !== '') {
      return String(scene.id).trim();
    }
    if (scene.sceneNumber !== undefined && scene.sceneNumber !== null && String(scene.sceneNumber).trim() !== '') {
      return `scene_${scene.sceneNumber}`;
    }
  }
  return `scene_${fallbackIndex + 1}`;
}

/**
 * Builds an immutable, checksummed snapshot of a scene breakdown.
 * Accepts either `snapshotSceneBreakdown({ version, chapter?, scenes, createdAt? })`
 * or `snapshotSceneBreakdown(scenesArray, { version, chapter?, createdAt? })`.
 *
 * @param {object|Array<object>} input
 * @param {object} [maybeOpts]
 * @returns {Readonly<{ version: string|number|null, chapter: string|number|null, createdAt: string|number|null, sceneCount: number, shotCount: number, scenes: ReadonlyArray<object>, checksum: string }>}
 */
export function snapshotSceneBreakdown(input, maybeOpts = {}) {
  let rawScenes;
  let version = null;
  let chapter = null;
  let createdAt = null;

  if (Array.isArray(input)) {
    rawScenes = input;
    const opts = maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {};
    version = opts.version !== undefined ? opts.version : null;
    chapter = opts.chapter !== undefined ? opts.chapter : null;
    createdAt = opts.createdAt !== undefined ? opts.createdAt : null;
  } else if (input && typeof input === 'object') {
    rawScenes = Array.isArray(input.scenes) ? input.scenes : [];
    version = input.version !== undefined ? input.version : null;
    chapter = input.chapter !== undefined ? input.chapter : null;
    createdAt = input.createdAt !== undefined ? input.createdAt : null;
  } else {
    throw new TypeError('snapshotSceneBreakdown expects a config object or a scenes array');
  }

  let shotCount = 0;
  const scenes = rawScenes.map((scene, sIdx) => {
    const sc = scene && typeof scene === 'object' ? scene : {};
    const sceneId = getSceneKey(sc, sIdx);
    const sceneNumber = sc.sceneNumber !== undefined && sc.sceneNumber !== null ? sc.sceneNumber : sIdx + 1;
    const sceneSpan = normalizeSourceSpan(readRawSpan(sc));
    const rawShots = Array.isArray(sc.shots) ? sc.shots : [];
    const shots = rawShots.map((shot, shIdx) => ({
      shotId: getShotId(shot, shIdx),
      source_span: normalizeSourceSpan(readRawSpan(shot)),
    }));
    shotCount += shots.length;

    const entry = {
      sceneId,
      sceneNumber,
      source_span: sceneSpan,
      shots,
    };
    if (typeof sc.title === 'string') {
      entry.title = sc.title;
    }
    return entry;
  });

  const payloadForHash = JSON.stringify({
    version,
    chapter,
    sceneCount: scenes.length,
    shotCount,
    scenes,
  });

  const snapshot = {
    version,
    chapter,
    createdAt,
    sceneCount: scenes.length,
    shotCount,
    scenes,
    checksum: fnv1aHex(payloadForHash),
  };

  return deepFreeze(snapshot);
}

function spanSignature(span) {
  const norm = normalizeSourceSpan(span);
  if (!norm) return 'null';
  return JSON.stringify([norm.chapter, norm.start, norm.end, norm.version]);
}

function shotsSignature(shots) {
  if (!Array.isArray(shots)) return '[]';
  return JSON.stringify(shots.map((sh, i) => [getShotId(sh, i), spanSignature(readRawSpan(sh))]));
}

/**
 * Diffs two scene breakdown snapshots aligned by `sceneId` (falling back to `sceneNumber`).
 * @param {object} before
 * @param {object} after
 * @returns {{ added: string[], removed: string[], changed: Array<{ sceneId: string, fields: string[] }>, unchanged: string[] }}
 */
export function diffSceneSnapshots(before, after) {
  const beforeScenes = before && Array.isArray(before.scenes) ? before.scenes : [];
  const afterScenes = after && Array.isArray(after.scenes) ? after.scenes : [];

  const beforeMap = new Map();
  beforeScenes.forEach((sc, i) => {
    beforeMap.set(getSceneKey(sc, i), sc);
  });

  const afterMap = new Map();
  afterScenes.forEach((sc, i) => {
    afterMap.set(getSceneKey(sc, i), sc);
  });

  const added = [];
  const removed = [];
  const changed = [];
  const unchanged = [];

  for (const [id, bScene] of beforeMap.entries()) {
    if (!afterMap.has(id)) {
      removed.push(id);
      continue;
    }
    const aScene = afterMap.get(id);
    const fields = [];
    if (bScene.sceneNumber !== aScene.sceneNumber) fields.push('sceneNumber');
    if ((bScene.title ?? undefined) !== (aScene.title ?? undefined)) fields.push('title');
    if (spanSignature(readRawSpan(bScene)) !== spanSignature(readRawSpan(aScene))) fields.push('source_span');
    if (shotsSignature(bScene.shots) !== shotsSignature(aScene.shots)) fields.push('shots');

    if (fields.length > 0) {
      changed.push({ sceneId: id, fields });
    } else {
      unchanged.push(id);
    }
  }

  for (const id of afterMap.keys()) {
    if (!beforeMap.has(id)) {
      added.push(id);
    }
  }

  return { added, removed, changed, unchanged };
}

/**
 * Resolves the exact original source slice referenced by a shot's `source_span` (never throws).
 * @param {object} shot
 * @param {unknown} source
 * @returns {{ ok: boolean, shotId: string, chapter: string|number|null, start: number|null, end: number|null, version: string|number|null, text: string, error?: string }}
 */
export function getShotSourceText(shot, source) {
  const shotId = getShotId(shot, 0);
  if (!shot || typeof shot !== 'object') {
    return {
      ok: false,
      shotId,
      chapter: null,
      start: null,
      end: null,
      version: null,
      text: '',
      error: 'Shot must be an object.',
    };
  }

  const rawSpan = readRawSpan(shot);
  if (rawSpan === undefined || rawSpan === null) {
    return {
      ok: false,
      shotId,
      chapter: null,
      start: null,
      end: null,
      version: null,
      text: '',
      error: 'Missing source_span.',
    };
  }

  const span = normalizeSourceSpan(rawSpan);
  if (!span) {
    return {
      ok: false,
      shotId,
      chapter: null,
      start: null,
      end: null,
      version: null,
      text: '',
      error: 'Invalid source_span.',
    };
  }

  const sourceMap = normalizeSourceMap(source);
  const entry = sourceMap.get(chapterKey(span.chapter));
  if (!entry) {
    return {
      ok: false,
      shotId,
      chapter: span.chapter,
      start: span.start,
      end: span.end,
      version: span.version,
      text: '',
      error: `Chapter "${span.chapter}" not found in source.`,
    };
  }

  if (span.end > entry.text.length) {
    return {
      ok: false,
      shotId,
      chapter: span.chapter,
      start: span.start,
      end: span.end,
      version: span.version,
      text: '',
      error: `Span [${span.start}, ${span.end}) exceeds chapter length (${entry.text.length}).`,
    };
  }

  return {
    ok: true,
    shotId,
    chapter: span.chapter,
    start: span.start,
    end: span.end,
    version: span.version,
    text: entry.text.slice(span.start, span.end),
  };
}

/** Alias of `getShotSourceText`. */
export const resolveShotSource = getShotSourceText;

/**
 * Computes the minimal single-span text edit between `oldText` and `newText`
 * using common prefix and suffix trimming.
 * When texts are identical: `{ start: oldText.length, endOld: oldText.length, endNew: oldText.length, removed: '', inserted: '', delta: 0 }`.
 *
 * @param {string} oldText
 * @param {string} newText
 * @returns {{ start: number, endOld: number, endNew: number, removed: string, inserted: string, delta: number }}
 */
export function computeTextEdit(oldText, newText) {
  if (typeof oldText !== 'string' || typeof newText !== 'string') {
    throw new TypeError('computeTextEdit expects two strings');
  }
  if (oldText === newText) {
    const len = oldText.length;
    return {
      start: len,
      endOld: len,
      endNew: len,
      removed: '',
      inserted: '',
      delta: 0,
    };
  }

  const oldLen = oldText.length;
  const newLen = newText.length;
  const minLen = Math.min(oldLen, newLen);

  let prefix = 0;
  while (prefix < minLen && oldText.charCodeAt(prefix) === newText.charCodeAt(prefix)) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix
    && oldText.charCodeAt(oldLen - 1 - suffix) === newText.charCodeAt(newLen - 1 - suffix)
  ) {
    suffix += 1;
  }

  const endOld = oldLen - suffix;
  const endNew = newLen - suffix;

  return {
    start: prefix,
    endOld,
    endNew,
    removed: oldText.slice(prefix, endOld),
    inserted: newText.slice(prefix, endNew),
    delta: newLen - oldLen,
  };
}

/**
 * Internal helper that preserves shot array index so remapping stays exact even if shotIds repeat.
 * @param {Array<object>} shots
 * @param {{ chapter: string|number, start: number, end?: number, delta?: number, newVersion?: string|number|null }} edit
 * @returns {Array<{ index: number, item: object }>}
 */
function computeAffectedEntries(shots, edit) {
  if (!Array.isArray(shots)) return [];
  if (!edit || typeof edit !== 'object') {
    throw new TypeError('edit must be an object with { chapter, start, end }');
  }
  const { chapter } = edit;
  if (chapter === undefined || chapter === null || String(chapter).trim() === '') {
    throw new TypeError('edit.chapter is required');
  }
  const start = edit.start;
  const end = edit.end !== undefined ? edit.end : start;
  const delta = edit.delta !== undefined ? edit.delta : 0;

  if (typeof start !== 'number' || !Number.isInteger(start) || start < 0) {
    throw new RangeError('edit.start must be a non-negative integer');
  }
  if (typeof end !== 'number' || !Number.isInteger(end) || end < start) {
    throw new RangeError('edit.end must be an integer >= edit.start');
  }
  if (typeof delta !== 'number' || !Number.isInteger(delta)) {
    throw new TypeError('edit.delta must be an integer');
  }

  const targetKey = chapterKey(chapter);
  const isPureInsert = start === end;
  const results = [];

  for (let i = 0; i < shots.length; i++) {
    const shot = shots[i];
    const span = normalizeSourceSpan(readRawSpan(shot));
    if (!span || chapterKey(span.chapter) !== targetKey) continue;

    const shotId = getShotId(shot, i);
    const nextVersion = edit.newVersion !== undefined ? edit.newVersion : span.version;

    if (isPureInsert) {
      if (start > span.start && start < span.end) {
        results.push({
          index: i,
          item: {
            shotId,
            chapter: span.chapter,
            reason: 'overlap',
            source_span: { ...span },
            suggestedSpan: null,
            stale: true,
          },
        });
      } else if (start <= span.start && delta !== 0) {
        results.push({
          index: i,
          item: {
            shotId,
            chapter: span.chapter,
            reason: 'shifted',
            source_span: { ...span },
            suggestedSpan: {
              chapter: span.chapter,
              start: span.start + delta,
              end: span.end + delta,
              version: nextVersion,
            },
            stale: false,
          },
        });
      }
    } else {
      if (start < span.end && end > span.start) {
        results.push({
          index: i,
          item: {
            shotId,
            chapter: span.chapter,
            reason: 'overlap',
            source_span: { ...span },
            suggestedSpan: null,
            stale: true,
          },
        });
      } else if (end <= span.start && delta !== 0) {
        results.push({
          index: i,
          item: {
            shotId,
            chapter: span.chapter,
            reason: 'shifted',
            source_span: { ...span },
            suggestedSpan: {
              chapter: span.chapter,
              start: span.start + delta,
              end: span.end + delta,
              version: nextVersion,
            },
            stale: false,
          },
        });
      }
    }
  }

  return results;
}

/**
 * Lists shots affected by a single chapter edit.
 * Shots whose span only changes version without positional impact are NOT listed,
 * preventing noisy full-table diffs; `shifted` items carry `edit.newVersion` in `suggestedSpan`.
 *
 * @param {Array<object>} shots
 * @param {{ chapter: string|number, start: number, end?: number, delta?: number, newVersion?: string|number|null }} edit
 * @returns {Array<{ shotId: string, chapter: string|number, reason: 'overlap'|'shifted'|'version_mismatch', source_span: object, suggestedSpan: object|null, stale: boolean }>}
 */
export function findAffectedShots(shots, edit) {
  return computeAffectedEntries(shots, edit).map((entry) => entry.item);
}

/**
 * Convenience wrapper that computes the minimal text edit between `oldText` and `newText`
 * and returns affected shots for `chapter`.
 *
 * @param {Array<object>} shots
 * @param {string|number} chapter
 * @param {string} oldText
 * @param {string} newText
 * @param {{ newVersion?: string|number|null }} [opts]
 * @returns {Array<{ shotId: string, chapter: string|number, reason: 'overlap'|'shifted'|'version_mismatch', source_span: object, suggestedSpan: object|null, stale: boolean }>}
 */
export function findAffectedShotsByTextChange(shots, chapter, oldText, newText, opts = {}) {
  const diff = computeTextEdit(oldText, newText);
  if (oldText === newText) return [];
  const options = opts && typeof opts === 'object' ? opts : {};
  return findAffectedShots(shots, {
    chapter,
    start: diff.start,
    end: diff.endOld,
    delta: diff.delta,
    newVersion: options.newVersion,
  });
}

/**
 * Returns a new shots array with shifted spans remapped and overlapping shots marked `stale: true`.
 * Never mutates the input array or shot objects.
 *
 * @param {Array<object>} shots
 * @param {{ chapter: string|number, start: number, end?: number, delta?: number, newVersion?: string|number|null }} edit
 * @returns {Array<object>}
 */
export function remapSourceSpansAfterEdit(shots, edit) {
  if (!Array.isArray(shots)) return [];
  const affectedByIndex = new Map();
  for (const entry of computeAffectedEntries(shots, edit)) {
    affectedByIndex.set(entry.index, entry.item);
  }

  return shots.map((shot, i) => {
    const affected = affectedByIndex.get(i);
    if (!affected) {
      return shot && typeof shot === 'object' ? { ...shot } : shot;
    }
    if (affected.reason === 'shifted' && affected.suggestedSpan) {
      return {
        ...shot,
        source_span: { ...affected.suggestedSpan },
      };
    }
    return {
      ...shot,
      source_span: { ...affected.source_span },
      stale: true,
    };
  });
}

/**
 * Extracts a speaker name immediately preceding a quote on the same line, or `''` if absent.
 * Recognizes `名字：` and `名字说/道/问/喊：` patterns.
 * @param {string} prefixBeforeQuote
 * @returns {string}
 */
function inferSpeakerFromPrefix(prefixBeforeQuote) {
  const trimmed = prefixBeforeQuote.replace(/[ \t]+$/g, '');
  if (!trimmed) return '';
  if (!/[：:]$/.test(trimmed)) return '';

  const withoutColon = trimmed.slice(0, -1).trim();
  const clauseMatch = /(?:^|[。！？；，,!?…\n」』”"])\s*([^。！？；，,!?…\n」』”"]{1,24})$/.exec(withoutColon);
  const tail = (clauseMatch ? clauseMatch[1] : withoutColon).trim();
  if (!tail) return '';

  const withoutParen = tail.replace(/\s*[（(][^）)]*[）)]\s*$/g, '').trim();
  const candidate = withoutParen.replace(SPEECH_VERB_RE, '').trim();
  if (!candidate || candidate.length > 16) return '';
  if (NON_SPEAKER_KEYS.has(candidate) || NON_SPEAKER_KEYS.has(candidate.toLowerCase())) return '';
  if (!/^[\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9·•\s]{0,15}$/.test(candidate)) return '';
  return candidate;
}

/**
 * Extracts quoted dialogues from text (`“...”`, `「...」`, `『...』`, `"..."`).
 * `start` and `end` are JS string indices of the inner dialogue content (`text.slice(start, end) === item.text`).
 *
 * @param {string} text
 * @returns {Array<{ speaker: string, text: string, start: number, end: number }>}
 */
export function extractDialogues(text) {
  if (typeof text !== 'string' || text.length === 0) return [];
  const results = [];
  let i = 0;

  while (i < text.length) {
    const ch = text[i];
    let closeCh = null;
    for (const [open, close] of QUOTE_PAIRS) {
      if (ch === open) {
        closeCh = close;
        break;
      }
    }
    if (!closeCh) {
      i += 1;
      continue;
    }

    const lineBreak = text.indexOf('\n', i + 1);
    const paraBreak = text.indexOf('\n\n', i + 1);
    const closeIdx = text.indexOf(closeCh, i + 1);
    const limit = ch === '"' ? lineBreak : paraBreak;

    if (closeIdx === -1 || (limit !== -1 && closeIdx > limit)) {
      i += 1;
      continue;
    }

    const innerStart = i + 1;
    const innerEnd = closeIdx;
    const innerText = text.slice(innerStart, innerEnd);
    const prevNewline = text.lastIndexOf('\n', i - 1);
    const prefix = text.slice(prevNewline + 1, i);
    const speaker = inferSpeakerFromPrefix(prefix);

    results.push({
      speaker,
      text: innerText,
      start: innerStart,
      end: innerEnd,
    });

    i = closeIdx + 1;
  }

  return results;
}

/**
 * Normalizes a dialogue string for verbatim correspondence matching:
 * strips optional leading speaker prefix, quotes, whitespace, and punctuation.
 *
 * @param {string} s
 * @returns {string}
 */
export function normalizeDialogueText(s) {
  if (s === null || s === undefined) return '';
  let text = String(s).trim();
  if (!text) return '';

  // Strip leading speaker prefix such as `林默：` or `林默说：“...”`
  const prefixMatch = /^([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9·•]{0,16})(?:\s*[（(][^）)]*[）)])?\s*[：:]\s*([\s\S]+)$/.exec(text);
  if (prefixMatch) {
    const maybeSpeaker = prefixMatch[1].replace(SPEECH_VERB_RE, '').trim();
    if (maybeSpeaker && !NON_SPEAKER_KEYS.has(maybeSpeaker) && !NON_SPEAKER_KEYS.has(maybeSpeaker.toLowerCase())) {
      text = prefixMatch[2];
    }
  }

  return text
    .replace(/[\s\u3000]+/g, '')
    .replace(/[“”「」『』"'‘’]/g, '')
    .replace(/[。！？；：、，,.!?;:—–\-…·()（）[\]【】]/g, '')
    .toLowerCase();
}

function parseDialogueItem(raw) {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const prefixMatch = /^([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9·•]{0,16})(?:\s*[（(][^）)]*[）)])?\s*[：:]\s*([\s\S]+)$/.exec(trimmed);
    let speaker = '';
    let text = trimmed;
    if (prefixMatch) {
      const candidate = prefixMatch[1].replace(SPEECH_VERB_RE, '').trim();
      if (candidate && !NON_SPEAKER_KEYS.has(candidate) && !NON_SPEAKER_KEYS.has(candidate.toLowerCase())) {
        speaker = candidate;
        text = prefixMatch[2].trim();
      }
    }
    text = text.replace(/^[“「『"']+|[”」』"']+$/g, '').trim();
    return { speaker, text };
  }
  if (raw && typeof raw === 'object') {
    const text = String(raw.text ?? raw.dialogue ?? raw.line ?? '').trim();
    if (!text) return null;
    const speaker = typeof raw.speaker === 'string' ? raw.speaker.trim() : '';
    return { speaker, text };
  }
  return null;
}

function collectShotDialogues(shot) {
  if (!shot || typeof shot !== 'object') return [];
  const items = [];
  if (Array.isArray(shot.dialogues)) {
    for (const d of shot.dialogues) {
      const parsed = parseDialogueItem(d);
      if (parsed) items.push(parsed);
    }
  }
  if (Array.isArray(shot.lines)) {
    for (const ln of shot.lines) {
      const parsed = parseDialogueItem(ln);
      if (parsed) items.push(parsed);
    }
  }
  if (typeof shot.dialogue === 'string' && shot.dialogue.trim() !== '') {
    const extracted = extractDialogues(shot.dialogue);
    if (extracted.length > 0 && !shot.dialogue.includes('：') && !shot.dialogue.includes(':')) {
      for (const e of extracted) {
        if (e.text.trim()) items.push({ speaker: e.speaker, text: e.text.trim() });
      }
    } else {
      const parsed = parseDialogueItem(shot.dialogue);
      if (parsed) items.push(parsed);
    }
  } else if (Array.isArray(shot.dialogue)) {
    for (const d of shot.dialogue) {
      const parsed = parseDialogueItem(d);
      if (parsed) items.push(parsed);
    }
  } else if (shot.dialogue && typeof shot.dialogue === 'object') {
    const parsed = parseDialogueItem(shot.dialogue);
    if (parsed) items.push(parsed);
  }
  return items;
}

/**
 * Validates verbatim dialogue correspondence between each shot's lines and its `source_span` text.
 * `coverage = matched / (matched + orphan)` (defaults to `1` when there are no shot dialogue lines).
 *
 * @param {Array<object>} shots
 * @param {unknown} source
 * @param {{ strictMissing?: boolean }} [opts]
 * @returns {{ ok: boolean, blocked: boolean, issues: Array<object>, matched: Array<{ shotId: string, speaker: string, text: string }>, missing: Array<{ shotId: string, speaker: string, text: string }>, orphan: Array<{ shotId: string, speaker: string, text: string }>, coverage: number }}
 */
export function validateDialogueCorrespondence(shots, source, opts = {}) {
  const list = Array.isArray(shots) ? shots : [];
  const options = opts && typeof opts === 'object' ? opts : {};
  const strictMissing = Boolean(options.strictMissing);

  const issues = [];
  const matched = [];
  const missing = [];
  const orphan = [];

  for (let i = 0; i < list.length; i++) {
    const shot = list[i];
    const shotId = getShotId(shot, i);
    const rawSpan = readRawSpan(shot);

    if (rawSpan === undefined || rawSpan === null) {
      issues.push({
        shotId,
        field: 'source_span',
        category: 'missing_source_span',
        severity: 'warning',
        message: `Shot "${shotId}" has no source_span; dialogue correspondence check skipped.`,
        suggestion: 'Attach a valid source_span to enable verbatim dialogue verification.',
      });
      continue;
    }

    const resolved = getShotSourceText(shot, source);
    if (!resolved.ok) {
      issues.push({
        shotId,
        field: 'source_span',
        category: 'source_span_error',
        severity: 'error',
        message: `Shot "${shotId}" source lookup failed: ${resolved.error}`,
        suggestion: 'Fix source_span chapter or bounds before verifying dialogues.',
      });
      continue;
    }

    const sourceDialogues = extractDialogues(resolved.text).map((d) => ({
      ...d,
      norm: normalizeDialogueText(d.text),
      covered: false,
    }));
    const sourceNorm = normalizeDialogueText(resolved.text);
    const shotDialogues = collectShotDialogues(shot);

    let maxMatchedPos = -1;
    let searchCursor = 0;

    for (const d of shotDialogues) {
      const normD = normalizeDialogueText(d.text);
      if (!normD) continue;

      let pos = sourceNorm.indexOf(normD, searchCursor);
      if (pos === -1) {
        pos = sourceNorm.indexOf(normD, 0);
      }

      if (pos === -1) {
        orphan.push({ shotId, speaker: d.speaker, text: d.text });
        issues.push({
          shotId,
          field: 'dialogue',
          category: 'dialogue_mismatch',
          severity: 'error',
          message: `Dialogue "${d.text}" in shot "${shotId}" does not match the source_span verbatim.`,
          suggestion: 'Restore the exact original dialogue wording or expand source_span to include it.',
        });
        continue;
      }

      matched.push({ shotId, speaker: d.speaker, text: d.text });

      // Mark corresponding extracted source dialogue(s) as covered
      for (const sd of sourceDialogues) {
        if (!sd.covered && sd.norm && (sd.norm === normD || sd.norm.includes(normD) || normD.includes(sd.norm))) {
          sd.covered = true;
          break;
        }
      }

      if (maxMatchedPos !== -1 && pos < maxMatchedPos) {
        issues.push({
          shotId,
          field: 'dialogue',
          category: 'dialogue_order_mismatch',
          severity: 'warning',
          message: `Dialogue "${d.text}" in shot "${shotId}" appears out of order compared to the source text.`,
          suggestion: 'Reorder shot dialogues to match the source sequence.',
        });
      } else {
        maxMatchedPos = pos;
        searchCursor = pos + normD.length;
      }
    }

    for (const sd of sourceDialogues) {
      if (!sd.covered && sd.norm) {
        missing.push({ shotId, speaker: sd.speaker, text: sd.text });
        issues.push({
          shotId,
          field: 'dialogue',
          category: 'dialogue_missing',
          severity: strictMissing ? 'error' : 'warning',
          message: `Source dialogue "${sd.text}" inside shot "${shotId}" source_span is not covered by the shot.`,
          suggestion: 'Include the line in the shot dialogue list or tighten the shot source_span.',
        });
      }
    }
  }

  const totalShotLines = matched.length + orphan.length;
  const coverage = totalShotLines === 0 ? 1 : round4(matched.length / totalShotLines);
  const blocked = issues.some((issue) => issue.severity === 'error');

  return {
    ok: !blocked,
    blocked,
    issues,
    matched,
    missing,
    orphan,
    coverage,
  };
}
