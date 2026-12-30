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
  resolveSceneLock,
  extractPropsFromText,
  mergePropRecords,
  PROMPT_CONTRACTS,
  ANTI_SPLIT_NEGATIVE_PROMPT,
  detectEraFromText,
  detectModernPropBoilerplate,
  stripModernPropBoilerplate,
  formatPropScaleContract,
  isGridSheetContext,
  isStaticCamera,
  normalizeMovementType,
  buildLastFramePrompt,
  buildPropSheetPrompt,
  buildPropSheetPromptDetailed,
  formatFirstToLastMotionRule,
  getPromptContractLines,
  validatePromptContracts,
  stripUnlistedCharacterClauses,
  stripOrphanPositionClauses,
  stripSceneAppearanceFragments,
  sanitizeFramePrompt,
} from './imagePromptLock.js';
import { inferPhotographyParams } from './lightingPresets.js';
import { evaluateSensitiveGate } from './sensitiveRewrite.js';

export {
  validateImagePromptLocks,
  checkCrossShotLockConsistency,
  PROMPT_CONTRACTS,
  ANTI_SPLIT_NEGATIVE_PROMPT,
  detectEraFromText,
  detectModernPropBoilerplate,
  stripModernPropBoilerplate,
  formatPropScaleContract,
  isGridSheetContext,
  isStaticCamera,
  normalizeMovementType,
  buildLastFramePrompt,
  buildPropSheetPrompt,
  buildPropSheetPromptDetailed,
  formatFirstToLastMotionRule,
  getPromptContractLines,
  validatePromptContracts,
  stripUnlistedCharacterClauses,
  stripOrphanPositionClauses,
  stripSceneAppearanceFragments,
  sanitizeFramePrompt,
  inferPhotographyParams,
};

import {
  SEGMENT_SEC,
  BLOCK_DURATION_MIN_SEC,
  BLOCK_DURATION_MAX_SEC,
  SHOT_DURATION_MIN_SEC,
  SHOT_DURATION_MAX_SEC,
  SHOT_DURATION_DEFAULT_SEC,
  SHOT_SEGMENT_RECOMMENDED_MIN,
  SHOT_SEGMENT_RECOMMENDED_MAX,
  SHOT_SEGMENT_HARD_MIN,
  SHOT_SEGMENT_HARD_MAX,
  BLOCK_SINGLE_SCENE_ONLY,
  EPISODE_MULTI_SCENE_ALLOWED,
  CHINESE_CHARS_PER_SEC_MIN,
  CHINESE_CHARS_PER_SEC_MAX,
  CHINESE_CHARS_PER_SEC_NOMINAL,
  DEFAULT_ACTION_BUFFER_SEC,
  DIALOGUE_CUT_BUFFER_SEC,
  LATIN_WORD_TO_CJK_WEIGHT,
  PSYCHOLOGY_TERMS,
  METAPHOR_PATTERNS,
  STATIC_IMAGE_MOTION_TERMS,
  HUOBAO_RULES,
  HUOBAO_RULES_SUMMARY,
  stripNonComplianceMetadata,
  getSegmentCapSec,
  getSegmentCharCaps,
  FLOW_MAX_CHARS_HARD,
  FLOW_MAX_CHARS_RECOMMENDED,
  CUT_DURATION_HARD_MIN_SEC,
  getSegmentCountForShot,
  countDialogueUnits,
  estimateDialogueDuration,
} from './huobaoRules.js';

