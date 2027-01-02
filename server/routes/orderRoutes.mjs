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
} from '../../src/core/orderPipeline.js';
import { runTriImageDiagnostics } from '../triImageDiagnostics.mjs';
import { buildDualComparePlan, runCutPreview } from '../cutEvidence.mjs';
import { checkFinalQc } from '../../src/core/dispatchGates.js';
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
  if (task?.type === 'video') return true;
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return VIDEO_EXTS.has(ext);
}

function verifyExistingMediaFile(rootDir, dataDir, rawPath, opts = {}) {
  const {
    label = '产物',
    codePrefix = 'ARTIFACT',
    requireVideo = false,
    requireMp4Header = false,
    ffprobeBin = process.env.FFPROBE_PATH || 'ffprobe',
  } = opts;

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

  const ext = path.extname(realTarget).toLowerCase();
  const relativePath = path.relative(realRoot, realTarget).replace(/\\/g, '/');
  let durationSec = null;
  let hasAudio = null;

  if ((requireMp4Header || (requireVideo && MP4_EXTS.has(ext))) && !hasFtypHeader(realTarget)) {
    return {
      ok: false,
      status: 422,
      code: `${codePrefix}_INVALID_MEDIA`,
      errors: [`${label}缺少有效 MP4 文件头（ftyp）：${relativePath}`],
    };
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

  return {
    ok: true,
    meta: {
      exists: true,
      path: realTarget,
      relativePath,
      bytes: stat.size,
      durationSec,
      hasAudio,
      sha256: sha256File(realTarget),
      verifiedAt: new Date().toISOString(),
    },
  };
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
      const r = createOrder(projectId ? { ...b, projectId } : b);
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
          const task = Array.isArray(order.tasks)
            ? order.tasks.find((x) => x.segmentId === b?.taskId || x.id === b?.taskId)
            : null;
          if (!task) {
            return { status: 422, body: { ok: false, code: 'TASK_NOT_FOUND', errors: ['任务不存在'] } };
          }
          const artCheck = verifyExistingMediaFile(
            artifactRootFor(effectiveProjectId),
            config.dataDir,
            rawArtifact,
            {
              label: '回填产物',
              codePrefix: 'ARTIFACT',
              requireVideo: isVideoArtifact(task, rawArtifact),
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
          return { status: 200, body: formatRevisionResponse(r) };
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
        const task = (order.tasks || []).find((x) => x.segmentId === b?.taskId || x.id === b?.taskId);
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
        order.revision = (Number(order.revision) || 0) + 1;
        writeJsonAtomicSync(filePath, order);
        // 三图只诊断绝不自动批准：order.status 与 qc 不变
        return { status: 200, body: formatRevisionResponse({ ok: true, diagnostics: diag, order }) };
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
          const incomplete = order.tasks.filter((t) => t?.status !== 'done' || !normalizeArtifactInput(t?.artifact));
          if (incomplete.length) {
            const ids = incomplete.map((t) => t?.segmentId || t?.id || 'UNKNOWN').join(', ');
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
          const verifiedClips = [];
          for (const task of order.tasks) {
            const rawArt = normalizeArtifactInput(task.artifact);
            const artCheck = verifyExistingMediaFile(rootDir, config.dataDir, rawArt, {
              label: `任务产物(${task.segmentId || task.id || 'UNKNOWN'})`,
              codePrefix: 'ARTIFACT',
              requireVideo: isVideoArtifact(task, rawArt),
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

          const r = finishOrder(order, b?.qc || {}, stitchMeta);
          if (!r.ok) return { status: 422, body: r };
          order.revision = (Number(order.revision) || 0) + 1;
          writeJsonAtomicSync(filePath, order);
          return { status: 200, body: formatRevisionResponse({ ...r, stitch: r.order.output }) };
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
