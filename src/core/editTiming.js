/**
 * ReelNode - src/core/editTiming.js
 * Pure, zero-dependency planning helpers for edit timing:
 * performance pauses, constant-gain loudness planning, and J/L cut offsets.
 *
 * Every result is evidence for a human or a downstream gate to judge.
 * Nothing here approves a cut, a mix, or a render: `approved` is always
 * false and `evidenceOnly` is always true. Inputs are never mutated.
 */

export const EDIT_TIMING_DEFAULTS = Object.freeze({
  maxPauseAfterSec: 2.5,
  targetI: -14,
  targetTP: -1,
  maxGainDb: 12,
  jlDefaultOffsetSec: 0.3,
  jlMaxOffsetSec: 1.5,
  jlMinRemainingSec: 0.12,
  crossfadeSec: 0.003,
});

function round(value, digits = 3) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** digits;
  const r = Math.round((n + Number.EPSILON) * f) / f;
  return r === 0 ? 0 : r;
}

function finiteOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function cleanStr(value) {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

function warn(code, message, extra = {}) {
  return { code, message, ...extra };
}

function shotIdOf(item, index) {
  if (!item || typeof item !== 'object') return `shot_${index + 1}`;
  return cleanStr(item.shotId || item.id || item.segmentId || item.clipId) || `shot_${index + 1}`;
}

/* ------------------------------------------------------------------ */
/* Performance pauses                                                  */
/* ------------------------------------------------------------------ */

const REVEAL_TEXT_RE = /揭晓|真相大白|身份曝光|秘密揭开|反转|竟然是|亲子鉴定|幕后黑手|遗书揭开|reveal|twist|cliffhanger/i;
const HEAVY_REACTION_TEXT_RE = /崩溃|痛哭|嚎啕|哽咽|震惊|愣住|僵住|颤抖|绝望|失声|跪倒|晕倒|嘶吼|泣不成声|沉默良久|久久无言/;
const REACTION_TEXT_RE = /反应|怔住|皱眉|瞪大|倒吸|屏息|眼眶|落泪|咬唇|攥紧|reaction/i;
const SILENCE_CUE_RE = /沉默|停顿|久久|无言|……|\.\.\./;
const FAST_CUT_RE = /fast|comedy|快切|喜剧快剪/i;

function normalizeIntensity(item) {
  const raw = finiteOrNull(
    item.emotionIntensity ?? item.reactionIntensity ?? item.intensity,
  );
  if (raw === null || raw <= 0) return 0;
  // Accept both a 0..1 scale and a 0..10 scale.
  const scaled = raw > 1 ? raw / 10 : raw;
  return Math.min(1, Math.max(0, scaled));
}

function classifyShot(item) {
  const typeText = cleanStr(item.beatType || item.type || item.kind || item.role).toLowerCase();
  const text = [item.dialogue, item.text, item.line, item.action, item.visual, item.description, item.reaction]
    .map(cleanStr)
    .filter(Boolean)
    .join(' ');
  const intensity = normalizeIntensity(item);

  const reveal = Boolean(
    item.isReveal || item.reveal || item.twist || item.cliffhanger
    || /reveal|twist|climax|cliffhanger|揭晓|反转/.test(typeText)
    || REVEAL_TEXT_RE.test(text),
  );
  const heavyReaction = Boolean(
    item.heavyReaction || item.isHeavyReaction
    || /heavy[_ -]?reaction|重反应/.test(typeText)
    || HEAVY_REACTION_TEXT_RE.test(text)
    || (intensity >= 0.75 && (item.isReaction || item.reactionShot || /reaction|反应/.test(typeText) || REACTION_TEXT_RE.test(text))),
  );
  const reaction = Boolean(
    heavyReaction || item.isReaction || item.reactionShot
    || /reaction|反应/.test(typeText)
    || REACTION_TEXT_RE.test(text),
  );
  const hasDialogue = Boolean(cleanStr(item.dialogue || item.text || item.line));
  const fastCut = Boolean(item.fastCut || FAST_CUT_RE.test(typeText));

  let kind = 'quiet';
  if (reveal && heavyReaction) kind = 'reveal_heavy_reaction';
  else if (reveal) kind = 'reveal';
  else if (heavyReaction) kind = 'heavy_reaction';
  else if (reaction) kind = 'reaction';
  else if (hasDialogue) kind = 'dialogue';
  else if (cleanStr(item.action || item.visual || item.description)) kind = 'action';

  return { kind, reveal, heavyReaction, reaction, hasDialogue, fastCut, intensity, text };
}

const PAUSE_BASE_SEC = Object.freeze({
  reveal_heavy_reaction: 1.45,
  reveal: 1.1,
  heavy_reaction: 0.9,
  reaction: 0.55,
  dialogue: 0.28,
  action: 0.14,
  quiet: 0.18,
});

const REACTION_HOLD_BASE_SEC = Object.freeze({
  reveal_heavy_reaction: 0.85,
  reveal: 0.7,
  heavy_reaction: 0.75,
  reaction: 0.45,
  dialogue: 0.15,
  action: 0,
  quiet: 0.1,
});

/**
 * Suggest a pause after each shot so heavy reactions and reveals keep
 * their silence instead of being cut away early.
 *
 * Input: an array of shots/segments, or `{ shots: [...] }` /
 * `{ segments: [...] }`. Recognised per-shot evidence fields include
 * `durationSec`, `dialogueEndSec`, `plannedPauseAfterSec` (aliases
 * `pauseAfterSec`, `tailPauseSec`, `silenceAfterSec`),
 * `requestedPauseAfterSec`, `emotionIntensity` (0..1 or 0..10), and
 * reveal/reaction flags or beat types.
 *
 * `reactionHoldSec` is the minimum hold on the reaction inside the
 * `pauseAfterSec` window, so it never exceeds `pauseAfterSec`.
 * The plan is a suggestion with warnings, never an approval.
 */
export function planPerformancePauses(input, opts = {}) {
  const list = Array.isArray(input)
    ? input
    : Array.isArray(input?.shots)
      ? input.shots
      : Array.isArray(input?.segments)
        ? input.segments
        : null;

  const maxPauseAfterSec = Math.max(
    0,
    finiteOrNull(opts?.maxPauseAfterSec) ?? EDIT_TIMING_DEFAULTS.maxPauseAfterSec,
  );

  if (!list || list.length === 0) {
    return {
      evidenceOnly: true,
      approved: false,
      shots: [],
      totalPauseAfterSec: 0,
      warnings: [warn('EMPTY_INPUT', '没有镜头可规划停顿，证据为空。')],
    };
  }

  const shots = list.map((item, index) => {
    const shotId = shotIdOf(item, index);
    const warnings = [];

    if (!item || typeof item !== 'object') {
      warnings.push(warn('INVALID_SHOT', '镜头条目不是对象，无法规划停顿。', { shotId }));
      return {
        index, shotId, kind: 'invalid', pauseAfterSec: 0, reactionHoldSec: 0, warnings,
      };
    }

    const cls = classifyShot(item);
    let pause = PAUSE_BASE_SEC[cls.kind];
    let hold = REACTION_HOLD_BASE_SEC[cls.kind];

    if (cls.intensity >= 0.75) { pause += 0.4; hold += 0.2; }
    else if (cls.intensity >= 0.5) { pause += 0.2; hold += 0.1; }

    if (SILENCE_CUE_RE.test(cls.text) && cls.kind !== 'action') pause += 0.25;

    if (cls.fastCut && !cls.reveal && !cls.heavyReaction) {
      pause = Math.min(pause, 0.16);
      hold = Math.min(hold, pause);
    } else if (cls.fastCut && (cls.reveal || cls.heavyReaction)) {
      warnings.push(warn(
        'FAST_CUT_CONFLICTS_WITH_HOLD',
        '快切标记与重反应/揭晓留白冲突，留白下限优先，请人工确认节奏。',
        { shotId },
      ));
    }

    const requested = finiteOrNull(item.requestedPauseAfterSec ?? item.minPauseAfterSec);
    if (requested !== null && requested > pause) pause = requested;

    if (pause > maxPauseAfterSec) {
      warnings.push(warn(
        'PAUSE_CLAMPED_TO_MAX',
        `建议停顿 ${round(pause)}s 超过上限 ${round(maxPauseAfterSec)}s，已钳制。`,
        { shotId, requestedPauseAfterSec: round(pause), maxPauseAfterSec: round(maxPauseAfterSec) },
      ));
      pause = maxPauseAfterSec;
    }

    pause = round(Math.max(0, pause));
    hold = round(Math.min(Math.max(0, hold), pause));

    const planned = finiteOrNull(
      item.plannedPauseAfterSec ?? item.pauseAfterSec ?? item.tailPauseSec ?? item.silenceAfterSec,
    );
    if (planned !== null && planned < pause - 0.001) {
      warnings.push(warn(
        'EARLY_CUT_RISK',
        `已排停顿 ${round(planned)}s 短于建议 ${pause}s，重反应/揭晓后的沉默可能被早切。`,
        { shotId, plannedPauseAfterSec: round(planned), recommendedPauseAfterSec: pause, shortfallSec: round(pause - planned) },
      ));
    } else if (planned !== null && planned > pause + 0.8 && planned > 1.2) {
      warnings.push(warn(
        'EXCESSIVE_PAUSE',
        `已排停顿 ${round(planned)}s 明显长于建议 ${pause}s，可能形成死气。`,
        { shotId, plannedPauseAfterSec: round(planned), recommendedPauseAfterSec: pause },
      ));
    }

    const durationSec = finiteOrNull(item.durationSec);
    const dialogueEndSec = finiteOrNull(item.dialogueEndSec);
    let tailAvailableSec = null;
    if (durationSec !== null && dialogueEndSec !== null) {
      tailAvailableSec = round(Math.max(0, durationSec - dialogueEndSec));
      if (tailAvailableSec < pause - 0.001) {
        warnings.push(warn(
          'INSUFFICIENT_TAIL',
          `台词后可用尾长 ${tailAvailableSec}s 装不下建议停顿 ${pause}s，需延长镜头或借下一镜画面承接沉默。`,
          { shotId, tailAvailableSec, recommendedPauseAfterSec: pause, shortfallSec: round(pause - tailAvailableSec) },
        ));
      }
    } else if (cls.reveal || cls.heavyReaction) {
      warnings.push(warn(
        'TAIL_EVIDENCE_MISSING',
        '重反应/揭晓镜缺少 durationSec/dialogueEndSec，无法核实尾长是否装得下留白。',
        { shotId },
      ));
    }

    return {
      index,
      shotId,
      kind: cls.kind,
      isLast: index === list.length - 1,
      pauseAfterSec: pause,
      reactionHoldSec: hold,
      plannedPauseAfterSec: planned === null ? null : round(planned),
      tailAvailableSec,
      intensity: round(cls.intensity),
      warnings,
    };
  });

  return {
    evidenceOnly: true,
    approved: false,
    shots,
    totalPauseAfterSec: round(shots.reduce((sum, s) => sum + s.pauseAfterSec, 0)),
    warnings: shots.flatMap((s) => s.warnings),
  };
}

/* ------------------------------------------------------------------ */
/* Constant gain + true-peak limiter                                   */
/* ------------------------------------------------------------------ */

/**
 * Plan one constant gain toward a loudness target, plus the true-peak
 * limiter ceiling needed to keep peaks at or below the peak target.
 *
 * `maxGainDb` caps positive gain only; turning down is never capped.
 * Pass `maxGainDb: null` (or Infinity) for no cap. `predictedTP` is the
 * peak after limiting; `predictedTpBeforeLimiter` and `overflowDb` show
 * what the limiter has to absorb. `clippedSecEstimate` is 0 when there
 * is no overflow, the caller-supplied `peakExcessSec` (seconds measured
 * above the ceiling after gain) when provided, and null when the
 * waveform evidence needed for an estimate was not supplied.
 */
export function planConstantGain(input = {}) {
  const warnings = [];
  const measuredI = finiteOrNull(input?.measuredI);
  const measuredTP = finiteOrNull(input?.measuredTP);

  let targetI = finiteOrNull(input?.targetI) ?? EDIT_TIMING_DEFAULTS.targetI;
  let targetTP = finiteOrNull(input?.targetTP) ?? EDIT_TIMING_DEFAULTS.targetTP;
  if (targetTP > 0) {
    warnings.push(warn('TARGET_TP_CLAMPED', `真峰目标 ${round(targetTP, 2)} dBTP 高于 0，已钳制到 0。`));
    targetTP = 0;
  }
  targetI = round(targetI, 2);
  targetTP = round(targetTP, 2);

  let maxGainDb;
  if (input?.maxGainDb === null || input?.maxGainDb === Infinity) {
    maxGainDb = null;
  } else {
    maxGainDb = finiteOrNull(input?.maxGainDb) ?? EDIT_TIMING_DEFAULTS.maxGainDb;
    if (maxGainDb < 0) {
      warnings.push(warn('MAX_GAIN_CLAMPED', `maxGainDb 为负数（${round(maxGainDb, 2)}），已钳制到 0。`));
      maxGainDb = 0;
    }
    maxGainDb = round(maxGainDb, 2);
  }

  if (measuredI === null || measuredTP === null) {
    warnings.push(warn(
      'INVALID_MEASUREMENT',
      'measuredI/measuredTP 缺失或非有限数（静音的 -inf 也算），无法计算增益，保持 0 dB。',
    ));
    return {
      evidenceOnly: true,
      approved: false,
      ok: false,
      gainDb: 0,
      requestedGainDb: null,
      gainCapped: false,
      maxGainDb,
      targetI,
      targetTP,
      limiterCeilingDb: targetTP,
      limiterRequired: false,
      predictedI: measuredI === null ? null : round(measuredI, 2),
      predictedTP: measuredTP === null ? null : round(Math.min(measuredTP, targetTP), 2),
      predictedTpBeforeLimiter: measuredTP === null ? null : round(measuredTP, 2),
      overflow: false,
      overflowDb: 0,
      clippedSecEstimate: null,
      shortfallDb: null,
      gainDbForTp: null,
      warnings,
    };
  }

  const requestedGainDb = round(targetI - measuredI, 2);
  let gainDb = requestedGainDb;
  let gainCapped = false;
  if (maxGainDb !== null && gainDb > maxGainDb) {
    gainDb = maxGainDb;
    gainCapped = true;
    warnings.push(warn(
      'GAIN_CAPPED',
      `所需增益 ${requestedGainDb} dB 超过上限 ${maxGainDb} dB，已钳制，响度将达不到目标。`,
      { requestedGainDb, maxGainDb },
    ));
  }
  gainDb = round(gainDb, 2);

  const predictedI = round(measuredI + gainDb, 2);
  const predictedTpBeforeLimiter = round(measuredTP + gainDb, 2);
  const overflowDb = round(Math.max(0, predictedTpBeforeLimiter - targetTP), 2);
  const overflow = overflowDb > 0;
  const predictedTP = round(Math.min(predictedTpBeforeLimiter, targetTP), 2);
  const shortfallDb = round(Math.max(0, targetI - predictedI), 2);
  const gainDbForTp = round(targetTP - measuredTP, 2);

  if (overflow) {
    warnings.push(warn(
      'LIMITER_REQUIRED',
      `恒定增益后真峰 ${predictedTpBeforeLimiter} dBTP 超出目标 ${targetTP} dBTP 共 ${overflowDb} dB，需要真峰限幅。`,
      { overflowDb, limiterCeilingDb: targetTP },
    ));
    if (overflowDb > 3) {
      warnings.push(warn(
        'HEAVY_LIMITING',
        `限幅量 ${overflowDb} dB 偏大，可能压扁瞬态；可考虑降低增益目标或先做动态处理。`,
        { overflowDb },
      ));
    }
  }

  let clippedSecEstimate;
  if (!overflow) {
    clippedSecEstimate = 0;
  } else {
    const peakExcessSec = finiteOrNull(
      input?.peakExcessSec ?? input?.secondsAboveCeiling ?? input?.aboveCeilingSec,
    );
    const durationSec = finiteOrNull(input?.durationSec);
    if (peakExcessSec !== null && peakExcessSec >= 0) {
      clippedSecEstimate = round(
        durationSec !== null && durationSec >= 0
          ? Math.min(peakExcessSec, durationSec)
          : peakExcessSec,
      );
    } else {
      clippedSecEstimate = null;
      warnings.push(warn(
        'CLIPPED_SEC_UNKNOWN',
        '存在真峰溢出，但未提供 peakExcessSec 波形证据，无法估计受限时长。',
      ));
    }
  }

  return {
    evidenceOnly: true,
    approved: false,
    ok: true,
    gainDb,
    requestedGainDb,
    gainCapped,
    maxGainDb,
    targetI,
    targetTP,
    limiterCeilingDb: targetTP,
    limiterRequired: overflow,
    predictedI,
    predictedTP,
    predictedTpBeforeLimiter,
    overflow,
    overflowDb,
    clippedSecEstimate,
    shortfallDb,
    gainDbForTp,
    warnings,
  };
}

/* ------------------------------------------------------------------ */
/* J/L cuts                                                            */
/* ------------------------------------------------------------------ */

function normalizeCutType(raw) {
  const t = cleanStr(raw).toLowerCase().replace(/[\s_-]/g, '');
  if (!t) return null;
  if (t === 'j' || t === 'jcut') return 'J';
  if (t === 'l' || t === 'lcut') return 'L';
  if (t === 'hard' || t === 'hardcut' || t === 'cut' || t === 'none' || t === 'straight') return 'hard';
  return 'unknown';
}

function requestedOffsetSec(clip, prev, type) {
  const signed = finiteOrNull(clip.audioStartOffsetSec ?? prev.audioStartOffsetSec);
  const magnitude = finiteOrNull(
    type === 'J'
      ? (clip.jCutSec ?? clip.audioLeadSec ?? clip.leadSec ?? clip.offsetSec
        ?? prev.jCutSec ?? prev.audioLeadSec ?? prev.leadSec ?? prev.offsetSec)
      : (clip.lCutSec ?? clip.audioLagSec ?? clip.lagSec ?? clip.offsetSec
        ?? prev.lCutSec ?? prev.audioLagSec ?? prev.lagSec ?? prev.offsetSec),
  );
  if (magnitude !== null) return { value: Math.abs(magnitude), signed: null };
  if (signed !== null) return { value: Math.abs(signed), signed };
  return { value: EDIT_TIMING_DEFAULTS.jlDefaultOffsetSec, signed: null };
}

/**
 * Plan J/L cut audio offsets on a fixed video timeline.
 *
 * A J cut starts the incoming clip's audio before its video
 * (`audioStartOffsetSec` negative, relative to the video cut); an L cut
 * lets the outgoing audio run over the incoming video (offset positive).
 * The video cut itself never moves, so `videoStartOffsetSec` is 0.
 * Every boundary carries a 3 ms crossfade against clicks.
 *
 * Offsets are clamped by the neighbouring clip durations (keeping a
 * minimum remainder on each side), by source handles when supplied
 * (`handleInSec` on the incoming clip for J, `handleOutSec` on the
 * outgoing clip for L), and by `opts.maxOffsetSec`. Missing handle
 * evidence is reported, not assumed away.
 */
export function planJlCuts(clips, opts = {}) {
  const list = Array.isArray(clips)
    ? clips
    : Array.isArray(clips?.clips)
      ? clips.clips
      : null;

  const maxOffsetSec = Math.max(
    0,
    finiteOrNull(opts?.maxOffsetSec) ?? EDIT_TIMING_DEFAULTS.jlMaxOffsetSec,
  );
  const minRemainingSec = Math.max(
    0,
    finiteOrNull(opts?.minRemainingSec) ?? EDIT_TIMING_DEFAULTS.jlMinRemainingSec,
  );
  const crossfadeWanted = Math.max(
    0,
    finiteOrNull(opts?.crossfadeSec) ?? EDIT_TIMING_DEFAULTS.crossfadeSec,
  );

  if (!list || list.length === 0) {
    return {
      evidenceOnly: true,
      approved: false,
      crossfadeSec: round(crossfadeWanted),
      clips: [],
      cuts: [],
      warnings: [warn('EMPTY_INPUT', '没有片段可规划 J/L cut，证据为空。')],
    };
  }

  const durations = list.map((clip) => {
    const d = clip && typeof clip === 'object' ? finiteOrNull(clip.durationSec) : null;
    return d !== null && d > 0 ? d : null;
  });

  // Nominal video starts: honour an explicit startSec, else accumulate.
  const videoStarts = [];
  let cursor = 0;
  list.forEach((clip, i) => {
    const explicit = clip && typeof clip === 'object' ? finiteOrNull(clip.startSec) : null;
    const start = explicit !== null && explicit >= 0 ? explicit : cursor;
    videoStarts.push(round(start));
    cursor = start + (durations[i] ?? 0);
  });

  const cuts = [];
  const clipPlans = list.map((clip, i) => ({
    index: i,
    clipId: shotIdOf(clip, i),
    durationSec: durations[i] === null ? null : round(durations[i]),
    videoStartSec: videoStarts[i],
    audioStartSec: videoStarts[i],
    audioStartOffsetSec: 0,
    videoStartOffsetSec: 0,
    cutTypeIn: i === 0 ? 'start' : 'hard',
    crossfadeSec: 0,
    warnings: durations[i] === null
      ? [warn('INVALID_DURATION', '片段缺少有效 durationSec，时间轴位置只能按 0 长估算。', { clipId: shotIdOf(clip, i) })]
      : [],
  }));

  // A J cut declared on the first clip, or an L cut declared as the
  // outgoing transition of the last clip, has no neighbour to overlap.
  const firstType = list[0] && typeof list[0] === 'object'
    ? normalizeCutType(list[0].cutType ?? list[0].transitionIn)
    : null;
  if (firstType === 'J' || firstType === 'L') {
    clipPlans[0].warnings.push(warn(
      firstType === 'J' ? 'J_CUT_AT_START' : 'L_CUT_AT_START',
      '首个片段之前没有画面可供音频提前/延后，偏移已归零。',
      { clipId: clipPlans[0].clipId },
    ));
  }
  const lastClip = list[list.length - 1];
  const lastOutType = lastClip && typeof lastClip === 'object'
    ? normalizeCutType(lastClip.transitionOut ?? lastClip.cutTypeAfter)
    : null;
  if (lastOutType === 'J' || lastOutType === 'L') {
    clipPlans[list.length - 1].warnings.push(warn(
      lastOutType === 'L' ? 'L_CUT_AT_END' : 'J_CUT_AT_END',
      '末个片段之后没有画面可供音频延后/提前，偏移已归零。',
      { clipId: clipPlans[list.length - 1].clipId },
    ));
  }

  for (let i = 1; i < list.length; i += 1) {
    const prev = list[i - 1] && typeof list[i - 1] === 'object' ? list[i - 1] : {};
    const curr = list[i] && typeof list[i] === 'object' ? list[i] : {};
    const warnings = [];
    const fromClipId = clipPlans[i - 1].clipId;
    const toClipId = clipPlans[i].clipId;

    const declared = normalizeCutType(curr.cutType ?? curr.transitionIn)
      ?? normalizeCutType(prev.transitionOut ?? prev.cutTypeAfter)
      ?? 'hard';
    let type = declared;
    if (declared === 'unknown') {
      warnings.push(warn(
        'UNKNOWN_CUT_TYPE',
        `无法识别的切点类型「${cleanStr(curr.cutType ?? curr.transitionIn ?? prev.transitionOut ?? prev.cutTypeAfter)}」，按硬切处理。`,
        { fromClipId, toClipId },
      ));
      type = 'hard';
    }

    const videoOffsetWanted = finiteOrNull(curr.videoStartOffsetSec ?? prev.videoStartOffsetSec);
    if (videoOffsetWanted !== null && videoOffsetWanted !== 0) {
      warnings.push(warn(
        'VIDEO_OFFSET_IGNORED',
        'J/L cut 只移动音频，画面切点固定，videoStartOffsetSec 已归零。',
        { fromClipId, toClipId, requestedVideoStartOffsetSec: round(videoOffsetWanted) },
      ));
    }

    let applied = 0;
    let requested = 0;
    let clamped = false;

    if (type === 'J' || type === 'L') {
      const req = requestedOffsetSec(curr, prev, type);
      requested = round(req.value);
      if (req.signed !== null && req.signed !== 0) {
        const signOk = type === 'J' ? req.signed < 0 : req.signed > 0;
        if (!signOk) {
          warnings.push(warn(
            'OFFSET_SIGN_MISMATCH',
            `${type} cut 的 audioStartOffsetSec 符号与类型不符，已按幅度朝正确方向应用。`,
            { fromClipId, toClipId, requestedAudioStartOffsetSec: round(req.signed) },
          ));
        }
      }

      const prevDur = durations[i - 1];
      const currDur = durations[i];
      if (prevDur === null || currDur === null) {
        warnings.push(warn(
          'INVALID_DURATION',
          '相邻片段缺少有效 durationSec，无法核实偏移边界，偏移已归零。',
          { fromClipId, toClipId },
        ));
        clamped = requested > 0;
      } else {
        // J overlaps the tail of the previous picture; L overlaps the
        // head of the incoming picture. Keep a remainder on that side.
        const neighbourRoom = type === 'J'
          ? Math.max(0, prevDur - minRemainingSec)
          : Math.max(0, currDur - minRemainingSec);
        const handleRaw = type === 'J'
          ? finiteOrNull(curr.handleInSec ?? curr.audioHandleInSec)
          : finiteOrNull(prev.handleOutSec ?? prev.audioHandleOutSec);
        if (handleRaw === null) {
          warnings.push(warn(
            'HANDLE_EVIDENCE_MISSING',
            type === 'J'
              ? '入镜片段未提供 handleInSec，无法核实源音频是否有足够提前量。'
              : '出镜片段未提供 handleOutSec，无法核实源音频是否有足够延后量。',
            { fromClipId, toClipId },
          ));
        }
        const handleRoom = handleRaw === null ? Infinity : Math.max(0, handleRaw);
        const limit = Math.min(maxOffsetSec, neighbourRoom, handleRoom);
        applied = round(Math.min(requested, limit));
        if (applied < requested - 0.0005) {
          clamped = true;
          const reasons = [];
          if (limit === maxOffsetSec) reasons.push('maxOffsetSec');
          if (limit === neighbourRoom) reasons.push('neighbourDuration');
          if (limit === handleRoom) reasons.push('sourceHandle');
          warnings.push(warn(
            'OFFSET_CLAMPED',
            `${type} cut 偏移由 ${requested}s 钳制到 ${applied}s（限制：${reasons.join('/') || 'boundary'}）。`,
            { fromClipId, toClipId, requestedOffsetSec: requested, appliedOffsetSec: applied, reasons },
          ));
        }
      }
    }

    const audioStartOffsetSec = type === 'J' ? round(-applied) : round(applied);

    let crossfadeSec = round(crossfadeWanted);
    const shortestSide = Math.min(durations[i - 1] ?? Infinity, durations[i] ?? Infinity);
    if (Number.isFinite(shortestSide) && crossfadeSec > shortestSide) {
      crossfadeSec = round(Math.max(0, shortestSide));
      warnings.push(warn(
        'CROSSFADE_CLAMPED',
        `片段过短，防爆交叉淡化由 ${round(crossfadeWanted)}s 钳制到 ${crossfadeSec}s。`,
        { fromClipId, toClipId },
      ));
    }

    const cut = {
      index: i - 1,
      fromClipId,
      toClipId,
      type,
      requestedOffsetSec: requested,
      appliedOffsetSec: applied,
      clamped,
      audioStartOffsetSec,
      videoStartOffsetSec: 0,
      videoCutSec: videoStarts[i],
      audioStartSec: round(videoStarts[i] + audioStartOffsetSec),
      crossfadeSec,
      crossfadeMs: round(crossfadeSec * 1000),
      warnings,
    };
    cuts.push(cut);

    clipPlans[i].cutTypeIn = type;
    clipPlans[i].audioStartOffsetSec = audioStartOffsetSec;
    clipPlans[i].audioStartSec = cut.audioStartSec;
    clipPlans[i].crossfadeSec = crossfadeSec;
    clipPlans[i].warnings.push(...warnings);
  }

  return {
    evidenceOnly: true,
    approved: false,
    crossfadeSec: round(crossfadeWanted),
    clips: clipPlans,
    cuts,
    warnings: [
      ...clipPlans[0].warnings,
      ...clipPlans[list.length - 1].warnings.filter(
        (w) => w.code === 'L_CUT_AT_END' || w.code === 'J_CUT_AT_END',
      ),
      ...cuts.flatMap((c) => c.warnings),
    ],
  };
}
