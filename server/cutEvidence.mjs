/**
 * Cut-point and dual-version review evidence.
 *
 * Three functional pieces, all evidence-only:
 *   1. buildCutPreviewPlan — for every cut point, the timestamps of the
 *      3 frames before the cut and the 3 frames after it.
 *   2. runCutPreview — real ffmpeg frame extraction tiled into one
 *      6-frame strip per cut (3 out / 3 in) plus a combined contact
 *      sheet. Fails closed when ffmpeg or the input file is missing;
 *      never fabricates placeholder frames.
 *   3. buildDualComparePlan — aligns the current final cut against the
 *      previous version segment by segment (added / removed / modified /
 *      unchanged), with total duration delta and per-segment sync
 *      offsets, and maps current-timeline cut points onto the previous
 *      timeline.
 *
 * Nothing here approves anything: every result carries
 * `approved: false`, `autoApproved: false` and
 * `verdict: 'needs_human_review'`. A human reviewer decides; these
 * plans and images are only the evidence they look at.
 *
 * Paths passed to runCutPreview are expected to have been validated by
 * the caller (project scoping, traversal, symlinks). This module still
 * does basic checks (existence, file type, extension, output leaf
 * symlinks) and only runs a trusted ffmpeg binary ('ffmpeg' or the
 * operator-configured FFMPEG_PATH), mirroring triImageDiagnostics.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  resolveTrustedMediaBinary,
  hasUntrustedExplicitBinary,
} from './securityR2.mjs';

const execFileAsync = promisify(execFile);

// Operator-configured FFMPEG_PATH may point at a JS shim; only that
// env-trusted path (never a request-supplied bin) may run via
// process.execPath, mirroring triImageDiagnostics / episodeQc.
function execTrustedBinary(bin, args, opts) {
  const envTrusted = typeof process.env.FFMPEG_PATH === 'string'
    && process.env.FFMPEG_PATH.trim() !== ''
    && process.env.FFMPEG_PATH.trim() === bin;
  if (envTrusted && /\.(?:js|mjs|cjs)$/i.test(bin)) {
    return execFileAsync(process.execPath, [bin, ...args], opts);
  }
  return execFileAsync(bin, args, opts);
}

export const CUT_PREVIEW_FRAMES_PER_SIDE = 3;
export const CUT_PREVIEW_MAX_CUTS = 64;
export const CUT_PREVIEW_DEFAULT_FPS = 24;

const VIDEO_EXT_SET = new Set(['.mp4', '.m4v', '.mov', '.webm', '.mkv']);
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const NO_APPROVAL = Object.freeze({
  approved: false,
  autoApproved: false,
  requiresHumanReview: true,
  decision: null,
  evidenceOnly: true,
});

function fail(status, error, extra = {}) {
  return { ok: false, status, error, verdict: 'needs_human_review', ...NO_APPROVAL, ...extra };
}

function round3(n) {
  return Number.isFinite(n) ? Number(n.toFixed(3)) : null;
}

function round6(n) {
  return Number.isFinite(n) ? Number(n.toFixed(6)) : null;
}

function evenClamp(value, min, max) {
  const clamped = Math.min(max, Math.max(min, Math.round(value)));
  return clamped % 2 === 0 ? clamped : clamped + 1;
}

/**
 * Normalize a cuts list. Each entry is either a number (seconds on the
 * current timeline) or an object carrying one of
 * atSec/timeSec/timestampSec/cutSec/currentSec/sec, plus optional
 * id/label and, for dual compare, previousSec.
 */
function normalizeCuts(cuts) {
  if (cuts === undefined || cuts === null) return { ok: true, list: [] };
  if (!Array.isArray(cuts)) return { ok: false, error: 'INVALID_CUTS' };
  const list = [];
  for (let i = 0; i < cuts.length; i += 1) {
    const raw = cuts[i];
    let cutSec;
    let id = null;
    let label = null;
    let previousSec = null;
    if (typeof raw === 'number' || typeof raw === 'string') {
      cutSec = Number(raw);
    } else if (raw && typeof raw === 'object') {
      cutSec = Number(
        raw.atSec ?? raw.timeSec ?? raw.timestampSec ?? raw.cutSec
        ?? raw.currentSec ?? raw.sec,
      );
      id = raw.id ?? raw.cutId ?? null;
      label = raw.label ?? raw.title ?? null;
      const prev = Number(raw.previousSec ?? raw.previousAtSec);
      previousSec = Number.isFinite(prev) ? prev : null;
    } else {
      return { ok: false, error: 'INVALID_CUT', detail: `cuts[${i}] is not a number or object` };
    }
    if (!Number.isFinite(cutSec)) {
      return { ok: false, error: 'INVALID_CUT', detail: `cuts[${i}] has no finite timestamp` };
    }
    list.push({
      cutSec: round6(cutSec),
      originalIndex: i,
      id: id === null || id === undefined ? null : String(id),
      label: label === null || label === undefined ? null : String(label),
      previousSec: previousSec === null ? null : round6(previousSec),
    });
  }
  return { ok: true, list };
}

