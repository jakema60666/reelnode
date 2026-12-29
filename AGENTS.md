# AGENTS.md — ReelNode Agent Contract & Quick-Start Guide

Universal handoff guide for **Codex**, **Meta Muse**, **Claude Code**, **Gemini / agy**, and any MCP-capable agent working inside **ReelNode** (`reelnode-desktop`).

## 1. What This Repo Is
**ReelNode** is a **subscription-first, agent-driven live visual AI video studio**. External agents drive generation, consistency checks, asset management, and FFmpeg MP4 stitching via **39 MCP tools** (stdio or HTTP `/mcp`) or the REST API while humans watch progress live on the infinite canvas (`reelnode-mvp.html`) and approve key review gates.

## 2. First-Step Verification
Run these before starting edits or dispatching jobs:

```bash
npm run doctor      # node server/doctor.mjs (Node >= 18, DATA_DIR, ffmpeg/ffprobe, port, MV3 manifest, 39 MCP tools)
node --test tests/*.test.mjs chrome-companion/validate.test.mjs   # Expected: 154/154 passing
```

Start services:
- HTTP server: `npm run server` (default `http://<host>:8787`, fail-closed auth when bound to `0.0.0.0` via `REELNODE_ACCESS_TOKEN`).
- stdio MCP server: `npm run mcp` (`node server/mcp.mjs`, **39 tools**).

## 3. Canonical Production Loop
1. **Brief First Gate (R16)**: Record approved brief & quotas via `orchestrator_set_brief` / `POST /api/orchestrator/brief`. Do not exceed `maxImages` / `maxVideos` or use disallowed models.
2. **Passport & Master Anchor (R13)**: Upsert locked character/scene passports (`consistency_upsert_passport`) and compile deterministic SCAM prompts + `@Image1..@Image5` reference packs (`consistency_compile_shot`).
3. **Window Slicing & 3-Pass Prompt (R17)**: Slice shots to native model duration limits (`timeline_slice_windows`) and separate identity anchors from motion beats (`timeline_three_pass_prompt`).
4. **Preflight Guard (R14)**: Run `production_preflight` / `POST /api/production/preflight` before submitting generation jobs.
5. **Drafts → Keep Isolation (R14)**: Record outputs via `production_record_draft` and promote only approved takes via `production_keep_draft` (preserves history and locks project aspect ratio).
6. **Last-Frame Carry & Continuity QA (R13)**: Extract last sharp frame (`POST /api/media/extract-last-frame`) and verify continuity against the **master anchor** (`consistency_evaluate_qa`), never solely against a drifting previous take.
7. **Timeline & Scene Editing Package (R15 / R17)**: Build deterministic `timeline.json` (`timeline_build_json`), register shared assets (`asset_register` / `asset_mark_used`), and export scene-ordered editing packages + SRT/VTT (`export_editing_package`).
8. **One-Click MP4 Stitch (R19)**: Preview safe argv (`render_plan_preview` / `POST /api/exports/render-plan`), then render verified MP4 with `ftyp` header & `sha256` (`render_episode_mp4` / `POST /api/exports/render-mp4`).
9. **Canonical IR & Semantic `STALE` Diff (R22)**: Parse scripts (`POST /api/episode-spec/parse-script`), upsert/diff `episode-spec.json` (`episode_spec_upsert`, `episode_spec_diff`, `GET/POST /api/episode-spec`) so punctuation-only edits stay clean while semantic changes invalidate only affected targets.
10. **MiniMax H3 Compute Adapter (R23/R29)**: Select VRAM/platform profile (`h3_recommend_profile` / `POST /api/h3/profile`), compile `t2va`/`i2va`/`fl2va`/`ref2va` jobs (`h3_compile_job` / `POST /api/h3/compile`), and probe health safely (`POST /api/h3/health`). Note Community License regional exclusions (EU, UK, South Korea, USA) plus non-blocking `DIALOGUE_TOO_FAST_SWALLOW_RISK` (`> 4` CJK chars/sec), `<Audio 1>`, and `LOCAL_768P_UPSCALE_RECOMMENDED` warnings.
11. **Lock Release, Cloud Voice Consistency & Hardening (R28/R30/R32)**: Explicitly release stuck `in_flight` locks via `POST /api/production/release` (idempotent `releaseInFlightShot` in R32). Configure `voiceMode` (`native | vc_convert | tts_lipsync`) and `refAudioPath` on characters/`voiceMap` for speaker-scoped `STALE` diffing, and pass optional `dialogueStemPath`/`ambienceStemPath`/`bgmPath` (+ volumes) to `render_episode_mp4` / `render_plan_preview`. R32 also adds an `expectedRevision` concurrent write lock stress test and a 20-shot mixed-media FFmpeg stitch regression test.

## 4. Non-Negotiable Review & Safety Gates
- **Never auto-rerun `STALE` shots**: Passport edits cascade `STALE` status; surface them for human confirmation.
- **Never bypass Drafts → Keep**: Keep draft history intact instead of overwriting accepted shots.
- **Never auto-resubmit `SUBMISSION_UNCONFIRMED`**: After a crash/restart, run `production_recover_tasks` and inspect uncertain in-flight tasks before retrying.
- **Never store secrets**: Zero passwords, raw cookies, or API tokens in task payloads, prompts, or project JSON.
- **Path & Shell Safety**: Always validate project/file segments with `assertSafeSegment`, keep paths inside `projects/<projectId>/`, use pure `execFile` argv arrays (zero shell interpolation), and escape dynamic DOM strings with `escapeHtml()`.

## 5. Key Pointers
- Architecture & quick start: [`README.md`](README.md) / [`README.zh-CN.md`](README.zh-CN.md)
- Detailed Agent protocol & all 39 MCP tools: [`AGENT_RUNBOOK.md`](AGENT_RUNBOOK.md) / [`AGENT_RUNBOOK.zh-CN.md`](AGENT_RUNBOOK.zh-CN.md)
- Copy-ready MCP client configs: [`AGENT_MCP_SETUP.md`](AGENT_MCP_SETUP.md)
- Browser bridge MV3 extension: [`chrome-companion/README.md`](chrome-companion/README.md)
- Repo conventions: strict ESM (`.mjs`), modular frontend (`reelnode-mvp.html`, `canvas/mvp-*.js`, `canvas/mvp-styles.css`, `canvas/studio-r18.*`), `ReelNode` / `reelnode-companion` naming only, no `.zip` archives; CI lives in `.github/workflows/ci-and-release.yml` (ubuntu/windows/docker verdict) plus `.github/workflows/ci-mac.yml` (macOS, non-blocking separate workflow).
