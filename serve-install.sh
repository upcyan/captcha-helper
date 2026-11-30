#!/usr/bin/env bash
# 本地安装服务：浏览器打开下面的地址即可直接安装/更新脚本，不依赖任何外网。
set -uo pipefail
cd "$(dirname "$0")"

PORT="${1:-8777}"
FILE="captcha-helper.user.js"
VER=$(grep -m1 '@version' "$FILE" | awk '{print $3}')

echo "脚本版本: $VER"
echo "在浏览器打开下面地址安装（ScriptCat / Tampermonkey 会自动接管）:"
echo "  http://127.0.0.1:$PORT/$FILE"
echo "按 Ctrl+C 停止"
echo

if command -v python3 >/dev/null 2>&1; then
  exec python3 -m http.server "$PORT" --bind 127.0.0.1
else
  exec npx --yes http-server -p "$PORT" -a 127.0.0.1
fi
