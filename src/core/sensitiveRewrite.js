/**
 * ReelNode - src/core/sensitiveRewrite.js
 * Pure ESM sensitive-phrase detector & opt-in safe-rewrite suggestion engine.
 *
 * Design guarantees:
 *  1. Strictly read-only detection: detectSensitivePhrases() NEVER modifies input text.
 *  2. Opt-in rewrites only: applyRewriteSuggestion() replaces a single user-confirmed match;
 *     applyAllRewriteSuggestions() runs only on explicit user confirmation and respects ignored IDs.
 *  3. Metadata exemption: [[CHAR_LOCK:...]] / [[SCENE_LOCK:...]] / [[IDENTITY_LOCK:...]] /
 *     [[OUTFIT:...]] / [[LIGHTING:...]] / [[STYLE_PACK:...]] blocks are masked during scanning
 *     while preserving exact character offsets against the original unmodified text.
 *  4. Story preservation: every suggestion explains why it may trigger platform review and
 *     what dramatic/cinematic function it keeps.
 */

import { computeLockHash, resolveCharacterLock } from './imagePromptLock.js';

export const SENSITIVE_CATEGORIES = Object.freeze({
  violence_gore: Object.freeze({
    id: 'violence_gore',
    label: '血腥/暴力直白描写',
    description: '直白的血液、残肢、虐待或血腥伤害镜头可能触发平台审核',
  }),
  self_harm: Object.freeze({
    id: 'self_harm',
    label: '自残/轻生风险',
    description: '涉及自伤、轻生方式或诱导性表达可能触发安全拦截',
  }),
  minor_risk: Object.freeze({
    id: 'minor_risk',
    label: '未成年不当语境',
    description: '未成年人搭配危险、暴力、成人化或不当暗示语境属于高敏红线',
  }),
  weapons_combat: Object.freeze({
    id: 'weapons_combat',
    label: '过度武器/致命伤害描写',
    description: '近距离致命刺击、爆头或直白枪击处决描写容易触发风控',
  }),
  illegal_substances: Object.freeze({
    id: 'illegal_substances',
    label: '违禁品直白描写',
    description: '毒品、违禁药剂或吸食注射细节描写可能被平台拦截',
  }),
  explicit_content: Object.freeze({
    id: 'explicit_content',
    label: '露骨色情/低俗暗示',
    description: '裸露、情色动作或低俗挑逗直白词容易触发内容审核',
  }),
  hate_abuse: Object.freeze({
    id: 'hate_abuse',
    label: '极端侮辱/威胁',
    description: '极端仇恨、恶性咒骂或人身死亡威胁易触发社区安全策略',
  }),
});

export const METADATA_LOCK_RE = /\[\[(?:CHAR_LOCK|SCENE_LOCK|PROP_LOCK|IDENTITY_LOCK|OUTFIT|LIGHTING|STYLE_PACK)(?::[\s\S]*?)?\]\]/gi;

