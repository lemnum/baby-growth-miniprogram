const api = require('../../utils/api');
const auth = require('../../utils/auth');
const context = require('../../utils/context');
const { ageText, initial } = require('../../utils/format');
const { mapEntries } = require('../../utils/diary');
const { createState, pendingText } = require('../../utils/family');
const { focusStyle } = require('../../utils/image');
const layout = require('../../utils/home-layout');
const notify = require('../../utils/notification');
const privacy = require('../../utils/privacy');
const demo = require('../../utils/demo');

const PAGE_SIZE = 10;
/** 「下次接种」提醒条只在距计划日 7 天内（或已过期）才出现，平时不打扰 */
const NEXT_DOSE_NOTICE_DAYS = 7;

Page({
    data: {
        /** loading | needLogin | loggedOut | error | noFamily | noChild | ready */
        state: 'loading',
        errorText: '',

        families: [],
        currentFamilyId: null,
        currentFamilyName: '',
        /** 封面绝对地址（没有就是空串，模板据此决定要不要铺图） */
        currentFamilyCover: '',
        /** owner|parent|kid：只有创建者能撤销删除/转让，横幅上的「去处理」据此渲染 */
        currentIsOwner: false,
        writable: true,

        babies: [],
        currentBabyIndex: 0,
        currentBabyName: '',
        /** 当前宝宝是否待删除：期间首页只读，发布按钮收起、头像加灰罩 */
        currentBabyPending: false,
        currentBabyAge: '',
        /** 孩子背景 → 家庭封面 → 空串（画默认底图），由服务端两列做回落 */
        currentBabyCover: '',
        /** 按显示焦点拼好的 background style（image 无 object-position，改用 view） */
        currentBabyCoverStyle: '',
        currentBabyAvatarStyle: '',

        /** 宝宝列表弹层 / 家庭列表弹层 */
        babyPickerOpen: false,
        familyPickerOpen: false,
        /** 背景图全屏查看：展开时 hero 上的元素下移淡出 */
        coverViewerOpen: false,

        /**
         * 首页布局：id 与模板名都来自 utils/home-layout.js，WXML 按 layoutTemplate 分发到
         * pages/index/layouts/*.wxml。个人在「我的」里切换，首页 onShow 重读即时生效。
         */
        homeLayout: layout.current(),
        layoutTemplate: layout.templateOf(layout.current()),
        /** 家庭能力位：false 时已赞的人仍可取消，未赞的人点按钮只提示（与详情页同规则） */
        canLike: false,

        /** 单列时间轴：每条日记一行，左侧日期 + 年龄，行底一条细线 */
        entries: [],
        loadingMore: false,
        hasMore: true,
        emptyTimeline: false,

        /** 归档筛选态：跳到某个月/某一天后只显示这一段，触底即停，不跨进相邻月/日 */
        filterMonth: '',
        filterDay: '',
        /** 过滤条上的中文文案，如「2025年3月」「2025年3月8日」 */
        filterLabel: '',

        /** 「找日记」弹层：年 chips → 月网格（条数）→ 该月有记录的日子 */
        archiveOpen: false,
        calendarLoading: false,
        archiveError: false,
        calendarYears: [],
        calendarTotal: 0,
        archiveYear: '',
        archiveMonths: [],
        archiveMonth: '',
        archiveDays: [],

        /** 首页「那年今日」横幅：null 时整条不渲染（没有往年同日记录很常见，不占位） */
        onThisDay: null,

        /** 待处理邀请条数。没有推送，这是唯一能让人想起去看一眼的地方 */
        pendingCount: 0,
        /** 空态里那句"你有一条邀请待处理"，条数由 pendingCount 算，不在模板里拼字符串 */
        pendingText: '',

        /** 当前账号是不是管理员：「无家庭」空态里据此决定要不要给专区入口 */
        isAdmin: false,
        /** 创建家庭入口状态：join / full / create，见 utils/family.js */
        familyCreate: { mode: 'create', label: '创建家庭', hint: '', disabled: false },

        /** 逾期未接种的剂数：>0 时「疫苗接种」入口后带数字 */
        vaccineBadge: 0,
        /** 一行提醒（逾期优先；下次接种仅在 7 天内/已过期时出现）；为空则整条不渲染 */
        vaccineBanner: '',
        /** 「下次接种」那一剂的 id：点提醒条进接种表时要滚到它，空则落在顶部 */
        vaccineNextId: null,

        /** 隐私保护指引更新提示：needAuthorization 为 true 时展示 */
        showPrivacyUpdate: false,
        privacyContractName: '',

        /** 示例模式（只读 demo）：当前是否在示例态 / 服务端是否开启了示例入口 */
        demoMode: false,
        demoEnabled: false,
    },

    /** 游标：只放实例上，不进 data（setData 传输无意义） */
    cursor: { time: null, id: null },
    /** 防止 onShow 与下拉刷新同时进入 */
    booting: false,
    /** 图文卡片里正在请求点赞的记录 id（防连点锁，不需要渲染成界面状态） */
    likingIds: null,
    /** 401 自动重登的额度：一次启动只自愈一次，重登后仍失败就老实回登录页 */
    authRetried: false,
    /** 隐私更新检查一次就够；用户点「暂不同意」后不反复打扰，真要用定位时再由官方弹窗兜底 */
    privacyChecked: false,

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
        // 隐私指引新增收集类型后，老用户的 needAuthorization 会重新变 true。
        this.checkPrivacyUpdate();
        // 布局是本地偏好：从「我的」切完回来先换布局，不用等时间轴重拉
        this.syncLayout();
        // 预热通知开关/模板缓存（5 分钟节流）：首页卡片点赞时据此判断要不要顺便补充次数
        notify.refresh().catch(() => {});
        // 相册空态的「去记录」跨 tab 回来：意图只消费一次，否则每次回首页都会弹发布页。
        // 必须等 bootstrap 落地再唤起——首屏数据还没回来时 babies 是空的，点了也是空动作。
        const intent = context.takeIntent();
        const booting = Promise.resolve(this.bootstrap());
        if (intent === 'publish') {
            booting.then(() => this.onCreatePost());
        }
    },

    /** 个人设置可能在「我的」里改过：与当前渲染不一致时才 setData，避免 onShow 无效渲染 */
    syncLayout() {
        const id = layout.current();
        if (id !== this.data.homeLayout) {
            this.setData({ homeLayout: id, layoutTemplate: layout.templateOf(id) });
        }
    },

    /**
     * 主动告知协议更新：只查一次，弹窗的同意按钮由组件里的
     * `open-type="agreePrivacyAuthorization"` 同步给微信；不注册 onNeedPrivacyAuthorization，
     * 用户暂不同意后直接去选地点，仍由 privacy.ensure() 触发官方弹窗兜底。
     */
    checkPrivacyUpdate() {
        if (this.privacyChecked || typeof wx.getPrivacySetting !== 'function') {
            return;
        }
        this.privacyChecked = true;
        privacy.getSetting()
            .then((res) => {
                if (res && res.needAuthorization) {
                    this.setData({
                        showPrivacyUpdate: true,
                        privacyContractName: res.privacyContractName || '',
                    });
                }
            })
            .catch(() => {
                this.privacyChecked = false;
            });
    },

    onPrivacyContract() {
        privacy.openContract();
    },

    onPrivacyAgree() {
        this.setData({ showPrivacyUpdate: false });
    },

    onPrivacyLater() {
        this.setData({ showPrivacyUpdate: false });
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
    async bootstrap(isRetry) {
        if (this.booting) {
            return;
        }
        this.booting = true;
        this.setData({ state: this.data.state === 'ready' ? 'ready' : 'loading', errorText: '' });

        try {
            const login = await auth.ensureLogin();
            // 新一轮启动（onShow/下拉）把"只重登一次"的额度还回去。
            // **递归重登不算新一轮**：否则重登后仍 401 时额度被再次还回，会无限重登。
            if (!isRetry) {
                this.authRetried = false;
            }
            // needLogin：本人刚点过「退出登录」。**停在空态**，不自动跳登录页——
            // 退出是主动行为，紧接着弹一个登录页会让人以为没退成功。
            if (login.needLogin) {
                this.setData({ state: 'loggedOut', demoMode: false });
                this.applyNavTitle('');
                this.loadDemoFlag();
                return;
            }
            // needInvite：这个微信没账号且注册没开放；needPhone：待激活账号要验手机号。
            // 两者都得去登录页——但登录页看到的是两套不同的表单。
            // 管理员开了示例模式时则直接进只读示例态，不再弹登录页（从登录页按返回也停在这里）。
            if (login.needPhone || login.needInvite) {
                let enabled = demo.isOn();
                if (!enabled) {
                    try {
                        const cfg = await api.entryConfig();
                        enabled = Boolean(cfg && cfg.demoEnabled);
                    } catch (e) {
                        enabled = false;
                    }
                }
                if (!enabled) {
                    this.setData({ state: 'needLogin', demoMode: false });
                    this.applyNavTitle('');
                    wx.navigateTo({ url: '/pages/login/login' });
                    return;
                }
                demo.enter();
            }
            if (demo.isOn()) {
                this.setData({ demoMode: true, demoEnabled: true });
            } else if (this.data.demoMode) {
                this.setData({ demoMode: false });
            }

            const data = await api.myFamilies();
            if (!data.families || data.families.length === 0) {
                // 配额 0 的账号只能被邀请，空态按钮要显示「加入家庭」而不是「创建家庭」。
                // 这里 quotaUsed 恒为 0（后端空列表分支就是这么返回的），只判 limit 即可。
                this.setData({
                    state: 'noFamily',
                    families: [],
                    familyCreate: createState(data.quotaLimit, data.quotaUsed),
                });
                // 没有家庭：标题回落到产品名，否则标题上会挂着上一个（已经不在的）家庭
                this.applyNavTitle('');
                // 上下文可能指着一个已经没了/被移出的家庭，留着会让相册一进来就 404
                context.clear();
                // 管理员的号往往本来就没有家庭，空态里给他一个专区入口，否则这个号
                // 第一次进来只是个"什么都没有的空账号"。只在空态发，不在热路径上加请求。
                this.loadAdminFlag();
                // 被邀请人**通常**就是"还没有家庭"这个状态：不在这里拉一次，空态永远
                // 不知道有邀请待处理，用户也就没有任何地方能点进去接受。
                this.loadPendingCount();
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
                    currentIsOwner: Boolean(family.isOwner),
                    writable: family.writable,
                    babies: [],
                    ...this.babyHeader(-1, [], family.coverUrl ? api.mediaUrl(family.coverUrl) : ''),
                });
                this.applyNavTitle(family.name);
                // 家庭在、宝宝还没建档：上下文只记家庭，宝宝留空
                context.set({
                    familyId: family.familyId,
                    familyName: family.name,
                    childId: null,
                    childName: '',
                });
                // 这个空态也可能有"别家发来的邀请"，同样要能看见
                this.loadPendingCount();
                return;
            }

            const babies = family.children.map((child) => ({
                id: child.id,
                name: child.name,
                initial: initial(child.name),
                // 留着生日：时间轴每行要算"这条记录那天他多大"
                birthday: child.birthday || '',
                ageText: ageText(child.birthday),
                avatar: child.avatarUrl ? api.mediaUrl(child.avatarUrl) : '',
                avatarStyle: focusStyle(
                    child.avatarUrl ? api.mediaUrl(child.avatarUrl) : '',
                    child.avatarFocusX, child.avatarFocusY, child.avatarZoom),
                background: child.backgroundUrl ? api.mediaUrl(child.backgroundUrl) : '',
                avatarFocusX: child.avatarFocusX,
                avatarFocusY: child.avatarFocusY,
                avatarZoom: child.avatarZoom,
                backgroundFocusX: child.backgroundFocusX,
                backgroundFocusY: child.backgroundFocusY,
                backgroundZoom: child.backgroundZoom,
                pendingDelete: !!child.pendingDelete,
            }));

            // 当前宝宝来自共享上下文（首页与相册共用一份），不在这个家庭里就落回第一个。
            // 不用 this.data 里的旧值：从别的家庭切回来时它是上一个家庭的孩子。
            const rememberedId = context.get().childId;
            let index = 0;
            if (rememberedId) {
                const found = babies.findIndex((item) => item.id === rememberedId);
                index = found >= 0 ? found : 0;
            }

            // 同一个家庭/宝宝刷新（如从日记详情返回）时保留归档筛选：
            // 只在筛选月里点开一条日记，回来就掉回全部时间轴，等于把刚找的位置丢了。
            // 切宝宝、切家庭、上下文变化（如被移出后落回第一个）才清掉。
            const prevBaby = this.data.babies[this.data.currentBabyIndex];
            const keepFilter = this.data.state === 'ready'
                && this.data.currentFamilyId === family.familyId
                && !!prevBaby && !!babies[index] && prevBaby.id === babies[index].id;

            this.setData({
                state: 'ready',
                families: data.families,
                currentFamilyId: family.familyId,
                currentFamilyName: family.name,
                currentFamilyCover: family.coverUrl ? api.mediaUrl(family.coverUrl) : '',
                currentIsOwner: Boolean(family.isOwner),
                // 能力集：false 时「＋」置灰而不是消失（他不是没登录，是家人没给这个权限）
                canPost: Boolean(family.capabilities && family.capabilities.canPost),
                canLike: Boolean(family.capabilities && family.capabilities.canLike),
                writable: family.writable,
                babies,
                currentBabyIndex: index,
                ...this.babyHeader(index, babies, family.coverUrl ? api.mediaUrl(family.coverUrl) : ''),
                entries: [],
                emptyTimeline: false,
                filterMonth: keepFilter ? this.data.filterMonth : '',
                filterDay: keepFilter ? this.data.filterDay : '',
                filterLabel: keepFilter ? this.data.filterLabel : '',
                onThisDay: null,
                archiveOpen: false,
            });
            this.applyNavTitle(family.name);
            context.set({
                familyId: family.familyId,
                familyName: family.name,
                childId: babies[index].id,
                childName: babies[index].name,
            });
            this.cursor = { time: null, id: null };
            this.setData({ hasMore: true });
            await this.loadTimeline(true);
            // 不 await：首页首屏不该等这两个第二请求，失败了也只是没有红点 / 没有提醒条
            this.loadPendingCount();
            this.loadVaccineTip();
            this.loadOnThisDay();

            if (!family.writable) {
                wx.showToast({ title: '该家庭已申请删除，仅可查看', icon: 'none' });
            }
        } catch (err) {
            if (err.isAuth) {
                // 重登后仍 401：账号侧有问题（被删/被停用），回登录页。
                // 主动退出后则停在空态，不要把一个已退出的账号再送去登录。
                if (auth.isManualLogout()) {
                    this.setData({ state: 'loggedOut' });
                    return;
                }
                // token 也可能只是刚过期、或刚被换绑作废。先清会话重登一次——
                // 能自愈就别把人送去输密码。**只试一次**：再失败就是账号本身的问题。
                if (!this.authRetried) {
                    this.authRetried = true;
                    try {
                        const retry = await auth.relogin();
                        if (retry && retry.token) {
                            // 先放开守卫，否则递归进来的 bootstrap 会被自己挡回去
                            this.booting = false;
                            return this.bootstrap(true);
                        }
                    } catch (e) {
                        // 重登也失败：落到下面，按"需要登录"处理
                    }
                }
                this.setData({ state: 'needLogin', demoMode: false });
                wx.navigateTo({ url: '/pages/login/login' });
                return;
            }
            this.setData({ state: 'error', errorText: err.message || '加载失败' });
            // 网络失败也可能是"没账号"的情况：有示例入口就露出来，断网也能看示例
            this.loadDemoFlag();
        } finally {
            this.booting = false;
        }
    },

    /** 优先"刚加入的那个"，其次上下文里的（可能在「我的」里切过），再次第一个可写的，最后第一个 */
    pickFamily(families) {
        if (this.preferredFamilyId) {
            const preferred = families.find((item) => item.familyId === this.preferredFamilyId);
            this.preferredFamilyId = null;
            if (preferred) {
                return preferred;
            }
        }
        // 上下文优先于 this.data：用户刚在「我的」里切了家庭，this.data 还是上一次的
        const savedId = context.get().familyId;
        if (savedId) {
            const saved = families.find((item) => item.familyId === savedId);
            if (saved) {
                return saved;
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
     *
     * 有归档筛选（`filterMonth` / `filterDay`）时始终带着它翻页：服务端按本地时区算区间，
     * 翻到该月/该日最后一条就返回不足 `PAGE_SIZE`，`hasMore=false` 即停，不会跨进相邻月/日。
     *
     * @param {boolean} reset true=首屏/刷新/换筛选，false=翻页
     */
    async loadTimeline(reset) {
        const { currentFamilyId, babies, currentBabyIndex, filterMonth, filterDay } = this.data;
        const baby = babies[currentBabyIndex];
        if (!currentFamilyId || !baby) {
            return;
        }
        if (!reset && (!this.data.hasMore || this.data.loadingMore)) {
            return;
        }

        // 重置型请求自增序号：快速连点不同月份时，慢到的旧响应不能盖掉新筛选的结果
        const seq = reset ? (this.timelineSeq = (this.timelineSeq || 0) + 1) : this.timelineSeq;
        this.setData({ loadingMore: !reset });
        try {
            const items = await api.timeline(currentFamilyId, {
                childId: baby.id,
                limit: PAGE_SIZE,
                month: filterMonth || undefined,
                day: filterDay || undefined,
                cursorTime: reset ? null : this.cursor.time,
                cursorId: reset ? null : this.cursor.id,
            });
            if (seq !== this.timelineSeq) {
                return;
            }

            const rows = mapEntries(items, baby.birthday);

            // 游标记最后一条：后端按 (post_time, id) 倒序，游标必须成对带回去
            if (items.length > 0) {
                const last = items[items.length - 1];
                this.cursor = { time: last.postTime, id: last.id };
            }

            this.setData({
                // 单列：重置就换掉整条，翻页就往后接。不重排、不估算高度
                entries: reset ? rows : this.data.entries.concat(rows),
                // 没有 total / hasMore：返回条数 < limit 就是到底
                hasMore: items.length >= PAGE_SIZE,
                emptyTimeline: reset && items.length === 0,
            });
        } catch (err) {
            if (seq !== this.timelineSeq) {
                return;
            }
            if (err.isAuth) {
                this.setData({ state: 'needLogin' });
                wx.navigateTo({ url: '/pages/login/login' });
                return;
            }
            wx.showToast({ title: err.message || '加载失败', icon: 'none' });
        } finally {
            if (seq === this.timelineSeq) {
                this.setData({ loadingMore: false });
            }
        }
    },

    /**
     * 顶部展示信息的单一来源：孩子背景 → 家庭封面 → 空串。
     * 切换宝宝、切换家庭、更新档案三条路径都走它，避免某一处漏改让顶部显示上一个孩子。
     */
    babyHeader(index, babies, familyCover) {
        const baby = babies && babies[index];
        return {
            // 只改展示名：context 里存的仍是原名，发布页不会把"（删除中）"带进标题
            currentBabyName: baby ? baby.name + (baby.pendingDelete ? '（删除中）' : '') : '',
            currentBabyPending: !!(baby && baby.pendingDelete),
            currentBabyAge: baby ? baby.ageText : '',
            currentBabyCover: baby
                ? (baby.background || familyCover || '')
                : (familyCover || ''),
            // 显示焦点 + 缩放：头像用头像自己的，背景用背景的（回落到家庭封面时焦点恒为 0.5、倍率 1）
            currentBabyAvatarStyle: baby
                ? focusStyle(baby.avatar, baby.avatarFocusX, baby.avatarFocusY, baby.avatarZoom)
                : '',
            currentBabyCoverStyle: focusStyle(
                baby ? (baby.background || familyCover || '') : (familyCover || ''),
                baby ? baby.backgroundFocusX : 0.5,
                baby ? baby.backgroundFocusY : 0.5,
                baby ? baby.backgroundZoom : 1
            ),
        };
    },

    onSwitchBaby(e) {
        const index = Number(e.currentTarget.dataset.index);
        this.switchBabyTo(index);
    },

    /** 宝宝列表弹层里点某一行：先关弹层，再走和横向切换同一条路径 */
    onPickBaby(e) {
        this.setData({ babyPickerOpen: false });
        this.switchBabyTo(Number(e.currentTarget.dataset.index));
    },

    switchBabyTo(index) {
        if (!Number.isFinite(index) || index === this.data.currentBabyIndex) {
            return;
        }
        const familyCover = this.data.currentFamilyCover;
        this.setData({
            currentBabyIndex: index,
            ...this.babyHeader(index, this.data.babies, familyCover),
            entries: [],
            emptyTimeline: false,
            hasMore: true,
            // 筛选态是按"这个宝宝的这一月"看的，换宝宝必须清掉——否则会停在上一个孩子的月份里
            filterMonth: '',
            filterDay: '',
            filterLabel: '',
            onThisDay: null,
            archiveOpen: false,
        });
        // 相册读的是同一份上下文，这里不写就等于没切（切了首页，相册还是上一个宝宝）
        const baby = this.data.babies[index];
        if (baby) {
            context.set({
                familyId: this.data.currentFamilyId,
                familyName: this.data.currentFamilyName,
                childId: baby.id,
                childName: baby.name,
            });
        }
        this.cursor = { time: null, id: null };
        this.loadTimeline(true);
        // 疫苗提醒跟着宝宝走：换了宝宝还留着上一个的下次接种日期，是最容易被当成 bug 的那种错
        this.loadVaccineTip();
        // 那年今日也是按宝宝算的：换人后要重拉，不然横幅会拿上一个孩子去年的记录
        this.loadOnThisDay();
    },

    /** 弹层内容区阻止冒泡：catchtap 必须指向具名方法，空串挡不住点击 */
    noop() {},

    /**
     * 导航栏标题 = "我在哪个家"。
     *
     * <p>家庭名原先画在 hero 右下角的胶囊里，和"切换家庭"挤在一起；它本来就是这一屏的上下文，
     * 放在标题上更省位置，也不会被长家庭名占掉半行。
     * 没有当前家庭（未登录、还没加入、家庭正在加载）时回落到产品名——标题不留空，
     * 否则那几个空态页看起来像"页面没加载完"。
     *
     * <p>切换家庭的入口没有消失：在「切换宝宝」弹层底部（每一屏有宝宝时都点得到），
     * 以及无宝宝空态里多画的那条「切换家庭」。
     */
    applyNavTitle(familyName) {
        wx.setNavigationBarTitle({ title: familyName || '宝宝成长日记' });
    },

    /**
     * 点头像放大查看：只有真设了头像才有图可看，没设（显示首字）时静默不动作。
     * 头像只有一档原图，没有像日记图那样分 preview/origin，直接 previewImage 即可。
     */
    onPreviewAvatar() {
        const baby = this.data.babies[this.data.currentBabyIndex];
        if (!baby || !baby.avatar) {
            return;
        }
        wx.previewImage({ urls: [baby.avatar], current: baby.avatar });
    },

    /**
     * 点 hero 背景：朋友圈式展开看整张背景图（页面内的全屏查看层，hero 元素同步下移淡出）。
     * 背景可能是孩子的图、家庭封面，或空（画默认底图）；空的没图可看，静默返回。
     * 这里不用 wx.previewImage：那是一个独立相机层，做不了"元素下移"的过渡，也不够朋友圈。
     */
    onExpandCover() {
        const cover = this.data.currentBabyCover;
        if (!cover) {
            return;
        }
        this.setData({ coverViewerOpen: true });
    },

    /** 收起全屏背景：点图或下拉都走这一条 */
    onCloseCoverViewer() {
        this.setData({ coverViewerOpen: false });
    },

    /** 下拉手势起点：只记 Y，避免多点时取错手指 */
    onCoverTouchStart(e) {
        const touch = e.touches && e.touches[0];
        this.coverTouchStartY = touch ? touch.clientY : 0;
    },

    /** 下拉超过 80px 才收起，轻点不误触；上移不动（朋友圈只认下拉） */
    onCoverTouchEnd(e) {
        const touch = e.changedTouches && e.changedTouches[0];
        const startY = this.coverTouchStartY || 0;
        this.coverTouchStartY = 0;
        if (touch && touch.clientY - startY > 80) {
            this.setData({ coverViewerOpen: false });
        }
    },

    // ------------------------------------------------------------------ 卡片点赞（图文卡片布局）

    /**
     * 卡片右下角的点赞按钮：本地先行、失败回滚，权威计数用接口返回值覆盖。
     *
     * <p>与详情页同一套规则：开关只约束"再点赞"，已经赞过的人永远能取消；
     * 防连点锁放实例上（Set），不进 data——界面不需要画"请求中"。
     * 点赞后把 {@code myRelation} 本地补进点赞人身份，不用等整页刷新才看到"爸爸"。
     */
    async onToggleLike(e) {
        if (demo.isOn()) {
            wx.showToast({ title: demo.MESSAGE, icon: 'none' });
            return;
        }
        const id = Number(e.currentTarget.dataset.id);
        const familyId = this.data.currentFamilyId;
        const index = this.data.entries.findIndex((item) => item.id === id);
        if (!familyId || index < 0) {
            return;
        }
        if (!this.likingIds) {
            this.likingIds = new Set();
        }
        if (this.likingIds.has(id)) {
            return;
        }
        const prev = this.data.entries[index];
        if (!prev.liked && this.data.canLike === false) {
            wx.showToast({ title: '点赞已被家庭创建者关闭', icon: 'none' });
            return;
        }

        const next = !prev.liked;
        if (next) {
            // 点赞是用户点击：若推送开关已开，顺手请求订阅授权补充次数（失败静默，不影响点赞）
            notify.accrueFromAction();
        }
        const prevLikers = (prev.likers || []).slice();
        const likers = prevLikers.slice();
        if (next) {
            if (prev.myRelation && !likers.includes(prev.myRelation)) {
                likers.push(prev.myRelation);
            }
        } else if (prev.myRelation) {
            const pos = likers.lastIndexOf(prev.myRelation);
            if (pos >= 0) {
                likers.splice(pos, 1);
            }
        }
        this.setData({
            [`entries[${index}].liked`]: next,
            [`entries[${index}].likeCount`]: Math.max(0, prev.likeCount + (next ? 1 : -1)),
            [`entries[${index}].likers`]: likers,
            [`entries[${index}].likerText`]: likers.length ? `${likers.join('、')} 赞过` : '',
        });

        this.likingIds.add(id);
        try {
            const state = next
                ? await api.likeDiary(familyId, id)
                : await api.unlikeDiary(familyId, id);
            // 响应回来时时间轴可能已重置/换宝宝：按 id 重新定位，别按旧下标写
            const currentIndex = this.data.entries.findIndex((item) => item.id === id);
            if (currentIndex >= 0) {
                this.setData({
                    [`entries[${currentIndex}].liked`]: Boolean(state.liked),
                    [`entries[${currentIndex}].likeCount`]: state.likeCount || 0,
                });
            }
        } catch (err) {
            const currentIndex = this.data.entries.findIndex((item) => item.id === id);
            if (currentIndex >= 0) {
                this.setData({
                    [`entries[${currentIndex}].liked`]: prev.liked,
                    [`entries[${currentIndex}].likeCount`]: prev.likeCount,
                    [`entries[${currentIndex}].likers`]: prevLikers,
                    [`entries[${currentIndex}].likerText`]: prev.likerText || '',
                });
            }
            if (err.isAuth) {
                wx.showToast({ title: err.message || '登录已过期，请重新进入', icon: 'none' });
                return;
            }
            wx.showToast({ title: err.message || '操作失败，请重试', icon: 'none' });
        } finally {
            this.likingIds.delete(id);
        }
    },

    onOpenBabyPicker() {
        if (!this.data.babies.length) {
            return;
        }
        this.setData({ babyPickerOpen: true });
    },

    onCloseBabyPicker() {
        this.setData({ babyPickerOpen: false });
    },

    onOpenFamilyPicker() {
        this.setData({ babyPickerOpen: false, familyPickerOpen: true });
    },

    onCloseFamilyPicker() {
        this.setData({ familyPickerOpen: false });
    },

    /** 家庭弹窗里点某一行：先关弹层，再复用原来的切换逻辑体 */
    onPickFamily(e) {
        const index = Number(e.currentTarget.dataset.index);
        this.setData({ familyPickerOpen: false });
        this.applyFamily(index);
    },

    onSwitchFamily() {
        this.setData({ babyPickerOpen: false, familyPickerOpen: true });
    },

    applyFamily(index) {
        const picked = this.data.families[index];
        if (!picked || picked.familyId === this.data.currentFamilyId) {
            return;
        }
        const familyCover = picked.coverUrl ? api.mediaUrl(picked.coverUrl) : '';
        const babies = (picked.children || []).map((child) => ({
            id: child.id,
            name: child.name,
            initial: initial(child.name),
            birthday: child.birthday || '',
            ageText: ageText(child.birthday),
            avatar: child.avatarUrl ? api.mediaUrl(child.avatarUrl) : '',
            background: child.backgroundUrl ? api.mediaUrl(child.backgroundUrl) : '',
            pendingDelete: !!child.pendingDelete,
        }));
        this.setData({
            currentFamilyId: picked.familyId,
            currentFamilyName: picked.name,
            currentFamilyCover: familyCover,
            currentIsOwner: Boolean(picked.isOwner),
            writable: picked.writable,
            babies,
            currentBabyIndex: 0,
            ...this.babyHeader(0, babies, familyCover),
            entries: [],
            emptyTimeline: false,
            hasMore: true,
            // 切家庭同样清掉归档筛选与那年今日：它们都是上一个家庭/宝宝的上下文
            filterMonth: '',
            filterDay: '',
            filterLabel: '',
            onThisDay: null,
            archiveOpen: false,
            state: babies.length === 0 ? 'noChild' : 'ready',
        });
        this.applyNavTitle(picked.name);
        context.set({
            familyId: picked.familyId,
            familyName: picked.name,
            childId: babies.length > 0 ? babies[0].id : null,
            childName: babies.length > 0 ? babies[0].name : '',
        });
        this.cursor = { time: null, id: null };
        if (babies.length > 0) {
            this.loadTimeline(true);
            this.loadOnThisDay();
        }
    },

    /**
     * 创建入口的统一分发：配额 0 走「加入家庭」说明，配额满走「先解散」提示，
     * 都走不通才弹原来的创建输入框。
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

    /** 宝宝档案先进列表：拖动排序、点某一行才到那一屏详情 */
    onOpenChildProfile() {
        wx.navigateTo({ url: `/pages/child-list/child-list?familyId=${this.data.currentFamilyId}` });
    },

    // ------------------------------------------------------------------ 找日记（归档 / 搜索 / 那年今日）

    /** 右下角「找日记」：打开弹层并拉归档日历（只在打开时拉，不拖首屏） */
    onOpenArchive() {
        const baby = this.data.babies[this.data.currentBabyIndex];
        if (!baby || !this.data.currentFamilyId) {
            return;
        }
        this.setData({ archiveOpen: true, archiveError: false });
        this.loadCalendar();
    },

    onCloseArchive() {
        this.setData({ archiveOpen: false });
    },

    /**
     * 拉归档日历（有记录的本地日 + 准确条数）。
     *
     * 条数直接用服务端给的 count：数已加载的条目一定偏小（同相册月份索引的原则）。
     * 拉到旧宝宝的结果直接丢掉——弹层开着时切换宝宝，旧响应后到会盖掉新列表。
     */
    async loadCalendar() {
        const baby = this.data.babies[this.data.currentBabyIndex];
        const familyId = this.data.currentFamilyId;
        if (!baby || !familyId || this.data.calendarLoading) {
            return;
        }
        this.setData({ calendarLoading: true, archiveError: false });
        try {
            const list = await api.diaryCalendar(familyId, baby.id);
            const current = this.data.babies[this.data.currentBabyIndex];
            if (familyId !== this.data.currentFamilyId || !current || current.id !== baby.id) {
                return;
            }
            this.buildArchiveCalendar(list || []);
        } catch (err) {
            this.setData({ archiveError: true });
        } finally {
            this.setData({ calendarLoading: false });
        }
    },

    /** 把按日倒序的 `[{date, count}]` 折叠成 年 → 月 → 日 三级，并保留当前选中项 */
    buildArchiveCalendar(list) {
        const years = [];
        const byYear = {};
        let total = 0;
        list.forEach((item) => {
            const date = item.date || '';
            if (!date) {
                return;
            }
            const year = date.slice(0, 4);
            const month = date.slice(0, 7);
            const count = item.count || 0;
            total += count;
            let bucket = byYear[year];
            if (!bucket) {
                bucket = { year, months: [] };
                byYear[year] = bucket;
                years.push(bucket);
            }
            let monthItem = bucket.months.find((one) => one.month === month);
            if (!monthItem) {
                monthItem = {
                    month,
                    label: `${Number(month.slice(5, 7))}月`,
                    count: 0,
                    days: [],
                };
                bucket.months.push(monthItem);
            }
            monthItem.count += count;
            monthItem.days.push({
                date,
                label: `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`,
                count,
            });
        });

        // 默认停在最近一年；之前选过的年份还在就保留，重开弹层不跳回顶部
        let year = this.data.archiveYear;
        if (!byYear[year]) {
            year = years.length ? years[0].year : '';
        }
        const months = byYear[year] ? byYear[year].months : [];
        const keptMonth = months.find((one) => one.month === this.data.archiveMonth);
        this.setData({
            calendarYears: years,
            calendarTotal: total,
            archiveYear: year,
            archiveMonths: months,
            archiveMonth: keptMonth ? keptMonth.month : '',
            archiveDays: keptMonth ? keptMonth.days : [],
        });
    },

    onPickArchiveYear(e) {
        const year = e.currentTarget.dataset.year || '';
        const bucket = this.data.calendarYears.find((one) => one.year === year);
        this.setData({
            archiveYear: year,
            archiveMonths: bucket ? bucket.months : [],
            archiveMonth: '',
            archiveDays: [],
        });
    },

    /** 点月份 = 选中它并展开"有记录的日子"；点月内某天 / 底下「看整月」才真正跳转 */
    onPickArchiveMonth(e) {
        const month = e.currentTarget.dataset.month || '';
        const picked = this.data.archiveMonths.find((one) => one.month === month);
        if (!picked) {
            return;
        }
        this.setData({ archiveMonth: month, archiveDays: picked.days || [] });
    },

    onPickArchiveDay(e) {
        const date = e.currentTarget.dataset.date || '';
        if (!date) {
            return;
        }
        this.applyArchiveFilter(date.slice(0, 7), date);
    },

    onPickArchiveMonthWhole() {
        if (!this.data.archiveMonth) {
            return;
        }
        this.applyArchiveFilter(this.data.archiveMonth, '');
    },

    /** 应用归档筛选：清空当前列表与游标，按本地月/日重拉（边界由服务端算） */
    applyArchiveFilter(month, day) {
        if (!month) {
            return;
        }
        let label = `${month.slice(0, 4)}年${Number(month.slice(5, 7))}月`;
        if (day) {
            label += `${Number(day.slice(8, 10))}日`;
        }
        this.setData({
            archiveOpen: false,
            filterMonth: month,
            filterDay: day || '',
            filterLabel: label,
            entries: [],
            emptyTimeline: false,
            hasMore: true,
        });
        this.cursor = { time: null, id: null };
        this.loadTimeline(true);
    },

    /** 过滤条上的「看全部」：清掉筛选，回到完整时间轴 */
    onClearFilter() {
        if (!this.data.filterMonth && !this.data.filterDay) {
            return;
        }
        this.clearFilterAndReload();
    },

    /** 弹层底部「回到最新」：清筛选 + 回顶部（停在 2024 年时这是唯一的出口） */
    onBackToLatest() {
        this.setData({ archiveOpen: false });
        this.clearFilterAndReload();
        wx.pageScrollTo({ scrollTop: 0, duration: 0 });
    },

    clearFilterAndReload() {
        this.setData({
            filterMonth: '',
            filterDay: '',
            filterLabel: '',
            entries: [],
            emptyTimeline: false,
            hasMore: true,
        });
        this.cursor = { time: null, id: null };
        this.loadTimeline(true);
    },

    /** 弹层里的搜索入口：独立搜索页（键盘/分页/返回都在那一页处理，不塞进底部弹层） */
    onOpenSearch() {
        const baby = this.data.babies[this.data.currentBabyIndex];
        if (!baby || !this.data.currentFamilyId) {
            return;
        }
        this.setData({ archiveOpen: false });
        wx.navigateTo({
            url: `/pages/diary-search/diary-search?familyId=${this.data.currentFamilyId}`
                + `&childId=${baby.id}&birthday=${encodeURIComponent(baby.birthday || '')}`,
        });
    },

    /** 那年今日横幅 → 当日列表页 */
    onOpenOnThisDay() {
        const baby = this.data.babies[this.data.currentBabyIndex];
        if (!baby || !this.data.onThisDay) {
            return;
        }
        wx.navigateTo({
            url: `/pages/on-this-day/on-this-day?familyId=${this.data.currentFamilyId}`
                + `&childId=${baby.id}&birthday=${encodeURIComponent(baby.birthday || '')}`,
        });
    },

    /**
     * 拉「历史上的今天」：空数组 / 失败都清成 null（整条横幅不渲染，首页不当错误态）。
     * 请求回来时若已切了宝宝/家庭，结果作废——按新上下文重新拉的那次为准。
     */
    async loadOnThisDay() {
        const baby = this.data.babies[this.data.currentBabyIndex];
        const familyId = this.data.currentFamilyId;
        if (!baby || !familyId) {
            this.setData({ onThisDay: null });
            return;
        }
        try {
            const items = await api.onThisDay(familyId, baby.id);
            const current = this.data.babies[this.data.currentBabyIndex];
            if (familyId !== this.data.currentFamilyId || !current || current.id !== baby.id) {
                return;
            }
            if (!items || !items.length) {
                this.setData({ onThisDay: null });
                return;
            }
            const rows = mapEntries(items, baby.birthday);
            const years = Array.from(new Set(items.map((it) => new Date(it.postTime).getFullYear())));
            const currentYear = new Date().getFullYear();
            let label = '往年的今天';
            if (years.length === 1) {
                const diff = currentYear - years[0];
                label = diff === 1 ? '去年的今天' : `${diff} 年前的今天`;
            }
            const first = rows[0];
            const rawSub = first.title || first.text || '';
            const subtitle = rawSub.length > 16 ? `${rawSub.slice(0, 16)}…` : rawSub;
            this.setData({
                onThisDay: {
                    label,
                    count: rows.length,
                    subtitle,
                    covers: rows.filter((row) => row.cover).slice(0, 2).map((row) => row.cover),
                },
            });
        } catch (err) {
            this.setData({ onThisDay: null });
        }
    },

    onRetry() {
        this.bootstrap();
    },

    /** 待处理邀请条数。失败静默：首页不该因为这个第二请求挂掉 */
    async loadPendingCount() {
        try {
            const list = await api.pendingInvites();
            const pendingCount = (list || []).length;
            this.setData({ pendingCount, pendingText: pendingText(pendingCount) });
        } catch (err) {
            this.setData({ pendingCount: 0, pendingText: '' });
        }
    },

    /**
     * 疫苗提醒：逾期数 + 一行"下次该打什么"。
     *
     * 用 `/summary` 轻接口，不拉整张接种表——首页只需要两个数字和一句文案，
     * 为它把 20–80 行搬下来不值得。失败静默：没有提醒条，入口照旧能点。
     *
     * 文案优先级照设计稿：逾期 > 下次接种。**`skipped` 既不进逾期也不算"下次"**，
     * 但算"已处理"，否则把剩余几针全标了不接种的宝宝，首页会永远写"还有 3 剂未安排"。
     *
     * 「下次接种」只在计划日进入 7 天内（`daysUntil <= 7`）或已过期时才显示——
     * 下个月才打的那一针天天挂在首页只会变成噪音。`daysUntil` 由服务端按同一个
     * "今天"算好（负数＝已过期），前端不自己比日期，免得和逾期判断差一天。
     */
    async loadVaccineTip() {
        const baby = this.data.babies[this.data.currentBabyIndex];
        if (!baby || !this.data.currentFamilyId) {
            this.setData({ vaccineBadge: 0, vaccineBanner: '', vaccineNextId: null });
            return;
        }
        try {
            const summary = await api.vaccinationSummary(this.data.currentFamilyId, baby.id);
            const overdue = (summary && summary.overdue) || 0;
            const next = summary && summary.next;
            let banner = '';
            if (overdue > 0) {
                banner = `有 ${overdue} 剂疫苗逾期未接种，尽快补种`;
            } else if (next && typeof next.daysUntil === 'number' && next.daysUntil <= NEXT_DOSE_NOTICE_DAYS) {
                banner = `下次接种：${next.title} ${next.doseLabel} · ${shortDate(next.plannedOn)}`;
            }
            // 逾期时也带上 next.itemId：服务端在"全表逾期"时会把 next 退回最早那一剂，
            // 点进去正好落在该补的那一针上
            this.setData({
                vaccineBadge: overdue,
                vaccineBanner: banner,
                vaccineNextId: banner && next ? next.itemId : null,
            });
        } catch (err) {
            this.setData({ vaccineBadge: 0, vaccineBanner: '', vaccineNextId: null });
        }
    },

    /**
     * 无家庭空态里补一个管理员入口。
     *
     * 只在这个状态发，不放进 `bootstrap` 的主路径：正常用户每次 onShow 都多打一次
     * `/me` 只为画一个自己永远看不到的入口，不划算。
     */
    async loadAdminFlag() {
        try {
            const me = await api.me();
            this.setData({ isAdmin: Boolean(me && me.isAdmin) });
        } catch (err) {
            this.setData({ isAdmin: false });
        }
    },

    /**
     * 示例模式开关（公开接口）。只在"需要给入口"的分支调：无账号已由 bootstrap 判过一次，
     * 错误/主动退出态才靠它决定要不要露「先看示例」的出口，免得多打一次无关请求。
     */
    async loadDemoFlag() {
        if (this.data.demoEnabled) {
            return;
        }
        try {
            const cfg = await api.entryConfig();
            this.setData({ demoEnabled: Boolean(cfg && cfg.demoEnabled) });
        } catch (err) {
            // 拿不到就按关闭处理：不影响重试/去登录
        }
    },

    /** 从错误/退出态点「先看示例」：进示例态后重走 bootstrap（只读本地 fixture，不依赖网络） */
    onOpenDemo() {
        demo.enter();
        context.clear();
        this.bootstrap();
    },

    /** 示例态里的写操作统一弹这个提示：说清当前只读，并给「去登录」的出口 */
    promptDemoLogin(content) {
        wx.showModal({
            title: '示例模式',
            content: `${content}。示例内容均为虚构，登录后即可记录自家宝宝的真实成长`,
            confirmText: '去登录',
            cancelText: '继续看看',
            success: (res) => {
                if (res.confirm) {
                    this.onOpenLogin();
                }
            },
        });
    },

    onOpenInvites() {
        wx.navigateTo({ url: '/pages/invites/invites' });
    },

    onOpenLogin() {
        wx.navigateTo({ url: '/pages/login/login' });
    },

    /** 管理员专区：只在空态里出现，入口条件由 me.isAdmin 决定 */
    onOpenAdmin() {
        wx.navigateTo({ url: '/pages/admin/admin' });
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

    /** 生长记录：从宝宝栏进，不占 tab（tab 只有三个，多一个会挤掉相册） */
    onOpenGrowth() {
        const baby = this.data.babies[this.data.currentBabyIndex];
        if (!baby) {
            return;
        }
        wx.navigateTo({
            url: `/pages/growth/growth?familyId=${this.data.currentFamilyId}&childId=${baby.id}`,
        });
    },

    /**
     * 疫苗接种：同一条宝宝栏里的第二个入口。
     *
     * 待删除的宝宝也能进——里面只读，接种史还要给家长核对；真要写会被服务端挡。
     *
     * **不带 focusId**：这条入口是"我要去翻接种表"，不是"我要看下一针"。
     * 带上去就会一进页面自己往下滚，用户想从头看还得手动拉回来。
     * 要定位到下一针，走下面那条提醒条（{@link onOpenVaccineNext}）。
     */
    onOpenVaccine() {
        const baby = this.data.babies[this.data.currentBabyIndex];
        if (!baby) {
            return;
        }
        wx.navigateTo({
            url: `/pages/vaccine/vaccine?familyId=${this.data.currentFamilyId}&childId=${baby.id}`,
        });
    },

    /**
     * 首页那条"下次接种：… 8月12日 ›"：点了才滚到那一剂。
     *
     * 只有这里带 `focusId`，因为这条提醒条说的就是"这一针"。没有下一针
     * （逾期或全部完成）时 `vaccineNextId` 为空，落在顶部——逾期时列表首屏就是待补的。
     */
    onOpenVaccineNext() {
        const baby = this.data.babies[this.data.currentBabyIndex];
        if (!baby) {
            return;
        }
        const focus = this.data.vaccineNextId ? `&focusId=${this.data.vaccineNextId}` : '';
        wx.navigateTo({
            url: `/pages/vaccine/vaccine?familyId=${this.data.currentFamilyId}&childId=${baby.id}${focus}`,
        });
    },

    onCreatePost() {
        if (demo.isOn()) {
            this.promptDemoLogin('发布日记需要登录真实账号');
            return;
        }
        if (!this.data.writable) {
            wx.showToast({ title: '该家庭已申请删除，仅可查看', icon: 'none' });
            return;
        }
        // 能力集由服务端算好：亲友/小孩没有 diary.post 时按钮是灰的，点了要说清该找谁
        if (this.data.canPost === false) {
            wx.showToast({ title: '你没有发布权限，请联系家庭创建者', icon: 'none' });
            return;
        }
        const baby = this.data.babies[this.data.currentBabyIndex];
        if (!baby) {
            return;
        }
        if (baby.pendingDelete) {
            wx.showToast({ title: '这个宝宝正在删除中，期间只能查看', icon: 'none' });
            return;
        }
        wx.navigateTo({
            url: `/pages/post/post?familyId=${this.data.currentFamilyId}&childId=${baby.id}&childName=${baby.name}`,
        });
    },

    async onOpenPost(e) {
        const diaryId = Number(e.currentTarget.dataset.id);
        if (!diaryId || !this.data.currentFamilyId || this._openingDetail) {
            return;
        }
        // 防重入：await 订阅弹窗期间页面还在用户眼前，再点一次会立刻走到 navigateTo
        // （authorizing 为真时 accrueFromAction 直接 resolve），第一下 await 结束后
        // 又跳一次，详情页就叠了两层。
        this._openingDetail = true;
        // 查看日记也是用户点击：若推送开关已开，顺手请求订阅授权补充次数。
        // 先等弹窗处理完再跳转，避免弹窗还开着页面就切走了
        try {
            await notify.accrueFromAction();
        } finally {
            this._openingDetail = false;
        }
        // 授权过程中用户可能已返回/切走：本页不在栈顶就别再补跳
        const pages = getCurrentPages();
        if (!pages.length || pages[pages.length - 1] !== this) {
            return;
        }
        // 带上当前宝宝：详情页按这个宝宝算称谓与生日（多宝宝共享的日记尤其需要）
        const baby = this.data.babies[this.data.currentBabyIndex];
        const childSuffix = baby ? `&childId=${baby.id}` : '';
        wx.navigateTo({
            url: `/pages/diary/diary?familyId=${this.data.currentFamilyId}&diaryId=${diaryId}${childSuffix}`,
        });
    },
});

/**
 * 'YYYY-MM-DD' → '1月30日'。
 *
 * 首页一行只有一句位置，写完整年月是本末倒置——接种计划都在一年内，跨年那一针
 * 也能从"已过期/还剩 N 天"读出来。**不在这里做逾期判断**：那是服务端的 `overdue`。
 */
function shortDate(date) {
    if (!date || typeof date !== 'string') {
        return '';
    }
    const parts = date.split('-');
    if (parts.length !== 3) {
        return date;
    }
    return `${Number(parts[1])}月${Number(parts[2])}日`;
}
