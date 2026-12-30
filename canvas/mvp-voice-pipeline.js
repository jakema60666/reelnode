/**
 * ReelNode P2: Voice Pipeline & Dubbing QC UI Module
 * Features:
 *  - Character voice sample binding, validation, preview (<audio>), and structured dubbing instruction
 *  - Per-shot emotion markup (tag / intensity 1-5 / stress & pause cues) synced with huobaoPrompt fields
 *  - Per-shot voiceover status (unassigned / pending / ready / approved / failed), audio preview, duration check
 *  - Voice QC summary dashboard & issue list
 *  - Works offline via localStorage fallback demo state when no backend server is attached
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'reelnode_voice_pipeline_v1';
  var SUPPORTED_FORMATS = ['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac', 'webm'];
  var STATUS_OPTIONS = ['unassigned', 'pending', 'ready', 'approved', 'failed'];
  var EMOTION_OPTIONS = ['平静', '紧张', '爆发', '压抑', '喜悦', '悲伤', '惊疑', '冷峻', '温柔', '恐惧', '嘲讽', '绝望'];
  var DEFAULT_TOLERANCE_SEC = 0.5;
  var DEFAULT_TOLERANCE_RATIO = 0.2;

  var activeTab = 'overview';

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function inferFormat(url) {
    var s = String(url || '').trim();
    if (!s) return '';
    if (s.indexOf('data:') === 0) {
      var m = /^data:([^;,]+)/i.exec(s);
      if (!m) return '';
      var mime = m[1].toLowerCase();
      var map = { 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'audio/flac': 'flac', 'audio/aac': 'aac', 'audio/webm': 'webm' };
      return map[mime] || '';
    }
    var clean = s.split('#')[0].split('?')[0];
    var em = /\.([a-z0-9]{2,5})$/i.exec(clean);
    return em ? em[1].toLowerCase() : '';
  }

  function validateSample(url, label, durationSec) {
    var u = String(url || '').trim();
    if (!u) return { ok: false, availability: 'missing', format: '', warnings: ['缺少声音样本 URL'], errors: [] };
    if (!/^(https?:\/\/|data:audio\/|\/|\.\/|\.\.\/|blob:)/i.test(u)) {
      return { ok: false, availability: 'invalid', format: inferFormat(u), warnings: [], errors: ['URL 协议不受支持'] };
    }
    var fmt = inferFormat(u);
    if (fmt && SUPPORTED_FORMATS.indexOf(fmt) === -1) {
      return { ok: false, availability: 'unsupported_format', format: fmt, warnings: [], errors: ['不支持的音频格式: ' + fmt] };
    }
    var warns = [];
    if (durationSec != null && durationSec !== '' && Number(durationSec) > 0) {
      if (Number(durationSec) < 1) warns.push('样本时长 < 1s');
      if (Number(durationSec) > 60) warns.push('样本时长 > 60s');
    }
    if (!String(label || '').trim()) warns.push('建议补充样本标签');
    return { ok: true, availability: 'ready', format: fmt, warnings: warns, errors: [] };
  }

  function defaultDemoState() {
    return {
      mode: 'localStorage 演示态',
      characters: [
        {
          characterId: 'char_linmo',
          name: '林默',
          voiceSampleUrl: 'https://cdn.reelnode.local/voices/linmo_cold_bass_5s.wav',
          voiceSampleLabel: '林默 · 冷峻低音 · 5s',
          voiceSampleDurationSec: 5.2,
          dubbingInstruction: '语速:较慢 · 停顿:句尾半拍 · 音色:冷峻低音 · 气息:克制 · 重音:证据',
          dubbingConfig: { pace: '较慢', pause: '句尾半拍', timbre: '冷峻低音', breath: '克制', emphasis: '证据' },
        },
        {
          characterId: 'char_suwan',
          name: '苏晚',
          voiceSampleUrl: '',
          voiceSampleLabel: '',
          voiceSampleDurationSec: null,
          dubbingInstruction: '',
          dubbingConfig: { pace: '', pause: '', timbre: '', breath: '', emphasis: '' },
        },
      ],
      shots: [
        {
          shotId: 'S01',
          title: 'S01 · 雨夜巷口对峙',
          speakerId: 'char_linmo',
          dialogue: '别动，**证据**[[停顿:0.5s]]在我手里。',
          durationSec: 4.0,
          voiceAudioUrl: 'https://cdn.reelnode.local/dub/s01_linmo_take1.wav',
          voiceTakeId: 'take_s01_01',
          voiceStatus: 'approved',
          voiceDurationSec: 3.9,
          boundSampleUrl: 'https://cdn.reelnode.local/voices/linmo_cold_bass_5s.wav',
          boundSampleLabel: '林默 · 冷峻低音 · 5s',
          emotionMarkup: { emotion: '压抑', intensity: 4, stressWords: ['证据'], pauseMarks: ['0.5s'] },
          emotionBeat: '强度 4/5 · 压抑 · 重音:证据 · 停顿:0.5s',
          bgmPrompt: '低频脉冲悬疑弦乐，渐强后留白',
          sfx: '雨声砸铁皮、远雷',
        },
        {
          shotId: 'S02',
          title: 'S02 · 霓虹回望质问',
          speakerId: 'char_suwan',
          dialogue: '你早就知道他会回来，对吗？',
          durationSec: 3.5,
          voiceAudioUrl: '',
          voiceTakeId: '',
          voiceStatus: 'pending',
          voiceDurationSec: null,
          boundSampleUrl: '',
          boundSampleLabel: '',
          emotionMarkup: { emotion: '惊疑', intensity: 4, stressWords: ['早就'], pauseMarks: [] },
          emotionBeat: '强度 4/5 · 惊疑',
          bgmPrompt: '急促打击乐叠加高频蜂鸣',
          sfx: '急促脚步踏水声',
        },
        {
          shotId: 'S03',
          title: 'S03 · 摊牌逼近特写',
          speakerId: 'char_linmo',
          dialogue: '三分钟前他刚穿过后门，我们没时间浪费了。',
          durationSec: 3.0,
          voiceAudioUrl: 'https://cdn.reelnode.local/dub/s03_linmo_take2.wav',
          voiceTakeId: 'take_s03_02',
          voiceStatus: 'ready',
          voiceDurationSec: 4.3,
          boundSampleUrl: 'https://cdn.reelnode.local/voices/linmo_alt_urgent_4s.wav',
          boundSampleLabel: '林默 · 急促备选 · 4s',
          emotionMarkup: { emotion: '爆发', intensity: 5, stressWords: ['三分钟'], pauseMarks: ['0.3s'] },
          emotionBeat: '强度 5/5 · 爆发',
          bgmPrompt: '重低音鼓点拉满',
          sfx: '拉栓声、雨幕渐噪',
        },
      ],
    };
  }

  function loadState() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.characters) && Array.isArray(parsed.shots)) return parsed;
      }
    } catch (e) {
      // ignore localStorage errors
    }
    var demo = defaultDemoState();
    saveState(demo);
    return demo;
  }

  function saveState(st) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(st));
    } catch (e) {
      // ignore localStorage errors
    }
  }

  function runLocalQc(state) {
    var chars = state.characters || [];
    var shots = state.shots || [];
    var charMap = {};
    var issues = [];

    chars.forEach(function (c) {
      charMap[c.characterId] = c;
      var v = validateSample(c.voiceSampleUrl, c.voiceSampleLabel, c.voiceSampleDurationSec);
      if (v.availability === 'missing') {
        issues.push({ code: 'VOICE_SAMPLE_MISSING', severity: 'warn', scope: 'character', target: c.name || c.characterId, message: '角色「' + (c.name || c.characterId) + '」缺少声音样本（voiceSampleUrl）' });
      } else if (!v.ok) {
        issues.push({ code: 'VOICE_SAMPLE_INVALID', severity: 'error', scope: 'character', target: c.name || c.characterId, message: '角色「' + (c.name || c.characterId) + '」样本不可用：' + v.errors.join('；') });
      }
      if (!String(c.dubbingInstruction || '').trim()) {
        issues.push({ code: 'DUBBING_INSTRUCTION_MISSING', severity: 'info', scope: 'character', target: c.name || c.characterId, message: '角色「' + (c.name || c.characterId) + '」尚未配置配音指令' });
      }
    });

    var charSamples = {};
    var dialogueShots = 0;
    var voicedShots = 0;
    var approvedShots = 0;
    var passedDialogueShots = 0;

    shots.forEach(function (s) {
      var hasDialogue = Boolean(String(s.dialogue || '').trim());
      var shotHasError = false;
      var c = s.speakerId ? charMap[s.speakerId] : null;
      var effSample = String(s.boundSampleUrl || (c && c.voiceSampleUrl) || '').trim();
      if (s.speakerId && effSample) {
        if (!charSamples[s.speakerId]) charSamples[s.speakerId] = [];
        charSamples[s.speakerId].push({ shotId: s.shotId, url: effSample });
      }
      if (hasDialogue) {
        dialogueShots += 1;
        if (s.voiceAudioUrl && s.voiceStatus !== 'failed') {
          voicedShots += 1;
        } else {
          shotHasError = true;
          issues.push({ code: 'SHOT_VOICE_AUDIO_MISSING', severity: 'error', scope: 'shot', target: s.shotId, message: '镜头「' + s.title + '」存在台词但缺少逐镜配音音频' });
        }
        if (s.voiceStatus === 'approved') approvedShots += 1;
        if (!s.emotionMarkup || (!s.emotionMarkup.emotion && !s.emotionMarkup.intensity)) {
          issues.push({ code: 'EMOTION_MARKUP_MISSING', severity: 'info', scope: 'shot', target: s.shotId, message: '镜头「' + s.title + '」缺少情绪标注' });
        }
      }
      if (s.voiceDurationSec != null && s.voiceDurationSec !== '' && Number(s.durationSec) > 0) {
        var vd = Number(s.voiceDurationSec);
        var sd = Number(s.durationSec);
        var diff = Math.round((vd - sd) * 100) / 100;
        var allowed = Math.max(DEFAULT_TOLERANCE_SEC, sd * DEFAULT_TOLERANCE_RATIO);
        if (Math.abs(diff) > allowed) {
          var isTrunc = diff > allowed;
          if (isTrunc) shotHasError = true;
          issues.push({
            code: 'VOICE_DURATION_MISMATCH',
            severity: isTrunc ? 'error' : 'warn',
            scope: 'shot',
            target: s.shotId,
            message: '镜头「' + s.title + '」配音 ' + vd + 's vs 镜头 ' + sd + 's（偏差 ' + (diff > 0 ? '+' : '') + diff + 's' + (isTrunc ? '，截断风险' : '') + '）',
          });
        }
      }
      if (hasDialogue && !shotHasError) passedDialogueShots += 1;
    });

    Object.keys(charSamples).forEach(function (cid) {
      var list = charSamples[cid];
      var uniq = [];
      list.forEach(function (it) { if (uniq.indexOf(it.url) === -1) uniq.push(it.url); });
      if (uniq.length > 1) {
        var cname = (charMap[cid] && charMap[cid].name) || cid;
        issues.push({
          code: 'VOICE_SAMPLE_INCONSISTENT',
          severity: 'error',
          scope: 'character',
          target: cname,
          message: '角色「' + cname + '」跨镜绑定了 ' + uniq.length + ' 个不同声音样本：' + list.map(function (it) { return it.shotId; }).join(', '),
        });
      }
    });

    var charsWithSample = chars.filter(function (c) {
      return validateSample(c.voiceSampleUrl, c.voiceSampleLabel, c.voiceSampleDurationSec).availability === 'ready';
    }).length;
    var readinessRate = dialogueShots ? Math.round((voicedShots / dialogueShots) * 100) : 100;
    var passRate = dialogueShots ? Math.round((passedDialogueShots / dialogueShots) * 100) : 100;
    var errCount = issues.filter(function (i) { return i.severity === 'error'; }).length;
    var warnCount = issues.filter(function (i) { return i.severity === 'warn'; }).length;
    var infoCount = issues.filter(function (i) { return i.severity === 'info'; }).length;

    return {
      ok: errCount === 0,
      summary: {
        totalCharacters: chars.length,
        charactersWithSample: charsWithSample,
        dialogueShots: dialogueShots,
        voicedShots: voicedShots,
        approvedShots: approvedShots,
        readinessRate: readinessRate,
        passRate: passRate,
        errCount: errCount,
        warnCount: warnCount,
        infoCount: infoCount,
      },
      issues: issues,
    };
  }

  function renderPanel() {
    var body = document.getElementById('voicePipelineBody');
    if (!body) return;
    var state = loadState();
    var qc = runLocalQc(state);
    var sm = qc.summary;

    var html = '';
    html += '<div class="vp-summary-grid">';
    html += '<div class="vp-stat-card"><div class="vp-stat-label">声音样本绑定</div><div class="vp-stat-value ' + (sm.charactersWithSample === sm.totalCharacters ? 'ok' : 'warn') + '">' + sm.charactersWithSample + ' / ' + sm.totalCharacters + '</div></div>';
    html += '<div class="vp-stat-card"><div class="vp-stat-label">逐镜配音就绪率</div><div class="vp-stat-value ' + (sm.readinessRate === 100 ? 'ok' : 'warn') + '">' + sm.readinessRate + '%</div></div>';
    html += '<div class="vp-stat-card"><div class="vp-stat-label">配音 QC 通过率</div><div class="vp-stat-value ' + (sm.passRate === 100 ? 'ok' : 'err') + '">' + sm.passRate + '%</div></div>';
    html += '<div class="vp-stat-card"><div class="vp-stat-label">错误 (Error)</div><div class="vp-stat-value ' + (sm.errCount ? 'err' : 'ok') + '">' + sm.errCount + '</div></div>';
    html += '<div class="vp-stat-card"><div class="vp-stat-label">告警 (Warn)</div><div class="vp-stat-value ' + (sm.warnCount ? 'warn' : 'ok') + '">' + sm.warnCount + '</div></div>';
    html += '<div class="vp-stat-card"><div class="vp-stat-label">提示 (Info)</div><div class="vp-stat-value info">' + sm.infoCount + '</div></div>';
    html += '</div>';

    html += '<div class="vp-toolbar">';
    html += '<div class="vp-tabs">';
    html += '<button type="button" class="vp-tab ' + (activeTab === 'overview' ? 'active' : '') + '" data-vp-tab="overview">总览 &amp; QC</button>';
    html += '<button type="button" class="vp-tab ' + (activeTab === 'samples' ? 'active' : '') + '" data-vp-tab="samples">声音样本 &amp; 配音指令</button>';
    html += '<button type="button" class="vp-tab ' + (activeTab === 'shots' ? 'active' : '') + '" data-vp-tab="shots">逐镜配音 &amp; 情绪标注</button>';
    html += '</div>';
    html += '<div style="display:flex;align-items:center;gap:6px;">';
    html += '<span class="vp-mode-pill" id="vpModePill">' + esc(state.mode || 'localStorage 演示态') + '</span>';
    html += '<button type="button" class="btn btn-sm" id="vpBtnSync">同步画布节点</button>';
    html += '<button type="button" class="btn btn-sm" id="vpBtnReset">重置演示数据</button>';
    html += '</div>';
    html += '</div>';

    if (activeTab === 'overview' || activeTab === 'samples') {
      html += '<div class="vp-section">';
      html += '<div class="vp-section-title"><span>角色声音样本与配音指令（Voice Sample &amp; Dubbing Instruction）</span><span class="vp-muted">支持 mp3 / wav / m4a / ogg / flac / aac / webm</span></div>';
      html += '<div class="vp-char-grid">';
      state.characters.forEach(function (c, idx) {
        var v = validateSample(c.voiceSampleUrl, c.voiceSampleLabel, c.voiceSampleDurationSec);
        var cfg = c.dubbingConfig || {};
        html += '<div class="vp-card" data-char-idx="' + idx + '">';
        html += '<div class="vp-card-head"><span class="vp-card-title">' + esc(c.name) + ' <span class="vp-muted">(' + esc(c.characterId) + ')</span></span><span class="vp-badge ' + esc(v.availability) + '">' + esc(v.availability === 'ready' ? ('可用 · ' + (v.format || 'audio').toUpperCase() + (c.voiceSampleDurationSec ? (' · ' + c.voiceSampleDurationSec + 's') : '')) : v.availability === 'missing' ? '缺声音样本' : '样本异常') + '</span></div>';
        html += '<div class="vp-row">';
        html += '<div class="vp-field"><label>样本 URL (voiceSampleUrl)</label><input class="vp-input" data-vp-char-field="voiceSampleUrl" data-idx="' + idx + '" value="' + esc(c.voiceSampleUrl || '') + '" placeholder="https://... 或 data:audio/..."></div>';
        html += '<div class="vp-field"><label>样本标签 (voiceSampleLabel)</label><input class="vp-input" data-vp-char-field="voiceSampleLabel" data-idx="' + idx + '" value="' + esc(c.voiceSampleLabel || '') + '" placeholder="例：冷峻低音-5s"></div>';
        html += '</div>';
        if (c.voiceSampleUrl) {
          html += '<audio class="vp-audio" controls preload="none" src="' + esc(c.voiceSampleUrl) + '"></audio>';
        }
        html += '<div class="vp-row-5">';
        html += '<div class="vp-field"><label>语速</label><input class="vp-input" data-vp-char-cfg="pace" data-idx="' + idx + '" value="' + esc(cfg.pace || '') + '" placeholder="较慢/正常"></div>';
        html += '<div class="vp-field"><label>停顿</label><input class="vp-input" data-vp-char-cfg="pause" data-idx="' + idx + '" value="' + esc(cfg.pause || '') + '" placeholder="句尾半拍"></div>';
        html += '<div class="vp-field"><label>音色</label><input class="vp-input" data-vp-char-cfg="timbre" data-idx="' + idx + '" value="' + esc(cfg.timbre || '') + '" placeholder="冷峻低音"></div>';
        html += '<div class="vp-field"><label>气息</label><input class="vp-input" data-vp-char-cfg="breath" data-idx="' + idx + '" value="' + esc(cfg.breath || '') + '" placeholder="克制"></div>';
        html += '<div class="vp-field"><label>重音</label><input class="vp-input" data-vp-char-cfg="emphasis" data-idx="' + idx + '" value="' + esc(cfg.emphasis || '') + '" placeholder="关键词"></div>';
        html += '</div>';
        html += '</div>';
      });
      html += '</div></div>';
    }

    if (activeTab === 'overview' || activeTab === 'shots') {
      html += '<div class="vp-section">';
      html += '<div class="vp-section-title"><span>逐镜配音与情绪标注（Per-Shot Dubbing &amp; Emotion Markup）</span><span class="vp-muted">与 huobaoPrompt emotionBeat / bgmPrompt / sfx 协调透传</span></div>';
      html += '<div class="vp-shot-table-wrap"><table class="vp-shot-table"><thead><tr>';
      html += '<th>分镜 / 台词</th><th>角色 / 样本</th><th>情绪标注</th><th>huobao 联动</th><th>配音状态</th><th>时长 (配音/镜头)</th><th>音频引用</th>';
      html += '</tr></thead><tbody>';
      state.shots.forEach(function (s, sIdx) {
        var em = s.emotionMarkup || {};
        var vd = s.voiceDurationSec != null && s.voiceDurationSec !== '' ? Number(s.voiceDurationSec) : null;
        var sd = Number(s.durationSec) || 0;
        var isMismatch = vd !== null && sd > 0 && Math.abs(vd - sd) > Math.max(DEFAULT_TOLERANCE_SEC, sd * DEFAULT_TOLERANCE_RATIO);
        html += '<tr>';
        html += '<td style="min-width:170px;"><strong>' + esc(s.title) + '</strong><div class="vp-muted" style="margin-top:2px;">' + esc(s.dialogue || '（无台词）') + '</div></td>';
        html += '<td style="min-width:120px;"><div>' + esc(s.speakerId || '-') + '</div><div class="vp-muted">' + esc(s.boundSampleLabel || (s.boundSampleUrl ? '已绑样本' : '未绑样本')) + '</div></td>';
        html += '<td style="min-width:140px;"><div style="display:flex;gap:4px;align-items:center;">';
        html += '<select class="vp-select" data-vp-shot-emo="emotion" data-sidx="' + sIdx + '">';
        html += '<option value="">未标</option>';
        EMOTION_OPTIONS.forEach(function (opt) {
          html += '<option value="' + esc(opt) + '" ' + (em.emotion === opt ? 'selected' : '') + '>' + esc(opt) + '</option>';
        });
        html += '</select>';
        html += '<select class="vp-select" data-vp-shot-emo="intensity" data-sidx="' + sIdx + '" title="情绪强度 1-5">';
        [1, 2, 3, 4, 5].forEach(function (lvl) {
          html += '<option value="' + lvl + '" ' + (Number(em.intensity || 3) === lvl ? 'selected' : '') + '>' + lvl + '/5</option>';
        });
        html += '</select></div>';
        if ((em.stressWords && em.stressWords.length) || (em.pauseMarks && em.pauseMarks.length)) {
          html += '<div style="margin-top:4px;">';
          (em.stressWords || []).forEach(function (w) { html += '<span class="vp-chip">重音:' + esc(w) + '</span>'; });
          (em.pauseMarks || []).forEach(function (p) { html += '<span class="vp-chip">停顿:' + esc(p) + '</span>'; });
          html += '</div>';
        }
        html += '</td>';
        html += '<td style="min-width:150px;"><div class="vp-muted">' + esc(s.emotionBeat || '-') + '</div><div class="vp-muted">BGM: ' + esc(s.bgmPrompt || '-') + '</div><div class="vp-muted">SFX: ' + esc(s.sfx || '-') + '</div></td>';
        html += '<td><select class="vp-select" data-vp-shot-field="voiceStatus" data-sidx="' + sIdx + '">';
        STATUS_OPTIONS.forEach(function (st) {
          html += '<option value="' + st + '" ' + (s.voiceStatus === st ? 'selected' : '') + '>' + st + '</option>';
        });
        html += '</select><div style="margin-top:4px;"><span class="vp-badge ' + esc(s.voiceStatus) + '">' + esc(s.voiceStatus) + '</span></div></td>';
        html += '<td style="white-space:nowrap;"><span class="' + (isMismatch ? 'vp-badge error' : 'vp-muted') + '">' + (vd !== null ? vd + 's' : '--') + ' / ' + sd + 's</span></td>';
        html += '<td style="min-width:150px;"><input class="vp-input" style="width:100%;" data-vp-shot-field="voiceAudioUrl" data-sidx="' + sIdx + '" value="' + esc(s.voiceAudioUrl || '') + '" placeholder="https://.../take.wav">' + (s.voiceTakeId ? '<div class="vp-muted" style="margin-top:2px;">Take: ' + esc(s.voiceTakeId) + '</div>' : '') + '</td>';
        html += '</tr>';
      });
      html += '</tbody></table></div></div>';
    }

    if (activeTab === 'overview') {
      html += '<div class="vp-section">';
      html += '<div class="vp-section-title"><span>配音 QC 问题清单（' + qc.issues.length + ' 项）</span><span class="vp-muted">' + (qc.ok ? '全部门禁通过' : '存在需处理项') + '</span></div>';
      html += '<div class="vp-issues-list">';
      if (qc.issues.length === 0) {
        html += '<div class="vp-issue-item"><span class="vp-badge ready">PASS</span><span>所有角色声音样本、配音指令、情绪标注与逐镜配音时长均符合 QC 门禁。</span></div>';
      } else {
        qc.issues.forEach(function (it) {
          html += '<div class="vp-issue-item ' + esc(it.severity) + '">';
          html += '<span class="vp-badge ' + esc(it.severity) + '">' + esc(it.code) + '</span>';
          html += '<span>' + esc(it.message) + '</span>';
          html += '</div>';
        });
      }
      html += '</div></div>';
    }

    body.innerHTML = html;
    bindPanelEvents(state);
  }

  function bindPanelEvents(state) {
    var body = document.getElementById('voicePipelineBody');
    if (!body) return;

    body.querySelectorAll('[data-vp-tab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        activeTab = btn.getAttribute('data-vp-tab') || 'overview';
        renderPanel();
      });
    });

    body.querySelectorAll('[data-vp-char-field]').forEach(function (inp) {
      inp.addEventListener('change', function () {
        var idx = Number(inp.getAttribute('data-idx'));
        var field = inp.getAttribute('data-vp-char-field');
        if (state.characters[idx]) {
          state.characters[idx][field] = inp.value.trim();
          saveState(state);
          renderPanel();
        }
      });
    });

    body.querySelectorAll('[data-vp-char-cfg]').forEach(function (inp) {
      inp.addEventListener('change', function () {
        var idx = Number(inp.getAttribute('data-idx'));
        var key = inp.getAttribute('data-vp-char-cfg');
        var ch = state.characters[idx];
        if (!ch) return;
        ch.dubbingConfig = ch.dubbingConfig || {};
        ch.dubbingConfig[key] = inp.value.trim();
        var parts = [];
        if (ch.dubbingConfig.pace) parts.push('语速:' + ch.dubbingConfig.pace);
        if (ch.dubbingConfig.pause) parts.push('停顿:' + ch.dubbingConfig.pause);
        if (ch.dubbingConfig.timbre) parts.push('音色:' + ch.dubbingConfig.timbre);
        if (ch.dubbingConfig.breath) parts.push('气息:' + ch.dubbingConfig.breath);
        if (ch.dubbingConfig.emphasis) parts.push('重音:' + ch.dubbingConfig.emphasis);
        ch.dubbingInstruction = parts.join(' · ');
        saveState(state);
        renderPanel();
      });
    });

    body.querySelectorAll('[data-vp-shot-field]').forEach(function (el) {
      el.addEventListener('change', function () {
        var sIdx = Number(el.getAttribute('data-sidx'));
        var field = el.getAttribute('data-vp-shot-field');
        if (state.shots[sIdx]) {
          state.shots[sIdx][field] = el.value.trim();
          saveState(state);
          renderPanel();
        }
      });
    });

    body.querySelectorAll('[data-vp-shot-emo]').forEach(function (el) {
      el.addEventListener('change', function () {
        var sIdx = Number(el.getAttribute('data-sidx'));
        var key = el.getAttribute('data-vp-shot-emo');
        var sh = state.shots[sIdx];
        if (!sh) return;
        sh.emotionMarkup = sh.emotionMarkup || {};
        sh.emotionMarkup[key] = key === 'intensity' ? Number(el.value) : el.value;
        var beat = [];
        if (sh.emotionMarkup.intensity) beat.push('强度 ' + sh.emotionMarkup.intensity + '/5');
        if (sh.emotionMarkup.emotion) beat.push(sh.emotionMarkup.emotion);
        sh.emotionBeat = beat.join(' · ');
        saveState(state);
        renderPanel();
      });
    });

    var btnSync = document.getElementById('vpBtnSync');
    if (btnSync) {
      btnSync.addEventListener('click', function () {
        if (window.state && Array.isArray(window.state.nodes)) {
          var byId = {};
          state.characters.forEach(function (c) { byId[c.characterId] = c; });
          window.state.nodes.forEach(function (n) {
            if (n.type === 'character_card') {
              var cid = (n.data && n.data.characterId) || n.id;
              if (!byId[cid]) {
                var item = {
                  characterId: cid,
                  name: n.title || cid,
                  voiceSampleUrl: (n.data && n.data.voiceSampleUrl) || '',
                  voiceSampleLabel: (n.data && n.data.voiceSampleLabel) || '',
                  voiceSampleDurationSec: (n.data && n.data.voiceSampleDurationSec) || null,
                  dubbingInstruction: (n.data && n.data.dubbingInstruction) || '',
                  dubbingConfig: {},
                };
                state.characters.push(item);
                byId[cid] = item;
              } else {
                if (byId[cid].voiceSampleUrl) n.data.voiceSampleUrl = byId[cid].voiceSampleUrl;
                if (byId[cid].voiceSampleLabel) n.data.voiceSampleLabel = byId[cid].voiceSampleLabel;
                if (byId[cid].dubbingInstruction) n.data.dubbingInstruction = byId[cid].dubbingInstruction;
              }
            }
          });
          saveState(state);
        }
        renderPanel();
      });
    }

    var btnReset = document.getElementById('vpBtnReset');
    if (btnReset) {
      btnReset.addEventListener('click', function () {
        saveState(defaultDemoState());
        renderPanel();
      });
    }
  }

  function openModal() {
    var modal = document.getElementById('voicePipelineModal');
    if (!modal) return;
    modal.classList.add('open');
    renderPanel();
  }

  function closeModal() {
    var modal = document.getElementById('voicePipelineModal');
    if (!modal) return;
    modal.classList.remove('open');
  }

  function init() {
    var btnOpen = document.getElementById('btnVoicePipeline');
    var btnClose = document.getElementById('btnCloseVoicePipeline');
    var modal = document.getElementById('voicePipelineModal');
    if (btnOpen) btnOpen.addEventListener('click', openModal);
    if (btnClose) btnClose.addEventListener('click', closeModal);
    if (modal) {
      modal.addEventListener('click', function (e) {
        if (e.target === modal) closeModal();
      });
    }
  }

  window.ReelNodeVoicePipeline = {
    open: openModal,
    close: closeModal,
    render: renderPanel,
    runLocalQc: runLocalQc,
    validateSample: validateSample,
    getState: loadState,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
