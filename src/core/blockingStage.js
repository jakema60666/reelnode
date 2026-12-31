/**
 * ReelNode — deep blocking / staging system.
 *
 * Combination (deep-referenced, reimplemented):
 *  - manju-laoli: scene coordinate registry (anchors/entrances/fixed props)
 *    -> per-person five-element declaration line (sector · anchor · facing
 *    · posture · task) + axis line + movement line, segment head is the
 *    single source of truth, cross-segment handover cards, machine checks.
 *  - Toonflow TrumanMap: true x/z metre coordinates + facing degrees,
 *    geometric axis-crossing check (camera side of the A-B line, neutral
 *    shot < 0.3m), auto axis-keeping mirror, projection spacing, occlusion.
 *  - shuohao novel-staging: placements anchored to real scene objects
 *    (anchor + side + along 0-1 + sit/stand + 8-way facing), top-down map
 *    and walk sentence derived from the same numbers (never drift apart),
 *    code gates (same-side along separation, cast reconciliation, extras).
 *
 * Coordinate convention: x east(+)/west(-), z south(+ toward camera side)/
 * north(-), metres. facingDeg: 0 = facing +z (toward south/camera side),
 * 90 = facing +x (east), 180 = facing -z, -90 = facing -x. Camera yawDeg
 * uses the same convention for its look direction.
 */

export const BLOCKING_SCHEMA_VERSION = '1.0.0';
export const NEUTRAL_AXIS_DIST_M = 0.3;
export const MIN_ALONG_SEPARATION = 0.12;
export const MIN_CHARACTER_SPACING_M = 0.4;
export const OCCLUSION_RADIUS_M = 0.35;
export const BLOCKING_EXTENT_M = 12;
export const POSTURES = Object.freeze(['stand', 'sit', 'kneel', 'lie', 'crouch']);
export const ANCHOR_SIDES = Object.freeze(['left', 'right', 'front', 'back', 'on', 'beside']);
export const COMPLEXITY_LEVELS = Object.freeze(['S0', 'S1', 'S2', 'S3', 'S4']);

const cleanStr = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());
const num = (v, d = NaN) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
export const round2 = (v) => Math.round(Number(v || 0) * 100) / 100;
export function normalizeDeg(deg) {
  let a = Number(deg) || 0;
  a = ((a + 180) % 360 + 360) % 360 - 180;
  return round2(a);
}
const rad = (deg) => (deg * Math.PI) / 180;

/** 8-way facing label from degrees (shuohao facing). */
export function facingLabel(deg) {
  const dirs = ['朝南', '朝东南', '朝东', '朝东北', '朝北', '朝西北', '朝西', '朝西南'];
  // deg 0=+z south, 90=+x east; walk clockwise seen from above (south->west is +? )
  const idx = ((Math.round(normalizeDeg(deg) / 45) % 8) + 8) % 8;
  return dirs[idx];
}

/** Normalize one anchor object (real scene object people stand by). */
export function normalizeAnchor(raw = {}, idx = 0) {
  return {
    id: cleanStr(raw.id) || `anchor_${idx + 1}`,
    name: cleanStr(raw.name) || `锚点${idx + 1}`,
    x: round2(num(raw.x, 0)),
    z: round2(num(raw.z, 0)),
    kind: cleanStr(raw.kind) || 'fixed',
  };
}

/** Normalize scene coordinate registry (laoli 导演稿层). */
export function normalizeCoordinateSystem(raw = {}) {
  const cs = raw && typeof raw === 'object' ? raw : {};
  return {
    origin: cleanStr(cs.origin) || '场景中心',
    axisBasis: cleanStr(cs.axisBasis) || 'x东+/西-，z南+(机位侧)/北-，单位米',
    anchors: (Array.isArray(cs.anchors) ? cs.anchors : []).map(normalizeAnchor),
    entrances: (Array.isArray(cs.entrances) ? cs.entrances : []).map((e, i) => ({
      id: cleanStr(e?.id) || `entrance_${i + 1}`,
      name: cleanStr(e?.name) || `出入口${i + 1}`,
      x: round2(num(e?.x, 0)), z: round2(num(e?.z, 0)),
    })),
    fixedProps: (Array.isArray(cs.fixedProps) ? cs.fixedProps : []).map((p) => cleanStr(p?.name || p)).filter(Boolean),
    activityZone: cleanStr(cs.activityZone),
    verticalLayers: cleanStr(cs.verticalLayers),
  };
}

export function normalizePlacement(raw = {}, idx = 0) {
  const facingDeg = normalizeDeg(num(raw.facingDeg ?? raw.yawDeg ?? raw.yaw, 0));
  return {
    characterId: cleanStr(raw.characterId || raw.id),
    name: cleanStr(raw.name),
    x: round2(num(raw.x, NaN)),
    z: round2(num(raw.z, NaN)),
    facingDeg,
    anchorId: cleanStr(raw.anchorId),
    anchorSide: ANCHOR_SIDES.includes(raw.anchorSide) ? raw.anchorSide : '',
    along: raw.along === undefined || raw.along === null ? null : round2(num(raw.along, NaN)),
    posture: POSTURES.includes(raw.posture) ? raw.posture : '',
    task: cleanStr(raw.task || raw.handTask),
    present: raw.present !== false,
    extra: raw.extra === true,
    sector: cleanStr(raw.sector),
  };
}

