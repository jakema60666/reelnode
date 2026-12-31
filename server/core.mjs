import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { wouldCreateCycle, topoSortLayers } from '../src/core/graphEngine.js';
import { estimateBatchCost, buildFfmpegFilterComplexArgs } from '../src/core/studioFeatures.js';
import { resolveSafeMediaRealpath, readJsonStrictSync, writeJsonAtomicSync } from './securityR2.mjs';
import { validateScriptToStoryboard } from '../src/core/scriptToStoryboardGate.js';

export const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

export function parseEnvConfig(env = process.env) {
  const host = String(env.HOST || '127.0.0.1').trim();
  const rawPort = env.PORT === undefined || env.PORT === '' ? 8787 : Number(env.PORT);
  const port = Number.isFinite(rawPort) ? Math.max(0, Math.min(65535, rawPort)) : 8787; // PORT=0 = ephemeral (tests/CI parallel servers)
  const dataDir = path.resolve(String(env.DATA_DIR || './data'));
  const accessToken = String(env.REELNODE_ACCESS_TOKEN || '').trim();
  const geminiApiKey = String(env.GEMINI_API_KEY || '').trim();
  const geminiBaseUrl = String(env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');
  const openaiApiKey = String(env.OPENAI_API_KEY || '').trim();
  const openaiBaseUrl = String(env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
  return {
    host, port, dataDir, accessToken,
    geminiApiKey, geminiBaseUrl, openaiApiKey, openaiBaseUrl,
    hasGeminiKey: Boolean(geminiApiKey),
    hasOpenaiKey: Boolean(openaiApiKey),
  };
}

/**
 * fail-closed 绑定安全校验：绑定非回环地址（如 0.0.0.0）时必须提供 REELNODE_ACCESS_TOKEN
 */
export function checkBindSecurity(config) {
  const isLoopback = LOOPBACK_HOSTS.has(config.host);
  if (!isLoopback && !config.accessToken) {
    return {
      ok: false,
      error: `安全拦截：绑定地址为 ${config.host}（非本机回环），必须设置 REELNODE_ACCESS_TOKEN 环境变量后方可启动`,
    };
  }
  return { ok: true, isLoopback };
}

/**
 * 常量时间 Token 鉴权校验
 */
export function isAuthorizedRequest(headers = {}, config) {
  if (!config.accessToken) {
    return LOOPBACK_HOSTS.has(config.host);
  }
  const authHeader = String(headers.authorization || headers.Authorization || '');
  const xToken = String(headers['x-reelnode-token'] || headers['X-Reelnode-Token'] || '');
  const candidate = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : xToken.trim();
  if (!candidate) return false;
  const a = Buffer.from(candidate, 'utf-8');
  const b = Buffer.from(config.accessToken, 'utf-8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * @deprecated Prefer `resolveSafeMediaRealpath` from `./securityR2.mjs` directly.
 * Hardened wrapper that enforces segment validation, symlink escape checks, and realpath containment.
 */
export function resolveSafeProjectMedia(dataDir, projectId, relFile) {
  if (!dataDir || !projectId || !relFile) return null;
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(String(projectId))) return null;
  const checked = resolveSafeMediaRealpath(dataDir, String(projectId), String(relFile));
  return checked.ok ? checked.path : null;
}

/**
 * 检测系统是否可用指定二进制（如 ffmpeg / ffprobe）
 */
export function detectSystemBinary(binName) {
  try {
    const res = spawnSync(binName, ['-version'], { stdio: 'ignore', timeout: 3000 });
    return res.status === 0;
  } catch {
    return false;
  }
}

export function createJsonProjectStore(dataDir) {
  const projectsDir = path.join(dataDir, 'projects');
  fs.mkdirSync(projectsDir, { recursive: true });

  const fileFor = (id) => {
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(String(id))) throw new Error('无效项目 ID');
    return path.join(projectsDir, id, 'project.json');
  };

  return {
    list() {
      if (!fs.existsSync(projectsDir)) return [];
      return fs.readdirSync(projectsDir)
        .filter((d) => fs.existsSync(path.join(projectsDir, d, 'project.json')));
    },
    get(id) {
      const p = fileFor(id);
      if (!fs.existsSync(p)) {
        return { version: '2.0.0', id, nodes: [], edges: [], timelineOrder: [] };
      }
      return readJsonStrictSync(p);
    },
    save(id, data) {
      const p = fileFor(id);
      writeJsonAtomicSync(p, { ...data, id, updatedAt: new Date().toISOString() });
      return p;
    },
  };
}

/**
 * HTTP MCP 与 stdio MCP 共享的 7 工具图状态归约器（Single Source of Truth）
 */
export function createMcpHandlers(store) {
  const getProj = (params) => {
    const projectId = String(params?.projectId || 'default');
    return { projectId, proj: store.get(projectId) };
  };

  return {
    canvas_get_graph(params) {
      const { projectId, proj } = getProj(params);
      return { projectId, nodes: proj.nodes || [], edges: proj.edges || [], timelineOrder: proj.timelineOrder || [] };
    },
    canvas_add_nodes(params) {
      const { projectId, proj } = getProj(params);
      const additions = Array.isArray(params?.nodes) ? params.nodes : [];
      proj.nodes = [...(proj.nodes || []), ...additions];
      store.save(projectId, proj);
      return { added: additions.length, total: proj.nodes.length };
    },
    canvas_connect_edges(params) {
      const { projectId, proj } = getProj(params);
      const edges = [...(proj.edges || [])];
      const requested = Array.isArray(params?.edges) ? params.edges : [];
      const accepted = [];
      const rejected = [];
      for (const e of requested) {
        if (!e?.source || !e?.target || wouldCreateCycle(edges, e.source, e.target)) {
          rejected.push({ ...e, reason: 'cycle_or_invalid' });
        } else {
          const edge = { id: e.id || `edge_${Date.now()}_${accepted.length}`, source: e.source, target: e.target };
          edges.push(edge);
          accepted.push(edge);
        }
      }
      proj.edges = edges;
      store.save(projectId, proj);
      return { accepted, rejected };
    },
    script_upsert_shots(params) {
      const { projectId, proj } = getProj(params);
      const shots = Array.isArray(params?.shots) ? params.shots : [];
      // Production gate (P0): full-episode storyboard upserts must pass
      // Gate B before persisting; errors block the write.
      if (params?.production === true || Number(params?.targetSeconds) > 0 || Array.isArray(params?.segments)
        || params?.scriptMode === 'huobao' || params?.projectScriptMode === 'huobao') {
        const gate = validateScriptToStoryboard(
          Array.isArray(params?.scenes) ? params.scenes : [],
          { shots, ...(Array.isArray(params?.segments) ? { segments: params.segments } : {}),
            ...(Number(params?.targetSeconds) > 0 ? { targetSeconds: Number(params.targetSeconds) } : {}) },
          {
            production: true,
            scriptMode: params?.scriptMode,
            projectScriptMode: params?.projectScriptMode,
            ...(Number(params?.scriptChars) > 0 ? { scriptChars: Number(params.scriptChars) } : {}),
            characters: Array.isArray(params?.characters) ? params.characters : [],
            props: Array.isArray(params?.props) ? params.props : [],
          },
        );
        if (gate.blocked) {
          return { ok: false, status: 422, code: 'STORYBOARD_GATE_BLOCKED', error: gate.summary, storyboardGate: gate };
        }
      }
      let scriptNode = (proj.nodes || []).find((n) => n.type === 'script' && (!params?.nodeId || n.id === params.nodeId));
      if (!scriptNode) {
        scriptNode = { id: params?.nodeId || 'script_main', type: 'script', position: { x: 40, y: 40 }, data: { title: '剧本分镜表', shots: [] } };
        proj.nodes = [...(proj.nodes || []), scriptNode];
      }
      scriptNode.data = scriptNode.data || {};
      scriptNode.data.shots = [...(scriptNode.data.shots || []), ...shots];
      store.save(projectId, proj);
      return { nodeId: scriptNode.id, shotCount: scriptNode.data.shots.length };
    },
    workflow_run_batch(params) {
      const { projectId, proj } = getProj(params);
      const sorted = topoSortLayers(proj.nodes || [], proj.edges || []);
      const cost = estimateBatchCost(proj.nodes || []);
      if (!sorted.ok) return { ok: false, error: sorted.error };
      return { ok: true, projectId, layers: sorted.layers, estimatedCostUsd: cost.totalUsd, mode: 'demo_planned' };
    },
    take_select(params) {
      const { projectId, proj } = getProj(params);
      const node = (proj.nodes || []).find((n) => n.id === params?.nodeId);
      if (!node) return { ok: false, error: `未找到节点：${params?.nodeId}` };
      node.data = { ...(node.data || {}), activeTakeId: String(params?.takeId || '') };
      store.save(projectId, proj);
      return { ok: true, nodeId: node.id, activeTakeId: node.data.activeTakeId };
    },
    export_render_mp4(params) {
      const clips = Array.isArray(params?.clips) ? params.clips : [];
      const plan = buildFfmpegFilterComplexArgs(clips, params?.width || 1920, params?.height || 1080, params?.fps || 24);
      const hasFfmpeg = detectSystemBinary('ffmpeg');
      return { ...plan, hasFfmpeg, outputPath: params?.outputPath || 'output.mp4' };
    },
  };
}
