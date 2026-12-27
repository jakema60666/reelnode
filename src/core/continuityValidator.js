/**
 * ReelNode - src/core/continuityValidator.js
 * Executable segment-to-segment continuity validator for storyboard & episode QC.
 *
 * Checks three continuity dimensions across adjacent shots / segments:
 *   1. character_state  — presence/exit, outfit, injury, emotion, held props
 *   2. scene_transition — location/time jumps without transition markers
 *   3. causality        — unsourced clue/prop/info references & dropped critical foreshadows
 *
 * Output issue schema:
 *   { id, fromShotId, toShotId, segmentIndex, category, severity: 'error'|'warning', message, evidence, suggestion }
 */

const TRANSITION_MARKERS_RE = /(?:transition|切场|转场|淡入|淡出|叠化|闪回|闪前|黑场|时间跳转|次日|第二天|片刻后|几分钟后|半小时后|与此同时|镜头切到|画面切到|来到|抵达|回到|走出|进入)/i;
const STATE_EXPLANATION_RES = {
  outfit: /(?:换装|换上|穿上|脱下|换衣|换了|披上)/i,
  injury: /(?:受伤|负伤|擦伤|包扎|治愈|痊愈|愈合|被打伤|划伤|跌伤)/i,
  emotion: /(?:情绪转|深呼吸|冷静下来|强装|瞬间变脸|脸色一沉|破涕为笑|怒火|叹气)/i,
  prop: /(?:递给|接过|捡起|收起|放回|放下|丢掉|夺过|掏出|取出|装进)/i,
  presence: /(?:离开|退场|离开房间|走了出去|返回|回到|重新入场|走进|闯入)/i,
};
const TIME_JUMP_RE = /(?:清晨|黎明|早晨|上午|中午|正午|下午|黄昏|傍晚|日落|白天|夜晚|夜间|夜里|深夜|凌晨|次日|翌日|day|night|dawn|dusk|morning|afternoon|evening)/i;

