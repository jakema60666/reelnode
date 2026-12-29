/**
 * ReelNode Q1: Multi-Track Timeline Editor Frontend Controller (Zero-dependency IIFE).
 *
 * Works both with ReelNode HTTP API (/api/timeline/*) and offline (file://)
 * using localStorage fallback so standalone reelnode-mvp.html runs seamlessly.
 */
(function initReelNodeTimelineEditor() {
  'use strict';

  const STORAGE_KEY = 'reelnode_q1_timeline_state_v1';
  const MIN_ZOOM = 20;
  const MAX_ZOOM = 240;
  const MIN_DUR = 0.1;
  const SNAP_THRESHOLD = 0.2;

  const DEFAULT_DEMO_SHOTS = [
    { id: 'shot_1', title: '镜头 1 · 雨夜街角', durationSec: 4, speaker: '林晚', dialogue: '你终于来了，我等了整整一夜。' },
    { id: 'shot_2', title: '镜头 2 · 霓虹回眸', durationSec: 4, speaker: '陆沉', dialogue: '合同已经签好，现在没有退路。' },
    { id: 'shot_3', title: '镜头 3 · 车窗雨幕', durationSec: 4, speaker: '林晚', dialogue: '那就让这场雨，替我们记住今晚。' },
  ];

  function round3(v) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : 0;
  }

  function clamp(v, min, max) {
    const n = Number(v);
    if (!Number.isFinite(n)) return min;
    return Math.max(min, Math.min(max, n));
  }

  function formatTimecode(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const mins = Math.floor(s / 60);
    const rem = Math.floor(s % 60);
    const cs = Math.round((s - Math.floor(s)) * 100) % 100;
    return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
  }

  function formatSrtTime(sec) {
    const totalMs = Math.max(0, Math.round((Number(sec) || 0) * 1000));
    const h = Math.floor(totalMs / 3600000);
    const m = Math.floor((totalMs % 3600000) / 60000);
    const s = Math.floor((totalMs % 60000) / 1000);
    const ms = totalMs % 1000;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
  }

  function createDefaultState() {
    const clips = [];
    let cursor = 0;
    DEFAULT_DEMO_SHOTS.forEach((shot) => {
      clips.push({
        id: `vid_${shot.id}`,
        trackId: 'track_video_1',
        startSec: cursor,
        durationSec: shot.durationSec,
        sourceInSec: 0,
        sourceOutSec: shot.durationSec,
        label: shot.title,
        sourceRef: `shot:${shot.id}`,
        locked: false,
        muted: false,
      });
      clips.push({
        id: `vox_${shot.id}`,
        trackId: 'track_voice_1',
        startSec: cursor,
        durationSec: round3(Math.max(1.5, shot.durationSec - 0.5)),
        sourceInSec: 0,
        sourceOutSec: round3(Math.max(1.5, shot.durationSec - 0.5)),
        label: `${shot.speaker}: ${shot.dialogue.slice(0, 12)}`,
        sourceRef: `voice:${shot.id}`,
        speaker: shot.speaker,
        locked: false,
        muted: false,
      });
      clips.push({
        id: `sub_${shot.id}`,
        trackId: 'track_sub_1',
        startSec: cursor,
        durationSec: shot.durationSec,
        sourceInSec: 0,
        sourceOutSec: shot.durationSec,
        label: shot.dialogue,
        text: shot.dialogue,
        speaker: shot.speaker,
        sourceRef: `shot:${shot.id}`,
        locked: false,
        muted: false,
      });
      cursor = round3(cursor + shot.durationSec);
    });
    clips.push({
      id: 'bgm_main',
      trackId: 'track_bgm_1',
      startSec: 0,
      durationSec: cursor,
      sourceInSec: 0,
      sourceOutSec: cursor,
      label: '雨夜情绪铺底 (BGM)',
      sourceRef: 'bgm:rain_night',
      locked: false,
      muted: false,
    });
    return {
      schemaVersion: '1.0.0',
      projectId: 'default',
      fps: 24,
      aspectRatio: '9:16',
      playheadSec: 2,
      zoomPxPerSec: 80,
      snapEnabled: true,
      tracks: [
        { id: 'track_video_1', name: 'V1 视频轨', type: 'video', order: 0, muted: false, locked: false },
        { id: 'track_voice_1', name: 'A1 配音轨', type: 'voice', order: 1, muted: false, locked: false },
        { id: 'track_bgm_1', name: 'A2 BGM/SFX 轨', type: 'bgm', order: 2, muted: false, locked: false },
        { id: 'track_sub_1', name: 'S1 字幕轨', type: 'subtitle', order: 3, muted: false, locked: false },
      ],
      clips,
      deletedClips: [],
    };
  }

  function loadLocalState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.tracks) && Array.isArray(parsed.clips)) {
          return parsed;
        }
      }
    } catch {
      // ignore storage errors
    }
    return createDefaultState();
  }

  function saveLocalState(state) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage errors
    }
  }

  function generateSrt(state) {
    const tracks = new Map(state.tracks.map((t) => [t.id, t]));
    const subClips = state.clips
      .filter((c) => {
        const t = tracks.get(c.trackId);
        return t && t.type === 'subtitle' && !t.muted && !c.muted && String(c.text || c.label || '').trim();
      })
      .sort((a, b) => a.startSec - b.startSec);
    return subClips
      .map((c, idx) => `${idx + 1}\n${formatSrtTime(c.startSec)} --> ${formatSrtTime(c.startSec + c.durationSec)}\n${String(c.text || c.label).trim()}\n`)
      .join('\n');
  }

  function buildOfflineFfmpegPreview(state, subtitleMode) {
    const srt = generateSrt(state);
    const hasSub = srt.trim().length > 0;
    const mode = hasSub ? subtitleMode : 'none';
    const videoClips = state.clips.filter((c) => c.trackId === 'track_video_1' && !c.muted).sort((a, b) => a.startSec - b.startSec);
    const bgmClip = state.clips.find((c) => c.trackId === 'track_bgm_1' && !c.muted && c.roughCutBgm);
    const rc = bgmClip && bgmClip.roughCutBgm;
    const vList = videoClips.length ? videoClips : [{ sourceRef: 'placeholder.mp4', sourceInSec: 0, sourceOutSec: 4, durationSec: 4 }];
    const inputs = vList
      .map((c, i) => `-i "${c.sourceRef && !c.sourceRef.startsWith('shot:') ? c.sourceRef : `clip_${i + 1}.mp4`}"`)
      .join(' ');
    if (rc) {
      const totalDur = Math.max(0.1, round3(vList.reduce((acc, c) => acc + (Number(c.durationSec) || 0), 0)));
      const bgmLoop = rc.fitAction === 'loop' ? '-stream_loop -1 ' : '';
      const bgmPresetName = rc.bgmPreset || (bgmClip.sourceRef && bgmClip.sourceRef.startsWith('bgm:preset:') ? bgmClip.sourceRef.slice('bgm:preset:'.length) : '');
      const bgmRef = bgmClip.sourceRef && !bgmClip.sourceRef.startsWith('bgm:')
        ? bgmClip.sourceRef
        : (bgmPresetName ? `bgm_preset_${bgmPresetName}.wav` : 'bgm_main.wav');
      const vFilters = vList.map((c, i) => {
        const si = round3(Math.max(0, Number(c.sourceInSec) || 0));
        const so = round3(Math.max(si + 0.1, Number(c.sourceOutSec) || si + (Number(c.durationSec) || 1)));
        return `[${i}:v]trim=start=${si}:end=${so},setpts=PTS-STARTPTS[v${i}]`;
      }).join(';');
      const vCat = vList.map((_, i) => `[v${i}]`).join('') + `concat=n=${vList.length}:v=1:a=0${mode === 'burn' ? '[vcat]' : '[vout]'}`;
      const burn = mode === 'burn' ? ';[vcat]subtitles=filename=default_timeline.srt[vout]' : '';
      const bgmIdx = vList.length;
      const fadeOutSt = round3(Math.max(0, totalDur - (Number(rc.fadeOutSec) || 0)));
      const duckParts = (rc.duckingEnabled && Array.isArray(rc.duckingWindows))
        ? rc.duckingWindows.map((w) => `,volume=${Number(rc.duckingLinear || 0.316).toFixed(3)}:enable='between(t,${Number(w.startSec).toFixed(3)},${Number(w.endSec).toFixed(3)})'`).join('')
        : '';
      const loud = rc.loudnormEnabled ? `,loudnorm=I=${rc.loudnormI || -16}:TP=${rc.loudnormTP || -1.5}:LRA=${rc.loudnormLRA || 11}` : '';
      const aFilter = `[${bgmIdx}:a]atrim=start=0:end=${totalDur.toFixed(3)},asetpts=PTS-STARTPTS,volume=${Number(rc.volume ?? 0.28).toFixed(3)},afade=t=in:st=0:d=${Number(rc.fadeInSec || 0).toFixed(3)},afade=t=out:st=${fadeOutSt.toFixed(3)}:d=${Number(rc.fadeOutSec || 0).toFixed(3)}${duckParts}${loud}[aout]`;
      const subFlag = mode === 'soft' ? `-i "default_timeline.srt" -map ${bgmIdx + 1}:s -c:s mov_text` : '';
      const cmd = `ffmpeg -hide_banner -loglevel error ${inputs} ${bgmLoop}-i "${bgmRef}" -filter_complex "${vFilters};${vCat}${burn};${aFilter}" -map "[vout]" -map "[aout]" -c:a aac -b:a 128k ${subFlag} -c:v libx264 -preset veryfast -crf 23 -pix_fmt yuv420p -t ${totalDur.toFixed(3)} -movflags +faststart -y "default_timeline.mp4"`.replace(/\s+/g, ' ');
      return { cmd, srt, mode };
    }
    const subFlag = mode === 'burn'
      ? '-vf "subtitles=filename=default_timeline.srt"'
      : mode === 'soft'
        ? '-i "default_timeline.srt" -c:s mov_text'
        : '';
    const cmd = `ffmpeg -hide_banner -loglevel error ${inputs} ${subFlag} -c:v libx264 -preset veryfast -crf 23 -pix_fmt yuv420p -movflags +faststart -y "default_timeline.mp4"`.replace(/\s+/g, ' ');
    return { cmd, srt, mode };
  }

  function getTotalDuration(state) {
    let maxEnd = 12;
    for (const c of state.clips) {
      const end = (Number(c.startSec) || 0) + (Number(c.durationSec) || 0);
      if (end > maxEnd) maxEnd = end;
    }
    return Math.ceil(maxEnd + 2);
  }

  function getSnapPoints(state, excludeClipId) {
    const pts = new Set([0, round3(state.playheadSec || 0)]);
    const dur = getTotalDuration(state);
    for (let s = 0; s <= dur; s += 1) pts.add(s);
    for (const c of state.clips) {
      if (c.id === excludeClipId) continue;
      pts.add(round3(c.startSec));
      pts.add(round3(c.startSec + c.durationSec));
    }
    return [...pts].sort((a, b) => a - b);
  }

  function snapSec(sec, pts) {
    let best = round3(Math.max(0, sec));
    let snappedTo = null;
    let bestDiff = SNAP_THRESHOLD + 1e-9;
    for (const p of pts) {
      const d = Math.abs(sec - p);
      if (d <= SNAP_THRESHOLD && d < bestDiff) {
        bestDiff = d;
        best = round3(p);
        snappedTo = round3(p);
      }
    }
    return { sec: best, snappedTo };
  }

  function getShotsFromCanvasOrDemo() {
    try {
      if (window.ReelNodeState && Array.isArray(window.ReelNodeState.nodes)) {
        const shots = window.ReelNodeState.nodes
          .filter((n) => n && (n.type === 'shot' || n.type === 'storyboard' || n.dialogue))
          .map((n, idx) => ({
            id: n.id || `shot_${idx + 1}`,
            title: n.title || n.label || `镜头 ${idx + 1}`,
            durationSec: Number(n.durationSec || n.duration || 4),
            speaker: n.speaker || n.character || '',
            dialogue: String(n.dialogue || n.line || n.subtitle || n.text || '').trim(),
          }))
          .filter((s) => s.dialogue);
        if (shots.length) return shots;
      }
    } catch {
      // fallback to demo shots
    }
    return DEFAULT_DEMO_SHOTS;
  }

  function escHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escAttr(s) {
    return escHtml(s);
  }

  function getTimelineBackendBase(opts = {}) {
    const fn = (typeof window !== 'undefined' && typeof window.getSafeLocalBackendBase === 'function')
      ? window.getSafeLocalBackendBase
      : (typeof getSafeLocalBackendBase === 'function' ? getSafeLocalBackendBase : null);
    const sseInput = typeof document !== 'undefined' ? document.getElementById('sseBackendUrl') : null;
    const raw = (sseInput && sseInput.value && String(sseInput.value).trim()) || '';
    if (fn) {
      if (raw) return fn({ silent: Boolean(opts.silent) });
      if (window.location && (window.location.protocol === 'http:' || window.location.protocol === 'https:')) {
        return fn({ silent: Boolean(opts.silent) });
      }
      return '';
    }
    const loopbackIpv4 = ['127', '0', '0', '1'].join('.');
    const isLoop = (val) => {
      try {
        const u = new URL(String(val || '').trim());
        return (u.protocol === 'http:' || u.protocol === 'https:')
          && [loopbackIpv4, 'localhost', '::1', '[::1]'].includes(u.hostname.toLowerCase());
      } catch { return false; }
    };
    if (raw) {
      if (!isLoop(raw)) {
        if (!opts.silent && typeof toast === 'function') toast(`⚠ 已拒绝非本机 loopback 后端地址（仅允许 localhost / ${loopbackIpv4} / ::1）`);
        return '';
      }
      return raw.replace(/\/+$/, '');
    }
    if (window.location && (window.location.protocol === 'http:' || window.location.protocol === 'https:')) {
      const origin = String(window.location.origin || '').replace(/\/+$/, '');
      if (origin && isLoop(origin)) return origin;
      if (origin && !opts.silent && typeof toast === 'function') {
        toast(`⚠ 已拒绝非本机 loopback 后端地址（仅允许 localhost / ${loopbackIpv4} / ::1）`);
      }
      return '';
    }
    return '';
  }

  function hasExplicitRemoteBackendUrl() {
    const sseInput = typeof document !== 'undefined' ? document.getElementById('sseBackendUrl') : null;
    const raw = (sseInput && sseInput.value && String(sseInput.value).trim()) || '';
    if (!raw) return false;
    return !getTimelineBackendBase({ silent: true });
  }

  function isBackendAvailable() {
    return Boolean(getTimelineBackendBase({ silent: true }));
  }

  let state = loadLocalState();
  let selectedClipId = state.clips.find((c) => c.trackId === 'track_sub_1')?.id || state.clips[0]?.id || null;
  let playTimer = null;
  let dragCtx = null;
  let activeExportJobId = null;
  let exportPollTimer = null;

  function stopExportPolling() {
    if (exportPollTimer) { clearInterval(exportPollTimer); exportPollTimer = null; }
  }

  function getTimelineProjectId() {
    if (state && state.projectId && state.projectId !== 'default') return state.projectId;
    if (typeof window !== 'undefined' && typeof window.getCurrentProjectId === 'function') {
      return window.getCurrentProjectId();
    }
    return (state && state.projectId) || 'default';
  }

  function persistState() {
    saveLocalState(state);
    const base = getTimelineBackendBase({ silent: true });
    if (base) {
      fetch(`${base}/api/timeline/state`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: getTimelineProjectId(), timeline: state }),
      }).catch(() => {});
    }
  }

  function renderModalSkeleton() {
    const modal = document.getElementById('timelineEditorModal');
    if (!modal) return null;
    if (modal.querySelector('.rn-tl-dialog')) return modal;

    modal.innerHTML = `
      <div class="rn-tl-dialog" role="dialog" aria-label="多轨时间线编辑器">
        <div class="rn-tl-header">
          <div class="rn-tl-title-wrap">
            <h3 class="rn-tl-title">时间线剪辑工作台</h3>
            <span class="rn-tl-badge">Q1 · OpenReel MIT 模型参考</span>
            <span class="rn-tl-badge" id="tlModeBadge">离线演示</span>
          </div>
          <button type="button" class="rn-tl-btn" id="tlBtnClose">关闭</button>
        </div>

        <div class="rn-tl-toolbar">
          <button type="button" class="rn-tl-btn" id="tlBtnPlay">▶ 播放</button>
          <span class="rn-tl-timecode" id="tlTimecode">00:00.00</span>
          <button type="button" class="rn-tl-btn active" id="tlBtnSnap">吸附: 开</button>
          <button type="button" class="rn-tl-btn" id="tlBtnSplit">在播放头分割</button>
          <button type="button" class="rn-tl-btn danger" id="tlBtnDelete">删除片段</button>
          <button type="button" class="rn-tl-btn" id="tlBtnRestore">恢复</button>
          <button type="button" class="rn-tl-btn" id="tlBtnImportSubs">一键导入台词字幕</button>
          <span class="rn-tl-spacer"></span>
          <div class="rn-tl-zoom-wrap">
            <span>缩放</span>
            <button type="button" class="rn-tl-btn" id="tlBtnZoomOut">-</button>
            <input type="range" id="tlZoomRange" min="${MIN_ZOOM}" max="${MAX_ZOOM}" step="5" value="${state.zoomPxPerSec}" />
            <button type="button" class="rn-tl-btn" id="tlBtnZoomIn">+</button>
          </div>
        </div>

        <div class="rn-tl-workspace">
          <div class="rn-tl-sub-preview-bar" id="tlSubtitlePreviewBar" aria-live="polite">
            <div class="rn-tl-sub-preview-left">
              <span class="rn-tl-sub-tag" id="tlSubtitlePreviewTag">S1 字幕预览</span>
              <span class="rn-tl-sub-preview-text empty" id="tlSubtitlePreviewText">（当前时刻无字幕）</span>
            </div>
            <span class="rn-tl-audio-status" id="tlAudioStatusBadge">对白 静音 | BGM 待命</span>
          </div>
          <div class="rn-tl-grid">
            <div class="rn-tl-track-headers" id="tlTrackHeaders"></div>
            <div class="rn-tl-scroll" id="tlScroll">
              <div class="rn-tl-stage" id="tlStage">
                <div class="rn-tl-ruler" id="tlRuler"></div>
                <div class="rn-tl-lanes" id="tlLanes"></div>
                <div class="rn-tl-snap-line" id="tlSnapLine"></div>
                <div class="rn-tl-playhead" id="tlPlayhead"></div>
              </div>
            </div>
          </div>
        </div>

        <div class="rn-tl-bottom">
          <div class="rn-tl-panel">
            <div class="rn-tl-panel-title">
              <span>字幕 / 片段编辑</span>
              <span class="rn-tl-status" id="tlSelectedHint">未选中片段</span>
            </div>
            <div class="rn-tl-form-row">
              <label style="font-size:11px;color:#94a3b8;">起(s)</label>
              <input type="number" step="0.1" min="0" class="rn-tl-input num" id="tlEditStart" />
              <label style="font-size:11px;color:#94a3b8;">长(s)</label>
              <input type="number" step="0.1" min="0.1" class="rn-tl-input num" id="tlEditDur" />
              <button type="button" class="rn-tl-btn" id="tlBtnApplyEdit">应用修改</button>
            </div>
            <div class="rn-tl-form-row">
              <input type="text" class="rn-tl-input full" id="tlEditText" placeholder="选中字幕或片段后，可编辑台词文本/标题..." />
            </div>
            <div class="rn-tl-status" id="tlActionStatus">提示：拖动片段移动（自动吸附），拖动左右边缘裁切。</div>
          </div>

          <div class="rn-tl-panel">
            <div class="rn-tl-panel-title">
              <span>FFmpeg 导出成片与字幕</span>
              <div style="display:flex;gap:6px;align-items:center;">
                <select class="rn-tl-select" id="tlSubtitleMode">
                  <option value="soft">软字幕 (mov_text + .srt)</option>
                  <option value="burn">硬字幕烧录 (hardsub)</option>
                  <option value="none">无字幕</option>
                </select>
                <button type="button" class="rn-tl-btn primary" id="tlBtnExport">导出成片（FFmpeg）</button>
                <button type="button" class="rn-tl-btn" id="tlBtnCancelExport" disabled>取消导出</button>
              </div>
            </div>
            <div class="rn-tl-progress-wrap"><div class="rn-tl-progress-bar" id="tlProgressBar"></div></div>
            <div class="rn-tl-status" id="tlExportStatus">就绪 · 支持软字幕封装 / 硬字幕烧录 / .srt 预览</div>
            <pre class="rn-tl-cmd" id="tlCmdPreview">点击「导出成片（FFmpeg）」生成导出命令与 .srt 字幕预览。</pre>
          </div>
        </div>
      </div>
    `;

    bindEvents(modal);
    return modal;
  }

  function setStatus(msg, cls) {
    const el = document.getElementById('tlActionStatus');
    if (!el) return;
    el.textContent = msg;
    el.className = `rn-tl-status ${cls || ''}`;
  }

  function render() {
    const modal = document.getElementById('timelineEditorModal');
    if (!modal || !modal.querySelector('.rn-tl-dialog')) return;

    const zoom = clamp(state.zoomPxPerSec, MIN_ZOOM, MAX_ZOOM);
    const totalSec = getTotalDuration(state);
    const stageWidth = Math.max(920, Math.round(totalSec * zoom));

    const modeBadge = document.getElementById('tlModeBadge');
    if (modeBadge) modeBadge.textContent = isBackendAvailable() ? '后端已连接' : '离线演示 · localStorage';

    const tc = document.getElementById('tlTimecode');
    if (tc) tc.textContent = formatTimecode(state.playheadSec);

    const btnSnap = document.getElementById('tlBtnSnap');
    if (btnSnap) {
      btnSnap.classList.toggle('active', Boolean(state.snapEnabled));
      btnSnap.textContent = state.snapEnabled ? '吸附: 开' : '吸附: 关';
    }

    const zoomRange = document.getElementById('tlZoomRange');
    if (zoomRange) zoomRange.value = String(zoom);

    const stage = document.getElementById('tlStage');
    if (stage) stage.style.width = `${stageWidth}px`;

    const ruler = document.getElementById('tlRuler');
    if (ruler) {
      let html = '';
      const step = zoom < 40 ? 2 : 1;
      for (let s = 0; s <= totalSec; s += step) {
        const left = Math.round(s * zoom);
        const major = s % 5 === 0;
        html += `<div class="rn-tl-tick ${major ? 'major' : ''}" style="left:${left}px">${s}s</div>`;
      }
      ruler.innerHTML = html;
    }

    const headersEl = document.getElementById('tlTrackHeaders');
    const lanesEl = document.getElementById('tlLanes');
    if (headersEl && lanesEl) {
      const sortedTracks = [...state.tracks].sort((a, b) => a.order - b.order);
      headersEl.innerHTML = `<div class="rn-tl-ruler-corner">轨道列表</div>` + sortedTracks.map((t) => `
        <div class="rn-tl-track-header" data-track-id="${escAttr(t.id)}">
          <div class="rn-tl-track-name"><span class="rn-tl-dot ${escAttr(t.type)}"></span>${escHtml(t.name)}</div>
          <div class="rn-tl-track-controls">
            <button type="button" class="rn-tl-mini-btn muted ${t.muted ? 'active' : ''}" data-action="mute" data-track-id="${escAttr(t.id)}">${t.muted ? '已静音' : '静音'}</button>
            <button type="button" class="rn-tl-mini-btn ${t.locked ? 'active' : ''}" data-action="lock" data-track-id="${escAttr(t.id)}">${t.locked ? '已锁定' : '锁定'}</button>
          </div>
        </div>
      `).join('');

      lanesEl.innerHTML = sortedTracks.map((t) => {
        const trackClips = state.clips.filter((c) => c.trackId === t.id);
        const clipsHtml = trackClips.map((c) => {
          const left = Math.round(c.startSec * zoom);
          const width = Math.max(24, Math.round(c.durationSec * zoom));
          const sel = c.id === selectedClipId ? 'selected' : '';
          const rawTitle = String(c.text || c.label || c.id);
          const titleAttr = escAttr(rawTitle);
          const safeText = escHtml(rawTitle);
          return `
            <div class="rn-tl-clip ${escAttr(t.type)} ${sel}" data-clip-id="${escAttr(c.id)}" style="left:${left}px;width:${width}px" title="${titleAttr}">
              <div class="rn-tl-handle rn-tl-handle-left" data-trim="left" data-clip-id="${escAttr(c.id)}"></div>
              <div class="rn-tl-clip-label">${safeText}</div>
              <div class="rn-tl-clip-meta">${c.startSec.toFixed(1)}s · ${c.durationSec.toFixed(1)}s</div>
              <div class="rn-tl-handle rn-tl-handle-right" data-trim="right" data-clip-id="${escAttr(c.id)}"></div>
            </div>
          `;
        }).join('');
        return `<div class="rn-tl-lane ${t.locked ? 'locked' : ''} ${t.muted ? 'muted' : ''}" data-track-id="${escAttr(t.id)}" style="background-size:${zoom}px 100%">${clipsHtml}</div>`;
      }).join('');
    }

    const playhead = document.getElementById('tlPlayhead');
    if (playhead) {
      playhead.style.left = `${Math.round(state.playheadSec * zoom)}px`;
    }

    const subBarText = document.getElementById('tlSubtitlePreviewText');
    const subBarTag = document.getElementById('tlSubtitlePreviewTag');
    if (subBarText) {
      const tracksMap = new Map(state.tracks.map((tr) => [tr.id, tr]));
      const tNow = Math.max(0, Number(state.playheadSec) || 0);
      const activeSub = state.clips
        .filter((c) => {
          const tr = tracksMap.get(c.trackId);
          if (!tr || tr.type !== 'subtitle' || tr.muted || c.muted) return false;
          const s = Number(c.startSec) || 0;
          const d = Math.max(0, Number(c.durationSec) || 0);
          return String(c.text !== undefined ? c.text : (c.label || '')).trim() && tNow >= s - 1e-6 && tNow < s + d + 1e-6;
        })
        .sort((a, b) => (Number(a.startSec) || 0) - (Number(b.startSec) || 0))[0] || null;
      if (activeSub) {
        const txt = String(activeSub.text !== undefined ? activeSub.text : activeSub.label).trim();
        subBarText.textContent = activeSub.speaker ? `${activeSub.speaker}：${txt}` : txt;
        subBarText.className = 'rn-tl-sub-preview-text';
        if (subBarTag) subBarTag.textContent = `S1 字幕 · ${formatTimecode(activeSub.startSec)}`;
      } else {
        subBarText.textContent = '（当前时刻无字幕）';
        subBarText.className = 'rn-tl-sub-preview-text empty';
        if (subBarTag) subBarTag.textContent = 'S1 字幕预览';
      }
    }

    const audioBadge = document.getElementById('tlAudioStatusBadge');
    if (audioBadge) {
      const bgmTrack = state.tracks.find((tr) => tr.type === 'bgm');
      const bgmClip = state.clips.find((c) => c.trackId === (bgmTrack ? bgmTrack.id : 'track_bgm_1') && !c.muted);
      const rcBgm = bgmClip && bgmClip.roughCutBgm;
      if (!bgmClip || (bgmTrack && bgmTrack.muted)) {
        audioBadge.textContent = 'BGM 已静音/无';
        audioBadge.className = 'rn-tl-audio-status';
      } else {
        const tNow = Math.max(0, Number(state.playheadSec) || 0);
        const baseVol = Number(rcBgm && rcBgm.volume !== undefined ? rcBgm.volume : 0.22);
        const duckWin = (rcBgm && rcBgm.duckingEnabled !== false && Array.isArray(rcBgm.duckingWindows)) ? rcBgm.duckingWindows : [];
        const isDucked = duckWin.some((w) => tNow >= Number(w.startSec) - 1e-6 && tNow <= Number(w.endSec) + 1e-6);
        const effPct = Math.round(baseVol * (isDucked ? Number(rcBgm.duckingLinear || 0.316) : 1) * 100);
        const basePct = Math.round(baseVol * 100);
        audioBadge.textContent = isDucked
          ? `对白 100% | BGM ${effPct}% (闪避自 ${basePct}%)`
          : `对白 待机 | BGM ${basePct}%`;
        audioBadge.className = isDucked ? 'rn-tl-audio-status ducking' : 'rn-tl-audio-status';
      }
    }

    syncEditorPanel();
    try {
      window.dispatchEvent(new CustomEvent('rn:timeline-render', {
        detail: { state, isPlaying: Boolean(playTimer) },
      }));
    } catch {
      // ignore CustomEvent errors
    }
  }

  function syncEditorPanel() {
    const clip = state.clips.find((c) => c.id === selectedClipId);
    const hint = document.getElementById('tlSelectedHint');
    const inStart = document.getElementById('tlEditStart');
    const inDur = document.getElementById('tlEditDur');
    const inText = document.getElementById('tlEditText');
    if (!clip) {
      if (hint) hint.textContent = '未选中片段';
      if (inStart) inStart.value = '';
      if (inDur) inDur.value = '';
      if (inText) inText.value = '';
      return;
    }
    const track = state.tracks.find((t) => t.id === clip.trackId);
    if (hint) hint.textContent = `${track ? track.name : clip.trackId} · ${clip.id}`;
    if (inStart) inStart.value = String(clip.startSec);
    if (inDur) inDur.value = String(clip.durationSec);
    if (inText) inText.value = String(clip.text !== undefined ? clip.text : clip.label);
  }

  function bindEvents(modal) {
    modal.querySelector('#tlBtnClose').addEventListener('click', closeModal);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeModal();
    });

    modal.querySelector('#tlBtnSnap').addEventListener('click', () => {
      state.snapEnabled = !state.snapEnabled;
      persistState();
      render();
    });

    modal.querySelector('#tlBtnZoomOut').addEventListener('click', () => {
      state.zoomPxPerSec = clamp(state.zoomPxPerSec - 20, MIN_ZOOM, MAX_ZOOM);
      persistState();
      render();
    });
    modal.querySelector('#tlBtnZoomIn').addEventListener('click', () => {
      state.zoomPxPerSec = clamp(state.zoomPxPerSec + 20, MIN_ZOOM, MAX_ZOOM);
      persistState();
      render();
    });
    modal.querySelector('#tlZoomRange').addEventListener('input', (e) => {
      state.zoomPxPerSec = clamp(Number(e.target.value), MIN_ZOOM, MAX_ZOOM);
      render();
    });
    modal.querySelector('#tlZoomRange').addEventListener('change', persistState);

    modal.querySelector('#tlBtnPlay').addEventListener('click', () => {
      const btn = modal.querySelector('#tlBtnPlay');
      if (playTimer) {
        clearInterval(playTimer);
        playTimer = null;
        btn.textContent = '▶ 播放';
        render();
        return;
      }
      btn.textContent = '⏸ 暂停';
      render();
      playTimer = setInterval(() => {
        const endSec = Math.max(4, ...state.clips.map((c) => c.startSec + c.durationSec));
        state.playheadSec = round3(state.playheadSec + 0.1);
        if (state.playheadSec >= endSec) {
          state.playheadSec = 0;
          clearInterval(playTimer);
          playTimer = null;
          btn.textContent = '▶ 播放';
        }
        render();
      }, 100);
    });

    modal.querySelector('#tlBtnSplit').addEventListener('click', () => {
      const clip = state.clips.find((c) => c.id === selectedClipId);
      if (!clip) return setStatus('请先选中一个片段。', 'err');
      const track = state.tracks.find((t) => t.id === clip.trackId);
      if (track?.locked || clip.locked) return setStatus('轨道或片段已锁定，无法分割。', 'err');
      const at = state.playheadSec;
      if (at <= clip.startSec + MIN_DUR || at >= clip.startSec + clip.durationSec - MIN_DUR) {
        return setStatus(`请将播放头（当前 ${at.toFixed(2)}s）移到选中片段内部。`, 'err');
      }
      const leftDur = round3(at - clip.startSec);
      const rightDur = round3(clip.durationSec - leftDur);
      const midSrc = round3(clip.sourceInSec + leftDur);
      const left = { ...clip, durationSec: leftDur, sourceOutSec: midSrc };
      const right = {
        ...clip,
        id: `clip_${Date.now().toString(36)}`,
        startSec: round3(clip.startSec + leftDur),
        durationSec: rightDur,
        sourceInSec: midSrc,
        sourceOutSec: round3(clip.sourceOutSec),
        label: clip.label.includes('(2)') ? clip.label : `${clip.label} (2)`,
      };
      const idx = state.clips.findIndex((c) => c.id === clip.id);
      state.clips.splice(idx, 1, left, right);
      selectedClipId = right.id;
      persistState();
      render();
      setStatus(`已在 ${at.toFixed(2)}s 处分割片段。`, 'ok');
    });

    modal.querySelector('#tlBtnDelete').addEventListener('click', () => {
      const idx = state.clips.findIndex((c) => c.id === selectedClipId);
      if (idx < 0) return setStatus('请先选中要删除的片段。', 'err');
      const clip = state.clips[idx];
      const track = state.tracks.find((t) => t.id === clip.trackId);
      if (track?.locked || clip.locked) return setStatus('轨道或片段已锁定，无法删除。', 'err');
      state.clips.splice(idx, 1);
      state.deletedClips.push(clip);
      selectedClipId = state.clips[0]?.id || null;
      persistState();
      render();
      setStatus('已删除片段，可点击「恢复」撤销。', 'ok');
    });

    modal.querySelector('#tlBtnRestore').addEventListener('click', () => {
      if (!state.deletedClips.length) return setStatus('没有可恢复的已删除片段。', 'err');
      const restored = state.deletedClips.pop();
      state.clips.push(restored);
      selectedClipId = restored.id;
      persistState();
      render();
      setStatus(`已恢复片段：${restored.label}`, 'ok');
    });

    modal.querySelector('#tlBtnImportSubs').addEventListener('click', () => {
      const subTrack = state.tracks.find((t) => t.type === 'subtitle');
      if (subTrack?.locked) return setStatus('字幕轨已锁定，请先解锁。', 'err');
      const shots = getShotsFromCanvasOrDemo();
      let cursor = 0;
      const imported = shots.map((s, i) => {
        const dur = Math.max(MIN_DUR, round3(s.durationSec || 4));
        const clip = {
          id: `sub_${s.id || i + 1}`,
          trackId: subTrack.id,
          startSec: cursor,
          durationSec: dur,
          sourceInSec: 0,
          sourceOutSec: dur,
          label: s.dialogue,
          text: s.dialogue,
          speaker: s.speaker || '',
          sourceRef: `shot:${s.id || i + 1}`,
          locked: false,
          muted: false,
        };
        cursor = round3(cursor + dur);
        return clip;
      });
      state.clips = [...state.clips.filter((c) => c.trackId !== subTrack.id), ...imported];
      selectedClipId = imported[0]?.id || selectedClipId;
      persistState();
      render();
      setStatus(`已从分镜台词导入 ${imported.length} 条字幕片段。`, 'ok');
    });

    modal.querySelector('#tlBtnApplyEdit').addEventListener('click', () => {
      const clip = state.clips.find((c) => c.id === selectedClipId);
      if (!clip) return setStatus('请先选中一个片段。', 'err');
      const track = state.tracks.find((t) => t.id === clip.trackId);
      if (track?.locked || clip.locked) return setStatus('轨道或片段已锁定。', 'err');
      const newStart = round3(Math.max(0, Number(modal.querySelector('#tlEditStart').value) || 0));
      const newDur = round3(Math.max(MIN_DUR, Number(modal.querySelector('#tlEditDur').value) || clip.durationSec));
      const newText = modal.querySelector('#tlEditText').value;
      clip.startSec = newStart;
      clip.durationSec = newDur;
      clip.sourceOutSec = round3(clip.sourceInSec + newDur);
      clip.label = newText || clip.label;
      if (track?.type === 'subtitle' || clip.text !== undefined) clip.text = newText;
      persistState();
      render();
      setStatus('已更新片段起止时间与文本。', 'ok');
    });

    const cancelBtn = modal.querySelector('#tlBtnCancelExport');
    const setCancelEnabled = (on) => {
      if (cancelBtn) cancelBtn.disabled = !on;
    };
    const renderExportJob = (job, bar, st, cmdEl) => {
      const pct = Math.max(0, Math.min(100, Number(job.progress) || 0));
      const jid = job.jobId || job.id || activeExportJobId || '';
      bar.style.width = `${pct}%`;
      const status = String(job.status || '').toLowerCase();
      if (status === 'failed' || status === 'error' || status === 'interrupted') {
        st.className = 'rn-tl-status err';
        st.textContent = `导出失败：${job.error || job.interruptedReason || status}（${job.retryHint || '可重试'}）`;
        setCancelEnabled(false);
        stopExportPolling();
      } else if (status === 'cancelled' || status === 'canceled') {
        st.className = 'rn-tl-status err';
        st.textContent = `导出已取消（jobId: ${jid}）`;
        setCancelEnabled(false);
        stopExportPolling();
      } else if (status === 'succeeded' || status === 'completed' || status === 'done') {
        st.className = 'rn-tl-status ok';
        st.textContent = `导出完成 (${pct}%) · 字幕模式：${job.subtitleMode || ''}${job.outputPath ? ` · ${job.outputPath}` : ''}`;
        setCancelEnabled(false);
        stopExportPolling();
      } else {
        st.className = 'rn-tl-status';
        st.textContent = `正在导出 (${pct}%) · 状态：${status || 'running'} · jobId: ${jid}`;
        setCancelEnabled(true);
      }
      cmdEl.textContent = `${job.command || ''}${job.srtPreview ? `\n\n--- .srt 预览 ---\n${job.srtPreview}` : ''}`;
    };

    if (cancelBtn) {
      cancelBtn.addEventListener('click', async () => {
        if (!activeExportJobId) return;
        const bar = modal.querySelector('#tlProgressBar');
        const st = modal.querySelector('#tlExportStatus');
        const cmdEl = modal.querySelector('#tlCmdPreview');
        const base = getTimelineBackendBase({ silent: false });
        if (!base) {
          st.className = 'rn-tl-status err';
          st.textContent = '取消导出被拒绝：后端地址不是本机 loopback 地址';
          return;
        }
        cancelBtn.disabled = true;
        try {
          const resp = await fetch(`${base}/api/timeline/export/${encodeURIComponent(activeExportJobId)}/cancel`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ projectId: getTimelineProjectId(), role: 'user' }),
          });
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok || data.ok === false) {
            throw new Error(data.error || `HTTP ${resp.status}`);
          }
          if (data.job) renderExportJob(data.job, bar, st, cmdEl);
          else {
            stopExportPolling();
            st.className = 'rn-tl-status err';
            st.textContent = `导出已请求取消（jobId: ${activeExportJobId}）`;
          }
        } catch (err) {
          st.className = 'rn-tl-status err';
          st.textContent = `取消导出失败：${err && err.message ? err.message : '网络错误'}`;
          setCancelEnabled(true);
        }
      });
    }

    modal.querySelector('#tlBtnExport').addEventListener('click', async () => {
      const mode = modal.querySelector('#tlSubtitleMode').value;
      const bar = modal.querySelector('#tlProgressBar');
      const st = modal.querySelector('#tlExportStatus');
      const cmdEl = modal.querySelector('#tlCmdPreview');
      stopExportPolling();
      activeExportJobId = null;
      setCancelEnabled(false);
      bar.style.width = '10%';
      st.className = 'rn-tl-status';
      st.textContent = '正在提交 FFmpeg 真实导出任务…';

      if (hasExplicitRemoteBackendUrl()) {
        getTimelineBackendBase({ silent: false });
        bar.style.width = '0%';
        st.className = 'rn-tl-status err';
        st.textContent = '已拒绝导出请求：#sseBackendUrl 不是本机 loopback 地址';
        return;
      }

      const base = getTimelineBackendBase({ silent: false });
      if (base) {
        try {
          const resp = await fetch(`${base}/api/timeline/export`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              projectId: getTimelineProjectId(),
              timeline: state,
              subtitleMode: mode,
              execute: true,
            }),
          });
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok || !data.ok || !data.job) {
            st.className = 'rn-tl-status err';
            st.textContent = `导出失败：${data.error || `HTTP ${resp.status}`}`;
            bar.style.width = '0%';
            return;
          }
          activeExportJobId = data.job.jobId || data.job.id || null;
          renderExportJob(data.job, bar, st, cmdEl);
          const status = String(data.job.status || '').toLowerCase();
          if (activeExportJobId && status !== 'succeeded' && status !== 'completed' && status !== 'done' && status !== 'failed' && status !== 'error' && status !== 'cancelled' && status !== 'canceled' && status !== 'interrupted') {
            setCancelEnabled(true);
            exportPollTimer = setInterval(async () => {
              if (!activeExportJobId) { stopExportPolling(); return; }
              const pollBase = getTimelineBackendBase({ silent: true });
              if (!pollBase) {
                stopExportPolling();
                setCancelEnabled(false);
                st.className = 'rn-tl-status err';
                st.textContent = '导出进度查询已中止：后端地址不是本机 loopback 地址';
                return;
              }
              try {
                const pr = await fetch(`${pollBase}/api/timeline/export/${encodeURIComponent(activeExportJobId)}`);
                const pd = await pr.json().catch(() => ({}));
                if (!pr.ok || pd.ok === false || !pd.job) {
                  throw new Error(pd.error || `HTTP ${pr.status}`);
                }
                renderExportJob(pd.job, bar, st, cmdEl);
              } catch (pollErr) {
                stopExportPolling();
                setCancelEnabled(false);
                st.className = 'rn-tl-status err';
                st.textContent = `导出进度查询失败：${pollErr && pollErr.message ? pollErr.message : '网络错误'}`;
              }
            }, 1000);
          }
          return;
        } catch (err) {
          st.className = 'rn-tl-status err';
          st.textContent = `导出请求失败：${err && err.message ? err.message : '后端不可达'}`;
          bar.style.width = '0%';
          return;
        }
      }

      const preview = buildOfflineFfmpegPreview(state, mode);
      bar.style.width = '0%';
      st.className = 'rn-tl-status err';
      st.textContent = `离线模式无法执行 FFmpeg 渲染（已生成命令与 .srt 预览，模式：${preview.mode}）`;
      cmdEl.textContent = `${preview.cmd}${preview.srt ? `\n\n--- .srt 预览 ---\n${preview.srt}` : ''}`;
    });

    modal.querySelector('#tlTrackHeaders').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const track = state.tracks.find((t) => t.id === btn.dataset.trackId);
      if (!track) return;
      if (btn.dataset.action === 'mute') track.muted = !track.muted;
      if (btn.dataset.action === 'lock') track.locked = !track.locked;
      persistState();
      render();
    });

    const ruler = modal.querySelector('#tlRuler');
    let scrubbingRuler = false;
    const scrubToClientX = (clientX) => {
      const rect = ruler.getBoundingClientRect();
      const x = Math.max(0, clientX - rect.left);
      state.playheadSec = round3(x / state.zoomPxPerSec);
      render();
    };
    ruler.addEventListener('mousedown', (e) => {
      scrubbingRuler = true;
      scrubToClientX(e.clientX);
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (!scrubbingRuler) return;
      scrubToClientX(e.clientX);
    });
    window.addEventListener('mouseup', () => {
      if (!scrubbingRuler) return;
      scrubbingRuler = false;
      persistState();
    });

    const lanes = modal.querySelector('#tlLanes');
    lanes.addEventListener('mousedown', (e) => {
      const clipEl = e.target.closest('.rn-tl-clip');
      if (!clipEl) return;
      const clipId = clipEl.dataset.clipId;
      const clip = state.clips.find((c) => c.id === clipId);
      if (!clip) return;
      selectedClipId = clipId;
      const track = state.tracks.find((t) => t.id === clip.trackId);
      if (track?.locked || clip.locked) {
        render();
        setStatus('当前轨道或片段已锁定。', 'err');
        return;
      }
      const handle = e.target.closest('.rn-tl-handle');
      dragCtx = {
        mode: handle ? handle.dataset.trim : 'move',
        clipId,
        startX: e.clientX,
        origStart: clip.startSec,
        origDur: clip.durationSec,
        origSourceIn: clip.sourceInSec,
      };
      render();
      e.preventDefault();
    });

    window.addEventListener('mousemove', (e) => {
      if (!dragCtx) return;
      const clip = state.clips.find((c) => c.id === dragCtx.clipId);
      if (!clip) return;
      const deltaSec = (e.clientX - dragCtx.startX) / state.zoomPxPerSec;
      const snapLine = document.getElementById('tlSnapLine');
      let snappedAt = null;

      if (dragCtx.mode === 'move') {
        let nextStart = Math.max(0, dragCtx.origStart + deltaSec);
        if (state.snapEnabled) {
          const pts = getSnapPoints(state, clip.id);
          const s1 = snapSec(nextStart, pts);
          if (s1.snappedTo !== null) {
            nextStart = s1.sec;
            snappedAt = s1.snappedTo;
          } else {
            const s2 = snapSec(nextStart + clip.durationSec, pts);
            if (s2.snappedTo !== null) {
              nextStart = Math.max(0, s2.sec - clip.durationSec);
              snappedAt = s2.snappedTo;
            }
          }
        }
        clip.startSec = round3(nextStart);
      } else if (dragCtx.mode === 'left') {
        const origEnd = dragCtx.origStart + dragCtx.origDur;
        let nextStart = clamp(dragCtx.origStart + deltaSec, 0, origEnd - MIN_DUR);
        if (state.snapEnabled) {
          const s = snapSec(nextStart, getSnapPoints(state, clip.id));
          if (s.snappedTo !== null && s.sec <= origEnd - MIN_DUR) {
            nextStart = s.sec;
            snappedAt = s.snappedTo;
          }
        }
        clip.startSec = round3(nextStart);
        clip.durationSec = round3(origEnd - nextStart);
        clip.sourceInSec = round3(Math.max(0, dragCtx.origSourceIn + (nextStart - dragCtx.origStart)));
      } else if (dragCtx.mode === 'right') {
        let nextEnd = Math.max(clip.startSec + MIN_DUR, dragCtx.origStart + dragCtx.origDur + deltaSec);
        if (state.snapEnabled) {
          const s = snapSec(nextEnd, getSnapPoints(state, clip.id));
          if (s.snappedTo !== null && s.sec >= clip.startSec + MIN_DUR) {
            nextEnd = s.sec;
            snappedAt = s.snappedTo;
          }
        }
        clip.durationSec = round3(nextEnd - clip.startSec);
        clip.sourceOutSec = round3(clip.sourceInSec + clip.durationSec);
      }

      if (snapLine) {
        if (snappedAt !== null) {
          snapLine.style.display = 'block';
          snapLine.style.left = `${Math.round(snappedAt * state.zoomPxPerSec)}px`;
        } else {
          snapLine.style.display = 'none';
        }
      }
      render();
    });

    window.addEventListener('mouseup', () => {
      if (!dragCtx) return;
      dragCtx = null;
      const snapLine = document.getElementById('tlSnapLine');
      if (snapLine) snapLine.style.display = 'none';
      persistState();
    });
  }

  function openModal() {
    const modal = renderModalSkeleton();
    if (!modal) return;
    modal.classList.add('open');
    render();
    const base = getTimelineBackendBase({ silent: true });
    if (base) {
      fetch(`${base}/api/timeline/state?projectId=` + encodeURIComponent(getTimelineProjectId()))
        .then((r) => r.json())
        .then((data) => {
          if (data?.editorTimeline && Array.isArray(data.editorTimeline.clips) && data.editorTimeline.clips.length) {
            state = data.editorTimeline;
            selectedClipId = state.clips[0]?.id || null;
            render();
          }
        })
        .catch(() => {});
    }
  }

  function closeModal() {
    const modal = document.getElementById('timelineEditorModal');
    if (modal) modal.classList.remove('open');
    stopExportPolling();
    if (playTimer) {
      clearInterval(playTimer);
      playTimer = null;
    }
    try {
      window.dispatchEvent(new CustomEvent('rn:timeline-render', {
        detail: { state, isPlaying: false },
      }));
    } catch {
      // ignore
    }
  }

  function boot() {
    const btn = document.getElementById('btnTimelineEditor');
    if (btn) btn.addEventListener('click', openModal);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  window.ReelNodeTimelineEditor = {
    open: openModal,
    close: closeModal,
    getState: () => JSON.parse(JSON.stringify(state)),
    setState: (nextState, opts = {}) => {
      if (!nextState || !Array.isArray(nextState.tracks) || !Array.isArray(nextState.clips)) return false;
      state = JSON.parse(JSON.stringify(nextState));
      selectedClipId = state.clips[0]?.id || null;
      if (opts.persist !== false) persistState();
      render();
      if (opts.status) setStatus(opts.status, opts.statusCls || 'ok');
      return true;
    },
    getShots: () => getShotsFromCanvasOrDemo(),
    isPlaying: () => Boolean(playTimer),
    setPlayhead: (sec) => {
      state.playheadSec = round3(Math.max(0, Number(sec) || 0));
      render();
      return state.playheadSec;
    },
    setStatus,
    generateSrt: () => generateSrt(state),
  };
})();
