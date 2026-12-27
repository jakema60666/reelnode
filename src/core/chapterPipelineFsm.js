/**
 * ReelNode P4 — Chapter / Episode Pipeline Finite State Machine (FSM)
 *
 * Models single-chapter / single-episode production as a strictly guarded FSM:
 *   script_ready -> assets_ready -> storyboard_ready -> images_generated
 *   -> videos_generated -> voice_ready -> qc_passed -> exported
 *
 * Integrates with existing completed modules without modifying them:
 * - P1 fixed engines (`getFixedEngine('image')` -> Gemini, `getFixedEngine('video')` -> Flow)
 * - P2 voice pipeline (dialogue dubbing & voice QC gates)
 * - P3 four-view turnaround backfill (asset verification gate)
 * - Anti-self-review & blocking QC gate before `qc_passed`
 */

import { getFixedEngine } from './executorProtocol.js';

export const PIPELINE_SCHEMA_VERSION = '1.0.0';

export const PIPELINE_STATUSES = Object.freeze([
  'idle',
  'in_progress',
  'blocked',
  'rejected',
  'paused',
  'completed',
]);

export const PIPELINE_STAGE_DEFS = Object.freeze([
  Object.freeze({
    id: 'script_ready',
    order: 0,
    label: '剧本就绪',
    shortLabel: '剧本',
    description: '分集剧本与台词结构已就绪，可进入资产准备阶段。',
    moduleRef: 'script',
    engineType: null,
  }),
  Object.freeze({
    id: 'assets_ready',
    order: 1,
    label: '资产就绪',
    shortLabel: '资产',
    description: '角色/场景资产已齐备，衔接 P3 四视图回填校验状态。',
    moduleRef: 'P3',
    engineType: 'image',
  }),
  Object.freeze({
    id: 'storyboard_ready',
    order: 2,
    label: '分镜就绪',
    shortLabel: '分镜',
    description: '分镜切分、双提示词与有序 @引用已校验通过。',
    moduleRef: 'storyboard',
    engineType: null,
  }),
  Object.freeze({
    id: 'images_generated',
    order: 3,
    label: '分镜图生成',
    shortLabel: '生图',
    description: '首帧/分镜图已生成（关联 P1 固定引擎 Gemini）。',
    moduleRef: 'P1-image',
    engineType: 'image',
  }),
  Object.freeze({
    id: 'videos_generated',
    order: 4,
    label: '视频片段生成',
    shortLabel: '视频',
    description: '镜头视频片段已生成（关联 P1 固定引擎 Flow）。',
    moduleRef: 'P1-video',
    engineType: 'video',
  }),
  Object.freeze({
    id: 'voice_ready',
    order: 5,
    label: '配音与声音 QC',
    shortLabel: '配音',
    description: '有台词镜头配音已绑定且声音 QC 无阻断项（关联 P2）。',
    moduleRef: 'P2',
    engineType: null,
  }),
  Object.freeze({
    id: 'qc_passed',
    order: 6,
    label: '整集 QC 通过',
    shortLabel: 'QC',
    description: '整集质量检查与防自审门禁已通过，等待导出交付。',
    moduleRef: 'QC',
    engineType: null,
  }),
  Object.freeze({
    id: 'exported',
    order: 7,
    label: '成片导出交付',
    shortLabel: '导出',
    description: '成片已完成渲染打包并进入交付归档状态。',
    moduleRef: 'export',
    engineType: null,
  }),
]);

export const PIPELINE_STAGES = Object.freeze(PIPELINE_STAGE_DEFS.map((s) => s.id));

export const ALLOWED_FORWARD_EDGES = Object.freeze({
  script_ready: Object.freeze(['assets_ready']),
  assets_ready: Object.freeze(['storyboard_ready']),
  storyboard_ready: Object.freeze(['images_generated']),
  images_generated: Object.freeze(['videos_generated']),
  videos_generated: Object.freeze(['voice_ready']),
  voice_ready: Object.freeze(['qc_passed']),
  qc_passed: Object.freeze(['exported']),
  exported: Object.freeze([]),
});

