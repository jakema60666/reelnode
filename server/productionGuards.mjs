import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertSafeSegment,
  checkSymlinkEscape,
  readJsonStrictSync,
  resolveSafeMediaRealpath,
  writeJsonAtomicSync,
} from './securityR2.mjs';
import { loadConsistencyState } from './consistencyEngine.mjs';

function cleanStr(v) {
  return String(v ?? '').replace(/\s+/g, ' ').trim();
}

function productionFileFor(dataDir, projectId) {
  const pCheck = assertSafeSegment(String(projectId || ''));
  if (!pCheck.ok) return { ok: false, error: pCheck.error };
  const filePath = path.resolve(dataDir, 'projects', pCheck.value, 'production.json');
  return { ok: true, projectId: pCheck.value, filePath };
}

export function loadProductionState(dataDir, projectId = 'default') {
  const loc = productionFileFor(dataDir, projectId);
  if (!loc.ok) return { ok: false, error: loc.error };
  const empty = {
    version: '1.0.0',
    projectId: loc.projectId,
    lockedAspectRatio: null,
    shots: {},
    dependencies: {},
    inFlight: {},
  };
  if (!fs.existsSync(loc.filePath)) {
    return { ok: true, projectId: loc.projectId, state: empty };
  }
  try {
    const parsed = readJsonStrictSync(loc.filePath);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        status: 500,
        error: 'CORRUPT_PRODUCTION_STATE',
        code: 'CORRUPT_JSON',
        projectId: loc.projectId,
      };
    }
    return {
      ok: true,
      projectId: loc.projectId,
      state: {
        version: parsed.version || '1.0.0',
        projectId: loc.projectId,
        lockedAspectRatio: parsed.lockedAspectRatio || null,
        shots: parsed.shots && typeof parsed.shots === 'object' ? parsed.shots : {},
        dependencies: parsed.dependencies && typeof parsed.dependencies === 'object' ? parsed.dependencies : {},
        inFlight: parsed.inFlight && typeof parsed.inFlight === 'object' ? parsed.inFlight : {},
        updatedAt: parsed.updatedAt || null,
      },
    };
  } catch (err) {
    return {
      ok: false,
      status: 500,
      error: 'CORRUPT_PRODUCTION_STATE',
      code: err?.code || 'CORRUPT_JSON',
      backupPath: err?.backupPath || null,
      detail: err?.message || 'production.json 解析失败',
      projectId: loc.projectId,
    };
  }
}

export function saveProductionState(dataDir, projectId, state) {
  const loc = productionFileFor(dataDir, projectId);
  if (!loc.ok) return { ok: false, error: loc.error };
  const payload = {
    version: '1.0.0',
    projectId: loc.projectId,
    lockedAspectRatio: state?.lockedAspectRatio || null,
    shots: state?.shots || {},
    dependencies: state?.dependencies || {},
    inFlight: state?.inFlight || {},
    updatedAt: new Date().toISOString(),
  };
  writeJsonAtomicSync(loc.filePath, payload);
  return { ok: true, projectId: loc.projectId, path: loc.filePath, state: payload };
}

function ensureShot(state, shotId) {
  if (!state.shots[shotId]) {
    state.shots[shotId] = {
      shotId,
      status: 'idle',
      keptDraftId: null,
      aspectRatio: null,
      staleReason: null,
      staleAt: null,
      drafts: [],
    };
  }
  return state.shots[shotId];
}

/**
 * Validates media file existence, non-zero byte size, and header magic bytes.
 * Returns SHA-256 digest and detected format on success.
 */
