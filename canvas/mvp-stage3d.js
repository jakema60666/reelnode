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
    + '<canvas id="stage3dCanvas" width="528" height="640" style="width:100%;display:block;touch-action:none"></canvas>'
    + '<div id="stage3dDofBadge" style="position:absolute;right:8px;top:8px;padding:2px 8px;border-radius:6px;'
    + 'background:rgba(15,23,42,.78);color:#e8eef4;font-size:11px;pointer-events:none;display:none"></div></div>'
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
    + '<details style="margin:8px 0"><summary>GLTF 模型导入（绑定演员 / 道具，失败回退人偶）</summary>'
    + '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;align-items:center">'
    + '<select id="stage3dModelTarget" style="max-width:150px"></select>'
    + '<input id="stage3dModelUrl" type="text" placeholder=".glb / .gltf 模型 URL" style="flex:1;min-width:160px">'
    + '<input id="stage3dModelScale" type="number" min="0.01" max="50" step="0.1" value="1" title="缩放比例" style="width:66px">'
    + '<input id="stage3dModelYaw" type="number" min="-180" max="180" step="5" value="0" title="模型偏航角°" style="width:66px">'
    + '<button id="stage3dModelLoad" class="btn" type="button">载入模型</button>'
    + '<button id="stage3dModelClear" class="btn" type="button">清除</button></div>'
    + '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;align-items:center">'
    + '<label style="color:#93a5b8;font-size:12px">本地文件：</label>'
    + '<input id="stage3dModelFile" type="file" accept=".glb,.gltf,model/gltf-binary,model/gltf+json" style="font-size:12px;max-width:300px">'
    + '</div></details>'
    + '<details style="margin:8px 0"><summary>景深与全景背景（机位监看预览）</summary>'
    + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px;align-items:center">'
    + '<label style="display:flex;align-items:center;gap:4px"><input id="stage3dDofEnabled" type="checkbox"> 景深</label>'
    + '<label style="display:flex;align-items:center;gap:4px;font-size:12px;color:#93a5b8">对焦(m)'
    + '<input id="stage3dDofFocus" type="number" min="0.1" max="100" step="0.1" value="4" style="width:66px"></label>'
    + '<label style="display:flex;align-items:center;gap:4px;font-size:12px;color:#93a5b8">光圈(f/)'
    + '<input id="stage3dDofAperture" type="number" min="0.7" max="32" step="0.1" value="2.8" style="width:66px"></label>'
    + '<button id="stage3dDofApply" class="btn" type="button">应用景深</button></div>'
    + '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;align-items:center">'
    + '<input id="stage3dPanoramaUrl" type="text" placeholder="全景等距柱状图 URL" style="flex:1;min-width:180px">'
    + '<button id="stage3dPanoramaApply" class="btn" type="button">应用全景</button>'
    + '<button id="stage3dPanoramaClear" class="btn" type="button">清除全景</button></div></details>'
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
    gltfLoader: null, gltfLoaderPromise: null, modelTokens: {}, objectUrls: {},
    dof: { enabled: false, focusDistanceM: 4, aperture: 2.8 },
    panoramaUrl: '', panoramaMesh: null, panoramaToken: 0, wallMesh: null,
    projectRevision: null, projectRevisionId: null, serverProject: null,
    conflict: false, conflictProjectId: null, saveChain: Promise.resolve(),
    clientId: 'stage3d-' + Math.random().toString(36).slice(2, 10),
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

  function loadGltfLoader() {
    if (S.gltfLoader) return Promise.resolve(S.gltfLoader);
    if (S.gltfLoaderPromise) return S.gltfLoaderPromise;
    S.gltfLoaderPromise = import('/vendor/three/addons/loaders/GLTFLoader.js').then(function (mod) {
      var Loader = mod && (mod.GLTFLoader || mod.default);
      if (!Loader) throw new Error('GLTFLoader 导出缺失');
      S.gltfLoader = new Loader();
      return S.gltfLoader;
    }).catch(function (err) {
      S.gltfLoaderPromise = null;
      throw err;
    });
    return S.gltfLoaderPromise;
  }

  function validateModelUrlClient(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    if (/[\u0000-\u001f\u007f]/.test(s)) throw new Error('模型 URL 包含非法控制字符');
    var lower = s.toLowerCase();
    if (lower.indexOf('blob:') === 0) return s;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s) && lower.indexOf('http://') !== 0 && lower.indexOf('https://') !== 0) {
      throw new Error('模型 URL 协议不支持（仅允许 http/https/blob/相对路径）');
    }
    var cleanPath = lower.split(/[?#]/)[0];
    if (!/\.glb$/.test(cleanPath) && !/\.gltf$/.test(cleanPath)) {
      throw new Error('模型仅支持 .glb 或 .gltf 格式');
    }
    return s;
  }

  function validatePanoramaUrlClient(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    if (/[\u0000-\u001f\u007f]/.test(s)) throw new Error('全景 URL 包含非法控制字符');
    var lower = s.toLowerCase();
    if (lower.indexOf('blob:') === 0) return s;
    if (lower.indexOf('data:') === 0) {
      if (/^data:image\/(?:png|jpe?g|webp|gif|avif|bmp);/i.test(s)) return s;
      throw new Error('全景 data URL 仅支持常见位图格式（png/jpg/webp/gif/avif/bmp）');
    }
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s) && lower.indexOf('http://') !== 0 && lower.indexOf('https://') !== 0) {
      throw new Error('全景 URL 协议不支持（仅允许 http/https/blob/data 位图/相对路径）');
    }
    return s;
  }

  function validateDofClient(enabled, focusRaw, apertureRaw) {
    if (typeof enabled !== 'boolean') throw new Error('景深开关必须是布尔值');
    var focusDistanceM = Number(focusRaw);
    if (focusRaw === '' || focusRaw == null || !Number.isFinite(focusDistanceM) || focusDistanceM < 0.1 || focusDistanceM > 100) {
      throw new Error('对焦距离必须在 0.1~100m 之间');
    }
    var aperture = Number(apertureRaw);
    if (apertureRaw === '' || apertureRaw == null || !Number.isFinite(aperture) || aperture < 0.7 || aperture > 32) {
      throw new Error('光圈值必须在 0.7~32（f-stop）之间');
    }
    return {
      enabled: enabled,
      focusDistanceM: Math.round(focusDistanceM * 100) / 100,
      aperture: Math.round(aperture * 100) / 100,
    };
  }

  function calcDofBlur(depth, dof) {
    if (!dof || !dof.enabled) return 0;
    var delta = Math.abs(depth - dof.focusDistanceM);
    var raw = (delta / Math.max(dof.focusDistanceM, 0.5)) * (4.0 / Math.max(dof.aperture, 0.7));
    return Math.max(0, Math.min(1, raw - 0.08));
  }

  function disposeObject3d(obj) {
    if (!obj) return;
    obj.traverse(function (node) {
      if (node.geometry && typeof node.geometry.dispose === 'function') node.geometry.dispose();
      if (node.material) {
        var mats = Array.isArray(node.material) ? node.material : [node.material];
        mats.forEach(function (m) {
          if (!m) return;
          if (m.map && typeof m.map.dispose === 'function') m.map.dispose();
          if (typeof m.dispose === 'function') m.dispose();
        });
      }
    });
  }

  function setFallbackVisibility(group, visible) {
    if (!group) return;
    group.children.forEach(function (child) {
      if (child.name === '__gltfModel') return;
      child.visible = visible;
    });
  }

  function removeGltfChild(group) {
    if (!group) return;
    var prev = group.getObjectByName('__gltfModel');
    if (prev) {
      group.remove(prev);
      disposeObject3d(prev);
    }
    setFallbackVisibility(group, true);
  }

  function revokeTargetObjectUrl(targetId) {
    if (S.objectUrls[targetId]) {
      try { URL.revokeObjectURL(S.objectUrls[targetId]); } catch (_e) { /* ignore */ }
      delete S.objectUrls[targetId];
    }
  }

  function findSpecEntity(targetId) {
    if (!S.spec) return null;
    for (var i = 0; i < S.spec.actors.length; i += 1) {
      if (S.spec.actors[i].id === targetId) return { kind: 'actor', item: S.spec.actors[i] };
    }
    for (var j = 0; j < S.spec.props.length; j += 1) {
      if (S.spec.props[j].id === targetId) return { kind: 'prop', item: S.spec.props[j] };
    }
    return null;
  }

  function attachGltfModel(kind, targetId, url, scale, yawDeg, opts) {
    var options = opts || {};
    var group = S.meshes[targetId];
    if (!group || !S.three) return Promise.resolve(false);
    var token = (S.modelTokens[targetId] || 0) + 1;
    S.modelTokens[targetId] = token;
    var cleanUrl;
    try {
      cleanUrl = validateModelUrlClient(url);
    } catch (err) {
      removeGltfChild(group);
      setStatus('GLTF 模型校验失败（已回退人偶/方块）：' + targetId + ' — ' + err.message);
      renderFrame();
      return Promise.resolve(false);
    }
    if (!cleanUrl) {
      removeGltfChild(group);
      renderFrame();
      if (!options.silent) setStatus('已清除模型，恢复默认人偶/方块：' + targetId);
      return Promise.resolve(true);
    }
    var modelScale = Number(scale);
    if (!Number.isFinite(modelScale) || modelScale < 0.01 || modelScale > 50) {
      removeGltfChild(group);
      setStatus('GLTF 缩放参数非法（0.01~50），已回退默认：' + targetId);
      renderFrame();
      return Promise.resolve(false);
    }
    var modelYaw = Number(yawDeg || 0);
    if (!Number.isFinite(modelYaw)) {
      removeGltfChild(group);
      setStatus('GLTF 偏航角非法，已回退默认：' + targetId);
      renderFrame();
      return Promise.resolve(false);
    }
    return loadGltfLoader().then(function (loader) {
      return new Promise(function (resolve, reject) {
        loader.load(cleanUrl, resolve, undefined, reject);
      });
    }).then(function (gltf) {
      if (S.modelTokens[targetId] !== token) {
        if (gltf && gltf.scene) disposeObject3d(gltf.scene);
        return false;
      }
      var root = gltf && (gltf.scene || (gltf.scenes && gltf.scenes[0]));
      if (!root) throw new Error('GLTF 文件缺少 scene');
      removeGltfChild(group);
      var holder = new S.three.Group();
      holder.name = '__gltfModel';
      holder.scale.setScalar(modelScale);
      holder.rotation.y = (modelYaw * Math.PI) / 180;
      root.traverse(function (obj) {
        if (kind === 'actor') obj.userData.actorId = targetId;
        if (obj.isMesh) { obj.castShadow = true; obj.receiveShadow = true; }
      });
      holder.add(root);
      group.add(holder);
      setFallbackVisibility(group, false);
      applyDofVisuals();
      renderFrame();
      if (!options.silent) setStatus('GLTF 模型已载入：' + targetId + '（缩放 ' + modelScale + '，偏航 ' + modelYaw + '°）');
      return true;
    }).catch(function (err) {
      if (S.modelTokens[targetId] !== token) return false;
      removeGltfChild(group);
      applyDofVisuals();
      renderFrame();
      var reason = err && err.message ? err.message : String(err);
      setStatus('GLTF 模型加载失败（已回退人偶/方块）：' + targetId + ' — ' + reason);
      return false;
    });
  }

  function restoreMaterialOrig(mat) {
    var orig = mat && mat.userData && mat.userData.__stage3dOrig;
    if (!orig) return;
    if (mat.color && orig.color) mat.color.copy(orig.color);
    if (mat.opacity !== orig.opacity) mat.opacity = orig.opacity;
    if (mat.transparent !== orig.transparent) {
      mat.transparent = orig.transparent;
      mat.needsUpdate = true;
    }
    if (mat.depthWrite !== orig.depthWrite) mat.depthWrite = orig.depthWrite;
  }

  function applyDofVisuals() {
    if (!S.scene || !S.spec) return;
    var badge = document.getElementById('stage3dDofBadge');
    var active = S.view === 'camera' && S.dof && S.dof.enabled && S.stageCam;
    if (badge) {
      if (active) {
        badge.textContent = '景深预览 · 对焦 ' + S.dof.focusDistanceM.toFixed(1) + 'm · f/' + S.dof.aperture.toFixed(1);
        badge.style.display = 'block';
      } else {
        badge.style.display = 'none';
      }
    }
    var camPos = active ? S.stageCam.position : null;
    var items = S.spec.actors.concat(S.spec.props).concat(S.spec.entrances);
    items.forEach(function (item) {
      var group = S.meshes[item.id];
      if (!group) return;
      var blur = 0;
      if (active && camPos) {
        var dist = Math.hypot(
          group.position.x - camPos.x,
          group.position.y + 1.0 - camPos.y,
          group.position.z - camPos.z,
        );
        blur = calcDofBlur(dist, S.dof);
      }
      group.traverse(function (obj) {
        if (!obj.isMesh || !obj.material) return;
        var mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach(function (mat) {
          if (!mat) return;
          if (!mat.userData) mat.userData = {};
          if (!mat.userData.__stage3dOrig) {
            mat.userData.__stage3dOrig = {
              color: mat.color ? mat.color.clone() : null,
              opacity: typeof mat.opacity === 'number' ? mat.opacity : 1,
              transparent: Boolean(mat.transparent),
              depthWrite: mat.depthWrite !== false,
            };
          }
          if (!active || blur <= 0.02) {
            restoreMaterialOrig(mat);
            return;
          }
          var orig = mat.userData.__stage3dOrig;
          var nextOpacity = Math.max(0.28, orig.opacity * (1 - blur * 0.58));
          var nextTransparent = nextOpacity < 0.99 || orig.transparent;
          mat.opacity = nextOpacity;
          if (mat.transparent !== nextTransparent) {
            mat.transparent = nextTransparent;
            mat.needsUpdate = true;
          }
          mat.depthWrite = blur < 0.35;
          if (mat.color && orig.color) {
            var luma = 0.299 * orig.color.r + 0.587 * orig.color.g + 0.114 * orig.color.b;
            var desat = blur * 0.65;
            mat.color.setRGB(
              orig.color.r + (luma - orig.color.r) * desat,
              orig.color.g + (luma - orig.color.g) * desat,
              orig.color.b + (luma - orig.color.b) * desat,
            );
          }
        });
      });
    });
  }

  function clearPanoramaMesh() {
    if (S.panoramaMesh && S.scene) {
      S.scene.remove(S.panoramaMesh);
      disposeObject3d(S.panoramaMesh);
    }
    S.panoramaMesh = null;
    if (S.scene && S.three) {
      S.scene.background = new S.three.Color(0x1a222d);
    }
    if (S.wallMesh) S.wallMesh.visible = true;
  }

  function applyPanorama(url, opts) {
    var options = opts || {};
    if (!S.scene || !S.three) return Promise.resolve(false);
    var token = (S.panoramaToken || 0) + 1;
    S.panoramaToken = token;
    var cleanUrl;
    try {
      cleanUrl = validatePanoramaUrlClient(url);
    } catch (err) {
      clearPanoramaMesh();
      renderFrame();
      setStatus('全景 URL 校验失败：' + err.message);
      return Promise.resolve(false);
    }
    S.panoramaUrl = cleanUrl;
    if (!cleanUrl) {
      clearPanoramaMesh();
      renderFrame();
      if (!options.silent) setStatus('全景背景已清除，恢复纯色背景');
      return Promise.resolve(true);
    }
    var loader = new S.three.TextureLoader();
    if (typeof loader.setCrossOrigin === 'function') loader.setCrossOrigin('anonymous');
    return new Promise(function (resolve, reject) {
      loader.load(cleanUrl, resolve, undefined, reject);
    }).then(function (tex) {
      if (S.panoramaToken !== token) {
        if (tex && typeof tex.dispose === 'function') tex.dispose();
        return false;
      }
      clearPanoramaMesh();
      if (S.three.SRGBColorSpace) tex.colorSpace = S.three.SRGBColorSpace;
      if (S.three.EquirectangularReflectionMapping !== undefined) {
        tex.mapping = S.three.EquirectangularReflectionMapping;
      }
      var sphere = new S.three.Mesh(
        new S.three.SphereGeometry(48, 48, 24),
        new S.three.MeshBasicMaterial({ map: tex, side: S.three.BackSide, depthWrite: false, fog: false }),
      );
      sphere.name = '__panoramaSphere';
      S.scene.add(sphere);
      S.panoramaMesh = sphere;
      if (S.wallMesh) S.wallMesh.visible = false;
      renderFrame();
      if (!options.silent) setStatus('全景背景已载入（服务端导出时以渐变+地平线近似）');
      return true;
    }).catch(function (err) {
      if (S.panoramaToken !== token) return false;
      clearPanoramaMesh();
      renderFrame();
      var reason = err && err.message ? err.message : String(err);
      setStatus('全景背景加载失败（已回退纯色背景）：' + reason);
      return false;
    });
  }

  function syncDofControls(dof) {
    var d = dof || { enabled: false, focusDistanceM: 4, aperture: 2.8 };
    S.dof = { enabled: Boolean(d.enabled), focusDistanceM: Number(d.focusDistanceM) || 4, aperture: Number(d.aperture) || 2.8 };
    var en = document.getElementById('stage3dDofEnabled');
    var fo = document.getElementById('stage3dDofFocus');
    var ap = document.getElementById('stage3dDofAperture');
    if (en) en.checked = S.dof.enabled;
    if (fo) fo.value = S.dof.focusDistanceM;
    if (ap) ap.value = S.dof.aperture;
  }

  function syncPanoramaInput(url) {
    var el = document.getElementById('stage3dPanoramaUrl');
    if (el) el.value = url || '';
  }

  function syncModelInputsForTarget(targetId) {
    var found = findSpecEntity(targetId);
    var urlEl = document.getElementById('stage3dModelUrl');
    var scaleEl = document.getElementById('stage3dModelScale');
    var yawEl = document.getElementById('stage3dModelYaw');
    if (!found) return;
    if (urlEl) urlEl.value = found.item.modelUrl || '';
    if (scaleEl) scaleEl.value = found.item.modelScale != null ? found.item.modelScale : 1;
    if (yawEl) yawEl.value = found.item.modelYawDeg != null ? found.item.modelYawDeg : 0;
  }

  function currentProjectId() {
    if (typeof getCurrentProjectId === 'function') {
      var id = getCurrentProjectId();
      if (id) return String(id);
    }
    if (typeof state !== 'undefined' && state && state.projectId) {
      return String(state.projectId).trim() || 'default';
    }
    return 'default';
  }
  function parseEtagRevision(etag) {
    if (typeof etag !== 'string' || !etag.trim()) return null;
    var m = /rev-(\d+)/i.exec(etag) || /(\d+)/.exec(etag);
    return m ? Number(m[1]) : null;
  }
  function syncProjectRevision(projectId) {
    var base = backendBase();
    if (!base) return Promise.resolve(null);
    var pid = encodeURIComponent(projectId || currentProjectId());
    var rawPid = projectId || currentProjectId();
    return fetch(base + '/api/projects/' + pid, { method: 'GET' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      var etagRev = parseEtagRevision(r.headers && typeof r.headers.get === 'function' ? r.headers.get('etag') : null);
      return r.json().then(function (proj) {
        var rev = etagRev !== null ? etagRev : (Number.isFinite(Number(proj && proj.revision)) ? Number(proj.revision) : 0);
        var cleanProj = proj && typeof proj === 'object' ? Object.assign({}, proj) : {};
        delete cleanProj.expectedRevision;
        S.serverProject = cleanProj;
        S.projectRevision = rev;
        S.projectRevisionId = rawPid;
        S.conflict = false;
        S.conflictProjectId = null;
        return rev;
      });
    });
  }
  function canvasSnapshotPayload(projectId) {
    var st = (typeof state !== 'undefined' && state && typeof state === 'object') ? state : {};
    var baseProj = (S.serverProject && S.projectRevisionId === projectId && typeof S.serverProject === 'object')
      ? Object.assign({}, S.serverProject)
      : {};
    delete baseProj.expectedRevision;
    var payload = Object.assign(baseProj, {
      id: projectId,
      nodes: Array.isArray(st.nodes) ? st.nodes : (Array.isArray(baseProj.nodes) ? baseProj.nodes : []),
      edges: Array.isArray(st.edges) ? st.edges : (Array.isArray(baseProj.edges) ? baseProj.edges : []),
      groups: Array.isArray(st.groups) ? st.groups : (Array.isArray(baseProj.groups) ? baseProj.groups : []),
      timelineOrder: Array.isArray(st.timelineOrder) ? st.timelineOrder : (Array.isArray(baseProj.timelineOrder) ? baseProj.timelineOrder : []),
    });
    if (st.viewport !== undefined) payload.viewport = st.viewport;
    if (st.snapToGrid !== undefined) payload.snapToGrid = Boolean(st.snapToGrid);
    if (Number.isFinite(Number(st.nextId))) payload.nextId = Number(st.nextId);
    return payload;
  }
  function saveCanvasToServer() {
    if (typeof saveLocal === 'function') {
      try { saveLocal(); } catch (_e) { /* ignore localStorage errors */ }
    }
    var base = backendBase();
    if (!base) return Promise.resolve(null);
    var run = function () {
      var projectId = currentProjectId();
      var ensureRev = (S.projectRevision === null || S.projectRevisionId !== projectId)
        ? syncProjectRevision(projectId)
        : Promise.resolve(S.projectRevision);
      return ensureRev.then(function () {
        if (S.conflict && S.conflictProjectId === projectId) {
          var cErr = new Error('画布版本冲突，请重新载入站位后再保存');
          cErr.status = 409;
          cErr.code = 'CANVAS_REVISION_CONFLICT';
          throw cErr;
        }
        var expectedRev = Number.isInteger(S.projectRevision) ? S.projectRevision : 0;
        var payload = canvasSnapshotPayload(projectId);
        payload.expectedRevision = expectedRev;
        return fetch(base + '/api/projects/' + encodeURIComponent(projectId), {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'X-Client-Id': S.clientId,
            'If-Match': '"rev-' + expectedRev + '"',
          },
          body: JSON.stringify(payload),
        }).then(function (r) {
          return r.json().then(function (j) {
            if (r.status === 409) {
              S.conflict = true;
              S.conflictProjectId = projectId;
              var conflictErr = new Error(
                '画布版本冲突（本地 rev ' + expectedRev + '，服务端 rev '
                + (j && j.currentRevision !== undefined ? j.currentRevision : '?')
                + '），未覆盖外部修改，请重新载入站位'
              );
              conflictErr.status = 409;
              conflictErr.code = 'CANVAS_REVISION_CONFLICT';
              conflictErr.currentRevision = j && j.currentRevision;
              throw conflictErr;
            }
            if (!r.ok || j.ok === false) {
              throw new Error((j && (j.message || j.error)) || ('HTTP ' + r.status));
            }
            var etagRev = parseEtagRevision(r.headers && typeof r.headers.get === 'function' ? r.headers.get('etag') : null);
            var nextRev = Number.isFinite(Number(j && j.revision)) ? Number(j.revision) : (etagRev !== null ? etagRev : expectedRev + 1);
            S.projectRevision = nextRev;
            S.projectRevisionId = projectId;
            S.conflict = false;
            S.conflictProjectId = null;
            var savedProj = Object.assign({}, payload, { revision: nextRev });
            delete savedProj.expectedRevision;
            S.serverProject = savedProj;
            return { ok: true, revision: nextRev, etag: (j && j.etag) || ('"rev-' + nextRev + '"') };
          });
        });
      });
    };
    var nextPromise = S.saveChain.then(run, run);
    S.saveChain = nextPromise.catch(function () { /* keep chain alive */ });
    return nextPromise;
  }

  function persistStageChange(edits, cameraEdit, sceneEdit) {
    if (!S.blocking) return Promise.resolve(null);
    return postJson('/api/previs/stage3d', {
      blocking: S.blocking,
      edits: Array.isArray(edits) ? edits : [],
      cameraEdit: cameraEdit || null,
      sceneEdit: sceneEdit && typeof sceneEdit === 'object' ? sceneEdit : null,
    }).then(function (data) {
      S.blocking = data.blocking;
      if (S.node && S.node.data) S.node.data.blocking = data.blocking;
      S.spec = data.stage3d;
      return saveCanvasToServer().then(function (saved) {
        if (saved) {
          data.saved = true;
          data.savedRevision = saved.revision;
          data.etag = saved.etag;
        }
        return data;
      });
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
    wall.name = '__backdropWall';
    S.scene.add(wall);
    S.wallMesh = wall;
    S.panoramaMesh = null;
    S.modelTokens = {};

    S.meshes = {};
    spec.props.concat(spec.entrances).forEach(function (prop) {
      var group = new THREE.Group();
      var mesh = new THREE.Mesh(
        new THREE.BoxGeometry(prop.sizeM.w, prop.sizeM.h, prop.sizeM.d),
        new THREE.MeshStandardMaterial({ color: new THREE.Color(prop.color || '#8a97a8'), roughness: 0.8 }),
      );
      mesh.position.set(0, prop.sizeM.h / 2, 0);
      mesh.castShadow = true; mesh.receiveShadow = true;
      group.add(mesh);
      group.position.set(prop.position.x, 0, prop.position.z);
      group.userData = { kind: prop.kind, id: prop.id, name: prop.name };
      S.scene.add(group);
      S.meshes[prop.id] = group;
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
    syncDofControls(spec.camera && spec.camera.dof);
    var panoUrl = spec.scene && spec.scene.panoramaUrl ? spec.scene.panoramaUrl : '';
    syncPanoramaInput(panoUrl);
    updateDirectorCam();
    applyTime(S.time);
    applyDofVisuals();
    renderFrame();
    if (panoUrl) applyPanorama(panoUrl, { silent: true });
    spec.actors.forEach(function (actor) {
      if (actor.modelUrl) attachGltfModel('actor', actor.id, actor.modelUrl, actor.modelScale, actor.modelYawDeg, { silent: true });
    });
    spec.props.forEach(function (prop) {
      if (prop.modelUrl) attachGltfModel('prop', prop.id, prop.modelUrl, prop.modelScale, prop.modelYawDeg, { silent: true });
    });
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
    if (S.view === 'camera' && S.dof && S.dof.enabled) applyDofVisuals();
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
    var modelSel = document.getElementById('stage3dModelTarget');
    if (modelSel) {
      var opts = [];
      (S.spec ? S.spec.actors : []).forEach(function (a) {
        opts.push('<option value="' + esc(a.id) + '">演员 · ' + esc(a.name) + '</option>');
      });
      (S.spec ? S.spec.props : []).forEach(function (p) {
        opts.push('<option value="' + esc(p.id) + '">道具 · ' + esc(p.name) + '</option>');
      });
      var prev = modelSel.value;
      modelSel.innerHTML = opts.join('');
      if (prev && findSpecEntity(prev)) modelSel.value = prev;
      syncModelInputsForTarget(modelSel.value);
    }
  }

  function loadStage(blocking, node) {
    setStatus('载入 3D 台…');
    return loadThree()
      .then(function () { return postJson('/api/previs/stage3d', { blocking: blocking, durationSec: S.duration }); })
      .then(function (data) {
        S.blocking = blocking; S.node = node || null; S.spec = data.stage3d;
        syncProjectRevision(currentProjectId()).catch(function () { /* optional until save */ });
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
    return persistStageChange(edits, null, null)
      .then(function (data) {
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
    applyDofVisuals();
    renderFrame();
  });
  document.getElementById('stage3dModelTarget').addEventListener('change', function () {
    syncModelInputsForTarget(this.value);
  });
  document.getElementById('stage3dModelLoad').addEventListener('click', function () {
    if (!S.spec) { setStatus('先载入站位'); return; }
    var targetId = document.getElementById('stage3dModelTarget').value;
    var found = findSpecEntity(targetId);
    if (!found) { setStatus('未找到目标演员或道具'); return; }
    var urlRaw = document.getElementById('stage3dModelUrl').value;
    var scaleVal = document.getElementById('stage3dModelScale').value;
    var yawVal = document.getElementById('stage3dModelYaw').value;
    var cleanUrl;
    try {
      cleanUrl = validateModelUrlClient(urlRaw);
    } catch (err) {
      setStatus('GLTF URL 校验失败：' + err.message);
      return;
    }
    var scaleNum = Number(scaleVal);
    var yawNum = Number(yawVal || 0);
    if (!Number.isFinite(scaleNum) || scaleNum < 0.01 || scaleNum > 50) {
      setStatus('模型缩放非法：须在 0.01~50 之间');
      return;
    }
    if (!Number.isFinite(yawNum)) {
      setStatus('模型偏航角非法：须为有限数值');
      return;
    }
    if (S.objectUrls[targetId] && S.objectUrls[targetId] !== cleanUrl) {
      revokeTargetObjectUrl(targetId);
    }
    attachGltfModel(found.kind, targetId, cleanUrl, scaleNum, yawNum).then(function (ok) {
      if (!ok) return;
      found.item.modelUrl = cleanUrl;
      found.item.modelScale = scaleNum;
      found.item.modelYawDeg = yawNum;
      persistStageChange([{ id: targetId, modelUrl: cleanUrl, modelScale: scaleNum, modelYawDeg: yawNum }])
        .catch(function (err) { setStatus('模型已显示，但站位写回失败：' + err.message); });
    });
  });
  document.getElementById('stage3dModelClear').addEventListener('click', function () {
    if (!S.spec) { setStatus('先载入站位'); return; }
    var targetId = document.getElementById('stage3dModelTarget').value;
    var found = findSpecEntity(targetId);
    if (!found) return;
    revokeTargetObjectUrl(targetId);
    document.getElementById('stage3dModelUrl').value = '';
    document.getElementById('stage3dModelFile').value = '';
    found.item.modelUrl = '';
    attachGltfModel(found.kind, targetId, '', 1, 0);
    persistStageChange([{ id: targetId, modelUrl: '', modelScale: 1, modelYawDeg: 0 }])
      .catch(function (err) { setStatus('已恢复人偶，但站位写回失败：' + err.message); });
  });
  document.getElementById('stage3dModelFile').addEventListener('change', function () {
    var file = this.files && this.files[0];
    if (!file) return;
    if (!S.spec) { setStatus('先载入站位后再导入模型文件'); this.value = ''; return; }
    var lower = String(file.name || '').toLowerCase();
    if (!/\.glb$/.test(lower) && !/\.gltf$/.test(lower)) {
      setStatus('仅支持 .glb 或 .gltf 文件');
      this.value = '';
      return;
    }
    var targetId = document.getElementById('stage3dModelTarget').value;
    var found = findSpecEntity(targetId);
    if (!found) { setStatus('未找到目标演员或道具'); return; }
    revokeTargetObjectUrl(targetId);
    var objectUrl = URL.createObjectURL(file);
    S.objectUrls[targetId] = objectUrl;
    document.getElementById('stage3dModelUrl').value = objectUrl;
    var rawScale = document.getElementById('stage3dModelScale').value;
    var rawYaw = document.getElementById('stage3dModelYaw').value;
    var scaleNum = rawScale === '' ? 1 : Number(rawScale);
    var yawNum = rawYaw === '' ? 0 : Number(rawYaw);
    attachGltfModel(found.kind, targetId, objectUrl, scaleNum, yawNum).then(function (ok) {
      if (!ok) {
        revokeTargetObjectUrl(targetId);
        return;
      }
      found.item.modelUrl = objectUrl;
      found.item.modelScale = scaleNum;
      found.item.modelYawDeg = yawNum;
      persistStageChange([{ id: targetId, modelUrl: objectUrl, modelScale: scaleNum, modelYawDeg: yawNum }])
        .catch(function (err) { setStatus('本地模型已显示，但站位写回失败：' + err.message); });
    });
  });
  document.getElementById('stage3dDofApply').addEventListener('click', function () {
    if (!S.spec) { setStatus('先载入站位'); return; }
    var nextDof;
    try {
      nextDof = validateDofClient(
        Boolean(document.getElementById('stage3dDofEnabled').checked),
        document.getElementById('stage3dDofFocus').value,
        document.getElementById('stage3dDofAperture').value,
      );
    } catch (err) {
      setStatus('景深参数非法：' + err.message);
      return;
    }
    S.dof = nextDof;
    if (S.spec.camera) S.spec.camera.dof = nextDof;
    applyDofVisuals();
    renderFrame();
    persistStageChange([], { dof: nextDof })
      .then(function () {
        setStatus(nextDof.enabled
          ? '景深已开启：对焦 ' + nextDof.focusDistanceM + 'm · f/' + nextDof.aperture + (S.view === 'camera' ? '（机位监看实时分层）' : '（切到机位监看查看效果）')
          : '景深已关闭');
      })
      .catch(function (err) { setStatus('景深已本地生效，但写回失败：' + err.message); });
  });
  document.getElementById('stage3dPanoramaApply').addEventListener('click', function () {
    if (!S.spec) { setStatus('先载入站位'); return; }
    var rawUrl = document.getElementById('stage3dPanoramaUrl').value;
    var cleanUrl;
    try {
      cleanUrl = validatePanoramaUrlClient(rawUrl);
    } catch (err) {
      setStatus('全景 URL 校验失败：' + err.message);
      return;
    }
    applyPanorama(cleanUrl).then(function (ok) {
      if (!ok) return;
      if (S.spec && S.spec.scene) S.spec.scene.panoramaUrl = cleanUrl;
      if (!S.blocking) return;
      if (!S.blocking.scene || typeof S.blocking.scene !== 'object') S.blocking.scene = {};
      S.blocking.scene.panoramaUrl = cleanUrl;
      persistStageChange([], null, { panoramaUrl: cleanUrl })
        .catch(function (err) { setStatus('全景已显示，但站位写回失败：' + err.message); });
    });
  });
  document.getElementById('stage3dPanoramaClear').addEventListener('click', function () {
    if (!S.spec) { setStatus('先载入站位'); return; }
    document.getElementById('stage3dPanoramaUrl').value = '';
    applyPanorama('');
    if (S.spec && S.spec.scene) S.spec.scene.panoramaUrl = '';
    if (!S.blocking) return;
    if (!S.blocking.scene || typeof S.blocking.scene !== 'object') S.blocking.scene = {};
    S.blocking.scene.panoramaUrl = '';
    persistStageChange([], null, { panoramaUrl: '' })
      .catch(function (err) { setStatus('全景已清除，但写回失败：' + err.message); });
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
      return saveCanvasToServer()
        .then(function () {
          return loadStage(S.blocking, S.node).then(function () {
            setStatus('队形「' + data.preset.name + '」' + data.count + ' 人已排布并回写站位表');
          });
        })
        .catch(function (err) { setStatus('队形已应用，但画布保存失败：' + err.message); });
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
        return saveCanvasToServer()
          .then(function () {
            setStatus('草案已确认转正式站位表，可进生产门');
            return loadStage(S.blocking, S.node);
          })
          .catch(function (err) { setStatus('草案已确认，但画布保存失败：' + err.message); });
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
  S.persistStageChange = persistStageChange;
  S.syncProjectRevision = syncProjectRevision;
  window.__reelnodeStage3d = S;
})();
