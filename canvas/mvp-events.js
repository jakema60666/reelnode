/* ReelNode MVP - mvp-events.js */
'use strict';

// ===== P1: Debounced saveLocal (400-600ms) with page-close flush =====
const SAVE_DEBOUNCE_MS = 500;
let _rawSaveLocalFn = null;
let _saveDebounceTimer = null;
let _saveDirty = false;
let _lastSaveFlushAt = 0;
let _saveFlushBound = false;

function _setSaveIndicatorFallback(kind, detail) {
  if (typeof setSaveIndicatorState === 'function') {
    setSaveIndicatorState(kind, detail);
    return;
  }
  const ind = typeof document !== 'undefined' ? document.getElementById('saveIndicator') : null;
  if (!ind) return;
  if (ind.classList && typeof ind.classList.remove === 'function') {
    ind.classList.remove('is-saving', 'is-saved', 'is-error');
  }
  if (ind.dataset) ind.dataset.saveState = kind;
  if (kind === 'saving') {
    ind.textContent = detail || '保存中…';
    if (ind.classList && typeof ind.classList.add === 'function') ind.classList.add('is-saving');
    if (ind.style) ind.style.color = '';
  } else if (kind === 'error') {
    ind.textContent = detail || '保存失败（存储已满）';
    if (ind.classList && typeof ind.classList.add === 'function') ind.classList.add('is-error');
    if (ind.style) ind.style.color = '#f87171';
  } else {
    const now = new Date();
    ind.textContent = detail || `已保存 ${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}`;
    if (ind.classList && typeof ind.classList.add === 'function') ind.classList.add('is-saved');
    if (ind.style) ind.style.color = '';
  }
}

function flushSaveLocal(opts) {
  const force = Boolean(opts && opts.force);
  if (_saveDebounceTimer !== null) {
    clearTimeout(_saveDebounceTimer);
    _saveDebounceTimer = null;
  }
  if (!_saveDirty && !force) return false;
  _saveDirty = false;
  const writer = typeof _rawSaveLocalFn === 'function' ? _rawSaveLocalFn : null;
  if (!writer) return false;
  _lastSaveFlushAt = Date.now();
  try {
    writer();
  } catch (err) {
    _setSaveIndicatorFallback('error', '保存失败（写入异常）');
  }
  return true;
}

function getSaveDebounceState() {
  return {
    pending: _saveDebounceTimer !== null,
    dirty: _saveDirty,
    delayMs: SAVE_DEBOUNCE_MS,
    lastFlushAt: _lastSaveFlushAt,
  };
}

function installSaveLocalDebounce() {
  if (!_rawSaveLocalFn && typeof saveLocal === 'function') {
    _rawSaveLocalFn = saveLocal;
    saveLocal = function saveLocalDebounced(opts) {
      if (opts && opts.immediate === true) {
        _saveDirty = true;
        return flushSaveLocal({ force: true });
      }
      _saveDirty = true;
      _setSaveIndicatorFallback('saving', '保存中…');
      if (_saveDebounceTimer !== null) clearTimeout(_saveDebounceTimer);
      _saveDebounceTimer = setTimeout(() => {
        _saveDebounceTimer = null;
        flushSaveLocal();
      }, SAVE_DEBOUNCE_MS);
      return true;
    };
  }
  if (!_saveFlushBound) {
    _saveFlushBound = true;
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('beforeunload', () => { flushSaveLocal(); });
      window.addEventListener('pagehide', () => { flushSaveLocal(); });
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flushSaveLocal();
      });
    }
  }
}

// ===== P1: rAF frame coalescing for drag / pan / wire =====
let _dragFrameRaf = null;
const _pendingFrameFlags = {
  viewport: false,
  edges: false,
  groups: false,
  minimap: false,
};
const _pendingNodePos = new Map();

function _runCoalescedCanvasFrame() {
  _dragFrameRaf = null;
  if (_pendingNodePos.size > 0) {
    _pendingNodePos.forEach((pos, id) => {
      const dom = document.getElementById(`node-${id}`);
      if (dom) {
        dom.style.left = `${pos.x}px`;
        dom.style.top = `${pos.y}px`;
      }
    });
    _pendingNodePos.clear();
  }
  const doViewport = _pendingFrameFlags.viewport;
  const doEdges = _pendingFrameFlags.edges;
  const doGroups = _pendingFrameFlags.groups;
  const doMinimap = _pendingFrameFlags.minimap;
  _pendingFrameFlags.viewport = false;
  _pendingFrameFlags.edges = false;
  _pendingFrameFlags.groups = false;
  _pendingFrameFlags.minimap = false;

  if (doViewport && typeof applyViewport === 'function') applyViewport();
  if (doEdges && typeof renderEdges === 'function') renderEdges();
  if (doGroups && typeof renderGroups === 'function') renderGroups();
  if (doMinimap && typeof renderMinimap === 'function' && !doViewport) renderMinimap();
}

function scheduleCanvasFrame(flags) {
  if (flags) {
    if (flags.viewport) _pendingFrameFlags.viewport = true;
    if (flags.edges) _pendingFrameFlags.edges = true;
    if (flags.groups) _pendingFrameFlags.groups = true;
    if (flags.minimap) _pendingFrameFlags.minimap = true;
    if (flags.positions) {
      Object.entries(flags.positions).forEach(([id, pos]) => {
        _pendingNodePos.set(id, pos);
      });
    }
  }
  if (_dragFrameRaf !== null) return _dragFrameRaf;
  const raf = typeof requestAnimationFrame === 'function'
    ? requestAnimationFrame
    : (cb) => setTimeout(() => cb(Date.now()), 16);
  _dragFrameRaf = raf(_runCoalescedCanvasFrame);
  return _dragFrameRaf;
}

function flushCanvasFrame() {
  if (_dragFrameRaf !== null) {
    if (typeof cancelAnimationFrame === 'function') {
      try { cancelAnimationFrame(_dragFrameRaf); } catch { /* ignore */ }
    }
    _dragFrameRaf = null;
  }
  const hasPending = _pendingNodePos.size > 0
    || _pendingFrameFlags.viewport
    || _pendingFrameFlags.edges
    || _pendingFrameFlags.groups
    || _pendingFrameFlags.minimap;
  if (hasPending) _runCoalescedCanvasFrame();
}

// ===== P1: Toolbar entry for Group Rerun =====
function syncGroupRerunToolbarState() {
  const btn = typeof document !== 'undefined' ? document.getElementById('btnGroupRerun') : null;
  if (!btn) return;
  const activeGroup = typeof resolveActiveGroupForRerun === 'function' ? resolveActiveGroupForRerun() : null;
  if (!activeGroup) {
    btn.disabled = true;
    btn.title = '请先选中一个编组后再整组重跑（无编组/空组不可执行）';
    btn.style.opacity = '0.45';
    return;
  }
  const plan = typeof getCachedGroupRerunPlan === 'function'
    ? getCachedGroupRerunPlan({ group: activeGroup, nodes: state.nodes, edges: state.edges, onlyStaleOrFailed: false, skipApproved: true })
    : (typeof planGroupRerun === 'function'
      ? planGroupRerun({ group: activeGroup, nodes: state.nodes, edges: state.edges, onlyStaleOrFailed: false, skipApproved: true })
      : { ok: false, orderedNodes: [], message: '编组重跑不可用' });
  const runnable = plan.ok && plan.orderedNodes.length > 0;
  btn.disabled = !runnable;
  btn.style.opacity = runnable ? '1' : '0.45';
  btn.title = runnable
    ? `整组重跑「${plan.groupLabel}」（${plan.orderedNodes.length} 个节点，跳过已批准 ${plan.skippedApproved.length} 个）`
    : (plan.ok ? `编组「${plan.groupLabel}」无可重跑节点（跳过已批准 ${plan.skippedApproved.length} 个）` : (plan.message || '编组为空，无法重跑'));
}

function ensureGroupRerunToolbarButton() {
  if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return null;
  let btn = document.getElementById('btnGroupRerun');
  if (!btn) {
    const anchor = document.getElementById('btnGroup');
    if (!anchor || !anchor.parentNode || typeof document.createElement !== 'function') return null;
    btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'btnGroupRerun';
    btn.className = 'btn';
    btn.textContent = '重跑编组';
    btn.style.fontSize = '11px';
    btn.style.padding = '0 8px';
    btn.setAttribute('aria-label', '重跑选中编组');
    btn.addEventListener('click', () => {
      const group = typeof resolveActiveGroupForRerun === 'function' ? resolveActiveGroupForRerun() : null;
      if (!group) {
        if (typeof toast === 'function') toast('当前无选中编组，请先点击编组标签或框选编组内节点');
        return;
      }
      if (typeof confirmAndRerunGroup === 'function') {
        confirmAndRerunGroup(group.id, { onlyStaleOrFailed: false });
      }
    });
    if (anchor.nextSibling) anchor.parentNode.insertBefore(btn, anchor.nextSibling);
    else anchor.parentNode.appendChild(btn);
  }
  syncGroupRerunToolbarState();
  return btn;
}

installSaveLocalDebounce();

