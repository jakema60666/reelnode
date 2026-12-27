/**
 * ReelNode - semanticCheckCards.js
 * 语义检查卡（纯函数、ESM、零依赖、不可变深冻结）。
 *
 * 职责：
 * 1. 生成 check_pre / check_post 两类语义检查任务卡，固定 6 项检查。
 * 2. 对结构化镜头数据做本地确定性检查：锁定服装未落实、道具无故消失等
 *    直接报问题并定位到镜头（shotId）。
 * 3. 校验 agent 回填的结构化报告：任务/kind 对齐、6 项齐全不重复、
 *    状态合法、失败项必须带问题与证据，逐条返回错误路径。
 */

export const SEMANTIC_CHECK_SCHEMA_VERSION = '1.0.0';

export const SEMANTIC_CHECK_KINDS = Object.freeze(['check_pre', 'check_post']);

export const SEMANTIC_CHECK_STATUSES = Object.freeze([
  'pending',
  'pass',
  'fail',
  'warning',
  'not_applicable',
]);

/** 固定 6 项语义检查。P01 锁定服装、R06 道具连续性为硬检查。 */
export const SEMANTIC_CHECKS = Object.freeze([
  Object.freeze({
    code: 'P01',
    key: 'locked_wardrobe',
    title: '锁定服装落实',
    severity: 'error',
    phases: Object.freeze(['check_pre', 'check_post']),
    description: '每个出镜角色的锁定服装必须出现在镜头描述/编译提示词中，不得被删改或替换。',
  }),
  Object.freeze({
    code: 'P02',
    key: 'character_identity',
    title: '角色身份锚点',
    severity: 'error',
    phases: Object.freeze(['check_pre', 'check_post']),
    description: '出镜角色身份、外形锚点与角色卡一致，不得串人或丢失锚点。',
  }),
  Object.freeze({
    code: 'P03',
    key: 'scene_blocking_continuity',
    title: '场景与站位连续性',
    severity: 'warning',
    phases: Object.freeze(['check_pre', 'check_post']),
    description: '场景、站位与朝向与相邻镜头衔接，换场必须有交代。',
  }),
  Object.freeze({
    code: 'P04',
    key: 'dialogue_performance',
    title: '对白与表演意图',
    severity: 'warning',
    phases: Object.freeze(['check_pre', 'check_post']),
    description: '对白归属正确、表演意图落实；沉默表演镜不因无对白判失败。',
  }),
  Object.freeze({
    code: 'P05',
    key: 'camera_lighting',
    title: '镜头与光影落实',
    severity: 'warning',
    phases: Object.freeze(['check_pre', 'check_post']),
    description: '景别、运镜与光影方向与分镜设计一致。',
  }),
  Object.freeze({
    code: 'R06',
    key: 'prop_continuity',
    title: '道具连续性',
    severity: 'error',
    phases: Object.freeze(['check_pre', 'check_post']),
    description: '关键道具不得无故消失或凭空出现；消失必须有出画/交接交代，并定位到镜头。',
  }),
]);

export const SEMANTIC_CHECK_CODES = Object.freeze(SEMANTIC_CHECKS.map((c) => c.code));

