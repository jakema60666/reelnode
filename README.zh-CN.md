[English](README.md) | [简体中文](README.zh-CN.md)

# ReelNode

**ReelNode** 是面向 **Agent 驱动的实时可视化视频控制台（订阅优先 / Subscription-First）**，基于 **Electron 33 + React 18 + Vite 5 + TypeScript + `@xyflow/react` + `electron-builder` + FFmpeg** 构建。

让 **Meta Muse**、`agy`、`Codex` 或 **Claude** 直接使用**自身内置订阅能力**（零额外 API 调用费）驱动整条 AI 视频管线，而你在无限画布上实时观看每个节点的执行进度、审片把关并批准关键节点。同时保留 **Google Gemini（Veo / Google Flow Omni / Imagen / Gemini TTS / Lyria 占位）** BYOK 作为可选兜底。

## 核心亮点
- **Agent 自主执行协议**：带文件锁与安全校验的任务生命周期接口（`/api/agent/tasks`、`claim` 互斥 `409`、`progress`、`submit` `realpathSync` 与 0 字节拦截、`review`、`reviews/:nodeId/decision`、`events` 200 条环形缓冲区），配套 MCP 工具与实时 SSE 事件流。详见 [`AGENT_RUNBOOK.zh-CN.md`](AGENT_RUNBOOK.zh-CN.md)。
- **模块化实时画布观察台（`reelnode-mvp.html`）**：已拆分为清晰独立的静态模块——`mvp-styles.css`、`mvp-core.js`、`mvp-render.js`、`mvp-nodes.js`、`mvp-inspector.js`、`mvp-r3-tools.js`、`mvp-events.js`，以及 Round 18 Studio 检查器（`studio-r18.css`、`studio-r18.js`）——保留无限画布拖拽缩放、SSE `/api/events` 同步、`escapeHtml()` XSS 防护、内联审片门禁与离线演示回退。说明：`index.html` 是 Vite/React 桌面应用入口（`/src/main.tsx`），`reelnode-mvp.html` 是由本地后端直接提供的独立无限画布控制台。
- **多账号 Web Subscription Bridge**：账号槽位仅保存轻量元数据（零密码、Token 或原始 Cookie），Gemini 自动路由 `/u/<N>`、Flow 附加 `?authuser=<N>`，支持 `least-dispatched` 批量分发、跨平台隔离 Chrome 启动脚本（`scripts/launch-accounts.sh` / `.ps1`）及最小权限 [`reelnode-companion`](chrome-companion/README.zh-CN.md) MV3 扩展。说明：`flow-veo-web` 属于**半自动派单 + 监听目录交接**（需在浏览器中生成、下载并重命名/放入 `bridge/inbox/` 后再执行 scan），且 Flow 上的 `?authuser=<N>` 账号切换目前**尚未验证**。
- **安全与桌面加固**：`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、严格 CSP、`safeStorage` 加密存储、`reelnode-media://` 防穿越协议与 HTTP `Range`、`HOST=0.0.0.0` fail-closed 强鉴权。
- **跨平台打包**：支持 macOS（`arm64`/`x64`, `dmg`/`zip`）、Windows（`nsis`, `x64`）与 Linux（`AppImage`/`deb`, `x64`/`arm64`），内置 `ffmpeg-static` / `ffprobe-static`。

