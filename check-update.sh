#!/usr/bin/env bash
# 检查脚本更新链路是否可用：远程能不能取到、版本对不对、头部是否完整。
set -uo pipefail
cd "$(dirname "$0")"

LOCAL_VER=$(grep -m1 '@version' captcha-helper.user.js | awk '{print $3}')
echo "本地版本: $LOCAL_VER"
echo

URLS=(
  "https://gh-proxy.com/https://raw.githubusercontent.com/upcyan/captcha-helper/main/captcha-helper.user.js"
  "https://ghproxy.net/https://raw.githubusercontent.com/upcyan/captcha-helper/main/captcha-helper.user.js"
  "https://raw.githubusercontent.com/upcyan/captcha-helper/main/captcha-helper.user.js"
  "https://cdn.jsdelivr.net/gh/upcyan/captcha-helper@main/captcha-helper.user.js"
)

ok=0
for u in "${URLS[@]}"; do
  out=$(mktemp)
  code=$(curl -sL -o "$out" -w "%{http_code}" -m 20 "$u" 2>/dev/null)
  if [ "$code" = "200" ] && head -1 "$out" | grep -q "==UserScript=="; then
    ver=$(grep -m1 '@version' "$out" | awk '{print $3}')
    has_update=$(grep -c '@updateURL' "$out")
    if [ "$ver" = "$LOCAL_VER" ]; then
      printf "  OK    %-22s ver=%s updateURL=%s\n" "$(echo "$u" | cut -c1-22)" "$ver" "$has_update"
      ok=1
    else
      printf "  STALE %-22s 远程=%s 本地=%s\n" "$(echo "$u" | cut -c1-22)" "$ver" "$LOCAL_VER"
    fi
  else
    printf "  FAIL  %-22s HTTP %s\n" "$(echo "$u" | cut -c1-22)" "$code"
  fi
  rm -f "$out"
done

echo
if [ "$ok" = "1" ]; then
  echo "至少一个源可用，脚本能被更新。"
else
  echo "所有源都不可用——脚本可能没推送到远端，或网络全被挡。"
  exit 1
fi
