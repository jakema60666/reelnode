/**
 * ReelNode - src/core/scriptToStoryboardGate.js
 * Executable validation & gating for Script -> Storyboard conversion (Gate B).
 *
 * Designed independently following ReelNode SSOT contracts:
 *   - `FLOW_CLIP_SEC = 8` from `./segmentRules.js`
 *   - `evaluateDialogueDensity` from `./dialogueDensity.js`
 *   - Coexists with `image_prompt` locks & long dual-prompt rules.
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

import { FLOW_CLIP_SEC, getSegmentCapSec, CUT_DURATION_MIN_SEC, CUT_DURATION_MAX_SEC, CUT_DURATION_HARD_MAX_SEC, estimateDialogueDuration, countDialogueUnits, deriveTargetSeconds, EPISODE_MIN_SEC, SEGMENT_PLAN_MIN_SEC, SEGMENT_PLAN_MAX_SEC, SEGMENT_SUBSHOT_MIN, SEGMENT_SUBSHOT_MAX, normalizeScriptMode, resolveScriptMode, LONG_EPISODE_MIN_SEC, LONG_EPISODE_MAX_SEC, LONG_SEGMENT_AVG_SEC, LONG_SEGMENT_COUNT_TOLERANCE, LONG_SUBSHOT_MIN_SEC, LONG_SUBSHOT_MAX_SEC } from './segmentRules.js';
import { countScriptChars, countNarrationQuota, validateAtMentionBindings, compileLongVideoPrompt } from './scriptMode.js';
import { validateBlocking } from './blockingStage.js';
import { validateStoryboardDetails } from './storyboardDetailGate.js';

export { validateBlocking, compileBlockingDeclaration, buildTopDownBlockingSvg, blockingMapReference, deriveHandoverCards, findAxisCrossings, mirrorAcrossAxis, stageSceneToBlockingTable, blockingTableToStageScene } from './blockingStage.js';
export { validateStoryboardDetails, FOCAL_RANGES, TRANSITIONS } from './storyboardDetailGate.js';

export { deriveTargetSeconds, normalizeScriptMode, resolveScriptMode, compileLongVideoPrompt };

/**
 * Plan segments as blocks of 2-4 sub-shots totalling 8-15s (same scene).
 * Flow's 8s cap only splits a planned segment at dispatch time
 * (dispatchChunks), it never shrinks the plan.
 */
