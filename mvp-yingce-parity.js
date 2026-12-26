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
    const inp = document.getElementById('sseBackendUrl');
    return ((inp && inp.value.trim()) || '').replace(/\/+$/, '');
  }

  function safeHtml(s) {
    return typeof escapeHtml === 'function' ? escapeHtml(s) : String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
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
  function loadLocalQueue() {
    try {
      const raw = localStorage.getItem(QUEUE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [];
  }

  function seedDefaultQueueIfEmpty() {
    const existing = loadLocalQueue();
    if (existing.length > 0) return existing;
    const now = new Date().toISOString();
    return [
      { id: 'q_seed_text', modality: 'text', title: '分镜提示词规划（订阅制）', mode: 'subscription-first', status: 'succeeded', progress: 100, error: '', attempts: 1, createdAt: now, updatedAt: now },
      { id: 'q_seed_image', modality: 'image', title: '主角四视图设定表', mode: 'subscription-first', status: 'running', progress: 55, error: '', attempts: 1, createdAt: now, updatedAt: now },
      { id: 'q_seed_video', modality: 'video', title: '镜头 #1 推进视频', mode: 'subscription-first', status: 'queued', progress: 0, error: '', attempts: 0, createdAt: now, updatedAt: now },
      { id: 'q_seed_audio', modality: 'audio', title: '角色声音样本 / 配音轨', mode: 'subscription-first', status: 'failed', progress: 20, error: '等待音频参考输入', attempts: 1, createdAt: now, updatedAt: now },
    ];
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

  async function refreshQueue() {
    const base = getBackendBaseUrl();
    if (base && location.protocol !== 'file:') {
      try {
        const r = await fetch(`${base}/api/queue`);
        if (r.ok) {
          const data = await r.json();
          if (Array.isArray(data.tasks)) {
            queueTasks = data.tasks;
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

  async function enqueueLocalTask(modality, title, prompt = '') {
    const runningCount = queueTasks.filter((t) => t.status === 'running').length;
    const modRunning = queueTasks.filter((t) => t.status === 'running' && t.modality === modality).length;
    const canRun = runningCount < DEFAULT_CONCURRENCY_CAP && modRunning < DEFAULT_CONCURRENCY_CAP;
    const task = {
      id: `q_${modality}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      modality,
      title: title || `${MOD_LABEL[modality] || modality}任务`,
      prompt,
      mode: 'subscription-first',
      status: canRun ? 'running' : 'queued',
      progress: canRun ? 25 : 0,
      error: '',
      attempts: canRun ? 1 : 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const base = getBackendBaseUrl();
    if (base && location.protocol !== 'file:') {
      try {
        const r = await fetch(`${base}/api/queue`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ modality, title: task.title, prompt }),
        });
        if (r.ok) {
          const data = await r.json();
          if (data.task) Object.assign(task, data.task);
        }
      } catch {}
    }
    queueTasks.unshift(task);
    saveLocalQueue(queueTasks);
    renderQueuePanel();
    return task;
  }

  async function cancelQueueItem(id) {
    const t = queueTasks.find((x) => x.id === id);
    if (!t) return;
    t.status = 'cancelled';
    t.error = '用户已取消';
    t.updatedAt = new Date().toISOString();
    const base = getBackendBaseUrl();
    if (base && location.protocol !== 'file:') {
      try { await fetch(`${base}/api/queue/${encodeURIComponent(id)}/cancel`, { method: 'POST' }); } catch {}
    }
    saveLocalQueue(queueTasks);
    renderQueuePanel();
    toast(`已取消任务：${t.title}`);
  }

  async function retryQueueItem(id) {
    const t = queueTasks.find((x) => x.id === id);
    if (!t) return;
    const runningCount = queueTasks.filter((t) => t.status === 'running').length;
    t.status = runningCount < DEFAULT_CONCURRENCY_CAP ? 'running' : 'queued';
    t.progress = t.status === 'running' ? 15 : 0;
    t.error = '';
    t.attempts = (Number(t.attempts) || 0) + (t.status === 'running' ? 1 : 0);
    t.updatedAt = new Date().toISOString();
    const base = getBackendBaseUrl();
    if (base && location.protocol !== 'file:') {
      try { await fetch(`${base}/api/queue/${encodeURIComponent(id)}/retry`, { method: 'POST' }); } catch {}
    }
    saveLocalQueue(queueTasks);
    renderQueuePanel();
    toast(`已重试任务：${t.title}`);
  }

  function renderQueuePanel() {
    const body = document.getElementById('queueDrawerBody');
    if (!body) return;
    const running = queueTasks.filter((t) => t.status === 'running').length;
    const queued = queueTasks.filter((t) => t.status === 'queued').length;
    const filtered = activeQueueMod === 'all' ? queueTasks : queueTasks.filter((t) => t.modality === activeQueueMod);
    body.innerHTML = `
      <div class="queue-cap-bar">
        <span>四类统一调度 · 订阅制优先</span>
        <strong style="color:#7dd3fc;">并发 ${running}/${DEFAULT_CONCURRENCY_CAP} · 排队 ${queued}</strong>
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
        ${filtered.length ? filtered.map((t) => `
          <div class="yp-card" data-q-id="${safeAttr(t.id)}">
            <div class="yp-card-meta">
              <div class="yp-card-title">
                <span class="q-status ${safeAttr(t.status)}">${STATUS_LABEL[t.status] || t.status}</span>
                <span style="margin-left:4px;">[${MOD_LABEL[t.modality] || t.modality}] ${safeHtml(t.title)}</span>
              </div>
              <div class="q-progress"><span style="width:${Math.max(0, Math.min(100, Number(t.progress) || 0))}%"></span></div>
              ${t.error ? `<div class="yp-card-sub" style="color:#fda4af;">${safeHtml(t.error)}</div>` : `<div class="yp-card-sub">进度 ${Number(t.progress) || 0}% · 尝试 ${Number(t.attempts) || 0} 次</div>`}
            </div>
            <div class="yp-card-actions">
              ${(t.status === 'queued' || t.status === 'running') ? `<button type="button" class="btn btn-sm btn-danger" data-q-cancel="${safeAttr(t.id)}">取消</button>` : ''}
              ${(t.status === 'failed' || t.status === 'cancelled') ? `<button type="button" class="btn btn-sm btn-primary" data-q-retry="${safeAttr(t.id)}">重试</button>` : ''}
            </div>
          </div>`).join('') : `<div class="yp-empty">当前筛选下暂无排队任务</div>`}
      </div>
    `;
    body.querySelectorAll('[data-q-mod]').forEach((b) => {
      b.addEventListener('click', () => { activeQueueMod = b.dataset.qMod; renderQueuePanel(); });
    });
    body.querySelectorAll('[data-q-add]').forEach((b) => {
      b.addEventListener('click', () => {
        const mod = b.dataset.qAdd;
        enqueueLocalTask(mod, `${MOD_LABEL[mod]}生成任务（订阅制）`);
      });
    });
    body.querySelectorAll('[data-q-cancel]').forEach((b) => {
      b.addEventListener('click', () => cancelQueueItem(b.dataset.qCancel));
    });
    body.querySelectorAll('[data-q-retry]').forEach((b) => {
      b.addEventListener('click', () => retryQueueItem(b.dataset.qRetry));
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
          { num: 1, size: 'LS', move: 'push', duration: 3, imgPrompt: `${refs ? refs + ' ' : ''}建立镜头：交代空间与光影（待填）`, vidPrompt: '缓慢推进' },
          { num: 2, size: 'MCU', move: 'tracking', duration: 3, imgPrompt: `${refs ? refs + ' ' : ''}中近景：主体动作推进（待填）`, vidPrompt: '跟随镜头' },
          { num: 3, size: 'CU', move: 'push', duration: 2, imgPrompt: `${refs ? refs + ' ' : ''}特写：表情与道具收束（待填）`, vidPrompt: '微推镜头' },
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
        renderNodes();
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
      const vpRect = vpEl.getBoundingClientRect();
      const px = ((clientX - rect.left) / rect.width) * tr.canvasW;
      const py = ((clientY - rect.top) / rect.height) * tr.canvasH;
      const worldX = (px - tr.offX) / tr.scale + tr.minX;
      const worldY = (py - tr.offY) / tr.scale + tr.minY;
      state.viewport.x = Math.round(vpRect.width / 2 - worldX * state.viewport.zoom);
      state.viewport.y = Math.round(vpRect.height / 2 - worldY * state.viewport.zoom);
      applyViewport();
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
          pushHistory();
          const ids = new Set();
          state.nodes = parsed.nodes.map((n, i) => {
            const id = String((n && n.id) || `imp_${i + 1}`);
            ids.add(id);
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
          state.groups = Array.isArray(parsed.groups) ? parsed.groups : [];
          state.timelineOrder = Array.isArray(parsed.timelineOrder) ? parsed.timelineOrder : [];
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
        if (drawerQueue.classList.contains('open')) refreshQueue();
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

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindParityControls);
  } else {
    bindParityControls();
  }
})();