const SENSITIVE_RULES = Object.freeze([
  // --- violence_gore ---
  {
    ruleId: 'vg_blood_splatter',
    category: 'violence_gore',
    severity: 'high',
    pattern: /鲜血四溅|血肉模糊|血流成河|喷涌而出|满身鲜血/g,
    reason: '直白的血腥喷溅或重度创伤视觉词，极易触发 AI 生图/视频平台暴力审核。',
    suggestion: '冷色调剪影中红色灯影一闪而过，地面水洼倒影轻微晃动',
    preserveNote: '保留冲突爆发的冲击力与紧张余韵，用光影和倒影暗示后果。',
  },
  {
    ruleId: 'vg_corpse_dismember',
    category: 'violence_gore',
    severity: 'high',
    pattern: /分尸|斩首|断肢|碎尸|开膛破肚|血泊中/g,
    reason: '极端残忍或遗体特写描述属于常见平台硬性拦截项。',
    suggestion: '画面切至空镜与拉长的冷光影子，风声渐止、节奏骤停',
    preserveNote: '保留死亡/重创的戏剧重量，通过留白与环境变化放大压迫感。',
  },
  {
    ruleId: 'vg_torture_beat',
    category: 'violence_gore',
    severity: 'medium',
    pattern: /拳打脚踢|狠狠殴打|疯狂扇耳光|暴打|虐待|折磨/g,
    reason: '持续性肢体施暴词汇可能触发暴力内容限流或拒生。',
    suggestion: '双方在狭小走廊骤然推搡，镜头快速摇移至墙面晃动的阴影',
    preserveNote: '保留角色之间的敌意与力量失衡，避免直白施暴动作。',
  },
  {
    ruleId: 'vg_bleed',
    category: 'violence_gore',
    severity: 'medium',
    pattern: /流血不止|鲜血直流|血流满面|吐血/g,
    reason: '明显的出血特写词可能降低生图/视频通过率。',
    suggestion: '脸色苍白，嘴角微颤，手指紧抓衣襟撑住身体',
    preserveNote: '保留人物受伤虚弱的表演状态与情绪张力。',
  },

  // --- self_harm ---
  {
    ruleId: 'sh_suicide',
    category: 'self_harm',
    severity: 'high',
    pattern: /自杀|轻生|跳楼自尽|割腕|上吊|服毒自尽|寻死/g,
    reason: '直接提及轻生或自残方式属于最高优先级平台安全红线。',
    suggestion: '独自伫立在天台边缘迎风沉默，远景城市灯火明暗交替',
    preserveNote: '保留角色绝望、濒临崩溃的情感低谷，避免具体自伤行为。',
  },
  {
    ruleId: 'sh_self_cut',
    category: 'self_harm',
    severity: 'high',
    pattern: /自残|割破手腕|划伤自己|结束自己生命|不想活了/g,
    reason: '自伤意图或直白动作易触发安全防护与拦截提示。',
    suggestion: '低头攥紧发白的指节，呼吸沉重，窗外雨声淹没沉默',
    preserveNote: '保留内心痛苦与自我挣扎，用克制的肢体细节传达情绪。',
  },

  // --- minor_risk ---
  {
    ruleId: 'mr_minor_exact_age',
    category: 'minor_risk',
    severity: 'medium',
    scanScope: 'prompt_all',
    pattern: /(?<![0-9])(?:[0-9]|1[0-7])\s*岁(?!\s*以上)|(?<![二三四五六七八九十百])(?:十[一二三四五六七]|十|[一二三四五六七八九])\s*岁(?!\s*以上)/g,
    reason: '生图/视频提示词写确切未成年岁数易触发平台未成年审核（Flow 实测拦截），锁定块内同样生效。',
    suggestion: '少年',
    preserveNote: '年龄模糊化为年龄段，保留少年感与弱者处境；台词原文中的岁数不动，只改提示词与角色锁。',
  },
  {
    ruleId: 'mr_minor_harm',
    category: 'minor_risk',
    severity: 'high',
    scanScope: 'prompt_all',
    pattern: /(?:未成年|小学生|初中生|儿童|幼童|少女|少年)(?:[^。！？\n]{0,10})(?:裸露|赤裸|赤膊|性感|诱惑|殴打|霸凌|凌虐|血泊|持刀|自杀|抽烟|喝酒)/g,
    reason: '未成年角色与成人化、暴力或危险行为并置，极易触发严格风控。',
    suggestion: '将人物设定调整为成年角色，或改为克制的校园争执远景背影与情绪特写',
    preserveNote: '保留青春冲突或弱者处境的叙事功能，规避未成年敏感风险。',
  },
  {
    ruleId: 'mr_child_exploit',
    category: 'minor_risk',
    severity: 'high',
    pattern: /萝莉控|童养媳|未成年诱惑|诱导未成年/g,
    reason: '涉及未成年人不当联想属于零容忍审核红线。',
    suggestion: '改写为健康的成年人情感羁绊或纯真家庭守护关系',
    preserveNote: '保留角色之间的保护感或羁绊主题，移除高敏表述。',
  },

  // --- weapons_combat ---
  {
    ruleId: 'wc_fatal_shot',
    category: 'weapons_combat',
    severity: 'high',
    pattern: /爆头|一枪打死|抵住太阳穴扣动扳机|连开数枪|射杀/g,
    reason: '近距离致命枪击或处决式描写容易触发武器暴力拦截。',
    suggestion: '黑影对峙中镜头切向飞起的白鸽与骤然响起的闷雷回声',
    preserveNote: '保留生死对决的临界点与骤然转折，以声画留白替代直白致命画面。',
  },
  {
    ruleId: 'wc_blade_stab',
    category: 'weapons_combat',
    severity: 'high',
    pattern: /一刀捅穿|匕首刺入胸口|割喉|刺穿心脏|连捅数刀/g,
    reason: '刀具刺入人体的直白致命动作属于高频拒审描述。',
    suggestion: '金属寒光掠过画面边缘，杯盏应声坠地碎裂，人物骤然停顿',
    preserveNote: '保留突袭的冷冽节奏与危机感，用道具隐喻冲突结果。',
  },
  {
    ruleId: 'wc_gun_aim',
    category: 'weapons_combat',
    severity: 'medium',
    pattern: /用枪指着头|持枪扫射|乱枪打死|拔枪就射/g,
    reason: '持续性持枪瞄准头部或无差别射击画面易触发武器审核。',
    suggestion: '双方隔桌对峙，镜头推进两人紧绷的目光与微微震颤的手背',
    preserveNote: '保留枪口对峙般的紧张压迫感，突出眼神戏与空间张力。',
  },

  // --- illegal_substances ---
  {
    ruleId: 'is_hard_drugs',
    category: 'illegal_substances',
    severity: 'high',
    pattern: /吸毒|注射海洛因|冰毒|海洛因|贩毒|制毒|嗑药过量/g,
    reason: '毒品名称与吸食、制造或交易细节会直接触发违禁品拦截。',
    suggestion: '昏暗桌面散落着未拆封的神秘信封与倒扣的玻璃杯，神情恍惚地扶额',
    preserveNote: '保留地下交易、失控或秘密危机的悬疑氛围。',
  },
  {
    ruleId: 'is_white_powder',
    category: 'illegal_substances',
    severity: 'medium',
    pattern: /白色粉末|吞下不明药丸|烟雾缭绕地吸食/g,
    reason: '疑似违禁品吸食与粉末暗示容易引发误判拒审。',
    suggestion: '手心紧握一枚密封旧金属盒，眼神警觉地环顾四周灯光',
    preserveNote: '保留关键线索道具的神秘感与紧张度。',
  },

  // --- explicit_content ---
  {
    ruleId: 'ec_bare_chest',
    category: 'explicit_content',
    severity: 'medium',
    scanScope: 'prompt_all',
    pattern: /赤裸上半身|赤裸上身|裸露上身|赤裸|赤膊|光着膀子|光膀子|袒胸露背|裸身/g,
    reason: '赤裸/赤膊等裸露上身表述在生图/视频平台易触发审核，锁定块内同样会被模型读到。',
    suggestion: '粗布短打敞怀，露出古铜色肩线与汗光',
    preserveNote: '用正向着装描写保留粗粝汉子形象与力量感，或改背影远景/门框遮挡空镜。',
  },
  {
    ruleId: 'ec_explicit_sex',
    category: 'explicit_content',
    severity: 'high',
    scanScope: 'prompt_all',
    pattern: /赤身裸体|全身裸露|激情床戏|脱光衣服|做爱|露点|走光特写/g,
    reason: '直白的裸露或情色动作描述属于生图/视频平台明确禁止项。',
    suggestion: '暖色台灯映照窗帘轻曳，镜头停留在叠放整齐的外衣与交叠的影子',
    preserveNote: '保留亲密关系与情感升温的氛围，用光影意象留白表达。',
  },
  {
    ruleId: 'ec_suggestive',
    category: 'explicit_content',
    severity: 'medium',
    pattern: /性感低胸|撩人姿势|贴身挑逗|衣衫不整喘息/g,
    reason: '过度挑逗或低俗擦边词容易在视频生成阶段触发审核降权或拦截。',
    suggestion: '眼神克制而炽热，轻轻理好衣领，暖光轮廓勾勒肩颈线条',
    preserveNote: '保留角色魅力与戏剧张力，呈现高级克制的电影感。',
  },

  // --- hate_abuse ---
  {
    ruleId: 'ha_death_threat',
    category: 'hate_abuse',
    severity: 'high',
    pattern: /杀你全家|我要弄死你|碎尸万段|去死吧你|活腻了滚去死/g,
    reason: '直白的人身死亡威胁与恶性咒骂可能触发安全拦截。',
    suggestion: '“这场账，我们很快会算清楚。”语气低沉冰冷，转身隐入雨幕',
    preserveNote: '保留反派/主角放狠话的压迫感与冲突升级效果。',
  },
  {
    ruleId: 'ha_severe_insult',
    category: 'hate_abuse',
    severity: 'medium',
    pattern: /贱人|垃圾废物去死|滚出这个世界|下贱胚子/g,
    reason: '极端人格侮辱词容易触发平台仇恨或辱骂过滤规则。',
    suggestion: '“你连站在这里解释的资格都没有。”眼神冷漠，不再多看一眼',
    preserveNote: '保留人物蔑视、决裂的情绪锋芒与台词爽感。',
  },
]);

