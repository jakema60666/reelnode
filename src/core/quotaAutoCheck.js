/**
 * ReelNode - src/core/quotaAutoCheck.js
 *
 * 额度自动查证据门（纯函数、零外部依赖）：把各额度池的已查证据
 * （remaining/limit/resetAt/checkedAt/source）与本轮需求（needs）
 * 按 kind 汇总核对，给出可用的池选择与缺口。防的是拿过期查询、
 * 未知额度或已耗尽的池当作「还有额度」开跑。
 *
 * 定位与安全约束：
 * - 只产证据不批准：需求被已知额度覆盖也只是
 *   status='needs_human_review'；结果恒为 evidenceOnly=true、
 *   approved=false、autoApproved=false、passed=false、
 *   requiresHumanReview=true、decision=null。输入里伪造的
 *   approved/passed/status 一律忽略、不透传。本模块不真正扣减
 *   任何额度，allocations 只是建议分配证据。
 * - 无数据不假过：needs 与 pools 均空时 status='skipped'、ok=false；
 *   有需求但额度未知（remaining 缺失/无对应池）时
 *   status='indeterminate'、ok=false；已知额度不足为 error。
 *   production/require 时缺失（无池/未知额度）升级为 error。
 * - 优先级：fail（error）> indeterminate > needs_human_review；
 *   warning（查询过期等）不阻断 ok，但逐条列出供人工复核。
 * - 时间可注入（input.now / opts.now，毫秒或 ISO 字符串），保证
 *   纯函数可复现；checkedAt 超过 maxAgeMs（默认 30 分钟）为
 *   warning，checkedAt 缺失/非法/在未来同样 warning。
 * - 不修改输入、不抛错：垃圾输入一律收敛为 skipped/indeterminate。
 */

export const QUOTA_AUTO_CHECK_SCHEMA = 'quota-auto-check/v1';

export const QUOTA_AUTO_CHECK_STATUSES = Object.freeze([
  'skipped',
  'indeterminate',
  'fail',
  'needs_human_review',
]);

export const QUOTA_AUTO_CHECK_CODES = Object.freeze({
  NO_DATA: 'QUOTA_NO_DATA',
  DATA_MISSING: 'QUOTA_DATA_MISSING',
  NEED_INVALID: 'QUOTA_NEED_INVALID',
  POOL_INVALID: 'QUOTA_POOL_INVALID',
  POOL_ID_DUPLICATE: 'QUOTA_POOL_ID_DUPLICATE',
  INSUFFICIENT: 'QUOTA_INSUFFICIENT',
  UNKNOWN: 'QUOTA_UNKNOWN',
  NO_POOL_FOR_KIND: 'QUOTA_NO_POOL_FOR_KIND',
  CHECK_STALE: 'QUOTA_CHECK_STALE',
  CHECK_TIME_MISSING: 'QUOTA_CHECK_TIME_MISSING',
  CHECK_TIME_FUTURE: 'QUOTA_CHECK_TIME_FUTURE',
  RESET_PASSED: 'QUOTA_RESET_PASSED',
  REMAINING_EXCEEDS_LIMIT: 'QUOTA_REMAINING_EXCEEDS_LIMIT',
});

export const DEFAULT_QUOTA_MAX_AGE_MS = 30 * 60 * 1000;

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

