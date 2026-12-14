const api = require('../../utils/api');
const auth = require('../../utils/auth');
const context = require('../../utils/context');
const { ageText, ageAt, dayParts, initial } = require('../../utils/format');
const { createState, pendingText } = require('../../utils/family');
const image = require('../../utils/image');
const { focusStyle } = image;

const PAGE_SIZE = 10;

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

        /** 单列时间轴：每条日记一行，左侧日期 + 年龄，行底一条细线 */
        entries: [],
        loadingMore: false,
        hasMore: true,
        emptyTimeline: false,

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
        /** 一行提醒（逾期优先，其次下次接种）；为空则整条不渲染 */
        vaccineBanner: '',
        /** 「下次接种」那一剂的 id：点提醒条进接种表时要滚到它，空则落在顶部 */
        vaccineNextId: null,
    },

    /** 游标：只放实例上，不进 data（setData 传输无意义） */
    cursor: { time: null, id: null },
    /** 防止 onShow 与下拉刷新同时进入 */
    booting: false,
    /** 401 自动重登的额度：一次启动只自愈一次，重登后仍失败就老实回登录页 */
    authRetried: false,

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
        // 相册空态的「去记录」跨 tab 回来：意图只消费一次，否则每次回首页都会弹发布页。
        // 必须等 bootstrap 落地再唤起——首屏数据还没回来时 babies 是空的，点了也是空动作。
        const intent = context.takeIntent();
        const booting = Promise.resolve(this.bootstrap());
        if (intent === 'publish') {
            booting.then(() => this.onCreatePost());
        }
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
                this.setData({ state: 'loggedOut' });
                this.applyNavTitle('');
                return;
            }
            // needInvite：这个微信没账号且注册没开放；needPhone：待激活账号要验手机号。
            // 两者都得去登录页——但登录页看到的是两套不同的表单。
            if (login.needPhone || login.needInvite) {
                this.setData({ state: 'needLogin' });
                this.applyNavTitle('');
                wx.navigateTo({ url: '/pages/login/login' });
                return;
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

            this.setData({
                state: 'ready',
                families: data.families,
                currentFamilyId: family.familyId,
                currentFamilyName: family.name,
                currentFamilyCover: family.coverUrl ? api.mediaUrl(family.coverUrl) : '',
                currentIsOwner: Boolean(family.isOwner),
                // 能力集：false 时「＋」置灰而不是消失（他不是没登录，是家人没给这个权限）
                canPost: Boolean(family.capabilities && family.capabilities.canPost),
                writable: family.writable,
                babies,
                currentBabyIndex: index,
                ...this.babyHeader(index, babies, family.coverUrl ? api.mediaUrl(family.coverUrl) : ''),
                entries: [],
                emptyTimeline: false,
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
                this.setData({ state: 'needLogin' });
                wx.navigateTo({ url: '/pages/login/login' });
                return;
            }
            this.setData({ state: 'error', errorText: err.message || '加载失败' });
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

            const rows = items.map((item) => {
                // coverUrl 是站内相对路径，拼成绝对地址才能直接放进 <image>
                const cover = item.coverUrl ? api.mediaUrl(item.coverUrl) : '';
                // 人工审核压在机器结论之上（与详情页 apply() 同一口径）：人工通过后，
                // 机器那句 reject 不改写，列表不能只按 auditStatus 画角标，否则会出现
                // "内容已经能看了，卡片还写着未通过"。人工拒绝则直接显示未通过。
                const manualPassed = item.manualAuditStatus === 'pass';
                const manualRejected = item.manualAuditStatus === 'reject';
                // 日期拆两段给左栏排版（年份单独一行），年龄按"这条记录那天"算
                const when = dayParts(item.postTime);
                return {
                    id: item.id,
                    title: item.title || '',
                    text: item.textContent || '',
                    day: when.label,
                    year: when.year,
                    age: baby.birthday ? ageAt(baby.birthday, item.postTime) : '',
                    cover,
                    imageCount: item.imageCount || 0,
                    // 审核是异步的：作者能在时间轴里看到自己那条待审记录，
                    // 不标出来他会以为家人都看见了
                    auditing: manualPassed || manualRejected ? false : item.auditStatus === 'auditing',
                    rejected: manualPassed ? false
                        : (manualRejected || item.auditStatus === 'reject'),
                };
            });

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

    /**
     * 长按背景图保存到相册：头像长按能保存（wx.previewImage 自带），背景也补上。
     * 首页 hero 背景和全屏查看层都绑这一条：hero 背景是 view 的 background-image，
     * 没有原生长按菜单，只能自己下载再写相册（走 utils/image.saveToAlbum 的统一权限流程）。
     */
    onSaveCover() {
        const cover = this.data.currentBabyCover;
        if (!cover) {
            return;
        }
        image.saveToAlbum(cover);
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
            } else if (next) {
                banner = `下次接种：${next.title} ${next.doseLabel} · ${shortDate(next.plannedOn)}`;
            }
            // 逾期时也带上 next.itemId：服务端在"全表逾期"时会把 next 退回最早那一剂，
            // 点进去正好落在该补的那一针上
            this.setData({
                vaccineBadge: overdue,
                vaccineBanner: banner,
                vaccineNextId: next ? next.itemId : null,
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
