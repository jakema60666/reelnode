[English](AGENT_RUNBOOK.md) | [简体中文](AGENT_RUNBOOK.zh-CN.md)

# ReelNode Agent Runbook (Subscription-First Live Studio)

Drop-in operating guide for **Meta Muse**, `agy`, **Codex**, and **Claude** to drive the ReelNode infinite-canvas video studio using their **built-in subscription capabilities** (zero per-call API fees) while the user monitors every node live and approves key review gates.

> Note: Replace `<host>` in the examples below with your loopback host (`localhost` or your local IP).

## 0. Pre-Flight Check
Before connecting an Agent or starting a batch render, run:

```bash
node server/doctor.mjs   # or: npm run doctor
```

This verifies Node.js (>= 18), `DATA_DIR` writability, `ffmpeg`/`ffprobe` availability, server port availability, `chrome-companion/manifest.json` validity, core module imports, and all **39 MCP tool schemas**.

## 1. Core Loop
1. **List pending tasks**: `GET /api/agent/tasks?status=pending` or MCP tool `list_pending_tasks`.
2. **Claim atomically**: `POST /api/agent/tasks/:taskId/claim` with `{ "agentId": "muse-1", "leaseSec": 300 }` or MCP tool `claim_task`. Returns `409` if already claimed.
3. **Report live progress**: `POST /api/agent/tasks/:taskId/progress` with `{ "agentId": "muse-1", "percent": 65, "stage": "generating", "message": "Rendering keyframe..." }` or MCP tool `report_progress`. `percent` must be `0..100`.
4. **Submit generated asset**: Save the file under `projects/<projectId>/bridge/inbox/` (or `projects/<projectId>/media/`), then call `POST /api/agent/tasks/:taskId/submit` with `{ "agentId": "muse-1", "filePath": "bridge/inbox/<filename>", "mediaType": "video" }` or MCP tool `submit_asset`.
   - Path traversal, absolute paths, symlink escapes, disallowed extensions, and 0-byte files are rejected.
   - If the node or task has `requireReview: true`, the task parks at `awaiting_review` instead of `done`.
5. **Request explicit human review** (optional): `POST /api/agent/tasks/:taskId/review` with `{ "agentId": "muse-1", "summary": "Key lighting adjusted" }` or MCP tool `request_review`.
6. **Handle human decisions**: The user approves or rejects in the UI (calling `POST /api/agent/reviews/:nodeId/decision` with `{ "decision": "approve" | "reject", "feedback": "..." }`).
   - `approve` transitions the task to `done`.
   - `reject` re-queues the task to `pending` with `lastFeedback` attached so the next poll picks it up for rework.
7. **Preview & stitch episode MP4**: Call `POST /api/exports/render-plan` (or `render_plan_preview`) to inspect safe FFmpeg argv, then `POST /api/exports/render-mp4` (or `render_episode_mp4`) to produce a verified MP4 (`ftyp` header + `sha256`).
   - Omit `clips` (and `timeline.json`) to auto-collect approved active video takes (`agentStatus === 'done'` or `lastReviewDecision === 'approve'`, excluding `reject`, `awaiting_review`, and non-video takes) in `timelineOrder` / node order. Returns `400 NO_CLIPS_OR_TIMELINE` if none exist.
   - Pass explicit `clips: [{ "filePath": "bridge/inbox/<filename>" }]` to override auto-collection or stitch specific files.

