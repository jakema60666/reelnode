/* ReelNode MVP - mvp-nodes.js */
'use strict';

const _lastRefOverflowCount = new Map();

function sanitizeRefImgSrc(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  if (s.startsWith('data:image/') || s.startsWith('blob:') || s.startsWith('https://') || s.startsWith('http://') || s.startsWith('./') || s.startsWith('/')) {
    return s;
  }
  return '';
}

function getRefSourceTagLabel(source) {
  if (source === 'mention+edge') return '@提及+连线';
  if (source === 'mention') return '@提及';
  return '连线';
}

function isVideoRefSourceType(type) {
  if (typeof isOrderedRefSourceType === 'function') return isOrderedRefSourceType(type);
  const t = String(type || '');
  return t === 'image' || t === 'character_card' || t === 'scene_card' || t === 'prop_card' || t === 'turnaround_4' || t === 'anchor_grid';
}

function getRefKindClass(type) {
  if (type === 'scene_card') return 'scene';
  if (type === 'prop_card') return 'prop';
  if (type === 'turnaround_4') return 'turnaround';
  if (type === 'anchor_grid') return 'anchor';
  if (type === 'image') return 'image';
  return '';
}

function computeVideoReferenceSlots(orderedRefs, maxSlots) {
  const fallbackMax = (typeof MAX_OMNI_REFS === 'number' && MAX_OMNI_REFS > 0) ? MAX_OMNI_REFS : 5;
  const limit = Number.isFinite(Number(maxSlots)) && Number(maxSlots) > 0 ? Math.floor(Number(maxSlots)) : fallbackMax;
  const list = Array.isArray(orderedRefs) ? orderedRefs : [];
  const slots = list.slice(0, limit);
  const overflowCount = Math.max(0, list.length - limit);
  return {
    slots,
    totalCount: list.length,
    usedCount: slots.length,
    maxSlots: limit,
    isEmpty: list.length === 0,
    isOverLimit: overflowCount > 0,
    overflowCount,
  };
}

function checkVideoRefConnectionLimit(nodes, edges, fromId, toId, maxSlots) {
  const fallbackMax = (typeof MAX_OMNI_REFS === 'number' && MAX_OMNI_REFS > 0) ? MAX_OMNI_REFS : 5;
  const limit = Number.isFinite(Number(maxSlots)) && Number(maxSlots) > 0 ? Math.floor(Number(maxSlots)) : fallbackMax;
  const listNodes = Array.isArray(nodes) ? nodes : [];
  const listEdges = Array.isArray(edges) ? edges : [];
  const fromN = listNodes.find(n => n && n.id === fromId);
  const toN = listNodes.find(n => n && n.id === toId);
  if (!fromN || !toN || toN.type !== 'video' || !isVideoRefSourceType(fromN.type)) {
    return { allowed: true, count: 0, maxSlots: limit, alreadyBound: false };
  }
  const currentRefs = typeof resolveOrderedReferencesFromGraph === 'function'
    ? resolveOrderedReferencesFromGraph(listNodes, listEdges, toId)
    : listEdges
        .filter(e => e && e.to === toId)
        .map(e => listNodes.find(n => n && n.id === e.from && isVideoRefSourceType(n.type)))
        .filter(Boolean)
        .map(n => ({ nodeId: n.id }));
  const uniqueIds = new Set(currentRefs.map(r => r.nodeId));
  if (uniqueIds.has(fromId)) {
    return { allowed: true, count: uniqueIds.size, maxSlots: limit, alreadyBound: true };
  }
  if (uniqueIds.size >= limit) {
    return {
      allowed: false,
      count: uniqueIds.size,
      maxSlots: limit,
      alreadyBound: false,
      reason: 'REF_SLOT_LIMIT_EXCEEDED',
      message: `参考图槽位已满（最多 ${limit} 张），请先断开旧连线或移除多余 @提及`,
    };
  }
  return { allowed: true, count: uniqueIds.size, maxSlots: limit, alreadyBound: false };
}

function removeVideoRefBinding(targetNodeId, refEntry) {
  if (!targetNodeId || !refEntry) return { action: 'noop' };
  const label = refEntry.shortLabel || refEntry.title || refEntry.nodeId;
  const edgeIds = Array.isArray(refEntry.edgeIds) ? refEntry.edgeIds.filter(Boolean) : [];
  if (refEntry.edgeId && !edgeIds.includes(refEntry.edgeId)) edgeIds.push(refEntry.edgeId);
  const hasEdge = edgeIds.length > 0 || state.edges.some(e => e && e.to === targetNodeId && e.from === refEntry.nodeId);

  if (hasEdge) {
    pushHistory();
    state.edges = state.edges.filter(e => {
      if (!e || e.to !== targetNodeId) return true;
      if (edgeIds.length > 0 && edgeIds.includes(e.id)) return false;
      return e.from !== refEntry.nodeId;
    });
    renderEdges();
    syncTimelineFromGraph(true);
    if (typeof rerenderSingleNode === 'function') {
      if (!rerenderSingleNode(targetNodeId)) renderNodes();
    } else {
      renderNodes();
    }
    const statsEl = document.getElementById('statsLabel');
    if (statsEl) statsEl.textContent = `${state.nodes.length} 节点 · ${state.edges.length} 连线`;
    const es = document.getElementById('emptyState');
    if (es) es.classList.toggle('visible', state.nodes.length === 0);
    computeProjectCost();
    renderInspector();
    if (refEntry.source === 'mention+edge') {
      toast(`已断开「${label}」连线（提示词仍含 @提及，如需彻底移除请在提示词中删除对应 @ 标记）`);
      return { action: 'disconnected_keep_mention' };
    }
    toast(`已断开参考图「${label}」连线`);
    return { action: 'disconnected' };
  }

  // Pure @mention source: locate source node without mutating multi-field prompt text unexpectedly
  if (typeof window !== 'undefined' && typeof window.flyToNode === 'function') {
    window.flyToNode(refEntry.nodeId);
  }
  toast(`「${label}」来自提示词 @提及，已定位源节点，请去提示词中删除对应 @ 标记`);
  return { action: 'locate_mention_source' };
}

