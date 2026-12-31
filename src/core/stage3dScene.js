/**
 * ReelNode — true 3D director stage scene spec.
 *
 * One staging truth (the blocking table) <-> one 3D scene spec consumed by
 * both renderers: the canvas Three.js stage (WebGL, drag + camera monitor
 * + timeline) and the server software 3D renderer (framing PNG / previs
 * MP4). Dragging an actor in 3D writes back through stageEditsToBlocking,
 * so the table, declaration, top-down map and 3D stage never drift apart.
 */
import { normalizeBlockingTable, normalizeDeg, round2 } from './blockingStage.js';
import { previsColor, samplePrevisFrame } from './previsStage.js';

export const STAGE3D_SCHEMA_VERSION = '1.0.0';
export const POSTURE_HEIGHT_M = Object.freeze({ stand: 1.7, sit: 1.15, kneel: 1.0, lie: 0.45, crouch: 1.1 });
export const DEFAULT_DOF = Object.freeze({ enabled: false, focusDistanceM: 4, aperture: 2.8 });
export const DOF_LIMITS = Object.freeze({ minFocusM: 0.1, maxFocusM: 100, minAperture: 0.7, maxAperture: 32 });
export const MODEL_SCALE_LIMITS = Object.freeze({ min: 0.01, max: 50 });

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const num = (v, d = NaN) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const hasScheme = (s) => /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s);

/** Validate and normalize a GLTF (.glb/.gltf) model URL. */
export function normalizeModelUrl(raw) {
  if (raw === undefined || raw === null || raw === '') return '';
  if (typeof raw !== 'string') throw new Error('MODEL_URL_INVALID: modelUrl/gltfUrl 必须是字符串');
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error('MODEL_URL_INVALID: modelUrl 包含非法控制字符');
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('blob:')) return trimmed;
  if (hasScheme(trimmed) && !lower.startsWith('http://') && !lower.startsWith('https://')) {
    throw new Error(`MODEL_URL_INVALID: 不支持的协议（仅允许 http/https/blob/相对路径）：${trimmed}`);
  }
  const cleanPath = lower.split(/[?#]/, 1)[0];
  if (!cleanPath.endsWith('.glb') && !cleanPath.endsWith('.gltf')) {
    throw new Error(`MODEL_URL_INVALID: 模型仅支持 .glb 或 .gltf 格式：${trimmed}`);
  }
  return trimmed;
}

/** Validate and normalize a model scale factor. */
export function normalizeModelScale(raw) {
  if (raw === undefined || raw === null || raw === '') return 1;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < MODEL_SCALE_LIMITS.min || n > MODEL_SCALE_LIMITS.max) {
    throw new Error(`MODEL_SCALE_INVALID: modelScale 必须在 ${MODEL_SCALE_LIMITS.min}~${MODEL_SCALE_LIMITS.max} 之间`);
  }
  return round2(n);
}

/** Validate and normalize a model yaw offset in degrees. */
export function normalizeModelYawDeg(raw) {
  if (raw === undefined || raw === null || raw === '') return 0;
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new Error('MODEL_YAW_INVALID: modelYawDeg 必须是有限数值');
  }
  return normalizeDeg(n);
}

/** Extract normalized { modelUrl, modelScale, modelYawDeg } from a raw actor/prop record. */
function extractModelBinding(raw = {}, fallback = {}) {
  const urlRaw = raw.modelUrl !== undefined
    ? raw.modelUrl
    : (raw.gltfUrl !== undefined
      ? raw.gltfUrl
      : (fallback.modelUrl !== undefined ? fallback.modelUrl : fallback.gltfUrl));
  const scaleRaw = raw.modelScale !== undefined ? raw.modelScale : fallback.modelScale;
  const yawRaw = raw.modelYawDeg !== undefined ? raw.modelYawDeg : fallback.modelYawDeg;
  return {
    modelUrl: normalizeModelUrl(urlRaw),
    modelScale: normalizeModelScale(scaleRaw),
    modelYawDeg: normalizeModelYawDeg(yawRaw),
  };
}

