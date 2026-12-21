$ErrorActionPreference = "Stop"

Write-Host "=== ReelNode Release Gate (Windows PowerShell) ==="
Write-Host "[1/6] Installing dependencies cleanly (npm ci)..."
npm ci

Write-Host "[2/6] Running TypeScript typecheck..."
npm run typecheck

Write-Host "[3/6] Running automated test suite..."
npm test

Write-Host "[4/6] Building web + electron bundles..."
npm run build

Write-Host "[5/6] Checking headless CLI status..."
node bin/reelnode-cli.mjs status

Write-Host "[6/6] Checking fail-closed HOST=0.0.0.0 guard & MCP stdio stdout purity..."
$env:HOST = "0.0.0.0"
$env:REELNODE_ACCESS_TOKEN = ""
& node server/index.mjs 2>$null
if ($LASTEXITCODE -eq 0) {
  throw "FAIL: server/index.mjs started on 0.0.0.0 without REELNODE_ACCESS_TOKEN!"
}
Remove-Item Env:HOST -ErrorAction SilentlyContinue
Remove-Item Env:REELNODE_ACCESS_TOKEN -ErrorAction SilentlyContinue
Write-Host "PASS: fail-closed HOST=0.0.0.0 exited non-zero as expected."

$mcpOut = '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | node server/mcp.mjs 2>$null | Select-Object -First 1
$parsed = $mcpOut | ConvertFrom-Json
if ($parsed.jsonrpc -ne "2.0" -or -not $parsed.result) {
  throw "FAIL: MCP stdio stdout is not valid JSON-RPC."
}
Write-Host "PASS: MCP stdio stdout is pure JSON-RPC."
Write-Host "=== ALL RELEASE GATES PASSED ==="