export {
  SEGMENT_SEC,
  BLOCK_DURATION_MIN_SEC,
  BLOCK_DURATION_MAX_SEC,
  SHOT_DURATION_MIN_SEC,
  SHOT_DURATION_MAX_SEC,
  SHOT_DURATION_DEFAULT_SEC,
  SHOT_SEGMENT_RECOMMENDED_MIN,
  SHOT_SEGMENT_RECOMMENDED_MAX,
  SHOT_SEGMENT_HARD_MIN,
  SHOT_SEGMENT_HARD_MAX,
  BLOCK_SINGLE_SCENE_ONLY,
  EPISODE_MULTI_SCENE_ALLOWED,
  CHINESE_CHARS_PER_SEC_MIN,
  CHINESE_CHARS_PER_SEC_MAX,
  CHINESE_CHARS_PER_SEC_NOMINAL,
  DEFAULT_ACTION_BUFFER_SEC,
  DIALOGUE_CUT_BUFFER_SEC,
  LATIN_WORD_TO_CJK_WEIGHT,
  PSYCHOLOGY_TERMS,
  METAPHOR_PATTERNS,
  STATIC_IMAGE_MOTION_TERMS,
  HUOBAO_RULES,
  HUOBAO_RULES_SUMMARY,
  stripNonComplianceMetadata,
  getSegmentCapSec,
  getSegmentCharCaps,
  FLOW_MAX_CHARS_HARD,
  FLOW_MAX_CHARS_RECOMMENDED,
  CUT_DURATION_HARD_MIN_SEC,
  getSegmentCountForShot,
  countDialogueUnits,
  estimateDialogueDuration,
};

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
      .map((c) => normalizeAtRef(typeof c === 'string' ? c : (c?.name || c?.characterId || c?.id || '')))
  );
  const sceneRaw = cleanStr(shot.scene || shot.sceneRef || shot.sceneName || shot.location || '');
  const sceneBare = sceneRaw.replace(/^@+/, '');
  const sceneParts = sceneBare.split(/[·・]/);
  const sceneLocation = cleanStr(sceneParts[0] || '');
  const scene = sceneLocation ? normalizeAtRef(sceneLocation) : '';
  const timeOfDay = cleanStr(shot.timeOfDay || shot.time || (sceneParts.length > 1 ? sceneParts.slice(1).join('·') : ''));
  const durationSecRaw = Number(shot.durationSec ?? shot.duration ?? SHOT_DURATION_DEFAULT_SEC);
  const durationSec = Number.isFinite(durationSecRaw) && durationSecRaw > 0 ? durationSecRaw : SHOT_DURATION_DEFAULT_SEC;
  const emotionBeat = normalizeEmotionBeat(shot.emotionBeat || shot.emotion);

  return {
    shotIndex: index + 1,
    shotId: cleanStr(shot.shotId || shot.id || `shot_${index + 1}`),
    scene,
    sceneLocation,
    timeOfDay,
    characters,
    characterObjects: Array.isArray(shot.characters) ? shot.characters.filter((c) => c && typeof c === 'object') : [],
    camera: cleanStr(shot.camera || shot.shotType || '中景固定镜头'),
    shotSize: cleanStr(shot.shotSize || ''),
    shot_type: cleanStr(shot.shot_type || shot.shotType || ''),
    angle: cleanStr(shot.angle || ''),
    angle_s: cleanStr(shot.angle_s || ''),
    movement: cleanStr(shot.movement || ''),
    endFrameCamera: cleanStr(shot.endFrameCamera || shot.tailFrameCamera || ''),
    cameraEvolution: cleanStr(shot.cameraEvolution || ''),
    composition: cleanStr(shot.composition || ''),
    depth_of_field: cleanStr(shot.depth_of_field || shot.depthOfField || ''),
    lighting: cleanStr(shot.lighting || shot.lighting_style || ''),
    era: cleanStr(shot.era || ''),
    description: cleanStr(shot.description || ''),
    styling: cleanStr(shot.styling || ''),
    sceneAnchor: cleanStr(shot.sceneAnchor || ''),
    action: cleanStr(shot.action || shot.visualPrompt || ''),
    visual: cleanStr(shot.visual || ''),
    expression: cleanStr(shot.expression || ''),
    eyeline: cleanStr(shot.eyeline || ''),
    blocking: cleanStr(shot.blocking || ''),
    firstFrameAction: cleanStr(shot.firstFrameAction || ''),
    extras: Array.isArray(shot.extras) ? shot.extras : [],
    crowdMode: cleanStr(shot.crowdMode || ''),
    crowdDirective: cleanStr(shot.crowdDirective || ''),
    props: Array.isArray(shot.props) ? shot.props : [],
    dialogue: cleanStr(shot.dialogue || ''),
    speaker: cleanStr(shot.speaker || ''),
    atmosphere: cleanStr(shot.atmosphere || ''),
    durationSec,
    segmentId: cleanStr(shot.segmentId || ''),
    segmentType: cleanStr(shot.segmentType || ''),
    allowShort: shot.allowShort === true,
    splitGroupId: shot.splitGroupId || null,
    continuation: shot.continuation === true,
    bgmPrompt: cleanStr(shot.bgmPrompt || shot.bgm || ''),
    sfx: cleanStr(shot.sfx || (typeof shot.sound === 'object' ? shot.sound?.sfx : '') || ''),
    stateIn: cleanStr(shot.stateIn || ''),
    stateOut: cleanStr(shot.stateOut || ''),
    gaze: cleanStr(shot.gaze || shot.eyeline || ''),
    sound: shot.sound !== undefined ? shot.sound : null,
    voiceCue: cleanStr((typeof shot.sound === 'object' ? shot.sound?.voice : '') || ''),
    dialogueStress: cleanStr(shot.dialogueStress || ''),
    actionPhases: Array.isArray(shot.actionPhases) ? shot.actionPhases.map((x) => cleanStr(x)).filter(Boolean) : [],
    soundscape: cleanStr(shot.soundscape || ''),
    reactionAction: cleanStr(shot.reactionAction || ''),
    exitAction: cleanStr(shot.exitAction || ''),
    emotionBeat,
    image_prompt: cleanStr(shot.image_prompt || shot.imagePrompt || ''),
    video_prompt: cleanStr(shot.video_prompt || shot.videoPrompt || ''),
  };
}

/**
 * Converts source action text into a static first-frame description:
 * strips residual location labels and drops clauses carrying dynamic
 * process terms (转身跑/然后/接着...) while keeping posture/prop nouns.
 */
export function sanitizeFirstFrameAction(text = '') {
  let s = cleanStr(text);
  s = s.replace(/^(?:[^，,。；]{1,14}。\s*[；;]\s*)+/, '');
  const clauses = s.split(/(?<=[，。！？；])/).map(cleanStr).filter(Boolean);
  const kept = clauses.filter((c) => !STATIC_IMAGE_MOTION_TERMS.some((t) => c.includes(t)));
  return kept.join('').replace(/[。]+$/, '').trim();
}

/**
 * Validates single-shot duration against 4-12s bounds and dialogue speaking capacity.
 */
