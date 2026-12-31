[English](README.md) | [简体中文](README.zh-CN.md)

# ReelNode

**ReelNode** 是面向 **Agent 驱动的 AI 漫剧无限画布与订阅优先（Subscription-First）控制面**：由外部 Agent（**Meta Muse**、`agy`、`Codex`、`Claude`）使用自身订阅额度（零 API Key）执行创作任务，你在画布上实时盯进度并独占审片批准/打回权限。

- **生成路线**：生图走 **Gemini 网页（Nano Banana）**，视频**必须走 Google Flow**，全程基于订阅额度（零 API Key）。
- **执行与审片**：外部 Agent 通过 39 个 MCP 工具或 REST API 执行任务；**审片批准/打回只能由用户本人操作（防自审）**。
- **当前快照**：`npm run doctor` **7/7**、**39 个 MCP 工具**、测试 **1047 项全过**，CI 主检查 Ubuntu/Windows/Docker 全绿。

## 核心能力

### 剧本、分镜与质量门禁
- **双模式转剧本/分镜**：**短集模式**（默认，`field`；单集 60–180 秒默认 90 秒、子镜 15 字段）与**长集模式**（`long`；一章一集 300–390 秒、段 8–15 秒装 2–4 子镜、每 3 秒一行六槽位 `video_prompt`、ID 绑定+@名逐字匹配一致性锁）。画布顶栏项目级开关、段级可覆盖；旧存量值自动迁移。
- **小说转剧本 / 剧本转分镜生成与门禁**：覆盖对白保真指纹、冲突钩子、覆盖率、子镜 15 字段（状态进出/视线/光影/声音/重音/动作相位）、节奏时钟、**C1–C41** 检查与 **12 项漫剧细节连续性**校验。生产路径强制过门——error 阻断落盘（422）、单集下限 60 秒默认 90 秒按对白推导、段装子镜头、禁全镜等长。
- **人物站位**：场景坐标系锚真物件登记、逐人五要素站位声明、米制坐标+朝向度、几何轴线侧判定（中性镜阈值+自动守轴镜像）、俯视站位图 typed reference、跨段交接卡，3D 导演台坐标与分镜/派发双向打通；预演通道：机位视角取景截图（画面坐标%+人偶颜色绑定角色参考图，派发恒[图1]首帧构图基准）+走位/运镜关键帧逐帧渲染预演 MP4 作 typed reference 接回视频派发，人偶只锁站位运镜不入画（`POST /api/previs/framing`、`/api/previs/render`，派发带 `previs:{videoPath}`）。预演 P1：动作预设 30（姿态/交流/移动/武打带节拍表）+运镜预设 13（含希区柯克变焦 fov 反算保持主体大小）+队形预设 3（单排/交错/围圈 2–24 人），一键生成可编辑关键帧；点地走位按距离/速度算时长、步态相位按行进距离锁定不滑步；识图搭景参考图（≤4 张）→视觉模型 JSON→站位表草案过生产门校验，待人工确认才进生产门；真 3D 导演台（Three.js WebGL，人偶/锚物件/机位监看/时间轴，拖拽回写站位表），取景图与预演 MP4 由同一 3D 场景规格渲染（`GET /api/previs/presets`、`POST /api/previs/apply-preset`、`/api/previs/stage-draft`、`/api/previs/stage3d`）。
- **故事板模式（可选，默认关；顶栏关/宫格/素描三态）**：整页作第一参考+人工批准门——写实联系表（`sheet`）与铅笔素描导演板（`sketch`：黑白素描多格+格号+五色标注红动作/蓝运镜/绿构图/橙灯光/紫声音台词+台词气泡+页脚图例，批注是指令不入画）并列可选；素描页本地确定性渲染：明暗人偶+场景道具底图（门/窗/桌/山野）+可读 SVG 标注层（`POST /api/storyboard/sketch`），派发按格号顺序。
- **画布模板实例化**：画布骨架存模板（只留结构，产物/审片批准/job 状态剥离），换 cast/画风/声线一键套新集；节点 id 按集重映射，模板版本+cast 槽位覆盖校验，旧版本冲突 409 不静默套用（`GET/POST /api/templates`、`POST /api/templates/instantiate`）。
- **风格参考图真喂生成**：typed `style_reference` 派发参考与画风包文字注入并存，声明钉槽位——只借渲染画风/色板/线条/质感，不借人物长相、服装、构图与道具（派发带 `payload.styleReference`，无绑定 422 阻断）。
- **多语种配音轨**：一条台词时间轴多语言轨（译文槽位+TTS voiceId/参考音绑定，语言级覆盖优先、角色声线兜底）+口型时序标记+SRT 按语言导出；缺译报数跳过，不拿源文本冒充（`POST /api/dub/tracks`、`/api/dub/srt`、`/api/dub/dispatch`）。
- **规范 `episode-spec.json` 与语义 `STALE` 差异对比**：支持中英文/Fountain 剧本解析与校验，忽略纯标点/空白修改，将对白/画面/音色/stage 变更精准收敛到受影响目标。

