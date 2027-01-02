import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  createOrder,
  planImages,
  acceptResult,
  finishOrder,
  proposeBridgeTask,
  findOrderTask,
  collectOrderVoiceCandidateUrls,
  extractTaskDialogueLines,
  collectOrderVoiceArtifacts,
} from '../../src/core/orderPipeline.js';
import {
  ALLOWED_TTS_ENGINES,
  probeAudioDetailsSync,
  resolveVoiceReferenceFile,
  synthesizeVoiceTts,
  verifyVoiceReferenceAudio,
} from '../voicePipeline.mjs';
import {
  compileSketchStoryboard,
  renderSketchStoryboardSvg,
} from '../../src/core/storyboardSheet.js';
import { renderPrevisMp4 } from '../previsRender.mjs';
import { runTriImageDiagnostics } from '../triImageDiagnostics.mjs';
import { buildDualComparePlan, runCutPreview } from '../cutEvidence.mjs';
import { checkFinalQc } from '../../src/core/dispatchGates.js';
import { buildVlmEvidencePackage } from '../../src/core/vlmEvidence.js';
import { authorizeProjectWrite, normalizeRegistry } from '../../src/core/projectCenter.js';
import {
  assertSafeSegment as defaultAssertSafeSegment,
  checkSymlinkEscape,
  readJsonStrictSync,
  writeJsonAtomicSync,
} from '../securityR2.mjs';
import { withProjectLock } from '../concurrency.mjs';
import {
  buildEpisodeStitchArgs,
  hasFtypHeader,
  hasUntrustedExplicitBinary,
  probeClipMediaSync,
  renderEpisodeMp4,
  resolveTrustedMediaBinary,
} from '../episodeRenderer.mjs';

const VIDEO_EXTS = new Set(['.mp4', '.m4v', '.mov', '.webm', '.mkv']);
const MP4_EXTS = new Set(['.mp4', '.m4v', '.mov']);

