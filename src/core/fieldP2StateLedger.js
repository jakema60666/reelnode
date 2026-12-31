/**
 * ReelNode - src/core/fieldP2StateLedger.js
 * 字段分镜 P2-A：六阶段状态机 + STALE 传播 / 长剧批次合同 + 跨批连续性账本。
 * 纯函数、零依赖、确定性判定，不调用模型，不原地修改入参，
 * 不依赖 chapterPipelineFsm.js / fieldP1Roundtable.js。
 *
 * 边界声明：本模块管「项目级六阶轻量锁定链」
 *   SOURCE → IP → BIBLE → EPISODE_PLAN → SCRIPT → STORYBOARD。
 * 规范原文第六阶是五席圆桌审核（已独立落于 fieldP1Roundtable.js），
 * 且编剧链内禁止产出分镜；ReelNode 把第六阶换成下游 STORYBOARD，
 * 只做只读继承上游锁定版本的交接锁，不替代圆桌决策门，
 * 也不与单集 chapterPipelineFsm 共用同一份状态对象
 * （联调时可把 SCRIPT.LOCKED 映射为单集链的 script_ready）。
 *
 * 规则来源（零抄码，只提炼规则；对照差距文档第 13 / 15 项）：
 *  - sd-script-engine/references/six-stage-pipeline.md：六阶段进入条件/
 *    产出/锁定门禁、只消费已锁定上游、上游 STALE 或版本不一致即阻断、
 *    校验清单全 PASS 且 failure_flags 为空才能锁定、失败标记不得手工
 *    清空、批次入口/变化/出口/钩子债务/下批第一动作、连续性账本维度、
 *    上批出口 = 本批入口、改主事件/主钩子/兑现集须退回上游重锁。
 *  - sd-script-engine/SKILL.md：阶段状态集合（字段分镜 7 态收敛为本模块
 *    轻量 4 态 DRAFT/LOCKED/STALE/ARCHIVED）、锁定输入变更向下传播
 *    STALE、长剧批次合同必填项、每批 3–8 集推荐。
 *  - sd-script-engine/references/episode-planning.md：钩子兑现账本
 *    （唯一 id/种下集/等待问题/兑现集/状态 OPEN·PARTIAL·PAID·CLOSED·
 *    BROKEN、部分支付须登记最终支付、长线悬念跨度与提醒拍）。
 *  - sd-script-engine/references/roundtable-review.md：跨批连续性逐项
 *    验证、出口≠入口记 CROSS_BATCH_STATE_DRIFT、关键状态只存在于
 *    聊天记忆记 BATCH_CONTEXT_GAP、钩子账本跨批唯一禁重新编号。
 *  - sd-qc-engine/references/continuity-ledger.md：入口状态 → 变化清单
 *    → 出口状态台账形态。
 *  - ~/workspace/reelnode-jubao-ep001/字段分镜深度差距.md 第 13/15 项。
 *
 * 设计审查采纳点（agy 设计审查 + 本地 grep 原文复核）：
 *  - contentHash 相同视为无实质变更，不传播 STALE（防排版/备注误报）；
 *    hash 不同即使 revision 没递增也判变更；revision 回退 error。
 *  - STALE 传播全量扫描下游（不因中间 DRAFT 断层停止）：LOCKED→STALE、
 *    已 STALE 追加 staleReasons（去重）、DRAFT 保持 DRAFT 只列清单、
 *    ARCHIVED 绝不改动只 warning 提示分叉。
 *  - revalidate 只解本阶 STALE，不替下游解除；下游自上而下逐阶重验。
 *  - 快照比对结构化规范化（键序无关、忽略元字段、集合类数组按集合比）；
 *    上批出口已有键在本批入口丢失/变值 = drift error，
 *    入口新增键 = warning（新角色引入不误伤）。
 *  - 已回收债务移出 active、保留 resolved + seenHookIds，
 *    才能拦截重复埋设与已回收再回收；BROKEN 不得带病结转。
 *  - 占位词（TBD/待定/无…）按缺失处理；终局批允许 NOT_APPLICABLE。
 *  - 集号统一解析为正整数（兼容 EP001 / 第1集）；钩子 id 比对
 *    trim + 全半角 + 大小写不敏感，保留原值报错。
 * 取舍（与审查建议不同，理由）：ARCHIVED 定义为「封存定版」且只能由
 * LOCKED 进入，内容不可再变，因此计入上游已锁定（否则归档 SOURCE
 * 会把整条链锁死）；废弃草稿不走归档。
 */

export const FIELD_P2_STATE_LEDGER_SCHEMA_VERSION = '1.0.0';

export const STAGE_IDS = Object.freeze([
  'SOURCE', 'IP', 'BIBLE', 'EPISODE_PLAN', 'SCRIPT', 'STORYBOARD',
]);

export const STAGE_STATUSES = Object.freeze(['DRAFT', 'LOCKED', 'STALE', 'ARCHIVED']);

export const HOOK_DEBT_STATUSES = Object.freeze(['OPEN', 'PARTIAL', 'PAID', 'CLOSED', 'BROKEN']);

/**
 * 六阶段合同：进入条件 / 核心产出 / 校验清单 / 锁定门禁。
 * requires 为全部上游（顺序即依赖拓扑，锁定须全部上游已锁定，禁跳阶）。
 */
export const STAGE_CONTRACTS = Object.freeze({
  SOURCE: Object.freeze({
    stageId: 'SOURCE', order: 0, label: '来源登记', requires: Object.freeze([]),
    entryCondition: '用户已提供材料并选定制作模式',
    requiredArtifacts: Object.freeze(['SOURCE_MANIFEST', 'FACT_LEDGER']),
    checkKeys: Object.freeze(['sources_registered', 'hashes_recorded', 'coverage_complete', 'conflicts_resolved']),
    lockGate: '全部来源登记、哈希与类型识别完成，未解区间为空',
  }),
  IP: Object.freeze({
    stageId: 'IP', order: 1, label: 'IP 与角色开发', requires: Object.freeze(['SOURCE']),
    entryCondition: 'SOURCE 已锁定',
    requiredArtifacts: Object.freeze(['IP_BIBLE', 'IP_CANON_MANIFEST', 'VISUAL_IDENTITY_BIBLE']),
    checkKeys: Object.freeze(['ip_quality_gates_pass', 'character_voices_locked', 'visual_identity_locked']),
    lockGate: 'IP 质量门全 PASS，角色声音与视觉身份锁定',
  }),
  BIBLE: Object.freeze({
    stageId: 'BIBLE', order: 2, label: '全剧开发圣经', requires: Object.freeze(['SOURCE', 'IP']),
    entryCondition: 'IP 已锁定',
    requiredArtifacts: Object.freeze(['STORY_BIBLE', 'STORY_CANON_MANIFEST', 'WORLD_ANCHOR_CARD', 'CHARACTER_ANCHOR_CARD']),
    checkKeys: Object.freeze(['story_quality_gates_pass', 'world_anchor_pass', 'character_anchor_pass', 'capacity_diagnosed']),
    lockGate: '故事质量门全 PASS，世界锚卡与人物锚卡齐备（缺任一即未完成）',
  }),
  EPISODE_PLAN: Object.freeze({
    stageId: 'EPISODE_PLAN', order: 3, label: '分集规划',
    requires: Object.freeze(['SOURCE', 'IP', 'BIBLE']),
    entryCondition: 'IP、BIBLE 已锁定且分集选择门已过',
    requiredArtifacts: Object.freeze(['EPISODE_PLAN', 'EPISODE_PLAN_MANIFEST', 'HOOK_PAYOFF_LEDGER']),
    checkKeys: Object.freeze(['episode_quality_gates_pass', 'event_ownership_unique', 'hook_ledger_consistent']),
    lockGate: '分集质量门全 PASS，事件唯一主归属，钩子种下/兑现集一致',
  }),
  SCRIPT: Object.freeze({
    stageId: 'SCRIPT', order: 4, label: '正式剧本',
    requires: Object.freeze(['SOURCE', 'IP', 'BIBLE', 'EPISODE_PLAN']),
    entryCondition: 'SOURCE–EPISODE_PLAN 全部已锁定',
    requiredArtifacts: Object.freeze(['CLEAN_SCRIPT', 'CONTINUITY_LEDGER', 'HANDOFF_CARD']),
    checkKeys: Object.freeze(['script_quality_gates_pass', 'batch_contracts_complete', 'continuity_ledger_consistent']),
    lockGate: '锁稿质量门全 PASS，批次合同与连续性账本齐备；改主事件/主钩子/兑现集须退回 EPISODE_PLAN 重锁',
  }),
  STORYBOARD: Object.freeze({
    stageId: 'STORYBOARD', order: 5, label: '分镜交接',
    requires: Object.freeze(['SOURCE', 'IP', 'BIBLE', 'EPISODE_PLAN', 'SCRIPT']),
    entryCondition: 'SCRIPT 及全部上游已锁定（只读继承锁定版本）',
    requiredArtifacts: Object.freeze(['STORYBOARD_PACKAGE', 'ASSET_HANDOFF']),
    checkKeys: Object.freeze(['storyboard_gates_pass', 'upstream_versions_matched', 'anchor_cards_inherited']),
    lockGate: '分镜门禁全 PASS，上游版本锚点与锁定快照一致',
  }),
});

/** 允许跃迁表（from → 可达 to）；STALE→LOCKED 仅经 revalidateStage。 */
export const STAGE_TRANSITIONS = Object.freeze({
  DRAFT: Object.freeze(['LOCKED']),
  LOCKED: Object.freeze(['DRAFT', 'STALE', 'ARCHIVED']),
  STALE: Object.freeze(['DRAFT', 'LOCKED']),
  ARCHIVED: Object.freeze([]),
});

export const FIELD_P2_ERROR_CODES = Object.freeze({
  INVALID_INPUT: 'INVALID_INPUT',
  UNKNOWN_STAGE: 'UNKNOWN_STAGE',
  MISSING_STAGE: 'MISSING_STAGE',
  DUPLICATE_STAGE: 'DUPLICATE_STAGE',
  INVALID_STATUS: 'INVALID_STATUS',
  INVALID_TRANSITION: 'INVALID_TRANSITION',
  UPSTREAM_NOT_LOCKED: 'UPSTREAM_NOT_LOCKED',
  STALE_REQUIRES_REVALIDATION: 'STALE_REQUIRES_REVALIDATION',
  STALE_NOT_PROPAGATED: 'STALE_NOT_PROPAGATED',
  ARCHIVED_IMMUTABLE: 'ARCHIVED_IMMUTABLE',
  MISSING_ARTIFACTS: 'MISSING_ARTIFACTS',
  CHECKLIST_INCOMPLETE: 'CHECKLIST_INCOMPLETE',
  FAILURE_FLAGS_PRESENT: 'FAILURE_FLAGS_PRESENT',
  REVISION_REGRESSION: 'REVISION_REGRESSION',
  NO_OP_CHANGE: 'NO_OP_CHANGE',
  STALE_SKIPPED_DRAFT: 'STALE_SKIPPED_DRAFT',
  STALE_SKIPPED_ARCHIVED: 'STALE_SKIPPED_ARCHIVED',
  MISSING_BATCH_FIELD: 'MISSING_BATCH_FIELD',
  INVALID_EPISODE_RANGE: 'INVALID_EPISODE_RANGE',
  INVALID_EPISODE_NUMBER: 'INVALID_EPISODE_NUMBER',
  EPISODE_RANGE_OVERLAP: 'EPISODE_RANGE_OVERLAP',
  EPISODE_RANGE_GAP: 'EPISODE_RANGE_GAP',
  BATCH_SIZE_LARGE: 'BATCH_SIZE_LARGE',
  EMPTY_CHANGES: 'EMPTY_CHANGES',
  CROSS_BATCH_STATE_DRIFT: 'CROSS_BATCH_STATE_DRIFT',
  BATCH_CONTEXT_GAP: 'BATCH_CONTEXT_GAP',
  NEW_ENTRY_KEY: 'NEW_ENTRY_KEY',
  MISSING_NEXT_BATCH_FIRST_ACTION: 'MISSING_NEXT_BATCH_FIRST_ACTION',
  HOOK_DEBT_INVALID: 'HOOK_DEBT_INVALID',
  HOOK_DEBT_DUPLICATE_ID: 'HOOK_DEBT_DUPLICATE_ID',
  HOOK_DEBT_OVERDUE: 'HOOK_DEBT_OVERDUE',
  HOOK_DEBT_PHANTOM_RESOLVE: 'HOOK_DEBT_PHANTOM_RESOLVE',
  HOOK_DEBT_ALREADY_RESOLVED: 'HOOK_DEBT_ALREADY_RESOLVED',
  HOOK_DEBT_BROKEN: 'HOOK_DEBT_BROKEN',
  HOOK_DUE_BEFORE_PLANTED: 'HOOK_DUE_BEFORE_PLANTED',
  HOOK_RESOLVED_BEFORE_PLANTED: 'HOOK_RESOLVED_BEFORE_PLANTED',
  HOOK_PLANTED_OUTSIDE_BATCH: 'HOOK_PLANTED_OUTSIDE_BATCH',
  HOOK_PARTIAL_EXTENDED: 'HOOK_PARTIAL_EXTENDED',
  HOOK_REMINDER_OVERDUE: 'HOOK_REMINDER_OVERDUE',
  NO_HOOK_DEBTS: 'NO_HOOK_DEBTS',
});

