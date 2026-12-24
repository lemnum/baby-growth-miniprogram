# AGENTS.md — 微信小程序

本文件是硬约束，改代码前必须先读。

**动手之前先读工作区 [`../ai_agents/AGENTS.md`](../ai_agents/AGENTS.md)**（工作区说明事实源），
再读 [`../ai_agents/README-本机环境与过程手册.md`](../ai_agents/README-本机环境与过程手册.md)（本机环境事实与提交签名/上传口径，
冲突时以它为准）及 [`../ai_agents/README.md`](../ai_agents/README.md)（产品需求固化区索引），
并遵守工作区根 [`../AGENTS.md`](../AGENTS.md) §2 的工作节奏与交付约束。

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

违反的处理：**阻断级**。`git commit` 已挂 pre-commit（`scripts/git-hooks/`），两段检查都必须 0 命中：

1. **模块归属**（`check-layout` + `layout.tsv`）：跨仓库乱放（Kuikly / 后端代码进本仓库）、
   Gradle 构建脚本混进来、白名单外的新顶层目录；
2. **敏感信息**（`rules.tsv`）：密钥、口令、AppID、手机号、邮箱、证件号等。

新克隆 / 换机器先跑一次 `bash scripts/git-hooks/install.sh`（幂等，只写本地 `.git/hooks/pre-commit`）。
不许用 `--no-verify`、`DAILY_SECRET_SCAN=off`、`DAILY_LAYOUT_CHECK=off` 绕过；发现已提交的，
不能只改当前文件 —— 旧提交仍在远端，须按 `ai_agents/README-本机环境与过程手册.md` §7 改内容 + 重写历史，
相关凭证立即轮换。规则怎么改、误报怎么豁免，见 `scripts/git-hooks/README.md`。

## 1. 技术栈

- 原生微信小程序（WXML / WXSS / JS），**不使用** uni-app、Taro、Kuikly 等编译型框架
- 基础库：`3.18.1`（见 `project.config.json`，由开发者工具自动写入）
- 包管理：默认零 npm 依赖；确需引入时用 `miniprogram_npm`

## 2. 目录约定