export function validateShotDuration(durationSec, dialogue = '', opts = {}) {
  const isFlow = cleanStr(opts.engine || '').toLowerCase() === 'flow';
  const minShot = Number(opts.minSec ?? (isFlow ? CUT_DURATION_HARD_MIN_SEC : SHOT_DURATION_MIN_SEC));
  const maxShot = Number(opts.maxSec ?? (isFlow ? getSegmentCapSec('flow') : SHOT_DURATION_MAX_SEC));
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

  // Flow: segment budget is chars/4.5 total; a per-shot 1s action buffer
  // would double-count inside one generation segment.
  const flowMinSec = estimate.effectiveChars / CHINESE_CHARS_PER_SEC_MAX;
  const flowTightSec = estimate.effectiveChars / CHINESE_CHARS_PER_SEC_NOMINAL;
  if (Number.isFinite(d) && d > 0 && estimate.effectiveChars > 0) {
    if (isFlow && d < flowMinSec - 1e-6) {
      errors.push({
        code: 'DIALOGUE_TOO_LONG_FOR_DURATION',
        message: `台词约 ${estimate.cjkChars} 字（Flow 上限 ${CHINESE_CHARS_PER_SEC_MAX} 字/秒，最短需 ${flowMinSec.toFixed(2)}s），当前单镜 ${d}s 说不完`,
        durationSec: d,
        minNeededSec: Math.round(flowMinSec * 100) / 100,
        maxNeededSec: Math.round(flowTightSec * 100) / 100,
      });
    } else if (isFlow && d < flowTightSec) {
      warnings.push({
        code: 'DIALOGUE_TIGHT_PACING',
        message: `台词约 ${estimate.cjkChars} 字，Flow 语速偏紧（${(estimate.effectiveChars / d).toFixed(2)} 字/秒）`,
        durationSec: d,
      });
    } else if (!isFlow && d < estimate.minSec) {
      errors.push({
        code: 'DIALOGUE_TOO_LONG_FOR_DURATION',
        message: `台词约 ${estimate.cjkChars} 字（估算最短需 ${estimate.minSec}s），当前单镜 ${d}s 说不完`,
        durationSec: d,
        minNeededSec: estimate.minSec,
        maxNeededSec: estimate.maxSec,
      });
    } else if (!isFlow && d < estimate.maxSec) {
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
  const scanTarget = stripNonComplianceMetadata(source);
  const errors = [];
  const warnings = [];
  const psychologyHits = [];
  const metaphorHits = [];
  const unapprovedDialogues = [];

  for (const term of PSYCHOLOGY_TERMS) {
    if (scanTarget.includes(term)) {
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
    const matches = scanTarget.match(pat.regex);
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

  if (opts.checkContracts === true) {
    const contractRes = validatePromptContracts(source, {
      kind: opts.contractKind || 'both',
      ...(opts.propLocks !== undefined ? { propLocks: opts.propLocks } : {}),
      ...(opts.props !== undefined ? { props: opts.props } : {}),
      ...(opts.propCount !== undefined ? { propCount: opts.propCount } : {}),
      ...(opts.hasProps !== undefined ? { hasProps: opts.hasProps } : {}),
      ...(opts.refCount !== undefined ? { refCount: opts.refCount } : {}),
      ...(opts.referenceImages !== undefined ? { referenceImages: opts.referenceImages } : {}),
      ...(opts.refSlots !== undefined ? { refSlots: opts.refSlots } : {}),
      ...(opts.isGridSheet !== undefined ? { isGridSheet: opts.isGridSheet } : {}),
      ...(opts.sheetType !== undefined ? { sheetType: opts.sheetType } : {}),
      ...(opts.movement !== undefined ? { movement: opts.movement } : {}),
      ...(opts.camera !== undefined ? { camera: opts.camera } : {}),
      ...(opts.startCamera !== undefined ? { startCamera: opts.startCamera } : {}),
      ...(opts.isStatic !== undefined ? { isStatic: opts.isStatic } : {}),
      ...(opts.era !== undefined ? { era: opts.era } : {}),
      ...(opts.checkModernProps !== undefined ? { checkModernProps: opts.checkModernProps } : {}),
    });
    if (contractRes.warnings.length > 0) {
      warnings.push(...contractRes.warnings);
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
  const s = stripNonComplianceMetadata(imagePrompt);
  if (!s) return [];
  return STATIC_IMAGE_MOTION_TERMS.filter((t) => s.includes(t));
}

/**
 * Builds continuous 3-second timed segments and 【镜头N】 mappings for a storyboard block.
 */
export function buildTimedSegments(block = {}, opts = {}) {
  const rawShots = Array.isArray(block.shots) ? block.shots : [];
  const engine = cleanStr(opts.engine || block.engine || '').toLowerCase();
  const alignActual = engine === 'flow' || opts.alignToActualDuration === true;
  const defaultSceneRaw = cleanStr(block.scene || '').replace(/^@+/, '').split(/[·・]/)[0];
  const defaultScene = defaultSceneRaw ? normalizeAtRef(defaultSceneRaw) : '';
  const defaultChars = uniqueStrings((block.characters || [])
    .map((c) => normalizeAtRef(typeof c === 'string' ? c : (c?.name || ''))));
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
      // Flow mode: sub-beats tile the shot's real duration (never inflate
      // 14.62s to 21s by rounding every shot up to a 3s multiple).
      const subDur = alignActual ? sh.durationSec / segCount : SEGMENT_SEC;
      const startSec = Math.round(cursorSec * 1000) / 1000;
      const endSec = Math.round((cursorSec + subDur) * 1000) / 1000;
      cursorSec = endSec;
      const fmt = (n) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));
      const timeRange = `${fmt(startSec)}-${fmt(endSec)}s`;
      assignedRanges.push(timeRange);

      const charList = sh.characters.length > 0 ? sh.characters.join(' ') : '';
      const segDialogue = dialogueParts[k] || '';
      // Empty-tail guard: every segment gets a NEW beat (setup -> advance/reaction
      // -> payoff/exit), never a copied action with a continuation note, and a
      // dialogue-free segment carries a concrete soundscape instead of a literal
      // silence marker the model would obey. See emptyTailGuard.js.
      const beatPhases = [
        (sh.action || `${charList ? `${charList} ` : ''}迈步入镜并抬手触发动作`).trim(),
        sh.reactionAction || '切到对方反应：转头看向说话人，手上动作不停',
        sh.exitAction || '结果落地：迈步走向下一处，动作进行中切出',
      ];
      const actionLine = beatPhases[Math.min(k, beatPhases.length - 1)];
      const segSound = sh.sfx || sh.soundscape || cleanStr(block.sfx) || '环境底噪持续，衣物摩擦与脚步声随动作响起';
      const dialogueText = segDialogue ? `对白：“${segDialogue}”` : `声景：${segSound}`;
      const atmoText = sh.atmosphere || block.atmosphere || '环境光影稳定，空气感自然';

      const fieldLayer = [
        sh.stateIn || sh.stateOut ? `状态：${sh.stateIn || '—'}→${sh.stateOut || '—'}` : '',
        sh.gaze ? `视线：${sh.gaze}` : '',
        sh.lighting ? `光影：${sh.lighting}` : '',
        sh.actionPhases?.length ? `相位：${sh.actionPhases.join('→')}` : '',
        segDialogue && sh.dialogueStress && sh.dialogueStress !== '无' ? `重音「${sh.dialogueStress}」` : '',
        sh.voiceCue && sh.voiceCue !== '无' ? `人声：${sh.voiceCue}` : '',
        sh.sfx && sh.sfx !== '无' ? `音效：${sh.sfx}` : '',
      ].filter(Boolean);
      const parts = [
        `${timeRange}`,
        sh.scene || defaultScene || '@未填场景',
        sh.camera,
        `${charList ? `${charList} ` : ''}${actionLine}`.trim(),
        dialogueText,
        ...fieldLayer,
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
  let clauses = s.split(/(?<=[，。！？；,.!?;])/).map((c) => c.trim()).filter(Boolean);
  if (clauses.length <= 1) {
    clauses = s.split(/(?<=[，,、：:])/).map((c) => c.trim()).filter(Boolean);
  }
  if (clauses.length <= 1) {
    // Single unpunctuated clause: keep it whole in the first sub-beat.
    // Never hard-slice mid-phrase (秀竹峰挑水的活儿|便由你来负责了).
    const out = Array.from({ length: segCount }, () => '');
    out[0] = s;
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
export function validateStoryboardBlock(block = {}, built = null, opts = {}) {
  const engine = cleanStr(opts.engine || block.engine || '').toLowerCase();
  const data = built || buildTimedSegments(block, opts);
  const errors = [];
  const warnings = [];
  const totalSec = data.totalDurationSec;

  if (engine === 'flow') {
    // Flow generation segment: (0, 8s], no 8s floor — short single-scene
    // action segments are legal, dialogue chars capped at 29 (warn >24).
    const capSec = getSegmentCapSec('flow');
    if (!(totalSec > 0) || totalSec > capSec + 1e-6) {
      errors.push({
        code: 'FLOW_SEGMENT_DURATION_OUT_OF_RANGE',
        message: `Flow 生成段时长 ${totalSec}s 超出允许范围（0-${capSec} 秒），需拆段`,
        totalDurationSec: totalSec,
        maxSec: capSec,
      });
    }
    const dialogueChars = data.shots.reduce(
      (a, sh) => a + countDialogueUnits(sh.dialogue).effectiveChars, 0);
    if (dialogueChars > FLOW_MAX_CHARS_HARD) {
      errors.push({
        code: 'FLOW_SEGMENT_CHARS_EXCEEDED',
        message: `Flow 生成段台词 ${dialogueChars} 字超过硬上限 ${FLOW_MAX_CHARS_HARD} 字，需拆段`,
        dialogueChars,
        maxChars: FLOW_MAX_CHARS_HARD,
      });
    } else if (dialogueChars > FLOW_MAX_CHARS_RECOMMENDED) {
      warnings.push({
        code: 'FLOW_SEGMENT_CHARS_TIGHT',
        message: `Flow 生成段台词 ${dialogueChars} 字超过推荐上限 ${FLOW_MAX_CHARS_RECOMMENDED} 字，语速偏紧`,
        dialogueChars,
      });
    }
    if (totalSec < 4.5 && block.segmentType !== 'action_only' && block.allowShort !== true
      && dialogueChars > 0) {
      warnings.push({
        code: 'FLOW_SEGMENT_SHORT',
        message: `Flow 生成段仅 ${totalSec}s 且有对白，易空尾，建议合并同场镜头或标记 allowShort`,
        totalDurationSec: totalSec,
      });
    }
  } else if (totalSec < BLOCK_DURATION_MIN_SEC || totalSec > BLOCK_DURATION_MAX_SEC) {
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
    if (map.segmentCount < SHOT_SEGMENT_RECOMMENDED_MIN || map.segmentCount > SHOT_SEGMENT_RECOMMENDED_MAX) {
      warnings.push({
        code: 'SHOT_SEGMENT_MAPPING_INVALID',
        message: `${map.shotLabel} 映射了 ${map.segmentCount} 个 ${SEGMENT_SEC} 秒段（推荐 ${SHOT_SEGMENT_RECOMMENDED_MIN}-${SHOT_SEGMENT_RECOMMENDED_MAX} 段 ≤${SHOT_SEGMENT_RECOMMENDED_MAX * SEGMENT_SEC}s，长镜上限 ${SHOT_SEGMENT_HARD_MAX} 段 / ${SHOT_DURATION_MAX_SEC}s）`,
        shotLabel: map.shotLabel,
        segmentCount: map.segmentCount,
        segments: map.segments,
        recommendedMax: SHOT_SEGMENT_RECOMMENDED_MAX,
        hardMax: SHOT_SEGMENT_HARD_MAX,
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

const DEFAULT_PLACEHOLDER_CHAR_NAMES = new Set(['角色', '场景', '道具', '四视图', '锚点', '未命名', '默认角色']);

function normalizeKnownCharacterName(raw) {
  const s = cleanStr(typeof raw === 'string' ? raw : (raw?.name || ''))
    .replace(/^@+/, '')
    .replace(/\s*[·\-]\s*角色卡.*$/, '')
    .trim();
  if (!s || DEFAULT_PLACEHOLDER_CHAR_NAMES.has(s)) return '';
  return s;
}

function collectKnownCharacterNames(opts = {}) {
  return uniqueStrings([
    ...(Array.isArray(opts.knownCharacters) ? opts.knownCharacters : []),
    ...(Array.isArray(opts.allCharacters) ? opts.allCharacters : []),
    ...(Array.isArray(opts.characterCards) ? opts.characterCards.map((c) => c?.data?.slotTag || c?.title || c?.name || '') : []),
    ...(Array.isArray(opts.manifest?.characters) ? opts.manifest.characters.map((c) => c?.name || c?.id || '') : []),
  ].map(normalizeKnownCharacterName).filter(Boolean));
}

/**
 * Builds static first-frame image_prompt (no action progression words).
 */
export function buildImagePromptWithLocks(shotOrBlock = {}, opts = {}) {
  const firstShotRaw = Array.isArray(shotOrBlock.shots) ? shotOrBlock.shots[0] || {} : shotOrBlock;
  const sh = normalizeShotFields(firstShotRaw, 0);
  const blockSceneBare = cleanStr(shotOrBlock.scene || '').replace(/^@+/, '').split(/[·・]/)[0];
  const scene = sh.scene || (blockSceneBare ? normalizeAtRef(blockSceneBare) : '');
  const chars = sh.characters.length > 0
    ? sh.characters
    : uniqueStrings((shotOrBlock.characters || [])
      .map((c) => normalizeAtRef(typeof c === 'string' ? c : (c?.name || ''))));
  const sceneTimeOfDay = sh.timeOfDay
    || cleanStr(shotOrBlock.timeOfDay || shotOrBlock.time || '');
  // Manifest assets are first-class: no manual card reshaping required.
  const lockOpts = {
    ...opts,
    characterCards: opts.characterCards || opts.manifest?.characters,
    sceneCards: opts.sceneCards || opts.manifest?.scenes,
    sceneTimeOfDay,
  };
  const sceneLockPreview = scene ? resolveSceneLock(scene, lockOpts) : null;
  const genericLighting = /(自然侧光主照|侧逆暖光点亮轮廓|自然主光与层次轮廓光)/.test(sh.lighting);
  const manualOrCardLighting = (sh.lighting && !genericLighting)
    ? sh.lighting
    : (sceneLockPreview?.lighting || '');
  const inferredPhoto = inferPhotographyParams({
    ...sh,
    lighting: manualOrCardLighting,
    depth_of_field: cleanStr(opts.depth_of_field || opts.depthOfField || sh.depth_of_field || ''),
    movement: cleanStr(opts.movement || shotOrBlock.movement || sh.movement || ''),
    atmosphere: sh.atmosphere || shotOrBlock.atmosphere || '',
    timeOfDay: sceneTimeOfDay,
    scene: scene || '',
  });
  const lighting = manualOrCardLighting
    || inferredPhoto.lighting_style
    || sh.lighting
    || sh.atmosphere
    || shotOrBlock.atmosphere
    || '自然环境光，明暗层次清晰';
  const baseComposition = sh.composition || `${sh.shotSize ? `${sh.shotSize} ` : ''}${sh.camera}，静态定格首帧构图`;
  const dofText = inferredPhoto.depth_of_field;
  const compositionLine = dofText && !baseComposition.includes(dofText) && !/景深/.test(baseComposition)
    ? `${baseComposition}，${dofText}`
    : baseComposition;
  // First-frame body: static source action/posture/props, sanitized of
  // dynamic process clauses. This is the picture, not just lock metadata.
  const firstFrame = sanitizeFirstFrameAction(sh.firstFrameAction || sh.action)
    || sanitizeFirstFrameAction(sh.visual.replace(/^[^：:]{0,24}[：:]/, ''));
  const extrasText = sh.extras.length > 0
    ? sh.extras.map((e) => `${e.label}${e.activity || ''}`).join('，')
    : '';
  const shotProps = mergePropRecords([
    ...(Array.isArray(opts.props) ? opts.props : []),
    ...sh.props,
    ...((opts.autoExtractProps === true || opts.manifest) ? extractPropsFromText(sh.action) : []),
  ]);

  const explicitRefCount = opts.refCount !== undefined && Number.isFinite(Number(opts.refCount))
    ? Number(opts.refCount)
    : (shotOrBlock.refCount !== undefined && Number.isFinite(Number(shotOrBlock.refCount))
      ? Number(shotOrBlock.refCount)
      : (Array.isArray(opts.referenceImages) ? opts.referenceImages.length
        : (Array.isArray(shotOrBlock.referenceImages) ? shotOrBlock.referenceImages.length
          : (Array.isArray(opts.refSlots) ? opts.refSlots.length
            : (Array.isArray(shotOrBlock.refSlots) ? shotOrBlock.refSlots.length : null)))));
  const refCount = explicitRefCount !== null
    ? explicitRefCount
    : (chars.length + (scene ? 1 : 0) + shotProps.length);
  const isGridSheet = isGridSheetContext({
    isGridSheet: opts.isGridSheet ?? shotOrBlock.isGridSheet,
    sheetType: opts.sheetType ?? shotOrBlock.sheetType,
    camera: sh.camera,
    composition: sh.composition,
    prompt: sh.image_prompt,
  });
  const era = cleanStr(opts.era || shotOrBlock.era || '')
    || detectEraFromText([scene, sh.action, sh.styling, sh.sceneAnchor, firstFrame].filter(Boolean).join(' '));
  const contractCtx = {
    propLocks: shotProps,
    propCount: shotProps.length,
    propNames: shotProps.map((p) => p.name),
    refCount,
    isGridSheet,
    era,
    contextText: [scene, sh.action, firstFrame].filter(Boolean).join(' '),
  };

  const rawBasePrompt = sh.image_prompt && !opts.forceRebuild
    ? sh.image_prompt
    : [
      `[首帧静态画面 / image_prompt]`,
      scene ? `场景锚点：${scene}${sh.sceneAnchor ? `（${sh.sceneAnchor}）` : ''}` : '场景锚点：待填',
      chars.length > 0 ? `出场人物：${chars.join(' ')}${sh.styling ? `（造型：${sh.styling}）` : ''}` : '出场人物：待填',
      ...(firstFrame ? [`首帧画面：${firstFrame}${sh.expression && !firstFrame.includes(sh.expression) ? `，${sh.expression}` : ''}`] : []),
      ...(sh.blocking && chars.length > 1 ? [`站位视线：${sh.blocking}${sh.eyeline ? `，视线${sh.eyeline}` : ''}`] : []),
      ...(sh.stateIn ? [`进镜状态：${sh.stateIn}`] : []),
      ...(sh.gaze ? [`视线落点：${sh.gaze}`] : []),
      ...(extrasText ? [`群演背景：${extrasText}`] : []),
      `构图景别：${compositionLine}`,
      `光影影调：${lighting}`,
      `画面约束：静止首帧，人物姿态与道具位置清晰稳定，无动态残影与过程动作描述`,
      ...getPromptContractLines('image', contractCtx),
    ].join('\n');

  const knownCharacters = collectKnownCharacterNames(opts);
  const listedCharacters = chars.map((c) => cleanStr(c).replace(/^@+/, '')).filter(Boolean);
  const sanitizeReport = sanitizeFramePrompt(rawBasePrompt, {
    era,
    contextText: contractCtx.contextText,
    stripModernProps: opts.stripModernProps,
    knownCharacters: opts.disableUnlistedStrip ? [] : knownCharacters,
    listedCharacters: opts.disableUnlistedStrip ? undefined : listedCharacters,
    stripSceneAppearance: opts.stripSceneAppearance,
  });
  const basePrompt = sanitizeReport.text;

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
    || Boolean(opts.manifest)
    || shotProps.length > 0
  );

  if (!shouldLock) {
    return {
      image_prompt: basePrompt,
      characterLocks: [],
      sceneLock: null,
      propLocks: [],
      lockHash: '',
      warnings: [...sanitizeReport.warnings],
      validation: validateImagePromptLocks(basePrompt, { characters: [], scene: null, ...contractCtx }),
      photographyParams: inferredPhoto,
      sanitizeReport,
    };
  }

  const composed = composeLockedImagePrompt(basePrompt, {
    ...lockOpts,
    characters: chars,
    scene: scene || null,
    props: shotProps,
    propCount: shotProps.length,
    refCount,
    isGridSheet,
    era,
    shotId: sh.shotId,
    shotStyling: sh.styling || cleanStr(shotOrBlock.styling || ''),
    sceneAnchor: sh.sceneAnchor || cleanStr(shotOrBlock.sceneAnchor || ''),
  });
  return {
    ...composed,
    warnings: [...(composed.warnings || []), ...sanitizeReport.warnings],
    photographyParams: inferredPhoto,
    sanitizeReport,
  };
}

export function buildImagePrompt(shotOrBlock = {}, opts = {}) {
  return buildImagePromptWithLocks(shotOrBlock, opts).image_prompt;
}

/**
 * Builds timed-segment dynamic video_prompt with header, 3s segments, 【镜头N】 mapping,
 * and BGM / SFX / emotionBeat metadata.
 */
function buildVideoPromptWithSanitize(block = {}, built = null, opts = {}) {
  const data = built || buildTimedSegments(block, opts);
  const headerChars = uniqueStrings(
    data.shots.flatMap((s) => s.characters).concat((block.characters || []).map((c) => normalizeAtRef(typeof c === 'string' ? c : (c?.name || ''))))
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

  const shotProps = mergePropRecords([
    ...(Array.isArray(opts.propLocks) ? opts.propLocks : []),
    ...(Array.isArray(opts.props) ? opts.props : []),
    ...(Array.isArray(block.props) ? block.props : []),
    ...data.shots.flatMap((s) => s.props || []),
    ...((opts.autoExtractProps === true || opts.manifest) ? data.shots.flatMap((s) => extractPropsFromText(s.action)) : []),
  ]);
  const explicitRefCount = opts.refCount !== undefined && Number.isFinite(Number(opts.refCount))
    ? Number(opts.refCount)
    : (block.refCount !== undefined && Number.isFinite(Number(block.refCount))
      ? Number(block.refCount)
      : (Array.isArray(opts.referenceImages) ? opts.referenceImages.length
        : (Array.isArray(block.referenceImages) ? block.referenceImages.length
          : (Array.isArray(opts.refSlots) ? opts.refSlots.length
            : (Array.isArray(block.refSlots) ? block.refSlots.length : null)))));
  const refCount = explicitRefCount !== null
    ? explicitRefCount
    : (headerChars.length + (scenesUsed.length > 0 ? 1 : 0) + shotProps.length);
  const firstShot = data.shots[0] || {};
  const firstCam = firstShot.camera || '';
  const lastCam = data.shots[data.shots.length - 1]?.camera || firstCam;
  const endCam = cleanStr(opts.endFrameCamera || block.endFrameCamera || block.tailFrameCamera || firstShot.endFrameCamera || lastCam);
  const manualMovement = cleanStr(opts.movement || block.movement || firstShot.movement || '');
  const inferredVidPhoto = inferPhotographyParams({
    ...firstShot,
    movement: manualMovement,
    atmosphere: firstShot.atmosphere || block.atmosphere || '',
    scene: primaryScene,
  });
  const movement = manualMovement || inferredVidPhoto.movement || '';
  const evolution = cleanStr(opts.cameraEvolution || block.cameraEvolution || firstShot.cameraEvolution || '');
  const isGridSheet = isGridSheetContext({
    isGridSheet: opts.isGridSheet ?? block.isGridSheet,
    sheetType: opts.sheetType ?? block.sheetType,
    camera: firstCam,
  });
  const era = cleanStr(opts.era || block.era || '')
    || detectEraFromText([primaryScene, ...data.shots.map((s) => s.action)].filter(Boolean).join(' '));
  lines.push(...getPromptContractLines('video', {
    startCamera: firstCam,
    endCamera: endCam,
    evolution,
    movement,
    isStatic: opts.isStatic,
    propLocks: shotProps,
    propCount: shotProps.length,
    propNames: shotProps.map((p) => p.name),
    refCount,
    isGridSheet,
    era,
    contextText: [primaryScene, ...data.shots.map((s) => s.action)].filter(Boolean).join(' '),
  }));

  const rawVideoPrompt = lines.join('\n');
  const knownCharacters = collectKnownCharacterNames(opts);
  const listedCharacters = headerChars.map((c) => cleanStr(c).replace(/^@+/, '')).filter(Boolean);
  const videoSanitize = sanitizeFramePrompt(rawVideoPrompt, {
    era,
    contextText: [primaryScene, ...data.shots.map((s) => s.action)].filter(Boolean).join(' '),
    stripModernProps: opts.stripModernProps,
    knownCharacters: opts.disableUnlistedStrip ? [] : knownCharacters,
    listedCharacters: opts.disableUnlistedStrip ? undefined : listedCharacters,
    stripSceneAppearance: opts.stripSceneAppearance,
  });
  return { video_prompt: videoSanitize.text, sanitizeReport: videoSanitize };
}

export function buildVideoPrompt(block = {}, built = null, opts = {}) {
  return buildVideoPromptWithSanitize(block, built, opts).video_prompt;
}

/**
 * End-to-end generator producing dual prompts + full structured validation summary.
 */
export function generateHuobaoDualPrompts(block = {}, opts = {}) {
  const built = buildTimedSegments(block, opts);
  const blockValidation = validateStoryboardBlock(block, built, opts);

  const shotDurationResults = built.shots.map((sh) => ({
    shotIndex: sh.shotIndex,
    shotId: sh.shotId,
    durationSec: sh.durationSec,
    ...validateShotDuration(sh.durationSec, sh.dialogue, opts),
  }));

  const lockResult = buildImagePromptWithLocks(block, opts);
  const image_prompt = lockResult.image_prompt;
  const videoRes = buildVideoPromptWithSanitize(block, built, opts);
  const video_prompt = videoRes.video_prompt;
  const videoSanitizeReport = videoRes.sanitizeReport;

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

  const allVideoProps = mergePropRecords([
    ...(Array.isArray(opts.propLocks) ? opts.propLocks : []),
    ...(Array.isArray(opts.props) ? opts.props : []),
    ...(Array.isArray(block.props) ? block.props : []),
    ...built.shots.flatMap((s) => s.props || []),
    ...((opts.autoExtractProps === true || opts.manifest) ? built.shots.flatMap((s) => extractPropsFromText(s.action)) : []),
  ]);
  const headerCharsForGate = uniqueStrings(
    built.shots.flatMap((s) => s.characters).concat((block.characters || [])
      .map((c) => normalizeAtRef(typeof c === 'string' ? c : (c?.name || ''))))
  );
  const explicitRefCount = opts.refCount !== undefined && Number.isFinite(Number(opts.refCount))
    ? Number(opts.refCount)
    : (block.refCount !== undefined && Number.isFinite(Number(block.refCount))
      ? Number(block.refCount)
      : (Array.isArray(opts.referenceImages) ? opts.referenceImages.length
        : (Array.isArray(block.referenceImages) ? block.referenceImages.length
          : (Array.isArray(opts.refSlots) ? opts.refSlots.length
            : (Array.isArray(block.refSlots) ? block.refSlots.length : null)))));
  const imgPropCount = (lockResult.propLocks || []).length;
  const imgRefCount = explicitRefCount !== null
    ? explicitRefCount
    : ((lockResult.characterLocks || []).length + (lockResult.sceneLock ? 1 : 0) + imgPropCount);
  const vidRefCount = explicitRefCount !== null
    ? explicitRefCount
    : (headerCharsForGate.length + (blockValidation.scenesUsed.length > 0 ? 1 : 0) + allVideoProps.length);
  const firstShot = built.shots[0] || {};
  const firstCam = firstShot.camera || '';
  const lastCam = built.shots[built.shots.length - 1]?.camera || firstCam;
  const endCam = cleanStr(opts.endFrameCamera || block.endFrameCamera || block.tailFrameCamera || firstShot.endFrameCamera || lastCam);
  const manualMovement = cleanStr(opts.movement || block.movement || firstShot.movement || '');
  const effectiveMovement = manualMovement || lockResult.photographyParams?.movement || '';
  const isGridSheet = isGridSheetContext({
    isGridSheet: opts.isGridSheet ?? block.isGridSheet,
    sheetType: opts.sheetType ?? block.sheetType,
    camera: firstCam,
    composition: firstShot.composition || '',
    prompt: firstShot.image_prompt || '',
  });
  const era = cleanStr(opts.era || block.era || '')
    || detectEraFromText([blockValidation.scenesUsed[0] || '', ...built.shots.map((s) => s.action)].filter(Boolean).join(' '));

  const imageContractValidation = validatePromptContracts(image_prompt, {
    kind: 'image',
    propCount: imgPropCount,
    refCount: imgRefCount,
    isGridSheet,
    era,
    checkModernProps: opts.checkModernProps,
  });
  const videoContractValidation = validatePromptContracts(video_prompt, {
    kind: 'video',
    propCount: allVideoProps.length,
    refCount: vidRefCount,
    isGridSheet,
    startCamera: firstCam,
    endCamera: endCam,
    evolution: cleanStr(opts.cameraEvolution || block.cameraEvolution || firstShot.cameraEvolution || ''),
    movement: effectiveMovement,
    isStatic: opts.isStatic,
    era,
    checkModernProps: opts.checkModernProps,
  });
  const contractWarnings = [
    ...imageContractValidation.warnings.map((w) => ({ ...w, target: 'image_prompt' })),
    ...videoContractValidation.warnings.map((w) => ({ ...w, target: 'video_prompt' })),
  ];
  if (contractWarnings.length > 0) {
    compliance.warnings.push(...contractWarnings);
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
    || Boolean(opts.manifest)
    || Array.isArray(opts.props)
  );
  const lockWarnings = emitLockWarnings
    ? lockResult.warnings
    : (lockResult.sanitizeReport?.warnings || []);
  const allWarnings = [
    ...blockValidation.warnings,
    ...shotDurationResults.flatMap((r) => r.warnings.map((w) => ({ ...w, shotId: r.shotId, shotIndex: r.shotIndex }))),
    ...compliance.warnings,
    ...lockWarnings,
  ];

  const headerChars = uniqueStrings(
    built.shots.flatMap((s) => s.characters).concat((block.characters || [])
      .map((c) => normalizeAtRef(typeof c === 'string' ? c : (c?.name || ''))))
  );
  const sensitiveGate = evaluateSensitiveGate(complianceText, opts);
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
    photographyParams: lockResult.photographyParams,
    sanitizeReport: lockResult.sanitizeReport,
    videoSanitizeReport,
    contractValidation: {
      ok: contractWarnings.length === 0,
      image: imageContractValidation,
      video: videoContractValidation,
      warnings: contractWarnings,
    },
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
    sensitiveGate,
    errors: allErrors,
    warnings: allWarnings,
  };
}

/**
 * One-stop manifest -> locked prompts. Assets in manifest.characters /
 * scenes / props (lock/age/wardrobe[]/lighting/timeOfDay) feed the locks
 * directly; props are auto-extracted from shot actions and merged into a
 * single registry so the same prop locks identically across shots.
 * opts: { engine='flow', shots, segments, board, autoExtractProps=true,
 *         includeSceneProps=false, strictPropFields=false }
 */
export function buildShotPromptsFromManifest(manifest = {}, opts = {}) {
  const engine = cleanStr(opts.engine || 'flow').toLowerCase();
  const rawShots = opts.shots || manifest.shots || opts.board?.shots || [];
  const rawSegments = opts.segments || manifest.segments || opts.board?.segments || null;
  const autoExtract = opts.autoExtractProps !== false;

  const explicitProps = [...(manifest.props || []), ...(opts.props || [])];
  const extracted = autoExtract
    ? rawShots.flatMap((sh) => extractPropsFromText(cleanStr(sh.action || '')))
    : [];
  const sceneExtracted = (autoExtract && opts.includeSceneProps)
    ? (manifest.scenes || []).flatMap((sc) => extractPropsFromText(cleanStr(sc.lock || '')))
    : [];
  // Scene-lock text also completes fields of action-mentioned props
  // (空房间 lock 铁制大碗 -> 铁碗 material/size) without attaching scene-only props.
  const sceneFieldFill = autoExtract
    ? (manifest.scenes || []).flatMap((sc) => extractPropsFromText(cleanStr(sc.lock || '')))
    : [];
  const propCards = mergePropRecords([...explicitProps, ...extracted, ...sceneFieldFill, ...sceneExtracted])
    .filter((pr) => explicitProps.some((e) => cleanStr(e.name) === pr.name)
      || extracted.some((e) => e.name === pr.name)
      || sceneExtracted.some((e) => e.name === pr.name));
  const propByName = new Map(propCards.map((pr) => [pr.name, pr]));

  const shotResults = rawShots.map((raw, idx) => {
    const norm = normalizeShotFields(raw, idx);
    const mentionedProps = mergePropRecords([
      ...norm.props,
      ...(autoExtract ? extractPropsFromText(norm.action) : []),
    ]).map((pr) => propByName.get(pr.name) || pr);
    const lockResult = buildImagePromptWithLocks(raw, {
      ...opts,
      engine,
      manifest,
      props: mentionedProps,
      forceRebuild: opts.forceRebuild !== false,
    });
    const sensitiveGate = evaluateSensitiveGate(lockResult.image_prompt, opts);
    return {
      shotId: norm.shotId,
      scene: norm.scene,
      sceneLocation: norm.sceneLocation,
      timeOfDay: norm.timeOfDay,
      characters: norm.characters,
      extras: norm.extras,
      crowdMode: norm.crowdMode,
      props: mentionedProps.map((pr) => pr.name),
      action: norm.action,
      stateIn: norm.stateIn, stateOut: norm.stateOut, gaze: norm.gaze,
      lighting: norm.lighting, sound: norm.sound, dialogueStress: norm.dialogueStress,
      actionPhases: norm.actionPhases,
      dialogue: norm.dialogue,
      durationSec: norm.durationSec,
      segmentId: norm.segmentId,
      image_prompt: lockResult.image_prompt,
      characterLocks: lockResult.characterLocks,
      sceneLock: lockResult.sceneLock,
      propLocks: lockResult.propLocks,
      lockHash: lockResult.lockHash,
      warnings: lockResult.warnings,
      validation: lockResult.validation,
      sensitiveGate,
    };
  });

  const segmentDefs = rawSegments && rawSegments.length > 0
    ? rawSegments.map((seg) => ({
      segmentId: cleanStr(seg.segmentId || seg.id),
      segmentType: cleanStr(seg.segmentType || ''),
      allowShort: seg.allowShort === true,
      shots: Array.isArray(seg.shots) && seg.shots.length > 0
        ? seg.shots
        : rawShots.filter((sh) => cleanStr(sh.segmentId) === cleanStr(seg.segmentId || seg.id)),
    }))
    : [{ segmentId: 'SEG01', segmentType: '', allowShort: false, shots: rawShots }];

  const segmentResults = segmentDefs.filter((seg) => seg.shots.length > 0).map((seg) => {
    const segProps = mergePropRecords(seg.shots.flatMap((sh) => {
      const norm = normalizeShotFields(sh, 0);
      return [...norm.props, ...(autoExtract ? extractPropsFromText(norm.action) : [])];
    })).map((pr) => propByName.get(pr.name) || pr);
    const first = normalizeShotFields(seg.shots[0], 0);
    const dual = generateHuobaoDualPrompts({
      scene: first.scene,
      characters: [...new Set(seg.shots.flatMap((sh) => normalizeShotFields(sh, 0).characters))],
      shots: seg.shots,
      segmentType: seg.segmentType,
      allowShort: seg.allowShort,
      engine,
    }, { ...opts, engine, manifest, props: segProps, forceRebuild: true });
    return {
      segmentId: seg.segmentId,
      segmentType: seg.segmentType,
      durationSec: dual.meta.totalDurationSec,
      timelineDurationSec: dual.meta.timelineDurationSec,
      shotIds: seg.shots.map((sh, i) => normalizeShotFields(sh, i).shotId),
      image_prompt: dual.image_prompt,
      video_prompt: dual.video_prompt,
      validation: dual.blockValidation,
      sensitiveGate: dual.sensitiveGate,
      ok: dual.ok,
      errors: dual.errors,
      warnings: dual.warnings,
    };
  });

  const crossShotConsistency = checkCrossShotLockConsistency(shotResults);
  const warnings = [
    ...shotResults.flatMap((sh) => sh.warnings.map((w) => ({ ...w, shotId: sh.shotId }))),
    ...segmentResults.flatMap((seg) => seg.warnings.map((w) => ({ ...w, segmentId: seg.segmentId }))),
  ];
  return {
    engine,
    propCards,
    shots: shotResults,
    segments: segmentResults,
    crossShotConsistency,
    warnings,
    stats: {
      shotCount: shotResults.length,
      segmentCount: segmentResults.length,
      propCount: propCards.length,
      pendingPropFields: propCards.reduce(
        (a, pr) => a + ['material', 'color', 'size'].filter((f) => !cleanStr(pr[f])).length, 0),
      sensitiveWarnings: shotResults.reduce((a, sh) => a + sh.sensitiveGate.warningCount, 0),
      sensitiveBlocked: shotResults.some((sh) => sh.sensitiveGate.blocked),
    },
  };
}
