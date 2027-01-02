/**
 * ReelNode — previs channel: framing-shot composition compile + previs
 * video plan, derived from the same blocking table that feeds the
 * top-down map and the declaration line (one staging truth, three views).
 *
 *  - Framing shot （取景截图）: camera-view image + per-person screen
 *    coordinates (%) + mannequin colour bound to the character reference
 *    image. Rides dispatch referenceOrder at slot 1 as the first-frame
 *    composition baseline; the top-down blocking map stays as the
 *    scheduling view. The two complement, never replace, each other.
 *  - Previs video （预演视频）: blocking table + walk/camera keyframes
 *    sampled frame by frame and rendered to MP4 (server/previsRender.mjs),
 *    attached to video dispatch as a typed previs_video reference.
 *    Blocking and camera timing follow the previs; the mannequins
 *    themselves never appear in the generated frame.
 *
 * Pure logic only (no fs / no ffmpeg) so canvas, server and tests share it.
 */

import {
  normalizeBlockingTable, projectToCamera, round2, normalizeDeg,
} from './blockingStage.js';
import { gaitPhaseAt, STRIDE_M } from './previsPresets.js';

export const PREVIS_SCHEMA_VERSION = '1.0.0';
export const PREVIS_DEFAULT_FPS = 12;
export const PREVIS_MAX_DURATION_SEC = 30;
export const PREVIS_MIN_DURATION_SEC = 1;
export const PREVIS_DEFAULT_ASPECT_RATIO = '9:16';
export const PREVIS_ASPECT_RATIOS = Object.freeze({
  '9:16': Object.freeze({ w: 9, h: 16, ratio: 9 / 16 }),
  '16:9': Object.freeze({ w: 16, h: 9, ratio: 16 / 9 }),
  '1:1': Object.freeze({ w: 1, h: 1, ratio: 1 }),
  '3:4': Object.freeze({ w: 3, h: 4, ratio: 3 / 4 }),
  '4:3': Object.freeze({ w: 4, h: 3, ratio: 4 / 3 }),
});
export const PREVIS_SUPPORTED_ASPECT_RATIOS = Object.freeze(Object.keys(PREVIS_ASPECT_RATIOS));
export const PREVIS_MIN_DIM = 180;
export const PREVIS_MAX_DIM = 1920;
const PREVIS_DEFAULT_PLAN_LONG_EDGE = 640;
const PREVIS_DEFAULT_FRAMING_LONG_EDGE = 1280;
const WINDOWS_RESERVED_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;

/** Mannequin colours, index-aligned with blocking-map dots. */
export const PREVIS_COLORS = Object.freeze([
  { hex: '#38bdf8', name: '天蓝色' },
  { hex: '#f472b6', name: '粉红色' },
  { hex: '#34d399', name: '薄荷绿色' },
  { hex: '#fbbf24', name: '琥珀黄色' },
  { hex: '#a78bfa', name: '紫罗兰色' },
  { hex: '#fb7185', name: '珊瑚红色' },
]);

const cleanStr = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());
const num = (v, d = NaN) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const even = (v) => Math.max(2, Math.round(v / 2) * 2);
const evenClamp = (v, lo = PREVIS_MIN_DIM, hi = PREVIS_MAX_DIM) => clamp(even(v), lo, hi);
const smooth = (t) => { const x = clamp(t, 0, 1); return x * x * (3 - 2 * x); };
const lerp = (a, b, t) => a + (b - a) * t;
const POSTURE_LABEL = { stand: '站立', sit: '坐', kneel: '跪', lie: '躺', crouch: '蹲' };
const POSTURE_HEIGHT_M = { stand: 1.7, sit: 1.15, kneel: 1.0, lie: 0.45, crouch: 1.1 };

function matchPresetAspect(ratio) {
  if (!Number.isFinite(ratio) || ratio <= 0) return null;
  for (const [label, spec] of Object.entries(PREVIS_ASPECT_RATIOS)) {
    if (Math.abs(ratio / spec.ratio - 1) <= 0.02) return { aspectRatio: label, ...spec };
  }
  return null;
}

/**
 * Normalize a previs aspectRatio string ('9:16' | '16:9' | '1:1' | '3:4' | '4:3').
 * Empty/undefined falls back to PREVIS_DEFAULT_ASPECT_RATIO ('9:16').
 */
export function normalizePrevisAspectRatio(raw, fallback = PREVIS_DEFAULT_ASPECT_RATIO) {
  const s = cleanStr(raw).replace(/：/g, ':');
  if (!s) {
    const fb = PREVIS_ASPECT_RATIOS[fallback] || PREVIS_ASPECT_RATIOS[PREVIS_DEFAULT_ASPECT_RATIO];
    const label = PREVIS_ASPECT_RATIOS[fallback] ? fallback : PREVIS_DEFAULT_ASPECT_RATIO;
    return { ok: true, aspectRatio: label, aspectW: fb.w, aspectH: fb.h, ratio: fb.ratio, explicit: false };
  }
  const spec = PREVIS_ASPECT_RATIOS[s];
  if (!spec) {
    return {
      ok: false,
      code: 'PREVIS_ASPECT_INVALID',
      message: `预演画幅「${s}」不支持，须为 ${PREVIS_SUPPORTED_ASPECT_RATIOS.join(' / ')}`,
    };
  }
  return { ok: true, aspectRatio: s, aspectW: spec.w, aspectH: spec.h, ratio: spec.ratio, explicit: true };
}

