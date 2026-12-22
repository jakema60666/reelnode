import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { detectSystemBinary } from './core.mjs';
import { resolveSafeMediaRealpath } from './securityR2.mjs';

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
} = {}) {
  const normalizedVideoRel = String(videoRelPath || '').trim().replace(/^media[\\/]/, '');
  const inCheck = resolveSafeMediaRealpath(dataDir, projectId, normalizedVideoRel);
  if (!inCheck.ok) return { ok: false, status: 400, error: inCheck.error };

  const rawOutRel = String(outputRelPath || '').trim().replace(/^media[\\/]/, '');
  const safeOutRel = rawOutRel
    || `${path.basename(normalizedVideoRel, path.extname(normalizedVideoRel))}_last_frame.png`;
  const outCheck = resolveSafeMediaRealpath(dataDir, projectId, safeOutRel);
  if (!outCheck.ok) return { ok: false, status: 400, error: outCheck.error };

  if (!detectSystemBinary('ffmpeg')) {
    return { ok: false, status: 503, error: 'FFMPEG_UNAVAILABLE' };
  }
  if (!fs.existsSync(inCheck.path)) {
    return { ok: false, status: 404, error: 'VIDEO_NOT_FOUND' };
  }
  const stat = fs.statSync(inCheck.path);
  if (stat.size === 0) {
    return { ok: false, status: 400, error: 'VIDEO_EMPTY' };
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
      return { ok: false, status: 500, error: 'FRAME_EXTRACTION_FAILED' };
    }

    // Pick largest lossless PNG as sharpness/entropy proxy when multiple frames sampled
    candidates.sort((a, b) => b.size - a.size);
    const best = candidates[0];
    if (best.path !== outCheck.path) {
      fs.renameSync(best.path, outCheck.path);
    }

    const relMedia = safeOutRel.replace(/^\/+/, '');
    return {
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
  } finally {
    for (const f of tempFiles) {
      if (f !== outCheck.path && fs.existsSync(f)) {
        try { fs.unlinkSync(f); } catch {}
      }
    }
  }
}
