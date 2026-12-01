const auth = require('../../utils/auth');

const RESEND_SECONDS = 60;

Page({
    data: {
        phone: '',
        code: '',
        counting: 0,
        sending: false,
        submitting: false,
        /** 本地联调提示：验证码只打在后端日志里 */
        devHint: false,
    },

    ticket: '',
    timer: null,

    onLoad() {
        const app = getApp();
        this.setData({ devHint: Boolean(app.globalData.devOpenid) });
        this.ticket = app.globalData.loginTicket || '';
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
            if (data.needPhone) {
                this.ticket = data.ticket;
            } else {
                // 这个微信其实已经绑过手机号了（比如另一台设备刚绑完）
                this.goHome();
            }
        } catch (err) {
            wx.showToast({ title: err.message || '登录失败', icon: 'none' });
        }
    },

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

    goHome() {
        // reLaunch 而不是 navigateBack：登录页可能是 reLaunch 进来的，栈里未必有首页
        wx.reLaunch({ url: '/pages/index/index' });
    },
});
