[English](README.md) | [简体中文](README.zh-CN.md)

# ReelNode

**ReelNode** 是面向 **Agent 驱动的 AI 漫剧无限画布与订阅优先（Subscription-First）控制面**：由外部 Agent（**Meta Muse**、`agy`、`Codex`、`Claude`）使用自身订阅额度（零 API Key）执行创作任务，你在画布上实时盯进度并独占审片批准/打回权限。

- **生成路线**：生图走 **Gemini 网页（Nano Banana）**，视频**必须走 Google Flow**，全程基于订阅额度（零 API Key）。
- **执行与审片**：外部 Agent 通过 39 个 MCP 工具或 REST API 执行任务；**审片批准/打回只能由用户本人操作（防自审）**。
- **当前快照**（`main` 至 PR #45）：`npm run doctor` **7/7**、**39 个 MCP 工具**、测试 **800 项 799 过**（唯一既有失败见[路线与诚实状态](#路线与诚实状态)）。

## 核心能力

### 剧本、分镜与质量门禁
- **小说转剧本 / 剧本转分镜生成与门禁**：覆盖对白保真指纹、冲突钩子、覆盖率、9 字段分镜校验、节奏时钟、**C1–C41** 检查与 **12 项漫剧细节连续性**校验。
- **规范 `episode-spec.json` 与语义 `STALE` 差异对比**：支持中英文/Fountain 剧本解析与校验，忽略纯标点/空白修改，将对白/画面/音色/stage 变更精准收敛到受影响目标。

### 角色与场景参考卡、一致性与提示词
- **有序 `[图N]` 参考体系**：支持角色卡单图四视图、场景卡、道具卡有序 `[图N]` 引用，以及视频节点缩略图槽位。
- **尾帧接力**：跨镜头延续清晰尾帧，**换场自动断开并须用户确认**后才可继续。
- **提示词与时长安全网**：空尾防护三拍提示词、敏感表述改写提示、**Google Flow 8 秒时长规划**、对话密度与连贯校验，以及锁定角色/场景护照。

### 后期剪辑、质检与视觉风格包
- **成片 QC**：无 Shell 调用 `ffprobe`/`ffmpeg` 校验 MP4 `ftyp` 文件头、音视频流、时长漂移、画幅比例、黑帧与静音片段。
- **智能粗剪与时间线编辑**：支持字幕/BGM 智能粗剪、时间线编辑、按规格裁剪对齐、分场剪辑包（含 SRT/VTT 导出）与 FFmpeg MP4 成片拼接（可选三轨混音）。
- **视觉创作套件**：九宫格多机位、灯光预设、角色造型室、三视图回填、双视图风格包与 3D 导演台。

### 实时无限画布与移动端体验
- **独立画布控制台（`reelnode-mvp.html`）**：从 `canvas/` 加载 **47 个前端模块**（`canvas/mvp-*.js`、`canvas/mvp-*.css`、`canvas/studio-r18.*`），支持 SSE `/api/events` 实时同步、内联审片门禁与离线演示回退。目录整理后画布 URL 保持不变。
- **节点输入焦点与 IME 保护**：保护节点内输入焦点与中文输入法组合态，避免误触画布快捷键或失焦。
- **手机四 Tab 与预览抽屉**：提供**进度 / 画布 / 资产 / 我的**四个标签页，以及分镜视频预览抽屉。
- **桌面端外壳**：另设 Vite/React 桌面入口（`index.html` + `src/`），基于 **Electron 33**、`@xyflow/react` 与 `electron-builder` 打包（macOS / Windows / Linux）。

### 控制面、可靠性与安全加固
- **任务队列与自愈**：支持原子认领（`409` 互斥）、租约心跳、生成回执去重、启动自愈恢复与导出任务持久化。
- **资产与账本模块**：提供全局资产库、带版本号的护照体系与用量账模块。
- **执行器协议与失败分类**：统一 Agent 与网页桥接的任务状态流转及错误分类。
- **安全与防自审**：独立审片防自审门禁、Electron `sandbox: true` / `contextIsolation: true` / `nodeIntegration: false`、严格 CSP、`safeStorage` 加密、`assertSafeSegment` + `realpathSync` 根目录校验、原子临时文件重命名、纯 `execFile` 参数数组（零 Shell 拼接）、`escapeHtml()` XSS 转义，以及 `HOST=0.0.0.0` 强制要求 `REELNODE_ACCESS_TOKEN` 的 fail-closed 鉴权。
- **可选算力适配器**：内置 MiniMax H3 本地/云端算力适配器（注意：MiniMax H3 社区许可排除 EU、UK、韩国与美国地区）。

## 生产流水线

