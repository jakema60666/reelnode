#!/usr/bin/env bash
set -euo pipefail

echo "=== ReelNode Release Gate (Linux/macOS) ==="
echo "[1/6] Installing dependencies cleanly (npm ci)..."
npm ci

echo "[2/6] Running TypeScript typecheck..."
npm run typecheck

echo "[3/6] Running automated test suite..."
npm test

echo "[4/6] Building web + electron bundles..."
npm run build

echo "[5/6] Checking headless CLI status..."
node bin/reelnode-cli.mjs status

echo "[6/6] Checking fail-closed HOST=0.0.0.0 guard & MCP stdio stdout purity..."
if HOST=0.0.0.0 REELNODE_ACCESS_TOKEN="" node server/index.mjs >/dev/null 2>&1; then
  echo "FAIL: server/index.mjs started on 0.0.0.0 without REELNODE_ACCESS_TOKEN!"
  exit 1
fi
echo "PASS: fail-closed HOST=0.0.0.0 exited non-zero as expected."

MCP_OUT="$(printf '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n' | node server/mcp.mjs 2>/dev/null | head -n 1)"
node -e 'const d = JSON.parse(process.argv[1]); if (d.jsonrpc !== "2.0" || !d.result) process.exit(1);' "$MCP_OUT"
echo "PASS: MCP stdio stdout is pure JSON-RPC."
echo "=== ALL RELEASE GATES PASSED ==="
