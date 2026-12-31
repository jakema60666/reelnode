/* ReelNode previs channel panel: framing-shot composition + previs MP4.
   Reads the selected node's blocking table (director-stage writeback),
   calls /api/previs/framing and /api/previs/render on the local backend.
   Dispatch payloads opt in with payload.previs (framing slot 1 +
   previs_video reference); this panel is preview/render only. */
(function () {
  'use strict';
  var pill = document.getElementById('previsPill');
  if (!pill) return;
  var enabled = false;
  try { enabled = localStorage.getItem('reelnode-previs') === '1'; } catch (e) { /* ignore */ }
  window.__reelnodePrevisEnabled = enabled;

  var panel = document.createElement('div');
  panel.id = 'previsPanel';
  panel.style.cssText = 'position:fixed;right:16px;top:64px;width:min(380px,92vw);max-height:82vh;overflow:auto;'
    + 'background:#141a21;border:1px solid rgba(56,189,248,.45);border-radius:12px;padding:14px;z-index:9999;'
    + 'color:#e8eef4;font-size:13px;display:none;box-shadow:0 12px 40px rgba(0,0,0,.5)';
  panel.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center">'
    + '<strong>预演 · 取景构图</strong><button id="previsClose" class="btn" type="button">关闭</button></div>'
    + '<p style="color:#93a5b8;margin:8px 0">选中带站位表的节点（3D 导演台回写）后生成取景截图构图（派发恒 [图1]）'
    + '与预演 MP4（走位运镜参考，人偶不入画）。</p>'
    + '<div style="display:flex;gap:8px;margin:8px 0">'
    + '<button id="previsFramingBtn" class="btn" type="button">取景构图</button>'
    + '<button id="previsRenderBtn" class="btn" type="button">渲染预演 MP4</button></div>'
    + '<div id="previsStatus" style="color:#f5c86b;min-height:18px"></div>'
    + '<div id="previsBody"></div>';
  document.body.appendChild(panel);

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function syncPill() {
    pill.textContent = enabled ? '预演：开' : '预演：关';
    window.__reelnodePrevisEnabled = enabled;
  }
  function backendBase() {
    if (typeof getSafeLocalBackendBase === 'function') {
      var b = getSafeLocalBackendBase({ silent: true });
      if (b) return b;
    }
    return location.protocol.indexOf('http') === 0 ? location.origin : '';
  }
  function currentBlocking() {
    if (typeof state === 'undefined' || !state || !Array.isArray(state.nodes)) return null;
    var selected = (typeof selectedIds !== 'undefined' && selectedIds && selectedIds.size)
      ? state.nodes.filter(function (n) { return selectedIds.has(n.id); }) : [];
    var pool = selected.concat(state.nodes);
    for (var i = 0; i < pool.length; i += 1) {
      var d = pool[i] && pool[i].data;
      if (d && d.blocking && Array.isArray(d.blocking.placements)) {
        return { node: pool[i], blocking: d.blocking };
      }
    }
    return null;
  }
  function setStatus(msg) {
    var el = document.getElementById('previsStatus');
    if (el) el.textContent = msg || '';
  }
  function postJson(pathname, body) {
    var base = backendBase();
    if (!base) return Promise.reject(new Error('未连接本地后端（先启动 server 并填后端地址）'));
    return fetch(base + pathname, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then(function (r) {
      return r.json().then(function (j) {
        if (!r.ok || j.ok === false) throw new Error(j.message || j.error || ('HTTP ' + r.status));
        return j;
      });
    });
  }
  function renderFraming(data) {
    var body = document.getElementById('previsBody');
    var subjects = (data.composition && data.composition.subjects) || [];
    var rows = subjects.map(function (s) {
      return '<div><span style="color:' + esc(s.color && s.color.hex) + '">●</span> '
        + esc(s.color && s.color.name) + '人偶=' + esc(s.name || s.characterId)
        + (s.inFrame
          ? ' 横向' + s.xPercent + '% 纵向中心' + s.centerYPercent + '% 身高' + s.heightPercent + '%'
          : ' 画外') + '</div>';
    }).join('');
    body.innerHTML = (data.dataUri
      ? '<img alt="取景截图" style="width:100%;border-radius:8px" src="' + esc(data.dataUri) + '">'
      : '')
      + '<div style="margin:8px 0">' + rows + '</div>'
      + '<pre style="white-space:pre-wrap;background:#0d1117;padding:10px;border-radius:8px">'
      + esc(data.declaration || '') + '</pre>';
  }
  function withBlocking(fn) {
    var found = currentBlocking();
    if (!found) {
      setStatus('当前画布无带站位表的节点：先在 3D 导演台摆场回写，或选中带 blocking 的节点。');
      return;
    }
    setStatus('处理中…');
    fn(found).then(function () { setStatus(''); })
      .catch(function (err) { setStatus('失败：' + err.message); });
  }
  document.getElementById('previsFramingBtn').addEventListener('click', function () {
    withBlocking(function (found) {
      return postJson('/api/previs/framing', { blocking: found.blocking }).then(renderFraming);
    });
  });
  document.getElementById('previsRenderBtn').addEventListener('click', function () {
    withBlocking(function (found) {
      return postJson('/api/previs/render', {
        projectId: (typeof state !== 'undefined' && state.projectId) || 'default',
        blocking: found.blocking,
        segmentId: found.blocking.segmentId || found.node.id,
        durationSec: 8,
      }).then(function (data) {
        renderFraming({
          composition: data.framing.composition,
          declaration: data.framing.declaration,
          dataUri: '',
        });
        var body = document.getElementById('previsBody');
        body.innerHTML += '<div style="margin-top:8px">预演 MP4 已渲染：'
          + esc(data.previsVideo.durationSec) + 's / ' + esc(data.previsVideo.frameCount)
          + ' 帧 / ' + esc(data.previsVideo.bytes) + ' 字节<br><code style="word-break:break-all">'
          + esc(data.previsVideo.path) + '</code><br>派发时带 previs:{videoPath: 上面路径} 即挂 previs_video 参考。</div>';
      });
    });
  });
  document.getElementById('previsClose').addEventListener('click', function () {
    panel.style.display = 'none';
  });
  pill.addEventListener('click', function () {
    enabled = !enabled;
    try { localStorage.setItem('reelnode-previs', enabled ? '1' : '0'); } catch (e) { /* ignore */ }
    syncPill();
    panel.style.display = enabled ? 'block' : 'none';
  });
  syncPill();
})();
