/**
 * ReelNode P6 — 3D Director Stage Server Persistence
 *
 * Persists per-project 3D stage scenes, keyframes, and writeback version history under:
 *   <dataDir>/director-stage/<projectId>.json
 * Uses atomic write (temp file + rename).
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  createDefaultStageScene,
  normalizeStageScene,
  addStageEntity,
  updateStageEntity,
  removeStageEntity,
  upsertKeyframe,
  removeKeyframe,
  buildDirectorStageWriteback,
} from '../src/core/directorStage3d.js';

function sanitizeProjectId(id) {
  return String(id || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'default';
}

function getStoreDir(dataDir) {
  const dir = path.join(dataDir, 'director-stage');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getStorePath(dataDir, projectId) {
  return path.join(getStoreDir(dataDir), `${sanitizeProjectId(projectId)}.json`);
}

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function loadDirectorStageScene(dataDir, projectId = 'default', opts = {}) {
  const pid = sanitizeProjectId(projectId);
  const filePath = getStorePath(dataDir, pid);
  if (!fs.existsSync(filePath)) {
    return createDefaultStageScene(pid, opts);
  }
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return normalizeStageScene(raw, pid);
}

export function saveDirectorStageScene(dataDir, projectId = 'default', sceneInput = {}) {
  const pid = sanitizeProjectId(projectId);
  const filePath = getStorePath(dataDir, pid);
  const action = sceneInput?.action;
  let nextScene;

  if (action === 'reset') {
    nextScene = createDefaultStageScene(pid, sceneInput);
  } else if (action === 'addEntity') {
    const current = loadDirectorStageScene(dataDir, pid);
    nextScene = addStageEntity(current, sceneInput.entity || {});
  } else if (action === 'updateEntity') {
    const current = loadDirectorStageScene(dataDir, pid);
    nextScene = updateStageEntity(current, sceneInput.entityId, sceneInput.patch || {});
  } else if (action === 'removeEntity') {
    const current = loadDirectorStageScene(dataDir, pid);
    nextScene = removeStageEntity(current, sceneInput.entityId);
  } else {
    const source = sceneInput?.scene || sceneInput;
    nextScene = normalizeStageScene(source, pid);
  }

  nextScene.projectId = pid;
  nextScene.updatedAt = new Date().toISOString();
  atomicWriteJson(filePath, nextScene);
  return {
    ok: true,
    scene: nextScene,
    storagePath: path.relative(dataDir, filePath).replace(/\\/g, '/'),
  };
}

export function upsertDirectorStageKeyframes(dataDir, projectId = 'default', payload = {}) {
  const pid = sanitizeProjectId(projectId);
  let scene = loadDirectorStageScene(dataDir, pid);
  if (payload?.scene && typeof payload.scene === 'object') {
    scene = normalizeStageScene(payload.scene, pid);
  }

  if (payload?.removeKeyframeId) {
    scene = removeKeyframe(scene, payload.removeKeyframeId);
  }
  if (payload?.keyframe && typeof payload.keyframe === 'object') {
    scene = upsertKeyframe(scene, payload.keyframe);
  }
  if (Array.isArray(payload?.keyframes)) {
    for (const kf of payload.keyframes) {
      scene = upsertKeyframe(scene, kf);
    }
  }

  const filePath = getStorePath(dataDir, pid);
  scene.projectId = pid;
  scene.updatedAt = new Date().toISOString();
  atomicWriteJson(filePath, scene);
  return {
    ok: true,
    scene,
    keyframeCount: scene.keyframes.length,
  };
}

export function writebackDirectorStage(dataDir, projectId = 'default', payload = {}) {
  const pid = sanitizeProjectId(projectId);
  let scene = loadDirectorStageScene(dataDir, pid);
  if (payload?.scene && typeof payload.scene === 'object') {
    const incoming = normalizeStageScene(payload.scene, pid);
    // Preserve server writeback history unless explicitly overwritten
    incoming.writebackHistory = scene.writebackHistory;
    incoming.lastWriteback = scene.lastWriteback;
    scene = incoming;
  }

  const writeback = buildDirectorStageWriteback(scene, {
    targetShotId: payload?.targetShotId || scene.targetShotId,
    targetNodeId: payload?.targetNodeId || scene.targetNodeId,
  });

  const prev = scene.lastWriteback;
  const idempotent = Boolean(
    prev && prev.stageHash === writeback.stageHash && prev.targetShotId === writeback.targetShotId
  );

  if (!idempotent) {
    scene.targetShotId = writeback.targetShotId;
    scene.targetNodeId = writeback.targetNodeId;
    scene.lastWriteback = writeback;
    scene.writebackHistory = [...(scene.writebackHistory || []).slice(-24), {
      stageHash: writeback.stageHash,
      version: writeback.version,
      targetShotId: writeback.targetShotId,
      shotScale: writeback.shotScale,
      cameraMovement: writeback.cameraMovement,
      writtenAt: writeback.writtenAt,
    }];
    scene.updatedAt = writeback.writtenAt;
    atomicWriteJson(getStorePath(dataDir, pid), scene);
  }

  return {
    ok: true,
    idempotent,
    writeback: idempotent ? prev : writeback,
    scene,
  };
}
