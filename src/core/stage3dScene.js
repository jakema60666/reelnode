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

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const num = (v, d = NaN) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

/** Blocking table -> 3D scene spec (actors, anchor props, camera, ground). */
export function blockingToStage3d(rawTable, opts = {}) {
  const t = normalizeBlockingTable(rawTable);
  const actors = t.placements.filter((p) => p.present).map((p, i) => ({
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
  }));
  const props = t.coordinateSystem.anchors.map((a) => ({
    id: a.id, kind: 'prop', name: a.name, color: '#5f6f82',
    position: { x: a.x, y: 0, z: a.z },
    sizeM: { w: 1.1, h: 0.9, d: 0.7 },
  }));
  const entrances = t.coordinateSystem.entrances.map((e) => ({
    id: e.id, kind: 'entrance', name: e.name,
    position: { x: e.x, y: 0, z: e.z }, sizeM: { w: 1.0, h: 2.1, d: 0.12 },
  }));
  return {
    schemaVersion: STAGE3D_SCHEMA_VERSION,
    segmentId: t.segmentId, sceneId: t.sceneId,
    ground: { extentM: 12, gridStepM: 1 },
    actors, props, entrances,
    camera: {
      id: t.camera.id, name: t.camera.name,
      position: { x: t.camera.x, y: t.camera.y, z: t.camera.z },
      yawDeg: t.camera.yawDeg, fovDeg: t.camera.fovDeg,
      target: actors.length
        ? { x: round2(actors.reduce((s, a) => s + a.position.x, 0) / actors.length), y: 1.0, z: round2(actors.reduce((s, a) => s + a.position.z, 0) / actors.length) }
        : { x: 0, y: 1.0, z: 0 },
    },
    axis: t.axis,
    durationSec: clamp(num(opts.durationSec, 8), 1, 30),
  };
}

/**
 * 3D stage edits (dragged actors / moved camera) -> updated blocking table.
 * edits: [{ id, x, z, facingDeg? }] for actors, camera: {x,z,y,yawDeg,fovDeg}.
 * Anchor binding, posture, task and axis are preserved from the table.
 */
export function stageEditsToBlocking(rawTable, edits = [], cameraEdit = null) {
  const t = normalizeBlockingTable(rawTable);
  const byId = new Map((Array.isArray(edits) ? edits : []).map((e) => [String(e?.id || ''), e]));
  const placements = t.placements.map((p) => {
    const e = byId.get(p.characterId) || byId.get(p.name);
    if (!e) return p;
    return {
      ...p,
      x: round2(clamp(num(e.x, p.x), -12, 12)),
      z: round2(clamp(num(e.z, p.z), -12, 12)),
      facingDeg: e.facingDeg !== undefined ? normalizeDeg(num(e.facingDeg, p.facingDeg)) : p.facingDeg,
    };
  });
  const camera = cameraEdit && typeof cameraEdit === 'object'
    ? {
      ...t.camera,
      x: round2(clamp(num(cameraEdit.x, t.camera.x), -12, 12)),
      z: round2(clamp(num(cameraEdit.z, t.camera.z), -12, 12)),
      y: round2(clamp(num(cameraEdit.y, t.camera.y), 0.3, 6)),
      yawDeg: cameraEdit.yawDeg !== undefined ? normalizeDeg(num(cameraEdit.yawDeg, t.camera.yawDeg)) : t.camera.yawDeg,
      fovDeg: round2(clamp(num(cameraEdit.fovDeg, t.camera.fovDeg), 16, 110)),
    }
    : t.camera;
  return normalizeBlockingTable({ ...t, placements, camera });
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
