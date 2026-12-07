const auth = require('../../utils/auth');

const RESEND_SECONDS = 60;
const INVITE_CODE_LENGTH = 8;

/**
 * 登录页：三种入口，同一页面切换。
 *
 *   invite    这个微信没有账号，且注册没开放 → 输邀请码（后端 needInvite）
 *   phone     绑手机号（待激活账号，或注册开放时的新用户）
 *   password  用户名 + 密码（换了手机、或想在别的端登录时用）
 *
 * 为什么不是三个页面：三者互斥且都会回到同一个地方（首页），
 * 拆成三页就要处理"从哪来回哪去"，而用户其实只是在同一个门口换了一把钥匙。
 *
 * 一条硬规则：**ticket 只在服务端给的时候才用**，前端从不自己拼 openid。
 * ticket 过期（2002）时重新走静默登录，而不是重试发短信。
 */
Page({
    data: {
        /** invite | phone | password */
        mode: 'phone',
        /** 这个微信还没账号 → 允许在 password 模式下切回邀请码 */
        inviteAvailable: false,

        phone: '',
        code: '',
        counting: 0,
        sending: false,

        inviteCode: '',
        username: '',
        password: '',

        submitting: false,
        /** 本地联调提示：验证码只打在后端日志里 */
        devHint: false,
    },

    ticket: '',
    timer: null,
    /** 登录成功后要回到的页面（从分享/详情被 401 弹过来时带上的当前地址） */
    redirect: '',

    onLoad(query) {
        const raw = query && query.redirect;
        if (raw) {
            try {
                const target = decodeURIComponent(raw);
                // 只接受站内页面路径，避免被外部串改成任意地址
                if (target.indexOf('/pages/') === 0) {
                    this.redirect = target;
                }
            } catch (e) {
                this.redirect = '';
            }
        }

        const app = getApp();
        this.setData({ devHint: Boolean(app.globalData.devOpenid) });

        if (app.globalData.token) {
            // 已经有登录态（比如从别的页面返回），不用再登一次
            this.goHome();
            return;
        }

        this.ticket = app.globalData.loginTicket || '';
        if (app.globalData.needInvite) {
            this.setData({ mode: 'invite', inviteAvailable: true });
        }
        if (!this.ticket) {
            // 用户直接进这个页面（比如从历史栈回来）：ticket 已不在，重新静默登录拿一个
            this.refreshTicket();
        }
    },

    onUnload() {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    },

    /** ticket 10 分钟过期，过期后必须重新走静默登录——不是重试发短信 */
    async refreshTicket() {
        try {
            const data = await auth.silentLogin();
            if (data.token) {
                // 这个微信其实已经有账号了（比如另一台设备刚处理完）
                this.goHome();
                return;
            }
            this.ticket = data.ticket || '';
            this.setData({ inviteAvailable: Boolean(data.needInvite) });
        } catch (err) {
            wx.showToast({ title: err.message || '登录失败', icon: 'none' });
        }
    },

    onSwitchMode(e) {
        const mode = e.currentTarget.dataset.mode;
        if (mode === 'invite' && !this.data.inviteAvailable) {
            return;
        }
        this.setData({ mode });
    },

    // ------------------------------------------------------------------ 邀请码

    onInviteInput(e) {
        // 码是大写字母 + 数字，自动转大写省得用户按着 shift 打
        this.setData({ inviteCode: (e.detail.value || '').trim().toUpperCase() });
    },

    async onRegister() {
        const code = this.data.inviteCode;
        if (code.length !== INVITE_CODE_LENGTH) {
            wx.showToast({ title: `请输入 ${INVITE_CODE_LENGTH} 位邀请码`, icon: 'none' });
            return;
        }
        if (this.data.submitting) {
            return;
        }

        if (!this.ticket) {
            await this.refreshTicket();
            if (!this.ticket) {
                return;
            }
        }

        this.setData({ submitting: true });
        wx.showLoading({ title: '正在进入', mask: true });
        try {
            await auth.registerByInvite(code, this.ticket);
            wx.hideLoading();
            this.goHome();
        } catch (err) {
            wx.hideLoading();
            if (err.code === 2002) {
                await this.refreshTicket();
                wx.showToast({ title: '登录已超时，已为你刷新，请重试', icon: 'none' });
            } else if (err.code === 5011) {
                wx.showModal({ title: '邀请码不可用', content: err.message, showCancel: false });
            } else {
                wx.showToast({ title: err.message || '邀请码不正确', icon: 'none' });
            }
        } finally {
            this.setData({ submitting: false });
        }
    },

    // ------------------------------------------------------------------ 手机号

    onPhoneInput(e) {
        this.setData({ phone: (e.detail.value || '').trim() });
    },

    onCodeInput(e) {
        // 不自动提交：后端累计 5 次错误就把验证码作废，自动提交会让"输错一位"白白消耗次数
        this.setData({ code: (e.detail.value || '').trim() });
    },

    async onSendCode() {
        const phone = this.data.phone;
        if (!/^1[3-9]\d{9}$/.test(phone)) {
            wx.showToast({ title: '请输入正确的手机号', icon: 'none' });
            return;
        }
        if (this.data.counting > 0 || this.data.sending) {
            return;
        }

        this.setData({ sending: true });
        try {
            if (!this.ticket) {
                await this.refreshTicket();
            }
            const { retryAfterSeconds } = await auth.sendLoginCode(phone, this.ticket);
            this.startCountdown(retryAfterSeconds || RESEND_SECONDS);
            wx.showToast({ title: '验证码已发送', icon: 'none' });
        } catch (err) {
            // 2002：票据过期，刷新票据后让用户再点一次（自动重试可能连续消耗验证码）
            if (err.code === 2002) {
                await this.refreshTicket();
                wx.showToast({ title: '登录已超时，已为你刷新，请重新获取', icon: 'none' });
                return;
            }
            // 3003：账号未开通。重试永远不会成功，用弹窗而不是 toast
            if (err.code === 3003) {
                wx.showModal({ title: '账号未开通', content: err.message, showCancel: false });
                return;
            }
            wx.showToast({ title: err.message || '发送失败', icon: 'none' });
        } finally {
            this.setData({ sending: false });
        }
    },

    startCountdown(seconds) {
        this.setData({ counting: seconds });
        if (this.timer) {
            clearInterval(this.timer);
        }
        this.timer = setInterval(() => {
            const next = this.data.counting - 1;
            if (next <= 0) {
                clearInterval(this.timer);
                this.timer = null;
                this.setData({ counting: 0 });
                return;
            }
            this.setData({ counting: next });
        }, 1000);
    },

    async onSubmit() {
        const { phone, code, submitting } = this.data;
        if (submitting) {
            return;
        }
        if (!/^1[3-9]\d{9}$/.test(phone)) {
            wx.showToast({ title: '请输入正确的手机号', icon: 'none' });
            return;
        }
        if (!/^\d{6}$/.test(code)) {
            wx.showToast({ title: '请输入 6 位验证码', icon: 'none' });
            return;
        }
        if (!this.ticket) {
            await this.refreshTicket();
            return;
        }

        this.setData({ submitting: true });
        wx.showLoading({ title: '登录中', mask: true });
        try {
            await auth.verifyLoginCode(phone, code, this.ticket);
            wx.hideLoading();
            this.goHome();
        } catch (err) {
            wx.hideLoading();
            if (err.code === 2002) {
                await this.refreshTicket();
                wx.showToast({ title: '登录已超时，已为你刷新，请重新获取验证码', icon: 'none' });
            } else if (err.code === 1004) {
                // 留在此页，别清空输入——用户可能只是看错一位；5 次后码作废需重发
                wx.showToast({ title: '验证码不正确', icon: 'none' });
            } else if (err.code === 1003) {
                this.setData({ code: '' });
                wx.showToast({ title: '验证码已过期，请重新获取', icon: 'none' });
            } else if (err.code === 3003 || err.code === 3005 || err.code === 3006) {
                wx.showModal({ title: '无法登录', content: err.message, showCancel: false });
            } else {
                wx.showToast({ title: err.message || '登录失败', icon: 'none' });
            }
        } finally {
            this.setData({ submitting: false });
        }
    },

    // ------------------------------------------------------------------ 账号密码

    onUsernameInput(e) {
        this.setData({ username: (e.detail.value || '').trim() });
    },

    onPasswordInput(e) {
        this.setData({ password: e.detail.value || '' });
    },

    async onPasswordSubmit() {
        const { username, password, submitting } = this.data;
        if (submitting) {
            return;
        }
        if (!username || !password) {
            wx.showToast({ title: '请输入用户名和密码', icon: 'none' });
            return;
        }

        this.setData({ submitting: true });
        wx.showLoading({ title: '登录中', mask: true });
        try {
            await auth.loginByPassword(username, password);
            wx.hideLoading();
            this.goHome();
        } catch (err) {
            wx.hideLoading();
            // 1034 不区分"用户名不存在"和"密码错"——服务端有意如此，前端也不要猜
            if (err.code === 6004) {
                wx.showModal({ title: '尝试次数过多', content: err.message, showCancel: false });
            } else {
                wx.showToast({ title: err.message || '登录失败', icon: 'none' });
            }
        } finally {
            this.setData({ submitting: false });
        }
    },

    goHome() {
        // 从分享/详情进来时回原页面；普通登录仍回首页。
        // reLaunch 而不是 navigateBack：登录页可能是 reLaunch 进来的，栈里未必有上一页
        if (this.redirect) {
            const target = this.redirect;
            this.redirect = '';
            wx.reLaunch({ url: target });
            return;
        }
        wx.reLaunch({ url: '/pages/index/index' });
    },
});