/**
 * Resolve concrete even pixel dimensions and aspect metadata for previs rendering.
 * Priority: explicit aspectRatio > explicit width+height > explicit aspectW+aspectH > default 9:16.
 */
export function resolvePrevisDimensions(aspectRatioRaw, opts = {}, { defaultLongEdge = PREVIS_DEFAULT_PLAN_LONG_EDGE } = {}) {
  const hasExplicitAspect = aspectRatioRaw !== undefined && aspectRatioRaw !== null && cleanStr(aspectRatioRaw) !== '';
  const hasW = opts.width !== undefined && opts.width !== null && opts.width !== '' && Number.isFinite(Number(opts.width)) && Number(opts.width) > 0;
  const hasH = opts.height !== undefined && opts.height !== null && opts.height !== '' && Number.isFinite(Number(opts.height)) && Number(opts.height) > 0;
  const hasAW = opts.aspectW !== undefined && opts.aspectW !== null && opts.aspectW !== '' && Number.isFinite(Number(opts.aspectW)) && Number(opts.aspectW) > 0;
  const hasAH = opts.aspectH !== undefined && opts.aspectH !== null && opts.aspectH !== '' && Number.isFinite(Number(opts.aspectH)) && Number(opts.aspectH) > 0;

  let aspect;
  if (hasExplicitAspect) {
    aspect = normalizePrevisAspectRatio(aspectRatioRaw);
    if (!aspect.ok) return aspect;
  } else if (hasW && hasH) {
    const rw = evenClamp(Number(opts.width));
    const rh = evenClamp(Number(opts.height));
    const matched = matchPresetAspect(rw / rh);
    aspect = matched
      ? { ok: true, aspectRatio: matched.aspectRatio, aspectW: matched.w, aspectH: matched.h, ratio: matched.ratio, explicit: false }
      : { ok: true, aspectRatio: `${rw}:${rh}`, aspectW: rw, aspectH: rh, ratio: rw / rh, explicit: false };
    return { ok: true, width: rw, height: rh, ...aspect };
  } else if (hasAW && hasAH) {
    const aw = Number(opts.aspectW);
    const ah = Number(opts.aspectH);
    const matched = matchPresetAspect(aw / ah);
    aspect = matched
      ? { ok: true, aspectRatio: matched.aspectRatio, aspectW: matched.w, aspectH: matched.h, ratio: matched.ratio, explicit: false }
      : { ok: true, aspectRatio: `${aw}:${ah}`, aspectW: aw, aspectH: ah, ratio: aw / ah, explicit: false };
  } else {
    aspect = normalizePrevisAspectRatio(undefined);
  }

  let width;
  let height;
  if (hasW && hasH) {
    width = evenClamp(Number(opts.width));
    height = evenClamp(Number(opts.height));
  } else if (hasW) {
    width = evenClamp(Number(opts.width));
    height = evenClamp(width / aspect.ratio);
  } else if (hasH) {
    height = evenClamp(Number(opts.height));
    width = evenClamp(height * aspect.ratio);
  } else {
    const longEdge = evenClamp(num(opts.longEdge, defaultLongEdge));
    if (aspect.ratio >= 1) {
      width = longEdge;
      height = evenClamp(longEdge / aspect.ratio);
    } else {
      height = longEdge;
      width = evenClamp(longEdge * aspect.ratio);
    }
  }
  return { ok: true, width, height, ...aspect };
}

/**
 * Pure path safety validation for previs media outputs/references (MP4 / PNG).
 * Rejects control chars, URL-encoded traversal, '..' segments, prototype names,
 * Windows reserved names, trailing dots, and unexpected extensions.
 */
