import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { detectSystemBinary } from './core.mjs';
import {
  assertSafeSegment,
  checkSymlinkEscape,
  readJsonStrictSync,
  resolveSafeMediaRealpath,
  resolveTrustedMediaBinary,
  hasUntrustedExplicitBinary,
} from './securityR2.mjs';
import {
  createTailFrameRelayCandidate,
  applyTailFrameRelayCandidate,
  TailFrameRelayError,
} from '../src/core/tailFrameRelay.js';

const execFileAsync = promisify(execFile);

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

function getTailFrameRelayPath(dataDir, projectId) {
  const projCheck = assertSafeSegment(projectId, 'projectId');
  if (!projCheck.ok) return projCheck;
  return {
    ok: true,
    projectId: projCheck.value,
    filePath: path.resolve(dataDir, 'projects', projCheck.value, 'tail-frame-relays.json'),
  };
}

function defaultRelayLedger(projectId) {
  return {
    schema: 'reelnode-tail-frame-relays/v1',
    projectId,
    updatedAt: null,
    candidates: {},
    firstFrameRefs: {},
    history: [],
  };
}

export function loadTailFrameRelays(dataDir, projectId = 'default') {
  const loc = getTailFrameRelayPath(dataDir, projectId);
  if (!loc.ok) return loc;
  if (!fs.existsSync(loc.filePath)) {
    return { ok: true, projectId: loc.projectId, filePath: loc.filePath, state: defaultRelayLedger(loc.projectId) };
  }
  try {
    const raw = readJsonStrictSync(loc.filePath);
    const base = defaultRelayLedger(loc.projectId);
    return {
      ok: true,
      projectId: loc.projectId,
      filePath: loc.filePath,
      state: {
        ...base,
        ...(raw && typeof raw === 'object' ? raw : {}),
        projectId: loc.projectId,
        candidates: raw && typeof raw.candidates === 'object' && raw.candidates ? raw.candidates : {},
        firstFrameRefs: raw && typeof raw.firstFrameRefs === 'object' && raw.firstFrameRefs ? raw.firstFrameRefs : {},
        history: Array.isArray(raw?.history) ? raw.history : [],
      },
    };
  } catch (err) {
    return {
      ok: false,
      status: err.statusCode || 500,
      code: err.code || 'CORRUPT_JSON',
      projectId: loc.projectId,
      filePath: loc.filePath,
      error: err.message,
      backupPath: err.backupPath,
    };
  }
}

function makeRelayKey(fromSegmentId, toSegmentId) {
  return `${String(fromSegmentId || 'prev').trim()}->${String(toSegmentId || 'next').trim()}`;
}

function matchTargetNode(nodes, targetId, explicitNodeId = '') {
  if (!Array.isArray(nodes)) return null;
  if (explicitNodeId) {
    const exact = nodes.find((n) => n && n.id === explicitNodeId);
    if (exact) return exact;
  }
  return nodes.find((n) => n && (n.id === targetId || n.data?.segmentId === targetId || n.data?.shotId === targetId)) || null;
}

