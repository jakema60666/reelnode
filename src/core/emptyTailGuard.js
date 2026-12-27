/**
 * ReelNode - src/core/emptyTailGuard.js
 * Pure, zero-dependency ESM module preventing & detecting "empty tails" (死尾/空尾)
 * in fixed-window (default 8s) AI video generation units.
 *
 * 四家来源对照（Clean-Room 独立实现，零抄码）：
 * 1. huobao（火宝）：
 *    - 时间轴三段式组织；无对白镜头必须写明具体环境音与动作声景；
 *    - 语速按 ~4.5 字/秒 + ~2s 动作/反应余量估算，防止超载吞字或空耗拖尾。
 * 2. shuohao（说好/短剧切分）：
 *    - 每个生成段即一次独立调用，节奏切点控制在 2–5s；
 *    - 三层声音结构（人声对白 / SFX 动作音 / 环境底噪或 BGM）；
 *    - 动接动（kinetic carry-over）收尾，禁止硬切段末尾稳停死帧。
 * 3. manju-laoli（漫剧老李）：
 *    - 禁止静止状态动词（对峙、蓄势、悬停、站立、定格、持续、相持、脸贴脸、对视等）；
 *    - C1b 演满末帧：末拍必须有结果/出口动作，不得用“延续推进”占位；
 *    - C86 背景人物必须携带手头事务，避免画面背景木偶化。
 * 4. Toonflow：
 *    - 反对拍脑袋硬填秒数，主张由真实对白+动作内容反推时长（<4.5s 告警/合并填充，>8s 拆分）；
 *    - 生成后尾段验收：基于自适应音画双通道能量检测死尾并输出 keep/warn/trim/reject 处置决策。
 */

export const FLOW_GEN_SEC = 8;

export const EMPTY_TAIL_CODES = Object.freeze({
  ET01: 'ET-01', // 时长超过生成上限 (> genSec)
  ET02: 'ET-02', // 时间轴不闭合 (beats 首尾/连续性/覆盖不足)
  ET03: 'ET-03', // 切数/拍时长不符合 2–5s 节奏
  ET04: 'ET-04', // 台词超载（超过硬上限或推荐上限）
  ET06: 'ET-06', // 相邻拍复制或出现延续词
  ET07: 'ET-07', // 相邻拍四项全同 (action/dialogue/sound/camera|scene)
  ET08: 'ET-08', // 末拍出现定格/静止词
  ET09: 'ET-09', // 首拍无动作
  ET10: 'ET-10', // 末拍无声
  ET11: 'ET-11', // 台词前置 (tDlgEnd < 4.5s error / < 5.5s warn)
  ET12: 'ET-12', // 声音三层缺失
  ET17: 'ET-17', // 填充下限不足 (< 4.5s 未标记)
  STATE_VERB: 'ET-STATE-VERB', // 静止状态动词黑名单
  BG_TASK: 'ET-BG-TASK', // 背景人物缺少手头事务
  SEAM: 'ET-SEAM', // hardcut 衔接禁止末 0.5s 稳停
});

const CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g;
const ENG_TOKEN_RE = /[A-Za-z0-9]+(?:'[A-Za-z]+)?/g;
const ELLIPSIS_RE = /……|\.{3,}|…/g;
const COMMA_PAUSE_RE = /[，、,]/g;
const SENTENCE_PAUSE_RE = /[。！？；!?;]/g;

const SHORT_EXEMPT_TYPES = new Set([
  'action_only',
  'bridge',
  'insert',
  'sting',
  'transition',
  'montage',
  'short_marked',
  'short',
]);

const CONTINUATION_RE = /延续推进|延续上[一拍镜段]|继续刚才|同上|照旧|保持原样|继续保持|接着上[拍镜]/;
const FREEZE_RE = /定格|静止|画面凝固|画面停住|不动了|保持不动|冻结|僵住|freeze|still\s*frame|static\s*hold/i;
const SETTLE_STOP_RE = /稳停|停稳|停住|停顿|收住不动|站定|落定不动|平稳停|静止|定格|尾帧停|hold\s*steady|settle\s*to\s*stop/i;
const STATE_VERB_LIST = Object.freeze([
  '对峙',
  '蓄势',
  '悬停',
  '站立',
  '定格',
  '持续',
  '相持',
  '脸贴脸',
  '对视',
  '伫立',
  '僵持',
  '呆立',
  '静坐',
  '静立',
  '凝滞',
]);

const FORBIDDEN_REPLACEMENTS = [
  [/延续推进/g, '顺势展开'],
  [/延续/g, '衔接'],
  [/无对白/g, ''],
  [/定格/g, '收势落位'],
  [/静止/g, '缓步收息'],
];

const SFX_KEYWORD_MAP = [
  [/[步走跑踏迈]/, '脚步声'],
  [/门/, '门轴轻响与开合声'],
  [/[杯桌拍击敲叩]/, '器物磕碰声'],
  [/雨/, '雨滴拍打声'],
  [/风/, '风声掠过'],
  [/水/, '水流轻响'],
  [/[衣袖摆裙]/, '衣料摩擦声'],
  [/[笑哭喘呼叹]/, '呼吸与人声起伏'],
  [/[手抬伸抓握]/, '手部动作与衣袖细响'],
];

function round3(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.round((v + Number.EPSILON) * 1000) / 1000;
}

function cleanStr(v) {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

function normalizeForCompare(v) {
  return cleanStr(v)
    .toLowerCase()
    .replace(/[\s，。！？、；：""''（）()《》【】\[\],.!?;:"'\-—…·]/g, '');
}

function sanitizeBeatText(text) {
  let out = cleanStr(text);
  for (const [pattern, replacement] of FORBIDDEN_REPLACEMENTS) {
    out = out.replace(pattern, replacement);
  }
  return out.replace(/[；;]{2,}/g, '；').replace(/\s{2,}/g, ' ').trim();
}

function computeMaxCharsHard(genSec = FLOW_GEN_SEC) {
  return Math.max(0, Math.floor((genSec - 1.5) * 4.5)); // 29 @ 8s
}

function computeMaxCharsRecommended(genSec = FLOW_GEN_SEC) {
  return Math.max(0, Math.floor((genSec - 2.0) * 4.0)); // 24 @ 8s
}

function estimateActionSec(actionBeats, hasDialogue) {
  if (actionBeats == null) return { sec: 0, count: 0 };
  if (Array.isArray(actionBeats)) {
    let sec = 0;
    let count = 0;
    for (const item of actionBeats) {
      if (item == null) continue;
      if (typeof item === 'object') {
        const d = Number(item.durationSec);
        if (Number.isFinite(d) && d > 0) {
          sec += d;
          count += 1;
        } else if (cleanStr(item.action || item.text || item.desc)) {
          sec += hasDialogue ? 0.6 : 1.5;
          count += 1;
        }
      } else if (cleanStr(item)) {
        sec += hasDialogue ? 0.6 : 1.5;
        count += 1;
      }
    }
    return { sec: round3(sec), count };
  }
  if (typeof actionBeats === 'number' && Number.isFinite(actionBeats) && actionBeats > 0) {
    const count = Math.floor(actionBeats);
    return { sec: round3(actionBeats * (hasDialogue ? 0.6 : 1.5)), count: Math.max(1, count) };
  }
  if (typeof actionBeats === 'string' && cleanStr(actionBeats)) {
    const parts = cleanStr(actionBeats).split(/[。！？；;|\n]+/).map(cleanStr).filter(Boolean);
    const count = parts.length;
    return { sec: round3(count * (hasDialogue ? 0.6 : 1.5)), count };
  }
  return { sec: 0, count: 0 };
}

function extractCharacterNames(characters) {
  if (!Array.isArray(characters)) return [];
  return characters
    .map((c) => (typeof c === 'string' ? cleanStr(c) : cleanStr(c?.name || c?.id)))
    .filter(Boolean);
}

function splitDialogueClauses(text) {
  const cleaned = cleanStr(text);
  if (!cleaned) return [];
  const clauses = [];
  let buf = '';
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    buf += ch;
    if (ch === '…' && cleaned[i + 1] === '…') {
      buf += cleaned[i + 1];
      i += 1;
    }
    if (/[。！？!?；;，,…]/.test(ch)) {
      const item = buf.trim();
      if (item) clauses.push(item);
      buf = '';
    }
  }
  const tail = buf.trim();
  if (tail) clauses.push(tail);
  return clauses;
}

function splitClauseInHalf(clause) {
  const text = cleanStr(clause);
  if (text.length < 4) return ['', text];
  const mid = Math.ceil(text.length / 2);
  return [text.slice(0, mid).trim(), text.slice(mid).trim()];
}

function deriveSfxFromAction(actionText, explicitSfx) {
  if (Array.isArray(explicitSfx)) {
    const joined = explicitSfx.map(cleanStr).filter(Boolean).join('、');
    if (joined) return sanitizeBeatText(joined);
  } else if (cleanStr(explicitSfx)) {
    return sanitizeBeatText(explicitSfx);
  }
  const text = cleanStr(actionText);
  const hits = [];
  for (const [re, label] of SFX_KEYWORD_MAP) {
    if (re.test(text) && !hits.includes(label)) {
      hits.push(label);
    }
  }
  return hits.length > 0 ? hits.slice(0, 2).join('与') : '肢体动作细响';
}

function deriveAmbience(soundscape, scene) {
  if (cleanStr(soundscape)) return sanitizeBeatText(soundscape);
  const s = cleanStr(scene);
  if (/雨/.test(s)) return '雨夜环境底噪铺满';
  if (/街|市|巷/.test(s)) return '街巷远处低噪与空气底声铺满';
  if (/林|山|郊|院/.test(s)) return '风吹枝叶环境底噪铺满';
  if (/水|河|海|湖/.test(s)) return '水声与空旷环境底噪铺满';
  if (/廊|厅|室|屋|房/.test(s)) return `${s}室内空间底噪铺满`;
  return s ? `${s}环境底噪铺满` : '场景环境底噪铺满';
}

function computeBeatWindows(durationSec) {
  const d = durationSec > 0 ? durationSec : FLOW_GEN_SEC;
  let d1;
  let d3;
  if (d >= 6) {
    // Keep every beat inside [2, 5]s while preserving exact 2.5/3.0/2.5 at 8s.
    d1 = Math.min(5, Math.max(2, round3(d * (2.5 / 8))));
    d3 = Math.min(5, Math.max(2, round3(d * (2.5 / 8))));
    let d2 = round3(d - d1 - d3);
    if (d2 < 2) {
      const deficit = round3(2 - d2);
      const take1 = Math.min(d1 - 2, deficit / 2);
      const take3 = Math.min(d3 - 2, deficit - take1);
      d1 = round3(d1 - take1);
      d3 = round3(d3 - take3);
    }
  } else {
    d1 = round3(d * (2.5 / 8));
    d3 = round3(d * (2.5 / 8));
  }
  const s1 = 0;
  const e1 = round3(s1 + d1);
  const s2 = e1;
  const e2 = round3(d - d3);
  const s3 = e2;
  const e3 = round3(d);
  return [
    { startSec: s1, endSec: e1 },
    { startSec: s2, endSec: e2 },
    { startSec: s3, endSec: e3 },
  ];
}

function percentile(sortedAsc, p) {
  if (sortedAsc.length === 0) return 0;
  if (sortedAsc.length === 1) return sortedAsc[0];
  const idx = Math.max(0, Math.min(sortedAsc.length - 1, (sortedAsc.length - 1) * p));
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedAsc[lo];
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (idx - lo);
}

function medianOf(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return percentile(sorted, 0.5);
}

function evalContentSec(dialogue, actionBeats) {
  const speech = estimateSpeechSec(dialogue);
  const hasDialogue = speech.chars > 0;
  const act = estimateActionSec(actionBeats, hasDialogue);
  if (hasDialogue) {
    // Base speech at 4.0 chars/s (with punctuation pauses) + natural action/reaction room.
    const actionPad = act.sec > 0 ? act.sec : 0.8;
    return { speech, hasDialogue, act, contentSec: round3(speech.at40 + actionPad) };
  }
  const contentSec = act.sec > 0 ? act.sec : 4.5;
  return { speech, hasDialogue, act, contentSec: round3(contentSec) };
}

/**
 * 估算台词朗读时长。
 * 计字规则：CJK 汉字按 1 计，英文/数字 token 按 1.5 计。
 * 停顿规则：，、, -> 0.15s；。！？；!?; -> 0.25s；……/.../… -> 0.4s。
 */
export function estimateSpeechSec(text) {
  const raw = cleanStr(text);
  if (!raw) {
    return { chars: 0, pauseSec: 0, at35: 0, at40: 0, at45: 0 };
  }

  const cjkMatches = raw.match(CJK_RE) || [];
  const engMatches = raw.match(ENG_TOKEN_RE) || [];
  const chars = round3(cjkMatches.length + engMatches.length * 1.5);

  let pauseSec = 0;
  const withoutEllipsis = raw.replace(ELLIPSIS_RE, () => {
    pauseSec += 0.4;
    return ' ';
  });
  withoutEllipsis.replace(COMMA_PAUSE_RE, () => {
    pauseSec += 0.15;
    return ' ';
  });
  withoutEllipsis.replace(SENTENCE_PAUSE_RE, () => {
    pauseSec += 0.25;
    return ' ';
  });
  pauseSec = round3(pauseSec);

  return {
    chars,
    pauseSec,
    at35: chars > 0 ? round3(chars / 3.5 + pauseSec) : pauseSec,
    at40: chars > 0 ? round3(chars / 4.0 + pauseSec) : pauseSec,
    at45: chars > 0 ? round3(chars / 4.5 + pauseSec) : pauseSec,
  };
}

/**
 * 由内容（对白 + 动作拍）反推生成段时长与处置动作。
 */
export function reversePlanDuration({
  dialogue = '',
  actionBeats = null,
  genSec = FLOW_GEN_SEC,
  segmentType = '',
  durationSec = null,
  allowShort = false,
} = {}) {
  const safeGenSec = Number.isFinite(Number(genSec)) && Number(genSec) > 0 ? Number(genSec) : FLOW_GEN_SEC;
  const segType = cleanStr(segmentType).toLowerCase();
  const maxCharsHard = computeMaxCharsHard(safeGenSec);
  const maxCharsRecommended = computeMaxCharsRecommended(safeGenSec);
  const { speech, hasDialogue, contentSec } = evalContentSec(dialogue, actionBeats);
  const explicitDuration = Number.isFinite(Number(durationSec)) && Number(durationSec) > 0 ? Number(durationSec) : null;
  const rawPlannedSec = round3(explicitDuration != null ? Math.max(contentSec, explicitDuration) : contentSec);
  const plannedSec = round3(Math.min(rawPlannedSec, safeGenSec));
  const fillRatio = safeGenSec > 0 ? round3(contentSec / safeGenSec) : 0;

  const issues = [];
  // ET-01 must agree with the char hard cap: dialogue within maxCharsHard
  // that fits at the 4.5 chars/s ceiling (action overlaps speech, not serial)
  // is not an overlong segment merely because at40 + action pad exceeds cap.
  const fitsCharCap = hasDialogue && speech.chars <= maxCharsHard && speech.at45 <= safeGenSec + 1e-3
    && !(explicitDuration != null && explicitDuration > safeGenSec + 1e-3);
  if (rawPlannedSec > safeGenSec + 1e-3 && !fitsCharCap) {
    issues.push({
      code: EMPTY_TAIL_CODES.ET01,
      severity: 'error',
      message: `反推时长 ${rawPlannedSec}s 超过生成上限 ${safeGenSec}s，需拆分镜头。`,
    });
  }

  if (hasDialogue && speech.chars > maxCharsHard) {
    issues.push({
      code: EMPTY_TAIL_CODES.ET04,
      severity: 'error',
      message: `台词字数 ${speech.chars} 超过硬上限 ${maxCharsHard}（${safeGenSec}s），存在吞字或拖尾风险。`,
    });
  } else if (hasDialogue && speech.chars > maxCharsRecommended) {
    issues.push({
      code: EMPTY_TAIL_CODES.ET04,
      severity: 'warn',
      message: `台词字数 ${speech.chars} 超过推荐上限 ${maxCharsRecommended}（${safeGenSec}s），建议精简或拆分。`,
    });
  }

  const isExemptShort = allowShort || SHORT_EXEMPT_TYPES.has(segType);
  if (hasDialogue && contentSec < 4.5 && !isExemptShort) {
    issues.push({
      code: EMPTY_TAIL_CODES.ET17,
      severity: 'error',
      message: `有对白段内容时长仅 ${contentSec}s（< 4.5s）且未标记豁免类型，易产生空尾。`,
    });
  } else if (!hasDialogue && segType !== 'action_only') {
    issues.push({
      code: EMPTY_TAIL_CODES.ET17,
      severity: 'error',
      message: '纯动作段须显式标记 segmentType="action_only"。',
    });
  }

  let action;
  if ((rawPlannedSec > safeGenSec + 1e-3 && !fitsCharCap) || (hasDialogue && speech.chars > maxCharsHard)) {
    action = 'split';
  } else if (!hasDialogue) {
    action = 'action_only';
  } else if (contentSec < 4.5 && !isExemptShort) {
    action = 'merge_or_fill';
  } else {
    action = 'keep';
  }

  const ok = !issues.some((i) => i.severity === 'error');
  return {
    ok,
    plannedSec,
    contentSec,
    dialogueChars: speech.chars,
    maxCharsHard,
    maxCharsRecommended,
    fillRatio,
    action,
    issues,
  };
}

/**
 * 构建 3 拍时间轴（0-2.5 / 2.5-5.5 / 5.5-8 按 durationSec 等比，6-8s 时每拍保证 2-5s）。
 * 每拍含新动作，台词按句读分布到拍 2/3（长台词跨拍，不挤在拍 1），无台词拍写具体声景。
 */
export function buildThreeBeats(segment = {}) {
  const rawDur = Number(segment.durationSec);
  const durationSec = Number.isFinite(rawDur) && rawDur > 0
    ? Math.min(FLOW_GEN_SEC, rawDur)
    : FLOW_GEN_SEC;
  const windows = computeBeatWindows(durationSec);
  const names = extractCharacterNames(segment.characters);
  const lead = names[0] || '主角';
  const other = names[1] || '';
  const scene = sanitizeBeatText(segment.scene || '');
  const camera = sanitizeBeatText(segment.camera || '');
  const baseAction = sanitizeBeatText(segment.action || '');
  const reactionAction = sanitizeBeatText(segment.reactionAction || '');
  const exitAction = sanitizeBeatText(segment.exitAction || '');

  const beat1Action = baseAction
    ? (camera && !baseAction.includes(camera) ? `${camera}，${baseAction}` : baseAction)
    : `${camera || '中景'}，${lead}在${scene || '现场'}迈步入画并抬眼锁定前方`;

  const beat2Action = reactionAction || (
    other
      ? `切近景，${other}闻声偏头挑眉，抬手迎向${lead}方向并顺势压近半步`
      : `切近景跟拍，${lead}换气微沉，侧身移步的同时手指轻叩身侧并抬眸转向`
  );

  const beat3Action = exitAction || (
    `切侧后中近景，${lead}利落收手转身迈向${scene || '画外'}出口，肩背与衣摆顺动势甩出画面`
  );

  // Distribute dialogue clauses to beats 2/3 (or across 1/2/3 when long), never crammed into beat 1.
  const rawDialogue = cleanStr(segment.dialogue || '');
  const clauses = splitDialogueClauses(rawDialogue);
  const beatDurs = windows.map((w) => round3(w.endSec - w.startSec));
  const beatDialogues = ['', '', ''];

  if (clauses.length === 1) {
    const c = sanitizeBeatText(clauses[0]);
    const est = estimateSpeechSec(c).at40;
    if (est <= beatDurs[2] + 0.35) {
      beatDialogues[2] = c;
    } else {
      const [p1, p2] = splitClauseInHalf(c);
      beatDialogues[1] = p1;
      beatDialogues[2] = p2;
    }
  } else if (clauses.length === 2) {
    beatDialogues[1] = sanitizeBeatText(clauses[0]);
    beatDialogues[2] = sanitizeBeatText(clauses[1]);
  } else if (clauses.length >= 3) {
    const totalEst = estimateSpeechSec(rawDialogue).at40;
    if (totalEst <= beatDurs[1] + beatDurs[2] + 0.4) {
      const mid = Math.floor(clauses.length / 2);
      beatDialogues[1] = sanitizeBeatText(clauses.slice(0, mid).join(''));
      beatDialogues[2] = sanitizeBeatText(clauses.slice(mid).join(''));
    } else {
      const i1 = Math.max(1, Math.floor(clauses.length / 3));
      const i2 = Math.max(i1 + 1, Math.floor((clauses.length * 2) / 3));
      beatDialogues[0] = sanitizeBeatText(clauses.slice(0, i1).join(''));
      beatDialogues[1] = sanitizeBeatText(clauses.slice(i1, i2).join(''));
      beatDialogues[2] = sanitizeBeatText(clauses.slice(i2).join(''));
    }
  }

  const ambience = deriveAmbience(segment.soundscape, scene);
  const bgmText = sanitizeBeatText(segment.bgm === true ? '情绪铺底' : (segment.bgm || ''));
  const bgmTag = bgmText ? `；BGM贯穿：${bgmText}` : '';

  const roles = ['setup', 'advance', 'payoff'];
  const actions = [beat1Action, beat2Action, beat3Action];

  return [0, 1, 2].map((i) => {
    const sfxPart = deriveSfxFromAction(actions[i], segment.sfx);
    const dlg = beatDialogues[i];
    const sound = dlg
      ? `对白人声清晰前置；${sfxPart}；${ambience}${bgmTag}`
      : `${sfxPart}；${ambience}${bgmTag}`;
    return {
      index: i + 1,
      startSec: windows[i].startSec,
      endSec: windows[i].endSec,
      role: roles[i],
      action: sanitizeBeatText(actions[i]),
      dialogue: dlg,
      sound: sanitizeBeatText(sound),
    };
  });
}

/**
 * 校验片段是否存在空尾与节奏/声音/动作规范风险。
 */
export function validateEmptyTailSegment(segment = {}) {
  const issues = [];
  const push = (code, severity, message, extra = {}) => {
    issues.push({ code, severity, message, ...extra });
  };

  const beats = Array.isArray(segment.beats) ? segment.beats : [];
  const maxBeatEnd = beats.length > 0 ? Math.max(...beats.map((b) => Number(b?.endSec) || 0)) : 0;
  const rawDuration = Number(segment.durationSec);
  const durationSec = Number.isFinite(rawDuration) && rawDuration > 0
    ? rawDuration
    : (maxBeatEnd > 0 ? maxBeatEnd : FLOW_GEN_SEC);
  const segType = cleanStr(segment.segmentType).toLowerCase();
  const seamMode = cleanStr(segment.seamMode).toLowerCase();

  // ET-01: 时长 > 8s
  if (durationSec > FLOW_GEN_SEC + 1e-3) {
    push(EMPTY_TAIL_CODES.ET01, 'error', `片段时长 ${round3(durationSec)}s 超过上限 ${FLOW_GEN_SEC}s。`);
  }

  // ET-02: 时间轴不闭合
  if (beats.length > 0) {
    const firstStart = Number(beats[0]?.startSec);
    const lastEnd = Number(beats[beats.length - 1]?.endSec);
    if (!Number.isFinite(firstStart) || Math.abs(firstStart) > 0.05) {
      push(EMPTY_TAIL_CODES.ET02, 'error', `首拍起始时间应为 0s（实际 ${firstStart}s）。`, { beatIndex: 1 });
    }
    for (let i = 0; i < beats.length; i += 1) {
      const s = Number(beats[i]?.startSec);
      const e = Number(beats[i]?.endSec);
      if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) {
        push(EMPTY_TAIL_CODES.ET02, 'error', `第 ${i + 1} 拍时间窗非法（${s}s - ${e}s）。`, { beatIndex: i + 1 });
        continue;
      }
      if (i > 0) {
        const prevEnd = Number(beats[i - 1]?.endSec);
        if (Math.abs(s - prevEnd) > 0.05) {
          push(
            EMPTY_TAIL_CODES.ET02,
            'error',
            `第 ${i} 拍结束(${prevEnd}s)与第 ${i + 1} 拍开始(${s}s)未闭合。`,
            { beatIndex: i + 1 },
          );
        }
      }
    }
    if (!Number.isFinite(lastEnd) || Math.abs(lastEnd - durationSec) > 0.05) {
      push(
        EMPTY_TAIL_CODES.ET02,
        'error',
        `末拍结束时间 ${lastEnd}s 未占满片段时长 ${round3(durationSec)}s。`,
        { beatIndex: beats.length },
      );
    }

    // ET-03: 切数与每拍 2-5s 节奏
    for (let i = 0; i < beats.length; i += 1) {
      const d = (Number(beats[i]?.endSec) || 0) - (Number(beats[i]?.startSec) || 0);
      if (d > 5.05) {
        push(EMPTY_TAIL_CODES.ET03, 'error', `第 ${i + 1} 拍时长 ${round3(d)}s 超过 5s 切点上限。`, { beatIndex: i + 1 });
      } else if (d > 0 && d < 1.5) {
        push(EMPTY_TAIL_CODES.ET03, 'warn', `第 ${i + 1} 拍时长 ${round3(d)}s 偏碎（< 1.5s）。`, { beatIndex: i + 1 });
      }
    }
    if (beats.length > 4) {
      push(EMPTY_TAIL_CODES.ET03, 'warn', `片段拍数过多（${beats.length} 拍），建议控制在 2–4 拍。`);
    }
  }

  // 台词汇总
  const beatDialogue = beats.map((b) => cleanStr(b?.dialogue)).filter(Boolean).join('');
  const fullDialogue = cleanStr(segment.dialogue) || beatDialogue;
  const speech = estimateSpeechSec(fullDialogue);
  const maxCharsHard = computeMaxCharsHard(FLOW_GEN_SEC);
  const maxCharsRecommended = computeMaxCharsRecommended(FLOW_GEN_SEC);
  const charsPerSec = durationSec > 0 ? round3(speech.chars / durationSec) : 0;

  // ET-04: 台词超载
  if (speech.chars > maxCharsHard) {
    push(EMPTY_TAIL_CODES.ET04, 'error', `台词字数 ${speech.chars} 超过硬上限 ${maxCharsHard}。`);
  } else if (speech.chars > maxCharsRecommended) {
    push(EMPTY_TAIL_CODES.ET04, 'warn', `台词字数 ${speech.chars} 超过推荐上限 ${maxCharsRecommended}。`);
  } else if (speech.chars > 0 && charsPerSec > 4.5) {
    push(EMPTY_TAIL_CODES.ET04, 'error', `台词密度 ${charsPerSec} 字/秒 超过 4.5 字/秒上限。`);
  }

  // ET-06 & ET-07: 相邻拍复制/延续/四项全同
  for (let i = 0; i < beats.length; i += 1) {
    const actText = cleanStr(beats[i]?.action);
    if (CONTINUATION_RE.test(actText)) {
      push(EMPTY_TAIL_CODES.ET06, 'error', `第 ${i + 1} 拍存在延续占位词：“${actText}”。`, { beatIndex: i + 1 });
    }
    if (i > 0) {
      const prev = beats[i - 1] || {};
      const curr = beats[i] || {};
      const a1 = normalizeForCompare(prev.action);
      const a2 = normalizeForCompare(curr.action);
      if (a1 && a2) {
        const shorter = a1.length <= a2.length ? a1 : a2;
        const longer = a1.length <= a2.length ? a2 : a1;
        if (a1 === a2 || (shorter.length >= 4 && longer.includes(shorter))) {
          push(EMPTY_TAIL_CODES.ET06, 'error', `第 ${i} 拍与第 ${i + 1} 拍动作重复或互相包含。`, { beatIndex: i + 1 });
        }
      }
      const d1 = normalizeForCompare(prev.dialogue);
      const d2 = normalizeForCompare(curr.dialogue);
      const s1 = normalizeForCompare(prev.sound);
      const s2 = normalizeForCompare(curr.sound);
      const c1 = normalizeForCompare(prev.camera ?? prev.scene);
      const c2 = normalizeForCompare(curr.camera ?? curr.scene);
      const hasAny = Boolean(a1 || d1 || s1 || c1);
      if (hasAny && a1 === a2 && d1 === d2 && s1 === s2 && c1 === c2) {
        push(EMPTY_TAIL_CODES.ET07, 'error', `第 ${i} 拍与第 ${i + 1} 拍四项字段完全相同。`, { beatIndex: i + 1 });
      }
    }
  }

  // ET-08: 末拍定格词
  const lastBeat = beats.length > 0 ? beats[beats.length - 1] : null;
  const lastAction = lastBeat ? cleanStr(lastBeat.action) : cleanStr(segment.action);
  if (lastAction && FREEZE_RE.test(lastAction)) {
    push(EMPTY_TAIL_CODES.ET08, 'error', `末拍包含定格/静止禁用词：“${lastAction}”。`, {
      beatIndex: lastBeat ? beats.length : undefined,
    });
  }

  // ET-09: 首拍无动作
  const firstAction = beats.length > 0 ? cleanStr(beats[0]?.action) : cleanStr(segment.action);
  if (!firstAction) {
    push(EMPTY_TAIL_CODES.ET09, 'error', '首拍缺少具体动作描写。', { beatIndex: beats.length > 0 ? 1 : undefined });
  }

  // ET-10: 末拍无声
  if (lastBeat) {
    const hasLastSound = Boolean(
      cleanStr(lastBeat.sound)
      || cleanStr(lastBeat.sfx)
      || cleanStr(lastBeat.soundscape)
      || cleanStr(lastBeat.dialogue),
    );
    if (!hasLastSound) {
      push(EMPTY_TAIL_CODES.ET10, 'error', '末拍缺少声音锚点（声景/SFX/对白全空）。', { beatIndex: beats.length });
    }
  } else {
    const hasSegSound = Boolean(
      cleanStr(segment.sound)
      || cleanStr(segment.sfx)
      || cleanStr(segment.soundscape)
      || cleanStr(segment.bgm)
      || cleanStr(segment.dialogue),
    );
    if (!hasSegSound) {
      push(EMPTY_TAIL_CODES.ET10, 'error', '片段缺少声音描写。');
    }
  }

  // ET-11: 台词前置检查 (tDlgEnd < 4.5s error / < 5.5s warn)
  let dialogueEndSec = 0;
  if (Number.isFinite(Number(segment.dialogueEndSec)) && segment.dialogueEndSec !== null && segment.dialogueEndSec !== '') {
    dialogueEndSec = round3(Number(segment.dialogueEndSec));
  } else if (beats.length > 0) {
    let lastDlgBeat = null;
    for (const b of beats) {
      if (cleanStr(b?.dialogue)) lastDlgBeat = b;
    }
    if (lastDlgBeat) {
      const start = Number(lastDlgBeat.startSec) || 0;
      const end = Number(lastDlgBeat.endSec) || durationSec;
      const est = estimateSpeechSec(lastDlgBeat.dialogue).at40;
      dialogueEndSec = round3(Math.min(end, start + est));
    }
  } else if (fullDialogue) {
    dialogueEndSec = round3(speech.at40);
  }

  if (speech.chars > 0 && segType !== 'action_only') {
    if (dialogueEndSec < 4.5) {
      push(EMPTY_TAIL_CODES.ET11, 'error', `台词结束过早（${dialogueEndSec}s < 4.5s），尾部易沦为空尾。`);
    } else if (dialogueEndSec < 5.5) {
      push(EMPTY_TAIL_CODES.ET11, 'warn', `台词结束偏早（${dialogueEndSec}s < 5.5s），建议延展至末拍或补足动作声景。`);
    }
  }

  // ET-12: 声音三层缺（人声/SFX/环境底噪或 BGM）
  const allSoundText = [
    segment.sound,
    segment.sfx,
    segment.soundscape,
    segment.bgm === true ? 'BGM' : segment.bgm,
    ...beats.flatMap((b) => [b?.sound, b?.sfx, b?.soundscape]),
  ].map(cleanStr).filter(Boolean).join('；');
  const hasVocalLayer = speech.chars > 0 || /对白|人声|说话|笑声|呼吸|叹息|吟唱|喊/.test(allSoundText);
  const hasSfxLayer = Boolean(cleanStr(segment.sfx))
    || beats.some((b) => cleanStr(b?.sfx))
    || /脚步|摩擦|磕碰|敲|撞|关门|开门|衣料|拍击|倒水|翻页|呼吸|轻响|动作音|音效|水声|雨滴|风声/.test(allSoundText);
  const hasAmbLayer = Boolean(cleanStr(segment.soundscape) || cleanStr(segment.bgm))
    || beats.some((b) => cleanStr(b?.soundscape))
    || /底噪|环境|街噪|蝉鸣|声景|氛围|BGM|配乐|背景音|铺满/i.test(allSoundText);

  const missingLayers = [];
  if (segType !== 'action_only' && !hasVocalLayer) missingLayers.push('人声/对白层');
  if (!hasSfxLayer) missingLayers.push('SFX动作音层');
  if (!hasAmbLayer) missingLayers.push('环境底噪/BGM层');
  if (missingLayers.length === 3) {
    push(EMPTY_TAIL_CODES.ET12, 'error', `声音三层全缺：${missingLayers.join('、')}。`);
  } else if (missingLayers.length > 0) {
    push(EMPTY_TAIL_CODES.ET12, 'warn', `声音三层缺失：${missingLayers.join('、')}。`);
  }

  // ET-17: 填充下限
  const { contentSec } = evalContentSec(fullDialogue, beats.length > 0 ? beats : segment.actionBeats);
  const fillRatio = FLOW_GEN_SEC > 0 ? round3(contentSec / FLOW_GEN_SEC) : 0;
  const isExemptShort = Boolean(segment.allowShort) || SHORT_EXEMPT_TYPES.has(segType);
  if (speech.chars > 0 && contentSec < 4.5 && !isExemptShort) {
    push(EMPTY_TAIL_CODES.ET17, 'error', `有对白段内容时长 ${contentSec}s 低于填充下限 4.5s。`);
  }

  // 状态动词黑名单
  const actionEntries = beats.length > 0
    ? beats.map((b, idx) => ({ text: cleanStr(b?.action), beatIndex: idx + 1 }))
    : [{ text: cleanStr(segment.action), beatIndex: undefined }];
  for (const entry of actionEntries) {
    if (!entry.text) continue;
    const hits = STATE_VERB_LIST.filter((verb) => entry.text.includes(verb));
    if (hits.length > 0) {
      push(
        EMPTY_TAIL_CODES.STATE_VERB,
        'error',
        `动作包含禁用静止状态动词：${hits.join('、')}。`,
        entry.beatIndex != null ? { beatIndex: entry.beatIndex, verbs: hits } : { verbs: hits },
      );
    }
  }

  // 背景人物手头事务 (聚合为一条 warn/error)
  if (Array.isArray(segment.backgroundCharacters) && segment.backgroundCharacters.length > 0) {
    const missingNames = [];
    for (const bc of segment.backgroundCharacters) {
      if (typeof bc === 'string') {
        if (cleanStr(bc)) missingNames.push(cleanStr(bc));
      } else if (bc && typeof bc === 'object') {
        const task = cleanStr(bc.task || bc.action || bc.business);
        if (!task) missingNames.push(cleanStr(bc.name || bc.id || '未命名背景人物'));
      }
    }
    if (missingNames.length > 0) {
      push(
        EMPTY_TAIL_CODES.BG_TASK,
        missingNames.length >= 2 ? 'error' : 'warn',
        `背景人物缺少手头事务（${missingNames.length} 人）：${missingNames.join('、')}。`,
        { characters: missingNames },
      );
    }
  }

  // seamMode: hardcut 禁末 0.5s 稳停，tailframe 允许
  if (seamMode === 'hardcut') {
    const explicitHold = Math.max(Number(segment.endHoldSec) || 0, Number(lastBeat?.holdSec) || 0);
    if (explicitHold >= 0.5 || (lastAction && SETTLE_STOP_RE.test(lastAction))) {
      push(
        EMPTY_TAIL_CODES.SEAM,
        'error',
        'hardcut 衔接禁止末 0.5s 稳停，请改为动接动出口或切换 seamMode="tailframe"。',
      );
    }
  }

  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warn');
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    issues,
    metrics: {
      dialogueEndSec,
      charsPerSec,
      fillRatio,
    },
  };
}

/**
 * 生成后空尾检测（自适应音画双通道 + 反向扫尾）。
 */
export function detectEmptyTail(input = {}, opts = {}) {
  const durationSec = Math.max(0, Number(input.durationSec) || 0);
  const motionFrames = Array.isArray(input.motionFrames)
    ? [...input.motionFrames].sort((a, b) => (Number(a.startSec) || 0) - (Number(b.startSec) || 0))
    : [];
  const audioFrames = Array.isArray(input.audioFrames)
    ? [...input.audioFrames].sort((a, b) => (Number(a.startSec) || 0) - (Number(b.startSec) || 0))
    : [];
  const dialogueEndSec = Number.isFinite(Number(input.dialogueEndSec)) ? Number(input.dialogueEndSec) : 0;
  const bgmPresent = Boolean(input.bgmPresent);
  const shotKind = cleanStr(input.shotKind || 'normal').toLowerCase();
  const allowStaticCard = Boolean(input.allowStaticCard);

  if (allowStaticCard) {
    return {
      ok: true,
      action: 'keep',
      hasEmptyTail: false,
      deadTailStartSec: round3(durationSec),
      deadTailDurationSec: 0,
      deadTailRatio: 0,
      suggestedOutSec: round3(durationSec),
      savedSec: 0,
      confidence: 1,
      frameStates: [],
      rejectReasons: [],
      warnings: ['STATIC_CARD_ALLOWED'],
    };
  }

  if (motionFrames.length === 0) {
    return {
      ok: true,
      action: 'warn',
      hasEmptyTail: false,
      deadTailStartSec: round3(durationSec),
      deadTailDurationSec: 0,
      deadTailRatio: 0,
      suggestedOutSec: round3(durationSec),
      savedSec: 0,
      confidence: 0.2,
      frameStates: [],
      rejectReasons: [],
      warnings: ['NO_MOTION_FRAMES'],
    };
  }

  // Adaptive motion thresholds
  const effMotions = motionFrames.map((m) => {
    const base = Number.isFinite(m.localDiff) ? Number(m.localDiff) : (Number(m.diff) || 0);
    const block = Number.isFinite(m.blockMaxDiff) ? Number(m.blockMaxDiff) : 0;
    return Math.max(base, 0.6 * block);
  });

  const nonCutEff = effMotions.filter((_, idx) => !motionFrames[idx].isSceneCut);
  const pool = nonCutEff.length > 0 ? nonCutEff : effMotions;
  const rawMedian = medianOf(pool);
  const sortedPool = [...pool].sort((a, b) => a - b);
  // Avoid median collapse when >= 50% of the clip is frozen.
  const refMedian = rawMedian < 0.012 ? Math.max(rawMedian, percentile(sortedPool, 0.8), 0.045) : rawMedian;
  const activeTh = Math.max(0.028, 0.35 * refMedian);
  const deadTh = Math.min(0.012, 0.18 * refMedian);

  // Audio noise floor estimates
  const hasAudio = audioFrames.length > 0;
  const rmsValues = audioFrames.map((a) => Number(a.rmsDb)).filter(Number.isFinite).sort((a, b) => a - b);
  const vocalValues = audioFrames.map((a) => Number(a.vocalBandDb)).filter(Number.isFinite).sort((a, b) => a - b);
  const noiseFloorDb = rmsValues.length > 0 ? percentile(rmsValues, 0.2) : -60;
  const vocalFloorDb = vocalValues.length > 0 ? percentile(vocalValues, 0.2) : -60;

  const warnings = [];
  if (!hasAudio) warnings.push('NO_AUDIO_FRAMES');

  const frameStates = motionFrames.map((m, idx) => {
    const startSec = round3(Number(m.startSec) || 0);
    const endSec = round3(Number(m.endSec) || startSec);
    const effMotion = round3(effMotions[idx]);

    if (m.isSceneCut) {
      return {
        startSec,
        endSec,
        effMotion,
        motionDead: false,
        audioDead: false,
        hasVocalPulse: false,
        state: 'CUT',
      };
    }

    const motionDead = effMotion <= deadTh;
    const motionActive = effMotion >= activeTh;

    let audioDead = false;
    let hasVocalPulse = false;

    if (hasAudio) {
      const overlaps = audioFrames.filter((a) => {
        const as = Number(a.startSec) || 0;
        const ae = Number(a.endSec) || as;
        return ae > startSec + 1e-6 && as < endSec - 1e-6;
      });
      const matched = overlaps.length > 0 ? overlaps : [audioFrames.reduce((best, cur) => {
        const mid = (startSec + endSec) / 2;
        const bestMid = ((Number(best.startSec) || 0) + (Number(best.endSec) || 0)) / 2;
        const curMid = ((Number(cur.startSec) || 0) + (Number(cur.endSec) || 0)) / 2;
        return Math.abs(curMid - mid) < Math.abs(bestMid - mid) ? cur : best;
      })];

      const rmsVals = matched.map((a) => Number(a.rmsDb)).filter(Number.isFinite);
      const vocalVals = matched.map((a) => Number(a.vocalBandDb)).filter(Number.isFinite);
      const fluxVals = matched.map((a) => Number(a.flux)).filter(Number.isFinite);
      const crestVals = matched.map((a) => Number(a.crestDb)).filter(Number.isFinite);

      const rmsDb = rmsVals.length > 0 ? Math.max(...rmsVals) : -60;
      const vocalBandDb = vocalVals.length > 0 ? Math.max(...vocalVals) : null;
      const flux = fluxVals.length > 0 ? Math.max(...fluxVals) : 0;
      const crestDb = crestVals.length > 0 ? Math.max(...crestVals) : null;

      hasVocalPulse = Boolean(
        (vocalBandDb != null && vocalBandDb > -34 && vocalBandDb - vocalFloorDb >= 4)
        || (vocalBandDb != null && vocalBandDb > -30)
        || (crestDb != null && crestDb >= 10 && rmsDb > -38)
        || (crestDb != null && crestDb >= 12 && (vocalBandDb == null || vocalBandDb > -36)),
      );

      if (bgmPresent) {
        audioDead = flux <= 0.08 && !hasVocalPulse;
      } else {
        audioDead = hasVocalPulse ? false : (rmsDb <= -38 || (rmsDb - noiseFloorDb) <= 3.5);
      }
    }

    let state = 'LOW';
    if (motionDead && audioDead) state = 'DEAD';
    else if (motionActive || hasVocalPulse) state = 'ACTIVE';

    return {
      startSec,
      endSec,
      effMotion,
      motionDead,
      audioDead,
      hasVocalPulse,
      state,
    };
  });

  // Reverse tail scan
  const lastState = frameStates[frameStates.length - 1];
  const effectiveDuration = durationSec > 0 ? durationSec : lastState.endSec;
  let deadTailStartSec = round3(effectiveDuration);
  if (lastState.state === 'DEAD') {
    for (let i = frameStates.length - 1; i >= 0; i -= 1) {
      if (frameStates[i].state === 'DEAD') {
        deadTailStartSec = frameStates[i].startSec;
      } else {
        break;
      }
    }
  }

  const deadTailDurationSec = round3(Math.max(0, effectiveDuration - deadTailStartSec));
  const deadTailRatio = effectiveDuration > 0 ? round3(deadTailDurationSec / effectiveDuration) : 0;
  const suggestedOutSec = deadTailDurationSec > 0 ? round3(Math.max(0, deadTailStartSec)) : round3(effectiveDuration);
  const savedSec = round3(Math.max(0, effectiveDuration - suggestedOutSec));

  const trimMinSec = Number.isFinite(Number(opts.trimMinSec))
    ? Number(opts.trimMinSec)
    : ((shotKind === 'action' || bgmPresent) ? 1.2 : 0.8);

  const rejectReasons = [];
  if (deadTailDurationSec > 0) {
    if (deadTailRatio >= 0.5) rejectReasons.push('DEAD_TAIL_RATIO_HIGH');
    if (deadTailDurationSec >= 3.5) rejectReasons.push('DEAD_TAIL_DURATION_LONG');
    if (dialogueEndSec > 0 && deadTailStartSec < dialogueEndSec - 0.15) {
      rejectReasons.push('DEAD_TAIL_BEFORE_DIALOGUE_END');
    }
    if (suggestedOutSec < 1.5) rejectReasons.push('TRIMMED_TOO_SHORT');
  }

  const hasEmptyTail = deadTailDurationSec >= trimMinSec || rejectReasons.length > 0;
  let action = 'keep';
  if (rejectReasons.length > 0) {
    action = 'reject';
  } else if (deadTailDurationSec >= trimMinSec) {
    action = 'trim';
  } else if (deadTailDurationSec > 0) {
    action = 'warn';
    warnings.push('SHORT_DEAD_TAIL');
  }

  // Sampling-rate confidence calibration
  const steps = frameStates.map((f) => Math.max(0, f.endSec - f.startSec)).filter((d) => d > 0);
  const avgStep = steps.length > 0 ? steps.reduce((acc, v) => acc + v, 0) / steps.length : 1;
  let confidence = 0.95;
  if (avgStep >= 0.9) {
    confidence = Math.min(confidence, 0.55);
    warnings.push('LOW_SAMPLE_RATE_1HZ');
  } else if (avgStep >= 0.4) {
    confidence = Math.min(confidence, 0.8);
  }
  if (!hasAudio) {
    confidence = Math.min(confidence, 0.45);
  }
  if (frameStates.some((f) => f.state === 'LOW')) {
    confidence -= 0.08;
  }
  if (bgmPresent) {
    confidence -= 0.05;
  }
  confidence = round3(Math.max(0.1, Math.min(1, confidence)));

  return {
    ok: action !== 'reject',
    action,
    hasEmptyTail,
    deadTailStartSec,
    deadTailDurationSec,
    deadTailRatio,
    suggestedOutSec,
    savedSec,
    confidence,
    frameStates,
    rejectReasons,
    warnings,
  };
}

/**
 * 将 buildThreeBeats 输出编译为带行内声音锚点的可执行提示词，不包含“延续/无对白”字面。
 */
export function compileThreeBeatPrompt(segment = {}) {
  const beats = buildThreeBeats(segment);
  const headerParts = [];
  if (cleanStr(segment.scene)) headerParts.push(`场景：${sanitizeBeatText(segment.scene)}`);
  if (cleanStr(segment.camera)) headerParts.push(`景别：${sanitizeBeatText(segment.camera)}`);
  const lines = [];
  if (headerParts.length > 0) lines.push(headerParts.join(' | '));
  for (const beat of beats) {
    const t0 = beat.startSec.toFixed(1);
    const t1 = beat.endSec.toFixed(1);
    const dlgSegment = beat.dialogue ? ` 对白：「${beat.dialogue}」` : '';
    lines.push(`[${t0}s-${t1}s] 动作：${beat.action} [声音锚点：${beat.sound}]${dlgSegment}`);
  }
  return sanitizeBeatText(lines.join('\n'));
}
