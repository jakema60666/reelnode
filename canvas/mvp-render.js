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

function isActiveEditingFocused() {
  return Boolean(activeEditing.isFocused && activeEditing.nodeId && activeEditing.fieldKey);
}

function shouldDeferFullRender(editingState, options) {
  if (options && options.force === true) return false;
  if (!editingState || !editingState.isFocused || !editingState.nodeId || !editingState.fieldKey) {
    return false;
  }
  if (editingState.composing) return true;
  if (options && (
    options.external === true
    || options.preserveFocus === true
    || options.reason === 'sse'
    || options.reason === 'poll'
    || options.reason === 'virtualize'
  )) {
    return true;
  }
  return false;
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

function rerenderSingleNode(nodeId, options) {
  const node = state.nodes.find((x) => x && x.id === nodeId);
  if (!node) return false;
  const el = typeof document !== 'undefined' ? document.getElementById(`node-${nodeId}`) : null;
  if (!el || (el.dataset && el.dataset.virtualized === 'true')) {
    return updateNodePatch(nodeId, options);
  }
  const isEditingThis = Boolean(
    activeEditing
    && activeEditing.isFocused
    && activeEditing.nodeId === nodeId
  );
  if (isEditingThis && shouldDeferFullRender(activeEditing, options)) {
    _deferredFullRender = true;
    return updateNodePatch(nodeId, options);
  }
  const focusDecision = isEditingThis
    ? decideRenderFocusAction(activeEditing, [nodeId])
    : { mode: 'none' };
  let scrollSnap = null;
  if (focusDecision.mode === 'restore_focus') {
    const prevFieldEl = findNodeFieldElement(el, focusDecision.fieldKey);
    if (prevFieldEl) {
      scrollSnap = { scrollTop: prevFieldEl.scrollTop, scrollLeft: prevFieldEl.scrollLeft };
    }
  }
  const parent = el.parentNode;
  if (!parent) return updateNodePatch(nodeId, options);
  const nextEl = buildCanvasNodeEl(node);
  _isRestoringFocus = true;
  try {
    if (typeof parent.replaceChild === 'function') {
      parent.replaceChild(nextEl, el);
    } else if (typeof el.replaceWith === 'function') {
      el.replaceWith(nextEl);
    } else {
      return updateNodePatch(nodeId, options);
    }
    if (focusDecision.mode === 'restore_focus') restoreEditingFocus(focusDecision, scrollSnap);
  } finally {
    _isRestoringFocus = false;
  }
  if (typeof renderEdges === 'function') renderEdges();
  if (typeof renderGroups === 'function') renderGroups();
  return true;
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
  const badgeLabel = typeof formatAgentStatusLabel === 'function'
    ? formatAgentStatusLabel(status, percent)
    : (() => {
        const key = String(status).trim().toLowerCase();
        if (key === 'pending') return '待领取';
        if (key === 'claimed') return `已领取 · ${percent}%`;
        if (key === 'in_progress') return `生成中 · ${percent}%`;
        if (key === 'awaiting_review') return '待审片';
        if (key === 'done' || key === 'approved' || key === 'completed') return '已入轨';
        if (key === 'failed') return '失败';
        if (key === 'rejected') return '已打回';
        return `未知状态（${status}）`;
      })();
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
  if (!(node.type === 'script' || node.type === 'image')) return null;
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
  if (!node || !el || (el.dataset && el.dataset.virtualized === 'true')) return false;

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
    const delBtn = header.querySelector('.del');
    if (delBtn) {
      const delGuard = _resolveDeleteProtectionForNode(node);
      delBtn.disabled = Boolean(delGuard.protected);
      if (delBtn.classList && typeof delBtn.classList.toggle === 'function') {
        delBtn.classList.toggle('is-disabled', Boolean(delGuard.protected));
      }
      if (typeof delBtn.setAttribute === 'function') {
        delBtn.setAttribute('aria-disabled', delGuard.protected ? 'true' : 'false');
      }
      delBtn.title = delGuard.protected ? delGuard.reason : '删除节点';
    }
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

  // Optional reference slot bar refresh (video nodes use .ref-thumb-grid inside .omni-box)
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

// ===== P1: Group Rerun (mirrors src/core/graphEngine.js) =====
let selectedGroupId = null;
let _groupRerunCacheKey = '';
const _groupRerunPlanCache = new Map();
let _groupRerunCacheStats = { hits: 0, misses: 0 };

function _resolveDeleteProtectionForNode(node) {
  if (typeof getNodeDeleteProtection === 'function') return getNodeDeleteProtection(node);
  const status = String((node && node.data && node.data.agentStatus) || '').trim().toLowerCase();
  const isProtected = status === 'claimed' || status === 'in_progress' || status === 'awaiting_review';
  if (!isProtected) return { protected: false, status, label: '', reason: '' };
  const label = status === 'claimed' ? '已领取' : (status === 'in_progress' ? '运行中' : '待审片');
  return {
    protected: true,
    status,
    label,
    reason: `节点「${(node && (node.title || node.id)) || ''}」当前处于${label}状态（${status}），禁止直接删除，请先取消/完成任务或等待审片结束。`,
  };
}

function invalidateGroupRerunCache() {
  _groupRerunCacheKey = '';
  _groupRerunPlanCache.clear();
}

function computeGroupRerunCacheKey(nodes, edges, groups) {
  const nParts = (Array.isArray(nodes) ? nodes : []).map((n) => {
    const d = (n && n.data && typeof n.data === 'object') ? n.data : {};
    return [
      n && n.id,
      n && n.type,
      n && n.title,
      d.stale ? 1 : 0,
      d.agentStatus || '',
      d.status || '',
      d.lastRunStatus || '',
      d.approved ? 1 : 0,
      d.failed ? 1 : 0,
      d.reviewDecision || '',
      d.reviewStatus || '',
    ].join(':');
  }).join('|');
  const eParts = (Array.isArray(edges) ? edges : []).map((e) => {
    const s = e && e.source !== undefined ? e.source : (e && e.from);
    const t = e && e.target !== undefined ? e.target : (e && e.to);
    return `${s || ''}>${t || ''}`;
  }).join('|');
  const gParts = (Array.isArray(groups) ? groups : []).map((g) => (
    `${(g && g.id) || ''}:${(g && g.label) || ''}:${Array.isArray(g && g.nodeIds) ? g.nodeIds.join(',') : ''}`
  )).join('|');
  return `${nParts}#${eParts}#${gParts}`;
}

function getCachedGroupRerunPlan(params) {
  const opts = params && typeof params === 'object' ? params : {};
  const group = opts.group;
  const nodes = Array.isArray(opts.nodes) ? opts.nodes : [];
  const edges = Array.isArray(opts.edges) ? opts.edges : [];
  const groups = Array.isArray(opts.groups) ? opts.groups : (Array.isArray(state && state.groups) ? state.groups : []);
  const onlyStale = Boolean(opts.onlyStaleOrFailed);
  const enforceSkipApproved = opts.skipApproved !== false;

  const key = computeGroupRerunCacheKey(nodes, edges, groups);
  if (key !== _groupRerunCacheKey) {
    _groupRerunCacheKey = key;
    _groupRerunPlanCache.clear();
  }
  const entryKey = `${group && group.id ? String(group.id) : ''}|${onlyStale ? 1 : 0}|${enforceSkipApproved ? 1 : 0}`;
  if (_groupRerunPlanCache.has(entryKey)) {
    _groupRerunCacheStats.hits += 1;
    return _groupRerunPlanCache.get(entryKey);
  }
  _groupRerunCacheStats.misses += 1;
  const plan = planGroupRerun(opts);
  _groupRerunPlanCache.set(entryKey, plan);
  return plan;
}

function getGroupRerunCacheStats() {
  return {
    hits: _groupRerunCacheStats.hits,
    misses: _groupRerunCacheStats.misses,
    size: _groupRerunPlanCache.size,
  };
}
const RUNNABLE_QUEUE_MODALITY_MAP = Object.freeze({
  image: 'image',
  turnaround_4: 'image',
  anchor_grid: 'image',
  video: 'video',
  audio: 'audio',
  text: 'text',
  script: 'text',
});

function resolveNodeQueueModality(node) {
  if (!node || typeof node !== 'object') return null;
  const type = String(node.type || '').trim().toLowerCase();
  return RUNNABLE_QUEUE_MODALITY_MAP[type] || null;
}

function isNodeApproved(node) {
  const data = node && typeof node === 'object' && node.data && typeof node.data === 'object' ? node.data : {};
  const agentStatus = String(data.agentStatus || '').trim().toLowerCase();
  const reviewDecision = String(data.reviewDecision || '').trim().toLowerCase();
  const reviewStatus = String(data.reviewStatus || '').trim().toLowerCase();
  return (
    agentStatus === 'done'
    || data.approved === true
    || reviewDecision === 'approve'
    || reviewStatus === 'approved'
  );
}

function isNodeStaleOrFailed(node) {
  const data = node && typeof node === 'object' && node.data && typeof node.data === 'object' ? node.data : {};
  if (Boolean(data.stale)) return true;
  const agentStatus = String(data.agentStatus || '').trim().toLowerCase();
  const status = String(data.status || '').trim().toLowerCase();
  const lastRunStatus = String(data.lastRunStatus || '').trim().toLowerCase();
  return (
    agentStatus === 'failed'
    || status === 'failed'
    || lastRunStatus === 'failed'
    || data.failed === true
  );
}

function topoSortGroupLayers(nodes, edges) {
  const inDegree = new Map();
  const adj = new Map();
  const nodeIds = new Set((nodes || []).map((n) => String(n.id)));
  nodeIds.forEach((id) => {
    inDegree.set(id, 0);
    adj.set(id, []);
  });
  (edges || []).forEach((e) => {
    if (!e || typeof e !== 'object') return;
    const src = e.source !== undefined ? e.source : e.from;
    const dst = e.target !== undefined ? e.target : e.to;
    if (!src || !dst) return;
    const s = String(src);
    const t = String(dst);
    if (!nodeIds.has(s) || !nodeIds.has(t)) return;
    adj.get(s).push(t);
    inDegree.set(t, (inDegree.get(t) || 0) + 1);
  });
  let queue = [];
  inDegree.forEach((d, id) => { if (d === 0) queue.push(id); });
  const layers = [];
  let visitedCount = 0;
  while (queue.length > 0) {
    layers.push(queue);
    visitedCount += queue.length;
    const nextQueue = [];
    for (let i = 0; i < queue.length; i += 1) {
      const u = queue[i];
      const outs = adj.get(u) || [];
      for (let j = 0; j < outs.length; j += 1) {
        const v = outs[j];
        const nd = (inDegree.get(v) || 0) - 1;
        inDegree.set(v, nd);
        if (nd === 0) nextQueue.push(v);
      }
    }
    queue = nextQueue;
  }
  if (visitedCount !== nodeIds.size) {
    return { ok: false, error: '工作流存在循环依赖，无法拓扑排序', layers: [] };
  }
  return { ok: true, layers };
}

function planGroupRerun(params) {
  const opts = params && typeof params === 'object' ? params : {};
  const group = opts.group;
  const nodes = Array.isArray(opts.nodes) ? opts.nodes : [];
  const edges = Array.isArray(opts.edges) ? opts.edges : [];
  const onlyStale = Boolean(opts.onlyStaleOrFailed);
  const enforceSkipApproved = opts.skipApproved !== false;

  const emptyResult = (reason, message, extra) => Object.assign({
    ok: false,
    reason,
    message,
    error: message,
    groupId: group && group.id ? String(group.id) : '',
    groupLabel: group && group.label ? String(group.label) : '',
    totalGroupNodes: 0,
    orderedNodes: [],
    nodeIds: [],
    layers: [],
    skippedApproved: [],
    skippedNonStale: [],
    skippedNonRunnable: [],
    onlyStaleOrFailed: onlyStale,
    skipApproved: enforceSkipApproved,
    empty: true,
    confirmMessage: '',
  }, extra || {});

  if (!group || typeof group !== 'object') {
    return emptyResult('NO_GROUP', '未选中编组，请先选择编组');
  }
  const rawMemberIds = Array.isArray(group.nodeIds) ? group.nodeIds : [];
  if (rawMemberIds.length === 0) {
    return emptyResult('EMPTY_GROUP', `编组「${group.label || group.id || '未命名'}」为空，无可重跑节点`);
  }

  const nodeMap = new Map();
  nodes.forEach((n) => {
    if (n && n.id != null) nodeMap.set(String(n.id), n);
  });

  const seen = new Set();
  const subNodes = [];
  rawMemberIds.forEach((rawId) => {
    const id = String(rawId);
    if (seen.has(id)) return;
    seen.add(id);
    const live = nodeMap.get(id);
    if (live) subNodes.push(live);
  });

  if (subNodes.length === 0) {
    return emptyResult('EMPTY_GROUP', `编组「${group.label || group.id || '未命名'}」内无有效节点`);
  }

  const subIdSet = new Set(subNodes.map((n) => String(n.id)));
  const subEdges = edges.filter((e) => {
    if (!e || typeof e !== 'object') return false;
    const s = e.source !== undefined ? e.source : e.from;
    const t = e.target !== undefined ? e.target : e.to;
    return Boolean(s && t && subIdSet.has(String(s)) && subIdSet.has(String(t)));
  });

  const topo = topoSortGroupLayers(subNodes, subEdges);
  if (!topo.ok) {
    return emptyResult('CYCLE_DETECTED', topo.error || '编组内存在循环依赖，无法拓扑排序', {
      totalGroupNodes: subNodes.length,
    });
  }

  const orderedNodes = [];
  const skippedApproved = [];
  const skippedNonStale = [];
  const skippedNonRunnable = [];
  const filteredLayers = [];

  topo.layers.forEach((layer, layerIndex) => {
    const keptInLayer = [];
    layer.forEach((id) => {
      const node = nodeMap.get(String(id));
      if (!node) return;
      const modality = resolveNodeQueueModality(node);
      if (!modality) {
        skippedNonRunnable.push({ nodeId: String(node.id), title: node.title || String(node.id), type: node.type || '' });
        return;
      }
      const approved = isNodeApproved(node);
      const stale = Boolean(node.data && node.data.stale);
      const staleOrFailed = isNodeStaleOrFailed(node);
      const failed = staleOrFailed && !stale;
      if (enforceSkipApproved && approved) {
        skippedApproved.push({ nodeId: String(node.id), title: node.title || String(node.id), stale, failed });
        return;
      }
      if (onlyStale && !staleOrFailed) {
        skippedNonStale.push({ nodeId: String(node.id), title: node.title || String(node.id) });
        return;
      }
      orderedNodes.push({
        nodeId: String(node.id),
        title: node.title || String(node.id),
        type: node.type || '',
        modality,
        layerIndex,
        stale,
        failed,
        approved,
      });
      keptInLayer.push(String(node.id));
    });
    if (keptInLayer.length > 0) filteredLayers.push(keptInLayer);
  });

  const groupLabel = String(group.label || group.id || '未命名编组');
  const confirmMessage = [
    `确认整组重跑「${groupLabel}」？`,
    `将按拓扑序入队 ${orderedNodes.length} 个节点（组内共 ${subNodes.length} 个节点）。`,
    `过滤模式：${onlyStale ? '仅 STALE/失败节点' : '全部待重跑节点'}；默认跳过已批准：${skippedApproved.length} 个；跳过未失效：${skippedNonStale.length} 个；跳过非执行节点：${skippedNonRunnable.length} 个。`,
    '已批准节点与审片门禁不会被绕过。',
  ].join('\n');

  return {
    ok: true,
    reason: orderedNodes.length > 0 ? 'OK' : 'NO_RUNNABLE_NODES',
    groupId: String(group.id || ''),
    groupLabel,
    totalGroupNodes: subNodes.length,
    orderedNodes,
    nodeIds: orderedNodes.map((n) => n.nodeId),
    layers: filteredLayers,
    skippedApproved,
    skippedNonStale,
    skippedNonRunnable,
    onlyStaleOrFailed: onlyStale,
    skipApproved: enforceSkipApproved,
    empty: orderedNodes.length === 0,
    confirmMessage,
  };
}

function getGroupLiveMembers(group) {
  if (!group || !Array.isArray(group.nodeIds)) return [];
  const seen = new Set();
  const out = [];
  group.nodeIds.forEach((id) => {
    const key = String(id);
    if (seen.has(key)) return;
    seen.add(key);
    const n = state.nodes.find((x) => x.id === key);
    if (n) out.push(n);
  });
  return out;
}

function isGroupFullySelected(group, selSet) {
  const sel = selSet || selectedIds;
  if (!sel || sel.size === 0) return false;
  const members = getGroupLiveMembers(group);
  if (members.length === 0) return false;
  return members.every((m) => sel.has(m.id));
}

function resolveActiveGroupForRerun() {
  const groups = Array.isArray(state.groups) ? state.groups : [];
  if (groups.length === 0) return null;
  if (selectedGroupId) {
    const explicit = groups.find((g) => g.id === selectedGroupId);
    if (explicit) return explicit;
    selectedGroupId = null;
  }
  if (selectedIds && selectedIds.size > 0) {
    const exact = groups.find((g) => {
      const members = getGroupLiveMembers(g);
      return members.length > 0 && members.length === selectedIds.size && members.every((m) => selectedIds.has(m.id));
    });
    if (exact) return exact;
    const contained = groups.find((g) => isGroupFullySelected(g, selectedIds));
    if (contained) return contained;
  }
  return null;
}

function selectGroup(groupId) {
  const groups = Array.isArray(state.groups) ? state.groups : [];
  const group = groups.find((g) => g.id === groupId);
  if (!group) {
    selectedGroupId = null;
    if (typeof syncGroupRerunToolbarState === 'function') syncGroupRerunToolbarState();
    return null;
  }
  selectedGroupId = group.id;
  const members = getGroupLiveMembers(group);
  selectedIds = new Set(members.map((m) => m.id));
  if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
    document.querySelectorAll('.node, .node-virtual-placeholder').forEach((dom) => {
      dom.classList.toggle('selected', selectedIds.has(dom.id.replace('node-', '')));
    });
  }
  renderGroups();
  if (typeof renderInspector === 'function') renderInspector();
  if (typeof syncGroupRerunToolbarState === 'function') syncGroupRerunToolbarState();
  return group;
}

async function confirmAndRerunGroup(groupId, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const groups = Array.isArray(state.groups) ? state.groups : [];
  const group = groupId ? groups.find((g) => g.id === groupId) : resolveActiveGroupForRerun();
  const plan = planGroupRerun({
    group,
    nodes: state.nodes,
    edges: state.edges,
    onlyStaleOrFailed: Boolean(opts.onlyStaleOrFailed),
    skipApproved: opts.skipApproved !== false,
  });

  if (!plan.ok) {
    if (typeof toast === 'function') toast(plan.message || plan.error || '无法重跑编组');
    return { ok: false, reason: plan.reason, message: plan.message, plan, enqueued: [] };
  }
  if (plan.orderedNodes.length === 0) {
    const msg = plan.onlyStaleOrFailed
      ? `编组「${plan.groupLabel}」内没有待重跑的 STALE/失败节点（跳过已批准 ${plan.skippedApproved.length} 个）`
      : `编组「${plan.groupLabel}」内无待重跑节点（已跳过已批准 ${plan.skippedApproved.length} 个）`;
    if (typeof toast === 'function') toast(msg);
    return { ok: true, reason: 'NO_RUNNABLE_NODES', message: msg, plan, enqueued: [] };
  }

  const enqueueFn = typeof opts.enqueue === 'function'
    ? opts.enqueue
    : (typeof window !== 'undefined' && typeof window.enqueueUnifiedQueueTask === 'function'
      ? window.enqueueUnifiedQueueTask
      : null);
  if (!enqueueFn) {
    const msg = '统一生成队列（Gemini/Flow）未就绪，未执行入队';
    if (typeof logActivity === 'function') logActivity(msg, 'warn');
    if (typeof toast === 'function') toast(msg);
    return { ok: false, reason: 'QUEUE_UNAVAILABLE', message: msg, plan, enqueued: [] };
  }

  if (opts.confirmed !== true) {
    const confirmFn = typeof opts.confirm === 'function'
      ? opts.confirm
      : (typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm.bind(window) : null);
    const accepted = confirmFn ? Boolean(confirmFn(plan.confirmMessage)) : false;
    if (!accepted) {
      return { ok: false, cancelled: true, reason: 'USER_CANCELLED', plan, enqueued: [] };
    }
  }

  const enqueued = [];
  const skippedApprovedRuntime = [];
  for (let i = 0; i < plan.orderedNodes.length; i += 1) {
    const item = plan.orderedNodes[i];
    const liveNode = state.nodes.find((n) => String(n.id) === item.nodeId);
    if (!liveNode) continue;
    // Belt-and-suspenders guard: never enqueue an approved node when skipApproved is active
    if (plan.skipApproved && isNodeApproved(liveNode)) {
      skippedApprovedRuntime.push(item.nodeId);
      continue;
    }
    liveNode.data = liveNode.data || {};
    const promptText = String(liveNode.data.prompt || liveNode.data.text || liveNode.title || '');
    const task = await enqueueFn(item.modality, item.title, promptText, {
      nodeId: item.nodeId,
      engineOverride: liveNode.data.engineOverride,
      groupId: plan.groupId,
      topoLayer: item.layerIndex,
      source: 'group_rerun',
      reason: plan.onlyStaleOrFailed ? 'group_rerun_stale_failed' : 'group_rerun',
    });
    const serverLayer = (task && task.topoLayer !== undefined && task.topoLayer !== null && Number.isFinite(Number(task.topoLayer)))
      ? Number(task.topoLayer)
      : item.layerIndex;
    const taskStatus = task && task.status ? String(task.status).toLowerCase() : '';
    const waitingPrevLayer = Boolean(
      (task && task.waitingForLayer)
      || (serverLayer > 0 && taskStatus !== 'running' && taskStatus !== 'succeeded')
    );
    liveNode.data.agentStatus = 'pending';
    liveNode.data.agentPercent = 0;
    liveNode.data.topoLayer = serverLayer;
    liveNode.data.agentMessage = waitingPrevLayer
      ? `等待前驱层完成（第 ${serverLayer + 1} 层）`
      : `整组重跑已入队（第 ${serverLayer + 1} 层）`;
    enqueued.push({
      nodeId: item.nodeId,
      modality: item.modality,
      layerIndex: serverLayer,
      taskId: task && task.id ? String(task.id) : '',
      status: taskStatus || 'queued',
      waitingForLayer: waitingPrevLayer,
      engineOverride: liveNode.data.engineOverride || '',
    });
    updateNodePatch(item.nodeId);
  }

  if (typeof saveLocal === 'function') saveLocal();
  const summaryMsg = `编组「${plan.groupLabel}」已按拓扑序入队 ${enqueued.length} 个节点（跳过已批准 ${plan.skippedApproved.length + skippedApprovedRuntime.length} 个）`;
  if (typeof logActivity === 'function') logActivity(summaryMsg, 'info');
  if (typeof toast === 'function') toast(summaryMsg);
  if (typeof syncGroupRerunToolbarState === 'function') syncGroupRerunToolbarState();
  return {
    ok: true,
    reason: 'OK',
    plan,
    enqueued,
    skippedApproved: plan.skippedApproved.length + skippedApprovedRuntime.length,
    message: summaryMsg,
  };
}

// ===== P1: Canvas Virtualization (mirrors src/core/canvasVirtualization.js) =====
const CANVAS_VIRTUALIZATION_THRESHOLD = 40;
const CANVAS_VIRTUAL_OVERSCAN_PX = 400;
const CANVAS_VIRTUAL_MAX_INITIAL_MOUNT = 60;
let _lastVirtualizationPlan = null;
let _virtualRenderRaf = null;

function getLastVirtualizationPlan() {
  return _lastVirtualizationPlan;
}

function getFallbackNodeHeight(node) {
  if (typeof DEFAULT_NODE_HEIGHTS !== 'undefined' && node && DEFAULT_NODE_HEIGHTS[node.type]) {
    return DEFAULT_NODE_HEIGHTS[node.type];
  }
  return 180;
}

function _computeWorldViewportRectFallback(viewport, vw, vh) {
  const vp = viewport && typeof viewport === 'object' ? viewport : { x: 0, y: 0, zoom: 1 };
  const zoom = Number(vp.zoom);
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const worldX = -(Number(vp.x) || 0) / safeZoom;
  const worldY = -(Number(vp.y) || 0) / safeZoom;
  const worldW = Math.max(0, Number(vw) || 0) / safeZoom;
  const worldH = Math.max(0, Number(vh) || 0) / safeZoom;
  return {
    x: worldX,
    y: worldY,
    width: worldW,
    height: worldH,
    right: worldX + worldW,
    bottom: worldY + worldH,
    centerX: worldX + worldW / 2,
    centerY: worldY + worldH / 2,
    zoom: safeZoom,
  };
}

function computeCanvasVirtualizationPlan(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const nodes = Array.isArray(state.nodes) ? state.nodes : [];
  const edges = Array.isArray(state.edges) ? state.edges : [];
  const threshold = Number.isFinite(Number(opts.virtualizeThreshold))
    ? Math.max(1, Math.floor(Number(opts.virtualizeThreshold)))
    : CANVAS_VIRTUALIZATION_THRESHOLD;

  if (opts.virtualize === false || nodes.length < threshold) {
    return null;
  }

  const vpEl = typeof document !== 'undefined' ? document.getElementById('viewport') : null;
  const rectRaw = vpEl && typeof vpEl.getBoundingClientRect === 'function' ? vpEl.getBoundingClientRect() : null;
  const vw = Number(opts.viewportWidth) || (rectRaw && rectRaw.width) || (vpEl && vpEl.clientWidth) || (typeof window !== 'undefined' && window.innerWidth) || 1280;
  const vh = Number(opts.viewportHeight) || (rectRaw && rectRaw.height) || (vpEl && vpEl.clientHeight) || (typeof window !== 'undefined' && window.innerHeight) || 720;
  const vpRect = typeof computeCanvasWorldViewportRect === 'function'
    ? computeCanvasWorldViewportRect(state.viewport, vw, vh)
    : _computeWorldViewportRectFallback(state.viewport, vw, vh);

  const overscanPx = Number.isFinite(Number(opts.overscanPx)) ? Math.max(0, Number(opts.overscanPx)) : CANVAS_VIRTUAL_OVERSCAN_PX;
  const overscanWorld = overscanPx / vpRect.zoom;
  const nearRect = {
    x: vpRect.x - overscanWorld,
    y: vpRect.y - overscanWorld,
    right: vpRect.right + overscanWorld,
    bottom: vpRect.bottom + overscanWorld,
  };
  const maxInitialMount = Number.isFinite(Number(opts.maxInitialMount))
    ? Math.max(1, Math.floor(Number(opts.maxInitialMount)))
    : CANVAS_VIRTUAL_MAX_INITIAL_MOUNT;

  const rectsHit = (a, b) => a.x < b.right && a.right > b.x && a.y < b.bottom && a.bottom > b.y;

  const editingId = activeEditing && (activeEditing.isFocused || activeEditing.composing) && activeEditing.nodeId
    ? String(activeEditing.nodeId)
    : null;
  const wireFromId = typeof tempWire !== 'undefined' && tempWire && tempWire.fromId ? String(tempWire.fromId) : null;

  // Build zone classification first so we can protect edge endpoints touching active/visible/near nodes
  const infoMap = new Map();
  const entries = nodes.map((n) => {
    const meta = (typeof NODE_META !== 'undefined' && NODE_META[n.type]) ? NODE_META[n.type] : { width: 280 };
    const w = meta.width || 280;
    const h = getFallbackNodeHeight(n);
    const x = Number(n.x) || 0;
    const y = Number(n.y) || 0;
    const box = { x, y, width: w, height: h, right: x + w, bottom: y + h };
    const zone = rectsHit(box, vpRect) ? 'visible' : (rectsHit(box, nearRect) ? 'near' : 'offscreen');
    const selected = Boolean(selectedIds && selectedIds.has(n.id));
    const editing = editingId === String(n.id);
    const dx = x + w / 2 - vpRect.centerX;
    const dy = y + h / 2 - vpRect.centerY;
    const item = {
      id: String(n.id),
      node: n,
      width: w,
      height: h,
      zone,
      selected,
      editing,
      edgeEndpoint: wireFromId === String(n.id),
      distance: Math.sqrt(dx * dx + dy * dy),
    };
    infoMap.set(item.id, item);
    return item;
  });

  // Protect edge endpoints: always protect endpoints incident to selected/editing/visible/near/wire nodes;
  // when total distinct edge endpoints stay within maxInitialMount, protect all edge endpoints globally.
  const allEdgeEndpointIds = new Set();
  edges.forEach((e) => {
    if (!e || typeof e !== 'object') return;
    const s = e.from !== undefined ? String(e.from) : (e.source !== undefined ? String(e.source) : '');
    const t = e.to !== undefined ? String(e.to) : (e.target !== undefined ? String(e.target) : '');
    if (s && infoMap.has(s)) allEdgeEndpointIds.add(s);
    if (t && infoMap.has(t)) allEdgeEndpointIds.add(t);
  });
  const protectAllEdgeEndpoints = allEdgeEndpointIds.size <= maxInitialMount;
  edges.forEach((e) => {
    if (!e || typeof e !== 'object') return;
    const s = e.from !== undefined ? String(e.from) : (e.source !== undefined ? String(e.source) : '');
    const t = e.target !== undefined ? String(e.target) : (e.to !== undefined ? String(e.to) : '');
    const ns = s ? infoMap.get(s) : null;
    const nt = t ? infoMap.get(t) : null;
    if (!ns || !nt) return;
    const hot = protectAllEdgeEndpoints
      || ns.selected || ns.editing || ns.zone !== 'offscreen' || s === wireFromId
      || nt.selected || nt.editing || nt.zone !== 'offscreen' || t === wireFromId;
    if (hot) {
      ns.edgeEndpoint = true;
      nt.edgeEndpoint = true;
    }
  });

  const zoneRank = { visible: 0, near: 1, offscreen: 2 };
  const sorted = entries.slice().sort((a, b) => {
    const aCrit = a.editing || a.selected;
    const bCrit = b.editing || b.selected;
    if (aCrit !== bCrit) return aCrit ? -1 : 1;
    if (a.edgeEndpoint !== b.edgeEndpoint) return a.edgeEndpoint ? -1 : 1;
    if (zoneRank[a.zone] !== zoneRank[b.zone]) return zoneRank[a.zone] - zoneRank[b.zone];
    if (a.distance !== b.distance) return a.distance - b.distance;
    return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
  });

  const mountedIds = new Set();
  const placeholderIds = new Set();
  sorted.forEach((item) => {
    const protectedNode = item.editing || item.selected || item.edgeEndpoint;
    if (protectedNode) {
      mountedIds.add(item.id);
    } else if (item.zone !== 'offscreen' && mountedIds.size < maxInitialMount) {
      mountedIds.add(item.id);
    } else {
      placeholderIds.add(item.id);
    }
  });

  return {
    active: true,
    viewportRect: vpRect,
    overscanPx,
    maxInitialMount,
    mountedIds,
    placeholderIds,
    sizeMap: infoMap,
    summary: {
      totalNodes: entries.length,
      mountedCount: mountedIds.size,
      placeholderCount: placeholderIds.size,
      protectedCount: entries.filter((e) => e.editing || e.selected || e.edgeEndpoint).length,
      visibleCount: entries.filter((e) => e.zone === 'visible').length,
      nearCount: entries.filter((e) => e.zone === 'near').length,
      offscreenCount: entries.filter((e) => e.zone === 'offscreen').length,
    },
  };
}

function buildVirtualPlaceholderEl(node, width, height) {
  const el = document.createElement('div');
  const isStale = Boolean(node.data && node.data.stale);
  el.className = `node-placeholder node-virtual-placeholder${selectedIds.has(node.id) ? ' selected' : ''}${isStale ? ' node-stale' : ''}`;
  el.id = `node-${node.id}`;
  el.dataset.nodeId = node.id;
  el.dataset.virtualized = 'true';
  if (isStale) el.dataset.stale = 'true';
  el.style.position = 'absolute';
  el.style.left = `${node.x}px`;
  el.style.top = `${node.y}px`;
  el.style.width = `${width}px`;
  el.style.height = `${height}px`;
  el.style.borderRadius = '10px';
  el.style.border = '1px dashed rgba(148,163,184,0.35)';
  el.style.background = 'rgba(15,23,42,0.55)';
  el.style.color = '#94a3b8';
  el.style.fontSize = '11px';
  el.style.padding = '8px 10px';
  el.style.boxSizing = 'border-box';
  el.style.overflow = 'hidden';
  el.style.cursor = 'pointer';
  el.textContent = String(node.title || node.id);
  el.addEventListener('mousedown', (e) => {
    e.stopPropagation();
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      if (selectedIds.has(node.id)) selectedIds.delete(node.id);
      else selectedIds.add(node.id);
    } else {
      selectedIds = new Set([node.id]);
    }
    if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
      document.querySelectorAll('.node, .node-virtual-placeholder').forEach((dom) => {
        const nid = (dom.dataset && dom.dataset.nodeId) || String(dom.id || '').replace(/^node-/, '');
        if (dom.classList && typeof dom.classList.toggle === 'function') {
          dom.classList.toggle('selected', selectedIds.has(nid));
        }
      });
    }
    if (typeof renderInspector === 'function') renderInspector();
  });
  return el;
}

