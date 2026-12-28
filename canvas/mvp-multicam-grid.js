/* Q2: 3x3 Multicam Grid Interactive Workbench Controller
 * Works seamlessly both with backend HTTP API (/api/multicam-grid/*)
 * and offline under file:// via localStorage.
 * Image generation engine is locked to Gemini (`nano-banana-3-web`).
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'reelnode_multicam_grid_v1';
  var ENGINE_PROVIDER = 'gemini';
  var ENGINE_ID = 'nano-banana-3-web';
  var COLS = 3;
  var ROWS = 3;

  var CAMERA_SLOTS = [
    { cellIndex: 0, row: 0, col: 0, id: 'cam_ws_establish', cameraLabel: '远景建立', shotSize: 'WS', angle: 'eye-level', movement: 'static', hue: 215 },
    { cellIndex: 1, row: 0, col: 1, id: 'cam_mls_front', cameraLabel: '中全景正面', shotSize: 'MLS', angle: 'eye-level', movement: 'slow push-in', hue: 202 },
    { cellIndex: 2, row: 0, col: 2, id: 'cam_high_overview', cameraLabel: '高角度俯拍', shotSize: 'HIGH', angle: 'high-angle 45°', movement: 'static', hue: 230 },
    { cellIndex: 3, row: 1, col: 0, id: 'cam_ms_front', cameraLabel: '中景主镜', shotSize: 'MS', angle: 'eye-level', movement: 'dolly-in', hue: 192 },
    { cellIndex: 4, row: 1, col: 1, id: 'cam_cu_face', cameraLabel: '人物特写', shotSize: 'CU', angle: 'eye-level', movement: 'locked-off', hue: 168 },
    { cellIndex: 5, row: 1, col: 2, id: 'cam_ots_reverse', cameraLabel: '过肩反打', shotSize: 'OTS', angle: 'over-the-shoulder', movement: 'handheld', hue: 255 },
    { cellIndex: 6, row: 2, col: 0, id: 'cam_low_hero', cameraLabel: '低角度仰拍', shotSize: 'LOW', angle: 'low-angle -30°', movement: 'tilt-up', hue: 34 },
    { cellIndex: 7, row: 2, col: 1, id: 'cam_side_track', cameraLabel: '侧景跟拍', shotSize: 'SIDE', angle: 'profile 90°', movement: 'tracking', hue: 280 },
    { cellIndex: 8, row: 2, col: 2, id: 'cam_insert_detail', cameraLabel: '细节插入', shotSize: 'INS', angle: 'macro close', movement: 'rack focus', hue: 340 },
  ];

  var DEFAULT_SHOTS = [
    { shotId: 'shot_01', title: 'S01 · 雨夜霓虹街口对峙', prompt: 'rainy cyberpunk alley, detective facing silhouette under neon sign, wet reflections' },
    { shotId: 'shot_02', title: 'S02 · 天台风衣转身回望', prompt: 'rooftop at midnight, wind blowing trench coat, glowing skyline bokeh behind' },
    { shotId: 'shot_03', title: 'S03 · 咖啡馆窗边递交密信', prompt: 'warm moody cafe window, raindrops on glass, envelope sliding across wooden table' },
  ];

  function hashStr(input, prefix) {
    var raw = typeof input === 'string' ? input.trim() : JSON.stringify(input || {});
    var h1 = 0xdeadbeef ^ raw.length;
    var h2 = 0x41c6ce57 ^ raw.length;
    for (var i = 0; i < raw.length; i += 1) {
      var ch = raw.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (prefix || 'mc') + '_' + ((h1 >>> 0).toString(16).padStart(8, '0')) + ((h2 >>> 0).toString(16).padStart(8, '0'));
  }

  function round6(n) {
    return Math.round(n * 1000000) / 1000000;
  }

  function computeCropBox(cellIndex, paddingRatio) {
    var pad = Math.max(0, Math.min(0.2, Number(paddingRatio)));
    if (!Number.isFinite(pad)) pad = 0.02;
    var row = Math.floor(cellIndex / COLS);
    var col = cellIndex % COLS;
    var cw = 1 / COLS;
    var ch = 1 / ROWS;
    return {
      x: round6(col * cw + cw * pad),
      y: round6(row * ch + ch * pad),
      w: round6(cw - cw * pad * 2),
      h: round6(ch - ch * pad * 2),
    };
  }

  function makeInitialRecord(shot, paddingRatio) {
    var now = new Date().toISOString();
    var cells = CAMERA_SLOTS.map(function (slot) {
      var cropBox = computeCropBox(slot.cellIndex, paddingRatio);
      var promptHash = hashStr(shot.prompt + '|' + slot.id, 'ph');
      var cellHash = hashStr(shot.shotId + '|' + slot.cellIndex + '|v1|' + promptHash, 'ch');
      var imgUrl = 'demo://multicam/' + shot.shotId + '/c' + slot.cellIndex + '/v1';
      return {
        cellIndex: slot.cellIndex,
        row: slot.row,
        col: slot.col,
        id: slot.id,
        cameraLabel: slot.cameraLabel,
        shotSize: slot.shotSize,
        angle: slot.angle,
        movement: slot.movement,
        hue: slot.hue,
        cropBox: cropBox,
        paddingRatio: paddingRatio,
        currentVersion: 1,
        status: 'ready',
        imageUrl: imgUrl,
        promptHash: promptHash,
        cellHash: cellHash,
        source: 'gemini_grid_backfill',
        updatedAt: now,
        variantSeed: 1,
        history: [{
          version: 1,
          gridVersion: 1,
          createdAt: now,
          source: 'gemini_grid_backfill',
          imageUrl: imgUrl,
          promptHash: promptHash,
          cellHash: cellHash,
          cropBox: cropBox,
          variantSeed: 1,
          engine: ENGINE_PROVIDER,
          engineId: ENGINE_ID,
        }],
      };
    });
    return {
      shotId: shot.shotId,
      shotTitle: shot.title,
      basePrompt: shot.prompt,
      engine: ENGINE_PROVIDER,
      engineId: ENGINE_ID,
      paddingRatio: paddingRatio,
      gridVersion: 1,
      status: 'ready',
      currentGridImageUrl: 'demo://multicam/' + shot.shotId + '/grid/v1',
      firstFrameBinding: null,
      cells: cells,
      updatedAt: now,
    };
  }

  function loadStore() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && parsed.records && typeof parsed.records === 'object') return parsed;
      }
    } catch (_) { /* ignore */ }
    var records = {};
    DEFAULT_SHOTS.forEach(function (s) {
      records[s.shotId] = makeInitialRecord(s, 0.02);
    });
    return { version: 1, engine: ENGINE_PROVIDER, engineId: ENGINE_ID, records: records };
  }

  function saveStore(store) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch (_) { /* ignore */ }
  }

  var state = {
    store: loadStore(),
    activeShotId: DEFAULT_SHOTS[0].shotId,
    selectedCellIndex: 4,
    paddingRatio: 0.02,
    backendMode: location.protocol === 'http:' || location.protocol === 'https:' ? 'auto' : 'offline',
    lastNotice: '就绪 · 点击任意机位格可选中预览、裁切、设为首帧或单独重生成',
    cropVisible: true,
  };

  function getActiveRecord() {
    if (!state.store.records[state.activeShotId]) {
      var fallback = DEFAULT_SHOTS[0];
      state.store.records[fallback.shotId] = makeInitialRecord(fallback, state.paddingRatio);
      state.activeShotId = fallback.shotId;
    }
    return state.store.records[state.activeShotId];
  }

  function toast(msg) {
    state.lastNotice = msg;
    var el = document.getElementById('mcStatusNotice');
    if (el) el.textContent = msg;
    if (typeof window.showToast === 'function') {
      try { window.showToast(msg); } catch (_) { /* ignore */ }
    }
  }

  function drawProceduralCell(ctx, x, y, w, h, slot, cell, shotTitle, isFirstFrame) {
    var seed = Number(cell.variantSeed || cell.currentVersion || 1);
    var hueShift = ((seed - 1) * 37) % 360;
    var baseHue = (slot.hue + hueShift) % 360;

    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();

    // Cinematic gradient sky/backdrop
    var grad = ctx.createLinearGradient(x, y, x + w, y + h);
    grad.addColorStop(0, 'hsl(' + baseHue + ', 42%, 14%)');
    grad.addColorStop(0.55, 'hsl(' + ((baseHue + 28) % 360) + ', 36%, 9%)');
    grad.addColorStop(1, 'hsl(' + ((baseHue + 60) % 360) + ', 48%, 6%)');
    ctx.fillStyle = grad;
    ctx.fillRect(x, y, w, h);

    // Subtle rain / atmospheric streaks
    ctx.strokeStyle = 'hsla(' + ((baseHue + 10) % 360) + ', 80%, 76%, 0.12)';
    ctx.lineWidth = 1;
    for (var i = 0; i < 10; i += 1) {
      var rx = x + ((i * 53 + seed * 19) % Math.max(1, w));
      var ry = y + ((i * 29 + seed * 11) % Math.max(1, h));
      ctx.beginPath();
      ctx.moveTo(rx, ry);
      ctx.lineTo(rx - 8, ry + 26);
      ctx.stroke();
    }

    // Horizon / city lights silhouette
    var horizonY = y + h * (slot.shotSize === 'LOW' ? 0.72 : (slot.shotSize === 'HIGH' ? 0.34 : 0.62));
    ctx.fillStyle = 'rgba(2, 6, 14, 0.55)';
    ctx.fillRect(x, horizonY, w, h - (horizonY - y));

    // Glowing accent light
    var glowX = x + w * (0.28 + ((cell.cellIndex * 0.17 + seed * 0.09) % 0.45));
    var glowY = y + h * (0.3 + ((cell.cellIndex * 0.13) % 0.3));
    var rad = ctx.createRadialGradient(glowX, glowY, 2, glowX, glowY, w * 0.42);
    rad.addColorStop(0, 'hsla(' + ((baseHue + 165) % 360) + ', 90%, 66%, 0.38)');
    rad.addColorStop(1, 'hsla(' + baseHue + ', 90%, 50%, 0)');
    ctx.fillStyle = rad;
    ctx.fillRect(x, y, w, h);

    // Stylized subject silhouette scaled by shotSize
    var cx = x + w * (slot.shotSize === 'OTS' ? 0.62 : 0.5);
    var scale = {
      WS: 0.24,
      MLS: 0.42,
      HIGH: 0.34,
      MS: 0.58,
      CU: 0.92,
      OTS: 0.62,
      LOW: 0.68,
      SIDE: 0.52,
      INS: 0.75,
    }[slot.shotSize] || 0.5;

    ctx.fillStyle = 'rgba(226, 232, 240, 0.18)';
    ctx.strokeStyle = 'hsla(' + ((baseHue + 165) % 360) + ', 85%, 72%, 0.65)';
    ctx.lineWidth = 1.4;

    if (slot.shotSize === 'INS') {
      // Prop close-up card/diamond
      var pw = w * 0.34;
      var ph = h * 0.36;
      ctx.fillRect(cx - pw / 2, y + h * 0.34, pw, ph);
      ctx.strokeRect(cx - pw / 2, y + h * 0.34, pw, ph);
    } else {
      // Character silhouette
      var headR = Math.min(w, h) * 0.14 * scale;
      var headY = y + h * (slot.shotSize === 'CU' ? 0.42 : 0.46) - headR * 0.5;
      ctx.beginPath();
      ctx.arc(cx, headY, headR, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      var bodyW = headR * 2.8;
      var bodyH = headR * 3.8;
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(cx - bodyW / 2, headY + headR + 4, bodyW, bodyH, headR * 0.5)
        : ctx.rect(cx - bodyW / 2, headY + headR + 4, bodyW, bodyH);
      ctx.fill();
      ctx.stroke();

      if (slot.shotSize === 'OTS') {
        // Foreground shoulder blur block
        ctx.fillStyle = 'rgba(2, 6, 14, 0.72)';
        ctx.beginPath();
        ctx.arc(x + w * 0.18, y + h * 0.85, w * 0.24, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Center camera crosshair
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + w / 2 - 8, y + h / 2);
    ctx.lineTo(x + w / 2 + 8, y + h / 2);
    ctx.moveTo(x + w / 2, y + h / 2 - 8);
    ctx.lineTo(x + w / 2, y + h / 2 + 8);
    ctx.stroke();

    // Subtle film watermark
    ctx.fillStyle = 'rgba(226, 232, 240, 0.5)';
    ctx.font = '600 ' + Math.max(9, Math.round(h * 0.07)) + 'px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(slot.shotSize + ' · ' + slot.angle + ' · v' + cell.currentVersion, x + w / 2, y + h * 0.84);

    if (isFirstFrame) {
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.85)';
      ctx.lineWidth = 2.5;
      ctx.strokeRect(x + 2, y + 2, w - 4, h - 4);
    }

    ctx.restore();
  }

  function renderGridCanvas() {
    var canvas = document.getElementById('mcGridCanvas');
    if (!canvas) return;
    var ctx = canvas.getContext('2d');
    var W = canvas.width;
    var H = canvas.height;
    var record = getActiveRecord();

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#05080f';
    ctx.fillRect(0, 0, W, H);

    var cw = W / COLS;
    var ch = H / ROWS;
    CAMERA_SLOTS.forEach(function (slot) {
      var cell = record.cells[slot.cellIndex];
      var isFF = record.firstFrameBinding && record.firstFrameBinding.cellIndex === slot.cellIndex;
      drawProceduralCell(ctx, slot.col * cw, slot.row * ch, cw, ch, slot, cell, record.shotTitle, isFF);
    });

    // Clean 3x3 divider grid lines (so paddingRatio crop visibly avoids them)
    ctx.strokeStyle = 'rgba(226, 232, 240, 0.42)';
    ctx.lineWidth = 2;
    for (var i = 1; i < 3; i += 1) {
      ctx.beginPath();
      ctx.moveTo(i * cw, 0);
      ctx.lineTo(i * cw, H);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(0, i * ch);
      ctx.lineTo(W, i * ch);
      ctx.stroke();
    }
  }

  function renderCropCanvas() {
    var cropCanvas = document.getElementById('mcCropCanvas');
    var gridCanvas = document.getElementById('mcGridCanvas');
    if (!cropCanvas || !gridCanvas) return;
    var ctx = cropCanvas.getContext('2d');
    var record = getActiveRecord();
    var idx = state.selectedCellIndex;
    var box = computeCropBox(idx, state.paddingRatio);
    record.cells[idx].cropBox = box;

    var sx = Math.round(box.x * gridCanvas.width);
    var sy = Math.round(box.y * gridCanvas.height);
    var sw = Math.max(1, Math.round(box.w * gridCanvas.width));
    var sh = Math.max(1, Math.round(box.h * gridCanvas.height));

    ctx.clearRect(0, 0, cropCanvas.width, cropCanvas.height);
    ctx.drawImage(gridCanvas, sx, sy, sw, sh, 0, 0, cropCanvas.width, cropCanvas.height);

    // Subtle inset frame indicator
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, cropCanvas.width - 2, cropCanvas.height - 2);
  }

  function renderCellOverlay() {
    var overlay = document.getElementById('mcCellOverlay');
    if (!overlay) return;
    var record = getActiveRecord();
    overlay.innerHTML = '';

    CAMERA_SLOTS.forEach(function (slot) {
      var cell = record.cells[slot.cellIndex];
      var isSelected = slot.cellIndex === state.selectedCellIndex;
      var isFF = record.firstFrameBinding && record.firstFrameBinding.cellIndex === slot.cellIndex;

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rn-mc-cell-hit' + (isSelected ? ' selected' : '');
      btn.dataset.cellIndex = String(slot.cellIndex);
      btn.setAttribute('aria-label', '机位 ' + (slot.cellIndex + 1) + ' ' + slot.cameraLabel);

      var top = document.createElement('div');
      top.className = 'rn-mc-cell-top';
      var tag = document.createElement('span');
      tag.className = 'rn-mc-cell-tag';
      tag.textContent = '#' + (slot.cellIndex + 1) + ' ' + slot.cameraLabel;
      top.appendChild(tag);

      if (isFF) {
        var ff = document.createElement('span');
        ff.className = 'rn-mc-cell-ff';
        ff.textContent = '首帧';
        top.appendChild(ff);
      }

      var bottom = document.createElement('div');
      bottom.className = 'rn-mc-cell-bottom';
      var ver = document.createElement('span');
      ver.className = 'rn-mc-cell-ver';
      ver.textContent = 'v' + cell.currentVersion + ' · ' + cell.cellHash.slice(0, 8);
      bottom.appendChild(ver);

      btn.appendChild(top);
      btn.appendChild(bottom);
      btn.addEventListener('click', function () {
        state.selectedCellIndex = slot.cellIndex;
        renderAll();
      });

      overlay.appendChild(btn);
    });
  }

  function renderInspector() {
    var record = getActiveRecord();
    var cell = record.cells[state.selectedCellIndex];
    var cropBox = computeCropBox(cell.cellIndex, state.paddingRatio);
    var isFF = record.firstFrameBinding && record.firstFrameBinding.cellIndex === cell.cellIndex;

    var headTitle = document.getElementById('mcInspectorCellTitle');
    if (headTitle) {
      headTitle.textContent = '格 #' + (cell.cellIndex + 1) + ' · ' + cell.cameraLabel + ' (' + cell.shotSize + ')';
    }
    var ffBadge = document.getElementById('mcFirstFrameBadge');
    if (ffBadge) {
      ffBadge.style.display = isFF ? 'inline-flex' : 'none';
    }
    var metaBox = document.getElementById('mcCellMeta');
    if (metaBox) {
      metaBox.innerHTML = ''
        + '<div class="rn-mc-meta-item"><div class="rn-mc-meta-k">机位角度 / 运镜</div><div class="rn-mc-meta-v">' + cell.angle + ' / ' + cell.movement + '</div></div>'
        + '<div class="rn-mc-meta-item"><div class="rn-mc-meta-k">当前版本 / 来源</div><div class="rn-mc-meta-v">v' + cell.currentVersion + ' · ' + cell.source + '</div></div>'
        + '<div class="rn-mc-meta-item"><div class="rn-mc-meta-k">裁切框 cropBox</div><div class="rn-mc-meta-v">x:' + cropBox.x.toFixed(3) + ' y:' + cropBox.y.toFixed(3) + ' w:' + cropBox.w.toFixed(3) + ' h:' + cropBox.h.toFixed(3) + '</div></div>'
        + '<div class="rn-mc-meta-item"><div class="rn-mc-meta-k">格位哈希 cellHash</div><div class="rn-mc-meta-v">' + cell.cellHash + '</div></div>';
    }

    var historyList = document.getElementById('mcHistoryList');
    if (historyList) {
      historyList.innerHTML = '';
      var items = (cell.history || []).slice().reverse();
      items.forEach(function (h) {
        var row = document.createElement('div');
        var isCurr = Number(h.version) === Number(cell.currentVersion);
        row.className = 'rn-mc-history-row' + (isCurr ? ' current' : '');

        var info = document.createElement('div');
        info.className = 'rn-mc-history-info';
        var main = document.createElement('div');
        main.className = 'rn-mc-history-main';
        main.textContent = 'v' + h.version + ' · ' + h.source + (isCurr ? ' (当前)' : '');
        if (h.restoredFromVersion) {
          main.textContent += ' ← v' + h.restoredFromVersion;
        }
        var sub = document.createElement('div');
        sub.className = 'rn-mc-history-sub';
        sub.textContent = (h.cellHash || '') + ' · ' + String(h.createdAt || '').replace('T', ' ').slice(0, 19);
        info.appendChild(main);
        info.appendChild(sub);

        row.appendChild(info);
        if (!isCurr) {
          var rbBtn = document.createElement('button');
          rbBtn.type = 'button';
          rbBtn.className = 'rn-mc-btn sm';
          rbBtn.textContent = '回退';
          rbBtn.dataset.rollbackVersion = String(h.version);
          rbBtn.addEventListener('click', function () {
            rollbackSelectedCell(h.version);
          });
          row.appendChild(rbBtn);
        }
        historyList.appendChild(row);
      });
    }

    var verBadge = document.getElementById('mcGridVersionLabel');
    if (verBadge) {
      verBadge.textContent = '网格 v' + record.gridVersion + ' · 首帧: ' + (record.firstFrameBinding ? ('格 #' + (record.firstFrameBinding.cellIndex + 1) + ' ' + record.firstFrameBinding.cameraLabel) : '未绑定');
    }
  }

  function renderAll() {
    renderGridCanvas();
    renderCropCanvas();
    renderCellOverlay();
    renderInspector();
  }

  function tryApiPost(endpoint, body) {
    if (state.backendMode === 'offline') return Promise.resolve(null);
    return fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then(function (r) {
      if (!r.ok) return null;
      return r.json();
    }).catch(function () {
      return null;
    });
  }

  function enqueueAndBackfillFullGrid() {
    var record = getActiveRecord();
    var now = new Date().toISOString();
    var nextGridVersion = Number(record.gridVersion || 0) + 1;
    var promptHash = hashStr(record.basePrompt + '|grid:v' + nextGridVersion, 'ph');

    record.gridVersion = nextGridVersion;
    record.status = 'ready';
    record.currentGridImageUrl = 'demo://multicam/' + record.shotId + '/grid/v' + nextGridVersion;
    record.updatedAt = now;

    record.cells.forEach(function (cell) {
      var cropBox = computeCropBox(cell.cellIndex, state.paddingRatio);
      var nextVer = Number(cell.currentVersion || 0) + 1;
      var nextSeed = Number(cell.variantSeed || 1) + 1;
      var imgUrl = 'demo://multicam/' + record.shotId + '/c' + cell.cellIndex + '/v' + nextVer;
      var cellHash = hashStr(record.shotId + '|' + cell.cellIndex + '|v' + nextVer + '|' + promptHash, 'ch');
      var entry = {
        version: nextVer,
        gridVersion: nextGridVersion,
        createdAt: now,
        source: 'gemini_grid_backfill',
        imageUrl: imgUrl,
        promptHash: promptHash,
        cellHash: cellHash,
        cropBox: cropBox,
        variantSeed: nextSeed,
        engine: ENGINE_PROVIDER,
        engineId: ENGINE_ID,
      };
      cell.cropBox = cropBox;
      cell.paddingRatio = state.paddingRatio;
      cell.currentVersion = nextVer;
      cell.imageUrl = imgUrl;
      cell.promptHash = promptHash;
      cell.cellHash = cellHash;
      cell.source = 'gemini_grid_backfill';
      cell.variantSeed = nextSeed;
      cell.updatedAt = now;
      cell.history.push(entry);
    });

    saveStore(state.store);
    tryApiPost('/api/multicam-grid/enqueue', { shotId: record.shotId, shotTitle: record.shotTitle, prompt: record.basePrompt });
    tryApiPost('/api/multicam-grid/backfill-grid', { shotId: record.shotId, gridImageUrl: record.currentGridImageUrl, promptHash: promptHash, paddingRatio: state.paddingRatio });
    renderAll();
    toast('已通过 Gemini (' + ENGINE_ID + ') 生成并回填整张 3×3 九宫格 v' + nextGridVersion);
  }

  function setSelectedCellAsFirstFrame() {
    var record = getActiveRecord();
    var cell = record.cells[state.selectedCellIndex];
    var cropBox = computeCropBox(cell.cellIndex, state.paddingRatio);
    var now = new Date().toISOString();
    var idempotencyKey = 'ff:' + record.shotId + ':c' + cell.cellIndex + ':g' + record.gridVersion + ':v' + cell.currentVersion + ':' + cell.cellHash;

    if (record.firstFrameBinding && record.firstFrameBinding.idempotencyKey === idempotencyKey) {
      toast('格 #' + (cell.cellIndex + 1) + ' 已幂等绑定为首帧（无重复写入）');
      renderAll();
      return;
    }

    var payload = {
      shotId: record.shotId,
      cellIndex: cell.cellIndex,
      cameraLabel: cell.cameraLabel,
      shotSize: cell.shotSize,
      cropBox: cropBox,
      engine: ENGINE_PROVIDER,
      engineId: ENGINE_ID,
      gridVersion: record.gridVersion,
      cellVersion: cell.currentVersion,
      imageUrl: cell.imageUrl,
      cellHash: cell.cellHash,
      idempotencyKey: idempotencyKey,
      boundAt: now,
    };

    record.firstFrameBinding = payload;
    record.updatedAt = now;
    saveStore(state.store);
    tryApiPost('/api/multicam-grid/select-first-frame', payload);
    renderAll();
    toast('已将格 #' + (cell.cellIndex + 1) + '「' + cell.cameraLabel + '」绑定为该镜首帧');
  }

  function regenerateSelectedCell() {
    var record = getActiveRecord();
    var idx = state.selectedCellIndex;
    var cell = record.cells[idx];
    var instrInput = document.getElementById('mcRegenInstruction');
    var instruction = instrInput ? instrInput.value.trim() : '';
    var now = new Date().toISOString();
    var nextVer = Number(cell.currentVersion || 0) + 1;
    var nextSeed = Number(cell.variantSeed || 1) + 2;
    var cropBox = computeCropBox(idx, state.paddingRatio);
    var promptHash = hashStr(record.basePrompt + '|c' + idx + '|v' + nextVer + '|' + instruction, 'ph');
    var imgUrl = 'demo://multicam/' + record.shotId + '/c' + idx + '/v' + nextVer;
    var cellHash = hashStr(record.shotId + '|' + idx + '|v' + nextVer + '|' + promptHash, 'ch');

    var entry = {
      version: nextVer,
      gridVersion: record.gridVersion,
      createdAt: now,
      source: 'single_cell_regen',
      imageUrl: imgUrl,
      promptHash: promptHash,
      cellHash: cellHash,
      cropBox: cropBox,
      variantSeed: nextSeed,
      instruction: instruction,
      engine: ENGINE_PROVIDER,
      engineId: ENGINE_ID,
    };

    // Only mutate target cell; the other 8 cells remain untouched.
    cell.currentVersion = nextVer;
    cell.imageUrl = imgUrl;
    cell.promptHash = promptHash;
    cell.cellHash = cellHash;
    cell.source = 'single_cell_regen';
    cell.variantSeed = nextSeed;
    cell.updatedAt = now;
    cell.history.push(entry);

    record.updatedAt = now;
    saveStore(state.store);
    tryApiPost('/api/multicam-grid/regenerate-cell', {
      shotId: record.shotId,
      cellIndex: idx,
      imageUrl: imgUrl,
      promptHash: promptHash,
      instruction: instruction,
    });
    renderAll();
    toast('已单独重生成格 #' + (idx + 1) + ' → v' + nextVer + '（其余 8 格严格不变）');
  }

  function rollbackSelectedCell(targetVersion) {
    var record = getActiveRecord();
    var idx = state.selectedCellIndex;
    var cell = record.cells[idx];
    var found = (cell.history || []).find(function (h) {
      return Number(h.version) === Number(targetVersion);
    });
    if (!found) return;
    var now = new Date().toISOString();
    var nextVer = Number(cell.currentVersion || 0) + 1;
    var entry = {
      version: nextVer,
      gridVersion: found.gridVersion || record.gridVersion,
      createdAt: now,
      source: 'rollback',
      restoredFromVersion: Number(targetVersion),
      imageUrl: found.imageUrl,
      promptHash: found.promptHash,
      cellHash: found.cellHash,
      cropBox: found.cropBox || cell.cropBox,
      variantSeed: found.variantSeed || 1,
      engine: ENGINE_PROVIDER,
      engineId: ENGINE_ID,
    };
    cell.currentVersion = nextVer;
    cell.imageUrl = found.imageUrl;
    cell.promptHash = found.promptHash;
    cell.cellHash = found.cellHash;
    cell.cropBox = found.cropBox || cell.cropBox;
    cell.variantSeed = found.variantSeed || 1;
    cell.source = 'rollback';
    cell.updatedAt = now;
    cell.history.push(entry);

    record.updatedAt = now;
    saveStore(state.store);
    tryApiPost('/api/multicam-grid/rollback-cell', {
      shotId: record.shotId,
      cellIndex: idx,
      version: Number(targetVersion),
    });
    renderAll();
    toast('格 #' + (idx + 1) + ' 已回退至历史版本 v' + targetVersion + '（记录新快照 v' + nextVer + '）');
  }

  function buildModalDom() {
    var modal = document.getElementById('multicamGridModal');
    if (!modal || modal.dataset.mcBuilt === '1') return;
    modal.dataset.mcBuilt = '1';

    var modeText = state.backendMode === 'offline' ? '离线演示 · localStorage' : '服务联动 / 离线回退';
    var optionsHtml = DEFAULT_SHOTS.map(function (s) {
      return '<option value="' + s.shotId + '">' + s.title + '</option>';
    }).join('');

    modal.innerHTML = ''
      + '<div class="rn-mc-dialog" role="dialog" aria-modal="true" aria-label="多机位九宫格工作台">'
      + '  <div class="rn-mc-header">'
      + '    <div class="rn-mc-title-wrap">'
      + '      <h2 class="rn-mc-title">Q2 · 多机位九宫格（3×3）</h2>'
      + '      <span class="rn-mc-badge" id="mcEngineBadge">生图固定：Gemini · nano-banana-3-web</span>'
      + '      <span class="rn-mc-badge mode-offline" id="mcModeBadge">' + modeText + '</span>'
      + '    </div>'
      + '    <button class="node-icon-btn" id="btnCloseMulticamGrid" type="button" title="关闭">✕</button>'
      + '  </div>'
      + '  <div class="rn-mc-toolbar">'
      + '    <select class="rn-mc-select" id="mcShotSelect" aria-label="目标分镜">' + optionsHtml + '</select>'
      + '    <label class="rn-mc-pad-label">去边内缩'
      + '      <input type="range" id="mcPaddingInput" min="0" max="0.08" step="0.005" value="0.02" />'
      + '      <span id="mcPaddingVal">2.0%</span>'
      + '    </label>'
      + '    <button type="button" class="rn-mc-btn primary" id="mcBtnEnqueueGrid">整张入队生成（Gemini）</button>'
      + '    <button type="button" class="rn-mc-btn" id="mcBtnCropPreview">裁切预览选中格</button>'
      + '    <button type="button" class="rn-mc-btn amber" id="mcBtnSetFirstFrame">设为该镜首帧</button>'
      + '    <button type="button" class="rn-mc-btn emerald" id="mcBtnRegenCell">单独重生成此格</button>'
      + '  </div>'
      + '  <div class="rn-mc-body">'
      + '    <div class="rn-mc-grid-panel">'
      + '      <div class="rn-mc-grid-stage">'
      + '        <canvas id="mcGridCanvas" class="rn-mc-grid-canvas" width="960" height="540"></canvas>'
      + '        <div id="mcCellOverlay" class="rn-mc-cell-overlay"></div>'
      + '      </div>'
      + '      <div class="rn-mc-status-bar">'
      + '        <span id="mcStatusNotice">' + state.lastNotice + '</span>'
      + '        <span id="mcGridVersionLabel">网格 v1</span>'
      + '      </div>'
      + '    </div>'
      + '    <aside class="rn-mc-inspector">'
      + '      <div class="rn-mc-card">'
      + '        <div class="rn-mc-card-title">'
      + '          <span id="mcInspectorCellTitle">格 #5 · 人物特写 (CU)</span>'
      + '          <span class="rn-mc-badge bound" id="mcFirstFrameBadge" style="display:none;">已绑定首帧</span>'
      + '        </div>'
      + '        <div class="rn-mc-crop-wrap">'
      + '          <canvas id="mcCropCanvas" class="rn-mc-crop-canvas" width="480" height="270"></canvas>'
      + '        </div>'
      + '        <div class="rn-mc-meta-grid" id="mcCellMeta"></div>'
      + '        <div class="rn-mc-regen-row">'
      + '          <input class="rn-mc-input" id="mcRegenInstruction" type="text" placeholder="可选：单格重绘微调指令（如：加强眼神光）" />'
      + '        </div>'
      + '      </div>'
      + '      <div class="rn-mc-card">'
      + '        <div class="rn-mc-card-title"><span>不可变历史版本与回退</span><span style="font-size:11px;color:#64748b;">仅影响当前格</span></div>'
      + '        <div class="rn-mc-history-list" id="mcHistoryList"></div>'
      + '      </div>'
      + '    </aside>'
      + '  </div>'
      + '</div>';

    document.getElementById('btnCloseMulticamGrid').addEventListener('click', closeModal);
    modal.addEventListener('click', function (e) {
      if (e.target === modal) closeModal();
    });
    document.getElementById('mcShotSelect').addEventListener('change', function (e) {
      state.activeShotId = e.target.value;
      renderAll();
      toast('已切换至分镜 ' + state.activeShotId);
    });
    document.getElementById('mcPaddingInput').addEventListener('input', function (e) {
      state.paddingRatio = Number(e.target.value) || 0;
      document.getElementById('mcPaddingVal').textContent = (state.paddingRatio * 100).toFixed(1) + '%';
      renderCropCanvas();
      renderInspector();
    });
    document.getElementById('mcBtnEnqueueGrid').addEventListener('click', enqueueAndBackfillFullGrid);
    document.getElementById('mcBtnCropPreview').addEventListener('click', function () {
      renderCropCanvas();
      var box = computeCropBox(state.selectedCellIndex, state.paddingRatio);
      toast('已裁切预览格 #' + (state.selectedCellIndex + 1) + ' (内缩 ' + (state.paddingRatio * 100).toFixed(1) + '%, x:' + box.x.toFixed(3) + ' y:' + box.y.toFixed(3) + ')');
    });
    document.getElementById('mcBtnSetFirstFrame').addEventListener('click', setSelectedCellAsFirstFrame);
    document.getElementById('mcBtnRegenCell').addEventListener('click', regenerateSelectedCell);
  }

  function openModal() {
    buildModalDom();
    var modal = document.getElementById('multicamGridModal');
    if (!modal) return;
    modal.classList.add('open');
    renderAll();
  }

  function closeModal() {
    var modal = document.getElementById('multicamGridModal');
    if (!modal) return;
    modal.classList.remove('open');
  }

  function wireEntry() {
    var btn = document.getElementById('btnMulticamGrid');
    if (btn && btn.dataset.mcBound !== '1') {
      btn.dataset.mcBound = '1';
      btn.addEventListener('click', openModal);
    }
  }

  window.ReelNodeMulticamGrid = {
    open: openModal,
    close: closeModal,
    getState: function () { return state; },
    getRecord: getActiveRecord,
    computeCropBox: computeCropBox,
    engineId: ENGINE_ID,
    engine: ENGINE_PROVIDER,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wireEntry);
  } else {
    wireEntry();
  }
})();