export function validateMediaIntegrity(filePath, expectedKind = 'image') {
  const target = String(filePath || '').trim();
  if (!target) return { ok: false, status: 400, error: 'MEDIA_PATH_EMPTY' };
  if (!fs.existsSync(target)) return { ok: false, status: 404, error: 'MEDIA_NOT_FOUND' };
  const stat = fs.statSync(target);
  if (!stat.isFile()) return { ok: false, status: 400, error: 'MEDIA_NOT_FILE' };
  if (stat.size === 0) return { ok: false, status: 400, error: 'MEDIA_EMPTY' };

  const buf = fs.readFileSync(target);
  const kind = String(expectedKind || 'image').toLowerCase();
  let format = 'unknown';

  if (kind === 'image') {
    const isPng = buf.length >= 8
      && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
      && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a;
    const isJpeg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isWebp = buf.length >= 12
      && buf.subarray(0, 4).toString('ascii') === 'RIFF'
      && buf.subarray(8, 12).toString('ascii') === 'WEBP';
    if (isPng) format = 'png';
    else if (isJpeg) format = 'jpeg';
    else if (isWebp) format = 'webp';
    else return { ok: false, status: 400, error: 'INVALID_IMAGE_HEADER' };
  } else if (kind === 'video') {
    const isMp4 = buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp';
    const isWebm = buf.length >= 4
      && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
    if (isMp4) format = 'mp4';
    else if (isWebm) format = 'webm';
    else return { ok: false, status: 400, error: 'INVALID_VIDEO_HEADER' };
  }

  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  return { ok: true, size: stat.size, sha256, format, kind };
}

function resolveMediaCandidate(dataDir, projectId, mediaPath) {
  const raw = String(mediaPath || '').trim();
  if (!raw) return { ok: false, status: 400, error: 'MEDIA_PATH_EMPTY' };
  if (path.isAbsolute(raw)) {
    const projectRoot = path.resolve(dataDir, 'projects', projectId);
    const projectMediaRoot = path.resolve(projectRoot, 'media');
    const rootSym = checkSymlinkEscape(projectMediaRoot, projectRoot);
    if (!rootSym.ok) {
      return { ok: false, status: 403, error: 'PATH_TRAVERSAL_BLOCKED' };
    }
    const resolved = path.resolve(raw);
    if (!resolved.startsWith(projectMediaRoot + path.sep)) {
      return { ok: false, status: 400, error: 'MEDIA_OUTSIDE_PROJECT_ROOT' };
    }
    const sym = checkSymlinkEscape(resolved, projectMediaRoot);
    if (!sym.ok) {
      return { ok: false, status: 403, error: 'PATH_TRAVERSAL_BLOCKED' };
    }
    const realRoot = fs.existsSync(projectMediaRoot) ? fs.realpathSync(projectMediaRoot) : projectMediaRoot;
    if (fs.existsSync(resolved)) {
      const realTarget = fs.realpathSync(resolved);
      if (!realTarget.startsWith(realRoot + path.sep)) {
        return { ok: false, status: 403, error: 'PATH_TRAVERSAL_BLOCKED' };
      }
      return { ok: true, path: realTarget, relPath: path.relative(realRoot, realTarget).replace(/\\/g, '/') };
    }
    return { ok: true, path: resolved, relPath: path.relative(projectMediaRoot, resolved).replace(/\\/g, '/') };
  }
  const normalizedRel = raw.replace(/^media[\\/]/, '');
  const checked = resolveSafeMediaRealpath(dataDir, projectId, normalizedRel);
  if (!checked.ok) return { ok: false, status: 400, error: checked.error };
  return { ok: true, path: checked.path, relPath: normalizedRel.replace(/\\/g, '/') };
}

function registerDepsOnState(state, shotId, upstreamIds = []) {
  for (const rawId of upstreamIds) {
    const id = cleanStr(rawId);
    if (!id) continue;
    if (!Array.isArray(state.dependencies[id])) state.dependencies[id] = [];
    if (!state.dependencies[id].includes(shotId)) {
      state.dependencies[id].push(shotId);
    }
  }
}

export function registerShotDependencies(dataDir, projectId, shotId, upstreamIds = []) {
  const sCheck = assertSafeSegment(String(shotId || ''));
  if (!sCheck.ok) return { ok: false, status: 400, error: sCheck.error };
  const loaded = loadProductionState(dataDir, projectId);
  if (!loaded.ok) return { ok: false, status: 400, error: loaded.error };
  registerDepsOnState(loaded.state, sCheck.value, Array.isArray(upstreamIds) ? upstreamIds : []);
  const saved = saveProductionState(dataDir, projectId, loaded.state);
  if (!saved.ok) return { ok: false, status: 400, error: saved.error };
  return { ok: true, projectId: saved.projectId, shotId: sCheck.value, dependencies: saved.state.dependencies };
}

/**
 * Hard preflight gate before submitting a shot generation task.
 * Checks: passport registration, master anchor presence, single in-flight lock, and aspect-ratio lock.
 */
