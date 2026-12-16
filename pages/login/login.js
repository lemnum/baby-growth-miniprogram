const auth = require('../../utils/auth');
const api = require('../../utils/api');
const demo = require('../../utils/demo');

const RESEND_SECONDS = 60;
const INVITE_CODE_LENGTH = 8;

/**
 * 登录页：四种入口，同一页面切换。
 *
 *   choose    本人刚点过「退出登录」→ 停在选择态，**不自动静默登录**
 *   phone     手机号（默认入口）：手机号既是邀请的载体、也是本人的凭据——
 *             被管理员按号邀请过的，直接收短信建号；已有账号的直接登录
 *   invite    邀请码：另一种邀请载体，管理员手里没有对方号码时用这个
 *   password  用户名 + 密码（换了手机、或想在别的端登录时用）
 *
 * 为什么不是四个页面：它们互斥且都会回到同一个地方（首页），
 * 拆成四页就要处理"从哪来回哪去"，而用户其实只是在同一个门口换了一把钥匙。
 *
 * 一条硬规则：**ticket 只在服务端给的时候才用**，前端从不自己拼 openid。
 * ticket 过期（2002）时重新走静默登录，而不是重试发短信。
 *
 * 另一条：**手机号不是"谁都能注册"**。没有有效邀请的号码，发码就被拦成 403/3003，
 * 所以前端不要写"没有账号会自动注册"这种承诺——它只在被邀请过的号码上成立。
 */