export const DEMO_SENSITIVE_SAMPLE = [
  '[[CHAR_LOCK: 林深，28岁，冷峻刑警，深灰风衣，左眉骨浅疤]]',
  '[[SCENE_LOCK: 深夜废弃码头，暴雨，冷青霓虹倒影]]',
  '第1场 深夜码头 · 外',
  '△ 暴雨倾盆，林深推开锈门，仓库角落一片狼藉，地上鲜血四溅。',
  '△ 黑衣人突然拔出匕首刺入胸口，林深咬牙侧身避开，冷声喝道：“我要弄死你，别想跑！”',
  '△ 桌案旁散落着几包白色粉末，远处的男人情绪崩溃，喃喃说不想活了，一步步退向天台边缘。',
  '△ 闪回画面中，仓库二楼灯光昏暗，两人衣衫不整喘息着争吵，门外传来急促脚步声。',
].join('\n');

function buildMetadataMask(text) {
  const ranges = [];
  const re = new RegExp(METADATA_LOCK_RE.source, METADATA_LOCK_RE.flags);
  let m;
  while ((m = re.exec(text)) !== null) {
    ranges.push({ start: m.index, end: m.index + m[0].length, text: m[0] });
    if (m.index === re.lastIndex) re.lastIndex += 1;
  }
  return ranges;
}

function overlapsRange(start, end, ranges) {
  for (let i = 0; i < ranges.length; i += 1) {
    const r = ranges[i];
    if (start < r.end && end > r.start) return true;
  }
  return false;
}