function applyIncrementalVirtualization(options) {
  const layer = document.getElementById('nodesLayer');
  if (!layer) return false;
  bindNodesLayerFocusGuards(layer);
  if (!Array.isArray(state.nodes) || state.nodes.length < CANVAS_VIRTUALIZATION_THRESHOLD) return false;
  if (isActiveEditingComposing()) return false;

  const virtPlan = computeCanvasVirtualizationPlan(options);
  _lastVirtualizationPlan = virtPlan;
  if (!virtPlan) return false;

  const replaceDomNode = (oldEl, newEl) => {
    if (typeof layer.replaceChild === 'function') {
      layer.replaceChild(newEl, oldEl);
    } else if (typeof oldEl.replaceWith === 'function') {
      oldEl.replaceWith(newEl);
    } else {
      return false;
    }
    return true;
  };
  const removeDomNode = (el) => {
    if (typeof layer.removeChild === 'function') layer.removeChild(el);
    else if (typeof el.remove === 'function') el.remove();
  };

  // Map currently mounted children by node id without clearing layer.innerHTML
  const existingMap = new Map();
  const kids = Array.isArray(layer.children) ? layer.children.slice() : Array.from(layer.children || []);
  kids.forEach((child) => {
    const rawId = (child && child.dataset && child.dataset.nodeId)
      || (child && child.id && String(child.id).replace(/^node-/, ''))
      || '';
    if (rawId) existingMap.set(String(rawId), child);
  });

  // Initial empty layer falls back cleanly to full renderNodes
  if (existingMap.size === 0 && state.nodes.length > 0) {
    renderNodes(Object.assign({ external: true, reason: 'virtualize' }, options || {}));
    return true;
  }

  const liveIdSet = new Set(state.nodes.map((n) => String(n.id)));
  existingMap.forEach((el, id) => {
    if (!liveIdSet.has(id)) {
      removeDomNode(el);
      existingMap.delete(id);
    }
  });

  let needsFallback = false;
  state.nodes.forEach((node) => {
    if (needsFallback) return;
    const id = String(node.id);
    const meta = NODE_META[node.type];
    const sized = virtPlan.sizeMap.get(id);
    const pw = sized ? sized.width : (meta ? meta.width : 280);
    const ph = sized ? sized.height : getFallbackNodeHeight(node);
    const existing = existingMap.get(id);
    const shouldPlaceholder = virtPlan.placeholderIds.has(id);

    if (shouldPlaceholder) {
      if (isActiveEditingFocused() && activeEditing.nodeId === id) {
        updateNodePatch(node.id, { skipRefs: true });
      } else if (existing && existing.dataset && existing.dataset.virtualized === 'true') {
        existing.style.left = `${node.x}px`;
        existing.style.top = `${node.y}px`;
        existing.classList.toggle('selected', selectedIds.has(node.id));
        const isStale = Boolean(node.data && node.data.stale);
        existing.classList.toggle('node-stale', isStale);
        if (isStale) existing.dataset.stale = 'true';
        else delete existing.dataset.stale;
      } else if (existing) {
        const stub = buildVirtualPlaceholderEl(node, pw, ph);
        if (!replaceDomNode(existing, stub)) needsFallback = true;
      } else {
        layer.appendChild(buildVirtualPlaceholderEl(node, pw, ph));
      }
    } else {
      if (existing && !(existing.dataset && existing.dataset.virtualized === 'true')) {
        // Already mounted full DOM node: keep intact, patch position/selection/status only
        updateNodePatch(node.id, { skipRefs: true });
      } else if (existing) {
        const fullEl = buildCanvasNodeEl(node);
        if (!replaceDomNode(existing, fullEl)) needsFallback = true;
      } else {
        layer.appendChild(buildCanvasNodeEl(node));
      }
    }
  });

  if (needsFallback) {
    renderNodes(Object.assign({ external: true, reason: 'virtualize' }, options || {}));
  }
  return true;
}

