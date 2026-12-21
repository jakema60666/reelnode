/**
 * 零依赖轻量 3D 导演台 / 机位调度引擎 (Director's Stage 3D)
 * 纯数学透视投影 + 画家算法深度排序，100% 离线可用，供 Canvas 原型与 Electron React 共享。
 */

export const CAMERA_PRESETS = {
  wide: { id: 'wide', label: '远景 Wide', azimuth: 25, pitch: 18, distance: 12, fovDeg: 52, target: [0, 1.0, 0] },
  ots: { id: 'ots', label: '过肩 OTS', azimuth: -32, pitch: 10, distance: 5.5, fovDeg: 40, target: [0.4, 1.35, -0.5] },
  closeup: { id: 'closeup', label: '特写 CU', azimuth: 12, pitch: 6, distance: 3.4, fovDeg: 32, target: [0, 1.45, 0] },
  lowangle: { id: 'lowangle', label: '低机位 Low', azimuth: 38, pitch: -14, distance: 6.2, fovDeg: 58, target: [0, 1.1, 0] },
};

export function createDefaultStageObjects() {
  return [
    { id: 'actor_1', type: 'mannequin', label: '主角 A', x: -0.6, y: 0, z: 0.2, h: 1.75, r: 0.28, color: '#38bdf8' },
    { id: 'actor_2', type: 'mannequin', label: '对手 B', x: 0.9, y: 0, z: -0.9, h: 1.72, r: 0.28, color: '#f472b6' },
    { id: 'prop_1', type: 'box', label: '道具箱', x: 0.1, y: 0, z: 1.2, w: 0.7, h: 0.6, d: 0.7, color: '#f59e0b' },
  ];
}

export function fovToFocalLengthMm(fovDeg, sensorWidthMm = 36) {
  const clamped = Math.max(15, Math.min(110, Number(fovDeg) || 45));
  const rad = (clamped * Math.PI) / 180;
  return Math.round((sensorWidthMm / 2) / Math.tan(rad / 2));
}

export function computeCameraBasis(camera = CAMERA_PRESETS.wide) {
  const az = ((Number(camera.azimuth) || 0) * Math.PI) / 180;
  const el = ((Number(camera.pitch) || 0) * Math.PI) / 180;
  const dist = Math.max(1.5, Math.min(30, Number(camera.distance) || 8));
  const [tx, ty, tz] = Array.isArray(camera.target) ? camera.target : [0, 1, 0];

  const pos = [
    tx + dist * Math.cos(el) * Math.sin(az),
    ty + dist * Math.sin(el),
    tz + dist * Math.cos(el) * Math.cos(az),
  ];

  // Forward vector from camera to target
  const fx = tx - pos[0], fy = ty - pos[1], fz = tz - pos[2];
  const fLen = Math.hypot(fx, fy, fz) || 1;
  const forward = [fx / fLen, fy / fLen, fz / fLen];

  // Right = normalize(cross(forward, worldUp))
  const rx = forward[1] * 0 - forward[2] * 1;
  const ry = forward[2] * 0 - forward[0] * 0;
  const rz = forward[0] * 1 - forward[1] * 0;
  const rLen = Math.hypot(rx, ry, rz) || 1;
  const right = [rx / rLen, ry / rLen, rz / rLen];

  // Up = cross(right, forward)
  const up = [
    right[1] * forward[2] - right[2] * forward[1],
    right[2] * forward[0] - right[0] * forward[2],
    right[0] * forward[1] - right[1] * forward[0],
  ];

  return { pos, target: [tx, ty, tz], forward, right, up, dist };
}

export function projectPoint3D(point, camera, width, height) {
  if (!Array.isArray(point) || point.length < 3) return null;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  if (!Number.isFinite(point[0]) || !Number.isFinite(point[1]) || !Number.isFinite(point[2])) return null;
  const basis = computeCameraBasis(camera);
  const dx = point[0] - basis.pos[0];
  const dy = point[1] - basis.pos[1];
  const dz = point[2] - basis.pos[2];

  const camX = dx * basis.right[0] + dy * basis.right[1] + dz * basis.right[2];
  const camY = dx * basis.up[0] + dy * basis.up[1] + dz * basis.up[2];
  const camZ = dx * basis.forward[0] + dy * basis.forward[1] + dz * basis.forward[2];

  if (camZ <= 0.1) return null;

  const fovRad = (Math.max(15, Math.min(110, Number(camera.fovDeg) || 45)) * Math.PI) / 180;
  const focal = (height / 2) / Math.tan(fovRad / 2);

  return {
    x: width / 2 + (camX / camZ) * focal,
    y: height / 2 - (camY / camZ) * focal,
    z: camZ,
    scale: focal / camZ,
  };
}

export function buildDirectorPromptSuffix(camera = CAMERA_PRESETS.wide, objects = []) {
  const focalMm = fovToFocalLengthMm(camera.fovDeg);
  const pitch = Number(camera.pitch) || 0;
  const angleLabel = pitch <= -10 ? 'low-angle shot' : pitch >= 22 ? 'high-angle shot' : 'eye-level shot';
  const framingLabel = camera.distance <= 4 ? 'close-up' : camera.distance <= 7 ? 'medium shot' : 'wide establishing shot';
  const actors = objects.filter((o) => o.type === 'mannequin').map((o) => o.label);
  const props = objects.filter((o) => o.type === 'box').map((o) => o.label);
  return {
    focalMm,
    angleLabel,
    framingLabel,
    actors,
    props,
    promptSuffix: `${framingLabel}, ${angleLabel}, ${focalMm}mm lens, azimuth ${Math.round(camera.azimuth || 0)}°, pitch ${Math.round(pitch)}°${actors.length ? `, blocking: ${actors.join(' / ')}` : ''}`,
  };
}

export function buildKeyframeMetadata(camera = CAMERA_PRESETS.wide, objects = [], width = 640, height = 360) {
  const suffix = buildDirectorPromptSuffix(camera, objects);
  return {
    kind: 'director_stage_3d',
    width,
    height,
    camera: {
      azimuth: Number(camera.azimuth) || 0,
      pitch: Number(camera.pitch) || 0,
      distance: Number(camera.distance) || 8,
      fovDeg: Number(camera.fovDeg) || 45,
      focalMm: suffix.focalMm,
      target: camera.target || [0, 1, 0],
    },
    objectCount: objects.length,
    promptSuffix: suffix.promptSuffix,
    exportedAt: new Date().toISOString(),
  };
}
