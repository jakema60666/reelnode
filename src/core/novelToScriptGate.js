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
  const issues = [];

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

  if (dialogueDensity.blocked) {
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
  });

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
    dialogueDensity,
    summary: blocked
      ? `小说转剧本门禁阻断：${errorCount} 项严重缺失，${warningCount} 项告警`
      : warningCount > 0
        ? `小说转剧本门禁告警放行：0 项阻断，${warningCount} 项告警`
        : `小说转剧本门禁通过：${scenes.length} 场结构/冲突/钩子/对白全部达标`,
    issues,
  };
}
