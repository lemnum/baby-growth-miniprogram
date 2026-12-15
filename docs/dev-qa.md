# 本地联调步骤（前端 ↔ 后端）

本文只写「怎么把这条路走通」以及**会卡住人的地方**。接口字段以
`../../baby-growth/docs/api/` 为准，这里不重复。

## 1. 起后端

在 `baby-growth` 根目录：

```bash
./gradlew :server:bootstrap:bootRun
```

等日志出现 `Started BabyGrowthApplication` 后确认连通：

```bash
curl http://127.0.0.1:8080/api/health/db     # {"database":"UP"}
```

### 1.1 给开发手机号发一条邀请（必做一次）

准入只由邀请控制：邀请码和「被邀请的手机号」是同一件事的两种钥匙。新手机号没有邀请时，
在「发验证码」这一步会稳定拿到 `403 / 3003 这个手机号还没有被邀请`，看起来像前端传错了参数。

```bash
# 按手机号邀请：之后用这个号在登录页收短信就能进
python server/scripts/dev-grant-invite.py --phone 13900001234 \
    --db ./server/bootstrap/data/baby-growth.db

# 或者生成一个邀请码，在「输入邀请码」那一屏用
python server/scripts/dev-grant-invite.py --code --db ./server/bootstrap/data/baby-growth.db
```

脚本只是往 `registration_invite` 插一条，等价于管理员在「管理」页点一次「发邀请」。
**不要用打开 `registration_open` 的方式来绕过**：那等于任何微信点开小程序就有账号，
两种邀请都成了摆设——本地看着能跑，上线会被真实准入规则打回来。

配置每次请求现读，插完邀请**不用重启**服务。

> **`--db` 为什么这么长**：`bootRun` 的工作目录是 `server/bootstrap`，
> 所以 `./data/baby-growth.db` 实际落在 `server/bootstrap/data/` 下，
> 不是仓库根目录的 `data/`。写错路径脚本会报「找不到数据库」。
> 自己指定过 `DB_PATH` 的话，用同一个路径。

## 2. 起前端

微信开发者工具 → 导入 `miniprogram/` 目录 → 详情 → 本地设置 → 勾选
**「不校验合法域名、web-view（业务域名）、TLS 版本以及 HTTPS 证书」**。

本机配置写在 `config/local.js`（由 `config/local.example.js` 复制，已 gitignore）：

| 配置 | 默认 | 说明 |
|---|---|---|
| `apiBaseUrl` | `http://127.0.0.1:8080/api` | 真机预览要换成电脑的局域网 IP，`127.0.0.1` 在手机上指向手机自己 |
| `devOpenid` | `'dev-openid-001'` | 见下；只在「开发者工具模拟器」（develop + platform=devtools）生效 |

线上地址固定在 `config/index.js`，体验版/正式版不会读 `local.js`，也不会带 `devOpenid`。

### 2.1 `devOpenid` 是干什么的

后端 `app.wechat.mock=true` 时，`MockWechatClient` 把收到的 `code` 原样当 openid：

```
code = "mock:xxx"  →  openid = "xxx"（去掉前缀）
其他任何 code      →  openid = code 本身
```

而 `wx.login()` **每次返回的 code 都不同**。不加处理的话每次静默登录都是一个新用户，
永远停在「没有家庭」的空态，登录链路根本走不完。

所以 `devOpenid` 非空时，`auth.js` 不发 `wx.login`，直接发 `mock:<devOpenid>` 当 code。
换 openid 就等于换一个用户，测多用户场景直接改这个值。

**接真实 appid + secret（`WECHAT_MOCK=false`）后，`devOpenid` 仍可留在 local.js**：
`config/index.js` 只在开发者工具模拟器返回它；体验版/正式版/提审版本（envVersion 也是 develop）恒为空串，不会把 `mock:xxx`
当 code 发给微信（会拿到 `502 / 9002`）。

## 3. 验证码从哪看

本地短信走 `LoggingSmsSender`（`SMS_PROVIDER=log`），验证码只打在**后端控制台**：

```
【本地短信】发送登录验证码 phone=139****1234 code=482913
```

真机联调时就是靠人肉看这一行。没有接真实短信通道，别去找手机。

## 4. 走一遍完整链路

新用户不存在「先逛一逛」的可能：`needInvite=true` 时就跳登录页，拿到邀请后才能进。
所以下面 6 步是**严格顺序**，跳不过去。

