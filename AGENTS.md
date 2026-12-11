# AGENTS.md — 微信小程序

## 0. 铁律：不得提交任何可关联现实身份或线上的信息

**本仓库会推送到远端，按公开对待。** 下列内容一律不得出现在任何被提交的文件或元数据里 ——
代码、注释、文档、测试数据、示例配置、日志样例、截图、commit message、分支名、issue/PR 正文：

| 类别 | 不得出现的内容 |
|---|---|
| 网络标识 | 域名、子域名、泛域名、服务器公网/内网 IP、源站地址、host:port 组合、CDN/WAF 回源地址 |
| 支付方式 | 支付商户号、收款账号、银行卡号、支付渠道密钥、账单与交易截图 |
| 现实身份 | 真实姓名、邮箱、用户名/账号名、手机号、身份证号、住址、邮编、公司或组织名 |
| 平台账号 | Apple ID、微信 AppID/AppSecret/原始 ID、开放平台与公众号账号、其他第三方平台账号与 key |
| 各类凭证 | 密码、口令、私钥、token、Cookie、Session、AK/SK、含账号密码的数据库连接串、SSH 目标 |

判定标准一句话：**能顺着它定位到具体某个人、某台机器或某个线上账号的，就不提交。**

必须用到真实值时：
- 真值放进被 `.gitignore` 覆盖的本地文件（本仓库是 `config/prod.js`、`config/local.js`），
  仓库只留 `config/prod.example.js` 这类模板与占位符
- 文档与示例统一用显式占位：`<生产域名>`、`<appid>`、`REDACTED_HOST`，不留"看起来像真值"的写法
- 线上实况（主机规格、部署实测、巡检记录、账号来源）只写在 `ai_agents`（纯本地、无 remote）

违反的处理：**阻断级**。提交前 `bash scripts/git-hooks/pre-commit --all` 必须 0 命中，
不许用 `--no-verify` 或 `DAILY_SECRET_SCAN=off` 绕过；发现已提交的，不能只改当前文件 ——
旧提交仍在远端，须按 §7.6 改内容 + 重写历史，相关凭证立即轮换。

## 1. 技术栈

- 原生微信小程序（WXML / WXSS / JS），**不使用** uni-app、Taro、Kuikly 等编译型框架
- 基础库：`3.18.1`（见 `project.config.json`，由开发者工具自动写入）
- 包管理：默认零 npm 依赖；确需引入时用 `miniprogram_npm`

## 2. 目录约定

