param(
  [ValidateRange(1, 9)][int]$Slots = 2,
  [int]$BasePort = 9222,
  [string]$ProfileRoot = "$env:USERPROFILE\.reelnode-chrome-profiles"
)

$ErrorActionPreference = "Stop"

$candidates = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
)
$chrome = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $chrome) {
  throw "Chrome not found. Please install Google Chrome or pass path explicitly."
}

New-Item -ItemType Directory -Force -Path $ProfileRoot | Out-Null
Write-Host "=== Launching $Slots isolated loopback Chrome profile(s) ==="
for ($i = 0; $i -lt $Slots; $i++) {
  $port = $BasePort + $i
  $dir = Join-Path $ProfileRoot "account_$i"
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  Write-Host "  - Slot #$i (/u/$i): CDP http://127.0.0.1:$port | Profile $dir"
  Start-Process -FilePath $chrome -ArgumentList @(
    "--user-data-dir=$dir",
    "--remote-debugging-address=127.0.0.1",
    "--remote-debugging-port=$port",
    "--no-first-run",
    "--no-default-browser-check",
    "https://gemini.google.com/u/$i/app"
  )
}
Write-Host "Done. Log in manually in each browser window (zero passwords stored)."
