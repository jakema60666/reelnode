import readline from 'node:readline';
import { parseEnvConfig, createJsonProjectStore, createMcpHandlers } from './core.mjs';
import { createAgentMcpHandlers } from './agentRuntime.mjs';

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
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: '2024-11-05', serverInfo: { name: 'reelnode-mcp', version: '2.4.0' }, capabilities: { tools: {} } } }) + '\n');
    return;
  }
  if (method === 'tools/list') {
    const tools = Object.keys(handlers).map((name) => ({ name, inputSchema: { type: 'object' } }));
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { tools } }) + '\n');
    return;
  }
  if (method === 'tools/call') {
    const fn = handlers[params?.name];
    if (!fn) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool: ${params?.name}` } }) + '\n');
      return;
    }
    const out = await fn(params?.arguments || {});
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(out) }] } }) + '\n');
  }
});
