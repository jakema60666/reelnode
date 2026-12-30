/**
 * ReelNode: Deterministic Smart Rough Cut UI Controller (Zero-dependency IIFE).
 *
 * Cleanly attaches into `#timelineEditorModal` without duplicating timeline rendering.
 * Works both against ReelNode backend APIs (`/api/timeline/rough-cut/*`) and offline
 * (`file://`) using pure local deterministic calculations + localStorage persistence.
 *
 * Scope strictly limited to:
 *  - Auto silence / pause removal (with breath padding & undo snapshot)
 *  - Dialogue-aligned shot trimming (timestamps vs deterministic 4.0 CJK chars/sec estimate)
 *  - Subtitle (S1) & BGM (A2) auto-track placement (trim/loop, fade, ducking, loudnorm)
 */
(function initReelNodeSmartRoughCut() {
  'use strict';

  const STORAGE_KEY_SNAPSHOT = 'reelnode_rough_cut_undo_v1';
  const MIN_DUR = 0.1;

  const BGM_PRESETS = [
    { id: 'light_suspense', label: '轻悬疑脉冲', freqBase: 110.0, freqHarmonic: 164.81, freqPulse: 220.0, pulseHz: 2.0, lowpassHz: 780, durationSec: 12 },
    { id: 'warm_narrative', label: '暖调叙事', freqBase: 130.81, freqHarmonic: 196.0, freqPulse: 261.63, pulseHz: 0.75, lowpassHz: 920, durationSec: 12 },
    { id: 'tense_drive', label: '紧张推进', freqBase: 146.83, freqHarmonic: 174.61, freqPulse: 293.66, pulseHz: 3.2, lowpassHz: 1100, durationSec: 12 },
  ];

  function getBgmPreset(id) {
    return BGM_PRESETS.find((pr) => pr.id === String(id || '').trim()) || BGM_PRESETS[0];
  }

  const DEMO_TIMESTAMPS_SHOTS = [
    {
      id: 'shot_rc_1',
      title: '镜头 1 · 雨夜街角',
      durationSec: 6.0,
      sourceMaxDurationSec: 6.0,
      speaker: '林晚',
      dialogue: '你终于来了，我等了整整一夜。',
      dialogueStartSec: 0.7,
      dialogueEndSec: 3.9,
      silenceIntervals: [
        { startSec: 0.0, endSec: 0.72 },
        { startSec: 4.05, endSec: 6.0 },
      ],
    },
    {
      id: 'shot_rc_2',
      title: '镜头 2 · 霓虹回眸',
      durationSec: 5.5,
      sourceMaxDurationSec: 5.5,
      speaker: '陆沉',
      lines: [
        { id: 's2_l1', text: '合同已经签好，', startSec: 0.4, endSec: 2.3, speaker: '陆沉' },
        { id: 's2_l2', text: '现在没有退路。', startSec: 1.9, endSec: 3.7, speaker: '陆沉' },
      ],
      silenceIntervals: [{ startSec: 4.4, endSec: 5.5 }],
    },
    {
      id: 'shot_rc_3',
      title: '镜头 3 · 车窗雨幕',
      durationSec: 5.0,
      sourceMaxDurationSec: 5.0,
      speaker: '林晚',
      dialogue: '那就让这场雨，替我们记住今晚。',
      dialogueStartSec: 0.5,
      dialogueEndSec: 3.8,
      silenceIntervals: [{ startSec: 0.0, endSec: 0.55 }],
    },
  ];

  const DEMO_ESTIMATED_SHOTS = [
    { id: 'shot_est_1', title: '镜头 1 · 开场独白', durationSec: 6.0, sourceMaxDurationSec: 6.0, speaker: '林晚', dialogue: '这座城市从不眠，而真相往往藏在雨夜里。' },
    { id: 'shot_est_2', title: '镜头 2 · 对峙瞬间', durationSec: 5.5, sourceMaxDurationSec: 5.5, speaker: '陆沉', dialogue: '别再回头看，我们已经走得太远。' },
    { id: 'shot_est_3', title: '镜头 3 · 尾声留白', durationSec: 5.0, sourceMaxDurationSec: 5.0, speaker: '林晚', dialogue: '明天天亮前，给我一个答案。' },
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

  function dbToLinear(db) {
    const n = Number(db);
    return Number.isFinite(n) ? round3(Math.pow(10, n / 20)) : 1;
  }

  function isBackendAvailable() {
    return window.location.protocol === 'http:' || window.location.protocol === 'https:';
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function estimateDialogueDurationSec(text, charsPerSec, bufferSec) {
    const clean = String(text || '').trim();
    if (!clean) return 0;
    const cjk = (clean.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
    const nonCjk = clean.replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, ' ').replace(/[，。！？；：、“”‘’（）()\[\]{}.,!?;:'"…—-]/g, ' ').trim();
    const words = nonCjk ? nonCjk.split(/\s+/).filter(Boolean).length : 0;
    const eff = cjk + words * 1.6;
    return round3(Math.max(MIN_DUR, eff / charsPerSec + bufferSec));
  }

  function mergeIntervals(list) {
    const sorted = (list || [])
      .map((w) => ({ startSec: round3(Math.max(0, w.startSec)), endSec: round3(Math.max(0, w.endSec)) }))
      .filter((w) => w.endSec > w.startSec)
      .sort((a, b) => a.startSec - b.startSec);
    const out = [];
    for (const cur of sorted) {
      const prev = out[out.length - 1];
      if (prev && cur.startSec <= prev.endSec + 1e-6) {
        prev.endSec = round3(Math.max(prev.endSec, cur.endSec));
      } else {
        out.push({ ...cur });
      }
    }
    return out;
  }

  // Offline deterministic planner mirroring src/core/smartRoughCut.js
  function computeOfflinePlan(shots, params, bgmDurationSec) {
    const paddingSec = round3(params.paddingMs / 1000);
    const alignedShots = [];
    const alignedLines = [];
    const conflictsResolved = [];
    const warnings = [];
    let cursor = 0;
    let timestampCount = 0;
    let estimatedCount = 0;
    let originalDurationSec = 0;

    shots.forEach((shot, i) => {
      const shotId = String(shot.id || shot.shotId || `shot_${i + 1}`);
      const label = String(shot.title || shot.label || `镜头 ${i + 1}`);
      const origDur = round3(Math.max(MIN_DUR, Number(shot.durationSec || shot.duration || 4)));
      const sourceMax = round3(Math.max(origDur, Number(shot.sourceMaxDurationSec || origDur)));
      originalDurationSec = round3(originalDurationSec + origDur);

      const rawLines = Array.isArray(shot.lines) && shot.lines.length
        ? shot.lines.map((l, li) => ({
            id: l.id || `${shotId}_l${li + 1}`,
            text: String(l.text || l.dialogue || '').trim(),
            speaker: String(l.speaker || shot.speaker || ''),
            startSec: l.startSec !== undefined && l.startSec !== null ? Number(l.startSec) : null,
            endSec: l.endSec !== undefined && l.endSec !== null ? Number(l.endSec) : null,
          })).filter((l) => l.text)
        : (shot.dialogue
            ? [{
                id: `${shotId}_l1`,
                text: String(shot.dialogue).trim(),
                speaker: String(shot.speaker || ''),
                startSec: shot.dialogueStartSec !== undefined ? Number(shot.dialogueStartSec) : null,
                endSec: shot.dialogueEndSec !== undefined ? Number(shot.dialogueEndSec) : null,
              }]
            : []);

      const localLines = rawLines.map((l, li) => {
        if (Number.isFinite(l.startSec) && Number.isFinite(l.endSec) && l.endSec > l.startSec) {
          timestampCount += 1;
          return { ...l, localStart: round3(l.startSec), localEnd: round3(l.endSec), durationSec: round3(l.endSec - l.startSec), timingSource: 'timestamp', li };
        }
        estimatedCount += 1;
        const est = estimateDialogueDurationSec(l.text, 4.0, 0.25);
        return { ...l, localStart: null, localEnd: null, durationSec: est, timingSource: 'estimated', li };
      }).sort((a, b) => {
        if (a.localStart !== null && b.localStart !== null) return a.localStart - b.localStart;
        if (a.localStart !== null) return -1;
        if (b.localStart !== null) return 1;
        return a.li - b.li;
      });

      let lineCursor = 0;
      const resolved = [];
      for (const ln of localLines) {
        let s = ln.localStart !== null ? ln.localStart : lineCursor;
        let d = ln.durationSec;
        if (s < lineCursor - 0.001) {
          const shift = round3(lineCursor - s);
          conflictsResolved.push({ type: 'line_overlap_shifted', shotId, detail: `${shotId} 台词「${ln.text.slice(0, 10)}」重叠，顺延 +${shift}s` });
          s = lineCursor;
        }
        let e = round3(s + d);
        if (e > sourceMax + 0.001) {
          e = sourceMax;
          d = round3(Math.max(MIN_DUR, e - s));
          conflictsResolved.push({ type: 'line_clamped_to_source', shotId, detail: `${shotId} 台词超出源时长，钳制至 ${e}s` });
          warnings.push(`镜头 ${shotId} 台词已钳制到源时长 ${e}s`);
        }
        lineCursor = e;
        resolved.push({ ...ln, localStart: round3(s), localEnd: round3(e), durationSec: d });
      }

      let sourceInSec = 0;
      let sourceOutSec = origDur;
      if (resolved.length) {
        sourceInSec = round3(Math.max(0, resolved[0].localStart - paddingSec));
        sourceOutSec = round3(Math.min(sourceMax, Math.max(sourceInSec + MIN_DUR, resolved[resolved.length - 1].localEnd + paddingSec)));
      }
      // Tighten based on silence intervals exceeding minSilenceSec
      if (Array.isArray(shot.silenceIntervals)) {
        for (const sil of shot.silenceIntervals) {
          const sd = (sil.endSec || 0) - (sil.startSec || 0);
          if (sd < params.minSilenceSec) continue;
          if (sil.startSec <= 0.001) {
            sourceInSec = round3(Math.max(sourceInSec, Math.max(0, sil.endSec - paddingSec)));
          }
          if (sil.endSec >= sourceMax - 0.001) {
            sourceOutSec = round3(Math.min(sourceOutSec, Math.max(sourceInSec + MIN_DUR, sil.startSec + paddingSec)));
          }
        }
      }

      const dur = round3(Math.max(MIN_DUR, sourceOutSec - sourceInSec));
      const shotStart = round3(cursor);
      const shotEnd = round3(shotStart + dur);
      alignedShots.push({
        shotId,
        label,
        sourceRef: shot.videoPath || `shot:${shotId}`,
        startSec: shotStart,
        endSec: shotEnd,
        durationSec: dur,
        sourceInSec,
        sourceOutSec,
        sourceMaxDurationSec: sourceMax,
      });

      for (const ln of resolved) {
        const tlStart = round3(clamp(shotStart + (ln.localStart - sourceInSec), shotStart, shotEnd));
        const tlEnd = round3(clamp(shotStart + (ln.localEnd - sourceInSec), Math.min(shotEnd, tlStart + MIN_DUR), shotEnd));
        alignedLines.push({
          id: ln.id,
          shotId,
          text: ln.text,
          speaker: ln.speaker,
          startSec: tlStart,
          endSec: tlEnd,
          durationSec: round3(Math.max(MIN_DUR, tlEnd - tlStart)),
          sourceInSec: ln.localStart,
          sourceOutSec: ln.localEnd,
          timingSource: ln.timingSource,
        });
      }
      cursor = shotEnd;
    });

    const totalDurationSec = round3(cursor);
    const savedSec = round3(Math.max(0, originalDurationSec - totalDurationSec));
    const fitAction = params.bgmMode === 'loop'
      ? 'loop'
      : params.bgmMode === 'trim'
        ? 'trim'
        : (bgmDurationSec && bgmDurationSec < totalDurationSec - 0.05 ? 'loop' : 'trim');

    const subtitleClips = params.autoSubtitles
      ? alignedLines
          .map((l, idx) => {
            let s = round3(Math.max(0, Number(l.startSec) || 0));
            let d = round3(Math.max(MIN_DUR, Number(l.durationSec) || MIN_DUR));
            if (totalDurationSec > 0) {
              if (s >= totalDurationSec) s = round3(Math.max(0, totalDurationSec - MIN_DUR));
              if (s + d > totalDurationSec) d = round3(Math.max(MIN_DUR, totalDurationSec - s));
            }
            return { raw: l, idx, s, d };
          })
          .sort((a, b) => a.s - b.s || a.idx - b.idx)
          .map(({ raw: l, idx, s, d }) => ({
            id: `sub_${l.id || idx + 1}`,
            trackId: 'track_sub_1',
            startSec: s,
            durationSec: d,
            sourceInSec: 0,
            sourceOutSec: d,
            label: l.text,
            text: l.text,
            speaker: l.speaker || '',
            shotId: l.shotId,
            sourceRef: `shot:${l.shotId}`,
            locked: false,
            muted: false,
          }))
      : [];

    const voiceClips = alignedLines.map((l, idx) => ({
      id: `vox_${l.id || idx + 1}`,
      trackId: 'track_voice_1',
      startSec: l.startSec,
      durationSec: l.durationSec,
      sourceInSec: l.sourceInSec,
      sourceOutSec: l.sourceOutSec,
      label: l.speaker ? `${l.speaker}: ${l.text.slice(0, 12)}` : l.text.slice(0, 14),
      speaker: l.speaker || '',
      shotId: l.shotId,
      sourceRef: `voice:${l.shotId}`,
      locked: false,
      muted: false,
    }));

    const chosenPreset = params.bgmSourceType === 'preset' ? getBgmPreset(params.bgmPreset) : null;
    const bgmSourceRef = params.bgmPath
      ? params.bgmPath
      : (chosenPreset ? `bgm:preset:${chosenPreset.id}` : 'bgm:preset:light_suspense');
    const bgmTitle = params.bgmLabel
      || (chosenPreset ? `BGM · ${chosenPreset.label}` : '主背景音乐 (BGM)');
    const bgmClip = totalDurationSec > 0 ? {
      id: 'bgm_auto_main',
      trackId: 'track_bgm_1',
      startSec: 0,
      durationSec: totalDurationSec,
      sourceInSec: 0,
      sourceOutSec: totalDurationSec,
      label: `${bgmTitle} (${fitAction === 'loop' ? '循环' : '裁切'})`,
      sourceRef: bgmSourceRef,
      locked: false,
      muted: false,
      roughCutBgm: {
        fitAction,
        bgmMode: params.bgmMode,
        bgmPreset: chosenPreset ? chosenPreset.id : null,
        bgmSourceType: params.bgmSourceType || 'preset',
        bgmLabel: bgmTitle,
        fadeInSec: round3(Math.min(params.fadeInSec, totalDurationSec / 2)),
        fadeOutSec: round3(Math.min(params.fadeOutSec, totalDurationSec / 2)),
        volume: params.bgmVolume,
        duckingEnabled: params.duckingEnabled,
        duckingDb: -10,
        duckingLinear: dbToLinear(-10),
        duckingWindows: params.duckingEnabled ? mergeIntervals(alignedLines) : [],
        loudnormEnabled: params.loudnormEnabled,
        loudnormI: -16,
        loudnormTP: -1.5,
        loudnormLRA: 11,
      },
    } : null;

    return {
      ok: true,
      params,
      beforeSummary: { shotCount: shots.length, durationSec: originalDurationSec },
      afterSummary: {
        shotCount: alignedShots.length,
        durationSec: totalDurationSec,
        savedSec,
        savedRatio: originalDurationSec > 0 ? round3(savedSec / originalDurationSec) : 0,
        subtitleCount: subtitleClips.length,
        voiceCount: voiceClips.length,
        hasBgm: Boolean(bgmClip),
        bgmFitAction: fitAction,
      },
      timingSummary: { timestampCount, estimatedCount },
      conflictsResolved,
      warnings,
      alignedShots,
      alignedLines,
      subtitleClips,
      voiceClips,
      bgmClip,
    };
  }

  let lastPlan = null;
  let undoSnapshot = null;
  let localBgmObjectUrl = '';
  let localBgmFileName = '';

  const audioEngine = {
    ctx: null,
    masterGain: null,
    filter: null,
    osc1: null,
    osc2: null,
    osc3: null,
    lfo: null,
    lfoGain: null,
    htmlAudio: null,
    mode: 'none', // 'webaudio' | 'html' | 'none'
    activePresetId: '',
    auditioning: false,
    playing: false,
  };

  function ensureAudioCtx() {
    if (audioEngine.ctx) return audioEngine.ctx;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    try {
      audioEngine.ctx = new AudioCtx();
    } catch {
      return null;
    }
    return audioEngine.ctx;
  }

  function stopBgmPlayback() {
    if (audioEngine.osc1) { try { audioEngine.osc1.stop(); } catch {} audioEngine.osc1 = null; }
    if (audioEngine.osc2) { try { audioEngine.osc2.stop(); } catch {} audioEngine.osc2 = null; }
    if (audioEngine.osc3) { try { audioEngine.osc3.stop(); } catch {} audioEngine.osc3 = null; }
    if (audioEngine.lfo) { try { audioEngine.lfo.stop(); } catch {} audioEngine.lfo = null; }
    if (audioEngine.htmlAudio) {
      try { audioEngine.htmlAudio.pause(); } catch {}
    }
    audioEngine.playing = false;
    audioEngine.mode = 'none';
    audioEngine.auditioning = false;
    const btn = document.getElementById('rcBtnAuditionBgm');
    if (btn) {
      btn.classList.remove('playing');
      btn.textContent = '试听 BGM';
    }
  }

  function startWebAudioPreset(presetId, targetGain) {
    const preset = getBgmPreset(presetId);
    const ctx = ensureAudioCtx();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    if (audioEngine.playing && audioEngine.mode === 'webaudio' && audioEngine.activePresetId === preset.id) {
      if (audioEngine.masterGain) {
        audioEngine.masterGain.gain.setTargetAtTime(Math.max(0, Math.min(1, targetGain)) * 0.28, ctx.currentTime, 0.06);
      }
      return true;
    }
    stopBgmPlayback();

    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(Math.max(0, Math.min(1, targetGain)) * 0.28, ctx.currentTime);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(preset.lowpassHz, ctx.currentTime);

    const osc1 = ctx.createOscillator();
    osc1.type = preset.id === 'warm_narrative' ? 'sine' : 'triangle';
    osc1.frequency.setValueAtTime(preset.freqBase, ctx.currentTime);

    const osc2 = ctx.createOscillator();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(preset.freqHarmonic, ctx.currentTime);

    const osc3 = ctx.createOscillator();
    osc3.type = preset.id === 'tense_drive' ? 'sawtooth' : 'sine';
    osc3.frequency.setValueAtTime(preset.freqPulse, ctx.currentTime);

    const osc1Gain = ctx.createGain(); osc1Gain.gain.value = 0.45;
    const osc2Gain = ctx.createGain(); osc2Gain.gain.value = 0.30;
    const osc3Gain = ctx.createGain(); osc3Gain.gain.value = 0.14;

    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(preset.pulseHz, ctx.currentTime);
    const lfoGain = ctx.createGain();
    lfoGain.gain.setValueAtTime(0.08, ctx.currentTime);
    lfo.connect(lfoGain);
    lfoGain.connect(osc3Gain.gain);

    osc1.connect(osc1Gain).connect(filter);
    osc2.connect(osc2Gain).connect(filter);
    osc3.connect(osc3Gain).connect(filter);
    filter.connect(masterGain).connect(ctx.destination);

    osc1.start();
    osc2.start();
    osc3.start();
    lfo.start();

    audioEngine.masterGain = masterGain;
    audioEngine.filter = filter;
    audioEngine.osc1 = osc1;
    audioEngine.osc2 = osc2;
    audioEngine.osc3 = osc3;
    audioEngine.lfo = lfo;
    audioEngine.lfoGain = lfoGain;
    audioEngine.mode = 'webaudio';
    audioEngine.activePresetId = preset.id;
    audioEngine.playing = true;
    return true;
  }

  function startHtmlAudioUrl(url, targetGain) {
    if (!url) return false;
    if (!audioEngine.htmlAudio) {
      audioEngine.htmlAudio = new Audio();
      audioEngine.htmlAudio.loop = true;
      audioEngine.htmlAudio.preload = 'auto';
    }
    const a = audioEngine.htmlAudio;
    if (a.src !== url) a.src = url;
    a.volume = Math.max(0, Math.min(1, targetGain));
    if (audioEngine.mode === 'webaudio') {
      if (audioEngine.osc1) { try { audioEngine.osc1.stop(); } catch {} audioEngine.osc1 = null; }
      if (audioEngine.osc2) { try { audioEngine.osc2.stop(); } catch {} audioEngine.osc2 = null; }
      if (audioEngine.osc3) { try { audioEngine.osc3.stop(); } catch {} audioEngine.osc3 = null; }
      if (audioEngine.lfo) { try { audioEngine.lfo.stop(); } catch {} audioEngine.lfo = null; }
    }
    a.play().catch(() => {});
    audioEngine.mode = 'html';
    audioEngine.playing = true;
    return true;
  }

  function updateAudioGain(targetGain) {
    const g = Math.max(0, Math.min(1, targetGain));
    if (audioEngine.mode === 'webaudio' && audioEngine.masterGain && audioEngine.ctx) {
      audioEngine.masterGain.gain.setTargetAtTime(g * 0.28, audioEngine.ctx.currentTime, 0.05);
    } else if (audioEngine.mode === 'html' && audioEngine.htmlAudio) {
      audioEngine.htmlAudio.volume = g;
    }
  }

  function resolveCurrentBgmSelection(panel) {
    const selEl = panel ? panel.querySelector('#rcBgmPreset') : document.getElementById('rcBgmPreset');
    const urlEl = panel ? panel.querySelector('#rcBgmCustomUrl') : document.getElementById('rcBgmCustomUrl');
    const val = selEl ? selEl.value : 'light_suspense';
    if (val === 'custom_url') {
      const customUrl = urlEl ? urlEl.value.trim() : '';
      return { bgmSourceType: 'url', bgmPreset: '', bgmPath: customUrl, bgmLabel: customUrl ? `自定义 BGM (${customUrl.slice(0, 22)})` : '自定义 BGM URL' };
    }
    if (val === 'local_file') {
      return { bgmSourceType: 'local', bgmPreset: '', bgmPath: localBgmObjectUrl || '', bgmLabel: localBgmFileName ? `本地 BGM · ${localBgmFileName}` : '本地音频文件' };
    }
    const preset = getBgmPreset(val);
    return { bgmSourceType: 'preset', bgmPreset: preset.id, bgmPath: '', bgmLabel: `BGM · ${preset.label}` };
  }

  function updateDuckIndicator(panel, isDucked, baseVol, effVol) {
    const el = panel ? panel.querySelector('#rcAudioDuckIndicator') : document.getElementById('rcAudioDuckIndicator');
    if (!el) return;
    const basePct = Math.round(clamp(baseVol, 0, 1) * 100);
    const effPct = Math.round(clamp(effVol, 0, 1) * 100);
    if (isDucked) {
      el.textContent = `对白 100% | BGM ${effPct}% (闪避自 ${basePct}%)`;
      el.className = 'rn-rc-duck-indicator ducking';
    } else {
      el.textContent = `对白 待机 | BGM ${basePct}%`;
      el.className = 'rn-rc-duck-indicator';
    }
  }

  try {
    const savedSnap = localStorage.getItem(STORAGE_KEY_SNAPSHOT);
    if (savedSnap) undoSnapshot = JSON.parse(savedSnap);
  } catch {
    // ignore storage errors
  }

  function saveSnapshot(snap) {
    undoSnapshot = snap;
    try {
      if (snap) localStorage.setItem(STORAGE_KEY_SNAPSHOT, JSON.stringify(snap));
      else localStorage.removeItem(STORAGE_KEY_SNAPSHOT);
    } catch {
      // ignore storage errors
    }
  }

  function readParams(panel) {
    const volRange = panel.querySelector('#rcBgmVolRange');
    const volVal = volRange ? clamp(Number(volRange.value) / 100, 0, 1) : 0.22;
    const sel = resolveCurrentBgmSelection(panel);
    return {
      silenceThresholdDb: Number(panel.querySelector('#rcThresholdDb').value) || -32,
      minSilenceSec: Number(panel.querySelector('#rcMinSilence').value) || 0.45,
      minKeepSpeechSec: Number(panel.querySelector('#rcMinKeep').value) || 0.25,
      paddingMs: Number(panel.querySelector('#rcPaddingMs').value) || 80,
      autoSubtitles: panel.querySelector('#rcAutoSubs').checked,
      bgmMode: panel.querySelector('#rcBgmMode').value || 'auto',
      bgmSourceType: sel.bgmSourceType,
      bgmPreset: sel.bgmPreset,
      bgmPath: sel.bgmPath,
      bgmLabel: sel.bgmLabel,
      fadeInSec: Number(panel.querySelector('#rcFadeIn').value) || 0,
      fadeOutSec: Number(panel.querySelector('#rcFadeOut').value) || 0,
      bgmVolume: round3(volVal),
      duckingEnabled: panel.querySelector('#rcDucking').checked,
      loudnormEnabled: panel.querySelector('#rcLoudnorm').checked,
    };
  }

  function getSelectedShots(panel) {
    const src = panel.querySelector('#rcShotSource').value;
    if (src === 'demo_estimated') return DEMO_ESTIMATED_SHOTS;
    if (src === 'current_project') {
      const ed = window.ReelNodeTimelineEditor;
      if (ed && typeof ed.getShots === 'function') {
        const shots = ed.getShots();
        if (Array.isArray(shots) && shots.length) return shots;
      }
    }
    return DEMO_TIMESTAMPS_SHOTS;
  }

  function renderSummary(panel, plan, errMsg) {
    const box = panel.querySelector('#rcSummaryBox');
    const tag = panel.querySelector('#rcTimingTag');
    const btnApply = panel.querySelector('#rcBtnApply');
    const btnUndo = panel.querySelector('#rcBtnUndo');
    btnUndo.disabled = !undoSnapshot;

    if (errMsg) {
      box.innerHTML = `<span class="rn-rc-error">错误：${escapeHtml(errMsg)}</span>`;
      btnApply.disabled = true;
      return;
    }
    if (!plan || !plan.ok) {
      box.textContent = '选择分镜来源与参数后，点击「预览粗剪」查看去停顿、台词对齐与字幕/BGM 铺轨结果。';
      btnApply.disabled = true;
      return;
    }

    const tsCount = plan.timingSummary?.timestampCount || 0;
    const estCount = plan.timingSummary?.estimatedCount || 0;
    tag.textContent = `实测时间戳 ${tsCount} / 确定性估算 ${estCount}`;
    tag.className = estCount > 0 ? 'rn-rc-tag warn' : 'rn-rc-tag';

    const conflicts = plan.conflictsResolved || [];
    const bgmLabel = plan.afterSummary?.bgmFitAction === 'loop' ? '循环适配' : (plan.afterSummary?.bgmFitAction === 'trim' ? '裁切适配' : '等长');
    const pct = Math.round((plan.afterSummary?.savedRatio || 0) * 100);
    box.innerHTML =
      `<span>裁剪前 <strong>${plan.beforeSummary.durationSec.toFixed(2)}s</strong></span>` +
      `<span>→ 裁剪后 <strong>${plan.afterSummary.durationSec.toFixed(2)}s</strong></span>` +
      `<span class="rn-rc-saved">节省 ${plan.afterSummary.savedSec.toFixed(2)}s (${pct}%)</span>` +
      `<span>字幕 <strong>${plan.afterSummary.subtitleCount}</strong> 条</span>` +
      `<span>BGM <strong>${bgmLabel}</strong></span>` +
      (conflicts.length
        ? `<span class="rn-rc-conflicts">已处理冲突 ${conflicts.length} 处：${escapeHtml(conflicts.map((c) => c.detail).join('；'))}</span>`
        : '<span>无重叠冲突</span>');
    btnApply.disabled = false;
  }

  async function runPreview(panel) {
    const params = readParams(panel);
    const shots = getSelectedShots(panel);
    const bgmDurationSec = 8.0;

    if (isBackendAvailable()) {
      try {
        const resp = await fetch('/api/timeline/rough-cut/plan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectId: 'default',
            shots,
            params,
            bgmPreset: params.bgmPreset || undefined,
            bgmPath: params.bgmPath || undefined,
            bgmLabel: params.bgmLabel || undefined,
            bgmDurationSec,
          }),
        });
        const data = await resp.json();
        if (data && data.ok) {
          lastPlan = data;
          renderSummary(panel, lastPlan, null);
          return;
        }
        renderSummary(panel, null, data?.error || '规划失败');
        return;
      } catch {
        // offline fallback
      }
    }

    lastPlan = computeOfflinePlan(shots, params, bgmDurationSec);
    renderSummary(panel, lastPlan, null);
  }

  async function runApply(panel) {
    const ed = window.ReelNodeTimelineEditor;
    if (!ed || !lastPlan || !lastPlan.ok) return;
    const prevState = ed.getState();
    saveSnapshot(prevState);

    if (isBackendAvailable()) {
      try {
        const resp = await fetch('/api/timeline/rough-cut/apply', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ projectId: prevState.projectId || 'default', timeline: prevState, plan: lastPlan }),
        });
        const data = await resp.json();
        if (data && data.ok && data.timeline) {
          ed.setState(data.timeline, {
            persist: false,
            status: `已应用智能粗剪（节省 ${lastPlan.afterSummary.savedSec.toFixed(2)}s），可点击「撤销/恢复」回退。`,
          });
          renderSummary(panel, lastPlan, null);
          return;
        }
      } catch {
        // offline fallback
      }
    }

    const vClips = (lastPlan.alignedShots || []).map((s, idx) => ({
      id: `vid_${s.shotId || idx + 1}`,
      trackId: 'track_video_1',
      startSec: s.startSec,
      durationSec: s.durationSec,
      sourceInSec: s.sourceInSec,
      sourceOutSec: s.sourceOutSec,
      sourceMaxDurationSec: s.sourceMaxDurationSec,
      label: s.label,
      shotId: s.shotId,
      sourceRef: s.sourceRef,
      locked: false,
      muted: false,
    }));
    const nextState = {
      ...prevState,
      playheadSec: 0,
      clips: [
        ...vClips,
        ...(lastPlan.voiceClips || []),
        ...(lastPlan.bgmClip ? [lastPlan.bgmClip] : []),
        ...(lastPlan.subtitleClips || []),
      ],
      roughCutMeta: {
        appliedAt: new Date().toISOString(),
        savedSec: lastPlan.afterSummary.savedSec,
        timingSummary: lastPlan.timingSummary,
      },
    };
    ed.setState(nextState, {
      status: `已应用智能粗剪（节省 ${lastPlan.afterSummary.savedSec.toFixed(2)}s），可点击「撤销/恢复」回退。`,
    });
    renderSummary(panel, lastPlan, null);
  }

  function runUndo(panel) {
    const ed = window.ReelNodeTimelineEditor;
    if (!ed || !undoSnapshot) return;
    ed.setState(undoSnapshot, {
      status: '已撤销智能粗剪，恢复原时间线。',
    });
    saveSnapshot(null);
    renderSummary(panel, lastPlan, null);
  }

  function injectIntoModal(modal) {
    if (!modal || modal.querySelector('#smartRoughCutPanel')) return;
    const toolbar = modal.querySelector('.rn-tl-toolbar');
    const bottom = modal.querySelector('.rn-tl-bottom');
    if (!toolbar || !bottom) return;

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.id = 'btnSmartRoughCutToggle';
    toggleBtn.className = 'rn-tl-btn rn-rc-toggle-btn';
    toggleBtn.textContent = '智能粗剪';
    const importBtn = toolbar.querySelector('#tlBtnImportSubs');
    if (importBtn && importBtn.nextSibling) {
      toolbar.insertBefore(toggleBtn, importBtn.nextSibling);
    } else {
      toolbar.appendChild(toggleBtn);
    }

    const panel = document.createElement('section');
    panel.id = 'smartRoughCutPanel';
    panel.className = 'rn-rc-panel';
    panel.setAttribute('aria-label', '智能粗剪（确定性）');
    panel.innerHTML = `
      <div class="rn-rc-head">
        <div class="rn-rc-title-group">
          <span class="rn-rc-title">智能粗剪 · 确定性管线</span>
          <span class="rn-rc-tag" id="rcTimingTag">待预览</span>
        </div>
        <div class="rn-rc-actions">
          <label class="rn-rc-field">素材
            <select id="rcShotSource">
              <option value="demo_timestamps">演示样本（含实测时间戳+重叠冲突）</option>
              <option value="demo_estimated">演示样本（无时间戳·语速估算）</option>
              <option value="current_project">当前画布分镜/台词</option>
            </select>
          </label>
          <button type="button" class="rn-tl-btn primary" id="rcBtnPreview">预览粗剪</button>
          <button type="button" class="rn-tl-btn active" id="rcBtnApply" disabled>应用到时间线</button>
          <button type="button" class="rn-tl-btn" id="rcBtnUndo" disabled>撤销/恢复原时间线</button>
        </div>
      </div>

      <div class="rn-rc-grid">
        <div class="rn-rc-card">
          <div class="rn-rc-card-title">自动去停顿 & 台词对齐裁镜</div>
          <div class="rn-rc-row">
            <label class="rn-rc-field">阈值(dB) <input type="number" id="rcThresholdDb" min="-80" max="-1" step="1" value="-32" /></label>
            <label class="rn-rc-field">最短停顿(s) <input type="number" id="rcMinSilence" min="0.05" max="10" step="0.05" value="0.45" /></label>
            <label class="rn-rc-field">最短保留(s) <input type="number" id="rcMinKeep" min="0.05" max="10" step="0.05" value="0.25" /></label>
            <label class="rn-rc-field">气口(ms) <input type="number" id="rcPaddingMs" min="0" max="1000" step="10" value="80" /></label>
          </div>
        </div>

        <div class="rn-rc-card">
          <div class="rn-rc-card-title">字幕(S1) & BGM(A2) 自动铺轨</div>
          <div class="rn-rc-row">
            <label class="rn-rc-field"><input type="checkbox" id="rcAutoSubs" checked /> 字幕铺轨</label>
            <label class="rn-rc-field">BGM预设
              <select id="rcBgmPreset">
                <option value="light_suspense">轻悬疑脉冲</option>
                <option value="warm_narrative">暖调叙事</option>
                <option value="tense_drive">紧张推进</option>
                <option value="custom_url">自定义音频 URL</option>
                <option value="local_file">本地音频文件</option>
              </select>
            </label>
            <label class="rn-rc-field">适配
              <select id="rcBgmMode">
                <option value="auto">自动适配</option>
                <option value="trim">超出裁切</option>
                <option value="loop">不足循环</option>
              </select>
            </label>
            <button type="button" class="rn-tl-btn rn-rc-audition-btn" id="rcBtnAuditionBgm">试听 BGM</button>
          </div>
          <div class="rn-rc-bgm-extra">
            <label class="rn-rc-field">音量
              <input type="range" id="rcBgmVolRange" min="0" max="100" step="1" value="22" />
              <span class="rn-rc-vol-label" id="rcBgmVolLabel">22%</span>
            </label>
            <label class="rn-rc-field">淡入(s) <input type="number" id="rcFadeIn" min="0" max="10" step="0.1" value="0.8" /></label>
            <label class="rn-rc-field">淡出(s) <input type="number" id="rcFadeOut" min="0" max="10" step="0.1" value="1.2" /></label>
            <label class="rn-rc-field"><input type="checkbox" id="rcDucking" checked /> 人声Ducking</label>
            <label class="rn-rc-field"><input type="checkbox" id="rcLoudnorm" checked /> Loudnorm</label>
          </div>
          <div class="rn-rc-bgm-extra">
            <label class="rn-rc-field" id="rcBgmUrlWrap" style="display:none;">URL <input type="url" id="rcBgmCustomUrl" placeholder="https://.../bgm.mp3" /></label>
            <label class="rn-tl-btn rn-rc-file-btn" id="rcBgmFileWrap" style="display:none;">选择本地音频<input type="file" id="rcBgmLocalFile" accept="audio/*" /></label>
            <span class="rn-rc-duck-indicator" id="rcAudioDuckIndicator">对白 待机 | BGM 22%</span>
          </div>
        </div>
      </div>

      <div class="rn-rc-summary" id="rcSummaryBox">选择分镜来源与参数后，点击「预览粗剪」查看去停顿、台词对齐与字幕/BGM 铺轨结果。</div>
    `;

    bottom.parentNode.insertBefore(panel, bottom);

    toggleBtn.addEventListener('click', () => {
      const open = panel.classList.toggle('open');
      toggleBtn.classList.toggle('active', open);
    });
    panel.querySelector('#rcBtnPreview').addEventListener('click', () => runPreview(panel));
    panel.querySelector('#rcBtnApply').addEventListener('click', () => runApply(panel));
    panel.querySelector('#rcBtnUndo').addEventListener('click', () => runUndo(panel));

    const presetSel = panel.querySelector('#rcBgmPreset');
    const urlWrap = panel.querySelector('#rcBgmUrlWrap');
    const fileWrap = panel.querySelector('#rcBgmFileWrap');
    const volRange = panel.querySelector('#rcBgmVolRange');
    const volLabel = panel.querySelector('#rcBgmVolLabel');
    const auditionBtn = panel.querySelector('#rcBtnAuditionBgm');
    const localFileInput = panel.querySelector('#rcBgmLocalFile');

    const syncBgmSourceUi = () => {
      const v = presetSel.value;
      urlWrap.style.display = v === 'custom_url' ? 'inline-flex' : 'none';
      fileWrap.style.display = v === 'local_file' ? 'inline-flex' : 'none';
    };
    syncBgmSourceUi();

    presetSel.addEventListener('change', () => {
      syncBgmSourceUi();
      const params = readParams(panel);
      if (audioEngine.playing) {
        if (params.bgmSourceType === 'preset') {
          startWebAudioPreset(params.bgmPreset, params.bgmVolume);
        } else if (params.bgmPath) {
          startHtmlAudioUrl(params.bgmPath, params.bgmVolume);
        }
      }
      updateDuckIndicator(panel, false, params.bgmVolume, params.bgmVolume);
    });

    localFileInput.addEventListener('change', () => {
      const file = localFileInput.files && localFileInput.files[0];
      if (!file) return;
      if (localBgmObjectUrl) {
        try { URL.revokeObjectURL(localBgmObjectUrl); } catch {}
      }
      localBgmObjectUrl = URL.createObjectURL(file);
      localBgmFileName = file.name;
      if (audioEngine.playing) {
        startHtmlAudioUrl(localBgmObjectUrl, readParams(panel).bgmVolume);
      }
    });

    volRange.addEventListener('input', () => {
      const pct = Math.round(clamp(Number(volRange.value), 0, 100));
      volLabel.textContent = `${pct}%`;
      const vol = pct / 100;
      updateAudioGain(vol);
      updateDuckIndicator(panel, false, vol, vol);
    });

    auditionBtn.addEventListener('click', () => {
      if (audioEngine.auditioning && audioEngine.playing) {
        stopBgmPlayback();
        return;
      }
      const params = readParams(panel);
      let ok = false;
      if (params.bgmSourceType === 'preset') {
        ok = startWebAudioPreset(params.bgmPreset, params.bgmVolume);
      } else if (params.bgmPath) {
        ok = startHtmlAudioUrl(params.bgmPath, params.bgmVolume);
      }
      if (ok) {
        audioEngine.auditioning = true;
        auditionBtn.classList.add('playing');
        auditionBtn.textContent = '停止试听';
      }
    });

    window.addEventListener('rn:timeline-render', (ev) => {
      const detail = (ev && ev.detail) || {};
      const tlState = detail.state;
      const isPlaying = Boolean(detail.isPlaying);
      if (!tlState) return;
      const bgmTrack = (tlState.tracks || []).find((tr) => tr.type === 'bgm');
      const bgmClip = (tlState.clips || []).find((c) => c.trackId === (bgmTrack ? bgmTrack.id : 'track_bgm_1') && !c.muted);
      const rc = bgmClip && bgmClip.roughCutBgm;
      const tNow = Math.max(0, Number(tlState.playheadSec) || 0);
      const params = readParams(panel);
      const baseVol = rc && rc.volume !== undefined ? clamp(Number(rc.volume), 0, 1) : params.bgmVolume;
      const duckWin = (rc && rc.duckingEnabled !== false && Array.isArray(rc.duckingWindows)) ? rc.duckingWindows : [];
      const isDucked = duckWin.some((w) => tNow >= Number(w.startSec) - 1e-6 && tNow <= Number(w.endSec) + 1e-6);
      const duckLinear = rc && Number.isFinite(Number(rc.duckingLinear)) ? Number(rc.duckingLinear) : dbToLinear(-10);
      const effVol = round3(baseVol * (isDucked ? duckLinear : 1));
      updateDuckIndicator(panel, isDucked, baseVol, effVol);

      if (isPlaying && bgmClip && !(bgmTrack && bgmTrack.muted)) {
        const srcRef = String(bgmClip.sourceRef || '');
        if (srcRef.startsWith('http') || srcRef.startsWith('blob:')) {
          startHtmlAudioUrl(srcRef, effVol);
        } else {
          const pid = (rc && rc.bgmPreset)
            || (srcRef.startsWith('bgm:preset:') ? srcRef.slice('bgm:preset:'.length) : '')
            || params.bgmPreset
            || 'light_suspense';
          startWebAudioPreset(pid, effVol);
        }
      } else if (!isPlaying && !audioEngine.auditioning && audioEngine.playing) {
        stopBgmPlayback();
      } else if (audioEngine.playing) {
        updateAudioGain(effVol);
      }
    });

    renderSummary(panel, lastPlan, null);
  }

  function boot() {
    const modal = document.getElementById('timelineEditorModal');
    if (!modal) return;
    const observer = new MutationObserver(() => {
      if (modal.querySelector('.rn-tl-dialog')) {
        injectIntoModal(modal);
      }
    });
    observer.observe(modal, { childList: true, subtree: true });
    if (modal.querySelector('.rn-tl-dialog')) injectIntoModal(modal);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  window.ReelNodeSmartRoughCut = {
    openPanel: () => {
      const modal = document.getElementById('timelineEditorModal');
      if (modal) injectIntoModal(modal);
      const panel = document.getElementById('smartRoughCutPanel');
      const btn = document.getElementById('btnSmartRoughCutToggle');
      if (panel) panel.classList.add('open');
      if (btn) btn.classList.add('active');
    },
    getLastPlan: () => lastPlan,
    getBgmPresets: () => BGM_PRESETS.slice(),
    stopBgm: stopBgmPlayback,
  };
})();