const STAGE_INDEX = new Map(PIPELINE_STAGE_DEFS.map((s, idx) => [s.id, idx]));
const STAGE_MAP = new Map(PIPELINE_STAGE_DEFS.map((s) => [s.id, s]));

export function getPipelineEngineBadges() {
  const imageEngine = getFixedEngine('image');
  const videoEngine = getFixedEngine('video');
  return {
    image: {
      taskType: 'image',
      provider: imageEngine.provider,
      engineId: imageEngine.engineId,
      label: imageEngine.label || 'Gemini',
      locked: true,
    },
    video: {
      taskType: 'video',
      provider: videoEngine.provider,
      engineId: videoEngine.engineId,
      label: videoEngine.label || 'Flow',
      locked: true,
    },
  };
}

export function getStageDef(stageId) {
  return STAGE_MAP.get(stageId) || null;
}

export function getStageIndex(stageId) {
  return STAGE_INDEX.has(stageId) ? STAGE_INDEX.get(stageId) : -1;
}

export function getNextStage(stageId) {
  const edges = ALLOWED_FORWARD_EDGES[stageId];
  return Array.isArray(edges) && edges.length > 0 ? edges[0] : null;
}

export function getPreviousStage(stageId) {
  const idx = getStageIndex(stageId);
  if (idx <= 0) return null;
  return PIPELINE_STAGES[idx - 1];
}

export function createDefaultGateContext() {
  return {
    scriptLoaded: true,
    missingAssets: 0,
    turnaroundPending: 0,
    turnaroundRejected: 0,
    turnaroundVerified: true,
    missingStoryboardShots: 0,
    promptErrors: 0,
    missingImages: 0,
    missingVideos: 0,
    dialogueShots: 0,
    missingVoiceShots: 0,
    voiceQcBlocking: 0,
    blockingQcIssues: 0,
    selfReviewBlocked: false,
    continuityErrors: 0,
    continuityWarnings: 0,
    dialogueDensityBlocked: false,
    novelToScriptBlocked: false,
    scriptToStoryboardBlocked: false,
    author: 'director-agent',
    reviewer: 'qc-reviewer',
    exportReady: true,
  };
}

export function computeProgressPercent(stageId, status = 'in_progress') {
  const idx = getStageIndex(stageId);
  if (idx < 0) return 0;
  const total = PIPELINE_STAGES.length;
  if (stageId === 'exported' && status === 'completed') return 100;
  return Math.round(((idx + 1) / total) * 100);
}

/**
 * Evaluate guard predicates required before entering `targetStage`.
 */
