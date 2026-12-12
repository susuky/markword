#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

scope=${1:-all}
case "$scope" in
  all|backend|ui|shared) ;;
  *) echo "用法：$0 [all|backend|ui|shared] [測試參數...]" >&2; exit 2 ;;
esac
if (( $# )); then shift; fi

# Use the workspace's SQLite build when provided, as the local service does.
sqlite=("$PWD"/.venv/lib/libsqlite3.so.*)
if [[ -z ${LD_PRELOAD:-} && -f ${sqlite[0]} ]]; then
  export LD_PRELOAD="${sqlite[0]}"
fi

# The running service may be serving frontend/dist from this same checkout.
work=$(mktemp -d /tmp/markword-shared-verify.XXXXXXXX)
trap 'if (( $? == 0 )); then rm -rf -- "$work"; else echo "驗證失敗，保留紀錄於 $work" >&2; fi' EXIT
export MARKWORD_DATABASE_PATH="$work/backend.sqlite3"
export MARKWORD_EXPORT_DIR="$work/exports"
if [[ $scope == backend ]]; then
  .venv/bin/python -m pytest -q --basetemp="$work/pytest" "$@"
  exit
fi
if [[ $scope == all ]]; then
  .venv/bin/python -m pytest -q --basetemp="$work/pytest"
  npm --prefix frontend run lint
  npm --prefix frontend run build -- --outDir "$work/dist"
  npm --prefix frontend run build:pages -- --outDir "$work/dist-pages"
fi

# Avoid competing for the host's inotify instances while running local Vite servers.
export CHOKIDAR_USEPOLLING=true CHOKIDAR_INTERVAL=1000
for suite in ui shared; do
  if [[ $scope == all || $scope == "$suite" ]]; then
    MARKWORD_TEST_DATABASE="$work/$suite.sqlite3" npm --prefix frontend run "test:$suite" -- --output="$work/$suite" "$@"
  fi
done
