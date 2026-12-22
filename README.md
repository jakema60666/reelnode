[English](README.md) | [简体中文](README.zh-CN.md)

# ReelNode

**ReelNode** is an **Agent-Driven Live Visual Studio & Subscription-First Control Plane** built with **Electron 33, React 18, Vite 5, TypeScript, `@xyflow/react`, `electron-builder`, and FFmpeg Static**.

Let **Meta Muse**, `agy`, **Codex**, or **Claude** drive the entire AI video pipeline using their **built-in subscription capabilities** (zero per-call API fees) while you watch every node update live on the infinite canvas and approve key **Human-in-the-Loop** review gates. BYOK Google Gemini (`Veo`, `Google Flow Omni`, `Imagen`, `Gemini TTS`, and `Lyria` slot) remains supported as an optional fallback.

## Highlights
- **Agent Autonomous Execution Protocol**: Locked task lifecycle endpoints (`/api/agent/tasks`, `claim` with `409` exclusivity, `progress`, `submit` with `realpathSync` + 0-byte checks, `review`, `reviews/:nodeId/decision`, `events` ring buffer) plus matching MCP tools (`list_pending_tasks`, `claim_task`, `report_progress`, `submit_asset`, `request_review`) and live SSE events. See [`AGENT_RUNBOOK.md`](AGENT_RUNBOOK.md).
- **Live Canvas Observer (`reelnode-mvp.html`)**: Per-node Agent status badges and progress bars (`待领取`, `Muse 生成中 · 65%`, `待审片`, `已入轨`), **「需我确认」** review gate toggles, inline approve/reject with feedback, collapsible bottom action log bar, and an offline **Simulate Muse Takeover** demo button.
- **Multi-Account Web Subscription Bridge**: Metadata-only account slots (zero passwords, tokens, or raw cookies), `/u/<N>` and `?authuser=<N>` URL routing, `least-dispatched` batch dispatch, isolated Chrome profile launchers (`scripts/launch-accounts.sh` / `.ps1`), and the least-privilege [`reelnode-companion`](chrome-companion/README.md) MV3 extension.
- **Security & Electron Hardening**: `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, strict CSP, `safeStorage` key encryption, path-traversal-safe `reelnode-media://` protocol with HTTP `Range`, and fail-closed `HOST=0.0.0.0` binding requiring `REELNODE_ACCESS_TOKEN`.
- **Cross-Platform Packaging**: Supports macOS (`arm64`/`x64`, `dmg`/`zip`), Windows (`nsis`, `x64`), and Linux (`AppImage`/`deb`, `x64`/`arm64`) with bundled `ffmpeg-static` / `ffprobe-static`.

## Quick Start (Desktop & Tests)
```bash
npm install
npm test            # Run unit, integration, agent-runtime, stress, and companion tests
npm run typecheck   # Type-check Web and Electron TypeScript configs
npm run build       # Build dist/ and dist-electron/
npm run electron:dev
npm run dist:mac    # macOS .dmg / .zip
npm run dist:win    # Windows NSIS .exe
npm run dist:linux  # Linux AppImage / deb
```

## Headless Server / Docker / MCP Usage
Run ReelNode without Electron or a desktop GUI on Ubuntu or Docker and drive it via **Meta Muse**, `agy`, Claude, or Codex:

> Note: Replace `<host>` in the examples below with your loopback host (`localhost` or your local IP).

```bash
cp .env.example .env
# Optionally set GEMINI_API_KEY; if using HOST=0.0.0.0, REELNODE_ACCESS_TOKEN is required (fail-closed)
npm run server          # Start HTTP server (default http://<host>:8787)
npm run mcp             # Start stdio MCP server (12 tools: 7 canvas + 5 agent)
node bin/reelnode-cli.mjs status
```

Docker deployment (includes `ffmpeg` and a non-root user):

```bash
docker compose up -d --build
curl http://<host>:8787/api/health
```

See [`AGENT_RUNBOOK.md`](AGENT_RUNBOOK.md) for the live Agent protocol, `MUSE_SKILL.md` for workflows, and [`chrome-companion/README.md`](chrome-companion/README.md) for the MV3 browser companion extension.
