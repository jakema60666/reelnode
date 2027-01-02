import {
  checkVideoDispatch,
  checkImageQuota,
  checkWardrobeLock,
  checkFinalQc,
  dialogueTextOf,
  checkPreGenerationGate,
} from './dispatchGates.js';
import { buildEscalationPlan, approveEscalationPlan } from './bridgeShotEscalation.js';

function nowIso() {
  return new Date().toISOString();
}

function normalizeArtifactPath(artifact) {
  if (typeof artifact === 'string') return artifact.trim();
  if (artifact && typeof artifact === 'object') {
    const p = artifact.path ?? artifact.relPath ?? artifact.relativePath ?? artifact.filePath;
    if (typeof p === 'string') return p.trim();
  }
  return '';
}

export function validateStitchOutput(stitch) {
  const errors = [];
  if (!stitch || typeof stitch !== 'object') {
    return {
      ok: false,
      code: 'STITCH_OUTPUT_INVALID',
      errors: ['缺少成片拼接校验结果'],
    };
  }
  const outputPath = typeof stitch.path === 'string' ? stitch.path.trim() : '';
  if (!outputPath) errors.push('成片路径不能为空');
  if (stitch.exists !== true) errors.push('成片文件不存在');
  const bytes = Number(stitch.bytes);
  if (!Number.isFinite(bytes) || bytes <= 0) errors.push('成片文件为空或大小无效');
  const durationSec = Number(stitch.durationSec);
  if (!Number.isFinite(durationSec) || durationSec <= 0) errors.push('成片时长无效（必须大于 0）');
  if (errors.length) {
    return { ok: false, code: 'STITCH_OUTPUT_INVALID', errors };
  }
  return {
    ok: true,
    output: {
      path: outputPath,
      ...(typeof stitch.relativePath === 'string' && stitch.relativePath.trim()
        ? { relativePath: stitch.relativePath.trim() }
        : {}),
      bytes,
      durationSec,
      ...(typeof stitch.sha256 === 'string' && stitch.sha256.trim() ? { sha256: stitch.sha256.trim() } : {}),
      ...(Number.isInteger(Number(stitch.clipCount)) && Number(stitch.clipCount) > 0
        ? { clipCount: Number(stitch.clipCount) }
        : {}),
      verifiedAt: typeof stitch.verifiedAt === 'string' && stitch.verifiedAt.trim()
        ? stitch.verifiedAt.trim()
        : nowIso(),
    },
  };
}

// 聊天派活→ReelNode订单→门禁→外部agent任务单→回填→QC→拼接
export function createOrder(pkg = {}) {
  const preGate = checkPreGenerationGate(pkg);
  const gates = [checkVideoDispatch(pkg), checkWardrobeLock(pkg?.characters, pkg?.shots), preGate];
  const errors = gates.flatMap((g) => g.errors || []);
  const segments = Array.isArray(pkg?.segments) ? pkg.segments : [];
  const seenIds = new Set();
  for (const seg of segments) {
    if (!seg || typeof seg !== 'object') continue;
    const sid = typeof seg.id === 'string' ? seg.id.trim() : '';
    if (!sid) {
      errors.push('段 ID 不能为空');
      continue;
    }
    if (seenIds.has(sid)) {
      errors.push(`段 ID 重复：${sid}`);
    } else {
      seenIds.add(sid);
    }
  }
  if (errors.length) return { ok: false, code: 'ORDER_GATE_BLOCKED', errors };
  const tasks = [];
  for (const seg of segments) {
    if (!seg || typeof seg !== 'object') continue;
    const shots = Array.isArray(seg?.shots) ? seg.shots : [];
    tasks.push({
      type: 'video',
      engine: seg.engine || 'flow',
      segmentId: String(seg.id).trim(),
      ...(seg.firstFrame ? { firstFrame: seg.firstFrame } : {}),
      ...(seg.seamMode ? { seamMode: seg.seamMode } : {}),
      ...(seg.tailFrame ? { tailFrame: seg.tailFrame } : {}),
      ...(Array.isArray(seg.referenceImages) && seg.referenceImages.length ? { referenceImages: seg.referenceImages } : {}),
      dialogue: shots.map((s) => dialogueTextOf(s)),
      status: 'pending',
    });
  }
  const projectId = typeof pkg.projectId === 'string' && pkg.projectId.trim()
    ? pkg.projectId.trim()
    : undefined;
  const ts = nowIso();
  return {
    ok: true,
    order: {
      id: pkg.id || 'order',
      ...(projectId ? { projectId } : {}),
      status: 'dispatched',
      revision: 1,
      createdAt: ts,
      updatedAt: ts,
      tasks,
      preGeneration: {
        genreProfile: preGate.genreProfile,
        warnings: preGate.warnings,
        causal: preGate.causal,
        pronunciation: preGate.pronunciation,
      },
    },
    warnings: preGate.warnings,
  };
}