/** 快照比对忽略的元字段（任意层级）。 */
export const SNAPSHOT_META_KEYS = Object.freeze([
  'updatedAt', 'note', 'snapshotId', 'exportedAt', 'sourceBatchId',
]);

const PLACEHOLDER_TEXTS = new Set([
  '', '无', '暂无', '待定', '待补充', 'tbd', 'n/a', 'na', '-', '—', '...', '…',
]);
const NOT_APPLICABLE_TEXTS = new Set(['not_applicable', 'not applicable', '不适用']);

const STAGE_ORDER = new Map(STAGE_IDS.map((id, i) => [id, i]));

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function cleanStr(v) {
  return typeof v === 'string' ? v.trim() : '';
}
function clone(v) {
  if (v === null || typeof v !== 'object') return v;
  return JSON.parse(JSON.stringify(v));
}
function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}
function makeIssue(code, path, message, details = {}) {
  return { code, path, message, ...details };
}

/** 全半角归一（仅 ID 类）：ＨＫ－００１ → HK-001。 */
function toHalfWidth(s) {
  return s.replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/　/g, ' ');
}
/** ID 比对键：trim + 全半角 + 大写；不混淆 _ 与 -。 */
export function normalizeIdKey(v) {
  return toHalfWidth(cleanStr(v)).toUpperCase();
}

