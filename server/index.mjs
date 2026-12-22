import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {
  parseEnvConfig,
  checkBindSecurity,
  detectSystemBinary,
  createJsonProjectStore,
  createMcpHandlers,
} from './core.mjs';
import {
  verifyTokenSha256,
  resolveSafeMediaRealpath,
  assertSafeOutboundUrlWithDns,
  shouldAttachGeminiKey,
} from './securityR2.mjs';
import { writeWithOptimisticLock, withProjectLock } from './concurrency.mjs';
import { GraphEventBus } from './events.mjs';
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
  listBridgeJobs,
  scanBridgeInbox,
  listBridgeAccounts,
  upsertBridgeAccount,
  setActiveBridgeAccount,
  dispatchBridgeBatch,
} from './webBridge.mjs';
import { buildGraphFromStory } from './storyImporter.mjs';
import {
  createAgentTask,
  seedAgentTasksFromProject,
  listAgentTasks,
  claimAgentTask,
  reportAgentProgress,
  submitAgentAsset,
  requestAgentReview,
  decideAgentReview,
  listAgentEvents,
  createAgentMcpHandlers,
} from './agentRuntime.mjs';
import { validateMaskPayload, computeOutpaintGeometry } from '../src/lib/round2Features.js';

const MAX_BODY_BYTES = Number(process.env.REELNODE_MAX_BODY_BYTES || 1 * 1024 * 1024); // default 1MB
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

