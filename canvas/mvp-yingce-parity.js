/* ReelNode MVP - mvp-yingce-parity.js
 * Implements Yingce-parity UI modules (subscription-first, zero external paid APIs):
 * - Feature #2: Cross-project Asset Library (角色库 / 场景库 / 风格板) with localStorage + server sync
 * - Feature #3: One-click AI Action Menu (角色卡提取 / 场景卡提取 / 分镜规划 / 分镜修复)
 * - Feature #4: Marquee Box Selection + Minimap Click/Drag Pan + Validated Canvas JSON Import
 * - Feature #5: Unified 4-Modality Generation Task Queue (文本 / 图片 / 视频 / 音频, default cap 3)
 */
'use strict';

(function () {
  const ASSET_LIB_KEY = 'reelnode_asset_library_v1';
  const QUEUE_KEY = 'reelnode_unified_queue_v1';
  const DEFAULT_CONCURRENCY_CAP = 3;

  const LIB_CATS = [
    { id: 'character', label: '角色库' },
    { id: 'scene', label: '场景库' },
    { id: 'style', label: '风格板' },
  ];
  const QUEUE_MODS = [
    { id: 'all', label: '全部' },
    { id: 'text', label: '文本' },
    { id: 'image', label: '图片' },
    { id: 'video', label: '视频' },
    { id: 'audio', label: '音频' },
  ];
  const MOD_LABEL = { text: '文本', image: '图片', video: '视频', audio: '音频' };
  const STATUS_LABEL = { queued: '排队中', running: '执行中', succeeded: '已完成', failed: '失败', cancelled: '已取消' };

  let activeLibCat = 'character';
  let activeQueueMod = 'all';
  let boxSelectMode = false;
  let marqueeStart = null;
  let minimapDragging = false;
  let assetLibItems = [];
  let queueTasks = [];
  let lastBackendError = '';

  function getBackendBaseUrl() {
    const fn = (typeof window !== 'undefined' && typeof window.getSafeLocalBackendBase === 'function')
      ? window.getSafeLocalBackendBase
      : (typeof getSafeLocalBackendBase === 'function' ? getSafeLocalBackendBase : null);
    if (fn) return fn({ allowEmpty: true, silent: false });
    const inp = document.getElementById('sseBackendUrl');
    const raw = (inp && inp.value.trim()) || '';
    if (!raw) return '';
    const loopbackIpv4 = ['127', '0', '0', '1'].join('.');
    try {
      const u = new URL(raw);
      const ok = (u.protocol === 'http:' || u.protocol === 'https:')
        && [loopbackIpv4, 'localhost', '::1', '[::1]'].includes(u.hostname.toLowerCase());
      if (!ok) {
        if (typeof toast === 'function') toast(`⚠ 已拒绝非本机 loopback 后端地址（仅允许 localhost / ${loopbackIpv4} / ::1）`);
        return '';
      }
      return raw.replace(/\/+$/, '');
    } catch {
      return '';
    }
  }

  function safeHtml(s) {
    return typeof escapeHtml === 'function'
      ? escapeHtml(s)
      : String(s ?? '').replace(/[&<>'"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function safeAttr(s) {
    return typeof escapeAttr === 'function' ? escapeAttr(s) : safeHtml(s);
  }

  // ---------------------------------------------------------------------------
  // Feature #2: Cross-project Asset Library
  // ---------------------------------------------------------------------------
  function loadLocalAssetLib() {
    try {
      const raw = localStorage.getItem(ASSET_LIB_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [];
  }

  function saveLocalAssetLib(items) {
    try {
      localStorage.setItem(ASSET_LIB_KEY, JSON.stringify(items));
    } catch {}
  }

  async function refreshAssetLibrary() {
    const base = getBackendBaseUrl();
    if (base && location.protocol !== 'file:') {
      try {
        const r = await fetch(`${base}/api/asset-library`);
        if (r.ok) {
          const data = await r.json();
          if (Array.isArray(data.items)) {
            assetLibItems = data.items;
            saveLocalAssetLib(assetLibItems);
            renderAssetLibrary();
            return;
          }
        }
      } catch (e) { lastBackendError = e.message; }
    }
    assetLibItems = loadLocalAssetLib();
    renderAssetLibrary();
  }

  function findLocalLibRefs(item) {
    if (!item || !state || !Array.isArray(state.nodes)) return [];
    const slot = String(item.slotTag || '').trim().replace(/^@+/, '');
    return state.nodes.filter((n) => {
      const d = n.data || {};
      if (d.libraryAssetId && d.libraryAssetId === item.id) return true;
      if (slot && String(d.slotTag || '').trim().replace(/^@+/, '') === slot) return true;
      if (slot && String(d.prompt || '').includes('@' + slot)) return true;
      return item.title && n.title === item.title;
    });
  }

  function nodeToLibraryItem(node) {
    const category = node.type === 'character_card' ? 'character'
      : (node.type === 'scene_card' ? 'scene' : 'style');
    const d = node.data || {};
    const summary = category === 'character'
      ? [d.lockChecklist && d.lockChecklist.appearance, d.lockChecklist && d.lockChecklist.outfit, d.dubbingInstruction ? ('配音:' + d.dubbingInstruction) : ''].filter(Boolean).join(' · ')
      : category === 'scene'
        ? [d.lockChecklist && d.lockChecklist.timeOfDay, d.lockChecklist && d.lockChecklist.layout, d.lockChecklist && d.lockChecklist.lighting].filter(Boolean).join(' · ')
        : String(d.prompt || d.style || d.lockNotes || '').slice(0, 80);
    return {
      id: `lib_${category}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      category,
      title: node.title || (category === 'character' ? '未命名角色' : (category === 'scene' ? '未命名场景' : '未命名风格')),
      slotTag: String(d.slotTag || node.title || '').trim().replace(/^@+/, ''),
      summary: summary || '跨项目复用资产',
      imageUrl: String(d.imageUrl || ''),
      data: JSON.parse(JSON.stringify(d)),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  async function saveCanvasNodeToAssetLibrary(nodeId) {
    const node = state.nodes.find((n) => n.id === nodeId)
      || state.nodes.find((n) => selectedIds.has(n.id));
    if (!node) { toast('请先选中一个角色卡 / 场景卡 / 文本风格节点'); return; }
    const item = nodeToLibraryItem(node);
    const base = getBackendBaseUrl();
    if (base && location.protocol !== 'file:') {
      try {
        const r = await fetch(`${base}/api/asset-library`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(item),
        });
        if (r.ok) {
          const res = await r.json();
          if (res.item) Object.assign(item, res.item);
        }
      } catch {}
    }
    assetLibItems = loadLocalAssetLib();
    assetLibItems.unshift(item);
    saveLocalAssetLib(assetLibItems);
    activeLibCat = item.category;
    renderAssetLibrary();
    toast(`已保存到${LIB_CATS.find((c) => c.id === item.category)?.label || '资产库'}：「${item.title}」`);
    if (typeof logActivity === 'function') logActivity(`跨项目资产库已收录：${item.title}`);
  }

  function importLibraryItemToCanvas(itemId) {
    const item = assetLibItems.find((i) => i.id === itemId);
    if (!item) return;
    pushHistory();
    const type = item.category === 'character' ? 'character_card' : (item.category === 'scene' ? 'scene_card' : 'text');
    const id = uid(type);
    const clonedData = JSON.parse(JSON.stringify(item.data || {}));
    clonedData.libraryAssetId = item.id;
    if (type === 'character_card') {
      if (clonedData.voiceSampleUrl === undefined) clonedData.voiceSampleUrl = '';
      if (clonedData.voiceSampleLabel === undefined) clonedData.voiceSampleLabel = '';
      if (clonedData.dubbingInstruction === undefined) clonedData.dubbingInstruction = '';
    }
    if (!clonedData.slotTag && type !== 'text') clonedData.slotTag = item.slotTag || item.title;
    const slot = typeof findNextFreeSwimlaneSlot === 'function'
      ? findNextFreeSwimlaneSlot({ type, title: item.title, data: clonedData }, state.nodes)
      : { x: 40 + state.nodes.length * 24, y: 40 + state.nodes.length * 24 };
    const newNode = {
      id,
      type,
      title: item.title,
      x: slot.x,
      y: slot.y,
      data: clonedData,
    };
    state.nodes.push(newNode);
    selectedIds = new Set([id]);
    renderAll();
    saveLocal();
    toast(`已导入「${item.title}」到泳道`);
    if (typeof logActivity === 'function') logActivity(`从资产库导入：${item.title}`);
  }

  async function deleteLibraryItem(itemId, force = false) {
    const item = assetLibItems.find((i) => i.id === itemId);
    if (!item) return;
    const refs = findLocalLibRefs(item);
    const warnEl = document.getElementById('assetLibWarn');
    if (refs.length > 0 && !force) {
      if (warnEl) {
        warnEl.style.display = 'block';
        warnEl.innerHTML = `⚠ 「${safeHtml(item.title)}」仍被当前画布 ${refs.length} 个节点引用（${refs.map((r) => safeHtml(r.title)).join('、')}）。<button class="btn btn-sm btn-danger" style="margin-left:8px;" data-force-del="${safeAttr(item.id)}">确认强制删除</button>`;
        const fbtn = warnEl.querySelector('[data-force-del]');
        if (fbtn) fbtn.addEventListener('click', () => deleteLibraryItem(itemId, true));
      }
      return;
    }
    const base = getBackendBaseUrl();
    if (base && location.protocol !== 'file:') {
      try {
        await fetch(`${base}/api/asset-library/remove`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: itemId, nodes: state.nodes, force: true }),
        });
      } catch {}
    }
    assetLibItems = assetLibItems.filter((i) => i.id !== itemId);
    saveLocalAssetLib(assetLibItems);
    if (warnEl) warnEl.style.display = 'none';
    renderAssetLibrary();
    toast(`已从资产库删除「${item.title}」`);
  }

  function renderAssetLibrary() {
    const body = document.getElementById('assetLibBody');
    if (!body) return;
    const counts = {
      character: assetLibItems.filter((i) => i.category === 'character').length,
      scene: assetLibItems.filter((i) => i.category === 'scene').length,
      style: assetLibItems.filter((i) => i.category === 'style').length,
    };
    const list = assetLibItems.filter((i) => i.category === activeLibCat);
    body.innerHTML = `
      <div class="yp-tabs">
        ${LIB_CATS.map((c) => `<button type="button" class="yp-tab ${activeLibCat === c.id ? 'active' : ''}" data-lib-cat="${c.id}">${c.label} (${counts[c.id] || 0})</button>`).join('')}
      </div>
      <div id="assetLibWarn" class="yp-warn-banner" style="display:none;"></div>
      <div style="display:flex;gap:6px;margin-bottom:10px;flex-wrap:wrap;">
        <button type="button" class="btn btn-sm btn-primary" id="btnLibSaveSelected">保存选中节点到库</button>
        <button type="button" class="btn btn-sm" id="btnLibSaveStyle">新增风格板条目</button>
      </div>
      <div class="yp-list">
        ${list.length ? list.map((item) => {
          const refCount = findLocalLibRefs(item).length;
          return `
            <div class="yp-card">
              <div class="yp-card-meta">
                <div class="yp-card-title">${safeHtml(item.title)} ${refCount > 0 ? `<span class="voice-state-badge has-audio">引用 ${refCount}</span>` : ''}</div>
                <div class="yp-card-sub">${safeHtml(item.summary || '@' + (item.slotTag || item.title))}</div>
              </div>
              <div class="yp-card-actions">
                <button type="button" class="btn btn-sm btn-primary" data-lib-import="${safeAttr(item.id)}">导入画布</button>
                <button type="button" class="btn btn-sm btn-danger" data-lib-del="${safeAttr(item.id)}">删除</button>
              </div>
            </div>`;
        }).join('') : `<div class="yp-empty">当前「${LIB_CATS.find((c) => c.id === activeLibCat)?.label || ''}」暂无资产，可点击上方按钮收录当前画布节点。</div>`}
      </div>
    `;
    body.querySelectorAll('[data-lib-cat]').forEach((b) => {
      b.addEventListener('click', () => { activeLibCat = b.dataset.libCat; renderAssetLibrary(); });
    });
    const saveSelBtn = body.querySelector('#btnLibSaveSelected');
    if (saveSelBtn) saveSelBtn.addEventListener('click', () => saveCanvasNodeToAssetLibrary());
    const saveStyleBtn = body.querySelector('#btnLibSaveStyle');
    if (saveStyleBtn) saveStyleBtn.addEventListener('click', () => {
      const textNode = state.nodes.find((n) => n.type === 'text');
      const title = textNode ? `${textNode.title} · 风格` : `风格预设 ${counts.style + 1}`;
      const prompt = textNode && textNode.data ? String(textNode.data.prompt || '') : '高对比电影感色调，干净光影层次（待填）';
      const item = {
        id: `lib_style_${Date.now().toString(36)}`,
        category: 'style',
        title,
        slotTag: title,
        summary: prompt.slice(0, 80),
        data: { prompt, style: (textNode && textNode.data && textNode.data.style) || '' },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      assetLibItems.unshift(item);
      saveLocalAssetLib(assetLibItems);
      activeLibCat = 'style';
      renderAssetLibrary();
      toast(`已新增风格板：「${title}」`);
    });
    body.querySelectorAll('[data-lib-import]').forEach((b) => {
      b.addEventListener('click', () => importLibraryItemToCanvas(b.dataset.libImport));
    });
    body.querySelectorAll('[data-lib-del]').forEach((b) => {
      b.addEventListener('click', () => deleteLibraryItem(b.dataset.libDel, false));
    });
  }

  function openAssetLibrary() {
    const modal = document.getElementById('assetLibModal');
    if (!modal) return;
    modal.classList.add('open');
    refreshAssetLibrary();
  }

  // ---------------------------------------------------------------------------
  // Feature #5: Unified 4-Modality Generation Task Queue
  // ---------------------------------------------------------------------------
  const LOCAL_EXECUTOR_ID = 'browser-exec-local';
  const DEFAULT_MAX_ATTEMPTS = 3;
  const FIXED_ENGINES = {
    image: { provider: 'gemini', engineId: 'nano-banana-3-web', label: 'Gemini（生图）' },
    video: { provider: 'flow', engineId: 'flow-veo-web', label: 'Flow（视频）' },
    text: { provider: 'gemini', engineId: 'gemini-web-text', label: 'Gemini（文本）' },
    audio: { provider: 'gemini', engineId: 'gemini-web-audio', label: 'Gemini（音频）' },
  };
  const PHASE_LABEL = {
    queued: '排队中',
    claimed: '已领取',
    running: '执行中',
    retry_wait: '退避重试',
    paused: '已暂停',
    completed: '已完成',
    failed: '失败',
    cancelled: '已取消',
  };
  const FAIL_LABEL = {
    transient: '瞬时故障',
    auth: '登录态失效',
    quota: '配额耗尽',
    content_policy: '审核拦截',
    invalid_input: '参数错误',
    unknown: '未知错误',
  };

  const GPT_IMAGE_OVERRIDE = {
    id: 'gpt-image',
    provider: 'openai',
    engineId: 'gpt-image-1',
    label: 'GPT 生图',
    displayLabel: 'Override · GPT 生图',
    mode: 'override',
  };

  function getFixedEngineLocal(modality) {
    const key = String(modality || 'text').toLowerCase();
    return FIXED_ENGINES[key] || FIXED_ENGINES.text;
  }

  function normalizeOverrideLocal(raw) {
    const v = String(raw || '').trim().toLowerCase();
    if (v === 'gpt-image' || v === 'gpt-image-1' || v === 'gpt_image' || v === 'gptimage') return 'gpt-image';
    return '';
  }

  function resolveLocalTaskEngine(modality, rawOverride) {
    const mod = String(modality || 'text').toLowerCase();
    const ov = normalizeOverrideLocal(rawOverride);
    if (mod === 'image' && ov === 'gpt-image') {
      return {
        provider: GPT_IMAGE_OVERRIDE.provider,
        engineId: GPT_IMAGE_OVERRIDE.engineId,
        effectiveEngine: GPT_IMAGE_OVERRIDE.id,
        engineLabel: GPT_IMAGE_OVERRIDE.label,
        displayLabel: GPT_IMAGE_OVERRIDE.displayLabel,
        engineOverride: GPT_IMAGE_OVERRIDE.id,
        overrideApplied: true,
        mode: GPT_IMAGE_OVERRIDE.mode,
      };
    }
    const fixed = getFixedEngineLocal(mod);
    return {
      provider: fixed.provider,
      engineId: fixed.engineId,
      effectiveEngine: fixed.engineId,
      engineLabel: fixed.label,
      displayLabel: mod === 'video' ? 'Flow' : (mod === 'image' ? '默认 · Gemini' : 'Gemini'),
      engineOverride: '',
      overrideApplied: false,
      mode: 'subscription-first',
    };
  }

  function formatLocalEngineError(engineOverride, msg) {
    const raw = String(msg || '').trim();
    if (normalizeOverrideLocal(engineOverride) === 'gpt-image') {
      return raw.startsWith('[GPT 生图]') ? raw : `[GPT 生图] ${raw || '执行失败'}`;
    }
    return raw;
  }

  function hydrateLocalTask(t) {
    if (!t || typeof t !== 'object') return t;
    const eng = resolveLocalTaskEngine(t.modality, t.engineOverride);
    const phase = t.phase || (t.status === 'succeeded' ? 'completed' : t.status || 'queued');
    const attempts = Math.max(0, Number(t.attempts ?? t.attempt ?? 0) || 0);
    const cp = (t.checkpoint && typeof t.checkpoint === 'object')
      ? {
        step: Math.max(0, Number(t.checkpoint.step) || 0),
        totalSteps: Math.max(1, Number(t.checkpoint.totalSteps) || 3),
        lastCompletedStep: String(t.checkpoint.lastCompletedStep || t.lastCompletedStep || ''),
        updatedAt: t.checkpoint.updatedAt || t.updatedAt || new Date().toISOString(),
      }
      : { step: 0, totalSteps: 3, lastCompletedStep: String(t.lastCompletedStep || ''), updatedAt: t.updatedAt || new Date().toISOString() };
    return {
      ...t,
      provider: eng.provider,
      engineId: eng.engineId,
      effectiveEngine: eng.effectiveEngine,
      engineLabel: eng.engineLabel,
      displayLabel: eng.displayLabel,
      engineOverride: eng.engineOverride,
      overrideApplied: eng.overrideApplied,
      mode: eng.mode,
      phase,
      executorId: String(t.executorId || ''),
      leaseToken: String(t.leaseToken || ''),
      leaseExpiresAt: String(t.leaseExpiresAt || ''),
      attempts,
      attempt: attempts,
      maxAttempts: Math.max(1, Number(t.maxAttempts) || DEFAULT_MAX_ATTEMPTS),
      nextRetryAt: String(t.nextRetryAt || ''),
      failureKind: String(t.failureKind || ''),
      failureEngine: String(t.failureEngine || ''),
      failureLabel: String(t.failureLabel || FAIL_LABEL[t.failureKind] || ''),
      needsHuman: Boolean(t.needsHuman),
      retryable: Boolean(t.retryable),
      lastCompletedStep: String(t.lastCompletedStep || cp.lastCompletedStep || ''),
      checkpoint: cp,
      groupId: t.groupId !== undefined && t.groupId !== null ? String(t.groupId) : '',
      topoLayer: t.topoLayer !== undefined && t.topoLayer !== null && Number.isFinite(Number(t.topoLayer)) ? Number(t.topoLayer) : undefined,
      source: t.source !== undefined && t.source !== null ? String(t.source) : '',
      reason: t.reason !== undefined && t.reason !== null ? String(t.reason) : '',
    };
  }

  function loadLocalQueue() {
    try {
      const raw = localStorage.getItem(QUEUE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed.map(hydrateLocalTask);
      }
    } catch {}
    return [];
  }

  function seedDefaultQueueIfEmpty() {
    const existing = loadLocalQueue();
    if (existing.length > 0) return existing;
    return [];
  }

  function saveLocalQueue(tasks) {
    try { localStorage.setItem(QUEUE_KEY, JSON.stringify(tasks)); } catch {}
    updateQueueBadge();
  }

  function updateQueueBadge() {
    const badge = document.getElementById('queueBadge');
    if (!badge) return;
    const active = queueTasks.filter((t) => t.status === 'queued' || t.status === 'running').length;
    badge.textContent = String(active);
  }

  function formatRetryCountdown(nextRetryAt) {
    if (!nextRetryAt) return '';
    const diffMs = Date.parse(nextRetryAt) - Date.now();
    if (!Number.isFinite(diffMs) || diffMs <= 0) return '可立即领取';
    return `${Math.ceil(diffMs / 1000)}s 后可重试`;
  }

  let bridgeReceipts = [];
  let bridgeReceiptsError = '';

  function getRunningQueueTaskForNode(nodeId) {
    if (!nodeId) return null;
    const id = String(nodeId);
    return queueTasks.find((t) => t && String(t.nodeId || '') === id && (t.status === 'running' || t.phase === 'claimed')) || null;
  }

  async function refreshBridgeReceipts() {
    const base = getBackendBaseUrl();
    if (!base || location.protocol === 'file:') {
      bridgeReceipts = [];
      bridgeReceiptsError = '离线模式（连接后端后可查看回执）';
      return bridgeReceipts;
    }
    try {
      const pid = encodeURIComponent((typeof window !== 'undefined' && typeof window.getCurrentProjectId === 'function') ? window.getCurrentProjectId() : ((typeof state === 'object' && state && state.projectId) || 'default'));
      const r = await fetch(`${base}/api/bridge/receipts?projectId=${pid}`);
      const data = await r.json().catch(() => ({}));
      if (!r.ok || data.ok === false) {
        throw new Error(data.message || data.error || `HTTP ${r.status}`);
      }
      const rawReceipts = Array.isArray(data.receipts)
        ? data.receipts
        : (Array.isArray(data.items)
          ? data.items
          : (data.ledger && Array.isArray(data.ledger.receipts) ? data.ledger.receipts : []));
      const rawInFlightSrc = data.inFlight !== undefined
        ? data.inFlight
        : (data.ledger ? data.ledger.inFlight : null);
      const rawInFlight = Array.isArray(rawInFlightSrc)
        ? rawInFlightSrc
        : (rawInFlightSrc && typeof rawInFlightSrc === 'object' ? Object.values(rawInFlightSrc) : []);
      const merged = [];
      const byReceiptId = new Map();
      rawReceipts.forEach((rec) => {
        if (!rec || typeof rec !== 'object') return;
        const rid = String(rec.receiptId || rec.id || '').trim();
        const entry = { ...rec };
        if (rid) byReceiptId.set(rid, entry);
        merged.push(entry);
      });
      rawInFlight.forEach((inf) => {
        if (!inf || typeof inf !== 'object') return;
        const rid = String(inf.receiptId || inf.id || '').trim();
        if (rid && byReceiptId.has(rid)) {
          const existing = byReceiptId.get(rid);
          if (!existing.status && !existing.settledStatus) existing.status = 'in_flight';
          existing.inFlight = true;
          if (!existing.targetId && inf.targetId) existing.targetId = inf.targetId;
          if (!existing.jobId && inf.jobId) existing.jobId = inf.jobId;
        } else {
          const entry = { ...inf, status: inf.status || 'in_flight', inFlight: true };
          if (rid) byReceiptId.set(rid, entry);
          merged.push(entry);
        }
      });
      bridgeReceipts = merged;
      bridgeReceiptsError = '';
      renderQueuePanel();
      return bridgeReceipts;
    } catch (err) {
      bridgeReceiptsError = `读取回执失败：${err && err.message ? err.message : '后端不可达'}`;
      renderQueuePanel();
      return [];
    }
  }

  async function settleBridgeReceiptItem(receiptId, status = 'cancelled') {
    const rid = String(receiptId || '').trim();
    if (!rid) return { ok: false, error: 'MISSING_RECEIPT_ID' };
    const base = getBackendBaseUrl();
    if (!base || location.protocol === 'file:') {
      toast('⚠ 离线模式无法释放后端回执');
      return { ok: false, error: 'OFFLINE' };
    }
    try {
      const pid = (typeof window !== 'undefined' && typeof window.getCurrentProjectId === 'function') ? window.getCurrentProjectId() : ((typeof state === 'object' && state && state.projectId) || 'default');
      const r = await fetch(`${base}/api/bridge/receipts/${encodeURIComponent(rid)}/settle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: pid,
          status,
          reason: `user_manual_${status}`,
          role: 'user',
        }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok || data.ok === false) {
        throw new Error(data.message || data.error || `HTTP ${r.status}`);
      }
      toast(`已释放回执 ${rid}（状态：${status}）`);
      await refreshBridgeReceipts();
      return { ok: true, data };
    } catch (err) {
      toast(`⚠ 释放回执失败：${err && err.message ? err.message : '请求失败'}`);
      return { ok: false, error: err && err.message ? err.message : 'ERROR' };
    }
  }

  async function refreshQueue() {
    const base = getBackendBaseUrl();
    if (base && location.protocol !== 'file:') {
      try {
        const r = await fetch(`${base}/api/queue`);
        if (r.ok) {
          const data = await r.json();
          if (Array.isArray(data.tasks)) {
            queueTasks = data.tasks.map(hydrateLocalTask);
            saveLocalQueue(queueTasks);
            renderQueuePanel();
            return;
          }
        }
      } catch {}
    }
    queueTasks = seedDefaultQueueIfEmpty();
    saveLocalQueue(queueTasks);
    renderQueuePanel();
  }

  async function enqueueLocalTask(modality, title, prompt = '', options = {}) {
    const requestedOv = normalizeOverrideLocal(options && options.engineOverride);
    const eng = resolveLocalTaskEngine(modality, requestedOv);
    const runningCount = queueTasks.filter((t) => t.status === 'running').length;
    const modRunning = queueTasks.filter((t) => t.status === 'running' && t.modality === modality).length;
    const canRun = runningCount < DEFAULT_CONCURRENCY_CAP && modRunning < DEFAULT_CONCURRENCY_CAP;
    const metaGroupId = options && options.groupId ? String(options.groupId) : '';
    const metaTopoLayer = options && options.topoLayer !== undefined && options.topoLayer !== null && Number.isFinite(Number(options.topoLayer))
      ? Number(options.topoLayer)
      : undefined;
    const metaSource = options && options.source ? String(options.source) : '';
    const metaReason = options && options.reason ? String(options.reason) : '';
    let task = hydrateLocalTask({
      id: `q_${modality}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      modality,
      title: title || `${MOD_LABEL[modality] || modality}任务`,
      prompt,
      nodeId: options && options.nodeId ? String(options.nodeId) : '',
      groupId: metaGroupId,
      topoLayer: metaTopoLayer,
      source: metaSource,
      reason: metaReason,
      provider: eng.provider,
      engineId: eng.engineId,
      effectiveEngine: eng.effectiveEngine,
      engineLabel: eng.engineLabel,
      displayLabel: eng.displayLabel,
      engineOverride: eng.engineOverride,
      overrideApplied: eng.overrideApplied,
      mode: eng.mode,
      status: canRun ? 'running' : 'queued',
      phase: canRun ? 'running' : 'queued',
      progress: canRun ? 25 : 0,
      error: '',
      attempts: canRun ? 1 : 0,
      executorId: canRun ? LOCAL_EXECUTOR_ID : '',
      leaseExpiresAt: canRun ? new Date(Date.now() + 120000).toISOString() : '',
      checkpoint: { step: 0, totalSteps: 3, lastCompletedStep: '' },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const base = getBackendBaseUrl();
    const requireBackend = Boolean(options && options.requireBackend);
    if (requireBackend && (!base || (typeof location !== 'undefined' && location.protocol === 'file:'))) {
      const err = new Error('BACKEND_UNAVAILABLE: 未连接本地后端，无法执行真实入队');
      err.code = 'BACKEND_UNAVAILABLE';
      throw err;
    }
    if (base && (typeof location === 'undefined' || location.protocol !== 'file:')) {
      try {
        const r = await fetch(`${base}/api/queue`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            modality,
            title: task.title,
            prompt,
            nodeId: task.nodeId || undefined,
            engineOverride: eng.engineOverride || undefined,
            groupId: metaGroupId || undefined,
            topoLayer: metaTopoLayer !== undefined ? metaTopoLayer : undefined,
            source: metaSource || undefined,
            reason: metaReason || undefined,
          }),
        });
        if (!r.ok) {
          const errData = await r.json().catch(() => ({}));
          if (requireBackend) {
            const err = new Error(errData.message || errData.error || `QUEUE_ENQUEUE_HTTP_${r.status}`);
            err.code = 'QUEUE_ENQUEUE_FAILED';
            err.status = r.status;
            throw err;
          }
        } else {
          const data = await r.json();
          if (data.task) {
            task = hydrateLocalTask({
              ...data.task,
              groupId: data.task.groupId !== undefined ? data.task.groupId : metaGroupId,
              topoLayer: data.task.topoLayer !== undefined ? data.task.topoLayer : metaTopoLayer,
              source: data.task.source !== undefined ? data.task.source : metaSource,
              reason: data.task.reason !== undefined ? data.task.reason : metaReason,
            });
          } else if (requireBackend) {
            const err = new Error('QUEUE_ENQUEUE_INVALID_RESPONSE');
            err.code = 'QUEUE_ENQUEUE_INVALID_RESPONSE';
            throw err;
          }
        }
      } catch (err) {
        if (requireBackend) throw err;
      }
    }
    queueTasks.unshift(task);
    saveLocalQueue(queueTasks);
    renderQueuePanel();
    return task;
  }

  async function claimQueueItem(id) {
    const t = queueTasks.find((x) => x.id === id);
    if (!t) return;
    const base = getBackendBaseUrl();
    if (base && location.protocol !== 'file:') {
      try {
        const r = await fetch(`${base}/api/queue/claim`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ taskId: id, executorId: LOCAL_EXECUTOR_ID }),
        });
        if (r.ok) {
          const data = await r.json();
          if (data.task) {
            Object.assign(t, hydrateLocalTask(data.task));
            saveLocalQueue(queueTasks);
            renderQueuePanel();
            toast(`已领取任务：${t.title}`);
            return;
          }
        }
      } catch {}
    }
    t.status = 'running';
    t.phase = 'claimed';
    t.executorId = LOCAL_EXECUTOR_ID;
    t.leaseToken = `lease_local_${Date.now().toString(36)}`;
    t.leaseExpiresAt = new Date(Date.now() + 120000).toISOString();
    t.attempts = (Number(t.attempts) || 0) + 1;
    t.attempt = t.attempts;
    t.nextRetryAt = '';
    t.failureKind = '';
    t.failureLabel = '';
    t.needsHuman = false;
    t.error = '';
    t.updatedAt = new Date().toISOString();
    saveLocalQueue(queueTasks);
    renderQueuePanel();
    toast(`已领取任务（${t.engineLabel}）：${t.title}`);
  }

  async function heartbeatQueueItem(id) {
    const t = queueTasks.find((x) => x.id === id);
    if (!t) return;
    const nextStep = Math.min(t.checkpoint.totalSteps, (Number(t.checkpoint.step) || 0) + 1);
    const stepLabel = `step_${nextStep}_${nextStep >= t.checkpoint.totalSteps ? 'final' : 'run'}`;
    const base = getBackendBaseUrl();
    if (base && location.protocol !== 'file:') {
      try {
        const r = await fetch(`${base}/api/queue/${encodeURIComponent(id)}/heartbeat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            executorId: t.executorId || LOCAL_EXECUTOR_ID,
            leaseToken: t.leaseToken || '',
            checkpoint: { step: nextStep, totalSteps: t.checkpoint.totalSteps, lastCompletedStep: stepLabel },
            lastCompletedStep: stepLabel,
          }),
        });
        if (r.ok) {
          const data = await r.json();
          if (data.task) {
            Object.assign(t, hydrateLocalTask(data.task));
            saveLocalQueue(queueTasks);
            renderQueuePanel();
            toast(`心跳续租：${stepLabel}`);
            return;
          }
        }
      } catch {}
    }
    t.phase = 'running';
    t.checkpoint = { ...t.checkpoint, step: nextStep, lastCompletedStep: stepLabel, updatedAt: new Date().toISOString() };
    t.lastCompletedStep = stepLabel;
    t.progress = Math.round((nextStep / t.checkpoint.totalSteps) * 100);
    t.leaseExpiresAt = new Date(Date.now() + 120000).toISOString();
    t.updatedAt = new Date().toISOString();
    saveLocalQueue(queueTasks);
    renderQueuePanel();
    toast(`心跳已续租 · 检查点 ${nextStep}/${t.checkpoint.totalSteps}`);
  }

  async function completeQueueItem(id) {
    const t = queueTasks.find((x) => x.id === id);
    if (!t) return;
    const base = getBackendBaseUrl();
    if (base && location.protocol !== 'file:') {
      try {
        const r = await fetch(`${base}/api/queue/${encodeURIComponent(id)}/complete`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            executorId: t.executorId || LOCAL_EXECUTOR_ID,
            leaseToken: t.leaseToken || '',
            idempotencyKey: `idem_${id}_${t.attempts || 1}`,
            result: { provider: t.provider, engineId: t.engineId },
          }),
        });
        if (r.ok) {
          const data = await r.json();
          if (data.task) {
            Object.assign(t, hydrateLocalTask(data.task));
            saveLocalQueue(queueTasks);
            renderQueuePanel();
            toast(`任务已完成：${t.title}`);
            return;
          }
        }
      } catch {}
    }
    t.status = 'succeeded';
    t.phase = 'completed';
    t.progress = 100;
    t.error = '';
    t.failureKind = '';
    t.failureLabel = '';
    t.needsHuman = false;
    t.nextRetryAt = '';
    t.leaseToken = '';
    t.leaseExpiresAt = '';
    t.checkpoint = { ...t.checkpoint, step: t.checkpoint.totalSteps, lastCompletedStep: 'completed', updatedAt: new Date().toISOString() };
    t.lastCompletedStep = 'completed';
    t.updatedAt = new Date().toISOString();
    saveLocalQueue(queueTasks);
    renderQueuePanel();
    toast(`已完成（幂等回填）：${t.title}`);
  }

  async function failQueueItem(id, kind, message) {
    const t = queueTasks.find((x) => x.id === id);
    if (!t) return;
    const base = getBackendBaseUrl();
    if (base && location.protocol !== 'file:') {
      try {
        const r = await fetch(`${base}/api/queue/${encodeURIComponent(id)}/fail`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            executorId: t.executorId || LOCAL_EXECUTOR_ID,
            leaseToken: t.leaseToken || '',
            kind,
            error: message,
          }),
        });
        if (r.ok) {
          const data = await r.json();
          if (data.task) {
            Object.assign(t, hydrateLocalTask(data.task));
            saveLocalQueue(queueTasks);
            renderQueuePanel();
            toast(`已上报失败（${t.failureLabel}）：${t.title}`);
            return;
          }
        }
      } catch {}
    }
    const attempts = Math.max(1, Number(t.attempts) || 1);
    const maxAttempts = Math.max(1, Number(t.maxAttempts) || DEFAULT_MAX_ATTEMPTS);
    t.attempts = attempts;
    t.attempt = attempts;
    t.failureKind = kind;
    t.failureEngine = t.overrideApplied ? t.engineOverride : t.provider;
    t.failureLabel = FAIL_LABEL[kind] || '未知错误';
    t.error = t.overrideApplied ? formatLocalEngineError(t.engineOverride, message) : message;
    t.leaseToken = '';
    t.leaseExpiresAt = '';
    if (kind === 'transient' && attempts < maxAttempts) {
      const delayMs = Math.min(60000, 2000 * (2 ** (attempts - 1)));
      t.status = 'queued';
      t.phase = 'retry_wait';
      t.retryable = true;
      t.needsHuman = false;
      t.nextRetryAt = new Date(Date.now() + delayMs).toISOString();
    } else {
      t.status = 'failed';
      t.phase = kind === 'quota' ? 'paused' : 'failed';
      t.retryable = false;
      t.needsHuman = true;
      t.nextRetryAt = '';
    }
    t.updatedAt = new Date().toISOString();
    saveLocalQueue(queueTasks);
    renderQueuePanel();
    toast(`失败分类：${t.failureLabel}${t.needsHuman ? '（需人工介入）' : '（将退避重试）'}`);
  }

  async function releaseQueueItemLease(id) {
    const t = queueTasks.find((x) => x.id === id);
    if (!t) return;
    const base = getBackendBaseUrl();
    if (base && location.protocol !== 'file:') {
      try {
        const r = await fetch(`${base}/api/queue/${encodeURIComponent(id)}/release`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ executorId: t.executorId || LOCAL_EXECUTOR_ID }),
        });
        if (r.ok) {
          const data = await r.json();
          if (data.task) {
            Object.assign(t, hydrateLocalTask(data.task));
            saveLocalQueue(queueTasks);
            renderQueuePanel();
            toast(`已释放租约（保留检查点）：${t.title}`);
            return;
          }
        }
      } catch {}
    }
    t.status = 'queued';
    t.phase = 'queued';
    t.executorId = '';
    t.leaseToken = '';
    t.leaseExpiresAt = '';
    t.updatedAt = new Date().toISOString();
    saveLocalQueue(queueTasks);
    renderQueuePanel();
    toast(`已释放租约，保留检查点 ${t.checkpoint.step}/${t.checkpoint.totalSteps}`);
  }

  async function resumeQueueItem(id) {
    const t = queueTasks.find((x) => x.id === id);
    if (!t) return;
    const base = getBackendBaseUrl();
    if (base && location.protocol !== 'file:') {
      try {
        const r = await fetch(`${base}/api/queue/${encodeURIComponent(id)}/resume`, { method: 'POST' });
        if (r.ok) {
          const data = await r.json();
          if (data.task) {
            Object.assign(t, hydrateLocalTask(data.task));
            saveLocalQueue(queueTasks);
            renderQueuePanel();
            toast(`已断点续跑：${t.title}`);
            return;
          }
        }
      } catch {}
    }
    t.status = 'queued';
    t.phase = 'queued';
    t.error = '';
    t.failureKind = '';
    t.failureLabel = '';
    t.needsHuman = false;
    t.retryable = false;
    t.nextRetryAt = '';
    t.executorId = '';
    t.leaseToken = '';
    t.leaseExpiresAt = '';
    t.updatedAt = new Date().toISOString();
    saveLocalQueue(queueTasks);
    renderQueuePanel();
    toast(`已断点续跑（保留步骤 ${t.lastCompletedStep || '起点'}）：${t.title}`);
  }

  async function cancelQueueItem(id) {
    const t = queueTasks.find((x) => x.id === id);
    if (!t) return;
    t.status = 'cancelled';
    t.phase = 'cancelled';
    t.error = '用户已取消';
    t.leaseToken = '';
    t.leaseExpiresAt = '';
    t.nextRetryAt = '';
    t.updatedAt = new Date().toISOString();
    const base = getBackendBaseUrl();
    if (base && location.protocol !== 'file:') {
      try { await fetch(`${base}/api/queue/${encodeURIComponent(id)}/cancel`, { method: 'POST' }); } catch {}
    }
    saveLocalQueue(queueTasks);
    renderQueuePanel();
    toast(`已取消任务：${t.title}`);
  }

  async function retryQueueItem(id, options = {}) {
    const t = queueTasks.find((x) => x.id === id);
    if (!t) return;
    const fallback = options.fallbackToDefault === true;
    const nextOverride = fallback
      ? ''
      : (options.engineOverride !== undefined ? normalizeOverrideLocal(options.engineOverride) : t.engineOverride);
    const eng = resolveLocalTaskEngine(t.modality, nextOverride);
    const base = getBackendBaseUrl();
    if (base && location.protocol !== 'file:') {
      try {
        const r = await fetch(`${base}/api/queue/${encodeURIComponent(id)}/retry`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ engineOverride: nextOverride, fallbackToDefault: fallback }),
        });
        if (r.ok) {
          const data = await r.json();
          if (data.task) {
            Object.assign(t, hydrateLocalTask(data.task));
            saveLocalQueue(queueTasks);
            renderQueuePanel();
            toast(`已重试（${t.displayLabel}）：${t.title}`);
            return;
          }
        }
      } catch {}
    }
    const runningCount = queueTasks.filter((x) => x.status === 'running').length;
    t.provider = eng.provider;
    t.engineId = eng.engineId;
    t.effectiveEngine = eng.effectiveEngine;
    t.engineLabel = eng.engineLabel;
    t.displayLabel = eng.displayLabel;
    t.engineOverride = eng.engineOverride;
    t.overrideApplied = eng.overrideApplied;
    t.mode = eng.mode;
    t.status = runningCount < DEFAULT_CONCURRENCY_CAP ? 'running' : 'queued';
    t.phase = t.status === 'running' ? 'running' : 'queued';
    t.progress = t.status === 'running' ? 15 : 0;
    t.error = '';
    t.failureKind = '';
    t.failureEngine = '';
    t.failureLabel = '';
    t.needsHuman = false;
    t.retryable = false;
    t.nextRetryAt = '';
    t.attempts = (Number(t.attempts) || 0) + (t.status === 'running' ? 1 : 0);
    t.attempt = t.attempts;
    t.executorId = t.status === 'running' ? LOCAL_EXECUTOR_ID : '';
    t.updatedAt = new Date().toISOString();
    saveLocalQueue(queueTasks);
    renderQueuePanel();
    toast(`已重试（${t.displayLabel}）：${t.title}`);
  }

  function renderQueuePanel() {
    const body = document.getElementById('queueDrawerBody');
    if (!body) return;
    const running = queueTasks.filter((t) => t.status === 'running').length;
    const queued = queueTasks.filter((t) => t.status === 'queued').length;
    const filtered = activeQueueMod === 'all' ? queueTasks : queueTasks.filter((t) => t.modality === activeQueueMod);
    body.innerHTML = `
      <div class="queue-cap-bar">
        <span>执行器：<code>${LOCAL_EXECUTOR_ID}</code> · 并发 ${running}/${DEFAULT_CONCURRENCY_CAP}</span>
        <strong style="color:#7dd3fc;">排队 ${queued} · 共 ${queueTasks.length}</strong>
      </div>
      <div class="exec-fixed-bar" id="execFixedEngineBar">
        <span>固定引擎映射（订阅制）：</span>
        <span>
          <span class="exec-engine-chip">生图 → Gemini</span>
          <span class="exec-engine-chip flow" style="margin-left:3px;">视频 → Flow</span>
        </span>
      </div>
      <div class="yp-tabs" style="margin-bottom:4px;">
        ${QUEUE_MODS.map((m) => `<button type="button" class="yp-tab ${activeQueueMod === m.id ? 'active' : ''}" data-q-mod="${m.id}">${m.label}</button>`).join('')}
      </div>
      <div style="display:flex;gap:5px;flex-wrap:wrap;margin-bottom:4px;">
        <button type="button" class="btn btn-sm" data-q-add="text">+ 文本任务</button>
        <button type="button" class="btn btn-sm" data-q-add="image">+ 图片任务</button>
        <button type="button" class="btn btn-sm" data-q-add="video">+ 视频任务</button>
        <button type="button" class="btn btn-sm" data-q-add="audio">+ 音频任务</button>
      </div>
      <div class="yp-list">
        ${filtered.length ? filtered.map((raw) => {
          const t = hydrateLocalTask(raw);
          const countdown = formatRetryCountdown(t.nextRetryAt);
          const cpStep = Number(t.checkpoint?.step) || 0;
          const cpTotal = Number(t.checkpoint?.totalSteps) || 3;
          const isClaimable = t.status === 'queued';
          const isRunning = t.status === 'running' || t.phase === 'claimed';
          const isRecoverable = t.status === 'failed' || t.phase === 'paused' || t.status === 'cancelled';
          return `
          <div class="yp-card exec-card" data-q-id="${safeAttr(t.id)}">
            <div class="yp-card-meta">
              <div class="yp-card-title">
                <span class="q-status ${safeAttr(t.phase)}">${PHASE_LABEL[t.phase] || STATUS_LABEL[t.status] || t.phase}</span>
                <span class="exec-engine-chip ${t.provider === 'flow' ? 'flow' : (t.overrideApplied ? 'override' : '')}" style="margin-left:3px;${t.overrideApplied ? 'background:rgba(245,158,11,0.22);color:#fcd34d;border:1px solid rgba(245,158,11,0.45);' : ''}">${safeHtml(t.displayLabel || (t.provider === 'flow' ? 'Flow' : (t.modality === 'image' ? '默认 · Gemini' : 'Gemini')))}</span>
                <span style="margin-left:4px;">[${MOD_LABEL[t.modality] || t.modality}] ${safeHtml(t.title)}</span>
              </div>
              <div class="q-progress"><span style="width:${Math.max(0, Math.min(100, Number(t.progress) || 0))}%"></span></div>
              <div class="exec-meta-row">
                <span>引擎 <code>${safeHtml(t.engineId)}</code></span>
                <span>检查点 ${cpStep}/${cpTotal}${t.lastCompletedStep ? ` (${safeHtml(t.lastCompletedStep)})` : ''}</span>
                <span>尝试 ${Number(t.attempts) || 0}/${Number(t.maxAttempts) || DEFAULT_MAX_ATTEMPTS}</span>
                ${t.groupId ? `<span class="exec-engine-chip" data-q-group="${safeAttr(t.groupId)}">编组 ${safeHtml(t.groupId)}${t.topoLayer !== undefined ? ` · 第 ${Number(t.topoLayer) + 1} 层` : ''}</span>` : ''}
                ${(t.status === 'queued' && (t.waitingForLayer || (t.topoLayer !== undefined && Number(t.topoLayer) > 0))) ? `<span class="exec-fail-chip transient" data-q-wait-layer="${safeAttr(t.id)}">等待前驱层</span>` : ''}
                ${t.failureKind ? `<span class="exec-fail-chip ${safeAttr(t.failureKind)}">${safeHtml(t.failureLabel || t.failureKind)}</span>` : ''}
                ${t.needsHuman ? `<span class="exec-human-tag">需人工</span>` : ''}
                ${countdown ? `<span style="color:#fcd34d;">${safeHtml(countdown)}</span>` : ''}
              </div>
              ${t.error ? `<div class="yp-card-sub" data-q-error="${safeAttr(t.id)}" style="color:#fda4af;">${safeHtml(t.overrideApplied ? formatLocalEngineError(t.engineOverride, t.error) : t.error)}</div>` : `<div class="yp-card-sub">进度 ${Number(t.progress) || 0}%${t.executorId ? ` · 持有者 ${safeHtml(t.executorId)}` : ''}</div>`}
            </div>
            <div class="exec-actions-row">
              ${isClaimable ? `<button type="button" class="btn btn-sm btn-primary" data-q-claim="${safeAttr(t.id)}">领取</button>` : ''}
              ${isRunning ? `<button type="button" class="btn btn-sm" data-q-hb="${safeAttr(t.id)}">心跳步进</button>` : ''}
              ${isRunning ? `<button type="button" class="btn btn-sm" data-q-complete="${safeAttr(t.id)}">完成</button>` : ''}
              ${isRunning ? `<button type="button" class="btn btn-sm" data-q-fail-transient="${safeAttr(t.id)}">瞬时失败</button>` : ''}
              ${isRunning ? `<button type="button" class="btn btn-sm" data-q-fail-auth="${safeAttr(t.id)}">登录失效</button>` : ''}
              ${isRunning ? `<button type="button" class="btn btn-sm" data-q-release="${safeAttr(t.id)}">释放租约</button>` : ''}
              ${isRecoverable && t.overrideApplied && t.engineOverride === 'gpt-image'
                ? `<button type="button" class="btn btn-sm btn-primary" data-q-retry-same="${safeAttr(t.id)}">原样重试（GPT 生图）</button>
                   <button type="button" class="btn btn-sm" data-q-retry-default="${safeAttr(t.id)}">切回默认 Gemini 重试</button>`
                : `${isRecoverable ? `<button type="button" class="btn btn-sm btn-primary" data-q-resume="${safeAttr(t.id)}">断点续跑</button>` : ''}
                   ${isRecoverable ? `<button type="button" class="btn btn-sm" data-q-retry="${safeAttr(t.id)}">手动重试</button>` : ''}`}
              ${(isClaimable || isRunning) ? `<button type="button" class="btn btn-sm btn-danger" data-q-cancel="${safeAttr(t.id)}">取消</button>` : ''}
            </div>
          </div>`;
        }).join('') : `<div class="yp-empty">${queueTasks.length === 0 ? '队列为空，暂无任务（连接后端或手动添加任务后将在此显示）' : '当前筛选下暂无排队任务'}</div>`}
      </div>
      <div class="yp-card" id="bridgeReceiptsSection" style="margin-top:8px;">
        <div class="yp-card-meta">
          <div class="yp-card-title" style="display:flex;justify-content:space-between;align-items:center;">
            <span>桥接回执（在途锁释放）</span>
            <button type="button" class="btn btn-sm" id="btnRefreshBridgeReceipts">刷新回执</button>
          </div>
          ${bridgeReceiptsError ? `<div class="yp-card-sub" style="color:#fcd34d;">${safeHtml(bridgeReceiptsError)}</div>` : ''}
          ${bridgeReceipts.length ? bridgeReceipts.map((rec) => {
            const rid = String(rec.receiptId || rec.id || '');
            const rStatus = String(rec.status || rec.settledStatus || 'in_flight');
            const isActive = rStatus === 'in_flight' || rStatus === 'dispatched' || rStatus === 'pending' || (!rec.settled && !rec.settledStatus && rStatus !== 'succeeded' && rStatus !== 'failed' && rStatus !== 'cancelled' && rStatus !== 'canceled');
            return `<div class="exec-meta-row" data-receipt-row="${safeAttr(rid)}" style="justify-content:space-between;padding:4px 0;border-top:1px solid rgba(148,163,184,0.12);">
              <span><code>${safeHtml(rid)}</code> · ${safeHtml(rec.targetId || rec.jobId || '')} · ${safeHtml(rStatus)}</span>
              ${isActive ? `<span style="display:flex;gap:4px;">
                <button type="button" class="btn btn-sm btn-danger" data-receipt-settle="${safeAttr(rid)}" data-settle-status="failed">标记失败并释放</button>
                <button type="button" class="btn btn-sm" data-receipt-settle="${safeAttr(rid)}" data-settle-status="cancelled">取消并释放</button>
              </span>` : '<span style="color:#94a3b8;">已结算</span>'}
            </div>`;
          }).join('') : `<div class="yp-card-sub">暂无回执记录（点击「刷新回执」拉取）</div>`}
        </div>
      </div>
    `;
    const btnRefRec = body.querySelector('#btnRefreshBridgeReceipts');
    if (btnRefRec) btnRefRec.addEventListener('click', () => refreshBridgeReceipts());
    body.querySelectorAll('[data-receipt-settle]').forEach((b) => {
      b.addEventListener('click', () => {
        const rid = b.dataset.receiptSettle;
        const st = b.dataset.settleStatus || 'cancelled';
        const confirmFn = (typeof window !== 'undefined' && typeof window.confirm === 'function')
          ? window.confirm.bind(window)
          : null;
        if (confirmFn && !confirmFn(`确认手动将回执「${rid}」结算为 ${st} 并释放在途锁？`)) return;
        settleBridgeReceiptItem(rid, st);
      });
    });
    body.querySelectorAll('[data-q-mod]').forEach((b) => {
      b.addEventListener('click', () => { activeQueueMod = b.dataset.qMod; renderQueuePanel(); });
    });
    body.querySelectorAll('[data-q-add]').forEach((b) => {
      b.addEventListener('click', () => {
        const mod = b.dataset.qAdd;
        const eng = getFixedEngineLocal(mod);
        enqueueLocalTask(mod, `${MOD_LABEL[mod]}任务（${eng.label}）`);
      });
    });
    body.querySelectorAll('[data-q-claim]').forEach((b) => {
      b.addEventListener('click', () => claimQueueItem(b.dataset.qClaim));
    });
    body.querySelectorAll('[data-q-hb]').forEach((b) => {
      b.addEventListener('click', () => heartbeatQueueItem(b.dataset.qHb));
    });
    body.querySelectorAll('[data-q-complete]').forEach((b) => {
      b.addEventListener('click', () => completeQueueItem(b.dataset.qComplete));
    });
    body.querySelectorAll('[data-q-fail-transient]').forEach((b) => {
      b.addEventListener('click', () => failQueueItem(b.dataset.qFailTransient, 'transient', '模拟 429 限流 / 网络超时'));
    });
    body.querySelectorAll('[data-q-fail-auth]').forEach((b) => {
      b.addEventListener('click', () => failQueueItem(b.dataset.qFailAuth, 'auth', '模拟 401 登录态过期，请人工重新登录'));
    });
    body.querySelectorAll('[data-q-release]').forEach((b) => {
      b.addEventListener('click', () => releaseQueueItemLease(b.dataset.qRelease));
    });
    body.querySelectorAll('[data-q-resume]').forEach((b) => {
      b.addEventListener('click', () => resumeQueueItem(b.dataset.qResume));
    });
    body.querySelectorAll('[data-q-cancel]').forEach((b) => {
      b.addEventListener('click', () => cancelQueueItem(b.dataset.qCancel));
    });
    body.querySelectorAll('[data-q-retry]').forEach((b) => {
      b.addEventListener('click', () => retryQueueItem(b.dataset.qRetry));
    });
    body.querySelectorAll('[data-q-retry-same]').forEach((b) => {
      b.addEventListener('click', () => retryQueueItem(b.dataset.qRetrySame, { engineOverride: 'gpt-image' }));
    });
    body.querySelectorAll('[data-q-retry-default]').forEach((b) => {
      b.addEventListener('click', () => retryQueueItem(b.dataset.qRetryDefault, { fallbackToDefault: true }));
    });
  }

  // ---------------------------------------------------------------------------
  // Feature #3: One-Click AI Action Menu
  // ---------------------------------------------------------------------------
  function extractMentionTokensLocal() {
    const out = new Set();
    const re = /@([^\s@，。、；：！？,.;:!?\(\)（）\[\]]+)/g;
    state.nodes.forEach((n) => {
      const d = n.data || {};
      const pool = [d.prompt, d.storyPrompt, d.caption];
      if (Array.isArray(d.shots)) d.shots.forEach((s) => { pool.push(s && s.imgPrompt, s && s.vidPrompt); });
      pool.forEach((txt) => {
        if (!txt) return;
        let m;
        while ((m = re.exec(String(txt))) !== null) {
          const tok = m[1].trim();
          if (tok && tok.length <= 24) out.add(tok);
        }
      });
    });
    return Array.from(out);
  }

  function runAiAction(actionId) {
    const dd = document.getElementById('aiMenuDropdown');
    if (dd) dd.classList.remove('open');

    if (actionId === 'extract_characters') {
      const existing = new Set(state.nodes.filter((n) => n.type === 'character_card' || n.type === 'scene_card').map((n) => String((n.data && n.data.slotTag) || n.title || '').replace(/^@+/, '')));
      const missing = extractMentionTokensLocal().filter((t) => !existing.has(t));
      const targets = missing.length ? missing : ['新角色'];
      pushHistory();
      targets.forEach((name) => {
        const id = uid('character_card');
        const data = typeof createReferenceNodeData === 'function'
          ? createReferenceNodeData('character_card', {
              slotTag: name,
              lockChecklist: { appearance: '', outfit: '', hair: '' },
              voiceSampleUrl: '',
              voiceSampleLabel: '',
              dubbingInstruction: '',
              lockNotes: 'AI 操作菜单提取草稿（待填外观/服装/发型/声音样本）',
            })
          : { slotTag: name, locked: true, lockChecklist: { appearance: '', outfit: '', hair: '' }, voiceSampleUrl: '', voiceSampleLabel: '', dubbingInstruction: '', lockNotes: '' };
        const slot = typeof findNextFreeSwimlaneSlot === 'function' ? findNextFreeSwimlaneSlot({ type: 'character_card', title: `${name} · 角色卡`, data }, state.nodes) : { x: 32, y: 32 };
        state.nodes.push({ id, type: 'character_card', title: `${name} · 角色卡`, x: slot.x, y: slot.y, data });
        selectedIds = new Set([id]);
      });
      renderAll();
      saveLocal();
      enqueueLocalTask('text', `角色卡提取（${targets.join('、')}）`);
      toast(`已提取 ${targets.length} 张空白角色卡草稿并入队`);
      return;
    }

    if (actionId === 'extract_scenes') {
      pushHistory();
      const name = '新场景';
      const id = uid('scene_card');
      const data = typeof createReferenceNodeData === 'function'
        ? createReferenceNodeData('scene_card', { slotTag: name, lockNotes: 'AI 操作菜单提取草稿（待填）' })
        : { slotTag: name, locked: true, lockChecklist: { layout: '', lighting: '', colorTone: '', timeOfDay: '', anchors: '' }, lockNotes: '' };
      const slot = typeof findNextFreeSwimlaneSlot === 'function' ? findNextFreeSwimlaneSlot({ type: 'scene_card', title: `${name} · 场景卡`, data }, state.nodes) : { x: 400, y: 32 };
      state.nodes.push({ id, type: 'scene_card', title: `${name} · 场景卡`, x: slot.x, y: slot.y, data });
      selectedIds = new Set([id]);
      renderAll();
      saveLocal();
      enqueueLocalTask('text', `场景卡提取（${name}）`);
      toast('已生成空白场景卡草稿并入队');
      return;
    }

    if (actionId === 'plan_storyboard') {
      const refs = state.nodes.filter((n) => n.type === 'character_card' || n.type === 'scene_card')
        .map((n) => '@' + String((n.data && n.data.slotTag) || n.title || '').replace(/^@+/, '')).filter(Boolean).join(' ');
      pushHistory();
      const id = uid('script');
      const data = {
        shots: [
          { num: '01', size: 'LS', move: 'push', duration: 3, imgPrompt: `${refs ? refs + ' ' : ''}建立镜头：交代空间与光影（待填）`, vidPrompt: '缓慢推进', sfx: '' },
          { num: '02', size: 'MCU', move: 'tracking', duration: 3, imgPrompt: `${refs ? refs + ' ' : ''}中近景：主体动作推进（待填）`, vidPrompt: '跟随镜头', sfx: '' },
          { num: '03', size: 'CU', move: 'push', duration: 2, imgPrompt: `${refs ? refs + ' ' : ''}特写：表情与道具收束（待填）`, vidPrompt: '微推镜头', sfx: '' },
        ],
      };
      const slot = typeof findNextFreeSwimlaneSlot === 'function' ? findNextFreeSwimlaneSlot({ type: 'script', title: 'AI 分镜规划 · 草稿', data }, state.nodes) : { x: 760, y: 32 };
      state.nodes.push({ id, type: 'script', title: 'AI 分镜规划 · 草稿', x: slot.x, y: slot.y, data });
      selectedIds = new Set([id]);
      renderAll();
      saveLocal();
      enqueueLocalTask('text', '分镜规划（3 镜草稿）');
      toast('已生成 3 镜分镜规划草稿并入队');
      return;
    }

    if (actionId === 'repair_storyboard') {
      const issues = [];
      state.nodes.forEach((n) => {
        if (n.data && n.data.stale) issues.push(`${n.title}: STALE 待更新`);
        if (n.type === 'character_card' && !(n.data && (n.data.voiceSampleUrl || n.data.dubbingInstruction))) {
          issues.push(`${n.title}: 未绑定声音样本/配音指令`);
        }
        if (n.type === 'video' && !state.edges.some((e) => e.to === n.id)) {
          issues.push(`${n.title}: 未连接上游参考节点`);
        }
      });
      enqueueLocalTask('text', `分镜修复诊断（${issues.length} 项）`);
      if (typeof logActivity === 'function') {
        logActivity(issues.length ? `分镜修复诊断发现 ${issues.length} 项：${issues.join('；')}` : '分镜修复诊断：当前画布无明显问题');
      }
      toast(issues.length ? `分镜修复：发现 ${issues.length} 项待优化，已记录到日志与队列` : '分镜修复：当前画布状态良好');
    }
  }

  // ---------------------------------------------------------------------------
  // Feature #4: Marquee Box Selection + Minimap Drag Pan + Validated JSON Import
  // ---------------------------------------------------------------------------
  function initMarqueeAndMinimap() {
    const vp = document.getElementById('viewport');
    const marqueeEl = document.getElementById('marqueeBox');
    const btnBox = document.getElementById('btnBoxSelect');
    if (btnBox && vp) {
      btnBox.addEventListener('click', () => {
        boxSelectMode = !boxSelectMode;
        btnBox.classList.toggle('active', boxSelectMode);
        vp.classList.toggle('box-select-mode', boxSelectMode);
        toast(boxSelectMode ? '已开启框选模式（拖拽空白处多选节点）' : '已切换回平移模式');
      });
    }

    if (vp && marqueeEl) {
      vp.addEventListener('mousedown', (e) => {
        const isEmptyTarget = e.target === vp || e.target.id === 'gridLayer' || e.target.id === 'edgesLayer' || e.target.id === 'swimlanesLayer' || e.target.classList.contains('swimlane-band');
        if (!isEmptyTarget) return;
        if (!e.shiftKey && !boxSelectMode) return;
        e.preventDefault();
        e.stopPropagation();
        const rect = vp.getBoundingClientRect();
        marqueeStart = { sx: e.clientX - rect.left, sy: e.clientY - rect.top, cx: e.clientX, cy: e.clientY };
        marqueeEl.style.left = `${marqueeStart.sx}px`;
        marqueeEl.style.top = `${marqueeStart.sy}px`;
        marqueeEl.style.width = '0px';
        marqueeEl.style.height = '0px';
        marqueeEl.style.display = 'block';
        interaction = null;
      }, true);

      window.addEventListener('mousemove', (e) => {
        if (!marqueeStart) return;
        const rect = vp.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const left = Math.min(marqueeStart.sx, x);
        const top = Math.min(marqueeStart.sy, y);
        const width = Math.abs(x - marqueeStart.sx);
        const height = Math.abs(y - marqueeStart.sy);
        marqueeEl.style.left = `${left}px`;
        marqueeEl.style.top = `${top}px`;
        marqueeEl.style.width = `${width}px`;
        marqueeEl.style.height = `${height}px`;
      });

      window.addEventListener('mouseup', (e) => {
        if (!marqueeStart) return;
        const rect = vp.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const x1 = Math.min(marqueeStart.sx, x);
        const y1 = Math.min(marqueeStart.sy, y);
        const x2 = Math.max(marqueeStart.sx, x);
        const y2 = Math.max(marqueeStart.sy, y);
        marqueeEl.style.display = 'none';
        marqueeStart = null;
        if (x2 - x1 < 4 && y2 - y1 < 4) return;

        const w1 = { x: (x1 - state.viewport.x) / state.viewport.zoom, y: (y1 - state.viewport.y) / state.viewport.zoom };
        const w2 = { x: (x2 - state.viewport.x) / state.viewport.zoom, y: (y2 - state.viewport.y) / state.viewport.zoom };
        const hits = [];
        state.nodes.forEach((n) => {
          const el = document.getElementById(`node-${n.id}`);
          const nw = el ? el.offsetWidth : (NODE_META[n.type] ? NODE_META[n.type].width : 280);
          const nh = el ? el.offsetHeight : 200;
          const overlap = !(w2.x < n.x || n.x + nw < w1.x || w2.y < n.y || n.y + nh < w1.y);
          if (overlap) hits.push(n.id);
        });
        selectedIds = new Set(hits);
        document.querySelectorAll('.node, .node-virtual-placeholder').forEach((dom) => {
          const nid = (dom.dataset && dom.dataset.nodeId) || String(dom.id || '').replace(/^node-/, '');
          if (dom.classList && typeof dom.classList.toggle === 'function') {
            dom.classList.toggle('selected', selectedIds.has(nid));
          }
        });
        renderInspector();
        toast(hits.length ? `已框选 ${hits.length} 个节点（拖动任意选中节点可整体移动）` : '框选范围内无节点');
      });
    }

    // Minimap exact click & drag panning
    const minimap = document.getElementById('minimap');
    const panToMinimapPoint = (clientX, clientY) => {
      const tr = window._lastMinimapTransform;
      const vpEl = document.getElementById('viewport');
      if (!minimap || !vpEl || !tr) return;
      const rect = minimap.getBoundingClientRect();
      if (!rect || !(rect.width > 0) || !(rect.height > 0) || !(tr.scale > 0)) return;
      const vpRect = vpEl.getBoundingClientRect();
      const px = ((clientX - rect.left) / rect.width) * tr.canvasW;
      const py = ((clientY - rect.top) / rect.height) * tr.canvasH;
      const worldX = (px - tr.offX) / tr.scale + tr.minX;
      const worldY = (py - tr.offY) / tr.scale + tr.minY;
      const nextX = Math.round(vpRect.width / 2 - worldX * state.viewport.zoom);
      const nextY = Math.round(vpRect.height / 2 - worldY * state.viewport.zoom);
      if (!Number.isFinite(nextX) || !Number.isFinite(nextY)) return;
      state.viewport.x = nextX;
      state.viewport.y = nextY;
      if (typeof scheduleCanvasFrame === 'function') {
        scheduleCanvasFrame({ viewport: true });
      } else {
        applyViewport();
      }
    };
    if (minimap) {
      minimap.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        minimapDragging = true;
        minimap.classList.add('dragging');
        panToMinimapPoint(e.clientX, e.clientY);
      }, true);
      window.addEventListener('mousemove', (e) => {
        if (!minimapDragging) return;
        panToMinimapPoint(e.clientX, e.clientY);
      });
      window.addEventListener('mouseup', () => {
        if (!minimapDragging) return;
        minimapDragging = false;
        minimap.classList.remove('dragging');
        saveLocal();
      });
    }
  }

  // Upgrade JSON import validation (intercepts jsonFileInput before fallback handler)
  function initValidatedJsonImport() {
    const inp = document.getElementById('jsonFileInput');
    if (!inp) return;
    inp.addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      e.stopImmediatePropagation();
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result || ''));
          if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.nodes)) {
            toast('JSON 导入失败：缺少有效 nodes 数组');
            return;
          }
          if (typeof window !== 'undefined' && typeof window.confirmReplaceCanvasState === 'function') {
            if (!window.confirmReplaceCanvasState('导入 JSON')) return;
          }
          pushHistory();
          if (parsed.projectId && String(parsed.projectId).trim()) {
            state.projectId = String(parsed.projectId).trim();
          }
          const ids = new Set();
          let maxNumericId = Number(state.nextId) || 100;
          state.nodes = parsed.nodes.map((n, i) => {
            const id = String((n && n.id) || `imp_${i + 1}`);
            ids.add(id);
            const numMatches = id.match(/\d+/g);
            if (numMatches) {
              numMatches.forEach((m) => {
                const v = Number(m);
                if (Number.isFinite(v) && v >= maxNumericId && v < 1e9) maxNumericId = v;
              });
            }
            const data = (n && n.data && typeof n.data === 'object') ? Object.assign({}, n.data) : {};
            if (n.type === 'character_card') {
              if (data.voiceSampleUrl === undefined) data.voiceSampleUrl = '';
              if (data.voiceSampleLabel === undefined) data.voiceSampleLabel = '';
              if (data.dubbingInstruction === undefined) data.dubbingInstruction = '';
            }
            return Object.assign({}, n, {
              id,
              type: String((n && n.type) || 'text'),
              title: String((n && n.title) || id),
              x: Number.isFinite(Number(n && n.x)) ? Number(n.x) : 32,
              y: Number.isFinite(Number(n && n.y)) ? Number(n.y) : 32 + i * 48,
              data,
            });
          });
          state.edges = Array.isArray(parsed.edges)
            ? parsed.edges.filter((ed) => ed && ids.has(String(ed.from)) && ids.has(String(ed.to)))
            : [];
          state.edges.forEach((ed) => {
            const numMatches = String((ed && ed.id) || '').match(/\d+/g);
            if (numMatches) {
              numMatches.forEach((m) => {
                const v = Number(m);
                if (Number.isFinite(v) && v >= maxNumericId && v < 1e9) maxNumericId = v;
              });
            }
          });
          state.nextId = Math.max(Number(parsed.nextId) || 0, maxNumericId + 1);
          state.groups = Array.isArray(parsed.groups) ? parsed.groups : [];
          state.timelineOrder = Array.isArray(parsed.timelineOrder) ? parsed.timelineOrder : [];
          if (parsed.envelope && typeof parsed.envelope === 'object' && typeof window !== 'undefined' && window.ReelNodeEnvelope && typeof window.ReelNodeEnvelope.importEnvelope === 'function') {
            // Strip any credential/settings segments before importing into the envelope; never touch local SETTINGS_KEY.
            const safeEnv = (typeof window.ReelNodeEnvelope.stripSecretsDeep === 'function')
              ? window.ReelNodeEnvelope.stripSecretsDeep(parsed.envelope, { dropEndpoints: true })
              : parsed.envelope;
            window.ReelNodeEnvelope.importEnvelope(safeEnv, { projectId: state.projectId, force: true, silent: true });
          } else if (typeof window !== 'undefined' && window.ReelNodeEnvelope && typeof window.ReelNodeEnvelope.syncProjectId === 'function') {
            window.ReelNodeEnvelope.syncProjectId(state.projectId);
          }
          // Explicitly ignore any imported settings / API keys / custom endpoint URLs.
          if (Array.isArray(parsed.subjectVault) && typeof window !== 'undefined' && window.setSubjectVault === 'function') {
            window.setSubjectVault(parsed.subjectVault);
          }
          if (parsed.cameraConfig && typeof parsed.cameraConfig === 'object' && typeof window !== 'undefined' && typeof window.setCameraConfig === 'function') {
            window.setCameraConfig(parsed.cameraConfig);
          }
          if (typeof window !== 'undefined' && typeof window.loadInspectorEnvelopeSections === 'function') {
            window.loadInspectorEnvelopeSections();
          }
          renderAll();
          if (typeof fitCanvasView === 'function') fitCanvasView();
          saveLocal();
          toast(`项目导入成功（${state.nodes.length} 节点 · ${state.edges.length} 连线）`);
        } catch (err) {
          toast('解析 JSON 失败：文件格式无效');
        }
      };
      reader.readAsText(f);
      e.target.value = '';
    }, true);
  }

  function bindParityControls() {
    // Asset Library modal
    const btnLib = document.getElementById('btnAssetLibrary');
    const modalLib = document.getElementById('assetLibModal');
    const btnCloseLib = document.getElementById('btnCloseAssetLib');
    if (btnLib) btnLib.addEventListener('click', openAssetLibrary);
    if (btnCloseLib && modalLib) btnCloseLib.addEventListener('click', () => modalLib.classList.remove('open'));
    if (modalLib) modalLib.addEventListener('click', (e) => { if (e.target === modalLib) modalLib.classList.remove('open'); });

    // AI Action Menu dropdown
    const btnAi = document.getElementById('btnAiMenu');
    const ddAi = document.getElementById('aiMenuDropdown');
    if (btnAi && ddAi) {
      btnAi.addEventListener('click', (e) => {
        e.stopPropagation();
        const r = btnAi.getBoundingClientRect();
        ddAi.style.top = `${Math.round(r.bottom + 6)}px`;
        ddAi.style.left = `${Math.max(8, Math.min(window.innerWidth - 240, Math.round(r.left)))}px`;
        ddAi.classList.toggle('open');
      });
      document.addEventListener('click', (e) => {
        if (!ddAi.contains(e.target) && e.target !== btnAi) ddAi.classList.remove('open');
      });
      ddAi.querySelectorAll('[data-ai-action]').forEach((item) => {
        item.addEventListener('click', () => runAiAction(item.dataset.aiAction));
      });
    }

    // Unified Queue drawer
    const btnQueue = document.getElementById('btnQueuePanel');
    const drawerQueue = document.getElementById('queueDrawer');
    const btnCloseQueue = document.getElementById('btnCloseQueue');
    if (btnQueue && drawerQueue) {
      btnQueue.addEventListener('click', () => {
        drawerQueue.classList.toggle('open');
        if (drawerQueue.classList.contains('open')) {
          refreshQueue();
          refreshBridgeReceipts();
        }
      });
    }
    if (btnCloseQueue && drawerQueue) btnCloseQueue.addEventListener('click', () => drawerQueue.classList.remove('open'));

    initMarqueeAndMinimap();
    initValidatedJsonImport();
    queueTasks = seedDefaultQueueIfEmpty();
    saveLocalQueue(queueTasks);
    assetLibItems = loadLocalAssetLib();
  }

  // Expose minimal hooks for inline card buttons and debugging
  window.saveCanvasNodeToAssetLibrary = saveCanvasNodeToAssetLibrary;
  window.openAssetLibrary = openAssetLibrary;
  window.runAiAction = runAiAction;
  window.refreshUnifiedQueue = refreshQueue;
  window.enqueueUnifiedQueueTask = enqueueLocalTask;
  window.getRunningQueueTaskForNode = getRunningQueueTaskForNode;
  window.refreshBridgeReceipts = refreshBridgeReceipts;
  window.settleBridgeReceiptItem = settleBridgeReceiptItem;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindParityControls);
  } else {
    bindParityControls();
  }
})();
