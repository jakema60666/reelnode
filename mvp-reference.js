/* ReelNode MVP - mvp-reference.js
 * Reference / Asset / Turnaround / Anchor Grid nodes, @引用槽位, STALE propagation, and mobile touch helpers.
 */
'use strict';

const REFERENCE_NODE_TYPES = ['character_card', 'scene_card', 'turnaround_4', 'anchor_grid'];

const DEFAULT_SLOT_TAGS = {
  character_card: '角色',
  scene_card: '场景',
  turnaround_4: '四视图',
  anchor_grid: '锚点',
};

// Mirrors src/lib/round2Features.js ORBIT_PRESETS exactly
const ORBIT_PRESETS = {
  turnaround4: [
    { id: 'front', label: '正面 0°' }, { id: 'right', label: '右侧 90°' },
    { id: 'back', label: '背面 180°' }, { id: 'left', label: '左侧 270°' },
  ],
  orbit8: [
    { id: 'a0', label: '0°' }, { id: 'a45', label: '45°' }, { id: 'a90', label: '90°' }, { id: 'a135', label: '135°' },
    { id: 'a180', label: '180°' }, { id: 'a225', label: '225°' }, { id: 'a270', label: '270°' }, { id: 'a315', label: '315°' },
  ],
  cinematic12: Array.from({ length: 12 }, (_, i) => ({ id: `c_${i}`, label: `角度 ${i + 1}` })),
};

// Mirrors server/consistencyEngine.mjs buildCharacterTurnaroundPreset / buildSceneAnchorGridPreset
const ANCHOR_GRID_PRESETS = {
  character_turnaround: {
    id: 'character_turnaround',
    label: '角色三视图/4格锚点',
    cols: 2,
    panels: [
      { id: 'front_hero', label: '1. 正面主像 (0°)' },
      { id: 'three_quarter', label: '2. 四分之三侧面 (45°)' },
      { id: 'side_profile', label: '3. 正侧面轮廓 (90°)' },
      { id: 'full_body', label: '4. 全身服装设定' },
    ],
  },
  scene_9_grid: {
    id: 'scene_9_grid',
    label: '场景9宫格锚点',
    cols: 3,
    panels: [
      { id: 'establishing', label: '1. 建立远景' },
      { id: 'reverse_wide', label: '2. 反打远景' },
      { id: 'ots_a', label: '3. 过肩轴 A' },
      { id: 'ots_b', label: '4. 过肩轴 B' },
      { id: 'mid_focal', label: '5. 中景核心区' },
      { id: 'lighting_cu', label: '6. 光影特写' },
      { id: 'prop_cu', label: '7. 关键道具' },
      { id: 'high_overview', label: '8. 高机位调度' },
      { id: 'low_atmo', label: '9. 低机位氛围' },
    ],
  },
};

function isReferenceNodeType(type) {
  return REFERENCE_NODE_TYPES.includes(String(type || ''));
}

function createReferenceNodeData(type, overrides = {}) {
  const base = (() => {
    if (type === 'character_card') {
      return {
        slotTag: DEFAULT_SLOT_TAGS.character_card,
        locked: true,
        imageUrl: '',
        passportId: '',
        seed: `char_${Date.now().toString(36)}`,
        lockChecklist: {
          appearance: '鹅蛋脸，冷峻眼神，左眉尾细小疤痕',
          outfit: '黑色透明雨衣，深灰机能高领内搭',
          hair: '齐耳利落短发，微湿碎发贴额',
        },
        lockNotes: '',
        stale: false,
      };
    }
    if (type === 'scene_card') {
      return {
        slotTag: DEFAULT_SLOT_TAGS.scene_card,
        locked: true,
        imageUrl: '',
        passportId: '',
        seed: `scene_${Date.now().toString(36)}`,
        lockChecklist: {
          layout: '窄巷纵深构图，左侧铁楼梯，右侧霓虹灯牌墙',
          lighting: '雨夜低照度侧逆光，湿润柏油路镜面反光',
          colorTone: '青蓝冷调为主，玫红与琥珀高光点缀',
        },
        lockNotes: '',
        stale: false,
      };
    }
    if (type === 'turnaround_4') {
      return {
        slotTag: DEFAULT_SLOT_TAGS.turnaround_4,
        locked: true,
        preset: 'turnaround4',
        seed: `turn_${Date.now().toString(36)}`,
        imageUrl: '',
        angles: ORBIT_PRESETS.turnaround4.map((a) => ({ ...a })),
        stale: false,
      };
    }
    if (type === 'anchor_grid') {
      const def = ANCHOR_GRID_PRESETS.character_turnaround;
      return {
        slotTag: DEFAULT_SLOT_TAGS.anchor_grid,
        locked: true,
        preset: def.id,
        seed: `anchor_${Date.now().toString(36)}`,
        imageUrl: '',
        panels: def.panels.map((p) => ({ ...p })),
        stale: false,
      };
    }
    return {};
  })();
  return Object.assign({}, base, overrides);
}