function buildVideoBody(body, node) {
  const move = node.data.move || 'push';
  const modelId = node.data.model || settings.geminiVidModel || 'veo-3.1-generate-preview';
  const isOmni = modelId.includes('omni');
  const maxDur = isOmni ? 10 : 8;
  const dur = Math.min(maxDur, Number(node.data.duration) || (isOmni ? 8 : 3));
  const nativeAudio = node.data.nativeAudio !== false;
  const moveObj = CAMERA_MOVES.find(m => m.id === move) || CAMERA_MOVES[0];
  const cachedVid = mediaCache[node.id] && mediaCache[node.id].videoUrl;
  const demoFrame = generateDemoFrame(node.data.seed || node.id, node.title, '16:9', `运镜：${moveObj.label}`);

  // Single source of truth: resolve ordered references (upstream image nodes + 4 reference card types)
  const poll = activePolls[node.id];
  const boundOrderedRefs = typeof resolveOrderedReferencesForNode === 'function' ? resolveOrderedReferencesForNode(node.id) : [];
  const slotState = computeVideoReferenceSlots(boundOrderedRefs, MAX_OMNI_REFS);
  const prevOverflow = _lastRefOverflowCount.get(node.id) || 0;
  if (slotState.overflowCount > prevOverflow) {
    toast(`⚠「${node.title}」参考图超出上限 ${slotState.maxSlots} 张，超出 ${slotState.overflowCount} 张未计入槽位`);
  }
  _lastRefOverflowCount.set(node.id, slotState.overflowCount);

  const boundCharVoices = boundOrderedRefs.filter(r => r.type === 'character_card');
  const voiceBadgeHtml = boundCharVoices.length ? `<div class="shot-voice-badges">${boundCharVoices.map(r => {
    const hasAud = Boolean(r.voiceSampleUrl);
    const titleTxt = [r.title, hasAud ? ('有音频: ' + (r.voiceSampleLabel || r.voiceSampleUrl)) : '无音频', r.dubbingInstruction ? ('配音指令: ' + r.dubbingInstruction) : ''].filter(Boolean).join(' | ');
    return `<span class="voice-state-badge ${hasAud ? 'has-audio' : 'no-audio'}" title="${escapeAttr(titleTxt)}">${hasAud ? '♪' : '○'} ${escapeHtml(r.slot || r.title)}${r.dubbingInstruction ? ' · 有配音指令' : ''}</span>`;
  }).join('')}</div>` : '';

  const refsGridHtml = slotState.isEmpty
    ? `<div class="ref-thumb-empty" data-ref-empty="1">从图像/角色卡/场景卡拖线至此，或在提示词输入 @ 引用</div>`
    : `<div class="ref-thumb-grid" data-ref-count="${slotState.usedCount}">
        ${slotState.slots.map(ref => {
          const safeSrc = sanitizeRefImgSrc(ref.imageUrl);
          const kindCls = getRefKindClass(ref.type);
          const srcLabel = ref.sourceLabel || getRefSourceTagLabel(ref.source);
          const srcCls = ref.source === 'mention+edge' ? 'both' : (ref.source === 'mention' ? 'mention' : 'edge');
          const shortLbl = ref.shortLabel || ref.title || ref.nodeId;
          const cardTitle = [
            `${ref.tag} ${ref.title}`,
            ref.kindLabel ? `类型：${ref.kindLabel}` : '',
            `来源：${srcLabel}`,
            ref.description ? ref.description : '',
          ].filter(Boolean).join('\n');
          const removeTitle = ref.source === 'mention'
            ? `定位「${ref.title}」（@提及来源请在提示词中删除）`
            : (ref.source === 'mention+edge'
              ? `断开「${ref.title}」连线（提示词仍含 @提及）`
              : `断开「${ref.title}」连线`);
          return `<div class="ref-thumb-card${ref.stale ? ' is-stale' : ''}" data-ref-node="${escapeAttr(ref.nodeId)}" data-ref-tag="${escapeAttr(ref.tag)}" data-ref-source="${escapeAttr(ref.source)}" title="${escapeAttr(cardTitle)}">
            <div class="ref-thumb-media">
              ${safeSrc
                ? `<img src="${escapeAttr(safeSrc)}" alt="${escapeAttr(ref.title)}">`
                : `<div class="ref-thumb-placeholder">${escapeHtml(ref.kindLabel || '参考')}</div>`}
              <span class="ref-thumb-idx">${escapeHtml(ref.tag)}</span>
              <button type="button" class="ref-thumb-remove" data-act="remove-ref" data-ref-node="${escapeAttr(ref.nodeId)}" title="${escapeAttr(removeTitle)}" aria-label="${escapeAttr(removeTitle)}">×</button>
            </div>
            <div class="ref-thumb-meta">
              <span class="ref-thumb-label ${kindCls}">${escapeHtml(shortLbl)}</span>
              <span class="ref-thumb-src src-${srcCls}">${escapeHtml(srcLabel)}</span>
            </div>
          </div>`;
        }).join('')}
      </div>`;

  const overflowHtml = slotState.isOverLimit
    ? `<div class="ref-slot-overflow" data-ref-overflow="${slotState.overflowCount}">⚠ 已生效前 ${slotState.usedCount} 槽，溢出 ${slotState.overflowCount} 张未计入（共 ${slotState.totalCount}/${slotState.maxSlots}，请断开连线或删除多余 @提及）</div>`
    : '';
  const liveCountLabel = slotState.isOverLimit
    ? `生效 ${slotState.usedCount}/${slotState.maxSlots} · 溢出 ${slotState.overflowCount}`
    : `${slotState.usedCount}/${slotState.maxSlots}`;

  const safeCachedVid = (() => {
    const s = String(cachedVid == null ? '' : cachedVid).trim();
    if (!s || /[\u0000-\u001f\u007f]/.test(s)) return '';
    if (/^(?:https?:\/\/|blob:|data:video\/)/i.test(s)) return s;
    return '';
  })();
  body.innerHTML = `
    <div class="media-box r-16-9" title="点击或拖拽导入本地 MP4 / WebM 视频">
      ${safeCachedVid ? `<video src="${escapeAttr(safeCachedVid)}" controls muted loop playsinline></video>`
                      : `<img src="${escapeAttr(demoFrame)}" alt="${escapeAttr(node.title)}"><span class="media-overlay-tag">${escapeHtml(moveObj.label)} · ${dur}s</span>`}
      <input type="file" accept="video/mp4,video/webm" style="display:none">
    </div>
    <div class="row">
      <select class="select" data-k="model" title="选择 Veo 或 Google Flow 视频模型">
        ${GEMINI_VIDEO_PRESETS.map(p => `<option value="${p.id}" ${modelId === p.id ? 'selected' : ''}>${p.label}${p.family === 'omni' ? ' (Flow)' : ''}</option>`).join('')}
      </select>
    </div>
    <div>
      <div class="field-label">运镜预设</div>
      <div class="chips">${CAMERA_MOVES.map(m => `<span class="chip ${move === m.id ? 'active' : ''}" data-m="${m.id}">${m.label}</span>`).join('')}</div>
    </div>
    <div>
      <div class="field-label"><span>时长（最高 ${maxDur}s）</span><span style="font-family:var(--font-mono);color:var(--accent-cyan)">${dur}s</span></div>
      <input type="range" min="1" max="${maxDur}" step="1" value="${dur}" style="width:100%;accent-color:var(--accent-cyan);">
    </div>
    <div class="omni-box">
      <div class="field-label" style="margin:0;">
        <span>${isOmni ? 'Google Flow 参考槽位' : '参考帧与音频同步'} · <span data-ref-count-label="1" style="font-family:var(--font-mono);color:${slotState.isOverLimit ? '#fda4af' : 'var(--accent-cyan)'};">${liveCountLabel}</span></span>
        <label style="display:flex;align-items:center;gap:4px;cursor:pointer;color:var(--text-secondary);">
          <input type="checkbox" data-k="nativeAudio" ${nativeAudio ? 'checked' : ''} style="accent-color:var(--accent-cyan);">原生音频
        </label>
      </div>
      ${refsGridHtml}
      ${overflowHtml}
      <input class="input nodrag nowheel" data-k="refinePrompt" data-field-key="refinePrompt" value="${escapeAttr(node.data.refinePrompt || '')}" placeholder="多轮编辑微调提示词（可选，支持 @引用）..." style="padding:4px 6px;font-size:10.5px;">
      <div class="ref-mention-live-hint" data-ref-live-hint="${escapeAttr(node.id)}" style="font-size:9.5px;color:${slotState.isOverLimit ? '#fda4af' : 'var(--text-muted)'};margin-top:2px;">${slotState.isOverLimit ? `当前共 ${slotState.totalCount} 张参考，仅前 ${slotState.usedCount} 槽生效，溢出 ${slotState.overflowCount} 张未计入` : `已生效 ${slotState.usedCount}/${slotState.maxSlots} 槽`}</div>
    </div>
    ${voiceBadgeHtml}
    ${poll ? `<div class="poll-banner"><span style="display:flex;align-items:center;gap:5px;"><span class="spinner"></span>${escapeHtml(poll.status)} · ${String(poll.elapsed).padStart(2,'0')}s</span><button class="btn btn-sm btn-danger" data-act="cancel-poll">取消</button></div>` : ''}
    <div class="row">
      <button class="btn btn-sm" data-act="import">导入视频</button>
      <button class="btn btn-sm" data-act="gen-last-frame-prompt" title="生成同镜首帧→尾帧静态提示词（与跨段尾帧接力独立）">尾帧提示词</button>
      <button class="btn btn-sm btn-primary" data-act="gen" ${poll ? 'disabled' : ''}>${settings.geminiKey ? (isOmni ? 'Flow 生成' : 'Veo 生成') : '演示生成视频'}</button>
    </div>
    ${node.data.lastFramePrompt ? `<div class="last-frame-prompt-box" style="margin-top:4px;padding:5px 6px;border-radius:6px;background:rgba(15,23,42,0.55);border:1px solid rgba(56,189,248,0.28);font-size:9.5px;color:var(--text-secondary);">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:3px;">
        <span style="color:#7dd3fc;">同镜首帧→尾帧提示词</span>
        <button type="button" class="node-icon-btn nodrag" data-act="copy-last-frame-prompt" style="width:auto;padding:0 4px;font-size:9.5px;">复制</button>
      </div>
      <div style="white-space:pre-wrap;max-height:72px;overflow:auto;">${escapeHtml(node.data.lastFramePrompt)}</div>
      ${node.data.lastFramePhotographyParams ? `<div class="last-frame-photo-params" data-last-frame-photo="1" style="margin-top:3px;padding-top:3px;border-top:1px solid rgba(56,189,248,0.2);color:#bae6fd;font-size:9px;white-space:pre-wrap;">摄影参数：${escapeHtml(typeof node.data.lastFramePhotographyParams === 'string' ? node.data.lastFramePhotographyParams : JSON.stringify(node.data.lastFramePhotographyParams))}</div>` : ''}
    </div>` : ''}
  `;
  const box = body.querySelector('.media-box');
  const fileInp = box.querySelector('input[type=file]');
  box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('dragover'); });
  box.addEventListener('dragleave', () => box.classList.remove('dragover'));
  box.addEventListener('drop', (e) => {
    e.preventDefault(); box.classList.remove('dragover');
    const f = e.dataTransfer.files[0];
    if (f && f.type.startsWith('video/')) loadLocalVideo(node, f);
  });
  fileInp.addEventListener('change', () => {
    if (fileInp.files[0]) loadLocalVideo(node, fileInp.files[0]);
  });
  body.querySelectorAll('[data-act="remove-ref"]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const refNodeId = btn.dataset.refNode;
      const entry = boundOrderedRefs.find(r => r.nodeId === refNodeId);
      if (entry) removeVideoRefBinding(node.id, entry);
    });
  });
  body.querySelectorAll('.ref-thumb-card').forEach(card => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('[data-act="remove-ref"]')) return;
      e.stopPropagation();
      const refNodeId = card.dataset.refNode;
      if (refNodeId && typeof window !== 'undefined' && typeof window.flyToNode === 'function') {
        window.flyToNode(refNodeId);
      }
    });
  });
  body.querySelector('[data-act=import]').addEventListener('click', () => fileInp.click());
  const lfBtn = body.querySelector('[data-act="gen-last-frame-prompt"]');
  if (lfBtn) {
    lfBtn.addEventListener('click', async () => {
      if (typeof generateLastFramePromptForNode === 'function') {
        await generateLastFramePromptForNode(node);
      }
    });
  }
  const lfCopyBtn = body.querySelector('[data-act="copy-last-frame-prompt"]');
  if (lfCopyBtn) {
    lfCopyBtn.addEventListener('click', () => {
      if (typeof copyText === 'function') copyText(node.data.lastFramePrompt || '');
    });
  }
  body.querySelector('[data-k=model]').addEventListener('change', (e) => {
    node.data.model = e.target.value;
    saveLocal();
    if (typeof rerenderSingleNode === 'function') {
      if (!rerenderSingleNode(node.id)) renderNodes();
    } else renderNodes();
    if (e.target.value.includes('omni')) toast('已切换至 Google Flow Omni 预设（可在 API 设置中配置自定义端点）');
  });
  body.querySelector('[data-k=nativeAudio]').addEventListener('change', (e) => {
    node.data.nativeAudio = e.target.checked; saveLocal();
  });
  body.querySelector('[data-k=refinePrompt]').addEventListener('input', (e) => {
    node.data.refinePrompt = e.target.value;
    saveLocal();
    const liveRefs = typeof resolveOrderedReferencesForNode === 'function' ? resolveOrderedReferencesForNode(node.id) : [];
    const liveSlots = computeVideoReferenceSlots(liveRefs, MAX_OMNI_REFS);
    const hintEl = body.querySelector(`[data-ref-live-hint="${node.id}"]`);
    if (hintEl) {
      hintEl.textContent = liveSlots.isOverLimit
        ? `当前共 ${liveSlots.totalCount} 张参考，仅前 ${liveSlots.usedCount} 槽生效，溢出 ${liveSlots.overflowCount} 张未计入`
        : `已生效 ${liveSlots.usedCount}/${liveSlots.maxSlots} 槽`;
      if (hintEl.style) hintEl.style.color = liveSlots.isOverLimit ? '#fda4af' : 'var(--text-muted)';
    }
    const cntEl = body.querySelector('[data-ref-count-label="1"]');
    if (cntEl) {
      cntEl.textContent = liveSlots.isOverLimit
        ? `生效 ${liveSlots.usedCount}/${liveSlots.maxSlots} · 溢出 ${liveSlots.overflowCount}`
        : `${liveSlots.usedCount}/${liveSlots.maxSlots}`;
      if (cntEl.style) cntEl.style.color = liveSlots.isOverLimit ? '#fda4af' : 'var(--accent-cyan)';
    }
  });
  body.querySelectorAll('[data-m]').forEach(ch => {
    ch.addEventListener('click', () => {
      node.data.move = ch.dataset.m; saveLocal();
      if (typeof rerenderSingleNode === 'function') {
        if (!rerenderSingleNode(node.id)) renderNodes();
      } else renderNodes();
    });
  });
  const slider = body.querySelector('input[type=range]');
  slider.addEventListener('input', () => {
    node.data.duration = Number(slider.value);
    body.querySelector('.field-label span:last-child').textContent = `${node.data.duration}s`;
    const tlItem = state.timelineOrder.find(x => x.nodeId === node.id);
    if (tlItem) { tlItem.duration = node.data.duration; renderTimeline(); }
    saveLocal();
  });
  const cancelBtn = body.querySelector('[data-act=cancel-poll]');
  if (cancelBtn) {
    cancelBtn.addEventListener('click', () => {
      if (activePolls[node.id]) { clearInterval(activePolls[node.id].timer); delete activePolls[node.id]; }
      if (typeof rerenderSingleNode === 'function') {
        if (!rerenderSingleNode(node.id)) renderNodes();
      } else renderNodes();
      toast('已取消视频生成任务');
    });
  }
  body.querySelector('[data-act=gen]').addEventListener('click', () => {
    if (activePolls[node.id]) return;
    activePolls[node.id] = { status: isOmni ? 'Omni 排队中' : 'Veo 生成中', elapsed: 0, timer: null };
    const patchPollBanner = (pollState) => {
      const nodeEl = typeof document !== 'undefined' ? document.getElementById(`node-${node.id}`) : null;
      if (!nodeEl) return false;
      let banner = nodeEl.querySelector('.poll-banner');
      if (pollState) {
        if (!banner && typeof document.createElement === 'function') {
          banner = document.createElement('div');
          banner.className = 'poll-banner';
          banner.innerHTML = `<span style="display:flex;align-items:center;gap:5px;"><span class="spinner"></span>${escapeHtml(pollState.status)} · ${String(pollState.elapsed).padStart(2,'0')}s</span><button class="btn btn-sm btn-danger" data-act="cancel-poll">取消</button>`;
          const cancelInline = banner.querySelector('[data-act=cancel-poll]');
          if (cancelInline) {
            cancelInline.addEventListener('click', () => {
              if (activePolls[node.id]) { clearInterval(activePolls[node.id].timer); delete activePolls[node.id]; }
              patchPollBanner(null);
              const gBtn = nodeEl.querySelector('[data-act=gen]');
              if (gBtn) gBtn.disabled = false;
              toast('已取消视频生成任务');
            });
          }
          const genBtnRow = nodeEl.querySelector('[data-act=gen]');
          const targetRow = genBtnRow && genBtnRow.parentNode;
          const nodeBody = nodeEl.querySelector('.node-body');
          if (targetRow && targetRow.parentNode) targetRow.parentNode.insertBefore(banner, targetRow);
          else if (nodeBody) nodeBody.appendChild(banner);
        } else if (banner) {
          const statusSpan = banner.querySelector('span');
          if (statusSpan) {
            statusSpan.innerHTML = `<span class="spinner"></span>${escapeHtml(pollState.status)} · ${String(pollState.elapsed).padStart(2,'0')}s`;
          }
        }
      } else if (banner && typeof banner.remove === 'function') {
        banner.remove();
      }
      if (typeof updateNodePatch === 'function') updateNodePatch(node.id);
      return true;
    };
    const startBtn = body.querySelector('[data-act=gen]');
    if (startBtn) startBtn.disabled = true;
    if (!patchPollBanner(activePolls[node.id])) renderNodes();
    activePolls[node.id].timer = setInterval(() => {
      const p = activePolls[node.id];
      if (!p) return;
      p.elapsed += 1;
      if (p.elapsed === 1) p.status = isOmni ? 'Omni 渲染中' : 'Veo 轮询中';
      if (p.elapsed >= 3) {
        clearInterval(p.timer);
        delete activePolls[node.id];
        node.data.seed = node.id + '_' + Date.now();
        node.data.generated = true;
        saveLocal();
        const nodeEl = typeof document !== 'undefined' ? document.getElementById(`node-${node.id}`) : null;
        if (nodeEl) {
          const img = nodeEl.querySelector('.media-box img');
          if (img) {
            const nextMoveObj = CAMERA_MOVES.find(m => m.id === (node.data.move || 'push')) || CAMERA_MOVES[0];
            img.src = generateDemoFrame(node.data.seed, node.title, '16:9', `运镜：${nextMoveObj.label}`);
          }
          const genBtn = nodeEl.querySelector('[data-act=gen]');
          if (genBtn) genBtn.disabled = false;
        }
        if (!patchPollBanner(null)) renderNodes();
        syncTimelineFromGraph(true);
        toast(`已完成「${moveObj.label} · ${node.data.duration || dur}s」视频片段生成`);
      } else {
        if (!patchPollBanner(p)) renderNodes();
      }
    }, 1000);
  });
}