/**
 * Timestamp plan for cut-point previews: 3 frames before each cut and
 * 3 frames after it. Frame offsets are -3/-2/-1 (last frames of the
 * outgoing shot) and 0/+1/+2 (first frames of the incoming shot),
 * i.e. six consecutive frames straddling the boundary at cutSec.
 *
 * Timestamps are clamped into [0, durationSec - 1/fps] (the last real
 * frame start); clamped frames keep their requested timestamp and are
 * flagged, so a reviewer can see the preview hit the clip edge instead
 * of silently showing a duplicate as if it were distinct evidence.
 */
export function buildCutPreviewPlan(input = {}) {
  const opts = input && typeof input === 'object' ? input : {};
  const durationSec = Number(opts.durationSec ?? opts.duration);
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    return fail(400, 'INVALID_DURATION', { detail: 'durationSec must be a positive number' });
  }

  let fps = Number(opts.fps);
  let fpsAssumed = false;
  if (opts.fps === undefined || opts.fps === null || opts.fps === '') {
    fps = CUT_PREVIEW_DEFAULT_FPS;
    fpsAssumed = true;
  } else if (!Number.isFinite(fps) || fps <= 0 || fps > 240) {
    return fail(400, 'INVALID_FPS', { detail: 'fps must be in (0, 240]' });
  }

  const normalized = normalizeCuts(opts.cuts);
  if (!normalized.ok) return fail(400, normalized.error, { detail: normalized.detail });
  if (normalized.list.length > CUT_PREVIEW_MAX_CUTS) {
    return fail(400, 'TOO_MANY_CUTS', {
      detail: `at most ${CUT_PREVIEW_MAX_CUTS} cut points per preview`,
      cutCount: normalized.list.length,
    });
  }

  const frameIntervalSec = 1 / fps;
  const lastFrameStartSec = Math.max(0, durationSec - frameIntervalSec);
  const issues = [];
  if (fpsAssumed) {
    issues.push({
      code: 'FPS_ASSUMED', severity: 'info',
      message: `fps not supplied; assumed ${CUT_PREVIEW_DEFAULT_FPS}`,
    });
  }
  if (normalized.list.length === 0) {
    issues.push({
      code: 'NO_CUTS', severity: 'info',
      message: 'no cut points supplied; plan is empty',
    });
  }

  const sorted = [...normalized.list].sort(
    (a, b) => (a.cutSec - b.cutSec) || (a.originalIndex - b.originalIndex),
  );
  const seenCutSecs = new Set();

  const cuts = sorted.map((cut, cutIndex) => {
    const duplicate = seenCutSecs.has(cut.cutSec);
    seenCutSecs.add(cut.cutSec);
    const outOfRange = cut.cutSec < 0 || cut.cutSec > durationSec;
    if (outOfRange) {
      issues.push({
        code: 'CUT_OUT_OF_RANGE', severity: 'warning',
        message: `cut at ${cut.cutSec}s is outside [0, ${round3(durationSec)}s]; frames clamped`,
        detail: { cutIndex, cutSec: cut.cutSec },
      });
    }
    if (duplicate) {
      issues.push({
        code: 'DUPLICATE_CUT', severity: 'warning',
        message: `duplicate cut at ${cut.cutSec}s`,
        detail: { cutIndex, cutSec: cut.cutSec },
      });
    }

    const frames = [];
    for (let offset = -CUT_PREVIEW_FRAMES_PER_SIDE; offset < CUT_PREVIEW_FRAMES_PER_SIDE; offset += 1) {
      const requested = cut.cutSec + offset * frameIntervalSec;
      const clampedValue = Math.min(lastFrameStartSec, Math.max(0, requested));
      frames.push({
        side: offset < 0 ? 'before' : 'after',
        frameOffset: offset,
        // Position within its side: before = -3..-1, after = 0..2.
        positionInSide: offset < 0 ? offset + CUT_PREVIEW_FRAMES_PER_SIDE : offset,
        requestedTimestampSec: round6(requested),
        timestampSec: round6(clampedValue),
        clamped: Math.abs(clampedValue - requested) > 1e-9,
      });
    }

    return {
      cutIndex,
      originalIndex: cut.originalIndex,
      id: cut.id,
      label: cut.label,
      cutSec: cut.cutSec,
      outOfRange,
      duplicate,
      frames,
      beforeTimestampsSec: frames.filter((f) => f.side === 'before').map((f) => f.timestampSec),
      afterTimestampsSec: frames.filter((f) => f.side === 'after').map((f) => f.timestampSec),
      timestampsSec: frames.map((f) => f.timestampSec),
      hasClampedFrames: frames.some((f) => f.clamped),
    };
  });

  return {
    ok: true,
    status: 200,
    kind: 'cut_preview_plan',
    durationSec: round6(durationSec),
    fps: round3(fps),
    fpsAssumed,
    frameIntervalSec: round6(frameIntervalSec),
    framesPerSide: CUT_PREVIEW_FRAMES_PER_SIDE,
    framesPerCut: CUT_PREVIEW_FRAMES_PER_SIDE * 2,
    cutCount: cuts.length,
    cuts,
    issues,
    verdict: 'needs_human_review',
    ...NO_APPROVAL,
  };
}

