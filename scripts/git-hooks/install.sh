#!/usr/bin/env bash
# 安装 / 卸载提交前检查钩子（敏感信息扫描 + 模块归属检查）。
#
# 默认用「本地调度器」方式：往 .git/hooks/pre-commit 写一个只做转发的薄钩子。
# 这样 .git/hooks/post-commit（自动推送）不受影响，也不会把 core.hooksPath 抢走。
# 检查逻辑本身随仓库分发（scripts/git-hooks/），每个克隆只需安装一次。
#
#   bash scripts/git-hooks/install.sh             # 安装本地调度器（推荐，幂等）
#   bash scripts/git-hooks/install.sh --uninstall # 卸载
#   bash scripts/git-hooks/install.sh --check     # 只看状态
#   bash scripts/git-hooks/install.sh --hooks-path # 改用 core.hooksPath（会接管全部钩子，
#                                                  #  .git/hooks/post-commit 将不再生效）
#
# 注意：设了 core.hooksPath 后 Git 只认该目录下的钩子。

set -eu

target=scripts/git-hooks
root=$(git rev-parse --show-toplevel)
cd "$root"

action=install
case ${1:-} in
  --uninstall)  action=uninstall ;;
  --check)      action=check ;;
  --hooks-path) action=hookspath ;;
  ''|--install|--local) ;;
  *) printf '未知参数：%s\n' "$1" >&2; exit 2 ;;
esac

current=$(git config --get core.hooksPath || true)
dispatcher=.git/hooks/pre-commit
marker='# managed by scripts/git-hooks/install.sh'

case $action in
  check)
    if [ -f "$dispatcher" ] && grep -qF "$marker" "$dispatcher" 2>/dev/null; then
      printf '已安装（本地调度器）：%s\n' "$dispatcher"
    else
      printf '未安装本地调度器：%s 不存在或不是本脚本生成\n' "$dispatcher"
    fi
    if [ -n "$current" ]; then
      printf 'core.hooksPath = %s（若指向 %s，则本地调度器不被使用）\n' "$current" "$target"
    else
      printf 'core.hooksPath = <未设置>\n'
    fi
    exit 0
    ;;
  uninstall)
    if [ -f "$dispatcher" ] && grep -qF "$marker" "$dispatcher" 2>/dev/null; then
      rm -f "$dispatcher"
      printf '已卸载：%s 已删除\n' "$dispatcher"
    else
      printf '本地调度器不存在（或不是本脚本生成），未改动\n'
    fi
    if [ "$current" = "$target" ]; then
      git config --unset core.hooksPath
      printf '已卸载：core.hooksPath 已清除（恢复使用 .git/hooks）\n'
    fi
    exit 0
    ;;
  hookspath)
    if [ -n "$current" ] && [ "$current" != "$target" ]; then
      printf '注意：core.hooksPath 原为 %s，将被覆盖为 %s\n' "$current" "$target" >&2
    fi
    if [ -f .git/hooks/post-commit ]; then
      printf '警告：.git/hooks/post-commit 存在，切到 core.hooksPath 后它将不再生效。\n' >&2
    fi
    git config core.hooksPath "$target"
    chmod +x "$target/pre-commit" "$target/check-layout" "$target/install.sh" 2>/dev/null || true
    if git ls-files --error-unmatch "$target/pre-commit" >/dev/null 2>&1; then
      git update-index --chmod=+x "$target/pre-commit" "$target/check-layout" "$target/install.sh" 2>/dev/null || true
    fi
    printf '已安装：core.hooksPath = %s\n' "$target"
    exit 0
    ;;
esac

if [ -n "$current" ]; then
  printf '注意：core.hooksPath 已设为 %s，Git 只会用那里的钩子，本地调度器不会生效。\n' "$current" >&2
  printf '      要恢复本方式：bash %s/install.sh --uninstall 后重装，并清除 core.hooksPath。\n' "$target" >&2
fi

# 调度器只做转发：真正的检查在 scripts/git-hooks/pre-commit（随仓库分发、可 review）
cat > "$dispatcher" <<'HOOK'
#!/usr/bin/env bash
# managed by scripts/git-hooks/install.sh（本地文件，不进版本库；重装会覆盖）
# 只做转发，检查逻辑见 scripts/git-hooks/pre-commit。
set -u
root=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0
cd -- "$root" || exit 0
[ -f scripts/git-hooks/pre-commit ] || exit 0
exec bash scripts/git-hooks/pre-commit "$@"
HOOK
chmod +x "$dispatcher"

chmod +x "$target/pre-commit" "$target/check-layout" "$target/install.sh" 2>/dev/null || true
if git ls-files --error-unmatch "$target/pre-commit" >/dev/null 2>&1; then
  git update-index --chmod=+x "$target/pre-commit" "$target/check-layout" "$target/install.sh" 2>/dev/null || true
fi

printf '已安装（本地调度器）：%s\n' "$dispatcher"
printf '试跑一次全仓体检：bash %s/pre-commit --all\n' "$target"
