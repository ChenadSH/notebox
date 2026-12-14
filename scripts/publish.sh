#!/usr/bin/env bash
# ============================================================
#  NoteBox 发布脚本：把本地提交推送到 GitHub 仓库
#  用法：
#    bash scripts/publish.sh                 # 仓库已存在 → 直接推送
#    GITHUB_TOKEN=xxx bash scripts/publish.sh # 自动创建仓库后推送
#  远程地址默认 git@github.com:ChenadSH/notebox.git，可用 REMOTE 覆盖
# ============================================================
set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; BLUE='\033[0;36m'; NC='\033[0m'
info() { printf "${BLUE}[notebox]${NC} %s\n" "$*"; }
ok()   { printf "${GREEN}[notebox]${NC} %s\n" "$*"; }
fail() { printf "${RED}[notebox] 失败：%s${NC}\n" "$*" >&2; exit 1; }

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

REMOTE="${REMOTE:-$(git remote get-url origin 2>/dev/null || echo 'git@github.com:ChenadSH/notebox.git')}"
OWNER=$(echo "$REMOTE" | sed -E 's#.*[:/]([^/]+)/([^/]+)(\.git)?$#\1#')
NAME=$(echo "$REMOTE" | sed -E 's#.*[:/]([^/]+)/([^/]+)(\.git)?$#\2#')
NAME="${NAME%.git}"

command -v git >/dev/null 2>&1 || fail "未找到 git"
[[ -d .git ]] || fail "当前目录不是 git 仓库"

if [[ -n "$(git status --porcelain)" ]]; then
  info "存在未提交的改动："
  git status --short
  fail "请先提交后再发布（git add -A && git commit -m '...'）"
fi

BRANCH=$(git rev-parse --abbrev-ref HEAD)
info "仓库：$REMOTE   分支：$BRANCH"

# ---------- 远程仓库不存在则创建 ----------
if git ls-remote "$REMOTE" >/dev/null 2>&1; then
  info "远程仓库已存在，跳过创建"
elif [[ -n "${GITHUB_TOKEN:-}" ]]; then
  info "远程仓库不存在，正在通过 API 创建…"
  CREATE=$(curl -s -X POST "https://api.github.com/user/repos" \
    -H "Authorization: token ${GITHUB_TOKEN}" \
    -H "Content-Type: application/json" \
    -d "{\"name\":\"${NAME}\",\"description\":\"Chrome 扩展 + Docker 自建同步服务的个人笔记系统\",\"private\":false,\"auto_init\":false}")
  if echo "$CREATE" | grep -q '"full_name"'; then
    ok "仓库已创建：$(echo "$CREATE" | python -c 'import sys,json;print(json.load(sys.stdin)["html_url"])' 2>/dev/null || echo "$NAME")"
  else
    fail "创建失败：$CREATE"
  fi
else
  fail "远程仓库不存在。请先在 https://github.com/new 创建「${NAME}」（选 Public），或设置 GITHUB_TOKEN 环境变量后重试"
fi

# ---------- 推送 ----------
info "推送分支…"
git push -u "$REMOTE" "$BRANCH"

TAGS=$(git tag --points-at HEAD)
if [[ -n "$TAGS" ]]; then
  info "推送标签：$TAGS"
  git push "$REMOTE" "$TAGS"
  ok "标签已推送，GitHub Actions 将自动发布 Release 与 Docker 镜像"
fi

ok "发布完成 🎉"
echo
echo "  仓库地址：https://github.com/$OWNER/$NAME"
echo "  CI 状态： https://github.com/$OWNER/$NAME/actions"
echo "  扩展安装：git clone https://github.com/$OWNER/$NAME.git && cd $NAME && bash scripts/install.sh"
echo
