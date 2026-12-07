const config = require('./config');

App({
    globalData: {
        appName: '宝宝成长日记',

        /**
         * 后端基地址。**全项目唯一一处**（见 AGENTS.md §3），页面里禁止硬编码。
         *   线上（体验版 / 正式版）：https://REDACTED_DOMAIN/api
         *   本机开发：写 config/local.js 的 apiBaseUrl（该文件已 gitignore），
         *     并在「详情 → 本地设置」勾选「不校验合法域名、web-view、TLS 版本以及 HTTPS 证书」。
         *   真机预览本地后端：必须换成电脑的**局域网 IP**（如 http://192.168.1.7:8080/api）；
         *     127.0.0.1 在手机上指向手机自己，且真机要打开「调试模式」才能走 http。
         *
         * ⚠️ 体验版/正式版永远使用线上地址，local.js 只在 develop 生效。
         */
        apiBaseUrl: config.apiBaseUrl,

        /**
         * ⚠️ 仅当后端 app.wechat.mock=true 时使用，且只在 develop 生效。
         * 体验版/正式版恒为空串——不会把 mock:xxx 当 code 发给微信（会拿到 502/9002）。
         */
        devOpenid: config.devOpenid,

        token: '',
        userId: null,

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
        if (token) {
            this.globalData.token = token;
            this.globalData.userId = userId || null;
        }
    },
});
