#!/usr/bin/env bash
set -euo pipefail

# 启动相互隔离的本地 Chrome/Chromium 配置文件，仅绑定 127.0.0.1 回环 CDP 端口。
# 不读取、不保存任何密码或 Cookies；登录需由用户在本机浏览器内手动完成。

SLOTS="${1:-2}"
BASE_PORT="${2:-9222}"
PROFILE_ROOT="${3:-$HOME/.reelnode-chrome-profiles}"

if ! [[ "$SLOTS" =~ ^[1-9]$ ]]; then
  echo "Usage: $0 [slots: 1-9] [base_port: default 9222] [profile_root]"
  exit 1
fi

CHROME_BIN="${CHROME_BIN:-}"
if [[ -z "$CHROME_BIN" ]]; then
  for cand in google-chrome chromium chromium-browser "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"; do
    if command -v "$cand" >/dev/null 2>&1 || [[ -x "$cand" ]]; then
      CHROME_BIN="$cand"
      break
    fi
  done
fi

if [[ -z "$CHROME_BIN" ]]; then
  echo "ERROR: Chrome/Chromium not found. Set CHROME_BIN=/path/to/chrome."
  exit 1
fi

mkdir -p "$PROFILE_ROOT"
echo "=== Launching $SLOTS isolated loopback Chrome profile(s) ==="
for ((i=0; i<SLOTS; i++)); do
  PORT=$((BASE_PORT + i))
  DIR="$PROFILE_ROOT/account_$i"
  mkdir -p "$DIR"
  echo "  - Slot #$i (/u/$i): CDP http://127.0.0.1:$PORT | Profile $DIR"
  "$CHROME_BIN" \
    --user-data-dir="$DIR" \
    --remote-debugging-address=127.0.0.1 \
    --remote-debugging-port="$PORT" \
    --no-first-run \
    --no-default-browser-check \
    "https://gemini.google.com/u/$i/app" >/dev/null 2>&1 &
done
echo "Done. Log in manually in each browser window (zero passwords stored)."
