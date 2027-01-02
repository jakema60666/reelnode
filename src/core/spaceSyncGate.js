/**
 * ReelNode - src/core/spaceSyncGate.js
 *
 * 空间同步证据门（纯函数、零外部依赖）：跨段同场景的走位/坐标证据
 * 必须指向同一套空间登记——坐标系（origin/axisBasis）一致、锚点与
 * 出入口登记不漂移、placements 的锚点/出入口引用在本场景内存在、
 * 各段 revision 一致、entrances 合法。防的是段与段之间悄悄换了
 * 坐标系、锚点挪了位置、引用了别的场景的锚点、拿旧 revision 的
 * 走位拼新场景。
 *
 * 定位与安全约束：
 * - 只产证据不批准：全部校验通过也只是 status='needs_human_review'；
 *   结果恒为 evidenceOnly=true、approved=false、autoApproved=false、
 *   passed=false、requiresHumanReview=true、decision=null。输入里
 *   伪造的 approved/passed/status 一律忽略、不透传。
 * - 无数据不假过：scenes/segments 均无空间数据时 status='skipped'、
 *   ok=false；有引用关系却缺坐标登记时 status='indeterminate'、
 *   ok=false。production/require 时缺失升级为 error（逐场景判定，
 *   不因其他场景有数据而放过缺失场景）。
 * - 引用按场景隔离：anchorId/entranceId 只在本场景登记内解析，
 *   引用其他场景的锚点算未知引用，不建全局集合放行。
 * - warning 不阻断 ok；error 或 indeterminate/skipped 时 ok=false。
 * - 不修改输入、不抛错：垃圾输入（null/数字/循环引用等）一律
 *   收敛为 skipped/indeterminate 结果。
 */

export const SPACE_SYNC_GATE_SCHEMA = 'space-sync-gate/v1';

export const SPACE_SYNC_STATUSES = Object.freeze([
  'skipped',
  'indeterminate',
  'fail',
  'needs_human_review',
]);

export const SPACE_SYNC_CODES = Object.freeze({
  NO_DATA: 'SPACE_SYNC_NO_DATA',
  DATA_MISSING: 'SPACE_SYNC_DATA_MISSING',
  COORDINATE_SYSTEM_MISSING: 'COORDINATE_SYSTEM_MISSING',
  COORDINATE_SYSTEM_MISMATCH: 'COORDINATE_SYSTEM_MISMATCH',
  ANCHOR_POSITION_DRIFT: 'ANCHOR_POSITION_DRIFT',
  ANCHOR_ID_DUPLICATE: 'ANCHOR_ID_DUPLICATE',
  ANCHOR_COORD_INVALID: 'ANCHOR_COORD_INVALID',
  ANCHOR_REF_UNKNOWN: 'ANCHOR_REF_UNKNOWN',
  ENTRANCE_POSITION_DRIFT: 'ENTRANCE_POSITION_DRIFT',
  ENTRANCE_ID_DUPLICATE: 'ENTRANCE_ID_DUPLICATE',
  ENTRANCE_ID_MISSING: 'ENTRANCE_ID_MISSING',
  ENTRANCE_COORD_INVALID: 'ENTRANCE_COORD_INVALID',
  ENTRANCE_REF_UNKNOWN: 'ENTRANCE_REF_UNKNOWN',
  REVISION_MISMATCH: 'REVISION_MISMATCH',
  REVISION_MISSING: 'REVISION_MISSING',
  SEGMENT_SCENE_UNKNOWN: 'SEGMENT_SCENE_UNKNOWN',
  SEGMENT_SCENE_MISSING: 'SEGMENT_SCENE_MISSING',
  ANCHOR_NOT_IN_SEGMENT: 'ANCHOR_NOT_IN_SEGMENT',
});

/** 坐标漂移容差（米）：登记坐标在容差内视为同一位置。 */
export const SPACE_SYNC_COORD_EPSILON_M = 0.01;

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

/** id 规范化：字符串去空白；有限数字转字符串；其余 null。 */
function cleanId(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

/** 文本规范化：去空白、折叠连续空白；非字符串返回 null。 */
function cleanText(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(/\s+/g, ' ');
  return trimmed ? trimmed : null;
}

/** revision 规范化：0 是合法 revision；"1" 与 1 视为同一 revision。 */
function cleanRevision(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const asNumber = Number(trimmed);
    return Number.isFinite(asNumber) && /^-?\d+(\.\d+)?$/.test(trimmed) ? String(asNumber) : trimmed;
  }
  return null;
}

