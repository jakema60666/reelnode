/* ReelNode P4 — Chapter Pipeline State Machine Progress Panel
 * Supports live backend API (/api/chapter-pipeline/*) with automatic
 * localStorage offline demo fallback when opened standalone.
 */
(function () {
  'use strict';

  const STORAGE_KEY_PREFIX = 'reelnode_chapter_pipeline_v1_';

  const STAGES = [
    { id: 'script_ready', order: 0, label: '剧本就绪', shortLabel: '剧本', moduleRef: 'script', desc: '分集剧本与台词结构已就绪，可进入资产准备阶段。' },
    { id: 'assets_ready', order: 1, label: '资产就绪', shortLabel: '资产', moduleRef: 'P3', desc: '角色/场景资产齐备，衔接 P3 四视图回填校验状态。' },
    { id: 'storyboard_ready', order: 2, label: '分镜就绪', shortLabel: '分镜', moduleRef: 'storyboard', desc: '分镜切分、双提示词与有序 @引用校验通过。' },
    { id: 'images_generated', order: 3, label: '分镜图生成', shortLabel: '生图', moduleRef: 'P1-image', desc: '首帧/分镜图已生成（固定引擎 Gemini）。' },
    { id: 'videos_generated', order: 4, label: '视频片段生成', shortLabel: '视频', moduleRef: 'P1-video', desc: '镜头视频片段已生成（固定引擎 Flow）。' },
    { id: 'voice_ready', order: 5, label: '配音与声音 QC', shortLabel: '配音', moduleRef: 'P2', desc: '有台词镜头配音已绑定且声音 QC 无阻断项（P2）。' },
    { id: 'qc_passed', order: 6, label: '整集 QC 通过', shortLabel: 'QC', moduleRef: 'QC', desc: '整集质量检查与防自审门禁已通过。' },
    { id: 'exported', order: 7, label: '成片导出交付', shortLabel: '导出', moduleRef: 'export', desc: '成片已完成渲染打包并进入交付归档状态。' },
  ];

  const STAGE_INDEX = new Map(STAGES.map((s, i) => [s.id, i]));
  const STAGE_MAP = new Map(STAGES.map((s) => [s.id, s]));

  const STATUS_LABELS = {
    idle: '待启动',
    in_progress: '进行中',
    blocked: '已阻断',
    rejected: '打回重做',
    paused: '已暂停',
    completed: '已完成',
  };

  const ACTION_LABELS = {
    init: '初始化',
    transition: '阶段推进',
    guard_blocked: '门禁拦截',
    block: '手动阻断',
    pause: '暂停',
    unblock: '解除阻断',
    rollback: '打回上一阶段',
    reset: '重置',
    complete: '交付完成',
  };

  const DEFAULT_GATE_CONTEXT = {
    scriptLoaded: true,
    missingAssets: 0,
    turnaroundPending: 0,
    turnaroundRejected: 0,
    turnaroundVerified: true,
    missingStoryboardShots: 0,
    promptErrors: 0,
    missingImages: 0,
    missingVideos: 0,
    dialogueShots: 0,
    missingVoiceShots: 0,
    voiceQcBlocking: 0,
    blockingQcIssues: 0,
    selfReviewBlocked: false,
    author: 'director-agent',
    reviewer: 'qc-reviewer',
    exportReady: true,
  };

  let currentState = null;
  let backendOnline = false;
  let lastErrorBanner = '';

  function getProjectId() {
    try {
      const qs = new URLSearchParams(window.location.search);
      return qs.get('projectId') || 'default';
    } catch {
      return 'default';
    }
  }

  function storageKey(projectId) {
    return `${STORAGE_KEY_PREFIX}${String(projectId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function progressOf(stageId, status) {
    const idx = STAGE_INDEX.has(stageId) ? STAGE_INDEX.get(stageId) : 0;
    if (stageId === 'exported' && status === 'completed') return 100;
    return Math.round(((idx + 1) / STAGES.length) * 100);
  }

  function evaluateLocalGuards(targetStage, ctx) {
    const c = { ...DEFAULT_GATE_CONTEXT, ...(ctx || {}) };
    const checks = [];
    const add = (id, label, ok, reason) => checks.push({ id, label, ok: Boolean(ok), reason: ok ? '通过' : reason });

    if (targetStage === 'assets_ready') {
      add('script_loaded', '剧本已载入', c.scriptLoaded !== false, '剧本尚未就绪');
    } else if (targetStage === 'storyboard_ready') {
      add('assets_complete', '角色/场景资产齐备', Number(c.missingAssets || 0) === 0, `缺少 ${Number(c.missingAssets || 0)} 项资产`);
      add(
        'turnaround_verified',
        'P3 四视图已校验通过',
        c.turnaroundVerified !== false && Number(c.turnaroundPending || 0) === 0 && Number(c.turnaroundRejected || 0) === 0,
        c.turnaroundRejected > 0 ? `存在 ${c.turnaroundRejected} 项四视图被驳回` : 'P3 四视图待生成或未通过校验'
      );
    } else if (targetStage === 'images_generated') {
      add('storyboard_complete', '分镜镜头已齐备', Number(c.missingStoryboardShots || 0) === 0, `缺少 ${Number(c.missingStoryboardShots || 0)} 个分镜镜头`);
      add('prompt_valid', '分镜提示词合规校验通过', Number(c.promptErrors || 0) === 0, `存在 ${Number(c.promptErrors || 0)} 条提示词错误`);
    } else if (targetStage === 'videos_generated') {
      add('images_complete', '首帧/分镜图已生成（Gemini）', Number(c.missingImages || 0) === 0, `仍有 ${Number(c.missingImages || 0)} 张分镜图未生成`);
    } else if (targetStage === 'voice_ready') {
      add('videos_complete', '镜头视频已生成（Flow）', Number(c.missingVideos || 0) === 0, `仍有 ${Number(c.missingVideos || 0)} 段视频未生成`);
    } else if (targetStage === 'qc_passed') {
      add('voice_dubbing_complete', '有台词镜头配音已绑定', Number(c.missingVoiceShots || 0) === 0, `存在 ${Number(c.missingVoiceShots || 0)} 个有台词镜头缺配音`);
      add('voice_qc_pass', 'P2 声音 QC 无阻断项', Number(c.voiceQcBlocking || 0) === 0, `存在 ${Number(c.voiceQcBlocking || 0)} 个声音 QC 阻断项`);
    } else if (targetStage === 'exported') {
      add('blocking_qc_zero', '整集 QC 无阻断级问题', Number(c.blockingQcIssues || 0) === 0, `存在 ${Number(c.blockingQcIssues || 0)} 个阻断级 QC 问题`);
      const same = c.author && c.reviewer && String(c.author).trim().toLowerCase() === String(c.reviewer).trim().toLowerCase();
      add('anti_self_review', '防自审门禁通过', c.selfReviewBlocked !== true && !same, '防自审门禁拦截：需独立审校人批准');
      add('export_ready', '导出交付打包就绪', c.exportReady !== false, '成片导出资源尚未就绪');
    }

    const failed = checks.filter((x) => !x.ok);
    return {
      ok: failed.length === 0,
      targetStage,
      checks,
      failed,
      blockers: failed.map((x) => x.reason),
      gateSummary: failed.length === 0 ? `${checks.length}/${checks.length} 门禁通过` : `${checks.length - failed.length}/${checks.length} 通过，${failed.length} 阻断`,
    };
  }

  function createInitialLocalState(projectId) {
    const now = new Date().toISOString();
    return {
      schemaVersion: '1.0.0',
      projectId,
      chapterId: 'ep-01',
      chapterTitle: '第 1 集',
      stage: 'script_ready',
      status: 'in_progress',
      progressPercent: progressOf('script_ready', 'in_progress'),
      blockers: [],
      engines: {
        image: { provider: 'gemini', engineId: 'nano-banana-3-web', label: 'Gemini' },
        video: { provider: 'flow', engineId: 'flow-veo-web', label: 'Flow' },
      },
      gateContext: { ...DEFAULT_GATE_CONTEXT },
      auditLog: [
        {
          id: 'aud_init_001',
          action: 'init',
          from: null,
          to: 'script_ready',
          status: 'in_progress',
          actor: 'system',
          at: now,
          reason: '初始化章节流水线状态机（离线演示态）',
          gateSummary: '初始状态就绪',
          blockers: [],
        },
      ],
      updatedAt: now,
    };
  }

  function loadLocalState(projectId) {
    try {
      const raw = window.localStorage.getItem(storageKey(projectId));
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && STAGE_MAP.has(parsed.stage)) {
          return {
            ...createInitialLocalState(projectId),
            ...parsed,
            gateContext: { ...DEFAULT_GATE_CONTEXT, ...(parsed.gateContext || {}) },
            auditLog: Array.isArray(parsed.auditLog) ? parsed.auditLog : [],
            blockers: Array.isArray(parsed.blockers) ? parsed.blockers : [],
          };
        }
      }
    } catch {
      // ignore storage errors
    }
    return createInitialLocalState(projectId);
  }

  function saveLocalState(state) {
    try {
      window.localStorage.setItem(storageKey(state.projectId), JSON.stringify(state));
    } catch {
      // ignore storage errors
    }
  }

  function pushLocalAudit(state, action, from, to, status, reason, gateSummary, blockers) {
    const now = new Date().toISOString();
    const entry = {
      id: `aud_${Date.now()}_${(state.auditLog?.length || 0) + 1}`,
      action,
      from,
      to,
      status,
      actor: 'director-ui',
      at: now,
      reason,
      gateSummary,
      blockers: blockers || [],
    };
    state.auditLog = [...(state.auditLog || []), entry].slice(-200);
    state.updatedAt = now;
    state.progressPercent = progressOf(state.stage, state.status);
    saveLocalState(state);
    return entry;
  }

  async function apiFetch(url, options) {
    if (!window.location.protocol.startsWith('http')) {
      throw new Error('offline_protocol');
    }
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok && !data) {
      throw new Error(`HTTP_${res.status}`);
    }
    return { status: res.status, ok: res.ok, data };
  }

  function notify(msg) {
    if (typeof window.showToast === 'function') {
      window.showToast(msg);
    }
  }

  async function loadPipelineState() {
    const projectId = getProjectId();
    try {
      const resp = await apiFetch(`/api/chapter-pipeline/status?projectId=${encodeURIComponent(projectId)}`);
      if (resp.ok && resp.data?.state) {
        currentState = resp.data.state;
        backendOnline = true;
        saveLocalState(currentState);
        render();
        return;
      }
    } catch {
      // Fallback to localStorage offline mode
    }
    backendOnline = false;
    currentState = loadLocalState(projectId);
    render();
  }

  async function performTransition() {
    if (!currentState) return;
    lastErrorBanner = '';
    const idx = STAGE_INDEX.get(currentState.stage) ?? 0;
    const nextDef = STAGES[idx + 1] || null;
    if (!nextDef && currentState.stage === 'exported' && currentState.status === 'completed') {
      notify('全部 8 个阶段已完成交付');
      return;
    }

    if (backendOnline) {
      try {
        const resp = await apiFetch('/api/chapter-pipeline/transition', {
          method: 'POST',
          body: JSON.stringify({
            projectId: currentState.projectId,
            to: nextDef ? nextDef.id : undefined,
            actor: 'director-ui',
            reason: nextDef ? `推进至 ${nextDef.label}` : '确认成片交付完成',
            gateContext: currentState.gateContext,
          }),
        });
        if (resp.data?.state) {
          currentState = resp.data.state;
          saveLocalState(currentState);
          if (!resp.data.ok) {
            lastErrorBanner = resp.data.error || '前置门禁阻断，无法推进';
            notify(lastErrorBanner);
          } else {
            notify(`已推进至「${STAGE_MAP.get(currentState.stage)?.label || currentState.stage}」`);
          }
          render();
          return;
        }
      } catch {
        backendOnline = false;
      }
    }

    // Local FSM execution
    if (currentState.status === 'blocked') {
      lastErrorBanner = '当前阶段处于阻断状态，请先解除阻断后再推进';
      render();
      return;
    }
    if (!nextDef) {
      currentState.status = 'completed';
      currentState.blockers = [];
      pushLocalAudit(currentState, 'complete', currentState.stage, 'exported', 'completed', '成片导出与交付已完成', '全部 8 阶段已完成', []);
      render();
      return;
    }
    const gate = evaluateLocalGuards(nextDef.id, currentState.gateContext);
    if (!gate.ok) {
      currentState.blockers = gate.blockers;
      lastErrorBanner = `前置门禁阻断：${gate.blockers.join('；')}`;
      pushLocalAudit(currentState, 'guard_blocked', currentState.stage, nextDef.id, currentState.status, lastErrorBanner, gate.gateSummary, gate.blockers);
      notify(lastErrorBanner);
      render();
      return;
    }
    const from = currentState.stage;
    currentState.stage = nextDef.id;
    currentState.status = nextDef.id === 'exported' ? 'completed' : 'in_progress';
    currentState.blockers = [];
    pushLocalAudit(currentState, 'transition', from, nextDef.id, currentState.status, `顺序推进至 ${nextDef.label}`, gate.gateSummary, []);
    notify(`已推进至「${nextDef.label}」`);
    render();
  }

  async function performBlock() {
    if (!currentState) return;
    lastErrorBanner = '';
    const reason = `模拟阻断：${STAGE_MAP.get(currentState.stage)?.label || currentState.stage} 存在待修复项`;
    if (backendOnline) {
      try {
        const resp = await apiFetch('/api/chapter-pipeline/block', {
          method: 'POST',
          body: JSON.stringify({
            projectId: currentState.projectId,
            actor: 'director-ui',
            reason,
            blockers: [reason],
          }),
        });
        if (resp.data?.state) {
          currentState = resp.data.state;
          saveLocalState(currentState);
          notify('已进入阻断状态');
          render();
          return;
        }
      } catch {
        backendOnline = false;
      }
    }
    currentState.status = 'blocked';
    currentState.blockers = [reason];
    pushLocalAudit(currentState, 'block', currentState.stage, currentState.stage, 'blocked', reason, '阻断中（1 项）', [reason]);
    notify('已进入阻断状态');
    render();
  }

  async function performUnblock() {
    if (!currentState) return;
    lastErrorBanner = '';
    if (backendOnline) {
      try {
        const resp = await apiFetch('/api/chapter-pipeline/unblock', {
          method: 'POST',
          body: JSON.stringify({
            projectId: currentState.projectId,
            actor: 'director-ui',
            reason: '手动解除阻断，恢复流转',
            gateContext: currentState.gateContext,
          }),
        });
        if (resp.data?.state) {
          currentState = resp.data.state;
          saveLocalState(currentState);
          notify('已解除阻断');
          render();
          return;
        }
      } catch {
        backendOnline = false;
      }
    }
    currentState.status = 'in_progress';
    currentState.blockers = [];
    pushLocalAudit(currentState, 'unblock', currentState.stage, currentState.stage, 'in_progress', '手动解除阻断，恢复流转', '已解除阻断', []);
    notify('已解除阻断');
    render();
  }

  async function performRollback() {
    if (!currentState) return;
    lastErrorBanner = '';
    const idx = STAGE_INDEX.get(currentState.stage) ?? 0;
    if (idx <= 0) {
      lastErrorBanner = '当前已在初始阶段「剧本就绪」，无法继续打回';
      render();
      return;
    }
    const prevDef = STAGES[idx - 1];
    const reason = `打回至「${prevDef.label}」重做`;
    if (backendOnline) {
      try {
        const resp = await apiFetch('/api/chapter-pipeline/rollback', {
          method: 'POST',
          body: JSON.stringify({
            projectId: currentState.projectId,
            to: prevDef.id,
            actor: 'qc-reviewer',
            reason,
          }),
        });
        if (resp.data?.state) {
          currentState = resp.data.state;
          saveLocalState(currentState);
          notify(reason);
          render();
          return;
        }
      } catch {
        backendOnline = false;
      }
    }
    const from = currentState.stage;
    currentState.stage = prevDef.id;
    currentState.status = 'rejected';
    currentState.blockers = [];
    pushLocalAudit(currentState, 'rollback', from, prevDef.id, 'rejected', reason, `回滚至 ${prevDef.shortLabel}`, []);
    notify(reason);
    render();
  }

  async function performReset() {
    if (!currentState) return;
    lastErrorBanner = '';
    if (backendOnline) {
      try {
        const resp = await apiFetch('/api/chapter-pipeline/reset', {
          method: 'POST',
          body: JSON.stringify({
            projectId: currentState.projectId,
            actor: 'director-ui',
            reason: '重置章节流水线演示状态',
          }),
        });
        if (resp.data?.state) {
          currentState = resp.data.state;
          saveLocalState(currentState);
          notify('已重置为初始阶段');
          render();
          return;
        }
      } catch {
        backendOnline = false;
      }
    }
    currentState = createInitialLocalState(currentState.projectId);
    saveLocalState(currentState);
    notify('已重置为初始阶段');
    render();
  }

  function formatTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function render() {
    const body = document.getElementById('chapterPipelineBody');
    if (!body || !currentState) return;

    const curIdx = STAGE_INDEX.get(currentState.stage) ?? 0;
    const curDef = STAGES[curIdx];
    const nextDef = STAGES[curIdx + 1] || null;
    const pct = progressOf(currentState.stage, currentState.status);
    const gate = nextDef ? evaluateLocalGuards(nextDef.id, currentState.gateContext) : null;
    const auditItems = [...(currentState.auditLog || [])].reverse();
    const ctx = currentState.gateContext || DEFAULT_GATE_CONTEXT;

    const stepperHtml = STAGES.map((s, idx) => {
      let st = 'pending';
      if (currentState.stage === 'exported' && currentState.status === 'completed') st = 'completed';
      else if (idx < curIdx) st = 'completed';
      else if (idx === curIdx) st = currentState.status || 'in_progress';
      const icon = st === 'completed' ? '✓' : st === 'blocked' ? '!' : st === 'rejected' ? '↩' : idx + 1;
      return `
        <div class="cp-step is-${escapeHtml(st)}" data-stage="${escapeHtml(s.id)}">
          <div class="cp-step-num">${icon}</div>
          <div class="cp-step-label">${escapeHtml(s.shortLabel)}</div>
          <div class="cp-step-sub">${escapeHtml(s.moduleRef)}</div>
        </div>`;
    }).join('');

    const gateListHtml = gate
      ? gate.checks.map((chk) => `
          <div class="cp-gate-item ${chk.ok ? 'is-ok' : 'is-fail'}">
            <div>
              <div style="font-weight:600;color:#e2e8f0;">${escapeHtml(chk.label)}</div>
              <div style="font-size:11px;color:#94a3b8;">${escapeHtml(chk.reason)}</div>
            </div>
            <span class="cp-gate-tag ${chk.ok ? 'ok' : 'fail'}">${chk.ok ? '通过' : '阻断'}</span>
          </div>`).join('')
      : '<div class="cp-gate-item is-ok"><div>全部 8 个阶段已完成交付门禁检查。</div><span class="cp-gate-tag ok">完成</span></div>';

    const bannerMessages = [];
    if (lastErrorBanner) bannerMessages.push(lastErrorBanner);
    if (Array.isArray(currentState.blockers) && currentState.blockers.length > 0) {
      currentState.blockers.forEach((b) => {
        if (!bannerMessages.includes(b)) bannerMessages.push(b);
      });
    }

    const bannerHtml = bannerMessages.length > 0
      ? `<div class="cp-blocker-banner" id="cpBlockerBanner"><strong>阻断 / 提示：</strong>${escapeHtml(bannerMessages.join('；'))}</div>`
      : '';

    const auditHtml = auditItems.map((a) => `
      <div class="cp-audit-item is-${escapeHtml(a.action)}">
        <div class="cp-audit-head">
          <span>${escapeHtml(ACTION_LABELS[a.action] || a.action)}：${escapeHtml(a.from || 'START')} → ${escapeHtml(a.to || '-')}</span>
          <span class="cp-audit-meta">${escapeHtml(formatTime(a.at))} · ${escapeHtml(a.actor || 'system')}</span>
        </div>
        <div class="cp-audit-reason">${escapeHtml(a.reason || '')}</div>
        <div class="cp-audit-meta">门禁摘要：${escapeHtml(a.gateSummary || '-')}</div>
      </div>`).join('');

    body.innerHTML = `
      <div class="cp-summary-bar">
        <div class="cp-summary-left">
          <div class="cp-summary-title">
            <span>${escapeHtml(currentState.chapterTitle || '第 1 集')} · 当前：${escapeHtml(curDef?.label || currentState.stage)}</span>
            <span class="cp-status-pill cp-status-${escapeHtml(currentState.status)}" id="cpStatusBadge">${escapeHtml(STATUS_LABELS[currentState.status] || currentState.status)}</span>
          </div>
          <div class="cp-summary-meta">
            <span>${escapeHtml(curDef?.desc || '')}</span>
          </div>
        </div>
        <div class="cp-badges">
          <span class="cp-pill cp-pill-gemini" title="P1 固定生图引擎">生图: Gemini</span>
          <span class="cp-pill cp-pill-flow" title="P1 固定视频引擎">视频: Flow</span>
          <span class="cp-pill ${backendOnline ? 'cp-pill-online' : 'cp-pill-offline'}" id="cpModeBadge">${backendOnline ? '后端已同步' : 'localStorage 离线演示'}</span>
        </div>
      </div>

      <div class="cp-progress-wrap">
        <div class="cp-progress-head">
          <span>8 阶段章节制作进度（${curIdx + 1} / ${STAGES.length}）</span>
          <strong id="cpProgressPct">${pct}%</strong>
        </div>
        <div class="cp-progress-track">
          <div class="cp-progress-fill" style="width:${pct}%"></div>
        </div>
      </div>

      <div class="cp-stepper" id="cpStepper">${stepperHtml}</div>

      ${bannerHtml}

      <div class="cp-actions">
        <button class="btn btn-primary" id="btnCpAdvance" type="button" ${currentState.stage === 'exported' && currentState.status === 'completed' ? 'disabled' : ''}>推进下一阶段${nextDef ? `（→ ${escapeHtml(nextDef.shortLabel)}）` : ''}</button>
        <button class="btn cp-btn-danger" id="btnCpBlock" type="button">模拟阻断</button>
        <button class="btn cp-btn-warn" id="btnCpRollback" type="button" ${curIdx <= 0 ? 'disabled' : ''}>打回上一阶段</button>
        <button class="btn cp-btn-ok" id="btnCpUnblock" type="button" ${currentState.status !== 'blocked' && currentState.status !== 'paused' ? 'disabled' : ''}>解除阻断</button>
        <button class="btn" id="btnCpReset" type="button">重置演示</button>
      </div>

      <div class="cp-grid">
        <div class="cp-card">
          <div class="cp-card-title">
            <span>前置门禁检查清单${nextDef ? `（进入 ${escapeHtml(nextDef.label)}）` : ''}</span>
            <span class="cp-audit-meta">${escapeHtml(gate ? gate.gateSummary : '已完成')}</span>
          </div>
          <div class="cp-gate-list" id="cpGateList">${gateListHtml}</div>
          <div class="cp-sim-toggles">
            <label class="cp-sim-label"><input type="checkbox" data-sim="turnaroundPending" ${Number(ctx.turnaroundPending || 0) > 0 ? 'checked' : ''} /> 模拟 P3 四视图未完成</label>
            <label class="cp-sim-label"><input type="checkbox" data-sim="missingVoiceShots" ${Number(ctx.missingVoiceShots || 0) > 0 ? 'checked' : ''} /> 模拟 P2 缺配音镜头</label>
            <label class="cp-sim-label"><input type="checkbox" data-sim="blockingQcIssues" ${Number(ctx.blockingQcIssues || 0) > 0 ? 'checked' : ''} /> 模拟阻断级 QC 问题</label>
            <label class="cp-sim-label"><input type="checkbox" data-sim="selfReviewBlocked" ${ctx.selfReviewBlocked ? 'checked' : ''} /> 模拟防自审拦截</label>
          </div>
        </div>

        <div class="cp-card">
          <div class="cp-card-title">
            <span>状态迁移审计时间线</span>
            <span class="cp-audit-meta">共 ${auditItems.length} 条记录</span>
          </div>
          <div class="cp-timeline" id="cpAuditTimeline">${auditHtml}</div>
        </div>
      </div>
    `;

    body.querySelector('#btnCpAdvance')?.addEventListener('click', performTransition);
    body.querySelector('#btnCpBlock')?.addEventListener('click', performBlock);
    body.querySelector('#btnCpRollback')?.addEventListener('click', performRollback);
    body.querySelector('#btnCpUnblock')?.addEventListener('click', performUnblock);
    body.querySelector('#btnCpReset')?.addEventListener('click', performReset);

    body.querySelectorAll('input[data-sim]').forEach((el) => {
      el.addEventListener('change', () => {
        const key = el.getAttribute('data-sim');
        if (!currentState.gateContext) currentState.gateContext = { ...DEFAULT_GATE_CONTEXT };
        if (key === 'selfReviewBlocked') {
          currentState.gateContext.selfReviewBlocked = el.checked;
        } else {
          currentState.gateContext[key] = el.checked ? 1 : 0;
          if (key === 'turnaroundPending') {
            currentState.gateContext.turnaroundVerified = !el.checked;
          }
        }
        saveLocalState(currentState);
        render();
      });
    });
  }

  function openModal() {
    const modal = document.getElementById('chapterPipelineModal');
    if (!modal) return;
    modal.classList.add('open');
    loadPipelineState();
  }

  function closeModal() {
    const modal = document.getElementById('chapterPipelineModal');
    if (modal) modal.classList.remove('open');
  }

  function bindEvents() {
    document.getElementById('btnChapterPipeline')?.addEventListener('click', openModal);
    document.getElementById('btnCloseChapterPipeline')?.addEventListener('click', closeModal);
    document.getElementById('chapterPipelineModal')?.addEventListener('click', (e) => {
      if (e.target && e.target.id === 'chapterPipelineModal') closeModal();
    });
  }

  window.ReelNodeChapterPipeline = {
    open: openModal,
    close: closeModal,
    advance: performTransition,
    block: performBlock,
    unblock: performUnblock,
    rollback: performRollback,
    reset: performReset,
    getState: () => currentState,
    STAGES,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindEvents);
  } else {
    bindEvents();
  }
})();
