/**
 * Pronunciation risk pre-scan and homophone-aware comparison.
 *
 * Two jobs before/after voice generation:
 * 1. scanPronunciationRisks — find polyphonic characters in dialogue whose
 * reading a TTS engine is likely to get wrong, distinguishing safe
 * compounds (suppressed), risky compounds (determinate reading, often
 * misread), and bare ambiguous characters.
 * 2. comparePronunciation — align expected dialogue against a transcript
 * on syllables so homophone substitutions (same sound, wrong character)
 * are not reported as pronunciation failures, while real misreads are.
 *
 * Projects can extend or override both tables via options
 * (customEntries / customSafeCompounds / pinyinMap).
 */

export const PRONUNCIATION_SCAN_SCHEMA = 'pronunciation-scan/v1';

// [char, readings, safeCompounds "word:reading", riskyCompounds "word:reading"]
const POLYPHONE_ROWS = [
  ['行', 'háng/xíng', '银行:háng 行走:xíng 行人:xíng', '行长:háng 行业:háng 行当:háng'],
  ['长', 'cháng/zhǎng', '长短:cháng 长大:zhǎng', '长相:zhǎng 校长:zhǎng 家长:zhǎng'],
  ['重', 'zhòng/chóng', '重要:zhòng 重复:chóng', '重量:zhòng 重叠:chóng 重新:chóng'],
  ['乐', 'lè/yuè', '快乐:lè 音乐:yuè', '乐器:yuè 乐曲:yuè'],
  ['还', 'hái/huán', '还是:hái 还有:hái', '归还:huán 还给:huán 还债:huán'],
  ['得', 'dé/děi/de', '得到:dé 觉得:de', '得亏:děi'],
  ['着', 'zhe/zháo/zhuó', '看着:zhe 走着:zhe 听着:zhe 笑着:zhe 站着:zhe 坐着:zhe 等着:zhe 想着:zhe 拿着:zhe 跟着:zhe', '着急:zháo 着落:zhuó 着手:zhuó'],
  ['了', 'le/liǎo', '知道了:le 走了:le 来了:le 好了:le 到了:le 吃了:le 喝了:le 睡了:le 醒了:le 完了:le 对了:le 看了:le 说了:le', '了解:liǎo 了不起:liǎo 明了:liǎo'],
  ['为', 'wéi/wèi', '因为:wèi 成为:wéi', '为何:wèi 为了:wèi'],
  ['发', 'fā/fà', '发现:fā 出发:fā', '头发:fà 发型:fà'],
  ['好', 'hǎo/hào', '好的:hǎo 好人:hǎo', '爱好:hào 好奇:hào 好客:hào'],
  ['少', 'shǎo/shào', '多少:shǎo 很少:shǎo', '少年:shào 少女:shào 少爷:shào'],
  ['空', 'kōng/kòng', '天空:kōng 空气:kōng', '空缺:kòng 空白:kòng 空闲:kòng'],
  ['藏', 'cáng/zàng', '躲藏:cáng 收藏:cáng', '宝藏:zàng 西藏:zàng 藏族:zàng'],
  ['传', 'chuán/zhuàn', '传说:chuán 传递:chuán', '传记:zhuàn 自传:zhuàn'],
  ['调', 'diào/tiáo', '调整:tiáo', '调查:diào 调动:diào 调料:tiáo'],
  ['量', 'liàng/liáng', '数量:liàng 力量:liàng', '测量:liáng 量一量:liáng'],
  ['参', 'cān/shēn/cēn', '参加:cān 参考:cān', '人参:shēn 参差:cēn'],
  ['差', 'chā/chà/chāi/cī', '差别:chā 差不多:chà', '出差:chāi 参差:cī'],
  ['强', 'qiáng/qiǎng/jiàng', '强大:qiáng 坚强:qiáng', '勉强:qiǎng 倔强:jiàng'],
  ['便', 'biàn/pián', '方便:biàn 随便:biàn', '便宜:pián'],
  ['薄', 'báo/bó/bò', '薄片:báo', '薄弱:bó 薄荷:bò 单薄:bó'],
  ['落', 'luò/là/lào', '落下:luò 掉落:luò', '落枕:lào 丢三落四:là'],
  ['剥', 'bāo/bō', '剥皮:bāo', '剥削:bō 剥夺:bō'],
  ['血', 'xuè/xiě', '血液:xuè 鲜血:xuè', '流血:xiě'],
  ['角', 'jiǎo/jué', '角度:jiǎo 角落:jiǎo', '角色:jué 主角:jué'],
  ['解', 'jiě/jiè/xiè', '解决:jiě 理解:jiě', '解送:jiè 解数:xiè'],
  ['系', 'xì/jì', '关系:xì 系统:xì', '系鞋带:jì 系上:jì'],
  ['载', 'zǎi/zài', '记载:zǎi 三年五载:zǎi', '载重:zài 载人:zài'],
  ['曾', 'céng/zēng', '曾经:céng 未曾:céng', '曾孙:zēng'],
  ['单', 'dān/shàn/chán', '简单:dān 单独:dān', '单于:chán'],
  ['卡', 'kǎ/qiǎ', '卡片:kǎ 银行卡:kǎ', '卡住:qiǎ 关卡:qiǎ'],
  ['劲', 'jìn/jìng', '劲头:jìn 使劲:jìn', '劲敌:jìng 劲旅:jìng'],
  ['嚼', 'jiáo/jué', '嚼碎:jiáo', '咀嚼:jué'],
  ['咽', 'yàn/yān/yè', '咽下:yàn', '咽喉:yān 哽咽:yè'],
  ['和', 'hé/hè/huó/huò/hú', '和平:hé 和好:hé', '和面:huó 和药:huò 附和:hè'],
  ['都', 'dōu/dū', '都是:dōu 都有:dōu', '首都:dū 都市:dū'],
  ['处', 'chǔ/chù', '处理:chǔ 相处:chǔ', '到处:chù 处长:chù'],
  ['难', 'nán/nàn', '困难:nán 难过:nán', '灾难:nàn 难民:nàn'],
  ['应', 'yīng/yìng', '应该:yīng 应当:yīng', '答应:yìng 应付:yìng'],
  ['正', 'zhèng/zhēng', '正常:zhèng 正好:zhèng', '正月:zhēng'],
  ['盛', 'shèng/chéng', '盛大:shèng 盛开:shèng', '盛饭:chéng 盛水:chéng'],
  ['分', 'fēn/fèn', '分开:fēn 分钟:fēn', '分量:fèn 过分:fèn'],
  ['更', 'gèng/gēng', '更加:gèng 更好:gèng', '更替:gēng 五更:gēng'],
  ['横', 'héng/hèng', '横线:héng 横竖:héng', '蛮横:hèng 横财:hèng'],
  ['假', 'jiǎ/jià', '真假:jiǎ 假如:jiǎ', '假期:jià 请假:jià'],
  ['间', 'jiān/jiàn', '时间:jiān 中间:jiān', '间隔:jiàn 离间:jiàn'],
  ['觉', 'jué/jiào', '觉得:jué 感觉:jué', '睡觉:jiào 午觉:jiào'],
  ['看', 'kàn/kān', '看见:kàn 看到:kàn', '看守:kān 看管:kān'],
  ['累', 'lèi/lěi/léi', '累了:lèi 疲累:lèi', '积累:lěi 累赘:léi'],
  ['模', 'mó/mú', '模型:mó 模仿:mó', '模样:mú 模具:mú'],
  ['宁', 'níng/nìng', '安宁:níng 宁静:níng', '宁可:nìng 宁愿:nìng'],
  ['铺', 'pū/pù', '铺开:pū 铺路:pū', '店铺:pù 铺子:pù'],
  ['切', 'qiē/qiè', '切开:qiē 切菜:qiē', '一切:qiè 亲切:qiè'],
  ['散', 'sàn/sǎn', '散步:sàn 散开:sàn', '松散:sǎn 散漫:sǎn'],
  ['省', 'shěng/xǐng', '节省:shěng 省钱:shěng', '反省:xǐng 省亲:xǐng'],
  ['似', 'sì/shì', '相似:sì 似乎:sì', '似的:shì'],
  ['提', 'tí/dī', '提出:tí 提高:tí', '提防:dī'],
  ['挑', 'tiāo/tiǎo', '挑选:tiāo 挑水:tiāo', '挑战:tiǎo 挑衅:tiǎo'],
  ['吐', 'tǔ/tù', '吐气:tǔ 谈吐:tǔ', '呕吐:tù 吐血:tù'],
  ['吓', 'xià/hè', '吓人:xià 吓一跳:xià', '恐吓:hè 吓唬:xià'],
  ['鲜', 'xiān/xiǎn', '新鲜:xiān 鲜花:xiān', '鲜为人知:xiǎn'],
  ['畜', 'xù/chù', '畜牧:xù', '牲畜:chù 家畜:chù'],
  ['旋', 'xuán/xuàn', '旋转:xuán 盘旋:xuán', '旋风:xuàn'],
  ['压', 'yā/yà', '压力:yā 压住:yā', '压根儿:yà'],
  ['脏', 'zāng/zàng', '脏水:zāng 弄脏:zāng', '内脏:zàng 心脏:zàng'],
  ['涨', 'zhǎng/zhàng', '涨价:zhǎng 上涨:zhǎng', '涨红:zhàng 涨潮:zhǎng'],
  ['折', 'zhé/shé/zhē', '折断:zhé 折叠:zhé', '折本:shé 折腾:zhē'],
  ['挣', 'zhèng/zhēng', '挣钱:zhèng', '挣扎:zhēng'],
  ['种', 'zhǒng/zhòng', '种子:zhǒng 种类:zhǒng', '种地:zhòng 种花:zhòng'],
  ['转', 'zhuǎn/zhuàn', '转身:zhuǎn 转变:zhuǎn', '转圈:zhuàn 转盘:zhuàn'],
  ['钻', 'zuān/zuàn', '钻进:zuān 钻研:zuān', '钻石:zuàn 钻头:zuàn'],
  ['作', 'zuò/zuō', '工作:zuò 作品:zuò', '作坊:zuō'],
  ['教', 'jiāo/jiào', '教书:jiāo', '教育:jiào 教训:jiào'],
  ['熟', 'shú/shóu', '熟悉:shú 成熟:shú', '熟透:shóu'],
];

