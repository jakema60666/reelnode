/**
 * ReelNode - src/core/huobaoPrompt.js
 * Zero-dependency pure ESM core module implementing 6 huobao-drama (chatfire-AI)
 * prompt-engineering & validation rules:
 *  1. Timed 3-second segment video prompt format (header + continuous 0-3s, 3-6s... timeline)
 *  2. Storyboard block (8-15s) same-scene constraint & 【镜头N】 -> 1-2 x 3s segment mapping
 *  3. Storyboard metadata completion: bgmPrompt, sfx, emotionBeat
 *  4. Dual prompt split: image_prompt (static first frame) vs. video_prompt (dynamic timeline)
 *  5. Single-shot duration (4-12s) estimation & validation based on Chinese dialogue length
 *  6. Prompt compliance validator (forbidden psychology terms, forbidden literary metaphors,
 *     unapproved dialogue detection against source script/lines)
 */

import {
  composeLockedImagePrompt,
  validateImagePromptLocks,
  checkCrossShotLockConsistency,
} from './imagePromptLock.js';

export { validateImagePromptLocks, checkCrossShotLockConsistency };

export const SEGMENT_SEC = 3;
export const BLOCK_DURATION_MIN_SEC = 8;
export const BLOCK_DURATION_MAX_SEC = 15;
export const SHOT_DURATION_MIN_SEC = 4;
export const SHOT_DURATION_MAX_SEC = 12;
export const CHINESE_CHARS_PER_SEC_MIN = 3.5;
export const CHINESE_CHARS_PER_SEC_MAX = 4.5;
export const DEFAULT_ACTION_BUFFER_SEC = 1.0;

export const PSYCHOLOGY_TERMS = Object.freeze([
  '心中暗想',
  '内心',
  '感到',
  '觉得',
  '意识到',
  '思绪',
  '暗自',
  '心想',
  '心里',
  '仿佛觉得',
  '暗想',
  '心头一紧',
  '心中一惊',
  '脑海里',
  '恍然大悟',
  '犹豫不决地想',
]);

export const METAPHOR_PATTERNS = Object.freeze([
  { id: 'rutong', label: '如同', regex: /如同/g },
  { id: 'wanru', label: '宛如', regex: /宛如/g },
  { id: 'youru', label: '犹如', regex: /犹如/g },
  { id: 'haosi', label: '好似', regex: /好似/g },
  { id: 'fangfu', label: '仿佛', regex: /仿佛/g },
  { id: 'wanruo', label: '宛若', regex: /宛若/g },
  { id: 'qiasi', label: '恰似', regex: /恰似/g },
  { id: 'xiang_yiyang', label: '像…一样', regex: /像[^，。！？；\n]{1,14}一样/g },
  { id: 'si_ban', label: '似…般', regex: /似[^，。！？；\n]{1,14}般/g },
  { id: 'ru_ban', label: '如…般', regex: /如[^，。！？；\n]{1,14}般/g },
]);

const STATIC_IMAGE_MOTION_TERMS = Object.freeze([
  '转身跑',
  '飞快',
  '猛地推开',
  '急速',
  '一边走一边',
  '逐渐',
  '缓缓走来',
  '开口说',
  '说完',
  '然后',
  '接着',
]);

