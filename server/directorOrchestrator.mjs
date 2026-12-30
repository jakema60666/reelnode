import fs from 'node:fs';
import path from 'node:path';
import { assertSafeSegment, readJsonStrictSync } from './securityR2.mjs';

const DEFAULT_DURATION_MS = Object.freeze({
  image: 18000,
  video: 65000,
  audio: 8000,
  frame: 2000,
});

function cleanStr(v) {
  return String(v ?? '').replace(/\s+/g, ' ').trim();
}

function orchestratorFileFor(dataDir, projectId) {
  const pCheck = assertSafeSegment(String(projectId || ''));
  if (!pCheck.ok) return { ok: false, error: pCheck.error };
  const filePath = path.resolve(dataDir, 'projects', pCheck.value, 'orchestrator.json');
  return { ok: true, projectId: pCheck.value, filePath };
}

export function loadOrchestratorState(dataDir, projectId = 'default') {
  const loc = orchestratorFileFor(dataDir, projectId);
  if (!loc.ok) return { ok: false, error: loc.error };
  const empty = {
    version: '1.0.0',
    projectId: loc.projectId,
    brief: null,
    usage: { images: 0, videos: 0, audio: 0 },
    timings: [],
    updatedAt: null,
  };
  if (!fs.existsSync(loc.filePath)) {
    return { ok: true, projectId: loc.projectId, state: empty };
  }
  try {
    const parsed = readJsonStrictSync(loc.filePath);
    return {
      ok: true,
      projectId: loc.projectId,
      state: {
        version: parsed.version || '1.0.0',
        projectId: loc.projectId,
        brief: parsed.brief && typeof parsed.brief === 'object' ? parsed.brief : null,
        usage: {
          images: Number(parsed.usage?.images) || 0,
          videos: Number(parsed.usage?.videos) || 0,
          audio: Number(parsed.usage?.audio) || 0,
        },
        timings: Array.isArray(parsed.timings) ? parsed.timings : [],
        updatedAt: parsed.updatedAt || null,
      },
    };
  } catch (err) {
    return {
      ok: false,
      status: err.statusCode || 500,
      code: err.code || 'CORRUPT_JSON',
      projectId: loc.projectId,
      error: err.message,
      backupPath: err.backupPath,
    };
  }
}