export function normalizeCamera(raw = {}) {
  const c = raw && typeof raw === 'object' ? raw : {};
  return {
    id: cleanStr(c.id) || 'cam_main',
    name: cleanStr(c.name) || '主机位',
    x: round2(num(c.x, 0)),
    z: round2(num(c.z, 6)),
    y: round2(num(c.y, 1.6)),
    yawDeg: normalizeDeg(num(c.yawDeg ?? c.yaw, 180)),
    fovDeg: round2(Math.min(110, Math.max(16, num(c.fovDeg ?? c.fov, 45)))),
  };
}

/**
 * Normalize a blocking table (one segment's staging truth).
 * Accepts segment.blocking or scene.blocking shape.
 */
export function normalizeBlockingTable(raw = {}, opts = {}) {
  const t = raw && typeof raw === 'object' ? raw : {};
  const placements = (Array.isArray(t.placements) ? t.placements : []).map(normalizePlacement);
  const axisRaw = t.axis && typeof t.axis === 'object' ? t.axis : {};
  const table = {
    schemaVersion: BLOCKING_SCHEMA_VERSION,
    sceneId: cleanStr(t.sceneId || opts.sceneId),
    segmentId: cleanStr(t.segmentId || opts.segmentId),
    complexity: COMPLEXITY_LEVELS.includes(t.complexity) ? t.complexity : deriveComplexity(placements),
    coordinateSystem: normalizeCoordinateSystem(t.coordinateSystem || opts.coordinateSystem || {}),
    camera: normalizeCamera(t.camera || opts.camera || {}),
    placements,
    axis: {
      aId: cleanStr(axisRaw.aId || axisRaw.a),
      bId: cleanStr(axisRaw.bId || axisRaw.b),
      side: ['left', 'right', 'neutral'].includes(axisRaw.side) ? axisRaw.side : '',
      changePath: cleanStr(axisRaw.changePath || t.axisChangePath),
    },
    movements: (Array.isArray(t.movements) ? t.movements : []).map((m) => ({
      characterId: cleanStr(m?.characterId || m?.id),
      name: cleanStr(m?.name),
      from: m?.from && typeof m.from === 'object' ? { x: round2(num(m.from.x, NaN)), z: round2(num(m.from.z, NaN)) } : null,
      to: m?.to && typeof m.to === 'object' ? { x: round2(num(m.to.x, NaN)), z: round2(num(m.to.z, NaN)) } : null,
      reason: cleanStr(m?.reason),
      path: cleanStr(m?.path),
    })),
    extrasNote: cleanStr(t.extrasNote),
  };
  // Fill derived sector from camera projection (single derivation, map and
  // declaration sentence both read this — shuohao 图句一致).
  for (const p of table.placements) {
    if (!p.sector && Number.isFinite(p.x) && Number.isFinite(p.z)) {
      p.sector = screenSector(table.camera, p);
    }
  }
  return table;
}

export function deriveComplexity(placements = []) {
  const n = placements.filter((p) => p.present !== false).length;
  if (n <= 1) return 'S0';
  if (n === 2) return 'S1';
  if (n === 3) return 'S2';
  if (n <= 5) return 'S3';
  return 'S4';
}

/** Camera forward/right unit vectors in xz plane. */
export function cameraBasis(camera) {
  const yaw = rad(normalizeDeg(camera?.yawDeg ?? 180));
  // facingDeg 0 = +z, 90 = +x  =>  forward = (sin, cos) in (x,z)
  const forward = { x: Math.sin(yaw), z: Math.cos(yaw) };
  // screen right = forward rotated -90deg seen from above: (fz, -fx)?? verify:
  // camera at +z looking -z (yaw 180): forward (0,-1); screen right must be -x? No:
  // standing south looking north, east(+x) is on your right. right=(1,0).
  // right = (-forward.z, forward.x) -> (1, 0) ✓. Camera looking +z (yaw0, from north):
  // right should be -x (west): (-1, 0) ✓.
  const right = { x: -forward.z, z: forward.x };
  return { forward, right };
}

/** Project a world point into camera screen space: u right+, depth forward+. */
export function projectToCamera(camera, point) {
  const { forward, right } = cameraBasis(camera);
  const dx = num(point?.x, 0) - num(camera?.x, 0);
  const dz = num(point?.z, 0) - num(camera?.z, 0);
  return {
    u: round2(dx * right.x + dz * right.z),
    depth: round2(dx * forward.x + dz * forward.z),
  };
}

/** Screen sector label: 左/中/右 + 前景/中景/后景 (relative depth band). */
export function screenSector(camera, point) {
  const { u, depth } = projectToCamera(camera, point);
  const lr = u < -0.7 ? '画面左' : u > 0.7 ? '画面右' : '画面中';
  const fb = depth < 2.2 ? '前景' : depth > 5.5 ? '后景' : '中景';
  return `${lr}${fb}`;
}

/**
 * Geometric axis side: signed distance from camera to line A-B.
 * side 'left'/'right' is the camera's side relative to A->B direction;
 * |dist| < 0.3m is a neutral shot (Toonflow threshold).
 */
