const api = require('../../utils/api');
const auth = require('../../utils/auth');

/**
 * 注销冷静期（秒）。60 秒不是仪式感：注销是这一页唯一不可撤销的操作，
 * 值得让人停一下、看清"数据 15 个工作日后清除"这句话。
 */
const COOLDOWN_SECONDS = 60;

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

        /** '' | username | nickname | password | deactivate */
        dialog: '',
        draft: '',
        oldPassword: '',
        newPassword: '',
        submitting: false,

        /** 注销冷静期剩余秒数。0 = 可以确认 */
        countdown: 0,
    },

    /**
     * 冷静期截止时间戳（毫秒）。放实例上而不是 data：
     * 它是"什么时候能点"，不是"要渲染什么"；真正的倒计时数字才进 data。
     * 存时间戳而不是递减计数，切后台再回来才不会停在半路。
     */
    confirmAt: 0,
    tickTimer: null,
    leaveTimer: null,

    onShow() {
        this.load();
        // 弹层开着的时候切后台再回来：timer 被系统停了，按时间戳重新起
        if (this.data.dialog === 'deactivate') {
            this.startCountdown();
        }
    },

    onHide() {
        this.stopCountdown();
    },

    onUnload() {
        this.stopCountdown();
        if (this.leaveTimer) {
            clearTimeout(this.leaveTimer);
            this.leaveTimer = null;
        }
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
        this.stopCountdown();
        this.setData({ dialog: '', countdown: 0 });
    },

    /** 弹层背景点击关闭，但别让面板上的点击冒泡上来 */
    onMaskTap() {
        this.onCloseDialog();
    },

    /** 弹层内部的空处理器：接住点击，不让它冒泡到遮罩（否则点输入框就把弹层关了） */
    noop() {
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

    // ------------------------------------------------------------------ 注销

    onOpenDeactivate() {
        this.confirmAt = Date.now() + COOLDOWN_SECONDS * 1000;
        this.setData({
            dialog: 'deactivate',
            submitting: false,
            countdown: COOLDOWN_SECONDS,
        });
        this.startCountdown();
    },

    startCountdown() {
        this.stopCountdown();
        this.tickTimer = setInterval(() => {
            const left = Math.max(0, Math.ceil((this.confirmAt - Date.now()) / 1000));
            if (left !== this.data.countdown) {
                this.setData({ countdown: left });
            }
            if (left === 0) {
                this.stopCountdown();
            }
        }, 1000);
    },

    stopCountdown() {
        if (this.tickTimer) {
            clearInterval(this.tickTimer);
            this.tickTimer = null;
        }
    },

    onCancelDeactivate() {
        if (this.data.submitting) {
            return;
        }
        this.onCloseDialog();
    },

    /**
     * 确认注销。
     *
     * 服务端只做软停用，返回 200 后 token 立刻作废（拦截器每个请求都查 status），
     * 所以这里必须"先清本地会话，再离开页面"，不能留任何还会发请求的东西在这页上。
     */
    async onConfirmDeactivate() {
        if (this.data.countdown > 0 || this.data.submitting) {
            return;
        }
        this.setData({ submitting: true });
        try {
            await api.deactivate();
        } catch (err) {
            // 401 / 3001 / 3005 = 账号其实已经是停用状态（重复提交、或别的设备先注销了）。
            // 目的已经达成，按成功走，别把一个已经办成的事报成失败。
            if (!err.isAuth && !auth.isAccountDead(err)) {
                this.setData({ submitting: false });
                wx.showToast({ title: err.message || '提交失败，请稍后再试', icon: 'none' });
                return;
            }
        }

        this.stopCountdown();
        auth.clearSession();
        this.setData({ dialog: '', submitting: false, state: 'deactivated', countdown: 0 });

        // 让成功文案停留 3 秒再走：太快闪回首页，用户会以为没成功
        this.leaveTimer = setTimeout(() => {
            this.leaveTimer = null;
            auth.backToHome();
        }, 3000);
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

    /**
     * 换绑到当前微信。
     *
     * 这是"换了手机 / 换了微信号"的出口：在新微信上用账号密码登进来，再点这里。
     * **不是追加**——换完之后旧微信下次打开就进不来了，而且它手上还没过期的登录态
     * 也会立刻作废，所以必须先说清楚再执行。
     *
     * 没有密码的账号不允许换绑（400/1038）：旧微信一掉出、账号又没密码，换台设备就
     * 永久进不来，而这个项目没有任何找回通道。页面上直接把按钮收起来，不要让人点了才被拒。
     */
    onRebindWechat() {
        if (!this.data.me || !this.data.me.hasPassword) {
            wx.showModal({
                title: '先设置密码',
                content: '换绑后旧微信将不能再登录本账号。请先设置密码，否则换台设备就进不来了。',
                confirmText: '去设置',
                success: (res) => {
                    if (res.confirm) {
                        this.onOpenPassword();
                    }
                },
            });
            return;
        }
        wx.showModal({
            title: '换绑到这个微信？',
            content: '换绑后，当前这个微信打开小程序会直接进入本账号；原来绑定的微信将不能再登录本账号，'
                + '已登录的也会立刻退出。',
            confirmText: '换绑',
            confirmColor: '#e05a5a',
            success: async (res) => {
                if (!res.confirm) {
                    return;
                }
                wx.showLoading({ title: '换绑中', mask: true });
                try {
                    const code = await auth.loginCode();
                    const result = await api.rebindWechat(code);
                    const me = result.me || {};
                    wx.hideLoading();
                    // 换绑会把签发过的 token 全部作废——包括手上这张。必须立刻存回新的，
                    // 否则下一步任何请求都是 401/2003，表现是"换绑成功的那一刻自己掉线"
                    auth.saveSession(result.token, me.id || this.data.me.id);
                    this.setData({ me });
                    wx.showToast({ title: '已换绑', icon: 'success' });
                } catch (err) {
                    wx.hideLoading();
                    if (err.code === 5013) {
                        wx.showModal({ title: '无法换绑', content: err.message, showCancel: false });
                        return;
                    }
                    if (err.code === 1038) {
                        wx.showModal({
                            title: '先设置密码',
                            content: err.message,
                            showCancel: false,
                        });
                        return;
                    }
                    wx.showToast({ title: err.message || '换绑失败', icon: 'none' });
                }
            },
        });
    },
});
