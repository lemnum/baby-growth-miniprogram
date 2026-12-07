const api = require('../../utils/api');

/**
 * 管理员专区（V1）：**只做注册邀请码**。
 *
 * 为什么只做这一件：后端现在只有 `/api/admin/registration-invites` 三个接口。
 * 用户管理、系统配置、审计那些连接口都没有，画出来就是一排点了必然 404 的死按钮——
 * 比"没有这个页面"更伤信任。
 *
 * 这一页必须讲清一件事：**注册码只管"能不能成为用户"，不管"进哪个家庭"**。
 * 对方拿着码注册完是"无家庭"状态，要家人再邀请一次才算进来。这个两步没说明白，
 * 管理员会以为"码发了、人也该进来了"，然后当成 bug 报上来。
 */
Page({
    data: {
        /** loading | error | forbidden | ready */
        state: 'loading',
        errorText: '',

        list: [],
        /** 刚生成的那条：单独放大显示，方便直接念给对方或复制 */
        latest: null,

        creating: false,
        revokingId: 0,

        /** 生成选项（底部弹层的那个 sheet） */
        sheetOpen: false,
    },

    onShow() {
        this.load();
    },

    onPullDownRefresh() {
        this.load().finally(() => wx.stopPullDownRefresh());
    },

    async load() {
        this.setData({ state: this.data.list.length ? 'ready' : 'loading', errorText: '' });
        try {
            const list = await api.registrationInvites();
            this.setData({
                state: 'ready',
                list: (list || []).map(decorate),
            });
        } catch (err) {
            if (err.isAuth) {
                wx.navigateTo({ url: '/pages/login/login' });
                return;
            }
            // 403/3007：不是管理员。给一句话 + 返回，不要留一片空白让人以为加载失败
            if (err.httpStatus === 403 || err.code === 3007) {
                this.setData({ state: 'forbidden' });
                return;
            }
            this.setData({ state: 'error', errorText: err.message || '加载失败' });
        }
    },

    onRetry() {
        this.setData({ state: 'loading' });
        this.load();
    },

    onBack() {
        wx.navigateBack();
    },

    // ------------------------------------------------------------------ 生成

    onOpenSheet() {
        if (this.data.creating) {
            return;
        }
        this.setData({ sheetOpen: true });
    },

    onCloseSheet() {
        this.setData({ sheetOpen: false });
    },

    /**
     * 三档预设，不做自由输入。
     *
     * 让管理员填小时数只会填出 720 小时的一次性码——那不是灵活，是把"这个码什么时候失效"
     * 变成一个没人算得清的问题。需要别的档位时再来加选项。
     */
    async onCreate(e) {
        const preset = PRESETS[Number(e.currentTarget.dataset.index)] || PRESETS[0];
        if (this.data.creating) {
            return;
        }
        this.setData({ creating: true, sheetOpen: false });
        wx.showLoading({ title: '生成中', mask: true });
        try {
            const invite = await api.createRegistrationInvite({
                channel: 'code',
                ttlHours: preset.ttlHours,
                maxUses: preset.maxUses,
            });
            wx.hideLoading();
            this.setData({ latest: decorate(invite) });
            await this.load();
        } catch (err) {
            wx.hideLoading();
            wx.showModal({ title: '生成失败', content: err.message, showCancel: false });
        } finally {
            this.setData({ creating: false });
        }
    },

    onCopy() {
        const latest = this.data.latest;
        if (!latest) {
            return;
        }
        wx.setClipboardData({
            data: latest.code,
            success: () => wx.showToast({ title: '已复制，发给对方即可', icon: 'none' }),
        });
    },

    // ------------------------------------------------------------------ 撤销

    /**
     * 撤销。已经用过/撤销过/过期的码不画这个按钮——点了必然 409/5011，
     * 而"点了报错"会让人以为是网络问题，反复点。
     */
    onRevoke(e) {
        const { id, code } = e.currentTarget.dataset;
        if (!id || this.data.revokingId) {
            return;
        }
        wx.showModal({
            title: '撤销这个邀请码？',
            content: `${code} 撤销后立即失效，已经用它注册的人不受影响。`,
            confirmText: '撤销',
            confirmColor: '#e05a5a',
            success: async (res) => {
                if (!res.confirm) {
                    return;
                }
                this.setData({ revokingId: id });
                try {
                    await api.revokeRegistrationInvite(id);
                    // 列表里就地改状态，再拉一次也没有错，但会让"刚撤销的那条"闪一下
                    const list = this.data.list.map((item) => (item.id === id
                        ? Object.assign({}, item, { status: 'revoked', usable: false, statusText: '已撤销' })
                        : item));
                    this.setData({ list });
                } catch (err) {
                    if (err.code === 5011) {
                        await this.load();
                        wx.showModal({ title: '已经失效了', content: err.message, showCancel: false });
                        return;
                    }
                    wx.showToast({ title: err.message || '撤销失败', icon: 'none' });
                } finally {
                    this.setData({ revokingId: 0 });
                }
            },
        });
    },
});

/** 三档预设：日常发一个、给一家三口发一组、周末临时放开 */
const PRESETS = [
    { ttlHours: 24, maxUses: 1, label: '24 小时 · 1 次', desc: '最常用：给一个人发' },
    { ttlHours: 24, maxUses: 5, label: '24 小时 · 5 次', desc: '给一家人发，一天内用完' },
    { ttlHours: 72, maxUses: 1, label: '3 天 · 1 次', desc: '对方不方便马上注册时' },
];

/**
 * 列表项加工：把服务端的三个布尔/时间字段翻成人话。
 *
 * `expired` / `usable` 都是服务端算好的派生值——**不要拿本地时间去比 `expireAt`**：
 * 手机时间不准会把一条过期码显示成"待使用"，而那就是"点了报错的死按钮"。
 */
function decorate(item) {
    const used = item.usedCount || 0;
    const max = item.maxUses || 1;
    let statusText = '待使用';
    if (item.status === 'revoked') {
        statusText = '已撤销';
    } else if (item.expired) {
        statusText = '已过期';
    } else if (used >= max) {
        statusText = '已用完';
    }
    return Object.assign({}, item, {
        statusText,
        usable: Boolean(item.usable),
        usageText: `${used}/${max}`,
        expireText: formatTime(item.expireAt),
        createdText: formatTime(item.createdAt),
    });
}

/** 本地时间 MM-DD HH:mm。只用于展示，任何"还能不能用"的判断都不走这里。 */
function formatTime(ms) {
    if (!ms) {
        return '';
    }
    const d = new Date(ms);
    const pad = (n) => (n < 10 ? `0${n}` : `${n}`);
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
