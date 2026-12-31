[English](AGENT_RUNBOOK.md) | [简体中文](AGENT_RUNBOOK.zh-CN.md)

# ReelNode Agent 接管手册（订阅优先实时控制台）

本手册面向 **Meta Muse**、`agy`、**Codex** 和 **Claude**，指导 Agent 直接使用**自身内置订阅能力**（零额外 API 调用费用）驱动 ReelNode 无限画布视频管线，同时让用户在界面上实时查看每个节点的进度并把关关键审片门禁。

> 说明：下文示例中的 `<host>` 请替换为你的本机回环地址（`localhost` 或本机 IP）。

## 0. 启动前体检
连接 Agent 或执行批量渲染前，先运行：

```bash
node server/doctor.mjs   # 或：npm run doctor
```

体检会自动校验 Node.js（>= 18）、`DATA_DIR` 可写性、`ffmpeg`/`ffprobe` 可用性、服务端口占用情况、`chrome-companion/manifest.json` 合法性、核心模块导入以及全部 **39 个 MCP 工具 Schema**。

## 1. 标准执行闭环
1. **拉取待办任务**：调用 `GET /api/agent/tasks?status=pending` 或 MCP 工具 `list_pending_tasks`。
2. **原子领取任务**：调用 `POST /api/agent/tasks/:taskId/claim`（`{ "agentId": "muse-1", "leaseSec": 300 }`）或 MCP 工具 `claim_task`。若已被领取则返回 `409`。
3. **实时上报进度**：调用 `POST /api/agent/tasks/:taskId/progress`（`{ "agentId": "muse-1", "percent": 65, "stage": "generating", "message": "渲染关键帧..." }`）或 MCP 工具 `report_progress`。`percent` 必须为 `0..100`。
4. **提交真实资产**：将生成的文件写入 `projects/<projectId>/bridge/inbox/`（或 `projects/<projectId>/media/`），然后调用 `POST /api/agent/tasks/:taskId/submit`（`{ "agentId": "muse-1", "filePath": "bridge/inbox/<filename>", "mediaType": "video" }`）或 MCP 工具 `submit_asset`。
   - 严格拦截路径穿越、绝对路径、符号链接逃逸、非法扩展名与 0 字节文件。
   - 若节点或任务开启了 `requireReview: true`，提交后会停留在 `awaiting_review`（待审片），而非直接标记 `done`。
5. **主动请求人工审片**（可选）：调用 `POST /api/agent/tasks/:taskId/review`（`{ "agentId": "muse-1", "summary": "已补逆光" }`）或 MCP 工具 `request_review`。
6. **响应人工审片决策**：用户在右侧审片门禁点击「通过」或「打回重做（带意见）」（调用 `POST /api/agent/reviews/:nodeId/decision`）。
   - 请求体透传 `reviewerId`、`reviewerType`（`human | qa_agent | agent`）及 `requireReviewerId`（默认向后兼容省略）。
   - 禁止自审自批：提交者/领取者/请求者本人或 `reviewerType: "agent"` 执行 `approve` 返回 `403 SELF_APPROVAL_BLOCKED`；开启 `requireReview` 时仅允许 `reviewerType: "human"` 批准，否则返回 `403 HUMAN_REVIEW_REQUIRED`（`qa_agent` 仍可执行 `reject` 打回重做）。被拦截操作写入 `agent.review_blocked` 审计事件。
   - `approve`：状态转为 `done`（已入轨）。
   - `reject`：重新入队为 `pending`，并附带 `lastFeedback`，供下一轮领取重做。
