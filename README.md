[English](README.md) | [简体中文](README.zh-CN.md)

# ReelNode

**ReelNode** is an **Agent-Driven Live Visual Studio & Subscription-First Control Plane** built with **Electron 33, React 18, Vite 5, TypeScript, `@xyflow/react`, `electron-builder`, and FFmpeg**.

Let **Meta Muse**, `agy`, **Codex**, or **Claude** drive the entire AI video pipeline using their **built-in subscription capabilities** (zero per-call API fees) while you watch every node update live on the infinite canvas and approve key **Human-in-the-Loop** review gates. BYOK Google Gemini (`Veo`, `Google Flow Omni`, `Imagen`, `Gemini TTS`, and `Lyria` slot) remains supported as an optional fallback.

## Highlights
- **Agent Autonomous Execution Protocol**: Locked task lifecycle endpoints (`/api/agent/tasks`, `claim` with `409` exclusivity, `progress`, `submit` with `realpathSync` + 0-byte checks, `review`, `reviews/:nodeId/decision`, `events` ring buffer) plus matching MCP tools and live SSE events. See [`AGENT_RUNBOOK.md`](AGENT_RUNBOOK.md).
- **Modular Live Canvas Observer (`reelnode-mvp.html`)**: Split into clean standalone modules — `mvp-styles.css`, `mvp-core.js`, `mvp-render.js`, `mvp-nodes.js`, `mvp-inspector.js`, `mvp-r3-tools.js`, `mvp-events.js`, plus the Round 18 Studio Inspector (`studio-r18.css`, `studio-r18.js`) — with infinite canvas drag/zoom, SSE `/api/events` sync, `escapeHtml()` XSS guards, inline approve/reject review gates, and offline demo fallback. Note: `index.html` is the Vite/React desktop app entry (`/src/main.tsx`), while `reelnode-mvp.html` is the standalone infinite-canvas console served by the local backend.
- **Multi-Account Web Subscription Bridge**: Metadata-only account slots (zero passwords, tokens, or raw cookies), `/u/<N>` and `?authuser=<N>` URL routing, `least-dispatched` batch dispatch, isolated Chrome profile launchers (`scripts/launch-accounts.sh` / `.ps1`), and the least-privilege [`reelnode-companion`](chrome-companion/README.md) MV3 extension. Note: `flow-veo-web` is a **semi-automatic dispatch + watch-folder handoff** (the user generates in the browser, downloads the file, renames/places it into `bridge/inbox/`, and runs scan), and `?authuser=<N>` account switching on Google Flow is currently **unverified**.
- **Security & Electron Hardening**: `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, strict CSP, `safeStorage` key encryption, path-traversal-safe `reelnode-media://` protocol with HTTP `Range`, and fail-closed `HOST=0.0.0.0` binding requiring `REELNODE_ACCESS_TOKEN`.
- **Cross-Platform Packaging**: Supports macOS (`arm64`/`x64`, `dmg`/`zip`), Windows (`nsis`, `x64`), and Linux (`AppImage`/`deb`, `x64`/`arm64`) with bundled `ffmpeg-static` / `ffprobe-static`.

