/**
 * ReelNode - src/core/scriptToStoryboardGate.js
 * Executable validation & gating for Script -> Storyboard conversion (Gate B).
 *
 * Designed independently following ReelNode SSOT contracts:
 *   - `FLOW_CLIP_SEC = 8` from `./huobaoRules.js`
 *   - `evaluateDialogueDensity` from `./dialogueDensity.js`
 *   - Coexists with `image_prompt` locks & huobao dual-prompt rules.
 *
 * Enforces:
 *   1. 100% scene coverage (no dropped scenes)
 *   2. Strict scene/shot ordering & no cross-scene mixing within a shot
 *   3. All 5 required fields per shot: `shotSize`, `camera`, `action`, `dialogue`, `durationSec`
 *   4. Shot duration constraint: `0 < durationSec <= FLOW_CLIP_SEC (8s)`
 *   5. Dialogue fidelity against source script (via `dialogueDensity.js`)
 *
 * Issue schema:
 *   { sceneId, sceneNumber, shotId, shotNumber, category, severity: 'error'|'warning', message, suggestion }
 */

import { FLOW_CLIP_SEC, getSegmentCapSec, CUT_DURATION_MIN_SEC, CUT_DURATION_MAX_SEC, CUT_DURATION_HARD_MAX_SEC, estimateDialogueDuration, countDialogueUnits, deriveTargetSeconds, EPISODE_MIN_SEC, SEGMENT_PLAN_MIN_SEC, SEGMENT_PLAN_MAX_SEC, SEGMENT_SUBSHOT_MIN, SEGMENT_SUBSHOT_MAX } from './huobaoRules.js';

export { deriveTargetSeconds };

/**
 * Plan segments as blocks of 2-4 sub-shots totalling 8-15s (same scene).
 * Flow's 8s cap only splits a planned segment at dispatch time
 * (dispatchChunks), it never shrinks the plan.
 */
export function planSegments(shots = [], opts = {}) {
  const dispatchCapSec = Number(opts.dispatchCapSec) > 0 ? Number(opts.dispatchCapSec) : FLOW_CLIP_SEC;
  const segments = [];
  let cur = null;
  const flush = () => { if (cur && cur.shotIds.length) segments.push(cur); cur = null; };
  for (const sh of shots) {
    const dur = Number(sh?.durationSec ?? sh?.duration) || 0;
    const sceneId = cleanStr(sh?.sceneId || sh?.scene);
    const shotId = cleanStr(sh?.shotId || sh?.id);
    if (cur && (cur.sceneId !== sceneId
      || cur.shotIds.length >= SEGMENT_SUBSHOT_MAX
      || (cur.durationSec >= SEGMENT_PLAN_MIN_SEC && cur.shotIds.length >= SEGMENT_SUBSHOT_MIN)
      || cur.durationSec + dur > SEGMENT_PLAN_MAX_SEC)) flush();
    if (!cur) cur = { segmentId: `SEG${segments.length + 1}`, sceneId, shotIds: [], durationSec: 0 };
    cur.shotIds.push(shotId);
    cur.durationSec = Math.round((cur.durationSec + dur) * 10) / 10;
  }
  flush();
  for (const seg of segments) {
    seg.dispatchChunks = [];
    let chunk = { shotIds: [], durationSec: 0 };
    for (const id of seg.shotIds) {
      const sh = shots.find((s) => cleanStr(s?.shotId || s?.id) === id);
      const dur = Number(sh?.durationSec ?? sh?.duration) || 0;
      if (chunk.shotIds.length && chunk.durationSec + dur > dispatchCapSec) {
        seg.dispatchChunks.push(chunk); chunk = { shotIds: [], durationSec: 0 };
      }
      chunk.shotIds.push(id);
      chunk.durationSec = Math.round((chunk.durationSec + dur) * 10) / 10;
    }
    if (chunk.shotIds.length) seg.dispatchChunks.push(chunk);
  }
  return segments;
}
import { evaluateDialogueDensity, WARN_RETENTION, BLOCK_RETENTION } from './dialogueDensity.js';

export const VALID_SHOT_SIZES = Object.freeze([
  'ECU', 'XCU', 'CU', 'MCU', 'MS', 'MLS', 'LS', 'EWS', 'WS',
  '大特写', '极特写', '特写', '近景', '中近景', '中景', '中全景', '全景', '远景', '大远景',
]);