7. **预览与一键拼接 MP4 成片及自动质检**：调用 `POST /api/exports/render-plan`（或 `render_plan_preview`）检查安全的 FFmpeg 参数数组，再调用 `POST /api/exports/render-mp4`（或 `render_episode_mp4`）生成经 `ftyp` 文件头与 `sha256` 校验的成片。
   - 省略 `clips`（且无 `timeline.json`）时，会自动按 `timelineOrder` / 节点顺序收集已审通过的 active 视频 take（`agentStatus === 'done'` 或 `lastReviewDecision === 'approve'`，排除 `reject`、`awaiting_review` 及非视频 take）；若无可用片段则返回 `400 NO_CLIPS_OR_TIMELINE`。
   - 显式传入 `clips: [{ "filePath": "bridge/inbox/<filename>" }]` 可覆盖自动收集并指定拼接顺序。
   - 支持按 `episode-spec.json` 对齐每镜时长：可选 `trimMode`（`head | center | tail | none`，默认 `head`）、`alignToSpec`（默认 `true`）、`maxDriftSec`（默认 `0.5`），返回 `durationReport` 记录目标/计划/实际时长与漂移。
   - 成片成功后自动调用 `runEpisodeQc` 并将结果挂载到 `qc` 字段；QC 未通过或异常不会推翻 `renderEpisodeMp4` 的成功状态（`ok: true`），但问题会暴露在 `warnings` 数组中。也可单独调用 `POST /api/exports/qc` 或 MCP 工具 `episode_qc_check`。