function getReferenceSlotBadge(node) {
  if (!node || !isReferenceNodeType(node.type)) return '';
  const raw = String((node.data && node.data.slotTag) || '').trim().replace(/^@+/, '');
  return `@${raw || DEFAULT_SLOT_TAGS[node.type] || '参考'}`;
}

function collectReferenceSlotsForNode(targetNodeId) {
  const seen = new Set();
  const out = [];
  state.edges.forEach((e) => {
    if (e.to !== targetNodeId) return;
    const src = state.nodes.find((n) => n.id === e.from);
    if (!src || !isReferenceNodeType(src.type) || seen.has(src.id)) return;
    seen.add(src.id);
    out.push({
      edgeId: e.id,
      nodeId: src.id,
      type: src.type,
      title: src.title,
      slot: getReferenceSlotBadge(src),
      locked: !(src.data && src.data.locked === false),
    });
  });
  return out;
}

function propagateStaleFromReference(sourceNodeId, reason = 'reference_updated') {
  const srcNode = state.nodes.find((n) => n.id === sourceNodeId);
  if (!srcNode) return { staleNodeIds: [], updatedCount: 0 };

  const adj = new Map();
  state.edges.forEach((e) => {
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from).push(e.to);
  });

  const visited = new Set([sourceNodeId]);
  const queue = [...(adj.get(sourceNodeId) || [])];
  const staleNodeIds = [];
  const nowIso = new Date().toISOString();

  while (queue.length > 0) {
    const currId = queue.shift();
    if (visited.has(currId)) continue;
    visited.add(currId);
    const curr = state.nodes.find((n) => n.id === currId);
    if (!curr) continue;
    if (!curr.data || typeof curr.data !== 'object') curr.data = {};
    if (curr.type === 'script' || curr.type === 'image' || curr.type === 'video') {
      curr.data.stale = true;
      curr.data.staleReason = reason;
      curr.data.staleAt = nowIso;
      const by = Array.isArray(curr.data.staleBy) ? curr.data.staleBy.slice() : [];
      if (!by.includes(sourceNodeId)) by.push(sourceNodeId);
      curr.data.staleBy = by;
      staleNodeIds.push(curr.id);
    }
    (adj.get(currId) || []).forEach((nxt) => { if (!visited.has(nxt)) queue.push(nxt); });
  }

  saveLocal();
  if (staleNodeIds.length > 0) {
    logActivity(`参考节点「${srcNode.title}」已更新，已将 ${staleNodeIds.length} 个下游分镜/画面节点标记为 STALE`, 'warn');
  }
  return { staleNodeIds, updatedCount: staleNodeIds.length };
}

function clearNodeStaleFlag(nodeId) {
  const n = state.nodes.find((x) => x.id === nodeId);
  if (!n || !n.data) return;
  n.data.stale = false;
  delete n.data.staleReason;
  delete n.data.staleAt;
  n.data.staleBy = [];
  saveLocal();
  renderAll();
  toast(`已清除「${n.title}」STALE 标记`);
}