function verifyPng(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const buf = fs.readFileSync(filePath);
  if (buf.length <= PNG_SIGNATURE.length) return null;
  if (!buf.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return null;
  return {
    bytes: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

async function binaryAvailable(bin, timeoutMs) {
  try {
    await execTrustedBinary(bin, ['-version'], {
      timeout: Math.min(timeoutMs, 10000),
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Probe duration / dimensions / fps with ffmpeg itself (`ffmpeg -i`
 * prints stream info to stderr and exits non-zero without an output;
 * that is expected and parsed, not treated as failure).
 */
async function probeWithFfmpeg(ffmpegBin, videoPath, timeoutMs) {
  let stderr = '';
  try {
    const res = await execTrustedBinary(ffmpegBin, ['-hide_banner', '-i', videoPath], {
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    stderr = String(res.stderr || '');
  } catch (err) {
    if (err && err.code === 'ENOENT') throw err;
    stderr = String(err?.stderr || '');
  }
  const durationMatch = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const durationSec = durationMatch
    ? Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3])
    : null;
  const videoLine = stderr.split('\n').find((line) => /Stream #.*Video:/.test(line)) || '';
  const dimMatch = videoLine.match(/(\d{2,5})x(\d{2,5})/);
  const fpsMatch = videoLine.match(/(\d+(?:\.\d+)?)\s*fps/);
  return {
    durationSec: Number.isFinite(durationSec) && durationSec > 0 ? durationSec : null,
    width: dimMatch ? Number(dimMatch[1]) : null,
    height: dimMatch ? Number(dimMatch[2]) : null,
    fps: fpsMatch ? Number(fpsMatch[1]) : null,
  };
}

/**
 * Extract one frame per timestamp and tile them into a single PNG.
 * Every input is a separate `-ss <t> -i <video>` seek, so each cell is
 * a real decoded frame at its stated timestamp. One retry caps picks
 * a frame and a half before the tail (VFR tails / rounded durations
 * can make a seek past the final frame decode nothing); the retry
 * reports the timestamps actually used.
 */
async function renderTiledPng(ffmpegBin, videoPath, timestamps, layout, cell, outTmpPath, timeoutMs, tailCapSec) {
  const attempts = [timestamps];
  if (Number.isFinite(tailCapSec)) {
    const capped = timestamps.map((t) => round6(Math.min(t, Math.max(0, tailCapSec))));
    if (capped.some((t, i) => t !== timestamps[i])) attempts.push(capped);
  }
  let lastError = null;
  for (const used of attempts) {
    const args = ['-hide_banner', '-nostats', '-y'];
    for (const t of used) {
      args.push('-ss', t.toFixed(6), '-i', videoPath);
    }
    const filter = [
      `scale=${cell.width}:${cell.height}:force_original_aspect_ratio=decrease:flags=lanczos`,
      `pad=${cell.width}:${cell.height}:(ow-iw)/2:(oh-ih)/2:color=black`,
      'setsar=1',
    ].join(',');
    const chains = used.map((_, i) => `[${i}:v]${filter}[c${i}]`);
    const labels = used.map((_, i) => `[c${i}]`).join('');
    const positions = [];
    for (let row = 0; row < layout.rows; row += 1) {
      for (let col = 0; col < layout.columns; col += 1) {
        positions.push(`${col * cell.width}_${row * cell.height}`);
      }
    }
    chains.push(`${labels}xstack=inputs=${used.length}:layout=${positions.join('|')}[out]`);
    args.push(
      '-filter_complex', chains.join(';'),
      '-map', '[out]',
      '-frames:v', '1',
      '-c:v', 'png',
      outTmpPath,
    );
    try {
      await execTrustedBinary(ffmpegBin, args, {
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      });
      if (verifyPng(outTmpPath)) return used;
      lastError = new Error('tiled PNG missing or invalid');
    } catch (err) {
      if (err && err.code === 'ENOENT') throw err;
      lastError = err;
    }
  }
  throw lastError || new Error('tiled PNG generation failed');
}

/**
 * Run a cut-point preview on a caller-validated video path.
 *
 * opts: { videoPath, outputDir, cuts, fps, ffmpegBin,
 *         durationSec (optional override; otherwise probed),
 *         timeoutMs }
 *
 * Writes cut-NNN-preview.png (6 frames: 3 before | 3 after) per cut
 * and cut-preview-contact-sheet.png (one row per cut) into outputDir.
 * Fail-closed: missing file, missing/untrusted ffmpeg, unknown
 * duration, or a failed extraction returns an explicit error and
 * publishes no images.
 */
export async function runCutPreview(input = {}) {
  const opts = input && typeof input === 'object' ? input : {};
  const { videoPath, outputDir } = opts;

  // Basic path checks (caller owns project scoping / traversal policy).
  if (typeof videoPath !== 'string' || !videoPath.trim() || videoPath.includes('\0')) {
    return fail(400, 'INVALID_VIDEO_PATH');
  }
  if (typeof outputDir !== 'string' || !outputDir.trim() || outputDir.includes('\0')) {
    return fail(400, 'INVALID_OUTPUT_DIR');
  }
  if (!VIDEO_EXT_SET.has(path.extname(videoPath).toLowerCase())) {
    return fail(400, 'UNSUPPORTED_VIDEO_EXTENSION', { videoPath });
  }
  let videoStat;
  try {
    videoStat = fs.statSync(videoPath);
  } catch {
    return fail(404, 'INPUT_FILE_NOT_FOUND', {
      detail: 'video file does not exist; no preview images were fabricated',
      videoPath,
    });
  }
  if (!videoStat.isFile() || videoStat.size <= 0) {
    return fail(400, 'INVALID_VIDEO_FILE', { videoPath });
  }
  try {
    const outStat = fs.statSync(outputDir);
    if (!outStat.isDirectory()) return fail(400, 'INVALID_OUTPUT_DIR', { outputDir });
  } catch {
    // Missing output dir is created later, only after every fail-closed
    // check has passed, so a failed run leaves nothing behind.
  }

  const normalized = normalizeCuts(opts.cuts);
  if (!normalized.ok) return fail(400, normalized.error, { detail: normalized.detail });
  if (normalized.list.length === 0) {
    return fail(400, 'NO_CUTS', { detail: 'at least one cut point is required' });
  }
  if (normalized.list.length > CUT_PREVIEW_MAX_CUTS) {
    return fail(400, 'TOO_MANY_CUTS', { cutCount: normalized.list.length });
  }

  // Fail closed on untrusted or missing ffmpeg — no placeholder output.
  if (hasUntrustedExplicitBinary(opts.ffmpegBin, 'ffmpeg')) {
    return fail(503, 'FFMPEG_NOT_AVAILABLE', { detail: 'untrusted explicit ffmpeg binary rejected' });
  }
  const ffmpegBin = resolveTrustedMediaBinary(opts.ffmpegBin, 'ffmpeg');
  const rawTimeout = Number(opts.timeoutMs ?? 60000);
  const timeoutMs = Number.isFinite(rawTimeout)
    ? Math.min(300000, Math.max(1000, Math.floor(rawTimeout))) : 60000;

  if (!(await binaryAvailable(ffmpegBin, timeoutMs))) {
    return fail(503, 'FFMPEG_NOT_AVAILABLE', {
      detail: 'ffmpeg binary not available; cut preview cannot run and no images were fabricated',
    });
  }

  let probe;
  try {
    probe = await probeWithFfmpeg(ffmpegBin, videoPath, timeoutMs);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return fail(503, 'FFMPEG_NOT_AVAILABLE', { detail: 'ffmpeg binary not available; no images were fabricated' });
    }
    return fail(500, 'FFMPEG_PROBE_FAILED', {
      detail: String(err?.stderr || err?.message || err).slice(0, 500),
    });
  }
  const durationSec = Number(opts.durationSec ?? opts.duration) > 0
    ? Number(opts.durationSec ?? opts.duration)
    : probe.durationSec;
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    return fail(400, 'INVALID_VIDEO_STREAM', {
      detail: 'could not determine video duration; refusing to guess frame timestamps',
      videoPath,
    });
  }
  const fps = opts.fps !== undefined && opts.fps !== null && opts.fps !== ''
    ? opts.fps
    : (probe.fps ?? undefined);

  const plan = buildCutPreviewPlan({ durationSec, cuts: opts.cuts, fps });
  if (!plan.ok) return plan;

  const aspect = probe.width && probe.height ? probe.height / probe.width : 9 / 16;
  const cell = { width: 160, height: evenClamp(160 * aspect, 90, 284) };
  const tailCapSec = durationSec - 1.5 / plan.fps;

  fs.mkdirSync(outputDir, { recursive: true });

  const stamp = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const tmpPaths = [];
  const pending = [];
  try {
    for (const cut of plan.cuts) {
      const fileName = `cut-${String(cut.cutIndex + 1).padStart(3, '0')}-preview.png`;
      const finalPath = path.join(outputDir, fileName);
      // Never write through a pre-existing leaf symlink.
      try {
        if (fs.lstatSync(finalPath).isSymbolicLink()) {
          return fail(403, 'PATH_TRAVERSAL_BLOCKED', { detail: `${fileName} is a symlink` });
        }
      } catch { /* does not exist yet */ }
      const tmpPath = `${finalPath}.tmp.${stamp}.png`;
      tmpPaths.push(tmpPath);
      const usedTimestamps = await renderTiledPng(
        ffmpegBin, videoPath, cut.timestampsSec,
        { columns: plan.framesPerCut, rows: 1 },
        cell, tmpPath, timeoutMs, tailCapSec,
      );
      const verified = verifyPng(tmpPath);
      if (!verified
        || verified.width !== cell.width * plan.framesPerCut
        || verified.height !== cell.height) {
        return fail(500, 'CUT_PREVIEW_GENERATION_FAILED', {
          detail: `${fileName} did not produce a valid ${cell.width * plan.framesPerCut}x${cell.height} PNG`,
        });
      }
      pending.push({
        kind: 'cut_preview_strip_6',
        cutIndex: cut.cutIndex,
        originalIndex: cut.originalIndex,
        id: cut.id,
        label: cut.label,
        cutSec: cut.cutSec,
        path: finalPath,
        fileName,
        bytes: verified.bytes,
        sha256: verified.sha256,
        width: verified.width,
        height: verified.height,
        cellWidth: cell.width,
        cellHeight: cell.height,
        columns: plan.framesPerCut,
        rows: 1,
        framesPerSide: plan.framesPerSide,
        timestampsSec: usedTimestamps,
        beforeTimestampsSec: usedTimestamps.slice(0, plan.framesPerSide),
        afterTimestampsSec: usedTimestamps.slice(plan.framesPerSide),
        plannedTimestampsSec: cut.timestampsSec,
        hasClampedFrames: cut.hasClampedFrames,
        _tmpPath: tmpPath,
      });
    }

    // Combined contact sheet: one row per cut, same 3|3 layout.
    const sheetName = 'cut-preview-contact-sheet.png';
    const sheetPath = path.join(outputDir, sheetName);
    try {
      if (fs.lstatSync(sheetPath).isSymbolicLink()) {
        return fail(403, 'PATH_TRAVERSAL_BLOCKED', { detail: `${sheetName} is a symlink` });
      }
    } catch { /* does not exist yet */ }
    const sheetTmpPath = `${sheetPath}.tmp.${stamp}.png`;
    tmpPaths.push(sheetTmpPath);
    const sheetTimestamps = pending.flatMap((strip) => strip.timestampsSec);
    const sheetUsed = await renderTiledPng(
      ffmpegBin, videoPath, sheetTimestamps,
      { columns: plan.framesPerCut, rows: pending.length },
      cell, sheetTmpPath, timeoutMs, tailCapSec,
    );
    const sheetVerified = verifyPng(sheetTmpPath);
    if (!sheetVerified
      || sheetVerified.width !== cell.width * plan.framesPerCut
      || sheetVerified.height !== cell.height * pending.length) {
      return fail(500, 'CUT_PREVIEW_GENERATION_FAILED', {
        detail: `${sheetName} did not produce a valid PNG`,
      });
    }
    const contactSheet = {
      kind: 'cut_preview_contact_sheet',
      path: sheetPath,
      fileName: sheetName,
      bytes: sheetVerified.bytes,
      sha256: sheetVerified.sha256,
      width: sheetVerified.width,
      height: sheetVerified.height,
      cellWidth: cell.width,
      cellHeight: cell.height,
      columns: plan.framesPerCut,
      rows: pending.length,
      framesPerSide: plan.framesPerSide,
      timestampsSec: sheetUsed,
      _tmpPath: sheetTmpPath,
    };

    // Everything verified: publish atomically, no partial evidence.
    for (const item of [...pending, contactSheet]) {
      try {
        if (fs.lstatSync(item.path).isSymbolicLink()) {
          return fail(403, 'PATH_TRAVERSAL_BLOCKED', { detail: `${item.fileName} is a symlink` });
        }
      } catch { /* does not exist yet */ }
      fs.renameSync(item._tmpPath, item.path);
      delete item._tmpPath;
    }

    return {
      ok: true,
      status: 200,
      kind: 'cut_preview',
      videoPath,
      outputDir,
      source: {
        bytes: videoStat.size,
        durationSec: round3(durationSec),
        width: probe.width,
        height: probe.height,
        fps: plan.fps,
        fpsAssumed: plan.fpsAssumed,
      },
      plan,
      strips: pending,
      contactSheet,
      issues: plan.issues,
      verdict: 'needs_human_review',
      ...NO_APPROVAL,
      approval: {
        ...NO_APPROVAL,
        reason: 'Cut previews are frame evidence for human review; they never auto-approve a cut.',
      },
    };
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return fail(503, 'FFMPEG_NOT_AVAILABLE', {
        detail: 'ffmpeg binary not available; no images were fabricated',
      });
    }
    return fail(500, 'CUT_PREVIEW_GENERATION_FAILED', {
      detail: String(err?.stderr || err?.message || err).slice(0, 500),
    });
  } finally {
    for (const tmpPath of tmpPaths) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    }
  }
}

/**
 * Normalize one version descriptor for dual compare. Accepts either an
 * array of segments or { durationSec, segments|shots|clips|parts }.
 * A segment is { id|shotId|sourceId, label|title, startSec, endSec,
 * durationSec, hash|contentHash } with start/duration/end inferred
 * from neighbours and the version duration when omitted.
 */
function normalizeVersion(raw, role) {
  let durationSec = null;
  let rawSegments = [];
  if (Array.isArray(raw)) {
    rawSegments = raw;
  } else if (raw && typeof raw === 'object') {
    const d = Number(raw.durationSec ?? raw.duration ?? raw.totalDurationSec);
    durationSec = Number.isFinite(d) && d > 0 ? d : null;
    const segs = raw.segments ?? raw.shots ?? raw.clips ?? raw.parts;
    if (segs !== undefined && segs !== null) {
      if (!Array.isArray(segs)) {
        return { ok: false, error: 'INVALID_SEGMENTS', detail: `${role}.segments must be an array` };
      }
      rawSegments = segs;
    }
  } else {
    return { ok: false, error: 'INVALID_VERSION', detail: `${role} must be an object or segment array` };
  }

  const segments = [];
  let cursor = 0;
  for (let i = 0; i < rawSegments.length; i += 1) {
    const seg = rawSegments[i];
    if (!seg || typeof seg !== 'object') {
      return { ok: false, error: 'INVALID_SEGMENTS', detail: `${role}.segments[${i}] is not an object` };
    }
    const startRaw = Number(seg.startSec ?? seg.start ?? seg.atSec);
    const endRaw = Number(seg.endSec ?? seg.end);
    const durRaw = Number(seg.durationSec ?? seg.duration);
    const startSec = Number.isFinite(startRaw) ? startRaw : cursor;
    let endSec = Number.isFinite(endRaw) ? endRaw : null;
    let segDuration = Number.isFinite(durRaw) && durRaw >= 0 ? durRaw : null;
    if (endSec === null && segDuration !== null) endSec = startSec + segDuration;
    if (endSec === null) {
      // Infer from the next segment's start, else the version duration.
      const next = rawSegments[i + 1];
      const nextStart = next && typeof next === 'object'
        ? Number(next.startSec ?? next.start ?? next.atSec) : NaN;
      if (Number.isFinite(nextStart)) endSec = nextStart;
      else if (durationSec !== null) endSec = durationSec;
      else {
        return {
          ok: false, error: 'INVALID_SEGMENTS',
          detail: `${role}.segments[${i}] has no endSec/durationSec and none can be inferred`,
        };
      }
    }
    if (segDuration === null) segDuration = endSec - startSec;
    if (!Number.isFinite(startSec) || startSec < 0 || endSec < startSec || segDuration < 0) {
      return {
        ok: false, error: 'INVALID_SEGMENTS',
        detail: `${role}.segments[${i}] has invalid start/end (${startSec}..${endSec})`,
      };
    }
    const keyRaw = seg.id ?? seg.shotId ?? seg.sourceId ?? seg.segmentId
      ?? seg.label ?? seg.title ?? null;
    segments.push({
      index: i,
      id: seg.id ?? seg.shotId ?? seg.sourceId ?? seg.segmentId ?? null,
      key: keyRaw === null || keyRaw === undefined ? null : String(keyRaw),
      label: seg.label ?? seg.title ?? null,
      hash: seg.hash ?? seg.contentHash ?? null,
      startSec: round6(startSec),
      endSec: round6(endSec),
      durationSec: round6(segDuration),
    });
    cursor = endSec;
  }

  if (durationSec === null) {
    durationSec = segments.length
      ? Math.max(...segments.map((s) => s.endSec))
      : null;
  }
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    return {
      ok: false, error: 'INVALID_VERSION',
      detail: `${role} needs a positive durationSec or segments with ends`,
    };
  }
  return { ok: true, durationSec: round6(durationSec), segments };
}

function publicSegment(seg) {
  if (!seg) return null;
  return {
    index: seg.index,
    id: seg.id === null || seg.id === undefined ? null : String(seg.id),
    label: seg.label === null || seg.label === undefined ? null : String(seg.label),
    startSec: seg.startSec,
    endSec: seg.endSec,
    durationSec: seg.durationSec,
  };
}

/**
 * Align the current final cut against the previous version.
 *
 * input: { current, previous, cuts, toleranceSec }
 *   current/previous: { durationSec, segments: [{id, startSec,
 *     endSec|durationSec, label, hash}] } (or a bare segment array).
 *   cuts: cut points on the current timeline to map onto the previous
 *     timeline (a cut may also carry an explicit previousSec).
 *
 * Segments match by id/shotId/sourceId/label when any identity is
 * present, otherwise positionally. A matched pair is 'modified' when
 * its duration changes beyond toleranceSec (default 0.04s, ~1 frame
 * at 24fps) or its hash/label changes; a pure start shift caused by
 * an earlier add/remove is reported as sync offset, not modification.
 * Evidence only — identical versions still need human review.
 */
export function buildDualComparePlan(input = {}) {
  const opts = input && typeof input === 'object' ? input : {};
  const current = normalizeVersion(opts.current, 'current');
  if (!current.ok) return fail(400, current.error, { detail: current.detail });
  const previous = normalizeVersion(opts.previous, 'previous');
  if (!previous.ok) return fail(400, previous.error, { detail: previous.detail });

  const toleranceRaw = Number(opts.toleranceSec ?? opts.frameToleranceSec);
  const toleranceSec = Number.isFinite(toleranceRaw) && toleranceRaw >= 0
    ? toleranceRaw : 0.04;

  const normalizedCuts = normalizeCuts(opts.cuts);
  if (!normalizedCuts.ok) {
    return fail(400, normalizedCuts.error, { detail: normalizedCuts.detail });
  }

  const issues = [];
  for (const [role, version] of [['current', current], ['previous', previous]]) {
    for (let i = 1; i < version.segments.length; i += 1) {
      const prevSeg = version.segments[i - 1];
      const seg = version.segments[i];
      if (seg.startSec < prevSeg.endSec - toleranceSec) {
        issues.push({
          code: 'SEGMENTS_OVERLAP', severity: 'warning',
          message: `${role} segments ${i - 1} and ${i} overlap`,
          detail: { role, index: i },
        });
      } else if (seg.startSec > prevSeg.endSec + toleranceSec) {
        issues.push({
          code: 'SEGMENTS_GAP', severity: 'warning',
          message: `${role} has a gap before segment ${i}`,
          detail: { role, index: i, gapSec: round3(seg.startSec - prevSeg.endSec) },
        });
      }
    }
  }

  // --- Segment matching -------------------------------------------------
  const hasIdentity = [...current.segments, ...previous.segments]
    .some((s) => s.key !== null);
  const matchedPreviousByCurrent = new Map(); // current index -> previous segment
  const matchedPreviousIndexes = new Set();
  if (hasIdentity) {
    const queues = new Map();
    for (const seg of previous.segments) {
      if (seg.key === null) continue;
      if (!queues.has(seg.key)) queues.set(seg.key, []);
      queues.get(seg.key).push(seg);
    }
    for (const seg of current.segments) {
      if (seg.key === null) continue;
      const queue = queues.get(seg.key);
      if (queue && queue.length > 0) {
        const match = queue.shift();
        matchedPreviousByCurrent.set(seg.index, match);
        matchedPreviousIndexes.add(match.index);
      }
    }
  } else {
    const pairCount = Math.min(current.segments.length, previous.segments.length);
    for (let i = 0; i < pairCount; i += 1) {
      matchedPreviousByCurrent.set(i, previous.segments[i]);
      matchedPreviousIndexes.add(i);
    }
  }

  const rows = [];
  for (const seg of current.segments) {
    const match = matchedPreviousByCurrent.get(seg.index) || null;
    if (!match) {
      rows.push({
        status: 'added',
        current: publicSegment(seg),
        previous: null,
        durationDeltaSec: round6(seg.durationSec),
        startDeltaSec: null,
        syncOffsetSec: null,
        endDeltaSec: null,
        reasons: ['no_counterpart_in_previous'],
        _current: seg,
        _previous: null,
      });
      continue;
    }
    const durationDeltaSec = seg.durationSec - match.durationSec;
    const reasons = [];
    if (Math.abs(durationDeltaSec) > toleranceSec) reasons.push('duration_changed');
    if (seg.hash !== null && seg.hash !== undefined
      && match.hash !== null && match.hash !== undefined
      && String(seg.hash) !== String(match.hash)) {
      reasons.push('content_hash_changed');
    }
    if (seg.id !== null && seg.id !== undefined
      && seg.label !== null && seg.label !== undefined
      && match.label !== null && match.label !== undefined
      && String(seg.label) !== String(match.label)) {
      reasons.push('label_changed');
    }
    rows.push({
      status: reasons.length > 0 ? 'modified' : 'unchanged',
      current: publicSegment(seg),
      previous: publicSegment(match),
      durationDeltaSec: round6(durationDeltaSec),
      startDeltaSec: round6(seg.startSec - match.startSec),
      // Positive: this material sits later in the current version.
      syncOffsetSec: round6(seg.startSec - match.startSec),
      endDeltaSec: round6(seg.endSec - match.endSec),
      reasons,
      _current: seg,
      _previous: match,
    });
  }
  const removedRows = previous.segments
    .filter((seg) => !matchedPreviousIndexes.has(seg.index))
    .map((seg) => ({
      status: 'removed',
      current: null,
      previous: publicSegment(seg),
      durationDeltaSec: round6(-seg.durationSec),
      startDeltaSec: null,
      syncOffsetSec: null,
      endDeltaSec: null,
      reasons: ['no_counterpart_in_current'],
      _current: null,
      _previous: seg,
    }));

  // Merge removed rows into timeline order: before the first row whose
  // previous counterpart sat after the removed segment.
  const alignedSegments = [...rows];
  for (const removed of removedRows) {
    const insertAt = alignedSegments.findIndex(
      (row) => row._previous && row._previous.index > removed._previous.index,
    );
    if (insertAt === -1) alignedSegments.push(removed);
    else alignedSegments.splice(insertAt, 0, removed);
  }

  const counts = { added: 0, removed: 0, modified: 0, unchanged: 0 };
  for (const row of alignedSegments) counts[row.status] += 1;

  // --- Sync offsets -------------------------------------------------------
  const matchedRows = rows.filter((row) => row._previous);
  const syncOffsets = matchedRows.map((row) => ({
    segmentId: row.current.id,
    currentStartSec: row._current.startSec,
    previousStartSec: row._previous.startSec,
    syncOffsetSec: row.syncOffsetSec,
  }));
  const offsetChanges = [];
  for (let i = 1; i < matchedRows.length; i += 1) {
    const from = matchedRows[i - 1].syncOffsetSec;
    const to = matchedRows[i].syncOffsetSec;
    if (Math.abs(to - from) > toleranceSec) {
      offsetChanges.push({
        atCurrentSec: matchedRows[i]._current.startSec,
        atPreviousSec: matchedRows[i]._previous.startSec,
        offsetFromSec: from,
        offsetToSec: to,
        offsetDeltaSec: round6(to - from),
      });
    }
  }
  const durationDeltaSec = round6(current.durationSec - previous.durationSec);

  // --- Map current-timeline cuts onto the previous timeline -------------
  const sortedCuts = [...normalizedCuts.list].sort(
    (a, b) => (a.cutSec - b.cutSec) || (a.originalIndex - b.originalIndex),
  );
  const cutMappings = sortedCuts.map((cut, cutIndex) => {
    const base = {
      cutIndex,
      originalIndex: cut.originalIndex,
      id: cut.id,
      label: cut.label,
      currentCutSec: cut.cutSec,
      previousCutSec: null,
      syncOffsetSec: null,
      mappingStatus: 'unmapped',
      segmentStatus: null,
      segmentId: null,
    };
    if (cut.previousSec !== null) {
      return {
        ...base,
        previousCutSec: cut.previousSec,
        syncOffsetSec: round6(cut.cutSec - cut.previousSec),
        mappingStatus: 'provided',
      };
    }
    if (current.segments.length === 0) {
      return { ...base, mappingStatus: 'unmapped_no_segments' };
    }
    const containing = rows.find((row) => {
      const seg = row._current;
      return cut.cutSec >= seg.startSec
        && (cut.cutSec < seg.endSec
          || (cut.cutSec === seg.endSec && seg.endSec >= current.durationSec - toleranceSec));
    }) || null;
    if (!containing) {
      return { ...base, mappingStatus: 'unmapped_outside_segments' };
    }
    base.segmentStatus = containing.status;
    base.segmentId = containing.current.id;
    if (containing._previous) {
      const within = Math.min(
        containing._previous.durationSec,
        Math.max(0, cut.cutSec - containing._current.startSec),
      );
      const previousCutSec = round6(containing._previous.startSec + within);
      return {
        ...base,
        previousCutSec,
        syncOffsetSec: round6(cut.cutSec - previousCutSec),
        mappingStatus: 'aligned_segment',
      };
    }
    // Cut inside an added segment: no previous counterpart; report the
    // previous-timeline insertion point instead of inventing a match.
    const before = matchedRows.filter(
      (row) => row._current.index < containing._current.index,
    );
    const after = matchedRows.filter(
      (row) => row._current.index > containing._current.index,
    );
    const insertionSec = before.length
      ? before[before.length - 1]._previous.endSec
      : (after.length ? after[0]._previous.startSec : 0);
    return {
      ...base,
      previousCutSec: round6(insertionSec),
      syncOffsetSec: round6(cut.cutSec - insertionSec),
      mappingStatus: 'added_segment_insertion_point',
    };
  });

  const publicRows = alignedSegments.map(({ _current, _previous, ...row }) => row);

  return {
    ok: true,
    status: 200,
    kind: 'dual_compare_plan',
    toleranceSec,
    matchingBasis: hasIdentity ? 'segment_identity' : 'positional',
    current: {
      durationSec: current.durationSec,
      segmentCount: current.segments.length,
    },
    previous: {
      durationSec: previous.durationSec,
      segmentCount: previous.segments.length,
    },
    durationDeltaSec,
    segmentCounts: counts,
    added: publicRows.filter((r) => r.status === 'added'),
    removed: publicRows.filter((r) => r.status === 'removed'),
    modified: publicRows.filter((r) => r.status === 'modified'),
    unchanged: publicRows.filter((r) => r.status === 'unchanged'),
    alignedSegments: publicRows,
    sync: {
      initialOffsetSec: syncOffsets.length ? syncOffsets[0].syncOffsetSec : null,
      finalOffsetSec: syncOffsets.length
        ? syncOffsets[syncOffsets.length - 1].syncOffsetSec : null,
      // If both versions start at 0, the tail drift equals the total
      // duration delta; reported separately so it is never conflated
      // with a measured per-segment offset.
      tailDriftSec: durationDeltaSec,
      maxAbsSyncOffsetSec: syncOffsets.length
        ? round6(Math.max(...syncOffsets.map((s) => Math.abs(s.syncOffsetSec))))
        : null,
      offsets: syncOffsets,
      offsetChanges,
    },
    cutMappings,
    issues,
    verdict: 'needs_human_review',
    ...NO_APPROVAL,
    approval: {
      ...NO_APPROVAL,
      reason: 'Dual-version alignment is evidence for human review; it never auto-approves the current version, even when nothing changed.',
    },
  };
}
