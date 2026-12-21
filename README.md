[English](README.md) | [简体中文](README.zh-CN.md)

# ReelNode

**ReelNode** is a cross-platform, node-based AI video creation studio built with **Electron 33, React 18, Vite 5, TypeScript, `@xyflow/react`, `electron-builder`, and FFmpeg Static**. It supports zero-API-key **Web Subscription Bridge Mode** (with multi-Google-account slot switching and a Manifest V3 browser companion extension) as well as **BYOK Google Gemini** (`Veo`, `Google Flow Omni`, `Imagen`, `Gemini TTS`, and `Lyria` slot) and a built-in **MCP server** for driving the canvas from `agy`, Claude, or Codex.

## Security & Architecture
- **Split TypeScript configs**: `tsconfig.web.json` (ESM bundler) and `tsconfig.electron.json` (CJS `preload.cjs` / `main.cjs`).
- **Electron hardening**: `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, strict CSP, `will-navigate` / `setWindowOpenHandler` guards, and a path-traversal-safe `reelnode-media://` custom protocol with HTTP `Range` support.
- **Key isolation & proxy**: API keys are encrypted via main-process `safeStorage` and attached via the `x-goog-api-key` header in main-process IPC (`ai:request`); plaintext keys are never returned to the renderer.
- **Multi-account Web Bridge**: Account slots store metadata only (zero passwords, tokens, or raw cookies), route Gemini Web URLs with `/u/<N>` and Flow URLs with `?authuser=<N>`, and support least-dispatched batch dispatch (`POST /api/bridge/dispatch-batch`) plus isolated Chrome profile launchers (`scripts/launch-accounts.sh` / `.ps1`).
- **Cross-platform packaging**: Supports macOS (`arm64`/`x64`, `dmg`/`zip`), Windows (`nsis`, `x64`), and Linux (`AppImage`/`deb`, `x64`/`arm64`) with bundled `ffmpeg-static` / `ffprobe-static` via `asarUnpack`.

## Quick Start (Desktop & Tests)
```bash
npm install
npm test            # Run unit, integration, stress, and companion tests
npm run typecheck   # Type-check Web and Electron TypeScript configs
npm run build       # Build dist/ and dist-electron/
npm run electron:dev
npm run dist:mac    # macOS .dmg / .zip
npm run dist:win    # Windows NSIS .exe
npm run dist:linux  # Linux AppImage / deb
```

## Headless Server / Docker / MCP Usage
Run ReelNode without Electron or a desktop GUI on Ubuntu or Docker and drive it via **Muse**, `agy`, Claude, or Codex:

> Note: Replace `<host>` in the examples below with your loopback host (`localhost` or your local IP).

```bash
cp .env.example .env
# Optionally set GEMINI_API_KEY; if using HOST=0.0.0.0, REELNODE_ACCESS_TOKEN is required (fail-closed)
npm run server          # Start HTTP server (default http://<host>:8787)
npm run mcp             # Start stdio MCP server (7 canvas tools)
node bin/reelnode-cli.mjs status
```

Docker deployment (includes `ffmpeg` and a non-root user):

```bash
docker compose up -d --build
curl http://<host>:8787/api/health
```

See `MUSE_SKILL.md` for agent workflows and `chrome-companion/README.md` for the MV3 browser companion extension.