```
miniprogram/
├── app.js              全局逻辑（token / 会话）
├── config/
│   ├── index.js        运行时配置：线上地址 + 按 envVersion 决定是否允许本机覆盖
│   └── local.js        本机覆盖（gitignore，不入库）；模板见 local.example.js
├── app.json            页面注册、窗口样式
├── app.wxss            全局样式
├── pages/
│   ├── index/          首页 Tab：当前家庭 → 宝宝栏 → 日记瀑布流（唯一有切换入口的页）
│   ├── album/          相册 Tab：按月宫格 + 年份/月份筛选（读共享上下文，不接 query）
│   ├── me/             我的 Tab：账号卡 → 当前家庭 → 家庭组 → 内容组 → 管理员专区 / 退出
│   ├── profile/        账号资料：用户名 / 昵称 / 密码 / 微信绑定与换绑 / 注销
│   ├── login/          登录：邀请码 / 手机号 / 账号密码 / 主动退出后的选择态
│   ├── post/           发日记
│   ├── diary/          日记详情 + 就地编辑（文字与图片） + 删除（进回收站）
│   ├── recycle/        最近删除：列表 + 恢复
│   ├── members/        家庭成员：列表 + 移除 + 退出（创建者看到邀请与设置入口）
│   ├── invite/         邀请家人：发起 + 已发出的（可撤销）
│   ├── invites/        待处理邀请：接受/拒绝（「我的」页红点的数据源）
│   ├── role-permissions/ 角色 × 权限矩阵：角色 Tab + 7 行开关（仅创建者）
│   ├── growth/         生长记录：列表 + 三项指标曲线 + 表单（从首页宝宝栏进，不占 tab）
│   ├── vaccine/        接种表：概览 + 按月龄分段 + 隐藏不接种开关 + 三个弹层 + 操作单
│   ├── vaccine-catalog/ 疫苗库：非免疫规划 / 免疫规划两个 tab + 本地搜索 + 自定义入口
│   ├── vaccine-detail/ 疫苗详情：选方案与起始剂次 + 已在计划中几组 + 添加到接种表
│   ├── vaccine-custom/ 自定义疫苗：名称 / 第几剂 / 共几剂 / 计划日期
│   ├── family-settings/ 家庭设置（仅创建者）
│   ├── admin/          管理员专区首页：概览 4 个数字 + 四个入口（不承载具体功能）
│   ├── admin-users/    管理·用户列表：搜索（回车才查）+ 状态筛选 + 触底分页
│   ├── admin-user/     管理·用户详情：启停账号、角色三选全量提交、所属家庭
│   ├── admin-config/   管理·系统配置：13 项白名单，按 bool / list / int 三种弹层编辑
│   ├── admin-role-defaults/ 管理·新建家庭默认权限：7 行 × 角色 Tab，只影响此后新建的家庭
│   ├── admin-invites/  管理·注册邀请：发邀请码 / 按手机号邀请 / 列表 / 撤销
│   ├── admin-audit/    管理·操作记录：谁对谁改了什么（前后值），按页读
│   └── child-edit/     宝宝档案：加 / 改 / 删（无家庭时先建家庭）
├── utils/
│   ├── request.js      唯一网络出口：解壳 {code,message,data}、抛业务错误、401 清 token
│   ├── auth.js         静默登录 / 发码 / 校验码 / 退出；ensureLogin 单飞
│   ├── context.js      当前家庭与宝宝（首页、相册、我的共用一份）+ 跨 tab 一次性意图
│   ├── api.js          业务接口薄封装（字段名对齐 docs/api 契约）
│   ├── image.js        保存到相册（含授权）+ 上传失败文案
│   └── format.js       年龄、日期、首字
├── project.config.json 开发者工具配置
├── sitemap.json
├── docs/               设计文档 + dev-qa.md（联调步骤与坑）
└── ai_agents/          非项目文件（已 gitignore）
```

## 3. 编码约束

- 页面数据一律通过 `setData` 更新，禁止直接改 `this.data` 后不刷新。
- 所有网络请求走 `utils/request.js`，**业务接口一律经 `utils/api.js`**，禁止在页面里裸写 `wx.request`。
- 后端地址只存在 `config/index.js`，页面里禁止硬编码域名；本机覆盖写 `config/local.js`（已 gitignore）。
  体验版/正式版强制用线上地址，且 `devOpenid` 恒为空，不依赖上传前的“记得改回来”。
- token 存 `wx.getStorageSync('token')`，请求头由 `request.js` 统一注入；页面不拼 `Authorization`。
- `request.js` 已经解壳，`await` 拿到的是 `data` 本体；业务失败会 reject 一个
  `{code, httpStatus, message}` 对象，页面按 `err.code` 分支，不要去读 `err.data.code`。
- 401 只清 token，**不在 request 里递归重登**（会打出无限循环）；重登由调用方
  `await auth.relogin()` 显式触发。
- 登录相关一律走 `utils/auth.js`：并发场景用 `ensureLogin()`（单飞），不要自己发 `/auth/login/silent`。
- **权限判断不要写在前端**：详情返回的 `canEdit` / `canDelete`、家庭列表的 `writable` /
  `capabilities` 都是服务端算好的，前端只决定"按钮渲不渲染"。走到 403 说明前端漏判了，
  不要在 catch 里补救。
- **两种"不能做"要用两种画法**：登录态类（未登录、家庭冻结）→ **隐藏**，用户改不了；
  家庭角色类（没有 `diary.post` / `growth.edit` / `diary.like`）→ **置灰 + 点击提示**，
  因为家人可以给他开。看不到按钮的人只会以为小程序坏了。
- **创建者身份只看 `isOwner`，不看 `role === 'owner'`**：`role` 只是权限档位
  （`parent` / `relative` / `kid`），创建者也是 `parent`。用 `role` 判会静默失效——
  不报错、不抛异常，只是管理入口全都不见了。
