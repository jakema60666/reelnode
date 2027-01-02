/**
 * Blind story review input builder + deterministic pre-checks.
 *
 * A reviewer (human or model) judging story quality must not see engineering
 * metadata — prompts, asset paths, hashes, model names, QC scores — because
 * that anchors the verdict on production effort instead of what a cold
 * viewer actually experiences. stripBlindStory whitelists only viewer-facing
 * material (cast, place, visible action, spoken lines) and scrubs embedded
 * engineering tokens from the text itself.
 *
 * auditBlindStory adds cheap deterministic pre-checks on the stripped
 * material: exposition dumping, opening/ending hooks, talking-head streaks,
 * and show-don't-tell (abstract emotion stated without visible action, or a
 * premise term spoken before it is ever shown).
 */

export const BLIND_STORY_SCHEMA = 'blind-story/v1';

export const BLIND_REVIEW_DIMENSIONS = Object.freeze([
  Object.freeze({ id: 'hookStrength', label: '开场钩子' }),
  Object.freeze({ id: 'motivationCausality', label: '动机与因果' }),
  Object.freeze({ id: 'dialogueNaturalness', label: '对白自然度' }),
  Object.freeze({ id: 'pacingEscalation', label: '节奏与升级' }),
  Object.freeze({ id: 'episodeArc', label: '单集弧线与结尾钩' }),
  Object.freeze({ id: 'showDontTell', label: '演出来而非说出来' }),
]);

export const BLIND_ISSUE_CODES = Object.freeze({
  EXPOSITION_DUMP: 'EXPOSITION_DUMP',
  OPENING_HOOK_WEAK: 'OPENING_HOOK_WEAK',
  ENDING_HOOK_MISSING: 'ENDING_HOOK_MISSING',
  TALKING_HEAD_STREAK: 'TALKING_HEAD_STREAK',
  TELL_NOT_SHOW: 'TELL_NOT_SHOW',
  PREMISE_SPOKEN_BEFORE_SHOWN: 'PREMISE_SPOKEN_BEFORE_SHOWN',
  EMPTY_STORY: 'EMPTY_STORY',
});

// Generic signal lexicons of our own; projects may replace any list via
// options.lexicon so genre-specific wording stays project-side.
export const DEFAULT_BLIND_LEXICON = Object.freeze({
  expositionMarkers: Object.freeze(['所谓', '其实真相', '你要知道', '听好了', '规矩就是', '自古以来', '众所周知', '简单来说', '换句话说']),
  hookMarkers: Object.freeze(['危机', '追赶', '逃跑', '抢夺', '倒计时', '失踪', '敲门声', '警报', '崩塌', '刺杀', '绑架', '爆炸', '血迹', '求救', '拦住', '跪下', '逼问', '欺骗']),
  concreteActionMarkers: Object.freeze(['推开', '拉住', '握紧', '拔出', '递给', '塞进', '抬起', '转身', '迈步', '跪下', '倒下', '冲向', '挡住', '接住', '扔出', '捧起', '点亮', '挥动', '碎裂', '后退', '跃起', '扶住', '抱住', '伸手', '举起', '放下', '点头', '摇头', '闭眼', '低头', '攥紧', '砸向', '劈下']),
  abstractEmotionMarkers: Object.freeze(['感到悲伤', '内心痛苦', '十分愤怒', '非常害怕', '充满绝望', '无比幸福', '深感愧疚', '心如死灰', '五味杂陈', '百感交集']),
});