export function persistTailFrameRelayCandidate(dataDir, store, projectId, candidate, opts = {}) {
  const loaded = loadTailFrameRelays(dataDir, projectId);
  if (!loaded.ok) return { ok: false, status: 400, error: loaded.error };
  if (!candidate || typeof candidate !== 'object') {
    return { ok: false, status: 400, error: 'INVALID_RELAY_CANDIDATE' };
  }
  const nowIso = new Date().toISOString();
  const key = makeRelayKey(candidate.fromSegmentId, candidate.toSegmentId);
  const candidateId = String(opts.candidateId || `${key}@${Date.now().toString(36)}`);
  const entry = {
    candidateId,
    key,
    recordedAt: nowIso,
    candidate,
  };
  const nextState = {
    ...loaded.state,
    updatedAt: nowIso,
    candidates: {
      ...loaded.state.candidates,
      [key]: entry,
    },
    history: [
      ...loaded.state.history,
      {
        event: 'candidate_recorded',
        candidateId,
        key,
        fromSegmentId: candidate.fromSegmentId,
        toSegmentId: candidate.toSegmentId,
        mode: candidate.mode,
        status: candidate.status,
        active: Boolean(candidate.active),
        blocked: Boolean(candidate.blocked),
        breakReason: candidate.breakReason || null,
        recordedAt: nowIso,
      },
    ],
  };
  atomicWriteJson(loaded.filePath, nextState);

  let nodeUpdated = false;
  let revision = null;
  if (store && typeof store.get === 'function') {
    const proj = store.get(loaded.projectId);
    if (proj && Array.isArray(proj.nodes)) {
      const nodes = [...proj.nodes];
      const targetNode = matchTargetNode(nodes, candidate.toSegmentId, opts.nextNodeId || '');
      if (targetNode) {
        if (!targetNode.data || typeof targetNode.data !== 'object') targetNode.data = {};
        if (!Array.isArray(targetNode.data.tailFrameCandidates)) targetNode.data.tailFrameCandidates = [];
        const existingIdx = targetNode.data.tailFrameCandidates.findIndex((c) => c && c.key === key);
        const nodeCand = {
          candidateId,
          key,
          fromSegmentId: candidate.fromSegmentId,
          toSegmentId: candidate.toSegmentId,
          mode: candidate.mode,
          status: candidate.status,
          active: false,
          blocked: Boolean(candidate.blocked),
          pendingConfirmation: Boolean(candidate.pendingConfirmation),
          breakReason: candidate.breakReason || null,
          tailFrameSlot: candidate.tailFrameSlot || null,
          recordedAt: nowIso,
        };
        if (existingIdx >= 0) targetNode.data.tailFrameCandidates[existingIdx] = nodeCand;
        else targetNode.data.tailFrameCandidates.push(nodeCand);

        revision = Number(proj.revision || 0) + 1;
        const nextProj = { ...proj, id: loaded.projectId, nodes, revision };
        if (typeof store.set === 'function') store.set(loaded.projectId, nextProj);
        else if (typeof store.save === 'function') store.save(loaded.projectId, nextProj);
        nodeUpdated = true;
      }
    }
  }

  return {
    ok: true,
    projectId: loaded.projectId,
    candidateId,
    key,
    path: loaded.filePath,
    nodeUpdated,
    revision,
  };
}