/** Validate and normalize camera depth-of-field parameters. */
export function normalizeDof(raw) {
  if (raw === undefined || raw === null) {
    return { ...DEFAULT_DOF };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('DOF_INVALID: camera.dof 必须是对象 { enabled, focusDistanceM, aperture }');
  }
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') {
    throw new Error('DOF_INVALID: camera.dof.enabled 必须是布尔值');
  }
  let focusDistanceM = DEFAULT_DOF.focusDistanceM;
  if (raw.focusDistanceM !== undefined) {
    if (raw.focusDistanceM === null || raw.focusDistanceM === '' || typeof raw.focusDistanceM === 'boolean') {
      throw new Error(`DOF_INVALID: focusDistanceM 必须是 ${DOF_LIMITS.minFocusM}~${DOF_LIMITS.maxFocusM} 之间的数值`);
    }
    const f = Number(raw.focusDistanceM);
    if (!Number.isFinite(f) || f < DOF_LIMITS.minFocusM || f > DOF_LIMITS.maxFocusM) {
      throw new Error(`DOF_INVALID: focusDistanceM 必须在 ${DOF_LIMITS.minFocusM}~${DOF_LIMITS.maxFocusM}m 之间`);
    }
    focusDistanceM = round2(f);
  }
  let aperture = DEFAULT_DOF.aperture;
  if (raw.aperture !== undefined) {
    if (raw.aperture === null || raw.aperture === '' || typeof raw.aperture === 'boolean') {
      throw new Error(`DOF_INVALID: aperture 必须是 ${DOF_LIMITS.minAperture}~${DOF_LIMITS.maxAperture} 之间的数值`);
    }
    const a = Number(raw.aperture);
    if (!Number.isFinite(a) || a < DOF_LIMITS.minAperture || a > DOF_LIMITS.maxAperture) {
      throw new Error(`DOF_INVALID: aperture 必须在 ${DOF_LIMITS.minAperture}~${DOF_LIMITS.maxAperture}（f-stop）之间`);
    }
    aperture = round2(a);
  }
  return {
    enabled: raw.enabled === true,
    focusDistanceM,
    aperture,
  };
}

/** Validate and normalize an equirectangular panorama background URL. */
export function normalizePanoramaUrl(raw) {
  if (raw === undefined || raw === null || raw === '') return '';
  if (typeof raw !== 'string') throw new Error('PANORAMA_URL_INVALID: panoramaUrl 必须是字符串');
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error('PANORAMA_URL_INVALID: panoramaUrl 包含非法控制字符');
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('blob:')) return trimmed;
  if (lower.startsWith('data:')) {
    if (/^data:image\/(?:png|jpe?g|webp|gif|avif|bmp);/i.test(trimmed)) return trimmed;
    throw new Error('PANORAMA_URL_INVALID: data URL 仅支持常见位图格式（png/jpg/webp/gif/avif/bmp）');
  }
  if (hasScheme(trimmed) && !lower.startsWith('http://') && !lower.startsWith('https://')) {
    throw new Error(`PANORAMA_URL_INVALID: 不支持的协议（仅允许 http/https/blob/data 位图/相对路径）：${trimmed}`);
  }
  return trimmed;
}

const PANORAMA_FALLBACK_NOTE = '全景背景（等距柱状图）：画布侧以全景球体/背景纹理渲染；服务端渲染无 WebGL/图像解码，采用渐变天空与地平线近似。';

function resolvePanoramaUrl(rawTable, opts = {}) {
  const rawScene = rawTable && typeof rawTable.scene === 'object' && rawTable.scene ? rawTable.scene : {};
  const optScene = opts && typeof opts.scene === 'object' && opts.scene ? opts.scene : {};
  const candidate = opts?.panoramaUrl !== undefined
    ? opts.panoramaUrl
    : (optScene.panoramaUrl !== undefined
      ? optScene.panoramaUrl
      : (rawScene.panoramaUrl !== undefined ? rawScene.panoramaUrl : rawTable?.panoramaUrl));
  return normalizePanoramaUrl(candidate);
}

