/**
* ReelNode - src/core/scriptMode.js
* Dual script/storyboard modes: laoli (default) + huobao (optional).
*
* huobao口径 aligned to huobao-drama workspace skills (read-only ref):
* - storyboard-breaker: 1 segment = 1 generation task, 8-15s holding
* 2-4 sub-shots (2-6s each), same scene, hard cuts inside;
* target = script chars / 500 chars-per-minute (clamped 300-390s
* per chapter here), segment count ~= target / 12s ±20%;
* segment duration >= dialogue chars / 4.5 + 2s.
* - video-prompt: first line header 出场人物：@角色；场景：@场景。
* then one line per 3s, slots in order:
* 时间范围 + 场景@引用 + 景别/运镜 + 角色@引用+主体动作·表情
* + 对白/旁白 + 氛围光线. @名字 must match the bound
* character/scene/prop name verbatim (exact match, no abbreviation),
* because dispatch replaces @名字 with the reference-image marker.
* - script-rewriter: 对话驱动，减少旁白 (qualitative only) and no
* dialogue-retention hard line — unlike laoli's 90% warn / 75% block
* and OS/VO narration quota. huobao mode therefore downgrades the
* retention gate to a hint and sets no narration hard gate.
*
* Shared with laoli: production gate, asset layer, voice strip.
*/

import {
  SCRIPT_MODES, SCRIPT_MODE_DEFAULT, normalizeScriptMode, resolveScriptMode,
  HUOBAO_EPISODE_MIN_SEC, HUOBAO_EPISODE_MAX_SEC, HUOBAO_SCRIPT_CHARS_PER_MINUTE,
  HUOBAO_SEGMENT_AVG_SEC, HUOBAO_SEGMENT_COUNT_TOLERANCE,
  HUOBAO_SUBSHOT_MIN_SEC, HUOBAO_SUBSHOT_MAX_SEC, countDialogueUnits,
} from './huobaoRules.js';

export {
  SCRIPT_MODES, SCRIPT_MODE_DEFAULT, normalizeScriptMode, resolveScriptMode,
  HUOBAO_EPISODE_MIN_SEC, HUOBAO_EPISODE_MAX_SEC, HUOBAO_SCRIPT_CHARS_PER_MINUTE,
  HUOBAO_SEGMENT_AVG_SEC, HUOBAO_SEGMENT_COUNT_TOLERANCE,
  HUOBAO_SUBSHOT_MIN_SEC, HUOBAO_SUBSHOT_MAX_SEC,
};

// One huobao video_prompt line = 3s, six slots (huobao video-prompt SKILL
// 段内结构; 声音/转场 ride in the last slot with 氛围光线).
export const HUOBAO_VIDEO_PROMPT_LINE_SEC = 3;
export const HUOBAO_VIDEO_PROMPT_SLOTS = Object.freeze([
    '时间范围', '场景@引用', '景别/运镜', '主体动作·表情', '对白/旁白', '声音/转场·氛围光线',
  ]);

function cleanStr(v) {
  return typeof v === 'string'? v.trim(): v == null? '': String(v).trim();
}

/**
* Script char count for the huobao target derivation: effective chars
* (CJK + weighted latin tokens, punctuation/space stripped) across all
* scene dialogue/action/description text, or a raw script string.
*/
export function countScriptChars(input) {
  if (typeof input === 'string') return countDialogueUnits(input).effectiveChars;
  const scenes = Array.isArray(input)? input: (Array.isArray(input?.scenes)? input.scenes: []);
  let total = 0;
  for (const sc of scenes) {
    if (!sc || typeof sc!== 'object') continue;
    const parts = [sc.action, sc.description, sc.visual, sc.dialogue, sc.narration];
    if (Array.isArray(sc.dialogues)) {
      for (const d of sc.dialogues) parts.push(typeof d === 'string'? d: (d?.text || d?.dialogue || d?.line));
    }
    if (Array.isArray(sc.actions)) parts.push(...sc.actions);
    if (Array.isArray(sc.flow)) {
      for (const f of sc.flow) parts.push(f?.action || f?.text || f?.dialogue || f?.line);
    }
    for (const p of parts) total += countDialogueUnits(cleanStr(p)).effectiveChars;
  }
  return Math.round(total * 1000) / 1000;
}

