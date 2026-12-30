/* ReelNode MVP - mvp-inspector.js */
'use strict';
// ---- v2.0 Production State & Helpers ----
const CAMERA_BODIES = ['ARRI Alexa 35', 'Sony Venice 2', 'Leica SL3'];
const CAMERA_LENSES = ['Cooke Anamorphic', 'Helios 44-2', '24mm f/1.4', '50mm f/1.2', '85mm f/1.4'];
const SLASH_PRESETS = ['/3view', '/grid9', '/grid4', '/next3s', '/prev5s', '/relight'];
const MCP_TOOL_LIST = [
  'canvas_get_graph', 'canvas_add_nodes', 'canvas_connect_edges',
  'script_upsert_shots', 'workflow_run_batch', 'take_select', 'export_render_mp4',
];
const PRICING_USD = {
  'veo-3.1-generate-preview': 0.35, 'veo-2.0-generate-001': 0.25,
  'gemini-omni-flow': 0.40, 'gemini-omni-flash-flow': 0.15,
  'gemini-2.5-flash-image': 0.04, 'imagen-3.0-generate-002': 0.03,
};
let budgetCapUsd = 10.0;
let activeInspTab = 'props';
let activityLogs = [{ time: '就绪', msg: 'ReelNode v2.0 已加载 · 本地演示模式可用', level: 'info' }];
let subjectVault = [
  { tag: '林默', kind: '角色', descriptor: '黑衣透明雨衣短发女主，冷峻眼神', voice: 'Aoede', hasRef: true },
  { tag: '雨夜巷口', kind: '场景', descriptor: '青蓝玫红霓虹倒影潮湿柏油路', voice: '', hasRef: true },
  { tag: '加密芯片', kind: '道具', descriptor: '发光蓝色微距金属数据芯片', voice: '', hasRef: false },
];
let cameraConfig = { body: 'ARRI Alexa 35', lens: 'Cooke Anamorphic', focal: '50mm', aperture: 'T2.0' };
let generationRunId = 0;

function loadInspectorEnvelopeSections() {
  try {
    if (typeof window !== 'undefined' && window.ReelNodeEnvelope && typeof window.ReelNodeEnvelope.getSection === 'function') {
      const savedVault = window.ReelNodeEnvelope.getSection('subjectVault', null);
      if (Array.isArray(savedVault) && savedVault.length > 0) subjectVault = savedVault;
      const savedCam = window.ReelNodeEnvelope.getSection('cameraConfig', null);
      if (savedCam && typeof savedCam === 'object') {
        cameraConfig = Object.assign({}, cameraConfig, savedCam);
      }
    }
  } catch { /* ignore */ }
}

function saveInspectorEnvelopeSection(name, value) {
  try {
    if (typeof window !== 'undefined' && window.ReelNodeEnvelope && typeof window.ReelNodeEnvelope.setSection === 'function') {
      return window.ReelNodeEnvelope.setSection(name, value);
    }
  } catch { /* ignore */ }
  return null;
}

loadInspectorEnvelopeSections();
if (typeof window !== 'undefined') {
  window.getSubjectVault = () => subjectVault;
  window.getCameraConfig = () => cameraConfig;
  window.setSubjectVault = (next) => {
    if (!Array.isArray(next)) return;
    subjectVault = next;
    saveInspectorEnvelopeSection('subjectVault', subjectVault);
  };
  window.setCameraConfig = (next) => {
    if (!next || typeof next !== 'object') return;
    cameraConfig = Object.assign({}, cameraConfig, next);
    saveInspectorEnvelopeSection('cameraConfig', cameraConfig);
  };
  window.loadInspectorEnvelopeSections = loadInspectorEnvelopeSections;
}

function logActivity(msg, level = 'info') {
  const now = new Date();
  const t = `${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}:${String(now.getSeconds()).padStart(2,'0')}`;
  activityLogs.unshift({ time: t, msg, level });
  if (activityLogs.length > 50) activityLogs.pop();
  renderActivityLogs();
}

function renderActivityLogs() {
  const list = document.getElementById('activityList');
  if (!list) return;
  list.innerHTML = activityLogs.map(l => `<div class="activity-item ${l.level}"><span style="font-family:var(--font-mono);opacity:0.65;">[${l.time}]</span> ${escapeHtml(l.msg)}</div>`).join('');
}

