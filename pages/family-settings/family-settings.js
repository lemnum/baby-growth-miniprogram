/**
 * 家庭管理：转让创建者 + 删除家庭（三段式）。
 *
 * 五条约束，改这个页面前先读：
 *   1. «删除» 不是一次点击。申请 → 7 天只读冷静期 → 二次确认，**每一步的按钮都不同**。
 *      页面必须按服务端返回的 `canCancel` / `canConfirm` 渲染，不要自己用
 *      `status === 'frozen' && 天数 >= 7` 重算一遍——规则写两处，必有一处先漂移。
 *   2. 申请删除要**输入家庭名**（服务端比对，不一致 400/1022）。这不是多余的步骤：
 *      几年照片一次误触全没，代价太高，输入名字足够慢到能让人反应过来。
 *   3. 空家庭（没日记、没档案、没别人）服务端会跳过冷静期（`remainingSeconds` 直接为 0），
 *      此时不要显示"还剩 0 天"这种自相矛盾的倒计时。
 *   4. 转让只能给 `parent`。不得给 `kid`（403/3011）——小孩账号绑的是宝宝档案，
 *      把"谁能删家庭"交给一个几岁的账号不是权限设计，是事故。
 *   5. 冷静期内这两件事都做不了（3012）：想转让/改设置，先撤销删除。
 */
const api = require('../../utils/api');

