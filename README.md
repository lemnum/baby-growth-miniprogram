# 宝宝成长日记 · 微信小程序

原生微信小程序客户端，面向家人（尤其是长辈）的日常入口：打开即用、可转发到家庭群。

## 目录结构

```
app.js / app.json / app.wxss    全局配置（app.json 里有 3 个 tab + 图标）
assets/tabbar/                  tabBar 图标（6 组 81×81 PNG + 同名 SVG 矢量源；app.json 只引用 PNG）
scripts/gen-tabbar-icons.py     图标生成脚本（同一份几何同时导出 SVG 与 PNG；改颜色/粗细只改这里，不要手改成品）
pages/index/                    首页 Tab：家庭栏 + 宝宝切换 + 时间轴瀑布流
pages/album/                    相册 Tab：按月分组的图片宫格
pages/me/                       我的 Tab：账号卡 + 当前家庭 + 家庭组 + 管理员专区 + 退出登录
pages/profile/                  账号资料：用户名 / 昵称 / 密码 / 微信绑定与换绑 / 注销
pages/login/                    登录（手机号 / 邀请码 / 账号密码 / 退出后的选择态）
pages/post/                     发布 / 编辑日记（图片压缩上传、两阶段提交）
pages/diary/                    详情：图文、点赞、评论、引用、表情面板、删除
pages/child-edit/               宝宝档案（新建 / 编辑 / 删除 / 家人称谓）
pages/recycle/                  最近删除（恢复 / 到期时间）
pages/members/                  家庭成员（角色、移除、退出）
pages/invite/ pages/invites/    发起邀请 / 待处理邀请
pages/role-permissions/         角色 × 权限矩阵（角色 Tab + 7 行，仅创建者）
pages/growth/                   生长记录（列表 + 身高/体重/头围曲线 + 表单）
pages/family-settings/          家庭设置（转让创建者、申请删除、撤销）
pages/admin/                    管理员专区首页（概览 4 个数 + 四个入口）
pages/admin-users/              管理·用户列表（搜索 / 状态筛选 / 触底分页）
pages/admin-user/               管理·用户详情（启停 / 角色分配 / 所属家庭）
pages/admin-config/             管理·系统配置（13 项白名单，bool/list/int 三种编辑态）
pages/admin-role-defaults/      管理·新建家庭默认权限（只影响此后新建的家庭）
pages/admin-invites/            管理·注册邀请（邀请码 / 手机号 / 列表 / 撤销）
pages/admin-audit/              管理·操作记录（变更审计，按页读）
utils/                          request / api / auth / context / format / emoji
docs/dev-qa.md                  联调步骤与走查清单（含每条链路的失败排查）
```

## 运行

1. 用微信开发者工具导入本目录
2. AppID 填在 `project.private.config.json`（已 gitignore，不入库）；公开的 `project.config.json` 保持 `touristappid`
3. 本地调后端时，把 `config/local.example.js` 复制为 `config/local.js`，改其中的 `apiBaseUrl` 为 `http://localhost:8080/api`，并在开发者工具勾选「不校验合法域名」

## 现状

- **没有 mock 数据**，所有页面都打真实接口（`../baby-growth/server`）。后端起不来时首页是错误态，不会假装有内容
- 已实现：登录、登出、家庭、成员/邀请/**角色权限矩阵**、宝宝档案（编辑/删除/家人称谓）、日记发布/详情/编辑/删除/回收站、点赞、评论、相册、**生长记录（列表 + 身高/体重/头围曲线 + 表单）**、微信绑定与换绑、**管理员专区（概览 / 用户与角色 / 系统配置 / 家庭角色默认权限 / 注册邀请 / 操作记录）**
- 导航：**3 个 tab**（首页 / 相册 / 我的），tabBar 有图标（`assets/tabbar/`）。家庭与宝宝是**共享上下文**（`utils/context.js`），
  首页切的宝宝，相册与「我的」跟着变；tab 之间不能用 query 传参
- **换绑微信后旧设备立刻掉线**：服务端把 `token_version + 1`，旧 token 下一个请求就 401/2003。
  换绑接口回的是 `{ me, token }`，页面必须把新 token 存回本地（这是唯一会中途换 token 的业务）
- **登录页「用本微信直接进入」默认勾上**：密码与手机号两个表单共用它。勾着时登录会顺带把
  这个微信绑到账号上（换绑语义），下次打开直接静默登录；手机号那一屏不需要再取 code，
  `ticket` 里已经有 openid
- **准入只由邀请控制**：管理员发邀请时可选「邀请码」或「手机号」，两者是同一件事的两种凭证。
  被邀请的号码在登录页收短信就能进（不用输码）；没被邀请的号发码即 `403/3003`。
  `registration_open`（静默登录自动建号）默认关，它不是常规路径
- **家庭切换**：首页「切换家庭 ▾」与「我的」里的家庭列表，都只在超过一个家庭时出现；
  切家庭会连带把宝宝换成新家庭的第一个
- 逻辑层自测：`node ../.workbuddy/temp/mp-harness.js`，用 `wx` / `Page` 桩跑页面逻辑（不依赖微信运行时），
  断言"请求长什么样"和"状态机走没走对"；UI 靠开发者工具人眼过一遍
- 未做：按年月跳转的相册导航、成长曲线、订阅消息、家庭封面与改名（小程序端）、
  管理端建号与回收站管理（后端没有对应接口，理由见 `baby-growth/docs/api/admin.md` §已知边界）

## 仓库与相邻工程

本目录是**独立 git 仓库**（小程序前端）。同级的 `../baby-growth` 是另一个独立仓库，里面同时包含：

- `app/` + `common/` — Kuikly 跨端工程（Android / iOS / 鸿蒙 / H5 / 小程序的 Kotlin 实现）
- `server/` — Spring Boot 4 后端，本小程序调用的 API 都由它提供

两个仓库**互不依赖**，只共用后端 API 契约（路径、字段、错误码），契约文档各自维护在 `docs/`。

长辈日常使用以小程序为主；Kuikly 用于需要原生 App 体验或多端一致的场景。