## 2. Key HTTP Endpoints (Auth Required)
Pass `Authorization: Bearer <REELNODE_ACCESS_TOKEN>` (or `X-Reelnode-Token`) when configured. Base URL: `http://<host>:8787`.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/agent/tasks?status=&projectId=` | List tasks |
| `POST` | `/api/agent/tasks` | Create / enqueue a new node task |
| `POST` | `/api/agent/tasks/seed` | Seed pending tasks from project nodes |
| `POST` | `/api/agent/tasks/:taskId/claim` | Atomically claim a pending task (`409` on active lease) |
| `POST` | `/api/agent/tasks/:taskId/progress` | Report `0..100` progress & stage |
| `POST` | `/api/agent/tasks/:taskId/submit` | Validate file and attach take to node |
| `POST` | `/api/agent/tasks/:taskId/review` | Park task at Human-in-the-Loop review gate |
| `POST` | `/api/agent/reviews/:nodeId/decision` | Approve (`done`) or reject (`pending` + feedback) |
| `GET` | `/api/agent/events?limit=200` | Read recent action log ring buffer |
| `GET` | `/api/events?projectId=` | Live SSE stream |
| `POST` | `/api/exports/editing-package` | Export scene-ordered editing package + SRT/VTT |
| `POST` | `/api/exports/render-plan` | Preview validated FFmpeg episode stitch plan |
| `POST` | `/api/exports/render-mp4` | Render verified MP4 episode via shell-free `execFile` |
| `GET/POST` | `/api/episode-spec` | Read or upsert canonical `episode-spec.json` with field-level `STALE` diff (R22) |
| `POST` | `/api/episode-spec/parse-script` | Parse Chinese/Fountain script text into an `episode-spec` draft (R22) |
| `POST` | `/api/h3/profile` | Recommend MiniMax H3 VRAM/platform compute profile + regional license notice (R23) |
| `POST` | `/api/h3/compile` | Compile `t2va`/`i2va`/`fl2va`/`ref2va` H3 job spec (`4–15 s`, `24 fps`) (R23) |
| `POST` | `/api/h3/health` | Safely probe H3 worker `/health` or ComfyUI `/system_stats` (R23) |
| `POST` | `/api/production/release` | Explicitly release a stuck `in_flight` shot lock with optional `reason` (R28) |

## 3. All 39 MCP Tools (stdio & HTTP `/mcp`)
- **Canvas & Core (7)**: `canvas_get_graph`, `canvas_add_nodes`, `canvas_connect_edges`, `script_upsert_shots`, `workflow_run_batch`, `take_select`, `export_render_mp4`
  - Contract: `canvas_get_graph` returns a SHA-256 `revision`; canvas writes accept `expectedRevision` (409 `CANVAS_REVISION_CONFLICT` on mismatch) and `idempotencyKey` (same key+args replays the stored result, different args 409). `workflow_run_batch` requires explicit `nodeIds` or `all:true`. Upstream edits propagate downstream `stale` marks with reason; never auto-rerun stale nodes.
- **Agent Runtime (5)**: `list_pending_tasks`, `claim_task`, `report_progress`, `submit_asset`, `request_review`
- **Consistency Engine R13 (4)**: `consistency_upsert_passport`, `consistency_compile_shot`, `consistency_evaluate_qa`, `consistency_presets`
- **Production Guards R14 (4)**: `production_preflight`, `production_record_draft`, `production_keep_draft`, `production_recover_tasks`
- **Asset Pool & Exports R15 (4)**: `asset_register`, `asset_list`, `asset_mark_used`, `export_editing_package`
- **Director Orchestrator R16 (4)**: `orchestrator_set_brief`, `orchestrator_estimate_eta`, `orchestrator_select_candidate`, `orchestrator_validate_dag`
- **Timeline Planner R17 (4)**: `timeline_slice_windows`, `timeline_three_pass_prompt`, `timeline_build_json`, `timeline_check_toolchain`
- **Episode Renderer R19 (2)**: `render_episode_mp4`, `render_plan_preview`
- **Episode Spec IR R22 (2)**: `episode_spec_upsert`, `episode_spec_diff`
- **MiniMax H3 Adapter R23 (2)**: `h3_recommend_profile`, `h3_compile_job`
- **Episode QC R34 (1)**: `episode_qc_check`

## 4. Security Rules for Agents
- Never write passwords, raw cookies, or API tokens into task payloads, prompts, or project JSON.
- Always submit relative paths inside `projects/<projectId>/`.
- Respect `awaiting_review` gates and wait for user approval before moving to dependent export steps.
- Note the MiniMax H3 Community License excludes EU, UK, South Korea, and USA territories (`POST /api/h3/profile` returns a non-blocking regional reminder).
- Rounds 29–30 add non-blocking `DIALOGUE_TOO_FAST_SWALLOW_RISK` (`> 4` CJK chars/sec), `<Audio 1>`, and `LOCAL_768P_UPSCALE_RECOMMENDED` warnings (returned by `episode_spec_upsert` and H3/spec validators), plus `voiceMode` (`native | vc_convert | tts_lipsync`), `refAudioPath`, and optional 3-stem FFmpeg `amix` (`dialogueStemPath`, `ambienceStemPath`, `bgmPath` + volumes) on `render_episode_mp4` and `render_plan_preview`.
- `flow-veo-web` dispatch is a **semi-automatic dispatch + watch-folder handoff**: generate in the browser, download, rename/place the file into `bridge/inbox/`, then scan. `?authuser=<N>` account switching on Google Flow is currently **unverified**.