const CHECK_BY_CODE = new Map(SEMANTIC_CHECKS.map((c) => [c.code, c]));
const KIND_SET = new Set(SEMANTIC_CHECK_KINDS);
const REPORT_STATUS_SET = new Set(['pass', 'fail', 'warning', 'not_applicable']);
const SEVERITY_SET = new Set(['error', 'warning', 'info']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanString(value) {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function deepClone(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(deepClone);
  const out = {};
  for (const key of Object.keys(value)) out[key] = deepClone(value[key]);
  return out;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function stableStringify(value) {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v) ?? 'null').join(',')}]`;
  }
  const pairs = [];
  for (const key of Object.keys(value).sort()) {
    const s = stableStringify(value[key]);
    if (s !== undefined) pairs.push(`${JSON.stringify(key)}:${s}`);
  }
  return `{${pairs.join(',')}}`;
}

function hashOf(value) {
  const text = stableStringify(value) ?? '';
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, '0');
}

function normalizeKind(kind) {
  const k = cleanString(kind).toLowerCase();
  if (!KIND_SET.has(k)) {
    throw new TypeError(`semantic check kind must be one of ${SEMANTIC_CHECK_KINDS.join('/')}, got: ${kind ?? '(empty)'}`);
  }
  return k;
}

function normalizeShots(input) {
  const raw = Array.isArray(input?.shots)
    ? input.shots
    : isPlainObject(input?.shot)
      ? [input.shot]
      : isPlainObject(input) && (input.id || input.shotId)
        ? [input]
        : [];
  return raw.filter(isPlainObject).map((shot, i) => ({
    ...deepClone(shot),
    id: cleanString(shot.id ?? shot.shotId) || `shot_${i + 1}`,
    order: Number.isFinite(shot.order) ? shot.order : i,
  }));
}

function shotText(shot) {
  const parts = [
    shot.prompt, shot.compiledPrompt, shot.visual, shot.action,
    shot.description, shot.text, shot.wardrobe, shot.costume,
  ];
  return parts.filter(isNonEmptyString).join('\n');
}

/**
 * 生成一张语义检查任务卡（check_pre 生成前 / check_post 生成后）。
 * agent 按 expectedReport 结构回填，本地用 validateSemanticCheckReport 校验。
 */
export function createSemanticCheckTask(input = {}) {
  if (!isPlainObject(input)) throw new TypeError('createSemanticCheckTask input must be an object');
  const kind = normalizeKind(input.kind ?? input.phase ?? 'check_pre');
  const shots = normalizeShots(input);
  const shotIds = shots.map((s) => s.id);
  const basisHash = hashOf({ kind, shots, locks: input.locks ?? null });
  const id = cleanString(input.id) || `semcheck_${kind}_${basisHash.slice(0, 12)}`;
  return deepFreeze({
    schemaVersion: SEMANTIC_CHECK_SCHEMA_VERSION,
    id,
    kind,
    phase: kind,
    status: 'pending',
    shotId: shotIds.length === 1 ? shotIds[0] : null,
    shotIds,
    shots,
    checks: SEMANTIC_CHECKS.map((c) => ({
      code: c.code,
      key: c.key,
      title: c.title,
      severity: c.severity,
      description: c.description,
      status: 'pending',
      evidence: null,
      issues: [],
    })),
    instructions: kind === 'check_pre'
      ? '生成前逐项核对设计与编译提示词，锁定服装/道具缺失必须报 fail 并定位镜头。'
      : '生成后逐项核对成片/回填描述与设计，锁定服装被改、道具消失必须报 fail 并定位镜头。',
    expectedReport: {
      taskId: id,
      kind,
      results: SEMANTIC_CHECKS.map((c) => ({
        code: c.code,
        status: 'pass|fail|warning|not_applicable',
        evidence: 'string',
        issues: [{ code: c.code, shotId: 'string', severity: 'error|warning|info', message: 'string' }],
      })),
    },
    basisHash,
  });
}

export const buildSemanticCheckCard = createSemanticCheckTask;

/** 一次生成 pre + post 两张任务卡。 */
export function createSemanticCheckTasks(input = {}) {
  return deepFreeze([
    createSemanticCheckTask({ ...input, kind: 'check_pre', id: undefined }),
    createSemanticCheckTask({ ...input, kind: 'check_post', id: undefined }),
  ]);
}

function collectWardrobeLocks(input, shots) {
  // Map `${shotId}::${characterId}` -> {shotId, characterId, wardrobe}
  const locks = new Map();
  const add = (shotId, characterId, wardrobe) => {
    const w = cleanString(wardrobe);
    if (!w) return;
    locks.set(`${shotId ?? '*'}::${characterId ?? '*'}`, {
      shotId: shotId ?? null,
      characterId: characterId ?? null,
      wardrobe: w,
    });
  };
  const rawLocks = [
    ...(Array.isArray(input.locks) ? input.locks : []),
    ...(Array.isArray(input.wardrobeLocks) ? input.wardrobeLocks : []),
  ];
  for (const lock of rawLocks) {
    if (!isPlainObject(lock)) continue;
    add(
      cleanString(lock.shotId) || null,
      cleanString(lock.characterId ?? lock.character) || null,
      lock.wardrobe ?? lock.lockedWardrobe ?? lock.costume ?? lock.value,
    );
  }
  for (const shot of shots) {
    add(shot.id, null, shot.lockedWardrobe ?? shot.wardrobeLock);
    const chars = Array.isArray(shot.characters) ? shot.characters : [];
    for (const ch of chars) {
      if (!isPlainObject(ch)) continue;
      const cid = cleanString(ch.id ?? ch.characterId ?? ch.name) || null;
      const locked = ch.lockedWardrobe ?? ch.wardrobeLock
        ?? (ch.wardrobeLocked === true || ch.locked === true ? ch.wardrobe ?? ch.costume : null);
      add(shot.id, cid, locked);
    }
  }
  return [...locks.values()];
}

function checkLockedWardrobe(input, shots, issues) {
  const locks = collectWardrobeLocks(input, shots);
  if (locks.length === 0) return 'not_applicable';
  let failed = false;
  for (const lock of locks) {
    const targets = lock.shotId ? shots.filter((s) => s.id === lock.shotId) : shots;
    for (const shot of targets) {
      const chars = Array.isArray(shot.characters) ? shot.characters : [];
      const character = lock.characterId
        ? chars.find((c) => isPlainObject(c)
          && [c.id, c.characterId, c.name].map(cleanString).includes(lock.characterId))
        : null;
      // 角色不在本镜出镜时不要求落实（锁按角色给定时）。
      if (lock.characterId && chars.length > 0 && !character) continue;
      const haystacks = [
        shotText(shot),
        cleanString(character?.wardrobe ?? character?.costume),
        cleanString(shot.wardrobe ?? shot.costume),
      ].join('\n');
      if (!haystacks.includes(lock.wardrobe)) {
        failed = true;
        issues.push({
          code: 'P01',
          key: 'locked_wardrobe',
          severity: 'error',
          shotId: shot.id,
          characterId: lock.characterId,
          expected: lock.wardrobe,
          actual: cleanString(character?.wardrobe ?? character?.costume ?? shot.wardrobe ?? shot.costume) || null,
          message: `镜头 ${shot.id} 锁定服装未落实：应为「${lock.wardrobe}」`
            + `${lock.characterId ? `（角色 ${lock.characterId}）` : ''}，镜头描述中已被删除或替换`,
        });
      }
    }
  }
  return failed ? 'fail' : 'pass';
}

function propIdOf(prop) {
  return typeof prop === 'string' ? prop.trim() : cleanString(prop?.id ?? prop?.propId ?? prop?.name);
}

function presentPropIds(shot) {
  const ids = new Set();
  const addList = (list, requirePresent) => {
    if (!Array.isArray(list)) return;
    for (const prop of list) {
      const id = propIdOf(prop);
      if (!id) continue;
      if (requirePresent && isPlainObject(prop)
        && (prop.present === false || prop.visible === false || prop.removed === true)) continue;
      ids.add(id);
    }
  };
  addList(shot.presentProps, false);
  addList(shot.visibleProps, false);
  addList(shot.props, true);
  addList(shot.propIds, false);
  return ids;
}

function requiredPropIds(shot) {
  const ids = new Set();
  for (const list of [shot.requiredProps, shot.requiredPropIds, shot.lockedProps]) {
    if (Array.isArray(list)) for (const p of list) { const id = propIdOf(p); if (id) ids.add(id); }
  }
  if (Array.isArray(shot.props)) {
    for (const prop of shot.props) {
      if (isPlainObject(prop) && (prop.required === true || prop.locked === true)) {
        const id = propIdOf(prop);
        if (id) ids.add(id);
      }
    }
  }
  return ids;
}

function explainedPropExits(shot) {
  const ids = new Set();
  for (const list of [shot.removedProps, shot.propExits, shot.exitedProps, shot.handedOffProps]) {
    if (Array.isArray(list)) for (const p of list) { const id = propIdOf(p); if (id) ids.add(id); }
  }
  return ids;
}

function checkPropContinuity(shots, issues) {
  let sawProps = false;
  let failed = false;
  const ordered = [...shots].sort((a, b) => a.order - b.order);
  for (let i = 0; i < ordered.length; i += 1) {
    const shot = ordered[i];
    const present = presentPropIds(shot);
    const required = requiredPropIds(shot);
    if (present.size || required.size) sawProps = true;
    for (const propId of required) {
      if (!present.has(propId)) {
        failed = true;
        issues.push({
          code: 'R06',
          key: 'prop_continuity',
          severity: 'error',
          shotId: shot.id,
          propId,
          message: `镜头 ${shot.id} 必需道具「${propId}」消失：本镜未出现且无出画交代`,
        });
      }
    }
    if (i === 0) continue;
    const prev = ordered[i - 1];
    // 仅同场景（或未标注场景）相邻镜做消失判定；换场不算无故消失。
    const sameScene = !shot.sceneId || !prev.sceneId || shot.sceneId === prev.sceneId;
    if (!sameScene) continue;
    const exits = explainedPropExits(shot);
    for (const propId of presentPropIds(prev)) {
      if (present.has(propId) || exits.has(propId) || required.has(propId)) continue;
      // 只追踪关键道具：上一镜标注 required/locked，或本镜有道具清单可比对时。
      const wasKey = requiredPropIds(prev).has(propId);
      if (!wasKey && present.size === 0) continue;
      failed = true;
      issues.push({
        code: 'R06',
        key: 'prop_continuity',
        severity: 'error',
        shotId: shot.id,
        previousShotId: prev.id,
        propId,
        message: `道具「${propId}」在镜头 ${shot.id} 无故消失（上一镜 ${prev.id} 仍在画内，无出画/交接交代）`,
      });
    }
  }
  if (!sawProps) return 'not_applicable';
  return failed ? 'fail' : 'pass';
}

function simplePresenceStatus(shots, pick) {
  let saw = false;
  let missing = false;
  for (const shot of shots) {
    const value = pick(shot);
    if (value === undefined) continue;
    saw = true;
    if (!value) missing = true;
  }
  if (!saw) return 'not_applicable';
  return missing ? 'warning' : 'pass';
}

/**
 * 本地确定性语义检查：输入结构化镜头，输出 6 项结果 + 问题清单。
 * P01/R06 为硬失败（error），其余缺字段只给 warning，不误杀。
 */
export function runSemanticChecks(input = {}) {
  if (!isPlainObject(input)) throw new TypeError('runSemanticChecks input must be an object');
  const kind = normalizeKind(input.kind ?? input.phase ?? 'check_pre');
  const shots = normalizeShots(input);
  const issues = [];

  const statusByCode = {
    P01: checkLockedWardrobe(input, shots, issues),
    P02: simplePresenceStatus(shots, (s) => (Array.isArray(s.characters)
      ? s.characters.every((c) => cleanString(c?.id ?? c?.characterId ?? c?.name))
      : undefined)),
    P03: simplePresenceStatus(shots, (s) => (s.sceneId !== undefined || s.blocking !== undefined
      ? Boolean(cleanString(s.sceneId) || cleanString(s.blocking))
      : undefined)),
    P04: simplePresenceStatus(shots, (s) => {
      if (s.silentPerformance === true || s.performance === 'silent') return true;
      if (s.dialogue === undefined && s.performance === undefined) return undefined;
      return Boolean(cleanString(s.dialogue) || cleanString(s.performance));
    }),
    P05: simplePresenceStatus(shots, (s) => (s.camera !== undefined || s.lighting !== undefined
      ? Boolean(cleanString(s.camera) || cleanString(s.lighting))
      : undefined)),
    R06: checkPropContinuity(shots, issues),
  };

  for (const code of ['P02', 'P03', 'P04', 'P05']) {
    if (statusByCode[code] === 'warning') {
      issues.push({
        code,
        key: CHECK_BY_CODE.get(code).key,
        severity: 'warning',
        shotId: shots.length === 1 ? shots[0].id : null,
        message: `${code} ${CHECK_BY_CODE.get(code).title}：相关字段缺失，需人工/agent 复核`,
      });
    }
  }

  const results = SEMANTIC_CHECKS.map((c) => ({
    code: c.code,
    key: c.key,
    title: c.title,
    status: statusByCode[c.code],
    issues: issues.filter((i) => i.code === c.code),
  }));
  const summary = {
    total: results.length,
    pass: results.filter((r) => r.status === 'pass').length,
    fail: results.filter((r) => r.status === 'fail').length,
    warning: results.filter((r) => r.status === 'warning').length,
    notApplicable: results.filter((r) => r.status === 'not_applicable').length,
    issueCount: issues.length,
    errorCount: issues.filter((i) => i.severity === 'error').length,
  };
  return deepFreeze({
    schemaVersion: SEMANTIC_CHECK_SCHEMA_VERSION,
    kind,
    ok: summary.errorCount === 0,
    shotIds: shots.map((s) => s.id),
    results,
    checks: results,
    issues,
    summary,
  });
}

export const evaluateSemanticCheck = runSemanticChecks;

/**
 * 校验 agent 回填的结构化报告。逐条报错（path 精确定位），不抛异常。
 * report: { taskId, kind, results: [{code,status,evidence,issues:[{code,shotId,severity,message}]}] }
 */
export function validateSemanticCheckReport(report, task = null) {
  const errors = [];
  const err = (code, path, message) => errors.push({ code, path, message });

  if (!isPlainObject(report)) {
    return deepFreeze({
      ok: false, valid: false,
      errors: [{ code: 'REPORT_NOT_OBJECT', path: '$', message: '报告必须是对象' }],
      summary: null,
    });
  }
  if (task) {
    if (cleanString(report.taskId) !== cleanString(task.id)) {
      err('TASK_MISMATCH', '$.taskId', `taskId 与任务卡不一致：期望 ${task.id}，实际 ${report.taskId ?? '(空)'}`);
    }
    if (cleanString(report.kind) !== cleanString(task.kind)) {
      err('KIND_MISMATCH', '$.kind', `kind 与任务卡不一致：期望 ${task.kind}，实际 ${report.kind ?? '(空)'}`);
    }
  } else if (!KIND_SET.has(cleanString(report.kind))) {
    err('KIND_INVALID', '$.kind', `kind 必须是 ${SEMANTIC_CHECK_KINDS.join('/')}`);
  }

  const results = Array.isArray(report.results) ? report.results : null;
  if (!results) {
    err('RESULTS_MISSING', '$.results', 'results 必须是数组且含固定 6 项');
  }
  const seen = new Map();
  (results ?? []).forEach((result, i) => {
    const path = `$.results[${i}]`;
    if (!isPlainObject(result)) {
      err('RESULT_NOT_OBJECT', path, '单项结果必须是对象');
      return;
    }
    const code = cleanString(result.code);
    if (!CHECK_BY_CODE.has(code)) {
      err('CHECK_CODE_UNKNOWN', `${path}.code`, `未知检查代码：${code || '(空)'}`);
      return;
    }
    if (seen.has(code)) err('CHECK_CODE_DUPLICATE', `${path}.code`, `检查 ${code} 重复回填`);
    seen.set(code, result);
    const status = cleanString(result.status).toLowerCase();
    if (!REPORT_STATUS_SET.has(status)) {
      err('STATUS_INVALID', `${path}.status`, `status 必须是 pass/fail/warning/not_applicable，实际：${result.status ?? '(空)'}`);
    }
    if (status !== 'not_applicable' && !isNonEmptyString(result.evidence)) {
      err('EVIDENCE_MISSING', `${path}.evidence`, `${code} 必须给出证据说明`);
    }
    const itemIssues = Array.isArray(result.issues) ? result.issues : [];
    if (result.issues !== undefined && !Array.isArray(result.issues)) {
      err('ISSUES_NOT_ARRAY', `${path}.issues`, 'issues 必须是数组');
    }
    if (status === 'fail' && itemIssues.length === 0) {
      err('FAIL_WITHOUT_ISSUE', `${path}.issues`, `${code} 判 fail 必须至少给出一条定位到镜头的问题`);
    }
    itemIssues.forEach((issue, j) => {
      const ipath = `${path}.issues[${j}]`;
      if (!isPlainObject(issue)) {
        err('ISSUE_NOT_OBJECT', ipath, '问题必须是对象');
        return;
      }
      if (cleanString(issue.code) !== code) {
        err('ISSUE_CODE_MISMATCH', `${ipath}.code`, `问题 code 应为 ${code}，实际 ${issue.code ?? '(空)'}`);
      }
      if (!isNonEmptyString(issue.shotId)) {
        err('ISSUE_SHOT_MISSING', `${ipath}.shotId`, '问题必须定位到镜头 shotId');
      }
      if (!SEVERITY_SET.has(cleanString(issue.severity).toLowerCase())) {
        err('ISSUE_SEVERITY_INVALID', `${ipath}.severity`, 'severity 必须是 error/warning/info');
      }
      if (!isNonEmptyString(issue.message)) {
        err('ISSUE_MESSAGE_MISSING', `${ipath}.message`, '问题必须有 message');
      }
    });
  });
  for (const code of SEMANTIC_CHECK_CODES) {
    if (!seen.has(code)) err('CHECK_MISSING', '$.results', `缺少检查项 ${code}（${CHECK_BY_CODE.get(code).title}）`);
  }

  const summary = results
    ? {
      total: seen.size,
      pass: [...seen.values()].filter((r) => r.status === 'pass').length,
      fail: [...seen.values()].filter((r) => r.status === 'fail').length,
      warning: [...seen.values()].filter((r) => r.status === 'warning').length,
      notApplicable: [...seen.values()].filter((r) => r.status === 'not_applicable').length,
    }
    : null;
  const ok = errors.length === 0;
  return deepFreeze({ ok, valid: ok, errors, summary });
}

/** 把校验通过的报告回填进任务卡，返回新卡（原卡不变）。校验失败则 ok:false。 */
export function applySemanticCheckReport(task, report) {
  const validation = validateSemanticCheckReport(report, task);
  if (!validation.ok) {
    return deepFreeze({ ok: false, errors: validation.errors, card: deepClone(task) });
  }
  const byCode = new Map(report.results.map((r) => [cleanString(r.code), r]));
  const checks = task.checks.map((check) => {
    const result = byCode.get(check.code);
    return {
      ...deepClone(check),
      status: cleanString(result.status).toLowerCase(),
      evidence: result.evidence ?? null,
      issues: deepClone(result.issues ?? []),
    };
  });
  const hasFail = checks.some((c) => c.status === 'fail');
  const hasWarning = checks.some((c) => c.status === 'warning');
  return deepFreeze({
    ok: true,
    errors: [],
    card: {
      ...deepClone(task),
      status: hasFail ? 'failed' : hasWarning ? 'warning' : 'passed',
      checks,
      summary: validation.summary,
    },
  });
}