Page({
    data: {
        /** choose | invite | phone | password */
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
        /**
         * 是否把当前微信绑到账号上（默认勾选）。
         *
         * 手机号与密码两个表单共用这一个开关：
         * - 手机号：服务端在验证码校验通过后顺手绑上（**换绑语义**：旧微信失去入口并被踢下线），
         *   下次打开直接静默登录。新注册的账号本来就会绑，这个勾选只对"老账号登录"有意义。
         * - 密码：同上，只是凭证换成密码（服务端在密码校验通过后才绑）。
         * 不勾 = 纯登录，不动任何绑定关系（替家人登录看一眼时不该把人家账号的微信换掉）。
         */
        bindWechat: true,

        submitting: false,
        /** 本地联调提示：验证码只打在后端日志里 */
        devHint: false,
        /** 管理员开启示例模式时，给一个「先看示例」的次级入口（不登录也能体验） */
        demoEnabled: false,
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
        this.setData({ devHint: Boolean(app.globalData.devOpenid), demoEnabled: demo.isOn() });
        if (!demo.isOn()) {
            this.loadDemoEntry();
        }

        if (app.globalData.token) {
            // 已经有登录态（比如从别的页面返回），不用再登一次
            this.goHome();
            return;
        }

        this.ticket = app.globalData.loginTicket || '';

        // 主动退出后停在 choose 态：**不能**自动静默登录，
        // 否则"退出"只是闪一下又进来了——这是这个页面唯一必须守住的分支。
        if (auth.isManualLogout()) {
            this.setData({ mode: 'choose', inviteAvailable: true });
            return;
        }

        if (app.globalData.needInvite) {
            // 这个微信还没有账号。停在手机号那一屏，因为最常见的邀请方式是"管理员按号邀请"：
            // 号码被邀请过的人填完就能进，不用再找人要码；直接停在邀请码那一屏会让人以为
            // 必须先拿到一串码
            this.setData({ mode: 'phone', inviteAvailable: true });
        }
        if (!this.ticket && !demo.isOn()) {
            // 用户直接进这个页面（比如从历史栈回来）：ticket 已不在，重新静默登录拿一个
            this.refreshTicket();
        }
    },

    /**
     * 读公开的入口配置决定要不要露「先看示例」。
     * 失败静默：登录表单本身照常可用，只是少一个示例入口。
     */
    async loadDemoEntry() {
        try {
            const cfg = await api.entryConfig();
            if (cfg && cfg.demoEnabled) {
                this.setData({ demoEnabled: true });
            }
        } catch (err) {
            // 网络失败不影响登录
        }
    },

    /** 先看示例：只读 fixture，不登录、不写会话；reLaunch 进首页示例态 */
    onOpenDemo() {
        demo.enter();
        wx.reLaunch({ url: '/pages/index/index' });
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
        // 从 choose 切到其他态时顺手把票据补上：没有票，手机号与邀请码两条路都走不了
        if (!this.ticket && mode !== 'password') {
            this.refreshTicket();
        }
        this.setData({ mode });
    },

    /**
     * 「用本微信进入」：从 choose 态走回静默登录。
     *
     * 这一步是显式的——用户点了才登。拿到 token 就进首页；拿到 needInvite / needPhone
     * 就换成对应的表单（这个微信确实没有可用账号，而不是"退出失败"）。
     */
    async onUseThisWechat() {
        if (this.data.submitting) {
            return;
        }
        this.setData({ submitting: true });
        wx.showLoading({ title: '正在进入', mask: true });
        try {
            const data = await auth.silentLogin();
            wx.hideLoading();
            if (data.token) {
                this.goHome();
                return;
            }
            // saveSession 没走到，manualLogout 还留着；用户接下来输完码/绑完手机号才算真正登录
            this.ticket = data.ticket || '';
            this.setData({
                // 这个微信没有账号 → 停在手机号那一屏（注册与登录是同一个动作）
                mode: 'phone',
                inviteAvailable: true,
            });
        } catch (err) {
            wx.hideLoading();
            wx.showToast({ title: err.message || '登录失败', icon: 'none' });
        } finally {
            this.setData({ submitting: false });
        }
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
        const { phone, code, submitting, bindWechat } = this.data;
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
            // 手机号本身就是凭证，不需要再取 wx.login 的 code：
            // ticket 是服务端建的，openid 已经在它手上，多换一张只会多一个失败分支
            await auth.verifyLoginCode(phone, code, this.ticket, bindWechat);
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
            } else if (err.code === 5013) {
                // 勾了绑定，但这个微信已经属于别的账号。整次登录失败而不是静默跳过——
                // 静默跳过会让人以为绑上了，下次打开又回登录页
                wx.showModal({
                    title: '无法绑定微信',
                    content: (err.message || '这个微信已经绑定了其他账号')
                        + '。取消勾选后可以只用手机号登录。',
                    showCancel: false,
                });
            } else if (err.code === 3006) {
                // 手机号是新的、但这个微信已被别的账号占用：这条路没有"取消勾选"可走，
                // 因为新账号不绑微信就再也进不来
                wx.showModal({
                    title: '无法注册',
                    content: err.message || '这个微信已经绑定了别的账号，请用原来的账号打开',
                    showCancel: false,
                });
            } else if (err.code === 3003 || err.code === 3005) {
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

    onToggleBindWechat() {
        this.setData({ bindWechat: !this.data.bindWechat });
    },

    async onPasswordSubmit() {
        const { username, password, submitting, bindWechat } = this.data;
        if (submitting) {
            return;
        }
        if (!username || !password) {
            wx.showToast({ title: '请输入用户名和密码', icon: 'none' });
            return;
        }

        this.setData({ submitting: true });
        wx.showLoading({ title: '登录中', mask: true });

        // 先取 code 再提交：勾了就一定要绑上，取不到就不登录。
        // 反过来（先登录、绑不上就算了）是最坏的一种"静默降级"——
        // 用户以为绑上了，下次打开又回到登录页，而那时他已经记不清自己勾没勾。
        let bindCode = '';
        if (bindWechat) {
            try {
                bindCode = await auth.loginCode();
            } catch (e) {
                wx.hideLoading();
                this.setData({ submitting: false });
                wx.showToast({ title: '微信授权失败，请重试或取消勾选', icon: 'none' });
                return;
            }
        }

        try {
            await auth.loginByPassword(username, password, bindCode);
            wx.hideLoading();
            this.goHome();
        } catch (err) {
            wx.hideLoading();
            // 1034 不区分"用户名不存在"和"密码错"——服务端有意如此，前端也不要猜
            if (err.code === 6004) {
                wx.showModal({ title: '尝试次数过多', content: err.message, showCancel: false });
            } else if (err.code === 5013) {
                // 勾了绑定，但这个微信已经绑在别的账号上：服务端拒绝整次登录，不是静默跳过
                wx.showModal({
                    title: '无法绑定微信',
                    content: (err.message || '这个微信已经绑定了其他账号') + '。取消勾选后可以只用密码登录。',
                    showCancel: false,
                });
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
