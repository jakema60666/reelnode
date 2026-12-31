/* ReelNode studio extras panel: canvas templates (save skeleton /
   instantiate per episode), sketch storyboard preview, multilingual
   dub SRT preview, style-reference binding note. Backend APIs:
   /api/templates, /api/templates/instantiate, /api/storyboard/sketch,
   /api/dub/srt. Dispatch opt-ins: payload.styleReference (typed
   style_reference), storyboardMode 'sketch'. */
(function () {
  'use strict';
  var pill = document.getElementById('studioExtrasPill');
  if (!pill) return;
  var panel = document.createElement('div');
  panel.id = 'studioExtrasPanel';
  panel.style.cssText = 'position:fixed;right:16px;top:64px;width:min(420px,94vw);max-height:84vh;overflow:auto;'
    + 'background:#141a21;border:1px solid rgba(167,139,250,.5);border-radius:12px;padding:14px;z-index:9999;'
    + 'color:#e8eef4;font-size:13px;display:none;box-shadow:0 12px 40px rgba(0,0,0,.5)';
  panel.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center">'
    + '<strong>模板 · 素描板 · 配音</strong><button id="extrasClose" class="btn" type="button">关闭</button></div>'
    + '<p style="color:#93a5b8;margin:8px 0">画布骨架存模板，换 cast/画风/声线套新集；素描五色标注故事板预览；'
    + '多语种配音轨导出 SRT。风格参考图派发带 payload.styleReference 即挂 typed 参考（只借画风不借人物构图）。</p>'
    + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin:8px 0">'
    + '<button id="extrasSaveTpl" class="btn" type="button">存为模板</button>'
    + '<button id="extrasListTpl" class="btn" type="button">模板列表</button>'
    + '<button id="extrasSketch" class="btn" type="button">素描故事板</button>'
    + '<button id="extrasDub" class="btn" type="button">配音 SRT</button></div>'
    + '<div id="extrasStatus" style="color:#f5c86b;min-height:18px"></div>'
    + '<div id="extrasBody"></div>';
  document.body.appendChild(panel);

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function backendBase() {
    if (typeof getSafeLocalBackendBase === 'function') {
      var b = getSafeLocalBackendBase({ silent: true });
      if (b) return b;
    }
    return location.protocol.indexOf('http') === 0 ? location.origin : '';
  }
  function setStatus(msg) {
    var el = document.getElementById('extrasStatus');
    if (el) el.textContent = msg || '';
  }
  function request(pathname, body) {
    var base = backendBase();
    if (!base) return Promise.reject(new Error('未连接本地后端（先启动 server 并填后端地址）'));
    return fetch(base + pathname, body ? {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    } : {}).then(function (r) {
      return r.json().then(function (j) {
        if (!r.ok || j.ok === false) throw new Error(j.message || j.error || ('HTTP ' + r.status));
        return j;
      });
    });
  }
  function run(fn) {
    setStatus('处理中…');
    fn().then(function () { setStatus(''); })
      .catch(function (err) { setStatus('失败：' + err.message); });
  }
  function canvasSnapshot() {
    var nodes = (typeof state !== 'undefined' && state && Array.isArray(state.nodes)) ? state.nodes : [];
    var edges = (typeof state !== 'undefined' && state && Array.isArray(state.edges)) ? state.edges : [];
    return {
      nodes: nodes.map(function (n) {
        return {
          id: n.id, type: n.type,
          position: { x: n.x || 0, y: n.y || 0 },
          data: Object.assign({}, n.data || {}, { title: n.title || '' }),
        };
      }),
      edges: edges.map(function (e) {
        return { id: e.id, source: e.from || e.source, target: e.to || e.target };
      }),
    };
  }
  function selectedShots() {
    var nodes = (typeof state !== 'undefined' && state && Array.isArray(state.nodes)) ? state.nodes : [];
    for (var i = 0; i < nodes.length; i += 1) {
      var d = nodes[i].data || {};
      var shots = d.storyboardShots || d.shots || (d.script && d.script.shots);
      if (Array.isArray(shots) && shots.length) {
        return shots.map(function (s) {
          return {
            scene: s.scene || s.location || '',
            shotSize: s.shotSize || s.size || '',
            subject: s.subject || s.characters || '',
            action: s.action || s.imgPrompt || s.description || '',
            camera: s.camera || s.move || '',
            lighting: s.lighting || '',
            dialogue: s.dialogue || '',
          };
        });
      }
    }
    return [
      { scene: '堂屋', shotSize: '中景', subject: '女主', action: '攥纸包站在门边', camera: '缓推', lighting: '窗光', dialogue: '先把账算清。' },
      { scene: '堂屋', shotSize: '近景', subject: '继父', action: '端缸居高临下', camera: '固定', lighting: '顶光', dialogue: '你再说一遍？' },
      { scene: '堂屋', shotSize: '特写', subject: '女主', action: '把纸包拍在桌上', camera: '快速推近', lighting: '侧光', dialogue: '四百二十六块八，一分不少。' },
    ];
  }

  document.getElementById('extrasSaveTpl').addEventListener('click', function () {
    run(function () {
      var snap = canvasSnapshot();
      return request('/api/templates', {
        id: 'canvas-template',
        name: '画布模板',
        nodes: snap.nodes,
        edges: snap.edges,
        scriptMode: typeof getProjectScriptMode === 'function' ? getProjectScriptMode() : 'field',
        storyboardMode: typeof getProjectStoryboardMode === 'function' ? getProjectStoryboardMode() : 'off',
      }).then(function (data) {
        document.getElementById('extrasBody').innerHTML =
          '<div>模板已存：' + esc(data.template.id) + ' v' + esc(data.template.version)
          + '，节点 ' + data.template.nodes.length + '，cast 槽位 '
          + data.template.castSlots.map(function (s) { return esc(s.slotId); }).join('、') + '</div>';
      });
    });
  });
  document.getElementById('extrasListTpl').addEventListener('click', function () {
    run(function () {
      return request('/api/templates').then(function (data) {
        document.getElementById('extrasBody').innerHTML = data.templates.length
          ? data.templates.map(function (t) {
            return '<div>' + esc(t.id) + ' v' + esc(t.version) + ' · ' + esc(t.name)
              + ' · 节点 ' + t.nodeCount + ' · cast ' + t.castSlots.length + '</div>';
          }).join('')
          : '<div>暂无模板，先点「存为模板」。</div>';
      });
    });
  });
  document.getElementById('extrasSketch').addEventListener('click', function () {
    run(function () {
      return request('/api/storyboard/sketch', { shots: selectedShots(), title: '素描故事板' })
        .then(function (data) {
          document.getElementById('extrasBody').innerHTML =
            '<img alt="素描五色标注故事板" style="width:100%;border-radius:8px" src="' + esc(data.svgDataUri) + '">'
            + '<pre style="white-space:pre-wrap;background:#0d1117;padding:10px;border-radius:8px">'
            + esc(data.prompt) + '</pre>';
        });
    });
  });
  document.getElementById('extrasDub').addEventListener('click', function () {
    run(function () {
      return request('/api/dub/srt', {
        sourceLanguage: 'zh',
        languages: ['en'],
        language: 'en',
        characters: [{ id: 'heroine', name: '女主', voiceId: '', voice_audio_url: '' }],
        lines: [
          { id: 'l1', speakerId: 'heroine', speaker: '女主', startSec: 0, endSec: 2.4, text: '先把账算清。', translations: { en: 'Settle the account first.' } },
          { id: 'l2', speakerId: 'heroine', speaker: '女主', startSec: 2.6, endSec: 5, text: '四百二十六块八，一分不少。', translations: { en: 'Four hundred twenty-six yuan eighty. Not a cent less.' } },
        ],
      }).then(function (data) {
        document.getElementById('extrasBody').innerHTML =
          '<pre style="white-space:pre-wrap;background:#0d1117;padding:10px;border-radius:8px">'
          + esc(data.srt) + '</pre><div>SRT ' + data.cueCount + ' 条，缺译 ' + data.missing + ' 条。</div>';
      });
    });
  });
  document.getElementById('extrasClose').addEventListener('click', function () {
    panel.style.display = 'none';
  });
  pill.addEventListener('click', function () {
    panel.style.display = panel.style.display === 'block' ? 'none' : 'block';
  });
})();