export function evaluateStageGuards(targetStage, rawContext = {}, state = null) {
  const ctx = { ...createDefaultGateContext(), ...(state?.gateContext || {}), ...(rawContext || {}) };
  const checks = [];

  const pushCheck = (id, label, ok, reason = '', moduleRef = '') => {
    checks.push({ id, label, ok: Boolean(ok), status: ok ? 'pass' : 'fail', reason: ok ? '通过' : reason, moduleRef });
  };
  // Deep-reference: never silently skip a gate — record explicit skipped status.
  const pushSkipped = (id, label, moduleRef = '') => {
    checks.push({ id, label, ok: true, status: 'skipped', reason: '未提供基准数据，显式跳过（非通过）', moduleRef });
  };
  const provided = (k) => (rawContext && k in rawContext) || (state?.gateContext && k in state.gateContext);

  if (targetStage === 'assets_ready') {
    pushCheck('script_loaded', '剧本已载入', ctx.scriptLoaded !== false, '剧本尚未就绪，无法进入资产准备阶段', 'script');
    const n2sBlocked = Boolean(ctx.novelToScriptReport?.blocked || ctx.novelToScriptBlocked === true);
    if (provided('novelToScriptReport') || provided('novelToScriptBlocked')) {
      pushCheck(
        'novel_to_script_gate',
        '小说转剧本门禁通过（对白/冲突/钩子/场次结构）',
        !n2sBlocked,
        ctx.novelToScriptReport?.summary || '小说转剧本门禁未通过',
        'novel-to-script'
      );
    } else if (!provided('novelToScriptReport') && !provided('novelToScriptBlocked')) {
      pushSkipped('novel_to_script_gate','小说转剧本门禁通过（对白/冲突/钩子/场次结构）','novel-to-script');
    }
  }

  if (targetStage === 'storyboard_ready') {
    pushCheck(
      'assets_complete',
      '角色/场景资产齐备',
      Number(ctx.missingAssets || 0) === 0,
      `缺少 ${Number(ctx.missingAssets || 0)} 项角色/场景资产`,
      'assets'
    );
    pushCheck(
      'turnaround_verified',
      'P3 四视图已校验通过',
      ctx.turnaroundVerified !== false &&
        Number(ctx.turnaroundPending || 0) === 0 &&
        Number(ctx.turnaroundRejected || 0) === 0,
      ctx.turnaroundRejected > 0
        ? `存在 ${ctx.turnaroundRejected} 项四视图被驳回，需回填重审`
        : ctx.turnaroundPending > 0
          ? `仍有 ${ctx.turnaroundPending} 项四视图待生成/校验`
          : 'P3 四视图校验未通过',
      'P3'
    );

    const sbContErrs = Number(
      ctx.continuityReport?.errorCount ?? ctx.continuity?.errorCount ?? ctx.continuityErrors ?? 0
    );
    const sbContBlocked = Boolean(ctx.continuityReport?.blocked || ctx.continuity?.blocked || sbContErrs > 0);
    if (provided('continuityReport') || provided('continuity') || provided('continuityErrors')) {
      pushCheck(
        'continuity_check',
        '段间剧情连贯校验无严重断裂',
        !sbContBlocked,
        `检测到 ${sbContErrs || 1} 项严重剧情连贯断裂（error），已拦截进入分镜就绪`,
        'continuity'
      );
    } else pushSkipped('continuity_check','段间剧情连贯校验无严重断裂','continuity');
    const sbDensityBlocked = Boolean(ctx.dialogueDensity?.blocked || ctx.dialogueDensityBlocked === true);
    if (provided('dialogueDensity') || provided('dialogueDensityBlocked')) {
      pushCheck(
        'dialogue_density_gate',
        '原对白密度保留率门禁通过',
        !sbDensityBlocked,
        ctx.dialogueDensity?.issues?.[0]?.message || '对白密度保留率低于阻断阈值且未显式确认删改',
        'dialogue-density'
      );
    } else pushSkipped('dialogue_density_gate','原对白密度保留率门禁通过','dialogue-density');

    const s2sbBlocked = Boolean(ctx.scriptToStoryboardReport?.blocked || ctx.scriptToStoryboardBlocked === true);
    if (provided('scriptToStoryboardReport') || provided('scriptToStoryboardBlocked')) {
      pushCheck(
        'script_to_storyboard_gate',
        '剧本转分镜门禁通过（覆盖率/五字段/顺序/Flow ≤8s）',
        !s2sbBlocked,
        ctx.scriptToStoryboardReport?.summary || '剧本转分镜门禁未通过',
        'script-to-storyboard'
      );
    } else pushSkipped('script_to_storyboard_gate','剧本转分镜门禁通过（覆盖率/五字段/顺序/segment上限）','script-to-storyboard');
    // sensitive high-severity save/order block
    const sensHigh = Number(ctx.sensitiveHighCount ?? ctx.sensitiveReport?.highCount ?? 0);
    if (provided('sensitiveHighCount') || provided('sensitiveReport') || sensHigh>0) {
      pushCheck('sensitive_high_gate','高危敏感表述已改写/确认', sensHigh===0 || ctx.sensitiveConfirmed===true,
        `存在 ${sensHigh} 项 high 敏感表述未改写未确认，阻断下单`,'sensitive');
    } else pushSkipped('sensitive_high_gate','高危敏感表述已改写/确认','sensitive');
  }

  if (targetStage === 'images_generated') {
    pushCheck(
      'storyboard_complete',
      '分镜镜头已齐备',
      Number(ctx.missingStoryboardShots || 0) === 0,
      `缺少 ${Number(ctx.missingStoryboardShots || 0)} 个分镜镜头`,
      'storyboard'
    );
    pushCheck(
      'prompt_valid',
      '分镜提示词合规校验通过',
      Number(ctx.promptErrors || 0) === 0,
      `存在 ${Number(ctx.promptErrors || 0)} 条提示词校验错误`,
      'prompt'
    );
  }

  if (targetStage === 'videos_generated') {
    const imgEngine = getFixedEngine('image');
    pushCheck(
      'images_complete',
      `首帧/分镜图已生成（${imgEngine.label || 'Gemini'}）`,
      Number(ctx.missingImages || 0) === 0,
      `仍有 ${Number(ctx.missingImages || 0)} 张分镜图未生成`,
      'P1-image'
    );
  }

  if (targetStage === 'voice_ready') {
    const vidEngine = getFixedEngine('video');
    pushCheck(
      'videos_complete',
      `镜头视频已生成（${vidEngine.label || 'Flow'}）`,
      Number(ctx.missingVideos || 0) === 0,
      `仍有 ${Number(ctx.missingVideos || 0)} 段视频未生成`,
      'P1-video'
    );
  }

  if (targetStage === 'qc_passed') {
    pushCheck(
      'voice_dubbing_complete',
      '有台词镜头配音已绑定',
      Number(ctx.missingVoiceShots || 0) === 0,
      `存在 ${Number(ctx.missingVoiceShots || 0)} 个有台词镜头缺配音`,
      'P2'
    );
    pushCheck(
      'voice_qc_pass',
      'P2 声音 QC 无阻断项',
      Number(ctx.voiceQcBlocking || 0) === 0,
      `存在 ${Number(ctx.voiceQcBlocking || 0)} 个声音 QC 阻断项`,
      'P2'
    );

    const qcContErrs = Number(
      ctx.continuityReport?.errorCount ?? ctx.continuity?.errorCount ?? ctx.continuityErrors ?? 0
    );
    const qcContBlocked = Boolean(ctx.continuityReport?.blocked || ctx.continuity?.blocked || qcContErrs > 0);
    if (provided('continuityReport') || provided('continuity') || provided('continuityErrors')) {
      pushCheck(
        'continuity_check',
        '整集段间连贯终检无严重断裂',
        !qcContBlocked,
        `检测到 ${qcContErrs || 1} 项严重剧情连贯断裂（error），已拦截进入 QC 通过`,
        'continuity'
      );
    } else pushSkipped('continuity_check','整集段间连贯终检无严重断裂','continuity');
    const qcDensityBlocked = Boolean(ctx.dialogueDensity?.blocked || ctx.dialogueDensityBlocked === true);
    if (provided('dialogueDensity') || provided('dialogueDensityBlocked')) {
      pushCheck(
        'dialogue_density_gate',
        '整集对白密度终检门禁通过',
        !qcDensityBlocked,
        ctx.dialogueDensity?.issues?.[0]?.message || '对白密度保留率低于阻断阈值且未显式确认删改',
        'dialogue-density'
      );
    } else pushSkipped('dialogue_density_gate','整集对白密度终检门禁通过','dialogue-density');
  }

  if (targetStage === 'exported') {
    pushCheck(
      'blocking_qc_zero',
      '整集 QC 无阻断级问题',
      Number(ctx.blockingQcIssues || 0) === 0,
      `存在 ${Number(ctx.blockingQcIssues || 0)} 个阻断级 QC 问题`,
      'QC'
    );
    const sameActorReview =
      Boolean(ctx.author) &&
      Boolean(ctx.reviewer) &&
      String(ctx.author).trim().toLowerCase() === String(ctx.reviewer).trim().toLowerCase();
    pushCheck(
      'anti_self_review',
      '防自审门禁通过',
      ctx.selfReviewBlocked !== true && !sameActorReview,
      sameActorReview
        ? `防自审拦截：提交人 (${ctx.author}) 与审校人 (${ctx.reviewer}) 不能相同`
        : '防自审门禁未通过，需独立审校人批准',
      'anti-self-review'
    );
    pushCheck(
      'export_ready',
      '导出交付打包就绪',
      ctx.exportReady !== false,
      '成片导出资源尚未准备就绪',
      'export'
    );
    const coreProvided = ['novelToScriptReport','scriptToStoryboardReport','continuityReport','dialogueDensity']
      .filter((k)=>provided(k));
    if (ctx.requireCoreGates === true && coreProvided.length < 4) {
      pushCheck('core_gates_not_skipped','核心门禁不得跳过',false,
        `核心门禁数据缺失（已提供 ${coreProvided.length}/4），skipped 不得进入 exported`,'gates');
    } else if (coreProvided.length < 4) {
      pushSkipped('core_gates_not_skipped','核心门禁不得跳过','gates');
    }
    if (ctx.rights === 'internal_test_only' && ctx.internalExport !== true) {
      pushCheck('rights_gate','版权声明门禁',false,'rights=internal_test_only 仅限内部测试，阻断对外导出/发布','rights');
    }
  }

  const failed = checks.filter((c) => !c.ok);
  const skipped = checks.filter((c) => c.status === 'skipped');
  const blockers = failed.map((c) => c.reason);
  const gateSummary = failed.length === 0
    ? `${checks.length}/${checks.length} 门禁通过`
    : `${checks.length - failed.length}/${checks.length} 通过，${failed.length} 阻断`;

  return {
    ok: failed.length === 0,
    targetStage,
    checks,
    passed: checks.filter((c) => c.ok && c.status !== 'skipped'),
    skipped,
    failed,
    blockers,
    gateSummary,
  };
}