- **角色名与角色清单都以服务端为准**：`GET /role-permissions` 回 `roles[{roleCode, roleName}]`，
  顺序也是服务端定的。前端只在拿不到时用固定中文兜底，**不要写死"三个角色"**。
- **角色档位只回给创建者**：非创建者拿到 `role = null`（成员列表、点赞/评论列表、
  称谓列表都一样），前端不要补一个默认值把它画出来。
- **tabBar 只有三个页（首页 / 相册 / 我的）**。tab 页之间只能 `wx.switchTab`，
  **不能 `navigateTo`，也带不了 query 参数**；"当前家庭 / 宝宝"一律走 `utils/context.js`，
  页面不要各记一套。"去记录"这类跨 tab 动作靠 `context.setIntent()` + 首页 onShow 消费。
- **管理员入口只认 `GET /api/me` 的 `isAdmin`**：不要拿 `username === 'admin'` 猜，
  也不要在前端查角色表——角色是服务端的契约，前端只决定"画不画这个入口"。
- **管理端是"首页 + 四个二级页"，功能不堆在首页**：`admin` 只放概览与入口，
  具体操作在 `admin-users` / `admin-config` / `admin-invites` / `admin-audit`。
  用户在 `admin` 页只该看数，不该在这里改任何东西。
- **角色是"全量提交"不是"勾一个改一个"**：`admin-user` 页把三个角色一次性 `PUT` 上去。
  别做成开关式增量——中间态就是越权窗口。取消自己或降级最后一个管理员时服务端回 `3017` / `3018`，
  **这是设计内的提示，不是 bug**：按 `err.message` toast，然后重拉详情（角色可能已经被别人改过）。
- **管理端列表的搜索框回车才发请求**（`bindconfirm`），不做输入即查：小程序的
  每次按键都发一次请求，同 IP 频控会先被打满。
- **系统配置按 `valueType` 分三种编辑态**（`bool` / `list` / `int`），不要用一个通用输入框全接：
  `bool` 要"开/关"，`list` 要能多选（`code` / `phone` / `email`），`int` 才有上下限提示。
- **邀请角色三选（家长 / 亲友 / 小孩），没有「创建者」**：创建者只能有一个，换人走转让。
  **不要写"非家长即小孩"的二元判断**——亲友是独立档位，默认能评论/点赞但不能发日记，
  二元折叠会把它并到小孩上，于是它继承了小孩的 `diary.post`。
- **两套邀请不要混**：注册邀请（`/admin/registration-invites`，管理员发，管"能不能成为用户"）
  与家庭邀请（`/families/{id}/invites`，创建者发，管"能不能进这个家庭"）。
  前者有两种载体：`channel=code`（不绑对象，输 8 位码）与 `channel=phone`（绑一个手机号，
  对方用这个号收短信进来）。登录页文案不得出现"向家庭创建者要注册码"这类说法。
- **退出登录只能走 `auth.logout()`**：它会清会话并置 `manualLogout`。
  少了这个标志，页面 `onShow` 的静默登录会立刻把人登回来（表现为"点了没反应"）。
- **换绑微信是替换不是追加**：`/me/wechat/rebind` 之后旧微信就进不来了，所以
  ①必须已有密码（否则 1038）②确认弹窗要把"原微信将不能登录"写清楚。
  绑定（首次）与换绑是两个接口，别用布尔参数合成一个。
- **换绑的回执是 `{ me, token }`，新 token 必须存回本地**（`auth.saveSession`）。
  它会 `token_version + 1` 把签发过的 token 全部作废，**包括发起换绑的这台设备**——
  不存新的，换绑成功的那一刻用户自己先收到 401/2003。任何把换绑当成"纯 MeView"用的代码都是 bug。
- **登录页的「用本微信直接进入」默认勾上**，勾着就把 `wx.login` 的 code 作为
  `bindWechatCode` 随密码提交。取不到 code 就**不登录**（不要"绑不上也照登"的静默降级）。
  勾了但服务端回 5013，提示"取消勾选后可以只用密码登录"。