function _resolveSafeLocalBaseForNodes() {
  const fn = (typeof window !== 'undefined' && typeof window.getSafeLocalBackendBase === 'function')
    ? window.getSafeLocalBackendBase
    : (typeof getSafeLocalBackendBase === 'function' ? getSafeLocalBackendBase : null);
  if (fn) return fn({ silent: false });
  const loopbackIpv4 = ['127', '0', '0', '1'].join('.');
  const isLoop = (raw) => {
    try {
      const u = new URL(String(raw || '').trim());
      return (u.protocol === 'http:' || u.protocol === 'https:')
        && [loopbackIpv4, 'localhost', '::1', '[::1]'].includes(u.hostname.toLowerCase());
    } catch { return false; }
  };
  const sseInput = typeof document !== 'undefined' ? document.getElementById('sseBackendUrl') : null;
  const rawBase = (sseInput && sseInput.value && sseInput.value.trim()) || '';
  if (rawBase) {
    if (!isLoop(rawBase)) {
      if (typeof toast === 'function') toast(`⚠ 已拒绝非本机 loopback 后端地址（仅允许 localhost / ${loopbackIpv4} / ::1）`);
      return '';
    }
    return rawBase.replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined' && window.location && /^https?:/.test(window.location.protocol)) {
    const origin = String(window.location.origin || '').replace(/\/+$/, '');
    if (origin && isLoop(origin)) return origin;
    if (origin) {
      if (typeof toast === 'function') toast(`⚠ 已拒绝非本机 loopback 后端地址（仅允许 localhost / ${loopbackIpv4} / ::1）`);
      return '';
    }
  }
  return `http://${loopbackIpv4}:8787`;
}