Page({
    data: {
        /** loading | error | ready */
        state: 'loading',
        errorText: '',

        familyId: null,
        familyName: '',
        /** 我是创建者吗：决定是否显示转让/删除/撤销 */
        isOwner: false,

        /** active | frozen | purging */
        status: 'active',
        /** 冷静期剩余秒数，服务端给一次，之后本地每秒减 1 */
        remainingSeconds: 0,
        canCancel: false,
        canConfirm: false,
        emptyFamily: false,
        /** 「x 天 x 小时」或「现在就可以确认」 */
        countdownText: '',

        /** 可转让的候选（parent 的 active 成员，不含自己） */
        candidates: [],
    },

    working: false,
    /** setInterval 句柄：onUnload 必须清掉，否则退页面后还在 setData */
    timer: null,

    onLoad(query) {
        const familyId = Number(query.familyId);
        if (!familyId) {
            this.setData({ state: 'error', errorText: '页面参数不对，请返回重进' });
            return;
        }
        this.setData({ familyId, familyName: query.familyName || '' });
    },

    onShow() {
        this.load();
    },

    onHide() {
        this.stopCountdown();
    },

    onUnload() {
        this.stopCountdown();
    },

    onPullDownRefresh() {
        this.load().finally(() => wx.stopPullDownRefresh());
    },

    async load() {
        const { familyId } = this.data;
        if (!familyId) {
            return;
        }
        if (this.data.state !== 'ready') {
            this.setData({ state: 'loading', errorText: '' });
        }

        try {
            // 两个请求各有各的用处，缺一个都渲染不出完整页面：
            // deletion 给状态与倒计时，members 给"能转给谁"
            const [deletion, members] = await Promise.all([
                api.familyDeletionState(familyId),
                api.members(familyId),
            ]);

            const list = members || [];
            const me = list.find((item) => item.mine);
            const isOwner = Boolean(me && me.role === 'owner');
            // 转让候选：parent 且不是自己。kid 与 owner 都不进来——服务端也会再挡一次
            const candidates = list
                .filter((item) => item.role === 'parent' && !item.mine)
                .map((item) => ({
                    memberId: item.memberId,
                    displayName: item.nickname || item.username || `成员${item.memberId}`,
                }));

            this.setData({
                state: 'ready',
                familyName: deletion.name || this.data.familyName,
                isOwner,
                status: deletion.status,
                remainingSeconds: deletion.remainingSeconds || 0,
                canCancel: Boolean(deletion.canCancel),
                canConfirm: Boolean(deletion.canConfirm),
                emptyFamily: Boolean(deletion.emptyFamily),
                countdownText: countdownText(deletion),
                candidates,
            });
            this.syncCountdown();
        } catch (error) {
            this.setData({ state: 'error', errorText: readableError(error) });
        }
    },

    // ---------------------------------------------------------------- 倒计时

    /**
     * 起停定时器。
     *
     * 只在 frozen 时跑：其他状态倒计时没有意义，白跑一个每秒醒来的定时器。
     * 到 0 就停，并把 `canConfirm` 打开——服务端此刻也会允许确认，两边口径一致。
     */
    syncCountdown() {
        this.stopCountdown();
        if (this.data.status !== 'frozen' || this.data.remainingSeconds <= 0) {
            return;
        }
        this.timer = setInterval(() => this.tick(), 1000);
    },

    /** 每秒拨一格。不急着重拉接口：7 天的倒计时差 1 秒没有任何影响。 */
    tick() {
        const remaining = this.data.remainingSeconds - 1;
        if (remaining <= 0) {
            this.stopCountdown();
            this.setData({
                remainingSeconds: 0,
                canConfirm: true,
                countdownText: '冷静期已结束，现在可以确认删除',
            });
            return;
        }
        this.setData({
            remainingSeconds: remaining,
            countdownText: countdownText({
                remainingSeconds: remaining,
                emptyFamily: this.data.emptyFamily,
            }),
        });
    },

    stopCountdown() {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    },

    // ---------------------------------------------------------------- 转让

    onTransfer() {
        const { candidates, familyId } = this.data;
        if (this.working) {
            return;
        }
        if (candidates.length === 0) {
            wx.showModal({
                title: '没有可转让的人',
                content: '只能转给家里的家长。先邀请一位家人加入并设为家长，再来转让。'
                    + '如果家里只有你和小孩，只能删除家庭。',
                showCancel: false,
            });
            return;
        }

        wx.showActionSheet({
            itemList: candidates.map((item) => item.displayName),
            success: (result) => {
                const target = candidates[result.tapIndex];
                if (target) {
                    this.confirmTransfer(familyId, target);
                }
            },
        });
    },

    /**
     * 二次确认。文案必须写清"你会失去什么"——转让是 owner 身份整体转移，
     * 转完之后他自己也撤销不了、删不了这个家庭了。
     */
    confirmTransfer(familyId, target) {
        wx.showModal({
            title: `把家庭转给${target.displayName}？`,
            content: '转让后你会变成家长，不能再管理成员、修改设置或删除家庭。'
                + '这个操作不能自己撤回，只能由对方再转回给你。',
            confirmText: '转让',
            confirmColor: '#e05a5a',
            success: async (result) => {
                if (!result.confirm) {
                    return;
                }
                this.working = true;
                wx.showLoading({ title: '转让中', mask: true });
                try {
                    await api.transferOwnership(familyId, target.memberId);
                    wx.hideLoading();
                    wx.showToast({ title: '已转让', icon: 'none' });
                    // 角色变了，整页重拉：isOwner 会变 false，转让/删除入口随之消失
                    await this.load();
                } catch (error) {
                    wx.hideLoading();
                    wx.showToast({ title: readableError(error), icon: 'none' });
                    // 3011/1023/4008 都说明本地数据旧了，重拉一次比让用户自己退出去再进好
                    if (error && [3011, 1023, 4008, 5009].includes(error.code)) {
                        await this.load();
                    }
                } finally {
                    this.working = false;
                }
            },
        });
    },

    // ---------------------------------------------------------------- 申请删除

    onRequestDelete() {
        if (this.working) {
            return;
        }
        // editable 的输入框是小程序里唯一的"打字确认"，用它比再套一层页面轻
        wx.showModal({
            title: '删除这个家庭？',
            editable: true,
            placeholderText: `输入「${this.data.familyName}」以确认`,
            confirmText: '申请删除',
            confirmColor: '#e05a5a',
            success: async (result) => {
                if (!result.confirm) {
                    return;
                }
                this.submitDeleteRequest(result.content);
            },
        });
    },

    async submitDeleteRequest(typed) {
        const name = (typed || '').trim();
        if (!name) {
            wx.showToast({ title: '请先输入家庭名称', icon: 'none' });
            return;
        }
        if (name !== this.data.familyName) {
            // 本地先拦一道只是为了让提示更快，服务端仍然会判（400/1022）
            wx.showToast({ title: '家庭名称不一致', icon: 'none' });
            return;
        }

        this.working = true;
        wx.showLoading({ title: '提交中', mask: true });
        try {
            const deletion = await api.requestDeleteFamily(this.data.familyId, name);
            wx.hideLoading();
            wx.showToast({ title: '已进入冷静期', icon: 'none' });
            this.applyDeletion(deletion);
        } catch (error) {
            wx.hideLoading();
            wx.showToast({ title: readableError(error), icon: 'none' });
        } finally {
            this.working = false;
        }
    },

    // ---------------------------------------------------------------- 撤销 / 确认

    onCancelDelete() {
        if (this.working) {
            return;
        }
        wx.showModal({
            title: '撤销删除？',
            content: '家庭会恢复正常使用。之前被撤销的邀请不会自动恢复，需要重新邀请。',
            confirmText: '撤销删除',
            success: async (result) => {
                if (!result.confirm) {
                    return;
                }
                this.working = true;
                wx.showLoading({ title: '处理中', mask: true });
                try {
                    const deletion = await api.cancelDeleteFamily(this.data.familyId);
                    wx.hideLoading();
                    wx.showToast({ title: '已撤销', icon: 'none' });
                    this.applyDeletion(deletion);
                } catch (error) {
                    wx.hideLoading();
                    wx.showToast({ title: readableError(error), icon: 'none' });
                } finally {
                    this.working = false;
                }
            },
        });
    },

    onConfirmDelete() {
        if (this.working || !this.data.canConfirm) {
            return;
        }
        wx.showModal({
            title: '永久删除这个家庭？',
            // 说清"删了就真没了"：这一步之后成员立刻失去访问权，数据由后台逐批清
            content: '所有日记、图片和宝宝档案都会被删除，家人都将立刻无法访问。此操作不可恢复。',
            confirmText: '永久删除',
            confirmColor: '#e05a5a',
            success: async (result) => {
                if (!result.confirm) {
                    return;
                }
                this.working = true;
                wx.showLoading({ title: '删除中', mask: true });
                try {
                    await api.confirmDeleteFamily(this.data.familyId);
                    wx.hideLoading();
                    this.stopCountdown();
                    wx.showModal({
                        title: '家庭已删除',
                        content: '家人已经看不到这个家庭了，数据会在后台陆续清理完毕。',
                        showCancel: false,
                        success: () => {
                            // 这个家庭已经不在任何人的列表里，只能回首页重新选
                            wx.reLaunch({ url: '/pages/index/index' });
                        },
                    });
                } catch (error) {
                    wx.hideLoading();
                    wx.showToast({ title: readableError(error), icon: 'none' });
                    if (error && [3013, 5009, 4004].includes(error.code)) {
                        // 3013 未到期（本地倒计时算早了）、5009 状态变了、4004 已经不在家庭里
                        await this.load();
                    }
                } finally {
                    this.working = false;
                }
            },
        });
    },

    /** 三个写操作返回的是同一个形状，统一用它刷新页面，避免三处各写一遍映射 */
    applyDeletion(deletion) {
        this.setData({
            status: deletion.status,
            remainingSeconds: deletion.remainingSeconds || 0,
            canCancel: Boolean(deletion.canCancel),
            canConfirm: Boolean(deletion.canConfirm),
            emptyFamily: Boolean(deletion.emptyFamily),
            countdownText: countdownText(deletion),
        });
        this.syncCountdown();
    },

    onOpenSwitches() {
        wx.navigateTo({ url: `/pages/switches/switches?familyId=${this.data.familyId}` });
    },
});

