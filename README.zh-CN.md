[English](README.md) | [简体中文](README.zh-CN.md)

# ReelNode

基于 **Electron 33 + React 18 + Vite 5 + TypeScript + `@xyflow/react` + `electron-builder` + FFmpeg Static** 的跨平台节点式 AI 视频创作台。默认支持零 API Key 的 **Web Subscription Bridge 模式**（含多 Google 账号槽位切换与 MV3 浏览器桥接扩展），同时以 **Google Gemini（Veo / Google Flow Omni / Imagen / Gemini TTS / Lyria 占位）** 作为 BYOK 服务商，并内置 **MCP 服务** 供 `agy` / Claude / Codex 驱动画布。

## 安全与工程加固
- **双 tsconfig 隔离**：`tsconfig.web.json`（ESM Bundler）与 `tsconfig.electron.json`（CJS `preload.cjs` / `main.cjs`）。
- **Electron 安全规范**：`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、严格 CSP、`will-navigate` / `setWindowOpenHandler` 拦截、`reelnode-media://` 自定义协议路径穿越校验与 HTTP `Range` 支持。
- **密钥隔离与 CORS 代理**：API Key 仅通过主进程 `safeStorage` 加密保存，所有请求经由主进程 IPC `ai:request` 并通过 `x-goog-api-key` 请求头发送，绝不回传明文 Key 给渲染进程。
- **多账号 Web Bridge**：账号槽位仅保存轻量元数据（绝不保存密码、Token 或原始 Cookie），Gemini 网页自动路由 `/u/<N>`、Flow 自动附加 `?authuser=<N>`，支持 `least-dispatched` 批量分发（`POST /api/bridge/dispatch-batch`）与跨平台隔离 Chrome 配置启动脚本（`scripts/launch-accounts.sh` / `.ps1`）。
- **跨平台打包**：支持 macOS（`arm64`/`x64`, `dmg`/`zip`）、Windows（`nsis`, `x64`）与 Linux（`AppImage`/`deb`, `x64`/`arm64`），内置 `ffmpeg-static` / `ffprobe-static` `asarUnpack` 配置。

## 安装、测试与打包
```bash
npm install
npm test            # 运行全部核心模块单元测试、集成测试与扩展校验
npm run typecheck   # 分别检查 Web 与 Electron 主进程 TypeScript
npm run build       # 构建 dist/ 与 dist-electron/
npm run electron:dev
npm run dist:mac    # macOS .dmg / .zip
npm run dist:win    # Windows NSIS .exe
npm run dist:linux  # Linux AppImage / deb
```

## Linux 云电脑 / Muse 无头部署与调用指南

无需桌面 GUI 或 Electron，可在 Ubuntu 云主机或 Docker 中直接运行并由 **Muse** / `agy` / Claude / Codex 调用：

> 说明：下文示例中的 `<host>` 请替换为你的本机回环地址（`localhost` 或本机 IP）。

```bash
cp .env.example .env
# 在 .env 中可选填入 GEMINI_API_KEY；若使用 HOST=0.0.0.0 必须设置 REELNODE_ACCESS_TOKEN
npm run server          # 启动 HTTP 服务（默认 http://<host>:8787）
npm run mcp             # 启动 stdio MCP 服务（7 个画布工具）
node bin/reelnode-cli.mjs status
```

Docker 部署（内置 `ffmpeg` 与非 root 用户）：

```bash
docker compose up -d --build
curl http://<host>:8787/api/health
```

详细 Agent 工作流见 `MUSE_SKILL.md`，MV3 浏览器桥接扩展说明见 `chrome-companion/README.zh-CN.md`。
