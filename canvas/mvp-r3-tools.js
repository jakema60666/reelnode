/* ReelNode MVP - mvp-r3-tools.js */
'use strict';
function openR3Modal(mode, imgNode) {
  r3Mode = { mode, imgNode };
  const title = document.getElementById('r3ModalTitle');
  const body = document.getElementById('r3ModalBody');
  document.getElementById('r3Modal').classList.add('open');

  if (mode === 'director3d') {
    title.textContent = '3D 导演台 · 机位调度（离线透视）';
    body.innerHTML = `
      <canvas id="d3Canvas" width="470" height="235" style="width:100%;border-radius:8px;border:1px solid #334155;background:#090b10;"></canvas>
      <div class="chips" style="margin-top:8px;">
        <span class="chip" data-p="wide">远景 Wide</span>
        <span class="chip" data-p="ots">过肩 OTS</span>
        <span class="chip" data-p="closeup">特写 CU</span>
        <span class="chip" data-p="lowangle">低机位 Low</span>
        <span class="chip" id="d3AddActor">+ 人物</span>
        <span class="chip" id="d3AddProp">+ 道具</span>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin-top:8px;font-size:11px;color:var(--text-secondary);">
        <label>方位角 <span id="d3AzVal">${d3State.azimuth}°</span><input id="d3Az" type="range" min="-180" max="180" value="${d3State.azimuth}" style="width:100%;"></label>
        <label>俯仰角 <span id="d3PiVal">${d3State.pitch}°</span><input id="d3Pi" type="range" min="-35" max="60" value="${d3State.pitch}" style="width:100%;"></label>
        <label>焦段 <span id="d3FovVal">${Math.round(18 / Math.tan(d3State.fovDeg * Math.PI / 360))}mm</span><input id="d3Fov" type="range" min="20" max="90" value="${d3State.fovDeg}" style="width:100%;"></label>
      </div>
    `;
    const drawD3 = () => {
      const cv = body.querySelector('#d3Canvas');
      if (!cv) return;
      const ctx = cv.getContext('2d'), w = cv.width, h = cv.height;
      ctx.fillStyle = '#090b10'; ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = 'rgba(148,163,184,0.22)'; ctx.lineWidth = 1;
      for (let i = -5; i <= 5; i++) {
        const a = d3Project([i,0,-5], d3State, w, h), b = d3Project([i,0,5], d3State, w, h);
        if (a && b) { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
        const c = d3Project([-5,0,i], d3State, w, h), d = d3Project([5,0,i], d3State, w, h);
        if (c && d) { ctx.beginPath(); ctx.moveTo(c.x, c.y); ctx.lineTo(d.x, d.y); ctx.stroke(); }
      }
      const sorted = [...d3State.objects].map(o => {
        const p = d3Project([o.x, o.y + (o.h||0.7)/2, o.z], d3State, w, h);
        return { o, depth: p ? p.z : 9999 };
      }).sort((a, b) => b.depth - a.depth);
      for (const { o } of sorted) {
        if (o.type === 'mannequin') {
          const ft = d3Project([o.x,0,o.z], d3State, w, h), sh = d3Project([o.x,o.h*0.78,o.z], d3State, w, h), hd = d3Project([o.x,o.h*0.92,o.z], d3State, w, h);
          if (!ft || !sh || !hd) continue;
          const bw = Math.max(7, o.r * 1.6 * sh.scale);
          ctx.fillStyle = o.color; ctx.fillRect(sh.x - bw/2, sh.y, bw, Math.max(10, ft.y - sh.y));
          ctx.beginPath(); ctx.arc(hd.x, hd.y, Math.max(4, o.r * 0.65 * hd.scale), 0, Math.PI*2); ctx.fill();
          ctx.fillStyle = '#e2e8f0'; ctx.font = '10px sans-serif'; ctx.textAlign = 'center'; ctx.fillText(o.label, hd.x, hd.y - 10);
        } else {
          const bs = d3Project([o.x,o.h/2,o.z], d3State, w, h); if (!bs) continue;
          const bw = Math.max(9, o.w * bs.scale), bh = Math.max(9, o.h * bs.scale);
          ctx.fillStyle = o.color; ctx.fillRect(bs.x - bw/2, bs.y - bh/2, bw, bh);
          ctx.strokeStyle = 'rgba(255,255,255,0.4)'; ctx.strokeRect(bs.x - bw/2, bs.y - bh/2, bw, bh);
          ctx.fillStyle = '#f8fafc'; ctx.font = '10px sans-serif'; ctx.textAlign = 'center'; ctx.fillText(o.label, bs.x, bs.y - bh/2 - 5);
        }
      }
      const mm = Math.round(18 / Math.tan(d3State.fovDeg * Math.PI / 360));
      ctx.fillStyle = 'rgba(15,23,42,0.8)'; ctx.fillRect(8, 8, 225, 22);
      ctx.fillStyle = '#38bdf8'; ctx.font = '11px monospace'; ctx.textAlign = 'left';
      ctx.fillText(`AZ:${d3State.azimuth}° P:${d3State.pitch}° ${mm}mm`, 14, 23);
      d3LastDataUrl = cv.toDataURL('image/png');
    };
    drawD3();
    body.querySelectorAll('[data-p]').forEach(el => el.addEventListener('click', () => {
      const presets = { wide:{azimuth:25,pitch:18,distance:11,fovDeg:52}, ots:{azimuth:-32,pitch:10,distance:5.5,fovDeg:40}, closeup:{azimuth:12,pitch:6,distance:3.4,fovDeg:32}, lowangle:{azimuth:38,pitch:-14,distance:6.2,fovDeg:58} };
      Object.assign(d3State, presets[el.dataset.p]);
      body.querySelector('#d3Az').value = d3State.azimuth; body.querySelector('#d3Pi').value = d3State.pitch; body.querySelector('#d3Fov').value = d3State.fovDeg;
      body.querySelector('#d3AzVal').textContent = d3State.azimuth + '°'; body.querySelector('#d3PiVal').textContent = d3State.pitch + '°';
      body.querySelector('#d3FovVal').textContent = Math.round(18 / Math.tan(d3State.fovDeg * Math.PI / 360)) + 'mm';
      drawD3();
    }));
    body.querySelector('#d3AddActor').addEventListener('click', () => { d3State.objects.push({ id: uid('act'), type: 'mannequin', label: `角色${d3State.objects.length+1}`, x: (Math.random()-0.5)*3.5, y:0, z:(Math.random()-0.5)*2.5, h:1.72, r:0.28, color:'#34d399' }); drawD3(); });
    body.querySelector('#d3AddProp').addEventListener('click', () => { d3State.objects.push({ id: uid('prp'), type: 'box', label: `道具${d3State.objects.length+1}`, x: (Math.random()-0.5)*3.5, y:0, z:(Math.random()-0.5)*2.5, w:0.7, h:0.65, d:0.7, color:'#fbbf24' }); drawD3(); });
    body.querySelector('#d3Az').addEventListener('input', e => { d3State.azimuth = Number(e.target.value); body.querySelector('#d3AzVal').textContent = d3State.azimuth + '°'; drawD3(); });
    body.querySelector('#d3Pi').addEventListener('input', e => { d3State.pitch = Number(e.target.value); body.querySelector('#d3PiVal').textContent = d3State.pitch + '°'; drawD3(); });
    body.querySelector('#d3Fov').addEventListener('input', e => { d3State.fovDeg = Number(e.target.value); body.querySelector('#d3FovVal').textContent = Math.round(18 / Math.tan(d3State.fovDeg * Math.PI / 360)) + 'mm'; drawD3(); });
    return;
  }

  if (mode === 'storyimport') {
    title.textContent = '导入剧本 → 3:4 竖屏分镜画布（网页订阅模式）';
    const sample = '镜头1: @hero 在雨夜街道回头｜台词: "谁在那里？"｜4秒\n镜头2: @villain 从阴影巷口缓步走出｜台词: "你终于来了。"｜5秒';
    body.innerHTML = `
      <div class="field-label">粘贴中文/英文故事片段或分镜行（支持 @角色 标签与 ｜台词:）</div>
      <textarea id="storyImportInput" class="field-input" rows="5" style="font-size:11.5px;">${escapeHtml(sample)}</textarea>
      <div class="insp-card" style="margin-top:8px;font-size:11px;color:var(--text-secondary);">默认采用 <code>nano-banana-3-web</code> + <code>omni-flow-web</code>（3:4 竖屏、零 API 费用），自动提取角色锚点与 SRT 字幕。</div>
    `;
    return;
  }

  if (mode === 'accounts') {
    title.textContent = 'Google 账号槽位管理（零密码/零Cookie）';
    body.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:6px;" id="accListBox">
        ${wbAccounts.map(a => `
          <div class="insp-card" style="display:flex;align-items:center;justify-content:space-between;gap:8px;${a.id===activeAccountId?'border-color:rgba(56,189,248,0.65);':''}">
            <div style="font-size:11.5px;">
              <strong>${escapeHtml(a.label)}</strong> <code style="color:#7dd3fc;">/u/${a.authUserIndex}</code>
              <div style="font-size:10px;color:var(--text-secondary);">Profile: ${escapeHtml(a.chromeProfileName)} · CDP:${a.cdpPort||'无'} · 今日派发:${a.dispatchesToday}</div>
            </div>
            <div style="display:flex;gap:4px;">
              <button class="btn btn-sm" data-acc-toggle="${a.id}">${a.status==='cooldown'?'恢复就绪':'标为冷却'}</button>
              <button class="btn btn-sm ${a.id===activeAccountId?'btn-primary':''}" data-acc-use="${a.id}">${a.id===activeAccountId?'当前使用':'切换'}</button>
            </div>
          </div>`).join('')}
      </div>
      <div class="row" style="margin-top:8px;">
        <input id="newAccLabel" class="field-input" placeholder="新槽位名称（如 账号 C）" style="flex:1;" />
        <button class="btn btn-sm btn-primary" id="btnAddAccSlot">+ 新增槽位</button>
      </div>
    `;
    body.querySelectorAll('[data-acc-use]').forEach(btn => btn.addEventListener('click', () => {
      activeAccountId = btn.dataset.accUse;
      updateAccountPill();
      openR3Modal('accounts', imgNode);
      logActivity(`已切换 Google 账号槽位：${getActiveAcc().label} (/u/${getActiveAcc().authUserIndex})`);
    }));
    body.querySelectorAll('[data-acc-toggle]').forEach(btn => btn.addEventListener('click', () => {
      const a = wbAccounts.find(x => x.id === btn.dataset.accToggle);
      if (a) a.status = a.status === 'cooldown' ? 'ready' : 'cooldown';
      updateAccountPill();
      openR3Modal('accounts', imgNode);
    }));
    body.querySelector('#btnAddAccSlot').addEventListener('click', () => {
      const nextIdx = Math.min(9, wbAccounts.length);
      const label = body.querySelector('#newAccLabel').value.trim() || `账号 ${String.fromCharCode(65 + nextIdx)}`;
      wbAccounts.push({ id: `acc_${Date.now().toString(36)}`, label, authUserIndex: nextIdx, chromeProfileName: `Profile ${nextIdx}`, cdpPort: 9222 + nextIdx, status: 'ready', dispatchesToday: 0 });
      openR3Modal('accounts', imgNode);
    });
    return;
  }

  if (mode === 'webbridge') {
    const pid = imgNode.data.webProvider || (imgNode.type === 'image' ? 'nano-banana-3-web' : 'omni-flow-web');
    const pmeta = WEB_PROVIDERS[pid] || WEB_PROVIDERS['nano-banana-3-web'];
    const jid = `wb_${Date.now().toString(36)}`;
    const expectedFile = `${imgNode.id}__${jid}.${pmeta.ext}`;
    const acc = getActiveAcc();
    const rawRoutedUrl = buildAccUrl(pmeta.url, acc.authUserIndex, pid);
    const safeRoutedUrl = (() => {
      const s = String(rawRoutedUrl == null ? '' : rawRoutedUrl).trim();
      if (!s || /[\u0000-\u001f\u007f]/.test(s)) return '';
      try {
        const u = new URL(s);
        return (u.protocol === 'http:' || u.protocol === 'https:') ? u.href : '';
      } catch {
        return '';
      }
    })();
    const escAttrSafe = (v) => (typeof escapeAttr === 'function'
      ? escapeAttr(v)
      : String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'));
    const safeHref = safeRoutedUrl ? escAttrSafe(safeRoutedUrl) : '#';
    const safeUrlLabel = escapeHtml(safeRoutedUrl || '已拦截非法协议链接');
    const safeExpectedFile = escapeHtml(expectedFile);
    acc.dispatchesToday += 1;
    updateAccountPill();
    const promptText = `[${pmeta.label} · ${acc.label} /u/${acc.authUserIndex}]\n${imgNode.data.prompt || '请填写画面/镜头提示词'}\n建议保存文件名: ${expectedFile}`;
    wbDraft = { imgNode, pid, pmeta, jid, expectedFile, promptText };
    title.textContent = `网页订阅交接 · ${pmeta.label}（零 API 费用）`;
    body.innerHTML = `
      <div class="insp-card" style="font-size:11.5px;line-height:1.55;">
        <div><strong>目标平台：</strong>${safeRoutedUrl ? `<a href="${safeHref}" target="_blank" rel="noopener" style="color:var(--accent-cyan);">${safeUrlLabel}</a>` : `<span style="color:#fda4af;">${safeUrlLabel}</span>`}</div>
        <div style="margin-top:4px;"><strong>收片目录命名：</strong><code style="color:#6ee7b7;">${safeExpectedFile}</code></div>
        <div style="margin-top:4px;color:var(--text-secondary);">将成片保存到 <code>projects/&lt;id&gt;/bridge/inbox/</code> 后，服务端 Watch Folder 会自动识别并作为新 Take 入轨。</div>
      </div>
      <div class="field-label" style="margin-top:8px;">已打包提示词（一键复制粘贴至网页端）</div>
      <textarea id="wbPromptBox" class="field-input" rows="4" style="font-family:var(--font-mono);font-size:11px;">${escapeHtml(promptText)}</textarea>
      <div class="row" style="margin-top:8px;">
        <button class="btn btn-sm btn-primary" id="btnWbCopy">一键复制提示词</button>
        ${safeRoutedUrl ? `<a class="btn btn-sm" href="${safeHref}" target="_blank" rel="noopener" style="text-decoration:none;">打开 ${escapeHtml(acc.label)} ↗</a>` : ''}
      </div>
    `;
    body.querySelector('#btnWbCopy').addEventListener('click', async () => {
      const box = body.querySelector('#wbPromptBox');
      if (!box) return;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(box.value);
          logActivity('已复制网页端提示词到剪贴板');
          return;
        }
      } catch {}
      try {
        box.select();
        const ok = document.execCommand && document.execCommand('copy');
        logActivity(ok ? '已通过兼容模式复制提示词' : '请手动按 Ctrl/Cmd+C 复制文本框内容');
      } catch {
        logActivity('请手动按 Ctrl/Cmd+C 复制文本框内容');
      }
    });
    return;
  }

  if (mode === 'focusedit') {
    const others = state.nodes.filter(n => n.type === 'image' && n.id !== imgNode.id);
    const curRefs = Array.isArray(imgNode.data.elRefs) ? imgNode.data.elRefs : [];
    feDraft.srcNodeId = others[0]?.id || imgNode.id;
    feDraft.tag = `@el_${curRefs.length + 1}`;
    title.textContent = '焦点编辑 · 跨图元素拾取 (@el)';
    body.innerHTML = `
      <div class="field-label">选择来源图像节点</div>
      <select id="feSrcSel" class="field-input">${(others.length ? others : [imgNode]).map(n => `<option value="${escapeHtml(n.id)}">${escapeHtml(n.title)}</option>`).join('')}</select>
      <div class="field-label" style="margin-top:8px;">拾取 ROI 区域</div>
      <div class="chips" id="feRoiChips">${['主角面部','服装材质','前景道具','整体光影'].map(r => `<span class="chip ${feDraft.roi===r?'active':''}" data-roi="${r}">${r}</span>`).join('')}</div>
      <div class="field-label" style="margin-top:8px;">引用标签（受 Omni 5 槽位上限约束：当前 ${curRefs.length}/5）</div>
      <input id="feTagInput" class="field-input" value="${escapeHtml(feDraft.tag)}" />
    `;
    body.querySelector('#feSrcSel').addEventListener('change', e => { feDraft.srcNodeId = e.target.value; });
    body.querySelector('#feTagInput').addEventListener('input', e => { feDraft.tag = e.target.value.trim() || '@el_1'; });
    body.querySelectorAll('[data-roi]').forEach(el => el.addEventListener('click', () => {
      feDraft.roi = el.dataset.roi;
      body.querySelectorAll('[data-roi]').forEach(c => c.classList.toggle('active', c === el));
    }));
    return;
  }

  if (mode === 'outpaint') {
    title.textContent = '扩图比例编辑器 (Outpaint)';
    body.innerHTML = `
      <div class="field-label">目标比例与锚点</div>
      <div class="chips" id="opRatios">${['16:9','9:16','1:1','4:3','3:4','21:9'].map(r => `<span class="chip ${r3TargetRatio === r ? 'active' : ''}" data-r="${r}">${r}</span>`).join('')}</div>
      <div class="insp-card" style="text-align:center;font-family:var(--font-mono);color:var(--accent-cyan);" id="opGeoReadout">1000×1000 → 1778×1000 (左右各扩 389px)</div>
    `;
    const updateGeo = () => {
      const ratios = {'16:9':16/9,'9:16':9/16,'1:1':1,'4:3':4/3,'3:4':3/4,'21:9':21/9};
      const rt = ratios[r3TargetRatio] || 16/9;
      const w = rt >= 1 ? Math.round(1000 * rt) : 1000;
      const h = rt >= 1 ? 1000 : Math.round(1000 / rt);
      body.querySelector('#opGeoReadout').textContent = `1000×1000 → ${w}×${h} (左扩 ${Math.floor((w-1000)/2)}px / 上扩 ${Math.floor((h-1000)/2)}px)`;
    };
    body.querySelectorAll('[data-r]').forEach(ch => ch.addEventListener('click', () => {
      r3TargetRatio = ch.dataset.r;
      body.querySelectorAll('[data-r]').forEach(x => x.classList.toggle('active', x === ch));
      updateGeo();
    }));
    updateGeo();
  } else if (mode === 'mask') {
    title.textContent = '蒙版重绘 / 智能擦除 (Inpaint Brush)';
    body.innerHTML = `
      <div style="font-size:11px;color:var(--text-secondary);">在画布上拖动涂抹需要擦除/重绘的区域：</div>
      <canvas id="maskCanvas" width="460" height="220" style="width:100%;border-radius:8px;border:1px solid var(--border-strong);background:#090b10;cursor:crosshair;"></canvas>
      <div class="row">
        <div><div class="field-label">画笔大小</div><input type="range" id="maskSize" min="6" max="48" value="20" style="width:100%;"></div>
        <div><div class="field-label">羽化 (0–32px)</div><input type="range" id="maskFeather" min="0" max="32" value="8" style="width:100%;"></div>
      </div>
      <input class="input" id="maskPrompt" value="无缝擦除选定区域并智能补全背景光影与纹理" placeholder="重绘提示词">
    `;
    const mc = body.querySelector('#maskCanvas');
    const mctx = mc.getContext('2d');
    let drawing = false;
    mc.addEventListener('mousedown', () => { drawing = true; });
    window.addEventListener('mouseup', () => { drawing = false; });
    mc.addEventListener('mousemove', (e) => {
      if (!drawing) return;
      const rect = mc.getBoundingClientRect();
      const x = (e.clientX - rect.left) * (mc.width / rect.width);
      const y = (e.clientY - rect.top) * (mc.height / rect.height);
      mctx.fillStyle = 'rgba(244,63,94,0.65)';
      mctx.beginPath(); mctx.arc(x, y, Number(body.querySelector('#maskSize').value) / 2, 0, Math.PI * 2); mctx.fill();
    });
  } else if (mode === 'orbit') {
    title.textContent = '多角度环绕矩阵 (Orbit Matrix)';
    body.innerHTML = `
      <div class="chips" id="orbPresets">
        <span class="chip ${r3OrbitPreset === 'turnaround4' ? 'active' : ''}" data-op="turnaround4">四向转身 (4格)</span>
        <span class="chip ${r3OrbitPreset === 'orbit8' ? 'active' : ''}" data-op="orbit8">8向环绕 (8格)</span>
        <span class="chip ${r3OrbitPreset === 'cinematic12' ? 'active' : ''}" data-op="cinematic12">电影机位 (12格)</span>
      </div>
      <div class="insp-card" style="font-family:var(--font-mono);color:#fcd34d;" id="orbCost">预估批量成本：$0.16（4 张 × $0.04）</div>
    `;
    body.querySelectorAll('[data-op]').forEach(ch => ch.addEventListener('click', () => {
      r3OrbitPreset = ch.dataset.op;
      const cnt = r3OrbitPreset === 'cinematic12' ? 12 : (r3OrbitPreset === 'orbit8' ? 8 : 4);
      body.querySelectorAll('[data-op]').forEach(x => x.classList.toggle('active', x === ch));
      body.querySelector('#orbCost').textContent = `预估批量成本：$${(cnt * 0.04).toFixed(2)}（${cnt} 张 × $0.04）`;
    }));
  }
}

function spawnGridSlice(imgNode, grid) {
  pushHistory();
  const count = grid === 5 ? 25 : 9;
  const shown = Math.min(count, 4); // Spawn clean preview batch in canvas to avoid clutter
  for (let i = 0; i < shown; i++) {
    const cid = uid('n_img');
    state.nodes.push({
      id: cid, type: 'image',
      x: imgNode.x + 320 + (i % 2) * 290,
      y: imgNode.y + Math.floor(i / 2) * 250,
      title: `${imgNode.title} · #${i + 1}/${count}`,
      data: { ratio: imgNode.data.ratio || '16:9', lens: '35mm', prompt: imgNode.data.prompt, generated: true, seed: `${imgNode.id}_g${i}` }
    });
    state.edges.push({ id: uid('e'), from: imgNode.id, to: cid });
  }
  renderAll();
  logActivity(`已执行 ${grid}×${grid} 宫格切片（${count} 格算法就绪，画布已展示前 ${shown} 格子节点）`);
  toast(`已完成 ${grid}×${grid} 切片并生成子节点`);
}