function makeAuditId(nowIso, len) {
  const ts = String(nowIso || new Date().toISOString()).replace(/\D/g, '').slice(0, 14);
  return `aud_${ts}_${String(len + 1).padStart(3, '0')}`;
}

export function createSnapshot(state, note = '') {
  return {
    stage: state.stage,
    status: state.status,
    progressPercent: computeProgressPercent(state.stage, state.status),
    blockers: Array.isArray(state.blockers) ? [...state.blockers] : [],
    note: String(note || ''),
    at: new Date().toISOString(),
  };
}

export function createInitialChapterPipelineState(projectId = 'default', opts = {}) {
  const now = opts.now || new Date().toISOString();
  const stage = PIPELINE_STAGES.includes(opts.stage) ? opts.stage : 'script_ready';
  const status = PIPELINE_STATUSES.includes(opts.status) ? opts.status : 'in_progress';
  const gateContext = { ...createDefaultGateContext(), ...(opts.gateContext || {}) };
  const state = {
    schemaVersion: PIPELINE_SCHEMA_VERSION,
    projectId: String(projectId || 'default'),
    chapterId: String(opts.chapterId || 'ep-01'),
    chapterTitle: String(opts.chapterTitle || '第 1 集'),
    stage,
    status,
    progressPercent: computeProgressPercent(stage, status),
    blockers: [],
    engines: getPipelineEngineBadges(),
    gateContext,
    auditLog: [
      {
        id: makeAuditId(now, 0),
        action: 'init',
        from: null,
        to: stage,
        status,
        actor: String(opts.actor || 'system'),
        at: now,
        reason: String(opts.reason || '初始化章节流水线状态机'),
        gateSummary: '初始状态就绪',
        blockers: [],
      },
    ],
    snapshots: [],
    updatedAt: now,
    createdAt: now,
  };
  state.snapshots.push(createSnapshot(state, '初始化快照'));
  return state;
}