export function planSegments(shots = [], opts = {}) {
  // Both modes plan 8-15s segments of 2-4 sub-shots; long sub-shots
  // are additionally 2-6s (validated in validateScriptToStoryboard).
  const scriptMode = resolveScriptMode(opts.projectScriptMode ?? opts.scriptMode, opts.segmentScriptMode);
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
    if (!cur) cur = { segmentId: `SEG${segments.length + 1}`, sceneId, shotIds: [], durationSec: 0, scriptMode };
    cur.shotIds.push(shotId);
    cur.durationSec = Math.round((cur.durationSec + dur) * 10) / 10;
  }
  flush();
  for (const seg of segments) {
    seg.exitFrame = deriveExitFrame(seg.shotIds.map((id)=>shots.find((x)=>cleanStr(x?.shotId||x?.id)===id)).filter(Boolean), seg);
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
  segments.forEach((seg, i) => { seg.entryFrame = i === 0 ? null : segments[i - 1].exitFrame; });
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

/**
 * Field-layer P0 (deep-referenced from manju-field sd-storyboard-engine:
 * 镜头行7 + 正文9槽位 — 状态{进镜姿态持物}→{出镜} / 光影 / 台词 / 重音 /
 * 人声 / 音效, 无内容显式写「无/—」不得删行; 出口帧六项).
 * Production shots must carry these; missing = error (never silently
 * degrade to "model picks its own light/sound/state").
 */
export const REQUIRED_FIELD_LAYER_FIELDS = Object.freeze([
  'stateIn', 'stateOut', 'gaze', 'lighting', 'sound', 'dialogueStress',
]);
export const EXIT_FRAME_FIELDS = Object.freeze([
  'characters', 'handPosition', 'props', 'lighting', 'axis', 'unfinishedAction',
]);
const EXPLICIT_EMPTY = new Set(['', '无', '—', '-', 'none', 'None']);
const VISIBLE_VERBS = ['走','跑','站','坐','起身','转身','抬','放下','拿起','攥','握','推','拉','伸手','挡','拨','抱','掀','按','指','点头','摇头','回头','低头','抬眼','看','盯','扫','瞥','笑','抿','皱','颤','停','僵','松开','收回','凑','翘','嗑','照','转','背','抓','压','拂','拍','扬','落','停住','不动','沉默'];
const EXPRESSION_GAZE_TERMS = ['眼','目光','视线','直视','盯','扫','瞥','看向','望','表情','笑','抿','皱眉','眼圈','脸色','僵','发亮','失焦','眼皮','下颌','嘴角','眉'];
export function normalizeSoundField(sound) {
  if (typeof sound === 'string') return { sfx: sound.trim(), voice: '' };
  if (sound && typeof sound === 'object') {
    return {
      sfx: cleanStr(sound.sfx ?? sound.soundEffect ?? sound.音效),
      voice: cleanStr(sound.voice ?? sound.vocal ?? sound.人声),
    };
  }
  return null;
}
export function deriveExitFrame(shotsInSegment = [], segment = {}) {
  const last = shotsInSegment[shotsInSegment.length - 1] || {};
  const declared = (segment && typeof segment.exitFrame === 'object' && segment.exitFrame) || {};
  return {
    characters: cleanStr(declared.characters) || (Array.isArray(last.characters) ? last.characters.join('、') : ''),
    handPosition: cleanStr(declared.handPosition) || cleanStr(last.stateOut),
    props: cleanStr(declared.props) || (Array.isArray(last.props) ? last.props.map((x)=>cleanStr(x?.name||x)).filter(Boolean).join('、') : '') || '无',
    lighting: cleanStr(declared.lighting) || cleanStr(last.lighting) || cleanStr(segment?.lighting),
    axis: cleanStr(declared.axis) || cleanStr(last.axis) || cleanStr(last.camera),
    unfinishedAction: cleanStr(declared.unfinishedAction) || cleanStr(last.unfinishedAction) || '无',
  };
}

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

  const production = Boolean(opts.production);
  // Dual script modes: episode/project scriptMode (default field);
  // a declared segment's scriptMode overrides the project setting for
  // that segment's checks. Unknown values fall back to field.
  const scriptMode = resolveScriptMode(
    opts.projectScriptMode ?? scriptInput?.projectScriptMode ?? storyboardInput?.projectScriptMode,
    opts.scriptMode ?? storyboardInput?.scriptMode ?? scriptInput?.scriptMode,
  );
  const isLong = scriptMode === 'long';
  const declaredSegmentsEarly = Array.isArray(storyboardInput?.segments) ? storyboardInput.segments : [];
  const segmentModeByShotId = new Map();
  for (const seg of declaredSegmentsEarly) {
    const segMode = resolveScriptMode(scriptMode, seg?.scriptMode);
    for (const id of (seg?.shotIds || [])) segmentModeByShotId.set(cleanStr(id), segMode);
  }
  const shotMode = (sh) => resolveScriptMode(
    segmentModeByShotId.get(cleanStr(sh?.shotId || sh?.id)) ?? scriptMode,
    sh?.scriptMode,
  );
  const segmentLightingByShot = new Map();
  for (const seg of declaredSegmentsEarly) {
    if (cleanStr(seg?.lighting)) for (const id of (seg.shotIds || [])) segmentLightingByShot.set(cleanStr(id), cleanStr(seg.lighting));
  }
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
    } else if (shotMode(sh) === 'long' && (dur < LONG_SUBSHOT_MIN_SEC || dur > LONG_SUBSHOT_MAX_SEC)) {
      pushIssue({
        sceneId: scInfo?.sceneId || rawSceneId,
        sceneNumber: scInfo?.sceneNumber ?? rawSceneNum,
        shotId,
        shotNumber,
        category: 'long_subshot_duration',
        severity: production ? 'error' : 'warning',
        message: `长集子镜头 ${shotId}（#${shotNumber}）时长 ${dur}s 不在 ${LONG_SUBSHOT_MIN_SEC}-${LONG_SUBSHOT_MAX_SEC}s（段 8-15s 装 2-4 子镜头）`,
        suggestion: '子镜头聚焦一个画面单元（动作/反应/特写），拆分或合并到 2-6s。',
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
      // field-layer P0 (16-slot fields): production-only hard gate
      if (production) {
        const fl = (field, message, suggestion) => pushIssue({
          sceneId: scInfo?.sceneId || rawSceneId, sceneNumber: scInfo?.sceneNumber ?? rawSceneNum,
          shotId, shotNumber, category: 'field_layer', severity: 'error', message, suggestion,
        });
        for (const f of ['stateIn', 'stateOut', 'gaze']) {
          if (!Object.prototype.hasOwnProperty.call(sh, f) || !cleanStr(sh[f])) {
            fl(f, `镜头 ${shotId} 缺字段层必填 ${f}（进/出镜姿态持物、视线落点）`,
              '按状态栏写显：stateIn/stateOut 写姿态与持物，gaze 写视线落点；无变化也须显式写明，不得删字段。');
          }
        }
        const lighting = cleanStr(sh.lighting) || segmentLightingByShot.get(shotId) || '';
        if (!lighting) {
          fl('lighting', `镜头 ${shotId} 缺 lighting（光源方向/光位/色温），段级亦未声明继承`,
            '逐镜写光影，或在所属段声明 lighting 供段内继承；禁止静默降级为模型自选光色。');
        }
        if (!Object.prototype.hasOwnProperty.call(sh, 'sound')) {
          fl('sound', `镜头 ${shotId} 缺 sound 字段（音效/人声）`,
            '写 sound:{sfx,voice}，无内容显式写「无」，不得整行删掉。');
        } else {
          const snd = normalizeSoundField(sh.sound);
          if (!snd || (typeof sh.sound === 'object' && !('sfx' in sh.sound || 'soundEffect' in sh.sound) && !('voice' in sh.sound || 'vocal' in sh.sound))) {
            fl('sound', `镜头 ${shotId} sound 结构非法（须 {sfx,voice} 或字符串）`, 'sound:{sfx:音效或「无」, voice:人声或「无」}。');
          } else if (typeof sh.sound === 'object' && (!Object.prototype.hasOwnProperty.call(sh.sound,'sfx') && !Object.prototype.hasOwnProperty.call(sh.sound,'soundEffect') || !Object.prototype.hasOwnProperty.call(sh.sound,'voice') && !Object.prototype.hasOwnProperty.call(sh.sound,'vocal'))) {
            fl('sound', `镜头 ${shotId} sound 缺 sfx/voice 子字段`, '音效与人声两栏齐全，无内容显式写「无」。');
          }
        }
        const dlg = cleanStr(sh.dialogue);
        if (!Object.prototype.hasOwnProperty.call(sh, 'dialogueStress')) {
          fl('dialogueStress', `镜头 ${shotId} 缺 dialogueStress（台词重音词）`,
            '有台词标一个重音字/词（供表情峰值与配音重读），无台词显式写「无」。');
        } else {
          const stress = cleanStr(sh.dialogueStress);
          if (dlg && EXPLICIT_EMPTY.has(stress)) {
            fl('dialogueStress', `镜头 ${shotId} 有台词但重音为空`, '一句只标一个重音字/词，且须出自本句台词。');
          } else if (dlg && stress && !dlg.includes(stress)) {
            fl('dialogueStress', `镜头 ${shotId} 重音「${stress}」不在本句台词内`, '重音词必须逐字出自 dialogue。');
          }
        }
        // action minimum granularity: >=2 sentences or >=50 chars, visible verb + expression/gaze
        const sentences = action.split(/[。！？；]/).map(cleanStr).filter(Boolean);
        if (action && sentences.length < 2 && action.length < 50) {
          fl('action', `镜头 ${shotId} action 粒度不足（${action.length}字/${sentences.length}句，要求≥2句或≥50字）`,
            '画面内容写 3-6 句：位置、动作过程、可见表演细节；反应镜同标准。');
        }
        if (action && !VISIBLE_VERBS.some((v) => action.includes(v))) {
          fl('action', `镜头 ${shotId} action 无可见动词`, '情绪靠可见动作外化，不靠形容词。');
        }
        if (action && !EXPRESSION_GAZE_TERMS.some((v) => action.includes(v)) && !cleanStr(sh.gaze)) {
          fl('action', `镜头 ${shotId} action 无表情/视线描写`, '台词镜必挂具体神态+动作，视线写落点。');
        }
        if (dur > 6) {
          const phases = Array.isArray(sh.actionPhases) ? sh.actionPhases.map(cleanStr).filter(Boolean) : [];
          const phaseMarks = ['起始','过程','接触','顶点','结果','反应','出口'].filter((m) => action.includes(m));
          if (phases.length < 3 && phaseMarks.length < 3) {
            fl('actionPhases', `镜头 ${shotId} ${dur}s >6s 未拆动作相位`,
              '长镜拆 actionPhases（起始→过程→接触/顶点→反应→出口，至少3相位），防注水乱动。');
          }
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
  const scriptChars = Number(opts.scriptChars ?? storyboardInput?.scriptChars ?? scriptInput?.scriptChars) > 0
    ? Number(opts.scriptChars ?? storyboardInput?.scriptChars ?? scriptInput?.scriptChars)
    : countScriptChars(scenes);
  const { targetSeconds, targetSource } = deriveTargetSeconds({
    dialogueChars, shotCount: shots.length, scriptMode, scriptChars,
    explicit: Number.isFinite(explicitTarget) && explicitTarget > 0 ? explicitTarget : null,
  });
  const totalDurationSec = shots.reduce((sum,sh)=>sum+(Number(sh?.durationSec??sh?.duration)||0),0);
  if (isLong) {
    // long long-episode band replaces the field 60/90 floor:
    // one chapter = 300-390s; clearly below 300 (or above 390) blocks.
    if (production && totalDurationSec > 0 && (totalDurationSec < LONG_EPISODE_MIN_SEC || totalDurationSec > LONG_EPISODE_MAX_SEC)) {
      pushIssue({category:'episode_floor',severity:'error',
        message:`长集整章总时长 ${totalDurationSec}s 不在长集口径 ${LONG_EPISODE_MIN_SEC}-${LONG_EPISODE_MAX_SEC}s（目标 ${targetSeconds}s，来源 ${targetSource}，剧本 ${scriptChars} 字 ÷ 500字/分钟）`,
        suggestion:'按剧本字数÷500字/分钟展开段数到 300-390s，不许整章压成短集。'});
    }
  } else if (production && totalDurationSec > 0 && totalDurationSec < EPISODE_MIN_SEC) {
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
  // metronome: all shots (near-)equal length is banned (field C1b)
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
  const plannedSegments = planSegments(shots, { dispatchCapSec: maxClipSec, scriptMode });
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
      else if (segDur > 0 && segDur < SEGMENT_PLAN_MIN_SEC
        && (resolveScriptMode(scriptMode, seg?.scriptMode) === 'long' || i < declaredSegments.length - 1)) pushIssue({category:'segment_plan',
        severity: resolveScriptMode(scriptMode, seg?.scriptMode) === 'long' && production ? 'error' : 'warning',
        message:`段 ${seg?.segmentId||i+1} 规划时长 ${segDur.toFixed(1)}s 低于 ${SEGMENT_PLAN_MIN_SEC}s`,
        suggestion:'与相邻子镜合并成 8-15s 段。'});
      if (production) {
        const ef = seg?.exitFrame;
        const missing = EXIT_FRAME_FIELDS.filter((f) => !ef || typeof ef !== 'object' || !cleanStr(ef[f]));
        if (missing.length) pushIssue({category:'exit_frame',severity:'error',
          message:`段 ${seg?.segmentId||i+1} 出口帧六项缺失：${missing.join('、')}`,
          suggestion:'出口帧写全人物/手位/道具状态/光影/轴线/未完成动作，下段入口帧自动继承。'});
        if (i > 0) {
          const prevEf = declaredSegments[i - 1]?.exitFrame;
          const entry = seg?.entryFrame;
          if (entry && prevEf && EXIT_FRAME_FIELDS.some((f) => cleanStr(entry[f]) && cleanStr(prevEf[f]) && cleanStr(entry[f]) !== cleanStr(prevEf[f]))) {
            pushIssue({category:'exit_frame',severity:'error',
              message:`段 ${seg?.segmentId||i+1} 入口帧与上段出口帧不一致（出口帧=下段入口帧铁律）`,
              suggestion:'删掉手写 entryFrame 让系统自动继承，或与上段 exitFrame 逐项对齐。'});
          }
        }
      }
    });
  }

  // long segment-count anchor: 段数 ≈ 目标时长 ÷ 12s ±20% (warning;
  // the hard gates are the 300-390s band and per-segment 8-15s).
  let segmentCountCheck = null;
  if (isLong && totalDurationSec > 0) {
    const actualSegments = declaredSegments ? declaredSegments.length : plannedSegments.length;
    const expectedSegments = targetSeconds / LONG_SEGMENT_AVG_SEC;
    const deviation = expectedSegments > 0 ? Math.abs(actualSegments - expectedSegments) / expectedSegments : 0;
    segmentCountCheck = {
      actualSegments, expectedSegments: Math.round(expectedSegments * 10) / 10,
      deviation: Math.round(deviation * 1000) / 1000, tolerance: LONG_SEGMENT_COUNT_TOLERANCE,
      withinTolerance: deviation <= LONG_SEGMENT_COUNT_TOLERANCE,
    };
    if (!segmentCountCheck.withinTolerance) {
      pushIssue({category:'long_segment_count',severity:'warning',
        message:`长集段数 ${actualSegments} 偏离目标时长÷12s 的 ${segmentCountCheck.expectedSegments} 段 ${(deviation*100).toFixed(1)}% > ±20%`,
        suggestion:'段数按目标总时长÷12秒锚定，段长 8-15s 内调整。'});
    }
  }

  // long ID binding + @名逐字匹配一致性锁: every @名字 in segment/shot
  // prompts must exactly equal a bound character/scene/prop name, and
  // bound character/scene/prop ids must exist in the binding lists.
  let atMentionCheck = null;
  const anyLongSegment = isLong
    || declaredSegmentsEarly.some((seg) => resolveScriptMode(scriptMode, seg?.scriptMode) === 'long')
    || shots.some((sh) => shotMode(sh) === 'long');
  if (anyLongSegment) {
    const bindings = {
      characters: opts.characters || storyboardInput?.characters || scriptInput?.characters || [],
      scenes: opts.sceneBindings || storyboardInput?.sceneBindings
        || scenes.map((sc) => ({ id: cleanStr(sc?.sceneId || sc?.id), name: cleanStr(sc?.name || sc?.location) })).filter((s) => s.name),
      props: opts.props || storyboardInput?.props || [],
    };
    const texts = [];
    const boundIds = [];
    for (const seg of declaredSegmentsEarly) {
      if (resolveScriptMode(scriptMode, seg?.scriptMode) !== 'long') continue;
      texts.push(seg?.video_prompt, seg?.videoPrompt, seg?.description, seg?.prompt);
      boundIds.push(...(seg?.characterIds || []), ...(seg?.propIds || []), seg?.sceneId);
    }
    for (const sh of shots) {
      if (shotMode(sh) !== 'long') continue;
      texts.push(sh?.video_prompt, sh?.videoPrompt, sh?.prompt, sh?.visualPrompt, sh?.action);
      boundIds.push(...(sh?.characterIds || []), ...(sh?.propIds || []));
    }
    atMentionCheck = validateAtMentionBindings({ texts: texts.filter(Boolean), bindings, boundIds });
    for (const m of atMentionCheck.mismatches) {
      pushIssue({category:'long_at_mention',severity:production ? 'error' : 'warning',
        message:m.message,
        suggestion:'@角色名/@场景名/@道具名必须与 ID 绑定的名字逐字一致（不缩写、不加符号），派发时按名替换参考图。'});
    }
  }

  // Deep blocking gate: coordinate registry + five-element placements +
  // geometric axis check + handover inheritance. Production requires a
  // blocking table per segment (segment.blocking or scene.blocking).
  const blockingSegments = declaredSegments || plannedSegments;
  const blockingCheck = validateBlocking({
    scenes, shots, segments: blockingSegments, production,
  });
  for (const iss of blockingCheck.issues) {
    pushIssue({ category: iss.category, severity: iss.severity,
      message: iss.message, suggestion: iss.suggestion });
  }

  // Long-tail storyboard detail checks (missing fields warn; invalid values error)
  const detailIssues = validateStoryboardDetails(shots, {
    propLedger: opts.propLedger ?? storyboardInput?.propLedger,
    styleRanges: opts.styleRanges ?? storyboardInput?.styleRanges ?? opts.stylePack?.colorGradeRanges,
  });
  for (const iss of detailIssues) {
    pushIssue(iss);
  }

  // Narration quota: field OS/VO caps warn; long only qualitatively
  // reduces narration — metrics reported, no hard gate, no warning.
  const narrationQuota = countNarrationQuota([
    ...collectSourceScriptDialogues(scenes),
    ...shots.map((sh) => ({ speaker: sh?.speaker, text: sh?.dialogue })),
  ]);
  if (!isLong && narrationQuota.fieldExceeded) {
    pushIssue({category:'narration_quota',severity:'warning',
      message:`短集旁白配额超限（OS ${narrationQuota.osCount}处/${narrationQuota.osChars}字，VO ${narrationQuota.voCount}处/${narrationQuota.voChars}字；上限 OS≤1处/≤25字、VO≤1处/≤12字）`,
      suggestion:'旁白改为对白/动作外化，或切 长集模式（旁白只定性减少、无硬门）。'});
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

  if (dialogueDensity.blocked && isLong) {
    // long has no retention hard line: 90%/75% retention downgrades
    // to a hint, never blocks (field keeps warn 90% / block 75%).
    pushIssue({
      sceneId: 'ALL_SCENES',
      sceneNumber: null,
      shotId: dialogueDensity.affectedShots[0]?.shotId || '',
      shotNumber: null,
      category: 'dialogue_fidelity',
      severity: 'warning',
      message: `长集保留率提示（无硬线，不阻断）：${dialogueDensity.issues[0]?.message || '分镜对白保留率偏低'}`,
      suggestion: '长集对话驱动、减少旁白即可；核对核心台词未被概括丢失。',
    });
  } else if (dialogueDensity.blocked) {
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
    scriptMode, scriptChars, segmentCountCheck, atMentionCheck, narrationQuota,
    blockingCheck: { ok: blockingCheck.ok, tables: blockingCheck.tables, handoverCards: blockingCheck.handoverCards, crossings: blockingCheck.crossings, declarations: blockingCheck.declarations },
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