function scheduleVirtualizationRender() {
  if (!Array.isArray(state.nodes) || state.nodes.length < CANVAS_VIRTUALIZATION_THRESHOLD) return;
  if (typeof interaction !== 'undefined' && interaction && interaction.type === 'drag') return;
  if (isActiveEditingComposing()) return;
  if (_virtualRenderRaf !== null) return;
  const raf = typeof requestAnimationFrame === 'function'
    ? requestAnimationFrame
    : (cb) => setTimeout(cb, 16);
  _virtualRenderRaf = raf(() => {
    _virtualRenderRaf = null;
    if (typeof interaction !== 'undefined' && interaction && interaction.type === 'drag') return;
    if (isActiveEditingComposing()) return;
    if (!applyIncrementalVirtualization()) renderNodes();
  });
}

function applyViewport() {
  const world = document.getElementById('world');
  if (world) world.style.transform = `translate(${state.viewport.x}px, ${state.viewport.y}px) scale(${state.viewport.zoom})`;
  const grid = document.getElementById('gridLayer');
  if (grid) {
    const step = 24 * state.viewport.zoom;
    grid.style.backgroundSize = `${step}px ${step}px`;
    grid.style.backgroundPosition = `${state.viewport.x % step}px ${state.viewport.y % step}px`;
  }
  const zl = document.getElementById('zoomLabel');
  if (zl) zl.textContent = `${Math.round(state.viewport.zoom * 100)}%`;
  if (typeof renderMinimap === 'function') renderMinimap();
  scheduleVirtualizationRender();
}