function alignSelected(mode) {
  if (selectedIds.size < 2) { toast('请先多选至少 2 个节点'); return; }
  pushHistory();
  const picked = state.nodes.filter(n => selectedIds.has(n.id));
  if (mode === 'left') {
    const minX = Math.min(...picked.map(n => n.x));
    picked.forEach(n => { n.x = minX; });
  } else if (mode === 'top') {
    const minY = Math.min(...picked.map(n => n.y));
    picked.forEach(n => { n.y = minY; });
  }
  saveLocal(); renderAll(); logActivity(`已对齐 ${picked.length} 个选中节点 (${mode})`);
}

function duplicateSelected() {
  if (selectedIds.size === 0) return;
  pushHistory();
  const idMap = new Map();
  const nextSel = new Set();
  state.nodes.filter(n => selectedIds.has(n.id)).forEach(n => {
    const nid = uid(`n_${n.type}`);
    idMap.set(n.id, nid);
    const clone = deepClone(n);
    clone.id = nid; clone.x += 48; clone.y += 48; clone.title = `${n.title} 副本`;
    state.nodes.push(clone);
    nextSel.add(nid);
  });
  state.edges.filter(e => idMap.has(e.from) && idMap.has(e.to)).forEach(e => {
    state.edges.push({ id: uid('e'), from: idMap.get(e.from), to: idMap.get(e.to) });
  });
  selectedIds = nextSel;
  saveLocal(); renderAll(); logActivity(`已复制 ${idMap.size} 个节点及内部连线`);
}

