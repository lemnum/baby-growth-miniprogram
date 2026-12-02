/**
 * 邀请家人。
 *
 * 一个页面两件事：发新邀请、看已发出的（可撤销）。
 *
 * 三条要知道的：
 *   1. **没有推送**。发出去只代表"生成了一条 pending"，对方不登录就永远不知道。
 *      所以成功文案必须说清"对方登录后会看到"，否则会被当成"发了但没到"报 bug。
 *   2. **三种标识的可用性不同**：手机号允许预邀请（对方没注册也能发）；
 *      用户名与邮箱必须已有账号，否则 400/1020。前端要提前提示，别让人白填一次。
 *   3. **小孩邀请必须选宝宝**，且那个宝宝不能已经绑过账号（后端 409/5008）。
 *      这里只列"看起来可用"的宝宝，真正的判定仍在服务端。
 */
const api = require('../../utils/api');

const TYPES = [
    { value: 'phone', label: '手机号', hint: '对方还没注册也可以先邀请' },
    { value: 'username', label: '用户名', hint: '必须是已注册的账号' },
    { value: 'email', label: '邮箱', hint: '必须是已绑定邮箱的账号' },
];

Page({
    data: {
        state: 'loading',
        errorText: '',

        familyId: null,
        types: TYPES,
        typeIndex: 0,
        typeHint: TYPES[0].hint,
        value: '',
        role: 'parent',

        children: [],
        childIndex: 0,

        submitting: false,
        sent: [],
    },

    onLoad(query) {
        const familyId = Number(query.familyId);
        if (!familyId) {
            this.setData({ state: 'error', errorText: '页面参数不对，请返回重进' });
            return;
        }
        this.setData({ familyId });
        this.load();
    },

    onShow() {
        // 从别处返回时把已发出的列表刷新一遍：对方可能刚好在这期间处理了
        if (this.data.state === 'ready') {
            this.loadSent();
        }
    },

    async load() {
        const { familyId } = this.data;
        try {
            const families = await api.myFamilies();
            const family = (families.families || []).find((item) => item.familyId === familyId);
            this.setData({
                state: 'ready',
                children: (family && family.children) || [],
            });
            await this.loadSent();
        } catch (error) {
            this.setData({ state: 'error', errorText: readableError(error) });
        }
    },

    async loadSent() {
        try {
            const list = await api.sentInvites(this.data.familyId);
            this.setData({
                sent: (list || []).map((item) => ({
                    id: item.id,
                    value: item.inviteeValue,
                    typeLabel: typeLabel(item.inviteeType),
                    roleText: item.presetRole === 'kid' ? '小孩' : '家长',
                    childName: item.childName || '',
                    expireText: remainText(item.expireAt),
                })),
            });
        } catch (error) {
            // 已发出的列表拉不到不影响发邀请，静默即可——不要用一条 toast 打断主流程
            this.setData({ sent: [] });
        }
    },

    onPickType(event) {
        const index = Number(event.detail.value);
        this.setData({ typeIndex: index, typeHint: TYPES[index].hint, value: '' });
    },

    onInput(event) {
        this.setData({ value: event.detail.value });
    },

    onPickRole(event) {
        this.setData({ role: event.currentTarget.dataset.role });
    },

    onPickChild(event) {
        this.setData({ childIndex: Number(event.detail.value) });
    },

    async onSubmit() {
        const { familyId, types, typeIndex, value, role, children, childIndex, submitting } = this.data;
        if (submitting) {
            return;
        }
        const trimmed = (value || '').trim();
        if (!trimmed) {
            wx.showToast({ title: '请填写被邀请人', icon: 'none' });
            return;
        }
        if (role === 'kid' && children.length === 0) {
            wx.showToast({ title: '先添加宝宝档案才能邀请小孩', icon: 'none' });
            return;
        }

        const payload = {
            inviteeType: types[typeIndex].value,
            inviteeValue: trimmed,
            presetRole: role,
        };
        // parent 邀请不能带 childId：后端会按 400/1021 拒绝，前端别自己造这个错
        if (role === 'kid') {
            const child = children[childIndex];
            if (!child) {
                wx.showToast({ title: '请选择宝宝档案', icon: 'none' });
                return;
            }
            payload.childId = child.id;
        }

        this.setData({ submitting: true });
        wx.showLoading({ title: '发送中', mask: true });
        try {
            await api.invite(familyId, payload);
            wx.hideLoading();
            this.setData({ value: '' });
            // 说清"对方看不到通知"——没有推送，这是产品上明写的缺口
            wx.showModal({
                title: '邀请已发出',
                content: '对方登录后会在「待处理邀请」里看到，7 天内有效。V1 没有消息推送，麻烦线下告知一声。',
                showCancel: false,
                confirmText: '知道了',
            });
            await this.loadSent();
        } catch (error) {
            wx.hideLoading();
            wx.showToast({ title: readableError(error), icon: 'none' });
        } finally {
            this.setData({ submitting: false });
        }
    },

    onRevoke(event) {
        const inviteId = Number(event.currentTarget.dataset.id);
        wx.showModal({
            title: '撤销这条邀请？',
            content: '撤销后对方就看不到它了。',
            confirmText: '撤销',
            confirmColor: '#e05a5a',
            success: async (result) => {
                if (!result.confirm) {
                    return;
                }
                try {
                    await api.revokeInvite(this.data.familyId, inviteId);
                    await this.loadSent();
                } catch (error) {
                    wx.showToast({ title: readableError(error), icon: 'none' });
                    // 409/5006：对方刚好处理了，刷新即可，不是失败
                    await this.loadSent();
                }
            },
        });
    },
});

function typeLabel(type) {
    const found = TYPES.find((item) => item.value === type);
    return found ? found.label : type;
}

/** 剩余天数向上取整：还剩 3 小时也是"1 天"，不是"0 天"。 */
function remainText(expireAt) {
    const remain = expireAt - Date.now();
    if (remain <= 0) {
        return '已过期';
    }
    return `${Math.ceil(remain / 86400000)} 天内有效`;
}

function readableError(error) {
    const code = error && error.code;
    if (code === 1020) {
        return (error && error.message) || '填写的信息不对';
    }
    if (code === 1021) {
        // 后端文案已经说清了（缺 childId / 角色不对），直接用它
        return (error && error.message) || '请检查角色与宝宝档案';
    }
    if (code === 3007) {
        return '只有创建者可以邀请成员';
    }
    if (code === 3012) {
        return '该家庭已申请删除，暂时不能邀请';
    }
    if (code === 3014) {
        return (error && error.message) || '家庭人数已满';
    }
    if (code === 5005) {
        return '对方已经是这个家庭的成员了';
    }
    if (code === 5007) {
        return '已经邀请过了，等对方处理';
    }
    if (code === 5008) {
        return '这个宝宝档案已经绑定了账号';
    }
    return (error && error.message) || '网络不太顺，请重试';
}
