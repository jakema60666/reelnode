/* ReelNode R60: Offline-first Quality Gates Modal (Dialogue Density / Continuity / Final QC)
 * Mirrors SSOT thresholds from src/core/dialogueDensity.js (WARN_RETENTION=0.90, BLOCK_RETENTION=0.75)
 * and continuityValidator.js. Pure client-side fixture/live evaluation; NEVER invokes FFmpeg.
 */
(function () {
  'use strict';

  var WARN_RETENTION = 0.90;
  var BLOCK_RETENTION = 0.75;
  var PLAN_DEVIATION_FAIL = 0.25;

  var SAMPLE_SOURCE_SCRIPT = [
    '第1场 内 雨夜巷口 - 夜',
    '镜头1 远景 缓慢推近 4秒',
    '△ 霓虹灯倒映在积水路面，林默站在巷口低头看表。',
    '林默：她应该已经到了，再等五分钟。',
    '镜头2 中近景 跟拍 4秒',
    '△ 苏晴快步走入巷口，雨水打湿肩头。',
    '苏晴：抱歉，路上堵车了，东西我放在风衣内袋里。',
    '镜头3 特写 固定 4秒',
    '林默：把硬盘给我，现在就走，这里有监控。',
  ].join('\n');

  var FIXTURE_DENSITY_SCENARIOS = {
    trimmed_blocked: {
      label: '静默删减样本（<75% 拦截）',
      shots: [
        { id: 'S1', sceneId: '雨夜巷口 · 夜', action: '霓虹灯倒映在积水路面，林默看表。', speaker: '林默', dialogue: '再等五分钟。' },
        { id: 'S2', sceneId: '雨夜巷口 · 夜', action: '苏晴快步走入巷口。', speaker: '苏晴', dialogue: '抱歉。' },
        { id: 'S3', sceneId: '雨夜巷口 · 夜', action: '林默神情警觉。', speaker: '林默', dialogue: '' },
      ],
    },
    warn_band: {
      label: '轻度缩水样本（75%-90% 告警）',
      shots: [
        { id: 'S1', sceneId: '雨夜巷口 · 夜', action: '霓虹灯倒映在积水路面，林默看表。', speaker: '林默', dialogue: '她应该已经到了，再等五分钟。' },
        { id: 'S2', sceneId: '雨夜巷口 · 夜', action: '苏晴快步走入巷口。', speaker: '苏晴', dialogue: '抱歉，路上堵车了，东西我放风衣里。' },
        { id: 'S3', sceneId: '雨夜巷口 · 夜', action: '林默低声催促。', speaker: '林默', dialogue: '把硬盘给我，现在就走。' },
      ],
    },
    full_pass: {
      label: '完整保留样本（100% 通过）',
      shots: [
        { id: 'S1', sceneId: '雨夜巷口 · 夜', action: '霓虹灯倒映在积水路面，林默站在巷口低头看表。', speaker: '林默', dialogue: '她应该已经到了，再等五分钟。' },
        { id: 'S2', sceneId: '雨夜巷口 · 夜', action: '苏晴快步走入巷口，雨水打湿肩头。', speaker: '苏晴', dialogue: '抱歉，路上堵车了，东西我放在风衣内袋里。' },
        { id: 'S3', sceneId: '雨夜巷口 · 夜', action: '林默眼神紧绷。', speaker: '林默', dialogue: '把硬盘给我，现在就走，这里有监控。' },
      ],
    },
  };

  var FIXTURE_CONTINUITY_SCENARIOS = {
    broken: {
      label: '存在严重断裂样本（阻断）',
      segments: [
        {
          id: 'S1',
          blockId: 'B1',
          sceneId: '雨夜巷口 · 夜',
          location: '雨夜巷口',
          time: '夜',
          action: '林默站在巷口看表，口袋里藏着密码本。',
          clues: ['密码本'],
          openThreads: ['谁在跟踪'],
          criticalFollowUp: true,
          characterStates: {
            林默: { present: true, outfit: '深色风衣', injury: '', emotion: '冷静', holding: ['密码本'] },
          },
        },
        {
          id: 'S2',
          blockId: 'B1',
          sceneId: '废旧仓库 · 黄昏',
          location: '废旧仓库',
          time: '黄昏',
          action: '林默拿出铁门钥匙打开了箱子。',
          requires: ['铁门钥匙'],
          characterStates: {
            林默: { present: true, outfit: '白色西装', injury: '左臂流血', emotion: '狂怒', holding: [] },
          },
        },
      ],
    },
    clean: {
      label: '连贯修复样本（通过）',
      segments: [
        {
          id: 'S1',
          blockId: 'B1',
          sceneId: '雨夜巷口 · 夜',
          location: '雨夜巷口',
          time: '夜',
          action: '林默站在巷口看表，手里攥着密码本和铁门钥匙。',
          clues: ['密码本'],
          props: ['铁门钥匙'],
          openThreads: ['谁在跟踪'],
          characterStates: {
            林默: { present: true, outfit: '深色风衣', injury: '', emotion: '冷静', holding: ['密码本', '铁门钥匙'] },
          },
        },
        {
          id: 'S2',
          blockId: 'B2',
          sceneId: '废旧仓库 · 夜',
          location: '废旧仓库',
          time: '夜',
          transition: '切场 · 十分钟后',
          action: '林默抵达仓库，回头确认无人跟踪后用铁门钥匙开锁，冷静地把密码本收进风衣内袋。',
          requires: ['铁门钥匙'],
          resolves: ['谁在跟踪'],
          characterStates: {
            林默: { present: true, outfit: '深色风衣', injury: '', emotion: '冷静', holding: ['密码本', '铁门钥匙'] },
          },
        },
      ],
    },
  };

  var state = {
    activeTab: 'density', // 'density' | 'continuity' | 'qc'
    densityScenario: 'trimmed_blocked',
    continuityScenario: 'broken',
    qcScenario: 'blocked', // 'blocked' | 'ready'
    confirmedTrim: false,
    trimReason: '',
  };

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function round3(n) {
    return Math.round((Number(n) || 0) * 1000) / 1000;
  }

  function countUnits(text) {
    var raw = String(text || '').trim();
    var cleaned = raw.replace(/[「」『』“”"'，。！？；：、,.!?;:()（）\-—…\s]/g, '');
    if (!cleaned) return 0;
    var cjk = (cleaned.match(/[\u4e00-\u9fff]/g) || []).length;
    var latin = (raw.match(/[A-Za-z0-9]+/g) || []).length;
    return round3(cjk + latin * 1.5);
  }

  function countSentences(text) {
    var s = String(text || '').trim();
    if (!s) return 0;
    var parts = s.split(/[。！？!?；;…]+/).map(function (p) {
      return p.replace(/[「」『』“”"'，、,\s\-—()（）]/g, '').trim();
    }).filter(Boolean);
    return parts.length || (countUnits(s) > 0 ? 1 : 0);
  }

  function extractMetricsFromScript(rawText) {
    var charCount = 0;
    var narrativeChars = 0;
    var sentenceCount = 0;
    var turnCount = 0;
    var lastSpk = null;
    String(rawText || '').split(/\r?\n/).forEach(function (line) {
      var t = line.trim();
      if (!t || /^(?:第\s*\d+\s*场|镜头|场景|角色|※)/.test(t)) return;
      if (/^[△▲]/.test(t)) {
        narrativeChars += countUnits(t.slice(1));
        return;
      }
      var m = /^([\u4e00-\u9fa5A-Za-z]{1,12})[：:]\s*(.+)$/.exec(t);
      if (m) {
        var spk = m[1].trim();
        var body = m[2].trim();
        charCount += countUnits(body);
        sentenceCount += countSentences(body);
        if (!lastSpk || lastSpk !== spk) turnCount += 1;
        lastSpk = spk;
      }
    });
    var denom = charCount + narrativeChars;
    return {
      charCount: round3(charCount),
      sentenceCount: sentenceCount,
      turnCount: turnCount,
      dialogueRatio: denom > 0 ? round3(charCount / denom) : 0,
    };
  }

  function extractMetricsFromShots(shots) {
    var charCount = 0;
    var narrativeChars = 0;
    var sentenceCount = 0;
    var turnCount = 0;
    var lastSpk = null;
    (shots || []).forEach(function (s) {
      if (s.action) narrativeChars += countUnits(s.action);
      if (s.dialogue && String(s.dialogue).trim()) {
        charCount += countUnits(s.dialogue);
        sentenceCount += countSentences(s.dialogue);
        var spk = s.speaker || '__t' + (turnCount + 1);
        if (!lastSpk || lastSpk !== spk) turnCount += 1;
        lastSpk = spk;
      }
    });
    var denom = charCount + narrativeChars;
    return {
      charCount: round3(charCount),
      sentenceCount: sentenceCount,
      turnCount: turnCount,
      dialogueRatio: denom > 0 ? round3(charCount / denom) : 0,
    };
  }

  function evaluateDensity(sourceText, shots, opts) {
    opts = opts || {};
    var src = extractMetricsFromScript(sourceText);
    var sb = extractMetricsFromShots(shots);
    var charRetention = src.charCount > 0 ? round3(sb.charCount / src.charCount) : 1;
    var sentenceRetention = src.sentenceCount > 0 ? round3(sb.sentenceCount / src.sentenceCount) : 1;
    var turnRetention = src.turnCount > 0 ? round3(sb.turnCount / src.turnCount) : 1;
    var minRetention = src.charCount > 0 ? round3(Math.min(charRetention, sentenceRetention, turnRetention)) : 1;

    var confirmed = Boolean(opts.confirmedTrim);
    var status = 'pass';
    if (minRetention < BLOCK_RETENTION && !confirmed) status = 'block';
    else if (minRetention < WARN_RETENTION) status = 'warn';

    var affected = [];
    (shots || []).forEach(function (s, idx) {
      var u = countUnits(s.dialogue);
      if (u === 0) {
        affected.push({ shotId: s.id || ('S' + (idx + 1)), reason: '对白为空，可能被静默删除', status: status === 'block' ? 'block' : 'warn', chars: 0 });
      } else if (u <= 6 && src.charCount > 0) {
        affected.push({ shotId: s.id || ('S' + (idx + 1)), reason: '对白明显偏短（仅 ' + u + ' 字），建议核对原剧本', status: status === 'block' ? 'block' : 'warn', chars: u });
      }
    });

    return {
      status: status,
      blocked: status === 'block',
      source: src,
      storyboard: sb,
      charRetention: charRetention,
      sentenceRetention: sentenceRetention,
      turnRetention: turnRetention,
      minRetention: minRetention,
      densityDelta: {
        charDelta: round3(sb.charCount - src.charCount),
        sentenceDelta: sb.sentenceCount - src.sentenceCount,
        turnDelta: sb.turnCount - src.turnCount,
        dialogueRatioDelta: round3(sb.dialogueRatio - src.dialogueRatio),
      },
      confirmedTrim: confirmed,
      trimReason: String(opts.trimReason || '').trim(),
      affectedShots: affected,
    };
  }

  function evaluateContinuity(segments) {
    var issues = [];
    var known = {};
    var list = segments || [];
    if (list.length > 0) {
      (list[0].clues || []).concat(list[0].props || []).forEach(function (x) { known[String(x).toLowerCase()] = true; });
    }
    for (var i = 1; i < list.length; i++) {
      var prev = list[i - 1];
      var curr = list[i];
      var fromId = prev.id || ('S' + i);
      var toId = curr.id || ('S' + (i + 1));
      var hasTrans = Boolean(curr.transition && String(curr.transition).trim());
      var continuous = prev.blockId && curr.blockId && prev.blockId === curr.blockId;

      if ((prev.location !== curr.location || prev.time !== curr.time) && !hasTrans) {
        issues.push({
          fromShotId: fromId,
          toShotId: toId,
          category: 'scene_transition',
          severity: continuous ? 'error' : 'warning',
          message: fromId + ' → ' + toId + ' 存在无过渡硬切（' + prev.location + '·' + prev.time + ' → ' + curr.location + '·' + curr.time + '）',
          suggestion: '补充 transition 过渡标记（如「切场」「十分钟后」）或拆分段落块。',
        });
      }

      var pStates = prev.characterStates || {};
      var cStates = curr.characterStates || {};
      Object.keys(pStates).forEach(function (name) {
        var ps = pStates[name];
        var cs = cStates[name];
        if (!cs) return;
        if (ps.outfit && cs.outfit && ps.outfit !== cs.outfit && !hasTrans) {
          issues.push({
            fromShotId: fromId,
            toShotId: toId,
            category: 'character_state',
            severity: 'error',
            message: '角色「' + name + '」服装从「' + ps.outfit + '」突变为「' + cs.outfit + '」，缺少换装或转场交代',
            suggestion: '保持服装锚点一致，或补充换装动作/时间跳转说明。',
          });
        }
        if ((ps.injury || cs.injury) && ps.injury !== cs.injury && !hasTrans) {
          issues.push({
            fromShotId: fromId,
            toShotId: toId,
            category: 'character_state',
            severity: (!ps.injury && cs.injury) ? 'error' : 'warning',
            message: '角色「' + name + '」伤势跳变（' + (ps.injury || '无伤') + ' → ' + (cs.injury || '无伤') + '），缺少交代',
            suggestion: '写出受创或包扎过程，避免状态凭空变化。',
          });
        }
        if (ps.emotion && cs.emotion && ps.emotion !== cs.emotion && !hasTrans) {
          issues.push({
            fromShotId: fromId,
            toShotId: toId,
            category: 'character_state',
            severity: 'warning',
            message: '角色「' + name + '」情绪从「' + ps.emotion + '」跳变至「' + cs.emotion + '」',
            suggestion: '补充触发动作或台词停顿作为情绪过渡。',
          });
        }
        var pHold = ps.holding || [];
        var cHold = cs.holding || [];
        pHold.forEach(function (h) {
          if (cHold.indexOf(h) === -1 && !hasTrans) {
            issues.push({
              fromShotId: fromId,
              toShotId: toId,
              category: 'character_state',
              severity: 'warning',
              message: '角色「' + name + '」持有物「' + h + '」在 ' + toId + ' 突然消失',
              suggestion: '补充放下/收起/递出动作，或继续保留持有状态。',
            });
          }
        });
      });

      (curr.requires || []).forEach(function (req) {
        if (!known[String(req).toLowerCase()]) {
          issues.push({
            fromShotId: fromId,
            toShotId: toId,
            category: 'causality',
            severity: 'error',
            message: toId + ' 无源引用关键道具/信息「' + req + '」，前序镜头从未交代来源',
            suggestion: '在前序镜头 clues/props 中先交代「' + req + '」来源。',
          });
        }
      });

      (prev.openThreads || []).forEach(function (th) {
        var joined = (curr.action || '') + ' ' + (curr.resolves || []).join(' ');
        if (joined.indexOf(th) === -1) {
          issues.push({
            fromShotId: fromId,
            toShotId: toId,
            category: 'causality',
            severity: (prev.criticalFollowUp || continuous) ? 'error' : 'warning',
            message: fromId + ' 抛出的伏笔/结果「' + th + '」在 ' + toId + ' 未承接',
            suggestion: '在 ' + toId + ' 中回应或推进「' + th + '」。',
          });
        }
      });

      (curr.clues || []).concat(curr.props || []).forEach(function (x) { known[String(x).toLowerCase()] = true; });
    }
    var errorCount = issues.filter(function (x) { return x.severity === 'error'; }).length;
    var warningCount = issues.filter(function (x) { return x.severity === 'warning'; }).length;
    return {
      ok: errorCount === 0,
      blocked: errorCount > 0,
      errorCount: errorCount,
      warningCount: warningCount,
      issues: issues,
    };
  }

  function evaluateQcFixture(mode) {
    var densityRes = mode === 'ready'
      ? evaluateDensity(SAMPLE_SOURCE_SCRIPT, FIXTURE_DENSITY_SCENARIOS.full_pass.shots, { confirmedTrim: false })
      : evaluateDensity(SAMPLE_SOURCE_SCRIPT, FIXTURE_DENSITY_SCENARIOS.trimmed_blocked.shots, { confirmedTrim: false });
    var contRes = mode === 'ready'
      ? evaluateContinuity(FIXTURE_CONTINUITY_SCENARIOS.clean.segments)
      : evaluateContinuity(FIXTURE_CONTINUITY_SCENARIOS.broken.segments);
    var blocked = densityRes.blocked || contRes.blocked;
    return {
      blocked: blocked,
      passed: !blocked,
      verdict: blocked ? 'fail' : (densityRes.status === 'warn' || contRes.warningCount > 0 ? 'warn' : 'pass'),
      deliveryStatus: blocked ? 'blocked' : 'ready',
      density: densityRes,
      continuity: contRes,
    };
  }

  function pct(v) {
    return (Number(v || 0) * 100).toFixed(1) + '%';
  }

  function statusBadge(st, text) {
    var cls = st === 'pass' || st === 'ready' ? 'pass' : (st === 'warn' ? 'warn' : 'block');
    return '<span class="qg-badge ' + cls + '">' + esc(text) + '</span>';
  }

  function renderDensityTab() {
    var scenario = FIXTURE_DENSITY_SCENARIOS[state.densityScenario] || FIXTURE_DENSITY_SCENARIOS.trimmed_blocked;
    var res = evaluateDensity(SAMPLE_SOURCE_SCRIPT, scenario.shots, {
      confirmedTrim: state.confirmedTrim,
      trimReason: state.trimReason,
    });
    var stText = res.status === 'pass' ? '通过 (≥90%)' : res.status === 'warn' ? (res.confirmedTrim && res.minRetention < BLOCK_RETENTION ? '显式删改告警放行' : '告警 (<90%)') : '门禁拦截 (<75%)';

    var scenarioBtns = Object.keys(FIXTURE_DENSITY_SCENARIOS).map(function (k) {
      return '<button type="button" class="qg-btn ' + (state.densityScenario === k ? 'is-active' : '') + '" data-qg-density-sc="' + k + '">' + esc(FIXTURE_DENSITY_SCENARIOS[k].label) + '</button>';
    }).join('');

    var affectedRows = res.affectedShots.length
      ? res.affectedShots.map(function (a) {
          return '<tr><td><strong>' + esc(a.shotId) + '</strong></td><td>' + statusBadge(a.status, a.status === 'block' ? '阻断定位' : '告警定位') + '</td><td>' + a.chars + ' 字</td><td>' + esc(a.reason) + '</td></tr>';
        }).join('')
      : '<tr><td colspan="4" style="color:#6ee7b7;">未发现缺失或明显缩水的分镜对白。</td></tr>';

    return ''
      + '<div class="qg-row-between">'
      + '  <div style="display:flex;gap:6px;flex-wrap:wrap;">' + scenarioBtns + '</div>'
      + '  <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">'
      + '    <span class="qg-badge info">WARN_RETENTION = 0.90</span>'
      + '    <span class="qg-badge info">BLOCK_RETENTION = 0.75</span>'
      +      statusBadge(res.status, stText)
      + '  </div>'
      + '</div>'
      + '<div class="qg-kpi-grid">'
      + '  <div class="qg-kpi"><span class="qg-kpi-label">对白字数 (charCount)</span><span class="qg-kpi-val">' + res.storyboard.charCount + ' / ' + res.source.charCount + '</span><span class="qg-kpi-sub">保留率 ' + pct(res.charRetention) + ' · 变化 ' + (res.densityDelta.charDelta >= 0 ? '+' : '') + res.densityDelta.charDelta + '</span></div>'
      + '  <div class="qg-kpi"><span class="qg-kpi-label">对白句数 (sentenceCount)</span><span class="qg-kpi-val">' + res.storyboard.sentenceCount + ' / ' + res.source.sentenceCount + '</span><span class="qg-kpi-sub">保留率 ' + pct(res.sentenceRetention) + '</span></div>'
      + '  <div class="qg-kpi"><span class="qg-kpi-label">说话轮次 (turnCount)</span><span class="qg-kpi-val">' + res.storyboard.turnCount + ' / ' + res.source.turnCount + '</span><span class="qg-kpi-sub">保留率 ' + pct(res.turnRetention) + '</span></div>'
      + '  <div class="qg-kpi"><span class="qg-kpi-label">对白占比 (dialogueRatio)</span><span class="qg-kpi-val">' + pct(res.storyboard.dialogueRatio) + '</span><span class="qg-kpi-sub">原文 ' + pct(res.source.dialogueRatio) + ' · Δ ' + (res.densityDelta.dialogueRatioDelta >= 0 ? '+' : '') + (res.densityDelta.dialogueRatioDelta * 100).toFixed(1) + '%</span></div>'
      + '</div>'
      + '<div class="qg-trim-bar">'
      + '  <label><input type="checkbox" id="qgConfirmedTrim"' + (state.confirmedTrim ? ' checked' : '') + ' /> 显式确认删改（confirmedTrim: true，低于 75% 时允许告警放行）</label>'
      + '  <input type="text" class="qg-input" id="qgTrimReason" placeholder="填写删改原因（trimReason），例如：竖屏节奏压缩合并重复台词" value="' + esc(state.trimReason) + '" />'
      + '</div>'
      + '<div class="qg-panel">'
      + '  <div class="qg-panel-title"><span>缺失 / 缩水对白定位</span><span class="qg-badge">' + res.affectedShots.length + ' 个分镜需关注</span></div>'
      + '  <div class="qg-table-wrap"><table class="qg-table"><thead><tr><th>分镜 ID</th><th>状态</th><th>实测字数</th><th>定位说明</th></tr></thead><tbody>' + affectedRows + '</tbody></table></div>'
      + '</div>';
  }

  function renderContinuityTab() {
    var sc = FIXTURE_CONTINUITY_SCENARIOS[state.continuityScenario] || FIXTURE_CONTINUITY_SCENARIOS.broken;
    var res = evaluateContinuity(sc.segments);
    var btns = Object.keys(FIXTURE_CONTINUITY_SCENARIOS).map(function (k) {
      return '<button type="button" class="qg-btn ' + (state.continuityScenario === k ? 'is-active' : '') + '" data-qg-cont-sc="' + k + '">' + esc(FIXTURE_CONTINUITY_SCENARIOS[k].label) + '</button>';
    }).join('');

    var catLabels = {
      character_state: '人物状态',
      scene_transition: '场景衔接',
      causality: '因果衔接',
    };

    var cards = res.issues.length
      ? res.issues.map(function (iss) {
          var isErr = iss.severity === 'error';
          return '<div class="qg-item ' + (isErr ? 'is-error' : 'is-warning') + '">'
            + '  <div class="qg-item-head">'
            +      statusBadge(isErr ? 'block' : 'warn', isErr ? '严重阻断 · error' : '轻微告警 · warning')
            + '    <span class="qg-badge info">' + esc(catLabels[iss.category] || iss.category) + '</span>'
            + '    <span>' + esc(iss.fromShotId + ' → ' + iss.toShotId) + '</span>'
            + '  </div>'
            + '  <div class="qg-item-desc">' + esc(iss.message) + '</div>'
            + '  <div class="qg-item-meta">修法建议：' + esc(iss.suggestion) + '</div>'
            + '</div>';
        }).join('')
      : '<div class="qg-item is-pass"><div class="qg-item-head">' + statusBadge('pass', '连贯性通过') + '<span>0 严重断裂 / 0 告警</span></div><div class="qg-item-desc">人物状态、场景过渡与因果伏笔均衔接完整，可放行至 storyboard_ready / qc_passed。</div></div>';

    return ''
      + '<div class="qg-row-between">'
      + '  <div style="display:flex;gap:6px;flex-wrap:wrap;">' + btns + '</div>'
      + '  <div style="display:flex;gap:6px;flex-wrap:wrap;">'
      + '    <span class="qg-badge block">严重阻断: ' + res.errorCount + '</span>'
      + '    <span class="qg-badge warn">轻微告警: ' + res.warningCount + '</span>'
      +      statusBadge(res.blocked ? 'block' : 'pass', res.blocked ? '流程门禁拦截推进' : '允许放行推进')
      + '  </div>'
      + '</div>'
      + '<div class="qg-panel">'
      + '  <div class="qg-panel-title"><span>段间剧情连贯问题列表（接入 chapterPipelineFsm 门禁）</span><span class="qg-badge info">覆盖人物状态 / 场景衔接 / 因果衔接</span></div>'
      + '  <div class="qg-list">' + cards + '</div>'
      + '</div>';
  }

  function renderQcTab() {
    var r = evaluateQcFixture(state.qcScenario);
    var dv = r.density;
    var ct = r.continuity;
    var guides = [];
    if (dv.blocked) guides.push('对话量：补充 S2/S3 缺失台词，重新核对原剧本字数保留率 ≥ 75%（建议 ≥ 90%）。');
    if (ct.blocked) guides.push('连贯性：修复 ' + ct.errorCount + ' 项严重断裂（服装/伤势/无过渡硬切/无源道具/未承接伏笔）。');
    if (!guides.length) guides.push('全部终检项通过，当前样例满足交付门禁条件。');

    return ''
      + '<div class="qg-row-between">'
      + '  <div style="display:flex;gap:6px;flex-wrap:wrap;">'
      + '    <button type="button" class="qg-btn ' + (state.qcScenario === 'blocked' ? 'is-active' : '') + '" data-qg-qc-sc="blocked">夹具：阻断交付样本</button>'
      + '    <button type="button" class="qg-btn ' + (state.qcScenario === 'ready' ? 'is-active' : '') + '" data-qg-qc-sc="ready">夹具：全绿通过样本</button>'
      + '  </div>'
      + '  <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">'
      + '    <span class="qg-badge info">纯夹具校验 · 未调用 FFmpeg 重跑成片</span>'
      +      statusBadge(r.deliveryStatus, 'deliveryStatus: ' + r.deliveryStatus)
      + '  </div>'
      + '</div>'
      + '<div class="qg-kpi-grid">'
      + '  <div class="qg-kpi"><span class="qg-kpi-label">对话量终检 (checkDialogueVolumeQc)</span><span class="qg-kpi-val">' + (dv.blocked ? 'FAIL' : dv.status === 'warn' ? 'WARN' : 'PASS') + '</span><span class="qg-kpi-sub">字数保留率 ' + pct(dv.charRetention) + ' · 句数 ' + pct(dv.sentenceRetention) + '</span></div>'
      + '  <div class="qg-kpi"><span class="qg-kpi-label">连贯性终检 (checkContinuityQc)</span><span class="qg-kpi-val">' + (ct.blocked ? 'FAIL' : ct.warningCount > 0 ? 'WARN' : 'PASS') + '</span><span class="qg-kpi-sub">' + ct.errorCount + ' 阻断 / ' + ct.warningCount + ' 告警</span></div>'
      + '  <div class="qg-kpi"><span class="qg-kpi-label">综合判定 (verdict)</span><span class="qg-kpi-val">' + r.verdict.toUpperCase() + '</span><span class="qg-kpi-sub">blocked: ' + String(r.blocked) + '</span></div>'
      + '  <div class="qg-kpi"><span class="qg-kpi-label">交付状态 (deliveryStatus)</span><span class="qg-kpi-val">' + esc(r.deliveryStatus) + '</span><span class="qg-kpi-sub">' + (r.blocked ? '已阻断交付' : '允许交付') + '</span></div>'
      + '</div>'
      + '<div class="qg-panel">'
      + '  <div class="qg-panel-title"><span>终检证据与修复指引</span>' + statusBadge(r.blocked ? 'block' : 'pass', r.blocked ? '需修复后重新终检' : '终检放行') + '</div>'
      + '  <div class="qg-list">' + guides.map(function (g) {
            return '<div class="qg-item ' + (r.blocked ? 'is-error' : 'is-pass') + '"><div class="qg-item-desc">' + esc(g) + '</div></div>';
          }).join('') + '</div>'
      + '</div>';
  }


  function renderNovelToScriptTab() {
    var mode = state.n2sScenario || 'blocked';
    var isBlocked = mode === 'blocked';
    var issues = isBlocked
      ? [
          { scene: '第 1 场 (scene_1)', field: 'conflict.obstacle', sev: 'block', msg: '缺少冲突阻碍（conflict.obstacle）', sug: '补充阻止目标达成的对手、困境或限制条件。' },
          { scene: '第 2 场 (scene_2)', field: 'timeOfDay', sev: 'block', msg: '缺少时间标识（timeOfDay）', sug: '填写「日」「夜」「黄昏」「清晨」等时间标识。' },
          { scene: '第 2 场 (scene_2)', field: 'hook', sev: 'block', msg: '结尾第 2 场缺少悬念/反转钩子（hook）', sug: '在结尾场显式标注 hook（未决危机/反转/提问）。' },
          { scene: 'ALL_SCENES', field: 'dialogue', sev: 'block', msg: '对白保留率 41.2% < 阻断阈值 75%（直接复用 dialogueDensity.js）', sug: '保留原文核心台词，避免将对白概括为叙述。' },
        ]
      : [];
    return ''
      + '<div class="qg-row-between">'
      + '  <div style="display:flex;gap:6px;flex-wrap:wrap;">'
      + '    <button type="button" class="qg-btn ' + (isBlocked ? 'is-active' : '') + '" data-qg-n2s-sc="blocked">夹具：缺失冲突/钩子/对白（阻断）</button>'
      + '    <button type="button" class="qg-btn ' + (!isBlocked ? 'is-active' : '') + '" data-qg-n2s-sc="pass">夹具：完整达标样本（通过）</button>'
      + '  </div>'
      + '  <div style="display:flex;gap:6px;flex-wrap:wrap;">'
      + '    <span class="qg-badge info">复用 dialogueDensity.js</span>'
      +      statusBadge(isBlocked ? 'block' : 'pass', isBlocked ? '门禁阻断 (' + issues.length + ' 项错误)' : '门禁通过 (0 阻断)')
      + '  </div>'
      + '</div>'
      + '<div class="qg-panel">'
      + '  <div class="qg-panel-title"><span>A. 小说转剧本门禁（对白 / 冲突三要素 / 结尾钩子 / 6 字段场次结构）</span><span class="qg-badge">src/core/novelToScriptGate.js</span></div>'
      + '  <div class="qg-list">'
      + (issues.length
          ? issues.map(function (i) {
              return '<div class="qg-item is-error"><div class="qg-item-head">' + statusBadge('block', 'error') + '<span class="qg-badge info">' + esc(i.field) + '</span><span>' + esc(i.scene) + '</span></div><div class="qg-item-desc">' + esc(i.msg) + '</div><div class="qg-item-meta">修法建议：' + esc(i.sug) + '</div></div>';
            }).join('')
          : '<div class="qg-item is-pass"><div class="qg-item-head">' + statusBadge('pass', '通过') + '<span>2/2 场结构完整</span></div><div class="qg-item-desc">场号/内外景/地点/时间/人物/场次目标齐全，冲突（goal/obstacle/turn）完整，结尾场含显式钩子，对白保留率 100%。</div></div>')
      + '  </div>'
      + '</div>';
  }

  function renderScriptToStoryboardTab() {
    var mode = state.s2sbScenario || 'blocked';
    var isBlocked = mode === 'blocked';
    var issues = isBlocked
      ? [
          { shot: 'S2 (#2) · scene_2', field: 'duration_constraint', sev: 'block', msg: '时长 11s 超过 Flow 单段上限 8s（FLOW_CLIP_SEC = 8）', sug: '调用 flowDurationPlanner 自动拆分为 ≤ 8s 子段，不得删减对白。' },
          { shot: 'S3 (#3) · scene_1', field: 'scene_order', sev: 'block', msg: '场序倒置：回到第 1 场，前镜已进入第 2 场', sug: '保持分镜严格按剧本场次先后顺序排列。' },
          { shot: 'S3 (#3) · scene_1', field: 'shot_fields', sev: 'block', msg: '缺少机位/运镜字段 camera 与景别 shotSize', sug: '补齐五字段：shotSize / camera / action / dialogue / durationSec。' },
          { shot: 'scene_3', field: 'scene_coverage', sev: 'block', msg: '漏场阻断：第 3 场未拆解任何分镜（覆盖率 66.7% < 100%）', sug: '补充第 3 场分镜，确保场次覆盖率达到 100%。' },
        ]
      : [];
    return ''
      + '<div class="qg-row-between">'
      + '  <div style="display:flex;gap:6px;flex-wrap:wrap;">'
      + '    <button type="button" class="qg-btn ' + (isBlocked ? 'is-active' : '') + '" data-qg-s2sb-sc="blocked">夹具：漏场/错序/缺五字段/超 8s（阻断）</button>'
      + '    <button type="button" class="qg-btn ' + (!isBlocked ? 'is-active' : '') + '" data-qg-s2sb-sc="pass">夹具：覆盖率 100% 且 ≤8s（通过）</button>'
      + '  </div>'
      + '  <div style="display:flex;gap:6px;flex-wrap:wrap;">'
      + '    <span class="qg-badge info">FLOW_CLIP_SEC = 8</span>'
      +      statusBadge(isBlocked ? 'block' : 'pass', isBlocked ? '门禁阻断 (' + issues.length + ' 项错误)' : '门禁通过 (覆盖率 100%)')
      + '  </div>'
      + '</div>'
      + '<div class="qg-panel">'
      + '  <div class="qg-panel-title"><span>B. 剧本转分镜门禁（按场拆镜 / 五字段齐全 / 覆盖率 100% / Flow ≤8s）</span><span class="qg-badge">src/core/scriptToStoryboardGate.js</span></div>'
      + '  <div class="qg-list">'
      + (issues.length
          ? issues.map(function (i) {
              return '<div class="qg-item is-error"><div class="qg-item-head">' + statusBadge('block', 'error') + '<span class="qg-badge info">' + esc(i.field) + '</span><span>' + esc(i.shot) + '</span></div><div class="qg-item-desc">' + esc(i.msg) + '</div><div class="qg-item-meta">修法建议：' + esc(i.sug) + '</div></div>';
            }).join('')
          : '<div class="qg-item is-pass"><div class="qg-item-head">' + statusBadge('pass', '通过') + '<span>场次覆盖率 100% · 全部 ≤ 8s</span></div><div class="qg-item-desc">不跨场混拆、镜序与场序严格一致，五字段（shotSize/camera/action/dialogue/durationSec）齐全，对白保留率 100%。</div></div>')
      + '  </div>'
      + '</div>';
  }

  function renderModal() {
    var backdrop = document.getElementById('qualityGatesModal');
    if (!backdrop) return;

    var tabContent = state.activeTab === 'density'
      ? renderDensityTab()
      : state.activeTab === 'continuity'
        ? renderContinuityTab()
        : state.activeTab === 'qc'
          ? renderQcTab()
          : state.activeTab === 'n2s'
            ? renderNovelToScriptTab()
            : renderScriptToStoryboardTab();

    backdrop.innerHTML = ''
      + '<div class="qg-modal" role="dialog" aria-modal="true" aria-labelledby="qgModalTitle">'
      + '  <div class="qg-header">'
      + '    <div class="qg-title-wrap">'
      + '      <div class="qg-title" id="qgModalTitle">质量门禁中心 · 对白密度 / 段间连贯 / 成片 QC</div>'
      + '      <div class="qg-subtitle">单一阈值常量 (WARN 90% / BLOCK 75%) · 复用 segmentRules.js 计字 · 离线 file:// 可用 · 绝不触发 FFmpeg 重跑成片</div>'
      + '    </div>'
      + '    <div class="qg-header-actions">'
      + '      <button type="button" class="qg-btn" id="btnCloseQualityGates">关闭</button>'
      + '    </div>'
      + '  </div>'
      + '  <div class="qg-tabs" role="tablist">'
      + '    <button type="button" class="qg-tab ' + (state.activeTab === 'density' ? 'is-active' : '') + '" data-qg-tab="density">1. 对白密度检查</button>'
      + '    <button type="button" class="qg-tab ' + (state.activeTab === 'continuity' ? 'is-active' : '') + '" data-qg-tab="continuity">2. 段间剧情连贯校验</button>'
      + '    <button type="button" class="qg-tab ' + (state.activeTab === 'qc' ? 'is-active' : '') + '" data-qg-tab="qc">3. 成片 QC 终检报告</button>'
      + '    <button type="button" class="qg-tab ' + (state.activeTab === 'n2s' ? 'is-active' : '') + '" data-qg-tab="n2s">4. 小说转剧本门禁</button>'
      + '    <button type="button" class="qg-tab ' + (state.activeTab === 's2sb' ? 'is-active' : '') + '" data-qg-tab="s2sb">5. 剧本转分镜门禁</button>'
      + '  </div>'
      + '  <div class="qg-body">'
      +      tabContent
      + '    <div class="qg-footer-note">门禁说明：严重阻断（error）会拦截 chapterPipelineFsm 推进并将 QC deliveryStatus 置为 blocked；轻微告警（warning）提示但不阻断流程。</div>'
      + '  </div>'
      + '</div>';

    var closeBtn = document.getElementById('btnCloseQualityGates');
    if (closeBtn) closeBtn.addEventListener('click', closeModal);

    backdrop.querySelectorAll('[data-qg-tab]').forEach(function (el) {
      el.addEventListener('click', function () {
        state.activeTab = el.getAttribute('data-qg-tab');
        renderModal();
      });
    });

    backdrop.querySelectorAll('[data-qg-density-sc]').forEach(function (el) {
      el.addEventListener('click', function () {
        state.densityScenario = el.getAttribute('data-qg-density-sc');
        renderModal();
      });
    });

    backdrop.querySelectorAll('[data-qg-cont-sc]').forEach(function (el) {
      el.addEventListener('click', function () {
        state.continuityScenario = el.getAttribute('data-qg-cont-sc');
        renderModal();
      });
    });

    backdrop.querySelectorAll('[data-qg-qc-sc]').forEach(function (el) {
      el.addEventListener('click', function () {
        state.qcScenario = el.getAttribute('data-qg-qc-sc');
        renderModal();
      });
    });
    backdrop.querySelectorAll('[data-qg-n2s-sc]').forEach(function (el) {
      el.addEventListener('click', function () {
        state.n2sScenario = el.getAttribute('data-qg-n2s-sc');
        renderModal();
      });
    });
    backdrop.querySelectorAll('[data-qg-s2sb-sc]').forEach(function (el) {
      el.addEventListener('click', function () {
        state.s2sbScenario = el.getAttribute('data-qg-s2sb-sc');
        renderModal();
      });
    });

    var trimCb = document.getElementById('qgConfirmedTrim');
    if (trimCb) {
      trimCb.addEventListener('change', function () {
        state.confirmedTrim = Boolean(trimCb.checked);
        renderModal();
      });
    }
    var trimInput = document.getElementById('qgTrimReason');
    if (trimInput) {
      trimInput.addEventListener('input', function () {
        state.trimReason = trimInput.value;
      });
    }
  }

  function openModal(tab) {
    if (tab) state.activeTab = tab;
    var backdrop = document.getElementById('qualityGatesModal');
    if (!backdrop) return;
    renderModal();
    backdrop.classList.add('open');
  }

  function closeModal() {
    var backdrop = document.getElementById('qualityGatesModal');
    if (backdrop) backdrop.classList.remove('open');
  }

  function init() {
    var btn = document.getElementById('btnQualityGates');
    if (btn) btn.addEventListener('click', function () { openModal(); });
    var backdrop = document.getElementById('qualityGatesModal');
    if (backdrop) {
      backdrop.addEventListener('click', function (e) {
        if (e.target === backdrop) closeModal();
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  window.ReelNodeQualityGates = {
    WARN_RETENTION: WARN_RETENTION,
    BLOCK_RETENTION: BLOCK_RETENTION,
    PLAN_DEVIATION_FAIL: PLAN_DEVIATION_FAIL,
    open: openModal,
    close: closeModal,
    evaluateDensity: evaluateDensity,
    evaluateContinuity: evaluateContinuity,
    evaluateQcFixture: evaluateQcFixture,
  };
})();