export function confirmTailFrameRelayCandidate(dataDir, store, projectId = 'default', payload = {}) {
  const loaded = loadTailFrameRelays(dataDir, projectId);
  if (!loaded.ok) return { ok: false, status: 400, error: loaded.error };

  let candidate = payload.candidate && typeof payload.candidate === 'object' ? payload.candidate : null;
  let matchedEntry = null;
  if (!candidate) {
    if (payload.candidateId) {
      matchedEntry = Object.values(loaded.state.candidates).find((e) => e && e.candidateId === payload.candidateId) || null;
    } else if (payload.fromSegmentId && payload.toSegmentId) {
      matchedEntry = loaded.state.candidates[makeRelayKey(payload.fromSegmentId, payload.toSegmentId)] || null;
    }
    candidate = matchedEntry?.candidate || null;
  } else {
    const key = makeRelayKey(candidate.fromSegmentId, candidate.toSegmentId);
    matchedEntry = loaded.state.candidates[key] || null;
  }

  if (!candidate) {
    return {
      ok: false,
      status: 404,
      error: 'RELAY_CANDIDATE_NOT_FOUND',
      projectId: loaded.projectId,
    };
  }

  const confirmation = payload.confirmation && typeof payload.confirmation === 'object'
    ? payload.confirmation
    : {
        role: payload.role,
        confirmedBy: payload.confirmedBy,
        confirmed: payload.confirmed,
        approved: payload.approved,
        confirmedAt: payload.confirmedAt,
        note: payload.note,
        overrideWide: payload.overrideWide,
      };

  let applied;
  try {
    applied = applyTailFrameRelayCandidate(candidate, confirmation);
  } catch (err) {
    if (err instanceof TailFrameRelayError) {
      const isForbidden = err.code === 'CONFIRMATION_USER_ONLY' || err.code === 'RELAY_NOT_CONFIRMABLE';
      return {
        ok: false,
        status: isForbidden ? 403 : 400,
        error: err.code,
        message: err.message,
        details: err.details || null,
      };
    }
    return { ok: false, status: 400, error: err.message || 'RELAY_CONFIRM_FAILED' };
  }

  const nowIso = new Date().toISOString();
  const key = makeRelayKey(applied.fromSegmentId, applied.toSegmentId);
  const candidateId = String(payload.candidateId || matchedEntry?.candidateId || `${key}@${Date.now().toString(36)}`);
  const isActivated = Boolean(applied.active && applied.status === 'relayed' && applied.tailFrame);

  const historyRecord = {
    event: isActivated ? 'relay_confirmed' : `relay_${applied.status}`,
    candidateId,
    key,
    fromSegmentId: applied.fromSegmentId,
    toSegmentId: applied.toSegmentId,
    mode: applied.mode,
    status: applied.status,
    active: isActivated,
    blocked: Boolean(applied.blocked),
    breakReason: applied.breakReason || null,
    confirmedBy: applied.confirmation?.confirmedBy || null,
    role: applied.confirmation?.role || null,
    confirmed: applied.confirmation?.confirmed ?? null,
    tailFrameUri: isActivated ? applied.tailFrame.uri : null,
    tailFrameToken: isActivated ? (applied.tailFrameSlot?.token || '{{ref 1}}') : null,
    recordedAt: nowIso,
  };

  const nextFirstFrameRefs = { ...loaded.state.firstFrameRefs };
  let firstFrameRef = null;
  if (isActivated) {
    firstFrameRef = {
      candidateId,
      token: applied.tailFrameSlot?.token || '{{ref 1}}',
      usageMode: applied.tailFrameSlot?.usageMode || 'first_frame',
      uri: applied.tailFrame.uri,
      mediaUrl: applied.tailFrame.mediaUrl || null,
      relPath: applied.tailFrame.relPath || null,
      fromSegmentId: applied.fromSegmentId,
      toSegmentId: applied.toSegmentId,
      confirmedBy: applied.confirmation?.confirmedBy || null,
      confirmedAt: applied.confirmation?.confirmedAt || nowIso,
      recordedAt: nowIso,
    };
    nextFirstFrameRefs[applied.toSegmentId] = firstFrameRef;
  }

  const nextState = {
    ...loaded.state,
    updatedAt: nowIso,
    candidates: {
      ...loaded.state.candidates,
      [key]: {
        candidateId,
        key,
        recordedAt: matchedEntry?.recordedAt || nowIso,
        updatedAt: nowIso,
        candidate: applied,
      },
    },
    firstFrameRefs: nextFirstFrameRefs,
    history: [...loaded.state.history, historyRecord],
  };
  atomicWriteJson(loaded.filePath, nextState);

  let nodeUpdated = false;
  let revision = null;
  let matchedNodeId = null;
  if (store && typeof store.get === 'function') {
    const proj = store.get(loaded.projectId);
    if (proj && Array.isArray(proj.nodes)) {
      const nodes = [...proj.nodes];
      const targetNode = matchTargetNode(nodes, applied.toSegmentId, payload.nextNodeId || payload.nodeId || '');
      if (targetNode) {
        matchedNodeId = targetNode.id;
        if (!targetNode.data || typeof targetNode.data !== 'object') targetNode.data = {};
        if (!Array.isArray(targetNode.data.tailFrameCandidates)) targetNode.data.tailFrameCandidates = [];
        if (!Array.isArray(targetNode.data.tailFrameRelayHistory)) targetNode.data.tailFrameRelayHistory = [];
        if (!Array.isArray(targetNode.data.firstFrameRefHistory)) targetNode.data.firstFrameRefHistory = [];

        const nodeCand = {
          candidateId,
          key,
          fromSegmentId: applied.fromSegmentId,
          toSegmentId: applied.toSegmentId,
          mode: applied.mode,
          status: applied.status,
          active: isActivated,
          blocked: Boolean(applied.blocked),
          pendingConfirmation: false,
          breakReason: applied.breakReason || null,
          tailFrameSlot: applied.tailFrameSlot || null,
          confirmedBy: applied.confirmation?.confirmedBy || null,
          updatedAt: nowIso,
        };
        const idx = targetNode.data.tailFrameCandidates.findIndex((c) => c && c.key === key);
        if (idx >= 0) targetNode.data.tailFrameCandidates[idx] = nodeCand;
        else targetNode.data.tailFrameCandidates.push(nodeCand);

        targetNode.data.tailFrameRelay = applied;
        targetNode.data.tailFrameRelayHistory.push(historyRecord);
        if (isActivated && firstFrameRef) {
          targetNode.data.firstFrameRef = firstFrameRef;
          targetNode.data.firstFrameRefHistory.push(firstFrameRef);
        }

        revision = Number(proj.revision || 0) + 1;
        const nextProj = { ...proj, id: loaded.projectId, nodes, revision };
        if (typeof store.set === 'function') store.set(loaded.projectId, nextProj);
        else if (typeof store.save === 'function') store.save(loaded.projectId, nextProj);
        nodeUpdated = true;
      }
    }
  }

  return {
    ok: true,
    status: 200,
    projectId: loaded.projectId,
    candidateId,
    key,
    persisted: true,
    path: loaded.filePath,
    nodeUpdated,
    matchedNodeId,
    revision,
    firstFrameRef,
    relay: applied,
  };
}

