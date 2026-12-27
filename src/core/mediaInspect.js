/**
 * ReelNode - mediaInspect.js
 * 拉片拆镜 / 剪辑单 / 字幕逐字校验 / 版本保留（纯函数、ESM、零依赖、不可变深冻结）。
 *
 * 职责：
 * 1. 拉片拆镜：按切点时间戳把整片分镜，镜头数 = 有效切点数 + 1；
 *    60 秒片拆镜验收允许镜头数与预期 ±1（assessShotSplit 的 tolerance 默认 1）。
 * 2. 剪辑单 CUT：逐条列出 CUT 编号、源入出点与时间线落点，查空洞/重叠。
 * 3. 字幕逐字 diff：逐字比对（不做标点/空白归一化），改一字即拦截并定位。
 * 4. 上一版保留：每次修订保留 previous，可回滚，历史不丢。
 */

export const MEDIA_INSPECT_SCHEMA_VERSION = '1.0.0';

export const MEDIA_INSPECT_DIAGNOSTIC_CODES = Object.freeze({
  DURATION_INVALID: 'DURATION_INVALID',
  CUT_POINT_OUT_OF_RANGE: 'CUT_POINT_OUT_OF_RANGE',
  CUT_POINT_DUPLICATE: 'CUT_POINT_DUPLICATE',
  SHOT_TOO_SHORT: 'SHOT_TOO_SHORT',
  SHOT_COUNT_OUT_OF_TOLERANCE: 'SHOT_COUNT_OUT_OF_TOLERANCE',
  CUT_ENTRY_INVALID: 'CUT_ENTRY_INVALID',
  CUT_TIMELINE_GAP: 'CUT_TIMELINE_GAP',
  CUT_TIMELINE_OVERLAP: 'CUT_TIMELINE_OVERLAP',
  SUBTITLE_TEXT_CHANGED: 'SUBTITLE_TEXT_CHANGED',
  SUBTITLE_CUE_COUNT_CHANGED: 'SUBTITLE_CUE_COUNT_CHANGED',
  NO_PREVIOUS_VERSION: 'NO_PREVIOUS_VERSION',
});

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanString(value) {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

function deepClone(value) {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map((item) => deepClone(item));
  const out = {};
  for (const key of Object.keys(value)) out[key] = deepClone(value[key]);
  return out;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function diagnostic(code, message, details = {}) {
  return { code, severity: 'error', message, ...details };
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

export function formatTimecode(sec) {
  const total = Math.max(0, Number(sec) || 0);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = Math.floor(total % 60);
  const millis = Math.round((total - Math.floor(total)) * 1000);
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}.${pad(millis, 3)}`;
}

function cutPointSec(point) {
  if (typeof point === 'number') return point;
  if (isPlainObject(point)) return Number(point.atSec ?? point.timeSec ?? point.timestampSec ?? point.at ?? point.time);
  return Number(point);
}

/**
 * 按切点时间戳拆镜。
 * input: { durationSec, cutPoints: [秒 | { atSec }], sourceId?, minShotSec?, epsilonSec? }
 * 越界切点（<=0 或 >=时长）与近重复切点（间隔 <= epsilon，默认 0.04s 约一帧）
 * 被剔除并记诊断；镜头数恒等于有效切点数 + 1，各镜时长之和等于总时长。
 */
export function splitShotsByCutPoints(input = {}) {
  if (!isPlainObject(input)) throw new TypeError('splitShotsByCutPoints input must be an object');
  const durationSec = Number(input.durationSec ?? input.duration);
  const diagnostics = [];
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    return deepFreeze({
      ok: false,
      shots: [],
      shotCount: 0,
      durationSec: Number.isFinite(durationSec) ? durationSec : null,
      diagnostics: [diagnostic(MEDIA_INSPECT_DIAGNOSTIC_CODES.DURATION_INVALID, `片长无效：${String(input.durationSec)}（须为正数秒）`)],
    });
  }
  const epsilonSec = Number.isFinite(input.epsilonSec) ? input.epsilonSec : 0.04;
  const minShotSec = Number.isFinite(input.minShotSec) ? input.minShotSec : 0;
  const sourceId = cleanString(input.sourceId ?? '') || null;

  const rawPoints = (Array.isArray(input.cutPoints) ? input.cutPoints : []).map(cutPointSec);
  const inRange = [];
  for (const point of rawPoints) {
    if (!Number.isFinite(point) || point <= 0 || point >= durationSec) {
      diagnostics.push(diagnostic(
        MEDIA_INSPECT_DIAGNOSTIC_CODES.CUT_POINT_OUT_OF_RANGE,
        `切点 ${String(point)}s 超出片长范围 (0, ${durationSec})，已剔除`,
        { atSec: Number.isFinite(point) ? point : null, durationSec },
      ));
    } else {
      inRange.push(point);
    }
  }
  inRange.sort((a, b) => a - b);

  const cutPoints = [];
  for (const point of inRange) {
    const prev = cutPoints.length > 0 ? cutPoints[cutPoints.length - 1] : 0;
    if (point - prev <= epsilonSec) {
      diagnostics.push(diagnostic(
        MEDIA_INSPECT_DIAGNOSTIC_CODES.CUT_POINT_DUPLICATE,
        `切点 ${round3(point)}s 与前一切点间隔 <= ${epsilonSec}s，视为重复切点已合并`,
        { atSec: round3(point) },
      ));
      continue;
    }
    if (minShotSec > 0 && point - prev < minShotSec) {
      diagnostics.push(diagnostic(
        MEDIA_INSPECT_DIAGNOSTIC_CODES.SHOT_TOO_SHORT,
        `切点 ${round3(point)}s 会切出 ${round3(point - prev)}s 的过短镜头（下限 ${minShotSec}s），已剔除`,
        { atSec: round3(point), minShotSec },
      ));
      continue;
    }
    cutPoints.push(point);
  }
  if (minShotSec > 0 && cutPoints.length > 0 && durationSec - cutPoints[cutPoints.length - 1] < minShotSec) {
    const dropped = cutPoints.pop();
    diagnostics.push(diagnostic(
      MEDIA_INSPECT_DIAGNOSTIC_CODES.SHOT_TOO_SHORT,
      `末切点 ${round3(dropped)}s 会留下 ${round3(durationSec - dropped)}s 的过短尾镜（下限 ${minShotSec}s），已剔除`,
      { atSec: round3(dropped), minShotSec },
    ));
  }

  const boundaries = [0, ...cutPoints, durationSec];
  const shots = [];
  for (let i = 0; i < boundaries.length - 1; i += 1) {
    const startSec = round3(boundaries[i]);
    const endSec = round3(boundaries[i + 1]);
    shots.push({
      index: i + 1,
      id: `shot_${String(i + 1).padStart(3, '0')}`,
      sourceId,
      startSec,
      endSec,
      durationSec: round3(endSec - startSec),
      startTimecode: formatTimecode(startSec),
      endTimecode: formatTimecode(endSec),
    });
  }

  return deepFreeze({
    ok: true,
    shots,
    shotCount: shots.length,
    cutPoints: cutPoints.map(round3),
    durationSec,
    diagnostics,
  });
}

/**
 * 拆镜验收：实际镜头数与预期镜头数比对，默认容差 ±1。
 * 典型用法：60 秒参考片人工数出预期镜数，机器拆镜结果差 1 镜以内算过。
 */
export function assessShotSplit(input = {}) {
  const split = splitShotsByCutPoints(input);
  const expectedShotCount = Number(input.expectedShotCount);
  const tolerance = Number.isFinite(input.tolerance) ? Math.abs(input.tolerance) : 1;
  const diagnostics = [...split.diagnostics];
  let withinTolerance = null;
  let delta = null;
  if (Number.isFinite(expectedShotCount)) {
    delta = split.shotCount - expectedShotCount;
    withinTolerance = Math.abs(delta) <= tolerance;
    if (!withinTolerance) {
      diagnostics.push(diagnostic(
        MEDIA_INSPECT_DIAGNOSTIC_CODES.SHOT_COUNT_OUT_OF_TOLERANCE,
        `拆镜 ${split.shotCount} 镜，预期 ${expectedShotCount} 镜，相差 ${delta} 镜，超出 ±${tolerance} 容差`,
        { shotCount: split.shotCount, expectedShotCount, delta, tolerance },
      ));
    }
  }
  return deepFreeze({
    ok: split.ok && withinTolerance !== false,
    shots: split.shots,
    shotCount: split.shotCount,
    expectedShotCount: Number.isFinite(expectedShotCount) ? expectedShotCount : null,
    delta,
    tolerance,
    withinTolerance,
    durationSec: split.durationSec,
    diagnostics,
  });
}

/**
 * 剪辑单 CUT：把选段排上时间线。
 * entries: [{ shotId, sourceInSec, sourceOutSec, timelineStartSec? }]
 * 未给 timelineStartSec 时紧接上一条尾部排布；给了则校验空洞/重叠。
 */
export function buildCutList(entries = [], options = {}) {
  const diagnostics = [];
  const cuts = [];
  let cursor = 0;
  const list = Array.isArray(entries) ? entries : [];
  list.forEach((entry, index) => {
    const src = isPlainObject(entry) ? entry : {};
    const sourceInSec = Number(src.sourceInSec ?? src.inSec ?? src.startSec);
    const sourceOutSec = Number(src.sourceOutSec ?? src.outSec ?? src.endSec);
    const shotId = cleanString(src.shotId ?? src.id ?? '') || null;
    if (!Number.isFinite(sourceInSec) || !Number.isFinite(sourceOutSec) || sourceInSec < 0 || sourceOutSec <= sourceInSec) {
      diagnostics.push(diagnostic(
        MEDIA_INSPECT_DIAGNOSTIC_CODES.CUT_ENTRY_INVALID,
        `剪辑单第 ${index + 1} 条入出点无效：in=${String(sourceInSec)} out=${String(sourceOutSec)}`,
        { index, shotId },
      ));
      return;
    }
    const durationSec = round3(sourceOutSec - sourceInSec);
    let timelineStartSec = Number(src.timelineStartSec);
    if (!Number.isFinite(timelineStartSec)) {
      timelineStartSec = cursor;
    } else if (timelineStartSec > cursor + 0.001) {
      diagnostics.push(diagnostic(
        MEDIA_INSPECT_DIAGNOSTIC_CODES.CUT_TIMELINE_GAP,
        `剪辑单第 ${index + 1} 条时间线起点 ${round3(timelineStartSec)}s 与上一条尾部 ${round3(cursor)}s 之间有 ${round3(timelineStartSec - cursor)}s 空洞`,
        { index, shotId, gapSec: round3(timelineStartSec - cursor) },
      ));
    } else if (timelineStartSec < cursor - 0.001) {
      diagnostics.push(diagnostic(
        MEDIA_INSPECT_DIAGNOSTIC_CODES.CUT_TIMELINE_OVERLAP,
        `剪辑单第 ${index + 1} 条时间线起点 ${round3(timelineStartSec)}s 压住上一条尾部 ${round3(cursor)}s，重叠 ${round3(cursor - timelineStartSec)}s`,
        { index, shotId, overlapSec: round3(cursor - timelineStartSec) },
      ));
    }
    const timelineEndSec = round3(timelineStartSec + durationSec);
    cuts.push({
      cutId: `CUT-${String(cuts.length + 1).padStart(3, '0')}`,
      shotId,
      sourceInSec: round3(sourceInSec),
      sourceOutSec: round3(sourceOutSec),
      durationSec,
      timelineStartSec: round3(timelineStartSec),
      timelineEndSec,
      note: cleanString(src.note ?? ''),
    });
    cursor = Math.max(cursor, timelineEndSec);
  });

  return deepFreeze({
    ok: diagnostics.every((item) => item.severity !== 'error'),
    cuts,
    totalDurationSec: round3(cursor),
    title: cleanString(options.title ?? '') || null,
    diagnostics,
  });
}

export function formatCutListText(cutList) {
  const cuts = Array.isArray(cutList) ? cutList : (cutList?.cuts ?? []);
  return cuts.map((cut) => [
    cut.cutId,
    cut.shotId ?? '-',
    `源 ${formatTimecode(cut.sourceInSec)}-${formatTimecode(cut.sourceOutSec)}`,
    `线 ${formatTimecode(cut.timelineStartSec)}-${formatTimecode(cut.timelineEndSec)}`,
    `${cut.durationSec}s`,
    cut.note || '',
  ].filter(Boolean).join('  ')).join('\n');
}

function normalizeCues(subtitles) {
  if (typeof subtitles === 'string') return [{ id: 'cue_1', text: subtitles }];
  if (!Array.isArray(subtitles)) return [];
  return subtitles.map((cue, index) => {
    if (typeof cue === 'string') return { id: `cue_${index + 1}`, text: cue };
    const src = isPlainObject(cue) ? cue : {};
    return {
      id: cleanString(src.id ?? '') || `cue_${index + 1}`,
      startSec: Number.isFinite(src.startSec) ? src.startSec : null,
      endSec: Number.isFinite(src.endSec) ? src.endSec : null,
      text: typeof src.text === 'string' ? src.text : String(src.text ?? ''),
    };
  });
}

/** 逐字 diff（LCS 回溯）：返回替换/插入/删除的每一处，位置为字序号（码点计）。 */
function diffChars(expectedText, actualText) {
  const a = Array.from(expectedText);
  const b = Array.from(actualText);
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const raw = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i += 1; j += 1; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { raw.push({ type: 'delete', position: i, expectedChar: a[i], actualChar: null }); i += 1; }
    else { raw.push({ type: 'insert', position: i, expectedChar: null, actualChar: b[j] }); j += 1; }
  }
  while (i < a.length) { raw.push({ type: 'delete', position: i, expectedChar: a[i], actualChar: null }); i += 1; }
  while (j < b.length) { raw.push({ type: 'insert', position: i, expectedChar: null, actualChar: b[j] }); j += 1; }
  // 相邻的 delete+insert 合并为 replace，定位更直观（改一字 = 一处 replace）。
  const differences = [];
  for (let k = 0; k < raw.length; k += 1) {
    if (raw[k].type === 'delete' && raw[k + 1]?.type === 'insert' && raw[k + 1].position === raw[k].position + 1) {
      differences.push({ type: 'replace', position: raw[k].position, expectedChar: raw[k].expectedChar, actualChar: raw[k + 1].actualChar });
      k += 1;
    } else {
      differences.push(raw[k]);
    }
  }
  return differences;
}

/**
 * 字幕逐字比对：不归一化标点/空白/全半角，任何一字不同都算改动。
 */
export function diffSubtitles(expected, actual) {
  const expectedCues = normalizeCues(expected);
  const actualCues = normalizeCues(actual);
  const diagnostics = [];
  const cueDiffs = [];
  if (expectedCues.length !== actualCues.length) {
    diagnostics.push(diagnostic(
      MEDIA_INSPECT_DIAGNOSTIC_CODES.SUBTITLE_CUE_COUNT_CHANGED,
      `字幕条数变化：预期 ${expectedCues.length} 条，实际 ${actualCues.length} 条`,
      { expectedCueCount: expectedCues.length, actualCueCount: actualCues.length },
    ));
  }
  const count = Math.max(expectedCues.length, actualCues.length);
  for (let index = 0; index < count; index += 1) {
    const exp = expectedCues[index];
    const act = actualCues[index];
    const differences = diffChars(exp?.text ?? '', act?.text ?? '');
    if (differences.length > 0) {
      cueDiffs.push({
        cueIndex: index,
        cueId: exp?.id ?? act?.id ?? `cue_${index + 1}`,
        expectedText: exp?.text ?? null,
        actualText: act?.text ?? null,
        differences,
      });
    }
  }
  const changedCharCount = cueDiffs.reduce((sum, cue) => sum + cue.differences.length, 0);
  return deepFreeze({
    exact: cueDiffs.length === 0 && expectedCues.length === actualCues.length,
    cueDiffs,
    changedCueCount: cueDiffs.length,
    changedCharCount,
    diagnostics,
  });
}

/**
 * 字幕落盘前校验：与定稿逐字一致才放行，改一字即拦截并定位到条与字位。
 */
export function validateSubtitleText(expected, actual) {
  const diff = diffSubtitles(expected, actual);
  const diagnostics = [...diff.diagnostics];
  for (const cue of diff.cueDiffs) {
    const first = cue.differences[0];
    diagnostics.push(diagnostic(
      MEDIA_INSPECT_DIAGNOSTIC_CODES.SUBTITLE_TEXT_CHANGED,
      `字幕第 ${cue.cueIndex + 1} 条被改动 ${cue.differences.length} 处，首处第 ${first.position + 1} 字：「${first.expectedChar ?? '(无)'}」→「${first.actualChar ?? '(无)'}」，逐字校验拦截`,
      { cueIndex: cue.cueIndex, cueId: cue.cueId, differences: deepClone(cue.differences) },
    ));
  }
  return deepFreeze({ ok: diff.exact, blocked: !diff.exact, ...diff, diagnostics });
}

/**
 * 版本栈：applyRevision 把当前版压入 previous/history 再换新版，上一版永远可取回。
 */
export function createVersionStack(initialVersion) {
  return deepFreeze({
    schemaVersion: MEDIA_INSPECT_SCHEMA_VERSION,
    current: initialVersion === undefined ? null : deepClone(initialVersion),
    previous: null,
    history: [],
    revision: initialVersion === undefined ? 0 : 1,
  });
}

export function applyMediaRevision(stack, nextVersion) {
  const base = isPlainObject(stack) && 'current' in stack ? stack : createVersionStack(stack);
  const history = [...(Array.isArray(base.history) ? deepClone(base.history) : [])];
  if (base.current !== null && base.current !== undefined) history.push(deepClone(base.current));
  return deepFreeze({
    schemaVersion: MEDIA_INSPECT_SCHEMA_VERSION,
    current: deepClone(nextVersion),
    previous: base.current === undefined ? null : deepClone(base.current),
    history,
    revision: (Number.isFinite(base.revision) ? base.revision : history.length) + 1,
  });
}

export function getPreviousVersion(stack) {
  if (!isPlainObject(stack)) return null;
  if (stack.previous !== null && stack.previous !== undefined) return deepFreeze(deepClone(stack.previous));
  const history = Array.isArray(stack.history) ? stack.history : [];
  return history.length > 0 ? deepFreeze(deepClone(history[history.length - 1])) : null;
}

/** 回滚到上一版：被换下的当前版进入 history，不丢失，可再次 apply 恢复。 */
export function restorePreviousVersion(stack) {
  const previous = getPreviousVersion(stack);
  if (previous === null) {
    return deepFreeze({
      ok: false,
      stack: deepFreeze(deepClone(isPlainObject(stack) ? stack : createVersionStack())),
      diagnostics: [diagnostic(MEDIA_INSPECT_DIAGNOSTIC_CODES.NO_PREVIOUS_VERSION, '没有上一版可回滚')],
    });
  }
  const history = Array.isArray(stack.history) ? deepClone(stack.history) : [];
  if (history.length > 0) history.pop();
  if (stack.current !== null && stack.current !== undefined) history.push(deepClone(stack.current));
  const nextStack = {
    schemaVersion: MEDIA_INSPECT_SCHEMA_VERSION,
    current: deepClone(previous),
    previous: history.length > 0 ? deepClone(history[history.length - 1]) : null,
    history,
    revision: (Number.isFinite(stack.revision) ? stack.revision : 1) + 1,
  };
  return deepFreeze({ ok: true, stack: nextStack, restored: deepClone(previous), diagnostics: [] });
}