| # | 操作 | 预期 | 失败时看 |
|---|---|---|---|
| 1 | 首次进入首页 | 自动跳登录页（新用户 `needInvite=true`），默认停在手机号那一屏 | 停在首页不动 → `devOpenid` 没设，每次都新用户 |
| 2 | 输手机号 → 获取验证码 → 填后端日志里那 6 位 → 登录 | 回首页，显示「还没有属于你们的家庭」 | `3003` 这个号没被邀请（跑 1.1 的脚本）；`1003` 码过期；`1001` captchaToken 复用 |
| 3 | 点「创建家庭」→ 输入名字 → 确认 | 显示「XX 还没有宝宝档案」 | `1005` 名字为空或超 20 字；`3008` 配额满 |
| 4 | 点「添加宝宝」→ 填名字 + 生日 → 保存 | 回首页，顶部宝宝栏出现 | `1006` 名字超 12 字；`1007` 生日非法；`3007` 不是 owner |
| 4.1 | 宝宝栏点「档案」→ 改名 / 改生日 → 保存 | 回首页，宝宝栏与时间轴卡片上的孩子名一起变 | 只有一处变 → 名字被冗余存进了 `diary`，应该 join |
| 4.2 | 家长（非创建者）进档案页 | 能看不能改，下方写明"创建者关闭了编辑权限" | 还能改 → `canEdit` 没按 `child.edit` 算；`3007` 是服务端拦下了 |
| 4.3 | 档案页点某位家人 → 输入「妈妈」 | 该行显示"妈妈"，再改一次仍是**一行** | 出现两行 → 写入变成 append，不是 upsert |
| 4.4 | 清空称谓（输入框留空确认） | 显示灰色「家庭成员」 | 显示空白 → 落库写了空串而不是 `NULL` |
| 4.5 | 家长点别人那一行 | 提示"只能改自己的称谓" | 弹出输入框 → `editable` 服务端没算对 |
| 4.6 | 宝宝名下还有日记 → 点删除 | 弹窗说"还有 N 条记录"，按钮置灰 | 直接删掉了 → `3015` 没生效（这是最危险的一条：N 条日记会一起失去入口） |
| 4.7 | 删掉该宝宝所有日记（进回收站）→ 再删档案 | 删除成功，回首页宝宝栏少一个 | 仍提示还有记录 → 把回收站里的也算进去了，档案会永远删不掉 |
| 4.8 | 删除已绑定 kid 的档案 | 弹窗额外提示"该账号将看不到任何内容" | 没提示 → `boundAccount` 没回填 |
| 4.9 | 编辑宝宝档案 → 更换头像/背景 → 从手机相册或拍照上传 | 上传后预览生效，点「保存」后重进仍在；不上传时仍可从家庭相册挑 | 弹层只有"去发日记" → 本地入口漏了；第二天图裂 → 服务端孤儿清理没跳过档案引用 |
| 4.10 | 家庭设置 → 编辑名称与封面 → 从手机相册/拍照上传 → 保存 | 上传过了才回填预览（上传即审），点保存才写库；家庭相册挑图仍可用 | `AUDIT_MOCK_VERDICT=reject` 启动时**上传**就报 1048 且不落盘，不是保存到最后才失败；`wechat` provider 图片恒 PENDING → 上传报 1049，档案图需 `AUDIT_PROVIDER=tencent` |
| 5 | 点右下角 ＋ → 写标题/正文 → 发布 | 时间轴顶部出现新卡片 | `1013` requestId 格式；`1012` postTime 未来 |
| 5.1 | 发布页点「＋」选 1–9 张图 | 每张选完立刻显示「上传中」，随即变成缩略图；右下角计数变成 `n/9` | 一直停在上传中 → 后端 `/files/**` 目录不可写；`1015` 格式；`1016` 超 10MB |
| 5.2 | 只有图没有文字 → 发布 | 时间轴卡片带封面缩略图，点进去能看到图 | 卡片没封面 → 时间轴 `coverUrl` 为空（图没绑上，看 `file_asset.biz_id`） |
| 5.3 | 详情页点多图 → 保存/转发 | 打开大图预览，可左右滑 | 图裂 → `/files` 路径拼错，检查 `apiBaseUrl` 是否被误当成图片前缀 |
| 6 | 下拉刷新 / 上拉触底 | 刷新重拉第一页；触底追加下一页 | 触底无反应 → `hasMore` 已变 false（不足 10 条就是到底） |
| 7 | 点卡片进详情 → 编辑 → 保存 | 标题/正文变了，底部出现「已编辑 1 次」 | `5003` 审核中不许改；`1014` 改完又没通过 |
| 8 | 详情页删除 → 确认 | 回首页，卡片消失 | `4006` 表示已经被删过（当成功处理） |
| 9 | 详情页点右下角 ♡ | **立刻**变红 ♥ 且数字 +1（等接口回来才变就是"本地先行"没写） | 变红又弹回 → 接口失败，看 toast；`3012` 是被冻结的家庭 |
| 9.1 | 快速连点 3 次 ♡ | 红心只切换一次，数字不跳两下 | 数字乱跳 → `liking` 锁没生效 |
| 9.2 | 在另一台设备上让人点赞 → 下拉刷新 | 数字变成 2，但我的仍然是红心 | 数字对、红心灭 → `likedByMe` 没渲染 |
| 10 | 底部输入框打字 → 发送 | 评论立刻出现在列表末尾，顶部「评论 N」+1 | `1024` 是内容非法（空/超 200 字）；`1014` 是被审核驳回，**草稿应保留** |
| 10.1 | 点 ☺ → 点一个表情 | 立刻发出一个放大的表情评论，面板自动收起 | 发出去是 `[smile]` 原文 → `utils/emoji.js` 没被 `toCommentView` 用上 |
| 10.2 | 点某条评论 → 输入框上方出现「回复 X」→ 发出去 | 新评论下方带一条灰色引用块 | 引用块空 → 后端 `quoteContent` 快照没写（看 `diary_comment`） |
| 10.3 | 长按自己的评论 → 删除 | 该条消失，顶部计数 -1 | 长按没反应 → `canDelete=false`（开关被关，或不是自己的）；`4009` 表示已被别处删掉 |
| 10.4 | 长按别人的评论 | **没有反应**（只有创建者能删别人的） | 弹出了确认框 → `canDelete` 服务端没算对 |
| 11 | 首页点「相册」 | 进入按月分组的宫格，同一月内按天标日期 | 一片空白 → 该宝宝还没有带图日记；`1026` 是月份参数写错（前端不该自己拼） |
| 11.1 | 跨月看一下（往上滚到上个月） | 出现新的月份标题，标题右侧张数**不变**（不是"越翻越多"） | 张数往上涨 → `monthTotal` 算在游标过滤之后了 |
| 11.2 | 滚动到底 | 自动加载下一页，同月的照片接在后面而不是新开一组 | 新开一组同月 → 折叠时按 month 全局查找了，要只合并"首尾相接"的 |
| 11.3 | 点一张图 | 打开大图预览，左右滑**只在当月内** | 滑到别的月份 → 预览的 urls 传了全相册 |
| 11.4 | 长按一张图 | 跳到那天那条日记 | 没反应 → `bindlongpress` 被 `previewImage` 吃掉，或 dataset 里的 fileId 类型不匹配 |
| 11.5 | 删掉一条带图日记 → 再进相册 | 那几张图消失，月份张数跟着变少 | 还在 → 相册没过滤 `deleted_seq = 0` |
| 11.6 | 家人发一条带图日记（审核驳回状态）→ 我看相册 | **看不到**那几张 | 看到了 → 相册少写了可见性条件（`audit_status='pass' OR 作者本人`） |