function computeProjectCost() {
  let total = 0;
  state.nodes.forEach(n => {
    if (n.type === 'video') {
      const m = n.data.model || settings.geminiVidModel || 'veo-3.1-generate-preview';
      total += (Number(n.data.duration) || 3) * (PRICING_USD[m] || 0.35);
    } else if (n.type === 'image') {
      total += PRICING_USD[settings.geminiImgModel || 'gemini-2.5-flash-image'] || 0.04;
    }
  });
  const pill = document.getElementById('costPill');
  if (pill) {
    pill.textContent = `预估 $${total.toFixed(2)}`;
    pill.classList.toggle('over', total > budgetCapUsd);
  }
  return total;
}

function compilePrompt(basePrompt) {
  const tags = [...String(basePrompt || '').matchAll(/@([a-zA-Z0-9_一-龥]+)/g)].map(m => m[1]);
  const missing = [];
  const snippets = [];
  [...new Set(tags)].forEach(tag => {
    const ent = subjectVault.find(e => e.tag === tag);
    if (!ent || !ent.hasRef) missing.push(tag);
    if (ent && ent.descriptor) snippets.push(`[${ent.tag}: ${ent.descriptor}]`);
  });
  const compiled = [
    String(basePrompt || '').trim(),
    snippets.length ? `Consistency: ${snippets.join('; ')}` : '',
    `Shot on ${cameraConfig.body}, ${cameraConfig.lens}, ${cameraConfig.focal}, ${cameraConfig.aperture}`,
  ].filter(Boolean).join('. ');
  return { compiled, missing, tags: [...new Set(tags)] };
}

function ensureTakes(node) {
  if (!Array.isArray(node.data.takes)) {
    node.data.takes = [{ id: 'take_1', label: 'Take 1', seed: node.data.seed || node.id }];
    node.data.activeTakeId = 'take_1';
  }
}