```
miniprogram/
├── app.js              全局逻辑（token / 会话）
├── config/
│   ├── index.js        运行时配置：线上地址 + 仅开发者工具模拟器（develop 且 platform=devtools）可读 local.js；提审版本 envVersion 也是 develop，不能只按 develop 判断
│   └── local.js        本机覆盖（gitignore，不入库，且被 packOptions.ignore 排除出上传包）；模板见 local.example.js
├── app.json            页面注册、窗口样式
├── app.wxss            全局样式
├── pages/
│   ├── index/          首页 Tab：当前家庭 → 宝宝栏 → 日记流（时间轴 / 图文卡片两种布局，唯一有切换入口的页）
│   │   └── layouts/    首页布局模板：timeline.wxml（经典时间轴）、cards.wxml（竖线+大图卡片）
│   ├── album/          相册 Tab：按月宫格 + 年份/月份筛选 + 历史上的今天入口；切换看全家 / 某个宝宝
│   ├── album-today/    相册·历史上的今天：往年同月日的图片流（按日分节 + 三列宫格）
│   ├── me/             我的 Tab：账号卡 → 当前家庭 → 家庭组 → 内容组 → 设置 → 协议 → 管理员专区 / 退出
│   ├── agreement/      用户协议 / 隐私政策（同一页，?type=user|privacy；纯静态，不鉴权；文案在 content.js）
│   ├── profile/        账号资料：用户名 / 昵称 / 密码 / 微信绑定与换绑 / 注销
│   ├── login/          登录：邀请码 / 手机号 / 账号密码 / 主动退出后的选择态
│   ├── post/           发日记
│   ├── diary/          日记详情 + 就地编辑（文字与图片） + 删除（进回收站）+「历史上的这一天」入口
│   ├── diary-search/   搜索日记：关键词搜标题/正文（回车才查）+ 游标分页（从首页「找日记」进）
│   ├── on-this-day/    那年今日 / 历史上的这一天：同月同日的记录列表（首页横幅进；详情页入口带 diaryId 走锚定模式，共用同一页）
│   ├── recycle/        最近删除：列表 + 恢复
│   ├── members/        家庭成员：列表 + 移除 + 退出（创建者看到邀请与设置入口）
│   ├── invite/         邀请家人：发起 + 已发出的（可撤销）
│   ├── invites/        待处理邀请：接受/拒绝（「我的」页红点的数据源）
│   ├── role-permissions/ 角色 × 权限矩阵：角色 Tab + 权限行开关（仅创建者，项目对齐 SWITCHABLE_PERMS）
│   ├── growth/         生长记录：列表 + 三项指标曲线 + 表单（从首页宝宝栏进，不占 tab）
│   ├── vaccine/        接种表：概览 + 按月龄分段 + 隐藏不接种开关 + 三个弹层 + 操作单
│   ├── vaccine-catalog/ 疫苗库：非免疫规划 / 免疫规划两个 tab + 本地搜索 + 自定义入口
│   ├── vaccine-detail/ 疫苗详情：选方案与起始剂次 + 已在计划中几组 + 添加到接种表
│   ├── vaccine-plan/   接种详情：从接种表点卡片进，按同一组列每一剂的时间与年龄 + 疫苗简介 / 注意事项 / 国家推荐剂次时间（自定义苗只列计划每剂时间）
│   ├── vaccine-custom/ 自定义疫苗：名称 / 共几剂 / 每剂计划日期（一次提交一组多剂）
│   ├── family-settings/ 家庭设置（仅创建者）
│   ├── admin/          管理员专区首页：概览 4 个数字 + 四个入口（不承载具体功能）
│   ├── admin-users/    管理·用户列表：搜索（回车才查）+ 状态筛选 + 触底分页
│   ├── admin-user/     管理·用户详情：启停账号、角色三选全量提交、所属家庭
│   ├── admin-config/   管理·系统配置：16 项白名单，按 bool / list / int / enum 四种弹层编辑
│   ├── admin-role-defaults/ 管理·新建家庭默认权限：7 行 × 角色 Tab，只影响此后新建的家庭
│   ├── admin-invites/  管理·注册邀请：发邀请码 / 按手机号邀请 / 列表 / 撤销
│   ├── admin-audit/    管理·操作记录：谁对谁改了什么（前后值），按页读
│   └── child-edit/     宝宝档案：加 / 改 / 删（无家庭时先建家庭）
├── utils/
│   ├── request.js      唯一网络出口：解壳 {code,message,data}、抛业务错误、401 清 token
│   ├── auth.js         静默登录 / 发码 / 校验码 / 退出；ensureLogin 单飞
│   ├── context.js      当前家庭与宝宝（首页、相册、我的共用一份）+ 跨 tab 一次性意图
│   ├── home-layout.js  首页布局注册表 + 本机偏好（timeline / cards）；新布局在此登记
│   ├── api.js          业务接口薄封装（字段名对齐 docs/api 契约）
│   ├── image.js        保存到相册（含授权）+ 上传失败文案
│   ├── demo.js         示例模式：只读示例开关与本地 fixture（request.js 出口拦截，不碰真实接口）
│   └── format.js       年龄、日期、首字
├── project.config.json 开发者工具配置
├── sitemap.json
├── assets/demo/        示例图片（虚构占位图，包内本地路径，由演示模式引用）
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
- **示例模式（demo）只在 `utils/request.js` 出口拦截**：`utils/demo.js` 的 `isOn()` 为真时，GET 由 `demo.resolve` 回本地 fixture、写请求与上传一律 `403/9100`，`auth.ensureLogin` 短路不碰真实登录。页面不要自己写“双数据源”或绕开 api 发请求；示例态标志仅存内存（进出示例会清 `familyContext`，示例上下文不落 storage），登录成功/退出登录即失效；示例内容必须带“示例/虚构”标注，页面用 `.demo-tip`，由管理员配置 `demo_mode_enabled`（公开读 `GET /api/auth/entry-config`）控制是否展示入口。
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
- **权限点清单要跟服务端的 `SWITCHABLE_PERMS` 长得一模一样**：`pages/role-permissions` 与
  `pages/admin-role-defaults` 里的 `PERMS` 是同一份契约的中文文案版（码是契约、文案在前端）。
  漏一项不会报错，只会"这颗开关根本画不出来"——创建者以为关不掉，服务端却照旧按那格判权限。
  新增权限点必须同时改：迁移（`sys_permission` + 模板 + 存量家庭）、`SWITCHABLE_PERMS`、
  `FamilyCapabilities` 与页面能力位、两处 `PERMS`。中文文案放前端，别指望后端给。
- **角色档位只回给创建者**：非创建者拿到 `role = null`（成员列表、点赞/评论列表、
  称谓列表都一样），前端不要补一个默认值把它画出来。
- **首页布局只走 `utils/home-layout.js` + `pages/index/layouts/*.wxml`**：新增布局在注册表加一项、
  在 `layouts/` 加一个模板、首页 `<import>` 一次；不要在 `index.js` 里写两套加载/翻页逻辑。
  布局是设备级个人偏好（存 `wx.setStorageSync('homeLayout')`），首页 `onShow` 重读，`我的` 页切换。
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
- **单张图片上限 20MB（与后端 `app.file.max-bytes` 对齐）**：发日记 / 编辑页的「上传原图」开关默认关闭
  （`sizeType: ['compressed']`），勾选后才传 `original`。选图一律走 `utils/image.js` 的 `chooseImages()`，
  上传前一律过 `ensureUploadSize()`——超过 20MB 用 `wx.compressImage` 逐级降质量压到上限内，
  压不下来（格式不支持，或降到最低质量仍超）就提示「超过 20MB，无法上传」。头像/背景/封面固定压缩图，同样过这层校验。
- **判断"这张图要不要下载"用 `utils/image.js` 的 `isRemote()`，不要写 `/^https?:\/\//`**：
  小程序自己的临时/用户文件在安卓与开发者工具上就是 `http://tmp/…`、`http://usr/…`，
  它们本质是本地文件，走 `wx.downloadFile` 会撞域名白名单（`tmp` 永远不在里面）。
  画布产出的海报（`wx.canvasToTempFilePath`）正好是这个形式，按前缀一刀切会让"保存到相册"变成"下载失败"。
- **安卓上那句「图片已保存至/sdcard/Pictures/WeiXin 文件夹」是微信客户端自己弹的系统通知，不是报错**：
  `wx.saveImageToPhotosAlbum` 成功后才弹，落盘目录由微信决定（小程序没有参数能改成一律进 DCIM），
  官方也确认无法关闭。看到它就说明图已经存好了——不要去改保存逻辑，最多补一句"相册里找『微信』分组"的引导。
- 上传中的图不允许发布；上传失败的图只能重试或移除，重试同一个 `fileId` 遇 `1017` 永远是失败的。
- 年龄不落库、不缓存，展示时用生日实时计算（`utils/format.js` 的 `ageText`）。
  **详情页的月龄按 `postTime` 算（`ageAt(childBirthday, postTime)`），不是按今天**：补录的旧记录
  标今天的月龄等于撒谎。生日由详情接口一起下发（`childBirthday`），不要为了算年龄再拉一次档案。
- **表情面板一页 24 个（8 列 × 3 行）定死高度**，`utils/emoji.js` 是唯一一份表：
  新增只往后加、编码必须匹配后端 `^\[[a-z][a-z0-9_]{0,19}\]$`、**不要重排已有顺序**。
  翻页越界直接吞掉（不回绕），面板高度固定是为了让输入框不跳。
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
- **自定义疫苗一次提交一整组**（`POST /custom` 的 `doses[]`，第 1 剂起连续）：同一疫苗的多剂
  共用 `groupKey`，详情页才能按组列出每一剂；**不要在前端写循环逐剂提交**——中途失败会留下一半，
  而家长看不出加到第几剂。旧式单剂入参（`doseNo/doseTotal/plannedOn`）服务端仍兼容，新交互不用。
- **接种表默认点卡片进「接种详情」**（`pages/vaccine-plan`，按 `groupKey` 拉 `includeSkipped=true`
  的时间轴 + 目录详情）；操作单收在卡片右侧「⋯」（`catchtap="onOpenActions"`），别把 `bindtap`
  改回操作单。详情页对自定义苗 / 下架品种只展示本组计划，目录信息缺失不整页报错。
- **「下次接种」要能一键滚到那一行**：接种表概览卡右半区点一下滚到 `summary.next.itemId`
  对应的卡片（`#v-{itemId}`）；首页那条提醒进页面时用 `focusId` 带过来，数据到位后滚一次就作废。
  别在 `onShow` 里重跳——重拉一次就会再蹦一次，用户以为页面在抽风。
- **回到顶部的箭头只滚过一屏才出现**（`onPageScroll > 400`），且只在状态翻转时 `setData`；
  滚动事件每帧都来，按值 setData 一次滑动能发几十次。
- **相册的导航栏是自绘的**（`navigationStyle: custom`，为了在胶囊左边放「切换」）：
  标题改 `navTitle` 走 `setData`，`wx.setNavigationBarTitle` 在这里不生效；
  导航高度与按钮右偏移由 `applyNavMetrics` 按真机胶囊算，不要写死。
  切换后 `scopePinned = true`，`onShow` 不再被首页那套覆盖（换家庭才失效）。
  `childId = null` 就是**整个家庭**——接口本来就不传 childId 时返回全家，不要前端自己合并。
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
- **备注是创建者私有的，和「称谓」不是一件事**：`remark` / `canRemark` 只回给创建者
  （别的成员拿到 `null` / `false`，包括被备注的那个人自己），写接口是
  `PUT /families/{id}/members/{memberId}/remark`，**空串 = 清除**。称谓
  （`family_member_child_relation.relation`，爸爸/妈妈/外婆）是全家可见的、按宝宝存的，
  别拿备注去顶替它，也别把备注画到日记或评论上。
  **邀请时可以预填成员备注**（`POST /families/{id}/invites` 的 `remark`，同一套 20 字 / 空白归一为 null 口径），
  对方接受时服务端写入新成员行；`GET /api/invites/pending`（被邀请人视角）的 `remark` 恒为 `null`，
  邀请页「已发出」列表才展示它。前端不需要也不应该在接受后再手动调一次写备注接口。
- **称谓只有创建者能改**（含自己那条）：编辑页的称谓区 `wx:if="{{canEdit && isOwner}}"`，
  `isOwner` 从 `relations` 里自己那行的 `isOwner` 推（不能拿 `canDelete` 顶，待删除时它是 false）。
  服务端 `setRelation` 与 `relations[].editable` 同一个口径，家长改自己那条也回 `403/3007`。
- 日记详情右上角的身份用 `authorRelation`（作者对这个宝宝的称谓），**不是昵称、也不是角色档位**；
  它为空时才回落到 `authorName` / 「家人」。服务端已经算好，前端不要自己拿成员列表去推。
- **生长记录的「谁记的」用 `recordedByRelation`**（记录人对这个宝宝的称谓：爸爸/妈妈/外婆），
  和日记的 `authorRelation` 同一套口径；没设称谓才回落到 `recordedByName`（昵称）。
  **不要拿账号名冒充家庭身份**——`user_13252634 记录` 这种机器名家人认不出来。
- **发布页的「写给谁」可以切换宝宝**：切换只改归属，已写的标题/正文/已选图片一律不清。
  切换后**必须同步 `utils/context.js`**——首页时间轴是按 context 里的宝宝取数的，
  不同步的话发完返回首页看到的还是原来那个宝宝，刚发的那条不在，像是没发出去。
  只有一个宝宝时不画箭头（没得切，画了等于给一个空操作）。
- 「删除」是低频破坏性动作，画在详情页右上角身份下面（`.head-delete` 小按钮），
  不要和「编辑」并排占满一行。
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

临时脚本、接口样例、截图、日志统一放工作区 `../ai_agents/` 下（`docs/` `scripts/` `data/` `logs/` `temp/`），
它是独立私有过程仓，不进入本仓库版本库；边界与归属见 `../ai_agents/AGENTS.md`。

其中 `../ai_agents/README-本机环境与过程手册.md` 是**本机环境、提交签名与小程序上传的操作手册**
（身份、远端别名、私钥位置、验签、上传口径，不进版本库），改项目前先读它；任何"一提就泄露"的细节只写在那里。

## 6. 运行

1. 微信开发者工具 → 导入项目 → 选择本目录
2. AppID 当前为测试号 `touristappid`，正式联调前替换为真实 AppID
3. 本地开发勾选「不校验合法域名、web-view（业务域名）、TLS 版本以及 HTTPS 证书」

完整联调步骤（起后端、发邀请、验证码从哪看、已知坑）见
[docs/dev-qa.md](docs/dev-qa.md)。三个最容易卡住人的点先记住：

- `bootRun` 的工作目录是 `server/bootstrap`，SQLite 文件在 `server/bootstrap/data/` 下
- 准入只由邀请控制：新手机号没被邀请必得 `403/3003`，先跑 `server/scripts/dev-grant-invite.py`
- mock 模式下 `wx.login` 的 code 每次都不同 → 每次都是新用户，必须用 `devOpenid`

## 7. 提交与签名（规则写在这里，操作细节不在这里）

**每次修改本项目之前，先读 `../ai_agents/README-本机环境与过程手册.md`。** 签名私钥位置、
验签命令、推送别名、上传口径、历史重写步骤，**只写在那里面**——该文件不进版本库；
把它们写进本文件，等于把线索连同本文件一起提交、一起推到远端。本机签名私钥无口令，`git commit` 直接签。

- 本仓库每条提交**必须 SSH 签名**；不得用 `--no-gpg-sign`、`-c commit.gpgsign=false`
  或 `--no-verify` 绕过。
- 作者与提交者身份以本仓库 `.git/config` 为准，不要去改全局配置。
- **口令、私钥，以及"口令存在哪个文件"这类线索，一律不得出现在任何被提交的文件里**
  （对应 §0「各类凭证」）。不要在本文件、代码注释、commit message、示例脚本里复述。
- 已经提交出去的敏感内容，不能只改当前文件：旧提交仍在远端，须按 `ai_agents/README-本机环境与过程手册.md` §7
  重写历史，并立即轮换对应凭据。
- 不要把真密钥/真口令写进仓库：GitHub 开着 push protection，历史里只要有一处匹配规则的凭据，
  整条推送会被拒（GH013），连历史提交一起拦。测试用固定样例时走编译期拼接或环境变量。
