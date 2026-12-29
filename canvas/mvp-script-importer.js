/* JB-1: Structured Script Importer Modal (offline-first, works on file:// and HTTP backend) */
(function () {
  'use strict';

  var SAMPLE_SCRIPT = [
    '第1场 内 雨夜巷口 - 夜',
    '角色：林默（28岁，短发，深色风衣，左眉有细疤）',
    '角色：苏晴（26岁，马尾，白色风衣）',
    '镜头1 远景 缓慢推近 4秒',
    '△ 霓虹灯倒映在积水路面，林默站在巷口低头看表。',
    '林默（低声）：她应该已经到了。',
    '林 默：再等五分钟。',
    '镜头2 中近景 跟拍 3秒',
    '苏晴快步走入巷口，雨水打湿肩头。',
    '苏晴（喘息）：抱歉，路上堵车了。',
    '',
    '第2场 外 废旧仓库 - 黄昏',
    '角色：林默（阿默）（冷静，手持旧手电）',
    '角色：神秘人',
    '镜头3 近景 固定 4秒',
    '“东西带了吗？”',
    '镜头4 特写',
    '△ 镜头切到铁门上的锈锁，风声呼啸。',
    '',
    '第3场 内 雨夜巷口 - 夜',
    '镜头5 中景 摇镜 3秒',
    '林默回头望向巷口深处，霓虹灯光闪烁。',
    '林默：这里不安全，我们得立刻离开。',
    '',
    '场景：天台',
    '※ 这是一段未能直接识别的导演备注或自由文本，导入器不得静默丢弃。',
  ].join('\n');

  var SHOT_SIZE_MAP = [
    { re: /\b(?:ECU|XCU)\b|大特写|极特写/i, value: 'ECU' },
    { re: /\bCU\b|特写/i, value: 'CU' },
    { re: /\bMCU\b|中近景/i, value: 'MCU' },
    { re: /\bMS\b|中景/i, value: 'MS' },
    { re: /\bMLS\b|中全景/i, value: 'MLS' },
    { re: /\bLS\b|全景|远景/i, value: 'LS' },
    { re: /\bEWS\b|大远景/i, value: 'EWS' },
  ];

  var CAMERA_MOVE_MAP = [
    { re: /缓慢推近|推镜|前推|\bpush(?:\s*in)?\b|\bdolly\s*in\b/i, value: 'push' },
    { re: /拉远|拉镜|后拉|\bpull(?:\s*out|\s*back)?\b|\bdolly\s*out\b/i, value: 'pull' },
    { re: /跟拍|跟随|跟镜|\btracking\b|\bfollow\b/i, value: 'tracking' },
    { re: /摇镜|横摇|纵摇|\bpan\b|\btilt\b/i, value: 'pan' },
    { re: /手持|晃动|\bhandheld\b/i, value: 'handheld' },
    { re: /固定|静止|\bstatic\b|\bfixed\b/i, value: 'static' },
    { re: /环绕|\borbit\b/i, value: 'orbit' },
  ];

  var INT_EXT_TIME_RE = /\b(INT\.?\/EXT\.?|EXT\.?\/INT\.?|INT\.?|EXT\.?)\s*([^-\n—–]*?)(?:\s*[-—–]\s*([^\n]+))?$/i;
  var SCENE_NUM_RE = /^(?:第\s*([0-9一二三四五六七八九十百]+)\s*[场幕]|场次\s*([0-9一二三四五六七八九十百]+)|Scene\s*(\d+))[：:.\s]*(.*)$/i;
  var SCENE_LABEL_RE = /^(?:场景|SCENE)\s*[：:]\s*(.+)$/i;
  var CHAR_LABEL_RE = /^(?:【\s*(?:角色|人物|Character)\s*】|(?:角色|人物|Character)\s*[：:])\s*(.+)$/i;
  var SHOT_HEADER_RE = /^(?:镜头|镜号|分镜|Shot)\s*#?\s*(\d+)(?:\s*[：:.\-—–、]?\s*(.*))?$/i;
  var DIALOGUE_LABEL_RE = /^(?:台词|对白|旁白|画外音|VO|OS|Dialogue)\s*[：:]\s*(.+)$/i;
  var ACTION_LABEL_RE = /^(?:[△▲▶•]|动作\s*[：:]|画面\s*[：:]|描述\s*[：:]|Action\s*[：:])\s*(.+)$/i;
  var SPEAKER_LINE_RE = /^([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9_\s·•]{0,16}?)(?:\s*[（(]([^）)]+)[）)])?\s*[：:]\s*(.+)$/;
  var QUOTED_ONLY_RE = /^[“"「『](.+?)[”"」』]$/;
  var DURATION_RE = /(\d+(?:\.\d+)?)\s*(?:s|sec|秒)/i;
  var AGE_RE = /(\d{1,3})\s*岁|(?:age|年龄)\s*[:：]?\s*(\d{1,3})|(\d{1,3})\s*(?:yo|y\/o|years?\s*old)/i;
  var OUTFIT_HINT_RE = /(?:穿|身着|风衣|大衣|外套|西装|制服|长裙|短裙|连衣裙|衬衫|毛衣|夹克|卫衣|汉服|古装|T恤|裤|裙|衣|甲|袍|outfit|wearing|coat|dress|suit|jacket|shirt)/i;
  var APPEARANCE_HINT_RE = /(?:短发|长发|马尾|卷发|黑发|白发|金发|眉|眼|疤|痣|胡|络腮胡|眼镜|高挑|瘦弱|精干|年轻|中年|苍老|面容|发色|头发|肤色|hair|scar|glasses|tall|beard|eyes)/i;
  var TIME_WORDS_RE = /(清晨|黎明|早晨|上午|中午|正午|下午|黄昏|傍晚|日落|日|白天|夜晚|夜间|夜里|深夜|凌晨|夜|雨夜|雪夜|day|night|dawn|dusk|morning|afternoon|evening|sunset|sunrise|midnight|noon)/i;
  var NON_SPEAKER_PREFIXES = {
    '角色': 1, '人物': 1, '场景': 1, '场次': 1, '镜头': 1, '镜号': 1, '分镜': 1,
    '时间': 1, '地点': 1, '内景': 1, '外景': 1, '内': 1, '外': 1, '道具': 1,
    '备注': 1, '说明': 1, '注': 1, '提示': 1, '标题': 1, '剧名': 1, '作者': 1,
    '编剧': 1, '音乐': 1, '音效': 1, '字幕': 1, '特效': 1, '转场': 1, '淡入': 1,
    '淡出': 1, 'scene': 1, 'shot': 1, 'character': 1, 'action': 1, 'note': 1,
    'title': 1, 'author': 1, 'sfx': 1, 'bgm': 1,
  };

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normKey(value) {
    return String(value || '')
      .replace(/[\u3000\s]+/g, '')
      .replace(/[·•・._\-—–]/g, '')
      .replace(/[（(][^）)]*[）)]/g, '')
      .trim()
      .toLowerCase();
  }

  function cleanDisplay(value) {
    return String(value || '').replace(/[\u3000]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function extractInlineAlias(rawName) {
    var s = cleanDisplay(rawName);
    var m = /^([^（(]+?)\s*[（(]([^）)]+)[）)]$/.exec(s);
    if (m) return { base: cleanDisplay(m[1]), alias: cleanDisplay(m[2]) };
    return { base: s, alias: '' };
  }

  function detectShotSize(text) {
    for (var i = 0; i < SHOT_SIZE_MAP.length; i++) {
      if (SHOT_SIZE_MAP[i].re.test(text)) return SHOT_SIZE_MAP[i].value;
    }
    return '';
  }

  function detectCameraMove(text) {
    for (var i = 0; i < CAMERA_MOVE_MAP.length; i++) {
      if (CAMERA_MOVE_MAP[i].re.test(text)) return CAMERA_MOVE_MAP[i].value;
    }
    return '';
  }

  function detectDuration(text) {
    var m = DURATION_RE.exec(text);
    if (!m) return null;
    var n = Number(m[1]);
    if (!Number.isFinite(n) || n <= 0) return null;
    return Math.max(1, Math.min(30, n));
  }

  function detectAge(text) {
    var m = AGE_RE.exec(text);
    if (!m) return '';
    var num = m[1] || m[2] || m[3];
    return num ? num + '岁' : '';
  }

  function parseIntExt(raw) {
    var s = String(raw || '').trim();
    if (/^(?:INT\.?\/EXT\.?|EXT\.?\/INT\.?|内\/外|外\/内|内外)/i.test(s)) return 'INT/EXT';
    if (/^(?:INT\.?|内景|内)(?:\s|$)/i.test(s)) return 'INT';
    if (/^(?:EXT\.?|外景|外)(?:\s|$)/i.test(s)) return 'EXT';
    return '';
  }

  function splitSceneMeta(rawRest) {
    var rest = cleanDisplay(rawRest).replace(/^[-—–·:：]+\s*/, '').trim();
    var intExt = '';
    var iePrefix = /^(INT\.?\/EXT\.?|EXT\.?\/INT\.?|INT\.?|EXT\.?|内\/外|外\/内|内外|内景|外景|内|外)(?:\s+|(?=[·\-—–]))/i.exec(rest);
    if (iePrefix) {
      intExt = parseIntExt(iePrefix[1]);
      rest = rest.slice(iePrefix[0].length).trim();
    }
    var location = '';
    var time = '';
    var dashParts = rest.split(/\s*[-—–]\s*/).map(function (p) { return p.trim(); }).filter(Boolean);
    if (dashParts.length >= 2) {
      location = dashParts[0];
      time = dashParts.slice(1).join(' ');
    } else if (dashParts.length === 1) {
      var token = dashParts[0];
      var spaceParts = token.split(/\s+/);
      if (spaceParts.length >= 2 && TIME_WORDS_RE.test(spaceParts[spaceParts.length - 1])) {
        time = spaceParts.pop();
        location = spaceParts.join(' ');
      } else if (TIME_WORDS_RE.test(token) && token.length <= 4) {
        time = token;
      } else {
        location = token;
      }
    }
    return { intExt: intExt, location: cleanDisplay(location), time: cleanDisplay(time) };
  }

  function parseCharacterTraits(rawDetail) {
    var detail = cleanDisplay(rawDetail);
    var age = detectAge(detail);
    var parts = detail.split(/[，,；;、/]+/).map(function (p) { return p.trim(); }).filter(Boolean);
    var appearanceParts = [];
    var outfitParts = [];
    var otherParts = [];
    parts.forEach(function (part) {
      if (AGE_RE.test(part) && part.length <= 8) return;
      if (OUTFIT_HINT_RE.test(part)) outfitParts.push(part);
      else if (APPEARANCE_HINT_RE.test(part)) appearanceParts.push(part);
      else otherParts.push(part);
    });
    return {
      age: age,
      appearance: appearanceParts.join('，'),
      outfit: outfitParts.join('，'),
      extra: otherParts.join('，'),
    };
  }

  function pushUnique(arr, val) {
    if (val && arr.indexOf(val) === -1) arr.push(val);
  }

  function pushLine(arr, lineNo) {
    if (lineNo > 0 && arr.indexOf(lineNo) === -1) {
      arr.push(lineNo);
      arr.sort(function (a, b) { return a - b; });
    }
  }

  function stripQuotes(text) {
    return String(text || '').trim().replace(/^[“"「『]+|[”"」』]+$/g, '').trim();
  }

  function makeIssue(cfg) {
    return {
      code: cfg.code,
      severity: cfg.severity || 'warning',
      line: cfg.line || 0,
      field: cfg.field || '',
      entityType: cfg.entityType || '',
      entityId: cfg.entityId || '',
      snippet: String(cfg.snippet || '').slice(0, 120),
      action: cfg.action || 'preserved_with_warning',
      message: cfg.message || '',
    };
  }

  function parseStructuredScriptLocal(rawText) {
    var text = String(rawText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    var lines = text.split('\n');
    var characters = [];
    var charByKey = {};
    var aliasToKey = {};
    var scenes = [];
    var sceneByKey = {};
    var shots = [];
    var warnings = [];
    var unrecognizedLines = [];
    var mergedCharacters = 0;
    var mergedScenes = 0;
    var currentScene = null;
    var currentShot = null;

    function ensureCharacter(rawName, opts) {
      opts = opts || {};
      var info = extractInlineAlias(rawName);
      var display = cleanDisplay(info.base);
      if (!display) return null;
      var key = normKey(display);
      if (!key) return null;
      var aliasKey = info.alias ? normKey(info.alias) : '';
      if (aliasToKey[key]) key = aliasToKey[key];
      else if (aliasKey && charByKey[aliasKey]) key = aliasKey;

      var existing = charByKey[key];
      var lineNo = opts.sourceLine || 0;
      if (existing) {
        var nameDiffers = display !== existing.name;
        var newAlias = info.alias && existing.aliases.indexOf(info.alias) === -1 ? info.alias : '';
        if (opts.explicit || nameDiffers || newAlias) {
          if (nameDiffers && existing.aliases.indexOf(display) === -1) existing.aliases.push(display);
          if (newAlias) {
            existing.aliases.push(newAlias);
            aliasToKey[aliasKey] = key;
          }
          mergedCharacters += 1;
          warnings.push(makeIssue({
            code: 'MERGED_CHARACTER',
            severity: 'info',
            line: lineNo,
            field: 'name',
            entityType: 'character',
            entityId: existing.id,
            snippet: opts.snippet || rawName,
            action: 'merged_into_existing',
            message: '第 ' + lineNo + ' 行角色「' + rawName + '」已合并到「' + existing.name + '」并保留全部属性与引用',
          }));
        }
        if (opts.age && !existing.age) existing.age = opts.age;
        if (opts.appearance && existing.appearance.indexOf(opts.appearance) === -1) {
          existing.appearance = existing.appearance ? existing.appearance + '；' + opts.appearance : opts.appearance;
        }
        if (opts.outfit && existing.outfit.indexOf(opts.outfit) === -1) {
          existing.outfit = existing.outfit ? existing.outfit + '；' + opts.outfit : opts.outfit;
        }
        if (opts.description && existing.description.indexOf(opts.description) === -1) {
          existing.description = existing.description ? existing.description + '；' + opts.description : opts.description;
        }
        pushLine(existing.sourceLines, lineNo);
        return existing;
      }

      var rec = {
        id: 'char_' + (characters.length + 1),
        name: display,
        canonicalKey: key,
        aliases: info.alias ? [info.alias] : [],
        age: opts.age || '',
        appearance: opts.appearance || '',
        outfit: opts.outfit || '',
        description: opts.description || '',
        voiceHint: '',
        order: characters.length + 1,
        sourceLine: lineNo,
        sourceLines: lineNo ? [lineNo] : [],
        sceneIds: [],
        shotIds: [],
        dialogues: [],
        missingFields: [],
      };
      characters.push(rec);
      charByKey[key] = rec;
      if (aliasKey) aliasToKey[aliasKey] = key;
      return rec;
    }

    function ensureScene(rawHeader, meta, lineNo) {
      var loc = meta.location || '';
      var time = meta.time || '';
      var name = loc ? (time ? loc + ' · ' + time : loc) : (time ? '未命名场景 · ' + time : cleanDisplay(rawHeader));
      var locKey = normKey(loc || name);
      var timeKey = normKey(time);
      var key = locKey && timeKey ? locKey + '__' + timeKey : (locKey || normKey(rawHeader));
      var existing = sceneByKey[key];
      if (existing) {
        mergedScenes += 1;
        pushLine(existing.sourceLines, lineNo);
        if (!existing.intExt && meta.intExt) existing.intExt = meta.intExt;
        warnings.push(makeIssue({
          code: 'MERGED_SCENE',
          severity: 'info',
          line: lineNo,
          field: 'location',
          entityType: 'scene',
          entityId: existing.id,
          snippet: rawHeader,
          action: 'merged_into_existing',
          message: '第 ' + lineNo + ' 行场景「' + rawHeader + '」已合并到「' + existing.name + '」并保留全部引用关系',
        }));
        return existing;
      }
      var rec = {
        id: 'scene_' + (scenes.length + 1),
        name: name,
        rawHeader: cleanDisplay(rawHeader),
        intExt: meta.intExt || '',
        location: loc,
        time: time,
        anchors: '',
        description: '',
        order: scenes.length + 1,
        sourceLine: lineNo,
        sourceLines: lineNo ? [lineNo] : [],
        characterIds: [],
        shotIds: [],
        missingFields: [],
      };
      scenes.push(rec);
      sceneByKey[key] = rec;
      return rec;
    }

    function createShot(num, rest, lineNo, rawLine) {
      var order = shots.length + 1;
      var size = detectShotSize(rest);
      var move = detectCameraMove(rest);
      var dur = detectDuration(rest) || 4;
      var cleaned = cleanDisplay(
        String(rest || '')
          .replace(DURATION_RE, '')
          .replace(/\b(?:ECU|XCU|CU|MCU|MS|MLS|LS|EWS)\b/gi, '')
          .replace(/大特写|极特写|中近景|中全景|大远景|特写|中景|全景|远景/g, '')
          .replace(/缓慢推近|推镜|前推|拉远|拉镜|后拉|跟拍|跟随|跟镜|摇镜|横摇|纵摇|手持|晃动|固定|静止|环绕/g, '')
          .replace(/^[，,、；;：:\s]+|[，,、；;：:\s]+$/g, '')
      );
      var rec = {
        id: 'shot_' + order,
        order: order,
        number: num || order,
        sceneId: currentScene ? currentScene.id : null,
        sceneName: currentScene ? currentScene.name : '',
        size: size || (order === 1 ? 'LS' : 'MCU'),
        move: move || 'static',
        duration: dur,
        visual: cleaned,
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
      shots.push(rec);
      if (currentScene) pushUnique(currentScene.shotIds, rec.id);
      return rec;
    }

    function linkChar(ch) {
      if (!ch) return;
      if (currentScene) {
        pushUnique(currentScene.characterIds, ch.id);
        pushUnique(ch.sceneIds, currentScene.id);
      }
      if (currentShot) {
        pushUnique(currentShot.characterIds, ch.id);
        pushUnique(ch.shotIds, currentShot.id);
        pushUnique(currentShot.tags, '@' + ch.name);
      }
    }

    function scanChars(txt) {
      characters.forEach(function (ch) {
        var names = [ch.name].concat(ch.aliases || []);
        for (var i = 0; i < names.length; i++) {
          if (names[i] && names[i].length >= 2 && txt.indexOf(names[i]) !== -1) {
            linkChar(ch);
            break;
          }
        }
      });
    }

    function attachDialogue(speaker, actionHint, dlgText, lineNo, rawLine, explicitUnattributed) {
      if (!currentShot) currentShot = createShot(shots.length + 1, '', lineNo, rawLine);
      var cleanedText = stripQuotes(dlgText);
      var ch = null;
      if (speaker && !explicitUnattributed) {
        ch = ensureCharacter(speaker, { sourceLine: lineNo, snippet: rawLine });
        linkChar(ch);
      }
      var entry = {
        order: currentShot.dialogues.length + 1,
        sourceLine: lineNo,
        speaker: ch ? ch.name : (speaker || ''),
        characterId: ch ? ch.id : null,
        action: actionHint || '',
        text: cleanedText,
      };
      currentShot.dialogues.push(entry);
      pushLine(currentShot.sourceLines, lineNo);
      if (!currentShot.speaker && entry.speaker) currentShot.speaker = entry.speaker;
      currentShot.dialogue = currentShot.dialogues.map(function (d) {
        return d.speaker ? d.speaker + '：' + d.text : d.text;
      }).join(' / ');
      if (ch) {
        ch.dialogues.push({ shotId: currentShot.id, sceneId: currentShot.sceneId, sourceLine: lineNo, text: cleanedText });
      } else {
        warnings.push(makeIssue({
          code: 'UNATTRIBUTED_DIALOGUE',
          severity: 'warning',
          line: lineNo,
          field: 'speaker',
          entityType: 'shot',
          entityId: currentShot.id,
          snippet: rawLine,
          action: 'kept_dialogue_without_speaker',
          message: '第 ' + lineNo + ' 行对白无法归属说话人，已保留台词内容并标为待确认',
        }));
      }
    }

    lines.forEach(function (rawLine, idx) {
      var lineNo = idx + 1;
      var trimmed = rawLine.trim();
      if (!trimmed) return;
      var m;
      if ((m = SCENE_NUM_RE.exec(trimmed))) {
        currentScene = ensureScene(trimmed, splitSceneMeta(m[4] || ''), lineNo);
        currentShot = null;
        return;
      }
      if ((m = SCENE_LABEL_RE.exec(trimmed))) {
        currentScene = ensureScene(trimmed, splitSceneMeta(m[1]), lineNo);
        currentShot = null;
        return;
      }
      if ((m = INT_EXT_TIME_RE.exec(trimmed))) {
        currentScene = ensureScene(trimmed, { intExt: parseIntExt(m[1]), location: cleanDisplay(m[2]), time: cleanDisplay(m[3] || '') }, lineNo);
        currentShot = null;
        return;
      }
      if ((m = CHAR_LABEL_RE.exec(trimmed))) {
        var rawDef = m[1].trim();
        var nameMatch = /^([^（(:：,，;；]+(?:\s*[（(][^）)]*[）)])?)(.*)$/.exec(rawDef);
        var charName = rawDef;
        var detail = '';
        if (nameMatch) {
          var cand = cleanDisplay(nameMatch[1]);
          var restAfter = nameMatch[2].trim();
          var pm = /^([^（(]+?)\s*[（(]([^）)]+)[）)]$/.exec(cand);
          if (pm) {
            var inner = pm[2].trim();
            if (AGE_RE.test(inner) || APPEARANCE_HINT_RE.test(inner) || OUTFIT_HINT_RE.test(inner) || /[，,、]/.test(inner)) {
              charName = cleanDisplay(pm[1]);
              detail = [inner, restAfter].filter(Boolean).join('，');
            } else {
              charName = cand;
              detail = restAfter.replace(/^[：:，,；;\s]+/, '');
            }
          } else {
            charName = cand;
            detail = restAfter.replace(/^[：:，,；;\s]+/, '');
          }
        }
        var traits = parseCharacterTraits(detail);
        var ch = ensureCharacter(charName, {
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
      if ((m = SHOT_HEADER_RE.exec(trimmed))) {
        currentShot = createShot(Number(m[1]), m[2] || '', lineNo, trimmed);
        if (currentScene) pushUnique(currentShot.tags, '@' + (currentScene.location || currentScene.name));
        scanChars(m[2] || '');
        return;
      }
      if ((m = DIALOGUE_LABEL_RE.exec(trimmed))) {
        var isNarrator = /^(?:旁白|画外音|VO|OS)/i.test(trimmed);
        attachDialogue(isNarrator ? '旁白' : '', '', m[1], lineNo, trimmed, !isNarrator);
        return;
      }
      if ((m = QUOTED_ONLY_RE.exec(trimmed))) {
        attachDialogue('', '', m[1], lineNo, trimmed, true);
        return;
      }
      if ((m = ACTION_LABEL_RE.exec(trimmed))) {
        var act = cleanDisplay(m[1]);
        if (!currentShot) currentShot = createShot(shots.length + 1, '', lineNo, trimmed);
        currentShot.visual = currentShot.visual ? currentShot.visual + ' ' + act : act;
        currentShot.action = currentShot.action ? currentShot.action + ' ' + act : act;
        pushLine(currentShot.sourceLines, lineNo);
        if (currentScene && !currentScene.anchors) currentScene.anchors = act.slice(0, 60);
        scanChars(act);
        return;
      }
      if ((m = SPEAKER_LINE_RE.exec(trimmed))) {
        var sp = cleanDisplay(m[1]);
        if (sp && !NON_SPEAKER_PREFIXES[sp.toLowerCase()] && !NON_SPEAKER_PREFIXES[sp]) {
          attachDialogue(sp, cleanDisplay(m[2] || ''), m[3].trim(), lineNo, trimmed, false);
          return;
        }
      }
      if (currentShot && /[，。！？,.!?]/.test(trimmed) && !/^[※#\*]/.test(trimmed)) {
        currentShot.visual = currentShot.visual ? currentShot.visual + ' ' + trimmed : trimmed;
        currentShot.action = currentShot.action ? currentShot.action + ' ' + trimmed : trimmed;
        pushLine(currentShot.sourceLines, lineNo);
        scanChars(trimmed);
        return;
      }
      unrecognizedLines.push({ line: lineNo, text: trimmed });
      warnings.push(makeIssue({
        code: 'UNRECOGNIZED_LINE',
        severity: 'warning',
        line: lineNo,
        field: 'rawText',
        entityType: 'line',
        entityId: 'line_' + lineNo,
        snippet: trimmed,
        action: 'preserved_in_unrecognized_list',
        message: '第 ' + lineNo + ' 行无法识别为标准角色/场景/分镜/对白，已原文保留并列出（未静默丢弃）',
      }));
    });

    scenes.forEach(function (sc) {
      if (!sc.location) {
        sc.missingFields.push('location');
        warnings.push(makeIssue({ code: 'MISSING_SCENE_LOCATION', severity: 'warning', line: sc.sourceLine, field: 'location', entityType: 'scene', entityId: sc.id, snippet: sc.rawHeader, action: 'kept_with_missing_marker', message: '场景「' + sc.name + '」（第 ' + sc.sourceLine + ' 行）缺少地点信息' }));
      }
      if (!sc.time) {
        sc.missingFields.push('time');
        warnings.push(makeIssue({ code: 'MISSING_SCENE_TIME', severity: 'warning', line: sc.sourceLine, field: 'time', entityType: 'scene', entityId: sc.id, snippet: sc.rawHeader, action: 'kept_with_missing_marker', message: '场景「' + sc.name + '」（第 ' + sc.sourceLine + ' 行）缺少时间（日/夜/黄昏等）' }));
      }
    });
    characters.forEach(function (ch) {
      if (ch.name === '旁白') return;
      if (!ch.age) {
        ch.missingFields.push('age');
        warnings.push(makeIssue({ code: 'MISSING_CHARACTER_AGE', severity: 'warning', line: ch.sourceLine, field: 'age', entityType: 'character', entityId: ch.id, snippet: ch.name, action: 'kept_with_missing_marker', message: '角色「' + ch.name + '」（第 ' + ch.sourceLine + ' 行）缺少年龄信息' }));
      }
      if (!ch.appearance) {
        ch.missingFields.push('appearance');
        warnings.push(makeIssue({ code: 'MISSING_CHARACTER_APPEARANCE', severity: 'warning', line: ch.sourceLine, field: 'appearance', entityType: 'character', entityId: ch.id, snippet: ch.name, action: 'kept_with_missing_marker', message: '角色「' + ch.name + '」（第 ' + ch.sourceLine + ' 行）缺少外观线索' }));
      }
    });
    shots.forEach(function (sh) {
      var hasV = Boolean(cleanDisplay(sh.visual || sh.action));
      var hasD = sh.dialogues.length > 0;
      if (!hasV && !hasD) {
        sh.missingFields.push('visual', 'dialogue');
        warnings.push(makeIssue({ code: 'EMPTY_SHOT', severity: 'warning', line: sh.sourceLine, field: 'visual', entityType: 'shot', entityId: sh.id, snippet: '镜头 ' + sh.number, action: 'kept_empty_shot_placeholder', message: '镜头 ' + sh.number + '（第 ' + sh.sourceLine + ' 行）为空镜头（既无画面描写也无对白）' }));
      } else if (!hasD) {
        sh.missingFields.push('dialogue');
        warnings.push(makeIssue({ code: 'NO_DIALOGUE_SHOT', severity: 'info', line: sh.sourceLine, field: 'dialogue', entityType: 'shot', entityId: sh.id, snippet: sh.visual || ('镜头 ' + sh.number), action: 'kept_silent_shot', message: '镜头 ' + sh.number + '（第 ' + sh.sourceLine + ' 行）为无对白镜头' }));
      }
    });

    return {
      ok: true,
      characters: characters,
      scenes: scenes,
      shots: shots,
      warnings: warnings,
      issues: warnings,
      unrecognizedLines: unrecognizedLines,
      dedupSummary: { mergedCharacters: mergedCharacters, mergedScenes: mergedScenes },
      stats: {
        totalLines: lines.length,
        characterCount: characters.length,
        sceneCount: scenes.length,
        shotCount: shots.length,
        warningCount: warnings.filter(function (w) { return w.severity === 'warning' || w.severity === 'error'; }).length,
        infoCount: warnings.filter(function (w) { return w.severity === 'info'; }).length,
        unrecognizedCount: unrecognizedLines.length,
        mergedCharacters: mergedCharacters,
        mergedScenes: mergedScenes,
      },
    };
  }

  var currentParsed = null;
  var activeTab = 'characters';

  function getCharNameById(id) {
    if (!currentParsed) return '';
    var ch = currentParsed.characters.find(function (c) { return c.id === id; });
    return ch ? ch.name : '';
  }

  function getSceneNameById(id) {
    if (!currentParsed) return '';
    var sc = currentParsed.scenes.find(function (s) { return s.id === id; });
    return sc ? (sc.location ? (sc.time ? sc.location + ' · ' + sc.time : sc.location) : sc.name) : '';
  }

  function ensureModalDom() {
    var modal = document.getElementById('scriptImportModal');
    if (!modal || modal.dataset.siReady === '1') return modal;
    modal.dataset.siReady = '1';
    modal.innerHTML = ''
      + '<div class="modal si-modal" role="dialog" aria-modal="true" aria-label="剧本导入器结构化拆解">'
      + '  <div class="modal-header">'
      + '    <span style="font-weight:700;font-size:14px;">剧本导入器 · 结构化拆解（角色 / 场景 / 分镜 / 引用 / 校验）</span>'
      + '    <button class="node-icon-btn" id="siBtnClose" type="button" aria-label="关闭">✕</button>'
      + '  </div>'
      + '  <div class="si-modal-body">'
      + '    <div class="si-input-section">'
      + '      <div class="si-toolbar">'
      + '        <div class="si-toolbar-left">'
      + '          <button type="button" class="si-btn" id="siBtnLoadSample">载入演示样例</button>'
      + '          <button type="button" class="si-btn" id="siBtnUploadFile">导入 .txt / .md</button>'
      + '          <input type="file" id="siFileInput" accept=".txt,.md,text/plain,text/markdown" style="display:none" />'
      + '        </div>'
      + '        <div class="si-toolbar-right">'
      + '          <span style="font-size:11.5px;color:#94a3b8;">离线可用 · 零静默丢弃</span>'
      + '          <button type="button" class="si-btn" id="siBtnCheckSensitive" title="送检敏感表述（只读检测，不改动原文）">送检敏感表述</button>'
      + '          <button type="button" class="si-btn si-btn-primary" id="siBtnParse">结构化拆解预览</button>'
      + '        </div>'
      + '      </div>'
      + '      <textarea id="siScriptInput" class="si-textarea" placeholder="在此粘贴中文/英文剧本（支持 第X场 / 场景： / INT./EXT. / 角色： / 镜头X / 姓名：对白 / △ 动作）..."></textarea>'
      + '    </div>'
      + '    <div id="siStatsBar" class="si-stats-bar"></div>'
      + '    <div class="si-tabs" role="tablist">'
      + '      <button type="button" class="si-tab active" data-si-tab="characters" id="siTabCharacters">角色表</button>'
      + '      <button type="button" class="si-tab" data-si-tab="scenes" id="siTabScenes">场景表</button>'
      + '      <button type="button" class="si-tab" data-si-tab="shots" id="siTabShots">分镜表</button>'
      + '      <button type="button" class="si-tab" data-si-tab="issues" id="siTabIssues">校验提示</button>'
      + '    </div>'
      + '    <div id="siPanelCharacters" class="si-tab-panel active"></div>'
      + '    <div id="siPanelScenes" class="si-tab-panel"></div>'
      + '    <div id="siPanelShots" class="si-tab-panel"></div>'
      + '    <div id="siPanelIssues" class="si-tab-panel"></div>'
      + '  </div>'
      + '  <div class="si-footer">'
      + '    <label class="si-check-label">'
      + '      <input type="checkbox" id="siMergeToggle" checked />'
      + '      <span>合并到当前画布（复用同名角色/场景卡，不覆盖现有节点）</span>'
      + '    </label>'
      + '    <div style="display:flex;gap:8px;">'
      + '      <button type="button" class="si-btn" id="siBtnCancel">取消</button>'
      + '      <button type="button" class="si-btn si-btn-accent" id="siBtnImport">导入到画布</button>'
      + '    </div>'
      + '  </div>'
      + '</div>';

    modal.querySelector('#siBtnClose').addEventListener('click', closeModal);
    modal.querySelector('#siBtnCancel').addEventListener('click', closeModal);
    modal.addEventListener('click', function (e) {
      if (e.target === modal) closeModal();
    });

    modal.querySelector('#siBtnLoadSample').addEventListener('click', function () {
      var ta = document.getElementById('siScriptInput');
      if (ta) ta.value = SAMPLE_SCRIPT;
      runParse();
    });

    modal.querySelector('#siBtnUploadFile').addEventListener('click', function () {
      var fi = document.getElementById('siFileInput');
      if (fi) fi.click();
    });

    modal.querySelector('#siFileInput').addEventListener('change', function (e) {
      var file = e.target && e.target.files && e.target.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        var ta = document.getElementById('siScriptInput');
        if (ta) ta.value = String(reader.result || '');
        runParse();
      };
      reader.readAsText(file, 'utf-8');
      e.target.value = '';
    });

    var btnCheckSensitive = modal.querySelector('#siBtnCheckSensitive');
    if (btnCheckSensitive) {
      btnCheckSensitive.addEventListener('click', function () {
        var ta = modal.querySelector('#siScriptInput');
        if (window.ReelNodeSensitiveRewrite && typeof window.ReelNodeSensitiveRewrite.openModal === 'function') {
          window.ReelNodeSensitiveRewrite.openModal(ta ? ta.value : '');
        }
      });
    }
    modal.querySelector('#siBtnParse').addEventListener('click', runParse);
    modal.querySelector('#siBtnImport').addEventListener('click', applyImportToCanvas);

    modal.querySelectorAll('.si-tab').forEach(function (btn) {
      btn.addEventListener('click', function () {
        switchTab(btn.dataset.siTab);
      });
    });

    return modal;
  }

  function switchTab(tabName) {
    activeTab = tabName;
    var map = {
      characters: ['siTabCharacters', 'siPanelCharacters'],
      scenes: ['siTabScenes', 'siPanelScenes'],
      shots: ['siTabShots', 'siPanelShots'],
      issues: ['siTabIssues', 'siPanelIssues'],
    };
    Object.keys(map).forEach(function (k) {
      var tabEl = document.getElementById(map[k][0]);
      var panelEl = document.getElementById(map[k][1]);
      if (tabEl) tabEl.classList.toggle('active', k === tabName);
      if (panelEl) panelEl.classList.toggle('active', k === tabName);
    });
  }

  function renderStats() {
    var bar = document.getElementById('siStatsBar');
    if (!bar) return;
    if (!currentParsed) {
      bar.innerHTML = '<span class="si-stat-pill">粘贴剧本或点击「载入演示样例」，再点击「结构化拆解预览」。</span>';
      return;
    }
    var st = currentParsed.stats || {};
    var warnCount = st.warningCount || 0;
    bar.innerHTML = ''
      + '<span class="si-stat-pill is-ok">角色 ' + (st.characterCount || 0) + (st.mergedCharacters ? '（已合并 ' + st.mergedCharacters + '）' : '') + '</span>'
      + '<span class="si-stat-pill is-ok">场景 ' + (st.sceneCount || 0) + (st.mergedScenes ? '（已合并 ' + st.mergedScenes + '）' : '') + '</span>'
      + '<span class="si-stat-pill is-ok">分镜 ' + (st.shotCount || 0) + '</span>'
      + '<span class="si-stat-pill ' + (warnCount > 0 ? 'is-warn' : 'is-ok') + '">校验提示 ' + warnCount + ' 警告 / ' + (st.infoCount || 0) + ' 信息</span>'
      + (st.unrecognizedCount ? '<span class="si-stat-pill is-warn">未识别段落 ' + st.unrecognizedCount + '（已保留）</span>' : '');

    var tChar = document.getElementById('siTabCharacters');
    var tScene = document.getElementById('siTabScenes');
    var tShot = document.getElementById('siTabShots');
    var tIssue = document.getElementById('siTabIssues');
    if (tChar) tChar.textContent = '角色表 (' + currentParsed.characters.length + ')';
    if (tScene) tScene.textContent = '场景表 (' + currentParsed.scenes.length + ')';
    if (tShot) tShot.textContent = '分镜表 (' + currentParsed.shots.length + ')';
    if (tIssue) tIssue.textContent = '校验提示 (' + currentParsed.warnings.length + ')';
  }

  function renderCharacters() {
    var panel = document.getElementById('siPanelCharacters');
    if (!panel) return;
    if (!currentParsed || !currentParsed.characters.length) {
      panel.innerHTML = '<div class="si-empty">暂无拆解出的角色</div>';
    var qg = typeof window !== 'undefined' && window.ReelNodeQualityGates;
    if (qg && currentParsed && Array.isArray(currentParsed.shots)) {
      var taEl = document.getElementById('siScriptInput');
      var dRes = qg.evaluateDensity(taEl ? taEl.value : '', currentParsed.shots, {});
      var dCls = dRes.status === 'pass' ? 'si-badge-ok' : (dRes.status === 'warn' ? 'si-badge-warn' : 'si-badge-err');
      panel.innerHTML += '<span id="siDensitySummary" class="si-badge ' + dCls + '" style="margin-left:6px;cursor:pointer;" title="点击打开质量门禁中心查看对白密度明细">对白保留 ' + (dRes.charRetention * 100).toFixed(1) + '%</span>';
      var bEl = document.getElementById('siDensitySummary');
      if (bEl) bEl.addEventListener('click', function () { qg.open('density'); });
    }
      return;
    }
    var rows = currentParsed.characters.map(function (ch, idx) {
      var refs = (ch.sceneIds || []).map(function (sid) {
        return '<span class="si-badge si-badge-ref">' + esc(getSceneNameById(sid) || sid) + '</span>';
      }).join('')
      + (ch.shotIds || []).map(function (shid) {
        return '<span class="si-badge si-badge-info">' + esc(shid) + '</span>';
      }).join(' ');
      return '<tr data-si-char-idx="' + idx + '">'
        + '<td><span style="color:#64748b;">L' + esc((ch.sourceLines || [ch.sourceLine]).join(',')) + '</span></td>'
        + '<td><input class="si-cell-input" data-field="name" value="' + esc(ch.name) + '" /></td>'
        + '<td><input class="si-cell-input" data-field="aliases" value="' + esc((ch.aliases || []).join('、')) + '" placeholder="别名" /></td>'
        + '<td><input class="si-cell-input ' + (!ch.age ? 'is-missing' : '') + '" data-field="age" value="' + esc(ch.age) + '" placeholder="缺少年龄" /></td>'
        + '<td><input class="si-cell-input ' + (!ch.appearance ? 'is-missing' : '') + '" data-field="appearance" value="' + esc(ch.appearance) + '" placeholder="缺少外观" /></td>'
        + '<td><input class="si-cell-input" data-field="outfit" value="' + esc(ch.outfit) + '" placeholder="服装" /></td>'
        + '<td>' + (refs || '<span style="color:#64748b;">—</span>') + '</td>'
        + '</tr>';
    }).join('');
    panel.innerHTML = '<table class="si-table"><thead><tr>'
      + '<th>行号</th><th>姓名</th><th>别名</th><th>年龄</th><th>外观线索</th><th>服装</th><th>场景/分镜引用</th>'
      + '</tr></thead><tbody>' + rows + '</tbody></table>';

    panel.querySelectorAll('input[data-field]').forEach(function (inp) {
      inp.addEventListener('input', function () {
        var tr = inp.closest('tr');
        var idx = Number(tr && tr.dataset.siCharIdx);
        var ch = currentParsed.characters[idx];
        if (!ch) return;
        var field = inp.dataset.field;
        if (field === 'aliases') {
          ch.aliases = inp.value.split(/[、,，\s]+/).map(function (s) { return s.trim(); }).filter(Boolean);
        } else {
          ch[field] = inp.value.trim();
        }
        if (field === 'age' || field === 'appearance') {
          inp.classList.toggle('is-missing', !ch[field]);
        }
      });
    });
  }

  function renderScenes() {
    var panel = document.getElementById('siPanelScenes');
    if (!panel) return;
    if (!currentParsed || !currentParsed.scenes.length) {
      panel.innerHTML = '<div class="si-empty">暂无拆解出的场景</div>';
      return;
    }
    var rows = currentParsed.scenes.map(function (sc, idx) {
      var refs = (sc.characterIds || []).map(function (cid) {
        return '<span class="si-badge si-badge-ref">@' + esc(getCharNameById(cid) || cid) + '</span>';
      }).join('')
      + (sc.shotIds || []).map(function (shid) {
        return '<span class="si-badge si-badge-info">' + esc(shid) + '</span>';
      }).join(' ');
      return '<tr data-si-scene-idx="' + idx + '">'
        + '<td><span style="color:#64748b;">L' + esc((sc.sourceLines || [sc.sourceLine]).join(',')) + '</span></td>'
        + '<td><select class="si-cell-select" data-field="intExt">'
        + '<option value=""' + (!sc.intExt ? ' selected' : '') + '>-</option>'
        + '<option value="INT"' + (sc.intExt === 'INT' ? ' selected' : '') + '>INT/内</option>'
        + '<option value="EXT"' + (sc.intExt === 'EXT' ? ' selected' : '') + '>EXT/外</option>'
        + '<option value="INT/EXT"' + (sc.intExt === 'INT/EXT' ? ' selected' : '') + '>内外</option>'
        + '</select></td>'
        + '<td><input class="si-cell-input ' + (!sc.location ? 'is-missing' : '') + '" data-field="location" value="' + esc(sc.location) + '" placeholder="缺少地点" /></td>'
        + '<td><input class="si-cell-input ' + (!sc.time ? 'is-missing' : '') + '" data-field="time" value="' + esc(sc.time) + '" placeholder="缺少时间" /></td>'
        + '<td><input class="si-cell-input" data-field="anchors" value="' + esc(sc.anchors) + '" placeholder="关键锚点" /></td>'
        + '<td>' + (refs || '<span style="color:#64748b;">—</span>') + '</td>'
        + '</tr>';
    }).join('');
    panel.innerHTML = '<table class="si-table"><thead><tr>'
      + '<th>行号</th><th>内/外</th><th>地点</th><th>时间</th><th>关键锚点</th><th>角色/分镜引用</th>'
      + '</tr></thead><tbody>' + rows + '</tbody></table>';

    panel.querySelectorAll('input[data-field], select[data-field]').forEach(function (el) {
      var evt = el.tagName === 'SELECT' ? 'change' : 'input';
      el.addEventListener(evt, function () {
        var tr = el.closest('tr');
        var idx = Number(tr && tr.dataset.siSceneIdx);
        var sc = currentParsed.scenes[idx];
        if (!sc) return;
        var field = el.dataset.field;
        sc[field] = el.value.trim();
        sc.name = sc.location ? (sc.time ? sc.location + ' · ' + sc.time : sc.location) : sc.rawHeader;
        if (field === 'location' || field === 'time') {
          el.classList.toggle('is-missing', !sc[field]);
        }
      });
    });
  }

  function renderShots() {
    var panel = document.getElementById('siPanelShots');
    if (!panel) return;
    if (!currentParsed || !currentParsed.shots.length) {
      panel.innerHTML = '<div class="si-empty">暂无拆解出的分镜</div>';
      return;
    }
    var sceneOpts = currentParsed.scenes;
    var rows = currentParsed.shots.map(function (sh, idx) {
      var optHtml = '<option value="">（无场景）</option>' + sceneOpts.map(function (sc) {
        return '<option value="' + esc(sc.id) + '"' + (sh.sceneId === sc.id ? ' selected' : '') + '>' + esc(sc.location || sc.name) + '</option>';
      }).join('');
      var charBadges = (sh.characterIds || []).map(function (cid) {
        return '<span class="si-badge si-badge-ref">@' + esc(getCharNameById(cid) || cid) + '</span>';
      }).join('');
      return '<tr data-si-shot-idx="' + idx + '">'
        + '<td style="white-space:nowrap;">'
        + '  <strong>#' + (idx + 1) + '</strong> <span style="color:#64748b;">L' + sh.sourceLine + '</span><br/>'
        + '  <button type="button" class="si-btn si-btn-xs" data-move-shot="-1" data-idx="' + idx + '"' + (idx === 0 ? ' disabled' : '') + '>↑</button> '
        + '  <button type="button" class="si-btn si-btn-xs" data-move-shot="1" data-idx="' + idx + '"' + (idx === currentParsed.shots.length - 1 ? ' disabled' : '') + '>↓</button>'
        + '</td>'
        + '<td><select class="si-cell-select" data-field="sceneId">' + optHtml + '</select></td>'
        + '<td><select class="si-cell-select" data-field="size">'
        + ['ECU', 'CU', 'MCU', 'MS', 'MLS', 'LS', 'EWS'].map(function (sz) {
            return '<option value="' + sz + '"' + (sh.size === sz ? ' selected' : '') + '>' + sz + '</option>';
          }).join('')
        + '</select></td>'
        + '<td><input class="si-cell-input" style="min-width:50px;" type="number" min="1" max="30" data-field="duration" value="' + esc(sh.duration) + '" /></td>'
        + '<td><input class="si-cell-input ' + (!sh.visual ? 'is-missing' : '') + '" data-field="visual" value="' + esc(sh.visual) + '" placeholder="画面/动作" /></td>'
        + '<td><input class="si-cell-input" data-field="speaker" value="' + esc(sh.speaker) + '" placeholder="待归属" /></td>'
        + '<td><input class="si-cell-input" data-field="dialogue" value="' + esc(sh.dialogue) + '" placeholder="无对白" /></td>'
        + '<td>' + (charBadges || '<span style="color:#64748b;">—</span>') + '</td>'
        + '</tr>';
    }).join('');
    panel.innerHTML = '<table class="si-table"><thead><tr>'
      + '<th>顺序/行号</th><th>场景</th><th>景别</th><th>秒</th><th>画面/动作描写</th><th>说话人</th><th>对白</th><th>关联角色</th>'
      + '</tr></thead><tbody>' + rows + '</tbody></table>';

    panel.querySelectorAll('input[data-field], select[data-field]').forEach(function (el) {
      var evt = el.tagName === 'SELECT' ? 'change' : 'input';
      el.addEventListener(evt, function () {
        var tr = el.closest('tr');
        var idx = Number(tr && tr.dataset.siShotIdx);
        var sh = currentParsed.shots[idx];
        if (!sh) return;
        var field = el.dataset.field;
        if (field === 'duration') {
          sh.duration = Math.max(1, Math.min(30, Number(el.value) || 4));
        } else if (field === 'sceneId') {
          sh.sceneId = el.value || null;
          sh.sceneName = getSceneNameById(sh.sceneId);
        } else {
          sh[field] = el.value;
        }
        if (field === 'visual') el.classList.toggle('is-missing', !el.value.trim());
      });
    });

    panel.querySelectorAll('button[data-move-shot]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var idx = Number(btn.dataset.idx);
        var dir = Number(btn.dataset.moveShot);
        var next = idx + dir;
        if (next < 0 || next >= currentParsed.shots.length) return;
        var tmp = currentParsed.shots[idx];
        currentParsed.shots[idx] = currentParsed.shots[next];
        currentParsed.shots[next] = tmp;
        currentParsed.shots.forEach(function (s, i) { s.order = i + 1; });
        renderShots();
      });
    });
  }

  function renderIssues() {
    var panel = document.getElementById('siPanelIssues');
    if (!panel) return;
    if (!currentParsed || !currentParsed.warnings.length) {
      panel.innerHTML = '<div class="si-empty">无校验提示，全部字段完整。</div>';
      return;
    }
    var html = currentParsed.warnings.map(function (w) {
      var isInfo = w.severity === 'info';
      return '<div class="si-issue-item ' + (isInfo ? 'is-info' : '') + '">'
        + '<span class="si-badge ' + (isInfo ? 'si-badge-info' : 'si-badge-warn') + '">' + esc(w.code) + '</span>'
        + (w.line ? '<span style="color:#94a3b8;font-size:11px;">L' + w.line + '</span>' : '')
        + (w.field ? '<span style="color:#cbd5e1;font-size:11px;">字段:' + esc(w.field) + '</span>' : '')
        + '<span style="flex:1;min-width:220px;">' + esc(w.message) + '</span>'
        + (w.snippet ? '<span class="si-issue-snippet">' + esc(w.snippet) + '</span>' : '')
        + '</div>';
    }).join('');
    panel.innerHTML = '<div class="si-issue-list">' + html + '</div>';
  }

  function renderPreview() {
    renderStats();
    renderCharacters();
    renderScenes();
    renderShots();
    renderIssues();
  }

  function runParse() {
    var ta = document.getElementById('siScriptInput');
    var raw = ta ? ta.value : '';
    if (!raw.trim()) {
      currentParsed = null;
      renderStats();
      ['siPanelCharacters', 'siPanelScenes', 'siPanelShots', 'siPanelIssues'].forEach(function (id) {
        var el = document.getElementById(id);
        if (el) el.innerHTML = '<div class="si-empty">请先粘贴剧本文本或点击「载入演示样例」。</div>';
      });
      return;
    }
    currentParsed = parseStructuredScriptLocal(raw);
    renderPreview();
  }

  function buildCanvasNodesFromCurrent(mergeExisting) {
    var prefix = 'si_' + Date.now().toString(36);
    var existingNodes = mergeExisting && typeof state !== 'undefined' && Array.isArray(state.nodes) ? state.nodes : [];
    var existingCharByKey = {};
    var existingSceneByKey = {};
    if (mergeExisting) {
      existingNodes.forEach(function (n) {
        if (!n) return;
        if (n.type === 'character_card') {
          var rk = normKey(String((n.data && n.data.slotTag) || n.title || '').replace(/\s*·\s*角色卡.*$/, '').replace(/^@+/, ''));
          if (rk && !existingCharByKey[rk]) existingCharByKey[rk] = n;
        } else if (n.type === 'scene_card') {
          var sk = normKey(String((n.data && n.data.slotTag) || n.title || '').replace(/\s*·\s*场景卡.*$/, '').replace(/^@+/, ''));
          if (sk && !existingSceneByKey[sk]) existingSceneByKey[sk] = n;
        }
      });
    }

    var baseY = 24;
    if (mergeExisting && existingNodes.length) {
      var maxY = existingNodes.reduce(function (m, n) { return Math.max(m, Number(n && n.y) || 0); }, 0);
      baseY = maxY + 320;
    }

    var newNodes = [];
    var newEdges = [];
    var charNodeMap = {};
    var sceneNodeMap = {};
    var charById = {};
    var sceneById = {};

    currentParsed.characters.forEach(function (ch, idx) {
      charById[ch.id] = ch;
      var k = normKey(ch.name);
      if (mergeExisting && existingCharByKey[k]) {
        charNodeMap[ch.id] = existingCharByKey[k].id;
        return;
      }
      var nid = prefix + '_char_' + (idx + 1);
      charNodeMap[ch.id] = nid;
      var appearance = [ch.age, ch.appearance, ch.description].filter(Boolean).join('，');
      var data = typeof createReferenceNodeData === 'function'
        ? createReferenceNodeData('character_card', {
            slotTag: ch.name,
            locked: true,
            age: ch.age || '',
            aliases: ch.aliases || [],
            lockChecklist: { appearance: appearance, outfit: ch.outfit || '', hair: '' },
            lockNotes: '结构化剧本导入（L' + (ch.sourceLines || [ch.sourceLine]).join(',') + '）',
          })
        : { slotTag: ch.name, locked: true, age: ch.age || '', lockChecklist: { appearance: appearance, outfit: ch.outfit || '', hair: '' }, lockNotes: '' };
      newNodes.push({ id: nid, type: 'character_card', x: 24, y: baseY + idx * 260, title: ch.name + ' · 角色卡', data: data });
    });

    var sceneStartY = baseY + Math.max(1, currentParsed.characters.length) * 260 + 40;
    currentParsed.scenes.forEach(function (sc, idx) {
      sceneById[sc.id] = sc;
      var k = normKey(sc.location || sc.name);
      if (mergeExisting && existingSceneByKey[k]) {
        sceneNodeMap[sc.id] = existingSceneByKey[k].id;
        return;
      }
      var nid = prefix + '_scene_' + (idx + 1);
      sceneNodeMap[sc.id] = nid;
      var label = sc.location ? (sc.time ? sc.location + ' · ' + sc.time : sc.location) : sc.name;
      var data = typeof createReferenceNodeData === 'function'
        ? createReferenceNodeData('scene_card', {
            slotTag: sc.location || sc.name,
            locked: true,
            intExt: sc.intExt || '',
            location: sc.location || '',
            time: sc.time || '',
            lockChecklist: { layout: sc.location || '', lighting: sc.time || '', colorTone: '', timeOfDay: sc.time || '', anchors: sc.anchors || '' },
            lockNotes: '结构化剧本导入（L' + (sc.sourceLines || [sc.sourceLine]).join(',') + '）',
          })
        : { slotTag: sc.location || sc.name, locked: true, lockChecklist: { layout: sc.location || '', lighting: sc.time || '', colorTone: '', timeOfDay: sc.time || '', anchors: sc.anchors || '' }, lockNotes: '' };
      newNodes.push({ id: nid, type: 'scene_card', x: 24, y: sceneStartY + idx * 260, title: label + ' · 场景卡', data: data });
    });

    var scriptNodeId = prefix + '_script_main';
    var shotsData = currentParsed.shots.map(function (sh, idx) {
      var sc = sh.sceneId ? sceneById[sh.sceneId] : null;
      var charNames = (sh.characterIds || []).map(function (cid) { return charById[cid] ? charById[cid].name : ''; }).filter(Boolean);
      var refs = (sc ? ['@' + (sc.location || sc.name)] : []).concat(charNames.map(function (n) { return '@' + n; }));
      var pText = ((refs.length ? refs.join(' ') + ' ' : '') + (sh.visual || sh.action || '')).trim();
      return {
        num: idx + 1,
        size: sh.size || 'MCU',
        move: sh.move || 'static',
        duration: Number(sh.duration) || 4,
        sceneId: sh.sceneId || null,
        characterIds: sh.characterIds || [],
        speaker: sh.speaker || '',
        dialogue: sh.dialogue || '',
        imgPrompt: pText,
        vidPrompt: pText,
        tags: refs,
      };
    });

    newNodes.push({
      id: scriptNodeId,
      type: 'script',
      x: 340,
      y: baseY,
      title: '结构化剧本分镜表（' + shotsData.length + ' 镜）',
      data: { ratio: '3:4', shots: shotsData, source: 'structured_script_importer' },
    });

    shotsData.forEach(function (sh, idx) {
      var y = baseY + idx * 260;
      var imgId = prefix + '_img_' + (idx + 1);
      var vidId = prefix + '_vid_' + (idx + 1);
      newNodes.push({
        id: imgId,
        type: 'image',
        x: 680,
        y: y,
        title: '镜' + sh.num + ' 主图 (3:4)',
        data: { ratio: '3:4', lens: sh.size === 'CU' || sh.size === 'ECU' ? '85mm' : (sh.size === 'MCU' ? '50mm' : '24mm'), prompt: sh.imgPrompt || sh.dialogue || '待补充画面', tags: sh.tags, generated: false, takes: [] },
      });
      newNodes.push({
        id: vidId,
        type: 'video',
        x: 1000,
        y: y,
        title: '镜' + sh.num + ' 动态 (' + sh.duration + 's)',
        data: { cameraMove: sh.move, duration: sh.duration, prompt: sh.vidPrompt || sh.dialogue || '待补充动态', dialogue: sh.dialogue, speaker: sh.speaker, takes: [] },
      });
      newEdges.push({ id: prefix + '_es_' + imgId, from: scriptNodeId, to: imgId });
      newEdges.push({ id: prefix + '_eiv_' + imgId, from: imgId, to: vidId });
      if (sh.sceneId && sceneNodeMap[sh.sceneId]) {
        newEdges.push({ id: prefix + '_esc_' + idx, from: sceneNodeMap[sh.sceneId], to: imgId });
      }
      (sh.characterIds || []).forEach(function (cid, cIdx) {
        if (charNodeMap[cid]) {
          newEdges.push({ id: prefix + '_ech_' + idx + '_' + cIdx, from: charNodeMap[cid], to: imgId });
        }
      });
    });

    return { nodes: newNodes, edges: newEdges, shotCount: shotsData.length };
  }

  function applyImportToCanvas() {
    if (!currentParsed) {
      runParse();
      if (!currentParsed) return;
    }
    if (typeof state === 'undefined' || !Array.isArray(state.nodes)) return;
    var mergeEl = document.getElementById('siMergeToggle');
    var mergeExisting = mergeEl ? Boolean(mergeEl.checked) : true;
    var built = buildCanvasNodesFromCurrent(mergeExisting);

    if (!mergeExisting) {
      if (typeof window !== 'undefined' && typeof window.confirmReplaceCanvasState === 'function') {
        if (!window.confirmReplaceCanvasState('覆盖导入结构化剧本')) return false;
      } else if (typeof clearAllActivePolls === 'function') {
        clearAllActivePolls();
      } else if (typeof activePolls === 'object' && activePolls) {
        Object.keys(activePolls).forEach(function (k) {
          if (activePolls[k] && activePolls[k].timer) {
            try { clearInterval(activePolls[k].timer); } catch (_err) { /* ignore */ }
          }
          delete activePolls[k];
        });
      }
    }

    if (typeof pushHistory === 'function') pushHistory();
    if (mergeExisting) {
      state.nodes = state.nodes.concat(built.nodes);
      var edgeKeys = {};
      state.edges.forEach(function (e) { edgeKeys[e.from + '->' + e.to] = true; });
      built.edges.forEach(function (e) {
        var k = e.from + '->' + e.to;
        if (!edgeKeys[k]) {
          state.edges.push(e);
          edgeKeys[k] = true;
        }
      });
    } else {
      state.nodes = built.nodes;
      state.edges = built.edges;
    }

    if (typeof renderAll === 'function') renderAll();
    if (typeof saveLocal === 'function') saveLocal();
    if (typeof logActivity === 'function') {
      logActivity('结构化剧本导入完成：新增 ' + built.nodes.length + ' 个节点、' + built.edges.length + ' 条引用连线（' + currentParsed.stats.warningCount + ' 项校验提示已保留）');
    }
    if (typeof toast === 'function') {
      toast('已导入 ' + built.nodes.length + ' 个节点到画布（含角色/场景/分镜引用）');
    }
    closeModal();
  }

  function openModal() {
    var modal = ensureModalDom();
    if (!modal) return;
    modal.classList.add('open');
    if (!currentParsed) renderStats();
  }

  function closeModal() {
    var modal = document.getElementById('scriptImportModal');
    if (modal) modal.classList.remove('open');
  }

  function init() {
    var btn = document.getElementById('btnScriptImport');
    if (btn && btn.dataset.siBound !== '1') {
      btn.dataset.siBound = '1';
      btn.addEventListener('click', openModal);
    }
    ensureModalDom();
  }

  window.ReelNodeScriptImporter = {
    SAMPLE_SCRIPT: SAMPLE_SCRIPT,
    parse: parseStructuredScriptLocal,
    open: openModal,
    close: closeModal,
    loadSample: function () {
      openModal();
      var ta = document.getElementById('siScriptInput');
      if (ta) ta.value = SAMPLE_SCRIPT;
      runParse();
    },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
