import { escapeSrtPathForFfmpeg } from './securityR2.mjs';

/**
 * 构建多轨音频 FFmpeg filter_complex（支持 A1 对白侧链闪避 A2 BGM + 安全 afade 钳制 + SRT 转义）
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
  const safeFadeIn = Math.max(0, Number(fadeInSec) || 0);
  const safeFadeOutStart = Math.max(0, (Number(totalDurationSec) || 0) - Math.max(0, Number(fadeOutSec) || 0));

  if (hasDialogue && hasBgm) {
    filters.push(`[1:a]volume=${Math.max(0, Number.isFinite(Number(bgmVolume)) ? Number(bgmVolume) : 0.65).toFixed(2)},afade=t=in:st=0:d=${safeFadeIn},afade=t=out:st=${safeFadeOutStart.toFixed(2)}:d=${Math.max(0, Number(fadeOutSec) || 0)}[bgm]`);
    filters.push(`[bgm][0:a]sidechaincompress=threshold=0.05:ratio=${duckRatio}:attack=20:release=250[ducked]`);
    filters.push(`[0:a][ducked]amix=inputs=2:duration=first:dropout_transition=2[outa]`);
  } else if (hasBgm) {
    filters.push(`[0:a]volume=${Math.max(0, Number.isFinite(Number(bgmVolume)) ? Number(bgmVolume) : 0.65).toFixed(2)},afade=t=in:st=0:d=${safeFadeIn},afade=t=out:st=${safeFadeOutStart.toFixed(2)}:d=${Math.max(0, Number(fadeOutSec) || 0)}[outa]`);
  } else if (hasDialogue) {
    filters.push(`[0:a]afade=t=in:st=0:d=${safeFadeIn},afade=t=out:st=${safeFadeOutStart.toFixed(2)}:d=${Math.max(0, Number(fadeOutSec) || 0)}[outa]`);
  }

  let subtitleFilter = null;
  if (srtPath) {
    subtitleFilter = `subtitles='${escapeSrtPathForFfmpeg(srtPath)}'`;
    filters.push(subtitleFilter);
  }
  const rawTarget = Number(opts.targetDurationSec ?? (Number(totalDurationSec) > 0 ? totalDurationSec : 0));
  const safeDuration = Number.isFinite(rawTarget) && rawTarget > 0 ? Number(rawTarget.toFixed(3)) : null;
  const trimArgs = safeDuration ? ['-t', String(safeDuration)] : [];
  return {
    filterComplex: filters.join(';'),
    subtitleFilter,
    fadeOutStart: safeFadeOutStart,
    durationSec: safeDuration,
    trimArgs,
  };
}

export function buildFfmpegTrimArgs(targetDurationSec) {
  const n = Number(targetDurationSec);
  if (!Number.isFinite(n) || n <= 0) return [];
  return ['-t', String(Number(n.toFixed(3)))];
}