function makeHttpError(statusCode, code, message, extra = {}) {
  const err = new Error(message || code);
  err.statusCode = statusCode;
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function isInsideRoot(candidate, root) {
  const normRoot = path.resolve(root);
  const normCand = path.resolve(candidate);
  const rel = path.relative(normRoot, normCand);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function sha256Text(text) {
  return crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

const VOICE_REF_URL_RE = /^\/api\/voice-pipeline\/reference-audio\/([^/]+)\/([^/]+)$/;

function safeDecodeSeg(raw) {
  try {
    return decodeURIComponent(String(raw || ''));
  } catch {
    return null;
  }
}

function verifyPersistedVoiceArtifacts(order, rootDir, dataDir, opts = {}) {
  const artifacts = collectOrderVoiceArtifacts(order);
  const allDialogueLines = [];
  for (const task of Array.isArray(order?.tasks) ? order.tasks : []) {
    if (!task || (task.type && task.type !== 'video')) continue;
    const taskKey = task.id || task.segmentId || 'VIDEO';
    for (const line of extractTaskDialogueLines(task)) {
      allDialogueLines.push({
        taskId: taskKey,
        segmentId: task.segmentId || null,
        shotId: line.shotId,
        lineIndex: line.lineIndex,
        text: line.text,
        textSha256: sha256Text(line.text),
      });
    }
  }
  if (artifacts.length === 0) {
    return {
      ok: true,
      voiceQc: null,
      artifacts: [],
      allDialogueLines,
    };
  }

  const verifiedArtifacts = [];
  const byTask = {};
  const coveredHashes = new Set();
  const coveredTexts = new Set();

  for (const art of artifacts) {
    const label = `语音产物(${art.id || art.shotId || 'UNKNOWN'})`;
    let resolvedPath = null;
    const urlStr = typeof art.voiceAudioUrl === 'string' ? art.voiceAudioUrl.trim() : '';
    const routeMatch = VOICE_REF_URL_RE.exec(urlStr);
    if (routeMatch) {
      const refProj = safeDecodeSeg(routeMatch[1]);
      const storedName = safeDecodeSeg(routeMatch[2]);
      if (!refProj || !storedName) {
        return { ok: false, status: 422, code: 'VOICE_ARTIFACT_INVALID', errors: [`${label} 引用地址非法`] };
      }
      const found = resolveVoiceReferenceFile(dataDir, refProj, storedName);
      if (!found) {
        return { ok: false, status: 422, code: 'VOICE_ARTIFACT_MISSING', errors: [`${label} 音频文件不存在或越界：${urlStr}`] };
      }
      resolvedPath = found.path;
    } else if (art.audioPath && typeof art.audioPath === 'string') {
      const check = resolveVerifiedFileTarget(dataDir, dataDir, art.audioPath, { label, codePrefix: 'VOICE_ARTIFACT' });
      if (!check.ok) {
        return { ok: false, status: check.status, code: check.code, errors: check.errors };
      }
      resolvedPath = check.realTarget;
    } else {
      return { ok: false, status: 422, code: 'VOICE_ARTIFACT_INVALID', errors: [`${label} 缺少有效音频路径`] };
    }

    let stat;
    try {
      stat = fs.statSync(resolvedPath);
    } catch {
      return { ok: false, status: 422, code: 'VOICE_ARTIFACT_MISSING', errors: [`${label} 文件不存在`] };
    }
    if (!stat.isFile() || stat.size <= 0) {
      return { ok: false, status: 422, code: 'VOICE_ARTIFACT_INVALID', errors: [`${label} 文件无效或为空`] };
    }

    const actualSha = sha256File(resolvedPath);
    if (art.sha256 && actualSha !== art.sha256) {
      return {
        ok: false,
        status: 422,
        code: 'VOICE_ARTIFACT_HASH_MISMATCH',
        errors: [`${label} 哈希校验失败（疑似篡改或损坏）`],
      };
    }

    const probed = probeAudioDetailsSync(resolvedPath, { ffprobeBin: opts.ffprobeBin });
    if (!probed.ok || !probed.hasAudio || !probed.durationSec || probed.durationSec <= 0) {
      return {
        ok: false,
        status: 422,
        code: 'VOICE_ARTIFACT_INVALID',
        errors: [`${label} ffprobe 校验失败（无有效音频流或时长<=0）：${probed.error || 'unknown'}`],
      };
    }

    const tHash = art.textSha256 || (art.text ? sha256Text(art.text) : null);
    if (tHash) coveredHashes.add(tHash);
    if (typeof art.text === 'string' && art.text.trim()) coveredTexts.add(art.text.trim());

    const entry = {
      id: art.id || null,
      taskId: art.taskId || null,
      segmentId: art.segmentId || null,
      shotId: art.shotId || null,
      lineIndex: art.lineIndex ?? null,
      text: art.text || '',
      textSha256: tHash,
      verbatim: true,
      engine: art.engine || null,
      voiceId: art.voiceId || '',
      voiceAudioUrl: urlStr || null,
      bytes: stat.size,
      durationSec: probed.durationSec,
      sampleRate: probed.sampleRate,
      channels: probed.channels,
      codec: probed.codec,
      durationSource: 'ffprobe',
      sha256: actualSha,
      verified: true,
    };
    verifiedArtifacts.push(entry);

    const tk = entry.taskId || entry.segmentId || 'VIDEO';
    if (!byTask[tk]) byTask[tk] = { count: 0, totalDurationSec: 0, artifacts: [] };
    byTask[tk].count += 1;
    byTask[tk].totalDurationSec = Math.round((byTask[tk].totalDurationSec + entry.durationSec) * 1000) / 1000;
    byTask[tk].artifacts.push(entry);
  }

  const uncoveredLines = allDialogueLines.filter(
    (l) => !coveredHashes.has(l.textSha256) && !coveredTexts.has(l.text),
  );
  const totalDurationSec = Math.round(
    verifiedArtifacts.reduce((sum, a) => sum + (Number.isFinite(a.durationSec) ? a.durationSec : 0), 0) * 1000,
  ) / 1000;

  return {
    ok: true,
    artifacts: verifiedArtifacts,
    allDialogueLines,
    voiceQc: {
      verified: true,
      artifactCount: verifiedArtifacts.length,
      totalDialogueLines: allDialogueLines.length,
      coveredDialogueLines: Math.max(0, allDialogueLines.length - uncoveredLines.length),
      uncoveredLines,
      totalDurationSec,
      byTask,
      artifacts: verifiedArtifacts,
      verifiedAt: new Date().toISOString(),
    },
  };
}

function normalizeArtifactInput(raw) {
  if (typeof raw === 'string') return raw.trim();
  if (raw && typeof raw === 'object') {
    const p = raw.path ?? raw.relPath ?? raw.relativePath ?? raw.filePath;
    if (typeof p === 'string') return p.trim();
  }
  return '';
}

function parseExpectedRevision(req, body) {
  if (body && body.expectedRevision !== undefined && body.expectedRevision !== null && body.expectedRevision !== '') {
    const n = Number(body.expectedRevision);
    if (!Number.isInteger(n) || n < 0) {
      throw makeHttpError(400, 'INVALID_EXPECTED_REVISION', 'expectedRevision 必须是非负整数');
    }
    return n;
  }
  const ifMatch = req?.headers?.['if-match'];
  if (typeof ifMatch === 'string' && ifMatch.trim()) {
    const cleaned = ifMatch.trim().replace(/^W\//i, '').replace(/^"|"$/g, '').trim();
    const m = /^(?:rev-)?(\d+)$/.exec(cleaned);
    if (!m) {
      throw makeHttpError(400, 'INVALID_IF_MATCH', `无效 If-Match 请求头：${ifMatch}`);
    }
    return Number(m[1]);
  }
  return null;
}

function orderLockKey(orderId) {
  const raw = String(orderId || 'order');
  const clean = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48) || 'order';
  const hash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 12);
  return `order__${clean}_${hash}`;
}

function isVideoArtifact(task, filePath) {
  if (task?.type === 'previs' || task?.type === 'sketch' || task?.type === 'image') return false;
  if (task?.type === 'video') return true;
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return VIDEO_EXTS.has(ext);
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function probeVideoStreamSync(filePath, ffprobeBin = process.env.FFPROBE_PATH || 'ffprobe') {
  try {
    const safeProbeBin = resolveTrustedMediaBinary(ffprobeBin, 'ffprobe');
    const out = execFileSync(safeProbeBin, [
      '-v', 'error',
      '-show_entries', 'stream=codec_type,codec_name,width,height:format=duration',
      '-of', 'json',
      filePath,
    ], { encoding: 'utf-8', timeout: 8000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const parsed = JSON.parse(out || '{}');
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const videoStream = streams.find((s) => s && s.codec_type === 'video') || null;
    const hasAudio = streams.some((s) => s && s.codec_type === 'audio');
    const dur = Number(parsed.format?.duration);
    return {
      hasVideo: Boolean(videoStream),
      hasAudio,
      codec: videoStream?.codec_name ? String(videoStream.codec_name) : null,
      width: Number(videoStream?.width) > 0 ? Number(videoStream.width) : null,
      height: Number(videoStream?.height) > 0 ? Number(videoStream.height) : null,
      durationSec: Number.isFinite(dur) && dur > 0 ? dur : null,
    };
  } catch {
    return { hasVideo: false, hasAudio: false, codec: null, width: null, height: null, durationSec: null };
  }
}

function parseSvgDimensions(svgText) {
  const openTagMatch = /<svg\b([^>]*)>/i.exec(svgText);
  if (!openTagMatch) return { width: null, height: null };
  const attrs = openTagMatch[1];
  const parseLen = (name) => {
    const m = new RegExp(`\\b${name}\\s*=\\s*["']\\s*([0-9]+(?:\\.[0-9]+)?)`, 'i').exec(attrs);
    if (!m) return null;
    const n = Number(m[1]);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  let width = parseLen('width');
  let height = parseLen('height');
  if (width === null || height === null) {
    const vb = /\bviewBox\s*=\s*["']\s*[-0-9.]+[\s,]+[-0-9.]+[\s,]+([0-9.]+)[\s,]+([0-9.]+)\s*["']/i.exec(attrs);
    if (vb) {
      const vw = Number(vb[1]);
      const vh = Number(vb[2]);
      if (width === null && Number.isFinite(vw) && vw > 0) width = vw;
      if (height === null && Number.isFinite(vh) && vh > 0) height = vh;
    }
  }
  return { width, height };
}

function readPngIhdr(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(24);
    const n = fs.readSync(fd, buf, 0, 24, 0);
    if (n < 24) return { ok: false, error: 'PNG 文件头不完整' };
    if (!buf.subarray(0, 8).equals(PNG_MAGIC)) return { ok: false, error: 'PNG magic 校验失败' };
    if (buf.subarray(12, 16).toString('ascii') !== 'IHDR') return { ok: false, error: 'PNG 缺少有效 IHDR 块' };
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (!(width > 0 && height > 0)) return { ok: false, error: 'PNG IHDR 宽高无效' };
    return { ok: true, width, height };
  } catch (err) {
    return { ok: false, error: err?.message || '无法读取 PNG 文件' };
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function resolveVerifiedFileTarget(rootDir, dataDir, rawPath, opts = {}) {
  const { label = '产物', codePrefix = 'ARTIFACT' } = opts;
  const trimmed = String(rawPath || '').trim();
  if (!trimmed) {
    return { ok: false, status: 422, code: `${codePrefix}_INVALID`, errors: [`${label}路径不能为空`] };
  }
  if (trimmed.includes('\0') || /[\r\n]/.test(trimmed)) {
    return { ok: false, status: 403, code: 'PATH_TRAVERSAL_BLOCKED', errors: [`${label}路径包含非法字符`] };
  }

  const normDataDir = path.resolve(dataDir);
  const normRoot = path.resolve(rootDir);
  const rootSym = checkSymlinkEscape(normRoot, normDataDir);
  if (!rootSym.ok) {
    return { ok: false, status: 403, code: 'PATH_TRAVERSAL_BLOCKED', errors: [`${label}根目录符号链接越界`] };
  }
  if (!fs.existsSync(normRoot)) {
    return { ok: false, status: 422, code: `${codePrefix}_NOT_FOUND`, errors: [`${label}根目录不存在：${trimmed}`] };
  }

  const candidate = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(normRoot, trimmed);
  if (!isInsideRoot(candidate, normRoot)) {
    return { ok: false, status: 403, code: 'PATH_TRAVERSAL_BLOCKED', errors: [`${label}路径越界：${trimmed}`] };
  }
  const sym = checkSymlinkEscape(candidate, normRoot);
  if (!sym.ok) {
    return { ok: false, status: 403, code: 'PATH_TRAVERSAL_BLOCKED', errors: [`${label}检测到符号链接越界`] };
  }
  if (!fs.existsSync(candidate)) {
    return { ok: false, status: 422, code: `${codePrefix}_NOT_FOUND`, errors: [`${label}文件不存在：${trimmed}`] };
  }

  const realRoot = fs.realpathSync(normRoot);
  const realTarget = fs.realpathSync(candidate);
  if (!isInsideRoot(realTarget, realRoot)) {
    return { ok: false, status: 403, code: 'PATH_TRAVERSAL_BLOCKED', errors: [`${label}真实路径越界`] };
  }

  const stat = fs.statSync(realTarget);
  if (!stat.isFile()) {
    return { ok: false, status: 422, code: `${codePrefix}_NOT_A_FILE`, errors: [`${label}不是有效文件：${trimmed}`] };
  }
  if (stat.size <= 0) {
    return { ok: false, status: 422, code: `${codePrefix}_EMPTY`, errors: [`${label}文件为空：${trimmed}`] };
  }

  return {
    ok: true,
    realRoot,
    realTarget,
    stat,
    ext: path.extname(realTarget).toLowerCase(),
    relativePath: path.relative(realRoot, realTarget).replace(/\\/g, '/'),
  };
}

function verifyExistingMediaFile(rootDir, dataDir, rawPath, opts = {}) {
  const {
    label = '产物',
    codePrefix = 'ARTIFACT',
    requireVideo = false,
    requireMp4Header = false,
    ffprobeBin = process.env.FFPROBE_PATH || 'ffprobe',
  } = opts;

  const target = resolveVerifiedFileTarget(rootDir, dataDir, rawPath, { label, codePrefix });
  if (!target.ok) return target;
  const { realTarget, stat, ext, relativePath } = target;
  const isMp4Like = MP4_EXTS.has(ext);
  let durationSec = null;
  let hasAudio = null;
  let ftyp = null;

  if (requireMp4Header || (requireVideo && isMp4Like)) {
    ftyp = hasFtypHeader(realTarget);
    if (!ftyp) {
      return {
        ok: false,
        status: 422,
        code: `${codePrefix}_INVALID_MEDIA`,
        errors: [`${label}缺少有效 MP4 文件头（ftyp）：${relativePath}`],
      };
    }
  } else if (isMp4Like) {
    ftyp = hasFtypHeader(realTarget);
  }

  if (requireVideo) {
    const probed = probeClipMediaSync(realTarget, ffprobeBin);
    if (!Number.isFinite(probed.durationSec) || probed.durationSec <= 0) {
      return {
        ok: false,
        status: 422,
        code: `${codePrefix}_INVALID_MEDIA`,
        errors: [`${label}无法探测到有效时长（须 > 0）：${relativePath}`],
      };
    }
    durationSec = Math.round(probed.durationSec * 1000) / 1000;
    hasAudio = probed.hasAudio;
  }

  const format = ext ? ext.slice(1) : null;
  return {
    ok: true,
    meta: {
      exists: true,
      path: realTarget,
      relativePath,
      bytes: stat.size,
      ...(format ? { format } : {}),
      ...(ftyp !== null ? { ftyp } : {}),
      durationSec,
      hasAudio,
      sha256: sha256File(realTarget),
      verifiedAt: new Date().toISOString(),
    },
  };
}

function verifyOrderArtifact(rootDir, dataDir, task, rawPath, opts = {}) {
  const label = opts.label || '产物';
  const codePrefix = opts.codePrefix || 'ARTIFACT';
  const ffprobeBin = opts.ffprobeBin || process.env.FFPROBE_PATH || 'ffprobe';

  if (task?.type === 'previs') {
    const target = resolveVerifiedFileTarget(rootDir, dataDir, rawPath, { label, codePrefix });
    if (!target.ok) return target;
    const { realTarget, stat, ext, relativePath } = target;
    if (ext !== '.mp4') {
      return {
        ok: false,
        status: 422,
        code: `${codePrefix}_INVALID`,
        errors: [`${label}预演产物必须为 .mp4 文件：${relativePath}`],
      };
    }
    if (!hasFtypHeader(realTarget)) {
      return {
        ok: false,
        status: 422,
        code: `${codePrefix}_INVALID_MEDIA`,
        errors: [`${label}缺少有效 MP4 文件头（ftyp）：${relativePath}`],
      };
    }
    const probed = probeVideoStreamSync(realTarget, ffprobeBin);
    if (!probed.hasVideo || !probed.codec || !probed.width || !probed.height || !probed.durationSec) {
      return {
        ok: false,
        status: 422,
        code: `${codePrefix}_INVALID_MEDIA`,
        errors: [`${label}无法探测到有效视频流或时长（须含 video stream 且 duration > 0）：${relativePath}`],
      };
    }
    return {
      ok: true,
      meta: {
        exists: true,
        path: realTarget,
        relativePath,
        bytes: stat.size,
        format: 'mp4',
        ftyp: true,
        codec: probed.codec,
        width: probed.width,
        height: probed.height,
        durationSec: Math.round(probed.durationSec * 1000) / 1000,
        hasAudio: probed.hasAudio,
        sha256: sha256File(realTarget),
        verifiedAt: new Date().toISOString(),
      },
    };
  }

  if (task?.type === 'sketch') {
    const target = resolveVerifiedFileTarget(rootDir, dataDir, rawPath, { label, codePrefix });
    if (!target.ok) return target;
    const { realTarget, stat, ext, relativePath } = target;
    if (ext === '.svg') {
      const svgText = fs.readFileSync(realTarget, 'utf-8');
      if (!/<svg[\s>]/i.test(svgText) || !/<\/svg\s*>/i.test(svgText)) {
        return {
          ok: false,
          status: 422,
          code: `${codePrefix}_INVALID_MEDIA`,
          errors: [`${label}不是有效 SVG（缺少 <svg> 或 </svg>）：${relativePath}`],
        };
      }
      if (/<script\b/i.test(svgText)) {
        return {
          ok: false,
          status: 422,
          code: `${codePrefix}_INVALID_MEDIA`,
          errors: [`${label} SVG 包含禁止的 <script> 标签：${relativePath}`],
        };
      }
      const dims = parseSvgDimensions(svgText);
      return {
        ok: true,
        meta: {
          exists: true,
          path: realTarget,
          relativePath,
          bytes: stat.size,
          format: 'svg',
          width: dims.width,
          height: dims.height,
          sha256: sha256File(realTarget),
          verifiedAt: new Date().toISOString(),
        },
      };
    }
    if (ext === '.png') {
      const ihdr = readPngIhdr(realTarget);
      if (!ihdr.ok) {
        return {
          ok: false,
          status: 422,
          code: `${codePrefix}_INVALID_MEDIA`,
          errors: [`${label}${ihdr.error}：${relativePath}`],
        };
      }
      return {
        ok: true,
        meta: {
          exists: true,
          path: realTarget,
          relativePath,
          bytes: stat.size,
          format: 'png',
          width: ihdr.width,
          height: ihdr.height,
          sha256: sha256File(realTarget),
          verifiedAt: new Date().toISOString(),
        },
      };
    }
    return {
      ok: false,
      status: 422,
      code: `${codePrefix}_INVALID`,
      errors: [`${label}素描产物必须为 .svg 或 .png 文件：${relativePath}`],
    };
  }

  return verifyExistingMediaFile(rootDir, dataDir, rawPath, {
    label,
    codePrefix,
    requireVideo: isVideoArtifact(task, rawPath),
    ffprobeBin,
  });
}

function stitchUnscopedOrderMp4(dataDir, clips, outputFilePath, opts = {}) {
  if (hasUntrustedExplicitBinary(opts.ffmpegBin, 'ffmpeg') || hasUntrustedExplicitBinary(opts.ffprobeBin, 'ffprobe')) {
    return { ok: false, status: 503, code: 'FFMPEG_NOT_AVAILABLE', errors: ['FFmpeg/FFprobe 不可用'] };
  }
  const ffmpegBin = resolveTrustedMediaBinary(opts.ffmpegBin, 'ffmpeg');
  const ffprobeBin = resolveTrustedMediaBinary(opts.ffprobeBin, 'ffprobe');
  const outDir = path.dirname(outputFilePath);
  fs.mkdirSync(outDir, { recursive: true });
  const tmpPath = path.join(outDir, `.tmp_${process.pid}_${crypto.randomUUID()}_${path.basename(outputFilePath)}`);

  const plan = buildEpisodeStitchArgs({
    clips,
    outputPath: tmpPath,
    aspectRatio: opts.aspectRatio || '9:16',
    width: opts.width,
    height: opts.height,
    fps: opts.fps,
    alignToSpec: false,
    ffprobeBin,
  });
  if (!plan.ok) {
    return {
      ok: false,
      status: plan.status || 422,
      code: plan.error || 'STITCH_PLAN_INVALID',
      errors: [plan.detail || plan.error || '拼接参数无效'],
    };
  }

  let renamed = false;
  try {
    execFileSync(ffmpegBin, plan.args, {
      timeout: Number.isFinite(Number(opts.timeoutMs)) ? Math.max(1000, Number(opts.timeoutMs)) : 120000,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    if (!fs.existsSync(tmpPath)) {
      return { ok: false, status: 500, code: 'STITCH_OUTPUT_MISSING', errors: ['FFmpeg 未生成成片文件'] };
    }
    const stat = fs.statSync(tmpPath);
    if (stat.size <= 0) {
      return { ok: false, status: 500, code: 'STITCH_OUTPUT_EMPTY', errors: ['FFmpeg 生成的成片文件为空'] };
    }
    if (!hasFtypHeader(tmpPath)) {
      return { ok: false, status: 500, code: 'STITCH_OUTPUT_INVALID', errors: ['FFmpeg 生成的成片缺少有效 ftyp 头'] };
    }
    const probed = probeClipMediaSync(tmpPath, ffprobeBin);
    if (!Number.isFinite(probed.durationSec) || probed.durationSec <= 0) {
      return { ok: false, status: 500, code: 'STITCH_OUTPUT_INVALID', errors: ['FFmpeg 生成的成片时长无效（须 > 0）'] };
    }
    const sha256 = sha256File(tmpPath);
    fs.renameSync(tmpPath, outputFilePath);
    renamed = true;
    const relativePath = path.relative(path.resolve(dataDir), outputFilePath).replace(/\\/g, '/');
    return {
      ok: true,
      stitch: {
        exists: true,
        path: outputFilePath,
        relativePath,
        bytes: stat.size,
        durationSec: Math.round(probed.durationSec * 1000) / 1000,
        hasAudio: probed.hasAudio,
        sha256,
        clipCount: clips.length,
        verifiedAt: new Date().toISOString(),
      },
    };
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { ok: false, status: 503, code: 'FFMPEG_NOT_AVAILABLE', errors: ['FFmpeg 未安装或不可执行'] };
    }
    const stderr = err?.stderr ? String(err.stderr).slice(-500) : '';
    return {
      ok: false,
      status: 500,
      code: 'FFMPEG_STITCH_FAILED',
      errors: [stderr || err?.message || 'FFmpeg 拼接失败'],
    };
  } finally {
    if (!renamed) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    }
  }
}

export async function handleOrderRoutes(ctx) {
  const { req, res, url, config, readJsonBody } = ctx;
  const p = url.pathname;
  if (p !== '/api/orders' && !p.startsWith('/api/orders/')) return false;

  const send = (status, body) => {
    ctx.sendJson(res, status, body);
    return true;
  };
  const safeSegment = typeof ctx.assertSafeSegment === 'function'
    ? ctx.assertSafeSegment
    : defaultAssertSafeSegment;

  const dir = path.resolve(config.dataDir, 'orders');
  const lockDir = path.resolve(config.dataDir, 'locks');
  const registryFile = path.resolve(config.dataDir, 'project-registry.json');

  const actorOf = (body) => String(req.headers['x-reelnode-actor'] || (body && body.actor) || '').slice(0, 80);

  const normalizeProjectId = (raw, { required = false } = {}) => {
    if (raw === undefined || raw === null || raw === '') {
      if (required) throw makeHttpError(400, 'INVALID_PROJECT_ID', 'projectId 不能为空');
      return '';
    }
    const check = safeSegment(String(raw));
    if (!check.ok) {
      throw makeHttpError(400, 'INVALID_PROJECT_ID', check.error || '无效项目 ID');
    }
    return check.value;
  };

  const resolveOrderFile = (rawId) => {
    const check = safeSegment(rawId);
    if (!check.ok) {
      throw makeHttpError(400, 'INVALID_ORDER_ID', check.error || '无效订单 ID');
    }
    const candidate = path.resolve(dir, `${check.value}.json`);
    const sym = checkSymlinkEscape(candidate, dir);
    if (!sym.ok) {
      throw makeHttpError(sym.status || 403, 'PATH_TRAVERSAL_BLOCKED', sym.error || 'PATH_TRAVERSAL_BLOCKED');
    }
    return { orderId: check.value, filePath: candidate };
  };

  const artifactRootFor = (projectId) => (
    projectId
      ? path.resolve(config.dataDir, 'projects', projectId)
      : path.resolve(config.dataDir)
  );

  const checkProjectMember = (projectId, actor, action = 'write') => {
    if (!projectId) return null;
    if (!fs.existsSync(registryFile)) return null;
    const registry = normalizeRegistry(readJsonStrictSync(registryFile));
    const project = registry.projects.find((item) => item.id === projectId) || null;
    if (!project) return null;
    const auth = authorizeProjectWrite(project, actor, action);
    if (!auth.ok) {
      return {
        status: 403,
        body: {
          ok: false,
          code: auth.code,
          error: auth.code,
          message: auth.message,
          role: auth.role,
          action,
        },
      };
    }
    return null;
  };

  const withOrderAndProjectLock = async (orderId, projectId, fn) => (
    withProjectLock(lockDir, orderLockKey(orderId), async () => {
      if (projectId) {
        return withProjectLock(lockDir, projectId, fn);
      }
      return fn();
    })
  );

  const formatRevisionResponse = (payload) => {
    const rev = Number(payload?.order?.revision);
    if (!Number.isInteger(rev) || rev <= 0) return payload;
    return { ...payload, revision: rev, etag: `"rev-${rev}"` };
  };

  const assertExpectedRevision = (order, expectedRev) => {
    if (expectedRev === null || expectedRev === undefined) return null;
    const currentRev = Number(order?.revision || 0);
    if (currentRev !== expectedRev) {
      return {
        status: 409,
        body: {
          ok: false,
          code: 'REVISION_CONFLICT',
          error: `版本冲突：当前 revision=${currentRev}，请求期望=${expectedRev}`,
          currentRevision: currentRev,
        },
      };
    }
    return null;
  };

  try {
    if (p === '/api/orders' && req.method === 'POST') {
      const b = await readJsonBody(req);
      const projectId = normalizeProjectId(b?.projectId);
      const actor = actorOf(b);
      const candidateUrls = collectOrderVoiceCandidateUrls(b || {});
      const verifiedVoiceMetaByUrl = {};
      for (const refUrl of candidateUrls) {
        if (/^https?:\/\//i.test(refUrl) || /^data:audio\//i.test(refUrl)) {
          // Remote/inline URLs are not locally ground-truth verified; leave out of verifiedVoiceMetaByUrl
          // so production gate requires a verified local ref or a valid voiceId.
          continue;
        }
        const checked = verifyVoiceReferenceAudio(config.dataDir, projectId || 'default', refUrl);
        if (!checked.ok) {
          return send(checked.status || 422, {
            ok: false,
            code: checked.code || 'VOICE_REFERENCE_AUDIO_INVALID',
            error: checked.message || checked.error,
            errors: [checked.message || checked.error],
            url: refUrl,
          });
        }
        verifiedVoiceMetaByUrl[refUrl] = checked.verification;
      }
      const r = createOrder(projectId ? { ...b, projectId } : b, { verifiedVoiceMetaByUrl });
      if (!r.ok) return send(422, r);
      const { orderId, filePath } = resolveOrderFile(r.order.id);
      const outcome = await withOrderAndProjectLock(orderId, projectId, () => {
        const denied = checkProjectMember(projectId, actor, 'write');
        if (denied) return denied;
        if (fs.existsSync(filePath)) {
          return {
            status: 409,
            body: { ok: false, code: 'ORDER_ALREADY_EXISTS', error: `订单已存在：${orderId}` },
          };
        }
        fs.mkdirSync(dir, { recursive: true });
        writeJsonAtomicSync(filePath, r.order);
        return { status: 200, body: formatRevisionResponse(r) };
      });
      return send(outcome.status, outcome.body);
    }

    if (p === '/api/orders/images' && req.method === 'POST') {
      const b = await readJsonBody(req);
      const projectId = normalizeProjectId(b?.projectId);
      const actor = actorOf(b);
      const denied = checkProjectMember(projectId, actor, 'write');
      if (denied) return send(denied.status, denied.body);
      const r = planImages(b, b?.pools);
      return send(r.ok ? 200 : 422, r);
    }

    if (p === '/api/orders/result' && req.method === 'POST') {
      const b = await readJsonBody(req);
      const { orderId, filePath } = resolveOrderFile(b?.orderId);
      const reqProjectId = normalizeProjectId(b?.projectId);
      const expectedRev = parseExpectedRevision(req, b);
      const actor = actorOf(b);
      const rawArtifact = normalizeArtifactInput(b?.artifact);

      const outcome = await withProjectLock(lockDir, orderLockKey(orderId), async () => {
        let order;
        try {
          order = readJsonStrictSync(filePath);
        } catch (err) {
          if (err.code === 'ENOENT') {
            return { status: 404, body: { ok: false, code: 'ORDER_NOT_FOUND', error: 'order not found' } };
          }
          throw err;
        }
        const orderProjectId = normalizeProjectId(order?.projectId);
        if (orderProjectId && reqProjectId && orderProjectId !== reqProjectId) {
          return {
            status: 403,
            body: { ok: false, code: 'PROJECT_MISMATCH', error: '订单所属项目与请求 projectId 不一致' },
          };
        }
        const effectiveProjectId = orderProjectId || reqProjectId;
        const runUpdate = () => {
          const denied = checkProjectMember(effectiveProjectId, actor, 'write');
          if (denied) return denied;
          const revConflict = assertExpectedRevision(order, expectedRev);
          if (revConflict) return revConflict;
          if (order.status === 'stitched') {
            return {
              status: 409,
              body: { ok: false, code: 'ORDER_ALREADY_FINISHED', error: '订单已完成拼接，禁止继续回填' },
            };
          }
          const task = findOrderTask(order, b?.taskId);
          if (!task) {
            return { status: 422, body: { ok: false, code: 'TASK_NOT_FOUND', errors: ['任务不存在'] } };
          }
          const artCheck = verifyOrderArtifact(
            artifactRootFor(effectiveProjectId),
            config.dataDir,
            task,
            rawArtifact,
            {
              label: '回填产物',
              codePrefix: 'ARTIFACT',
              ffprobeBin: b?.ffprobeBin,
            },
          );
          if (!artCheck.ok) {
            return {
              status: artCheck.status,
              body: { ok: false, code: artCheck.code, error: artCheck.errors[0], errors: artCheck.errors },
            };
          }
          const r = acceptResult(order, b?.taskId, artCheck.meta.relativePath, { artifactMeta: artCheck.meta });
          if (!r.ok) return { status: 422, body: r };
          order.revision = (Number(order.revision) || 0) + 1;
          writeJsonAtomicSync(filePath, order);
          return { status: 200, body: formatRevisionResponse({ ...r, warnings: r.warnings || [] }) };
        };
        if (effectiveProjectId) {
          return withProjectLock(lockDir, effectiveProjectId, runUpdate);
        }
        return runUpdate();
      });
      return send(outcome.status, outcome.body);
    }


    if ((p === '/api/orders/diagnostics' || p === '/api/orders/bridge-proposal' || p === '/api/orders/cut-evidence') && req.method === 'POST') {
      const b = await readJsonBody(req);
      const { orderId, filePath } = resolveOrderFile(b?.orderId);
      const expectedRev = parseExpectedRevision(req, b);
      const actor = actorOf(b);
      const outcome = await withProjectLock(lockDir, orderLockKey(orderId), async () => {
        let order;
        try { order = readJsonStrictSync(filePath); } catch (err) {
          if (err.code === 'ENOENT') return { status: 404, body: { ok: false, code: 'ORDER_NOT_FOUND', error: 'order not found' } };
          throw err;
        }
        const denied = checkProjectMember(normalizeProjectId(order?.projectId), actor, 'write');
        if (denied) return denied;
        const revConflict = assertExpectedRevision(order, expectedRev);
        if (revConflict) return revConflict;
        if (p === '/api/orders/bridge-proposal') {
          const r = proposeBridgeTask(order, b || {});
          if (!r.ok) return { status: 422, body: r };
          order.revision = (Number(order.revision) || 0) + 1;
          writeJsonAtomicSync(filePath, order);
          return { status: 200, body: formatRevisionResponse({ ok: true, proposal: r.proposal, order }) };
        }
        const task = findOrderTask(order, b?.taskId);
        if (!task?.artifact) return { status: 422, body: { ok: false, code: 'TASK_ARTIFACT_MISSING', errors: ['任务无产物，诊断无从跑'] } };
        if (p === '/api/orders/cut-evidence') {
          const pid = normalizeProjectId(order?.projectId) || 'default';
          const artCheck = verifyExistingMediaFile(artifactRootFor(pid === 'default' ? null : pid), config.dataDir, task.artifact, {
            label: '切点证据产物', codePrefix: 'ARTIFACT', requireVideo: true, ffprobeBin: b?.ffprobeBin,
          });
          if (!artCheck.ok) return { status: artCheck.status, body: { ok: false, code: artCheck.code, errors: artCheck.errors } };
          const cuts = Array.isArray(b?.cuts) && b.cuts.length ? b.cuts : null;
          if (!cuts) return { status: 400, body: { ok: false, code: 'NO_CUTS', errors: ['切点证据必须提供 cuts[]'] } };
          const safeTask = String(task.segmentId || task.id || 'task').replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 60) || 'task';
          const outputDir = path.resolve(config.dataDir, 'projects', pid, 'media', 'cut-evidence', safeTask);
          const sym = checkSymlinkEscape(outputDir, path.resolve(config.dataDir, 'projects', pid, 'media'));
          if (!sym.ok) return { status: 403, body: { ok: false, code: 'PATH_TRAVERSAL_BLOCKED', errors: ['输出目录越界'] } };
          const preview = await runCutPreview({ videoPath: artCheck.meta.path, outputDir, cuts, fps: b?.fps, timeoutMs: b?.timeoutMs });
          if (!preview.ok) return { status: preview.status || 503, body: preview };
          const dualCompare = b?.previous ? buildDualComparePlan({ current: b.current || { durationSec: artCheck.meta.durationSec, segments: b.segments }, previous: b.previous, cuts }) : null;
          task.cutEvidence = { preview, dualCompare, evidenceOnly: true, approved: false };
          order.revision = (Number(order.revision) || 0) + 1;
          writeJsonAtomicSync(filePath, order);
          // 切点/双对比只取证绝不自动批准
          return { status: 200, body: formatRevisionResponse({ ok: true, cutEvidence: task.cutEvidence, order }) };
        }
        const diag = await runTriImageDiagnostics(config.dataDir, normalizeProjectId(order?.projectId) || 'default', {
          filePath: task.artifact, roi: b?.roi, timeoutMs: b?.timeoutMs,
        });
        if (!diag.ok) return { status: diag.status || 503, body: diag };
        task.diagnostics = diag;
        const vlmEvidence = buildVlmEvidencePackage(diag, {
          speechType: b?.speechType || ((task.dialogueLines?.length || task.dialogue?.some?.((d) => String(d || '').trim())) ? 'on_screen_dialogue' : 'silent'),
        });
        task.vlmEvidence = vlmEvidence;
        order.revision = (Number(order.revision) || 0) + 1;
        writeJsonAtomicSync(filePath, order);
        // 三图/VLM 只产证据绝不自动批准：order.status 与 qc 不变
        return { status: 200, body: formatRevisionResponse({ ok: true, diagnostics: diag, vlmEvidence, order }) };
      });
      return send(outcome.status, outcome.body);
    }

    if (p === '/api/orders/previs-sketch/render' && req.method === 'POST') {
      const b = await readJsonBody(req);
      const { orderId, filePath } = resolveOrderFile(b?.orderId);
      const reqProjectId = normalizeProjectId(b?.projectId);
      const expectedRev = parseExpectedRevision(req, b);
      const actor = actorOf(b);

      const outcome = await withProjectLock(lockDir, orderLockKey(orderId), async () => {
        let order;
        try {
          order = readJsonStrictSync(filePath);
        } catch (err) {
          if (err.code === 'ENOENT') {
            return { status: 404, body: { ok: false, code: 'ORDER_NOT_FOUND', error: 'order not found' } };
          }
          throw err;
        }
        const orderProjectId = normalizeProjectId(order?.projectId);
        if (orderProjectId && reqProjectId && orderProjectId !== reqProjectId) {
          return {
            status: 403,
            body: { ok: false, code: 'PROJECT_MISMATCH', error: '订单所属项目与请求 projectId 不一致' },
          };
        }
        const effectiveProjectId = orderProjectId || reqProjectId;

        const runRender = async () => {
          const denied = checkProjectMember(effectiveProjectId, actor, 'write');
          if (denied) return denied;
          const revConflict = assertExpectedRevision(order, expectedRev);
          if (revConflict) return revConflict;
          if (order.status === 'stitched') {
            return {
              status: 409,
              body: { ok: false, code: 'ORDER_ALREADY_FINISHED', error: '订单已完成拼接，禁止渲染回填' },
            };
          }

          const kindsFilter = Array.isArray(b?.kinds) && b.kinds.length
            ? new Set(b.kinds.map((k) => String(k || '').trim().toLowerCase()).filter(Boolean))
            : null;
          const reqTaskId = typeof b?.taskId === 'string' && b.taskId.trim() ? b.taskId.trim() : '';
          const reqSegmentId = typeof b?.segmentId === 'string' && b.segmentId.trim() ? b.segmentId.trim() : '';

          const matched = (Array.isArray(order.tasks) ? order.tasks : []).filter((t) => {
            if (!t || (t.type !== 'previs' && t.type !== 'sketch')) return false;
            if (reqTaskId && t.id !== reqTaskId) return false;
            if (reqSegmentId && t.segmentId !== reqSegmentId) return false;
            if (kindsFilter && !kindsFilter.has(t.type)) return false;
            return true;
          });
          if (!matched.length) {
            return {
              status: 422,
              body: { ok: false, code: 'TASK_NOT_FOUND', errors: ['未找到匹配的预演/素描任务'] },
            };
          }

          const skipped = [];
          const toRender = [];
          for (const task of matched) {
            if (task.status === 'done') {
              skipped.push({ taskId: task.id, kind: task.type, reason: 'already_done', artifact: task.artifact || null });
            } else {
              toRender.push(task);
            }
          }

          const artifactRoot = artifactRootFor(effectiveProjectId);
          const rootSym = checkSymlinkEscape(artifactRoot, path.resolve(config.dataDir));
          if (!rootSym.ok) {
            return {
              status: 403,
              body: { ok: false, code: 'PATH_TRAVERSAL_BLOCKED', errors: ['产物根目录符号链接越界'] },
            };
          }

          const renderedItems = [];
          for (const task of toRender) {
            const segCheck = safeSegment(String(task.segmentId || ''));
            if (!segCheck.ok) {
              return {
                status: 400,
                body: { ok: false, code: 'INVALID_SEGMENT_ID', error: segCheck.error || '段 ID 非法' },
              };
            }
            const segId = segCheck.value;
            const ri = task.renderInput && typeof task.renderInput === 'object' ? task.renderInput : {};

            if (task.type === 'previs') {
              const blocking = b?.blocking !== undefined ? b.blocking : ri.blocking;
              if (!blocking || typeof blocking !== 'object') {
                return {
                  status: 422,
                  body: {
                    ok: false,
                    code: 'PREVIS_BLOCKING_REQUIRED',
                    errors: [`任务 ${task.id} 缺少 blocking 数据`],
                  },
                };
              }
              const previsDir = path.resolve(artifactRoot, 'previs');
              const outPath = path.resolve(previsDir, `${segId}-previs.mp4`);
              const outSym = checkSymlinkEscape(outPath, artifactRoot);
              if (!outSym.ok || !isInsideRoot(outPath, artifactRoot)) {
                return {
                  status: 403,
                  body: { ok: false, code: 'PATH_TRAVERSAL_BLOCKED', errors: ['预演输出路径越界'] },
                };
              }
              fs.mkdirSync(previsDir, { recursive: true });
              const renderOpts = {
                outPath,
                allowedRoot: artifactRoot,
              };
              const pickOpt = (k) => {
                const v = b?.[k] !== undefined ? b[k] : ri[k];
                if (v !== undefined) renderOpts[k] = v;
              };
              pickOpt('durationSec');
              pickOpt('fps');
              pickOpt('width');
              pickOpt('height');
              pickOpt('aspectRatio');
              if (ri.walkKeyframes !== undefined) renderOpts.walkKeyframes = ri.walkKeyframes;
              if (ri.cameraKeyframes !== undefined) renderOpts.cameraKeyframes = ri.cameraKeyframes;

              try {
                await renderPrevisMp4(blocking, renderOpts);
              } catch (err) {
                const isPlanErr = err?.code && err.code.startsWith('PREVIS_');
                const errMsgs = Array.isArray(err?.errors) && err.errors.length
                  ? err.errors.map((e) => e?.message || String(e))
                  : [err?.message || '预演渲染失败'];
                return {
                  status: isPlanErr ? 422 : 500,
                  body: {
                    ok: false,
                    code: err?.code || 'PREVIS_RENDER_FAILED',
                    error: errMsgs[0],
                    errors: errMsgs,
                  },
                };
              }
              const artCheck = verifyOrderArtifact(artifactRoot, config.dataDir, task, outPath, {
                label: `预演产物(${task.id})`,
                codePrefix: 'ARTIFACT',
                ffprobeBin: b?.ffprobeBin,
              });
              if (!artCheck.ok) {
                return {
                  status: artCheck.status,
                  body: { ok: false, code: artCheck.code, error: artCheck.errors[0], errors: artCheck.errors },
                };
              }
              renderedItems.push({ task, meta: artCheck.meta });
            } else if (task.type === 'sketch') {
              const shots = b?.shots !== undefined ? b.shots : ri.shots;
              if (!Array.isArray(shots) || shots.length === 0) {
                return {
                  status: 422,
                  body: {
                    ok: false,
                    code: 'SKETCH_SHOTS_REQUIRED',
                    errors: [`任务 ${task.id} 缺少 shots 数据`],
                  },
                };
              }
              const aspect = (typeof b?.aspectRatio === 'string' && b.aspectRatio.trim())
                || (typeof ri.aspect === 'string' && ri.aspect.trim())
                || '16:9';
              const references = Array.isArray(ri.references) ? ri.references : [];
              const compiled = compileSketchStoryboard({ shots, references, aspect });
              if (!compiled.ok) {
                return {
                  status: 422,
                  body: {
                    ok: false,
                    code: 'SKETCH_SHOTS_REQUIRED',
                    error: compiled.message || '素描故事板编译失败',
                    errors: [compiled.message || '素描故事板编译失败'],
                  },
                };
              }
              const pageIndex = Number.isInteger(ri.pageIndex) && ri.pageIndex >= 0 ? ri.pageIndex : 0;
              const page = compiled.pages[pageIndex];
              if (!page) {
                return {
                  status: 422,
                  body: {
                    ok: false,
                    code: 'SKETCH_PAGE_INVALID',
                    errors: [`任务 ${task.id} 素描页码 ${pageIndex + 1} 超出编译页数 ${compiled.pageCount}`],
                  },
                };
              }
              const svg = renderSketchStoryboardSvg(page, {
                title: compiled.pageCount > 1 ? `${segId} 素描故事板 第${pageIndex + 1}页` : `${segId} 素描故事板`,
              });
              const sbDir = path.resolve(artifactRoot, 'storyboard');
              const outName = pageIndex > 0
                ? `${segId}-sketch-storyboard-p${pageIndex + 1}.svg`
                : `${segId}-sketch-storyboard.svg`;
              const outPath = path.resolve(sbDir, outName);
              const outSym = checkSymlinkEscape(outPath, artifactRoot);
              if (!outSym.ok || !isInsideRoot(outPath, artifactRoot)) {
                return {
                  status: 403,
                  body: { ok: false, code: 'PATH_TRAVERSAL_BLOCKED', errors: ['素描输出路径越界'] },
                };
              }
              fs.mkdirSync(sbDir, { recursive: true });
              const tmpPath = path.join(sbDir, `.tmp_${process.pid}_${crypto.randomUUID()}_${path.basename(outPath)}`);
              let renamed = false;
              try {
                fs.writeFileSync(tmpPath, svg, 'utf-8');
                fs.renameSync(tmpPath, outPath);
                renamed = true;
              } finally {
                if (!renamed) {
                  try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
                }
              }
              const artCheck = verifyOrderArtifact(artifactRoot, config.dataDir, task, outPath, {
                label: `素描产物(${task.id})`,
                codePrefix: 'ARTIFACT',
              });
              if (!artCheck.ok) {
                return {
                  status: artCheck.status,
                  body: { ok: false, code: artCheck.code, error: artCheck.errors[0], errors: artCheck.errors },
                };
              }
              renderedItems.push({ task, meta: artCheck.meta });
            }
          }

          const warnings = [];
          const rendered = [];
          for (const item of renderedItems) {
            const r = acceptResult(order, item.task.id, item.meta.relativePath, { artifactMeta: item.meta });
            if (!r.ok) return { status: 422, body: r };
            if (Array.isArray(r.warnings)) warnings.push(...r.warnings);
            rendered.push({
              taskId: item.task.id,
              kind: item.task.type,
              path: item.meta.path,
              relativePath: item.meta.relativePath,
              bytes: item.meta.bytes,
              meta: item.meta,
            });
          }

          if (renderedItems.length > 0) {
            order.revision = (Number(order.revision) || 0) + 1;
            writeJsonAtomicSync(filePath, order);
          }

          return {
            status: 200,
            body: formatRevisionResponse({ ok: true, order, rendered, skipped, warnings }),
          };
        };

        if (effectiveProjectId) {
          return withProjectLock(lockDir, effectiveProjectId, runRender);
        }
        return runRender();
      });
      return send(outcome.status, outcome.body);
    }

    if (p === '/api/orders/tts' && req.method === 'POST') {
      const b = await readJsonBody(req);
      const { orderId, filePath } = resolveOrderFile(b?.orderId);
      const reqProjectId = normalizeProjectId(b?.projectId);
      const expectedRev = parseExpectedRevision(req, b);
      const actor = actorOf(b);
      const force = b?.force === true;
      const requestedEngine = b?.engine !== undefined && b?.engine !== null && String(b.engine).trim() !== ''
        ? String(b.engine).trim().toLowerCase()
        : '';
      if (requestedEngine && !ALLOWED_TTS_ENGINES.has(requestedEngine)) {
        return send(400, {
          ok: false,
          code: 'TTS_ENGINE_INVALID',
          error: `不支持的 TTS 引擎：${requestedEngine}`,
        });
      }
      const overrideVoiceId = typeof b?.ttsVoiceId === 'string' && b.ttsVoiceId.trim()
        ? b.ttsVoiceId.trim()
        : (typeof b?.voiceId === 'string' && b.voiceId.trim() ? b.voiceId.trim() : '');
      const rate = typeof b?.rate === 'string' ? b.rate.trim() : '';
      const pitch = typeof b?.pitch === 'string' ? b.pitch.trim() : '';
      const speed = b?.speed;

      const outcome = await withProjectLock(lockDir, orderLockKey(orderId), async () => {
        let order;
        try {
          order = readJsonStrictSync(filePath);
        } catch (err) {
          if (err.code === 'ENOENT') {
            return { status: 404, body: { ok: false, code: 'ORDER_NOT_FOUND', error: 'order not found' } };
          }
          throw err;
        }
        const orderProjectId = normalizeProjectId(order?.projectId);
        if (orderProjectId && reqProjectId && orderProjectId !== reqProjectId) {
          return {
            status: 403,
            body: { ok: false, code: 'PROJECT_MISMATCH', error: '订单所属项目与请求 projectId 不一致' },
          };
        }
        const effectiveProjectId = orderProjectId || reqProjectId;
        const ttsProjectId = effectiveProjectId || 'default';

        const runTts = async () => {
          const denied = checkProjectMember(effectiveProjectId, actor, 'write');
          if (denied) return denied;
          const revConflict = assertExpectedRevision(order, expectedRev);
          if (revConflict) return revConflict;
          if (order.status === 'stitched') {
            return {
              status: 409,
              body: { ok: false, code: 'ORDER_ALREADY_FINISHED', error: '订单已完成拼接，禁止继续合成语音' },
            };
          }

          const reqTaskId = typeof b?.taskId === 'string' && b.taskId.trim() ? b.taskId.trim() : '';
          const reqSegmentId = typeof b?.segmentId === 'string' && b.segmentId.trim() ? b.segmentId.trim() : '';
          const allTasks = Array.isArray(order.tasks) ? order.tasks : [];
          let targetTasks = [];
          if (reqTaskId) {
            const hit = findOrderTask(order, reqTaskId);
            if (!hit || (hit.type && hit.type !== 'video')) {
              return { status: 422, body: { ok: false, code: 'TASK_NOT_FOUND', errors: [`未找到视频任务：${reqTaskId}`] } };
            }
            targetTasks = [hit];
          } else {
            targetTasks = allTasks.filter((t) => {
              if (!t || (t.type && t.type !== 'video')) return false;
              if (reqSegmentId && t.segmentId !== reqSegmentId) return false;
              return true;
            });
          }
          if (!targetTasks.length) {
            return { status: 422, body: { ok: false, code: 'TASK_NOT_FOUND', errors: ['未找到匹配的视频任务'] } };
          }

          const pendingWork = [];
          const skipped = [];
          for (const task of targetTasks) {
            const taskKey = task.id || task.segmentId || 'VIDEO';
            const lines = extractTaskDialogueLines(task);
            const existingList = Array.isArray(task.voiceArtifacts) ? task.voiceArtifacts : [];
            for (const line of lines) {
              const textSha256 = sha256Text(line.text);
              const lineVoiceId = overrideVoiceId
                || line.voiceId
                || task.voiceId
                || (Array.isArray(task.ttsVoiceIds) && task.ttsVoiceIds[0]?.ttsVoiceId)
                || '';
              const artId = `${taskKey}:L${line.lineIndex + 1}`;
              const existing = existingList.find((a) => (
                a
                && a.verified === true
                && a.textSha256 === textSha256
                && (!overrideVoiceId || a.voiceId === overrideVoiceId)
              ));
              if (!force && existing && existing.audioPath && fs.existsSync(existing.audioPath)) {
                const actualSha = sha256File(existing.audioPath);
                if (!existing.sha256 || actualSha === existing.sha256) {
                  skipped.push({
                    id: existing.id || artId,
                    taskId: taskKey,
                    segmentId: task.segmentId,
                    shotId: line.shotId,
                    reason: 'already_synthesized',
                    voiceAudioUrl: existing.voiceAudioUrl,
                  });
                  continue;
                }
              }
              const refUrls = line.referenceAudioUrls.length > 0
                ? line.referenceAudioUrls
                : (Array.isArray(task.referenceAudioUrls) ? task.referenceAudioUrls : []);
              pendingWork.push({ task, taskKey, artId, line, textSha256, lineVoiceId, refUrls });
            }
          }

          if (pendingWork.length === 0 && skipped.length === 0) {
            return {
              status: 422,
              body: { ok: false, code: 'TTS_DIALOGUE_EMPTY', errors: ['目标任务无逐字台词可合成'] },
            };
          }

          const synthesized = [];
          const newByTask = new Map();
          // Security: never allow HTTP body to override engine binary paths or HTTP endpoints (SSRF/exec guard).
          const ttsOpts = {
            ...(requestedEngine ? { engine: requestedEngine } : {}),
          };

          for (const item of pendingWork) {
            const ttsRes = await synthesizeVoiceTts(
              config.dataDir,
              ttsProjectId,
              {
                text: item.line.text,
                ttsVoiceId: item.lineVoiceId,
                rate,
                pitch,
                speed,
                referenceAudioUrls: item.refUrls,
                shotId: item.line.shotId,
                persist: true,
              },
              ttsOpts,
            );
            if (!ttsRes.ok) {
              return {
                status: ttsRes.status || 503,
                body: {
                  ok: false,
                  code: ttsRes.code || 'TTS_ENGINE_UNAVAILABLE',
                  error: ttsRes.message || ttsRes.error || 'TTS 合成失败',
                  errors: [ttsRes.message || ttsRes.error || 'TTS 合成失败'],
                  engine: ttsRes.engine ?? null,
                  ...(Array.isArray(ttsRes.probed) ? { probed: ttsRes.probed } : {}),
                },
              };
            }
            const probed = probeAudioDetailsSync(ttsRes.audioPath);
            if (!probed.ok || !probed.hasAudio || !probed.durationSec || probed.durationSec <= 0) {
              return {
                status: 500,
                body: {
                  ok: false,
                  code: probed.error || 'TTS_AUDIO_PROBE_FAILED',
                  error: `合成音频 ffprobe 校验失败（${probed.error || 'unknown'}）`,
                  errors: [`合成音频 ffprobe 校验失败（${probed.error || 'unknown'}）`],
                },
              };
            }
            const actualSha = sha256File(ttsRes.audioPath);
            if (ttsRes.sha256 && actualSha !== ttsRes.sha256) {
              return {
                status: 500,
                body: {
                  ok: false,
                  code: 'TTS_AUDIO_HASH_MISMATCH',
                  error: '合成音频哈希校验不一致',
                  errors: ['合成音频哈希校验不一致'],
                },
              };
            }
            const stat = fs.statSync(ttsRes.audioPath);
            const entry = {
              id: item.artId,
              taskId: item.taskKey,
              segmentId: item.task.segmentId,
              shotId: item.line.shotId,
              lineIndex: item.line.lineIndex,
              ...(item.line.speakerId ? { speakerId: item.line.speakerId } : {}),
              text: item.line.text,
              verbatim: true,
              textSha256: item.textSha256,
              engine: ttsRes.engine,
              voiceId: ttsRes.voiceId || '',
              voiceAudioUrl: ttsRes.voiceAudioUrl,
              audioPath: ttsRes.audioPath,
              filename: ttsRes.filename,
              format: ttsRes.format,
              bytes: stat.size,
              durationSec: probed.durationSec,
              sampleRate: probed.sampleRate,
              channels: probed.channels,
              codec: probed.codec,
              durationSource: 'ffprobe',
              sha256: actualSha,
              verified: true,
              verifiedAt: new Date().toISOString(),
            };
            synthesized.push(entry);
            if (!newByTask.has(item.task)) newByTask.set(item.task, []);
            newByTask.get(item.task).push(entry);
          }

          if (synthesized.length > 0) {
            for (const [task, entries] of newByTask.entries()) {
              const prev = Array.isArray(task.voiceArtifacts) ? [...task.voiceArtifacts] : [];
              for (const entry of entries) {
                const idx = prev.findIndex((a) => a && a.id === entry.id);
                if (idx >= 0) prev[idx] = entry;
                else prev.push(entry);
              }
              task.voiceArtifacts = prev;
              task.updatedAt = new Date().toISOString();
            }
            order.voiceArtifacts = collectOrderVoiceArtifacts(order);
            order.updatedAt = new Date().toISOString();
            order.revision = (Number(order.revision) || 0) + 1;
            writeJsonAtomicSync(filePath, order);
          }

          return {
            status: 200,
            body: formatRevisionResponse({
              ok: true,
              order,
              synthesized,
              skipped,
              voiceArtifacts: collectOrderVoiceArtifacts(order),
            }),
          };
        };

        if (effectiveProjectId) {
          return withProjectLock(lockDir, effectiveProjectId, runTts);
        }
        return runTts();
      });
      return send(outcome.status, outcome.body);
    }

    if (p === '/api/orders/finish' && req.method === 'POST') {
      const b = await readJsonBody(req);
      const { orderId, filePath } = resolveOrderFile(b?.orderId);
      const reqProjectId = normalizeProjectId(b?.projectId);
      const expectedRev = parseExpectedRevision(req, b);
      const actor = actorOf(b);

      const outcome = await withProjectLock(lockDir, orderLockKey(orderId), async () => {
        let order;
        try {
          order = readJsonStrictSync(filePath);
        } catch (err) {
          if (err.code === 'ENOENT') {
            return { status: 404, body: { ok: false, code: 'ORDER_NOT_FOUND', error: 'order not found' } };
          }
          throw err;
        }
        const orderProjectId = normalizeProjectId(order?.projectId);
        if (orderProjectId && reqProjectId && orderProjectId !== reqProjectId) {
          return {
            status: 403,
            body: { ok: false, code: 'PROJECT_MISMATCH', error: '订单所属项目与请求 projectId 不一致' },
          };
        }
        const effectiveProjectId = orderProjectId || reqProjectId;
        const runFinish = async () => {
          const denied = checkProjectMember(effectiveProjectId, actor, 'write');
          if (denied) return denied;
          const revConflict = assertExpectedRevision(order, expectedRev);
          if (revConflict) return revConflict;
          if (order.status === 'stitched') {
            return {
              status: 409,
              body: { ok: false, code: 'ORDER_ALREADY_FINISHED', error: '订单已完成拼接' },
            };
          }
          if (!Array.isArray(order.tasks) || order.tasks.length === 0) {
            return {
              status: 422,
              body: { ok: false, code: 'ORDER_TASKS_INCOMPLETE', errors: ['订单无有效任务'] },
            };
          }
          if (order.mode === 'production') {
            const segIds = [];
            const seen = new Set();
            for (const t of order.tasks) {
              if (!t || t.bridgeShot || (t.type && t.type !== 'video')) continue;
              const sid = typeof t.segmentId === 'string' ? t.segmentId.trim() : '';
              if (sid && !seen.has(sid)) {
                seen.add(sid);
                segIds.push(sid);
              }
            }
            const missingErrors = [];
            for (const sid of segIds) {
              const pt = order.tasks.find((t) => t && t.segmentId === sid && t.type === 'previs');
              const sketchTasks = order.tasks.filter((t) => t && t.segmentId === sid && t.type === 'sketch');
              if (!pt) missingErrors.push(`段 ${sid} 缺少预演任务（${sid}:previs）`);
              else if (pt.status !== 'done' || !normalizeArtifactInput(pt.artifact)) {
                missingErrors.push(`段 ${sid} 预演任务未完成（${pt.id || `${sid}:previs`}）`);
              }
              if (!sketchTasks.length) missingErrors.push(`段 ${sid} 缺少素描任务（${sid}:sketch）`);
              for (const st of sketchTasks) {
                if (st.status !== 'done' || !normalizeArtifactInput(st.artifact)) {
                  missingErrors.push(`段 ${sid} 素描任务未完成（${st.id || `${sid}:sketch`}）`);
                }
              }
            }
            if (missingErrors.length) {
              return {
                status: 422,
                body: { ok: false, code: 'PREVIS_SKETCH_MISSING', errors: missingErrors },
              };
            }
          }
          const incomplete = order.tasks.filter((t) => t?.status !== 'done' || !normalizeArtifactInput(t?.artifact));
          if (incomplete.length) {
            const ids = incomplete.map((t) => t?.id || t?.segmentId || 'UNKNOWN').join(', ');
            return {
              status: 422,
              body: {
                ok: false,
                code: 'ORDER_TASKS_INCOMPLETE',
                errors: [`存在未完成或缺少产物的任务：${ids}`],
              },
            };
          }
          const qcGate = checkFinalQc(b?.qc || {});
          if (!qcGate.ok) {
            return { status: 422, body: { ok: false, code: qcGate.code, errors: qcGate.errors } };
          }

          const rootDir = artifactRootFor(effectiveProjectId);
          const voiceVerify = verifyPersistedVoiceArtifacts(order, rootDir, config.dataDir);
          if (!voiceVerify.ok) {
            return {
              status: voiceVerify.status || 422,
              body: {
                ok: false,
                code: voiceVerify.code,
                error: voiceVerify.errors[0],
                errors: voiceVerify.errors,
              },
            };
          }

          const verifiedClips = [];
          for (const task of order.tasks) {
            const rawArt = normalizeArtifactInput(task.artifact);
            const artCheck = verifyOrderArtifact(rootDir, config.dataDir, task, rawArt, {
              label: `任务产物(${task.id || task.segmentId || 'UNKNOWN'})`,
              codePrefix: 'ARTIFACT',
              ffprobeBin: b?.ffprobeBin,
            });
            if (!artCheck.ok) {
              return {
                status: artCheck.status,
                body: { ok: false, code: artCheck.code, error: artCheck.errors[0], errors: artCheck.errors },
              };
            }
            if (isVideoArtifact(task, artCheck.meta.path)) {
              verifiedClips.push({
                path: effectiveProjectId ? artCheck.meta.relativePath : artCheck.meta.path,
                hasAudio: artCheck.meta.hasAudio,
                probedDurationSec: artCheck.meta.durationSec,
                shotId: task.segmentId || task.id,
              });
            }
          }

          const rawExplicitOutput = normalizeArtifactInput(b?.outputPath ?? b?.stitchedPath);
          let stitchMeta = null;

          if (rawExplicitOutput) {
            const outCheck = verifyExistingMediaFile(rootDir, config.dataDir, rawExplicitOutput, {
              label: '成片',
              codePrefix: 'STITCH_OUTPUT',
              requireVideo: true,
              requireMp4Header: MP4_EXTS.has(path.extname(rawExplicitOutput).toLowerCase()),
              ffprobeBin: b?.ffprobeBin,
            });
            if (!outCheck.ok) {
              return {
                status: outCheck.status,
                body: { ok: false, code: outCheck.code, error: outCheck.errors[0], errors: outCheck.errors },
              };
            }
            stitchMeta = { ...outCheck.meta, clipCount: verifiedClips.length };
          } else {
            if (verifiedClips.length === 0) {
              return {
                status: 422,
                body: { ok: false, code: 'STITCH_NO_VIDEO_CLIPS', errors: ['无可拼接的视频片段，且未提供已拼接成片'] },
              };
            }
            const rawOutName = b?.outputName ? String(b.outputName) : `${orderId}-final.mp4`;
            const outNameCheck = safeSegment(rawOutName);
            if (!outNameCheck.ok || !outNameCheck.value.toLowerCase().endsWith('.mp4')) {
              return {
                status: 400,
                body: { ok: false, code: 'INVALID_OUTPUT_NAME', error: '成片文件名非法（须为安全的 .mp4 文件名）' },
              };
            }

            if (effectiveProjectId) {
              const rendered = await renderEpisodeMp4(config.dataDir, effectiveProjectId, {
                clips: verifiedClips.map((c) => ({ path: c.path, shotId: c.shotId })),
                outputName: outNameCheck.value,
                aspectRatio: b?.aspectRatio,
                width: b?.width,
                height: b?.height,
                fps: b?.fps,
                alignToSpec: false,
                runQc: false,
                ffmpegBin: b?.ffmpegBin,
                ffprobeBin: b?.ffprobeBin,
              });
              if (!rendered.ok) {
                return {
                  status: rendered.status || 500,
                  body: {
                    ok: false,
                    code: rendered.error || 'FFMPEG_STITCH_FAILED',
                    error: rendered.detail || rendered.error || 'FFmpeg 拼接失败',
                    errors: [rendered.detail || rendered.error || 'FFmpeg 拼接失败'],
                  },
                };
              }
              const outVerify = verifyExistingMediaFile(rootDir, config.dataDir, rendered.relativePath, {
                label: '成片',
                codePrefix: 'STITCH_OUTPUT',
                requireVideo: true,
                requireMp4Header: true,
                ffprobeBin: b?.ffprobeBin,
              });
              if (!outVerify.ok) {
                return {
                  status: outVerify.status,
                  body: { ok: false, code: outVerify.code, error: outVerify.errors[0], errors: outVerify.errors },
                };
              }
              stitchMeta = { ...outVerify.meta, clipCount: verifiedClips.length };
            } else {
              const outFilePath = path.resolve(dir, 'outputs', outNameCheck.value);
              const outSym = checkSymlinkEscape(outFilePath, config.dataDir);
              if (!outSym.ok) {
                return {
                  status: 403,
                  body: { ok: false, code: 'PATH_TRAVERSAL_BLOCKED', error: '成片输出路径符号链接越界' },
                };
              }
              const stitched = stitchUnscopedOrderMp4(config.dataDir, verifiedClips, outFilePath, {
                aspectRatio: b?.aspectRatio,
                width: b?.width,
                height: b?.height,
                fps: b?.fps,
                ffmpegBin: b?.ffmpegBin,
                ffprobeBin: b?.ffprobeBin,
              });
              if (!stitched.ok) {
                return {
                  status: stitched.status,
                  body: { ok: false, code: stitched.code, error: stitched.errors[0], errors: stitched.errors },
                };
              }
              stitchMeta = stitched.stitch;
            }
          }

          const r = finishOrder(order, b?.qc || {}, stitchMeta, {
            ...(voiceVerify.voiceQc ? { voiceQc: voiceVerify.voiceQc } : {}),
          });
          if (!r.ok) return { status: 422, body: r };
          order.revision = (Number(order.revision) || 0) + 1;
          writeJsonAtomicSync(filePath, order);
          return {
            status: 200,
            body: formatRevisionResponse({
              ...r,
              stitch: r.order.output,
              ...(r.voiceQc ? { voiceQc: r.voiceQc, voiceArtifacts: r.voiceQc.artifacts } : {}),
              warnings: r.warnings || [],
            }),
          };
        };

        if (effectiveProjectId) {
          return withProjectLock(lockDir, effectiveProjectId, runFinish);
        }
        return runFinish();
      });
      return send(outcome.status, outcome.body);
    }

    if (p === '/api/orders' && req.method === 'GET') {
      const { filePath } = resolveOrderFile(url.searchParams.get('id'));
      const actor = actorOf(null);
      let order;
      try {
        order = readJsonStrictSync(filePath);
      } catch (err) {
        if (err.code === 'ENOENT') {
          return send(404, { ok: false, code: 'ORDER_NOT_FOUND', error: 'order not found' });
        }
        throw err;
      }
      const orderProjectId = normalizeProjectId(order?.projectId);
      const denied = checkProjectMember(orderProjectId, actor, 'read');
      if (denied) return send(denied.status, denied.body);
      return send(200, formatRevisionResponse({ ok: true, order }));
    }

    return false;
  } catch (err) {
    return send(err.statusCode || 400, {
      ok: false,
      ...(err.code ? { code: err.code } : {}),
      error: err.message,
    });
  }
}
