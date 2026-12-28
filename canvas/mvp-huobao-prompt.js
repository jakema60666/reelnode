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
  // Mirrors src/core/huobaoRules.js (Single Source of Truth); strictly verified by tests/r56-huobao-rule-consistency.test.mjs
  const _SHARED = (typeof window !== 'undefined' && window.ReelNodeHuobaoRules) || null;
  const SEGMENT_SEC = _SHARED ? _SHARED.SEGMENT_SEC : 3;
  const FLOW_CLIP_SEC = _SHARED ? _SHARED.FLOW_CLIP_SEC : 8;
  const FLOW_CLIP_MIN_MERGE_SEC = _SHARED ? _SHARED.FLOW_CLIP_MIN_MERGE_SEC : 3;
  const BLOCK_MIN_SEC = _SHARED ? _SHARED.BLOCK_DURATION_MIN_SEC : 8;
  const BLOCK_MAX_SEC = _SHARED ? _SHARED.BLOCK_DURATION_MAX_SEC : 15;
  const SHOT_MIN_SEC = _SHARED ? _SHARED.SHOT_DURATION_MIN_SEC : 4;
  const SHOT_MAX_SEC = _SHARED ? _SHARED.SHOT_DURATION_MAX_SEC : 12;
  const SHOT_DEFAULT_SEC = _SHARED ? _SHARED.SHOT_DURATION_DEFAULT_SEC : 6;
  const SHOT_SEG_REC_MIN = _SHARED ? _SHARED.SHOT_SEGMENT_RECOMMENDED_MIN : 1;
  const SHOT_SEG_REC_MAX = _SHARED ? _SHARED.SHOT_SEGMENT_RECOMMENDED_MAX : 2;
  const SHOT_SEG_HARD_MAX = _SHARED ? _SHARED.SHOT_SEGMENT_HARD_MAX : Math.max(1, Math.ceil(SHOT_MAX_SEC / SEGMENT_SEC));
  const CJK_CPS_MIN = _SHARED ? _SHARED.CHINESE_CHARS_PER_SEC_MIN : 3.5;
  const CJK_CPS_MAX = _SHARED ? _SHARED.CHINESE_CHARS_PER_SEC_MAX : 4.5;
  const CJK_CPS_NOMINAL = _SHARED ? _SHARED.CHINESE_CHARS_PER_SEC_NOMINAL : 4.0;
  const ACTION_BUFFER_SEC = _SHARED ? _SHARED.DEFAULT_ACTION_BUFFER_SEC : 1.0;
  const LATIN_WORD_TO_CJK_WEIGHT = _SHARED ? _SHARED.LATIN_WORD_TO_CJK_WEIGHT : 1.5;

  const PSYCHOLOGY_TERMS = _SHARED ? _SHARED.PSYCHOLOGY_TERMS : [
    '心中暗想', '内心', '感到', '觉得', '意识到', '思绪',
    '暗自', '心想', '心里', '仿佛觉得', '暗想', '心头一紧', '心中一惊', '脑海里',
    '恍然大悟', '犹豫不决地想',
  ];
  const METAPHOR_PATTERNS = _SHARED ? _SHARED.METAPHOR_PATTERNS.map((p) => p.regex) : [
    /如同/g, /宛如/g, /犹如/g, /好似/g, /仿佛/g, /宛若/g, /恰似/g,
    /像[^，。！？；\n]{1,14}一样/g,
    /似[^，。！？；\n]{1,14}般/g,
    /如[^，。！？；\n]{1,14}般/g,
  ];
  const STATIC_MOTION_TERMS = _SHARED ? _SHARED.STATIC_IMAGE_MOTION_TERMS : [
    '转身跑', '飞快', '猛地推开', '急速', '一边走一边', '逐渐', '缓缓走来', '开口说', '说完', '然后', '接着',
  ];

  // Mirrors src/core/imagePromptLock.js & src/core/protocolPromptCompiler.js (SSOT); verified by tests/r92-prompt-recheck.test.mjs
  const ANTI_SPLIT_NEGATIVE_PROMPT = 'split panels, side-by-side layout, collage, diptych, triptych, grid layout, multiple panels, comparison view, composite image, two images in one frame';
  const PROMPT_CONTRACTS = Object.freeze({
    propScaleSecondary: Object.freeze({
      id: 'prop_scale_secondary',
      label: '道具真实比例与次要元素铁律',
      appliesTo: Object.freeze(['image', 'video']),
      text: '道具真实比例铁律：道具严格按真实物理尺寸比例与人物手部及身形比例呈现，严禁夸大畸变或反客为主；角色为唯一首要视觉焦点，次要元素与背景物件保持克制，不抢主体视觉焦点。',
    }),
    antiSplitScreen: Object.freeze({
      id: 'anti_split_screen',
      label: '多参考图防分屏负向词',
      appliesTo: Object.freeze(['image', 'video']),
      text: '多参考图防分屏：禁止分屏、拼贴、多宫格、画框与边框分割，[图N] 只作参考不拼版，保持单一完整画幅。',
    }),
    firstToLastMotion: Object.freeze({
      id: 'first_to_last_motion',
      label: '同镜首帧→尾帧运镜演化',
      appliesTo: Object.freeze(['video']),
      text: '首帧→尾帧运镜演化：镜头从首帧机位连续运镜演化到尾帧落点，主体动作与视线连贯衔接，防定格、防跳切、不突然中断。',
    }),
  });
  const _GRID_SHEET_RE = /(?:四视图|三视图|九宫格|多视图|多宫格|设定表|角色设定图|场景设定图|turnaround|character\s*sheet|scene\s*sheet|grid\s*sheet|model\s*sheet|ref\s*sheet|4[- ]?view|9[- ]?grid)/i;
  const _STATIC_CAM_EXACT_RE = /(?:static|fixed|locked[-_\s]*off|tripod|固定|定格|静止|机位不动|三脚架固定)/i;
  const _DYNAMIC_CAM_RE = /(?:push|pull|dolly|zoom|pan|tilt|track|orbit|arc|handheld|shake|whip|推镜|缓推|推进|急推|前推|慢推|推近|拉镜|后拉|拉远|拉出|退镜|慢拉|缓拉|横摇|摇镜|左摇|右摇|平摇|平移|纵摇|跟拍|横移|环绕|弧线|绕拍|手持|晃动|微摇|摇晃|旋转)/i;

  function isGridSheetContext(ctx) {
    if (!ctx || typeof ctx !== 'object') return false;
    if (ctx.isGridSheet === true || ctx.gridSheet === true || ctx.isSheet === true) return true;
    if (ctx.isGridSheet === false) return false;
    const sheetType = cleanStr(ctx.sheetType || '');
    if (sheetType && /(?:character|scene|prop|turnaround|four_view|nine_grid|grid|sheet)/i.test(sheetType)) return true;
    const probe = [ctx.camera, ctx.composition, ctx.shotType, ctx.prompt, ctx.title].filter(Boolean).join(' ');
    return _GRID_SHEET_RE.test(probe);
  }

  function isStaticCamera(cameraOrMovement) {
    const s = cleanStr(cameraOrMovement);
    if (!s) return false;
    if (_DYNAMIC_CAM_RE.test(s)) return false;
    return _STATIC_CAM_EXACT_RE.test(s);
  }

  function formatFirstToLastMotionRule(ctx) {
    const c = ctx && typeof ctx === 'object' ? ctx : {};
    const start = cleanStr(c.startCamera);
    const end = cleanStr(c.endCamera);
    const evo = cleanStr(c.evolution);
    const move = cleanStr(c.movement);
    const staticExempt = c.isStatic === true
      || (c.isStatic !== false && !evo && (!end || end === start) && (isStaticCamera(move) || (!move && isStaticCamera(start))));
    if (staticExempt) return '';
    if (evo) return `首帧→尾帧运镜演化：${evo}，主体动作与视线连贯衔接，防定格、防跳切、不突然中断。`;
    if (start && end && start !== end) return `首帧→尾帧运镜演化：镜头从首帧（${start}）连续运镜演化到尾帧（${end}），主体动作与视线连贯衔接，防定格、防跳切、不突然中断。`;
    if (start) return `首帧→尾帧运镜演化：镜头从首帧（${start}）连续运镜演化到尾帧落点，主体动作与视线连贯衔接，防定格、防跳切、不突然中断。`;
    return PROMPT_CONTRACTS.firstToLastMotion.text;
  }

  function getPromptContractLines(kind, ctx) {
    const c = ctx && typeof ctx === 'object' ? ctx : {};
    const lines = [];
    let propCount = 0;
    if (Array.isArray(c.propLocks)) propCount = c.propLocks.length;
    else if (Array.isArray(c.props)) propCount = c.props.length;
    else if (Number.isFinite(Number(c.propCount))) propCount = Number(c.propCount);
    else if (c.hasProps === true) propCount = 1;
    if (propCount > 0) lines.push(PROMPT_CONTRACTS.propScaleSecondary.text);

    let refCount = 0;
    if (c.refCount !== undefined && Number.isFinite(Number(c.refCount))) refCount = Number(c.refCount);
    else if (Array.isArray(c.referenceImages)) refCount = c.referenceImages.length;
    else if (Array.isArray(c.refSlots)) refCount = c.refSlots.length;
    if (refCount > 1 && !isGridSheetContext(c)) lines.push(PROMPT_CONTRACTS.antiSplitScreen.text);

    if (kind === 'video') {
      const mLine = formatFirstToLastMotionRule(c);
      if (mLine) lines.push(mLine);
    }
    return lines;
  }

  function stripNonComplianceMetadata(text) {
    return String(text ?? '')
      .replace(/\[\[(?:CHAR_LOCK|SCENE_LOCK|PROP_LOCK|IDENTITY_LOCK|OUTFIT|LIGHTING|STYLE_PACK):[\s\S]*?\]\]/gi, '')
      .replace(/^[ \t]*画面约束：[^\n]*$/gim, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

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
    return { cjkChars: cjk, latinTokens: latin, effectiveChars: Math.round((cjk + latin * LATIN_WORD_TO_CJK_WEIGHT) * 1000) / 1000 };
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


  function stripAt(v) {
    return cleanStr(v).replace(/^@+/, '').trim();
  }
  function normKey(v) {
    return stripAt(v).toLowerCase().replace(/\s+/g, '');
  }
  function computeLockHash(input) {
    const str = cleanStr(input);
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }
  function stripImagePromptLocks(prompt) {
    return String(prompt ?? '')
      .replace(/^[ \t]*\[\[(?:CHAR_LOCK|SCENE_LOCK|PROP_LOCK):[\s\S]*?\]\][ \t]*\r?\n?/gim, '')
      .replace(/\[\[CHAR_LOCK:[\s\S]*?\]\]/gi, '')
      .replace(/\[\[SCENE_LOCK:[\s\S]*?\]\]/gi, '')
      .replace(/\[\[PROP_LOCK:[\s\S]*?\]\]/gi, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
  function resolveCharLock(nameOrRef, block) {
    const name = stripAt(nameOrRef);
    const profiles = (block && block.characterProfiles) || {};
    const prof = profiles[name] || profiles[normKey(name)] || {};
    let nodeCard = null;
    if (typeof state !== 'undefined' && state && Array.isArray(state.nodes)) {
      nodeCard = state.nodes.find((n) => n && n.type === 'character_card' && (
        normKey(n.data && n.data.slotTag) === normKey(name)
        || normKey((n.title || '').replace(/\s*[·\-]\s*角色卡.*$/, '')) === normKey(name)
      ));
    }
    const age = cleanStr(prof.age || (nodeCard && nodeCard.data && nodeCard.data.age) || '');
    const appearance = cleanStr(
      prof.appearance
        || (nodeCard && nodeCard.data && nodeCard.data.lockChecklist && nodeCard.data.lockChecklist.appearance)
        || (nodeCard && nodeCard.data && nodeCard.data.appearance)
        || ''
    );
    const outfit = cleanStr(
      prof.outfit
        || (nodeCard && nodeCard.data && nodeCard.data.lockChecklist && nodeCard.data.lockChecklist.outfit)
        || (nodeCard && nodeCard.data && nodeCard.data.outfit)
        || ''
    );
    const missing = [];
    if (!age) missing.push({ code: 'missing_character_age', message: `角色「${name}」缺少年龄锁定值（保持待填）` });
    if (!appearance) missing.push({ code: 'missing_character_appearance', message: `角色「${name}」缺少外观/不可变特征（保持待填）` });
    if (!outfit) missing.push({ code: 'missing_character_outfit', message: `角色「${name}」缺少服装/造型（保持待填）` });
    const lockHash = computeLockHash(`CHAR|${name}|age=${age}|appearance=${appearance}|outfit=${outfit}`);
    const blockText = name
      ? `[[CHAR_LOCK: ${name} | 年龄:${age || '待填'} | 外观:${appearance || '待填'} | 服装:${outfit || '待填'} | fp=${lockHash}]]`
      : '';
    return { name, age, appearance, outfit, missing, complete: missing.length === 0, lockHash, block: blockText };
  }
  function resolveSceneLock(sceneRef, block) {
    const name = stripAt(sceneRef);
    const prof = (block && block.sceneProfile) || {};
    let nodeCard = null;
    if (typeof state !== 'undefined' && state && Array.isArray(state.nodes)) {
      nodeCard = state.nodes.find((n) => n && n.type === 'scene_card' && (
        normKey(n.data && n.data.slotTag) === normKey(name)
        || normKey(n.data && n.data.location) === normKey(name)
        || normKey((n.title || '').replace(/\s*[·\-]\s*场景卡.*$/, '')) === normKey(name)
      ));
    }
    const location = cleanStr(prof.location || (nodeCard && nodeCard.data && nodeCard.data.location) || name || '');
    // Shot-level time wins over the scene-card default (day shot in a
    // night-carded location must not inherit night).
    const shotTime = cleanStr((block && (block.timeOfDay || block.time))
      || (block && Array.isArray(block.shots) && block.shots[0] && (block.shots[0].timeOfDay || block.shots[0].time)) || '');
    const timeOfDay = shotTime || cleanStr(prof.timeOfDay || (nodeCard && nodeCard.data && (nodeCard.data.time || (nodeCard.data.lockChecklist && nodeCard.data.lockChecklist.timeOfDay))) || '');
    const anchors = cleanStr(prof.anchors || (nodeCard && nodeCard.data && nodeCard.data.lockChecklist && nodeCard.data.lockChecklist.anchors) || '');
    const missing = [];
    if (!location) missing.push({ code: 'missing_scene_location', message: `场景「${name || '未命名'}」缺少地点锁定值（保持待填）` });
    if (!timeOfDay) missing.push({ code: 'missing_scene_time', message: `场景「${name || '未命名'}」缺少时间锁定值（保持待填）` });
    if (!anchors) missing.push({ code: 'missing_scene_anchors', message: `场景「${name || '未命名'}」缺少关键锚点（保持待填）` });
    const label = name || location;
    const lockHash = computeLockHash(`SCENE|${label}|location=${location}|time=${timeOfDay}|anchors=${anchors}`);
    const blockText = label || location || timeOfDay || anchors
      ? `[[SCENE_LOCK: ${label || '未填场景'} | 地点:${location || '待填'} | 时间:${timeOfDay || '待填'} | 锚点:${anchors || '待填'} | fp=${lockHash}]]`
      : '';
    return { name: label, location, timeOfDay, anchors, missing, complete: missing.length === 0, lockHash, block: blockText };
  }
  function composeImagePromptLocks(basePrompt, chars, sceneRef, block) {
    const cleaned = stripImagePromptLocks(basePrompt);
    const seen = new Set();
    const characterLocks = [];
    (chars || []).forEach((c) => {
      const k = normKey(c);
      if (!k || seen.has(k)) return;
      seen.add(k);
      characterLocks.push(resolveCharLock(c, block));
    });
    const sceneLock = sceneRef ? resolveSceneLock(sceneRef, block) : null;
    const lines = [
      ...(sceneLock && sceneLock.block ? [sceneLock.block] : []),
      ...characterLocks.map((c) => c.block).filter(Boolean),
    ];
    let composed = cleaned;
    if (lines.length) {
      const re = /^(\[首帧静态画面\s*\/\s*image_prompt\][^\n]*)/;
      composed = re.test(cleaned)
        ? cleaned.replace(re, `$1\n${lines.join('\n')}`)
        : `${lines.join('\n')}\n${cleaned}`;
    }
    const sorted = [...characterLocks].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')).map((c) => `${c.name}:${c.lockHash}`);
    const lockHash = computeLockHash([sceneLock ? `S:${sceneLock.name}:${sceneLock.lockHash}` : 'S:', ...sorted.map((s) => `C:${s}`)].join('|'));
    const warnings = [
      ...(sceneLock ? sceneLock.missing : []),
      ...characterLocks.flatMap((c) => c.missing),
    ];
    return { image_prompt: composed, characterLocks, sceneLock, lockHash, warnings };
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
      durationSec: Number(sh.durationSec) || SHOT_DEFAULT_SEC,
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

    const firstProps = Array.isArray(opts.props) ? opts.props : (Array.isArray(block.props) ? block.props : (Array.isArray(first.props) ? first.props : []));
    const explicitRefCount = (opts.refCount !== undefined && Number.isFinite(Number(opts.refCount)))
      ? Number(opts.refCount)
      : ((block.refCount !== undefined && Number.isFinite(Number(block.refCount))) ? Number(block.refCount) : null);
    const imgRefCount = explicitRefCount !== null
      ? explicitRefCount
      : (first.characters.length + (first.scene ? 1 : 0) + firstProps.length);
    const imgIsGridSheet = isGridSheetContext({
      isGridSheet: opts.isGridSheet ?? block.isGridSheet,
      sheetType: opts.sheetType ?? block.sheetType,
      camera: first.camera,
      composition: first.composition,
    });
    const raw_image_prompt = [
      '[首帧静态画面 / image_prompt]',
      `场景锚点：${first.scene || '待填'}`,
      `出场人物：${first.characters.length ? first.characters.join(' ') : '待填'}`,
      `构图景别：${first.composition || `${first.camera}，静态首帧构图`}`,
      `光影影调：${first.lighting || first.atmosphere || '自然主光与轮廓光，画面清晰稳定'}`,
      '画面约束：静止首帧，无动态残影与过程动作词',
      ...getPromptContractLines('image', {
        propCount: firstProps.length,
        refCount: imgRefCount,
        isGridSheet: imgIsGridSheet,
      }),
    ].join('\n');
    const lockResult = composeImagePromptLocks(raw_image_prompt, first.characters, first.scene, block);
    const image_prompt = lockResult.image_prompt;
    const shotLockResults = shots.map((sh) => {
      const sRaw = [
        '[首帧静态画面 / image_prompt]',
        `场景锚点：${sh.scene || '待填'}`,
        `出场人物：${sh.characters.length ? sh.characters.join(' ') : '待填'}`,
        `构图景别：${sh.composition || `${sh.camera}，静态首帧构图`}`,
      ].join('\n');
      const lr = composeImagePromptLocks(sRaw, sh.characters, sh.scene, block);
      return { shotIndex: sh.shotIndex, ...lr };
    });
    const byEntity = {};
    let crossConsistent = true;
    shotLockResults.forEach((lr) => {
      lr.characterLocks.forEach((c) => {
        const k = 'C:' + normKey(c.name);
        if (byEntity[k] && byEntity[k] !== c.lockHash) crossConsistent = false;
        byEntity[k] = c.lockHash;
      });
      if (lr.sceneLock && lr.sceneLock.name) {
        const k = 'S:' + normKey(lr.sceneLock.name);
        if (byEntity[k] && byEntity[k] !== lr.sceneLock.lockHash) crossConsistent = false;
        byEntity[k] = lr.sceneLock.lockHash;
      }
    });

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
    const vidRefCount = explicitRefCount !== null
      ? explicitRefCount
      : (headerChars.length + (scenesUsed.length > 0 ? 1 : 0) + firstProps.length);
    const firstCam = (shots[0] && shots[0].camera) || '';
    const lastCam = (shots[shots.length - 1] && shots[shots.length - 1].camera) || firstCam;
    vLines.push(...getPromptContractLines('video', {
      propCount: firstProps.length,
      refCount: vidRefCount,
      isGridSheet: imgIsGridSheet,
      startCamera: firstCam,
      endCamera: cleanStr(opts.endFrameCamera || block.endFrameCamera || block.tailFrameCamera || lastCam),
      evolution: cleanStr(opts.cameraEvolution || block.cameraEvolution || ''),
      movement: cleanStr(opts.movement || block.movement || ''),
      isStatic: opts.isStatic,
    }));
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
      if (m.segmentCount < SHOT_SEG_REC_MIN || m.segmentCount > SHOT_SEG_REC_MAX) {
        warnings.push({ code: 'SHOT_SEGMENT_MAPPING_INVALID', message: `${m.shotLabel} 映射 ${m.segmentCount} 个 ${SEGMENT_SEC} 秒段（推荐 ${SHOT_SEG_REC_MIN}-${SHOT_SEG_REC_MAX} 段 ≤${SHOT_SEG_REC_MAX * SEGMENT_SEC}s，长镜上限 ${SHOT_SEG_HARD_MAX} 段 / ${SHOT_MAX_SEC}s）` });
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

    const combined = stripNonComplianceMetadata(`${image_prompt}\n${video_prompt}`);
    const imageScan = stripNonComplianceMetadata(image_prompt);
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
    const motionHits = STATIC_MOTION_TERMS.filter((t) => imageScan.includes(t));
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

    lockResult.warnings.forEach((lw) => warnings.push(lw));

    return {
      ok: errors.length === 0,
      image_prompt,
      imagePromptLocks: { ...lockResult, crossConsistent, shotLockResults },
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
    sceneProfile: {
      location: '废弃写字楼顶层天台走廊',
      timeOfDay: '黄昏',
      anchors: '锈蚀铁栏杆、半开消防通道门、积水反光水泥地',
    },
    characterProfiles: {
      林默: {
        age: '28岁',
        appearance: '利落短发，左眉尾淡疤，冷峻单眼皮',
        outfit: '深灰色长款风衣，黑色高领毛衣，皮质斜挎包',
      },
      顾沉: {
        age: '31岁',
        appearance: '偏分黑发，金丝半框眼镜，瘦削下颌线',
        outfit: '藏青色双排扣西装，浅灰衬衫，银色腕表',
      },
    },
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
  let showLockCompare = true;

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
            <div class="hb-field"><label>时长(${SHOT_MIN_SEC}-${SHOT_MAX_SEC}s)</label><input class="hb-input" type="number" min="${SHOT_MIN_SEC}" max="${SHOT_MAX_SEC}" step="1" data-hb-field="durationSec" value="${safeAttr(sh.durationSec)}"></div>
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
      valChips.push(`<span class="hb-badge ok">全部 6 项规则校验通过：同场景 / ${BLOCK_MIN_SEC}-${BLOCK_MAX_SEC}s / ${SHOT_MIN_SEC}-${SHOT_MAX_SEC}s 估时（${CJK_CPS_MIN}-${CJK_CPS_MAX} 字/秒，中值 ${CJK_CPS_NOMINAL.toFixed(1)}，缓冲 ${ACTION_BUFFER_SEC.toFixed(1)}s）/ 推荐 ${SHOT_SEG_REC_MIN}-${SHOT_SEG_REC_MAX}×${SEGMENT_SEC}s 段（上限 ${SHOT_SEG_HARD_MAX} 段）/ 禁心理与比喻 / 无新增台词</span>`);
    }

    body.innerHTML = `
      <div class="hb-toolbar">
        <div class="hb-toolbar-group">
          <button class="btn" id="btnHbPresetClean" type="button">合规样例</button>
          <button class="btn" id="btnHbPresetWarn" type="button">告警演示样例</button>
          <button class="btn" id="btnHbAddShot" type="button">+ 添加镜头</button>
        </div>
        <div class="hb-toolbar-group">
          <span class="hb-badge info">段落总时长：${res.totalSec}s（要求 ${BLOCK_MIN_SEC}-${BLOCK_MAX_SEC}s）</span>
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

      ${(() => {
        const lr = res.imagePromptLocks || { characterLocks: [], sceneLock: null, lockHash: '', crossConsistent: true, shotLockResults: [] };
        const charAllOk = lr.characterLocks.length > 0 && lr.characterLocks.every((c) => c.complete);
        const sceneOk = Boolean(lr.sceneLock && lr.sceneLock.complete);
        const charBadge = charAllOk
          ? `<span class="hb-badge ok" data-testid="badge-char-lock">角色锁定 ✓ (${lr.characterLocks.length})</span>`
          : `<span class="hb-badge warn" data-testid="badge-char-lock">角色锁定 缺字段</span>`;
        const sceneBadge = sceneOk
          ? `<span class="hb-badge ok" data-testid="badge-scene-lock">场景锁定 ✓</span>`
          : `<span class="hb-badge warn" data-testid="badge-scene-lock">场景锁定 缺字段</span>`;
        const hashBadge = lr.crossConsistent
          ? `<span class="hb-badge ok" data-testid="badge-lock-hash">跨镜一致 ${safeHtml(lr.lockHash)}</span>`
          : `<span class="hb-badge err" data-testid="badge-lock-hash">跨镜漂移 ${safeHtml(lr.lockHash)}</span>`;
        const sp = currentBlock.sceneProfile || {};
        const charCardsHtml = lr.characterLocks.map((c) => `
          <div class="hb-lock-entity" data-hb-char="${safeAttr(c.name)}">
            <div class="hb-lock-entity-title">
              <span>@${safeHtml(c.name)}</span>
              <span class="hb-badge ${c.complete ? 'ok' : 'warn'}">${c.complete ? '完整' : '缺字段'} · fp=${safeHtml(c.lockHash)}</span>
            </div>
            <div class="hb-lock-grid">
              <div class="hb-field"><label>年龄</label><input class="hb-input" data-hb-char-field="age" value="${safeAttr(c.age)}" placeholder="待填"></div>
              <div class="hb-field"><label>外观/不可变特征</label><input class="hb-input" data-hb-char-field="appearance" value="${safeAttr(c.appearance)}" placeholder="待填"></div>
              <div class="hb-field"><label>服装/造型</label><input class="hb-input" data-hb-char-field="outfit" value="${safeAttr(c.outfit)}" placeholder="待填"></div>
            </div>
          </div>
        `).join('');
        const compareRowsHtml = (lr.shotLockResults || []).map((sr) => `
          <div class="hb-lock-compare-row">
            <span>【镜头${sr.shotIndex}】场景:${safeHtml(sr.sceneLock ? sr.sceneLock.name : '待填')} · 角色:${safeHtml(sr.characterLocks.map((c) => c.name).join('/') || '待填')}</span>
            <span class="hb-fp">fp=${safeHtml(sr.lockHash)}</span>
          </div>
        `).join('');
        return `
        <div class="hb-lock-panel" id="hbLockPanel">
          <div class="hb-lock-head">
            <span class="hb-lock-title">image_prompt 跨镜一致性锁定（#3）</span>
            <div class="hb-lock-badges">
              ${charBadge}
              ${sceneBadge}
              ${hashBadge}
              <button class="btn" id="btnHbRebuildLocks" type="button" style="padding:2px 8px;font-size:11px;">重新组装锁定</button>
              <button class="btn" id="btnHbToggleLockCompare" type="button" style="padding:2px 8px;font-size:11px;">多分镜锁定对比</button>
            </div>
          </div>
          <div class="hb-lock-entity">
            <div class="hb-lock-entity-title">
              <span>场景锁定 @${safeHtml(lr.sceneLock ? lr.sceneLock.name : '未填')}</span>
              <span class="hb-badge ${sceneOk ? 'ok' : 'warn'}">${sceneOk ? '完整' : '缺字段'} · fp=${safeHtml(lr.sceneLock ? lr.sceneLock.lockHash : '--------')}</span>
            </div>
            <div class="hb-lock-grid">
              <div class="hb-field"><label>地点 (location)</label><input class="hb-input" id="hbSceneLoc" value="${safeAttr(sp.location || (lr.sceneLock ? lr.sceneLock.location : ''))}" placeholder="待填"></div>
              <div class="hb-field"><label>时间 (timeOfDay)</label><input class="hb-input" id="hbSceneTime" value="${safeAttr(sp.timeOfDay || (lr.sceneLock ? lr.sceneLock.timeOfDay : ''))}" placeholder="待填"></div>
              <div class="hb-field"><label>关键锚点 (anchors)</label><input class="hb-input" id="hbSceneAnchors" value="${safeAttr(sp.anchors || (lr.sceneLock ? lr.sceneLock.anchors : ''))}" placeholder="待填"></div>
            </div>
          </div>
          ${charCardsHtml}
          <div class="hb-lock-compare" id="hbLockCompareBox" style="display:${showLockCompare ? 'flex' : 'none'};">
            <div style="font-size:11px;font-weight:700;color:#e2e8f0;">多分镜锁定指纹对比（同角色/场景须完全一致）</div>
            ${compareRowsHtml}
          </div>
        </div>`;
      })()}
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
            <span>video_prompt（每 ${SEGMENT_SEC} 秒连续分段 + 【镜头N】映射，推荐 ${SHOT_SEG_REC_MIN}-${SHOT_SEG_REC_MAX} 段 / 上限 ${SHOT_SEG_HARD_MAX} 段）</span>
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
    body.querySelector('#btnHbRebuildLocks')?.addEventListener('click', () => {
      renderModal();
      if (typeof toast === 'function') toast('已重新组装 image_prompt 锁定块', 'ok');
    });
    body.querySelector('#btnHbToggleLockCompare')?.addEventListener('click', () => {
      showLockCompare = !showLockCompare;
      renderModal();
    });
    const bindSceneProf = (id, key) => {
      body.querySelector(id)?.addEventListener('change', (e) => {
        if (!currentBlock.sceneProfile) currentBlock.sceneProfile = {};
        currentBlock.sceneProfile[key] = e.target.value;
        renderModal();
      });
    };
    bindSceneProf('#hbSceneLoc', 'location');
    bindSceneProf('#hbSceneTime', 'timeOfDay');
    bindSceneProf('#hbSceneAnchors', 'anchors');
    body.querySelectorAll('[data-hb-char]').forEach((card) => {
      const cname = card.getAttribute('data-hb-char');
      card.querySelectorAll('[data-hb-char-field]').forEach((inp) => {
        inp.addEventListener('change', (e) => {
          const field = e.target.getAttribute('data-hb-char-field');
          if (!currentBlock.characterProfiles) currentBlock.characterProfiles = {};
          if (!currentBlock.characterProfiles[cname]) currentBlock.characterProfiles[cname] = {};
          currentBlock.characterProfiles[cname][field] = e.target.value;
          renderModal();
        });
      });
    });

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
    composeImagePromptLocks,
    computeLockHash,
    estimateDialogueDuration,
    stripNonComplianceMetadata,
    stripImagePromptLocks,
    PROMPT_CONTRACTS,
    ANTI_SPLIT_NEGATIVE_PROMPT,
    formatFirstToLastMotionRule,
    getPromptContractLines,
    isGridSheetContext,
    isStaticCamera,
    openModal,
    closeModal,
    PRESET_CLEAN,
    PRESET_VIOLATION,
    RULES: {
      SEGMENT_SEC,
      FLOW_CLIP_SEC,
      FLOW_CLIP_MIN_MERGE_SEC,
      BLOCK_MIN_SEC,
      BLOCK_MAX_SEC,
      SHOT_MIN_SEC,
      SHOT_MAX_SEC,
      SHOT_DEFAULT_SEC,
      SHOT_SEG_REC_MIN,
      SHOT_SEG_REC_MAX,
      SHOT_SEG_HARD_MAX,
      CJK_CPS_MIN,
      CJK_CPS_MAX,
      CJK_CPS_NOMINAL,
      ACTION_BUFFER_SEC,
      LATIN_WORD_TO_CJK_WEIGHT,
      PSYCHOLOGY_TERMS,
      STATIC_MOTION_TERMS,
    },
  };
  window.renderHuobaoInspectorSection = renderHuobaoInspectorSection;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
