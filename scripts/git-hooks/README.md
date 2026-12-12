# 提交前检查（pre-commit）

`git commit` 前跑两段检查，任一命中 `block` 级即拦截提交（退出码 1）：

1. **模块归属**（`check-layout` + `layout.tsv`）：跨仓库乱放、代码放错层、白名单外的新顶层目录
2. **敏感信息**（`pre-commit` 主体 + `rules.tsv` / `allow.txt`）：密钥、令牌、AppID、手机号、邮箱、证件号

只查本次提交新增/修改的行，不追溯历史；历史泄漏用 `--all` 体检。

## 文件

| 路径 | 用途 |
| --- | --- |
| `pre-commit` | 总入口：先跑归属检查，再跑敏感信息扫描 |
| `check-layout` | 模块归属检查：读 `layout.tsv`，按路径判定 |
| `layout.tsv` | 归属规则：`级别 / 规则名 / 类型(allow\|deny\|topdir) / POSIX ERE / 提示`。**每个仓库各写一份** |
| `rules.tsv` | 敏感信息规则：`级别 / 规则名 / 检查对象(content\|path) / grep 标志(i\|-) / POSIX ERE` |
| `allow.txt` | 敏感信息豁免：`path:<glob>` 整文件跳过、`line:<ERE>` 单行豁免、`rule:<name>` 停用规则 |
| `install.sh` | 安装 / 卸载 / 查看状态 |

## 安装（每个克隆一次，幂等）

```bash
bash scripts/git-hooks/install.sh             # 安装（往 .git/hooks/pre-commit 写转发钩子）
bash scripts/git-hooks/install.sh --check     # 查看状态
bash scripts/git-hooks/install.sh --uninstall
```

**为什么是「本地转发钩子」而不是 `core.hooksPath`**：两个仓库的 `.git/hooks/` 里还装着
`post-commit`（提交后自动 push）。一旦把 `core.hooksPath` 指向本目录，那个钩子就失效、
自动 push 静默停摆。所以默认只写一个 `pre-commit` 薄钩子，`cd` 到仓库根后转发到
`scripts/git-hooks/pre-commit`，其余钩子完全不动。

`--hooks-path` 仍保留（旧方式，钩子随仓库分发）：它会接管全部钩子，用之前先确认
`.git/hooks/post-commit` 已不再需要。

## 日常命令

```bash
bash scripts/git-hooks/pre-commit --all      # 全仓体检（敏感信息 + 归属，扫全部已跟踪文件）
bash scripts/git-hooks/pre-commit --warn     # 只提示不拦截
bash scripts/git-hooks/check-layout --all    # 只跑归属检查
DAILY_SECRET_SCAN=off git commit ...         # 本次跳过（敏感信息 + 归属都不跑）
DAILY_LAYOUT_CHECK=off git commit ...        # 本次只跳过归属检查
DAILY_SECRET_SCAN_MAX_LINES=20000            # 单文件新增行上限，超过只提示
git commit --no-verify                       # 绕过全部钩子（不推荐）
```

## 归属规则怎么写

`layout.tsv` 按仓库边界写，三种类型：

- `allow`：命中即整条路径放过，**先于**其它判定（"这个位置本来就合法"的例外，如 baby-growth 的
  `app/miniApp/` 小程序壳、Flyway migration 目录）
- `deny`：路径命中即报告（小程序前端不许进 `baby-growth`；`.java` 不许出 `server/`）
- `topdir`：顶层目录白名单，路径第一段必须命中，否则报告（挡住新建的 `frontend/`、`src/` 这类野目录）

正则按仓库根相对路径整串匹配（`bash [[ =~ ]]`，`LC_ALL=C`），写 POSIX ERE，别用 `**`
（bash 的 `[[ =~ ]]` 里 `**` 等同 `*`，不跨目录）。

## 命中后怎么处理

1. 真实凭据 → 从改动中移除，改用环境变量 / 本地配置 / 部署密钥，并立即轮换。
2. 示例或占位 → 在 `allow.txt` 加 `line:` 豁免（敏感信息）或在 `layout.tsv` 加 `allow` 行（归属），
   写清为什么安全，别整条规则停用。
3. 误报 → 调正则边界，先跑 `--all` 看全仓误报再改。
4. 放错位置 → 按 `AGENTS.md` §2/§3 的目录与分层约定归位，跨仓库只走 HTTP API。

## 约定

- 规则新增/调整后必须跑一次 `--all`，确认全仓 0 命中。
- 数字类规则必须用 `(^|[^0-9A-Za-z])` 锚定边界：十六进制长串里能凑出 11 位数字。
- 全程只用 bash 内建（`[[ =~ ]]`、参数展开），除 `git` 外不 fork 外部进程：Git Bash 每次进程创建约 0.1~1s。
- `pre-commit` / `check-layout` / `rules.tsv` / `allow.txt` / `install.sh` 三个仓库（ai_agents /
  baby-growth / miniprogram）保持一致，改完同步；**`layout.tsv` 例外——按各仓库边界各写一份**。
- 正则里的空白只用 `[[:space:]]`，别写 `\s`：带 `i` 标志的规则会在 bash `nocasematch` 下执行，
  `\s` 会静默失配，整条规则等于漏检。
- 脚本自身目录要同时支持相对 `$0`（git 调用）与绝对 `$0`（被 `pre-commit` 拉起）：只补 `$PWD`
  会把路径拼成 `.../repo//c/.../repo`，表现为"规则文件缺失、静默跳过"。
- **不要删 `trap '' PIPE`**：钩子的报告如果被 `git commit 2>&1 | head` 之类的管道提前关掉，
  默认会被 SIGPIPE 杀死，`exit 1` 根本走不到，Git 就不当成失败 —— 命中了规则却照样提交成功
  （2026-12-12 实测踩到，测试提交还经自动推送上了远端，只能强推回退）。忽略 SIGPIPE 后
  退出码始终由判定决定。