## Production Pipeline Modules (Rounds 13–32)
- **Round 13 — Character & Scene Consistency Engine** (`server/consistencyEngine.mjs`): Locked character/scene passports, deterministic identity blocks, SCAM prompt compilation, `@ImageN` reference pack ordering, turnaround/anchor-grid presets, and Continuity QA checklist gates.
- **Round 14 — Production Guards** (`server/productionGuards.mjs`): Preflight submission checks, Drafts → Keep isolation with project aspect-ratio locking, dependent `STALE` cascading on passport edits, in-flight task reconciliation, and media header integrity checks.
- **Round 15 — Shared Asset Pool & Scene Editing Package** (`server/assetPool.mjs`): Revision-locked shared asset registry (`409 ASSET_IN_USE` delete guard), SRT/VTT formatters, and scene-ordered editing package exports (`POST /api/exports/editing-package`).
- **Round 16 — Director Orchestrator** (`server/directorOrchestrator.mjs`): Brief First Gate quota enforcement, bucketed p50/p90 duration ETA estimator, deterministic candidate selector, and camera DAG cycle/reference validation.
- **Round 17 — Timeline Planner** (`server/timelinePlanner.mjs`): Model-adapted duration slicing with per-window local beat distribution, three-pass prompt compiler, BPM beat alignment, deterministic `timeline.json` checksums, and safe `ffmpeg`/`ffprobe` probing.
- **Round 19 — One-Click FFmpeg MP4 Episode Stitcher** (`server/episodeRenderer.mjs`): Shell-free `execFile` argv builder (`9:16`, `16:9`, `1:1`, `3:4`), fps/`yuv420p` normalization, optional BGM mixing (`-shortest` or explicit `-t`), `soft` (`mov_text`) or `burn` subtitle modes, strict project-root/symlink/0-byte guards, atomic output promotion, `ftyp` header & `sha256` verification (`POST /api/exports/render-plan`, `POST /api/exports/render-mp4`).
- **Round 22 — Canonical `episode-spec.json` & Semantic `STALE` Diff** (`server/episodeSpec.mjs`): Pure-JS Chinese/Fountain parser, canonical v1.0 validator, atomic persistence, and field-level semantic diffing that ignores whitespace/punctuation-only edits while scoping dialogue/visual/stage/voice changes to affected downstream targets (`GET/POST /api/episode-spec`, `POST /api/episode-spec/parse-script`).
- **Round 23 — MiniMax H3 Local & Cloud Compute Adapter** (`server/minimaxH3Adapter.mjs`): VRAM/platform profile selector (`8gb`, `12-16gb`, `24gb`, `48gb+`, `datacenter`, `apple_silicon`), `FL2VA`/`Ref2VA` job compiler (`4–15 s`, `24 fps`, `[background_audio]`), safe endpoint health probe (`POST /api/h3/profile`, `POST /api/h3/compile`, `POST /api/h3/health`), and non-blocking regional license notice (MiniMax H3 Community License excludes EU, UK, South Korea, and USA territories).
- **Rounds 28–31 — Lock Release, Pacing Guards & Cloud Voice Consistency**: Explicit `in_flight` shot lock release (`POST /api/production/release`, `releaseInFlightShot`); non-blocking `DIALOGUE_TOO_FAST_SWALLOW_RISK` (`> 4` CJK chars/sec), `<Audio 1>` voice-lock slot guidance, and `LOCAL_768P_UPSCALE_RECOMMENDED` warnings (preserved across `episode_spec_upsert`); speaker-scoped `voiceMode` (`native | vc_convert | tts_lipsync`) & `refAudioPath` `STALE` diffing; and optional 3-stem FFmpeg `amix` (`dialogueStemPath`, `ambienceStemPath`, `bgmPath` + volumes) exposed in MCP and the Studio Export controls.
- **Round 32 — Release, Concurrency & Stitch Hardening**: Idempotent `releaseInFlightShot`, an `expectedRevision` concurrent write lock stress test, and a 20-shot mixed-media FFmpeg stitch regression test.

## Quick Start (Desktop & Tests)
```bash
npm install
npm test            # 154/154 passing unit, integration, security, FFmpeg & companion tests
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
npm run mcp             # Start stdio MCP server (39 tools across canvas, agent, R13–R23)
node bin/reelnode-cli.mjs status
```

**39 MCP Tools**:
- Canvas & Core (7): `canvas_get_graph`, `canvas_add_nodes`, `canvas_connect_edges`, `script_upsert_shots`, `workflow_run_batch`, `take_select`, `export_render_mp4`
- Agent Protocol (5): `list_pending_tasks`, `claim_task`, `report_progress`, `submit_asset`, `request_review`
- Consistency Engine R13 (4): `consistency_upsert_passport`, `consistency_compile_shot`, `consistency_evaluate_qa`, `consistency_presets`
- Production Guards R14 (4): `production_preflight`, `production_record_draft`, `production_keep_draft`, `production_recover_tasks`
- Asset Pool & Export R15 (4): `asset_register`, `asset_list`, `asset_mark_used`, `export_editing_package`
- Director Orchestrator R16 (4): `orchestrator_set_brief`, `orchestrator_estimate_eta`, `orchestrator_select_candidate`, `orchestrator_validate_dag`
- Timeline Planner R17 (4): `timeline_slice_windows`, `timeline_three_pass_prompt`, `timeline_build_json`, `timeline_check_toolchain`
- Episode Renderer R19 (2): `render_episode_mp4`, `render_plan_preview`
- Episode Spec IR R22 (2): `episode_spec_upsert`, `episode_spec_diff`
- MiniMax H3 Adapter R23 (2): `h3_recommend_profile`, `h3_compile_job`

Docker deployment (includes `ffmpeg` and a non-root user):

```bash
docker compose up -d --build
curl http://<host>:8787/api/health
```

See [`AGENT_RUNBOOK.md`](AGENT_RUNBOOK.md) for the live Agent protocol, `MUSE_SKILL.md` for workflows, and [`chrome-companion/README.md`](chrome-companion/README.md) for the MV3 browser companion extension.
