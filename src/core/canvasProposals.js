/**
 * ReelNode - canvasProposals.js
 * P0-3 提案审批协议（纯函数、零依赖、不可变深拷贝）。
 *
 * 职责：
 * 1. 定义 MCP 画布协议工具常量（只读/编译/预检/建提案/查回执，不直接落库）。
 * 2. 对前后两份画布文档做确定性分组 Diff（节点按 type，边归入 edge）。
 * 3. 创建提案、执行非自批逐组审批并派生提案总状态。
 * 4. 仅在批准后原子应用变更并产出可追溯回执（CAS 修订校验 + 冲突整批回滚）。
 */

/**
 * 内部深拷贝工具，确保所有输入与输出互不共享可变引用。
 */
function deepClone(value) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (Array.isArray(value)) {
    return value.map((item) => deepClone(item));
  }
  const out = {};
  for (const key of Object.keys(value)) {
    out[key] = deepClone(value[key]);
  }
  return out;
}

/**
 * 内部稳定 JSON 序列化（递归排序对象键、数组保序），用于确定性深比较。
 */
function stableStringify(value) {
  if (value === undefined) {
    return undefined;
  }
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'bigint') {
      return JSON.stringify(value.toString());
    }
    return JSON.stringify(value);
  }
  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }
  if (Array.isArray(value)) {
    const items = value.map((item) => {
      const s = stableStringify(item);
      return s === undefined ? 'null' : s;
    });
    return `[${items.join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  const pairs = [];
  for (const key of keys) {
    const s = stableStringify(value[key]);
    if (s !== undefined) {
      pairs.push(`${JSON.stringify(key)}:${s}`);
    }
  }
  return `{${pairs.join(',')}}`;
}

function compareStrings(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  if (sa < sb) return -1;
  if (sa > sb) return 1;
  return 0;
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function deepEqual(a, b) {
  return stableStringify(a) === stableStringify(b);
}

const VALID_OPS = Object.freeze(['add', 'update', 'remove']);

/**
 * 5 个 MCP 画布协议工具常量。
 * mutatesCanvas 全为 false：提案工具只生成提案，不直接修改画布文档；
 * requiresApproval 全为 false：审批是人类对提案组的动作，而非 MCP 工具调用本身。
 */
export const MCP_CANVAS_TOOLS = Object.freeze([
  Object.freeze({
    name: 'canvas.read_document',
    category: 'read',
    description: 'Read current canvas document snapshot and revision metadata.',
    mutatesCanvas: false,
    requiresApproval: false,
  }),
  Object.freeze({
    name: 'canvas.compile_protocol',
    category: 'compile',
    description: 'Compile canvas nodes into protocol-neutral execution payloads.',
    mutatesCanvas: false,
    requiresApproval: false,
  }),
  Object.freeze({
    name: 'canvas.preflight',
    category: 'preflight',
    description: 'Validate canvas structure, constraints, and references before proposing changes.',
    mutatesCanvas: false,
    requiresApproval: false,
  }),
  Object.freeze({
    name: 'canvas.create_proposal',
    category: 'proposal',
    description: 'Create a reviewable grouped diff proposal without mutating the canvas.',
    mutatesCanvas: false,
    requiresApproval: false,
  }),
  Object.freeze({
    name: 'canvas.get_receipt',
    category: 'receipt',
    description: 'Retrieve the approval and apply receipt for a canvas proposal.',
    mutatesCanvas: false,
    requiresApproval: false,
  }),
]);

/**
 * 按工具名查询 MCP 画布工具定义，未命中返回 null。
 */
export function getMcpCanvasTool(name) {
  if (typeof name !== 'string' || name.length === 0) {
    return null;
  }
  return MCP_CANVAS_TOOLS.find((tool) => tool.name === name) ?? null;
}

/**
 * 提案生命周期状态集合。
 */
export const PROPOSAL_STATUSES = Object.freeze([
  'pending',
  'in_review',
  'partially_approved',
  'approved',
  'rejected',
]);

function computeChangedFields(beforeItem, afterItem) {
  const keys = new Set([
    ...Object.keys(beforeItem || {}),
    ...Object.keys(afterItem || {}),
  ]);
  const changed = [];
  for (const key of keys) {
    if (!deepEqual(beforeItem?.[key], afterItem?.[key])) {
      changed.push(key);
    }
  }
  return changed.sort(compareStrings);
}

function groupTitleForKind(kind) {
  if (kind === 'edge') {
    return 'Edge changes';
  }
  return `Node changes (${kind})`;
}

/**
 * 对比前后两份画布文档，按 kind 分组生成确定性 diff groups。
 * 节点按 node.type（缺省 'node'）分组，边统一归入 'edge'。
 */
export function diffCanvasDocuments(beforeDoc = {}, afterDoc = {}) {
  const beforeNodes = Array.isArray(beforeDoc?.nodes) ? beforeDoc.nodes : [];
  const afterNodes = Array.isArray(afterDoc?.nodes) ? afterDoc.nodes : [];
  const beforeEdges = Array.isArray(beforeDoc?.edges) ? beforeDoc.edges : [];
  const afterEdges = Array.isArray(afterDoc?.edges) ? afterDoc.edges : [];

  const groupMap = new Map();

  function pushChange(kind, change) {
    const groupId = `group:${kind}`;
    let group = groupMap.get(groupId);
    if (!group) {
      group = {
        groupId,
        kind,
        title: groupTitleForKind(kind),
        changes: [],
      };
      groupMap.set(groupId, group);
    }
    group.changes.push(change);
  }

  function diffCollection(beforeList, afterList, targetType) {
    const beforeMap = new Map();
    const afterMap = new Map();

    for (const item of beforeList) {
      if (item && item.id != null) {
        beforeMap.set(String(item.id), item);
      }
    }
    for (const item of afterList) {
      if (item && item.id != null) {
        afterMap.set(String(item.id), item);
      }
    }

    const allIds = new Set([...beforeMap.keys(), ...afterMap.keys()]);

    for (const id of allIds) {
      const beforeItem = beforeMap.get(id);
      const afterItem = afterMap.get(id);

      if (!beforeItem && afterItem) {
        const kind = targetType === 'edge' ? 'edge' : (afterItem.type || 'node');
        const clonedAfter = deepClone(afterItem);
        pushChange(kind, {
          changeId: `change:${targetType}:${id}:add`,
          op: 'add',
          targetType,
          targetId: id,
          before: null,
          after: clonedAfter,
          changedFields: Object.keys(clonedAfter).sort(compareStrings),
        });
      } else if (beforeItem && !afterItem) {
        const kind = targetType === 'edge' ? 'edge' : (beforeItem.type || 'node');
        const clonedBefore = deepClone(beforeItem);
        pushChange(kind, {
          changeId: `change:${targetType}:${id}:remove`,
          op: 'remove',
          targetType,
          targetId: id,
          before: clonedBefore,
          after: null,
          changedFields: Object.keys(clonedBefore).sort(compareStrings),
        });
      } else if (beforeItem && afterItem && !deepEqual(beforeItem, afterItem)) {
        const kind = targetType === 'edge'
          ? 'edge'
          : (afterItem.type || beforeItem.type || 'node');
        pushChange(kind, {
          changeId: `change:${targetType}:${id}:update`,
          op: 'update',
          targetType,
          targetId: id,
          before: deepClone(beforeItem),
          after: deepClone(afterItem),
          changedFields: computeChangedFields(beforeItem, afterItem),
        });
      }
    }
  }

  diffCollection(beforeNodes, afterNodes, 'node');
  diffCollection(beforeEdges, afterEdges, 'edge');

  const groups = Array.from(groupMap.values());
  groups.sort((a, b) => compareStrings(a.groupId, b.groupId));
  for (const group of groups) {
    group.changes.sort((a, b) => {
      const idCmp = compareStrings(a.targetId, b.targetId);
      if (idCmp !== 0) return idCmp;
      const typeCmp = compareStrings(a.targetType, b.targetType);
      if (typeCmp !== 0) return typeCmp;
      return compareStrings(a.changeId, b.changeId);
    });
  }

  return groups;
}

/**
 * 创建画布提案对象并计算 summary 汇总统计。
 */
export function createCanvasProposal(input) {
  if (!input || typeof input !== 'object') {
    throw new TypeError('Proposal input must be an object');
  }
  const {
    id,
    projectId,
    proposerId,
    title = null,
    baseRevision = null,
    groups,
    createdAt = null,
  } = input;

  if (!isNonEmptyString(id)) {
    throw new TypeError('Proposal id must be a non-empty string');
  }
  if (!isNonEmptyString(projectId)) {
    throw new TypeError('Proposal projectId must be a non-empty string');
  }
  if (!isNonEmptyString(proposerId)) {
    throw new TypeError('Proposal proposerId must be a non-empty string');
  }
  if (!Array.isArray(groups) || groups.length === 0) {
    throw new TypeError('Proposal groups must be a non-empty array');
  }

  const seenGroupIds = new Set();
  let changeCount = 0;
  let addCount = 0;
  let updateCount = 0;
  let removeCount = 0;

  const normalizedGroups = groups.map((group) => {
    if (!group || typeof group !== 'object') {
      throw new TypeError('Each proposal group must be an object');
    }
    if (!isNonEmptyString(group.groupId)) {
      throw new TypeError('Each proposal group must have a non-empty groupId');
    }
    if (seenGroupIds.has(group.groupId)) {
      throw new TypeError(`Duplicate groupId: ${group.groupId}`);
    }
    seenGroupIds.add(group.groupId);

    if (!Array.isArray(group.changes) || group.changes.length === 0) {
      throw new TypeError(`Group ${group.groupId} must contain a non-empty changes array`);
    }

    const clonedChanges = group.changes.map((change) => {
      if (!change || typeof change !== 'object') {
        throw new TypeError(`Each change in group ${group.groupId} must be an object`);
      }
      if (!VALID_OPS.includes(change.op)) {
        throw new TypeError(`Invalid change op "${change.op}" in group ${group.groupId}`);
      }
      changeCount += 1;
      if (change.op === 'add') addCount += 1;
      else if (change.op === 'update') updateCount += 1;
      else if (change.op === 'remove') removeCount += 1;
      return deepClone(change);
    });

    return {
      groupId: group.groupId,
      kind: group.kind ?? null,
      title: group.title ?? null,
      status: 'pending',
      changes: clonedChanges,
      review: null,
    };
  });

  return {
    id,
    projectId,
    proposerId,
    title: title ?? null,
    baseRevision: baseRevision ?? null,
    status: 'pending',
    createdAt: createdAt ?? null,
    groups: normalizedGroups,
    summary: {
      groupCount: normalizedGroups.length,
      changeCount,
      addCount,
      updateCount,
      removeCount,
    },
  };
}

function deriveProposalStatus(groups) {
  let approved = 0;
  let rejected = 0;
  let pending = 0;
  for (const group of groups) {
    if (group.status === 'approved') approved += 1;
    else if (group.status === 'rejected') rejected += 1;
    else pending += 1;
  }
  const total = groups.length;
  if (approved === total) return 'approved';
  if (rejected === total) return 'rejected';
  if (approved > 0 && (pending > 0 || rejected > 0)) return 'partially_approved';
  if (approved === 0 && rejected > 0 && pending > 0) return 'in_review';
  return 'pending';
}

/**
 * 审核提案中的指定分组。禁止提案者自审（无论 approve 或 reject）。
 */
export function reviewProposalGroup(proposal, options = {}) {
  const {
    groupId,
    reviewerId,
    decision,
    reviewedAt = null,
    note = null,
  } = options || {};

  if (!isNonEmptyString(reviewerId)) {
    return {
      ok: false,
      status: 400,
      code: 'REVIEWER_REQUIRED',
      message: 'reviewerId is required',
      proposal: deepClone(proposal),
    };
  }

  if (decision !== 'approve' && decision !== 'reject') {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_DECISION',
      message: 'decision must be "approve" or "reject"',
      proposal: deepClone(proposal),
    };
  }

  if (reviewerId === proposal?.proposerId) {
    return {
      ok: false,
      status: 403,
      code: 'SELF_REVIEW_FORBIDDEN',
      message: 'Proposer cannot review their own proposal',
      proposal: deepClone(proposal),
    };
  }

  const nextProposal = deepClone(proposal);
  const targetGroup = nextProposal.groups.find((g) => g.groupId === groupId);

  if (!targetGroup) {
    return {
      ok: false,
      status: 404,
      code: 'GROUP_NOT_FOUND',
      message: `Proposal group not found: ${groupId}`,
      proposal: deepClone(proposal),
    };
  }

  if (targetGroup.status !== 'pending') {
    return {
      ok: false,
      status: 409,
      code: 'GROUP_ALREADY_REVIEWED',
      message: `Proposal group already reviewed: ${groupId}`,
      proposal: deepClone(proposal),
    };
  }

  targetGroup.status = decision === 'approve' ? 'approved' : 'rejected';
  targetGroup.review = {
    reviewerId,
    decision,
    reviewedAt: reviewedAt ?? null,
    note: note ?? null,
  };
  nextProposal.status = deriveProposalStatus(nextProposal.groups);

  return {
    ok: true,
    proposal: nextProposal,
  };
}

/**
 * 构建提案审批/落库回执。
 */
export function createProposalReceipt(proposal, applyResult = null) {
  const groups = Array.isArray(proposal?.groups) ? proposal.groups : [];
  const approvedGroupIds = [];
  const rejectedGroupIds = [];
  const pendingGroupIds = [];

  for (const group of groups) {
    if (group.status === 'approved') approvedGroupIds.push(group.groupId);
    else if (group.status === 'rejected') rejectedGroupIds.push(group.groupId);
    else pendingGroupIds.push(group.groupId);
  }

  return {
    proposalId: proposal.id,
    projectId: proposal.projectId,
    proposerId: proposal.proposerId,
    status: proposal.status,
    groupCount: groups.length,
    approvedGroupIds,
    rejectedGroupIds,
    pendingGroupIds,
    appliedGroupIds: Array.isArray(applyResult?.appliedGroupIds)
      ? deepClone(applyResult.appliedGroupIds)
      : [],
    appliedRevision: applyResult?.ok ? applyResult.document.revision : null,
  };
}

/**
 * 将提案中已批准（status==='approved'）的分组原子应用到画布文档。
 * 任一版本冲突或变更冲突时整批不落库，并返回原文档深拷贝。
 */
export function applyApprovedProposal(document, proposal, { appliedAt = null, actorId = null } = {}) {
  void appliedAt;
  void actorId;

  const groups = Array.isArray(proposal?.groups) ? proposal.groups : [];
  const allGroupIds = groups.map((g) => g.groupId);

  if (
    proposal?.baseRevision != null
    && document?.revision != null
    && proposal.baseRevision !== document.revision
  ) {
    return {
      ok: false,
      status: 409,
      code: 'REVISION_CONFLICT',
      message: `Expected revision ${proposal.baseRevision}, got ${document.revision}`,
      document: deepClone(document),
      appliedGroupIds: [],
      skippedGroupIds: allGroupIds,
    };
  }

  const approvedGroups = groups.filter((g) => g.status === 'approved');
  const skippedGroupIds = groups
    .filter((g) => g.status !== 'approved')
    .map((g) => g.groupId);

  if (approvedGroups.length === 0) {
    return {
      ok: false,
      status: 422,
      code: 'NO_APPROVED_GROUPS',
      message: 'Proposal has no approved groups to apply',
      document: deepClone(document),
      appliedGroupIds: [],
      skippedGroupIds,
    };
  }

  const baseNodes = Array.isArray(document?.nodes) ? document.nodes : [];
  const baseEdges = Array.isArray(document?.edges) ? document.edges : [];

  const nodeList = deepClone(baseNodes);
  const edgeList = deepClone(baseEdges);
  const nodeIndex = new Map(nodeList.map((n, i) => [String(n.id), i]));
  const edgeIndex = new Map(edgeList.map((e, i) => [String(e.id), i]));

  const conflicts = [];

  for (const group of approvedGroups) {
    for (const change of group.changes) {
      const targetId = String(change.targetId);
      const isEdge = change.targetType === 'edge';
      const list = isEdge ? edgeList : nodeList;
      const indexMap = isEdge ? edgeIndex : nodeIndex;
      const existingIdx = indexMap.get(targetId);

      if (change.op === 'add') {
        if (existingIdx !== undefined) {
          conflicts.push({
            groupId: group.groupId,
            changeId: change.changeId,
            targetId: change.targetId,
            reason: 'TARGET_ALREADY_EXISTS',
          });
        } else {
          indexMap.set(targetId, list.length);
          list.push(deepClone(change.after));
        }
      } else if (change.op === 'update') {
        if (existingIdx === undefined) {
          conflicts.push({
            groupId: group.groupId,
            changeId: change.changeId,
            targetId: change.targetId,
            reason: 'TARGET_NOT_FOUND',
          });
        } else {
          list[existingIdx] = deepClone(change.after);
        }
      } else if (change.op === 'remove') {
        if (existingIdx === undefined) {
          conflicts.push({
            groupId: group.groupId,
            changeId: change.changeId,
            targetId: change.targetId,
            reason: 'TARGET_NOT_FOUND',
          });
        } else {
          list[existingIdx] = null;
          indexMap.delete(targetId);
        }
      }
    }
  }

  if (conflicts.length > 0) {
    return {
      ok: false,
      status: 409,
      code: 'APPLY_CONFLICT',
      message: 'One or more approved changes conflict with current document state',
      conflicts,
      document: deepClone(document),
      appliedGroupIds: [],
      skippedGroupIds,
    };
  }

  const nextDocument = deepClone(document);
  nextDocument.revision = (document?.revision ?? 0) + 1;
  nextDocument.nodes = nodeList.filter((item) => item !== null);
  nextDocument.edges = edgeList.filter((item) => item !== null);

  const appliedGroupIds = approvedGroups.map((g) => g.groupId);
  const receipt = createProposalReceipt(proposal, {
    ok: true,
    appliedGroupIds,
    document: nextDocument,
  });

  return {
    ok: true,
    status: 200,
    document: nextDocument,
    appliedGroupIds,
    skippedGroupIds,
    receipt,
  };
}
