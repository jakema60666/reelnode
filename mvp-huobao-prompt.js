/* ReelNode MVP - mvp-huobao-prompt.js
 * Browser runtime & UI panel for huobao-drama (chatfire-AI) prompt rules:
 *  1. Timed 3-second segment video_prompt format
 *  2. 8-15s storyboard block (same-scene constraint) & 【镜头N】 -> 1-2 x 3s segment mapping
 *  3. bgmPrompt / sfx / emotionBeat metadata completion
 *  4. Dual prompts: image_prompt (static first frame) vs. video_prompt (dynamic timeline)
 *  5. Single-shot 4-12s duration estimation & validation from dialogue length
 *  6. Compliance validator (psychology terms, literary metaphors, unapproved dialogue)
 */
'use strict';

(function () {
  const SEGMENT_SEC = 3;
  const BLOCK_MIN_SEC = 8;
  const BLOCK_MAX_SEC = 15;
  const SHOT_MIN_SEC = 4;
  const SHOT_MAX_SEC = 12;
  const CJK_CPS_MIN = 3.5;
  const CJK_CPS_MAX = 4.5;
  const ACTION_BUFFER_SEC = 1.0;

  const PSYCHOLOGY_TERMS = [
    '心中暗想', '内心', '感到', '觉得', '意识到', '思绪',
    '暗自', '心想', '心里', '仿佛觉得', '暗想', '心头一紧', '心中一惊', '脑海里',
  ];
  const METAPHOR_PATTERNS = [
    /如同/g, /宛如/g, /犹如/g, /好似/g, /仿佛/g, /宛若/g, /恰似/g,
    /像[^，。！？；\n]{1,14}一样/g,
    /似[^，。！？；\n]{1,14}般/g,
    /如[^，。！？；\n]{1,14}般/g,
  ];
  const STATIC_MOTION_TERMS = ['转身跑', '飞快', '猛地推开', '急速', '一边走一边', '逐渐', '缓缓走来', '开口说', '说完', '然后', '接着'];

  function cleanStr(v) {
    return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
  }
  function safeHtml(s) {
    return typeof escapeHtml === 'function'
      ? escapeHtml(s)
      : String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }
  function safeAttr(s) {
    return typeof escapeAttr === 'function' ? escapeAttr(s) : safeHtml(s);
  }
  function normalizeAt(name) {
    const s = cleanStr(name);
    if (!s) return '';
    return s.startsWith('@') ? s : '@' + s;
  }
  function uniqueList(arr) {
    const seen = new Set();
    const out = [];
    for (const item of arr || []) {
      const s = cleanStr(item);
      if (!s || seen.has(s)) continue;
      seen.add(s);
      out.push(s);
    }
    return out;
  }

  function countDialogueUnits(dialogue) {
    const raw = cleanStr(dialogue);
    if (!raw) return { cjkChars: 0, latinTokens: 0, effectiveChars: 0 };
    const cjk = (raw.match(/[\u4e00-\u9fff]/g) || []).length;
    const latin = (raw.match(/[A-Za-z0-9]+/g) || []).length;
    return { cjkChars: cjk, latinTokens: latin, effectiveChars: cjk + latin * 1.5 };
  }

  function estimateDialogueDuration(dialogue) {
    const u = countDialogueUnits(dialogue);
    if (u.effectiveChars === 0) {
      return { ...u, minSec: ACTION_BUFFER_SEC, maxSec: ACTION_BUFFER_SEC, recommendedSec: SHOT_MIN_SEC };
    }
    const minSec = Math.round((u.effectiveChars / CJK_CPS_MAX + ACTION_BUFFER_SEC) * 10) / 10;
    const maxSec = Math.round((u.effectiveChars / CJK_CPS_MIN + ACTION_BUFFER_SEC) * 10) / 10;
    return { ...u, minSec, maxSec, recommendedSec: Math.round(((minSec + maxSec) / 2) * 10) / 10 };
  }

  function extractQuotes(text) {
    const s = cleanStr(text);
    const out = [];
    const re = /[“「『"]([^”」』"\n]+)[”」』"]/g;
    let m;
    while ((m = re.exec(s)) !== null) {
      const q = cleanStr(m[1]);
      if (q) out.push(q);
    }
    return out;
  }

  function normMatch(s) {
    return cleanStr(s).replace(/[，。！？；：、,.!?;:（）()【】\[\]「」『』“”"'\s—…-]/g, '').toLowerCase();
  }

  function splitDialogue(dialogue, segCount) {
    const s = cleanStr(dialogue);
    if (!s || segCount <= 1) return [s];
    const clauses = s.split(/(?<=[，。！？；,.!?;])/).map((c) => c.trim()).filter(Boolean);
    if (clauses.length <= 1) {
      const mid = Math.ceil(s.length / segCount);
      return Array.from({ length: segCount }, (_, i) => s.slice(i * mid, (i + 1) * mid));
    }
    const out = Array.from({ length: segCount }, () => '');
    clauses.forEach((c, idx) => {
      const b = Math.min(segCount - 1, Math.floor((idx * segCount) / clauses.length));
      out[b] = out[b] ? out[b] + c : c;
    });
    return out;
  }

  function generateDualPrompts(block, opts = {}) {
    const defaultScene = normalizeAt(block.scene || '');
    const defaultChars = uniqueList((block.characters || '').split(/[\s,，、]+/).map(normalizeAt).filter(Boolean));
    const shots = (block.shots || []).map((sh, i) => ({
      shotIndex: i + 1,
      scene: normalizeAt(sh.scene || defaultScene),
      characters: uniqueList(
        (cleanStr(sh.characters) ? cleanStr(sh.characters).split(/[\s,，、]+/).map(normalizeAt) : defaultChars).filter(Boolean)
      ),
      camera: cleanStr(sh.camera || '中景固定镜头'),
      action: cleanStr(sh.action || ''),
      dialogue: cleanStr(sh.dialogue || ''),
      atmosphere: cleanStr(sh.atmosphere || block.atmosphere || '环境光影稳定'),
      durationSec: Number(sh.durationSec) || 6,
      composition: cleanStr(sh.composition || ''),
      lighting: cleanStr(sh.lighting || ''),
    }));

    const segments = [];
    const shotMappings = [];
    let cursor = 0;

    shots.forEach((sh, i) => {
      const segCount = Math.max(1, Math.ceil(sh.durationSec / SEGMENT_SEC));
      const partsD = sh.dialogue && segCount > 1 ? splitDialogue(sh.dialogue, segCount) : [sh.dialogue];
      const assigned = [];
      for (let k = 0; k < segCount; k += 1) {
        const start = cursor;
        const end = cursor + SEGMENT_SEC;
        cursor = end;
        const range = `${start}-${end}s`;
        assigned.push(range);
        const charTxt = sh.characters.join(' ');
        const actionTxt = k === 0 ? (sh.action || '人物姿态定格后起势') : `${sh.action || '动作推进'}（延续动作与表情收束）`;
        const dTxt = partsD[k] ? `对白：“${partsD[k]}”` : '无对白';
        segments.push({
          timeRange: range,
          shotLabel: `【镜头${i + 1}】`,
          sceneRef: sh.scene,
          text: [range, sh.scene || '@未填场景', sh.camera, `${charTxt} ${actionTxt}`.trim(), dTxt, `氛围：${sh.atmosphere}`].join(' | '),
        });
      }
      shotMappings.push({
        shotLabel: `【镜头${i + 1}】`,
        durationSec: sh.durationSec,
        segmentCount: assigned.length,
        segments: assigned,
        mappingText: `【镜头${i + 1}】 -> ${assigned.join(', ')}`,
      });
    });

    const totalSec = shots.reduce((a, s) => a + s.durationSec, 0);
    const scenesUsed = uniqueList(shots.map((s) => s.scene).filter(Boolean));
    const headerChars = uniqueList(shots.flatMap((s) => s.characters).concat(defaultChars));
    const first = shots[0] || { camera: '中景固定', scene: defaultScene, characters: defaultChars, atmosphere: '' };

    const image_prompt = [
      '[首帧静态画面 / image_prompt]',
      `场景锚点：${first.scene || '待填'}`,
      `出场人物：${first.characters.length ? first.characters.join(' ') : '待填'}`,
      `构图景别：${first.composition || `${first.camera}，静态首帧构图`}`,
      `光影影调：${first.lighting || first.atmosphere || '自然主光与轮廓光，画面清晰稳定'}`,
      '画面约束：静止首帧，无动态残影与过程动作词',
    ].join('\n');

    const vLines = [
      `出场人物：${headerChars.length ? headerChars.join(' ') : '待填'}`,
      `场景：${scenesUsed[0] || '@未填场景'}`,
      '时间分段：',
      ...segments.map((s) => `- ${s.text}`),
      '镜头映射：',
      ...shotMappings.map((m) => `- ${m.mappingText}（${m.durationSec}s）`),
    ];
    if (cleanStr(block.bgmPrompt)) vLines.push(`BGM：${cleanStr(block.bgmPrompt)}`);
    if (cleanStr(block.sfx)) vLines.push(`音效：${cleanStr(block.sfx)}`);
    if (cleanStr(block.emotionBeat)) vLines.push(`情绪落点：${cleanStr(block.emotionBeat)}`);
    const video_prompt = vLines.join('\n');

    const errors = [];
    const warnings = [];

    if (totalSec < BLOCK_MIN_SEC || totalSec > BLOCK_MAX_SEC) {
      errors.push({ code: 'BLOCK_DURATION_OUT_OF_RANGE', message: `段落总时长 ${totalSec}s 超出 ${BLOCK_MIN_SEC}-${BLOCK_MAX_SEC}s` });
    }
    if (scenesUsed.length > 1) {
      errors.push({ code: 'CROSS_SCENE_FORBIDDEN', message: `禁止跨场景：检测到 ${scenesUsed.join('、')}` });
    }
    shotMappings.forEach((m) => {
      if (m.segmentCount < 1 || m.segmentCount > 2) {
        warnings.push({ code: 'SHOT_SEGMENT_MAPPING_INVALID', message: `${m.shotLabel} 映射 ${m.segmentCount} 段（建议 1-2 个 3 秒段）` });
      }
    });

    const shotEstimates = shots.map((sh) => {
      const est = estimateDialogueDuration(sh.dialogue);
      if (sh.durationSec < SHOT_MIN_SEC || sh.durationSec > SHOT_MAX_SEC) {
        errors.push({ code: 'SHOT_DURATION_OUT_OF_RANGE', message: `【镜头${sh.shotIndex}】时长 ${sh.durationSec}s 超出 ${SHOT_MIN_SEC}-${SHOT_MAX_SEC}s` });
      }
      if (est.effectiveChars > 0 && sh.durationSec < est.minSec) {
        errors.push({ code: 'DIALOGUE_TOO_LONG_FOR_DURATION', message: `【镜头${sh.shotIndex}】台词 ${est.cjkChars} 字至少需 ${est.minSec}s，当前 ${sh.durationSec}s` });
      } else if (est.effectiveChars > 0 && sh.durationSec < est.maxSec) {
        warnings.push({ code: 'DIALOGUE_TIGHT_PACING', message: `【镜头${sh.shotIndex}】语速偏紧（建议 ${est.minSec}-${est.maxSec}s）` });
      }
      return est;
    });

    const combined = `${image_prompt}\n${video_prompt}`;
    const psychHits = PSYCHOLOGY_TERMS.filter((t) => combined.includes(t));
    if (psychHits.length) {
      warnings.push({ code: 'psychology_forbidden', message: `心理描写词：${psychHits.join('、')}` });
    }
    const metaHits = [];
    METAPHOR_PATTERNS.forEach((re) => {
      const ms = combined.match(re);
      if (ms) metaHits.push(...ms);
    });
    const uniqMeta = uniqueList(metaHits);
    if (uniqMeta.length) {
      warnings.push({ code: 'metaphor_forbidden', message: `文学比喻词：${uniqMeta.join('、')}` });
    }
    const motionHits = STATIC_MOTION_TERMS.filter((t) => image_prompt.includes(t));
    if (motionHits.length) {
      warnings.push({ code: 'static_image_motion_term', message: `首帧含过程词：${motionHits.join('、')}` });
    }

    const srcLinesRaw = cleanStr(opts.sourceScript ?? block.sourceScript ?? '');
    if (srcLinesRaw) {
      const allowedNorm = srcLinesRaw.split(/\n+/).map(normMatch).filter(Boolean);
      const allowedAll = allowedNorm.join('');
      const unapproved = [];
      shots.forEach((sh) => {
        if (!sh.dialogue) return;
        const nq = normMatch(sh.dialogue);
        if (!nq) return;
        const ok = allowedNorm.some((a) => a.includes(nq)) || allowedAll.includes(nq);
        if (!ok) unapproved.push(sh.dialogue);
      });
      if (unapproved.length) {
        errors.push({ code: 'unapproved_dialogue', message: `新增未授权台词：${unapproved.map((d) => `「${d}」`).join('、')}` });
      }
    }

    return {
      ok: errors.length === 0,
      image_prompt,
      video_prompt,
      segments,
      shotMappings,
      shotEstimates,
      totalSec,
      timelineSec: cursor,
      scenesUsed,
      errors,
      warnings,
    };
  }

  const PRESET_CLEAN = {
    scene: '@天台走廊',
    characters: '@林默 @顾沉',
    bgmPrompt: '低频脉冲悬疑弦乐，渐强后留白',
    sfx: '皮鞋轻踏水泥地，远处电梯提示音，轻微风声',
    emotionBeat: '强度 7/10 · 压迫、警惕、对峙升级',
    sourceScript: '资料我只带了一半。\n另一半在你手里？',
    shots: [
      {
        scene: '@天台走廊',
        camera: '中近景缓推',
        action: '林默停步侧身，右手按住风衣口袋，目光直视顾沉',
        dialogue: '资料我只带了一半。',
        atmosphere: '冷青色顶灯与斜射暖黄夕阳交界',
        durationSec: 5,
      },
      {
        scene: '@天台走廊',
        camera: '反打特写微摇',
        action: '顾沉抬起左手看表，嘴角收平，缓缓迈近半步',
        dialogue: '另一半在你手里？',
        atmosphere: '阴影拉长，空气安静克制',
        durationSec: 5,
      },
    ],
  };

  const PRESET_VIOLATION = {
    scene: '@天台走廊',
    characters: '@林默 @顾沉',
    bgmPrompt: '急促打击乐叠加高频蜂鸣',
    sfx: '玻璃轻响、急促呼吸声',
    emotionBeat: '强度 9/10 · 惊疑、冲突爆发',
    sourceScript: '把芯片交出来。',
    shots: [
      {
        scene: '@天台走廊',
        camera: '急推近景',
        action: '林默心中暗想对方早有埋伏，眼神如同刀锋一样冰冷',
        dialogue: '把芯片交出来，不然我现在就毁了它。',
        atmosphere: '冷暖强烈对撞，仿佛风暴将至',
        durationSec: 4,
      },
      {
        scene: '@地下车库',
        camera: '手持晃动中景',
        action: '顾沉内心感到不安，往后退了一步',
        dialogue: '你根本不知道你在跟谁作对。',
        atmosphere: '昏黄钠灯频闪',
        durationSec: 5,
      },
    ],
  };

  let currentBlock = JSON.parse(JSON.stringify(PRESET_CLEAN));

  function copyText(text, label) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => {
        if (typeof toast === 'function') toast(`已复制 ${label}`, 'ok');
      }).catch(() => {});
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (_) {}
      ta.remove();
      if (typeof toast === 'function') toast(`已复制 ${label}`, 'ok');
    }
  }

  function renderModal() {
    const body = document.getElementById('huobaoPromptBody');
    if (!body) return;
    const res = generateDualPrompts(currentBlock);

    const statusBadge = res.errors.length
      ? `<span class="hb-badge err">校验未通过 · ${res.errors.length} 错误 / ${res.warnings.length} 警告</span>`
      : res.warnings.length
        ? `<span class="hb-badge warn">可生成 · ${res.warnings.length} 警告</span>`
        : `<span class="hb-badge ok">校验通过 · 0 错误 / 0 警告</span>`;

    const shotsHtml = (currentBlock.shots || []).map((sh, idx) => {
      const map = res.shotMappings[idx];
      const est = res.shotEstimates[idx];
      const estBadge = est.effectiveChars > 0
        ? `<span class="hb-badge ${sh.durationSec < est.minSec ? 'err' : sh.durationSec < est.maxSec ? 'warn' : 'ok'}">估时 ${est.minSec}-${est.maxSec}s（${est.cjkChars}字）</span>`
        : `<span class="hb-badge info">无台词</span>`;
      return `
        <div class="hb-shot-card" data-hb-shot="${idx}">
          <div class="hb-shot-head">
            <span class="hb-shot-title">【镜头${idx + 1}】</span>
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              <span class="hb-badge info">${safeHtml(map ? map.mappingText : '')}</span>
              ${estBadge}
            </div>
          </div>
          <div class="hb-shot-grid">
            <div class="hb-field"><label>时长(s)</label><input class="hb-input" type="number" min="1" max="20" step="1" data-hb-field="durationSec" value="${safeAttr(sh.durationSec)}"></div>
            <div class="hb-field"><label>场景@</label><input class="hb-input" data-hb-field="scene" value="${safeAttr(sh.scene)}"></div>
            <div class="hb-field"><label>景别运镜</label><input class="hb-input" data-hb-field="camera" value="${safeAttr(sh.camera)}"></div>
            <div class="hb-field"><label>角色动作表情</label><input class="hb-input" data-hb-field="action" value="${safeAttr(sh.action)}"></div>
            <div class="hb-field"><label>对白</label><input class="hb-input" data-hb-field="dialogue" value="${safeAttr(sh.dialogue)}"></div>
            <div class="hb-field"><label>氛围</label><input class="hb-input" data-hb-field="atmosphere" value="${safeAttr(sh.atmosphere)}"></div>
          </div>
        </div>
      `;
    }).join('');

    const valChips = [
      ...res.errors.map((e) => `<span class="hb-badge err">[${safeHtml(e.code)}] ${safeHtml(e.message)}</span>`),
      ...res.warnings.map((w) => `<span class="hb-badge warn">[${safeHtml(w.code)}] ${safeHtml(w.message)}</span>`),
    ];
    if (valChips.length === 0) {
      valChips.push('<span class="hb-badge ok">全部 6 项规则校验通过：同场景 / 8-15s / 4-12s 估时 / 3s 连续分段 / 禁心理与比喻 / 无新增台词</span>');
    }

    body.innerHTML = `
      <div class="hb-toolbar">
        <div class="hb-toolbar-group">
          <button class="btn" id="btnHbPresetClean" type="button">合规样例</button>
          <button class="btn" id="btnHbPresetWarn" type="button">告警演示样例</button>
          <button class="btn" id="btnHbAddShot" type="button">+ 添加镜头</button>
        </div>
        <div class="hb-toolbar-group">
          <span class="hb-badge info">段落总时长：${res.totalSec}s（要求 8-15s）</span>
          ${statusBadge}
        </div>
      </div>

      <div class="hb-grid-meta">
        <div class="hb-field"><label>场景 @引用</label><input class="hb-input" id="hbMetaScene" value="${safeAttr(currentBlock.scene)}"></div>
        <div class="hb-field"><label>出场人物 @引用</label><input class="hb-input" id="hbMetaChars" value="${safeAttr(currentBlock.characters)}"></div>
        <div class="hb-field"><label>BGM 提示 (bgmPrompt)</label><input class="hb-input" id="hbMetaBgm" value="${safeAttr(currentBlock.bgmPrompt)}"></div>
        <div class="hb-field"><label>音效 (sfx)</label><input class="hb-input" id="hbMetaSfx" value="${safeAttr(currentBlock.sfx)}"></div>
        <div class="hb-field"><label>情绪落点 (emotionBeat)</label><input class="hb-input" id="hbMetaEmotion" value="${safeAttr(currentBlock.emotionBeat)}"></div>
      </div>

      <div class="hb-shots-list">${shotsHtml}</div>

      <div class="hb-field">
        <label>源剧本台词白名单（每行一句，用于 unapproved_dialogue 新增台词拦截）</label>
        <textarea class="hb-textarea" id="hbSourceScript" rows="2">${safeHtml(currentBlock.sourceScript || '')}</textarea>
      </div>

      <div class="hb-val-box">
        <div style="font-size:11.5px;font-weight:700;color:#e2e8f0;">结构化校验结果</div>
        <div class="hb-val-list">${valChips.join('')}</div>
      </div>

      <div class="hb-dual-grid">
        <div class="hb-preview-card">
          <div class="hb-preview-head">
            <span>image_prompt（首帧静态画面）</span>
            <button class="btn" id="btnCopyImgPrompt" type="button" style="padding:2px 8px;font-size:11px;">复制 image_prompt</button>
          </div>
          <pre class="hb-pre" id="hbImagePromptOut">${safeHtml(res.image_prompt)}</pre>
        </div>
        <div class="hb-preview-card">
          <div class="hb-preview-head">
            <span>video_prompt（每 3 秒连续分段 + 【镜头N】映射）</span>
            <button class="btn" id="btnCopyVidPrompt" type="button" style="padding:2px 8px;font-size:11px;">复制 video_prompt</button>
          </div>
          <pre class="hb-pre" id="hbVideoPromptOut">${safeHtml(res.video_prompt)}</pre>
        </div>
      </div>
    `;

    body.querySelector('#btnHbPresetClean')?.addEventListener('click', () => {
      currentBlock = JSON.parse(JSON.stringify(PRESET_CLEAN));
      renderModal();
    });
    body.querySelector('#btnHbPresetWarn')?.addEventListener('click', () => {
      currentBlock = JSON.parse(JSON.stringify(PRESET_VIOLATION));
      renderModal();
    });
    body.querySelector('#btnHbAddShot')?.addEventListener('click', () => {
      currentBlock.shots.push({
        scene: currentBlock.scene,
        camera: '中景固定',
        action: '角色停住脚步看向门外',
        dialogue: '',
        atmosphere: '环境光稳定',
        durationSec: 4,
      });
      renderModal();
    });
    body.querySelector('#btnCopyImgPrompt')?.addEventListener('click', () => copyText(res.image_prompt, 'image_prompt'));
    body.querySelector('#btnCopyVidPrompt')?.addEventListener('click', () => copyText(res.video_prompt, 'video_prompt'));

    const bindMeta = (id, key) => {
      body.querySelector(id)?.addEventListener('change', (e) => {
        currentBlock[key] = e.target.value;
        renderModal();
      });
    };
    bindMeta('#hbMetaScene', 'scene');
    bindMeta('#hbMetaChars', 'characters');
    bindMeta('#hbMetaBgm', 'bgmPrompt');
    bindMeta('#hbMetaSfx', 'sfx');
    bindMeta('#hbMetaEmotion', 'emotionBeat');
    bindMeta('#hbSourceScript', 'sourceScript');

    body.querySelectorAll('[data-hb-shot]').forEach((card) => {
      const idx = Number(card.getAttribute('data-hb-shot'));
      card.querySelectorAll('[data-hb-field]').forEach((inp) => {
        inp.addEventListener('change', (e) => {
          const field = e.target.getAttribute('data-hb-field');
          currentBlock.shots[idx][field] = field === 'durationSec' ? Number(e.target.value) : e.target.value;
          renderModal();
        });
      });
    });
  }

  function openModal() {
    const modal = document.getElementById('huobaoPromptModal');
    if (!modal) return;
    modal.classList.add('open');
    renderModal();
  }

  function closeModal() {
    const modal = document.getElementById('huobaoPromptModal');
    if (modal) modal.classList.remove('open');
  }

  function renderHuobaoInspectorSection(body, sel) {
    if (!body || !sel || sel.type !== 'video') return;
    const data = sel.data || (sel.data = {});
    const box = document.createElement('div');
    box.className = 'hb-insp-box';
    box.innerHTML = `
      <div class="hb-insp-title">
        <span>分镜增强字段 & 双提示词</span>
        <button class="btn" type="button" id="btnInspOpenHuobao" style="padding:2px 6px;font-size:10.5px;">分段生成</button>
      </div>
      <div class="hb-field"><label>BGM 提示 (bgmPrompt)</label><input class="hb-input" id="inspHbBgm" value="${safeAttr(data.bgmPrompt || '')}" placeholder="例：低频悬疑弦乐，渐强后留白"></div>
      <div class="hb-field"><label>音效 (sfx)</label><input class="hb-input" id="inspHbSfx" value="${safeAttr(data.sfx || '')}" placeholder="例：脚步声、雨滴声"></div>
      <div class="hb-field"><label>情绪落点 (emotionBeat)</label><input class="hb-input" id="inspHbEmotion" value="${safeAttr(data.emotionBeat || '')}" placeholder="例：强度 7/10 · 警惕、对峙"></div>
    `;
    body.appendChild(box);
    box.querySelector('#inspHbBgm')?.addEventListener('change', (e) => { data.bgmPrompt = e.target.value; });
    box.querySelector('#inspHbSfx')?.addEventListener('change', (e) => { data.sfx = e.target.value; });
    box.querySelector('#inspHbEmotion')?.addEventListener('change', (e) => { data.emotionBeat = e.target.value; });
    box.querySelector('#btnInspOpenHuobao')?.addEventListener('click', () => {
      if (data.bgmPrompt) currentBlock.bgmPrompt = data.bgmPrompt;
      if (data.sfx) currentBlock.sfx = data.sfx;
      if (data.emotionBeat) currentBlock.emotionBeat = data.emotionBeat;
      openModal();
    });
  }

  function init() {
    document.getElementById('btnHuobaoPrompt')?.addEventListener('click', openModal);
    document.getElementById('btnCloseHuobaoPrompt')?.addEventListener('click', closeModal);
    document.getElementById('huobaoPromptModal')?.addEventListener('click', (e) => {
      if (e.target.id === 'huobaoPromptModal') closeModal();
    });
  }

  window.ReelNodeHuobaoPrompt = {
    generateDualPrompts,
    estimateDialogueDuration,
    openModal,
    closeModal,
    PRESET_CLEAN,
    PRESET_VIOLATION,
  };
  window.renderHuobaoInspectorSection = renderHuobaoInspectorSection;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