export function axisGeometry(camera, a, b) {
  const ax = num(a?.x, 0); const az = num(a?.z, 0);
  const bx = num(b?.x, 0); const bz = num(b?.z, 0);
  const cx = num(camera?.x, 0); const cz = num(camera?.z, 0);
  const abx = bx - ax; const abz = bz - az;
  const len = Math.hypot(abx, abz);
  if (len < 1e-6) return { side: 'neutral', signedDist: 0, dist: 0, axisLength: 0 };
  // cross(AB, AC) / |AB| ; positive = camera left of A->B (seen from above, x east z south)
  const signedDist = round2((abx * (cz - az) - abz * (cx - ax)) / len);
  const side = Math.abs(signedDist) < NEUTRAL_AXIS_DIST_M ? 'neutral' : signedDist > 0 ? 'left' : 'right';
  return { side, signedDist, dist: Math.abs(signedDist), axisLength: round2(len) };
}

/** Mirror a point across line A-B (auto axis-keeping camera suggestion). */
export function mirrorAcrossAxis(point, a, b) {
  const ax = num(a?.x, 0); const az = num(a?.z, 0);
  const abx = num(b?.x, 0) - ax; const abz = num(b?.z, 0) - az;
  const len2 = abx * abx + abz * abz || 1;
  const t = ((num(point?.x, 0) - ax) * abx + (num(point?.z, 0) - az) * abz) / len2;
  const proj = { x: ax + abx * t, z: az + abz * t };
  return { x: round2(2 * proj.x - num(point?.x, 0)), z: round2(2 * proj.z - num(point?.z, 0)) };
}

/**
 * Find axis crossings across an ordered list of segment blocking tables
 * (same scene). Neutral shots and group scenes (>=3 present, Toonflow
 * anti-false-positive) do not count as crossings.
 */
export function findAxisCrossings(tables = []) {
  const crossings = [];
  const prevByScene = new Map();
  for (const raw of tables) {
    const table = raw?.placements ? normalizeBlockingTable(raw) : raw;
    if (!table) continue;
    const present = table.placements.filter((p) => p.present);
    const a = present.find((p) => p.characterId === table.axis.aId || p.name === table.axis.aId)
      || present[0];
    const b = present.find((p) => p.characterId === table.axis.bId || p.name === table.axis.bId)
      || present[1];
    if (!a || !b || a === b) { continue; }
    const geo = axisGeometry(table.camera, a, b);
    const entry = {
      segmentId: table.segmentId, sceneId: table.sceneId,
      side: geo.side, signedDist: geo.signedDist,
      aId: a.characterId || a.name, bId: b.characterId || b.name,
      groupScene: present.length >= 3,
      changePath: table.axis.changePath || '',
    };
    const prev = prevByScene.get(entry.sceneId) || null;
    if (prev
      && prev.side !== 'neutral' && entry.side !== 'neutral'
      && prev.side !== entry.side
      && !prev.groupScene && !entry.groupScene) {
      crossings.push({
        fromSegmentId: prev.segmentId, toSegmentId: entry.segmentId,
        sceneId: entry.sceneId, fromSide: prev.side, toSide: entry.side,
        hasChangePath: Boolean(entry.changePath),
        mirrorCamera: mirrorAcrossAxis(table.camera, a, b),
      });
    }
    if (entry.side !== 'neutral' || !prev) prevByScene.set(entry.sceneId, entry);
  }
  return crossings;
}

/** Pairwise projection spacing + occlusion probe (Toonflow). */
export function projectionChecks(table) {
  const t = normalizeBlockingTable(table);
  const present = t.placements.filter((p) => p.present && Number.isFinite(p.x));
  const issues = [];
  for (let i = 0; i < present.length; i += 1) {
    for (let j = i + 1; j < present.length; j += 1) {
      const a = present[i]; const b = present[j];
      const worldDist = Math.hypot(a.x - b.x, a.z - b.z);
      if (worldDist < MIN_CHARACTER_SPACING_M) {
        issues.push({ code: 'BLOCKING_OVERLAP', severity: 'error',
          message: `${a.name || a.characterId} 与 ${b.name || b.characterId} 站位重叠（间距 ${round2(worldDist)}m < ${MIN_CHARACTER_SPACING_M}m）` });
        continue;
      }
      const pa = projectToCamera(t.camera, a);
      const pb = projectToCamera(t.camera, b);
      const screenGap = Math.abs(pa.u - pb.u);
      const depthGap = Math.abs(pa.depth - pb.depth);
      if (screenGap < 0.35 && depthGap > 0.5) {
        const front = pa.depth < pb.depth ? a : b;
        const back = pa.depth < pb.depth ? b : a;
        issues.push({ code: 'BLOCKING_OCCLUSION', severity: 'warning',
          message: `${front.name || front.characterId} 可能遮挡 ${back.name || back.characterId}（投影横距 ${round2(screenGap)}m，纵深差 ${round2(depthGap)}m）` });
      }
    }
  }
  return issues;
}

const POSTURE_LABEL = { stand: '站立', sit: '坐', kneel: '跪', lie: '躺', crouch: '蹲' };
const SIDE_LABEL = { left: '左侧', right: '右侧', front: '前方', back: '后方', on: '上', beside: '旁' };

/**
 * laoli one-line declaration: per person five elements
 * (sector · anchor · facing · posture · task) + axis line + movement line.
 * Segment head is the single source of truth for left/right.
 */
