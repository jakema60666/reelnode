import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseEnvConfig,
  checkBindSecurity,
  detectSystemBinary,
  createJsonProjectStore,
  createMcpHandlers,
} from './core.mjs';
import {
  verifyTokenSha256,
  assertSafeSegment,
  checkSymlinkEscape,
  resolveSafeMediaRealpath,
  fetchPinnedSafeUrl,
  shouldAttachGeminiKey,
  getMimeType,
  parseHttpRange,
  parseOriginAllowlist,
  resolveCorsOrigin,
  isTrustedHostHeader,
} from './securityR2.mjs';
import { writeWithOptimisticLock, withProjectLock } from './concurrency.mjs';
import {
  listAssetLibrary,
  upsertAssetLibraryItem,
  removeAssetLibraryItem,
  pullAssetLibrarySync,
  pushAssetLibrarySync,
  resolveAssetLibraryConflict,
  exportAssetLibrarySnapshot,
  importAssetLibrarySnapshot,
} from './assetLibrary.mjs';
import {
  listExecutors,
  registerExecutor,
  listQueueTasks,
  enqueueQueueTask,
  claimQueueTask,
  heartbeatQueueTask,
  completeQueueTask,
  failQueueTask,
  releaseQueueTaskLease,
  resumeQueueTask,
  reclaimExpiredLeases,
  cancelQueueTask,
  retryQueueTask,
  handleQueueExternalHandle,
  handleQueueDownloadExpired,
  handleQueueTaskLogRead,
  handleQueueTaskLogAppend,
} from './taskQueue.mjs';
import { GraphEventBus } from './events.mjs';
import { renderPrevisMp4, renderFramingPng } from './previsRender.mjs';
import { framingReference, normalizePrevisPlan } from '../src/core/previsStage.js';
import {
  listPrevisPresets, applyActionPreset, applyCameraPreset, applyFormationPreset, walkTo,
} from '../src/core/previsPresets.js';
import { buildVisionPrompt, stageDraftFromVision, confirmStageDraft } from '../src/core/stageDraftFromImage.js';
import { blockingToStage3d, stageEditsToBlocking } from '../src/core/stage3dScene.js';
import {
  listCanvasTemplates, saveCanvasTemplate, instantiateStoredTemplate,
} from './canvasTemplates.mjs';
import { compileSketchStoryboard, renderSketchStoryboardSvg } from '../src/core/storyboardSheet.js';
import { normalizeDubTracks, buildSrt, compileDubDispatch } from '../src/core/multilingualDub.js';
import {
  loadVoicePipelineState,
  saveVoicePipelineState,
  validateVoiceSample,
  syncVoiceBetweenCanvasAndSpec,
  runVoiceQc,
  saveVoiceReferenceAudio,
  resolveVoiceReferenceFile,
  unbindVoiceReference,
} from './voicePipeline.mjs';
import {
  getTurnaroundStatus,
  enqueueTurnaround,
  dispatchTurnaround,
  backfillTurnaround,
  verifyTurnaround,
  rejectTurnaround,
  rollbackTurnaround,
  checkTurnaroundStale,
} from './turnaroundBackfill.mjs';
import {
  getMulticamGridStatus,
  enqueueMulticamGrid,
  backfillMulticamGrid,
  selectMulticamFirstFrame,
  regenerateMulticamCell,
  rollbackMulticamCell,
  rollbackMulticamGrid,
} from './multicamGrid.mjs';
import {
  getLightingCatalogResponse,
  getShotLightingPresets,
  applyShotLightingPreset,
  clearShotLightingPreset,
  batchInferShotPhotographyParams,
  persistBatchInferPhotographyParams,
  validateProjectId as validateLightingProjectId,
} from './lightingPresets.mjs';
import {
  getWardrobeStateResponse,
  updateCharacterTraits,
  createCharacterOutfit,
  saveCharacterOutfitVersion,
  rollbackCharacterOutfitVersion,
  setActiveCharacterOutfit,
  applyWardrobeShotBinding,
} from './characterWardrobe.mjs';
import {
  getStylePacksStateResponse,
  createCustomStylePack,
  applyProjectStylePack,
  applyShotStylePack,
  clearStylePackAssignment,
  updateViewModeOrder,
} from './stylePacks.mjs';
import {
  getChapterPipelineStatus,
  transitionChapterPipeline,
  blockChapterPipeline,
  unblockChapterPipeline,
  rollbackChapterPipeline,
  resetChapterPipelineStore,
} from './chapterPipeline.mjs';
import {
  loadDirectorStageScene,
  saveDirectorStageScene,
  upsertDirectorStageKeyframes,
  writebackDirectorStage,
} from './directorStage3d.mjs';
import { buildAudioFilterComplex } from './audioGraph.mjs';
import {
  WEB_BRIDGE_REGISTRY,
  VIDEO_ADAPTER_REGISTRY,
  POST_PROCESS_REGISTRY,
  resolveWebBridgeProvider,
  resolveVideoAdapter,
  resolvePostProcessAdapter,
} from './videoRegistry.mjs';
import {
  dispatchBridgeJob,
  dispatchBridgeJobAsync,
  listBridgeJobs,
  scanBridgeInbox,
  getBridgeReceipts,
  inspectBridgeJob,
  settleBridgeReceipt,
  listBridgeAccounts,
  upsertBridgeAccount,
  setActiveBridgeAccount,
  dispatchBridgeBatch,
  dispatchBridgeBatchAsync,
  handleBridgeRecoveryPlan,
  handleBridgeExternalHandle,
  handleBridgeDownloadExpired,
  handleBridgeTaskLogRead,
  handleBridgeTaskLogAppend,
  handleBridgeInboxUpload,
  handleBridgeReleaseReceiptAsync,
  handleReworkTriage,
} from './webBridge.mjs';
import { buildGraphFromStory } from './storyImporter.mjs';
import { parseScriptRequest, importScriptToProject } from './scriptImporter.mjs';
import {
  AGENT_RUNTIME_TOOLS,
  createAgentTask,
  seedAgentTasksFromProject,
  listAgentTasks,
  claimAgentTask,
  reportAgentProgress,
  submitAgentAsset,
  requestAgentReview,
  decideAgentReview,
  getAgentTaskProjectId,
  getAgentReviewProjectId,
  ensureHumanReviewCode,
  rotateHumanReviewCode,
  verifyHumanReviewCredential,
  listAgentEvents,
  createAgentMcpHandlers,
} from './agentRuntime.mjs';
import {
  loadConsistencyState,
  saveConsistencyState,
  upsertCharacterPassport,
  upsertScenePassport,
  composeScamPrompt,
  compileReferencePack,
  buildCharacterTurnaroundPreset,
  buildSceneAnchorGridPreset,
  evaluateContinuityQa,
  createConsistencyMcpHandlers,
} from './consistencyEngine.mjs';
import {
  extractLastSharpFrame,
  loadTailFrameRelays,
  persistTailFrameRelayCandidate,
  confirmTailFrameRelayCandidate,
} from './mediaFrames.mjs';
import {
  loadProductionState,
  preflightShotSubmission,
  preflightBatch,
  recordShotDraft,
  keepShotDraft,
  markDependentsStale,
  reconcileInFlightTasks,
  releaseInFlightShot,
  createProductionMcpHandlers,
} from './productionGuards.mjs';
import {
  registerAsset,
  listAssets,
  markAssetUsed,
  removeAsset,
  exportSceneEditingPackage,
  createAssetPoolMcpHandlers,
} from './assetPool.mjs';
import {
  loadOrchestratorState,
  recordApprovedBrief,
  checkBriefAllowance,
  consumeBriefUsage,
  recordRunTiming,
  estimateDuration,
  selectBestCandidate,
  validateCameraDag,
  validateResumeCache,
  createOrchestratorMcpHandlers,
} from './directorOrchestrator.mjs';
import {
  loadTimelineState,
  sliceShotIntoWindows,
  compileThreePassPrompt,
  buildTimelineJson,
  checkMediaToolchain,
  createTimelineMcpHandlers,
} from './timelinePlanner.mjs';
import {
  loadTimelineEditorState,
  saveTimelineEditorState,
  importSubtitlesToTimelineState,
  startTimelineExportJob,
  getTimelineExportJob,
  listTimelineExportJobs,
  cancelTimelineExportJob,
  recoverTimelineExportJobs,
} from './timelineExport.mjs';
import { buildLastFramePrompt } from '../src/core/imagePromptLock.js';
import { inferPhotographyParams } from '../src/core/lightingPresets.js';
import {
  detectSilenceForMedia,
  planRoughCutForProject,
  applyRoughCutForProject,
} from './smartRoughCutService.mjs';
import {
  previewRenderPlan,
  renderEpisodeMp4,
  createEpisodeRenderMcpHandlers,
} from './episodeRenderer.mjs';
import {
  runEpisodeQc,
  createEpisodeQcMcpHandlers,
} from './episodeQc.mjs';
import {
  getEpisodeSpec,
  saveEpisodeSpec,
  parseScriptToEpisodeSpec,
  createEpisodeSpecMcpHandlers,
} from './episodeSpec.mjs';
import {
  recommendH3Profile,
  compileH3JobSpec,
  checkH3EndpointHealth,
  createH3McpHandlers,
} from './minimaxH3Adapter.mjs';
import { validateMaskPayload, computeOutpaintGeometry } from '../src/lib/round2Features.js';
import {
  getCanvasPresets,
  getProjectReferenceNodes,
  syncProjectReferenceNodes,
  propagateProjectStale,
} from './referenceNodes.mjs';
import {
  ARCHIVE_FORMAT,
  planProjectArchiveExport,
  exportProjectArchiveToStream,
  importProjectArchiveFromFile,
  receiveArchiveUploadToTempFile,
  resolveSafeArchiveFilePath,
} from './projectArchive.mjs';

const MAX_BODY_BYTES = Number(process.env.REELNODE_MAX_BODY_BYTES || 1 * 1024 * 1024); // default 1MB
const UPSTREAM_TIMEOUT_MS = Number(process.env.REELNODE_UPSTREAM_TIMEOUT_MS || 60000);
const UPSTREAM_MAX_BYTES = Number(process.env.REELNODE_UPSTREAM_MAX_BYTES || 8 * 1024 * 1024);
const config = parseEnvConfig(process.env);
const sec = checkBindSecurity(config);
if (!sec.ok) {
  console.error(sec.error);
  process.exit(1);
}

