import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { detectSystemBinary } from './core.mjs';
import { resolveSafeMediaRealpath } from './securityR2.mjs';
import { createTailFrameRelayCandidate } from '../src/core/tailFrameRelay.js';

const execFileAsync = promisify(execFile);

function parseFps(rawRate) {
  const text = String(rawRate || '').trim();
  if (!text) return 24;
  if (text.includes('/')) {
    const [num, den] = text.split('/').map(Number);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) return num / den;
  }
  const n = Number(text);
  return Number.isFinite(n) && n > 0 ? n : 24;
}

async function probeVideoMeta(videoPath) {
  const hasFfprobe = detectSystemBinary('ffprobe');
  if (!hasFfprobe) return { durationSec: null, fps: 24 };
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'stream=r_frame_rate,duration:format=duration',
      '-of', 'json',
      videoPath,
    ], { timeout: 10000 });
    const parsed = JSON.parse(stdout || '{}');
    const stream = parsed.streams?.[0] || {};
    const dur = Number(stream.duration ?? parsed.format?.duration);
    return {
      durationSec: Number.isFinite(dur) && dur > 0 ? dur : null,
      fps: parseFps(stream.r_frame_rate),
    };
  } catch {
    return { durationSec: null, fps: 24 };
  }
}

/**
 * Safely extract the last sharp PNG frame from a project video using execFile argv array (zero shell interpolation).
 * If backtrackFrames > 0, evaluates candidate frames stepping back from the end and selects the sharpest PNG.
 */