function renderInspector() {
  const body = document.getElementById('inspectorBody');
  if (!body) return;
  if (activeInspTab === 'vault') {
    body.innerHTML = `
      <div class="insp-card">
        <div class="insp-title"><span>一致性主体库 (@引用)</span><span class="node-badge">${subjectVault.length} 项</span></div>
        ${subjectVault.map((e, i) => `
          <div class="entity-card">
            <div style="overflow:hidden;">
              <div style="font-size:11.5px;font-weight:600;color:var(--text-primary);">@${escapeHtml(e.tag)} <span class="node-badge">${e.kind}</span></div>
              <div style="font-size:10px;color:var(--text-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(e.descriptor)}</div>
              <div style="font-size:9.5px;color:${e.hasRef ? '#34d399' : '#fcd34d'};">${e.hasRef ? '✓ 已绑定参考图' : '⚠ 缺少参考图'}${e.voice ? ' · 音色 ' + e.voice : ''}</div>
            </div>
            <button class="btn btn-sm" data-attach="${i}">挂载</button>
          </div>
        `).join('')}
      </div>
      <div class="insp-card">
        <div class="insp-title"><span>新增角色 / 场景主体</span></div>
        <input class="input" id="newEntTag" placeholder="标签名（如：反派黑客）">
        <input class="input" id="newEntDesc" placeholder="外观/场景一致性描述">
        <button class="btn btn-sm btn-primary" id="btnAddEnt">+ 添加至主体库</button>
      </div>
    `;
    body.querySelectorAll('[data-attach]').forEach(btn => {
      btn.addEventListener('click', () => {
        const ent = subjectVault[Number(btn.dataset.attach)];
        const sel = state.nodes.find(n => selectedIds.has(n.id));
        if (!sel) { toast('请先选中一个节点'); return; }
        if (sel.type === 'text' || sel.type === 'image') {
          sel.data.prompt = `@${ent.tag} ` + (sel.data.prompt || '');
        } else if (sel.type === 'video') {
          sel.data.refinePrompt = `@${ent.tag} ` + (sel.data.refinePrompt || '');
        }
        saveLocal();
        if (typeof rerenderSingleNode === 'function') {
          if (!rerenderSingleNode(sel.id)) renderNodes();
        } else renderNodes();
        renderInspector();
        logActivity(`已将 @${ent.tag} 挂载至「${sel.title}」`);
      });
    });
    body.querySelector('#btnAddEnt').addEventListener('click', () => {
      const tag = body.querySelector('#newEntTag').value.trim();
      const desc = body.querySelector('#newEntDesc').value.trim();
      if (!tag) return;
      subjectVault.push({ tag, kind: '角色', descriptor: desc || '自定义主体', voice: 'Kore', hasRef: false });
      saveInspectorEnvelopeSection('subjectVault', subjectVault);
      renderInspector(); logActivity(`新增主体 @${tag}`);
    });
    return;
  }

  if (activeInspTab === 'templates') {
    body.innerHTML = `
      <div class="insp-card">
        <div class="insp-title"><span>内置模板市场</span><span class="node-badge">3 套</span></div>
        <div style="display:flex;flex-direction:column;gap:6px;">
          <button class="btn btn-sm" id="btnTplRainy">1. 电影感雨夜追击 (16:9)</button>
          <button class="btn btn-sm" id="btnTplProduct">2. 30s 智能产品广告 (电商)</button>
          <button class="btn btn-sm btn-primary" id="btnTplComic34">3. 3:4 竖屏 AI 漫剧流水线</button>
          <button class="btn btn-sm" id="btnOpenStoryImport" style="border-color:rgba(56,189,248,0.55);color:#7dd3fc;">导入剧本→3:4 分镜</button>
        </div>
        <div class="row" style="margin-top:8px;">
          <button class="btn btn-sm" id="btnExportTplPack">脱敏导出模板包</button>
          <button class="btn btn-sm" id="btnAlignLeft">左对齐</button>
          <button class="btn btn-sm" id="btnAlignTop">顶对齐</button>
        </div>
      </div>
      <div class="insp-card">
        <div class="insp-title"><span>内置 MCP 控制器工具</span><span class="node-badge">v2.3</span></div>
        <div style="font-size:10px;color:var(--text-secondary);line-height:1.45;">桌面端 <code>server/mcp.mjs</code> 暴露以下工具供 Muse / agy / Claude / Codex 调用：</div>
        <div class="chips">${MCP_TOOL_LIST.map(t => `<span class="node-badge" style="font-family:var(--font-mono);">${t}</span>`).join('')}</div>
      </div>
    `;
    body.querySelector('#btnTplRainy').addEventListener('click', () => { loadStarterTemplate('rainy'); });
    body.querySelector('#btnTplProduct').addEventListener('click', () => { loadStarterTemplate('product'); });
    body.querySelector('#btnTplComic34').addEventListener('click', () => { loadStarterTemplate('comic34'); });
    body.querySelector('#btnOpenStoryImport').addEventListener('click', () => openR3Modal('storyimport', state.nodes[0] || null));
    body.querySelector('#btnExportTplPack').addEventListener('click', () => { exportSanitizedPack(); });
    body.querySelector('#btnAlignLeft').addEventListener('click', () => alignSelected('left'));
    body.querySelector('#btnAlignTop').addEventListener('click', () => alignSelected('top'));
    return;
  }

  // Default tab: Node Inspector
  const sel = state.nodes.find(n => selectedIds.has(n.id));
  if (!sel) {
    body.innerHTML = `<div class="insp-card" style="color:var(--text-secondary);font-size:11.5px;line-height:1.5;">
      未选中节点。点击画布任意节点可查看：<br>• 编译后提示词（@主体 + 相机块）<br>• A/B Take 版本切换与分支<br>• 9/25 宫格切片与 ROI 特写放大<br>• 预算成本与冲突检测
    </div>`;
    return;
  }
  ensureTakes(sel);
  const takeIdx = Math.max(0, sel.data.takes.findIndex(t => t.id === sel.data.activeTakeId));
  const baseP = sel.data.prompt || sel.data.refinePrompt || '';
  const compiled = compilePrompt(baseP);

  body.innerHTML = `
    <div class="insp-card">
      <div class="insp-title"><span>${escapeHtml(sel.title)}</span><span class="node-badge">${NODE_META[sel.type].label}</span></div>
      <div class="take-bar">
        <button class="node-icon-btn" id="btnTakePrev" title="上一版 Take">◀</button>
        <span>Take ${takeIdx + 1} / ${sel.data.takes.length}</span>
        <button class="node-icon-btn" id="btnTakeNext" title="下一版 Take">▶</button>
        <button class="btn btn-sm" id="btnTakeAdd" style="height:20px;">+ 新 Take</button>
        <button class="btn btn-sm" id="btnTakeBranch" style="height:20px;">分支</button>
      </div>
    </div>
    <div class="insp-card">
      <div class="insp-title"><span>电影摄影机控制块</span></div>
      <div class="row">
        <select class="select" id="camBody">${CAMERA_BODIES.map(b => `<option ${cameraConfig.body === b ? 'selected' : ''}>${b}</option>`).join('')}</select>
        <select class="select" id="camLens">${CAMERA_LENSES.map(l => `<option ${cameraConfig.lens === l ? 'selected' : ''}>${l}</option>`).join('')}</select>
      </div>
      <div class="field-label">编译后提示词（锁定参数）</div>
      <div style="font-size:10.5px;color:var(--text-secondary);background:rgba(255,255,255,0.03);padding:6px;border-radius:5px;line-height:1.4;">${escapeHtml(compiled.compiled)}</div>
      ${compiled.missing.length ? `<div class="warn-banner">⚠ 未绑定参考图：${compiled.missing.map(t => '@' + escapeHtml(t)).join('、')}</div>` : ''}
    </div>
    ${sel.type === 'image' ? `
    <div class="insp-card" style="border-color:${normalizeImageEngineOverride(sel.data.engineOverride) === 'gpt-image' ? 'rgba(245,158,11,0.6)' : 'rgba(56,189,248,0.4)'};">
      <div class="insp-title">
        <span>生图引擎 Override</span>
        <span class="node-badge" id="imgEngineOverrideBadge" style="${normalizeImageEngineOverride(sel.data.engineOverride) === 'gpt-image' ? 'background:rgba(245,158,11,0.22);color:#fcd34d;' : 'background:rgba(56,189,248,0.18);color:#7dd3fc;'}">${normalizeImageEngineOverride(sel.data.engineOverride) === 'gpt-image' ? 'Override · GPT 生图' : '默认 · Gemini'}</span>
      </div>
      <select id="imgEngineOverrideSel" class="field-input" style="margin-bottom:6px;">
        <option value="" ${!normalizeImageEngineOverride(sel.data.engineOverride) ? 'selected' : ''}>默认（Gemini）</option>
        <option value="gpt-image" ${normalizeImageEngineOverride(sel.data.engineOverride) === 'gpt-image' ? 'selected' : ''}>GPT 生图（override）</option>
      </select>
      <div class="row">
        <button class="btn btn-sm btn-primary" id="btnEnqueueImageNode">入队生成（${normalizeImageEngineOverride(sel.data.engineOverride) === 'gpt-image' ? 'GPT 生图' : 'Gemini'}）</button>
      </div>
    </div>
    <div class="insp-card">
      <div class="insp-title"><span>图像进阶工具</span></div>
      <div class="row">
        <button class="btn btn-sm" id="btnSlice9">9宫格</button>
        <button class="btn btn-sm" id="btnSlice25">25宫格</button>
        <button class="btn btn-sm" id="btnRoiZoom">ROI 特写</button>
      </div>
      <div class="row">
        <button class="btn btn-sm" id="btnOpenOutpaint">扩图比例</button>
        <button class="btn btn-sm" id="btnOpenMask">蒙版擦除</button>
        <button class="btn btn-sm" id="btnOpenOrbit">多角矩阵</button>
      </div>
      <div class="row" style="margin-top:4px;">
        <button class="btn btn-sm btn-primary" id="btnOpenDirector3d">3D 导演台</button>
        <button class="btn btn-sm" id="btnOpenFocusEdit">焦点编辑 @el</button>
      </div>
    </div>` : ''}
    ${(sel.type === 'image' || sel.type === 'video') ? `
    <div class="insp-card" style="border-color:rgba(16,185,129,0.45);">
      <div class="insp-title"><span>网页订阅桥接</span><span class="node-badge" style="background:rgba(16,185,129,0.2);color:#6ee7b7;">默认 · $0</span></div>
      <select id="wbProvSel" class="field-input" style="margin-bottom:6px;">
        ${sel.type === 'image'
          ? (normalizeImageEngineOverride(sel.data.engineOverride) === 'gpt-image'
              ? `<option value="gpt-image" selected>GPT Image · GPT 生图 (Override)</option>`
              : `<option value="nano-banana-3-web" selected>Nano Banana 3 · Gemini 网页</option>`)
          : `<option value="omni-flow-web" ${sel.data.webProvider==='omni-flow-web'||!sel.data.webProvider?'selected':''}>Omni · Google Flow（5参考槽/原声）</option>
             <option value="veo-web" ${sel.data.webProvider==='veo-web'?'selected':''}>Veo · Gemini 网页</option>
             <option value="flow-veo-web" ${sel.data.webProvider==='flow-veo-web'?'selected':''}>Veo · Google Flow</option>`}
      </select>
      <div class="row">
        <button class="btn btn-sm btn-primary" id="btnWbDispatch">打包并去网页生成</button>
        <button class="btn btn-sm" id="btnWbSimIngest">模拟收片入轨</button>
      </div>
    </div>` : ''}
    ${sel.type === 'video' ? `
    <div class="insp-card" style="border-color:rgba(56,189,248,0.4);">
      <div class="insp-title"><span>尾帧提示词（同镜首帧→尾帧）</span><span class="node-badge">与跨段接力独立</span></div>
      <div class="row">
        <button class="btn btn-sm btn-primary" id="btnInspGenLastFrame">生成尾帧提示词</button>
        ${sel.data.lastFramePrompt ? `<button class="btn btn-sm" id="btnInspCopyLastFrame">复制</button>` : ''}
      </div>
      ${sel.data.lastFramePrompt ? `<pre style="font-size:9.5px;white-space:pre-wrap;color:var(--text-secondary);background:rgba(15,23,42,0.55);padding:6px;border-radius:5px;max-height:110px;overflow:auto;">${escapeHtml(sel.data.lastFramePrompt)}</pre>` : '<div style="font-size:10px;color:var(--text-muted);">用于生成同一镜头从首帧到落点尾帧的静态提示词；跨段尾帧接力请在 R18 Studio「提取尾帧 / 确认」中操作。</div>'}
      ${sel.data.lastFramePhotographyParams ? `<pre data-insp-last-frame-photo="1" style="font-size:9px;white-space:pre-wrap;color:#bae6fd;background:rgba(14,116,144,0.18);border:1px solid rgba(56,189,248,0.28);padding:5px;border-radius:5px;margin-top:4px;max-height:80px;overflow:auto;">摄影参数：${escapeHtml(typeof sel.data.lastFramePhotographyParams === 'string' ? sel.data.lastFramePhotographyParams : JSON.stringify(sel.data.lastFramePhotographyParams, null, 2))}</pre>` : ''}
    </div>` : ''}
    ${(typeof getNodeDeleteProtection === 'function' && getNodeDeleteProtection(sel).protected) ? `
    <div class="insp-card" style="border-color:rgba(244,63,94,0.45);">
      <div class="insp-title"><span>删除保护</span><span class="stale-badge">${escapeHtml(getNodeDeleteProtection(sel).label || '受保护')}</span></div>
      <div style="font-size:10px;color:#fda4af;line-height:1.4;">${escapeHtml(getNodeDeleteProtection(sel).reason)}</div>
      <div class="row" style="margin-top:6px;">
        <button class="btn btn-sm btn-danger" id="btnForceDeleteProtected" type="button">强制删除（二次确认）</button>
      </div>
    </div>` : ''}
  `;
  if (typeof renderReferenceInspectorSection === 'function') renderReferenceInspectorSection(body, sel);
  if (typeof renderHuobaoInspectorSection === 'function') renderHuobaoInspectorSection(body, sel);
  body.querySelector('#camBody').addEventListener('change', (e) => { cameraConfig.body = e.target.value; saveInspectorEnvelopeSection('cameraConfig', cameraConfig); renderInspector(); });
  body.querySelector('#camLens').addEventListener('change', (e) => { cameraConfig.lens = e.target.value; saveInspectorEnvelopeSection('cameraConfig', cameraConfig); renderInspector(); });
  body.querySelector('#btnTakePrev').addEventListener('click', () => {
    const next = (takeIdx - 1 + sel.data.takes.length) % sel.data.takes.length;
    sel.data.activeTakeId = sel.data.takes[next].id; sel.data.seed = sel.data.takes[next].seed;
    saveLocal();
    if (typeof rerenderSingleNode === 'function') {
      if (!rerenderSingleNode(sel.id)) renderNodes();
    } else renderNodes();
    renderInspector();
  });
  body.querySelector('#btnTakeNext').addEventListener('click', () => {
    const next = (takeIdx + 1) % sel.data.takes.length;
    sel.data.activeTakeId = sel.data.takes[next].id; sel.data.seed = sel.data.takes[next].seed;
    saveLocal();
    if (typeof rerenderSingleNode === 'function') {
      if (!rerenderSingleNode(sel.id)) renderNodes();
    } else renderNodes();
    renderInspector();
  });
  body.querySelector('#btnTakeAdd').addEventListener('click', () => {
    const tid = 'take_' + (sel.data.takes.length + 1);
    const nseed = `${sel.id}_${Date.now()}`;
    sel.data.takes.push({ id: tid, label: `Take ${sel.data.takes.length + 1}`, seed: nseed });
    sel.data.activeTakeId = tid; sel.data.seed = nseed;
    saveLocal();
    if (typeof rerenderSingleNode === 'function') {
      if (!rerenderSingleNode(sel.id)) renderNodes();
    } else renderNodes();
    renderInspector();
    logActivity(`为「${sel.title}」生成新版本 ${tid}`);
  });
  body.querySelector('#btnTakeBranch').addEventListener('click', () => duplicateSelected());
  const s9 = body.querySelector('#btnSlice9');
  if (s9) s9.addEventListener('click', () => spawnGridSlice(sel, 3));
  const s25 = body.querySelector('#btnSlice25');
  if (s25) s25.addEventListener('click', () => spawnGridSlice(sel, 5));
  const roi = body.querySelector('#btnRoiZoom');
  const opBtn = body.querySelector('#btnOpenOutpaint');
  if (opBtn) opBtn.addEventListener('click', () => openR3Modal('outpaint', sel));
  const mkBtn = body.querySelector('#btnOpenMask');
  if (mkBtn) mkBtn.addEventListener('click', () => openR3Modal('mask', sel));
  const obBtn = body.querySelector('#btnOpenOrbit');
  if (obBtn) obBtn.addEventListener('click', () => openR3Modal('orbit', sel));
  const d3Btn = body.querySelector('#btnOpenDirector3d');
  if (d3Btn) d3Btn.addEventListener('click', () => openR3Modal('director3d', sel));
  const feBtn = body.querySelector('#btnOpenFocusEdit');
  if (feBtn) feBtn.addEventListener('click', () => openR3Modal('focusedit', sel));
  const imgOvSel = body.querySelector('#imgEngineOverrideSel');
  if (imgOvSel) imgOvSel.addEventListener('change', (e) => {
    const nextOv = normalizeImageEngineOverride(e.target.value);
    sel.data.engineOverride = nextOv;
    sel.data.webProvider = nextOv === 'gpt-image' ? 'gpt-image' : 'nano-banana-3-web';
    saveLocal();
    if (typeof rerenderSingleNode === 'function') {
      if (!rerenderSingleNode(sel.id)) renderNodes();
    } else renderNodes();
    renderInspector();
    logActivity(`「${sel.title}」生图引擎已切换为：${nextOv === 'gpt-image' ? 'Override · GPT 生图' : '默认 · Gemini'}`);
  });
  const genLfBtn = body.querySelector('#btnInspGenLastFrame');
  if (genLfBtn) genLfBtn.addEventListener('click', async () => {
    if (typeof generateLastFramePromptForNode === 'function') {
      await generateLastFramePromptForNode(sel);
      renderInspector();
    }
  });
  const copyLfBtn = body.querySelector('#btnInspCopyLastFrame');
  if (copyLfBtn) copyLfBtn.addEventListener('click', () => {
    if (typeof copyText === 'function') copyText(sel.data.lastFramePrompt || '');
  });
  const forceDelBtn = body.querySelector('#btnForceDeleteProtected');
  if (forceDelBtn) forceDelBtn.addEventListener('click', () => {
    if (typeof deleteNode === 'function') {
      deleteNode(sel.id, { force: true });
    }
  });
  const enqImgBtn = body.querySelector('#btnEnqueueImageNode');
  if (enqImgBtn) enqImgBtn.addEventListener('click', async () => {
    const ov = normalizeImageEngineOverride(sel.data.engineOverride);
    if (typeof window.enqueueUnifiedQueueTask === 'function') {
      await window.enqueueUnifiedQueueTask('image', sel.title || '图片节点', sel.data.prompt || '', { engineOverride: ov, nodeId: sel.id });
      const drawer = document.getElementById('queueDrawer');
      if (drawer) drawer.classList.add('open');
      toast(`已入队（${ov === 'gpt-image' ? 'Override · GPT 生图' : '默认 · Gemini'}）：${sel.title}`);
    }
  });
  const wbSel = body.querySelector('#wbProvSel');
  if (wbSel) wbSel.addEventListener('change', (e) => { sel.data.webProvider = e.target.value; saveLocal(); });
  const wbDisp = body.querySelector('#btnWbDispatch');
  if (wbDisp) wbDisp.addEventListener('click', () => openR3Modal('webbridge', sel));
  const wbSim = body.querySelector('#btnWbSimIngest');
  if (wbSim) wbSim.addEventListener('click', () => {
    pushHistory();
    const pid = sel.data.webProvider || (sel.type === 'image' ? 'nano-banana-3-web' : 'omni-flow-web');
    const pmeta = WEB_PROVIDERS[pid] || WEB_PROVIDERS['nano-banana-3-web'];
    const jid = `wb_${Date.now().toString(36)}`;
    if (!Array.isArray(sel.data.takes)) sel.data.takes = [];
    const tid = `take_${jid}`;
    sel.data.takes.push({ id: tid, label: `${pmeta.label.split('·')[0].trim()} 网页成片`, source: 'WEB_BRIDGE', filename: `${sel.id}__${jid}.${pmeta.ext}`, seed: tid });
    sel.data.activeTakeId = tid;
    sel.data.generated = true;
    logActivity(`已模拟收片入轨：${sel.id}__${jid}.${pmeta.ext} → 「${sel.title}」`);
    renderAll();
  });
  if (roi) roi.addEventListener('click', () => {
    pushHistory();
    const cid = uid('n_img');
    state.nodes.push({ id: cid, type: 'image', x: sel.x + 310, y: sel.y + 40, title: `${sel.title} · ROI特写`, data: { ratio: sel.data.ratio || '16:9', lens: '85mm · f/1.4 (ECU)', prompt: sel.data.prompt, generated: true, seed: cid + '_roi' } });
    state.edges.push({ id: uid('e'), from: sel.id, to: cid });
    renderAll(); logActivity(`已从「${sel.title}」派生 ROI 微距特写节点`);
  });
}