## 生产级管线模块（Round 13–34）
- **Round 13 — 角色与场景一致性引擎**（`server/consistencyEngine.mjs`）：锁定角色/场景护照、确定性身份锚点块、SCAM 提示词编译、`@ImageN` 参考槽位排序、三视图/九宫格锚点预设与连贯性 QA 门禁。
- **Round 14 — 生产防呆守卫**（`server/productionGuards.mjs`）：提交前预检、Drafts → Keep 草稿隔离与画幅锁定、护照变更触发下游 `STALE` 级联、在途任务对账与媒体文件头完整性校验。
- **Round 15 — 共享资产池与分场剪辑包**（`server/assetPool.mjs`）：带乐观锁版本号的共享资产库（`409 ASSET_IN_USE` 删除保护）、SRT/VTT 字幕生成，以及按场次排序的剪辑包导出（`POST /api/exports/editing-package`）。
- **Round 16 — 导演编排器**（`server/directorOrchestrator.mjs`）：Brief First Gate 配额门禁、分桶 p50/p90 耗时预估、确定性候选挑选与机位 DAG 环/引用校验。
- **Round 17 — 时间轴规划器**（`server/timelinePlanner.mjs`）：按模型上限切片并分散分配局部动作节拍、三段式提示词编译、BPM 卡点对齐、确定性 `timeline.json` 校验和与安全 `ffmpeg`/`ffprobe` 探测。
- **Round 19 — 一键 FFmpeg MP4 成片拼接器**（`server/episodeRenderer.mjs`）：纯 `execFile` 参数数组（零 Shell 拼接），支持 `9:16` / `16:9` / `1:1` / `3:4` 缩放补边、fps/`yuv420p` 统一、可选 BGM 混音（`-shortest` 或显式 `-t`）、`soft`（`mov_text`）或 `burn` 字幕模式、严格目录穿越/符号链接/0 字节拦截、原子重命名与 `ftyp` 文件头 + `sha256` 校验（`POST /api/exports/render-plan`、`POST /api/exports/render-mp4`）。
- **Round 22 — 规范 `episode-spec.json` 与字段级语义 `STALE` Diff**（`server/episodeSpec.mjs`）：纯 JS 中英文/Fountain 解析器、v1.0 校验、原子持久化与字段级语义哈希差异对比，忽略纯标点/空白修改，精准定位对白/画面/角色 stage/音色变更影响范围（`GET/POST /api/episode-spec`、`POST /api/episode-spec/parse-script`）。
- **Round 23 — MiniMax H3 本地与云端算力适配器**（`server/minimaxH3Adapter.mjs`）：显存/平台档位推荐（`8gb`、`12-16gb`、`24gb`、`48gb+`、`datacenter`、`apple_silicon`）、`FL2VA`/`Ref2VA` 任务编译器（`4–15 s`、`24 fps`、`[background_audio]`）、安全探活（`POST /api/h3/profile`、`POST /api/h3/compile`、`POST /api/h3/health`）以及非阻断地域许可提醒（MiniMax H3 社区许可排除 EU、UK、韩国与美国地区）。
- **Round 28–31 — 锁释放、语速预警与云端音色一致性**：支持显式释放 `in_flight` 镜头锁（`POST /api/production/release`、`releaseInFlightShot`）；非阻断预警 `DIALOGUE_TOO_FAST_SWALLOW_RISK`（`> 4` 汉字/秒）、`<Audio 1>` 音色锁定引导与 `LOCAL_768P_UPSCALE_RECOMMENDED`（已在 `episode_spec_upsert` 透传 `warnings`）；支持 `voiceMode`（`native | vc_convert | tts_lipsync`）、`refAudioPath` 角色级 `STALE` diff，以及可选三轨 FFmpeg `amix`（`dialogueStemPath`、`ambienceStemPath`、`bgmPath` 及音量控制），已接入 MCP 与 Studio 导出面板。
- **Round 32 — 释放、并发与拼接回归加固**：幂等 `releaseInFlightShot`、`expectedRevision` 并发写锁压力测试，以及 20 镜混合媒体 FFmpeg 拼接回归测试。
- **Round 34 — 四项成片与审片强化（QC / 时长裁剪对齐 / 独立审片门禁 / 音色演绎控制）**：
  1. **成片自动质检（`server/episodeQc.mjs`）**：使用纯 `execFile` 调用 `ffprobe`/`ffmpeg` 校验 MP4 `ftyp` 文件头、视频/音频流存在性、时长与漂移、画幅比例、黑帧（`blackdetect`）与静音（`silencedetect`），严格防路径穿越/编码穿越/空字节/符号链接逃逸/空文件，并剥离外部调用方的 `ffprobeBin`/`ffmpegBin` 覆写字段。`renderEpisodeMp4` 成功后自动挂载 `qc` 字段，QC 失败不推翻渲染成功但会在 `warnings` 中可见；支持独立接口 `POST /api/exports/qc` 与 MCP 工具 `episode_qc_check`。
  2. **按规格裁剪与时长对齐（`server/episodeRenderer.mjs`）**：新增 `resolveClipTrimWindow` 与 `trimMode`（`head | center | tail | none`）、`alignToSpec`（默认 `true`）、`maxDriftSec`（默认 `0.5`）参数，自动对照 `episode-spec.json` 镜头时长裁剪并生成 `durationReport`（含 `expectedSec`、`plannedSec`、`actualSec`、`driftSec`、`withinTolerance` 与每镜裁剪明细），防止渲染成片超长或漂移。
  3. **独立审片与防自审门禁（`server/agentRuntime.mjs`）**：`POST /api/agent/reviews/:nodeId/decision` 与 `decideAgentReview` 支持并透传 `reviewerId`、`reviewerType`（`human | qa_agent | agent`）及 `requireReviewerId`。拦截提交者自审自批及 `agent` 批准操作（`403 SELF_APPROVAL_BLOCKED`）；开启 `requireReview` 的任务/节点拒绝非 `human` 批准（`403 HUMAN_REVIEW_REQUIRED`），并记录 `agent.review_blocked` 审计事件；省略这些字段时保持向后兼容。
  4. **音色演绎指令与局部音频 `STALE` diff（`server/episodeSpec.mjs`）**：扩展 `voicePerformance`（`emotion`、`delivery`、`pacing`、`volume`、`intensity`、`tone`、`pause`、`pauseMs`、`notes`）、结构化对白、`defaultStyle` 与剧本括号演绎提示提取（`parseVoiceCueText`、`formatVoicePerformancePrompt`），不污染 `visualPrompt` 或纯对白文本；`diffEpisodeSpecs` 针对演绎参数、镜头级 `voiceId` 或 `defaultStyle` 变更仅标记音频为 `STALE` 并继续忽略纯标点/空白修改。