```text
小说 / 剧本
   │
   ▼
[ 剧本与分镜门禁 ]
  对白保真指纹 · 冲突钩子 · 覆盖率 · 9 字段校验
  节奏时钟 · C1–C41 检查 · 12 项漫剧细节连续性
   │
   ▼
[ 规范规格与参考卡 ]
  episode-spec.json（语义 STALE 差异）· 角色/场景护照
  角色卡单图四视图 · 场景卡 · 道具卡 · 有序 [图N] 槽位
   │
   ▼
[ 提示词、防护与时长规划 ]
  空尾防护三拍提示词 · 敏感表述改写提示
  Flow 8 秒时长规划 · 对话密度与连贯校验 · 尾帧接力（换场断开+用户确认）
   │
   ▼
[ 任务队列与网页订阅交接 ]
  外部 Agent 认领（租约心跳 + 回执去重）
  生图 → Gemini 网页（Nano Banana）｜视频 → Google Flow
  半自动派发 → 浏览器下载放入 bridge/inbox/ → 扫描收片
   │
   ▼
[ 人类审片门禁 ]  ◄── 仅限用户本人操作（防自审）
  批准 → done ｜ 打回 → 带反馈重新入队 pending
   │
   ▼
[ 后期剪辑与风格包 ]
  智能粗剪（字幕/BGM）· 时间线编辑 · 九宫格 / 灯光 / 造型室
  双视图风格包 · FFmpeg MP4 拼接（可选三轨混音）
   │
   ▼
[ 成片 QC 与导出 ]
  ftyp / 音视频流 / 漂移 / 黑帧 / 静音检测 · SRT/VTT 剪辑包
```

## 项目结构

```text
reelnode-canvas/
├── reelnode-mvp.html    # 独立无限画布入口（通过 ./canvas/... 引用 47 个模块，URL 不变）
├── canvas/              # 画布前端模块目录（45 个 canvas/mvp-*.js/css + 2 个 canvas/studio-r18.*）
├── index.html           # Vite/React 桌面端 HTML 入口
├── src/                 # React 18 桌面端 UI（components/、lib/、workers/）
│   └── core/            # 60 个纯函数核心引擎模块（门禁、提示词、接力、账本等）
├── server/              # 本地 HTTP/SSE/MCP 后端、队列桥接、FFmpeg/QC 服务与 adapters/
├── electron/            # Electron 33 桌面壳（main、preload、security、mcp/）
├── chrome-companion/    # 最小权限 MV3 浏览器桥接扩展（reelnode-companion）
├── tests/               # 83 个单元、集成、安全、FFmpeg 与回归测试文件
├── scripts/             # 多账号 Chrome 启动脚本、冒烟测试与验证脚本
├── bin/                 # 零依赖 CLI（reelnode-cli.mjs）
├── build/               # 桌面打包资源（macOS entitlements）
├── AGENTS.md            # 通用 Agent 协作契约与生产循环
├── CLAUDE.md            # Claude Code 仓库说明
├── GEMINI.md            # Gemini / agy 仓库说明
├── MUSE_SKILL.md        # Meta Muse / 无头 CLI 快速上手指南
├── AGENT_RUNBOOK.md     # Agent 协议、HTTP 接口与 39 个 MCP 工具手册（英文）
├── AGENT_RUNBOOK.zh-CN.md # Agent 协议、HTTP 接口与 39 个 MCP 工具手册（中文）
└── AGENT_MCP_SETUP.md   # 可直接复制的 stdio / HTTP /mcp 客户端配置
```

## 快速开始

> 下文示例中的 `<host>` 请替换为本机回环地址（`localhost` 或本机 IP）。

```bash
# 1. 安装依赖
npm install

# 2. 环境自检（预期：7 pass, 0 warn, 0 fail）
npm run doctor

# 3. 运行测试套件（预期：800 项 799 过；唯一既有失败见路线与诚实状态）
npm test

# 4. 启动本地 HTTP/SSE 后端（默认 http://<host>:8787）
npm run server

# 5. 在另一终端启动 stdio MCP 服务（39 个工具）
npm run mcp

# 6. 或以开发模式启动 Electron 桌面端
npm run electron:dev
```

`package.json` 中其他常用命令：

```bash
npm run typecheck      # 检查 Web 与 Electron TypeScript 类型
npm run build          # 执行 typecheck、Vite 构建与 Electron 构建
npm run cli -- status  # 通过 bin/reelnode-cli.mjs 查询服务状态
npm run dist:mac       # 打包 macOS .dmg / .zip
npm run dist:win       # 打包 Windows NSIS .exe
npm run dist:linux     # 打包 Linux AppImage / deb
```

无头 Docker 部署（内置 `ffmpeg` 与非 root 用户；`HOST=0.0.0.0` 时必须设置 `REELNODE_ACCESS_TOKEN`）：