function parseCompounds(spec) {
  return String(spec || '').split(/\s+/).filter(Boolean).map((pair) => {
      const [word, reading] = pair.split(':');
      return { word, reading: reading || ''};
    });
}

export const POLYPHONE_ENTRIES = Object.freeze(POLYPHONE_ROWS.map(([char, readings, safe, risky]) => Object.freeze({
        char,
        readings: Object.freeze(readings.split('/')),
        safeCompounds: Object.freeze(parseCompounds(safe)),
        riskyCompounds: Object.freeze(parseCompounds(risky)),
      })));

function buildEntryMap(options = {}) {
  const map = new Map(POLYPHONE_ENTRIES.map((e) => [e.char, e]));
  for (const custom of options.customEntries || []) {
    if (!custom?.char) continue;
    map.set(custom.char, {
        char: custom.char,
        readings: custom.readings || map.get(custom.char)?.readings || [],
        safeCompounds: (custom.safeCompounds || []).map((c) => (typeof c === 'string'? { word: c, reading: ''}: c)),
        riskyCompounds: (custom.riskyCompounds || []).map((c) => (typeof c === 'string'? { word: c, reading: ''}: c)),
      });
  }
  return map;
}

function normalizeLines(input) {
  if (typeof input === 'string') return [{ id: null, speaker: '', text: input}];
  if (!Array.isArray(input)) return [];
  return input.map((line, index) => {
      if (typeof line === 'string') return { id: null, speaker: '', text: line, index};
      return {
        id: line?.id || line?.shotId || null,
        speaker: line?.speaker || '',
        text: String(line?.text || line?.dialogue || line?.line || ''),
        index,
      };
    });
}

