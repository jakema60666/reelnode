/**
 * ReelNode — previs preset library: action / camera / formation presets
 * that generate ordinary editable keyframes (never a black box), plus
 * walkTo point-to-point staging with distance-locked gait (no foot slide).
 *
 * Counts: 30 action presets (posture / dialogue / move / combat, each with
 * a beat sheet), 13 camera presets (incl. dolly-zoom with inverse FOV
 * solve keeping subject size), 3 formation presets (2-24 people).
 * Functional naming only. Pure logic — canvas, server and tests share it.
 */
import { normalizeBlockingTable, normalizeDeg, round2 } from './blockingStage.js';

export const PRESET_SCHEMA_VERSION = '1.0.0';
export const WALK_SPEED_MPS = 1.35;
export const RUN_SPEED_MPS = 2.6;
export const STRIDE_M = 0.72;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const num = (v, d = NaN) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const cleanStr = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());

/* ---------------- action presets (30) ----------------
 * beats: [{ at: 0-1 phase, pose: {bob, lean, crouch, armSwing, legSwing,
 * headYaw, gesture} }] sampled with smooth interpolation in previsStage.
 * pose units: bob/crouch metres, lean/headYaw degrees, swings 0-1. */
const B = (at, pose) => ({ at, pose });
function action(id, name, category, durationSec, beats, note) {
  return Object.freeze({ id, name, category, durationSec, beats, note: note || '' });
}
export const ACTION_PRESETS = Object.freeze([
  // posture (8)
  action('act_stand_idle', '站立待机', 'posture', 4, [B(0, { bob: 0, armSwing: 0.05 }), B(0.5, { bob: 0.012, armSwing: 0.08 }), B(1, { bob: 0, armSwing: 0.05 })], '呼吸微动'),
  action('act_sit_down', '坐下', 'posture', 2, [B(0, { crouch: 0 }), B(0.6, { crouch: 0.42, lean: 12 }), B(1, { crouch: 0.55, lean: 4 })]),
  action('act_stand_up', '起身', 'posture', 2, [B(0, { crouch: 0.55, lean: 4 }), B(0.5, { crouch: 0.3, lean: 14 }), B(1, { crouch: 0, lean: 0 })]),
  action('act_kneel', '跪下', 'posture', 2.4, [B(0, { crouch: 0 }), B(0.5, { crouch: 0.45, lean: 10 }), B(1, { crouch: 0.7, lean: 6, headYaw: 0 })]),
  action('act_bow', '鞠躬', 'posture', 2.4, [B(0, { lean: 0 }), B(0.45, { lean: 38, bob: -0.06 }), B(0.7, { lean: 38 }), B(1, { lean: 0 })]),
  action('act_turn_back', '转身回望', 'posture', 2, [B(0, { headYaw: 0 }), B(0.4, { headYaw: 55 }), B(1, { headYaw: 20 })], '配合朝向关键帧转身'),
  action('act_crouch_pick', '蹲下拾取', 'posture', 2.6, [B(0, { crouch: 0 }), B(0.5, { crouch: 0.6, lean: 22, gesture: 0.8 }), B(1, { crouch: 0, gesture: 0.2 })]),
  action('act_lean_wall', '靠墙抱臂', 'posture', 4, [B(0, { lean: -6, gesture: 0.6 }), B(0.5, { lean: -7, headYaw: 12 }), B(1, { lean: -6, gesture: 0.6 })]),
  // dialogue (8)
  action('act_talk_calm', '平静交谈', 'dialogue', 4, [B(0, { gesture: 0.15, headYaw: 0 }), B(0.33, { gesture: 0.4, headYaw: 6, bob: 0.01 }), B(0.66, { gesture: 0.2, headYaw: -5 }), B(1, { gesture: 0.15 })]),
  action('act_talk_argue', '争执指责', 'dialogue', 3, [B(0, { lean: 4, gesture: 0.5 }), B(0.3, { lean: 12, gesture: 1, bob: 0.03 }), B(0.6, { lean: 8, gesture: 0.7 }), B(1, { lean: 5, gesture: 0.5 })]),
  action('act_listen_nod', '倾听点头', 'dialogue', 3, [B(0, { lean: 0 }), B(0.35, { lean: 9 }), B(0.6, { lean: 2 }), B(1, { lean: 8 })]),
  action('act_shake_head', '摇头拒绝', 'dialogue', 2, [B(0, { headYaw: 0 }), B(0.25, { headYaw: -28 }), B(0.55, { headYaw: 28 }), B(0.8, { headYaw: -16 }), B(1, { headYaw: 0 })]),
  action('act_surprise_step', '惊讶后退半步', 'dialogue', 1.6, [B(0, { lean: 0, bob: 0 }), B(0.3, { lean: -10, bob: 0.04, gesture: 0.9 }), B(1, { lean: -4, gesture: 0.5 })]),
  action('act_laugh', '大笑', 'dialogue', 2.4, [B(0, { lean: 0 }), B(0.3, { lean: -12, bob: 0.03 }), B(0.55, { lean: -6, bob: -0.01 }), B(0.8, { lean: -11, bob: 0.02 }), B(1, { lean: 0 })]),
  action('act_cry_wipe', '抹泪', 'dialogue', 3, [B(0, { lean: 6, gesture: 0.3 }), B(0.45, { lean: 14, gesture: 0.9, headYaw: 10 }), B(1, { lean: 8, gesture: 0.4 })]),
  action('act_whisper', '凑近低语', 'dialogue', 3, [B(0, { lean: 0 }), B(0.4, { lean: 16, headYaw: 18, gesture: 0.5 }), B(1, { lean: 12, headYaw: 12 })]),
  // move (7)
  action('act_walk_in', '走入画', 'move', 4, [B(0, { legSwing: 0.9, armSwing: 0.7 }), B(0.8, { legSwing: 0.9, armSwing: 0.7 }), B(1, { legSwing: 0, armSwing: 0.05 })], '配 walkTo 落点'),
  action('act_walk_out', '走出画', 'move', 4, [B(0, { legSwing: 0, armSwing: 0.05 }), B(0.2, { legSwing: 0.9, armSwing: 0.7 }), B(1, { legSwing: 0.9, armSwing: 0.7 })]),
  action('act_run_chase', '奔跑追赶', 'move', 3, [B(0, { legSwing: 1, armSwing: 1, lean: 14, bob: 0.05 }), B(0.5, { legSwing: 1, armSwing: 1, lean: 16, bob: -0.02 }), B(1, { legSwing: 1, armSwing: 1, lean: 14, bob: 0.05 })], '速度≥2.6m/s 转跑步姿态'),
  action('act_sneak', '蹑手蹑脚', 'move', 4, [B(0, { crouch: 0.28, lean: 18, legSwing: 0.45 }), B(0.5, { crouch: 0.32, lean: 20, legSwing: 0.45, headYaw: 24 }), B(1, { crouch: 0.28, lean: 18, legSwing: 0.45 })]),
  action('act_stagger', '踉跄', 'move', 2.4, [B(0, { lean: 6, headYaw: 8 }), B(0.35, { lean: 16, bob: -0.05, gesture: 0.8 }), B(0.7, { lean: -8, bob: 0.02 }), B(1, { lean: 4 })]),
  action('act_push_door', '推门进入', 'move', 3, [B(0, { gesture: 0.2 }), B(0.35, { gesture: 1, lean: 10 }), B(0.65, { legSwing: 0.8, gesture: 0.6 }), B(1, { legSwing: 0, gesture: 0.1 })]),
  action('act_climb_step', '上台阶', 'move', 3, [B(0, { legSwing: 0.6, bob: 0 }), B(0.5, { legSwing: 0.9, bob: 0.14, lean: 10 }), B(1, { legSwing: 0, bob: 0.28 })]),
  // combat (7)
  action('act_punch_combo', '连环拳', 'combat', 2, [B(0, { lean: 8, gesture: 0.4, crouch: 0.12 }), B(0.25, { lean: 16, gesture: 1, bob: 0.02 }), B(0.5, { lean: 10, gesture: 0.5, headYaw: 14 }), B(0.75, { lean: 18, gesture: 1 }), B(1, { lean: 8, gesture: 0.4 })], '周期节拍可循环'),
  action('act_high_kick', '高鞭腿', 'combat', 1.8, [B(0, { crouch: 0.1, lean: 4 }), B(0.4, { legSwing: 1, lean: -14, bob: 0.06 }), B(0.65, { legSwing: 1, lean: -10 }), B(1, { crouch: 0.12, lean: 4 })]),
  action('act_block', '格挡', 'combat', 1.6, [B(0, { gesture: 0.3 }), B(0.3, { gesture: 1, lean: -6, crouch: 0.16 }), B(0.7, { gesture: 0.9, lean: -4 }), B(1, { gesture: 0.4 })]),
  action('act_dodge_roll', '闪避翻滚', 'combat', 1.8, [B(0, { crouch: 0.1 }), B(0.35, { crouch: 0.72, lean: 34, bob: -0.1 }), B(0.7, { crouch: 0.5, lean: 18 }), B(1, { crouch: 0.12, lean: 6 })]),
  action('act_sword_swing', '挥剑横扫', 'combat', 2, [B(0, { gesture: 0.4, headYaw: -18 }), B(0.45, { gesture: 1, lean: 14, headYaw: 22, bob: 0.02 }), B(1, { gesture: 0.5, lean: 6 })]),
  action('act_fall_down', '倒地', 'combat', 2.2, [B(0, { lean: 0 }), B(0.4, { lean: -18, bob: -0.08, gesture: 0.9 }), B(0.75, { crouch: 0.85, lean: -30 }), B(1, { crouch: 1.25, lean: -42 })]),
  action('act_get_up_fight', '倒地起身再战', 'combat', 2.6, [B(0, { crouch: 1.25, lean: -42 }), B(0.45, { crouch: 0.6, lean: 12, gesture: 0.7 }), B(1, { crouch: 0.12, lean: 8, gesture: 0.5 })]),
]);

