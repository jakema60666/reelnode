# ReelNode Desktop v2.0（生产级跨平台架构）

基于 **Electron 33 + React 18 + Vite 5 + TypeScript + `@xyflow/react` + `electron-builder` + FFmpeg Static**，以 **Google Gemini（Veo / Google Flow Omni / Imagen / Gemini TTS / Lyria 占位）** 作为一等公民 BYOK 服务商，并内置 **MCP 控制器存根** 供 `agy`/Claude/Codex 驱动画布。

## 安全与工程加固
- **双 tsconfig 隔离**：`tsconfig.web.json`（ESM Bundler）与 `tsconfig.electron.json`（CJS `preload.cjs` / `main.cjs`）。
- **Electron 安全规范**：`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、严格 CSP、`will-navigate` / `setWindowOpenHandler` 拦截、`reelnode-media://` 自定义协议路径穿越校验与 HTTP `Range` 支持。
- **密钥隔离与 CORS 代理**：API Key 仅通过主进程 `safeStorage` 加密保存，所有请求经由主进程 IPC `ai:request` 并通过 `x-goog-api-key` 请求头发送，绝不回传明文 Key 给渲染进程。
- **跨平台打包**：`.github/workflows/ci.yml` 包含 macOS (`arm64`/`x64`, `dmg`/`zip`, `hardenedRuntime`, `build/entitlements.mac.plist`) 与 Windows (`nsis`, `x64`, `deleteAppDataOnUninstall: false`) 构建矩阵，内置 `ffmpeg-static` / `ffprobe-static` `asarUnpack` 配置。

## 安装、测试与打包
```bash
npm install
npm test            # 运行全部核心模块单元测试（13+ 项真实测试）
npm run typecheck   # 分别检查 Web 与 Electron 主进程 TypeScript
npm run build       # 构建 dist/ 与 dist-electron/
npm run electron:dev
npm run dist:mac    # macOS .dmg / .zip
npm run dist:win    # Windows NSIS .exe
```

## Linux 云电脑 / Muse 无头部署与调用指南

无需桌面 GUI 或 Electron，可在 Ubuntu 云主机或 Docker 中直接运行并由 **Muse** / `agy` / Claude / Codex 调用：

> 说明：下文示例中的 `<host>` 请替换为你的本机回环地址（`localhost` 或本机 IP）。

```bash
cp .env.example .env
# 在 .env 中填入 GEMINI_API_KEY；若使用 HOST=0.0.0.0 必须设置 REELNODE_ACCESS_TOKEN
npm run server          # 启动 HTTP 服务（默认 http://<host>:8787）
npm run mcp             # 启动 stdio MCP 服务（7 个画布工具）
node bin/reelnode-cli.mjs status
```

Docker 部署（内置 `ffmpeg` 与非 root 用户）：

```bash
docker compose up -d --build
curl http://<host>:8787/api/health
```

详细 Agent 工作流见 `MUSE_SKILL.md`。桌面端同时新增 Linux 打包命令：`npm run dist:linux`（生成 `AppImage` / `deb`，`x64` & `arm64`）。
