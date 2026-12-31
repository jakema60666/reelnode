/**
 * ReelNode P6 — Lightweight 3D Director Stage Core (Pure ESM, Zero External Deps)
 *
 * Provides 3D blocking/staging entities (characters, props, virtual cameras),
 * timeline keyframes with linear/easing interpolation, pure-math perspective/ortho
 * projection for native Canvas 2D rendering, automatic shot-scale & camera-movement
 * derivation, and idempotent writeback payloads compatible with huobaoPrompt style.
 */

import { stageSceneToBlockingTable, compileBlockingDeclaration, blockingMapReference, deriveHandoverCard } from './blockingStage.js';

export const STAGE_SCHEMA_VERSION = '1.0.0';
export const DEFAULT_DURATION_SEC = 12;
export const MIN_DURATION_SEC = 1;
export const MAX_DURATION_SEC = 30;
export const STAGE_GRID_EXTENT = 8;

export const ENTITY_TYPES = ['character', 'prop', 'camera'];
export const VIEW_MODES = ['perspective', 'top', 'side', 'camera'];
export const EASING_MODES = ['linear', 'easeIn', 'easeOut', 'easeInOut', 'hold'];

export const SHOT_SCALES = [
  { maxDist: 2.2, code: 'CU', label: '特写' },
  { maxDist: 3.8, code: 'MCU', label: '近景' },
  { maxDist: 6.2, code: 'MS', label: '中景' },
  { maxDist: 9.5, code: 'WS', label: '全景' },
  { maxDist: Infinity, code: 'EWS', label: '远景' },
];

export const CAMERA_MOVEMENTS = [
  '固定机位',
  '推镜',
  '拉镜',
  '左摇',
  '右摇',
  '上摇',
  '下摇',
  '俯拍',
  '仰拍',
  '跟拍',
  '环绕',
];

export function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

export function round2(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function normalizeAngleDeg(deg) {
  let a = Number(deg) || 0;
  a = ((a + 180) % 360 + 360) % 360 - 180;
  return round2(a);
}

export function lerpAngleDeg(a, b, t) {
  const delta = normalizeAngleDeg(b - a);
  return normalizeAngleDeg(a + delta * t);
}

export function applyEasing(t, mode = 'easeInOut') {
  const x = clamp(t, 0, 1);
  switch (mode) {
    case 'linear':
      return x;
    case 'easeIn':
      return x * x;
    case 'easeOut':
      return 1 - (1 - x) * (1 - x);
    case 'hold':
      return x < 1 ? 0 : 1;
    case 'easeInOut':
    default:
      return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
  }
}

export function fovToFocalMm(fovDeg, sensorHeightMm = 24) {
  const fov = clamp(fovDeg, 12, 110);
  const rad = (fov * Math.PI) / 180;
  return Math.round(sensorHeightMm / (2 * Math.tan(rad / 2)));
}

export function focalMmToFov(focalMm, sensorHeightMm = 24) {
  const focal = clamp(focalMm, 12, 200);
  const rad = 2 * Math.atan(sensorHeightMm / (2 * focal));
  return round2((rad * 180) / Math.PI);
}

/**
 * Pure deterministic hash usable in both browser and Node.js without node:crypto.
 */
export function computeStageHash(input) {
  const str = typeof input === 'string' ? input : JSON.stringify(stableSortValue(input));
  let h1 = 0x811c9dc5;
  let h2 = 5381;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 = ((h2 << 5) + h2) ^ ch;
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const part2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `stg_${part1}${part2}`;
}

function stableSortValue(value) {
  if (Array.isArray(value)) return value.map(stableSortValue);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue;
      out[key] = stableSortValue(value[key]);
    }
    return out;
  }
  return value;
}

function makeId(prefix = 'ent') {
  return `${prefix}_${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-3)}`;
}