/* ---------------- camera presets (13) ---------------- */
function cameraPreset(id, name, note) { return Object.freeze({ id, name, note: note || '' }); }
export const CAMERA_PRESETS = Object.freeze([
  cameraPreset('cam_push_in', '推近', '沿视线方向推进'),
  cameraPreset('cam_pull_out', '拉远', '沿视线反向拉开'),
  cameraPreset('cam_truck_left', '横移左', '平行横移不改朝向'),
  cameraPreset('cam_truck_right', '横移右'),
  cameraPreset('cam_arc_push', '弧线推近', '绕主体弧线+推进'),
  cameraPreset('cam_dolly_zoom', '希区柯克变焦', '推进同时反算 fov 保持主体大小'),
  cameraPreset('cam_s_curve', 'S形穿行', '三点 S 形路径'),
  cameraPreset('cam_crane_up', '升起环绕', '升高+小弧环绕'),
  cameraPreset('cam_orbit', '绕拍', '绕主体一周内任意角度'),
  cameraPreset('cam_pan', '摇镜', '机位不动摇 yaw'),
  cameraPreset('cam_tilt', '俯仰摇', '机位高度与俯仰变化'),
  cameraPreset('cam_handheld', '手持呼吸', '小幅噪声位移'),
  cameraPreset('cam_static', '固定机位', '单关键帧锁定'),
]);