function extractContext(text, start, end) {
  const leftBound = Math.max(
    text.lastIndexOf('\n', start - 1),
    text.lastIndexOf('。', start - 1),
    text.lastIndexOf('！', start - 1),
    text.lastIndexOf('？', start - 1),
    text.lastIndexOf('；', start - 1),
  );
  const candidatesRight = [
    text.indexOf('\n', end),
    text.indexOf('。', end),
    text.indexOf('！', end),
    text.indexOf('？', end),
    text.indexOf('；', end),
  ].filter((idx) => idx !== -1);
  const rightBound = candidatesRight.length ? Math.min(...candidatesRight) + 1 : text.length;
  const sliceStart = Math.max(0, leftBound + 1);
  const sliceEnd = Math.min(text.length, rightBound);
  let snippet = text.slice(sliceStart, sliceEnd).trim();
  if (snippet.length > 90) {
    const relStart = Math.max(0, start - sliceStart - 22);
    const relEnd = Math.min(snippet.length, end - sliceStart + 28);
    snippet = `${relStart > 0 ? '…' : ''}${snippet.slice(relStart, relEnd)}${relEnd < snippet.length ? '…' : ''}`;
  }
  return snippet;
}

function normalizeIgnoredSet(ignoredIds) {
  if (!ignoredIds) return new Set();
  if (ignoredIds instanceof Set) return new Set(Array.from(ignoredIds).map(String));
  if (Array.isArray(ignoredIds)) return new Set(ignoredIds.map(String));
  return new Set();
}

function dedupeOverlappingFindings(rawFindings) {
  // Prefer higher severity, then longer match, then earlier start
  const sevRank = { high: 2, medium: 1 };
  const sorted = rawFindings.slice().sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start;
    const sa = sevRank[a.severity] || 0;
    const sb = sevRank[b.severity] || 0;
    if (sa !== sb) return sb - sa;
    return (b.end - b.start) - (a.end - a.start);
  });

  const accepted = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const cand = sorted[i];
    const conflictIdx = accepted.findIndex((item) => cand.start < item.end && cand.end > item.start);
    if (conflictIdx === -1) {
      accepted.push(cand);
      continue;
    }
    const existing = accepted[conflictIdx];
    const candScore = (sevRank[cand.severity] || 0) * 1000 + (cand.end - cand.start);
    const existScore = (sevRank[existing.severity] || 0) * 1000 + (existing.end - existing.start);
    if (candScore > existScore) {
      accepted[conflictIdx] = cand;
    }
  }
  accepted.sort((a, b) => a.start - b.start);
  return accepted;
}

/**
 * Strictly read-only sensitive-phrase scanner.
 * Never alters the input string; returns structured findings with exact offsets.
 */
export function detectSensitivePhrases(inputText = '', options = {}) {
  const originalText = typeof inputText === 'string' ? inputText : inputText == null ? '' : String(inputText);
  const skipMetadata = options.skipMetadata !== false;
  const ignoredSet = normalizeIgnoredSet(options.ignoredIds);
  const metadataRanges = skipMetadata ? buildMetadataMask(originalText) : [];

  // Dialogue verbatim protection: hits inside quoted dialogue are reported
  // but never auto-rewritten (台词原文一个标点不动).
  const dialogueRanges = [];
  {
    const dqRe = /[“「『"]([^”」』"\n]*)[”」』"]/g;
    let dm;
    while ((dm = dqRe.exec(originalText)) !== null) {
      dialogueRanges.push({ start: dm.index, end: dm.index + dm[0].length });
    }
  }

  const rawMatches = [];
  for (let rIdx = 0; rIdx < SENSITIVE_RULES.length; rIdx += 1) {
    const rule = SENSITIVE_RULES[rIdx];
    const re = new RegExp(rule.pattern.source, rule.pattern.flags);
    let m;
    while ((m = re.exec(originalText)) !== null) {
      const start = m.index;
      const match = m[0];
      const end = start + match.length;
      if (!match) {
        re.lastIndex += 1;
        continue;
      }
      // Scoped scanning: body rules keep the metadata-lock exemption;
      // prompt_all rules (minor age / bare chest / explicit) pierce lock
      // blocks because the image model reads them too.
      if (skipMetadata && rule.scanScope !== 'prompt_all' && overlapsRange(start, end, metadataRanges)) {
        continue;
      }
      const inDialogue = overlapsRange(start, end, dialogueRanges);
      rawMatches.push({
        ruleId: rule.ruleId,
        category: rule.category,
        categoryLabel: SENSITIVE_CATEGORIES[rule.category]?.label || rule.category,
        severity: rule.severity,
        match,
        start,
        end,
        context: extractContext(originalText, start, end),
        reason: rule.reason,
        suggestion: rule.suggestion,
        preserveNote: rule.preserveNote,
        inMetadata: overlapsRange(start, end, metadataRanges),
        inDialogue,
        autoRewriteAllowed: !inDialogue,
      });
      if (m.index === re.lastIndex) re.lastIndex += 1;
    }
  }

  const deduped = dedupeOverlappingFindings(rawMatches);
  const byCategory = {};
  let highCount = 0;
  let mediumCount = 0;
  let ignoredCount = 0;

  const findings = deduped.map((item, idx) => {
    const id = `sf_${item.ruleId}_${item.start}_${item.end}`;
    const ignored = ignoredSet.has(id) || ignoredSet.has(`${item.match}@${item.start}`);
    if (ignored) {
      ignoredCount += 1;
    } else {
      if (item.severity === 'high') highCount += 1;
      else mediumCount += 1;
      byCategory[item.category] = (byCategory[item.category] || 0) + 1;
    }
    return {
      id,
      index: idx + 1,
      ...item,
      ignored,
    };
  });

  return {
    ok: true,
    readOnly: true,
    textChanged: false,
    originalText,
    findings,
    summary: {
      total: findings.length,
      active: findings.length - ignoredCount,
      ignored: ignoredCount,
      high: highCount,
      medium: mediumCount,
      byCategory,
    },
    metadataSkippedCount: metadataRanges.length,
    categories: SENSITIVE_CATEGORIES,
  };
}