function _collectConnectedLastFrameContext(node) {
  const d = (node && node.data) || {};
  let refNodes = [];
  if (typeof resolveOrderedReferencesForNode === 'function') {
    try {
      const ordered = resolveOrderedReferencesForNode(node.id) || [];
      const nodesById = new Map(((typeof state === 'object' && state && Array.isArray(state.nodes)) ? state.nodes : []).map(n => [n.id, n]));
      refNodes = ordered.map(r => (r && r.nodeId && nodesById.get(r.nodeId)) || r).filter(Boolean);
    } catch { refNodes = []; }
  }
  if (!refNodes.length && typeof state === 'object' && state && Array.isArray(state.edges) && Array.isArray(state.nodes)) {
    const nodesById = new Map(state.nodes.map(n => [n.id, n]));
    const seen = new Set();
    state.edges.forEach((e) => {
      if (e && e.to === node.id && nodesById.has(e.from) && !seen.has(e.from)) {
        seen.add(e.from);
        refNodes.push(nodesById.get(e.from));
      }
    });
  }
  const characters = [];
  const props = [];
  let scene = String(d.scene || '').trim();
  let era = String(d.era || '').trim();
  refNodes.forEach((rn) => {
    const rd = (rn && rn.data) || {};
    const label = String(rd.slotTag || rn.slotTag || rn.title || rn.name || '').trim().replace(/^@+/, '');
    const t = String(rn.type || '').toLowerCase();
    if (!era && rd.era) era = String(rd.era).trim();
    if (t === 'character_card' || t === 'turnaround_4') {
      if (label && !characters.includes(label)) characters.push(label);
    } else if (t === 'prop_card') {
      if (label && !props.includes(label)) props.push(label);
    } else if (t === 'scene_card' || (t === 'anchor_grid' && (rd.mode === 'scene' || rd.kind === 'scene'))) {
      if (!scene && label) scene = label;
    }
  });
  return { scene, characters, props, era, refCount: refNodes.length };
}