function autoLayoutLR() {
  if (typeof applySwimlaneLayout === 'function') {
    applySwimlaneLayout({ recordHistory: true, silent: false });
    return;
  }
  pushHistory();
  applyViewport(); saveLocal(); renderAll();
}

function runBatchTopo() {
  generationRunId += 1;
  const runId = generationRunId;
  const targets = state.nodes.filter(n => n.type === 'image' || n.type === 'video');
  const cost = computeProjectCost();
  logActivity(`启动拓扑批量任务 Run#${runId}：共 ${targets.length} 个生成节点，预估 $${cost.toFixed(2)}${cost > budgetCapUsd ? '（超预算！）' : ''}`, cost > budgetCapUsd ? 'warn' : 'info');
  document.getElementById('activityDrawer').classList.add('open');
  toast(`已启动批量任务 Run#${runId}（并发上限：视频 2 / 图像 3）`);
  setTimeout(() => {
    if (runId !== generationRunId) return;
    logActivity(`批量任务 Run#${runId} 全部完成（演示模式）`);
  }, 900);
}

function exportContactSheetPng() {
  const imgs = state.nodes.filter(n => n.type === 'image' || n.type === 'video');
  const cols = Math.min(3, Math.max(1, imgs.length));
  const rows = Math.ceil(imgs.length / cols);
  const c = document.createElement('canvas');
  c.width = cols * 640 + 40;
  c.height = rows * 380 + 80;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#0c0d12'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = '#f1f5f9'; ctx.font = '700 24px -apple-system, "PingFang SC", sans-serif';
  ctx.fillText('ReelNode · 分镜联系表 (Contact Sheet)', 24, 44);
  imgs.forEach((n, idx) => {
    const x = 20 + (idx % cols) * 640;
    const y = 70 + Math.floor(idx / cols) * 380;
    const frame = new Image();
    frame.src = generateDemoFrame(n.data.seed || n.id, n.title, '16:9');
    ctx.fillStyle = '#18181b'; ctx.fillRect(x, y, 616, 354);
    ctx.fillStyle = '#e5e7eb'; ctx.font = '600 15px -apple-system, sans-serif';
    ctx.fillText(`#${String(idx + 1).padStart(2,'0')} ${n.title}`, x + 12, y + 340);
  });
  const a = document.createElement('a');
  a.href = c.toDataURL('image/png');
  a.download = 'reelnode-contact-sheet.png';
  a.click();
  logActivity('已导出分镜联系表 reelnode-contact-sheet.png');
  toast('已导出分镜联系表 PNG');
}

function exportTimelineSrt() {
  let acc = 0;
  const lines = state.timelineOrder.filter(x => x.kind === 'video').map((c, i) => {
    const node = state.nodes.find(n => n.id === c.nodeId);
    const start = acc; acc += c.duration;
    const fmt = (sec) => {
      const ms = Math.round(sec * 1000);
      return `${String(Math.floor(ms/3600000)).padStart(2,'0')}:${String(Math.floor((ms%3600000)/60000)).padStart(2,'0')}:${String(Math.floor((ms%60000)/1000)).padStart(2,'0')},${String(ms%1000).padStart(3,'0')}`;
    };
    return `${i + 1}\n${fmt(start)} --> ${fmt(acc)}\n${node ? node.title : '分镜片段'}\n`;
  }).join('\n');
  downloadFile('reelnode-subtitles.srt', lines, 'text/plain;charset=utf-8');
  logActivity('已导出字幕文件 reelnode-subtitles.srt');
  toast('已导出 reelnode-subtitles.srt');
}

// Event Wiring