const store = createJsonProjectStore(config.dataDir);
const lockDir = path.join(config.dataDir, 'locks');
const eventBus = new GraphEventBus();
const mcpHandlers = { ...createMcpHandlers(store), ...createAgentMcpHandlers(config.dataDir, store, eventBus) };
const distDir = path.resolve('dist');
const activeResponses = new Set();

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': process.env.REELNODE_CORS_ORIGIN || '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Reelnode-Token, If-Match, X-Client-Id',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    let rejected = false;
    req.on('data', (chunk) => {
      if (rejected) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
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
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8')));
      } catch {
        const err = new Error('Invalid JSON');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function isAuthorized(req, url) {
  // Explicitly reject query-string tokens to prevent leakage into logs/referers
  if (url.searchParams.has('token') || url.searchParams.has('access_token')) {
    return false;
  }
  if (!config.accessToken) {
    return config.host === '127.0.0.1' || config.host === 'localhost' || config.host === '::1';
  }
  const auth = String(req.headers.authorization || '');
  const xTok = String(req.headers['x-reelnode-token'] || '');
  const candidate = auth.startsWith('Bearer ') ? auth.slice(7).trim() : xTok.trim();
  return verifyTokenSha256(candidate, config.accessToken);
}

const server = http.createServer(async (req, res) => {
  activeResponses.add(res);
  res.on('close', () => activeResponses.delete(res));

  const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': process.env.REELNODE_CORS_ORIGIN || '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Reelnode-Token, If-Match, X-Client-Id',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    });
    return res.end();
  }

  if (url.pathname === '/api/health' && req.method === 'GET') {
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
      return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
    }
  }

  // Live SSE push endpoint
  if (url.pathname === '/api/events' && req.method === 'GET') {
    const filterProject = url.searchParams.get('projectId') || '';
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': process.env.REELNODE_CORS_ORIGIN || '*',
    });
    res.write(': connected\n\n');
    const unsub = eventBus.subscribe((ev) => {
      if (filterProject && ev.projectId !== filterProject) return;
      res.write(`data: ${JSON.stringify(ev)}\n\n`);
    });
    req.on('close', () => unsub());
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
    const taskId = decodeURIComponent(agentTaskMatch[1]);
    const action = agentTaskMatch[2];
    try {
      const body = await readJsonBody(req);
      const out = await withProjectLock(lockDir, '_agent_runtime', () => {
        if (action === 'claim') return claimAgentTask(config.dataDir, taskId, body);
        if (action === 'progress') return reportAgentProgress(config.dataDir, taskId, body);
        if (action === 'submit') return submitAgentAsset(config.dataDir, store, taskId, body);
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

  const agentReviewMatch = /^\/api\/agent\/reviews\/([^/]+)\/decision$/.exec(url.pathname);
  if (agentReviewMatch && req.method === 'POST') {
    const nodeId = decodeURIComponent(agentReviewMatch[1]);
    try {
      const body = await readJsonBody(req);
      const out = await withProjectLock(lockDir, '_agent_runtime', () =>
        decideAgentReview(config.dataDir, store, nodeId, body)
      );
      if (!out.ok) return sendJson(res, out.status || 400, out);
      if (out.event) {
        eventBus.emit(out.event.projectId, out.event, String(req.headers['x-client-id'] || 'reviewer'));
      }
      return sendJson(res, 200, out);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  // Audio ducking filter preview endpoint
  if (url.pathname === '/api/audio/graph' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      return sendJson(res, 200, buildAudioFilterComplex(body));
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
  if (url.pathname === '/api/bridge/dispatch' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const result = await withProjectLock(lockDir, '_bridge_accounts', () => dispatchBridgeJob(config.dataDir, projectId, body, process.env));
      if (!result.ok) {
        const status = /INVALID|DISALLOWED|TRAVERSAL|UNSAFE|SEGMENT/i.test(result.error) ? 400 : 400;
        return sendJson(res, status, result);
      }
      eventBus.emit(projectId, { op: 'bridge_dispatch', jobId: result.job.jobId, nodeId: result.job.nodeId }, String(req.headers['x-client-id'] || 'bridge'));
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/bridge/dispatch-batch' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const result = await withProjectLock(lockDir, '_bridge_accounts', () =>
        dispatchBridgeBatch(config.dataDir, projectId, body.jobs, { strategy: body.strategy }, process.env)
      );
      if (!result.ok) {
        const status = result.error === 'ALL_ACCOUNTS_COOLDOWN' ? 429 : 400;
        return sendJson(res, status, result);
      }
      eventBus.emit(projectId, { op: 'bridge_dispatch_batch', count: result.dispatchedCount }, String(req.headers['x-client-id'] || 'bridge'));
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/projects/import-story' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'story_project');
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

  if (url.pathname === '/api/bridge/scan' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || url.searchParams.get('projectId') || 'default');
      const result = await withProjectLock(lockDir, projectId, () =>
        scanBridgeInbox(config.dataDir, store, projectId)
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

      const check = await assertSafeOutboundUrlWithDns(upstreamUrl);
      if (!check.ok) return sendJson(res, 403, { ok: false, error: check.error });

      const headers = { 'Content-Type': 'application/json' };
      if (config.geminiApiKey && shouldAttachGeminiKey(check.url, allowedAiHosts)) {
        headers['x-goog-api-key'] = config.geminiApiKey;
      }
      const upstream = await fetch(check.url, {
        method: 'POST',
        headers,
        redirect: 'manual',
        body: JSON.stringify({
          mode: validated.mode,
          featherPx: validated.featherPx,
          prompt: validated.prompt,
          geometry,
          imageRef: body.imageRef || null,
          strokes: Array.isArray(body.strokes) ? body.strokes : [],
        }),
      });
      if (upstream.status >= 300 && upstream.status < 400) {
        return sendJson(res, 403, { ok: false, error: '安全拦截：禁止上游重定向', status: upstream.status });
      }
      const text = await upstream.text();
      return sendJson(res, upstream.status, { ok: upstream.ok, mode: 'api', status: upstream.status, text });
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  // HTTP MCP endpoint sharing 7-tool reducer + project lock + SSE event broadcast
  if (url.pathname === '/mcp' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const handler = mcpHandlers[body.tool];
      if (!handler) return sendJson(res, 404, { ok: false, error: `Unknown MCP tool: ${body.tool}` });
      const projectId = String(body.params?.projectId || 'default');
      const clientId = String(req.headers['x-client-id'] || body.clientId || 'mcp');
      const result = await withProjectLock(lockDir, projectId, () => handler(body.params || {}));
      const mutating = ['canvas_add_nodes', 'canvas_connect_edges', 'script_upsert_shots', 'take_select'].includes(body.tool);
      if (mutating) {
        eventBus.emit(projectId, { tool: body.tool, result }, clientId);
      }
      return sendJson(res, 200, { ok: result?.ok === false ? false : true, result });
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/projects' && req.method === 'GET') {
    return sendJson(res, 200, { projects: store.list() });
  }

  if (url.pathname.startsWith('/api/projects/') && req.method === 'GET') {
    const id = url.pathname.split('/')[3];
    const proj = store.get(id);
    const rev = Number(proj.revision || 0);
    return sendJson(res, 200, proj, { ETag: `"rev-${rev}"` });
  }

  if (url.pathname.startsWith('/api/projects/') && req.method === 'PUT') {
    try {
      const id = url.pathname.split('/')[3];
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

  // Server-side AI proxy with SSRF protection, redirect: 'manual', and strict key-host pinning
  if (url.pathname === '/api/ai/request' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const targetUrl = String(body.url || '');
      const check = await assertSafeOutboundUrlWithDns(targetUrl);
      if (!check.ok) return sendJson(res, 403, { ok: false, error: check.error });

      const headers = { 'Content-Type': 'application/json' };
      if (body.provider === 'openai' && config.openaiApiKey && new URL(check.url).hostname === 'api.openai.com') {
        headers.Authorization = `Bearer ${config.openaiApiKey}`;
      } else if (config.geminiApiKey && shouldAttachGeminiKey(check.url, allowedAiHosts)) {
        headers['x-goog-api-key'] = config.geminiApiKey;
      }

      const upstream = await fetch(check.url, {
        method: body.method || 'POST',
        headers,
        redirect: 'manual',
        body: body.body ? JSON.stringify(body.body) : undefined,
      });
      if (upstream.status >= 300 && upstream.status < 400) {
        return sendJson(res, 403, { ok: false, error: '安全拦截：禁止上游重定向', status: upstream.status });
      }
      const text = await upstream.text();
      return sendJson(res, upstream.status, { ok: upstream.ok, status: upstream.status, text });
    } catch (err) {
      return sendJson(res, err.statusCode || 502, { ok: false, error: err.message });
    }
  }

  // Media streaming with realpath symlink guard + segment validation + Range support
  if (url.pathname.startsWith('/api/media/') && req.method === 'GET') {
    const rawRest = url.pathname.slice('/api/media/'.length);
    const parts = rawRest.split('/');
    const projectId = parts.shift() || '';
    const relFile = parts.join('/');
    const safe = resolveSafeMediaRealpath(config.dataDir, projectId, relFile);
    if (!safe.ok) return sendJson(res, 403, { ok: false, error: safe.error });
    if (!fs.existsSync(safe.path)) return sendJson(res, 404, { ok: false, error: 'Media not found' });
    const stat = fs.statSync(safe.path);
    const range = req.headers.range;
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      const start = m && m[1] ? parseInt(m[1], 10) : 0;
      const end = m && m[2] ? Math.min(parseInt(m[2], 10), stat.size - 1) : stat.size - 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1,
      });
      return fs.createReadStream(safe.path, { start, end }).pipe(res);
    }
    res.writeHead(200, { 'Content-Length': stat.size, 'Accept-Ranges': 'bytes' });
    return fs.createReadStream(safe.path).pipe(res);
  }

  // SPA fallback
  if (fs.existsSync(path.join(distDir, 'index.html'))) {
    const filePath = path.join(distDir, url.pathname === '/' ? 'index.html' : url.pathname);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      return fs.createReadStream(filePath).pipe(res);
    }
    return fs.createReadStream(path.join(distDir, 'index.html')).pipe(res);
  }
  return sendJson(res, 404, { ok: false, error: 'Not found' });
});

function gracefulShutdown(sig) {
  console.error(`[reelnode-server] Received ${sig}, draining connections...`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

server.listen(config.port, config.host, () => {
  console.log(`ReelNode Linux Server v2.3 listening on http://${config.host}:${config.port} (dataDir=${config.dataDir})`);
});