export const REQUIRED_SHOT_FIELDS = Object.freeze([
  'shotSize',
  'camera',
  'action',
  'dialogue',
  'durationSec',
]);

function cleanStr(v) {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

function collectSourceScriptDialogues(scriptScenes) {
  const entries = [];
  for (const sc of scriptScenes) {
    if (!sc || typeof sc !== 'object') continue;
    const scId = cleanStr(sc.sceneId || sc.id) || `scene_${sc.sceneNumber || '?'}`;
    if (Array.isArray(sc.dialogues) && sc.dialogues.length > 0) {
      for (const d of sc.dialogues) {
        if (typeof d === 'string') entries.push({ shotId: scId, dialogue: d });
        else if (d && typeof d === 'object') {
          entries.push({ shotId: scId, speaker: cleanStr(d.speaker), text: cleanStr(d.text || d.dialogue || d.line) });
        }
      }
    } else if (cleanStr(sc.dialogue)) {
      entries.push({ shotId: scId, speaker: cleanStr(sc.speaker), dialogue: cleanStr(sc.dialogue) });
    }
  }
  return entries;
}

/**
 * Validates Script -> Storyboard conversion output.
 *
 * @param {Array<object>|object} scriptInput  Array of scene objects or `{ scenes: [...] }`
 * @param {Array<object>|object} storyboardInput  Array of shot objects or `{ shots: [...] }`
 * @param {object} [opts]
 */
export function validateScriptToStoryboard(scriptInput = [], storyboardInput = [], opts = {}) {
  const targetEngine = opts.targetEngine || opts.engine || 'flow';
  const maxClipSec = Number.isFinite(Number(opts.maxClipSec)) ? Number(opts.maxClipSec) : getSegmentCapSec(targetEngine);
  const scenes = Array.isArray(scriptInput)
    ? scriptInput
    : (Array.isArray(scriptInput?.scenes) ? scriptInput.scenes : []);
  const shots = Array.isArray(storyboardInput)
    ? storyboardInput
    : (Array.isArray(storyboardInput?.shots) ? storyboardInput.shots : []);

  const issues = [];
  const pushIssue = ({ sceneId = '', sceneNumber = null, shotId = '', shotNumber = null, category = '', severity = 'error', message = '', suggestion = '' }) => {
    issues.push({
      sceneId,
      sceneNumber,
      shotId,
      shotNumber,
      category,
      severity: severity === 'warning' ? 'warning' : 'error',
      message,
      suggestion,
    });
  };

  if (scenes.length === 0) {
    pushIssue({
      category: 'scene_coverage',
      severity: 'warning',
      message: '未提供基准场次列表（scenes），无法校验场次覆盖率',
      suggestion: '传入来自剧本阶段的 scenes 数组以校验 100% 场次覆盖率。',
    });
  }

  if (shots.length === 0) {
    pushIssue({
      category: 'shot_fields',
      severity: 'error',
      message: '分镜输出为空，未生成任何镜头（shots）',
      suggestion: '按场次顺序逐场拆解生成至少 1 个完整五字段分镜。',
    });
  }

  // Build scene order index map
  const sceneOrderMap = new Map();
  const coveredScenes = new Set();
  scenes.forEach((sc, idx) => {
    const scNum = Number.isFinite(Number(sc?.sceneNumber ?? sc?.number))
      ? Number(sc.sceneNumber ?? sc.number)
      : idx + 1;
    const scId = cleanStr(sc?.sceneId || sc?.id) || `scene_${scNum}`;
    const info = { index: idx, sceneNumber: scNum, sceneId: scId,
      flashback: Boolean(sc?.flashback), revisitable: Boolean(sc?.revisitable || sc?.flashback) };
    sceneOrderMap.set(scId, info);
    sceneOrderMap.set(`num:${scNum}`, info);
  });

  let lastSceneOrder = -1;
  let lastSceneInfo = null;
  let lastShotNumber = 0;

  shots.forEach((sh, idx) => {
    if (!sh || typeof sh !== 'object') return;
    const shotId = cleanStr(sh.shotId || sh.id) || `shot_${idx + 1}`;
    const rawShotNum = sh.shotNumber ?? sh.number ?? sh.order ?? (idx + 1);
    const shotNumber = Number.isFinite(Number(rawShotNum)) && Number(rawShotNum) > 0 ? Number(rawShotNum) : idx + 1;
    const rawSceneId = cleanStr(sh.sceneId || sh.scene);
    const rawSceneNum = sh.sceneNumber != null && Number.isFinite(Number(sh.sceneNumber)) ? Number(sh.sceneNumber) : null;

    // 1. Cross-scene mixing guard
    if (Array.isArray(sh.sceneIds) && new Set(sh.sceneIds.filter(Boolean)).size > 1) {
      pushIssue({
        sceneId: rawSceneId,
        sceneNumber: rawSceneNum,
        shotId,
        shotNumber,
        category: 'cross_scene_mix',
        severity: 'error',
        message: `镜头 ${shotId}（#${shotNumber}）跨场混拆（绑定了多个场景：${sh.sceneIds.join(', ')}）`,
        suggestion: '单镜必须归属唯一场次，请按场次边界拆分为独立镜头。',
      });
    }

    // 2. Scene back-link & ordering check
    const scInfo = sceneOrderMap.get(rawSceneId) || (rawSceneNum !== null ? sceneOrderMap.get(`num:${rawSceneNum}`) : null);
    if (!rawSceneId && rawSceneNum === null) {
      pushIssue({
        sceneId: '',
        sceneNumber: null,
        shotId,
        shotNumber,
        category: 'scene_order',
        severity: 'error',
        message: `镜头 ${shotId}（#${shotNumber}）未回链所属场次（缺少 sceneId / sceneNumber）`,
        suggestion: '为每镜显式绑定 sceneId 与 sceneNumber。',
      });
    } else if (scenes.length > 0 && !scInfo) {
      pushIssue({
        sceneId: rawSceneId,
        sceneNumber: rawSceneNum,
        shotId,
        shotNumber,
        category: 'scene_order',
        severity: 'error',
        message: `镜头 ${shotId}（#${shotNumber}）引用了不存在的场次（${rawSceneId || `sceneNumber=${rawSceneNum}`}）`,
        suggestion: '核对镜头回链的 sceneId / sceneNumber 是否与源剧本一致。',
      });
    } else if (scInfo) {
      coveredScenes.add(scInfo.sceneId);
      // Flashback structure legitimately returns to the main scene;
      // scenes flagged flashback/revisitable may be re-entered.
      const revisitAllowed = scInfo.revisitable || lastSceneInfo?.flashback;
      if (scInfo.index < lastSceneOrder && !revisitAllowed) {
        pushIssue({
          sceneId: scInfo.sceneId,
          sceneNumber: scInfo.sceneNumber,
          shotId,
          shotNumber,
          category: 'scene_order',
          severity: 'error',
          message: `镜头 ${shotId}（#${shotNumber}）场序倒置（回到第 ${scInfo.sceneNumber} 场，前镜已进入更后场次）`,
          suggestion: '保持分镜按剧本场次顺序；闪回/回主场景结构请给场次标 flashback/revisitable。',
        });
      } else {
        lastSceneOrder = scInfo.index;
        lastSceneInfo = scInfo;
      }
    }

    // Shot sequence monotonic check
    if (shotNumber < lastShotNumber) {
      pushIssue({
        sceneId: scInfo?.sceneId || rawSceneId,
        sceneNumber: scInfo?.sceneNumber ?? rawSceneNum,
        shotId,
        shotNumber,
        category: 'shot_order',
        severity: 'error',
        message: `镜号错序：${shotId} 的镜号 #${shotNumber} 小于前一镜 #${lastShotNumber}`,
        suggestion: '按拍摄与剪辑顺序重新编号 shotNumber（严格递增）。',
      });
    }
    lastShotNumber = shotNumber;

    // 3. Five required fields check
    const shotSize = cleanStr(sh.shotSize || sh.size);
    if (!shotSize || !VALID_SHOT_SIZES.includes(shotSize)) {
      pushIssue({
        sceneId: scInfo?.sceneId || rawSceneId,
        sceneNumber: scInfo?.sceneNumber ?? rawSceneNum,
        shotId,
        shotNumber,
        category: 'shot_fields',
        severity: 'error',
        message: `镜头 ${shotId}（#${shotNumber}）缺少或非法景别字段 shotSize（当前值："${shotSize}"）`,
        suggestion: '填写标准景别（特写/近景/中景/全景/远景 或 ECU/CU/MCU/MS/MLS/LS/EWS）。',
      });
    }

    const camera = cleanStr(sh.camera || sh.move);
    if (!camera) {
      pushIssue({
        sceneId: scInfo?.sceneId || rawSceneId,
        sceneNumber: scInfo?.sceneNumber ?? rawSceneNum,
        shotId,
        shotNumber,
        category: 'shot_fields',
        severity: 'error',
        message: `镜头 ${shotId}（#${shotNumber}）缺少机位/运镜字段 camera`,
        suggestion: '填写机位角度与运动（如「平视固定」「低角度推镜」「跟拍」）。',
      });
    }

    const action = cleanStr(sh.action || sh.visual);
    if (!action) {
      pushIssue({
        sceneId: scInfo?.sceneId || rawSceneId,
        sceneNumber: scInfo?.sceneNumber ?? rawSceneNum,
        shotId,
        shotNumber,
        category: 'shot_fields',
        severity: 'error',
        message: `镜头 ${shotId}（#${shotNumber}）缺少动作描写字段 action`,
        suggestion: '补充可执行画面动作描写，避免空镜头。',
      });
    }

    const hasDialogueField = Object.prototype.hasOwnProperty.call(sh, 'dialogue')
      || Object.prototype.hasOwnProperty.call(sh, 'dialogues')
      || sh.silent === true;
    if (!hasDialogueField) {
      pushIssue({
        sceneId: scInfo?.sceneId || rawSceneId,
        sceneNumber: scInfo?.sceneNumber ?? rawSceneNum,
        shotId,
        shotNumber,
        category: 'shot_fields',
        severity: 'error',
        message: `镜头 ${shotId}（#${shotNumber}）缺少 dialogue 字段（无对白镜需显式置空串 "" 或 silent: true）`,
        suggestion: '显式写入 dialogue 字段（有台词填原文，无台词填 "" 并可标 silent: true）。',
      });
    }

    // 4. Flow 8s duration constraint
    const rawDur = sh.durationSec ?? sh.duration;
    const dur = Number(rawDur);
    if (rawDur === undefined || rawDur === null || rawDur === '' || !Number.isFinite(dur) || dur <= 0) {
      pushIssue({
        sceneId: scInfo?.sceneId || rawSceneId,
        sceneNumber: scInfo?.sceneNumber ?? rawSceneNum,
        shotId,
        shotNumber,
        category: 'duration_constraint',
        severity: 'error',
        message: `镜头 ${shotId}（#${shotNumber}）时长 durationSec 非法（当前值：${String(rawDur)}）`,
        suggestion: `填写大于 0 且不超过 Flow 上限 ${maxClipSec}s 的数值。`,
      });
    } else if (dur > maxClipSec + 1e-6) {
      pushIssue({
        sceneId: scInfo?.sceneId || rawSceneId,
        sceneNumber: scInfo?.sceneNumber ?? rawSceneNum,
        shotId,
        shotNumber,
        category: 'duration_constraint',
        severity: 'error',
        message: `镜头 ${shotId}（#${shotNumber}）时长 ${dur}s 超过 Flow 单段上限 ${maxClipSec}s`,
        suggestion: `使用 flowDurationPlanner 自动拆分为多个 ≤ ${maxClipSec}s 的连续子段（不得删减对白）。`,
      });
    }
    if (Number.isFinite(dur) && dur > 0) {
      // cut-layer advisory (2-5s) only for shots declared as cuts or <= hard cut max
      if ((sh.layer === 'cut' || sh.cut === true) && (dur < CUT_DURATION_MIN_SEC || dur > CUT_DURATION_MAX_SEC)) {
        pushIssue({sceneId:scInfo?.sceneId||rawSceneId,sceneNumber:scInfo?.sceneNumber??rawSceneNum,shotId,shotNumber,
          category:'cut_duration',severity:dur>CUT_DURATION_HARD_MAX_SEC?'error':'warning',
          message:`切镜 ${shotId} 时长 ${dur}s 偏离 cut 建议 ${CUT_DURATION_MIN_SEC}-${CUT_DURATION_MAX_SEC}s`,
          suggestion:'cut 围着 3s 打，爆点可放宽至 6s。'});
      }
      // dialogue capacity: can the line be spoken inside durationSec?
      const dlgText = cleanStr(sh.dialogue);
      const units = countDialogueUnits(dlgText);
      if (units.effectiveChars > 0) {
        const est = estimateDialogueDuration(dlgText, { actionBufferSec: 0.5 });
        if (dur < units.effectiveChars / 4.5 + 0.5) {
          pushIssue({sceneId:scInfo?.sceneId||rawSceneId,sceneNumber:scInfo?.sceneNumber??rawSceneNum,shotId,shotNumber,
            category:'dialogue_capacity',severity:'error',
            message:`镜头 ${shotId} 台词 ${units.effectiveChars} 字塞不进 ${dur}s（需 ≥${(units.effectiveChars/4.5+0.5).toFixed(1)}s，语速上限 4.5 字/秒）`,
            suggestion:'拆镜或延长时长，禁止超速塞词。'});
        } else if (dur < units.effectiveChars / 4.0 + 1.0) {
          pushIssue({sceneId:scInfo?.sceneId||rawSceneId,sceneNumber:scInfo?.sceneNumber??rawSceneNum,shotId,shotNumber,
            category:'dialogue_capacity',severity:'warning',
            message:`镜头 ${shotId} 台词留白不足（${dur}s / ${units.effectiveChars} 字）`,
            suggestion:'预留 1-2s 表演余量。'});
        }
      }
      // crowd gate
      const onScreen = Array.isArray(sh.characters) ? sh.characters.filter(Boolean) : [];
      if (onScreen.length > 3 && !cleanStr(sh.crowdPlan || sh.note)) {
        pushIssue({sceneId:scInfo?.sceneId||rawSceneId,sceneNumber:scInfo?.sceneNumber??rawSceneNum,shotId,shotNumber,
          category:'crowd',severity:onScreen.length>5?'error':'warning',
          message:`镜头 ${shotId} 同框 ${onScreen.length} 人超过 3 人且无调度说明`,
          suggestion:'拆镜或在 crowdPlan 写明调度方案，防串脸双胞胎。'});
      }
      // characters subset of scene
      const sceneObj = scenes.find((sc)=>cleanStr(sc?.sceneId||sc?.id)===(scInfo?.sceneId||rawSceneId));
      if (sceneObj && Array.isArray(sceneObj.characters) && onScreen.length) {
        const allowed = new Set(sceneObj.characters.map(cleanStr));
        const outsiders = onScreen.map(cleanStr).filter((c)=>c && !allowed.has(c));
        if (outsiders.length) pushIssue({sceneId:scInfo?.sceneId||rawSceneId,sceneNumber:scInfo?.sceneNumber??rawSceneNum,shotId,shotNumber,
          category:'refs_subset',severity:'error',
          message:`镜头 ${shotId} 出现未登记于本场的人物：${outsiders.join('、')}`,
          suggestion:'先在剧本场次 characters 登记，或移出本镜。'});
      }
      // multi-camera-move warning
      const moves = ['推','拉','摇','移','跟','升','降','环绕'].filter((m)=>camera.includes(m));
      if (moves.length > 2) pushIssue({sceneId:scInfo?.sceneId||rawSceneId,sceneNumber:scInfo?.sceneNumber??rawSceneNum,shotId,shotNumber,
        category:'camera_move',severity:'warning',
        message:`镜头 ${shotId} 运镜叠加过多（${moves.join('/')}）`,suggestion:'单镜只保留 1 个主运镜。'});
    }
  });

  // beats exact coverage (only when shots declare beats:[start,end])
  if (shots.some((sh)=>Array.isArray(sh?.beats))) {
    let cursor = null;
    for (const sh of shots) {
      if (!Array.isArray(sh?.beats) || sh.beats.length < 2) continue;
      const [a,b] = sh.beats.map(Number);
      if (cursor !== null && a !== cursor + 1) {
        pushIssue({category:'beats_coverage',severity:'error',
          message:`节拍认领不连续：期望从 ${cursor+1} 开始，实际 ${a}（空洞/重叠）`,
          suggestion:'每拍恰好认领一次、按顺序连续。'});
      }
      cursor = b;
    }
  }
  // episode total duration: targetSeconds is required in production;
  // when undeclared it is derived from dialogue volume (never skipped).
  const explicitTarget = Number(opts.targetSeconds ?? scriptInput?.targetSeconds ?? storyboardInput?.targetSeconds);
  const dialogueChars = shots.reduce((sum, sh) => sum + countDialogueUnits(cleanStr(sh?.dialogue)).effectiveChars, 0);
  const { targetSeconds, targetSource } = deriveTargetSeconds({
    dialogueChars, shotCount: shots.length,
    explicit: Number.isFinite(explicitTarget) && explicitTarget > 0 ? explicitTarget : null,
  });
  const totalDurationSec = shots.reduce((sum,sh)=>sum+(Number(sh?.durationSec??sh?.duration)||0),0);
  const production = Boolean(opts.production);
  if (production && totalDurationSec > 0 && totalDurationSec < EPISODE_MIN_SEC) {
    pushIssue({category:'episode_floor',severity:'error',
      message:`整集总时长 ${totalDurationSec}s 低于单集下限 ${EPISODE_MIN_SEC}s（目标 ${targetSeconds}s，来源 ${targetSource}）`,
      suggestion:'按对白量展开镜数/段数到目标时长，不许先定段数压镜。'});
  }
  if ((production || targetSource === 'explicit') && totalDurationSec > 0) {
    const dev = Math.abs(totalDurationSec-targetSeconds)/targetSeconds;
    if (dev > 0.25) pushIssue({category:'episode_duration',severity:'error',
      message:`整集分镜总时长 ${totalDurationSec}s 偏离目标 ${targetSeconds}s ${(dev*100).toFixed(1)}% >25%`,
      suggestion:'增删段落对齐剧本目标时长。'});
    else if (dev > 0.15) pushIssue({category:'episode_duration',severity:'warning',
      message:`整集分镜总时长 ${totalDurationSec}s 偏离目标 ${targetSeconds}s ${(dev*100).toFixed(1)}%`,
      suggestion:'建议对齐 ±15% 内。'});
  }
  // metronome: all shots (near-)equal length is banned (laoli C1b)
  const durations = shots.map((sh)=>Number(sh?.durationSec??sh?.duration)||0).filter((d)=>d>0);
  if (durations.length >= 8) {
    const mean = durations.reduce((a,b)=>a+b,0)/durations.length;
    const sd = Math.sqrt(durations.reduce((a,b)=>a+(b-mean)**2,0)/durations.length);
    const cv = mean > 0 ? sd/mean : 0;
    if (cv < 0.03) pushIssue({category:'metronome',severity:'error',
      message:`等长节拍器：${durations.length} 镜时长几乎全等（均值 ${mean.toFixed(1)}s，变异系数 ${(cv*100).toFixed(1)}%）`,
      suggestion:'子镜时长由对白容量反推，主镜/反应镜/定格镜拉开档差。'});
    else if (cv < 0.08) pushIssue({category:'metronome',severity:'warning',
      message:`镜长过于均匀（变异系数 ${(cv*100).toFixed(1)}%）`,
      suggestion:'拉开主镜与反应镜时长档差。'});
  }
  // declared segments must be blocks of 2-4 sub-shots, 8-15s planned
  const declaredSegments = Array.isArray(storyboardInput?.segments) ? storyboardInput.segments : null;
  const plannedSegments = planSegments(shots, { dispatchCapSec: maxClipSec });
  if (declaredSegments) {
    const durById = new Map(shots.map((sh)=>[cleanStr(sh?.shotId||sh?.id), Number(sh?.durationSec??sh?.duration)||0]));
    declaredSegments.forEach((seg, i) => {
      const ids = Array.isArray(seg?.shotIds) ? seg.shotIds.map(cleanStr) : [];
      const segDur = ids.reduce((a,id)=>a+(durById.get(id)||0),0);
      const unknown = ids.filter((id)=>!durById.has(id));
      if (unknown.length) pushIssue({category:'segment_plan',severity:'error',
        message:`段 ${seg?.segmentId||i+1} 引用不存在的子镜：${unknown.join('、')}`,
        suggestion:'段 shotIds 必须与分镜表一致。'});
      if (ids.length < SEGMENT_SUBSHOT_MIN || ids.length > SEGMENT_SUBSHOT_MAX) pushIssue({category:'segment_plan',severity:'error',
        message:`段 ${seg?.segmentId||i+1} 装 ${ids.length} 个子镜，要求 ${SEGMENT_SUBSHOT_MIN}-${SEGMENT_SUBSHOT_MAX} 个`,
        suggestion:'段装子镜头重新分组。'});
      if (segDur > SEGMENT_PLAN_MAX_SEC) pushIssue({category:'segment_plan',severity:'error',
        message:`段 ${seg?.segmentId||i+1} 规划时长 ${segDur.toFixed(1)}s 超过 ${SEGMENT_PLAN_MAX_SEC}s`,
        suggestion:'拆段，Flow 8s 只是派发约束不是规划值。'});
      else if (segDur > 0 && segDur < SEGMENT_PLAN_MIN_SEC && i < declaredSegments.length - 1) pushIssue({category:'segment_plan',severity:'warning',
        message:`段 ${seg?.segmentId||i+1} 规划时长 ${segDur.toFixed(1)}s 低于 ${SEGMENT_PLAN_MIN_SEC}s`,
        suggestion:'与相邻子镜合并成 8-15s 段。'});
    });
  }

  // 5. 100% scene coverage check
  const missingScenes = [];
  scenes.forEach((sc, idx) => {
    const scNum = Number.isFinite(Number(sc?.sceneNumber ?? sc?.number)) ? Number(sc.sceneNumber ?? sc.number) : idx + 1;
    const scId = cleanStr(sc?.sceneId || sc?.id) || `scene_${scNum}`;
    if (!coveredScenes.has(scId)) {
      missingScenes.push({ sceneId: scId, sceneNumber: scNum });
      pushIssue({
        sceneId: scId,
        sceneNumber: scNum,
        shotId: '',
        shotNumber: null,
        category: 'scene_coverage',
        severity: 'error',
        message: `漏场阻断：第 ${scNum} 场（${scId}）未拆解出任何分镜（要求场次覆盖率 100%）`,
        suggestion: `请补充第 ${scNum} 场（${scId}）的分镜列表，确保场次覆盖率达到 100%。`,
      });
    }
  });

  const sceneCoverage = scenes.length > 0 ? Math.round((coveredScenes.size / scenes.length) * 1000) / 1000 : 1;

  // 6. Dialogue fidelity check — directly REUSE dialogueDensity.js SSOT
  const scriptDialogues = opts.scriptSource || collectSourceScriptDialogues(scenes);
  const dialogueDensity = evaluateDialogueDensity(scriptDialogues, shots, {
    warnRetention: opts.warnRetention ?? WARN_RETENTION,
    blockRetention: opts.blockRetention ?? BLOCK_RETENTION,
    explicitlyTrimmed: Boolean(opts.explicitlyTrimmed || opts.confirmedTrim),
    confirmedTrim: Boolean(opts.confirmedTrim || opts.explicitlyTrimmed),
    trimReason: cleanStr(opts.trimReason),
  });

  if (dialogueDensity.blocked) {
    pushIssue({
      sceneId: 'ALL_SCENES',
      sceneNumber: null,
      shotId: dialogueDensity.affectedShots[0]?.shotId || '',
      shotNumber: null,
      category: 'dialogue_fidelity',
      severity: 'error',
      message: dialogueDensity.issues[0]?.message || '分镜对白相对剧本原文严重缺失或错位',
      suggestion: '补齐丢失台词并确认每镜 dialogue 与源场次一致。',
    });
  } else if (dialogueDensity.status === 'warn') {
    pushIssue({
      sceneId: 'ALL_SCENES',
      sceneNumber: null,
      shotId: dialogueDensity.affectedShots[0]?.shotId || '',
      shotNumber: null,
      category: 'dialogue_fidelity',
      severity: 'warning',
      message: dialogueDensity.issues[0]?.message || '分镜对白保留率低于 90% 告警线',
      suggestion: '核对拆分/合并过程是否发生轻微对白缩水。',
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
    coveredSceneCount: coveredScenes.size,
    sceneCoverage,
    missingScenes,
    shotCount: shots.length,
    maxClipSec, targetEngine, totalDurationSec, targetSeconds, targetSource, dialogueChars,
    segments: plannedSegments,
    dialogueDensity,
    summary: blocked
      ? `剧本转分镜门禁阻断：${errorCount} 项严重错误（覆盖率 ${(sceneCoverage * 100).toFixed(0)}%）`
      : warningCount > 0
        ? `剧本转分镜门禁告警放行：0 项阻断，${warningCount} 项告警（覆盖率 ${(sceneCoverage * 100).toFixed(0)}%）`
        : `剧本转分镜门禁通过：覆盖率 100%，${shots.length} 镜五字段齐全且全部 ≤ ${maxClipSec}s`,
    issues,
  };
}
