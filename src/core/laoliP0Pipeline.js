/**
 * ReelNode - src/core/laoliP0Pipeline.js
 * 漫剧老李差距 P0 五项（纯函数、零依赖、确定性、不调用模型）：
 *   1. 生成引擎：generateScriptFromNovel / generateStoryboardFromScript
 *   2. 分镜 9 字段 + 导入润色：validateNineFields / polishImportedScript
 *   3. 节奏时钟：rhythmClock / speechDurationRange / validateRhythmClock
 *   4. D1-D5 / V1-V5 / blocking：validateDirectorCore / deriveVisualIntent
 *   5. 动态状态栏 + 年龄锁 + C29：buildStateLedger / validateC29
 *   统一汇总：validateLaoliP0 / formatLaoliP0Report
 *
 * 所有函数不修改入参，不使用随机数/时钟/IO/模型调用。
 */

import { deriveWardrobeFromLock, extractPropsFromText, timeBucketOf } from './imagePromptLock.js';

export const LAOLI_P0_SCHEMA_VERSION = '1.0.0';

export const NINE_FIELDS = Object.freeze([
  'scene',
  'visual',
  'state',
  'lighting',
  'colorTone',
  'dialogue',
  'stress',
  'voice',
  'sfx',
]);

export const COLOR_TONE_FIELDS = Object.freeze([
  'palette',
  'colorTempK',
  'saturation',
  'filmStock',
  'grain',
  'halation',
]);

export const SHOT_META_FIELDS = Object.freeze([
  'shotSize',
  'camera',
  'durationSec',
  'expression',
  'action',
]);

export const PERFORMANCE_FIELDS = Object.freeze([
  'expression',
  'action',
  'eyeline',
  'tone',
]);

export const BLOCKING_FIELDS = Object.freeze([
  'blocking',
  'entrance',
  'exit',
  'transition',
]);

export const DIRECTOR_CORE_KEYS = Object.freeze(['D1', 'D2', 'D3', 'D4', 'D5']);
export const VISUAL_INTENT_KEYS = Object.freeze(['V1', 'V2', 'V3', 'V4', 'V5']);
export const DIRECTOR_MAX_TOTAL_CHARS = 150;

export const SPEECH_RATE_MIN = 3.5;
export const SPEECH_RATE_MAX = 5.0;
export const SPEECH_RATE_DEFAULT = 4.2;

export const RHYTHM_ANCHORS = Object.freeze([
  Object.freeze({ totalSec: 15, minShots: 5, maxShots: 7, recommendedShots: 6 }),
  Object.freeze({ totalSec: 25, minShots: 8, maxShots: 11, recommendedShots: 10 }),
  Object.freeze({ totalSec: 30, minShots: 10, maxShots: 12, recommendedShots: 11 }),
]);

export const REQUIRED_BLOCKING_KEYS = Object.freeze([
  'positions',
  'axis',
  'cameraSide',
  'movement',
]);

// ============================================================================
// Internal Pure Helpers
// ============================================================================

function cleanStr(value) {
  if (typeof value === 'string') return value.trim();
  if (value == null) return '';
  return String(value).trim();
}

function finiteNum(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function round2(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

function round3(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 1000) / 1000;
}

function fnv1aHex(str) {
  const s = String(str ?? '');
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function deepClone(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => deepClone(item));
  const out = {};
  for (const key of Object.keys(value)) {
    out[key] = deepClone(value[key]);
  }
  return out;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
  } else {
    for (const key of Object.keys(value)) {
      deepFreeze(value[key]);
    }
  }
  return Object.freeze(value);
}

function countVisibleChars(text) {
  return [...cleanStr(text).replace(/\s+/g, '')].length;
}

function countSpokenUnits(text) {
  const raw = cleanStr(text);
  const stripped = raw.replace(/[「」『』“”"'，。！？；：、,.!?;:()（）\[\]【】\-—…·\s]/g, '');
  if (!stripped) return { cjkChars: 0, latinTokens: 0, effectiveChars: 0 };
  const cjkChars = (stripped.match(/[\u4e00-\u9fff]/g) || []).length;
  const latinTokens = (raw.match(/[A-Za-z0-9]+/g) || []).length;
  const effectiveChars = round2(cjkChars + latinTokens * 1.5);
  return { cjkChars, latinTokens, effectiveChars };
}

function makeIssue(list, {
  section = '',
  code = '',
  severity = 'error',
  target = '',
  message = '',
  suggestion = '',
}) {
  const item = Object.freeze({
    id: `${section || 'p0'}:${code || 'issue'}:${list.length + 1}`,
    section,
    code,
    severity: severity === 'warning' ? 'warning' : 'error',
    target: cleanStr(target),
    message: cleanStr(message),
    suggestion: cleanStr(suggestion),
  });
  list.push(item);
  return item;
}

function countBySeverity(issues) {
  let errorCount = 0;
  let warningCount = 0;
  for (const it of issues) {
    if (it.severity === 'error') errorCount += 1;
    else warningCount += 1;
  }
  return { errorCount, warningCount };
}

function normalizeHolding(raw) {
  if (raw == null) return [];
  if (Array.isArray(raw)) {
    return [...new Set(raw.map((x) => (typeof x === 'string' ? cleanStr(x) : cleanStr(x?.name))).filter(Boolean))].sort();
  }
  if (typeof raw === 'string') {
    const s = cleanStr(raw);
    if (!s || s === '无' || s === '空手' || s.toLowerCase() === 'none') return [];
    return [...new Set(s.split(/[、,，/；;]+/).map((p) => p.trim()).filter((p) => p && p !== '无' && p !== '空手'))].sort();
  }
  if (typeof raw === 'object' && cleanStr(raw.name)) {
    return [cleanStr(raw.name)];
  }
  return [];
}

function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
}

// ============================================================================
// Item 1: 生成引擎 (Novel -> Script -> Storyboard)
// ============================================================================

const QUOTE_PAIRS = Object.freeze({
  '“': '”',
  '「': '」',
  '『': '』',
  '"': '"',
});

const NON_SPEAKER_WORDS = new Set([
  '场景', '场次', '人物', '角色', '时间', '地点', '内景', '外景', '旁白', '画外音',
  '备注', '说明', '提示', '字幕', '音效', '音乐', '动作', '画面', '描述', '转场',
  '标题', '章节', '此时', '这时', '那时', '忽然', '突然', '然而', '但是', '不过',
  '可是', '于是', '随后', '接着', '片刻', '转眼', '刚才', '立刻', '顿时', '原来',
  '其实', '虽然', '如果', '因为', '所以', '已经', '终于', '一直', '众人', '大家',
  '有人', '他们', '她们', '我们', '你们', '门外', '屋内', '室内', '窗外', '桌上',
  '手中', '心里', '心中', '声音', '目光', '脸色', '空气', '天空', '远处', '眼前',
  '只是', '只有', '还是', '却是', '便是', '就是', '不是', '没有', '已经', '正在',
  '说完', '话音', '一字', '半晌', '良久', '许久', '今天', '明天', '昨天', '次日',
  'scene', 'shot', 'action', 'dialogue', 'note', 'sfx', 'bgm', 'int', 'ext',
]);

const TIME_MARKERS_RE = /(?:清晨|凌晨|破晓|黎明|早晨|早上|上午|正午|中午|下午|傍晚|黄昏|日落|天黑前|天黑后|入夜|夜晚|夜里|深夜|午夜|半夜|夜幕降临|次日|第二天|翌日|三日后|数日后|片刻后|许久后|不久后|夜|日|晨)/;

const LOCATION_NOUNS_RE = /(瀑布浅潭|杂役大殿|秀竹峰院落|大殿|偏殿|正殿|柴房|院落|院子|庭院|院中|空房间|房间|屋子|瀑布|浅潭|水潭|潭边|水边|溪边|河边|湖边|山路|山道|后山|山洞|山谷|密室|屋顶|天台|客栈|酒楼|饭馆|茶馆|堂屋|书房|卧室|卧房|厨房|客厅|大厅|走廊|楼道|楼梯口|病房|诊室|会议室|办公室|教室|操场|街道|街角|巷口|集市|破庙|仓库|广场|车站|码头|桥头|树林|竹林|门口|门前|门外|柜台|地下室|甲板|车厢|酒吧|咖啡馆|祠堂|地牢|擂台|洞府|阁楼|凉亭|花厅|厢房|城门|驿站|静室|石室|竹屋|茅屋|木屋|演武场|药圃|灵田)/;

const SCENE_HEADER_RE = /^(?:第\s*[0-9一二三四五六七八九十百千]+\s*[场幕]|场景\s*[：:]|INT\.?|EXT\.?|【[^】]{1,20}】|\[[^\]]{1,20}\])/i;
const SCENE_SHIFT_RE = /(?:来到|回到|走进|走出|踏入|奔向|退到|冲出|冲进|转到|转眼到了|另一边|与此同时)/;

const OBSTACLE_CUE_RE = /(?:阻拦|挡住|拒绝|冷笑|怒|威胁|不许|休想|由不得|逼迫|围住|抢|夺|打断|否认|质疑|冷冷|沉声|反驳|厉声|砸|摔|锁|关|困|背叛|欺骗|追兵|危机|破损|没钱|来不及|不行|不准)/;
const TURN_CUE_RE = /(?:忽然|突然|然而|但是|却|猛地|竟然|居然|反转|骤然|只见|没想到|其实|终于|裂开|发烫|亮起|响起|推门|拔刀|亮出|转身|改变|站起|护住|拍案|跪下|愣住|一震)/;
const HOOK_CUE_RE = /(?:[？?！!]|秘密|真相|究竟|难道|到底|规矩|等着|走着瞧|明天|今夜|天黑|下一秒|敲门|黑影|低响|发烫|裂纹|来人|不对劲|居然|竟然)/;

const SPEECH_VERBS_SOURCE = '(?:开口(?:道|说)?|冷笑道|冷冷道|沉声道|低声道|轻声道|大声道|厉声道|怒喝道|喝道|问道|答道|笑道|叹气道|叹道|嘀咕道|喃喃道|咆哮道|嘶声道|接话道|插嘴道|说道|道|说|问|答|喊|叫|喝|吼|叹|笑|冷笑|低语|嘀咕|喃喃|咆哮|接话|插嘴|开口)';
const ACTION_BREAK_RE = /(?:攥着|握着|抱着|端着|拎着|提着|拿着|护住|死死|微微|缓缓|忽然|突然|立刻|急忙|连忙|转身|抬头|低头|皱眉|咬牙|摇头|点头|推门|踹门|开门|起身|站起|坐下|跪下|退后|往后|上前|走近|看着|盯着|望向|指着|拍着|挥手|冷笑|冷冷|淡淡|低声|沉声|轻声|大声|怒声|厉声|开口|喝道|问道|答道|笑道|叹气|叹道|说道|道|说|问|答|喊|叫|喝|叹|笑|轻蔑|愤怒|焦急|盯着他|盯着她)/;
const TITLE_PREFIX_RE = /^(?:老管家|年轻的|年迈的|白发|少年|少女|青年|老者|老人|掌柜|管家|老师|队长|先生|小姐|少爷|老爷|大师兄|师兄|师姐|师父|夫人|老板|医生|警官)/;
const BAD_SPEAKER_EDGE_RE = /(?:^[的了着过得地和与在从向往被把给于及并却又还都就也很更最太不没]|^[一二三四五六七八九十两半]|(?:的|了|着|过|得|地|和|与|中|里|上|下|前|后|时|处|声|眼|手|头|步|句|遍)$)/;

function ageBandFromAge(age) {
  const n = Number(age);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n <= 6) return '幼年';
  if (n <= 17) return '少年';
  if (n <= 35) return '青年';
  if (n <= 55) return '中年';
  return '老年';
}
function parseChineseAge(text) {
  const m = /(\d{1,3}|[一二三四五六七八九十]{1,3})\s*岁/.exec(cleanStr(text));
  if (!m) return null;
  if (/^\d+$/.test(m[1])) return Number(m[1]);
  const digits = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const t = m[1];
  if (t === '十') return 10;
  if (t.includes('十')) {
    const [a, b] = t.split('十');
    return (a ? digits[a] || 1 : 1) * 10 + (b ? digits[b] || 0 : 0);
  }
  return digits[t] || null;
}
function ageBandFromLockText(lockText) {
  const t = cleanStr(lockText);
  if (!t) return '';
  const byAge = ageBandFromAge(parseChineseAge(t));
  if (byAge) return byAge;
  if (/(?:老年|老者|老人|年迈|白发苍苍)/.test(t)) return '老年';
  if (/(?:中年|壮年汉子|粗壮汉子)/.test(t)) return '中年';
  if (/(?:少年|少女)/.test(t)) return '少年';
  if (/(?:幼童|孩童)/.test(t)) return '幼年';
  if (/(?:青年|年轻)/.test(t)) return '青年';
  return '';
}
function normalizeKnownCharacters(rawChars) {
  const names = [];
  const aliasToName = new Map();
  const profileMap = new Map();
  if (!Array.isArray(rawChars)) return { names, aliasToName, profileMap, descriptorAliases: new Set() };
  for (const item of rawChars) {
    if (typeof item === 'string') {
      const n = cleanStr(item);
      if (n && !profileMap.has(n)) {
        names.push(n);
        aliasToName.set(n, n);
        profileMap.set(n, { name: n, aliases: [], ageBand: '', wardrobe: '', voice: '', role: '' });
      }
    } else if (item && typeof item === 'object') {
      const n = cleanStr(item.name);
      if (!n) continue;
      if (!profileMap.has(n)) names.push(n);
      aliasToName.set(n, n);
      const aliases = Array.isArray(item.aliases) ? item.aliases.map(cleanStr).filter(Boolean) : [];
      for (const a of aliases) aliasToName.set(a, n);
      const lockText = cleanStr(item.lock || item.description || item.appearance);
      profileMap.set(n, {
        name: n,
        aliases,
        age: item.age ?? '',
        ageBand: cleanStr(item.ageBand) || ageBandFromAge(item.age) || ageBandFromLockText(lockText),
        wardrobe: cleanStr(Array.isArray(item.wardrobe) ? item.wardrobe.join('、') : (item.wardrobe || item.outfit))
          || deriveWardrobeFromLock(lockText),
        voice: cleanStr(item.voice),
        role: cleanStr(item.role),
        lock: lockText,
      });
    }
  }
  // Descriptive aliases (少年/汉子...) only when exactly one known character matches,
  // so narration like "少年肩膀一沉" resolves to that character instead of inventing a name.
  const descriptors = [
    ['少年', (p) => p.ageBand === '少年'],
    ['少女', (p) => p.ageBand === '少年'],
    ['中年汉子', (p) => p.ageBand === '中年'],
    ['汉子', (p) => p.ageBand === '中年'],
    ['中年人', (p) => p.ageBand === '中年'],
    ['老者', (p) => p.ageBand === '老年'],
  ];
  const descriptorAliases = new Set();
  for (const [alias, pred] of descriptors) {
    if (aliasToName.has(alias)) continue;
    const hits = names.filter((n) => pred(profileMap.get(n) || {}));
    if (hits.length === 1) {
      aliasToName.set(alias, hits[0]);
      descriptorAliases.add(alias);
    }
  }
  return { names, aliasToName, profileMap, descriptorAliases };
}

function isValidSpeakerCandidate(name) {
  const s = cleanStr(name);
  if (!s) return false;
  if (s.length < 1 || s.length > 6) return false;
  if (NON_SPEAKER_WORDS.has(s) || NON_SPEAKER_WORDS.has(s.toLowerCase())) return false;
  if (/^[0-9]+$/.test(s)) return false;
  if (s.length >= 2 && BAD_SPEAKER_EDGE_RE.test(s)) return false;
  if (/(?:什么|怎么|为什么|因为|所以|只是|可是|但是|或者|而且|然后|如果|虽然|已经|不是|没有|可以|应该|不会|不能|这里|那里|如今|此刻|当时)$/.test(s)) return false;
  // Action/body phrases are never person names (肩膀一沉/弯腰灌水/脚步踉跄).
  if (/(?:肩膀|弯腰|脚步|踉跄|灌水|一沉|咬牙|抬头|低头|转身|推门|挑水|站稳|汗湿|伸手|捞起|停步|盯住|环顾|仰头|俯视|大笑|哄笑)/.test(s)) return false;
  return true;
}

function resolveKnownInText(snippet, known) {
  if (!snippet || known.aliasToName.size === 0) return '';
  const aliases = [...known.aliasToName.keys()].sort((a, b) => b.length - a.length);
  let best = '';
  let bestPos = -1;
  for (const alias of aliases) {
    const pos = snippet.lastIndexOf(alias);
    if (pos < 0) continue;
    if (pos > bestPos || (pos === bestPos && alias.length > best.length)) {
      bestPos = pos;
      best = alias;
    }
  }
  return best ? known.aliasToName.get(best) : '';
}

const CROWD_RE = /(周围|四周|旁边|围观|满堂|满座|堂下|席间|身后|门口)?的?(杂役|围观)?(汉子|人群|众人|百姓|宾客|路人|弟子|衙役|兵丁|小厮|丫鬟|观众|大家)(们)?/g;
const CROWD_INHERENT = new Set(['人群', '众人', '百姓', '宾客', '观众', '大家']);
/**
 * Resolves ALL co-frame characters in a snippet (not just the last mention):
 * crowd phrases are masked first so 周围汉子 never resolves to a named 汉子,
 * then explicit names/aliases, then unique descriptor aliases (少年/汉子).
 * Returns names in first-appearance order plus crowd extras.
 */
function resolveAllKnownInText(snippet, known) {
  const text = cleanStr(snippet);
  const extras = [];
  const masked = [];
  if (!text) return { names: [], extras };
  CROWD_RE.lastIndex = 0;
  let cm;
  while ((cm = CROWD_RE.exec(text)) !== null) {
    const [full, qualifier, , noun, men] = cm;
    if (!qualifier && !men && !CROWD_INHERENT.has(noun)) continue;
    const tail = text.slice(cm.index + full.length).split(/[，。！？；]/)[0] || '';
    extras.push({
      label: full,
      activity: cleanStr(tail).slice(0, 12),
      where: qualifier || '背景',
    });
    masked.push([cm.index, cm.index + full.length]);
  }
  const inMasked = (s, e) => masked.some(([a, b]) => s < b && e > a);
  const hits = [];
  const aliases = [...known.aliasToName.entries()]
    .sort((a, b) => b[0].length - a[0].length);
  const taken = [...masked];
  for (const [alias, name] of aliases) {
    let from = 0;
    for (;;) {
      const idx = text.indexOf(alias, from);
      if (idx < 0) break;
      from = idx + alias.length;
      if (inMasked(idx, idx + alias.length)) continue;
      if (taken.some(([a, b]) => idx < b && idx + alias.length > a)) continue;
      taken.push([idx, idx + alias.length]);
      hits.push({ name, alias, start: idx, descriptor: Boolean(known.descriptorAliases?.has(alias)) });
    }
  }
  hits.sort((a, b) => a.start - b.start);
  const names = [];
  for (const h of hits) if (!names.includes(h.name)) names.push(h.name);
  return { names, extras };
}

function refineCandidateName(raw, known) {
  const s = cleanStr(raw).replace(/^[，,、。\s：:]+|[，,、。\s：:]+$/g, '');
  if (!s) return '';
  if (known.aliasToName.has(s)) return known.aliasToName.get(s);
  const knownHit = resolveKnownInText(s, known);
  if (knownHit) return knownHit;
  // Take portion before the first action/speech verb modifier
  const beforeVerb = s.split(ACTION_BREAK_RE)[0].trim();
  const base = beforeVerb || s;
  // Strip common honorific/age prefix when attached to a proper name (e.g. 老管家周伯 -> 周伯, 少年陆舟 -> 陆舟)
  const stripped = base.replace(TITLE_PREFIX_RE, '').trim();
  if (stripped.length >= 2 && stripped.length <= 4 && isValidSpeakerCandidate(stripped)) {
    return stripped;
  }
  if (base.length >= 2 && base.length <= 4 && isValidSpeakerCandidate(base)) {
    return base;
  }
  // If prefix was longer (e.g. "门外的老管家周伯"), look for suffix after title
  const innerTitle = /(?:老管家|年轻|少年|少女|青年|老者|掌柜|管家|老师|队长|先生|小姐|少爷|老爷|大师兄|师兄|师姐|师父|夫人|老板|医生|警官)([\u4e00-\u9fff]{2,4})$/.exec(base);
  if (innerTitle && isValidSpeakerCandidate(innerTitle[1])) return innerTitle[1];
  return '';
}