/**
* Narration quota metrics. laoli: OS <=1处/<=25字, VO <=1处/<=12字
* (warning here, never a new hard block); huobao: qualitative
* 减少旁白 only — metrics reported, no gate issue raised.
*/
export function countNarrationQuota(entries = []) {
  let osCount = 0; let osChars = 0; let voCount = 0; let voChars = 0;
  for (const e of entries) {
    if (!e || typeof e!== 'object') continue;
    const speaker = cleanStr(e.speaker || e.kind || e.type).toUpperCase();
    const text = cleanStr(e.text || e.dialogue || e.line || e.narration);
    if (!text) continue;
    const chars = countDialogueUnits(text).effectiveChars;
    if (speaker === 'OS' || speaker === '内心独白' || speaker === '独白') { osCount += 1; osChars += chars;}
    else if (speaker === 'VO' || speaker === '旁白' || speaker === '画外音' || speaker === 'NARRATION') { voCount += 1; voChars += chars;}
  }
  return {
    osCount, osChars, voCount, voChars,
    laoliExceeded: osCount > 1 || osChars > 25 || voCount > 1 || voChars > 12,
  };
}

// @名字 mentions. Excludes reference-image markers (@图片1 / @Image1)
// which are dispatch slots, not huobao name bindings.
const AT_MENTION_RE = /@([^\s，。；：、,.!?！？;:""「」『』（）()\[\]{}<>《》/\\|]+)/g;
export function extractAtMentions(text, knownNames = []) {
  // huobao writes @小明低头看手机 with no separator after the name, so the
  // longest bound-name prefix wins when bindings are known.
  const names = [...knownNames].filter(Boolean).sort((a, b) => b.length - a.length);
  const out = [];
  for (const m of String(text?? '').matchAll(AT_MENTION_RE)) {
  const token = m[1].trim();
  if (!token || /^(图片|Image|image)\d+$/.test(token)) continue;
  out.push(names.find((n) => token.startsWith(n)) || token);
}
return out;
}

function bindingList(list) {
  return (Array.isArray(list)? list: [])
  .filter((x) => x && typeof x === 'object')
  .map((x) => ({ id: cleanStr(x.id || x.characterId || x.sceneId || x.propId), name: cleanStr(x.name || x.label || x.title)}))
  .filter((x) => x.id || x.name);
}

/**
* ID binding + @名逐字匹配 consistency lock (huobao).
* bindings: { characters:[{id,name}], scenes:[{id,name}], props:[{id,name}]}
* texts: strings that may carry @名字 (prompt / video_prompt / description).
* boundIds: ids referenced by segment/shot characterIds/sceneId/propIds —
* an id with no binding entry is a mismatch too.
* Returns { ok, mismatches:[{kind, mention?, id?, message}]}.
*/
export function validateAtMentionBindings({ texts = [], bindings = {}, boundIds = []} = {}) {
  const chars = bindingList(bindings.characters);
  const scenes = bindingList(bindings.scenes);
  const props = bindingList(bindings.props);
  const names = new Set([...chars,...scenes,...props].map((b) => b.name).filter(Boolean));
  const ids = new Set([...chars,...scenes,...props].map((b) => b.id).filter(Boolean));
  const mismatches = [];
  const seenMention = new Set();
  for (const text of texts) {
    for (const mention of extractAtMentions(text, names)) {
      if (seenMention.has(mention)) continue;
      seenMention.add(mention);
      if (!names.has(mention)) {
        mismatches.push({
            kind: 'at_mention_unbound', mention,
            message: `@${mention} 与角色/场景/道具 ID 绑定的名字不逐字匹配（绑定名：${[...names].join('、') || '无'}）`,
          });
      }
    }
  }
  const seenId = new Set();
  for (const rawId of boundIds) {
    const id = cleanStr(rawId);
    if (!id || seenId.has(id)) continue;
    seenId.add(id);
    if (ids.size > 0 &&!ids.has(id)) {
      mismatches.push({
          kind: 'bound_id_unknown', id,
          message: `绑定的 ID「${id}」不在角色/场景/道具绑定列表中，@名一致性锁无法核对`,
        });
    }
  }
  return { ok: mismatches.length === 0, mismatches, boundNames: [...names]};
}

function shotCharacters(shot, charById) {
  const names = [];
  const ids = [
    ...(Array.isArray(shot?.characterIds)? shot.characterIds: []),
    ...(Array.isArray(shot?.characterRefs)? shot.characterRefs: []),
  ].map(cleanStr).filter(Boolean);
  for (const id of ids) {
    const bound = charById.get(id);
    if (bound?.name) names.push(bound.name);
  }
  if (names.length === 0 && Array.isArray(shot?.characters)) {
    for (const c of shot.characters) {
      const name = cleanStr(typeof c === 'object'? (c.name || c.label): c);
      if (name) names.push(name);
    }
  }
  return [...new Set(names)];
}

