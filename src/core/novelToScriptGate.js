/**
 * ReelNode - src/core/novelToScriptGate.js
 * Executable validation & gating for Novel -> Script conversion (Gate A).
 *
 * Enforces four required elements:
 *   1. Key dialogue preservation — directly REUSES `evaluateDialogueDensity` from
 *      `./dialogueDensity.js` (single source of truth for charCount/sentenceCount/turnCount/retention).
 *   2. Scene conflict — each scene must define `goal`, `obstacle`, and `turn`.
 *   3. Ending hook — episode/segment end must declare a hook (suspense/reversal/open question)
 *      located at the ending scene/last segment.
 *   4. Scene structure — each scene must carry `sceneNumber`, `intExt`, `location`,
 *      `timeOfDay`, `characters`, and `sceneGoal`.
 *
 * Issue schema:
 *   { sceneId, sceneNumber, field, category, severity: 'error'|'warning', message, suggestion }
 */

import { evaluateDialogueDensity, WARN_RETENTION, BLOCK_RETENTION } from './dialogueDensity.js';
import { deriveTargetSeconds, EPISODE_MIN_SEC, resolveScriptMode, HUOBAO_EPISODE_MIN_SEC, HUOBAO_EPISODE_MAX_SEC } from './huobaoRules.js';
import { countScriptChars, countNarrationQuota } from './scriptMode.js';

export { resolveScriptMode };

export const VALID_INT_EXT = Object.freeze(['INT', 'EXT', 'INT/EXT', '内', '外', '内外', '内景', '外景']);
export const REQUIRED_CONFLICT_FIELDS = Object.freeze(['goal', 'obstacle', 'turn']);
export const REQUIRED_SCENE_FIELDS = Object.freeze([
  'sceneNumber',
  'intExt',
  'location',
  'timeOfDay',
  'characters',
  'sceneGoal',
]);

