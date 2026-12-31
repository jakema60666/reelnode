/**
 * Server 3D stage renderer: perspective-projected shaded mannequins,
 * anchor boxes, ground grid and entrances from the same stage3d scene
 * spec the canvas Three.js stage consumes. Replaces the flat 2D capsule
 * rasterizer for framing PNG + previs MP4 (no WebGL on the server, so
 * this is a deterministic software 3D projection with painter depth sort).
 *
 * Approximations:
 * - Out-of-focus actors/props (when camera.dof.enabled) use depth-based
 *   desaturation plus a local separable box blur on the actor bounding box.
 * - Equirectangular scene.panoramaUrl cannot be decoded in pure-JS without
 *   WebGL/external decoders; renders a yaw-shifted gradient sky + horizon
 *   glow approximation instead.
 */
import { normalizeDof, sampleStage3dAt } from '../src/core/stage3dScene.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function hexRgb(hex) {
  const n = parseInt(String(hex).replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const shade = ([r, g, b], f) => [
  Math.min(255, Math.round(r * f)), Math.min(255, Math.round(g * f)), Math.min(255, Math.round(b * f)),
];

function desaturate([r, g, b], amount) {
  const t = clamp(amount, 0, 1);
  if (t <= 0) return [r, g, b];
  const luma = 0.299 * r + 0.587 * g + 0.114 * b;
  const satMix = t * 0.75;
  const hazeMix = t * 0.22;
  const sr = r + (luma - r) * satMix;
  const sg = g + (luma - g) * satMix;
  const sb = b + (luma - b) * satMix;
  return [
    Math.round(clamp(sr + (62 - sr) * hazeMix, 0, 255)),
    Math.round(clamp(sg + (70 - sg) * hazeMix, 0, 255)),
    Math.round(clamp(sb + (82 - sb) * hazeMix, 0, 255)),
  ];
}

/** Compute normalized DOF defocus factor [0..1] from camera depth. */
export function computeDofBlur(depth, rawDof) {
  const dof = normalizeDof(rawDof);
  if (!dof.enabled) return 0;
  const delta = Math.abs(Number(depth) - dof.focusDistanceM);
  const raw = (delta / Math.max(dof.focusDistanceM, 0.5)) * (4.0 / Math.max(dof.aperture, 0.7));
  return clamp(raw - 0.08, 0, 1);
}

/** Human-readable server renderer notes for panorama / DOF approximations. */
export function stage3dRenderNotes(spec) {
  const notes = [];
  if (spec?.scene?.panoramaUrl) {
    notes.push('全景背景（等距柱状图）：服务端以渐变天空与地平线近似渲染，不直接采样全景图像像素。');
  }
  if (spec?.camera?.dof?.enabled) {
    notes.push(`景深近似：对焦 ${spec.camera.dof.focusDistanceM}m / f${spec.camera.dof.aperture}，离焦物体按深度降饱和并对人偶区域做盒式模糊。`);
  }
  return notes;
}

/** Separable box blur applied in-place to a rectangular region of cv.buf. */
function blurRegion(cv, x0, y0, x1, y1, radius) {
  const r = Math.max(1, Math.min(8, Math.round(radius)));
  const xa = Math.max(0, Math.floor(x0));
  const xb = Math.min(cv.width - 1, Math.ceil(x1));
  const ya = Math.max(0, Math.floor(y0));
  const yb = Math.min(cv.height - 1, Math.ceil(y1));
  const rw = xb - xa + 1;
  const rh = yb - ya + 1;
  if (rw <= 1 || rh <= 1) return;
  const tmp = new Uint8Array(rw * rh * 3);
  // horizontal pass
  for (let y = 0; y < rh; y += 1) {
    const sy = ya + y;
    for (let x = 0; x < rw; x += 1) {
      let sr = 0; let sg = 0; let sb = 0; let count = 0;
      const lx = Math.max(0, x - r);
      const rx = Math.min(rw - 1, x + r);
      for (let kx = lx; kx <= rx; kx += 1) {
        const i = (sy * cv.width + (xa + kx)) * 3;
        sr += cv.buf[i]; sg += cv.buf[i + 1]; sb += cv.buf[i + 2];
        count += 1;
      }
      const ti = (y * rw + x) * 3;
      tmp[ti] = Math.round(sr / count);
      tmp[ti + 1] = Math.round(sg / count);
      tmp[ti + 2] = Math.round(sb / count);
    }
  }
  // vertical pass
  for (let y = 0; y < rh; y += 1) {
    const sy = ya + y;
    const ty0 = Math.max(0, y - r);
    const ty1 = Math.min(rh - 1, y + r);
    for (let x = 0; x < rw; x += 1) {
      let sr = 0; let sg = 0; let sb = 0; let count = 0;
      for (let ky = ty0; ky <= ty1; ky += 1) {
        const ti = (ky * rw + x) * 3;
        sr += tmp[ti]; sg += tmp[ti + 1]; sb += tmp[ti + 2];
        count += 1;
      }
      const i = (sy * cv.width + (xa + x)) * 3;
      cv.buf[i] = Math.round(sr / count);
      cv.buf[i + 1] = Math.round(sg / count);
      cv.buf[i + 2] = Math.round(sb / count);
    }
  }
}

function makeCanvas(width, height) {
  const buf = Buffer.alloc(width * height * 3);
  const set = (x, y, [r, g, b]) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = (y * width + x) * 3;
    buf[i] = r; buf[i + 1] = g; buf[i + 2] = b;
  };
  const rect = (x0, y0, x1, y1, color) => {
    const xa = Math.max(0, Math.floor(Math.min(x0, x1)));
    const xb = Math.min(width - 1, Math.ceil(Math.max(x0, x1)));
    const ya = Math.max(0, Math.floor(Math.min(y0, y1)));
    const yb = Math.min(height - 1, Math.ceil(Math.max(y0, y1)));
    for (let y = ya; y <= yb; y += 1) for (let x = xa; x <= xb; x += 1) set(x, y, color);
  };
  const circle = (cx, cy, r, color) => {
    for (let y = Math.floor(cy - r); y <= cy + r; y += 1) {
      for (let x = Math.floor(cx - r); x <= cx + r; x += 1) {
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) set(x, y, color);
      }
    }
  };
  const ellipse = (cx, cy, rx, ry, color) => {
    for (let y = Math.floor(cy - ry); y <= cy + ry; y += 1) {
      for (let x = Math.floor(cx - rx); x <= cx + rx; x += 1) {
        if (((x - cx) / Math.max(rx, 1)) ** 2 + ((y - cy) / Math.max(ry, 1)) ** 2 <= 1) set(x, y, color);
      }
    }
  };
  const line = (x0, y0, x1, y1, color, thick = 2) => {
    const steps = Math.max(2, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
    for (let i = 0; i <= steps; i += 1) {
      circle(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps, thick / 2, color);
    }
  };
  const poly = (pts, color) => {
    const ys = pts.map((p) => p[1]);
    const y0 = Math.max(0, Math.floor(Math.min(...ys)));
    const y1 = Math.min(height - 1, Math.ceil(Math.max(...ys)));
    for (let y = y0; y <= y1; y += 1) {
      const xs = [];
      for (let i = 0; i < pts.length; i += 1) {
        const [ax, ay] = pts[i]; const [bx, by] = pts[(i + 1) % pts.length];
        if ((ay <= y && by > y) || (by <= y && ay > y)) {
          xs.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
        }
      }
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) rect(xs[i], y, xs[i + 1], y, color);
    }
  };
  return { buf, width, height, set, rect, circle, ellipse, line, poly };
}

