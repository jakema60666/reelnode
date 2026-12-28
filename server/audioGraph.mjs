import { escapeSrtPathForFfmpeg } from './securityR2.mjs';

export const AUDIO_ATEMPO_STAGE_MIN = 0.5;
export const AUDIO_ATEMPO_STAGE_MAX = 2.0;
export const AUDIO_DEFAULT_MAX_ATEMPO = 1.5;
export const AUDIO_DEFAULT_MIN_ATEMPO = 0.5;
export const AUDIO_DEFAULT_SAMPLE_RATE = 48000;
export const AUDIO_DEFAULT_TOLERANCE_SEC = 0.05;

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

/**
 * 将任意正倍速拆解为 FFmpeg atempo 滤镜链（每段钳制在 0.5..2.0 保音调区间）。
 */
export function buildAtempoFilterChain(factor) {
  let target = Number(factor);
  if (!Number.isFinite(target) || target <= 0) return '';
  const stages = [];
  while (target > AUDIO_ATEMPO_STAGE_MAX + 1e-6) {
    stages.push(`atempo=${AUDIO_ATEMPO_STAGE_MAX.toFixed(4)}`);
    target /= AUDIO_ATEMPO_STAGE_MAX;
  }
  while (target < AUDIO_ATEMPO_STAGE_MIN - 1e-6) {
    stages.push(`atempo=${AUDIO_ATEMPO_STAGE_MIN.toFixed(4)}`);
    target /= AUDIO_ATEMPO_STAGE_MIN;
  }
  stages.push(`atempo=${target.toFixed(4)}`);
  return stages.join(',');
}

/**
 * 配音/音效单槽时长与镜头时长对齐（三策略）：
 *  - atempo：音频长于镜头时保音调变速对齐；若所需倍速超限（默认 > 1.5x），仅钳制到安全倍速并发出明确警告，绝不硬切台词。
 *  - apad：音频短于镜头时补静音对齐到镜头时长（可选 allowSlowdown 放慢）。
 *  - anullsrc：无音频/空轨/无效音频时长时生成等长静音轨兜底，避免 FFmpeg 断轨。
 */