export function validatePrevisVideoPath(rawPath, opts = {}) {
  const expectedExt = cleanStr(opts.expectedExt ?? '.mp4').toLowerCase();
  if (typeof rawPath !== 'string') {
    return { ok: false, code: 'PREVIS_PATH_INVALID', error: '预演文件路径必须是字符串' };
  }
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return { ok: false, code: 'PREVIS_PATH_INVALID', error: '预演文件路径不能为空' };
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    return { ok: false, code: 'PREVIS_PATH_INVALID', error: '预演文件路径包含非法控制字符' };
  }
  if (/%25/i.test(trimmed)) {
    return { ok: false, code: 'PREVIS_PATH_TRAVERSAL', error: '禁止双重 URL 编码路径' };
  }
  let decoded = trimmed;
  if (/%[0-9a-f]{2}/i.test(trimmed)) {
    try { decoded = decodeURIComponent(trimmed); } catch {
      return { ok: false, code: 'PREVIS_PATH_TRAVERSAL', error: '预演文件路径 URL 编码无效' };
    }
  }
  if (/[\u0000-\u001f\u007f]/.test(decoded)) {
    return { ok: false, code: 'PREVIS_PATH_INVALID', error: '解码后路径包含非法控制字符' };
  }
  if (/[/\\]$/.test(decoded)) {
    return { ok: false, code: 'PREVIS_PATH_INVALID', error: '预演文件路径不能以路径分隔符结尾' };
  }
  const withoutDrive = decoded.replace(/^[a-zA-Z]:/, '');
  const segments = withoutDrive.split(/[/\\]/).filter((s) => s.length > 0);
  if (!segments.length) {
    return { ok: false, code: 'PREVIS_PATH_INVALID', error: '预演文件路径不能为空' };
  }
  for (const seg of segments) {
    if (seg === '..' || seg.includes('..') || seg === '.') {
      return { ok: false, code: 'PREVIS_PATH_TRAVERSAL', error: `禁止路径穿越段：${seg}` };
    }
    if (seg === '__proto__' || seg === 'constructor' || seg === 'prototype') {
      return { ok: false, code: 'PREVIS_PATH_INVALID', error: `禁止保留路径段：${seg}` };
    }
    if (seg.endsWith('.')) {
      return { ok: false, code: 'PREVIS_PATH_INVALID', error: `禁止尾随句点路径段：${seg}` };
    }
    const baseName = seg.split('.')[0];
    if (WINDOWS_RESERVED_RE.test(seg) || WINDOWS_RESERVED_RE.test(baseName)) {
      return { ok: false, code: 'PREVIS_PATH_INVALID', error: `禁止 Windows 保留文件名：${seg}` };
    }
  }
  const fileName = segments[segments.length - 1];
  if (expectedExt && !fileName.toLowerCase().endsWith(expectedExt)) {
    return { ok: false, code: 'PREVIS_PATH_EXT_INVALID', error: `预演文件扩展名须为 ${expectedExt}：${fileName}` };
  }
  return { ok: true, value: trimmed };
}

/** Build deterministic node auto-binding metadata for a previs artifact. */
export function buildPrevisNodeBinding(rawTable, plan, opts = {}) {
  const t = normalizeBlockingTable(rawTable);
  const targetNodeId = cleanStr(opts.targetNodeId || opts.nodeId || rawTable?.targetNodeId || t.segmentId || t.sceneId);
  const aspectRatio = cleanStr(plan?.aspectRatio || opts.aspectRatio) || PREVIS_DEFAULT_ASPECT_RATIO;
  const field = cleanStr(opts.field) || 'previsVideo';
  const referenceType = cleanStr(opts.referenceType) || 'previs_video';
  const bound = Boolean(opts.path || opts.url);
  return {
    autoBind: opts.autoBind !== false,
    targetNodeId: targetNodeId || null,
    segmentId: t.segmentId || null,
    sceneId: t.sceneId || null,
    field,
    referenceType,
    slot: opts.attachmentIndex ? Number(opts.attachmentIndex) : null,
    aspectRatio,
    width: num(plan?.width, null),
    height: num(plan?.height, null),
    bound,
    ...(opts.path ? { path: opts.path } : {}),
    ...(opts.url ? { url: opts.url } : {}),
  };
}

export function previsColor(index) {
  return PREVIS_COLORS[((index % PREVIS_COLORS.length) + PREVIS_COLORS.length) % PREVIS_COLORS.length];
}

/**
 * Validate + normalize previs options against a blocking table.
 * Returns { ok, errors, durationSec, fps, frameCount, width, height,
 *           aspectRatio, aspectW, aspectH, cameraKeyframes, walkKeyframes, actionKeyframes }.
 * Walk keyframes derive from table.movements (from->to across the segment,
 * or explicit t0/t1 seconds when provided); extra opts.walkKeyframes
 * [{characterId|name, from, to, t0, t1}] merge in (sample / director edits).
 */
