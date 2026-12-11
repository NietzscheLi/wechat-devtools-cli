#!/usr/bin/env sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

if ! command -v node >/dev/null 2>&1; then
  echo "[FAIL] 未找到 Node.js；请安装 Node.js 18+ 并确保 node 在 PATH 中。" >&2
  exit 1
fi

exec node "$SCRIPT_DIR/wechat-devtools.mjs" "$@"
