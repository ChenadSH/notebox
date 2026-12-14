#!/usr/bin/env bash
# ============================================================
#  NoteBox 卸载脚本（保留数据，可加 --purge 一并删除数据）
# ============================================================
set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; BLUE='\033[0;36m'; NC='\033[0m'
info() { printf "${BLUE}[notebox]${NC} %s\n" "$*"; }
ok()   { printf "${GREEN}[notebox]${NC} %s\n" "$*"; }

PURGE=0
[[ "${1:-}" == "--purge" ]] && PURGE=1

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

if docker compose version >/dev/null 2>&1; then COMPOSE="docker compose"
elif command -v docker-compose >/dev/null 2>&1; then COMPOSE="docker-compose"
else echo "未找到 docker compose，无需卸载容器"; COMPOSE=""; fi

if [[ -n "$COMPOSE" ]]; then
  info "停止并移除容器…"
  $COMPOSE down --remove-orphans || true
fi

if [[ "$PURGE" == "1" ]]; then
  info "删除数据目录与备份…"
  rm -rf "$REPO_ROOT/data" "$REPO_ROOT/backups"
  ok "数据已删除"
else
  info "数据已保留在：$REPO_ROOT/data"
  info "如需一并删除，请执行：bash scripts/uninstall.sh --purge"
fi

ok "卸载完成（扩展需在 chrome://extensions 中手动移除）"