function screenToWorld(cx, cy) {
  const rect = document.getElementById('viewport').getBoundingClientRect();
  return {
    x: (cx - rect.left - state.viewport.x) / state.viewport.zoom,
    y: (cy - rect.top - state.viewport.y) / state.viewport.zoom,
  };
}

// Render All
function renderAll(options) {
  if (typeof renderSwimlanes === 'function') renderSwimlanes();
  renderGroups();
  renderNodes(options && options.force ? options : Object.assign({ preserveFocus: true }, options || {}));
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
  if (!layer) return;
  const groups = Array.isArray(state.groups) ? state.groups : [];
  const existingMap = new Map();
  Array.from(layer.children || []).forEach((child) => {
    const gid = child && child.dataset ? child.dataset.groupId : '';
    if (gid) existingMap.set(String(gid), child);
  });
  const liveIds = new Set();

  groups.forEach(g => {
    const members = getGroupLiveMembers(g);
    if (members.length === 0) return;
    const gid = String(g.id);
    liveIds.add(gid);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    members.forEach(n => {
      const el = document.getElementById(`node-${n.id}`);
      const isVirt = Boolean(el && el.dataset && el.dataset.virtualized === 'true');
      const w = !isVirt && el && el.offsetWidth > 0 ? el.offsetWidth : (NODE_META[n.type] ? NODE_META[n.type].width : 280);
      const h = !isVirt && el && el.offsetHeight > 0 ? el.offsetHeight : getFallbackNodeHeight(n);
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + w);
      maxY = Math.max(maxY, n.y + h);
    });
    const pad = 18;
    const isSel = selectedGroupId === g.id || isGroupFullySelected(g, selectedIds);
    const fullPlan = getCachedGroupRerunPlan({ group: g, nodes: state.nodes, edges: state.edges, groups, onlyStaleOrFailed: false, skipApproved: true });
    const stalePlan = getCachedGroupRerunPlan({ group: g, nodes: state.nodes, edges: state.edges, groups, onlyStaleOrFailed: true, skipApproved: true });
    const canRunFull = fullPlan.ok && fullPlan.orderedNodes.length > 0;
    const canRunStale = stalePlan.ok && stalePlan.orderedNodes.length > 0;
    const fullTitle = canRunFull
      ? `按拓扑序重跑编组内 ${fullPlan.orderedNodes.length} 个节点（默认跳过已批准 ${fullPlan.skippedApproved.length} 个）`
      : (fullPlan.ok ? `无可重跑节点（已跳过已批准 ${fullPlan.skippedApproved.length} 个）` : (fullPlan.message || '编组不可重跑'));
    const staleTitle = canRunStale
      ? `仅重跑编组内 ${stalePlan.orderedNodes.length} 个 STALE/失败节点`
      : '编组内暂无 STALE/失败节点';

    let box = existingMap.get(gid);
    if (!box) {
      box = document.createElement('div');
      box.className = 'group-frame';
      box.dataset.groupId = gid;
      const lbl = document.createElement('div');
      lbl.className = 'group-label';
      lbl.title = '点击选中编组 · 双击名称重命名';
      lbl.innerHTML = `<span class="group-label-text" title="双击重命名编组">${escapeHtml(g.label)}</span>`
        + `<div class="group-color-palette nodrag" title="编组色板">${['#8b5cf6', '#38bdf8', '#10b981', '#f59e0b', '#f43f5e', '#94a3b8'].map((col) => `<button type="button" class="group-color-swatch nodrag" data-act="group-color" data-color="${col}" style="background:${col};" aria-label="设置编组颜色 ${col}"></button>`).join('')}</div>`
        + `<button type="button" class="group-rerun-btn nodrag" data-act="rerun-group" title="${escapeAttr(fullTitle)}" ${canRunFull ? '' : 'disabled'} style="font-size:10px;padding:1px 5px;border-radius:4px;border:1px solid rgba(167,139,250,0.45);background:rgba(139,92,246,0.28);color:#ede9fe;opacity:${canRunFull ? '1' : '0.45'};cursor:${canRunFull ? 'pointer' : 'not-allowed'};">重跑组</button>`
        + `<button type="button" class="group-rerun-stale-btn nodrag" data-act="rerun-group-stale" title="${escapeAttr(staleTitle)}" ${canRunStale ? '' : 'disabled'} style="font-size:10px;padding:1px 5px;border-radius:4px;border:1px solid rgba(251,191,36,0.45);background:rgba(245,158,11,0.22);color:#fde68a;opacity:${canRunStale ? '1' : '0.45'};cursor:${canRunStale ? 'pointer' : 'not-allowed'};">仅STALE/失败</button>`
        + `<button type="button" class="group-disband-btn nodrag" data-act="disband-group" title="解散编组">✕</button>`;

      lbl.addEventListener('click', (e) => {
        if (e.target && typeof e.target.closest === 'function' && e.target.closest('button, input, .group-color-palette')) return;
        e.stopPropagation();
        selectGroup(g.id);
      });
      const txtSpan = lbl.querySelector('.group-label-text');
      if (txtSpan) {
        txtSpan.addEventListener('dblclick', (e) => {
          e.stopPropagation();
          const curSpan = e.currentTarget;
          const inp = document.createElement('input');
          inp.type = 'text';
          inp.className = 'input group-rename-input nodrag nowheel';
          inp.value = g.label || '';
          inp.style.height = '20px';
          inp.style.width = '140px';
          inp.style.padding = '0 5px';
          inp.style.fontSize = '11px';
          curSpan.replaceWith(inp);
          inp.focus();
          inp.select();
          let done = false;
          const restore = () => {
            curSpan.textContent = g.label;
            if (inp.parentNode) inp.replaceWith(curSpan);
          };
          const commit = () => {
            if (done) return;
            done = true;
            const nextVal = inp.value.trim();
            if (nextVal && nextVal !== g.label) {
              pushHistory();
              g.label = nextVal;
              saveLocal();
            }
            restore();
            renderGroups();
          };
          inp.addEventListener('blur', commit);
          inp.addEventListener('keydown', (ev) => {
            if (ev.isComposing || ev.keyCode === 229) return;
            if (ev.key === 'Enter') {
              ev.preventDefault();
              commit();
            } else if (ev.key === 'Escape') {
              if (done) return;
              done = true;
              restore();
            }
          });
        });
      }
      lbl.querySelectorAll('[data-act="group-color"]').forEach((sw) => {
        sw.addEventListener('click', (e) => {
          e.stopPropagation();
          const col = sw.dataset.color || '#8b5cf6';
          pushHistory();
          g.color = col;
          saveLocal();
          renderGroups();
        });
      });
      const btnRunAll = lbl.querySelector('[data-act="rerun-group"]');
      if (btnRunAll) {
        btnRunAll.addEventListener('click', (e) => {
          e.stopPropagation();
          confirmAndRerunGroup(g.id, { onlyStaleOrFailed: false });
        });
      }
      const btnRunStale = lbl.querySelector('[data-act="rerun-group-stale"]');
      if (btnRunStale) {
        btnRunStale.addEventListener('click', (e) => {
          e.stopPropagation();
          confirmAndRerunGroup(g.id, { onlyStaleOrFailed: true });
        });
      }
      const btnDisband = lbl.querySelector('[data-act="disband-group"]');
      if (btnDisband) {
        btnDisband.addEventListener('click', (e) => {
          e.stopPropagation();
          pushHistory();
          if (selectedGroupId === g.id) selectedGroupId = null;
          state.groups = state.groups.filter(x => x.id !== g.id);
          renderGroups();
          toast('已解散编组');
        });
      }
      box.appendChild(lbl);
      layer.appendChild(box);
    } else {
      const txtEl = box.querySelector('.group-label-text');
      if (txtEl && txtEl.textContent !== g.label) txtEl.textContent = g.label;
      const btnRunAll = box.querySelector('[data-act="rerun-group"]');
      if (btnRunAll) {
        btnRunAll.disabled = !canRunFull;
        btnRunAll.title = fullTitle;
        if (btnRunAll.style) {
          btnRunAll.style.opacity = canRunFull ? '1' : '0.45';
          btnRunAll.style.cursor = canRunFull ? 'pointer' : 'not-allowed';
        }
      }
      const btnRunStale = box.querySelector('[data-act="rerun-group-stale"]');
      if (btnRunStale) {
        btnRunStale.disabled = !canRunStale;
        btnRunStale.title = staleTitle;
        if (btnRunStale.style) {
          btnRunStale.style.opacity = canRunStale ? '1' : '0.45';
          btnRunStale.style.cursor = canRunStale ? 'pointer' : 'not-allowed';
        }
      }
    }

    box.classList.toggle('selected', isSel);
    box.style.left = '0px';
    box.style.top = '0px';
    box.style.transform = `translate(${minX - pad}px, ${minY - pad}px)`;
    box.style.width = `${(maxX - minX) + pad * 2}px`;
    box.style.height = `${(maxY - minY) + pad * 2}px`;
    const gColor = g.color || '';
    if (gColor && /^#[0-9a-fA-F]{6}$/.test(gColor)) {
      const r = parseInt(gColor.slice(1, 3), 16);
      const gg = parseInt(gColor.slice(3, 5), 16);
      const b = parseInt(gColor.slice(5, 7), 16);
      box.style.borderColor = `rgba(${r},${gg},${b},${isSel ? '0.95' : '0.58'})`;
      box.style.background = `rgba(${r},${gg},${b},${isSel ? '0.14' : '0.06'})`;
      box.dataset.groupColor = gColor;
      const lblEl = box.querySelector('.group-label');
      if (lblEl) lblEl.style.borderColor = `rgba(${r},${gg},${b},0.65)`;
    } else {
      box.style.borderColor = isSel ? 'rgba(167,139,250,0.9)' : '';
      box.style.background = isSel ? 'rgba(139,92,246,0.1)' : '';
      delete box.dataset.groupColor;
    }
  });

  existingMap.forEach((el, gid) => {
    if (!liveIds.has(gid)) {
      if (typeof layer.removeChild === 'function') layer.removeChild(el);
      else if (typeof el.remove === 'function') el.remove();
    }
  });
  if (typeof syncGroupRerunToolbarState === 'function') syncGroupRerunToolbarState();
}