/** Build a perspective projector for the stage camera (9:16 default). */
export function makeProjector(spec, width, height) {
  const cam = spec.camera;
  const aspect = width / height;
  const hFov = (cam.fovDeg * Math.PI) / 180;
  const vFov = 2 * Math.atan(Math.tan(hFov / 2) / aspect);
  const yaw = (cam.yawDeg * Math.PI) / 180;
  // forward: yaw 180 = looking -z; facing convention 0=+z, 90=+x
  const fwd = { x: Math.sin(yaw), z: Math.cos(yaw) };
  const right = { x: -fwd.z, z: fwd.x }; // screen right (matches blockingStage.cameraBasis)
  const depths = spec.actors.map((a) => {
    const dx = a.position.x - cam.position.x; const dz = a.position.z - cam.position.z;
    return dx * fwd.x + dz * fwd.z;
  }).filter((d) => d > 0.3);
  const avgDepth = depths.length ? depths.reduce((a, b) => a + b, 0) / depths.length : 5;
  const pitch = Math.atan2(cam.position.y - 1.0, Math.max(avgDepth, 0.5));
  const project = (x, y, z) => {
    const dx = x - cam.position.x; const dz = z - cam.position.z;
    const depth = dx * fwd.x + dz * fwd.z;
    const u = dx * right.x + dz * right.z;
    if (depth <= 0.25) return null;
    return {
      cx: (0.5 + Math.atan2(u, depth) / hFov) * width,
      cy: (0.5 - (Math.atan2(y - cam.position.y, depth) + pitch) / vFov) * height,
      depth,
      scale: height / (2 * depth * Math.tan(vFov / 2)), // px per metre at depth
    };
  };
  return { project, pitch, vFov, horizonY: height * (0.5 - pitch / vFov) };
}

