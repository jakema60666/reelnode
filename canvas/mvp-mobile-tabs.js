/* ReelNode Mobile Four-Tab Studio Controller (mvp-mobile-tabs.js)
 * Zero-dependency classic script providing LibTV-inspired mobile navigation:
 * - Bottom 4 tabs: 进度 / 画布 / 资产 / 我的 (<= 768px)
 * - Full-screen Progress panel with live real counts & artifact cards (honest 0 / — fallback)
 * - Full-screen Assets panel with type filter chips & honest thumbnails (no fabricated previews)
 * - Full-screen Profile / My panel mirroring real mode/account/cost/save pills & proxied actions
 * - Canvas FAB "+" bottom action sheet exposing all 10 palette node types + all 37 toolbar tools
 */
'use strict';

(function initReelNodeMobileTabs() {
  const TAB_IDS = ['progress', 'canvas', 'assets', 'profile'];
  const MOBILE_PREFS_KEY = 'reelnode_mobile_tabs_prefs_v1';
  const ARTIFACT_TYPES = ['image', 'video', 'audio', 'compose'];
  const ASSET_TYPES = [
    'character_card',
    'scene_card',
    'turnaround_4',
    'anchor_grid',
    'image',
    'video',
    'audio',
    'compose',
  ];

  const GROUP_META = [
    { id: 'palette', label: '新增节点' },
    { id: 'edit', label: '编辑' },
    { id: 'view', label: '视图' },
    { id: 'tools', label: 'AI制作' },
    { id: 'assets', label: '资产配置' },
    { id: 'export', label: '生成导出' },
    { id: 'system', label: '系统与面板' },
  ];

  // Single source of truth for mobile entry points (anti-regression mapping).
  // Every entry declares { feature_id, label, group, targetId | addType }.
  const FEATURE_MAP = [
    // Palette node types (10)
    { feature_id: 'palette.script', label: '分镜', group: 'palette', addType: 'script', color: '#8b5cf6', surfaces: ['sheet'] },
    { feature_id: 'palette.text', label: '文本', group: 'palette', addType: 'text', color: '#f59e0b', surfaces: ['sheet'] },
    { feature_id: 'palette.image', label: '图像', group: 'palette', addType: 'image', color: '#6366f1', surfaces: ['sheet'] },
    { feature_id: 'palette.video', label: '视频', group: 'palette', addType: 'video', color: '#06b6d4', surfaces: ['sheet'] },
    { feature_id: 'palette.audio', label: '音频', group: 'palette', addType: 'audio', color: '#10b981', surfaces: ['sheet'] },
    { feature_id: 'palette.compose', label: '合成', group: 'palette', addType: 'compose', color: '#f43f5e', surfaces: ['sheet'] },
    { feature_id: 'palette.character_card', label: '角色卡', group: 'palette', addType: 'character_card', color: '#f472b6', surfaces: ['sheet'] },
    { feature_id: 'palette.scene_card', label: '场景卡', group: 'palette', addType: 'scene_card', color: '#38bdf8', surfaces: ['sheet'] },
    { feature_id: 'palette.turnaround_4', label: '四视图', group: 'palette', addType: 'turnaround_4', color: '#a78bfa', surfaces: ['sheet'] },
    { feature_id: 'palette.anchor_grid', label: '锚点格', group: 'palette', addType: 'anchor_grid', color: '#2dd4bf', surfaces: ['sheet'] },

    // Topbar: Edit (7)
    { feature_id: 'edit.undo', label: '撤销', group: 'edit', targetId: 'btnUndo', surfaces: ['sheet'] },
    { feature_id: 'edit.redo', label: '重做', group: 'edit', targetId: 'btnRedo', surfaces: ['sheet'] },
    { feature_id: 'edit.group', label: '编组', group: 'edit', targetId: 'btnGroup', surfaces: ['sheet'] },
    { feature_id: 'edit.box_select', label: '框选', group: 'edit', targetId: 'btnBoxSelect', surfaces: ['sheet'], canvasSwitch: true },
    { feature_id: 'edit.snap', label: '网格吸附', group: 'edit', targetId: 'btnSnap', surfaces: ['sheet'] },
    { feature_id: 'edit.auto_layout', label: '自动排版', group: 'edit', targetId: 'btnAutoLayout', surfaces: ['sheet'], canvasSwitch: true },
    { feature_id: 'edit.fit', label: '适应视图', group: 'edit', targetId: 'btnFit', surfaces: ['sheet'], canvasSwitch: true },

    // Topbar: View (4)
    { feature_id: 'view.locate_char', label: '定位角色', group: 'view', targetId: 'btnLocateChar', surfaces: ['sheet'], canvasSwitch: true },
    { feature_id: 'view.locate_scene', label: '定位场景', group: 'view', targetId: 'btnLocateScene', surfaces: ['sheet'], canvasSwitch: true },
    { feature_id: 'view.canvas', label: '画布', group: 'view', targetId: 'btnViewCanvas', surfaces: ['sheet'], canvasSwitch: true },
    { feature_id: 'view.storyboard', label: '故事板', group: 'view', targetId: 'btnViewStoryboard', surfaces: ['sheet'], canvasSwitch: true },

    // Topbar: AI Tools (16)
    { feature_id: 'tools.ai_menu', label: 'AI 操作', group: 'tools', targetId: 'btnAiMenu', surfaces: ['sheet'] },
    { feature_id: 'tools.script_import', label: '剧本导入', group: 'tools', targetId: 'btnScriptImport', surfaces: ['sheet'] },
    { feature_id: 'tools.queue_panel', label: '生成队列', group: 'tools', targetId: 'btnQueuePanel', surfaces: ['sheet'] },
    { feature_id: 'tools.huobao_prompt', label: '分段提示词', group: 'tools', targetId: 'btnHuobaoPrompt', surfaces: ['sheet'] },
    { feature_id: 'tools.sensitive_check', label: '敏感表述改写', group: 'tools', targetId: 'btnSensitiveCheck', surfaces: ['sheet'] },
    { feature_id: 'tools.quality_gates', label: '质量门禁', group: 'tools', targetId: 'btnQualityGates', surfaces: ['sheet'] },
    { feature_id: 'tools.flow_plan', label: 'Flow 8 秒规划', group: 'tools', targetId: 'btnFlowPlan', surfaces: ['sheet'] },
    { feature_id: 'tools.voice_pipeline', label: '声音链路', group: 'tools', targetId: 'btnVoicePipeline', surfaces: ['sheet'] },
    { feature_id: 'tools.turnaround_backfill', label: '四视图回填', group: 'tools', targetId: 'btnTurnaroundBackfill', surfaces: ['sheet'] },
    { feature_id: 'tools.chapter_pipeline', label: '章节流水线', group: 'tools', targetId: 'btnChapterPipeline', surfaces: ['sheet'] },
    { feature_id: 'tools.director_stage', label: '3D 导演台', group: 'tools', targetId: 'btnDirectorStage', surfaces: ['sheet'] },
    { feature_id: 'tools.timeline_editor', label: '时间线', group: 'tools', targetId: 'btnTimelineEditor', surfaces: ['sheet'] },
    { feature_id: 'tools.multicam_grid', label: '九宫格', group: 'tools', targetId: 'btnMulticamGrid', surfaces: ['sheet'] },
    { feature_id: 'tools.lighting_presets', label: '灯光预设', group: 'tools', targetId: 'btnLightingPresets', surfaces: ['sheet'] },
    { feature_id: 'tools.character_wardrobe', label: '造型室', group: 'tools', targetId: 'btnCharacterWardrobe', surfaces: ['sheet'] },
    { feature_id: 'tools.style_packs', label: '风格包', group: 'tools', targetId: 'btnStylePacks', surfaces: ['sheet'] },

    // Topbar: Assets & Config (4)
    { feature_id: 'assets.library', label: '资产库', group: 'assets', targetId: 'btnAssetLibrary', assetsLabel: '跨项目资产库', surfaces: ['sheet', 'assets'] },
    { feature_id: 'assets.logs', label: '日志', group: 'assets', targetId: 'btnLogs', profileLabel: '活动与错误日志', desc: '查看实时记录', profileOrder: 50, surfaces: ['sheet', 'profile'] },
    { feature_id: 'assets.toggle_inspector', label: '属性面板', group: 'assets', targetId: 'btnToggleInsp', surfaces: ['sheet'] },
    { feature_id: 'assets.settings', label: 'API 设置', group: 'assets', targetId: 'btnSettings', profileLabel: 'API 设置（BYOK）', desc: '可选直连 Gemini / OpenAI', profileOrder: 40, surfaces: ['sheet', 'profile'] },

    // Topbar: Generation & Export (6)
    { feature_id: 'export.batch_run', label: '批量生成', group: 'export', targetId: 'btnBatchRun', surfaces: ['sheet'] },
    { feature_id: 'export.contact_sheet', label: '导出联系表', group: 'export', targetId: 'btnContactSheet', desc: '生成 4K 联系表 PNG', profileOrder: 100, surfaces: ['sheet', 'profile'] },
    { feature_id: 'export.csv', label: '导出 CSV', group: 'export', targetId: 'btnExportCsv', desc: '导出分镜表', profileOrder: 90, surfaces: ['sheet', 'profile'] },
    { feature_id: 'export.json', label: '导出 JSON', group: 'export', targetId: 'btnExportJson', desc: '保存当前工程文件', profileOrder: 70, surfaces: ['sheet', 'profile'] },
    { feature_id: 'export.import_json', label: '导入 JSON', group: 'export', targetId: 'btnImportJson', desc: '加载本地工程文件', profileOrder: 80, surfaces: ['sheet', 'profile'] },
    { feature_id: 'export.reset_demo', label: '重置示例', group: 'export', targetId: 'btnResetDemo', profileLabel: '恢复示例工程', desc: '重置为《雨夜追击》', profileOrder: 110, danger: true, surfaces: ['sheet', 'profile'] },

    // System: Mode / Account / Cost / Studio R18 Panel (4)
    { feature_id: 'system.mode', label: '运行模式切换', group: 'system', targetId: 'modeBadge', desc: '网页订阅 / API 备选', profileOrder: 10, surfaces: ['sheet', 'profile'] },
    { feature_id: 'system.account', label: '账号槽位管理', group: 'system', targetId: 'accountPill', desc: '切换 Google /u/N 账号', profileOrder: 20, surfaces: ['sheet', 'profile'] },
    { feature_id: 'system.cost', label: '成本明细与预算', group: 'system', targetId: 'costPill', desc: '查看预估成本与日志', profileOrder: 30, surfaces: ['sheet', 'profile'] },
    { feature_id: 'system.studio_r18', label: '制片面板', group: 'system', targetId: 'btnToggleStudioR18', desc: '一致性 / 可靠性 / 导出', profileOrder: 60, surfaces: ['sheet', 'profile'] },
  ];

  const NODE_TYPE_FALLBACK = {
    script: { label: '剧本/分镜', color: '#8b5cf6' },
    text: { label: '文本/提示词', color: '#f59e0b' },
    image: { label: '图像节点', color: '#6366f1' },
    video: { label: '视频节点', color: '#06b6d4' },
    audio: { label: '音频节点', color: '#10b981' },
    compose: { label: '视频合成', color: '#f43f5e' },
    character_card: { label: '角色卡', color: '#f472b6' },
    scene_card: { label: '场景卡', color: '#38bdf8' },
    turnaround_4: { label: '四视图', color: '#a78bfa' },
    anchor_grid: { label: '锚点格', color: '#2dd4bf' },
  };

  // Derived views from FEATURE_MAP (never hand-maintained duplicates).
  const PALETTE_ITEMS = FEATURE_MAP
    .filter((f) => f.group === 'palette' && f.addType)
    .map((f) => ({ feature_id: f.feature_id, type: f.addType, label: f.label, color: f.color }));

  const TOOLBAR_GROUPS = GROUP_META
    .filter((g) => g.id !== 'palette' && g.id !== 'system')
    .map((g) => ({
      id: g.id,
      label: g.label,
      buttons: FEATURE_MAP
        .filter((f) => f.group === g.id && f.targetId)
        .map((f) => ({ feature_id: f.feature_id, id: f.targetId, fallback: f.label })),
    }));

  const PROFILE_ACTIONS = FEATURE_MAP
    .filter((f) => Array.isArray(f.surfaces) && f.surfaces.indexOf('profile') >= 0 && f.targetId)
    .sort((a, b) => (a.profileOrder || 999) - (b.profileOrder || 999))
    .map((f) => ({
      feature_id: f.feature_id,
      id: f.targetId,
      label: f.profileLabel || f.label,
      desc: f.desc || '',
      danger: Boolean(f.danger),
    }));

  const ASSET_FILTERS = [
    { id: 'all', label: '全部', types: ASSET_TYPES },
    { id: 'character', label: '角色', types: ['character_card', 'turnaround_4'] },
    { id: 'scene', label: '场景', types: ['scene_card', 'anchor_grid'] },
    { id: 'image', label: '图像', types: ['image'] },
    { id: 'video', label: '视频', types: ['video', 'compose'] },
    { id: 'audio', label: '音频', types: ['audio'] },
  ];

  // Independent navigation stack & view state preserved per tab.
  const tabState = {
    progress: { scrollTop: 0, filter: null, selectedNodeId: null, sheetOpen: false, stack: [] },
    canvas: { scrollTop: 0, filter: null, selectedNodeId: null, sheetOpen: false, stack: [], viewport: null },
    assets: { scrollTop: 0, filter: 'all', selectedNodeId: null, sheetOpen: false, stack: [] },
    profile: { scrollTop: 0, filter: null, selectedNodeId: null, sheetOpen: false, stack: [] },
  };
  const panelRendered = { progress: false, assets: false, profile: false };
  const lastRenderSig = { progress: '', assets: '', profile: '' };

  let activeTab = 'canvas';
  let activeAssetFilter = 'all';
  let initialized = false;
  let hidingOverlaysForSwitch = false;
  let inspectorObserver = null;
  let refreshTimer = null;

  function loadMobilePrefs() {
    try {
      if (typeof localStorage === 'undefined') return;
      const raw = localStorage.getItem(MOBILE_PREFS_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        if (TAB_IDS.indexOf(parsed.activeTab) >= 0) {
          activeTab = parsed.activeTab;
        }
        if (ASSET_FILTERS.some((f) => f.id === parsed.assetFilter)) {
          activeAssetFilter = parsed.assetFilter;
          tabState.assets.filter = parsed.assetFilter;
        }
      }
    } catch (e) {}
  }

  function saveMobilePrefs() {
    try {
      if (typeof localStorage === 'undefined') return;
      // Strictly persist ONLY activeTab and assetFilter (zero sensitive data).
      localStorage.setItem(MOBILE_PREFS_KEY, JSON.stringify({
        activeTab,
        assetFilter: activeAssetFilter,
      }));
    } catch (e) {}
  }

  function getTabPanelEl(tab) {
    const map = {
      progress: 'mobPanelProgress',
      assets: 'mobPanelAssets',
      profile: 'mobPanelProfile',
    };
    return map[tab] ? document.getElementById(map[tab]) : null;
  }

  function getCurrentSelectedNodeId() {
    if (typeof selectedIds !== 'undefined' && selectedIds && typeof selectedIds.size === 'number' && selectedIds.size > 0) {
      const iter = selectedIds.values();
      const first = iter.next();
      return first && !first.done ? first.value : null;
    }
    return null;
  }

  function snapshotViewport() {
    const appState = getAppState();
    if (appState && appState.viewport && typeof appState.viewport === 'object') {
      const v = appState.viewport;
      if (typeof v.x === 'number' && typeof v.y === 'number' && typeof v.zoom === 'number') {
        return { x: v.x, y: v.y, zoom: v.zoom };
      }
    }
    return null;
  }

  function isSheetOpen() {
    const sheet = document.getElementById('mobActionSheet');
    return Boolean(sheet && sheet.classList.contains('open'));
  }

  function isInspectorMobileOpen() {
    const panel = document.getElementById('inspectorPanel');
    return Boolean(panel && panel.classList.contains('mobile-open'));
  }

  function syncDrawerOpenState() {
    const anyOpen = isSheetOpen() || isInspectorMobileOpen();
    if (typeof document !== 'undefined' && document.body && document.body.classList) {
      document.body.classList.toggle('mob-drawer-open', anyOpen);
    }
    const bar = document.getElementById('mobileBottomBar');
    if (bar) {
      if (anyOpen) {
        bar.setAttribute('aria-hidden', 'true');
      } else if (typeof bar.removeAttribute === 'function') {
        bar.removeAttribute('aria-hidden');
      } else {
        bar.setAttribute('aria-hidden', 'false');
      }
    }
  }

  function pushStackEntry(tab, entry) {
    const ts = tabState[tab];
    if (!ts) return;
    if (ts.stack[ts.stack.length - 1] !== entry) {
      ts.stack.push(entry);
    }
    ts.sheetOpen = ts.stack.length > 0;
  }

  function removeStackEntry(tab, entry) {
    const ts = tabState[tab];
    if (!ts) return;
    const idx = ts.stack.lastIndexOf(entry);
    if (idx >= 0) ts.stack.splice(idx, 1);
    ts.sheetOpen = ts.stack.length > 0;
  }

  function saveTabState(tab) {
    const ts = tabState[tab];
    if (!ts) return;
    const panel = getTabPanelEl(tab);
    if (panel) {
      ts.scrollTop = Number(panel.scrollTop) || 0;
    }
    if (tab === 'assets') {
      ts.filter = activeAssetFilter;
    }
    if (tab === 'canvas') {
      const vp = snapshotViewport();
      if (vp) ts.viewport = vp;
      const sel = getCurrentSelectedNodeId();
      if (sel !== null) ts.selectedNodeId = sel;
    }
    ts.sheetOpen = ts.stack.length > 0 || isSheetOpen() || (tab === 'canvas' && isInspectorMobileOpen());
  }

  function hideOverlaysForTabSwitch() {
    hidingOverlaysForSwitch = true;
    try {
      if (isSheetOpen()) {
        const sheet = document.getElementById('mobActionSheet');
        const backdrop = document.getElementById('mobSheetBackdrop');
        if (sheet) {
          sheet.classList.remove('open');
          sheet.setAttribute('aria-hidden', 'true');
        }
        if (backdrop) backdrop.classList.remove('open');
      }
      if (isInspectorMobileOpen()) {
        if (typeof closeMobileInspectorDrawer === 'function') {
          closeMobileInspectorDrawer();
        } else {
          const panel = document.getElementById('inspectorPanel');
          const backdrop = document.getElementById('inspBackdrop');
          if (panel) panel.classList.remove('mobile-open');
          if (backdrop) backdrop.classList.remove('open');
        }
      }
    } finally {
      hidingOverlaysForSwitch = false;
      syncDrawerOpenState();
    }
  }

  function getTabState(tab) {
    if (tab) {
      const ts = tabState[tab];
      if (!ts) return null;
      return Object.assign({}, ts, {
        stack: ts.stack.slice(),
        viewport: ts.viewport ? Object.assign({}, ts.viewport) : null,
      });
    }
    const copy = {};
    TAB_IDS.forEach((id) => {
      copy[id] = getTabState(id);
    });
    return copy;
  }

  function safeHtml(str) {
    if (typeof window !== 'undefined' && typeof window.escapeHtml === 'function') {
      return window.escapeHtml(str);
    }
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeAttr(str) {
    if (typeof window !== 'undefined' && typeof window.escapeAttr === 'function') {
      return window.escapeAttr(str);
    }
    return safeHtml(str);
  }

  function safeMediaUrl(url) {
    const u = String(url || '').trim();
    if (!u) return '';
    if (
      u.startsWith('data:image/') ||
      u.startsWith('blob:') ||
      u.startsWith('https://') ||
      u.startsWith('http://') ||
      u.startsWith('./') ||
      u.startsWith('/')
    ) {
      return u;
    }
    return '';
  }

  function getNodeMetaInfo(type) {
    const globalMeta = (typeof NODE_META !== 'undefined' && NODE_META) ? NODE_META[type] : null;
    const fb = NODE_TYPE_FALLBACK[type] || { label: type || '未知', color: '#94a3b8' };
    return {
      label: (globalMeta && globalMeta.label) || fb.label,
      color: (globalMeta && globalMeta.color) || fb.color,
    };
  }

  function getAppState() {
    if (typeof state !== 'undefined' && state && Array.isArray(state.nodes)) {
      return state;
    }
    return null;
  }

  function getMediaCacheEntry(nodeId) {
    if (typeof mediaCache !== 'undefined' && mediaCache && mediaCache[nodeId]) {
      return mediaCache[nodeId];
    }
    return null;
  }

  function getNodeThumbnail(node) {
    if (!node) return '';
    const cached = getMediaCacheEntry(node.id);
    if (cached && cached.imgUrl) {
      const ok = safeMediaUrl(cached.imgUrl);
      if (ok) return ok;
    }
    const d = node.data || {};
    if (d.imageUrl) {
      const ok = safeMediaUrl(d.imageUrl);
      if (ok) return ok;
    }
    if (d.thumbnailUrl) {
      const ok = safeMediaUrl(d.thumbnailUrl);
      if (ok) return ok;
    }
    if (d.posterUrl) {
      const ok = safeMediaUrl(d.posterUrl);
      if (ok) return ok;
    }
    return '';
  }

  function isNodeGenerated(node) {
    if (!node) return false;
    const d = node.data || {};
    if (d.generated === true) return true;
    const cached = getMediaCacheEntry(node.id);
    if (cached && (cached.imgUrl || cached.videoUrl || cached.audioUrl)) return true;
    if (d.imageUrl || d.videoUrl || d.audioUrl) return true;
    if (d.agentStatus === 'done') return true;
    return false;
  }

  function getNodeStatusInfo(node) {
    const d = (node && node.data) || {};
    if (d.stale) return { text: 'STALE', cls: 'stale' };
    if (d.agentStatus === 'in_progress' || d.agentStatus === 'claimed') {
      return { text: '生成中', cls: 'running' };
    }
    if (d.agentStatus === 'awaiting_review') {
      return { text: '待审片', cls: 'stale' };
    }
    if (isNodeGenerated(node)) {
      return { text: node && node.type === 'compose' ? '已合成' : '已生成', cls: 'done' };
    }
    return { text: '待生成', cls: 'pending' };
  }

  function readTextFromId(id, fallback) {
    const el = document.getElementById(id);
    if (!el) return fallback;
    const txt = String(el.textContent || '').trim();
    return txt || fallback;
  }

  function computeStats() {
    const appState = getAppState();
    const queueEl = document.getElementById('queueBadge');
    const queueRaw = queueEl ? String(queueEl.textContent || '').trim() : '';
    const queueCount = queueRaw !== '' && /^\d+$/.test(queueRaw) ? Number(queueRaw) : (queueEl ? 0 : null);

    if (!appState) {
      return {
        hasState: false,
        totalNodes: null,
        totalEdges: null,
        typeCounts: {},
        shotCount: null,
        generatedCount: null,
        pendingCount: null,
        staleCount: null,
        queueCount,
        artifacts: [],
      };
    }

    const nodes = appState.nodes;
    const edges = Array.isArray(appState.edges) ? appState.edges : [];
    const typeCounts = {};
    PALETTE_ITEMS.forEach((p) => { typeCounts[p.type] = 0; });

    let shotCount = 0;
    let staleCount = 0;
    let generatedCount = 0;
    let pendingCount = 0;
    const artifacts = [];

    nodes.forEach((n) => {
      if (!n) return;
      const t = n.type || 'unknown';
      typeCounts[t] = (typeCounts[t] || 0) + 1;
      const d = n.data || {};
      if (t === 'script' && Array.isArray(d.shots)) {
        shotCount += d.shots.length;
      }
      if (d.stale) staleCount += 1;
      if (ARTIFACT_TYPES.indexOf(t) >= 0) {
        artifacts.push(n);
        if (isNodeGenerated(n)) generatedCount += 1;
        else pendingCount += 1;
      }
    });

    return {
      hasState: true,
      totalNodes: nodes.length,
      totalEdges: edges.length,
      typeCounts,
      shotCount,
      generatedCount,
      pendingCount,
      staleCount,
      queueCount,
      artifacts,
    };
  }

  function fmtVal(v) {
    return (v === null || v === undefined || Number.isNaN(v)) ? '—' : String(v);
  }

  function getNodeSubtitle(node) {
    const d = (node && node.data) || {};
    if (node.type === 'script') {
      const cnt = Array.isArray(d.shots) ? d.shots.length : 0;
      return `分镜 ${cnt} 镜`;
    }
    if (node.type === 'character_card' || node.type === 'scene_card') {
      const tag = d.slotTag ? `@${String(d.slotTag).replace(/^@+/, '')}` : '';
      const lockTxt = d.locked ? '已锁定' : '未锁定';
      return [tag, lockTxt, d.lockNotes || ''].filter(Boolean).join(' · ').slice(0, 60);
    }
    if (node.type === 'image') {
      return [d.ratio || '', d.lens || '', d.prompt || ''].filter(Boolean).join(' · ').slice(0, 60);
    }
    if (node.type === 'video') {
      return [d.duration ? `${d.duration}s` : '', d.move || d.cameraMove || '', d.caption || d.prompt || ''].filter(Boolean).join(' · ').slice(0, 60);
    }
    if (node.type === 'audio') {
      return [d.mode || '音频', d.duration ? `${d.duration}s` : '', d.text || ''].filter(Boolean).join(' · ').slice(0, 60);
    }
    if (node.type === 'compose') {
      return [d.resolution || '', d.note || ''].filter(Boolean).join(' · ').slice(0, 60);
    }
    return String(d.prompt || d.slotTag || d.note || '').slice(0, 60);
  }

  function buildItemCardHtml(node, selectedId) {
    const meta = getNodeMetaInfo(node.type);
    const status = getNodeStatusInfo(node);
    const thumb = getNodeThumbnail(node);
    const sub = getNodeSubtitle(node) || meta.label;
    const isSel = Boolean(selectedId && node.id === selectedId);
    const thumbHtml = thumb
      ? `<img src="${safeAttr(thumb)}" alt="${safeAttr(node.title || meta.label)}" loading="lazy">`
      : `<span class="mob-type-dot" style="background:${safeAttr(meta.color)}"></span><span class="mob-thumb-placeholder">${safeHtml(meta.label)}</span>`;

    return `<button type="button" class="mob-item-card${isSel ? ' is-selected' : ''}" data-mob-locate="${safeAttr(node.id)}"${isSel ? ' aria-current="true"' : ''}>
      <div class="mob-item-thumb">${thumbHtml}</div>
      <div class="mob-item-main">
        <div class="mob-item-title">${safeHtml(node.title || meta.label)}</div>
        <div class="mob-item-meta">
          <span class="mob-status-badge kind">${safeHtml(meta.label)}</span>
          <span class="mob-status-badge ${safeAttr(status.cls)}">${safeHtml(status.text)}</span>
        </div>
        <div class="mob-item-sub">${safeHtml(sub)}</div>
      </div>
    </button>`;
  }

  function bindLocateCards(container, sourceTab) {
    if (!container) return;
    container.querySelectorAll('[data-mob-locate]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nodeId = btn.getAttribute('data-mob-locate');
        if (!nodeId) return;
        const tabKey = sourceTab || activeTab;
        if (tabState[tabKey]) {
          tabState[tabKey].selectedNodeId = nodeId;
          const srcPanel = getTabPanelEl(tabKey);
          if (srcPanel) tabState[tabKey].scrollTop = Number(srcPanel.scrollTop) || 0;
        }
        container.querySelectorAll('[data-mob-locate]').forEach((el) => {
          const hit = el.getAttribute('data-mob-locate') === nodeId;
          el.classList.toggle('is-selected', hit);
          if (hit) el.setAttribute('aria-current', 'true');
          else if (typeof el.removeAttribute === 'function') el.removeAttribute('aria-current');
        });
        locateAndInspectNode(nodeId);
      });
    });
  }

  function locateAndInspectNode(nodeId) {
    switchTab('canvas', { skipViewportRestore: true, skipSelectionRestore: true, skipSheetRestore: true });
    if (typeof window.flyToNode === 'function') {
      window.flyToNode(nodeId);
    }
    tabState.canvas.selectedNodeId = nodeId;
    const vp = snapshotViewport();
    if (vp) tabState.canvas.viewport = vp;
    openInspectorDrawerUI(true);
  }

  function openInspectorDrawerUI(pushToStack) {
    if (typeof openMobileInspectorDrawer === 'function') {
      openMobileInspectorDrawer();
    } else {
      const panel = document.getElementById('inspectorPanel');
      const backdrop = document.getElementById('inspBackdrop');
      if (panel) {
        panel.classList.remove('collapsed');
        panel.classList.add('mobile-open');
      }
      if (backdrop) backdrop.classList.add('open');
    }
    if (pushToStack !== false) {
      pushStackEntry('canvas', 'inspector');
    }
    syncDrawerOpenState();
  }

  function closeInspectorDrawerUI() {
    if (typeof closeMobileInspectorDrawer === 'function') {
      closeMobileInspectorDrawer();
    } else {
      const panel = document.getElementById('inspectorPanel');
      const backdrop = document.getElementById('inspBackdrop');
      if (panel) panel.classList.remove('mobile-open');
      if (backdrop) backdrop.classList.remove('open');
    }
    removeStackEntry('canvas', 'inspector');
    syncDrawerOpenState();
  }

  function updateProgressBadge(stats) {
    const badge = document.getElementById('mobTabProgressBadge');
    if (!badge) return;
    const stale = stats && typeof stats.staleCount === 'number' ? stats.staleCount : 0;
    if (stale > 0) {
      badge.textContent = String(stale);
      badge.classList.remove('is-zero');
    } else {
      badge.textContent = '';
      badge.classList.add('is-zero');
    }
  }

  function computeProgressSignature(stats) {
    const sel = tabState.progress.selectedNodeId || '';
    const artSig = stats.artifacts.map((n) => {
      const st = getNodeStatusInfo(n);
      return `${n.id}:${n.title || ''}:${st.text}:${getNodeThumbnail(n)}`;
    }).join('|');
    return [
      stats.hasState ? 1 : 0,
      stats.totalNodes,
      stats.totalEdges,
      stats.shotCount,
      stats.generatedCount,
      stats.pendingCount,
      stats.staleCount,
      stats.queueCount,
      JSON.stringify(stats.typeCounts),
      sel,
      artSig,
    ].join('~');
  }

  function renderProgressPanel(force) {
    const panel = document.getElementById('mobPanelProgress');
    if (!panel) return;
    const stats = computeStats();
    updateProgressBadge(stats);

    const sig = computeProgressSignature(stats);
    if (!force && panelRendered.progress && lastRenderSig.progress === sig) {
      return;
    }
    const prevScroll = panelRendered.progress ? (Number(panel.scrollTop) || tabState.progress.scrollTop) : tabState.progress.scrollTop;

    const typeRowsHtml = PALETTE_ITEMS.map((item) => {
      const count = stats.hasState ? (stats.typeCounts[item.type] || 0) : null;
      return `<div class="mob-type-row">
        <span class="mob-type-name">
          <span class="mob-type-dot" style="background:${safeAttr(item.color)}"></span>
          <span>${safeHtml(item.label)}</span>
        </span>
        <span class="mob-type-count">${safeHtml(fmtVal(count))}</span>
      </div>`;
    }).join('');

    const selectedProgressId = tabState.progress.selectedNodeId;
    const artifactHtml = !stats.hasState
      ? '<div class="mob-empty-hint">暂未读取到画布状态（—）</div>'
      : stats.artifacts.length === 0
        ? '<div class="mob-empty-hint">暂无图像 / 视频 / 音频 / 合成产物节点</div>'
        : stats.artifacts.map((n) => buildItemCardHtml(n, selectedProgressId)).join('');

    panel.innerHTML = `
      <div class="mob-panel-head">
        <div>
          <div class="mob-panel-title">项目进度</div>
          <div class="mob-panel-sub">实时读取画布状态 · 点击产物定位并编辑</div>
        </div>
        <button type="button" class="mob-panel-action-btn" id="mobBtnRefreshProgress">刷新</button>
      </div>

      <div class="mob-section">
        <div class="mob-section-title"><span>画布总览</span></div>
        <div class="mob-kpi-grid cols-3">
          <div class="mob-kpi-card">
            <span class="mob-kpi-label">节点总数</span>
            <span class="mob-kpi-val is-info">${safeHtml(fmtVal(stats.totalNodes))}</span>
          </div>
          <div class="mob-kpi-card">
            <span class="mob-kpi-label">连线</span>
            <span class="mob-kpi-val">${safeHtml(fmtVal(stats.totalEdges))}</span>
          </div>
          <div class="mob-kpi-card">
            <span class="mob-kpi-label">分镜镜数</span>
            <span class="mob-kpi-val">${safeHtml(fmtVal(stats.shotCount))}</span>
          </div>
        </div>
      </div>

      <div class="mob-section">
        <div class="mob-section-title"><span>生成状态（产物节点）</span></div>
        <div class="mob-kpi-grid">
          <div class="mob-kpi-card">
            <span class="mob-kpi-label">已生成</span>
            <span class="mob-kpi-val is-ok">${safeHtml(fmtVal(stats.generatedCount))}</span>
          </div>
          <div class="mob-kpi-card">
            <span class="mob-kpi-label">待生成</span>
            <span class="mob-kpi-val is-muted">${safeHtml(fmtVal(stats.pendingCount))}</span>
          </div>
          <div class="mob-kpi-card">
            <span class="mob-kpi-label">STALE 待确认</span>
            <span class="mob-kpi-val is-warn">${safeHtml(fmtVal(stats.staleCount))}</span>
          </div>
          <div class="mob-kpi-card">
            <span class="mob-kpi-label">队列数</span>
            <span class="mob-kpi-val is-info">${safeHtml(fmtVal(stats.queueCount))}</span>
          </div>
        </div>
      </div>

      <div class="mob-section">
        <div class="mob-section-title"><span>按类型计数</span></div>
        <div class="mob-type-grid">${typeRowsHtml}</div>
      </div>

      <div class="mob-section">
        <div class="mob-section-title">
          <span>产物清单（图像 / 视频 / 音频 / 合成）</span>
          <span>${safeHtml(fmtVal(stats.hasState ? stats.artifacts.length : null))}</span>
        </div>
        <div class="mob-card-list">${artifactHtml}</div>
      </div>
    `;

    panelRendered.progress = true;
    lastRenderSig.progress = sig;
    panel.scrollTop = prevScroll;
    tabState.progress.scrollTop = prevScroll;

    const btnRefresh = panel.querySelector('#mobBtnRefreshProgress');
    if (btnRefresh) btnRefresh.addEventListener('click', () => renderProgressPanel(true));
    bindLocateCards(panel, 'progress');
  }

  function computeAssetsSignature(appState, allAssets, filterId) {
    const sel = tabState.assets.selectedNodeId || '';
    const listSig = allAssets.map((n) => {
      const st = getNodeStatusInfo(n);
      return `${n.id}:${n.type}:${n.title || ''}:${st.text}:${getNodeThumbnail(n)}`;
    }).join('|');
    return `${appState ? 1 : 0}~${filterId}~${sel}~${listSig}`;
  }

  function renderAssetsPanel(force) {
    const panel = document.getElementById('mobPanelAssets');
    if (!panel) return;
    const appState = getAppState();
    const filterObj = ASSET_FILTERS.find((f) => f.id === activeAssetFilter) || ASSET_FILTERS[0];
    activeAssetFilter = filterObj.id;
    tabState.assets.filter = filterObj.id;
    const allAssets = appState
      ? appState.nodes.filter((n) => n && ASSET_TYPES.indexOf(n.type) >= 0)
      : [];

    const sig = computeAssetsSignature(appState, allAssets, filterObj.id);
    if (!force && panelRendered.assets && lastRenderSig.assets === sig) {
      return;
    }
    const prevScroll = panelRendered.assets ? (Number(panel.scrollTop) || tabState.assets.scrollTop) : tabState.assets.scrollTop;
    const filtered = allAssets.filter((n) => filterObj.types.indexOf(n.type) >= 0);

    const assetsFeature = FEATURE_MAP.find((f) => Array.isArray(f.surfaces) && f.surfaces.indexOf('assets') >= 0 && f.targetId);
    const libActionHtml = assetsFeature
      ? `<button type="button" class="mob-panel-action-btn primary" id="mobBtnOpenAssetLib" data-feature-id="${safeAttr(assetsFeature.feature_id)}" data-proxy-btn="${safeAttr(assetsFeature.targetId)}">${safeHtml(assetsFeature.assetsLabel || assetsFeature.label)}</button>`
      : '';

    const chipsHtml = ASSET_FILTERS.map((f) => {
      const count = appState
        ? allAssets.filter((n) => f.types.indexOf(n.type) >= 0).length
        : null;
      const active = f.id === activeAssetFilter;
      return `<button type="button" class="mob-filter-chip ${active ? 'active' : ''}" data-mob-asset-filter="${safeAttr(f.id)}" aria-pressed="${active ? 'true' : 'false'}">${safeHtml(f.label)}${count !== null ? ` (${safeHtml(count)})` : ''}</button>`;
    }).join('');

    const selectedAssetId = tabState.assets.selectedNodeId;
    const cardsHtml = !appState
      ? '<div class="mob-empty-hint">暂未读取到画布资产（—）</div>'
      : filtered.length === 0
        ? `<div class="mob-empty-hint">当前筛选「${safeHtml(filterObj.label)}」暂无资产</div>`
        : filtered.map((n) => buildItemCardHtml(n, selectedAssetId)).join('');

    panel.innerHTML = `
      <div class="mob-panel-head">
        <div>
          <div class="mob-panel-title">资产清单</div>
          <div class="mob-panel-sub">角色 / 场景 / 四视图 / 锚点格 / 媒体产物</div>
        </div>
        ${libActionHtml}
      </div>

      <div class="mob-filter-bar" role="group" aria-label="资产类型筛选">${chipsHtml}</div>

      <div class="mob-card-list">${cardsHtml}</div>
    `;

    panelRendered.assets = true;
    lastRenderSig.assets = sig;
    panel.scrollTop = prevScroll;
    tabState.assets.scrollTop = prevScroll;

    const libBtn = panel.querySelector('#mobBtnOpenAssetLib');
    if (libBtn && assetsFeature) {
      libBtn.addEventListener('click', () => triggerProxyButton(assetsFeature.targetId));
    }
    panel.querySelectorAll('[data-mob-asset-filter]').forEach((chip) => {
      chip.addEventListener('click', () => {
        activeAssetFilter = chip.getAttribute('data-mob-asset-filter') || 'all';
        tabState.assets.filter = activeAssetFilter;
        tabState.assets.scrollTop = 0;
        saveMobilePrefs();
        renderAssetsPanel(true);
        panel.scrollTop = 0;
      });
    });
    bindLocateCards(panel, 'assets');
  }

  function renderProfilePanel(force) {
    const panel = document.getElementById('mobPanelProfile');
    if (!panel) return;
    const modeTxt = readTextFromId('modeBadge', '—');
    const accTxt = readTextFromId('accountPill', '—');
    const costTxt = readTextFromId('costPill', '—');
    const saveTxt = readTextFromId('saveIndicator', '—');
    const studioExists = Boolean(document.getElementById('btnToggleStudioR18'));
    const sig = [modeTxt, accTxt, costTxt, saveTxt, studioExists ? 1 : 0].join('~');
    if (!force && panelRendered.profile && lastRenderSig.profile === sig) {
      return;
    }
    const prevScroll = panelRendered.profile ? (Number(panel.scrollTop) || tabState.profile.scrollTop) : tabState.profile.scrollTop;

    const actionsHtml = PROFILE_ACTIONS.map((a) => {
      const targetExists = Boolean(document.getElementById(a.id));
      if (a.id === 'btnToggleStudioR18' && !targetExists) return '';
      return `<button type="button" class="mob-list-btn ${a.danger ? 'danger' : ''}" data-feature-id="${safeAttr(a.feature_id)}" data-proxy-btn="${safeAttr(a.id)}">
        <span>${safeHtml(a.label)}</span>
        <small>${safeHtml(a.desc)}</small>
      </button>`;
    }).join('');

    panel.innerHTML = `
      <div class="mob-panel-head">
        <div>
          <div class="mob-panel-title">我的与系统设置</div>
          <div class="mob-panel-sub">实时读取当前模式、账号、成本与保存状态</div>
        </div>
      </div>

      <div class="mob-section">
        <div class="mob-section-title"><span>当前状态</span></div>
        <div class="mob-status-list">
          <div class="mob-status-row"><span class="mob-status-key">模式</span><span class="mob-status-val">${safeHtml(modeTxt)}</span></div>
          <div class="mob-status-row"><span class="mob-status-key">账号</span><span class="mob-status-val">${safeHtml(accTxt)}</span></div>
          <div class="mob-status-row"><span class="mob-status-key">成本</span><span class="mob-status-val">${safeHtml(costTxt)}</span></div>
          <div class="mob-status-row"><span class="mob-status-key">保存状态</span><span class="mob-status-val">${safeHtml(saveTxt)}</span></div>
        </div>
      </div>

      <div class="mob-section">
        <div class="mob-section-title"><span>快捷入口</span></div>
        <div class="mob-action-list">${actionsHtml}</div>
      </div>
    `;

    panelRendered.profile = true;
    lastRenderSig.profile = sig;
    panel.scrollTop = prevScroll;
    tabState.profile.scrollTop = prevScroll;

    panel.querySelectorAll('[data-proxy-btn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-proxy-btn');
        triggerProxyButton(id);
        setTimeout(() => {
          if (activeTab === 'profile') renderProfilePanel();
        }, 120);
      });
    });
  }

  function resolveFeatureLabel(feature) {
    if (feature.targetId) {
      const target = document.getElementById(feature.targetId);
      if (target) {
        const aria = String(target.getAttribute('aria-label') || '').trim();
        if (aria) return aria;
        const title = String(target.getAttribute('title') || '').trim();
        if (title) return title.split(/[（(]/)[0].trim();
      }
    }
    return feature.label;
  }

  function renderActionSheet() {
    const body = document.getElementById('mobSheetBody');
    if (!body) return;

    const sheetFeatures = FEATURE_MAP.filter((f) => Array.isArray(f.surfaces) && f.surfaces.indexOf('sheet') >= 0);

    const groupsHtml = GROUP_META.map((grp) => {
      const items = sheetFeatures.filter((f) => f.group === grp.id);
      if (items.length === 0) return '';
      const btnsHtml = items.map((f) => {
        if (f.addType) {
          return `<button type="button" class="mob-sheet-item" data-feature-id="${safeAttr(f.feature_id)}" data-mob-sheet-add="${safeAttr(f.addType)}">
            <span class="mob-type-dot" style="background:${safeAttr(f.color || '#94a3b8')}"></span>
            <span class="mob-sheet-item-label">${safeHtml(f.label)}</span>
          </button>`;
        }
        const lbl = resolveFeatureLabel(f);
        return `<button type="button" class="mob-sheet-item" data-feature-id="${safeAttr(f.feature_id)}" data-proxy-btn="${safeAttr(f.targetId)}" aria-label="${safeAttr(lbl)}">
          <span class="mob-sheet-item-label">${safeHtml(lbl)}</span>
        </button>`;
      }).join('');
      return `<div>
        <div class="mob-sheet-group-title">${safeHtml(grp.label)}</div>
        <div class="mob-sheet-grid">${btnsHtml}</div>
      </div>`;
    }).join('');

    body.innerHTML = groupsHtml;

    body.querySelectorAll('[data-mob-sheet-add]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const type = btn.getAttribute('data-mob-sheet-add');
        closeSheet();
        switchTab('canvas', { skipViewportRestore: true, skipSelectionRestore: true, skipSheetRestore: true });
        if (typeof addNode === 'function') {
          addNode(type);
        } else {
          const palBtn = document.querySelector(`[data-add="${type}"]`);
          if (palBtn) palBtn.click();
        }
        const sel = getCurrentSelectedNodeId();
        if (sel !== null) tabState.canvas.selectedNodeId = sel;
        openInspectorDrawerUI(true);
      });
    });

    body.querySelectorAll('[data-proxy-btn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-proxy-btn');
        const feat = FEATURE_MAP.find((f) => f.targetId === id);
        closeSheet();
        if (feat && feat.canvasSwitch) {
          switchTab('canvas');
        }
        triggerProxyButton(id);
      });
    });
  }

  function triggerProxyButton(id) {
    if (!id) return;
    if (id === 'btnToggleInsp' && typeof window !== 'undefined' && window.innerWidth <= 768) {
      if (isInspectorMobileOpen()) {
        closeInspectorDrawerUI();
      } else {
        openInspectorDrawerUI(true);
      }
      return;
    }
    const target = document.getElementById(id);
    if (target) {
      target.click();
    } else if (typeof toast === 'function') {
      toast('未找到对应功能入口');
    }
  }

  function openSheet(skipPush) {
    renderActionSheet();
    const sheet = document.getElementById('mobActionSheet');
    const backdrop = document.getElementById('mobSheetBackdrop');
    if (sheet) {
      sheet.classList.add('open');
      sheet.setAttribute('aria-hidden', 'false');
    }
    if (backdrop) backdrop.classList.add('open');
    if (!skipPush) {
      pushStackEntry(activeTab, 'sheet');
    }
    syncDrawerOpenState();
  }

  function closeSheet() {
    const sheet = document.getElementById('mobActionSheet');
    const backdrop = document.getElementById('mobSheetBackdrop');
    if (sheet) {
      sheet.classList.remove('open');
      sheet.setAttribute('aria-hidden', 'true');
    }
    if (backdrop) backdrop.classList.remove('open');
    if (!hidingOverlaysForSwitch) {
      removeStackEntry(activeTab, 'sheet');
    }
    syncDrawerOpenState();
  }

  function reselectCurrentTab() {
    const ts = tabState[activeTab];
    if (isSheetOpen()) {
      closeSheet();
      return;
    }
    if (activeTab === 'canvas' && isInspectorMobileOpen()) {
      closeInspectorDrawerUI();
      return;
    }
    if (ts && ts.stack.length > 0) {
      ts.stack.pop();
      ts.sheetOpen = ts.stack.length > 0;
    }
    const panel = getTabPanelEl(activeTab);
    if (panel) {
      panel.scrollTop = 0;
      if (ts) ts.scrollTop = 0;
    }
    syncDrawerOpenState();
  }

  function setAssetFilter(nextFilter) {
    const hit = ASSET_FILTERS.find((f) => f.id === nextFilter) || ASSET_FILTERS[0];
    activeAssetFilter = hit.id;
    tabState.assets.filter = hit.id;
    tabState.assets.scrollTop = 0;
    saveMobilePrefs();
    renderAssetsPanel(true);
    const panel = getTabPanelEl('assets');
    if (panel) panel.scrollTop = 0;
  }

  function restoreCanvasSelection(nodeId) {
    if (!nodeId || typeof state === 'undefined' || !state || !Array.isArray(state.nodes)) return;
    const exists = state.nodes.some((n) => n && n.id === nodeId);
    if (!exists) return;
    if (typeof selectedIds !== 'undefined' && selectedIds) {
      selectedIds = new Set([nodeId]);
    }
    document.querySelectorAll('.node').forEach((dom) => {
      dom.classList.toggle('selected', dom.id === `node-${nodeId}`);
    });
    if (typeof renderInspector === 'function') {
      renderInspector();
    }
  }

  function restoreTabState(tab, options) {
    const opts = options || {};
    const panel = getTabPanelEl(tab);
    if (tab === 'progress') {
      renderProgressPanel(false);
      if (panel) panel.scrollTop = tabState.progress.scrollTop || 0;
    } else if (tab === 'assets') {
      renderAssetsPanel(false);
      if (panel) panel.scrollTop = tabState.assets.scrollTop || 0;
    } else if (tab === 'profile') {
      renderProfilePanel(false);
      if (panel) panel.scrollTop = tabState.profile.scrollTop || 0;
    } else {
      updateProgressBadge(computeStats());
      if (!opts.skipViewportRestore && tabState.canvas.viewport) {
        const appState = getAppState();
        if (appState) {
          appState.viewport = Object.assign({}, tabState.canvas.viewport);
          if (typeof applyViewport === 'function') applyViewport();
        }
      }
      if (!opts.skipSelectionRestore && tabState.canvas.selectedNodeId) {
        restoreCanvasSelection(tabState.canvas.selectedNodeId);
      }
      if (!opts.skipSheetRestore && tabState.canvas.sheetOpen && tabState.canvas.stack.length > 0) {
        const top = tabState.canvas.stack[tabState.canvas.stack.length - 1];
        if (top === 'sheet') openSheet(true);
        else if (top === 'inspector') openInspectorDrawerUI(false);
      }
    }
    syncDrawerOpenState();
  }

  function switchTab(nextTab, options) {
    const opts = options || {};
    const tab = TAB_IDS.indexOf(nextTab) >= 0 ? nextTab : 'canvas';

    if (initialized && !opts.isInit && !opts.skipReselect && tab === activeTab) {
      reselectCurrentTab();
      return;
    }

    if (initialized && !opts.isInit && activeTab !== tab) {
      saveTabState(activeTab);
      hideOverlaysForTabSwitch();
    }

    activeTab = tab;

    document.querySelectorAll('#mobileBottomBar [data-mob-tab]').forEach((btn) => {
      const selected = btn.getAttribute('data-mob-tab') === tab;
      btn.setAttribute('aria-selected', selected ? 'true' : 'false');
      btn.setAttribute('tabindex', selected ? '0' : '-1');
      btn.classList.toggle('is-active', selected);
    });

    const panelMap = {
      progress: 'mobPanelProgress',
      assets: 'mobPanelAssets',
      profile: 'mobPanelProfile',
    };
    Object.keys(panelMap).forEach((k) => {
      const el = document.getElementById(panelMap[k]);
      if (el) el.hidden = (k !== tab);
    });

    const fab = document.getElementById('mobFabAdd');
    if (fab) fab.hidden = (tab !== 'canvas');

    saveMobilePrefs();
    restoreTabState(tab, opts);
  }

  function wrapInspectorDrawerHelpers() {
    if (typeof window === 'undefined') return;
    if (typeof window.openMobileInspectorDrawer === 'function' && !window.openMobileInspectorDrawer.__mobWrapped) {
      const origOpen = window.openMobileInspectorDrawer;
      const wrappedOpen = function wrappedOpenMobileInspectorDrawer() {
        const res = origOpen.apply(this, arguments);
        if (!hidingOverlaysForSwitch && typeof window.innerWidth === 'number' && window.innerWidth <= 768) {
          pushStackEntry(activeTab, 'inspector');
        }
        syncDrawerOpenState();
        return res;
      };
      wrappedOpen.__mobWrapped = true;
      window.openMobileInspectorDrawer = wrappedOpen;
      if (typeof openMobileInspectorDrawer === 'function') {
        try { openMobileInspectorDrawer = wrappedOpen; } catch (e) {}
      }
    }
    if (typeof window.closeMobileInspectorDrawer === 'function' && !window.closeMobileInspectorDrawer.__mobWrapped) {
      const origClose = window.closeMobileInspectorDrawer;
      const wrappedClose = function wrappedCloseMobileInspectorDrawer() {
        const res = origClose.apply(this, arguments);
        if (!hidingOverlaysForSwitch) {
          removeStackEntry(activeTab, 'inspector');
        }
        syncDrawerOpenState();
        return res;
      };
      wrappedClose.__mobWrapped = true;
      window.closeMobileInspectorDrawer = wrappedClose;
      if (typeof closeMobileInspectorDrawer === 'function') {
        try { closeMobileInspectorDrawer = wrappedClose; } catch (e) {}
      }
    }
  }

  function bindPanelScrollTrackers() {
    ['progress', 'assets', 'profile'].forEach((tab) => {
      const panel = getTabPanelEl(tab);
      if (!panel) return;
      panel.addEventListener('scroll', () => {
        if (activeTab === tab && !panel.hidden) {
          tabState[tab].scrollTop = Number(panel.scrollTop) || 0;
        }
      }, { passive: true });
    });
  }

  // Mobile first paint: desktop fit-all can shrink to ~13% on a phone,
  // leaving nodes unreadable. Focus one product node at a readable zoom;
  // the original 适应视图 (btnFit) still gives the fit-all overview.
  function ensureMobileReadableCanvas() {
    if (typeof window === 'undefined' || window.innerWidth > 768) return false;
    const appState = getAppState();
    if (!appState || !appState.viewport || !(appState.viewport.zoom < 0.5)) return false;
    const selectedId = (typeof selectedIds !== 'undefined' && selectedIds && selectedIds.size)
      ? Array.from(selectedIds)[0] : null;
    const node = appState.nodes.find((n) => n && n.id === selectedId)
      || appState.nodes.find((n) => n && (n.type === 'image' || n.type === 'video'))
      || appState.nodes[0];
    if (!node) return false;
    const vpEl = document.getElementById('viewport');
    const vw = vpEl && vpEl.clientWidth ? vpEl.clientWidth : window.innerWidth;
    const vh = vpEl && vpEl.clientHeight ? vpEl.clientHeight : window.innerHeight;
    const domEl = document.getElementById('node-' + node.id);
    const nw = domEl && domEl.offsetWidth ? domEl.offsetWidth : 280;
    const nh = domEl && domEl.offsetHeight ? domEl.offsetHeight : 240;
    const zoom = Math.max(0.5, Math.min(0.85, (vw - 32) / Math.max(nw, 1)));
    appState.viewport = {
      x: Math.round(vw / 2 - ((Number(node.x) || 0) + nw / 2) * zoom),
      y: Math.round(vh / 2 - ((Number(node.y) || 0) + nh / 2) * zoom),
      zoom: Number(zoom.toFixed(3)),
    };
    tabState.canvas.viewport = Object.assign({}, appState.viewport);
    tabState.canvas.selectedNodeId = node.id;
    if (typeof applyViewport === 'function') applyViewport();
    return true;
  }

  function bindMobileTabs() {
    loadMobilePrefs();
    wrapInspectorDrawerHelpers();
    bindPanelScrollTrackers();

    const inspPanel = document.getElementById('inspectorPanel');
    if (inspPanel && typeof MutationObserver === 'function' && !inspectorObserver) {
      inspectorObserver = new MutationObserver(() => {
        if (!hidingOverlaysForSwitch) {
          if (isInspectorMobileOpen()) pushStackEntry(activeTab, 'inspector');
          else removeStackEntry(activeTab, 'inspector');
        }
        syncDrawerOpenState();
      });
      inspectorObserver.observe(inspPanel, { attributes: true, attributeFilter: ['class'] });
    }

    document.querySelectorAll('#mobileBottomBar [data-mob-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        switchTab(btn.getAttribute('data-mob-tab'));
      });
    });

    const fab = document.getElementById('mobFabAdd');
    if (fab) fab.addEventListener('click', () => openSheet(false));

    const sheetClose = document.getElementById('mobSheetClose');
    if (sheetClose) sheetClose.addEventListener('click', closeSheet);

    const sheetHandle = document.getElementById('mobSheetHandle');
    if (sheetHandle) sheetHandle.addEventListener('click', closeSheet);

    const sheetBackdrop = document.getElementById('mobSheetBackdrop');
    if (sheetBackdrop) sheetBackdrop.addEventListener('click', closeSheet);

    document.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key !== 'Escape') return;
      if (isSheetOpen()) {
        closeSheet();
      } else if (isInspectorMobileOpen()) {
        closeInspectorDrawerUI();
      }
    });

    if (!refreshTimer && typeof setInterval === 'function') {
      refreshTimer = setInterval(() => {
        if (typeof window !== 'undefined' && window.innerWidth > 768) return;
        if (activeTab === 'progress') renderProgressPanel(false);
        else if (activeTab === 'profile') renderProfilePanel(false);
        else updateProgressBadge(computeStats());
      }, 2000);
    }

    renderActionSheet();
    initialized = true;
    switchTab(activeTab, { isInit: true });
    ensureMobileReadableCanvas();
  }

  if (typeof window !== 'undefined') {
    window.ReelNodeMobileTabs = {
      TAB_IDS,
      FEATURE_MAP,
      PALETTE_ITEMS,
      TOOLBAR_GROUPS,
      ASSET_FILTERS,
      PROFILE_ACTIONS,
      MOBILE_PREFS_KEY,
      switchTab,
      reselectCurrentTab,
      setAssetFilter,
      getTabState,
      getActiveTab: () => activeTab,
      openSheet,
      closeSheet,
      renderProgressPanel,
      renderAssetsPanel,
      renderProfilePanel,
      renderActionSheet,
      computeStats,
      ensureMobileReadableCanvas,
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindMobileTabs);
  } else {
    bindMobileTabs();
  }
})();
