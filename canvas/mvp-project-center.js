/**
 * ReelNode: Project Center UI (multi-project + series → episode hierarchy).
 *
 * Zero-dependency classic-script IIFE (ES2017). Attaches to the top-bar pill
 * `#projectCenterPill` and renders a self-built dark panel (`pc-*` classes,
 * styled by `canvas/mvp-project-center.css`).
 *
 * Features:
 *  - project list (name / series · episode / node count / updated time, current highlighted)
 *  - create / rename / duplicate / soft-delete (trash) / restore from trash
 *  - series list (name / episode count / style pack), create series, new episode under a series
 *  - promote the current single project into the first episode of a new series
 *  - switch project: persists via ReelNodeEnvelope.syncProjectId + canvas blob, then reloads
 *
 * Every dynamic string rendered into HTML goes through escapeHtml(). Network
 * failures are surfaced inside the panel (never swallowed silently).
 */
(function initReelNodeProjectCenter(global) {
  'use strict';

  if (!global || typeof document === 'undefined') return;

  var ACTIVE_PROJECT_KEY = 'reelnode_active_project_id_v1';
  var CANVAS_STORAGE_KEY = 'reelnode_studio_mvp_v3';
  var DEFAULT_ENVELOPE_PREFIX = 'reelnode_project_envelope_v1::';
  var PENDING_SWITCH_KEY = 'reelnode_pc_pending_switch_v1';
  var ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
  var API_ROOT = '/api/project-center';

  var ui = {
    overlay: null,
    panel: null,
    body: null,
    errorBox: null,
    statusBox: null,
    data: { projects: [], series: [] },
    showTrash: false,
    showArchived: false,
    searchHits: null,
    searchQuery: '',
    busy: false,
    loaded: false,
    lastError: '',
  };

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isSafeId(id) {
    return typeof id === 'string' && ID_RE.test(id);
  }

  function safeStorage() {
    try {
      return global.localStorage || null;
    } catch (e) {
      return null;
    }
  }

  function safeSession() {
    try {
      return global.sessionStorage || null;
    } catch (e) {
      return null;
    }
  }

  function parseJson(raw) {
    if (raw == null) return null;
    try {
      return JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }

  function getCanvasState() {
    try {
      // `state` is the top-level runtime binding declared by mvp-core.js.
      // eslint-disable-next-line no-undef
      if (typeof state === 'object' && state) return state;
    } catch (e) { /* ignore */ }
    return null;
  }

  function currentProjectId() {
    try {
      if (typeof global.getCurrentProjectId === 'function') {
        var id = String(global.getCurrentProjectId() || '').trim();
        if (id) return id;
      }
    } catch (e) { /* ignore */ }
    var st = safeStorage();
    if (st) {
      try {
        var saved = String(st.getItem(ACTIVE_PROJECT_KEY) || '').trim();
        if (saved) return saved;
      } catch (e2) { /* ignore */ }
    }
    return 'default';
  }

  function isHttpOrigin() {
    return Boolean(global.location && /^https?:$/.test(global.location.protocol));
  }

  function apiBase() {
    if (typeof global.getSafeLocalBackendBase === 'function') {
      try {
        return String(global.getSafeLocalBackendBase({ silent: true }) || '');
      } catch (e) {
        return '';
      }
    }
    if (isHttpOrigin()) return String(global.location.origin || '').replace(/\/+$/, '');
    return '';
  }

  function notify(msg) {
    try {
      if (typeof global.toast === 'function') { global.toast(msg); return; }
      if (typeof global.showToast === 'function') { global.showToast(msg); return; }
    } catch (e) { /* ignore */ }
  }

  function logActivitySafe(msg, level) {
    try {
      if (typeof global.logActivity === 'function') global.logActivity(msg, level);
    } catch (e) { /* ignore */ }
  }

  function formatTime(value) {
    if (!value) return '—';
    var d = new Date(value);
    if (isNaN(d.getTime())) return '—';
    var pad = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
      + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function displayName(project) {
    if (!project) return '';
    var name = String(project.name || '').trim();
    if (name) return name;
    return project.id === 'default' ? '默认项目' : String(project.id || '');
  }

  function findProject(id) {
    var list = ui.data.projects || [];
    for (var i = 0; i < list.length; i += 1) {
      if (list[i] && list[i].id === id) return list[i];
    }
    return null;
  }

  function findSeries(id) {
    var list = ui.data.series || [];
    for (var i = 0; i < list.length; i += 1) {
      if (list[i] && list[i].id === id) return list[i];
    }
    return null;
  }

  function errorMessageFrom(data, status) {
    if (data && typeof data === 'object') {
      var code = data.code ? String(data.code) : '';
      var msg = data.message || data.error || '';
      if (code && msg) return code + '：' + msg;
      if (msg) return String(msg);
      if (code) return code;
    }
    return 'HTTP ' + status;
  }

  async function api(method, path, body) {
    if (!isHttpOrigin() && !apiBase()) {
      var offline = new Error('项目中心需要本机后端（npm run server 后通过 http://<host>:8787 打开）');
      offline.code = 'OFFLINE_PROTOCOL';
      throw offline;
    }
    var opts = { method: method, headers: { Accept: 'application/json' } };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    var res;
    try {
      res = await fetch(apiBase() + path, opts);
    } catch (netErr) {
      var e = new Error('后端不可达：' + (netErr && netErr.message ? netErr.message : '网络错误'));
      e.code = 'NETWORK_ERROR';
      throw e;
    }
    var data = null;
    try {
      data = await res.json();
    } catch (parseErr) {
      data = null;
    }
    if (!res.ok || (data && data.ok === false)) {
      var err = new Error(errorMessageFrom(data, res.status));
      err.status = res.status;
      err.code = data && data.code ? String(data.code) : 'HTTP_' + res.status;
      throw err;
    }
    return data || {};
  }

  // ---------------------------------------------------------------------------
  // Pill
  // ---------------------------------------------------------------------------

  function updatePill() {
    var pill = document.getElementById('projectCenterPill');
    if (!pill) return;
    var pid = currentProjectId();
    var proj = findProject(pid);
    var name = proj ? displayName(proj) : (pid === 'default' ? '默认项目' : pid);
    var label = '项目：' + name;
    if (proj && proj.seriesId) {
      var s = findSeries(proj.seriesId);
      if (s && proj.episodeNumber) label += ' · 第' + proj.episodeNumber + '集';
    }
    pill.textContent = label;
    pill.classList.toggle('pc-pill-error', Boolean(ui.lastError));
    pill.setAttribute('title', ui.lastError
      ? '项目中心：' + ui.lastError + '（点击打开查看）'
      : '项目中心：多项目列表/新建/切换/改名/复制/软删，系列→集层级新集自动带 cast/画风/声线');
  }

  // ---------------------------------------------------------------------------
  // Data
  // ---------------------------------------------------------------------------

  async function refresh() {
    setStatus('加载中…');
    try {
      var data = await api('GET', API_ROOT + '?includeArchived=1' + (ui.showTrash ? '&includeTrashed=1' : ''));
      ui.data = {
        projects: Array.isArray(data.projects) ? data.projects : [],
        series: Array.isArray(data.series) ? data.series : [],
      };
      ui.loaded = true;
      ui.lastError = '';
      setError('');
      setStatus('');
    } catch (err) {
      ui.lastError = err && err.message ? err.message : String(err);
      setError('读取项目中心失败：' + ui.lastError);
      setStatus('');
    }
    updatePill();
    render();
  }

  // ---------------------------------------------------------------------------
  // Panel DOM
  // ---------------------------------------------------------------------------

  function ensurePanel() {
    if (ui.overlay) return;
    var overlay = document.createElement('div');
    overlay.className = 'pc-overlay';
    overlay.setAttribute('hidden', '');
    overlay.innerHTML = ''
      + '<div class="pc-panel" role="dialog" aria-modal="true" aria-labelledby="pcPanelTitle">'
      + '  <div class="pc-head">'
      + '    <div class="pc-title" id="pcPanelTitle">项目中心</div>'
      + '    <div class="pc-head-actions">'
      + '      <span class="pc-status" data-pc-role="status"></span>'
      + '      <button type="button" class="pc-btn pc-btn-ghost" data-pc-action="refresh" title="刷新列表">刷新</button>'
      + '      <button type="button" class="pc-btn pc-btn-ghost pc-close" data-pc-action="close" aria-label="关闭">✕</button>'
      + '    </div>'
      + '  </div>'
      + '  <div class="pc-error" data-pc-role="error" hidden></div>'
      + '  <div class="pc-body" data-pc-role="body"></div>'
      + '</div>';
    document.body.appendChild(overlay);
    ui.overlay = overlay;
    ui.panel = overlay.querySelector('.pc-panel');
    ui.body = overlay.querySelector('[data-pc-role="body"]');
    ui.errorBox = overlay.querySelector('[data-pc-role="error"]');
    ui.statusBox = overlay.querySelector('[data-pc-role="status"]');

    overlay.addEventListener('click', function (ev) {
      if (ev.target === overlay) { close(); return; }
      var btn = ev.target && ev.target.closest ? ev.target.closest('[data-pc-action]') : null;
      if (!btn || !overlay.contains(btn)) return;
      ev.preventDefault();
      handleAction(btn.getAttribute('data-pc-action'), btn);
    });
    overlay.addEventListener('submit', function (ev) {
      var form = ev.target;
      if (!form || !form.getAttribute) return;
      ev.preventDefault();
      if (form.getAttribute('data-pc-form') === 'new-series') createSeriesFromForm(form);
      if (form.getAttribute('data-pc-form') === 'search') searchFromForm(form);
    });
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && isOpen()) close();
    });
  }

  function isOpen() {
    return Boolean(ui.overlay && !ui.overlay.hasAttribute('hidden'));
  }

  function open() {
    ensurePanel();
    ui.overlay.removeAttribute('hidden');
    render();
    refresh();
  }

  function close() {
    if (ui.overlay) ui.overlay.setAttribute('hidden', '');
  }

  function setError(msg) {
    if (!ui.errorBox) return;
    if (msg) {
      ui.errorBox.textContent = msg;
      ui.errorBox.removeAttribute('hidden');
    } else {
      ui.errorBox.textContent = '';
      ui.errorBox.setAttribute('hidden', '');
    }
  }

  function setStatus(msg) {
    if (ui.statusBox) ui.statusBox.textContent = msg || '';
  }

  function setBusy(flag) {
    ui.busy = Boolean(flag);
    if (!ui.panel) return;
    ui.panel.classList.toggle('pc-busy', ui.busy);
    var btns = ui.panel.querySelectorAll('button, input');
    for (var i = 0; i < btns.length; i += 1) {
      if (btns[i].getAttribute('data-pc-action') === 'close') continue;
      btns[i].disabled = ui.busy;
    }
  }

  function seriesLabelFor(project) {
    if (!project || !project.seriesId) return '';
    var s = findSeries(project.seriesId);
    var sName = s ? (s.name || s.id) : project.seriesId;
    return project.episodeNumber ? (sName + ' · 第' + project.episodeNumber + '集') : sName;
  }

  function renderProjectRow(p, currentId) {
    var isCurrent = p.id === currentId;
    var trashed = p.status === 'trashed';
    var seriesLabel = seriesLabelFor(p);
    var nodeCount = Number(p.nodeCount);
    var updated = p.canvasUpdatedAt || p.updatedAt || p.lastOpenedAt;
    var cls = 'pc-row' + (isCurrent ? ' pc-row-current' : '') + (trashed ? ' pc-row-trashed' : '');
    var id = escapeHtml(p.id);
    var actions = '';
    if (trashed) {
      actions += '<button type="button" class="pc-btn" data-pc-action="restore" data-id="' + id + '">恢复</button>';
    } else {
      if (!isCurrent) {
        actions += '<button type="button" class="pc-btn pc-btn-primary" data-pc-action="switch" data-id="' + id + '">打开</button>';
      }
      actions += '<button type="button" class="pc-btn" data-pc-action="favorite" data-id="' + id + '">' + (p.favorite ? '★ 已收藏' : '☆ 收藏') + '</button>';
      actions += '<button type="button" class="pc-btn" data-pc-action="rename" data-id="' + id + '">改名</button>';
      actions += p.status === 'archived'
        ? '<button type="button" class="pc-btn" data-pc-action="unarchive" data-id="' + id + '">取消归档</button>'
        : '<button type="button" class="pc-btn" data-pc-action="archive" data-id="' + id + '">归档</button>';
      actions += '<button type="button" class="pc-btn" data-pc-action="duplicate" data-id="' + id + '">复制</button>';
      if (p.id !== 'default') {
        actions += '<button type="button" class="pc-btn pc-btn-danger" data-pc-action="trash" data-id="' + id + '">删除</button>';
      }
    }
    return ''
      + '<li class="' + cls + '" data-id="' + id + '">'
      + '  <div class="pc-row-main">'
      + '    <div class="pc-row-title">'
      + '      <span class="pc-name" title="' + id + '">' + escapeHtml(displayName(p)) + '</span>'
      + (isCurrent ? '<span class="pc-tag pc-tag-current">当前</span>' : '')
      + (trashed ? '<span class="pc-tag pc-tag-trash">回收站</span>' : '')
      + (p.favorite ? '<span class="pc-tag">★ 收藏</span>' : '')
      + (p.status === 'archived' ? '<span class="pc-tag">已归档</span>' : '')
      + (seriesLabel ? '<span class="pc-tag pc-tag-series">' + escapeHtml(seriesLabel) + '</span>' : '')
      + '    </div>'
      + '    <div class="pc-row-meta">'
      + '      <span>' + escapeHtml(isFinite(nodeCount) ? nodeCount : 0) + ' 节点</span>'
      + '      <span>更新 ' + escapeHtml(formatTime(updated)) + '</span>'
      + (p.description ? '<span class="pc-desc">' + escapeHtml(p.description) + '</span>' : '')
      + '    </div>'
      + '  </div>'
      + '  <div class="pc-row-actions">' + actions + '</div>'
      + '</li>';
  }

  function renderSeriesRow(s, currentId) {
    var id = escapeHtml(s.id);
    var episodes = Array.isArray(s.episodes) ? s.episodes.slice() : [];
    episodes.sort(function (a, b) { return (Number(a.episodeNumber) || 0) - (Number(b.episodeNumber) || 0); });
    var visibleEpisodes = episodes.filter(function (ep) { return ui.showTrash || ep.status !== 'trashed'; });
    var count = Number(s.episodeCount);
    if (!isFinite(count)) count = visibleEpisodes.filter(function (ep) { return ep.status !== 'trashed'; }).length;
    var castCount = Array.isArray(s.cast) ? s.cast.length : 0;
    var epHtml = visibleEpisodes.length
      ? visibleEpisodes.map(function (ep) {
        var isCur = ep.id === currentId;
        var trashed = ep.status === 'trashed';
        var label = '第' + (Number(ep.episodeNumber) || '?') + '集' + (ep.name ? ' · ' + ep.name : '');
        var epCls = 'pc-ep' + (isCur ? ' pc-ep-current' : '') + (trashed ? ' pc-ep-trashed' : '');
        if (isCur || trashed || !isSafeId(ep.id)) {
          return '<span class="' + epCls + '">' + escapeHtml(label) + (trashed ? '（回收站）' : '') + '</span>';
        }
        return '<button type="button" class="' + epCls + '" data-pc-action="switch" data-id="'
          + escapeHtml(ep.id) + '" title="打开该集">' + escapeHtml(label) + '</button>';
      }).join('')
      : '<span class="pc-empty-inline">暂无集</span>';
    return ''
      + '<li class="pc-row pc-series-row" data-id="' + id + '">'
      + '  <div class="pc-row-main">'
      + '    <div class="pc-row-title">'
      + '      <span class="pc-name" title="' + id + '">' + escapeHtml(s.name || s.id) + '</span>'
      + '      <span class="pc-tag">' + escapeHtml(count) + ' 集</span>'
      + (s.stylePackId ? '<span class="pc-tag pc-tag-style">画风 ' + escapeHtml(s.stylePackId) + '</span>' : '<span class="pc-tag pc-tag-muted">画风未设</span>')
      + (s.aspectRatio ? '<span class="pc-tag pc-tag-muted">' + escapeHtml(s.aspectRatio) + '</span>' : '')
      + (castCount ? '<span class="pc-tag pc-tag-muted">' + escapeHtml(castCount) + ' 角色</span>' : '')
      + '    </div>'
      + '    <div class="pc-episodes">' + epHtml + '</div>'
      + '  </div>'
      + '  <div class="pc-row-actions">'
      + '    <button type="button" class="pc-btn pc-btn-primary" data-pc-action="new-episode" data-id="' + id + '">新建集</button>'
      + '    <button type="button" class="pc-btn" data-pc-action="rename-series" data-id="' + id + '">改名</button>'
      + '    <button type="button" class="pc-btn" data-pc-action="style-series" data-id="' + id + '">画风</button>'
      + '  </div>'
      + '</li>';
  }

  function render() {
    if (!ui.body) return;
    var currentId = currentProjectId();
    var projects = (ui.data.projects || []).filter(function (p) { return p && p.id; });
    var active = projects.filter(function (p) { return p.status !== 'trashed' && (ui.showArchived || p.status !== 'archived'); });
    var trashed = projects.filter(function (p) { return p.status === 'trashed'; });
    var series = (ui.data.series || []).filter(function (s) { return s && s.id; });
    var currentProj = findProject(currentId);
    var canPromote = Boolean(currentProj && !currentProj.seriesId && currentProj.status !== 'trashed');

    var projectList = active.length
      ? '<ul class="pc-list">' + active.map(function (p) { return renderProjectRow(p, currentId); }).join('') + '</ul>'
      : '<div class="pc-empty">' + (ui.loaded ? '暂无项目' : '尚未加载') + '</div>';

    var trashHtml = '';
    if (ui.showTrash) {
      trashHtml = '<div class="pc-subtitle">回收站</div>' + (trashed.length
        ? '<ul class="pc-list">' + trashed.map(function (p) { return renderProjectRow(p, currentId); }).join('') + '</ul>'
        : '<div class="pc-empty">回收站为空</div>');
    }

    var seriesList = series.length
      ? '<ul class="pc-list">' + series.map(function (s) { return renderSeriesRow(s, currentId); }).join('') + '</ul>'
      : '<div class="pc-empty">' + (ui.loaded ? '暂无系列' : '尚未加载') + '</div>';

    var searchHtml = '<section class="pc-section"><div class="pc-section-head"><div class="pc-section-title">跨项目搜索</div></div>'
      + '<form class="pc-form" data-pc-form="search" autocomplete="off">'
      + '<input class="pc-input" name="q" type="text" maxlength="120" placeholder="搜项目 / 系列 / 节点文本" value="' + escapeHtml(ui.searchQuery || '') + '" />'
      + '<button type="submit" class="pc-btn pc-btn-primary">搜索</button></form>'
      + (Array.isArray(ui.searchHits)
        ? (ui.searchHits.length
          ? '<ul class="pc-list">' + ui.searchHits.map(function (h) {
              return '<li class="pc-row"><div class="pc-row-main"><div class="pc-row-title"><span class="pc-name">'
                + escapeHtml(h.title || h.projectName || '') + '</span><span class="pc-tag">'
                + escapeHtml(h.kind === 'node' ? '节点' : '项目') + '</span></div>'
                + '<div class="pc-row-meta"><span>' + escapeHtml(h.projectName || '') + '</span><span>'
                + escapeHtml(h.snippet || '') + '</span></div></div>'
                + '<div class="pc-row-actions"><button type="button" class="pc-btn" data-pc-action="switch" data-id="'
                + escapeHtml(h.projectId) + '">打开</button></div></li>';
            }).join('') + '</ul>'
          : '<div class="pc-empty">无命中</div>')
        : '')
      + '</section>';

    ui.body.innerHTML = ''
      + searchHtml
      + '<section class="pc-section">'
      + '  <div class="pc-section-head">'
      + '    <div class="pc-section-title">项目 <span class="pc-count">' + escapeHtml(active.length) + '</span></div>'
      + '    <div class="pc-toolbar">'
      + '      <button type="button" class="pc-btn pc-btn-primary" data-pc-action="new-project">＋ 新建项目</button>'
      + '      <button type="button" class="pc-btn" data-pc-action="promote"' + (canPromote ? '' : ' disabled title="当前项目已属于系列或未登记"') + '>当前项目升级为系列</button>'
      + '      <button type="button" class="pc-btn pc-btn-ghost' + (ui.showArchived ? ' pc-btn-on' : '') + '" data-pc-action="toggle-archived">'
      + (ui.showArchived ? '隐藏归档' : '归档') + '</button>'
      + '      <button type="button" class="pc-btn pc-btn-ghost' + (ui.showTrash ? ' pc-btn-on' : '') + '" data-pc-action="toggle-trash">'
      + (ui.showTrash ? '隐藏回收站' : '回收站') + '</button>'
      + '    </div>'
      + '  </div>'
      + projectList
      + trashHtml
      + '</section>'
      + '<section class="pc-section">'
      + '  <div class="pc-section-head">'
      + '    <div class="pc-section-title">系列 <span class="pc-count">' + escapeHtml(series.length) + '</span></div>'
      + '  </div>'
      + '  <form class="pc-form" data-pc-form="new-series" autocomplete="off">'
      + '    <input class="pc-input" name="name" type="text" maxlength="120" placeholder="系列名称（必填）" required />'
      + '    <input class="pc-input" name="stylePackId" type="text" maxlength="80" placeholder="画风 id（可选，如 guoman_3d）" />'
      + '    <button type="submit" class="pc-btn pc-btn-primary">＋ 新建系列</button>'
      + '  </form>'
      + seriesList
      + '</section>';
    if (ui.busy) setBusy(true);
  }

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------

  function askText(message, defaultValue) {
    if (typeof global.prompt !== 'function') return null;
    var v = global.prompt(message, defaultValue == null ? '' : String(defaultValue));
    if (v === null || v === undefined) return null;
    return String(v).trim();
  }

  function askConfirm(message) {
    if (typeof global.confirm !== 'function') return true;
    return Boolean(global.confirm(message));
  }

  async function runAction(label, fn) {
    if (ui.busy) return null;
    setBusy(true);
    setError('');
    setStatus(label + '…');
    try {
      var out = await fn();
      setStatus('');
      return out;
    } catch (err) {
      var msg = err && err.message ? err.message : String(err);
      setError(label + '失败：' + msg);
      setStatus('');
      logActivitySafe('项目中心 ' + label + '失败：' + msg, 'warn');
      return null;
    } finally {
      setBusy(false);
    }
  }

  function projectPath(id, suffix) {
    return API_ROOT + '/projects/' + encodeURIComponent(id) + (suffix || '');
  }

  function seriesPath(id, suffix) {
    return API_ROOT + '/series/' + encodeURIComponent(id) + (suffix || '');
  }

  async function offerSwitch(newId, label) {
    if (!isSafeId(newId)) return;
    if (askConfirm(label + '，是否立即切换过去？')) {
      await switchProject(newId);
    }
  }

  async function handleAction(action, el) {
    var id = el ? String(el.getAttribute('data-id') || '') : '';
    if (id && !isSafeId(id)) {
      setError('无效 ID：' + id);
      return;
    }
    switch (action) {
      case 'close':
        close();
        return;
      case 'refresh':
        await refresh();
        return;
      case 'toggle-trash':
        ui.showTrash = !ui.showTrash;
        await refresh();
        return;
      case 'toggle-archived':
        ui.showArchived = !ui.showArchived;
        render();
        return;
      case 'favorite': {
        var fp = findProject(id);
        var favOut = await runAction('收藏', function () {
          return api('POST', projectPath(id, '/favorite'), { favorite: !(fp && fp.favorite) });
        });
        if (favOut) await refresh();
        return;
      }
      case 'archive': {
        var arcOut = await runAction('归档', function () { return api('POST', projectPath(id, '/archive'), {}); });
        if (arcOut) await refresh();
        return;
      }
      case 'unarchive': {
        var unOut = await runAction('取消归档', function () { return api('POST', projectPath(id, '/unarchive'), {}); });
        if (unOut) await refresh();
        return;
      }
      case 'switch':
        await switchProject(id);
        return;
      case 'new-project': {
        var name = askText('新项目名称：', '未命名项目');
        if (name === null) return;
        if (!name) { setError('项目名称不能为空'); return; }
        var created = await runAction('新建项目', function () {
          return api('POST', API_ROOT + '/projects', { name: name });
        });
        if (!created) return;
        await refresh();
        var newId = created.project && created.project.id;
        notify('已新建项目：' + name);
        await offerSwitch(newId, '已新建项目「' + name + '」');
        return;
      }
      case 'rename': {
        var p = findProject(id);
        var nextName = askText('项目新名称：', p ? displayName(p) : '');
        if (nextName === null) return;
        if (!nextName) { setError('项目名称不能为空'); return; }
        var renamed = await runAction('改名', function () {
          return api('PATCH', projectPath(id), { name: nextName });
        });
        if (renamed) await refresh();
        return;
      }
      case 'duplicate': {
        var src = findProject(id);
        var dupName = askText('副本名称：', (src ? displayName(src) : id) + ' 副本');
        if (dupName === null) return;
        var dup = await runAction('复制项目', function () {
          return api('POST', projectPath(id, '/duplicate'), dupName ? { name: dupName } : {});
        });
        if (!dup) return;
        await refresh();
        var dupId = dup.project && dup.project.id;
        await offerSwitch(dupId, '已复制为「' + (dup.project && dup.project.name ? dup.project.name : dupName) + '」');
        return;
      }
      case 'trash': {
        if (id === 'default') { setError('默认项目受保护，不能删除'); return; }
        if (id === currentProjectId()) { setError('不能删除当前打开的项目，请先切换到其他项目'); return; }
        var tp = findProject(id);
        if (!askConfirm('将项目「' + (tp ? displayName(tp) : id) + '」移入回收站？（可在回收站恢复）')) return;
        var trashedOut = await runAction('移入回收站', function () {
          return api('POST', projectPath(id, '/trash'), {});
        });
        if (trashedOut) await refresh();
        return;
      }
      case 'restore': {
        var restored = await runAction('恢复项目', function () {
          return api('POST', projectPath(id, '/restore'), {});
        });
        if (restored) await refresh();
        return;
      }
      case 'promote': {
        var cid = currentProjectId();
        var cp = findProject(cid);
        if (!cp) { setError('当前项目尚未登记到项目中心，请先刷新'); return; }
        if (cp.seriesId) { setError('当前项目已属于系列'); return; }
        var seriesName = askText('新系列名称（当前项目将成为第 1 集）：', displayName(cp));
        if (seriesName === null) return;
        if (!seriesName) { setError('系列名称不能为空'); return; }
        var promoted = await runAction('升级为系列', function () {
          return api('POST', projectPath(cid, '/promote-series'), { name: seriesName });
        });
        if (promoted) {
          notify('已升级为系列「' + seriesName + '」第 1 集');
          await refresh();
        }
        return;
      }
      case 'new-episode': {
        var s = findSeries(id);
        var title = askText('新集标题（可留空）：', '');
        if (title === null) return;
        var epBody = {};
        if (title) epBody.title = title;
        var ep = await runAction('新建集', function () {
          return api('POST', seriesPath(id, '/episodes'), epBody);
        });
        if (!ep) return;
        await refresh();
        var epProj = ep.project || ep.episode || {};
        var epNo = epProj.episodeNumber ? '第' + epProj.episodeNumber + '集' : '新集';
        notify('已在系列「' + (s ? s.name : id) + '」新建' + epNo);
        await offerSwitch(epProj.id, '已新建' + epNo + '（已带系列角色/画风/声线）');
        return;
      }
      case 'rename-series': {
        var rs = findSeries(id);
        var sName = askText('系列新名称：', rs ? rs.name : '');
        if (sName === null) return;
        if (!sName) { setError('系列名称不能为空'); return; }
        var rsOut = await runAction('系列改名', function () {
          return api('PATCH', seriesPath(id), { name: sName });
        });
        if (rsOut) await refresh();
        return;
      }
      case 'style-series': {
        var ss = findSeries(id);
        var style = askText('系列画风 id（后续新集继承）：', ss && ss.stylePackId ? ss.stylePackId : '');
        if (style === null) return;
        var ssOut = await runAction('修改画风', function () {
          return api('PATCH', seriesPath(id), { stylePackId: style });
        });
        if (ssOut) await refresh();
        return;
      }
      default:
        return;
    }
  }

  async function searchFromForm(form) {
    var qInput = form.querySelector('input[name="q"]');
    var q = qInput ? String(qInput.value || '').trim() : '';
    ui.searchQuery = q;
    if (!q) { ui.searchHits = null; render(); return; }
    var out = await runAction('跨项目搜索', function () {
      return api('GET', API_ROOT + '/search?q=' + encodeURIComponent(q));
    });
    ui.searchHits = out && Array.isArray(out.hits) ? out.hits : [];
    render();
  }

  async function createSeriesFromForm(form) {
    var nameInput = form.querySelector('input[name="name"]');
    var styleInput = form.querySelector('input[name="stylePackId"]');
    var name = nameInput ? String(nameInput.value || '').trim() : '';
    var stylePackId = styleInput ? String(styleInput.value || '').trim() : '';
    if (!name) { setError('系列名称不能为空'); return; }
    if (stylePackId && !ID_RE.test(stylePackId)) {
      setError('画风 id 只允许字母、数字、下划线与连字符（1-80 位）');
      return;
    }
    var body = { name: name };
    if (stylePackId) body.stylePackId = stylePackId;
    var out = await runAction('新建系列', function () {
      return api('POST', API_ROOT + '/series', body);
    });
    if (out) {
      notify('已新建系列：' + name);
      await refresh();
    }
  }

  // ---------------------------------------------------------------------------
  // Project switching
  // ---------------------------------------------------------------------------

  function envelopePrefix() {
    var env = global.ReelNodeEnvelope;
    if (env && typeof env.ENVELOPE_PREFIX === 'string' && env.ENVELOPE_PREFIX) return env.ENVELOPE_PREFIX;
    return DEFAULT_ENVELOPE_PREFIX;
  }

  function readLocalCanvasFor(projectId) {
    var st = safeStorage();
    if (!st) return null;
    var envelope = parseJson(st.getItem(envelopePrefix() + projectId));
    var sections = envelope && envelope.sections && typeof envelope.sections === 'object' ? envelope.sections : null;
    var canvas = sections ? sections[CANVAS_STORAGE_KEY] : null;
    if (!canvas || typeof canvas !== 'object' || !Array.isArray(canvas.nodes)) return null;
    if (canvas.projectId && String(canvas.projectId) !== projectId) return null;
    return canvas.nodes.length > 0 ? canvas : null;
  }

  function computeNextId(nodes, fallback) {
    var max = Math.max(100, Number(fallback) || 0);
    (nodes || []).forEach(function (n) {
      var m = /(\d+)$/.exec(String(n && n.id ? n.id : ''));
      if (m) {
        var v = Number(m[1]) + 1;
        if (v > max && v < 1e9) max = v;
      }
    });
    return max;
  }

  function buildCanvasBlob(projectId, source) {
    var src = source && typeof source === 'object' ? source : {};
    var nodes = Array.isArray(src.nodes) ? src.nodes : [];
    var blob = {
      projectId: projectId,
      nodes: nodes,
      edges: Array.isArray(src.edges) ? src.edges : [],
      groups: Array.isArray(src.groups) ? src.groups : [],
      timelineOrder: Array.isArray(src.timelineOrder) ? src.timelineOrder : [],
      viewport: src.viewport && typeof src.viewport === 'object' ? src.viewport : { x: 40, y: 40, zoom: 0.9 },
      snapToGrid: src.snapToGrid !== false,
      nextId: computeNextId(nodes, src.nextId),
    };
    if (src.referenceMeta && typeof src.referenceMeta === 'object') blob.referenceMeta = src.referenceMeta;
    return blob;
  }

  async function switchProject(targetId) {
    if (!isSafeId(targetId)) { setError('无效项目 ID'); return false; }
    if (targetId === currentProjectId()) { close(); return true; }
    if (ui.busy) return false;
    if (typeof global.confirmReplaceCanvasState === 'function') {
      if (!global.confirmReplaceCanvasState('切换项目')) return false;
    }
    var st = safeStorage();
    if (!st) { setError('切换失败：浏览器存储不可用'); return false; }

    // 1) Flush current canvas so its envelope keeps the latest working copy.
    try {
      if (typeof global.saveLocal === 'function') global.saveLocal();
    } catch (e) { /* ignore — envelope mirror already holds prior writes */ }

    // 2) Resolve target canvas BEFORE mutating any storage (local working copy wins, else server).
    var source = readLocalCanvasFor(targetId);
    if (!source) {
      source = await runAction('读取目标项目画布', function () {
        return api('GET', '/api/projects/' + encodeURIComponent(targetId));
      });
      if (!source) return false;
      if (!Array.isArray(source.nodes)) {
        setError('切换失败：目标项目画布格式无效');
        return false;
      }
    }
    var blob = buildCanvasBlob(targetId, source);

    // 3) Activate target project via envelope API, then write its canvas blob.
    try {
      var env = global.ReelNodeEnvelope;
      if (env && typeof env.syncProjectId === 'function') {
        env.syncProjectId(targetId);
      } else {
        st.setItem(ACTIVE_PROJECT_KEY, targetId);
      }
      st.setItem(CANVAS_STORAGE_KEY, JSON.stringify(blob));
    } catch (err) {
      setError('切换失败：写入本地存储出错（' + (err && err.message ? err.message : '存储已满') + '）');
      return false;
    }
    var ss = safeSession();
    if (ss) {
      try {
        ss.setItem(PENDING_SWITCH_KEY, JSON.stringify({ id: targetId, empty: blob.nodes.length === 0, at: Date.now() }));
      } catch (e3) { /* ignore */ }
    }
    logActivitySafe('切换项目：' + targetId);
    setStatus('切换中…');
    global.location.reload();
    return true;
  }

  /**
   * After a reload, mvp-core's loadLocal() ignores canvas blobs with zero nodes
   * and seeds the demo project under `default`. When we just switched into an
   * empty project, re-apply the intended project id + empty canvas.
   */
  function reconcilePendingSwitch() {
    var ss = safeSession();
    if (!ss) return;
    var pending = parseJson(ss.getItem(PENDING_SWITCH_KEY));
    try { ss.removeItem(PENDING_SWITCH_KEY); } catch (e) { /* ignore */ }
    if (!pending || !isSafeId(pending.id)) return;
    if (Date.now() - Number(pending.at || 0) > 5 * 60 * 1000) return;
    var cs = getCanvasState();
    if (!cs || cs.projectId === pending.id) return;
    if (!pending.empty) return;
    cs.projectId = pending.id;
    cs.nodes = [];
    cs.edges = [];
    cs.groups = [];
    cs.timelineOrder = [];
    try {
      var env = global.ReelNodeEnvelope;
      if (env && typeof env.syncProjectId === 'function') env.syncProjectId(pending.id);
      if (typeof global.saveLocal === 'function') global.saveLocal();
      if (typeof global.renderAll === 'function') global.renderAll();
    } catch (e2) { /* ignore */ }
  }

  // ---------------------------------------------------------------------------
  // Boot
  // ---------------------------------------------------------------------------

  function boot() {
    reconcilePendingSwitch();
    var pill = document.getElementById('projectCenterPill');
    if (pill) {
      pill.setAttribute('role', 'button');
      pill.setAttribute('tabindex', '0');
      pill.addEventListener('click', function (ev) { ev.preventDefault(); open(); });
      pill.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); }
      });
    }
    updatePill();
    if (isHttpOrigin() || apiBase()) {
      // Populate pill label quietly; errors are recorded and shown when the panel opens.
      refresh();
    } else {
      ui.lastError = '离线模式：项目中心需要本机后端';
      updatePill();
    }
  }

  global.ReelNodeProjectCenter = {
    open: open,
    close: close,
    refresh: refresh,
    switchProject: switchProject,
    escapeHtml: escapeHtml,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { setTimeout(boot, 0); });
  } else {
    setTimeout(boot, 0);
  }
})(typeof window !== 'undefined' ? window : globalThis);