第 3、4 步不能合并：`POST /api/families/{familyId}/children` 要求宝宝挂在某个家庭下，
而新用户没有家庭。所以空态是两个分支（`noFamily` / `noChild`），分别给「创建家庭」和「添加宝宝」。

## 5. 已知坑

| 现象 | 原因 | 处理 |
|---|---|---|
| 每次进来都是新用户 | `wx.login` 的 code 每次都不同，mock 模式下被当成不同 openid | 设 `devOpenid` |
| `403 / 3003 这个手机号还没有被邀请` | 这个号没有有效邀请（准入只由邀请控制） | 跑 `dev-grant-invite.py --phone <号>`，或在「管理」页发一条 |
| `429 / 6003` | 同一 IP 每小时发码超限（默认 10 条） | 等一小时，或改 `sms_hourly_per_ip` |
| 真机请求超时 | `apiBaseUrl` 还是 `127.0.0.1`，或没开调试模式 | 换局域网 IP + 开调试模式 |
| 验证码一直 `1001` | `captchaToken` 被复用；它是一次性的 | `auth.js` 已每次重取，别在页面里缓存 |
| 建家庭按钮点不动 | 用 `families.length` 判断配额 | 要用 `quotaUsed >= quotaLimit`，被邀请加入的家庭不占配额 |
| 改完 `system_config` 没生效 | 改错了库文件（见 §1.1 的路径说明） | 用 `--db` 指定实际路径 |
| 图片一直 404 | 图片根目录按 `bootRun` 的工作目录算，落在 `server/bootstrap/data/files` | 或设 `FILE_ROOT` 指到别处，注意与已有文件一致 |
| 选图后提示「超过 10MB」 | 手机原图超限；`chooseMedia` 已要求压缩图，仍超就是单张太大 | 换一张，或临时调大 `app.file.max-bytes` 与 `multipart.max-file-size`（两处都要改） |