/**
 * Scan dialogue for polyphone pronunciation risks.
 * Safe compounds are suppressed unless options.includeSafe is set.
 * @returns {{schema, ok, findings, summary}}
 */
export function scanPronunciationRisks(input, options = {}) {
  const entries = buildEntryMap(options);
  const extraSafe = new Set(options.customSafeCompounds || []);
  const findings = [];

  for (const line of normalizeLines(input)) {
    const text = line.text;
    if (!text) continue;
    // Longest compounds first so a safe/risky word claims its span before
    // the bare character inside it is judged.
    const claimed = new Array(text.length).fill(false);
    const compoundHits = [];
    for (const entry of entries.values()) {
      for (const [kind, compounds] of [['risky', entry.riskyCompounds], ['safe', entry.safeCompounds]]) {
        for (const compound of compounds) {
          let from = 0;
          while (true) {
            const at = text.indexOf(compound.word, from);
            if (at < 0) break;
            compoundHits.push({ entry, kind, compound, at});
            from = at + compound.word.length;
          }
        }
      }
    }
    compoundHits.sort((a, b) => b.compound.word.length - a.compound.word.length || a.at - b.at);
    for (const hit of compoundHits) {
      const end = hit.at + hit.compound.word.length;
      if (claimed.slice(hit.at, end).some(Boolean)) continue;
      for (let i = hit.at; i < end; i += 1) claimed[i] = true;
      if (hit.kind === 'safe' &&!options.includeSafe) continue;
      findings.push({
          lineId: line.id, speaker: line.speaker, index: hit.at,
          char: hit.entry.char, word: hit.compound.word,
          readings: [...hit.entry.readings],
          suggestedReading: hit.compound.reading || null,
          severity: hit.kind === 'risky'? 'high': 'low',
          reason: hit.kind === 'risky'
          ? `「${hit.compound.word}」中「${hit.entry.char}」应读 ${hit.compound.reading}，合成语音常读错`
          : `「${hit.compound.word}」读音确定（${hit.compound.reading}）`,
          context: text.slice(Math.max(0, hit.at - 6), end + 6),
        });
    }
    for (let i = 0; i < text.length; i += 1) {
      if (claimed[i]) continue;
      const entry = entries.get(text[i]);
      if (!entry) continue;
      if ((entry.char === '着' || entry.char === '了') && i > 0 && /[\u4e00-\u9fff]/.test(text[i - 1]) && !options.includeSafe) continue;
      const around = text.slice(Math.max(0, i - 2), i + 3);
      if ([...extraSafe].some((word) => word && around.includes(word))) continue;
      findings.push({
          lineId: line.id, speaker: line.speaker, index: i,
          char: entry.char, word: entry.char,
          readings: [...entry.readings],
          suggestedReading: null,
          severity: 'medium',
          reason: `「${entry.char}」为多音字（${entry.readings.join(' / ')}），此处无确定词组锁定读音`,
          context: text.slice(Math.max(0, i - 6), i + 7),
        });
    }
  }

  findings.sort((a, b) => String(a.lineId).localeCompare(String(b.lineId)) || a.index - b.index);
  const summary = {
    total: findings.length,
    high: findings.filter((f) => f.severity === 'high').length,
    medium: findings.filter((f) => f.severity === 'medium').length,
    low: findings.filter((f) => f.severity === 'low').length,
  };
  return { schema: PRONUNCIATION_SCAN_SCHEMA, ok: summary.high === 0, findings, summary};
}