## 安装、测试与打包
```bash
npm install
npm test            # 运行全部测试（当前实测 154/154 通过）
npm run typecheck   # 分别检查 Web 与 Electron 主进程 TypeScript
npm run build       # 构建 dist/ 与 dist-electron/
npm run electron:dev
npm run dist:mac    # macOS .dmg / .zip
npm run dist:win    # Windows NSIS .exe
npm run dist:linux  # Linux AppImage / deb
```

## Linux 云电脑 / Muse 无头部署与调用指南

无需桌面 GUI 或 Electron，可在 Ubuntu 云主机或 Docker 中直接运行并由 **Meta Muse** / `agy` / Claude / Codex 调用：

> 说明：下文示例中的 `<host>` 请替换为你的本机回环地址（`localhost` 或本机 IP）。

```bash
cp .env.example .env
# 在 .env 中可选填入 GEMINI_API_KEY；若使用 HOST=0.0.0.0 必须设置 REELNODE_ACCESS_TOKEN
npm run server          # 启动 HTTP 服务（默认 http://<host>:8787）
npm run mcp             # 启动 stdio MCP 服务（39 个工具：画布、Agent 及 R13–R34）
node bin/reelnode-cli.mjs status
```

**39 个 MCP 工具**：
- 画布与核心（7）：`canvas_get_graph`、`canvas_add_nodes`、`canvas_connect_edges`、`script_upsert_shots`、`workflow_run_batch`、`take_select`、`export_render_mp4`
- Agent 协议（5）：`list_pending_tasks`、`claim_task`、`report_progress`、`submit_asset`、`request_review`
- 一致性引擎 R13（4）：`consistency_upsert_passport`、`consistency_compile_shot`、`consistency_evaluate_qa`、`consistency_presets`
- 生产守卫 R14（4）：`production_preflight`、`production_record_draft`、`production_keep_draft`、`production_recover_tasks`
- 资产池与导出 R15（4）：`asset_register`、`asset_list`、`asset_mark_used`、`export_editing_package`
- 导演编排 R16（4）：`orchestrator_set_brief`、`orchestrator_estimate_eta`、`orchestrator_select_candidate`、`orchestrator_validate_dag`
- 时间轴规划 R17（4）：`timeline_slice_windows`、`timeline_three_pass_prompt`、`timeline_build_json`、`timeline_check_toolchain`
- 成片渲染 R19（2）：`render_episode_mp4`、`render_plan_preview`
- 规范剧集 IR R22（2）：`episode_spec_upsert`、`episode_spec_diff`
- MiniMax H3 适配器 R23（2）：`h3_recommend_profile`、`h3_compile_job`
- 成片质检 R34（1）：`episode_qc_check`

Docker 部署（内置 `ffmpeg` 与非 root 用户）：

```bash
docker compose up -d --build
curl http://<host>:8787/api/health
```

Agent 接管流程见 [`AGENT_RUNBOOK.zh-CN.md`](AGENT_RUNBOOK.zh-CN.md)，工作流说明见 `MUSE_SKILL.md`，MV3 浏览器桥接扩展见 [`chrome-companion/README.zh-CN.md`](chrome-companion/README.zh-CN.md)。