export function preflightShotSubmission(dataDir, projectId, shotSpec = {}, opts = {}) {
  const pCheck = assertSafeSegment(String(projectId || 'default'));
  if (!pCheck.ok) return { ok: false, status: 400, error: pCheck.error };
  const sCheck = assertSafeSegment(String(shotSpec?.shotId || ''));
  if (!sCheck.ok) return { ok: false, status: 400, error: `INVALID_SHOT_ID:${sCheck.error}` };

  const loadedProd = loadProductionState(dataDir, pCheck.value);
  if (!loadedProd.ok) return { ok: false, status: 400, error: loadedProd.error };
  const loadedCons = loadConsistencyState(dataDir, pCheck.value);
  if (!loadedCons.ok) return { ok: false, status: 400, error: loadedCons.error };

  const requireMasterAnchor = opts.requireMasterAnchor !== false;
  const overrideAspectRatio = Boolean(opts.overrideAspectRatio);

  const charIds = Array.isArray(shotSpec.characterIds) ? shotSpec.characterIds.map(cleanStr).filter(Boolean) : [];
  const sceneId = cleanStr(shotSpec.sceneId);
  const missingPassports = [];
  const missingAnchors = [];

  for (const cid of charIds) {
    const passport = loadedCons.state.characters[cid];
    if (!passport) {
      missingPassports.push({ kind: 'character', id: cid });
    } else if (requireMasterAnchor && !cleanStr(passport.masterAnchorPath || passport.masterAnchorRef)) {
      missingAnchors.push({ kind: 'character', id: cid });
    }
  }
  if (sceneId) {
    const scene = loadedCons.state.scenes[sceneId];
    if (!scene) {
      missingPassports.push({ kind: 'scene', id: sceneId });
    } else if (requireMasterAnchor && !cleanStr(scene.masterAnchorPath || scene.masterAnchorRef)) {
      missingAnchors.push({ kind: 'scene', id: sceneId });
    }
  }

  if (missingPassports.length > 0) {
    return { ok: false, status: 400, error: 'MISSING_PASSPORT', shotId: sCheck.value, missingPassports };
  }
  if (missingAnchors.length > 0) {
    return { ok: false, status: 400, error: 'MISSING_MASTER_ANCHOR', shotId: sCheck.value, missingAnchors };
  }

  const existingInFlight = loadedProd.state.inFlight[sCheck.value];
  if (existingInFlight && existingInFlight.status === 'in_flight') {
    return {
      ok: false,
      status: 409,
      error: 'SHOT_ALREADY_IN_FLIGHT',
      shotId: sCheck.value,
      inFlight: existingInFlight,
    };
  }

  const requestedRatio = cleanStr(shotSpec.aspectRatio);
  const lockedRatio = loadedProd.state.lockedAspectRatio;
  if (lockedRatio && requestedRatio && requestedRatio !== lockedRatio && !overrideAspectRatio) {
    return {
      ok: false,
      status: 409,
      error: 'ASPECT_RATIO_LOCKED',
      shotId: sCheck.value,
      lockedAspectRatio: lockedRatio,
      requestedAspectRatio: requestedRatio,
    };
  }

  const upstreamIds = [...charIds, ...(sceneId ? [sceneId] : [])];
  if (opts.registerInFlight) {
    const now = new Date().toISOString();
    const shot = ensureShot(loadedProd.state, sCheck.value);
    shot.status = 'in_flight';
    if (requestedRatio) shot.aspectRatio = requestedRatio;
    loadedProd.state.inFlight[sCheck.value] = {
      shotId: sCheck.value,
      status: 'in_flight',
      upstreamTaskId: cleanStr(shotSpec.upstreamTaskId) || null,
      agentId: cleanStr(shotSpec.agentId || 'agent'),
      startedAt: now,
    };
    registerDepsOnState(loadedProd.state, sCheck.value, upstreamIds);
    const saved = saveProductionState(dataDir, pCheck.value, loadedProd.state);
    if (!saved.ok) return { ok: false, status: 500, error: saved.error };
  }

  return {
    ok: true,
    status: 200,
    projectId: pCheck.value,
    shotId: sCheck.value,
    lockedAspectRatio: lockedRatio || null,
    aspectRatio: requestedRatio || lockedRatio || null,
    upstreamIds,
    registeredInFlight: Boolean(opts.registerInFlight),
  };
}

