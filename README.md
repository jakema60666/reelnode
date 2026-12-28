[English](README.md) | [简体中文](README.zh-CN.md)

# ReelNode

**ReelNode** is an **agent-driven AI comic-drama infinite canvas and subscription-first control plane** where external agents (**Meta Muse**, `agy`, **Codex**, **Claude**) execute production on built-in subscription quotas (zero API keys) while you watch progress live and keep sole human approval authority over every review gate.

- **Generation route**: Image generation runs on **Gemini web (Nano Banana)**; video generation runs strictly on **Google Flow** — both via subscription quotas (zero per-call API keys).
- **Execution & review**: External agents execute tasks through 39 MCP tools or the REST API; **approving or rejecting shots is strictly restricted to the human user** (anti-self-approval).
- **Current snapshot** (`main` through PR #45): `npm run doctor` **7/7**, **39 MCP tools**, **799/800 tests passing** (see [Roadmap & Honest Status](#roadmap--honest-status) for the sole existing CI-file test failure).

## Core Capabilities

### Script, Storyboard & Quality Gates
- **Novel-to-script & script-to-storyboard generation with gates**: Enforces dialogue fidelity fingerprints, conflict hooks, coverage checks, 9-field storyboard schema, pacing clocks, **C1–C41** checks, and **12 comic-drama detail continuity checks**.
- **Canonical `episode-spec.json` & semantic `STALE` diffing**: Parses Chinese/Fountain scripts, validates the canonical spec, ignores punctuation/whitespace-only edits, and scopes semantic changes (dialogue, visual, voice, or stage) to affected downstream targets.

### Reference Cards, Visual Consistency & Prompts
- **Structured reference cards & ordered `[图N]` slots**: Single-sheet four-view character cards, scene cards, and prop cards with ordered `[图N]` references and video-node thumbnail slots.
- **Tail-frame relay**: Carries the last sharp frame across consecutive shots, automatically breaking the chain on scene changes and requiring user confirmation before continuing.
- **Prompt & timing safety**: Empty-tail guard with 3-beat prompts, sensitive-expression rewrite hints, **Google Flow 8-second duration planning**, dialogue density checks, continuity validation, and locked character/scene passports.

### Post-Production, Editing & Style Packs
- **Final-cut QC**: Shell-free `ffprobe`/`ffmpeg` inspection for MP4 `ftyp` header, audio/video stream presence, duration drift, aspect ratio, black frames, and silence segments.
- **Smart rough cut & timeline editing**: Subtitle/BGM smart rough cut, timeline editor, spec-aligned trimming, scene-ordered editing packages with SRT/VTT export, and FFmpeg MP4 episode stitching (with optional 3-stem audio mix).
- **Visual studio modules**: Multi-cam grids (9-panel presets), lighting presets, character wardrobe, turnaround backfill, dual-view style packs, and a 3D director stage.

### Live Infinite Canvas & Mobile UX
- **Standalone canvas console (`reelnode-mvp.html`)**: Loads **47 frontend modules from `canvas/`** (`canvas/mvp-*.js`, `canvas/mvp-*.css`, `canvas/studio-r18.*`) with live SSE `/api/events` sync, inline human review gates, and offline demo fallback. The canvas URL stays unchanged after moving those modules into `canvas/`.
- **Node input focus & IME protection**: Guards active text fields and IME composition so typing inside nodes does not lose focus or accidentally fire canvas shortcuts.
- **Mobile four-tab workspace**: Provides **Progress / Canvas / Assets / Me** tabs plus a storyboard video preview drawer.
- **Desktop app shell**: Separate Vite/React entry (`index.html` + `src/`) packaged with **Electron 33**, `@xyflow/react`, and `electron-builder` (macOS, Windows, Linux).

### Control Plane, Reliability & Security
- **Task queue & recovery**: Atomic task claims (`409` exclusivity), lease & heartbeat renewal, generation receipt deduplication, startup self-healing recovery, and persistent export tasks.
- **Asset & usage governance**: Global asset library, revision-locked asset passports, and usage ledger modules.
- **Executor protocol & failure taxonomy**: Standardized execution lifecycle and error classification across agents and web-bridge handoffs.
- **Security hardening**: Anti-self-approval independent review gate, Electron `sandbox: true` / `contextIsolation: true` / `nodeIntegration: false`, strict CSP, `safeStorage` encryption, `assertSafeSegment` + `realpathSync` root checks, atomic temp-file + rename writes, pure `execFile` FFmpeg argv (zero shell interpolation), `escapeHtml()` DOM escaping, and fail-closed `HOST=0.0.0.0` binding requiring `REELNODE_ACCESS_TOKEN`.
- **Optional local/cloud adapter**: Includes a MiniMax H3 compute adapter (note: the MiniMax H3 Community License excludes EU, UK, South Korea, and USA territories).

## Production Pipeline

```text
Novel / Script
   │
   ▼
[ Script & Storyboard Gates ]
  Dialogue fidelity fingerprint · Conflict hook · Coverage · 9-field schema
  Pacing clock · C1–C41 rules · 12 comic-drama detail continuity checks
   │
   ▼
[ Canonical Spec & Reference Cards ]
  episode-spec.json (semantic STALE diff) · Passports
  4-view character card · Scene card · Prop card · Ordered [图N] slots
   │
   ▼
[ Prompt, Guard & Timing Planner ]
  3-beat empty-tail guard · Sensitive-expression rewrite hints
  Google Flow 8s duration planner · Dialogue density · Tail-frame relay
  (relay breaks on scene change + requires user confirmation)
   │
   ▼
[ Agent Queue & Subscription Web Handoff ]
  External agent claims task (lease + heartbeat, receipt dedup)
  Images → Gemini web (Nano Banana) | Video → Google Flow
  Semi-automatic dispatch → download / place in bridge/inbox/ → scan
   │
   ▼
[ Human Review Gate ]  ◄── Strictly human-only (anti-self-approval)
  Approve → done | Reject → re-queued to pending with feedback
   │
   ▼
[ Post-Production & Editing ]
  Smart rough cut (subtitles/BGM) · Timeline editor · Multi-cam / Lighting
  Wardrobe · Dual-view style packs · FFmpeg MP4 stitch (3-stem mix)
   │
   ▼
[ Final-Cut QC & Export ]
  ftyp / streams / drift / blackdetect / silencedetect · SRT/VTT package
```

## Project Structure

```text
reelnode-canvas/
├── reelnode-mvp.html    # Standalone infinite-canvas entry (loads 47 modules via ./canvas/...)
├── canvas/              # Canvas frontend modules (45 canvas/mvp-*.js/css + 2 canvas/studio-r18.*)
├── index.html           # Vite/React desktop app HTML entry
├── src/                 # React 18 desktop UI (components/, lib/, workers/)
│   └── core/            # 60 pure-function core engine modules (gates, prompts, relay, ledger, etc.)
├── server/              # Local HTTP/SSE/MCP backend, queue bridge, FFmpeg/QC, and adapters/
├── electron/            # Electron 33 desktop shell (main, preload, security, mcp/)
├── chrome-companion/    # Least-privilege MV3 browser companion extension (reelnode-companion)
├── tests/               # 83 unit, integration, security, FFmpeg, and regression test files
├── scripts/             # Multi-account Chrome launchers, smoke test, and verification scripts
├── bin/                 # Zero-dependency CLI (reelnode-cli.mjs)
├── build/               # Desktop packaging assets (macOS entitlements)
├── AGENTS.md            # Universal agent contract and production loop
├── CLAUDE.md            # Instructions for Claude Code
├── GEMINI.md            # Instructions for Gemini / agy
├── MUSE_SKILL.md        # Quick operational guide for Meta Muse / headless CLI
├── AGENT_RUNBOOK.md     # Detailed agent protocol, HTTP endpoints, and 39 MCP tools (EN)
├── AGENT_RUNBOOK.zh-CN.md # Detailed agent protocol, HTTP endpoints, and 39 MCP tools (ZH)
└── AGENT_MCP_SETUP.md   # Copy-ready stdio and HTTP /mcp client configs
```

## Quick Start

> Replace `<host>` with your loopback address (`localhost` or your local IP).

```bash
# 1. Install dependencies
npm install

# 2. Pre-flight environment check (expected: 7 pass, 0 warn, 0 fail)
npm run doctor

# 3. Run the test suite (expected: 800 tests, 799 pass; see Roadmap & Honest Status)
npm test

# 4. Start the local HTTP/SSE backend (default http://<host>:8787)
npm run server

# 5. Start the stdio MCP server (39 tools) in another terminal
npm run mcp

# 6. Or launch the Electron desktop app in development mode
npm run electron:dev
```

Additional commands defined in `package.json`:

```bash
npm run typecheck      # Type-check Web and Electron TypeScript configs
npm run build          # Run typecheck, Vite build, and Electron build
npm run cli -- status  # Query server status via bin/reelnode-cli.mjs
npm run dist:mac       # Package macOS .dmg / .zip
npm run dist:win       # Package Windows NSIS .exe
npm run dist:linux     # Package Linux AppImage / deb
```

Headless Docker deployment (includes `ffmpeg` and a non-root user; set `REELNODE_ACCESS_TOKEN` whenever `HOST=0.0.0.0`):

```bash
cp .env.example .env
docker compose up -d --build
curl http://<host>:8787/api/health
```

## Agent Collaboration & Review Gate

External agents (**Meta Muse**, `agy`, **Codex**, **Claude**) connect via **stdio MCP** (`npm run mcp`), **HTTP `/mcp`**, the **REST API** (`/api/agent/tasks`), or `node bin/reelnode-cli.mjs`.

- **Locked task lifecycle**: `list_pending_tasks` → `claim_task` (`409` on active lease) → `report_progress` (heartbeat + `0..100`) → `submit_asset` (validated relative path inside `projects/<projectId>/`, zero-byte/symlink guards) → `request_review`.
- **Human-only review gate**: Only the human user may approve or reject review items (`POST /api/agent/reviews/:nodeId/decision`). Agent self-approval is blocked (`403 SELF_APPROVAL_BLOCKED` / `403 HUMAN_REVIEW_REQUIRED`); rejections re-queue the task with `lastFeedback` attached for rework.
- **39 MCP tools** across Canvas & Core (7), Agent Runtime (5), Consistency Engine (4), Production Guards (4), Asset Pool & Exports (4), Director Orchestrator (4), Timeline Planner (4), Episode Renderer (2), Episode Spec IR (2), MiniMax H3 Adapter (2), and Episode QC (1). See [`AGENT_RUNBOOK.md`](AGENT_RUNBOOK.md) for the full list.
- **Multi-account browser bridge**: Uses metadata-only account slots (zero passwords, tokens, or raw cookies), isolated Chrome profile launchers (`scripts/launch-accounts.sh` / `.ps1`), and the [`reelnode-companion`](chrome-companion/README.md) MV3 extension.

## Roadmap & Honest Status

- **Semi-automatic web subscription handoff (not direct API)**: Real generation runs on web subscription quotas via handoff — you generate in the browser (Gemini web / Google Flow), download and place media into `bridge/inbox/`, and scan/collect it into ReelNode.
- **Audio & voice quality still maturing**: Voice binding, delivery/pacing warnings, and QC gates are in place, but final-cut audio quality is still being tuned.
- **No one-click fully autonomous video output**: Human review gates and browser handoff are deliberate parts of the current workflow; ReelNode does not claim unattended single-click episode generation.
- **Google Flow multi-account switching**: `?authuser=<N>` account routing on Google Flow is currently **unverified**.
- **Test suite & CI**: On `main` through PR #45, the suite has **800 tests (799 passing)**. The sole existing failure is `tests/round7.test.mjs`, which expects `.github/workflows/ci-and-release.yml` (CI workflows are deferred for now). `npm run doctor` passes **7/7**.
- **Brief evolution note**: ReelNode evolved iteratively through PR #45, culminating in the directory cleanup that moved 47 frontend files from the root directory into `canvas/` (45 `canvas/mvp-*.js/css` and 2 `canvas/studio-r18.*`) while keeping `reelnode-mvp.html` at the root with the same URL.

### Near-Term Priorities
- Improve final-cut voice/audio consistency and mixing quality.
- Smooth out semi-automatic web subscription handoff and multi-account verification on Google Flow.
- Revisit CI workflow setup once repository automation policy is finalized.

## Documentation Index

| Document | Purpose |
| --- | --- |
| [`AGENTS.md`](AGENTS.md) | Universal agent contract, canonical loop, and safety gates |
| [`CLAUDE.md`](CLAUDE.md) | Repository conventions for Claude Code |
| [`GEMINI.md`](GEMINI.md) | Repository conventions for Gemini / `agy` |
| [`AGENT_RUNBOOK.md`](AGENT_RUNBOOK.md) / [`AGENT_RUNBOOK.zh-CN.md`](AGENT_RUNBOOK.zh-CN.md) | Live task protocol, HTTP endpoints, and all 39 MCP tools |
| [`AGENT_MCP_SETUP.md`](AGENT_MCP_SETUP.md) | Copy-ready stdio and HTTP `/mcp` configuration snippets |
| [`MUSE_SKILL.md`](MUSE_SKILL.md) | Headless Linux / Meta Muse CLI and MCP quick guide |
| [`chrome-companion/README.md`](chrome-companion/README.md) / [`chrome-companion/README.zh-CN.md`](chrome-companion/README.zh-CN.md) | Least-privilege MV3 browser companion extension guide |
| [`LICENSE`](LICENSE) | MIT license |