function buildReferenceMetaForSave() {
  const referenceNodes = state.nodes
    .filter((n) => isReferenceNodeType(n.type))
    .map((n) => ({
      id: n.id,
      type: n.type,
      title: n.title,
      slot: getReferenceSlotBadge(n),
      locked: !(n.data && n.data.locked === false),
      preset: (n.data && n.data.preset) || '',
      lockChecklist: (n.data && n.data.lockChecklist) || null,
      lockNotes: (n.data && n.data.lockNotes) || '',
      passportId: (n.data && n.data.passportId) || '',
      stale: Boolean(n.data && n.data.stale),
    }));
  const referenceLinks = [];
  const staleNodes = [];
  state.nodes.forEach((n) => {
    const slots = collectReferenceSlotsForNode(n.id);
    if (slots.length > 0) {
      referenceLinks.push({ targetNodeId: n.id, slots });
    }
    if (n.data && n.data.stale) {
      staleNodes.push({
        nodeId: n.id,
        reason: n.data.staleReason || 'reference_updated',
        staleBy: Array.isArray(n.data.staleBy) ? n.data.staleBy : [],
      });
    }
  });
  return { referenceNodes, referenceLinks, staleNodes };
}

function markReferenceUpdated(node, reason = 'reference_updated', rerender = false) {
  const res = propagateStaleFromReference(node.id, reason);
  if (rerender || res.updatedCount > 0) {
    renderNodes();
    renderInspector();
  }
}

function connectRefToTarget(refNode) {
  const target = state.nodes.find((n) => n.id !== refNode.id && (n.type === 'script' || n.type === 'image' || n.type === 'video'));
  if (!target) { toast('画布上暂无分镜/图像/视频节点'); return; }
  if (state.edges.some((e) => e.from === refNode.id && e.to === target.id)) {
    toast(`已连接到「${target.title}」`);
    return;
  }
  connectNodes(refNode.id, target.id);
  renderNodes();
  renderInspector();
}

function attachRefImageHandlers(box, node) {
  const fileInp = box.querySelector('input[type=file]');
  if (!fileInp) return;
  box.addEventListener('click', () => fileInp.click());
  box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('dragover'); });
  box.addEventListener('dragleave', () => box.classList.remove('dragover'));
  box.addEventListener('drop', (e) => {
    e.preventDefault();
    box.classList.remove('dragover');
    const f = e.dataTransfer.files[0];
    if (f && f.type.startsWith('image/')) {
      loadLocalImage(node, f);
      markReferenceUpdated(node, `${node.type}_image_updated`, true);
    }
  });
  fileInp.addEventListener('change', () => {
    if (fileInp.files[0]) {
      loadLocalImage(node, fileInp.files[0]);
      markReferenceUpdated(node, `${node.type}_image_updated`, true);
    }
  });
}