export function normalizeEntity(entity = {}, idx = 0) {
  const type = ENTITY_TYPES.includes(entity.type) ? entity.type : 'character';
  const defaultColors = {
    character: '#38bdf8',
    prop: '#fbbf24',
    camera: '#a78bfa',
  };
  const defaultHeights = {
    character: 1.75,
    prop: 0.9,
    camera: 1.45,
  };
  const id = String(entity.id || makeId(type.slice(0, 3))).trim() || makeId(type.slice(0, 3));
  const yDefault = type === 'camera' ? 1.55 : 0;
  const out = {
    id,
    type,
    name: String(entity.name || `${type === 'camera' ? '机位' : type === 'prop' ? '道具' : '角色'} ${idx + 1}`),
    color: String(entity.color || defaultColors[type]),
    x: round2(clamp(entity.x ?? 0, -STAGE_GRID_EXTENT, STAGE_GRID_EXTENT)),
    y: round2(clamp(entity.y ?? yDefault, 0, 8)),
    z: round2(clamp(entity.z ?? 0, -STAGE_GRID_EXTENT, STAGE_GRID_EXTENT)),
    yaw: normalizeAngleDeg(entity.yaw ?? 0),
    height: round2(clamp(entity.height ?? defaultHeights[type], 0.3, 4)),
    ...(entity.posture ? { posture: String(entity.posture) } : {}),
    ...(entity.task ? { task: String(entity.task) } : {}),
  };
  if (type === 'camera') {
    const fov = round2(clamp(entity.fov ?? 45, 16, 100));
    out.fov = fov;
    out.focalMm = Number.isFinite(Number(entity.focalMm)) ? Math.round(clamp(entity.focalMm, 12, 200)) : fovToFocalMm(fov);
    out.pitch = round2(clamp(entity.pitch ?? -8, -75, 75));
    const t = entity.target && typeof entity.target === 'object' ? entity.target : {};
    out.target = {
      x: round2(clamp(t.x ?? 0, -STAGE_GRID_EXTENT, STAGE_GRID_EXTENT)),
      y: round2(clamp(t.y ?? 1.15, 0, 6)),
      z: round2(clamp(t.z ?? 0, -STAGE_GRID_EXTENT, STAGE_GRID_EXTENT)),
    };
  }
  return out;
}

export function normalizeKeyframe(kf = {}, durationSec = DEFAULT_DURATION_SEC) {
  const maxT = clamp(durationSec, MIN_DURATION_SEC, MAX_DURATION_SEC);
  const out = {
    id: String(kf.id || makeId('kf')).trim(),
    entityId: String(kf.entityId || '').trim(),
    t: round2(clamp(kf.t ?? 0, 0, maxT)),
    easing: EASING_MODES.includes(kf.easing) ? kf.easing : 'easeInOut',
    x: round2(clamp(kf.x ?? 0, -STAGE_GRID_EXTENT, STAGE_GRID_EXTENT)),
    y: round2(clamp(kf.y ?? 0, 0, 8)),
    z: round2(clamp(kf.z ?? 0, -STAGE_GRID_EXTENT, STAGE_GRID_EXTENT)),
    yaw: normalizeAngleDeg(kf.yaw ?? 0),
  };
  if (kf.fov !== undefined) out.fov = round2(clamp(kf.fov, 16, 100));
  if (kf.pitch !== undefined) out.pitch = round2(clamp(kf.pitch, -75, 75));
  if (kf.target && typeof kf.target === 'object') {
    out.target = {
      x: round2(clamp(kf.target.x ?? 0, -STAGE_GRID_EXTENT, STAGE_GRID_EXTENT)),
      y: round2(clamp(kf.target.y ?? 1.15, 0, 6)),
      z: round2(clamp(kf.target.z ?? 0, -STAGE_GRID_EXTENT, STAGE_GRID_EXTENT)),
    };
  }
  if (kf.note) out.note = String(kf.note).slice(0, 80);
  return out;
}

export function sortKeyframes(keyframes = []) {
  return [...keyframes].sort((a, b) => {
    if (a.t !== b.t) return a.t - b.t;
    return String(a.entityId).localeCompare(String(b.entityId));
  });
}

