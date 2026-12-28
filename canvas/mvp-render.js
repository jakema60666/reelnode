/* ReelNode MVP - mvp-render.js */
'use strict';

// ===== P0-2: Focus / IME Draft Guard & Partial Node Patch =====
const CANVAS_DRAG_GUARD_SELECTOR = '.nodrag, textarea, input, select, [contenteditable="true"], .shot-table-wrap, .ref-thumb-grid';
const CANVAS_WHEEL_GUARD_SELECTOR = '.nowheel, textarea, input, select, [contenteditable="true"], .shot-table-wrap, .ref-thumb-grid';

function createEditingState() {
  return {
    nodeId: null,
    fieldKey: null,
    composing: false,
    selectionStart: null,
    selectionEnd: null,
    selectionDirection: 'none',
    draftValue: '',
    isFocused: false,
    isContentEditable: false,
    updatedAt: 0,
  };
}

const activeEditing = createEditingState();
let _isRestoringFocus = false;
let _deferredFullRender = false;
let _deferredRenderTimer = null;
const _boundFocusLayers = typeof WeakSet === 'function' ? new WeakSet() : null;

function clampSelectionRange(value, start, end) {
  const len = String(value == null ? '' : value).length;
  const rawStart = typeof start === 'number' && Number.isFinite(start) ? Math.floor(start) : len;
  const s = Math.max(0, Math.min(len, rawStart));
  const rawEnd = typeof end === 'number' && Number.isFinite(end) ? Math.floor(end) : s;
  const e = Math.max(s, Math.min(len, rawEnd));
  return { selectionStart: s, selectionEnd: e };
}

function captureEditingSnapshot(prevState, eventType, payload) {
  const prev = prevState && typeof prevState === 'object' ? prevState : createEditingState();
  const p = payload && typeof payload === 'object' ? payload : {};
  const now = typeof p.updatedAt === 'number' ? p.updatedAt : Date.now();

  if (eventType === 'focus') {
    if (!p.nodeId || !p.fieldKey) return { ...prev };
    const sameField = prev.nodeId === p.nodeId && prev.fieldKey === p.fieldKey;
    return {
      nodeId: String(p.nodeId),
      fieldKey: String(p.fieldKey),
      composing: sameField ? Boolean(prev.composing) : Boolean(p.composing),
      selectionStart: typeof p.selectionStart === 'number' ? p.selectionStart : null,
      selectionEnd: typeof p.selectionEnd === 'number' ? p.selectionEnd : null,
      selectionDirection: p.selectionDirection || 'none',
      draftValue: p.draftValue == null ? '' : String(p.draftValue),
      isFocused: true,
      isContentEditable: Boolean(p.isContentEditable),
      updatedAt: now,
    };
  }

  if (eventType === 'compositionstart') {
    const nodeId = p.nodeId || prev.nodeId;
    const fieldKey = p.fieldKey || prev.fieldKey;
    if (!nodeId || !fieldKey) return { ...prev };
    return {
      nodeId: String(nodeId),
      fieldKey: String(fieldKey),
      composing: true,
      selectionStart: typeof p.selectionStart === 'number' ? p.selectionStart : prev.selectionStart,
      selectionEnd: typeof p.selectionEnd === 'number' ? p.selectionEnd : prev.selectionEnd,
      selectionDirection: p.selectionDirection || prev.selectionDirection || 'none',
      draftValue: p.draftValue == null ? prev.draftValue : String(p.draftValue),
      isFocused: true,
      isContentEditable: p.isContentEditable !== undefined ? Boolean(p.isContentEditable) : Boolean(prev.isContentEditable),
      updatedAt: now,
    };
  }

  if (eventType === 'input') {
    const nodeId = p.nodeId || prev.nodeId;
    const fieldKey = p.fieldKey || prev.fieldKey;
    if (!nodeId || !fieldKey) return { ...prev };
    const sameField = prev.nodeId === nodeId && prev.fieldKey === fieldKey;
    return {
      nodeId: String(nodeId),
      fieldKey: String(fieldKey),
      composing: typeof p.composing === 'boolean' ? p.composing : (sameField ? Boolean(prev.composing) : false),
      selectionStart: typeof p.selectionStart === 'number' ? p.selectionStart : (sameField ? prev.selectionStart : null),
      selectionEnd: typeof p.selectionEnd === 'number' ? p.selectionEnd : (sameField ? prev.selectionEnd : null),
      selectionDirection: p.selectionDirection || (sameField ? prev.selectionDirection : 'none') || 'none',
      draftValue: p.draftValue == null ? '' : String(p.draftValue),
      isFocused: sameField ? Boolean(prev.isFocused || p.isFocused !== false) : true,
      isContentEditable: p.isContentEditable !== undefined ? Boolean(p.isContentEditable) : (sameField ? Boolean(prev.isContentEditable) : false),
      updatedAt: now,
    };
  }

  if (eventType === 'compositionend') {
    const nodeId = p.nodeId || prev.nodeId;
    const fieldKey = p.fieldKey || prev.fieldKey;
    if (!nodeId || !fieldKey) return { ...prev };
    return {
      nodeId: String(nodeId),
      fieldKey: String(fieldKey),
      composing: false,
      selectionStart: typeof p.selectionStart === 'number' ? p.selectionStart : prev.selectionStart,
      selectionEnd: typeof p.selectionEnd === 'number' ? p.selectionEnd : prev.selectionEnd,
      selectionDirection: p.selectionDirection || prev.selectionDirection || 'none',
      draftValue: p.draftValue == null ? prev.draftValue : String(p.draftValue),
      isFocused: p.isFocused !== undefined ? Boolean(p.isFocused) : Boolean(prev.isFocused),
      isContentEditable: p.isContentEditable !== undefined ? Boolean(p.isContentEditable) : Boolean(prev.isContentEditable),
      updatedAt: now,
    };
  }

  if (eventType === 'blur') {
    if (p.nodeId && p.fieldKey && prev.nodeId && prev.fieldKey) {
      if (prev.nodeId !== String(p.nodeId) || prev.fieldKey !== String(p.fieldKey)) {
        return { ...prev };
      }
    }
    return createEditingState();
  }

  return { ...prev };
}

function setActiveEditing(next) {
  Object.assign(activeEditing, createEditingState(), next || {});
  return activeEditing;
}

function isActiveEditingComposing() {
  return Boolean(activeEditing.isFocused && activeEditing.composing && activeEditing.nodeId && activeEditing.fieldKey);
}

function shouldDeferFullRender(editingState, options) {
  if (options && options.force === true) return false;
  return Boolean(
    editingState
    && editingState.isFocused
    && editingState.composing
    && editingState.nodeId
    && editingState.fieldKey
  );
}