function parseFps(rawRate) {
  const text = String(rawRate || '').trim();
  if (!text) return 24;
  if (text.includes('/')) {
    const [num, den] = text.split('/').map(Number);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) return num / den;
  }
  const n = Number(text);
  return Number.isFinite(n) && n > 0 ? n : 24;
}

async function probeVideoMeta(videoPath, opts = {}) {
  if (hasUntrustedExplicitBinary(opts.ffprobeBin, 'ffprobe')) {
    return { durationSec: null, fps: 24 };
  }
  const ffprobeBin = resolveTrustedMediaBinary(opts.ffprobeBin, 'ffprobe');
  const hasFfprobe = detectSystemBinary(ffprobeBin);
  if (!hasFfprobe) return { durationSec: null, fps: 24 };
  try {
    const { stdout } = await execFileAsync(ffprobeBin, [
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'stream=r_frame_rate,duration:format=duration',
      '-of', 'json',
      videoPath,
    ], { timeout: 10000 });
    const parsed = JSON.parse(stdout || '{}');
    const stream = parsed.streams?.[0] || {};
    const dur = Number(stream.duration ?? parsed.format?.duration);
    return {
      durationSec: Number.isFinite(dur) && dur > 0 ? dur : null,
      fps: parseFps(stream.r_frame_rate),
    };
  } catch {
    return { durationSec: null, fps: 24 };
  }
}

/**
 * Safely extract the last sharp PNG frame from a project video using execFile argv array (zero shell interpolation).
 * If backtrackFrames > 0, evaluates candidate frames stepping back from the end and selects the sharpest PNG.
 */