export function buildSingleSlotAudioAlignment(opts = {}) {
  const {
    shotDurationSec,
    audioDurationSec,
    hasAudio = true,
    inputLabel = '0:a',
    outputLabel = 'outa',
    slotRole = 'dialogue',
    sampleRate = AUDIO_DEFAULT_SAMPLE_RATE,
    channelLayout = 'stereo',
    maxAtempo = AUDIO_DEFAULT_MAX_ATEMPO,
    minAtempo = AUDIO_DEFAULT_MIN_ATEMPO,
    toleranceSec = AUDIO_DEFAULT_TOLERANCE_SEC,
    allowSlowdown = false,
  } = opts;

  const shotDur = Number(shotDurationSec);
  const safeRate = Number.isFinite(Number(sampleRate))
    ? Math.max(8000, Math.min(192000, Math.round(Number(sampleRate))))
    : AUDIO_DEFAULT_SAMPLE_RATE;
  const safeLayout = channelLayout === 'mono' ? 'mono' : 'stereo';
  const safeTol = Math.max(0, Number.isFinite(Number(toleranceSec)) ? Number(toleranceSec) : AUDIO_DEFAULT_TOLERANCE_SEC);
  const safeMaxAtempo = Math.max(1.0, Number.isFinite(Number(maxAtempo)) ? Number(maxAtempo) : AUDIO_DEFAULT_MAX_ATEMPO);
  const safeMinAtempo = Math.min(1.0, Math.max(0.25, Number.isFinite(Number(minAtempo)) ? Number(minAtempo) : AUDIO_DEFAULT_MIN_ATEMPO));
  const safeInLabel = String(inputLabel || '0:a').replace(/[\[\];]/g, '').trim() || '0:a';
  const safeOutLabel = String(outputLabel || 'outa').replace(/[\[\];]/g, '').trim() || 'outa';
  const roleLabel = slotRole === 'sfx' ? '音效' : slotRole === 'ambience' ? '环境音' : slotRole === 'bgm' ? '配乐' : '配音';

  if (!Number.isFinite(shotDur) || shotDur <= 0) {
    return {
      ok: false,
      error: 'INVALID_SHOT_DURATION',
      strategy: 'anullsrc',
      slotRole,
      shotDurationSec: null,
      audioDurationSec: Number.isFinite(Number(audioDurationSec)) ? Number(audioDurationSec) : null,
      effectiveDurationSec: 0,
      atempoFactor: 1,
      padDurationSec: 0,
      overLimit: false,
      truncatedDialogue: false,
      hardCut: false,
      preserveFullDialogue: true,
      filter: '',
      inputArgs: [],
      trimArgs: [],
      warnings: [{
        code: 'INVALID_SHOT_DURATION',
        severity: 'error',
        message: `${roleLabel}单槽对齐失败：镜头时长无效（${shotDurationSec}）`,
      }],
    };
  }

  const shotDurFixed = round3(shotDur);
  const shotDurStr = shotDurFixed.toFixed(3);
  const audioDur = audioDurationSec === null || audioDurationSec === undefined || audioDurationSec === ''
    ? NaN
    : Number(audioDurationSec);
  const emptyAudio = hasAudio === false || !Number.isFinite(audioDur) || audioDur <= 0;

  // 策略 3：anullsrc 空轨兜底
  if (emptyAudio) {
    const nullSrc = `anullsrc=channel_layout=${safeLayout}:sample_rate=${safeRate}`;
    return {
      ok: true,
      strategy: 'anullsrc',
      slotRole,
      shotDurationSec: shotDurFixed,
      audioDurationSec: Number.isFinite(audioDur) && audioDur > 0 ? round3(audioDur) : 0,
      effectiveDurationSec: shotDurFixed,
      atempoFactor: 1,
      padDurationSec: shotDurFixed,
      overLimit: false,
      truncatedDialogue: false,
      hardCut: false,
      preserveFullDialogue: true,
      filter: `${nullSrc}:d=${shotDurStr},atrim=0:${shotDurStr},asetpts=PTS-STARTPTS[${safeOutLabel}]`,
      inputArgs: ['-f', 'lavfi', '-i', nullSrc],
      trimArgs: ['-t', String(shotDurFixed)],
      warnings: [{
        code: 'AUDIO_SLOT_EMPTY_FALLBACK',
        severity: 'warning',
        message: `${roleLabel}单槽无有效音频，已使用 anullsrc 空轨兜底补齐至镜头时长 ${shotDurFixed}s`,
        shotDurationSec: shotDurFixed,
      }],
    };
  }

  const audioDurFixed = round3(audioDur);
  const diff = audioDurFixed - shotDurFixed;

  // 精确匹配（容差范围内）
  if (Math.abs(diff) <= safeTol) {
    return {
      ok: true,
      strategy: 'passthrough',
      slotRole,
      shotDurationSec: shotDurFixed,
      audioDurationSec: audioDurFixed,
      effectiveDurationSec: audioDurFixed,
      atempoFactor: 1,
      padDurationSec: 0,
      overLimit: false,
      truncatedDialogue: false,
      hardCut: false,
      preserveFullDialogue: true,
      filter: `[${safeInLabel}]asetpts=PTS-STARTPTS[${safeOutLabel}]`,
      inputArgs: [],
      trimArgs: [],
      warnings: [],
    };
  }

  // 策略 2：apad 补静音（音频短于镜头）
  if (diff < 0) {
    if (allowSlowdown) {
      const neededSlow = audioDurFixed / shotDurFixed;
      const appliedSlow = Math.max(safeMinAtempo, neededSlow);
      const stretchedDur = round3(audioDurFixed / appliedSlow);
      const underLimit = neededSlow < safeMinAtempo - 1e-6;
      const residualPad = Math.max(0, round3(shotDurFixed - stretchedDur));
      const chain = buildAtempoFilterChain(appliedSlow);
      const parts = [chain];
      if (residualPad > 0) parts.push(`apad=pad_dur=${residualPad.toFixed(3)}`);
      parts.push(`atrim=0:${shotDurStr}`, 'asetpts=PTS-STARTPTS');
      const warnings = underLimit ? [{
        code: 'AUDIO_DURATION_UNDER_LIMIT',
        severity: 'warning',
        message: `${roleLabel}时长 ${audioDurFixed}s 过短（所需倍速 ${neededSlow.toFixed(2)}x < 下限 ${safeMinAtempo.toFixed(2)}x）：已钳制为 ${appliedSlow.toFixed(2)}x 并以 apad 补静音 ${residualPad}s`,
        audioDurationSec: audioDurFixed,
        shotDurationSec: shotDurFixed,
        requiredAtempo: Number(neededSlow.toFixed(4)),
        appliedAtempo: Number(appliedSlow.toFixed(4)),
        padDurationSec: residualPad,
      }] : [];
      return {
        ok: true,
        strategy: 'atempo',
        slotRole,
        shotDurationSec: shotDurFixed,
        audioDurationSec: audioDurFixed,
        effectiveDurationSec: shotDurFixed,
        atempoFactor: Number(appliedSlow.toFixed(4)),
        padDurationSec: residualPad,
        overLimit: underLimit,
        truncatedDialogue: false,
        hardCut: false,
        preserveFullDialogue: true,
        filter: `[${safeInLabel}]${parts.join(',')}[${safeOutLabel}]`,
        inputArgs: [],
        trimArgs: ['-t', String(shotDurFixed)],
        warnings,
      };
    }

    const padDur = round3(shotDurFixed - audioDurFixed);
    const warnings = [];
    if (audioDurFixed / shotDurFixed < 0.35 && padDur >= 2) {
      warnings.push({
        code: 'AUDIO_PAD_LONG_SILENCE',
        severity: 'warning',
        message: `${roleLabel}时长 ${audioDurFixed}s 明显短于镜头 ${shotDurFixed}s，已使用 apad 补静音 ${padDur}s（可留意尾段静默感）`,
        audioDurationSec: audioDurFixed,
        shotDurationSec: shotDurFixed,
        padDurationSec: padDur,
      });
    }
    return {
      ok: true,
      strategy: 'apad',
      slotRole,
      shotDurationSec: shotDurFixed,
      audioDurationSec: audioDurFixed,
      effectiveDurationSec: shotDurFixed,
      atempoFactor: 1,
      padDurationSec: padDur,
      overLimit: false,
      truncatedDialogue: false,
      hardCut: false,
      preserveFullDialogue: true,
      filter: `[${safeInLabel}]apad=pad_dur=${padDur.toFixed(3)},atrim=0:${shotDurStr},asetpts=PTS-STARTPTS[${safeOutLabel}]`,
      inputArgs: [],
      trimArgs: ['-t', String(shotDurFixed)],
      warnings,
    };
  }

  // 策略 1：atempo 变速保音调（音频长于镜头）——超限明确警告且绝不硬切台词！
  const requiredAtempo = audioDurFixed / shotDurFixed;
  const overLimit = requiredAtempo > safeMaxAtempo + 1e-6;
  const appliedAtempo = overLimit ? safeMaxAtempo : requiredAtempo;
  const atempoChain = buildAtempoFilterChain(appliedAtempo);

  if (overLimit) {
    const effectiveDur = round3(audioDurFixed / appliedAtempo);
    const suggestedShotDur = round3(audioDurFixed / safeMaxAtempo);
    return {
      ok: true,
      strategy: 'atempo',
      slotRole,
      shotDurationSec: shotDurFixed,
      audioDurationSec: audioDurFixed,
      effectiveDurationSec: effectiveDur,
      atempoFactor: Number(appliedAtempo.toFixed(4)),
      requiredAtempo: Number(requiredAtempo.toFixed(4)),
      maxAtempo: safeMaxAtempo,
      padDurationSec: 0,
      overLimit: true,
      truncatedDialogue: false,
      hardCut: false,
      preserveFullDialogue: true,
      suggestedShotDurationSec: suggestedShotDur,
      // 严禁追加 atrim=0:${shotDurStr} 或 -t ${shotDurFixed} 硬切台词！
      filter: `[${safeInLabel}]${atempoChain},asetpts=PTS-STARTPTS[${safeOutLabel}]`,
      inputArgs: [],
      trimArgs: [],
      warnings: [{
        code: 'AUDIO_DURATION_OVER_LIMIT',
        severity: 'warning',
        message: `${roleLabel}时长 ${audioDurFixed}s 超出镜头 ${shotDurFixed}s（所需倍速 ${requiredAtempo.toFixed(2)}x > 上限 ${safeMaxAtempo.toFixed(2)}x）：已按 ${appliedAtempo.toFixed(2)}x 保音调变速且不硬切台词，建议延长镜头至 ≥${suggestedShotDur}s 或拆镜精简台词`,
        audioDurationSec: audioDurFixed,
        shotDurationSec: shotDurFixed,
        requiredAtempo: Number(requiredAtempo.toFixed(4)),
        appliedAtempo: Number(appliedAtempo.toFixed(4)),
        maxAtempo: safeMaxAtempo,
        effectiveDurationSec: effectiveDur,
        suggestedShotDurationSec: suggestedShotDur,
        truncatedDialogue: false,
      }],
    };
  }

  return {
    ok: true,
    strategy: 'atempo',
    slotRole,
    shotDurationSec: shotDurFixed,
    audioDurationSec: audioDurFixed,
    effectiveDurationSec: shotDurFixed,
    atempoFactor: Number(appliedAtempo.toFixed(4)),
    requiredAtempo: Number(requiredAtempo.toFixed(4)),
    maxAtempo: safeMaxAtempo,
    padDurationSec: 0,
    overLimit: false,
    truncatedDialogue: false,
    hardCut: false,
    preserveFullDialogue: true,
    filter: `[${safeInLabel}]${atempoChain},apad=whole_dur=${shotDurStr},atrim=0:${shotDurStr},asetpts=PTS-STARTPTS[${safeOutLabel}]`,
    inputArgs: [],
    trimArgs: ['-t', String(shotDurFixed)],
    warnings: [],
  };
}

