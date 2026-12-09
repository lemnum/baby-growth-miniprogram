# 提交前敏感信息扫描（pre-commit）

提交前拦截密钥、令牌、AppID、手机号、邮箱、证件号等疑似泄漏。
**只扫本次提交新增/修改的行**，不追溯历史；已入库的历史泄漏用 `--all` 体检发现。

## 文件

| 路径 | 用途 |
| --- | --- |
| `pre-commit` | 扫描入口：读 `rules.tsv` / `allow.txt`，命中 block 级规则即拦截（退出码 1） |
| `rules.tsv` | 规则表：`级别 / 规则名 / 检查对象(content\|path) / grep 标志(i\|-) / POSIX ERE` |
| `allow.txt` | 豁免清单：`path:<glob>` 整文件跳过、`line:<ERE>` 单行豁免、`rule:<name>` 停用整条规则 |
| `install.sh` | 安装 / 卸载 / 查看状态：把 `core.hooksPath` 指向本目录 |

## 安装（每个克隆一次，幂等）

```bash
bash scripts/git-hooks/install.sh            # 安装
bash scripts/git-hooks/install.sh --check    # 查看状态
bash scripts/git-hooks/install.sh --uninstall
```

设了 `core.hooksPath` 后 `.git/hooks/` 下的钩子不再生效；卸载后自动恢复。

## 日常命令

```bash
bash scripts/git-hooks/pre-commit --all      # 全仓体检（扫全部已跟踪文件）
bash scripts/git-hooks/pre-commit --warn     # 只提示不拦截
DAILY_SECRET_SCAN=off git commit ...         # 本次跳过扫描
DAILY_SECRET_SCAN_MAX_LINES=20000            # 单文件新增行上限，超过只提示
git commit --no-verify                       # 绕过全部钩子（不推荐）
```

## 命中后怎么处理

1. 真实凭据 → 从改动中移除，改用环境变量 / 本地配置 / 部署密钥，并立即轮换。
2. 示例或占位 → 在 `allow.txt` 加 `line:` 豁免，写清为什么安全，别整条规则停用。
3. 误报 → 调 `rules.tsv` 的正则边界，先跑 `--all` 看全仓误报再改。

## 约定

- 规则新增/调整后必须跑一次 `--all`，确认全仓无误报。
- 数字类规则必须用 `(^|[^0-9A-Za-z])` 锚定边界：十六进制长串里能凑出 11 位数字。
- 全程只用 bash 内建（`[[ =~ ]]`、参数展开），不 fork `grep`/`sed`/`awk`：Git Bash 每次进程创建约 0.1~1s。
- 工作区三个仓库（ai_agents / baby-growth / miniprogram）各带一份，改规则记得同步三处。
- 正则里的空白只用 `[[:space:]]`，别写 `\s`：带 `i` 标志的规则会在 bash `nocasematch` 下执行，`\s` 会静默失配，整条规则等于漏检。
