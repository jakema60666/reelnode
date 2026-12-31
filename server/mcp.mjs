import path from 'node:path';
import { pathToFileURL } from 'node:url';
import readline from 'node:readline';
import { parseEnvConfig, createJsonProjectStore, createMcpHandlers } from './core.mjs';
import { withProjectLock } from './concurrency.mjs';
import { createAgentMcpHandlers, AGENT_RUNTIME_TOOLS, getAgentTaskProjectId } from './agentRuntime.mjs';
import { createConsistencyMcpHandlers } from './consistencyEngine.mjs';
import { createProductionMcpHandlers } from './productionGuards.mjs';
import { createAssetPoolMcpHandlers } from './assetPool.mjs';
import { createOrchestratorMcpHandlers } from './directorOrchestrator.mjs';
import { createTimelineMcpHandlers } from './timelinePlanner.mjs';
import { assertSafeSegment } from './securityR2.mjs';
import { createEpisodeRenderMcpHandlers } from './episodeRenderer.mjs';
import { EPISODE_QC_TOOL_SCHEMA, createEpisodeQcMcpHandlers } from './episodeQc.mjs';
import { createEpisodeSpecMcpHandlers } from './episodeSpec.mjs';
import { createH3McpHandlers } from './minimaxH3Adapter.mjs';