/* ---------------- formation presets (3) ---------------- */
export const FORMATION_PRESETS = Object.freeze([
  Object.freeze({ id: 'form_single_row', name: '单排', min: 2, max: 24 }),
  Object.freeze({ id: 'form_staggered', name: '交错双排', min: 2, max: 24 }),
  Object.freeze({ id: 'form_circle', name: '围圈', min: 2, max: 24 }),
]);

export function listPrevisPresets() {
  return {
    schemaVersion: PRESET_SCHEMA_VERSION,
    actions: ACTION_PRESETS.map(({ id, name, category, durationSec, note }) => ({ id, name, category, durationSec, note, beatCount: ACTION_PRESETS.find((a) => a.id === id).beats.length })),
    cameras: CAMERA_PRESETS.map((c) => ({ ...c })),
    formations: FORMATION_PRESETS.map((f) => ({ ...f })),
    counts: { actions: ACTION_PRESETS.length, cameras: CAMERA_PRESETS.length, formations: FORMATION_PRESETS.length },
  };
}

function findPlacement(table, who) {
  const key = cleanStr(who);
  return table.placements.find((p) => p.present && (p.characterId === key || p.name === key)) || null;
}

/** Apply an action preset -> editable action keyframes for one character. */
export function applyActionPreset(rawTable, opts = {}) {
  const table = normalizeBlockingTable(rawTable);
  const preset = ACTION_PRESETS.find((a) => a.id === opts.presetId);
  if (!preset) return { ok: false, errors: [{ code: 'PRESET_ACTION_UNKNOWN', message: `动作预设「${opts.presetId}」不存在` }] };
  const target = findPlacement(table, opts.characterId || opts.name)
    || table.placements.find((p) => p.present);
  if (!target) return { ok: false, errors: [{ code: 'PRESET_NO_CAST', message: '站位表无 present 人物' }] };
  const startSec = Math.max(0, num(opts.startSec, 0));
  const durationSec = clamp(num(opts.durationSec, preset.durationSec), 0.4, 30);
  const loops = Math.max(1, Math.round(num(opts.loops, 1)));
  const actionKeyframes = [];
  for (let loop = 0; loop < loops; loop += 1) {
    for (const beat of preset.beats) {
      if (loop > 0 && beat.at === 0) continue;
      actionKeyframes.push({
        characterId: target.characterId, name: target.name,
        presetId: preset.id, presetName: preset.name,
        t: round2(startSec + (loop + beat.at) * durationSec),
        pose: { bob: 0, lean: 0, crouch: 0, armSwing: 0, legSwing: 0, headYaw: 0, gesture: 0, ...beat.pose },
        editable: true,
      });
    }
  }
  return {
    ok: true, errors: [], preset: { id: preset.id, name: preset.name, category: preset.category },
    characterId: target.characterId, name: target.name,
    startSec, durationSec, endSec: round2(startSec + loops * durationSec), actionKeyframes,
  };
}