/**
 * 倒计时文案。
 *
 * 三种情况分开说：空家庭（跳过冷静期，不该显示"还剩 0 天"）、已到期、还没到期。
 * 还没到期时只显示到"天 + 小时"：秒级数字每秒跳一次，除了让人焦虑没有任何信息量，
 * 而真正需要精度的"什么时候能点"只有到期那一刻。
 *
 * 导出是为了让自测脚本能直接验这五个分支，不必 mount 一个页面再等 7 天。
 */
function countdownText(deletion) {
    if (!deletion || deletion.status !== 'frozen') {
        return '';
    }
    const remaining = deletion.remainingSeconds || 0;
    if (remaining <= 0) {
        return deletion.emptyFamily
            ? '这个家庭没有内容，可以立即删除'
            : '冷静期已结束，现在可以确认删除';
    }
    const days = Math.floor(remaining / 86400);
    const hours = Math.floor((remaining % 86400) / 3600);
    if (days > 0) {
        return `还剩 ${days} 天 ${hours} 小时`;
    }
    const minutes = Math.floor((remaining % 3600) / 60);
    return hours > 0 ? `还剩 ${hours} 小时 ${minutes} 分钟` : `还剩 ${minutes} 分钟`;
}

function readableError(error) {
    const code = error && error.code;
    if (code === 4004) {
        return '你已不在这个家庭里';
    }
    if (code === 3011) {
        return '只能转让给家长，不能转给小孩';
    }
    if (code === 3012) {
        return '该家庭已申请删除，请先撤销';
    }
    if (code === 3013) {
        return '冷静期还没结束';
    }
    if (code === 5009) {
        return '家庭状态已变更，请刷新后重试';
    }
    return (error && error.message) || '网络不太顺，请重试';
}

module.exports = { countdownText };