/**
 * All-or-nothing batch preflight. Passes only if every shot passes and no duplicate shotIds exist in batch.
 */
export function preflightBatch(dataDir, projectId, shots = [], opts = {}) {
  if (!Array.isArray(shots) || shots.length === 0) {
    return { ok: false, status: 400, error: 'EMPTY_BATCH' };
  }
  const seen = new Set();
  const failures = [];
  const results = [];

  for (const shot of shots) {
    const sid = cleanStr(shot?.shotId);
    if (sid && seen.has(sid)) {
      failures.push({ shotId: sid, status: 409, error: 'SHOT_ALREADY_IN_FLIGHT', reason: 'duplicate_in_batch' });
      continue;
    }
    if (sid) seen.add(sid);
    const res = preflightShotSubmission(dataDir, projectId, shot, { ...opts, registerInFlight: false });
    if (!res.ok) failures.push(res);
    else results.push(res);
  }

  if (failures.length > 0) {
    return {
      ok: false,
      status: failures[0].status || 400,
      error: 'BATCH_PREFLIGHT_FAILED',
      total: shots.length,
      failedCount: failures.length,
      failures,
    };
  }
  return { ok: true, status: 200, count: results.length, results };
}

/**
 * Saves a generated candidate take into numbered Drafts without promoting it to kept/canonical.
 */
export function recordShotDraft(dataDir, projectId, {
  shotId,
  mediaPath,
  expectedKind = 'image',
  aspectRatio = '',
  characterIds = [],
  sceneId = '',
  meta = {},
} = {}) {
  const pCheck = assertSafeSegment(String(projectId || 'default'));
  if (!pCheck.ok) return { ok: false, status: 400, error: pCheck.error };
  const sCheck = assertSafeSegment(String(shotId || ''));
  if (!sCheck.ok) return { ok: false, status: 400, error: `INVALID_SHOT_ID:${sCheck.error}` };

  const pathCheck = resolveMediaCandidate(dataDir, pCheck.value, mediaPath);
  if (!pathCheck.ok) return pathCheck;

  const integrity = validateMediaIntegrity(pathCheck.path, expectedKind);
  if (!integrity.ok) return integrity;

  const loaded = loadProductionState(dataDir, pCheck.value);
  if (!loaded.ok) return { ok: false, status: 400, error: loaded.error };

  const shot = ensureShot(loaded.state, sCheck.value);
  const draftNumber = shot.drafts.length + 1;
  const draftId = `draft_${sCheck.value}_${draftNumber}`;
  const draft = {
    draftId,
    draftNumber,
    status: 'draft',
    mediaPath: `media/${pathCheck.relPath}`,
    sha256: integrity.sha256,
    size: integrity.size,
    format: integrity.format,
    kind: integrity.kind,
    aspectRatio: cleanStr(aspectRatio) || shot.aspectRatio || null,
    meta: meta && typeof meta === 'object' ? meta : {},
    createdAt: new Date().toISOString(),
  };
  shot.drafts.push(draft);
  if (shot.status === 'idle' || shot.status === 'in_flight') {
    shot.status = 'draft_ready';
  }
  delete loaded.state.inFlight[sCheck.value];

  const upstreams = [
    ...(Array.isArray(characterIds) ? characterIds : []),
    ...(sceneId ? [sceneId] : []),
  ];
  registerDepsOnState(loaded.state, sCheck.value, upstreams);

  const saved = saveProductionState(dataDir, pCheck.value, loaded.state);
  if (!saved.ok) return { ok: false, status: 500, error: saved.error };

  return { ok: true, status: 201, projectId: pCheck.value, shotId: sCheck.value, draft, keptDraftId: shot.keptDraftId };
}

/**
 * Explicitly promotes a chosen draft to the canonical kept take.
 * Locks project aspect ratio on first keep and preserves all older drafts in history.
 */
