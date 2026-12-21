import { estimateVideoAdapterCost } from './videoRegistry.mjs';

/**
 * 一键无头流水线：支持 --dry-run（零付费调用）、--budget 预算上限阻断、断点续跑（跳过已完成 Take）
 */
export async function runHeadlessPipeline(project, opts = {}) {
  const { dryRun = false, budgetUsd = 10, executeNode = null } = opts;
  const targets = (project.nodes || []).filter((n) => n.type === 'video' || n.type === 'image');
  let estimatedCost = 0;
  const skipped = [];
  const planned = [];

  for (const n of targets) {
    if (n.data?.status === 'done') {
      skipped.push(n.id);
      continue;
    }
    const cost = n.type === 'video'
      ? estimateVideoAdapterCost(n.data?.model || 'veo-3.1-generate-preview', n.data?.duration || 5, n.data?.resolution || '1080p')
      : 0.04;
    estimatedCost += cost;
    planned.push({ id: n.id, type: n.type, cost });
  }
  estimatedCost = Number(estimatedCost.toFixed(4));

  if (estimatedCost > budgetUsd) {
    return { ok: false, reason: 'BUDGET_EXCEEDED', estimatedCost, budgetUsd, skipped, planned, paidCalls: 0 };
  }
  if (dryRun) {
    return { ok: true, dryRun: true, estimatedCost, budgetUsd, skipped, planned, paidCalls: 0 };
  }
  let paidCalls = 0;
  const completed = [];
  for (const p of planned) {
    if (executeNode) await executeNode(p);
    paidCalls += 1;
    completed.push(p.id);
  }
  return { ok: true, dryRun: false, estimatedCost, skipped, completed, paidCalls };
}