```bash
cp .env.example .env
docker compose up -d --build
curl http://<host>:8787/api/health
```

## Agent 协作与审片门

外部 Agent（**Meta Muse**、`agy`、`Codex`、`Claude`）可通过 **stdio MCP**（`npm run mcp`）、**HTTP `/mcp`**、**REST API**（`/api/agent/tasks`）或 `node bin/reelnode-cli.mjs` 接入。

- **锁定任务生命周期**：`list_pending_tasks` → `claim_task`（互斥 `409`）→ `report_progress`（租约心跳 + `0..100`）→ `submit_asset`（限定 `projects/<projectId>/` 相对路径，校验 0 字节与符号链接）→ `request_review`。
- **人类专属审片门**：仅用户本人可通过审片接口执行批准或打回（`POST /api/agent/reviews/:nodeId/decision`）。系统拦截 Agent 自审自批（`403 SELF_APPROVAL_BLOCKED` / `403 HUMAN_REVIEW_REQUIRED`）；打回后携带 `lastFeedback` 重新入队等待返工。
- **39 个 MCP 工具**：覆盖画布与核心（7）、Agent 运行时（5）、一致性引擎（4）、生产守卫（4）、资产池与导出（4）、导演编排（4）、时间轴规划（4）、成片渲染（2）、规范剧集 IR（2）、MiniMax H3 适配器（2）与成片质检（1）。完整列表见 [`AGENT_RUNBOOK.zh-CN.md`](AGENT_RUNBOOK.zh-CN.md)。
- **多账号浏览器桥接**：仅存轻量账号元数据（零密码、Token 或原始 Cookie），配合隔离 Chrome 启动脚本（`scripts/launch-accounts.sh` / `.ps1`）与 [`reelnode-companion`](chrome-companion/README.zh-CN.md) MV3 扩展使用。

## 路线与诚实状态

- **真生成走网页订阅交接（非 API 直连）**：目前采用**半自动派发 + 收片**模式——在浏览器（Gemini 网页 / Google Flow）内生成后下载并放入 `bridge/inbox/`，再扫描入库。
- **声音链路仍在打磨**：已落地音色绑定、语速/演绎提示与 QC 门禁，但成片声音质量仍在持续优化中。
- **不宣称一键全自动出片**：人类审片门禁与浏览器交接是当前流程的刻意设计，不支持无人值守一键成片。
- **Google Flow 多账号切换**：Flow 上的 `?authuser=<N>` 账号切换目前**尚未验证**。
- **测试与 CI 状态**：当前 `main` 至 PR #45，测试共 **800 项，799 项通过**；唯一既有失败为 `tests/round7.test.mjs` 缺少 `.github/workflows/ci-and-release.yml`（CI 暂不动）。`npm run doctor` **7/7 通过**。
- **演进注记**：项目持续迭代至 PR #45，近期完成目录整理，将原根目录的 47 个前端文件迁入 `canvas/`（含 45 个 `canvas/mvp-*.js/css` 与 2 个 `canvas/studio-r18.*`），`reelnode-mvp.html` 仍保留在根目录并维持原访问路径。

### 近期方向
- 持续提升成片人声/音频绑定一致性与混音质量。
- 优化网页订阅半自动交接体验，并完成 Google Flow 多账号切换验证。
- 待仓库自动化策略确定后补齐 CI 工作流。

## 文档索引

| 文档 | 说明 |
| --- | --- |
| [`AGENTS.md`](AGENTS.md) | 通用 Agent 协作契约、标准生产循环与安全门禁 |
| [`CLAUDE.md`](CLAUDE.md) | Claude Code 仓库规范 |
| [`GEMINI.md`](GEMINI.md) | Gemini / `agy` 仓库规范 |
| [`AGENT_RUNBOOK.md`](AGENT_RUNBOOK.md) / [`AGENT_RUNBOOK.zh-CN.md`](AGENT_RUNBOOK.zh-CN.md) | 实时任务协议、HTTP 接口与全部 39 个 MCP 工具 |
| [`AGENT_MCP_SETUP.md`](AGENT_MCP_SETUP.md) | 可直接复制的 stdio / HTTP `/mcp` 配置片段 |
| [`MUSE_SKILL.md`](MUSE_SKILL.md) | Linux 无头环境 / Meta Muse CLI 与 MCP 快速指南 |
| [`chrome-companion/README.md`](chrome-companion/README.md) / [`chrome-companion/README.zh-CN.md`](chrome-companion/README.zh-CN.md) | 最小权限 MV3 浏览器桥接扩展说明 |
| [`LICENSE`](LICENSE) | MIT 许可证 |
