import {
  checkVideoDispatch,
  checkImageQuota,
  checkWardrobeLock,
  checkFinalQc,
  dialogueTextOf,
} from './dispatchGates.js';
// 聊天派活→ReelNode订单→门禁→外部agent任务单→回填→QC→拼接
export function createOrder(pkg = {}) {
  const gates = [checkVideoDispatch(pkg), checkWardrobeLock(pkg?.characters, pkg?.shots)];
  const errors = gates.flatMap((g) => g.errors || []);
  if (errors.length) return { ok: false, code: 'ORDER_GATE_BLOCKED', errors };
  const tasks = [];
  for (const seg of pkg.segments || []) {
    const shots = Array.isArray(seg?.shots) ? seg.shots : [];
    tasks.push({
      type: 'video',
      engine: seg.engine || 'flow',
      segmentId: seg.id,
      ...(seg.firstFrame ? { firstFrame: seg.firstFrame } : {}),
      ...(seg.seamMode ? { seamMode: seg.seamMode } : {}),
      ...(seg.tailFrame ? { tailFrame: seg.tailFrame } : {}),
      ...(Array.isArray(seg.referenceImages) && seg.referenceImages.length ? { referenceImages: seg.referenceImages } : {}),
      dialogue: shots.map((s) => dialogueTextOf(s)),
      status: 'pending',
    });
  }
  return { ok: true, order: { id: pkg.id || 'order', status: 'dispatched', tasks } };
}
export function planImages(pkg = {}, pools = []) {
  const images = Array.isArray(pkg?.images) ? pkg.images : [];
  const q = checkImageQuota(pools, images.length);
  if (!q.ok) return { ok: false, code: 'QUOTA_BLOCKED', errors: q.errors };
  return { ok: true, tasks: images.map((i) => ({ type: 'image', engine: i.engine || 'gemini', id: i.id, status: 'pending' })) };
}
export function acceptResult(order, taskId, artifact) {
  const t = order?.tasks?.find((x) => x.segmentId === taskId || x.id === taskId);
  if (!t) return { ok: false, errors: ['任务不存在'] };
  t.status = 'done';
  t.artifact = artifact;
  order.status = order.tasks.every((x) => x.status === 'done') ? 'qc' : 'running';
  return { ok: true, order };
}
export function finishOrder(order, qc = {}) {
  const g = checkFinalQc(qc);
  if (!g.ok) return { ok: false, code: g.code, errors: g.errors };
  order.status = 'stitched';
  return { ok: true, order };
}
