/* ReelNode MVP - mvp-canvas-ux.js
 * P1-7: Minimal Context Menu (blank/node/selection) + Floating Selection Toolbar
 * P1-8: Typed Port Highlights + Wire-Drop-on-Empty Filtered Create-Node Menu + Explicit Edge Disconnect Button
 * P1-10: Ctrl+F Node Search Modal + Ctrl+C/V Clipboard (nodes + internal edges) + Modal IME Guard
 * P1-11: Drag Alignment & Equal-Spacing Snap Guides
 */
'use strict';

(function (global) {
  const CLIPBOARD_OFFSET = 48;
  const SNAP_TOLERANCE_PX = 6;
  const EQUAL_GAP_TOLERANCE_PX = 4;

  let _clipboard = null; // { nodes: [], edges: [], copiedAt }
  let _contextMenuEl = null;
  let _floatingBarEl = null;
  let _edgePopoverEl = null;
  let _wireMenuEl = null;
  let _searchModalEl = null;
  let _guidesLayerEl = null;
  let _initialized = false;

  function esc(s) {
    if (typeof global.escapeHtml === 'function') return global.escapeHtml(s);
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function escAttr(s) {
    if (typeof global.escapeAttr === 'function') return global.escapeAttr(s);
    return esc(s);
  }

  function isImeEvent(e) {
    return Boolean(e && (e.isComposing || e.keyCode === 229 || (typeof global.isActiveEditingComposing === 'function' && global.isActiveEditingComposing())));
  }

  function getNodeSize(node) {
    const el = typeof document !== 'undefined' ? document.getElementById(`node-${node.id}`) : null;
    const isVirt = Boolean(el && el.dataset && el.dataset.virtualized === 'true');
    const metaW = (typeof NODE_META !== 'undefined' && NODE_META[node.type] && NODE_META[node.type].width) || 280;
    const w = (!isVirt && el && el.offsetWidth > 0) ? el.offsetWidth : metaW;
    const h = (!isVirt && el && el.offsetHeight > 0)
      ? el.offsetHeight
      : (typeof global.getFallbackNodeHeight === 'function' ? global.getFallbackNodeHeight(node) : 180);
    return { w, h };
  }

  function closeCanvasOverlays() {
    if (_contextMenuEl) { _contextMenuEl.remove(); _contextMenuEl = null; }
    if (_edgePopoverEl) { _edgePopoverEl.remove(); _edgePopoverEl = null; }
    if (_wireMenuEl) { _wireMenuEl.remove(); _wireMenuEl = null; }
    if (_searchModalEl) { _searchModalEl.classList.remove('open'); }
  }

  function clampPopupPosition(x, y, w, h) {
    const vw = (typeof window !== 'undefined' && window.innerWidth) || 1280;
    const vh = (typeof window !== 'undefined' && window.innerHeight) || 720;
    return {
      left: Math.max(8, Math.min(vw - w - 8, Math.round(x))),
      top: Math.max(8, Math.min(vh - h - 8, Math.round(y))),
    };
  }

  // ---------------------------------------------------------------------------
  // P1-10: Node Clipboard (Ctrl+C / Ctrl+V) with internal edges only
  // ---------------------------------------------------------------------------
  function copySelectedNodesToClipboard() {
    if (typeof state === 'undefined' || !selectedIds || selectedIds.size === 0) return { ok: false, count: 0 };
    const idSet = new Set(Array.from(selectedIds).map(String));
    const nodes = state.nodes.filter((n) => n && idSet.has(String(n.id))).map((n) => JSON.parse(JSON.stringify(n)));
    if (nodes.length === 0) return { ok: false, count: 0 };
    // Only keep edges where BOTH endpoints are inside the selection
    const edges = state.edges
      .filter((e) => e && idSet.has(String(e.from)) && idSet.has(String(e.to)))
      .map((e) => ({ from: String(e.from), to: String(e.to) }));
    _clipboard = { nodes, edges, copiedAt: Date.now() };
    if (typeof global.toast === 'function') global.toast(`已复制 ${nodes.length} 个节点及 ${edges.length} 条内部连线`);
    return { ok: true, count: nodes.length, edgeCount: edges.length };
  }

  function hasClipboardNodes() {
    return Boolean(_clipboard && Array.isArray(_clipboard.nodes) && _clipboard.nodes.length > 0);
  }

  function pasteNodesFromClipboard(opts) {
    if (!hasClipboardNodes() || typeof state === 'undefined') return { ok: false, nodes: [], edges: [] };
    const options = opts && typeof opts === 'object' ? opts : {};
    const offset = Number.isFinite(Number(options.offset)) ? Number(options.offset) : CLIPBOARD_OFFSET;
    const hasWorldTarget = Number.isFinite(Number(options.worldX)) && Number.isFinite(Number(options.worldY));
    const minSrcX = hasWorldTarget ? Math.min(..._clipboard.nodes.map((n) => Number(n.x) || 0)) : 0;
    const minSrcY = hasWorldTarget ? Math.min(..._clipboard.nodes.map((n) => Number(n.y) || 0)) : 0;
    const idMap = new Map();
    const createdNodes = [];
    const createdEdges = [];
    const nextSel = new Set();

    const doPaste = () => {
      if (typeof global.pushHistory === 'function') global.pushHistory();
      _clipboard.nodes.forEach((src) => {
        const nid = typeof global.uid === 'function' ? global.uid(`n_${src.type}`) : `n_${src.type}_${++state.nextId}`;
        idMap.set(String(src.id), nid);
        const clone = JSON.parse(JSON.stringify(src));
        clone.id = nid;
        if (hasWorldTarget) {
          clone.x = Math.round(Number(options.worldX) + ((Number(src.x) || 0) - minSrcX));
          clone.y = Math.round(Number(options.worldY) + ((Number(src.y) || 0) - minSrcY));
        } else {
          clone.x = Math.round((Number(src.x) || 0) + offset);
          clone.y = Math.round((Number(src.y) || 0) + offset);
        }
        clone.title = `${src.title || src.type} 副本`;
        if (clone.data && typeof clone.data === 'object') {
          delete clone.data.agentStatus;
          delete clone.data.agentPercent;
          delete clone.data.agentMessage;
        }
        state.nodes.push(clone);
        createdNodes.push(clone);
        nextSel.add(nid);
      });

      _clipboard.edges.forEach((ed) => {
        const nf = idMap.get(String(ed.from));
        const nt = idMap.get(String(ed.to));
        if (!nf || !nt) return;
        const eid = typeof global.uid === 'function' ? global.uid('e') : `e_${++state.nextId}`;
        const newEdge = { id: eid, from: nf, to: nt };
        state.edges.push(newEdge);
        createdEdges.push(newEdge);
      });

      // Update clipboard origin offsets so repeated Ctrl+V cascades neatly
      if (!hasWorldTarget) {
        _clipboard.nodes.forEach((n) => {
          n.x = Math.round((Number(n.x) || 0) + offset);
          n.y = Math.round((Number(n.y) || 0) + offset);
        });
      }
    };

    if (typeof global.withHistoryBatch === 'function') global.withHistoryBatch(doPaste);
    else doPaste();

    selectedIds = nextSel;
    if (typeof global.syncTimelineFromGraph === 'function') global.syncTimelineFromGraph(true);
    if (typeof global.saveLocal === 'function') global.saveLocal();
    if (typeof global.renderAll === 'function') global.renderAll();
    syncFloatingSelectionToolbar();
    if (typeof global.toast === 'function') global.toast(`已粘贴 ${createdNodes.length} 个节点及 ${createdEdges.length} 条内部连线`);
    return { ok: true, nodes: createdNodes, edges: createdEdges };
  }

  // ---------------------------------------------------------------------------
  // P1-8: Typed Port Compatibility Highlights
  // ---------------------------------------------------------------------------
  function highlightCompatiblePorts(fromNodeId, fromType) {
    if (typeof document === 'undefined') return;
    const compatFn = typeof global.isPortTypeCompatible === 'function' ? global.isPortTypeCompatible : null;
    document.querySelectorAll('.port-in').forEach((portEl) => {
      const targetId = portEl.dataset ? portEl.dataset.nodeId : '';
      const targetType = portEl.dataset ? portEl.dataset.nodeType : '';
      if (!targetId || targetId === fromNodeId) {
        portEl.classList.remove('port-compatible', 'port-incompatible');
        return;
      }
      const ok = compatFn ? compatFn(fromType, targetType) : true;
      portEl.classList.toggle('port-compatible', ok);
      portEl.classList.toggle('port-incompatible', !ok);
    });
  }

  function clearPortCompatibilityHighlights() {
    if (typeof document === 'undefined') return;
    document.querySelectorAll('.port-in.port-compatible, .port-in.port-incompatible').forEach((portEl) => {
      portEl.classList.remove('port-compatible', 'port-incompatible');
    });
  }

  // ---------------------------------------------------------------------------
  // P1-8: Wire Drop on Empty Canvas -> Filtered Create-Node Menu
  // ---------------------------------------------------------------------------
  function openWireCreateNodeMenu(fromNodeId, fromType, clientX, clientY) {
    closeCanvasOverlays();
    if (typeof document === 'undefined' || typeof NODE_META === 'undefined') return null;
    const srcNode = state.nodes.find((n) => n.id === fromNodeId);
    const resolvedFromType = fromType || (srcNode && srcNode.type) || '';
    const compatTypes = typeof global.getCompatibleTargetTypes === 'function'
      ? global.getCompatibleTargetTypes(resolvedFromType)
      : Object.keys(NODE_META);
    if (compatTypes.length === 0) {
      if (typeof global.toast === 'function') global.toast('该节点输出暂无兼容的目标节点类型');
      return null;
    }

    const menu = document.createElement('div');
    menu.className = 'rn-ctx-menu rn-wire-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', '选择兼容节点并连线');
    const pos = clampPopupPosition(clientX, clientY, 220, Math.min(340, 44 + compatTypes.length * 32));
    menu.style.left = `${pos.left}px`;
    menu.style.top = `${pos.top}px`;
    menu.innerHTML = `<div class="rn-ctx-head">从「${esc(srcNode ? srcNode.title : resolvedFromType)}」新建兼容节点</div>`
      + compatTypes.map((type) => {
        const m = NODE_META[type] || { label: type, color: '#94a3b8' };
        return `<button type="button" class="rn-ctx-item" data-wire-create="${escAttr(type)}">
          <span class="rn-ctx-dot" style="background:${escAttr(m.color)}"></span>
          <span>${esc(m.label)}</span>
          <small>${esc(type)}</small>
        </button>`;
      }).join('');

    menu.querySelectorAll('[data-wire-create]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const type = btn.dataset.wireCreate;
        const worldPt = typeof global.screenToWorld === 'function'
          ? global.screenToWorld(clientX, clientY)
          : { x: 120, y: 120 };
        closeCanvasOverlays();
        createCompatibleNodeAndConnect(fromNodeId, type, worldPt);
      });
    });

    document.body.appendChild(menu);
    _wireMenuEl = menu;
    return menu;
  }

  function createCompatibleNodeAndConnect(fromNodeId, targetType, worldPt) {
    if (typeof state === 'undefined' || !targetType || !NODE_META[targetType]) return null;
    const beforeIds = new Set(state.nodes.map((n) => n.id));
    if (typeof global.addNode === 'function') global.addNode(targetType);
    const created = state.nodes.find((n) => !beforeIds.has(n.id));
    if (!created) return null;
    if (worldPt && Number.isFinite(worldPt.x) && Number.isFinite(worldPt.y)) {
      created.x = typeof global.snapVal === 'function' ? global.snapVal(worldPt.x) : Math.round(worldPt.x);
      created.y = typeof global.snapVal === 'function' ? global.snapVal(worldPt.y - 60) : Math.round(worldPt.y - 60);
    }
    if (typeof global.connectNodes === 'function') {
      global.connectNodes(fromNodeId, created.id);
    }
    if (typeof global.renderAll === 'function') global.renderAll();
    if (typeof global.saveLocal === 'function') global.saveLocal();
    return created;
  }

  // ---------------------------------------------------------------------------
  // P1-8: Explicit Edge Disconnect Button Popover (prevents accidental delete)
  // ---------------------------------------------------------------------------
  function showEdgeDisconnectButton(edge, clientX, clientY) {
    closeCanvasOverlays();
    if (!edge || typeof document === 'undefined') return null;
    const fromNode = state.nodes.find((n) => n.id === edge.from);
    const toNode = state.nodes.find((n) => n.id === edge.to);
    const pop = document.createElement('div');
    pop.className = 'rn-edge-popover';
    const pos = clampPopupPosition(clientX + 8, clientY - 18, 220, 68);
    pop.style.left = `${pos.left}px`;
    pop.style.top = `${pos.top}px`;
    pop.innerHTML = `<div class="rn-edge-pop-label">${esc(fromNode ? fromNode.title : edge.from)} → ${esc(toNode ? toNode.title : edge.to)}</div>
      <div class="rn-edge-pop-actions">
        <button type="button" class="btn btn-sm btn-danger" id="btnConfirmDisconnectEdge">断开连线</button>
        <button type="button" class="btn btn-sm" id="btnCancelDisconnectEdge">取消</button>
      </div>`;
    pop.querySelector('#btnConfirmDisconnectEdge').addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (typeof global.pushHistory === 'function') global.pushHistory();
      state.edges = state.edges.filter((x) => x.id !== edge.id);
      closeCanvasOverlays();
      if (typeof global.renderEdges === 'function') global.renderEdges();
      if (typeof global.syncTimelineFromGraph === 'function') global.syncTimelineFromGraph(true);
      if (typeof global.saveLocal === 'function') global.saveLocal();
      if (typeof global.toast === 'function') global.toast('已断开连线');
    });
    pop.querySelector('#btnCancelDisconnectEdge').addEventListener('click', (ev) => {
      ev.stopPropagation();
      closeCanvasOverlays();
    });
    document.body.appendChild(pop);
    _edgePopoverEl = pop;
    return pop;
  }

  // ---------------------------------------------------------------------------
  // P1-7: Minimal Context Menu (blank / node / selection three states)
  // ---------------------------------------------------------------------------
  function openContextMenu(clientX, clientY, targetEl) {
    closeCanvasOverlays();
    if (typeof document === 'undefined') return null;

    const nodeEl = targetEl && targetEl.closest ? targetEl.closest('.node[data-node-id], .node-virtual-placeholder[data-node-id]') : null;
    const hitNodeId = nodeEl && nodeEl.dataset ? nodeEl.dataset.nodeId : '';
    if (hitNodeId && !selectedIds.has(hitNodeId)) {
      selectedIds = new Set([hitNodeId]);
      document.querySelectorAll('.node, .node-virtual-placeholder').forEach((dom) => {
        const nid = (dom.dataset && dom.dataset.nodeId) || String(dom.id || '').replace(/^node-/, '');
        dom.classList.toggle('selected', selectedIds.has(nid));
      });
      if (typeof global.renderInspector === 'function') global.renderInspector();
      syncFloatingSelectionToolbar();
    }

    const mode = selectedIds.size >= 2 ? 'selection' : (hitNodeId ? 'node' : 'blank');
    const items = [];
    if (mode === 'blank') {
      items.push({ label: '新增文本提示词', action: () => global.addNode && global.addNode('text') });
      items.push({ label: '新增图像节点', action: () => global.addNode && global.addNode('image') });
      items.push({ label: '新增视频节点', action: () => global.addNode && global.addNode('video') });
      items.push({ label: '新增音频节点', action: () => global.addNode && global.addNode('audio') });
      items.push({ label: '新增角色卡', action: () => global.addNode && global.addNode('character_card') });
      items.push({ label: '新增场景卡', action: () => global.addNode && global.addNode('scene_card') });
      items.push({ sep: true });
      const pasteOpts = (typeof global.screenToWorld === 'function')
        ? (() => { const pt = global.screenToWorld(clientX, clientY); return pt && Number.isFinite(pt.x) && Number.isFinite(pt.y) ? { worldX: pt.x, worldY: pt.y } : undefined; })()
        : undefined;
      items.push({ label: '粘贴节点 (Ctrl+V)', disabled: !hasClipboardNodes(), action: () => pasteNodesFromClipboard(pasteOpts) });
      items.push({ label: '撤销 (Ctrl+Z)', action: () => global.undo && global.undo() });
      items.push({ label: '重做 (Ctrl+Y)', action: () => global.redo && global.redo() });
      items.push({ label: '适应视图 (Ctrl+0)', action: () => global.fitCanvasView && global.fitCanvasView() });
    } else if (mode === 'node') {
      const targetId = hitNodeId || Array.from(selectedIds)[0];
      items.push({ label: '定位居中', action: () => global.flyToNode && global.flyToNode(targetId) });
      items.push({ label: '复制 (Ctrl+C)', action: () => copySelectedNodesToClipboard() });
      items.push({ label: '创建副本 (Ctrl+D)', action: () => global.duplicateSelected && global.duplicateSelected() });
      items.push({ sep: true });
      items.push({ label: '删除节点', danger: true, action: () => global.deleteNode && global.deleteNode(targetId) });
    } else {
      items.push({ label: `编组选中 (${selectedIds.size})`, action: () => global.groupSelected && global.groupSelected() });
      items.push({ sep: true });
      items.push({ label: '水平排列', action: () => global.alignSelected && global.alignSelected('horizontal') });
      items.push({ label: '垂直排列', action: () => global.alignSelected && global.alignSelected('vertical') });
      items.push({ label: '宫格排列', action: () => global.alignSelected && global.alignSelected('grid') });
      items.push({ label: '左对齐', action: () => global.alignSelected && global.alignSelected('left') });
      items.push({ label: '顶对齐', action: () => global.alignSelected && global.alignSelected('top') });
      items.push({ sep: true });
      items.push({ label: '复制选中 (Ctrl+C)', action: () => copySelectedNodesToClipboard() });
      items.push({ label: '创建副本 (Ctrl+D)', action: () => global.duplicateSelected && global.duplicateSelected() });
      items.push({ label: '删除选中', danger: true, action: () => {
        const runBulkDel = () => Array.from(selectedIds).forEach((id) => global.deleteNode && global.deleteNode(id));
        if (typeof global.withHistoryBatch === 'function') global.withHistoryBatch(runBulkDel);
        else runBulkDel();
      } });
    }

    const menu = document.createElement('div');
    menu.className = 'rn-ctx-menu';
    menu.dataset.menuMode = mode;
    menu.setAttribute('role', 'menu');
    const pos = clampPopupPosition(clientX, clientY, 200, Math.min(360, items.length * 30 + 16));
    menu.style.left = `${pos.left}px`;
    menu.style.top = `${pos.top}px`;

    items.forEach((it) => {
      if (it.sep) {
        const sep = document.createElement('div');
        sep.className = 'rn-ctx-sep';
        menu.appendChild(sep);
        return;
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `rn-ctx-item${it.danger ? ' is-danger' : ''}`;
      btn.textContent = it.label;
      if (it.disabled) btn.disabled = true;
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeCanvasOverlays();
        if (!it.disabled && typeof it.action === 'function') it.action();
      });
      menu.appendChild(btn);
    });

    document.body.appendChild(menu);
    _contextMenuEl = menu;
    return menu;
  }

  // ---------------------------------------------------------------------------
  // P1-7: Floating Selection Toolbar
  // ---------------------------------------------------------------------------
  function ensureFloatingSelectionToolbar() {
    if (_floatingBarEl) return _floatingBarEl;
    if (typeof document === 'undefined') return null;
    const vp = document.getElementById('viewport');
    if (!vp) return null;
    const bar = document.createElement('div');
    bar.id = 'floatingSelectionToolbar';
    bar.className = 'rn-selection-toolbar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', '选区操作栏');
    bar.innerHTML = `
      <span class="rn-sel-count" id="rnSelCount">已选 0</span>
      <button type="button" class="btn btn-sm" data-sel-act="group" title="编组 (Ctrl+G)">编组</button>
      <button type="button" class="btn btn-sm" data-sel-act="horizontal" title="水平排列">水平</button>
      <button type="button" class="btn btn-sm" data-sel-act="vertical" title="垂直排列">垂直</button>
      <button type="button" class="btn btn-sm" data-sel-act="grid" title="宫格排列">宫格</button>
      <button type="button" class="btn btn-sm" data-sel-act="left" title="左对齐">左对齐</button>
      <button type="button" class="btn btn-sm" data-sel-act="top" title="顶对齐">顶对齐</button>
      <button type="button" class="btn btn-sm" data-sel-act="duplicate" title="复制副本">副本</button>
    `;
    bar.querySelectorAll('[data-sel-act]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const act = btn.dataset.selAct;
        if (act === 'group' && typeof global.groupSelected === 'function') global.groupSelected();
        else if (act === 'duplicate' && typeof global.duplicateSelected === 'function') global.duplicateSelected();
        else if (typeof global.alignSelected === 'function') global.alignSelected(act);
      });
    });
    vp.appendChild(bar);
    _floatingBarEl = bar;
    return bar;
  }

  function syncFloatingSelectionToolbar() {
    const bar = ensureFloatingSelectionToolbar();
    if (!bar) return;
    const count = (typeof selectedIds !== 'undefined' && selectedIds) ? selectedIds.size : 0;
    bar.classList.toggle('is-visible', count >= 2);
    const lbl = bar.querySelector('#rnSelCount');
    if (lbl) lbl.textContent = `已选 ${count}`;
  }

  // ---------------------------------------------------------------------------
  // P1-10: Ctrl+F Node Search Modal (with IME guard)
  // ---------------------------------------------------------------------------
  function ensureNodeSearchModal() {
    if (_searchModalEl) return _searchModalEl;
    if (typeof document === 'undefined') return null;
    const wrap = document.createElement('div');
    wrap.id = 'nodeSearchModal';
    wrap.className = 'modal-backdrop';
    wrap.innerHTML = `
      <div class="modal rn-search-modal" role="dialog" aria-modal="true" aria-label="搜索画布节点">
        <div class="modal-header">
          <span style="font-weight:700;font-size:13.5px;">搜索节点 (Ctrl+F)</span>
          <button type="button" class="node-icon-btn" id="btnCloseNodeSearch" aria-label="关闭">✕</button>
        </div>
        <div class="modal-body">
          <input type="text" class="input" id="nodeSearchInput" placeholder="输入标题、类型、@角色标签或提示词关键词..." autocomplete="off">
          <div class="rn-search-results" id="nodeSearchResults"></div>
        </div>
      </div>
    `;
    document.body.appendChild(wrap);
    _searchModalEl = wrap;

    const inp = wrap.querySelector('#nodeSearchInput');
    const resultsEl = wrap.querySelector('#nodeSearchResults');
    const close = () => wrap.classList.remove('open');

    const renderResults = (query) => {
      const q = String(query || '').trim().toLowerCase();
      const hits = (state.nodes || []).filter((n) => {
        if (!q) return true;
        const hay = [
          n.title, n.id, n.type,
          (typeof NODE_META !== 'undefined' && NODE_META[n.type] && NODE_META[n.type].label) || '',
          n.data && n.data.prompt,
          n.data && n.data.slotTag,
          n.data && n.data.text,
        ].filter(Boolean).join(' ').toLowerCase();
        return hay.includes(q);
      });
      if (hits.length === 0) {
        resultsEl.innerHTML = '<div class="rn-search-empty">未找到匹配节点</div>';
        return;
      }
      resultsEl.innerHTML = hits.map((n) => {
        const m = (typeof NODE_META !== 'undefined' && NODE_META[n.type]) || { label: n.type, color: '#94a3b8' };
        return `<button type="button" class="rn-search-item" data-jump-id="${escAttr(n.id)}">
          <span class="rn-ctx-dot" style="background:${escAttr(m.color)}"></span>
          <span class="rn-search-title">${esc(n.title || n.id)}</span>
          <span class="node-badge">${esc(m.label)}</span>
        </button>`;
      }).join('');
      resultsEl.querySelectorAll('[data-jump-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.jumpId;
          close();
          if (typeof global.flyToNode === 'function') global.flyToNode(id);
        });
      });
    };

    wrap.querySelector('#btnCloseNodeSearch').addEventListener('click', close);
    wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
    inp.addEventListener('input', () => renderResults(inp.value));
    inp.addEventListener('keydown', (ev) => {
      if (isImeEvent(ev)) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        close();
      } else if (ev.key === 'Enter') {
        ev.preventDefault();
        const first = resultsEl.querySelector('[data-jump-id]');
        if (first) first.click();
      }
    });
    wrap._renderResults = renderResults;
    return wrap;
  }

  function openNodeSearchModal() {
    closeCanvasOverlays();
    const modal = ensureNodeSearchModal();
    if (!modal) return;
    modal.classList.add('open');
    const inp = modal.querySelector('#nodeSearchInput');
    if (typeof modal._renderResults === 'function') modal._renderResults(inp ? inp.value : '');
    if (inp) { inp.focus(); inp.select(); }
  }

  // ---------------------------------------------------------------------------
  // P1-11: Drag Alignment & Equal-Spacing Snap Guides
  // ---------------------------------------------------------------------------
  function ensureGuidesLayer() {
    if (_guidesLayerEl) return _guidesLayerEl;
    if (typeof document === 'undefined') return null;
    const world = document.getElementById('world');
    if (!world) return null;
    const layer = document.createElement('div');
    layer.id = 'alignGuidesLayer';
    layer.className = 'rn-guides-layer';
    layer.setAttribute('aria-hidden', 'true');
    world.appendChild(layer);
    _guidesLayerEl = layer;
    return layer;
  }

  function computeAlignGuidesData(movedIds, allNodes) {
    const movedSet = new Set((movedIds || []).map(String));
    const nodes = Array.isArray(allNodes) ? allNodes : (typeof state !== 'undefined' ? state.nodes : []);
    const moving = nodes.filter((n) => n && movedSet.has(String(n.id)));
    const others = nodes.filter((n) => n && !movedSet.has(String(n.id)));
    if (moving.length === 0 || others.length === 0) {
      return { dx: 0, dy: 0, lines: [], spacings: [] };
    }
    const primary = moving[0];
    const pSize = getNodeSize(primary);
    const pLeft = primary.x;
    const pRight = primary.x + pSize.w;
    const pCx = primary.x + pSize.w / 2;
    const pTop = primary.y;
    const pBottom = primary.y + pSize.h;
    const pCy = primary.y + pSize.h / 2;

    let bestDx = null;
    let bestDy = null;
    const lines = [];

    others.forEach((o) => {
      const os = getNodeSize(o);
      const xPairs = [
        [pLeft, o.x, o.x],
        [pRight, o.x + os.w, o.x + os.w],
        [pCx, o.x + os.w / 2, o.x + os.w / 2],
        [pLeft, o.x + os.w, o.x + os.w],
        [pRight, o.x, o.x],
      ];
      xPairs.forEach(([pv, ov, lineX]) => {
        const diff = ov - pv;
        if (Math.abs(diff) <= SNAP_TOLERANCE_PX && (bestDx === null || Math.abs(diff) < Math.abs(bestDx.diff))) {
          bestDx = { diff, x: lineX, y1: Math.min(pTop, o.y) - 40, y2: Math.max(pBottom, o.y + os.h) + 40 };
        }
      });
      const yPairs = [
        [pTop, o.y, o.y],
        [pBottom, o.y + os.h, o.y + os.h],
        [pCy, o.y + os.h / 2, o.y + os.h / 2],
        [pTop, o.y + os.h, o.y + os.h],
        [pBottom, o.y, o.y],
      ];
      yPairs.forEach(([pv, ov, lineY]) => {
        const diff = ov - pv;
        if (Math.abs(diff) <= SNAP_TOLERANCE_PX && (bestDy === null || Math.abs(diff) < Math.abs(bestDy.diff))) {
          bestDy = { diff, y: lineY, x1: Math.min(pLeft, o.x) - 40, x2: Math.max(pRight, o.x + os.w) + 40 };
        }
      });
    });

    if (bestDx) lines.push({ orientation: 'v', pos: bestDx.x, start: bestDx.y1, end: bestDx.y2 });
    if (bestDy) lines.push({ orientation: 'h', pos: bestDy.y, start: bestDy.x1, end: bestDy.x2 });

    // Equal spacing detection (horizontal row with overlapping Y bands)
    const spacings = [];
    const snappedLeft = pLeft + (bestDx ? bestDx.diff : 0);
    const snappedRight = snappedLeft + pSize.w;
    const sameRow = others
      .filter((o) => {
        const os = getNodeSize(o);
        return !(o.y + os.h < pTop || o.y > pBottom);
      })
      .map((o) => ({ node: o, size: getNodeSize(o) }))
      .sort((a, b) => a.node.x - b.node.x);

    for (let i = 0; i < sameRow.length - 1; i += 1) {
      const left = sameRow[i];
      const right = sameRow[i + 1];
      const gap = right.node.x - (left.node.x + left.size.w);
      if (gap <= 12) continue;
      // Moving node placed immediately to the right of `right`
      const gapAfter = snappedLeft - (right.node.x + right.size.w);
      if (Math.abs(gapAfter - gap) <= EQUAL_GAP_TOLERANCE_PX) {
        spacings.push({ axis: 'h', y: pCy, x1: left.node.x + left.size.w, x2: right.node.x, gap: Math.round(gap) });
        spacings.push({ axis: 'h', y: pCy, x1: right.node.x + right.size.w, x2: snappedLeft, gap: Math.round(gapAfter) });
      }
      // Moving node placed immediately to the left of `left`
      const gapBefore = left.node.x - snappedRight;
      if (Math.abs(gapBefore - gap) <= EQUAL_GAP_TOLERANCE_PX) {
        spacings.push({ axis: 'h', y: pCy, x1: snappedRight, x2: left.node.x, gap: Math.round(gapBefore) });
        spacings.push({ axis: 'h', y: pCy, x1: left.node.x + left.size.w, x2: right.node.x, gap: Math.round(gap) });
      }
    }

    // Equal spacing detection (vertical column with overlapping X bands)
    const snappedTop = pTop + (bestDy ? bestDy.diff : 0);
    const snappedBottom = snappedTop + pSize.h;
    const sameCol = others
      .filter((o) => {
        const os = getNodeSize(o);
        return !(o.x + os.w < pLeft || o.x > pRight);
      })
      .map((o) => ({ node: o, size: getNodeSize(o) }))
      .sort((a, b) => a.node.y - b.node.y);

    for (let i = 0; i < sameCol.length - 1; i += 1) {
      const top = sameCol[i];
      const bot = sameCol[i + 1];
      const vGap = bot.node.y - (top.node.y + top.size.h);
      if (vGap <= 12) continue;
      const gapBelow = snappedTop - (bot.node.y + bot.size.h);
      if (Math.abs(gapBelow - vGap) <= EQUAL_GAP_TOLERANCE_PX) {
        spacings.push({ axis: 'v', x: pCx, y1: top.node.y + top.size.h, y2: bot.node.y, gap: Math.round(vGap) });
        spacings.push({ axis: 'v', x: pCx, y1: bot.node.y + bot.size.h, y2: snappedTop, gap: Math.round(gapBelow) });
      }
      const gapAbove = top.node.y - snappedBottom;
      if (Math.abs(gapAbove - vGap) <= EQUAL_GAP_TOLERANCE_PX) {
        spacings.push({ axis: 'v', x: pCx, y1: snappedBottom, y2: top.node.y, gap: Math.round(gapAbove) });
        spacings.push({ axis: 'v', x: pCx, y1: top.node.y + top.size.h, y2: bot.node.y, gap: Math.round(vGap) });
      }
    }

    return {
      dx: bestDx ? bestDx.diff : 0,
      dy: bestDy ? bestDy.diff : 0,
      lines,
      spacings,
    };
  }

  function computeAndRenderAlignGuides(movedIds) {
    const res = computeAlignGuidesData(movedIds);
    const layer = ensureGuidesLayer();
    if (!layer) return res;
    if (res.lines.length === 0 && res.spacings.length === 0) {
      layer.innerHTML = '';
      return res;
    }
    const lineHtml = res.lines.map((l) => l.orientation === 'v'
      ? `<div class="rn-guide-line rn-guide-v" style="left:${l.pos}px;top:${l.start}px;height:${Math.max(40, l.end - l.start)}px;"></div>`
      : `<div class="rn-guide-line rn-guide-h" style="top:${l.pos}px;left:${l.start}px;width:${Math.max(40, l.end - l.start)}px;"></div>`
    ).join('');
    const spaceHtml = res.spacings.map((s) => (s.axis === 'v'
      ? `<div class="rn-spacing-badge" style="left:${Math.round(s.x - 20)}px;top:${Math.round((s.y1 + s.y2) / 2 - 10)}px;">↕ ${s.gap}px</div>`
      : `<div class="rn-spacing-badge" style="left:${Math.round((s.x1 + s.x2) / 2)}px;top:${Math.round(s.y - 12)}px;">↔ ${s.gap}px</div>`
    )).join('');
    layer.innerHTML = lineHtml + spaceHtml;
    return res;
  }

  function clearAlignGuides() {
    if (_guidesLayerEl) _guidesLayerEl.innerHTML = '';
  }

  // ---------------------------------------------------------------------------
  // Init Event Listeners
  // ---------------------------------------------------------------------------
  function initCanvasUx() {
    if (_initialized || typeof document === 'undefined') return;
    _initialized = true;
    const vp = document.getElementById('viewport');
    if (vp) {
      vp.addEventListener('contextmenu', (e) => {
        if (e.target && e.target.closest && e.target.closest('input, textarea, select')) return;
        e.preventDefault();
        openContextMenu(e.clientX, e.clientY, e.target);
      });
    }
    document.addEventListener('click', (e) => {
      if (_contextMenuEl && !_contextMenuEl.contains(e.target)) { _contextMenuEl.remove(); _contextMenuEl = null; }
      if (_edgePopoverEl && !_edgePopoverEl.contains(e.target)) { _edgePopoverEl.remove(); _edgePopoverEl = null; }
      if (_wireMenuEl && !_wireMenuEl.contains(e.target)) { _wireMenuEl.remove(); _wireMenuEl = null; }
      setTimeout(syncFloatingSelectionToolbar, 0);
    });
    // P1-10: Capture-phase IME guard for modals/dialogs so Enter/shortcuts do not fire during IME composition
    document.addEventListener('keydown', (e) => {
      if (!isImeEvent(e)) return;
      const t = e.target;
      if (t && t.closest && t.closest('.modal-backdrop, .rn-search-modal, [role="dialog"], .mob-action-sheet, .queue-drawer')) {
        if (e.key === 'Enter' || e.key === 'Escape' || e.key === ' ' || e.code === 'Space') {
          e.stopPropagation();
        }
      }
    }, true);
    ensureFloatingSelectionToolbar();
    syncFloatingSelectionToolbar();
  }

  global.closeCanvasOverlays = closeCanvasOverlays;
  global.copySelectedNodesToClipboard = copySelectedNodesToClipboard;
  global.pasteNodesFromClipboard = pasteNodesFromClipboard;
  global.hasClipboardNodes = hasClipboardNodes;
  global.highlightCompatiblePorts = highlightCompatiblePorts;
  global.clearPortCompatibilityHighlights = clearPortCompatibilityHighlights;
  global.openWireCreateNodeMenu = openWireCreateNodeMenu;
  global.createCompatibleNodeAndConnect = createCompatibleNodeAndConnect;
  global.showEdgeDisconnectButton = showEdgeDisconnectButton;
  global.openContextMenu = openContextMenu;
  global.syncFloatingSelectionToolbar = syncFloatingSelectionToolbar;
  global.openNodeSearchModal = openNodeSearchModal;
  global.computeAlignGuidesData = computeAlignGuidesData;
  global.computeAndRenderAlignGuides = computeAndRenderAlignGuides;
  global.clearAlignGuides = clearAlignGuides;

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initCanvasUx);
    } else {
      initCanvasUx();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