export async function extractLastSharpFrame(dataDir, {
  projectId = 'default',
  videoRelPath = '',
  outputRelPath = '',
  offsetSec = 0.08,
  backtrackFrames = 0,
  ffmpegBin: requestedFfmpegBin,
  ffprobeBin: requestedFfprobeBin,
  prevSegment = null,
  nextSegment = null,
  nextAssets = null,
  sourceSegmentId = '',
  sceneId = '',
  shotSize = '',
  aspectRatio = '',
  targetAspectRatio = '',
  strictAssetCount = false,
  hardCap,
  forceBreak = false,
} = {}) {
  const normalizedVideoRel = String(videoRelPath || '').trim().replace(/^media[\\/]/, '');
  const inCheck = resolveSafeMediaRealpath(dataDir, projectId, normalizedVideoRel);
  if (!inCheck.ok) return { ok: false, status: 400, error: inCheck.error };

  const rawOutRel = String(outputRelPath || '').trim().replace(/^media[\\/]/, '');
  const safeOutRel = rawOutRel
    || `${path.basename(normalizedVideoRel, path.extname(normalizedVideoRel))}_last_frame.png`;
  const outCheck = resolveSafeMediaRealpath(dataDir, projectId, safeOutRel);
  if (!outCheck.ok) return { ok: false, status: 400, error: outCheck.error };
  const pCheck = assertSafeSegment(String(projectId || 'default'));
  if (!pCheck.ok) return { ok: false, status: 400, error: pCheck.error };
  const mediaRoot = path.resolve(dataDir, 'projects', pCheck.value, 'media');

  const baseSegId = String(sourceSegmentId || path.basename(normalizedVideoRel, path.extname(normalizedVideoRel)) || 'prev_segment').trim();
  const resolvedPrev = {
    id: baseSegId,
    ...(sceneId ? { sceneId } : {}),
    ...(shotSize ? { shotSize } : {}),
    ...(aspectRatio ? { aspectRatio } : {}),
    ...(prevSegment && typeof prevSegment === 'object' ? prevSegment : {}),
  };
  const resolvedNext = nextSegment && typeof nextSegment === 'object'
    ? nextSegment
    : {
        id: `${resolvedPrev.id || baseSegId}_next`,
        ...(resolvedPrev.sceneId ? { sceneId: resolvedPrev.sceneId } : {}),
        ...(resolvedPrev.location ? { location: resolvedPrev.location } : {}),
        ...(resolvedPrev.time || resolvedPrev.timeOfDay ? { time: resolvedPrev.time || resolvedPrev.timeOfDay } : {}),
        shotSize: resolvedPrev.endShotSize || resolvedPrev.shotSize || '近景',
        ...(targetAspectRatio || resolvedPrev.aspectRatio ? { aspectRatio: targetAspectRatio || resolvedPrev.aspectRatio } : {}),
      };
  const candidateOpts = {
    nextAssets: Array.isArray(nextAssets) ? nextAssets : (Array.isArray(resolvedNext.assets) ? resolvedNext.assets : []),
    targetAspectRatio: String(targetAspectRatio || resolvedNext.aspectRatio || resolvedPrev.aspectRatio || '').trim(),
    strictAssetCount: strictAssetCount === true,
    hardCap,
    forceBreak: forceBreak === true,
  };
  const attachBlocked = (status, error) => {
    const relayCandidate = createTailFrameRelayCandidate({ ok: false, status, error }, resolvedPrev, resolvedNext, candidateOpts);
    return { ok: false, status, error, relayCandidate };
  };

  if (hasUntrustedExplicitBinary(requestedFfmpegBin, 'ffmpeg')) {
    return attachBlocked(503, 'FFMPEG_UNAVAILABLE');
  }
  const ffmpegBin = resolveTrustedMediaBinary(requestedFfmpegBin, 'ffmpeg');
  if (!detectSystemBinary(ffmpegBin)) {
    return attachBlocked(503, 'FFMPEG_UNAVAILABLE');
  }
  if (!fs.existsSync(inCheck.path)) {
    return attachBlocked(404, 'VIDEO_NOT_FOUND');
  }
  const stat = fs.statSync(inCheck.path);
  if (stat.size === 0) {
    return attachBlocked(400, 'VIDEO_EMPTY');
  }

  const outSymBeforeMkdir = checkSymlinkEscape(outCheck.path, mediaRoot);
  if (!outSymBeforeMkdir.ok) {
    return attachBlocked(400, '检测到符号链接越界，已拦截');
  }
  fs.mkdirSync(path.dirname(outCheck.path), { recursive: true });

  const meta = await probeVideoMeta(inCheck.path, { ffprobeBin: requestedFfprobeBin });
  const safeOffset = Math.max(0.01, Math.min(30, Number(offsetSec) || 0.08));
  const safeBacktrack = Math.max(0, Math.min(10, Math.floor(Number(backtrackFrames) || 0)));
  const frameStep = 1 / Math.max(1, meta.fps || 24);

  const candidates = [];
  const tempFiles = [];

  try {
    const attempts = safeBacktrack > 0 ? safeBacktrack + 1 : 1;
    for (let i = 0; i < attempts; i += 1) {
      const baseOffset = Math.max(safeOffset, frameStep * 1.1);
      const targetOffset = baseOffset + i * frameStep;
      // Always write to a fresh temp file and rename atomically so ffmpeg never follows a leaf symlink.
      const tmpOut = `${outCheck.path}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.cand${i}.png`;
      tempFiles.push(tmpOut);

      const args = meta.durationSec && meta.durationSec > targetOffset
        ? ['-y', '-ss', (meta.durationSec - targetOffset).toFixed(3), '-i', inCheck.path, '-frames:v', '1', '-q:v', '2', tmpOut]
        : ['-y', '-sseof', `-${targetOffset.toFixed(3)}`, '-i', inCheck.path, '-frames:v', '1', '-q:v', '2', tmpOut];

      try {
        await execFileAsync(ffmpegBin, args, { timeout: 15000 });
        if (fs.existsSync(tmpOut)) {
          const outSize = fs.statSync(tmpOut).size;
          if (outSize > 0) {
            candidates.push({
              path: tmpOut,
              size: outSize,
              timestampSec: meta.durationSec ? Number(Math.max(0, meta.durationSec - targetOffset).toFixed(3)) : null,
              offsetSec: Number(targetOffset.toFixed(3)),
            });
          }
        }
      } catch {
        // Skip failed candidate seek and continue fallback
      }
    }

    if (candidates.length === 0) {
      return attachBlocked(500, 'FRAME_EXTRACTION_FAILED');
    }

    // Pick largest lossless PNG as sharpness/entropy proxy when multiple frames sampled
    candidates.sort((a, b) => b.size - a.size);
    const best = candidates[0];
    const outSymBeforeRename = checkSymlinkEscape(outCheck.path, mediaRoot);
    if (!outSymBeforeRename.ok) {
      return attachBlocked(400, '检测到符号链接越界，已拦截');
    }
    fs.renameSync(best.path, outCheck.path);

    const relMedia = safeOutRel.replace(/^\/+/, '');
    const extraction = {
      ok: true,
      status: 200,
      projectId,
      outputPath: outCheck.path,
      relPath: `media/${relMedia}`,
      outputRelPath: relMedia,
      frameRelPath: `media/${relMedia}`,
      mediaUrl: `/api/media/${projectId}/${relMedia}`,
      size: best.size,
      bytes: best.size,
      timestampSec: best.timestampSec,
      offsetSec: best.offsetSec,
      candidatesChecked: candidates.length,
    };
    const relayCandidate = createTailFrameRelayCandidate(extraction, resolvedPrev, resolvedNext, candidateOpts);
    return {
      ...extraction,
      relayCandidate,
    };
  } finally {
    for (const f of tempFiles) {
      if (f !== outCheck.path && fs.existsSync(f)) {
        try { fs.unlinkSync(f); } catch {}
      }
    }
  }
}