function getPortPosition(nodeId, side, nodeMap) {
  const n = (nodeMap && typeof nodeMap.get === 'function')
    ? nodeMap.get(nodeId)
    : state.nodes.find(x => x.id === nodeId);
  if (!n) return { x: 0, y: 0 };
  const el = document.getElementById(`node-${nodeId}`);
  const isVirt = Boolean(el && el.dataset && el.dataset.virtualized === 'true');
  const w = !isVirt && el && el.offsetWidth > 0 ? el.offsetWidth : (NODE_META[n.type] ? NODE_META[n.type].width : 280);
  const h = !isVirt && el && el.offsetHeight > 0 ? el.offsetHeight : getFallbackNodeHeight(n);
  return { x: side === 'out' ? n.x + w : n.x, y: n.y + h / 2 };
}

function renderEdges() {
  const svg = document.getElementById('edgesLayer');
  if (!svg) return;
  const ns = 'http://www.w3.org/2000/svg';
  const children = Array.from(svg.children || []);
  let defs = children.find((el) => el && String(el.tagName || '').toLowerCase() === 'defs') || null;
  if (!defs) {
    defs = document.createElementNS(ns, 'defs');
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
  }

  const existingEdgeMap = new Map();
  let tempPath = null;
  children.forEach((el) => {
    if (!el || String(el.tagName || '').toLowerCase() !== 'path') return;
    if (el.dataset && el.dataset.tempWire === '1') {
      tempPath = el;
      return;
    }
    const eid = el.dataset && el.dataset.edgeId ? String(el.dataset.edgeId) : '';
    if (eid) existingEdgeMap.set(eid, el);
  });

  const nodeMap = new Map();
  (Array.isArray(state.nodes) ? state.nodes : []).forEach((n) => {
    if (n && n.id != null) nodeMap.set(n.id, n);
  });

  const liveEdgeIds = new Set();
  state.edges.forEach((e) => {
    if (!e) return;
    const eid = String(e.id || `${e.from}->${e.to}`);
    liveEdgeIds.add(eid);
    const p1 = getPortPosition(e.from, 'out', nodeMap);
    const p2 = getPortPosition(e.to, 'in', nodeMap);
    const fromNode = nodeMap.get(e.from);
    const color = (fromNode && NODE_META[fromNode.type]) ? NODE_META[fromNode.type].color : '#5b7cfa';
    const d = typeof buildBezierEdgePath === 'function'
      ? buildBezierEdgePath(p1, p2)
      : `M ${p1.x} ${p1.y} C ${p1.x + Math.max(64, Math.abs(p2.x - p1.x) * 0.5)} ${p1.y}, ${p2.x - Math.max(64, Math.abs(p2.x - p1.x) * 0.5)} ${p2.y}, ${p2.x} ${p2.y}`;

    let path = existingEdgeMap.get(eid);
    if (!path) {
      path = document.createElementNS(ns, 'path');
      path.dataset.edgeId = eid;
      path.setAttribute('data-edge-id', eid);
      path.setAttribute('marker-end', 'url(#edge-arrow-end)');
      path.setAttribute('class', 'edge-path edge-animated');
      path.setAttribute('title', '点击显示断开连线按钮');
      path.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (typeof window !== 'undefined' && typeof window.showEdgeDisconnectButton === 'function') {
          window.showEdgeDisconnectButton(e, ev.clientX, ev.clientY);
        } else {
          const confirmFn = (typeof window !== 'undefined' && typeof window.confirm === 'function') ? window.confirm.bind(window) : null;
          if (confirmFn && !confirmFn('确认断开这条连线？')) return;
          pushHistory();
          state.edges = state.edges.filter(x => x.id !== e.id);
          renderEdges();
          syncTimelineFromGraph(true);
          toast('已断开连线');
        }
      });
      svg.appendChild(path);
    }
    path.setAttribute('d', d);
    path.setAttribute('stroke', color);
  });

  existingEdgeMap.forEach((el, eid) => {
    if (!liveEdgeIds.has(eid)) {
      if (typeof svg.removeChild === 'function') svg.removeChild(el);
      else if (typeof el.remove === 'function') el.remove();
    }
  });

  if (tempWire) {
    const p1 = getPortPosition(tempWire.fromId, 'out', nodeMap);
    const dx = Math.max(50, Math.abs(tempWire.x2 - p1.x) * 0.5);
    const d = `M ${p1.x} ${p1.y} C ${p1.x + dx} ${p1.y}, ${tempWire.x2 - dx} ${tempWire.y2}, ${tempWire.x2} ${tempWire.y2}`;
    if (!tempPath) {
      tempPath = document.createElementNS(ns, 'path');
      tempPath.dataset.tempWire = '1';
      tempPath.setAttribute('data-temp-wire', '1');
      tempPath.setAttribute('stroke', '#38bdf8');
      tempPath.setAttribute('stroke-dasharray', '5 5');
      tempPath.setAttribute('class', 'edge-path');
      svg.appendChild(tempPath);
    }
    tempPath.setAttribute('d', d);
  } else if (tempPath) {
    if (typeof svg.removeChild === 'function') svg.removeChild(tempPath);
    else if (typeof tempPath.remove === 'function') tempPath.remove();
  }
}