function buildCharacterCardBody(body, node) {
  if (!node.data.lockChecklist) node.data.lockChecklist = { appearance: '', outfit: '', hair: '' };
  const lc = node.data.lockChecklist;
  const locked = node.data.locked !== false;
  const slot = getReferenceSlotBadge(node);
  const cachedImg = (mediaCache[node.id] && mediaCache[node.id].imgUrl)
    || node.data.imageUrl
    || generateDemoFrame(node.data.seed || node.id, node.title, '3:4', 'CHARACTER SHEET');

  body.innerHTML = `
    <div class="media-box r-3-4 ref-card-preview" title="点击或拖拽上传角色设定图">
      <img src="${cachedImg}" alt="${escapeAttr(node.title)}">
      <span class="media-overlay-tag">${escapeHtml(slot)}</span>
      <input type="file" accept="image/*" style="display:none">
    </div>
    <div class="ref-lock-row">
      <label class="ref-lock-toggle">
        <input type="checkbox" data-k="locked" ${locked ? 'checked' : ''}>
        <span>${locked ? '🔒 角色特征已锁定' : '🔓 未锁定'}</span>
      </label>
      <span class="ref-slot-tag">${escapeHtml(slot)}</span>
    </div>
    <div class="ref-field">
      <div class="field-label">外观 / 五官</div>
      <input class="input" data-lc="appearance" value="${escapeAttr(lc.appearance || '')}" placeholder="脸型、瞳色、特征疤痕...">
    </div>
    <div class="ref-field">
      <div class="field-label">服装 / 配色</div>
      <input class="input" data-lc="outfit" value="${escapeAttr(lc.outfit || '')}" placeholder="外套、内搭、主色调...">
    </div>
    <div class="ref-field">
      <div class="field-label">发型</div>
      <input class="input" data-lc="hair" value="${escapeAttr(lc.hair || '')}" placeholder="发色、长度、刘海...">
    </div>
    <div class="row">
      <button class="btn btn-sm" data-act="link-shot">连至分镜节点</button>
    </div>
  `;
  attachRefImageHandlers(body.querySelector('.media-box'), node);
  body.querySelector('[data-k=locked]').addEventListener('change', (e) => {
    node.data.locked = e.target.checked;
    markReferenceUpdated(node, 'character_lock_toggled', true);
  });
  body.querySelectorAll('[data-lc]').forEach((inp) => {
    inp.addEventListener('change', () => {
      node.data.lockChecklist[inp.dataset.lc] = inp.value;
      markReferenceUpdated(node, `character_${inp.dataset.lc}_changed`, false);
    });
  });
  body.querySelector('[data-act=link-shot]').addEventListener('click', () => connectRefToTarget(node));
}

function buildSceneCardBody(body, node) {
  if (!node.data.lockChecklist) node.data.lockChecklist = { layout: '', lighting: '', colorTone: '' };
  const lc = node.data.lockChecklist;
  const locked = node.data.locked !== false;
  const slot = getReferenceSlotBadge(node);
  const cachedImg = (mediaCache[node.id] && mediaCache[node.id].imgUrl)
    || node.data.imageUrl
    || generateDemoFrame(node.data.seed || node.id, node.title, '16:9', 'SCENE ANCHOR');

  body.innerHTML = `
    <div class="media-box r-16-9 ref-card-preview" title="点击或拖拽上传场景参考图">
      <img src="${cachedImg}" alt="${escapeAttr(node.title)}">
      <span class="media-overlay-tag">${escapeHtml(slot)}</span>
      <input type="file" accept="image/*" style="display:none">
    </div>
    <div class="ref-lock-row">
      <label class="ref-lock-toggle">
        <input type="checkbox" data-k="locked" ${locked ? 'checked' : ''}>
        <span>${locked ? '🔒 场景要素已锁定' : '🔓 未锁定'}</span>
      </label>
      <span class="ref-slot-tag scene">${escapeHtml(slot)}</span>
    </div>
    <div class="ref-field">
      <div class="field-label">空间布局</div>
      <input class="input" data-lc="layout" value="${escapeAttr(lc.layout || '')}" placeholder="景深、建筑结构、门窗位置...">
    </div>
    <div class="ref-field">
      <div class="field-label">光影方向</div>
      <input class="input" data-lc="lighting" value="${escapeAttr(lc.lighting || '')}" placeholder="主光方向、时段、反射...">
    </div>
    <div class="ref-field">
      <div class="field-label">色调氛围</div>
      <input class="input" data-lc="colorTone" value="${escapeAttr(lc.colorTone || '')}" placeholder="主色、辅色、对比度...">
    </div>
    <div class="row">
      <button class="btn btn-sm" data-act="link-shot">连至分镜节点</button>
    </div>
  `;
  attachRefImageHandlers(body.querySelector('.media-box'), node);
  body.querySelector('[data-k=locked]').addEventListener('change', (e) => {
    node.data.locked = e.target.checked;
    markReferenceUpdated(node, 'scene_lock_toggled', true);
  });
  body.querySelectorAll('[data-lc]').forEach((inp) => {
    inp.addEventListener('change', () => {
      node.data.lockChecklist[inp.dataset.lc] = inp.value;
      markReferenceUpdated(node, `scene_${inp.dataset.lc}_changed`, false);
    });
  });
  body.querySelector('[data-act=link-shot]').addEventListener('click', () => connectRefToTarget(node));
}