/** Inverse FOV for dolly-zoom: keep subject angular size constant. */
export function dollyZoomFov(fovDeg, distFrom, distTo) {
  const half = Math.tan((fovDeg * Math.PI) / 360);
  const ratio = clamp(distTo / Math.max(distFrom, 0.01), 0.1, 10);
  return round2(clamp((2 * Math.atan(half * ratio) * 180) / Math.PI, 16, 110));
}

function lookYaw(from, to) {
  return normalizeDeg(Math.atan2(to.x - from.x, to.z - from.z) * 180 / Math.PI);
}

/** Apply a camera preset -> editable camera keyframes around the subject. */
export function applyCameraPreset(rawTable, opts = {}) {
  const table = normalizeBlockingTable(rawTable);
  const preset = CAMERA_PRESETS.find((c) => c.id === opts.presetId);
  if (!preset) return { ok: false, errors: [{ code: 'PRESET_CAMERA_UNKNOWN', message: `运镜预设「${opts.presetId}」不存在` }] };
  const subject = findPlacement(table, opts.subjectId || opts.subjectName)
    || table.placements.find((p) => p.present) || { x: 0, z: 0 };
  const cam = table.camera;
  const startSec = Math.max(0, num(opts.startSec, 0));
  const durationSec = clamp(num(opts.durationSec, 6), 0.5, 30);
  const amount = clamp(num(opts.amount, 0.35), 0.05, 0.9); // fraction of distance
  const dx = subject.x - cam.x; const dz = subject.z - cam.z;
  const dist = Math.max(Math.hypot(dx, dz), 0.5);
  const fwd = { x: dx / dist, z: dz / dist };
  const right = { x: fwd.z, z: -fwd.x };
  const at = (f, pos, extra = {}) => ({
    t: round2(startSec + f * durationSec),
    x: round2(pos.x), z: round2(pos.z),
    y: round2(extra.y ?? cam.y),
    yawDeg: extra.yawDeg !== undefined ? normalizeDeg(extra.yawDeg) : lookYaw(pos, subject),
    fovDeg: round2(extra.fovDeg ?? cam.fovDeg),
    presetId: preset.id, editable: true,
  });
  const base = { x: cam.x, z: cam.z };
  const move = (along, side = 0) => ({
    x: cam.x + fwd.x * along + right.x * side,
    z: cam.z + fwd.z * along + right.z * side,
  });
  const orbitPos = (deg, radius) => {
    const a = Math.atan2(cam.x - subject.x, cam.z - subject.z) + (deg * Math.PI) / 180;
    return { x: subject.x + Math.sin(a) * radius, z: subject.z + Math.cos(a) * radius };
  };
  let keys = [];
  switch (preset.id) {
    case 'cam_push_in': keys = [at(0, base), at(1, move(dist * amount))]; break;
    case 'cam_pull_out': keys = [at(0, base), at(1, move(-dist * amount))]; break;
    case 'cam_truck_left': keys = [at(0, base, { yawDeg: cam.yawDeg }), at(1, move(0, -dist * amount * 0.6), { yawDeg: cam.yawDeg })]; break;
    case 'cam_truck_right': keys = [at(0, base, { yawDeg: cam.yawDeg }), at(1, move(0, dist * amount * 0.6), { yawDeg: cam.yawDeg })]; break;
    case 'cam_arc_push': keys = [at(0, base), at(0.5, orbitPos(18, dist * (1 - amount * 0.5))), at(1, orbitPos(36, dist * (1 - amount)))]; break;
    case 'cam_dolly_zoom': {
      const endDist = dist * (1 - amount);
      keys = [at(0, base), at(1, move(dist * amount), { fovDeg: dollyZoomFov(cam.fovDeg, dist, endDist) })];
      break;
    }
    case 'cam_s_curve': keys = [at(0, base), at(0.33, move(dist * 0.3, dist * 0.18)), at(0.66, move(dist * 0.55, -dist * 0.15)), at(1, move(dist * amount + dist * 0.2, 0))]; break;
    case 'cam_crane_up': keys = [at(0, base), at(0.5, orbitPos(14, dist * 0.92), { y: cam.y + 1.1 }), at(1, orbitPos(28, dist * 0.85), { y: cam.y + 2.2 })]; break;
    case 'cam_orbit': {
      const deg = clamp(num(opts.orbitDeg, 90), 10, 360);
      keys = [0, 0.25, 0.5, 0.75, 1].map((f) => at(f, orbitPos(deg * f, dist)));
      break;
    }
    case 'cam_pan': {
      const deg = clamp(num(opts.panDeg, 30), 5, 120);
      keys = [at(0, base, { yawDeg: cam.yawDeg - deg / 2 }), at(1, base, { yawDeg: cam.yawDeg + deg / 2 })];
      break;
    }
    case 'cam_tilt': keys = [at(0, base, { y: Math.max(0.4, cam.y - 0.7) }), at(1, base, { y: cam.y + 1.0 })]; break;
    case 'cam_handheld': {
      keys = [0, 0.2, 0.4, 0.6, 0.8, 1].map((f, i) => at(f, move(Math.sin(i * 2.3) * 0.05, Math.cos(i * 1.7) * 0.06),
        { y: cam.y + Math.sin(i * 2.9) * 0.03, yawDeg: cam.yawDeg + Math.sin(i * 2.1) * 1.4 }));
      break;
    }
    default: keys = [at(0, base), at(1, base)];
  }
  return {
    ok: true, errors: [], preset: { id: preset.id, name: preset.name },
    subject: { x: subject.x, z: subject.z, name: subject.name || '' },
    startSec, durationSec, cameraKeyframes: keys,
  };
}