function cleanStr(v) {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

function toArray(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val.map((x) => cleanStr(x)).filter(Boolean);
  if (typeof val === 'string') return val.split(/[，,、；;/]+/).map((s) => s.trim()).filter(Boolean);
  return [];
}

function collectScriptDialogues(scenes) {
  const entries = [];
  for (const sc of scenes) {
    if (!sc || typeof sc !== 'object') continue;
    const scId = cleanStr(sc.sceneId || sc.id) || `scene_${sc.sceneNumber || '?'}`;
    if (Array.isArray(sc.dialogues) && sc.dialogues.length > 0) {
      for (const d of sc.dialogues) {
        if (typeof d === 'string') {
          entries.push({ shotId: scId, dialogue: d });
        } else if (d && typeof d === 'object') {
          entries.push({
            shotId: scId,
            speaker: cleanStr(d.speaker),
            text: cleanStr(d.text || d.dialogue || d.line),
          });
        }
      }
    } else if (cleanStr(sc.dialogue)) {
      entries.push({
        shotId: scId,
        speaker: cleanStr(sc.speaker),
        dialogue: cleanStr(sc.dialogue),
      });
    } else if (Array.isArray(sc.lines)) {
      for (const ln of sc.lines) {
        if (ln && typeof ln === 'object' && (ln.type === 'dialogue' || ln.speaker || ln.dialogue)) {
          entries.push({
            shotId: scId,
            speaker: cleanStr(ln.speaker),
            text: cleanStr(ln.text || ln.dialogue),
          });
        }
      }
    }
  }
  return entries;
}

/**
 * Validates Novel -> Script conversion output.
 *
 * @param {object} scriptData  { scenes: Array<object>, hook?: object|string, explicitlyTrimmed?: boolean, confirmedTrim?: boolean, trimReason?: string }
 * @param {string|Array|object} novelSource  Original novel text or dialogue baseline
 * @param {object} [opts]
 */
export function validateNovelToScript(scriptData = {}, novelSource = '', opts = {}) {
  const scenes = Array.isArray(scriptData)
    ? scriptData
    : (Array.isArray(scriptData?.scenes) ? scriptData.scenes : []);
  const scriptMode = resolveScriptMode(
    opts.projectScriptMode ?? scriptData?.projectScriptMode,
    opts.scriptMode ?? scriptData?.scriptMode,
  );
  const isHuobao = scriptMode === 'huobao';
  const issues = [];
  let episodeTarget = null; let episodeEstimateSec = null;

  const pushIssue = ({ sceneId = '', sceneNumber = null, field = '', category = '', severity = 'error', message = '', suggestion = '' }) => {
    issues.push({
      sceneId,
      sceneNumber,
      field,
      category,
      severity: severity === 'warning' ? 'warning' : 'error',
      message,
      suggestion,
    });
  };

  if (scenes.length === 0) {
    pushIssue({
      sceneId: '',
      sceneNumber: null,
      field: 'scenes',
      category: 'scene_structure',
      severity: 'error',
      message: '小说转剧本输出为空，未包含任何场次（scenes）',
      suggestion: '请至少输出 1 个包含场号、地点、时间、人物、冲突与钩子的完整场次。',
    });
  }

  // 1. Key dialogue preservation — directly REUSE dialogueDensity.js SSOT
  const scriptDialogues = collectScriptDialogues(scenes);
  const dialogueDensity = evaluateDialogueDensity(novelSource, scriptDialogues, {
    warnRetention: opts.warnRetention ?? WARN_RETENTION,
    blockRetention: opts.blockRetention ?? BLOCK_RETENTION,
    explicitlyTrimmed: Boolean(opts.explicitlyTrimmed || opts.confirmedTrim || scriptData?.explicitlyTrimmed || scriptData?.confirmedTrim),
    confirmedTrim: Boolean(opts.confirmedTrim || opts.explicitlyTrimmed || scriptData?.confirmedTrim || scriptData?.explicitlyTrimmed),
    trimReason: cleanStr(opts.trimReason || scriptData?.trimReason),
  });

  if (dialogueDensity.blocked && isHuobao) {
    // huobao 转剧本无保留率硬线：降为提示，不阻断。
    pushIssue({
      sceneId: 'ALL_SCENES',
      sceneNumber: null,
      field: 'dialogue',
      category: 'dialogue_preservation',
      severity: 'warning',
      message: `huobao 保留率提示（无硬线，不阻断）：${dialogueDensity.issues[0]?.message || '剧本对白保留率偏低'}`,
      suggestion: 'huobao 对话驱动、减少旁白即可；保留核心情节与角色关系。',
    });
  } else if (dialogueDensity.blocked) {
    pushIssue({
      sceneId: 'ALL_SCENES',
      sceneNumber: null,
      field: 'dialogue',
      category: 'dialogue_preservation',
      severity: 'error',
      message: dialogueDensity.issues[0]?.message || '剧本未保留足够的原文关键对白，疑似被概括为叙述或静默删减',
      suggestion: '直接保留原文核心台词，避免用旁白/动作概述代替对白；若确需删改请显式标记 confirmedTrim + trimReason。',
    });
  } else if (dialogueDensity.status === 'warn') {
    pushIssue({
      sceneId: 'ALL_SCENES',
      sceneNumber: null,
      field: 'dialogue',
      category: 'dialogue_preservation',
      severity: 'warning',
      message: dialogueDensity.issues[0]?.message || '剧本对白保留率低于告警阈值（90%）',
      suggestion: '核查是否有关键对话被压缩或转写为心理描写。',
    });
  }

  // 2. Per-scene structure & conflict checks
  let hookFound = false;
  let hookAtEnding = false;
  const lastIdx = scenes.length - 1;

  scenes.forEach((sc, idx) => {
    if (!sc || typeof sc !== 'object') return;
    const rawNum = sc.sceneNumber ?? sc.number ?? null;
    const sceneNumber = Number.isFinite(Number(rawNum)) && Number(rawNum) > 0 ? Number(rawNum) : null;
    const sceneId = cleanStr(sc.sceneId || sc.id) || `scene_${sceneNumber || idx + 1}`;

    // Scene structure
    if (sceneNumber === null) {
      pushIssue({
        sceneId,
        sceneNumber: idx + 1,
        field: 'sceneNumber',
        category: 'scene_structure',
        severity: 'error',
        message: `场次「${sceneId}」缺少合法的场号（sceneNumber）`,
        suggestion: '为每场分配递增正整数场号 sceneNumber（如 1、2、3）。',
      });
    }

    const intExt = cleanStr(sc.intExt);
    if (!intExt || !VALID_INT_EXT.includes(intExt)) {
      pushIssue({
        sceneId,
        sceneNumber,
        field: 'intExt',
        category: 'scene_structure',
        severity: 'error',
        message: `第 ${sceneNumber || idx + 1} 场（${sceneId}）缺少或非法内/外景标识（intExt: "${intExt}"）`,
        suggestion: '请填写 INT / EXT / INT/EXT（或 内 / 外 / 内外）。',
      });
    }

    if (!cleanStr(sc.location)) {
      pushIssue({
        sceneId,
        sceneNumber,
        field: 'location',
        category: 'scene_structure',
        severity: 'error',
        message: `第 ${sceneNumber || idx + 1} 场（${sceneId}）缺少地点（location）`,
        suggestion: '明确填写具体拍摄地点（如「雨夜巷口」「废旧仓库」）。',
      });
    }

    const timeOfDay = cleanStr(sc.timeOfDay || sc.time);
    if (!timeOfDay) {
      pushIssue({
        sceneId,
        sceneNumber,
        field: 'timeOfDay',
        category: 'scene_structure',
        severity: 'error',
        message: `第 ${sceneNumber || idx + 1} 场（${sceneId}）缺少时间标识（timeOfDay）`,
        suggestion: '填写具体时间（如「日」「夜」「黄昏」「清晨」）。',
      });
    }

    const chars = toArray(sc.characters);
    if (chars.length === 0) {
      pushIssue({
        sceneId,
        sceneNumber,
        field: 'characters',
        category: 'scene_structure',
        severity: 'error',
        message: `第 ${sceneNumber || idx + 1} 场（${sceneId}）缺少出场人物（characters）`,
        suggestion: '列出该场实际出场的角色名称数组。',
      });
    }

    const sceneGoal = cleanStr(sc.sceneGoal || sc.conflict?.goal);
    if (!sceneGoal) {
      pushIssue({
        sceneId,
        sceneNumber,
        field: 'sceneGoal',
        category: 'scene_structure',
        severity: 'error',
        message: `第 ${sceneNumber || idx + 1} 场（${sceneId}）缺少场次目标（sceneGoal）`,
        suggestion: '写明本场核心推动目标（例如「林默必须在五分钟内拿到硬盘」）。',
      });
    }

    // Conflict (goal / obstacle / turn)
    const conflict = sc.conflict && typeof sc.conflict === 'object' ? sc.conflict : {};
    const goalVal = cleanStr(conflict.goal || sc.sceneGoal);
    const obstacleVal = cleanStr(conflict.obstacle);
    const turnVal = cleanStr(conflict.turn);

    if (!goalVal) {
      pushIssue({
        sceneId,
        sceneNumber,
        field: 'conflict.goal',
        category: 'conflict',
        severity: 'error',
        message: `第 ${sceneNumber || idx + 1} 场（${sceneId}）缺少冲突目标（conflict.goal）`,
        suggestion: '补充本场主角想达成的具体目标。',
      });
    }
    if (!obstacleVal) {
      pushIssue({
        sceneId,
        sceneNumber,
        field: 'conflict.obstacle',
        category: 'conflict',
        severity: 'error',
        message: `第 ${sceneNumber || idx + 1} 场（${sceneId}）缺少冲突阻碍（conflict.obstacle）`,
        suggestion: '补充阻止目标达成的对手、困境或限制条件。',
      });
    }
    if (!turnVal) {
      pushIssue({
        sceneId,
        sceneNumber,
        field: 'conflict.turn',
        category: 'conflict',
        severity: 'error',
        message: `第 ${sceneNumber || idx + 1} 场（${sceneId}）缺少冲突转折（conflict.turn）`,
        suggestion: '补充局势变化、反转或情绪升级节点。',
      });
    }

    // Hook detection per scene
    const scHook = sc.hook;
    const hasScHook = Boolean(
      (typeof scHook === 'string' && cleanStr(scHook))
      || (scHook && typeof scHook === 'object' && (cleanStr(scHook.text || scHook.description || scHook.type) || scHook.present === true))
    );
    if (hasScHook) {
      hookFound = true;
      if (idx === lastIdx) hookAtEnding = true;
    }
    // Deep-reference checks: unambiguous violations always error;
    // missing new fields only error in strict mode (opts.deepGates / scriptData.deepGates).
    const strict = Boolean(opts.deepGates || scriptData?.deepGates);
    const dialogues = Array.isArray(sc.dialogues) ? sc.dialogues : [];
    const flow = Array.isArray(sc.flow) ? sc.flow : [];
    const actions = [
      ...(Array.isArray(sc.actions) ? sc.actions : []),
      ...flow.filter((f)=>f && (f.type==='action' || f.action)).map((f)=>f.action||f.text||''),
      ...(cleanStr(sc.action) ? [sc.action] : []),
    ].map(cleanStr).filter(Boolean);
    for (const a of actions) {
      if (/[「」『』“”]/.test(a)) pushIssue({sceneId,sceneNumber,field:'action',category:'action_prose',severity:'error',
        message:`第 ${sceneNumber||idx+1} 场动作描述混入引号台词`,suggestion:'台词移入 dialogues/flow 台词节拍，动作只写画面。'});
    }
    if (strict && dialogues.length>0 && actions.length===0) pushIssue({sceneId,sceneNumber,field:'actions',category:'has_action',severity:'error',
      message:`第 ${sceneNumber||idx+1} 场有对白但无动作节拍（广播剧风险）`,suggestion:'每场至少 1 个动作节拍。'});
    let consec=0;
    const lineEntries = dialogues.length?dialogues:flow.filter(f=>f&&(f.line||f.text&&f.speaker));
    for (const d of lineEntries) {
      const text=cleanStr(typeof d==='string'?d:(d.text||d.dialogue||d.line));
      const speaker=cleanStr(typeof d==='object'?d.speaker:'');
      const len=[...text.replace(/\s/g,'')].length;
      if (len>50) pushIssue({sceneId,sceneNumber,field:'dialogue',category:'line_length',severity:'error',
        message:`单句台词 ${len} 字超过 50 字硬上限`,suggestion:'拆成 ≤35 字短句。'});
      else if (len>35) pushIssue({sceneId,sceneNumber,field:'dialogue',category:'line_length',severity:'warning',
        message:`单句台词 ${len} 字超过 35 字建议上限`,suggestion:'一口气说不完，拆句。'});
      if (speaker && chars.length && !chars.includes(speaker) && !['VO','OS','旁白','画外音'].includes(speaker))
        pushIssue({sceneId,sceneNumber,field:'speaker',category:'speaker',severity:'error',
          message:`说话人「${speaker}」不在本场 characters 内且非 VO/OS/旁白`,suggestion:'登记出场或标注 VO。'});
      consec+=1;
      if (consec>4 && actions.length===0 && strict) { /* covered by has_action */ }
    }
    if (/^(白天| daytime)$/i.test(timeOfDay)) pushIssue({sceneId,sceneNumber,field:'timeOfDay',category:'scene_structure',severity:'warning',
      message:'时间标识过于笼统（白天）',suggestion:'写清晨/上午/黄昏/深夜等具体时段。'});
  });
  // hookBeat / cliff / duration budget (episode level)
  {
    const strict = Boolean(opts.deepGates || scriptData?.deepGates);
    const hookBeat = scriptData?.hookBeat ?? scenes[0]?.hookBeat;
    const beatPos = Array.isArray(hookBeat) ? Number(hookBeat[1] ?? hookBeat[0]) : Number(hookBeat);
    if (hookBeat !== undefined && Number.isFinite(beatPos) && beatPos > 3)
      pushIssue({field:'hookBeat',category:'hook',severity:'error',
        message:`冷开场钩子落在第 ${beatPos} 拍，超过前 3 拍窗口`,suggestion:'hookBeat 必须在全集前 3 拍内具象兑现。'});
    else if (strict && hookBeat === undefined)
      pushIssue({field:'hookBeat',category:'hook',severity:'error',message:'缺少 hookBeat 冷开场钩子位置',suggestion:'标注 hookBeat:[场,拍] 且拍≤3。'});
    const cliff = scriptData?.cliff ?? scenes[scenes.length-1]?.cliff;
    if (strict && !cleanStr(typeof cliff==='string'?cliff:cliff?.text))
      pushIssue({field:'cliff',category:'hook',severity:'error',message:'缺少集尾 cliff 悬念字段',suggestion:'hook 与 cliff 双字段分离填写。'});
    const explicitTarget = Number(opts.targetSeconds ?? scriptData?.targetSeconds);
    let est=0; let dialogueChars=0;
    for (const sc of scenes) {
      const ds=Array.isArray(sc?.dialogues)?sc.dialogues:[];
      for (const d of ds) { const n=[...cleanStr(typeof d==='string'?d:(d.text||d.dialogue||d.line)).replace(/\s/g,'')].length; dialogueChars+=n; est += n/4.5; }
      const acts=(Array.isArray(sc?.actions)?sc.actions.length:0)+(Array.isArray(sc?.flow)?sc.flow.filter(f=>f&&(f.type==='action'||f.action)).length:0);
      est += acts*2.5;
    }
    // targetSeconds required in production; undeclared -> derived, never skipped.
    // huobao: target = script chars / 500字/分钟 clamped 300-390s, and the
    // estimate uses the same口径 (script chars / 500 * 60).
    const scriptChars = Number(opts.scriptChars ?? scriptData?.scriptChars) > 0
      ? Number(opts.scriptChars ?? scriptData?.scriptChars)
      : (countScriptChars(scenes) || (typeof novelSource === 'string' ? countScriptChars(novelSource) : 0));
    const derived = deriveTargetSeconds({ dialogueChars, scriptMode, scriptChars, explicit: Number.isFinite(explicitTarget)&&explicitTarget>0?explicitTarget:null });
    if (isHuobao && scriptChars > 0) est = (scriptChars / 500) * 60;
    episodeTarget = derived; episodeEstimateSec = Math.round(est*10)/10;
    episodeTarget = { ...derived, scriptChars };
    if (isHuobao) {
      if (opts.production && est>0 && (est<HUOBAO_EPISODE_MIN_SEC || est>HUOBAO_EPISODE_MAX_SEC)) pushIssue({field:'targetSeconds',category:'episode_floor',severity:'error',
        message:`huobao 剧本估算时长 ${est.toFixed(1)}s 不在长集口径 ${HUOBAO_EPISODE_MIN_SEC}-${HUOBAO_EPISODE_MAX_SEC}s（目标 ${derived.targetSeconds}s，来源 ${derived.targetSource}，剧本 ${scriptChars} 字 ÷ 500字/分钟）`,
        suggestion:'一章一集按 300-390s 展开，不许整章压成短集。'});
    } else if (opts.production && est>0 && est<EPISODE_MIN_SEC) pushIssue({field:'targetSeconds',category:'episode_floor',severity:'error',
      message:`剧本估算时长 ${est.toFixed(1)}s 低于单集下限 ${EPISODE_MIN_SEC}s（目标 ${derived.targetSeconds}s，来源 ${derived.targetSource}）`,
      suggestion:'按对白量展开节拍到目标时长，不许整章压扁。'});
    if (opts.production || derived.targetSource==='explicit') {
      const targetSeconds = derived.targetSeconds;
      const dev=Math.abs(est-targetSeconds)/targetSeconds;
      if (dev>0.25) pushIssue({field:'targetSeconds',category:'duration_budget',severity:'error',
        message:`剧本估算时长 ${est.toFixed(1)}s 偏离目标 ${targetSeconds}s ${(dev*100).toFixed(1)}% >25%`,suggestion:'增删节拍对齐预算。'});
      else if (dev>0.15) pushIssue({field:'targetSeconds',category:'duration_budget',severity:'warning',
        message:`剧本估算时长 ${est.toFixed(1)}s 偏离目标 ${targetSeconds}s ${(dev*100).toFixed(1)}%`,suggestion:'建议对齐 ±15%。'});
    }
  }

  // 3. Episode / segment-level hook check (must exist AND be at ending scene)
  const topHook = scriptData?.hook;
  const hasTopHook = Boolean(
    (typeof topHook === 'string' && cleanStr(topHook))
    || (topHook && typeof topHook === 'object' && (cleanStr(topHook.text || topHook.description || topHook.type) || topHook.present === true))
  );
  if (hasTopHook) {
    hookFound = true;
    const hookSceneNum = topHook && typeof topHook === 'object' && topHook.sceneNumber != null ? Number(topHook.sceneNumber) : null;
    const lastSceneNum = scenes[lastIdx] ? Number(scenes[lastIdx].sceneNumber ?? scenes[lastIdx].number ?? lastIdx + 1) : null;
    if (hookSceneNum === null || hookSceneNum === lastSceneNum) {
      hookAtEnding = true;
    }
  }

  if (scenes.length > 0 && !hookFound) {
    const last = scenes[lastIdx];
    const lastSceneNum = Number(last?.sceneNumber ?? last?.number ?? lastIdx + 1);
    pushIssue({
      sceneId: cleanStr(last?.sceneId || last?.id) || `scene_${lastSceneNum}`,
      sceneNumber: lastSceneNum,
      field: 'hook',
      category: 'hook',
      severity: 'error',
      message: `结尾第 ${lastSceneNum} 场缺少悬念/反转钩子（hook），无法支撑短剧留存`,
      suggestion: '在结尾场显式标注 hook（如悬念提问、危机反转或未决线索）。',
    });
  } else if (scenes.length > 0 && hookFound && !hookAtEnding) {
    const last = scenes[lastIdx];
    const lastSceneNum = Number(last?.sceneNumber ?? last?.number ?? lastIdx + 1);
    pushIssue({
      sceneId: cleanStr(last?.sceneId || last?.id) || `scene_${lastSceneNum}`,
      sceneNumber: lastSceneNum,
      field: 'hook',
      category: 'hook',
      severity: 'warning',
      message: `检测到钩子（hook）但未位于结尾第 ${lastSceneNum} 场`,
      suggestion: '建议将主钩子放在集尾最后一场末尾，强化完播与追更动力。',
    });
  }

  // Narration quota: laoli OS/VO caps warn; huobao qualitative only.
  const narrationQuota = countNarrationQuota(scriptDialogues);
  if (!isHuobao && narrationQuota.laoliExceeded) {
    pushIssue({field:'narration',category:'narration_quota',severity:'warning',
      message:`laoli 旁白配额超限（OS ${narrationQuota.osCount}处/${narrationQuota.osChars}字，VO ${narrationQuota.voCount}处/${narrationQuota.voChars}字；上限 OS≤1处/≤25字、VO≤1处/≤12字）`,
      suggestion:'旁白改为对白/动作外化，或切 huobao 模式（旁白只定性减少、无硬门）。'});
  }

  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;
  const blocked = errorCount > 0;

  return {
    ok: !blocked,
    passed: errorCount === 0 && warningCount === 0,
    blocked,
    errorCount,
    warningCount,
    sceneCount: scenes.length,
    hookFound,
    hookAtEnding,
    scriptMode,
    scriptChars: episodeTarget?.scriptChars ?? null,
    narrationQuota,
    targetSeconds: episodeTarget?.targetSeconds ?? null,
    targetSource: episodeTarget?.targetSource ?? null,
    estimatedSeconds: episodeEstimateSec,
    dialogueDensity,
    summary: blocked
      ? `小说转剧本门禁阻断：${errorCount} 项严重缺失，${warningCount} 项告警`
      : warningCount > 0
        ? `小说转剧本门禁告警放行：0 项阻断，${warningCount} 项告警`
        : `小说转剧本门禁通过：${scenes.length} 场结构/冲突/钩子/对白全部达标`,
    issues,
  };
}
