const api = require('../../utils/api');

/**
 * 用户详情：启停账号、分配角色、看所属家庭。
 *
 * 三个判断都由服务端给（`self` / `lastAdmin` / `status`），这一页只负责把它们变成
 * "按钮能不能点"和一句原因说明。**前端不重算**：这两个布尔随时会因为别人同时操作而变，
 * 而真正的拦截在服务端——按钮画灰只是别让人白点一次。
 *
 * 角色提交是**全量替换**：勾完一次提交整个集合。不做"点一下就发一个请求"，
 * 那会让"这个账号到底有哪些角色"出现中间态，而中间态就是越权窗口。
 */
Page({
    data: {
        /** loading | error | forbidden | ready */
        state: 'loading',
        errorText: '',

        user: null,
        /** [{code,label,checked}] —— 三种系统角色，顺序固定 */
        roles: [],
        families: [],

        savingRoles: false,
        togglingStatus: false,
    },

    onLoad(query) {
        this.userId = Number(query && query.id);
    },

    onShow() {
        this.load();
    },

    async load() {
        if (!this.userId) {
            this.setData({ state: 'error', errorText: '缺少用户 id' });
            return;
        }
        try {
            const user = await api.adminUser(this.userId);
            this.setData({
                state: 'ready',
                user: decorate(user),
                roles: buildRoles(user.roleCodes || []),
                families: (user.families || []).map(decorateFamily),
            });
        } catch (err) {
            if (err.isAuth) {
                wx.navigateTo({ url: '/pages/login/login' });
                return;
            }
            if (err.httpStatus === 403 || err.code === 3007) {
                this.setData({ state: 'forbidden' });
                return;
            }
            this.setData({ state: 'error', errorText: err.message || '加载失败' });
        }
    },

    // ------------------------------------------------------------------ 启停

    onToggleStatus() {
        const user = this.data.user;
        if (!user || this.data.togglingStatus) {
            return;
        }
        // 服务端已经算好"这一下不该点"，前端就别让弹窗出现
        if (user.statusAction.blocked) {
            wx.showModal({ title: '不能这样做', content: user.statusAction.blockedReason, showCancel: false });
            return;
        }

        const disabling = user.status !== 'disabled';
        wx.showModal({
            title: disabling ? '停用这个账号？' : '恢复这个账号？',
            content: disabling
                ? '停用后他下次请求就会被拒，且需要重新登录才能恢复使用（旧登录态不会自动复活）。'
                : '恢复后他能正常登录，但之前的登录态已经作废，需要重新登录。',
            confirmText: disabling ? '停用' : '恢复',
            confirmColor: disabling ? '#e05a5a' : '#ff8a4c',
            success: async (res) => {
                if (!res.confirm) {
                    return;
                }
                this.setData({ togglingStatus: true });
                try {
                    await api.setAdminUserStatus(this.userId, disabling ? 'disabled' : 'active');
                    await this.load();
                    wx.showToast({ title: disabling ? '已停用' : '已恢复', icon: 'none' });
                } catch (err) {
                    wx.showModal({ title: '操作失败', content: err.message, showCancel: false });
                } finally {
                    this.setData({ togglingStatus: false });
                }
            },
        });
    },

    // ------------------------------------------------------------------ 角色

    onToggleRole(e) {
        // 自己的角色整块只读：服务端对"取消自己的管理员"回 403/3017，
        // 所以这里能点也只会白点一次。加角色给自己没有真实场景，索性一起关掉。
        if (this.data.user && this.data.user.rolesLocked) {
            wx.showToast({ title: this.data.user.rolesLockedReason, icon: 'none' });
            return;
        }
        const index = Number(e.currentTarget.dataset.index);
        const roles = this.data.roles.slice();
        if (!roles[index]) {
            return;
        }
        roles[index] = Object.assign({}, roles[index], { checked: !roles[index].checked });
        this.setData({ roles, dirty: roles.some((role, i) => role.checked !== this.data.user.roleCodes.includes(role.code)) });
    },

    async onSaveRoles() {
        if (this.data.savingRoles) {
            return;
        }
        if (this.data.user && this.data.user.rolesLocked) {
            wx.showToast({ title: this.data.user.rolesLockedReason, icon: 'none' });
            return;
        }
        const codes = this.data.roles.filter((role) => role.checked).map((role) => role.code);
        if (codes.length === 0) {
            // 空集合服务端也会拒（1040），但先在这里拦住能少一次往返
            wx.showToast({ title: '至少要留一个角色', icon: 'none' });
            return;
        }
        this.setData({ savingRoles: true });
        try {
            await api.setAdminUserRoles(this.userId, codes);
            await this.load();
            wx.showToast({ title: '已保存', icon: 'none' });
        } catch (err) {
            wx.showModal({ title: '保存失败', content: err.message, showCancel: false });
        } finally {
            this.setData({ savingRoles: false });
        }
    },

    onRetry() {
        this.setData({ state: 'loading' });
        this.load();
    },

    onBack() {
        wx.navigateBack();
    },
});