export function keepShotDraft(dataDir, projectId, shotId, draftId, { overrideAspectRatio = false } = {}) {
  const pCheck = assertSafeSegment(String(projectId || 'default'));
  if (!pCheck.ok) return { ok: false, status: 400, error: pCheck.error };
  const sCheck = assertSafeSegment(String(shotId || ''));
  if (!sCheck.ok) return { ok: false, status: 400, error: `INVALID_SHOT_ID:${sCheck.error}` };

  const loaded = loadProductionState(dataDir, pCheck.value);
  if (!loaded.ok) return { ok: false, status: 400, error: loaded.error };

  const shot = loaded.state.shots[sCheck.value];
  if (!shot) return { ok: false, status: 404, error: 'SHOT_NOT_FOUND' };

  const target = shot.drafts.find((d) => d.draftId === cleanStr(draftId));
  if (!target) return { ok: false, status: 404, error: 'DRAFT_NOT_FOUND' };

  const locked = loaded.state.lockedAspectRatio;
  if (locked && target.aspectRatio && target.aspectRatio !== locked && !overrideAspectRatio) {
    return {
      ok: false,
      status: 409,
      error: 'ASPECT_RATIO_LOCKED',
      lockedAspectRatio: locked,
      requestedAspectRatio: target.aspectRatio,
    };
  }

  const now = new Date().toISOString();
  for (const d of shot.drafts) {
    if (d.draftId === target.draftId) {
      d.status = 'kept';
      d.keptAt = now;
    } else if (d.status === 'kept') {
      d.status = 'draft';
      d.supersededAt = now;
    }
  }
  shot.keptDraftId = target.draftId;
  shot.status = 'KEPT';
  shot.aspectRatio = target.aspectRatio || shot.aspectRatio;
  shot.staleReason = null;
  shot.staleAt = null;
  delete loaded.state.inFlight[sCheck.value];

  if (!loaded.state.lockedAspectRatio && target.aspectRatio) {
    loaded.state.lockedAspectRatio = target.aspectRatio;
  }

  const saved = saveProductionState(dataDir, pCheck.value, loaded.state);
  if (!saved.ok) return { ok: false, status: 500, error: saved.error };

  return {
    ok: true,
    status: 200,
    projectId: pCheck.value,
    shotId: sCheck.value,
    keptDraft: target,
    lockedAspectRatio: saved.state.lockedAspectRatio,
    draftCount: shot.drafts.length,
  };
}

/**
 * Marks all shots depending on upstreamId as STALE without triggering any auto-rerun.
 */
export function markDependentsStale(dataDir, projectId, upstreamId, reason = 'upstream_updated') {
  const pCheck = assertSafeSegment(String(projectId || 'default'));
  if (!pCheck.ok) return { ok: false, status: 400, error: pCheck.error };
  const cleanUpstream = cleanStr(upstreamId);
  if (!cleanUpstream) return { ok: false, status: 400, error: 'UPSTREAM_ID_REQUIRED' };

  const loaded = loadProductionState(dataDir, pCheck.value);
  if (!loaded.ok) return { ok: false, status: 400, error: loaded.error };

  const deps = Array.isArray(loaded.state.dependencies[cleanUpstream])
    ? loaded.state.dependencies[cleanUpstream]
    : [];
  const now = new Date().toISOString();
  const staleShots = [];

  for (const sid of deps) {
    const shot = ensureShot(loaded.state, sid);
    shot.status = 'STALE';
    shot.staleReason = cleanStr(reason) || `upstream_updated:${cleanUpstream}`;
    shot.staleAt = now;
    staleShots.push(sid);
  }

  if (staleShots.length > 0) {
    const saved = saveProductionState(dataDir, pCheck.value, loaded.state);
    if (!saved.ok) return { ok: false, status: 500, error: saved.error };
  }

  return {
    ok: true,
    status: 200,
    projectId: pCheck.value,
    upstreamId: cleanUpstream,
    staleShots,
    count: staleShots.length,
    autoRerunTriggered: false,
  };
}

/**
 * Crash-safe recovery for in-flight tasks:
 * - Has upstreamTaskId -> 'resume_poll'
 * - No upstreamTaskId -> 'SUBMISSION_UNCONFIRMED' (never blindly resubmitted)
 */
