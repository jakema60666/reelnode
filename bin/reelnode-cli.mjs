#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { parseEnvConfig, createJsonProjectStore, createMcpHandlers, detectSystemBinary } from '../server/core.mjs';
import { runHeadlessPipeline } from '../server/pipeline.mjs';

export function parseCliArgs(argv) {
  const [group = 'status', sub = '', arg1 = '', arg2 = ''] = argv;
  const dryRun = argv.includes('--dry-run');
  const budgetIdx = argv.indexOf('--budget');
  const budgetUsd = budgetIdx >= 0 && argv[budgetIdx + 1] ? Number(argv[budgetIdx + 1]) : 10;
  return { group, sub, arg1, arg2, dryRun, budgetUsd };
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const config = parseEnvConfig(process.env);
  const store = createJsonProjectStore(config.dataDir);
  const handlers = createMcpHandlers(store);

  if (args.group === 'status') {
    console.log(JSON.stringify({ ok: true, dataDir: config.dataDir, hasGeminiKey: config.hasGeminiKey, ffmpeg: detectSystemBinary('ffmpeg'), projects: store.list() }, null, 2));
  } else if (args.group === 'run-pipeline') {
    const projectId = (args.sub && !args.sub.startsWith('--')) ? args.sub : 'default';
    const proj = store.get(projectId);
    const out = await runHeadlessPipeline(proj, { dryRun: args.dryRun, budgetUsd: args.budgetUsd });
    console.log(JSON.stringify(out, null, 2));
    if (!out.ok) process.exit(1);
  } else if (args.group === 'project' && args.sub === 'create') {
    const id = args.arg1 || 'default';
    store.save(id, { version: '2.3.0', revision: 1, nodes: [], edges: [], timelineOrder: [] });
    console.log(JSON.stringify({ ok: true, projectId: id }));
  } else if (args.group === 'graph' && args.sub === 'get') {
    console.log(JSON.stringify(handlers.canvas_get_graph({ projectId: args.arg1 || 'default' }), null, 2));
  } else if (args.group === 'shot' && args.sub === 'add') {
    console.log(JSON.stringify(handlers.script_upsert_shots({ projectId: args.arg1 || 'default', shots: [{ num: '01', size: 'MS', move: 'push', duration: 4, imgPrompt: args.arg2 || '新分镜画面' }] }), null, 2));
  } else if (args.group === 'cost' && args.sub === 'estimate') {
    console.log(JSON.stringify(handlers.workflow_run_batch({ projectId: args.arg1 || 'default', all: true }), null, 2));
  } else if (args.group === 'export' && args.sub === 'mp4') {
    console.log(JSON.stringify(handlers.export_render_mp4({ projectId: args.arg1 || 'default', outputPath: args.arg2 || 'output.mp4', clips: [] }), null, 2));
  } else {
    console.log('用法: node bin/reelnode-cli.mjs <status | run-pipeline [id] [--dry-run] [--budget 10] | project create <id> | graph get <id> | shot add <id> <prompt> | cost estimate <id> | export mp4 <id> <out>>');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