export function summarizeChapterPipeline(state) {
  const currentIdx = getStageIndex(state.stage);
  const nextStage = getNextStage(state.stage);
  const prevStage = getPreviousStage(state.stage);
  const nextGate = nextStage ? evaluateStageGuards(nextStage, state.gateContext, state) : null;
  const stages = PIPELINE_STAGE_DEFS.map((def, idx) => {
    let stageStatus = 'pending';
    if (state.stage === 'exported' && state.status === 'completed') {
      stageStatus = 'completed';
    } else if (idx < currentIdx) {
      stageStatus = 'completed';
    } else if (idx === currentIdx) {
      if (state.status === 'blocked') stageStatus = 'blocked';
      else if (state.status === 'rejected') stageStatus = 'rejected';
      else if (state.status === 'paused') stageStatus = 'paused';
      else if (state.status === 'completed') stageStatus = 'completed';
      else stageStatus = 'in_progress';
    }
    return {
      ...def,
      stageStatus,
    };
  });

  const activeDef = getStageDef(state.stage);
  return {
    projectId: state.projectId,
    chapterId: state.chapterId,
    chapterTitle: state.chapterTitle,
    stage: state.stage,
    stageLabel: activeDef?.label || state.stage,
    status: state.status,
    progressPercent: computeProgressPercent(state.stage, state.status),
    nextStage,
    nextStageLabel: nextStage ? getStageDef(nextStage)?.label : null,
    prevStage,
    prevStageLabel: prevStage ? getStageDef(prevStage)?.label : null,
    blockers: Array.isArray(state.blockers) ? state.blockers : [],
    nextGate,
    stages,
    engines: getPipelineEngineBadges(),
    auditCount: Array.isArray(state.auditLog) ? state.auditLog.length : 0,
    updatedAt: state.updatedAt,
  };
}