export function createDefaultStageScene(projectId = 'default', opts = {}) {
  const durationSec = round2(clamp(opts.durationSec ?? DEFAULT_DURATION_SEC, MIN_DURATION_SEC, MAX_DURATION_SEC));
  const targetShotId = String(opts.targetShotId || 'shot_01');
  const entities = [
    normalizeEntity({
      id: 'char_a',
      type: 'character',
      name: '主角 A',
      color: '#38bdf8',
      x: -1.6,
      y: 0,
      z: 0.8,
      yaw: 25,
      height: 1.75,
    }, 0),
    normalizeEntity({
      id: 'char_b',
      type: 'character',
      name: '对手 B',
      color: '#f472b6',
      x: 1.8,
      y: 0,
      z: -1.1,
      yaw: -145,
      height: 1.72,
    }, 1),
    normalizeEntity({
      id: 'prop_desk',
      type: 'prop',
      name: '长桌锚点',
      color: '#fbbf24',
      x: 0.1,
      y: 0,
      z: -0.2,
      yaw: 0,
      height: 0.85,
    }, 2),
    normalizeEntity({
      id: 'cam_main',
      type: 'camera',
      name: '主机位 CAM-1',
      color: '#a78bfa',
      x: 0,
      y: 1.65,
      z: 6.2,
      yaw: 180,
      pitch: -8,
      fov: 45,
      focalMm: fovToFocalMm(45),
      target: { x: 0, y: 1.1, z: -0.2 },
    }, 3),
  ];

  const keyframes = sortKeyframes([
    { id: 'kf_a_0', entityId: 'char_a', t: 0, x: -1.6, y: 0, z: 0.8, yaw: 25, easing: 'easeInOut' },
    { id: 'kf_a_6', entityId: 'char_a', t: 6, x: -0.45, y: 0, z: 0.25, yaw: 55, easing: 'easeInOut' },
    { id: 'kf_a_12', entityId: 'char_a', t: durationSec, x: 0.35, y: 0, z: -0.05, yaw: 82, easing: 'easeOut' },
    { id: 'kf_b_0', entityId: 'char_b', t: 0, x: 1.8, y: 0, z: -1.1, yaw: -145, easing: 'easeInOut' },
    { id: 'kf_b_12', entityId: 'char_b', t: durationSec, x: 1.25, y: 0, z: -0.6, yaw: -135, easing: 'easeOut' },
    {
      id: 'kf_cam_0',
      entityId: 'cam_main',
      t: 0,
      x: -0.6,
      y: 1.85,
      z: 6.4,
      yaw: 174,
      pitch: -9,
      fov: 48,
      target: { x: 0, y: 1.1, z: -0.2 },
      easing: 'easeInOut',
    },
    {
      id: 'kf_cam_12',
      entityId: 'cam_main',
      t: durationSec,
      x: 0.25,
      y: 1.55,
      z: 3.4,
      yaw: 184,
      pitch: -5,
      fov: 38,
      target: { x: 0.25, y: 1.2, z: -0.1 },
      easing: 'easeOut',
    },
  ]);

  return {
    schemaVersion: STAGE_SCHEMA_VERSION,
    projectId: String(projectId || 'default'),
    title: String(opts.title || '场景 01 · 3D 导演台预演'),
    targetShotId,
    targetNodeId: String(opts.targetNodeId || targetShotId),
    durationSec,
    activeCameraId: 'cam_main',
    entities,
    keyframes,
    writebackHistory: [],
    lastWriteback: null,
    updatedAt: opts.updatedAt || new Date().toISOString(),
  };
}

