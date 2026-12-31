/* ReelNode true 3D director stage (Three.js WebGL).
   Scene spec comes from /api/previs/stage3d (blocking table is the single
   staging truth); dragging actors writes back through the same API and
   updates the canvas node's blocking. Presets / walkTo / image-staging
   draft run through /api/previs/*; timeline plays walk+action+camera
   keyframes; camera-monitor view renders from the stage camera. */
(function () {
  'use strict';
  var pill = document.getElementById('previsPill');
  if (!pill) return;

  var panel = document.createElement('div');
  panel.id = 'stage3dPanel';
  panel.style.cssText = 'position:fixed;left:16px;top:64px;width:min(560px,94vw);max-height:86vh;overflow:auto;'
    + 'background:#11161d;border:1px solid rgba(56,189,248,.45);border-radius:12px;padding:14px;z-index:9998;'
    + 'color:#e8eef4;font-size:13px;display:none;box-shadow:0 12px 40px rgba(0,0,0,.5)';
  panel.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center">'
    + '<strong>3D 导演台 · 预演</strong><span>'
    + '<button id="stage3dOpen" class="btn" type="button">载入站位</button> '
    + '<button id="stage3dClose" class="btn" type="button">关闭</button></span></div>'
    + '<p style="color:#93a5b8;margin:8px 0">拖人偶改站位（松手回写站位表）；拖空白处旋转导演视角，滚轮缩放；'
    + '机位监看从站位机位取景。预设生成可编辑关键帧，时间轴播放走位/动作/运镜。</p>'
    + '<div id="stage3dCanvasWrap" style="position:relative;background:#0b0f14;border-radius:8px;overflow:hidden">'
    + '<canvas id="stage3dCanvas" width="528" height="640" style="width:100%;display:block;touch-action:none"></canvas></div>'
    + '<div style="display:flex;gap:6px;flex-wrap:wrap;margin:8px 0;align-items:center">'
    + '<button id="stage3dPlay" class="btn" type="button">播放</button>'
    + '<input id="stage3dTime" type="range" min="0" max="8" step="0.05" value="0" style="flex:1">'
    + '<span id="stage3dTimeLabel">0.0s</span>'
    + '<button id="stage3dView" class="btn" type="button">机位监看</button>'
    + '<button id="stage3dWalkMode" class="btn" type="button">点地走位</button></div>'
    + '<div style="display:flex;gap:6px;flex-wrap:wrap;margin:8px 0">'
    + '<select id="stage3dActor" style="max-width:130px"></select>'
    + '<select id="stage3dAction" style="max-width:150px"></select>'
    + '<button id="stage3dApplyAction" class="btn" type="button">动作预设</button>'
    + '<select id="stage3dCameraPreset" style="max-width:140px"></select>'
    + '<button id="stage3dApplyCamera" class="btn" type="button">运镜预设</button>'
    + '<select id="stage3dFormation" style="max-width:120px"></select>'
    + '<button id="stage3dApplyFormation" class="btn" type="button">队形</button></div>'
    + '<details style="margin:8px 0"><summary>识图搭景（参考图→站位草案，待确认不进生产门）</summary>'
    + '<textarea id="stage3dVision" rows="4" style="width:100%;margin-top:6px" placeholder="粘贴视觉模型输出的 objects JSON（先点「取提示词」）"></textarea>'
    + '<div style="display:flex;gap:6px;margin-top:6px">'
    + '<button id="stage3dVisionPrompt" class="btn" type="button">取提示词</button>'
    + '<button id="stage3dVisionDraft" class="btn" type="button">生成草案</button>'
    + '<button id="stage3dVisionConfirm" class="btn" type="button">确认草案</button></div></details>'
    + '<div id="stage3dStatus" style="color:#f5c86b;min-height:18px;white-space:pre-wrap"></div>';
  document.body.appendChild(panel);

  var S = {
    three: null, renderer: null, scene: null, directorCam: null, stageCam: null,
    spec: null, blocking: null, node: null, meshes: {}, labels: [],
    orbit: { yaw: -38, pitch: 26, dist: 11 },
    view: 'director', walkMode: false, playing: false, time: 0, duration: 8,
    walkKeyframes: [], actionKeyframes: [], cameraKeyframes: [],
    draft: null, raf: 0, lastTs: 0,
  };

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function setStatus(msg) { document.getElementById('stage3dStatus').textContent = msg || ''; }
  function backendBase() {
    if (typeof getSafeLocalBackendBase === 'function') {
      var b = getSafeLocalBackendBase({ silent: true });
      if (b) return b;
    }
    return location.protocol.indexOf('http') === 0 ? location.origin : '';
  }
  function postJson(pathname, body) {
    var base = backendBase();
    if (!base) return Promise.reject(new Error('未连接本地后端'));
    return fetch(base + pathname, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    }).then(function (r) {
      return r.json().then(function (j) {
        if (!r.ok || j.ok === false) throw new Error(j.message || j.error || ('HTTP ' + r.status));
        return j;
      });
    });
  }
  function currentBlocking() {
    if (typeof state === 'undefined' || !state || !Array.isArray(state.nodes)) return null;
    var selected = (typeof selectedIds !== 'undefined' && selectedIds && selectedIds.size)
      ? state.nodes.filter(function (n) { return selectedIds.has(n.id); }) : [];
    var pool = selected.concat(state.nodes);
    for (var i = 0; i < pool.length; i += 1) {
      var d = pool[i] && pool[i].data;
      if (d && d.blocking && Array.isArray(d.blocking.placements)) return { node: pool[i], blocking: d.blocking };
    }
    return null;
  }

  function loadThree() {
    if (S.three) return Promise.resolve(S.three);
    var base = backendBase();
    return import(base + '/vendor/three.module.js').then(function (mod) {
      S.three = mod;
      return mod;
    });
  }

  function buildScene(spec) {
    var THREE = S.three;
    var canvas = document.getElementById('stage3dCanvas');
    if (!S.renderer) {
      S.renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, preserveDrawingBuffer: true });
      S.renderer.setSize(canvas.width, canvas.height, false);
      S.renderer.shadowMap.enabled = true;
    }
    S.scene = new THREE.Scene();
    S.scene.background = new THREE.Color(0x1a222d);
    S.scene.fog = new THREE.Fog(0x1a222d, 16, 34);
    var hemi = new THREE.HemisphereLight(0xdfeaf5, 0x2a2f36, 1.15);
    S.scene.add(hemi);
    var sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(5, 9, 6);
    sun.castShadow = true;
    S.scene.add(sun);
    var ground = new THREE.Mesh(
      new THREE.PlaneGeometry(spec.ground.extentM * 2, spec.ground.extentM * 2),
      new THREE.MeshStandardMaterial({ color: 0x232b35, roughness: 0.95 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    ground.name = '__ground';
    S.scene.add(ground);
    var grid = new THREE.GridHelper(spec.ground.extentM * 2, spec.ground.extentM * 2, 0x3d4c5e, 0x2c3846);
    grid.position.y = 0.01;
    S.scene.add(grid);
    // backdrop wall on the north side so framing has depth
    var wall = new THREE.Mesh(
      new THREE.PlaneGeometry(spec.ground.extentM * 2, 5),
      new THREE.MeshStandardMaterial({ color: 0x2c3644, roughness: 1 }),
    );
    wall.position.set(0, 2.5, -spec.ground.extentM * 0.55);
    S.scene.add(wall);

    S.meshes = {};
    spec.props.concat(spec.entrances).forEach(function (prop) {
      var mesh = new THREE.Mesh(
        new THREE.BoxGeometry(prop.sizeM.w, prop.sizeM.h, prop.sizeM.d),
        new THREE.MeshStandardMaterial({ color: new THREE.Color(prop.color || '#8a97a8'), roughness: 0.8 }),
      );
      mesh.position.set(prop.position.x, prop.sizeM.h / 2, prop.position.z);
      mesh.castShadow = true; mesh.receiveShadow = true;
      mesh.userData = { kind: prop.kind, id: prop.id, name: prop.name };
      S.scene.add(mesh);
      S.meshes[prop.id] = mesh;
    });
    spec.actors.forEach(function (actor) { addActorMesh(actor); });
    // stage camera body + frustum helper
    var camBody = new THREE.Mesh(
      new THREE.BoxGeometry(0.34, 0.24, 0.5),
      new THREE.MeshStandardMaterial({ color: 0xa78bfa, roughness: 0.5 }),
    );
    camBody.position.set(spec.camera.position.x, spec.camera.position.y, spec.camera.position.z);
    camBody.userData = { kind: 'camera', id: spec.camera.id };
    S.scene.add(camBody);
    S.meshes.__camera = camBody;

    S.directorCam = new THREE.PerspectiveCamera(46, canvas.width / canvas.height, 0.1, 100);
    S.stageCam = new THREE.PerspectiveCamera(spec.camera.fovDeg, canvas.width / canvas.height, 0.1, 100);
    updateDirectorCam();
    applyTime(S.time);
    renderFrame();
  }

  function addActorMesh(actor) {
    var THREE = S.three;
    var group = new THREE.Group();
    var color = new THREE.Color(actor.color);
    var mat = new THREE.MeshStandardMaterial({ color: color, roughness: 0.55 });
    var dark = new THREE.MeshStandardMaterial({ color: color.clone().multiplyScalar(0.72), roughness: 0.65 });
    var h = actor.heightM;
    var torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.19, h * 0.34, 6, 14), mat);
    torso.position.y = h * 0.58;
    torso.castShadow = true;
    group.add(torso);
    var head = new THREE.Mesh(new THREE.SphereGeometry(0.145, 20, 16), mat);
    head.position.y = h - 0.15;
    head.castShadow = true;
    head.name = 'head';
    group.add(head);
    var nose = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.14, 10), dark);
    nose.rotation.x = Math.PI / 2;
    nose.position.set(0, h - 0.15, 0.17);
    group.add(nose);
    ['armL', 'armR'].forEach(function (name, i) {
      var arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.055, h * 0.30, 4, 10), dark);
      arm.position.set((i === 0 ? -1 : 1) * 0.27, h * 0.60, 0);
      arm.name = name;
      arm.castShadow = true;
      group.add(arm);
    });
    ['legL', 'legR'].forEach(function (name, i) {
      var leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.07, h * 0.34, 4, 10), dark);
      leg.position.set((i === 0 ? -1 : 1) * 0.11, h * 0.24, 0);
      leg.name = name;
      leg.castShadow = true;
      group.add(leg);
    });
    group.position.set(actor.position.x, 0, actor.position.z);
    group.rotation.y = (actor.facingDeg * Math.PI) / 180;
    group.userData = { kind: 'actor', id: actor.id, name: actor.name };
    group.traverse(function (obj) { obj.userData.actorId = actor.id; });
    S.scene.add(group);
    S.meshes[actor.id] = group;
    return group;
  }

  function updateDirectorCam() {
    if (!S.directorCam) return;
    var yaw = (S.orbit.yaw * Math.PI) / 180;
    var pitch = (S.orbit.pitch * Math.PI) / 180;
    var target = S.spec ? S.spec.camera.target : { x: 0, y: 1, z: 0 };
    S.directorCam.position.set(
      target.x + Math.sin(yaw) * Math.cos(pitch) * S.orbit.dist,
      target.y + Math.sin(pitch) * S.orbit.dist,
      target.z + Math.cos(yaw) * Math.cos(pitch) * S.orbit.dist,
    );
    S.directorCam.lookAt(target.x, target.y, target.z);
  }

  var smooth = function (t) { var x = Math.max(0, Math.min(1, t)); return x * x * (3 - 2 * x); };
  var lerp = function (a, b, t) { return a + (b - a) * t; };

  function sampleAt(time) {
    var out = {};
    if (!S.spec) return out;
    S.spec.actors.forEach(function (actor) {
      var x = actor.position.x; var z = actor.position.z;
      var facing = actor.facingDeg; var moving = false; var travelled = 0;
      S.walkKeyframes.forEach(function (w) {
        if (w.characterId !== actor.id && w.name !== actor.name) return;
        var total = Math.hypot(w.to.x - w.from.x, w.to.z - w.from.z);
        if (time <= w.t0) { x = w.from.x; z = w.from.z; }
        else if (time >= w.t1) { x = w.to.x; z = w.to.z; travelled += total; }
        else {
          var f = smooth((time - w.t0) / (w.t1 - w.t0));
          x = lerp(w.from.x, w.to.x, f); z = lerp(w.from.z, w.to.z, f);
          travelled += total * f;
          if (total > 0.05) { facing = Math.atan2(w.to.x - w.from.x, w.to.z - w.from.z) * 180 / Math.PI; moving = true; }
        }
      });
      var pose = { bob: 0, lean: 0, crouch: 0, armSwing: 0, legSwing: 0, headYaw: 0, gesture: 0 };
      var keys = S.actionKeyframes.filter(function (k) { return k.characterId === actor.id || k.name === actor.name; });
      if (keys.length) {
        if (time <= keys[0].t) pose = Object.assign({}, keys[0].pose);
        else if (time >= keys[keys.length - 1].t) pose = Object.assign({}, keys[keys.length - 1].pose);
        else {
          for (var j = 0; j < keys.length - 1; j += 1) {
            if (time >= keys[j].t && time <= keys[j + 1].t) {
              var f2 = smooth((time - keys[j].t) / Math.max(0.001, keys[j + 1].t - keys[j].t));
              Object.keys(pose).forEach(function (key) { pose[key] = lerp(keys[j].pose[key] || 0, keys[j + 1].pose[key] || 0, f2); });
              break;
            }
          }
        }
      }
      out[actor.id] = { x: x, z: z, facing: facing, moving: moving, pose: pose, gait: ((travelled / 0.72) % 1 + 1) % 1 };
    });
    var cam = null;
    if (S.cameraKeyframes.length) {
      var ck = S.cameraKeyframes;
      if (time <= ck[0].t) cam = ck[0];
      else if (time >= ck[ck.length - 1].t) cam = ck[ck.length - 1];
      else {
        for (var i = 0; i < ck.length - 1; i += 1) {
          if (time >= ck[i].t && time <= ck[i + 1].t) {
            var f3 = smooth((time - ck[i].t) / Math.max(0.001, ck[i + 1].t - ck[i].t));
            cam = {
              x: lerp(ck[i].x, ck[i + 1].x, f3), z: lerp(ck[i].z, ck[i + 1].z, f3),
              y: lerp(ck[i].y, ck[i + 1].y, f3),
              yawDeg: ck[i].yawDeg + (ck[i + 1].yawDeg - ck[i].yawDeg) * f3,
              fovDeg: lerp(ck[i].fovDeg, ck[i + 1].fovDeg, f3),
            };
            break;
          }
        }
      }
    }
    out.__camera = cam;
    return out;
  }

  function applyTime(time) {
    S.time = Math.max(0, Math.min(S.duration, time));
    document.getElementById('stage3dTime').value = S.time;
    document.getElementById('stage3dTimeLabel').textContent = S.time.toFixed(1) + 's';
    if (!S.spec || !S.scene) return;
    var sampled = sampleAt(S.time);
    S.spec.actors.forEach(function (actor) {
      var mesh = S.meshes[actor.id];
      var s = sampled[actor.id];
      if (!mesh || !s) return;
      mesh.position.x = s.x;
      mesh.position.z = s.z;
      mesh.position.y = (s.pose.bob || 0) - (s.pose.crouch || 0) * 0.55;
      mesh.rotation.y = (s.facing * Math.PI) / 180;
      mesh.rotation.x = ((s.pose.lean || 0) * Math.PI) / 180 * 0.7;
      var gait = s.moving ? Math.sin(s.gait * Math.PI * 2) : 0;
      mesh.traverse(function (obj) {
        if (obj.name === 'legL') obj.rotation.x = gait * 0.65 * (0.4 + (s.pose.legSwing || 0.6));
        if (obj.name === 'legR') obj.rotation.x = -gait * 0.65 * (0.4 + (s.pose.legSwing || 0.6));
        if (obj.name === 'armL') obj.rotation.x = -gait * 0.5 * (s.pose.armSwing || 0.4) - (s.pose.gesture || 0) * 0.9;
        if (obj.name === 'armR') obj.rotation.x = gait * 0.5 * (s.pose.armSwing || 0.4) - (s.pose.gesture || 0) * 1.2;
        if (obj.name === 'head') obj.rotation.y = ((s.pose.headYaw || 0) * Math.PI) / 180;
      });
    });
    var cam = sampled.__camera || {
      x: S.spec.camera.position.x, z: S.spec.camera.position.z,
      y: S.spec.camera.position.y, yawDeg: S.spec.camera.yawDeg, fovDeg: S.spec.camera.fovDeg,
    };
    if (S.meshes.__camera) {
      S.meshes.__camera.position.set(cam.x, cam.y, cam.z);
      S.meshes.__camera.rotation.y = (cam.yawDeg * Math.PI) / 180;
    }
    if (S.stageCam) {
      S.stageCam.position.set(cam.x, cam.y, cam.z);
      S.stageCam.fov = cam.fovDeg;
      var yawRad = (cam.yawDeg * Math.PI) / 180;
      S.stageCam.lookAt(cam.x + Math.sin(yawRad) * 5, 1.0, cam.z + Math.cos(yawRad) * 5);
      S.stageCam.updateProjectionMatrix();
    }
  }

  function renderFrame() {
    if (!S.renderer || !S.scene) return;
    S.renderer.render(S.scene, S.view === 'camera' ? S.stageCam : S.directorCam);
  }
  function loop(ts) {
    if (!S.playing) return;
    var dt = S.lastTs ? (ts - S.lastTs) / 1000 : 0;
    S.lastTs = ts;
    var next = S.time + dt;
    if (next >= S.duration) { next = S.duration; S.playing = false; document.getElementById('stage3dPlay').textContent = '播放'; }
    applyTime(next);
    renderFrame();
    if (S.playing) S.raf = requestAnimationFrame(loop);
  }

  function refreshActorSelect() {
    var sel = document.getElementById('stage3dActor');
    sel.innerHTML = (S.spec ? S.spec.actors : []).map(function (a) {
      return '<option value="' + esc(a.id) + '">' + esc(a.name) + '</option>';
    }).join('');
  }

  function loadStage(blocking, node) {
    setStatus('载入 3D 台…');
    return loadThree()
      .then(function () { return postJson('/api/previs/stage3d', { blocking: blocking, durationSec: S.duration }); })
      .then(function (data) {
        S.blocking = blocking; S.node = node || null; S.spec = data.stage3d;
        buildScene(S.spec);
        refreshActorSelect();
        setStatus('3D 台已载入：' + S.spec.actors.length + ' 人偶 / ' + S.spec.props.length + ' 锚物件。拖人偶回写站位表。');
      })
      .catch(function (err) { setStatus('载入失败：' + err.message); });
  }

  function loadPresets() {
    var base = backendBase();
    if (!base) return;
    fetch(base + '/api/previs/presets').then(function (r) { return r.json(); }).then(function (data) {
      document.getElementById('stage3dAction').innerHTML = data.actions.map(function (a) {
        return '<option value="' + esc(a.id) + '">' + esc(a.name) + '</option>';
      }).join('');
      document.getElementById('stage3dCameraPreset').innerHTML = data.cameras.map(function (c) {
        return '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>';
      }).join('');
      document.getElementById('stage3dFormation').innerHTML = data.formations.map(function (f) {
        return '<option value="' + esc(f.id) + '">' + esc(f.name) + '</option>';
      }).join('');
    }).catch(function () { /* presets optional until backend up */ });
  }

  function writebackEdits(edits) {
    return postJson('/api/previs/stage3d', { blocking: S.blocking, edits: edits })
      .then(function (data) {
        S.blocking = data.blocking;
        if (S.node && S.node.data) S.node.data.blocking = data.blocking;
        S.spec = data.stage3d;
        setStatus('站位已回写：' + edits.map(function (e) { return e.id + ' (' + e.x + ',' + e.z + ')'; }).join('；'));
        return data;
      });
  }

  /* pointer interaction: drag actor on ground / orbit / walkTo click */
  var canvas = document.getElementById('stage3dCanvas');
  var drag = null;
  function pointerNdc(ev) {
    var rect = canvas.getBoundingClientRect();
    return {
      x: ((ev.clientX - rect.left) / rect.width) * 2 - 1,
      y: -((ev.clientY - rect.top) / rect.height) * 2 + 1,
      px: ev.clientX, py: ev.clientY,
    };
  }
  function groundPoint(ev) {
    var THREE = S.three;
    var ndc = pointerNdc(ev);
    var ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), S.view === 'camera' ? S.stageCam : S.directorCam);
    var plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    var hit = new THREE.Vector3();
    return ray.ray.intersectPlane(plane, hit) ? hit : null;
  }
  canvas.addEventListener('pointerdown', function (ev) {
    if (!S.three || !S.scene) return;
    canvas.setPointerCapture(ev.pointerId);
    var ndc = pointerNdc(ev);
    if (S.walkMode) {
      var hit = groundPoint(ev);
      if (hit) {
        var actorId = document.getElementById('stage3dActor').value;
        postJson('/api/previs/apply-preset', {
          kind: 'walkto', blocking: S.blocking, characterId: actorId,
          to: { x: Math.round(hit.x * 100) / 100, z: Math.round(hit.z * 100) / 100 },
          startSec: S.time,
        }).then(function (data) {
          S.walkKeyframes = S.walkKeyframes.filter(function (w) { return w.characterId !== actorId; })
            .concat([data.walkKeyframe]);
          S.duration = Math.max(S.duration, data.endSec);
          document.getElementById('stage3dTime').max = S.duration;
          setStatus('走位：' + data.name + ' ' + data.distanceM + 'm / ' + data.speedMps + 'm/s = ' + data.durationSec + 's'
            + (data.running ? '（跑步）' : '') + '，步态按距离锁定不滑步');
          applyTime(S.time); renderFrame();
        }).catch(function (err) { setStatus('走位失败：' + err.message); });
      }
      return;
    }
    var ray = new S.three.Raycaster();
    ray.setFromCamera(new S.three.Vector2(ndc.x, ndc.y), S.view === 'camera' ? S.stageCam : S.directorCam);
    var hits = ray.intersectObjects(S.scene.children, true)
      .filter(function (h) { return h.object.userData && h.object.userData.actorId; });
    if (hits.length) {
      drag = { kind: 'actor', id: hits[0].object.userData.actorId, moved: false };
    } else {
      drag = { kind: 'orbit', px: ev.clientX, py: ev.clientY };
    }
  });
  canvas.addEventListener('pointermove', function (ev) {
    if (!drag) return;
    if (drag.kind === 'orbit') {
      S.orbit.yaw -= (ev.clientX - drag.px) * 0.35;
      S.orbit.pitch = Math.max(6, Math.min(72, S.orbit.pitch + (ev.clientY - drag.py) * 0.3));
      drag.px = ev.clientX; drag.py = ev.clientY;
      updateDirectorCam(); renderFrame();
    } else if (drag.kind === 'actor') {
      var hit = groundPoint(ev);
      var mesh = S.meshes[drag.id];
      if (hit && mesh) {
        mesh.position.x = Math.max(-12, Math.min(12, hit.x));
        mesh.position.z = Math.max(-12, Math.min(12, hit.z));
        drag.moved = true;
        drag.x = Math.round(mesh.position.x * 100) / 100;
        drag.z = Math.round(mesh.position.z * 100) / 100;
        renderFrame();
      }
    }
  });
  canvas.addEventListener('pointerup', function () {
    if (drag && drag.kind === 'actor' && drag.moved) {
      writebackEdits([{ id: drag.id, x: drag.x, z: drag.z }])
        .then(function () { applyTime(S.time); renderFrame(); })
        .catch(function (err) { setStatus('回写失败：' + err.message); });
    }
    drag = null;
  });
  canvas.addEventListener('wheel', function (ev) {
    ev.preventDefault();
    S.orbit.dist = Math.max(4, Math.min(22, S.orbit.dist + (ev.deltaY > 0 ? 0.8 : -0.8)));
    updateDirectorCam(); renderFrame();
  }, { passive: false });

  document.getElementById('stage3dOpen').addEventListener('click', function () {
    var found = currentBlocking();
    if (!found) { setStatus('当前画布无带站位表的节点：先选中带 blocking 的节点。'); return; }
    loadStage(found.blocking, found.node);
  });
  document.getElementById('stage3dClose').addEventListener('click', function () {
    panel.style.display = 'none';
  });
  document.getElementById('stage3dPlay').addEventListener('click', function () {
    S.playing = !S.playing;
    this.textContent = S.playing ? '暂停' : '播放';
    S.lastTs = 0;
    if (S.playing) {
      if (S.time >= S.duration) applyTime(0);
      S.raf = requestAnimationFrame(loop);
    }
  });
  document.getElementById('stage3dTime').addEventListener('input', function () {
    applyTime(Number(this.value)); renderFrame();
  });
  document.getElementById('stage3dView').addEventListener('click', function () {
    S.view = S.view === 'camera' ? 'director' : 'camera';
    this.textContent = S.view === 'camera' ? '导演视角' : '机位监看';
    renderFrame();
  });
  document.getElementById('stage3dWalkMode').addEventListener('click', function () {
    S.walkMode = !S.walkMode;
    this.textContent = S.walkMode ? '点地走位：开（点地面）' : '点地走位';
  });
  document.getElementById('stage3dApplyAction').addEventListener('click', function () {
    if (!S.blocking) { setStatus('先载入站位'); return; }
    postJson('/api/previs/apply-preset', {
      kind: 'action', blocking: S.blocking,
      presetId: document.getElementById('stage3dAction').value,
      characterId: document.getElementById('stage3dActor').value,
      startSec: S.time,
    }).then(function (data) {
      S.actionKeyframes = S.actionKeyframes.concat(data.actionKeyframes);
      S.duration = Math.max(S.duration, data.endSec);
      document.getElementById('stage3dTime').max = S.duration;
      setStatus('动作预设「' + data.preset.name + '」→ ' + data.actionKeyframes.length + ' 个可编辑关键帧');
      applyTime(S.time); renderFrame();
    }).catch(function (err) { setStatus('动作预设失败：' + err.message); });
  });
  document.getElementById('stage3dApplyCamera').addEventListener('click', function () {
    if (!S.blocking) { setStatus('先载入站位'); return; }
    postJson('/api/previs/apply-preset', {
      kind: 'camera', blocking: S.blocking,
      presetId: document.getElementById('stage3dCameraPreset').value,
      subjectId: document.getElementById('stage3dActor').value,
      startSec: S.time, durationSec: 6,
    }).then(function (data) {
      S.cameraKeyframes = data.cameraKeyframes;
      S.duration = Math.max(S.duration, S.time + 6);
      document.getElementById('stage3dTime').max = S.duration;
      setStatus('运镜预设「' + data.preset.name + '」→ ' + data.cameraKeyframes.length + ' 个机位关键帧'
        + (data.preset.id === 'cam_dolly_zoom' ? '（fov 反算 ' + data.cameraKeyframes[0].fovDeg + '→' + data.cameraKeyframes[data.cameraKeyframes.length - 1].fovDeg + '）' : ''));
      applyTime(S.time); renderFrame();
    }).catch(function (err) { setStatus('运镜预设失败：' + err.message); });
  });
  document.getElementById('stage3dApplyFormation').addEventListener('click', function () {
    if (!S.blocking) { setStatus('先载入站位'); return; }
    postJson('/api/previs/apply-preset', {
      kind: 'formation', blocking: S.blocking,
      presetId: document.getElementById('stage3dFormation').value,
      count: Math.max(4, S.spec ? S.spec.actors.length : 4),
    }).then(function (data) {
      S.blocking = data.blocking;
      if (S.node && S.node.data) S.node.data.blocking = data.blocking;
      return loadStage(S.blocking, S.node).then(function () {
        setStatus('队形「' + data.preset.name + '」' + data.count + ' 人已排布并回写站位表');
      });
    }).catch(function (err) { setStatus('队形失败：' + err.message); });
  });
  document.getElementById('stage3dVisionPrompt').addEventListener('click', function () {
    postJson('/api/previs/stage-draft', {
      cast: S.spec ? S.spec.actors.map(function (a) { return a.name; }) : [],
    }).then(function (data) {
      document.getElementById('stage3dVision').value = data.prompt;
      setStatus('提示词已填：把参考图（≤4张）+提示词交视觉模型，结果 JSON 粘回再点生成草案');
    }).catch(function (err) { setStatus('取提示词失败：' + err.message); });
  });
  document.getElementById('stage3dVisionDraft').addEventListener('click', function () {
    var text = document.getElementById('stage3dVision').value;
    postJson('/api/previs/stage-draft', {
      vision: text,
      segmentId: S.blocking ? S.blocking.segmentId : 'SEG1',
      sceneId: S.blocking ? S.blocking.sceneId : 'scene_draft',
    }).then(function (data) {
      S.draft = data;
      setStatus('草案已生成（待确认，不进生产门）：' + data.declaration);
      return loadStage(data.blocking, null);
    }).catch(function (err) { setStatus('草案失败：' + err.message); });
  });
  document.getElementById('stage3dVisionConfirm').addEventListener('click', function () {
    if (!S.draft) { setStatus('先生成草案'); return; }
    postJson('/api/previs/stage-draft/confirm', { draft: S.draft, confirmedBy: 'human' })
      .then(function (data) {
        S.blocking = data.blocking;
        if (S.node && S.node.data) S.node.data.blocking = data.blocking;
        S.draft = null;
        setStatus('草案已确认转正式站位表，可进生产门');
        return loadStage(S.blocking, S.node);
      })
      .catch(function (err) { setStatus('确认失败：' + err.message); });
  });

  pill.addEventListener('click', function () {
    var opening = panel.style.display === 'none';
    panel.style.display = opening ? 'block' : 'none';
    if (opening) {
      loadPresets();
      var found = currentBlocking();
      if (found && !S.spec) loadStage(found.blocking, found.node);
      else if (found && S.blocking !== found.blocking) loadStage(found.blocking, found.node);
    }
  });
  window.__reelnodeStage3d = S;
})();