export function compileBlockingDeclaration(rawTable) {
  const t = normalizeBlockingTable(rawTable);
  const anchorById = new Map(t.coordinateSystem.anchors.map((a) => [a.id, a]));
  const present = t.placements.filter((p) => p.present);
  const lines = present.map((p) => {
    const anchor = anchorById.get(p.anchorId);
    const anchorText = anchor
      ? `依托${anchor.name}${SIDE_LABEL[p.anchorSide] || '旁'}`
      : '无依托锚';
    const posture = POSTURE_LABEL[p.posture] || '站立';
    const task = p.task || '无手头事务';
    return `${p.name || p.characterId}：${p.sector || screenSector(t.camera, p)}·${anchorText}·${facingLabel(p.facingDeg)}${Math.abs(normalizeDeg(p.facingDeg))}°·${posture}·${task}（坐标${p.x},${p.z}）`;
  });
  const a = present.find((p) => p.characterId === t.axis.aId || p.name === t.axis.aId) || present[0];
  const b = present.find((p) => p.characterId === t.axis.bId || p.name === t.axis.bId) || present[1];
  let axisLine = '';
  if (a && b && a !== b) {
    const geo = axisGeometry(t.camera, a, b);
    const pa = projectToCamera(t.camera, a);
    const pb = projectToCamera(t.camera, b);
    const leftName = pa.u <= pb.u ? (a.name || a.characterId) : (b.name || b.characterId);
    const rightName = pa.u <= pb.u ? (b.name || b.characterId) : (a.name || a.characterId);
    axisLine = `轴线：${leftName}左、${rightName}右，机位在轴线${geo.side === 'neutral' ? '中性位' : geo.side === 'left' ? '左侧' : '右侧'}（距轴${geo.dist}m），禁越轴`;
  }
  const moveLines = t.movements.map((m) => {
    const who = m.name || m.characterId;
    const from = m.from ? `(${m.from.x},${m.from.z})` : '起点';
    const to = m.to ? `(${m.to.x},${m.to.z})` : '终点';
    return `位移：${who}${from}→${to}${m.reason ? `·${m.reason}` : ''}${m.path ? `·路径${m.path}` : ''}，禁瞬移`;
  });
  return ['【站位声明·段首唯一真相源】', ...lines, ...(axisLine ? [axisLine] : []), ...moveLines].join('\n');
}

/** Top-down blocking map as SVG (dots + facing arrows + names + anchors + camera + axis). */
export function buildTopDownBlockingSvg(rawTable, opts = {}) {
  const t = normalizeBlockingTable(rawTable);
  const W = Number(opts.width) || 720;
  const H = Number(opts.height) || 720;
  const pts = [
    ...t.placements.filter((p) => Number.isFinite(p.x)),
    ...t.coordinateSystem.anchors,
    t.camera,
  ];
  const xs = pts.map((p) => p.x); const zs = pts.map((p) => p.z);
  const pad = 1.2;
  const minX = Math.min(...xs, -2) - pad; const maxX = Math.max(...xs, 2) + pad;
  const minZ = Math.min(...zs, -2) - pad; const maxZ = Math.max(...zs, 2) + pad;
  const scale = Math.min(W / (maxX - minX), H / (maxZ - minZ));
  const X = (x) => round2((x - minX) * scale);
  const Y = (z) => round2((z - minZ) * scale);
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    `<rect width="${W}" height="${H}" fill="#101418"/>`,
    `<text x="16" y="28" fill="#e8eef4" font-size="20" font-family="sans-serif">站位俯视图 ${esc(t.segmentId || '')} ${esc(t.sceneId || '')}（北↑）</text>`,
  ];
  // axis line
  const present = t.placements.filter((p) => p.present);
  const a = present.find((p) => p.characterId === t.axis.aId || p.name === t.axis.aId) || present[0];
  const b = present.find((p) => p.characterId === t.axis.bId || p.name === t.axis.bId) || present[1];
  if (a && b && a !== b) {
    parts.push(`<line x1="${X(a.x)}" y1="${Y(a.z)}" x2="${X(b.x)}" y2="${Y(b.z)}" stroke="#f5c542" stroke-width="2" stroke-dasharray="8 6"/>`);
    parts.push(`<text x="${round2((X(a.x) + X(b.x)) / 2)}" y="${round2((Y(a.z) + Y(b.z)) / 2 - 8)}" fill="#f5c542" font-size="15" text-anchor="middle" font-family="sans-serif">180°轴线</text>`);
  }
  for (const anchor of t.coordinateSystem.anchors) {
    parts.push(`<rect x="${X(anchor.x) - 26}" y="${Y(anchor.z) - 16}" width="52" height="32" rx="4" fill="#2a3440" stroke="#7d8ea3"/>`);
    parts.push(`<text x="${X(anchor.x)}" y="${Y(anchor.z) + 5}" fill="#c9d6e3" font-size="14" text-anchor="middle" font-family="sans-serif">${esc(anchor.name)}</text>`);
  }
  const colors = ['#38bdf8', '#f472b6', '#34d399', '#fbbf24', '#a78bfa', '#fb7185'];
  present.forEach((p, i) => {
    const cx = X(p.x); const cy = Y(p.z);
    const fr = rad(p.facingDeg);
    // facing 0=+z(south, down on map), 90=+x(east, right)
    const ax = round2(cx + Math.sin(fr) * 34);
    const ay = round2(cy + Math.cos(fr) * 34);
    parts.push(`<line x1="${cx}" y1="${cy}" x2="${ax}" y2="${ay}" stroke="${colors[i % colors.length]}" stroke-width="3"/>`);
    parts.push(`<circle cx="${cx}" cy="${cy}" r="15" fill="${colors[i % colors.length]}"/>`);
    parts.push(`<text x="${cx}" y="${cy + 34}" fill="#ffffff" font-size="16" text-anchor="middle" font-family="sans-serif">${esc(p.name || p.characterId)}</text>`);
  });
  // camera wedge
  const cam = t.camera;
  const cyaw = rad(cam.yawDeg);
  const fov = rad(cam.fovDeg / 2);
  const wedge = (ang) => `${round2(X(cam.x) + Math.sin(ang) * 90)},${round2(Y(cam.z) + Math.cos(ang) * 90)}`;
  parts.push(`<polygon points="${X(cam.x)},${Y(cam.z)} ${wedge(cyaw - fov)} ${wedge(cyaw + fov)}" fill="rgba(167,139,250,0.25)"/>`);
  parts.push(`<circle cx="${X(cam.x)}" cy="${Y(cam.z)}" r="11" fill="#a78bfa"/>`);
  parts.push(`<text x="${X(cam.x)}" y="${Y(cam.z) + 30}" fill="#d8ccff" font-size="15" text-anchor="middle" font-family="sans-serif">${esc(cam.name)}</text>`);
  parts.push('</svg>');
  return parts.join('\n');
}

