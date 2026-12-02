# AGENTS.md — 微信小程序

## 1. 技术栈

- 原生微信小程序（WXML / WXSS / JS），**不使用** uni-app、Taro、Kuikly 等编译型框架
- 基础库：`3.18.1`（见 `project.config.json`，由开发者工具自动写入）
- 包管理：默认零 npm 依赖；确需引入时用 `miniprogram_npm`

## 2. 目录约定

```
miniprogram/
├── app.js              全局逻辑（apiBaseUrl / devOpenid / token）
├── app.json            页面注册、窗口样式
├── app.wxss            全局样式
├── pages/
│   ├── index/          首页：我的家庭 → 宝宝栏 → 日记瀑布流
│   ├── login/          手机号 + 验证码（静默登录后的绑定步骤）
│   ├── post/           发日记
│   ├── diary/          日记详情 + 就地编辑 + 删除
│   └── child-edit/     加宝宝（无家庭时先建家庭）
├── utils/
│   ├── request.js      唯一网络出口：解壳 {code,message,data}、抛业务错误、401 清 token
│   ├── auth.js         静默登录 / 发码 / 校验码；ensureLogin 单飞
│   ├── api.js          业务接口薄封装（字段名对齐 docs/api 契约）
│   └── format.js       年龄、日期、首字
├── project.config.json 开发者工具配置
├── sitemap.json
├── docs/               设计文档 + dev-qa.md（联调步骤与坑）
└── ai_agents/          非项目文件（已 gitignore）
```

## 3. 编码约束

- 页面数据一律通过 `setData` 更新，禁止直接改 `this.data` 后不刷新。
- 所有网络请求走 `utils/request.js`，**业务接口一律经 `utils/api.js`**，禁止在页面里裸写 `wx.request`。
- 后端地址只存在 `app.js` 的 `globalData.apiBaseUrl`，页面里禁止硬编码域名。
- token 存 `wx.getStorageSync('token')`，请求头由 `request.js` 统一注入；页面不拼 `Authorization`。
- `request.js` 已经解壳，`await` 拿到的是 `data` 本体；业务失败会 reject 一个
  `{code, httpStatus, message}` 对象，页面按 `err.code` 分支，不要去读 `err.data.code`。
- 401 只清 token，**不在 request 里递归重登**（会打出无限循环）；重登由调用方
  `await auth.relogin()` 显式触发。
- 登录相关一律走 `utils/auth.js`：并发场景用 `ensureLogin()`（单飞），不要自己发 `/auth/login/silent`。
- **权限判断不要写在前端**：详情返回的 `canEdit` / `canDelete`、家庭列表的 `writable` 都是服务端算好的，
  前端只决定"按钮渲不渲染"。走到 403 说明前端漏判了，不要在 catch 里补救。
- `PUT` 是**整包替换**：编辑时漏传 `title` 会把标题清空，提交前两个字段都要带上。
- 图片列表必须带宽高，瀑布流按比例分列，避免跳版。
- 年龄不落库、不缓存，展示时用生日实时计算（`utils/format.js` 的 `ageText`）。

## 4. 仓库边界

本目录是**独立 git 仓库**，只管小程序前端。

- 不要在本仓库里放 Kuikly 或后端代码；它们在相邻仓库 `../baby-growth`。
- 不要引用 `../baby-growth` 下的任何文件路径，跨仓库只通过 HTTP API 交互。
- 后端接口基地址只改 `app.js` 的 `globalData.apiBaseUrl`。

## 5. 非项目文件

临时脚本、接口样例、截图、日志统一放 `ai_agents/` 下（`docs/` `scripts/` `data/` `logs/` `temp/`），该目录已被 gitignore。

## 6. 运行

1. 微信开发者工具 → 导入项目 → 选择本目录
2. AppID 当前为测试号 `touristappid`，正式联调前替换为真实 AppID
3. 本地开发勾选「不校验合法域名、web-view（业务域名）、TLS 版本以及 HTTPS 证书」

完整联调步骤（起后端、开注册开关、验证码从哪看、已知坑）见
[docs/dev-qa.md](docs/dev-qa.md)。三个最容易卡住人的点先记住：

- `bootRun` 的工作目录是 `server/bootstrap`，SQLite 文件在 `server/bootstrap/data/` 下
- `registration_open` 默认 `false`，新手机号必得 `403/3003`
- mock 模式下 `wx.login` 的 code 每次都不同 → 每次都是新用户，必须用 `devOpenid`