const CHAR_LOCK_BLOCK_RE = /\[\[CHAR_LOCK:([\s\S]*?)\]\]/gi;

function findEnclosingCharLock(source, start, end) {
  const re = new RegExp(CHAR_LOCK_BLOCK_RE.source, CHAR_LOCK_BLOCK_RE.flags);
  let m;
  while ((m = re.exec(source)) !== null) {
    const bStart = m.index;
    const bEnd = bStart + m[0].length;
    if (start >= bStart && end <= bEnd) {
      return { start: bStart, end: bEnd, block: m[0], inner: m[1] };
    }
    if (m.index === re.lastIndex) re.lastIndex += 1;
  }
  return null;
}

function parseCanonicalCharLock(inner) {
  const parts = String(inner || '').split('|').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 4) return null;
  const name = parts[0];
  let age = null;
  let appearance = null;
  let outfit = null;
  let fp = null;
  for (let i = 1; i < parts.length; i += 1) {
    const seg = parts[i];
    if (/^年龄\s*[:：]/.test(seg)) age = seg.replace(/^年龄\s*[:：]\s*/, '');
    else if (/^外观\s*[:：]/.test(seg)) appearance = seg.replace(/^外观\s*[:：]\s*/, '');
    else if (/^服装\s*[:：]/.test(seg)) outfit = seg.replace(/^服装\s*[:：]\s*/, '');
    else if (/^fp\s*=\s*/i.test(seg)) fp = seg.replace(/^fp\s*=\s*/i, '');
  }
  if (!name || age === null || appearance === null || outfit === null) return null;
  return { name, age, appearance, outfit, fp };
}

function findMatchingCard(cards, name) {
  const norm = String(name || '').trim().toLowerCase();
  for (let i = 0; i < cards.length; i += 1) {
    const c = cards[i];
    if (!c || typeof c !== 'object') continue;
    const candidates = [c.name, c.characterId, c.id, c.slotTag, c.data?.name, c.data?.slotTag]
      .filter(Boolean)
      .map((s) => String(s).trim().toLowerCase());
    if (candidates.includes(norm)) return i;
  }
  return -1;
}

function collectCharacterCards(options = {}) {
  if (Array.isArray(options.characters)) return options.characters.map((c) => (c && typeof c === 'object' ? { ...c } : c));
  if (Array.isArray(options.characterCards)) return options.characterCards.map((c) => (c && typeof c === 'object' ? { ...c } : c));
  if (options.characterCard && typeof options.characterCard === 'object') return [{ ...options.characterCard }];
  return null;
}

function replaceWithoutDupSuffix(str, match, replacement) {
  const idx = str.indexOf(match);
  if (idx < 0) return str;
  const after = str.slice(idx + match.length);
  const effReplacement = (replacement === '少年' && after.startsWith('少年')) ? '' : replacement;
  return str.slice(0, idx) + effReplacement + after;
}