export function blockingMapReference(rawTable, opts = {}) {
  const t = normalizeBlockingTable(rawTable);
  const svg = buildTopDownBlockingSvg(t, opts);
  return {
    type: 'blocking_map',
    role: 'blocking_reference',
    id: `blocking_${t.segmentId || t.sceneId || 'segment'}`,
    name: `站位俯视图 ${t.segmentId || ''}`.trim(),
    mimeType: 'image/svg+xml',
    svg,
    dataUri: `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`,
    declaration: compileBlockingDeclaration(t),
  };
}

/** Handover card derived from a segment table (laoli 跨段交接卡). */
export function deriveHandoverCard(rawTable, segment = {}) {
  const t = normalizeBlockingTable(rawTable, { segmentId: segment.segmentId, sceneId: segment.sceneId });
  const present = t.placements.filter((p) => p.present);
  const a = present.find((p) => p.characterId === t.axis.aId || p.name === t.axis.aId) || present[0];
  const b = present.find((p) => p.characterId === t.axis.bId || p.name === t.axis.bId) || present[1];
  const geo = a && b && a !== b ? axisGeometry(t.camera, a, b) : { side: 'neutral', signedDist: 0 };
  return {
    segmentId: t.segmentId || cleanStr(segment.segmentId),
    sceneId: t.sceneId || cleanStr(segment.sceneId),
    axisSide: geo.side,
    axisPair: a && b ? [a.characterId || a.name, b.characterId || b.name] : [],
    camera: { x: t.camera.x, z: t.camera.z, yawDeg: t.camera.yawDeg },
    placements: present.map((p) => ({
      characterId: p.characterId, name: p.name, x: p.x, z: p.z,
      facingDeg: p.facingDeg, anchorId: p.anchorId, posture: p.posture, task: p.task,
    })),
    declaration: compileBlockingDeclaration(t),
  };
}

export function deriveHandoverCards(segments = [], sceneBlockingById = {}) {
  return segments.map((seg) => {
    const table = seg?.blocking || sceneBlockingById[seg?.sceneId] || null;
    return table ? deriveHandoverCard(table, seg) : null;
  }).filter(Boolean);
}

/**
 * Validate blocking across scenes/shots/segments.
 * production: every segment (declared or planned) must resolve a blocking
 * table (segment.blocking, else scene.blocking inherited). S0 single-person
 * still needs the one-line table (one placement + camera).
 */