export function normalizePrevisPlan(rawTable, opts = {}) {
  const t = normalizeBlockingTable(rawTable);
  const errors = [];
  const durationSec = round2(num(opts.durationSec, 8));
  if (!Number.isFinite(durationSec) || durationSec < PREVIS_MIN_DURATION_SEC || durationSec > PREVIS_MAX_DURATION_SEC) {
    errors.push({ code: 'PREVIS_DURATION_INVALID', message: `预演时长 ${opts.durationSec} 非法，须 ${PREVIS_MIN_DURATION_SEC}-${PREVIS_MAX_DURATION_SEC} 秒` });
  }
  const fps = [12, 24].includes(Number(opts.fps)) ? Number(opts.fps) : PREVIS_DEFAULT_FPS;
  const dims = resolvePrevisDimensions(opts.aspectRatio, opts, { defaultLongEdge: PREVIS_DEFAULT_PLAN_LONG_EDGE });
  if (!dims.ok) {
    errors.push({ code: dims.code, message: dims.message });
  }
  const fallbackDims = dims.ok ? dims : resolvePrevisDimensions(PREVIS_DEFAULT_ASPECT_RATIO, {}, { defaultLongEdge: PREVIS_DEFAULT_PLAN_LONG_EDGE });
  const { width, height, aspectRatio, aspectW, aspectH } = fallbackDims;
  const present = t.placements.filter((p) => p.present);
  if (!present.length) errors.push({ code: 'PREVIS_NO_CAST', message: '预演站位表无 present 人物' });
  for (const p of present) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.z)) {
      errors.push({ code: 'PREVIS_COORDS_INVALID', message: `${p.name || p.characterId} 坐标非法，预演无法采样` });
    }
  }
  const dur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 8;
  const walkKeyframes = [];
  const pushWalk = (m, source) => {
    const who = cleanStr(m?.characterId || m?.id);
    const name = cleanStr(m?.name);
    const target = present.find((p) => (who && p.characterId === who) || (name && p.name === name));
    if (!target) {
      errors.push({ code: 'PREVIS_WALK_UNKNOWN', message: `走位关键帧人物「${name || who}」不在站位表 present 名单` });
      return;
    }
    const from = m.from && typeof m.from === 'object' ? { x: num(m.from.x), z: num(m.from.z) } : { x: target.x, z: target.z };
    const to = m.to && typeof m.to === 'object' ? { x: num(m.to.x), z: num(m.to.z) } : { x: target.x, z: target.z };
    if (![from.x, from.z, to.x, to.z].every(Number.isFinite)) {
      errors.push({ code: 'PREVIS_WALK_COORDS', message: `${target.name || who} 走位起止坐标非法` });
      return;
    }
    const t0 = clamp(num(m.t0, 0), 0, dur);
    const t1 = clamp(num(m.t1, dur), 0, dur);
    if (t1 <= t0) {
      errors.push({ code: 'PREVIS_WALK_TIME', message: `${target.name || who} 走位时间窗非法（${t0}s→${t1}s）` });
      return;
    }
    walkKeyframes.push({
      characterId: target.characterId, name: target.name, from, to,
      t0: round2(t0), t1: round2(t1), source,
    });
  };
  for (const m of t.movements) pushWalk(m, 'blocking_movement');
  for (const m of (Array.isArray(opts.walkKeyframes) ? opts.walkKeyframes : [])) pushWalk(m, 'explicit');

  const cameraKeyframes = (Array.isArray(opts.cameraKeyframes) ? opts.cameraKeyframes : [])
    .map((k) => ({
      t: clamp(num(k?.t, 0), 0, dur),
      x: num(k?.x, t.camera.x), z: num(k?.z, t.camera.z),
      y: num(k?.y, t.camera.y),
      yawDeg: normalizeDeg(num(k?.yawDeg ?? k?.yaw, t.camera.yawDeg)),
      fovDeg: clamp(num(k?.fovDeg ?? k?.fov, t.camera.fovDeg), 16, 110),
    }))
    .filter((k) => [k.x, k.z].every(Number.isFinite))
    .sort((a, b) => a.t - b.t);
  for (const k of (Array.isArray(opts.cameraKeyframes) ? opts.cameraKeyframes : [])) {
    if (!Number.isFinite(num(k?.x, t.camera.x)) || !Number.isFinite(num(k?.z, t.camera.z))) {
      errors.push({ code: 'PREVIS_CAMERA_COORDS', message: '机位关键帧坐标非法' });
    }
  }
  const actionKeyframes = (Array.isArray(opts.actionKeyframes) ? opts.actionKeyframes : [])
    .map((k) => {
      const who = cleanStr(k?.characterId || k?.id);
      const name = cleanStr(k?.name);
      const target = present.find((pp) => (who && pp.characterId === who) || (name && pp.name === name));
      if (!target) {
        errors.push({ code: 'PREVIS_ACTION_UNKNOWN', message: `动作关键帧人物「${name || who}」不在站位表 present 名单` });
        return null;
      }
      const pose = k?.pose && typeof k.pose === 'object' ? k.pose : {};
      return {
        characterId: target.characterId, name: target.name,
        presetId: cleanStr(k?.presetId), presetName: cleanStr(k?.presetName),
        t: round2(clamp(num(k?.t, 0), 0, dur)),
        pose: {
          bob: round2(num(pose.bob, 0)), lean: round2(num(pose.lean, 0)),
          crouch: round2(num(pose.crouch, 0)), armSwing: round2(num(pose.armSwing, 0)),
          legSwing: round2(num(pose.legSwing, 0)), headYaw: round2(num(pose.headYaw, 0)),
          gesture: round2(num(pose.gesture, 0)),
        },
        editable: true,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.t - b.t);
  return {
    ok: errors.length === 0, errors,
    schemaVersion: PREVIS_SCHEMA_VERSION,
    segmentId: t.segmentId, sceneId: t.sceneId,
    durationSec: dur, fps, frameCount: Math.max(1, Math.round(dur * fps)),
    width, height, aspectRatio, aspectW, aspectH,
    walkKeyframes, cameraKeyframes, actionKeyframes,
  };
}

function sampleCamera(table, plan, timeSec) {
  const base = { ...table.camera };
  const keys = Array.isArray(plan?.cameraKeyframes) ? plan.cameraKeyframes : [];
  if (!keys.length) return base;
  if (timeSec <= keys[0].t) return { ...base, ...keys[0] };
  const last = keys[keys.length - 1];
  if (timeSec >= last.t) return { ...base, ...last };
  for (let i = 0; i < keys.length - 1; i += 1) {
    const a = keys[i]; const b = keys[i + 1];
    if (timeSec >= a.t && timeSec <= b.t) {
      const f = smooth((timeSec - a.t) / Math.max(0.001, b.t - a.t));
      // shortest-arc yaw interpolation
      let dyaw = normalizeDeg(b.yawDeg - a.yawDeg);
      return {
        ...base,
        x: round2(lerp(a.x, b.x, f)), z: round2(lerp(a.z, b.z, f)),
        y: round2(lerp(a.y, b.y, f)),
        yawDeg: normalizeDeg(a.yawDeg + dyaw * f),
        fovDeg: round2(lerp(a.fovDeg, b.fovDeg, f)),
      };
    }
  }
  return base;
}

/**
 * Sample one previs frame: placements interpolated along walk keyframes
 * (facing follows travel direction while moving), camera interpolated
 * along camera keyframes. Deterministic — same inputs, same frame.
 */
export function samplePrevisFrame(rawTable, plan, timeSec) {
  const t = normalizeBlockingTable(rawTable);
  const time = clamp(num(timeSec, 0), 0, num(plan?.durationSec, 8));
  const walkKeys = Array.isArray(plan?.walkKeyframes) ? plan.walkKeyframes : [];
  const placements = t.placements.filter((p) => p.present).map((p, i) => {
    let { x, z, facingDeg } = p;
    let moving = false;
    for (const w of walkKeys) {
      if (w.characterId !== p.characterId && w.name !== p.name) continue;
      if (time <= w.t0) { x = w.from.x; z = w.from.z; }
      else if (time >= w.t1) { x = w.to.x; z = w.to.z; }
      else {
        const f = smooth((time - w.t0) / (w.t1 - w.t0));
        x = lerp(w.from.x, w.to.x, f);
        z = lerp(w.from.z, w.to.z, f);
        const dx = w.to.x - w.from.x; const dz = w.to.z - w.from.z;
        if (Math.hypot(dx, dz) > 0.05) {
          facingDeg = normalizeDeg(Math.atan2(dx, dz) * 180 / Math.PI);
          moving = true;
        }
      }
    }
    // action pose: interpolate this character's action keyframes
    const poseKeys = (plan.actionKeyframes || []).filter(
      (k) => k.characterId === p.characterId || k.name === p.name);
    let pose = { bob: 0, lean: 0, crouch: 0, armSwing: 0, legSwing: 0, headYaw: 0, gesture: 0 };
    let actionPresetId = '';
    if (poseKeys.length) {
      actionPresetId = poseKeys[0].presetId || '';
      if (time <= poseKeys[0].t) pose = { ...poseKeys[0].pose };
      else if (time >= poseKeys[poseKeys.length - 1].t) pose = { ...poseKeys[poseKeys.length - 1].pose };
      else {
        for (let j = 0; j < poseKeys.length - 1; j += 1) {
          const a = poseKeys[j]; const b = poseKeys[j + 1];
          if (time >= a.t && time <= b.t) {
            const f = smooth((time - a.t) / Math.max(0.001, b.t - a.t));
            for (const key of Object.keys(pose)) pose[key] = round2(lerp(a.pose[key] || 0, b.pose[key] || 0, f));
            actionPresetId = b.presetId || a.presetId || '';
            break;
          }
        }
      }
    }
    // gait: phase locked to travelled distance along walk keyframes
    let travelledM = 0;
    for (const w of walkKeys) {
      if (w.characterId !== p.characterId && w.name !== p.name) continue;
      const total = Math.hypot(w.to.x - w.from.x, w.to.z - w.from.z);
      if (time >= w.t1) travelledM += total;
      else if (time > w.t0) travelledM += total * smooth((time - w.t0) / (w.t1 - w.t0));
    }
    return {
      characterId: p.characterId, name: p.name, index: i,
      x: round2(x), z: round2(z), facingDeg: normalizeDeg(facingDeg),
      posture: p.posture || 'stand', task: p.task, moving,
      pose, actionPresetId,
      gaitPhase: gaitPhaseAt(travelledM, STRIDE_M),
      travelledM: round2(travelledM),
      color: previsColor(i),
    };
  });
  return { t: round2(time), camera: sampleCamera(t, plan, time), placements };
}

/**
 * Composition compile: project every present person into the camera frame.
 * fovDeg is the horizontal FOV (same convention as the top-down camera
 * wedge); vertical FOV derives from aspect.
 * Screen coordinates are percentages (x right+, y down+ from top).
 */
export function compileComposition(rawTable, opts = {}) {
  const t = normalizeBlockingTable(rawTable);
  const dims = resolvePrevisDimensions(opts.aspectRatio, opts, { defaultLongEdge: PREVIS_DEFAULT_FRAMING_LONG_EDGE });
  if (!dims.ok) {
    const err = new Error(dims.message);
    err.code = dims.code;
    throw err;
  }
  const { aspectW, aspectH, ratio: aspect, aspectRatio } = dims;
  const cam = opts.camera ? { ...t.camera, ...opts.camera } : t.camera;
  const hFovRad = (cam.fovDeg * Math.PI) / 180;
  const vFovRad = 2 * Math.atan(Math.tan(hFovRad / 2) / aspect);
  // Camera pitch aims at subject centroid height (1.0m) so the framing
  // centres people instead of leaving the top half empty.
  const presentDepths = t.placements.filter((p) => p.present)
    .map((p) => projectToCamera(cam, p).depth).filter((d) => d > 0.3);
  const avgDepth = presentDepths.length
    ? presentDepths.reduce((a, b) => a + b, 0) / presentDepths.length : 5;
  const pitchRad = Math.atan2(cam.y - 1.0, Math.max(avgDepth, 0.5));
  const subjects = t.placements.filter((p) => p.present).map((p, i) => {
    const { u, depth } = projectToCamera(cam, p);
    const heightM = POSTURE_HEIGHT_M[p.posture] || 1.7;
    const inFront = depth > 0.3;
    const xPercent = inFront ? round2(50 + (Math.atan2(u, depth) / (hFovRad / 2)) * 50) : null;
    // vertical: angle to head / feet relative to camera height, level camera
    const headAngle = Math.atan2(heightM - cam.y, Math.max(depth, 0.01)) + pitchRad;
    const feetAngle = Math.atan2(0 - cam.y, Math.max(depth, 0.01)) + pitchRad;
    const headY = inFront ? round2(50 - (headAngle / (vFovRad / 2)) * 50) : null;
    const feetY = inFront ? round2(50 - (feetAngle / (vFovRad / 2)) * 50) : null;
    const inFrame = inFront && xPercent >= -5 && xPercent <= 105 && feetY > 0 && headY < 100;
    return {
      characterId: p.characterId, name: p.name, index: i,
      color: previsColor(i),
      posture: p.posture || 'stand', task: p.task,
      x: p.x, z: p.z, depthM: depth, uM: u,
      xPercent, headYPercent: headY, feetYPercent: feetY,
      centerYPercent: inFront ? round2((headY + feetY) / 2) : null,
      heightPercent: inFront ? round2(feetY - headY) : null,
      inFrame,
    };
  });
  return {
    segmentId: t.segmentId, sceneId: t.sceneId,
    camera: { x: cam.x, z: cam.z, y: cam.y, yawDeg: cam.yawDeg, fovDeg: cam.fovDeg },
    aspect: `${aspectW}:${aspectH}`,
    aspectRatio,
    aspectW,
    aspectH,
    pitchDeg: round2(pitchRad * 180 / Math.PI),
    subjects,
  };
}

/**
 * Composition declaration text. opts.framingSlot (default 1) is where the
 * framing shot sits in referenceOrder; opts.characterSlots maps
 * name/characterId -> referenceOrder slot of that character reference.
 */
export function compileCompositionDeclaration(rawTable, opts = {}) {
  const comp = opts.composition || compileComposition(rawTable, opts);
  const slot = Number(opts.framingSlot) || 1;
  const charSlots = opts.characterSlots && typeof opts.characterSlots === 'object' ? opts.characterSlots : {};
  const lines = [
    '【取景构图·首帧基准】',
    `以[图${slot}]取景截图为构图基准，保持机位、取景、人物位置大小与遮挡关系；截图中彩色人偶只锁站位构图，人偶本身不入画，逐人替换为真人：`,
  ];
  for (const s of comp.subjects) {
    const refSlot = charSlots[s.name] || charSlots[s.characterId];
    const refText = refSlot ? `采用[图${refSlot}]的外貌服装` : '采用其角色参考图的外貌服装';
    const posText = s.inFrame
      ? `画面横向${s.xPercent}%、纵向中心${s.centerYPercent}%、身高占画面${s.heightPercent}%`
      : '在本机位画外（不入画，勿凭空添加）';
    lines.push(`${s.color.name}人偶=${s.name || s.characterId}：${posText}，${POSTURE_LABEL[s.posture] || '站立'}${s.task ? `，${s.task}` : ''}，${refText}。`);
  }
  return lines.join('\n');
}

/** Camera-view framing image as SVG (supports 9:16/16:9/1:1/3:4/4:3, default 9:16). */
export function buildFramingSvg(rawTable, opts = {}) {
  const t = normalizeBlockingTable(rawTable);
  const dims = resolvePrevisDimensions(opts.aspectRatio, opts, { defaultLongEdge: PREVIS_DEFAULT_FRAMING_LONG_EDGE });
  if (!dims.ok) {
    const err = new Error(dims.message);
    err.code = dims.code;
    throw err;
  }
  const W = dims.width;
  const H = dims.height;
  const aspect = W / H;
  const comp = compileComposition(t, {
    ...opts,
    aspectRatio: dims.aspectRatio,
    width: W,
    height: H,
  });
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const hFovRad = (comp.camera.fovDeg * Math.PI) / 180;
  const vFovRad = 2 * Math.atan(Math.tan(hFovRad / 2) / aspect);
  const pitchRad = ((comp.pitchDeg || 0) * Math.PI) / 180;
  const horizonY = round2(H * (0.5 - pitchRad / vFovRad));
  const horizonPct = round2(clamp((horizonY / H) * 100, 5, 95));
  const horizonPctNext = round2(Math.min(100, horizonPct + 0.1));
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" data-aspect-ratio="${esc(dims.aspectRatio)}">`,
    `<defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">`
      + `<stop offset="0" stop-color="#232b36"/><stop offset="${horizonPct}%" stop-color="#39434f"/>`
      + `<stop offset="${horizonPctNext}%" stop-color="#2a2f36"/><stop offset="1" stop-color="#171b20"/></linearGradient></defs>`,
    `<rect width="${W}" height="${H}" fill="url(#bg)"/>`,
    `<line x1="0" y1="${horizonY}" x2="${W}" y2="${horizonY}" stroke="#5b6a7a" stroke-width="2"/>`,
  ];
  // floor perspective guides
  for (const fx of [0.08, 0.3, 0.5, 0.7, 0.92]) {
    parts.push(`<line x1="${round2(W * (0.5 + (fx - 0.5) * 0.24))}" y1="${horizonY}" x2="${round2(W * fx)}" y2="${H}" stroke="#333c46" stroke-width="2"/>`);
  }
  // anchors projected as labelled blocks (behind people: draw first)
  const cam = comp.camera;
  const projectPct = (x, z, heightM) => {
    const { u, depth } = projectToCamera(cam, { x, z });
    if (depth <= 0.3) return null;
    return {
      xPct: 50 + (Math.atan2(u, depth) / (hFovRad / 2)) * 50,
      headPct: 50 - ((Math.atan2(heightM - cam.y, depth) + pitchRad) / (vFovRad / 2)) * 50,
      feetPct: 50 - ((Math.atan2(0 - cam.y, depth) + pitchRad) / (vFovRad / 2)) * 50,
      depth,
    };
  };
  for (const a of t.coordinateSystem.anchors) {
    const pr = projectPct(a.x, a.z, 0.9);
    if (!pr || pr.xPct < -10 || pr.xPct > 110) continue;
    const bw = clamp((1.1 / pr.depth) * W * 0.32, 26, W * 0.5);
    const bx = (pr.xPct / 100) * W - bw / 2;
    const by = (pr.headPct / 100) * H;
    const bh = Math.max(10, ((pr.feetPct - pr.headPct) / 100) * H);
    parts.push(`<rect x="${round2(bx)}" y="${round2(by)}" width="${round2(bw)}" height="${round2(bh)}" rx="6" fill="#2a3440" stroke="#7d8ea3" stroke-width="2"/>`);
    parts.push(`<text x="${round2(bx + bw / 2)}" y="${round2(by + bh / 2 + 6)}" fill="#c9d6e3" font-size="22" text-anchor="middle" font-family="sans-serif">${esc(a.name)}</text>`);
  }
  // people far -> near so nearer occludes
  const ordered = [...comp.subjects].filter((s) => s.inFrame).sort((a, b) => b.depthM - a.depthM);
  for (const s of ordered) {
    const cx = (s.xPercent / 100) * W;
    const headY = (s.headYPercent / 100) * H;
    const feetY = (s.feetYPercent / 100) * H;
    const bodyH = Math.max(24, feetY - headY);
    const headR = clamp(bodyH * 0.11, 8, 90);
    const bodyW = clamp(bodyH * 0.27, 16, W * 0.6);
    parts.push(`<ellipse cx="${round2(cx)}" cy="${round2(feetY)}" rx="${round2(bodyW * 0.62)}" ry="${round2(bodyH * 0.035 + 4)}" fill="rgba(0,0,0,0.4)"/>`);
    parts.push(`<rect x="${round2(cx - bodyW / 2)}" y="${round2(headY + headR * 1.7)}" width="${round2(bodyW)}" height="${round2(Math.max(12, feetY - headY - headR * 1.7))}" rx="${round2(bodyW * 0.32)}" fill="${s.color.hex}"/>`);
    parts.push(`<circle cx="${round2(cx)}" cy="${round2(headY + headR)}" r="${round2(headR)}" fill="${s.color.hex}" stroke="#101418" stroke-width="3"/>`);
    parts.push(`<text x="${round2(cx)}" y="${round2(headY - 12)}" fill="#ffffff" font-size="26" font-weight="bold" text-anchor="middle" font-family="sans-serif">${esc(s.name || s.characterId)}</text>`);
    parts.push(`<text x="${round2(cx)}" y="${round2(feetY + 30)}" fill="${s.color.hex}" font-size="20" text-anchor="middle" font-family="sans-serif">${esc(s.color.name)}人偶</text>`);
  }
  parts.push(`<text x="20" y="40" fill="#e8eef4" font-size="24" font-family="sans-serif">取景截图 ${esc(t.segmentId || '')} ${esc(t.sceneId || '')}（机位视角·构图基准）</text>`);
  parts.push(`<text x="20" y="${H - 24}" fill="#93a5b8" font-size="20" font-family="sans-serif">彩色人偶只锁站位构图，不入画</text>`);
  parts.push('</svg>');
  return parts.join('\n');
}