/** Formation preset -> placements (2-24), anchored to nearest anchor if any. */
export function applyFormationPreset(rawTable, opts = {}) {
  const table = normalizeBlockingTable(rawTable);
  const preset = FORMATION_PRESETS.find((f) => f.id === opts.presetId);
  if (!preset) return { ok: false, errors: [{ code: 'PRESET_FORMATION_UNKNOWN', message: `队形预设「${opts.presetId}」不存在` }] };
  const count = Math.round(clamp(num(opts.count, table.placements.filter((p) => p.present).length || 4), preset.min, preset.max));
  const center = {
    x: num(opts.center?.x, table.placements[0]?.x ?? 0),
    z: num(opts.center?.z, table.placements[0]?.z ?? 0),
  };
  const spacing = clamp(num(opts.spacingM, 0.9), 0.45, 3);
  const facingDeg = normalizeDeg(num(opts.facingDeg, table.camera.yawDeg + 180));
  const anchor = table.coordinateSystem.anchors[0] || null;
  const existing = table.placements.filter((p) => p.present);
  const placements = [];
  for (let i = 0; i < count; i += 1) {
    let x; let z;
    if (preset.id === 'form_single_row') {
      x = center.x + (i - (count - 1) / 2) * spacing; z = center.z;
    } else if (preset.id === 'form_staggered') {
      const row = i % 2; const col = Math.floor(i / 2);
      const cols = Math.ceil(count / 2);
      x = center.x + (col - (cols - 1) / 2) * spacing + row * spacing * 0.5;
      z = center.z + row * spacing * 0.85;
    } else {
      const radius = Math.max(spacing, (count * spacing) / (2 * Math.PI));
      const a = (i / count) * Math.PI * 2;
      x = center.x + Math.sin(a) * radius; z = center.z + Math.cos(a) * radius;
    }
    const prev = existing[i];
    placements.push({
      characterId: prev?.characterId || `extra_${i + 1}`,
      name: prev?.name || `群演${i + 1}`,
      x: round2(x), z: round2(z),
      facingDeg: preset.id === 'form_circle'
        ? normalizeDeg(Math.atan2(center.x - x, center.z - z) * 180 / Math.PI) : facingDeg,
      anchorId: prev?.anchorId || anchor?.id || '',
      anchorSide: 'beside', along: round2(count <= 1 ? 0.5 : i / (count - 1)),
      posture: prev?.posture || 'stand', task: prev?.task || '列队',
      present: true, extra: !prev,
    });
  }
  return {
    ok: true, errors: [], preset: { id: preset.id, name: preset.name },
    count, placements,
    blocking: { ...table, placements },
  };
}