function drawBackground(cv, spec, horizonY) {
  const W = cv.width;
  const H = cv.height;
  const hasPanorama = Boolean(spec?.scene?.panoramaUrl);
  if (!hasPanorama) {
    for (let y = 0; y < H; y += 1) {
      const f = y / H;
      const color = y < horizonY
        ? [Math.round(32 + 20 * f), Math.round(40 + 22 * f), Math.round(52 + 24 * f)]
        : [Math.round(40 - 18 * f), Math.round(45 - 19 * f), Math.round(52 - 20 * f)];
      cv.rect(0, y, W - 1, y, color);
    }
    return;
  }
  // Panorama approximation: atmospheric sky/ground gradient + horizon glow shifted subtly by camera yaw.
  const yawRad = ((spec.camera?.yawDeg || 0) * Math.PI) / 180;
  const azShift = Math.sin(yawRad);
  const horizonClamp = clamp(horizonY, 1, H - 1);
  const glowBand = Math.max(12, H * 0.09);
  for (let y = 0; y < H; y += 1) {
    let color;
    if (y < horizonClamp) {
      const t = clamp(1 - y / horizonClamp, 0, 1); // 0 at horizon, 1 at top
      const glow = Math.exp(-Math.pow((horizonClamp - y) / glowBand, 2));
      color = [
        Math.round(clamp(30 + (1 - t) * 58 + glow * 46 + azShift * 14, 0, 255)),
        Math.round(clamp(46 + (1 - t) * 62 + glow * 34 + azShift * 6, 0, 255)),
        Math.round(clamp(78 + (1 - t) * 44 + glow * 16 - azShift * 10, 0, 255)),
      ];
    } else {
      const g = clamp((y - horizonClamp) / Math.max(1, H - horizonClamp), 0, 1); // 0 at horizon, 1 at bottom
      color = [
        Math.round(clamp(56 - 30 * g + azShift * 6, 0, 255)),
        Math.round(clamp(54 - 28 * g, 0, 255)),
        Math.round(clamp(58 - 26 * g - azShift * 4, 0, 255)),
      ];
    }
    cv.rect(0, y, W - 1, y, color);
  }
}