export function reconcileInFlightTasks(dataDir, projectId) {
  const pCheck = assertSafeSegment(String(projectId || 'default'));
  if (!pCheck.ok) return { ok: false, status: 400, error: pCheck.error };

  const loaded = loadProductionState(dataDir, pCheck.value);
  if (!loaded.ok) return { ok: false, status: 400, error: loaded.error };

  const resumePoll = [];
  const unconfirmed = [];
  const now = new Date().toISOString();

  for (const [shotId, entry] of Object.entries(loaded.state.inFlight)) {
    if (!entry || entry.status !== 'in_flight') continue;
    const shot = ensureShot(loaded.state, shotId);
    if (cleanStr(entry.upstreamTaskId)) {
      entry.status = 'resume_poll';
      entry.recoveredAt = now;
      shot.status = 'resume_poll';
      resumePoll.push({ ...entry });
    } else {
      entry.status = 'SUBMISSION_UNCONFIRMED';
      entry.recoveredAt = now;
      shot.status = 'SUBMISSION_UNCONFIRMED';
      unconfirmed.push({ ...entry });
    }
  }

  const saved = saveProductionState(dataDir, pCheck.value, loaded.state);
  if (!saved.ok) return { ok: false, status: 500, error: saved.error };

  return {
    ok: true,
    status: 200,
    projectId: pCheck.value,
    resumePoll,
    unconfirmed,
    totalRecovered: resumePoll.length + unconfirmed.length,
  };
}

/**
 * Explicitly releases a stuck in_flight (or recovered) shot lock when an upstream job fails or aborts.
 * Preserves lock history in both inFlight[shotId] and shot.inFlightHistory using atomic writes.
 */
export function releaseInFlightShot(dataDir, projectId, shotId, opts = {}) {
  const pCheck = assertSafeSegment(String(projectId || 'default'));
  if (!pCheck.ok) return { ok: false, status: 400, error: pCheck.error };
  const sCheck = assertSafeSegment(String(shotId || ''));
  if (!sCheck.ok) return { ok: false, status: 400, error: `INVALID_SHOT_ID:${sCheck.error}` };

  const loaded = loadProductionState(dataDir, pCheck.value);
  if (!loaded.ok) return { ok: false, status: 400, error: loaded.error };

  const existing = loaded.state.inFlight[sCheck.value];
  if (!existing || existing.status === 'released' || existing.status === 'failed') {
    return {
      ok: true,
      status: 200,
      projectId: pCheck.value,
      shotId: sCheck.value,
      released: false,
      reason: existing ? `already_${existing.status}` : 'not_in_flight',
    };
  }

  const now = new Date().toISOString();
  const targetStatus = cleanStr(opts.status).toLowerCase() === 'failed' ? 'failed' : 'released';
  const releaseReason = cleanStr(opts.reason) || null;
  const updatedEntry = {
    ...existing,
    status: targetStatus,
    releaseReason,
    releasedAt: now,
  };
  loaded.state.inFlight[sCheck.value] = updatedEntry;

  const shot = ensureShot(loaded.state, sCheck.value);
  if (!Array.isArray(shot.inFlightHistory)) shot.inFlightHistory = [];
  shot.inFlightHistory.push(updatedEntry);
  if (shot.status === 'in_flight' || shot.status === 'resume_poll' || shot.status === 'SUBMISSION_UNCONFIRMED') {
    shot.status = targetStatus === 'failed'
      ? 'failed'
      : (shot.keptDraftId ? 'KEPT' : (Array.isArray(shot.drafts) && shot.drafts.length > 0 ? 'draft_ready' : 'idle'));
  }

  const saved = saveProductionState(dataDir, pCheck.value, loaded.state);
  if (!saved.ok) return { ok: false, status: 500, error: saved.error };

  return {
    ok: true,
    status: 200,
    projectId: pCheck.value,
    shotId: sCheck.value,
    released: true,
    entry: updatedEntry,
    shotStatus: shot.status,
  };
}

export function createProductionMcpHandlers(dataDir) {
  return {
    production_preflight(params = {}) {
      const projectId = params.projectId || 'default';
      if (Array.isArray(params.shots)) {
        return preflightBatch(dataDir, projectId, params.shots, params.opts || {});
      }
      return preflightShotSubmission(dataDir, projectId, params.shotSpec || params, params.opts || {});
    },
    production_record_draft(params = {}) {
      return recordShotDraft(dataDir, params.projectId || 'default', params);
    },
    production_keep_draft(params = {}) {
      return keepShotDraft(dataDir, params.projectId || 'default', params.shotId, params.draftId, {
        overrideAspectRatio: Boolean(params.overrideAspectRatio),
      });
    },
    production_recover_tasks(params = {}) {
      return reconcileInFlightTasks(dataDir, params.projectId || 'default');
    },
  };
}
