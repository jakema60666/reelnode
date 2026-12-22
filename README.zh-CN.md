[English](README.md) | [简体中文](README.zh-CN.md)

# ReelNode

**ReelNode** 是面向 **Agent 驱动的实时可视化视频控制台（订阅优先 / Subscription-First）**，基于 **Electron 33 + React 18 + Vite 5 + TypeScript + `@xyflow/react` + `electron-builder` + FFmpeg Static** 构建。

让 **Meta Muse**、`agy`、**Codex** 或 **Claude** 直接使用**自身内置订阅能力**（零额外 API 调用费）驱动整条 AI 视频管线，而你在无限画布上实时观看每个节点的执行进度、审片把关并批准关键节点。同时保留 **Google Gemini（Veo / Google Flow Omni / Imagen / Gemini TTS / Lyria 占位）** BYOK 作为可选兜底。

## 核心亮点
- **Agent 自主执行协议**：带文件锁与安全校验的任务生命周期接口（`/api/agent/tasks`、`claim` 互斥 `409`、`progress`、`submit` `realpathSync` 与 0 字节拦截、`review`、`reviews/:nodeId/decision`、`events` 200 条环形缓冲区），配套 5 个 MCP 工具（`list_pending_tasks`、`claim_task`、`report_progress`、`submit_asset`、`request_review`）与实时 SSE 事件流。详见 [`AGENT_RUNBOOK.zh-CN.md`](AGENT_RUNBOOK.zh-CN.md)。
- **实时画布观察台（`reelnode-mvp.html`）**：节点级 Agent 状态角标与进度条（`待领取`、`Muse 生成中 · 65%`、`待审片`、`已入轨`）、属性栏 **「需我确认」审片门禁**开关、内联 **通过 / 打回重做（带意见）** 操作、底部可折叠 **Agent 实时动作日志流**，以及离线 **「模拟 Muse 全流程接管」** 演示按钮。
- **多账号 Web Subscription Bridge**：账号槽位仅保存轻量元数据（零密码、Token 或原始 Cookie），Gemini 自动路由 `/u/<N>`、Flow 自动附加 `?authuser=<N>`，支持 `least-dispatched` 批量分发、跨平台隔离 Chrome 启动脚本（`scripts/launch-accounts.sh` / `.ps1`）及最小权限 [`reelnode-companion`](chrome-companion/README.zh-CN.md) MV3 扩展。
- **安全与桌面加固**：`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、严格 CSP、`safeStorage` 加密存储、`reelnode-media://` 防穿越协议与 HTTP `Range`、`HOST=0.0.0.0` fail-closed 强鉴权。
- **跨平台打包**：支持 macOS（`arm64`/`x64`, `dmg`/`zip`）、Windows（`nsis`, `x64`）与 Linux（`AppImage`/`deb`, `x64`/`arm64`），内置 `ffmpeg-static` / `ffprobe-static`。

## 安装、测试与打包
```bash
npm install
npm test            # 运行单元测试、集成测试、Agent 协议测试、压测与扩展校验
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
npm run mcp             # 启动 stdio MCP 服务（12 个工具：7 画布 + 5 Agent）
node bin/reelnode-cli.mjs status
```

Docker 部署（内置 `ffmpeg` 与非 root 用户）：

```bash
docker compose up -d --build
curl http://<host>:8787/api/health
```

Agent 接管流程见 [`AGENT_RUNBOOK.zh-CN.md`](AGENT_RUNBOOK.zh-CN.md)，工作流说明见 `MUSE_SKILL.md`，MV3 浏览器桥接扩展见 [`chrome-companion/README.zh-CN.md`](chrome-companion/README.zh-CN.md)。