function decideRenderFocusAction(editingState, nodeIdsInRender) {
  const empty = {
    mode: 'none',
    preserveDraft: false,
    restoreFocus: false,
    restoreSelection: false,
    nodeId: null,
    fieldKey: null,
    draftValue: '',
    selectionStart: null,
    selectionEnd: null,
    selectionDirection: 'none',
    isContentEditable: false,
  };
  if (!editingState || !editingState.isFocused || !editingState.nodeId || !editingState.fieldKey) {
    return empty;
  }
  const ids = Array.isArray(nodeIdsInRender) ? nodeIdsInRender : [];
  if (!ids.includes(editingState.nodeId)) {
    return empty;
  }
  const base = {
    nodeId: String(editingState.nodeId),
    fieldKey: String(editingState.fieldKey),
    draftValue: editingState.draftValue == null ? '' : String(editingState.draftValue),
    selectionStart: typeof editingState.selectionStart === 'number' ? editingState.selectionStart : null,
    selectionEnd: typeof editingState.selectionEnd === 'number' ? editingState.selectionEnd : null,
    selectionDirection: editingState.selectionDirection || 'none',
    isContentEditable: Boolean(editingState.isContentEditable),
  };
  if (editingState.composing) {
    return {
      ...base,
      mode: 'defer_composing',
      preserveDraft: true,
      restoreFocus: true,
      restoreSelection: true,
    };
  }
  return {
    ...base,
    mode: 'restore_focus',
    preserveDraft: true,
    restoreFocus: true,
    restoreSelection: true,
  };
}

function resolveFieldValueAfterRender(modelValue, editingState, nodeId, fieldKey) {
  if (
    editingState
    && editingState.isFocused
    && editingState.nodeId === nodeId
    && editingState.fieldKey === fieldKey
  ) {
    return {
      value: editingState.draftValue == null ? '' : String(editingState.draftValue),
      preservedDraft: true,
      composing: Boolean(editingState.composing),
    };
  }
  return {
    value: modelValue == null ? '' : String(modelValue),
    preservedDraft: false,
    composing: false,
  };
}

function shouldGuardCanvasDrag(target) {
  if (!target || typeof target.closest !== 'function') return false;
  return Boolean(target.closest(CANVAS_DRAG_GUARD_SELECTOR));
}

