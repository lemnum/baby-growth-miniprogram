/**
 * 家庭成员。
 *
 * 三条约束，改这个页面前先读：
 *   1. `canRemove` 用服务端算好的，**不要自己重算**（它同时包含"对方是不是创建者"与
 *      "是不是我"两条规则）。false 的条目不要画移除按钮——点了必然 403/3010。
 *   2. 移除用 `memberId` 而不是 `userId`：同一账号被移除后又重新加入，会有两条成员行，
 *      `userId` 相同而 `memberId` 不同，用 `userId` 删会命中旧行，拿到 404。
 *   3. 「退出家庭」只画给非创建者看。创建者看到的是「家庭设置」里的转让/删除家庭——
 *      一个家庭不能没有主人，owner 没有退出路径（这不是没做，是设计）。
 */
const api = require('../../utils/api');

Page({
    data: {
        /** loading | error | ready */
        state: 'loading',
        errorText: '',

        familyId: null,
        members: [],
        /** 我是创建者吗：决定是否画「邀请」 */
        isOwner: false,
        /** 我的 memberId：退出时不需要它，但列表要标出"我" */
        myMemberId: null,
        familyName: '',
    },

    working: false,

    onLoad(query) {
        const familyId = Number(query.familyId);
        if (!familyId) {
            this.setData({ state: 'error', errorText: '页面打开方式不对，请返回重试' });
            return;
        }
        this.setData({ familyId, familyName: query.familyName || '' });
    },

    onShow() {
        this.load();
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
            const list = await api.members(familyId);
            const members = (list || []).map((item) => ({
                memberId: item.memberId,
                userId: item.userId,
                // 昵称是后填的，注册时可能为空：这里回退到系统用户名，别在卡片上留一行空白
                displayName: item.nickname || item.username || `成员${item.memberId}`,
                role: item.role,
                roleText: roleText(item.role),
                mine: item.mine,
                canRemove: item.canRemove,
                joinedAt: item.joinedAt,
                // 一个成员可以对多个宝宝各有关系（妈妈对两个孩子都是"妈妈"），所以是数组
                relationText: (item.relations || [])
                    .map((relation) => `${relation.relation || '家庭成员'}·${relation.childName}`)
                    .join(' '),
            }));
            const me = members.find((item) => item.mine);

            this.setData({
                state: 'ready',
                members,
                isOwner: Boolean(me && me.role === 'owner'),
                myMemberId: me ? me.memberId : null,
            });
        } catch (error) {
            this.setData({ state: 'error', errorText: readableError(error) });
        }
    },

    onOpenInvite() {
        wx.navigateTo({ url: `/pages/invite/invite?familyId=${this.data.familyId}` });
    },

    onOpenSwitches() {
        wx.navigateTo({ url: `/pages/switches/switches?familyId=${this.data.familyId}` });
    },

    /** 家庭管理：转让创建者 + 删除家庭。只有创建者进得来，所以入口也只画给他。 */
    onOpenSettings() {
        wx.navigateTo({
            url: `/pages/family-settings/family-settings?familyId=${this.data.familyId}`
                + `&familyName=${encodeURIComponent(this.data.familyName || '')}`,
        });
    },

    onRemove(event) {
        const memberId = Number(event.currentTarget.dataset.memberId);
        const name = event.currentTarget.dataset.name;
        const target = this.data.members.find((item) => item.memberId === memberId);
        if (!target || !target.canRemove || this.working) {
            return;
        }

        wx.showModal({
            title: `移除${name}？`,
            // 说清代价：内容不会消失。用户最担心的就是"移了人会不会连日记一起没了"
            content: '移出后对方看不到这个家庭，但他写过的日记会保留。',
            confirmText: '移除',
            confirmColor: '#e05a5a',
            success: async (result) => {
                if (!result.confirm) {
                    return;
                }
                this.working = true;
                wx.showLoading({ title: '处理中', mask: true });
                try {
                    await api.removeMember(this.data.familyId, memberId);
                    wx.hideLoading();
                    wx.showToast({ title: '已移除', icon: 'none' });
                    await this.load();
                } catch (error) {
                    wx.hideLoading();
                    wx.showToast({ title: readableError(error), icon: 'none' });
                    // 404/4008：他已经被别人移除了，刷新一下列表就对了，不是失败
                    if (error && (error.code === 4008 || error.code === 4004)) {
                        await this.load();
                    }
                } finally {
                    this.working = false;
                }
            },
        });
    },

    onLeave() {
        if (this.working) {
            return;
        }
        wx.showModal({
            title: '退出这个家庭？',
            content: '退出后需要创建者重新邀请才能回来。你写过的日记会保留。',
            confirmText: '退出',
            confirmColor: '#e05a5a',
            success: async (result) => {
                if (!result.confirm) {
                    return;
                }
                this.working = true;
                wx.showLoading({ title: '处理中', mask: true });
                try {
                    await api.leaveFamily(this.data.familyId);
                    wx.hideLoading();
                    wx.showToast({ title: '已退出', icon: 'none' });
                    // 家庭已经不在我的列表里了，回首页让它重新 bootstrap 选家庭
                    setTimeout(() => wx.navigateBack(), 600);
                } catch (error) {
                    wx.hideLoading();
                    wx.showToast({ title: readableError(error), icon: 'none' });
                } finally {
                    this.working = false;
                }
            },
        });
    },
});

function roleText(role) {
    if (role === 'owner') {
        return '创建者';
    }
    if (role === 'kid') {
        return '小孩';
    }
    return '家长';
}

function readableError(error) {
    const code = error && error.code;
    if (code === 4004) {
        return '你已不在这个家庭里';
    }
    if (code === 3010) {
        return '创建者不能退出，请先转让或删除家庭';
    }
    if (code === 3012) {
        return '该家庭已申请删除，仅可查看';
    }
    return (error && error.message) || '网络不太顺，请重试';
}
