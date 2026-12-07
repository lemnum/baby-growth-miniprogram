const api = require('../../utils/api');
const auth = require('../../utils/auth');
const { ageText, formatDay, initial } = require('../../utils/format');

const PAGE_SIZE = 10;

Page({
    data: {
        /** loading | needLogin | error | noFamily | noChild | ready */
        state: 'loading',
        errorText: '',

        families: [],
        currentFamilyId: null,
        currentFamilyName: '',
        /** 封面绝对地址（没有就是空串，模板据此决定要不要铺图） */
        currentFamilyCover: '',
        /** owner|parent|kid：只有创建者能撤销删除/转让，横幅上的「去处理」据此渲染 */
        currentRole: '',
        writable: true,

        babies: [],
        currentBabyIndex: 0,

        leftColumn: [],
        rightColumn: [],

        loadingMore: false,
        hasMore: true,
        emptyTimeline: false,

        /** 待处理邀请条数：「我的」还没做，先在首页给一个提醒入口 */
        pendingCount: 0,
    },

    /** 游标：只放实例上，不进 data（setData 传输无意义） */
    cursor: { time: null, id: null },
    /** 防止 onShow 与下拉刷新同时进入 */
    booting: false,

    /**
     * 接受邀请后会用 `reLaunch('/pages/index/index?familyId=N')` 回到这里，
     * 要求首页直接切到那个家庭——否则用户点了"加入"，回到首页看到的还是旧家庭。
     * 只用一次：用掉就清空，避免之后一直钉死在它上面。
     */
    preferredFamilyId: null,

    onLoad(query) {
        const preferred = Number(query && query.familyId);
        if (preferred) {
            this.preferredFamilyId = preferred;
        }
        if (typeof wx.showShareMenu === 'function') {
            wx.showShareMenu({ menus: ['shareAppMessage'] });
        }
    },

    /** 家庭首页转发：只带 familyId，对方仍要登录且是家庭成员才能看到内容 */
    onShareAppMessage() {
        const familyId = this.data.currentFamilyId;
        const name = this.data.currentFamilyName;
        const imageUrl = this.data.currentFamilyCover;
        return {
            title: name ? `${name}的成长记录` : '宝宝成长日记',
            path: familyId ? `/pages/index/index?familyId=${familyId}` : '/pages/index/index',
            ...(imageUrl ? { imageUrl } : {}),
        };
    },

    onShow() {
        this.bootstrap();
    },

    onPullDownRefresh() {
        this.bootstrap().finally(() => wx.stopPullDownRefresh());
    },

    onReachBottom() {
        this.loadTimeline(false);
    },

    /**
     * 启动流程：登录 → 我的家庭 → 选当前家庭/宝宝 → 拉时间轴。
     *
     * 每次 onShow 都重跑：发布页返回后要看到新日记，而"局部通知刷新"在页面栈里
     * 容易漏（比如从登录页回来）。这里最多两个查询，代价可控。
     */
    async bootstrap() {
        if (this.booting) {
            return;
        }
        this.booting = true;
        this.setData({ state: this.data.state === 'ready' ? 'ready' : 'loading', errorText: '' });

        try {
            const login = await auth.ensureLogin();
            // needInvite：这个微信没账号且注册没开放；needPhone：待激活账号要验手机号。
            // 两者都得去登录页——但登录页看到的是两套不同的表单。
            if (login.needPhone || login.needInvite) {
                this.setData({ state: 'needLogin' });
                wx.navigateTo({ url: '/pages/login/login' });
                return;
            }

            const data = await api.myFamilies();
            if (!data.families || data.families.length === 0) {
                this.setData({ state: 'noFamily', families: [] });
                return;
            }

            const family = this.pickFamily(data.families);
            if (!family.children || family.children.length === 0) {
                this.setData({
                    state: 'noChild',
                    families: data.families,
                    currentFamilyId: family.familyId,
                    currentFamilyName: family.name,
                    currentFamilyCover: family.coverUrl ? api.mediaUrl(family.coverUrl) : '',
                    currentRole: family.role,
                    writable: family.writable,
                    babies: [],
                });
                return;
            }

            const babies = family.children.map((child) => ({
                id: child.id,
                name: child.name,
                initial: initial(child.name),
                ageText: ageText(child.birthday),
            }));

            // 上次看的宝宝若还在这个家庭里就继续看它，否则回到第一个
            const remembered = this.data.babies[this.data.currentBabyIndex];
            let index = 0;
            if (remembered) {
                const found = babies.findIndex((item) => item.id === remembered.id);
                index = found >= 0 ? found : 0;
            }

            this.setData({
                state: 'ready',
                families: data.families,
                currentFamilyId: family.familyId,
                currentFamilyName: family.name,
                currentFamilyCover: family.coverUrl ? api.mediaUrl(family.coverUrl) : '',
                currentRole: family.role,
                writable: family.writable,
                babies,
                currentBabyIndex: index,
                leftColumn: [],
                rightColumn: [],
                emptyTimeline: false,
            });
            this.cursor = { time: null, id: null };
            this.setData({ hasMore: true });
            await this.loadTimeline(true);
            // 不 await：首页首屏不该等这个第二请求，失败了也只是没有红点
            this.loadPendingCount();

            if (!family.writable) {
                wx.showToast({ title: '该家庭已申请删除，仅可查看', icon: 'none' });
            }
        } catch (err) {
            if (err.isAuth) {
                // 重登后仍 401：账号侧有问题（被删/被停用），回登录页
                this.setData({ state: 'needLogin' });
                wx.navigateTo({ url: '/pages/login/login' });
                return;
            }
            this.setData({ state: 'error', errorText: err.message || '加载失败' });
        } finally {
            this.booting = false;
        }
    },

    /** 优先"刚加入的那个"，其次当前家庭，再次第一个可写的，最后第一个（全部冻结时也得能看） */
    pickFamily(families) {
        if (this.preferredFamilyId) {
            const preferred = families.find((item) => item.familyId === this.preferredFamilyId);
            this.preferredFamilyId = null;
            if (preferred) {
                return preferred;
            }
        }
        if (this.data.currentFamilyId) {
            const kept = families.find((item) => item.familyId === this.data.currentFamilyId);
            if (kept && kept.writable) {
                return kept;
            }
        }
        return families.find((item) => item.writable) || families[0];
    },

    /**
     * 拉时间轴。
     * @param {boolean} reset true=首屏/刷新，false=翻页
     */
    async loadTimeline(reset) {
        const { currentFamilyId, babies, currentBabyIndex } = this.data;
        const baby = babies[currentBabyIndex];
        if (!currentFamilyId || !baby) {
            return;
        }
        if (!reset && (!this.data.hasMore || this.data.loadingMore)) {
            return;
        }

        this.setData({ loadingMore: !reset });
        try {
            const items = await api.timeline(currentFamilyId, {
                childId: baby.id,
                limit: PAGE_SIZE,
                cursorTime: reset ? null : this.cursor.time,
                cursorId: reset ? null : this.cursor.id,
            });

            const cards = items.map((item) => {
                // coverUrl 是站内相对路径，拼成绝对地址才能直接放进 <image>
                const cover = item.coverUrl ? api.mediaUrl(item.coverUrl) : '';
                return {
                    id: item.id,
                    title: item.title || '',
                    text: item.textContent || '',
                    day: formatDay(item.postTime),
                    cover,
                    imageCount: item.imageCount || 0,
                    // 审核是异步的：作者能在时间轴里看到自己那条待审记录，
                    // 不标出来他会以为家人都看见了
                    auditing: item.auditStatus === 'auditing',
                    rejected: item.auditStatus === 'reject',
                    height: estimateHeight(item.title || '', item.textContent || '', Boolean(cover)),
                };
            });

            // 游标记最后一条：后端按 (post_time, id) 倒序，游标必须成对带回去
            if (items.length > 0) {
                const last = items[items.length - 1];
                this.cursor = { time: last.postTime, id: last.id };
            }

            const columns = reset
                ? { left: [], right: [] }
                : { left: this.data.leftColumn, right: this.data.rightColumn };
            distribute(cards, columns);

            this.setData({
                leftColumn: columns.left,
                rightColumn: columns.right,
                // 没有 total / hasMore：返回条数 < limit 就是到底
                hasMore: items.length >= PAGE_SIZE,
                emptyTimeline: reset && items.length === 0,
            });
        } catch (err) {
            if (err.isAuth) {
                this.setData({ state: 'needLogin' });
                wx.navigateTo({ url: '/pages/login/login' });
                return;
            }
            wx.showToast({ title: err.message || '加载失败', icon: 'none' });
        } finally {
            this.setData({ loadingMore: false });
        }
    },

    onSwitchBaby(e) {
        const index = Number(e.currentTarget.dataset.index);
        if (index === this.data.currentBabyIndex) {
            return;
        }
        this.setData({
            currentBabyIndex: index,
            leftColumn: [],
            rightColumn: [],
            emptyTimeline: false,
            hasMore: true,
        });
        this.cursor = { time: null, id: null };
        this.loadTimeline(true);
    },

    onSwitchFamily() {
        const { families } = this.data;
        if (families.length < 2) {
            return;
        }
        wx.showActionSheet({
            itemList: families.map((item) => (item.writable ? item.name : `${item.name}（只读）`)),
            success: (res) => {
                const picked = families[res.tapIndex];
                if (picked.familyId === this.data.currentFamilyId) {
                    return;
                }
                const babies = (picked.children || []).map((child) => ({
                    id: child.id,
                    name: child.name,
                    initial: initial(child.name),
                    ageText: ageText(child.birthday),
                }));
                this.setData({
                    currentFamilyId: picked.familyId,
                    currentFamilyName: picked.name,
                    currentFamilyCover: picked.coverUrl ? api.mediaUrl(picked.coverUrl) : '',
                    currentRole: picked.role,
                    writable: picked.writable,
                    babies,
                    currentBabyIndex: 0,
                    leftColumn: [],
                    rightColumn: [],
                    emptyTimeline: false,
                    hasMore: true,
                    state: babies.length === 0 ? 'noChild' : 'ready',
                });
                this.cursor = { time: null, id: null };
                if (babies.length > 0) {
                    this.loadTimeline(true);
                }
            },
        });
    },

    onCreateFamily() {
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
                    await api.createFamily(name);
                    wx.hideLoading();
                    await this.bootstrap();
                } catch (err) {
                    wx.hideLoading();
                    // 3008 配额满：重试永远不会成功，只提示不给重试按钮
                    wx.showModal({ title: '无法创建', content: err.message, showCancel: false });
                }
            },
        });
    },

    onAddChild() {
        wx.navigateTo({ url: `/pages/child-edit/child-edit?familyId=${this.data.currentFamilyId}` });
    },

    /** 当前宝宝的档案页：编辑资料、改家人称谓、删档案都在那一屏 */
    onOpenChildProfile() {
        const baby = this.data.babies[this.data.currentBabyIndex];
        if (!baby) {
            return;
        }
        wx.navigateTo({
            url: `/pages/child-edit/child-edit?familyId=${this.data.currentFamilyId}&childId=${baby.id}`,
        });
    },

    onRetry() {
        this.bootstrap();
    },

    /** 待处理邀请条数。失败静默：首页不该因为这个第二请求挂掉 */
    async loadPendingCount() {
        try {
            const list = await api.pendingInvites();
            this.setData({ pendingCount: (list || []).length });
        } catch (err) {
            this.setData({ pendingCount: 0 });
        }
    },

    onOpenInvites() {
        wx.navigateTo({ url: '/pages/invites/invites' });
    },

    /**
     * 「我的」：用户名、昵称、密码、微信绑定。
     *
     * 不在家庭栏里也能进——没家庭的人更需要它（他得先看到自己的用户名，
     * 家人才知道该邀请谁）。
     */
    onOpenMe() {
        wx.navigateTo({ url: '/pages/me/me' });
    },

    onOpenMembers() {        if (!this.data.currentFamilyId) {
            return;
        }
        wx.navigateTo({
            url: `/pages/members/members?familyId=${this.data.currentFamilyId}`
                + `&familyName=${encodeURIComponent(this.data.currentFamilyName || '')}`,
        });
    },

    /** 回收站入口：只传 familyId，列表范围由服务端按"我写的/我删的"过滤 */
    onOpenRecycle() {
        if (!this.data.currentFamilyId) {
            return;
        }
        wx.navigateTo({ url: `/pages/recycle/recycle?familyId=${this.data.currentFamilyId}` });
    },

    /**
     * 相册入口：带上当前宝宝，这样点进去看到的就是"这个宝宝的相册"。
     * 不带 childId 会变成全家所有宝宝的图混在一起——用户刚选过宝宝，预期不该是那样。
     */
    onOpenAlbum() {
        const { currentFamilyId, babies, currentBabyIndex } = this.data;
        if (!currentFamilyId) {
            return;
        }
        const baby = babies[currentBabyIndex];
        const query = baby
            ? `familyId=${currentFamilyId}&childId=${baby.id}&childName=${encodeURIComponent(baby.name)}`
            : `familyId=${currentFamilyId}`;
        wx.navigateTo({ url: `/pages/album/album?${query}` });
    },

    /**
     * 冷静期横幅上的「去处理」：只有创建者看得到。
     *
     * 家人看到横幅只能干等或退出，能撤销的只有创建者——把入口画给他们，
     * 点进去却看到一堆置灰按钮，比不画更差。
     */
    onOpenFamilySettings() {
        if (!this.data.currentFamilyId) {
            return;
        }
        wx.navigateTo({
            url: `/pages/family-settings/family-settings?familyId=${this.data.currentFamilyId}`
                + `&familyName=${encodeURIComponent(this.data.currentFamilyName || '')}`,
        });
    },

    onCreatePost() {
        if (!this.data.writable) {
            wx.showToast({ title: '该家庭已申请删除，仅可查看', icon: 'none' });
            return;
        }
        const baby = this.data.babies[this.data.currentBabyIndex];
        if (!baby) {
            return;
        }
        wx.navigateTo({
            url: `/pages/post/post?familyId=${this.data.currentFamilyId}&childId=${baby.id}&childName=${baby.name}`,
        });
    },

    onOpenPost(e) {
        const diaryId = Number(e.currentTarget.dataset.id);
        if (!diaryId || !this.data.currentFamilyId) {
            return;
        }
        wx.navigateTo({
            url: `/pages/diary/diary?familyId=${this.data.currentFamilyId}&diaryId=${diaryId}`,
        });
    },
});

/**
 * 卡片高度估算：有封面就加上封面高度，没封面按文字行数推。
 * 只影响瀑布流分列的均匀度，不追求精确——传入的宽度都是一半屏，比例固定即可。
 */
function estimateHeight(title, text, hasCover) {
    const titleLines = Math.min(2, Math.max(1, Math.ceil(title.length / 11)));
    const textLines = Math.min(4, Math.ceil(text.length / 13));
    const coverHeight = hasCover ? 240 : 0;
    return 96 + coverHeight + titleLines * 44 + textLines * 36 + 40;
}

/**
 * 瀑布流分列：每张卡放进当前较矮的一列。
 * 纯文字卡片用高度估算即可，不需要"等图片 onload 再重排"那套。
 */
function distribute(cards, columns) {
    let leftHeight = sumHeight(columns.left);
    let rightHeight = sumHeight(columns.right);

    cards.forEach((card) => {
        if (leftHeight <= rightHeight) {
            columns.left.push(card);
            leftHeight += card.height;
        } else {
            columns.right.push(card);
            rightHeight += card.height;
        }
    });
}

function sumHeight(list) {
    return list.reduce((total, item) => total + (item.height || 0), 0);
}