/**
 * walkTo: point-to-point walk with distance-locked gait.
 * Duration derives from distance / speed (default 1.35 m/s, >=2.6 run);
 * gait phase advances by travelled distance / stride so feet do not slide.
 */
export function walkTo(rawTable, opts = {}) {
  const table = normalizeBlockingTable(rawTable);
  const target = findPlacement(table, opts.characterId || opts.name);
  if (!target) return { ok: false, errors: [{ code: 'WALKTO_UNKNOWN', message: 'walkTo 人物不在站位表 present 名单' }] };
  const to = { x: num(opts.to?.x), z: num(opts.to?.z) };
  if (!Number.isFinite(to.x) || !Number.isFinite(to.z)) {
    return { ok: false, errors: [{ code: 'WALKTO_TARGET', message: 'walkTo 落点坐标非法' }] };
  }
  const from = { x: target.x, z: target.z };
  const distanceM = round2(Math.hypot(to.x - from.x, to.z - from.z));
  const speedMps = clamp(num(opts.speedMps, WALK_SPEED_MPS), 0.3, 5);
  const startSec = Math.max(0, num(opts.startSec, 0));
  const durationSec = round2(Math.max(distanceM / speedMps, 0.01));
  const running = speedMps >= RUN_SPEED_MPS;
  return {
    ok: true, errors: [],
    characterId: target.characterId, name: target.name,
    from, to: { x: round2(to.x), z: round2(to.z) },
    distanceM, speedMps, running,
    startSec, durationSec, endSec: round2(startSec + durationSec),
    facingDeg: distanceM > 0.05 ? lookYaw(from, to) : target.facingDeg,
    gait: { strideM: STRIDE_M, steps: round2(distanceM / STRIDE_M), phaseLockedToDistance: true },
    walkKeyframe: {
      characterId: target.characterId, name: target.name,
      from, to: { x: round2(to.x), z: round2(to.z) },
      t0: startSec, t1: round2(startSec + durationSec),
      speedMps, distanceM, running, editable: true,
    },
    actionPresetId: running ? 'act_run_chase' : 'act_walk_in',
  };
}

/** Gait phase (0-1) from travelled distance — feet lock to ground. */
export function gaitPhaseAt(distanceTravelledM, strideM = STRIDE_M) {
  const d = Math.max(0, num(distanceTravelledM, 0));
  return round2(((d / strideM) % 1 + 1) % 1);
}
