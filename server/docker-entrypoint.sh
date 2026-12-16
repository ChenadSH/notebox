#!/bin/sh
# ============================================================
#  NoteBox 容器启动脚本
#
#  解决的问题：宿主机 bind mount 进来的数据目录（./data）属主通常是 root，
#  而容器内应用以非 root 用户（uid 10001 notebox）运行 → 写不进数据库 →
#  sqlite3.OperationalError: unable to open database file
#
#  做法：以 root 启动 → 修正数据目录属主 → 用 setpriv 降权到 notebox 执行
# ============================================================
set -e

DATA_DIR="${NOTEBOX_DATA_DIR:-/app/data}"

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR" 2>/dev/null || true

  # bind mount 进来的目录属主往往是 root，这里修正成 notebox
  if ! chown -R notebox:notebox "$DATA_DIR" 2>/dev/null; then
    echo "[notebox] 警告：无法修改数据目录 $DATA_DIR 的属主（可能是只读挂载）" >&2
  fi

  # 校验降权后的用户是否真的能写，给出明确提示而不是让应用抛原始异常
  if ! su notebox -s /bin/sh -c "test -w '$DATA_DIR'" 2>/dev/null; then
    echo "[notebox] 警告：notebox 用户对 $DATA_DIR 没有写权限，数据库将无法打开。" >&2
    echo "[notebox] 请检查宿主机目录权限，或在 .env 中改用 docker volume：" >&2
    echo "[notebox]   docker volume create notebox_data && 修改 docker-compose.yml 的 volumes 配置" >&2
  fi

  # 降权执行（setpriv 不会二次解析参数，比 su -c 安全）
  if command -v setpriv >/dev/null 2>&1; then
    exec setpriv --reuid=notebox --regid=notebox --init-groups "$@"
  fi
  exec su notebox -s /bin/sh -c "exec $*"
fi

# 已经是非 root 启动：直接执行
exec "$@"
