#!/usr/bin/env bash
# 开发机 cargo 入口：补上 pip cmake/ninja 和 CEF_PATH，默认 --no-default-features（与 tauri:dev 一致）。
set -euo pipefail
export PATH="$HOME/Library/Python/3.9/bin:$HOME/Library/Python/3.12/bin:$PATH"
export CEF_PATH="${CEF_PATH:-$HOME/.local/share/cef}"
if [[ "$(uname -s)" == Darwin ]]; then
  # 保留堆栈的源码行号，并将调试符号打包到 dSYM，避免堆积逐编译单元的 .o。
  export CARGO_PROFILE_DEV_DEBUG="${CARGO_PROFILE_DEV_DEBUG:-line-tables-only}"
  export CARGO_PROFILE_DEV_SPLIT_DEBUGINFO="${CARGO_PROFILE_DEV_SPLIT_DEBUGINFO:-packed}"
fi
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/src-tauri"
has_feat=0
for arg in "$@"; do
  case "$arg" in
    --features|--no-default-features|--all-features) has_feat=1 ;;
  esac
done
if [[ "$has_feat" -eq 0 ]]; then
  exec cargo "$@" --no-default-features
fi
exec cargo "$@"