export function saveOrchestratorState(dataDir, projectId, state) {
  const loc = orchestratorFileFor(dataDir, projectId);
  if (!loc.ok) return { ok: false, error: loc.error };
  fs.mkdirSync(path.dirname(loc.filePath), { recursive: true });
  const tmp = `${loc.filePath}.${process.pid}.${Date.now()}.tmp`;
  const payload = {
    version: '1.0.0',
    projectId: loc.projectId,
    brief: state?.brief || null,
    usage: {
      images: Math.max(0, Math.floor(Number(state?.usage?.images) || 0)),
      videos: Math.max(0, Math.floor(Number(state?.usage?.videos) || 0)),
      audio: Math.max(0, Math.floor(Number(state?.usage?.audio) || 0)),
    },
    timings: Array.isArray(state?.timings) ? state.timings.slice(-500) : [],
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf-8');
  fs.renameSync(tmp, loc.filePath);
  return { ok: true, projectId: loc.projectId, path: loc.filePath, state: payload };
}

/**
 * Brief First Gate: records user-approved generation ceilings before execution begins.
 */
export function recordApprovedBrief(dataDir, projectId, brief = {}) {
  const loaded = loadOrchestratorState(dataDir, projectId);
  if (!loaded.ok) return { ok: false, status: loaded.status || 400, code: loaded.code, error: loaded.error, backupPath: loaded.backupPath };

  const rawMaxImages = Number(brief.maxImages ?? 0);
  const rawMaxVideos = Number(brief.maxVideos ?? 0);
  const maxImages = Number.isFinite(rawMaxImages) ? Math.max(0, Math.floor(rawMaxImages)) : 0;
  const maxVideos = Number.isFinite(rawMaxVideos) ? Math.max(0, Math.floor(rawMaxVideos)) : 0;
  const allowedModels = Array.isArray(brief.allowedModels)
    ? [...new Set(brief.allowedModels.map(cleanStr).filter(Boolean))]
    : [];

  const isApproved = brief.status !== 'draft';
  const record = {
    status: isApproved ? 'approved' : 'draft',
    approved: isApproved,
    maxImages,
    maxVideos,
    allowedModels,
    approvedBy: cleanStr(brief.approvedBy || 'user'),
    notes: cleanStr(brief.notes || ''),
    approvedAt: new Date().toISOString(),
  };

  loaded.state.brief = record;
  const saved = saveOrchestratorState(dataDir, loaded.projectId, loaded.state);
  if (!saved.ok) return { ok: false, status: 500, error: saved.error };

  return {
    ok: true,
    status: 201,
    projectId: saved.projectId,
    approved: isApproved,
    brief: saved.state.brief,
    usage: saved.state.usage,
  };
}

/**
 * Checks whether a generation request is permitted by the project's approved brief.
 */
export function checkBriefAllowance(dataDir, projectId, request = {}) {
  const loaded = loadOrchestratorState(dataDir, projectId);
  if (!loaded.ok) return { ok: false, status: loaded.status || 400, code: loaded.code, error: loaded.error, backupPath: loaded.backupPath };

  const { brief, usage } = loaded.state;
  if (!brief || brief.status !== 'approved') {
    return { ok: false, status: 403, error: 'BRIEF_REQUIRED', projectId: loaded.projectId };
  }

  const kind = cleanStr(request.kind || 'image').toLowerCase();
  const count = Math.max(1, Math.floor(Number(request.count ?? 1)));
  const modelId = cleanStr(request.modelId || '');

  if (modelId && Array.isArray(brief.allowedModels) && brief.allowedModels.length > 0) {
    if (!brief.allowedModels.includes(modelId)) {
      return {
        ok: false,
        status: 403,
        error: 'MODEL_NOT_IN_BRIEF',
        modelId,
        allowedModels: brief.allowedModels,
      };
    }
  }

  if (kind === 'image') {
    const projected = usage.images + count;
    if (projected > brief.maxImages) {
      return {
        ok: false,
        status: 429,
        error: 'BRIEF_QUOTA_EXCEEDED',
        kind: 'image',
        used: usage.images,
        requested: count,
        limit: brief.maxImages,
      };
    }
  } else if (kind === 'video') {
    const projected = usage.videos + count;
    if (projected > brief.maxVideos) {
      return {
        ok: false,
        status: 429,
        error: 'BRIEF_QUOTA_EXCEEDED',
        kind: 'video',
        used: usage.videos,
        requested: count,
        limit: brief.maxVideos,
      };
    }
  }

  return {
    ok: true,
    status: 200,
    projectId: loaded.projectId,
    kind,
    count,
    modelId: modelId || null,
    remainingImages: Math.max(0, brief.maxImages - usage.images),
    remainingVideos: Math.max(0, brief.maxVideos - usage.videos),
  };
}

/**
 * Atomically checks allowance and increments brief usage only when permitted.
 */
export function consumeBriefUsage(dataDir, projectId, request = {}) {
  const kind = cleanStr(typeof request === 'string' ? request : (request.kind || 'image')).toLowerCase();
  const count = typeof request === 'object' && request !== null
    ? Math.max(1, Math.floor(Number(request.count ?? 1)))
    : 1;
  const modelId = typeof request === 'object' && request !== null ? cleanStr(request.modelId || '') : '';

  const check = checkBriefAllowance(dataDir, projectId, { kind, count, modelId });
  if (!check.ok) return check;

  const loaded = loadOrchestratorState(dataDir, projectId);
  if (!loaded.ok) return { ok: false, status: loaded.status || 400, code: loaded.code, error: loaded.error, backupPath: loaded.backupPath };
  if (kind === 'image') loaded.state.usage.images += count;
  else if (kind === 'video') loaded.state.usage.videos += count;
  else if (kind === 'audio') loaded.state.usage.audio += count;

  const saved = saveOrchestratorState(dataDir, loaded.projectId, loaded.state);
  if (!saved.ok) return { ok: false, status: 500, error: saved.error };

  return {
    ok: true,
    status: 200,
    projectId: saved.projectId,
    usage: saved.state.usage,
    remainingImages: Math.max(0, saved.state.brief.maxImages - saved.state.usage.images),
    remainingVideos: Math.max(0, saved.state.brief.maxVideos - saved.state.usage.videos),
  };
}

function percentile(sortedNums, p) {
  if (!sortedNums.length) return 0;
  if (sortedNums.length === 1) return sortedNums[0];
  const idx = Math.min(sortedNums.length - 1, Math.max(0, Math.ceil((p / 100) * sortedNums.length) - 1));
  return sortedNums[idx];
}

/**
 * Historical Duration Estimator: records timing telemetry.
 */
export function recordRunTiming(dataDir, projectId, sample = {}) {
  const loaded = loadOrchestratorState(dataDir, projectId);
  if (!loaded.ok) return { ok: false, status: loaded.status || 400, code: loaded.code, error: loaded.error, backupPath: loaded.backupPath };

  const durationMs = Number(sample.durationMs);
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    return { ok: false, status: 400, error: 'INVALID_DURATION_MS' };
  }

  const now = new Date();
  const entry = {
    modelId: cleanStr(sample.modelId || 'default'),
    kind: cleanStr(sample.kind || 'image').toLowerCase(),
    durationMs: Math.round(durationMs),
    hourOfDay: Number.isInteger(sample.hourOfDay) && sample.hourOfDay >= 0 && sample.hourOfDay <= 23
      ? sample.hourOfDay
      : now.getUTCHours(),
    isWeekend: typeof sample.isWeekend === 'boolean'
      ? sample.isWeekend
      : (now.getUTCDay() === 0 || now.getUTCDay() === 6),
    ok: sample.ok !== false,
    ts: now.toISOString(),
  };

  loaded.state.timings.push(entry);
  const saved = saveOrchestratorState(dataDir, loaded.projectId, loaded.state);
  if (!saved.ok) return { ok: false, status: 500, error: saved.error };

  return { ok: true, status: 201, projectId: saved.projectId, sample: entry, totalSamples: saved.state.timings.length };
}