const COLON_SPEAKER_RE = /(?:^|[。！？；!\?\n])\s*([\u4e00-\u9fffA-Za-z][\u4e00-\u9fffA-Za-z0-9·]{0,5}?)\s*[：:]\s*$/;
const TRAILING_SPEAKER_RE = new RegExp(`^\\s*([\\u4e00-\\u9fffA-Za-z][\\u4e00-\\u9fffA-Za-z0-9·]{0,8}?)([^。！？；\\n]{0,12}?)${SPEECH_VERBS_SOURCE}`);

function extractLeadingSpeaker(narrationBefore, known) {
  const text = cleanStr(narrationBefore);
  if (!text) return '';
  const sentences = text.split(/[。！？；!?\n]/).map((c) => cleanStr(c)).filter(Boolean);
  const tailSent = sentences[sentences.length - 1] || '';
  if (known.names.length > 0) {
    // Clause subject, not last-mentioned name: "少年抬头谨慎回答，张老大挑眉"
    // is spoken by 少年; "赤膊张老大俯视瘦弱少年" by 张老大.
    const clauses = tailSent.split(/[，,]/).map((c) => c.trim()).filter(Boolean);
    const firstKnownIn = (clause) => {
      let best = ''; let bestPos = Infinity;
      for (const [alias, name] of known.aliasToName.entries()) {
        const pos = clause.indexOf(alias);
        if (pos >= 0 && (pos < bestPos || (pos === bestPos && alias.length > best.length))) { bestPos = pos; best = name; }
      }
      return best;
    };
    const speechClause = clauses.find((c) => /(?:回答|答道|问道|问|说道|说|道|喊|叫|喝|吼|笑|开口|嘀咕|喃喃)/.test(c) && firstKnownIn(c));
    if (speechClause) return firstKnownIn(speechClause);
    if (/(?:肩膀一沉|咬牙站稳)/.test(tailSent)) return '';
    for (const clause of clauses) {
      // Patient clauses (少年肩膀一沉咬牙站稳) name the person acted on, not the speaker.
      if (/(?:肩膀一沉|咬牙站稳|被拍|挨了一)/.test(clause)) continue;
      const hit = firstKnownIn(clause);
      if (hit) return hit;
    }
    return '';
  }
  const tailKnown = resolveKnownInText(tailSent, known);
  if (tailKnown) return tailKnown;

  // 2. Pure colon attribution (e.g. "陆舟：")
  const colonMatch = COLON_SPEAKER_RE.exec(text);
  if (colonMatch && known.names.length === 0) {
    const cand = refineCandidateName(colonMatch[1], known);
    if (cand) return cand;
  }

  // 3. Split last sentence into comma-clauses and inspect from end for subject before action/speech verb
  // When a cast list is supplied, never invent speakers outside it.
  if (known.names.length > 0) return '';
  const subClauses = tailSent.replace(/[：:]+$/g, '').split(/[，,]/).map((c) => c.trim()).filter(Boolean);
  for (let i = subClauses.length - 1; i >= 0; i -= 1) {
    const cl = subClauses[i];
    // New-name discovery requires an explicit speech verb in the clause;
    // pure action clauses (少年肩膀一沉咬牙站稳) must not mint fake characters.
    if (new RegExp(SPEECH_VERBS_SOURCE).test(cl)) {
      const cand = refineCandidateName(cl, known);
      if (cand) return cand;
    }
  }
  return '';
}

function extractTrailingSpeaker(narrationAfter, known) {
  const text = cleanStr(narrationAfter);
  if (!text) return '';
  const headClause = cleanStr(text.split(/[。！？；!?\n]/)[0] || '');
  const m = TRAILING_SPEAKER_RE.exec(headClause);
  if (m && known.names.length === 0) {
    const cand = refineCandidateName(m[1], known);
    if (cand) return cand;
  }
  return '';
}

function splitNarrationSentences(text) {
  const src = String(text ?? '');
  const parts = [];
  const re = /[^。！？；!?\n]+[。！？；!?]*/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const chunk = m[0];
    const trimmed = chunk.trim();
    if (!trimmed) continue;
    const leadWs = chunk.indexOf(trimmed);
    parts.push({
      text: trimmed,
      start: m.index + leadWs,
      end: m.index + leadWs + trimmed.length,
    });
  }
  return parts;
}

/**
 * Tokenizes a block of novel text into ordered narration & quote tokens,
 * keeping quoted dialogues strictly intact (never splitting inside quotes).
 */
function tokenizeQuotesAndNarration(rawText) {
  const s = String(rawText ?? '');
  const tokens = [];
  let i = 0;
  let narrStart = 0;

  while (i < s.length) {
    const ch = s[i];
    const closeCh = QUOTE_PAIRS[ch];
    if (closeCh) {
      if (i > narrStart) {
        const narr = s.slice(narrStart, i);
        if (narr.trim()) {
          tokens.push({ type: 'narration', raw: narr, start: narrStart, end: i });
        }
      }
      let j = i + 1;
      while (j < s.length && s[j] !== closeCh) j += 1;
      if (j < s.length && s[j] === closeCh) {
        const inner = s.slice(i + 1, j);
        tokens.push({
          type: 'quote',
          raw: s.slice(i, j + 1),
          inner,
          start: i,
          end: j + 1,
        });
        i = j + 1;
        narrStart = i;
        continue;
      }
      // Unclosed quote: treat remainder as quote safely
      const inner = s.slice(i + 1);
      tokens.push({
        type: 'quote',
        raw: s.slice(i),
        inner,
        start: i,
        end: s.length,
      });
      i = s.length;
      narrStart = s.length;
      break;
    }
    i += 1;
  }

  if (narrStart < s.length) {
    const narr = s.slice(narrStart);
    if (narr.trim()) {
      tokens.push({ type: 'narration', raw: narr, start: narrStart, end: s.length });
    }
  }
  return tokens;
}

function isPureSpeechTag(sentence) {
  const t = cleanStr(sentence).replace(/[。！？；!?,，、\s：:]/g, '');
  if (!t) return true;
  if (t.length <= 8 && new RegExp(`^[\\u4e00-\\u9fff]{0,4}${SPEECH_VERBS_SOURCE}$`).test(t)) return true;
  if (/^(?:道|说|问|答|喊|叫|喝|叹|笑|开口|冷笑|低声道|沉声道|冷冷道|轻声道)$/.test(t)) return true;
  return false;
}

const NON_LOCATION_SENTENCE_RE = /(?:说|道|问|看|听|想|走|跑|领|推|挑|抬|蹲|笑|哭|来|去|回|进|出|把|被|给|是|有|在|不|没|他|她|我|你|这|那|少年|少女|老者|汉子|忽然|突然)/;
function timeBucket(t) {
  const s = cleanStr(t);
  if (/(?:天黑后|入夜|夜晚|夜里|深夜|午夜|半夜|夜幕降临|凌晨|^夜$)/.test(s)) return 'NIGHT';
  if (/(?:傍晚|黄昏|日落|天黑前)/.test(s)) return 'DUSK';
  return 'DAY';
}
function detectSceneMeta(text, prevMeta, ctx = {}) {
  // Dialogue mentioning a place/time never moves the scene.
  if (ctx.beatType === 'dialogue') return { ...prevMeta, changed: false };
  const t = cleanStr(text);
  let location = prevMeta.location;
  let timeOfDay = prevMeta.timeOfDay;
  let intExt = prevMeta.intExt;
  let changed = false;

  const headerHit = SCENE_HEADER_RE.test(t);
  const locMatch = LOCATION_NOUNS_RE.exec(t);
  const timeMatch = TIME_MARKERS_RE.exec(t);

  // Paragraph-start independent location sentence: "秀竹峰院落。" / "空房间·夜。"
  let independentLoc = '';
  let independentTime = '';
  if (ctx.isParagraphStart) {
    const cand = t.replace(/[。！？；!? ]+$/g, '').trim();
    const suffix = /^(.{2,12})[·・](清晨|上午|中午|下午|傍晚|黄昏|夜里|夜晚|深夜|夜|日|晨)$/.exec(cand);
    const candLoc = suffix ? suffix[1] : cand;
    if (candLoc.length >= 2 && candLoc.length <= 14
      && !/[，,：:？?！!“”「」『』"]/.test(candLoc)
      && LOCATION_NOUNS_RE.test(candLoc)
      && !NON_LOCATION_SENTENCE_RE.test(candLoc)) {
      independentLoc = candLoc;
      if (suffix) independentTime = suffix[2];
    }
  }
  if (independentLoc) {
    if (independentLoc !== prevMeta.location) {
      location = independentLoc;
      changed = prevMeta.hasExplicitLocation || Boolean(ctx.hasBeats);
    }
    if (independentTime && independentTime !== prevMeta.timeOfDay) {
      timeOfDay = independentTime;
      if (ctx.hasBeats) changed = true;
    }
  } else if (locMatch) {
    const foundLoc = locMatch[1];
    if (foundLoc !== prevMeta.location) {
      if (headerHit || SCENE_SHIFT_RE.test(t) || !prevMeta.hasExplicitLocation
        || (ctx.isParagraphStart && t.indexOf(foundLoc) <= 6)) {
        location = foundLoc;
        changed = prevMeta.hasExplicitLocation;
      }
    }
  }
  if (headerHit && !locMatch) {
    const bracketMatch = /[【\[]([^】\]]+)[】\]]/.exec(t);
    if (bracketMatch && cleanStr(bracketMatch[1]) !== prevMeta.location) {
      location = cleanStr(bracketMatch[1]);
      changed = true;
    } else if (/^场景\s*[：:]\s*(.+)/.test(t)) {
      const m = /^场景\s*[：:]\s*(.+)/.exec(t);
      const val = cleanStr(m[1]).split(/[，,\s]/)[0];
      if (val) {
        location = val;
        changed = true;
      }
    } else {
      changed = true;
    }
  }

  if (timeMatch && !independentTime) {
    const foundTime = timeMatch[0];
    const atStart = t.indexOf(foundTime) <= 2;
    const bucketChanged = timeBucket(foundTime) !== timeBucket(prevMeta.timeOfDay);
    if (foundTime !== prevMeta.timeOfDay && (headerHit
      || /次日|第二天|翌日|三日后|数日后|夜幕降临|入夜|深夜|清晨|破晓|傍晚|黄昏/.test(foundTime)
      || (atStart && bucketChanged))) {
      timeOfDay = foundTime;
      if (prevMeta.hasExplicitTime || (atStart && bucketChanged && ctx.hasBeats)) changed = true;
    } else if (!prevMeta.hasExplicitTime && atStart) {
      timeOfDay = foundTime;
    }
  }

  const extRe = /(?:^|\b)EXT\b|外景|街角|巷口|操场|广场|街道|院落|院子|庭院|院中|后山|瀑布|浅潭|水边|山路|山谷|屋顶|天台|码头|桥头|树林|竹林|门外|门前|集市|城门/;
  const intRe = /(?:^|\b)INT\b|内景|大殿|偏殿|柴房|空房间|房间|屋子|山洞|密室|客栈|酒楼|堂屋|书房|卧室|卧房|厨房|客厅|大厅|病房|会议室|办公室|教室|破庙|仓库|祠堂|地牢|花厅|厢房|静室|石室/;
  if (extRe.test(location)) intExt = 'EXT';
  else if (intRe.test(location)) intExt = 'INT';
  else if (extRe.test(t)) intExt = 'EXT';
  else if (intRe.test(t)) intExt = 'INT';

  return {
    location,
    timeOfDay,
    intExt,
    changed,
    hasExplicitLocation: prevMeta.hasExplicitLocation || Boolean(locMatch || headerHit || independentLoc),
    hasExplicitTime: prevMeta.hasExplicitTime || Boolean(timeMatch),
  };
}

function deriveSceneDramaturgy(scene) {
  const beats = scene.beats || [];
  const firstAction = beats.find((b) => b.type === 'action')?.text || '';
  const firstDlg = beats.find((b) => b.type === 'dialogue');
  const obstacleBeat = beats.find((b) => OBSTACLE_CUE_RE.test(b.text || b.rawText || ''));
  const turnBeat = [...beats].reverse().find((b) => TURN_CUE_RE.test(b.text || b.rawText || ''));
  const lastBeat = beats[beats.length - 1];
  const hookBeat = [...beats].reverse().find((b) => HOOK_CUE_RE.test(b.text || b.rawText || '')) || lastBeat;
  const lead = scene.characters[0] || '主角';
  const rival = scene.characters[1] || '';

  const goal = firstAction
    ? `${lead}在${scene.location}推进局面：${firstAction.slice(0, 28)}`
    : firstDlg
      ? `${firstDlg.speaker}在${scene.location}亮明意图：「${firstDlg.text.slice(0, 20)}」`
      : `${lead}在${scene.location}完成本场行动`;

  const obstacle = obstacleBeat
    ? `${obstacleBeat.speaker ? `${obstacleBeat.speaker}制造阻力：` : '阻力出现：'}${obstacleBeat.text.slice(0, 28)}`
    : rival
      ? `${rival}与${lead}立场对立，阻碍其达成目标`
      : `${scene.location}局势突变，迫使${lead}应对`;

  const turn = turnBeat
    ? `${turnBeat.speaker ? `${turnBeat.speaker}触发转折：` : '局势转折：'}${turnBeat.text.slice(0, 28)}`
    : lastBeat
      ? `局面落向新状态：${(lastBeat.text || lastBeat.rawText || '').slice(0, 26)}`
      : `${scene.location}局势发生转折`;

  const hook = hookBeat
    ? `${hookBeat.speaker ? `${hookBeat.speaker}抛下悬念：` : '悬念定格：'}${(hookBeat.text || hookBeat.rawText || '').slice(0, 28)}`
    : `${scene.location}留下未决悬念`;

  return { goal, obstacle, turn, hook };
}

function guessAgeBandFromText(text, name) {
  if (!name) return '青年';
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Only descriptors immediately adjacent to the name count; a ±6 window
  //串到同框他人 (张老大俯视瘦弱少年 -> 张老大被标少年).
  const src = String(text || '');
  const adj = new RegExp(`(?:([\u4e00-\u9fff]{0,4})${esc}|${esc}([\u4e00-\u9fff]{0,4}))`).exec(src);
  const snippet = adj ? `${adj[1] || ''} ${adj[2] || ''}` : '';
  if (/(?:老者|老人|老管家|老头|老妇|白发|年迈|老人家|奶奶|爷爷|伯|叔|婆)/.test(snippet) || /(?:伯|婆|爷|奶|老)$/.test(name)) return '老年';
  if (/(?:中年|掌柜|父亲|母亲|老板|老爷|夫人|大叔|阿姨)/.test(snippet)) return '中年';
  if (/(?:幼童|孩童|小女孩|小男孩|幼儿|宝宝|童)/.test(snippet)) return '幼年';
  if (/(?:少年|少女|初中|高中|学生|阿弟|阿妹)/.test(snippet)) return '少年';
  return '青年';
}

function extractInitialWardrobe(text, name) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`${esc}[^。！？；\\n]{0,12}(?:身穿|身着|穿着|一袭|披着)([^，,。！？；\\n]{2,10})`).exec(String(text || ''));
  if (m && cleanStr(m[1])) return cleanStr(m[1]);
  return '';
}

/**
 * 1a) 确定性整章小说 -> 结构化剧本。
 * 保原文对白不改写；长单段落按句拆；全篇角色扫描（有对白时角色不得为空）。
 */