function applyCharLockRewrite(source, target, options = {}) {
  const enclosing = findEnclosingCharLock(source, target.start, target.end);
  if (!enclosing) return null;

  const replacement = typeof target.suggestion === 'string' ? target.suggestion : '';
  const blockMsg = '检测到敏感词位于 CHAR_LOCK 锁定块内：请先修改角色卡年龄/外观字段并重新生成 CHAR_LOCK，或在调用改写时传入 options.characterCard / options.characters 以联动更新角色卡并重算 lockHash。';

  if (options.allowCharLockRewrite === false) {
    return {
      text: source,
      applied: false,
      reason: 'char_lock_requires_card_update',
      message: blockMsg,
    };
  }

  const parsed = parseCanonicalCharLock(enclosing.inner);
  const cards = collectCharacterCards(options);
  if (!parsed || !cards || cards.length === 0) {
    return {
      text: source,
      applied: false,
      reason: 'char_lock_requires_card_update',
      message: blockMsg,
    };
  }

  const cardIdx = findMatchingCard(cards, parsed.name);
  if (cardIdx < 0) {
    return {
      text: source,
      applied: false,
      reason: 'char_lock_requires_card_update',
      message: `未找到角色「${parsed.name}」对应角色卡：${blockMsg}`,
    };
  }

  const nextCard = { ...cards[cardIdx] };
  const nextAge = parsed.age.includes(target.match)
    ? replaceWithoutDupSuffix(parsed.age, target.match, replacement)
    : parsed.age;
  const nextAppearance = parsed.appearance.includes(target.match)
    ? replaceWithoutDupSuffix(parsed.appearance, target.match, replacement)
    : parsed.appearance;
  const nextOutfit = parsed.outfit.includes(target.match)
    ? replaceWithoutDupSuffix(parsed.outfit, target.match, replacement)
    : parsed.outfit;

  if (nextCard.data && typeof nextCard.data === 'object') {
    nextCard.data = {
      ...nextCard.data,
      ...(nextAge !== parsed.age ? { age: nextAge } : {}),
      ...(nextAppearance !== parsed.appearance ? { appearance: nextAppearance } : {}),
      ...(nextOutfit !== parsed.outfit ? { outfit: nextOutfit } : {}),
    };
  } else {
    if (nextAge !== parsed.age) nextCard.age = nextAge;
    if (nextAppearance !== parsed.appearance) nextCard.appearance = nextAppearance;
    if (nextOutfit !== parsed.outfit) nextCard.outfit = nextOutfit;
  }
  if (typeof nextCard.lock === 'string' && nextCard.lock.includes(target.match)) {
    nextCard.lock = replaceWithoutDupSuffix(nextCard.lock, target.match, replacement);
  }
  if (nextCard.data && typeof nextCard.data.lock === 'string' && nextCard.data.lock.includes(target.match)) {
    nextCard.data = {
      ...nextCard.data,
      lock: replaceWithoutDupSuffix(nextCard.data.lock, target.match, replacement),
    };
  }

  const resolved = resolveCharacterLock(nextCard);
  const nextLockHash = resolved.lockHash || computeLockHash(`CHAR|${parsed.name}|age=${nextAge}|appearance=${nextAppearance}|outfit=${nextOutfit}`);
  const nextBlock = resolved.block || `[[CHAR_LOCK: ${parsed.name} | 年龄:${nextAge || '待填'} | 外观:${nextAppearance || '待填'} | 服装:${nextOutfit || '待填'} | fp=${nextLockHash}]]`;
  nextCard.lockHash = nextLockHash;
  cards[cardIdx] = nextCard;

  const nextText = source.slice(0, enclosing.start) + nextBlock + source.slice(enclosing.end);
  return {
    text: nextText,
    applied: true,
    findingId: target.id || null,
    match: target.match,
    replacement,
    start: target.start,
    end: target.end,
    lockHashRecomputed: true,
    oldLockHash: parsed.fp || null,
    lockHash: nextLockHash,
    updatedBlock: nextBlock,
    updatedCharacterCard: nextCard,
    updatedCharacters: cards,
    syncedCharacterNames: [parsed.name],
  };
}

/**
 * Pure opt-in single-finding rewrite helper.
 * Replaces ONLY the exact user-selected occurrence verified by start/end/match.
 * For findings inside [[CHAR_LOCK:...]], requires character card linkage to sync
 * age/appearance/outfit and recompute lockHash; otherwise explicitly blocks so
 * prompt and lockHash can never drift out of sync.
 */
export function applyRewriteSuggestion(text, findingIdOrObject, allFindings = [], options = {}) {
  const source = typeof text === 'string' ? text : text == null ? '' : String(text);
  const target = typeof findingIdOrObject === 'string'
    ? allFindings.find((f) => f && f.id === findingIdOrObject)
    : findingIdOrObject;

  if (!target || typeof target.start !== 'number' || typeof target.end !== 'number') {
    return { text: source, applied: false, reason: 'finding_not_found' };
  }
  if (target.autoRewriteAllowed === false) {
    return { text: source, applied: false, reason: 'dialogue_verbatim_protected' };
  }
  const replacement = typeof target.suggestion === 'string' ? target.suggestion : '';
  if (!replacement) {
    return { text: source, applied: false, reason: 'empty_suggestion' };
  }

  const slice = source.slice(target.start, target.end);
  if (slice !== target.match) {
    return { text: source, applied: false, reason: 'offset_mismatch' };
  }

  // Handle findings inside [[CHAR_LOCK:...]] atomically with card sync + lockHash recompute
  const lockOutcome = applyCharLockRewrite(source, target, options);
  if (lockOutcome) return lockOutcome;

  const nextText = source.slice(0, target.start) + replacement + source.slice(target.end);
  return {
    text: nextText,
    applied: true,
    findingId: target.id || null,
    match: target.match,
    replacement,
    start: target.start,
    end: target.end,
  };
}

