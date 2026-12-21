# ReelNode — Muse / Agent 操作指南

当你在 Ubuntu Linux 云电脑上运行 **ReelNode** 时，无需桌面 GUI 或 Electron，直接通过 **CLI**、**stdio MCP** 或 **HTTP MCP (`POST /mcp`)** 编排无限画布、管理分镜并导出视频。

## 1. 启动无头服务

```bash
cp .env.example .env
# 在 .env 中填入 GEMINI_API_KEY（若留空则自动使用本地演示模式）
npm run server
# 默认监听 http://127.0.0.1:8787，健康检查：curl http://127.0.0.1:8787/api/health
```

> 若通过 `HOST=0.0.0.0` 对外暴露服务，**必须**设置 `REELNODE_ACCESS_TOKEN`，否则服务端将 fail-closed 拒绝启动。

## 2. 使用 zero-dependency CLI（推荐 Shell 自动化）

```bash
node bin/reelnode-cli.mjs status
node bin/reelnode-cli.mjs project create demo-film
node bin/reelnode-cli.mjs graph get demo-film
node bin/reelnode-cli.mjs shot add demo-film "赛博雨夜高架桥俯拍"
node bin/reelnode-cli.mjs cost estimate demo-film
node bin/reelnode-cli.mjs export mp4 demo-film ./output.mp4
```

## 3. 接入 MCP（7 个共享核心工具）

- **stdio MCP**：在 Muse / `agy` / Claude / Codex 的 MCP 配置中添加：
  `{ "command": "node", "args": ["server/mcp.mjs"], "env": { "DATA_DIR": "/data" } }`
- **HTTP MCP**：向 `POST http://127.0.0.1:8787/mcp` 发送 `{ "tool": "canvas_get_graph", "params": { "projectId": "demo-film" } }`（开启鉴权时附加 `Authorization: Bearer $REELNODE_ACCESS_TOKEN`）。

可用工具：`canvas_get_graph`、`canvas_add_nodes`、`canvas_connect_edges`、`script_upsert_shots`、`workflow_run_batch`、`take_select`、`export_render_mp4`。