/** Blocking table -> 3D scene spec (actors, anchor props, camera, ground, scene). */
export function blockingToStage3d(rawTable, opts = {}) {
  const t = normalizeBlockingTable(rawTable);
  const rawPlacements = Array.isArray(rawTable?.placements) ? rawTable.placements : [];
  const rawAnchors = Array.isArray(rawTable?.coordinateSystem?.anchors) ? rawTable.coordinateSystem.anchors : [];
  const rawPlacementById = new Map();
  for (const rp of rawPlacements) {
    if (!rp || typeof rp !== 'object') continue;
    const key = String(rp.characterId || rp.id || '').trim();
    if (key) rawPlacementById.set(key, rp);
    const name = String(rp.name || '').trim();
    if (name && !rawPlacementById.has(name)) rawPlacementById.set(name, rp);
  }
  const rawAnchorById = new Map();
  for (const ra of rawAnchors) {
    if (!ra || typeof ra !== 'object') continue;
    const key = String(ra.id || '').trim();
    if (key) rawAnchorById.set(key, ra);
    const name = String(ra.name || '').trim();
    if (name && !rawAnchorById.has(name)) rawAnchorById.set(name, ra);
  }
  const actors = t.placements.filter((p) => p.present).map((p, i) => {
    const raw = rawPlacementById.get(p.characterId) || rawPlacementById.get(p.name) || {};
    const model = extractModelBinding(raw);
    return {
      id: p.characterId || `actor_${i + 1}`,
      kind: 'actor',
      name: p.name || p.characterId,
      color: previsColor(i).hex,
      colorName: previsColor(i).name,
      position: { x: p.x, y: 0, z: p.z },
      facingDeg: p.facingDeg,
      posture: p.posture || 'stand',
      heightM: POSTURE_HEIGHT_M[p.posture] || 1.7,
      task: p.task,
      anchorId: p.anchorId,
      modelUrl: model.modelUrl,
      modelScale: model.modelScale,
      modelYawDeg: model.modelYawDeg,
    };
  });
  const props = t.coordinateSystem.anchors.map((a) => {
    const raw = rawAnchorById.get(a.id) || rawAnchorById.get(a.name) || {};
    const model = extractModelBinding(raw);
    return {
      id: a.id, kind: 'prop', name: a.name, color: '#5f6f82',
      position: { x: a.x, y: 0, z: a.z },
      sizeM: { w: 1.1, h: 0.9, d: 0.7 },
      modelUrl: model.modelUrl,
      modelScale: model.modelScale,
      modelYawDeg: model.modelYawDeg,
    };
  });
  const entrances = t.coordinateSystem.entrances.map((e) => ({
    id: e.id, kind: 'entrance', name: e.name,
    position: { x: e.x, y: 0, z: e.z }, sizeM: { w: 1.0, h: 2.1, d: 0.12 },
  }));
  const dof = normalizeDof(opts?.camera?.dof !== undefined ? opts.camera.dof : rawTable?.camera?.dof);
  const rawScene = rawTable && typeof rawTable.scene === 'object' && rawTable.scene ? rawTable.scene : {};
  const panoramaUrl = resolvePanoramaUrl(rawTable, opts);
  return {
    schemaVersion: STAGE3D_SCHEMA_VERSION,
    segmentId: t.segmentId, sceneId: t.sceneId,
    ground: { extentM: 12, gridStepM: 1 },
    scene: {
      ...rawScene,
      panoramaUrl,
      panoramaNote: panoramaUrl ? PANORAMA_FALLBACK_NOTE : '',
    },
    actors, props, entrances,
    camera: {
      id: t.camera.id, name: t.camera.name,
      position: { x: t.camera.x, y: t.camera.y, z: t.camera.z },
      yawDeg: t.camera.yawDeg, fovDeg: t.camera.fovDeg,
      target: actors.length
        ? { x: round2(actors.reduce((s, a) => s + a.position.x, 0) / actors.length), y: 1.0, z: round2(actors.reduce((s, a) => s + a.position.z, 0) / actors.length) }
        : { x: 0, y: 1.0, z: 0 },
      dof,
    },
    axis: t.axis,
    durationSec: clamp(num(opts.durationSec, 8), 1, 30),
  };
}

/**
 * 3D stage edits (dragged actors / moved camera / model bindings / dof / panorama) -> updated blocking table.
 * edits: [{ id, x?, z?, facingDeg?, modelUrl?/gltfUrl?, modelScale?, modelYawDeg? }] for actors/props,
 * cameraEdit: { x?, z?, y?, yawDeg?, fovDeg?, dof? }, sceneEdit: { panoramaUrl? }.
 * Anchor binding, posture, task, axis, model bindings, camera.dof and scene.panoramaUrl are preserved.
 */
