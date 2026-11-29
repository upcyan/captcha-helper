#!/usr/bin/env bash
# 启动本地验证码识别服务
set -euo pipefail
cd "$(dirname "$0")"
PY=".venv/bin/python"
[ -x "$PY" ] || { echo "缺少 venv，请先执行：python3 -m venv .venv && .venv/bin/pip install -i https://mirrors.aliyun.com/pypi/simple ddddocr"; exit 1; }
exec "$PY" ocr_server.py "$@"
