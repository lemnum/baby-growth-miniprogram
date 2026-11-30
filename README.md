# 宝宝成长日记 · 微信小程序

原生微信小程序客户端，面向家人（尤其是长辈）的日常入口：打开即用、可转发到家庭群。

## 目录结构

```
app.js / app.json / app.wxss   全局配置
pages/index/                   首页（宝宝切换 + 瀑布流占位）
utils/request.js               统一请求封装
project.config.json            开发者工具项目配置
```

## 运行

1. 用微信开发者工具导入本目录
2. AppID 当前是测试号 `touristappid`；正式开发请在 `project.config.json` 替换
3. 本地调后端时，把 `app.js` 中 `apiBaseUrl` 改成 `http://localhost:8080/api`，并在开发者工具勾选「不校验合法域名」

## 现状

- 首页为**静态占位数据**，用于先跑通布局与交互
- 登录、家庭、宝宝、动态、评论、生长记录、疫苗、大事记等页面尚未实现

## 仓库与相邻工程

本目录是**独立 git 仓库**（小程序前端）。同级的 `../baby-growth` 是另一个独立仓库，里面同时包含：

- `app/` + `common/` — Kuikly 跨端工程（Android / iOS / 鸿蒙 / H5 / 小程序的 Kotlin 实现）
- `server/` — Spring Boot 4 后端，本小程序调用的 API 都由它提供

两个仓库**互不依赖**，只共用后端 API 契约（路径、字段、错误码），契约文档各自维护在 `docs/`。

长辈日常使用以小程序为主；Kuikly 用于需要原生 App 体验或多端一致的场景。