function cleanStr(v) {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

function normalizeAtRef(name) {
  const s = cleanStr(name);
  if (!s) return '';
  return s.startsWith('@') ? s : `@${s}`;
}

function uniqueStrings(arr) {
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

/**
 * Normalizes emotionBeat into a structured object.
 */
export function normalizeEmotionBeat(raw) {
  if (!raw) return { intensity: 0, label: '', keywords: [] };
  if (typeof raw === 'string') {
    const text = cleanStr(raw);
    if (!text) return { intensity: 0, label: '', keywords: [] };
    const m = text.match(/(\d+(?:\.\d+)?)\s*(?:\/\s*10|分)/);
    const intensity = m ? Math.min(10, Math.max(0, Number(m[1]))) : 0;
    const keywords = uniqueStrings(
      text
        .replace(/(\d+(?:\.\d+)?)\s*(?:\/\s*10|分)/g, '')
        .split(/[/、，,\s]+/)
        .filter(Boolean)
    );
    return { intensity, label: text, keywords };
  }
  if (typeof raw === 'object') {
    const intensityNum = Number(raw.intensity);
    const intensity = Number.isFinite(intensityNum)
      ? Math.min(10, Math.max(0, Math.round(intensityNum * 10) / 10))
      : 0;
    const keywords = Array.isArray(raw.keywords)
      ? uniqueStrings(raw.keywords)
      : cleanStr(raw.keywords)
        ? uniqueStrings(cleanStr(raw.keywords).split(/[/、，,\s]+/))
        : [];
    const label = cleanStr(raw.label) || (intensity || keywords.length ? `${intensity ? `${intensity}/10 ` : ''}${keywords.join(' / ')}` : '');
    return { intensity, label, keywords };
  }
  return { intensity: 0, label: '', keywords: [] };
}

/**
 * Formats emotionBeat for display inside prompts / UI badges.
 */
export function formatEmotionBeat(raw) {
  const norm = normalizeEmotionBeat(raw);
  if (norm.label) return norm.label;
  if (!norm.intensity && norm.keywords.length === 0) return '';
  return `${norm.intensity ? `强度${norm.intensity}/10` : ''}${norm.keywords.length ? ` ${norm.keywords.join('、')}` : ''}`.trim();
}

/**
 * Normalizes a shot object with huobao-drama required metadata fields.
 */
export function normalizeShotFields(shot = {}, index = 0) {
  const characters = uniqueStrings(
    (Array.isArray(shot.characters) ? shot.characters : Array.isArray(shot.characterRefs) ? shot.characterRefs : [])
      .map(normalizeAtRef)
  );
  const sceneRaw = cleanStr(shot.scene || shot.sceneRef || shot.sceneName || '');
  const scene = sceneRaw ? normalizeAtRef(sceneRaw) : '';
  const durationSecRaw = Number(shot.durationSec ?? shot.duration ?? 6);
  const durationSec = Number.isFinite(durationSecRaw) && durationSecRaw > 0 ? durationSecRaw : 6;
  const emotionBeat = normalizeEmotionBeat(shot.emotionBeat);

  return {
    shotIndex: index + 1,
    shotId: cleanStr(shot.shotId || shot.id || `shot_${index + 1}`),
    scene,
    characters,
    camera: cleanStr(shot.camera || shot.shotType || '中景固定镜头'),
    composition: cleanStr(shot.composition || ''),
    lighting: cleanStr(shot.lighting || ''),
    styling: cleanStr(shot.styling || ''),
    sceneAnchor: cleanStr(shot.sceneAnchor || ''),
    action: cleanStr(shot.action || shot.visualPrompt || ''),
    dialogue: cleanStr(shot.dialogue || ''),
    atmosphere: cleanStr(shot.atmosphere || ''),
    durationSec,
    bgmPrompt: cleanStr(shot.bgmPrompt || ''),
    sfx: cleanStr(shot.sfx || ''),
    emotionBeat,
    image_prompt: cleanStr(shot.image_prompt || shot.imagePrompt || ''),
    video_prompt: cleanStr(shot.video_prompt || shot.videoPrompt || ''),
  };
}

/**
 * Counts spoken Chinese characters and English/digit words inside dialogue.
 */
export function countDialogueUnits(dialogue = '') {
  const text = cleanStr(dialogue).replace(/[「」『』“”"'，。！？；：、,.!?;:()（）\-—…\s]/g, '');
  if (!text) return { cjkChars: 0, latinTokens: 0, effectiveChars: 0 };
  const cjkMatches = text.match(/[\u4e00-\u9fff]/g) || [];
  const latinMatches = cleanStr(dialogue).match(/[A-Za-z0-9]+/g) || [];
  const cjkChars = cjkMatches.length;
  const latinTokens = latinMatches.length;
  return {
    cjkChars,
    latinTokens,
    effectiveChars: cjkChars + latinTokens * 1.5,
  };
}

/**
 * Estimates speaking duration for a dialogue line (Chinese 3.5-4.5 chars/s + action buffer).
 */
export function estimateDialogueDuration(dialogue = '', opts = {}) {
  const minRate = Number(opts.minCharsPerSec ?? CHINESE_CHARS_PER_SEC_MIN);
  const maxRate = Number(opts.maxCharsPerSec ?? CHINESE_CHARS_PER_SEC_MAX);
  const bufferSec = Number(opts.actionBufferSec ?? DEFAULT_ACTION_BUFFER_SEC);
  const units = countDialogueUnits(dialogue);
  if (units.effectiveChars === 0) {
    const base = Math.max(0, Math.round(bufferSec * 10) / 10);
    return {
      ...units,
      actionBufferSec: bufferSec,
      minRate,
      maxRate,
      minSec: base,
      maxSec: base,
      recommendedSec: Math.max(SHOT_DURATION_MIN_SEC, base),
    };
  }
  const minSec = Math.round((units.effectiveChars / maxRate + bufferSec) * 10) / 10;
  const maxSec = Math.round((units.effectiveChars / minRate + bufferSec) * 10) / 10;
  const recommendedSec = Math.round(((minSec + maxSec) / 2) * 10) / 10;
  return {
    ...units,
    actionBufferSec: bufferSec,
    minRate,
    maxRate,
    minSec,
    maxSec,
    recommendedSec,
  };
}

/**
 * Validates single-shot duration against 4-12s bounds and dialogue speaking capacity.
 */
export function validateShotDuration(durationSec, dialogue = '', opts = {}) {
  const minShot = Number(opts.minSec ?? SHOT_DURATION_MIN_SEC);
  const maxShot = Number(opts.maxSec ?? SHOT_DURATION_MAX_SEC);
  const d = Number(durationSec);
  const estimate = estimateDialogueDuration(dialogue, opts);
  const errors = [];
  const warnings = [];

  if (!Number.isFinite(d) || d <= 0) {
    errors.push({
      code: 'SHOT_DURATION_INVALID',
      message: `单镜时长无效：${durationSec}，需为 ${minShot}-${maxShot} 秒`,
    });
  } else if (d < minShot || d > maxShot) {
    errors.push({
      code: 'SHOT_DURATION_OUT_OF_RANGE',
      message: `单镜时长 ${d}s 超出允许范围（${minShot}-${maxShot} 秒）`,
      durationSec: d,
      minSec: minShot,
      maxSec: maxShot,
    });
  }

  if (Number.isFinite(d) && d > 0 && estimate.effectiveChars > 0) {
    if (d < estimate.minSec) {
      errors.push({
        code: 'DIALOGUE_TOO_LONG_FOR_DURATION',
        message: `台词约 ${estimate.cjkChars} 字（估算最短需 ${estimate.minSec}s），当前单镜 ${d}s 说不完`,
        durationSec: d,
        minNeededSec: estimate.minSec,
        maxNeededSec: estimate.maxSec,
      });
    } else if (d < estimate.maxSec) {
      warnings.push({
        code: 'DIALOGUE_TIGHT_PACING',
        message: `台词约 ${estimate.cjkChars} 字，建议 ${estimate.minSec}-${estimate.maxSec}s，当前 ${d}s 语速偏紧`,
        durationSec: d,
        minNeededSec: estimate.minSec,
        maxNeededSec: estimate.maxSec,
      });
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    estimate,
  };
}

/**
 * Extracts quoted dialogue lines from Chinese or English text.
 */
export function extractDialogueQuotes(text = '') {
  const s = cleanStr(text);
  if (!s) return [];
  const quotes = [];
  const regex = /[“「『"]([^”」』"\n]+)[”」』"]/g;
  let m;
  while ((m = regex.exec(s)) !== null) {
    const q = cleanStr(m[1]);
    if (q) quotes.push(q);
  }
  return quotes;
}

function normalizeForQuoteMatch(s) {
  return cleanStr(s).replace(/[，。！？；：、,.!?;:（）()【】\[\]「」『』“”"'\s—…-]/g, '').toLowerCase();
}

/**
 * Static compliance validator:
 * - Forbids psychological descriptions (内心, 觉得, 心中暗想...)
 * - Forbids literary metaphors (如同, 宛如, 像...一样, 仿佛...)
 * - Optional: verifies quoted dialogue is strictly present in sourceDialogues
 */
export function validatePromptCompliance(text = '', opts = {}) {
  const source = cleanStr(text);
  const errors = [];
  const warnings = [];
  const psychologyHits = [];
  const metaphorHits = [];
  const unapprovedDialogues = [];

  for (const term of PSYCHOLOGY_TERMS) {
    if (source.includes(term)) {
      psychologyHits.push(term);
    }
  }
  if (psychologyHits.length > 0) {
    warnings.push({
      code: 'psychology_forbidden',
      message: `检测到心理描写词：${psychologyHits.join('、')}（请改为可拍摄动作/表情）`,
      hits: psychologyHits,
    });
  }

  for (const pat of METAPHOR_PATTERNS) {
    const matches = source.match(pat.regex);
    if (matches && matches.length > 0) {
      metaphorHits.push(...matches);
    }
  }
  const uniqueMetaphors = uniqueStrings(metaphorHits);
  if (uniqueMetaphors.length > 0) {
    warnings.push({
      code: 'metaphor_forbidden',
      message: `检测到文学比喻词：${uniqueMetaphors.join('、')}（请改为具象画面描述）`,
      hits: uniqueMetaphors,
    });
  }

  if (opts.sourceDialogues !== undefined && opts.sourceDialogues !== null) {
    const allowedRaw = Array.isArray(opts.sourceDialogues)
      ? opts.sourceDialogues
      : [cleanStr(opts.sourceDialogues)];
    const allowedNormalized = allowedRaw.map(normalizeForQuoteMatch).filter(Boolean);
    const allowedCombined = allowedNormalized.join('');
    const foundQuotes = Array.isArray(opts.generatedDialogues)
      ? uniqueStrings(opts.generatedDialogues)
      : uniqueStrings(extractDialogueQuotes(source));

    for (const q of foundQuotes) {
      const nq = normalizeForQuoteMatch(q);
      if (!nq) continue;
      const isAllowed =
        allowedNormalized.some((a) => a.includes(nq) || nq === a) ||
        (allowedCombined && allowedCombined.includes(nq));
      if (!isAllowed) {
        unapprovedDialogues.push(q);
      }
    }

    if (unapprovedDialogues.length > 0) {
      errors.push({
        code: 'unapproved_dialogue',
        message: `检测到源台词之外的新增对白：${unapprovedDialogues.map((d) => `「${d}」`).join('、')}`,
        hits: unapprovedDialogues,
      });
    }
  }

  return {
    ok: errors.length === 0 && warnings.length === 0,
    hasErrors: errors.length > 0,
    hasWarnings: warnings.length > 0,
    errors,
    warnings,
    hits: {
      psychology: psychologyHits,
      metaphor: uniqueMetaphors,
      unapprovedDialogue: unapprovedDialogues,
    },
  };
}

/**
 * Checks whether a single image_prompt contains obvious dynamic motion words.
 */
export function detectStaticImageMotionTerms(imagePrompt = '') {
  const s = cleanStr(imagePrompt);
  if (!s) return [];
  return STATIC_IMAGE_MOTION_TERMS.filter((t) => s.includes(t));
}

/**
 * Computes how many 3-second segments a shot maps to (clamped rule check expects 1-2).
 */
export function getSegmentCountForShot(durationSec) {
  const d = Number(durationSec);
  if (!Number.isFinite(d) || d <= 0) return 1;
  return Math.max(1, Math.ceil(d / SEGMENT_SEC));
}

/**
 * Builds continuous 3-second timed segments and 【镜头N】 mappings for a storyboard block.
 */
export function buildTimedSegments(block = {}) {
  const rawShots = Array.isArray(block.shots) ? block.shots : [];
  const defaultScene = block.scene ? normalizeAtRef(block.scene) : '';
  const defaultChars = uniqueStrings((block.characters || []).map(normalizeAtRef));
  const shots = rawShots.map((s, idx) => {
    const norm = normalizeShotFields(s, idx);
    if (!norm.scene && defaultScene) norm.scene = defaultScene;
    if (norm.characters.length === 0 && defaultChars.length > 0) norm.characters = defaultChars;
    return norm;
  });

  const segments = [];
  const shotMappings = [];
  let cursorSec = 0;

  for (let i = 0; i < shots.length; i += 1) {
    const sh = shots[i];
    const segCount = Math.max(1, Math.ceil(sh.durationSec / SEGMENT_SEC));
    const assignedRanges = [];
    const dialogueParts = sh.dialogue && segCount > 1 ? splitDialogueAcrossSegments(sh.dialogue, segCount) : [sh.dialogue];

    for (let k = 0; k < segCount; k += 1) {
      const startSec = cursorSec;
      const endSec = cursorSec + SEGMENT_SEC;
      cursorSec = endSec;
      const timeRange = `${startSec}-${endSec}s`;
      assignedRanges.push(timeRange);

      const charList = sh.characters.length > 0 ? sh.characters.join(' ') : '';
      const segDialogue = dialogueParts[k] || '';
      const actionLine = k === 0
        ? (sh.action || `${charList ? `${charList} ` : ''}动作自然定格后起势`).trim()
        : `${sh.action ? `${sh.action}（延续动作与微表情推进）` : '动作延续并完成表情收束'}`;
      const dialogueText = segDialogue ? `对白：“${segDialogue}”` : '无对白';
      const atmoText = sh.atmosphere || block.atmosphere || '环境光影稳定，空气感自然';

      const parts = [
        `${timeRange}`,
        sh.scene || defaultScene || '@未填场景',
        sh.camera,
        `${charList ? `${charList} ` : ''}${actionLine}`.trim(),
        dialogueText,
        `氛围：${atmoText}`,
      ];

      segments.push({
        index: segments.length,
        shotIndex: i + 1,
        shotLabel: `【镜头${i + 1}】`,
        startSec,
        endSec,
        timeRange,
        sceneRef: sh.scene || defaultScene || '',
        camera: sh.camera,
        characters: sh.characters,
        action: actionLine,
        dialogue: segDialogue,
        atmosphere: atmoText,
        text: parts.join(' | '),
      });
    }

    shotMappings.push({
      shotIndex: i + 1,
      shotId: sh.shotId,
      shotLabel: `【镜头${i + 1}】`,
      durationSec: sh.durationSec,
      segmentCount: assignedRanges.length,
      segments: assignedRanges,
      mappingText: `【镜头${i + 1}】 -> ${assignedRanges.join(', ')}`,
    });
  }

  return {
    shots,
    segments,
    shotMappings,
    totalDurationSec: shots.reduce((acc, s) => acc + s.durationSec, 0),
    timelineDurationSec: cursorSec,
  };
}

function splitDialogueAcrossSegments(dialogue, segCount) {
  const s = cleanStr(dialogue);
  if (!s || segCount <= 1) return [s];
  const clauses = s.split(/(?<=[，。！？；,.!?;])/).map((c) => c.trim()).filter(Boolean);
  if (clauses.length <= 1) {
    const mid = Math.ceil(s.length / segCount);
    const out = [];
    for (let i = 0; i < segCount; i += 1) {
      out.push(s.slice(i * mid, (i + 1) * mid));
    }
    return out;
  }
  const out = Array.from({ length: segCount }, () => '');
  clauses.forEach((clause, idx) => {
    const bucket = Math.min(segCount - 1, Math.floor((idx * segCount) / clauses.length));
    out[bucket] = out[bucket] ? `${out[bucket]}${clause}` : clause;
  });
  return out;
}

/**
 * Validates storyboard block duration (8-15s), single-scene rule, and 【镜头N】 -> 1-2 segment mapping.
 */
export function validateStoryboardBlock(block = {}, built = null) {
  const data = built || buildTimedSegments(block);
  const errors = [];
  const warnings = [];
  const totalSec = data.totalDurationSec;

  if (totalSec < BLOCK_DURATION_MIN_SEC || totalSec > BLOCK_DURATION_MAX_SEC) {
    errors.push({
      code: 'BLOCK_DURATION_OUT_OF_RANGE',
      message: `分镜段落总时长 ${totalSec}s 超出允许范围（${BLOCK_DURATION_MIN_SEC}-${BLOCK_DURATION_MAX_SEC} 秒）`,
      totalDurationSec: totalSec,
      minSec: BLOCK_DURATION_MIN_SEC,
      maxSec: BLOCK_DURATION_MAX_SEC,
    });
  }

  const scenesUsed = uniqueStrings(data.shots.map((s) => s.scene).filter(Boolean));
  if (scenesUsed.length > 1) {
    errors.push({
      code: 'CROSS_SCENE_FORBIDDEN',
      message: `同一分镜段落禁止跨场景（检测到：${scenesUsed.join('、')}）`,
      scenes: scenesUsed,
    });
  }

  for (const map of data.shotMappings) {
    if (map.segmentCount < 1 || map.segmentCount > 2) {
      warnings.push({
        code: 'SHOT_SEGMENT_MAPPING_INVALID',
        message: `${map.shotLabel} 映射了 ${map.segmentCount} 个 3 秒段（建议映射 1-2 个 3 秒段）`,
        shotLabel: map.shotLabel,
        segmentCount: map.segmentCount,
        segments: map.segments,
      });
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    scenesUsed,
    totalDurationSec: totalSec,
  };
}

/**
 * Builds static first-frame image_prompt (no action progression words).
 */
export function buildImagePromptWithLocks(shotOrBlock = {}, opts = {}) {
  const firstShotRaw = Array.isArray(shotOrBlock.shots) ? shotOrBlock.shots[0] || {} : shotOrBlock;
  const sh = normalizeShotFields(firstShotRaw, 0);
  const scene = sh.scene || (shotOrBlock.scene ? normalizeAtRef(shotOrBlock.scene) : '');
  const chars = sh.characters.length > 0
    ? sh.characters
    : uniqueStrings((shotOrBlock.characters || []).map(normalizeAtRef));

  const basePrompt = sh.image_prompt && !opts.forceRebuild
    ? sh.image_prompt
    : [
      `[首帧静态画面 / image_prompt]`,
      scene ? `场景锚点：${scene}${sh.sceneAnchor ? `（${sh.sceneAnchor}）` : ''}` : '场景锚点：待填',
      chars.length > 0 ? `出场人物：${chars.join(' ')}${sh.styling ? `（造型：${sh.styling}）` : ''}` : '出场人物：待填',
      `构图景别：${sh.composition || `${sh.camera}，静态定格首帧构图`}`,
      `光影影调：${sh.lighting || sh.atmosphere || shotOrBlock.atmosphere || '自然主光与层次轮廓光，画面干净清晰'}`,
      `画面约束：静止首帧，人物姿态与道具位置清晰稳定，无动态残影与过程动作描述`,
    ].join('\n');

  const shouldLock = opts.enforceLocks !== false && (
    opts.enforceLocks === true
    || Boolean(scene)
    || chars.length > 0
    || Array.isArray(opts.characterCards)
    || Boolean(opts.wardrobeState)
    || Boolean(opts.sceneBible)
    || Array.isArray(opts.sceneCards)
    || Boolean(opts.sceneInfo)
    || Array.isArray(opts.nodes)
  );

  if (!shouldLock) {
    return {
      image_prompt: basePrompt,
      characterLocks: [],
      sceneLock: null,
      lockHash: '',
      warnings: [],
      validation: validateImagePromptLocks(basePrompt, { characters: [], scene: null }),
    };
  }

  return composeLockedImagePrompt(basePrompt, {
    ...opts,
    characters: chars,
    scene: scene || null,
    shotId: sh.shotId,
    shotStyling: sh.styling || cleanStr(shotOrBlock.styling || ''),
    sceneAnchor: sh.sceneAnchor || cleanStr(shotOrBlock.sceneAnchor || ''),
    sceneTimeOfDay: cleanStr(firstShotRaw.timeOfDay || firstShotRaw.time || shotOrBlock.timeOfDay || shotOrBlock.time || ''),
  });
}

export function buildImagePrompt(shotOrBlock = {}, opts = {}) {
  return buildImagePromptWithLocks(shotOrBlock, opts).image_prompt;
}

/**
 * Builds timed-segment dynamic video_prompt with header, 3s segments, 【镜头N】 mapping,
 * and BGM / SFX / emotionBeat metadata.
 */
export function buildVideoPrompt(block = {}, built = null) {
  const data = built || buildTimedSegments(block);
  const headerChars = uniqueStrings(
    data.shots.flatMap((s) => s.characters).concat((block.characters || []).map(normalizeAtRef))
  );
  const scenesUsed = uniqueStrings(
    data.shots.map((s) => s.scene).concat(block.scene ? [normalizeAtRef(block.scene)] : [])
  );
  const primaryScene = scenesUsed[0] || '@未填场景';

  const bgmPrompt = cleanStr(block.bgmPrompt || data.shots.map((s) => s.bgmPrompt).find(Boolean) || '');
  const sfx = cleanStr(block.sfx || data.shots.map((s) => s.sfx).find(Boolean) || '');
  const emotionBeat = formatEmotionBeat(block.emotionBeat || data.shots.map((s) => s.emotionBeat).find((e) => e.label || e.intensity || e.keywords.length));

  const lines = [
    `出场人物：${headerChars.length > 0 ? headerChars.join(' ') : '待填'}`,
    `场景：${primaryScene}`,
    `时间分段：`,
    ...data.segments.map((seg) => `- ${seg.text}`),
    `镜头映射：`,
    ...data.shotMappings.map((m) => `- ${m.mappingText}（${m.durationSec}s）`),
  ];

  if (bgmPrompt) lines.push(`BGM：${bgmPrompt}`);
  if (sfx) lines.push(`音效：${sfx}`);
  if (emotionBeat) lines.push(`情绪落点：${emotionBeat}`);

  return lines.join('\n');
}

/**
 * End-to-end generator producing dual prompts + full structured validation summary.
 */
export function generateHuobaoDualPrompts(block = {}, opts = {}) {
  const built = buildTimedSegments(block);
  const blockValidation = validateStoryboardBlock(block, built);

  const shotDurationResults = built.shots.map((sh) => ({
    shotIndex: sh.shotIndex,
    shotId: sh.shotId,
    durationSec: sh.durationSec,
    ...validateShotDuration(sh.durationSec, sh.dialogue, opts),
  }));

  const lockResult = buildImagePromptWithLocks(block, opts);
  const image_prompt = lockResult.image_prompt;
  const video_prompt = buildVideoPrompt(block, built);

  const generatedDialogues = built.shots.map((s) => s.dialogue).filter(Boolean);
  const complianceText = [image_prompt, video_prompt].join('\n');
  const compliance = validatePromptCompliance(complianceText, {
    ...opts,
    generatedDialogues: opts.sourceDialogues !== undefined ? generatedDialogues : undefined,
  });

  const staticMotionTerms = detectStaticImageMotionTerms(image_prompt);
  if (staticMotionTerms.length > 0) {
    compliance.warnings.push({
      code: 'static_image_motion_term',
      message: `image_prompt 含动作过程词：${staticMotionTerms.join('、')}（建议仅保留首帧静态画面描述）`,
      hits: staticMotionTerms,
    });
    compliance.hasWarnings = true;
    compliance.ok = false;
  }

  const allErrors = [
    ...blockValidation.errors,
    ...shotDurationResults.flatMap((r) => r.errors.map((e) => ({ ...e, shotId: r.shotId, shotIndex: r.shotIndex }))),
    ...compliance.errors,
  ];
  const emitLockWarnings = Boolean(
    opts.strictLocks
    || opts.includeLockWarnings
    || Array.isArray(opts.characterCards)
    || Boolean(opts.wardrobeState)
    || Boolean(opts.sceneBible)
    || Array.isArray(opts.sceneCards)
    || Boolean(opts.sceneInfo)
    || Array.isArray(opts.nodes)
  );
  const lockWarnings = emitLockWarnings ? lockResult.warnings : [];
  const allWarnings = [
    ...blockValidation.warnings,
    ...shotDurationResults.flatMap((r) => r.warnings.map((w) => ({ ...w, shotId: r.shotId, shotIndex: r.shotIndex }))),
    ...compliance.warnings,
    ...lockWarnings,
  ];

  const headerChars = uniqueStrings(
    built.shots.flatMap((s) => s.characters).concat((block.characters || []).map(normalizeAtRef))
  );
  const scenesUsed = blockValidation.scenesUsed;

  return {
    ok: allErrors.length === 0,
    header: {
      characters: headerChars,
      scene: scenesUsed[0] || '',
      scenes: scenesUsed,
    },
    segments: built.segments,
    shotMappings: built.shotMappings,
    image_prompt,
    imagePromptLocks: lockResult,
    video_prompt,
    meta: {
      bgmPrompt: cleanStr(block.bgmPrompt || built.shots.map((s) => s.bgmPrompt).find(Boolean) || ''),
      sfx: cleanStr(block.sfx || built.shots.map((s) => s.sfx).find(Boolean) || ''),
      emotionBeat: normalizeEmotionBeat(block.emotionBeat || built.shots.map((s) => s.emotionBeat).find((e) => e.label || e.intensity || e.keywords.length)),
      totalDurationSec: built.totalDurationSec,
      timelineDurationSec: built.timelineDurationSec,
    },
    blockValidation,
    shotDurationResults,
    compliance,
    errors: allErrors,
    warnings: allWarnings,
  };
}