function shouldGuardCanvasWheel(target) {
  if (!target || typeof target.closest !== 'function') return false;
  if (target.closest(CANVAS_WHEEL_GUARD_SELECTOR)) return true;
  let cur = target;
  while (cur && cur.nodeType === 1) {
    if (cur.classList && cur.classList.contains('node')) break;
    if (
      typeof cur.scrollHeight === 'number'
      && typeof cur.clientHeight === 'number'
      && cur.scrollHeight > cur.clientHeight + 1
      && typeof window !== 'undefined'
      && typeof window.getComputedStyle === 'function'
    ) {
      const oy = window.getComputedStyle(cur).overflowY;
      if (oy === 'auto' || oy === 'scroll') return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

function isEditableNodeField(el) {
  if (!el || !el.tagName) return false;
  const tag = String(el.tagName).toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const t = String(el.type || 'text').toLowerCase();
    return t !== 'file' && t !== 'checkbox' && t !== 'radio' && t !== 'button' && t !== 'submit' && t !== 'reset' && t !== 'range';
  }
  return Boolean(el.isContentEditable || (typeof el.getAttribute === 'function' && el.getAttribute('contenteditable') === 'true'));
}

function readFieldSelection(el) {
  if (!el) return { selectionStart: null, selectionEnd: null, selectionDirection: 'none' };
  const tag = String(el.tagName || '').toUpperCase();
  const type = String(el.type || 'text').toLowerCase();
  const canSelect = tag === 'TEXTAREA' || (tag === 'INPUT' && ['text', 'search', 'url', 'tel', 'password'].includes(type));
  if (!canSelect) return { selectionStart: null, selectionEnd: null, selectionDirection: 'none' };
  try {
    return {
      selectionStart: typeof el.selectionStart === 'number' ? el.selectionStart : null,
      selectionEnd: typeof el.selectionEnd === 'number' ? el.selectionEnd : null,
      selectionDirection: el.selectionDirection || 'none',
    };
  } catch {
    return { selectionStart: null, selectionEnd: null, selectionDirection: 'none' };
  }
}

function readFieldValue(el) {
  if (!el) return '';
  if (el.isContentEditable || (typeof el.getAttribute === 'function' && el.getAttribute('contenteditable') === 'true')) {
    return el.textContent == null ? '' : String(el.textContent);
  }
  return el.value == null ? '' : String(el.value);
}

function resolveNodeFieldKey(el, nodeEl) {
  if (!el || !el.tagName) return null;
  if (el.dataset && el.dataset.fieldKey) return String(el.dataset.fieldKey);
  if (el.classList && el.classList.contains('node-title-input')) return 'title';
  if (el.dataset && el.dataset.k) {
    const tr = typeof el.closest === 'function' ? el.closest('tr') : null;
    if (tr && tr.parentNode && tr.parentNode.children) {
      const rowIdx = Array.prototype.indexOf.call(tr.parentNode.children, tr);
      if (rowIdx >= 0) return `shot:${rowIdx}:${el.dataset.k}`;
    }
    return `k:${el.dataset.k}`;
  }
  if (el.id) return `id:${el.id}`;
  if (el.name) return `name:${el.name}`;
  const tag = String(el.tagName).toLowerCase();
  if (nodeEl && typeof nodeEl.querySelectorAll === 'function') {
    const peers = nodeEl.querySelectorAll(tag);
    const idx = Array.prototype.indexOf.call(peers, el);
    if (idx >= 0) return `${tag}:${idx}`;
  }
  return tag;
}

function findNodeFieldElement(nodeEl, fieldKey) {
  if (!nodeEl || !fieldKey || typeof nodeEl.querySelectorAll !== 'function') return null;
  if (fieldKey === 'title' && typeof nodeEl.querySelector === 'function') {
    return nodeEl.querySelector('.node-title-input');
  }
  const fields = Array.from(nodeEl.querySelectorAll('input, textarea, select, [contenteditable="true"]'));
  for (const el of fields) {
    if (el.dataset && el.dataset.fieldKey === fieldKey) return el;
  }
  if (fieldKey.startsWith('shot:')) {
    const parts = fieldKey.split(':');
    const rowIdx = Number(parts[1]);
    const k = parts.slice(2).join(':');
    if (Number.isInteger(rowIdx) && rowIdx >= 0 && typeof nodeEl.querySelectorAll === 'function') {
      const rows = nodeEl.querySelectorAll('tbody tr');
      const row = rows[rowIdx];
      if (row && typeof row.querySelectorAll === 'function') {
        for (const el of row.querySelectorAll('[data-k]')) {
          if (el.dataset && el.dataset.k === k) return el;
        }
      }
    }
    return null;
  }
  if (fieldKey.startsWith('k:')) {
    const k = fieldKey.slice(2);
    for (const el of fields) {
      if (el.dataset && el.dataset.k === k) return el;
    }
    return null;
  }
  if (fieldKey.startsWith('id:')) {
    const id = fieldKey.slice(3);
    return fields.find(el => el.id === id) || null;
  }
  if (fieldKey.startsWith('name:')) {
    const name = fieldKey.slice(5);
    return fields.find(el => el.name === name) || null;
  }
  const m = /^([a-z]+):(\d+)$/.exec(fieldKey);
  if (m) {
    const peers = nodeEl.querySelectorAll(m[1]);
    return peers[Number(m[2])] || null;
  }
  return null;
}

function applyNodeInputGuards(nodeEl) {
  if (!nodeEl || typeof nodeEl.querySelectorAll !== 'function') return;
  const targets = nodeEl.querySelectorAll('textarea, input, select, [contenteditable="true"], .shot-table-wrap, .ref-thumb-grid');
  targets.forEach(t => {
    if (!t || !t.classList) return;
    t.classList.add('nodrag');
    t.classList.add('nowheel');
  });
}

function scheduleDeferredFullRender() {
  if (!_deferredFullRender || _deferredRenderTimer) return;
  _deferredRenderTimer = setTimeout(() => {
    _deferredRenderTimer = null;
    if (!_deferredFullRender) return;
    if (shouldDeferFullRender(activeEditing, null)) return;
    _deferredFullRender = false;
    renderNodes();
  }, 0);
}

function getEventNodeContext(target) {
  if (!target || typeof target.closest !== 'function' || !isEditableNodeField(target)) return null;
  const nodeEl = target.closest('.node');
  if (!nodeEl || !nodeEl.id || !nodeEl.id.startsWith('node-')) return null;
  const nodeId = nodeEl.id.slice(5);
  const fieldKey = resolveNodeFieldKey(target, nodeEl);
  if (!nodeId || !fieldKey) return null;
  const sel = readFieldSelection(target);
  return {
    nodeId,
    fieldKey,
    selectionStart: sel.selectionStart,
    selectionEnd: sel.selectionEnd,
    selectionDirection: sel.selectionDirection,
    draftValue: readFieldValue(target),
    isContentEditable: Boolean(target.isContentEditable || (typeof target.getAttribute === 'function' && target.getAttribute('contenteditable') === 'true')),
  };
}

function bindNodesLayerFocusGuards(layer) {
  if (!layer || typeof layer.addEventListener !== 'function') return;
  if (_boundFocusLayers) {
    if (_boundFocusLayers.has(layer)) return;
    _boundFocusLayers.add(layer);
  } else if (layer._rnFocusGuardBound) {
    return;
  } else {
    layer._rnFocusGuardBound = true;
  }

  layer.addEventListener('focusin', (e) => {
    if (_isRestoringFocus) return;
    const ctx = getEventNodeContext(e.target);
    if (!ctx) return;
    setActiveEditing(captureEditingSnapshot(activeEditing, 'focus', ctx));
  });

  layer.addEventListener('compositionstart', (e) => {
    const ctx = getEventNodeContext(e.target);
    if (!ctx) return;
    setActiveEditing(captureEditingSnapshot(activeEditing, 'compositionstart', ctx));
  });

  layer.addEventListener('input', (e) => {
    if (_isRestoringFocus) return;
    const ctx = getEventNodeContext(e.target);
    if (!ctx) return;
    if (typeof e.isComposing === 'boolean') ctx.composing = e.isComposing;
    setActiveEditing(captureEditingSnapshot(activeEditing, 'input', ctx));
  });

  layer.addEventListener('compositionend', (e) => {
    const ctx = getEventNodeContext(e.target);
    if (ctx) {
      setActiveEditing(captureEditingSnapshot(activeEditing, 'compositionend', ctx));
    } else if (activeEditing.composing) {
      setActiveEditing(captureEditingSnapshot(activeEditing, 'compositionend', { isFocused: activeEditing.isFocused }));
    }
    if (_deferredFullRender) scheduleDeferredFullRender();
  });

  layer.addEventListener('focusout', (e) => {
    if (_isRestoringFocus) return;
    const ctx = getEventNodeContext(e.target);
    if (!ctx) return;
    setActiveEditing(captureEditingSnapshot(activeEditing, 'blur', ctx));
    if (_deferredFullRender) scheduleDeferredFullRender();
  });
}

function getAgentStatusMeta(node) {
  const status = (node && node.data && node.data.agentStatus) || '';
  if (!status) return null;
  const percent = Math.max(0, Math.min(100, Number((node.data && node.data.agentPercent) || 0)));
  const message = (node && node.data && node.data.agentMessage) || '';
  const badgeLabel = status === 'pending'
    ? '待领取'
    : (status === 'claimed' || status === 'in_progress')
      ? `Muse 生成中 · ${percent}%`
      : status === 'awaiting_review'
        ? '待审片'
        : '已入轨';
  return { status, percent, message, badgeLabel };
}

function buildStaleBannerEl(node) {
  const staleBar = document.createElement('div');
  staleBar.className = 'stale-banner node-stale-bar';
  staleBar.innerHTML = `<span><span class="stale-badge">STALE</span> 上游参考已更新</span><button class="node-icon-btn nodrag" title="清除 STALE" style="width:auto;padding:0 4px;font-size:10px;">忽略</button>`;
  staleBar.querySelector('button').addEventListener('click', (e) => {
    e.stopPropagation();
    if (typeof clearNodeStaleFlag === 'function') clearNodeStaleFlag(node.id);
  });
  return staleBar;
}

function buildRefSlotBarEl(node) {
  if (!(node.type === 'script' || node.type === 'image' || node.type === 'video')) return null;
  const orderedRefs = typeof resolveOrderedReferencesForNode === 'function'
    ? resolveOrderedReferencesForNode(node.id)
    : (typeof collectReferenceSlotsForNode === 'function' ? collectReferenceSlotsForNode(node.id).map((rs, i) => Object.assign({ tag: '[图' + (i + 1) + ']', kindLabel: '', description: rs.title }, rs)) : []);
  if (!orderedRefs || orderedRefs.length === 0) return null;
  const slotBar = document.createElement('div');
  slotBar.className = 'ref-slot-bar';
  slotBar.innerHTML = orderedRefs.map(rs => `<span class="ref-slot-tag ${rs.type === 'scene_card' ? 'scene' : ''}" data-ref-tag="${escapeAttr(rs.tag || '')}" title="${escapeAttr((rs.title || '') + (rs.description ? '：' + rs.description : ''))}"><strong>${escapeHtml(rs.tag || '')}</strong> ${escapeHtml(rs.kindLabel ? rs.kindLabel + ' ' : '')}${escapeHtml(rs.slot)}</span>`).join('');
  return slotBar;
}

function buildAgentStatusBarEl(meta) {
  const statusBar = document.createElement('div');
  statusBar.className = 'agent-status-bar';
  statusBar.innerHTML = `
    <div class="agent-status-row">
      <span class="agent-badge ${escapeHtml(meta.status)}">${escapeHtml(meta.badgeLabel)}</span>
      <span class="agent-status-msg" style="color:#94a3b8;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(meta.message)}</span>
    </div>
    <div class="agent-progress-track"><div class="agent-progress-fill ${escapeHtml(meta.status)}" style="width:${meta.percent}%"></div></div>
  `;
  return statusBar;
}

function updateNodePatch(nodeId, opts) {
  const node = state.nodes.find(x => x.id === nodeId);
  const el = document.getElementById(`node-${nodeId}`);
  if (!node || !el) return false;

  const meta = NODE_META[node.type];
  el.style.left = `${node.x}px`;
  el.style.top = `${node.y}px`;
  if (meta) el.style.width = `${meta.width}px`;
  el.classList.toggle('selected', selectedIds.has(node.id));

  // Header title & badge (skip overwriting title while inline rename input is active)
  const header = el.querySelector('.node-header');
  if (header) {
    if (!header.querySelector('.node-title-input')) {
      const titleEl = header.querySelector('.node-title');
      if (titleEl && titleEl.textContent !== node.title) titleEl.textContent = node.title;
    }
    const badgeEl = header.querySelector('.node-badge');
    if (badgeEl && meta && badgeEl.textContent !== meta.label) badgeEl.textContent = meta.label;
  }

  // STALE visual state & banner
  const isStale = Boolean(node.data && node.data.stale);
  el.classList.toggle('node-stale', isStale);
  if (isStale) el.dataset.stale = 'true';
  else delete el.dataset.stale;

  const bodyEl = el.querySelector('.node-body');
  const existingStale = el.querySelector('.node-stale-bar');
  if (isStale && !existingStale) {
    const staleBar = buildStaleBannerEl(node);
    if (header && header.nextSibling) el.insertBefore(staleBar, header.nextSibling);
    else if (bodyEl) el.insertBefore(staleBar, bodyEl);
    else el.appendChild(staleBar);
  } else if (!isStale && existingStale) {
    existingStale.remove();
  }

  // Optional reference slot bar refresh (does not touch .node-body inputs)
  if (!(opts && opts.skipRefs) && (node.type === 'script' || node.type === 'image' || node.type === 'video')) {
    const existingRefBar = el.querySelector('.ref-slot-bar');
    const nextRefBar = buildRefSlotBarEl(node);
    if (nextRefBar && existingRefBar) {
      existingRefBar.replaceWith(nextRefBar);
    } else if (nextRefBar && !existingRefBar) {
      const statusEl = el.querySelector('.agent-status-bar');
      const anchor = statusEl || bodyEl;
      if (anchor) el.insertBefore(nextRefBar, anchor);
      else el.appendChild(nextRefBar);
    } else if (!nextRefBar && existingRefBar) {
      existingRefBar.remove();
    }
  }

  // Agent status bar (progress, badge, message)
  const agentMeta = getAgentStatusMeta(node);
  const existingStatus = el.querySelector('.agent-status-bar');
  if (agentMeta) {
    if (existingStatus) {
      const badge = existingStatus.querySelector('.agent-badge');
      if (badge) {
        badge.className = `agent-badge ${agentMeta.status}`;
        badge.textContent = agentMeta.badgeLabel;
      }
      const msg = existingStatus.querySelector('.agent-status-msg');
      if (msg) msg.textContent = agentMeta.message;
      const fill = existingStatus.querySelector('.agent-progress-fill');
      if (fill) {
        fill.className = `agent-progress-fill ${agentMeta.status}`;
        fill.style.width = `${agentMeta.percent}%`;
      }
    } else {
      const nextStatus = buildAgentStatusBarEl(agentMeta);
      if (bodyEl) el.insertBefore(nextStatus, bodyEl);
      else el.appendChild(nextStatus);
    }
  } else if (existingStatus) {
    existingStatus.remove();
  }

  return true;
}

function restoreEditingFocus(decision, scrollSnap) {
  if (!decision || decision.mode !== 'restore_focus' || !decision.restoreFocus) return false;
  const nodeEl = document.getElementById(`node-${decision.nodeId}`);
  if (!nodeEl) {
    setActiveEditing(createEditingState());
    return false;
  }
  const fieldEl = findNodeFieldElement(nodeEl, decision.fieldKey);
  if (!fieldEl) {
    setActiveEditing(createEditingState());
    return false;
  }

  if (decision.preserveDraft) {
    if (decision.isContentEditable) {
      if (fieldEl.textContent !== decision.draftValue) fieldEl.textContent = decision.draftValue;
    } else if ('value' in fieldEl && fieldEl.value !== decision.draftValue) {
      fieldEl.value = decision.draftValue;
    }
  }

  if (typeof fieldEl.focus === 'function') {
    try { fieldEl.focus({ preventScroll: true }); }
    catch { fieldEl.focus(); }
  }

  if (decision.restoreSelection && !decision.isContentEditable && typeof fieldEl.setSelectionRange === 'function') {
    const tag = String(fieldEl.tagName || '').toUpperCase();
    const type = String(fieldEl.type || 'text').toLowerCase();
    if (tag === 'TEXTAREA' || (tag === 'INPUT' && ['text', 'search', 'url', 'tel', 'password'].includes(type))) {
      const clamped = clampSelectionRange(readFieldValue(fieldEl), decision.selectionStart, decision.selectionEnd);
      try {
        fieldEl.setSelectionRange(clamped.selectionStart, clamped.selectionEnd, decision.selectionDirection || 'none');
      } catch { /* ignore unsupported input types */ }
    }
  }

  if (scrollSnap) {
    if (typeof scrollSnap.scrollTop === 'number') fieldEl.scrollTop = scrollSnap.scrollTop;
    if (typeof scrollSnap.scrollLeft === 'number') fieldEl.scrollLeft = scrollSnap.scrollLeft;
  }

  return true;
}

function applyViewport() {
  const world = document.getElementById('world');
  world.style.transform = `translate(${state.viewport.x}px, ${state.viewport.y}px) scale(${state.viewport.zoom})`;
  const grid = document.getElementById('gridLayer');
  const step = 24 * state.viewport.zoom;
  grid.style.backgroundSize = `${step}px ${step}px`;
  grid.style.backgroundPosition = `${state.viewport.x % step}px ${state.viewport.y % step}px`;
  document.getElementById('zoomLabel').textContent = `${Math.round(state.viewport.zoom * 100)}%`;
  renderMinimap();
}

function screenToWorld(cx, cy) {
  const rect = document.getElementById('viewport').getBoundingClientRect();
  return {
    x: (cx - rect.left - state.viewport.x) / state.viewport.zoom,
    y: (cy - rect.top - state.viewport.y) / state.viewport.zoom,
  };
}

// Render All
function renderAll() {
  if (typeof renderSwimlanes === 'function') renderSwimlanes();
  renderGroups();
  renderNodes();
  renderEdges();
  renderTimeline();
  renderMinimap();
  document.getElementById('statsLabel').textContent = `${state.nodes.length} 节点 · ${state.edges.length} 连线`;
  const es = document.getElementById('emptyState');
  if (es) es.classList.toggle('visible', state.nodes.length === 0);
  computeProjectCost();
  renderInspector();
}

function renderGroups() {
  const layer = document.getElementById('groupsLayer');
  layer.innerHTML = '';
  state.groups.forEach(g => {
    const members = g.nodeIds.map(id => state.nodes.find(n => n.id === id)).filter(Boolean);
    if (members.length === 0) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    members.forEach(n => {
      const el = document.getElementById(`node-${n.id}`);
      const w = el ? el.offsetWidth : NODE_META[n.type].width;
      const h = el ? el.offsetHeight : 180;
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + w);
      maxY = Math.max(maxY, n.y + h);
    });
    const pad = 18;
    const box = document.createElement('div');
    box.className = 'group-frame';
    box.style.left = `${minX - pad}px`;
    box.style.top = `${minY - pad}px`;
    box.style.width = `${(maxX - minX) + pad * 2}px`;
    box.style.height = `${(maxY - minY) + pad * 2}px`;

    const lbl = document.createElement('div');
    lbl.className = 'group-label';
    lbl.innerHTML = `<span>${escapeHtml(g.label)}</span><button title="解散编组">✕</button>`;
    lbl.querySelector('button').addEventListener('click', (e) => {
      e.stopPropagation();
      pushHistory();
      state.groups = state.groups.filter(x => x.id !== g.id);
      renderGroups();
      toast('已解散编组');
    });
    box.appendChild(lbl);
    layer.appendChild(box);
  });
}

function getPortPosition(nodeId, side) {
  const n = state.nodes.find(x => x.id === nodeId);
  if (!n) return { x: 0, y: 0 };
  const el = document.getElementById(`node-${nodeId}`);
  const w = el ? el.offsetWidth : NODE_META[n.type].width;
  const h = el ? el.offsetHeight : 180;
  return { x: side === 'out' ? n.x + w : n.x, y: n.y + h / 2 };
}

function renderEdges() {
  const svg = document.getElementById('edgesLayer');
  svg.innerHTML = '';
  const ns = 'http://www.w3.org/2000/svg';
  const defs = document.createElementNS(ns, 'defs');
  const marker = document.createElementNS(ns, 'marker');
  marker.setAttribute('id', 'edge-arrow-end');
  marker.setAttribute('viewBox', '0 0 10 10');
  marker.setAttribute('refX', '8.5');
  marker.setAttribute('refY', '5');
  marker.setAttribute('markerWidth', '6');
  marker.setAttribute('markerHeight', '6');
  marker.setAttribute('orient', 'auto-start-reverse');
  const arrowPath = document.createElementNS(ns, 'path');
  arrowPath.setAttribute('d', 'M 1 2 L 8.5 5 L 1 8 z');
  arrowPath.setAttribute('fill', 'context-stroke');
  arrowPath.setAttribute('fill-opacity', '0.85');
  marker.appendChild(arrowPath);
  defs.appendChild(marker);
  svg.appendChild(defs);

  state.edges.forEach(e => {
    const p1 = getPortPosition(e.from, 'out');
    const p2 = getPortPosition(e.to, 'in');
    const fromNode = state.nodes.find(n => n.id === e.from);
    const color = fromNode ? NODE_META[fromNode.type].color : '#5b7cfa';
    const d = typeof buildBezierEdgePath === 'function'
      ? buildBezierEdgePath(p1, p2)
      : `M ${p1.x} ${p1.y} C ${p1.x + Math.max(64, Math.abs(p2.x - p1.x) * 0.5)} ${p1.y}, ${p2.x - Math.max(64, Math.abs(p2.x - p1.x) * 0.5)} ${p2.y}, ${p2.x} ${p2.y}`;

    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    path.setAttribute('stroke', color);
    path.setAttribute('marker-end', 'url(#edge-arrow-end)');
    path.setAttribute('class', 'edge-path edge-animated');
    path.setAttribute('title', '点击断开连线');
    path.addEventListener('click', (ev) => {
      ev.stopPropagation();
      pushHistory();
      state.edges = state.edges.filter(x => x.id !== e.id);
      renderEdges();
      syncTimelineFromGraph(true);
      toast('已断开连线');
    });
    svg.appendChild(path);
  });

  if (tempWire) {
    const p1 = getPortPosition(tempWire.fromId, 'out');
    const dx = Math.max(50, Math.abs(tempWire.x2 - p1.x) * 0.5);
    const d = `M ${p1.x} ${p1.y} C ${p1.x + dx} ${p1.y}, ${tempWire.x2 - dx} ${tempWire.y2}, ${tempWire.x2} ${tempWire.y2}`;
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    path.setAttribute('stroke', '#38bdf8');
    path.setAttribute('stroke-dasharray', '5 5');
    path.setAttribute('class', 'edge-path');
    svg.appendChild(path);
  }
}

function renderNodes(options) {
  const layer = document.getElementById('nodesLayer');
  if (!layer) return;
  bindNodesLayerFocusGuards(layer);

  // If the edited node was removed from state, clear stale editing snapshot
  const liveIds = state.nodes.map(n => n.id);
  if (options && options.force) {
    _deferredFullRender = false;
    setActiveEditing(createEditingState());
  } else if (activeEditing.nodeId && !liveIds.includes(activeEditing.nodeId)) {
    _deferredFullRender = false;
    setActiveEditing(createEditingState());
  }

  // Defer full innerHTML rebuild while IME composition is active on a mounted node
  if (shouldDeferFullRender(activeEditing, options) && document.getElementById(`node-${activeEditing.nodeId}`)) {
    _deferredFullRender = true;
    state.nodes.forEach(n => { updateNodePatch(n.id); });
    return;
  }

  const focusDecision = decideRenderFocusAction(activeEditing, liveIds);
  let scrollSnap = null;
  if (focusDecision.mode === 'restore_focus') {
    const prevNodeEl = document.getElementById(`node-${focusDecision.nodeId}`);
    const prevFieldEl = findNodeFieldElement(prevNodeEl, focusDecision.fieldKey);
    if (prevFieldEl) {
      scrollSnap = { scrollTop: prevFieldEl.scrollTop, scrollLeft: prevFieldEl.scrollLeft };
    }
  }

  _deferredFullRender = false;
  _isRestoringFocus = true;
  try {
    layer.innerHTML = '';

    state.nodes.forEach(node => {
      const meta = NODE_META[node.type];
      const el = document.createElement('div');
      const isStale = Boolean(node.data && node.data.stale);
      el.className = `node${selectedIds.has(node.id) ? ' selected' : ''}${isStale ? ' node-stale' : ''}`;
      if (isStale) el.dataset.stale = 'true';
      el.id = `node-${node.id}`;
      el.style.left = `${node.x}px`;
      el.style.top = `${node.y}px`;
      el.style.width = `${meta.width}px`;

      // Ports
      const portIn = document.createElement('div');
      portIn.className = 'port port-in';
      portIn.dataset.nodeId = node.id;
      portIn.dataset.side = 'in';
      portIn.title = '输入端口（拖入连线）';
      portIn.addEventListener('mouseup', (e) => {
        if (interaction && interaction.type === 'wire' && interaction.fromId !== node.id) {
          e.stopPropagation();
          connectNodes(interaction.fromId, node.id);
          interaction = null; tempWire = null; renderEdges();
        }
      });

      const portOut = document.createElement('div');
      portOut.className = 'port port-out';
      portOut.dataset.nodeId = node.id;
      portOut.dataset.side = 'out';
      portOut.title = '输出端口（拖出连线）';
      portOut.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        const pt = screenToWorld(e.clientX, e.clientY);
        interaction = { type: 'wire', fromId: node.id };
        tempWire = { fromId: node.id, x2: pt.x, y2: pt.y };
        renderEdges();
      });

      el.appendChild(portIn);
      el.appendChild(portOut);

      // Header
      const header = document.createElement('div');
      header.className = 'node-header';
      header.innerHTML = `
      <div class="node-title-wrap">
        <span class="node-type-bar" style="background:${meta.color}"></span>
        <span class="node-title">${escapeHtml(node.title)}</span>
      </div>
      <div class="node-actions">
        <span class="node-badge">${meta.label}</span>
        <button class="node-icon-btn del nodrag" title="删除节点">✕</button>
      </div>
    `;
      header.querySelector('.node-title').title = '双击重命名';
      header.querySelector('.node-title').addEventListener('dblclick', (e) => {
        e.stopPropagation();
        const span = e.currentTarget;
        const inp = document.createElement('input');
        inp.className = 'input node-title-input nodrag nowheel';
        inp.dataset.fieldKey = 'title';
        inp.value = node.title;
        inp.style.height = '22px'; inp.style.padding = '0 5px'; inp.style.fontSize = '11.5px';
        span.replaceWith(inp);
        inp.focus(); inp.select();
        let closed = false;
        const restoreSpan = () => {
          span.textContent = node.title;
          if (inp.parentNode) inp.replaceWith(span);
        };
        const finish = () => {
          if (closed) return;
          closed = true;
          const val = inp.value.trim();
          if (val && val !== node.title) { pushHistory(); node.title = val; }
          restoreSpan();
          if (!updateNodePatch(node.id)) renderNodes();
          renderTimeline();
        };
        inp.addEventListener('blur', finish);
        inp.addEventListener('keydown', (ev) => {
          if (ev.isComposing || ev.keyCode === 229) return;
          if (ev.key === 'Enter') finish();
          if (ev.key === 'Escape') {
            if (closed) return;
            closed = true;
            restoreSpan();
          }
        });
      });
      header.querySelector('.del').addEventListener('click', (e) => {
        e.stopPropagation();
        deleteNode(node.id);
      });
      header.addEventListener('mousedown', (e) => {
        if (e.target.closest('button') || shouldGuardCanvasDrag(e.target)) return;
        e.stopPropagation();
        if (e.shiftKey || e.metaKey || e.ctrlKey) {
          if (selectedIds.has(node.id)) selectedIds.delete(node.id);
          else selectedIds.add(node.id);
        } else if (!selectedIds.has(node.id)) {
          selectedIds = new Set([node.id]);
        }
        document.querySelectorAll('.node').forEach(dom => {
          dom.classList.toggle('selected', selectedIds.has(dom.id.replace('node-', '')));
        });
        const startPositions = {};
        selectedIds.forEach(id => {
          const n = state.nodes.find(x => x.id === id);
          if (n) startPositions[id] = { x: n.x, y: n.y };
        });
        interaction = { type: 'drag', startX: e.clientX, startY: e.clientY, startPositions, moved: false };
      });
      header.addEventListener('touchstart', (e) => {
        if (e.target.closest('button') || e.touches.length !== 1 || shouldGuardCanvasDrag(e.target)) return;
        e.stopPropagation();
        const t = e.touches[0];
        selectedIds = new Set([node.id]);
        document.querySelectorAll('.node').forEach(dom => {
          dom.classList.toggle('selected', selectedIds.has(dom.id.replace('node-', '')));
        });
        const startPositions = {};
        selectedIds.forEach(id => {
          const n = state.nodes.find(x => x.id === id);
          if (n) startPositions[id] = { x: n.x, y: n.y };
        });
        interaction = { type: 'drag', startX: t.clientX, startY: t.clientY, startPositions, moved: false, isTouch: true, tappedNodeId: node.id };
      }, { passive: true });
      el.appendChild(header);
      if (isStale) {
        el.appendChild(buildStaleBannerEl(node));
      }
      const slotBar = buildRefSlotBarEl(node);
      if (slotBar) el.appendChild(slotBar);
      const agentMeta = getAgentStatusMeta(node);
      if (agentMeta) {
        el.appendChild(buildAgentStatusBarEl(agentMeta));
      }

      // Body
      const body = document.createElement('div');
      body.className = 'node-body';
      body.addEventListener('touchend', (e) => {
        if (e.target.closest('button, input, select, textarea, label')) return;
        if (interaction && interaction.moved) return;
        selectedIds = new Set([node.id]);
        document.querySelectorAll('.node').forEach(dom => {
          dom.classList.toggle('selected', selectedIds.has(dom.id.replace('node-', '')));
        });
        renderInspector();
        if (typeof isMobileViewport === 'function' && isMobileViewport() && typeof openMobileInspectorDrawer === 'function') {
          openMobileInspectorDrawer();
        }
      }, { passive: true });
      body.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        if (!selectedIds.has(node.id)) {
          selectedIds = new Set([node.id]);
          document.querySelectorAll('.node').forEach(dom => {
            dom.classList.toggle('selected', selectedIds.has(dom.id.replace('node-', '')));
          });
          renderInspector();
        }
      });

      if (node.type === 'script') buildScriptBody(body, node);
      else if (node.type === 'text') buildTextBody(body, node);
      else if (node.type === 'image') buildImageBody(body, node);
      else if (node.type === 'video') buildVideoBody(body, node);
      else if (node.type === 'audio') buildAudioBody(body, node);
      else if (node.type === 'compose') buildComposeBody(body, node);
      else if (node.type === 'character_card' && typeof buildCharacterCardBody === 'function') buildCharacterCardBody(body, node);
      else if (node.type === 'scene_card' && typeof buildSceneCardBody === 'function') buildSceneCardBody(body, node);
      else if (node.type === 'turnaround_4' && typeof buildTurnaround4Body === 'function') buildTurnaround4Body(body, node);
      else if (node.type === 'anchor_grid' && typeof buildAnchorGridBody === 'function') buildAnchorGridBody(body, node);

      el.appendChild(body);
      applyNodeInputGuards(el);
      layer.appendChild(el);
    });

    restoreEditingFocus(focusDecision, scrollSnap);
  } finally {
    _isRestoringFocus = false;
  }

  // Ensure edges & groups align after DOM paints
  requestAnimationFrame(() => { renderEdges(); renderGroups(); });
}