export async function extractLastSharpFrame(dataDir, {
  projectId = 'default',
  videoRelPath = '',
  outputRelPath = '',
  offsetSec = 0.08,
  backtrackFrames = 0,
  prevSegment = null,
  nextSegment = null,
  nextAssets = null,
  sourceSegmentId = '',
  sceneId = '',
  shotSize = '',
  aspectRatio = '',
  targetAspectRatio = '',
  strictAssetCount = false,
  hardCap,
  forceBreak = false,
} = {}) {
  const normalizedVideoRel = String(videoRelPath || '').trim().replace(/^media[\\/]/, '');
  const inCheck = resolveSafeMediaRealpath(dataDir, projectId, normalizedVideoRel);
  if (!inCheck.ok) return { ok: false, status: 400, error: inCheck.error };

  const rawOutRel = String(outputRelPath || '').trim().replace(/^media[\\/]/, '');
  const safeOutRel = rawOutRel
    || `${path.basename(normalizedVideoRel, path.extname(normalizedVideoRel))}_last_frame.png`;
  const outCheck = resolveSafeMediaRealpath(dataDir, projectId, safeOutRel);
  if (!outCheck.ok) return { ok: false, status: 400, error: outCheck.error };

  const baseSegId = String(sourceSegmentId || path.basename(normalizedVideoRel, path.extname(normalizedVideoRel)) || 'prev_segment').trim();
  const resolvedPrev = {
    id: baseSegId,
    ...(sceneId ? { sceneId } : {}),
    ...(shotSize ? { shotSize } : {}),
    ...(aspectRatio ? { aspectRatio } : {}),
    ...(prevSegment && typeof prevSegment === 'object' ? prevSegment : {}),
  };
  const resolvedNext = nextSegment && typeof nextSegment === 'object'
    ? nextSegment
    : {
        id: `${resolvedPrev.id || baseSegId}_next`,
        ...(resolvedPrev.sceneId ? { sceneId: resolvedPrev.sceneId } : {}),
        ...(resolvedPrev.location ? { location: resolvedPrev.location } : {}),
        ...(resolvedPrev.time || resolvedPrev.timeOfDay ? { time: resolvedPrev.time || resolvedPrev.timeOfDay } : {}),
        shotSize: resolvedPrev.endShotSize || resolvedPrev.shotSize || '近景',
        ...(targetAspectRatio || resolvedPrev.aspectRatio ? { aspectRatio: targetAspectRatio || resolvedPrev.aspectRatio } : {}),
      };
  const candidateOpts = {
    nextAssets: Array.isArray(nextAssets) ? nextAssets : (Array.isArray(resolvedNext.assets) ? resolvedNext.assets : []),
    targetAspectRatio: String(targetAspectRatio || resolvedNext.aspectRatio || resolvedPrev.aspectRatio || '').trim(),
    strictAssetCount: strictAssetCount === true,
    hardCap,
    forceBreak: forceBreak === true,
  };
  const attachBlocked = (status, error) => {
    const relayCandidate = createTailFrameRelayCandidate({ ok: false, status, error }, resolvedPrev, resolvedNext, candidateOpts);
    return { ok: false, status, error, relayCandidate };
  };

  if (!detectSystemBinary('ffmpeg')) {
    return attachBlocked(503, 'FFMPEG_UNAVAILABLE');
  }
  if (!fs.existsSync(inCheck.path)) {
    return attachBlocked(404, 'VIDEO_NOT_FOUND');
  }
  const stat = fs.statSync(inCheck.path);
  if (stat.size === 0) {
    return attachBlocked(400, 'VIDEO_EMPTY');
  }

  fs.mkdirSync(path.dirname(outCheck.path), { recursive: true });

  const meta = await probeVideoMeta(inCheck.path);
  const safeOffset = Math.max(0.01, Math.min(30, Number(offsetSec) || 0.08));
  const safeBacktrack = Math.max(0, Math.min(10, Math.floor(Number(backtrackFrames) || 0)));
  const frameStep = 1 / Math.max(1, meta.fps || 24);

  const candidates = [];
  const tempFiles = [];

  try {
    const attempts = safeBacktrack > 0 ? safeBacktrack + 1 : 1;
    for (let i = 0; i < attempts; i += 1) {
      const baseOffset = Math.max(safeOffset, frameStep * 1.1);
      const targetOffset = baseOffset + i * frameStep;
      const tmpOut = i === 0 && attempts === 1
        ? outCheck.path
        : `${outCheck.path}.cand${i}.png`;
      if (tmpOut !== outCheck.path) tempFiles.push(tmpOut);

      const args = meta.durationSec && meta.durationSec > targetOffset
        ? ['-y', '-ss', (meta.durationSec - targetOffset).toFixed(3), '-i', inCheck.path, '-frames:v', '1', '-q:v', '2', tmpOut]
        : ['-y', '-sseof', `-${targetOffset.toFixed(3)}`, '-i', inCheck.path, '-frames:v', '1', '-q:v', '2', tmpOut];

      try {
        await execFileAsync('ffmpeg', args, { timeout: 15000 });
        if (fs.existsSync(tmpOut)) {
          const outSize = fs.statSync(tmpOut).size;
          if (outSize > 0) {
            candidates.push({
              path: tmpOut,
              size: outSize,
              timestampSec: meta.durationSec ? Number(Math.max(0, meta.durationSec - targetOffset).toFixed(3)) : null,
              offsetSec: Number(targetOffset.toFixed(3)),
            });
          }
        }
      } catch {
        // Skip failed candidate seek and continue fallback
      }
    }

    if (candidates.length === 0) {
      return attachBlocked(500, 'FRAME_EXTRACTION_FAILED');
    }

    // Pick largest lossless PNG as sharpness/entropy proxy when multiple frames sampled
    candidates.sort((a, b) => b.size - a.size);
    const best = candidates[0];
    if (best.path !== outCheck.path) {
      fs.renameSync(best.path, outCheck.path);
    }

    const relMedia = safeOutRel.replace(/^\/+/, '');
    const extraction = {
      ok: true,
      status: 200,
      projectId,
      outputPath: outCheck.path,
      relPath: `media/${relMedia}`,
      outputRelPath: relMedia,
      frameRelPath: `media/${relMedia}`,
      mediaUrl: `/api/media/${projectId}/${relMedia}`,
      size: best.size,
      bytes: best.size,
      timestampSec: best.timestampSec,
      offsetSec: best.offsetSec,
      candidatesChecked: candidates.length,
    };
    const relayCandidate = createTailFrameRelayCandidate(extraction, resolvedPrev, resolvedNext, candidateOpts);
    return {
      ...extraction,
      relayCandidate,
    };
  } finally {
    for (const f of tempFiles) {
      if (f !== outCheck.path && fs.existsSync(f)) {
        try { fs.unlinkSync(f); } catch {}
      }
    }
  }
}
