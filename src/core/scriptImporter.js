/**
 * Pure ESM Structured Script Importer (ReelNode #1)
 *
 * Parses Chinese / English screenplay text into structured entities:
 *   - characters (deduplicated & merged with aliases, age, appearance, outfit, refs)
 *   - scenes (deduplicated & merged by normalized location+time or name, refs)
 *   - shots (order, sourceLine, size, move, duration, visual, dialogue, speaker, refs)
 *   - warnings / issues (missing fields, unattributed dialogue, empty shots,
 *     unrecognized lines — ZERO silent drops)
 *
 * Safe to import from Node.js server, unit tests, and modern ESM contexts.
 */

import { evaluateDialogueDensity } from './dialogueDensity.js';

export const SAMPLE_STRUCTURED_SCRIPT = `第1场 内 雨夜巷口 - 夜
角色：林默（28岁，短发，深色风衣，左眉有细疤）
角色：苏晴（26岁，马尾，白色风衣）
镜头1 远景 缓慢推近 4秒
△ 霓虹灯倒映在积水路面，林默站在巷口低头看表。
林默（低声）：她应该已经到了。
林 默：再等五分钟。
镜头2 中近景 跟拍 3秒
苏晴快步走入巷口，雨水打湿肩头。
苏晴（喘息）：抱歉，路上堵车了。

第2场 外 废旧仓库 - 黄昏
角色：林默（阿默）（冷静，手持旧手电）
角色：神秘人
镜头3 近景 固定 4秒
“东西带了吗？”
镜头4 特写
△ 镜头切到铁门上的锈锁，风声呼啸。

第3场 内 雨夜巷口 - 夜
镜头5 中景 摇镜 3秒
林默回头望向巷口深处，霓虹灯光闪烁。
林默：这里不安全，我们得立刻离开。

场景：天台
※ 这是一段未能直接识别的导演备注或自由文本，导入器不得静默丢弃。`;

const SHOT_SIZE_MAP = [
  { re: /\b(?:ECU|XCU)\b|大特写|极特写/i, value: 'ECU' },
  { re: /\bCU\b|特写/i, value: 'CU' },
  { re: /\bMCU\b|中近景/i, value: 'MCU' },
  { re: /\bMS\b|中景/i, value: 'MS' },
  { re: /\bMLS\b|中全景/i, value: 'MLS' },
  { re: /\bLS\b|全景|远景/i, value: 'LS' },
  { re: /\bEWS\b|大远景/i, value: 'EWS' },
];

const CAMERA_MOVE_MAP = [
  { re: /缓慢推近|推镜|前推|\bpush(?:\s*in)?\b|\bdolly\s*in\b/i, value: 'push' },
  { re: /拉远|拉镜|后拉|\bpull(?:\s*out|\s*back)?\b|\bdolly\s*out\b/i, value: 'pull' },
  { re: /跟拍|跟随|跟镜|\btracking\b|\bfollow\b/i, value: 'tracking' },
  { re: /摇镜|横摇|纵摇|\bpan\b|\btilt\b/i, value: 'pan' },
  { re: /手持|晃动|\bhandheld\b/i, value: 'handheld' },
  { re: /固定|静止|\bstatic\b|\bfixed\b/i, value: 'static' },
  { re: /环绕|\borbit\b/i, value: 'orbit' },
];

const INT_EXT_TIME_RE = /\b(INT\.?\/EXT\.?|EXT\.?\/INT\.?|INT\.?|EXT\.?)\s*([^-\n—–]*?)(?:\s*[-—–]\s*([^\n]+))?$/i;
const SCENE_NUM_RE = /^(?:第\s*([0-9一二三四五六七八九十百]+)\s*[场幕]|场次\s*([0-9一二三四五六七八九十百]+)|Scene\s*(\d+))[：:.\s]*(.*)$/i;
const SCENE_LABEL_RE = /^(?:场景|SCENE)\s*[：:]\s*(.+)$/i;
const CHAR_LABEL_RE = /^(?:【\s*(?:角色|人物|Character)\s*】|(?:角色|人物|Character)\s*[：:])\s*(.+)$/i;
const SHOT_HEADER_RE = /^(?:镜头|镜号|分镜|Shot)\s*#?\s*(\d+)(?:\s*[：:.\-—–、]?\s*(.*))?$/i;
const DIALOGUE_LABEL_RE = /^(?:台词|对白|旁白|画外音|VO|OS|Dialogue)\s*[：:]\s*(.+)$/i;
const ACTION_LABEL_RE = /^(?:[△▲▶•]|动作\s*[：:]|画面\s*[：:]|描述\s*[：:]|Action\s*[：:])\s*(.+)$/i;
const SPEAKER_LINE_RE = /^([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9_\s·•]{0,16}?)(?:\s*[（(]([^）)]+)[）)])?\s*[：:]\s*(.+)$/;
const QUOTED_ONLY_RE = /^[“"「『](.+?)[”"」』]$/;
const DURATION_RE = /(\d+(?:\.\d+)?)\s*(?:s|sec|秒)/i;
const AGE_RE = /(\d{1,3})\s*岁|(?:age|年龄)\s*[:：]?\s*(\d{1,3})|(\d{1,3})\s*(?:yo|y\/o|years?\s*old)/i;
const OUTFIT_HINT_RE = /(?:穿|身着|风衣|大衣|外套|西装|制服|长裙|短裙|连衣裙|衬衫|毛衣|夹克|卫衣|汉服|古装|T恤|裤|裙|衣|甲|袍|outfit|wearing|coat|dress|suit|jacket|shirt)/i;
const APPEARANCE_HINT_RE = /(?:短发|长发|马尾|卷发|黑发|白发|金发|眉|眼|疤|痣|胡|络腮胡|眼镜|高挑|瘦弱|精干|年轻|中年|苍老|面容|发色|头发|肤色|hair|scar|glasses|tall|beard|eyes)/i;
const TIME_WORDS_RE = /(清晨|黎明|早晨|上午|中午|正午|下午|黄昏|傍晚|日落|日|白天|夜晚|夜间|夜里|深夜|凌晨|夜|雨夜|雪夜|day|night|dawn|dusk|morning|afternoon|evening|sunset|sunrise|midnight|noon)/i;
const NON_SPEAKER_PREFIXES = new Set([
  '角色', '人物', '场景', '场次', '镜头', '镜号', '分镜', '时间', '地点',
  '内景', '外景', '内', '外', '道具', '备注', '说明', '注', '提示', '标题',
  '剧名', '作者', '编剧', '音乐', '音效', '字幕', '特效', '转场', '淡入', '淡出',
  'scene', 'shot', 'character', 'action', 'note', 'title', 'author', 'sfx', 'bgm',
]);