/**
 * Computes ETA (estimatedMs, p50Ms, p90Ms, sampleCount, basis) using bucketed historical timings
 * with graceful fallback from (modelId, kind) -> kind -> global default.
 */
export function estimateDuration(dataDir, projectId, query = {}) {
  const loaded = loadOrchestratorState(dataDir, projectId);
  if (!loaded.ok) return { ok: false, status: loaded.status || 400, code: loaded.code, error: loaded.error, backupPath: loaded.backupPath };

  const modelId = cleanStr(query.modelId || '');
  const kind = cleanStr(query.kind || 'image').toLowerCase();
  const validTimings = loaded.state.timings.filter((t) => t && t.ok !== false && Number(t.durationMs) > 0);

  let bucket = [];
  let basis = 'global_default';

  if (modelId) {
    bucket = validTimings.filter((t) => t.modelId === modelId && t.kind === kind);
    if (bucket.length > 0) basis = `model_kind:${modelId}:${kind}`;
  }
  if (bucket.length === 0) {
    bucket = validTimings.filter((t) => t.kind === kind);
    if (bucket.length > 0) basis = `kind_fallback:${kind}`;
  }

  if (bucket.length === 0) {
    const def = DEFAULT_DURATION_MS[kind] || DEFAULT_DURATION_MS.image;
    return {
      ok: true,
      status: 200,
      modelId: modelId || null,
      kind,
      estimatedMs: def,
      p50Ms: def,
      p90Ms: Math.round(def * 1.4),
      sampleCount: 0,
      basis: 'global_default',
    };
  }

  const durations = bucket.map((t) => Number(t.durationMs)).sort((a, b) => a - b);
  const mean = Math.round(durations.reduce((acc, v) => acc + v, 0) / durations.length);
  const p50Ms = percentile(durations, 50);
  const p90Ms = percentile(durations, 90);

  return {
    ok: true,
    status: 200,
    modelId: modelId || null,
    kind,
    estimatedMs: mean,
    p50Ms,
    p90Ms,
    sampleCount: durations.length,
    basis,
  };
}

