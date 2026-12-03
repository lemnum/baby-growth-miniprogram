const api = require('../../utils/api');
const auth = require('../../utils/auth');

/**
 * 「我的」：账号资料 + 两条逃生通道（密码、微信）。
 *
 * 这一页存在的核心理由不是"看看我是谁"，而是：
 *   1. **用户名要能看到**。注册时它是自动生成的（`user_` + 8 位数字），而家庭邀请按用户名定向。
 *      看不到就没法念给家人，也就没法被邀请进来。
 *   2. **要能补一条腿**。微信注册的人没密码，密码注册的人没绑微信。
 *      两个都没有 = 换设备就再也进不来，而项目没有任何找回手段（没有短信通道）。
 *
 * 用户名只能改一次：它是别人用来找你的标识，允许无限改等于让"按用户名邀请"变成猜谜。
 */
Page({
    data: {
        state: 'loading',
        errorText: '',
        me: null,

        /** '' | username | nickname | password */
        dialog: '',
        draft: '',
        oldPassword: '',
        newPassword: '',
        submitting: false,
    },

    onShow() {
        this.load();
    },

    async load() {
        try {
            const me = await api.me();
            this.setData({ state: 'ready', me });
        } catch (err) {
            if (err.isAuth) {
                wx.navigateTo({ url: '/pages/login/login' });
                return;
            }
            this.setData({ state: 'error', errorText: err.message || '加载失败' });
        }
    },

    onRetry() {
        this.setData({ state: 'loading' });
        this.load();
    },

    // ------------------------------------------------------------------ 弹层

    onOpenUsername() {
        this.setData({ dialog: 'username', draft: this.data.me.username, submitting: false });
    },

    onOpenNickname() {
        this.setData({ dialog: 'nickname', draft: this.data.me.nickname || '', submitting: false });
    },

    onOpenPassword() {
        this.setData({ dialog: 'password', oldPassword: '', newPassword: '', submitting: false });
    },

    onCloseDialog() {
        if (this.data.submitting) {
            return;
        }
        this.setData({ dialog: '' });
    },

    /** 弹层背景点击关闭，但别让面板上的点击冒泡上来 */
    onMaskTap() {
        this.onCloseDialog();
    },

    onDraftInput(e) {
        this.setData({ draft: e.detail.value || '' });
    },

    onOldPasswordInput(e) {
        this.setData({ oldPassword: e.detail.value || '' });
    },

    onNewPasswordInput(e) {
        this.setData({ newPassword: e.detail.value || '' });
    },

    async onSubmitDialog() {
        const { dialog, submitting } = this.data;
        if (submitting) {
            return;
        }
        if (dialog === 'username') {
            await this.saveUsername();
        } else if (dialog === 'nickname') {
            await this.saveNickname();
        } else if (dialog === 'password') {
            await this.savePassword();
        }
    },

    async saveUsername() {
        const username = (this.data.draft || '').trim().toLowerCase();
        if (!/^[a-z0-9_]{4,20}$/.test(username)) {
            wx.showToast({ title: '4–20 位，只能用小写字母、数字和下划线', icon: 'none' });
            return;
        }
        this.setData({ submitting: true });
        try {
            const me = await api.updateMe({ username });
            this.setData({ me, dialog: '' });
            wx.showToast({ title: '已保存', icon: 'success' });
        } catch (err) {
            if (err.code === 3016) {
                // 已经改过一次：关掉弹层并刷新，按钮会自己消失
                this.setData({ dialog: '' });
                await this.load();
                wx.showModal({ title: '不能修改', content: err.message, showCancel: false });
            } else if (err.code === 5012) {
                wx.showToast({ title: '这个用户名已被占用', icon: 'none' });
            } else {
                wx.showToast({ title: err.message || '保存失败', icon: 'none' });
            }
        } finally {
            this.setData({ submitting: false });
        }
    },

    async saveNickname() {
        const nickname = (this.data.draft || '').trim();
        this.setData({ submitting: true });
        try {
            const me = await api.updateMe({ nickname });
            this.setData({ me, dialog: '' });
            wx.showToast({ title: '已保存', icon: 'success' });
        } catch (err) {
            wx.showToast({ title: err.message || '保存失败', icon: 'none' });
        } finally {
            this.setData({ submitting: false });
        }
    },

    async savePassword() {
        const { oldPassword, newPassword } = this.data;
        if (newPassword.length < 8) {
            wx.showToast({ title: '密码至少 8 位', icon: 'none' });
            return;
        }
        this.setData({ submitting: true });
        try {
            const me = await api.setPassword({ oldPassword: oldPassword || null, newPassword });
            this.setData({ me, dialog: '' });
            wx.showToast({ title: '密码已保存', icon: 'success' });
        } catch (err) {
            if (err.code === 1035) {
                wx.showToast({ title: '原密码不正确', icon: 'none' });
            } else {
                wx.showToast({ title: err.message || '保存失败', icon: 'none' });
            }
        } finally {
            this.setData({ submitting: false });
        }
    },

    // ------------------------------------------------------------------ 绑定微信

    /**
     * 绑定当前微信。绑完之后这个微信打开小程序直接进，不用再输密码。
     *
     * 这里必须**现场**调 `wx.login` 拿 code：让前端传 openid 等于让它能把自己绑到任意账号。
     */
    async onBindWechat() {
        try {
            const code = await auth.loginCode();
            const me = await api.bindWechat(code);
            this.setData({ me });
            wx.showToast({ title: '已绑定', icon: 'success' });
        } catch (err) {
            if (err.code === 5013) {
                // 家庭里一台平板全家用，这个微信往往已经被别人绑了
                wx.showModal({ title: '无法绑定', content: err.message, showCancel: false });
                return;
            }
            wx.showToast({ title: err.message || '绑定失败', icon: 'none' });
        }
    },
});