export function normalizeEntityKey(value = '') {
  return String(value || '')
    .replace(/[\u3000\s]+/g, '')
    .replace(/[·•・._\-—–]/g, '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .trim()
    .toLowerCase();
}

function cleanDisplayName(value = '') {
  return String(value || '')
    .replace(/[\u3000]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractInlineAlias(rawName = '') {
  const s = cleanDisplayName(rawName);
  const m = /^([^（(]+?)\s*[（(]([^）)]+)[）)]$/.exec(s);
  if (m) {
    return { base: cleanDisplayName(m[1]), alias: cleanDisplayName(m[2]) };
  }
  return { base: s, alias: '' };
}

function detectShotSize(text = '') {
  for (const entry of SHOT_SIZE_MAP) {
    if (entry.re.test(text)) return entry.value;
  }
  return '';
}

function detectCameraMove(text = '') {
  for (const entry of CAMERA_MOVE_MAP) {
    if (entry.re.test(text)) return entry.value;
  }
  return '';
}

function detectDuration(text = '') {
  const m = DURATION_RE.exec(text);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.max(1, Math.min(30, n));
}

function detectAge(text = '') {
  const m = AGE_RE.exec(text);
  if (!m) return '';
  const num = m[1] || m[2] || m[3];
  return num ? `${num}岁` : '';
}

function parseIntExt(raw = '') {
  const s = String(raw || '').trim();
  if (/^(?:INT\.?\/EXT\.?|EXT\.?\/INT\.?|内\/外|外\/内|内外)/i.test(s)) return 'INT/EXT';
  if (/^(?:INT\.?|内景|内)(?:\s|$)/i.test(s)) return 'INT';
  if (/^(?:EXT\.?|外景|外)(?:\s|$)/i.test(s)) return 'EXT';
  return '';
}

function splitSceneMeta(rawRest = '') {
  let rest = cleanDisplayName(rawRest)
    .replace(/^[-—–·:：]+\s*/, '')
    .trim();
  let intExt = '';
  const iePrefix = /^(INT\.?\/EXT\.?|EXT\.?\/INT\.?|INT\.?|EXT\.?|内\/外|外\/内|内外|内景|外景|内|外)(?:\s+|(?=[·\-—–]))/i.exec(rest);
  if (iePrefix) {
    intExt = parseIntExt(iePrefix[1]);
    rest = rest.slice(iePrefix[0].length).trim();
  }

  let location = '';
  let time = '';

  const dashParts = rest.split(/\s*[-—–]\s*/).map((p) => p.trim()).filter(Boolean);
  if (dashParts.length >= 2) {
    location = dashParts[0];
    time = dashParts.slice(1).join(' ');
  } else if (dashParts.length === 1) {
    const token = dashParts[0];
    const spaceParts = token.split(/\s+/);
    if (spaceParts.length >= 2 && TIME_WORDS_RE.test(spaceParts[spaceParts.length - 1])) {
      time = spaceParts.pop();
      location = spaceParts.join(' ');
    } else if (TIME_WORDS_RE.test(token) && token.length <= 4) {
      time = token;
    } else {
      location = token;
    }
  }

  if (!time && location) {
    const trailingTime = new RegExp(`(?:\\s+|·|\/)${TIME_WORDS_RE.source}$`, 'i').exec(location);
    if (trailingTime) {
      time = trailingTime[1];
      location = location.slice(0, trailingTime.index).trim();
    }
  }

  return { intExt, location: cleanDisplayName(location), time: cleanDisplayName(time) };
}

function parseCharacterTraits(rawDetail = '') {
  const detail = cleanDisplayName(rawDetail);
  const age = detectAge(detail);
  const parts = detail.split(/[，,；;、/]+/).map((p) => p.trim()).filter(Boolean);
  const appearanceParts = [];
  const outfitParts = [];
  const otherParts = [];

  for (const part of parts) {
    if (AGE_RE.test(part) && part.length <= 8) continue;
    if (OUTFIT_HINT_RE.test(part)) outfitParts.push(part);
    else if (APPEARANCE_HINT_RE.test(part)) appearanceParts.push(part);
    else otherParts.push(part);
  }

  return {
    age,
    appearance: appearanceParts.join('，'),
    outfit: outfitParts.join('，'),
    extra: otherParts.join('，'),
  };
}

function buildSceneKey(meta) {
  const locKey = normalizeEntityKey(meta.location || meta.name || '');
  const timeKey = normalizeEntityKey(meta.time || '');
  if (locKey && timeKey) return `${locKey}__${timeKey}`;
  return locKey || normalizeEntityKey(meta.rawHeader || '');
}

function stripQuotes(text = '') {
  return String(text || '').trim().replace(/^[“"「『]+|[”"」』]+$/g, '').trim();
}

function pushUnique(arr, val) {
  if (val && !arr.includes(val)) arr.push(val);
}

function pushSourceLine(arr, lineNo) {
  if (typeof lineNo === 'number' && lineNo > 0 && !arr.includes(lineNo)) {
    arr.push(lineNo);
    arr.sort((a, b) => a - b);
  }
}

function makeIssue({ code, severity = 'warning', line = 0, field = '', entityType = '', entityId = '', snippet = '', action = '', message = '' }) {
  return {
    code,
    severity,
    line,
    field,
    entityType,
    entityId,
    snippet: String(snippet || '').slice(0, 120),
    action: action || 'preserved_with_warning',
    message,
  };
}

export function parseStructuredScript(rawText = '', options = {}) {
  const text = String(rawText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const defaultDuration = Math.max(1, Math.min(30, Number(options.defaultDuration || 4)));
  const lines = text.split('\n');

  const characters = [];
  const charByKey = new Map();
  const aliasToCharKey = new Map();

  const scenes = [];
  const sceneByKey = new Map();

  const shots = [];
  const warnings = [];
  const unrecognizedLines = [];
  const dedupEvents = [];

  let mergedCharacters = 0;
  let mergedScenes = 0;

  let currentScene = null;
  let currentShot = null;

  function ensureCharacter(rawName, opts = {}) {
    const { base, alias } = extractInlineAlias(rawName);
    const display = cleanDisplayName(base);
    if (!display) return null;

    let key = normalizeEntityKey(display);
    if (!key) return null;

    const aliasKey = alias ? normalizeEntityKey(alias) : '';
    if (aliasToCharKey.has(key)) {
      key = aliasToCharKey.get(key);
    } else if (aliasKey && charByKey.has(aliasKey)) {
      key = aliasKey;
    }

    const lineNo = opts.sourceLine || 0;
    const isExplicitDef = Boolean(opts.explicit);
    const existing = charByKey.get(key);

    if (existing) {
      const nameDiffers = display !== existing.name;
      const newAlias = alias && !existing.aliases.includes(alias) ? alias : '';
      if (isExplicitDef || nameDiffers || newAlias) {
        if (nameDiffers && !existing.aliases.includes(display)) {
          existing.aliases.push(display);
        }
        if (newAlias) {
          existing.aliases.push(newAlias);
          aliasToCharKey.set(aliasKey, key);
        }
        mergedCharacters += 1;
        dedupEvents.push({
          type: 'character',
          targetId: existing.id,
          canonicalName: existing.name,
          mergedName: rawName,
          line: lineNo,
        });
        warnings.push(makeIssue({
          code: 'MERGED_CHARACTER',
          severity: 'info',
          line: lineNo,
          field: 'name',
          entityType: 'character',
          entityId: existing.id,
          snippet: opts.snippet || rawName,
          action: 'merged_into_existing',
          message: `第 ${lineNo} 行角色「${rawName}」已合并到「${existing.name}」并保留全部属性与引用`,
        }));
      }
      if (opts.age && !existing.age) existing.age = opts.age;
      if (opts.appearance) {
        existing.appearance = existing.appearance
          ? (existing.appearance.includes(opts.appearance) ? existing.appearance : `${existing.appearance}；${opts.appearance}`)
          : opts.appearance;
      }
      if (opts.outfit) {
        existing.outfit = existing.outfit
          ? (existing.outfit.includes(opts.outfit) ? existing.outfit : `${existing.outfit}；${opts.outfit}`)
          : opts.outfit;
      }
      if (opts.description) {
        existing.description = existing.description
          ? (existing.description.includes(opts.description) ? existing.description : `${existing.description}；${opts.description}`)
          : opts.description;
      }
      pushSourceLine(existing.sourceLines, lineNo);
      return existing;
    }

    const id = `char_${characters.length + 1}`;
    const record = {
      id,
      name: display,
      canonicalKey: key,
      aliases: alias ? [alias] : [],
      age: opts.age || '',
      appearance: opts.appearance || '',
      outfit: opts.outfit || '',
      description: opts.description || '',
      voiceHint: opts.voiceHint || '',
      order: characters.length + 1,
      sourceLine: lineNo,
      sourceLines: lineNo ? [lineNo] : [],
      sceneIds: [],
      shotIds: [],
      dialogues: [],
      missingFields: [],
    };
    characters.push(record);
    charByKey.set(key, record);
    if (aliasKey) aliasToCharKey.set(aliasKey, key);
    return record;
  }

  function ensureScene(rawHeader, meta, lineNo) {
    const location = meta.location || '';
    const time = meta.time || '';
    const name = location
      ? (time ? `${location} · ${time}` : location)
      : (time ? `未命名场景 · ${time}` : cleanDisplayName(rawHeader));
    const key = buildSceneKey({ ...meta, name, rawHeader });
    const existing = sceneByKey.get(key);

    if (existing) {
      mergedScenes += 1;
      pushSourceLine(existing.sourceLines, lineNo);
      if (!existing.intExt && meta.intExt) existing.intExt = meta.intExt;
      if (!existing.time && time) existing.time = time;
      if (!existing.location && location) existing.location = location;
      dedupEvents.push({
        type: 'scene',
        targetId: existing.id,
        canonicalName: existing.name,
        mergedHeader: rawHeader,
        line: lineNo,
      });
      warnings.push(makeIssue({
        code: 'MERGED_SCENE',
        severity: 'info',
        line: lineNo,
        field: 'location',
        entityType: 'scene',
        entityId: existing.id,
        snippet: rawHeader,
        action: 'merged_into_existing',
        message: `第 ${lineNo} 行场景「${rawHeader}」已合并到「${existing.name}」并保留全部引用关系`,
      }));
      return existing;
    }

    const id = `scene_${scenes.length + 1}`;
    const record = {
      id,
      name,
      rawHeader: cleanDisplayName(rawHeader),
      intExt: meta.intExt || '',
      location,
      time,
      anchors: '',
      description: '',
      order: scenes.length + 1,
      sourceLine: lineNo,
      sourceLines: lineNo ? [lineNo] : [],
      aliases: [],
      characterIds: [],
      shotIds: [],
      missingFields: [],
    };
    scenes.push(record);
    sceneByKey.set(key, record);
    return record;
  }

  function createShot({ number, rest = '', lineNo = 0, rawLine = '' }) {
    const order = shots.length + 1;
    const id = `shot_${order}`;
    const size = detectShotSize(rest);
    const move = detectCameraMove(rest);
    const duration = detectDuration(rest) || defaultDuration;
    const cleanedRest = cleanDisplayName(
      rest
        .replace(DURATION_RE, '')
        .replace(/\b(?:ECU|XCU|CU|MCU|MS|MLS|LS|EWS)\b/gi, '')
        .replace(/大特写|极特写|中近景|中全景|大远景|特写|中景|全景|远景/g, '')
        .replace(/缓慢推近|推镜|前推|拉远|拉镜|后拉|跟拍|跟随|跟镜|摇镜|横摇|纵摇|手持|晃动|固定|静止|环绕/g, '')
        .replace(/\b(?:push\s*in|push|pull\s*out|pull\s*back|pull|dolly\s*in|dolly\s*out|tracking|follow|pan|tilt|handheld|static|fixed|orbit)\b/gi, '')
        .replace(/^[，,、；;：:\s]+|[，,、；;：:\s]+$/g, '')
    );

    const record = {
      id,
      order,
      number: number || order,
      sceneId: currentScene ? currentScene.id : null,
      sceneName: currentScene ? currentScene.name : '',
      size: size || (order === 1 ? 'LS' : 'MCU'),
      move: move || 'static',
      duration,
      sizeInferred: !size,
      moveInferred: !move,
      visual: cleanedRest,
      action: '',
      dialogue: '',
      dialogues: [],
      speaker: '',
      characterIds: [],
      tags: [],
      sourceLine: lineNo,
      sourceLines: lineNo ? [lineNo] : [],
      rawLines: rawLine ? [rawLine] : [],
      missingFields: [],
    };
    shots.push(record);
    if (currentScene) {
      pushUnique(currentScene.shotIds, record.id);
    }
    return record;
  }

  function linkCharacterToCurrentContext(charRecord) {
    if (!charRecord) return;
    if (currentScene) {
      pushUnique(currentScene.characterIds, charRecord.id);
      pushUnique(charRecord.sceneIds, currentScene.id);
    }
    if (currentShot) {
      pushUnique(currentShot.characterIds, charRecord.id);
      pushUnique(charRecord.shotIds, currentShot.id);
      pushUnique(currentShot.tags, `@${charRecord.name}`);
    }
  }

  function scanExistingCharactersInText(lineText) {
    for (const ch of characters) {
      const namesToCheck = [ch.name, ...ch.aliases].filter((n) => n && n.length >= 2);
      if (namesToCheck.some((n) => lineText.includes(n))) {
        linkCharacterToCurrentContext(ch);
      }
    }
  }

  function ensureActiveShot(lineNo, rawLine) {
    if (!currentShot) {
      currentShot = createShot({ number: shots.length + 1, rest: '', lineNo, rawLine });
    }
    return currentShot;
  }

  function attachDialogue({ speaker, actionHint = '', text: dlgText, lineNo, rawLine, explicitUnattributed = false }) {
    const shot = ensureActiveShot(lineNo, rawLine);
    const cleanedText = stripQuotes(dlgText);
    let charRecord = null;
    if (speaker && !explicitUnattributed) {
      charRecord = ensureCharacter(speaker, { sourceLine: lineNo, snippet: rawLine });
      linkCharacterToCurrentContext(charRecord);
    }

    const dlgEntry = {
      order: shot.dialogues.length + 1,
      sourceLine: lineNo,
      speaker: charRecord ? charRecord.name : (speaker || ''),
      characterId: charRecord ? charRecord.id : null,
      action: actionHint || '',
      text: cleanedText,
    };

    shot.dialogues.push(dlgEntry);
    pushSourceLine(shot.sourceLines, lineNo);
    if (!shot.speaker && dlgEntry.speaker) shot.speaker = dlgEntry.speaker;
    shot.dialogue = shot.dialogues
      .map((d) => (d.speaker ? `${d.speaker}：${d.text}` : d.text))
      .join(' / ');

    if (charRecord) {
      charRecord.dialogues.push({
        shotId: shot.id,
        sceneId: shot.sceneId,
        sourceLine: lineNo,
        action: actionHint || '',
        text: cleanedText,
      });
    } else {
      warnings.push(makeIssue({
        code: 'UNATTRIBUTED_DIALOGUE',
        severity: 'warning',
        line: lineNo,
        field: 'speaker',
        entityType: 'shot',
        entityId: shot.id,
        snippet: rawLine,
        action: 'kept_dialogue_without_speaker',
        message: `第 ${lineNo} 行对白无法归属说话人，已保留台词内容并标为待确认`,
      }));
    }
  }

  lines.forEach((rawLine, idx) => {
    const lineNo = idx + 1;
    const trimmed = rawLine.trim();
    if (!trimmed) return;

    // 1. Scene headers (第X场 / Scene X / 场景： / INT./EXT.)
    let m;
    if ((m = SCENE_NUM_RE.exec(trimmed))) {
      const rest = m[4] || '';
      const meta = splitSceneMeta(rest);
      currentScene = ensureScene(trimmed, meta, lineNo);
      currentShot = null;
      return;
    }
    if ((m = SCENE_LABEL_RE.exec(trimmed))) {
      const meta = splitSceneMeta(m[1]);
      currentScene = ensureScene(trimmed, meta, lineNo);
      currentShot = null;
      return;
    }
    if ((m = INT_EXT_TIME_RE.exec(trimmed))) {
      const meta = {
        intExt: parseIntExt(m[1]),
        location: cleanDisplayName(m[2]),
        time: cleanDisplayName(m[3] || ''),
      };
      currentScene = ensureScene(trimmed, meta, lineNo);
      currentShot = null;
      return;
    }

    // 2. Character definition lines (角色：... / 【角色】...)
    if ((m = CHAR_LABEL_RE.exec(trimmed))) {
      const rawDef = m[1].trim();
      const nameMatch = /^([^（(:：,，;；]+(?:\s*[（(][^）)]*[）)])?)(.*)$/.exec(rawDef);
      let charName = rawDef;
      let detail = '';
      if (nameMatch) {
        const candidateName = cleanDisplayName(nameMatch[1]);
        const restAfter = nameMatch[2].trim();
        // Check if parenthetical actually contains traits like age/appearance instead of alias
        const parenMatch = /^([^（(]+?)\s*[（(]([^）)]+)[）)]$/.exec(candidateName);
        if (parenMatch) {
          const inner = parenMatch[2].trim();
          const hasTrait = AGE_RE.test(inner) || APPEARANCE_HINT_RE.test(inner) || OUTFIT_HINT_RE.test(inner) || /[，,、]/.test(inner);
          if (hasTrait) {
            charName = cleanDisplayName(parenMatch[1]);
            detail = [inner, restAfter].filter(Boolean).join('，');
          } else {
            charName = candidateName;
            detail = restAfter.replace(/^[：:，,；;\s]+/, '');
          }
        } else {
          charName = candidateName;
          detail = restAfter.replace(/^[：:，,；;\s]+/, '');
        }
      }
      const traits = parseCharacterTraits(detail);
      const ch = ensureCharacter(charName, {
        explicit: true,
        sourceLine: lineNo,
        snippet: trimmed,
        age: traits.age,
        appearance: traits.appearance,
        outfit: traits.outfit,
        description: traits.extra || detail,
      });
      if (ch && currentScene) {
        pushUnique(currentScene.characterIds, ch.id);
        pushUnique(ch.sceneIds, currentScene.id);
      }
      return;
    }

    // 3. Shot header lines (镜头1 / 镜号2 / Shot 3)
    if ((m = SHOT_HEADER_RE.exec(trimmed))) {
      const num = Number(m[1]);
      const rest = m[2] || '';
      currentShot = createShot({ number: num, rest, lineNo, rawLine: trimmed });
      if (currentScene) {
        pushUnique(currentShot.tags, `@${currentScene.location || currentScene.name}`);
      }
      scanExistingCharactersInText(rest);
      return;
    }

    // 4. Explicit dialogue label (台词：/ 对白：/ 旁白：)
    if ((m = DIALOGUE_LABEL_RE.exec(trimmed))) {
      const isNarrator = /^(?:旁白|画外音|VO|OS)/i.test(trimmed);
      attachDialogue({
        speaker: isNarrator ? '旁白' : '',
        text: m[1],
        lineNo,
        rawLine: trimmed,
        explicitUnattributed: !isNarrator,
      });
      return;
    }

    // 5. Quoted-only dialogue without speaker
    if ((m = QUOTED_ONLY_RE.exec(trimmed))) {
      attachDialogue({
        speaker: '',
        text: m[1],
        lineNo,
        rawLine: trimmed,
        explicitUnattributed: true,
      });
      return;
    }

    // 6. Action / visual description lines (△ / ▲ / 动作： / 画面：)
    if ((m = ACTION_LABEL_RE.exec(trimmed))) {
      const actText = cleanDisplayName(m[1]);
      const shot = ensureActiveShot(lineNo, trimmed);
      shot.visual = shot.visual ? `${shot.visual} ${actText}` : actText;
      shot.action = shot.action ? `${shot.action} ${actText}` : actText;
      shot.rawLines.push(trimmed);
      pushSourceLine(shot.sourceLines, lineNo);
      if (currentScene && !currentScene.anchors) {
        currentScene.anchors = actText.slice(0, 60);
      }
      scanExistingCharactersInText(actText);
      return;
    }

    // 7. Speaker dialogue lines (姓名：内容 / 姓名（动作）：内容 / NAME: line)
    if ((m = SPEAKER_LINE_RE.exec(trimmed))) {
      const candidateSpeaker = cleanDisplayName(m[1]);
      const actionHint = cleanDisplayName(m[2] || '');
      const dlgText = m[3].trim();
      const speakerNorm = candidateSpeaker.toLowerCase();
      if (candidateSpeaker && !NON_SPEAKER_PREFIXES.has(speakerNorm) && !NON_SPEAKER_PREFIXES.has(candidateSpeaker)) {
        attachDialogue({
          speaker: candidateSpeaker,
          actionHint,
          text: dlgText,
          lineNo,
          rawLine: trimmed,
        });
        return;
      }
    }

    // 8. Descriptive sentence inside an active shot (if it looks like visual action)
    if (currentShot && /[，。！？,.!?]/.test(trimmed) && !/^[※#\*]/.test(trimmed)) {
      currentShot.visual = currentShot.visual ? `${currentShot.visual} ${trimmed}` : trimmed;
      currentShot.action = currentShot.action ? `${currentShot.action} ${trimmed}` : trimmed;
      currentShot.rawLines.push(trimmed);
      pushSourceLine(currentShot.sourceLines, lineNo);
      scanExistingCharactersInText(trimmed);
      return;
    }

    // 9. Unrecognized line — NEVER silently discard!
    unrecognizedLines.push({
      line: lineNo,
      text: trimmed,
      sceneId: currentScene ? currentScene.id : null,
      shotId: currentShot ? currentShot.id : null,
    });
    warnings.push(makeIssue({
      code: 'UNRECOGNIZED_LINE',
      severity: 'warning',
      line: lineNo,
      field: 'rawText',
      entityType: 'line',
      entityId: `line_${lineNo}`,
      snippet: trimmed,
      action: 'preserved_in_unrecognized_list',
      message: `第 ${lineNo} 行无法识别为标准角色/场景/分镜/对白，已原文保留并列出（未静默丢弃）`,
    }));
  });

  // Post-parse validation checks (never drop missing data; surface clear warnings)
  for (const scene of scenes) {
    if (!scene.location) {
      scene.missingFields.push('location');
      warnings.push(makeIssue({
        code: 'MISSING_SCENE_LOCATION',
        severity: 'warning',
        line: scene.sourceLine,
        field: 'location',
        entityType: 'scene',
        entityId: scene.id,
        snippet: scene.rawHeader,
        action: 'kept_with_missing_marker',
        message: `场景「${scene.name}」（第 ${scene.sourceLine} 行）缺少地点信息`,
      }));
    }
    if (!scene.time) {
      scene.missingFields.push('time');
      warnings.push(makeIssue({
        code: 'MISSING_SCENE_TIME',
        severity: 'warning',
        line: scene.sourceLine,
        field: 'time',
        entityType: 'scene',
        entityId: scene.id,
        snippet: scene.rawHeader,
        action: 'kept_with_missing_marker',
        message: `场景「${scene.name}」（第 ${scene.sourceLine} 行）缺少时间（日/夜/黄昏等）`,
      }));
    }
  }

  for (const ch of characters) {
    if (ch.name === '旁白') continue;
    if (!ch.age) {
      ch.missingFields.push('age');
      warnings.push(makeIssue({
        code: 'MISSING_CHARACTER_AGE',
        severity: 'warning',
        line: ch.sourceLine,
        field: 'age',
        entityType: 'character',
        entityId: ch.id,
        snippet: ch.name,
        action: 'kept_with_missing_marker',
        message: `角色「${ch.name}」（第 ${ch.sourceLine} 行）缺少年龄信息`,
      }));
    }
    if (!ch.appearance) {
      ch.missingFields.push('appearance');
      warnings.push(makeIssue({
        code: 'MISSING_CHARACTER_APPEARANCE',
        severity: 'warning',
        line: ch.sourceLine,
        field: 'appearance',
        entityType: 'character',
        entityId: ch.id,
        snippet: ch.name,
        action: 'kept_with_missing_marker',
        message: `角色「${ch.name}」（第 ${ch.sourceLine} 行）缺少外观线索`,
      }));
    }
  }

  for (const shot of shots) {
    const hasVisual = Boolean(cleanDisplayName(shot.visual || shot.action));
    const hasDialogue = shot.dialogues.length > 0;
    if (!hasVisual && !hasDialogue) {
      shot.missingFields.push('visual', 'dialogue');
      warnings.push(makeIssue({
        code: 'EMPTY_SHOT',
        severity: 'warning',
        line: shot.sourceLine,
        field: 'visual',
        entityType: 'shot',
        entityId: shot.id,
        snippet: `镜头 ${shot.number}`,
        action: 'kept_empty_shot_placeholder',
        message: `镜头 ${shot.number}（第 ${shot.sourceLine} 行）为空镜头（既无画面描写也无对白）`,
      }));
    } else if (!hasDialogue) {
      shot.missingFields.push('dialogue');
      warnings.push(makeIssue({
        code: 'NO_DIALOGUE_SHOT',
        severity: 'info',
        line: shot.sourceLine,
        field: 'dialogue',
        entityType: 'shot',
        entityId: shot.id,
        snippet: shot.visual || `镜头 ${shot.number}`,
        action: 'kept_silent_shot',
        message: `镜头 ${shot.number}（第 ${shot.sourceLine} 行）为无对白镜头`,
      }));
    }
  }

  const dialogueDensity = evaluateDialogueDensity(
    rawText,
    shots,
    options.dialogueDensityOptions || {
      explicitlyTrimmed: Boolean(options.explicitlyTrimmed || options.confirmedTrim),
      confirmedTrim: Boolean(options.confirmedTrim || options.explicitlyTrimmed),
      trimReason: options.trimReason || '',
    },
  );
  if (dialogueDensity.blocked) {
    warnings.push(makeIssue({
      code: 'DIALOGUE_DENSITY_BLOCKED',
      severity: 'error',
      line: 0,
      field: 'dialogue',
      entityType: 'script',
      entityId: 'dialogue_density',
      snippet: `保留率 ${(dialogueDensity.minRetention * 100).toFixed(1)}%`,
      action: 'blocked_by_density_gate',
      message: dialogueDensity.issues[0]?.message || '对白密度低于阻断阈值',
    }));
  } else if (dialogueDensity.status === 'warn') {
    warnings.push(makeIssue({
      code: dialogueDensity.issues[0]?.code || 'DIALOGUE_DENSITY_WARN',
      severity: 'warning',
      line: 0,
      field: 'dialogue',
      entityType: 'script',
      entityId: 'dialogue_density',
      snippet: `保留率 ${(dialogueDensity.minRetention * 100).toFixed(1)}%`,
      action: 'density_warning',
      message: dialogueDensity.issues[0]?.message || '对白密度低于告警阈值',
    }));
  }

  return {
    ok: true,
    characters,
    scenes,
    shots,
    dialogueDensity,
    warnings,
    issues: warnings,
    unrecognizedLines,
    dedupSummary: {
      mergedCharacters,
      mergedScenes,
      events: dedupEvents,
    },
    stats: {
      totalLines: lines.length,
      nonEmptyLines: lines.filter((l) => l.trim()).length,
      characterCount: characters.length,
      sceneCount: scenes.length,
      shotCount: shots.length,
      warningCount: warnings.filter((w) => w.severity === 'warning' || w.severity === 'error').length,
      infoCount: warnings.filter((w) => w.severity === 'info').length,
      unrecognizedCount: unrecognizedLines.length,
      mergedCharacters,
      mergedScenes,
    },
  };
}

/**
 * Converts structured script data into ReelNode canvas nodes & edges.
 * Supports merging into existing canvas nodes (`existingNodes`) without duplicating
 * matching character_card / scene_card slots.
 */
export function buildCanvasGraphFromStructured(structured = {}, options = {}) {
  const ratio = String(options.ratio || '3:4');
  const mergeExisting = options.mergeExisting !== false;
  const existingNodes = Array.isArray(options.existingNodes) ? options.existingNodes : [];
  const prefix = String(options.idPrefix || 'si');

  const characters = Array.isArray(structured.characters) ? structured.characters : [];
  const scenes = Array.isArray(structured.scenes) ? structured.scenes : [];
  const shots = Array.isArray(structured.shots) ? structured.shots : [];
  const warnings = Array.isArray(structured.warnings) ? structured.warnings : [];

  const nodes = [];
  const edges = [];
  const charNodeIdById = new Map();
  const sceneNodeIdById = new Map();
  const reusedCharIds = [];
  const reusedSceneIds = [];

  // Index existing character_card / scene_card nodes for merge
  const existingCharByKey = new Map();
  const existingSceneByKey = new Map();
  if (mergeExisting) {
    for (const n of existingNodes) {
      if (!n || typeof n !== 'object') continue;
      if (n.type === 'character_card') {
        const raw = String((n.data && n.data.slotTag) || n.title || '').replace(/\s*·\s*角色卡.*$/, '').replace(/^@+/, '');
        const key = normalizeEntityKey(raw);
        if (key && !existingCharByKey.has(key)) existingCharByKey.set(key, n);
      } else if (n.type === 'scene_card') {
        const raw = String((n.data && n.data.slotTag) || n.title || '').replace(/\s*·\s*场景卡.*$/, '').replace(/^@+/, '');
        const key = normalizeEntityKey(raw);
        if (key && !existingSceneByKey.has(key)) existingSceneByKey.set(key, n);
      }
    }
  }

  // Offset Y when merging into a non-empty canvas
  let baseY = 24;
  if (mergeExisting && existingNodes.length > 0) {
    const maxY = existingNodes.reduce((acc, n) => Math.max(acc, Number(n && n.y) || 0), 0);
    baseY = maxY + 320;
  }

  // 1. Character cards
  characters.forEach((ch, idx) => {
    const key = normalizeEntityKey(ch.name || ch.canonicalKey || '');
    const existing = mergeExisting ? existingCharByKey.get(key) : null;
    if (existing) {
      charNodeIdById.set(ch.id, existing.id);
      reusedCharIds.push(existing.id);
      return;
    }
    const nodeId = `${prefix}_char_${ch.id || idx + 1}`;
    charNodeIdById.set(ch.id, nodeId);
    const appearanceParts = [ch.age, ch.appearance, ch.description].filter(Boolean);
    nodes.push({
      id: nodeId,
      type: 'character_card',
      x: 24,
      y: baseY + idx * 240,
      title: `${ch.name} · 角色卡`,
      data: {
        slotTag: ch.name,
        locked: true,
        age: ch.age || '',
        aliases: Array.isArray(ch.aliases) ? ch.aliases : [],
        sourceLines: Array.isArray(ch.sourceLines) ? ch.sourceLines : [],
        sceneIds: Array.isArray(ch.sceneIds) ? ch.sceneIds : [],
        shotIds: Array.isArray(ch.shotIds) ? ch.shotIds : [],
        missingFields: Array.isArray(ch.missingFields) ? ch.missingFields : [],
        lockChecklist: {
          appearance: appearanceParts.join('，'),
          outfit: ch.outfit || '',
          hair: '',
        },
        voiceSampleUrl: '',
        voiceSampleLabel: '',
        dubbingInstruction: ch.voiceHint || '',
        lockNotes: `剧本导入（L${(ch.sourceLines || [ch.sourceLine]).join(',')}）${ch.missingFields?.length ? ` · 待补：${ch.missingFields.join('/')}` : ''}`,
      },
    });
  });

  // 2. Scene cards
  const sceneStartY = baseY + Math.max(1, characters.length) * 240 + 40;
  scenes.forEach((sc, idx) => {
    const key = normalizeEntityKey(sc.location || sc.name || '');
    const existing = mergeExisting ? existingSceneByKey.get(key) : null;
    if (existing) {
      sceneNodeIdById.set(sc.id, existing.id);
      reusedSceneIds.push(existing.id);
      return;
    }
    const nodeId = `${prefix}_scene_${sc.id || idx + 1}`;
    sceneNodeIdById.set(sc.id, nodeId);
    nodes.push({
      id: nodeId,
      type: 'scene_card',
      x: 24,
      y: sceneStartY + idx * 240,
      title: `${sc.name} · 场景卡`,
      data: {
        slotTag: sc.location || sc.name,
        locked: true,
        intExt: sc.intExt || '',
        location: sc.location || '',
        time: sc.time || '',
        sourceLines: Array.isArray(sc.sourceLines) ? sc.sourceLines : [],
        characterIds: Array.isArray(sc.characterIds) ? sc.characterIds : [],
        shotIds: Array.isArray(sc.shotIds) ? sc.shotIds : [],
        missingFields: Array.isArray(sc.missingFields) ? sc.missingFields : [],
        lockChecklist: {
          layout: sc.location || '',
          lighting: sc.time || '',
          colorTone: '',
          timeOfDay: sc.time || '',
          anchors: sc.anchors || '',
        },
        lockNotes: `剧本导入（L${(sc.sourceLines || [sc.sourceLine]).join(',')}）${sc.missingFields?.length ? ` · 待补：${sc.missingFields.join('/')}` : ''}`,
      },
    });
  });

  // 3. Master structured script / storyboard node
  const scriptNodeId = `${prefix}_script_main`;
  const charById = new Map(characters.map((c) => [c.id, c]));
  const sceneById = new Map(scenes.map((s) => [s.id, s]));

  const normalizedShots = shots.map((sh, idx) => {
    const order = idx + 1;
    const sc = sh.sceneId ? sceneById.get(sh.sceneId) : null;
    const charNames = (sh.characterIds || [])
      .map((cid) => charById.get(cid)?.name)
      .filter(Boolean);
    const refTags = [
      ...(sc ? [`@${sc.location || sc.name}`] : []),
      ...charNames.map((n) => `@${n}`),
    ];
    const promptBase = sh.visual || sh.action || '';
    const refPrefix = refTags.length ? `${refTags.join(' ')} ` : '';
    return {
      id: order,
      shotId: sh.id || `shot_${order}`,
      num: order,
      number: sh.number || order,
      sceneId: sh.sceneId || null,
      sceneName: sc ? sc.name : (sh.sceneName || ''),
      size: sh.size || 'MCU',
      move: sh.move || 'static',
      duration: Number(sh.duration) || 4,
      speaker: sh.speaker || '',
      characterIds: Array.isArray(sh.characterIds) ? sh.characterIds : [],
      dialogue: sh.dialogue || '',
      dialogues: Array.isArray(sh.dialogues) ? sh.dialogues : [],
      sourceLine: sh.sourceLine || 0,
      tags: Array.from(new Set([...(sh.tags || []), ...refTags])),
      imgPrompt: `${refPrefix}${promptBase}`.trim(),
      vidPrompt: `${refPrefix}${promptBase}${sh.move ? `，镜头${sh.move}` : ''}`.trim(),
      imagePrompt: `${refPrefix}${promptBase}`.trim(),
      videoPrompt: `${refPrefix}${promptBase}`.trim(),
      missingFields: Array.isArray(sh.missingFields) ? sh.missingFields : [],
    };
  });

  nodes.push({
    id: scriptNodeId,
    type: 'script',
    x: 340,
    y: baseY,
    title: options.title || `结构化剧本分镜表（${normalizedShots.length} 镜）`,
    data: {
      ratio,
      shots: normalizedShots,
      characters,
      scenes,
      warnings,
      dialogueDensity: structured.dialogueDensity || null,
      source: 'structured_script_importer',
    },
  });

  // 4. Per-shot image & video nodes + @ref edges
  normalizedShots.forEach((sh, idx) => {
    const y = baseY + idx * 260;
    const imgId = `${prefix}_img_${idx + 1}`;
    const vidId = `${prefix}_vid_${idx + 1}`;
    nodes.push({
      id: imgId,
      type: 'image',
      x: 680,
      y,
      title: `镜${sh.num} 主图 (${ratio})`,
      data: {
        ratio,
        lens: sh.size === 'CU' || sh.size === 'ECU' ? '85mm' : sh.size === 'MCU' ? '50mm' : '24mm',
        prompt: sh.imgPrompt || sh.dialogue || `镜${sh.num} 待补充画面`,
        tags: sh.tags,
        sceneId: sh.sceneId,
        characterIds: sh.characterIds,
        shotId: sh.shotId,
        sourceLine: sh.sourceLine,
        mode: 'WEB_BRIDGE',
        provider: 'nano-banana-3-web',
        generated: false,
        takes: [],
      },
    });
    nodes.push({
      id: vidId,
      type: 'video',
      x: 1000,
      y,
      title: `镜${sh.num} 动态 (${sh.duration}s)`,
      data: {
        cameraMove: sh.move,
        duration: sh.duration,
        prompt: sh.vidPrompt || sh.dialogue || `镜${sh.num} 待补充动态`,
        dialogue: sh.dialogue,
        speaker: sh.speaker,
        shotId: sh.shotId,
        mode: 'WEB_BRIDGE',
        provider: 'omni-flow-web',
        takes: [],
      },
    });

    edges.push({ id: `${prefix}_e_scr_${imgId}`, from: scriptNodeId, to: imgId });
    edges.push({ id: `${prefix}_e_${imgId}_${vidId}`, from: imgId, to: vidId });

    // Wire scene_card -> image
    if (sh.sceneId && sceneNodeIdById.has(sh.sceneId)) {
      const fromId = sceneNodeIdById.get(sh.sceneId);
      edges.push({ id: `${prefix}_e_${fromId}_${imgId}`, from: fromId, to: imgId });
    }
    // Wire character_card -> image
    for (const cid of sh.characterIds || []) {
      if (charNodeIdById.has(cid)) {
        const fromId = charNodeIdById.get(cid);
        edges.push({ id: `${prefix}_e_${fromId}_${imgId}`, from: fromId, to: imgId });
      }
    }
  });

  return {
    ok: true,
    ratio,
    nodes,
    edges,
    reusedCharacterNodeIds: reusedCharIds,
    reusedSceneNodeIds: reusedSceneIds,
    stats: {
      createdCharacterNodes: characters.length - reusedCharIds.length,
      reusedCharacterNodes: reusedCharIds.length,
      createdSceneNodes: scenes.length - reusedSceneIds.length,
      reusedSceneNodes: reusedSceneIds.length,
      shotCount: normalizedShots.length,
      nodeCount: nodes.length,
      edgeCount: edges.length,
    },
  };
}