export function generateScriptFromNovel(text, options = {}) {
  const rawText = typeof text === 'string' ? text : text == null ? '' : String(text);
  const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const opts = options && typeof options === 'object' ? options : {};
  const known = normalizeKnownCharacters(opts.characters);
  const defaultLocation = cleanStr(opts.defaultLocation) || '未标场景';
  const defaultTimeOfDay = cleanStr(opts.defaultTimeOfDay) || '日';
  const defaultIntExt = cleanStr(opts.defaultIntExt) || 'INT';
  const maxBeatsPerScene = Number.isFinite(Number(opts.maxBeatsPerScene)) && Number(opts.maxBeatsPerScene) >= 2
    ? Math.floor(Number(opts.maxBeatsPerScene))
    : 12;

  const paragraphs = normalized.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  const contentHash = fnv1aHex(normalized);
  const source = Object.freeze({
    sourceId: cleanStr(opts.sourceId || opts.sourceRef) || `novel_${contentHash}`,
    title: cleanStr(opts.title || opts.sourceTitle) || '未命名章节',
    chapter: cleanStr(opts.chapter || opts.chapterTitle) || '第1章',
    charCount: normalized.length,
    lineCount: normalized ? normalized.split('\n').length : 0,
    paragraphCount: paragraphs.length,
    contentHash,
  });

  if (!normalized.trim()) {
    return {
      schemaVersion: LAOLI_P0_SCHEMA_VERSION,
      source,
      title: source.title,
      characters: [],
      characterProfiles: {},
      scenes: [],
      beats: [],
      dialogueCount: 0,
      hook: '',
      stats: {
        totalChars: 0,
        totalBeats: 0,
        sceneCount: 0,
        dialogueBeatCount: 0,
        actionBeatCount: 0,
        characterCount: 0,
        splitLongParagraphs: 0,
      },
    };
  }

  // First pass: tokenize entire text into ordered beats, preserving quote text verbatim.
  const allBeats = [];
  const discoveredNames = new Set(known.names);
  const speakerHistory = [];
  let splitLongParagraphs = 0;

  let paraOffset = 0;
  for (let pIdx = 0; pIdx < paragraphs.length; pIdx += 1) {
    const para = paragraphs[pIdx];
    const foundAt = normalized.indexOf(para, paraOffset);
    const baseOffset = foundAt >= 0 ? foundAt : paraOffset;
    paraOffset = baseOffset + para.length;

    const tokens = tokenizeQuotesAndNarration(para);
    const hasLongSingleParagraph = paragraphs.length <= 2 && para.length >= 60;
    if (hasLongSingleParagraph && tokens.length >= 2) splitLongParagraphs += 1;

    let pendingNarration = '';
    for (let tIdx = 0; tIdx < tokens.length; tIdx += 1) {
      const tok = tokens[tIdx];
      if (tok.type === 'narration') {
        const sents = splitNarrationSentences(tok.raw);
        if (hasLongSingleParagraph && sents.length >= 2) splitLongParagraphs = Math.max(splitLongParagraphs, 1);
        for (let sIdx = 0; sIdx < sents.length; sIdx += 1) {
          const s = sents[sIdx];
          // Check whether next token is a quote so we keep attribution ready
          const isTagBeforeQuote = sIdx === sents.length - 1 && tokens[tIdx + 1]?.type === 'quote';
          if (isTagBeforeQuote) {
            pendingNarration = s.text;
          }
          // Skip redundant single-word speech tags after a quote
          if (sIdx === 0 && tokens[tIdx - 1]?.type === 'quote' && isPureSpeechTag(s.text)) {
            continue;
          }
          const actionText = s.text;
          if (!isPureSpeechTag(actionText)) {
            // Track ALL known characters mentioned in narration (co-frame),
            // not just the last one — 韩老三领少年 must keep both.
            const resolved = resolveAllKnownInText(actionText, known);
            for (const n of resolved.names) discoveredNames.add(n);
            allBeats.push({
              beatId: `B${String(allBeats.length + 1).padStart(3, '0')}`,
              index: allBeats.length,
              paragraphIndex: pIdx,
              type: 'action',
              speaker: '',
              text: actionText,
              dialogue: '',
              action: actionText,
              rawText: actionText,
              mentionedCharacters: resolved.names,
              extras: resolved.extras,
              sourceSpan: { start: baseOffset + tok.start + s.start, end: baseOffset + tok.start + s.end },
            });
          }
        }
        // If paragraph ended with trailing punctuation before quote, remember full raw tail
        if (tokens[tIdx + 1]?.type === 'quote') {
          pendingNarration = tok.raw;
        } else {
          pendingNarration = '';
        }
      } else if (tok.type === 'quote') {
        const exactDialogue = tok.inner; // 保原文对白，绝不改写!
        const nextTok = tokens[tIdx + 1];
        let speaker = extractLeadingSpeaker(pendingNarration, known);
        if (!speaker && nextTok?.type === 'narration') {
          speaker = extractTrailingSpeaker(nextTok.raw, known);
        }
        if (!speaker && known.names.length > 0 && /(?:由你|你来负责|从今日起|从今天起)/.test(exactDialogue)) {
          // Assignment imperative is spoken by the authority, not the assignee:
          // pick the most recent other speaker.
          speaker = [...speakerHistory].reverse().find((n) => known.names.includes(n)) || '';
        }
        if (!speaker && speakerHistory.length >= 2) {
          // Alternate with previous speaker when two speakers are in rapid back-and-forth
          const prev = speakerHistory[speakerHistory.length - 1];
          const earlier = [...speakerHistory].reverse().find((n) => n !== prev);
          if (earlier) speaker = earlier;
        }
        if (!speaker && speakerHistory.length >= 1) {
          speaker = speakerHistory[speakerHistory.length - 1];
        }
        if (!speaker && discoveredNames.size > 0) {
          speaker = [...discoveredNames][0];
        }
        if (!speaker) {
          speaker = '角色甲';
        }
        discoveredNames.add(speaker);
        speakerHistory.push(speaker);
        if (!known.aliasToName.has(speaker)) {
          known.aliasToName.set(speaker, speaker);
        }

        allBeats.push({
          beatId: `B${String(allBeats.length + 1).padStart(3, '0')}`,
          index: allBeats.length,
          paragraphIndex: pIdx,
          type: 'dialogue',
          speaker,
          text: exactDialogue,
          dialogue: exactDialogue,
          action: '',
          rawText: tok.raw,
          sourceSpan: { start: baseOffset + tok.start, end: baseOffset + tok.end },
        });
        pendingNarration = '';
      }
    }
  }

  // Fallback if text had no quote marks and no punctuation-segmented beats
  if (allBeats.length === 0 && normalized.trim()) {
    allBeats.push({
      beatId: 'B001',
      index: 0,
      paragraphIndex: 0,
      type: 'action',
      speaker: '',
      text: normalized.trim(),
      dialogue: '',
      action: normalized.trim(),
      rawText: normalized.trim(),
      sourceSpan: { start: 0, end: normalized.length },
    });
  }

  // Second pass: group beats into scenes by scene/time markers & paragraph clustering
  const scenes = [];
  let meta = {
    location: defaultLocation,
    timeOfDay: defaultTimeOfDay,
    intExt: defaultIntExt,
    hasExplicitLocation: false,
    hasExplicitTime: false,
  };
  let curBeats = [];
  let curMeta = { ...meta };

  const flushScene = () => {
    if (curBeats.length === 0) return;
    const scNum = scenes.length + 1;
    const sceneId = `SC${String(scNum).padStart(2, '0')}`;
    const scCharsSet = new Set();
    for (const b of curBeats) {
      if (b.speaker) scCharsSet.add(b.speaker);
      for (const n of (b.mentionedCharacters || resolveAllKnownInText(b.rawText, known).names)) {
        scCharsSet.add(n);
      }
    }
    if (scCharsSet.size === 0 && discoveredNames.size > 0) {
      scCharsSet.add([...discoveredNames][0]);
    }
    const beatsWithScene = curBeats.map((b) => ({ ...b, sceneId, sceneNumber: scNum }));
    const dialogues = beatsWithScene
      .filter((b) => b.type === 'dialogue')
      .map((b) => ({ beatId: b.beatId, speaker: b.speaker, text: b.dialogue }));
    const sceneObj = {
      sceneId,
      sceneNumber: scNum,
      intExt: curMeta.intExt,
      location: curMeta.location,
      timeOfDay: curMeta.timeOfDay,
      characters: [...scCharsSet],
      beats: beatsWithScene,
      dialogues,
      sourceRange: {
        start: beatsWithScene[0].sourceSpan.start,
        end: beatsWithScene[beatsWithScene.length - 1].sourceSpan.end,
      },
    };
    const dram = deriveSceneDramaturgy(sceneObj);
    sceneObj.goal = dram.goal;
    sceneObj.obstacle = dram.obstacle;
    sceneObj.turn = dram.turn;
    sceneObj.hook = dram.hook;
    sceneObj.sceneGoal = dram.goal;
    sceneObj.conflict = { goal: dram.goal, obstacle: dram.obstacle, turn: dram.turn };
    scenes.push(sceneObj);
    curBeats = [];
  };

  for (let i = 0; i < allBeats.length; i += 1) {
    const b = allBeats[i];
    const nextMeta = detectSceneMeta(b.rawText, meta, {
      beatType: b.type,
      isParagraphStart: i === 0 || allBeats[i - 1].paragraphIndex !== b.paragraphIndex,
      hasBeats: curBeats.length > 0,
    });
    const shouldSplitByMarker = nextMeta.changed && curBeats.length >= 1;
    // Cluster long single-paragraph chapters into scenes so beats aren't dumped into 1 monolith
    const shouldSplitByCluster = curBeats.length >= maxBeatsPerScene
      && (allBeats.length - i) >= 2
      && (b.type === 'action' || TURN_CUE_RE.test(b.rawText));
    if (shouldSplitByMarker || shouldSplitByCluster) {
      flushScene();
      curMeta = {
        location: nextMeta.location,
        timeOfDay: nextMeta.timeOfDay,
        intExt: nextMeta.intExt,
      };
    } else if (curBeats.length === 0) {
      curMeta = {
        location: nextMeta.location,
        timeOfDay: nextMeta.timeOfDay,
        intExt: nextMeta.intExt,
      };
    } else {
      // Upgrade default placeholders within current scene if first explicit clue arrives
      if (!meta.hasExplicitLocation && nextMeta.hasExplicitLocation) { curMeta.location = nextMeta.location; curMeta.intExt = nextMeta.intExt; }
      if (!meta.hasExplicitTime && nextMeta.hasExplicitTime) curMeta.timeOfDay = nextMeta.timeOfDay;
    }
    meta = nextMeta;
    curBeats.push(b);
  }
  flushScene();

  const characterList = [...discoveredNames];
  const ageHints = { ...(opts.ageHints && typeof opts.ageHints === 'object' ? opts.ageHints : {}) };
  const selfReportedAge = {};
  for (const b of allBeats) {
    if (b.type === 'dialogue' && b.speaker && /我今年|我才|今年我/.test(b.dialogue)) {
      const band = ageBandFromAge(parseChineseAge(b.dialogue));
      if (band) selfReportedAge[b.speaker] = band;
    }
  }
  const characterProfiles = {};
  for (const name of characterList) {
    const base = known.profileMap.get(name) || { name, aliases: [], ageBand: '', wardrobe: '', voice: '', role: '' };
    const ageBand = cleanStr(ageHints[name]) || cleanStr(base.ageBand) || selfReportedAge[name] || guessAgeBandFromText(normalized, name);
    const wardrobe = cleanStr(base.wardrobe) || extractInitialWardrobe(normalized, name) || '常服';
    const voice = cleanStr(base.voice) || `${ageBand}声线，吐字清晰`;
    characterProfiles[name] = {
      name,
      aliases: base.aliases || [],
      age: base.age ?? '',
      ageBand,
      wardrobe,
      voice,
      role: base.role || '',
      lock: base.lock || '',
    };
  }

  const dialogueBeatCount = allBeats.filter((b) => b.type === 'dialogue').length;
  const actionBeatCount = allBeats.filter((b) => b.type === 'action').length;
  const flatBeats = scenes.flatMap((sc) => sc.beats);
  const endingHook = scenes.length > 0 ? scenes[scenes.length - 1].hook : '';

  return {
    schemaVersion: LAOLI_P0_SCHEMA_VERSION,
    source,
    title: source.title,
    characters: characterList,
    characterProfiles,
    scenes,
    beats: flatBeats,
    dialogueCount: dialogueBeatCount,
    hook: endingHook,
    stats: {
      totalChars: normalized.length,
      totalBeats: flatBeats.length,
      sceneCount: scenes.length,
      dialogueBeatCount,
      actionBeatCount,
      characterCount: characterList.length,
      splitLongParagraphs,
    },
  };
}

// Deterministic varied pools for storyboard generation (avoids duplicate expression+action in same scene)
const PERF_EXPRESSION_POOL = Object.freeze([
  '眉峰微压，眼神紧锁',
  '唇角冷收，神色平静',
  '瞳孔微缩，警觉凝视',
  '下颌绷紧，克制不语',
  '眼底浮起讥意，微抬下巴',
  '神情一松，随即警惕回望',
  '目光沉静，略作停顿',
  '咬紧后槽牙，怒意上涌',
]);

const PERF_ACTION_POOL = Object.freeze([
  '指节收紧，身体略向前倾',
  '抬眼迎视对方，肩背稳住',
  '半步后撤，手掌护住身前',
  '微微侧身，目光扫过出口',
  '手指轻敲桌面，节拍一顿',
  '沉肩吐气，下巴微扬',
  '脚步停稳，左手垂落身侧',
  '俯身靠近半寸，声线压低',
]);

const ACTION_EXPRESSION_POOL = Object.freeze([
  '神色专注，呼吸放缓',
  '目光警觉，环顾四周',
  '眉梢轻动，观察动静',
  '眼神一凝，动作果断',
]);

const SHOT_SIZE_CYCLE = Object.freeze(['全景', '中景', '中近景', '近景', '特写', '中近景']);
const CAMERA_CYCLE = Object.freeze([
  '平视固定建立',
  '轻微前推',
  '过肩反打',
  '低角度微仰推',
  '手部与眼神切近',
  '慢横移跟拍',
]);

const EYELINE_POOL = Object.freeze(['右望对手', '左望对手', '直视前方', '低垂看物']);
const TONE_POOL = Object.freeze(['克制', '试探', '冷硬', '压迫', '反击', '低沉']);

function splitLongDialogueClauses(text, maxChars = 18) {
  const s = cleanStr(text);
  const units = countSpokenUnits(s);
  if (units.effectiveChars <= maxChars) return [s];
  // Split at sentence enders first, then commas if still long, preserving exact characters
  const sentenceParts = s.match(/[^。！？；!?]+[。！？；!?]*/g) || [s];
  const chunks = [];
  let buf = '';
  const flush = () => {
    if (cleanStr(buf)) chunks.push(cleanStr(buf));
    buf = '';
  };
  for (const part of sentenceParts) {
    const p = part;
    if (countSpokenUnits(buf + p).effectiveChars <= maxChars) {
      buf += p;
      continue;
    }
    if (buf) flush();
    if (countSpokenUnits(p).effectiveChars <= maxChars) {
      buf = p;
      continue;
    }
    const subParts = p.match(/[^，,、]+[，,、]*/g) || [p];
    for (const sub of subParts) {
      if (countSpokenUnits(buf + sub).effectiveChars <= maxChars) {
        buf += sub;
      } else {
        if (buf) flush();
        buf = sub;
      }
    }
  }
  if (buf) flush();
  // Cap split to 3 parts max for 2-3 shot long-dialogue rule
  if (chunks.length > 3) {
    const merged = [chunks[0], chunks[1], chunks.slice(2).join('')];
    return merged;
  }
  return chunks.length > 0 ? chunks : [s];
}