async function generateLastFramePromptForNode(node) {
  if (!node) return null;
  node.data = node.data || {};
  const movement = node.data.move || node.data.cameraMove || 'push';
  const durationSec = Number(node.data.duration) || 4;
  const firstFramePrompt = String(node.data.prompt || node.data.refinePrompt || '').trim();
  const ctx = _collectConnectedLastFrameContext(node);
  const shot = {
    id: node.id,
    movement,
    durationSec,
    image_prompt: firstFramePrompt || node.title || '',
    action: node.data.caption || node.data.refinePrompt || '',
    ...(ctx.scene ? { scene: ctx.scene } : {}),
    ...(ctx.characters.length ? { characters: ctx.characters } : {}),
    ...(ctx.props.length ? { props: ctx.props } : {}),
    ...(ctx.era ? { era: ctx.era } : {}),
  };
  const opts = {
    movement,
    durationSec,
    firstFramePrompt,
    refCount: ctx.refCount,
    ...(ctx.scene ? { scene: ctx.scene } : {}),
    ...(ctx.characters.length ? { characters: ctx.characters } : {}),
    ...(ctx.props.length ? { props: ctx.props } : {}),
    ...(ctx.era ? { era: ctx.era } : {}),
  };
  const payload = { shot, opts };
  const base = _resolveSafeLocalBaseForNodes();
  if (!base) {
    return { ok: false, error: 'NON_LOOPBACK_BACKEND_REJECTED: 已拒绝非本机 loopback 后端地址' };
  }
  const applyResult = (promptText, photoParams, metaSrc, sourceLabel) => {
    node.data.lastFramePrompt = promptText;
    node.data.lastFramePhotographyParams = photoParams || null;
    node.data.lastFramePromptMeta = {
      mode: 'same_shot_first_to_last',
      movement: metaSrc.movement || movement,
      durationSec: metaSrc.durationSec || durationSec,
      intensityTier: metaSrc.intensityTier || '',
      evolutionRule: metaSrc.evolutionRule || '',
      startCamera: metaSrc.startCamera || '',
      endCamera: metaSrc.endCamera || '',
      photographyParams: photoParams || null,
      source: sourceLabel,
    };
    if (typeof saveLocal === 'function') saveLocal();
    if (typeof rerenderSingleNode === 'function') {
      if (!rerenderSingleNode(node.id)) renderNodes();
    } else if (typeof renderNodes === 'function') renderNodes();
  };
  let httpStatus = 0;
  try {
    const res = await fetch(`${base}/api/prompt/last-frame`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    httpStatus = res.status || 0;
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    const detail = (data.detail && typeof data.detail === 'object') ? data.detail : {};
    const promptText = String(data.prompt || detail.prompt || (data.result && data.result.prompt) || '');
    const photoParams = data.photographyParams || detail.photographyParams || null;
    applyResult(promptText, photoParams, {
      movement: detail.movement || data.movement,
      durationSec: detail.durationSec || data.durationSec,
      intensityTier: detail.intensityTier || data.intensityTier,
      evolutionRule: detail.evolutionRule || data.evolutionRule,
      startCamera: detail.startCamera || data.startCamera,
      endCamera: detail.endCamera || data.endCamera,
    }, 'backend');
    if (typeof toast === 'function') toast('已生成同镜首帧→尾帧提示词（可复制）');
    return { ok: true, prompt: promptText, photographyParams: photoParams, data };
  } catch (err) {
    const isOfflineLike = httpStatus === 0 || httpStatus === 502 || httpStatus === 503 || httpStatus === 504;
    const huobao = (typeof window !== 'undefined' && window.ReelNodeHuobaoPrompt) || null;
    if (isOfflineLike && huobao && typeof huobao.buildLastFramePrompt === 'function') {
      const localRes = huobao.buildLastFramePrompt(shot, opts);
      const promptText = typeof localRes === 'string' ? localRes : String((localRes && localRes.prompt) || '');
      const photoParams = (localRes && typeof localRes === 'object' && localRes.photographyParams) || null;
      applyResult(promptText, photoParams, (localRes && typeof localRes === 'object') ? localRes : {}, 'offline_fallback');
      if (typeof toast === 'function') toast('已使用离线规则生成同镜首帧→尾帧提示词');
      return { ok: true, offlineFallback: true, prompt: promptText, photographyParams: photoParams, data: localRes };
    }
    const msg = `生成尾帧提示词失败：${err && err.message ? err.message : '后端不可达'}`;
    if (typeof toast === 'function') toast(`⚠ ${msg}`);
    return { ok: false, error: msg };
  }
}

function loadLocalVideo(node, file) {
  if (mediaCache[node.id] && mediaCache[node.id].videoUrl) URL.revokeObjectURL(mediaCache[node.id].videoUrl);
  const url = URL.createObjectURL(file);
  mediaCache[node.id] = Object.assign(mediaCache[node.id] || {}, { videoUrl: url, fileName: file.name });
  if (typeof rerenderSingleNode === 'function') {
    if (!rerenderSingleNode(node.id)) renderNodes();
  } else renderNodes();
  toast(`已导入本地视频：${file.name}`);
}

function buildAudioBody(body, node) {
  const mode = node.data.mode || 'BGM';
  const bars = Array.from({ length: 24 }, (_, i) => {
    const h = 8 + (Math.abs(Math.sin(i * 1.1 + node.id.length)) * 22);
    return `<div class="wave-bar" style="height:${h.toFixed(0)}px;animation-delay:${(i * 0.04).toFixed(2)}s"></div>`;
  }).join('');
  const cachedAudio = mediaCache[node.id] && mediaCache[node.id].audioUrl;

  body.innerHTML = `
    <div class="row">
      <button class="chip ${mode === 'TTS' ? 'active' : ''}" data-mode="TTS" style="text-align:center;">TTS 配音</button>
      <button class="chip ${mode === 'BGM' ? 'active' : ''}" data-mode="BGM" style="text-align:center;">BGM / Lyria</button>
    </div>
    ${mode === 'TTS' ? `<select class="select nodrag nowheel" data-k="voice" data-field-key="voice" title="Gemini TTS 预设音色">${TTS_VOICES.map(v => `<option value="${v}" ${(node.data.voice || 'Kore') === v ? 'selected' : ''}>音色：${v}</option>`).join('')}</select>` : ''}
    <textarea class="textarea nodrag nowheel" data-field-key="text" rows="2" placeholder="${mode === 'TTS' ? '输入需要合成的台词文本...' : '描述音乐风格、情绪与节奏...'}">${escapeHtml(node.data.text || '')}</textarea>
    <div class="audio-wave" id="wave_${node.id}">${bars}</div>
    <div class="row">
      <button class="btn btn-sm" data-act="import">${cachedAudio ? '更换音频' : '导入音频'}</button>
      <button class="btn btn-sm btn-primary" data-act="play">▶ 试听预览</button>
      <input type="file" accept="audio/*" style="display:none">
    </div>
  `;
  body.querySelectorAll('[data-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      node.data.mode = btn.dataset.mode; saveLocal();
      if (typeof rerenderSingleNode === 'function') {
        if (!rerenderSingleNode(node.id)) renderNodes();
      } else renderNodes();
    });
  });
  const voiceSel = body.querySelector('[data-k=voice]');
  if (voiceSel) voiceSel.addEventListener('change', () => { node.data.voice = voiceSel.value; saveLocal(); });
  const ta = body.querySelector('textarea');
  ta.addEventListener('input', () => { node.data.text = ta.value; saveLocal(); });
  const fileInp = body.querySelector('input[type=file]');
  body.querySelector('[data-act=import]').addEventListener('click', () => fileInp.click());
  fileInp.addEventListener('change', () => {
    const f = fileInp.files[0];
    if (!f) return;
    if (mediaCache[node.id] && mediaCache[node.id].audioUrl) URL.revokeObjectURL(mediaCache[node.id].audioUrl);
    const url = URL.createObjectURL(f);
    mediaCache[node.id] = Object.assign(mediaCache[node.id] || {}, { audioUrl: url, fileName: f.name });
    if (typeof rerenderSingleNode === 'function') {
      if (!rerenderSingleNode(node.id)) renderNodes();
    } else renderNodes();
    toast(`已导入音频：${f.name}`);
  });
  body.querySelector('[data-act=play]').addEventListener('click', () => {
    const wave = body.querySelector(`#wave_${node.id}`);
    if (cachedAudio) {
      if (activeAudioEl) { activeAudioEl.pause(); activeAudioEl = null; }
      activeAudioEl = new Audio(cachedAudio);
      wave.classList.add('playing');
      activeAudioEl.onended = () => wave.classList.remove('playing');
      activeAudioEl.play().catch(() => toast('音频播放被浏览器阻止'));
    } else {
      playDemoTone(mode);
      wave.classList.add('playing');
      setTimeout(() => wave.classList.remove('playing'), 1400);
      toast(mode === 'TTS' ? '正在播放 TTS 提示音（演示模式）' : '正在播放 BGM 合成和弦（演示模式）');
    }
  });
}

function playDemoTone(mode) {
  if (tlMuted) return;
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const now = audioCtx.currentTime;
    const freqs = mode === 'TTS' ? [440, 554, 659] : [220, 261.6, 329.6, 440];
    freqs.forEach((f, idx) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = mode === 'TTS' ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(f, now + idx * 0.14);
      gain.gain.setValueAtTime(0.06, now + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.5);
      osc.connect(gain); gain.connect(audioCtx.destination);
      osc.start(now + idx * 0.14); osc.stop(now + idx * 0.14 + 0.55);
    });
  } catch (e) {}
}

function buildComposeBody(body, node) {
  const incoming = state.edges.filter(e => e.to === node.id).map(e => state.nodes.find(n => n.id === e.from)).filter(Boolean);
  const vCount = incoming.filter(n => n.type === 'video').length;
  const aCount = incoming.filter(n => n.type === 'audio').length;
  const totalDur = state.timelineOrder.filter(x => x.kind === 'video').reduce((s, c) => s + Number(c.duration || 0), 0);

  body.innerHTML = `
    <div style="background:var(--bg-base);border:1px solid var(--border);border-radius:8px;padding:8px;display:flex;flex-direction:column;gap:5px;">
      <div class="row" style="font-size:11px;color:var(--text-secondary);"><span>视频轨素材</span><strong style="text-align:right;color:var(--accent-cyan)">${vCount} 片段</strong></div>
      <div class="row" style="font-size:11px;color:var(--text-secondary);"><span>音频轨素材</span><strong style="text-align:right;color:var(--accent-emerald)">${aCount} 轨</strong></div>
      <div class="row" style="font-size:11px;color:var(--text-secondary);"><span>成片总时长</span><strong style="text-align:right;font-family:var(--font-mono)">${totalDur.toFixed(1)}s</strong></div>
    </div>
    <div class="field-label">输出规格</div>
    <select class="select">
      <option>1920×1080 · 24fps (横屏)</option>
      <option>1080×1920 · 30fps (竖屏)</option>
      <option>1080×1440 · 24fps (3:4)</option>
    </select>
    <div class="row">
      <button class="btn btn-sm" data-act="sync">同步连线</button>
      <button class="btn btn-sm btn-primary" data-act="play">▶ 预览合成</button>
    </div>
  `;
  body.querySelector('[data-act=sync]').addEventListener('click', () => {
    syncTimelineFromGraph(false);
    if (typeof rerenderSingleNode === 'function') {
      if (!rerenderSingleNode(node.id)) renderNodes();
    } else renderNodes();
  });
  body.querySelector('[data-act=play]').addEventListener('click', () => {
    document.getElementById('timelineDrawer').classList.remove('collapsed');
    document.getElementById('btnTlToggle').textContent = '收起';
    startTimelinePlayback();
  });
}