function buildCanvasNodeEl(node) {
  const meta = NODE_META[node.type];
  const el = document.createElement('div');
  const isStale = Boolean(node.data && node.data.stale);
  el.className = `node${selectedIds.has(node.id) ? ' selected' : ''}${isStale ? ' node-stale' : ''}`;
  if (isStale) el.dataset.stale = 'true';
  el.id = `node-${node.id}`;
  el.dataset.nodeId = node.id;
  el.style.left = `${node.x}px`;
  el.style.top = `${node.y}px`;
  el.style.width = `${meta.width}px`;

  // Ports
  const portSpec = typeof getNodePortSpec === 'function' ? getNodePortSpec(node.type) : { in: [], out: [] };
  const portIn = document.createElement('div');
  portIn.className = 'port port-in';
  portIn.dataset.nodeId = node.id;
  portIn.dataset.nodeType = node.type;
  portIn.dataset.side = 'in';
  portIn.dataset.acceptTypes = (portSpec.in || []).join(',');
  portIn.title = `输入端口（接收: ${(portSpec.in || []).join('/') || '通用'}）`;
  portIn.addEventListener('mouseup', (e) => {
    if (interaction && interaction.type === 'wire' && interaction.fromId !== node.id) {
      e.stopPropagation();
      connectNodes(interaction.fromId, node.id);
      if (typeof window !== 'undefined' && typeof window.clearPortCompatibilityHighlights === 'function') {
        window.clearPortCompatibilityHighlights();
      }
      interaction = null; tempWire = null; renderEdges();
    }
  });

  const portOut = document.createElement('div');
  portOut.className = 'port port-out';
  portOut.dataset.nodeId = node.id;
  portOut.dataset.nodeType = node.type;
  portOut.dataset.side = 'out';
  portOut.dataset.emitTypes = (portSpec.out || []).join(',');
  portOut.title = `输出端口（输出: ${(portSpec.out || []).join('/') || '通用'}，拖出连线）`;
  portOut.addEventListener('mousedown', (e) => {
    e.stopPropagation();
    const pt = screenToWorld(e.clientX, e.clientY);
    interaction = { type: 'wire', fromId: node.id, fromType: node.type };
    tempWire = { fromId: node.id, x2: pt.x, y2: pt.y };
    if (typeof window !== 'undefined' && typeof window.highlightCompatiblePorts === 'function') {
      window.highlightCompatiblePorts(node.id, node.type);
    }
    renderEdges();
  });

  el.appendChild(portIn);
  el.appendChild(portOut);

  // Header
  const delGuard = _resolveDeleteProtectionForNode(node);
  const header = document.createElement('div');
  header.className = 'node-header';
  header.innerHTML = `
      <div class="node-title-wrap">
        <span class="node-type-bar" style="background:${meta.color}"></span>
        <span class="node-title">${escapeHtml(node.title)}</span>
      </div>
      <div class="node-actions">
        <span class="node-badge">${meta.label}</span>
        <button class="node-icon-btn del nodrag${delGuard.protected ? ' is-disabled' : ''}" title="${escapeAttr(delGuard.protected ? delGuard.reason : '删除节点')}" aria-disabled="${delGuard.protected ? 'true' : 'false'}" ${delGuard.protected ? 'disabled' : ''}>✕</button>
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
  const delBtn = header.querySelector('.del');
  if (delBtn) {
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const liveGuard = _resolveDeleteProtectionForNode(node);
      if (liveGuard.protected) {
        if (typeof toast === 'function') toast(`⚠ ${liveGuard.reason}`);
        if (typeof logActivity === 'function') logActivity(liveGuard.reason, 'warn');
        return;
      }
      deleteNode(node.id);
    });
  }
  header.addEventListener('mousedown', (e) => {
    if (e.target.closest('button') || shouldGuardCanvasDrag(e.target)) return;
    e.stopPropagation();
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      if (selectedIds.has(node.id)) selectedIds.delete(node.id);
      else selectedIds.add(node.id);
    } else if (!selectedIds.has(node.id)) {
      selectedIds = new Set([node.id]);
    }
    document.querySelectorAll('.node, .node-virtual-placeholder').forEach(dom => {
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
    document.querySelectorAll('.node, .node-virtual-placeholder').forEach(dom => {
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
    document.querySelectorAll('.node, .node-virtual-placeholder').forEach(dom => {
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
      document.querySelectorAll('.node, .node-virtual-placeholder').forEach(dom => {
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
  else if (node.type === 'prop_card' && typeof buildPropCardBody === 'function') buildPropCardBody(body, node);
  else if (node.type === 'turnaround_4' && typeof buildTurnaround4Body === 'function') buildTurnaround4Body(body, node);
  else if (node.type === 'anchor_grid' && typeof buildAnchorGridBody === 'function') buildAnchorGridBody(body, node);

  el.appendChild(body);
  applyNodeInputGuards(el);
  return el;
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

  // Sync live focused canvas field (even non-composing) before rebuild/defer checks
  if ((!options || !options.force) && typeof document !== 'undefined' && document.activeElement) {
    const liveCtx = getEventNodeContext(document.activeElement);
    if (liveCtx && liveIds.includes(liveCtx.nodeId)) {
      const sameField = activeEditing.isFocused
        && activeEditing.nodeId === liveCtx.nodeId
        && activeEditing.fieldKey === liveCtx.fieldKey;
      setActiveEditing(captureEditingSnapshot(activeEditing, sameField ? 'input' : 'focus', liveCtx));
    }
  }

  // Defer full innerHTML rebuild while IME composition is active (or external/preserveFocus) on a mounted node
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

  const virtPlan = computeCanvasVirtualizationPlan(options);
  _lastVirtualizationPlan = virtPlan;

  _deferredFullRender = false;
  _isRestoringFocus = true;
  try {
    layer.innerHTML = '';

    state.nodes.forEach(node => {
      const meta = NODE_META[node.type];
      if (virtPlan && virtPlan.placeholderIds.has(String(node.id))) {
        const sized = virtPlan.sizeMap.get(String(node.id));
        const pw = sized ? sized.width : (meta ? meta.width : 280);
        const ph = sized ? sized.height : getFallbackNodeHeight(node);
        layer.appendChild(buildVirtualPlaceholderEl(node, pw, ph));
        return;
      }
      layer.appendChild(buildCanvasNodeEl(node));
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
      <td><input value="${escapeAttr(s.num)}" data-k="num" data-field-key="shot:${idx}:num"></td>
      <td><select data-k="size" data-field-key="shot:${idx}:size">${SHOT_SIZES.map(sz => `<option value="${sz}" ${s.size === sz ? 'selected' : ''}>${sz}</option>`).join('')}</select></td>
      <td><select data-k="move" data-field-key="shot:${idx}:move">${CAMERA_MOVES.map(m => `<option value="${m.id}" ${s.move === m.id ? 'selected' : ''}>${m.label}</option>`).join('')}</select></td>
      <td><input type="number" min="1" max="15" value="${s.duration}" data-k="duration" data-field-key="shot:${idx}:duration"></td>
      <td><input value="${escapeAttr(s.imgPrompt)}" data-k="imgPrompt" data-field-key="shot:${idx}:imgPrompt"></td>
      <td><input value="${escapeAttr(s.sfx || s.vidPrompt || '')}" data-k="sfx" data-field-key="shot:${idx}:sfx"></td>
      <td><button class="node-icon-btn del" title="删除镜头">×</button></td>
    `;
    let _shotDebounceTimer = null;
    const commitShotField = (inp) => {
      const k = inp.dataset.k;
      s[k] = k === 'duration' ? (Math.max(1, Number(inp.value) || 3)) : inp.value;
      saveLocal();
    };
    tr.querySelectorAll('input, select').forEach(inp => {
      inp.addEventListener('input', () => {
        if (_shotDebounceTimer) clearTimeout(_shotDebounceTimer);
        _shotDebounceTimer = setTimeout(() => {
          _shotDebounceTimer = null;
          commitShotField(inp);
        }, 200);
      });
      inp.addEventListener('change', () => {
        if (_shotDebounceTimer) { clearTimeout(_shotDebounceTimer); _shotDebounceTimer = null; }
        commitShotField(inp);
      });
    });
    tr.querySelector('.del').addEventListener('click', () => {
      const confirmFn = (typeof window !== 'undefined' && typeof window.confirm === 'function')
        ? window.confirm.bind(window)
        : null;
      if (confirmFn && !confirmFn(`确认删除镜号「${s.num || idx + 1}」？`)) return;
      pushHistory();
      node.data.shots.splice(idx, 1);
      if (!rerenderSingleNode(node.id)) renderNodes();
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
    const errMsg = settings.geminiKey
      ? '直连 Gemini 分镜生成接口当前未接通，请走网页订阅桥接或后端剧本解析接口（未修改分镜数据）'
      : '未接通内置分镜扩写接口，请使用「+ 新增镜头」或导入剧本 / 走网页订阅桥接（未追加占位镜头）';
    if (typeof logActivity === 'function') logActivity(errMsg, 'err');
    toast(`⚠ ${errMsg}`);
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
    if (!rerenderSingleNode(node.id)) renderNodes();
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
  const ta = body.querySelector('textarea');
  let _textInspTimer = null;
  ta.addEventListener('input', () => {
    node.data.prompt = ta.value;
    saveLocal();
    if (selectedIds.has(node.id)) {
      if (_textInspTimer) clearTimeout(_textInspTimer);
      _textInspTimer = setTimeout(() => {
        _textInspTimer = null;
        if (selectedIds.has(node.id)) renderInspector();
      }, 150);
    }
  });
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
  const rawCachedImg = (mediaCache[node.id] && mediaCache[node.id].imgUrl)
    || (node.data.generated ? generateDemoFrame(node.data.seed || node.id, node.title, ratio) : null);
  const cachedImg = (() => {
    const s = String(rawCachedImg == null ? '' : rawCachedImg).trim();
    if (!s || /[\u0000-\u001f\u007f]/.test(s)) return '';
    if (/^(?:https?:\/\/|data:image\/|blob:)/i.test(s)) return s;
    return '';
  })();
  const imgOverride = typeof normalizeImageEngineOverride === 'function' ? normalizeImageEngineOverride(node.data.engineOverride) : (node.data.engineOverride === 'gpt-image' ? 'gpt-image' : '');
  const imgEngineTag = imgOverride === 'gpt-image' ? 'Override · GPT 生图' : '默认 · Gemini';

  const hasImgApi = isApiConfigured() && Boolean((settings.geminiKey && settings.geminiKey.trim()) || (settings.llmKey && settings.llmKey.trim()));
  body.innerHTML = `
    <div class="media-box ${ratioClass}" title="点击或拖拽本地图片导入">
      ${cachedImg ? `<img src="${escapeAttr(cachedImg)}" alt="${escapeAttr(node.title)}"><span class="media-overlay-tag">${escapeHtml(ratio)}</span>`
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
      <button class="btn btn-sm btn-primary" data-act="gen">${hasImgApi ? 'API 生成图像' : '演示生成图像'}</button>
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
    node.data.ratio = e.target.value; saveLocal(); if (!rerenderSingleNode(node.id)) renderNodes();
  });
  body.querySelector('[data-k=lens]').addEventListener('input', (e) => {
    node.data.lens = e.target.value; saveLocal();
  });
  body.querySelector('[data-act=gen]').addEventListener('click', () => {
    const errMsg = hasImgApi
      ? '画布直连 API 图像生成接口当前未接通，请走网页订阅桥接或后端生成接口（未写入占位帧）'
      : '当前未接通图像生成接口，请使用网页订阅桥接或导入本地图片（未写入占位帧）';
    if (typeof logActivity === 'function') logActivity(errMsg, 'err');
    toast(`⚠ ${errMsg}`);
  });
}

function loadLocalImage(node, file) {
  const reader = new FileReader();
  reader.onload = () => {
    mediaCache[node.id] = Object.assign(mediaCache[node.id] || {}, { imgUrl: reader.result, fileName: file.name });
    node.data.generated = true;
    if (!rerenderSingleNode(node.id)) renderNodes();
    toast(`已导入图片：${file.name}`);
  };
  reader.readAsDataURL(file);
}