## 2. 核心 HTTP 接口一览（需鉴权）
配置令牌后请在请求头携带 `Authorization: Bearer <REELNODE_ACCESS_TOKEN>`（或 `X-Reelnode-Token`）。默认地址：`http://<host>:8787`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/agent/tasks?status=&projectId=` | 查询任务列表 |
| `POST` | `/api/agent/tasks` | 创建 / 入队节点任务 |
| `POST` | `/api/agent/tasks/seed` | 一键从项目节点批量生成待办任务 |
| `POST` | `/api/agent/tasks/:taskId/claim` | 原子领取任务（租约未过期时返回 `409`） |
| `POST` | `/api/agent/tasks/:taskId/progress` | 上报 `0..100` 进度与阶段说明 |
| `POST` | `/api/agent/tasks/:taskId/submit` | 校验真实文件并挂载为节点新 Take |
| `POST` | `/api/agent/tasks/:taskId/review` | 显式停留在人工审片门禁 |
| `POST` | `/api/agent/reviews/:nodeId/decision` | 人工通过（`done`）或打回重做（`pending` + 意见），透传 `reviewerId`/`reviewerType`/`requireReviewerId` 并拦截自审与越权批准（R34） |
| `GET` | `/api/agent/events?limit=200` | 获取最近动作日志环形缓冲区（最多 200 条） |
| `GET` | `/api/events?projectId=` | 实时 SSE 事件流 |
| `POST` | `/api/exports/editing-package` | 导出分场剪辑包与 SRT/VTT 字幕 |
| `POST` | `/api/exports/render-plan` | 预览经校验的 FFmpeg 成片拼接计划 |
| `POST` | `/api/exports/render-mp4` | 纯 `execFile` 一键拼接、按 spec 时长裁剪对齐并校验 MP4 成片，成功挂载 `qc` 与 `warnings`（R19/R34） |
| `POST` | `/api/exports/qc` | 独立执行成片质检（`ftyp`/音视频流/时长漂移/画幅/黑帧/静音，防路径穿越与二进制覆写）（R34） |
| `GET/POST` | `/api/episode-spec` | 读取或更新规范 `episode-spec.json` 并返回字段级 `STALE` diff（R22） |
| `POST` | `/api/episode-spec/parse-script` | 纯 JS 解析中英文/Fountain 剧本为 `episode-spec` 草稿（R22） |
| `POST` | `/api/h3/profile` | 推荐 MiniMax H3 显存/平台算力档位及非阻断地域许可提示（R23） |
| `POST` | `/api/h3/compile` | 编译 `t2va`/`i2va`/`fl2va`/`ref2va` 任务规格（`4–15 s`、`24 fps`）（R23） |
| `POST` | `/api/h3/health` | 安全探活 H3 worker `/health` 或 ComfyUI `/system_stats`（R23） |
| `POST` | `/api/production/release` | 显式释放卡住的 `in_flight` 镜头锁并记录可选原因（R28） |

## 3. 全部 39 个 MCP 工具（stdio 与 HTTP `/mcp`）
- **画布与核心（7）**：`canvas_get_graph`、`canvas_add_nodes`、`canvas_connect_edges`、`script_upsert_shots`、`workflow_run_batch`、`take_select`、`export_render_mp4`
  - 契约：`canvas_get_graph` 返回 SHA-256 `revision`；画布写可带 `expectedRevision`（不一致 409 `CANVAS_REVISION_CONFLICT`）与 `idempotencyKey`（同 key 同参数回放原结果，异参数 409）。`workflow_run_batch` 必须显式 `nodeIds` 或 `all:true`。上游变更沿连线传播下游 `stale` 标记及原因；绝不自动重跑 stale 节点。
- **Agent 运行时（5）**：`list_pending_tasks`、`claim_task`、`report_progress`、`submit_asset`、`request_review`
- **一致性引擎 R13（4）**：`consistency_upsert_passport`、`consistency_compile_shot`、`consistency_evaluate_qa`、`consistency_presets`
- **生产守卫 R14（4）**：`production_preflight`、`production_record_draft`、`production_keep_draft`、`production_recover_tasks`
- **资产池与导出 R15（4）**：`asset_register`、`asset_list`、`asset_mark_used`、`export_editing_package`
- **导演编排 R16（4）**：`orchestrator_set_brief`、`orchestrator_estimate_eta`、`orchestrator_select_candidate`、`orchestrator_validate_dag`
- **时间轴规划 R17（4）**：`timeline_slice_windows`、`timeline_three_pass_prompt`、`timeline_build_json`、`timeline_check_toolchain`
- **成片渲染 R19（2）**：`render_episode_mp4`、`render_plan_preview`
- **规范剧集 IR R22（2）**：`episode_spec_upsert`、`episode_spec_diff`
- **MiniMax H3 适配器 R23（2）**：`h3_recommend_profile`、`h3_compile_job`
- **成片质检 R34（1）**：`episode_qc_check`

## 4. 安全约束
- 禁止在任务参数、提示词或项目 JSON 中写入密码、原始 Cookie 或 API Token。
- 提交文件路径必须为 `projects/<projectId>/` 内的相对路径。
- 遇到 `awaiting_review` 门禁时务必等待用户确认后再推进下游合成导出。
- 注意 MiniMax H3 社区许可排除 EU、UK、韩国与美国地区（`POST /api/h3/profile` 会返回非阻断提示）。
- Round 29–30 新增非阻断预警 `DIALOGUE_TOO_FAST_SWALLOW_RISK`（`> 4` 汉字/秒）、`<Audio 1>` 引导与 `LOCAL_768P_UPSCALE_RECOMMENDED`（已在 `episode_spec_upsert` 返回 `warnings`），并支持 `voiceMode`（`native | vc_convert | tts_lipsync`）、`refAudioPath` 角色级 `STALE` diff 及三轨 FFmpeg `amix`（`dialogueStemPath`、`ambienceStemPath`、`bgmPath` 与音量）。
- Round 34 新增 `episode-spec.json` 音色演绎指令支持（`voicePerformance`：情绪/语气/节奏/音量/强度/音色/停顿、`defaultStyle`、剧本括号演绎提示解析与 `formatVoicePerformancePrompt`），且仅变更演绎参数/镜头 `voiceId`/`defaultStyle` 时仅标记音频 `STALE`（忽略纯标点与空白差异）。
- Round 34 QC 工具（`POST /api/exports/qc` 与 `episode_qc_check`）会剥离外部传入的 `ffprobeBin`/`ffmpegBin` 字段，防止调用任意可执行文件。
- `flow-veo-web` 属于**半自动派单 + 监听目录交接**：需在浏览器中手动生成、下载并重命名/放入 `bridge/inbox/` 后再调用 scan；Flow 上的 `?authuser=<N>` 账号切换目前**尚未验证**。