function connectNodes(fromId, toId) {
  if (fromId === toId) return;
  if (state.edges.some(e => e.from === fromId && e.to === toId)) return;
  if (wouldCreateCycle(fromId, toId)) {
    logActivity('检测到循环依赖，已阻止创建闭环连线', 'warn');
    toast('⚠ 检测到循环依赖，已阻止创建闭环连线');
    return;
  }
  const fromN = state.nodes.find(n => n.id === fromId);
  const toN = state.nodes.find(n => n.id === toId);
  if (fromN && toN && typeof isPortTypeCompatible === 'function' && !isPortTypeCompatible(fromN.type, toN.type)) {
    const srcTypes = (typeof getNodePortSpec === 'function' ? getNodePortSpec(fromN.type).out : []).join('/') || fromN.type;
    const dstTypes = (typeof getNodePortSpec === 'function' ? getNodePortSpec(toN.type).in : []).join('/') || toN.type;
    const msg = `端口类型不兼容：「${fromN.title}」输出(${srcTypes}) 无法连接到「${toN.title}」输入(${dstTypes})`;
    logActivity(msg, 'warn');
    toast(`⚠ ${msg}`);
    return false;
  }
  if (fromN && toN && toN.type === 'video' && isVideoRefSourceType(fromN.type)) {
    const check = checkVideoRefConnectionLimit(state.nodes, state.edges, fromId, toId, MAX_OMNI_REFS);
    if (!check.allowed) {
      logActivity(`「${toN.title}」参考图槽已满（${check.count}/${check.maxSlots}），已拒绝接入「${fromN.title}」`, 'err');
      toast(`⚠ ${check.message}`);
      return;
    }
  }
  pushHistory();
  state.edges.push({ id: uid('e'), from: fromId, to: toId });
  renderEdges();
  syncTimelineFromGraph(true);
  const toNode = state.nodes.find(n => n.id === toId);
  if ((toNode && (toNode.type === 'compose' || toNode.type === 'video')) || (fromN && isVideoRefSourceType(fromN.type))) {
    if (typeof rerenderSingleNode === 'function' && toNode) {
      if (!rerenderSingleNode(toNode.id)) renderNodes();
    } else {
      renderNodes();
    }
  }
  document.getElementById('statsLabel').textContent = `${state.nodes.length} 节点 · ${state.edges.length} 连线`;
  const es = document.getElementById('emptyState');
  if (es) es.classList.toggle('visible', state.nodes.length === 0);
  computeProjectCost();
  renderInspector();
  toast('已创建连线');
  return true;
}

const PROTECTED_DELETE_STATUSES = new Set(['claimed', 'in_progress', 'awaiting_review']);

function clearAllActivePolls() {
  if (typeof activePolls !== 'object' || !activePolls) return 0;
  let cleared = 0;
  Object.keys(activePolls).forEach((nid) => {
    const p = activePolls[nid];
    if (p && p.timer) {
      try { clearInterval(p.timer); } catch { /* ignore */ }
    }
    delete activePolls[nid];
    cleared += 1;
  });
  return cleared;
}

function getRunningQueueTaskForNodeFallback(nodeId) {
  if (!nodeId) return null;
  if (typeof window !== 'undefined' && typeof window.getRunningQueueTaskForNode === 'function') {
    return window.getRunningQueueTaskForNode(nodeId);
  }
  return null;
}

function getNodeDeleteProtection(node) {
  if (!node) return { protected: false, status: '', label: '', reason: '', confirmMessage: '' };
  const title = node.title || node.id || '';
  const status = String((node.data && node.data.agentStatus) || '').trim().toLowerCase();
  if (PROTECTED_DELETE_STATUSES.has(status)) {
    const label = status === 'claimed'
      ? '已领取'
      : (status === 'in_progress' ? '运行中' : '待审片');
    const reason = `节点「${title}」当前处于${label}状态（${status}），禁止直接删除，请先取消/完成任务或等待审片结束。`;
    return {
      protected: true,
      status,
      label,
      source: 'agentStatus',
      reason,
      confirmMessage: `${reason}\n\n如确需强制删除并丢弃关联状态，请点击“确定”二次确认；否则点击“取消”保留节点。`,
    };
  }
  if (typeof activePolls === 'object' && activePolls && node.id && activePolls[node.id]) {
    const reason = `节点「${title}」当前正在轮询生成中（activePoll），禁止直接删除，请先取消生成任务。`;
    return {
      protected: true,
      status: 'polling',
      label: '轮询中',
      source: 'activePolls',
      reason,
      confirmMessage: `${reason}\n\n如确需强制删除并清理轮询定时器，请点击“确定”二次确认；否则点击“取消”保留节点。`,
    };
  }
  const runningTask = getRunningQueueTaskForNodeFallback(node.id);
  if (runningTask) {
    const reason = `节点「${title}」关联的队列任务（${runningTask.id || 'running'}）正在运行中，禁止直接删除，请先取消队列任务。`;
    return {
      protected: true,
      status: 'queue_running',
      label: '队列运行中',
      source: 'queue',
      taskId: String(runningTask.id || ''),
      reason,
      confirmMessage: `${reason}\n\n如确需强制删除，请点击“确定”二次确认；否则点击“取消”保留节点。`,
    };
  }
  return { protected: false, status, label: '', source: '', reason: '', confirmMessage: '' };
}

function deleteNode(id, options) {
  const target = state.nodes.find(n => n.id === id);
  if (!target) return false;
  const guard = getNodeDeleteProtection(target);
  if (guard.protected) {
    const confirmFn = (options && typeof options.confirm === 'function')
      ? options.confirm
      : (typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm.bind(window) : null);
    const forceConfirmed = Boolean(options && options.force === true && confirmFn && confirmFn(guard.confirmMessage));
    if (!forceConfirmed) {
      if (typeof toast === 'function') toast(`⚠ ${guard.reason}`);
      if (typeof logActivity === 'function') logActivity(guard.reason, 'warn');
      return false;
    }
  }
  pushHistory();
  if (activePolls[id]) { clearInterval(activePolls[id].timer); delete activePolls[id]; }
  revokeNodeMedia(id);
  state.nodes = state.nodes.filter(n => n.id !== id);
  state.edges = state.edges.filter(e => e.from !== id && e.to !== id);
  state.groups.forEach(g => { g.nodeIds = g.nodeIds.filter(x => x !== id); });
  state.groups = state.groups.filter(g => g.nodeIds.length > 0);
  selectedIds.delete(id);
  syncTimelineFromGraph(true);
  renderAll();
  toast('已删除节点');
  return true;
}

function addNode(type) {
  pushHistory();
  let x = 32;
  let y = 96;
  if (typeof findNextFreeSwimlaneSlot === 'function') {
    const slot = findNextFreeSwimlaneSlot(type, state.nodes);
    x = slot.x;
    y = slot.y;
  } else {
    const rect = document.getElementById('viewport').getBoundingClientRect();
    const center = screenToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2);
    x = snapVal(center.x - NODE_META[type].width / 2);
    y = snapVal(center.y - 90);
  }
  const id = uid(`n_${type}`);
  const baseData = {
    script: { shots: [{ num: '01', size: 'MS', move: 'push', duration: 3, imgPrompt: '请输入镜头画面提示词', vidPrompt: '', sfx: '环境音' }] },
    text: { prompt: '', style: STYLE_PRESETS[0] },
    image: { ratio: '16:9', lens: '35mm · f/1.8', prompt: '', generated: false },
    video: { move: 'push', duration: 3, generated: false, caption: '新建视频片段' },
    audio: { mode: 'BGM', text: '', duration: 6 },
    compose: { resolution: '1920×1080 · 24fps' },
    character_card: typeof createReferenceNodeData === 'function' ? createReferenceNodeData('character_card') : {},
    scene_card: typeof createReferenceNodeData === 'function' ? createReferenceNodeData('scene_card') : {},
    prop_card: typeof createReferenceNodeData === 'function' ? createReferenceNodeData('prop_card') : {},
    turnaround_4: typeof createReferenceNodeData === 'function' ? createReferenceNodeData('turnaround_4') : {},
    anchor_grid: typeof createReferenceNodeData === 'function' ? createReferenceNodeData('anchor_grid') : {},
  }[type];
  state.nodes.push({ id, type, x, y, title: `新建${NODE_META[type].label}`, data: baseData });
  selectedIds = new Set([id]);
  syncTimelineFromGraph(true);
  renderAll();
  toast(`已添加「${NODE_META[type].label}」节点`);
}

function snapVal(v) {
  const g = typeof SWIMLANE_GRID_SIZE === 'number' ? SWIMLANE_GRID_SIZE : 16;
  return state.snapToGrid ? Math.round(v / g) * g : Math.round(v);
}

// Grouping (Ctrl/Cmd+G)
function groupSelected() {
  if (selectedIds.size < 2) { toast('请先按住 Shift 多选至少 2 个节点'); return; }
  pushHistory();
  state.groups.push({ id: uid('g'), label: `素材编组 ${state.groups.length + 1}`, nodeIds: Array.from(selectedIds) });
  renderGroups();
  toast(`已编组 ${selectedIds.size} 个节点`);
}