export const MCP_TOOL_SCHEMAS = {
  canvas_get_graph: {
    type: 'object',
    properties: { projectId: { type: 'string' } },
  },
  canvas_add_nodes: {
    type: 'object',
    properties: { projectId: { type: 'string' }, nodes: { type: 'array' }, expectedRevision: { type: 'string' }, idempotencyKey: { type: 'string' } },
    required: ['nodes'],
  },
  canvas_connect_edges: {
    type: 'object',
    properties: { projectId: { type: 'string' }, edges: { type: 'array' }, expectedRevision: { type: 'string' }, idempotencyKey: { type: 'string' } },
    required: ['edges'],
  },
  script_upsert_shots: {
    type: 'object',
    properties: { projectId: { type: 'string' }, nodeId: { type: 'string' }, shots: { type: 'array' }, expectedRevision: { type: 'string' }, idempotencyKey: { type: 'string' } },
    required: ['shots'],
  },
  workflow_run_batch: {
    type: 'object',
    properties: { projectId: { type: 'string' }, nodeIds: { type: 'array' }, all: { type: 'boolean' }, expectedRevision: { type: 'string' }, idempotencyKey: { type: 'string' } },
  },
  take_select: {
    type: 'object',
    properties: { projectId: { type: 'string' }, nodeId: { type: 'string' }, takeId: { type: 'string' }, expectedRevision: { type: 'string' }, idempotencyKey: { type: 'string' } },
    required: ['nodeId', 'takeId'],
  },
  export_render_mp4: {
    type: 'object',
    properties: { projectId: { type: 'string' }, clips: { type: 'array' }, outputPath: { type: 'string' }, width: { type: 'number' }, height: { type: 'number' }, fps: { type: 'number' } },
  },
  list_pending_tasks: {
    type: 'object',
    properties: { projectId: { type: 'string' } },
  },
  claim_task: {
    type: 'object',
    properties: { taskId: { type: 'string' }, agentId: { type: 'string' }, leaseSec: { type: 'number' } },
    required: ['taskId', 'agentId'],
  },
  report_progress: {
    type: 'object',
    properties: { taskId: { type: 'string' }, agentId: { type: 'string' }, percent: { type: 'number', minimum: 0, maximum: 100 }, stage: { type: 'string' }, message: { type: 'string' } },
    required: ['taskId', 'agentId', 'percent'],
  },
  submit_asset: {
    type: 'object',
    properties: { taskId: { type: 'string' }, agentId: { type: 'string' }, filePath: { type: 'string' }, mediaType: { type: 'string' } },
    required: ['taskId', 'filePath'],
  },
  request_review: {
    type: 'object',
    properties: { taskId: { type: 'string' }, agentId: { type: 'string' }, summary: { type: 'string' } },
    required: ['taskId'],
  },
  consistency_upsert_passport: {
    type: 'object',
    properties: { projectId: { type: 'string' }, kind: { type: 'string', enum: ['character', 'scene'] }, passport: { type: 'object' } },
    required: ['passport'],
  },
  consistency_compile_shot: {
    type: 'object',
    properties: { projectId: { type: 'string' }, characterIds: { type: 'array' }, sceneId: { type: 'string' }, scam: { type: 'object' }, slots: { type: 'array' }, modelPreset: { type: 'string' }, aspectRatio: { type: 'string' }, styleTail: { type: 'string' }, includeNoSubtitles: { type: 'boolean' } },
  },
  consistency_evaluate_qa: {
    type: 'object',
    properties: { projectId: { type: 'string' }, shotId: { type: 'string' }, nodeId: { type: 'string' }, takeId: { type: 'string' }, masterAnchorRef: { type: 'string' }, comparedAgainst: { type: 'string' }, checks: { type: 'object' } },
    required: ['masterAnchorRef', 'checks'],
  },
  consistency_presets: {
    type: 'object',
    properties: { projectId: { type: 'string' }, kind: { type: 'string', enum: ['character', 'scene'] }, id: { type: 'string' }, aspectRatio: { type: 'string' }, styleTail: { type: 'string' } },
    required: ['id'],
  },
  production_preflight: {
    type: 'object',
    properties: { projectId: { type: 'string' }, shotSpec: { type: 'object' }, shots: { type: 'array' }, opts: { type: 'object' } },
  },
  production_record_draft: {
    type: 'object',
    properties: { projectId: { type: 'string' }, shotId: { type: 'string' }, mediaPath: { type: 'string' }, expectedKind: { type: 'string' }, aspectRatio: { type: 'string' }, characterIds: { type: 'array' }, sceneId: { type: 'string' }, meta: { type: 'object' } },
    required: ['shotId', 'mediaPath'],
  },
  production_keep_draft: {
    type: 'object',
    properties: { projectId: { type: 'string' }, shotId: { type: 'string' }, draftId: { type: 'string' }, overrideAspectRatio: { type: 'boolean' } },
    required: ['shotId', 'draftId'],
  },
  production_recover_tasks: {
    type: 'object',
    properties: { projectId: { type: 'string' } },
  },
  asset_register: {
    type: 'object',
    properties: { projectId: { type: 'string' }, asset: { type: 'object' }, expectedRevision: { type: 'number' } },
  },
  asset_list: {
    type: 'object',
    properties: { projectId: { type: 'string' }, filters: { type: 'object' } },
  },
  asset_mark_used: {
    type: 'object',
    properties: { projectId: { type: 'string' }, assetId: { type: 'string' }, usedByNodeId: { type: 'string' }, expectedRevision: { type: 'number' } },
    required: ['assetId', 'usedByNodeId'],
  },
  export_editing_package: {
    type: 'object',
    properties: { projectId: { type: 'string' }, exportName: { type: 'string' }, items: { type: 'array' }, captions: { type: 'array' }, strict: { type: 'boolean' } },
  },
  orchestrator_set_brief: {
    type: 'object',
    properties: { projectId: { type: 'string' }, brief: { type: 'object' } },
  },
  orchestrator_estimate_eta: {
    type: 'object',
    properties: { projectId: { type: 'string' }, modelId: { type: 'string' }, kind: { type: 'string' } },
  },
  orchestrator_select_candidate: {
    type: 'object',
    properties: { candidates: { type: 'array' }, rubric: { type: 'object' } },
    required: ['candidates'],
  },
  orchestrator_validate_dag: {
    type: 'object',
    properties: { nodes: { type: 'array' } },
    required: ['nodes'],
  },
  timeline_slice_windows: {
    type: 'object',
    properties: { shotSpec: { type: 'object' }, modelLimits: { type: 'object' } },
  },
  timeline_three_pass_prompt: {
    type: 'object',
    properties: { shotId: { type: 'string' }, characterAnchor: { type: 'string' }, sceneAnchor: { type: 'string' }, actions: { type: 'array' }, dialogue: { type: 'array' }, camera: { type: 'array' }, sfx: { type: 'array' }, ambience: { type: 'array' }, modelPreset: { type: 'string' }, aspectRatio: { type: 'string' }, durationSec: { type: 'number' }, includeNoSubtitles: { type: 'boolean' } },
  },
  timeline_build_json: {
    type: 'object',
    properties: { projectId: { type: 'string' }, timeline: { type: 'object' } },
  },
  timeline_check_toolchain: {
    type: 'object',
    properties: {},
  },
  render_episode_mp4: {
    type: 'object',
    properties: {
      projectId: { type: 'string' },
      clips: { type: 'array' },
      outputName: { type: 'string' },
      aspectRatio: { type: 'string', enum: ['9:16', '16:9', '1:1', '3:4'] },
      width: { type: 'number' },
      height: { type: 'number' },
      fps: { type: 'number' },
      dialogueStemPath: { type: 'string' },
      dialogueVolume: { type: 'number' },
      ambienceStemPath: { type: 'string' },
      ambienceVolume: { type: 'number' },
      bgmPath: { type: 'string' },
      bgmVolume: { type: 'number' },
      durationSec: { type: 'number' },
      subtitlePath: { type: 'string' },
      subtitleMode: { type: 'string', enum: ['none', 'soft', 'burn'] },
    },
  },
  render_plan_preview: {
    type: 'object',
    properties: {
      projectId: { type: 'string' },
      clips: { type: 'array' },
      outputName: { type: 'string' },
      aspectRatio: { type: 'string', enum: ['9:16', '16:9', '1:1', '3:4'] },
      width: { type: 'number' },
      height: { type: 'number' },
      fps: { type: 'number' },
      dialogueStemPath: { type: 'string' },
      dialogueVolume: { type: 'number' },
      ambienceStemPath: { type: 'string' },
      ambienceVolume: { type: 'number' },
      bgmPath: { type: 'string' },
      bgmVolume: { type: 'number' },
      durationSec: { type: 'number' },
      subtitlePath: { type: 'string' },
      subtitleMode: { type: 'string', enum: ['none', 'soft', 'burn'] },
    },
  },
  episode_spec_upsert: {
    type: 'object',
    properties: {
      projectId: { type: 'string' },
      spec: { type: 'object' },
    },
    required: ['spec'],
  },
  episode_spec_diff: {
    type: 'object',
    properties: {
      projectId: { type: 'string' },
      prevSpec: { type: 'object' },
      nextSpec: { type: 'object' },
      spec: { type: 'object' },
    },
  },
  h3_recommend_profile: {
    type: 'object',
    properties: {
      hardware: { type: 'object' },
      vramGb: { type: 'number' },
      platform: { type: 'string' },
      gpu: { type: 'string' },
      region: { type: 'string' },
      mode: { type: 'string', enum: ['t2va', 'i2va', 'fl2va', 'ref2va'] },
    },
  },
  h3_compile_job: {
    type: 'object',
    properties: {
      mode: { type: 'string', enum: ['t2va', 'i2va', 'fl2va', 'ref2va'] },
      target: { type: 'string', enum: ['local_comfyui', 'local_metal', 'cloud_runpod', 'cloud_serverless'] },
      prompt: { type: 'string' },
      durationSec: { type: 'number' },
      qualityTier: { type: 'string', enum: ['fast', 'standard', 'high', 'ultra'] },
      megapixels: { type: 'number' },
      keyframes: { type: 'array' },
      refImages: { type: 'array' },
      refVideos: { type: 'array' },
      refAudio: { type: 'array' },
      backgroundAudio: { type: 'array' },
      endpointUrl: { type: 'string' },
      region: { type: 'string' },
      hardware: { type: 'object' },
    },
  },
  episode_qc_check: EPISODE_QC_TOOL_SCHEMA,
};