/**
 * Deterministic Dual-Candidate Keyframe Selector.
 * Disqualifies subtitle-polluted, 0-byte, or invalid candidates; returns ranked list, winner, margin, and rejections.
 */
export function selectBestCandidate(candidates = [], rubric = {}) {
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return { ok: false, status: 400, error: 'NO_CANDIDATES' };
  }

  const weights = {
    identity: Number.isFinite(Number(rubric.identityWeight)) ? Number(rubric.identityWeight) : 0.4,
    scene: Number.isFinite(Number(rubric.sceneWeight)) ? Number(rubric.sceneWeight) : 0.25,
    sharpness: Number.isFinite(Number(rubric.sharpnessWeight)) ? Number(rubric.sharpnessWeight) : 0.2,
    aspect: Number.isFinite(Number(rubric.aspectWeight)) ? Number(rubric.aspectWeight) : 0.15,
  };
  const weightSum = Math.max(0.0001, weights.identity + weights.scene + weights.sharpness + weights.aspect);

  const clamp01 = (v) => Math.max(0, Math.min(1, Number.isFinite(Number(v)) ? Number(v) : 0));

  const qualified = [];
  const rejected = [];

  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i] || {};
    const id = cleanStr(c.id || `candidate_${i + 1}`);
    const reasons = [];

    if (c.valid === false) reasons.push('invalid_candidate');
    if (c.bytes !== undefined && Number(c.bytes) <= 0) reasons.push('zero_or_negative_bytes');
    if (c.hasSubtitles === true) reasons.push('subtitles_detected');

    if (reasons.length > 0) {
      rejected.push({ id, reasons, candidate: c });
      continue;
    }

    const identityScore = clamp01(c.identityScore);
    const sceneScore = clamp01(c.sceneScore);
    const sharpnessScore = clamp01(c.sharpnessScore);
    const aspectScore = c.aspectMatch === false ? 0 : 1;

    const totalScore = Number(
      (
        (identityScore * weights.identity
          + sceneScore * weights.scene
          + sharpnessScore * weights.sharpness
          + aspectScore * weights.aspect)
        / weightSum
      ).toFixed(4)
    );

    qualified.push({
      id,
      score: totalScore,
      breakdown: { identityScore, sceneScore, sharpnessScore, aspectScore },
      candidate: c,
    });
  }

  qualified.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

  const winner = qualified[0] || null;
  const runnerUp = qualified[1] || null;
  const margin = winner && runnerUp ? Number((winner.score - runnerUp.score).toFixed(4)) : (winner ? winner.score : 0);

  // Add non-winning qualified entries to rejected with explicit score delta reason
  for (let i = 1; i < qualified.length; i += 1) {
    const delta = Number((winner.score - qualified[i].score).toFixed(4));
    rejected.push({
      id: qualified[i].id,
      reasons: [`lower_score_than_${winner.id}_by_${delta}`],
      score: qualified[i].score,
      candidate: qualified[i].candidate,
    });
  }

  return {
    ok: true,
    status: 200,
    winner,
    runnerUp,
    margin,
    ranked: qualified,
    rejected,
    disqualifiedCount: rejected.filter((r) => r.reasons.some((x) => !x.startsWith('lower_score_than_'))).length,
  };
}

/**
 * Camera / Shot Dependency Deadlock Detector (DFS cycle detection + missing refs + topological order).
 */