// Minimap
function renderMinimap() {
  const mc = document.getElementById('minimapCanvas');
  const ctx = mc.getContext('2d');
  ctx.clearRect(0, 0, mc.width, mc.height);
  if (state.nodes.length === 0) return;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  state.nodes.forEach(n => {
    minX = Math.min(minX, n.x - 100);
    minY = Math.min(minY, n.y - 100);
    maxX = Math.max(maxX, n.x + NODE_META[n.type].width + 100);
    maxY = Math.max(maxY, n.y + 240);
  });
  const spanX = Math.max(600, maxX - minX);
  const spanY = Math.max(400, maxY - minY);
  const scale = Math.min((mc.width - 16) / spanX, (mc.height - 16) / spanY);
  const offX = (mc.width - spanX * scale) / 2;
  const offY = (mc.height - spanY * scale) / 2;

  // Edges (O(E + N) via nodeMap)
  const nodeMap = new Map();
  state.nodes.forEach(n => { if (n && n.id != null) nodeMap.set(n.id, n); });
  ctx.strokeStyle = 'rgba(148,163,184,0.35)';
  ctx.lineWidth = 1;
  state.edges.forEach(e => {
    const a = nodeMap.get(e.from);
    const b = nodeMap.get(e.to);
    if (!a || !b) return;
    ctx.beginPath();
    ctx.moveTo(offX + (a.x - minX + 120) * scale, offY + (a.y - minY + 60) * scale);
    ctx.lineTo(offX + (b.x - minX) * scale, offY + (b.y - minY + 60) * scale);
    ctx.stroke();
  });

  // Nodes
  state.nodes.forEach(n => {
    ctx.fillStyle = NODE_META[n.type].color;
    ctx.fillRect(
      offX + (n.x - minX) * scale,
      offY + (n.y - minY) * scale,
      Math.max(8, NODE_META[n.type].width * scale),
      Math.max(6, 110 * scale)
    );
  });

  // Viewport rect
  window._lastMinimapTransform = { minX, minY, scale, offX, offY, canvasW: mc.width, canvasH: mc.height };
  const vp = document.getElementById('viewport').getBoundingClientRect();
  const vx = (-state.viewport.x / state.viewport.zoom - minX) * scale + offX;
  const vy = (-state.viewport.y / state.viewport.zoom - minY) * scale + offY;
  const vw = (vp.width / state.viewport.zoom) * scale;
  const vh = (vp.height / state.viewport.zoom) * scale;
  ctx.fillStyle = 'rgba(56,189,248,0.12)';
  ctx.fillRect(vx, vy, vw, vh);
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(vx, vy, vw, vh);
}

