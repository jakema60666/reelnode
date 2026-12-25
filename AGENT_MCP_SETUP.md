# AGENT_MCP_SETUP.md — Connect Any Agent to ReelNode MCP (39 Tools)

Copy-ready configurations to connect **Codex**, **Claude Code**, **Gemini / agy**, **Meta Muse**, or any generic MCP client to ReelNode's **39 MCP tools**.

> Note: Replace `<host>` with your loopback host (`localhost` or your local IP) and `<repo-root>` with the absolute path to `reelnode-desktop`.

## 1. Pre-Flight Check
```bash
npm run doctor
# Verifies Node >= 18, DATA_DIR, ffmpeg/ffprobe, port, MV3 manifest, and 39 MCP tool schemas
```

## 2. Codex CLI (`~/.codex/config.toml`)
```toml
[mcp_servers.reelnode]
command = "node"
args = ["<repo-root>/server/mcp.mjs"]
env = { DATA_DIR = "<repo-root>/data" }
```

## 3. Claude Code (`~/.claude.json` or `.mcp.json`)
```json
{
  "mcpServers": {
    "reelnode": {
      "command": "node",
      "args": ["<repo-root>/server/mcp.mjs"],
      "env": {
        "DATA_DIR": "<repo-root>/data"
      }
    }
  }
}
```

## 4. Gemini CLI / agy (`settings.json`)
```json
{
  "mcpServers": {
    "reelnode": {
      "command": "node",
      "args": ["<repo-root>/server/mcp.mjs"],
      "env": {
        "DATA_DIR": "<repo-root>/data"
      }
    }
  }
}
```

## 5. Generic HTTP MCP Bridge (`http://<host>:8787/mcp`)
Start the HTTP server (`npm run server`), then call tools directly:

```bash
curl -sS -X POST http://<host>:8787/mcp \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <REELNODE_ACCESS_TOKEN>" \
  -d '{"tool":"timeline_check_toolchain","params":{}}'
```

## 6. Quick Smoke-Check (`tools/list` expecting 39 tools)
```bash
printf '%s\n%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | node server/mcp.mjs \
  | tail -n 1 \
  | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log('MCP tool count:', d.result.tools.length);"
```

Expected output: `MCP tool count: 39`.

See [`AGENT_RUNBOOK.md`](AGENT_RUNBOOK.md) (or [`AGENT_RUNBOOK.zh-CN.md`](AGENT_RUNBOOK.zh-CN.md)) for the full list of 39 tools (including R22 `episode_spec_upsert` with `warnings` pass-through and `episode_spec_diff`, R23 `h3_recommend_profile` / `h3_compile_job`, and R30 optional 3-stem `dialogueStemPath` / `ambienceStemPath` / `bgmPath` props on `render_episode_mp4` & `render_plan_preview`).