function buildTurnaround4Body(body, node) {
  const presetKey = ORBIT_PRESETS[node.data.preset] ? node.data.preset : 'turnaround4';
  const angles = ORBIT_PRESETS[presetKey];
  const locked = node.data.locked !== false;
  const slot = getReferenceSlotBadge(node);
  const cols = presetKey === 'turnaround4' ? 2 : (presetKey === 'orbit8' ? 4 : 4);

  body.innerHTML = `
    <div class="ref-lock-row">
      <label class="ref-lock-toggle">
        <input type="checkbox" data-k="locked" ${locked ? 'checked' : ''}>
        <span>${locked ? '🔒 视角矩阵锁定' : '🔓 未锁定'}</span>
      </label>
      <span class="ref-slot-tag turnaround">${escapeHtml(slot)}</span>
    </div>
    <select class="select" data-k="preset">
      <option value="turnaround4" ${presetKey === 'turnaround4' ? 'selected' : ''}>四视图 turnaround4 (0°/90°/180°/270°)</option>
      <option value="orbit8" ${presetKey === 'orbit8' ? 'selected' : ''}>8向环绕 orbit8 (45°步进)</option>
      <option value="cinematic12" ${presetKey === 'cinematic12' ? 'selected' : ''}>12机位 cinematic12</option>
    </select>
    <div class="turnaround-grid" style="grid-template-columns:repeat(${cols}, 1fr);">
      ${angles.map((a) => {
        const frame = generateDemoFrame(`${node.data.seed || node.id}_${a.id}`, a.label, '1:1');
        return `<div class="turnaround-cell" title="${escapeAttr(a.label)}"><img src="${frame}" alt="${escapeAttr(a.label)}"><span>${escapeHtml(a.label)}</span></div>`;
      }).join('')}
    </div>
    <div class="row">
      <button class="btn btn-sm" data-act="link-shot">连至分镜节点</button>
    </div>
  `;
  body.querySelector('[data-k=locked]').addEventListener('change', (e) => {
    node.data.locked = e.target.checked;
    markReferenceUpdated(node, 'turnaround_lock_toggled', true);
  });
  body.querySelector('[data-k=preset]').addEventListener('change', (e) => {
    node.data.preset = e.target.value;
    node.data.angles = (ORBIT_PRESETS[e.target.value] || ORBIT_PRESETS.turnaround4).map((a) => ({ ...a }));
    markReferenceUpdated(node, `turnaround_preset_${e.target.value}`, true);
    toast(`已切换至 ${e.target.value} 预设`);
  });
  body.querySelector('[data-act=link-shot]').addEventListener('click', () => connectRefToTarget(node));
}

function buildAnchorGridBody(body, node) {
  const presetKey = ANCHOR_GRID_PRESETS[node.data.preset] ? node.data.preset : 'character_turnaround';
  const preset = ANCHOR_GRID_PRESETS[presetKey];
  const locked = node.data.locked !== false;
  const slot = getReferenceSlotBadge(node);

  body.innerHTML = `
    <div class="ref-lock-row">
      <label class="ref-lock-toggle">
        <input type="checkbox" data-k="locked" ${locked ? 'checked' : ''}>
        <span>${locked ? '🔒 锚点表已锁定' : '🔓 未锁定'}</span>
      </label>
      <span class="ref-slot-tag anchor">${escapeHtml(slot)}</span>
    </div>
    <select class="select" data-k="preset">
      <option value="character_turnaround" ${presetKey === 'character_turnaround' ? 'selected' : ''}>角色三视图/4格 (character_turnaround)</option>
      <option value="scene_9_grid" ${presetKey === 'scene_9_grid' ? 'selected' : ''}>场景9宫格 (scene_9_grid)</option>
    </select>
    <div class="anchor-grid-9" style="grid-template-columns:repeat(${preset.cols}, 1fr);">
      ${preset.panels.map((p) => {
        const frame = generateDemoFrame(`${node.data.seed || node.id}_${p.id}`, p.label, '16:9');
        return `<div class="anchor-cell" title="${escapeAttr(p.label)}"><img src="${frame}" alt="${escapeAttr(p.label)}"><span>${escapeHtml(p.label)}</span></div>`;
      }).join('')}
    </div>
    <div class="row">
      <button class="btn btn-sm" data-act="link-shot">连至分镜节点</button>
    </div>
  `;
  body.querySelector('[data-k=locked]').addEventListener('change', (e) => {
    node.data.locked = e.target.checked;
    markReferenceUpdated(node, 'anchor_lock_toggled', true);
  });
  body.querySelector('[data-k=preset]').addEventListener('change', (e) => {
    const p = ANCHOR_GRID_PRESETS[e.target.value] || ANCHOR_GRID_PRESETS.character_turnaround;
    node.data.preset = p.id;
    node.data.panels = p.panels.map((x) => ({ ...x }));
    markReferenceUpdated(node, `anchor_preset_${p.id}`, true);
    toast(`已切换至 ${p.label}`);
  });
  body.querySelector('[data-act=link-shot]').addEventListener('click', () => connectRefToTarget(node));
}

