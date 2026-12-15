const api = require('../../utils/api');
const auth = require('../../utils/auth');
const context = require('../../utils/context');
const { initial } = require('../../utils/format');
const { createState, pendingText } = require('../../utils/family');
const layout = require('../../utils/home-layout');
const notify = require('../../utils/notification');

/**
 * 「我的」Tab：账号 → 当前家庭 → 家庭组 → 内容组 → 其他。
 *
 * 这一页是**入口的集散地**，不是表单页。用户名 / 密码 / 微信 / 注销那些低频但必须存在的
 * 东西全部收进 `pages/profile`——一页塞 8 个入口等于没有入口，长辈根本找不到"家庭成员"在哪。
 *
 * 家庭管理的入口全部挂在这里（05 §5 的决定）：家庭是上下文而不是内容容器，
 * 低频操作不该在首页占一行。
 */
Page({
    data: {
        /** loading | needLogin | error | ready（ready 里再用 current 是否为空区分无家庭） */
        state: 'loading',
        errorText: '',

        me: null,
        /** 头像首字：昵称优先，没有就用用户名 */
        initial: '',

        families: [],
        /** 当前家庭：{ familyId, name, role, memberCount, childCount, children } */
        current: null,

        /** 收到的待处理邀请条数（红点） */
        pendingCount: 0,
        /** 同一条数对应的提示语，见 utils/family.js pendingText */
        pendingText: '',
        /** 创建家庭入口状态：join / full / create，见 utils/family.js */
        familyCreate: { mode: 'create', label: '创建家庭', newLabel: '+ 新建', hint: '', disabled: false },

        /** 首页布局偏好（本机）：行末显示当前布局名，点开切换 */
        layoutName: '',

        /** 设置卡片内的标签：display（显示）/ push（推送） */
        settingTab: 'display',

        /** 推送偏好状态行（服务端权威）：[{sceneKey,label,enabled,remaining,grantedTotal}] */
        pushItems: [],
        /** 授权/加载中的按钮态，防连点 */
        pushBusy: false,
    },

    onShow() {
        this.load();
    },

    onPullDownRefresh() {
        this.load().finally(() => wx.stopPullDownRefresh());
    },

    async load() {
        this.setData({ state: this.data.me ? this.data.state : 'loading', errorText: '' });
        try {
            const login = await auth.ensureLogin();
            // 未登录 / 待激活 / 刚退出：这一页只给一个「去登录」，不自己弹登录页——
            // 它是 tab，用户点过来时不该被莫名弹走
            if (login.needLogin || login.needPhone || login.needInvite) {
                this.setData({ state: 'needLogin' });
                return;
            }

            // 邀请条数失败不该拖垮整页：它只是红点
            const [me, data, pending] = await Promise.all([
                api.me(),
                api.myFamilies(),
                api.pendingInvites().catch(() => []),
            ]);

            const families = (data.families || []).map((family) => ({
                familyId: family.familyId,
                name: family.name,
                // 创建者身份与权限档位分开：role 里已经没有 owner 这个值了
                isOwner: Boolean(family.isOwner),
                role: family.role,
                writable: family.writable,
                memberCount: family.memberCount || 0,
                children: family.children || [],
                childCount: (family.children || []).length,
            }));

            const current = this.pickFamily(families);
            const pendingCount = (pending || []).length;

            this.setData({
                state: 'ready',
                me,
                initial: initial(me.nickname || me.username || '我'),
                families,
                current,
                pendingCount,
                pendingText: pendingText(pendingCount),
                familyCreate: createState(data.quotaLimit, data.quotaUsed),
                layoutName: layout.nameOf(layout.current()),
            });

            // 推送偏好是"锦上添花"：登录后才拉，失败也不拖垮整页
            this.loadPushSettings();

            // 上下文对齐：这里选出来的家庭就是首页/相册该看的那个。
            // 页面只是"读"上下文，但读完之后必须把失效的部分修好，否则相册会一直空着。
            if (current) {
                const saved = context.get();
                const child = current.children.find((item) => item.id === saved.childId)
                    || current.children[0]
                    || null;
                context.set({
                    familyId: current.familyId,
                    familyName: current.name,
                    childId: child ? child.id : null,
                    childName: child ? child.name : '',
                });
            } else {
                // 一个家庭都没有：清掉可能指向"已被移出/已删除"的旧上下文
                context.clear();
            }
        } catch (err) {
            if (err.isAuth) {
                this.setData({ state: 'needLogin' });
                return;
            }
            this.setData({ state: 'error', errorText: err.message || '加载失败' });
        }
    },

    /** 上下文里的家庭优先；其次第一个可写的；最后第一个（全部只读时也得能看） */
    pickFamily(families) {
        if (!families.length) {
            return null;
        }
        const savedId = context.get().familyId;
        const saved = families.find((item) => item.familyId === savedId);
        if (saved) {
            return saved;
        }
        return families.find((item) => item.writable) || families[0];
    },

    onRetry() {
        this.setData({ state: 'loading' });
        this.load();
    },

    onOpenLogin() {
        wx.navigateTo({ url: '/pages/login/login' });
    },

    // ------------------------------------------------------------------ 账号

    onOpenProfile() {
        wx.navigateTo({ url: '/pages/profile/profile' });
    },

    // ------------------------------------------------------------------ 家庭

    /**
     * 「我的」里点家庭列表的某一行。
     *
     * 首页那个"切换家庭 ▾"还是 actionSheet（它只有一行地方，放不下列表）；
     * 这里是完整列表，超过一个家庭才画。
     * 点当前那一行不做任何事——重设上下文会把用户刚在首页选的宝宝冲掉。
     */
    onSwitchToFamily(e) {
        const index = Number(e.currentTarget.dataset.index);
        const picked = this.data.families[index];
        if (!picked) {
            return;
        }
        if (this.data.current && picked.familyId === this.data.current.familyId) {
            return;
        }
        this.applyFamily(picked);
    },

    /**
     * 切到某个家庭：写共享上下文 + 更新本页。
     *
     * 宝宝也跟着换：沿用旧 childId 只在它属于新家庭时才成立，否则会指向别的家庭的孩子，
     * 首页/相册会拿着一个不属于当前家庭的 childId 去请求。
     */
    applyFamily(picked) {
        if (!picked) {
            return;
        }
        const child = picked.children[0] || null;
        context.set({
            familyId: picked.familyId,
            familyName: picked.name,
            childId: child ? child.id : null,
            childName: child ? child.name : '',
        });
        this.setData({ current: picked });
        // 首页/相册在 onShow 时自己读上下文重拉，这里不用逐页通知
    },

    /**
     * 创建入口分发：配额 0 → 加入家庭说明；配额满 → 先解散提示；有余额才弹创建框。
     * 这里不靠 err.message 事后判，状态在建家庭请求之前就算好了。
     */
    onCreateFamily() {
        const state = this.data.familyCreate || { mode: 'create' };
        if (state.mode === 'join') {
            wx.showModal({ title: '加入家庭', content: state.hint, showCancel: false });
            return;
        }
        if (state.mode === 'full') {
            wx.showModal({ title: '无法创建', content: state.hint, showCancel: false });
            return;
        }
        this.openCreateDialog();
    },

    /** 真正有配额时才弹的创建输入框 */
    openCreateDialog() {
        wx.showModal({
            title: '创建家庭',
            editable: true,
            placeholderText: '给家庭起个名字（1-20 字）',
            success: async (res) => {
                if (!res.confirm) {
                    return;
                }
                const name = (res.content || '').trim();
                if (!name) {
                    wx.showToast({ title: '请填写家庭名称', icon: 'none' });
                    return;
                }
                wx.showLoading({ title: '创建中', mask: true });
                try {
                    const created = await api.createFamily(name);
                    wx.hideLoading();
                    // 建完直接切过去：否则用户建完还停在"没有家庭"，会以为没成功
                    if (created && created.familyId) {
                        context.set({
                            familyId: created.familyId,
                            familyName: name,
                            childId: null,
                            childName: '',
                        });
                    }
                    await this.load();
                } catch (err) {
                    wx.hideLoading();
                    wx.showModal({ title: '无法创建', content: err.message, showCancel: false });
                }
            },
        });
    },

    /**
     * 宝宝档案：先进列表，点某一行才到详情。排序也在列表页上做——
     * 顺序只有对着列表才看得见，直接进详情会让"调整顺序"无处安放。
     */
    onOpenChildProfile() {
        const { current } = this.data;
        if (!current) {
            return;
        }
        wx.navigateTo({ url: `/pages/child-list/child-list?familyId=${current.familyId}` });
    },

    onOpenMembers() {
        const { current } = this.data;
        if (!current) {
            return;
        }
        wx.navigateTo({
            url: `/pages/members/members?familyId=${current.familyId}`
                + `&familyName=${encodeURIComponent(current.name || '')}`,
        });
    },

    onOpenFamilySettings() {
        const { current } = this.data;
        if (!current) {
            return;
        }
        wx.navigateTo({
            url: `/pages/family-settings/family-settings?familyId=${current.familyId}`
                + `&familyName=${encodeURIComponent(current.name || '')}`,
        });
    },

    // ------------------------------------------------------------------ 内容

    onOpenInvites() {
        wx.navigateTo({ url: '/pages/invites/invites' });
    },

    onOpenRecycle() {
        const { current } = this.data;
        if (!current) {
            return;
        }
        wx.navigateTo({ url: `/pages/recycle/recycle?familyId=${current.familyId}` });
    },

    // ------------------------------------------------------------------ 设置（显示 / 推送）

    /** 设置卡片内的标签切换：display / push */
    onSettingTab(e) {
        const tab = e.currentTarget.dataset.tab;
        if (tab !== 'display' && tab !== 'push') {
            return;
        }
        this.setData({ settingTab: tab });
        if (tab === 'push') {
            this.loadPushSettings();
        }
    },

    /** 推送场景的展示文案（服务端只给 sceneKey，文案在前端，便于按长辈口径调） */
    pushLabel(sceneKey) {
        return sceneKey === notify.SCENE_DIARY ? '家人新日记'
            : sceneKey === notify.SCENE_DIGEST ? '赞和评论汇总' : sceneKey;
    },

    async loadPushSettings() {
        // 预取模板 ID：授权点击时必须同步调 wx.requestSubscribeMessage，不能临时联网
        notify.loadTemplates().catch(() => {});
        try {
            const data = await notify.preferences();
            const items = (data.items || []).map((item) => ({
                ...item,
                label: this.pushLabel(item.sceneKey),
                statusText: item.remaining > 0
                    ? `还可收 ${item.remaining} 条`
                    : '次数已用完，点下方按钮补充',
            }));
            this.setData({ pushItems: items });
        } catch (err) {
            this.setData({ pushItems: [] });
        }
    },

    /** 开关变更：只改开关，不动配额；用服务端返回值回显 */
    async onTogglePush(e) {
        if (this.data.pushBusy) {
            return;
        }
        const index = Number(e.currentTarget.dataset.index);
        const item = this.data.pushItems[index];
        if (!item) {
            return;
        }
        const enabled = !item.enabled;
        const next = this.data.pushItems.map((it, i) => i === index ? { ...it, enabled } : it);
        this.setData({ pushItems: next, pushBusy: true });
        try {
            const data = await notify.updateSwitches(
                this.data.pushItems.map((it) => ({ sceneKey: it.sceneKey, enabled: it.enabled })));
            this.setData({ pushItems: (data.items || []).map((it) => ({
                ...it,
                label: this.pushLabel(it.sceneKey),
                statusText: it.remaining > 0 ? `还可收 ${it.remaining} 条` : '次数已用完，点下方按钮补充',
            })) });
        } catch (err) {
            // 回滚这一行的开关：写失败就别让界面显示一个没生效的开关
            this.setData({ pushItems: this.data.pushItems.map((it, i) => i === index ? { ...it, enabled: !enabled } : it) });
            wx.showToast({ title: err.message || '设置失败', icon: 'none' });
        } finally {
            this.setData({ pushBusy: false });
        }
    },

    /** 授权按钮：必须在点击的同步调用栈里发起 wx.requestSubscribeMessage */
    async onGrantPush() {
        if (this.data.pushBusy) {
            return;
        }
        this.setData({ pushBusy: true });
        try {
            await notify.requestAuthorization();
            wx.showToast({ title: '已开启，次数已补充', icon: 'success' });
            await this.loadPushSettings();
        } catch (err) {
            wx.showModal({ title: '授权未完成', content: err.message || '请重试', showCancel: false });
        } finally {
            this.setData({ pushBusy: false });
        }
    },

    // ------------------------------------------------------------------ 显示设置

    /**
     * 首页布局切换：当前项带「（当前）」；选中写本机偏好，回首页 onShow 重新读取即生效。
     * 存的是设备级偏好，与家庭/宝宝无关，切家庭不会重置。
     */
    onOpenLayoutPicker() {
        const options = layout.list();
        const currentId = layout.current();
        wx.showActionSheet({
            itemList: options.map((item) => `${item.name}${item.id === currentId ? '（当前）' : ''}`),
            success: (res) => {
                const picked = options[res.tapIndex];
                if (!picked || picked.id === currentId) {
                    return;
                }
                layout.set(picked.id);
                this.setData({ layoutName: picked.name });
                wx.showToast({ title: `已切换为${picked.name}`, icon: 'none' });
            },
        });
    },

    // ------------------------------------------------------------------ 其他

    /** 管理员专区：入口按 `me.isAdmin` 渲染，页面自己还会再校验一次（403/3021） */
    onOpenAdmin() {
        wx.navigateTo({ url: '/pages/admin/admin' });
    },

    /**
     * 内容审核：入口按 `me.canModerate` 渲染（超管或拥有 diary.audit.manual）。
     *
     * 与管理员专区是两个入口而不是一个：审核员大概率不是管理员，把他带进
     * 用户管理/系统配置只会让他看到一堆点了就 403 的按钮。
     */
    onOpenModeration() {
        wx.navigateTo({ url: '/pages/moderation/moderation' });
    },

    /**
     * 退出登录。
     *
     * 小程序会自动静默登录，所以"退出"不是把 token 扔掉就完了——
     * 真正的开关是 `auth.logout()` 里那个 manualLogout 标志，否则页面一 onShow 又登回来了。
     * 上下文也要清：这台设备之后可能是别人用。
     */
    onLogout() {
        wx.showModal({
            title: '退出登录？',
            content: '退出后需要重新登录才能查看家庭日记。',
            confirmText: '退出',
            confirmColor: '#e05a5a',
            success: (res) => {
                if (!res.confirm) {
                    return;
                }
                context.clear();
                auth.logout();
            },
        });
    },
});