/** 坐标数值：只接受有限数字（含数字字符串）；布尔/对象/NaN/Infinity 一律无效。 */
function cleanCoord(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function sameCoord(a, b) {
  return Math.abs(a.x - b.x) <= SPACE_SYNC_COORD_EPSILON_M
    && Math.abs(a.z - b.z) <= SPACE_SYNC_COORD_EPSILON_M;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

/**
 * 从 scene/segment/blocking 形状里抽取一份空间登记视图。
 * coordinateSystem 可在对象本身或其 blocking 上；anchors/entrances
 * 可在 coordinateSystem 内或对象顶层。
 */
function extractRegistry(holder) {
  if (!isPlainObject(holder)) return null;
  const blocking = isPlainObject(holder.blocking) ? holder.blocking : null;
  const csRaw = isPlainObject(holder.coordinateSystem)
    ? holder.coordinateSystem
    : blocking && isPlainObject(blocking.coordinateSystem)
      ? blocking.coordinateSystem
      : null;
  const anchorsRaw = asArray(csRaw?.anchors).length ? csRaw.anchors : asArray(holder.anchors ?? blocking?.anchors);
  const entrancesRaw = asArray(csRaw?.entrances).length ? csRaw.entrances : asArray(holder.entrances ?? blocking?.entrances);
  const hasData = Boolean(csRaw) || anchorsRaw.length > 0 || entrancesRaw.length > 0;
  return {
    hasData,
    origin: cleanText(csRaw?.origin),
    axisBasis: cleanText(csRaw?.axisBasis),
    anchorsRaw,
    entrancesRaw,
    placements: asArray(holder.placements ?? blocking?.placements),
    movements: asArray(holder.movements ?? blocking?.movements),
    revision: cleanRevision(holder.revision ?? holder.sceneRevision ?? blocking?.revision ?? blocking?.sceneRevision),
  };
}

/** 校验一份登记表（锚点/出入口 id 与坐标合法性），返回 id -> {x,z} 映射。 */
function validateRegistry(registry, ctx, errors) {
  const anchors = new Map();
  for (const raw of registry.anchorsRaw) {
    if (!isPlainObject(raw)) {
      errors.push({ code: SPACE_SYNC_CODES.ANCHOR_COORD_INVALID, ...ctx, message: '锚点登记不是对象，无法核验' });
      continue;
    }
    const id = cleanId(raw.id ?? raw.anchorId);
    const x = cleanCoord(raw.x);
    const z = cleanCoord(raw.z);
    if (!id || x === null || z === null) {
      errors.push({
        code: SPACE_SYNC_CODES.ANCHOR_COORD_INVALID, ...ctx, anchorId: id,
        message: `锚点登记不合法（id=${id ?? '缺失'}，x/z 须为有限数值）`,
      });
      continue;
    }
    const prev = anchors.get(id);
    if (prev) {
      if (!sameCoord(prev, { x, z })) {
        errors.push({
          code: SPACE_SYNC_CODES.ANCHOR_ID_DUPLICATE, ...ctx, anchorId: id,
          message: `锚点 ${id} 在同一登记表内重复且坐标不一致（${prev.x},${prev.z} 与 ${x},${z}）`,
        });
      }
      continue;
    }
    anchors.set(id, { x, z });
  }
  const entrances = new Map();
  for (const raw of registry.entrancesRaw) {
    if (!isPlainObject(raw)) {
      errors.push({ code: SPACE_SYNC_CODES.ENTRANCE_COORD_INVALID, ...ctx, message: '出入口登记不是对象，无法核验' });
      continue;
    }
    const id = cleanId(raw.id ?? raw.entranceId);
    if (!id) {
      errors.push({ code: SPACE_SYNC_CODES.ENTRANCE_ID_MISSING, ...ctx, message: '出入口登记缺少 id，引用无法解析' });
      continue;
    }
    const x = cleanCoord(raw.x);
    const z = cleanCoord(raw.z);
    if (x === null || z === null) {
      errors.push({
        code: SPACE_SYNC_CODES.ENTRANCE_COORD_INVALID, ...ctx, entranceId: id,
        message: `出入口 ${id} 坐标不合法（x/z 须为有限数值）`,
      });
      continue;
    }
    const prev = entrances.get(id);
    if (prev) {
      if (!sameCoord(prev, { x, z })) {
        errors.push({
          code: SPACE_SYNC_CODES.ENTRANCE_ID_DUPLICATE, ...ctx, entranceId: id,
          message: `出入口 ${id} 在同一登记表内重复且坐标不一致（${prev.x},${prev.z} 与 ${x},${z}）`,
        });
      }
      continue;
    }
    entrances.set(id, { x, z });
  }
  return { anchors, entrances };
}

function baseResult(status, errors, warnings, sceneSummaries, counts) {
  return deepFreeze({
    schema: SPACE_SYNC_GATE_SCHEMA,
    status,
    ok: status === 'needs_human_review',
    indeterminate: status === 'indeterminate' || status === 'skipped',
    errors,
    warnings,
    sceneSummaries,
    counts,
    evidenceOnly: true,
    approved: false,
    autoApproved: false,
    passed: false,
    requiresHumanReview: true,
    decision: null,
  });
}

/**
 * 空间同步证据门。
 * @param {object} input { scenes?, segments?, production?, require?/required? }
 *   scenes: [{ id|sceneId, coordinateSystem?, anchors?, entrances?, revision?, blocking? }]
 *   segments: [{ id|segmentId, sceneId, blocking?, coordinateSystem?, revision?|sceneRevision? }]
 * @param {object} [opts] { production?, require?/required? } 与 input 同名字段任一为 true 即严格。
 */
export function evaluateSpaceSyncGate(input, opts = {}) {
  const root = isPlainObject(input) ? input : {};
  const options = isPlainObject(opts) ? opts : {};
  const required = root.production === true || root.require === true || root.required === true
    || options.production === true || options.require === true || options.required === true;

  const scenesRaw = asArray(root.scenes);
  const segmentsRaw = asArray(root.segments);
  const errors = [];
  const warnings = [];

  // ---- 场景登记（基准）----
  const scenes = new Map(); // sceneId -> record
  for (const raw of scenesRaw) {
    if (!isPlainObject(raw)) continue;
    const sceneId = cleanId(raw.id ?? raw.sceneId);
    if (!sceneId) continue;
    if (!scenes.has(sceneId)) {
      scenes.set(sceneId, {
        sceneId,
        registry: extractRegistry(raw),
        segmentIds: [],
        segmentViews: [],
        revisions: new Set(),
      });
    }
  }
  const declaredScenes = scenes.size > 0;

  // ---- 段视图 ----
  const segments = [];
  for (const raw of segmentsRaw) {
    if (!isPlainObject(raw)) continue;
    const segmentId = cleanId(raw.id ?? raw.segmentId);
    const sceneId = cleanId(raw.sceneId ?? raw.blocking?.sceneId);
    const registry = extractRegistry(raw);
    segments.push({ segmentId, sceneId, registry });
    if (sceneId) {
      if (!scenes.has(sceneId)) {
        scenes.set(sceneId, {
          sceneId, registry: null, segmentIds: [], segmentViews: [], revisions: new Set(), implicit: true,
        });
      }
      const scene = scenes.get(sceneId);
      scene.segmentIds.push(segmentId);
      scene.segmentViews.push({ segmentId, registry });
    }
  }

  const anyRegistryData = [...scenes.values()].some((s) => s.registry?.hasData)
    || segments.some((s) => s.registry?.hasData);
  const anyReference = segments.some((s) => s.registry
    && (s.registry.placements.length > 0 || s.registry.movements.length > 0));
  const counts = {
    scenes: scenes.size,
    declaredScenes: [...scenes.values()].filter((s) => !s.implicit).length,
    segments: segments.length,
    segmentsWithRegistry: segments.filter((s) => s.registry?.hasData).length,
  };

  // ---- 无数据：skipped 不假过；required 时缺失为 error ----
  // 已声明 scenes/segments 却无登记属部分缺失，走逐场景核验判
  // indeterminate（required 时 error），不按无数据 skipped。
  if (!anyRegistryData && !anyReference && scenes.size === 0 && segments.length === 0) {
    if (required) {
      errors.push({
        code: SPACE_SYNC_CODES.DATA_MISSING,
        message: 'production/require 要求空间同步证据，但 scenes/segments 无任何坐标登记数据',
      });
      return baseResult('fail', errors, warnings, [], counts);
    }
    warnings.push({
      code: SPACE_SYNC_CODES.NO_DATA,
      message: '无空间登记数据（scenes/segments 的 coordinateSystem/anchors/entrances 均缺失），跳过校验、不视为通过',
    });
    return baseResult('skipped', errors, warnings, [], counts);
  }

  let indeterminate = false;
  const sceneSummaries = [];

  // 段的场景归属问题（逐段）
  for (const seg of segments) {
    if (!seg.sceneId) {
      const issue = {
        code: SPACE_SYNC_CODES.SEGMENT_SCENE_MISSING, segmentId: seg.segmentId,
        message: `段 ${seg.segmentId ?? '(无 id)'} 未声明 sceneId，无法归入场景核验空间同步`,
      };
      if (required) errors.push(issue); else { warnings.push(issue); indeterminate = true; }
    } else if (declaredScenes && scenes.get(seg.sceneId)?.implicit) {
      errors.push({
        code: SPACE_SYNC_CODES.SEGMENT_SCENE_UNKNOWN, segmentId: seg.segmentId, sceneId: seg.sceneId,
        message: `段 ${seg.segmentId ?? '(无 id)'} 引用的场景 ${seg.sceneId} 不在 scenes 登记中`,
      });
    }
  }

  // ---- 逐场景核验 ----
  for (const scene of scenes.values()) {
    const sceneErrorsBefore = errors.length;
    const sceneWarningsBefore = warnings.length;
    const ctx = { sceneId: scene.sceneId };

    // 收集本场景全部登记视图：场景基准 + 各段视图
    const views = [];
    if (scene.registry?.hasData) views.push({ segmentId: null, registry: scene.registry, isSceneBase: true });
    for (const view of scene.segmentViews) {
      if (view.registry?.hasData) views.push({ ...view, isSceneBase: false });
    }

    if (views.length === 0) {
      // 有段引用该场景却无任何坐标登记
      const issue = {
        code: SPACE_SYNC_CODES.COORDINATE_SYSTEM_MISSING, ...ctx,
        message: `场景 ${scene.sceneId} 无坐标系登记（coordinateSystem/anchors/entrances 均缺失），空间同步无法核验`,
      };
      if (required) errors.push(issue);
      else { warnings.push(issue); indeterminate = true; }
    }

    // 每份登记表内部合法性 + 合并本场景登记（漂移检测）
    const mergedAnchors = new Map(); // id -> {x,z,fromSegmentId}
    const mergedEntrances = new Map();
    let baseOrigin = null;
    let baseAxisBasis = null;
    for (const view of views) {
      const viewCtx = { sceneId: scene.sceneId, segmentId: view.segmentId };
      const { anchors, entrances } = validateRegistry(view.registry, viewCtx, errors);

      if (view.registry.origin) {
        if (baseOrigin === null) baseOrigin = view.registry.origin;
        else if (baseOrigin !== view.registry.origin) {
          errors.push({
            code: SPACE_SYNC_CODES.COORDINATE_SYSTEM_MISMATCH, ...viewCtx,
            message: `场景 ${scene.sceneId} 坐标系 origin 不一致：「${baseOrigin}」与「${view.registry.origin}」`,
          });
        }
      }
      if (view.registry.axisBasis) {
        if (baseAxisBasis === null) baseAxisBasis = view.registry.axisBasis;
        else if (baseAxisBasis !== view.registry.axisBasis) {
          errors.push({
            code: SPACE_SYNC_CODES.COORDINATE_SYSTEM_MISMATCH, ...viewCtx,
            message: `场景 ${scene.sceneId} 坐标系 axisBasis 不一致：「${baseAxisBasis}」与「${view.registry.axisBasis}」`,
          });
        }
      }
      for (const [id, pos] of anchors) {
        const prev = mergedAnchors.get(id);
        if (prev && !sameCoord(prev, pos)) {
          errors.push({
            code: SPACE_SYNC_CODES.ANCHOR_POSITION_DRIFT, ...viewCtx, anchorId: id,
            message: `场景 ${scene.sceneId} 锚点 ${id} 坐标漂移：(${prev.x},${prev.z}) 与 (${pos.x},${pos.z})`,
          });
        } else if (!prev) {
          mergedAnchors.set(id, { ...pos, fromSegmentId: view.segmentId });
        }
      }
      for (const [id, pos] of entrances) {
        const prev = mergedEntrances.get(id);
        if (prev && !sameCoord(prev, pos)) {
          errors.push({
            code: SPACE_SYNC_CODES.ENTRANCE_POSITION_DRIFT, ...viewCtx, entranceId: id,
            message: `场景 ${scene.sceneId} 出入口 ${id} 坐标漂移：(${prev.x},${prev.z}) 与 (${pos.x},${pos.z})`,
          });
        } else if (!prev) {
          mergedEntrances.set(id, { ...pos, fromSegmentId: view.segmentId });
        }
      }
      view.anchors = anchors;
      view.entrances = entrances;
    }

    // 段登记表缺场景基准锚点（子集登记）-> warning，不阻断
    const baseView = views.find((v) => v.isSceneBase);
    if (baseView) {
      for (const view of views) {
        if (view.isSceneBase) continue;
        for (const id of baseView.anchors.keys()) {
          if (!view.anchors.has(id)) {
            warnings.push({
              code: SPACE_SYNC_CODES.ANCHOR_NOT_IN_SEGMENT,
              sceneId: scene.sceneId, segmentId: view.segmentId, anchorId: id,
              message: `段 ${view.segmentId ?? '(无 id)'} 的坐标登记缺少场景锚点 ${id}`,
            });
          }
        }
      }
    }

    // ---- 引用解析（本场景内）+ revision 收集 ----
    const revisions = new Set();
    if (scene.registry?.revision != null) revisions.add(scene.registry.revision);
    for (const view of scene.segmentViews) {
      const reg = view.registry;
      if (!reg) continue;
      if (reg.revision != null) revisions.add(reg.revision);
      else if (views.length > 0) {
        const issue = {
          code: SPACE_SYNC_CODES.REVISION_MISSING, sceneId: scene.sceneId, segmentId: view.segmentId,
          message: `段 ${view.segmentId ?? '(无 id)'} 未声明 revision，无法核验与场景 ${scene.sceneId} 的版本一致性`,
        };
        if (required) errors.push(issue); else warnings.push(issue);
      }
      const refs = [];
      for (const p of reg.placements) {
        if (!isPlainObject(p)) continue;
        const anchorId = cleanId(p.anchorId);
        const entranceId = cleanId(p.entranceId);
        if (anchorId) refs.push({ kind: 'anchor', id: anchorId });
        if (entranceId) refs.push({ kind: 'entrance', id: entranceId });
      }
      for (const m of reg.movements) {
        if (!isPlainObject(m)) continue;
        for (const key of ['entranceId', 'fromEntranceId', 'toEntranceId']) {
          const entranceId = cleanId(m[key]);
          if (entranceId) refs.push({ kind: 'entrance', id: entranceId });
        }
        const anchorId = cleanId(m.anchorId ?? m.toAnchorId ?? m.fromAnchorId);
        if (anchorId) refs.push({ kind: 'anchor', id: anchorId });
      }
      for (const ref of refs) {
        if (ref.kind === 'anchor' && !mergedAnchors.has(ref.id)) {
          errors.push({
            code: SPACE_SYNC_CODES.ANCHOR_REF_UNKNOWN,
            sceneId: scene.sceneId, segmentId: view.segmentId, anchorId: ref.id,
            message: `段 ${view.segmentId ?? '(无 id)'} 引用的锚点 ${ref.id} 不在场景 ${scene.sceneId} 的登记内`,
          });
        }
        if (ref.kind === 'entrance' && !mergedEntrances.has(ref.id)) {
          errors.push({
            code: SPACE_SYNC_CODES.ENTRANCE_REF_UNKNOWN,
            sceneId: scene.sceneId, segmentId: view.segmentId, entranceId: ref.id,
            message: `段 ${view.segmentId ?? '(无 id)'} 引用的出入口 ${ref.id} 不在场景 ${scene.sceneId} 的登记内`,
          });
        }
      }
    }
    if (revisions.size > 1) {
      errors.push({
        code: SPACE_SYNC_CODES.REVISION_MISMATCH, ...ctx, revisions: [...revisions],
        message: `场景 ${scene.sceneId} 跨段 revision 不一致：${[...revisions].join(' / ')}`,
      });
    }

    sceneSummaries.push({
      sceneId: scene.sceneId,
      segmentIds: [...scene.segmentIds],
      registryViews: views.length,
      anchorCount: mergedAnchors.size,
      entranceCount: mergedEntrances.size,
      origin: baseOrigin,
      axisBasis: baseAxisBasis,
      revisions: [...revisions],
      errorCount: errors.length - sceneErrorsBefore,
      warningCount: warnings.length - sceneWarningsBefore,
      ok: errors.length === sceneErrorsBefore && views.length > 0,
      evidenceOnly: true,
      approved: false,
      autoApproved: false,
      requiresHumanReview: true,
    });
  }

  const status = errors.length > 0 ? 'fail' : indeterminate ? 'indeterminate' : 'needs_human_review';
  return baseResult(status, errors, warnings, sceneSummaries, counts);
}

export const checkSpaceSync = evaluateSpaceSyncGate;