export function normalizeStageScene(raw = {}, projectId = 'default') {
  const base = createDefaultStageScene(projectId);
  const durationSec = round2(clamp(raw.durationSec ?? base.durationSec, MIN_DURATION_SEC, MAX_DURATION_SEC));
  const entities = Array.isArray(raw.entities) && raw.entities.length > 0
    ? raw.entities.map((e, i) => normalizeEntity(e, i))
    : base.entities;
  const entityIds = new Set(entities.map((e) => e.id));
  const keyframes = Array.isArray(raw.keyframes)
    ? sortKeyframes(raw.keyframes.map((k) => normalizeKeyframe(k, durationSec)).filter((k) => entityIds.has(k.entityId)))
    : base.keyframes;
  const camEntity = entities.find((e) => e.id === raw.activeCameraId && e.type === 'camera')
    || entities.find((e) => e.type === 'camera');

  return {
    schemaVersion: STAGE_SCHEMA_VERSION,
    projectId: String(raw.projectId || projectId || 'default'),
    title: String(raw.title || base.title),
    targetShotId: String(raw.targetShotId || base.targetShotId),
    targetNodeId: String(raw.targetNodeId || raw.targetShotId || base.targetNodeId),
    durationSec,
    activeCameraId: camEntity ? camEntity.id : '',
    entities,
    keyframes,
    writebackHistory: Array.isArray(raw.writebackHistory) ? raw.writebackHistory.slice(-25) : [],
    lastWriteback: raw.lastWriteback || null,
    ...(raw.blocking && typeof raw.blocking === 'object' ? { blocking: raw.blocking } : {}),
    updatedAt: raw.updatedAt || new Date().toISOString(),
  };
}

export function addStageEntity(scene, entityInput = {}) {
  const existing = Array.isArray(scene?.entities) ? scene.entities : [];
  const nextEntity = normalizeEntity(entityInput, existing.length);
  if (existing.some((e) => e.id === nextEntity.id)) {
    nextEntity.id = makeId(nextEntity.type.slice(0, 3));
  }
  const entities = [...existing, nextEntity];
  const activeCameraId = scene.activeCameraId || (nextEntity.type === 'camera' ? nextEntity.id : '');
  return {
    ...scene,
    entities,
    activeCameraId,
    updatedAt: new Date().toISOString(),
  };
}

export function updateStageEntity(scene, entityId, patch = {}) {
  const idx = (scene?.entities || []).findIndex((e) => e.id === entityId);
  if (idx === -1) return scene;
  const current = scene.entities[idx];
  const merged = normalizeEntity({
    ...current,
    ...patch,
    id: current.id,
    type: current.type,
    target: patch.target ? { ...(current.target || {}), ...patch.target } : current.target,
  }, idx);
  const entities = scene.entities.slice();
  entities[idx] = merged;
  return {
    ...scene,
    entities,
    updatedAt: new Date().toISOString(),
  };
}

export function removeStageEntity(scene, entityId) {
  const entities = (scene?.entities || []).filter((e) => e.id !== entityId);
  const keyframes = (scene?.keyframes || []).filter((k) => k.entityId !== entityId);
  let activeCameraId = scene.activeCameraId;
  if (activeCameraId === entityId) {
    const fallbackCam = entities.find((e) => e.type === 'camera');
    activeCameraId = fallbackCam ? fallbackCam.id : '';
  }
  return {
    ...scene,
    entities,
    keyframes,
    activeCameraId,
    updatedAt: new Date().toISOString(),
  };
}

export function upsertKeyframe(scene, keyframeInput = {}) {
  const entity = (scene?.entities || []).find((e) => e.id === keyframeInput.entityId);
  if (!entity) return scene;
  const durationSec = scene.durationSec ?? DEFAULT_DURATION_SEC;
  const kf = normalizeKeyframe({
    ...entity,
    ...keyframeInput,
    entityId: entity.id,
    id: keyframeInput.id || makeId('kf'),
  }, durationSec);

  const list = Array.isArray(scene.keyframes) ? scene.keyframes.slice() : [];
  const sameIdx = list.findIndex((item) => item.id === kf.id || (item.entityId === kf.entityId && Math.abs(item.t - kf.t) < 0.001));
  if (sameIdx >= 0) {
    list[sameIdx] = { ...list[sameIdx], ...kf, id: list[sameIdx].id };
  } else {
    list.push(kf);
  }
  return {
    ...scene,
    keyframes: sortKeyframes(list),
    updatedAt: new Date().toISOString(),
  };
}

