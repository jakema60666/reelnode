# GEMINI.md — ReelNode Instructions for Gemini / agy

Read these first before making changes:
- [`AGENTS.md`](AGENTS.md) — universal agent contract, canonical R13–R19 loop, and review gates
- [`AGENT_RUNBOOK.md`](AGENT_RUNBOOK.md) — live task protocol, HTTP endpoints, and all **34 MCP tools**
- [`AGENT_MCP_SETUP.md`](AGENT_MCP_SETUP.md) — stdio & HTTP `/mcp` setup snippets

## Repo Conventions
- **Naming**: Always use `ReelNode` and `reelnode-companion`.
- **Module Format**: Strict ESM (`.mjs`) on the server and tests; modular classic scripts on the MVP console (`reelnode-mvp.html`, `canvas/mvp-styles.css`, `canvas/mvp-*.js`, `canvas/studio-r18.css`, `canvas/studio-r18.js`).
- **Security**:
  - Use `assertSafeSegment` and `realpathSync` root checks for every project/media path.
  - Use atomic temp-file + `renameSync` writes for persisted JSON state and rendered MP4 outputs.
  - Use pure `execFile` argv arrays for `ffmpeg`/`ffprobe` (zero shell interpolation).
  - Use `escapeHtml()` on every dynamic string rendered into HTML.
- **No Unwanted Artifacts**: Do not create `.zip` archives. CI lives in `.github/workflows/ci-and-release.yml` (ubuntu/windows/docker verdict) plus `.github/workflows/ci-mac.yml` (macOS, non-blocking separate workflow).
- **Host Placeholders**: Use `http://<host>:8787` in docs and `LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.')` in code/tests.

## Verify Before Finishing
```bash
npm run doctor
node --test tests/*.test.mjs chrome-companion/validate.test.mjs   # 115/115 passing
```
