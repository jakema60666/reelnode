/**
 * ReelNode P3 — Four-View Turnaround Image Generation & Backfill UI Controller
 *
 * Works seamlessly against backend HTTP APIs (`/api/turnaround/*`) with automatic
 * `localStorage` fallback (`reelnode_turnaround_backfill_v1`) in offline / file:// mode.
 * Does NOT modify P1 fixed engine mapping (`image` -> Gemini `nano-banana-3-web`)
 * or existing four-view prompt templates.
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'reelnode_turnaround_backfill_v1';
  var FIXED_ENGINE = Object.freeze({
    provider: 'gemini',
    engineId: 'nano-banana-3-web',
    label: 'Gemini（生图）',
  });
  var ANGLES = ['front', 'side', 'back', 'detail'];
  var ANGLE_LABELS = { front: '正面 Front', side: '侧面 Side', back: '背面 Back', detail: '细节 Detail' };
  var STATUS_LABELS = {
    none: '未入队',
    pending_generation: '待生成',
    dispatched: '已派发',
    awaiting_backfill: '待校验回填',
    verified: '已通过',
    rejected: '已打回',
    stale: 'STALE',
  };

  var uiState = {
    projectId: 'default',
    selectedCharId: '',
    mode: 'sheet',
    backendAvailable: null,
    data: { version: 1, projectId: 'default', engine: 'gemini', engineId: 'nano-banana-3-web', records: {} },
    bannerMsg: '',
    bannerKind: '',
    draft: {
      url: '',
      format: 'svg+xml',
      width: 1280,
      height: 720,
      idempotencyKey: '',
    },
  };

  function computePromptHash(input) {
    var raw = String(input || '').trim().replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ');
    var h1 = (0xdeadbeef ^ raw.length) | 0;
    var h2 = (0x41c6ce57 ^ raw.length) | 0;
    for (var i = 0; i < raw.length; i++) {
      var ch = raw.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 'ph_' + (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
  }

  function makeId(prefix) {
    return prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function buildDemoSheetDataUri(name, version) {
    var label = esc((name || '林默') + ' · 四视图拼板 v' + (version || 1));
    var svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">' +
      '<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0%" stop-color="#0f172a"/><stop offset="100%" stop-color="#1e1b4b"/></linearGradient></defs>' +
      '<rect width="1280" height="720" fill="url(#bg)"/>' +
      '<text x="40" y="54" fill="#e2e8f0" font-family="sans-serif" font-size="28" font-weight="700">' + label + ' · Gemini 回填示例</text>' +
      '<text x="40" y="88" fill="#a78bfa" font-family="monospace" font-size="16">engine=gemini (nano-banana-3-web) | mode=4-in-1 sheet | 1280x720</text>' +
      '<g transform="translate(40,120)">' +
      '<rect x="0" y="0" width="280" height="540" rx="14" fill="#1e293b" stroke="#a78bfa" stroke-width="2"/>' +
      '<circle cx="140" cy="130" r="46" fill="#f472b6" opacity="0.85"/><rect x="86" y="190" width="108" height="220" rx="28" fill="#38bdf8" opacity="0.7"/>' +
      '<text x="140" y="505" text-anchor="middle" fill="#cbd5e1" font-family="sans-serif" font-size="20">正面 FRONT</text>' +
      '<rect x="306" y="0" width="280" height="540" rx="14" fill="#1e293b" stroke="#818cf8" stroke-width="2"/>' +
      '<circle cx="446" cy="130" r="46" fill="#f472b6" opacity="0.85"/><rect x="398" y="190" width="96" height="220" rx="26" fill="#818cf8" opacity="0.75"/>' +
      '<text x="446" y="505" text-anchor="middle" fill="#cbd5e1" font-family="sans-serif" font-size="20">四分之三 3/4</text>' +
      '<rect x="612" y="0" width="280" height="540" rx="14" fill="#1e293b" stroke="#38bdf8" stroke-width="2"/>' +
      '<circle cx="752" cy="130" r="46" fill="#f472b6" opacity="0.85"/><rect x="720" y="190" width="64" height="220" rx="22" fill="#2dd4bf" opacity="0.75"/>' +
      '<text x="752" y="505" text-anchor="middle" fill="#cbd5e1" font-family="sans-serif" font-size="20">侧面 SIDE</text>' +
      '<rect x="918" y="0" width="280" height="540" rx="14" fill="#1e293b" stroke="#c084fc" stroke-width="2"/>' +
      '<circle cx="1058" cy="130" r="46" fill="#a855f7" opacity="0.85"/><rect x="1004" y="190" width="108" height="220" rx="28" fill="#6366f1" opacity="0.75"/>' +
      '<text x="1058" y="505" text-anchor="middle" fill="#cbd5e1" font-family="sans-serif" font-size="20">背面 BACK</text>' +
      '</g></svg>';
    return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
  }

  function buildDemoAngleDataUri(name, angle, version) {
    var title = esc((name || '林默') + ' · ' + (ANGLE_LABELS[angle] || angle) + ' v' + (version || 1));
    var colors = { front: '#f472b6', side: '#38bdf8', back: '#a78bfa', detail: '#34d399' };
    var col = colors[angle] || '#a78bfa';
    var svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">' +
      '<rect width="512" height="512" fill="#0f172a"/>' +
      '<rect x="20" y="20" width="472" height="472" rx="16" fill="#1e293b" stroke="' + col + '" stroke-width="3"/>' +
      '<circle cx="256" cy="170" r="68" fill="' + col + '" opacity="0.82"/>' +
      '<rect x="176" y="262" width="160" height="150" rx="28" fill="' + col + '" opacity="0.45"/>' +
      '<text x="256" y="458" text-anchor="middle" fill="#f8fafc" font-family="sans-serif" font-size="22" font-weight="700">' + title + '</text>' +
      '</svg>';
    return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
  }

  function readCanvasCharacters() {
    var chars = [];
    try {
      var nodes = (window.state && Array.isArray(window.state.nodes)) ? window.state.nodes : [];
      nodes.forEach(function (n) {
        if (n && (n.type === 'character_card' || n.type === 'turnaround_4')) {
          var d = n.data || {};
          var promptText = String(d.prompt || d.appearance || d.description || n.title || n.id);
          chars.push({
            characterId: String(n.id),
            characterName: String(n.title || d.name || n.id),
            nodeId: String(n.id),
            nodeType: n.type,
            promptText: promptText,
          });
        }
      });
    } catch (_) {}
    if (!chars.length) {
      chars.push({
        characterId: 'n_char_1',
        characterName: '林默 · 角色卡',
        nodeId: 'n_char_1',
        nodeType: 'character_card',
        promptText: '林默，26岁都市刑警，黑色短发，深蓝风衣，冷峻神态，四视图设定板',
      });
    }
    return chars;
  }

  function getSelectedChar() {
    var list = readCanvasCharacters();
    for (var i = 0; i < list.length; i++) {
      if (list[i].characterId === uiState.selectedCharId) return list[i];
    }
    uiState.selectedCharId = list[0].characterId;
    return list[0];
  }

  function loadLocal() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed.records === 'object') {
          uiState.data = parsed;
          return;
        }
      }
    } catch (_) {}
    uiState.data = { version: 1, projectId: uiState.projectId, engine: 'gemini', engineId: 'nano-banana-3-web', records: {} };
  }

  function saveLocal() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(uiState.data));
    } catch (_) {}
  }

  function summarize(records) {
    var counts = { total: 0, pending_generation: 0, dispatched: 0, awaiting_backfill: 0, verified: 0, rejected: 0, stale: 0 };
    Object.keys(records || {}).forEach(function (k) {
      var r = records[k];
      if (!r) return;
      counts.total++;
      if (counts[r.status] !== undefined) counts[r.status]++;
    });
    return counts;
  }

  function canUseBackend() {
    return typeof location !== 'undefined' && /^https?:/i.test(location.protocol) && uiState.backendAvailable !== false;
  }

  async function apiRequest(path, method, body) {
    if (!canUseBackend()) throw new Error('offline');
    var resp = await fetch(path, {
      method: method || 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!resp.ok && resp.status >= 500) throw new Error('server_error');
    var json = await resp.json();
    uiState.backendAvailable = true;
    return json;
  }

  async function syncFromBackendOrLocal() {
    try {
      if (canUseBackend()) {
        var out = await apiRequest('/api/turnaround/status?projectId=' + encodeURIComponent(uiState.projectId), 'GET');
        if (out && out.ok && out.records) {
          uiState.data = {
            version: 1,
            projectId: uiState.projectId,
            engine: out.engine || 'gemini',
            engineId: out.engineId || 'nano-banana-3-web',
            records: out.records,
            updatedAt: out.updatedAt || null,
          };
          saveLocal();
          return;
        }
      }
    } catch (_) {
      uiState.backendAvailable = false;
    }
    loadLocal();
  }

  function setMsg(msg, kind) {
    uiState.bannerMsg = msg || '';
    uiState.bannerKind = kind || '';
  }

  async function doEnqueue() {
    var c = getSelectedChar();
    var payload = {
      projectId: uiState.projectId,
      characterId: c.characterId,
      characterName: c.characterName,
      nodeId: c.nodeId,
      mode: uiState.mode,
      engine: FIXED_ENGINE.provider,
      prompt: c.promptText,
    };
    try {
      if (canUseBackend()) {
        var res = await apiRequest('/api/turnaround/enqueue', 'POST', payload);
        if (!res.ok) { setMsg('入队失败：' + (res.message || res.error), 'err'); renderModal(); return; }
        uiState.data.records[c.characterId] = res.record;
        saveLocal();
        setMsg('已入队 Gemini 生图任务：' + res.record.taskId, 'ok');
        renderModal();
        return;
      }
    } catch (_) {
      uiState.backendAvailable = false;
    }
    var now = new Date().toISOString();
    var promptHash = computePromptHash(c.promptText);
    var taskId = makeId('ta_task');
    var existing = uiState.data.records[c.characterId];
    var rec = existing ? Object.assign({}, existing) : {
      characterId: c.characterId,
      characterName: c.characterName,
      nodeId: c.nodeId,
      takes: [],
      usedIdempotencyKeys: [],
      history: [],
      createdAt: now,
    };
    rec.mode = uiState.mode;
    rec.engine = FIXED_ENGINE.provider;
    rec.engineId = FIXED_ENGINE.engineId;
    rec.engineLabel = FIXED_ENGINE.label;
    rec.taskId = taskId;
    rec.status = 'pending_generation';
    rec.promptHash = promptHash;
    rec.currentPromptHash = promptHash;
    rec.stale = false;
    rec.staleReason = null;
    rec.updatedAt = now;
    rec.history = (rec.history || []).concat([{ action: 'enqueued', status: 'pending_generation', taskId: taskId, engine: 'gemini', promptHash: promptHash, at: now }]);
    uiState.data.records[c.characterId] = rec;
    saveLocal();
    setMsg('已入队 Gemini 生图任务（本地演示态）：' + taskId, 'ok');
    renderModal();
  }

  async function doBackfill(useDemo) {
    var c = getSelectedChar();
    var rec = uiState.data.records[c.characterId];
    if (!rec) {
      await doEnqueue();
      rec = uiState.data.records[c.characterId];
    }
    var nextVer = (rec.takes ? rec.takes.length : 0) + 1;
    var mode = uiState.mode || rec.mode || 'sheet';
    var idemKey = (uiState.draft.idempotencyKey || '').trim() || makeId('idem_' + mode + '_v' + nextVer);
    var payload = {
      projectId: uiState.projectId,
      characterId: c.characterId,
      mode: mode,
      taskId: rec.taskId,
      engine: FIXED_ENGINE.provider,
      promptHash: rec.currentPromptHash || rec.promptHash,
      idempotencyKey: idemKey,
      generatedAt: new Date().toISOString(),
    };
    if (mode === 'sheet') {
      var sheetUrl = (!useDemo && uiState.draft.url.trim()) ? uiState.draft.url.trim() : buildDemoSheetDataUri(c.characterName, nextVer);
      payload.sheet = {
        url: sheetUrl,
        format: (!useDemo && uiState.draft.format) ? uiState.draft.format : 'svg+xml',
        width: Number(uiState.draft.width) || 1280,
        height: Number(uiState.draft.height) || 720,
      };
    } else {
      payload.angles = {};
      ANGLES.forEach(function (ang) {
        payload.angles[ang] = {
          url: buildDemoAngleDataUri(c.characterName, ang, nextVer),
          format: 'svg+xml',
          width: 512,
          height: 512,
        };
      });
    }

    try {
      if (canUseBackend()) {
        var res = await apiRequest('/api/turnaround/backfill', 'POST', payload);
        if (!res.ok) { setMsg('回填校验失败：' + (res.message || res.error), 'err'); renderModal(); return; }
        uiState.data.records[c.characterId] = res.record;
        saveLocal();
        setMsg(res.duplicate ? '幂等命中：未重复覆盖 (' + idemKey + ')' : '已回填产物 ' + res.take.takeId + '（待校验通过）', 'ok');
        renderModal();
        return;
      }
    } catch (_) {
      uiState.backendAvailable = false;
    }

    // Offline validation + backfill
    if ((rec.usedIdempotencyKeys || []).indexOf(idemKey) !== -1) {
      setMsg('幂等命中：未重复覆盖 (' + idemKey + ')', 'ok');
      renderModal();
      return;
    }
    var urlToCheck = mode === 'sheet' ? payload.sheet.url : payload.angles.front.url;
    if (!urlToCheck || /^javascript:/i.test(urlToCheck)) {
      setMsg('回填校验失败：图片地址非法或缺失', 'err');
      renderModal();
      return;
    }
    if (mode === 'sheet' && (payload.sheet.width < 512 || payload.sheet.height < 256)) {
      setMsg('回填校验失败：四视图拼板尺寸过小（需 >= 512x256）', 'err');
      renderModal();
      return;
    }
    var now = new Date().toISOString();
    var takeId = 'take_v' + nextVer + '_' + Date.now().toString(36);
    var take = {
      takeId: takeId,
      version: nextVer,
      mode: mode,
      idempotencyKey: idemKey,
      taskId: rec.taskId,
      characterId: c.characterId,
      engine: FIXED_ENGINE.provider,
      engineId: FIXED_ENGINE.engineId,
      generatedAt: now,
      promptHash: payload.promptHash,
      artifacts: mode === 'sheet'
        ? { sheet: Object.assign({}, payload.sheet, { aspectRatio: Number((payload.sheet.width / payload.sheet.height).toFixed(3)) }), angles: {} }
        : { sheet: null, angles: payload.angles },
      validation: { ok: true, mode: mode, warnings: [] },
      reviewStatus: 'pending',
    };
    rec.mode = mode;
    rec.status = 'awaiting_backfill';
    rec.activeTakeId = takeId;
    rec.activeTakeVersion = nextVer;
    rec.takes = (rec.takes || []).concat([take]);
    rec.usedIdempotencyKeys = (rec.usedIdempotencyKeys || []).concat([idemKey]);
    rec.validation = take.validation;
    rec.stale = false;
    rec.updatedAt = now;
    rec.history = (rec.history || []).concat([{ action: 'backfilled', status: 'awaiting_backfill', takeId: takeId, version: nextVer, idempotencyKey: idemKey, at: now }]);
    saveLocal();
    uiState.draft.idempotencyKey = '';
    setMsg('已回填产物 ' + takeId + '（本地演示态，待校验通过）', 'ok');
    renderModal();
  }

  async function doVerify() {
    var c = getSelectedChar();
    var rec = uiState.data.records[c.characterId];
    if (!rec || !rec.activeTakeId) { setMsg('尚无可校验的回填产物', 'err'); renderModal(); return; }
    if (rec.stale) { setMsg('当前为 STALE 状态，请先重新入队生成', 'err'); renderModal(); return; }
    try {
      if (canUseBackend()) {
        var res = await apiRequest('/api/turnaround/verify', 'POST', { projectId: uiState.projectId, characterId: c.characterId, verifiedBy: 'studio_user' });
        if (!res.ok) { setMsg('校验通过失败：' + (res.message || res.error), 'err'); renderModal(); return; }
        uiState.data.records[c.characterId] = res.record;
        saveLocal();
        setMsg('已人工确认通过（verified）', 'ok');
        renderModal();
        return;
      }
    } catch (_) { uiState.backendAvailable = false; }
    var now = new Date().toISOString();
    rec.status = 'verified';
    rec.takes = (rec.takes || []).map(function (t) {
      return t.takeId === rec.activeTakeId ? Object.assign({}, t, { reviewStatus: 'verified', verifiedAt: now }) : t;
    });
    rec.updatedAt = now;
    saveLocal();
    setMsg('已人工确认通过（verified，本地演示态）', 'ok');
    renderModal();
  }

  async function doReject(requeue) {
    var c = getSelectedChar();
    var rec = uiState.data.records[c.characterId];
    if (!rec) { setMsg('尚无四视图记录', 'err'); renderModal(); return; }
    try {
      if (canUseBackend()) {
        var res = await apiRequest('/api/turnaround/reject', 'POST', {
          projectId: uiState.projectId,
          characterId: c.characterId,
          reason: requeue ? '人工打回重跑' : '人工打回',
          requeue: Boolean(requeue),
        });
        if (!res.ok) { setMsg('打回失败：' + (res.message || res.error), 'err'); renderModal(); return; }
        uiState.data.records[c.characterId] = res.record;
        saveLocal();
        setMsg(requeue ? '已打回并重新入队 Gemini：' + res.record.taskId : '已打回（rejected）', 'ok');
        renderModal();
        return;
      }
    } catch (_) { uiState.backendAvailable = false; }
    var now = new Date().toISOString();
    rec.status = requeue ? 'pending_generation' : 'rejected';
    if (requeue) rec.taskId = makeId('ta_task');
    rec.lastRejectReason = requeue ? '人工打回重跑' : '人工打回';
    rec.takes = (rec.takes || []).map(function (t) {
      return t.takeId === rec.activeTakeId ? Object.assign({}, t, { reviewStatus: 'rejected', rejectedAt: now }) : t;
    });
    rec.updatedAt = now;
    saveLocal();
    setMsg(requeue ? '已打回并重新入队 Gemini：' + rec.taskId : '已打回（rejected）', 'ok');
    renderModal();
  }

  async function doRollback(takeId) {
    var c = getSelectedChar();
    var rec = uiState.data.records[c.characterId];
    if (!rec) return;
    try {
      if (canUseBackend()) {
        var res = await apiRequest('/api/turnaround/rollback', 'POST', { projectId: uiState.projectId, characterId: c.characterId, takeId: takeId });
        if (!res.ok) { setMsg('回退失败：' + (res.message || res.error), 'err'); renderModal(); return; }
        uiState.data.records[c.characterId] = res.record;
        saveLocal();
        setMsg('已回退到版本 v' + res.take.version, 'ok');
        renderModal();
        return;
      }
    } catch (_) { uiState.backendAvailable = false; }
    var target = (rec.takes || []).find(function (t) { return t.takeId === takeId; });
    if (!target) return;
    rec.activeTakeId = target.takeId;
    rec.activeTakeVersion = target.version;
    rec.mode = target.mode;
    rec.status = target.promptHash !== rec.currentPromptHash ? 'stale' : (target.reviewStatus === 'verified' ? 'verified' : 'awaiting_backfill');
    rec.stale = target.promptHash !== rec.currentPromptHash;
    saveLocal();
    setMsg('已回退到版本 v' + target.version + '（本地演示态）', 'ok');
    renderModal();
  }

  async function doSimulateStale() {
    var c = getSelectedChar();
    var rec = uiState.data.records[c.characterId];
    if (!rec) { setMsg('请先入队并回填后再测试 STALE 联动', 'err'); renderModal(); return; }
    var newPrompt = c.promptText + ' [外观设定变更 ' + Date.now().toString(36) + ']';
    try {
      if (canUseBackend()) {
        var res = await apiRequest('/api/turnaround/check-stale', 'POST', { projectId: uiState.projectId, characterId: c.characterId, prompt: newPrompt });
        if (!res.ok) { setMsg('STALE 检测失败：' + (res.message || res.error), 'err'); renderModal(); return; }
        uiState.data.records[c.characterId] = res.record;
        saveLocal();
        setMsg('检测到 promptHash 不一致，已自动标记 STALE', 'ok');
        renderModal();
        return;
      }
    } catch (_) { uiState.backendAvailable = false; }
    rec.currentPromptHash = computePromptHash(newPrompt);
    rec.stale = rec.currentPromptHash !== rec.promptHash;
    if (rec.stale) {
      rec.status = 'stale';
      rec.staleReason = 'prompt_hash_mismatch';
      rec.staleDetectedAt = new Date().toISOString();
    }
    saveLocal();
    setMsg('检测到 promptHash 不一致，已自动标记 STALE（本地演示态）', 'ok');
    renderModal();
  }

  function renderPreviewHtml(rec) {
    if (!rec || !rec.activeTakeId || !rec.takes || !rec.takes.length) {
      return '<div style="font-size:12px;color:#94a3b8;">尚未回填四视图真图。点击上方「模拟回填真图」或手动填写图片地址回填。</div>';
    }
    var active = rec.takes.find(function (t) { return t.takeId === rec.activeTakeId; }) || rec.takes[rec.takes.length - 1];
    if (active.mode === 'angles' && active.artifacts && active.artifacts.angles) {
      var cols = ANGLES.map(function (ang) {
        var item = active.artifacts.angles[ang];
        return '<div class="tb-angle-slot">' +
          '<img src="' + esc(item ? item.url : '') + '" alt="' + esc(ang) + '" />' +
          '<span class="tb-angle-label">' + esc(ANGLE_LABELS[ang]) + (item ? (' · ' + item.width + 'x' + item.height) : '') + '</span>' +
          '</div>';
      }).join('');
      return '<div class="tb-angles-grid">' + cols + '</div>';
    }
    var sheet = active.artifacts && active.artifacts.sheet;
    if (!sheet) return '<div style="font-size:12px;color:#94a3b8;">无拼板预览</div>';
    return '<img class="tb-preview-sheet" src="' + esc(sheet.url) + '" alt="turnaround sheet preview" />' +
      '<div style="font-size:11px;color:#94a3b8;">格式: ' + esc(sheet.format) + ' · 尺寸: ' + esc(sheet.width + '×' + sheet.height) + ' · 宽高比: ' + esc(sheet.aspectRatio) + '</div>';
  }

  function renderModal() {
    var body = document.getElementById('turnaroundBackfillBody');
    if (!body) return;
    var chars = readCanvasCharacters();
    var selected = getSelectedChar();
    var rec = uiState.data.records[selected.characterId] || null;
    var summary = summarize(uiState.data.records);
    var statusKey = rec ? rec.status : 'none';
    var storageLabel = canUseBackend() ? '后端持久化 (/api/turnaround/*)' : '离线 localStorage 降级演示态';

    var charListHtml = chars.map(function (c) {
      var r = uiState.data.records[c.characterId];
      var st = r ? r.status : 'none';
      return '<button type="button" class="tb-char-item' + (c.characterId === selected.characterId ? ' active' : '') + '" data-tb-char="' + esc(c.characterId) + '">' +
        '<span class="tb-char-name">' + esc(c.characterName) + '</span>' +
        '<span class="tb-char-meta"><span>' + esc(c.nodeType) + '</span><span class="tb-status-pill tb-status-' + esc(st) + '">' + esc(STATUS_LABELS[st] || st) + '</span></span>' +
        '</button>';
    }).join('');

    var takesHtml = '';
    if (rec && Array.isArray(rec.takes) && rec.takes.length > 0) {
      takesHtml = rec.takes.slice().reverse().map(function (t) {
        var isAct = t.takeId === rec.activeTakeId;
        return '<div class="tb-take-row' + (isAct ? ' active' : '') + '">' +
          '<div><strong>v' + esc(t.version) + '</strong> · ' + esc(t.mode === 'angles' ? '分角度' : '四视图拼板') +
          ' · <code>' + esc(t.takeId) + '</code> · <span class="tb-status-pill tb-status-' + esc(t.reviewStatus === 'verified' ? 'verified' : (t.reviewStatus === 'rejected' ? 'rejected' : 'awaiting_backfill')) + '">' + esc(t.reviewStatus) + '</span></div>' +
          '<div style="display:flex;align-items:center;gap:6px;">' +
          '<span style="color:#94a3b8;">' + esc(String(t.promptHash || '').slice(0, 11)) + '</span>' +
          (isAct ? '<span style="color:#a78bfa;font-weight:600;">当前版本</span>' : '<button type="button" class="tb-btn" data-tb-rollback="' + esc(t.takeId) + '">回退此版本</button>') +
          '</div></div>';
      }).join('');
    } else {
      takesHtml = '<div style="font-size:11px;color:#94a3b8;">暂无历史版本</div>';
    }

    body.innerHTML =
      '<div class="tb-engine-banner">' +
        '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
          '<span class="tb-engine-badge">固定生图引擎：Gemini · ' + esc(FIXED_ENGINE.engineId) + '</span>' +
          '<span style="color:#94a3b8;">遵循 P1 固定映射（subscription-first，不改四视图提示词模板）</span>' +
        '</div>' +
        '<span style="font-size:11px;color:#a5b4fc;">' + esc(storageLabel) + '</span>' +
      '</div>' +
      (uiState.bannerMsg ? '<div class="tb-msg ' + esc(uiState.bannerKind) + '">' + esc(uiState.bannerMsg) + '</div>' : '') +
      '<div class="tb-summary-grid">' +
        '<div class="tb-stat-card"><span class="tb-stat-label">已追踪角色</span><span class="tb-stat-value">' + summary.total + '</span></div>' +
        '<div class="tb-stat-card"><span class="tb-stat-label">待生成</span><span class="tb-stat-value">' + summary.pending_generation + '</span></div>' +
        '<div class="tb-stat-card"><span class="tb-stat-label">已派发/待校验</span><span class="tb-stat-value">' + (summary.dispatched + summary.awaiting_backfill) + '</span></div>' +
        '<div class="tb-stat-card"><span class="tb-stat-label">已通过</span><span class="tb-stat-value" style="color:#86efac;">' + summary.verified + '</span></div>' +
        '<div class="tb-stat-card"><span class="tb-stat-label">已打回</span><span class="tb-stat-value" style="color:#fda4af;">' + summary.rejected + '</span></div>' +
        '<div class="tb-stat-card"><span class="tb-stat-label">STALE 待刷新</span><span class="tb-stat-value" style="color:#fdba74;">' + summary.stale + '</span></div>' +
      '</div>' +
      '<div class="tb-layout">' +
        '<div class="tb-panel">' +
          '<div class="tb-panel-title"><span>角色 / 四视图节点</span><span>' + chars.length + ' 项</span></div>' +
          '<div class="tb-char-list">' + charListHtml + '</div>' +
        '</div>' +
        '<div class="tb-panel">' +
          '<div class="tb-panel-title">' +
            '<span>' + esc(selected.characterName) + '</span>' +
            '<span class="tb-status-pill tb-status-' + esc(statusKey) + '">' + esc(STATUS_LABELS[statusKey] || statusKey) + '</span>' +
          '</div>' +
          (rec && rec.stale ? '<div class="tb-stale-alert"><strong>⚠ STALE：</strong>角色外观设定或提示词发生变化，导致 <code>promptHash</code> 不一致（产物 ' + esc(rec.promptHash) + ' vs 当前 ' + esc(rec.currentPromptHash) + '）。请重新入队生成。</div>' : '') +
          '<div class="tb-kv-grid">' +
            '<div class="tb-kv"><div class="tb-kv-label">任务 ID (taskId)</div><div class="tb-kv-value">' + esc(rec ? rec.taskId : '—') + '</div></div>' +
            '<div class="tb-kv"><div class="tb-kv-label">引擎锁定</div><div class="tb-kv-value">gemini / nano-banana-3-web</div></div>' +
            '<div class="tb-kv"><div class="tb-kv-label">产物 promptHash</div><div class="tb-kv-value">' + esc(rec ? rec.promptHash : computePromptHash(selected.promptText)) + '</div></div>' +
            '<div class="tb-kv"><div class="tb-kv-label">当前版本 / 回填次数</div><div class="tb-kv-value">' + esc(rec ? ('v' + (rec.activeTakeVersion || 0) + ' / ' + (rec.takes ? rec.takes.length : 0) + ' takes') : '0 takes') + '</div></div>' +
          '</div>' +
          '<div class="tb-actions">' +
            '<select id="tbModeSelect" class="tb-btn" style="font-weight:500;">' +
              '<option value="sheet"' + (uiState.mode === 'sheet' ? ' selected' : '') + '>单张四视图拼板 (sheet)</option>' +
              '<option value="angles"' + (uiState.mode === 'angles' ? ' selected' : '') + '>分角度 (front/side/back/detail)</option>' +
            '</select>' +
            '<button type="button" class="tb-btn tb-btn-primary" id="btnTbEnqueue">入队生成（Gemini）</button>' +
            '<button type="button" class="tb-btn" id="btnTbDemoBackfill">模拟回填真图</button>' +
            '<button type="button" class="tb-btn tb-btn-ok" id="btnTbVerify">校验通过</button>' +
            '<button type="button" class="tb-btn tb-btn-danger" id="btnTbRejectRerun">打回重跑</button>' +
            '<button type="button" class="tb-btn tb-btn-warn" id="btnTbSimStale">模拟提示词变更 (STALE)</button>' +
          '</div>' +
          '<div class="tb-preview-box">' + renderPreviewHtml(rec) + '</div>' +
          '<div class="tb-form-row">' +
            '<div class="tb-field"><label>手动回填图片 URL / 路径</label><input id="tbInputUrl" type="text" placeholder="https://... 或 data:image/..." value="' + esc(uiState.draft.url) + '"/></div>' +
            '<div class="tb-field"><label>格式</label><input id="tbInputFormat" type="text" value="' + esc(uiState.draft.format) + '"/></div>' +
            '<div class="tb-field"><label>宽 (px)</label><input id="tbInputWidth" type="number" value="' + esc(uiState.draft.width) + '"/></div>' +
            '<div class="tb-field"><label>高 (px)</label><input id="tbInputHeight" type="number" value="' + esc(uiState.draft.height) + '"/></div>' +
            '<div class="tb-field"><label>幂等键 (idempotencyKey)</label><input id="tbInputIdem" type="text" placeholder="自动生成防重复" value="' + esc(uiState.draft.idempotencyKey) + '"/></div>' +
          '</div>' +
          '<div class="tb-actions">' +
            '<button type="button" class="tb-btn" id="btnTbManualBackfill">按表单手动回填</button>' +
            '<div class="tb-validation-box" style="flex:1;">' +
              '<span>校验项：URL/路径安全 ✓</span>' +
              '<span>格式 (png/jpeg/webp/svg) ✓</span>' +
              '<span>尺寸/宽高比 ✓</span>' +
              '<span>来源绑定 (taskId/characterId/gemini/promptHash) ✓</span>' +
              '<span>幂等键防覆盖 ✓</span>' +
            '</div>' +
          '</div>' +
          '<div class="tb-panel-title" style="margin-top:4px;"><span>历史版本 (Take History)</span><span>' + esc(rec && rec.takes ? rec.takes.length : 0) + ' 个版本</span></div>' +
          '<div class="tb-take-list">' + takesHtml + '</div>' +
        '</div>' +
      '</div>';

    bindInnerEvents();
  }

  function bindInnerEvents() {
    var modeSel = document.getElementById('tbModeSelect');
    if (modeSel) {
      modeSel.addEventListener('change', function () {
        uiState.mode = modeSel.value === 'angles' ? 'angles' : 'sheet';
        renderModal();
      });
    }
    var urlEl = document.getElementById('tbInputUrl');
    if (urlEl) urlEl.addEventListener('input', function () { uiState.draft.url = urlEl.value; });
    var fmtEl = document.getElementById('tbInputFormat');
    if (fmtEl) fmtEl.addEventListener('input', function () { uiState.draft.format = fmtEl.value; });
    var wEl = document.getElementById('tbInputWidth');
    if (wEl) wEl.addEventListener('input', function () { uiState.draft.width = Number(wEl.value) || 0; });
    var hEl = document.getElementById('tbInputHeight');
    if (hEl) hEl.addEventListener('input', function () { uiState.draft.height = Number(hEl.value) || 0; });
    var idemEl = document.getElementById('tbInputIdem');
    if (idemEl) idemEl.addEventListener('input', function () { uiState.draft.idempotencyKey = idemEl.value; });

    var btnEnq = document.getElementById('btnTbEnqueue');
    if (btnEnq) btnEnq.addEventListener('click', function () { doEnqueue(); });
    var btnDemo = document.getElementById('btnTbDemoBackfill');
    if (btnDemo) btnDemo.addEventListener('click', function () { doBackfill(true); });
    var btnManual = document.getElementById('btnTbManualBackfill');
    if (btnManual) btnManual.addEventListener('click', function () { doBackfill(false); });
    var btnVerify = document.getElementById('btnTbVerify');
    if (btnVerify) btnVerify.addEventListener('click', function () { doVerify(); });
    var btnReject = document.getElementById('btnTbRejectRerun');
    if (btnReject) btnReject.addEventListener('click', function () { doReject(true); });
    var btnStale = document.getElementById('btnTbSimStale');
    if (btnStale) btnStale.addEventListener('click', function () { doSimulateStale(); });

    document.querySelectorAll('[data-tb-char]').forEach(function (el) {
      el.addEventListener('click', function () {
        uiState.selectedCharId = el.getAttribute('data-tb-char') || '';
        setMsg('', '');
        renderModal();
      });
    });
    document.querySelectorAll('[data-tb-rollback]').forEach(function (el) {
      el.addEventListener('click', function () {
        doRollback(el.getAttribute('data-tb-rollback'));
      });
    });
  }

  function openModal(characterId) {
    var modal = document.getElementById('turnaroundBackfillModal');
    if (!modal) return;
    if (characterId) uiState.selectedCharId = String(characterId);
    modal.classList.add('open');
    setMsg('', '');
    syncFromBackendOrLocal().then(function () { renderModal(); });
  }

  function closeModal() {
    var modal = document.getElementById('turnaroundBackfillModal');
    if (modal) modal.classList.remove('open');
  }

  function injectNodeQuickButtons() {
    try {
      var nodes = document.querySelectorAll('.node[data-type="character_card"], .node[data-type="turnaround_4"]');
      nodes.forEach(function (nodeEl) {
        if (nodeEl.querySelector('.tb-node-btn')) return;
        var header = nodeEl.querySelector('.node-header, .node-title, .node-head');
        if (!header) return;
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'tb-node-btn';
        btn.textContent = '四视图回填';
        btn.title = '打开四视图真图生成回填协议面板';
        btn.addEventListener('click', function (ev) {
          ev.stopPropagation();
          var nid = nodeEl.getAttribute('data-id') || nodeEl.id || '';
          openModal(nid);
        });
        header.appendChild(btn);
      });
    } catch (_) {}
  }

  function init() {
    var btnOpen = document.getElementById('btnTurnaroundBackfill');
    if (btnOpen) btnOpen.addEventListener('click', function () { openModal(); });
    var btnClose = document.getElementById('btnCloseTurnaroundBackfill');
    if (btnClose) btnClose.addEventListener('click', closeModal);
    var modal = document.getElementById('turnaroundBackfillModal');
    if (modal) {
      modal.addEventListener('click', function (ev) {
        if (ev.target === modal) closeModal();
      });
    }
    loadLocal();
    injectNodeQuickButtons();
    setInterval(injectNodeQuickButtons, 2000);
  }

  window.openTurnaroundBackfillModal = openModal;
  window.closeTurnaroundBackfillModal = closeModal;
  window.turnaroundBackfill = {
    open: openModal,
    close: closeModal,
    enqueue: doEnqueue,
    backfillDemo: function () { return doBackfill(true); },
    verify: doVerify,
    rejectRerun: function () { return doReject(true); },
    simulateStale: doSimulateStale,
    getState: function () { return uiState.data; },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
