#!/usr/bin/env bash
# ============================================================
#  NoteBox 一键安装脚本
#  用法：
#    bash scripts/install.sh                 # 在已克隆的仓库中安装
#    bash scripts/install.sh --repo <URL>    # 从仓库地址克隆并安装
#    curl -fsSL <RAW_URL>/scripts/install.sh | bash -s -- --repo <URL>
# ============================================================
set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;36m'; NC='\033[0m'
info()  { printf "${BLUE}[notebox]${NC} %s\n" "$*"; }
ok()    { printf "${GREEN}[notebox]${NC} %s\n" "$*"; }
warn()  { printf "${YELLOW}[notebox]${NC} %s\n" "$*"; }
fail()  { printf "${RED}[notebox] 失败：%s${NC}\n" "$*" >&2; exit 1; }

REPO_URL=""
PORT=""
INSTALL_DIR=""
ADMIN_USER=""
ADMIN_PASS=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --repo) REPO_URL="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --dir)  INSTALL_DIR="$2"; shift 2 ;;
    --admin-user) ADMIN_USER="$2"; shift 2 ;;
    --admin-password) ADMIN_PASS="$2"; shift 2 ;;
    -h|--help)
      sed -n '2,11p' "$0"; exit 0 ;;
    *) fail "未知参数：$1" ;;
  esac
done

# ------------------------------------------------------------ 1. 环境检查
info "检查依赖…"

if ! command -v docker >/dev/null 2>&1; then
  fail "未找到 docker，请先安装 Docker Desktop：https://www.docker.com/products/docker-desktop/"
fi
DOCKER_OK=$(docker info >/dev/null 2>&1 && echo yes || echo no)
if [[ "$DOCKER_OK" != "yes" ]]; then
  fail "Docker 引擎未运行，请先启动 Docker Desktop（Windows 需先启动 Docker Desktop，Linux 需启动 dockerd）"
fi
if docker compose version >/dev/null 2>&1; then
  COMPOSE="docker compose"
elif command -v docker-compose >/dev/null 2>&1; then
  COMPOSE="docker-compose"
else
  fail "未找到 docker compose，请安装 Docker Compose V2"
fi
ok "docker 就绪：$(docker --version | head -1) / $($COMPOSE version --short 2>/dev/null | head -1)"

# ------------------------------------------------------------ 2. 定位 / 克隆代码
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

if [[ ! -f "$REPO_ROOT/docker-compose.yml" ]]; then
  # 脚本不在仓库内（例如 curl 管道执行），需要克隆
  [[ -n "$REPO_URL" ]] || fail "未检测到仓库，请用 --repo <Git 地址> 指定"
  INSTALL_DIR="${INSTALL_DIR:-$PWD/notebox}"
  info "克隆仓库到 $INSTALL_DIR ..."
  command -v git >/dev/null 2>&1 || fail "未找到 git，请先安装 Git"
  git clone --depth 1 "$REPO_URL" "$INSTALL_DIR"
  REPO_ROOT="$INSTALL_DIR"
fi
cd "$REPO_ROOT"
ok "代码目录：$REPO_ROOT"

# ------------------------------------------------------------ 3. 生成 .env
ENV_FILE="$REPO_ROOT/.env"
if [[ -f "$ENV_FILE" ]]; then
  info "已存在 .env，保留原配置"
else
  info "生成 .env 配置…"
  SECRET=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
  ADMIN=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
  # 指定了账号但没给密码 → 生成一个随机密码（安装完会打印，只显示一次）
  if [[ -n "$ADMIN_USER" && -z "$ADMIN_PASS" ]]; then
    ADMIN_PASS=$(head -c 9 /dev/urandom | od -An -tx1 | tr -d ' \n')
    GENERATED_PASS=1
  fi
  {
    echo "# NoteBox 服务端配置（由 install.sh 生成）"
    echo "# 基础镜像：国内网络建议改成 docker.m.daocloud.io/library/python:3.12-slim"
    echo "PYTHON_IMAGE=${PYTHON_IMAGE:-python:3.12-slim}"
    echo "# pip 源：国内可填 https://pypi.tuna.tsinghua.edu.cn/simple"
    echo "PIP_INDEX_URL=${PIP_INDEX_URL:-}"
    echo "NOTEBOX_PORT=${PORT:-8787}"
    echo "NOTEBOX_TOKEN_TTL=2592000"
    # 必须加引号：否则 source 时 * 会被 shell 展开成目录文件列表
    echo 'NOTEBOX_CORS_ORIGINS="*"'
    echo "NOTEBOX_SECRET=$SECRET"
    echo "NOTEBOX_ADMIN_TOKEN=$ADMIN"
    echo "# 账号密码：两者同时配置 → 启动时自动开户/重置密码（留空则用扩展里的注册入口）"
    echo "NOTEBOX_ADMIN_USER=$ADMIN_USER"
    echo "NOTEBOX_ADMIN_PASSWORD=$ADMIN_PASS"
  } > "$ENV_FILE"
  chmod 600 "$ENV_FILE" 2>/dev/null || true
  ok ".env 已生成"
