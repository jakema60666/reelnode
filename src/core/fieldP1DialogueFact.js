/**
 * ReelNode - src/core/fieldP1DialogueFact.js
 * 字段分镜 P1-A：台词拟人化（C28a-c / ADDRESS_LEDGER 称呼账本）、
 * 事实权威链（五分类 / 未登记关键设定 / 删减审计 / 全篇角色证据扫描）、
 * 第 1 集首 10 秒（爆点 / 处境 / 行动问题 / WHY_NOW + 先局部兑现再钩）。
 *
 * 纯函数、零依赖、确定性：只做校验与中文报告，不改写台词、不臆造缺失字段。
 * 输入字段宽容可选：缺字段按「未提供」处理并在报告中如实分级，不猜测补全。
 * 规则提炼自字段分镜规范的文本规则（零抄码）：称呼四要素与台账、书面→口语
 * 分题材、撒碎屑四法、同口吻识别、事实五分类、删减审计、首 10 秒四要素。
 */

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------

export const FACT_CLASSIFICATIONS = Object.freeze([
  'FACT',
  'INFERENCE',
  'ASSUMPTION',
  'USER_OVERRIDE',
  'OPEN_ITEM',
]);

/** 未登记即新增必报错的关键设定类别（身份/能力/证据/关系/胜负/谜底）。 */
export const KEY_SETTING_KINDS = Object.freeze([
  'identity',
  'ability',
  'evidence',
  'relationship',
  'outcome',
  'mystery_answer',
]);

const KEY_KIND_ALIASES = new Map([
  ['identity', 'identity'], ['身份', 'identity'],
  ['ability', 'ability'], ['power', 'ability'], ['能力', 'ability'], ['金手指', 'ability'],
  ['evidence', 'evidence'], ['证据', 'evidence'],
  ['relationship', 'relationship'], ['relation', 'relationship'], ['关系', 'relationship'],
  ['outcome', 'outcome'], ['胜负', 'outcome'], ['结局胜负', 'outcome'],
  ['mystery_answer', 'mystery_answer'], ['mystery', 'mystery_answer'],
  ['谜底', 'mystery_answer'], ['真相', 'mystery_answer'],
]);

const KEY_KIND_LABEL = Object.freeze({
  identity: '身份', ability: '能力', evidence: '证据',
  relationship: '关系', outcome: '胜负', mystery_answer: '谜底',
});

/** 现代剧强书面/公文腔标记：出现即报（C28a）。 */
const MODERN_STRONG_WRITTEN = Object.freeze([
  '综上所述', '由此可见', '鉴于此', '特此', '特兹', '现将', '请予', '经研究决定',
  '切实落实', '落实到位', '相关部门', '据悉', '务必', '予以', '进行处理',
  '开展工作', '进一步加强', '高度重视', '确保完成', '不言而喻', '显而易见',
]);

/** 现代剧书面连接词：单处可能是口语习惯，同一句堆叠 ≥2 处才报（C28a）。 */
const MODERN_WEAK_WRITTEN = Object.freeze([
  '因此', '然而', '此外', '是否', '以及', '关于', '对于', '通过', '由于',
  '从而', '进而', '同时', '并且', '或者', '如果说', '所谓', '其实质',
]);

/** 古装/年代剧现代词混入：出现即报；文言简炼（之乎者也类）不在此列、不报。 */
const PERIOD_MODERN_WORDS = Object.freeze([
  '经济损失', '逻辑漏洞', '情绪价值', '性价比', '内卷', '打卡', '手机',
  '电脑', '网络', '互联网', '视频', '电话', '数据', '项目', '公司',
  '逻辑', '效率', '成本', '市场', '客户', '方案', '流程', '管理',
  'OK', 'ok', 'KPI', 'PPT',
]);

/** 语气词/垫词：口语颗粒（撒碎屑之四）。 */
const PARTICLE_RE = /[啊呀呢吧嘛哦嗯哎唉嘿哈哟喂啦咯嘛呗]/g;

/** 打断/掉尾标记（撒碎屑之一、二）。 */
const INTERRUPT_RE = /(——|—{1,2}|…{1,2}|\.{3,}|被打断|话未说完|戛然而止)/;

/** 重复碎屑（撒碎屑之三）：叠字口吃式重复，如「不不」「我我」「等等」。 */
const REPEAT_RE = /([一-鿿])\1(?=[，。！？、…—\s]|$)|([一-鿿]{2})[，、…—]\2/;

export const FIELD_P1_DIALOGUE_FACT_EXPORTS = Object.freeze([
  'validateDialogueNaturalization',
  'validateAddressLedger',
  'validateFactChain',
  'validateOpeningHook',
  'validateFieldP1DialogueFact',
  'formatFieldP1DialogueFactReport',
  'FACT_CLASSIFICATIONS',
  'KEY_SETTING_KINDS',
]);

// ---------------------------------------------------------------------------
// 通用小工具
// ---------------------------------------------------------------------------