const ROLE_LABELS = {
    ROLE_ADMIN: '管理员',
    ROLE_MEMBER: '会员',
    ROLE_NORMAL: '普通用户',
};

const ROLE_HINTS = {
    ROLE_ADMIN: '能进管理端：改账号状态、分配角色、改系统配置',
    ROLE_MEMBER: '仅影响默认配额，比如能建几个家庭',
    ROLE_NORMAL: '基础权限：建家庭、写日记、被邀请加入',
};

const STATUS_TEXT = {
    active: '正常',
    disabled: '已停用',
    pending: '待激活',
};

const SOURCE_TEXT = {
    self: '自己注册',
    admin: '管理员创建',
    invite: '邀请注册',
};

function buildRoles(selected) {
    return ['ROLE_ADMIN', 'ROLE_MEMBER', 'ROLE_NORMAL'].map((code) => ({
        code,
        label: ROLE_LABELS[code],
        hint: ROLE_HINTS[code],
        checked: selected.indexOf(code) >= 0,
    }));
}

/**
 * 详情加工。
 *
 * `statusAction.blocked` 是"这一下不该点"的判定，两条规则各自给一句原因：
 * 停用自己、或动到最后一个管理员。**前者比后者常见得多**，所以先判前者。
 *
 * `rolesLocked` 独立于它：停用与改角色是两件事，原因也不同。自己的角色整块锁住，
 * 因为唯一能被接受的自改是"给自己加一个角色"，而那没有场景；减掉管理员必被 3017 拒。
 * 也就是说，留着可点只会造出一个**必然失败**的按钮。
 */
function decorate(user) {
    const isSelf = Boolean(user.self);
    const lastAdmin = Boolean(user.lastAdmin);

    let blocked = '';
    if (isSelf) {
        blocked = '不能停用自己——停用后这个账号立刻需要重新登录，而解封的人正是你自己';
    } else if (lastAdmin && user.status === 'active') {
        blocked = '这是最后一个管理员，停用后没人能再管理系统';
    }

    const disabling = user.status !== 'disabled';
    return Object.assign({}, user, {
        statusText: STATUS_TEXT[user.status] || user.status,
        sourceText: SOURCE_TEXT[user.registerSource] || user.registerSource,
        registeredText: formatTime(user.registeredAt),
        activatedText: formatTime(user.activatedAt),
        loginText: user.lastLoginAt ? formatTime(user.lastLoginAt) : '还没登录过',
        phoneText: user.phone || '未绑定',
        passwordText: user.hasPassword ? '已设置' : '未设置',
        wechatText: user.wechatBound ? '已绑定' : '未绑定',
        rolesLocked: isSelf,
        rolesLockedReason: isSelf ? '不能修改自己的角色' : '',
        rolesLockedNote: isSelf
            ? '自己的角色不能自己改：去掉管理员会把自己锁在门外。需要别人来改你。'
            : '',
        statusAction: {
            blocked: Boolean(blocked),
            blockedReason: blocked,
            label: user.status === 'disabled' ? '恢复使用' : '停用账号',
            danger: disabling,
        },
    });
}

function decorateFamily(f) {
    const role = f.memberRole === 'owner' ? '创建者' : '成员';
    const status = f.memberStatus === 'active' ? role : `${role}（已退出）`;
    return Object.assign({}, f, { roleText: status });
}

function formatTime(ms) {
    if (!ms) {
        return '—';
    }
    const d = new Date(ms);
    const pad = (n) => (n < 10 ? `0${n}` : `${n}`);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