function buildScriptBody(body, node) {
  const wrap = document.createElement('div');
  wrap.className = 'shot-table-wrap nodrag nowheel';
  const shots = node.data.shots || [];
  const tbl = document.createElement('table');
  tbl.className = 'shot-table';
  tbl.innerHTML = `<thead><tr>
    <th style="width:36px">镜号</th>
    <th style="width:76px">景别</th>
    <th style="width:62px">运镜</th>
    <th style="width:42px">时长</th>
    <th>画面提示词</th>
    <th>视频动作 / 对白音效</th>
    <th style="width:26px"></th>
  </tr></thead><tbody></tbody>`;
  const tbody = tbl.querySelector('tbody');

  shots.forEach((s, idx) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><input value="${escapeAttr(s.num)}" data-k="num"></td>
      <td><select data-k="size">${SHOT_SIZES.map(sz => `<option value="${sz}" ${s.size === sz ? 'selected' : ''}>${sz}</option>`).join('')}</select></td>
      <td><select data-k="move">${CAMERA_MOVES.map(m => `<option value="${m.id}" ${s.move === m.id ? 'selected' : ''}>${m.label}</option>`).join('')}</select></td>
      <td><input type="number" min="1" max="15" value="${s.duration}" data-k="duration"></td>
      <td><input value="${escapeAttr(s.imgPrompt)}" data-k="imgPrompt"></td>
      <td><input value="${escapeAttr(s.sfx || s.vidPrompt || '')}" data-k="sfx"></td>
      <td><button class="node-icon-btn del" title="删除镜头">×</button></td>
    `;
    tr.querySelectorAll('input, select').forEach(inp => {
      inp.addEventListener('change', () => {
        const k = inp.dataset.k;
        s[k] = k === 'duration' ? (Math.max(1, Number(inp.value) || 3)) : inp.value;
        saveLocal();
      });
    });
    tr.querySelector('.del').addEventListener('click', () => {
      pushHistory();
      node.data.shots.splice(idx, 1);
      renderNodes();
    });
    tbody.appendChild(tr);
  });
  wrap.appendChild(tbl);
  body.appendChild(wrap);

  const actions = document.createElement('div');
  actions.className = 'row';
  actions.style.justifyContent = 'space-between';
  const storyBar = document.createElement('div');
  storyBar.className = 'row';
  storyBar.innerHTML = `
    <input class="input nodrag nowheel" data-field-key="storyPrompt" placeholder="输入故事梗概，由 Gemini 生成结构化分镜..." value="${escapeAttr(node.data.storyPrompt || '')}">
    <button class="btn btn-sm" style="flex:0;white-space:nowrap;" data-act="ai-shots">${settings.geminiKey ? 'Gemini 分镜' : '演示扩写分镜'}</button>
  `;
  storyBar.querySelector('input').addEventListener('input', (e) => { node.data.storyPrompt = e.target.value; saveLocal(); });
  storyBar.querySelector('[data-act=ai-shots]').addEventListener('click', () => {
    const pText = (node.data.storyPrompt || '雨夜追击').trim();
    pushHistory();
    node.data.shots.push(
      { num: String(node.data.shots.length + 1).padStart(2, '0'), size: 'ECU', move: 'push', duration: 3, imgPrompt: `${pText} · 眼神特写与霓虹倒影`, vidPrompt: '慢推聚焦瞳孔', sfx: '心跳声渐强' }
    );
    renderNodes();
    toast(settings.geminiKey ? '已触发 Gemini 分镜生成（演示预览已追加镜头）' : '已根据梗概演示扩写 1 个分镜');
  });
  body.appendChild(storyBar);
  actions.innerHTML = `
    <button class="btn btn-sm" style="flex:0">+ 新增镜头</button>
    <button class="btn btn-sm btn-primary" style="flex:0">⚡ 一键生成分镜节点</button>
  `;
  actions.children[0].addEventListener('click', () => {
    pushHistory();
    const nextN = String(node.data.shots.length + 1).padStart(2, '0');
    node.data.shots.push({ num: nextN, size: 'MS', move: 'push', duration: 3, imgPrompt: '新镜头画面描述...', vidPrompt: '', sfx: '环境音' });
    renderNodes();
  });
  actions.children[1].addEventListener('click', () => spawnFromScript(node));
  body.appendChild(actions);
}

function spawnFromScript(scriptNode) {
  const shots = scriptNode.data.shots || [];
  if (shots.length === 0) { toast('分镜表为空，请先添加镜头'); return; }
  pushHistory();
  let baseX = scriptNode.x + 680;
  let baseY = scriptNode.y - 60;
  const composeNode = state.nodes.find(n => n.type === 'compose');

  shots.forEach((shot, i) => {
    const imgId = uid('n_img');
    const vidId = uid('n_vid');
    const y = baseY + i * 265;
    state.nodes.push({
      id: imgId, type: 'image', x: baseX, y,
      title: `镜${shot.num} 关键帧 (${shot.size})`,
      data: { ratio: '16:9', lens: '35mm · f/1.8', prompt: shot.imgPrompt, generated: true, seed: `${imgId}_${shot.num}` }
    });
    state.nodes.push({
      id: vidId, type: 'video', x: baseX + 330, y,
      title: `镜${shot.num} 视频`,
      data: { move: shot.move || 'push', duration: Number(shot.duration) || 3, generated: true, seed: `${imgId}_${shot.num}`, caption: `镜${shot.num} · ${shot.imgPrompt.slice(0, 14)}` }
    });
    state.edges.push({ id: uid('e'), from: scriptNode.id, to: imgId });
    state.edges.push({ id: uid('e'), from: imgId, to: vidId });
    if (composeNode) state.edges.push({ id: uid('e'), from: vidId, to: composeNode.id });
  });

  syncTimelineFromGraph(true);
  renderAll();
  toast(`已根据 ${shots.length} 个分镜生成并连接图像与视频节点`);
}

function buildTextBody(body, node) {
  body.innerHTML = `
    <div>
      <div class="field-label">
        <span>提示词内容</span>
        <button class="node-icon-btn" id="copy_${node.id}" title="复制提示词" style="width:auto;padding:0 5px;font-size:10px;">复制</button>
      </div>
      <textarea class="textarea nodrag nowheel" data-field-key="prompt" rows="3" placeholder="输入提示词，支持 @主体 与 /快捷指令...">${escapeHtml(node.data.prompt || '')}</textarea>
      <div class="slash-bar">${['/3view','/grid9','/grid4','/next3s','/prev5s','/relight'].map(cmd => `<span class="chip" data-slash="${cmd}">${cmd}</span>`).join('')}</div>
    </div>
    <div>
      <div class="field-label">风格预设</div>
      <div class="chips">${STYLE_PRESETS.map(p => `<span class="chip ${node.data.style === p ? 'active' : ''}" data-p="${escapeAttr(p)}">${p}</span>`).join('')}</div>
    </div>
    <div>
      <div class="field-label">快捷模板</div>
      <div class="chips">${TEXT_TEMPLATES.map((t, i) => `<span class="chip" data-tpl="${i}">${t.name}</span>`).join('')}</div>
    </div>
  `;
  const voiceSel = body.querySelector('[data-k=voice]');
  if (voiceSel) voiceSel.addEventListener('change', () => { node.data.voice = voiceSel.value; saveLocal(); });
  const ta = body.querySelector('textarea');
  ta.addEventListener('input', () => { node.data.prompt = ta.value; saveLocal(); if (selectedIds.has(node.id)) renderInspector(); });
  body.querySelectorAll('[data-slash]').forEach(ch => {
    ch.addEventListener('click', () => {
      node.data.prompt = ((node.data.prompt || '') + ' ' + ch.dataset.slash).trim();
      ta.value = node.data.prompt; saveLocal();
      logActivity(`已插入快捷指令 ${ch.dataset.slash}`);
    });
  });
  body.querySelector(`#copy_${node.id}`).addEventListener('click', () => copyText(node.data.prompt || ''));
  body.querySelectorAll('[data-p]').forEach(ch => {
    ch.addEventListener('click', () => {
      node.data.style = ch.dataset.p;
      body.querySelectorAll('[data-p]').forEach(x => x.classList.toggle('active', x === ch));
      saveLocal();
    });
  });
  body.querySelectorAll('[data-tpl]').forEach(ch => {
    ch.addEventListener('click', () => {
      const tpl = TEXT_TEMPLATES[Number(ch.dataset.tpl)];
      node.data.prompt = tpl.text;
      ta.value = tpl.text;
      saveLocal();
      toast(`已套用模板「${tpl.name}」`);
    });
  });
}

function buildImageBody(body, node) {
  const ratio = node.data.ratio || '16:9';
  const ratioClass = ratio === '9:16' ? 'r-9-16' : (ratio === '3:4' ? 'r-3-4' : 'r-16-9');
  const cachedImg = (mediaCache[node.id] && mediaCache[node.id].imgUrl)
    || (node.data.generated ? generateDemoFrame(node.data.seed || node.id, node.title, ratio) : null);
  const imgOverride = typeof normalizeImageEngineOverride === 'function' ? normalizeImageEngineOverride(node.data.engineOverride) : (node.data.engineOverride === 'gpt-image' ? 'gpt-image' : '');
  const imgEngineTag = imgOverride === 'gpt-image' ? 'Override · GPT 生图' : '默认 · Gemini';

  body.innerHTML = `
    <div class="media-box ${ratioClass}" title="点击或拖拽本地图片导入">
      ${cachedImg ? `<img src="${cachedImg}" alt="${escapeAttr(node.title)}"><span class="media-overlay-tag">${ratio}</span>`
                  : `<div class="media-placeholder"><span>拖拽或点击导入图片</span><span>支持 PNG / JPG / WebP</span></div>`}
      <input type="file" accept="image/*" style="display:none">
    </div>
    <div class="row">
      <select class="select nodrag nowheel" data-k="ratio" data-field-key="ratio">
        <option value="16:9" ${ratio === '16:9' ? 'selected' : ''}>16:9 横屏</option>
        <option value="9:16" ${ratio === '9:16' ? 'selected' : ''}>9:16 竖屏</option>
        <option value="3:4" ${ratio === '3:4' ? 'selected' : ''}>3:4 漫剧</option>
      </select>
      <input class="input nodrag nowheel" data-k="lens" data-field-key="lens" value="${escapeAttr(node.data.lens || '35mm · f/1.8')}" placeholder="镜头参数">
    </div>
    <div class="row" style="align-items:center;justify-content:space-between;gap:6px;">
      <span class="node-badge" data-node-engine="${imgOverride || 'gemini'}" style="font-size:9.5px;${imgOverride === 'gpt-image' ? 'background:rgba(245,158,11,0.22);color:#fcd34d;border:1px solid rgba(245,158,11,0.45);' : 'background:rgba(56,189,248,0.16);color:#7dd3fc;'}">${imgEngineTag}</span>
      <button class="btn btn-sm btn-primary" data-act="gen">${isApiConfigured() && settings.imgKey ? 'API 生成图像' : '演示生成图像'}</button>
    </div>
  `;
  const box = body.querySelector('.media-box');
  const fileInp = box.querySelector('input[type=file]');
  box.addEventListener('click', () => fileInp.click());
  box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('dragover'); });
  box.addEventListener('dragleave', () => box.classList.remove('dragover'));
  box.addEventListener('drop', (e) => {
    e.preventDefault(); box.classList.remove('dragover');
    const f = e.dataTransfer.files[0];
    if (f && f.type.startsWith('image/')) loadLocalImage(node, f);
  });
  fileInp.addEventListener('change', () => {
    if (fileInp.files[0]) loadLocalImage(node, fileInp.files[0]);
  });
  body.querySelector('[data-k=ratio]').addEventListener('change', (e) => {
    node.data.ratio = e.target.value; saveLocal(); renderNodes();
  });
  body.querySelector('[data-k=lens]').addEventListener('input', (e) => {
    node.data.lens = e.target.value; saveLocal();
  });
  body.querySelector('[data-act=gen]').addEventListener('click', () => {
    node.data.seed = node.id + '_' + Date.now();
    node.data.generated = true;
    delete (mediaCache[node.id] || {}).imgUrl;
    saveLocal();
    renderNodes();
    toast(isApiConfigured() && settings.imgKey ? '已触发 API 图像适配器（预览中以本地帧占位）' : '已生成本地演示关键帧');
  });
}

function loadLocalImage(node, file) {
  const reader = new FileReader();
  reader.onload = () => {
    mediaCache[node.id] = Object.assign(mediaCache[node.id] || {}, { imgUrl: reader.result, fileName: file.name });
    node.data.generated = true;
    renderNodes();
    toast(`已导入图片：${file.name}`);
  };
  reader.readAsDataURL(file);
}
