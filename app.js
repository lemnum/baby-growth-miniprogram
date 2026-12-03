App({
    globalData: {
        appName: '宝宝成长日记',

        /**
         * 后端基地址。**全项目唯一一处**（见 AGENTS.md §3），页面里禁止硬编码。
         *   线上（体验版 / 正式版）：https://REDACTED_DOMAIN/api
         *     后端已部署在这台服务器上，泛域名证书有效，nginx 反代到 baby-server 容器。
         *   本地开发：改回 http://127.0.0.1:8080/api，并在「详情 → 本地设置」勾选
         *     「不校验合法域名、web-view、TLS 版本以及 HTTPS 证书」
         *   真机预览本地后端：必须换成电脑的**局域网 IP**（如 http://192.168.1.7:8080/api），
         *     127.0.0.1 在手机上指向手机自己；且真机要打开「调试模式」才能走 http。
         *
         * ⚠️ 改成线上地址后，「详情 → 本地设置」里的"不校验合法域名"必须**取消勾选**，
         *    否则本地能通、体验版却因为域名不在白名单里被拦，两边表现不一致。
         */
        apiBaseUrl: 'https://REDACTED_DOMAIN/api',

        /**
         * ⚠️ 仅当后端 app.wechat.mock=true 时使用。
         *
         * 后端假实现会把 code 原样当 openid（MockWechatClient），而 wx.login() 每次返回的
         * code 都不同 → 每次都成了新用户，登录链路根本走不完（永远停在建家庭）。
         * 所以联调阶段用固定值代替 wx.login。
         *
         * **接真实 appid + secret（WECHAT_MOCK=false）后必须置为 ''**，
         * 否则会把 mock:xxx 当 code 发给微信，拿到 502/9002。
         */
        devOpenid: 'dev-openid-001',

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