export const scanPronunciationLines = scanPronunciationRisks;

/**
 * Insert reading annotations after risky words, e.g. 行长(háng).
 * Only findings at or above options.minSeverity (default 'high') annotate.
 */
export function annotatePronunciationRisks(text, options = {}) {
  const source = String(text || '');
  const rank = { low: 0, medium: 1, high: 2};
  const min = rank[options.minSeverity || 'high']?? 2;
  const { findings} = scanPronunciationRisks(source, {...options, includeSafe: false});
  let out = '';
  let cursor = 0;
  for (const f of findings) {
    if (rank[f.severity] < min || f.index < cursor) continue;
    const end = f.index + f.word.length;
    const reading = f.suggestedReading || f.readings.join('/');
    out += source.slice(cursor, end) + `(${reading})`;
    cursor = end;
  }
  return out + source.slice(cursor);
}

// ---- Homophone-aware comparison -------------------------------------------

// "syllable+tone:chars" groups; tone 5 = neutral.
const SYLLABLE_GROUPS = [
  'zai4:在再', 'de5:的得地', 'ta1:他她它', 'shi4:是事市式试', 'you3:有友', 'you4:又右幼',
  'he2:和河何', 'ren2:人仁', 'xin1:心新辛', 'sheng1:生声升', 'lai2:来莱', 'qu4:去趣',
  'hua4:话画化', 'jian4:见件建剑', 'men2:门们', 'wo3:我', 'ni3:你', 'bu4:不', 'mei2:没梅',
  'zhe4:这', 'na4:那', 'li3:里李礼理', 'wai4:外', 'shang4:上', 'xia4:下', 'da4:大', 'xiao3:小',
  'tian1:天', 'di4:地第帝', 'ri4:日', 'yue4:月越', 'shan1:山', 'shui3:水', 'huo3:火', 'feng1:风',
  'yu3:雨语', 'yun2:云', 'xing1:星兴', 'guang1:光', 'ming2:明名', 'an4:暗岸', 'ye4:夜叶',
  'zao3:早', 'wan3:晚', 'jin1:今金', 'zuo2:昨', 'nian2:年', 'shi2:时石十', 'fen1:分', 'miao3:秒',
  'qian2:前钱', 'hou4:后候', 'zuo3:左', 'zhong1:中钟', 'jian1:间尖', 'kai1:开', 'guan1:关',
  'zou3:走', 'pao3:跑', 'zhan4:站战', 'zuo4:坐作', 'xiao4:笑校', 'ku1:哭', 'ai4:爱', 'hen4:恨',
  'pa4:怕', 'xi3:喜洗', 'nu4:怒', 'ai1:哀', 'le4:乐', 'zhi1:知之', 'dao4:道到', 'xiang3:想',
  'nian4:念', 'wang4:忘望', 'ji4:记计', 'ting1:听', 'wen2:闻文', 'wen4:问', 'da2:答', 'jiao4:叫教',
  'han3:喊', 'jing4:静敬', 'dong4:动洞', 'kuai4:快', 'man4:慢', 'gao1:高', 'di1:低', 'chang2:长常',
  'duan3:短', 'yuan3:远', 'jin4:近进', 'shen1:深身', 'qian3:浅', 'zhong4:重种', 'qing1:轻清',
  'qiang2:强墙', 'ruo4:弱', 'zhen1:真', 'jia3:假', 'hao3:好', 'huai4:坏', 'mei3:美每', 'chou3:丑',
  'jiu4:旧就', 'lao3:老', 'shao3:少', 'nan2:男南', 'nv3:女', 'fu4:父', 'mu3:母', 'zi3:子',
  'wang2:王', 'huang2:皇黄', 'jiang1:将江', 'jun1:军', 'bing1:兵冰', 'ma3:马', 'dao1:刀',
  'qiang1:枪', 'cheng2:城成', 'cun1:村', 'lu4:路', 'qiao2:桥', 'hu2:湖胡', 'hai3:海', 'dao3:岛倒',
  'lin2:林', 'sen1:森', 'hua1:花', 'cao3:草', 'shu4:树数', 'yin2:银', 'tong2:铜同', 'tie3:铁',
  'yu4:玉遇', 'zhu1:珠朱', 'bao3:宝保', 'zhang4:账丈', 'xin4:信', 'shu1:书输', 'shi1:诗师',
  'ge1:歌哥', 'wu3:舞五', 'cha2:茶查', 'jiu3:酒九', 'fan4:饭犯', 'yao4:药要', 'bing4:病',
  'shang1:伤商', 'si3:死', 'huo2:活', 'ming4:命', 'xue4:血', 'lei4:泪', 'han4:汗汉', 'shou3:手首',
  'yan3:眼', 'er3:耳', 'kou3:口', 'bi2:鼻', 'nao3:脑', 'tou2:头', 'fa4:发', 'mian4:面', 'yin1:音因',
  'ying3:影', 'meng4:梦', 'hun2:魂', 'ling2:灵零', 'shen2:神', 'gui3:鬼', 'xian1:仙先', 'mo2:魔模',
  'yao1:妖', 'guai4:怪', 'shou4:兽受', 'long2:龙', 'hu3:虎', 'lang2:狼', 'niao3:鸟', 'yu2:鱼于',
  'mao1:猫', 'gou3:狗', 'shuo1:说', 'kan4:看', 'zhe5:着', 'le5:了', 'ma5:吗', 'ba5:吧', 'ne5:呢',
  'a5:啊', 'zhang3:涨', 'hang2:航', 'xing2:形', 'chong2:虫',
];