let r3Mode = null;
let r3OrbitPreset = 'turnaround4';
let r3TargetRatio = '16:9';

  let d3State = { azimuth: 25, pitch: 18, distance: 11, fovDeg: 52, objects: [
  { id: 'actor_1', type: 'mannequin', label: '主角 A', x: -0.6, y: 0, z: 0.2, h: 1.75, r: 0.28, color: '#38bdf8' },
  { id: 'actor_2', type: 'mannequin', label: '对手 B', x: 0.9, y: 0, z: -0.9, h: 1.72, r: 0.28, color: '#f472b6' },
  { id: 'prop_1', type: 'box', label: '道具箱', x: 0.1, y: 0, z: 1.2, w: 0.7, h: 0.6, d: 0.7, color: '#f59e0b' },
]};
let d3LastDataUrl = '';
let feDraft = { srcNodeId: '', roi: '主角面部', tag: '@el_1' };

function sanitizeTplClient(obj) {
  const SECRET_RE = /(api[_-]?key|token|secret|password|authorization)/i;
  const ABS_RE = /^(\/Users\/|\/home\/|[A-Za-z]:\\)/;
  const B64_RE = /^data:[a-z0-9/+-]+;base64,/i;
  const clean = (val, key = '') => {
    if (SECRET_RE.test(key)) return undefined;
    if (typeof val === 'string') {
      if (B64_RE.test(val) || ABS_RE.test(val)) return '';
      return val.replace(/AIza[0-9A-Za-z_-]{20,}/g, '').replace(/sk-[0-9A-Za-z_-]{16,}/g, '');
    }
    if (Array.isArray(val)) return val.map(v => clean(v));
    if (val && typeof val === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(val)) {
        const c = clean(v, k);
        if (c !== undefined) out[k] = c;
      }
      return out;
    }
    return val;
  };
  return clean(obj);
}