function drawBox(cv, project, center, size, baseColor, blur = 0) {
  const { w, h, d } = size;
  const corners = [];
  for (const [sx, sy, sz] of [[-1, 0, -1], [1, 0, -1], [1, 0, 1], [-1, 0, 1], [-1, 1, -1], [1, 1, -1], [1, 1, 1], [-1, 1, 1]]) {
    corners.push(project(center.x + (sx * w) / 2, sy * h, center.z + (sz * d) / 2));
  }
  if (corners.some((c) => !c)) return;
  const effectiveColor = blur > 0 ? desaturate(baseColor, blur * 0.7) : baseColor;
  const faces = [
    { idx: [4, 5, 6, 7], f: 1.15 }, // top
    { idx: [0, 1, 5, 4], f: 0.72 },
    { idx: [1, 2, 6, 5], f: 0.88 },
    { idx: [2, 3, 7, 6], f: 1.0 },
    { idx: [3, 0, 4, 7], f: 0.8 },
  ].map((face) => ({
    ...face,
    depth: face.idx.reduce((s, i) => s + corners[i].depth, 0) / 4,
  })).sort((a, b) => b.depth - a.depth);
  for (const face of faces) {
    cv.poly(face.idx.map((i) => [corners[i].cx, corners[i].cy]), shade(effectiveColor, face.f));
  }
}

function drawActor(cv, project, actor, blur = 0) {
  const rawColor = hexRgb(actor.color);
  const color = blur > 0 ? desaturate(rawColor, blur) : rawColor;
  const pose = actor.pose || {};
  const baseY = actor.position.y || 0;
  const heightM = Math.max(0.35, actor.heightM - (pose.crouch || 0) * 0.55);
  const feet = project(actor.position.x, Math.max(0, baseY), actor.position.z);
  const head = project(actor.position.x, baseY + heightM, actor.position.z);
  if (!feet || !head) return;
  const bodyH = Math.max(14, feet.cy - head.cy);
  const headR = Math.min(Math.max(bodyH * 0.105, 4), 52);
  const shoulderW = Math.min(Math.max(bodyH * 0.30, 9), cv.width * 0.62);
  const hipW = shoulderW * 0.72;
  const leanPx = ((pose.lean || 0) / 45) * bodyH * 0.22;
  const shoulderY = head.cy + headR * 2.1;
  const hipY = feet.cy - bodyH * 0.46;
  const cx = feet.cx; const headCx = head.cx + leanPx;
  const shadowColor = blur > 0 ? desaturate([8, 10, 12], blur * 0.6) : [8, 10, 12];
  const rimColor = blur > 0 ? desaturate([14, 18, 22], blur * 0.8) : [14, 18, 22];
  // shadow
  cv.ellipse(cx, feet.cy, shoulderW * 0.66, bodyH * 0.035 + 2, shadowColor);
  // legs with gait swing (phase locked to travelled distance)
  const gait = actor.moving ? Math.sin((actor.gaitPhase || 0) * Math.PI * 2) : 0;
  const legSwingPx = gait * shoulderW * 0.34 * (0.4 + (pose.legSwing || 0.6));
  const legThick = Math.max(3, shoulderW * 0.17);
  cv.line(cx - hipW * 0.28, hipY, cx - shoulderW * 0.24 + legSwingPx, feet.cy, shade(color, 0.78), legThick);
  cv.line(cx + hipW * 0.28, hipY, cx + shoulderW * 0.24 - legSwingPx, feet.cy, shade(color, 0.92), legThick);
  // torso trapezoid with side shading
  cv.poly([
    [headCx - shoulderW / 2, shoulderY], [headCx + shoulderW / 2, shoulderY],
    [cx + hipW / 2, hipY], [cx - hipW / 2, hipY],
  ], color);
  cv.poly([
    [headCx, shoulderY], [headCx + shoulderW / 2, shoulderY],
    [cx + hipW / 2, hipY], [cx, hipY],
  ], shade(color, 0.82));
  // arms: gesture raises, armSwing swings opposite legs
  const armSwingPx = -gait * shoulderW * 0.26 * (pose.armSwing ?? 0.4);
  const gestureLift = (pose.gesture || 0) * bodyH * 0.30;
  const armThick = Math.max(3, shoulderW * 0.14);
  cv.line(headCx - shoulderW / 2, shoulderY + 2, cx - shoulderW * 0.58 + armSwingPx, hipY - gestureLift * 0.4, shade(color, 0.86), armThick);
  cv.line(headCx + shoulderW / 2, shoulderY + 2, cx + shoulderW * 0.58 - armSwingPx, hipY - gestureLift, shade(color, 1.02), armThick);
  // head with rim + facing tick
  cv.circle(headCx, head.cy + headR, headR + 2, rimColor);
  cv.circle(headCx, head.cy + headR, headR, shade(color, 1.08));
  const facingRad = (actor.facingDeg * Math.PI) / 180;
  cv.line(headCx, head.cy + headR,
    headCx + Math.sin(facingRad) * headR * 0.9,
    head.cy + headR + Math.cos(facingRad) * headR * 0.35,
    [16, 20, 24], Math.max(2, headR * 0.16));
  if (blur > 0.06) {
    const pad = Math.max(4, Math.ceil(blur * 8));
    const x0 = Math.min(cx, headCx) - shoulderW * 0.72 - armThick - Math.abs(armSwingPx) - pad;
    const x1 = Math.max(cx, headCx) + shoulderW * 0.72 + armThick + Math.abs(armSwingPx) + pad;
    const y0 = head.cy - 4 - pad;
    const y1 = feet.cy + bodyH * 0.05 + 4 + pad;
    const radius = Math.max(1, Math.round(blur * 6));
    blurRegion(cv, x0, y0, x1, y1, radius);
    if (blur > 0.55) blurRegion(cv, x0, y0, x1, y1, Math.max(1, Math.round(radius * 0.7)));
  }
}

