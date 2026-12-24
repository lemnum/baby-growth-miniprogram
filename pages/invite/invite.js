/**
 * 邀请家人。
 *
 * 一个页面三件事：发新邀请、看还在等的（可撤销）、看最近的回执。
 *
 * 四条要知道的：
 *   1. **没有推送**。发出去只代表"生成了一条 pending"，对方不登录就永远不知道。
 *      所以成功文案必须说清"对方登录后会看到"，否则会被当成"发了但没到"报 bug。
 *   2. **回执要单独拉一次**：默认口径只返回待处理的，对方一接受/拒绝，那条就从列表里
 *      凭空消失——邀请方分不清"她还没看到"、"她拒绝了"和"过期了"。所以这里用
 *      `scope=all` 拉近 30 天全状态，再按 `outcome` 分两组渲染。
 *   3. **三种标识的可用性不同**：手机号允许预邀请（对方没注册也能发）；
 *      用户名与邮箱必须已有账号，否则 400/1020。前端要提前提示，别让人白填一次。
 *   4. **小孩邀请必须选宝宝**，且那个宝宝不能已经绑过账号（后端 409/5008）。
 *      这里只列"看起来可用"的宝宝，真正的判定仍在服务端。
 */
const api = require('../../utils/api');

/**
 * 三种可邀请的身份。
 *
 * **没有 owner**：创建者只能有一个，换人走「转让」，不能靠发邀请发出来。
 * 也不要在这里写死成两个（家长/小孩）——亲友是这次新增的独立档位，
 * 它和小孩的默认权限不一样，用"非家长即小孩"的二元折叠分不出它。
 */
const ROLES = [
    { value: 'parent', label: '家长' },
    { value: 'relative', label: '亲友' },
    { value: 'kid', label: '小孩' },
];

const TYPES = [
    { value: 'phone', label: '手机号', hint: '对方还没注册也可以先邀请' },
    { value: 'username', label: '用户名', hint: '必须是已注册的账号' },
    { value: 'email', label: '邮箱', hint: '必须是已绑定邮箱的账号' },
];

/** outcome → 徽标文案。五态与后端一一对应，不做二次推导。 */
const OUTCOME_TEXT = {
    pending: '等待处理',
    accepted: '已接受',
    rejected: '已拒绝',
    revoked: '已撤销',
    expired: '已过期',
};

Page({
    data: {
        state: 'loading',
        errorText: '',

        familyId: null,
        types: TYPES,
        typeIndex: 0,
        typeHint: TYPES[0].hint,
        value: '',
        roles: ROLES,
        role: ROLES[0].value,

        /* 顺手写的成员备注（可选，只有创建者可见）：对方接受时写入成员行，最长 20 字 */
        remark: '',

        children: [],
        childIndex: 0,

        submitting: false,
        waiting: [],
        receipts: [],
    },

    onLoad(query) {
        const familyId = Number(query.familyId);
        if (!familyId) {
            this.setData({ state: 'error', errorText: '页面打开方式不对，请返回重试' });
            return;
        }
        this.setData({ familyId });
        this.load();
    },

    onShow() {
        // 从别处返回时把列表刷新一遍：对方可能刚好在这期间处理了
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
            const list = await api.sentInvites(this.data.familyId, { scope: 'all' });
            const rows = (list || []).map((item) => ({
                id: item.id,
                value: item.inviteeValue,
                typeLabel: typeLabel(item.inviteeType),
                roleText: roleLabel(item.presetRole),
                childName: item.childName || '',
                // 备注只有创建者视角拿得到（invite 页本来就只给创建者进），被邀请人那侧恒为 null
                remark: item.remark || '',
                outcome: item.outcome,
                outcomeText: OUTCOME_TEXT[item.outcome] || item.outcome,
                // 等着的看"还剩几天"，已回执的看"什么时候"——两种时间口径不能混用
                timeText: item.outcome === 'pending'
                    ? remainText(item.expireAt)
                    : outcomeTimeText(item),
            }));
            this.setData({
                // 顺序由服务端定（待处理在前），这里只按 outcome 分两组，不再排序
                waiting: rows.filter((row) => row.outcome === 'pending'),
                receipts: rows.filter((row) => row.outcome !== 'pending'),
            });
        } catch (error) {
            // 列表拉不到不影响发邀请，静默即可——不要用一条 toast 打断主流程
            this.setData({ waiting: [], receipts: [] });
        }
    },

    onPickType(event) {
        const index = Number(event.detail.value);
        this.setData({ typeIndex: index, typeHint: TYPES[index].hint, value: '' });
    },

    onInput(event) {
        this.setData({ value: event.detail.value });
    },

    onInputRemark(event) {
        this.setData({ remark: event.detail.value });
    },

    onPickRole(event) {
        this.setData({ role: event.currentTarget.dataset.role });
    },

    onPickChild(event) {
        this.setData({ childIndex: Number(event.detail.value) });
    },

    async onSubmit() {
        const { familyId, types, typeIndex, value, role, children, childIndex, remark, submitting } = this.data;
        if (submitting) {
            return;
        }
        const trimmed = (value || '').trim();
        if (!trimmed) {
            wx.showToast({ title: '请填写被邀请人', icon: 'none' });
            return;
        }
        // 备注与成员页同一口径：trim 后最长 20 字，空白 = 不设备注（后端也会再校验一次）
        const trimmedRemark = (remark || '').trim();
        if (trimmedRemark.length > 20) {
            wx.showToast({ title: '备注最多 20 个字', icon: 'none' });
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
        if (trimmedRemark) {
            payload.remark = trimmedRemark;
        }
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
            this.setData({ value: '', remark: '' });
            // 说清"对方看不到通知"——没有推送，这是产品上明写的缺口
            wx.showModal({
                title: '邀请已发出',
                content: '对方登录后会在「待处理邀请」里看到，7 天内有效。小程序暂时不会推送通知，麻烦线下告知一声。',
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

/** 角色码 → 中文。查不到就原样返回，别默认成"家长"（那会把新角色说成旧角色） */
function roleLabel(role) {
    const found = ROLES.find((item) => item.value === role);
    return found ? found.label : (role || '');
}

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

/**
 * 已回执那一行的第二个时间口径。
 *
 * 只有 accepted 有准确时刻（`acceptedAt`）。过期用 `expireAt`——它就是过期那一刻，
 * 不是"现在"。拒绝与撤销没有落库时刻（表里只有 `accepted_at`），所以这两行只显示结果，
 * 不编一个"刚刚"出来。
 */
function outcomeTimeText(item) {
    if (item.outcome === 'accepted' && item.acceptedAt) {
        return `${agoText(item.acceptedAt)}加入`;
    }
    if (item.outcome === 'expired') {
        return `${agoText(item.expireAt)}过期`;
    }
    return item.outcome === 'rejected' ? '对方拒绝了这次邀请' : '你撤销了这次邀请';
}

/** 粗粒度相对时间：只到"天"就够，精确到分钟只会让列表更难读。 */
function agoText(timestamp) {
    const diff = Date.now() - timestamp;
    if (diff < 60000) {
        return '刚刚';
    }
    if (diff < 3600000) {
        return `${Math.floor(diff / 60000)} 分钟前`;
    }
    if (diff < 86400000) {
        return `${Math.floor(diff / 3600000)} 小时前`;
    }
    return `${Math.floor(diff / 86400000)} 天前`;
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