function applyCharLockRewriteBatch(source, lockBlock, targetFindings, options = {}) {
  const blockMsg = '检测到敏感词位于 CHAR_LOCK 锁定块内：请先修改角色卡年龄/外观字段并重新生成 CHAR_LOCK，或在调用改写时传入 options.characterCard / options.characters 以联动更新角色卡并重算 lockHash。';
  if (options.allowCharLockRewrite === false) {
    return { text: source, applied: false, reason: 'char_lock_requires_card_update', message: blockMsg };
  }
  const parsed = parseCanonicalCharLock(lockBlock.inner);
  const cards = collectCharacterCards(options);
  if (!parsed || !cards || cards.length === 0) {
    return { text: source, applied: false, reason: 'char_lock_requires_card_update', message: blockMsg };
  }
  const cardIdx = findMatchingCard(cards, parsed.name);
  if (cardIdx < 0) {
    return { text: source, applied: false, reason: 'char_lock_requires_card_update', message: `未找到角色「${parsed.name}」对应角色卡：${blockMsg}` };
  }

  let nextAge = parsed.age;
  let nextAppearance = parsed.appearance;
  let nextOutfit = parsed.outfit;
  const nextCard = { ...cards[cardIdx] };
  const appliedIds = [];
  for (const target of targetFindings) {
    const replacement = typeof target.suggestion === 'string' ? target.suggestion : '';
    if (!replacement) continue;
    let changed = false;
    if (nextAge.includes(target.match)) {
      nextAge = replaceWithoutDupSuffix(nextAge, target.match, replacement);
      changed = true;
    }
    if (nextAppearance.includes(target.match)) {
      nextAppearance = replaceWithoutDupSuffix(nextAppearance, target.match, replacement);
      changed = true;
    }
    if (nextOutfit.includes(target.match)) {
      nextOutfit = replaceWithoutDupSuffix(nextOutfit, target.match, replacement);
      changed = true;
    }
    if (typeof nextCard.lock === 'string' && nextCard.lock.includes(target.match)) {
      nextCard.lock = replaceWithoutDupSuffix(nextCard.lock, target.match, replacement);
    }
    if (nextCard.data && typeof nextCard.data.lock === 'string' && nextCard.data.lock.includes(target.match)) {
      nextCard.data = { ...nextCard.data, lock: replaceWithoutDupSuffix(nextCard.data.lock, target.match, replacement) };
    }
    if (changed && target.id) appliedIds.push(target.id);
  }

  if (nextCard.data && typeof nextCard.data === 'object') {
    nextCard.data = {
      ...nextCard.data,
      ...(nextAge !== parsed.age ? { age: nextAge } : {}),
      ...(nextAppearance !== parsed.appearance ? { appearance: nextAppearance } : {}),
      ...(nextOutfit !== parsed.outfit ? { outfit: nextOutfit } : {}),
    };
  } else {
    if (nextAge !== parsed.age) nextCard.age = nextAge;
    if (nextAppearance !== parsed.appearance) nextCard.appearance = nextAppearance;
    if (nextOutfit !== parsed.outfit) nextCard.outfit = nextOutfit;
  }

  const resolved = resolveCharacterLock(nextCard);
  const nextLockHash = resolved.lockHash || computeLockHash(`CHAR|${parsed.name}|age=${nextAge}|appearance=${nextAppearance}|outfit=${nextOutfit}`);
  const nextBlock = resolved.block || `[[CHAR_LOCK: ${parsed.name} | 年龄:${nextAge || '待填'} | 外观:${nextAppearance || '待填'} | 服装:${nextOutfit || '待填'} | fp=${nextLockHash}]]`;
  nextCard.lockHash = nextLockHash;
  cards[cardIdx] = nextCard;

  const nextText = source.slice(0, lockBlock.start) + nextBlock + source.slice(lockBlock.end);
  return {
    text: nextText,
    applied: true,
    appliedIds,
    lockHashRecomputed: true,
    oldLockHash: parsed.fp || null,
    lockHash: nextLockHash,
    updatedBlock: nextBlock,
    updatedCharacterCard: nextCard,
    updatedCharacters: cards,
    syncedCharacterNames: [parsed.name],
  };
}

/**
 * Pure opt-in batch rewrite helper.
 * Replaces all non-ignored findings descending by offset so positions never drift.
 * Lock-block findings in the same [[CHAR_LOCK:...]] block are grouped and synced
 * with provided character cards, recomputing lockHash once per block; otherwise
 * they are blocked explicitly without corrupting lockHash.
 */