function appendAuditAndSnapshot(state, entry, note) {
  const auditLog = [...(Array.isArray(state.auditLog) ? state.auditLog : []), entry];
  const next = {
    ...state,
    auditLog: auditLog.slice(-200),
    progressPercent: computeProgressPercent(state.stage, state.status),
    updatedAt: entry.at,
  };
  const snapshots = [...(Array.isArray(state.snapshots) ? state.snapshots : []), createSnapshot(next, note)];
  next.snapshots = snapshots.slice(-50);
  return next;
}

export function transitionChapterStage(state, payload = {}) {
  const now = payload.now || new Date().toISOString();
  const actor = String(payload.actor || 'director-agent');
  const reason = String(payload.reason || '顺序推进至下一阶段');
  const fromStage = state.stage;
  const toStage = payload.to || getNextStage(fromStage);

  if (state.status === 'blocked') {
    return {
      ok: false,
      code: 'STAGE_BLOCKED',
      error: '当前阶段处于阻断状态，请先解除阻断后再推进',
      state,
      summary: summarizeChapterPipeline(state),
    };
  }

  if (state.status === 'paused') {
    return {
      ok: false,
      code: 'STAGE_PAUSED',
      error: '当前流水线已暂停，请先恢复后再推进',
      state,
      summary: summarizeChapterPipeline(state),
    };
  }

  if (!toStage || !STAGE_MAP.has(toStage)) {
    if (fromStage === 'exported' && !payload.to) {
      const completedState = appendAuditAndSnapshot(
        { ...state, status: 'completed', blockers: [] },
        {
          id: makeAuditId(now, state.auditLog?.length || 0),
          action: 'complete',
          from: fromStage,
          to: 'exported',
          status: 'completed',
          actor,
          at: now,
          reason: String(payload.reason || '成片导出与交付已完成'),
          gateSummary: '全部 8 阶段已完成',
          blockers: [],
        },
        '交付完成'
      );
      return {
        ok: true,
        state: completedState,
        summary: summarizeChapterPipeline(completedState),
        auditEntry: completedState.auditLog[completedState.auditLog.length - 1],
      };
    }
    return {
      ok: false,
      code: 'INVALID_STAGE',
      error: `无效的目标阶段: ${String(payload.to)}`,
      state,
      summary: summarizeChapterPipeline(state),
    };
  }

  const allowed = ALLOWED_FORWARD_EDGES[fromStage] || [];
  if (!allowed.includes(toStage)) {
    return {
      ok: false,
      code: 'ILLEGAL_TRANSITION',
      error: `非法状态转移：不允许从 ${fromStage} 跳步到 ${toStage}（仅允许: ${allowed.join(', ') || '无'}）`,
      from: fromStage,
      to: toStage,
      allowed,
      state,
      summary: summarizeChapterPipeline(state),
    };
  }

  const mergedContext = { ...(state.gateContext || {}), ...(payload.gateContext || {}) };
  const gate = evaluateStageGuards(toStage, mergedContext, state);
  if (!gate.ok) {
    const blockedAudit = {
      id: makeAuditId(now, state.auditLog?.length || 0),
      action: 'guard_blocked',
      from: fromStage,
      to: toStage,
      status: state.status,
      actor,
      at: now,
      reason: `门禁拦截：${gate.blockers.join('；')}`,
      gateSummary: gate.gateSummary,
      blockers: gate.blockers,
    };
    const nextWithAudit = appendAuditAndSnapshot(
      { ...state, gateContext: mergedContext, blockers: gate.blockers },
      blockedAudit,
      `门禁拦截: ${toStage}`
    );
    return {
      ok: false,
      code: 'GUARD_BLOCKED',
      error: `前置门禁阻断，无法推进到 ${getStageDef(toStage)?.label || toStage}`,
      gate,
      blockers: gate.blockers,
      state: nextWithAudit,
      summary: summarizeChapterPipeline(nextWithAudit),
      auditEntry: blockedAudit,
    };
  }

  const nextStatus = toStage === 'exported' && payload.markCompleted !== false ? 'completed' : 'in_progress';
  const entry = {
    id: makeAuditId(now, state.auditLog?.length || 0),
    action: 'transition',
    from: fromStage,
    to: toStage,
    status: nextStatus,
    actor,
    at: now,
    reason,
    gateSummary: gate.gateSummary,
    blockers: [],
  };

  const nextState = appendAuditAndSnapshot(
    {
      ...state,
      stage: toStage,
      status: nextStatus,
      gateContext: mergedContext,
      blockers: [],
    },
    entry,
    `推进至 ${getStageDef(toStage)?.label || toStage}`
  );

  return {
    ok: true,
    gate,
    state: nextState,
    summary: summarizeChapterPipeline(nextState),
    auditEntry: entry,
  };
}

