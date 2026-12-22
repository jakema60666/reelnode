import readline from 'node:readline';
import { parseEnvConfig, createJsonProjectStore, createMcpHandlers } from './core.mjs';
import { createAgentMcpHandlers } from './agentRuntime.mjs';

export const MCP_TOOL_SCHEMAS = {
  canvas_get_graph: {
    type: 'object',
    properties: { projectId: { type: 'string' } },
  },
  canvas_add_nodes: {
    type: 'object',
    properties: { projectId: { type: 'string' }, nodes: { type: 'array' } },
    required: ['nodes'],
  },
  canvas_connect_edges: {
    type: 'object',
    properties: { projectId: { type: 'string' }, edges: { type: 'array' } },
    required: ['edges'],
  },
  script_upsert_shots: {
    type: 'object',
    properties: { projectId: { type: 'string' }, nodeId: { type: 'string' }, shots: { type: 'array' } },
    required: ['shots'],
  },
  workflow_run_batch: {
    type: 'object',
    properties: { projectId: { type: 'string' } },
  },
  take_select: {
    type: 'object',
    properties: { projectId: { type: 'string' }, nodeId: { type: 'string' }, takeId: { type: 'string' } },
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
};

function startStdioMcp() {
  const config = parseEnvConfig(process.env);
  const store = createJsonProjectStore(config.dataDir);
  const handlers = {
    ...createMcpHandlers(store),
    ...createAgentMcpHandlers(config.dataDir, store),
  };

  const rl = readline.createInterface({ input: process.stdin, terminal: false });

  rl.on('line', async (line) => {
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
        const out = await fn(params?.arguments || {});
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
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startStdioMcp();
}
