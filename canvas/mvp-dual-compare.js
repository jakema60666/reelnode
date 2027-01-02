/* ReelNode — Dual Player Compare (current vs previous cut)
 * Evidence-only side-by-side review surface:
 * - window.ReelNodeDualCompare.open({ currentUrl, previousUrl, cuts, segments })
 * - window.ReelNodeDualCompare.close()
 * Synced play / pause / seek, cut-point jump, listen-to-one-side mute switch,
 * and a segment-difference list. This surface only presents evidence; it
 * never approves anything — the review decision stays with the user.
 * CSP-safe: no inline event handlers, no inline style attributes; all
 * wiring goes through addEventListener and canvas/mvp-dual-compare.css.
 * All caller-supplied text is escaped before it reaches innerHTML, and
 * video URLs are scheme-checked before assignment.
 */
'use strict';

(function initReelNodeDualCompare() {
  const DRIFT_TOLERANCE_SEC = 0.35;
  const EVIDENCE_NOTICE = '仅供对比取证，不构成批准或通过结论；审片批准仍由用户本人决定。';

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Only http(s), blob, data:video and relative URLs may reach a <video src>.
  // javascript:/vbscript:/data:text etc. are rejected outright.
  function safeVideoUrl(value) {
    const url = String(value == null ? '' : value).trim();
    if (!url) return '';
    if (/^(https?:|blob:|data:video\/)/i.test(url)) return url;
    if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return '';
    return url; // relative or protocol-relative path
  }

  function finiteNumber(value) {
    if (value == null || value === '' || typeof value === 'boolean') return null;
    const n = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function pickNumber(obj, keys) {
    for (const key of keys) {
      if (obj && obj[key] != null) {
        const n = finiteNumber(obj[key]);
        if (n != null) return n;
      }
    }
    return null;
  }

  function formatTime(seconds) {
    const n = finiteNumber(seconds);
    if (n == null || n < 0) return '--:--';
    const total = Math.floor(n);
    const m = Math.floor(total / 60);
    const s = total % 60;
    const tenth = Math.floor((n - total) * 10);
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0') + '.' + tenth;
  }

  function formatDelta(delta) {
    if (delta == null) return '';
    const sign = delta > 0 ? '+' : delta < 0 ? '-' : '±';
    return sign + Math.abs(delta).toFixed(2) + 's';
  }

  // cuts: [12.5, { time|at|t|seconds|start, label|name|note }, ...]
  function normalizeCuts(cuts) {
    if (!Array.isArray(cuts)) return [];
    const seen = new Set();
    const out = [];
    for (const cut of cuts) {
      let time = null;
      let label = '';
      if (typeof cut === 'number' || typeof cut === 'string') {
        time = finiteNumber(cut);
      } else if (cut && typeof cut === 'object') {
        time = pickNumber(cut, ['time', 'at', 't', 'seconds', 'start', 'startSec']);
        label = String(cut.label || cut.name || cut.note || '');
      }
      if (time == null || time < 0) continue;
      const key = time.toFixed(3);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ time, label });
    }
    out.sort((a, b) => a.time - b.time);
    return out;
  }

  function segmentDuration(seg, sideKeys, nestedKey) {
    const direct = pickNumber(seg, sideKeys);
    if (direct != null) return direct;
    const nested = seg && seg[nestedKey];
    if (nested && typeof nested === 'object') {
      return pickNumber(nested, ['duration', 'durationSec', 'length']);
    }
    return null;
  }

  function normalizeSegment(seg, index) {
    if (!seg || typeof seg !== 'object') return null;
    const start = pickNumber(seg, ['start', 'startSec', 'from', 'time']);
    const end = pickNumber(seg, ['end', 'endSec', 'to']);
    let currentDuration = segmentDuration(
      seg,
      ['currentDuration', 'curDuration', 'durationCurrent', 'newDuration'],
      'current'
    );
    let previousDuration = segmentDuration(
      seg,
      ['previousDuration', 'prevDuration', 'durationPrevious', 'oldDuration'],
      'previous'
    );
    if (currentDuration == null && start != null && end != null && end >= start) {
      currentDuration = end - start;
    }
    const delta =
      currentDuration != null && previousDuration != null
        ? currentDuration - previousDuration
        : pickNumber(seg, ['delta', 'deltaSec', 'durationDelta']);
    return {
      id: String(seg.id || seg.segmentId || ''),
      label: String(seg.label || seg.name || seg.title || seg.id || seg.segmentId || '段 ' + (index + 1)),
      start,
      end,
      currentDuration,
      previousDuration,
      delta,
      note: String(seg.change || seg.note || seg.diff || seg.description || seg.status || ''),
    };
  }

  // segments: [ {...}, ... ] or { current: [...], previous: [...] } paired by index.
  function normalizeSegments(segments) {
    if (Array.isArray(segments)) {
      return segments.map(normalizeSegment).filter(Boolean);
    }
    if (segments && typeof segments === 'object') {
      const cur = Array.isArray(segments.current) ? segments.current : [];
      const prev = Array.isArray(segments.previous) ? segments.previous : [];
      const count = Math.max(cur.length, prev.length);
      const out = [];
      for (let i = 0; i < count; i += 1) {
        const c = cur[i] && typeof cur[i] === 'object' ? cur[i] : {};
        const p = prev[i] && typeof prev[i] === 'object' ? prev[i] : {};
        const merged = Object.assign({}, c, {
          previousDuration:
            c.previousDuration != null
              ? c.previousDuration
              : pickNumber(p, ['duration', 'durationSec', 'length', 'currentDuration']),
          currentDuration:
            c.currentDuration != null
              ? c.currentDuration
              : pickNumber(c, ['duration', 'durationSec', 'length']),
        });
        const normalized = normalizeSegment(merged, i);
        if (normalized) out.push(normalized);
      }
      return out;
    }
    return [];
  }

  let overlay = null;
  let els = null;
  let listenSide = 'current'; // 'current' | 'previous' | 'none'
  let scrubbing = false;
  let lastFocused = null;

  function videos() {
    return els ? [els.currentVideo, els.previousVideo] : [];
  }

  function maxDuration() {
    let max = 0;
    for (const v of videos()) {
      if (v && Number.isFinite(v.duration) && v.duration > max) max = v.duration;
    }
    return max;
  }

  function clampSeek(video, time) {
    if (!video) return;
    let target = Math.max(0, time);
    if (Number.isFinite(video.duration) && video.duration > 0) {
      target = Math.min(target, Math.max(0, video.duration - 0.05));
    }
    try {
      video.currentTime = target;
    } catch (_) {
      /* metadata not ready yet; loadedmetadata re-applies via seekBoth */
    }
  }

  function seekBoth(time) {
    const target = finiteNumber(time);
    if (target == null) return;
    for (const v of videos()) clampSeek(v, target);
    updateTimeReadout(target);
  }

  function isPlaying() {
    return videos().some((v) => v && !v.paused && !v.ended);
  }

  function playBoth() {
    for (const v of videos()) {
      if (!v || !v.getAttribute('src')) continue;
      const p = v.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    }
  }

  function pauseBoth() {
    for (const v of videos()) {
      if (v && !v.paused) v.pause();
    }
  }

  function togglePlay() {
    if (!els) return;
    if (isPlaying()) {
      pauseBoth();
      return;
    }
    const dur = maxDuration();
    const atEnd =
      dur > 0 && videos().every((v) => !v || v.ended || v.currentTime >= dur - 0.1);
    if (atEnd) seekBoth(0);
    playBoth();
  }

  function applyListenSide() {
    if (!els) return;
    els.currentVideo.muted = listenSide !== 'current';
    els.previousVideo.muted = listenSide !== 'previous';
    const buttons = els.listenButtons;
    for (const side of Object.keys(buttons)) {
      const active = side === listenSide;
      buttons[side].classList.toggle('is-active', active);
      buttons[side].setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  function updatePlayButton() {
    if (!els) return;
    els.playButton.textContent = isPlaying() ? '暂停' : '播放';
    els.playButton.setAttribute('aria-label', isPlaying() ? '同步暂停' : '同步播放');
  }

  function updateTimeReadout(forcedTime) {
    if (!els) return;
    const leader = els.currentVideo.getAttribute('src') ? els.currentVideo : els.previousVideo;
    const t = forcedTime != null ? forcedTime : leader ? leader.currentTime : 0;
    const dur = maxDuration();
    els.timeReadout.textContent = formatTime(t) + ' / ' + formatTime(dur || null);
    if (!scrubbing && dur > 0) {
      els.seekRange.max = String(dur);
      els.seekRange.value = String(Math.min(t, dur));
    }
  }

  // Leader is the current cut; pull the previous cut back when it drifts.
  function syncDrift() {
    if (!els) return;
    const leader = els.currentVideo;
    const follower = els.previousVideo;
    if (!leader.getAttribute('src') || !follower.getAttribute('src')) return;
    if (leader.paused || follower.paused || follower.ended) return;
    if (Math.abs(leader.currentTime - follower.currentTime) > DRIFT_TOLERANCE_SEC) {
      clampSeek(follower, leader.currentTime);
    }
  }

  function sideHtml(side, label, hasSource) {
    return (
      '<section class="dc-side dc-side-' + side + '">' +
      '<div class="dc-side-head"><span class="dc-side-label">' + escapeHtml(label) + '</span>' +
      '<span class="dc-side-state" data-dc-state="' + side + '"></span></div>' +
      '<div class="dc-video-wrap">' +
      '<video class="dc-video" data-dc-video="' + side + '" playsinline preload="metadata"></video>' +
      (hasSource ? '' : '<div class="dc-video-empty">无可用视频源</div>') +
      '</div></section>'
    );
  }

  function cutsHtml(cuts) {
    if (!cuts.length) return '<p class="dc-empty">无切点数据</p>';
    return cuts
      .map(
        (cut, i) =>
          '<button type="button" class="dc-cut" data-dc-cut="' + i + '">' +
          '<span class="dc-cut-time">' + escapeHtml(formatTime(cut.time)) + '</span>' +
          (cut.label ? '<span class="dc-cut-label">' + escapeHtml(cut.label) + '</span>' : '') +
          '</button>'
      )
      .join('');
  }

  function segmentsHtml(segments) {
    if (!segments.length) return '<p class="dc-empty">无段差异数据</p>';
    return segments
      .map((seg, i) => {
        const range =
          seg.start != null
            ? formatTime(seg.start) + (seg.end != null ? '–' + formatTime(seg.end) : '')
            : '';
        const durations = [];
        if (seg.currentDuration != null) durations.push('当前 ' + seg.currentDuration.toFixed(2) + 's');
        if (seg.previousDuration != null) durations.push('上一版 ' + seg.previousDuration.toFixed(2) + 's');
        const delta = formatDelta(seg.delta);
        const deltaClass =
          seg.delta == null || seg.delta === 0 ? 'dc-delta-same' : seg.delta > 0 ? 'dc-delta-up' : 'dc-delta-down';
        const seekable = seg.start != null;
        return (
          '<button type="button" class="dc-segment' + (seekable ? '' : ' dc-segment-static') + '"' +
          ' data-dc-segment="' + i + '"' + (seekable ? '' : ' disabled') + '>' +
          '<span class="dc-segment-main">' +
          '<span class="dc-segment-label">' + escapeHtml(seg.label) + '</span>' +
          (range ? '<span class="dc-segment-range">' + escapeHtml(range) + '</span>' : '') +
          '</span>' +
          '<span class="dc-segment-meta">' +
          (durations.length ? '<span>' + escapeHtml(durations.join(' · ')) + '</span>' : '') +
          (delta ? '<span class="dc-delta ' + deltaClass + '">' + escapeHtml(delta) + '</span>' : '') +
          (seg.note ? '<span class="dc-segment-note">' + escapeHtml(seg.note) + '</span>' : '') +
          '</span></button>'
        );
      })
      .join('');
  }

  function buildOverlay(options, cuts, segments) {
    const title = String(options.title || '双播放器对比');
    const currentLabel = String(options.currentLabel || '当前版');
    const previousLabel = String(options.previousLabel || '上一版');
    const currentUrl = safeVideoUrl(options.currentUrl);
    const previousUrl = safeVideoUrl(options.previousUrl);

    const root = document.createElement('div');
    root.className = 'dc-overlay';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', title);
    root.innerHTML =
      '<div class="dc-panel">' +
      '<header class="dc-head">' +
      '<div class="dc-head-text"><h2 class="dc-title">' + escapeHtml(title) + '</h2>' +
      '<p class="dc-evidence">' + escapeHtml(EVIDENCE_NOTICE) + '</p></div>' +
      '<button type="button" class="dc-close" data-dc-close aria-label="关闭对比">×</button>' +
      '</header>' +
      '<div class="dc-stage">' +
      sideHtml('current', currentLabel, Boolean(currentUrl)) +
      sideHtml('previous', previousLabel, Boolean(previousUrl)) +
      '</div>' +
      '<div class="dc-controls">' +
      '<button type="button" class="dc-play" data-dc-play aria-label="同步播放">播放</button>' +
      '<button type="button" class="dc-restart" data-dc-restart>从头</button>' +
      '<input type="range" class="dc-seek" data-dc-seek min="0" max="0" step="0.01" value="0" aria-label="同步进度" />' +
      '<span class="dc-time" data-dc-time>--:-- / --:--</span>' +
      '<div class="dc-listen" role="group" aria-label="听哪一边">' +
      '<button type="button" class="dc-listen-btn" data-dc-listen="current" aria-pressed="true">听当前版</button>' +
      '<button type="button" class="dc-listen-btn" data-dc-listen="previous" aria-pressed="false">听上一版</button>' +
      '<button type="button" class="dc-listen-btn" data-dc-listen="none" aria-pressed="false">都静音</button>' +
      '</div></div>' +
      '<div class="dc-lists">' +
      '<section class="dc-list"><h3 class="dc-list-title">切点跳转</h3>' +
      '<div class="dc-cuts" data-dc-cuts>' + cutsHtml(cuts) + '</div></section>' +
      '<section class="dc-list"><h3 class="dc-list-title">段差异</h3>' +
      '<div class="dc-segments" data-dc-segments>' + segmentsHtml(segments) + '</div></section>' +
      '</div></div>';

    const currentVideo = root.querySelector('[data-dc-video="current"]');
    const previousVideo = root.querySelector('[data-dc-video="previous"]');
    if (currentUrl) currentVideo.src = currentUrl;
    if (previousUrl) previousVideo.src = previousUrl;

    return {
      root,
      currentVideo,
      previousVideo,
      playButton: root.querySelector('[data-dc-play]'),
      seekRange: root.querySelector('[data-dc-seek]'),
      timeReadout: root.querySelector('[data-dc-time]'),
      listenButtons: {
        current: root.querySelector('[data-dc-listen="current"]'),
        previous: root.querySelector('[data-dc-listen="previous"]'),
        none: root.querySelector('[data-dc-listen="none"]'),
      },
      stateLabels: {
        current: root.querySelector('[data-dc-state="current"]'),
        previous: root.querySelector('[data-dc-state="previous"]'),
      },
    };
  }

  function wireEvents(cuts, segments) {
    const root = els.root;

    root.querySelector('[data-dc-close]').addEventListener('click', close);
    root.addEventListener('click', (event) => {
      if (event.target === root) close();
    });
    root.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      const tag = event.target && event.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (event.key === ' ' && tag !== 'BUTTON') {
        event.preventDefault();
        togglePlay();
      } else if (event.key === 'ArrowRight') {
        seekBoth((els.currentVideo.currentTime || 0) + 5);
      } else if (event.key === 'ArrowLeft') {
        seekBoth((els.currentVideo.currentTime || 0) - 5);
      }
    });

    els.playButton.addEventListener('click', togglePlay);
    root.querySelector('[data-dc-restart]').addEventListener('click', () => seekBoth(0));

    els.seekRange.addEventListener('input', () => {
      scrubbing = true;
      seekBoth(Number(els.seekRange.value));
    });
    els.seekRange.addEventListener('change', () => {
      scrubbing = false;
      updateTimeReadout();
    });

    for (const side of Object.keys(els.listenButtons)) {
      els.listenButtons[side].addEventListener('click', () => {
        listenSide = side;
        applyListenSide();
      });
    }

    root.querySelector('[data-dc-cuts]').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-dc-cut]');
      if (!btn) return;
      const cut = cuts[Number(btn.getAttribute('data-dc-cut'))];
      if (cut) seekBoth(cut.time);
    });
    root.querySelector('[data-dc-segments]').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-dc-segment]');
      if (!btn || btn.disabled) return;
      const seg = segments[Number(btn.getAttribute('data-dc-segment'))];
      if (seg && seg.start != null) seekBoth(seg.start);
    });

    const sides = [
      ['current', els.currentVideo],
      ['previous', els.previousVideo],
    ];
    for (const [side, video] of sides) {
      video.addEventListener('loadedmetadata', () => updateTimeReadout());
      video.addEventListener('play', updatePlayButton);
      video.addEventListener('pause', updatePlayButton);
      video.addEventListener('ended', () => {
        els.stateLabels[side].textContent = '已结束';
        updatePlayButton();
      });
      video.addEventListener('seeking', () => {
        els.stateLabels[side].textContent = '';
      });
      video.addEventListener('error', () => {
        if (video.getAttribute('src')) els.stateLabels[side].textContent = '加载失败';
      }, true);
    }
    els.currentVideo.addEventListener('timeupdate', () => {
      syncDrift();
      updateTimeReadout();
    });
    els.previousVideo.addEventListener('timeupdate', () => {
      if (!els.currentVideo.getAttribute('src')) updateTimeReadout();
    });
  }

  function open(options) {
    if (typeof document === 'undefined' || !document.body) return false;
    const opts = options && typeof options === 'object' ? options : {};
    close();
    const cuts = normalizeCuts(opts.cuts);
    const segments = normalizeSegments(opts.segments);
    listenSide = 'current';
    scrubbing = false;
    lastFocused = document.activeElement || null;

    els = buildOverlay(opts, cuts, segments);
    overlay = els.root;
    document.body.appendChild(overlay);
    wireEvents(cuts, segments);
    applyListenSide();
    updatePlayButton();
    updateTimeReadout(0);
    els.playButton.focus();
    return true;
  }

  function close() {
    if (!overlay) return;
    pauseBoth();
    for (const v of videos()) {
      v.removeAttribute('src');
      try {
        v.load();
      } catch (_) {
        /* already detached */
      }
    }
    overlay.remove();
    overlay = null;
    els = null;
    scrubbing = false;
    if (lastFocused && typeof lastFocused.focus === 'function') lastFocused.focus();
    lastFocused = null;
  }

  const api = {
    open,
    close,
    escapeHtml,
    _safeVideoUrl: safeVideoUrl,
    _normalizeCuts: normalizeCuts,
    _normalizeSegments: normalizeSegments,
    _formatTime: formatTime,
    _evidenceNotice: EVIDENCE_NOTICE,
  };

  if (typeof window !== 'undefined') {
    window.ReelNodeDualCompare = api;
  }
})();
