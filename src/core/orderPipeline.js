import {
  checkVideoDispatch,
  checkImageQuota,
  checkWardrobeLock,
  checkFinalQc,
  dialogueTextOf,
  checkPreGenerationGate,
} from './dispatchGates.js';
import { buildEscalationPlan, approveEscalationPlan } from './bridgeShotEscalation.js';
import {
  previsVideoReference,
  normalizePrevisPlan,
} from './previsStage.js';
import {
  resolveStoryboardMode,
  compileSketchStoryboard,
  SKETCH_DISPATCH_HEADER,
} from './storyboardSheet.js';

const FALLBACK_PREVIS_DECLARATION = [
  '【预演视频·走位运镜基准】',
  '预演视频见参考附件（@视频1）。走位、站位左右与运镜时序以预演为准；预演中彩色人偶与场景色块只锁走位运镜，本身不入画，逐人替换为真人、场景替换为真实场景。',
].join('\n');

function nowIso() {
  return new Date().toISOString();
}

function firstNonEmptyString(...vals) {
  for (const v of vals) {
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

function extLower(filePath) {
  const s = String(filePath || '').trim().split(/[?#]/)[0];
  const base = s.split(/[/\\]/).pop() || '';
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? base.slice(dot).toLowerCase() : '';
}

function normalizeArtifactPath(artifact) {
  if (typeof artifact === 'string') return artifact.trim();
  if (artifact && typeof artifact === 'object') {
    const p = artifact.path ?? artifact.relPath ?? artifact.relativePath ?? artifact.filePath;
    if (typeof p === 'string') return p.trim();
  }
  return '';
}

export function findOrderTask(order, taskId) {
  if (!order || !Array.isArray(order.tasks) || typeof taskId !== 'string') return null;
  const target = taskId.trim();
  if (!target) return null;
  const exact = order.tasks.find((x) => x && x.id === target);
  if (exact) return exact;
  return order.tasks.find((x) => x && x.segmentId === target && (!x.type || x.type === 'video')) || null;
}

function buildPrevisRenderInput(seg, pkg) {
  const cfg = seg?.previs && typeof seg.previs === 'object' ? seg.previs : {};
  const pkgCfg = pkg?.previs && typeof pkg.previs === 'object' ? pkg.previs : {};
  const blocking = cfg.blocking || seg?.blocking || pkgCfg.blocking || pkg?.blocking;
  const input = {};
  if (blocking !== undefined) input.blocking = blocking;
  const fields = ['durationSec', 'fps', 'width', 'height', 'aspectRatio', 'walkKeyframes', 'cameraKeyframes'];
  for (const k of fields) {
    const v = cfg[k] !== undefined ? cfg[k] : (seg?.[k] !== undefined ? seg[k] : pkgCfg[k]);
    if (v !== undefined) input[k] = v;
  }
  return input;
}

function normalizeSketchReferences(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((r) => (typeof r === 'string' ? { name: r.trim() } : r))
    .filter((r) => r !== null && r !== undefined);
}

function buildPrevisTypedRef(segId, renderInput, boundPath) {
  let declaration = FALLBACK_PREVIS_DECLARATION;
  const blocking = renderInput?.blocking;
  if (blocking && typeof blocking === 'object') {
    try {
      const plan = normalizePrevisPlan(blocking, renderInput);
      if (plan && plan.ok) {
        const ref = previsVideoReference(blocking, plan, boundPath ? { path: boundPath } : {});
        if (ref && typeof ref.declaration === 'string' && ref.declaration.trim()) {
          declaration = ref.declaration;
        }
      }
    } catch {
      declaration = FALLBACK_PREVIS_DECLARATION;
    }
  }
  return {
    type: 'previs_video',
    role: 'previs_reference',
    id: `previs_${segId}`,
    name: `预演视频 ${segId}`,
    mimeType: 'video/mp4',
    segmentId: segId,
    taskId: `${segId}:previs`,
    bound: Boolean(boundPath),
    ...(boundPath ? { path: boundPath } : {}),
    declaration,
  };
}

function buildSketchTypedRef(segId, boundPath, pageIndex = 0, pageCount = 1) {
  const pageSuffix = pageIndex > 0 ? `_p${pageIndex + 1}` : '';
  return {
    type: 'storyboard',
    role: 'sketch_storyboard',
    id: `sketch_${segId}${pageSuffix}`,
    name: pageCount > 1 ? `素描故事板 ${segId} 第${pageIndex + 1}页` : `素描故事板 ${segId}`,
    mimeType: 'image/svg+xml',
    segmentId: segId,
    taskId: pageIndex > 0 ? `${segId}:sketch:p${pageIndex + 1}` : `${segId}:sketch`,
    ...(pageCount > 1 ? { pageIndex, pageCount } : {}),
    bound: Boolean(boundPath),
    ...(boundPath ? { path: boundPath } : {}),
    declaration: SKETCH_DISPATCH_HEADER,
  };
}

function syncDispatchPayload(order, segmentId) {
  if (!order || !Array.isArray(order.tasks) || !segmentId) return;
  const videoTask = order.tasks.find(
    (x) => x && x.segmentId === segmentId && (!x.type || x.type === 'video'),
  );
  if (!videoTask) return;
  const deps = order.tasks.filter(
    (x) => x && x.segmentId === segmentId && (x.type === 'previs' || x.type === 'sketch'),
  );
  if (!deps.length) return;
  const depById = new Map(deps.map((d) => [d.id, d]));
  const dependsOn = deps.map((d) => d.id);
  const blockedBy = deps.filter((d) => d.status !== 'done').map((d) => d.id);
  const sourceRefs = Array.isArray(videoTask.references)
    ? videoTask.references
    : (Array.isArray(videoTask.dispatch?.references) ? videoTask.dispatch.references : []);
  const updatedRefs = sourceRefs.map((ref) => {
    if (!ref || typeof ref !== 'object') return ref;
    const dep = ref.taskId ? depById.get(ref.taskId) : null;
    if (!dep) return { ...ref };
    const artPath = normalizeArtifactPath(dep.artifact);
    const next = { ...ref, bound: dep.status === 'done' || Boolean(artPath) };
    if (artPath) next.path = artPath;
    else delete next.path;
    return next;
  });
  videoTask.references = updatedRefs.map((r) => ({ ...r }));
  videoTask.referenceOrder = updatedRefs.map((r) => ({ ...r }));
  videoTask.dependsOn = [...dependsOn];
  videoTask.dispatch = {
    ...(videoTask.dispatch && typeof videoTask.dispatch === 'object' ? videoTask.dispatch : {}),
    references: updatedRefs.map((r) => ({ ...r })),
    referenceOrder: updatedRefs.map((r) => ({ ...r })),
    dependsOn: [...dependsOn],
    blockedBy,
    ready: blockedBy.length === 0,
  };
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

  const mode = (pkg?.mode === 'production' || pkg?.production === true)
    ? 'production'
    : (typeof pkg?.mode === 'string' && pkg.mode.trim() ? pkg.mode.trim() : 'standard');
  const isProduction = mode === 'production';

  const previsSketchErrors = [];
  const extraWarnings = [];
  const tasks = [];
  for (const seg of segments) {
    if (!seg || typeof seg !== 'object') continue;
    const segId = String(seg.id).trim();
    const shots = Array.isArray(seg?.shots) ? seg.shots : [];
    const previsBoundPath = firstNonEmptyString(
      seg.previsVideoPath,
      seg.previs?.videoPath,
      seg.previs?.path,
    );
    const sketchBoundPath = firstNonEmptyString(
      seg.sketchPath,
      seg.sketch?.path,
      seg.sketch?.svgPath,
    );
    const needPrevis = isProduction
      || Boolean(seg.previs)
      || Boolean(pkg.previs)
      || Boolean(seg.blocking)
      || Boolean(previsBoundPath);
    const needSketch = isProduction
      || Boolean(seg.sketch)
      || Boolean(pkg.sketch)
      || resolveStoryboardMode(pkg?.storyboardMode, seg.storyboardMode) === 'sketch'
      || Boolean(sketchBoundPath);

    const depIds = [];
    const typedRefs = [];

    if (needPrevis) {
      const renderInput = buildPrevisRenderInput(seg, pkg);
      const hasBlocking = Boolean(renderInput.blocking && typeof renderInput.blocking === 'object');
      if (!hasBlocking && !previsBoundPath) {
        if (isProduction) {
          previsSketchErrors.push(`${segId} 缺预演输入（需 blocking 或预绑定 previsVideoPath）`);
        } else {
          extraWarnings.push(`${segId} 预演任务缺 blocking 输入，渲染时将失败`);
        }
      }
      const taskId = `${segId}:previs`;
      tasks.push({
        id: taskId,
        type: 'previs',
        kind: 'previs_video',
        segmentId: segId,
        engine: 'local-previs',
        status: previsBoundPath ? 'bound' : 'pending',
        required: true,
        renderInput,
        expectedArtifact: { ext: '.mp4', mimeType: 'video/mp4' },
        ...(previsBoundPath ? { artifact: previsBoundPath } : {}),
      });
      depIds.push(taskId);
      typedRefs.push(buildPrevisTypedRef(segId, renderInput, previsBoundPath));
    }

    if (needSketch) {
      const sketchCfg = seg.sketch && typeof seg.sketch === 'object' ? seg.sketch : {};
      const pkgSketchCfg = pkg?.sketch && typeof pkg.sketch === 'object' ? pkg.sketch : {};
      const aspect = firstNonEmptyString(sketchCfg.aspect, seg.aspect, pkgSketchCfg.aspect, pkg.aspect) || '16:9';
      const references = normalizeSketchReferences(
        sketchCfg.references ?? pkgSketchCfg.references ?? seg.referenceImages,
      );
      const compiled = compileSketchStoryboard({ shots, references, aspect });
      if (!compiled.ok && !sketchBoundPath) {
        if (isProduction) {
          previsSketchErrors.push(`${segId} 缺素描故事板输入（shots 无可编译文本且无预绑定 sketchPath）`);
        } else {
          extraWarnings.push(`${segId} 素描任务缺可编译 shots 输入，渲染时将失败`);
        }
      }
      // >6 shots split into pages: one sketch task + typed ref per page,
      // never silently drop pages beyond the first.
      const pageCount = compiled.ok ? compiled.pageCount : 1;
      for (let pageIndex = 0; pageIndex < pageCount; pageIndex += 1) {
        const taskId = pageIndex > 0 ? `${segId}:sketch:p${pageIndex + 1}` : `${segId}:sketch`;
        const boundPath = pageIndex === 0 ? sketchBoundPath : '';
        tasks.push({
          id: taskId,
          type: 'sketch',
          kind: 'sketch_storyboard',
          segmentId: segId,
          engine: 'local-sketch',
          status: boundPath ? 'bound' : 'pending',
          required: true,
          renderInput: {
            shots,
            aspect,
            references,
            pageIndex,
            pageCount,
          },
          expectedArtifact: { ext: '.svg', mimeType: 'image/svg+xml', altExts: ['.png'] },
          ...(boundPath ? { artifact: boundPath } : {}),
        });
        depIds.push(taskId);
        typedRefs.push(buildSketchTypedRef(segId, boundPath, pageIndex, pageCount));
      }
    }

    const videoTask = {
      type: 'video',
      engine: seg.engine || 'flow',
      segmentId: segId,
      ...(seg.firstFrame ? { firstFrame: seg.firstFrame } : {}),
      ...(seg.seamMode ? { seamMode: seg.seamMode } : {}),
      ...(seg.tailFrame ? { tailFrame: seg.tailFrame } : {}),
      ...(Array.isArray(seg.referenceImages) && seg.referenceImages.length ? { referenceImages: seg.referenceImages } : {}),
      dialogue: shots.map((s) => dialogueTextOf(s)),
      status: 'pending',
    };
    if (depIds.length > 0) {
      videoTask.references = typedRefs.map((r) => ({ ...r }));
      videoTask.referenceOrder = typedRefs.map((r) => ({ ...r }));
      videoTask.dependsOn = [...depIds];
      videoTask.dispatch = {
        references: typedRefs.map((r) => ({ ...r })),
        referenceOrder: typedRefs.map((r) => ({ ...r })),
        dependsOn: [...depIds],
        blockedBy: [...depIds],
        ready: false,
      };
    }
    tasks.push(videoTask);
  }

  if (previsSketchErrors.length) {
    return { ok: false, code: 'PREVIS_SKETCH_INPUT_MISSING', errors: previsSketchErrors };
  }

  const projectId = typeof pkg.projectId === 'string' && pkg.projectId.trim()
    ? pkg.projectId.trim()
    : undefined;
  const ts = nowIso();
  const warnings = [...(Array.isArray(preGate.warnings) ? preGate.warnings : []), ...extraWarnings];
  return {
    ok: true,
    order: {
      id: pkg.id || 'order',
      ...(projectId ? { projectId } : {}),
      mode,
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
    warnings,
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
  const anchorId = approved.anchorShotId || approved.anchorId;
  let anchorIdx = order.tasks.findIndex(
    (t) => t && (t.id === anchorId || (t.segmentId === anchorId && (!t.type || t.type === 'video'))),
  );
  if (anchorIdx < 0) anchorIdx = order.tasks.findIndex((t) => (t.segmentId || t.id) === anchorId);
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
  const t = findOrderTask(order, taskId);
  if (!t) return { ok: false, code: 'TASK_NOT_FOUND', errors: ['任务不存在'] };

  const isPrevis = t.type === 'previs';
  const isSketch = t.type === 'sketch';
  const isVideo = !t.type || t.type === 'video';
  const ext = extLower(artifactStr);

  if (isPrevis) {
    if (ext !== '.mp4') {
      return { ok: false, code: 'ARTIFACT_INVALID', errors: [`预演产物必须为 .mp4 文件：${artifactStr}`] };
    }
  } else if (isSketch) {
    if (ext !== '.svg' && ext !== '.png') {
      return { ok: false, code: 'ARTIFACT_INVALID', errors: [`素描产物必须为 .svg 或 .png 文件：${artifactStr}`] };
    }
  }

  if (isPrevis || isSketch) {
    const meta = opts && opts.artifactMeta && typeof opts.artifactMeta === 'object'
      ? opts.artifactMeta
      : null;
    if (!meta) {
      return {
        ok: false,
        code: 'ARTIFACT_VERIFICATION_REQUIRED',
        errors: [`任务 ${t.id || t.segmentId} 回填必须提供真文件校验元数据 artifactMeta`],
      };
    }
    const mediaErrors = [];
    if (meta.exists !== true) mediaErrors.push('产物文件不存在（exists !== true）');
    const bytes = Number(meta.bytes);
    if (!Number.isFinite(bytes) || bytes <= 0) mediaErrors.push('产物文件为空或大小无效（bytes <= 0）');
    if (isPrevis) {
      if (meta.ftyp !== true) mediaErrors.push('预演视频缺少有效 MP4 ftyp 头');
      const dur = Number(meta.durationSec);
      if (!Number.isFinite(dur) || dur <= 0) mediaErrors.push('预演视频时长无效（durationSec <= 0）');
      if (meta.format !== undefined && meta.format !== null && String(meta.format).trim() !== '') {
        if (String(meta.format).trim().toLowerCase() !== 'mp4') {
          mediaErrors.push(`预演视频 format 必须为 mp4，实际：${meta.format}`);
        }
      }
    } else if (isSketch) {
      const expectedFmt = ext === '.png' ? 'png' : 'svg';
      const fmt = typeof meta.format === 'string' ? meta.format.trim().toLowerCase() : '';
      if (fmt !== 'svg' && fmt !== 'png') {
        mediaErrors.push(`素描产物 format 必须为 svg 或 png，实际：${meta.format ?? '(空)'}`);
      } else if (fmt !== expectedFmt) {
        mediaErrors.push(`素描产物 format（${fmt}）与扩展名（${ext}）不一致`);
      }
      if (meta.width !== undefined && meta.width !== null) {
        const w = Number(meta.width);
        if (!Number.isFinite(w) || w <= 0) mediaErrors.push('素描产物 width 必须 > 0');
      }
      if (meta.height !== undefined && meta.height !== null) {
        const h = Number(meta.height);
        if (!Number.isFinite(h) || h <= 0) mediaErrors.push('素描产物 height 必须 > 0');
      }
    }
    if (mediaErrors.length) {
      return { ok: false, code: 'ARTIFACT_INVALID_MEDIA', errors: mediaErrors };
    }
  }

  const warnings = [];
  if (isVideo) {
    const segId = t.segmentId;
    const deps = segId
      ? order.tasks.filter((x) => x && x.segmentId === segId && (x.type === 'previs' || x.type === 'sketch'))
      : [];
    const hasMode = typeof order.mode === 'string' && order.mode.trim().length > 0;
    if (deps.length > 0) {
      const incompleteDeps = deps.filter((d) => d.status !== 'done');
      if (incompleteDeps.length > 0) {
        const depIds = incompleteDeps.map((d) => d.id || d.segmentId).join(', ');
        if (order.mode === 'production') {
          return {
            ok: false,
            code: 'PREVIS_SKETCH_MISSING',
            errors: [`段 ${segId} 预演/素描任务未完成，禁止回填视频：${depIds}`],
          };
        }
        warnings.push(`段 ${segId} 预演/素描任务未完成（非 production 模式兼容放行）：${depIds}`);
      }
    } else if (!hasMode) {
      warnings.push('旧订单无预演/素描任务，兼容放行');
    }
  }

  const ts = nowIso();
  t.status = 'done';
  t.artifact = artifactStr;
  if (opts && opts.artifactMeta && typeof opts.artifactMeta === 'object') {
    t.artifactMeta = { ...opts.artifactMeta };
  }
  t.updatedAt = ts;
  if (isPrevis || isSketch) {
    syncDispatchPayload(order, t.segmentId);
  }
  order.status = order.tasks.every((x) => x.status === 'done') ? 'qc' : 'running';
  order.updatedAt = ts;
  return { ok: true, order, warnings };
}

export function finishOrder(order, qc = {}, stitch = null) {
  if (!order || !Array.isArray(order.tasks) || order.tasks.length === 0) {
    return { ok: false, code: 'ORDER_TASKS_INCOMPLETE', errors: ['订单无有效任务'] };
  }
  if (order.status === 'stitched') {
    return { ok: false, code: 'ORDER_ALREADY_FINISHED', errors: ['订单已完成拼接'] };
  }
  const hasMode = typeof order.mode === 'string' && order.mode.trim().length > 0;
  const hasPrevisOrSketch = order.tasks.some((t) => t && (t.type === 'previs' || t.type === 'sketch'));
  const warnings = [];

  if (order.mode === 'production') {
    const segIds = [];
    const seen = new Set();
    for (const t of order.tasks) {
      // Bridge shots are extra video tasks, not production segments:
      // they carry no previs/sketch requirement of their own.
      if (!t || t.bridgeShot || (t.type && t.type !== 'video')) continue;
      const sid = typeof t.segmentId === 'string' ? t.segmentId.trim() : '';
      if (sid && !seen.has(sid)) {
        seen.add(sid);
        segIds.push(sid);
      }
    }
    const missingErrors = [];
    for (const sid of segIds) {
      const previsTask = order.tasks.find((t) => t && t.segmentId === sid && t.type === 'previs');
      const sketchTasks = order.tasks.filter((t) => t && t.segmentId === sid && t.type === 'sketch');
      if (!previsTask) missingErrors.push(`段 ${sid} 缺少预演任务（${sid}:previs）`);
      else if (previsTask.status !== 'done' || !normalizeArtifactPath(previsTask.artifact)) {
        missingErrors.push(`段 ${sid} 预演任务未完成（${previsTask.id || `${sid}:previs`}）`);
      }
      if (!sketchTasks.length) missingErrors.push(`段 ${sid} 缺少素描任务（${sid}:sketch）`);
      for (const sketchTask of sketchTasks) {
        if (sketchTask.status !== 'done' || !normalizeArtifactPath(sketchTask.artifact)) {
          missingErrors.push(`段 ${sid} 素描任务未完成（${sketchTask.id || `${sid}:sketch`}）`);
        }
      }
    }
    if (missingErrors.length) {
      return { ok: false, code: 'PREVIS_SKETCH_MISSING', errors: missingErrors };
    }
  } else if (!hasMode && !hasPrevisOrSketch) {
    warnings.push('旧订单无预演/素描任务，兼容放行');
  }

  const incomplete = order.tasks.filter((t) => t?.status !== 'done' || !normalizeArtifactPath(t?.artifact));
  if (incomplete.length) {
    const ids = incomplete.map((t) => t?.id || t?.segmentId || 'UNKNOWN').join(', ');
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
  return { ok: true, order, warnings };
}