function str(v) {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

function arr(v) {
  return Array.isArray(v) ? v : [];
}

function firstStr(obj, keys) {
  for (const k of keys) {
    const s = str(obj?.[k]);
    if (s) return s;
  }
  return '';
}

function issue(code, severity, message, extra = {}) {
  return { code, severity, message, ...extra };
}

function summarize(issues, summary = {}) {
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  return {
    ok: errors.length === 0,
    status: errors.length ? 'fail' : warnings.length ? 'warn' : 'pass',
    errors,
    warnings,
    issues,
    summary: { errorCount: errors.length, warningCount: warnings.length, ...summary },
  };
}

function charLen(text) {
  return [...str(text).replace(/\s/g, '')].length;
}

function normalizeGenre(raw) {
  const g = str(raw).toLowerCase();
  if (!g) return 'unknown';
  if (/(period|ancient|historical|古装|古代|年代|仙侠|武侠|宫廷|民国)/.test(g)) return 'period';
  if (/(modern|contemporary|现代|都市|悬疑|职场|校园)/.test(g)) return 'modern';
  return 'unknown';
}

// ---------------------------------------------------------------------------
// 1a. ADDRESS_LEDGER 称呼账本
// ---------------------------------------------------------------------------

function normalizeLedgerEntries(input) {
  const raw = Array.isArray(input)
    ? input
    : arr(input?.ledger || input?.entries || input?.addressLedger || input?.ADDRESS_LEDGER);
  return raw.filter((e) => e && typeof e === 'object').map((e, idx) => ({
    index: idx,
    speaker: firstStr(e, ['speaker', 'from', 'caller', 'character']),
    target: firstStr(e, ['target', 'to', 'addressee']),
    address: firstStr(e, ['address', 'addressNow', 'address_now', 'current', 'currentAddress']),
    stage: firstStr(e, ['stage', 'relationStage', 'relationshipStage', 'phase']) || '未标注阶段',
    trigger: firstStr(e, ['trigger', 'triggerEvent', 'changeTrigger', 'event']),
    forbidden: arr(e.forbidden).map(str).filter(Boolean),
    previousAddress: firstStr(e, ['previousAddress', 'previous', 'addressBefore']),
    // 行为/关系事件是否真的推进：显式 false 才判 ADDRESS_ONLY_SHIFT，不臆造。
    behaviorChanged: e.behaviorChanged ?? e.hasBehaviorChange ?? e.relationshipEvent ?? e.eventAdvanced,
    addressOnlyShift: e.addressOnlyShift === true,
    sharedAddressOk: e.sharedAddressOk === true || e.distinguishExempt === true,
  }));
}

function normalizeAddressUsages(input) {
  const raw = Array.isArray(input) ? [] : arr(input?.usages || input?.addressUsages);
  return raw.filter((e) => e && typeof e === 'object').map((e, idx) => ({
    index: idx,
    speaker: firstStr(e, ['speaker', 'from', 'caller']),
    target: firstStr(e, ['target', 'to', 'addressee']),
    addressUsed: firstStr(e, ['addressUsed', 'address', 'used']),
    stage: firstStr(e, ['stage', 'relationStage', 'phase']),
  }));
}

/**
 * 称呼账本校验：
 * - 同一说话人对同一对象、同一关系阶段称呼必须稳定（漂移 = error）；
 * - 跨阶段改称呼必须有 trigger 事件（无 trigger = error）；
 * - forbidden 称呼出现（账本内或实际用法）= error；
 * - 不同角色对同一对象用同一称呼、无区分 = warning；
 * - 只改称呼不改行为/关系事件 = ADDRESS_ONLY_SHIFT warning。
 */
export function validateAddressLedger(input = {}) {
  const entries = normalizeLedgerEntries(input);
  const usages = normalizeAddressUsages(input);
  const issues = [];

  if (!entries.length) {
    issues.push(issue('ADDRESS_LEDGER_EMPTY', 'warning',
      '称呼账本为空或未提供：无法校验称呼稳定性（未臆造默认称呼）。'));
    return summarize(issues, { entryCount: 0, usageCount: usages.length });
  }

  for (const e of entries) {
    if (!e.speaker || !e.target || !e.address) {
      issues.push(issue('ADDRESS_LEDGER_INCOMPLETE', 'error',
        `账本第 ${e.index + 1} 条字段不全（说话人/对象/当前称呼缺一不可）：` +
        `speaker=「${e.speaker || '缺'}」 target=「${e.target || '缺'}」 address=「${e.address || '缺'}」。`,
        { index: e.index }));
      continue;
    }
    if (e.forbidden.includes(e.address)) {
      issues.push(issue('FORBIDDEN_ADDRESS', 'error',
        `${e.speaker} 对 ${e.target} 在「${e.stage}」阶段的称呼「${e.address}」命中 forbidden 禁用称呼。`,
        { speaker: e.speaker, target: e.target, address: e.address, stage: e.stage }));
    }
    if (e.addressOnlyShift || (e.previousAddress && e.previousAddress !== e.address && e.behaviorChanged === false)) {
      issues.push(issue('ADDRESS_ONLY_SHIFT', 'warning',
        `${e.speaker} 对 ${e.target} 的称呼由「${e.previousAddress || '旧称呼'}」改为「${e.address}」，` +
        '但无行为/关系事件推进：称呼是体温计不是推进器，只改称呼不算关系升级（ADDRESS_ONLY_SHIFT）。',
        { speaker: e.speaker, target: e.target, address: e.address }));
    }
  }

  // 同关系阶段稳定性 + 跨阶段变化须 trigger（按账本顺序逐对核对）。
  const byPair = new Map();
  for (const e of entries) {
    if (!e.speaker || !e.target || !e.address) continue;
    const key = `${e.speaker}→${e.target}`;
    if (!byPair.has(key)) byPair.set(key, []);
    byPair.get(key).push(e);
  }
  for (const [pair, list] of byPair) {
    const byStage = new Map();
    for (const e of list) {
      if (!byStage.has(e.stage)) byStage.set(e.stage, new Set());
      byStage.get(e.stage).add(e.address);
    }
    for (const [stage, set] of byStage) {
      if (set.size > 1) {
        issues.push(issue('ADDRESS_UNSTABLE_SAME_STAGE', 'error',
          `${pair} 在同一关系阶段「${stage}」出现 ${set.size} 种称呼（${[...set].join(' / ')}），同阶段必须稳定。`,
          { pair, stage, addresses: [...set] }));
      }
    }
    for (let i = 1; i < list.length; i += 1) {
      const prev = list[i - 1];
      const cur = list[i];
      if (cur.address !== prev.address && cur.stage !== prev.stage && !cur.trigger) {
        issues.push(issue('ADDRESS_CHANGE_WITHOUT_TRIGGER', 'error',
          `${pair} 称呼由「${prev.address}」（${prev.stage}）变为「${cur.address}」（${cur.stage}），` +
          '但未登记触发事件 trigger：称呼变化必须有事件触发并入账。',
          { pair, from: prev.address, to: cur.address }));
      }
      if (cur.address !== prev.address && cur.trigger && cur.behaviorChanged === false
        && !cur.addressOnlyShift && !cur.previousAddress) {
        issues.push(issue('ADDRESS_ONLY_SHIFT', 'warning',
          `${pair} 称呼由「${prev.address}」变为「${cur.address}」（trigger：${cur.trigger}），` +
          '但标注无行为/关系事件推进（ADDRESS_ONLY_SHIFT）。',
          { pair, from: prev.address, to: cur.address }));
      }
    }
  }

  // 不同角色对同一对象称呼区分度。
  const byTarget = new Map();
  for (const e of entries) {
    if (!e.speaker || !e.target || !e.address || e.sharedAddressOk) continue;
    const key = `${e.target}|${e.address}`;
    if (!byTarget.has(key)) byTarget.set(key, new Set());
    byTarget.get(key).add(e.speaker);
  }
  for (const [key, speakers] of byTarget) {
    if (speakers.size > 1) {
      const [target, address] = key.split('|');
      issues.push(issue('ADDRESS_NOT_DISTINGUISHED', 'warning',
        `${[...speakers].join('、')} 对 ${target} 都称「${address}」：不同角色对同一对象称呼应有区分，` +
        '称呼是关系位置的免费标记。',
        { target, address, speakers: [...speakers] }));
    }
  }

  // 实际用法对账：forbidden 命中 error；与账本阶段称呼不符 warning。
  for (const u of usages) {
    if (!u.speaker || !u.target || !u.addressUsed) continue;
    const matched = entries.filter((e) => e.speaker === u.speaker && e.target === u.target);
    // forbidden 是阶段内的禁令：用法标注了阶段就只查该阶段条目，
    // 早期阶段禁用、后期阶段已转正的称呼不误报。
    const scoped = u.stage ? matched.filter((e) => e.stage === u.stage) : matched;
    if (scoped.some((e) => e.forbidden.includes(u.addressUsed))
      && !scoped.some((e) => e.address === u.addressUsed)) {
      issues.push(issue('FORBIDDEN_ADDRESS', 'error',
        `实际台词中 ${u.speaker} 对 ${u.target} 使用了 forbidden 称呼「${u.addressUsed}」。`,
        { speaker: u.speaker, target: u.target, address: u.addressUsed }));
      continue;
    }
    const stageEntry = u.stage ? matched.find((e) => e.stage === u.stage) : null;
    const expected = stageEntry || (!u.stage && matched.length === 1 ? matched[0] : null);
    if (expected && expected.address !== u.addressUsed) {
      issues.push(issue('ADDRESS_USAGE_DRIFT', 'warning',
        `实际台词中 ${u.speaker} 对 ${u.target} 称「${u.addressUsed}」，与账本「${expected.stage}」阶段称呼「${expected.address}」不符。`,
        { speaker: u.speaker, target: u.target, addressUsed: u.addressUsed, expected: expected.address }));
    }
  }

  return summarize(issues, { entryCount: entries.length, usageCount: usages.length, pairCount: byPair.size });
}

// ---------------------------------------------------------------------------
// 1b. 台词拟人化 C28a-c：书面→口语 / 同口吻 / 撒碎屑
// ---------------------------------------------------------------------------

function normalizeDialogueLines(input) {
  const raw = Array.isArray(input)
    ? input
    : arr(input?.dialogues || input?.lines || input?.dialogueLines);
  return raw.map((item, idx) => {
    if (typeof item === 'string') {
      const m = /^\s*([^：:]{1,16})[：:]\s*(.+)$/.exec(item);
      return m
        ? { index: idx, speaker: m[1].trim(), text: m[2].trim(), tags: [] }
        : { index: idx, speaker: '', text: item.trim(), tags: [] };
    }
    const o = item && typeof item === 'object' ? item : {};
    return {
      index: idx,
      speaker: firstStr(o, ['speaker', 'character', 'name']),
      text: firstStr(o, ['text', 'dialogue', 'line', 'content']),
      genre: firstStr(o, ['genre', '题材']),
      tags: [...arr(o.tags), ...arr(o.annotations)].map(str),
      sceneType: firstStr(o, ['sceneType', 'type', 'annotation', 'note']),
      exempt: o.exempt === true || o.naturalizationExempt === true,
    };
  }).filter((l) => l.text);
}

function isExemptLine(line) {
  if (line.exempt) return true;
  const marks = [...line.tags, line.sceneType || ''].join(' ');
  return /(宣判|静场|压迫|长镜头静场|刻意书面)/.test(marks)
    || /【[^】]*(宣判|静场)[^】]*】/.test(line.text);
}

function fragmentKinds(text) {
  const kinds = [];
  if (INTERRUPT_RE.test(text)) kinds.push('打断/掉尾');
  if (REPEAT_RE.test(text)) kinds.push('重复');
  if ((text.match(PARTICLE_RE) || []).length > 0) kinds.push('语气词');
  return kinds;
}

function speakerProfile(lines) {
  const texts = lines.map((l) => l.text);
  const sentences = texts.flatMap((t) => t.split(/[。！？!?；;]/).filter((s) => s.trim()));
  const totalChars = texts.reduce((n, t) => n + charLen(t), 0);
  const particles = texts.reduce((n, t) => n + (t.match(PARTICLE_RE) || []).length, 0);
  const questions = texts.filter((t) => /[？?]/.test(t)).length;
  const exclaims = texts.filter((t) => /[！!]/.test(t)).length;
  return {
    lineCount: lines.length,
    totalChars,
    avgSentenceLen: sentences.length ? totalChars / sentences.length : totalChars,
    particleRate: totalChars ? particles / totalChars : 0,
    questionRate: lines.length ? questions / lines.length : 0,
    exclaimRate: lines.length ? exclaims / lines.length : 0,
  };
}

/**
 * 台词拟人化校验（C28a-c）：
 * - C28a 书面→口语分题材：现代查书面连接词堆叠/公文腔；古装查现代词混入，
 *   文言简炼不报；题材未提供则不臆造、跳过题材专属词表。
 * - C28b 长对白（单句台词 ≥40 字）全无碎屑（打断/掉尾/重复/语气词）= warning；
 *   宣判/静场标注豁免。
 * - C28c 单句 ≥20 字且句内无停顿标点 = warning。
 * - 同口吻：多说话人句长/句式/语气词率高度趋同 = warning。
 * - 输入对象带 addressLedger 时一并合并称呼账本校验结果。
 */
export function validateDialogueNaturalization(input = {}, options = {}) {
  const lines = normalizeDialogueLines(input);
  const genre = normalizeGenre(options.genre || (Array.isArray(input) ? '' : input?.genre));
  const issues = [];
  let exemptCount = 0;

  if (!lines.length) {
    issues.push(issue('DIALOGUE_EMPTY', 'warning', '未提供台词行：无法做拟人化校验（未臆造台词）。'));
  }

  for (const line of lines) {
    if (isExemptLine(line)) { exemptCount += 1; continue; }
    const lineGenre = normalizeGenre(line.genre) !== 'unknown' ? normalizeGenre(line.genre) : genre;
    const who = line.speaker ? `${line.speaker}：` : `第 ${line.index + 1} 句：`;

    if (lineGenre === 'modern') {
      const strong = MODERN_STRONG_WRITTEN.filter((w) => line.text.includes(w));
      if (strong.length) {
        issues.push(issue('OFFICIALESE_TONE', 'warning',
          `${who}现代题材台词含公文腔/强书面标记「${strong.join('、')}」，像念说明书（C28a）。`,
          { rule: 'C28a', index: line.index, speaker: line.speaker, hits: strong }));
      }
      // 弱连接词按句统计堆叠：多句各含一个常见词不算书面腔。
      const weak = line.text.split(/[。！？!?；;]/)
        .map((sent) => MODERN_WEAK_WRITTEN.filter((w) => sent.includes(w)))
        .sort((a, b) => b.length - a.length)[0] || [];
      if (weak.length >= 2) {
        issues.push(issue('WRITTEN_CONNECTIVES', 'warning',
          `${who}现代题材台词书面连接词堆叠「${weak.join('、')}」，口语里不会这样说话（C28a）。`,
          { rule: 'C28a', index: line.index, speaker: line.speaker, hits: weak }));
      }
    } else if (lineGenre === 'period') {
      const hits = PERIOD_MODERN_WORDS.filter((w) => line.text.includes(w));
      if (hits.length) {
        issues.push(issue('MODERN_WORD_IN_PERIOD', 'warning',
          `${who}古装/年代题材台词混入现代词「${hits.join('、')}」（C28a）；文言简炼本身不报。`,
          { rule: 'C28a', index: line.index, speaker: line.speaker, hits }));
      }
    }

    const len = charLen(line.text);
    if (len >= 40 && fragmentKinds(line.text).length === 0) {
      issues.push(issue('NO_SPEECH_FRAGMENTS', 'warning',
        `${who}长对白 ${len} 字全无碎屑（打断/掉尾/重复/语气词皆无），太干净不像人话（C28b）；` +
        '宣判/静场段请标注豁免。',
        { rule: 'C28b', index: line.index, speaker: line.speaker, length: len }));
    }
    for (const sent of line.text.split(/[。！？!?]/)) {
      const s = sent.trim();
      if (charLen(s) >= 20 && !/[，、；：,…—]/.test(s)) {
        issues.push(issue('LONG_SENTENCE_NO_PAUSE', 'warning',
          `${who}单句 ${charLen(s)} 字无任何停顿标点，一口气念完不喘气（C28c）。`,
          { rule: 'C28c', index: line.index, speaker: line.speaker, length: charLen(s) }));
        break;
      }
    }
  }

  // 同口吻检测：每人 ≥2 句、总字数 ≥30 才比较，避免小样本误报。
  const bySpeaker = new Map();
  for (const line of lines) {
    if (!line.speaker || isExemptLine(line)) continue;
    if (!bySpeaker.has(line.speaker)) bySpeaker.set(line.speaker, []);
    bySpeaker.get(line.speaker).push(line);
  }
  const profiles = [...bySpeaker.entries()]
    .map(([speaker, ls]) => ({ speaker, ...speakerProfile(ls) }))
    .filter((p) => p.lineCount >= 2 && p.totalChars >= 30);
  for (let i = 0; i < profiles.length; i += 1) {
    for (let j = i + 1; j < profiles.length; j += 1) {
      const a = profiles[i];
      const b = profiles[j];
      const lenRatio = Math.abs(a.avgSentenceLen - b.avgSentenceLen)
        / Math.max(a.avgSentenceLen, b.avgSentenceLen, 1);
      const particleDiff = Math.abs(a.particleRate - b.particleRate);
      const shapeDiff = Math.abs(a.questionRate - b.questionRate)
        + Math.abs(a.exclaimRate - b.exclaimRate);
      if (lenRatio <= 0.15 && particleDiff <= 0.02 && shapeDiff <= 0.25) {
        issues.push(issue('SAME_VOICE', 'warning',
          `${a.speaker} 与 ${b.speaker} 口吻高度趋同（句均长 ${a.avgSentenceLen.toFixed(1)} vs ${b.avgSentenceLen.toFixed(1)} 字、` +
          `语气词率 ${(a.particleRate * 100).toFixed(1)}% vs ${(b.particleRate * 100).toFixed(1)}%、问句/感叹句式接近）：` +
          '遮住名字认不出谁在说，须拉开句长、句式或语气词习惯。',
          { speakers: [a.speaker, b.speaker] }));
      }
    }
  }

  let addressSummary = null;
  if (!Array.isArray(input) && (input?.addressLedger || input?.ledger)) {
    const addr = validateAddressLedger({
      ledger: input.addressLedger || input.ledger,
      usages: input.addressUsages || input.usages,
    });
    issues.push(...addr.issues);
    addressSummary = addr.summary;
  }

  return summarize(issues, {
    lineCount: lines.length,
    speakerCount: bySpeaker.size,
    genre,
    exemptCount,
    ...(addressSummary ? { addressLedger: addressSummary } : {}),
  });
}

// ---------------------------------------------------------------------------
// 2. 事实权威链
// ---------------------------------------------------------------------------

function registryKeys(input) {
  const raw = arr(input?.registeredSettings || input?.registry || input?.registered);
  const keys = new Set();
  for (const item of raw) {
    if (typeof item === 'string') keys.add(item.trim());
    else if (item && typeof item === 'object') {
      for (const k of ['id', 'name', 'key', 'text', 'statement']) {
        const s = str(item[k]);
        if (s) keys.add(s);
      }
    }
  }
  return keys;
}

function keyKindOf(obj) {
  const raw = firstStr(obj, ['kind', 'settingKind', 'category', 'keyKind', 'type']);
  return KEY_KIND_ALIASES.get(raw) || KEY_KIND_ALIASES.get(raw.toLowerCase()) || '';
}

function isRegistered(obj, keys) {
  if (obj?.registered === true) return true;
  for (const k of ['id', 'name', 'key', 'text', 'statement', 'setting']) {
    const s = str(obj?.[k]);
    if (s && keys.has(s)) return true;
  }
  return false;
}

/**
 * 事实权威链校验：
 * - 五分类 FACT/INFERENCE/ASSUMPTION/USER_OVERRIDE/OPEN_ITEM，缺失/非法 = error；
 * - FACT 须有 sourceRef（无源事实 = error）；推断无依据、覆盖无批准人 = warning；
 * - 未登记关键设定（身份/能力/证据/关系/胜负/谜底）新增 = error；
 * - 删减审计：删关键事件/伏笔须理由+批准，否则 error；非关键删减无理由 = warning；
 * - 全篇角色证据扫描覆盖：源角色未登记（主角级 error / 次要 warning）、
 *   已登记但无证据（主角级 error / 次要 warning）。
 */
export function validateFactChain(input = {}) {
  const issues = [];
  const claims = arr(input?.claims || input?.facts || input?.items)
    .filter((c) => c && typeof c === 'object');
  const additions = arr(input?.additions || input?.newSettings || input?.addedSettings)
    .filter((c) => c && typeof c === 'object');
  const deletions = arr(input?.deletions || input?.deletionAudit || input?.removed)
    .filter((c) => c && typeof c === 'object');
  const sourceCharacters = arr(input?.sourceCharacters || input?.sourceCast)
    .filter((c) => c && typeof c === 'object');
  const registeredCharacters = arr(input?.registeredCharacters || input?.characterEvidence)
    .filter((c) => c && typeof c === 'object');
  const keys = registryKeys(input);

  if (!claims.length && !additions.length && !deletions.length && !sourceCharacters.length) {
    issues.push(issue('FACT_CHAIN_EMPTY', 'warning',
      '事实链为空或未提供（claims/additions/deletions/sourceCharacters 皆缺）：无法审计，未臆造事实。'));
    return summarize(issues, { claimCount: 0 });
  }

  const byClass = {};
  for (const [idx, claim] of claims.entries()) {
    const label = firstStr(claim, ['id', 'name']) || `第 ${idx + 1} 条`;
    const cls = str(claim.classification || claim.category || claim.factClass).toUpperCase();
    const sourceRef = firstStr(claim, ['sourceRef', 'source', 'evidenceRef', 'basis']);
    if (!FACT_CLASSIFICATIONS.includes(cls)) {
      issues.push(issue('FACT_CLASSIFICATION_INVALID', 'error',
        `${label} 分类「${cls || '缺失'}」不在五分类（${FACT_CLASSIFICATIONS.join('/')}）内。`,
        { index: idx, classification: cls || null }));
    } else {
      byClass[cls] = (byClass[cls] || 0) + 1;
      if (cls === 'FACT' && !sourceRef) {
        issues.push(issue('FACT_WITHOUT_SOURCE', 'error',
          `${label} 标为 FACT 但无 sourceRef：事实必须能指回来源，查无出处不得冒充事实。`,
          { index: idx }));
      }
      if (cls === 'INFERENCE' && !sourceRef) {
        issues.push(issue('INFERENCE_WITHOUT_BASIS', 'warning',
          `${label} 标为 INFERENCE 但未写推断依据（sourceRef/basis）。`, { index: idx }));
      }
      if (cls === 'USER_OVERRIDE' && !firstStr(claim, ['approvedBy', 'overrideBy', 'authorizedBy'])) {
        issues.push(issue('USER_OVERRIDE_WITHOUT_APPROVER', 'warning',
          `${label} 标为 USER_OVERRIDE 但未登记批准人，覆盖须留痕。`, { index: idx }));
      }
      if (cls === 'OPEN_ITEM' && claim.usedAsFact === true) {
        issues.push(issue('OPEN_ITEM_USED_AS_FACT', 'error',
          `${label} 是 OPEN_ITEM（材料无法回答）却被当作事实使用：不得选更戏剧化的版本冒充事实。`,
          { index: idx }));
      }
    }
    // claim 本身声明为新增关键设定时同样走未登记拦截。
    const kind = keyKindOf(claim);
    if (kind && claim.isNew === true && !isRegistered(claim, keys)) {
      issues.push(issue('UNREGISTERED_KEY_SETTING', 'error',
        `${label} 新增关键设定（${KEY_KIND_LABEL[kind]}）未登记：禁私造身份/能力/证据/关系/胜负/谜底，先登记再使用。`,
        { index: idx, kind }));
    }
  }

  for (const [idx, add] of additions.entries()) {
    const kind = keyKindOf(add);
    const label = firstStr(add, ['id', 'name', 'setting', 'text']) || `新增第 ${idx + 1} 项`;
    if (kind && !isRegistered(add, keys)) {
      issues.push(issue('UNREGISTERED_KEY_SETTING', 'error',
        `未登记关键设定新增：「${label}」（${KEY_KIND_LABEL[kind]}）不在登记表内，阻断。`,
        { index: idx, kind }));
    } else if (!kind && add.critical === true && !isRegistered(add, keys)) {
      issues.push(issue('UNREGISTERED_KEY_SETTING', 'error',
        `未登记关键设定新增：「${label}」标注 critical 但未登记，阻断。`, { index: idx }));
    }
  }

  for (const [idx, del] of deletions.entries()) {
    const label = firstStr(del, ['id', 'name', 'event', 'text']) || `删减第 ${idx + 1} 项`;
    const kindRaw = firstStr(del, ['kind', 'category', 'type']);
    const isKey = del.critical === true || del.keyEvent === true || del.foreshadowing === true
      || /(关键事件|伏笔|key_?event|foreshadow)/i.test(kindRaw);
    const reason = firstStr(del, ['reason', 'rationale', 'justification']);
    const approved = del.approved === true
      || Boolean(firstStr(del, ['approvedBy', 'approver', 'authorizedBy']));
    if (isKey && (!reason || !approved)) {
      issues.push(issue('DELETION_WITHOUT_AUDIT', 'error',
        `删减审计不全：「${label}」属关键事件/伏笔，删减须理由+批准` +
        `（理由${reason ? '已填' : '缺失'}、批准${approved ? '已填' : '缺失'}），否则不得删。`,
        { index: idx, hasReason: Boolean(reason), approved }));
    } else if (!isKey && !reason) {
      issues.push(issue('DELETION_WITHOUT_REASON', 'warning',
        `删减「${label}」未填理由：非关键删减也须留痕。`, { index: idx }));
    }
  }

  // 全篇角色证据扫描覆盖。
  const registeredByName = new Map();
  for (const rc of registeredCharacters) {
    const name = firstStr(rc, ['name', 'character', 'id']);
    if (name) registeredByName.set(name, rc);
  }
  let covered = 0;
  for (const sc of sourceCharacters) {
    const name = firstStr(sc, ['name', 'character', 'id']);
    if (!name) continue;
    const importance = firstStr(sc, ['importance', 'role', 'tier']).toLowerCase();
    const isMain = sc.main === true || sc.key === true
      || /(main|lead|key|主角|主要|核心)/.test(importance);
    const reg = registeredByName.get(name);
    const evidence = [
      ...arr(sc.evidence), ...arr(sc.evidenceRefs),
      ...(reg ? [...arr(reg.evidence), ...arr(reg.evidenceRefs)] : []),
    ].map(str).filter(Boolean);
    const singleEvidence = firstStr(sc, ['evidenceRef'])
      || (reg ? firstStr(reg, ['evidenceRef']) : '');
    if (!reg && sc.registered !== true) {
      issues.push(issue('SOURCE_CHARACTER_UNREGISTERED', isMain ? 'error' : 'warning',
        `全篇扫描发现源角色「${name}」未登记${isMain ? '（主要角色，阻断）' : '（次要角色）'}：先登记再改编，防漏角。`,
        { character: name, main: isMain }));
      continue;
    }
    if (!evidence.length && !singleEvidence) {
      issues.push(issue('CHARACTER_WITHOUT_EVIDENCE', isMain ? 'error' : 'warning',
        `角色「${name}」已登记但无任何证据条目${isMain ? '（主要角色，阻断）' : ''}：` +
        '证据扫描须覆盖出场/目标/受压选择/代价/关系变化等，缺项写 OPEN_ITEM 不得发明。',
        { character: name, main: isMain }));
      continue;
    }
    covered += 1;
  }

  return summarize(issues, {
    claimCount: claims.length,
    byClassification: byClass,
    additionCount: additions.length,
    deletionCount: deletions.length,
    sourceCharacterCount: sourceCharacters.length,
    characterCoverage: sourceCharacters.length
      ? Math.round((covered / sourceCharacters.length) * 1000) / 1000
      : null,
  });
}

// ---------------------------------------------------------------------------
// 3. 第 1 集首 10 秒
// ---------------------------------------------------------------------------

function openingField(opening, keys) {
  for (const k of keys) {
    const v = opening?.[k];
    if (typeof v === 'string' && v.trim()) return { text: v.trim(), atSec: null };
    if (v && typeof v === 'object') {
      const text = firstStr(v, ['text', 'description', 'content', 'value']);
      const rawSec = v.atSec ?? v.second ?? v.timeSec;
      const atSec = rawSec == null || rawSec === '' ? NaN : Number(rawSec);
      if (text) return { text, atSec: Number.isFinite(atSec) ? atSec : null };
    }
  }
  return { text: '', atSec: null };
}

/**
 * 第 1 集首 10 秒校验：爆点/处境/行动问题/WHY_NOW 四要素 + 先局部兑现再钩。
 * 分级：爆点、处境、WHY_NOW、局部兑现缺失或兑现/钩顺序颠倒 = error；
 * 行动问题、结尾钩缺失、要素出现晚于 10 秒 = warning。
 * 非第 1 集且非批次首场时跳过（skipped=true），不臆造集号。
 */
export function validateOpeningHook(input = {}) {
  const episodeRaw = input?.episodeNumber ?? input?.episode ?? input?.ep;
  const episode = Number(episodeRaw);
  const isBatchFirst = input?.isBatchFirst === true || input?.firstOfBatch === true;
  if (Number.isFinite(episode) && episode > 1 && !isBatchFirst) {
    return {
      ...summarize([], { episode, skipped: true }),
      skipped: true,
      note: `第 ${episode} 集非批次首场，首 10 秒四要素门禁只卡第 1 集/批次首场，已跳过。`,
    };
  }

  const opening = (input?.opening && typeof input.opening === 'object')
    ? input.opening
    : (input?.first10Seconds && typeof input.first10Seconds === 'object')
      ? input.first10Seconds
      : input || {};

  const fields = {
    explosion: { label: '爆点', severity: 'error', ...openingField(opening, ['explosion', 'hookPoint', 'blast', '爆点', 'openingHook']) },
    situation: { label: '处境', severity: 'error', ...openingField(opening, ['situation', 'predicament', 'context', '处境', '困境']) },
    actionQuestion: { label: '行动问题', severity: 'warning', ...openingField(opening, ['actionQuestion', 'question', 'goal', '行动问题', '目标']) },
    whyNow: { label: 'WHY_NOW（为什么必须现在）', severity: 'error', ...openingField(opening, ['whyNow', 'WHY_NOW', 'urgency', '为什么现在']) },
    localPayoff: { label: '局部兑现', severity: 'error', ...openingField(opening, ['localPayoff', 'payoff', '局部兑现']) },
    cliffhanger: { label: '结尾钩', severity: 'warning', ...openingField(opening, ['cliffhanger', 'endHook', 'nextHook', 'hook', '结尾钩', '钩子']) },
  };

  const issues = [];
  for (const [key, f] of Object.entries(fields)) {
    if (!f.text) {
      issues.push(issue(`OPENING_MISSING_${key.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`,
        f.severity,
        `首 10 秒缺「${f.label}」：四要素（爆点/处境/行动问题/WHY_NOW）+ 先局部兑现再钩，缺一不可。`,
        { field: key }));
    } else if (f.atSec != null && f.atSec > 10 && key !== 'localPayoff' && key !== 'cliffhanger') {
      issues.push(issue('OPENING_ELEMENT_LATE', 'warning',
        `「${f.label}」出现在第 ${f.atSec} 秒，晚于首 10 秒窗口。`, { field: key, atSec: f.atSec }));
    }
  }

  // 先局部兑现再钩：顺序证据三选一（sequence 数组 / 秒数 / 显式布尔），无证据不臆造。
  const sequence = arr(opening.sequence || opening.order).map(str);
  let payoffBeforeHook = null;
  if (sequence.length) {
    const pIdx = sequence.findIndex((s) => /(payoff|兑现)/i.test(s));
    const hIdx = sequence.findIndex((s) => /(cliffhanger|endHook|nextHook|结尾钩|^hook$|^钩$)/i.test(s));
    if (pIdx >= 0 && hIdx >= 0) payoffBeforeHook = pIdx < hIdx;
  }
  if (payoffBeforeHook == null
    && fields.localPayoff.atSec != null && fields.cliffhanger.atSec != null) {
    payoffBeforeHook = fields.localPayoff.atSec < fields.cliffhanger.atSec;
  }
  if (payoffBeforeHook == null && typeof opening.payoffBeforeHook === 'boolean') {
    payoffBeforeHook = opening.payoffBeforeHook;
  }
  if (fields.localPayoff.text && fields.cliffhanger.text && payoffBeforeHook === false) {
    issues.push(issue('PAYOFF_AFTER_HOOK', 'error',
      '顺序颠倒：先抛钩后兑现（或只挖坑不给小爽点）。须先局部兑现，再落具体可支付的钩。'));
  }

  return summarize(issues, {
    episode: Number.isFinite(episode) ? episode : 1,
    skipped: false,
    present: Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, Boolean(f.text)])),
    payoffBeforeHook,
  });
}