- **手机号那一屏共用同一个 `bindWechat` 开关，但不用取 code**：`ticket` 里已经有 openid，
  给 `auth.verifyLoginCode` 传布尔即可。新建账号无论如何都会绑当前微信（不绑下次进不来），
  所以这个勾选只对"老账号登录"生效，文案里要写清楚。
- **准入只由邀请控制**：`needInvite` 时进 `phone` 模式（最常见的邀请方式是管理员按号发），
  邀请码只是"我有邀请码"的备选。**手机号不是自助注册开关**——没被邀请的号发码即 `403/3003`，
  前端不要写"没有账号会自动注册"这种无条件承诺。`registration_open`（静默登录自动建号）默认关。
- **家庭切换的两处口径一致**：首页是「切换家庭 ▾」（`families.length > 1` 才画），
  「我的」是同一条件下的家庭列表。切家庭必须**连带换 `childId`**（新家庭没有宝宝就置空），
  否则首页/相册会拿别的家庭的孩子去请求。
- `PUT` 是**整包替换**：编辑时漏传 `title` 会把标题清空，提交前两个字段都要带上。
- 图片是**两阶段**：先用 `api.uploadImage()` 逐张传拿 `fileId`，发布时把 id 数组放进 `fileIds`。
  **不要传 `imageCount`**（服务端从图里数），也不要在页面里自己拼 `/files/...` 的域名——
  一律走 `api.mediaUrl()`，它负责把 `/api` 前缀摘掉。
- 图片回来带宽高，但**可能是 0**（WebP/HEIC 读不出尺寸），按"未知"处理，不要除零算比例。
- 上传中的图不允许发布；上传失败的图只能重试或移除，重试同一个 `fileId` 遇 `1017` 永远是失败的。
- 年龄不落库、不缓存，展示时用生日实时计算（`utils/format.js` 的 `ageText`）。
- **生长记录一天一条**（`409/5017`）：同日重复不要重试，按日期在列表里找到那条、转成编辑。
  删了没有回收站——确认弹窗不要写"可以恢复"。
- **生长曲线没有参考值就只画自家点**：性别未知或头围（国标没有按月头围百分位）时
  `reference` 为 `null`。**不要拿身高体重的表硬套**，两份不同源的曲线画在一起家长一眼看得出来。
- 曲线用 `canvas type="2d"` 自绘，`dpr` 放大同 `pages/diary/diary.js`；画布尺寸必须是
  CSS 里写死的（`size` 拿到 0 会静默不画）。
- **疫苗接种"能不能点"只看服务端给的 `canRecord` / `canUndo` / `canSkip` / `canRemove` /
  `canRemoveGroup` / `canShift`**，前端不许自己扫同组行判断"前面还有没有没打的"：
  两处判断必然漂移，漂移之后"这针为什么点不了"就没有唯一答案。接种表里那句
  「先记录第 N 剂」的 N 是本地算的，**只用于文案与跳转**，真正的拦截是服务端 `400/1057`
  的 `data.firstGap`。
- **`409/5021` 是提醒不是拒绝**：重复添加同一品种是真实需求（换牌子、两地各记一份），
  弹窗确认后把 `confirm` 置 true **重发同一个请求**，必定成功。文案必须写清"新增几剂、作为第几组"，
  不写"不允许添加"——本版没有这条规则。
- **`400/1057` 要弹引导而不是 toast**：toast 三秒就消失，而"去补哪一针"是一次跳转。
  引导里的主按钮直接开 `data.firstGap.itemId` 的记录弹层，不要自己回列表里找。
- **不接种项默认隐藏，但计数按全量算**：`summary` 的 `done/total` 不随开关变，
  否则打开"显示全部"时"已接种 3/27"会跳成"3/25"，用户以为数据被改了。
  开关状态按宝宝存本地（`vaccine.showAll.{childId}`），别每次进来都让家长再点一次。
- **疫苗库的 `category` 不传时服务端默认 `optional`**（不是"全部"）：要拿全量必须两个分类各调一次，
  然后本地过滤。小程序的每个按键都发请求，输入即查会先把同 IP 频控打满。
