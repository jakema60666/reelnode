import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { wouldCreateCycle, topoSortLayers } from '../src/core/graphEngine.js';
import { estimateBatchCost, buildFfmpegFilterComplexArgs } from '../src/core/studioFeatures.js';
import { resolveSafeMediaRealpath, readJsonStrictSync, writeJsonAtomicSync } from './securityR2.mjs';
import { validateScriptToStoryboard } from '../src/core/scriptToStoryboardGate.js';
import { markDownstreamStale, collectStaleNodes } from '../src/core/stalePropagation.js';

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
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

/**
 * 画布乐观锁 revision：图内容（nodes/edges/timelineOrder）的 SHA-256。
 * 人与 agent 同改一画布时，写前带 expectedRevision 比对，冲突 409
 * 不互覆。updatedAt/幂等账本不进哈希，纯账本写入不改 revision。
 */
export function computeCanvasRevision(proj = {}) {
  const payload = stableStringify({
    nodes: proj.nodes || [],
    edges: proj.edges || [],
    timelineOrder: proj.timelineOrder || [],
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

const IDEMPOTENCY_LEDGER_CAP = 200;

export function createMcpHandlers(store) {
  const getProj = (params) => {
    const projectId = String(params?.projectId || 'default');
    return { projectId, proj: store.get(projectId) };
  };

  // 契约硬度：expectedRevision 乐观锁 + idempotencyKey 幂等回放。
  // guard 冲突/业务拒绝不落账本，允许修正后重试；成功结果落账本，
  // 同 key 同参数重放直接回原结果不重复执行，同 key 异参数 409。
  const withContract = (toolName, params, proj, projectId, { mutating = true } = {}, execute) => {
    const currentRevision = computeCanvasRevision(proj);
    const expected = params?.expectedRevision;
    if (expected !== undefined && expected !== null && expected !== ''
      && String(expected) !== currentRevision) {
      return {
        ok: false, status: 409, code: 'CANVAS_REVISION_CONFLICT',
        error: '画布已被他人修改（revision 不一致），请重新拉取画布后再写',
        currentRevision, expectedRevision: String(expected),
      };
    }
    const idemKey = String(params?.idempotencyKey || '').trim();
    let argsHash = null;
    if (idemKey) {
      const { idempotencyKey: _k, expectedRevision: _r, ...rest } = params || {};
      argsHash = crypto.createHash('sha256')
        .update(stableStringify({ tool: toolName, args: rest })).digest('hex');
      const ledger = proj.mcpIdempotency && typeof proj.mcpIdempotency === 'object'
        ? proj.mcpIdempotency : {};
      const prior = ledger[idemKey];
      if (prior) {
        if (prior.argsHash !== argsHash) {
          return {
            ok: false, status: 409, code: 'IDEMPOTENCY_KEY_REUSED',
            error: 'idempotencyKey 已用于不同请求，拒绝重放',
            currentRevision,
          };
        }
        return { ...structuredClone(prior.result), idempotentReplay: true };
      }
    }
    const result = execute();
    if (!result || result.ok === false) return result;
    const out = { ...result, revision: computeCanvasRevision(proj) };
    if (idemKey) {
      const ledger = proj.mcpIdempotency && typeof proj.mcpIdempotency === 'object'
        ? proj.mcpIdempotency : {};
      ledger[idemKey] = {
        tool: toolName, argsHash, result: structuredClone(out),
        at: new Date().toISOString(),
      };
      const keys = Object.keys(ledger);
      while (keys.length > IDEMPOTENCY_LEDGER_CAP) delete ledger[keys.shift()];
      proj.mcpIdempotency = ledger;
    }
    if (mutating || idemKey) store.save(projectId, proj);
    return out;
  };

  const propagate = (proj, changedIds, reason, opts = {}) => {
    if (!changedIds.length) return { staleNodeIds: [], stale: [] };
    const marked = markDownstreamStale(proj.nodes || [], proj.edges || [], changedIds, { reason, ...opts });
    proj.nodes = marked.nodes;
    return { staleNodeIds: marked.staleNodeIds, stale: marked.stale };
  };

  return {
    canvas_get_graph(params) {
      const { projectId, proj } = getProj(params);
      return {
        projectId,
        nodes: proj.nodes || [],
        edges: proj.edges || [],
        timelineOrder: proj.timelineOrder || [],
        revision: computeCanvasRevision(proj),
        staleNodes: collectStaleNodes(proj.nodes || []),
      };
    },
    canvas_add_nodes(params) {
      const { projectId, proj } = getProj(params);
      return withContract('canvas_add_nodes', params, proj, projectId, {}, () => {
        const additions = Array.isArray(params?.nodes) ? params.nodes : [];
        const nodes = [...(proj.nodes || [])];
        const indexById = new Map(nodes.map((n, i) => [String(n?.id), i]));
        let added = 0;
        const updatedIds = [];
        for (const node of additions) {
          const id = node && node.id != null ? String(node.id) : '';
          if (id && indexById.has(id)) {
            const old = nodes[indexById.get(id)];
            nodes[indexById.get(id)] = {
              ...old, ...node,
              data: { ...(old.data || {}), ...(node.data || {}) },
            };
            updatedIds.push(id);
          } else {
            if (id) indexById.set(id, nodes.length);
            nodes.push(node);
            added += 1;
          }
        }
        proj.nodes = nodes;
        // 改已有上游节点 -> 下游全链 stale（不自动重跑）
        const stale = propagate(proj, updatedIds, 'node_updated');
        return {
          ok: true, added, updated: updatedIds.length, total: proj.nodes.length,
          staleNodeIds: stale.staleNodeIds, stale: stale.stale,
        };
      });
    },
    canvas_connect_edges(params) {
      const { projectId, proj } = getProj(params);
      return withContract('canvas_connect_edges', params, proj, projectId, {}, () => {
        const edges = [...(proj.edges || [])];
        const requested = Array.isArray(params?.edges) ? params.edges : [];
        const accepted = [];
        const rejected = [];
        for (const e of requested) {
          const source = e?.source ?? e?.from;
          const target = e?.target ?? e?.to;
          if (!source || !target || wouldCreateCycle(edges, source, target)) {
            rejected.push({ ...e, reason: 'cycle_or_invalid' });
          } else {
            const edge = { id: e.id || `edge_${Date.now()}_${accepted.length}`, source, target };
            edges.push(edge);
            accepted.push(edge);
          }
        }
        proj.edges = edges;
        // 新连边改变目标输入 -> 目标及其下游 stale
        const stale = propagate(
          proj, accepted.map((e) => String(e.target)), 'edge_connected',
          { includeChanged: true },
        );
        return {
          ok: true, accepted, rejected,
          staleNodeIds: stale.staleNodeIds, stale: stale.stale,
        };
      });
    },
    script_upsert_shots(params) {
      const { projectId, proj } = getProj(params);
      return withContract('script_upsert_shots', params, proj, projectId, {}, () => {
        const shots = Array.isArray(params?.shots) ? params.shots : [];
        // Production gate (P0): full-episode storyboard upserts must pass
        // Gate B before persisting; errors block the write.
        if (params?.production === true || Number(params?.targetSeconds) > 0 || Array.isArray(params?.segments)
          || params?.scriptMode === 'long' || params?.projectScriptMode === 'long') {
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
        const isNew = !scriptNode;
        if (!scriptNode) {
          scriptNode = { id: params?.nodeId || 'script_main', type: 'script', position: { x: 40, y: 40 }, data: { title: '剧本分镜表', shots: [] } };
          proj.nodes = [...(proj.nodes || []), scriptNode];
        }
        scriptNode.data = scriptNode.data || {};
        scriptNode.data.shots = [...(scriptNode.data.shots || []), ...shots];
        // 分镜变更 -> 下游镜头/产物 stale
        const stale = isNew
          ? { staleNodeIds: [], stale: [] }
          : propagate(proj, [String(scriptNode.id)], 'script_shots_updated');
        return {
          ok: true, nodeId: scriptNode.id, shotCount: scriptNode.data.shots.length,
          staleNodeIds: stale.staleNodeIds, stale: stale.stale,
        };
      });
    },
    workflow_run_batch(params) {
      const { projectId, proj } = getProj(params);
      return withContract('workflow_run_batch', params, proj, projectId, { mutating: false }, () => {
        // 防无界全跑：必须显式 nodeIds 或 all:true
        const nodeIds = Array.isArray(params?.nodeIds)
          ? [...new Set(params.nodeIds.map((id) => String(id)).filter(Boolean))] : [];
        const all = params?.all === true;
        if (!all && nodeIds.length === 0) {
          return {
            ok: false, status: 400, code: 'RUN_SCOPE_REQUIRED',
            error: 'workflow_run_batch 必须显式传 nodeIds 或 all:true，拒绝无界全跑',
          };
        }
        const allNodes = proj.nodes || [];
        const known = new Set(allNodes.map((n) => String(n?.id)));
        const unknown = nodeIds.filter((id) => !known.has(id));
        if (unknown.length > 0) {
          return {
            ok: false, status: 400, code: 'RUN_SCOPE_UNKNOWN_NODE',
            error: `nodeIds 含不存在节点：${unknown.join(', ')}`, unknownNodeIds: unknown,
          };
        }
        const scoped = all ? allNodes : allNodes.filter((n) => nodeIds.includes(String(n?.id)));
        const scopedIds = new Set(scoped.map((n) => String(n?.id)));
        const scopedEdges = (proj.edges || []).filter(
          (e) => scopedIds.has(String(e.source ?? e.from)) && scopedIds.has(String(e.target ?? e.to)),
        );
        const sorted = topoSortLayers(scoped, scopedEdges);
        const cost = estimateBatchCost(scoped);
        if (!sorted.ok) return { ok: false, error: sorted.error };
        return {
          ok: true, projectId, layers: sorted.layers,
          nodeIds: scoped.map((n) => String(n.id)), all,
          estimatedCostUsd: cost.totalUsd, mode: 'demo_planned',
        };
      });
    },
    take_select(params) {
      const { projectId, proj } = getProj(params);
      return withContract('take_select', params, proj, projectId, {}, () => {
        const node = (proj.nodes || []).find((n) => n.id === params?.nodeId);
        if (!node) return { ok: false, error: `未找到节点：${params?.nodeId}` };
        node.data = { ...(node.data || {}), activeTakeId: String(params?.takeId || '') };
        // 换 take 改变下游输入 -> 下游 stale
        const stale = propagate(proj, [String(node.id)], 'take_selected');
        return {
          ok: true, nodeId: node.id, activeTakeId: node.data.activeTakeId,
          staleNodeIds: stale.staleNodeIds, stale: stale.stale,
        };
      });
    },
    export_render_mp4(params) {
      const clips = Array.isArray(params?.clips) ? params.clips : [];
      const plan = buildFfmpegFilterComplexArgs(clips, params?.width || 1920, params?.height || 1080, params?.fps || 24);
      const hasFfmpeg = detectSystemBinary('ffmpeg');
      return { ...plan, hasFfmpeg, outputPath: params?.outputPath || 'output.mp4' };
    },
  };
}