fi

# 读取端口
set -a
# shellcheck disable=SC1091
source "$ENV_FILE"
set +a
SERVER_PORT="${NOTEBOX_PORT:-8787}"

# 命令行传入的账号密码优先（覆盖 .env 里的同名项），支持重复安装时改账号
if [[ -n "$ADMIN_USER" ]]; then
  if [[ -z "$ADMIN_PASS" ]]; then
    ADMIN_PASS=$(head -c 9 /dev/urandom | od -An -tx1 | tr -d ' \n')
    GENERATED_PASS=1
  fi
  if grep -q '^NOTEBOX_ADMIN_USER=' "$ENV_FILE"; then
    sed -i "s|^NOTEBOX_ADMIN_USER=.*|NOTEBOX_ADMIN_USER=$ADMIN_USER|" "$ENV_FILE"
  else
    echo "NOTEBOX_ADMIN_USER=$ADMIN_USER" >> "$ENV_FILE"
  fi
  if grep -q '^NOTEBOX_ADMIN_PASSWORD=' "$ENV_FILE"; then
    sed -i "s|^NOTEBOX_ADMIN_PASSWORD=.*|NOTEBOX_ADMIN_PASSWORD=$ADMIN_PASS|" "$ENV_FILE"
  else
    echo "NOTEBOX_ADMIN_PASSWORD=$ADMIN_PASS" >> "$ENV_FILE"
  fi
  chmod 600 "$ENV_FILE" 2>/dev/null || true
  ok "账号密码已写入 .env：$ADMIN_USER"
fi

mkdir -p "$REPO_ROOT/data"

# 数据目录属主预置：容器内以 uid 10001(notebox) 运行，
# 宿主机目录若是 root 属主会导致「unable to open database file」
if [ "$(id -u)" = "0" ]; then
  chown -R 10001:10001 "$REPO_ROOT/data" 2>/dev/null || true
fi

# ------------------------------------------------------------ 探测 pip 源
# 国内服务器直连 pypi.org / files.pythonhosted.org 常常超时，
# 这里实测各源的下载速度，自动挑最快的写进 .env
# 注意：用「项目页」测速（小文件、快），但写进配置的是「索引地址」
pick_pip_index() {
  local off_probe="https://pypi.org/simple/fastapi/" off_index=""
  local tsu_probe="https://pypi.tuna.tsinghua.edu.cn/simple/fastapi/" tsu_index="https://pypi.tuna.tsinghua.edu.cn/simple"
  local ali_probe="https://mirrors.aliyun.com/pypi/simple/fastapi/" ali_index="https://mirrors.aliyun.com/pypi/simple"
  local t_off=99 t_tsu=99 t_ali=99

  if ! command -v curl >/dev/null 2>&1; then
    echo ""
    return
  fi

  probe() {  # $1=url → 打印耗时秒（失败返回 99）
    local out
    out=$(curl -sS -o /dev/null -w '%{time_total}' --max-time 12 "$1" 2>/dev/null) || out=""
    if [[ -z "$out" || "$out" == "0" ]]; then echo "99"; else echo "$out"; fi
  }

  t_off=$(probe "$off_probe")
  t_tsu=$(probe "$tsu_probe")
  t_ali=$(probe "$ali_probe")

  local best="" best_t=99
  if awk "BEGIN{exit !($t_tsu < $best_t)}" 2>/dev/null; then best="$tsu_index"; best_t="$t_tsu"; fi
  if awk "BEGIN{exit !($t_ali < $best_t)}" 2>/dev/null; then best="$ali_index"; best_t="$t_ali"; fi
  # 官方源更快就用官方源（保持海外服务器的速度）
  if awk "BEGIN{exit !($t_off < $best_t)}" 2>/dev/null; then best="$off_index"; best_t="$t_off"; fi

  echo "$best"
}

if [[ -z "${PIP_INDEX_URL:-}" ]]; then
  info "探测 pip 源…"
  DETECTED_PIP=$(pick_pip_index)
  if [[ -n "$DETECTED_PIP" ]]; then
    info "检测到国内镜像更快，已选用：$DETECTED_PIP"
    # 写回 .env
    if grep -q '^PIP_INDEX_URL=' "$ENV_FILE"; then
      sed -i "s|^PIP_INDEX_URL=.*|PIP_INDEX_URL=$DETECTED_PIP|" "$ENV_FILE"
    else
      echo "PIP_INDEX_URL=$DETECTED_PIP" >> "$ENV_FILE"
    fi
    set -a
    # shellcheck disable=SC1091
    source "$ENV_FILE"
    set +a
  else
    info "官方源可用，使用默认 pypi.org"
  fi
