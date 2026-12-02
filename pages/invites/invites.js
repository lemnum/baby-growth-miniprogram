/**
 * 待处理邀请（我收到的，跨家庭）。
 *
 * 这个列表就是「我的」页红点的数据源：`GET /invites/pending`，条数即红点数。
 *
 * 三条：
 *   1. **没有推送**。用户只能自己进来看到——这不是 bug，是 V1 的缺口，页面上要说清。
 *   2. 接受成功后**必须重拉家庭列表**（这里用 reLaunch 回首页，首页 onShow 会 bootstrap），
 *      不能只往本地塞一条：`role` / `memberCount` / `children` 都要以服务端为准。
 *   3. 4007（已过期/已撤销）与 5005（已经是成员）都**不是错误**，把条目摘掉即可。
 *      对用户来说，"这个邀请没了"和"你已经在里面了"都不需要红色提示。
 */
const api = require('../../utils/api');

Page({
    data: {
        state: 'loading',
        errorText: '',
        items: [],
    },

    working: false,

    onShow() {
        this.load();
    },

    onPullDownRefresh() {
        this.load().finally(() => wx.stopPullDownRefresh());
    },

    async load() {
        if (this.data.state !== 'ready') {
            this.setData({ state: 'loading', errorText: '' });
        }
        try {
            const list = await api.pendingInvites();
            this.setData({
                state: 'ready',
                items: (list || []).map((item) => ({
                    id: item.id,
                    familyId: item.familyId,
                    familyName: item.familyName || '一个家庭',
                    inviterName: item.inviterName || '家人',
                    roleText: item.presetRole === 'kid' ? '小孩' : '家长',
                    childName: item.childName || '',
                    expireText: remainText(item.expireAt),
                })),
            });
        } catch (error) {
            this.setData({ state: 'error', errorText: (error && error.message) || '网络不太顺，请重试' });
        }
    },

    onAccept(event) {
        const inviteId = Number(event.currentTarget.dataset.id);
        const familyId = Number(event.currentTarget.dataset.familyId);
        const item = this.data.items.find((row) => row.id === inviteId);
        if (!item || this.working) {
            return;
        }

        wx.showModal({
            title: `加入「${item.familyName}」？`,
            content: item.childName
                ? `加入后会把你的账号绑定到 ${item.childName} 的档案上。`
                : '加入后就能看到这个家庭的日记。',
            confirmText: '加入',
            success: async (result) => {
                if (!result.confirm) {
                    return;
                }
                this.working = true;
                wx.showLoading({ title: '加入中', mask: true });
                try {
                    await api.acceptInvite(inviteId);
                    wx.hideLoading();
                    wx.showToast({ title: `已加入${item.familyName}`, icon: 'none' });
                    // reLaunch 而不是 navigateBack：首页的 onShow 会重新 bootstrap，
                    // 带上 familyId 让首页直接切到刚加入的这个家庭
                    setTimeout(() => {
                        wx.reLaunch({ url: `/pages/index/index?familyId=${familyId}` });
                    }, 600);
                } catch (error) {
                    wx.hideLoading();
                    const code = error && error.code;
                    if (code === 4007 || code === 5006) {
                        // 邀请已经没了（过期/被撤销/被处理）：摘掉，不报错
                        this.removeItem(inviteId);
                        wx.showToast({ title: '这条邀请已失效', icon: 'none' });
                        return;
                    }
                    if (code === 5005) {
                        // 我已经在里面了——其实目标达成了，直接进去
                        this.removeItem(inviteId);
                        wx.reLaunch({ url: `/pages/index/index?familyId=${familyId}` });
                        return;
                    }
                    wx.showToast({ title: readableError(error), icon: 'none' });
                } finally {
                    // 必须放在 finally：成功路径也要复位。否则接受完第一条后，
                    // 用户回到列表想接受第二条时，`working` 还停在 true，按钮点了没反应
                    this.working = false;
                }
            },
        });
    },

    onReject(event) {
        const inviteId = Number(event.currentTarget.dataset.id);
        if (this.working) {
            return;
        }
        wx.showModal({
            title: '拒绝这条邀请？',
            content: '拒绝后对方需要重新邀请。',
            confirmText: '拒绝',
            confirmColor: '#e05a5a',
            success: async (result) => {
                if (!result.confirm) {
                    return;
                }
                try {
                    await api.rejectInvite(inviteId);
                    this.removeItem(inviteId);
                } catch (error) {
                    const code = error && error.code;
                    if (code === 5006) {
                        this.removeItem(inviteId);
                        return;
                    }
                    wx.showToast({ title: readableError(error), icon: 'none' });
                }
            },
        });
    },

    removeItem(inviteId) {
        this.setData({ items: this.data.items.filter((item) => item.id !== inviteId) });
    },
});

/** 剩余天数向上取整：还剩 3 小时也是"1 天"。 */
function remainText(expireAt) {
    const remain = expireAt - Date.now();
    if (remain <= 0) {
        return '已过期';
    }
    return `${Math.ceil(remain / 86400000)} 天内有效`;
}

function readableError(error) {
    const code = error && error.code;
    if (code === 3012) {
        return '该家庭已申请删除，暂时不能加入';
    }
    if (code === 3014) {
        return (error && error.message) || '家庭人数已满，请联系创建者';
    }
    if (code === 5008) {
        return '这个宝宝档案已经绑定了账号';
    }
    return (error && error.message) || '网络不太顺，请重试';
}