export function removeKeyframe(scene, keyframeId) {
  return {
    ...scene,
    keyframes: (scene?.keyframes || []).filter((k) => k.id !== keyframeId),
    updatedAt: new Date().toISOString(),
  };
}

export function interpolateEntityPose(scene, entityId, timeSec = 0) {
  const entity = (scene?.entities || []).find((e) => e.id === entityId);
  if (!entity) return null;
  const durationSec = scene.durationSec ?? DEFAULT_DURATION_SEC;
  const tNow = clamp(timeSec, 0, durationSec);
  const kfs = sortKeyframes((scene?.keyframes || []).filter((k) => k.entityId === entityId));

  if (kfs.length === 0) {
    return {
      ...entity,
      t: round2(tNow),
      interpolated: false,
      activeKeyframeId: null,
    };
  }
  if (tNow <= kfs[0].t) {
    return {
      ...entity,
      ...kfs[0],
      id: entity.id,
      type: entity.type,
      name: entity.name,
      color: entity.color,
      height: entity.height,
      t: round2(tNow),
      interpolated: false,
      activeKeyframeId: kfs[0].id,
      focalMm: entity.type === 'camera' ? fovToFocalMm(kfs[0].fov ?? entity.fov) : undefined,
    };
  }
  const last = kfs[kfs.length - 1];
  if (tNow >= last.t) {
    return {
      ...entity,
      ...last,
      id: entity.id,
      type: entity.type,
      name: entity.name,
      color: entity.color,
      height: entity.height,
      t: round2(tNow),
      interpolated: false,
      activeKeyframeId: last.id,
      focalMm: entity.type === 'camera' ? fovToFocalMm(last.fov ?? entity.fov) : undefined,
    };
  }

  let a = kfs[0];
  let b = kfs[1];
  for (let i = 0; i < kfs.length - 1; i += 1) {
    if (tNow >= kfs[i].t && tNow <= kfs[i + 1].t) {
      a = kfs[i];
      b = kfs[i + 1];
      break;
    }
  }
  const span = Math.max(0.0001, b.t - a.t);
  const rawU = (tNow - a.t) / span;
  const u = applyEasing(rawU, a.easing || 'easeInOut');

  const pose = {
    ...entity,
    t: round2(tNow),
    x: round2(lerp(a.x, b.x, u)),
    y: round2(lerp(a.y, b.y, u)),
    z: round2(lerp(a.z, b.z, u)),
    yaw: lerpAngleDeg(a.yaw, b.yaw, u),
    interpolated: true,
    activeKeyframeId: Math.abs(tNow - a.t) < 0.05 ? a.id : Math.abs(tNow - b.t) < 0.05 ? b.id : null,
  };
  if (entity.type === 'camera') {
    const fov = round2(lerp(a.fov ?? entity.fov ?? 45, b.fov ?? entity.fov ?? 45, u));
    pose.fov = fov;
    pose.focalMm = fovToFocalMm(fov);
    pose.pitch = round2(lerp(a.pitch ?? entity.pitch ?? -8, b.pitch ?? entity.pitch ?? -8, u));
    const ta = a.target || entity.target || { x: 0, y: 1.15, z: 0 };
    const tb = b.target || entity.target || { x: 0, y: 1.15, z: 0 };
    pose.target = {
      x: round2(lerp(ta.x, tb.x, u)),
      y: round2(lerp(ta.y, tb.y, u)),
      z: round2(lerp(ta.z, tb.z, u)),
    };
  }
  return pose;
}

export function sampleStageAtTime(scene, timeSec = 0) {
  const poses = {};
  for (const entity of scene?.entities || []) {
    poses[entity.id] = interpolateEntityPose(scene, entity.id, timeSec);
  }
  return poses;
}