function cleanStr(v) {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

function toList(v) {
  if (v == null) return [];
  return Array.isArray(v) ? v : [v];
}

/**
 * Scrub engineering tokens embedded in otherwise viewer-facing text:
 * asset references, URLs, file paths, hashes, prompt scaffolding.
 */
export function scrubEngineeringText(text) {
  return String(text || '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\b[\w./-]+\.(?:png|jpe?g|webp|mp4|mov|wav|mp3|json|md)\b/gi, '')
    .replace(/\b[0-9a-f]{16,}\b/gi, '')
    .replace(/[@#]?(?:图|image|img|ref)\s*\d+/gi, '')
    .replace(/\[(?:prompt|提示词|seed|model|模型)[^\]]*\]/gi, '')
    .replace(/(?:prompt|提示词|negative prompt)\s*[:：][^。；;\n]*/gi, '')
    .replace(/\[\s*\]|【\s*】|\(\s*\)|（\s*）/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function normalizeCast(input) {
  const raw = input?.cast || input?.characters || input?.characterBible || input?.bible || [];
  const entries = Array.isArray(raw) ? raw : Object.entries(raw).map(([name, v]) => ({ name, ...(v || {}) }));
  return entries
    .map((c) => {
      if (typeof c === 'string') return { name: cleanStr(c), role: '' };
      return {
        name: cleanStr(c?.name || c?.id),
        role: scrubEngineeringText(cleanStr(c?.role || c?.ageStage || c?.description).slice(0, 60)),
      };
    })
    .filter((c) => c.name);
}

function normalizeBlindShots(input) {
  const raw = Array.isArray(input) ? input : (input?.shots || input?.scenes || input?.beats || []);
  return (Array.isArray(raw) ? raw : []).map((shot, index) => {
    const s = shot && typeof shot === 'object' ? shot : {};
    const spoken = [];
    for (const line of toList(s.dialogueLines || s.dialogues)) {
      if (typeof line === 'string' && line.trim()) spoken.push({ speaker: cleanStr(s.speaker) || '角色', text: scrubEngineeringText(line) });
      else if (line && cleanStr(line.text || line.dialogue || line.line)) {
        spoken.push({
          speaker: cleanStr(line.speaker) || cleanStr(s.speaker) || '角色',
          text: scrubEngineeringText(line.text || line.dialogue || line.line),
        });
      }
    }
    if (spoken.length === 0 && cleanStr(s.dialogue)) {
      spoken.push({ speaker: cleanStr(s.speaker) || '角色', text: scrubEngineeringText(s.dialogue) });
    }
    const actionParts = [cleanStr(s.action), cleanStr(s.visualAction), cleanStr(s.text), cleanStr(s.description)]
      .map(scrubEngineeringText)
      .filter(Boolean);
    const action = [...new Set(actionParts)].join(' ');
    return {
      index: index + 1,
      location: scrubEngineeringText(cleanStr(s.location || s.zone || s.sceneContext?.location)),
      durationSec: Number.isFinite(Number(s.durationSec ?? s.duration)) ? Number(s.durationSec ?? s.duration) : 0,
      action,
      spoken: spoken.filter((l) => l.text),
      narration: scrubEngineeringText(cleanStr(s.narration)),
    };
  });
}

function fnvDigest(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * Build the blind review payload: whitelist only, engineering metadata gone.
 * @returns {{schema, title, genre, cast, shotCount, totalDurationSec, shots, text, digest}}
 */
export function stripBlindStory(input = {}, options = {}) {
  const title = scrubEngineeringText(cleanStr(input?.title || input?.episodeTitle || input?.episode?.title));
  const genre = cleanStr(input?.genre || input?.episode?.genre);
  const cast = normalizeCast(input);
  const shots = normalizeBlindShots(input);
  const totalDurationSec = Math.round(shots.reduce((sum, s) => sum + s.durationSec, 0) * 100) / 100;

  const lines = [];
  if (title) lines.push(`剧名：${title}`);
  if (genre) lines.push(`题材：${genre}`);
  lines.push(`总镜数：${shots.length}`);
  if (cast.length) {
    lines.push('主要人物：');
    for (const c of cast) lines.push(c.role ? `- ${c.name}：${c.role}` : `- ${c.name}`);
  }
  lines.push('', '逐镜流水（仅画面事件与声音台词）：');
  for (const shot of shots) {
    const spokenText = [
      ...shot.spoken.map((l) => `${l.speaker}：「${l.text}」`),
      ...(shot.narration ? [`旁白：「${shot.narration}」`] : []),
    ].join(' / ') || '（无对白）';
    const loc = shot.location ? ` | 场景：${shot.location}` : '';
    const dur = shot.durationSec ? ` | ${shot.durationSec.toFixed(1)}s` : '';
    lines.push(`[${String(shot.index).padStart(2, '0')}${dur}${loc}] 画面：${shot.action || '（无画面描述）'} | 声音：${spokenText}`);
  }
  const text = lines.join('\n');
  return {
    schema: BLIND_STORY_SCHEMA,
    title,
    genre,
    cast,
    shotCount: shots.length,
    totalDurationSec,
    shots,
    text,
    digest: fnvDigest(text),
  };
}

export const buildBlindStoryInput = stripBlindStory;

function resolveLexicon(options = {}) {
  const lexicon = {};
  for (const key of Object.keys(DEFAULT_BLIND_LEXICON)) {
    lexicon[key] = Array.isArray(options.lexicon?.[key])
      ? options.lexicon[key].map(cleanStr).filter(Boolean)
      : [...DEFAULT_BLIND_LEXICON[key]];
  }
  return lexicon;
}

function mentionsAny(text, terms) {
  return terms.some((term) => term && text.includes(term));
}

function spokenChars(text) {
  return [...String(text || '').replace(/[\s，。！？；：、,.!?;:…—]/g, '')].length;
}

/**
 * Deterministic pre-checks on blind material. Accepts either a raw script
 * (stripped internally) or an already-stripped payload.
 */
export function auditBlindStory(input = {}, options = {}) {
  const blind = input?.schema === BLIND_STORY_SCHEMA && Array.isArray(input.shots)
    ? input
    : stripBlindStory(input, options);
  const lexicon = resolveLexicon(options);
  const findings = [];
  const add = (code, severity, shotIndex, message, suggestion, details = {}) => {
    findings.push({ code, severity, shotIndex: shotIndex ?? null, message, suggestion, ...details });
  };
  const shots = blind.shots;

  if (shots.length === 0) {
    add(BLIND_ISSUE_CODES.EMPTY_STORY, 'error', null, '盲审输入为空，没有任何镜头', '提供完整镜头序列再盲审。');
    return { schema: BLIND_STORY_SCHEMA, ok: false, findings, metrics: {}, blind };
  }

  // Exposition dumping: long lecture-like lines dominating the dialogue.
  const allLines = shots.flatMap((s) => s.spoken.map((l) => ({ shotIndex: s.index, ...l })));
  const longLineChars = options.longLineChars ?? 24;
  const expositionLines = allLines.filter(
    (l) => spokenChars(l.text) >= longLineChars || mentionsAny(l.text, lexicon.expositionMarkers),
  );
  const expositionRatio = allLines.length ? expositionLines.length / allLines.length : 0;
  const avgDialogueChars = allLines.length
    ? Math.round((allLines.reduce((sum, l) => sum + spokenChars(l.text), 0) / allLines.length) * 10) / 10
    : 0;
  if (allLines.length >= 6 && expositionRatio >= (options.expositionRatioLimit ?? 0.5)) {
    add(BLIND_ISSUE_CODES.EXPOSITION_DUMP, 'warning', expositionLines[0].shotIndex,
      `${expositionLines.length}/${allLines.length} 句对白偏长或呈说教倾泻，靠嘴交代设定`,
      '把设定拆进可见动作与短促交锋，单句压到带目的与潜台词。',
      { shotIndexes: expositionLines.slice(0, 8).map((l) => l.shotIndex) });
  }

  // Talking-head streaks: dialogue with no visible physical action.
  const streakLimit = options.talkingHeadLimit ?? 4;
  let streak = [];
  const flushStreak = () => {
    if (streak.length >= streakLimit) {
      add(BLIND_ISSUE_CODES.TALKING_HEAD_STREAK, streak.length >= streakLimit + 2 ? 'error' : 'warning',
        streak[0], `连续 ${streak.length} 镜只有对白、没有可见物理动作`,
        '把说辞拆入道具动作、位移，或插入无对白反应拍。',
        { shotRange: [streak[0], streak[streak.length - 1]] });
    }
    streak = [];
  };
  for (const shot of shots) {
    const hasSpoken = shot.spoken.length > 0 || Boolean(shot.narration);
    const hasAction = mentionsAny(shot.action, lexicon.concreteActionMarkers);
    if (hasSpoken && !hasAction) streak.push(shot.index);
    else flushStreak();
  }
  flushStreak();

  // Hooks: opening (first 3) and ending (last 2).
  const hookText = (list) => list.map((s) => `${s.action} ${s.spoken.map((l) => l.text).join(' ')} ${s.narration}`).join(' ');
  const hasHookSignal = (text) => mentionsAny(text, lexicon.hookMarkers) || /[？?！!]/.test(text);
  const openingHook = hasHookSignal(hookText(shots.slice(0, 3)));
  const endingHook = hasHookSignal(hookText(shots.slice(-2)));
  if (shots.length >= 8 && !openingHook) {
    add(BLIND_ISSUE_CODES.OPENING_HOOK_WEAK, 'warning', 1,
      '前三镜没有危机、冲突或悬念信号，冷启动观众难以入戏',
      '在前三镜置入具体威胁、受损物证、紧迫时限或正面冲突句。');
  }
  if (shots.length >= 8 && !endingHook) {
    add(BLIND_ISSUE_CODES.ENDING_HOOK_MISSING, 'warning', shots[shots.length - 1].index,
      '结尾两镜没有悬念或未决冲突信号，缺少追看钩子',
      '以未决问题、反转信息或迫近危机收尾。');
  }

  // Show-don't-tell: abstract emotion stated with no concrete action.
  const tellShots = shots.filter(
    (s) => mentionsAny(`${s.action} ${s.narration}`, lexicon.abstractEmotionMarkers)
      && !mentionsAny(s.action, lexicon.concreteActionMarkers),
  );
  for (const shot of tellShots) {
    add(BLIND_ISSUE_CODES.TELL_NOT_SHOW, 'warning', shot.index,
      `第 ${shot.index} 镜用抽象情绪词交代状态，画面没有可见动作承载`,
      '改成可拍的动作、道具反应或身体细节。');
  }

  // Premise terms must be shown before they are spoken.
  for (const entry of toList(options.premiseTerms)) {
    const term = typeof entry === 'string' ? entry : cleanStr(entry?.term);
    if (!term) continue;
    const firstSpoken = shots.find((s) => s.spoken.some((l) => l.text.includes(term)) || s.narration.includes(term));
    const firstShown = shots.find(
      (s) => s.action.includes(term) && mentionsAny(s.action, lexicon.concreteActionMarkers),
    );
    if (firstSpoken && (!firstShown || firstShown.index > firstSpoken.index)) {
      add(BLIND_ISSUE_CODES.PREMISE_SPOKEN_BEFORE_SHOWN, 'error', firstSpoken.index,
        `核心词「${term}」在第 ${firstSpoken.index} 镜先被说出，${firstShown ? `到第 ${firstShown.index} 镜才演示` : '且从未被画面演示'}`,
        '把视觉演示镜调到首次提及之前或同镜先演后说。', { term });
    }
  }

  const errors = findings.filter((f) => f.severity === 'error');
  return {
    schema: BLIND_STORY_SCHEMA,
    ok: errors.length === 0,
    findings,
    metrics: {
      shotCount: shots.length,
      dialogueLines: allLines.length,
      avgDialogueChars,
      expositionRatio: Math.round(expositionRatio * 1000) / 1000,
      openingHook,
      endingHook,
      tellNotShowCount: tellShots.length,
    },
    blind,
  };
}

/** Reviewer prompt over blind material only, with a strict JSON verdict spec. */
export function buildBlindReviewPrompt(input = {}, options = {}) {
  const blind = input?.schema === BLIND_STORY_SCHEMA && input.text ? input : stripBlindStory(input, options);
  const dimensions = BLIND_REVIEW_DIMENSIONS.map((d) => `${d.id}（${d.label}）`).join('、');
  return [
    '你是严格的短剧剧本评审，同时扮演第一次看的陌生观众。',
    '下面只有剥离了制作元数据的逐镜剧本：只凭画面事件与台词判断看不看得懂、信不信服、好不好看。',
    '出现以下任一问题必须判 failed：人物动机不成立；靠台词念设定说明书；前三镜无危机钩子；站桩对白流水账；核心冲突没有代价与余波。',
    `逐维打分（0 到 1）：${dimensions}。`,
    '只输出 JSON：{"decision":"passed|warning|failed","scores":{六个维度 id 各填 0 到 1},"summary":"一句话指出成色或最大硬伤","blockingIssues":[{"shotRange":[1,3],"issue":"观众哪里看不懂或觉得假","fix":"怎么改戏"}],"warnings":[]}',
    '',
    blind.text,
  ].join('\n');
}