/** 集号解析为正整数：兼容 1 / 'EP001' / 'ep1' / '第1集'；非法返回 null。 */
export function parseEpisodeNumber(v) {
  if (typeof v === 'number') {
    return Number.isInteger(v) && v >= 1 ? v : null;
  }
  const s = toHalfWidth(cleanStr(v));
  const m = s.match(/^(?:EP)?\s*0*(\d+)$/i) || s.match(/^第\s*0*(\d+)\s*集$/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

/** 占位词按缺失处理；终局批的 NOT_APPLICABLE 不算缺失。 */
export function isPlaceholderText(v, { allowNotApplicable = false } = {}) {
  const s = cleanStr(v).toLowerCase();
  if (allowNotApplicable && NOT_APPLICABLE_TEXTS.has(s)) return false;
  return PLACEHOLDER_TEXTS.has(s) || NOT_APPLICABLE_TEXTS.has(s);
}

function normalizeTextValue(s) {
  return s.normalize('NFC').trim().replace(/\s+/g, ' ');
}

/**
 * 状态快照结构化比对（出口 vs 入口）。
 * 规范化：键序无关、忽略元字段、字符串 NFC+trim+空白折叠（不做
 * 语义模糊比对，「已拿到」≠「未拿到」）、原始值数组按集合比、
 * 含 id/name 的对象数组按主键对齐。
 * diffs[].kind: 'missing_in_entry' | 'value_changed'（error 级）|
 *               'extra_in_entry'（warning 级，新键引入）。
 */
export function diffStateSnapshots(expected, actual, opts = {}) {
  const diffs = [];
  const metaKeys = new Set([...SNAPSHOT_META_KEYS, ...(opts.ignoreKeys || [])]);
  const walk = (exp, act, path) => {
    if (exp === undefined && act === undefined) return;
    if (exp === undefined) {
      diffs.push({ path: path || '(root)', kind: 'extra_in_entry', expected: undefined, actual: clone(act) });
      return;
    }
    if (act === undefined) {
      diffs.push({ path: path || '(root)', kind: 'missing_in_entry', expected: clone(exp), actual: undefined });
      return;
    }
    if (typeof exp === 'string' || typeof act === 'string') {
      const e = typeof exp === 'string' ? normalizeTextValue(exp) : exp;
      const a = typeof act === 'string' ? normalizeTextValue(act) : act;
      if (e !== a) diffs.push({ path: path || '(root)', kind: 'value_changed', expected: exp, actual: act });
      return;
    }
    if (Array.isArray(exp) || Array.isArray(act)) {
      if (!Array.isArray(exp) || !Array.isArray(act)) {
        diffs.push({ path: path || '(root)', kind: 'value_changed', expected: clone(exp), actual: clone(act) });
        return;
      }
      const keyOf = (item) => (isPlainObject(item)
        ? cleanStr(item.id) || cleanStr(item.name) || cleanStr(item.characterId) : '');
      const expKeyed = exp.length > 0 && exp.every((i) => keyOf(i));
      const actKeyed = act.length > 0 && act.every((i) => keyOf(i));
      if (expKeyed || actKeyed) {
        const expMap = new Map(exp.map((i) => [normalizeIdKey(keyOf(i)), i]));
        const actMap = new Map(act.map((i) => [normalizeIdKey(keyOf(i)), i]));
        for (const [k, item] of expMap) {
          walk(item, actMap.get(k), `${path}[${keyOf(item)}]`);
        }
        for (const [k, item] of actMap) {
          if (!expMap.has(k)) walk(undefined, item, `${path}[${keyOf(item)}]`);
        }
        return;
      }
      const canon = (arr) => [...new Set(arr.map((i) => (typeof i === 'string'
        ? normalizeTextValue(i) : JSON.stringify(i))))].sort();
      const e = canon(exp);
      const a = canon(act);
      if (JSON.stringify(e) !== JSON.stringify(a)) {
        diffs.push({ path: path || '(root)', kind: 'value_changed', expected: clone(exp), actual: clone(act) });
      }
      return;
    }
    if (isPlainObject(exp) || isPlainObject(act)) {
      if (!isPlainObject(exp) || !isPlainObject(act)) {
        diffs.push({ path: path || '(root)', kind: 'value_changed', expected: clone(exp), actual: clone(act) });
        return;
      }
      const keys = new Set([...Object.keys(exp), ...Object.keys(act)]);
      for (const key of [...keys].sort()) {
        if (metaKeys.has(key)) continue;
        walk(exp[key], act[key], path ? `${path}.${key}` : key);
      }
      return;
    }
    if (exp !== act) {
      diffs.push({ path: path || '(root)', kind: 'value_changed', expected: exp, actual: act });
    }
  };
  walk(expected, actual, '');
  return deepFreeze({
    equal: diffs.length === 0,
    diffs,
    driftDiffs: diffs.filter((d) => d.kind !== 'extra_in_entry'),
    extraDiffs: diffs.filter((d) => d.kind === 'extra_in_entry'),
  });
}

// ---------------------------------------------------------------- 状态机

function emptyStageRecord(stageId) {
  return {
    stageId,
    status: 'DRAFT',
    revision: 0,
    contentHash: '',
    artifacts: [],
    checks: {},
    checklistPassed: false,
    failureFlags: [],
    lockedRevision: null,
    lockedHash: null,
    upstreamSnapshot: null,
    staleReasons: [],
    archivedAt: null,
    updatedAt: null,
  };
}

/** 新建六阶段流水线状态（全部 DRAFT）。 */
export function createPipelineState(projectId = '', opts = {}) {
  const stages = {};
  for (const id of STAGE_IDS) stages[id] = emptyStageRecord(id);
  return deepFreeze({
    schemaVersion: FIELD_P2_STATE_LEDGER_SCHEMA_VERSION,
    projectId: cleanStr(projectId) || cleanStr(opts.projectId),
    stages,
    history: [],
  });
}

/**
 * 把外部状态（stages 为 map 或数组）规范化为内部形态并收集结构问题。
 * 返回 { state, errors, warnings }；state 恒为可继续判定的克隆。
 */
function normalizePipelineState(input, errors, warnings) {
  const stages = {};
  for (const id of STAGE_IDS) stages[id] = emptyStageRecord(id);
  if (!isPlainObject(input)) {
    errors.push(makeIssue('INVALID_INPUT', 'pipelineState', 'pipelineState 必须是对象'));
    return { schemaVersion: FIELD_P2_STATE_LEDGER_SCHEMA_VERSION, projectId: '', stages, history: [] };
  }
  const rawStages = input.stages;
  const entries = [];
  if (Array.isArray(rawStages)) {
    rawStages.forEach((rec, i) => entries.push([isPlainObject(rec) ? cleanStr(rec.stageId || rec.id) : '', rec, `stages[${i}]`]));
  } else if (isPlainObject(rawStages)) {
    for (const [key, rec] of Object.entries(rawStages)) entries.push([key, rec, `stages.${key}`]);
  } else if (rawStages !== undefined) {
    errors.push(makeIssue('INVALID_INPUT', 'stages', 'stages 必须是阶段 map 或数组'));
  }
  const seen = new Set();
  for (const [key, rec, path] of entries) {
    const stageId = normalizeIdKey(key);
    if (!STAGE_ORDER.has(stageId)) {
      errors.push(makeIssue('UNKNOWN_STAGE', path, `未知阶段 ${JSON.stringify(key)}，只允许 ${STAGE_IDS.join('/')}`, { stageId: key }));
      continue;
    }
    if (seen.has(stageId)) {
      errors.push(makeIssue('DUPLICATE_STAGE', path, `阶段 ${stageId} 重复出现`, { stageId }));
      continue;
    }
    seen.add(stageId);
    if (!isPlainObject(rec)) {
      errors.push(makeIssue('INVALID_INPUT', path, `阶段 ${stageId} 记录必须是对象`, { stageId }));
      continue;
    }
    const base = emptyStageRecord(stageId);
    const status = cleanStr(rec.status).toUpperCase() || 'DRAFT';
    if (!STAGE_STATUSES.includes(status)) {
      errors.push(makeIssue('INVALID_STATUS', `${path}.status`,
        `阶段 ${stageId} 状态 ${JSON.stringify(rec.status)} 非法，只允许 ${STAGE_STATUSES.join('/')}`,
        { stageId, status: rec.status }));
    }
    stages[stageId] = {
      ...base,
      status: STAGE_STATUSES.includes(status) ? status : 'DRAFT',
      revision: Number.isInteger(rec.revision) && rec.revision >= 0 ? rec.revision : 0,
      contentHash: cleanStr(rec.contentHash || rec.hash),
      artifacts: Array.isArray(rec.artifacts) ? rec.artifacts.map(cleanStr).filter(Boolean) : [],
      checks: isPlainObject(rec.checks) ? clone(rec.checks) : {},
      checklistPassed: rec.checklistPassed === true,
      failureFlags: Array.isArray(rec.failureFlags) ? rec.failureFlags.map(cleanStr).filter(Boolean) : [],
      lockedRevision: Number.isInteger(rec.lockedRevision) ? rec.lockedRevision : null,
      lockedHash: cleanStr(rec.lockedHash) || null,
      upstreamSnapshot: isPlainObject(rec.upstreamSnapshot) ? clone(rec.upstreamSnapshot) : null,
      staleReasons: Array.isArray(rec.staleReasons) ? clone(rec.staleReasons) : [],
      archivedAt: cleanStr(rec.archivedAt) || null,
      updatedAt: cleanStr(rec.updatedAt) || null,
    };
  }
  if (isPlainObject(rawStages) || Array.isArray(rawStages)) {
    for (const id of STAGE_IDS) {
      if (!seen.has(id)) {
        warnings.push(makeIssue('MISSING_STAGE', 'stages',
          `阶段 ${id}（${STAGE_CONTRACTS[id].label}）无记录，按 DRAFT 处理`, { stageId: id }));
      }
    }
  }
  return {
    schemaVersion: cleanStr(input.schemaVersion) || FIELD_P2_STATE_LEDGER_SCHEMA_VERSION,
    projectId: cleanStr(input.projectId),
    stages,
    history: Array.isArray(input.history) ? clone(input.history) : [],
  };
}

function isUpstreamSatisfied(rec) {
  return rec.status === 'LOCKED' || rec.status === 'ARCHIVED';
}
function upstreamBlockers(state, stageId) {
  return STAGE_CONTRACTS[stageId].requires
    .filter((id) => !isUpstreamSatisfied(state.stages[id]))
    .map((id) => ({ stageId: id, status: state.stages[id].status }));
}
function snapshotUpstream(state, stageId) {
  const snap = {};
  for (const id of STAGE_CONTRACTS[stageId].requires) {
    const rec = state.stages[id];
    snap[id] = { revision: rec.revision, contentHash: rec.contentHash, status: rec.status };
  }
  return snap;
}

function checklistState(rec, contract) {
  const checks = isPlainObject(rec.checks) ? rec.checks : {};
  const hasChecks = Object.keys(checks).length > 0;
  if (hasChecks) {
    const notPass = contract.checkKeys.filter((k) => cleanStr(checks[k]).toUpperCase() !== 'PASS');
    return { ok: notPass.length === 0, notPass, declared: true };
  }
  if (rec.checklistPassed === true) return { ok: true, notPass: [], declared: true };
  return { ok: false, notPass: [...contract.checkKeys], declared: false };
}

function applyPatchToRecord(rec, patch) {
  if (!isPlainObject(patch)) return rec;
  const next = { ...rec };
  if (Array.isArray(patch.artifacts)) next.artifacts = patch.artifacts.map(cleanStr).filter(Boolean);
  if (isPlainObject(patch.checks)) next.checks = { ...rec.checks, ...clone(patch.checks) };
  if (patch.checklistPassed !== undefined) next.checklistPassed = patch.checklistPassed === true;
  if (Array.isArray(patch.failureFlags)) next.failureFlags = patch.failureFlags.map(cleanStr).filter(Boolean);
  if (cleanStr(patch.contentHash || patch.hash)) next.contentHash = cleanStr(patch.contentHash || patch.hash);
  if (cleanStr(patch.at)) next.updatedAt = cleanStr(patch.at);
  return next;
}

/** 锁定前置校验（产出/校验清单/失败标记/上游），问题写入 errors。 */
function checkLockPreconditions(state, stageId, rec, errors) {
  const contract = STAGE_CONTRACTS[stageId];
  const blockers = upstreamBlockers(state, stageId);
  if (blockers.length > 0) {
    errors.push(makeIssue('UPSTREAM_NOT_LOCKED', `stages.${stageId}`,
      `阶段 ${stageId}（${contract.label}）不得锁定：上游未锁定 `
      + blockers.map((b) => `${b.stageId}=${b.status}`).join('、')
      + '（禁跳阶、禁消费未锁定上游）',
      { stageId, blockers }));
  }
  const missingArtifacts = contract.requiredArtifacts.filter((a) => !rec.artifacts.includes(a));
  if (missingArtifacts.length > 0) {
    errors.push(makeIssue('MISSING_ARTIFACTS', `stages.${stageId}.artifacts`,
      `阶段 ${stageId} 产出不齐，缺 ${missingArtifacts.join('、')}（进入条件：${contract.entryCondition}）`,
      { stageId, missingArtifacts }));
  }
  const checklist = checklistState(rec, contract);
  if (!checklist.ok) {
    errors.push(makeIssue('CHECKLIST_INCOMPLETE', `stages.${stageId}.checks`,
      checklist.declared
        ? `阶段 ${stageId} 校验清单未全 PASS：${checklist.notPass.join('、')}`
        : `阶段 ${stageId} 未声明校验清单结果（checks 逐项 PASS 或 checklistPassed=true），不得锁定`,
      { stageId, notPass: checklist.notPass }));
  }
  if (rec.failureFlags.length > 0) {
    errors.push(makeIssue('FAILURE_FLAGS_PRESENT', `stages.${stageId}.failureFlags`,
      `阶段 ${stageId} failure_flags 非空（${rec.failureFlags.join('、')}），只能修产出消除，不得手工清空后锁定`,
      { stageId, failureFlags: [...rec.failureFlags] }));
  }
  return blockers;
}

function pipelineResult(state, errors, warnings, extra = {}) {
  const counts = { DRAFT: 0, LOCKED: 0, STALE: 0, ARCHIVED: 0 };
  for (const id of STAGE_IDS) counts[state.stages[id].status] += 1;
  const result = {
    schemaVersion: FIELD_P2_STATE_LEDGER_SCHEMA_VERSION,
    ok: errors.length === 0,
    errors,
    warnings,
    state: deepFreeze(clone(state)),
    summary: {
      errorCount: errors.length,
      warningCount: warnings.length,
      stageCounts: counts,
      lockedStages: STAGE_IDS.filter((id) => state.stages[id].status === 'LOCKED'),
      staleStages: STAGE_IDS.filter((id) => state.stages[id].status === 'STALE'),
    },
    ...extra,
  };
  result.report = formatPipelineReport(result);
  return deepFreeze(result);
}

function pushHistory(state, entry) {
  state.history = [...(state.history || []), entry];
}

/** 阶段进入条件判定：全部上游 LOCKED/ARCHIVED 才可进入。 */
export function canEnterStage(input, stageIdRaw) {
  const errors = [];
  const warnings = [];
  const state = normalizePipelineState(input, errors, warnings);
  const stageId = normalizeIdKey(stageIdRaw);
  if (!STAGE_ORDER.has(stageId)) {
    errors.push(makeIssue('UNKNOWN_STAGE', 'stageId', `未知阶段 ${JSON.stringify(stageIdRaw)}`));
    return pipelineResult(state, errors, warnings, { stageId: stageIdRaw, canEnter: false, blockers: [] });
  }
  const blockers = upstreamBlockers(state, stageId);
  return pipelineResult(state, errors, warnings, {
    stageId,
    canEnter: blockers.length === 0,
    entryCondition: STAGE_CONTRACTS[stageId].entryCondition,
    blockers,
  });
}

/**
 * 静态审计整条链：锁定态一致性、上游版本锚点是否已漂移但未标 STALE、
 * 带 failure_flags 锁定等。STALE 本身不是 error（是待复核信号，进 summary）。
 */
export function validatePipelineState(input) {
  const errors = [];
  const warnings = [];
  const state = normalizePipelineState(input, errors, warnings);
  for (const stageId of STAGE_IDS) {
    const rec = state.stages[stageId];
    const contract = STAGE_CONTRACTS[stageId];
    if (rec.status === 'LOCKED') {
      const blockers = upstreamBlockers(state, stageId);
      if (blockers.length > 0) {
        errors.push(makeIssue('UPSTREAM_NOT_LOCKED', `stages.${stageId}`,
          `阶段 ${stageId} 已锁定但上游未锁定：${blockers.map((b) => `${b.stageId}=${b.status}`).join('、')}`,
          { stageId, blockers }));
      }
      if (isPlainObject(rec.upstreamSnapshot)) {
        for (const upId of contract.requires) {
          const snap = rec.upstreamSnapshot[upId];
          if (!isPlainObject(snap)) continue;
          const up = state.stages[upId];
          const revisionDrift = Number.isInteger(snap.revision) && snap.revision !== up.revision;
          const hashDrift = cleanStr(snap.contentHash) && cleanStr(up.contentHash)
            && cleanStr(snap.contentHash) !== cleanStr(up.contentHash);
          if (revisionDrift || hashDrift) {
            errors.push(makeIssue('STALE_NOT_PROPAGATED', `stages.${stageId}.upstreamSnapshot.${upId}`,
              `阶段 ${stageId} 锁定锚点与上游 ${upId} 当前版本不一致（锚点 rev=${snap.revision ?? '?'}，当前 rev=${up.revision}），应已传播 STALE 却仍为 LOCKED`,
              { stageId, upstreamStageId: upId }));
          }
        }
      }
      if (rec.failureFlags.length > 0) {
        errors.push(makeIssue('FAILURE_FLAGS_PRESENT', `stages.${stageId}.failureFlags`,
          `阶段 ${stageId} 带 failure_flags（${rec.failureFlags.join('、')}）处于 LOCKED`,
          { stageId, failureFlags: [...rec.failureFlags] }));
      }
      const checklist = checklistState(rec, contract);
      if (checklist.declared && !checklist.ok) {
        errors.push(makeIssue('CHECKLIST_INCOMPLETE', `stages.${stageId}.checks`,
          `阶段 ${stageId} 校验清单未全 PASS（${checklist.notPass.join('、')}）却处于 LOCKED`,
          { stageId, notPass: checklist.notPass }));
      }
    }
    if (rec.status === 'STALE' && rec.staleReasons.length === 0) {
      warnings.push(makeIssue('STALE_NOT_PROPAGATED', `stages.${stageId}.staleReasons`,
        `阶段 ${stageId} 为 STALE 但无 staleReasons 记录，复核时无从追溯根因`, { stageId }));
    }
  }
  return pipelineResult(state, errors, warnings);
}

/**
 * STALE 传播器：变更阶段的全部下游全量扫描（不因中间 DRAFT 断层停止）。
 * LOCKED→STALE；已 STALE 追加根因；DRAFT 保持只列清单；ARCHIVED 不改只警。
 * 直接修改传入的内部 state 克隆，返回受影响清单。
 */
function propagateStaleInternal(state, changedStageId, reason, warnings) {
  const affectedStages = [];
  const changed = state.stages[changedStageId];
  const skippedDraft = [];
  const skippedArchived = [];
  for (const stageId of STAGE_IDS) {
    if (STAGE_ORDER.get(stageId) <= STAGE_ORDER.get(changedStageId)) continue;
    const rec = state.stages[stageId];
    if (rec.status === 'LOCKED') {
      rec.status = 'STALE';
      rec.staleReasons = [...rec.staleReasons, reason];
      affectedStages.push({ stageId, from: 'LOCKED', to: 'STALE', action: 'MARKED_STALE' });
    } else if (rec.status === 'STALE') {
      const dup = rec.staleReasons.some((r) => isPlainObject(r)
        && r.sourceStage === reason.sourceStage && r.toRevision === reason.toRevision);
      if (!dup) rec.staleReasons = [...rec.staleReasons, reason];
      affectedStages.push({ stageId, from: 'STALE', to: 'STALE', action: 'ALREADY_STALE' });
    } else if (rec.status === 'DRAFT') {
      rec.upstreamSnapshot = null;
      skippedDraft.push(stageId);
      affectedStages.push({ stageId, from: 'DRAFT', to: 'DRAFT', action: 'SKIPPED_DRAFT' });
    } else if (rec.status === 'ARCHIVED') {
      skippedArchived.push(stageId);
      affectedStages.push({ stageId, from: 'ARCHIVED', to: 'ARCHIVED', action: 'SKIPPED_ARCHIVED' });
    }
  }
  if (skippedDraft.length > 0) {
    warnings.push(makeIssue('STALE_SKIPPED_DRAFT', 'stages',
      `上游 ${changedStageId} 已变更（rev=${changed.revision}），下游草稿 ${skippedDraft.join('、')} 未锁定不标 STALE，但须按新上游刷新引用`,
      { stageIds: skippedDraft }));
  }
  if (skippedArchived.length > 0) {
    warnings.push(makeIssue('STALE_SKIPPED_ARCHIVED', 'stages',
      `上游 ${changedStageId} 已变更，下游归档 ${skippedArchived.join('、')} 不可改动，历史封存版与最新上游已分叉，新版须另起 revision`,
      { stageIds: skippedArchived }));
  }
  return affectedStages;
}

/**
 * 阶段内容变更（上游变更入口）。判定实质变更：hash 相同且无产出/校验
 * 变化 = no-op 不传播；hash 不同即使 revision 未递增也判变更；
 * revision 回退 error。LOCKED 阶段被改默认退回 DRAFT 待重锁
 * （opts.keepLocked=true 且锁定前置仍满足时保持 LOCKED 换版）；
 * 下游已锁阶段一律传播 STALE 并列受影响清单。ARCHIVED 不可改。
 */
export function updateStageContent(input, stageIdRaw, patch = {}, opts = {}) {
  const errors = [];
  const warnings = [];
  const state = normalizePipelineState(input, errors, warnings);
  const stageId = normalizeIdKey(stageIdRaw);
  if (!STAGE_ORDER.has(stageId)) {
    errors.push(makeIssue('UNKNOWN_STAGE', 'stageId', `未知阶段 ${JSON.stringify(stageIdRaw)}`));
    return pipelineResult(state, errors, warnings, { changed: false, affectedStages: [] });
  }
  const rec = state.stages[stageId];
  if (rec.status === 'ARCHIVED') {
    errors.push(makeIssue('ARCHIVED_IMMUTABLE', `stages.${stageId}`,
      `阶段 ${stageId} 已归档封存，不可修改；新版须另起 revision`, { stageId }));
    return pipelineResult(state, errors, warnings, { changed: false, affectedStages: [] });
  }
  const p = isPlainObject(patch) ? patch : {};
  const newHash = cleanStr(p.contentHash || p.hash);
  const newRevision = Number.isInteger(p.revision) ? p.revision : null;
  if (newRevision !== null && newRevision < rec.revision) {
    errors.push(makeIssue('REVISION_REGRESSION', `stages.${stageId}.revision`,
      `阶段 ${stageId} revision 回退：当前 ${rec.revision}，收到 ${newRevision}`, { stageId }));
    return pipelineResult(state, errors, warnings, { changed: false, affectedStages: [] });
  }
  const artifactsChanged = Array.isArray(p.artifacts)
    && JSON.stringify([...p.artifacts.map(cleanStr).filter(Boolean)].sort())
      !== JSON.stringify([...rec.artifacts].sort());
  const checksChanged = (isPlainObject(p.checks) && Object.keys(p.checks).length > 0)
    || p.checklistPassed !== undefined
    || (Array.isArray(p.failureFlags)
      && JSON.stringify(p.failureFlags.map(cleanStr).filter(Boolean)) !== JSON.stringify(rec.failureFlags));
  const hashSame = newHash !== '' && rec.contentHash !== '' && newHash === rec.contentHash;
  const revisionBumped = newRevision !== null && newRevision > rec.revision;
  const changed = artifactsChanged || checksChanged || revisionBumped
    || (newHash !== '' && !hashSame)
    || (newHash === '' && newRevision === null && !artifactsChanged && !checksChanged
      && (cleanStr(p.note) !== '' || opts.assumeChanged === true));
  if (!changed) {
    warnings.push(makeIssue('NO_OP_CHANGE', `stages.${stageId}`,
      `阶段 ${stageId} 无实质变更（hash 未变），不递增 revision、不传播 STALE`, { stageId }));
    return pipelineResult(state, errors, warnings, { changed: false, affectedStages: [] });
  }
  const fromStatus = rec.status;
  const fromRevision = rec.revision;
  let next = applyPatchToRecord(rec, p);
  next.revision = revisionBumped ? newRevision : rec.revision + 1;
  if (cleanStr(opts.at)) next.updatedAt = cleanStr(opts.at);
  state.stages[stageId] = next;

  let keptLocked = false;
  if (fromStatus === 'LOCKED' && opts.keepLocked === true) {
    const lockErrors = [];
    checkLockPreconditions(state, stageId, next, lockErrors);
    if (lockErrors.length === 0) {
      next.status = 'LOCKED';
      next.lockedRevision = next.revision;
      next.lockedHash = next.contentHash || null;
      next.upstreamSnapshot = snapshotUpstream(state, stageId);
      keptLocked = true;
    } else {
      errors.push(...lockErrors);
      next.status = 'DRAFT';
    }
  } else if (fromStatus === 'LOCKED') {
    next.status = 'DRAFT';
    next.upstreamSnapshot = null;
  }
  // STALE 阶段被改仍是 STALE（须复核）；DRAFT 保持 DRAFT。
  const reason = {
    sourceStage: stageId,
    fromRevision,
    toRevision: next.revision,
    reason: cleanStr(p.note) || cleanStr(opts.reason) || `上游 ${stageId} 内容变更`,
    at: cleanStr(opts.at) || cleanStr(p.at) || null,
  };
  const affectedStages = propagateStaleInternal(state, stageId, reason, warnings);
  pushHistory(state, {
    action: 'UPDATE', stageId, fromStatus, toStatus: next.status,
    revision: next.revision, affectedStages: affectedStages.map((a) => a.stageId),
    at: reason.at,
  });
  return pipelineResult(state, errors, warnings, { changed: true, keptLocked, affectedStages });
}

/** markUpstreamChanged：updateStageContent 的语义别名（锁定输入变更入口）。 */
export const markUpstreamChanged = updateStageContent;

/** 锁定阶段：仅 DRAFT→LOCKED；STALE 必须走 revalidateStage。 */
export function lockStage(input, stageIdRaw, ctx = {}) {
  const errors = [];
  const warnings = [];
  const state = normalizePipelineState(input, errors, warnings);
  const stageId = normalizeIdKey(stageIdRaw);
  if (!STAGE_ORDER.has(stageId)) {
    errors.push(makeIssue('UNKNOWN_STAGE', 'stageId', `未知阶段 ${JSON.stringify(stageIdRaw)}`));
    return pipelineResult(state, errors, warnings, { affectedStages: [] });
  }
  const rec = applyPatchToRecord(state.stages[stageId], ctx);
  state.stages[stageId] = rec;
  if (rec.status === 'ARCHIVED') {
    errors.push(makeIssue('ARCHIVED_IMMUTABLE', `stages.${stageId}`,
      `阶段 ${stageId} 已归档，不可再锁定`, { stageId }));
  } else if (rec.status === 'STALE') {
    errors.push(makeIssue('STALE_REQUIRES_REVALIDATION', `stages.${stageId}`,
      `阶段 ${stageId} 为 STALE，必须先 revalidateStage 复核（对最新上游重验）才能重新锁定，禁直接改回 LOCKED`,
      { stageId, staleReasons: clone(rec.staleReasons) }));
  } else if (rec.status === 'LOCKED') {
    warnings.push(makeIssue('NO_OP_CHANGE', `stages.${stageId}`,
      `阶段 ${stageId} 已是 LOCKED，重复锁定为 no-op`, { stageId }));
  } else {
    checkLockPreconditions(state, stageId, rec, errors);
    if (errors.length === 0) {
      rec.status = 'LOCKED';
      rec.lockedRevision = rec.revision;
      rec.lockedHash = rec.contentHash || null;
      rec.upstreamSnapshot = snapshotUpstream(state, stageId);
      rec.staleReasons = [];
      if (cleanStr(ctx.at)) rec.updatedAt = cleanStr(ctx.at);
      pushHistory(state, {
        action: 'LOCK', stageId, fromStatus: 'DRAFT', toStatus: 'LOCKED',
        revision: rec.revision, affectedStages: [], at: cleanStr(ctx.at) || null,
      });
    }
  }
  return pipelineResult(state, errors, warnings, { affectedStages: [] });
}

/** 解锁/退回重做：LOCKED→DRAFT（下游传播 STALE）、STALE→DRAFT。 */
export function unlockStage(input, stageIdRaw, ctx = {}) {
  const errors = [];
  const warnings = [];
  const state = normalizePipelineState(input, errors, warnings);
  const stageId = normalizeIdKey(stageIdRaw);
  if (!STAGE_ORDER.has(stageId)) {
    errors.push(makeIssue('UNKNOWN_STAGE', 'stageId', `未知阶段 ${JSON.stringify(stageIdRaw)}`));
    return pipelineResult(state, errors, warnings, { affectedStages: [] });
  }
  const rec = state.stages[stageId];
  let affectedStages = [];
  if (rec.status === 'ARCHIVED') {
    errors.push(makeIssue('ARCHIVED_IMMUTABLE', `stages.${stageId}`,
      `阶段 ${stageId} 已归档，不可解锁`, { stageId }));
  } else if (rec.status === 'DRAFT') {
    errors.push(makeIssue('INVALID_TRANSITION', `stages.${stageId}`,
      `阶段 ${stageId} 已是 DRAFT，不能再解锁`, { stageId, from: 'DRAFT', to: 'DRAFT' }));
  } else {
    const fromStatus = rec.status;
    rec.status = 'DRAFT';
    rec.upstreamSnapshot = null;
    if (fromStatus === 'STALE') rec.staleReasons = [];
    if (cleanStr(ctx.at)) rec.updatedAt = cleanStr(ctx.at);
    if (fromStatus === 'LOCKED') {
      affectedStages = propagateStaleInternal(state, stageId, {
        sourceStage: stageId,
        fromRevision: rec.revision,
        toRevision: rec.revision,
        reason: cleanStr(ctx.reason) || `上游 ${stageId} 解锁退回`,
        at: cleanStr(ctx.at) || null,
      }, warnings);
    }
    pushHistory(state, {
      action: 'UNLOCK', stageId, fromStatus, toStatus: 'DRAFT',
      revision: rec.revision, affectedStages: affectedStages.map((a) => a.stageId),
      at: cleanStr(ctx.at) || null,
    });
  }
  return pipelineResult(state, errors, warnings, { affectedStages });
}

/**
 * STALE 复核并重新锁定：仅 STALE 可复核；全部上游须已锁定，
 * 产出/校验清单/failure_flags 须重新满足；刷新上游版本锚点。
 * 只解本阶，下游 STALE 须自上而下逐阶复核。
 */
export function revalidateStage(input, stageIdRaw, ctx = {}) {
  const errors = [];
  const warnings = [];
  const state = normalizePipelineState(input, errors, warnings);
  const stageId = normalizeIdKey(stageIdRaw);
  if (!STAGE_ORDER.has(stageId)) {
    errors.push(makeIssue('UNKNOWN_STAGE', 'stageId', `未知阶段 ${JSON.stringify(stageIdRaw)}`));
    return pipelineResult(state, errors, warnings, { affectedStages: [] });
  }
  const rec = applyPatchToRecord(state.stages[stageId], ctx);
  state.stages[stageId] = rec;
  if (rec.status === 'ARCHIVED') {
    errors.push(makeIssue('ARCHIVED_IMMUTABLE', `stages.${stageId}`,
      `阶段 ${stageId} 已归档，不可复核`, { stageId }));
  } else if (rec.status === 'LOCKED') {
    warnings.push(makeIssue('NO_OP_CHANGE', `stages.${stageId}`,
      `阶段 ${stageId} 已是 LOCKED，无需复核（幂等 no-op）`, { stageId }));
  } else if (rec.status === 'DRAFT') {
    errors.push(makeIssue('INVALID_TRANSITION', `stages.${stageId}`,
      `阶段 ${stageId} 为 DRAFT，应走 lockStage 正常锁定，revalidate 只处理 STALE`,
      { stageId, from: 'DRAFT', to: 'LOCKED' }));
  } else {
    checkLockPreconditions(state, stageId, rec, errors);
    if (errors.length === 0) {
      rec.status = 'LOCKED';
      rec.lockedRevision = rec.revision;
      rec.lockedHash = rec.contentHash || null;
      rec.upstreamSnapshot = snapshotUpstream(state, stageId);
      rec.staleReasons = [];
      if (cleanStr(ctx.at)) rec.updatedAt = cleanStr(ctx.at);
      pushHistory(state, {
        action: 'REVALIDATE', stageId, fromStatus: 'STALE', toStatus: 'LOCKED',
        revision: rec.revision, affectedStages: [], at: cleanStr(ctx.at) || null,
      });
    }
  }
  return pipelineResult(state, errors, warnings, { affectedStages: [] });
}

/** 归档封存：仅 LOCKED→ARCHIVED，封存后不可改。 */
export function archiveStage(input, stageIdRaw, ctx = {}) {
  const errors = [];
  const warnings = [];
  const state = normalizePipelineState(input, errors, warnings);
  const stageId = normalizeIdKey(stageIdRaw);
  if (!STAGE_ORDER.has(stageId)) {
    errors.push(makeIssue('UNKNOWN_STAGE', 'stageId', `未知阶段 ${JSON.stringify(stageIdRaw)}`));
    return pipelineResult(state, errors, warnings, { affectedStages: [] });
  }
  const rec = state.stages[stageId];
  if (rec.status === 'ARCHIVED') {
    errors.push(makeIssue('ARCHIVED_IMMUTABLE', `stages.${stageId}`,
      `阶段 ${stageId} 已归档，不可重复归档`, { stageId }));
  } else if (rec.status !== 'LOCKED') {
    errors.push(makeIssue('INVALID_TRANSITION', `stages.${stageId}`,
      `阶段 ${stageId} 为 ${rec.status}，只有 LOCKED 封存定版才能归档（草稿废弃不走归档）`,
      { stageId, from: rec.status, to: 'ARCHIVED' }));
  } else {
    rec.status = 'ARCHIVED';
    rec.archivedAt = cleanStr(ctx.at) || rec.archivedAt;
    pushHistory(state, {
      action: 'ARCHIVE', stageId, fromStatus: 'LOCKED', toStatus: 'ARCHIVED',
      revision: rec.revision, affectedStages: [], at: cleanStr(ctx.at) || null,
    });
  }
  return pipelineResult(state, errors, warnings, { affectedStages: [] });
}

/**
 * 通用跃迁入口：按 STAGE_TRANSITIONS 分发到 lock/unlock/revalidate/archive。
 * LOCKED→STALE 不可直达（只能由上游变更传播）；STALE→LOCKED 须
 * ctx.revalidated === true 并走复核逻辑。
 */
export function transitionStage(input, stageIdRaw, targetStatusRaw, ctx = {}) {
  const target = cleanStr(targetStatusRaw).toUpperCase();
  const stageId = normalizeIdKey(stageIdRaw);
  const errors = [];
  const warnings = [];
  const state = normalizePipelineState(input, errors, warnings);
  if (!STAGE_ORDER.has(stageId)) {
    errors.push(makeIssue('UNKNOWN_STAGE', 'stageId', `未知阶段 ${JSON.stringify(stageIdRaw)}`));
    return pipelineResult(state, errors, warnings, { affectedStages: [] });
  }
  if (!STAGE_STATUSES.includes(target)) {
    errors.push(makeIssue('INVALID_STATUS', 'targetStatus',
      `目标状态 ${JSON.stringify(targetStatusRaw)} 非法，只允许 ${STAGE_STATUSES.join('/')}`));
    return pipelineResult(state, errors, warnings, { affectedStages: [] });
  }
  const from = state.stages[stageId].status;
  if (from === 'ARCHIVED') {
    errors.push(makeIssue('ARCHIVED_IMMUTABLE', `stages.${stageId}`,
      `阶段 ${stageId} 已归档封存，不可跃迁到 ${target}`, { stageId, from, to: target }));
    return pipelineResult(state, errors, warnings, { affectedStages: [] });
  }
  if (from === target) {
    warnings.push(makeIssue('NO_OP_CHANGE', `stages.${stageId}`,
      `阶段 ${stageId} 已是 ${target}，no-op`, { stageId }));
    return pipelineResult(state, errors, warnings, { affectedStages: [] });
  }
  if (from === 'DRAFT' && target === 'LOCKED') return lockStage(input, stageId, ctx);
  if ((from === 'LOCKED' || from === 'STALE') && target === 'DRAFT') return unlockStage(input, stageId, ctx);
  if (from === 'LOCKED' && target === 'ARCHIVED') return archiveStage(input, stageId, ctx);
  if (from === 'STALE' && target === 'LOCKED') {
    if (ctx.revalidated === true) return revalidateStage(input, stageId, ctx);
    errors.push(makeIssue('STALE_REQUIRES_REVALIDATION', `stages.${stageId}`,
      `阶段 ${stageId} 为 STALE，跃迁到 LOCKED 必须经 revalidateStage 复核（或 ctx.revalidated=true）`,
      { stageId, from, to: target }));
    return pipelineResult(state, errors, warnings, { affectedStages: [] });
  }
  errors.push(makeIssue('INVALID_TRANSITION', `stages.${stageId}`,
    `阶段 ${stageId} 不允许 ${from} → ${target}`
    + (target === 'STALE' ? '（STALE 只能由上游变更传播产生）' : ''),
    { stageId, from, to: target }));
  return pipelineResult(state, errors, warnings, { affectedStages: [] });
}

export function formatPipelineReport(result) {
  if (!isPlainObject(result)) return '无六阶段状态机结果';
  const lines = ['六阶段状态机报告（SOURCE→IP→BIBLE→EPISODE_PLAN→SCRIPT→STORYBOARD）'];
  const counts = result.summary?.stageCounts;
  if (counts) {
    lines.push(`阶段分布：LOCKED ${counts.LOCKED} / DRAFT ${counts.DRAFT} / STALE ${counts.STALE} / ARCHIVED ${counts.ARCHIVED}`);
  }
  if (Array.isArray(result.affectedStages) && result.affectedStages.length > 0) {
    lines.push('受影响下游：' + result.affectedStages
      .map((a) => `${a.stageId} ${a.from}→${a.to}（${a.action}）`).join('；'));
  }
  for (const e of result.errors || []) lines.push(`[error:${e.code}] ${e.message}`);
  for (const w of result.warnings || []) lines.push(`[warning:${w.code}] ${w.message}`);
  lines.push(result.ok ? '结论：通过' : `结论：拦截（${(result.errors || []).length} 个 error）`);
  return lines.join('\n');
}

// ---------------------------------------------------------- 批次合同/账本

function firstDefined(obj, keys) {
  for (const k of keys) if (obj[k] !== undefined) return obj[k];
  return undefined;
}

function normalizeHookDebt(raw, path, errors) {
  if (!isPlainObject(raw)) {
    errors.push(makeIssue('HOOK_DEBT_INVALID', path, '钩子债务必须是对象'));
    return null;
  }
  const id = cleanStr(firstDefined(raw, ['id', 'hookId']));
  const plantedEpisode = parseEpisodeNumber(firstDefined(raw, ['plantedEpisode', 'plantedAt', 'planted']));
  const dueRaw = firstDefined(raw, ['dueEpisode', 'dueAt', 'due', 'payoffEpisode']);
  const dueEpisode = parseEpisodeNumber(dueRaw);
  const promise = cleanStr(firstDefined(raw, ['promise', 'waitingQuestion', 'question']));
  const status = cleanStr(raw.status).toUpperCase() || 'OPEN';
  const debt = {
    id,
    idKey: normalizeIdKey(id),
    plantedEpisode,
    dueEpisode,
    promise,
    status,
    resolvedEpisode: parseEpisodeNumber(firstDefined(raw, ['resolvedEpisode', 'paidEpisode'])),
    lastRemindedEpisode: parseEpisodeNumber(raw.lastRemindedEpisode),
    extensionReason: cleanStr(firstDefined(raw, ['extensionReason', 'reason'])),
    selfClosed: raw.selfClosed === true,
  };
  if (!id) {
    errors.push(makeIssue('HOOK_DEBT_INVALID', `${path}.id`, '钩子债务缺 id（跨批唯一，禁重新编号）'));
  }
  if (plantedEpisode === null) {
    errors.push(makeIssue('INVALID_EPISODE_NUMBER', `${path}.plantedEpisode`,
      `钩子 ${id || '?'} 埋设集非法：${JSON.stringify(firstDefined(raw, ['plantedEpisode', 'plantedAt', 'planted']))}`,
      { hookId: id }));
  }
  if (dueEpisode === null && !debt.selfClosed) {
    errors.push(makeIssue('INVALID_EPISODE_NUMBER', `${path}.dueEpisode`,
      `钩子 ${id || '?'} 到期集非法：${JSON.stringify(dueRaw)}（终局自闭合须 selfClosed=true）`,
      { hookId: id }));
  }
  if (plantedEpisode !== null && dueEpisode !== null && dueEpisode < plantedEpisode) {
    errors.push(makeIssue('HOOK_DUE_BEFORE_PLANTED', `${path}.dueEpisode`,
      `钩子 ${id} 到期集 ${dueEpisode} 早于埋设集 ${plantedEpisode}`, { hookId: id }));
  }
  if (isPlaceholderText(promise)) {
    errors.push(makeIssue('HOOK_DEBT_INVALID', `${path}.promise`,
      `钩子 ${id || '?'} 缺承诺/等待问题（占位词按缺失处理）`, { hookId: id }));
  }
  if (!HOOK_DEBT_STATUSES.includes(status)) {
    errors.push(makeIssue('HOOK_DEBT_INVALID', `${path}.status`,
      `钩子 ${id || '?'} 状态 ${JSON.stringify(raw.status)} 非法，只允许 ${HOOK_DEBT_STATUSES.join('/')}`,
      { hookId: id }));
  }
  if (status === 'BROKEN') {
    errors.push(makeIssue('HOOK_DEBT_BROKEN', `${path}.status`,
      `钩子 ${id} 状态 BROKEN（到期未兑现/承接断裂），锁定与结转前必须修复`, { hookId: id }));
  }
  return debt;
}

function normalizeResolution(raw, path, errors) {
  if (typeof raw === 'string') {
    return { id: cleanStr(raw), idKey: normalizeIdKey(raw), episode: null, resolution: 'PAID' };
  }
  if (!isPlainObject(raw)) {
    errors.push(makeIssue('HOOK_DEBT_INVALID', path, '钩子回收记录必须是 id 字符串或对象'));
    return null;
  }
  const id = cleanStr(firstDefined(raw, ['id', 'hookId']));
  const episodeRaw = firstDefined(raw, ['episode', 'resolvedEpisode', 'paidEpisode']);
  const episode = episodeRaw === undefined ? null : parseEpisodeNumber(episodeRaw);
  if (!id) errors.push(makeIssue('HOOK_DEBT_INVALID', `${path}.id`, '钩子回收记录缺 id'));
  if (episodeRaw !== undefined && episode === null) {
    errors.push(makeIssue('INVALID_EPISODE_NUMBER', `${path}.episode`,
      `钩子 ${id || '?'} 回收集非法：${JSON.stringify(episodeRaw)}`, { hookId: id }));
  }
  const resolution = cleanStr(firstDefined(raw, ['resolution', 'status'])).toUpperCase() || 'PAID';
  return { id, idKey: normalizeIdKey(id), episode, resolution };
}

function normalizeBatch(raw, errors, warnings) {
  if (!isPlainObject(raw)) {
    errors.push(makeIssue('INVALID_INPUT', 'batch', '批次合同必须是对象'));
    return null;
  }
  const batchId = cleanStr(firstDefined(raw, ['batchId', 'id']));
  let episodeStart = parseEpisodeNumber(firstDefined(raw, ['episodeStart', 'from', 'startEpisode']));
  let episodeEnd = parseEpisodeNumber(firstDefined(raw, ['episodeEnd', 'to', 'endEpisode']));
  if ((episodeStart === null || episodeEnd === null) && Array.isArray(raw.episodes) && raw.episodes.length > 0) {
    const nums = raw.episodes.map(parseEpisodeNumber).filter((n) => n !== null);
    if (nums.length > 0) {
      episodeStart = episodeStart ?? Math.min(...nums);
      episodeEnd = episodeEnd ?? Math.max(...nums);
    }
  }
  const isFinalBatch = raw.isFinalBatch === true || raw.finalBatch === true;
  const entryState = firstDefined(raw, ['entryState', 'entry']);
  const exitState = firstDefined(raw, ['exitState', 'exit']);
  const changesRaw = firstDefined(raw, ['changes', 'changeLog']);
  const changes = Array.isArray(changesRaw) ? changesRaw : null;
  const debtsRaw = firstDefined(raw, ['hookDebts', 'debts']);
  const plantedRaw = firstDefined(raw, ['hookDebtsPlanted', 'plantedHooks']);
  const resolvedRaw = firstDefined(raw, ['resolvedHooks', 'hookDebtsResolved', 'resolutions']);
  const hookDebts = [];
  const plantedDebts = [];
  if (Array.isArray(debtsRaw)) {
    debtsRaw.forEach((d, i) => {
      const debt = normalizeHookDebt(d, `hookDebts[${i}]`, errors);
      if (debt) hookDebts.push(debt);
    });
  }
  if (Array.isArray(plantedRaw)) {
    plantedRaw.forEach((d, i) => {
      const debt = normalizeHookDebt(d, `hookDebtsPlanted[${i}]`, errors);
      if (debt) { plantedDebts.push(debt); hookDebts.push(debt); }
    });
  }
  const resolutions = [];
  if (Array.isArray(resolvedRaw)) {
    resolvedRaw.forEach((r, i) => {
      const res = normalizeResolution(r, `resolvedHooks[${i}]`, errors);
      if (res) resolutions.push(res);
    });
  }
  const nextBatchFirstAction = cleanStr(firstDefined(raw, ['nextBatchFirstAction', 'nextFirstAction']));
  const batch = {
    batchId,
    episodeStart,
    episodeEnd,
    isFinalBatch,
    entryState: entryState === undefined ? undefined : clone(entryState),
    exitState: exitState === undefined ? undefined : clone(exitState),
    changes: changes === null ? null : clone(changes),
    hookDebts,
    plantedDebts,
    resolutions,
    nextBatchFirstAction,
    lastEpisodeTail: isPlainObject(raw.lastEpisodeTail) ? clone(raw.lastEpisodeTail) : null,
    hasHookDebtField: debtsRaw !== undefined || plantedRaw !== undefined,
  };

  if (!batchId) {
    errors.push(makeIssue('MISSING_BATCH_FIELD', 'batchId', '批次合同缺 batchId'));
  }
  if (episodeStart === null || episodeEnd === null || episodeEnd < episodeStart) {
    errors.push(makeIssue('INVALID_EPISODE_RANGE', 'episodeStart/episodeEnd',
      `批次 ${batchId || '?'} 集数范围非法：${JSON.stringify(episodeStart)}–${JSON.stringify(episodeEnd)}`,
      { batchId }));
  } else if (episodeEnd - episodeStart + 1 > 8) {
    warnings.push(makeIssue('BATCH_SIZE_LARGE', 'episodeStart/episodeEnd',
      `批次 ${batchId} 共 ${episodeEnd - episodeStart + 1} 集，超过推荐每批 3–8 集，连续性风险上升`,
      { batchId }));
  }
  if (entryState === undefined || entryState === null
    || (typeof entryState === 'string' && isPlaceholderText(entryState))) {
    errors.push(makeIssue('MISSING_BATCH_FIELD', 'entryState',
      `批次 ${batchId || '?'} 缺入口状态（必填：人物/关系/道具/时间/秘密等连续性维度）`, { batchId }));
  }
  if (exitState === undefined || exitState === null
    || (typeof exitState === 'string' && isPlaceholderText(exitState))) {
    errors.push(makeIssue('MISSING_BATCH_FIELD', 'exitState',
      `批次 ${batchId || '?'} 缺出口状态（必填，下批入口以此为准）`, { batchId }));
  }
  if (changes === null) {
    errors.push(makeIssue('MISSING_BATCH_FIELD', 'changes',
      `批次 ${batchId || '?'} 缺变化清单（必填字段，入口→变化→出口）`, { batchId }));
  } else if (changes.length === 0) {
    warnings.push(makeIssue('EMPTY_CHANGES', 'changes',
      `批次 ${batchId} 变化清单为空：本批若真无状态变化须确认，否则出口状态无从追溯`, { batchId }));
  }
  if (!batch.hasHookDebtField) {
    errors.push(makeIssue('MISSING_BATCH_FIELD', 'hookDebts',
      `批次 ${batchId || '?'} 缺钩子债务字段（必填，可为空数组但须显式声明）`, { batchId }));
  } else if (hookDebts.length === 0 && resolutions.length === 0 && !isFinalBatch) {
    warnings.push(makeIssue('NO_HOOK_DEBTS', 'hookDebts',
      `批次 ${batchId} 无任何钩子债务：长剧应保留未结钩子承接下批，确认非漏登`, { batchId }));
  }
  if (isPlaceholderText(nextBatchFirstAction, { allowNotApplicable: isFinalBatch }) && !isFinalBatch) {
    warnings.push(makeIssue('MISSING_NEXT_BATCH_FIRST_ACTION', 'nextBatchFirstAction',
      `批次 ${batchId || '?'} 缺下批第一动作（占位词按缺失处理；终局批请标 isFinalBatch=true）`,
      { batchId }));
  }
  // 批内重复 id / 重复回收
  const seenDebt = new Map();
  for (const debt of hookDebts) {
    if (!debt.idKey) continue;
    if (seenDebt.has(debt.idKey)) {
      errors.push(makeIssue('HOOK_DEBT_DUPLICATE_ID', 'hookDebts',
        `钩子债务 id ${debt.id} 在本批重复出现（跨批账本唯一，禁重新编号）`, { hookId: debt.id }));
    } else {
      seenDebt.set(debt.idKey, debt);
    }
  }
  const seenRes = new Set();
  for (const res of resolutions) {
    if (!res.idKey) continue;
    if (seenRes.has(res.idKey)) {
      errors.push(makeIssue('HOOK_DEBT_DUPLICATE_ID', 'resolvedHooks',
        `钩子 ${res.id} 在本批被重复回收`, { hookId: res.id }));
    }
    seenRes.add(res.idKey);
  }
  for (const debt of plantedDebts) {
    if (episodeStart !== null && episodeEnd !== null && debt.plantedEpisode !== null
      && (debt.plantedEpisode < episodeStart || debt.plantedEpisode > episodeEnd)) {
      warnings.push(makeIssue('HOOK_PLANTED_OUTSIDE_BATCH', 'hookDebtsPlanted',
        `钩子 ${debt.id} 声明为本批新埋设但埋设集 ${debt.plantedEpisode} 不在本批 ${episodeStart}–${episodeEnd} 内，历史钩子应走账本结转`,
        { hookId: debt.id }));
    }
  }
  return batch;
}

function batchResult(batch, errors, warnings, extra = {}) {
  const result = {
    schemaVersion: FIELD_P2_STATE_LEDGER_SCHEMA_VERSION,
    ok: errors.length === 0,
    errors,
    warnings,
    batch: batch ? {
      batchId: batch.batchId,
      episodeStart: batch.episodeStart,
      episodeEnd: batch.episodeEnd,
      isFinalBatch: batch.isFinalBatch,
      hookDebtIds: batch.hookDebts.map((d) => d.id),
      resolvedHookIds: batch.resolutions.map((r) => r.id),
      nextBatchFirstAction: batch.nextBatchFirstAction,
    } : null,
    summary: {
      errorCount: errors.length,
      warningCount: warnings.length,
      hookDebtCount: batch ? batch.hookDebts.length : 0,
      resolvedCount: batch ? batch.resolutions.length : 0,
    },
    ...extra,
  };
  result.report = formatBatchReport(result);
  return deepFreeze(result);
}

/**
 * 单批静态合同校验：必填项、集数范围、债务字段/重复 id、
 * 本批到期未收（due ≤ 本批末集且未回收；PARTIAL 显式顺延到期集
 * 并附理由时降 warning）、同批埋设同批回收合法但回收集不得早于埋设集。
 */
export function validateBatchContract(rawBatch, opts = {}) {
  const errors = [];
  const warnings = [];
  const batch = normalizeBatch(rawBatch, errors, warnings);
  if (!batch) return batchResult(null, errors, warnings);
  const resolvedKeys = new Set(batch.resolutions.map((r) => r.idKey));
  const debtByKey = new Map(batch.hookDebts.filter((d) => d.idKey).map((d) => [d.idKey, d]));
  for (const res of batch.resolutions) {
    const debt = debtByKey.get(res.idKey);
    if (debt && res.episode !== null && debt.plantedEpisode !== null
      && res.episode < debt.plantedEpisode) {
      errors.push(makeIssue('HOOK_RESOLVED_BEFORE_PLANTED', 'resolvedHooks',
        `钩子 ${res.id} 回收集 ${res.episode} 早于埋设集 ${debt.plantedEpisode}`, { hookId: res.id }));
    }
  }
  const through = parseEpisodeNumber(opts.throughEpisode) ?? batch.episodeEnd;
  if (through !== null) {
    for (const debt of batch.hookDebts) {
      if (!['OPEN', 'PARTIAL'].includes(debt.status)) continue;
      if (resolvedKeys.has(debt.idKey)) continue;
      if (debt.dueEpisode !== null && debt.dueEpisode <= through) {
        if (debt.status === 'PARTIAL' && debt.extensionReason) {
          warnings.push(makeIssue('HOOK_PARTIAL_EXTENDED', 'hookDebts',
            `钩子 ${debt.id} 部分支付且附顺延理由（${debt.extensionReason}），到期集 ${debt.dueEpisode} 已过本批末集 ${through}，须在账本更新最终支付集`,
            { hookId: debt.id }));
        } else {
          errors.push(makeIssue('HOOK_DEBT_OVERDUE', 'hookDebts',
            `钩子 ${debt.id} 到期集 ${debt.dueEpisode} ≤ 本批末集 ${through} 却未回收（承诺：${debt.promise}）`,
            { hookId: debt.id, dueEpisode: debt.dueEpisode }));
        }
      }
      // 长线提醒拍：跨度 ≥5 集且连续 ≥8 集无提醒
      if (debt.plantedEpisode !== null && debt.dueEpisode !== null
        && debt.dueEpisode - debt.plantedEpisode >= 5) {
        const lastTouch = debt.lastRemindedEpisode ?? debt.plantedEpisode;
        if (through - lastTouch >= 8) {
          warnings.push(makeIssue('HOOK_REMINDER_OVERDUE', 'hookDebts',
            `长线钩子 ${debt.id} 自第 ${lastTouch} 集后连续 ${through - lastTouch} 集无提醒拍，观众易遗忘`,
            { hookId: debt.id }));
        }
      }
    }
  }
  return batchResult(batch, errors, warnings);
}

/** 新建空连续性账本。 */
export function createContinuityLedger(projectId = '') {
  return deepFreeze({
    schemaVersion: FIELD_P2_STATE_LEDGER_SCHEMA_VERSION,
    projectId: cleanStr(projectId),
    lastBatchId: null,
    lastEpisodeEnd: null,
    currentState: null,
    expectedFirstAction: '',
    activeHookDebts: [],
    resolvedHookDebts: [],
    seenHookIds: [],
    lastEpisodeTail: null,
    batchHistory: [],
  });
}

function normalizeLedger(raw, errors) {
  if (raw === null || raw === undefined) return null;
  if (!isPlainObject(raw)) {
    errors.push(makeIssue('INVALID_INPUT', 'ledger', '连续性账本必须是对象或 null（首批）'));
    return null;
  }
  const activeRaw = firstDefined(raw, ['activeHookDebts', 'hookDebts', 'openHookDebts']);
  const resolvedRaw = firstDefined(raw, ['resolvedHookDebts', 'paidHookDebts']);
  const active = [];
  const resolved = [];
  if (Array.isArray(activeRaw)) {
    activeRaw.forEach((d, i) => {
      const debt = normalizeHookDebt(d, `ledger.activeHookDebts[${i}]`, errors);
      if (debt) active.push(debt);
    });
  }
  if (Array.isArray(resolvedRaw)) {
    resolvedRaw.forEach((d, i) => {
      const debt = normalizeHookDebt(d, `ledger.resolvedHookDebts[${i}]`, errors);
      if (debt) resolved.push(debt);
    });
  }
  const seenHookIds = Array.isArray(raw.seenHookIds)
    ? raw.seenHookIds.map(cleanStr).filter(Boolean) : [];
  return {
    schemaVersion: cleanStr(raw.schemaVersion) || FIELD_P2_STATE_LEDGER_SCHEMA_VERSION,
    projectId: cleanStr(raw.projectId),
    lastBatchId: cleanStr(raw.lastBatchId) || null,
    lastEpisodeEnd: parseEpisodeNumber(raw.lastEpisodeEnd),
    currentState: firstDefined(raw, ['currentState', 'exitState']) ?? null,
    expectedFirstAction: cleanStr(firstDefined(raw, ['expectedFirstAction', 'nextBatchFirstAction'])),
    activeHookDebts: active,
    resolvedHookDebts: resolved,
    seenHookIds,
    lastEpisodeTail: isPlainObject(raw.lastEpisodeTail) ? clone(raw.lastEpisodeTail) : null,
    batchHistory: Array.isArray(raw.batchHistory) ? clone(raw.batchHistory) : [],
  };
}

function publicDebt(debt) {
  const out = {
    id: debt.id,
    plantedEpisode: debt.plantedEpisode,
    promise: debt.promise,
    dueEpisode: debt.dueEpisode,
    status: debt.status,
  };
  if (debt.resolvedEpisode !== null) out.resolvedEpisode = debt.resolvedEpisode;
  if (debt.lastRemindedEpisode !== null) out.lastRemindedEpisode = debt.lastRemindedEpisode;
  if (debt.extensionReason) out.extensionReason = debt.extensionReason;
  if (debt.selfClosed) out.selfClosed = true;
  return out;
}

function publicLedger(ledger) {
  return {
    schemaVersion: ledger.schemaVersion,
    projectId: ledger.projectId,
    lastBatchId: ledger.lastBatchId,
    lastEpisodeEnd: ledger.lastEpisodeEnd,
    currentState: clone(ledger.currentState),
    expectedFirstAction: ledger.expectedFirstAction,
    activeHookDebts: ledger.activeHookDebts.map(publicDebt),
    resolvedHookDebts: ledger.resolvedHookDebts.map(publicDebt),
    seenHookIds: [...ledger.seenHookIds],
    lastEpisodeTail: clone(ledger.lastEpisodeTail),
    batchHistory: clone(ledger.batchHistory),
  };
}

/**
 * 跨批校验：单批合同 + 对照上批账本（出口≠入口 drift、到期未收、
 * 凭空回收、已回收再回收、重复埋设、账本外历史债务、集数重叠/跳批）。
 * ledger 为 null 表示首批，只做静态合同与同批回收合法性。
 */
export function validateBatchAgainstLedger(rawLedger, rawBatch, opts = {}) {
  const errors = [];
  const warnings = [];
  const ledger = normalizeLedger(rawLedger, errors);
  const batch = normalizeBatch(rawBatch, errors, warnings);
  if (!batch) return batchResult(null, errors, warnings, { diffs: [] });

  const resolvedKeys = new Set(batch.resolutions.map((r) => r.idKey));
  const batchDebtByKey = new Map(batch.hookDebts.filter((d) => d.idKey).map((d) => [d.idKey, d]));
  const activeByKey = new Map((ledger?.activeHookDebts || []).filter((d) => d.idKey).map((d) => [d.idKey, d]));
  const resolvedByKey = new Map((ledger?.resolvedHookDebts || []).filter((d) => d.idKey).map((d) => [d.idKey, d]));
  const seenKeys = new Set([
    ...(ledger?.seenHookIds || []).map(normalizeIdKey),
    ...activeByKey.keys(),
    ...resolvedByKey.keys(),
  ]);
  let diffs = [];

  if (ledger) {
    // 集数连续性：重叠 error，跳批 warning（用户明确指定跳写时留痕）
    if (ledger.lastEpisodeEnd !== null && batch.episodeStart !== null) {
      if (batch.episodeStart <= ledger.lastEpisodeEnd) {
        errors.push(makeIssue('EPISODE_RANGE_OVERLAP', 'episodeStart',
          `批次 ${batch.batchId} 起始集 ${batch.episodeStart} 与上批末集 ${ledger.lastEpisodeEnd} 重叠`,
          { batchId: batch.batchId }));
      } else if (batch.episodeStart > ledger.lastEpisodeEnd + 1) {
        warnings.push(makeIssue('EPISODE_RANGE_GAP', 'episodeStart',
          `批次 ${batch.batchId} 起始集 ${batch.episodeStart} 跳过第 ${ledger.lastEpisodeEnd + 1}–${batch.episodeStart - 1} 集（批次不可跳写，除非用户明确指定且前置状态已建立）`,
          { batchId: batch.batchId }));
      }
    }
    // 出口 = 入口
    if (ledger.currentState !== null && ledger.currentState !== undefined
      && batch.entryState !== undefined) {
      const diff = diffStateSnapshots(ledger.currentState, batch.entryState, opts);
      diffs = diff.diffs;
      for (const d of diff.driftDiffs) {
        errors.push(makeIssue('CROSS_BATCH_STATE_DRIFT', `entryState.${d.path}`,
          `跨批状态漂移 ${d.path}：上批出口=${JSON.stringify(d.expected)}，本批入口=${d.actual === undefined ? '（缺失）' : JSON.stringify(d.actual)}（伤势/道具/秘密/关系不得在批次边界复位或丢失）`,
          { diffPath: d.path, kind: d.kind }));
      }
      for (const d of diff.extraDiffs) {
        warnings.push(makeIssue('NEW_ENTRY_KEY', `entryState.${d.path}`,
          `本批入口新增上批出口没有的键 ${d.path}（新角色/新道具引入可接受，确认非凭空状态）`,
          { diffPath: d.path }));
      }
    }
  }

  // 债务身份：新埋设不得撞已见 id；重声明已结转债务须同埋设集/承诺
  for (const debt of batch.plantedDebts) {
    if (debt.idKey && seenKeys.has(debt.idKey)) {
      errors.push(makeIssue('HOOK_DEBT_DUPLICATE_ID', 'hookDebtsPlanted',
        `钩子 ${debt.id} 已在跨批账本中出现过，不得重复埋设/重新编号`, { hookId: debt.id }));
    }
  }
  for (const debt of batch.hookDebts) {
    if (!debt.idKey) continue;
    const prior = activeByKey.get(debt.idKey);
    if (prior && !batch.plantedDebts.includes(debt)) {
      if (prior.plantedEpisode !== debt.plantedEpisode
        || normalizeTextValue(prior.promise) !== normalizeTextValue(debt.promise)) {
        errors.push(makeIssue('HOOK_DEBT_DUPLICATE_ID', 'hookDebts',
          `钩子 ${debt.id} 与账本中已结转债务的埋设集/承诺不一致（账本：第 ${prior.plantedEpisode} 集「${prior.promise}」），疑似同 id 换钩`,
          { hookId: debt.id }));
      }
    }
    if (resolvedByKey.has(debt.idKey) && !resolvedKeys.has(debt.idKey)) {
      errors.push(makeIssue('HOOK_DEBT_DUPLICATE_ID', 'hookDebts',
        `钩子 ${debt.id} 已在账本中回收结案，不得以未结债务重新声明`, { hookId: debt.id }));
    }
    // 账本外历史债务：埋设在本批之前却不在账本 = 上下文缺口
    if (ledger && batch.episodeStart !== null && debt.plantedEpisode !== null
      && debt.plantedEpisode < batch.episodeStart
      && !activeByKey.has(debt.idKey) && !seenKeys.has(debt.idKey)) {
      errors.push(makeIssue('BATCH_CONTEXT_GAP', 'hookDebts',
        `钩子 ${debt.id} 埋设于第 ${debt.plantedEpisode} 集（本批之前）却不在连续性账本中，关键状态只存在于聊天记忆`,
        { hookId: debt.id }));
    }
  }

  // 回收合法性：凭空回收 / 已回收再回收 / 早于埋设
  for (const res of batch.resolutions) {
    const known = batchDebtByKey.get(res.idKey) || activeByKey.get(res.idKey);
    if (resolvedByKey.has(res.idKey)) {
      errors.push(makeIssue('HOOK_DEBT_ALREADY_RESOLVED', 'resolvedHooks',
        `钩子 ${res.id} 已在上批账本中回收结案，本批再次回收`, { hookId: res.id }));
    } else if (!known) {
      errors.push(makeIssue('HOOK_DEBT_PHANTOM_RESOLVE', 'resolvedHooks',
        `钩子 ${res.id} 无埋设记录（不在本批债务也不在账本未结债务中），凭空回收`,
        { hookId: res.id }));
    } else if (res.episode !== null && known.plantedEpisode !== null
      && res.episode < known.plantedEpisode) {
      errors.push(makeIssue('HOOK_RESOLVED_BEFORE_PLANTED', 'resolvedHooks',
        `钩子 ${res.id} 回收集 ${res.episode} 早于埋设集 ${known.plantedEpisode}`, { hookId: res.id }));
    }
  }

  // 到期未收：合并账本未结 + 本批债务（本批声明覆盖账本同 id 的状态/到期集）
  const merged = new Map(activeByKey);
  for (const [k, d] of batchDebtByKey) merged.set(k, d);
  const through = parseEpisodeNumber(opts.throughEpisode) ?? batch.episodeEnd;
  const overdueHooks = [];
  if (through !== null) {
    for (const debt of merged.values()) {
      if (!['OPEN', 'PARTIAL'].includes(debt.status)) continue;
      if (resolvedKeys.has(debt.idKey)) continue;
      if (debt.dueEpisode !== null && debt.dueEpisode <= through) {
        if (debt.status === 'PARTIAL' && debt.extensionReason && batchDebtByKey.has(debt.idKey)) {
          warnings.push(makeIssue('HOOK_PARTIAL_EXTENDED', 'hookDebts',
            `钩子 ${debt.id} 部分支付且附顺延理由（${debt.extensionReason}），须更新最终支付集`,
            { hookId: debt.id }));
        } else {
          overdueHooks.push(debt.id);
          errors.push(makeIssue('HOOK_DEBT_OVERDUE', 'hookDebts',
            `钩子 ${debt.id} 到期集 ${debt.dueEpisode} ≤ 本批末集 ${through} 却未回收（承诺：${debt.promise}）`,
            { hookId: debt.id, dueEpisode: debt.dueEpisode }));
        }
      }
    }
  }
  return batchResult(batch, errors, warnings, { diffs, overdueHooks });
}

/**
 * 账本结转纯函数：先跨批校验，有硬 error 时拒绝结转（返回原账本克隆，
 * opts.force=true 才带病结转并保留 errors 留痕）。
 * 已回收债务移入 resolvedHookDebts 并永久保留 seenHookIds；
 * 未结债务（含 BROKEN）留在 active；currentState = 本批出口。
 */
export function carryOverLedger(rawLedger, rawBatch, opts = {}) {
  const validation = validateBatchAgainstLedger(rawLedger, rawBatch, opts);
  const errors = [...validation.errors];
  const warnings = [...validation.warnings];
  const normErrors = [];
  const ledger = normalizeLedger(rawLedger, normErrors)
    || normalizeLedger(createContinuityLedger(opts.projectId || ''), []);
  const batchErrors = [];
  const batchWarnings = [];
  const batch = normalizeBatch(rawBatch, batchErrors, batchWarnings);
  if (!batch || (errors.length > 0 && opts.force !== true)) {
    const result = {
      schemaVersion: FIELD_P2_STATE_LEDGER_SCHEMA_VERSION,
      ok: false,
      errors,
      warnings,
      carried: false,
      ledger: deepFreeze(publicLedger(ledger)),
      summary: {
        errorCount: errors.length, warningCount: warnings.length,
        activeHookCount: ledger.activeHookDebts.length,
        resolvedHookCount: ledger.resolvedHookDebts.length,
      },
    };
    result.report = formatBatchReport(result);
    return deepFreeze(result);
  }
  const activeByKey = new Map(ledger.activeHookDebts.filter((d) => d.idKey).map((d) => [d.idKey, { ...d }]));
  for (const debt of batch.hookDebts) {
    if (debt.idKey) activeByKey.set(debt.idKey, { ...debt });
  }
  const resolved = ledger.resolvedHookDebts.map((d) => ({ ...d }));
  const archivedDebts = [];
  for (const res of batch.resolutions) {
    const debt = activeByKey.get(res.idKey);
    if (!debt) continue;
    activeByKey.delete(res.idKey);
    const done = {
      ...debt,
      status: res.resolution === 'CLOSED' ? 'CLOSED' : 'PAID',
      resolvedEpisode: res.episode ?? batch.episodeEnd,
    };
    resolved.push(done);
    archivedDebts.push(done.id);
  }
  // 本批债务直接声明 PAID/CLOSED 的也归档
  for (const [key, debt] of [...activeByKey.entries()]) {
    if (debt.status === 'PAID' || debt.status === 'CLOSED') {
      activeByKey.delete(key);
      resolved.push({ ...debt, resolvedEpisode: debt.resolvedEpisode ?? batch.episodeEnd });
      archivedDebts.push(debt.id);
    }
  }
  const seenHookIds = [...ledger.seenHookIds];
  const seenKeys = new Set(seenHookIds.map(normalizeIdKey));
  for (const debt of [...activeByKey.values(), ...resolved]) {
    if (debt.id && !seenKeys.has(debt.idKey)) {
      seenHookIds.push(debt.id);
      seenKeys.add(debt.idKey);
    }
  }
  const nextLedger = {
    schemaVersion: FIELD_P2_STATE_LEDGER_SCHEMA_VERSION,
    projectId: ledger.projectId || cleanStr(opts.projectId),
    lastBatchId: batch.batchId,
    lastEpisodeEnd: batch.episodeEnd,
    currentState: clone(batch.exitState),
    expectedFirstAction: batch.isFinalBatch ? '' : batch.nextBatchFirstAction,
    activeHookDebts: [...activeByKey.values()],
    resolvedHookDebts: resolved,
    seenHookIds,
    lastEpisodeTail: batch.lastEpisodeTail || ledger.lastEpisodeTail,
    batchHistory: [...ledger.batchHistory, {
      batchId: batch.batchId,
      episodeStart: batch.episodeStart,
      episodeEnd: batch.episodeEnd,
      plantedIds: batch.plantedDebts.map((d) => d.id),
      resolvedIds: batch.resolutions.map((r) => r.id),
      nextBatchFirstAction: batch.nextBatchFirstAction,
    }],
  };
  const result = {
    schemaVersion: FIELD_P2_STATE_LEDGER_SCHEMA_VERSION,
    ok: errors.length === 0,
    errors,
    warnings,
    carried: true,
    forced: opts.force === true && errors.length > 0,
    archivedDebts,
    ledger: deepFreeze(publicLedger(nextLedger)),
    summary: {
      errorCount: errors.length,
      warningCount: warnings.length,
      activeHookCount: nextLedger.activeHookDebts.length,
      resolvedHookCount: nextLedger.resolvedHookDebts.length,
      lastBatchId: batch.batchId,
      lastEpisodeEnd: batch.episodeEnd,
    },
  };
  result.report = formatBatchReport(result);
  return deepFreeze(result);
}

/** 整链批次校验：逐批结转累积问题，任一批硬 error 后仍继续审计后续批。 */
export function validateBatchChain(rawBatches, opts = {}) {
  const errors = [];
  const warnings = [];
  if (!Array.isArray(rawBatches)) {
    errors.push(makeIssue('INVALID_INPUT', 'batches', 'batches 必须是批次合同数组'));
    const result = {
      schemaVersion: FIELD_P2_STATE_LEDGER_SCHEMA_VERSION, ok: false, errors, warnings,
      ledger: createContinuityLedger(opts.projectId || ''),
      summary: { errorCount: 1, warningCount: 0, batchCount: 0 },
    };
    result.report = formatBatchReport(result);
    return deepFreeze(result);
  }
  let ledger = opts.ledger ?? null;
  let carriedCount = 0;
  rawBatches.forEach((rawBatch, i) => {
    const step = carryOverLedger(ledger, rawBatch, { ...opts, force: true });
    for (const e of step.errors) errors.push({ ...e, batchIndex: i });
    for (const w of step.warnings) warnings.push({ ...w, batchIndex: i });
    if (step.carried) {
      ledger = step.ledger;
      carriedCount += 1;
    }
  });
  const result = {
    schemaVersion: FIELD_P2_STATE_LEDGER_SCHEMA_VERSION,
    ok: errors.length === 0,
    errors,
    warnings,
    ledger: ledger ? deepFreeze(clone(ledger)) : createContinuityLedger(opts.projectId || ''),
    summary: {
      errorCount: errors.length,
      warningCount: warnings.length,
      batchCount: rawBatches.length,
      carriedCount,
    },
  };
  result.report = formatBatchReport(result);
  return deepFreeze(result);
}

export function formatBatchReport(result) {
  if (!isPlainObject(result)) return '无批次合同/账本结果';
  const lines = ['长剧批次合同与跨批连续性账本报告'];
  if (result.batch) {
    lines.push(`批次 ${result.batch.batchId || '?'}：第 ${result.batch.episodeStart ?? '?'}–${result.batch.episodeEnd ?? '?'} 集`
      + `，钩子债务 ${result.batch.hookDebtIds.length} 条，回收 ${result.batch.resolvedHookIds.length} 条`
      + (result.batch.isFinalBatch ? '（终局批）' : ''));
  }
  if (result.summary && result.summary.batchCount !== undefined) {
    lines.push(`批次链：${result.summary.batchCount} 批，成功结转 ${result.summary.carriedCount} 批`);
  }
  if (result.carried !== undefined) {
    lines.push(result.carried
      ? `账本结转：完成（未结钩子 ${result.summary.activeHookCount} 条，已回收归档 ${result.summary.resolvedHookCount} 条）`
      : '账本结转：拒绝（存在硬 error，未带病结转）');
  }
  for (const e of result.errors || []) lines.push(`[error:${e.code}] ${e.message}`);
  for (const w of result.warnings || []) lines.push(`[warning:${w.code}] ${w.message}`);
  lines.push(result.ok ? '结论：通过' : `结论：拦截（${(result.errors || []).length} 个 error）`);
  return lines.join('\n');
}

/**
 * 聚合校验：{ pipelineState?, batches?, ledger?, batch? } 任一子集。
 * batches 走整链结转审计；batch 单批对照 ledger 校验。
 * 返回 { ok, errors, warnings, summary, report（中文）, pipeline?, chain?, batchResult? }。
 */
export function validateFieldP2(input = {}, opts = {}) {
  const errors = [];
  const warnings = [];
  const src = isPlainObject(input) ? input : {};
  if (!isPlainObject(input)) {
    errors.push(makeIssue('INVALID_INPUT', 'input', 'validateFieldP2 入参必须是对象'));
  }
  let pipeline = null;
  let chain = null;
  let single = null;
  const pipelineInput = firstDefined(src, ['pipelineState', 'pipeline', 'state']);
  if (pipelineInput !== undefined) {
    pipeline = validatePipelineState(pipelineInput);
    errors.push(...pipeline.errors);
    warnings.push(...pipeline.warnings);
  }
  if (Array.isArray(src.batches)) {
    chain = validateBatchChain(src.batches, { ...opts, ledger: src.ledger ?? null });
    errors.push(...chain.errors);
    warnings.push(...chain.warnings);
  } else if (src.batch !== undefined) {
    single = validateBatchAgainstLedger(src.ledger ?? null, src.batch, opts);
    errors.push(...single.errors);
    warnings.push(...single.warnings);
  }
  if (pipelineInput === undefined && !Array.isArray(src.batches) && src.batch === undefined
    && errors.length === 0) {
    warnings.push(makeIssue('INVALID_INPUT', 'input',
      '未提供 pipelineState / batches / batch 任何一项，无可校验内容'));
  }
  const result = {
    schemaVersion: FIELD_P2_STATE_LEDGER_SCHEMA_VERSION,
    ok: errors.length === 0,
    errors,
    warnings,
    pipeline,
    chain,
    batchResult: single,
    ledger: chain ? chain.ledger : null,
    summary: {
      errorCount: errors.length,
      warningCount: warnings.length,
      staleStages: pipeline ? pipeline.summary.staleStages : [],
      batchCount: chain ? chain.summary.batchCount : (single ? 1 : 0),
    },
  };
  result.report = formatFieldP2Report(result);
  return deepFreeze(result);
}

export function formatFieldP2Report(result) {
  if (!isPlainObject(result)) return '无 P2 状态机/账本校验结果';
  const lines = ['字段分镜 P2-A 状态机与连续性账本聚合报告'];
  if (result.pipeline) lines.push(result.pipeline.report);
  if (result.chain) lines.push(result.chain.report);
  if (result.batchResult) lines.push(result.batchResult.report);
  if (!result.pipeline && !result.chain && !result.batchResult) {
    for (const e of result.errors || []) lines.push(`[error:${e.code}] ${e.message}`);
    for (const w of result.warnings || []) lines.push(`[warning:${w.code}] ${w.message}`);
  }
  lines.push(result.ok
    ? '聚合结论：通过'
    : `聚合结论：拦截（${(result.errors || []).length} 个 error，${(result.warnings || []).length} 个 warning）`);
  return lines.join('\n');
}
