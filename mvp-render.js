/* ReelNode MVP - mvp-render.js */
'use strict';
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

function renderNodes() {
  const layer = document.getElementById('nodesLayer');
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
        <button class="node-icon-btn del" title="删除节点">✕</button>
      </div>
    `;
    header.querySelector('.node-title').title = '双击重命名';
    header.querySelector('.node-title').addEventListener('dblclick', (e) => {
      e.stopPropagation();
      const span = e.currentTarget;
      const inp = document.createElement('input');
      inp.className = 'input';
      inp.value = node.title;
      inp.style.height = '22px'; inp.style.padding = '0 5px'; inp.style.fontSize = '11.5px';
      span.replaceWith(inp);
      inp.focus(); inp.select();
      const finish = () => {
        const val = inp.value.trim();
        if (val) { pushHistory(); node.title = val; }
        renderNodes(); renderTimeline();
      };
      inp.addEventListener('blur', finish);
      inp.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') finish();
        if (ev.key === 'Escape') renderNodes();
      });
    });
    header.querySelector('.del').addEventListener('click', (e) => {
      e.stopPropagation();
      deleteNode(node.id);
    });
    header.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) return;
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
      if (e.target.closest('button') || e.touches.length !== 1) return;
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
      const staleBar = document.createElement('div');
      staleBar.className = 'stale-banner node-stale-bar';
      staleBar.innerHTML = `<span><span class="stale-badge">STALE</span> 上游参考已更新</span><button class="node-icon-btn" title="清除 STALE" style="width:auto;padding:0 4px;font-size:10px;">忽略</button>`;
      staleBar.querySelector('button').addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof clearNodeStaleFlag === 'function') clearNodeStaleFlag(node.id);
      });
      el.appendChild(staleBar);
    }
    if ((node.type === 'script' || node.type === 'image' || node.type === 'video')) {
      const orderedRefs = typeof resolveOrderedReferencesForNode === 'function'
        ? resolveOrderedReferencesForNode(node.id)
        : (typeof collectReferenceSlotsForNode === 'function' ? collectReferenceSlotsForNode(node.id).map((rs, i) => Object.assign({ tag: '[图' + (i + 1) + ']', kindLabel: '', description: rs.title }, rs)) : []);
      if (orderedRefs.length > 0) {
        const slotBar = document.createElement('div');
        slotBar.className = 'ref-slot-bar';
        slotBar.innerHTML = orderedRefs.map(rs => `<span class="ref-slot-tag ${rs.type === 'scene_card' ? 'scene' : ''}" data-ref-tag="${escapeAttr(rs.tag || '')}" title="${escapeAttr((rs.title || '') + (rs.description ? '：' + rs.description : ''))}"><strong>${escapeHtml(rs.tag || '')}</strong> ${escapeHtml(rs.kindLabel ? rs.kindLabel + ' ' : '')}${escapeHtml(rs.slot)}</span>`).join('');
        el.appendChild(slotBar);
      }
    }
    const aStatus = (node.data && node.data.agentStatus) || '';
    const aPct = Math.max(0, Math.min(100, Number((node.data && node.data.agentPercent) || 0)));
    const aMsg = (node.data && node.data.agentMessage) || '';
    if (aStatus) {
      const badgeLabel = aStatus === 'pending'
        ? '待领取'
        : (aStatus === 'claimed' || aStatus === 'in_progress')
          ? `Muse 生成中 · ${aPct}%`
          : aStatus === 'awaiting_review'
            ? '待审片'
            : '已入轨';
      const statusBar = document.createElement('div');
      statusBar.className = 'agent-status-bar';
      statusBar.innerHTML = `
        <div class="agent-status-row">
          <span class="agent-badge ${escapeHtml(aStatus)}">${escapeHtml(badgeLabel)}</span>
          <span style="color:#94a3b8;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(aMsg)}</span>
        </div>
        <div class="agent-progress-track"><div class="agent-progress-fill ${escapeHtml(aStatus)}" style="width:${aPct}%"></div></div>
      `;
      el.appendChild(statusBar);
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
    layer.appendChild(el);
  });

  // Ensure edges & groups align after DOM paints
  requestAnimationFrame(() => { renderEdges(); renderGroups(); });
}

function buildScriptBody(body, node) {
  const wrap = document.createElement('div');
  wrap.className = 'shot-table-wrap';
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
    <input class="input" placeholder="输入故事梗概，由 Gemini 生成结构化分镜..." value="${escapeAttr(node.data.storyPrompt || '')}">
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
      <textarea class="textarea" rows="3" placeholder="输入提示词，支持 @主体 与 /快捷指令...">${escapeHtml(node.data.prompt || '')}</textarea>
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
      <select class="select" data-k="ratio">
        <option value="16:9" ${ratio === '16:9' ? 'selected' : ''}>16:9 横屏</option>
        <option value="9:16" ${ratio === '9:16' ? 'selected' : ''}>9:16 竖屏</option>
        <option value="3:4" ${ratio === '3:4' ? 'selected' : ''}>3:4 漫剧</option>
      </select>
      <input class="input" data-k="lens" value="${escapeAttr(node.data.lens || '35mm · f/1.8')}" placeholder="镜头参数">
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