// ---------------------------------------------------------------------------
// 聚合 + 中文报告
// ---------------------------------------------------------------------------

function isResult(v) {
  return v && typeof v === 'object' && Array.isArray(v.issues) && typeof v.status === 'string';
}

/**
 * 聚合校验：input = { dialogues/lines, genre, addressLedger, addressUsages,
 * factChain（或 claims/additions/deletions/sourceCharacters…）, opening/episode }。
 */
export function validateFieldP1DialogueFact(input = {}) {
  // 聚合时称呼账本单独成节，避免与 dialogue 内合并结果重复计数。
  const { addressLedger: _al, ledger: _l, ...dialogueInput } = input || {};
  const dialogue = validateDialogueNaturalization(dialogueInput);
  const address = validateAddressLedger({
    ledger: input.addressLedger || input.ledger,
    usages: input.addressUsages || input.usages,
  });
  const factChain = validateFactChain(input.factChain && typeof input.factChain === 'object'
    ? input.factChain
    : input);
  const opening = validateOpeningHook(input);
  const issues = [...dialogue.issues, ...address.issues, ...factChain.issues, ...opening.issues];
  return {
    ...summarize(issues, {}),
    dialogue,
    address,
    factChain,
    opening,
  };
}

function sectionLines(title, result) {
  const lines = [`## ${title}：${result.status.toUpperCase()}（error ${result.summary.errorCount} / warning ${result.summary.warningCount}）`];
  if (result.skipped) lines.push(`- 跳过：${result.note || '不适用'}`);
  if (!result.issues.length) lines.push('- 无问题。');
  for (const i of result.issues) {
    lines.push(`- [${i.severity === 'error' ? '错误' : '警告'}] ${i.code}：${i.message}`);
  }
  return lines;
}