fi

# 端口占用预检（避免 Docker 抛出难懂的 "port is already allocated"）
# 本项目自己的容器占着这个端口是正常的（重建时会自动替换）
PORT_OWNER=$(docker ps --format '{{.Names}}\t{{.Ports}}' 2>/dev/null \
  | awk -v p=":${SERVER_PORT}->" '$2 ~ p {print $1; exit}')
if [[ -n "$PORT_OWNER" ]]; then
  if [[ "$PORT_OWNER" == "notebox-server" ]]; then
    info "端口 ${SERVER_PORT} 由本项目容器占用，重建时会自动替换"
  else
    fail "端口 ${SERVER_PORT} 已被容器「${PORT_OWNER}」占用。请修改 .env 里的 NOTEBOX_PORT 后重试"
  fi
else
  if command -v ss >/dev/null 2>&1 && ss -ltn 2>/dev/null | awk '{print $4}' | grep -qE "[:.]${SERVER_PORT}\$"; then
    fail "端口 ${SERVER_PORT} 已被占用。请修改 .env 里的 NOTEBOX_PORT 后重试（例：NOTEBOX_PORT=8899）"
  fi
  if command -v netstat >/dev/null 2>&1 && netstat -ano 2>/dev/null | grep -qE "[:.]${SERVER_PORT} +.*LISTENING"; then
    fail "端口 ${SERVER_PORT} 已被占用。请修改 .env 里的 NOTEBOX_PORT 后重试（例：NOTEBOX_PORT=8899）"
  fi
fi

# ------------------------------------------------------------ 4. 构建并启动
info "构建镜像（首次可能需要几分钟）…"
$COMPOSE build
info "启动服务…"
$COMPOSE up -d --remove-orphans

# ------------------------------------------------------------ 5. 健康检查
info "等待服务就绪…"
READY=0
for i in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:${SERVER_PORT}/api/health" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 2
done

if [[ "$READY" != "1" ]]; then
  warn "服务未在预期时间内就绪，最近日志："
  $COMPOSE logs --tail 40 notebox || true
  fail "启动失败"
fi

HEALTH=$(curl -fsS "http://127.0.0.1:${SERVER_PORT}/api/health")
ok "服务已就绪：$HEALTH"

# ------------------------------------------------------------ 6. 输出使用说明
LAN_IP=$(hostname -I 2>/dev/null | awk '{print $1}')
[[ -z "$LAN_IP" ]] && LAN_IP=$(ipconfig getifaddr en0 2>/dev/null || true)

cat <<EOF

$(printf "${GREEN}=================================================${NC}")
$(printf "${GREEN}  NoteBox 安装完成${NC}")
$(printf "${GREEN}=================================================${NC}")

  本机访问：http://127.0.0.1:${SERVER_PORT}
$( [[ -n "$LAN_IP" ]] && echo "  局域网：http://${LAN_IP}:${SERVER_PORT}" )
  接口文档：http://127.0.0.1:${SERVER_PORT}/api/docs

  数据目录：$REPO_ROOT/data      （SQLite，备份直接复制该目录）
  配置文件：$REPO_ROOT/.env

$(printf "${YELLOW}  接下来：${NC}")
  1. 打开 chrome://extensions ，右上角开启「开发者模式」
  2. 点击「加载已解压的扩展程序」，选择目录：
     $REPO_ROOT/extension
  3. 点击扩展图标 → 右上角 ⚙ 设置 → 填入服务器地址：
     http://127.0.0.1:${SERVER_PORT}
$( [[ -n "$ADMIN_USER" ]] && echo "     然后点「登录并保存令牌」，账号：$ADMIN_USER" )
$( [[ -z "$ADMIN_USER" ]] && echo "     然后点「注册新账号」创建首个账号（用户名/密码自定）" )
  4. 回到笔记库点击「⟳ 同步」即可多端同步

$(printf "${BLUE}  常用命令：${NC}")
  启动/停止：  $COMPOSE up -d / $COMPOSE down
  查看日志：   $COMPOSE logs -f notebox
  更新版本：   bash scripts/update.sh

EOF

if [[ -n "$ADMIN_USER" ]]; then
  echo
  printf "${GREEN}  登录账号${NC}\n"
  printf "    用户名：%s\n" "$ADMIN_USER"
  printf "    密码：  %s\n" "$ADMIN_PASS"
  if [[ "${GENERATED_PASS:-0}" == "1" ]]; then
    printf "${YELLOW}    ⚠ 随机生成，只显示这一次；建议立刻在扩展里改掉，或写进 .env 妥善保存${NC}\n"
  fi
  printf "${BLUE}    改密码：扩展设置页登录后 → 账号；或直接改 .env 的 NOTEBOX_ADMIN_PASSWORD 后 ${COMPOSE} up -d${NC}\n"
  echo
fi

ok "安装脚本执行完毕。"
