# AGENTS.md — 微信小程序

## 1. 技术栈

- 原生微信小程序（WXML / WXSS / JS），**不使用** uni-app、Taro、Kuikly 等编译型框架
- 基础库：`3.5.5`（见 `project.config.json`）
- 包管理：默认零 npm 依赖；确需引入时用 `miniprogram_npm`

## 2. 目录约定

```
miniprogram/
├── app.js              全局逻辑（apiBaseUrl / token）
├── app.json            页面注册、窗口样式
├── app.wxss            全局样式
├── pages/              页面，一个页面一个目录（js/json/wxml/wxss）
├── utils/              工具（request 封装等）
├── project.config.json 开发者工具配置
├── sitemap.json
├── docs/               设计文档
└── ai_agents/          非项目文件（已 gitignore）
```

## 3. 编码约束

- 页面数据一律通过 `setData` 更新，禁止直接改 `this.data` 后不刷新。
- 所有网络请求走 `utils/request.js`，禁止在页面里裸写 `wx.request`。
- 后端地址只存在 `app.js` 的 `globalData.apiBaseUrl`，页面里禁止硬编码域名。
- token 存 `wx.getStorageSync('token')`，请求头由 `request.js` 统一注入。
- 图片列表必须带宽高，瀑布流按比例分列，避免跳版。
- 年龄不落库、不缓存，展示时用生日实时计算。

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