/**
 * 中文报告。入参可以是 validateFieldP1DialogueFact 的聚合结果，
 * 也可以是原始输入（内部自动跑四项校验）。
 */
export function formatFieldP1DialogueFactReport(input = {}) {
  const agg = isResult(input?.dialogue) && isResult(input?.factChain)
    ? input
    : validateFieldP1DialogueFact(input);
  const totalErrors = agg.dialogue.summary.errorCount + agg.address.summary.errorCount
    + agg.factChain.summary.errorCount + agg.opening.summary.errorCount;
  const totalWarnings = agg.dialogue.summary.warningCount + agg.address.summary.warningCount
    + agg.factChain.summary.warningCount + agg.opening.summary.warningCount;
  const verdict = totalErrors ? '不通过（有 error 阻断）' : totalWarnings ? '有条件通过（有 warning 待改）' : '通过';

  return [
    '# 字段分镜 P1-A 台词拟人化与事实权威链报告',
    '',
    `总判定：${verdict}；error ${totalErrors} 项，warning ${totalWarnings} 项。`,
    `导出：${FIELD_P1_DIALOGUE_FACT_EXPORTS.join('、')}。`,
    '',
    ...sectionLines('台词拟人化 C28a-c（书面→口语/同口吻/撒碎屑）', agg.dialogue),
    '',
    ...sectionLines('称呼账本 ADDRESS_LEDGER', agg.address),
    '',
    ...sectionLines('事实权威链（五分类/未登记关键设定/删减审计/角色证据扫描）', agg.factChain),
    '',
    ...sectionLines('第 1 集首 10 秒（爆点/处境/行动问题/WHY_NOW + 先局部兑现再钩）', agg.opening),
    '',
  ].join('\n');
}
