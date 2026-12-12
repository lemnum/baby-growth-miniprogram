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
 *   4. **「我是不是创建者」看 `isOwner`，不看 `role === 'owner'`**：`role` 现在只是权限档位
 *      （创建者是 `parent`），用 `role` 判会得到"我不是自己家的创建者"这种结论。
 *   5. **角色标签只有创建者看得到**。服务端对普通成员把 `role` 置成 `null`——
 *      角色档位是管理信息，普通成员看到"我是小孩、他是家长"只会变成一次无意义的比较，
 *      又不能自己改。不要在前端补一个默认值把它画出来。
 *   6. **备注只有创建者看得到、也只有他能写**。服务端对别的成员把 `remark` 置 `null`、
 *      `canRemark` 置 `false`：备注是创建者私人的记忆辅助（"外婆""二姨"），不是家庭内公开的称谓。
 *      不要用 `isOwner && !mine` 自己再判一次——两处判断必然漂移。
 */
const api = require('../../utils/api');

Page({
    data: {
        /** loading | error | ready */
        state: 'loading',
        errorText: '',

        familyId: null,
        members: [],
        /** 我是创建者吗：决定是否画「邀请」/「改角色」。判据是 isOwner，不是 role */
        isOwner: false,
        /** 本家庭的角色清单 `[{roleCode, roleName, sortOrder}]`，改角色时用；只有创建者会拉 */
        roles: [],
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
            const me = (list || []).find((item) => item.mine);
            const isOwner = Boolean(me && me.isOwner);

            // 角色清单只有创建者会用（改角色要它，角色标签也要它翻中文）。
            // 拉不到就当没有：页面照常显示，只是没有角色标签、点不了改角色——
            // 这比整页报错好，成员列表本身与权限无关。
            const roles = isOwner ? await loadRoles(familyId) : [];

            const members = (list || []).map((item) => ({
                memberId: item.memberId,
                userId: item.userId,
                // 昵称是后填的，注册时可能为空：这里回退到系统用户名，别在卡片上留一行空白
                displayName: item.nickname || item.username || `成员${item.memberId}`,
                role: item.role,
                // 创建者那一行固定显示「创建者」；其余行按 roleCode 翻中文（role 为 null 就没有）
                roleText: item.isOwner ? '创建者' : roleNameOf(roles, item.role),
                isOwner: Boolean(item.isOwner),
                mine: item.mine,
                canRemove: item.canRemove,
                // 备注只对创建者可见（服务端只回给他）；canRemark 也是服务端算的，
                // 不要用 isOwner 再判一次：两处判断必然漂移，漂移之后"这行为什么没有备注"就没有答案
                remark: item.remark || '',
                canRemark: Boolean(item.canRemark),
                /** 改角色只对"创建者看别人"有意义：自己那一行只能走转让 */
                canChangeRole: isOwner && !item.isOwner,
                joinedAt: item.joinedAt,
                // 一个成员可以对多个宝宝各有关系（妈妈对两个孩子都是"妈妈"），所以是数组
                relationText: (item.relations || [])
                    .map((relation) => `${relation.relation || '家庭成员'}·${relation.childName}`)
                    .join(' '),
            }));

            this.setData({
                state: 'ready',
                members,
                isOwner,
                roles,
                myMemberId: me ? me.memberId : null,
            });
        } catch (error) {
            this.setData({ state: 'error', errorText: readableError(error) });
        }
    },

    onOpenInvite() {
        wx.navigateTo({ url: `/pages/invite/invite?familyId=${this.data.familyId}` });
    },

    onOpenPermissions() {
        wx.navigateTo({ url: `/pages/role-permissions/role-permissions?familyId=${this.data.familyId}` });
    },

    /**
     * 改角色。三选（家长/亲友/小孩），**没有 owner 选项**——
     * 创建者变更只能走转让，把它做成一个可选档位就等于允许"随手换主人"。
     *
     * 用原生 actionSheet 而不是自绘弹层：这一屏只有 3 个选项，
     * 自绘要多一层遮罩、一套滚动、一套确认态，收益只是一个勾。
     */
    onChangeRole(event) {
        const memberId = Number(event.currentTarget.dataset.memberId);
        const target = this.data.members.find((item) => item.memberId === memberId);
        const roles = this.data.roles;
        if (!target || !target.canChangeRole || this.working) {
            return;
        }
        if (roles.length === 0) {
            // 角色清单没拉到（弱网时 loadRoles 会吞掉错误）：不静默失败，否则点了没反应
            wx.showToast({ title: '角色清单没加载出来，下拉刷新试试', icon: 'none' });
            return;
        }

        wx.showActionSheet({
            itemList: roles.map((role) => (
                role.roleCode === target.role ? `${role.roleName}（当前）` : role.roleName
            )),
            success: async (result) => {
                const picked = roles[result.tapIndex];
                // 选了当前那个：不发请求。发过去也行，但会白写一次审计
                if (!picked || picked.roleCode === target.role) {
                    return;
                }
                this.working = true;
                wx.showLoading({ title: '处理中', mask: true });
                try {
                    await api.updateMemberRole(this.data.familyId, memberId, picked.roleCode);
                    wx.hideLoading();
                    wx.showToast({ title: `已改为${picked.roleName}`, icon: 'none' });
                    await this.load();
                } catch (error) {
                    wx.hideLoading();
                    wx.showToast({ title: readableError(error), icon: 'none' });
                    // 4008：他已经被别人移除了；刷新列表比留着一个改不动的行更对
                    if (error && error.code === 4008) {
                        await this.load();
                    }
                } finally {
                    this.working = false;
                }
            },
        });
    },

    /** 家庭管理：转让创建者 + 删除家庭。只有创建者进得来，所以入口也只画给他。 */
    onOpenSettings() {
        wx.navigateTo({
            url: `/pages/family-settings/family-settings?familyId=${this.data.familyId}`
                + `&familyName=${encodeURIComponent(this.data.familyName || '')}`,
        });
    },

    /**
     * 备注：只有创建者能写，也只对他可见。
     *
     * <p>用 `wx.showModal({editable})` 而不是自绘弹层：这一屏只需要一个单行输入，
     * 自绘要遮罩、键盘顶起、字数计数三套代码，收益只是一个更长的输入框。
     *
     * <p>清空走同一入口（提交空串）：备注不是"有/无"两个动作，用户想的是"改成不标注"。
     */
    onEditRemark(event) {
        const memberId = Number(event.currentTarget.dataset.memberId);
        const target = this.data.members.find((item) => item.memberId === memberId);
        if (!target || !target.canRemark || this.working) {
            return;
        }
        wx.showModal({
            title: `备注 ${target.displayName}`,
            editable: true,
            placeholderText: '只有你能看到，如「外婆」「二姨」',
            content: target.remark || '',
            confirmText: '保存',
            success: async (result) => {
                if (!result.confirm) {
                    return;
                }
                const remark = (result.content || '').trim();
                if (remark === target.remark) {
                    // 没改就不发请求：会白写一次审计，也让"保存成功"变成一句空话
                    return;
                }
                this.working = true;
                wx.showLoading({ title: '保存中', mask: true });
                try {
                    await api.setMemberRemark(this.data.familyId, memberId, remark);
                    wx.hideLoading();
                    wx.showToast({ title: remark ? '备注已保存' : '备注已清除', icon: 'none' });
                    await this.load();
                } catch (error) {
                    wx.hideLoading();
                    wx.showToast({ title: readableError(error), icon: 'none' });
                    // 4008：他已经被别人移除了，刷新一下列表比留一条改不动的行更对
                    if (error && error.code === 4008) {
                        await this.load();
                    }
                } finally {
                    this.working = false;
                }
            },
        });
    },

    onRemove(event) {        const memberId = Number(event.currentTarget.dataset.memberId);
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

/**
 * 角色码 → 中文名。
 *
 * 名字以服务端为准（`family_role.role_name`），这里只是查表；查不到就返回空串，
 * 让模板不画那个标签——**不要回退成"家长"**：一个没见过的新角色被显示成家长，
 * 比不显示更误导。
 */
function roleNameOf(roles, roleCode) {
    if (!roleCode) {
        return '';
    }
    const found = (roles || []).find((role) => role.roleCode === roleCode);
    return found ? found.roleName : '';
}

/** 角色清单拉不到不阻塞页面：列表本身与权限无关，只是少了标签与改角色入口 */
function loadRoles(familyId) {
    return api.rolePermissions(familyId)
        .then((view) => view.roles || [])
        .catch(() => []);
}

function readableError(error) {
    const code = error && error.code;
    if (code === 4004) {
        return '你已不在这个家庭里';
    }
    if (code === 3010) {
        return '创建者不能退出，请先转让或删除家庭';
    }
    if (code === 3011) {
        return '创建者的角色不能改，只能转让';
    }
    if (code === 3012) {
        return '该家庭已申请删除，仅可查看';
    }
    return (error && error.message) || '网络不太顺，请重试';
}
