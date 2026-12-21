[English](README.md) | [简体中文](README.zh-CN.md)

# reelnode-companion（MV3 浏览器桥接扩展）

用于配合 **ReelNode** 的零 API Key **Web Subscription Bridge 模式**，连接本机服务与 `gemini.google.com` / `labs.google` 网页端。

## 最小权限与安全设计
- 仅申请 `activeTab`、`storage`、`downloads`、`clipboardWrite` 权限
- **不**申请 `cookies`、`webRequest`、`<all_urls>`
- 仅允许连接本机回环地址（`localhost` 或本机回环 IP）
- Bearer Token 仅保存于本机 `chrome.storage.local`，绝不写入代码
- `content.js` 仅在用户点击后填入提示词，**不**自动提交、**不**绕过登录/CAPTCHA/2FA
- `background.js` 提供 10 分钟过期的单次下载命名映射，严格校验扩展名白名单、拦截路径穿越与 Windows 保留文件名

## 安装步骤
> 说明：下文示例中的 `<host>` 请替换为你的本机回环地址（`localhost` 或本机 IP）。

1. 打开 Chrome 地址栏输入 `chrome://extensions/`
2. 开启右上角「开发者模式」
3. 点击「加载已解压的扩展程序」，选择本 `chrome-companion/` 目录
4. 点击扩展图标，填写本机 ReelNode 服务地址（默认 `http://<host>:8787`）、项目 ID 及可选访问令牌

## 常用操作
- **复制提示词**：复制带参考主体、镜头参数和建议文件名的完整文本
- **打开目标网页并填入**：打开或复用 Gemini / Google Flow 标签页并填入提示词（由你手动确认发送）
- **设为下次下载文件名**：为接下来 10 分钟内的单次下载自动命名为 `reelnode-inbox/<nodeId>__<jobId>.<ext>`
- **刷新任务**：重新拉取 `GET /api/bridge/jobs`