function dist3(a, b) {
  const dx = (a.x ?? 0) - (b.x ?? 0);
  const dy = (a.y ?? 0) - (b.y ?? 0);
  const dz = (a.z ?? 0) - (b.z ?? 0);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

export function inferShotScale(cameraPose, subjectPose) {
  if (!cameraPose) return { code: 'MS', label: '中景', distance: 5 };
  const refPoint = subjectPose
    ? { x: subjectPose.x, y: (subjectPose.y ?? 0) + (subjectPose.height ?? 1.7) * 0.65, z: subjectPose.z }
    : cameraPose.target || { x: 0, y: 1.1, z: 0 };
  const distance = round2(dist3(cameraPose, refPoint));
  const fovFactor = clamp((cameraPose.fov ?? 45) / 45, 0.55, 1.8);
  const effectiveDist = distance * fovFactor;
  const match = SHOT_SCALES.find((s) => effectiveDist <= s.maxDist) || SHOT_SCALES[2];
  return { code: match.code, label: match.label, distance };
}

export function inferCameraMovement(scene, cameraId = null) {
  const camId = cameraId || scene?.activeCameraId || scene?.entities?.find((e) => e.type === 'camera')?.id;
  if (!camId) return '固定机位';
  const kfs = sortKeyframes((scene?.keyframes || []).filter((k) => k.entityId === camId));
  if (kfs.length < 2) {
    const cam = (scene?.entities || []).find((e) => e.id === camId);
    if (cam && cam.y > 3.2 && (cam.pitch ?? 0) <= -28) return '俯拍';
    if (cam && cam.y < 0.9 && (cam.pitch ?? 0) >= 12) return '仰拍';
    return '固定机位';
  }
  const start = kfs[0];
  const end = kfs[kfs.length - 1];
  const targetA = start.target || { x: 0, y: 1.1, z: 0 };
  const targetB = end.target || { x: 0, y: 1.1, z: 0 };
  const dStart = dist3(start, targetA);
  const dEnd = dist3(end, targetB);
  const dz = dEnd - dStart;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const yawDelta = normalizeAngleDeg(end.yaw - start.yaw);
  const targetShift = dist3(targetA, targetB);
  const fovDelta = (end.fov ?? 45) - (start.fov ?? 45);

  if (Math.abs(yawDelta) > 35 && Math.abs(dx) > 1.8) return '环绕';
  if (targetShift > 1.2 && Math.abs(dx) > 0.8) return '跟拍';
  if (dz <= -0.9 || fovDelta <= -8) return '推镜';
  if (dz >= 0.9 || fovDelta >= 8) return '拉镜';
  if (dy >= 0.9 && end.y > 2.8) return '俯拍';
  if (dy <= -0.9 && end.y < 1.1) return '仰拍';
  if (yawDelta <= -10 || dx <= -0.9) return '左摇';
  if (yawDelta >= 10 || dx >= 0.9) return '右摇';
  if ((end.pitch ?? 0) - (start.pitch ?? 0) >= 8) return '上摇';
  if ((end.pitch ?? 0) - (start.pitch ?? 0) <= -8) return '下摇';
  return '固定机位';
}

function zoneLabel(x, z) {
  const lr = x < -0.7 ? '左' : x > 0.7 ? '右' : '中';
  const fb = z > 1.0 ? '前景' : z < -0.8 ? '后景' : '中景';
  return `${lr}${fb}`;
}

export function inferBlockingDescription(scene) {
  const chars = (scene?.entities || []).filter((e) => e.type === 'character');
  if (chars.length === 0) return '无角色摆场';
  const dur = scene?.durationSec ?? DEFAULT_DURATION_SEC;
  const lines = chars.map((ch) => {
    const p0 = interpolateEntityPose(scene, ch.id, 0);
    const p1 = interpolateEntityPose(scene, ch.id, dur);
    const moved = dist3(p0, p1) >= 0.35;
    const z0 = zoneLabel(p0.x, p0.z);
    const z1 = zoneLabel(p1.x, p1.z);
    if (!moved) {
      return `${ch.name}驻留${z0}(${round2(p0.x)}, ${round2(p0.z)})`;
    }
    return `${ch.name}从${z0}走位至${z1}(${round2(p0.x)},${round2(p0.z)}→${round2(p1.x)},${round2(p1.z)})`;
  });
  return lines.join('；');
}

export function projectPoint3D(point, view = {}, width = 640, height = 400) {
  const px = Number(point?.x) || 0;
  const py = Number(point?.y) || 0;
  const pz = Number(point?.z) || 0;
  const cx = width / 2 + (Number(view.panX) || 0);
  const cy = height / 2 + (Number(view.panY) || 0);
  const zoom = clamp(view.zoom ?? 1, 0.35, 3.5);
  const mode = VIEW_MODES.includes(view.mode) ? view.mode : 'perspective';

  if (mode === 'top') {
    const scale = 34 * zoom;
    return {
      x: cx + px * scale,
      y: cy + pz * scale,
      depth: 10 - py,
      visible: true,
    };
  }

  if (mode === 'side') {
    const scale = 38 * zoom;
    return {
      x: cx + px * scale,
      y: cy + 80 - py * scale,
      depth: 10 - pz,
      visible: true,
    };
  }

  if (mode === 'camera' && view.cameraPose) {
    const cam = view.cameraPose;
    const tx = cam.target?.x ?? 0;
    const ty = cam.target?.y ?? 1.1;
    const tz = cam.target?.z ?? 0;
    const fx = tx - cam.x;
    const fy = ty - cam.y;
    const fz = tz - cam.z;
    const fLen = Math.hypot(fx, fy, fz) || 1;
    const fwd = { x: fx / fLen, y: fy / fLen, z: fz / fLen };
    // Right = forward x worldUp(0,1,0)
    const rxRaw = -fwd.z;
    const rzRaw = fwd.x;
    const rLen = Math.hypot(rxRaw, rzRaw) || 1;
    const right = { x: rxRaw / rLen, y: 0, z: rzRaw / rLen };
    // Up = right x forward
    const up = {
      x: right.y * fwd.z - right.z * fwd.y,
      y: right.z * fwd.x - right.x * fwd.z,
      z: right.x * fwd.y - right.y * fwd.x,
    };
    const relX = px - cam.x;
    const relY = py - cam.y;
    const relZ = pz - cam.z;
    const vx = relX * right.x + relY * right.y + relZ * right.z;
    const vy = relX * up.x + relY * up.y + relZ * up.z;
    const vz = relX * fwd.x + relY * fwd.y + relZ * fwd.z;
    if (vz <= 0.15) return { x: 0, y: 0, depth: vz, visible: false };
    const fovRad = (clamp(cam.fov ?? 45, 16, 100) * Math.PI) / 180;
    const focal = (height / 2) / Math.tan(fovRad / 2);
    return {
      x: width / 2 + (vx / vz) * focal,
      y: height / 2 - (vy / vz) * focal,
      depth: vz,
      visible: true,
    };
  }

  // Orbit perspective
  const yawRad = ((Number(view.orbitYaw) || -32) * Math.PI) / 180;
  const pitchRad = ((clamp(view.orbitPitch ?? 26, 4, 82)) * Math.PI) / 180;
  const dist = clamp((Number(view.distance) || 13) / zoom, 3.5, 42);
  const cosY = Math.cos(yawRad);
  const sinY = Math.sin(yawRad);
  const cosP = Math.cos(pitchRad);
  const sinP = Math.sin(pitchRad);

  const rx = px * cosY - pz * sinY;
  const rz1 = px * sinY + pz * cosY;
  const ry = (py - 0.6) * cosP - rz1 * sinP;
  const depth = (py - 0.6) * sinP + rz1 * cosP + dist;
  if (depth <= 0.5) return { x: 0, y: 0, depth, visible: false };
  const focal = Math.min(width, height) * 0.92;
  return {
    x: cx + (rx / depth) * focal,
    y: cy + 28 - (ry / depth) * focal,
    depth,
    visible: true,
  };
}

export function buildDirectorStageWriteback(scene, opts = {}) {
  const normalized = normalizeStageScene(scene, scene?.projectId || 'default');
  const targetShotId = String(opts.targetShotId || normalized.targetShotId || 'shot_01');
  const targetNodeId = String(opts.targetNodeId || normalized.targetNodeId || targetShotId);
  const camEntity = normalized.entities.find((e) => e.id === normalized.activeCameraId && e.type === 'camera')
    || normalized.entities.find((e) => e.type === 'camera')
    || null;
  const primaryChar = normalized.entities.find((e) => e.type === 'character') || null;
  const camStart = camEntity ? interpolateEntityPose(normalized, camEntity.id, 0) : null;
  const camEnd = camEntity ? interpolateEntityPose(normalized, camEntity.id, normalized.durationSec) : null;
  const charStart = primaryChar ? interpolateEntityPose(normalized, primaryChar.id, 0) : null;

  const shotScale = inferShotScale(camStart, charStart);
  const cameraMovement = inferCameraMovement(normalized, camEntity?.id);
  const blockingSummary = inferBlockingDescription(normalized);
  const focalMm = camStart?.focalMm ?? fovToFocalMm(camStart?.fov ?? 45);
  const cameraSummary = camEntity
    ? `${camEntity.name} ${focalMm}mm · ${shotScale.label}(${shotScale.code}) · ${cameraMovement} · 0s(${round2(camStart.x)},${round2(camStart.y)},${round2(camStart.z)})→${normalized.durationSec}s(${round2(camEnd.x)},${round2(camEnd.y)},${round2(camEnd.z)})`
    : '无虚拟摄像机';

  const hashPayload = {
    schemaVersion: STAGE_SCHEMA_VERSION,
    targetShotId,
    durationSec: normalized.durationSec,
    activeCameraId: normalized.activeCameraId,
    entities: normalized.entities,
    keyframes: normalized.keyframes,
  };
  const stageHash = computeStageHash(hashPayload);

  const prev = normalized.lastWriteback;
  const isSame = prev && prev.stageHash === stageHash && prev.targetShotId === targetShotId;
  const prevVersion = Number(prev?.version || 0);
  const version = isSame ? Math.max(1, prevVersion) : prevVersion + 1;

  const promptAnchorText = `[3D导演台锚点 | ${focalMm}mm · ${shotScale.label} · ${cameraMovement} | ${stageHash}] 走位：${blockingSummary}；机位：${cameraSummary}。`;

  const blockingTable = stageSceneToBlockingTable(normalized, {
    segmentId: targetShotId, sceneId: normalized.sceneId || '',
  });
  const blockingDeclaration = compileBlockingDeclaration(blockingTable);
  const blockingMap = blockingMapReference(blockingTable);
  const record = {
    blocking: blockingTable,
    blockingDeclaration,
    blockingMap: { type: blockingMap.type, role: blockingMap.role, id: blockingMap.id,
      name: blockingMap.name, mimeType: blockingMap.mimeType, dataUri: blockingMap.dataUri },
    handoverCard: deriveHandoverCard(blockingTable),
    schemaVersion: STAGE_SCHEMA_VERSION,
    stageHash,
    version,
    targetShotId,
    targetNodeId,
    durationSec: normalized.durationSec,
    focalMm,
    shotScale: shotScale.label,
    shotScaleCode: shotScale.code,
    cameraMovement,
    blockingSummary,
    cameraSummary,
    promptAnchorText,
    entityCount: normalized.entities.length,
    keyframeCount: normalized.keyframes.length,
    keyframesJson: normalized.keyframes,
    huobaoCompatiblePatch: {
      stageHash,
      version,
      cameraMovement,
      shotScale: shotScale.label,
      blockingSummary,
      promptAnchorText,
      blocking: blockingTable,
      blockingDeclaration,
      directorStage: {
        targetShotId,
        durationSec: normalized.durationSec,
        focalMm,
        shotScale: shotScale.label,
        cameraMovement,
        stageHash,
        version,
      },
    },
    writtenAt: new Date().toISOString(),
  };

  record.promptAnchorText = `${promptAnchorText}\n${blockingDeclaration}`;
  record.huobaoCompatiblePatch.promptAnchorText = record.promptAnchorText;
  return record;
}