/**
 * 构建多轨音频 FFmpeg filter_complex（支持 A1 对白侧链闪避 A2 BGM + 安全 afade 钳制 + SRT 转义 + 可选单槽时长对齐）
 */
export function buildAudioFilterComplex(opts = {}) {
  const {
    hasDialogue = true,
    hasBgm = true,
    bgmVolume = 0.65,
    fadeInSec = 0.5,
    fadeOutSec = 1.0,
    totalDurationSec = 10,
    srtPath = '',
    duckRatio = 6,
  } = opts;

  const filters = [];
  const warnings = [];
  const safeFadeIn = Math.max(0, Number(fadeInSec) || 0);
  const safeFadeOutStart = Math.max(0, (Number(totalDurationSec) || 0) - Math.max(0, Number(fadeOutSec) || 0));

  const wantsSingleSlotAlign = opts.alignSingleSlot === true
    || opts.audioDurationSec !== undefined
    || opts.hasAudio === false;
  const rawTarget = Number(opts.targetDurationSec ?? opts.shotDurationSec ?? (Number(totalDurationSec) > 0 ? totalDurationSec : 0));
  const safeDuration = Number.isFinite(rawTarget) && rawTarget > 0 ? Number(rawTarget.toFixed(3)) : null;

  let slotAlignment = null;
  if (wantsSingleSlotAlign && safeDuration) {
    slotAlignment = buildSingleSlotAudioAlignment({
      shotDurationSec: opts.shotDurationSec ?? safeDuration,
      audioDurationSec: opts.audioDurationSec,
      hasAudio: opts.hasAudio !== undefined ? opts.hasAudio : hasDialogue,
      inputLabel: '0:a',
      outputLabel: hasBgm ? 'aligned_d' : 'outa_raw',
      slotRole: opts.slotRole || 'dialogue',
      sampleRate: opts.sampleRate,
      channelLayout: opts.channelLayout,
      maxAtempo: opts.maxAtempo,
      minAtempo: opts.minAtempo,
      toleranceSec: opts.toleranceSec,
      allowSlowdown: opts.allowSlowdown,
    });
    warnings.push(...(slotAlignment.warnings || []));
  }

  if (hasDialogue && hasBgm) {
    if (slotAlignment && slotAlignment.filter) {
      filters.push(slotAlignment.filter);
      filters.push(`[1:a]volume=${Math.max(0, Number.isFinite(Number(bgmVolume)) ? Number(bgmVolume) : 0.65).toFixed(2)},afade=t=in:st=0:d=${safeFadeIn},afade=t=out:st=${safeFadeOutStart.toFixed(2)}:d=${Math.max(0, Number(fadeOutSec) || 0)}[bgm]`);
      filters.push(`[bgm][aligned_d]sidechaincompress=threshold=0.05:ratio=${duckRatio}:attack=20:release=250[ducked]`);
      filters.push(`[aligned_d][ducked]amix=inputs=2:duration=first:dropout_transition=2[outa]`);
    } else {
      filters.push(`[1:a]volume=${Math.max(0, Number.isFinite(Number(bgmVolume)) ? Number(bgmVolume) : 0.65).toFixed(2)},afade=t=in:st=0:d=${safeFadeIn},afade=t=out:st=${safeFadeOutStart.toFixed(2)}:d=${Math.max(0, Number(fadeOutSec) || 0)}[bgm]`);
      filters.push(`[bgm][0:a]sidechaincompress=threshold=0.05:ratio=${duckRatio}:attack=20:release=250[ducked]`);
      filters.push(`[0:a][ducked]amix=inputs=2:duration=first:dropout_transition=2[outa]`);
    }
  } else if (hasBgm) {
    filters.push(`[0:a]volume=${Math.max(0, Number.isFinite(Number(bgmVolume)) ? Number(bgmVolume) : 0.65).toFixed(2)},afade=t=in:st=0:d=${safeFadeIn},afade=t=out:st=${safeFadeOutStart.toFixed(2)}:d=${Math.max(0, Number(fadeOutSec) || 0)}[outa]`);
  } else if (hasDialogue) {
    if (slotAlignment && slotAlignment.filter) {
      filters.push(slotAlignment.filter);
      filters.push(`[outa_raw]afade=t=in:st=0:d=${safeFadeIn},afade=t=out:st=${safeFadeOutStart.toFixed(2)}:d=${Math.max(0, Number(fadeOutSec) || 0)}[outa]`);
    } else {
      filters.push(`[0:a]afade=t=in:st=0:d=${safeFadeIn},afade=t=out:st=${safeFadeOutStart.toFixed(2)}:d=${Math.max(0, Number(fadeOutSec) || 0)}[outa]`);
    }
  } else if (slotAlignment && slotAlignment.filter) {
    filters.push(slotAlignment.filter.replace(/\[outa_raw\]$/, '[outa]'));
  }

  let subtitleFilter = null;
  if (srtPath) {
    subtitleFilter = `subtitles='${escapeSrtPathForFfmpeg(srtPath)}'`;
    filters.push(subtitleFilter);
  }

  // 超限时不硬切台词：清空 trimArgs 避免上游 -t 截断对白
  const trimArgs = slotAlignment && slotAlignment.overLimit && slotAlignment.preserveFullDialogue
    ? []
    : (safeDuration ? ['-t', String(safeDuration)] : []);

  return {
    filterComplex: filters.join(';'),
    subtitleFilter,
    fadeOutStart: safeFadeOutStart,
    durationSec: safeDuration,
    trimArgs,
    ...(slotAlignment ? { slotAlignment, warnings } : {}),
  };
}

export function buildFfmpegTrimArgs(targetDurationSec) {
  const n = Number(targetDurationSec);
  if (!Number.isFinite(n) || n <= 0) return [];
  return ['-t', String(Number(n.toFixed(3)))];
}