// 桥镜只提案不入队；用户批准后才插入待派发任务，下游标 stale 不自动重跑
export function proposeBridgeTask(order, input = {}) {
  if (!order || !Array.isArray(order.tasks)) return { ok: false, code: 'ORDER_INVALID', errors: ['订单无效'] };
  let plan;
  try {
    plan = buildEscalationPlan({
      ...input,
      anchorId: input.anchorId || input.anchorShotId || input.segmentId,
      existingIds: order.tasks.map((t) => t.segmentId || t.id),
    });
  } catch (e) { return { ok: false, code: e.code || 'BRIDGE_PROPOSAL_INVALID', errors: [e.message] }; }
  plan = { ...plan, id: input.id || `bridge-${(order.bridgeProposals || []).length + 1}-${plan.anchorId}` };
  order.bridgeProposals = [...(order.bridgeProposals || []), plan];
  order.updatedAt = nowIso();
  return { ok: true, order, proposal: plan };
}
export function applyApprovedBridgeProposal(order, proposalId, actor) {
  const plan = (order?.bridgeProposals || []).find((p) => p.id === proposalId || p.planId === proposalId);
  if (!plan) return { ok: false, code: 'PROPOSAL_NOT_FOUND', errors: ['桥镜提案不存在'] };
  let approved;
  try { approved = approveEscalationPlan(plan, actor); } catch (e) {
    return { ok: false, code: e.code || 'APPROVER_NOT_USER', errors: [e.message] };
  }
  order.bridgeProposals = order.bridgeProposals.map((p) => (p === plan ? approved : p));
  const childIds = approved.childIds || approved.bridgeShotIds || approved.allocatedIds || [];
  const anchorIdx = order.tasks.findIndex((t) => (t.segmentId || t.id) === (approved.anchorShotId || approved.anchorId));
  const insertAt = anchorIdx >= 0 ? anchorIdx + 1 : order.tasks.length;
  const newTasks = childIds.map((id) => ({ type: 'video', engine: 'flow', segmentId: id, dialogue: [], status: 'pending', bridgeShot: true }));
  order.tasks.splice(insertAt, 0, ...newTasks);
  order.tasks.slice(insertAt + newTasks.length).forEach((t) => { t.stalePendingConfirmation = true; });
  if (order.status === 'qc') order.status = 'running';
  order.updatedAt = nowIso();
  return { ok: true, order, proposal: approved };
}

export function planImages(pkg = {}, pools = []) {
  const images = Array.isArray(pkg?.images) ? pkg.images : [];
  const q = checkImageQuota(pools, images.length);
  if (!q.ok) return { ok: false, code: 'QUOTA_BLOCKED', errors: q.errors };
  return { ok: true, tasks: images.map((i) => ({ type: 'image', engine: i.engine || 'gemini', id: i.id, status: 'pending' })) };
}

export function acceptResult(order, taskId, artifact, opts = {}) {
  if (!order || !Array.isArray(order.tasks)) {
    return { ok: false, code: 'ORDER_INVALID', errors: ['订单无效'] };
  }
  if (order.status === 'stitched') {
    return { ok: false, code: 'ORDER_ALREADY_FINISHED', errors: ['订单已完成拼接，禁止继续回填'] };
  }
  if (typeof taskId !== 'string' || !taskId.trim()) {
    return { ok: false, code: 'TASK_NOT_FOUND', errors: ['任务不存在'] };
  }
  const artifactStr = normalizeArtifactPath(artifact);
  if (!artifactStr) {
    return { ok: false, code: 'ARTIFACT_INVALID', errors: ['产物路径不能为空'] };
  }
  const t = order.tasks.find((x) => x.segmentId === taskId || x.id === taskId);
  if (!t) return { ok: false, code: 'TASK_NOT_FOUND', errors: ['任务不存在'] };
  const ts = nowIso();
  t.status = 'done';
  t.artifact = artifactStr;
  if (opts && opts.artifactMeta && typeof opts.artifactMeta === 'object') {
    t.artifactMeta = { ...opts.artifactMeta };
  }
  t.updatedAt = ts;
  order.status = order.tasks.every((x) => x.status === 'done') ? 'qc' : 'running';
  order.updatedAt = ts;
  return { ok: true, order };
}

export function finishOrder(order, qc = {}, stitch = null) {
  if (!order || !Array.isArray(order.tasks) || order.tasks.length === 0) {
    return { ok: false, code: 'ORDER_TASKS_INCOMPLETE', errors: ['订单无有效任务'] };
  }
  if (order.status === 'stitched') {
    return { ok: false, code: 'ORDER_ALREADY_FINISHED', errors: ['订单已完成拼接'] };
  }
  const incomplete = order.tasks.filter((t) => t?.status !== 'done' || !normalizeArtifactPath(t?.artifact));
  if (incomplete.length) {
    const ids = incomplete.map((t) => t?.segmentId || t?.id || 'UNKNOWN').join(', ');
    return {
      ok: false,
      code: 'ORDER_TASKS_INCOMPLETE',
      errors: [`存在未完成或缺少产物的任务：${ids}`],
    };
  }
  const g = checkFinalQc(qc || {});
  if (!g.ok) return { ok: false, code: g.code, errors: g.errors };
  const s = validateStitchOutput(stitch);
  if (!s.ok) return { ok: false, code: s.code, errors: s.errors };
  const ts = nowIso();
  order.status = 'stitched';
  order.qc = { ...qc };
  order.output = s.output;
  order.finishedAt = ts;
  order.updatedAt = ts;
  return { ok: true, order };
}