function inferStressWord(dialogue) {
  const s = cleanStr(dialogue).replace(/[「」『』“”"'，。！？；：、,.!?;:\s]/g, '');
  if (!s) return '无';
  if (s.length <= 3) return s;
  const emphMatch = /(?:滚|死|别|不许|休想|规矩|真相|秘密|住手|扔|动|拿|交出|快|必须|一定|现在|立刻)/.exec(dialogue);
  if (emphMatch) return emphMatch[0];
  return s.slice(0, Math.min(2, s.length));
}

function pickDistinctPerf(usedSet, index, isDialogue) {
  const exprPool = isDialogue ? PERF_EXPRESSION_POOL : ACTION_EXPRESSION_POOL;
  const actPool = PERF_ACTION_POOL;
  for (let offset = 0; offset < exprPool.length * actPool.length; offset += 1) {
    const eIdx = (index + offset) % exprPool.length;
    const aIdx = (index + Math.floor(offset / exprPool.length) + offset) % actPool.length;
    const expression = exprPool[eIdx];
    const action = actPool[aIdx];
    const key = `${expression}||${action}`;
    if (!usedSet.has(key)) {
      usedSet.add(key);
      return { expression, action };
    }
  }
  return { expression: `${exprPool[index % exprPool.length]}（拍${index + 1}）`, action: `${actPool[index % actPool.length]}（拍${index + 1}）` };
}

function buildDefaultColorTone(timeOfDay, opts = {}) {
  const isNight = timeBucketOf(timeOfDay) === 'NIGHT';
  return {
    palette: cleanStr(opts.palette) || (isNight ? '冷蓝灰与琥珀点光' : '低饱和暖灰与木棕'),
    colorTempK: finiteNum(opts.colorTempK) ?? (isNight ? 3600 : 5400),
    saturation: finiteNum(opts.saturation) ?? (isNight ? 0.72 : 0.84),
    filmStock: cleanStr(opts.filmStock) || 'Kodak Vision3 500T',
    grain: finiteNum(opts.grain) ?? (isNight ? 0.28 : 0.16),
    halation: finiteNum(opts.halation) ?? (isNight ? 0.22 : 0.12),
  };
}

/**
 * Lighting from physical sources, never a generic template: explicit scene
 * lighting wins, then anchor words in scene/action text (油灯/月光/小窗),
 * then a time-bucket x INT/EXT fallback with a named source direction.
 */
function deriveSceneLighting({ location = '', timeOfDay = '', intExt = '', sceneLighting = '', anchorText = '' } = {}) {
  const explicit = cleanStr(sceneLighting);
  const bucket = timeBucketOf(timeOfDay);
  const text = `${location} ${anchorText}`;
  // Explicit card lighting only wins when its bucket agrees with the shot:
  // a night card's 月光 must not light a daytime shot at the same location.
  if (explicit) {
    const explicitNight = /(月光|夜色|烛光)/.test(explicit);
    const explicitDay = /(日光|天光|午后|阳光)/.test(explicit);
    if (!(explicitNight && bucket !== 'NIGHT') && !(explicitDay && bucket === 'NIGHT')) return explicit;
  }
  const parts = [];
  if (/(油灯|煤油灯|烛火|灯笼|火把|篝火)/.test(text)) {
    parts.push(bucket === 'DAY' && /(昏暗|破庙|暗)/.test(`${timeOfDay} ${text}`)
      ? '油灯昏黄侧光主照，破窗天光漫射对冲，近亮远暗'
      : '油灯昏黄点光主照，墙面投影拉长，环境暗部偏冷');
  }
  if (bucket === 'NIGHT' && /(月光|月色|残月|浅潭|水面|瀑布|河|湖|溪)/.test(text)) {
    parts.push(/(浅潭|水面|瀑布|河|湖|溪|潭)/.test(text)
      ? '冷银月光主照，水面波纹反光托亮轮廓'
      : '冷银月光斜照，暗部保留蓝灰层次');
  }
  if (/(小窗|破窗|窗棂|门缝)/.test(text) && !parts.length) {
    parts.push(bucket === 'NIGHT' ? '冷蓝夜色透过小窗弱填，室内保留暗部'
      : bucket === 'DUSK' ? '暖橙低角度斜光透过小窗，浮尘可见'
        : '小窗斜射天光，浮尘在光束中可见');
  }
  if (parts.length) return parts.join('；');
  if (bucket === 'NIGHT') return intExt === 'EXT' ? '冷蓝夜空天光勾勒轮廓，地面保留暗部层次' : '弱暖室内实用光主照，冷暗部压住背景';
  if (bucket === 'DUSK') return '低角度暖橙侧逆光，影子拉长';
  if (bucket === 'DAWN') return '清晨青灰天光斜入，薄雾散射';
  return intExt === 'EXT' ? '自然日光斜照，竹影/树影落在地面' : '窗侧天光主照，室内明暗层次分明';
}

function extractPostureHint(text, fallback) {
  const t = cleanStr(text);
  if (/跪/.test(t)) return '跪姿';
  if (/躺|倒地|卧/.test(t)) return '倒地';
  if (/坐/.test(t)) return '坐姿';
  if (/蹲/.test(t)) return '蹲姿';
  if (/跑|奔|冲/.test(t)) return '奔跑';
  if (/退/.test(t)) return '后撤站立';
  if (/站起|起身|站/.test(t)) return '站立';
  return fallback || '站立';
}

function extractHoldingChange(text, prevHolding) {
  const t = cleanStr(text);
  const next = new Set(prevHolding);
  const pick = /(?:拿起|拾起|捡起|握住|握着|攥着|护住|端起|抱着|掏出|取出|抽出)([\u4e00-\u9fff]{1,6})/.exec(t);
  if (pick && pick[1]) {
    const cleaned = pick[1].replace(/(?:往后|向后|转身|低声|沉声|抬头|冷笑).*$/, '').trim();
    if (cleaned.length >= 1 && cleaned.length <= 6) next.add(cleaned);
  }
  const drop = /(?:放下|扔掉|丢弃|收起|藏起|松开)([\u4e00-\u9fff]{1,6})/.exec(t);
  if (drop && drop[1]) {
    const target = drop[1].trim();
    for (const item of [...next]) {
      if (target.includes(item) || item.includes(target)) next.delete(item);
    }
  }
  return [...next].sort();
}

const LOCATION_LABEL_VERB_RE = /(?:走|跑|推|挑|抬|蹲|笑|哭|说|道|问|看|领|站|坐|跪|伸|捞|停|盯|环顾|仰|俯|拍|咬|汗|弯|灌|踉)/;
function isLocationLabelBeat(beat, location) {
  if (!beat || beat.type === 'dialogue' || cleanStr(beat.dialogue)) return false;
  const t = cleanStr(beat.action || beat.text).replace(/[。！？；!?\s]+$/g, '');
  if (!t || t.length > 12 || /[，,：:]/.test(t)) return false;
  if (LOCATION_LABEL_VERB_RE.test(t)) return false;
  return t === cleanStr(location) || LOCATION_NOUNS_RE.test(t);
}
/**
 * Fold beats so silent filler does not dilute dialogue density:
 * drop empty-dialogue stubs and repeated location labels, fold a lone
 * lead-in action into the next dialogue shot, merge consecutive silent
 * actions (max 3). Never invents dialogue.
 */
function collapseSceneBeats(sceneBeats, location, stats) {
  const usable = [];
  let pendingLabel = '';
  for (const beat of sceneBeats) {
    if (beat.type === 'dialogue' && !cleanStr(beat.dialogue || beat.text)) {
      stats.droppedEmptyDialogue += 1;
      continue;
    }
    if (isLocationLabelBeat(beat, location)) {
      stats.droppedLocationLabels += 1;
      if (!pendingLabel) pendingLabel = cleanStr(beat.action || beat.text);
      continue;
    }
    const b = { ...beat };
    if (pendingLabel) {
      // Location label is metadata, not action text: keep it aside instead
      // of gluing "杂役大殿。；" back onto the next beat's action.
      b.locationLabel = pendingLabel;
      b.sourceLocationTags = [...(b.sourceLocationTags || []), pendingLabel];
      pendingLabel = '';
    }
    usable.push(b);
  }
  const folded = [];
  for (let i = 0; i < usable.length; i += 1) {
    const beat = usable[i];
    const isDlg = beat.type === 'dialogue' || Boolean(cleanStr(beat.dialogue));
    const next = usable[i + 1];
    const nextIsDlg = next && (next.type === 'dialogue' || Boolean(cleanStr(next.dialogue)));
    if (!isDlg && nextIsDlg) {
      // Lead-in action rides on the dialogue shot instead of its own silent shot.
      folded.push({
        ...next,
        locationLabel: beat.locationLabel || next.locationLabel || '',
        sourceLocationTags: [...new Set([...(beat.sourceLocationTags || []), ...(next.sourceLocationTags || [])])],
        mentionedCharacters: [...new Set([...(beat.mentionedCharacters || []), ...(next.mentionedCharacters || [])])],
        extras: [...(beat.extras || []), ...(next.extras || [])],
        action: [cleanStr(beat.action || beat.text), cleanStr(next.action)].filter(Boolean).join('；'),
        sourceBeatIds: [beat.beatId, next.beatId].filter(Boolean),
      });
      stats.foldedLeadInActions += 1;
      i += 1;
      continue;
    }
    if (!isDlg) {
      const group = [beat];
      while (group.length < 3 && i + 1 < usable.length) {
        const nx = usable[i + 1];
        if (nx.type === 'dialogue' || cleanStr(nx.dialogue)) break;
        // Stop merging if the following action is a lead-in to dialogue handled above,
        // unless it is the last silent beat before that dialogue.
        const after = usable[i + 2];
        const afterIsDlg = after && (after.type === 'dialogue' || Boolean(cleanStr(after.dialogue)));
        if (afterIsDlg) break;
        group.push(nx);
        i += 1;
      }
      if (group.length > 1) {
        stats.mergedSilentGroups += 1;
        folded.push({
          ...group[0],
          locationLabel: group.map((g) => g.locationLabel).filter(Boolean)[0] || group[0].locationLabel || '',
          sourceLocationTags: [...new Set(group.flatMap((g) => g.sourceLocationTags || []))],
          mentionedCharacters: [...new Set(group.flatMap((g) => g.mentionedCharacters || []))],
          extras: group.flatMap((g) => g.extras || []),
          action: group.map((g) => cleanStr(g.action || g.text)).filter(Boolean).join('；'),
          text: group.map((g) => cleanStr(g.text)).filter(Boolean).join('；'),
          mergedBeatCount: group.length,
          sourceBeatIds: group.map((g) => g.beatId).filter(Boolean),
        });
        continue;
      }
    }
    folded.push(beat);
  }
  return folded;
}

/**
 * 1b) 结构化剧本 -> 分镜段/镜（完整 9 字段 + 5 元字段、非等长节奏、段末不劈句）。
 */
export function generateStoryboardFromScript(script, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const scenes = Array.isArray(script?.scenes) ? script.scenes : [];
  const profiles = script?.characterProfiles && typeof script.characterProfiles === 'object'
    ? script.characterProfiles
    : {};
  const maxSegmentShots = Number.isFinite(Number(opts.maxSegmentShots)) && Number(opts.maxSegmentShots) >= 2
    ? Math.floor(Number(opts.maxSegmentShots))
    : 4;
  // Segment = one generation call. Default Flow unit: <=8s and <=29 dialogue
  // chars; huobao/h3 engines raise the cap to 15s. Explicit opts win.
  const engine = cleanStr(opts.engine || opts.targetEngine || 'flow').toLowerCase();
  const maxSegmentSec = Number.isFinite(Number(opts.maxSegmentSec)) && Number(opts.maxSegmentSec) > 0
    ? Number(opts.maxSegmentSec)
    : (engine === 'flow' ? 8 : 15);
  const maxSegmentDialogueChars = Number.isFinite(Number(opts.maxSegmentDialogueChars)) && Number(opts.maxSegmentDialogueChars) > 0
    ? Number(opts.maxSegmentDialogueChars)
    : Math.floor((maxSegmentSec - 1.5) * 4.5);
  const knownForBoard = normalizeKnownCharacters([
    ...(Array.isArray(script?.characters) ? script.characters : []),
    ...Object.entries(profiles).map(([name, p]) => ({ name, ...(p || {}) })),
  ]);

  const shots = [];
  const segments = [];
  const collapseStats = { droppedEmptyDialogue: 0, droppedLocationLabels: 0, foldedLeadInActions: 0, mergedSilentGroups: 0 };
  const charStateMap = new Map();

  const getCharState = (name) => {
    if (!charStateMap.has(name)) {
      const p = profiles[name] || {};
      charStateMap.set(name, {
        name,
        posture: '站立',
        holding: [],
        wardrobe: cleanStr(p.wardrobe) || deriveWardrobeFromLock(p.lock) || '常服',
        ageBand: cleanStr(p.ageBand) || '青年',
        voice: cleanStr(p.voice) || '自然清亮，节奏稳健',
      });
    }
    return charStateMap.get(name);
  };

  let globalShotIdx = 0;
  let globalSegIdx = 0;
  let cursorSec = 0;

  for (const sc of scenes) {
    const sceneId = cleanStr(sc.sceneId) || `SC${String(sc.sceneNumber || 1).padStart(2, '0')}`;
    const sceneNumber = Number(sc.sceneNumber) || 1;
    const location = cleanStr(sc.location) || '未标场景';
    const timeOfDay = cleanStr(sc.timeOfDay) || '日';
    const scChars = Array.isArray(sc.characters) && sc.characters.length > 0 ? sc.characters : ['角色甲'];
    const sceneBeats = Array.isArray(sc.beats) && sc.beats.length > 0
      ? sc.beats
      : (Array.isArray(sc.dialogues) ? sc.dialogues.map((d, i) => ({
          beatId: d.beatId || `${sceneId}_B${i + 1}`,
          type: 'dialogue',
          speaker: d.speaker || scChars[0],
          dialogue: cleanStr(d.text || d.dialogue),
          text: cleanStr(d.text || d.dialogue),
        })) : []);

    const colorTone = buildDefaultColorTone(timeOfDay, opts);
    const sceneCard = [...(opts.sceneCards || []), ...(opts.manifest?.scenes || []), ...(opts.scenes || [])]
      .find((c) => c && (cleanStr(c.name) === location || cleanStr(c.location) === location));
    const sceneAnchorText = [
      cleanStr(sc.lock), cleanStr(sc.anchors), cleanStr(sceneCard?.lock), cleanStr(sceneCard?.anchors),
      ...sceneBeats.map((b) => cleanStr(b.action || b.text)),
    ].filter(Boolean).join(' ');
    const usedPerf = new Set();
    const sceneShots = [];
    const axisSideMap = new Map();
    const sideFor = (name) => {
      if (!axisSideMap.has(name)) {
        axisSideMap.set(name, axisSideMap.size % 2 === 0 ? 'left' : 'right');
      }
      return axisSideMap.get(name);
    };

    // 0-2s opening hook rule: fold brief pre-dialogue establishing action beats into the first dialogue shot
    // so the very first shot opens with action + dialogue simultaneously (never losing dialogue or exceeding 2s).
    let effectiveBeats = collapseSceneBeats(sceneBeats, location, collapseStats);
    if (globalShotIdx === 0 && effectiveBeats.length >= 2 && !(effectiveBeats[0].type === 'dialogue' || cleanStr(effectiveBeats[0].dialogue))) {
      const firstDlgIdx = effectiveBeats.findIndex((b, idx) => idx > 0 && idx <= 2 && (b.type === 'dialogue' || cleanStr(b.dialogue)));
      if (firstDlgIdx > 0) {
        const leadActions = effectiveBeats.slice(0, firstDlgIdx).map((b) => cleanStr(b.action || b.text)).filter(Boolean);
        const firstDlgBeat = effectiveBeats[firstDlgIdx];
        const leadBeats = effectiveBeats.slice(0, firstDlgIdx);
        effectiveBeats = [
          {
            ...firstDlgBeat,
            locationLabel: leadBeats.map((b) => b.locationLabel).filter(Boolean)[0] || firstDlgBeat.locationLabel || '',
            mentionedCharacters: [...new Set([...leadBeats.flatMap((b) => b.mentionedCharacters || []), ...(firstDlgBeat.mentionedCharacters || [])])],
            extras: [...leadBeats.flatMap((b) => b.extras || []), ...(firstDlgBeat.extras || [])],
            action: [...leadActions, cleanStr(firstDlgBeat.action)].filter(Boolean).join('；'),
          },
          ...effectiveBeats.slice(firstDlgIdx + 1),
        ];
      }
    }

    for (let bIdx = 0; bIdx < effectiveBeats.length; bIdx += 1) {
      const beat = effectiveBeats[bIdx];
      const isDialogue = beat.type === 'dialogue' || Boolean(cleanStr(beat.dialogue));
      const speaker = cleanStr(beat.speaker) || scChars[0];
      const dlgText = isDialogue ? cleanStr(beat.dialogue || beat.text) : '';
      const rawParts = isDialogue ? splitLongDialogueClauses(dlgText, opts.maxDialogueCharsPerShot ?? 18) : [''];
      const splitGroupId = rawParts.length > 1 ? `SG_${sceneId}_${bIdx + 1}` : null;

      for (let pIdx = 0; pIdx < rawParts.length; pIdx += 1) {
        const partText = rawParts[pIdx];
        const isLastPart = pIdx === rawParts.length - 1;
        const continuation = splitGroupId !== null && !isLastPart;
        const perf = pickDistinctPerf(usedPerf, globalShotIdx + pIdx, isDialogue);
        const charState = getCharState(speaker);
        const prevEntry = {
          posture: charState.posture,
          holding: [...charState.holding],
          wardrobe: charState.wardrobe,
          ageBand: charState.ageBand,
        };
        const hasSourceAction = Boolean(cleanStr(beat.action || (!isDialogue ? beat.text : '')));
        const sourceAction = hasSourceAction
          ? cleanStr(beat.action || beat.text)
          : perf.action;
        const actionSource = hasSourceAction ? 'source' : 'template';
        const resolvedFrame = resolveAllKnownInText(sourceAction, knownForBoard);
        const mentioned = [...new Set([...(beat.mentionedCharacters || []), ...resolvedFrame.names])];
        const extras = [...(beat.extras || []), ...resolvedFrame.extras]
          .filter((e, i, arr) => arr.findIndex((x) => x.label === e.label) === i);
        const leadActor = isDialogue ? speaker : (mentioned[0] || speaker);
        const coFrameNames = [...new Set([leadActor, ...(isDialogue ? [speaker] : []), ...mentioned])];
        const crowdMode = extras.length > 0
          ? (extras.some((e) => /(哄笑|围观|议论|惊呼|起哄|让道)/.test(e.activity || '')) ? 'A' : 'B')
          : 'C';
        const shotProps = extractPropsFromText(sourceAction);
        const lighting = deriveSceneLighting({
          location, timeOfDay, intExt: sc.intExt,
          sceneLighting: cleanStr(sc.lighting || sceneCard?.lighting),
          anchorText: `${sceneAnchorText} ${sourceAction}`,
        });
        const nextPosture = extractPostureHint(sourceAction, charState.posture);
        const nextHolding = extractHoldingChange(sourceAction, charState.holding);
        const stateChanged = nextPosture !== prevEntry.posture
          || nextHolding.join(',') !== prevEntry.holding.join(',');

        const exitState = {
          posture: nextPosture,
          holding: [...nextHolding],
          wardrobe: charState.wardrobe,
          ageBand: charState.ageBand,
        };
        charState.posture = exitState.posture;
        charState.holding = [...exitState.holding];

        // Non-uniform realistic duration aligned to speech rate [3.5, 5.0]
        let durationSec;
        if (partText) {
          const range = speechDurationRange(partText);
          // Alternate tighter vs fuller pacing so shot lengths are never uniform
          const pacingFactor = (globalShotIdx % 3 === 0) ? 0.35 : (globalShotIdx % 3 === 1) ? 0.65 : 0.85;
          durationSec = round2(Math.max(range.minSec + 0.25, range.minSec + (range.maxSec - range.minSec) * pacingFactor));
          durationSec = Math.max(1.6, Math.min(8.0, durationSec));
        } else {
          const merged = Number(beat.mergedBeatCount) || 1;
          const chars = cleanStr(sourceAction).length;
          durationSec = round2(Math.min(2.8, Math.max(1.5, 1.35 + 0.4 * merged + 0.015 * Math.min(25, Math.max(0, chars - 10)) + (globalShotIdx % 3) * 0.12)));
        }

        // First shot of episode keeps brisk opening 0-2s action+dialogue hook
        if (globalShotIdx === 0 && durationSec > 2.0 && countSpokenUnits(partText).effectiveChars <= 8) {
          durationSec = 1.9;
        }

        const shotSize = SHOT_SIZE_CYCLE[globalShotIdx % SHOT_SIZE_CYCLE.length];
        const camera = CAMERA_CYCLE[globalShotIdx % CAMERA_CYCLE.length];
        const side = sideFor(leadActor);
        const shotId = `SH${String(globalShotIdx + 1).padStart(3, '0')}`;
        const eyeline = side === 'left' ? '右望对手' : '左望对手';
        const tone = TONE_POOL[globalShotIdx % TONE_POOL.length];
        const sfx = isDialogue
          ? `${location}轻微环境底噪，衣物摩擦声`
          : `${location}环境声，脚步与道具碰撞声`;

        const shot = {
          shotId,
          shotNumber: globalShotIdx + 1,
          sceneId,
          sceneNumber,
          scene: `${location}·${timeOfDay}`,
          timeOfDay,
          visual: hasSourceAction
            ? `${location}${timeOfDay}，${shotSize}：${sourceAction}`
            : `${location}${timeOfDay}，${shotSize}呈现${speaker}${perf.action}，背景可见${sc.intExt === 'EXT' ? `${location}环境与天色` : '室内陈设与门窗光影'}`,
          state: `${speaker}：${prevEntry.posture}→${exitState.posture}，持物[${exitState.holding.join('/') || '无'}]，服装[${exitState.wardrobe}]，年龄段[${exitState.ageBand}]`,
          lighting,
          colorTone: { ...colorTone },
          dialogue: partText,
          stress: inferStressWord(partText),
          voice: `${speaker}：${charState.voice}${tone ? `，语气${tone}` : ''}`,
          sfx,
          shotSize,
          camera,
          durationSec,
          startSec: round2(cursorSec),
          dialogueStartSec: partText ? 0.2 : null,
          expression: perf.expression,
          action: sourceAction || perf.action,
          eyeline: coFrameNames.length > 1 ? eyeline : (partText ? eyeline : EYELINE_POOL[globalShotIdx % EYELINE_POOL.length]),
          tone,
          blocking: coFrameNames.map((n) => `${n}位于画面${sideFor(n) === 'left' ? '左侧' : '右侧'}`).join('，') + '，主轴线保持稳定',
          entrance: bIdx === 0 && pIdx === 0 ? `${speaker}入镜落位` : '承接上镜位置',
          exit: bIdx === effectiveBeats.length - 1 && isLastPart ? '定格留白收尾' : '保持朝向切下镜',
          transition: bIdx === 0 && pIdx === 0 && scenes.indexOf(sc) > 0 ? '场景切换' : '硬切',
          speaker: partText ? speaker : '',
          characters: coFrameNames.map((name) => {
            const st = getCharState(name);
            const entry = name === speaker ? prevEntry : {
              posture: st.posture, holding: [...st.holding], wardrobe: st.wardrobe, ageBand: st.ageBand,
            };
            const exit = name === speaker ? exitState : { ...entry, holding: [...entry.holding] };
            const nSide = sideFor(name);
            return {
              name,
              screenSide: nSide,
              eyeline: nSide === 'left' ? 'right' : 'left',
              posture: entry.posture,
              holding: [...entry.holding],
              wardrobe: entry.wardrobe,
              ageBand: entry.ageBand,
              entryState: entry,
              exitState: exit,
            };
          }),
          leadActor,
          extras,
          crowdMode,
          crowdDirective: crowdMode === 'C' ? '除画内具名角色外无其他人物' : '',
          props: shotProps,
          actionSource,
          locationLabel: beat.locationLabel || '',
          coFrameSummary: coFrameNames.map((n) => `${n}（${sideFor(n) === 'left' ? '左' : '右'}）`).join('与')
            + (extras.length ? `，背景群演：${extras.map((e) => e.label).join('、')}` : ''),
          stateChanged,
          stateChangeNote: stateChanged ? `动作过渡：${sourceAction}` : '',
          splitGroupId,
          partIndex: splitGroupId ? pIdx + 1 : null,
          partTotal: splitGroupId ? rawParts.length : null,
          continuation,
          sourceBeatId: beat.beatId || '',
          sourceBeatIds: beat.sourceBeatIds || (beat.beatId ? [beat.beatId] : []),
        };

        sceneShots.push(shot);
        shots.push(shot);
        globalShotIdx += 1;
        cursorSec = round2(cursorSec + durationSec);
      }
    }

    // Group into generation segments: atomic split-dialogue groups are never
    // separated, segment duration/dialogue chars respect the engine cap
    // (Flow 8s/29字), and a segment never ends on a continuation clause.
    const atomicGroups = [];
    for (const sh of sceneShots) {
      const lastGroup = atomicGroups[atomicGroups.length - 1];
      if (lastGroup && sh.splitGroupId && lastGroup[0].splitGroupId === sh.splitGroupId) {
        lastGroup.push(sh);
      } else {
        atomicGroups.push([sh]);
      }
    }
    const groupDur = (g) => round2(g.reduce((a, x) => a + x.durationSec, 0));
    const groupChars = (g) => g.reduce((a, x) => a + countSpokenUnits(x.dialogue).effectiveChars, 0);
    let bucket = [];
    let bucketCompressTo = 0;
    const flushSegment = () => {
      if (bucket.length === 0) return;
      if (bucketCompressTo > 0) {
        const total = groupDur(bucket);
        const scale = bucketCompressTo / total;
        let acc = 0;
        bucket.forEach((sh, i) => {
          sh.durationSec = i === bucket.length - 1
            ? round2(bucketCompressTo - acc)
            : round2(sh.durationSec * scale);
          acc = round2(acc + sh.durationSec);
        });
        bucketCompressTo = 0;
      }
      globalSegIdx += 1;
      const segmentId = `SEG${String(globalSegIdx).padStart(2, '0')}`;
      let segDur = 0;
      for (const sh of bucket) {
        sh.segmentId = segmentId;
        segDur = round2(segDur + sh.durationSec);
      }
      const dialogueChars = groupChars(bucket);
      const hasDialogue = dialogueChars > 0;
      segments.push({
        segmentId,
        sceneId,
        sceneNumber,
        durationSec: segDur,
        shotIds: bucket.map((s) => s.shotId),
        shots: bucket,
        engine,
        maxSegmentSec,
        dialogueChars,
        hasDialogue,
        segmentType: hasDialogue ? 'dialogue' : 'action_only',
        allowShort: segDur < 4.5,
        durationOverflow: segDur > maxSegmentSec + 1e-6 || dialogueChars > maxSegmentDialogueChars,
        boundaryType: 'GENERATION_ONLY_BOUNDARY',
      });
      bucket = [];
    };
    const compressible = (shotsArr) => {
      const total = groupDur(shotsArr);
      if (total <= maxSegmentSec) return false;
      const scale = maxSegmentSec / total;
      return shotsArr.every((sh) => {
        const scaled = sh.durationSec * scale;
        if (scaled < 1.2) return false;
        const chars = countSpokenUnits(sh.dialogue).effectiveChars;
        return chars === 0 || chars / scaled <= 4.5;
      });
    };
    for (const group of atomicGroups) {
      if (bucket.length > 0) {
        const cand = [...bucket, ...group];
        const overShots = cand.length > maxSegmentShots;
        const overChars = groupChars(cand) > maxSegmentDialogueChars;
        const overDur = groupDur(cand) > maxSegmentSec + 1e-6;
        if (overShots || overChars || (overDur && !compressible(cand))) {
          flushSegment();
        } else if (overDur && compressible(cand)) {
          bucket = cand;
          bucketCompressTo = maxSegmentSec;
          flushSegment();
          continue;
        }
      }
      bucket.push(...group);
      if (bucket.length >= maxSegmentShots && !bucket[bucket.length - 1].continuation) {
        flushSegment();
      }
    }
    flushSegment();
    if (segments.length > 0) segments[segments.length - 1].boundaryType = 'SCENE_END';
  }

  {
    let acc = 0;
    for (const sh of shots) {
      sh.startSec = round2(acc);
      acc = round2(acc + sh.durationSec);
    }
  }
  const totalDurationSec = round2(shots.reduce((sum, s) => sum + s.durationSec, 0));
  const clock = rhythmClock(totalDurationSec);

  return {
    schemaVersion: LAOLI_P0_SCHEMA_VERSION,
    source: script?.source || null,
    characters: Array.isArray(script?.characters) ? [...script.characters] : [],
    scenes: scenes.map((sc) => ({ sceneId: sc.sceneId, sceneNumber: sc.sceneNumber, location: sc.location, timeOfDay: sc.timeOfDay })),
    segments,
    shots,
    totalDurationSec,
    rhythmMeta: clock,
    stats: {
      sceneCount: scenes.length,
      segmentCount: segments.length,
      shotCount: shots.length,
      dialogueShotCount: shots.filter((s) => cleanStr(s.dialogue)).length,
      dialogueShotRatio: shots.length ? round3(shots.filter((s) => cleanStr(s.dialogue)).length / shots.length) : 0,
      charsPerSec: totalDurationSec > 0 ? round3(shots.reduce((n, s) => n + countSpokenUnits(s.dialogue).effectiveChars, 0) / totalDurationSec) : 0,
      collapseStats,
      totalDurationSec,
    },
  };
}

// ============================================================================
// Item 2: 分镜 9 字段校验 + 导入剧本非破坏润色
// ============================================================================

function hasNonEmptyValue(val) {
  if (val === null || val === undefined) return false;
  if (typeof val === 'string') return val.trim().length > 0;
  if (typeof val === 'number') return Number.isFinite(val);
  if (typeof val === 'boolean') return true;
  if (Array.isArray(val)) return val.length > 0;
  if (typeof val === 'object') return Object.keys(val).length > 0;
  return false;
}

/**
 * 2a) 分镜 9 字段 + 5 元字段严格校验（缺栏直接 error，禁静默降级）。
 * 同时校验同场台词镜神态+动作不得重复。
 */
export function validateNineFields(shotsOrInput, options = {}) {
  let shots;
  if (Array.isArray(shotsOrInput)) {
    shots = shotsOrInput;
  } else if (shotsOrInput && typeof shotsOrInput === 'object' && Array.isArray(shotsOrInput.shots)) {
    shots = shotsOrInput.shots;
  } else if (shotsOrInput && typeof shotsOrInput === 'object') {
    shots = [shotsOrInput];
  } else {
    shots = [];
  }

  const issues = [];
  const missingFieldsByShot = {};
  const duplicatePerfPairs = [];
  const perfSeenByScene = new Map();

  if (shots.length === 0) {
    makeIssue(issues, {
      section: 'nineFields',
      code: 'EMPTY_SHOTS',
      severity: 'error',
      target: 'storyboard',
      message: '分镜列表为空，无法执行 9 字段校验',
      suggestion: '传入至少 1 条包含完整 9 字段与 5 元字段的分镜对象',
    });
  }

  shots.forEach((sh, idx) => {
    const id = cleanStr(sh?.shotId || sh?.id) || `SH${String(idx + 1).padStart(3, '0')}`;
    if (!sh || typeof sh !== 'object') {
      makeIssue(issues, {
        section: 'nineFields',
        code: 'INVALID_SHOT',
        severity: 'error',
        target: id,
        message: `第 ${idx + 1} 镜不是有效对象`,
        suggestion: '每镜必须是包含 9 字段与 5 元字段的对象',
      });
      return;
    }

    const missing = [];
    // Check 9 core fields
    for (const field of NINE_FIELDS) {
      if (field === 'dialogue') {
        const hasOwn = Object.prototype.hasOwnProperty.call(sh, 'dialogue');
        if (!hasOwn || typeof sh.dialogue !== 'string') {
          missing.push('dialogue');
          makeIssue(issues, {
            section: 'nineFields',
            code: 'MISSING_NINE_FIELD',
            severity: 'error',
            target: id,
            message: `${id} 缺少 dialogue 字段（无对白镜须显式写空串 ""，禁止省略或降级）`,
            suggestion: '显式提供字符串类型的 dialogue 字段',
          });
        }
        continue;
      }

      if (field === 'colorTone') {
        const ct = sh.colorTone;
        if (!ct || typeof ct !== 'object' || Array.isArray(ct)) {
          missing.push('colorTone');
          makeIssue(issues, {
            section: 'nineFields',
            code: 'MISSING_COLOR_TONE',
            severity: 'error',
            target: id,
            message: `${id} 缺少 colorTone 对象（须含 palette/colorTempK/saturation/filmStock/grain/halation）`,
            suggestion: '补齐完整的 colorTone 六子项对象',
          });
          continue;
        }
        for (const sub of COLOR_TONE_FIELDS) {
          if (sub === 'colorTempK') {
            const k = finiteNum(ct.colorTempK);
            if (k === null || k < 1500 || k > 15000) {
              missing.push(`colorTone.${sub}`);
              makeIssue(issues, {
                section: 'nineFields',
                code: 'INVALID_COLOR_TEMP',
                severity: 'error',
                target: id,
                message: `${id} 的 colorTone.colorTempK 缺失或非法（当前：${String(ct.colorTempK)}）`,
                suggestion: '填写 1500–15000 之间的色温数字 K',
              });
            }
          } else if (!hasNonEmptyValue(ct[sub])) {
            missing.push(`colorTone.${sub}`);
            makeIssue(issues, {
              section: 'nineFields',
              code: 'MISSING_COLOR_TONE_FIELD',
              severity: 'error',
              target: id,
              message: `${id} 的 colorTone 缺少子字段 ${sub}`,
              suggestion: `补齐 colorTone.${sub}，禁止静默降级`,
            });
          }
        }
        continue;
      }

      if (!hasNonEmptyValue(sh[field])) {
        missing.push(field);
        makeIssue(issues, {
          section: 'nineFields',
          code: 'MISSING_NINE_FIELD',
          severity: 'error',
          target: id,
          message: `${id} 缺少 9 字段必填栏 ${field}`,
          suggestion: `补齐 ${field}，严禁静默降级为空或默认跳过`,
        });
      }
    }

    // Check 5 meta fields
    for (const field of SHOT_META_FIELDS) {
      if (field === 'durationSec') {
        const d = finiteNum(sh.durationSec);
        if (d === null || d <= 0) {
          missing.push('durationSec');
          makeIssue(issues, {
            section: 'nineFields',
            code: 'INVALID_DURATION',
            severity: 'error',
            target: id,
            message: `${id} 缺少或非法 durationSec（当前：${String(sh.durationSec)}）`,
            suggestion: '填写大于 0 的镜长秒数',
          });
        }
        continue;
      }
      if (!hasNonEmptyValue(sh[field])) {
        missing.push(field);
        makeIssue(issues, {
          section: 'nineFields',
          code: 'MISSING_META_FIELD',
          severity: 'error',
          target: id,
          message: `${id} 缺少分镜元字段 ${field}`,
          suggestion: `补齐 ${field}（shotSize/camera/durationSec/expression/action）`,
        });
      }
    }

    if (missing.length > 0) missingFieldsByShot[id] = missing;

    // Same-scene dialogue shot duplicate expression + action check
    const dlg = cleanStr(sh.dialogue);
    const expr = cleanStr(sh.expression);
    const act = cleanStr(sh.action);
    const scKey = cleanStr(sh.sceneId || sh.scene) || '__default__';
    if (dlg && expr && act) {
      if (!perfSeenByScene.has(scKey)) perfSeenByScene.set(scKey, new Map());
      const sceneMap = perfSeenByScene.get(scKey);
      const perfKey = `${expr}||${act}`;
      if (sceneMap.has(perfKey)) {
        const prevShotId = sceneMap.get(perfKey);
        duplicatePerfPairs.push({ sceneId: scKey, firstShotId: prevShotId, secondShotId: id, expression: expr, action: act });
        makeIssue(issues, {
          section: 'nineFields',
          code: 'DUPLICATE_EXPRESSION_ACTION_IN_SCENE',
          severity: 'error',
          target: `${prevShotId},${id}`,
          message: `同场（${scKey}）台词镜 ${prevShotId} 与 ${id} 神态+动作完全重复（「${expr}」+「${act}」）`,
          suggestion: '逐镜拉开神态与肢体反应差异，避免模板复制感',
        });
      } else {
        sceneMap.set(perfKey, id);
      }
    }
  });

  const { errorCount, warningCount } = countBySeverity(issues);
  const ok = errorCount === 0;
  return {
    ok,
    errorCount,
    warningCount,
    checkedShots: shots.length,
    missingFieldsByShot,
    duplicatePerfPairs,
    issues: Object.freeze(issues),
    summary: ok
      ? `9 字段校验通过：${shots.length} 镜全部齐全，同场台词镜神态+动作无重复`
      : `9 字段校验未通过：${errorCount} 项 error，${warningCount} 项 warning`,
  };
}

/**
 * 2b) 导入剧本润色：
 *   - 绝不修改入参
 *   - 只补表演层 (expression/action/eyeline/tone) 与调度层 (blocking/entrance/exit/transition)
 *   - 绝不改台词/事件/人物
 *   - 硬伤只报告（hardIssues），绝不擅自重写
 */
export function polishImportedScript(script, options = {}) {
  const inputObj = script && typeof script === 'object' ? script : {};
  const cloned = deepClone(inputObj);
  const polishLog = [];
  const hardIssues = [];
  let performanceAdded = 0;
  let blockingAdded = 0;

  const extractImmutableFingerprint = (obj) => {
    const scs = Array.isArray(obj?.scenes) ? obj.scenes : [];
    const shs = Array.isArray(obj?.shots) ? obj.shots : [];
    return {
      dialogues: stableJson({
        scenes: scs.map((sc) => ({
          id: sc?.sceneId ?? sc?.id ?? '',
          dialogues: sc?.dialogues ?? null,
          beatDialogues: Array.isArray(sc?.beats) ? sc.beats.map((b) => ({ type: b?.type ?? '', speaker: b?.speaker ?? '', text: b?.text ?? '', dialogue: b?.dialogue ?? '' })) : null,
        })),
        shots: shs.map((sh) => ({ id: sh?.shotId ?? sh?.id ?? '', speaker: sh?.speaker ?? '', dialogue: sh?.dialogue ?? null })),
      }),
      events: stableJson({
        scenes: scs.map((sc) => ({
          goal: sc?.goal ?? null,
          obstacle: sc?.obstacle ?? null,
          turn: sc?.turn ?? null,
          hook: sc?.hook ?? null,
          conflict: sc?.conflict ?? null,
          location: sc?.location ?? null,
          timeOfDay: sc?.timeOfDay ?? null,
        })),
      }),
      characters: stableJson({
        top: obj?.characters ?? null,
        scenes: scs.map((sc) => sc?.characters ?? null),
      }),
    };
  };

  const beforeFp = extractImmutableFingerprint(inputObj);

  const pickEmotionTone = (text, idx) => {
    const t = cleanStr(text);
    if (/[！!]|怒|喝|滚|休想|住手/.test(t)) return '强硬急促';
    if (/[？?]|难道|怎么|为何/.test(t)) return '追问逼近';
    if (/……|叹|低声|轻声|沉默/.test(t)) return '低沉克制';
    if (/冷笑|讽刺|笑/.test(t)) return '冷嘲克制';
    return TONE_POOL[idx % TONE_POOL.length];
  };

  const applyLayers = (target, targetId, scChars, speaker, dlgText, usedPerf, idx, isFirstInScene, isLastInScene, isFirstScene) => {
    const isDialogue = Boolean(cleanStr(dlgText));
    const perfCandidate = pickDistinctPerf(usedPerf, idx, isDialogue);
    const charName = cleanStr(speaker) || (scChars[0] || '主角');
    const side = scChars.indexOf(charName) % 2 === 0 ? 'left' : 'right';

    const perfDefaults = {
      expression: perfCandidate.expression,
      action: perfCandidate.action,
      eyeline: isDialogue ? (side === 'left' ? '右望对手' : '左望对手') : '环视环境',
      tone: pickEmotionTone(dlgText, idx),
    };

    for (const field of PERFORMANCE_FIELDS) {
      if (!cleanStr(target[field])) {
        target[field] = perfDefaults[field];
        performanceAdded += 1;
        polishLog.push({ targetId, layer: 'performance', field, value: perfDefaults[field] });
      }
    }

    const blockingDefaults = {
      blocking: `${charName}占画面${side === 'left' ? '左侧' : '右侧'}，保持轴线一致`,
      entrance: isFirstInScene ? `${charName}入镜落位` : '承接上拍站位',
      exit: isLastInScene ? '留白定格收拍' : '保持朝向接下拍',
      transition: isFirstInScene && !isFirstScene ? '场景切换' : '硬切',
    };

    for (const field of BLOCKING_FIELDS) {
      if (!cleanStr(target[field])) {
        target[field] = blockingDefaults[field];
        blockingAdded += 1;
        polishLog.push({ targetId, layer: 'blocking', field, value: blockingDefaults[field] });
      }
    }
  };

  const scenes = Array.isArray(cloned.scenes) ? cloned.scenes : [];
  const shots = Array.isArray(cloned.shots) ? cloned.shots : [];

  if (scenes.length === 0 && shots.length === 0) {
    makeIssue(hardIssues, {
      section: 'polish',
      code: 'EMPTY_SCRIPT',
      severity: 'error',
      target: 'script',
      message: '导入剧本为空（无 scenes 也无 shots），润色只报告不编造',
      suggestion: '先提供包含场次或分镜的剧本对象',
    });
  }

  scenes.forEach((sc, scIdx) => {
    const scId = cleanStr(sc?.sceneId || sc?.id) || `SC${String(scIdx + 1).padStart(2, '0')}`;
    if (!sc || typeof sc !== 'object') {
      makeIssue(hardIssues, {
        section: 'polish',
        code: 'INVALID_SCENE',
        severity: 'error',
        target: scId,
        message: `${scId} 不是有效场次对象`,
        suggestion: '检查导入场次结构',
      });
      return;
    }

    const scChars = Array.isArray(sc.characters) ? sc.characters.map(cleanStr).filter(Boolean) : [];
    if (scChars.length === 0) {
      makeIssue(hardIssues, {
        section: 'polish',
        code: 'MISSING_CHARACTERS',
        severity: 'error',
        target: scId,
        message: `${scId} 缺少出场人物列表 characters（硬伤只报告，不擅自补写）`,
        suggestion: '人工核对并补齐本场 characters',
      });
    }
    if (!cleanStr(sc.location)) {
      makeIssue(hardIssues, {
        section: 'polish',
        code: 'MISSING_LOCATION',
        severity: 'error',
        target: scId,
        message: `${scId} 缺少地点 location`,
        suggestion: '补齐具体拍摄地点',
      });
    }
    if (!cleanStr(sc.timeOfDay)) {
      makeIssue(hardIssues, {
        section: 'polish',
        code: 'MISSING_TIME',
        severity: 'warning',
        target: scId,
        message: `${scId} 缺少时间标识 timeOfDay`,
        suggestion: '补齐具体时段',
      });
    }
    const goal = cleanStr(sc.goal || sc.conflict?.goal || sc.sceneGoal);
    const obstacle = cleanStr(sc.obstacle || sc.conflict?.obstacle);
    const turn = cleanStr(sc.turn || sc.conflict?.turn);
    if (!goal || !obstacle || !turn) {
      makeIssue(hardIssues, {
        section: 'polish',
        code: 'MISSING_CONFLICT',
        severity: 'error',
        target: scId,
        message: `${scId} 冲突要素缺失（${[!goal && 'goal', !obstacle && 'obstacle', !turn && 'turn'].filter(Boolean).join('/')}），润色不改剧情仅报告`,
        suggestion: '人工补全本场 goal/obstacle/turn',
      });
    }

    const usedPerf = new Set();
    const beats = Array.isArray(sc.beats) ? sc.beats : [];
    beats.forEach((b, bIdx) => {
      if (!b || typeof b !== 'object') return;
      const bid = cleanStr(b.beatId || b.id) || `${scId}_B${bIdx + 1}`;
      const speaker = cleanStr(b.speaker);
      const dlgText = b.type === 'dialogue' || cleanStr(b.dialogue) ? cleanStr(b.dialogue || b.text) : '';
      if (speaker && scChars.length > 0 && !scChars.includes(speaker) && !/^(?:VO|OS|旁白|画外音)$/i.test(speaker)) {
        makeIssue(hardIssues, {
          section: 'polish',
          code: 'UNKNOWN_SPEAKER',
          severity: 'error',
          target: bid,
          message: `${bid} 说话人「${speaker}」未在 ${scId} 的 characters 中登记（硬伤只报告）`,
          suggestion: '在场次 characters 中登记该人物或标为 VO/旁白',
        });
      }
      if (countVisibleChars(dlgText) > 50) {
        makeIssue(hardIssues, {
          section: 'polish',
          code: 'LINE_TOO_LONG',
          severity: 'error',
          target: bid,
          message: `${bid} 单句台词 ${countVisibleChars(dlgText)} 字超过 50 字硬上限（润色不改台词）`,
          suggestion: '由编剧或分镜拆镜处理，不得静默改写',
        });
      }
      applyLayers(b, bid, scChars, speaker, dlgText, usedPerf, bIdx, bIdx === 0, bIdx === beats.length - 1, scIdx === 0);
    });

    // Also allow polishing dialogues[] entries without modifying speaker/text
    if (beats.length === 0 && Array.isArray(sc.dialogues)) {
      sc.dialogues.forEach((d, dIdx) => {
        if (!d || typeof d !== 'object') return;
        const did = cleanStr(d.beatId || d.id) || `${scId}_D${dIdx + 1}`;
        const speaker = cleanStr(d.speaker);
        const dlgText = cleanStr(d.text || d.dialogue);
        if (speaker && scChars.length > 0 && !scChars.includes(speaker) && !/^(?:VO|OS|旁白|画外音)$/i.test(speaker)) {
          makeIssue(hardIssues, {
            section: 'polish',
            code: 'UNKNOWN_SPEAKER',
            severity: 'error',
            target: did,
            message: `${did} 说话人「${speaker}」未在 ${scId} 的 characters 中登记`,
            suggestion: '补齐人物登记或标为 VO/旁白',
          });
        }
        applyLayers(d, did, scChars, speaker, dlgText, usedPerf, dIdx, dIdx === 0, dIdx === sc.dialogues.length - 1, scIdx === 0);
      });
    }
  });

  // Polish shots[] if present
  const perfBySceneShots = new Map();
  shots.forEach((sh, sIdx) => {
    if (!sh || typeof sh !== 'object') return;
    const sid = cleanStr(sh.shotId || sh.id) || `SH${String(sIdx + 1).padStart(3, '0')}`;
    const scKey = cleanStr(sh.sceneId || sh.scene) || '__default__';
    if (!perfBySceneShots.has(scKey)) perfBySceneShots.set(scKey, new Set());
    const usedPerf = perfBySceneShots.get(scKey);
    const scObj = scenes.find((sc) => cleanStr(sc?.sceneId || sc?.id) === scKey);
    const scChars = scObj && Array.isArray(scObj.characters) ? scObj.characters.map(cleanStr).filter(Boolean) : [];
    const speaker = cleanStr(sh.speaker);
    const dlgText = cleanStr(sh.dialogue);
    applyLayers(sh, sid, scChars, speaker, dlgText, usedPerf, sIdx, sIdx === 0, sIdx === shots.length - 1, scKey === cleanStr(scenes[0]?.sceneId));
  });

  const afterFp = extractImmutableFingerprint(cloned);
  const diffGuard = Object.freeze({
    dialogueChanged: beforeFp.dialogues !== afterFp.dialogues,
    eventsChanged: beforeFp.events !== afterFp.events,
    charactersChanged: beforeFp.characters !== afterFp.characters,
  });

  const { errorCount, warningCount } = countBySeverity(hardIssues);
  return {
    ok: errorCount === 0 && !diffGuard.dialogueChanged && !diffGuard.eventsChanged && !diffGuard.charactersChanged,
    script: cloned,
    addedCount: performanceAdded + blockingAdded,
    performanceAdded,
    blockingAdded,
    polishLog: Object.freeze(polishLog),
    hardIssues: Object.freeze(hardIssues),
    issues: Object.freeze(hardIssues),
    diffGuard,
    errorCount,
    warningCount,
    summary: `润色完成：补齐表演层 ${performanceAdded} 项、调度层 ${blockingAdded} 项，台词/事件/人物零改动，硬伤 error ${errorCount} / warning ${warningCount}`,
  };
}

// ============================================================================
// Item 3: 节奏时钟 (Rhythm Clock / Speech Duration / C27)
// ============================================================================

function interpolateAnchor(totalSec, key) {
  const anchors = RHYTHM_ANCHORS;
  if (totalSec <= anchors[0].totalSec) {
    return (totalSec / anchors[0].totalSec) * anchors[0][key];
  }
  const last = anchors[anchors.length - 1];
  if (totalSec >= last.totalSec) {
    return (totalSec / last.totalSec) * last[key];
  }
  for (let i = 0; i + 1 < anchors.length; i += 1) {
    const a = anchors[i];
    const b = anchors[i + 1];
    if (totalSec >= a.totalSec && totalSec <= b.totalSec) {
      const ratio = (totalSec - a.totalSec) / (b.totalSec - a.totalSec);
      return a[key] + (b[key] - a[key]) * ratio;
    }
  }
  return last[key];
}

/**
 * 3a) 节奏时钟：30s->10-12 镜，25s->8-11 镜，15s->5-7 镜，其余线性插值/比例外推。
 */
export function rhythmClock(totalSec, options = {}) {
  const sec = finiteNum(totalSec);
  if (sec === null || sec <= 0) {
    return Object.freeze({
      ok: false,
      totalSec: sec ?? 0,
      minShots: 0,
      maxShots: 0,
      targetShots: 0,
      avgShotSec: 0,
      openingWindowSec: 2,
      minVariance: 0.08,
      maxSameLengthRatio: 0.5,
      speechRateMin: SPEECH_RATE_MIN,
      speechRateMax: SPEECH_RATE_MAX,
      interpolated: false,
      recommendedDurations: Object.freeze([]),
      error: 'totalSec 必须是大于 0 的有限数值',
    });
  }

  const exact = RHYTHM_ANCHORS.find((a) => Math.abs(a.totalSec - sec) < 1e-6);
  const minShots = exact ? exact.minShots : Math.max(1, Math.round(interpolateAnchor(sec, 'minShots')));
  const maxShots = exact ? exact.maxShots : Math.max(minShots, Math.round(interpolateAnchor(sec, 'maxShots')));
  const targetShots = exact
    ? exact.recommendedShots
    : Math.min(maxShots, Math.max(minShots, Math.round(interpolateAnchor(sec, 'recommendedShots'))));

  // Generate non-uniform recommended durations summing to sec
  const weights = [];
  for (let i = 0; i < targetShots; i += 1) {
    // Rhythmic short-medium-long wave (first shot brisk <= 2s hook)
    if (i === 0) weights.push(0.68);
    else if (i % 3 === 1) weights.push(1.22);
    else if (i % 3 === 2) weights.push(0.86);
    else weights.push(1.1);
  }
  const weightSum = weights.reduce((a, b) => a + b, 0);
  const recommendedDurations = weights.map((w) => round2((sec * w) / weightSum));
  const diff = round2(sec - recommendedDurations.reduce((a, b) => a + b, 0));
  if (recommendedDurations.length > 0 && Math.abs(diff) > 0) {
    recommendedDurations[recommendedDurations.length - 1] = round2(recommendedDurations[recommendedDurations.length - 1] + diff);
  }

  return Object.freeze({
    ok: true,
    totalSec: round2(sec),
    minShots,
    maxShots,
    targetShots,
    avgShotSec: round2(sec / targetShots),
    openingWindowSec: 2,
    minVariance: finiteNum(options.minVariance) ?? 0.08,
    maxSameLengthRatio: finiteNum(options.maxSameLengthRatio) ?? 0.5,
    speechRateMin: SPEECH_RATE_MIN,
    speechRateMax: SPEECH_RATE_MAX,
    interpolated: !exact,
    recommendedDurations: Object.freeze(recommendedDurations),
  });
}

/**
 * 3b) 台词按 3.5-5 字/秒反推镜长下限/上限。
 */
export function speechDurationRange(dialogue, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const minRate = finiteNum(opts.minRate) ?? SPEECH_RATE_MIN;
  const maxRate = finiteNum(opts.maxRate) ?? SPEECH_RATE_MAX;
  const bufferSec = finiteNum(opts.actionBufferSec) ?? 0.3;
  const { cjkChars, latinTokens, effectiveChars } = countSpokenUnits(dialogue);

  if (effectiveChars <= 0) {
    return Object.freeze({
      cjkChars: 0,
      latinTokens: 0,
      effectiveChars: 0,
      minRate,
      maxRate,
      actionBufferSec: bufferSec,
      minSec: 0,
      maxSec: 0,
      recommendedSec: 0,
      minWithBufferSec: round2(bufferSec),
      maxWithBufferSec: round2(bufferSec),
      suggestedSplitShots: 1,
    });
  }

  const minSec = round2(effectiveChars / maxRate); // 5.0 字/秒 => 下限
  const maxSec = round2(effectiveChars / minRate); // 3.5 字/秒 => 上限
  const recommendedSec = round2((minSec + maxSec) / 2);
  const suggestedSplitShots = minSec <= 5 ? 1 : Math.min(3, Math.max(2, Math.ceil(recommendedSec / 4.5)));

  return Object.freeze({
    cjkChars,
    latinTokens,
    effectiveChars,
    minRate,
    maxRate,
    actionBufferSec: bufferSec,
    minSec,
    maxSec,
    recommendedSec,
    minWithBufferSec: round2(minSec + bufferSec),
    maxWithBufferSec: round2(maxSec + bufferSec),
    suggestedSplitShots,
  });
}

const INCOMPLETE_END_RE = /(?:[，,、：:；;—\-（(]$|\[续\]|\(未完\)|（未完）|未完待续)/;
const DANGLING_CONNECTIVE_RE = /(?:但是|因为|所以|如果|虽然|而且|然后|接着|可是|不过|为了|只要|除非|于是|然而)$/;

function isIncompleteSegmentTail(shot) {
  if (!shot || typeof shot !== 'object') return false;
  if (shot.continuation === true || shot.isContinuation === true || shot.splitContinuation === true
      || shot.endsMidSentence === true || shot.incompleteSentence === true) {
    return true;
  }
  const dlg = cleanStr(shot.dialogue);
  if (!dlg) return false;
  if (INCOMPLETE_END_RE.test(dlg)) return true;
  if (DANGLING_CONNECTIVE_RE.test(dlg.replace(/[。.!！?？…]+$/, ''))) return true;
  return false;
}

/**
 * 3c) 节奏时钟 + 禁等长 + 首镜0-2s边动作边进词 + 语速下限 + 长台词同段/段末禁劈句 + C27对话密度校验。
 */
export function validateRhythmClock(input, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  let shots = [];
  let explicitSegments = null;
  let sourceInput = opts.source || null;

  if (Array.isArray(input)) {
    shots = input;
  } else if (input && typeof input === 'object') {
    shots = Array.isArray(input.shots) ? input.shots : [];
    if (Array.isArray(input.segments)) explicitSegments = input.segments;
    if (!sourceInput && input.source) sourceInput = input.source;
    if (shots.length === 0 && explicitSegments) {
      shots = explicitSegments.flatMap((seg) => (Array.isArray(seg?.shots) ? seg.shots.map((sh) => ({ ...sh, segmentId: sh.segmentId || seg.segmentId || seg.id })) : []));
    }
  }

  const issues = [];
  const durations = shots.map((sh) => finiteNum(sh?.durationSec) ?? 0).filter((d) => d > 0);
  const computedTotal = round2(durations.reduce((a, b) => a + b, 0));
  const totalSec = finiteNum(opts.totalSec ?? (!Array.isArray(input) ? input?.totalSec : null)) ?? computedTotal;
  const clock = rhythmClock(totalSec, opts);

  if (shots.length === 0) {
    makeIssue(issues, {
      section: 'rhythmClock',
      code: 'EMPTY_SHOTS',
      severity: 'error',
      target: 'timeline',
      message: '镜头列表为空，无法校验节奏时钟',
      suggestion: '提供包含 durationSec/action/dialogue 的镜头数组',
    });
    const { errorCount, warningCount } = countBySeverity(issues);
    return {
      ok: false,
      errorCount,
      warningCount,
      clock,
      stats: { shotCount: 0, totalSec, variance: 0, stdDev: 0, sameLengthRatio: 0 },
      c27: { dialogueShotRatio: 0, dialogueTimeRatio: 0, totalDialogueChars: 0, charsPerSec: 0 },
      issues: Object.freeze(issues),
      summary: `节奏时钟校验未通过：无镜头`,
    };
  }

  // 1. Shot count vs rhythmClock range
  if (clock.ok && (shots.length < clock.minShots || shots.length > clock.maxShots)) {
    makeIssue(issues, {
      section: 'rhythmClock',
      code: 'SHOT_COUNT_OUT_OF_RANGE',
      severity: opts.strictShotCount === false ? 'warning' : 'error',
      target: 'timeline',
      message: `${totalSec}s 时长镜头数为 ${shots.length} 镜，超出节奏时钟区间 [${clock.minShots}, ${clock.maxShots}] 镜`,
      suggestion: `调整镜数到 ${clock.minShots}–${clock.maxShots} 镜（推荐 ${clock.targetShots} 镜）`,
    });
  }

  // 2. 禁等长：方差与同长占比
  const mean = durations.length > 0 ? durations.reduce((a, b) => a + b, 0) / durations.length : 0;
  const variance = durations.length > 0
    ? round3(durations.reduce((sum, d) => sum + (d - mean) ** 2, 0) / durations.length)
    : 0;
  const stdDev = round3(Math.sqrt(variance));
  const freq = new Map();
  for (const d of durations) {
    const bucket = d.toFixed(1);
    freq.set(bucket, (freq.get(bucket) || 0) + 1);
  }
  const maxSameCount = freq.size > 0 ? Math.max(...freq.values()) : 0;
  const sameLengthRatio = durations.length > 0 ? round3(maxSameCount / durations.length) : 0;

  if (durations.length >= 3) {
    if (variance < (opts.minVariance ?? 0.05)) {
      makeIssue(issues, {
        section: 'rhythmClock',
        code: 'UNIFORM_SHOT_LENGTH',
        severity: 'error',
        target: 'timeline',
        message: `镜长过于均匀（方差 ${variance} < 0.05，同长占比 ${(sameLengthRatio * 100).toFixed(0)}%），违反禁等长规则`,
        suggestion: '按台词长短与情绪张力错落安排短切（1.5–2s）与停留镜（3–5s）',
      });
    } else if (sameLengthRatio >= (opts.sameLengthErrorRatio ?? 0.7)) {
      makeIssue(issues, {
        section: 'rhythmClock',
        code: 'SAME_LENGTH_RATIO_HIGH',
        severity: 'error',
        target: 'timeline',
        message: `同长镜头占比达 ${(sameLengthRatio * 100).toFixed(0)}%（≥70%），节奏呆板`,
        suggestion: '打散相同镜长分布，避免机械等长切分',
      });
    } else if (sameLengthRatio > (opts.maxSameLengthRatio ?? 0.5)) {
      makeIssue(issues, {
        section: 'rhythmClock',
        code: 'SAME_LENGTH_RATIO_WARN',
        severity: 'warning',
        target: 'timeline',
        message: `同长镜头占比 ${(sameLengthRatio * 100).toFixed(0)}% 高于建议上限 50%`,
        suggestion: '适当微调部分镜长以拉开呼吸感',
      });
    }
  }

  // 3. 首镜 0-2s 边动作边进词校验
  const firstShot = shots[0];
  const firstId = cleanStr(firstShot?.shotId || firstShot?.id) || 'SH001';
  const firstAction = cleanStr(firstShot?.action || firstShot?.visual);
  const firstDlg = cleanStr(firstShot?.dialogue);
  const firstDlgStart = finiteNum(firstShot?.dialogueStartSec ?? firstShot?.dialogueOffsetSec);

  if (!firstAction) {
    makeIssue(issues, {
      section: 'rhythmClock',
      code: 'OPENING_MISSING_ACTION',
      severity: 'error',
      target: firstId,
      message: `首镜 ${firstId} 缺少动作描写，未做到 0–2s 边动作边进词`,
      suggestion: '首镜开场 0–2s 内同步交代动作与核心信息',
    });
  }
  if (!opts.silentOpening) {
    if (firstDlg) {
      if (firstDlgStart !== null && firstDlgStart > 2) {
        makeIssue(issues, {
          section: 'rhythmClock',
          code: 'OPENING_DIALOGUE_AFTER_2S',
          severity: 'error',
          target: firstId,
          message: `首镜 ${firstId} 台词延迟至 ${firstDlgStart}s 才进入，超过 0–2s 黄金窗口`,
          suggestion: '将首句进词提前到 0–2s 内，边动作边开声',
        });
      }
    } else {
      // Check if an immediate follow-up shot starts at <= 2s with dialogue
      const secondShot = shots[1];
      const firstDur = finiteNum(firstShot?.durationSec) ?? 0;
      const secondStart = finiteNum(secondShot?.startSec) ?? firstDur;
      const secondDlg = cleanStr(secondShot?.dialogue);
      if (!(secondDlg && secondStart <= 2.0)) {
        makeIssue(issues, {
          section: 'rhythmClock',
          code: 'OPENING_LATE_DIALOGUE',
          severity: 'error',
          target: firstId,
          message: `0–2s 开场窗口内未见进词对白（首镜 ${firstId} 无台词且次镜未能于 2s 内开声）`,
          suggestion: '首镜 0–2s 内边动作边进词，或缩短前奏空镜至 <2s',
        });
      }
    }
  }

  // 4. 台词 3.5-5 字/秒反推镜长下限校验
  let dialogueShotCount = 0;
  let dialogueTimeSec = 0;
  let totalDialogueChars = 0;
  const splitGroups = new Map();

  shots.forEach((sh, idx) => {
    const id = cleanStr(sh?.shotId || sh?.id) || `SH${String(idx + 1).padStart(3, '0')}`;
    const dlg = cleanStr(sh?.dialogue);
    const dur = finiteNum(sh?.durationSec) ?? 0;
    const segId = cleanStr(sh?.segmentId) || 'SEG01';

    if (sh?.splitGroupId) {
      if (!splitGroups.has(sh.splitGroupId)) splitGroups.set(sh.splitGroupId, []);
      splitGroups.get(sh.splitGroupId).push({ shotId: id, segmentId: segId, shot: sh });
    }

    if (dlg) {
      dialogueShotCount += 1;
      dialogueTimeSec += dur;
      const range = speechDurationRange(dlg, opts);
      totalDialogueChars += range.effectiveChars;

      if (dur > 0 && dur < range.minSec - 0.05) {
        makeIssue(issues, {
          section: 'rhythmClock',
          code: 'SPEECH_DURATION_TOO_SHORT',
          severity: 'error',
          target: id,
          message: `${id} 台词 ${range.effectiveChars} 字镜长仅 ${dur}s，低于 5 字/秒语速下限 ${range.minSec}s`,
          suggestion: `延长至 ≥${range.minSec}s（建议 ${range.recommendedSec}s），或同段拆成 2–3 镜`,
        });
      } else if (dur > 0 && dur < range.recommendedSec * 0.8) {
        makeIssue(issues, {
          section: 'rhythmClock',
          code: 'SPEECH_PACE_TIGHT',
          severity: 'warning',
          target: id,
          message: `${id} 台词 ${range.effectiveChars} 字配 ${dur}s 偏赶（推荐 ${range.recommendedSec}s）`,
          suggestion: '适当留出表演与呼吸余量',
        });
      }

      if (range.minSec > 5.6 && !sh?.splitGroupId && sh?.continuation !== true) {
        makeIssue(issues, {
          section: 'rhythmClock',
          code: 'LONG_DIALOGUE_UNSPLIT',
          severity: 'warning',
          target: id,
          message: `${id} 单镜长台词 ${range.effectiveChars} 字（下限 ${range.minSec}s）建议同段拆为 2–3 镜`,
          suggestion: '在句逗处同段拆镜，并避免段末劈句',
        });
      }
    }
  });

  // 5. 长台词跨 2-3 镜须同段
  for (const [groupId, members] of splitGroups.entries()) {
    const segSet = new Set(members.map((m) => m.segmentId));
    if (segSet.size > 1) {
      makeIssue(issues, {
        section: 'rhythmClock',
        code: 'LONG_DIALOGUE_CROSS_SEGMENT',
        severity: 'error',
        target: members.map((m) => m.shotId).join(','),
        message: `长台词组 ${groupId} 被拆跨多个生成段（${[...segSet].join('、')}），违反同段原则`,
        suggestion: '将同一长台词的 2–3 镜收敛到同一 segmentId 内',
      });
    }
    if (members.length > 3) {
      makeIssue(issues, {
        section: 'rhythmClock',
        code: 'LONG_DIALOGUE_TOO_MANY_SHOTS',
        severity: 'warning',
        target: groupId,
        message: `长台词组 ${groupId} 拆为 ${members.length} 镜，超过推荐的 2–3 镜`,
        suggestion: '精简切分或合并短句',
      });
    }
  }

  // 6. 段末禁劈句校验
  const segmentBuckets = [];
  if (explicitSegments && explicitSegments.length > 0) {
    for (const seg of explicitSegments) {
      const segId = cleanStr(seg?.segmentId || seg?.id) || `SEG_${segmentBuckets.length + 1}`;
      const segShots = Array.isArray(seg?.shots)
        ? seg.shots
        : shots.filter((s) => cleanStr(s?.segmentId) === segId);
      if (segShots.length > 0) segmentBuckets.push({ segmentId: segId, shots: segShots });
    }
  } else {
    const bySeg = new Map();
    for (const sh of shots) {
      const segId = cleanStr(sh?.segmentId) || 'SEG01';
      if (!bySeg.has(segId)) bySeg.set(segId, []);
      bySeg.get(segId).push(sh);
    }
    for (const [segId, list] of bySeg.entries()) {
      segmentBuckets.push({ segmentId: segId, shots: list });
    }
  }

  for (let i = 0; i < segmentBuckets.length; i += 1) {
    const bucket = segmentBuckets[i];
    const lastShot = bucket.shots[bucket.shots.length - 1];
    const lastId = cleanStr(lastShot?.shotId || lastShot?.id) || `${bucket.segmentId}_END`;
    const nextFirst = segmentBuckets[i + 1]?.shots?.[0];
    const crossContinue = Boolean(nextFirst && nextFirst.continuationOf && nextFirst.continuationOf === lastId);
    if (isIncompleteSegmentTail(lastShot) || crossContinue) {
      makeIssue(issues, {
        section: 'rhythmClock',
        code: 'SEGMENT_END_SPLIT_SENTENCE',
        severity: 'error',
        target: lastId,
        message: `段 ${bucket.segmentId} 末镜 ${lastId} 出现劈句/未完句或 continuation 标记（「${cleanStr(lastShot?.dialogue).slice(-18)}」）`,
        suggestion: '段末必须收在完整句末，未完句或续说镜请移入同一段内',
      });
    }
  }

  // 7. C27 对话密度下限校验
  const c27Opts = opts.c27 && typeof opts.c27 === 'object' ? opts.c27 : {};
  const minDialogueShotRatio = finiteNum(c27Opts.minDialogueShotRatio) ?? 0.35;
  const minCharsPerSec = finiteNum(c27Opts.minCharsPerSec) ?? 0.8;
  const dialogueShotRatio = round3(dialogueShotCount / shots.length);
  const dialogueTimeRatio = totalSec > 0 ? round3(dialogueTimeSec / totalSec) : 0;
  const charsPerSec = totalSec > 0 ? round3(totalDialogueChars / totalSec) : 0;

  let retentionRatio = null;
  if (typeof sourceInput === 'string' && sourceInput.trim()) {
    const quoteTokens = tokenizeQuotesAndNarration(sourceInput).filter((t) => t.type === 'quote');
    const srcChars = quoteTokens.reduce((sum, q) => sum + countSpokenUnits(q.inner).effectiveChars, 0);
    if (srcChars > 0) {
      retentionRatio = round3(totalDialogueChars / srcChars);
      if (retentionRatio < (finiteNum(c27Opts.blockRetention) ?? 0.75)) {
        makeIssue(issues, {
          section: 'rhythmClock',
          code: 'C27_RETENTION_LOW',
          severity: 'error',
          target: 'C27',
          message: `C27 对话保留率仅 ${(retentionRatio * 100).toFixed(1)}%（<75%），疑似大量压缩或漏词`,
          suggestion: '补齐丢失原文对白，避免用空镜/叙述覆盖台词',
        });
      } else if (retentionRatio < (finiteNum(c27Opts.warnRetention) ?? 0.9)) {
        makeIssue(issues, {
          section: 'rhythmClock',
          code: 'C27_RETENTION_WARN',
          severity: 'warning',
          target: 'C27',
          message: `C27 对话保留率 ${(retentionRatio * 100).toFixed(1)}% 低于告警线 90%`,
          suggestion: '复核是否有句尾/短句被静默删减',
        });
      }
    }
  }

  // Dilution (foldable silent runs / stubs / labels) is a pipeline error;
  // a genuinely dialogue-sparse source, already collapsed, is a warning —
  // never pressure to invent dialogue.
  let silentRun = 0;
  let foldableSilentRunCount = 0;
  for (const sh of shots) {
    const silent = !cleanStr(sh?.dialogue);
    const stubOrLabel = silent && (!cleanStr(sh?.action) || isLocationLabelBeat({ type: 'action', action: sh.action }, sh.scene));
    if (stubOrLabel) foldableSilentRunCount += 1;
    silentRun = silent ? silentRun + 1 : 0;
    if (silentRun >= 3) foldableSilentRunCount += 1;
  }
  const densityDiagnosis = foldableSilentRunCount > 0 ? 'PIPELINE_DILUTION' : 'SOURCE_SPARSE';
  if (!opts.silentAllowed) {
    const sev = foldableSilentRunCount > 0 || opts.strictDialogueMode === 'error' ? 'error' : 'warning';
    if (dialogueShotRatio < minDialogueShotRatio) {
      makeIssue(issues, {
        section: 'rhythmClock',
        code: sev === 'error' ? 'C27_DIALOGUE_SHOT_RATIO_LOW' : 'C27_SOURCE_SPARSE_RATIO_WARN',
        severity: sev,
        target: 'C27',
        message: `C27 对话镜占比仅 ${(dialogueShotRatio * 100).toFixed(1)}%（低于下限 ${(minDialogueShotRatio * 100).toFixed(0)}%，诊断 ${densityDiagnosis}）`,
        suggestion: sev === 'error' ? '存在可折叠无台词水镜/空台词伪镜/重复地点标签，先折叠去重' : '源文本本身对白少且已折叠，禁止造词；可缩短目标时长或核查漏抽对白',
      });
    }
    if (charsPerSec < minCharsPerSec) {
      makeIssue(issues, {
        section: 'rhythmClock',
        code: sev === 'error' ? 'C27_DIALOGUE_DENSITY_LOW' : 'C27_SOURCE_SPARSE_DENSITY_WARN',
        severity: sev,
        target: 'C27',
        message: `C27 对话密度 ${charsPerSec} 字/秒低于下限 ${minCharsPerSec} 字/秒（诊断 ${densityDiagnosis}）`,
        suggestion: sev === 'error' ? '压缩无信息空镜时长，禁止造词拉密度' : '源文本本身对白少且已折叠，禁止造词；可缩短目标时长或核查漏抽对白',
      });
    }
  }

  const { errorCount, warningCount } = countBySeverity(issues);
  const ok = errorCount === 0;
  return {
    ok,
    errorCount,
    warningCount,
    clock,
    stats: {
      shotCount: shots.length,
      totalSec: round2(totalSec),
      meanShotSec: round2(mean),
      variance,
      stdDev,
      sameLengthRatio,
      segmentCount: segmentBuckets.length,
    },
    c27: {
      dialogueShotCount,
      dialogueShotRatio,
      dialogueTimeSec: round2(dialogueTimeSec),
      dialogueTimeRatio,
      totalDialogueChars: round2(totalDialogueChars),
      charsPerSec,
      retentionRatio,
    },
    issues: Object.freeze(issues),
    summary: ok
      ? `节奏时钟校验通过：${shots.length} 镜/${round2(totalSec)}s，方差 ${variance}，C27 密度 ${charsPerSec} 字/秒`
      : `节奏时钟校验未通过：${errorCount} 项 error，${warningCount} 项 warning`,
  };
}

// ============================================================================
// Item 4: D1-D5 / V1-V5 / blocking
// ============================================================================

function normalizeDirectorEntry(entry, topLanded) {
  if (typeof entry === 'string') {
    const text = cleanStr(entry);
    const landedRaw = topLanded;
    const landedIn = Array.isArray(landedRaw)
      ? landedRaw.map(cleanStr).filter(Boolean)
      : cleanStr(landedRaw) ? [cleanStr(landedRaw)] : [];
    return { text, landedIn };
  }
  if (entry && typeof entry === 'object') {
    const text = cleanStr(entry.text || entry.content || entry.value);
    const rawLanded = entry.landedIn ?? topLanded;
    const landedIn = Array.isArray(rawLanded)
      ? rawLanded.map(cleanStr).filter(Boolean)
      : cleanStr(rawLanded) ? [cleanStr(rawLanded)] : [];
    return { text, landedIn };
  }
  return { text: '', landedIn: [] };
}

/**
 * 4a) 校验导演核心 D1-D5：必填、总字数 ≤ 150 字、写后核销 landedIn。
 */
export function validateDirectorCore(directorCore, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const maxTotalChars = finiteNum(opts.maxTotalChars) ?? DIRECTOR_MAX_TOTAL_CHARS;
  const issues = [];
  const src = directorCore && typeof directorCore === 'object' ? directorCore : {};
  const topLandedMap = src.landedIn && typeof src.landedIn === 'object'
    ? src.landedIn
    : (opts.landedIn && typeof opts.landedIn === 'object' ? opts.landedIn : {});

  let validIds = null;
  if (Array.isArray(opts.validShotIds)) {
    validIds = new Set(opts.validShotIds.map(cleanStr).filter(Boolean));
  } else if (Array.isArray(opts.shots)) {
    validIds = new Set(opts.shots.map((s) => cleanStr(s?.shotId || s?.id)).filter(Boolean));
  }

  let totalChars = 0;
  const ledger = {};
  const unlandedKeys = [];

  for (const key of DIRECTOR_CORE_KEYS) {
    const { text, landedIn } = normalizeDirectorEntry(src[key], topLandedMap[key]);
    const charCount = countVisibleChars(text);
    totalChars += charCount;

    if (!text) {
      makeIssue(issues, {
        section: 'directorCore',
        code: 'DIRECTOR_D_MISSING',
        severity: 'error',
        target: key,
        message: `缺少导演核心条目 ${key}`,
        suggestion: `补齐 ${key}（D1–D5 合计 ≤ ${maxTotalChars} 字）`,
      });
    }

    let verified = false;
    if (landedIn.length === 0) {
      unlandedKeys.push(key);
      makeIssue(issues, {
        section: 'directorCore',
        code: 'DIRECTOR_NOT_LANDED',
        severity: 'error',
        target: key,
        message: `${key} 缺少写后核销 landedIn，无法证明已落镜`,
        suggestion: `填写 ${key}.landedIn（如 ["SH001","SH002"]）完成落镜核销`,
      });
    } else if (validIds) {
      const unknown = landedIn.filter((id) => !validIds.has(id));
      if (unknown.length > 0) {
        unlandedKeys.push(key);
        makeIssue(issues, {
          section: 'directorCore',
          code: 'DIRECTOR_LANDED_ID_UNKNOWN',
          severity: 'error',
          target: key,
          message: `${key} 的 landedIn 引用了不存在的目标 ID：${unknown.join('、')}`,
          suggestion: '修正为分镜中真实存在的 shotId/segmentId',
        });
      } else {
        verified = true;
      }
    } else {
      verified = true;
    }

    ledger[key] = Object.freeze({
      text,
      charCount,
      landedIn: Object.freeze([...landedIn]),
      verified,
    });
  }

  if (totalChars > maxTotalChars) {
    makeIssue(issues, {
      section: 'directorCore',
      code: 'DIRECTOR_TOTAL_OVER_LIMIT',
      severity: 'error',
      target: 'D1..D5',
      message: `D1–D5 总字数 ${totalChars} 字超过上限 ${maxTotalChars} 字`,
      suggestion: `精简导演核心至 ≤ ${maxTotalChars} 字，只保留不可替代的调度指令`,
    });
  }

  const { errorCount, warningCount } = countBySeverity(issues);
  const ok = errorCount === 0;
  return Object.freeze({
    ok,
    errorCount,
    warningCount,
    totalChars,
    maxTotalChars,
    ledger: Object.freeze(ledger),
    unlandedKeys: Object.freeze(unlandedKeys),
    issues: Object.freeze(issues),
    summary: ok
      ? `D1–D5 校验通过：共 ${totalChars}/${maxTotalChars} 字，全部完成 landedIn 核销`
      : `D1–D5 校验未通过：${errorCount} 项 error（总字数 ${totalChars}/${maxTotalChars}）`,
  });
}

function isBlockingFieldPresent(blocking, key) {
  if (!blocking || typeof blocking !== 'object') return false;
  if (key === 'positions') return hasNonEmptyValue(blocking.positions ?? blocking.staging ?? blocking.characters);
  if (key === 'axis') return hasNonEmptyValue(blocking.axis);
  if (key === 'cameraSide') return hasNonEmptyValue(blocking.cameraSide ?? blocking.facing ?? blocking.eyeline);
  if (key === 'movement') return hasNonEmptyValue(blocking.movement ?? blocking.paths ?? blocking.entrance ?? blocking.exit);
  return hasNonEmptyValue(blocking[key]);
}

function formatBlockingValue(value) {
  if (typeof value === 'string') return cleanStr(value);
  if (Array.isArray(value)) {
    return value.map((item) => (typeof item === 'string' ? cleanStr(item) : stableJson(item))).join('；');
  }
  if (value && typeof value === 'object') return stableJson(value);
  return '';
}

/**
 * 4b) 由 D1-D5 + blocking 只读继承推导 V1-V5 与来源映射。
 *   - 绝不修改输入，返回值递归 Object.freeze
 *   - blocking 缺任何必需项时返回 BLOCKED，严禁自补
 */
export function deriveVisualIntent(directorCore, blocking, options = {}) {
  const issues = [];
  const dCheck = validateDirectorCore(directorCore, {
    ...options,
    maxTotalChars: options?.maxTotalChars ?? DIRECTOR_MAX_TOTAL_CHARS,
  });

  const missingBlockingFields = [];
  if (!blocking || typeof blocking !== 'object' || Array.isArray(blocking)) {
    missingBlockingFields.push(...REQUIRED_BLOCKING_KEYS);
  } else {
    for (const key of REQUIRED_BLOCKING_KEYS) {
      if (!isBlockingFieldPresent(blocking, key)) {
        missingBlockingFields.push(key);
      }
    }
  }

  if (missingBlockingFields.length > 0) {
    makeIssue(issues, {
      section: 'directorVisual',
      code: 'BLOCKING_INCOMPLETE',
      severity: 'error',
      target: 'blocking',
      message: `blocking 缺项（${missingBlockingFields.join('、')}），返回 BLOCKED，禁止自补站位或轴线`,
      suggestion: '补齐 positions、axis、cameraSide、movement 后重新推导 V1–V5',
    });
    return deepFreeze({
      status: 'BLOCKED',
      ok: false,
      blocked: true,
      errorCount: issues.length + dCheck.errorCount,
      warningCount: dCheck.warningCount,
      reason: `BLOCKED: blocking 缺少 ${missingBlockingFields.join('、')}`,
      missingBlockingFields,
      V1: null,
      V2: null,
      V3: null,
      V4: null,
      V5: null,
      visualIntent: null,
      mapping: null,
      issues: [...issues, ...dCheck.issues],
    });
  }

  const missingD = DIRECTOR_CORE_KEYS.filter((k) => !dCheck.ledger[k]?.text);
  if (missingD.length > 0) {
    return deepFreeze({
      status: 'BLOCKED',
      ok: false,
      blocked: true,
      errorCount: dCheck.errorCount,
      warningCount: dCheck.warningCount,
      reason: `BLOCKED: 导演核心缺少 ${missingD.join('、')}`,
      missingBlockingFields: [],
      V1: null,
      V2: null,
      V3: null,
      V4: null,
      V5: null,
      visualIntent: null,
      mapping: null,
      issues: [...dCheck.issues],
    });
  }

  const posText = formatBlockingValue(blocking.positions ?? blocking.staging ?? blocking.characters);
  const axisText = formatBlockingValue(blocking.axis);
  const camText = formatBlockingValue(blocking.cameraSide ?? blocking.facing ?? blocking.eyeline);
  const moveText = formatBlockingValue(blocking.movement ?? blocking.paths ?? blocking.entrance ?? blocking.exit);
  const exitText = formatBlockingValue(blocking.exit ?? blocking.movement ?? blocking.paths);

  const d1 = dCheck.ledger.D1.text;
  const d2 = dCheck.ledger.D2.text;
  const d3 = dCheck.ledger.D3.text;
  const d4 = dCheck.ledger.D4.text;
  const d5 = dCheck.ledger.D5.text;

  const V1 = `构图重心｜继承D1「${d1}」×站位「${posText}」`;
  const V2 = `轴线景别｜继承D2「${d2}」×轴线「${axisText}」×机位侧「${camText}」`;
  const V3 = `冲突动作｜继承D3「${d3}」×动线「${moveText}」`;
  const V4 = `光色质感｜继承D4「${d4}」×空间「${posText}」`;
  const V5 = `钩子定格｜继承D5「${d5}」×收尾「${exitText}」`;

  const mapping = {
    V1: { sources: ['D1', 'blocking.positions'], rule: 'read-only-inherit' },
    V2: { sources: ['D2', 'blocking.axis', 'blocking.cameraSide'], rule: 'read-only-inherit' },
    V3: { sources: ['D3', 'blocking.movement'], rule: 'read-only-inherit' },
    V4: { sources: ['D4', 'blocking.positions'], rule: 'read-only-inherit' },
    V5: { sources: ['D5', 'blocking.exit'], rule: 'read-only-inherit' },
  };

  return deepFreeze({
    status: dCheck.ok ? 'READY' : 'WARN_DIRECTOR',
    ok: dCheck.ok,
    blocked: false,
    errorCount: dCheck.errorCount,
    warningCount: dCheck.warningCount,
    reason: dCheck.ok ? '' : dCheck.summary,
    missingBlockingFields: [],
    V1,
    V2,
    V3,
    V4,
    V5,
    visualIntent: { V1, V2, V3, V4, V5 },
    mapping,
    sourceSnapshot: { D1: d1, D2: d2, D3: d3, D4: d4, D5: d5 },
    issues: [...dCheck.issues],
  });
}

// ============================================================================
// Item 5: 动态状态栏 + 年龄锁 + C29
// ============================================================================

const AGE_TRANSITION_RE = /(?:闪回|回忆|多年后|数年后|十年后|长大|变老|年少时|当年|跨龄|时间跳转|次年|数载后|ageTransition|flashback|timeJump)/i;
const PROP_TRANSITION_RE = /(?:拿起|拾起|捡起|接过|递给|递出|交出|抽出|掏出|取出|夺走|放下|扔掉|丢弃|收回|藏起|收起|脱手|松手|放上|放回|落入|换手|端起|买来|拆开)/;
const POSTURE_TRANSITION_RE = /(?:起身|站起|坐下|跪下|躺下|倒地|摔倒|跌倒|扑倒|跃起|翻身|蹲下|扶起|冲出|奔出|跑起|停下|抬身|俯身|弯腰|爬起|起身走|走近)/;
const WARDROBE_TRANSITION_RE = /(?:换装|换上|换衣|更衣|脱下|披上|穿上|更换|换下|撕裂|破损|染血|湿透|换了)/;

function postureGroup(raw) {
  const s = cleanStr(raw);
  if (!s) return 'unknown';
  if (/躺|卧|倒地|仰卧|俯卧|趴/.test(s)) return 'lying';
  if (/跪/.test(s)) return 'kneeling';
  if (/蹲/.test(s)) return 'crouching';
  if (/坐/.test(s)) return 'sitting';
  if (/跑|奔|冲|跃/.test(s)) return 'running';
  if (/走|行/.test(s)) return 'walking';
  if (/站|立|伫/.test(s)) return 'standing';
  return `other:${s}`;
}

const MAJOR_POSTURE_JUMPS = new Set([
  'lying->standing', 'standing->lying',
  'lying->running', 'running->lying',
  'lying->walking', 'walking->lying',
  'kneeling->standing', 'standing->kneeling',
  'kneeling->running', 'running->kneeling',
  'kneeling->sitting', 'sitting->kneeling',
  'sitting->running', 'running->sitting',
  'sitting->lying', 'lying->sitting',
  'crouching->running', 'running->crouching',
]);

function extractCharSnapshotsFromShot(shot) {
  const result = {};
  const propsByHolder = new Map();
  if (Array.isArray(shot?.props)) {
    for (const p of shot.props) {
      const holder = cleanStr(p?.holder);
      const pname = cleanStr(p?.name);
      if (holder && pname) {
        if (!propsByHolder.has(holder)) propsByHolder.set(holder, []);
        propsByHolder.get(holder).push(pname);
      }
    }
  }

  const normalizeEntryExit = (raw, holderName) => {
    const entryObj = raw?.entryState && typeof raw.entryState === 'object' ? raw.entryState : raw;
    const exitObj = raw?.exitState && typeof raw.exitState === 'object' ? raw.exitState : null;
    const extraProps = propsByHolder.get(holderName) || [];
    const baseHolding = normalizeHolding(entryObj?.holding ?? entryObj?.props ?? raw?.holding ?? raw?.props);
    const entryHolding = [...new Set([...baseHolding, ...extraProps])].sort();
    const entry = {
      posture: cleanStr(entryObj?.posture ?? entryObj?.pose ?? raw?.posture ?? raw?.pose),
      holding: entryHolding,
      wardrobe: cleanStr(entryObj?.wardrobe ?? entryObj?.outfit ?? raw?.wardrobe ?? raw?.outfit),
      ageBand: cleanStr(entryObj?.ageBand ?? entryObj?.age ?? raw?.ageBand ?? raw?.age),
    };
    const exitHolding = exitObj
      ? [...new Set([...normalizeHolding(exitObj.holding ?? exitObj.props ?? entry.holding), ...extraProps])].sort()
      : [...entry.holding];
    const exit = exitObj
      ? {
          posture: cleanStr(exitObj.posture ?? exitObj.pose) || entry.posture,
          holding: exitHolding,
          wardrobe: cleanStr(exitObj.wardrobe ?? exitObj.outfit) || entry.wardrobe,
          ageBand: cleanStr(exitObj.ageBand ?? exitObj.age) || entry.ageBand,
        }
      : {
          posture: cleanStr(raw?.exitPosture) || entry.posture,
          holding: raw?.exitHolding !== undefined ? normalizeHolding(raw.exitHolding) : [...entry.holding],
          wardrobe: cleanStr(raw?.exitWardrobe) || entry.wardrobe,
          ageBand: cleanStr(raw?.exitAgeBand) || entry.ageBand,
        };
    return { entry, exit };
  };

  if (Array.isArray(shot?.characters)) {
    for (const c of shot.characters) {
      if (c && typeof c === 'object' && cleanStr(c.name)) {
        const name = cleanStr(c.name);
        result[name] = normalizeEntryExit(c, name);
      }
    }
  }
  if (shot?.characterStates && typeof shot.characterStates === 'object') {
    for (const [name, st] of Object.entries(shot.characterStates)) {
      const cleanName = cleanStr(name);
      if (cleanName && st && typeof st === 'object') {
        result[cleanName] = normalizeEntryExit(st, cleanName);
      }
    }
  }
  if (shot?.stateLedger && typeof shot.stateLedger === 'object' && !Array.isArray(shot.stateLedger)) {
    for (const [name, st] of Object.entries(shot.stateLedger)) {
      const cleanName = cleanStr(name);
      if (cleanName && st && typeof st === 'object') {
        result[cleanName] = normalizeEntryExit(st, cleanName);
      }
    }
  }
  return result;
}

/**
 * 5a) 构建动态状态账本（进镜 -> 出镜姿态/持物/服装/年龄段）。
 */
export function buildStateLedger(shots, options = {}) {
  const list = Array.isArray(shots) ? shots : [];
  const opts = options && typeof options === 'object' ? options : {};
  const customAgeLocks = opts.ageLocks && typeof opts.ageLocks === 'object' ? opts.ageLocks : {};

  const entries = [];
  const byCharacter = {};
  const ageLocks = {};
  const lastByChar = new Map();
  const transitions = [];

  for (const [name, band] of Object.entries(customAgeLocks)) {
    const cleanBand = cleanStr(band);
    if (cleanBand) {
      ageLocks[cleanStr(name)] = { baselineAgeBand: cleanBand, baselineShotId: 'LOCK_CONFIG', changes: [] };
    }
  }

  list.forEach((sh, idx) => {
    if (!sh || typeof sh !== 'object') return;
    const shotId = cleanStr(sh.shotId || sh.id) || `SH${String(idx + 1).padStart(3, '0')}`;
    const shotNumber = Number(sh.shotNumber) || idx + 1;
    const sceneId = cleanStr(sh.sceneId || sh.scene) || '__default__';
    const note = [sh.stateChangeNote, sh.transition, sh.action, sh.state, sh.note].map(cleanStr).filter(Boolean).join(' ');
    const chars = extractCharSnapshotsFromShot(sh);

    entries.push({
      shotId,
      shotNumber,
      sceneId,
      timeOfDay: cleanStr(sh.timeOfDay),
      transition: cleanStr(sh.transition),
      stateChanged: sh.stateChanged === true,
      stateChangeNote: note,
      flashback: sh.flashback === true,
      timeJump: sh.timeJump === true,
      characters: chars,
    });

    for (const [name, snap] of Object.entries(chars)) {
      if (!byCharacter[name]) byCharacter[name] = [];
      byCharacter[name].push({ shotId, shotNumber, sceneId, entry: snap.entry, exit: snap.exit });

      if (snap.entry.ageBand && !ageLocks[name]) {
        ageLocks[name] = { baselineAgeBand: snap.entry.ageBand, baselineShotId: shotId, changes: [] };
      } else if (snap.exit.ageBand && !ageLocks[name]) {
        ageLocks[name] = { baselineAgeBand: snap.exit.ageBand, baselineShotId: shotId, changes: [] };
      }

      if (lastByChar.has(name)) {
        const prev = lastByChar.get(name);
        transitions.push({
          character: name,
          fromShotId: prev.shotId,
          toShotId: shotId,
          fromSceneId: prev.sceneId,
          toSceneId: sceneId,
          sameScene: prev.sceneId === sceneId,
          fromExit: prev.exit,
          toEntry: snap.entry,
          stateChanged: sh.stateChanged === true,
          note,
          flashback: sh.flashback === true,
          timeJump: sh.timeJump === true,
          transition: cleanStr(sh.transition),
        });
      }
      lastByChar.set(name, { shotId, sceneId, exit: snap.exit });
    }
  });

  return deepFreeze({
    schemaVersion: LAOLI_P0_SCHEMA_VERSION,
    isStateLedger: true,
    entries,
    byCharacter,
    ageLocks,
    transitions,
  });
}

/**
 * 5b) C29 动态状态偏离机检：年龄段漂移 / 持物凭空消失或出现 / 姿态跳变无过渡 / 服装突变。
 */
export function validateC29(shotsOrLedger, options = {}) {
  const ledger = (shotsOrLedger && typeof shotsOrLedger === 'object' && shotsOrLedger.isStateLedger === true)
    ? shotsOrLedger
    : buildStateLedger(Array.isArray(shotsOrLedger) ? shotsOrLedger : [], options);

  const issues = [];
  const ageLockMap = ledger.ageLocks || {};
  const customAgeLocks = options?.ageLocks && typeof options.ageLocks === 'object' ? options.ageLocks : {};

  // Check age locks per appearance (entry + exit against baseline)
  for (const [name, records] of Object.entries(ledger.byCharacter || {})) {
    const baseline = cleanStr(customAgeLocks[name]) || cleanStr(ageLockMap[name]?.baselineAgeBand);
    if (!baseline) continue;
    for (const rec of records) {
      const entryMeta = (ledger.entries || []).find((e) => e.shotId === rec.shotId);
      const hasAgeCue = Boolean(
        entryMeta?.flashback === true
        || entryMeta?.timeJump === true
        || AGE_TRANSITION_RE.test(`${entryMeta?.transition || ''} ${entryMeta?.stateChangeNote || ''}`),
      );
      for (const [phase, band] of [['进镜', rec.entry.ageBand], ['出镜', rec.exit.ageBand]]) {
        if (band && band !== baseline) {
          makeIssue(issues, {
            section: 'stateAgeC29',
            code: 'AGE_BAND_DRIFT',
            severity: hasAgeCue ? 'warning' : 'error',
            target: `${rec.shotId}:${name}`,
            message: hasAgeCue
              ? `${name} 在 ${rec.shotId}（${phase}）跨龄变化「${baseline}」→「${band}」，已检测到时间跳转/闪回标记，请复核年龄变体卡`
              : `${name} 在 ${rec.shotId}（${phase}）年龄段漂移：「${baseline}」→「${band}」（无闪回/跨龄过渡）`,
            suggestion: '年龄段与身高体型必须锁死随每镜展开；确属跨龄请标 timeJump/flashback 并绑定独立变体卡',
          });
        }
      }
    }
  }

  // Check cross-shot state transitions (holding / posture / wardrobe)
  for (const tr of ledger.transitions || []) {
    const {
      character: name,
      fromShotId,
      toShotId,
      sameScene,
      fromExit,
      toEntry,
      stateChanged,
      note,
      transition,
    } = tr;
    const target = `${fromShotId}->${toShotId}:${name}`;
    const cueText = `${transition} ${note}`;
    const hasTransition = stateChanged || Boolean(transition && transition !== '硬切' && transition.toLowerCase() !== 'none');

    // 1. 持物凭空消失 / 出现
    const hasPropCue = hasTransition || PROP_TRANSITION_RE.test(cueText);
    const prevSet = new Set(fromExit.holding || []);
    const currSet = new Set(toEntry.holding || []);
    for (const item of prevSet) {
      if (!currSet.has(item)) {
        if (sameScene && !hasPropCue) {
          makeIssue(issues, {
            section: 'stateAgeC29',
            code: 'HOLDING_VANISHED',
            severity: 'error',
            target,
            message: `${name} 持物「${item}」在 ${fromShotId}→${toShotId} 同场凭空消失（无放下/收起/递交过渡）`,
            suggestion: '补充放下、收起、递交等过渡动作，或继续保持持物状态',
          });
        } else if (!sameScene && !hasPropCue) {
          makeIssue(issues, {
            section: 'stateAgeC29',
            code: 'HOLDING_VANISHED_ACROSS_SCENE',
            severity: 'warning',
            target,
            message: `${name} 持物「${item}」跨场从 ${fromShotId} 到 ${toShotId} 消失且无说明`,
            suggestion: '确认跨场是否已合理放下/收起，建议补简短过渡说明',
          });
        }
      }
    }
    for (const item of currSet) {
      if (!prevSet.has(item)) {
        if (sameScene && !hasPropCue) {
          makeIssue(issues, {
            section: 'stateAgeC29',
            code: 'HOLDING_APPEARED',
            severity: 'error',
            target,
            message: `${name} 持物「${item}」在 ${fromShotId}→${toShotId} 同场凭空出现（无拿起/掏出/接过过渡）`,
            suggestion: '补充拿起/接过/掏出等取物动作，或回溯上镜持物状态',
          });
        } else if (!sameScene && !hasPropCue) {
          makeIssue(issues, {
            section: 'stateAgeC29',
            code: 'HOLDING_APPEARED_ACROSS_SCENE',
            severity: 'warning',
            target,
            message: `${name} 持物「${item}」跨场在 ${toShotId} 新增出现且无取物说明`,
            suggestion: '确认跨场取物过程已交代',
          });
        }
      }
    }

    // 2. 姿态跳变无过渡
    const p0 = cleanStr(fromExit.posture);
    const p1 = cleanStr(toEntry.posture);
    if (p0 && p1 && p0 !== p1) {
      const g0 = postureGroup(p0);
      const g1 = postureGroup(p1);
      const jumpKey = `${g0}->${g1}`;
      const hasPostureCue = hasTransition || POSTURE_TRANSITION_RE.test(cueText);
      if (!hasPostureCue) {
        if (sameScene && MAJOR_POSTURE_JUMPS.has(jumpKey)) {
          makeIssue(issues, {
            section: 'stateAgeC29',
            code: 'POSTURE_JUMP',
            severity: 'error',
            target,
            message: `${name} 姿态在 ${fromShotId}→${toShotId} 同场大幅跳变「${p0}」→「${p1}」，无过渡动作`,
            suggestion: '插入起身/坐下/跪下/倒地等过渡拍或补充 stateChangeNote',
          });
        } else if (sameScene) {
          makeIssue(issues, {
            section: 'stateAgeC29',
            code: 'POSTURE_SHIFT_NO_TRANSITION',
            severity: 'warning',
            target,
            message: `${name} 姿态在 ${fromShotId}→${toShotId} 同场变化「${p0}」→「${p1}」，建议补写过渡动作`,
            suggestion: '核对动作连续性并补明位移/重心变化',
          });
        } else if (MAJOR_POSTURE_JUMPS.has(jumpKey)) {
          makeIssue(issues, {
            section: 'stateAgeC29',
            code: 'POSTURE_JUMP_ACROSS_SCENE',
            severity: 'warning',
            target,
            message: `${name} 跨场姿态从「${p0}」变为「${p1}」且未标注转场过渡`,
            suggestion: '确认换场已完成姿态变化并补转场标记',
          });
        }
      }
    }

    // 3. 服装突变
    const w0 = cleanStr(fromExit.wardrobe);
    const w1 = cleanStr(toEntry.wardrobe);
    if (w0 && w1 && w0 !== w1) {
      const hasWardrobeCue = hasTransition || WARDROBE_TRANSITION_RE.test(cueText);
      if (!hasWardrobeCue) {
        if (sameScene) {
          makeIssue(issues, {
            section: 'stateAgeC29',
            code: 'WARDROBE_JUMP',
            severity: 'error',
            target,
            message: `${name} 服装在 ${fromShotId}→${toShotId} 同场突变「${w0}」→「${w1}」，无换装过程`,
            suggestion: '换装须建独立造型卡并交代更衣/破损过程',
          });
        } else {
          makeIssue(issues, {
            section: 'stateAgeC29',
            code: 'WARDROBE_CHANGE_UNNOTED',
            severity: 'warning',
            target,
            message: `${name} 服装跨场由「${w0}」变为「${w1}」，建议标注换装说明`,
            suggestion: '补写更衣或时间推进过渡说明',
          });
        }
      }
    }
  }

  const { errorCount, warningCount } = countBySeverity(issues);
  const ok = errorCount === 0;
  return Object.freeze({
    ok,
    errorCount,
    warningCount,
    checkedCharacters: Object.keys(ledger.byCharacter || {}).length,
    checkedTransitions: (ledger.transitions || []).length,
    ledger,
    issues: Object.freeze(issues),
    summary: ok
      ? `C29 状态/年龄锁校验通过：检查 ${Object.keys(ledger.byCharacter || {}).length} 名角色、${(ledger.transitions || []).length} 次跨镜过渡`
      : `C29 状态/年龄锁校验未通过：${errorCount} 项 error，${warningCount} 项 warning`,
  });
}

// ============================================================================
// 统一聚合校验与中文报告
// ============================================================================

const SECTION_LABELS = Object.freeze({
  generation: '1.生成引擎',
  nineFields: '2.分镜9字段',
  rhythmClock: '3.节奏时钟/C27',
  directorVisual: '4.D1-D5/V1-V5/blocking',
  stateAgeC29: '5.状态栏/年龄锁/C29',
});

export function formatLaoliP0Report(result) {
  if (!result || typeof result !== 'object') return '无漫剧老李 P0 校验结果。';
  const lines = [
    `漫剧老李 P0 综合校验报告（schema ${result.schemaVersion || LAOLI_P0_SCHEMA_VERSION}）`,
    `结论：${result.ok ? '通过' : '未通过'}｜error ${result.errorCount}｜warning ${result.warningCount}`,
  ];
  for (const [key, label] of Object.entries(SECTION_LABELS)) {
    const sec = result.sections?.[key];
    if (!sec) {
      lines.push(`- ${label}：未提供输入（跳过）`);
      continue;
    }
    const statusText = sec.blocked ? 'BLOCKED' : sec.ok ? '通过' : '未通过';
    lines.push(`- ${label}：${statusText}（error ${sec.errorCount ?? 0} / warning ${sec.warningCount ?? 0}）${sec.summary ? ` — ${sec.summary}` : ''}`);
  }
  if (Array.isArray(result.issues) && result.issues.length > 0) {
    lines.push('问题明细：');
    for (const it of result.issues) {
      const label = SECTION_LABELS[it.section] || it.section || 'P0';
      lines.push(`  [${it.severity}] ${label} (${it.code}) ${it.target || '-'}：${it.message}${it.suggestion ? `（建议：${it.suggestion}）` : ''}`);
    }
  } else {
    lines.push('所有已检查 P0 项零问题通过。');
  }
  return lines.join('\n');
}

/**
 * 统一入口：汇总老李 P0 五项的 error / warning 与中文报告。
 */
export function validateLaoliP0(input = {}, options = {}) {
  const data = input && typeof input === 'object' ? input : {};
  const opts = { ...(data.options && typeof data.options === 'object' ? data.options : {}), ...(options || {}) };
  const allIssues = [];
  const sections = {
    generation: null,
    nineFields: null,
    rhythmClock: null,
    directorVisual: null,
    stateAgeC29: null,
  };

  const shots = Array.isArray(data.shots)
    ? data.shots
    : (Array.isArray(data.storyboard?.shots) ? data.storyboard.shots : null);
  const segments = Array.isArray(data.segments)
    ? data.segments
    : (Array.isArray(data.storyboard?.segments) ? data.storyboard.segments : null);

  // 1. 生成引擎结果校验（若提供 script）
  if (data.script && typeof data.script === 'object') {
    const genIssues = [];
    const scList = Array.isArray(data.script.scenes) ? data.script.scenes : [];
    const chars = Array.isArray(data.script.characters) ? data.script.characters : [];
    const dlgCount = Number(data.script.dialogueCount ?? scList.reduce((s, sc) => s + (Array.isArray(sc?.dialogues) ? sc.dialogues.length : 0), 0));

    if (!data.script.source || !cleanStr(data.script.source.sourceId)) {
      makeIssue(genIssues, {
        section: 'generation',
        code: 'MISSING_SOURCE_REGISTRY',
        severity: 'error',
        target: 'script.source',
        message: '剧本缺少来源登记信息 source.sourceId',
        suggestion: '通过 generateScriptFromNovel 生成或手动补齐 source 登记',
      });
    }
    if (scList.length === 0) {
      makeIssue(genIssues, {
        section: 'generation',
        code: 'EMPTY_SCENES',
        severity: 'error',
        target: 'script.scenes',
        message: '剧本场次列表为空',
        suggestion: '至少拆出 1 个结构化场次',
      });
    }
    if (dlgCount > 0 && chars.length === 0) {
      makeIssue(genIssues, {
        section: 'generation',
        code: 'EMPTY_CHARACTERS_WITH_DIALOGUE',
        severity: 'error',
        target: 'script.characters',
        message: '剧本包含对白但角色表为空',
        suggestion: '执行全篇角色扫描或显式传入 options.characters',
      });
    }
    scList.forEach((sc, idx) => {
      const id = cleanStr(sc?.sceneId) || `SC${String(idx + 1).padStart(2, '0')}`;
      for (const f of ['goal', 'obstacle', 'turn', 'hook']) {
        if (!cleanStr(sc?.[f] ?? (f !== 'hook' ? sc?.conflict?.[f] : ''))) {
          makeIssue(genIssues, {
            section: 'generation',
            code: 'MISSING_SCENE_DRAMATURGY',
            severity: 'error',
            target: id,
            message: `${id} 缺少戏剧要素 ${f}`,
            suggestion: '补齐每场 goal/obstacle/turn/hook',
          });
        }
      }
    });
    const counts = countBySeverity(genIssues);
    sections.generation = {
      ok: counts.errorCount === 0,
      ...counts,
      sceneCount: scList.length,
      characterCount: chars.length,
      dialogueCount: dlgCount,
      issues: Object.freeze(genIssues),
      summary: counts.errorCount === 0
        ? `${scList.length} 场/${chars.length} 角色/${dlgCount} 条对白结构完备`
        : `${counts.errorCount} 项结构错误`,
    };
    allIssues.push(...genIssues);
  }

  // 2. 分镜 9 字段
  if (shots) {
    const r2 = validateNineFields(shots, opts);
    sections.nineFields = r2;
    allIssues.push(...r2.issues);
  }

  // 3. 节奏时钟 + C27
  if (shots || segments) {
    const r3 = validateRhythmClock(
      { shots: shots || [], segments: segments || undefined, totalSec: data.totalSec ?? data.storyboard?.totalDurationSec, source: data.novelText || data.source },
      opts,
    );
    sections.rhythmClock = r3;
    allIssues.push(...r3.issues);
  }

  // 4. D1-D5 / V1-V5 / blocking
  if (data.directorCore !== undefined || data.blocking !== undefined) {
    const dResult = validateDirectorCore(data.directorCore, { ...opts, shots: shots || undefined });
    const vResult = deriveVisualIntent(data.directorCore, data.blocking, { ...opts, shots: shots || undefined });
    const dvIssues = [...dResult.issues];
    if (vResult.blocked) {
      for (const it of vResult.issues) {
        if (it.code === 'BLOCKING_INCOMPLETE') dvIssues.push(it);
      }
    }
    const counts = countBySeverity(dvIssues);
    sections.directorVisual = {
      ok: dResult.ok && !vResult.blocked,
      blocked: vResult.blocked,
      ...counts,
      director: dResult,
      visual: vResult,
      issues: Object.freeze(dvIssues),
      summary: vResult.blocked
        ? vResult.reason
        : dResult.summary,
    };
    allIssues.push(...dvIssues);
  }

  // 5. 动态状态栏 + 年龄锁 + C29
  if (shots) {
    const r5 = validateC29(shots, { ...opts, ageLocks: data.ageLocks || opts.ageLocks });
    sections.stateAgeC29 = r5;
    allIssues.push(...r5.issues);
  }

  const { errorCount, warningCount } = countBySeverity(allIssues);
  const ok = errorCount === 0;
  const result = {
    schemaVersion: LAOLI_P0_SCHEMA_VERSION,
    ok,
    errorCount,
    warningCount,
    sections: Object.freeze(sections),
    issues: Object.freeze(allIssues),
    summary: ok
      ? `漫剧老李 P0 校验通过（error 0 / warning ${warningCount}）`
      : `漫剧老李 P0 校验未通过（error ${errorCount} / warning ${warningCount}）`,
  };
  return Object.freeze({
    ...result,
    report: formatLaoliP0Report(result),
  });
}