export function validateCameraDag(nodes = []) {
  if (!Array.isArray(nodes)) {
    return { ok: false, status: 400, error: 'INVALID_DAG_NODES' };
  }

  const nodeMap = new Map();
  for (const n of nodes) {
    const id = cleanStr(n?.id);
    if (id) nodeMap.set(id, n);
  }

  const missingRefs = [];
  const adj = new Map();
  const inDegree = new Map();

  for (const id of nodeMap.keys()) {
    adj.set(id, []);
    inDegree.set(id, 0);
  }

  for (const [id, node] of nodeMap.entries()) {
    const deps = Array.isArray(node.dependsOn)
      ? node.dependsOn.map(cleanStr).filter(Boolean)
      : (node.parentId ? [cleanStr(node.parentId)] : []);

    for (const parent of deps) {
      if (!nodeMap.has(parent)) {
        missingRefs.push({ nodeId: id, missingParentId: parent });
        continue;
      }
      adj.get(parent).push(id);
      inDegree.set(id, (inDegree.get(id) || 0) + 1);
    }
  }

  // DFS cycle detection
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map();
  const stack = [];
  const cycles = [];

  for (const id of nodeMap.keys()) color.set(id, WHITE);

  function dfs(u) {
    color.set(u, GRAY);
    stack.push(u);
    for (const v of adj.get(u) || []) {
      const c = color.get(v);
      if (c === WHITE) {
        dfs(v);
      } else if (c === GRAY) {
        const startIdx = stack.indexOf(v);
        cycles.push([...stack.slice(startIdx), v]);
      }
    }
    stack.pop();
    color.set(u, BLACK);
  }

  for (const id of nodeMap.keys()) {
    if (color.get(id) === WHITE) dfs(id);
  }

  // Kahn topological order
  const queue = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }
  queue.sort();

  const executionOrder = [];
  while (queue.length > 0) {
    const u = queue.shift();
    executionOrder.push(u);
    for (const v of adj.get(u) || []) {
      const next = (inDegree.get(v) || 0) - 1;
      inDegree.set(v, next);
      if (next === 0) {
        queue.push(v);
        queue.sort();
      }
    }
  }

  const valid = cycles.length === 0 && missingRefs.length === 0 && executionOrder.length === nodeMap.size;
  return {
    ok: true,
    status: 200,
    valid,
    cycles,
    missingRefs,
    executionOrder: valid ? executionOrder : [],
    nodeCount: nodeMap.size,
  };
}

/**
 * Validates cached camera tree entries on project resume.
 * Flags missing, corrupt, or 0-byte entries for targeted rebuild while keeping valid nodes intact.
 */
export function validateResumeCache(cacheEntries = [], existingFiles = {}) {
  if (!Array.isArray(cacheEntries)) {
    return { ok: false, status: 400, error: 'INVALID_CACHE_ENTRIES' };
  }

  const fileLookup = existingFiles && typeof existingFiles === 'object' ? existingFiles : {};
  const validNodes = [];
  const rebuildNodes = [];

  for (const entry of cacheEntries) {
    const nodeId = cleanStr(entry?.nodeId || entry?.id);
    const cachePath = cleanStr(entry?.path || entry?.cachePath);

    if (!cachePath) {
      rebuildNodes.push({ nodeId, path: cachePath, reason: 'missing_path' });
      continue;
    }

    let info = fileLookup[cachePath];
    if (info === undefined && fs.existsSync(cachePath)) {
      const st = fs.statSync(cachePath);
      info = { exists: st.isFile(), size: st.size, corrupt: false };
    }

    if (!info || info === false || info.exists === false) {
      rebuildNodes.push({ nodeId, path: cachePath, reason: 'missing_file' });
      continue;
    }
    if (info.corrupt === true) {
      rebuildNodes.push({ nodeId, path: cachePath, reason: 'corrupt_cache' });
      continue;
    }
    const size = typeof info === 'number' ? info : Number(info.size ?? 1);
    if (!Number.isFinite(size) || size <= 0) {
      rebuildNodes.push({ nodeId, path: cachePath, reason: 'zero_byte_file' });
      continue;
    }

    validNodes.push({ nodeId, path: cachePath, size });
  }

  return {
    ok: true,
    status: 200,
    validNodes,
    rebuildNodes,
    needsRebuild: rebuildNodes.length > 0,
  };
}

export function createOrchestratorMcpHandlers(dataDir) {
  return {
    orchestrator_set_brief(params = {}) {
      return recordApprovedBrief(dataDir, params.projectId || 'default', params.brief || params);
    },
    orchestrator_estimate_eta(params = {}) {
      return estimateDuration(dataDir, params.projectId || 'default', params);
    },
    orchestrator_select_candidate(params = {}) {
      return selectBestCandidate(params.candidates || [], params.rubric || {});
    },
    orchestrator_validate_dag(params = {}) {
      return validateCameraDag(params.nodes || []);
    },
  };
}