function bindEvents() {
  const vp = document.getElementById('viewport');

  // Pan & Drag & Wire
  vp.addEventListener('mousedown', (e) => {
    if (typeof shouldGuardCanvasDrag === 'function'
      ? shouldGuardCanvasDrag(e.target)
      : (e.target && e.target.closest && e.target.closest('.nodrag'))) {
      return;
    }
    if (e.target === vp || e.target.id === 'gridLayer' || e.target.id === 'edgesLayer') {
      selectedIds.clear();
      if (typeof selectedGroupId !== 'undefined') selectedGroupId = null;
      document.querySelectorAll('.node.selected, .node-virtual-placeholder.selected').forEach(el => el.classList.remove('selected'));
      syncGroupRerunToolbarState();
      interaction = { type: 'pan', startX: e.clientX, startY: e.clientY, vx: state.viewport.x, vy: state.viewport.y };
      vp.classList.add('panning');
    }
  });

  window.addEventListener('mousemove', (e) => {
    if (!interaction) return;
    if (interaction.type === 'pan') {
      state.viewport.x = interaction.vx + (e.clientX - interaction.startX);
      state.viewport.y = interaction.vy + (e.clientY - interaction.startY);
      scheduleCanvasFrame({ viewport: true });
    } else if (interaction.type === 'drag') {
      const dx = (e.clientX - interaction.startX) / state.viewport.zoom;
      const dy = (e.clientY - interaction.startY) / state.viewport.zoom;
      if (!interaction.moved && (Math.abs(dx) > 3 || Math.abs(dy) > 3)) {
        pushHistory(); interaction.moved = true;
      }
      const nextPositions = {};
      Object.entries(interaction.startPositions).forEach(([id, pos]) => {
        const n = state.nodes.find(x => x.id === id);
        if (!n) return;
        n.x = snapVal(pos.x + dx);
        n.y = snapVal(pos.y + dy);
        nextPositions[id] = { x: n.x, y: n.y };
      });
      // P1-11: Alignment & equal-spacing snap guides during drag
      const movedIds = Object.keys(interaction.startPositions);
      if (movedIds.length > 0 && typeof window.computeAndRenderAlignGuides === 'function') {
        const snapDelta = window.computeAndRenderAlignGuides(movedIds);
        if (snapDelta && (snapDelta.dx || snapDelta.dy)) {
          movedIds.forEach((id) => {
            const n = state.nodes.find((x) => x.id === id);
            if (!n) return;
            n.x += snapDelta.dx;
            n.y += snapDelta.dy;
            nextPositions[id] = { x: n.x, y: n.y };
          });
        }
      }
      scheduleCanvasFrame({ positions: nextPositions, edges: true, groups: true, minimap: true });
    } else if (interaction.type === 'wire') {
      const pt = screenToWorld(e.clientX, e.clientY);
      tempWire.x2 = pt.x; tempWire.y2 = pt.y;
      scheduleCanvasFrame({ edges: true });
    }
  });

  window.addEventListener('mouseup', (e) => {
    if (interaction) {
      flushCanvasFrame();
      if (interaction.type === 'drag' && interaction.moved) saveLocal();
      if (interaction.type === 'drag' && typeof window.clearAlignGuides === 'function') {
        window.clearAlignGuides();
      }
      if (interaction.type === 'wire') {
        const wireFromId = interaction.fromId;
        const wireFromType = interaction.fromType;
        if (typeof window.clearPortCompatibilityHighlights === 'function') {
          window.clearPortCompatibilityHighlights();
        }
        const target = e && e.target;
        const isEmptyDrop = target && (
          target === vp
          || target.id === 'gridLayer'
          || target.id === 'edgesLayer'
          || target.id === 'swimlanesLayer'
          || (target.classList && target.classList.contains('swimlane-band'))
        );
        if (isEmptyDrop && wireFromId && typeof window.openWireCreateNodeMenu === 'function') {
          window.openWireCreateNodeMenu(wireFromId, wireFromType, e.clientX, e.clientY);
        }
        tempWire = null;
        renderEdges();
      }
      interaction = null;
      vp.classList.remove('panning');
    }
    syncGroupRerunToolbarState();
    if (typeof window.syncFloatingSelectionToolbar === 'function') {
      window.syncFloatingSelectionToolbar();
    }
  });

  // Mobile Touch Gestures: single-finger pan/drag, tap -> bottom drawer, two-finger pinch-to-zoom
  let touchPinch = null;
  vp.addEventListener('touchstart', (e) => {
    if (e.touches.length === 1 && (typeof shouldGuardCanvasDrag === 'function'
      ? shouldGuardCanvasDrag(e.target)
      : (e.target && e.target.closest && e.target.closest('.nodrag')))) {
      return;
    }
    if (e.touches.length === 2) {
      e.preventDefault();
      interaction = null;
      const t1 = e.touches[0], t2 = e.touches[1];
      touchPinch = {
        startDist: typeof getTouchDistance === 'function' ? getTouchDistance(t1, t2) : 1,
        startMid: typeof getTouchMidpoint === 'function' ? getTouchMidpoint(t1, t2) : { x: 0, y: 0 },
        startZoom: state.viewport.zoom,
        startViewport: { x: state.viewport.x, y: state.viewport.y },
      };
      return;
    }
    if (e.touches.length === 1 && (e.target === vp || e.target.id === 'gridLayer' || e.target.id === 'edgesLayer')) {
      const t = e.touches[0];
      selectedIds.clear();
      document.querySelectorAll('.node.selected, .node-virtual-placeholder.selected').forEach(el => el.classList.remove('selected'));
      interaction = { type: 'pan', startX: t.clientX, startY: t.clientY, vx: state.viewport.x, vy: state.viewport.y, isTouch: true };
      vp.classList.add('panning');
    }
  }, { passive: false });

  window.addEventListener('touchmove', (e) => {
    if (touchPinch && e.touches.length === 2) {
      e.preventDefault();
      const t1 = e.touches[0], t2 = e.touches[1];
      const curDist = typeof getTouchDistance === 'function' ? getTouchDistance(t1, t2) : touchPinch.startDist;
      const curMid = typeof getTouchMidpoint === 'function' ? getTouchMidpoint(t1, t2) : touchPinch.startMid;
      const nextZoom = typeof computePinchZoom === 'function'
        ? computePinchZoom(touchPinch.startDist, curDist, touchPinch.startZoom, 0.35, 2)
        : state.viewport.zoom;
      const rect = vp.getBoundingClientRect();
      const nextVp = typeof computePinchPan === 'function'
        ? computePinchPan(
            { x: touchPinch.startMid.x - rect.left, y: touchPinch.startMid.y - rect.top },
            { x: curMid.x - rect.left, y: curMid.y - rect.top },
            touchPinch.startViewport,
            touchPinch.startZoom,
            nextZoom
          )
        : { x: state.viewport.x, y: state.viewport.y, zoom: nextZoom };
      state.viewport.x = nextVp.x;
      state.viewport.y = nextVp.y;
      state.viewport.zoom = nextVp.zoom;
      scheduleCanvasFrame({ viewport: true });
      return;
    }
    if (!interaction || !interaction.isTouch || e.touches.length !== 1) return;
    const t = e.touches[0];
    if (interaction.type === 'pan') {
      e.preventDefault();
      state.viewport.x = interaction.vx + (t.clientX - interaction.startX);
      state.viewport.y = interaction.vy + (t.clientY - interaction.startY);
      scheduleCanvasFrame({ viewport: true });
    } else if (interaction.type === 'drag') {
      e.preventDefault();
      const dx = (t.clientX - interaction.startX) / state.viewport.zoom;
      const dy = (t.clientY - interaction.startY) / state.viewport.zoom;
      if (!interaction.moved && (Math.abs(dx) > 6 || Math.abs(dy) > 6)) {
        pushHistory(); interaction.moved = true;
      }
      if (interaction.moved) {
        const nextPositions = {};
        Object.entries(interaction.startPositions).forEach(([id, pos]) => {
          const n = state.nodes.find(x => x.id === id);
          if (!n) return;
          n.x = snapVal(pos.x + dx);
          n.y = snapVal(pos.y + dy);
          nextPositions[id] = { x: n.x, y: n.y };
        });
        scheduleCanvasFrame({ positions: nextPositions, edges: true, groups: true, minimap: true });
      }
    }
  }, { passive: false });

  const endTouch = () => {
    flushCanvasFrame();
    if (touchPinch) { touchPinch = null; saveLocal(); }
    if (interaction && interaction.isTouch) {
      if (interaction.type === 'drag' && interaction.moved) {
        saveLocal();
      } else if (interaction.type === 'drag' && !interaction.moved && interaction.tappedNodeId) {
        renderInspector();
        if (typeof isMobileViewport === 'function' && isMobileViewport() && typeof openMobileInspectorDrawer === 'function') {
          openMobileInspectorDrawer();
        }
      }
      interaction = null;
      vp.classList.remove('panning');
    }
  };
  window.addEventListener('touchend', endTouch);
  window.addEventListener('touchcancel', endTouch);

  // Mobile bottom toolbar & inspector drawer backdrop
  const inspBackdrop = document.getElementById('inspBackdrop');
  if (inspBackdrop) inspBackdrop.addEventListener('click', () => {
    if (typeof closeMobileInspectorDrawer === 'function') closeMobileInspectorDrawer();
  });
  const inspHandle = document.getElementById('inspDrawerHandle');
  if (inspHandle) inspHandle.addEventListener('click', () => {
    if (typeof closeMobileInspectorDrawer === 'function') closeMobileInspectorDrawer();
  });
  document.querySelectorAll('[data-mob-add]').forEach((btn) => {
    btn.addEventListener('click', () => {
      addNode(btn.dataset.mobAdd);
      if (typeof isMobileViewport === 'function' && isMobileViewport() && typeof openMobileInspectorDrawer === 'function') {
        openMobileInspectorDrawer();
      }
    });
  });
  const btnMobInsp = document.getElementById('btnMobInspector');
  if (btnMobInsp) btnMobInsp.addEventListener('click', () => {
    const panel = document.getElementById('inspectorPanel');
    if (panel && panel.classList.contains('mobile-open')) {
      if (typeof closeMobileInspectorDrawer === 'function') closeMobileInspectorDrawer();
    } else if (typeof openMobileInspectorDrawer === 'function') {
      openMobileInspectorDrawer();
    }
  });

  // Wheel Zoom
  vp.addEventListener('wheel', (e) => {
    if (typeof shouldGuardCanvasWheel === 'function'
      ? shouldGuardCanvasWheel(e.target)
      : (e.target && e.target.closest && e.target.closest('.nowheel, textarea, input, select, .shot-table-wrap'))) {
      return;
    }
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.09 : 0.92;
    const newZoom = Math.min(2, Math.max(0.12, state.viewport.zoom * factor));
    const rect = vp.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    state.viewport.x = mx - (mx - state.viewport.x) * (newZoom / state.viewport.zoom);
    state.viewport.y = my - (my - state.viewport.y) * (newZoom / state.viewport.zoom);
    state.viewport.zoom = newZoom;
    scheduleCanvasFrame({ viewport: true }); saveLocal();
  }, { passive: false });

  // Toolbar buttons
  document.getElementById('btnUndo').addEventListener('click', undo);
  document.getElementById('btnRedo').addEventListener('click', redo);
  document.getElementById('btnGroup').addEventListener('click', groupSelected);
  ensureGroupRerunToolbarButton();
  document.getElementById('btnSnap').addEventListener('click', (e) => {
    state.snapToGrid = !state.snapToGrid;
    e.currentTarget.classList.toggle('active', state.snapToGrid);
    toast(state.snapToGrid ? '已开启网格吸附' : '已关闭网格吸附');
  });
  document.getElementById('btnFit').addEventListener('click', () => {
    if (typeof fitCanvasView === 'function') {
      fitCanvasView();
    } else {
      state.viewport = { x: 18, y: 14, zoom: 0.50 };
      applyViewport(); saveLocal();
    }
  });
  window.flyToNode = function flyToNode(idOrType) {
    const node = state.nodes.find(n => n.id === idOrType) || state.nodes.find(n => n.type === idOrType);
    if (!node) { toast('画布上暂未找到对应参考节点'); return null; }
    const vpEl = document.getElementById('viewport');
    const vw = vpEl ? vpEl.clientWidth : 1200;
    const vh = vpEl ? vpEl.clientHeight : 700;
    const domEl = document.getElementById('node-' + node.id);
    const nw = domEl ? domEl.offsetWidth : ((NODE_META[node.type] && NODE_META[node.type].width) || 280);
    const nh = domEl ? domEl.offsetHeight : 240;
    const zoom = 1.0;
    state.viewport = {
      x: Math.round(vw / 2 - (node.x + nw / 2) * zoom),
      y: Math.round(vh / 2 - (node.y + nh / 2) * zoom),
      zoom,
    };
    selectedIds = new Set([node.id]);
    applyViewport();
    if (document.querySelectorAll('.node').length === state.nodes.length) {
      document.querySelectorAll('.node').forEach(dom => {
        dom.classList.toggle('selected', selectedIds.has(dom.id.replace('node-', '')));
      });
    } else if (typeof applyIncrementalVirtualization === 'function' && applyIncrementalVirtualization()) {
      document.querySelectorAll('.node, .node-virtual-placeholder').forEach(dom => {
        dom.classList.toggle('selected', selectedIds.has(dom.id.replace('node-', '')));
      });
    } else {
      renderNodes({ external: true, reason: 'virtualize' });
    }
    renderInspector();
    saveLocal();
    toast('已定位至「' + node.title + '」');
    return node;
  };
  const btnLocChar = document.getElementById('btnLocateChar');
  if (btnLocChar) btnLocChar.addEventListener('click', () => window.flyToNode('character_card'));
  const btnLocScene = document.getElementById('btnLocateScene');
  if (btnLocScene) btnLocScene.addEventListener('click', () => window.flyToNode('scene_card'));
  document.getElementById('btnZoomIn').addEventListener('click', () => {
    state.viewport.zoom = Math.min(2, state.viewport.zoom * 1.15); scheduleCanvasFrame({ viewport: true });
  });
  document.getElementById('btnZoomOut').addEventListener('click', () => {
    state.viewport.zoom = Math.max(0.12, state.viewport.zoom * 0.85); scheduleCanvasFrame({ viewport: true });
  });
function _confirmReplaceCanvasState(actionLabel) {
  const nodes = Array.isArray(state.nodes) ? state.nodes : [];
  const protectedNodes = nodes.filter((n) => {
    if (typeof getNodeDeleteProtection === 'function') return getNodeDeleteProtection(n).protected;
    const st = String((n && n.data && n.data.agentStatus) || '').trim().toLowerCase();
    return st === 'claimed' || st === 'in_progress' || st === 'awaiting_review'
      || Boolean(typeof activePolls === 'object' && activePolls && n && n.id && activePolls[n.id]);
  });
  const confirmFn = (typeof window !== 'undefined' && typeof window.confirm === 'function')
    ? window.confirm.bind(window)
    : null;
  if (protectedNodes.length > 0) {
    const names = protectedNodes.slice(0, 5).map((n) => n.title || n.id).join('、');
    const msg = `当前画布存在 ${protectedNodes.length} 个受保护/运行中节点（${names}${protectedNodes.length > 5 ? ' 等' : ''}）。\n执行「${actionLabel}」将覆盖当前画布并清理全部在途轮询定时器，是否继续？`;
    if (confirmFn && !confirmFn(msg)) return false;
  } else if (typeof activePolls === 'object' && activePolls && Object.keys(activePolls).length > 0) {
    const msg = `当前有 ${Object.keys(activePolls).length} 个轮询任务正在运行。\n执行「${actionLabel}」将清理全部轮询定时器，是否继续？`;
    if (confirmFn && !confirmFn(msg)) return false;
  }
  if (typeof clearAllActivePolls === 'function') {
    clearAllActivePolls();
  } else if (typeof activePolls === 'object' && activePolls) {
    Object.keys(activePolls).forEach((k) => {
      if (activePolls[k] && activePolls[k].timer) {
        try { clearInterval(activePolls[k].timer); } catch { /* ignore */ }
      }
      delete activePolls[k];
    });
  }
  return true;
}
if (typeof window !== 'undefined') window.confirmReplaceCanvasState = _confirmReplaceCanvasState;

function _getArchiveBackendBase(opts = {}) {
  const fn = (typeof window !== 'undefined' && typeof window.getSafeLocalBackendBase === 'function')
    ? window.getSafeLocalBackendBase
    : (typeof getSafeLocalBackendBase === 'function' ? getSafeLocalBackendBase : null);
  if (fn) return fn(opts);
  const loopbackIpv4 = ['127', '0', '0', '1'].join('.');
  const isLoop = (raw) => {
    try {
      const u = new URL(String(raw || '').trim());
      return (u.protocol === 'http:' || u.protocol === 'https:')
        && [loopbackIpv4, 'localhost', '::1', '[::1]'].includes(u.hostname.toLowerCase());
    } catch { return false; }
  };
  const sseInput = typeof document !== 'undefined' ? document.getElementById('sseBackendUrl') : null;
  const raw = (sseInput && sseInput.value && sseInput.value.trim()) || '';
  if (raw) {
    if (!isLoop(raw)) {
      if (!opts.silent && typeof toast === 'function') toast(`⚠ 已拒绝非本机 loopback 后端地址（仅允许 localhost / ${loopbackIpv4} / ::1）`);
      return '';
    }
    return raw.replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined' && window.location && /^https?:/.test(window.location.protocol)) {
    const origin = String(window.location.origin || '').replace(/\/+$/, '');
    if (origin && isLoop(origin)) return origin;
    if (origin) {
      if (!opts.silent && typeof toast === 'function') toast(`⚠ 已拒绝非本机 loopback 后端地址（仅允许 localhost / ${loopbackIpv4} / ::1）`);
      return '';
    }
  }
  return `http://${loopbackIpv4}:8787`;
}

function _getArchiveProjectId() {
  if (typeof window !== 'undefined' && typeof window.getCurrentProjectId === 'function') {
    return window.getCurrentProjectId();
  }
  return (typeof state === 'object' && state && state.projectId) ? String(state.projectId).trim() || 'default' : 'default';
}

function ensureArchiveButtons() {
  if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
  const anchor = document.getElementById('btnImportJson');
  if (!anchor || !anchor.parentNode || typeof document.createElement !== 'function') return;
  if (!document.getElementById('btnExportArchive')) {
    const expBtn = document.createElement('button');
    expBtn.type = 'button';
    expBtn.id = 'btnExportArchive';
    expBtn.className = 'btn';
    expBtn.textContent = '归档导出';
    expBtn.title = '导出完整项目归档包 (.reelnode.zip)';
    expBtn.style.fontSize = '10.5px';
    expBtn.style.padding = '0 7px';
    expBtn.addEventListener('click', async () => {
      const base = _getArchiveBackendBase();
      if (!base) return;
      const pid = encodeURIComponent(_getArchiveProjectId());
      try {
        const res = await fetch(`${base}/api/projects/${pid}/archive/export`, { method: 'GET' });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.message || errData.error || `HTTP ${res.status}`);
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${decodeURIComponent(pid)}.reelnode.zip`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast(`已导出项目归档包：${a.download}`);
      } catch (err) {
        toast(`⚠ 归档导出失败：${err && err.message ? err.message : '后端不可达'}`);
      }
    });
    if (anchor.nextSibling) anchor.parentNode.insertBefore(expBtn, anchor.nextSibling);
    else anchor.parentNode.appendChild(expBtn);
  }

  if (!document.getElementById('btnImportArchive')) {
    const expBtn = document.getElementById('btnExportArchive');
    const impInput = document.createElement('input');
    impInput.type = 'file';
    impInput.id = 'archiveFileInput';
    impInput.accept = '.zip';
    impInput.style.display = 'none';
    const impBtn = document.createElement('button');
    impBtn.type = 'button';
    impBtn.id = 'btnImportArchive';
    impBtn.className = 'btn';
    impBtn.textContent = '归档导入';
    impBtn.title = '导入项目归档包 (.reelnode.zip)';
    impBtn.style.fontSize = '10.5px';
    impBtn.style.padding = '0 7px';
    impBtn.addEventListener('click', () => impInput.click());
    impInput.addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      const base = _getArchiveBackendBase();
      if (!base) { e.target.value = ''; return; }
      try {
        const res = await fetch(`${base}/api/projects/archive/import?conflictPolicy=remap`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/zip' },
          body: f,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.ok === false) {
          throw new Error(data.message || data.error || `HTTP ${res.status}`);
        }
        const importedProjectId = String(data.projectId || '').trim();
        let loadedProj = Array.isArray(data.nodes) ? data : null;
        if (!loadedProj && importedProjectId) {
          try {
            const pRes = await fetch(`${base}/api/projects/${encodeURIComponent(importedProjectId)}`, { method: 'GET' });
            const pData = await pRes.json().catch(() => ({}));
            if (pRes.ok && pData && Array.isArray(pData.nodes)) {
              loadedProj = pData;
            }
          } catch { /* fall through to toast */ }
        }
        if (!loadedProj || !Array.isArray(loadedProj.nodes)) {
          const warnMsg = `归档已上传至后端项目 ${importedProjectId || '新项目'}，但读取项目内容失败；已保留当前画布与 projectId，请刷新或重试`;
          toast(`⚠ ${warnMsg}`);
          if (typeof logActivity === 'function') logActivity(warnMsg, 'warn');
          e.target.value = '';
          return;
        }
        if (!_confirmReplaceCanvasState('导入归档包')) {
          toast(`归档已上传至后端项目 ${importedProjectId || '新项目'}，已取消切换当前画布`);
          e.target.value = '';
          return;
        }
        if (typeof pushHistory === 'function') pushHistory();
        if (importedProjectId) state.projectId = importedProjectId;
        state.nodes = loadedProj.nodes;
        state.edges = Array.isArray(loadedProj.edges) ? loadedProj.edges : [];
        state.groups = Array.isArray(loadedProj.groups) ? loadedProj.groups : [];
        if (Array.isArray(loadedProj.timelineOrder)) state.timelineOrder = loadedProj.timelineOrder;
        if (loadedProj.viewport && typeof loadedProj.viewport === 'object') state.viewport = loadedProj.viewport;
        if (typeof saveLocal === 'function') saveLocal({ immediate: true });
        if (typeof applyViewport === 'function') applyViewport();
        if (typeof renderAll === 'function') renderAll();
        toast(`归档导入成功：${importedProjectId || '已导入'}${data.remapped ? '（已自动重映射 ID）' : ''}`);
        if (typeof logActivity === 'function') logActivity(`归档导入成功：${importedProjectId || ''}`);
      } catch (err) {
        toast(`⚠ 归档导入失败：${err && err.message ? err.message : '后端不可达'}`);
      }
      e.target.value = '';
    });
    const refAfter = expBtn || anchor;
    if (refAfter.nextSibling) {
      refAfter.parentNode.insertBefore(impBtn, refAfter.nextSibling);
      impBtn.parentNode.insertBefore(impInput, impBtn.nextSibling);
    } else {
      refAfter.parentNode.appendChild(impBtn);
      refAfter.parentNode.appendChild(impInput);
    }
  }
}

  document.getElementById('btnExportCsv').addEventListener('click', exportCsv);
  document.getElementById('btnExportJson').addEventListener('click', exportJson);
  document.getElementById('btnImportJson').addEventListener('click', () => document.getElementById('jsonFileInput').click());
  ensureArchiveButtons();
  document.getElementById('jsonFileInput').addEventListener('change', (e) => {
    const f = e.target.files[0]; if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        if (Array.isArray(parsed.nodes)) {
          if (!_confirmReplaceCanvasState('导入 JSON')) return;
          pushHistory();
          state.nodes = parsed.nodes;
          state.edges = parsed.edges || [];
          state.groups = parsed.groups || [];
          state.timelineOrder = parsed.timelineOrder || [];
          renderAll(); saveLocal(); toast('项目导入成功');
        } else toast('JSON 格式无效');
      } catch (err) { toast('解析 JSON 失败'); }
    };
    reader.readAsText(f);
    e.target.value = '';
  });
  document.getElementById('btnResetDemo').addEventListener('click', () => {
    if (!_confirmReplaceCanvasState('重置示例工程')) return;
    pushHistory(); buildDemoProject(); applyViewport(); renderAll(); toast('已重置为示例工程');
  });


  // v2.0 Controls
  document.getElementById('btnAutoLayout').addEventListener('click', autoLayoutLR);
  document.getElementById('btnBatchRun').addEventListener('click', runBatchTopo);
  document.getElementById('btnContactSheet').addEventListener('click', exportContactSheetPng);
  document.getElementById('btnExportSrt').addEventListener('click', exportTimelineSrt);
  document.getElementById('costPill').addEventListener('click', () => {
    const c = computeProjectCost();
    logActivity(`预估批量总成本 $${c.toFixed(2)} / 预算上限 $${budgetCapUsd.toFixed(2)}`, c > budgetCapUsd ? 'warn' : 'info');
    document.getElementById('activityDrawer').classList.add('open');
  });
  document.getElementById('btnLogs').addEventListener('click', () => {
    document.getElementById('activityDrawer').classList.toggle('open');
    renderActivityLogs();
  });
  document.getElementById('btnCloseLogs').addEventListener('click', () => document.getElementById('activityDrawer').classList.remove('open'));
  document.getElementById('btnClearLogs').addEventListener('click', () => { activityLogs = []; renderActivityLogs(); });
  document.getElementById('btnToggleInsp').addEventListener('click', () => {
    document.getElementById('inspectorPanel').classList.toggle('collapsed');
  });
  document.querySelectorAll('.insp-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      activeInspTab = tab.dataset.tab;
      document.querySelectorAll('.insp-tab').forEach(t => t.classList.toggle('active', t === tab));
      renderInspector();
    });
  });


  document.getElementById('btnCloseR3').addEventListener('click', () => document.getElementById('r3Modal').classList.remove('open'));
  document.getElementById('btnCancelR3').addEventListener('click', () => document.getElementById('r3Modal').classList.remove('open'));
  document.getElementById('btnApplyR3').addEventListener('click', () => {
    if (!r3Mode) return;
    const { mode, imgNode } = r3Mode;
    if (mode === 'storyimport') {
      const box = document.getElementById('storyImportInput');
      const lines = String(box ? box.value : '').split(/\n+/).map(s => s.trim()).filter(Boolean);
      if (lines.length) {
        if (!_confirmReplaceCanvasState('导入剧本分镜')) return;
        pushHistory();
        state.nodes = [{ id: 'n_story_scr', type: 'script', x: 60, y: 120, title: '3:4 竖屏漫剧分镜表', data: { shots: [] } }];
        state.edges = [];
        const shots = [];
        lines.forEach((line, idx) => {
          const clean = line.replace(/^(?:镜头\s*\d+|shot\s*\d+|\d+[.)、:：])\s*[:：]?\s*/i, '');
          const parts = clean.split(/[｜|]/).map(s => s.trim()).filter(Boolean);
          const visual = parts[0] || clean;
          const dm = /(?:台词|对白|旁白|dialogue)\s*[:：]\s*["“”]?([^"“”\n]+)["“”]?/i.exec(clean);
          const dialogue = dm ? dm[1].trim() : '';
          const shotNum = String(idx + 1).padStart(2, '0');
          const shotMove = idx % 2 === 0 ? 'push' : 'tracking';
          shots.push({ num: shotNum, size: idx===0?'LS':'MCU', move: shotMove, duration: 4, imgPrompt: visual, vidPrompt: visual, sfx: dialogue });
          const iid = `n_st_img_${idx+1}`, vid = `n_st_vid_${idx+1}`, y = 60 + idx * 260;
          state.nodes.push({ id: iid, type: 'image', x: 420, y, title: `镜${shotNum} 主图 (3:4)`, data: { ratio: '3:4', lens: '50mm', prompt: visual, webProvider: 'nano-banana-3-web', generated: false } });
          state.nodes.push({ id: vid, type: 'video', x: 740, y, title: `镜${shotNum} 动态`, data: { move: shotMove, duration: 8, prompt: visual, webProvider: 'omni-flow-web' } });
          state.edges.push({ id: uid('e'), from: 'n_story_scr', to: iid });
          state.edges.push({ id: uid('e'), from: iid, to: vid });
        });
        state.nodes[0].data.shots = shots;
        logActivity(`已从剧本导入 ${shots.length} 个 3:4 竖屏分镜节点（网页订阅模式）`);
        applyViewport();
        renderAll();
      }
    } else       if (mode === 'webbridge' && wbDraft) {
      const demoMsg = `[仅测试·模拟] 未执行真实收片，节点数据未变更：${wbDraft.expectedFile}（请将真实成片放入 Watch Folder 或通过后端桥接回传）`;
      logActivity(demoMsg, 'info');
      toast(demoMsg);
      document.getElementById('r3Modal').classList.remove('open');
      return;
    } else if (mode === 'director3d') {
      const mm = Math.round(18 / Math.tan(d3State.fovDeg * Math.PI / 360));
      imgNode.data.directorFrame = d3LastDataUrl;
      imgNode.data.prompt = `${imgNode.data.prompt || ''} [3D机位: az ${d3State.azimuth}°, pitch ${d3State.pitch}°, ${mm}mm]`.trim();
      imgNode.data.generated = true;
      logActivity(`已导出 3D 机位参考帧 PNG (${mm}mm) 至「${imgNode.title}」`);
    } else if (mode === 'focusedit') {
      const curRefs = Array.isArray(imgNode.data.elRefs) ? imgNode.data.elRefs : [];
      if (curRefs.length >= 5) {
        logActivity('已拦截：Omni 参考图槽位上限为 5 个，请先移除旧引用');
      } else {
        curRefs.push({ tag: feDraft.tag, srcNodeId: feDraft.srcNodeId, roi: feDraft.roi });
        imgNode.data.elRefs = curRefs;
        imgNode.data.prompt = `${imgNode.data.prompt || ''} ${feDraft.tag}(${feDraft.roi})`.trim();
        logActivity(`已附加焦点引用 ${feDraft.tag} (${curRefs.length}/5)`);
      }
    } else if (mode === 'outpaint') {
      const cid = uid('n_img');
      state.nodes.push({ id: cid, type: 'image', x: imgNode.x + 310, y: imgNode.y, title: `${imgNode.title} · 扩图 ${r3TargetRatio}`, data: { ratio: r3TargetRatio === '9:16' ? '9:16' : (r3TargetRatio === '3:4' ? '3:4' : '16:9'), lens: imgNode.data.lens, prompt: imgNode.data.prompt, generated: true, seed: cid } });
      state.edges.push({ id: uid('e'), from: imgNode.id, to: cid });
      logActivity(`已执行扩图至 ${r3TargetRatio}`);
    } else if (mode === 'mask') {
      const cid = uid('n_img');
      state.nodes.push({ id: cid, type: 'image', x: imgNode.x + 310, y: imgNode.y + 40, title: `${imgNode.title} · 蒙版重绘`, data: { ratio: imgNode.data.ratio || '16:9', lens: imgNode.data.lens, prompt: '蒙版擦除重绘', generated: true, seed: cid } });
      state.edges.push({ id: uid('e'), from: imgNode.id, to: cid });
      logActivity('已应用蒙版重绘并派生子节点');
    } else if (mode === 'orbit') {
      const cnt = r3OrbitPreset === 'cinematic12' ? 3 : 2;
      for (let i = 0; i < cnt; i++) {
        const cid = uid('n_img');
        state.nodes.push({ id: cid, type: 'image', x: imgNode.x + 320 + i * 290, y: imgNode.y + 60, title: `${imgNode.title} · 视角${i+1}`, data: { ratio: imgNode.data.ratio || '16:9', lens: '50mm', prompt: imgNode.data.prompt, generated: true, seed: `${cid}_orb` } });
        state.edges.push({ id: uid('e'), from: imgNode.id, to: cid });
      }
      logActivity(`已生成多角度环绕矩阵子节点 (${r3OrbitPreset})`);
    }
    document.getElementById('r3Modal').classList.remove('open');
    renderAll(); toast('已生成进阶编辑子节点');
  });

  // Left palette add nodes
  document.querySelectorAll('.palette-btn').forEach(btn => {
    btn.addEventListener('click', () => addNode(btn.dataset.add));
  });

  // Timeline buttons
  document.getElementById('btnTlPlay').addEventListener('click', startTimelinePlayback);
  document.getElementById('btnTlStop').addEventListener('click', stopTimelinePlayback);
  document.getElementById('btnTlSync').addEventListener('click', () => syncTimelineFromGraph(false));
  document.getElementById('btnTlToggle').addEventListener('click', (e) => {
    const d = document.getElementById('timelineDrawer');
    d.classList.toggle('collapsed');
    e.currentTarget.textContent = d.classList.contains('collapsed') ? '展开' : '收起';
  });

  // Empty state & Mute buttons
  document.getElementById('btnEmptyRestore').addEventListener('click', () => {
    if (!_confirmReplaceCanvasState('恢复示例工程')) return;
    pushHistory(); buildDemoProject(); applyViewport(); renderAll(); toast('已恢复示例工程');
  });
  document.getElementById('btnEmptyAddScript').addEventListener('click', () => addNode('script'));
  document.getElementById('btnTlMute').addEventListener('click', (e) => {
    tlMuted = !tlMuted;
    e.currentTarget.textContent = tlMuted ? '🔇 已静音' : '🔊 音频';
    if (tlMuted && activeAudioEl) { activeAudioEl.pause(); }
  });
  document.getElementById('tlRuler').addEventListener('click', (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const videos = state.timelineOrder.filter(x => x.kind === 'video');
    const totalDur = Math.max(videos.reduce((sum, c) => sum + c.duration, 0), 1);
    const clickX = e.clientX - rect.left + document.getElementById('tlTracksWrap').scrollLeft;
    tlElapsed = Math.max(0, Math.min(totalDur, clickX / 42));
    document.getElementById('tlTimecode').textContent = `${fmtTime(tlElapsed)} / ${fmtTime(totalDur)}`;
    drawPreviewFrame(tlElapsed);
  });

  // Settings Modal (Gemini First-Class + Flow Omni + OpenAI Fallback)
  const modal = document.getElementById('settingsModal');
  const openSettings = () => {
    document.getElementById('cfgGeminiKey').value = settings.geminiKey || '';
    document.getElementById('cfgGeminiUrl').value = settings.geminiUrl || 'https://generativelanguage.googleapis.com/v1beta';
    document.getElementById('cfgGeminiLlmModel').value = settings.geminiLlmModel || 'gemini-2.5-flash';
    document.getElementById('cfgGeminiImgModel').value = settings.geminiImgModel || 'gemini-2.5-flash-image';
    document.getElementById('cfgGeminiVidModel').value = settings.geminiVidModel || 'veo-3.1-generate-preview';
    document.getElementById('cfgGeminiTtsModel').value = settings.geminiTtsModel || 'gemini-2.5-flash-preview-tts';
    document.getElementById('cfgOmniUrl').value = settings.omniUrl || '';
    document.getElementById('cfgBgmUrl').value = settings.bgmUrl || '';
    document.getElementById('cfgLlmUrl').value = settings.llmUrl || '';
    document.getElementById('cfgLlmKey').value = settings.llmKey || '';
    modal.classList.add('open');
  };
  const closeSettings = () => modal.classList.remove('open');
  document.getElementById('btnSettings').addEventListener('click', openSettings);
  document.getElementById('btnCloseSettings').addEventListener('click', closeSettings);
  document.getElementById('btnCancelSettings').addEventListener('click', closeSettings);
  document.getElementById('btnSaveSettings').addEventListener('click', () => {
    const gUrl = document.getElementById('cfgGeminiUrl').value.trim();
    const oUrl = document.getElementById('cfgOmniUrl').value.trim();
    const bUrl = document.getElementById('cfgBgmUrl').value.trim();
    const lUrl = document.getElementById('cfgLlmUrl').value.trim();
    if (!validateHttpUrl(gUrl) || !validateHttpUrl(oUrl) || !validateHttpUrl(bUrl) || !validateHttpUrl(lUrl)) {
      toast('⚠ Base URL 格式无效，仅支持 http:// 或 https://');
      return;
    }
    settings = {
      geminiKey: document.getElementById('cfgGeminiKey').value.trim(),
      geminiUrl: gUrl || 'https://generativelanguage.googleapis.com/v1beta',
      geminiLlmModel: document.getElementById('cfgGeminiLlmModel').value.trim() || 'gemini-2.5-flash',
      geminiImgModel: document.getElementById('cfgGeminiImgModel').value,
      geminiVidModel: document.getElementById('cfgGeminiVidModel').value,
      geminiTtsModel: document.getElementById('cfgGeminiTtsModel').value.trim() || 'gemini-2.5-flash-preview-tts',
      omniUrl: oUrl, bgmUrl: bUrl,
      llmUrl: lUrl, llmKey: document.getElementById('cfgLlmKey').value.trim(),
    };
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) {}
    updateModeBadge();
    updateAccountPill();
    closeSettings();
    renderNodes({ preserveFocus: true });
    toast(isApiConfigured() ? '已保存 BYOK Gemini / API 配置（仅存本地）' : '已保存，当前继续使用本地演示模式');
  });

  // P0-1: Bind #modeBadge and #accountPill in bindEvents() init (never inside btnSaveSettings), guarded against duplicate binds
  updateAccountPill();
  const modeBadgeInitEl = document.getElementById('modeBadge');
  if (modeBadgeInitEl && modeBadgeInitEl.dataset.boundClick !== '1') {
    modeBadgeInitEl.dataset.boundClick = '1';
    modeBadgeInitEl.addEventListener('click', () => {
      webBridgeMode = !webBridgeMode;
      updateModeBadge();
      logActivity(webBridgeMode ? '已切回默认：网页订阅模式（Nano Banana 3 / Veo / Omni / Flow，零 API 费用）' : '已切换为备选：API / BYOK 模式');
    });
  }
  const accPillInitEl = document.getElementById('accountPill');
  if (accPillInitEl && accPillInitEl.dataset.boundClick !== '1') {
    accPillInitEl.dataset.boundClick = '1';
    accPillInitEl.addEventListener('click', () => openR3Modal('accounts', state.nodes[0] || null));
  }

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    const edit = e.target;
    if (e.isComposing || e.keyCode === 229 || (typeof isActiveEditingComposing === 'function' && isActiveEditingComposing())) return;
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (document.activeElement && document.activeElement.isContentEditable) || (edit && edit.isContentEditable)) return;
    const mod = e.metaKey || e.ctrlKey;
    const lowerKey = String(e.key || '').toLowerCase();
    if (mod && lowerKey === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo(); else undo();
    } else if (mod && lowerKey === 'y') {
      e.preventDefault(); redo();
    } else if (mod && lowerKey === 'd') {
      e.preventDefault(); duplicateSelected();
    } else if (mod && lowerKey === 's') {
      e.preventDefault(); exportJson();
    } else if (mod && lowerKey === 'g') {
      e.preventDefault(); groupSelected();
    } else if (mod && lowerKey === 'f') {
      e.preventDefault();
      if (typeof window.openNodeSearchModal === 'function') window.openNodeSearchModal();
    } else if (mod && lowerKey === 'c') {
      const canCopyNodes = (typeof shouldCopyCanvasNodesOnCtrlC === 'function')
        ? shouldCopyCanvasNodesOnCtrlC(selectedIds, typeof window !== 'undefined' ? window : null)
        : (selectedIds.size > 0);
      if (canCopyNodes && typeof window.copySelectedNodesToClipboard === 'function') {
        e.preventDefault();
        window.copySelectedNodesToClipboard();
      }
    } else if (mod && lowerKey === 'v') {
      if (typeof window.pasteNodesFromClipboard === 'function' && window.hasClipboardNodes && window.hasClipboardNodes()) {
        e.preventDefault();
        window.pasteNodesFromClipboard();
      }
    } else if (mod && (e.key === '0' || e.code === 'Digit0')) {
      e.preventDefault();
      if (typeof fitCanvasView === 'function') fitCanvasView();
      else { state.viewport = { x: 18, y: 14, zoom: 0.50 }; applyViewport(); saveLocal(); }
    } else if (e.key === ' ') {
      e.preventDefault();
      if (tlPlaying) stopTimelinePlayback(); else startTimelinePlayback();
    } else if (e.key === 'Escape') {
      document.getElementById('settingsModal').classList.remove('open');
      if (typeof window.closeCanvasOverlays === 'function') window.closeCanvasOverlays();
      selectedIds.clear();
      if (typeof selectedGroupId !== 'undefined') selectedGroupId = null;
      document.querySelectorAll('.node.selected, .node-virtual-placeholder.selected').forEach(el => el.classList.remove('selected'));
      syncGroupRerunToolbarState();
      if (typeof window.syncFloatingSelectionToolbar === 'function') window.syncFloatingSelectionToolbar();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (selectedIds.size > 0) {
        const ids = Array.from(selectedIds);
        const blocked = [];
        const deletable = [];
        ids.forEach((id) => {
          const n = state.nodes.find((x) => x.id === id);
          const st = String((n && n.data && n.data.agentStatus) || '').trim().toLowerCase();
          const guard = typeof getNodeDeleteProtection === 'function'
            ? getNodeDeleteProtection(n)
            : {
              protected: st === 'claimed' || st === 'in_progress' || st === 'awaiting_review',
              reason: `节点「${(n && n.title) || id}」当前处于 ${st} 状态，禁止直接删除，请先取消/完成任务或等待审片结束。`,
            };
          if (guard.protected) blocked.push(guard);
          else deletable.push(id);
        });
        if (blocked.length > 0) {
          if (typeof e.preventDefault === 'function') e.preventDefault();
          const tip = blocked.length === 1
            ? blocked[0].reason
            : `已拦截删除：选中的 ${blocked.length} 个节点处于运行中/待审片状态（claimed/in_progress/awaiting_review）`;
          if (typeof toast === 'function') toast(`⚠ ${tip}`);
          if (typeof logActivity === 'function') logActivity(tip, 'warn');
          const confirmFn = (typeof window !== 'undefined' && typeof window.confirm === 'function')
            ? window.confirm.bind(window)
            : null;
          if (confirmFn) {
            const protectedEntries = ids
              .map((id) => {
                const n = state.nodes.find((x) => x.id === id);
                const g = typeof getNodeDeleteProtection === 'function' ? getNodeDeleteProtection(n) : null;
                return (g && g.protected) ? { id, n, g } : null;
              })
              .filter(Boolean);
            if (protectedEntries.length > 0) {
              const names = protectedEntries.slice(0, 5).map((entry) => (entry.n && entry.n.title) || entry.id).join('、');
              const msg = protectedEntries.length === 1
                ? protectedEntries[0].g.confirmMessage
                : `选中的 ${protectedEntries.length} 个节点处于运行中/待审片状态（${names}${protectedEntries.length > 5 ? ' 等' : ''}）。\n确定强制删除这 ${protectedEntries.length} 个受保护节点吗？`;
              if (confirmFn(msg)) {
                const runForceDel = () => protectedEntries.forEach(({ id }) => deleteNode(id, { force: true, confirm: () => true }));
                if (typeof withHistoryBatch === 'function') withHistoryBatch(runForceDel);
                else runForceDel();
              }
            }
          }
        }
        const runBulkDel = () => deletable.forEach(id => deleteNode(id));
        if (typeof withHistoryBatch === 'function') withHistoryBatch(runBulkDel);
        else runBulkDel();
      }
    }
  });
}

// Init
function init() {
  if (!loadLocal()) buildDemoProject();
  updateModeBadge();
  if (typeof applySwimlaneLayout === 'function') {
    applySwimlaneLayout({ recordHistory: false, silent: true });
  } else {
    applyViewport();
    renderAll();
  }
  if (state.nodes.some(n => n.id === 'n_img_1')) selectedIds = new Set(['n_img_1']);
  bindEvents();
  renderActivityLogs();
  computeProjectCost();
  renderAll();
  syncGroupRerunToolbarState();
  if (typeof fitCanvasView === 'function') fitCanvasView();
  flushSaveLocal();
}


// ===== Agent Live Visual Console (Observer + Offline Demo) =====
const agentEvents = [];
let museDemoRunning = false;

function pushAgentEvent(type, nodeId, message, pct) {
  const now = new Date();
  const ts = now.toTimeString().slice(0, 8);
  agentEvents.push({ ts, type, nodeId, message, pct });
  if (agentEvents.length > 200) agentEvents.shift();
  renderAgentConsole();
}

function renderAgentConsole() {
  const countEl = document.getElementById('agentLogCount');
  const logsEl = document.getElementById('agentConsoleLogs');
  if (countEl) countEl.textContent = String(agentEvents.length);
  if (!logsEl) return;
  if (agentEvents.length === 0) {
    logsEl.innerHTML = '<div style="color:#64748b;">等待 Agent 事件（或点击「模拟 Muse 全流程接管」预览实时进度）</div>';
    return;
  }
  logsEl.innerHTML = agentEvents.slice(-50).reverse().map(ev => `
    <div class="agent-log-item">
      <span class="agent-log-ts">${escapeHtml(ev.ts)}</span>
      <span class="agent-log-type">${escapeHtml(ev.type)}</span>
      <span style="color:#e2e8f0;">[${escapeHtml(ev.nodeId || 'canvas')}]</span>
      <span>${escapeHtml(ev.message || '')}</span>
    </div>
  `).join('');
}

// In-memory only review credentials (never persisted to localStorage)
const _reviewCredentials = {
  confirmation: '',
  reviewToken: '',
};

function injectInspectorReviewCard() {
  if (activeInspTab !== 'props') return;
  const body = document.getElementById('inspectorBody');
  const sel = state.nodes.find(n => selectedIds.has(n.id));
  if (!body || !sel) return;
  if (body.querySelector('#agentGateCard')) return;
  sel.data = sel.data || {};
  const st = sel.data.agentStatus || 'pending';
  const pct = Math.max(0, Math.min(100, Number(sel.data.agentPercent || 0)));
  const stLabel = typeof formatAgentStatusLabel === 'function'
    ? formatAgentStatusLabel(st, pct)
    : (() => {
        const key = String(st).trim().toLowerCase();
        if (key === 'pending') return '待领取';
        if (key === 'claimed') return `已领取 · ${pct}%`;
        if (key === 'in_progress') return `生成中 · ${pct}%`;
        if (key === 'awaiting_review') return '待审片';
        if (key === 'done' || key === 'approved' || key === 'completed') return '已入轨';
        if (key === 'failed') return '失败';
        if (key === 'rejected') return '已打回';
        return `未知状态（${st}）`;
      })();
  const card = document.createElement('div');
  card.className = 'insp-card';
  card.id = 'agentGateCard';
  card.innerHTML = `
    <div class="insp-title">
      <span>Agent 协同与审片门禁</span>
      <span class="agent-badge ${escapeHtml(st)}">${escapeHtml(stLabel)}</span>
    </div>
    <label style="display:flex;align-items:center;gap:6px;font-size:11px;color:#e2e8f0;cursor:pointer;">
      <input type="checkbox" id="chkRequireReview" ${sel.data.requireReview ? 'checked' : ''}>
      需我确认（提交后停留在「待审片」门禁）
    </label>
    ${sel.data.lastReviewFeedback ? `<div style="font-size:10.5px;color:#fde68a;">上次意见：${escapeHtml(sel.data.lastReviewFeedback)}</div>` : ''}
    ${st === 'awaiting_review' ? `
      <div class="agent-review-box">
        <input class="input" id="agentReviewFeedback" placeholder="审片意见（打回重做时必填或选填）">
        <input class="input" id="agentHumanConfirmation" type="password" autocomplete="off" placeholder="人工确认码（仅存内存，不落盘）">
        <input class="input" id="agentHumanReviewToken" type="password" autocomplete="off" placeholder="审片 token（仅存内存，不落盘）">
        <div style="display:flex;gap:6px;">
          <button class="btn btn-sm btn-primary" id="btnAgentApprove" type="button">通过</button>
          <button class="btn btn-sm" id="btnAgentReject" type="button">打回重做</button>
        </div>
      </div>
    ` : ''}
  `;
  body.prepend(card);
  const confirmInp = card.querySelector('#agentHumanConfirmation');
  const tokenInp = card.querySelector('#agentHumanReviewToken');
  if (confirmInp) {
    if (_reviewCredentials.confirmation) confirmInp.value = _reviewCredentials.confirmation;
    confirmInp.addEventListener('input', (e) => {
      _reviewCredentials.confirmation = String(e.target.value || '');
    });
  }
  if (tokenInp) {
    if (_reviewCredentials.reviewToken) tokenInp.value = _reviewCredentials.reviewToken;
    tokenInp.addEventListener('input', (e) => {
      _reviewCredentials.reviewToken = String(e.target.value || '');
    });
  }
  card.querySelector('#chkRequireReview').addEventListener('change', (e) => {
    sel.data.requireReview = Boolean(e.target.checked);
    saveLocal();
    pushAgentEvent('agent.gate_updated', sel.id, sel.data.requireReview ? '已开启「需我确认」审片门禁' : '已关闭审片门禁');
    if (typeof updateNodePatch !== 'function' || !updateNodePatch(sel.id)) renderNodes();
  });
  const submitReviewDecision = async (decision) => {
    const fb = (card.querySelector('#agentReviewFeedback')?.value || '').trim();
    const confirmInputEl = card.querySelector('#agentHumanConfirmation');
    const tokenInputEl = card.querySelector('#agentHumanReviewToken');
    const humanConfirmation = String((confirmInputEl ? confirmInputEl.value : _reviewCredentials.confirmation) || '').trim();
    const humanReviewToken = String((tokenInputEl ? tokenInputEl.value : _reviewCredentials.reviewToken) || '').trim();
    _reviewCredentials.confirmation = humanConfirmation;
    _reviewCredentials.reviewToken = humanReviewToken;
    const label = decision === 'approve' ? '通过' : '打回重做';
    const confirmFn = (typeof window !== 'undefined' && typeof window.confirm === 'function')
      ? window.confirm.bind(window)
      : null;
    if (confirmFn && !confirmFn(`确认以人工身份「${label}」节点「${sel.title || sel.id}」？${fb ? '\n意见：' + fb : ''}`)) {
      return { ok: false, cancelled: true };
    }
    const sseInputEl = typeof document !== 'undefined' ? document.getElementById('sseBackendUrl') : null;
    const hasExplicitBackend = Boolean(sseInputEl && sseInputEl.value && String(sseInputEl.value).trim());
    const isFileProto = typeof location !== 'undefined' && location.protocol === 'file:';
    const base = (isFileProto && !hasExplicitBackend)
      ? ''
      : (typeof getSafeLocalBackendBase === 'function'
        ? getSafeLocalBackendBase({ silent: true })
        : '');
    if (!base) {
      const msg = `审片${label}失败：未连接本地后端，已拒绝仅在本地伪造通过`;
      toast(`⚠ ${msg}`);
      if (typeof logActivity === 'function') logActivity(msg, 'err');
      pushAgentEvent('agent.review_error', sel.id, msg, sel.data.agentPercent || 0);
      return { ok: false, error: 'BACKEND_UNAVAILABLE' };
    }
    const projectId = typeof getCurrentProjectId === 'function' ? getCurrentProjectId() : (state.projectId || 'default');
    const url = `${base}/api/agent/reviews/${encodeURIComponent(sel.id)}/decision`;
    const payload = {
      decision,
      feedback: fb,
      projectId,
      reviewerId: 'human-user',
      reviewerType: 'human',
    };
    const headers = {
      'Content-Type': 'application/json',
    };
    if (humanConfirmation) headers['x-reelnode-human-confirmation'] = humanConfirmation;
    if (humanReviewToken) headers['x-reelnode-human-review-token'] = humanReviewToken;
    const btnAppEl = card.querySelector('#btnAgentApprove');
    const btnRejEl = card.querySelector('#btnAgentReject');
    if (btnAppEl) btnAppEl.disabled = true;
    if (btnRejEl) btnRejEl.disabled = true;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) {
        const errCode = String(data.error || data.code || '');
        const isHumanProofErr = res.status === 403 && (errCode === 'HUMAN_PROOF_REQUIRED' || !errCode || /HUMAN_PROOF_REQUIRED/i.test(String(data.message || '')));
        const errMsg = isHumanProofErr
          ? '需填写人工确认码或审片 token 后重试'
          : (data.message || data.error || `HTTP ${res.status}`);
        toast(`⚠ 审片${label}失败：${errMsg}`);
        if (typeof logActivity === 'function') logActivity(`审片${label}失败 [${sel.id}]：${errMsg}`, 'err');
        pushAgentEvent('agent.review_error', sel.id, `后端拒绝${label}：${errMsg}`, sel.data.agentPercent || 0);
        if (isHumanProofErr && confirmInputEl && typeof confirmInputEl.focus === 'function') {
          confirmInputEl.focus();
        }
        return { ok: false, error: isHumanProofErr ? 'HUMAN_PROOF_REQUIRED' : errMsg, message: errMsg, status: res.status };
      }
      if (decision === 'approve') {
        sel.data.agentStatus = 'done';
        sel.data.agentPercent = 100;
        sel.data.agentMessage = fb ? `已通过：${fb}` : '人工审片已通过';
      } else {
        sel.data.agentStatus = 'pending';
        sel.data.agentPercent = 0;
        sel.data.agentMessage = fb ? `已打回：${fb}` : '已打回等待 Agent 重做';
      }
      sel.data.lastReviewFeedback = fb;
      saveLocal();
      pushAgentEvent('agent.review_decided', sel.id, sel.data.agentMessage, sel.data.agentPercent);
      if (typeof updateNodePatch !== 'function' || !updateNodePatch(sel.id)) renderNodes();
      renderInspector();
      toast(`已完成人工审片：${label}`);
      return { ok: true, data };
    } catch (err) {
      const errMsg = err && err.message ? err.message : '网络错误';
      toast(`⚠ 审片${label}失败：${errMsg}`);
      if (typeof logActivity === 'function') logActivity(`审片${label}失败 [${sel.id}]：${errMsg}`, 'err');
      pushAgentEvent('agent.review_error', sel.id, `审片请求异常：${errMsg}`, sel.data.agentPercent || 0);
      return { ok: false, error: errMsg };
    } finally {
      if (btnAppEl) btnAppEl.disabled = false;
      if (btnRejEl) btnRejEl.disabled = false;
    }
  };
  if (typeof window !== 'undefined') window._lastSubmitReviewDecision = submitReviewDecision;
  const btnApp = card.querySelector('#btnAgentApprove');
  if (btnApp) {
    btnApp.addEventListener('click', () => { submitReviewDecision('approve'); });
  }
  const btnRej = card.querySelector('#btnAgentReject');
  if (btnRej) {
    btnRej.addEventListener('click', () => { submitReviewDecision('reject'); });
  }
}

const _origRenderInspector = renderInspector;
renderInspector = function() {
  _origRenderInspector();
  injectInspectorReviewCard();
};

async function runMuseDemoTakeover() {
  if (museDemoRunning) return;
  const targets = state.nodes.filter(n => n.type === 'image' || n.type === 'video' || n.type === 'audio').slice(0, 3);
  if (targets.length === 0) { toast('画布上没有可执行节点'); return; }
  museDemoRunning = true;
  const bar = document.getElementById('agentConsoleBar');
  if (bar) bar.classList.remove('collapsed');
  const chev = document.getElementById('agentConsoleChevron');
  if (chev) chev.textContent = '▼';
  const btn = document.getElementById('btnSimulateMuse');
  if (btn) { btn.disabled = true; btn.textContent = '演示运行中...'; }

  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  try {
    // Enable review gate on the last node so user immediately sees Approve/Reject controls
    targets[targets.length - 1].data = targets[targets.length - 1].data || {};
    targets[targets.length - 1].data.requireReview = true;
    for (const n of targets) {
      n.data = n.data || {};
      n.data.agentStatus = 'pending';
      n.data.agentPercent = 0;
      n.data.agentMessage = '待领取';
      pushAgentEvent('agent.queued', n.id, `已加入队列：${n.title}`, 0);
    }
    if (typeof updateNodePatch === 'function') {
      const missed = targets.some(n => !updateNodePatch(n.id));
      if (missed) renderNodes();
    } else {
      renderNodes();
    }
    renderInspector();
    await sleep(350);

    const isLiveNode = (id) => state.nodes.some(x => x.id === id);
    for (const n of targets) {
      if (!isLiveNode(n.id)) continue;
      n.data.agentStatus = 'claimed';
      n.data.agentPercent = 10;
      n.data.agentMessage = 'Muse 已领取';
      pushAgentEvent('agent.claimed', n.id, `Muse 领取了 ${n.title}`, 10);
      if (typeof updateNodePatch !== 'function' || !updateNodePatch(n.id)) renderNodes();
      if (selectedIds.has(n.id)) renderInspector();
      await sleep(380);

      if (!isLiveNode(n.id)) continue;
      n.data.agentStatus = 'in_progress';
      n.data.agentPercent = 65;
      n.data.agentMessage = '生成核心画面中...';
      pushAgentEvent('agent.progress', n.id, 'Muse 生成中 · 65%', 65);
      if (typeof updateNodePatch !== 'function' || !updateNodePatch(n.id)) renderNodes();
      if (selectedIds.has(n.id)) renderInspector();
      await sleep(420);

      if (!isLiveNode(n.id)) continue;
      if (n.data.requireReview) {
        n.data.agentStatus = 'awaiting_review';
        n.data.agentPercent = 100;
        n.data.agentMessage = '等待人工审片确认';
        pushAgentEvent('agent.submitted', n.id, '已提交成片，停留在「待审片」门禁', 100);
        selectedIds = new Set([n.id]);
        document.querySelectorAll('.node').forEach(dom => {
          dom.classList.toggle('selected', selectedIds.has(dom.id.replace('node-', '')));
        });
      } else {
        n.data.agentStatus = 'done';
        n.data.agentPercent = 100;
        n.data.agentMessage = '已自动入轨';
        pushAgentEvent('agent.submitted', n.id, '已入轨完成', 100);
      }
      if (typeof updateNodePatch !== 'function' || !updateNodePatch(n.id)) renderNodes();
      renderInspector();
      await sleep(350);
    }
    saveLocal();
    toast('模拟 Muse 接管完成，请在右侧审片门禁点击「通过」或「打回重做」');
  } finally {
    museDemoRunning = false;
    if (btn) { btn.disabled = false; btn.textContent = '模拟 Muse 全流程接管'; }
  }
}

function bindAgentConsole() {
  const toggle = document.getElementById('agentConsoleToggle');
  const bar = document.getElementById('agentConsoleBar');
  const chev = document.getElementById('agentConsoleChevron');
  const btnSim = document.getElementById('btnSimulateMuse');
  if (toggle && bar) {
    toggle.addEventListener('click', (e) => {
      if (e.target.closest('#btnSimulateMuse')) return;
      bar.classList.toggle('collapsed');
      if (chev) chev.textContent = bar.classList.contains('collapsed') ? '▲' : '▼';
    });
  }
  let sseSource = null;
  const _isLoopback = (raw) => {
    if (typeof window !== 'undefined' && typeof window.isLoopbackOrigin === 'function') {
      return window.isLoopbackOrigin(raw);
    }
    try {
      const u = new URL(String(raw || '').trim());
      return (u.protocol === 'http:' || u.protocol === 'https:') && [['127', '0', '0', '1'].join('.'), 'localhost', '::1', '[::1]'].includes(u.hostname.toLowerCase());
    } catch { return false; }
  };
  const setSsePill = (online) => {
    const pill = document.getElementById('sseStatusPill');
    if (!pill) return;
    pill.textContent = online ? '实时已连线' : '离线演示';
    pill.style.background = online ? 'rgba(16,185,129,0.2)' : '#334155';
    pill.style.color = online ? '#34d399' : '#cbd5e1';
  };
  const connectLiveSse = (rawOrigin) => {
    if (sseSource) { sseSource.close(); sseSource = null; }
    if (!_isLoopback(rawOrigin)) {
      setSsePill(false);
      toast('仅允许连接本机 loopback 后端（localhost / IPv4 loopback）');
      return;
    }
    const origin = new URL(rawOrigin).origin;
    try {
      sseSource = new EventSource(`${origin}/api/events`);
      sseSource.onopen = () => {
        setSsePill(true);
        pushAgentEvent('sse.connected', 'system', `已连接实时流 ${origin}`, 100);
      };
      sseSource.onmessage = (msg) => {
        try {
          const ev = JSON.parse(msg.data);
          const p = ev.patch || ev;
          if (!p || !p.nodeId) return;
          const node = state.nodes.find(x => x.id === p.nodeId);
          if (node) {
            node.data = node.data || {};
            if (p.percent !== undefined) node.data.agentPercent = p.percent;
            if (p.message) node.data.agentMessage = p.message;
            if (p.status) node.data.agentStatus = p.status;
            else if (p.type === 'agent.claimed') node.data.agentStatus = 'claimed';
            else if (p.type === 'agent.progress') node.data.agentStatus = 'in_progress';
            else if (p.type === 'agent.review_requested') node.data.agentStatus = 'awaiting_review';
            if (p.stale !== undefined) node.data.stale = Boolean(p.stale);
            if (p.staleReason !== undefined) node.data.staleReason = p.staleReason;
            if (typeof updateNodePatch !== 'function' || !updateNodePatch(node.id)) {
              renderNodes({ external: true, reason: 'sse' });
            }
            if (selectedIds.has(node.id)) {
              const inspEl = document.getElementById('inspectorBody');
              const ae = document.activeElement;
              const editingInsp = Boolean(
                inspEl && ae && typeof inspEl.contains === 'function' && inspEl.contains(ae)
                && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT' || ae.isContentEditable)
              );
              const composingNow = typeof isActiveEditingComposing === 'function' && isActiveEditingComposing();
              if (!editingInsp && !composingNow) renderInspector();
            }
          }
          pushAgentEvent(p.type || 'agent.event', p.nodeId, p.message || p.type || 'live event', p.percent);
        } catch { /* ignore malformed SSE payload */ }
      };
      sseSource.onerror = () => {
        setSsePill(false);
        if (sseSource) { sseSource.close(); sseSource = null; }
      };
    } catch {
      setSsePill(false);
    }
  };
  const sseInput = document.getElementById('sseBackendUrl');
  const btnSse = document.getElementById('btnConnectSse');
  if (sseInput && window.location && /^https?:/.test(window.location.protocol) && isLoopbackOrigin(window.location.origin)) {
    sseInput.value = window.location.origin;
  }
  if (btnSse) {
    btnSse.addEventListener('click', (e) => {
      e.stopPropagation();
      const target = (sseInput && sseInput.value.trim()) || `http://${['127','0','0','1'].join('.')}:8787`;
      connectLiveSse(target);
    });
  }
  if (btnSim) {
    btnSim.addEventListener('click', (e) => {
      e.stopPropagation();
      runMuseDemoTakeover();
    });
  }
  renderAgentConsole();
}

init();
bindAgentConsole();