function renderReferenceInspectorSection(body, sel) {
  if (!sel) return;
  const card = document.createElement('div');
  card.className = 'insp-card';
  card.style.borderColor = 'rgba(56,189,248,0.45)';

  if (isReferenceNodeType(sel.type)) {
    const locked = sel.data.locked !== false;
    const slotTag = String(sel.data.slotTag || DEFAULT_SLOT_TAGS[sel.type] || '参考').replace(/^@+/, '');
    const downstream = state.edges
      .filter((e) => e.from === sel.id)
      .map((e) => state.nodes.find((n) => n.id === e.to))
      .filter(Boolean);

    let extraFields = '';
    if (sel.type === 'character_card') {
      const lc = sel.data.lockChecklist || {};
      extraFields = `
        <div class="field-label">外观锁定</div>
        <input class="input" data-insp-lc="appearance" value="${escapeAttr(lc.appearance || '')}">
        <div class="field-label">服装锁定</div>
        <input class="input" data-insp-lc="outfit" value="${escapeAttr(lc.outfit || '')}">
        <div class="field-label">发型锁定</div>
        <input class="input" data-insp-lc="hair" value="${escapeAttr(lc.hair || '')}">
      `;
    } else if (sel.type === 'scene_card') {
      const lc = sel.data.lockChecklist || {};
      extraFields = `
        <div class="field-label">空间布局</div>
        <input class="input" data-insp-lc="layout" value="${escapeAttr(lc.layout || '')}">
        <div class="field-label">光影方向</div>
        <input class="input" data-insp-lc="lighting" value="${escapeAttr(lc.lighting || '')}">
        <div class="field-label">色调氛围</div>
        <input class="input" data-insp-lc="colorTone" value="${escapeAttr(lc.colorTone || '')}">
      `;
    } else if (sel.type === 'turnaround_4') {
      const pk = sel.data.preset || 'turnaround4';
      extraFields = `
        <div class="field-label">环绕视角预设</div>
        <select class="select" data-insp-preset="1">
          <option value="turnaround4" ${pk === 'turnaround4' ? 'selected' : ''}>turnaround4 (4视角)</option>
          <option value="orbit8" ${pk === 'orbit8' ? 'selected' : ''}>orbit8 (8视角)</option>
          <option value="cinematic12" ${pk === 'cinematic12' ? 'selected' : ''}>cinematic12 (12视角)</option>
        </select>
      `;
    } else if (sel.type === 'anchor_grid') {
      const pk = sel.data.preset || 'character_turnaround';
      extraFields = `
        <div class="field-label">锚点网格预设</div>
        <select class="select" data-insp-anchor="1">
          <option value="character_turnaround" ${pk === 'character_turnaround' ? 'selected' : ''}>character_turnaround (4格)</option>
          <option value="scene_9_grid" ${pk === 'scene_9_grid' ? 'selected' : ''}>scene_9_grid (9宫格)</option>
        </select>
      `;
    }

    card.innerHTML = `
      <div class="insp-title"><span>一致性引用锁定</span><span class="ref-slot-tag">@${escapeHtml(slotTag)}</span></div>
      <div class="ref-lock-row">
        <label class="ref-lock-toggle">
          <input type="checkbox" id="inspRefLock" ${locked ? 'checked' : ''}>
          <span>${locked ? '已锁定（修改将传播 STALE）' : '未锁定'}</span>
        </label>
      </div>
      <div class="field-label">@引用槽位标签</div>
      <input class="input" id="inspSlotTag" value="${escapeAttr(slotTag)}" placeholder="例如：角色 / 主角A / 场景">
      ${extraFields}
      <div class="field-label">已引用下游节点 (${downstream.length})</div>
      <div style="font-size:10.5px;color:var(--text-secondary);">
        ${downstream.length ? downstream.map((d) => `${escapeHtml(d.title)}${d.data && d.data.stale ? ' <span class="stale-badge">STALE</span>' : ''}`).join('<br>') : '尚未连接到分镜/图像/视频节点'}
      </div>
      <div class="row" style="margin-top:4px;">
        <button class="btn btn-sm btn-primary" id="inspMarkStale">传播 STALE</button>
        <button class="btn btn-sm" id="inspSyncBackend">同步后端</button>
      </div>
    `;
    body.prepend(card);

    card.querySelector('#inspRefLock').addEventListener('change', (e) => {
      sel.data.locked = e.target.checked;
      markReferenceUpdated(sel, 'lock_toggled_inspector', true);
    });
    card.querySelector('#inspSlotTag').addEventListener('change', (e) => {
      sel.data.slotTag = e.target.value.trim().replace(/^@+/, '') || DEFAULT_SLOT_TAGS[sel.type];
      saveLocal(); renderNodes(); renderInspector();
    });
    card.querySelectorAll('[data-insp-lc]').forEach((inp) => {
      inp.addEventListener('change', () => {
        if (!sel.data.lockChecklist) sel.data.lockChecklist = {};
        sel.data.lockChecklist[inp.dataset.inspLc] = inp.value;
        markReferenceUpdated(sel, `${sel.type}_${inp.dataset.inspLc}_edited`, true);
      });
    });
    const presetSel = card.querySelector('[data-insp-preset]');
    if (presetSel) presetSel.addEventListener('change', (e) => {
      sel.data.preset = e.target.value;
      sel.data.angles = (ORBIT_PRESETS[e.target.value] || ORBIT_PRESETS.turnaround4).map((a) => ({ ...a }));
      markReferenceUpdated(sel, `turnaround_preset_${e.target.value}`, true);
    });
    const anchorSel = card.querySelector('[data-insp-anchor]');
    if (anchorSel) anchorSel.addEventListener('change', (e) => {
      const p = ANCHOR_GRID_PRESETS[e.target.value] || ANCHOR_GRID_PRESETS.character_turnaround;
      sel.data.preset = p.id;
      sel.data.panels = p.panels.map((x) => ({ ...x }));
      markReferenceUpdated(sel, `anchor_preset_${p.id}`, true);
    });
    card.querySelector('#inspMarkStale').addEventListener('click', () => {
      const r = propagateStaleFromReference(sel.id, 'manual_reference_update');
      renderNodes(); renderInspector();
      toast(`已标记 ${r.updatedCount} 个下游节点为 STALE`);
    });
    card.querySelector('#inspSyncBackend').addEventListener('click', () => syncReferenceNodesToBackend(sel.id));
    return;
  }

  // For storyboard / image / video nodes: show linked @引用槽位 & STALE status
  const refSlots = collectReferenceSlotsForNode(sel.id);
  const isStale = Boolean(sel.data && sel.data.stale);
  if (refSlots.length === 0 && !isStale) return;

  card.innerHTML = `
    <div class="insp-title"><span>上游 @引用槽位</span>${isStale ? '<span class="stale-badge">STALE</span>' : '<span class="node-badge">已同步</span>'}</div>
    ${isStale ? `<div class="stale-banner">⚠ 上游参考已变更（${escapeHtml(sel.data.staleReason || 'reference_updated')}），建议重新生成</div>` : ''}
    <div class="ref-slot-bar">${refSlots.map((s) => `<span class="ref-slot-tag">${escapeHtml(s.slot)} · ${escapeHtml(s.title)}</span>`).join('') || '<span style="font-size:10.5px;color:var(--text-muted);">无直接引用槽位</span>'}</div>
    ${isStale ? '<button class="btn btn-sm" id="inspClearStale">清除 STALE 标记</button>' : ''}
  `;
  body.prepend(card);
  const clearBtn = card.querySelector('#inspClearStale');
  if (clearBtn) clearBtn.addEventListener('click', () => clearNodeStaleFlag(sel.id));
}