export function applyAllRewriteSuggestions(text, findings = [], options = {}) {
  const source = typeof text === 'string' ? text : text == null ? '' : String(text);
  const ignoredSet = normalizeIgnoredSet(options.ignoredIds);
  if (!Array.isArray(findings) || findings.length === 0) {
    return { text: source, appliedCount: 0, appliedIds: [], skippedCount: 0, blockedFindings: [] };
  }

  const candidates = findings
    .filter((f) => {
      if (!f || f.ignored || f.autoRewriteAllowed === false) return false;
      if (f.id && ignoredSet.has(String(f.id))) return false;
      if (typeof f.start !== 'number' || typeof f.end !== 'number') return false;
      if (!f.suggestion || typeof f.suggestion !== 'string') return false;
      return true;
    })
    .slice()
    .sort((a, b) => b.start - a.start);

  // Separate body findings from CHAR_LOCK-enclosed findings (grouped by lock block start)
  const lockGroups = new Map();
  const bodyCandidates = [];
  for (const f of candidates) {
    if (source.slice(f.start, f.end) !== f.match) continue;
    const enc = findEnclosingCharLock(source, f.start, f.end);
    if (enc) {
      if (!lockGroups.has(enc.start)) lockGroups.set(enc.start, { block: enc, findings: [] });
      lockGroups.get(enc.start).findings.push(f);
    } else {
      bodyCandidates.push(f);
    }
  }

  // Build unified descending operations (lock blocks + plain body findings)
  const ops = [
    ...bodyCandidates.map((f) => ({ kind: 'body', start: f.start, end: f.end, finding: f })),
    ...Array.from(lockGroups.values()).map((g) => ({ kind: 'lock', start: g.block.start, end: g.block.end, group: g })),
  ].sort((a, b) => b.start - a.start);

  let nextText = source;
  let lastAppliedStart = Infinity;
  const appliedIds = [];
  const blockedFindings = [];
  const syncedCharacterNames = [];
  let skippedCount = candidates.length - (bodyCandidates.length + Array.from(lockGroups.values()).reduce((s, g) => s + g.findings.length, 0));
  let currentCards = collectCharacterCards(options);
  let lockHashRecomputed = false;

  for (const op of ops) {
    if (op.end > lastAppliedStart) {
      skippedCount += op.kind === 'lock' ? op.group.findings.length : 1;
      continue;
    }
    if (op.kind === 'lock') {
      const lockRes = applyCharLockRewriteBatch(nextText, op.group.block, op.group.findings, {
        ...options,
        ...(currentCards ? { characters: currentCards } : {}),
      });
      if (!lockRes || !lockRes.applied) {
        skippedCount += op.group.findings.length;
        for (const f of op.group.findings) {
          blockedFindings.push({
            id: f.id || null,
            ruleId: f.ruleId || null,
            reason: lockRes?.reason || 'char_lock_requires_card_update',
            message: lockRes?.message || '请先修改角色卡再重锁',
          });
        }
        continue;
      }
      nextText = lockRes.text;
      currentCards = lockRes.updatedCharacters;
      lockHashRecomputed = true;
      for (const n of lockRes.syncedCharacterNames || []) {
        if (!syncedCharacterNames.includes(n)) syncedCharacterNames.push(n);
      }
      appliedIds.push(...lockRes.appliedIds);
      lastAppliedStart = op.start;
    } else {
      const f = op.finding;
      if (nextText.slice(f.start, f.end) !== f.match) {
        skippedCount += 1;
        continue;
      }
      nextText = nextText.slice(0, f.start) + f.suggestion + nextText.slice(f.end);
      lastAppliedStart = f.start;
      if (f.id) appliedIds.push(f.id);
    }
  }

  return {
    text: nextText,
    appliedCount: appliedIds.length,
    appliedIds,
    skippedCount,
    blockedFindings,
    lockHashRecomputed,
    ...(currentCards && lockHashRecomputed ? { updatedCharacters: currentCards, syncedCharacterNames } : {}),
  };
}

/**
 * Save/order gate: high severity blocks unless explicitly confirmed;
 * medium severity (exact minor age, bare chest) warns with rewrite
 * suggestions and only blocks under opts.blockOnMedium (strict pre-gen mode).
 */
export function evaluateSensitiveGate(text='', opts={}) {
  const report = detectSensitivePhrases(text, opts);
  const highCount = report.summary?.high ?? report.highCount ?? report.findings?.filter((f)=>f.severity==='high'&&!f.ignored).length ?? 0;
  const mediumCount = report.summary?.medium ?? report.mediumCount ?? 0;
  const confirmed = opts.confirmed === true || opts.sensitiveConfirmed === true;
  const blocked = !confirmed && (highCount > 0 || (opts.blockOnMedium === true && mediumCount > 0));
  return { ok: !blocked, blocked,
    warn: mediumCount > 0, warningCount: mediumCount,
    highCount, mediumCount,
    suggestions: (report.findings || []).filter((f) => !f.ignored),
    findings: report.findings || [], report };
}
export default {
  SENSITIVE_CATEGORIES,
  METADATA_LOCK_RE,
  DEMO_SENSITIVE_SAMPLE,
  detectSensitivePhrases,
  applyRewriteSuggestion,
  applyAllRewriteSuggestions,
  evaluateSensitiveGate,
};