export function framingReference(rawTable, opts = {}) {
  const t = normalizeBlockingTable(rawTable);
  const dims = resolvePrevisDimensions(opts.aspectRatio, opts, { defaultLongEdge: PREVIS_DEFAULT_FRAMING_LONG_EDGE });
  if (!dims.ok) {
    const err = new Error(dims.message);
    err.code = dims.code;
    throw err;
  }
  const mergedOpts = { ...opts, aspectRatio: dims.aspectRatio, width: dims.width, height: dims.height };
  const svg = buildFramingSvg(t, mergedOpts);
  const composition = compileComposition(t, mergedOpts);
  return {
    type: 'framing_shot',
    role: 'composition_reference',
    id: `framing_${t.segmentId || t.sceneId || 'segment'}`,
    name: `取景截图 ${t.segmentId || ''}`.trim(),
    mimeType: 'image/svg+xml',
    aspectRatio: dims.aspectRatio,
    width: dims.width,
    height: dims.height,
    svg,
    dataUri: `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`,
    composition,
    declaration: compileCompositionDeclaration(t, { ...mergedOpts, composition }),
  };
}

/** Previs declaration text for video dispatch. */
export function compilePrevisDeclaration(rawTable, plan, opts = {}) {
  const t = normalizeBlockingTable(rawTable);
  const attachText = opts.attachmentIndex
    ? `预演视频为参考附件第${opts.attachmentIndex}个（@视频1）`
    : '预演视频见参考附件（@视频1）';
  const walkText = plan.walkKeyframes.length
    ? plan.walkKeyframes.map((w) => `${w.name || w.characterId}走位(${w.from.x},${w.from.z})→(${w.to.x},${w.to.z})`).join('；')
    : '人物站位固定，只随机位运动';
  const camText = plan.cameraKeyframes.length
    ? `机位关键帧${plan.cameraKeyframes.length}个`
    : '机位固定';
  return [
    '【预演视频·走位运镜基准】',
    `${attachText}，时长${plan.durationSec}秒。走位、站位左右与运镜时序以预演为准：${walkText}；${camText}。预演中彩色人偶与场景色块只锁走位运镜，本身不入画，逐人替换为真人、场景替换为真实场景。`,
  ].join('\n');
}

