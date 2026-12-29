/* ReelNode Round 18: Collapsible Studio Inspector Panel (R13-R17) */
(function initRound18Standalone() {
  const esc = typeof window !== 'undefined' && typeof window.escapeHtml === 'function'
    ? window.escapeHtml
    : (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const notify = typeof window !== 'undefined' && typeof window.toast === 'function'
    ? window.toast
    : (msg) => { if (typeof console !== 'undefined') console.log('[ReelNode]', msg); };

  // === Round 18: Wire Round 13-17 Backend APIs with Graceful Offline Demo Fallback ===
  (function initRound18Studio() {
    const LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.');
    const drawer = document.getElementById('r18StudioDrawer');
    const bodyEl = document.getElementById('r18StudioBody');
    const modePill = document.getElementById('r18ModePill');
    const toggleBtn = document.getElementById('btnToggleStudioR18');
    const closeBtn = document.getElementById('r18BtnClose');
    const refreshBtn = document.getElementById('r18BtnRefresh');
    const tabBtns = Array.from(document.querySelectorAll('[data-r18-tab]'));
    if (!drawer || !bodyEl) return;

    const r18 = {
      activeTab: 'consistency',
      projectId: 'default',
      offlineMode: true,
      lastError: null,
      passports: {
        characters: {
          hero_lin: {
            id: 'hero_lin',
            faceShape: 'oval',
            hair: 'short black bob',
            eyes: 'dark amber',
            wardrobe: 'silver trench coat',
            locked: true,
            masterAnchorRef: 'anchors/hero_lin.png',
          },
        },
        scenes: {
          neon_store: {
            id: 'neon_store',
            location: 'rainy convenience store doorway',
            lighting: 'cyan & magenta neon reflections',
            timeOfDay: 'night',
            locked: true,
            masterAnchorRef: 'anchors/neon_store.png',
          },
        },
      },
      compiledPreview: {
        prompt: 'LOCKED_ANCHOR: hero_lin, neon_store | ACTION: turns under clear umbrella | ASPECT: 9:16 | (no subtitles)',
        slots: ['@Image1 -> hero_lin (master)', '@Image2 -> neon_store (master)'],
      },
      lastFrameInfo: { outputPath: '', status: 'idle' },
      relayConfirmedBy: 'user',
      relayCandidates: [],
      relayError: '',
      relayVideoPath: '',
      qaResult: { verdict: 'PASS', reworkFeedback: '', checkedAgainst: 'master_anchor' },
      production: {
        aspectRatioLock: '9:16',
        staleShots: [{ shotId: 'shot_02', reason: 'character_passport_updated', status: 'STALE' }],
        inFlightRecovery: { resumePoll: [], unconfirmed: [] },
        drafts: [
          { shotId: 'shot_01', draftId: 'draft_v1', status: 'draft', aspectRatio: '9:16', mediaPath: 'drafts/shot1_v1.png' },
        ],
      },
      assets: {
        revision: 1,
        items: [
          { id: 'ast_hero_anchor', kind: 'image', label: 'Hero Lin Master Anchor', protected: true, refCount: 3 },
          { id: 'ast_neon_bg', kind: 'image', label: 'Neon Store 9-Grid', protected: true, refCount: 2 },
        ],
      },
      exportResult: { outputDir: 'exports/ep01_scene_ordered', srt: 'captions.srt', vtt: 'captions.vtt' },
      renderState: { outputName: 'ep01_final', aspectRatio: '9:16', subtitleMode: 'soft', dialogueStemPath: '', dialogueVolume: 1.0, ambienceStemPath: '', ambienceVolume: 0.7, bgmPath: '', bgmVolume: 0.35, result: { status: 'ready_demo', relativePath: 'exports/ep01_final.mp4' } },
      orchestrator: {
        brief: { status: 'approved', maxImages: 24, maxVideos: 8, allowedModels: ['nano-banana-3-web', 'omni-flow-web'] },
        usage: { images: 3, videos: 1 },
      },
      timelineWindows: [
        { windowIndex: 0, startSec: 0, endSec: 6, durationSec: 6, carryLastFrame: false, actions: ['opens door'] },
        { windowIndex: 1, startSec: 6, endSec: 12, durationSec: 6, carryLastFrame: true, actions: ['turns toward rain'] },
      ],
      threePass: {
        pass1_beats: { shotId: 'shot_01', durationSec: 6, actions: ['opens door'] },
        pass2_simpleAnchor: 'hero_lin, silver trench coat, rainy convenience store doorway, clean reference framing',
        pass3_modelPolish: 'LOCKED_ANCHOR: hero_lin, neon_store | ACTION: opens door | ASPECT: 9:16 | (no subtitles)',
      },
      timelineBuild: { checksum: 'demo-sha256-offline', path: 'projects/default/timeline.json' },
      toolchain: { ready: false, ffmpeg: { available: false }, ffprobe: { available: false }, hints: ['离线演示模式：连接本地后端以检测真实 ffmpeg/ffprobe'] },
    };

    function getProjectId() {
      if (typeof window !== 'undefined' && typeof window.getCurrentProjectId === 'function') {
        return window.getCurrentProjectId();
      }
      const fromState = (typeof state === 'object' && state && state.projectId) ? String(state.projectId).trim() : '';
      return fromState || r18.projectId || 'default';
    }

    function getApiBase() {
      const fn = (typeof window !== 'undefined' && typeof window.getSafeLocalBackendBase === 'function')
        ? window.getSafeLocalBackendBase
        : (typeof getSafeLocalBackendBase === 'function' ? getSafeLocalBackendBase : null);
      if (fn) return fn({ silent: false });
      const isLoop = (raw) => {
        try {
          const u = new URL(String(raw || '').trim());
          return (u.protocol === 'http:' || u.protocol === 'https:')
            && [LOOPBACK_IPV4, 'localhost', '::1', '[::1]'].includes(u.hostname.toLowerCase());
        } catch { return false; }
      };
      const sseInput = document.getElementById('sseBackendUrl');
      const raw = (sseInput && sseInput.value.trim()) || '';
      if (raw) {
        if (!isLoop(raw)) {
          notify(`⚠ 已拒绝非本机 loopback 后端地址（仅允许 localhost / ${LOOPBACK_IPV4} / ::1）`);
          return '';
        }
        return raw.replace(/\/+$/, '');
      }
      if (window.location && /^https?:/.test(window.location.protocol)) {
        const origin = String(window.location.origin || '').replace(/\/+$/, '');
        if (origin && isLoop(origin)) return origin;
        if (origin) {
          notify(`⚠ 已拒绝非本机 loopback 后端地址（仅允许 localhost / ${LOOPBACK_IPV4} / ::1）`);
          return '';
        }
      }
      return `http://${LOOPBACK_IPV4}:8787`;
    }

    function setModePill(isLive, note) {
      r18.offlineMode = !isLive;
      r18.lastError = note || null;
      if (!modePill) return;
      modePill.textContent = isLive ? '实时已连接' : '离线演示';
      modePill.classList.toggle('live', Boolean(isLive));
    }

    async function r18Fetch(apiPath, opts = {}) {
      const base = getApiBase();
      if (!base) {
        const errMsg = '已拒绝非本机 loopback 后端地址';
        setModePill(false, errMsg);
        return { ok: false, live: false, error: `NON_LOOPBACK_BACKEND_REJECTED: ${errMsg}` };
      }
      const url = `${base}${apiPath}`;
      try {
        const res = await fetch(url, {
          method: opts.method || 'GET',
          headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
          body: opts.body ? JSON.stringify(opts.body) : undefined,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        setModePill(true, null);
        return { ok: true, live: true, data };
      } catch (err) {
        setModePill(false, err && err.message ? err.message : 'offline');
        return { ok: false, live: false, error: err && err.message ? err.message : 'offline' };
      }
    }

    async function refreshAllLive() {
      const pid = encodeURIComponent(getProjectId());
      const [pRes, gRes, aRes, oRes, tcRes] = await Promise.all([
        r18Fetch(`/api/consistency/passports?projectId=${pid}`),
        r18Fetch(`/api/production/state?projectId=${pid}`),
        r18Fetch(`/api/assets?projectId=${pid}`),
        r18Fetch(`/api/orchestrator/state?projectId=${pid}`),
        r18Fetch('/api/timeline/toolchain'),
      ]);
      if (pRes.ok) {
        r18.passports.characters = pRes.data.characters || {};
        r18.passports.scenes = pRes.data.scenes || {};
      }
      if (gRes.ok && gRes.data) {
        r18.production.aspectRatioLock = gRes.data.lockedAspectRatio || gRes.data.aspectRatioLock || '未锁定';
        r18.production.staleShots = Object.values(gRes.data.shots || {}).filter((s) => s && s.status === 'STALE');
        const allDrafts = [];
        if (gRes.data.drafts && typeof gRes.data.drafts === 'object') {
          Object.entries(gRes.data.drafts).forEach(([shotId, list]) => {
            (Array.isArray(list) ? list : []).forEach((d) => allDrafts.push({ shotId, ...d }));
          });
        } else {
          Object.entries(gRes.data.shots || {}).forEach(([shotId, shot]) => {
            (Array.isArray(shot && shot.drafts) ? shot.drafts : []).forEach((d) => allDrafts.push({ shotId, ...d }));
          });
        }
        r18.production.drafts = allDrafts;
      }
      if (aRes.ok && aRes.data) {
        r18.assets.revision = aRes.data.revision || 0;
        r18.assets.items = aRes.data.assets || [];
      }
      if (oRes.ok && oRes.data) {
        r18.orchestrator.brief = oRes.data.brief || null;
        r18.orchestrator.usage = oRes.data.usage || { images: 0, videos: 0 };
      }
      if (tcRes.ok && tcRes.data) {
        r18.toolchain = tcRes.data;
      }
      renderTab();
    }

    function resolveSelectedVideoMeta() {
      const selNode = (typeof state === 'object' && state && Array.isArray(state.nodes))
        ? state.nodes.find((n) => n && n.type === 'video' && (typeof selectedIds !== 'undefined' && selectedIds && typeof selectedIds.has === 'function' ? selectedIds.has(n.id) : false))
          || state.nodes.find((n) => n && n.type === 'video' && n.data && (n.data.videoRelPath || n.data.mediaPath || n.data.filename))
        : null;
      const d = (selNode && selNode.data) || {};
      const videoRelPath = String(
        r18.relayVideoPath
        || d.videoRelPath
        || d.mediaPath
        || d.outputRelPath
        || d.filename
        || (d.takes && Array.isArray(d.takes) && d.takes.length ? (d.takes.find((t) => t && t.id === d.activeTakeId) || d.takes[d.takes.length - 1]).filename : '')
        || ''
      ).trim();
      return {
        nodeId: selNode ? String(selNode.id) : '',
        videoRelPath,
        sourceSegmentId: String(d.segmentId || d.shotId || (selNode && selNode.id) || ''),
        sceneId: String(d.sceneId || ''),
        shotSize: String(d.shotSize || ''),
        aspectRatio: String(d.aspectRatio || r18.production.aspectRatioLock || '9:16'),
      };
    }

    function renderConsistency() {
      const chars = Object.values(r18.passports.characters || {});
      const scenes = Object.values(r18.passports.scenes || {});
      const slotsText = (r18.compiledPreview.slots || []).map((s) => esc(s)).join('\n');
      const vidMeta = resolveSelectedVideoMeta();
      const relayListHtml = (r18.relayCandidates || []).length
        ? r18.relayCandidates.map((entry) => {
          const inner = (entry && entry.candidate && typeof entry.candidate === 'object') ? entry.candidate : (entry || {});
          const cid = String((entry && (entry.candidateId || entry.id)) || inner.candidateId || inner.id || '');
          const statusStr = String(inner.status || (entry && entry.status) || '');
          const isActive = Boolean(inner.active || (entry && entry.active) || statusStr === 'relayed' || statusStr === 'confirmed' || statusStr === 'active');
          const fromSeg = inner.fromSegmentId || (entry && entry.fromSegmentId) || '';
          const toSeg = inner.toSegmentId || inner.nextNodeId || (entry && (entry.toSegmentId || entry.nextNodeId)) || '';
          return `<div class="r18-row" data-relay-candidate="${esc(cid)}" style="justify-content:space-between;gap:6px;padding:4px 0;border-top:1px solid rgba(148,163,184,0.12);">
            <span style="font-size:10.5px;"><code>${esc(cid)}</code> · ${esc(fromSeg)} → ${esc(toSeg)} · ${esc(statusStr || (isActive ? 'relayed' : 'candidate'))}</span>
            ${isActive
              ? '<span class="r18-badge locked">已确认</span>'
              : `<button class="btn btn-sm btn-primary" data-r18-confirm-relay="${esc(cid)}" type="button">用户确认接力</button>`}
          </div>`;
        }).join('')
        : '<div class="r18-muted">暂无尾帧接力候选（提取尾帧或点击「刷新候选」拉取）</div>';
      return `
        <div class="r18-card">
          <h4>角色与场景护照 <span class="r18-badge locked">LOCKED · ${chars.length}角色 / ${scenes.length}场景</span></h4>
          <div class="r18-row">
            <input class="r18-input" id="r18CharId" value="hero_lin" placeholder="角色ID" />
            <input class="r18-input" id="r18CharWardrobe" value="silver trench coat" placeholder="服装锁定" />
            <button class="btn btn-sm btn-primary" id="r18SavePassport" type="button">保存护照</button>
          </div>
          <pre class="r18-pre">${esc(JSON.stringify({ characters: chars.map((c) => ({ id: c.id, hair: c.hair, wardrobe: c.wardrobe, locked: c.locked })), scenes: scenes.map((s) => ({ id: s.id, location: s.location, lighting: s.lighting })) }, null, 2))}</pre>
        </div>
        <div class="r18-card">
          <h4>SCAM 提示词与参考槽位 (@Image1..@Image5)</h4>
          <div class="r18-row">
            <input class="r18-input" id="r18RelayVideoPath" value="${esc(vidMeta.videoRelPath)}" placeholder="真实视频相对路径（来自当前选中视频节点）" />
          </div>
          <div class="r18-row" style="margin-top:4px;">
            <button class="btn btn-sm" id="r18CompileShot" type="button">编译镜头</button>
            <button class="btn btn-sm" id="r18ExtractFrame" type="button">提取尾帧</button>
            <button class="btn btn-sm" id="r18RunQa" type="button">连贯性 QA</button>
          </div>
          <pre class="r18-pre">${esc(r18.compiledPreview.prompt || '')}</pre>
          <pre class="r18-pre">${slotsText || '暂无参考槽位'}</pre>
          <div class="r18-muted">尾帧状态：${esc(r18.lastFrameInfo.outputPath || '未提取')} (${esc(r18.lastFrameInfo.status || '')})</div>
          <div class="r18-muted">QA 判定：<span class="r18-badge ${r18.qaResult.verdict === 'PASS' ? 'locked' : 'stale'}">${esc(r18.qaResult.verdict || 'PENDING')}</span> ${esc(r18.qaResult.reworkFeedback || '')}</div>
        </div>
        <div class="r18-card">
          <h4>跨段尾帧接力候选（需用户本人确认）</h4>
          <div class="r18-row">
            <input class="r18-input" id="r18RelayConfirmedBy" value="${esc(r18.relayConfirmedBy || 'user')}" placeholder="确认人（必填）" />
            <button class="btn btn-sm" id="r18LoadRelayCandidates" type="button">刷新候选</button>
          </div>
          ${r18.relayError ? `<div class="r18-muted" style="color:#fda4af;">${esc(r18.relayError)}</div>` : ''}
          ${relayListHtml}
        </div>
      `;
    }

    function renderGuards() {
      const staleHtml = (r18.production.staleShots || []).length
        ? r18.production.staleShots.map((s) => `<div class="r18-row"><span class="r18-badge stale">STALE</span><span>${esc(s.shotId || s.id || '')}</span><span class="r18-muted">${esc(s.staleReason || s.reason || 'upstream_updated')}</span></div>`).join('')
        : '<div class="r18-muted">暂无 STALE 镜头</div>';
      const draftHtml = (r18.production.drafts || []).length
        ? r18.production.drafts.map((d) => `<div class="r18-row" style="justify-content:space-between;"><span>${esc(d.shotId)} · ${esc(d.draftId)} (${esc(d.status || 'draft')})</span><button class="btn btn-sm" data-r18-keep="${esc(d.shotId)}::${esc(d.draftId)}" type="button">保留 Keep</button></div>`).join('')
        : '<div class="r18-muted">暂无草稿记录</div>';
      return `
        <div class="r18-card">
          <h4>画幅锁定与任务恢复 <span class="r18-badge locked">比例: ${esc(r18.production.aspectRatioLock || '未锁定')}</span></h4>
          <div class="r18-row">
            <button class="btn btn-sm btn-primary" id="r18RecoverBtn" type="button">恢复在途任务</button>
          </div>
          <pre class="r18-pre">${esc(JSON.stringify(r18.production.inFlightRecovery || {}, null, 2))}</pre>
        </div>
        <div class="r18-card">
          <h4>上游变更级联 (STALE 提醒)</h4>
          ${staleHtml}
        </div>
        <div class="r18-card">
          <h4>Drafts → Keep 审核历史（不覆盖原稿）</h4>
          ${draftHtml}
        </div>
      `;
    }

    function renderAssets() {
      const listHtml = (r18.assets.items || []).length
        ? r18.assets.items.map((a) => `<div class="r18-row" style="justify-content:space-between;"><span>${esc(a.label || a.id)} <span class="r18-muted">[${esc(a.kind || 'file')}]</span></span><span>${a.protected ? '<span class="r18-badge protected">protected</span>' : ''} <span class="r18-muted">refs:${Number(a.refCount || 0)}</span></span></div>`).join('')
        : '<div class="r18-muted">资产池为空</div>';
      return `
        <div class="r18-card">
          <h4>项目共享资产池 <span class="r18-badge protected">rev-${Number(r18.assets.revision || 0)}</span></h4>
          ${listHtml}
        </div>
        <div class="r18-card">
          <h4>一键导出分场剪辑包</h4>
          <div class="r18-row">
            <input class="r18-input" id="r18ExportName" value="ep01_scene_ordered" placeholder="导出包名" />
            <button class="btn btn-sm btn-primary" id="r18ExportBtn" type="button">导出剪辑包</button>
          </div>
          <pre class="r18-pre">${esc(JSON.stringify(r18.exportResult || {}, null, 2))}</pre>
        </div>
        <div class="r18-card">
          <h4>一键 FFmpeg MP4 成片拼接 (R19)</h4>
          <div class="r18-row">
            <input class="r18-input" id="r18RenderName" value="${esc(r18.renderState.outputName)}" placeholder="成片文件名" />
            <select class="r18-input" id="r18RenderRatio" style="max-width:86px;">
              ${['9:16', '16:9', '1:1', '3:4'].map((r) => `<option value="${esc(r)}"${r18.renderState.aspectRatio === r ? ' selected' : ''}>${esc(r)}</option>`).join('')}
            </select>
            <select class="r18-input" id="r18RenderSubMode" style="max-width:86px;">
              ${['soft', 'burn'].map((m) => `<option value="${esc(m)}"${r18.renderState.subtitleMode === m ? ' selected' : ''}>${esc(m)}</option>`).join('')}
            </select>
          </div>
          <div class="r18-row" style="margin-top:6px;">
            <input class="r18-input" id="r18DialogueStemPath" value="${esc(r18.renderState.dialogueStemPath || '')}" placeholder="对白干声路径 (可选，如 audio/dialogue.wav)" />
            <input class="r18-input" id="r18DialogueVolume" type="number" min="0" max="2" step="0.05" value="${esc(String(r18.renderState.dialogueVolume ?? 1.0))}" style="max-width:74px;" title="Dialogue Volume (0-2)" />
          </div>
          <div class="r18-row" style="margin-top:6px;">
            <input class="r18-input" id="r18AmbienceStemPath" value="${esc(r18.renderState.ambienceStemPath || '')}" placeholder="环境底噪路径 (可选，如 audio/ambience.wav)" />
            <input class="r18-input" id="r18AmbienceVolume" type="number" min="0" max="2" step="0.05" value="${esc(String(r18.renderState.ambienceVolume ?? 0.7))}" style="max-width:74px;" title="Ambience Volume (0-2)" />
          </div>
          <div class="r18-row" style="margin-top:6px;">
            <input class="r18-input" id="r18BgmPath" value="${esc(r18.renderState.bgmPath || '')}" placeholder="BGM 路径 (可选，如 audio/bgm.wav)" />
            <input class="r18-input" id="r18BgmVolume" type="number" min="0" max="2" step="0.05" value="${esc(String(r18.renderState.bgmVolume ?? 0.35))}" style="max-width:74px;" title="BGM Volume (0-2)" />
          </div>
          <div class="r18-row" style="margin-top:6px;">
            <button class="btn btn-sm" id="r18RenderPlanBtn" type="button">预览拼接计划</button>
            <button class="btn btn-sm btn-primary" id="r18RenderMp4Btn" type="button">一键渲染 MP4</button>
          </div>
          <pre class="r18-pre">${esc(JSON.stringify(r18.renderState.result || {}, null, 2))}</pre>
        </div>
      `;
    }

    function renderDirector() {
      const brief = r18.orchestrator.brief;
      const tc = r18.toolchain || {};
      return `
        <div class="r18-card">
          <h4>导演 Brief 审批门槛 <span class="r18-badge ${brief && brief.status === 'approved' ? 'locked' : 'stale'}">${esc(brief ? brief.status : '未审批')}</span></h4>
          <div class="r18-row">
            <input class="r18-input" id="r18MaxImg" type="number" value="${Number(brief ? brief.maxImages : 24)}" placeholder="最大图片数" />
            <input class="r18-input" id="r18MaxVid" type="number" value="${Number(brief ? brief.maxVideos : 8)}" placeholder="最大视频数" />
            <button class="btn btn-sm btn-primary" id="r18ApproveBrief" type="button">批准 Brief</button>
          </div>
          <div class="r18-muted">已用：图 ${Number(r18.orchestrator.usage.images || 0)} · 视频 ${Number(r18.orchestrator.usage.videos || 0)} · 允许模型：${esc(((brief && brief.allowedModels) || []).join(', ') || '全部')}</div>
        </div>
        <div class="r18-card">
          <h4>窗口切片 & 3-Pass 提示词</h4>
          <div class="r18-row">
            <input class="r18-input" id="r18SliceDur" type="number" value="12" placeholder="总秒数" />
            <button class="btn btn-sm" id="r18SliceBtn" type="button">切片预览</button>
            <button class="btn btn-sm" id="r18ThreePassBtn" type="button">3-Pass 编译</button>
          </div>
          <pre class="r18-pre">${esc(JSON.stringify(r18.timelineWindows, null, 2))}</pre>
          <pre class="r18-pre">${esc(r18.threePass.pass3_modelPolish || '')}</pre>
        </div>
        <div class="r18-card">
          <h4>Timeline JSON & 媒体工具链 <span class="r18-badge ${tc.ready ? 'locked' : 'stale'}">${tc.ready ? 'FFmpeg 就绪' : '待检测/离线'}</span></h4>
          <div class="r18-row">
            <button class="btn btn-sm btn-primary" id="r18BuildTlBtn" type="button">构建 timeline.json</button>
          </div>
          <pre class="r18-pre">${esc(JSON.stringify(r18.timelineBuild, null, 2))}</pre>
          <div class="r18-muted">ffmpeg: ${tc.ffmpeg && tc.ffmpeg.available ? 'OK' : 'N/A'} · ffprobe: ${tc.ffprobe && tc.ffprobe.available ? 'OK' : 'N/A'}</div>
        </div>
      `;
    }

    function bindTabActions() {
      const savePassport = document.getElementById('r18SavePassport');
      if (savePassport) {
        savePassport.onclick = async () => {
          const id = (document.getElementById('r18CharId') || {}).value || 'hero_lin';
          const wardrobe = (document.getElementById('r18CharWardrobe') || {}).value || 'silver trench coat';
          const payload = { projectId: getProjectId(), kind: 'character', passport: { id, wardrobe, hair: 'short black bob', masterAnchorRef: `anchors/${id}.png` } };
          const res = await r18Fetch('/api/consistency/passports', { method: 'POST', body: payload });
          if (res.ok) {
            r18.passports.characters[id] = res.data.passport || payload.passport;
            notify(`护照已保存：${id}`);
          } else {
            r18.passports.characters[id] = { ...payload.passport, locked: true };
            notify(`离线演示：已更新本地护照预览 (${id})`);
          }
          renderTab();
        };
      }
      const compileBtn = document.getElementById('r18CompileShot');
      if (compileBtn) {
        compileBtn.onclick = async () => {
          const res = await r18Fetch('/api/consistency/compile', {
            method: 'POST',
            body: { projectId: getProjectId(), characterIds: Object.keys(r18.passports.characters), sceneId: Object.keys(r18.passports.scenes)[0] || '', aspectRatio: '9:16', scam: { action: 'turns under clear umbrella' } },
          });
          if (res.ok) {
            r18.compiledPreview.prompt = res.data.prompt || JSON.stringify(res.data);
          } else {
            r18.compiledPreview.prompt = 'LOCKED_ANCHOR: hero_lin, neon_store | ACTION: turns under clear umbrella | ASPECT: 9:16 | (no subtitles) [离线演示]';
          }
          renderTab();
        };
      }
      const relayPathInp = document.getElementById('r18RelayVideoPath');
      if (relayPathInp) {
        relayPathInp.addEventListener('input', () => {
          r18.relayVideoPath = relayPathInp.value.trim();
        });
      }
      const confirmedByInp = document.getElementById('r18RelayConfirmedBy');
      if (confirmedByInp) {
        confirmedByInp.addEventListener('input', () => {
          r18.relayConfirmedBy = confirmedByInp.value.trim();
        });
      }
      const extractBtn = document.getElementById('r18ExtractFrame');
      if (extractBtn) {
        extractBtn.onclick = async () => {
          const inpVal = (document.getElementById('r18RelayVideoPath') || {}).value;
          if (inpVal !== undefined) r18.relayVideoPath = String(inpVal).trim();
          const meta = resolveSelectedVideoMeta();
          if (!meta.videoRelPath) {
            r18.lastFrameInfo = { outputPath: '', status: 'missing_video_path' };
            notify('⚠ 请先选中含真实视频路径的视频节点，或填写视频相对路径');
            renderTab();
            return;
          }
          const payload = {
            projectId: getProjectId(),
            videoRelPath: meta.videoRelPath,
            sourceSegmentId: meta.sourceSegmentId || undefined,
            sceneId: meta.sceneId || undefined,
            shotSize: meta.shotSize || undefined,
            aspectRatio: meta.aspectRatio || undefined,
            nextNodeId: meta.nodeId || undefined,
            persistCandidate: true,
          };
          const res = await r18Fetch('/api/media/extract-last-frame', { method: 'POST', body: payload });
          if (res.ok) {
            r18.lastFrameInfo = { outputPath: res.data.outputRelPath || res.data.frameRelPath || '', status: 'extracted' };
            const newCand = res.data.relayCandidate || res.data.candidate || null;
            if (newCand) {
              const newInner = (newCand.candidate && typeof newCand.candidate === 'object') ? newCand.candidate : newCand;
              const newCid = String(newCand.candidateId || newCand.id || newInner.candidateId || newInner.id || '');
              r18.relayCandidates = [
                newCand,
                ...r18.relayCandidates.filter((c) => {
                  const ci = (c && c.candidate && typeof c.candidate === 'object') ? c.candidate : (c || {});
                  const cid = String((c && (c.candidateId || c.id)) || ci.candidateId || ci.id || '');
                  return !newCid || cid !== newCid;
                }),
              ];
            }
            notify('已提取尾帧并写入待确认候选');
          } else {
            r18.lastFrameInfo = { outputPath: '', status: `error:${res.error || 'failed'}` };
            notify(`⚠ 提取尾帧失败：${res.error || '后端不可达'}`);
          }
          renderTab();
        };
      }
      const loadRelayBtn = document.getElementById('r18LoadRelayCandidates');
      if (loadRelayBtn) {
        loadRelayBtn.onclick = async () => {
          const pid = encodeURIComponent(getProjectId());
          const res = await r18Fetch(`/api/media/relay-tail-frame?projectId=${pid}`, { method: 'GET' });
          if (res.ok && res.data) {
            const list = Array.isArray(res.data.candidates)
              ? res.data.candidates
              : (res.data.candidates && typeof res.data.candidates === 'object' ? Object.values(res.data.candidates) : []);
            r18.relayCandidates = list;
            r18.relayError = '';
            notify(`已加载 ${list.length} 条尾帧接力候选`);
          } else {
            r18.relayError = `加载尾帧候选失败：${res.error || '后端不可达'}`;
          }
          renderTab();
        };
      }
      bodyEl.querySelectorAll('[data-r18-confirm-relay]').forEach((btn) => {
        btn.onclick = async () => {
          const candidateId = String(btn.getAttribute('data-r18-confirm-relay') || '').trim();
          const confirmedBy = String((document.getElementById('r18RelayConfirmedBy') || {}).value || r18.relayConfirmedBy || '').trim();
          if (!confirmedBy) {
            notify('⚠ 请先填写确认人（confirmedBy）再确认尾帧接力');
            return;
          }
          const confirmFn = (typeof window !== 'undefined' && typeof window.confirm === 'function')
            ? window.confirm.bind(window)
            : null;
          if (confirmFn && !confirmFn(`确认以用户身份「${confirmedBy}」激活尾帧接力候选 ${candidateId}？`)) return;
          const res = await r18Fetch('/api/media/relay-tail-frame/confirm', {
            method: 'POST',
            body: {
              projectId: getProjectId(),
              candidateId,
              confirmed: true,
              role: 'user',
              confirmedBy,
            },
          });
          if (res.ok) {
            r18.relayError = '';
            const target = r18.relayCandidates.find((c) => {
              const ci = (c && c.candidate && typeof c.candidate === 'object') ? c.candidate : (c || {});
              return String((c && (c.candidateId || c.id)) || ci.candidateId || ci.id || '') === candidateId;
            });
            if (target) {
              const relayObj = (res.data && res.data.relay && typeof res.data.relay === 'object') ? res.data.relay : null;
              const legacyStatus = (res.data && typeof res.data.status === 'string') ? res.data.status : '';
              const candStatus = (res.data && res.data.candidate && typeof res.data.candidate.status === 'string')
                ? res.data.candidate.status
                : '';
              const updatedStatus = (relayObj && typeof relayObj.status === 'string' && relayObj.status)
                || legacyStatus
                || candStatus
                || 'relayed';
              const updatedActive = (relayObj && typeof relayObj.active === 'boolean') ? relayObj.active : true;
              if (target.candidate && typeof target.candidate === 'object') {
                target.candidate.status = updatedStatus;
                target.candidate.active = updatedActive;
              } else {
                target.status = updatedStatus;
                target.active = updatedActive;
              }
            }
            notify(`已确认尾帧接力候选：${candidateId}`);
          } else {
            r18.relayError = `确认失败：${res.error || '拒绝或后端不可达'}`;
            notify(`⚠ 尾帧确认失败：${res.error || '拒绝或后端不可达'}`);
          }
          renderTab();
        };
      });
      const qaBtn = document.getElementById('r18RunQa');
      if (qaBtn) {
        qaBtn.onclick = async () => {
          const res = await r18Fetch('/api/consistency/qa', {
            method: 'POST',
            body: { projectId: getProjectId(), masterAnchorRef: 'anchors/hero_lin.png', comparedAgainst: 'master_anchor', checks: { faceMatch: true, wardrobeMatch: true, lightingMatch: true, noSubtitles: true } },
          });
          r18.qaResult = res.ok ? res.data : { verdict: 'PASS', reworkFeedback: '离线演示 QA 通过（基于主锚点）' };
          renderTab();
        };
      }
      const recoverBtn = document.getElementById('r18RecoverBtn');
      if (recoverBtn) {
        recoverBtn.onclick = async () => {
          const res = await r18Fetch('/api/production/recover', { method: 'POST', body: { projectId: getProjectId() } });
          r18.production.inFlightRecovery = res.ok ? res.data : { resumePoll: [], unconfirmed: [], note: '离线演示：无挂起任务' };
          renderTab();
        };
      }
      bodyEl.querySelectorAll('[data-r18-keep]').forEach((btn) => {
        btn.onclick = async () => {
          const [shotId, draftId] = String(btn.getAttribute('data-r18-keep') || '').split('::');
          const res = await r18Fetch('/api/production/drafts/keep', { method: 'POST', body: { projectId: getProjectId(), shotId, draftId } });
          const target = r18.production.drafts.find((d) => d.shotId === shotId && d.draftId === draftId);
          if (target) target.status = res.ok ? 'kept' : 'kept_demo';
          notify(res.ok ? `已保留 ${draftId}` : `离线演示：已标记 ${draftId} 为 kept`);
          renderTab();
        };
      });
      const exportBtn = document.getElementById('r18ExportBtn');
      if (exportBtn) {
        exportBtn.onclick = async () => {
          const exportName = (document.getElementById('r18ExportName') || {}).value || 'ep01_scene_ordered';
          const res = await r18Fetch('/api/exports/editing-package', { method: 'POST', body: { projectId: getProjectId(), exportName, items: [], captions: [] } });
          r18.exportResult = res.ok ? res.data : { outputDir: `exports/${exportName}`, srt: 'captions.srt', vtt: 'captions.vtt', mode: 'offline_demo' };
          renderTab();
        };
      }
      const readRenderPayload = () => {
        const outputName = (document.getElementById('r18RenderName') || {}).value || 'ep01_final';
        const aspectRatio = (document.getElementById('r18RenderRatio') || {}).value || '9:16';
        const subtitleMode = (document.getElementById('r18RenderSubMode') || {}).value || 'soft';
        const dialogueStemPath = String((document.getElementById('r18DialogueStemPath') || {}).value || '').trim();
        const dialogueVolume = Number((document.getElementById('r18DialogueVolume') || {}).value ?? 1.0);
        const ambienceStemPath = String((document.getElementById('r18AmbienceStemPath') || {}).value || '').trim();
        const ambienceVolume = Number((document.getElementById('r18AmbienceVolume') || {}).value ?? 0.7);
        const bgmPath = String((document.getElementById('r18BgmPath') || {}).value || '').trim();
        const bgmVolume = Number((document.getElementById('r18BgmVolume') || {}).value ?? 0.35);
        r18.renderState.outputName = outputName;
        r18.renderState.aspectRatio = aspectRatio;
        r18.renderState.subtitleMode = subtitleMode;
        r18.renderState.dialogueStemPath = dialogueStemPath;
        r18.renderState.dialogueVolume = Number.isFinite(dialogueVolume) ? dialogueVolume : 1.0;
        r18.renderState.ambienceStemPath = ambienceStemPath;
        r18.renderState.ambienceVolume = Number.isFinite(ambienceVolume) ? ambienceVolume : 0.7;
        r18.renderState.bgmPath = bgmPath;
        r18.renderState.bgmVolume = Number.isFinite(bgmVolume) ? bgmVolume : 0.35;
        const body = { projectId: getProjectId(), outputName, aspectRatio, subtitleMode };
        if (dialogueStemPath) {
          body.dialogueStemPath = dialogueStemPath;
          body.dialogueVolume = r18.renderState.dialogueVolume;
        }
        if (ambienceStemPath) {
          body.ambienceStemPath = ambienceStemPath;
          body.ambienceVolume = r18.renderState.ambienceVolume;
        }
        if (bgmPath) {
          body.bgmPath = bgmPath;
          body.bgmVolume = r18.renderState.bgmVolume;
        }
        return body;
      };
      const renderPlanBtn = document.getElementById('r18RenderPlanBtn');
      if (renderPlanBtn) {
        renderPlanBtn.onclick = async () => {
          const body = readRenderPayload();
          const res = await r18Fetch('/api/exports/render-plan', {
            method: 'POST',
            body,
          });
          r18.renderState.result = res.ok
            ? res.data
            : { mode: 'offline_demo', endpoint: '/api/exports/render-plan', ...body, note: '离线演示：连接本地后端预览真实 FFmpeg 参数' };
          notify(res.ok ? '已生成 FFmpeg 拼接计划' : '离线演示：已预览渲染参数');
          renderTab();
        };
      }
      const renderMp4Btn = document.getElementById('r18RenderMp4Btn');
      if (renderMp4Btn) {
        renderMp4Btn.onclick = async () => {
          const body = readRenderPayload();
          const res = await r18Fetch('/api/exports/render-mp4', {
            method: 'POST',
            body,
          });
          r18.renderState.result = res.ok
            ? res.data
            : { mode: 'offline_demo', endpoint: '/api/exports/render-mp4', relativePath: `exports/${body.outputName}.mp4`, ...body, note: '离线演示：连接本地后端执行真实 FFmpeg 渲染' };
          notify(res.ok ? `已渲染 ${body.outputName}.mp4` : `离线演示：模拟渲染 ${body.outputName}.mp4`);
          renderTab();
        };
      }
      const approveBtn = document.getElementById('r18ApproveBrief');
      if (approveBtn) {
        approveBtn.onclick = async () => {
          const maxImages = Number((document.getElementById('r18MaxImg') || {}).value || 24);
          const maxVideos = Number((document.getElementById('r18MaxVid') || {}).value || 8);
          const res = await r18Fetch('/api/orchestrator/brief', {
            method: 'POST',
            body: { projectId: getProjectId(), maxImages, maxVideos, allowedModels: ['nano-banana-3-web', 'omni-flow-web'] },
          });
          r18.orchestrator.brief = res.ok ? res.data.brief : { status: 'approved', maxImages, maxVideos, allowedModels: ['nano-banana-3-web', 'omni-flow-web'] };
          renderTab();
        };
      }
      const sliceBtn = document.getElementById('r18SliceBtn');
      if (sliceBtn) {
        sliceBtn.onclick = async () => {
          const totalDurationSec = Number((document.getElementById('r18SliceDur') || {}).value || 12);
          const res = await r18Fetch('/api/timeline/slice-windows', {
            method: 'POST',
            body: { shotSpec: { totalDurationSec, actions: ['beat 1', 'beat 2', 'beat 3'] }, modelLimits: { minSec: 4, maxSec: 6 } },
          });
          if (res.ok && res.data.windows) r18.timelineWindows = res.data.windows;
          renderTab();
        };
      }
      const tpBtn = document.getElementById('r18ThreePassBtn');
      if (tpBtn) {
        tpBtn.onclick = async () => {
          const res = await r18Fetch('/api/timeline/three-pass-prompt', {
            method: 'POST',
            body: { characterAnchor: 'hero_lin, silver trench coat', sceneAnchor: 'rainy convenience store', actions: ['opens door'], aspectRatio: '9:16' },
          });
          if (res.ok) r18.threePass = res.data;
          renderTab();
        };
      }
      const buildBtn = document.getElementById('r18BuildTlBtn');
      if (buildBtn) {
        buildBtn.onclick = async () => {
          const res = await r18Fetch('/api/timeline/build', {
            method: 'POST',
            body: { projectId: getProjectId(), fps: 24, aspectRatio: '9:16', videoClips: [{ id: 'c1', startSec: 0, endSec: 4 }] },
          });
          r18.timelineBuild = res.ok ? { checksum: res.data.checksum, path: res.data.path } : { checksum: 'demo-sha256-offline', path: 'projects/default/timeline.json' };
          renderTab();
        };
      }
    }

    function renderTab() {
      tabBtns.forEach((b) => b.classList.toggle('active', b.getAttribute('data-r18-tab') === r18.activeTab));
      if (r18.activeTab === 'consistency') bodyEl.innerHTML = renderConsistency();
      else if (r18.activeTab === 'guards') bodyEl.innerHTML = renderGuards();
      else if (r18.activeTab === 'assets') bodyEl.innerHTML = renderAssets();
      else bodyEl.innerHTML = renderDirector();
      bindTabActions();
    }

    tabBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        r18.activeTab = btn.getAttribute('data-r18-tab') || 'consistency';
        renderTab();
      });
    });

    if (toggleBtn) {
      toggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const isHidden = drawer.classList.toggle('hidden');
        if (!isHidden) {
          renderTab();
          refreshAllLive();
        }
      });
    }
    if (closeBtn) closeBtn.addEventListener('click', () => drawer.classList.add('hidden'));
    if (refreshBtn) refreshBtn.addEventListener('click', () => refreshAllLive());
  })();
})();