### 角色与场景参考卡、一致性与提示词
- **有序 `[图N]` 参考体系**：支持角色卡单图四视图、场景卡、道具卡有序 `[图N]` 引用，以及视频节点缩略图槽位。
- **尾帧接力**：跨镜头延续清晰尾帧，**换场自动断开并须用户确认**后才可继续。
- **声纹/音色**：角色卡图底声纹条（波形锚+≤8 词英文音色标签为唯一入图文字，完整音色描述纯文本交接）、角色参考音频绑定（上传/预览/解绑，派发带参考音）、TTS 音频 ID 绑定。
- **提示词与时长安全网**：空尾防护三拍提示词、敏感表述改写提示、**Google Flow 8 秒时长规划**、对话密度与连贯校验，以及锁定角色/场景护照。

### 后期剪辑、质检与视觉风格包
- **成片 QC**：无 Shell 调用 `ffprobe`/`ffmpeg` 校验 MP4 `ftyp` 文件头、音视频流、时长漂移、画幅比例、黑帧与静音片段。
- **智能粗剪与时间线编辑**：支持字幕/BGM 智能粗剪、时间线编辑、按规格裁剪对齐、分场剪辑包（含 SRT/VTT 导出）与 FFmpeg MP4 成片拼接（可选三轨混音）。
- **画风包**：六赛道 14 包（漫剧/真人短剧/日漫动画/国风东方/电影写实/绘本插画），影调卡槽位+光比/色温/饱和度区间机检；顶栏选择器、派发实时注入（头置+尾重申+负向通道、带参考图只带短锚）、换画风旧产物标过期不静默复用。下游 stale 全链传播沿连线标受影响分镜/产物/job 及原因、不自动重跑；MCP 画布写带 SHA-256 `expectedRevision` 乐观锁与 `idempotencyKey` 幂等回放，`workflow_run_batch` 必须显式 `nodeIds` 或 `all:true`。另有九宫格多机位、灯光预设、角色造型室与三视图回填。

### 实时无限画布与移动端体验
- **独立画布控制台（`reelnode-mvp.html`）**：从 `canvas/` 加载 **49 个前端模块**（`canvas/mvp-*.js`、`canvas/mvp-*.css`、`canvas/studio-r18.*`），支持 SSE `/api/events` 实时同步、内联审片门禁与离线演示回退。目录整理后画布 URL 保持不变。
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

# 3. 运行测试套件（预期：1047 项全过）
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
- **测试与 CI 状态**：测试 **1047 项全过**；CI 主检查 Ubuntu/Windows/Docker。`npm run doctor` **7/7 通过**。
- **工程细节**：3D 台 GLTF 模型绑定+景深+全景背景；分镜细节门（景别轮换/焦段/道具账/转场枚举/色调子参/FACS）；降级成片通道（静态图+TTS/静音轨+SRT 旁挂）；服务端 usage 账本（`/api/usage/*`，订阅不折现金）；可配置快捷键冲突检测；minimap；`electron-builder --dir` Linux 打包已验证。
- **多项目与系列层级**：顶栏项目中心（列表/新建/切换/改名/复制/软删回收站，项目元数据名称/封面，存量 default 自动登记）；系列→集层级（集号唯一，新集自动带系列 cast/场景/画风/声线种子节点，模板实例化可直接落进系列新集，单项目可升级为系列第一集）。API：`/api/project-center/*`。全局资产链接作用域（同一角色/场景/声线/道具/画风资产挂多项目多集，更新 revision+1 并把各项目链接节点及下游标 stale，不自动重跑）、收藏/归档与画布 revision 分离（只动元数据版本）、成员角色服务端拦写（owner 全权/editor 可写/viewer 只读，经 `x-reelnode-actor` 头；无 actor 或无成员默认本地 owner，不锁死自己）、项目选择器清单、跨项目搜索。API：`/api/asset-links/*`、`/api/project-center/picker`、`/api/project-center/search`。
- **命名注记**：功能只用功能名（短集/长集模式、画风包、站位、声纹条）；吸收的能力按功能描述，不标注来源。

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
