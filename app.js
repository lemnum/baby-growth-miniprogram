/**
 * 运行时配置。
 *
 * 必须写全 `./config/index.js`：小程序的 require 只会自动补 `.js`，
 * **不解析目录下的 index**。开发者工具的模块解析比运行时宽松，所以写成
 * `require('./config')` 本地能跑，一上体验版 app.js 就抛错 —— App() 没执行，
 * 所有页面 getApp() 都是 undefined，报错是一句看不出根因的 "reading 'globalData'"。
 *
 * 再套一层兜底：配置模块本身出问题也不该让整个小程序起不来，
 * 只把地址留空并明确报错——**不回退到任何硬编码域名**（域名不进仓库）。
 */
let config;
try {
    config = require('./config/index.js');
} catch (err) {
    console.error('[app] 配置加载失败（config/index.js 无法 require）', err);
    config = { apiBaseUrl: '', devOpenid: '' };
}

App({
    globalData: {
        appName: '宝宝成长日记',

        /**
         * 后端基地址。**全项目唯一一处**（见 AGENTS.md §3），页面里禁止硬编码。
         *   线上（体验版 / 正式版）：取 config/prod.js 的线上地址（该文件已 gitignore）
         *   本机开发：写 config/local.js 的 apiBaseUrl（该文件已 gitignore），
         *     并在「详情 → 本地设置」勾选「不校验合法域名、web-view、TLS 版本以及 HTTPS 证书」。
         *   真机预览本地后端：必须换成电脑的**局域网 IP**（如 http://192.168.1.7:8080/api）；
         *     127.0.0.1 在手机上指向手机自己，且真机要打开「调试模式」才能走 http。
         *
         * ⚠️ 线上地址为主；local.js 只在「开发者工具模拟器」生效。
         *    提审版本跑在审核员手机上时 envVersion 仍是 develop，所以不能只按 develop 判断
         *    （见 config/index.js 顶部说明，2026-12-15 提审因此被驳回）。
         */
        apiBaseUrl: config.apiBaseUrl,

        /**
         * ⚠️ 仅当后端 app.wechat.mock=true 时使用，且只在开发者工具模拟器生效。
         * 体验版/正式版恒为空串——不会把 mock:xxx 当 code 发给微信（会拿到 502/9002）。
         */
        devOpenid: config.devOpenid,

        token: '',
        userId: null,

        /**
         * 本次运行是否已经续过期（见 utils/auth.js 的 renewToken）。
         *
         * 它不是一个"配置"，而是一个**一次性开关**：冷启动时 token 是从 storage 捞出来的，
         * 到期时间可能就在明天，所以第一次 ensureLogin 要换一张新的。换完置 true，
         * 之后这次运行里的所有 ensureLogin 都不再发请求。
         */
        tokenRenewed: false,

        /**
         * 本人主动点过「退出登录」。
         *
         * 小程序一打开就静默登录，所以"退出"如果不拦一下，页面 onShow 时
         * `ensureLogin` 又把人登回来了——表现是"按钮点完没反应"。
         * 这个标志落在 storage 里，冷启动也有效；**任何一次成功登录都会清掉它**（见 utils/auth.js）。
         */
        manualLogout: false,

        /**
         * 当前家庭 / 宝宝。首页与相册共用这一份（见 utils/context.js）。
         *
         * tab 页之间 `switchTab` 不能带参数，所以上下文只能走全局 + storage；
         * 页面自己不要再各记一套，否则"首页切了宝宝、相册还是旧的"。
         */
        familyId: null,
        childId: null,

        /** 需要登录时的票据，只在登录页用；10 分钟过期 */
        loginTicket: '',

        /**
         * 这个微信没有账号、且注册没开放（后端 needInvite）。
         *
         * 和 loginTicket 分开存：登录页要靠它决定显示"邀请码"还是"手机号/密码"，
         * 而票据本身在两种模式下都有值。
         */
        needInvite: false,
    },

    onLaunch() {
        const token = wx.getStorageSync('token');
        const userId = wx.getStorageSync('userId');
        this.globalData.manualLogout = wx.getStorageSync('manualLogout') === true;
        if (token) {
            this.globalData.token = token;
            this.globalData.userId = userId || null;
        }
    },
});
