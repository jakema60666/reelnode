import fs from 'node:fs';
import path from 'node:path';
import { assertSafeSegment, readJsonStrictSync } from './securityR2.mjs';
import { markDependentsStale } from './productionGuards.mjs';
import {
  ORBIT_PRESETS,
  ANCHOR_GRID_PRESETS,
  REFERENCE_NODE_TYPES,
  buildReferenceSnapshot,
  propagateStaleFromReference,
  clearStaleFlag,
  syncReferenceNodesToEpisodeSpec,
  isReferenceNodeType,
} from '../src/core/referenceNodes.js';

function refSidecarPath(dataDir, projectId) {
  const check = assertSafeSegment(String(projectId || 'default'));
  if (!check.ok) return { ok: false, error: check.error };
  return {
    ok: true,
    projectId: check.value,
    filePath: path.resolve(dataDir, 'projects', check.value, 'reference-nodes.json'),
  };
}

function writeJsonAtomic(filePath, payload) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, filePath);
}

export function getCanvasPresets() {
  return {
    ok: true,
    referenceNodeTypes: REFERENCE_NODE_TYPES,
    orbitPresets: ORBIT_PRESETS,
    anchorGridPresets: ANCHOR_GRID_PRESETS,
  };
}

export function getProjectReferenceNodes(dataDir, store, projectId = 'default') {
  const loc = refSidecarPath(dataDir, projectId);
  if (!loc.ok) return { ok: false, status: 400, error: loc.error };

  const proj = store.get(loc.projectId);
  const nodes = Array.isArray(proj?.nodes) ? proj.nodes : [];
  const edges = Array.isArray(proj?.edges) ? proj.edges : [];
  const snapshot = buildReferenceSnapshot(nodes, edges);

  let persistedMeta = null;
  if (fs.existsSync(loc.filePath)) {
    try {
      persistedMeta = readJsonStrictSync(loc.filePath);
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

  return {
    ok: true,
    projectId: loc.projectId,
    revision: Number(proj?.revision || 0),
    ...snapshot,
    updatedAt: persistedMeta?.updatedAt || proj?.updatedAt || null,
  };
}

export function syncProjectReferenceNodes(dataDir, store, projectId = 'default', payload = {}) {
  const loc = refSidecarPath(dataDir, projectId);
  if (!loc.ok) return { ok: false, status: 400, error: loc.error };

  const proj = store.get(loc.projectId) || { id: loc.projectId, nodes: [], edges: [], groups: [], timelineOrder: [] };
  const nextNodes = Array.isArray(payload.nodes) ? payload.nodes : (Array.isArray(proj.nodes) ? proj.nodes : []);
  const nextEdges = Array.isArray(payload.edges) ? payload.edges : (Array.isArray(proj.edges) ? proj.edges : []);

  let staleResult = null;
  if (payload.editedReferenceNodeId) {
    staleResult = propagateStaleFromReference(
      nextNodes,
      nextEdges,
      String(payload.editedReferenceNodeId),
      String(payload.reason || 'reference_updated')
    );
  }
  if (payload.clearStaleNodeId) {
    clearStaleFlag(nextNodes, String(payload.clearStaleNodeId));
  }

  // Validate existing episode-spec.json strictly BEFORE mutating project/sidecar files.
  const epPath = path.resolve(dataDir, 'projects', loc.projectId, 'episode-spec.json');
  const shouldSyncEpisodeSpec = fs.existsSync(epPath) || Boolean(payload.syncEpisodeSpec);
  let existingWrap = null;
  if (shouldSyncEpisodeSpec && fs.existsSync(epPath)) {
    try {
      existingWrap = readJsonStrictSync(epPath);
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

  const nextRevision = Number(proj.revision || 0) + 1;
  const updatedAt = new Date().toISOString();
  const nextProj = {
    ...proj,
    id: loc.projectId,
    nodes: nextNodes,
    edges: nextEdges,
    revision: nextRevision,
    updatedAt,
  };
  store.save(loc.projectId, nextProj);

  const snapshot = buildReferenceSnapshot(nextNodes, nextEdges);
  const syncedSidecar = {
    version: '1.0',
    projectId: loc.projectId,
    revision: nextRevision,
    updatedAt,
    ...snapshot,
  };
  writeJsonAtomic(loc.filePath, syncedSidecar);

  // Also persist referenceMeta into episode-spec.json when present or requested
  let episodeSpecSynced = false;
  if (shouldSyncEpisodeSpec) {
    const existingSpec = existingWrap?.spec || existingWrap || null;
    const mergedSpec = syncReferenceNodesToEpisodeSpec(nextNodes, nextEdges, existingSpec);
    writeJsonAtomic(epPath, {
      _revision: Number(existingWrap?._revision || 0) + 1,
      _updatedAt: updatedAt,
      spec: mergedSpec,
    });
    episodeSpecSynced = true;
  }

  return {
    ok: true,
    projectId: loc.projectId,
    revision: nextRevision,
    updatedAt,
    ...snapshot,
    staleResult,
    episodeSpecSynced,
  };
}

export function propagateProjectStale(dataDir, store, projectId = 'default', sourceNodeId = '', reason = 'reference_updated') {
  const loc = refSidecarPath(dataDir, projectId);
  if (!loc.ok) return { ok: false, status: 400, error: loc.error };
  const sid = String(sourceNodeId || '').trim();
  if (!sid) return { ok: false, status: 400, error: 'sourceNodeId is required' };

  const proj = store.get(loc.projectId);
  const nodes = Array.isArray(proj?.nodes) ? proj.nodes : [];
  const edges = Array.isArray(proj?.edges) ? proj.edges : [];
  const srcNode = nodes.find((n) => n.id === sid);
  if (!srcNode) return { ok: false, status: 404, error: `NODE_NOT_FOUND:${sid}` };
  if (!isReferenceNodeType(srcNode.type)) {
    // Allow propagating from any node when explicitly requested, still recording reason
  }

  const res = propagateStaleFromReference(nodes, edges, sid, reason);
  if (!res.ok) return { ok: false, status: 404, error: res.error };

  const nextRevision = Number(proj?.revision || 0) + 1;
  const updatedAt = new Date().toISOString();
  store.save(loc.projectId, {
    ...proj,
    id: loc.projectId,
    nodes,
    edges,
    revision: nextRevision,
    updatedAt,
  });

  const snapshot = buildReferenceSnapshot(nodes, edges);
  writeJsonAtomic(loc.filePath, {
    version: '1.0',
    projectId: loc.projectId,
    revision: nextRevision,
    updatedAt,
    ...snapshot,
  });

  // Mirror into productionGuards stale cascade if upstream ID exists
  const guardCascade = markDependentsStale(dataDir, loc.projectId, srcNode.data?.passportId || sid, reason);

  return {
    ok: true,
    projectId: loc.projectId,
    revision: nextRevision,
    ...res,
    guardCascade,
  };
}
