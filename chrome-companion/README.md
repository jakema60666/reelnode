[English](README.md) | [简体中文](README.zh-CN.md)

# reelnode-companion (MV3 Browser Bridge Extension)

A least-privilege Manifest V3 Chrome extension for **ReelNode**'s zero-API-key **Web Subscription Bridge Mode**, connecting your local ReelNode server with `gemini.google.com` and `labs.google`.

## Security & Least-Privilege Design
- Requests only `activeTab`, `storage`, `downloads`, and `clipboardWrite`.
- Does **not** request `cookies`, `webRequest`, or `<all_urls>`.
- Loopback-only server URL validation (`localhost` or loopback IP).
- Bearer token is stored strictly in local `chrome.storage.local` and never hard-coded.
- `content.js` only inserts prompts after an explicit click; it does **not** auto-submit or bypass login/CAPTCHA/2FA.
- `background.js` keeps a single-use, 10-minute expiring download filename mapping with extension allowlisting, path-traversal guards, and Windows reserved-name blocking.

## Installation
> Note: Replace `<host>` in the examples below with your loopback host (`localhost` or your local IP).

1. Open `chrome://extensions/` in Chrome.
2. Enable **Developer mode** in the top-right corner.
3. Click **Load unpacked** and select this `chrome-companion/` directory.
4. Open the extension popup and configure your ReelNode server URL (default `http://<host>:8787`), project ID, and optional access token.

## Usage
- **Copy Prompt**: Copies the formatted prompt including entity tags, camera specs, and suggested filename.
- **Open Target & Fill**: Opens or reuses a Gemini / Google Flow tab and fills the prompt for you to review and submit manually.
- **Set Next Download Name**: Renames the next download within 10 minutes to `reelnode-inbox/<nodeId>__<jobId>.<ext>`.
- **Refresh Jobs**: Re-fetches `GET /api/bridge/jobs`.
