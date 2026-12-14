#!/usr/bin/env bash
# ============================================================
#  NoteBox 一键更新脚本
#  流程：备份数据 → 拉取最新代码 → 重建镜像 → 重启 → 健康检查
#  失败自动回滚（代码 + 数据库）
# ============================================================
set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;36m'; NC='\033[0m'
info() { printf "${BLUE}[notebox]${NC} %s\n" "$*"; }
ok()   { printf "${GREEN}[notebox]${NC} %s\n" "$*"; }
warn() { printf "${YELLOW}[notebox]${NC} %s\n" "$*"; }
fail() { printf "${RED}[notebox] 失败：%s${NC}\n" "$*" >&2; exit 1; }

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

command -v docker >/dev/null 2>&1 || fail "未找到 docker"
docker info >/dev/null 2>&1 || fail "Docker 引擎未运行，请先启动 Docker Desktop"
if docker compose version >/dev/null 2>&1; then COMPOSE="docker compose"
elif command -v docker-compose >/dev/null 2>&1; then COMPOSE="docker-compose"
else fail "未找到 docker compose"; fi

ENV_FILE="$REPO_ROOT/.env"
if [[ -f "$ENV_FILE" ]]; then
  set -a; source "$ENV_FILE"; set +a
fi
SERVER_PORT="${NOTEBOX_PORT:-8787}"

STAMP=$(date +%Y%m%d-%H%M%S)
BACKUP_DIR="$REPO_ROOT/backups"
mkdir -p "$BACKUP_DIR"

# ------------------------------------------------------------ 1. 备份数据
info "备份数据库…"
BACKUP_FILE="$BACKUP_DIR/data-$STAMP.tar.gz"
if [[ -d "$REPO_ROOT/data" ]]; then
  tar -czf "$BACKUP_FILE" -C "$REPO_ROOT" data
  ok "备份完成：$BACKUP_FILE"
else
  warn "未发现 data 目录，跳过备份"
fi

# ------------------------------------------------------------ 2. 拉取代码
OLD_COMMIT=""
if [[ -d "$REPO_ROOT/.git" ]] && command -v git >/dev/null 2>&1; then
  OLD_COMMIT=$(git rev-parse --short HEAD 2>/dev/null || echo "")
  if git remote get-url origin >/dev/null 2>&1; then
    info "拉取最新代码…"
    if ! git fetch --all --tags --prune; then
      warn "拉取失败（网络或远程不可达），继续使用本地代码执行更新"
    elif ! git pull --ff-only; then
      warn "无法快进合并，已保留当前代码继续执行更新"
    fi
    NEW_COMMIT=$(git rev-parse --short HEAD)
    if [[ "$OLD_COMMIT" == "$NEW_COMMIT" ]]; then
      info "代码已是最新（$NEW_COMMIT）"
    else
      ok "代码已更新：$OLD_COMMIT → $NEW_COMMIT"
    fi
  else
    warn "仓库没有配置远程地址，跳过代码拉取"
  fi
else
  warn "当前目录不是 git 仓库，跳过代码拉取"
fi

# ------------------------------------------------------------ 3. 重建并重启
info "重建镜像并重启服务…"
if ! $COMPOSE build; then
  warn "镜像构建失败，尝试回滚…"
  [[ -n "$OLD_COMMIT" ]] && git -C "$REPO_ROOT" checkout -q "$OLD_COMMIT"
  $COMPOSE up -d --build || true
  fail "构建失败，已回滚到 $OLD_COMMIT"
fi

$COMPOSE up -d --remove-orphans

# ------------------------------------------------------------ 4. 健康检查
info "等待服务就绪…"
READY=0
for i in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:${SERVER_PORT}/api/health" >/dev/null 2>&1; then
    READY=1; break
  fi
  sleep 2
done

if [[ "$READY" != "1" ]]; then
  warn "新版本启动失败，开始回滚…"
  $COMPOSE logs --tail 40 notebox || true
  if [[ -n "$OLD_COMMIT" ]]; then
    git -C "$REPO_ROOT" checkout -q "$OLD_COMMIT"
    $COMPOSE up -d --build || true
  fi
  if [[ -f "$BACKUP_FILE" ]]; then
    warn "恢复数据库备份…"
    rm -rf "$REPO_ROOT/data"
    tar -xzf "$BACKUP_FILE" -C "$REPO_ROOT"
  fi
  fail "更新失败，已回滚"
fi

ok "更新完成，服务运行正常"
echo
echo "  备份文件：$BACKUP_FILE"
echo "  服务地址：http://127.0.0.1:${SERVER_PORT}"
echo "  查看日志：$COMPOSE logs -f notebox"
echo "  如需回滚：git checkout $OLD_COMMIT && $COMPOSE up -d --build"
echo
