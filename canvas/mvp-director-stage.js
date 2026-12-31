/* ReelNode P6 — 3D Director Stage Interactive Modal Controller
 * Zero external CDN dependencies. Pure Canvas 2D perspective/ortho projection.
 * Supports backend persistence (/api/director-stage/*) with offline localStorage fallback.
 */
(function () {
  'use strict';

  const STORAGE_KEY_PREFIX = 'reelnode_director_stage_v1_';
  const GRID_EXTENT = 8;
  const DEFAULT_DURATION = 12;

  const state = {
    open: false,
    mode: 'offline', // 'server' | 'offline'
    projectId: 'default',
    scene: null,
    selectedEntityId: 'char_a',
    currentTime: 0,
    playing: false,
    rafId: 0,
    lastFrameTs: 0,
    view: {
      mode: 'perspective', // 'perspective' | 'top' | 'side' | 'camera'
      orbitYaw: -42,
      orbitPitch: 22,
      distance: 9.8,
      zoom: 1,
      panX: 0,
      panY: 0,
    },
    dragging: false,
    dragMode: 'orbit',
    dragStartX: 0,
    dragStartY: 0,
    dragOrigYaw: 0,
    dragOrigPitch: 0,
    dragOrigPanX: 0,
    dragOrigPanY: 0,
    dragEntityId: '',
    dragOrigEntityX: 0,
    dragOrigEntityZ: 0,
    lastWritebackStatus: '未回写',
    canvas: null,
    ctx: null,
  };

  function escHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  const SAFE_NAMED_COLORS = new Set([
    'black', 'white', 'red', 'green', 'blue', 'yellow', 'cyan', 'magenta', 'orange', 'purple',
    'pink', 'gray', 'grey', 'silver', 'gold', 'teal', 'navy', 'lime', 'olive', 'maroon',
    'aqua', 'fuchsia', 'indigo', 'violet', 'coral', 'crimson', 'salmon', 'skyblue', 'slategray',
    'turquoise', 'amber', 'emerald', 'rose', 'tomato', 'khaki', 'plum', 'orchid', 'brown',
  ]);

  function sanitizeColor(raw, fallback = '#38bdf8') {
    const s = String(raw == null ? '' : raw).trim();
    if (/^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(s)) return s;
    if (/^rgba?\(\s*\d{1,3}(?:\.\d+)?\s*,\s*\d{1,3}(?:\.\d+)?\s*,\s*\d{1,3}(?:\.\d+)?(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/i.test(s)) return s;
    if (/^hsla?\(\s*\d{1,3}(?:\.\d+)?(?:deg)?\s*,\s*\d{1,3}(?:\.\d+)?%\s*,\s*\d{1,3}(?:\.\d+)?%(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/i.test(s)) return s;
    if (SAFE_NAMED_COLORS.has(s.toLowerCase())) return s;
    return fallback;
  }

  function clamp(v, min, max) {
    const n = Number(v);
    if (!Number.isFinite(n)) return min;
    return Math.max(min, Math.min(max, n));
  }

  function round2(v) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function normAngle(deg) {
    let a = Number(deg) || 0;
    a = ((a + 180) % 360 + 360) % 360 - 180;
    return round2(a);
  }

  function lerpAngle(a, b, t) {
    return normAngle(a + normAngle(b - a) * t);
  }

  function applyEasing(t, mode) {
    const x = clamp(t, 0, 1);
    if (mode === 'linear') return x;
    if (mode === 'easeIn') return x * x;
    if (mode === 'easeOut') return 1 - (1 - x) * (1 - x);
    if (mode === 'hold') return x < 1 ? 0 : 1;
    return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
  }

  function fovToFocalMm(fovDeg) {
    const fov = clamp(fovDeg, 16, 100);
    return Math.round(24 / (2 * Math.tan((fov * Math.PI) / 360)));
  }

  function stableStringify(v) {
    if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
    if (v && typeof v === 'object') {
      return '{' + Object.keys(v).sort().filter((k) => v[k] !== undefined)
        .map((k) => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
    }
    return JSON.stringify(v);
  }

  function computeStageHash(payload) {
    const str = typeof payload === 'string' ? payload : stableStringify(payload);
    let h1 = 0x811c9dc5;
    let h2 = 5381;
    for (let i = 0; i < str.length; i += 1) {
      const ch = str.charCodeAt(i);
      h1 ^= ch;
      h1 = Math.imul(h1, 0x01000193);
      h2 = ((h2 << 5) + h2) ^ ch;
    }
    return 'stg_' + (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
  }

  function makeId(prefix) {
    return `${prefix}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function getProjectId() {
    try {
      if (window.state && window.state.projectId) return String(window.state.projectId);
      if (window.state && window.state.projectName) {
        return String(window.state.projectName).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48) || 'default';
      }
    } catch (_) { /* ignore */ }
    return 'default';
  }

  function createDefaultScene(projectId) {
    return {
      schemaVersion: '1.0.0',
      projectId: projectId || 'default',
      title: '场景 01 · 3D 导演台预演',
      targetShotId: 'shot_01',
      targetNodeId: 'shot_01',
      durationSec: DEFAULT_DURATION,
      activeCameraId: 'cam_main',
      entities: [
        { id: 'char_a', type: 'character', name: '主角 A', color: '#38bdf8', x: -1.6, y: 0, z: 0.8, yaw: 25, height: 1.75 },
        { id: 'char_b', type: 'character', name: '对手 B', color: '#f472b6', x: 1.8, y: 0, z: -1.1, yaw: -145, height: 1.72 },
        { id: 'prop_desk', type: 'prop', name: '长桌锚点', color: '#fbbf24', x: 0.1, y: 0, z: -0.2, yaw: 0, height: 0.85 },
        { id: 'cam_main', type: 'camera', name: '主机位 CAM-1', color: '#a78bfa', x: 0, y: 1.65, z: 6.2, yaw: 180, pitch: -8, fov: 45, focalMm: fovToFocalMm(45), height: 1.45, target: { x: 0, y: 1.1, z: -0.2 } },
      ],
      keyframes: [
        { id: 'kf_a_0', entityId: 'char_a', t: 0, x: -1.6, y: 0, z: 0.8, yaw: 25, easing: 'easeInOut' },
        { id: 'kf_a_6', entityId: 'char_a', t: 6, x: -0.45, y: 0, z: 0.25, yaw: 55, easing: 'easeInOut' },
        { id: 'kf_a_12', entityId: 'char_a', t: 12, x: 0.35, y: 0, z: -0.05, yaw: 82, easing: 'easeOut' },
        { id: 'kf_b_0', entityId: 'char_b', t: 0, x: 1.8, y: 0, z: -1.1, yaw: -145, easing: 'easeInOut' },
        { id: 'kf_b_12', entityId: 'char_b', t: 12, x: 1.25, y: 0, z: -0.6, yaw: -135, easing: 'easeOut' },
        { id: 'kf_cam_0', entityId: 'cam_main', t: 0, x: -0.6, y: 1.85, z: 6.4, yaw: 174, pitch: -9, fov: 48, target: { x: 0, y: 1.1, z: -0.2 }, easing: 'easeInOut' },
        { id: 'kf_cam_12', entityId: 'cam_main', t: 12, x: 0.25, y: 1.55, z: 3.4, yaw: 184, pitch: -5, fov: 38, target: { x: 0.25, y: 1.2, z: -0.1 }, easing: 'easeOut' },
      ],
      writebackHistory: [],
      lastWriteback: null,
      updatedAt: new Date().toISOString(),
    };
  }

  function sortKfs(list) {
    return (list || []).slice().sort((a, b) => a.t - b.t || String(a.entityId).localeCompare(String(b.entityId)));
  }

  function interpolatePose(scene, entityId, tNow) {
    const entity = (scene.entities || []).find((e) => e.id === entityId);
    if (!entity) return null;
    const t = clamp(tNow, 0, scene.durationSec || DEFAULT_DURATION);
    const kfs = sortKfs((scene.keyframes || []).filter((k) => k.entityId === entityId));
    if (kfs.length === 0) return { ...entity, t };
    if (t <= kfs[0].t) return { ...entity, ...kfs[0], id: entity.id, type: entity.type, name: entity.name, color: entity.color, height: entity.height, focalMm: entity.type === 'camera' ? fovToFocalMm(kfs[0].fov ?? entity.fov ?? 45) : undefined };
    const last = kfs[kfs.length - 1];
    if (t >= last.t) return { ...entity, ...last, id: entity.id, type: entity.type, name: entity.name, color: entity.color, height: entity.height, focalMm: entity.type === 'camera' ? fovToFocalMm(last.fov ?? entity.fov ?? 45) : undefined };

    let a = kfs[0];
    let b = kfs[1];
    for (let i = 0; i < kfs.length - 1; i += 1) {
      if (t >= kfs[i].t && t <= kfs[i + 1].t) { a = kfs[i]; b = kfs[i + 1]; break; }
    }
    const u = applyEasing((t - a.t) / Math.max(0.0001, b.t - a.t), a.easing || 'easeInOut');
    const pose = {
      ...entity,
      x: round2(lerp(a.x, b.x, u)),
      y: round2(lerp(a.y, b.y, u)),
      z: round2(lerp(a.z, b.z, u)),
      yaw: lerpAngle(a.yaw, b.yaw, u),
      t: round2(t),
    };
    if (entity.type === 'camera') {
      pose.fov = round2(lerp(a.fov ?? entity.fov ?? 45, b.fov ?? entity.fov ?? 45, u));
      pose.focalMm = fovToFocalMm(pose.fov);
      pose.pitch = round2(lerp(a.pitch ?? entity.pitch ?? -8, b.pitch ?? entity.pitch ?? -8, u));
      const ta = a.target || entity.target || { x: 0, y: 1.1, z: 0 };
      const tb = b.target || entity.target || { x: 0, y: 1.1, z: 0 };
      pose.target = { x: round2(lerp(ta.x, tb.x, u)), y: round2(lerp(ta.y, tb.y, u)), z: round2(lerp(ta.z, tb.z, u)) };
    }
    return pose;
  }

  function dist3(a, b) {
    return Math.hypot((a.x || 0) - (b.x || 0), (a.y || 0) - (b.y || 0), (a.z || 0) - (b.z || 0));
  }

  function inferShotScale(camPose, subjPose) {
    if (!camPose) return { code: 'MS', label: '中景' };
    const ref = subjPose
      ? { x: subjPose.x, y: (subjPose.y || 0) + (subjPose.height || 1.7) * 0.65, z: subjPose.z }
      : camPose.target || { x: 0, y: 1.1, z: 0 };
    const eff = dist3(camPose, ref) * clamp((camPose.fov || 45) / 45, 0.55, 1.8);
    if (eff <= 2.2) return { code: 'CU', label: '特写' };
    if (eff <= 3.8) return { code: 'MCU', label: '近景' };
    if (eff <= 6.2) return { code: 'MS', label: '中景' };
    if (eff <= 9.5) return { code: 'WS', label: '全景' };
    return { code: 'EWS', label: '远景' };
  }

  function inferCameraMovement(scene) {
    const camId = scene.activeCameraId || (scene.entities.find((e) => e.type === 'camera') || {}).id;
    if (!camId) return '固定机位';
    const kfs = sortKfs((scene.keyframes || []).filter((k) => k.entityId === camId));
    if (kfs.length < 2) return '固定机位';
    const a = kfs[0];
    const b = kfs[kfs.length - 1];
    const ta = a.target || { x: 0, y: 1.1, z: 0 };
    const tb = b.target || { x: 0, y: 1.1, z: 0 };
    const dz = dist3(b, tb) - dist3(a, ta);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const yawDelta = normAngle(b.yaw - a.yaw);
    const targetShift = dist3(ta, tb);
    const fovDelta = (b.fov || 45) - (a.fov || 45);
    if (Math.abs(yawDelta) > 35 && Math.abs(dx) > 1.8) return '环绕';
    if (targetShift > 1.2 && Math.abs(dx) > 0.8) return '跟拍';
    if (dz <= -0.9 || fovDelta <= -8) return '推镜';
    if (dz >= 0.9 || fovDelta >= 8) return '拉镜';
    if (dy >= 0.9 && b.y > 2.8) return '俯拍';
    if (dy <= -0.9 && b.y < 1.1) return '仰拍';
    if (yawDelta <= -10 || dx <= -0.9) return '左摇';
    if (yawDelta >= 10 || dx >= 0.9) return '右摇';
    return '固定机位';
  }

  function zoneLabel(x, z) {
    return (x < -0.7 ? '左' : x > 0.7 ? '右' : '中') + (z > 1.0 ? '前景' : z < -0.8 ? '后景' : '中景');
  }

  function buildWritebackPreview(scene) {
    const dur = scene.durationSec || DEFAULT_DURATION;
    const cam = scene.entities.find((e) => e.id === scene.activeCameraId && e.type === 'camera') || scene.entities.find((e) => e.type === 'camera');
    const char0 = scene.entities.find((e) => e.type === 'character');
    const camS = cam ? interpolatePose(scene, cam.id, 0) : null;
    const camE = cam ? interpolatePose(scene, cam.id, dur) : null;
    const charS = char0 ? interpolatePose(scene, char0.id, 0) : null;
    const scale = inferShotScale(camS, charS);
    const move = inferCameraMovement(scene);
    const focalMm = camS ? fovToFocalMm(camS.fov || 45) : 35;
    const blockingLines = scene.entities.filter((e) => e.type === 'character').map((ch) => {
      const p0 = interpolatePose(scene, ch.id, 0);
      const p1 = interpolatePose(scene, ch.id, dur);
      if (dist3(p0, p1) < 0.35) return `${ch.name}驻留${zoneLabel(p0.x, p0.z)}(${p0.x},${p0.z})`;
      return `${ch.name}从${zoneLabel(p0.x, p0.z)}走位至${zoneLabel(p1.x, p1.z)}(${p0.x},${p0.z}→${p1.x},${p1.z})`;
    });
    const blockingSummary = blockingLines.length ? blockingLines.join('；') : '无角色摆场';
    const cameraSummary = cam
      ? `${cam.name} ${focalMm}mm · ${scale.label}(${scale.code}) · ${move} · 0s(${camS.x},${camS.y},${camS.z})→${dur}s(${camE.x},${camE.y},${camE.z})`
      : '无虚拟摄像机';
    const stageHash = computeStageHash({
      schemaVersion: '1.0.0',
      targetShotId: scene.targetShotId || 'shot_01',
      durationSec: dur,
      activeCameraId: scene.activeCameraId,
      entities: scene.entities,
      keyframes: scene.keyframes,
    });
    const prev = scene.lastWriteback;
    const same = prev && prev.stageHash === stageHash && prev.targetShotId === scene.targetShotId;
    const version = same ? Math.max(1, prev.version || 1) : (prev ? (prev.version || 0) + 1 : 1);
    const blockingTable = {
      sceneId: scene.sceneId || '', segmentId: scene.targetShotId || 'shot_01',
      coordinateSystem: { origin: '3D导演台原点', anchors: scene.entities.filter((e) => e.type === 'prop').map((e) => ({ id: e.id, name: e.name, x: e.x, z: e.z })) },
      camera: cam ? { id: cam.id, name: cam.name, x: camS.x, z: camS.z, yawDeg: camS.yaw, fovDeg: camS.fov || 45 } : { x: 0, z: 6, yawDeg: 180 },
      placements: scene.entities.filter((e) => e.type === 'character').map((ch) => {
        const pose = interpolatePose(scene, ch.id, 0);
        const anchor = scene.entities.find((e) => e.type === 'prop');
        return { characterId: ch.id, name: ch.name, x: pose.x, z: pose.z, facingDeg: pose.yaw,
          anchorId: anchor ? anchor.id : '', anchorSide: 'beside', along: 0.5,
          posture: ch.posture || 'stand', task: ch.task || '无' };
      }),
      axis: (() => { const cs = scene.entities.filter((e) => e.type === 'character');
        return cs.length >= 2 ? { aId: cs[0].id, bId: cs[1].id } : {}; })(),
    };
    const blockingDeclaration = '【站位声明·段首唯一真相源】\n' + blockingTable.placements.map((pl) =>
      `${pl.name}：${zoneLabel(pl.x, pl.z)}·坐标(${pl.x},${pl.z})·朝向${pl.facingDeg}°·${pl.posture === 'sit' ? '坐' : '站立'}·${pl.task}`).join('\n');
    const promptAnchorText = `[3D导演台锚点 | ${focalMm}mm · ${scale.label} · ${move} | ${stageHash}] 走位：${blockingSummary}；机位：${cameraSummary}。\n${blockingDeclaration}`;
    return {
      schemaVersion: '1.0.0',
      stageHash,
      version,
      targetShotId: scene.targetShotId || 'shot_01',
      targetNodeId: scene.targetNodeId || scene.targetShotId || 'shot_01',
      durationSec: dur,
      focalMm,
      shotScale: scale.label,
      shotScaleCode: scale.code,
      cameraMovement: move,
      blockingSummary,
      blocking: blockingTable,
      blockingDeclaration,
      cameraSummary,
      promptAnchorText,
      keyframesJson: scene.keyframes,
      writtenAt: new Date().toISOString(),
    };
  }

  function project(pt, view, w, h, camPose) {
    const px = pt.x || 0;
    const py = pt.y || 0;
    const pz = pt.z || 0;
    const cx = w / 2 + (view.panX || 0);
    const cy = h / 2 + (view.panY || 0);
    const zoom = clamp(view.zoom || 1, 0.35, 3.5);

    if (view.mode === 'top') {
      const s = 34 * zoom;
      return { x: cx + px * s, y: cy + pz * s, depth: 10 - py, visible: true };
    }
    if (view.mode === 'side') {
      const s = 40 * zoom;
      return { x: cx + px * s, y: cy + 84 - py * s, depth: 10 - pz, visible: true };
    }
    if (view.mode === 'camera' && camPose) {
      const tx = camPose.target ? camPose.target.x : 0;
      const ty = camPose.target ? camPose.target.y : 1.1;
      const tz = camPose.target ? camPose.target.z : 0;
      const fx = tx - camPose.x, fy = ty - camPose.y, fz = tz - camPose.z;
      const fl = Math.hypot(fx, fy, fz) || 1;
      const fwd = { x: fx / fl, y: fy / fl, z: fz / fl };
      const rl = Math.hypot(-fwd.z, fwd.x) || 1;
      const right = { x: -fwd.z / rl, y: 0, z: fwd.x / rl };
      const up = { x: right.y * fwd.z - right.z * fwd.y, y: right.z * fwd.x - right.x * fwd.z, z: right.x * fwd.y - right.y * fwd.x };
      const rx = px - camPose.x, ry = py - camPose.y, rz = pz - camPose.z;
      const vx = rx * right.x + ry * right.y + rz * right.z;
      const vy = rx * up.x + ry * up.y + rz * up.z;
      const vz = rx * fwd.x + ry * fwd.y + rz * fwd.z;
      if (vz <= 0.15) return { x: 0, y: 0, depth: vz, visible: false };
      const focal = (h / 2) / Math.tan((clamp(camPose.fov || 45, 16, 100) * Math.PI) / 360);
      return { x: w / 2 + (vx / vz) * focal, y: h / 2 - (vy / vz) * focal, depth: vz, visible: true };
    }

    const yr = ((view.orbitYaw || -34) * Math.PI) / 180;
    const pr = (clamp(view.orbitPitch || 25, 4, 82) * Math.PI) / 180;
    const dist = clamp((view.distance || 13.5) / zoom, 3.5, 42);
    const cyaw = Math.cos(yr), syaw = Math.sin(yr);
    const cp = Math.cos(pr), sp = Math.sin(pr);
    const rx = px * cyaw - pz * syaw;
    const rz1 = px * syaw + pz * cyaw;
    const ry = (py - 0.6) * cp - rz1 * sp;
    const depth = (py - 0.6) * sp + rz1 * cp + dist;
    if (depth <= 0.5) return { x: 0, y: 0, depth, visible: false };
    const focal = Math.min(w, h) * 0.92;
    return { x: cx + (rx / depth) * focal, y: cy + 28 - (ry / depth) * focal, depth, visible: true };
  }

  function saveOffline() {
    try {
      localStorage.setItem(STORAGE_KEY_PREFIX + state.projectId, JSON.stringify(state.scene));
    } catch (_) { /* ignore */ }
  }

  function loadOffline(pid) {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_PREFIX + pid);
      if (raw) return JSON.parse(raw);
    } catch (_) { /* ignore */ }
    return null;
  }

  async function apiFetch(url, opts) {
    if (window.location.protocol === 'file:') throw new Error('offline');
    const res = await fetch(url, opts);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  async function loadScene() {
    state.projectId = getProjectId();
    try {
      const data = await apiFetch('/api/director-stage/scene?projectId=' + encodeURIComponent(state.projectId));
      if (data && data.scene) {
        state.scene = data.scene;
        state.mode = 'server';
        saveOffline();
        return;
      }
    } catch (_) { /* fallback to offline */ }
    state.mode = 'offline';
    state.scene = loadOffline(state.projectId) || createDefaultScene(state.projectId);
  }

  async function persistScene(actionPayload) {
    saveOffline();
    if (state.mode !== 'server') return;
    try {
      const body = Object.assign({ projectId: state.projectId, scene: state.scene }, actionPayload || {});
      const data = await apiFetch('/api/director-stage/scene', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (data && data.scene) state.scene = data.scene;
    } catch (_) {
      state.mode = 'offline';
    }
  }

  function notify(msg) {
    if (typeof window.showToast === 'function') {
      window.showToast(msg);
      return;
    }
    console.log('[DirectorStage]', msg);
  }

  function getCanvasShotOptions() {
    const opts = [{ id: 'shot_01', label: 'shot_01 · 默认分镜' }, { id: 'shot_02', label: 'shot_02 · 对话反打' }];
    try {
      const nodes = window.state && Array.isArray(window.state.nodes) ? window.state.nodes : [];
      nodes.filter((n) => n && (n.type === 'script' || n.type === 'video')).slice(0, 12).forEach((n) => {
        if (!opts.some((o) => o.id === n.id)) {
          opts.push({ id: n.id, label: `${n.id} · ${n.title || n.type}` });
        }
      });
    } catch (_) { /* ignore */ }
    return opts;
  }

  function applyWritebackToCanvasNode(wb) {
    try {
      if (!window.state || !Array.isArray(window.state.nodes)) return false;
      const node = window.state.nodes.find((n) => n.id === wb.targetNodeId || n.id === wb.targetShotId);
      if (!node) return false;
      node.directorStage = wb.huobaoCompatiblePatch ? wb.huobaoCompatiblePatch.directorStage : wb;
      node.stageHash = wb.stageHash;
      if (node.data && typeof node.data === 'object') {
        node.data.directorStagePrompt = wb.promptAnchorText;
        if (wb.blocking) node.data.blocking = wb.blocking;
        if (wb.blockingDeclaration) node.data.blockingDeclaration = wb.blockingDeclaration;
        node.data.stageHash = wb.stageHash;
      }
      if (typeof window.render === 'function') window.render();
      return true;
    } catch (_) {
      return false;
    }
  }

  async function triggerWriteback() {
    const wbLocal = buildWritebackPreview(state.scene);
    let result = { ok: true, idempotent: false, writeback: wbLocal };
    if (state.mode === 'server') {
      try {
        result = await apiFetch('/api/director-stage/writeback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectId: state.projectId,
            targetShotId: state.scene.targetShotId,
            targetNodeId: state.scene.targetNodeId,
            scene: state.scene,
          }),
        });
        if (result.scene) state.scene = result.scene;
      } catch (_) {
        state.mode = 'offline';
      }
    }
    const wb = result.writeback || wbLocal;
    const prev = state.scene.lastWriteback;
    const isIdempotent = Boolean(result.idempotent || (prev && prev.stageHash === wb.stageHash && prev.targetShotId === wb.targetShotId));
    if (!isIdempotent) {
      state.scene.lastWriteback = wb;
      state.scene.writebackHistory = [...(state.scene.writebackHistory || []).slice(-24), {
        stageHash: wb.stageHash,
        version: wb.version,
        targetShotId: wb.targetShotId,
        shotScale: wb.shotScale,
        cameraMovement: wb.cameraMovement,
        writtenAt: wb.writtenAt,
      }];
    }
    saveOffline();
    const linked = applyWritebackToCanvasNode(wb);
    state.lastWritebackStatus = isIdempotent
      ? `幂等未变更 (${wb.stageHash})`
      : `已回写 v${wb.version}${linked ? ' · 已同步画布节点' : ''}`;
    notify(`3D 导演台${state.lastWritebackStatus}`);
    renderWritebackBar();
    renderBadges();
  }

  function renderBadges() {
    const el = document.getElementById('dsBadges');
    if (!el || !state.scene) return;
    const wb = buildWritebackPreview(state.scene);
    const modeLabel = state.mode === 'server' ? '后端原子持久化' : '离线 localStorage';
    el.innerHTML =
      `<span class="ds-badge ds-badge-cyan">${escHtml(wb.focalMm)}mm · ${escHtml(wb.shotScale)}</span>` +
      `<span class="ds-badge ds-badge-violet">${escHtml(wb.cameraMovement)}</span>` +
      `<span class="ds-badge ${state.mode === 'server' ? 'ds-badge-emerald' : 'ds-badge-amber'}">${escHtml(modeLabel)}</span>`;
  }

  function renderWritebackBar() {
    const wb = buildWritebackPreview(state.scene);
    const sel = document.getElementById('dsTargetShot');
    if (sel) {
      const opts = getCanvasShotOptions();
      sel.innerHTML = opts.map((o) =>
        `<option value="${escHtml(o.id)}" ${o.id === state.scene.targetShotId ? 'selected' : ''}>${escHtml(o.label)}</option>`
      ).join('');
    }
    const textEl = document.getElementById('dsWritebackText');
    if (textEl) textEl.textContent = wb.promptAnchorText;
    const hashEl = document.getElementById('dsStageHash');
    if (hashEl) hashEl.textContent = `stageHash: ${wb.stageHash} · v${wb.version}`;
    const statusEl = document.getElementById('dsWritebackStatus');
    if (statusEl) statusEl.textContent = state.lastWritebackStatus;
  }

  function renderEntityList() {
    const list = document.getElementById('dsEntityList');
    if (!list || !state.scene) return;
    const typeTag = { character: '角色', prop: '道具', camera: '机位' };
    list.innerHTML = state.scene.entities.map((e) => {
      const active = e.id === state.selectedEntityId ? 'active' : '';
      const safeColor = sanitizeColor(e.color);
      return `<div class="ds-entity-item ${active}" data-ent-id="${escHtml(e.id)}">` +
        `<span style="display:flex;align-items:center;gap:6px;min-width:0;">` +
        `<span class="ds-entity-dot" style="background:${escHtml(safeColor)};"></span>` +
        `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(e.name)}</span></span>` +
        `<span style="font-size:10px;color:#94a3b8;">${escHtml(typeTag[e.type] || e.type)}</span></div>`;
    }).join('');
    list.querySelectorAll('.ds-entity-item').forEach((item) => {
      item.addEventListener('click', () => {
        state.selectedEntityId = item.dataset.entId;
        renderSidePanel();
        drawStage();
      });
    });
  }

  function renderInspector() {
    const wrap = document.getElementById('dsPropsWrap');
    if (!wrap || !state.scene) return;
    const ent = state.scene.entities.find((e) => e.id === state.selectedEntityId) || state.scene.entities[0];
    if (!ent) {
      wrap.innerHTML = '<div style="color:#94a3b8;font-size:11px;">请选择或添加实体</div>';
      return;
    }
    state.selectedEntityId = ent.id;
    const pose = interpolatePose(state.scene, ent.id, state.currentTime) || ent;
    const camExtra = ent.type === 'camera'
      ? `<label class="ds-field">FOV / 焦段 (${escHtml(fovToFocalMm(pose.fov || 45))}mm)` +
        `<div class="ds-field-row"><input type="range" min="16" max="100" step="1" data-prop="fov" value="${escHtml(pose.fov || 45)}">` +
        `<input type="number" step="1" data-prop="fov" value="${escHtml(Math.round(pose.fov || 45))}"></div></label>` +
        `<label class="ds-field">俯仰 Pitch°<div class="ds-field-row"><input type="range" min="-60" max="60" step="1" data-prop="pitch" value="${escHtml(pose.pitch || 0)}">` +
        `<input type="number" step="1" data-prop="pitch" value="${escHtml(Math.round(pose.pitch || 0))}"></div></label>`
      : '';

    wrap.innerHTML =
      `<div class="ds-field-grid">` +
      `<label class="ds-field">X (左右)<div class="ds-field-row"><input type="range" min="-8" max="8" step="0.1" data-prop="x" value="${escHtml(pose.x)}">` +
      `<input type="number" step="0.1" data-prop="x" value="${escHtml(pose.x)}"></div></label>` +
      `<label class="ds-field">Z (前后)<div class="ds-field-row"><input type="range" min="-8" max="8" step="0.1" data-prop="z" value="${escHtml(pose.z)}">` +
      `<input type="number" step="0.1" data-prop="z" value="${escHtml(pose.z)}"></div></label>` +
      `<label class="ds-field">Y (高度)<div class="ds-field-row"><input type="range" min="0" max="6" step="0.1" data-prop="y" value="${escHtml(pose.y)}">` +
      `<input type="number" step="0.1" data-prop="y" value="${escHtml(pose.y)}"></div></label>` +
      `<label class="ds-field">Yaw (朝向°)<div class="ds-field-row"><input type="range" min="-180" max="180" step="1" data-prop="yaw" value="${escHtml(pose.yaw)}">` +
      `<input type="number" step="1" data-prop="yaw" value="${escHtml(Math.round(pose.yaw))}"></div></label>` +
      camExtra +
      `</div>`;

    wrap.querySelectorAll('[data-prop]').forEach((input) => {
      input.addEventListener('input', () => {
        const prop = input.dataset.prop;
        const val = Number(input.value);
        if (!Number.isFinite(val)) return;
        const targetEnt = state.scene.entities.find((e) => e.id === state.selectedEntityId);
        if (!targetEnt) return;
        targetEnt[prop] = prop === 'yaw' ? normAngle(val) : round2(val);
        if (prop === 'fov') targetEnt.focalMm = fovToFocalMm(val);
        // If a keyframe sits right at currentTime, update it live so sliders visibly move the pose
        const nearKf = (state.scene.keyframes || []).find((k) => k.entityId === targetEnt.id && Math.abs(k.t - state.currentTime) < 0.15);
        if (nearKf) {
          nearKf[prop] = targetEnt[prop];
        }
        // Sync paired range/number control
        wrap.querySelectorAll(`[data-prop="${prop}"]`).forEach((peer) => {
          if (peer !== input) peer.value = input.value;
        });
        saveOffline();
        renderBadges();
        renderWritebackBar();
        drawStage();
      });
      input.addEventListener('change', () => {
        persistScene({ action: 'updateEntity', entityId: state.selectedEntityId, patch: { [input.dataset.prop]: Number(input.value) } });
      });
    });
  }

  function renderKeyframes() {
    const tSlider = document.getElementById('dsTimeSlider');
    const tLabel = document.getElementById('dsTimeLabel');
    const dur = state.scene.durationSec || DEFAULT_DURATION;
    if (tSlider) { tSlider.max = String(dur); tSlider.value = String(round2(state.currentTime)); }
    if (tLabel) tLabel.textContent = `${round2(state.currentTime).toFixed(1)}s / ${dur}s`;

    const list = document.getElementById('dsKfList');
    if (!list) return;
    const kfs = sortKfs((state.scene.keyframes || []).filter((k) => k.entityId === state.selectedEntityId));
    if (kfs.length === 0) {
      list.innerHTML = '<span style="color:#64748b;font-size:11px;">当前实体暂无关键帧</span>';
      return;
    }
    list.innerHTML = kfs.map((k) => {
      const tNum = Number.isFinite(Number(k.t)) ? Number(k.t) : 0;
      return `<span class="ds-kf-chip" data-kf-t="${escHtml(tNum)}" title="点击跳转至 ${escHtml(tNum)}s (${escHtml(k.easing)})">` +
        `<span>${escHtml(tNum.toFixed(1))}s</span><span class="ds-kf-del" data-kf-del="${escHtml(k.id)}">×</span></span>`;
    }).join('');
    list.querySelectorAll('[data-kf-t]').forEach((chip) => {
      chip.addEventListener('click', (ev) => {
        if (ev.target && ev.target.dataset && ev.target.dataset.kfDel) return;
        state.currentTime = Number(chip.dataset.kfT) || 0;
        renderSidePanel();
        drawStage();
      });
    });
    list.querySelectorAll('[data-kf-del]').forEach((del) => {
      del.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const id = del.dataset.kfDel;
        state.scene.keyframes = (state.scene.keyframes || []).filter((k) => k.id !== id);
        saveOffline();
        renderSidePanel();
        renderBadges();
        renderWritebackBar();
        drawStage();
      });
    });
  }

  function renderSidePanel() {
    renderEntityList();
    renderInspector();
    renderKeyframes();
  }

  function drawLine3D(ctx, p1, p2, camPose, w, h, color, width, dash) {
    const a = project(p1, state.view, w, h, camPose);
    const b = project(p2, state.view, w, h, camPose);
    if (!a.visible || !b.visible) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = width || 1;
    if (dash) ctx.setLineDash(dash);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.restore();
  }

  function drawStage() {
    const canvas = state.canvas;
    if (!canvas || !state.scene) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(320, Math.round(rect.width || 720));
    const h = Math.max(260, Math.round(rect.height || 440));
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Background gradient
    const bg = ctx.createRadialGradient(w * 0.5, h * 0.42, 20, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
    bg.addColorStop(0, '#14223a');
    bg.addColorStop(1, '#080d17');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const camEntity = state.scene.entities.find((e) => e.id === state.scene.activeCameraId && e.type === 'camera') || state.scene.entities.find((e) => e.type === 'camera');
    const camPose = camEntity ? interpolatePose(state.scene, camEntity.id, state.currentTime) : null;

    // Ground grid
    for (let i = -GRID_EXTENT; i <= GRID_EXTENT; i += 2) {
      const major = i === 0;
      const col = major ? 'rgba(148,163,184,0.36)' : 'rgba(56,189,248,0.12)';
      drawLine3D(ctx, { x: i, y: 0, z: -GRID_EXTENT }, { x: i, y: 0, z: GRID_EXTENT }, camPose, w, h, col, major ? 1.5 : 1);
      drawLine3D(ctx, { x: -GRID_EXTENT, y: 0, z: i }, { x: GRID_EXTENT, y: 0, z: i }, camPose, w, h, col, major ? 1.5 : 1);
    }
    // Axis labels
    const axX = project({ x: GRID_EXTENT + 0.4, y: 0, z: 0 }, state.view, w, h, camPose);
    const axZ = project({ x: 0, y: 0, z: GRID_EXTENT + 0.4 }, state.view, w, h, camPose);
    ctx.font = '600 11px system-ui, sans-serif';
    if (axX.visible) { ctx.fillStyle = '#f87171'; ctx.fillText('+X 右', axX.x - 10, axX.y); }
    if (axZ.visible) { ctx.fillStyle = '#38bdf8'; ctx.fillText('+Z 前', axZ.x - 10, axZ.y); }

    // Motion trajectory curves for entities with keyframes
    const dur = state.scene.durationSec || DEFAULT_DURATION;
    state.scene.entities.forEach((ent) => {
      const kfs = sortKfs((state.scene.keyframes || []).filter((k) => k.entityId === ent.id));
      if (kfs.length < 2) return;
      ctx.save();
      ctx.strokeStyle = ent.color;
      ctx.globalAlpha = 0.55;
      ctx.lineWidth = ent.id === state.selectedEntityId ? 2.4 : 1.5;
      ctx.beginPath();
      let started = false;
      for (let s = 0; s <= 28; s += 1) {
        const pose = interpolatePose(state.scene, ent.id, (dur * s) / 28);
        const p = project({ x: pose.x, y: ent.type === 'camera' ? pose.y : pose.y + 0.08, z: pose.z }, state.view, w, h, camPose);
        if (!p.visible) continue;
        if (!started) { ctx.moveTo(p.x, p.y); started = true; } else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
      ctx.restore();
      // Keyframe dots
      kfs.forEach((k) => {
        const p = project({ x: k.x, y: ent.type === 'camera' ? k.y : k.y + 0.08, z: k.z }, state.view, w, h, camPose);
        if (!p.visible) return;
        ctx.fillStyle = '#0f172a';
        ctx.strokeStyle = ent.color;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      });
    });

    // Depth-sort entities back-to-front
    const posed = state.scene.entities
      .filter((e) => !(state.view.mode === 'camera' && camPose && e.id === camPose.id))
      .map((e) => {
        const pose = interpolatePose(state.scene, e.id, state.currentTime);
        const proj = project(pose, state.view, w, h, camPose);
        return { ent: e, pose, depth: proj.depth, base: proj };
      })
      .sort((a, b) => b.depth - a.depth);

    posed.forEach(({ ent, pose, base }) => {
      if (!base.visible) return;
      const selected = ent.id === state.selectedEntityId;
      if (ent.type === 'character') {
        const top = project({ x: pose.x, y: (pose.y || 0) + (pose.height || 1.75), z: pose.z }, state.view, w, h, camPose);
        const rad = Math.max(8, Math.min(24, Math.abs(base.y - top.y) * 0.24 || 12));
        // Floor shadow ring
        ctx.save();
        ctx.strokeStyle = selected ? '#fde047' : ent.color;
        ctx.lineWidth = selected ? 2.6 : 1.5;
        ctx.fillStyle = ent.color + '28';
        ctx.beginPath();
        ctx.ellipse(base.x, base.y, rad * 1.15, rad * 0.55, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        // Body cylinder bar
        ctx.strokeStyle = ent.color;
        ctx.lineWidth = rad * 0.9;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(base.x, base.y - 2);
        ctx.lineTo(top.x, top.y + rad * 0.45);
        ctx.stroke();
        // Head sphere
        ctx.fillStyle = ent.color;
        ctx.beginPath();
        ctx.arc(top.x, top.y, Math.max(5, rad * 0.52), 0, Math.PI * 2);
        ctx.fill();
        // Facing yaw arrow
        const yawRad = ((pose.yaw || 0) * Math.PI) / 180;
        const tip = { x: pose.x + Math.sin(yawRad) * 0.95, y: pose.y + 0.08, z: pose.z + Math.cos(yawRad) * 0.95 };
        drawLine3D(ctx, { x: pose.x, y: pose.y + 0.08, z: pose.z }, tip, camPose, w, h, '#fde047', 2.2);
        // Label
        ctx.font = '600 11px system-ui, sans-serif';
        ctx.fillStyle = '#f8fafc';
        ctx.textAlign = 'center';
        ctx.fillText(ent.name, top.x, top.y - 10);
        ctx.restore();
      } else if (ent.type === 'prop') {
        const top = project({ x: pose.x, y: (pose.y || 0) + (pose.height || 0.85), z: pose.z }, state.view, w, h, camPose);
        const s = 0.55;
        const corners = [
          { x: pose.x - s, y: pose.y, z: pose.z - s * 0.6 },
          { x: pose.x + s, y: pose.y, z: pose.z - s * 0.6 },
          { x: pose.x + s, y: pose.y, z: pose.z + s * 0.6 },
          { x: pose.x - s, y: pose.y, z: pose.z + s * 0.6 },
        ];
        const col = selected ? '#fde047' : ent.color;
        for (let i = 0; i < 4; i += 1) {
          const a = corners[i], b = corners[(i + 1) % 4];
          drawLine3D(ctx, a, b, camPose, w, h, col, 1.7);
          drawLine3D(ctx, { x: a.x, y: pose.height || 0.85, z: a.z }, { x: b.x, y: pose.height || 0.85, z: b.z }, camPose, w, h, col, 1.7);
          drawLine3D(ctx, a, { x: a.x, y: pose.height || 0.85, z: a.z }, camPose, w, h, col, 1.2);
        }
        ctx.font = '600 10.5px system-ui, sans-serif';
        ctx.fillStyle = '#fde68a';
        ctx.textAlign = 'center';
        ctx.fillText(ent.name, top.x, top.y + 22);
      } else if (ent.type === 'camera') {
        const t = pose.target || { x: 0, y: 1.1, z: 0 };
        drawLine3D(ctx, pose, t, camPose, w, h, 'rgba(167,139,250,0.65)', 1.5, [5, 4]);
        // Frustum cone corners near target distance
        const fx = t.x - pose.x, fy = t.y - pose.y, fz = t.z - pose.z;
        const fl = Math.hypot(fx, fy, fz) || 1;
        const d = Math.min(2.2, fl * 0.5);
        const dir = { x: fx / fl, y: fy / fl, z: fz / fl };
        const half = Math.tan((clamp(pose.fov || 45, 16, 100) * Math.PI) / 360) * d * 0.7;
        const rl = Math.hypot(-dir.z, dir.x) || 1;
        const rx = -dir.z / rl, rz = dir.x / rl;
        const center = { x: pose.x + dir.x * d, y: pose.y + dir.y * d, z: pose.z + dir.z * d };
        const fc = [
          { x: center.x - rx * half, y: center.y + half * 0.65, z: center.z - rz * half },
          { x: center.x + rx * half, y: center.y + half * 0.65, z: center.z + rz * half },
          { x: center.x + rx * half, y: center.y - half * 0.65, z: center.z + rz * half },
          { x: center.x - rx * half, y: center.y - half * 0.65, z: center.z - rz * half },
        ];
        const col = selected ? '#fde047' : '#a78bfa';
        for (let i = 0; i < 4; i += 1) {
          drawLine3D(ctx, pose, fc[i], camPose, w, h, col, 1.4);
          drawLine3D(ctx, fc[i], fc[(i + 1) % 4], camPose, w, h, col, 1.2);
        }
        ctx.fillStyle = selected ? '#fde047' : '#a78bfa';
        ctx.beginPath();
        ctx.arc(base.x, base.y, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = '700 10.5px system-ui, sans-serif';
        ctx.fillStyle = '#ddd6fe';
        ctx.textAlign = 'center';
        ctx.fillText(`${ent.name} (${fovToFocalMm(pose.fov || 45)}mm)`, base.x, base.y + 20);
      }
    });

    // Camera HUD readout
    const hudLeft = document.getElementById('dsHudLeft');
    const hudRight = document.getElementById('dsHudRight');
    const wb = buildWritebackPreview(state.scene);
    const viewName = { perspective: '自由透视', top: '俯视平面', side: '侧视立面', camera: '机位取景器' }[state.view.mode] || state.view.mode;
    if (hudLeft) hudLeft.textContent = `${viewName} · t=${state.currentTime.toFixed(1)}s · 景别 ${wb.shotScale} · ${wb.cameraMovement}`;
    if (hudRight) hudRight.textContent = `${state.scene.entities.length} 实体 · ${state.scene.keyframes.length} 关键帧`;
  }

  function stepPlayback(ts) {
    if (!state.playing) return;
    if (!state.lastFrameTs) state.lastFrameTs = ts;
    const dt = (ts - state.lastFrameTs) / 1000;
    state.lastFrameTs = ts;
    const dur = state.scene.durationSec || DEFAULT_DURATION;
    state.currentTime += dt;
    if (state.currentTime > dur) state.currentTime = 0;
    renderKeyframes();
    renderInspector();
    drawStage();
    state.rafId = requestAnimationFrame(stepPlayback);
  }

  function togglePlay() {
    state.playing = !state.playing;
    const btn = document.getElementById('dsBtnPlay');
    if (btn) btn.textContent = state.playing ? '⏸ 暂停' : '▶ 播放';
    if (state.playing) {
      state.lastFrameTs = 0;
      state.rafId = requestAnimationFrame(stepPlayback);
    } else if (state.rafId) {
      cancelAnimationFrame(state.rafId);
      state.rafId = 0;
    }
  }

  function buildModalContent() {
    const body = document.getElementById('directorStageBody');
    if (!body) return;
    body.innerHTML =
      `<div class="ds-topbar">` +
      `  <div class="ds-view-pills" id="dsViewPills">` +
      `    <button class="ds-view-btn active" data-view="perspective" type="button">透视</button>` +
      `    <button class="ds-view-btn" data-view="top" type="button">俯视</button>` +
      `    <button class="ds-view-btn" data-view="side" type="button">侧视</button>` +
      `    <button class="ds-view-btn" data-view="camera" type="button">机位</button>` +
      `  </div>` +
      `  <div class="ds-badges" id="dsBadges"></div>` +
      `</div>` +
      `<div class="ds-main-grid">` +
      `  <div class="ds-canvas-wrap">` +
      `    <canvas class="ds-canvas" id="dsCanvas"></canvas>` +
      `    <div class="ds-canvas-hud"><span class="ds-hud-chip" id="dsHudLeft">自由透视</span><span class="ds-hud-chip" id="dsHudRight"></span></div>` +
      `    <div class="ds-canvas-hint">俯视拖拽实体改站位坐标 · 拖拽旋转视角 · Shift+拖拽平移 · 滚轮缩放</div>` +
      `  </div>` +
      `  <aside class="ds-side-panel">` +
      `    <section class="ds-card">` +
      `      <div class="ds-card-title"><span>摆场实体</span>` +
      `        <div class="ds-entity-actions">` +
      `          <button class="ds-mini-btn" id="dsAddChar" type="button">+ 角色</button>` +
      `          <button class="ds-mini-btn" id="dsAddProp" type="button">+ 道具</button>` +
      `          <button class="ds-mini-btn" id="dsAddCam" type="button">+ 机位</button>` +
      `          <button class="ds-mini-btn ds-mini-btn-danger" id="dsDelEnt" type="button">删除</button>` +
      `        </div>` +
      `      </div>` +
      `      <div class="ds-entity-list" id="dsEntityList"></div>` +
      `    </section>` +
      `    <section class="ds-card">` +
      `      <div class="ds-card-title"><span>位置 / 朝向 / 机位参数</span></div>` +
      `      <div id="dsPropsWrap"></div>` +
      `    </section>` +
      `    <section class="ds-card">` +
      `      <div class="ds-card-title"><span>走位关键帧时间轴</span><span id="dsTimeLabel" style="color:#c4b5fd;">0.0s / 12s</span></div>` +
      `      <div class="ds-timeline-row">` +
      `        <button class="ds-mini-btn" id="dsBtnPlay" type="button">▶ 播放</button>` +
      `        <input type="range" id="dsTimeSlider" min="0" max="12" step="0.1" value="0">` +
      `      </div>` +
      `      <div class="ds-timeline-row">` +
      `        <select id="dsEasingSelect" class="ds-writeback-select" style="flex:1;">` +
      `          <option value="easeInOut">easeInOut 缓入缓出</option>` +
      `          <option value="linear">linear 线性</option>` +
      `          <option value="easeOut">easeOut 缓出</option>` +
      `          <option value="easeIn">easeIn 缓入</option>` +
      `          <option value="hold">hold 保持</option>` +
      `        </select>` +
      `        <button class="ds-mini-btn" id="dsBtnAddKf" type="button">+ 添加关键帧</button>` +
      `      </div>` +
      `      <div class="ds-kf-list" id="dsKfList"></div>` +
      `    </section>` +
      `  </aside>` +
      `</div>` +
      `<div class="ds-writeback-bar">` +
      `  <div class="ds-writeback-preview">` +
      `    <div class="ds-writeback-meta">` +
      `      <span>目标分镜：<select id="dsTargetShot" class="ds-writeback-select"></select></span>` +
      `      <span id="dsStageHash" style="color:#6ee7b7;font-family:monospace;"></span>` +
      `      <span id="dsWritebackStatus">未回写</span>` +
      `    </div>` +
      `    <div class="ds-writeback-text" id="dsWritebackText"></div>` +
      `  </div>` +
      `  <div class="ds-writeback-actions">` +
      `    <button class="ds-btn-primary" id="btnStageWriteback" type="button">回写分镜</button>` +
      `    <button class="ds-mini-btn" id="dsBtnReset" type="button">重置场景</button>` +
      `  </div>` +
      `</div>`;

    state.canvas = document.getElementById('dsCanvas');
    bindModalEvents();
  }

  function bindModalEvents() {
    document.querySelectorAll('#dsViewPills .ds-view-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.view.mode = btn.dataset.view;
        document.querySelectorAll('#dsViewPills .ds-view-btn').forEach((b) => b.classList.toggle('active', b === btn));
        drawStage();
      });
    });

    const addEntity = (type) => {
      const count = state.scene.entities.filter((e) => e.type === type).length + 1;
      const ent = type === 'camera'
        ? { id: makeId('cam'), type: 'camera', name: `机位 CAM-${count}`, color: '#a78bfa', x: 2.5, y: 1.8, z: 5.2, yaw: 160, pitch: -10, fov: 42, focalMm: fovToFocalMm(42), height: 1.45, target: { x: 0, y: 1.1, z: 0 } }
        : type === 'prop'
          ? { id: makeId('prop'), type: 'prop', name: `道具锚点 ${count}`, color: '#fbbf24', x: round2((Math.random() - 0.5) * 4), y: 0, z: round2((Math.random() - 0.5) * 3), yaw: 0, height: 0.9 }
          : { id: makeId('char'), type: 'character', name: `角色 ${String.fromCharCode(64 + count)}`, color: '#34d399', x: round2((Math.random() - 0.5) * 4), y: 0, z: round2((Math.random() - 0.5) * 3), yaw: 0, height: 1.72 };
      state.scene.entities.push(ent);
      state.selectedEntityId = ent.id;
      persistScene({ action: 'addEntity', entity: ent });
      renderSidePanel();
      renderBadges();
      renderWritebackBar();
      drawStage();
    };

    document.getElementById('dsAddChar').addEventListener('click', () => addEntity('character'));
    document.getElementById('dsAddProp').addEventListener('click', () => addEntity('prop'));
    document.getElementById('dsAddCam').addEventListener('click', () => addEntity('camera'));
    document.getElementById('dsDelEnt').addEventListener('click', () => {
      if (!state.selectedEntityId || state.scene.entities.length <= 1) return;
      const delId = state.selectedEntityId;
      state.scene.entities = state.scene.entities.filter((e) => e.id !== delId);
      state.scene.keyframes = (state.scene.keyframes || []).filter((k) => k.entityId !== delId);
      if (state.scene.activeCameraId === delId) {
        const nextCam = state.scene.entities.find((e) => e.type === 'camera');
        state.scene.activeCameraId = nextCam ? nextCam.id : '';
      }
      state.selectedEntityId = state.scene.entities[0] ? state.scene.entities[0].id : '';
      persistScene({ action: 'removeEntity', entityId: delId });
      renderSidePanel();
      renderBadges();
      renderWritebackBar();
      drawStage();
    });

    document.getElementById('dsTimeSlider').addEventListener('input', (ev) => {
      state.currentTime = Number(ev.target.value) || 0;
      renderKeyframes();
      renderInspector();
      drawStage();
    });

    document.getElementById('dsBtnPlay').addEventListener('click', togglePlay);
    document.getElementById('dsBtnAddKf').addEventListener('click', () => {
      const ent = state.scene.entities.find((e) => e.id === state.selectedEntityId);
      if (!ent) return;
      const easing = document.getElementById('dsEasingSelect').value || 'easeInOut';
      const t = round2(state.currentTime);
      const kf = {
        id: makeId('kf'),
        entityId: ent.id,
        t,
        x: round2(ent.x),
        y: round2(ent.y),
        z: round2(ent.z),
        yaw: normAngle(ent.yaw),
        easing,
      };
      if (ent.type === 'camera') {
        kf.fov = round2(ent.fov || 45);
        kf.pitch = round2(ent.pitch || -8);
        kf.target = ent.target ? { ...ent.target } : { x: 0, y: 1.1, z: 0 };
      }
      const idx = (state.scene.keyframes || []).findIndex((item) => item.entityId === ent.id && Math.abs(item.t - t) < 0.05);
      if (idx >= 0) state.scene.keyframes[idx] = Object.assign(state.scene.keyframes[idx], kf, { id: state.scene.keyframes[idx].id });
      else state.scene.keyframes.push(kf);
      state.scene.keyframes = sortKfs(state.scene.keyframes);
      saveOffline();
      if (state.mode === 'server') {
        apiFetch('/api/director-stage/keyframes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ projectId: state.projectId, keyframe: kf, scene: state.scene }),
        }).catch(() => {});
      }
      notify(`已添加关键帧 ${ent.name} @ ${t.toFixed(1)}s`);
      renderSidePanel();
      renderBadges();
      renderWritebackBar();
      drawStage();
    });

    document.getElementById('dsTargetShot').addEventListener('change', (ev) => {
      state.scene.targetShotId = ev.target.value;
      state.scene.targetNodeId = ev.target.value;
      saveOffline();
      renderWritebackBar();
    });

    document.getElementById('btnStageWriteback').addEventListener('click', triggerWriteback);
    document.getElementById('dsBtnReset').addEventListener('click', () => {
      state.scene = createDefaultScene(state.projectId);
      state.selectedEntityId = 'char_a';
      state.currentTime = 0;
      state.lastWritebackStatus = '已重置';
      persistScene({ action: 'reset' });
      renderSidePanel();
      renderBadges();
      renderWritebackBar();
      drawStage();
    });

    // Canvas orbit/pan/zoom interactions
    const canvas = state.canvas;
    canvas.addEventListener('pointerdown', (ev) => {
      state.dragging = true;
      state.dragEntityId = '';
      if (state.view.mode === 'top' && !ev.shiftKey) {
        const rect = canvas.getBoundingClientRect();
        const mx = ev.clientX - rect.left;
        const my = ev.clientY - rect.top;
        const camEnt = state.scene.entities.find((e) => e.id === state.scene.activeCameraId && e.type === 'camera')
          || state.scene.entities.find((e) => e.type === 'camera');
        const camPose = camEnt ? interpolatePose(state.scene, camEnt.id, state.currentTime) : null;
        let best = null;
        let bestDist = 28;
        for (const ent of state.scene.entities) {
          const pose = interpolatePose(state.scene, ent.id, state.currentTime);
          const pt = project(pose, state.view, canvas.width, canvas.height, camPose);
          const d = Math.hypot(pt.x - mx, pt.y - my);
          if (d < bestDist) { bestDist = d; best = ent; }
        }
        if (best) {
          state.dragEntityId = best.id;
          state.selectedEntityId = best.id;
          state.dragOrigEntityX = best.x;
          state.dragOrigEntityZ = best.z;
        }
      }
      state.dragMode = state.dragEntityId ? 'entity' : (ev.shiftKey ? 'pan' : 'orbit');
      state.dragStartX = ev.clientX;
      state.dragStartY = ev.clientY;
      state.dragOrigYaw = state.view.orbitYaw;
      state.dragOrigPitch = state.view.orbitPitch;
      state.dragOrigPanX = state.view.panX;
      state.dragOrigPanY = state.view.panY;
      canvas.setPointerCapture(ev.pointerId);
    });
    canvas.addEventListener('pointermove', (ev) => {
      if (!state.dragging) return;
      const dx = ev.clientX - state.dragStartX;
      const dy = ev.clientY - state.dragStartY;
      if (state.dragMode === 'entity' && state.dragEntityId) {
        const ent = state.scene.entities.find((e) => e.id === state.dragEntityId);
        if (ent) {
          const scale = 34 * clamp(state.view.zoom || 1, 0.35, 3.5);
          ent.x = round2(clamp(state.dragOrigEntityX + dx / scale, -GRID_EXTENT, GRID_EXTENT));
          ent.z = round2(clamp(state.dragOrigEntityZ + dy / scale, -GRID_EXTENT, GRID_EXTENT));
          // keep keyframe at current time in sync so pose follows the drag
          const kf = (state.scene.keyframes || []).find((k) => k.entityId === ent.id
            && Math.abs(k.t - state.currentTime) < 0.05);
          if (kf) { kf.x = ent.x; kf.z = ent.z; }
          renderInspector();
          renderWritebackBar();
        }
      } else if (state.dragMode === 'pan' || state.view.mode === 'top' || state.view.mode === 'side') {
        state.view.panX = state.dragOrigPanX + dx;
        state.view.panY = state.dragOrigPanY + dy;
      } else {
        state.view.orbitYaw = state.dragOrigYaw + dx * 0.45;
        state.view.orbitPitch = clamp(state.dragOrigPitch + dy * 0.35, 6, 82);
      }
      drawStage();
    });
    const endDrag = () => {
      if (state.dragging && state.dragMode === 'entity' && state.dragEntityId) {
        const ent = state.scene.entities.find((e) => e.id === state.dragEntityId);
        persistScene({ action: 'updateEntity', entityId: state.dragEntityId,
          patch: ent ? { x: ent.x, z: ent.z } : {} });
        if (ent) notify(`站位已更新：${ent.name} (${ent.x}, ${ent.z})`);
        renderSidePanel();
      }
      state.dragging = false;
      state.dragEntityId = '';
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      const factor = ev.deltaY > 0 ? 0.92 : 1.09;
      state.view.zoom = clamp(state.view.zoom * factor, 0.4, 3.2);
      drawStage();
    }, { passive: false });
  }

  async function openModal() {
    const modal = document.getElementById('directorStageModal');
    if (!modal) return;
    await loadScene();
    buildModalContent();
    modal.classList.add('open');
    state.open = true;
    renderBadges();
    renderSidePanel();
    renderWritebackBar();
    requestAnimationFrame(drawStage);
  }

  function closeModal() {
    const modal = document.getElementById('directorStageModal');
    if (modal) modal.classList.remove('open');
    if (state.playing) togglePlay();
    state.open = false;
  }

  function init() {
    const btnOpen = document.getElementById('btnDirectorStage');
    const btnClose = document.getElementById('btnCloseDirectorStage');
    const modal = document.getElementById('directorStageModal');
    if (btnOpen) btnOpen.addEventListener('click', openModal);
    if (btnClose) btnClose.addEventListener('click', closeModal);
    if (modal) {
      modal.addEventListener('click', (ev) => {
        if (ev.target === modal) closeModal();
      });
    }
    window.addEventListener('resize', () => { if (state.open) drawStage(); });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