export function previsVideoReference(rawTable, plan, opts = {}) {
  const t = normalizeBlockingTable(rawTable);
  let safePath = '';
  if (opts.path !== undefined && opts.path !== null && String(opts.path).trim() !== '') {
    const pathCheck = validatePrevisVideoPath(String(opts.path), { expectedExt: '.mp4' });
    if (!pathCheck.ok) {
      const err = new Error(pathCheck.error);
      err.code = pathCheck.code;
      throw err;
    }
    safePath = pathCheck.value;
  }
  const aspectRatio = cleanStr(plan?.aspectRatio || opts.aspectRatio) || PREVIS_DEFAULT_ASPECT_RATIO;
  const url = opts.url ? cleanStr(opts.url) : '';
  const bound = Boolean(safePath || url);
  const nodeBinding = buildPrevisNodeBinding(t, { ...plan, aspectRatio }, {
    targetNodeId: opts.targetNodeId || opts.nodeId || rawTable?.targetNodeId,
    autoBind: opts.autoBind,
    field: opts.field || 'previsVideo',
    referenceType: 'previs_video',
    attachmentIndex: opts.attachmentIndex,
    path: safePath || undefined,
    url: url || undefined,
  });
  return {
    type: 'previs_video',
    role: 'previs_reference',
    id: `previs_${t.segmentId || t.sceneId || 'segment'}`,
    name: `预演视频 ${t.segmentId || ''}`.trim(),
    mimeType: 'video/mp4',
    ...(safePath ? { path: safePath } : {}),
    ...(url ? { url } : {}),
    aspectRatio,
    width: num(plan?.width, null),
    height: num(plan?.height, null),
    durationSec: plan.durationSec,
    fps: plan.fps,
    frameCount: plan.frameCount,
    bound,
    targetNodeId: nodeBinding.targetNodeId,
    nodeBinding,
    declaration: compilePrevisDeclaration(t, plan, opts),
  };
}