## 6. 自动化验证（可选）

后端 E2E 覆盖同一条链路（10 个测试类 59 个用例，含图片上传、绑定、孤儿清理、回收站与成员邀请），跑一遍比手点快：

```bash
cd ../baby-growth && ./gradlew :server:bootstrap:test
```

前端有一份 Node 桩自测（`../.workbuddy/temp/mp-harness.js`，桩掉 `wx.*` 后驱动页面逻辑），
断言的是**请求体长什么样**和**状态流转对不对**（比如"上传中不许发布"、"1017 弹重选提示"），
不是渲染：

```bash
node ../.workbuddy/temp/mp-harness.js     # 118 项
```

渲染与交互仍然只能靠开发者工具手点——`<image>` 的裁切、九宫格换行这些 Node 测不出来。

### 6.0 验证成员与邀请（要三个账号）

小程序里没有账号切换，最快的路径是直接打接口：

```bash
# A 建家庭后邀请 B（B 的手机号）
curl -s -X POST http://127.0.0.1:8080/api/families/1/invites \
  -H "Authorization: Bearer $TOKEN_A" -H 'Content-Type: application/json' \
  -d '{"inviteeType":"phone","inviteeValue":"13412345678","presetRole":"parent"}'

# B 的待处理邀请
curl -s http://127.0.0.1:8080/api/invites/pending -H "Authorization: Bearer $TOKEN_B"

# B 接受
curl -s -X POST http://127.0.0.1:8080/api/invites/1/accept -H "Authorization: Bearer $TOKEN_B"
```

三个容易看错的地方：

- **预邀请**：用没注册过的手机号邀请也能成功（返回 `inviteeUserId: null`），
  对方注册后靠身份匹配看到邀请。这不是"邀请发给了不存在的人"。
- **创建者点不到「退出家庭」**：他现在只能转让或删家庭，而这两个接口还没开——是设计，不是漏做。
- **满员**：把 `family.max_members` 改成 2，第二个邀请在接受时会拿到 `403/3014`。

### 6.1 验证回收站（不用等 30 天）

删一条日记 → 首页右上角「最近删除」里能看到它、有「恢复」按钮。想看到期清理：

```bash
# 把到期时刻推到过去（日记与它的图都要推，正常路径下两者是同一个值）
sqlite3 data/baby-growth.db \
  "UPDATE diary SET purge_at = 1 WHERE id = 21;
   UPDATE file_asset SET purge_at = 1 WHERE biz_type='diary' AND biz_id = 21"
```

再等下一个 03:00（或把 `app.file.recycle-purge.cron` 临时改成 `*/1 * * * * *` 重启），
图片状态变 `purged`、盘上文件消失。这之后它**不能再恢复**（列表里也不显示，
强行调恢复接口返回 `400/1019`）——这是设计行为，不是 bug。

### 6.2 验证孤儿清理（不用等一小时）

孤儿清理每小时第 17 分跑一次（`app.file.orphan-cleanup.cron`）。想立刻看到效果，两条路：

```bash
# 1) 把保留期改成 0、cron 改成每分钟（改完重启），传一张图不发日记，等一分钟
#    日志里应该出现：孤儿清理 Result[scanned=1, recycled=1, ...]
# 2) 直接改库把上传时间推到 24 小时前，再等下一个整分
sqlite3 data/baby-growth.db \
  "UPDATE file_asset SET created_at = created_at - 86400000 WHERE biz_id IS NULL"
```

验证点：`file_asset.status` 变 `recycled`、`data/files/` 下对应文件消失、
拿这个 `fileId` 发日记返回 `1017`。**别在已验证的家庭上做**——那张图删了就是真的没了。