// Timeline rendering & drag reorder / resize
function renderTimeline() {
  const vLane = document.getElementById('tlVideoLane');
  const aLane = document.getElementById('tlAudioLane');
  const ruler = document.getElementById('tlRuler');
  vLane.innerHTML = ''; aLane.innerHTML = ''; ruler.innerHTML = '';

  const pxPerSec = 42;
  const videos = state.timelineOrder.filter(x => x.kind === 'video');
  const audios = state.timelineOrder.filter(x => x.kind === 'audio');
  const totalDur = Math.max(videos.reduce((s, c) => s + c.duration, 0), audios.reduce((s, c) => s + c.duration, 0), 1);

  document.getElementById('tlTimecode').textContent = `${fmtTime(tlElapsed)} / ${fmtTime(totalDur)}`;

  // Ruler marks
  const tickCount = Math.ceil(totalDur) + 2;
  for (let i = 0; i < tickCount; i++) {
    const tick = document.createElement('div');
    tick.style.width = `${pxPerSec}px`;
    tick.style.flexShrink = '0';
    tick.style.paddingLeft = '2px';
    tick.style.borderLeft = '1px solid rgba(255,255,255,0.12)';
    tick.textContent = `${i}s`;
    ruler.appendChild(tick);
  }

  videos.forEach((clip) => {
    const node = state.nodes.find(n => n.id === clip.nodeId);
    if (!node) return;
    const el = document.createElement('div');
    el.className = 'tl-clip video-clip';
    el.draggable = true;
    el.style.width = `${Math.max(54, clip.duration * pxPerSec)}px`;
    el.dataset.nodeId = clip.nodeId;
    const moveLabel = (CAMERA_MOVES.find(m => m.id === node.data.move) || CAMERA_MOVES[0]).label;
    el.innerHTML = `<div class="tl-clip-title">${escapeHtml(node.title)}</div><div class="tl-clip-meta">${moveLabel} · ${clip.duration.toFixed(1)}s</div><div class="tl-clip-resize" title="拖拽调整时长"></div>`;

    el.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/plain', clip.nodeId));
    el.addEventListener('dragover', (e) => e.preventDefault());
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      const fromId = e.dataTransfer.getData('text/plain');
      if (fromId && fromId !== clip.nodeId) reorderTimelineClip(fromId, clip.nodeId);
    });

    // Duration resize
    el.querySelector('.tl-clip-resize').addEventListener('mousedown', (e) => {
      e.stopPropagation(); e.preventDefault();
      const startX = e.clientX;
      const startDur = clip.duration;
      const onMove = (ev) => {
        const delta = (ev.clientX - startX) / pxPerSec;
        clip.duration = Math.max(1, Math.min(15, Math.round((startDur + delta) * 2) / 2));
        node.data.duration = clip.duration;
        el.style.width = `${Math.max(54, clip.duration * pxPerSec)}px`;
        el.querySelector('.tl-clip-meta').textContent = `${moveLabel} · ${clip.duration.toFixed(1)}s`;
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        saveLocal(); renderTimeline();
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
    vLane.appendChild(el);
  });

  audios.forEach((clip) => {
    const node = state.nodes.find(n => n.id === clip.nodeId);
    if (!node) return;
    const el = document.createElement('div');
    el.className = 'tl-clip audio-clip';
    el.style.width = `${Math.max(70, clip.duration * pxPerSec)}px`;
    el.dataset.nodeId = clip.nodeId;
    el.innerHTML = `<div class="tl-clip-title">${escapeHtml(node.title)}</div><div class="tl-clip-meta">${node.data.mode || 'BGM'} · ${clip.duration.toFixed(1)}s</div>`;
    aLane.appendChild(el);
  });

  if (videos.length === 0) vLane.innerHTML = '<span style="font-size:11px;color:var(--text-muted);padding:0 8px;">暂无视频片段，请添加视频节点或点击「同步连线素材」</span>';
  if (audios.length === 0) aLane.innerHTML = '<span style="font-size:11px;color:var(--text-muted);padding:0 8px;">暂无音频轨</span>';

  drawPreviewFrame(tlElapsed);
}

function reorderTimelineClip(fromId, targetId) {
  const idxFrom = state.timelineOrder.findIndex(c => c.nodeId === fromId);
  const idxTo = state.timelineOrder.findIndex(c => c.nodeId === targetId);
  if (idxFrom < 0 || idxTo < 0) return;
  pushHistory();
  const [item] = state.timelineOrder.splice(idxFrom, 1);
  state.timelineOrder.splice(idxTo, 0, item);
  renderTimeline();
  toast('已调整片段顺序');
}

function fmtTime(s) {
  const m = Math.floor(s / 60);
  const sec = (s % 60).toFixed(1).padStart(4, '0');
  return `${String(m).padStart(2, '0')}:${sec}`;
}

function startTimelinePlayback() {
  if (tlRaf) cancelAnimationFrame(tlRaf);
  tlPlaying = true;
  tlLastTs = performance.now();
  const tick = (now) => {
    if (!tlPlaying) return;
    const dt = (now - tlLastTs) / 1000;
    tlLastTs = now;
    const videos = state.timelineOrder.filter(x => x.kind === 'video');
    const totalDur = Math.max(videos.reduce((s, c) => s + c.duration, 0), 1);
    tlElapsed += dt;
    if (tlElapsed >= totalDur) tlElapsed = 0;
    document.getElementById('tlTimecode').textContent = `${fmtTime(tlElapsed)} / ${fmtTime(totalDur)}`;
    drawPreviewFrame(tlElapsed);
    tlRaf = requestAnimationFrame(tick);
  };
  tlRaf = requestAnimationFrame(tick);
}

function stopTimelinePlayback() {
  tlPlaying = false;
  if (tlRaf) { cancelAnimationFrame(tlRaf); tlRaf = null; }
  tlElapsed = 0;
  document.querySelectorAll('.tl-clip').forEach(el => el.classList.remove('active-play'));
  drawPreviewFrame(0);
}

function drawPreviewFrame(timeSec) {
  const c = document.getElementById('previewCanvas');
  const ctx = c.getContext('2d');
  const videos = state.timelineOrder.filter(x => x.kind === 'video');
  ctx.fillStyle = '#05060a';
  ctx.fillRect(0, 0, c.width, c.height);

  if (videos.length === 0) {
    document.getElementById('previewCaption').textContent = '暂无可预览片段';
    return;
  }

  let acc = 0;
  let active = videos[0];
  let localT = 0;
  for (const v of videos) {
    if (timeSec >= acc && timeSec < acc + v.duration) {
      active = v; localT = (timeSec - acc) / Math.max(0.1, v.duration);
      break;
    }
    acc += v.duration;
  }

  document.querySelectorAll('.tl-clip.video-clip').forEach(el => {
    el.classList.toggle('active-play', tlPlaying && el.dataset.nodeId === active.nodeId);
  });

  const node = state.nodes.find(n => n.id === active.nodeId);
  if (!node) return;
  const move = node.data.move || 'push';
  const moveLabel = (CAMERA_MOVES.find(m => m.id === move) || CAMERA_MOVES[0]).label;

  // Simulate camera motion on the preview monitor
  ctx.save();
  let scale = 1, tx = 0, ty = 0;
  if (move === 'push') scale = 1 + localT * 0.14;
  else if (move === 'pull') scale = 1.14 - localT * 0.14;
  else if (move === 'pan') { scale = 1.12; tx = (localT - 0.5) * 32; }
  else if (move === 'tilt') { scale = 1.12; ty = (localT - 0.5) * 20; }
  else if (move === 'orbit') { scale = 1.1 + Math.sin(localT * Math.PI) * 0.06; tx = Math.sin(localT * Math.PI * 2) * 14; }
  else if (move === 'tracking') { scale = 1.12; tx = -20 + localT * 40; ty = Math.sin(localT * 12) * 3; }

  ctx.translate(c.width / 2 + tx, c.height / 2 + ty);
  ctx.scale(scale, scale);

  const imgData = generateDemoFrame(node.data.seed || node.id, node.title, '16:9', `运镜：${moveLabel}`);
  const img = getImgCache(active.nodeId + '_' + (node.data.seed || ''), imgData);
  if (img.complete) {
    ctx.drawImage(img, -c.width / 2, -c.height / 2, c.width, c.height);
  }
  ctx.restore();
  document.getElementById('previewCaption').textContent = `${node.title} · ${moveLabel} (${(localT * 100).toFixed(0)}%)`;
}

const _imgCache = {};
function getImgCache(key, dataUrl) {
  if (!_imgCache[key]) {
    const i = new Image();
    i.onload = () => { if (!tlPlaying) drawPreviewFrame(tlElapsed); };
    i.src = dataUrl;
    _imgCache[key] = i;
  }
  return _imgCache[key];
}

// Export / Import
function exportJson() {
  const vault = typeof window !== 'undefined' && typeof window.getSubjectVault === 'function' ? window.getSubjectVault() : (typeof subjectVault !== 'undefined' ? subjectVault : undefined);
  const cam = typeof window !== 'undefined' && typeof window.getCameraConfig === 'function' ? window.getCameraConfig() : (typeof cameraConfig !== 'undefined' ? cameraConfig : undefined);
  const envelope = typeof window !== 'undefined' && window.ReelNodeEnvelope && typeof window.ReelNodeEnvelope.exportEnvelope === 'function'
    ? window.ReelNodeEnvelope.exportEnvelope({
        subjectVault: vault,
        cameraConfig: cam,
      })
    : undefined;
  const payload = JSON.stringify({
    version: '1.1.0',
    app: 'ReelNode MVP',
    projectId: typeof getCurrentProjectId === 'function' ? getCurrentProjectId() : ((state && state.projectId) || 'default'),
    exportedAt: new Date().toISOString(),
    nodes: state.nodes,
    edges: state.edges,
    groups: state.groups,
    timelineOrder: state.timelineOrder,
    viewport: state.viewport,
    subjectVault: vault,
    cameraConfig: cam,
    envelope,
    referenceMeta: typeof buildReferenceMetaForSave === 'function' ? buildReferenceMetaForSave() : undefined,
    swimlaneState: typeof computeSwimlaneLayout === 'function'
      ? { columns: computeSwimlaneLayout(state.nodes).lanes.map((l) => ({ id: l.id, label: l.label, count: l.count })) }
      : undefined,
  }, null, 2);
  downloadFile('reelnode-project.json', payload, 'application/json');
  toast('已导出项目文件 reelnode-project.json');
}

function exportCsv() {
  const scripts = state.nodes.filter(n => n.type === 'script');
  const rows = [['节点标题', '镜号', '景别', '运镜', '时长(秒)', '画面提示词', '视频动作/音效']];
  scripts.forEach(sn => {
    (sn.data.shots || []).forEach(s => {
      const ml = (CAMERA_MOVES.find(m => m.id === s.move) || { label: s.move }).label;
      rows.push([sn.title, s.num, s.size, ml, s.duration, s.imgPrompt || '', s.sfx || s.vidPrompt || '']);
    });
  });
  const csv = '\uFEFF' + rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
  downloadFile('reelnode-storyboard.csv', csv, 'text/csv;charset=utf-8');
  toast('已导出分镜表 reelnode-storyboard.csv');
}

function downloadFile(name, content, type) {
  const blob = new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function copyText(str) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(str).then(() => toast('已复制提示词')).catch(() => fallbackCopy(str));
  } else fallbackCopy(str);
}
function fallbackCopy(str) {
  const ta = document.createElement('textarea');
  ta.value = str; document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); toast('已复制提示词'); } catch (e) {}
  ta.remove();
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function escapeAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function cleanupRemovedNodeRuntime(prevNodes, nextNodes) {
  const nextIds = new Set((Array.isArray(nextNodes) ? nextNodes : []).map((n) => n && n.id).filter(Boolean));
  const seen = new Set();
  const candidates = [];
  (Array.isArray(prevNodes) ? prevNodes : []).forEach((n) => {
    if (n && n.id && !nextIds.has(n.id) && !seen.has(n.id)) {
      seen.add(n.id);
      candidates.push(n.id);
    }
  });
  if (typeof activePolls === 'object' && activePolls) {
    Object.keys(activePolls).forEach((id) => {
      if (!nextIds.has(id) && !seen.has(id)) {
        seen.add(id);
        candidates.push(id);
      }
    });
  }
  if (typeof mediaCache === 'object' && mediaCache) {
    Object.keys(mediaCache).forEach((id) => {
      if (!nextIds.has(id) && !seen.has(id)) {
        seen.add(id);
        candidates.push(id);
      }
    });
  }
  candidates.forEach((id) => {
    if (typeof activePolls === 'object' && activePolls && activePolls[id]) {
      try { if (activePolls[id].timer) clearInterval(activePolls[id].timer); } catch { /* ignore */ }
      delete activePolls[id];
    }
    if (typeof revokeNodeMedia === 'function') revokeNodeMedia(id);
    else if (typeof mediaCache === 'object' && mediaCache && mediaCache[id]) delete mediaCache[id];
  });
}

function undo() {
  if (historyStack.length === 0) { toast('没有可撤销的操作'); return; }
  const prevNodes = state.nodes;
  redoStack.push(typeof buildHistorySnapshot === 'function'
    ? buildHistorySnapshot()
    : JSON.stringify({ nodes: state.nodes, edges: state.edges, groups: state.groups, timelineOrder: state.timelineOrder }));
  const prev = JSON.parse(historyStack.pop());
  Object.assign(state, prev);
  cleanupRemovedNodeRuntime(prevNodes, state.nodes);
  saveLocal(); renderAll(); toast('已撤销');
}
function redo() {
  if (redoStack.length === 0) { toast('没有可重做的操作'); return; }
  const prevNodes = state.nodes;
  historyStack.push(typeof buildHistorySnapshot === 'function'
    ? buildHistorySnapshot()
    : JSON.stringify({ nodes: state.nodes, edges: state.edges, groups: state.groups, timelineOrder: state.timelineOrder }));
  const next = JSON.parse(redoStack.pop());
  Object.assign(state, next);
  cleanupRemovedNodeRuntime(prevNodes, state.nodes);
  saveLocal(); renderAll(); toast('已重做');
}