export function validateBlocking({ scenes = [], shots = [], segments = [], production = false } = {}) {
  const issues = [];
  const push = (severity, category, message, suggestion = '') =>
    issues.push({ severity, category, message, suggestion });
  const sceneById = new Map(scenes.map((sc) => [cleanStr(sc?.sceneId || sc?.id), sc]));
  const shotById = new Map(shots.map((sh) => [cleanStr(sh?.shotId || sh?.id), sh]));
  const anyBlockingDeclared = segments.some((s) => s?.blocking || (Array.isArray(s?.blockingTables) && s.blockingTables.length))
    || scenes.some((sc) => sc?.blocking);
  if (!production && !anyBlockingDeclared) {
    return { ok: true, issues, tables: [], handoverCards: [], crossings: [], declarations: {} };
  }

  const tables = [];
  const declarations = {};
  for (let segIndex = 0; segIndex < segments.length; segIndex += 1) {
    const seg = segments[segIndex];
    const segId = cleanStr(seg?.segmentId) || `SEG${segIndex + 1}`;
    const segShots = (seg?.shotIds || []).map((id) => shotById.get(cleanStr(id))).filter(Boolean);
    const segSceneIds = [...new Set(segShots.map((sh) => cleanStr(sh.sceneId || sh.scene)).filter(Boolean))];
    if (!segSceneIds.length && cleanStr(seg?.sceneId)) segSceneIds.push(cleanStr(seg.sceneId));
    // Cross-scene segment (flashback / room change mid-segment): one table
    // per scene via segment.blockingTables; single-scene keeps segment.blocking
    // or scene.blocking inheritance.
    let rawTables = [];
    if (Array.isArray(seg?.blockingTables) && seg.blockingTables.length) {
      rawTables = seg.blockingTables;
    } else if (seg?.blocking) {
      rawTables = [seg.blocking];
    } else {
      rawTables = segSceneIds.map((sid) => sceneById.get(sid)?.blocking).filter(Boolean);
    }
    if (!rawTables.length) {
      if (production) {
        push('error', 'blocking_missing',
          `段 ${segId} 缺站位表（segment.blocking/blockingTables 或 scene.blocking 继承），生产门阻断`,
          '按 laoli/shuohao 写场级站位表：坐标登记+逐人五要素+轴线行+机位坐标，S0 单人也要一行。跨场景段用 blockingTables 一场一表。');
      }
      continue;
    }
    if (production && segSceneIds.length > 1 && rawTables.length < segSceneIds.length) {
      push('error', 'blocking_missing',
        `段 ${segId} 跨 ${segSceneIds.length} 个场景（${segSceneIds.join('/')}）只有 ${rawTables.length} 张站位表`,
        '跨场景段用 segment.blockingTables 一场一表，坐标系不混场。');
    }
    for (const rawTable of rawTables) {
    const sceneId = cleanStr(rawTable?.sceneId) || segSceneIds[0] || cleanStr(seg?.sceneId);
    const table = normalizeBlockingTable(rawTable, { segmentId: segId, sceneId });
    table.segmentId = segId;
    table.segIndex = segIndex;
    if (!table.sceneId) table.sceneId = sceneId;
    tables.push(table);
    const decl = compileBlockingDeclaration(table);
    declarations[`${segId}:${table.sceneId}`] = decl;
    declarations[segId] = declarations[segId] ? `${declarations[segId]}\n${decl}` : decl;

    const anchors = table.coordinateSystem.anchors;
    const anchorIds = new Set(anchors.map((a) => a.id));
    if (production && anchors.length === 0) {
      push('error', 'blocking_anchors', `段 ${segId} 坐标系未登记锚物件（coordinateSystem.anchors 为空）`,
        '从场景图认真实物件登记锚点（桌/门/镜子等），站位绑锚不绑虚空。');
    }
    const present = table.placements.filter((p) => p.present);
    if (present.length === 0) {
      push('error', 'blocking_placements', `段 ${segId} 站位表无 present 人物`, '至少登记本段入画人物站位。');
    }
    // cast reconciliation (shuohao 8 gates): shot characters <-> placements
    const tableShots = segSceneIds.length > 1
      ? segShots.filter((sh) => cleanStr(sh.sceneId || sh.scene) === table.sceneId)
      : segShots;
    const shotCast = new Set();
    for (const sh of tableShots) {
      for (const c of (Array.isArray(sh.characters) ? sh.characters : [])) shotCast.add(cleanStr(c));
      for (const c of (Array.isArray(sh.characterIds) ? sh.characterIds : [])) shotCast.add(cleanStr(c));
    }
    const placedKeys = new Set();
    for (const p of present) {
      if (p.characterId) placedKeys.add(p.characterId);
      if (p.name) placedKeys.add(p.name);
    }
    if (production && shotCast.size > 0) {
      for (const c of shotCast) {
        if (!placedKeys.has(c)) {
          push('error', 'blocking_cast', `段 ${segId} 分镜人物「${c}」无站位登记（摆位必入画/入画必摆位）`,
            '给该人物补 placement（坐标/锚/朝向/姿态/任务），或移出分镜 characters。');
        }
      }
      for (const p of present) {
        if (!p.extra && !shotCast.has(p.name) && !shotCast.has(p.characterId)) {
          push('error', 'blocking_cast', `段 ${segId} 站位人物「${p.name || p.characterId}」未在本段任何分镜入画`,
            '移出站位表，或标 extra:true 并在 extrasNote 说明群演身份（防多出没名宾客）。');
        }
      }
    }
    // single-shot naming offscreen person in declaration task is caught by cast gate above.
    for (const p of present) {
      const who = p.name || p.characterId || '未命名';
      if (!Number.isFinite(p.x) || !Number.isFinite(p.z)
        || Math.abs(p.x) > BLOCKING_EXTENT_M || Math.abs(p.z) > BLOCKING_EXTENT_M) {
        push('error', 'blocking_coords', `段 ${segId} ${who} 坐标非法（${p.x},${p.z}），须为 ±${BLOCKING_EXTENT_M}m 内米制坐标`,
          'x东+/西-、z南+/北-，逐人写真实坐标不写画面左右代替。');
      }
      if (production && !p.anchorId) {
        push('error', 'blocking_anchor_bind', `段 ${segId} ${who} 未绑依托锚 anchorId`,
          '站位绑场景真物件（anchorId+anchorSide+along），不绑虚空。');
      } else if (p.anchorId && anchors.length && !anchorIds.has(p.anchorId)) {
        push('error', 'blocking_anchor_bind', `段 ${segId} ${who} anchorId「${p.anchorId}」不在坐标登记锚点中`,
          '先在 coordinateSystem.anchors 登记该物件，或改绑已有锚。');
      }
      if (p.along !== null && (!Number.isFinite(p.along) || p.along < 0 || p.along > 1)) {
        push('error', 'blocking_along', `段 ${segId} ${who} along=${p.along} 不在 0-1`, 'along 表示沿锚物件的相对位置 0-1。');
      }
      if (production && !p.posture) {
        push('error', 'blocking_posture', `段 ${segId} ${who} 缺 posture（sit/stand/...）`, '五要素齐全：扇区·依托锚·朝向·姿态·手头事务。');
      }
      if (production && !p.task) {
        push('error', 'blocking_task', `段 ${segId} ${who} 缺手头事务 task`, '五要素齐全，无事务显式写「无」。');
      }
    }
    // same anchor+side along separation (shuohao)
    const byAnchorSide = new Map();
    for (const p of present) {
      if (!p.anchorId || p.along === null || !Number.isFinite(p.along)) continue;
      const key = `${p.anchorId}|${p.anchorSide}`;
      const list = byAnchorSide.get(key) || [];
      for (const q of list) {
        if (Math.abs(p.along - q.along) < MIN_ALONG_SEPARATION) {
          push('error', 'blocking_along', `段 ${segId} ${p.name || p.characterId} 与 ${q.name || q.characterId} 同锚同侧 along 间距 ${round2(Math.abs(p.along - q.along))} < ${MIN_ALONG_SEPARATION}（叠站）`,
            '同侧沿锚拉开 along ≥0.12，或换侧/换锚。');
        }
      }
      list.push(p);
      byAnchorSide.set(key, list);
    }
    // declared axis side must match geometry
    const a = present.find((p) => p.characterId === table.axis.aId || p.name === table.axis.aId) || present[0];
    const b = present.find((p) => p.characterId === table.axis.bId || p.name === table.axis.bId) || present[1];
    if (present.length >= 2 && a && b && a !== b) {
      const geo = axisGeometry(table.camera, a, b);
      if (table.axis.side && table.axis.side !== geo.side) {
        push('error', 'blocking_axis', `段 ${segId} 声明轴线侧 ${table.axis.side} 与几何计算 ${geo.side} 不符（机位距轴 ${geo.dist}m）`,
          '轴线侧由坐标算，不许手写与几何矛盾的左右。');
      }
    }
    for (const iss of projectionChecks(table)) {
      push(iss.severity, iss.code.toLowerCase(), `段 ${segId} ${iss.message}`,
        iss.severity === 'error' ? '拉开站位间距 ≥0.4m。' : '错开投影横距或纵深，防遮挡串脸。');
    }
    // movements must have reason (禁瞬移)
    for (const m of table.movements) {
      if (production && !m.reason) {
        push('error', 'blocking_movement', `段 ${segId} 位移 ${m.name || m.characterId} 缺原因 reason`,
          '位移行写起点→终点·原因，禁无因瞬移。');
      }
    }
    }
  }

  // geometric axis crossings across segments
  const crossings = findAxisCrossings(tables);
  for (const c of crossings) {
    if (!c.hasChangePath) {
      push('error', 'blocking_axis_crossing',
        `越轴：段 ${c.fromSegmentId}(${c.fromSide}) → 段 ${c.toSegmentId}(${c.toSide}) 机位翻到轴线另一侧且无物理路径说明`,
        `给 axis.changePath 写机位绕行/人物换位路径，或把机位镜像回守轴位 (${c.mirrorCamera.x},${c.mirrorCamera.z})。`);
    }
  }

  // cross-segment drift + handover inheritance
  const handoverCards = tables.map((t) => deriveHandoverCard(t));
  const lastByScene = new Map();
  for (let i = 0; i < tables.length; i += 1) {
    const cur = tables[i];
    const prevEntry = lastByScene.get(cur.sceneId) || null;
    const prev = prevEntry ? prevEntry.table : null;
    const seg = segments[cur.segIndex ?? i] || {};
    // declared entry blocking / handover must match previous card (same scene)
    const declaredEntry = seg.entryBlocking || seg.handoverIn || null;
    if (prevEntry && declaredEntry && Array.isArray(declaredEntry.placements)) {
      const prevCard = prevEntry.card;
      for (const dp of declaredEntry.placements) {
        const pp = prevCard.placements.find((p) => p.characterId === cleanStr(dp.characterId) || p.name === cleanStr(dp.name));
        if (pp && (Math.abs(num(dp.x) - pp.x) > 0.01 || Math.abs(num(dp.z) - pp.z) > 0.01)) {
          push('error', 'blocking_handover',
            `段 ${cur.segmentId} 入口站位 ${dp.name || dp.characterId} (${dp.x},${dp.z}) 与上段交接卡 (${pp.x},${pp.z}) 不一致`,
            '交接卡逐字段继承，删手写 entryBlocking 让系统派生，或与上段出口站位对齐。');
        }
      }
    }
    if (!prev) { lastByScene.set(cur.sceneId, { table: cur, card: handoverCards[i] }); continue; }
    for (const p of cur.placements.filter((x) => x.present)) {
      const q = prev.placements.find((x) => x.present
        && ((p.characterId && x.characterId === p.characterId) || (p.name && x.name === p.name)));
      if (!q) continue;
      const drift = Math.hypot(p.x - q.x, p.z - q.z);
      const hasMovement = cur.movements.some((m) =>
        (p.characterId && m.characterId === p.characterId) || (p.name && m.name === p.name));
      if (drift > 1.2 && !hasMovement) {
        push('error', 'blocking_drift',
          `跨段漂移：${p.name || p.characterId} 段 ${prev.segmentId} (${q.x},${q.z}) → 段 ${cur.segmentId} (${p.x},${p.z}) 移动 ${round2(drift)}m 无位移行`,
          '补 movements（起点→终点·原因·路径），或把站位拉回交接卡位置，禁瞬移。');
      }
    }
    lastByScene.set(cur.sceneId, { table: cur, card: handoverCards[i] });
  }

  return {
    ok: !issues.some((i) => i.severity === 'error'),
    issues, tables, handoverCards, crossings, declarations,
  };
}