export function stageEditsToBlocking(rawTable, edits = [], cameraEdit = null, sceneEdit = null) {
  const t = normalizeBlockingTable(rawTable);
  const rawPlacements = Array.isArray(rawTable?.placements) ? rawTable.placements : [];
  const rawAnchors = Array.isArray(rawTable?.coordinateSystem?.anchors) ? rawTable.coordinateSystem.anchors : [];
  const rawPlacementById = new Map();
  for (const rp of rawPlacements) {
    if (!rp || typeof rp !== 'object') continue;
    const key = String(rp.characterId || rp.id || '').trim();
    if (key) rawPlacementById.set(key, rp);
    const name = String(rp.name || '').trim();
    if (name && !rawPlacementById.has(name)) rawPlacementById.set(name, rp);
  }
  const rawAnchorById = new Map();
  for (const ra of rawAnchors) {
    if (!ra || typeof ra !== 'object') continue;
    const key = String(ra.id || '').trim();
    if (key) rawAnchorById.set(key, ra);
    const name = String(ra.name || '').trim();
    if (name && !rawAnchorById.has(name)) rawAnchorById.set(name, ra);
  }
  const byId = new Map((Array.isArray(edits) ? edits : []).map((e) => [String(e?.id || ''), e]));
  const placements = t.placements.map((p) => {
    const raw = rawPlacementById.get(p.characterId) || rawPlacementById.get(p.name) || {};
    const e = byId.get(p.characterId) || byId.get(p.name);
    const model = extractModelBinding(e || {}, raw);
    const next = {
      ...p,
      modelUrl: model.modelUrl,
      modelScale: model.modelScale,
      modelYawDeg: model.modelYawDeg,
    };
    if (!e) return next;
    return {
      ...next,
      x: e.x !== undefined ? round2(clamp(num(e.x, p.x), -12, 12)) : p.x,
      z: e.z !== undefined ? round2(clamp(num(e.z, p.z), -12, 12)) : p.z,
      facingDeg: e.facingDeg !== undefined ? normalizeDeg(num(e.facingDeg, p.facingDeg)) : p.facingDeg,
    };
  });
  const anchors = t.coordinateSystem.anchors.map((a) => {
    const raw = rawAnchorById.get(a.id) || rawAnchorById.get(a.name) || {};
    const e = byId.get(a.id) || byId.get(a.name);
    const model = extractModelBinding(e || {}, raw);
    const next = {
      ...a,
      modelUrl: model.modelUrl,
      modelScale: model.modelScale,
      modelYawDeg: model.modelYawDeg,
    };
    if (!e) return next;
    return {
      ...next,
      x: e.x !== undefined ? round2(clamp(num(e.x, a.x), -12, 12)) : a.x,
      z: e.z !== undefined ? round2(clamp(num(e.z, a.z), -12, 12)) : a.z,
    };
  });
  const dof = normalizeDof(
    cameraEdit && typeof cameraEdit === 'object' && cameraEdit.dof !== undefined
      ? cameraEdit.dof
      : rawTable?.camera?.dof,
  );
  const camera = cameraEdit && typeof cameraEdit === 'object'
    ? {
      ...t.camera,
      x: round2(clamp(num(cameraEdit.x, t.camera.x), -12, 12)),
      z: round2(clamp(num(cameraEdit.z, t.camera.z), -12, 12)),
      y: round2(clamp(num(cameraEdit.y, t.camera.y), 0.3, 6)),
      yawDeg: cameraEdit.yawDeg !== undefined ? normalizeDeg(num(cameraEdit.yawDeg, t.camera.yawDeg)) : t.camera.yawDeg,
      fovDeg: round2(clamp(num(cameraEdit.fovDeg, t.camera.fovDeg), 16, 110)),
      dof,
    }
    : { ...t.camera, dof };
  const rawScene = rawTable && typeof rawTable.scene === 'object' && rawTable.scene ? rawTable.scene : {};
  const panoramaUrl = resolvePanoramaUrl(rawTable, sceneEdit && typeof sceneEdit === 'object' ? { scene: sceneEdit } : {});
  const normalized = normalizeBlockingTable({ ...t, placements, camera, coordinateSystem: { ...t.coordinateSystem, anchors } });
  return {
    ...normalized,
    placements,
    coordinateSystem: {
      ...normalized.coordinateSystem,
      anchors,
    },
    camera: {
      ...normalized.camera,
      dof,
    },
    scene: {
      ...rawScene,
      panoramaUrl,
      panoramaNote: panoramaUrl ? PANORAMA_FALLBACK_NOTE : '',
    },
  };
}

/** Sample the 3D scene at a timeline instant (walk + action pose + camera). */
export function sampleStage3dAt(rawTable, plan, timeSec) {
  const spec = blockingToStage3d(rawTable, { durationSec: plan?.durationSec });
  const frame = samplePrevisFrame(rawTable, plan, timeSec);
  const byId = new Map(frame.placements.map((p) => [p.characterId || p.name, p]));
  spec.actors = spec.actors.map((actor) => {
    const p = byId.get(actor.id) || byId.get(actor.name);
    if (!p) return actor;
    return {
      ...actor,
      position: { x: p.x, y: round2((p.pose?.bob || 0) - (p.pose?.crouch || 0) * 0.55), z: p.z },
      facingDeg: p.facingDeg,
      moving: p.moving,
      pose: p.pose,
      gaitPhase: p.gaitPhase,
      actionPresetId: p.actionPresetId,
    };
  });
  spec.camera = {
    ...spec.camera,
    position: { x: frame.camera.x, y: frame.camera.y, z: frame.camera.z },
    yawDeg: frame.camera.yawDeg, fovDeg: frame.camera.fovDeg,
  };
  spec.timeSec = frame.t;
  return spec;
}