export function blockChapterStage(state, payload = {}) {
  const now = payload.now || new Date().toISOString();
  const actor = String(payload.actor || 'director-agent');
  const targetStatus = payload.status === 'paused' ? 'paused' : 'blocked';
  const reason = String(payload.reason || (targetStatus === 'paused' ? '手动暂停流水线' : '检测到阻断问题，暂停推进'));
  const blockers = Array.isArray(payload.blockers) && payload.blockers.length > 0
    ? payload.blockers.map((b) => String(b)).filter(Boolean)
    : [reason];

  const entry = {
    id: makeAuditId(now, state.auditLog?.length || 0),
    action: targetStatus === 'paused' ? 'pause' : 'block',
    from: state.stage,
    to: state.stage,
    status: targetStatus,
    actor,
    at: now,
    reason,
    gateSummary: targetStatus === 'paused' ? '流水线已暂停' : `阻断中（${blockers.length} 项）`,
    blockers,
  };

  const nextState = appendAuditAndSnapshot(
    {
      ...state,
      status: targetStatus,
      blockers,
    },
    entry,
    targetStatus === 'paused' ? '暂停快照' : '阻断快照'
  );

  return {
    ok: true,
    state: nextState,
    summary: summarizeChapterPipeline(nextState),
    auditEntry: entry,
  };
}