async function syncReferenceNodesToBackend(editedRefId = '') {
  const urlInput = document.getElementById('sseBackendUrl');
  const base = ((urlInput && urlInput.value.trim()) || 'http://localhost:8787').replace(/\/+$/, '');
  try {
    const resp = await fetch(`${base}/api/canvas/reference-nodes/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'default',
        nodes: state.nodes,
        edges: state.edges,
        editedReferenceNodeId: editedRefId || undefined,
        syncEpisodeSpec: true,
      }),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    toast('已同步参考节点与 STALE 状态至后端');
    logActivity('已同步参考节点与 EpisodeSpec 至后端');
  } catch (err) {
    toast('本地已保存（后端离线时仅存 localStorage）');
    logActivity(`后端同步未连接：${err.message}`, 'warn');
  }
}

// Pure mobile touch helpers (matching src/core/referenceNodes.js)
function getTouchDistance(t1, t2) {
  if (!t1 || !t2) return 0;
  return Math.hypot(Number(t2.clientX) - Number(t1.clientX), Number(t2.clientY) - Number(t1.clientY));
}

function getTouchMidpoint(t1, t2) {
  if (!t1 || !t2) return { x: 0, y: 0 };
  return { x: (Number(t1.clientX) + Number(t2.clientX)) / 2, y: (Number(t1.clientY) + Number(t2.clientY)) / 2 };
}

function computePinchZoom(startDist, currentDist, startZoom, minZoom = 0.35, maxZoom = 2) {
  const d0 = Number(startDist);
  const d1 = Number(currentDist);
  const z0 = Number(startZoom) || 1;
  if (!Number.isFinite(d0) || d0 <= 0 || !Number.isFinite(d1) || d1 <= 0) {
    return Math.min(maxZoom, Math.max(minZoom, z0));
  }
  return Number(Math.min(maxZoom, Math.max(minZoom, z0 * (d1 / d0))).toFixed(4));
}

function computePinchPan(startMid, currentMid, startViewport, startZoom, nextZoom) {
  const sx = Number(startMid && startMid.x) || 0;
  const sy = Number(startMid && startMid.y) || 0;
  const cx = Number(currentMid && currentMid.x) || 0;
  const cy = Number(currentMid && currentMid.y) || 0;
  const vx = Number(startViewport && startViewport.x) || 0;
  const vy = Number(startViewport && startViewport.y) || 0;
  const z0 = Number(startZoom) || 1;
  const z1 = Number(nextZoom) || z0;
  const ratio = z1 / z0;
  return { x: cx - (sx - vx) * ratio, y: cy - (sy - vy) * ratio, zoom: z1 };
}

function isMobileViewport() {
  return window.innerWidth <= 768;
}

function openMobileInspectorDrawer() {
  const panel = document.getElementById('inspectorPanel');
  const backdrop = document.getElementById('inspBackdrop');
  if (!panel) return;
  panel.classList.remove('collapsed');
  if (isMobileViewport()) {
    panel.classList.add('mobile-open');
    if (backdrop) backdrop.classList.add('open');
  }
}

function closeMobileInspectorDrawer() {
  const panel = document.getElementById('inspectorPanel');
  const backdrop = document.getElementById('inspBackdrop');
  if (panel) panel.classList.remove('mobile-open');
  if (backdrop) backdrop.classList.remove('open');
}