function startStdioMcp() {
  const config = parseEnvConfig(process.env);
  const store = createJsonProjectStore(config.dataDir);
  const handlers = {
    ...createMcpHandlers(store),
    ...createAgentMcpHandlers(config.dataDir, store),
    ...createConsistencyMcpHandlers(config.dataDir),
    ...createProductionMcpHandlers(config.dataDir),
    ...createAssetPoolMcpHandlers(config.dataDir),
    ...createOrchestratorMcpHandlers(config.dataDir),
    ...createTimelineMcpHandlers(config.dataDir),
    ...createEpisodeRenderMcpHandlers(config.dataDir),
    ...createEpisodeQcMcpHandlers(config.dataDir),
    ...createEpisodeSpecMcpHandlers(config.dataDir),
    ...createH3McpHandlers(),
  };

  const lockDir = path.join(config.dataDir, 'locks');
  const rl = readline.createInterface({ input: process.stdin, terminal: false });

  const handleLine = async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let req;
    try { req = JSON.parse(trimmed); }
    catch {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
      return;
    }
    const { id, method, params } = req;
    if (method === 'initialize') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: '2024-11-05', serverInfo: { name: 'reelnode-mcp', version: '2.5.0' }, capabilities: { tools: {} } } }) + '\n');
      return;
    }
    if (method === 'tools/list') {
      const tools = Object.keys(handlers).map((name) => ({
        name,
        inputSchema: MCP_TOOL_SCHEMAS[name] || { type: 'object' },
      }));
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { tools } }) + '\n');
      return;
    }
    if (method === 'tools/call') {
      const fn = handlers[params?.name];
      if (!fn) {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool: ${params?.name}` } }) + '\n');
        return;
      }
      try {
        const toolArgs = params?.arguments || {};
        const toolName = params?.name;
        const lockKey = AGENT_RUNTIME_TOOLS.has(toolName)
          ? '_agent_runtime'
          : String(toolArgs.projectId || 'default');
        const out = await withProjectLock(lockDir, lockKey, () => {
          if (toolName === 'submit_asset') {
            const targetProjectId = getAgentTaskProjectId(config.dataDir, toolArgs.taskId);
            const pCheck = targetProjectId ? assertSafeSegment(targetProjectId) : { ok: false };
            if (pCheck.ok && pCheck.value !== '_agent_runtime') {
              return withProjectLock(lockDir, pCheck.value, () => fn(toolArgs));
            }
          }
          return fn(toolArgs);
        });
        const isError = Boolean(out && typeof out === 'object' && out.ok === false);
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: { isError, content: [{ type: 'text', text: JSON.stringify(out) }] },
        }) + '\n');
      } catch (err) {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, error: err?.message || String(err) }) }] },
        }) + '\n');
      }
    }
  };

  let lineQueue = Promise.resolve();
  rl.on('line', (line) => {
    lineQueue = lineQueue
      .then(() => handleLine(line))
      .catch((err) => {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32603, message: err?.message || String(err) },
        }) + '\n');
      });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startStdioMcp();
}