/** Rasterize one 3D stage frame to an RGB buffer. */
export function rasterizeStage3dFrame(rawTable, plan, timeSec) {
  const spec = sampleStage3dAt(rawTable, plan, timeSec);
  const dof = normalizeDof(spec.camera?.dof);
  const { width: W, height: H } = plan;
  const cv = makeCanvas(W, H);
  const { project, horizonY } = makeProjector(spec, W, H);
  drawBackground(cv, spec, horizonY);
  // ground grid (1m) in perspective
  const extent = spec.ground.extentM;
  for (let g = -extent; g <= extent; g += spec.ground.gridStepM) {
    const a = project(g, 0, -extent); const b = project(g, 0, extent);
    if (a && b) cv.line(a.cx, a.cy, b.cx, b.cy, [52, 62, 74], 1);
    const c = project(-extent, 0, g); const d = project(extent, 0, g);
    if (c && d) cv.line(c.cx, c.cy, d.cx, d.cy, [52, 62, 74], 1);
  }
  const horizonColor = spec.scene?.panoramaUrl ? [168, 178, 192] : [96, 110, 128];
  cv.rect(0, horizonY, W - 1, horizonY + 1, horizonColor);
  // depth-sorted scene: entrances, props, actors far -> near
  const items = [
    ...spec.entrances.map((e) => ({ kind: 'entrance', e })),
    ...spec.props.map((e) => ({ kind: 'prop', e })),
    ...spec.actors.map((e) => ({ kind: 'actor', e })),
  ].map((item) => {
    const pr = project(item.e.position.x, 0, item.e.position.z);
    return { ...item, depth: pr ? pr.depth : -1 };
  }).filter((item) => item.depth > 0.25).sort((a, b) => b.depth - a.depth);
  for (const item of items) {
    const blur = dof.enabled ? computeDofBlur(item.depth, dof) : 0;
    if (item.kind === 'actor') drawActor(cv, project, item.e, blur);
    else if (item.kind === 'entrance') drawBox(cv, project, item.e.position, item.e.sizeM, [74, 62, 48], blur);
    else drawBox(cv, project, item.e.position, item.e.sizeM, hexRgb(item.e.color), blur);
  }
  const prog = plan.durationSec > 0 ? Math.min(1, timeSec / plan.durationSec) : 0;
  cv.rect(0, H - 5, W - 1, H - 1, [30, 36, 44]);
  cv.rect(0, H - 5, Math.round(W * prog), H - 1, [245, 197, 66]);
  return cv.buf;
}