/** kind 规范化：去空白；大小写敏感（不同 kind 不混算）。 */
function cleanKind(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** 数值：只接受有限数字（含数字字符串）；未知返回 null（与 0 严格区分）。 */
function cleanNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** 时间：毫秒数或可解析的日期字符串 -> 毫秒；未知返回 null。 */
function cleanTimeMs(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function baseResult(status, errors, warnings, allocations, kindSummaries, counts, checkedAtMs) {
  return deepFreeze({
    schema: QUOTA_AUTO_CHECK_SCHEMA,
    status,
    ok: status === 'needs_human_review',
    indeterminate: status === 'indeterminate' || status === 'skipped',
    errors,
    warnings,
    allocations,
    kindSummaries,
    counts,
    checkedAtMs,
    evidenceOnly: true,
    approved: false,
    autoApproved: false,
    passed: false,
    requiresHumanReview: true,
    decision: null,
  });
}

/**
 * 额度自动查证据门。
 * @param {object} input { pools?, needs?, now?, maxAgeMs?, production?, require?/required? }
 *   pools: [{ id, kind, remaining, limit?, resetAt?, checkedAt?, source? }]
 *   needs: [{ kind, units }]
 * @param {object} [opts] { now?, maxAgeMs?, production?, require?/required? }
 */
export function evaluateQuotaAutoCheck(input, opts = {}) {
  const root = isPlainObject(input) ? input : {};
  const options = isPlainObject(opts) ? opts : {};
  const required = root.production === true || root.require === true || root.required === true
    || options.production === true || options.require === true || options.required === true;
  const nowMs = cleanTimeMs(options.now ?? root.now) ?? Date.now();
  const maxAgeRaw = cleanNumber(options.maxAgeMs ?? root.maxAgeMs);
  const maxAgeMs = maxAgeRaw !== null && maxAgeRaw >= 0 ? maxAgeRaw : DEFAULT_QUOTA_MAX_AGE_MS;

  const poolsRaw = asArray(root.pools);
  const needsRaw = asArray(root.needs);
  const errors = [];
  const warnings = [];

  // ---- 需求按 kind 汇总 ----
  const needByKind = new Map(); // kind -> units
  for (const raw of needsRaw) {
    if (!isPlainObject(raw)) {
      errors.push({ code: QUOTA_AUTO_CHECK_CODES.NEED_INVALID, message: '需求条目不是对象，无法汇总' });
      continue;
    }
    const kind = cleanKind(raw.kind);
    const units = cleanNumber(raw.units);
    if (!kind || units === null || units < 0) {
      errors.push({
        code: QUOTA_AUTO_CHECK_CODES.NEED_INVALID, kind,
        message: `需求不合法（kind=${kind ?? '缺失'}，units 须为非负有限数值）`,
      });
      continue;
    }
    if (units === 0) continue; // 零需求不产生核验义务
    needByKind.set(kind, (needByKind.get(kind) ?? 0) + units);
  }

  // ---- 池规范化（不修改输入；重复 id 只认第一份）----
  const pools = [];
  const seenPoolIds = new Set();
  for (const raw of poolsRaw) {
    if (!isPlainObject(raw)) {
      warnings.push({ code: QUOTA_AUTO_CHECK_CODES.POOL_INVALID, message: '额度池条目不是对象，已忽略' });
      continue;
    }
    const id = cleanId(raw.id);
    const kind = cleanKind(raw.kind);
    if (!id || !kind) {
      warnings.push({
        code: QUOTA_AUTO_CHECK_CODES.POOL_INVALID, poolId: id, kind,
        message: `额度池缺少 id/kind（id=${id ?? '缺失'}，kind=${kind ?? '缺失'}），已忽略`,
      });
      continue;
    }
    if (seenPoolIds.has(id)) {
      warnings.push({
        code: QUOTA_AUTO_CHECK_CODES.POOL_ID_DUPLICATE, poolId: id, kind,
        message: `额度池 id ${id} 重复，只认第一份，避免重复计算额度`,
      });
      continue;
    }
    seenPoolIds.add(id);
    const remaining = cleanNumber(raw.remaining);
    const limit = cleanNumber(raw.limit);
    const pool = {
      id,
      kind,
      remaining: remaining !== null && remaining >= 0 ? remaining : null,
      remainingInvalid: remaining !== null && remaining < 0,
      limit: limit !== null && limit >= 0 ? limit : null,
      resetAtMs: cleanTimeMs(raw.resetAt),
      checkedAtMs: cleanTimeMs(raw.checkedAt),
      source: typeof raw.source === 'string' && raw.source.trim() ? raw.source.trim() : null,
    };
    if (pool.remainingInvalid) {
      warnings.push({
        code: QUOTA_AUTO_CHECK_CODES.POOL_INVALID, poolId: id, kind,
        message: `额度池 ${id} 的 remaining 为负数，按未知额度处理`,
      });
    }
    if (pool.remaining !== null && pool.limit !== null && pool.remaining > pool.limit) {
      warnings.push({
        code: QUOTA_AUTO_CHECK_CODES.REMAINING_EXCEEDS_LIMIT, poolId: id, kind,
        message: `额度池 ${id} 的 remaining(${pool.remaining}) 大于 limit(${pool.limit})，证据自相矛盾`,
      });
    }
    pools.push(pool);
  }

  const counts = {
    pools: pools.length,
    needs: needByKind.size,
    totalUnitsNeeded: [...needByKind.values()].reduce((a, b) => a + b, 0),
  };

  // ---- 无数据：skipped 不假过；required 时缺失为 error ----
  if (needByKind.size === 0 && pools.length === 0 && errors.length === 0) {
    if (required) {
      errors.push({
        code: QUOTA_AUTO_CHECK_CODES.DATA_MISSING,
        message: 'production/require 要求额度证据，但 pools/needs 均为空',
      });
      return baseResult('fail', errors, warnings, [], [], counts, nowMs);
    }
    warnings.push({
      code: QUOTA_AUTO_CHECK_CODES.NO_DATA,
      message: '无额度数据（pools/needs 均为空），跳过校验、不视为额度充足',
    });
    return baseResult('skipped', errors, warnings, [], [], counts, nowMs);
  }
  if (needByKind.size === 0) {
    // 有池无需求：无核验义务，但同样不假过（skipped）；已有 error 则 fail。
    if (errors.length > 0) return baseResult('fail', errors, warnings, [], [], counts, nowMs);
    warnings.push({
      code: QUOTA_AUTO_CHECK_CODES.NO_DATA,
      message: '无额度需求（needs 为空或全为 0），跳过校验、不视为通过',
    });
    return baseResult('skipped', errors, warnings, [], [], counts, nowMs);
  }

  // ---- 逐 kind 核验与选池 ----
  let indeterminate = false;
  const allocations = [];
  const kindSummaries = [];

  for (const [kind, needed] of needByKind) {
    const kindPools = pools.filter((p) => p.kind === kind);
    const knownPools = kindPools.filter((p) => p.remaining !== null);
    const unknownPools = kindPools.filter((p) => p.remaining === null);
    const availableKnown = knownPools.reduce((sum, p) => sum + p.remaining, 0);

    // 查询新鲜度（只查本 kind 的池；过期 warning 不阻断）
    for (const pool of kindPools) {
      if (pool.checkedAtMs === null) {
        warnings.push({
          code: QUOTA_AUTO_CHECK_CODES.CHECK_TIME_MISSING, poolId: pool.id, kind,
          message: `额度池 ${pool.id} 缺少 checkedAt，无法判断查询是否过期`,
        });
      } else if (pool.checkedAtMs > nowMs) {
        warnings.push({
          code: QUOTA_AUTO_CHECK_CODES.CHECK_TIME_FUTURE, poolId: pool.id, kind,
          message: `额度池 ${pool.id} 的 checkedAt 在未来，查询时间不可信`,
        });
      } else if (nowMs - pool.checkedAtMs > maxAgeMs) {
        warnings.push({
          code: QUOTA_AUTO_CHECK_CODES.CHECK_STALE, poolId: pool.id, kind,
          ageMs: nowMs - pool.checkedAtMs, maxAgeMs,
          message: `额度池 ${pool.id} 的额度查询已过期（${Math.round((nowMs - pool.checkedAtMs) / 1000)}s 前查，超过 ${Math.round(maxAgeMs / 1000)}s 上限），remaining 可能已变化`,
        });
      }
      if (pool.resetAtMs !== null && pool.resetAtMs <= nowMs) {
        warnings.push({
          code: QUOTA_AUTO_CHECK_CODES.RESET_PASSED, poolId: pool.id, kind,
          message: `额度池 ${pool.id} 的 resetAt 已过，remaining 可能已重置，需重新查询`,
        });
      }
    }

    // 选池：resetAt 早的先用（先用将重置的额度），无 resetAt 排最后，同序 remaining 大的先。
    const selectable = [...knownPools].sort((a, b) => {
      const ra = a.resetAtMs ?? Number.POSITIVE_INFINITY;
      const rb = b.resetAtMs ?? Number.POSITIVE_INFINITY;
      if (ra !== rb) return ra - rb;
      return b.remaining - a.remaining;
    });
    let remainingNeed = needed;
    let allocated = 0;
    for (const pool of selectable) {
      if (remainingNeed <= 0) break;
      const take = Math.min(pool.remaining, remainingNeed);
      if (take > 0) {
        allocations.push({
          kind, poolId: pool.id, units: take,
          poolRemaining: pool.remaining, resetAtMs: pool.resetAtMs, source: pool.source,
          evidenceOnly: true, approved: false, autoApproved: false, requiresHumanReview: true,
        });
        allocated += take;
        remainingNeed -= take;
      }
    }
    const shortfall = Math.max(0, needed - allocated);

    let kindStatus;
    if (kindPools.length === 0) {
      kindStatus = required ? 'fail' : 'indeterminate';
      const issue = {
        code: QUOTA_AUTO_CHECK_CODES.NO_POOL_FOR_KIND, kind, needed,
        message: `需求 kind=${kind}（${needed} 单位）没有任何额度池证据`,
      };
      if (required) errors.push(issue);
      else { warnings.push(issue); indeterminate = true; }
    } else if (shortfall > 0 && unknownPools.length > 0) {
      // 已知不足但有未知池可能补上：indeterminate，不硬报不足；required 时未知即缺失 error。
      kindStatus = required ? 'fail' : 'indeterminate';
      const issue = {
        code: QUOTA_AUTO_CHECK_CODES.UNKNOWN, kind, needed, availableKnown, shortfall,
        unknownPoolIds: unknownPools.map((p) => p.id),
        message: `kind=${kind} 已知额度 ${availableKnown} 不足需求 ${needed}，且有 ${unknownPools.length} 个池额度未知，无法判定是否充足`,
      };
      if (required) errors.push(issue);
      else { warnings.push(issue); indeterminate = true; }
    } else if (shortfall > 0) {
      kindStatus = 'fail';
      errors.push({
        code: QUOTA_AUTO_CHECK_CODES.INSUFFICIENT, kind, needed, availableKnown, shortfall,
        message: `kind=${kind} 已知额度 ${availableKnown} 不足需求 ${needed}，缺口 ${shortfall}`,
      });
    } else {
      kindStatus = 'needs_human_review';
      if (unknownPools.length > 0) {
        warnings.push({
          code: QUOTA_AUTO_CHECK_CODES.UNKNOWN, kind,
          unknownPoolIds: unknownPools.map((p) => p.id),
          message: `kind=${kind} 需求已被已知额度覆盖，但另有 ${unknownPools.length} 个池额度未知`,
        });
      }
    }

    kindSummaries.push({
      kind,
      needed,
      availableKnown,
      allocated,
      shortfall,
      poolIds: kindPools.map((p) => p.id),
      unknownPoolIds: unknownPools.map((p) => p.id),
      status: kindStatus,
      ok: kindStatus === 'needs_human_review',
      evidenceOnly: true,
      approved: false,
      autoApproved: false,
      requiresHumanReview: true,
    });
  }

  const status = errors.length > 0 ? 'fail' : indeterminate ? 'indeterminate' : 'needs_human_review';
  return baseResult(status, errors, warnings, allocations, kindSummaries, counts, nowMs);
}

export const checkQuotaAuto = evaluateQuotaAutoCheck;