/** 3D director stage scene -> blocking table (coordinates into storyboard fields). */
export function stageSceneToBlockingTable(scene = {}, opts = {}) {
  const entities = Array.isArray(scene.entities) ? scene.entities : [];
  const chars = entities.filter((e) => e.type === 'character');
  const props = entities.filter((e) => e.type === 'prop');
  const cam = entities.find((e) => e.id === scene.activeCameraId && e.type === 'camera')
    || entities.find((e) => e.type === 'camera') || {};
  // sample keyframe pose at opts.timeSec when available
  const poseAt = (ent) => {
    const kfs = (scene.keyframes || []).filter((k) => k.entityId === ent.id)
      .sort((x, y) => x.t - y.t);
    if (!kfs.length || opts.timeSec === undefined) return ent;
    const t = Number(opts.timeSec) || 0;
    let best = kfs[0];
    for (const k of kfs) if (Math.abs(k.t - t) < Math.abs(best.t - t)) best = k;
    return { ...ent, x: best.x, z: best.z, yaw: best.yaw };
  };
  const anchors = props.map((p, i) => normalizeAnchor(
    { id: p.id, name: p.name, x: poseAt(p).x, z: poseAt(p).z, kind: 'prop' }, i));
  const nearestAnchor = (p) => {
    let best = null; let bestD = Infinity;
    for (const a of anchors) {
      const d = Math.hypot(p.x - a.x, p.z - a.z);
      if (d < bestD) { bestD = d; best = a; }
    }
    return best;
  };
  return normalizeBlockingTable({
    sceneId: opts.sceneId || scene.sceneId || '',
    segmentId: opts.segmentId || scene.targetShotId || '',
    coordinateSystem: {
      origin: '3D导演台原点',
      anchors,
      fixedProps: props.map((p) => p.name),
    },
    camera: { id: cam.id, name: cam.name, x: poseAt(cam).x, z: poseAt(cam).z, y: cam.y, yawDeg: poseAt(cam).yaw, fovDeg: cam.fov },
    placements: chars.map((c) => {
      const pose = poseAt(c);
      const anchor = nearestAnchor(pose);
      return {
        characterId: c.id, name: c.name, x: pose.x, z: pose.z,
        facingDeg: pose.yaw ?? c.yaw ?? 0,
        anchorId: anchor ? anchor.id : '', anchorSide: 'beside', along: 0.5,
        posture: c.posture || 'stand', task: c.task || '无',
      };
    }),
    axis: chars.length >= 2 ? { aId: chars[0].id, bId: chars[1].id } : {},
  }, opts);
}

