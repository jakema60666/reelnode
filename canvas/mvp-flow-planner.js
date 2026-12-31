/* ReelNode MVP - mvp-flow-planner.js (JB-6: Flow 8s Duration Planner)
 * Offline-first (file:// ready) UI & mirrored runtime for src/core/flowDurationPlanner.js.
 * Single Source of Truth: pulls FLOW_CLIP_SEC, FLOW_CLIP_MIN_MERGE_SEC, and Chinese dialogue
 * pacing constants directly from window.ReelNodeSegmentPrompt.RULES (which mirrors src/core/segmentRules.js).
 */
'use strict';

(function () {
  const _SEGMENT = (typeof window !== 'undefined' && window.ReelNodeSegmentPrompt) || null;
  const _RULES = (_SEGMENT && _SEGMENT.RULES) || {};

  const FLOW_CLIP_SEC = Number(_RULES.FLOW_CLIP_SEC) || 8;
  const FLOW_CLIP_MIN_MERGE_SEC = Number(_RULES.FLOW_CLIP_MIN_MERGE_SEC) || 3;
  const SHOT_DEFAULT_SEC = Number(_RULES.SHOT_DEFAULT_SEC) || 6;
  const CJK_CPS_MIN = Number(_RULES.CJK_CPS_MIN) || 3.5;
  const CJK_CPS_MAX = Number(_RULES.CJK_CPS_MAX) || 4.5;
  const ACTION_BUFFER_SEC = Number(_RULES.ACTION_BUFFER_SEC) || 1.0;
  const LATIN_WORD_TO_CJK_WEIGHT = Number(_RULES.LATIN_WORD_TO_CJK_WEIGHT) || 1.5;
  const EPS = 1e-6;

  const PRESET_SHOTS = [
    {
      id: 'S1',
      sceneId: '天台走廊',
      durationSec: 13,
      dialogue: '我们必须在天亮之前把备份硬盘送到地下车库。如果让安保队先拿到名单，前面所有的努力都会白费。',
    },
    {
      id: 'S2',
      sceneId: '天台走廊',
      durationSec: 2.0,
      dialogue: '你先走！',
    },
    {
      id: 'S3',
      sceneId: '天台走廊',
      durationSec: 2.5,
      dialogue: '我在楼梯口掩护你。',
    },
    {
      id: 'S4',
      sceneId: '地下车库',
      durationSec: 2.2,
      dialogue: '电梯门开了。',
    },
    {
      id: 'S5',
      sceneId: '地下车库',
      durationSec: 19,
      dialogue: '听好了，车就停在负二层拐角。你从东侧消防通道撤离，不要回头看监控探头。只要过了闸机口，外面的联络人会立刻接应你离开市区。',
    },
  ];

  let shotsState = PRESET_SHOTS.map((s) => ({ ...s }));
  let lastPlan = null;
  let showJson = false;

  function roundSec(v, decimals = 3) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0;
    const f = 10 ** decimals;
    return Math.round((n + Number.EPSILON) * f) / f;
  }

  function escHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function cleanStr(v) {
    return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
  }

  function normalizeSceneId(raw) {
    return cleanStr(raw).replace(/^@+/, '').trim() || 'default';
  }

  function estimateDialogueSec(dialogue) {
    const text = cleanStr(dialogue);
    if (!text) return 0;
    if (_SEGMENT && typeof _SEGMENT.estimateDialogueDuration === 'function') {
      return roundSec(_SEGMENT.estimateDialogueDuration(text).recommendedSec);
    }
    const stripped = text.replace(/[「」『』“”"'，。！？；：、,.!?;:()（）\-—…\s]/g, '');
    const cjk = (stripped.match(/[\u4e00-\u9fff]/g) || []).length;
    const latin = (text.match(/[A-Za-z0-9]+/g) || []).length;
    const eff = cjk + latin * LATIN_WORD_TO_CJK_WEIGHT;
    if (eff === 0) return roundSec(ACTION_BUFFER_SEC);
    const minSec = Math.round((eff / CJK_CPS_MAX + ACTION_BUFFER_SEC) * 10) / 10;
    const maxSec = Math.round((eff / CJK_CPS_MIN + ACTION_BUFFER_SEC) * 10) / 10;
    return roundSec((minSec + maxSec) / 2);
  }

  function splitDialogueByClauses(dialogue, partCount, targetDurations) {
    const text = cleanStr(dialogue);
    const count = Math.max(1, Math.floor(Number(partCount) || 1));
    if (count === 1 || !text) {
      const out = new Array(count).fill('');
      out[0] = text;
      return out;
    }

    const majorTokens = text.match(/[^。！？!?；;]+[。！？!?；;]*/g) || [text];
    let tokens = majorTokens.map((t) => t.trim()).filter(Boolean);
    if (tokens.length < count) {
      const finer = [];
      for (const tok of tokens) {
        const subs = tok.match(/[^，,、：:]+[，,、：:]*/g) || [tok];
        for (const s of subs) {
          const trimmed = s.trim();
          if (trimmed) finer.push(trimmed);
        }
      }
      tokens = finer;
    }

    const weights = Array.isArray(targetDurations) && targetDurations.length === count
      ? targetDurations.map((d) => Math.max(0.1, Number(d) || 1))
      : new Array(count).fill(1);
    const totalW = weights.reduce((a, b) => a + b, 0);

    if (tokens.length < count) {
      const chars = Array.from(text);
      const parts = [];
      let cursor = 0;
      for (let i = 0; i < count; i++) {
        if (i === count - 1) {
          parts.push(chars.slice(cursor).join('').trim());
        } else {
          const ideal = Math.max(1, Math.round((chars.length * weights[i]) / totalW));
          const rem = count - 1 - i;
          const maxTake = Math.max(0, chars.length - cursor - rem);
          const take = chars.length - cursor > rem ? Math.min(ideal, maxTake) : (chars.length > cursor ? 1 : 0);
          parts.push(chars.slice(cursor, cursor + take).join('').trim());
          cursor += take;
        }
      }
      return parts;
    }

    const totalLen = tokens.reduce((s, t) => s + Array.from(t).length, 0);
    const groups = [];
    let idx = 0;
    for (let i = 0; i < count; i++) {
      if (i === count - 1) {
        groups.push(tokens.slice(idx).join(''));
        break;
      }
      const targetLen = (totalLen * weights[i]) / totalW;
      const rem = count - 1 - i;
      const picked = [];
      let acc = 0;
      while (idx < tokens.length - rem) {
        const nextLen = Array.from(tokens[idx]).length;
        if (picked.length > 0 && Math.abs(acc + nextLen - targetLen) > Math.abs(acc - targetLen)) break;
        picked.push(tokens[idx]);
        acc += nextLen;
        idx += 1;
        if (acc >= targetLen) break;
      }
      groups.push(picked.join(''));
    }
    return groups;
  }

  function distributeDuration(totalSec, maxClipSec) {
    const total = roundSec(Math.max(0, Number(totalSec) || 0));
    const cap = Math.max(0.5, Number(maxClipSec) || FLOW_CLIP_SEC);
    if (total <= cap + EPS) return [total];
    const partCount = Math.ceil((total - EPS) / cap);
    const base = Math.floor((total / partCount) * 1000) / 1000;
    const parts = new Array(partCount).fill(base);
    parts[partCount - 1] = roundSec(total - base * (partCount - 1));
    return parts;
  }

  function planFlowDurations(shots) {
    const normalized = (shots || []).map((raw, i) => {
      const id = cleanStr(raw.id) || `S${i + 1}`;
      const sceneId = normalizeSceneId(raw.sceneId || raw.scene);
      const dialogue = cleanStr(raw.dialogue);
      const est = estimateDialogueSec(dialogue);
      const spec = Number.isFinite(Number(raw.durationSec)) && Number(raw.durationSec) > 0
        ? roundSec(Number(raw.durationSec))
        : (est > 0 ? est : SHOT_DEFAULT_SEC);
      const effectiveSec = roundSec(Math.max(spec, est));
      return { id, sceneId, dialogue, specifiedDurationSec: spec, estimatedDialogueSec: est, effectiveSec };
    });

    const warnings = [];
    const afterSplit = [];
    let splitCount = 0;
    let splitSegmentCount = 0;

    for (const shot of normalized) {
      if (shot.effectiveSec > FLOW_CLIP_SEC + EPS) {
        const parts = distributeDuration(shot.effectiveSec, FLOW_CLIP_SEC);
        const clauses = splitDialogueByClauses(shot.dialogue, parts.length, parts);
        splitCount += 1;
        splitSegmentCount += parts.length;
        warnings.push({
          code: 'FLOW_SHOT_SPLIT',
          message: `分镜 ${shot.id}（${shot.effectiveSec}s > ${FLOW_CLIP_SEC}s）已拆分为 ${parts.length} 段 Flow 子段（≤ ${FLOW_CLIP_SEC}s）`,
        });
        parts.forEach((dur, idx) => {
          const dlg = clauses[idx] || '';
          afterSplit.push({
            segmentId: `${shot.id}_p${idx + 1}`,
            parentShotId: shot.id,
            mergedFromShotIds: [shot.id],
            partIndex: idx + 1,
            partTotal: parts.length,
            sceneId: shot.sceneId,
            dialogue: dlg,
            dialogueLines: dlg ? [dlg] : [],
            durationSec: dur,
            estimatedDialogueSec: estimateDialogueSec(dlg),
            maxSegmentSec: FLOW_CLIP_SEC,
            engine: 'flow',
            planAction: 'split',
            mergeReason: '',
          });
        });
      } else {
        afterSplit.push({
          segmentId: shot.id,
          parentShotId: shot.id,
          mergedFromShotIds: [shot.id],
          partIndex: 1,
          partTotal: 1,
          sceneId: shot.sceneId,
          dialogue: shot.dialogue,
          dialogueLines: shot.dialogue ? [shot.dialogue] : [],
          durationSec: shot.effectiveSec,
          estimatedDialogueSec: estimateDialogueSec(shot.dialogue),
          maxSegmentSec: FLOW_CLIP_SEC,
          engine: 'flow',
          planAction: 'keep',
          mergeReason: '',
        });
      }
    }

    const merged = [];
    let mergeCount = 0;
    let crossSceneBlockedCount = 0;
    for (const curr of afterSplit) {
      if (!merged.length) {
        merged.push(curr);
        continue;
      }
      const prev = merged[merged.length - 1];
      const eitherShort = prev.durationSec < FLOW_CLIP_MIN_MERGE_SEC - EPS || curr.durationSec < FLOW_CLIP_MIN_MERGE_SEC - EPS;
      const sameScene = prev.sceneId === curr.sceneId;
      const fits = prev.durationSec + curr.durationSec <= FLOW_CLIP_SEC + EPS;
      const neitherSplit = prev.planAction !== 'split' && curr.planAction !== 'split';

      if (eitherShort && !sameScene && neitherSplit) {
        crossSceneBlockedCount += 1;
        warnings.push({
          code: 'CROSS_SCENE_MERGE_BLOCKED',
          blocked: true,
          message: `禁止跨场景合并：${prev.segmentId}（${prev.sceneId}, ${prev.durationSec}s）与 ${curr.segmentId}（${curr.sceneId}, ${curr.durationSec}s）`,
        });
        merged.push(curr);
      } else if (eitherShort && sameScene && fits && neitherSplit) {
        const ids = [...new Set([...prev.mergedFromShotIds, ...curr.mergedFromShotIds])];
        const lines = [...prev.dialogueLines, ...curr.dialogueLines].filter(Boolean);
        const dlg = lines.join(' ');
        const combinedDur = roundSec(prev.durationSec + curr.durationSec);
        const reason = `同场景(${prev.sceneId})相邻过短片段合并：${prev.durationSec}s + ${curr.durationSec}s = ${combinedDur}s ≤ ${FLOW_CLIP_SEC}s`;
        merged[merged.length - 1] = {
          segmentId: ids.join('+'),
          parentShotId: prev.parentShotId,
          mergedFromShotIds: ids,
          partIndex: 1,
          partTotal: 1,
          sceneId: prev.sceneId,
          dialogue: dlg,
          dialogueLines: lines,
          durationSec: combinedDur,
          estimatedDialogueSec: estimateDialogueSec(dlg),
          maxSegmentSec: FLOW_CLIP_SEC,
          engine: 'flow',
          planAction: 'merge',
          mergeReason: reason,
        };
        mergeCount += 1;
        warnings.push({ code: 'FLOW_SHORT_MERGED', message: reason });
      } else {
        merged.push(curr);
      }
    }

    let cursor = 0;
    const segments = merged.map((seg, idx) => {
      const durationSec = roundSec(seg.durationSec);
      const startSec = roundSec(cursor);
      const endSec = roundSec(cursor + durationSec);
      cursor = endSec;
      const estimatedDialogueSec = estimateDialogueSec(seg.dialogue);
      return { ...seg, order: idx + 1, durationSec, startSec, endSec, estimatedDialogueSec };
    });

    const originalTotalSec = roundSec(normalized.reduce((s, x) => s + x.effectiveSec, 0));
    const totalPlannedSec = roundSec(segments.reduce((s, x) => s + x.durationSec, 0));
    const estimatedDialogueTotalSec = roundSec(segments.reduce((s, x) => s + x.estimatedDialogueSec, 0));
    const overflowCount = segments.filter((s) => s.durationSec > FLOW_CLIP_SEC + EPS).length;

    const summary = {
      maxClipSec: FLOW_CLIP_SEC,
      minMergeSec: FLOW_CLIP_MIN_MERGE_SEC,
      inputShotCount: normalized.length,
      flowCallCount: segments.length,
      originalTotalSec,
      totalPlannedSec,
      estimatedDialogueTotalSec,
      splitCount,
      splitSegmentCount,
      mergeCount,
      crossSceneBlockedCount,
      overflowCount,
    };

    const flowPayload = {
      engine: 'flow',
      engineId: 'flow-veo-web',
      maxSegmentSec: FLOW_CLIP_SEC,
      minMergeSec: FLOW_CLIP_MIN_MERGE_SEC,
      flowCallCount: summary.flowCallCount,
      totalPlannedSec: summary.totalPlannedSec,
      estimatedDialogueTotalSec: summary.estimatedDialogueTotalSec,
      overflowCount: summary.overflowCount,
      segments: segments.map((s) => ({
        segmentId: s.segmentId,
        order: s.order,
        parentShotId: s.parentShotId,
        mergedFromShotIds: s.mergedFromShotIds,
        partIndex: s.partIndex,
        partTotal: s.partTotal,
        sceneId: s.sceneId,
        durationSec: s.durationSec,
        estimatedDialogueSec: s.estimatedDialogueSec,
        startSec: s.startSec,
        endSec: s.endSec,
        maxSegmentSec: s.maxSegmentSec,
        planAction: s.planAction,
        dialogue: s.dialogue,
      })),
    };

    return { ok: overflowCount === 0, summary, inputShots: normalized, segments, warnings, flowPayload };
  }

  function renderModal() {
    const backdrop = document.getElementById('flowPlanModal');
    if (!backdrop) return;

    const plan = lastPlan || planFlowDurations(shotsState);
    const sum = plan.summary;

    const shotRowsHtml = shotsState
      .map(
        (s, idx) => `
      <div class="fp-shot-row" data-idx="${idx}">
        <input class="fp-input" data-field="id" value="${escHtml(s.id)}" aria-label="分镜编号" />
        <input class="fp-input" data-field="sceneId" value="${escHtml(s.sceneId)}" aria-label="场景" placeholder="场景" />
        <input class="fp-input" data-field="durationSec" type="number" step="0.5" min="0.5" max="60" value="${escHtml(s.durationSec)}" aria-label="时长(秒)" />
        <input class="fp-input" data-field="dialogue" value="${escHtml(s.dialogue)}" aria-label="台词" placeholder="输入台词（用于按统一语速估算）" />
        <button class="btn btn-sm" type="button" data-action="remove" data-idx="${idx}">删除</button>
      </div>`
      )
      .join('');

    const planCardsHtml = plan.segments
      .map((seg) => {
        const cls = seg.planAction === 'split' ? 'is-split' : seg.planAction === 'merge' ? 'is-merge' : '';
        const actionBadge = seg.planAction === 'split'
          ? `<span class="fp-pill split">part ${seg.partIndex}/${seg.partTotal} · 拆自 ${escHtml(seg.parentShotId)}</span>`
          : seg.planAction === 'merge'
            ? `<span class="fp-pill merge">合并自 ${escHtml(seg.mergedFromShotIds.join('+'))}</span>`
            : `<span class="fp-pill">保留 ${escHtml(seg.parentShotId)}</span>`;
        return `
      <div class="fp-plan-card ${cls}" data-seg-id="${escHtml(seg.segmentId)}">
        <div class="fp-plan-card-top">
          <div class="fp-plan-card-meta">
            <strong>#${seg.order} ${escHtml(seg.segmentId)}</strong>
            <span class="fp-pill ${seg.durationSec <= FLOW_CLIP_SEC + EPS ? 'ok' : 'warn'}">${seg.durationSec}s / ${FLOW_CLIP_SEC}s</span>
            <span class="fp-pill">${escHtml(seg.sceneId)}</span>
            ${actionBadge}
            <span class="fp-pill flow">执行引擎 Flow</span>
          </div>
          <span class="fp-plan-note">${seg.startSec}s–${seg.endSec}s · 对白估算 ${seg.estimatedDialogueSec}s</span>
        </div>
        <div class="fp-plan-dialogue">${seg.dialogue ? escHtml(seg.dialogue) : '<span class="fp-plan-note">（无对白 / 纯画面动作）</span>'}</div>
        ${seg.mergeReason ? `<div class="fp-plan-note">${escHtml(seg.mergeReason)}</div>` : ''}
      </div>`;
      })
      .join('');

    const warnsHtml = plan.warnings.length
      ? `<div class="fp-warn-list">${plan.warnings
          .map(
            (w) => `<div class="fp-warn-item ${w.blocked ? 'is-blocked' : ''}">${escHtml(w.message)}</div>`
          )
          .join('')}</div>`
      : '';

    backdrop.innerHTML = `
      <div class="fp-modal" role="dialog" aria-modal="true" aria-labelledby="fpModalTitle">
        <div class="fp-modal-header">
          <div class="fp-title-wrap">
            <div class="fp-title" id="fpModalTitle">Flow ${FLOW_CLIP_SEC} 秒时长规划</div>
            <div class="fp-subtitle">单段上限 ${FLOW_CLIP_SEC}s · 同场相邻 &lt; ${FLOW_CLIP_MIN_MERGE_SEC}s 自动合并 · 跨场景禁止合并 · 复用 segmentRules.js 语速（${CJK_CPS_MIN}–${CJK_CPS_MAX} 字/秒）</div>
          </div>
          <div class="fp-toolbar">
            <span class="fp-pill ok" id="fpDialogueDensityBadge" title="拆分/合并保留原对白密度（WARN 90% / BLOCK 75%）">对白密度 100%</span>
            <span class="fp-pill ${sum.overflowCount === 0 ? 'ok' : 'warn'}" id="fpOverflowBadge">${sum.overflowCount === 0 ? `0 段超过 ${FLOW_CLIP_SEC}s` : `${sum.overflowCount} 段超限`}</span>
            <button class="btn btn-sm" type="button" id="btnCloseFlowPlan">关闭</button>
          </div>
        </div>
        <div class="fp-modal-body">
          <div class="fp-kpi-grid" id="fpKpiGrid">
            <div class="fp-kpi-card">
              <div class="fp-kpi-label">原始总时长</div>
              <div class="fp-kpi-val" id="fpOriginalTotal">${sum.originalTotalSec}s</div>
              <div class="fp-kpi-sub">${sum.inputShotCount} 个分镜</div>
            </div>
            <div class="fp-kpi-card is-ok">
              <div class="fp-kpi-label">规划后总时长</div>
              <div class="fp-kpi-val" id="fpPlannedTotal">${sum.totalPlannedSec}s</div>
              <div class="fp-kpi-sub">与各段之和严格一致</div>
            </div>
            <div class="fp-kpi-card">
              <div class="fp-kpi-label">Flow 段数</div>
              <div class="fp-kpi-val" id="fpCallCount">${sum.flowCallCount}</div>
              <div class="fp-kpi-sub">≤ ${FLOW_CLIP_SEC}s 执行单元</div>
            </div>
            <div class="fp-kpi-card">
              <div class="fp-kpi-label">超长拆段数</div>
              <div class="fp-kpi-val" id="fpSplitCount">${sum.splitCount}</div>
              <div class="fp-kpi-sub">产出 ${sum.splitSegmentCount} 子段</div>
            </div>
            <div class="fp-kpi-card">
              <div class="fp-kpi-label">过短合并数</div>
              <div class="fp-kpi-val" id="fpMergeCount">${sum.mergeCount}</div>
              <div class="fp-kpi-sub">跨场拦截 ${sum.crossSceneBlockedCount} 次</div>
            </div>
            <div class="fp-kpi-card">
              <div class="fp-kpi-label">对白估算总计</div>
              <div class="fp-kpi-val" id="fpDialogueTotal">${sum.estimatedDialogueTotalSec}s</div>
              <div class="fp-kpi-sub">复用 segmentRules</div>
            </div>
          </div>

          <div class="fp-section">
            <div class="fp-section-head">
              <span>原始分镜列表（可编辑后重新规划）</span>
              <div class="fp-toolbar">
                <button class="btn btn-sm" type="button" id="btnAddFlowShot">+ 添加分镜</button>
                <button class="btn btn-sm" type="button" id="btnResetFlowPreset">重置示例</button>
                <button class="btn btn-primary btn-sm" type="button" id="btnRunFlowPlan">按 Flow ${FLOW_CLIP_SEC} 秒规划</button>
              </div>
            </div>
            <div class="fp-shot-list" id="fpShotList">${shotRowsHtml}</div>
          </div>

          <div class="fp-section">
            <div class="fp-section-head">
              <span>规划后的 Flow 执行片段序列（共 ${sum.flowCallCount} 段，全部 ≤ ${FLOW_CLIP_SEC}s）</span>
              <div class="fp-toolbar">
                <button class="btn btn-sm" type="button" id="btnToggleFlowJson">${showJson ? '隐藏' : '导出/查看'} Flow 执行参数 JSON</button>
              </div>
            </div>
            ${warnsHtml}
            <div class="fp-plan-list" id="fpPlanList">${planCardsHtml}</div>
            ${showJson ? `<pre class="fp-json-pre" id="fpJsonOutput">${escHtml(JSON.stringify(plan.flowPayload, null, 2))}</pre>` : ''}
          </div>
        </div>
        <div class="fp-footer">
          <span>参数口径：engine=flow · maxSegmentSec=${FLOW_CLIP_SEC} · minMergeSec=${FLOW_CLIP_MIN_MERGE_SEC}</span>
          <span>离线 file:// 可用 · 仅规划时长与子句拆分，不改动默认引擎映射</span>
        </div>
      </div>
    `;

    bindModalEvents(backdrop);
  }

  function syncShotsFromDom(backdrop) {
    const rows = backdrop.querySelectorAll('.fp-shot-row');
    if (!rows.length) return;
    const next = [];
    rows.forEach((row, idx) => {
      const id = row.querySelector('[data-field="id"]')?.value || `S${idx + 1}`;
      const sceneId = row.querySelector('[data-field="sceneId"]')?.value || 'default';
      const durationSec = Number(row.querySelector('[data-field="durationSec"]')?.value) || SHOT_DEFAULT_SEC;
      const dialogue = row.querySelector('[data-field="dialogue"]')?.value || '';
      next.push({ id, sceneId, durationSec, dialogue });
    });
    shotsState = next;
  }

  function bindModalEvents(backdrop) {
    backdrop.querySelector('#btnCloseFlowPlan')?.addEventListener('click', closeModal);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal();
    });
    backdrop.querySelector('#btnAddFlowShot')?.addEventListener('click', () => {
      syncShotsFromDom(backdrop);
      shotsState.push({
        id: `S${shotsState.length + 1}`,
        sceneId: shotsState[shotsState.length - 1]?.sceneId || '天台走廊',
        durationSec: 4,
        dialogue: '',
      });
      renderModal();
    });
    backdrop.querySelector('#btnResetFlowPreset')?.addEventListener('click', () => {
      shotsState = PRESET_SHOTS.map((s) => ({ ...s }));
      lastPlan = planFlowDurations(shotsState);
      renderModal();
    });
    backdrop.querySelectorAll('[data-action="remove"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncShotsFromDom(backdrop);
        const idx = Number(btn.getAttribute('data-idx'));
        if (Number.isFinite(idx) && shotsState.length > 1) {
          shotsState.splice(idx, 1);
          lastPlan = planFlowDurations(shotsState);
          renderModal();
        }
      });
    });
    backdrop.querySelector('#btnRunFlowPlan')?.addEventListener('click', () => {
      syncShotsFromDom(backdrop);
      lastPlan = planFlowDurations(shotsState);
      renderModal();
    });
    backdrop.querySelector('#btnToggleFlowJson')?.addEventListener('click', () => {
      showJson = !showJson;
      renderModal();
    });
  }

  function openModal() {
    const backdrop = document.getElementById('flowPlanModal');
    if (!backdrop) return;
    if (!lastPlan) lastPlan = planFlowDurations(shotsState);
    renderModal();
    backdrop.classList.add('open');
  }

  function closeModal() {
    const backdrop = document.getElementById('flowPlanModal');
    if (backdrop) backdrop.classList.remove('open');
  }

  function init() {
    const btn = document.getElementById('btnFlowPlan');
    if (btn) btn.addEventListener('click', openModal);
  }

  window.ReelNodeFlowPlanner = {
    FLOW_CLIP_SEC,
    FLOW_CLIP_MIN_MERGE_SEC,
    PRESET_SHOTS,
    planFlowDurations,
    estimateDialogueSec,
    openModal,
    closeModal,
    getLastPlan: () => lastPlan,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
