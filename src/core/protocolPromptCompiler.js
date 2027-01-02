/**
 * ReelNode - protocolPromptCompiler.js
 * Compiles protocol-neutral cuts to MiniMax H3 (3-key / 6-key), Seedance (13-block),
 * and Flow prompts.
 * Rules:
 * - Boundary-aware Chinese character-name replacement using Chinese labels (角色A/角色B)
 *   or <Subject N> tags (never hardcoded English "the character").
 * - Seedance: ordered 13-block layout, diagonal FOV lock, camera non-inheritance line,
 *   positive lock checklist separated from conditional negative block.
 * - MiniMax H3: strict 3-key or 6-key layout, <d> lip-lock closing beat, fixed English
 *   vocabulary for task type / retention / camera movement.
 */
import { buildSingleTakeGuard } from './continuityGuards.js';

function clean(v) { return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim(); }
function escapeRegExp(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function namesOf(cut, opts) {
  const list = [...(opts?.characterNames || []), ...(cut?.characters || []).map((c) => (typeof c === 'string' ? c : c?.name))]
    .map(clean)
    .filter(Boolean);
  return [...new Set(list)];
}

const NAME_LEFT_BOUNDARY_RE = /^$|[\s,，。；;！!？?：:、（）()「」『』“”"'@与和及跟由让被向朝对把给将替为从找见看望陪拉扶拦追随等着过]/;
const NAME_RIGHT_BOUNDARY_RE = /^$|[\s,，。；;！!？?：:、（）()「」『』“”"'的在正已刚将把被向朝对与和及跟也又还只就都却仍并从于到去来坐站立蹲跪跑走停转伸抬低皱眨张闭微轻猛突忽缓制冷沉淡默笑说道问答喊叫推拉拿握抱盯看望转身点头摇头嘴手眼脸眉身旁身后身边面前手里手中手上心中离退进出起落回开关]/;
const ALPHA_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export const SEEDANCE_BLOCK_ORDER = Object.freeze([
  Object.freeze({ index: 1, key: 'scene_bg', label: '场景背景', optional: false }),
  Object.freeze({ index: 2, key: 'active_refs', label: '激活参考', optional: true }),
  Object.freeze({ index: 3, key: 'shoot_mode', label: '拍摄模式', optional: false }),
  Object.freeze({ index: 4, key: 'spatial_geo', label: '空间地理', optional: true }),
  Object.freeze({ index: 5, key: 'opening_state', label: '开场状态', optional: false }),
  Object.freeze({ index: 6, key: 'optics', label: '光学镜头', optional: true }),
  Object.freeze({ index: 7, key: 'style', label: '风格', optional: true }),
  Object.freeze({ index: 8, key: 'camera_move', label: '运镜', optional: false }),
  Object.freeze({ index: 9, key: 'action_timeline', label: '动作时间轴', optional: false }),
  Object.freeze({ index: 10, key: 'lighting', label: '光照', optional: false }),
  Object.freeze({ index: 11, key: 'physics', label: '物理', optional: true }),
  Object.freeze({ index: 12, key: 'audio', label: '音频', optional: false }),
  Object.freeze({ index: 13, key: 'positive_locks', label: '正向锁定', optional: false }),
]);

export const SEEDANCE_CAMERA_NON_INHERIT_LINE = '机位角度不继承——场景参考仅提供环境与空间结构，机位与构图由提示词独立指定。';
export const SEEDANCE_REF_SCOPE_LINE = '图片与视频参考仅约束主体身份与外观结构，不接管构图、裁切与机位角度。';

export const H3_TASK_TYPES = Object.freeze([
  'keyframe completion',
  'reference generation',
  'video editing',
  'video continuation',
  'audio reuse',
  'audio reference',
]);

export const H3_RETENTION_TERMS = Object.freeze({
  visual: Object.freeze(['fully_preserved', 'partially_preserved', 'attribute_transfer', 'weak_reference']),
  audio: Object.freeze(['fully_copy', 'partially_copy', 'reference', 'weak_reference']),
});

export const H3_CAMERA_MOVEMENTS = Object.freeze({
  zoom_in: 'Zoom In',
  zoom_out: 'Zoom Out',
  push_in: 'Push In',
  push: 'Push In',
  pull_out: 'Pull Out',
  pull: 'Pull Out',
  truck_left: 'Truck Left',
  truck_right: 'Truck Right',
  pedestal_up: 'Pedestal Up',
  pedestal_down: 'Pedestal Down',
  pan_left: 'Pan Left',
  pan_right: 'Pan Right',
  tilt_up: 'Tilt Up',
  tilt_down: 'Tilt Down',
  arc: 'Arc Shot',
  orbit: 'Arc Shot',
  tracking: 'Tracking Shot',
  track: 'Tracking Shot',
  follow: 'Tracking Shot',
  pov: 'POV',
  roll_cw: 'Roll Clockwise',
  roll_ccw: 'Roll Counterclockwise',
  shake_slight: 'Shake Slightly',
  shake_strong: 'Shake Strongly',
  static: 'Static Shot',
  fixed: 'Static Shot',
});

const H3_CAMERA_ZH_ALIASES = Object.freeze([
  ['推镜头', 'Push In'], ['缓推', 'Push In'], ['推近', 'Push In'],
  ['拉镜头', 'Pull Out'], ['拉远', 'Pull Out'],
  ['左横移', 'Truck Left'], ['右横移', 'Truck Right'],
  ['升镜头', 'Pedestal Up'], ['降镜头', 'Pedestal Down'],
  ['左摇', 'Pan Left'], ['右摇', 'Pan Right'],
  ['上摇', 'Tilt Up'], ['下摇', 'Tilt Down'],
  ['环绕', 'Arc Shot'], ['跟拍', 'Tracking Shot'], ['跟随', 'Tracking Shot'],
  ['主观', 'POV'], ['轻抖', 'Shake Slightly'], ['剧烈抖动', 'Shake Strongly'],
  ['固定', 'Static Shot'], ['静止', 'Static Shot'],
  ['变焦拉近', 'Zoom In'], ['变焦拉远', 'Zoom Out'],
]);

const H3_VALID_CAMERA_SET = new Set(Object.values(H3_CAMERA_MOVEMENTS));

export function mapH3CameraMovement(raw = '') {
  const s = clean(raw);
  if (!s) return 'Static Shot';
  if (H3_VALID_CAMERA_SET.has(s)) return s;
  const key = s.toLowerCase().replace(/[\s-]+/g, '_');
  if (H3_CAMERA_MOVEMENTS[key]) return H3_CAMERA_MOVEMENTS[key];
  for (const [zh, term] of H3_CAMERA_ZH_ALIASES) {
    if (s.includes(zh)) return term;
  }
  const lower = s.toLowerCase();
  for (const [k, term] of Object.entries(H3_CAMERA_MOVEMENTS)) {
    if (lower.includes(k.replace(/_/g, ' ')) || lower.includes(k)) return term;
  }
  return 'Static Shot';
}

export function mapH3RetentionTerm(raw = '', kind = 'visual') {
  const allowed = kind === 'audio' ? H3_RETENTION_TERMS.audio : H3_RETENTION_TERMS.visual;
  const s = clean(raw).toLowerCase().replace(/[\s-]+/g, '_');
  if (allowed.includes(s)) return s;
  return kind === 'audio' ? 'reference' : 'fully_preserved';
}

function getPlaceholderForIndex(index, mode = 'zh') {
  if (mode === 'subject') return `<Subject ${index + 1}>`;
  const letter = ALPHA_LETTERS[index] || String(index + 1);
  return `角色${letter}`;
}

function replaceNameWithBoundary(text, name, placeholder) {
  if (!name) return text;
  const isSingleChar = Array.from(name).length < 2;
  const escaped = escapeRegExp(name);
  let out = text.replace(new RegExp(`@${escaped}(?![A-Za-z0-9_])`, 'g'), placeholder);
  const re = new RegExp(escaped, 'g');
  let result = '';
  let lastIndex = 0;
  let m;
  while ((m = re.exec(out)) !== null) {
    const idx = m.index;
    const prev = idx > 0 ? out[idx - 1] : '';
    const nextIdx = idx + name.length;
    const next = nextIdx < out.length ? out[nextIdx] : '';
    const bounded = NAME_LEFT_BOUNDARY_RE.test(prev) && NAME_RIGHT_BOUNDARY_RE.test(next);
    // Single-char names require strict boundary; multi-char names also guard against word-internal embedding
    const shouldReplace = isSingleChar ? bounded : bounded || (!/[\u4e00-\u9fff]/.test(prev) && !/[\u4e00-\u9fff]/.test(next));
    result += out.slice(lastIndex, idx) + (shouldReplace ? placeholder : m[0]);
    lastIndex = nextIdx;
    if (m.index === re.lastIndex) re.lastIndex += 1;
  }
  result += out.slice(lastIndex);
  return result;
}

export function stripCharacterNames(text = '', names = [], opts = {}) {
  let out = clean(text);
  const mode = clean(opts?.mode || opts?.placeholderMode || 'zh').toLowerCase();
  const uniqueNames = [...new Set((Array.isArray(names) ? names : []).map(clean).filter(Boolean))];
  const placeholderMap = new Map();
  uniqueNames.forEach((n, idx) => {
    const custom = opts?.placeholders && opts.placeholders[n];
    placeholderMap.set(n, clean(custom) || getPlaceholderForIndex(idx, mode));
  });
  const sortedNames = [...uniqueNames].sort((a, b) => Array.from(b).length - Array.from(a).length);
  for (const n of sortedNames) {
    out = replaceNameWithBoundary(out, n, placeholderMap.get(n));
  }
  const mentionFallback = clean(opts?.mentionPlaceholder) || (mode === 'subject' ? '<Subject 1>' : '角色');
  return out.replace(/@[^\s，。；、：:！？（）()]+/g, mentionFallback);
}

function hasBoundedNameOccurrence(text, name) {
  if (!name || !text.includes(name)) return false;
  const isSingleChar = Array.from(name).length < 2;
  const re = new RegExp(escapeRegExp(name), 'g');
  let m;
  while ((m = re.exec(text)) !== null) {
    const prev = m.index > 0 ? text[m.index - 1] : '';
    const nextIdx = m.index + name.length;
    const next = nextIdx < text.length ? text[nextIdx] : '';
    if (NAME_LEFT_BOUNDARY_RE.test(prev) && NAME_RIGHT_BOUNDARY_RE.test(next)) return true;
    if (!isSingleChar && (!/[\u4e00-\u9fff]/.test(prev) || !/[\u4e00-\u9fff]/.test(next))) return true;
    if (m.index === re.lastIndex) re.lastIndex += 1;
  }
  return false;
}

export function validateVideoBodyNoNames(text = '', names = []) {
  const outside = clean(text)
    .replace(/<d>[\s\S]*?<\/d>/g, '')
    .replace(/\{[^}]*\}/g, '');
  const hits = [...new Set((Array.isArray(names) ? names : []).map(clean).filter(Boolean))]
    .filter((n) => hasBoundedNameOccurrence(outside, n));
  return { ok: hits.length === 0, hits };
}

export function compileH3Ref2VA(cut = {}, opts = {}) {
  const names = namesOf(cut, opts);
  const dialogue = clean(cut.dialogue);
  const refs = Array.isArray(opts.referenceImages) ? opts.referenceImages : [];
  if (refs.length > 9) throw new Error(`H3 Ref2VA reference images ${refs.length} exceeds cap 9`);
  const refVideos = Array.isArray(opts.referenceVideos) ? opts.referenceVideos : [];
  const refAudio = Array.isArray(opts.referenceAudio) ? opts.referenceAudio : [];

  const cameraMovement = mapH3CameraMovement(opts.cameraMovement || cut.movement || cut.camera || '');
  const rawTaskType = clean(opts.taskType || (refs.length > 0 || refVideos.length > 0 ? 'reference generation' : 'keyframe completion')).toLowerCase();
  const taskType = H3_TASK_TYPES.includes(rawTaskType) ? rawTaskType : 'reference generation';
  const visualRetention = mapH3RetentionTerm(opts.visualRetention || 'fully_preserved', 'visual');
  const audioRetention = mapH3RetentionTerm(opts.audioRetention || 'reference', 'audio');

  const body = stripCharacterNames(cut.action || cut.visual || '', names, { mode: 'subject' });
  const closingAction = clean(opts.closingAction || cut.closingAction || '微微收眼停顿');
  const cleanDlg = dialogue.replace(/^[^：:]+[：:]/, '').replace(/[“”「」]/g, '').trim();
  const dlgLang = clean(opts.dialogueLanguage || 'Chinese');
  const closedLipsPhrase = cleanDlg
    ? `${closingAction}，嘴唇闭合`
    : '无台词，嘴唇全程闭合';
  const speakerTag = '(S1)';
  const dlgSegment = cleanDlg
    ? ` ${speakerTag}: <d>[${dlgLang}] ${cleanDlg}</d> ${closedLipsPhrase}。${names.length >= 2 ? ' 其余出镜角色嘴唇闭合。' : ''}`
    : ` ${closedLipsPhrase}。`;
  const twin = (cut.characters?.length || names.length) >= 2
    ? ' No identical twins: every person must differ in face, outfit and accessories.'
    : '';
  const soundscape = clean(cut.sfx) || 'Natural ambient sound.';
  const bgm = clean(cut.bgm) || 'N/A';

  const forceThreeKey = opts.schemaKeys === 3 || (opts.autoKeyMode === true && refs.length === 0 && refVideos.length === 0 && refAudio.length === 0 && opts.schemaKeys !== 6);
  const keyMode = forceThreeKey ? '3-key' : '6-key';

  let prompt;
  let keys;
  if (forceThreeKey) {
    keys = ['integrated_multimodal_description', 'overall_soundscape', 'non_diegetic_music'];
    prompt = [
      `integrated_multimodal_description: [Shot 1] ${cameraMovement}. ${body}${dlgSegment}${twin} No subtitles, no on-screen text.`,
      `overall_soundscape: ${soundscape}`,
      `non_diegetic_music: ${bgm}`,
    ].join('\n');
  } else {
    keys = ['subject_definitions', 'summary', 'retention_analysis', 'detailed_description', 'overall_soundscape', 'non_diegetic_music'];
    const subjects = names.length
      ? names.map((_, i) => `<Subject ${i + 1}> generic identity reference from <Picture ${i + 1}>, appears in [Shot 1]`).join('\n')
      : '<Subject 1> generic identity reference, appears in [Shot 1]';
    const retentionLines = [`${visualRetention}: identity, outfit, scene anchors.`];
    if (refAudio.length > 0) retentionLines.push(`<Audio 1> ${audioRetention}: speaker timbre.`);
    prompt = [
      'subject_definitions:', subjects,
      'summary:', `[${taskType}] A single continuous shot.`,
      'retention_analysis:', retentionLines.join(' '),
      'detailed_description:', `[Shot 1] ${cameraMovement}. ${body}${dlgSegment}${twin} No subtitles, no on-screen text.`,
      'overall_soundscape:', soundscape,
      'non_diegetic_music:', bgm,
    ].join('\n');
  }

  return {
    protocol: 'h3-ref2va',
    keyMode,
    keys,
    taskType,
    cameraMovement,
    retention: { visual: visualRetention, ...(refAudio.length > 0 ? { audio: audioRetention } : {}) },
    lipLock: {
      hasDialogue: Boolean(cleanDlg),
      speakerTag: cleanDlg ? speakerTag : null,
      closingAction: cleanDlg ? closingAction : null,
      closedLipsPhrase,
    },
    prompt,
    validation: validateVideoBodyNoNames(prompt, names),
  };
}

function inferDiagonalFovDeg(cut = {}, opts = {}) {
  const explicit = Number(opts.fovDeg ?? cut.fovDeg);
  if (Number.isFinite(explicit) && explicit >= 10 && explicit <= 120) return Math.round(explicit);
  const scaleText = `${clean(cut.shotSize)} ${clean(cut.camera)} ${clean(opts.shotSize)}`;
  if (/特写|近景|长焦|close/i.test(scaleText)) return 29;
  if (/全景|远景|广角|wide/i.test(scaleText)) return 63;
  return 47;
}

export function compileSeedance(cut = {}, opts = {}) {
  const names = namesOf(cut, opts);
  const body = stripCharacterNames(cut.action || cut.visual || '', names, { mode: 'zh' })
    .replace(/\d+\s*[-~]\s*\d+\s*秒/g, '')
    .replace(/【镜头\d+】/g, '')
    .replace(/@[^\s，。；、：:！？（）()]+/g, '角色')
    .replace(/[{}<>]/g, '');
  const dialogue = clean(cut.dialogue).replace(/^[^：:]+[：:]/, '').replace(/[“”「」]/g, '').trim();
  const sfx = clean(cut.sfx) || '环境同期声';
  const bgm = clean(cut.bgm) || '无配乐';
  const durationSec = Math.max(1, Math.round(Number(opts.durationSec ?? cut.durationSec ?? 5) || 5));
  const refs = Array.isArray(opts.referenceImages) ? opts.referenceImages : [];
  const hasSceneRef = Boolean(opts.hasSceneRef || clean(cut.scene));
  const fovDeg = inferDiagonalFovDeg(cut, opts);
  const fovLockLine = `镜头锁：约 ${fovDeg}° 对角视角`;
  const fovCheckLine = `镜头检查：${fovDeg}° 保持，无漂移`;
  const multiChar = (cut.characters?.length || names.length) >= 2;

  const refSummaryItems = refs.map((_, idx) => `{{ref ${idx + 1}}}`);
  const activeRefsContent = refSummaryItems.length > 0
    ? `本段共 ${refSummaryItems.length} 个参考：${refSummaryItems.join('、')}。${SEEDANCE_REF_SCOPE_LINE} ${SEEDANCE_CAMERA_NON_INHERIT_LINE}`
    : (hasSceneRef ? SEEDANCE_CAMERA_NON_INHERIT_LINE : '');

  const positiveLocks = [
    multiChar ? '同框角色外形、着装、配饰彼此明确区分' : '画面主体身份与服装保持一致',
    '保持无字幕无水印',
    '机位与视角锁保持稳定不继承场景参考图角度',
  ];
  if (dialogue && multiChar) {
    positiveLocks.push('说话角色开口时其余角色嘴唇闭合');
  }
  if (Array.isArray(opts.positiveLocks)) {
    for (const item of opts.positiveLocks) {
      const s = clean(item);
      if (s && !positiveLocks.includes(s)) positiveLocks.push(s);
    }
  }

  const repeatSymptomCount = Number(opts.repeatSymptomCount || 0);
  const repeatedSymptoms = Array.isArray(opts.repeatedSymptoms) ? opts.repeatedSymptoms.map(clean).filter(Boolean) : [];
  const negativeBlock = repeatSymptomCount >= 3 && repeatedSymptoms.length > 0
    ? `【负向】${repeatedSymptoms.join(' · ')}`
    : null;

  const blockValues = {
    scene_bg: clean(cut.sceneBg || cut.scene || body.slice(0, 60)) || '单一连续场次画面交付',
    active_refs: activeRefsContent,
    shoot_mode: `1 镜。总时长约 ${durationSec} 秒。`,
    spatial_geo: clean(cut.spatialGeo || cut.scene || ''),
    opening_state: `主体已就位：${body || '画面主体保持开场站位'}`,
    optics: `${fovLockLine}。${fovCheckLine}。`,
    style: clean(cut.style || ''),
    camera_move: clean(cut.movement || cut.camera || '机位固定'),
    action_timeline: `${body || '动作连贯展开'}${dialogue ? ` {${dialogue}}` : ''}`,
    lighting: clean(cut.lighting || '单一动机主光，明暗层次清晰，允许合理暗部'),
    physics: clean(cut.physics || ''),
    audio: `底噪与现场声：${sfx}。音乐：${bgm}。`,
    positive_locks: positiveLocks.join(' · '),
  };

  const blocks = SEEDANCE_BLOCK_ORDER
    .map((def) => ({ index: def.index, key: def.key, label: def.label, content: blockValues[def.key] || '' }))
    .filter((b) => Boolean(b.content));

  const promptParts = blocks.map((b) => `【${b.label}】${b.content}`);
  if (negativeBlock) promptParts.push(negativeBlock);
  const prompt = promptParts.join('\n');

  return {
    protocol: 'seedance',
    prompt,
    blocks,
    blockOrder: SEEDANCE_BLOCK_ORDER.map((b) => b.key),
    diagonalFovLock: { fovDeg, lockLine: fovLockLine, checkLine: fovCheckLine },
    cameraNonInheritLine: SEEDANCE_CAMERA_NON_INHERIT_LINE,
    positiveLocks,
    negativeBlock,
    validation: validateVideoBodyNoNames(prompt, names),
  };
}

const SHEET_OR_STORYBOARD_MODES = new Set(['sheet', 'sketch', 'storyboard']);

function resolveFlowMode(cut = {}, opts = {}) {
  const segMode = clean(cut?.storyboardMode).toLowerCase();
  const optMode = clean(opts?.storyboardMode).toLowerCase();
  const projMode = clean(cut?.projectStoryboardMode || opts?.projectStoryboardMode).toLowerCase();
  const resolvedStoryboardMode = segMode || optMode || projMode;
  if (SHEET_OR_STORYBOARD_MODES.has(resolvedStoryboardMode)) return resolvedStoryboardMode;
  const cutMode = clean(cut?.mode).toLowerCase();
  if (SHEET_OR_STORYBOARD_MODES.has(cutMode)) return cutMode;
  const optGenericMode = clean(opts?.mode).toLowerCase();
  if (SHEET_OR_STORYBOARD_MODES.has(optGenericMode)) return optGenericMode;
  if (cut?.isGridSheet === true || opts?.isGridSheet === true || cut?.storyboardSheet || opts?.storyboardSheet) {
    return 'sheet';
  }
  return resolvedStoryboardMode;
}

export function compileFlow(cut = {}, opts = {}) {
  const dialogue = clean(cut.dialogue);
  const twin = (cut.characters?.length || 0) >= 2 ? ' 禁止双胞胎：同框人物外形着装必须不同。' : '';
  const singleTakeText = buildSingleTakeGuard({
    allowInternalCut: cut?.allowInternalCut,
    mode: resolveFlowMode(cut, opts),
    characters: namesOf(cut, opts),
  });
  const singleTake = singleTakeText ? ` ${singleTakeText}` : '';
  return {
    protocol: 'flow',
    prompt: `${clean(cut.action || cut.visual)}${dialogue ? ` 对白：${dialogue}` : ''} 无字幕无水印。${twin}${singleTake}`.trim(),
    validation: { ok: true, hits: [] },
  };
}

export function compileVideoPrompt(cut = {}, opts = {}) {
  const p = clean(opts.protocol || opts.targetEngine || 'flow').toLowerCase();
  if (p.includes('h3')) return compileH3Ref2VA(cut, opts);
  if (p.includes('seedance')) return compileSeedance(cut, opts);
  return compileFlow(cut, opts);
}

export function validateVoiceReferences(text = '', boundCharacters = []) {
  const bound = new Set(boundCharacters.map((c) => clean(typeof c === 'string' ? c : c?.name || c?.characterId)));
  const refs = [...clean(text).matchAll(/#([^\s#，。；、]+)/g)].map((m) => m[1]).filter((r) => !/^\d+$/.test(r));
  const missing = refs.filter((r) => !bound.has(r));
  return { ok: missing.length === 0, refs, missing };
}

export const FRAME_CONSTRAINT = 'No text, no watermark, no borders — a single clean full-bleed frame.';
/** Pure anti-split/collage negative prompt (layout only — zero NSFW/safety terms mixed in). */
export const ANTI_SPLIT_NEGATIVE_PROMPT = 'split panels, side-by-side layout, collage, diptych, triptych, grid layout, multiple panels, comparison view, composite image, two images in one frame';