const BUILTIN_PINYIN = new Map();
for (const group of SYLLABLE_GROUPS) {
  const [syllable, chars] = group.split(':');
  if (!syllable ||!chars || syllable.length > 7) continue;
  for (const ch of chars) {
    if (!BUILTIN_PINYIN.has(ch)) BUILTIN_PINYIN.set(ch, syllable.replace(/b$/, ''));
  }
}
const TONE_MARKS = {
  ā: 'a1', á: 'a2', ǎ: 'a3', à: 'a4', ē: 'e1', é: 'e2', ě: 'e3', è: 'e4',
  ī: 'i1', í: 'i2', ǐ: 'i3', ì: 'i4', ō: 'o1', ó: 'o2', ǒ: 'o3', ò: 'o4',
  ū: 'u1', ú: 'u2', ǔ: 'u3', ù: 'u4', ǖ: 'v1', ǘ: 'v2', ǚ: 'v3', ǜ: 'v4', ü: 'v5',
};

function stripToneMarks(pinyin) {
  let tone = '5';
  let out = '';
  for (const ch of String(pinyin || '').toLowerCase()) {
    if (TONE_MARKS[ch]) {
      out += TONE_MARKS[ch][0];
      tone = TONE_MARKS[ch][1];
    } else {
      out += ch;
    }
  }
  return out + tone;
}