- **自定义疫苗一次只加一剂**（服务端不接 `doseCount`）：连着打两针就连着加两次，
  不要在前端写"批量加 N 剂"的循环——中途失败会留下一半，而家长看不出加到第几剂。
- **删除不是"永久删除"**：进回收站，保留期内可恢复。确认弹窗的文案不要写"不能恢复"，
  提示里的天数用删除接口返回的 `remainingDays`（保留期可配，写死 30 会与实际不符）。
- 回收站的恢复按钮**只画在 `canRestore=true` 的条目上**；`1019`（已过期）与 `3009`（图全没了）
  要把条目从列表摘掉，`4006`/`5004` 说明别的端已经恢复过，刷新列表即可，不要报错。
- 详情页的图按 `sortNo` 落位、长度按 `imageCount` 铺满：**过期的图留灰格，不要重排**。
- **图片有三档，各用各的位置**：`thumbUrl`（400）给时间轴封面 / 相册宫格 / 编辑宫格，
  `previewUrl`（1280）给详情页与全屏查看，`url`（原图）只给「查看原图」与保存到相册。
  服务端已经把回退链做完了（缺副本时 `previewUrl`/`thumbUrl` 等于 `url`），
  不要再写 `thumb || preview || url`——漏一处就是一处白屏。
- **全屏查看用页面内的 fixed 遮罩**（`pages/diary/diary.wxml` 末尾的 `.viewer`），
  不要用 `wx.previewImage`：它没有「查看原图」入口，而详情页显示的是 1280 预览档。
  放大（`scale > 1`）时才启用 `movable-view`，否则左右翻页会被它吃掉手势。
- **换图是整组替换**：`api.updateDiary` 的 `fileIds` 不传 = 图片不动、`[]` = 全删、数组 = 整组替换。
  这与 `title`/`content` 的"不传即清空"不同，千万不能用 `|| []` 兜底（会把"不改图"变成"删光图"）。
  数组顺序 = 保存后的展示顺序。没换图就别传 `fileIds`，否则会白跑一轮图片审核。
- 成员页的「移除」用 `memberId`，**不是 `userId`**：同一账号被移除后重新加入会有新的成员行。
  按钮只画在 `canRemove=true` 的条目上——它由服务端算好（我是创建者 且 对方不是创建者 且 不是我）。
- **创建者没有「退出家庭」**。owner 只能在设置里转让或删除家庭（接口还没开，入口先不画，
  不要画一个点了必然 403/3010 的按钮）。
- 邀请是**单点**的，没有分享链接。发出后**没有任何推送**——成功文案必须说"对方登录后会在
  「待处理邀请」里看到"，否则会被当成"发了但没到"报 bug。
- 接受邀请成功后**必须重拉 `GET /api/families`**（这里是 `reLaunch` 回首页 + 带 `familyId`），
  不要只往本地列表塞一条：`role`/`memberCount`/`children` 都要以服务端为准。
- 开关保存**只提交改过的项**（接口是"整包语义但只改传了的"）。整包回传会覆盖并发修改。
- **分享只做好友卡片**：页面注册 `onShareAppMessage`，入口必须是 `<button open-type="share">`
  （`bindtap` 不能主动发起转发）。不做 `onShareTimeline`、不做公开链接——日记仅家庭内可见（F1）。
  分享进入未登录要先登录再回原页；非家庭成员统一走详情页的 `private` 状态，不要显示 403 错误态。

## 4. 仓库边界

本目录是**独立 git 仓库**，只管小程序前端。

- 不要在本仓库里放 Kuikly 或后端代码；它们在相邻仓库 `../baby-growth`。
- 不要引用 `../baby-growth` 下的任何文件路径，跨仓库只通过 HTTP API 交互。
- 后端接口基地址只改 `config/index.js`；本机地址写在 `config/local.js`（不入库）。

## 5. 非项目文件

临时脚本、接口样例、截图、日志统一放 `ai_agents/` 下（`docs/` `scripts/` `data/` `logs/` `temp/`），该目录已被 gitignore。

## 6. 运行