function exportSanitizedPack() {
  const clean = sanitizeTplClient({ schema: 'reelnode-template-pack/v1', exportedAt: new Date().toISOString(), nodes: state.nodes, edges: state.edges });
  const blob = new Blob([JSON.stringify(clean, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'reelnode-template-pack-sanitized.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  logActivity('已脱敏导出模板包 JSON（已剥离 Key / 绝对路径 / Base64）');
}

function loadStarterTemplate(kind) {
  if (typeof window !== 'undefined' && typeof window.confirmReplaceCanvasState === 'function') {
    if (!window.confirmReplaceCanvasState('加载示例模板')) return;
  } else if (typeof clearAllActivePolls === 'function') {
    clearAllActivePolls();
  } else if (typeof activePolls === 'object' && activePolls) {
    Object.keys(activePolls).forEach((k) => {
      if (activePolls[k] && activePolls[k].timer) {
        try { clearInterval(activePolls[k].timer); } catch { /* ignore */ }
      }
      delete activePolls[k];
    });
  }
  pushHistory();
  if (kind === 'rainy') {
    buildDemoProject();
    logActivity('已加载模板：电影感雨夜追击 (16:9)');
  } else if (kind === 'product') {
    state.nodes = [
      { id: 'p_scr', type: 'script', x: 60, y: 120, title: '30s 产品广告脚本', data: { shots: [{ num: '01', size: 'ECU', move: 'orbit', duration: 5, imgPrompt: '极简暗场金属降噪耳机特写', vidPrompt: '180° 缓慢环绕高光', sfx: '静谧，不止于降噪。' }] } },
      { id: 'p_img', type: 'image', x: 400, y: 100, title: '主KV 棚拍图', data: { ratio: '16:9', lens: '85mm', prompt: '商业棚拍暗调轮廓光产品特写', generated: true, seed: 'prod_kv' } },
      { id: 'p_vid', type: 'video', x: 720, y: 100, title: '环绕展示 Omni Flash', data: { model: 'gemini-omni-flash-flow', move: 'orbit', duration: 8, prompt: '产品缓慢旋转高光流转' } },
      { id: 'p_tts', type: 'audio', x: 720, y: 370, title: '质感男声口播', data: { mode: 'TTS', voice: 'Charon', text: '新一代旗舰降噪，让世界瞬间安静。' } },
      { id: 'p_cmp', type: 'compose', x: 1060, y: 190, title: '广告成片轨', data: { clips: [] } },
    ];
    state.edges = [
      { id: uid('e'), from: 'p_scr', to: 'p_img' },
      { id: uid('e'), from: 'p_img', to: 'p_vid' },
      { id: uid('e'), from: 'p_vid', to: 'p_cmp' },
      { id: uid('e'), from: 'p_tts', to: 'p_cmp' },
    ];
    logActivity('已加载模板：30s 智能产品广告');
  } else if (kind === 'comic34') {
    state.nodes = [
      { id: 'c_scr', type: 'script', x: 60, y: 120, title: '3:4 竖屏漫剧分镜', data: { shots: [{ num: '01', size: 'MCU', move: 'push', duration: 3, imgPrompt: '3:4 竖屏韩漫厚涂，@char_main 雨中回眸', vidPrompt: '轻推近眼神特写', sfx: '你以为我还会等吗？' }] } },
      { id: 'c_txt', type: 'text', x: 390, y: 30, title: '画风与角色锁定', data: { prompt: '@char_main 韩漫精修厚涂，清晰线稿，冷暖对比，3:4 竖屏' } },
      { id: 'c_img', type: 'image', x: 400, y: 210, title: '分镜主图 3:4', data: { ratio: '3:4', lens: '50mm', prompt: '@char_main 情绪特写，雨夜街灯', generated: true, seed: 'comic_34' } },
      { id: 'c_vid', type: 'video', x: 720, y: 150, title: '微动态漫剧镜', data: { model: 'gemini-omni-flow', move: 'push', duration: 5, prompt: '发丝与雨滴飘动，缓推' } },
      { id: 'c_tts', type: 'audio', x: 720, y: 400, title: '主角对白配音', data: { mode: 'TTS', voice: 'Kore', text: '你以为我还会等吗？' } },
      { id: 'c_cmp', type: 'compose', x: 1060, y: 200, title: '3:4 成片导出', data: { clips: [] } },
    ];
    state.edges = [
      { id: uid('e'), from: 'c_scr', to: 'c_img' },
      { id: uid('e'), from: 'c_txt', to: 'c_img' },
      { id: uid('e'), from: 'c_img', to: 'c_vid' },
      { id: uid('e'), from: 'c_vid', to: 'c_cmp' },
      { id: uid('e'), from: 'c_tts', to: 'c_cmp' },
    ];
    logActivity('已加载模板：3:4 竖屏 AI 漫剧分镜流水线');
  }
  applyViewport();
  renderAll();
}

function d3Project(pt, cam, w, h) {
  const az = cam.azimuth * Math.PI / 180, el = cam.pitch * Math.PI / 180;
  const dist = cam.distance, tx = 0, ty = 1.0, tz = 0;
  const px = tx + dist * Math.cos(el) * Math.sin(az);
  const py = ty + dist * Math.sin(el);
  const pz = tz + dist * Math.cos(el) * Math.cos(az);
  let fx = tx - px, fy = ty - py, fz = tz - pz;
  const fl = Math.hypot(fx, fy, fz) || 1; fx /= fl; fy /= fl; fz /= fl;
  let rx = -fz, ry = 0, rz = fx;
  const rl = Math.hypot(rx, ry, rz) || 1; rx /= rl; rz /= rl;
  const ux = ry * fz - rz * fy, uy = rz * fx - rx * fz, uz = rx * fy - ry * fx;
  const dx = pt[0] - px, dy = pt[1] - py, dz = pt[2] - pz;
  const cx = dx * rx + dy * ry + dz * rz;
  const cy = dx * ux + dy * uy + dz * uz;
  const cz = dx * fx + dy * fy + dz * fz;
  if (cz <= 0.1) return null;
  const f = (h / 2) / Math.tan((cam.fovDeg * Math.PI / 180) / 2);
  return { x: w / 2 + (cx / cz) * f, y: h / 2 - (cy / cz) * f, z: cz, scale: f / cz };
}