/**
* Compile one huobao segment into a video_prompt: header line + one
* 3s line per slot row. Each 【镜头N】 sub-shot maps to 1-2 consecutive
* 3s lines in order; dialogue lands on the sub-shot's first line.
* input: { shots, characters, scene|scenes, props, atmosphere, durationSec}
* characters/scenes/props are ID bindings [{id,name}]; @名 in the output
* always comes from the binding name verbatim.
*/
export function compileHuobaoVideoPrompt(input = {}) {
  const shots = (Array.isArray(input.shots)? input.shots: []).filter((s) => s && typeof s === 'object');
  const characters = bindingList(input.characters);
  const charById = new Map(characters.filter((c) => c.id).map((c) => [c.id, c]));
  const sceneBinding = bindingList(input.scenes)[0]
  || (input.scene && typeof input.scene === 'object'? bindingList([input.scene])[0]: null)
  || (cleanStr(input.sceneName)? { id: '', name: cleanStr(input.sceneName)}: null);
  const props = bindingList(input.props);
  const atmosphere = cleanStr(input.atmosphere || input.lighting);

  const segmentSec = Number(input.durationSec) > 0
  ? Number(input.durationSec)
  : shots.reduce((a, s) => a + (Number(s.durationSec?? s.duration) || 0), 0);
  const lineCount = Math.max(1, Math.ceil(segmentSec / HUOBAO_VIDEO_PROMPT_LINE_SEC));

  // Sub-shot spans on the segment timeline.
  let cursor = 0;
  const spans = shots.map((sh) => {
      const dur = Number(sh.durationSec?? sh.duration) || HUOBAO_VIDEO_PROMPT_LINE_SEC;
      const span = { shot: sh, start: cursor, end: cursor + dur, dialogueUsed: false};
      cursor += dur;
      return span;
    });
  const spanAt = (t) => spans.find((sp) => t >= sp.start && t < sp.end) || spans[spans.length - 1] || null;

  const headerChars = [...new Set(shots.flatMap((sh) => shotCharacters(sh, charById)))];
  const headerParts = [];
  if (headerChars.length) headerParts.push(`出场人物：${headerChars.map((n) => `@${n}`).join('、')}`);
  if (sceneBinding?.name) headerParts.push(`场景：@${sceneBinding.name}`);
  if (props.length) headerParts.push(`道具：${props.map((p) => `@${p.name}`).join('、')}`);
  const header = headerParts.length? `${headerParts.join('；')}。`: '';

  const lines = [];
  for (let i = 0; i < lineCount; i += 1) {
    const start = i * HUOBAO_VIDEO_PROMPT_LINE_SEC;
    const end = Math.min(segmentSec || (i + 1) * HUOBAO_VIDEO_PROMPT_LINE_SEC, (i + 1) * HUOBAO_VIDEO_PROMPT_LINE_SEC);
    const span = spanAt(start);
    const sh = span?.shot || {};
    const isCut = i > 0 && span && spanAt(start - 0.001)!== span;
    const shotSize = cleanStr(sh.shotSize || sh.size);
    const camera = cleanStr(sh.camera || sh.move);
    const framing = [shotSize, camera].filter(Boolean).join('，') || '中景，固定镜头';
    const names = shotCharacters(sh, charById);
    const action = cleanStr(sh.action || sh.visual || sh.description) || '主体保持当前姿态，呼吸与眼神自然推进';
    const actionSlot = `${names.map((n) => `@${n}`).join('、')}${names.length? '，': ''}${action}`;
    let dialogueSlot = '无';
    const dialogue = cleanStr(typeof sh.dialogue === 'object'? sh.dialogue?.text: sh.dialogue);
    const speaker = cleanStr(sh.speaker || (sh.speakerId? charById.get(cleanStr(sh.speakerId))?.name: ''))
    || names[0] || '';
    if (dialogue && span &&!span.dialogueUsed) {
      span.dialogueUsed = true;
      dialogueSlot = speaker? `${speaker}说：「${dialogue}」`: `旁白：${dialogue}`;
    }
    const sound = sh.sound && typeof sh.sound === 'object'
    ? [cleanStr(sh.sound.sfx), cleanStr(sh.sound.voice)].filter((x) => x && x!== '无').join('，')
    : cleanStr(sh.sound || sh.sfx);
    const transition = isCut? '硬切': (i === 0? '建立空间': '连续');
    const mood = cleanStr(sh.lighting) || atmosphere || '自然光线，氛围延续上一段';
    lines.push(
      `${start}-${end}秒：场景${sceneBinding?.name? `@${sceneBinding.name}`: '同上'}；景别/运镜：${framing}；主体动作·表情：${actionSlot}；对白/旁白：${dialogueSlot}；声音/转场·氛围光线：${[sound, transition, mood].filter(Boolean).join('，')}。`,
    );
  }
  return {
    ok: true,
    scriptMode: 'huobao',
    header,
    lines,
    lineCount,
    segmentSec: Math.round(segmentSec * 10) / 10,
    slots: [...HUOBAO_VIDEO_PROMPT_SLOTS],
    video_prompt: [header,...lines].filter(Boolean).join('\n'),
  };
}
