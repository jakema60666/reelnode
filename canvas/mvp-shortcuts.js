/* ReelNode MVP - mvp-shortcuts.js
 * 可配置快捷键系统：
 * - 默认绑定表（保存/撤销/重做/删除/复制/全选/缩放适配/切换 minimap/打开预演台/打开画风/搜索）
 * - localStorage 持久化自定义绑定
 * - 冲突检测（同键绑两动作明确报错并列出冲突双方）
 * - 设置面板 UI（列出动作、点击改键、恢复默认）
 * - IME 组字与输入框聚焦时不触发
 * - 动作执行走 registerAction 回调，未注册动作按键时 status 提示不静默
 * - 导出 window.ReelNodeShortcuts { getBindings, setBinding, reset, registerAction, onAction }
 */
(function (global) {
  'use strict';

  var STORAGE_KEY = 'reelnode_shortcuts_v1';
  var PANEL_ID = 'shortcutsPanelBackdrop';
  var TOAST_ID = 'shortcutsStatusToast';

  var DEFAULT_ACTIONS = Object.freeze([
    { id: 'save',          label: '保存',          desc: '保存当前项目或导出工程数据', defaultCombo: 'Mod+S' },
    { id: 'undo',          label: '撤销',          desc: '撤销上一步画布操作',         defaultCombo: 'Mod+Z' },
    { id: 'redo',          label: '重做',          desc: '重做已撤销的操作',           defaultCombo: 'Mod+Shift+Z' },
    { id: 'delete',        label: '删除',          desc: '删除当前选中的节点',         defaultCombo: 'Delete' },
    { id: 'copy',          label: '复制',          desc: '复制当前选中的节点',         defaultCombo: 'Mod+C' },
    { id: 'selectAll',     label: '全选',          desc: '选中画布中的全部节点',       defaultCombo: 'Mod+A' },
    { id: 'fitView',       label: '缩放适配',      desc: '调整视口以完整显示所有节点', defaultCombo: 'Mod+0' },
    { id: 'toggleMinimap', label: '切换 minimap',  desc: '显示或隐藏画布缩略导航图',   defaultCombo: 'Mod+M' },
    { id: 'openPrevis',    label: '打开预演台',    desc: '打开/切换镜头预演台面板',    defaultCombo: 'Alt+P' },
    { id: 'openStyle',     label: '打开画风',      desc: '打开/切换画风预设面板',      defaultCombo: 'Alt+S' },
    { id: 'search',        label: '搜索',          desc: '打开节点搜索定位弹窗',       defaultCombo: 'Mod+F' },
  ]);

  var ACTION_MAP = {};
  var DEFAULT_BINDINGS = {};
  for (var i = 0; i < DEFAULT_ACTIONS.length; i += 1) {
    ACTION_MAP[DEFAULT_ACTIONS[i].id] = DEFAULT_ACTIONS[i];
    DEFAULT_BINDINGS[DEFAULT_ACTIONS[i].id] = DEFAULT_ACTIONS[i].defaultCombo;
  }

  var bindings = Object.assign({}, DEFAULT_BINDINGS);
  var actionHandlers = Object.create(null);
  var actionListeners = new Set();
  var isComposing = false;
  var capturingActionId = null;
  var panelStatus = { type: 'info', text: '点击任意快捷键按钮开始录制新组合键（Esc 取消）。' };
  var conflictHighlightIds = new Set();
  var toastTimer = null;
  var panelEl = null;

  function isMacPlatform() {
    var nav = global.navigator;
    if (!nav) return false;
    var p = String(nav.platform || nav.userAgent || '').toLowerCase();
    return p.indexOf('mac') >= 0;
  }

  function escapeText(value) {
    if (typeof global.escapeHtml === 'function') return global.escapeHtml(String(value == null ? '' : value));
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normalizeKeyToken(rawKey, rawCode) {
    var key = String(rawKey || '');
    var code = String(rawCode || '');

    if (code && /^Digit[0-9]$/.test(code)) return code.slice(5);
    if (code && /^Key[A-Z]$/.test(code)) return code.slice(3);

    var lower = key.toLowerCase();
    if (lower === 'control' || lower === 'ctrl' || lower === 'meta' || lower === 'cmd' || lower === 'command' || lower === 'shift' || lower === 'alt' || lower === 'option' || lower === 'mod') {
      return '';
    }
    if (lower === ' ' || lower === 'space' || lower === 'spacebar' || code === 'Space') return 'Space';
    if (lower === 'esc' || lower === 'escape') return 'Escape';
    if (lower === 'del' || lower === 'delete') return 'Delete';
    if (lower === 'backspace') return 'Backspace';
    if (lower === 'enter' || lower === 'return') return 'Enter';
    if (lower === 'tab') return 'Tab';
    if (lower === 'arrowup' || lower === 'up') return 'ArrowUp';
    if (lower === 'arrowdown' || lower === 'down') return 'ArrowDown';
    if (lower === 'arrowleft' || lower === 'left') return 'ArrowLeft';
    if (lower === 'arrowright' || lower === 'right') return 'ArrowRight';
    if (lower === 'plus') return '+';
    if (lower === 'minus') return '-';
    if (/^f([1-9]|1[0-2])$/i.test(key)) return key.toUpperCase();
    if (key.length === 1) return key.toUpperCase();
    return key;
  }

  function normalizeCombo(combo) {
    if (typeof combo !== 'string') return '';
    var trimmed = combo.trim();
    if (!trimmed) return '';
    var parts = trimmed.split('+').map(function (p) { return p.trim(); }).filter(Boolean);
    if (!parts.length) return '';

    var hasMod = false;
    var hasAlt = false;
    var hasShift = false;
    var mainKey = '';

    for (var idx = 0; idx < parts.length; idx += 1) {
      var token = parts[idx];
      var lower = token.toLowerCase();
      if (lower === 'mod' || lower === 'ctrl' || lower === 'control' || lower === 'cmd' || lower === 'command' || lower === 'meta') {
        hasMod = true;
      } else if (lower === 'alt' || lower === 'option') {
        hasAlt = true;
      } else if (lower === 'shift') {
        hasShift = true;
      } else {
        var norm = normalizeKeyToken(token, '');
        if (!norm || mainKey) return '';
        mainKey = norm;
      }
    }
    if (!mainKey) return '';

    var out = [];
    if (hasMod) out.push('Mod');
    if (hasAlt) out.push('Alt');
    if (hasShift) out.push('Shift');
    out.push(mainKey);
    return out.join('+');
  }

  function eventToCombo(e) {
    if (!e) return '';
    var mainKey = normalizeKeyToken(e.key, e.code);
    if (!mainKey) return '';
    var out = [];
    if (e.metaKey || e.ctrlKey) out.push('Mod');
    if (e.altKey) out.push('Alt');
    if (e.shiftKey) out.push('Shift');
    out.push(mainKey);
    return out.join('+');
  }

  function formatCombo(combo) {
    var norm = normalizeCombo(combo);
    if (!norm) return '未设置';
    var isMac = isMacPlatform();
    return norm.split('+').map(function (part) {
      if (part === 'Mod') return isMac ? '⌘' : 'Ctrl';
      if (part === 'Alt') return isMac ? '⌥' : 'Alt';
      if (part === 'Shift') return isMac ? '⇧' : 'Shift';
      if (part === 'Delete') return 'Del';
      if (part === 'Backspace') return isMac ? '⌫' : 'Backspace';
      if (part === 'ArrowUp') return '↑';
      if (part === 'ArrowDown') return '↓';
      if (part === 'ArrowLeft') return '←';
      if (part === 'ArrowRight') return '→';
      return part;
    }).join(isMac ? '' : '+');
  }

  function detectConflicts(map) {
    var targetMap = map || bindings;
    var byCombo = Object.create(null);
    var conflicts = [];
    var keys = Object.keys(targetMap);
    for (var idx = 0; idx < keys.length; idx += 1) {
      var actionId = keys[idx];
      var combo = normalizeCombo(targetMap[actionId]);
      if (!combo) continue;
      if (!byCombo[combo]) byCombo[combo] = [];
      byCombo[combo].push(actionId);
    }
    var combos = Object.keys(byCombo);
    for (var c = 0; c < combos.length; c += 1) {
      var group = byCombo[combos[c]];
      if (group.length > 1) {
        conflicts.push({
          combo: combos[c],
          actions: group.slice(),
        });
      }
    }
    return conflicts;
  }

  function findConflict(actionId, combo, map) {
    var norm = normalizeCombo(combo);
    if (!norm) return null;
    var targetMap = map || bindings;
    var keys = Object.keys(targetMap);
    for (var idx = 0; idx < keys.length; idx += 1) {
      var otherId = keys[idx];
      if (otherId === actionId) continue;
      if (normalizeCombo(targetMap[otherId]) === norm) {
        return {
          combo: norm,
          conflictActionId: otherId,
          conflictLabel: ACTION_MAP[otherId] ? ACTION_MAP[otherId].label : otherId,
        };
      }
    }
    return null;
  }

  function setStatus(text, type) {
    panelStatus = { text: String(text || ''), type: type || 'info' };
    if (panelEl) {
      var statusEl = panelEl.querySelector('.rn-sc-status');
      if (statusEl) {
        statusEl.textContent = panelStatus.text;
        statusEl.className = 'rn-sc-status is-' + panelStatus.type;
      }
    }
  }

  function showStatusNotice(text, type) {
    var msg = String(text || '');
    setStatus(msg, type || 'warn');

    if (typeof global.toast === 'function') {
      global.toast(msg);
      return;
    }

    var doc = global.document;
    if (!doc || !doc.body) return;
    var toastEl = doc.getElementById(TOAST_ID);
    if (!toastEl) {
      toastEl = doc.createElement('div');
      toastEl.id = TOAST_ID;
      toastEl.className = 'rn-sc-toast';
      toastEl.setAttribute('role', 'status');
      toastEl.setAttribute('aria-live', 'polite');
      doc.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.className = 'rn-sc-toast is-visible is-' + (type || 'warn');
    if (toastTimer !== null) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.remove('is-visible');
      toastTimer = null;
    }, 2600);
  }

  function saveToStorage() {
    try {
      if (!global.localStorage) return false;
      var custom = {};
      for (var idx = 0; idx < DEFAULT_ACTIONS.length; idx += 1) {
        var id = DEFAULT_ACTIONS[idx].id;
        if (bindings[id] !== DEFAULT_BINDINGS[id]) {
          custom[id] = bindings[id];
        }
      }
      if (Object.keys(custom).length === 0) {
        global.localStorage.removeItem(STORAGE_KEY);
      } else {
        global.localStorage.setItem(STORAGE_KEY, JSON.stringify(custom));
      }
      return true;
    } catch (err) {
      setStatus('快捷键保存失败：' + (err && err.message ? err.message : '存储不可用'), 'error');
      return false;
    }
  }

  function loadFromStorage() {
    bindings = Object.assign({}, DEFAULT_BINDINGS);
    conflictHighlightIds.clear();
    try {
      if (!global.localStorage) return;
      var raw = global.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setStatus('已忽略格式损坏的本地快捷键配置，已恢复默认。', 'warn');
        return;
      }
      var next = Object.assign({}, DEFAULT_BINDINGS);
      var skipped = [];
      var keys = Object.keys(parsed);
      for (var idx = 0; idx < keys.length; idx += 1) {
        var id = keys[idx];
        if (!ACTION_MAP[id]) continue;
        var norm = normalizeCombo(parsed[id]);
        if (!norm) {
          skipped.push(id);
          continue;
        }
        next[id] = norm;
      }
      var conflicts = detectConflicts(next);
      if (conflicts.length > 0) {
        var summary = conflicts.map(function (c) {
          var names = c.actions.map(function (aid) {
            return ACTION_MAP[aid] ? ACTION_MAP[aid].label : aid;
          }).join(' / ');
          return formatCombo(c.combo) + '（' + names + '）';
        }).join('；');
        setStatus('检测到本地快捷键冲突，已回退默认：' + summary, 'error');
        return;
      }
      bindings = next;
      if (skipped.length > 0) {
        setStatus('已跳过无效快捷键项：' + skipped.join('、'), 'warn');
      }
    } catch (err) {
      setStatus('读取本地快捷键配置失败，已使用默认：' + (err && err.message ? err.message : '解析异常'), 'warn');
    }
  }

  function isEditableTarget(target) {
    var doc = global.document;
    var nodes = [target, doc && doc.activeElement];
    for (var i = 0; i < nodes.length; i += 1) {
      var el = nodes[i];
      if (!el || el.nodeType !== 1) continue;
      var tag = String(el.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (el.isContentEditable) return true;
      if (typeof el.getAttribute === 'function') {
        var ce = el.getAttribute('contenteditable');
        if (ce !== null && ce !== 'false') return true;
        if (el.getAttribute('role') === 'textbox') return true;
      }
      if (typeof el.closest === 'function' && el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="textbox"]')) {
        return true;
      }
    }
    return false;
  }

  function isImeComposing(e) {
    if (isComposing) return true;
    if (e && (e.isComposing || e.keyCode === 229 || e.key === 'Process')) return true;
    if (typeof global.isActiveEditingComposing === 'function' && global.isActiveEditingComposing()) return true;
    return false;
  }

  function getBindings() {
    var out = {};
    for (var idx = 0; idx < DEFAULT_ACTIONS.length; idx += 1) {
      var id = DEFAULT_ACTIONS[idx].id;
      out[id] = bindings[id];
    }
    return out;
  }

  function setBinding(actionId, combo) {
    var id = String(actionId || '').trim();
    if (!ACTION_MAP[id]) {
      var unknownErr = {
        ok: false,
        code: 'UNKNOWN_ACTION',
        actionId: id,
        message: '未知快捷键动作：' + id,
      };
      setStatus(unknownErr.message, 'error');
      return unknownErr;
    }
    var norm = normalizeCombo(combo);
    if (!norm) {
      var invalidErr = {
        ok: false,
        code: 'INVALID_COMBO',
        actionId: id,
        message: '无效的快捷键组合：' + String(combo || ''),
      };
      setStatus(invalidErr.message, 'error');
      return invalidErr;
    }

    var conflict = findConflict(id, norm, bindings);
    if (conflict) {
      var actionLabel = ACTION_MAP[id].label;
      conflictHighlightIds.clear();
      conflictHighlightIds.add(id);
      conflictHighlightIds.add(conflict.conflictActionId);
      var msg = '快捷键冲突：' + formatCombo(norm) + ' 已绑定「' + conflict.conflictLabel + '」（' + conflict.conflictActionId + '），无法同时绑定「' + actionLabel + '」（' + id + '）';
      var errResult = {
        ok: false,
        code: 'SHORTCUT_CONFLICT',
        combo: norm,
        actionId: id,
        actionLabel: actionLabel,
        conflictActionId: conflict.conflictActionId,
        conflictLabel: conflict.conflictLabel,
        message: msg,
      };
      setStatus(msg, 'error');
      renderPanelList();
      return errResult;
    }

    conflictHighlightIds.clear();
    bindings[id] = norm;
    var persisted = saveToStorage();
    if (persisted) {
      setStatus('已将「' + ACTION_MAP[id].label + '」快捷键更新为 ' + formatCombo(norm), 'ok');
    }
    renderPanelList();
    return {
      ok: true,
      actionId: id,
      combo: norm,
      display: formatCombo(norm),
      persisted: persisted,
    };
  }

  function reset(actionId) {
    conflictHighlightIds.clear();
    capturingActionId = null;

    if (actionId !== undefined && actionId !== null && String(actionId).trim() !== '') {
      var id = String(actionId).trim();
      if (!ACTION_MAP[id]) {
        var unknownErr = { ok: false, code: 'UNKNOWN_ACTION', actionId: id, message: '未知快捷键动作：' + id };
        setStatus(unknownErr.message, 'error');
        return unknownErr;
      }
      var res = setBinding(id, DEFAULT_BINDINGS[id]);
      if (res.ok) {
        setStatus('已将「' + ACTION_MAP[id].label + '」恢复默认：' + formatCombo(DEFAULT_BINDINGS[id]), 'ok');
      }
      return res;
    }

    bindings = Object.assign({}, DEFAULT_BINDINGS);
    var persisted = saveToStorage();
    setStatus(persisted ? '已恢复全部默认快捷键。' : '已恢复内存中的默认快捷键（存储不可用）。', persisted ? 'ok' : 'warn');
    renderPanelList();
    return { ok: true, bindings: getBindings() };
  }

  function registerAction(actionId, handler) {
    var id = String(actionId || '').trim();
    if (!ACTION_MAP[id]) {
      throw new TypeError('Unknown shortcut action: ' + id);
    }
    if (handler === null || handler === undefined) {
      delete actionHandlers[id];
      renderPanelList();
      return function () {};
    }
    if (typeof handler !== 'function') {
      throw new TypeError('Shortcut action handler must be a function');
    }
    actionHandlers[id] = handler;
    renderPanelList();
    return function unregister() {
      if (actionHandlers[id] === handler) {
        delete actionHandlers[id];
        renderPanelList();
      }
    };
  }

  function onAction(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('onAction listener must be a function');
    }
    actionListeners.add(listener);
    return function unsubscribe() {
      actionListeners.delete(listener);
    };
  }

  function findActionByCombo(combo) {
    var norm = normalizeCombo(combo);
    if (!norm) return null;
    for (var idx = 0; idx < DEFAULT_ACTIONS.length; idx += 1) {
      var id = DEFAULT_ACTIONS[idx].id;
      if (normalizeCombo(bindings[id]) === norm) return id;
    }
    return null;
  }

  function dispatchAction(actionId, event) {
    var meta = ACTION_MAP[actionId];
    var handler = actionHandlers[actionId];
    var payload = {
      id: actionId,
      label: meta ? meta.label : actionId,
      combo: bindings[actionId] || '',
      registered: typeof handler === 'function',
    };

    actionListeners.forEach(function (listener) {
      try {
        listener(actionId, event, payload);
      } catch (err) {
        showStatusNotice('快捷键监听器执行异常：' + (err && err.message ? err.message : String(err)), 'error');
      }
    });

    if (typeof handler !== 'function') {
      showStatusNotice('快捷键「' + payload.label + '」（' + formatCombo(payload.combo) + '）尚未绑定动作处理函数', 'warn');
      return false;
    }

    try {
      handler(event, payload);
      return true;
    } catch (err) {
      showStatusNotice('执行「' + payload.label + '」失败：' + (err && err.message ? err.message : String(err)), 'error');
      return false;
    }
  }

  function renderPanelList() {
    if (!panelEl) return;
    var listEl = panelEl.querySelector('.rn-sc-list');
    if (!listEl) return;
    var html = '';
    for (var idx = 0; idx < DEFAULT_ACTIONS.length; idx += 1) {
      var item = DEFAULT_ACTIONS[idx];
      var combo = bindings[item.id];
      var isCustom = combo !== item.defaultCombo;
      var isCapturing = capturingActionId === item.id;
      var isConflict = conflictHighlightIds.has(item.id);
      var isRegistered = typeof actionHandlers[item.id] === 'function';
      var rowCls = 'rn-sc-row'
        + (isCapturing ? ' is-capturing' : '')
        + (isConflict ? ' is-conflict' : '');
      html += '<div class="' + rowCls + '" data-action-id="' + escapeText(item.id) + '">'
        + '<div class="rn-sc-meta">'
        + '<div class="rn-sc-label-line">'
        + '<span class="rn-sc-label">' + escapeText(item.label) + '</span>'
        + (isCustom ? '<span class="rn-sc-tag is-custom">自定义</span>' : '')
        + (!isRegistered ? '<span class="rn-sc-tag is-unregistered">未注册</span>' : '')
        + '</div>'
        + '<div class="rn-sc-desc">' + escapeText(item.desc) + '</div>'
        + '</div>'
        + '<div class="rn-sc-controls">'
        + '<button type="button" class="rn-sc-keybtn' + (isCapturing ? ' is-capturing' : '') + '" data-rebind="' + escapeText(item.id) + '" aria-label="修改' + escapeText(item.label) + '快捷键">'
        + (isCapturing ? '请按组合键…' : '<kbd class="rn-sc-kbd">' + escapeText(formatCombo(combo)) + '</kbd>')
        + '</button>'
        + (isCustom
          ? '<button type="button" class="rn-sc-row-reset" data-reset-one="' + escapeText(item.id) + '" title="恢复默认（' + escapeText(formatCombo(item.defaultCombo)) + '）">重置</button>'
          : '')
        + '</div>'
        + '</div>';
    }
    listEl.innerHTML = html;
  }

  function ensurePanel() {
    var doc = global.document;
    if (!doc || !doc.body) return null;
    if (panelEl) return panelEl;

    var existing = doc.getElementById(PANEL_ID);
    if (existing) {
      panelEl = existing;
      return panelEl;
    }

    var backdrop = doc.createElement('div');
    backdrop.id = PANEL_ID;
    backdrop.className = 'rn-sc-backdrop';
    backdrop.setAttribute('hidden', '');
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-labelledby', 'rnScPanelTitle');
    backdrop.innerHTML = ''
      + '<div class="rn-sc-panel">'
      + '  <div class="rn-sc-header">'
      + '    <div>'
      + '      <h3 id="rnScPanelTitle" class="rn-sc-title">快捷键设置</h3>'
      + '      <div class="rn-sc-subtitle">点击键位即可重绑 · 配置自动保存到本地</div>'
      + '    </div>'
      + '    <button type="button" class="rn-sc-close" data-sc-close aria-label="关闭快捷键设置">✕</button>'
      + '  </div>'
      + '  <div class="rn-sc-status is-info" role="status" aria-live="polite"></div>'
      + '  <div class="rn-sc-list"></div>'
      + '  <div class="rn-sc-footer">'
      + '    <span class="rn-sc-hint">输入框聚焦或 IME 组字期间自动停用快捷键</span>'
      + '    <div class="rn-sc-footer-actions">'
      + '      <button type="button" class="rn-sc-btn" data-sc-reset-all>恢复默认</button>'
      + '      <button type="button" class="rn-sc-btn is-primary" data-sc-close>完成</button>'
      + '    </div>'
      + '  </div>'
      + '</div>';

    backdrop.addEventListener('click', function (e) {
      var target = e.target;
      if (target === backdrop) {
        closePanel();
        return;
      }
      if (target.closest('[data-sc-close]')) {
        closePanel();
        return;
      }
      if (target.closest('[data-sc-reset-all]')) {
        reset();
        return;
      }
      var rebindBtn = target.closest('[data-rebind]');
      if (rebindBtn) {
        var id = rebindBtn.getAttribute('data-rebind');
        if (capturingActionId === id) {
          capturingActionId = null;
          setStatus('已取消录制快捷键。', 'info');
        } else {
          capturingActionId = id;
          conflictHighlightIds.clear();
          var label = ACTION_MAP[id] ? ACTION_MAP[id].label : id;
          setStatus('正在录制「' + label + '」的新快捷键，请按下按键组合（Esc 取消）。', 'info');
        }
        renderPanelList();
        return;
      }
      var resetOneBtn = target.closest('[data-reset-one]');
      if (resetOneBtn) {
        reset(resetOneBtn.getAttribute('data-reset-one'));
      }
    });

    doc.body.appendChild(backdrop);
    panelEl = backdrop;
    renderPanelList();
    setStatus(panelStatus.text, panelStatus.type);
    return panelEl;
  }

  function openPanel() {
    var el = ensurePanel();
    if (!el) return;
    capturingActionId = null;
    el.removeAttribute('hidden');
    renderPanelList();
    setStatus(panelStatus.text, panelStatus.type);
  }

  function closePanel() {
    capturingActionId = null;
    if (panelEl) {
      panelEl.setAttribute('hidden', '');
    }
  }

  function togglePanel() {
    if (panelEl && !panelEl.hasAttribute('hidden')) closePanel();
    else openPanel();
  }

  function handleKeydown(e) {
    if (!e || isImeComposing(e)) return;

    if (capturingActionId) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        capturingActionId = null;
        setStatus('已取消录制快捷键。', 'info');
        renderPanelList();
        return;
      }
      var captured = eventToCombo(e);
      if (!captured) {
        // 仅按下了修饰键，等待主按键。
        return;
      }
      var targetAction = capturingActionId;
      var result = setBinding(targetAction, captured);
      if (result.ok) {
        capturingActionId = null;
        renderPanelList();
      }
      return;
    }

    if (isEditableTarget(e.target)) return;

    var combo = eventToCombo(e);
    if (!combo) return;
    var actionId = findActionByCombo(combo);
    if (!actionId) return;

    e.preventDefault();
    dispatchAction(actionId, e);
  }

  function bindGlobalListeners() {
    var doc = global.document;
    if (!global.addEventListener || !doc || !doc.addEventListener) return;

    doc.addEventListener('compositionstart', function () {
      isComposing = true;
    }, true);
    doc.addEventListener('compositionend', function () {
      isComposing = false;
    }, true);
    global.addEventListener('keydown', handleKeydown, true);

    var trigger = doc.getElementById('shortcutsPill') || doc.querySelector('[data-shortcuts-trigger]');
    if (trigger && trigger.dataset && trigger.dataset.rnScBound !== '1') {
      trigger.dataset.rnScBound = '1';
      trigger.addEventListener('click', togglePanel);
    }
  }

  loadFromStorage();
  if (global.document && global.document.readyState === 'loading') {
    global.document.addEventListener('DOMContentLoaded', bindGlobalListeners);
  } else {
    bindGlobalListeners();
  }

  global.ReelNodeShortcuts = Object.freeze({
    getBindings: getBindings,
    setBinding: setBinding,
    reset: reset,
    registerAction: registerAction,
    onAction: onAction,
    openPanel: openPanel,
    closePanel: closePanel,
    togglePanel: togglePanel,
    detectConflicts: function () { return detectConflicts(bindings); },
  });
})(typeof window !== 'undefined' ? window : globalThis);