1. 微信开发者工具 → 导入项目 → 选择本目录
2. AppID 当前为测试号 `touristappid`，正式联调前替换为真实 AppID
3. 本地开发勾选「不校验合法域名、web-view（业务域名）、TLS 版本以及 HTTPS 证书」

完整联调步骤（起后端、发邀请、验证码从哪看、已知坑）见
[docs/dev-qa.md](docs/dev-qa.md)。三个最容易卡住人的点先记住：

- `bootRun` 的工作目录是 `server/bootstrap`，SQLite 文件在 `server/bootstrap/data/` 下
- 准入只由邀请控制：新手机号没被邀请必得 `403/3003`，先跑 `server/scripts/dev-grant-invite.py`
- mock 模式下 `wx.login` 的 code 每次都不同 → 每次都是新用户，必须用 `devOpenid`

## 7. 提交与签名（SSH 签名 + 推送）

本仓库的提交**必须用 SSH 签名**，作者与提交者统一为 `lemnum <lemnum@outlook.com>`
（已写进 `.git/config`，只对本仓库生效，不要去改全局）。

### 7.1 密钥与身份

- 认证/推送密钥：`~/.ssh/<auth-key>`（无口令）
- **签名密钥：`~/.ssh/<sign-key>`（有口令；口令明文在 `$SIGN_PASSPHRASE_FILE`）**
- GitHub 上两者必须分开登记：前者 Authentication Key，后者 Signing Key。
  同一把 key 不能既认证又签名，会加不上。
- 私钥口令**绝不读进上下文或日志**，只用下面的 askpass 方式让 `ssh-keygen` 自己去取。

### 7.2 一次性配置（本机已配好，换机器时照做）

```bash
git config user.name  lemnum
git config user.email lemnum@outlook.com
git config gpg.format ssh
git config user.signingkey "C:/Users/<user>/.ssh/<sign-key>.pub"
git config commit.gpgsign true
git config tag.gpgsign true

# 本地验签用，否则 --show-signature 只报 "No signature"
git config --global gpg.ssh.allowedSignersFile "C:/Users/<user>/.ssh/allowed_signers"
```

`allowed_signers` 一行即可：`lemnum@outlook.com ssh-ed25519 <签名公钥正文>`

### 7.3 提交（口令经 askpass 注入）

```bash
ASK=/tmp/.lm_ask.sh
printf '#!/bin/sh\ncat "$SIGN_PASSPHRASE_FILE"\n' > "$ASK" && chmod 700 "$ASK"
export DISPLAY=:0 SSH_ASKPASS="$ASK" SSH_ASKPASS_REQUIRE=force

git add -A && git commit -m "feat(xxx): ..."
```

`commit.gpgsign=true` 已默认开启，`git commit` 自动签，不必手写 `-S`。
密码文件是 CRLF，`ssh-keygen` 自己会吃掉尾部 `\r`，不用预处理。

### 7.4 校验

```bash
git log -1 --show-signature      # 期望 Good "git" signature for lemnum@outlook.com
git log --format='%G?' -3        # 期望每行 G
```

`%G?` 每条都要起一次 `ssh-keygen` 验签（1~2 秒/条），几十条全量校验会跑几分钟，抽样就够。

### 7.5 推送

```bash
git push origin main          # 常规
git push --force origin main  # 仅重写历史后
```

- remote 用 **`github-lemnum`** 别名（`~/.ssh/config` 里绑定了本账号认证密钥），
  形如 `git@github-lemnum:lemnum/baby-growth-miniprogram.git`。不要用 `git@github.com:`，
  本机有多套账号密钥，会撞到别人的 key。
- **本仓库是 SHA-256 对象格式**。在别处重新 `git init` 时必须
  `git init --object-format=sha256`，否则推上去报
  `mismatched algorithms: client sha1; server sha256`。`git clone` 出来的不用管。

### 7.6 不要把真密钥写进仓库

GitHub 开着 push protection：历史里只要有一处匹配规则的凭据，整条推送被拒（GH013），
连历史提交一起拦。测试需要固定样例时用编译期拼接或环境变量，例如
`"AKID" + "..."` 而不是完整字面量；真实凭据一律走环境变量。