function cleanStr(v) {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

function toArray(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val.map((x) => (typeof x === 'string' ? x.trim() : x)).filter(Boolean);
  if (typeof val === 'string') return val.split(/[，,、；;/]+/).map((s) => s.trim()).filter(Boolean);
  return [];
}

function shotLabel(shot, idx) {
  return cleanStr(shot?.shotId || shot?.id || shot?.segmentId) || `S${idx + 1}`;
}

function combinedText(shot) {
  return [
    shot?.action,
    shot?.visual,
    shot?.dialogue,
    shot?.transition,
    shot?.stateChangeNote,
    shot?.note,
    shot?.description,
  ].map(cleanStr).filter(Boolean).join(' ');
}

function hasTransitionMarker(prev, curr) {
  if (curr?.transition && cleanStr(curr.transition) !== 'none') return true;
  if (prev?.transitionOut && cleanStr(prev.transitionOut) !== 'none') return true;
  if (curr?.hardCutAllowed === true || curr?.timeJumpAnnotated === true) return true;
  if (curr?.hasTransition === true || prev?.hasTransition === true) return true;
  const text = `${cleanStr(prev?.transition)} ${cleanStr(curr?.transition)} ${cleanStr(curr?.action)} ${cleanStr(curr?.visual)} ${cleanStr(curr?.note)}`;
  return TRANSITION_MARKERS_RE.test(text);
}

function hasStateExplanation(curr, kind = 'outfit') {
  if (curr?.stateChanged === true || curr?.explained === true) return true;
  if (cleanStr(curr?.stateChangeNote)) return true;
  const text = combinedText(curr);
  const re = STATE_EXPLANATION_RES[kind];
  return re ? re.test(text) : false;
}

function extractCharacterStates(shot) {
  const map = new Map();
  const states = shot?.characterStates;
  if (states && typeof states === 'object' && !Array.isArray(states)) {
    for (const [name, st] of Object.entries(states)) {
      if (!name || !st || typeof st !== 'object') continue;
      map.set(cleanStr(name), {
        name: cleanStr(name),
        present: st.present !== false,
        exited: st.exited === true || st.status === 'exited' || st.status === 'left',
        dead: st.dead === true || st.status === 'dead',
        outfit: cleanStr(st.outfit || st.costume),
        injury: cleanStr(st.injury || st.wound),
        emotion: cleanStr(st.emotion || st.mood),
        holding: toArray(st.holding || st.props || st.inventory),
        explained: st.explained === true || Boolean(cleanStr(st.changeReason || st.reason)),
        positionZone: cleanStr(st.positionZone || st.zone), screenSide: cleanStr(st.screenSide || st.side), facing: cleanStr(st.facing),
      });
    }
  } else if (Array.isArray(states)) {
    for (const st of states) {
      if (!st || typeof st !== 'object') continue;
      const name = cleanStr(st.name || st.characterId || st.id);
      if (!name) continue;
      map.set(name, {
        name,
        present: st.present !== false,
        exited: st.exited === true || st.status === 'exited' || st.status === 'left',
        dead: st.dead === true || st.status === 'dead',
        outfit: cleanStr(st.outfit || st.costume),
        injury: cleanStr(st.injury || st.wound),
        emotion: cleanStr(st.emotion || st.mood),
        holding: toArray(st.holding || st.props || st.inventory),
        explained: st.explained === true || Boolean(cleanStr(st.changeReason || st.reason)),
        positionZone: cleanStr(st.positionZone || st.zone), screenSide: cleanStr(st.screenSide || st.side), facing: cleanStr(st.facing),
      });
    }
  }
  return map;
}

function extractSceneMeta(shot) {
  const sceneId = cleanStr(shot?.sceneId || shot?.scene || shot?.sceneName);
  let location = cleanStr(shot?.location);
  let time = cleanStr(shot?.time || shot?.timeOfDay);
  if ((!location || !time) && sceneId.includes('·')) {
    const parts = sceneId.split('·').map((s) => s.trim());
    if (!location && parts[0]) location = parts[0];
    if (!time && parts[1]) time = parts[1];
  }
  if (!time && sceneId) {
    const tm = TIME_JUMP_RE.exec(sceneId);
    if (tm) time = tm[0];
  }
  return {
    sceneId: sceneId.replace(/^@+/, '').trim(),
    location: location.replace(/^@+/, '').trim(),
    time: time.trim(),
  };
}

/**
 * Validates continuity across an ordered list of shots / segments.
 *
 * @param {Array<object>} segments
 * @param {object} [opts]
 * @param {Array<string>} [opts.initialKnownFacts]  Clues/props already established before segment 0
 * @returns {{ ok: boolean, passed: boolean, blocked: boolean, errorCount: number, warningCount: number, summary: string, issues: Array<object>, byCategory: object }}
 */
export function validateSegmentContinuity(segments = [], opts = {}) {
  const list = Array.isArray(segments) ? segments : [];
  const issues = [];
  let issueSeq = 0;

  const pushIssue = ({ fromShotId, toShotId, segmentIndex, category, severity, message, evidence, suggestion }) => {
    issueSeq += 1;
    issues.push({
      id: `cont_${String(issueSeq).padStart(3, '0')}`,
      fromShotId: fromShotId || '',
      toShotId: toShotId || '',
      segmentIndex,
      category,
      severity: severity === 'error' ? 'error' : 'warning',
      message,
      evidence: evidence || {},
      suggestion: suggestion || '',
    });
  };

  // Track introduced causal facts/clues/props across episode
  const knownPool = new Set(toArray(opts.initialKnownFacts).map((x) => String(x).toLowerCase()));
  const registerIntroduced = (shot) => {
    const items = [
      ...toArray(shot?.clues),
      ...toArray(shot?.foreshadow),
      ...toArray(shot?.props),
      ...toArray(shot?.introduces),
      ...toArray(shot?.outcome),
      ...toArray(shot?.outcomes),
    ];
    for (const item of items) {
      knownPool.add(String(item).toLowerCase());
    }
    const charStates = extractCharacterStates(shot);
    for (const st of charStates.values()) {
      for (const h of st.holding) {
        knownPool.add(String(h).toLowerCase());
      }
    }
  };

  // Check shot 0 for any unsourced `requires` against initialKnownFacts
  if (list.length > 0) {
    const first = list[0];
    const firstId = shotLabel(first, 0);
    const firstReqs = toArray(first?.requires || first?.references || first?.consumes);
    for (const req of firstReqs) {
      const key = String(req).toLowerCase();
      if (!knownPool.has(key)) {
        pushIssue({
          fromShotId: '',
          toShotId: firstId,
          segmentIndex: 0,
          category: 'causality',
          severity: 'warning',
          message: `起始镜头 ${firstId} 引用了尚未建立来源的信息/物品「${req}」`,
          evidence: { reference: req, knownCount: knownPool.size },
          suggestion: `在开场镜头前补充「${req}」的来源交代，或通过 initialKnownFacts 标记为已知前情。`,
        });
      }
    }
    registerIntroduced(first);
  }

  for (let i = 1; i < list.length; i++) {
    const prev = list[i - 1];
    const curr = list[i];
    const fromShotId = shotLabel(prev, i - 1);
    const toShotId = shotLabel(curr, i);
    const segmentIndex = i;

    const prevScene = extractSceneMeta(prev);
    const currScene = extractSceneMeta(curr);
    const sameBlock = (prev?.blockId && curr?.blockId && prev.blockId === curr.blockId)
      || (prev?.segmentGroup && curr?.segmentGroup && prev.segmentGroup === curr.segmentGroup);
    const continuousContext = Boolean(
      sameBlock || curr?.continuous === true || prev?.continuous === true,
    );
    const transitioned = hasTransitionMarker(prev, curr);

    // ------------------------------------------------------------------
    // 1. scene_transition
    // ------------------------------------------------------------------
    const locChanged = Boolean(prevScene.location && currScene.location && prevScene.location !== currScene.location);
    const sceneIdChanged = Boolean(prevScene.sceneId && currScene.sceneId && prevScene.sceneId !== currScene.sceneId);
    const timeChanged = Boolean(prevScene.time && currScene.time && prevScene.time !== currScene.time);

    if ((locChanged || timeChanged || sceneIdChanged) && !transitioned) {
      const severity = continuousContext ? 'error' : 'warning';
      const changeDesc = [
        locChanged ? `地点 ${prevScene.location} → ${currScene.location}` : '',
        !locChanged && sceneIdChanged ? `场景 ${prevScene.sceneId} → ${currScene.sceneId}` : '',
        timeChanged ? `时间 ${prevScene.time} → ${currScene.time}` : '',
      ].filter(Boolean).join('；');

      pushIssue({
        fromShotId,
        toShotId,
        segmentIndex,
        category: 'scene_transition',
        severity,
        message: `${fromShotId} → ${toShotId} 存在无过渡硬切（${changeDesc}）`,
        evidence: { fromScene: prevScene, toScene: currScene, continuousContext, transitioned: false },
        suggestion: '补充 transition 过渡标记（如「切场」「转场」「淡出/淡入」「片刻后」），或拆分到不同段落块并标注时间跳转。',
      });
    }

    // ------------------------------------------------------------------
    // 2. character_state
    // ------------------------------------------------------------------
    const prevChars = extractCharacterStates(prev);
    const currChars = extractCharacterStates(curr);

    for (const [charName, pSt] of prevChars.entries()) {
      const cSt = currChars.get(charName);
      if (!cSt) continue;
      const explainedPresence = Boolean(cSt.explained || hasStateExplanation(curr, 'presence'));
      const explainedOutfit = Boolean(cSt.explained || hasStateExplanation(curr, 'outfit'));
      const explainedInjury = Boolean(cSt.explained || hasStateExplanation(curr, 'injury'));
      const explainedEmotion = Boolean(cSt.explained || hasStateExplanation(curr, 'emotion'));
      const explainedProp = Boolean(cSt.explained || hasStateExplanation(curr, 'prop'));

      // Dead or exited character reappears in same continuous scene without explanation
      if ((pSt.dead || pSt.exited) && cSt.present && !cSt.exited && !cSt.dead && !explainedPresence && !transitioned) {
        pushIssue({
          fromShotId,
          toShotId,
          segmentIndex,
          category: 'character_state',
          severity: 'error',
          message: `角色「${charName}」在 ${fromShotId} 已${pSt.dead ? '退场/死亡' : '离场'}，但在 ${toShotId} 无交代直接复现`,
          evidence: { character: charName, fromState: pSt, toState: cSt },
          suggestion: `补充「${charName}」重新入场的动作描写，或添加闪回/转场说明。`,
        });
      }

      // Outfit jump without explanation / transition
      if (pSt.outfit && cSt.outfit && pSt.outfit !== cSt.outfit && !explainedOutfit && !transitioned) {
        pushIssue({
          fromShotId,
          toShotId,
          segmentIndex,
          category: 'character_state',
          severity: 'error',
          message: `角色「${charName}」服装从「${pSt.outfit}」突变为「${cSt.outfit}」，缺少换装或转场交代`,
          evidence: { character: charName, fromOutfit: pSt.outfit, toOutfit: cSt.outfit },
          suggestion: '补充换装动作/时间跳转说明，或保持与上一镜一致的服装锚点。',
        });
      }

      // Injury state jump without explanation
      if (pSt.injury !== cSt.injury && (pSt.injury || cSt.injury) && !explainedInjury && !transitioned) {
        const severity = (!pSt.injury && cSt.injury) || (pSt.injury && !cSt.injury && continuousContext)
          ? 'error'
          : 'warning';
        pushIssue({
          fromShotId,
          toShotId,
          segmentIndex,
          category: 'character_state',
          severity,
          message: `角色「${charName}」伤势状态跳变（${pSt.injury || '无伤'} → ${cSt.injury || '无伤'}），缺少受创或处理交代`,
          evidence: { character: charName, fromInjury: pSt.injury || '无', toInjury: cSt.injury || '无' },
          suggestion: '明确写出受伤经过、包扎动作，或通过时间跳转说明恢复过程。',
        });
      }

      // Emotion abrupt jump without transition
      if (pSt.emotion && cSt.emotion && pSt.emotion !== cSt.emotion && !explainedEmotion && !transitioned) {
        pushIssue({
          fromShotId,
          toShotId,
          segmentIndex,
          category: 'character_state',
          severity: 'warning',
          message: `角色「${charName}」情绪从「${pSt.emotion}」跳变至「${cSt.emotion}」，缺少情绪过渡描写`,
          evidence: { character: charName, fromEmotion: pSt.emotion, toEmotion: cSt.emotion },
          suggestion: '增加微表情、停顿或台词触发点，使情绪转折自然连贯。',
        });
      }

      // Held props sudden loss/change without action cue
      const prevHoldKey = pSt.holding.join('|');
      const currHoldKey = cSt.holding.join('|');
      if (prevHoldKey !== currHoldKey && pSt.holding.length > 0 && !explainedProp && !transitioned) {
        const missing = pSt.holding.filter((h) => !cSt.holding.includes(h));
        if (missing.length > 0) {
          pushIssue({
            fromShotId,
            toShotId,
            segmentIndex,
            category: 'character_state',
            severity: 'warning',
            message: `角色「${charName}」在 ${toShotId} 突然丢失持有物「${missing.join('、')}」，无放下/递出交代`,
            evidence: { character: charName, fromHolding: pSt.holding, toHolding: cSt.holding, missing },
            suggestion: '在画面动作中交代物品去向（放下、收起、递给他人）或继续保留持有状态。',
          });
        }
      }
    }

    // blocking: position zone jump / screen-side flip without movement cue
    for (const [charName, pSt] of prevChars.entries()) {
      const cSt = currChars.get(charName); if (!cSt) continue;
      const moved = /(走|跑|移动|来到|退到|站到|转身)/.test(combinedText(curr)) || cSt.explained || transitioned;
      if (pSt.positionZone && cSt.positionZone && pSt.positionZone !== cSt.positionZone && !moved)
        pushIssue({fromShotId,toShotId,segmentIndex,category:'blocking',severity:'warning',
          message:`角色「${charName}」位置从「${pSt.positionZone}」跳到「${cSt.positionZone}」无位移交代`,
          evidence:{character:charName,from:pSt.positionZone,to:cSt.positionZone},suggestion:'补位移动作或保持站位。'});
      if (pSt.screenSide && cSt.screenSide && pSt.screenSide !== cSt.screenSide && pSt.screenSide!=='center' && cSt.screenSide!=='center' && !moved)
        pushIssue({fromShotId,toShotId,segmentIndex,category:'blocking',severity:'warning',
          message:`角色「${charName}」画面左右翻转（${pSt.screenSide}→${cSt.screenSide}）疑似越轴`,
          evidence:{character:charName,from:pSt.screenSide,to:cSt.screenSide},suggestion:'保持轴线同侧或补越轴交代。'});
    }
    // ------------------------------------------------------------------
    // 3. causality
    // ------------------------------------------------------------------
    const currRefs = toArray(curr?.requires || curr?.references || curr?.consumes);
    for (const ref of currRefs) {
      const key = String(ref).toLowerCase();
      if (!knownPool.has(key)) {
        pushIssue({
          fromShotId,
          toShotId,
          segmentIndex,
          category: 'causality',
          severity: 'error',
          message: `${toShotId} 无源引用了关键信息/道具「${ref}」，前序镜头从未交代其来源`,
          evidence: { reference: ref, introducedSoFar: Array.from(knownPool) },
          suggestion: `在 ${fromShotId} 或更早镜头通过 clues/props/foreshadow 交代「${ref}」，或改写当前镜头动作消除无源引用。`,
        });
      }
    }

    // Check critical open outcome/foreshadow from immediate previous shot
    const openThreads = toArray(prev?.openThreads || prev?.pendingOutcome || (prev?.mustFollowUp ? prev.outcome : []));
    if (openThreads.length > 0) {
      const currTextAndMeta = `${combinedText(curr)} ${[
        ...toArray(curr?.resolves),
        ...toArray(curr?.addresses),
        ...toArray(curr?.requires),
        ...toArray(curr?.references),
        ...toArray(curr?.clues),
        ...toArray(curr?.outcome),
        ...toArray(curr?.props),
      ].join(' ')}`.toLowerCase();

      for (const thread of openThreads) {
        if (!currTextAndMeta.includes(String(thread).toLowerCase())) {
          pushIssue({
            fromShotId,
            toShotId,
            segmentIndex,
            category: 'causality',
            severity: prev?.criticalFollowUp === true || continuousContext ? 'error' : 'warning',
            message: `${fromShotId} 抛出的关键结果/伏笔「${thread}」在紧邻镜头 ${toShotId} 未承接`,
            evidence: { unaddressedThread: thread, continuousContext },
            suggestion: `在 ${toShotId} 中回应或承接「${thread}」（可写入 action/dialogue 或 resolves/addresses）。`,
          });
        }
      }
    }

    registerIntroduced(curr);
  }

  const errorCount = issues.filter((x) => x.severity === 'error').length;
  const warningCount = issues.filter((x) => x.severity === 'warning').length;
  const byCategory = {
    character_state: issues.filter((x) => x.category === 'character_state'),
    scene_transition: issues.filter((x) => x.category === 'scene_transition'),
    causality: issues.filter((x) => x.category === 'causality'),
  };

  const summary = errorCount > 0
    ? `连贯性校验阻断：${errorCount} 项严重断裂，${warningCount} 项轻微告警`
    : warningCount > 0
      ? `连贯性校验告警放行：0 项严重断裂，${warningCount} 项轻微告警`
      : `连贯性校验通过：${list.length} 个镜头/段落衔接正常`;

  return {
    ok: errorCount === 0,
    passed: errorCount === 0 && warningCount === 0,
    blocked: errorCount > 0,
    errorCount,
    warningCount,
    segmentCount: list.length,
    summary,
    issues,
    byCategory,
  };
}