// Polyphone chars get every reading as alternatives for comparison.
const READING_ALTERNATIVES = new Map();
for (const entry of POLYPHONE_ENTRIES) {
  READING_ALTERNATIVES.set(entry.char, entry.readings.map(stripToneMarks));
}

export function normalizePronunciationText(text) {
  return String(text || '').replace(/[\s，。！？；：、,.!?;:"'“”‘’「」『』（）()[\]…—·~～]/g, '');
  }

  function syllablesOf(ch, pinyinMap) {
    if (pinyinMap?.[ch]) {
      const raw = Array.isArray(pinyinMap[ch])? pinyinMap[ch]: [pinyinMap[ch]];
      return raw.map((s) => (/[1-5]$/.test(s)? s: stripToneMarks(s)));
    }
    const alternatives = READING_ALTERNATIVES.get(ch);
    if (alternatives?.length) return alternatives;
    const single = BUILTIN_PINYIN.get(ch);
    return single? [single]: [];
  }

  const INITIALS = ['zh', 'ch', 'sh', 'b', 'p', 'm', 'f', 'd', 't', 'n', 'l', 'g', 'k', 'h', 'j', 'q', 'x', 'r', 'z', 'c', 's', 'y', 'w'];
  const FUZZY_INITIALS = [['zh', 'z'], ['ch', 'c'], ['sh', 's'], ['n', 'l'], ['f', 'h']];
  const FUZZY_FINALS = [['en', 'eng'], ['in', 'ing'], ['an', 'ang'], ['ian', 'iang'], ['uan', 'uang']];

  function splitSyllable(syllableWithTone) {
    const tone = syllableWithTone.slice(-1);
    const body = syllableWithTone.slice(0, -1);
    const initial = INITIALS.find((i) => body.startsWith(i)) || '';
    return { initial, final: body.slice(initial.length), tone, body};
  }

  function pairCost(expectedCh, heardCh, pinyinMap) {
    if (expectedCh === heardCh) return { cost: 0, kind: 'exact'};
    const aList = syllablesOf(expectedCh, pinyinMap);
    const bList = syllablesOf(heardCh, pinyinMap);
    if (!aList.length ||!bList.length) return { cost: 1, kind: 'hard_mismatch'};
    let best = { cost: 1, kind: 'hard_mismatch'};
    for (const a of aList) {
      for (const b of bList) {
        if (a === b) return { cost: 0.02, kind: 'homophone'};
        const sa = splitSyllable(a);
        const sb = splitSyllable(b);
        if (sa.body === sb.body) best = Math.min(best.cost, 0.25) === 0.25? { cost: 0.25, kind: 'tone_mismatch'}: best;
        else if (sa.final === sb.final && FUZZY_INITIALS.some(([x, y]) => (sa.initial === x && sb.initial === y) || (sa.initial === y && sb.initial === x))) {
          if (0.4 < best.cost) best = { cost: 0.4, kind: 'near_homophone'};
        } else if (sa.initial === sb.initial && FUZZY_FINALS.some(([x, y]) => (sa.final === x && sb.final === y) || (sa.final === y && sb.final === x))) {
          if (0.4 < best.cost) best = { cost: 0.4, kind: 'near_homophone'};
        }
      }
    }
    return best;
  }

  /**
 * Compare expected dialogue with a heard/transcribed line on pronunciation.
 * Homophone substitutions cost ~0 and never fail the line on their own.
 */
  export function comparePronunciation(expected, heard, options = {}) {
    const exp = [...normalizePronunciationText(expected)];
    const hyp = [...normalizePronunciationText(heard)];
    const threshold = options.failThreshold?? 0.25;
    if (exp.length === 0) {
      return { schema: PRONUNCIATION_SCAN_SCHEMA, ok: hyp.length === 0, phoneticErrorRate: hyp.length? 1: 0, homophoneOnly: false, substitutions: [], deletions: [], insertions: hyp, severe: hyp.length > 0};
    }
    const n = exp.length;
    const m = hyp.length;
    const dp = Array.from({ length: n + 1}, (_, i) => Array.from({ length: m + 1}, (_, j) => (i === 0? j: j === 0? i: 0)));
    const back = Array.from({ length: n + 1}, () => new Array(m + 1).fill(null));
    for (let i = 1; i <= n; i += 1) back[i][0] = 'del';
    for (let j = 1; j <= m; j += 1) back[0][j] = 'ins';
    for (let i = 1; i <= n; i += 1) {
      for (let j = 1; j <= m; j += 1) {
        const sub = dp[i - 1][j - 1] + pairCost(exp[i - 1], hyp[j - 1], options.pinyinMap).cost;
        const del = dp[i - 1][j] + 1;
        const ins = dp[i][j - 1] + 1;
        if (sub <= del && sub <= ins) { dp[i][j] = sub; back[i][j] = 'sub';}
        else if (del <= ins) { dp[i][j] = del; back[i][j] = 'del';}
        else { dp[i][j] = ins; back[i][j] = 'ins';}
      }
    }
    const substitutions = [];
    const deletions = [];
    const insertions = [];
    let i = n;
    let j = m;
    while (i > 0 || j > 0) {
      const op = back[i][j];
      if (op === 'sub') {
        const { kind} = pairCost(exp[i - 1], hyp[j - 1], options.pinyinMap);
        if (kind!== 'exact') substitutions.push({ index: i - 1, expected: exp[i - 1], heard: hyp[j - 1], kind});
        i -= 1; j -= 1;
      } else if (op === 'del') {
        deletions.push(exp[i - 1]);
        i -= 1;
      } else {
        insertions.push(hyp[j - 1]);
        j -= 1;
      }
    }
    substitutions.reverse();
    deletions.reverse();
    insertions.reverse();
    const phoneticErrorRate = Math.round((dp[n][m] / n) * 10000) / 10000;
    const homophoneOnly = substitutions.length > 0
    && substitutions.every((s) => s.kind === 'homophone')
    && deletions.length === 0 && insertions.length === 0;
    return {
      schema: PRONUNCIATION_SCAN_SCHEMA,
      ok: phoneticErrorRate <= threshold,
      phoneticErrorRate,
      homophoneOnly,
      substitutions,
      deletions,
      insertions,
      severe: phoneticErrorRate > threshold,
    };
  }