export function unblockChapterStage(state, payload = {}) {
  const now = payload.now || new Date().toISOString();
  const actor = String(payload.actor || 'director-agent');
  const reason = String(payload.reason || '阻断项已解除，恢复流转');
  const mergedContext = payload.gateContext
    ? { ...(state.gateContext || {}), ...payload.gateContext }
    : state.gateContext;

  const entry = {
    id: makeAuditId(now, state.auditLog?.length || 0),
    action: 'unblock',
    from: state.stage,
    to: state.stage,
    status: 'in_progress',
    actor,
    at: now,
    reason,
    gateSummary: '已解除阻断',
    blockers: [],
  };

  const nextState = appendAuditAndSnapshot(
    {
      ...state,
      status: 'in_progress',
      blockers: [],
      gateContext: mergedContext,
    },
    entry,
    '解除阻断快照'
  );

  return {
    ok: true,
    state: nextState,
    summary: summarizeChapterPipeline(nextState),
    auditEntry: entry,
  };
}

export function rollbackChapterStage(state, payload = {}) {
  const now = payload.now || new Date().toISOString();
  const actor = String(payload.actor || 'qc-reviewer');
  const fromStage = state.stage;
  const targetStage = payload.to || getPreviousStage(fromStage);

  if (!targetStage || !STAGE_MAP.has(targetStage)) {
    return {
      ok: false,
      code: 'CANNOT_ROLLBACK',
      error: '当前已在初始阶段，无法继续打回上一阶段',
      state,
      summary: summarizeChapterPipeline(state),
    };
  }

  const fromIdx = getStageIndex(fromStage);
  const toIdx = getStageIndex(targetStage);
  if (toIdx >= fromIdx) {
    return {
      ok: false,
      code: 'ILLEGAL_ROLLBACK',
      error: `回滚目标必须早于当前阶段（当前: ${fromStage}，目标: ${targetStage}）`,
      state,
      summary: summarizeChapterPipeline(state),
    };
  }

  const reason = String(payload.reason || `打回至 ${getStageDef(targetStage)?.label || targetStage} 重做`);
  const nextStatus = payload.status === 'in_progress' ? 'in_progress' : 'rejected';
  const entry = {
    id: makeAuditId(now, state.auditLog?.length || 0),
    action: 'rollback',
    from: fromStage,
    to: targetStage,
    status: nextStatus,
    actor,
    at: now,
    reason,
    gateSummary: `回滚至 ${getStageDef(targetStage)?.shortLabel || targetStage}`,
    blockers: Array.isArray(payload.blockers) ? payload.blockers.map(String) : [],
  };

  const nextState = appendAuditAndSnapshot(
    {
      ...state,
      stage: targetStage,
      status: nextStatus,
      blockers: entry.blockers,
    },
    entry,
    `打回重做: ${targetStage}`
  );

  return {
    ok: true,
    state: nextState,
    summary: summarizeChapterPipeline(nextState),
    auditEntry: entry,
  };
}

export function resetChapterPipeline(state, payload = {}) {
  const now = payload.now || new Date().toISOString();
  const actor = String(payload.actor || 'director-agent');
  const reason = String(payload.reason || '重置章节流水线至初始阶段');
  const fresh = createInitialChapterPipelineState(state?.projectId || payload.projectId || 'default', {
    chapterId: payload.chapterId || state?.chapterId || 'ep-01',
    chapterTitle: payload.chapterTitle || state?.chapterTitle || '第 1 集',
    gateContext: payload.gateContext || createDefaultGateContext(),
    actor,
    reason,
    now,
  });

  if (payload.keepHistory === true && Array.isArray(state?.auditLog)) {
    fresh.auditLog = [
      ...state.auditLog.slice(-190),
      {
        id: makeAuditId(now, state.auditLog.length),
        action: 'reset',
        from: state.stage,
        to: 'script_ready',
        status: 'in_progress',
        actor,
        at: now,
        reason,
        gateSummary: '已重置',
        blockers: [],
      },
    ];
  }

  return {
    ok: true,
    state: fresh,
    summary: summarizeChapterPipeline(fresh),
    auditEntry: fresh.auditLog[fresh.auditLog.length - 1],
  };
}