/** Blocking table -> 3D director stage scene entities (drag in top view). */
export function blockingTableToStageScene(rawTable, baseScene = {}) {
  const t = normalizeBlockingTable(rawTable);
  const colors = ['#38bdf8', '#f472b6', '#34d399', '#fbbf24', '#a78bfa', '#fb7185'];
  const entities = [
    ...t.placements.filter((p) => p.present).map((p, i) => ({
      id: p.characterId || `char_${i + 1}`, type: 'character',
      name: p.name || p.characterId, color: colors[i % colors.length],
      x: p.x, y: 0, z: p.z, yaw: p.facingDeg, height: 1.72,
      posture: p.posture, task: p.task,
    })),
    ...t.coordinateSystem.anchors.map((a) => ({
      id: a.id, type: 'prop', name: a.name, color: '#fbbf24',
      x: a.x, y: 0, z: a.z, yaw: 0, height: 0.85,
    })),
    {
      id: t.camera.id, type: 'camera', name: t.camera.name, color: '#a78bfa',
      x: t.camera.x, y: t.camera.y, z: t.camera.z, yaw: t.camera.yawDeg,
      pitch: -8, fov: t.camera.fovDeg, height: 1.45,
      target: t.placements[0]
        ? { x: t.placements[0].x, y: 1.1, z: t.placements[0].z }
        : { x: 0, y: 1.1, z: 0 },
    },
  ];
  return {
    ...baseScene,
    schemaVersion: baseScene.schemaVersion || '1.0.0',
    projectId: baseScene.projectId || 'default',
    title: baseScene.title || `站位表 ${t.segmentId || ''}`.trim(),
    targetShotId: baseScene.targetShotId || t.segmentId || 'shot_01',
    targetNodeId: baseScene.targetNodeId || t.segmentId || 'shot_01',
    durationSec: baseScene.durationSec || 12,
    activeCameraId: t.camera.id,
    entities,
    keyframes: baseScene.keyframes || [],
    blocking: t,
    updatedAt: new Date().toISOString(),
  };
}
