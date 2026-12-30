/**
 * ReelNode - mvp-sensitive-rewrite.js
 * JB-5: Offline-first sensitive phrase detector & opt-in safe rewrite modal.
 * Synced rules with src/core/sensitiveRewrite.js so file:// mode works with zero server.
 */
(function () {
  'use strict';

  var CATEGORIES = {
    violence_gore: { id: 'violence_gore', label: '血腥/暴力直白描写' },
    self_harm: { id: 'self_harm', label: '自残/轻生风险' },
    minor_risk: { id: 'minor_risk', label: '未成年不当语境' },
    weapons_combat: { id: 'weapons_combat', label: '过度武器/致命伤害描写' },
    illegal_substances: { id: 'illegal_substances', label: '违禁品直白描写' },
    explicit_content: { id: 'explicit_content', label: '露骨色情/低俗暗示' },
    hate_abuse: { id: 'hate_abuse', label: '极端侮辱/威胁' },
  };

  var METADATA_LOCK_RE = /\[\[(?:CHAR_LOCK|SCENE_LOCK|PROP_LOCK|IDENTITY_LOCK|OUTFIT|LIGHTING|STYLE_PACK)(?::[\s\S]*?)?\]\]/gi;

  var RULES = [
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
    {
      ruleId: 'mr_minor_exact_age',
      category: 'minor_risk',
      severity: 'medium',
      scanScope: 'prompt_all',
      pattern: /(?<![0-9])(?:[0-9]|1[0-7])\s*岁(?!\s*以上)|(?<![二三四五六七八九十百])(?:十[一二三四五六七]|十|[一二三四五六七八九])\s*岁(?!\s*以上)/g,
      reason: '生图/视频提示词写确切未成年岁数易触发平台未成年审核，锁定块内同样生效。',
      suggestion: '少年',
      preserveNote: '年龄模糊化为年龄段；台词原文中的岁数不动，只改提示词与角色锁。',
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
    {
      ruleId: 'ec_bare_chest',
      category: 'explicit_content',
      severity: 'medium',
      scanScope: 'prompt_all',
      pattern: /赤裸上半身|赤裸上身|裸露上身|赤裸|赤膊|光着膀子|光膀子|袒胸露背|裸身/g,
      reason: '赤裸/赤膊等裸露上身表述在生图/视频平台易触发审核，锁定块内同样会被模型读到。',
      suggestion: '粗布短打敞怀，露出古铜色肩线与汗光',
      preserveNote: '用正向着装描写保留粗粝汉子形象，或改背影远景/门框遮挡空镜。',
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
  ];

  var DEMO_SAMPLE = [
    '[[CHAR_LOCK: 林深，28岁，冷峻刑警，深灰风衣，左眉骨浅疤]]',
    '[[SCENE_LOCK: 深夜废弃码头，暴雨，冷青霓虹倒影]]',
    '第1场 深夜码头 · 外',
    '△ 暴雨倾盆，林深推开锈门，仓库角落一片狼藉，地上鲜血四溅。',
    '△ 黑衣人突然拔出匕首刺入胸口，林深咬牙侧身避开，冷声喝道：“我要弄死你，别想跑！”',
    '△ 桌案旁散落着几包白色粉末，远处的男人情绪崩溃，喃喃说不想活了，一步步退向天台边缘。',
    '△ 闪回画面中，仓库二楼灯光昏暗，两人衣衫不整喘息着争吵，门外传来急促脚步声。',
  ].join('\n');

  var state = {
    originalSnapshot: '',
    currentText: '',
    history: [],
    ignoredIds: new Set(),
    lastResult: null,
  };

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function computeLockHash(input) {
    var str = String(input == null ? '' : input).trim();
    var hash = 0x811c9dc5;
    for (var i = 0; i < str.length; i += 1) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  var PROTECTED_LOCK_BLOCK_RE = /\[\[(CHAR_LOCK|SCENE_LOCK|PROP_LOCK|IDENTITY_LOCK|OUTFIT|LIGHTING|STYLE_PACK)(?::([\s\S]*?))?\]\]/gi;

  function findEnclosingLockBlock(source, start, end) {
    var re = new RegExp(PROTECTED_LOCK_BLOCK_RE.source, PROTECTED_LOCK_BLOCK_RE.flags);
    var m;
    while ((m = re.exec(source)) !== null) {
      var bStart = m.index;
      var bEnd = bStart + m[0].length;
      if (start >= bStart && end <= bEnd) {
        return {
          tag: m[1].toUpperCase(),
          start: bStart,
          end: bEnd,
          block: m[0],
          inner: m[2] || '',
          innerStart: bStart + m[1].length + 3,
        };
      }
      if (m.index === re.lastIndex) re.lastIndex += 1;
    }
    return null;
  }

  function parseCanonicalCharLock(inner, innerStart) {
    var src = String(inner || '');
    var baseOffset = typeof innerStart === 'number' ? innerStart : 0;
    var segments = [];
    var cursor = 0;
    while (cursor <= src.length) {
      var pipeIdx = src.indexOf('|', cursor);
      var segEnd = pipeIdx === -1 ? src.length : pipeIdx;
      var rawSeg = src.slice(cursor, segEnd);
      var leadWs = rawSeg.match(/^\s*/)[0].length;
      var trailWs = rawSeg.match(/\s*$/)[0].length;
      var trimStart = cursor + leadWs;
      var trimEnd = segEnd - trailWs;
      if (trimEnd > trimStart) {
        segments.push({
          text: src.slice(trimStart, trimEnd),
          start: baseOffset + trimStart,
          end: baseOffset + trimEnd,
        });
      }
      if (pipeIdx === -1) break;
      cursor = pipeIdx + 1;
    }
    if (segments.length < 4) return null;
    var name = segments[0].text;
    var age = null;
    var appearance = null;
    var outfit = null;
    var fp = null;
    var spans = {};
    for (var i = 1; i < segments.length; i += 1) {
      var seg = segments[i];
      var agePrefix = /^年龄\s*[:：]\s*/.exec(seg.text);
      var appPrefix = /^外观\s*[:：]\s*/.exec(seg.text);
      var outPrefix = /^服装\s*[:：]\s*/.exec(seg.text);
      var fpPrefix = /^fp\s*=\s*/i.exec(seg.text);
      if (agePrefix) {
        age = seg.text.slice(agePrefix[0].length);
        spans.age = { start: seg.start + agePrefix[0].length, end: seg.end, field: 'age' };
      } else if (appPrefix) {
        appearance = seg.text.slice(appPrefix[0].length);
        spans.appearance = { start: seg.start + appPrefix[0].length, end: seg.end, field: 'appearance' };
      } else if (outPrefix) {
        outfit = seg.text.slice(outPrefix[0].length);
        spans.outfit = { start: seg.start + outPrefix[0].length, end: seg.end, field: 'outfit' };
      } else if (fpPrefix) {
        fp = seg.text.slice(fpPrefix[0].length);
      }
    }
    if (!name || age === null || appearance === null || outfit === null) return null;
    return { name: name, age: age, appearance: appearance, outfit: outfit, fp: fp, spans: spans };
  }

  function replaceAtOffset(str, match, replacement, offset) {
    var src = String(str == null ? '' : str);
    if (typeof offset !== 'number' || offset < 0 || offset + match.length > src.length) return src;
    if (src.slice(offset, offset + match.length) !== match) return src;
    var after = src.slice(offset + match.length);
    var eff = (replacement === '少年' && after.indexOf('少年') === 0) ? '' : replacement;
    return src.slice(0, offset) + eff + after;
  }

  function collectCharacterCards(options) {
    var opts = options || {};
    if (Array.isArray(opts.characters)) {
      return opts.characters.map(function (c) { return c && typeof c === 'object' ? Object.assign({}, c) : c; });
    }
    if (Array.isArray(opts.characterCards)) {
      return opts.characterCards.map(function (c) { return c && typeof c === 'object' ? Object.assign({}, c) : c; });
    }
    if (opts.characterCard && typeof opts.characterCard === 'object') {
      return [Object.assign({}, opts.characterCard)];
    }
    return null;
  }

  function findMatchingCard(cards, name) {
    var norm = String(name || '').trim().toLowerCase();
    for (var i = 0; i < cards.length; i += 1) {
      var c = cards[i];
      if (!c || typeof c !== 'object') continue;
      var cands = [c.name, c.characterId, c.id, c.slotTag, c.data && c.data.name, c.data && c.data.slotTag];
      for (var j = 0; j < cands.length; j += 1) {
        if (cands[j] && String(cands[j]).trim().toLowerCase() === norm) return i;
      }
    }
    return -1;
  }

  function findExactFieldMatch(parsed, target) {
    if (!parsed || !parsed.spans || !target) return null;
    var fields = ['age', 'appearance', 'outfit'];
    for (var i = 0; i < fields.length; i += 1) {
      var field = fields[i];
      var span = parsed.spans[field];
      if (!span) continue;
      if (target.start >= span.start && target.end <= span.end) {
        var localStart = target.start - span.start;
        var localEnd = target.end - span.start;
        if (parsed[field].slice(localStart, localEnd) === target.match) {
          return { field: field, localStart: localStart, localEnd: localEnd, originalFieldValue: parsed[field] };
        }
      }
    }
    return null;
  }

  function buildMetadataMask(text) {
    var ranges = [];
    var re = new RegExp(METADATA_LOCK_RE.source, METADATA_LOCK_RE.flags);
    var m;
    while ((m = re.exec(text)) !== null) {
      ranges.push({ start: m.index, end: m.index + m[0].length });
      if (m.index === re.lastIndex) re.lastIndex += 1;
    }
    return ranges;
  }

  function overlapsRange(start, end, ranges) {
    for (var i = 0; i < ranges.length; i += 1) {
      if (start < ranges[i].end && end > ranges[i].start) return true;
    }
    return false;
  }

  function extractContext(text, start, end) {
    var leftBound = Math.max(
      text.lastIndexOf('\n', start - 1),
      text.lastIndexOf('。', start - 1),
      text.lastIndexOf('！', start - 1),
      text.lastIndexOf('？', start - 1),
      text.lastIndexOf('；', start - 1)
    );
    var rights = [
      text.indexOf('\n', end),
      text.indexOf('。', end),
      text.indexOf('！', end),
      text.indexOf('？', end),
      text.indexOf('；', end),
    ].filter(function (idx) { return idx !== -1; });
    var rightBound = rights.length ? Math.min.apply(null, rights) + 1 : text.length;
    var sliceStart = Math.max(0, leftBound + 1);
    var sliceEnd = Math.min(text.length, rightBound);
    var snippet = text.slice(sliceStart, sliceEnd).trim();
    if (snippet.length > 90) {
      var relStart = Math.max(0, start - sliceStart - 22);
      var relEnd = Math.min(snippet.length, end - sliceStart + 28);
      snippet = (relStart > 0 ? '…' : '') + snippet.slice(relStart, relEnd) + (relEnd < snippet.length ? '…' : '');
    }
    return snippet;
  }

  function dedupeOverlapping(rawFindings) {
    var sevRank = { high: 2, medium: 1 };
    var sorted = rawFindings.slice().sort(function (a, b) {
      if (a.start !== b.start) return a.start - b.start;
      var sa = sevRank[a.severity] || 0;
      var sb = sevRank[b.severity] || 0;
      if (sa !== sb) return sb - sa;
      return (b.end - b.start) - (a.end - a.start);
    });
    var accepted = [];
    for (var i = 0; i < sorted.length; i += 1) {
      var cand = sorted[i];
      var conflictIdx = accepted.findIndex(function (item) {
        return cand.start < item.end && cand.end > item.start;
      });
      if (conflictIdx === -1) {
        accepted.push(cand);
        continue;
      }
      var existing = accepted[conflictIdx];
      var cScore = (sevRank[cand.severity] || 0) * 1000 + (cand.end - cand.start);
      var eScore = (sevRank[existing.severity] || 0) * 1000 + (existing.end - existing.start);
      if (cScore > eScore) accepted[conflictIdx] = cand;
    }
    accepted.sort(function (a, b) { return a.start - b.start; });
    return accepted;
  }

  function detectSensitivePhrases(inputText, ignoredSet) {
    var originalText = typeof inputText === 'string' ? inputText : String(inputText || '');
    var ignored = ignoredSet || new Set();
    var metadataRanges = buildMetadataMask(originalText);
    var dialogueRanges = [];
    var dqRe = /[“「『"]([^”」』"\n]*)[”」』"]/g;
    var dm;
    while ((dm = dqRe.exec(originalText)) !== null) {
      dialogueRanges.push({ start: dm.index, end: dm.index + dm[0].length });
    }
    var rawMatches = [];

    for (var r = 0; r < RULES.length; r += 1) {
      var rule = RULES[r];
      var re = new RegExp(rule.pattern.source, rule.pattern.flags);
      var m;
      while ((m = re.exec(originalText)) !== null) {
        var start = m.index;
        var match = m[0];
        var end = start + match.length;
        if (!match) {
          re.lastIndex += 1;
          continue;
        }
        var inMeta = overlapsRange(start, end, metadataRanges);
        if (rule.scanScope !== 'prompt_all' && inMeta) continue;
        var inDialogue = overlapsRange(start, end, dialogueRanges);
        rawMatches.push({
          ruleId: rule.ruleId,
          category: rule.category,
          categoryLabel: (CATEGORIES[rule.category] && CATEGORIES[rule.category].label) || rule.category,
          severity: rule.severity,
          match: match,
          start: start,
          end: end,
          context: extractContext(originalText, start, end),
          reason: rule.reason,
          suggestion: rule.suggestion,
          preserveNote: rule.preserveNote,
          inMetadata: inMeta,
          inDialogue: inDialogue,
          autoRewriteAllowed: !inDialogue,
        });
        if (m.index === re.lastIndex) re.lastIndex += 1;
      }
    }

    var deduped = dedupeOverlapping(rawMatches);
    var high = 0;
    var medium = 0;
    var ignoredCount = 0;
    var findings = deduped.map(function (item, idx) {
      var id = 'sf_' + item.ruleId + '_' + item.start + '_' + item.end;
      var isIgnored = ignored.has(id);
      if (isIgnored) {
        ignoredCount += 1;
      } else {
        if (item.severity === 'high') high += 1;
        else medium += 1;
      }
      return Object.assign({ id: id, index: idx + 1, ignored: isIgnored }, item);
    });

    return {
      ok: true,
      readOnly: true,
      textChanged: false,
      originalText: originalText,
      findings: findings,
      summary: {
        total: findings.length,
        active: findings.length - ignoredCount,
        ignored: ignoredCount,
        high: high,
        medium: medium,
      },
      metadataSkippedCount: metadataRanges.length,
    };
  }

  function applyCharLockRewriteBatch(source, lockBlock, targetFindings, options) {
    var opts = options || {};
    if (lockBlock.tag !== 'CHAR_LOCK') {
      return {
        text: source,
        applied: false,
        reason: 'lock_block_requires_card_update',
        lockType: lockBlock.tag,
        message: '检测到敏感词位于 ' + lockBlock.tag + ' 锁定块内：请先修改对应来源数据并重新生成 ' + lockBlock.tag + '，禁止直接改写锁定块正文导致指纹漂移。',
      };
    }
    var blockMsg = '检测到敏感词位于 CHAR_LOCK 锁定块内：请先修改角色卡年龄/外观字段并重新生成 CHAR_LOCK，或在调用改写时传入 options.characterCard / options.characters 以联动更新角色卡并重算 lockHash。';
    if (opts.allowCharLockRewrite === false) {
      return { text: source, applied: false, reason: 'char_lock_requires_card_update', lockType: 'CHAR_LOCK', message: blockMsg };
    }
    var parsed = parseCanonicalCharLock(lockBlock.inner, lockBlock.innerStart);
    var cards = collectCharacterCards(opts);
    if (!parsed || !cards || cards.length === 0) {
      return { text: source, applied: false, reason: 'char_lock_requires_card_update', lockType: 'CHAR_LOCK', message: blockMsg };
    }
    var cardIdx = findMatchingCard(cards, parsed.name);
    if (cardIdx < 0) {
      return { text: source, applied: false, reason: 'char_lock_requires_card_update', lockType: 'CHAR_LOCK', message: '未找到角色「' + parsed.name + '」对应角色卡：' + blockMsg };
    }

    var origFields = { age: parsed.age, appearance: parsed.appearance, outfit: parsed.outfit };
    var nextFields = { age: parsed.age, appearance: parsed.appearance, outfit: parsed.outfit };
    var nextCard = Object.assign({}, cards[cardIdx]);
    var ordered = targetFindings.slice().sort(function (a, b) { return b.start - a.start; });
    var appliedIds = [];
    for (var i = 0; i < ordered.length; i += 1) {
      var target = ordered[i];
      var replacement = typeof target.suggestion === 'string' ? target.suggestion : '';
      if (!replacement) continue;
      var located = findExactFieldMatch(parsed, target);
      if (!located) continue;
      var before = nextFields[located.field];
      var after = replaceAtOffset(before, target.match, replacement, located.localStart);
      if (after !== before) {
        nextFields[located.field] = after;
        if (target.id) appliedIds.push(target.id);
      }
    }
    if (appliedIds.length === 0) {
      return { text: source, applied: false, reason: 'char_lock_requires_card_update', lockType: 'CHAR_LOCK', message: blockMsg };
    }

    if (nextCard.data && typeof nextCard.data === 'object') {
      nextCard.data = Object.assign({}, nextCard.data);
      if (nextFields.age !== origFields.age) nextCard.data.age = nextFields.age;
      if (nextFields.appearance !== origFields.appearance) nextCard.data.appearance = nextFields.appearance;
      if (nextFields.outfit !== origFields.outfit) nextCard.data.outfit = nextFields.outfit;
    } else {
      if (nextFields.age !== origFields.age) nextCard.age = nextFields.age;
      if (nextFields.appearance !== origFields.appearance) nextCard.appearance = nextFields.appearance;
      if (nextFields.outfit !== origFields.outfit) nextCard.outfit = nextFields.outfit;
    }

    var canonical = 'CHAR|' + parsed.name + '|age=' + nextFields.age + '|appearance=' + nextFields.appearance + '|outfit=' + nextFields.outfit;
    var nextLockHash = computeLockHash(canonical);
    var nextBlock = '[[CHAR_LOCK: ' + parsed.name + ' | 年龄:' + (nextFields.age || '待填') + ' | 外观:' + (nextFields.appearance || '待填') + ' | 服装:' + (nextFields.outfit || '待填') + ' | fp=' + nextLockHash + ']]';
    nextCard.lockHash = nextLockHash;
    cards[cardIdx] = nextCard;

    var nextText = source.slice(0, lockBlock.start) + nextBlock + source.slice(lockBlock.end);
    return {
      text: nextText,
      applied: true,
      appliedIds: appliedIds,
      lockHashRecomputed: true,
      oldLockHash: parsed.fp || null,
      lockHash: nextLockHash,
      updatedBlock: nextBlock,
      updatedCharacterCard: nextCard,
      updatedCharacters: cards,
      syncedCharacterNames: [parsed.name],
    };
  }

  function applyOne(text, finding, options) {
    if (!finding || typeof finding.start !== 'number' || typeof finding.end !== 'number') {
      return { text: text, applied: false, reason: 'finding_not_found' };
    }
    if (finding.autoRewriteAllowed === false) {
      return { text: text, applied: false, reason: 'dialogue_verbatim_protected' };
    }
    if (!finding.suggestion || typeof finding.suggestion !== 'string') {
      return { text: text, applied: false, reason: 'empty_suggestion' };
    }
    if (text.slice(finding.start, finding.end) !== finding.match) {
      return { text: text, applied: false, reason: 'offset_mismatch' };
    }
    var enclosing = findEnclosingLockBlock(text, finding.start, finding.end);
    if (enclosing) {
      return applyCharLockRewriteBatch(text, enclosing, [finding], options);
    }
    return {
      text: text.slice(0, finding.start) + finding.suggestion + text.slice(finding.end),
      applied: true,
      findingId: finding.id || null,
    };
  }

  function applyAll(text, findings, options) {
    var candidates = (findings || [])
      .filter(function (f) { return f && !f.ignored && f.autoRewriteAllowed !== false && f.suggestion; })
      .slice()
      .sort(function (a, b) { return b.start - a.start; });
    var lockGroups = {};
    var ops = [];
    for (var i = 0; i < candidates.length; i += 1) {
      var f = candidates[i];
      if (text.slice(f.start, f.end) !== f.match) continue;
      var enc = findEnclosingLockBlock(text, f.start, f.end);
      if (enc) {
        var key = String(enc.start);
        if (!lockGroups[key]) {
          lockGroups[key] = { kind: 'lock', start: enc.start, end: enc.end, block: enc, findings: [] };
          ops.push(lockGroups[key]);
        }
        lockGroups[key].findings.push(f);
      } else {
        ops.push({ kind: 'body', start: f.start, end: f.end, finding: f });
      }
    }
    ops.sort(function (a, b) { return b.start - a.start; });

    var next = text;
    var lastStart = Infinity;
    var appliedIds = [];
    var blockedFindings = [];
    var skippedCount = 0;
    var lockHashRecomputed = false;
    var currentCards = collectCharacterCards(options);
    var syncedCharacterNames = [];

    for (var j = 0; j < ops.length; j += 1) {
      var op = ops[j];
      if (op.end > lastStart) {
        skippedCount += op.kind === 'lock' ? op.findings.length : 1;
        continue;
      }
      if (op.kind === 'lock') {
        var lockOpts = Object.assign({}, options || {});
        if (currentCards) lockOpts.characters = currentCards;
        var lockRes = applyCharLockRewriteBatch(next, op.block, op.findings, lockOpts);
        if (!lockRes || !lockRes.applied) {
          skippedCount += op.findings.length;
          for (var k = 0; k < op.findings.length; k += 1) {
            var bf = op.findings[k];
            blockedFindings.push({
              id: bf.id || null,
              ruleId: bf.ruleId || null,
              lockType: (lockRes && lockRes.lockType) || op.block.tag,
              reason: (lockRes && lockRes.reason) || 'lock_block_requires_card_update',
              message: (lockRes && lockRes.message) || '请先修改对应锁块来源数据再重锁',
            });
          }
          continue;
        }
        next = lockRes.text;
        currentCards = lockRes.updatedCharacters;
        lockHashRecomputed = true;
        if (lockRes.syncedCharacterNames) {
          for (var s = 0; s < lockRes.syncedCharacterNames.length; s += 1) {
            if (syncedCharacterNames.indexOf(lockRes.syncedCharacterNames[s]) === -1) {
              syncedCharacterNames.push(lockRes.syncedCharacterNames[s]);
            }
          }
        }
        if (lockRes.appliedIds) appliedIds = appliedIds.concat(lockRes.appliedIds);
        lastStart = op.start;
      } else {
        var bf2 = op.finding;
        if (next.slice(bf2.start, bf2.end) !== bf2.match) {
          skippedCount += 1;
          continue;
        }
        next = next.slice(0, bf2.start) + bf2.suggestion + next.slice(bf2.end);
        lastStart = bf2.start;
        if (bf2.id) appliedIds.push(bf2.id);
      }
    }
    var out = {
      text: next,
      appliedCount: appliedIds.length,
      appliedIds: appliedIds,
      skippedCount: skippedCount,
      blockedFindings: blockedFindings,
      lockHashRecomputed: lockHashRecomputed,
    };
    if (currentCards && lockHashRecomputed) {
      out.updatedCharacters = currentCards;
      out.syncedCharacterNames = syncedCharacterNames;
    }
    return out;
  }

  function buildModalMarkup() {
    return (
      '<div class="sr-modal" role="dialog" aria-modal="true" aria-labelledby="srModalTitle">'
      + '  <div class="modal-header">'
      + '    <h3 id="srModalTitle">敏感表述检测与安全改写提示（零静默改动）</h3>'
      + '    <button type="button" class="btn btn-sm" id="srBtnClose">关闭</button>'
      + '  </div>'
      + '  <div class="sr-modal-body">'
      + '    <div class="sr-section">'
      + '      <div class="sr-toolbar">'
      + '        <div class="sr-toolbar-left">'
      + '          <button type="button" class="sr-btn" id="srBtnLoadSample">载入演示样例</button>'
      + '          <button type="button" class="sr-btn" id="srBtnLoadCanvas">载入当前画布文本</button>'
      + '        </div>'
      + '        <div class="sr-toolbar-right">'
      + '          <button type="button" class="sr-btn" id="srBtnUndo" disabled>撤销上次改写</button>'
      + '          <button type="button" class="sr-btn" id="srBtnReset" disabled>重置回原文</button>'
      + '          <button type="button" class="sr-btn sr-btn-primary" id="srBtnDetect">检测敏感表述</button>'
      + '        </div>'
      + '      </div>'
      + '      <textarea id="srTextInput" class="sr-textarea" placeholder="粘贴剧本或生图/视频提示词。检测阶段严格只读，绝不自动修改原文；仅在你点击「采用此改写」或「全部采用」后才更新。"></textarea>'
      + '      <div id="srStatsBar" class="sr-stats-bar"></div>'
      + '    </div>'
      + '    <div class="sr-section">'
      + '      <div class="sr-section-title">'
      + '        <span>原文高亮预览（检测只读，未采用前原文一字不改）</span>'
      + '        <button type="button" class="sr-btn sr-btn-warn sr-btn-xs" id="srBtnApplyAll" disabled>全部采用未忽略建议</button>'
      + '      </div>'
      + '      <div id="srHighlightPreview" class="sr-preview">点击「检测敏感表述」后在此高亮显示命中位置。</div>'
      + '    </div>'
      + '    <div class="sr-section">'
      + '      <div class="sr-section-title"><span>改写建议列表</span></div>'
      + '      <div id="srFindingsList" class="sr-findings-list"><div class="sr-empty">尚未运行检测。</div></div>'
      + '    </div>'
      + '  </div>'
      + '  <div class="sr-footer">'
      + '    <span class="sr-note">常规规则跳过 [[CHAR_LOCK]]/[[SCENE_LOCK]]/[[PROP_LOCK]]/[[IDENTITY_LOCK]]/[[OUTFIT]] 等元数据块；未成年岁数/赤裸等高敏规则同步检测锁块并默认阻断改写（仅 CHAR_LOCK 可联动角色卡重算 lockHash），台词原文受保护不自动改写</span>'
      + '    <div style="display:flex;gap:8px;">'
      + '      <button type="button" class="sr-btn" id="srBtnCopy">复制当前文本</button>'
      + '      <button type="button" class="sr-btn" id="srBtnDone">完成</button>'
      + '    </div>'
      + '  </div>'
      + '</div>'
    );
  }

  function renderHighlightHtml(text, findings) {
    if (!text) return '<span style="color:#64748b;">暂无文本内容。</span>';
    if (!findings || !findings.length) return escHtml(text);
    var parts = [];
    var cursor = 0;
    for (var i = 0; i < findings.length; i += 1) {
      var f = findings[i];
      if (f.start < cursor) continue;
      if (f.start > cursor) parts.push(escHtml(text.slice(cursor, f.start)));
      var cls = f.ignored
        ? 'sr-mark sr-mark-ignored'
        : (f.severity === 'high' ? 'sr-mark sr-mark-high' : 'sr-mark sr-mark-medium');
      parts.push('<mark class="' + cls + '" data-finding-id="' + escHtml(f.id) + '" title="' + escHtml(f.categoryLabel) + '">' + escHtml(text.slice(f.start, f.end)) + '</mark>');
      cursor = f.end;
    }
    if (cursor < text.length) parts.push(escHtml(text.slice(cursor)));
    return parts.join('');
  }

  function renderStats(res) {
    var bar = document.getElementById('srStatsBar');
    if (!bar) return;
    if (!res) {
      bar.innerHTML = '<span class="sr-pill">等待检测 · 原文只读保护中</span>';
      return;
    }
    var changed = state.originalSnapshot !== state.currentText;
    bar.innerHTML = (
      '<span class="sr-pill">总命中 ' + res.summary.total + '</span>'
      + '<span class="sr-pill is-high">高风险 ' + res.summary.high + '</span>'
      + '<span class="sr-pill is-medium">中风险 ' + res.summary.medium + '</span>'
      + '<span class="sr-pill">已忽略 ' + res.summary.ignored + '</span>'
      + '<span class="sr-pill is-info">跳过元数据块 ' + res.metadataSkippedCount + '</span>'
      + (changed
        ? '<span class="sr-pill is-medium">已按你确认更新（可撤销/重置）</span>'
        : '<span class="sr-pill is-ok">原文未改动</span>')
    );
  }

  function renderFindings(res) {
    var list = document.getElementById('srFindingsList');
    if (!list) return;
    if (!res || !res.findings.length) {
      list.innerHTML = '<div class="sr-empty">未检测到需要改写的敏感表述，文本已保持原样。</div>';
      return;
    }
    var html = '';
    for (var i = 0; i < res.findings.length; i += 1) {
      var f = res.findings[i];
      var cardCls = 'sr-card ' + (f.severity === 'high' ? 'is-high' : 'is-medium') + (f.ignored ? ' is-ignored' : '');
      var sevLabel = f.severity === 'high' ? '高风险' : '中风险';
      var sevCls = f.severity === 'high' ? 'sr-pill is-high' : 'sr-pill is-medium';
      html += (
        '<div class="' + cardCls + '" data-finding-id="' + escHtml(f.id) + '">'
        + '  <div class="sr-card-head">'
        + '    <div class="sr-card-meta">'
        + '      <span class="' + sevCls + '">' + sevLabel + '</span>'
        + '      <span class="sr-pill is-info">' + escHtml(f.categoryLabel) + '</span>'
        + '      <span class="sr-match-chip">' + escHtml(f.match) + '</span>'
        + '      <span style="color:#64748b;">偏移 ' + f.start + '–' + f.end + '</span>'
        + '    </div>'
        + '    <div style="display:flex;gap:6px;">'
        + '      <button type="button" class="sr-btn sr-btn-apply sr-btn-xs" data-sr-action="apply" data-finding-id="' + escHtml(f.id) + '"' + ((f.ignored || f.autoRewriteAllowed === false) ? ' disabled' : '') + '>' + (f.autoRewriteAllowed === false ? '对白受保护' : '采用此改写') + '</button>'
        + '      <button type="button" class="sr-btn sr-btn-xs" data-sr-action="toggle-ignore" data-finding-id="' + escHtml(f.id) + '">' + (f.ignored ? '取消忽略' : '忽略') + '</button>'
        + '    </div>'
        + '  </div>'
        + '  <div class="sr-context-box">' + escHtml(f.context) + '</div>'
        + '  <div class="sr-card-row"><span class="sr-card-label">触发原因：</span>' + escHtml(f.reason) + '</div>'
        + '  <div class="sr-card-row"><span class="sr-card-label">保留剧情：</span>' + escHtml(f.preserveNote) + '</div>'
        + '  <div class="sr-suggestion-box"><span class="sr-card-label" style="color:#6ee7b7;">推荐改写：</span>' + escHtml(f.suggestion) + '</div>'
        + '</div>'
      );
    }
    list.innerHTML = html;
  }

  function syncButtons() {
    var undoBtn = document.getElementById('srBtnUndo');
    var resetBtn = document.getElementById('srBtnReset');
    var applyAllBtn = document.getElementById('srBtnApplyAll');
    if (undoBtn) undoBtn.disabled = state.history.length === 0;
    if (resetBtn) resetBtn.disabled = !state.originalSnapshot || state.currentText === state.originalSnapshot;
    if (applyAllBtn) {
      var active = state.lastResult && state.lastResult.summary ? state.lastResult.summary.active : 0;
      applyAllBtn.disabled = active === 0;
    }
  }

  function runDetect(opts) {
    var ta = document.getElementById('srTextInput');
    if (!ta) return null;
    var text = ta.value;
    if (!opts || !opts.preserveSnapshot) {
      if (!state.originalSnapshot) state.originalSnapshot = text;
    }
    // Strictly read-only: never touch ta.value!
    state.currentText = text;
    var res = detectSensitivePhrases(text, state.ignoredIds);
    state.lastResult = res;

    var preview = document.getElementById('srHighlightPreview');
    if (preview) preview.innerHTML = renderHighlightHtml(text, res.findings);
    renderStats(res);
    renderFindings(res);
    syncButtons();
    return res;
  }

  function collectCanvasText() {
    try {
      if (window.state && Array.isArray(window.state.nodes)) {
        var lines = [];
        window.state.nodes.forEach(function (n) {
          var p = (n && n.data && (n.data.prompt || n.data.text || n.data.script || n.data.image_prompt)) || '';
          if (p && String(p).trim()) lines.push(String(p).trim());
        });
        if (lines.length) return lines.join('\n\n');
      }
    } catch (_e) { /* ignore */ }
    var si = document.getElementById('siScriptInput');
    if (si && si.value.trim()) return si.value;
    return DEMO_SAMPLE;
  }

  function openModal(initialText) {
    var modal = document.getElementById('sensitiveRewriteModal');
    if (!modal) return;
    if (!modal.dataset.srMounted) {
      modal.innerHTML = buildModalMarkup();
      modal.dataset.srMounted = '1';
      bindModalEvents(modal);
    }
    modal.classList.add('open');
    if (typeof initialText === 'string') {
      var ta = document.getElementById('srTextInput');
      if (ta) {
        ta.value = initialText;
        state.originalSnapshot = initialText;
        state.currentText = initialText;
        state.history = [];
        state.ignoredIds.clear();
        runDetect({ preserveSnapshot: true });
      }
    }
  }

  function closeModal() {
    var modal = document.getElementById('sensitiveRewriteModal');
    if (modal) modal.classList.remove('open');
  }

  function bindModalEvents(modal) {
    modal.addEventListener('click', function (ev) {
      if (ev.target === modal) closeModal();
    });

    var btnClose = document.getElementById('srBtnClose');
    var btnDone = document.getElementById('srBtnDone');
    if (btnClose) btnClose.addEventListener('click', closeModal);
    if (btnDone) btnDone.addEventListener('click', closeModal);

    var ta = document.getElementById('srTextInput');
    if (ta) {
      ta.addEventListener('input', function () {
        state.currentText = ta.value;
        syncButtons();
      });
    }

    var btnSample = document.getElementById('srBtnLoadSample');
    if (btnSample) {
      btnSample.addEventListener('click', function () {
        if (!ta) return;
        ta.value = DEMO_SAMPLE;
        state.originalSnapshot = DEMO_SAMPLE;
        state.currentText = DEMO_SAMPLE;
        state.history = [];
        state.ignoredIds.clear();
        runDetect({ preserveSnapshot: true });
      });
    }

    var btnCanvas = document.getElementById('srBtnLoadCanvas');
    if (btnCanvas) {
      btnCanvas.addEventListener('click', function () {
        if (!ta) return;
        var text = collectCanvasText();
        ta.value = text;
        state.originalSnapshot = text;
        state.currentText = text;
        state.history = [];
        state.ignoredIds.clear();
        runDetect({ preserveSnapshot: true });
      });
    }

    var btnDetect = document.getElementById('srBtnDetect');
    if (btnDetect) {
      btnDetect.addEventListener('click', function () {
        if (ta && !state.originalSnapshot) state.originalSnapshot = ta.value;
        runDetect({ preserveSnapshot: true });
      });
    }

    var btnUndo = document.getElementById('srBtnUndo');
    if (btnUndo) {
      btnUndo.addEventListener('click', function () {
        if (!ta || !state.history.length) return;
        var prev = state.history.pop();
        ta.value = prev;
        state.currentText = prev;
        runDetect({ preserveSnapshot: true });
      });
    }

    var btnReset = document.getElementById('srBtnReset');
    if (btnReset) {
      btnReset.addEventListener('click', function () {
        if (!ta || !state.originalSnapshot) return;
        state.history.push(ta.value);
        ta.value = state.originalSnapshot;
        state.currentText = state.originalSnapshot;
        state.ignoredIds.clear();
        runDetect({ preserveSnapshot: true });
      });
    }

    var btnApplyAll = document.getElementById('srBtnApplyAll');
    if (btnApplyAll) {
      btnApplyAll.addEventListener('click', function () {
        if (!ta || !state.lastResult) return;
        var out = applyAll(ta.value, state.lastResult.findings);
        if (out.appliedCount > 0) {
          state.history.push(ta.value);
          ta.value = out.text;
          state.currentText = out.text;
          runDetect({ preserveSnapshot: true });
        }
      });
    }

    var btnCopy = document.getElementById('srBtnCopy');
    if (btnCopy) {
      btnCopy.addEventListener('click', function () {
        if (!ta) return;
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(ta.value).catch(function () {});
        }
        var old = btnCopy.textContent;
        btnCopy.textContent = '已复制';
        setTimeout(function () { btnCopy.textContent = old; }, 1200);
      });
    }

    var list = document.getElementById('srFindingsList');
    if (list) {
      list.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('[data-sr-action]') : null;
        if (!btn || !ta || !state.lastResult) return;
        var action = btn.getAttribute('data-sr-action');
        var fid = btn.getAttribute('data-finding-id');
        var finding = state.lastResult.findings.find(function (item) { return item.id === fid; });
        if (!finding) return;

        if (action === 'toggle-ignore') {
          if (state.ignoredIds.has(fid)) state.ignoredIds.delete(fid);
          else state.ignoredIds.add(fid);
          runDetect({ preserveSnapshot: true });
          return;
        }
        if (action === 'apply') {
          var out = applyOne(ta.value, finding);
          if (out.applied) {
            state.history.push(ta.value);
            ta.value = out.text;
            state.currentText = out.text;
            runDetect({ preserveSnapshot: true });
          }
        }
      });
    }
  }

  function init() {
    var topBtn = document.getElementById('btnSensitiveCheck');
    if (topBtn) {
      topBtn.addEventListener('click', function () {
        openModal();
      });
    }
  }

  var api = {
    openModal: openModal,
    closeModal: closeModal,
    detectSensitivePhrases: detectSensitivePhrases,
    applyOne: applyOne,
    applyAll: applyAll,
    applyRewriteSuggestion: applyOne,
    applyAllRewriteSuggestions: applyAll,
    escHtml: escHtml,
    computeLockHash: computeLockHash,
    DEMO_SAMPLE: DEMO_SAMPLE,
    getState: function () {
      return {
        originalSnapshot: state.originalSnapshot,
        currentText: state.currentText,
        historyLength: state.history.length,
        ignoredCount: state.ignoredIds.size,
        lastResult: state.lastResult,
      };
    },
  };

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }

  if (typeof window !== 'undefined') {
    window.ReelNodeSensitiveRewrite = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
