#!/usr/bin/env bash
# ============================================================
#  本地开发模式（不使用 Docker）
#  用法： bash scripts/dev.sh
#  依赖： pip install -r server/requirements.txt
# ============================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT/server"

export NOTEBOX_DATA_DIR="${NOTEBOX_DATA_DIR:-$REPO_ROOT/data}"
mkdir -p "$NOTEBOX_DATA_DIR"

PY=python3
command -v python3 >/dev/null 2>&1 || PY=python

echo "[notebox] 本地开发模式：http://127.0.0.1:8787  数据目录：$NOTEBOX_DATA_DIR"
exec "$PY" -m uvicorn app.main:app --host 127.0.0.1 --port 8787 --reload