const allowedAiHosts = String(process.env.REELNODE_ALLOWED_AI_HOSTS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const corsAllowlist = parseOriginAllowlist(process.env.REELNODE_CORS_ORIGIN || '');
const trustedHosts = String(process.env.REELNODE_TRUSTED_HOSTS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const ALLOW_HEADERS = 'Content-Type, Authorization, X-Reelnode-Token, If-Match, X-Client-Id, X-Reelnode-Device-Id, X-Reelnode-Client, X-Reelnode-Human-Review-Token, X-Reelnode-Human-Confirmation, X-ReelNode-Review-Intent';
const ALLOW_METHODS = 'GET, POST, PUT, DELETE, OPTIONS';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CANVAS_DIR = path.join(REPO_ROOT, 'canvas');

const store = createJsonProjectStore(config.dataDir);
const lockDir = path.join(config.dataDir, 'locks');
const eventBus = new GraphEventBus();
const mcpHandlers = {
  ...createMcpHandlers(store),
  ...createAgentMcpHandlers(config.dataDir, store, eventBus),
  ...createConsistencyMcpHandlers(config.dataDir),
  ...createProductionMcpHandlers(config.dataDir),
  ...createAssetPoolMcpHandlers(config.dataDir),
  ...createOrchestratorMcpHandlers(config.dataDir),
  ...createTimelineMcpHandlers(config.dataDir),
  ...createEpisodeRenderMcpHandlers(config.dataDir, { eventBus }),
  ...createEpisodeQcMcpHandlers(config.dataDir),
  ...createEpisodeSpecMcpHandlers(config.dataDir),
  ...createH3McpHandlers(),
};
const distDir = path.resolve('dist');
const activeResponses = new Set();
const activeRenderJobs = new Map();

function safeLockKey(scope, projectId = 'default') {
  const clean = String(projectId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'default';
  return `${scope}__${clean}`;
}

function getCorsHeaders(req) {
  const reqOrigin = req?.headers?.origin ? String(req.headers.origin) : '';
  const allowedOrigin = reqOrigin ? resolveCorsOrigin(reqOrigin, corsAllowlist) : null;
  const headers = {
    Vary: 'Origin',
    'Access-Control-Allow-Headers': ALLOW_HEADERS,
    'Access-Control-Allow-Methods': ALLOW_METHODS,
  };
  if (allowedOrigin) {
    headers['Access-Control-Allow-Origin'] = allowedOrigin;
  }
  return headers;
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const req = res.req;
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    ...getCorsHeaders(req),
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function sendError(res, status, error, extra = {}, extraHeaders = {}) {
  const body = { ok: false, error, ...(extra && typeof extra === 'object' ? extra : {}) };
  return sendJson(res, status, body, extraHeaders);
}

function hasCustomHeaderEvidence(req) {
  const h = req?.headers || {};
  if (h['x-reelnode-client'] || h['x-client-id'] || h['x-reelnode-device-id'] || h['x-reelnode-review-intent']) return true;
  const ct = String(h['content-type'] || '').toLowerCase();
  return ct.includes('application/json');
}

const AGENT_REVIEW_DECISION_RE = /^\/api\/agent\/reviews\/([^/]+)\/decision$/;

function serveStaticFile(res, targetPath, rootDir, extraHeaders = {}) {
  const normRoot = path.resolve(rootDir);
  if (!fs.existsSync(normRoot)) return sendError(res, 404, 'Not found');
  const realRoot = fs.realpathSync(normRoot);
  const sym = checkSymlinkEscape(targetPath, normRoot);
  if (!sym.ok) return sendError(res, 403, 'PATH_TRAVERSAL_BLOCKED');
  if (!fs.existsSync(targetPath)) return sendError(res, 404, 'Not found');
  const realTarget = fs.realpathSync(targetPath);
  if (!realTarget.startsWith(realRoot + path.sep)) {
    return sendError(res, 403, 'PATH_TRAVERSAL_BLOCKED');
  }
  const stat = fs.statSync(realTarget);
  if (!stat.isFile()) return sendError(res, 404, 'Not found');
  res.writeHead(200, {
    'Content-Type': getMimeType(realTarget),
    'Content-Length': stat.size,
    'X-Content-Type-Options': 'nosniff',
    ...getCorsHeaders(res.req),
    ...extraHeaders,
  });
  return fs.createReadStream(realTarget).pipe(res);
}

function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    let rejected = false;
    req.on('data', (chunk) => {
      if (rejected) return;
      size += chunk.length;
      if (size > maxBytes) {
        const err = new Error('Payload Too Large');
        err.statusCode = 413;
        rejected = true;
        req.resume();
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (rejected) return;
      if (size === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8'), (k, v) =>
          k === '__proto__' || k === 'constructor' || k === 'prototype' ? undefined : v
        ));
      } catch {
        const err = new Error('Invalid JSON');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

const LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.');

function hasValidBearer(req, url) {
  if (url.searchParams.has('token') || url.searchParams.has('access_token')) {
    return false;
  }
  if (!config.accessToken) return false;
  const auth = String(req.headers.authorization || '');
  const xTok = String(req.headers['x-reelnode-token'] || '');
  const candidate = auth.startsWith('Bearer ') ? auth.slice(7).trim() : xTok.trim();
  return verifyTokenSha256(candidate, config.accessToken);
}

function isAuthorized(req, url) {
  // Explicitly reject query-string tokens to prevent leakage into logs/referers
  if (url.searchParams.has('token') || url.searchParams.has('access_token')) {
    return false;
  }
  if (!config.accessToken) {
    return config.host === LOOPBACK_IPV4 || config.host === 'localhost' || config.host === '::1';
  }
  return hasValidBearer(req, url);
}

const server = http.createServer(async (req, res) => {
  activeResponses.add(res);
  res.on('close', () => activeResponses.delete(res));

  const rawReqPath = String(req.url || '/').split('?')[0];
  const url = new URL(req.url || '/', `http://${req.headers.host || LOOPBACK_IPV4}`);
  const reqOrigin = req.headers.origin ? String(req.headers.origin) : '';
  const allowedOrigin = reqOrigin ? resolveCorsOrigin(reqOrigin, corsAllowlist) : null;

  if (req.method === 'OPTIONS') {
    if (reqOrigin && !allowedOrigin) {
      return sendError(res, 403, 'ORIGIN_NOT_ALLOWED');
    }
    const preflightHeaders = {
      Vary: 'Origin',
      'Access-Control-Allow-Headers': ALLOW_HEADERS,
      'Access-Control-Allow-Methods': ALLOW_METHODS,
    };
    if (allowedOrigin) preflightHeaders['Access-Control-Allow-Origin'] = allowedOrigin;
    res.writeHead(204, preflightHeaders);
    return res.end();
  }

  if (url.pathname === '/api/health' && req.method === 'GET') {
    if (reqOrigin && !allowedOrigin) {
      return sendError(res, 403, 'ORIGIN_NOT_ALLOWED');
    }
    return sendJson(res, 200, {
      ok: true,
      service: 'reelnode-server',
      version: '2.3.0',
      hasGeminiKey: config.hasGeminiKey,
      hasOpenaiKey: config.hasOpenaiKey,
      ffmpeg: detectSystemBinary('ffmpeg'),
      ffprobe: detectSystemBinary('ffprobe'),
      defaultMode: 'WEB_BRIDGE', webProviders: Object.keys(WEB_BRIDGE_REGISTRY), videoAdapters: Object.keys(VIDEO_ADAPTER_REGISTRY),
      projectCount: store.list().length,
    });
  }

  if (url.pathname.startsWith('/api/') || url.pathname === '/mcp') {
    if (!isAuthorized(req, url)) {
      return sendError(res, 401, 'Unauthorized');
    }
    // Non-Bearer requests (unauthenticated loopback mode) must pass Host + Origin + CSRF header checks.
    if (!hasValidBearer(req, url)) {
      if (!isTrustedHostHeader(req.headers.host, trustedHosts)) {
        return sendError(res, 403, 'HOST_NOT_ALLOWED');
      }
      if (reqOrigin) {
        if (!allowedOrigin) {
          return sendError(res, 403, 'ORIGIN_NOT_ALLOWED');
        }
        const isWrite = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS';
        if (isWrite && !hasCustomHeaderEvidence(req)) {
          return sendError(res, 403, 'CSRF_HEADER_REQUIRED');
        }
      }
    }
  }

  // Canvas Reference Nodes, Presets & STALE Propagation API
  if (url.pathname === '/api/canvas/presets' && req.method === 'GET') {
    return sendJson(res, 200, getCanvasPresets());
  }

  if (url.pathname === '/api/canvas/reference-nodes' && req.method === 'GET') {
    const projectId = url.searchParams.get('projectId') || 'default';
    const out = getProjectReferenceNodes(config.dataDir, store, projectId);
    return sendJson(res, out.status || (out.ok ? 200 : 400), out);
  }

  if (url.pathname === '/api/canvas/reference-nodes/sync' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () =>
        syncProjectReferenceNodes(config.dataDir, store, projectId, body)
      );
      if (out.ok) {
        eventBus.emit(projectId, { op: 'reference_nodes_sync', revision: out.revision, staleCount: out.staleNodes?.length || 0 }, String(req.headers['x-client-id'] || 'canvas'));
      }
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/canvas/reference-nodes/stale' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () =>
        propagateProjectStale(config.dataDir, store, projectId, body.sourceNodeId, body.reason || 'reference_updated')
      );
      if (out.ok) {
        eventBus.emit(projectId, { op: 'reference_stale_propagated', sourceNodeId: body.sourceNodeId, staleNodeIds: out.staleNodeIds }, String(req.headers['x-client-id'] || 'canvas'));
      }
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  // Live SSE push endpoint
  if (url.pathname === '/api/events' && req.method === 'GET') {
    const filterProject = url.searchParams.get('projectId') || '';
    const sseHeaders = {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Content-Type-Options': 'nosniff',
      Vary: 'Origin',
    };
    if (allowedOrigin) sseHeaders['Access-Control-Allow-Origin'] = allowedOrigin;
    res.writeHead(200, sseHeaders);
    res.write(': connected\n\n');
    const unsub = eventBus.subscribe((ev) => {
      if (filterProject && ev.projectId !== filterProject) return;
      if (res.destroyed || res.writableEnded) {
        unsub();
        return;
      }
      try {
        res.write(`data: ${JSON.stringify(ev)}\n\n`);
      } catch {
        unsub();
      }
    });
    const cleanup = () => unsub();
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
    return;
  }

  // Agent Autonomous Execution Protocol (Subscription-First Live Studio)
  if (url.pathname === '/api/agent/tasks' && req.method === 'GET') {
    const status = url.searchParams.get('status') || '';
    const projectId = url.searchParams.get('projectId') || '';
    return sendJson(res, 200, listAgentTasks(config.dataDir, { status, projectId }));
  }

  if (url.pathname === '/api/agent/tasks' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const out = await withProjectLock(lockDir, '_agent_runtime', () => createAgentTask(config.dataDir, body));
      if (!out.ok) return sendJson(res, out.status || 400, out);
      return sendJson(res, 201, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/agent/tasks/seed' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, '_agent_runtime', () =>
        seedAgentTasksFromProject(config.dataDir, store, projectId, {
          requireReviewDefault: Boolean(body.requireReviewDefault),
          onlyTypes: Array.isArray(body.onlyTypes) ? body.onlyTypes : undefined,
        })
      );
      if (!out.ok) return sendJson(res, out.status || 400, out);
      return sendJson(res, 200, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/agent/events' && req.method === 'GET') {
    const limit = Number(url.searchParams.get('limit') || 200);
    const projectId = url.searchParams.get('projectId') || '';
    return sendJson(res, 200, listAgentEvents(config.dataDir, { limit, projectId }));
  }

  const agentTaskMatch = /^\/api\/agent\/tasks\/([^/]+)\/(claim|progress|submit|review)$/.exec(url.pathname);
  if (agentTaskMatch && req.method === 'POST') {
    const action = agentTaskMatch[2];
    try {
      const taskId = decodeURIComponent(agentTaskMatch[1]);
      const body = await readJsonBody(req);
      const out = await withProjectLock(lockDir, '_agent_runtime', () => {
        if (action === 'claim') return claimAgentTask(config.dataDir, taskId, body);
        if (action === 'progress') return reportAgentProgress(config.dataDir, taskId, body);
        if (action === 'submit') {
          const targetProjectId = getAgentTaskProjectId(config.dataDir, taskId);
          const pCheck = targetProjectId ? assertSafeSegment(targetProjectId) : { ok: false };
          if (pCheck.ok && pCheck.value !== '_agent_runtime') {
            return withProjectLock(lockDir, pCheck.value, () =>
              submitAgentAsset(config.dataDir, store, taskId, body)
            );
          }
          return submitAgentAsset(config.dataDir, store, taskId, body);
        }
        return requestAgentReview(config.dataDir, taskId, body);
      });
      if (!out.ok) return sendJson(res, out.status || 400, out);
      if (out.event) {
        eventBus.emit(out.event.projectId, out.event, String(req.headers['x-client-id'] || body.agentId || 'agent'));
      }
      return sendJson(res, 200, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  const agentReviewMatch = AGENT_REVIEW_DECISION_RE.exec(url.pathname);
  if (agentReviewMatch && req.method === 'POST') {
    try {
      const nodeId = decodeURIComponent(agentReviewMatch[1]);
      const body = await readJsonBody(req);
      // Never trust client-supplied humanProof or spoofable Origin/intent headers.
      // Only independent human credentials (REELNODE_HUMAN_REVIEW_TOKEN or .human-review-code) qualify.
      const cred = verifyHumanReviewCredential(req.headers, config.dataDir, process.env);
      const safeBody = {
        decision: body?.decision,
        feedback: body?.feedback,
        projectId: body?.projectId,
        reviewerId: body?.reviewerId,
        reviewerType: body?.reviewerType,
        humanProof: cred.ok === true,
      };
      const out = await withProjectLock(lockDir, '_agent_runtime', () => {
        const targetProjectId = getAgentReviewProjectId(config.dataDir, nodeId, safeBody.projectId);
        const pCheck = targetProjectId ? assertSafeSegment(targetProjectId) : { ok: false };
        if (pCheck.ok && pCheck.value !== '_agent_runtime') {
          return withProjectLock(lockDir, pCheck.value, () =>
            decideAgentReview(config.dataDir, store, nodeId, safeBody)
          );
        }
        return decideAgentReview(config.dataDir, store, nodeId, safeBody);
      });
      if (!out.ok) return sendError(res, out.status || 400, out.error, out);
      if (String(safeBody.reviewerType || '').trim().toLowerCase() === 'human' && cred.ok === true && cred.mode === 'confirmation_code') {
        rotateHumanReviewCode(config.dataDir, process.env);
      }
      if (out.event) {
        eventBus.emit(out.event.projectId, out.event, String(req.headers['x-client-id'] || 'reviewer'));
      }
      return sendJson(res, 200, out);
    } catch (err) {
      return sendError(res, err.statusCode || 400, err.message, err.code ? { code: err.code } : {});
    }
  }


  // Character & Scene Consistency Engine (Round 13)
  if (url.pathname === '/api/consistency/passports' && req.method === 'GET') {
    const projectId = url.searchParams.get('projectId') || 'default';
    const loaded = loadConsistencyState(config.dataDir, projectId);
    if (!loaded.ok) return sendJson(res, 400, loaded);
    return sendJson(res, 200, { ok: true, projectId: loaded.projectId, characters: loaded.state.characters, scenes: loaded.state.scenes });
  }

  if (url.pathname === '/api/consistency/passports' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const kind = String(body.kind || 'character').toLowerCase();
      const out = await withProjectLock(lockDir, projectId, () => {
        const before = loadConsistencyState(config.dataDir, projectId);
        const inputPassport = body.passport || body;
        const pid = String(inputPassport?.id || (kind === 'scene' ? 'scene_main' : 'hero')).trim();
        const existed = before.ok && Boolean(
          kind === 'scene' ? before.state.scenes[pid] : before.state.characters[pid]
        );
        const resUpsert = kind === 'scene'
          ? upsertScenePassport(config.dataDir, projectId, inputPassport)
          : upsertCharacterPassport(config.dataDir, projectId, inputPassport);
        if (!resUpsert.ok) return resUpsert;
        const staleCascade = existed
          ? markDependentsStale(config.dataDir, projectId, resUpsert.passport.id, `${kind}_passport_updated`)
          : null;
        return { ...resUpsert, updated: existed, staleCascade };
      });
      if (!out.ok) return sendJson(res, out.status || 400, out);
      return sendJson(res, 201, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/consistency/compile' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const loaded = loadConsistencyState(config.dataDir, projectId);
      if (!loaded.ok) return sendJson(res, 400, loaded);

      if (body.preset === 'character_turnaround' || body.preset === 'scene_9_grid') {
        const targetId = String(body.id || '');
        if (body.preset === 'scene_9_grid') {
          const sc = body.scenePassport || loaded.state.scenes[targetId];
          if (!sc) return sendJson(res, 404, { ok: false, error: `SCENE_NOT_FOUND:${targetId}` });
          return sendJson(res, 200, buildSceneAnchorGridPreset(sc, body));
        }
        const ch = body.characterPassport || loaded.state.characters[targetId];
        if (!ch) return sendJson(res, 404, { ok: false, error: `CHARACTER_NOT_FOUND:${targetId}` });
        return sendJson(res, 200, buildCharacterTurnaroundPreset(ch, body));
      }

      const charIds = Array.isArray(body.characterIds) ? body.characterIds : [];
      const characterPassports = Array.isArray(body.characterPassports)
        ? body.characterPassports
        : charIds.map((id) => loaded.state.characters[id]).filter(Boolean);
      const scenePassport = body.scenePassport || (body.sceneId ? loaded.state.scenes[body.sceneId] || null : null);

      const promptOut = composeScamPrompt({
        characterPassports,
        scenePassport,
        scam: body.scam || {},
        modelPreset: body.modelPreset || 'omni-flow-web',
        aspectRatio: body.aspectRatio || '9:16',
        styleTail: body.styleTail || '',
        includeNoSubtitles: body.includeNoSubtitles !== false,
        stripFiller: Boolean(body.stripFiller),
      });

      let referencePack = null;
      if (Array.isArray(body.slots)) {
        referencePack = compileReferencePack({
          slots: body.slots,
          modelPreset: body.modelPreset || 'omni-flow-web',
          maxSlots: body.maxSlots || 5,
          requireMasterAnchors: body.requireMasterAnchors !== false,
        });
        if (!referencePack.ok) return sendJson(res, referencePack.status || 400, referencePack);
      }

      return sendJson(res, 200, { ok: true, ...promptOut, referencePack });
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/consistency/qa' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const result = evaluateContinuityQa({ ...body, projectId });
      if (!result.ok) return sendJson(res, result.status || 400, result);

      await withProjectLock(lockDir, projectId, () => {
        const loaded = loadConsistencyState(config.dataDir, projectId);
        if (loaded.ok) {
          loaded.state.qaHistory.push(result);
          saveConsistencyState(config.dataDir, projectId, loaded.state);
        }
      });

      let reviewOutcome = null;
      if (body.applyToReview && body.nodeId) {
        reviewOutcome = await withProjectLock(lockDir, '_agent_runtime', () => {
          const targetProjectId = getAgentReviewProjectId(config.dataDir, body.nodeId, projectId);
          const pCheck = targetProjectId ? assertSafeSegment(targetProjectId) : { ok: false };
          const invoke = () => decideAgentReview(config.dataDir, store, body.nodeId, {
            projectId,
            decision: result.verdict === 'PASS' ? 'approve' : 'reject',
            feedback: result.reworkFeedback || 'Continuity QA passed against master anchor',
            reviewerType: 'qa_agent',
            reviewerId: 'consistency-qa',
            humanProof: false,
          });
          if (pCheck.ok && pCheck.value !== '_agent_runtime') {
            return withProjectLock(lockDir, pCheck.value, invoke);
          }
          return invoke();
        });
        if (reviewOutcome?.ok && reviewOutcome.event) {
          eventBus.emit(reviewOutcome.event.projectId, reviewOutcome.event, String(req.headers['x-client-id'] || 'consistency-qa'));
        }
      }

      return sendJson(res, 200, { ...result, reviewOutcome });
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  // Previs channel: framing-shot composition + previs video render.
  // Body: { projectId, blocking, durationSec, fps, walkKeyframes, cameraKeyframes }
  if (url.pathname === '/api/previs/framing' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      if (!body.blocking || typeof body.blocking !== 'object') {
        return sendJson(res, 422, { ok: false, error: 'PREVIS_BLOCKING_REQUIRED', message: '取景构图需要站位表 blocking' });
      }
      const framing = framingReference(body.blocking, { framingSlot: 1 });
      return sendJson(res, 200, {
        ok: true, id: framing.id, name: framing.name,
        mimeType: framing.mimeType, dataUri: framing.dataUri,
        composition: framing.composition, declaration: framing.declaration,
      });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/previs/render' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const projCheck = assertSafeSegment(projectId, 'projectId');
      if (!projCheck.ok) return sendJson(res, 400, { ok: false, error: projCheck.error });
      if (!body.blocking || typeof body.blocking !== 'object') {
        return sendJson(res, 422, { ok: false, error: 'PREVIS_BLOCKING_REQUIRED', message: '预演渲染需要站位表 blocking' });
      }
      const segRaw = String(body.segmentId || body.blocking.segmentId || 'SEG1');
      const segCheck = assertSafeSegment(segRaw, 'segmentId');
      if (!segCheck.ok) return sendJson(res, 400, { ok: false, error: segCheck.error });
      const plan = normalizePrevisPlan(body.blocking, body);
      if (!plan.ok) {
        return sendJson(res, 422, { ok: false, error: 'PREVIS_PLAN_INVALID', errors: plan.errors, message: plan.errors.map((e) => e.message).join('；') });
      }
      const outDir = path.join(config.dataDir, 'projects', projCheck.value, 'previs');
      const mp4Path = path.join(outDir, `${segCheck.value}-previs.mp4`);
      const pngPath = path.join(outDir, `${segCheck.value}-framing.png`);
      const rendered = await renderPrevisMp4(body.blocking, { ...body, outPath: mp4Path });
      const framingPng = await renderFramingPng(body.blocking, { ...body, outPath: pngPath });
      const framing = framingReference(body.blocking, { framingSlot: 1 });
      return sendJson(res, 200, {
        ok: true,
        previsVideo: {
          path: mp4Path, bytes: rendered.bytes, durationSec: rendered.durationSec,
          fps: rendered.fps, frameCount: rendered.frameCount,
          width: rendered.width, height: rendered.height,
          probeDurationSec: rendered.probeDurationSec, codec: rendered.codec,
        },
        framing: {
          pngPath, bytes: framingPng.bytes, id: framing.id,
          composition: framing.composition, declaration: framing.declaration,
        },
        plan: rendered.plan,
      });
    } catch (err) {
      return sendJson(res, err.code === 'PREVIS_PLAN_INVALID' ? 422 : 400,
        { ok: false, error: err.code || err.message, message: err.message, errors: err.errors || undefined });
    }
  }

  // Previs P1: preset library (action/camera/formation), walkTo,
  // image-to-staging draft, true 3D stage spec + drag writeback.
  if (url.pathname === '/api/previs/presets' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, ...listPrevisPresets() });
  }

  if (url.pathname === '/api/previs/apply-preset' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      if (!body.blocking || typeof body.blocking !== 'object') {
        return sendJson(res, 422, { ok: false, error: 'PREVIS_BLOCKING_REQUIRED', message: '预设应用需要站位表 blocking' });
      }
      const kind = String(body.kind || '');
      const result = kind === 'action' ? applyActionPreset(body.blocking, body)
        : kind === 'camera' ? applyCameraPreset(body.blocking, body)
          : kind === 'formation' ? applyFormationPreset(body.blocking, body)
            : kind === 'walkto' ? walkTo(body.blocking, body)
              : { ok: false, errors: [{ code: 'PRESET_KIND_UNKNOWN', message: 'kind 须为 action/camera/formation/walkto' }] };
      if (!result.ok) {
        return sendJson(res, 422, { ok: false, error: result.errors[0]?.code || 'PRESET_INVALID', errors: result.errors, message: result.errors.map((e) => e.message).join('；') });
      }
      return sendJson(res, 200, { ok: true, kind, ...result });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/previs/stage-draft' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      if (body.vision === undefined && body.visionJson === undefined) {
        // No vision result yet: hand back the exact prompt contract for
        // the caller's vision model (<=4 reference images).
        return sendJson(res, 200, {
          ok: true, status: 'awaiting_vision',
          prompt: buildVisionPrompt(body),
          maxReferenceImages: 4,
          message: '把参考图（≤4张）与 prompt 交视觉模型，结果 JSON 回传本接口 vision 字段出草案',
        });
      }
      const draft = stageDraftFromVision(body.vision ?? body.visionJson, body);
      if (!draft.blocking) {
        return sendJson(res, 422, { ok: false, error: draft.errors[0]?.code || 'STAGE_DRAFT_INVALID', errors: draft.errors, message: draft.errors.map((e) => e.message).join('；') });
      }
      return sendJson(res, draft.ok ? 200 : 422, { ...draft, topDownSvg: undefined });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/previs/stage-draft/confirm' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const result = confirmStageDraft(body.draft || body, body);
      if (!result.ok) {
        return sendJson(res, 422, { ok: false, error: result.errors[0]?.code || 'STAGE_DRAFT_CONFIRM_FAILED', errors: result.errors, message: result.errors.map((e) => e.message).join('；'), status: result.status, productionEligible: false });
      }
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/previs/stage3d' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      if (!body.blocking || typeof body.blocking !== 'object') {
        return sendJson(res, 422, { ok: false, error: 'PREVIS_BLOCKING_REQUIRED', message: '3D 台需要站位表 blocking' });
      }
      if (Array.isArray(body.edits) || body.cameraEdit) {
        const blocking = stageEditsToBlocking(body.blocking, body.edits || [], body.cameraEdit || null);
        return sendJson(res, 200, { ok: true, blocking, stage3d: blockingToStage3d(blocking, body) });
      }
      return sendJson(res, 200, { ok: true, stage3d: blockingToStage3d(body.blocking, body) });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // Canvas templates: save skeleton, instantiate per episode with
  // fresh cast / style pack / voice bindings (version-checked).
  if (url.pathname === '/api/templates' && req.method === 'GET') {
    try { return sendJson(res, 200, listCanvasTemplates(config.dataDir)); }
    catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  }
  if (url.pathname === '/api/templates' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const result = saveCanvasTemplate(config.dataDir, body);
      return sendJson(res, result.ok ? 200 : (result.status || 422), result);
    } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  }
  if (url.pathname === '/api/templates/instantiate' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const result = instantiateStoredTemplate(config.dataDir, body);
      return sendJson(res, result.ok ? 200 : (result.status || 422), result);
    } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  }

  // Sketch storyboard （素描五色标注）: compile + deterministic SVG page.
  if (url.pathname === '/api/storyboard/sketch' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const compiled = compileSketchStoryboard({
        shots: body.shots || body.storyboardShots || [],
        references: Array.isArray(body.references) ? body.references : [],
        aspect: body.aspect || '16:9',
      });
      if (!compiled.ok) {
        return sendJson(res, 422, { ok: false, error: compiled.error, message: compiled.message });
      }
      const pageIndex = Math.min(
        Math.max(0, Math.floor(Number(body.pageIndex) || 0)), compiled.pageCount - 1,
      );
      const page = compiled.pages[pageIndex];
      const svg = renderSketchStoryboardSvg(page, {
        width: Math.min(2736, Math.max(800, Number(body.width) || 1600)),
        height: Math.min(2048, Math.max(450, Number(body.height) || 900)),
        title: String(body.title || ''),
      });
      let svgPath = null;
      if (body.projectId) {
        const projCheck = assertSafeSegment(String(body.projectId), 'projectId');
        if (!projCheck.ok) return sendJson(res, 400, { ok: false, error: projCheck.error });
        const segCheck = assertSafeSegment(String(body.segmentId || 'SEG1'), 'segmentId');
        if (!segCheck.ok) return sendJson(res, 400, { ok: false, error: segCheck.error });
        const outDir = path.join(config.dataDir, 'projects', projCheck.value, 'storyboard');
        fs.mkdirSync(outDir, { recursive: true });
        svgPath = path.join(outDir, `${segCheck.value}-sketch-storyboard.svg`);
        fs.writeFileSync(svgPath, svg);
      }
      return sendJson(res, 200, {
        ok: true, variant: 'sketch', pageIndex, pageCount: compiled.pageCount,
        cellCount: page.cellCount, cells: page.cells, legend: page.legend,
        prompt: page.prompt, svg, svgPath,
        svgDataUri: `data:image/svg+xml;base64,${Buffer.from(svg, 'utf-8').toString('base64')}`,
      });
    } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  }

  // Multilingual dub tracks + per-language SRT export.
  if (url.pathname === '/api/dub/tracks' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const dub = normalizeDubTracks(body);
      return sendJson(res, dub.ok ? 200 : 422, dub);
    } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  }
  if (url.pathname === '/api/dub/srt' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const dub = normalizeDubTracks(body);
      if (!dub.ok) return sendJson(res, 422, dub);
      const language = String(body.language || dub.languages[0] || dub.sourceLanguage);
      const built = buildSrt(dub, language, {
        speakerPrefix: body.speakerPrefix !== false,
        fallbackToSource: body.fallbackToSource === true,
      });
      let srtPath = null;
      if (body.projectId) {
        const projCheck = assertSafeSegment(String(body.projectId), 'projectId');
        if (!projCheck.ok) return sendJson(res, 400, { ok: false, error: projCheck.error });
        const langCheck = assertSafeSegment(language, 'language');
        if (!langCheck.ok) return sendJson(res, 400, { ok: false, error: langCheck.error });
        const outDir = path.join(config.dataDir, 'projects', projCheck.value, 'dub');
        fs.mkdirSync(outDir, { recursive: true });
        srtPath = path.join(outDir, `${langCheck.value}.srt`);
        fs.writeFileSync(srtPath, built.srt);
      }
      return sendJson(res, 200, { ok: true, ...built, srtPath, warnings: dub.warnings });
    } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  }
  if (url.pathname === '/api/dub/dispatch' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const dub = normalizeDubTracks(body);
      if (!dub.ok) return sendJson(res, 422, dub);
      const result = compileDubDispatch(dub, String(body.lineId || ''), String(body.language || ''));
      return sendJson(res, result.ok ? 200 : 422, result);
    } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  }

  if (url.pathname === '/api/media/extract-last-frame' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const projCheck = assertSafeSegment(projectId, 'projectId');
      if (!projCheck.ok) return sendJson(res, 400, { ok: false, error: projCheck.error });
      const out = await extractLastSharpFrame(config.dataDir, {
        projectId: projCheck.value,
        videoRelPath: String(body.videoRelPath || body.filePath || ''),
        outputRelPath: String(body.outputRelPath || ''),
        offsetSec: body.offsetSec,
        backtrackFrames: body.backtrackFrames,
        prevSegment: body.prevSegment,
        nextSegment: body.nextSegment,
        nextAssets: body.nextAssets,
        sourceSegmentId: body.sourceSegmentId,
        sceneId: body.sceneId,
        shotSize: body.shotSize,
        aspectRatio: body.aspectRatio,
        targetAspectRatio: body.targetAspectRatio,
        strictAssetCount: body.strictAssetCount,
        hardCap: body.hardCap,
        forceBreak: body.forceBreak,
      });
      let relayRecord = null;
      if (out.relayCandidate && body.persistCandidate !== false) {
        relayRecord = await withProjectLock(lockDir, projCheck.value, () =>
          persistTailFrameRelayCandidate(config.dataDir, store, projCheck.value, out.relayCandidate, {
            nextNodeId: body.nextNodeId ? String(body.nextNodeId) : '',
            candidateId: body.candidateId ? String(body.candidateId) : '',
          })
        );
      }
      return sendJson(res, out.status || (out.ok ? 200 : 400), {
        ...out,
        ...(relayRecord?.ok ? { candidateId: relayRecord.candidateId, relayPersisted: true, relayNodeUpdated: relayRecord.nodeUpdated } : {}),
      });
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/media/relay-tail-frame' && req.method === 'GET') {
    const projectId = url.searchParams.get('projectId') || 'default';
    const loaded = loadTailFrameRelays(config.dataDir, projectId);
    if (!loaded.ok) return sendJson(res, 400, loaded);
    return sendJson(res, 200, { ok: true, ...loaded.state });
  }

  if (url.pathname === '/api/media/relay-tail-frame/confirm' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const projCheck = assertSafeSegment(projectId, 'projectId');
      if (!projCheck.ok) return sendJson(res, 400, { ok: false, error: projCheck.error });
      const out = await withProjectLock(lockDir, projCheck.value, () =>
        confirmTailFrameRelayCandidate(config.dataDir, store, projCheck.value, body)
      );
      if (out.ok) {
        eventBus.emit(projCheck.value, {
          op: 'tail_frame_relay_confirmed',
          candidateId: out.candidateId,
          fromSegmentId: out.relay?.fromSegmentId || null,
          toSegmentId: out.relay?.toSegmentId || null,
          mode: out.relay?.mode || null,
          status: out.relay?.status || null,
          active: Boolean(out.relay?.active),
          revision: out.revision,
        }, String(req.headers['x-client-id'] || 'relay'));
      }
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }


  // Production Reliability Guards (Round 14)
  if (url.pathname === '/api/production/state' && req.method === 'GET') {
    const projectId = url.searchParams.get('projectId') || 'default';
    const loaded = loadProductionState(config.dataDir, projectId);
    if (!loaded.ok) return sendJson(res, 400, loaded);
    return sendJson(res, 200, { ok: true, ...loaded.state });
  }

  if (url.pathname === '/api/production/preflight' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () => {
        if (Array.isArray(body.shots)) {
          return preflightBatch(config.dataDir, projectId, body.shots, body.opts || {});
        }
        return preflightShotSubmission(config.dataDir, projectId, body.shotSpec || body, body.opts || {});
      });
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/production/drafts' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () =>
        recordShotDraft(config.dataDir, projectId, body)
      );
      return sendJson(res, out.status || (out.ok ? 201 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/production/drafts/keep' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () =>
        keepShotDraft(config.dataDir, projectId, body.shotId, body.draftId, {
          overrideAspectRatio: Boolean(body.overrideAspectRatio),
        })
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/production/stale' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () =>
        markDependentsStale(config.dataDir, projectId, body.upstreamId, body.reason || 'upstream_updated')
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/production/recover' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () =>
        reconcileInFlightTasks(config.dataDir, projectId)
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/production/release' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () =>
        releaseInFlightShot(config.dataDir, projectId, body.shotId, {
          status: body.status,
          reason: body.reason,
        })
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }


  // Shared Project Asset Pool & Scene-Ordered Editing Package (Round 15)
  if (url.pathname === '/api/assets' && req.method === 'GET') {
    const projectId = url.searchParams.get('projectId') || 'default';
    const filters = {
      kind: url.searchParams.get('kind') || '',
      sceneId: url.searchParams.get('sceneId') || '',
      shotId: url.searchParams.get('shotId') || '',
      tag: url.searchParams.get('tag') || '',
      protected: url.searchParams.get('protected') ?? undefined,
    };
    const out = listAssets(config.dataDir, projectId, filters);
    return sendJson(res, out.status || (out.ok ? 200 : 400), out);
  }

  if (url.pathname === '/api/assets' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () =>
        registerAsset(config.dataDir, projectId, body.asset || body, { expectedRevision: body.expectedRevision })
      );
      return sendJson(res, out.status || (out.ok ? 201 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/assets/use' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () =>
        markAssetUsed(config.dataDir, projectId, body.assetId, body.usedByNodeId, { expectedRevision: body.expectedRevision })
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/assets/remove' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () =>
        removeAsset(config.dataDir, projectId, body.assetId, {
          force: Boolean(body.force),
          expectedRevision: body.expectedRevision,
        })
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  // Cross-project Asset Library (角色库 / 场景库 / 风格板) + P5 Cross-Device Sync
  if (url.pathname === '/api/asset-library/sync' && req.method === 'GET') {
    try {
      const sinceRaw = url.searchParams.get('since') ?? url.searchParams.get('sinceRevision') ?? '0';
      const category = url.searchParams.get('category') || '';
      const deviceId = url.searchParams.get('deviceId') || req.headers['x-reelnode-device-id'] || '';
      return sendJson(res, 200, pullAssetLibrarySync(config.dataDir, {
        sinceRevision: Number(sinceRaw) || 0,
        category,
        deviceId: String(deviceId || ''),
      }));
    } catch (err) {
      return sendError(res, err.statusCode || 500, err.message, err.code ? { code: err.code } : {});
    }
  }
  if (url.pathname === '/api/asset-library/sync/push' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const out = await withProjectLock(lockDir, '_asset_library', () =>
        pushAssetLibrarySync(config.dataDir, {
          deviceId: body.deviceId || req.headers['x-reelnode-device-id'] || 'unknown-device',
          baseRevision: body.baseRevision,
          changes: Array.isArray(body.changes) ? body.changes : [],
        })
      );
      return sendJson(res, out.status || (out.ok ? 200 : 409), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }
  if (url.pathname === '/api/asset-library/sync/resolve' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const out = await withProjectLock(lockDir, '_asset_library', () =>
        resolveAssetLibraryConflict(config.dataDir, {
          ...body,
          deviceId: body.deviceId || req.headers['x-reelnode-device-id'] || 'server',
        })
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }
  if (url.pathname === '/api/asset-library/snapshot' && req.method === 'GET') {
    try {
      const includeDeleted = url.searchParams.get('includeDeleted') === '1' || url.searchParams.get('includeDeleted') === 'true';
      const deviceId = url.searchParams.get('deviceId') || req.headers['x-reelnode-device-id'] || 'server';
      return sendJson(res, 200, exportAssetLibrarySnapshot(config.dataDir, {
        includeDeleted,
        deviceId: String(deviceId || 'server'),
      }));
    } catch (err) {
      return sendError(res, err.statusCode || 500, err.message, err.code ? { code: err.code } : {});
    }
  }
  if (url.pathname === '/api/asset-library/snapshot/import' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const snapshot = body.snapshot && typeof body.snapshot === 'object' ? body.snapshot : body;
      const out = await withProjectLock(lockDir, '_asset_library', () =>
        importAssetLibrarySnapshot(config.dataDir, snapshot, {
          mode: body.mode === 'replace' ? 'replace' : 'merge',
          deviceId: body.deviceId || req.headers['x-reelnode-device-id'] || 'snapshot-import',
        })
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }
  if (url.pathname === '/api/asset-library' && req.method === 'GET') {
    try {
      const category = url.searchParams.get('category') || '';
      const includeDeleted = url.searchParams.get('includeDeleted') === '1' || url.searchParams.get('includeDeleted') === 'true';
      return sendJson(res, 200, listAssetLibrary(config.dataDir, category, { includeDeleted }));
    } catch (err) {
      return sendError(res, err.statusCode || 500, err.message, err.code ? { code: err.code } : {});
    }
  }
  if (url.pathname === '/api/asset-library' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const out = await withProjectLock(lockDir, '_asset_library', () =>
        upsertAssetLibraryItem(config.dataDir, body, {
          deviceId: body.deviceId || req.headers['x-reelnode-device-id'] || body.updatedByDevice || 'server',
          expectedRevision: body.expectedRevision,
          expectedVersion: body.expectedVersion,
          force: Boolean(body.force),
        })
      );
      return sendJson(res, out.status || (out.ok ? 201 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }
  if (url.pathname === '/api/asset-library/remove' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const out = await withProjectLock(lockDir, '_asset_library', () =>
        removeAssetLibraryItem(config.dataDir, body.id, {
          nodes: Array.isArray(body.nodes) ? body.nodes : [],
          force: Boolean(body.force),
          deviceId: body.deviceId || req.headers['x-reelnode-device-id'] || 'server',
        })
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }
  const libDelMatch = url.pathname.match(/^\/api\/asset-library\/([^/]+)$/);
  if (libDelMatch && req.method === 'DELETE') {
    try {
      const itemId = decodeURIComponent(libDelMatch[1]);
      const force = url.searchParams.get('force') === '1' || url.searchParams.get('force') === 'true';
      const deviceId = url.searchParams.get('deviceId') || req.headers['x-reelnode-device-id'] || 'server';
      const out = await withProjectLock(lockDir, '_asset_library', () =>
        removeAssetLibraryItem(config.dataDir, itemId, { force, deviceId: String(deviceId || 'server') })
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  // Unified 4-modality Generation Task Queue (文本 / 图片 / 视频 / 音频)
  if (url.pathname === '/api/queue' && req.method === 'GET') {
    const modality = url.searchParams.get('modality') || '';
    return sendJson(res, 200, listQueueTasks(config.dataDir, { modality }));
  }
  if ((url.pathname === '/api/queue' || url.pathname === '/api/queue/enqueue') && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const out = await withProjectLock(lockDir, '_task_queue', () =>
        enqueueQueueTask(config.dataDir, body || {}, { autoStart: body?.autoStart !== false })
      );
      return sendJson(res, out.status || (out.ok ? 201 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }
  const qCancelMatch = url.pathname.match(/^\/api\/queue\/([^/]+)\/cancel$/);
  if (qCancelMatch && req.method === 'POST') {
    try {
      const taskId = decodeURIComponent(qCancelMatch[1]);
      let reason = '用户已取消';
      try {
        const body = await readJsonBody(req);
        if (body && body.reason) reason = String(body.reason);
      } catch { /* optional body */ }
      const out = await withProjectLock(lockDir, '_task_queue', () =>
        cancelQueueTask(config.dataDir, taskId, { reason })
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }
  const qRetryMatch = url.pathname.match(/^\/api\/queue\/([^/]+)\/retry$/);
  if (qRetryMatch && req.method === 'POST') {
    try {
      const taskId = decodeURIComponent(qRetryMatch[1]);
      let body = {};
      try { body = await readJsonBody(req); } catch { /* optional body */ }
      const out = await withProjectLock(lockDir, '_task_queue', () =>
        retryQueueTask(config.dataDir, taskId, {
          autoStart: body?.autoStart !== false,
          engineOverride: body?.engineOverride,
          fallbackToDefault: body?.fallbackToDefault === true,
        })
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  // P1 Executor Protocol endpoints (fixed engine mapping: image=Gemini, video=Flow)
  if (url.pathname === '/api/executors' && req.method === 'GET') {
    return sendJson(res, 200, listExecutors(config.dataDir));
  }
  if (url.pathname === '/api/executors/register' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const out = await withProjectLock(lockDir, '_task_queue', () =>
        registerExecutor(config.dataDir, body || {})
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }
  if (url.pathname === '/api/queue/claim' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const out = await withProjectLock(lockDir, '_task_queue', () =>
        claimQueueTask(config.dataDir, body || {})
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }
  if (url.pathname === '/api/queue/reclaim-expired' && req.method === 'POST') {
    try {
      let body = {};
      try { body = await readJsonBody(req); } catch { /* optional body */ }
      const out = await withProjectLock(lockDir, '_task_queue', () =>
        reclaimExpiredLeases(config.dataDir, body || {})
      );
      return sendJson(res, out.status || 200, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }
  const qHeartbeatMatch = url.pathname.match(/^\/api\/queue\/([^/]+)\/heartbeat$/);
  if (qHeartbeatMatch && req.method === 'POST') {
    try {
      const taskId = decodeURIComponent(qHeartbeatMatch[1]);
      const body = await readJsonBody(req);
      const out = await withProjectLock(lockDir, '_task_queue', () =>
        heartbeatQueueTask(config.dataDir, taskId, body || {})
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      const code = err instanceof URIError ? 'INVALID_PATH_ENCODING' : err.code;
      return sendError(res, err.statusCode || 400, err.message, code ? { code } : {});
    }
  }
  const qCompleteMatch = url.pathname.match(/^\/api\/queue\/([^/]+)\/complete$/);
  if (qCompleteMatch && req.method === 'POST') {
    try {
      const taskId = decodeURIComponent(qCompleteMatch[1]);
      const body = await readJsonBody(req);
      const out = await withProjectLock(lockDir, '_task_queue', () =>
        completeQueueTask(config.dataDir, taskId, body || {})
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      const code = err instanceof URIError ? 'INVALID_PATH_ENCODING' : err.code;
      return sendError(res, err.statusCode || 400, err.message, code ? { code } : {});
    }
  }
  const qFailMatch = url.pathname.match(/^\/api\/queue\/([^/]+)\/fail$/);
  if (qFailMatch && req.method === 'POST') {
    try {
      const taskId = decodeURIComponent(qFailMatch[1]);
      const body = await readJsonBody(req);
      const out = await withProjectLock(lockDir, '_task_queue', () =>
        failQueueTask(config.dataDir, taskId, body || {})
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      const code = err instanceof URIError ? 'INVALID_PATH_ENCODING' : err.code;
      return sendError(res, err.statusCode || 400, err.message, code ? { code } : {});
    }
  }
  const qReleaseMatch = url.pathname.match(/^\/api\/queue\/([^/]+)\/release$/);
  if (qReleaseMatch && req.method === 'POST') {
    try {
      const taskId = decodeURIComponent(qReleaseMatch[1]);
      let body = {};
      try { body = await readJsonBody(req); } catch { /* optional body */ }
      const out = await withProjectLock(lockDir, '_task_queue', () =>
        releaseQueueTaskLease(config.dataDir, taskId, body || {})
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }
  const qResumeMatch = url.pathname.match(/^\/api\/queue\/([^/]+)\/resume$/);
  if (qResumeMatch && req.method === 'POST') {
    try {
      const taskId = decodeURIComponent(qResumeMatch[1]);
      let body = {};
      try { body = await readJsonBody(req); } catch { /* optional body */ }
      const out = await withProjectLock(lockDir, '_task_queue', () =>
        resumeQueueTask(config.dataDir, taskId, body || {})
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }
  const qHandleMatch = url.pathname.match(/^\/api\/queue\/([^/]+)\/handle$/);
  if (qHandleMatch && req.method === 'POST') {
    try {
      const taskId = decodeURIComponent(qHandleMatch[1]);
      const body = await readJsonBody(req);
      const out = await withProjectLock(lockDir, '_task_queue', () =>
        handleQueueExternalHandle(config.dataDir, taskId, body || {})
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      const code = err instanceof URIError ? 'INVALID_PATH_ENCODING' : err.code;
      return sendError(res, err instanceof URIError ? 400 : (err.statusCode || 400), err.message, code ? { code } : {});
    }
  }
  const qDownloadExpiredMatch = url.pathname.match(/^\/api\/queue\/([^/]+)\/download-expired$/);
  if (qDownloadExpiredMatch && req.method === 'POST') {
    try {
      const taskId = decodeURIComponent(qDownloadExpiredMatch[1]);
      let body = {};
      try { body = await readJsonBody(req); } catch { /* optional body */ }
      const out = await withProjectLock(lockDir, '_task_queue', () =>
        handleQueueDownloadExpired(config.dataDir, taskId, body || {})
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      const code = err instanceof URIError ? 'INVALID_PATH_ENCODING' : err.code;
      return sendError(res, err instanceof URIError ? 400 : (err.statusCode || 400), err.message, code ? { code } : {});
    }
  }
  const qLogsMatch = url.pathname.match(/^\/api\/queue\/([^/]+)\/logs$/);
  if (qLogsMatch && req.method === 'GET') {
    try {
      const taskId = decodeURIComponent(qLogsMatch[1]);
      const out = handleQueueTaskLogRead(config.dataDir, taskId);
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      const code = err instanceof URIError ? 'INVALID_PATH_ENCODING' : err.code;
      return sendError(res, err instanceof URIError ? 400 : (err.statusCode || 400), err.message, code ? { code } : {});
    }
  }
  if (qLogsMatch && req.method === 'POST') {
    try {
      const taskId = decodeURIComponent(qLogsMatch[1]);
      const body = await readJsonBody(req);
      const out = await withProjectLock(lockDir, '_task_queue', () =>
        handleQueueTaskLogAppend(config.dataDir, taskId, body || {})
      );
      return sendJson(res, out.status || (out.ok ? 201 : 400), out);
    } catch (err) {
      const code = err instanceof URIError ? 'INVALID_PATH_ENCODING' : err.code;
      return sendError(res, err instanceof URIError ? 400 : (err.statusCode || 400), err.message, code ? { code } : {});
    }
  }

  if (url.pathname === '/api/exports/editing-package' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () =>
        exportSceneEditingPackage(config.dataDir, projectId, body)
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  // Round 19: One-Click FFmpeg MP4 Episode Stitcher & Render Plan Preview
  if (url.pathname === '/api/exports/render-plan' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const safeBody = { ...body };
      delete safeBody.ffmpegBin;
      delete safeBody.ffprobeBin;
      const out = previewRenderPlan(config.dataDir, projectId, safeBody);
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  const renderCancelMatch = url.pathname.match(/^\/api\/exports\/render-mp4\/([^/]+)\/cancel$/);
  if (renderCancelMatch && req.method === 'POST') {
    try {
      const renderJobId = decodeURIComponent(renderCancelMatch[1]);
      const entry = activeRenderJobs.get(renderJobId);
      if (!entry) {
        return sendError(res, 404, 'RENDER_JOB_NOT_FOUND', { renderJobId });
      }
      entry.controller.abort();
      return sendJson(res, 200, {
        ok: true,
        status: 200,
        renderJobId,
        projectId: entry.projectId,
        cancelled: true,
      });
    } catch (err) {
      const code = err instanceof URIError ? 'INVALID_PATH_ENCODING' : err.code;
      return sendError(res, err.statusCode || 400, err.message, code ? { code } : {});
    }
  }

  if (url.pathname === '/api/exports/render-mp4' && req.method === 'POST') {
    let renderJobId = null;
    let onResClose = null;
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const clientId = String(req.headers['x-client-id'] || 'renderer');
      const rawJobId = String(body.renderJobId || `render_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
      const jCheck = assertSafeSegment(rawJobId);
      if (!jCheck.ok) {
        return sendError(res, 400, 'INVALID_RENDER_JOB_ID', { detail: jCheck.error });
      }
      renderJobId = jCheck.value;
      if (activeRenderJobs.has(renderJobId)) {
        return sendError(res, 409, 'RENDER_JOB_ALREADY_RUNNING', { renderJobId });
      }
      const controller = new AbortController();
      activeRenderJobs.set(renderJobId, { projectId, controller, startedAt: new Date().toISOString() });
      onResClose = () => {
        if (!res.writableEnded) controller.abort();
      };
      res.on('close', onResClose);

      const safeBody = { ...body };
      delete safeBody.ffmpegBin;
      delete safeBody.ffprobeBin;
      delete safeBody.signal;
      delete safeBody.onProgress;
      const out = await withProjectLock(lockDir, projectId, () =>
        renderEpisodeMp4(config.dataDir, projectId, {
          ...safeBody,
          signal: controller.signal,
          onProgress: (prog) => {
            eventBus.emit(projectId, { op: 'render_episode_mp4_progress', renderJobId, ...prog }, clientId);
          },
        })
      );
      if (out.ok) {
        eventBus.emit(projectId, { op: 'render_episode_mp4', renderJobId, output: out.relativePath, bytes: out.bytes }, clientId);
      } else if (out.cancelled) {
        eventBus.emit(projectId, { op: 'render_episode_mp4_cancelled', renderJobId }, clientId);
      }
      if (!res.writableEnded && !res.destroyed) {
        return sendJson(res, out.status || (out.ok ? 200 : 400), { ...out, renderJobId });
      }
      return;
    } catch (err) {
      if (!res.writableEnded && !res.destroyed) {
        return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
      }
      return;
    } finally {
      if (onResClose) res.off('close', onResClose);
      if (renderJobId) activeRenderJobs.delete(renderJobId);
    }
  }

  if (url.pathname === '/api/exports/qc' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const safeBody = { ...body };
      delete safeBody.ffprobeBin;
      delete safeBody.ffmpegBin;
      const out = await runEpisodeQc(config.dataDir, projectId, safeBody);
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }


  // P2: Voice pipeline routes (samples, dubbing instructions, emotion markup, per-shot dubbing, QC)
  if (url.pathname === '/api/voice-pipeline' && req.method === 'GET') {
    const projectId = url.searchParams.get('projectId') || 'default';
    return sendJson(res, 200, { ok: true, ...loadVoicePipelineState(config.dataDir, projectId) });
  }

  if (url.pathname === '/api/voice-pipeline/validate-sample' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const validation = validateVoiceSample(body);
      return sendJson(res, 200, validation);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/voice-pipeline/sync' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const synced = syncVoiceBetweenCanvasAndSpec(body.nodes || [], body.episodeSpec || {});
      const saved = await withProjectLock(lockDir, projectId, () =>
        saveVoicePipelineState(config.dataDir, projectId, {
          characters: synced.episodeSpec.characters || [],
          shots: synced.episodeSpec.shots || [],
          toleranceSec: body.toleranceSec,
          toleranceRatio: body.toleranceRatio,
        })
      );
      return sendJson(res, 200, { ok: true, syncedCharacters: synced.syncedCharacters, syncedShots: synced.syncedShots, nodes: synced.nodes, episodeSpec: synced.episodeSpec, qc: saved.qc });
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/voice-pipeline/reference-audio' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req, 28 * 1024 * 1024);
      const result = saveVoiceReferenceAudio(config.dataDir, String(body.projectId || 'default'), body);
      return sendJson(res, result.status || (result.ok ? 201 : 400), result);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/voice-pipeline/reference-audio' && req.method === 'DELETE') {
    return sendJson(res, 200, unbindVoiceReference());
  }

  const voiceRefFileMatch = url.pathname.match(/^\/api\/voice-pipeline\/reference-audio\/([^/]+)\/([^/]+)$/);
  if (voiceRefFileMatch && req.method === 'GET') {
    const file = resolveVoiceReferenceFile(
      config.dataDir,
      decodeURIComponent(voiceRefFileMatch[1]),
      decodeURIComponent(voiceRefFileMatch[2]),
    );
    if (!file) return sendJson(res, 404, { ok: false, error: 'reference audio not found' });
    res.writeHead(200, { 'Content-Type': file.mime, 'Content-Length': fs.statSync(file.path).size });
    return fs.createReadStream(file.path).pipe(res);
  }

  if (url.pathname === '/api/voice-pipeline/qc' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const source = (Array.isArray(body.characters) || Array.isArray(body.shots))
        ? body
        : loadVoicePipelineState(config.dataDir, projectId);
      const qc = runVoiceQc({
        characters: source.characters || [],
        shots: source.shots || [],
        toleranceSec: body.toleranceSec,
        toleranceRatio: body.toleranceRatio,
      });
      return sendJson(res, 200, { ok: true, qc });
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  // Q2: 3x3 Multicam grid protocol routes (fixed Gemini image engine, atomic persistence)
  if (url.pathname === '/api/multicam-grid/status' && req.method === 'GET') {
    const projectId = url.searchParams.get('projectId') || 'default';
    const shotId = url.searchParams.get('shotId') || '';
    return sendJson(res, 200, getMulticamGridStatus(config.dataDir, projectId, shotId));
  }

  if (url.pathname === '/api/multicam-grid/enqueue' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, safeLockKey('multicam_grid', projectId), () =>
        enqueueMulticamGrid(config.dataDir, projectId, body)
      );
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/multicam-grid/backfill-grid' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, safeLockKey('multicam_grid', projectId), () =>
        backfillMulticamGrid(config.dataDir, projectId, body)
      );
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/multicam-grid/select-first-frame' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, safeLockKey('multicam_grid', projectId), () =>
        selectMulticamFirstFrame(config.dataDir, projectId, body)
      );
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/multicam-grid/regenerate-cell' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, safeLockKey('multicam_grid', projectId), () =>
        regenerateMulticamCell(config.dataDir, projectId, body)
      );
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/multicam-grid/rollback-cell' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, safeLockKey('multicam_grid', projectId), () =>
        rollbackMulticamCell(config.dataDir, projectId, body)
      );
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/multicam-grid/rollback-grid' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, safeLockKey('multicam_grid', projectId), () =>
        rollbackMulticamGrid(config.dataDir, projectId, body)
      );
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // Q3: Visual lighting presets routes (24 key lights + 9 rim lights, atomic persistence)
  if (url.pathname === '/api/lighting-presets/catalog' && req.method === 'GET') {
    return sendJson(res, 200, getLightingCatalogResponse());
  }

  if (url.pathname === '/api/lighting-presets/shots' && req.method === 'GET') {
    try {
      const projectId = url.searchParams.get('projectId') || 'default';
      const shotId = url.searchParams.get('shotId') || '';
      return sendJson(res, 200, getShotLightingPresets(config.dataDir, projectId, shotId));
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message, code: err.code });
    }
  }

  if (url.pathname === '/api/lighting-presets/apply' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, safeLockKey('lighting_presets', projectId), () =>
        applyShotLightingPreset(config.dataDir, projectId, body)
      );
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/lighting-presets/clear' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, safeLockKey('lighting_presets', projectId), () =>
        clearShotLightingPreset(config.dataDir, projectId, body)
      );
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // P1-10: Batch infer photography params (lighting_style, depth_of_field, movement)
  if (url.pathname === '/api/lighting-presets/batch-infer' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      if (!body || typeof body !== 'object' || !Array.isArray(body.shots)) {
        return sendJson(res, 400, { ok: false, error: 'INVALID_SHOTS: shots 必须是数组' });
      }
      for (let i = 0; i < body.shots.length; i += 1) {
        const rawShot = body.shots[i];
        if (!rawShot || typeof rawShot !== 'object' || Array.isArray(rawShot)) {
          return sendJson(res, 400, { ok: false, error: `INVALID_SHOT_AT_${i}: 每个分镜必须是对象` });
        }
      }
      let targetProjectId = null;
      if (body.projectId !== undefined && body.projectId !== null && body.projectId !== '') {
        if (typeof body.projectId !== 'string') {
          return sendJson(res, 400, { ok: false, error: 'INVALID_PROJECT_ID: projectId 必须是字符串', code: 'INVALID_PROJECT_ID' });
        }
        targetProjectId = validateLightingProjectId(body.projectId);
      }
      const shouldPersist = Boolean(targetProjectId && targetProjectId !== 'default');
      const overwrite = body.overwrite === true;
      const inferredBatch = batchInferShotPhotographyParams(body.shots, { overwrite });
      const persistedOut = shouldPersist
        ? await withProjectLock(lockDir, safeLockKey('lighting_presets', targetProjectId), () =>
            persistBatchInferPhotographyParams(config.dataDir, targetProjectId, inferredBatch.results, { overwrite })
          )
        : null;
      const finalItems = persistedOut ? persistedOut.results : inferredBatch.results;
      const results = finalItems.map((item, i) => {
        const rawShot = body.shots[i];
        const mergedShot = { ...rawShot };
        if (item.lighting_style) mergedShot.lighting_style = item.lighting_style;
        if (item.depth_of_field) mergedShot.depth_of_field = item.depth_of_field;
        if (item.movement) mergedShot.movement = item.movement;
        return {
          ...item,
          index: i,
          photographyParams: {
            lighting_style: item.lighting_style,
            depth_of_field: item.depth_of_field,
            movement: item.movement,
            inferred: item.inferred,
            sources: item.sources,
            matchedRules: item.matchedRules,
          },
          shot: mergedShot,
        };
      });
      return sendJson(res, 200, {
        ...inferredBatch,
        persisted: shouldPersist,
        ...(shouldPersist ? { projectId: targetProjectId, updatedAt: persistedOut.updatedAt } : {}),
        results,
      });
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message, code: err.code });
    }
  }

  // Q4: Character Wardrobe routes (immutable signature traits, multi-outfits, versioning, shot binding)
  if (url.pathname === '/api/wardrobe/state' && req.method === 'GET') {
    const projectId = url.searchParams.get('projectId') || 'default';
    const characterId = url.searchParams.get('characterId') || '';
    const seedDemo = url.searchParams.get('seedDemo') === '1' || url.searchParams.get('seedDemo') === 'true';
    return sendJson(res, 200, getWardrobeStateResponse(config.dataDir, projectId, characterId, { seedDemo }));
  }

  if (url.pathname === '/api/wardrobe/traits' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, safeLockKey('wardrobe', projectId), () =>
        updateCharacterTraits(config.dataDir, projectId, body)
      );
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/wardrobe/outfits' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, safeLockKey('wardrobe', projectId), () =>
        createCharacterOutfit(config.dataDir, projectId, body)
      );
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/wardrobe/outfits/version' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, safeLockKey('wardrobe', projectId), () =>
        saveCharacterOutfitVersion(config.dataDir, projectId, body)
      );
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/wardrobe/outfits/rollback' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, safeLockKey('wardrobe', projectId), () =>
        rollbackCharacterOutfitVersion(config.dataDir, projectId, body)
      );
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/wardrobe/outfits/active' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, safeLockKey('wardrobe', projectId), () =>
        setActiveCharacterOutfit(config.dataDir, projectId, body)
      );
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/wardrobe/apply-shot' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, safeLockKey('wardrobe', projectId), () =>
        applyWardrobeShotBinding(config.dataDir, projectId, body)
      );
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // Q5: Style preset packs & dual-view storyboard order routes (atomic persistence)
  if (url.pathname === '/api/style-packs/state' && req.method === 'GET') {
    const projectId = url.searchParams.get('projectId') || 'default';
    return sendJson(res, 200, getStylePacksStateResponse(config.dataDir, projectId));
  }

  if (url.pathname === '/api/style-packs/custom' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, safeLockKey('style_packs', projectId), () =>
        createCustomStylePack(config.dataDir, projectId, body)
      );
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/style-packs/apply-project' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, safeLockKey('style_packs', projectId), () =>
        applyProjectStylePack(config.dataDir, projectId, body)
      );
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/style-packs/apply-shot' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, safeLockKey('style_packs', projectId), () =>
        applyShotStylePack(config.dataDir, projectId, body)
      );
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/style-packs/clear' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, safeLockKey('style_packs', projectId), () =>
        clearStylePackAssignment(config.dataDir, projectId, body)
      );
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/view-mode/order' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, safeLockKey('style_packs', projectId), () =>
        updateViewModeOrder(config.dataDir, projectId, body)
      );
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // P3: Four-view turnaround image generation & backfill protocol routes
  if (url.pathname === '/api/turnaround/status' && req.method === 'GET') {
    const projectId = url.searchParams.get('projectId') || 'default';
    const characterId = url.searchParams.get('characterId') || '';
    return sendJson(res, 200, getTurnaroundStatus(config.dataDir, projectId, characterId));
  }

  if (url.pathname === '/api/turnaround/enqueue' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () => enqueueTurnaround(config.dataDir, projectId, body));
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/turnaround/dispatch' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () => dispatchTurnaround(config.dataDir, projectId, body));
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/turnaround/backfill' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () => backfillTurnaround(config.dataDir, projectId, body));
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/turnaround/verify' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () => verifyTurnaround(config.dataDir, projectId, body));
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/turnaround/reject' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () => rejectTurnaround(config.dataDir, projectId, body));
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/turnaround/rollback' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () => rollbackTurnaround(config.dataDir, projectId, body));
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/turnaround/check-stale' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () => checkTurnaroundStale(config.dataDir, projectId, body));
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  // P4: Chapter pipeline finite state machine (FSM) routes
  if (url.pathname === '/api/chapter-pipeline/status' && req.method === 'GET') {
    const projectId = url.searchParams.get('projectId') || 'default';
    return sendJson(res, 200, getChapterPipelineStatus(config.dataDir, projectId));
  }

  if (url.pathname === '/api/chapter-pipeline/transition' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () =>
        transitionChapterPipeline(config.dataDir, projectId, body)
      );
      const status = out.ok ? 200 : (out.code === 'GUARD_BLOCKED' || out.code === 'ILLEGAL_TRANSITION' || out.code === 'STAGE_BLOCKED' || out.code === 'STAGE_PAUSED' ? 409 : 400);
      return sendJson(res, status, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/chapter-pipeline/block' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () =>
        blockChapterPipeline(config.dataDir, projectId, body)
      );
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/chapter-pipeline/unblock' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () =>
        unblockChapterPipeline(config.dataDir, projectId, body)
      );
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/chapter-pipeline/rollback' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () =>
        rollbackChapterPipeline(config.dataDir, projectId, body)
      );
      const status = out.ok ? 200 : (out.code === 'CANNOT_ROLLBACK' || out.code === 'ILLEGAL_ROLLBACK' ? 409 : 400);
      return sendJson(res, status, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/chapter-pipeline/reset' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () =>
        resetChapterPipelineStore(config.dataDir, projectId, body)
      );
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  // P6: Lightweight 3D Director Stage blocking, keyframes, preview, and writeback
  if (url.pathname === '/api/director-stage/scene' && req.method === 'GET') {
    const projectId = url.searchParams.get('projectId') || 'default';
    return sendJson(res, 200, { ok: true, scene: loadDirectorStageScene(config.dataDir, projectId) });
  }

  if (url.pathname === '/api/director-stage/scene' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = body.projectId || url.searchParams.get('projectId') || 'default';
      const out = await withProjectLock(lockDir, safeLockKey('director_stage', projectId), () =>
        saveDirectorStageScene(config.dataDir, projectId, body)
      );
      return sendJson(res, 200, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/director-stage/keyframes' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = body.projectId || url.searchParams.get('projectId') || 'default';
      const out = await withProjectLock(lockDir, safeLockKey('director_stage', projectId), () =>
        upsertDirectorStageKeyframes(config.dataDir, projectId, body)
      );
      return sendJson(res, 200, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/director-stage/writeback' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = body.projectId || url.searchParams.get('projectId') || 'default';
      const out = await withProjectLock(lockDir, safeLockKey('director_stage', projectId), () =>
        writebackDirectorStage(config.dataDir, projectId, body)
      );
      return sendJson(res, 200, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  // Round 22: Canonical episode-spec.json IR & field-level semantic STALE diff
  if (url.pathname === '/api/episode-spec' && req.method === 'GET') {
    const projectId = url.searchParams.get('projectId') || 'default';
    const out = getEpisodeSpec(config.dataDir, projectId);
    return sendJson(res, out.status || (out.ok ? 200 : 400), out);
  }

  if (url.pathname === '/api/episode-spec' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || body.spec?.projectId || 'default');
      const inputSpec = body.spec || body;
      const out = await withProjectLock(lockDir, projectId, () =>
        saveEpisodeSpec(config.dataDir, projectId, inputSpec)
      );
      if (out.ok) {
        eventBus.emit(projectId, { op: 'episode_spec_upsert', revision: out.revision, impact: out.diff?.impact }, String(req.headers['x-client-id'] || 'agent'));
      }
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/episode-spec/parse-script' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const rawText = String(body.rawText || body.script || '');
      if (!rawText.trim()) {
        return sendJson(res, 400, { ok: false, error: 'rawText is required' });
      }
      const parsed = parseScriptToEpisodeSpec(rawText, {
        projectId: body.projectId || 'default',
        title: body.title || 'Parsed Episode',
        aspectRatio: body.aspectRatio || '9:16',
        entryKind: body.entryKind || 'script',
      });
      return sendJson(res, parsed.ok ? 200 : 400, parsed);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  // Round 23: MiniMax H3 Local & Cloud Compute Adapter
  if (url.pathname === '/api/h3/profile' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const out = recommendH3Profile(body.hardware || body);
      return sendJson(res, 200, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/h3/compile' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const out = compileH3JobSpec(body.job || body);
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/h3/health' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const out = await checkH3EndpointHealth(body.endpointUrl || '', {
        target: body.target || 'local_comfyui',
        timeoutMs: body.timeoutMs,
        probePath: body.probePath,
        allowLocalEndpoint: body.allowLocalEndpoint === true,
      });
      const status = !out.ok && Number.isInteger(out.httpStatus) ? out.httpStatus : 200;
      return sendJson(res, status, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  // Director Orchestrator: Brief Gate, Duration ETA, Candidate Selector & DAG Validator (Round 16)
  if (url.pathname === '/api/orchestrator/state' && req.method === 'GET') {
    const projectId = url.searchParams.get('projectId') || 'default';
    const loaded = loadOrchestratorState(config.dataDir, projectId);
    if (!loaded.ok) return sendJson(res, 400, loaded);
    return sendJson(res, 200, { ok: true, ...loaded.state });
  }

  if (url.pathname === '/api/orchestrator/brief' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () =>
        recordApprovedBrief(config.dataDir, projectId, body.brief || body)
      );
      return sendJson(res, out.status || (out.ok ? 201 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/orchestrator/brief/check' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () =>
        body.consume
          ? consumeBriefUsage(config.dataDir, projectId, body)
          : checkBriefAllowance(config.dataDir, projectId, body)
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/orchestrator/estimate' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      if (body.recordSample) {
        const rec = await withProjectLock(lockDir, projectId, () =>
          recordRunTiming(config.dataDir, projectId, body.recordSample)
        );
        if (!rec.ok) return sendJson(res, rec.status || 400, rec);
      }
      const out = estimateDuration(config.dataDir, projectId, body);
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/orchestrator/candidates/select' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const out = selectBestCandidate(body.candidates || [], body.rubric || {});
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/orchestrator/dag/validate' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const dag = validateCameraDag(body.nodes || []);
      if (!dag.ok) return sendJson(res, dag.status || 400, dag);
      const cache = Array.isArray(body.cacheEntries)
        ? validateResumeCache(body.cacheEntries, body.existingFiles || {})
        : null;
      return sendJson(res, 200, { ...dag, cache });
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }


  // Timeline Planner: Duration Slicer, 3-Pass Prompt, BPM Alignment & Toolchain Check (Round 17)
  if (url.pathname === '/api/timeline/toolchain' && req.method === 'GET') {
    const out = checkMediaToolchain();
    return sendJson(res, out.status || 200, out);
  }

  if (url.pathname === '/api/timeline/state' && req.method === 'GET') {
    const projectId = url.searchParams.get('projectId') || 'default';
    const out = loadTimelineState(config.dataDir, projectId);
    const editor = loadTimelineEditorState(config.dataDir, projectId);
    return sendJson(res, out.status || (out.ok ? 200 : 400), {
      ...out,
      editorTimeline: editor.ok ? editor.timeline : null,
    });
  }

  if (url.pathname === '/api/timeline/state' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || url.searchParams.get('projectId') || 'default');
      const out = await withProjectLock(lockDir, projectId, () =>
        saveTimelineEditorState(config.dataDir, projectId, body.timeline || body)
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  // Deterministic Smart Rough Cut (silence detection, dialogue alignment, auto subtitle/BGM track)
  if (url.pathname === '/api/timeline/rough-cut/detect-silence' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const safeBody = body && typeof body === 'object' ? { ...body } : {};
      delete safeBody.ffmpegBin;
      delete safeBody.ffprobeBin;
      delete safeBody.dataDir;
      delete safeBody.strictSandbox;
      const projectId = String(safeBody.projectId || url.searchParams.get('projectId') || 'default');
      const out = await detectSilenceForMedia(safeBody, {
        dataDir: config.dataDir,
        projectId,
        strictSandbox: true,
      });
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/timeline/rough-cut/plan' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || url.searchParams.get('projectId') || 'default');
      const out = planRoughCutForProject(config.dataDir, projectId, body);
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/timeline/rough-cut/apply' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || url.searchParams.get('projectId') || 'default');
      const out = await withProjectLock(lockDir, projectId, () =>
        applyRoughCutForProject(config.dataDir, projectId, body)
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/timeline/import-subtitles' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || url.searchParams.get('projectId') || 'default');
      const out = await withProjectLock(lockDir, projectId, () =>
        importSubtitlesToTimelineState(config.dataDir, projectId, body)
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  // P1-10: Last-frame prompt + photography params compiler endpoint
  if (url.pathname === '/api/prompt/last-frame' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      if (!body || typeof body !== 'object' || !body.shot || typeof body.shot !== 'object' || Array.isArray(body.shot)) {
        return sendJson(res, 400, { ok: false, error: 'INVALID_SHOT: shot 必须是对象' });
      }
      if (body.opts !== undefined && (body.opts === null || typeof body.opts !== 'object' || Array.isArray(body.opts))) {
        return sendJson(res, 400, { ok: false, error: 'INVALID_OPTS: opts 必须是对象' });
      }
      const opts = body.opts || {};
      const built = buildLastFramePrompt(body.shot, opts);
      const photographyParams = inferPhotographyParams(body.shot, opts);
      const prompt = typeof built === 'string' ? built : String(built?.prompt || '');
      return sendJson(res, 200, {
        ok: true,
        prompt,
        photographyParams,
        ...(built && typeof built === 'object' ? { detail: built } : {}),
      });
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/timeline/export' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || url.searchParams.get('projectId') || 'default');
      const safeBody = { ...body };
      delete safeBody.ffmpegBin;
      delete safeBody.ffprobeBin;
      delete safeBody.probeFn;
      delete safeBody.projectDir;
      safeBody.strictSandbox = true;
      const out = await withProjectLock(lockDir, '_timeline_export_jobs', () =>
        startTimelineExportJob(config.dataDir, projectId, safeBody)
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  const tlCancelMatch = url.pathname.match(/^\/api\/timeline\/export\/([^/]+)\/cancel$/);
  if (tlCancelMatch && req.method === 'POST') {
    try {
      const jobId = decodeURIComponent(tlCancelMatch[1]);
      let body = {};
      try { body = await readJsonBody(req); } catch { /* optional body */ }
      const out = await withProjectLock(lockDir, '_timeline_export_jobs', () =>
        cancelTimelineExportJob(jobId, config.dataDir, { reason: body?.reason })
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/timeline/export' && req.method === 'GET') {
    try {
      const projectId = url.searchParams.get('projectId') || null;
      const out = listTimelineExportJobs(projectId, config.dataDir);
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendError(res, err.statusCode || 500, err.message, err.code ? { code: err.code } : {});
    }
  }

  if (url.pathname.startsWith('/api/timeline/export/') && req.method === 'GET') {
    try {
      const jobId = decodeURIComponent(url.pathname.slice('/api/timeline/export/'.length));
      const out = getTimelineExportJob(jobId, config.dataDir);
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      const code = err instanceof URIError ? 'INVALID_PATH_ENCODING' : err.code;
      return sendError(res, err instanceof URIError ? 400 : (err.statusCode || 500), err.message, code ? { code } : {});
    }
  }

  if (url.pathname === '/api/timeline/slice-windows' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const out = sliceShotIntoWindows(body.shotSpec || body, body.modelLimits || {});
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/timeline/three-pass-prompt' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const out = compileThreePassPrompt(body);
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/timeline/build' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const out = await withProjectLock(lockDir, projectId, () =>
        buildTimelineJson(config.dataDir, projectId, body.timeline || body)
      );
      return sendJson(res, out.status || (out.ok ? 200 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  // Audio ducking filter preview endpoint (safe: strips untrusted fs paths unless inside project media dir)
  if (url.pathname === '/api/audio/graph' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const safeOpts = { ...body };
      delete safeOpts.ffprobeBin;
      delete safeOpts.probeFn;
      const rawAudioPath = safeOpts.audioPath || safeOpts.filePath;
      if (rawAudioPath) {
        const projectId = String(safeOpts.projectId || 'default');
        const resolved = resolveSafeMediaRealpath(config.dataDir, projectId, String(rawAudioPath).replace(/^media[\\/]/, ''));
        if (!resolved.ok) return sendJson(res, 400, { ok: false, error: resolved.error });
        safeOpts.audioPath = resolved.path;
        delete safeOpts.filePath;
      }
      return sendJson(res, 200, buildAudioFilterComplex(safeOpts));
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  // Video adapter registry + post-processing slots status endpoint
  if (url.pathname === '/api/video/adapters' && req.method === 'GET') {
    const webProviders = Object.keys(WEB_BRIDGE_REGISTRY).map((id) => resolveWebBridgeProvider(id, process.env));
    const list = Object.keys(VIDEO_ADAPTER_REGISTRY).map((id) => ({
      ...resolveVideoAdapter(id, process.env, false),
      tier: 'API_FALLBACK',
    }));
    const postProcessAdapters = Object.keys(POST_PROCESS_REGISTRY).map((id) => resolvePostProcessAdapter(id, process.env, false));
    return sendJson(res, 200, {
      defaultMode: 'WEB_BRIDGE',
      webProviders,
      adapters: list,
      fallbackApiAdapters: list,
      postProcessAdapters,
    });
  }

  // Multi-Google-Account Slots (strictly zero passwords, tokens, or cookies)
  if (url.pathname === '/api/bridge/accounts' && req.method === 'GET') {
    return sendJson(res, 200, listBridgeAccounts(config.dataDir));
  }

  if (url.pathname === '/api/bridge/accounts' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const out = await withProjectLock(lockDir, '_bridge_accounts', () => upsertBridgeAccount(config.dataDir, body));
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/bridge/accounts/select' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const out = await withProjectLock(lockDir, '_bridge_accounts', () => setActiveBridgeAccount(config.dataDir, String(body.accountId || '')));
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  // First-class Web Subscription Bridge routes (Zero API Key)
  // Lock order: projectId lock FIRST (matches /api/bridge/scan & settle), then '_bridge_accounts' if distinct.
  if (url.pathname === '/api/bridge/dispatch' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const rawProjectId = String(body.projectId || 'default');
      const projCheck = assertSafeSegment(rawProjectId, 'projectId');
      if (!projCheck.ok) return sendJson(res, 400, { ok: false, error: projCheck.error });
      const projectId = projCheck.value;
      // Only trust server-side independent human credential verification (never body fields or spoofable headers).
      const cred = verifyHumanReviewCredential(req.headers, config.dataDir, process.env);
      const humanConfirmationVerified = cred.ok === true;
      const result = await withProjectLock(lockDir, projectId, () =>
        projectId === '_bridge_accounts'
          ? dispatchBridgeJobAsync(config.dataDir, projectId, body, process.env, { humanConfirmationVerified })
          : withProjectLock(lockDir, '_bridge_accounts', () =>
              dispatchBridgeJobAsync(config.dataDir, projectId, body, process.env, { humanConfirmationVerified })
            )
      );
      if (!result.ok) {
        const status = Number.isInteger(result.status) && result.status >= 400 && result.status < 600 ? result.status : 400;
        return sendJson(res, status, result);
      }
      if (cred.ok === true && cred.mode === 'confirmation_code') {
        rotateHumanReviewCode(config.dataDir, process.env);
      }
      if (result.status !== 'duplicate' && result.job) {
        eventBus.emit(projectId, { op: 'bridge_dispatch', jobId: result.job.jobId, nodeId: result.job.nodeId }, String(req.headers['x-client-id'] || 'bridge'));
      }
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/bridge/dispatch-batch' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const rawProjectId = String(body.projectId || 'default');
      const projCheck = assertSafeSegment(rawProjectId, 'projectId');
      if (!projCheck.ok) return sendJson(res, 400, { ok: false, error: projCheck.error });
      const projectId = projCheck.value;
      // Only trust server-side independent human credential verification (never body fields or spoofable headers).
      const cred = verifyHumanReviewCredential(req.headers, config.dataDir, process.env);
      const humanConfirmationVerified = cred.ok === true;
      const runBatch = () => dispatchBridgeBatchAsync(
        config.dataDir,
        projectId,
        body.jobs,
        {
          strategy: body.strategy,
          confirmCode: body.confirmCode,
          requireConfirmCode: body.requireConfirmCode,
          expectedBatch: body.expectedBatch,
          batchId: body.batchId,
          scope: body.scope,
          expiresAt: body.expiresAt,
          nonce: body.nonce,
          humanConfirmationVerified,
        },
        process.env
      );
      const result = await withProjectLock(lockDir, projectId, () =>
        projectId === '_bridge_accounts'
          ? runBatch()
          : withProjectLock(lockDir, '_bridge_accounts', runBatch)
      );
      if (!result.ok) {
        const status = Number.isInteger(result.status) && result.status >= 400 && result.status < 600 ? result.status : (result.error === 'ALL_ACCOUNTS_COOLDOWN' ? 429 : 400);
        return sendJson(res, status, result);
      }
      if (cred.ok === true && cred.mode === 'confirmation_code') {
        rotateHumanReviewCode(config.dataDir, process.env);
      }
      eventBus.emit(projectId, { op: 'bridge_dispatch_batch', count: result.dispatchedCount }, String(req.headers['x-client-id'] || 'bridge'));
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  // JB-1: Structured script parser & canvas importer
  if (url.pathname === '/api/script/parse' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const out = parseScriptRequest(body);
      if (!out.ok) {
        return sendJson(res, out.statusCode || 400, { ok: false, error: out.error });
      }
      return sendJson(res, 200, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/script/import' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projCheck = assertSafeSegment(String(body.projectId || 'story_project'));
      if (!projCheck.ok) {
        return sendJson(res, 400, { ok: false, error: projCheck.error });
      }
      const out = await importScriptToProject(store, lockDir, projCheck.value, body);
      if (!out.ok) {
        return sendJson(res, out.statusCode || 400, { ok: false, error: out.error });
      }
      eventBus.emit('graph:updated', { projectId: projCheck.value, source: 'script_import' });
      return sendJson(res, 200, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/projects/import-story' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projCheck = assertSafeSegment(String(body.projectId || 'story_project'));
      if (!projCheck.ok) {
        return sendJson(res, 400, { ok: false, error: projCheck.error });
      }
      const projectId = projCheck.value;
      const graph = buildGraphFromStory(String(body.text || ''), {
        projectId,
        ratio: body.ratio || '3:4',
        title: body.title,
        defaultDuration: body.defaultDuration,
      });
      if (graph.shotCount === 0) {
        return sendJson(res, 400, { ok: false, error: 'EMPTY_STORY_TEXT' });
      }
      if (body.persist || body.enqueueTasks) {
        await withProjectLock(lockDir, projectId, () => {
          store.save(projectId, {
            id: projectId,
            title: graph.title || body.title || projectId,
            ratio: body.ratio || '3:4',
            nodes: graph.nodes || [],
            edges: graph.edges || [],
            updatedAt: new Date().toISOString(),
          });
        });
      }
      if (body.enqueueTasks) {
        const seeded = await withProjectLock(lockDir, '_agent_runtime', () =>
          seedAgentTasksFromProject(config.dataDir, store, projectId, {
            requireReviewDefault: Boolean(body.requireReviewDefault),
            onlyTypes: Array.isArray(body.onlyTypes) ? body.onlyTypes : undefined,
          })
        );
        return sendJson(res, 200, {
          ...graph,
          persisted: true,
          seededTasks: seeded.ok ? seeded.tasks : [],
          taskCount: seeded.ok ? seeded.createdCount : 0,
        });
      }
      return sendJson(res, 200, graph);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/bridge/jobs' && req.method === 'GET') {
    const projectId = url.searchParams.get('projectId') || 'default';
    const result = listBridgeJobs(config.dataDir, projectId);
    if (!result.ok) return sendJson(res, 400, result);
    return sendJson(res, 200, result);
  }

  const bridgeJobRecoveryMatch = url.pathname.match(/^\/api\/bridge\/jobs\/([^/]+)\/recovery$/);
  if (bridgeJobRecoveryMatch && req.method === 'GET') {
    try {
      const projectId = url.searchParams.get('projectId') || 'default';
      const jobId = decodeURIComponent(bridgeJobRecoveryMatch[1]);
      const result = await handleBridgeRecoveryPlan(config.dataDir, projectId, jobId);
      return sendJson(res, result.status || (result.ok ? 200 : 400), result);
    } catch (err) {
      const code = err instanceof URIError ? 'INVALID_PATH_ENCODING' : err.code;
      return sendError(res, err instanceof URIError ? 400 : (err.statusCode || 400), err.message, code ? { code } : {});
    }
  }

  const bridgeJobHandleMatch = url.pathname.match(/^\/api\/bridge\/jobs\/([^/]+)\/handle$/);
  if (bridgeJobHandleMatch && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const rawProjectId = String(body.projectId || url.searchParams.get('projectId') || 'default');
      const projCheck = assertSafeSegment(rawProjectId, 'projectId');
      if (!projCheck.ok) return sendJson(res, 400, { ok: false, error: projCheck.error });
      const jobId = decodeURIComponent(bridgeJobHandleMatch[1]);
      const result = await withProjectLock(lockDir, projCheck.value, () =>
        handleBridgeExternalHandle(config.dataDir, projCheck.value, jobId, body)
      );
      return sendJson(res, result.status || (result.ok ? 200 : 400), result);
    } catch (err) {
      const code = err instanceof URIError ? 'INVALID_PATH_ENCODING' : err.code;
      return sendError(res, err instanceof URIError ? 400 : (err.statusCode || 400), err.message, code ? { code } : {});
    }
  }

  const bridgeJobDownloadExpiredMatch = url.pathname.match(/^\/api\/bridge\/jobs\/([^/]+)\/download-expired$/);
  if (bridgeJobDownloadExpiredMatch && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const rawProjectId = String(body.projectId || url.searchParams.get('projectId') || 'default');
      const projCheck = assertSafeSegment(rawProjectId, 'projectId');
      if (!projCheck.ok) return sendJson(res, 400, { ok: false, error: projCheck.error });
      const jobId = decodeURIComponent(bridgeJobDownloadExpiredMatch[1]);
      const result = await withProjectLock(lockDir, projCheck.value, () =>
        handleBridgeDownloadExpired(config.dataDir, projCheck.value, jobId, body)
      );
      return sendJson(res, result.status || (result.ok ? 200 : 400), result);
    } catch (err) {
      const code = err instanceof URIError ? 'INVALID_PATH_ENCODING' : err.code;
      return sendError(res, err instanceof URIError ? 400 : (err.statusCode || 400), err.message, code ? { code } : {});
    }
  }

  const bridgeJobLogsMatch = url.pathname.match(/^\/api\/bridge\/jobs\/([^/]+)\/logs$/);
  if (bridgeJobLogsMatch && req.method === 'GET') {
    try {
      const projectId = url.searchParams.get('projectId') || 'default';
      const jobId = decodeURIComponent(bridgeJobLogsMatch[1]);
      const result = handleBridgeTaskLogRead(config.dataDir, projectId, jobId);
      return sendJson(res, result.status || (result.ok ? 200 : 400), result);
    } catch (err) {
      const code = err instanceof URIError ? 'INVALID_PATH_ENCODING' : err.code;
      return sendError(res, err instanceof URIError ? 400 : (err.statusCode || 400), err.message, code ? { code } : {});
    }
  }
  if (bridgeJobLogsMatch && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const rawProjectId = String(body.projectId || url.searchParams.get('projectId') || 'default');
      const projCheck = assertSafeSegment(rawProjectId, 'projectId');
      if (!projCheck.ok) return sendJson(res, 400, { ok: false, error: projCheck.error });
      const jobId = decodeURIComponent(bridgeJobLogsMatch[1]);
      const result = await withProjectLock(lockDir, projCheck.value, () =>
        handleBridgeTaskLogAppend(config.dataDir, projCheck.value, jobId, body)
      );
      return sendJson(res, result.status || (result.ok ? 201 : 400), result);
    } catch (err) {
      const code = err instanceof URIError ? 'INVALID_PATH_ENCODING' : err.code;
      return sendError(res, err instanceof URIError ? 400 : (err.statusCode || 400), err.message, code ? { code } : {});
    }
  }

  if (url.pathname === '/api/bridge/inbox/upload' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const rawProjectId = String(body.projectId || url.searchParams.get('projectId') || 'default');
      const projCheck = assertSafeSegment(rawProjectId, 'projectId');
      if (!projCheck.ok) return sendJson(res, 400, { ok: false, error: projCheck.error });
      const filename = String(body.filename || '');
      const content = body.contentBase64 ?? body.base64 ?? body.content ?? body.data;
      const result = await withProjectLock(lockDir, projCheck.value, () =>
        handleBridgeInboxUpload(config.dataDir, projCheck.value, filename, content, {
          expectedSha256: body.expectedSha256,
        })
      );
      return sendJson(res, result.status || (result.ok ? 201 : 400), result);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/rework/triage' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const result = handleReworkTriage(body);
      return sendJson(res, result.status || (result.ok ? 200 : 400), result);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  const bridgeJobInspectMatch = url.pathname.match(/^\/api\/bridge\/jobs\/([^/]+)$/);
  if (bridgeJobInspectMatch && req.method === 'GET') {
    try {
      const projectId = url.searchParams.get('projectId') || 'default';
      const jobId = decodeURIComponent(bridgeJobInspectMatch[1]);
      const result = inspectBridgeJob(config.dataDir, projectId, jobId);
      if (!result.ok) return sendJson(res, result.status || 400, result);
      return sendJson(res, 200, result);
    } catch (err) {
      const code = err instanceof URIError ? 'INVALID_PATH_ENCODING' : err.code;
      return sendError(res, err instanceof URIError ? 400 : (err.statusCode || 400), err.message, code ? { code } : {});
    }
  }

  if (url.pathname === '/api/bridge/receipts' && req.method === 'GET') {
    const projectId = url.searchParams.get('projectId') || 'default';
    const jobId = url.searchParams.get('jobId') || '';
    const result = getBridgeReceipts(config.dataDir, projectId, jobId ? { jobId } : {});
    if (!result.ok) return sendJson(res, result.status || 400, result);
    return sendJson(res, 200, result);
  }

  const bridgeReceiptReleaseMatch = url.pathname.match(/^\/api\/bridge\/receipts\/([^/]+)\/release$/);
  if (bridgeReceiptReleaseMatch && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const rawProjectId = String(body.projectId || url.searchParams.get('projectId') || 'default');
      const projCheck = assertSafeSegment(rawProjectId, 'projectId');
      if (!projCheck.ok) return sendJson(res, 400, { ok: false, error: projCheck.error });
      const receiptId = decodeURIComponent(bridgeReceiptReleaseMatch[1]);
      // Only trust server-side independent human credential verification (never body fields or spoofable headers).
      const cred = verifyHumanReviewCredential(req.headers, config.dataDir, process.env);
      const humanConfirmationVerified = cred.ok === true;
      const result = await withProjectLock(lockDir, projCheck.value, () =>
        handleBridgeReleaseReceiptAsync(config.dataDir, projCheck.value, receiptId, body, {
          humanConfirmationVerified,
        })
      );
      if (!result.ok) return sendJson(res, result.status || 400, result);
      if (cred.ok === true && cred.mode === 'confirmation_code') {
        rotateHumanReviewCode(config.dataDir, process.env);
      }
      if (result.released) {
        eventBus.emit(projCheck.value, {
          op: 'bridge_receipt_settled',
          receiptId: result.receiptId,
          settlementReceiptId: result.settlementReceiptId,
          status: result.settledStatus,
          targetId: result.targetId,
          jobId: result.jobId || null,
        }, String(req.headers['x-client-id'] || 'bridge'));
      }
      return sendJson(res, 200, result);
    } catch (err) {
      const code = err instanceof URIError ? 'INVALID_PATH_ENCODING' : err.code;
      return sendError(res, err instanceof URIError ? 400 : (err.statusCode || 400), err.message, code ? { code } : {});
    }
  }

  const bridgeReceiptSettleMatch = url.pathname.match(/^\/api\/bridge\/receipts\/([^/]+)\/settle$/);
  if (bridgeReceiptSettleMatch && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const rawProjectId = String(body.projectId || url.searchParams.get('projectId') || 'default');
      const projCheck = assertSafeSegment(rawProjectId, 'projectId');
      if (!projCheck.ok) return sendJson(res, 400, { ok: false, error: projCheck.error });
      const receiptId = decodeURIComponent(bridgeReceiptSettleMatch[1]);
      const result = await withProjectLock(lockDir, projCheck.value, () =>
        settleBridgeReceipt(config.dataDir, projCheck.value, receiptId, body)
      );
      if (!result.ok) return sendJson(res, result.status || 400, result);
      if (result.released) {
        eventBus.emit(projCheck.value, {
          op: 'bridge_receipt_settled',
          receiptId: result.receiptId,
          settlementReceiptId: result.settlementReceiptId,
          status: result.settledStatus,
          targetId: result.targetId,
          jobId: result.jobId || null,
        }, String(req.headers['x-client-id'] || 'bridge'));
      }
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/bridge/scan' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const rawProjectId = String(body.projectId || url.searchParams.get('projectId') || 'default');
      const projCheck = assertSafeSegment(rawProjectId, 'projectId');
      if (!projCheck.ok) return sendJson(res, 400, { ok: false, error: projCheck.error });
      const projectId = projCheck.value;
      const result = await withProjectLock(lockDir, projectId, () =>
        scanBridgeInbox(config.dataDir, store, projectId, {
          strictNodeMatch: body.strictNodeMatch,
          currentBasisHash: body.currentBasisHash,
          currentBasisHashes: body.currentBasisHashes,
          resultBasisHashes: body.resultBasisHashes,
          promoteToKeep: body.promoteToKeep,
        })
      );
      if (!result.ok) return sendJson(res, 400, result);
      if (result.ingestedCount > 0) {
        eventBus.emit(projectId, {
          op: 'bridge_ingested',
          ingestedCount: result.ingestedCount,
          ingested: result.ingested,
          revision: result.revision,
        }, String(req.headers['x-client-id'] || 'bridge'));
      }
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  // Real Inpaint / Erase / Outpaint mask edit endpoint
  if (url.pathname === '/api/edit/mask' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const editMode = String(body.mode || 'erase');
      let validated;
      let geometry = null;
      if (editMode === 'outpaint') {
        const srcW = Math.max(1, Number(body.width || 1000));
        const srcH = Math.max(1, Number(body.height || 1000));
        geometry = computeOutpaintGeometry(srcW, srcH, String(body.targetRatio || '16:9'), String(body.anchor || 'center'));
        validated = { ok: true, mode: 'outpaint', featherPx: Number(body.featherPx ?? 8), prompt: String(body.prompt || '').trim() || '自然延展背景光影与构图' };
      } else {
        validated = validateMaskPayload(body);
      }
      if (!validated.ok) {
        return sendJson(res, 400, { ok: false, error: validated.error });
      }

      const upstreamUrl = body.endpointUrl ? String(body.endpointUrl) : '';
      const hasAllowlistedKey = Boolean(config.geminiApiKey) && (!upstreamUrl || shouldAttachGeminiKey(upstreamUrl, allowedAiHosts));
      const useDemo = body.demoMode === true || !upstreamUrl || !hasAllowlistedKey;

      if (useDemo) {
        return sendJson(res, 200, {
          ok: true,
          mode: 'demo',
          jobId: `edit_${Date.now()}`,
          editMode: validated.mode,
          featherPx: validated.featherPx,
          prompt: validated.prompt,
          geometry,
          previewNote: hasAllowlistedKey
            ? '未提供 upstream endpointUrl，已在演示模式返回结构化编辑任务'
            : '演示模式：未配置服务端 allowlisted API Key，已返回结构化蒙版/扩图任务预览',
        });
      }

      const headers = { 'Content-Type': 'application/json' };
      if (config.geminiApiKey && shouldAttachGeminiKey(upstreamUrl, allowedAiHosts)) {
        headers['x-goog-api-key'] = config.geminiApiKey;
      }
      const upstream = await fetchPinnedSafeUrl(upstreamUrl, {
        method: 'POST',
        headers,
        timeoutMs: UPSTREAM_TIMEOUT_MS,
        maxBytes: UPSTREAM_MAX_BYTES,
        body: {
          mode: validated.mode,
          featherPx: validated.featherPx,
          prompt: validated.prompt,
          geometry,
          imageRef: body.imageRef || null,
          strokes: Array.isArray(body.strokes) ? body.strokes : [],
        },
      });
      if (upstream.redirected || (upstream.status >= 300 && upstream.status < 400)) {
        return sendError(res, 403, '安全拦截：禁止上游重定向', { status: upstream.status });
      }
      return sendJson(res, upstream.status, { ok: upstream.ok, mode: 'api', status: upstream.status, text: upstream.text });
    } catch (err) {
      return sendError(res, err.statusCode || 400, err.message, err.code ? { code: err.code } : {});
    }
  }

  // HTTP MCP endpoint sharing tool reducer + aligned lock keys + SSE event broadcast
  if (url.pathname === '/mcp' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const toolName = body.tool;
      const handler = mcpHandlers[toolName];
      if (!handler) return sendJson(res, 404, { ok: false, error: `Unknown MCP tool: ${toolName}` });
      const toolParams = body.params || {};
      const projectId = String(toolParams.projectId || 'default');
      const clientId = String(req.headers['x-client-id'] || body.clientId || 'mcp');
      const lockKey = AGENT_RUNTIME_TOOLS.has(toolName) ? '_agent_runtime' : projectId;
      const result = await withProjectLock(lockDir, lockKey, () => {
        if (toolName === 'submit_asset') {
          const targetProjectId = getAgentTaskProjectId(config.dataDir, toolParams.taskId);
          const pCheck = targetProjectId ? assertSafeSegment(targetProjectId) : { ok: false };
          if (pCheck.ok && pCheck.value !== '_agent_runtime') {
            return withProjectLock(lockDir, pCheck.value, () => handler(toolParams));
          }
        }
        return handler(toolParams);
      });
      const mutating = ['canvas_add_nodes', 'canvas_connect_edges', 'script_upsert_shots', 'take_select'].includes(toolName);
      if (mutating) {
        eventBus.emit(projectId, { tool: toolName, result }, clientId);
      }
      return sendJson(res, 200, { ok: result?.ok === false ? false : true, result });
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  // Single-project self-contained archive package (reelnode.project.archive/v1)
  const archiveExportMatch = /^\/api\/projects\/([^/]+)\/archive\/export$/.exec(url.pathname);
  if (archiveExportMatch && (req.method === 'GET' || req.method === 'POST')) {
    let rawId = '';
    try {
      rawId = decodeURIComponent(archiveExportMatch[1]);
    } catch {
      return sendJson(res, 400, { ok: false, error: 'INVALID_PROJECT_ID' });
    }
    const idCheck = assertSafeSegment(rawId);
    if (!idCheck.ok) {
      return sendJson(res, 400, { ok: false, error: 'INVALID_PROJECT_ID', detail: idCheck.error });
    }
    try {
      await withProjectLock(lockDir, idCheck.value, async () => {
        const plan = planProjectArchiveExport(config.dataDir, idCheck.value, {
          allowEmptyMedia: url.searchParams.get('allowEmptyMedia') === '1',
        });
        if (!plan.ok) {
          sendJson(res, plan.status || 400, plan);
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${plan.projectId}.reelnode.zip"`,
          'X-Reelnode-Archive-Format': ARCHIVE_FORMAT,
          'Cache-Control': 'no-store',
        });
        const out = await exportProjectArchiveToStream(config.dataDir, plan.projectId, res, { _plan: plan });
        if (!out.ok) {
          res.destroy(new Error(out.message || out.error));
          return;
        }
        res.end();
      });
      return;
    } catch (err) {
      if (!res.headersSent) {
        return sendJson(res, err.statusCode || 500, { ok: false, error: err.message });
      }
      res.destroy(err);
      return;
    }
  }

  if (url.pathname === '/api/projects/archive/import' && req.method === 'POST') {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    const conflictPolicy = url.searchParams.get('conflictPolicy') === 'error' ? 'error' : 'remap';
    const targetProjectId = url.searchParams.get('targetProjectId') || undefined;
    const remapIds = url.searchParams.get('remapIds') === '1' || url.searchParams.get('remapIds') === 'true';

    if (contentType.includes('application/zip') || contentType.includes('application/octet-stream')) {
      const maxBytes = Number(process.env.REELNODE_MAX_ARCHIVE_BYTES || 512 * 1024 * 1024);
      const uploaded = await receiveArchiveUploadToTempFile(req, config.dataDir, { maxBytes });
      if (!uploaded.ok) {
        return sendJson(res, uploaded.status || 400, uploaded);
      }
      try {
        const out = await withProjectLock(lockDir, '_archive_import', () =>
          importProjectArchiveFromFile(config.dataDir, uploaded.path, {
            conflictPolicy,
            targetProjectId,
            remapIds,
          })
        );
        if (out.ok) {
          eventBus.emit(out.projectId, { op: 'archive_imported', sourceProjectId: out.sourceProjectId, remapped: out.remapped }, String(req.headers['x-client-id'] || 'archive'));
        }
        return sendJson(res, out.status || (out.ok ? 201 : 400), out);
      } catch (err) {
        return sendJson(res, err.statusCode || 500, { ok: false, error: err.message });
      } finally {
        try { fs.rmSync(uploaded.path, { force: true }); } catch { /* ignore */ }
      }
    }

    let tmpFromBase64 = null;
    try {
      const body = await readJsonBody(req);
      let archivePath = '';
      if (body.archiveBase64) {
        const buf = Buffer.from(String(body.archiveBase64), 'base64');
        const stagingParent = path.resolve(config.dataDir, '.archive-staging');
        fs.mkdirSync(stagingParent, { recursive: true });
        tmpFromBase64 = path.join(stagingParent, `b64_${process.pid}_${Date.now()}.zip`);
        fs.writeFileSync(tmpFromBase64, buf);
        archivePath = tmpFromBase64;
      } else if (body.archivePath) {
        const safe = resolveSafeArchiveFilePath(config.dataDir, body.archivePath);
        if (!safe.ok) return sendJson(res, safe.status || 400, safe);
        archivePath = safe.path;
      } else {
        return sendJson(res, 400, { ok: false, error: 'ARCHIVE_INPUT_REQUIRED', message: '请上传 application/zip 请求体，或提供 archivePath / archiveBase64' });
      }

      const out = await withProjectLock(lockDir, '_archive_import', () =>
        importProjectArchiveFromFile(config.dataDir, archivePath, {
          conflictPolicy: body.conflictPolicy || conflictPolicy,
          targetProjectId: body.targetProjectId || targetProjectId,
          remapIds: body.remapIds !== undefined ? Boolean(body.remapIds) : remapIds,
        })
      );
      if (out.ok) {
        eventBus.emit(out.projectId, { op: 'archive_imported', sourceProjectId: out.sourceProjectId, remapped: out.remapped }, String(req.headers['x-client-id'] || 'archive'));
      }
      return sendJson(res, out.status || (out.ok ? 201 : 400), out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    } finally {
      if (tmpFromBase64) {
        try { fs.rmSync(tmpFromBase64, { force: true }); } catch { /* ignore */ }
      }
    }
  }

  if (url.pathname === '/api/projects' && req.method === 'GET') {
    return sendJson(res, 200, { projects: store.list() });
  }

  if (url.pathname.startsWith('/api/projects/') && req.method === 'GET') {
    const rawId = url.pathname.split('/')[3] || '';
    const idCheck = assertSafeSegment(rawId);
    if (!idCheck.ok) {
      return sendJson(res, 400, { ok: false, error: idCheck.error });
    }
    const id = idCheck.value;
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) {
      return sendJson(res, 400, { ok: false, error: '无效项目 ID' });
    }
    const proj = store.get(id);
    const rev = Number(proj.revision || 0);
    return sendJson(res, 200, proj, { ETag: `"rev-${rev}"` });
  }

  if (url.pathname.startsWith('/api/projects/') && req.method === 'PUT') {
    try {
      const rawId = url.pathname.split('/')[3] || '';
      const idCheck = assertSafeSegment(rawId);
      if (!idCheck.ok) {
        return sendJson(res, 400, { ok: false, error: idCheck.error });
      }
      const id = idCheck.value;
      if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) {
        return sendJson(res, 400, { ok: false, error: '无效项目 ID' });
      }
      const body = await readJsonBody(req);
      const ifMatch = req.headers['if-match'];
      let expectedRev = null;
      if (typeof ifMatch === 'string' && ifMatch.trim()) {
        const m = /rev-(\d+)/i.exec(ifMatch) || /(\d+)/.exec(ifMatch);
        if (m) expectedRev = Number(m[1]);
      } else if (body.expectedRevision !== undefined) {
        expectedRev = Number(body.expectedRevision);
      }
      const outcome = await withProjectLock(lockDir, id, () =>
        writeWithOptimisticLock(store, id, body, expectedRev)
      );
      if (!outcome.ok) {
        return sendJson(res, outcome.status, outcome);
      }
      eventBus.emit(id, { op: 'put_project' }, String(req.headers['x-client-id'] || 'http'));
      return sendJson(res, 200, outcome, { ETag: outcome.etag });
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  // Server-side AI proxy with DNS-pinned SSRF protection, no redirects, timeout, body cap, and strict key-host pinning
  if (url.pathname === '/api/ai/request' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const targetUrl = String(body.url || '');
      let parsedHost = '';
      try { parsedHost = new URL(targetUrl).hostname.toLowerCase(); } catch {
        return sendError(res, 403, '无效的 URL');
      }
      const headers = { 'Content-Type': 'application/json' };
      if (body.provider === 'openai' && config.openaiApiKey && parsedHost === 'api.openai.com') {
        headers.Authorization = `Bearer ${config.openaiApiKey}`;
      } else if (config.geminiApiKey && shouldAttachGeminiKey(targetUrl, allowedAiHosts)) {
        headers['x-goog-api-key'] = config.geminiApiKey;
      }

      const upstream = await fetchPinnedSafeUrl(targetUrl, {
        method: body.method || 'POST',
        headers,
        timeoutMs: UPSTREAM_TIMEOUT_MS,
        maxBytes: UPSTREAM_MAX_BYTES,
        body: body.body !== undefined ? body.body : undefined,
      });
      if (upstream.redirected || (upstream.status >= 300 && upstream.status < 400)) {
        return sendError(res, 403, '安全拦截：禁止上游重定向', { status: upstream.status });
      }
      return sendJson(res, upstream.status, { ok: upstream.ok, status: upstream.status, text: upstream.text });
    } catch (err) {
      return sendError(res, err.statusCode || 502, err.message, err.code ? { code: err.code } : {});
    }
  }

  // Media streaming with realpath symlink guard + segment validation + MIME/nosniff/CSP sandbox + strict Range support
  if (url.pathname.startsWith('/api/media/') && req.method === 'GET') {
    const rawRest = url.pathname.slice('/api/media/'.length);
    const parts = rawRest.split('/');
    const projectId = parts.shift() || '';
    const relFile = parts.join('/');
    const safe = resolveSafeMediaRealpath(config.dataDir, projectId, relFile);
    if (!safe.ok) return sendError(res, 403, safe.error);
    if (!fs.existsSync(safe.path)) return sendError(res, 404, 'Media not found');
    const stat = fs.statSync(safe.path);
    if (!stat.isFile()) return sendError(res, 404, 'Media not found');
    const securityHeaders = {
      'Content-Type': getMimeType(safe.path),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': 'sandbox',
      'Accept-Ranges': 'bytes',
      ...getCorsHeaders(req),
    };
    const range = req.headers.range;
    if (range) {
      const parsedRange = parseHttpRange(range, stat.size);
      if (!parsedRange.ok) {
        res.writeHead(416, {
          ...securityHeaders,
          'Content-Range': parsedRange.contentRange,
        });
        return res.end();
      }
      const { start, end } = parsedRange;
      res.writeHead(206, {
        ...securityHeaders,
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Content-Length': end - start + 1,
      });
      return fs.createReadStream(safe.path, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...securityHeaders, 'Content-Length': stat.size });
    return fs.createReadStream(safe.path).pipe(res);
  }

  // Three.js for the canvas 3D director stage (pinned dependency, read-only)
  if (req.method === 'GET' && (url.pathname === '/vendor/three.module.js' || url.pathname === '/vendor/three.core.js')) {
    return serveStaticFile(res, path.join(REPO_ROOT, 'node_modules', 'three', 'build', path.basename(url.pathname)), REPO_ROOT);
  }

  // Read-only static serving for the production canvas (/reelnode-mvp.html & /canvas/*)
  if (req.method === 'GET' && url.pathname === '/reelnode-mvp.html') {
    return serveStaticFile(res, path.join(REPO_ROOT, 'reelnode-mvp.html'), REPO_ROOT);
  }

  if (req.method === 'GET' && (rawReqPath.startsWith('/canvas/') || url.pathname.startsWith('/canvas/'))) {
    const rawRel = rawReqPath.startsWith('/canvas/')
      ? rawReqPath.slice('/canvas/'.length)
      : url.pathname.slice('/canvas/'.length);
    const parts = rawRel.split('/');
    const safeParts = [];
    for (const part of parts) {
      const chk = assertSafeSegment(part);
      if (!chk.ok) return sendError(res, 403, chk.error);
      safeParts.push(chk.value);
    }
    const targetPath = path.resolve(CANVAS_DIR, ...safeParts);
    if (!targetPath.startsWith(CANVAS_DIR + path.sep)) {
      return sendError(res, 403, 'PATH_TRAVERSAL_BLOCKED');
    }
    return serveStaticFile(res, targetPath, CANVAS_DIR);
  }

  // SPA fallback (realpath sandboxed inside distDir, with MIME + nosniff)
  if (req.method === 'GET' && !url.pathname.startsWith('/api/') && fs.existsSync(path.join(distDir, 'index.html'))) {
    const rawPath = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/g, '');
    if (/%25/i.test(rawPath) || rawPath.includes('\\')) {
      return sendError(res, 403, 'PATH_TRAVERSAL_BLOCKED');
    }
    let decodedRel;
    try {
      decodedRel = decodeURIComponent(rawPath);
    } catch {
      return sendError(res, 400, 'INVALID_PATH_ENCODING');
    }
    if (decodedRel.includes('\0') || decodedRel.includes('\\') || /^[a-zA-Z]:/.test(decodedRel)) {
      return sendError(res, 403, 'PATH_TRAVERSAL_BLOCKED');
    }
    const candidate = path.resolve(distDir, decodedRel);
    const realDist = fs.realpathSync(distDir);
    if (candidate !== distDir && !candidate.startsWith(distDir + path.sep)) {
      return sendError(res, 403, 'PATH_TRAVERSAL_BLOCKED');
    }
    const sym = checkSymlinkEscape(candidate, distDir);
    if (!sym.ok) return sendError(res, 403, 'PATH_TRAVERSAL_BLOCKED');
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      const realTarget = fs.realpathSync(candidate);
      if (!realTarget.startsWith(realDist + path.sep)) {
        return sendError(res, 403, 'PATH_TRAVERSAL_BLOCKED');
      }
      return serveStaticFile(res, realTarget, distDir);
    }
    return serveStaticFile(res, path.join(distDir, 'index.html'), distDir);
  }
  return sendError(res, 404, 'Not found');
});

function gracefulShutdown(sig) {
  console.error(`[reelnode-server] Received ${sig}, draining connections...`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// P0-3 / P1-4 startup self-healing: reclaim expired/unleased queue tasks, mark orphaned running export jobs interrupted, reconcile production.json inFlight tasks
try {
  const leaseRecovery = reclaimExpiredLeases(config.dataDir, { reclaimUnleased: true });
  if (leaseRecovery.reclaimedCount > 0) {
    console.log(`[reelnode-server] Startup lease recovery: reclaimed ${leaseRecovery.reclaimedCount} expired/unleased task(s): ${leaseRecovery.reclaimedIds.join(', ')}`);
  } else {
    console.log('[reelnode-server] Startup lease recovery: 0 expired tasks.');
  }
} catch (err) {
  console.error(`[reelnode-server] Startup lease recovery failed: ${err.message}`);
}

try {
  const exportRecovery = recoverTimelineExportJobs(config.dataDir);
  if (exportRecovery.interruptedCount > 0) {
    console.log(`[reelnode-server] Startup export recovery: marked ${exportRecovery.interruptedCount} orphaned running export job(s) as interrupted: ${exportRecovery.interruptedIds.join(', ')}`);
  } else {
    console.log(`[reelnode-server] Startup export recovery: 0 interrupted jobs (${exportRecovery.totalJobs} loaded).`);
  }
} catch (err) {
  console.error(`[reelnode-server] Startup export recovery failed: ${err.message}`);
}

try {
  const projectIds = store.list();
  let prodRecoveredTotal = 0;
  for (const pid of projectIds) {
    try {
      const prodFile = path.join(config.dataDir, 'projects', pid, 'production.json');
      if (!fs.existsSync(prodFile)) continue;
      const out = reconcileInFlightTasks(config.dataDir, pid);
      if (out && out.ok && out.totalRecovered > 0) {
        prodRecoveredTotal += out.totalRecovered;
        console.log(`[reelnode-server] Startup production recovery (${pid}): ${out.totalRecovered} task(s) reconciled (resume_poll=${out.resumePoll.length}, unconfirmed=${out.unconfirmed.length}).`);
      } else if (out && !out.ok) {
        console.error(`[reelnode-server] Startup production recovery (${pid}) failed: ${out.error}`);
      }
    } catch (projErr) {
      console.error(`[reelnode-server] Startup production recovery (${pid}) threw: ${projErr.message}`);
    }
  }
  if (prodRecoveredTotal === 0) {
    console.log('[reelnode-server] Startup production recovery: 0 in-flight tasks reconciled.');
  }
} catch (err) {
  console.error(`[reelnode-server] Startup production recovery failed: ${err.message}`);
}

// Initialize human review confirmation code when REELNODE_HUMAN_REVIEW_TOKEN is not set (log path only, never the code).
try {
  const hr = ensureHumanReviewCode(config.dataDir, process.env);
  if (hr.mode === 'confirmation_code' && hr.codePath) {
    console.log(`[reelnode-server] Human review confirmation code file ready: ${hr.codePath}`);
  } else {
    console.log('[reelnode-server] Human review mode: REELNODE_HUMAN_REVIEW_TOKEN');
  }
} catch (err) {
  console.error(`[reelnode-server] Human review credential init failed: ${err.message}`);
}

server.listen(config.port, config.host, () => {
  console.log(`ReelNode Linux Server v2.3 listening on http://${config.host}:${server.address().port} (dataDir=${config.dataDir})`);
});
