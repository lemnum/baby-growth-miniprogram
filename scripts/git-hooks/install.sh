#!/usr/bin/env bash
# 安装 / 卸载提交前敏感信息扫描钩子。
#
# 做法：把 core.hooksPath 指向本目录（相对仓库根），钩子随仓库分发，
# 每个克隆只需执行一次。注意：设了 core.hooksPath 后 .git/hooks/ 下的钩子不再生效。
#
#   bash scripts/git-hooks/install.sh           # 安装（幂等）
#   bash scripts/git-hooks/install.sh --uninstall
#   bash scripts/git-hooks/install.sh --check   # 只看状态

set -eu

target=scripts/git-hooks
root=$(git rev-parse --show-toplevel)
cd "$root"

action=install
case ${1:-} in
  --uninstall) action=uninstall ;;
  --check)     action=check ;;
  ''|--install) ;;
  *) printf '未知参数：%s\n' "$1" >&2; exit 2 ;;
esac

current=$(git config --get core.hooksPath || true)

case $action in
  check)
    if [ "$current" = "$target" ]; then
      printf '已安装：core.hooksPath = %s\n' "$current"
    else
      printf '未安装：core.hooksPath = %s\n' "${current:-<未设置，使用 .git/hooks>}"
    fi
    exit 0
    ;;
  uninstall)
    if [ "$current" = "$target" ]; then
      git config --unset core.hooksPath
      printf '已卸载：core.hooksPath 已清除（恢复使用 .git/hooks）\n'
    else
      printf '当前未指向 %s，无需卸载\n' "$target"
    fi
    exit 0
    ;;
esac

if [ -n "$current" ] && [ "$current" != "$target" ]; then
  printf '注意：core.hooksPath 原为 %s，将被覆盖为 %s\n' "$current" "$target" >&2
fi

git config core.hooksPath "$target"
chmod +x "$target/pre-commit" "$target/install.sh" 2>/dev/null || true
if git ls-files --error-unmatch "$target/pre-commit" >/dev/null 2>&1; then
  git update-index --chmod=+x "$target/pre-commit" "$target/install.sh" 2>/dev/null || true
fi

printf '已安装：core.hooksPath = %s\n' "$target"
printf '试跑一次全仓体检：bash %s/pre-commit --all\n' "$target"
