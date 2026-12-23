const api = require('../../utils/api');
const context = require('../../utils/context');
const image = require('../../utils/image');
const demo = require('../../utils/demo');

/** 一页 60 张：够两屏滚动，又不是一次拉太多把首屏拖慢 */
const PAGE_SIZE = 60;

/**
 * 相册：按月分组的图片宫格。
 *
 * 数据是"扁平的图流 + 每张图自带 month"，页面把它折叠成按月分组。
 * 不按"一个月一个接口"取图，是因为那样要么一次拉整月（一个月 200 张时首屏白等），
 * 要么在月内再套一层游标（两套分页状态，翻页必错）。
 *
 * 每月张数用 `monthTotal`（服务端按整月算好），**不能数已加载的图**：
 * 滚到一半时数出来的数一定偏小，用户会以为相册丢了照片。
 */
Page({
    data: {
        /** loading | error | empty | ready */
        state: 'loading',
        errorText: '',

        /**
         * 导航栏用原生的（标题就是"谁的相册"）。
         *
         * 之前为了在胶囊左边塞"切换"按钮改成 `navigationStyle: custom`，
         * 结果按钮压在标题上（真机上"甜筒的相"被切掉一截）。现在切回原生栏，
         * 切换入口挪到正文第一行右端（"6 张照片"那一行的右侧），那块本来就是空的。
         */
        /** 切换按钮上显示"现在看的是谁"：整个家庭 / 朵朵 */
        scopeLabel: '整个家庭',

        /** 可切换的宝宝（含"整个家庭"这一档） */
        babies: [],
        /** 切换弹层：null 关闭 */
        scopePicker: null,

        familyId: null,
        childId: null,
        childName: '',

        /** [{ month, label, total, items: [{ fileId, src, diaryId, day }] }] */
        groups: [],
        /** 月份数（"共 6 个月"），来自月份索引而不是已加载的分组 */
        monthCount: 0,
        /** 总张数，来自月份索引 */
        totalCount: 0,

        /**
         * 相册「历史上的今天」摘要：`{ count, covers: [url] }`；null 时整条入口横幅不渲染。
         * 每次切 scope / 下拉刷新都先清空再重拉，避免短暂显示上一个宝宝的照片。
         */
        albumToday: null,

        /**
         * 年份导航：[{ year:'2026', count: 128, months:[{month,label,count}] }]，年份倒序。
         *
         * 只从月份索引推导，不额外请求：索引本来就是"每月一行"，按年前缀分组即可。
         */
        years: [],
        /** 选中的年份（'' = 全部）。只决定下面那一排显示哪年的月份，不触发请求 */
        activeYear: '',
        /** activeYear 对应的月份数组（模板里不再写 wx:for 套 wx:if） */
        activeMonths: [],
        /** 选中的月份（'' = 连续时间流）。非空时图流只出这一个月 */
        activeMonth: '',
        /** 切月时的骨架：不整页转圈，保留年份条 */
        monthLoading: false,

        loadingMore: false,
        hasMore: true,

        /** 示例模式提示 */
        demoMode: false,
    },

    /** 三元组游标只放实例上：setData 传它没有意义，还会让 data 多一个不该被模板看见的字段 */
    cursor: null,
    /** 防止 onReachBottom 连续触发打穿接口 */
    pulling: false,

    onLoad(query) {
        // 相册是 tab 页：从首页过来时 `switchTab` **带不了参数**，只能读共享上下文。
        // 但分享出去的链接可以带参数（对方点开的是同一页），那条路径仍然认 query。
        const queryFamilyId = Number(query && query.familyId);
        if (queryFamilyId) {
            this.fromQuery = true;
            this.setData({
                familyId: queryFamilyId,
                childId: query.childId ? Number(query.childId) : null,
                childName: query.childName || '',
            });
        }
        if (typeof wx.showShareMenu === 'function') {
            wx.showShareMenu({ menus: ['shareAppMessage'] });
        }
    },

    /**
     * 每次切到相册都重新对齐上下文。
     *
     * 用户在首页切了宝宝再点「相册」，如果这里不重读，看到的就是上一个孩子的照片——
     * 而且没有任何报错，属于最难被发现的一类 bug。
     */
    onShow() {
        if (!this.fromQuery) {
            const ctx = context.get();
            const sameFamily = ctx.familyId === this.data.familyId;
            const sameChild = (ctx.childId || null) === (this.data.childId || null);
            // 换家庭：本页手动选的 scope 作废，跟首页走
            if (!sameFamily) {
                this.scopePinned = false;
            }
            // 同一家庭内，用户手动切过就冻结：切个 tab 回来发现选择被首页改掉，是最气人的那种 bug
            if (!sameFamily || (!this.scopePinned && !sameChild)) {
                this.resetTo({
                    familyId: ctx.familyId,
                    childId: ctx.childId,
                    childName: ctx.childName || '',
                });
                return;
            }
        }
        // 上下文没变就不重拉：切 tab 回来看到同一份照片是对的，没必要再打两枪
        if (this.data.familyId && this.data.state !== 'ready' && this.data.state !== 'empty') {
            this.load();
        }
        this.applyTitle();
    },

    /** 换 scope（家庭 / 宝宝）时把分页与筛选一起清掉，别让上一份数据残留半屏 */
    resetTo(patch) {
        this.setData({
            ...patch,
            state: 'loading',
            errorText: '',
            groups: [],
            years: [],
            activeYear: '',
            activeMonths: [],
            activeMonth: '',
            monthCount: 0,
            totalCount: 0,
            hasMore: true,
            albumToday: null,
        });
        this.cursor = null;
        this.load();
        this.applyTitle();
    },

    /**
     * 标题回到原生导航栏，顺手刷新切换按钮上的"现在看的是谁"。
     *
     * 两处必须同一个来源（`childId` / `childName`）：标题写"朵朵的相册"、
     * 按钮却写"整个家庭"，用户会以为自己点错了。
     */
    applyTitle() {
        const { childId, childName, familyId } = this.data;
        let title = '相册';
        if (childId) {
            title = childName ? `${childName}的相册` : '相册';
        } else if (familyId) {
            title = '家庭相册';
        }
        this.setData({ scopeLabel: childId ? (childName || '这个宝宝') : '整个家庭' });
        wx.setNavigationBarTitle({ title });
    },

    // ------------------------------------------------------------------ 切换看谁

    /** 候选只拉一次：这次进页面换了家庭才重拉。失败静默，少个切换入口不影响看图 */
    async loadBabies() {
        const familyId = this.data.familyId;
        if (!familyId || this.scopeFamilyId === familyId) {
            return;
        }
        this.scopeFamilyId = familyId;
        try {
            const data = await api.myFamilies();
            const family = (data.families || []).find((item) => item.familyId === familyId);
            const babies = ((family && family.children) || []).map((child) => ({
                id: child.id,
                name: child.name,
                avatar: child.avatarUrl ? api.mediaUrl(child.avatarUrl) : '',
                avatarStyle: image.focusStyle(child.avatarUrl ? api.mediaUrl(child.avatarUrl) : '',
                    child.avatarFocusX, child.avatarFocusY, child.avatarZoom),
            }));
            this.setData({ babies });
        } catch (err) {
            // 只是没有切换候选：相册本身还在，不要弹错
            this.setData({ babies: [] });
        }
    },

    onOpenScopePicker() {
        if (!this.data.familyId) {
            return;
        }
        this.setData({ scopePicker: { current: this.data.childId || null } });
    },

    /**
     * 拉「历史上的今天」摘要，驱动相册页入口横幅。
     *
     * 0 张或失败都整条不渲染（不占位、不当错误态）：入口只在真的有往年照片时出现。
     * 请求序号 + 当前 scope 双重校验，切宝宝/切家庭后旧请求回来直接丢弃。
     */
    async loadTodaySummary() {
        const { familyId, childId } = this.data;
        const seq = (this.todaySeq = (this.todaySeq || 0) + 1);
        this.setData({ albumToday: null });
        if (!familyId) {
            return;
        }
        try {
            const summary = await api.albumTodaySummary(familyId, childId);
            if (seq !== this.todaySeq) {
                return;
            }
            if (familyId !== this.data.familyId
                || (childId || null) !== (this.data.childId || null)) {
                return;
            }
            if (!summary || !summary.count) {
                return;
            }
            this.setData({
                albumToday: {
                    count: summary.count,
                    covers: (summary.coverUrls || [])
                        .slice(0, 3)
                        .map((url) => api.mediaUrl(url))
                        .filter(Boolean),
                },
            });
        } catch (err) {
            if (seq !== this.todaySeq) {
                return;
            }
            this.setData({ albumToday: null });
        }
    },

    /** 入口横幅 → 相册「历史上的今天」图片流页（带当前 scope） */
    onOpenAlbumToday() {
        const { familyId, childId, childName, albumToday } = this.data;
        if (!familyId || !albumToday) {
            return;
        }
        let url = `/pages/album-today/album-today?familyId=${familyId}`;
        if (childId) {
            url += `&childId=${childId}&childName=${encodeURIComponent(childName || '')}`;
        }
        wx.navigateTo({ url });
    },

    onCloseScopePicker() {
        this.setData({ scopePicker: null });
    },

    /** 接住弹层内部的点击，不让冒泡到遮罩把弹层关掉 */
    noopScope() {
    },

    /**
     * 换"看谁的相册"。
     *
     * `childId = null` 是**整个家庭**——接口本来就不传 childId 时返回全家，
     * 所以这里不需要新接口，也不需要前端自己合并多个宝宝的数据。
     */
    onPickScope(event) {
        const raw = event.currentTarget.dataset.childId;
        const childId = raw === '' || raw === undefined || raw === null ? null : Number(raw);
        this.setData({ scopePicker: null });
        if (childId === (this.data.childId || null)) {
            return;
        }
        const baby = this.data.babies.find((item) => item.id === childId);
        // 钉住这次选择：onShow 不再用首页那套覆盖（换家庭时 scopePinned 会在 onShow 里失效）
        this.scopePinned = true;
        this.resetTo({
            childId,
            childName: baby ? baby.name : '',
        });
    },

    /** 相册转发：封面用第一张图，落地仍是相册页（对方必须是家庭成员） */
    onShareAppMessage() {
        const { familyId, childId, childName, groups } = this.data;
        const first = groups && groups[0] && groups[0].items && groups[0].items[0];
        const query = [`familyId=${familyId}`];
        if (childId) {
            query.push(`childId=${childId}`);
        }
        if (childName) {
            query.push(`childName=${encodeURIComponent(childName)}`);
        }
        return {
            title: childId ? `${childName || '宝宝'}的成长相册` : '家庭成长相册',
            path: `/pages/album/album?${query.join('&')}`,
            ...(first && first.src ? { imageUrl: first.src } : {}),
        };
    },

    onPullDownRefresh() {
        // 下拉是"重新来过"：候选也重拉一次，家里刚加的宝宝要能出现在切换里
        this.scopeFamilyId = null;
        this.load().finally(() => wx.stopPullDownRefresh());
    },

    onReachBottom() {
        this.loadMore();
    },

    async load() {
        const { familyId, childId } = this.data;
        this.setData({ demoMode: demo.isOn() });
        if (!familyId) {
            // 失效在飞的「历史上的今天」摘要，避免旧家庭的结果晚到后挂到空态上
            this.todaySeq = (this.todaySeq || 0) + 1;
            this.setData({ state: 'noFamily', errorText: '', albumToday: null });
            return;
        }
        // 候选（切换看谁）跟图流并行拉：它慢一点也不该拖住首屏照片
        this.loadBabies();
        this.loadTodaySummary();
        this.cursor = null;
        this.setData({ state: this.data.groups.length ? 'ready' : 'loading', errorText: '' });

        try {
            // 先要月份索引：它同时决定"空相册"和每月的准确张数，也是年份导航的唯一数据源。
            // 空相册不打图流那一枪——新家庭首屏不该白等一次必然为空的请求。
            const months = await api.albumMonths(familyId, childId);
            if (!months || months.length === 0) {
                this.setData({
                    state: 'empty',
                    groups: [],
                    monthCount: 0,
                    totalCount: 0,
                    years: [],
                    activeYear: '',
                    activeMonths: [],
                    activeMonth: '',
                    hasMore: false,
                });
                return;
            }

            const page = await api.albumImages(familyId, { childId, limit: PAGE_SIZE });
            this.cursor = page.nextCursor || null;
            this.setData({
                state: 'ready',
                groups: this.foldIntoGroups([], page.images || []),
                monthCount: months.length,
                totalCount: months.reduce((sum, item) => sum + (item.imageCount || 0), 0),
                years: this.buildYears(months),
                activeYear: '',
                activeMonths: [],
                activeMonth: '',
                hasMore: Boolean(page.hasMore),
            });
        } catch (err) {
            if (err.isAuth) {
                wx.navigateTo({ url: '/pages/login/login' });
                return;
            }
            this.setData({ state: 'error', errorText: err.message || '相册加载失败' });
        }
    },

    /**
     * 月份索引 → 年份分组。
     *
     * 索引本身是"每月一行、月份倒序"，所以直接按 `yyyy` 前缀收进同一个桶，
     * 桶的顺序天然也是倒序——不需要再排一次，也不能排（`new Date('2026-11')` 会按
     * UTC 解析，本地时区下会滑到上一个月）。
     */
    buildYears(months) {
        const years = [];
        months.forEach((item) => {
            if (!item || !item.month || item.month.length < 7) {
                return;
            }
            const year = item.month.slice(0, 4);
            let bucket = years[years.length - 1];
            if (!bucket || bucket.year !== year) {
                bucket = { year, count: 0, months: [] };
                years.push(bucket);
            }
            bucket.count += item.imageCount || 0;
            bucket.months.push({
                month: item.month,
                label: `${Number(item.month.slice(5, 7))}月`,
                count: item.imageCount || 0,
            });
        });
        return years;
    },

    /** 选年份：只切换下面那一排月份，不发请求。图流保持原样，等用户点具体月份 */
    onPickYear(event) {
        const year = String(event.currentTarget.dataset.year || '');
        if (year === this.data.activeYear) {
            // 再点一次收起月份排：省一屏高度
            this.setData({ activeYear: '', activeMonths: [] });
            return;
        }
        const bucket = this.data.years.find((item) => item.year === year);
        this.setData({ activeYear: year, activeMonths: bucket ? bucket.months : [] });
    },

    /**
     * 跳到某个月。
     *
     * `month` 是**本地月**，服务端按 `app.album.tz-offset-minutes` 换算边界。
     * 前端不要自己算月初月末再传时间戳：那是两套时区算法，月末月初必错一格。
     */
    async onPickMonth(event) {
        const month = String(event.currentTarget.dataset.month || '');
        if (!month || month === this.data.activeMonth || this.data.monthLoading) {
            return;
        }
        const { familyId, childId } = this.data;
        this.cursor = null;
        this.setData({ activeMonth: month, monthLoading: true, hasMore: false });

        try {
            const page = await api.albumImages(familyId, { childId, month, limit: PAGE_SIZE });
            this.cursor = page.nextCursor || null;
            this.setData({
                groups: this.foldIntoGroups([], page.images || []),
                hasMore: Boolean(page.hasMore),
                monthLoading: false,
            });
        } catch (err) {
            this.setData({ monthLoading: false, activeMonth: '' });
            wx.showToast({ title: err.message || '这个月加载失败', icon: 'none' });
        }
    },

    /** 回到连续时间流：月份过滤清空，游标从头开始 */
    async onShowAll() {
        if (!this.data.activeMonth) {
            return;
        }
        this.setData({ activeMonth: '', activeYear: '', activeMonths: [] });
        await this.load();
    },

    async loadMore() {
        if (this.pulling || !this.data.hasMore || !this.cursor) {
            return;
        }
        this.pulling = true;
        this.setData({ loadingMore: true });
        const { familyId, childId, activeMonth } = this.data;
        try {
            const page = await api.albumImages(familyId, {
                childId,
                // 按月看时必须把 month 带上：不带的话第二页会顺着全局游标翻到下个月去
                month: activeMonth || undefined,
                limit: PAGE_SIZE,
                cursor: this.cursor,
            });
            this.cursor = page.nextCursor || null;
            const groups = this.foldIntoGroups(this.data.groups, page.images || []);
            this.setData({ groups, hasMore: Boolean(page.hasMore), loadingMore: false });
        } catch (err) {
            // 翻页失败不清空已有内容：用户还能看已经加载的照片，只是暂时不能再往后翻
            this.setData({ loadingMore: false });
            wx.showToast({ title: err.message || '加载失败', icon: 'none' });
        } finally {
            this.pulling = false;
        }
    },

    /**
     * 把扁平图流折叠进已有的分组。
     *
     * 只在**首尾相接**时合并：新一页的第一张若仍属于最后一组，就并进去（跨页同月是常态，
     * 60 张一页在一个月里翻两页很常见）；不属于就新开一组。
     * 不能按 month 全局查找合并——那会让分组顺序变成"按 month 排序"，
     * 而图的顺序是 (postTime, diaryId, sortNo)，两者不同源时照片会跳位。
     *
     * 复制一层再改：直接 push 进 `this.data.groups` 里的数组是在改 data 本身，
     * 后面 setData 传的还是同一批对象引用，差异比对会漏掉这次修改。
     *
     * 返回值里**不带任何中间数组**（比如逐张的日期列表）：这个方法的输出会被下一次调用的
     * 输入再一次读进来，多一个字段就多一处"第二次调用时字段没了"的崩溃点。
     */
    foldIntoGroups(groups, images) {
        const next = groups.map((group) => ({
            ...group,
            items: group.items.slice(),
        }));
        images.forEach((image) => {
            const item = {
                fileId: image.fileId,
                // 宫格用缩略图（400px）：一屏十几个格子，拿原图等于十几 MB
                src: api.mediaUrl(image.thumbUrl || image.url),
                // 点开大图用预览档，保存到相册才用原图
                preview: api.mediaUrl(image.previewUrl || image.url),
                origin: api.mediaUrl(image.url),
                diaryId: image.diaryId,
                day: this.dayOf(image.postTime),
            };
            const last = next[next.length - 1];
            if (last && last.month === image.month) {
                last.items.push(item);
                // monthTotal 是整月总数（每张都一样），用它覆盖本地累计值
                last.total = image.monthTotal || last.total;
                return;
            }
            next.push({
                month: image.month,
                label: this.monthLabel(image.month),
                total: image.monthTotal || 1,
                items: [item],
            });
        });
        // 每天只在第一张标一次日期：满屏都是"11月1日"等于没标
        return next.map((group) => ({
            month: group.month,
            label: group.label,
            total: group.total,
            items: group.items.map((item, index) => ({
                ...item,
                showDay: index === 0 || item.day !== group.items[index - 1].day,
            })),
        }));
    },

    /** `2026-11` → `2026年11月`。不 new Date()：字符串里的月份是本地月，转 Date 会再偏一次时区 */
    monthLabel(month) {
        if (!month || month.length < 7) {
            return month || '';
        }
        return `${month.slice(0, 4)}年${Number(month.slice(5, 7))}月`;
    },

    /** UTC 毫秒 → 本地日 `11月1日`。用 Date 的本地方法，与小程序的时区设置一致 */
    dayOf(millis) {
        if (!millis) {
            return '';
        }
        const date = new Date(millis);
        return `${date.getMonth() + 1}月${date.getDate()}日`;
    },

    /**
     * 预览大图。只传当前分组里的图：
     * 传全相册会让左右滑动跨月，而用户看到的宫格是按月分块的，滑动越界很突兀。
     *
     * dataset 里的值经过一次模板渲染，类型不保证（number 可能变成 string），
     * 所以两边都转字符串再比——用 `===` 比 number 和 string 会永远找不到。
     */
    onPreview(event) {
        const target = this.findPhoto(event);
        if (!target) {
            return;
        }
        const group = this.data.groups.find((item) => item.month === target.month);
        // 全屏看预览档而不是宫格里的缩略图：400px 拉满一屏全是马赛克
        const urls = group.items.map((item) => item.preview).filter(Boolean);
        if (urls.indexOf(target.photo.preview) < 0) {
            return;
        }
        wx.previewImage({ urls, current: target.photo.preview });
    },

    /**
     * 长按照片：保存 / 回到当天。
     *
     * 原来长按直接跳日记。加了保存之后，一个手势有了两个都合理的意图——
     * 用 ActionSheet 让用户选，比"长按保存、双击回日记"这种需要教学的手势好，
     * 也不会把原来的入口藏起来。
     */
    onLongPressPhoto(event) {
        const target = this.findPhoto(event);
        if (!target) {
            return;
        }
        wx.showActionSheet({
            itemList: ['保存到相册', '查看当天记录'],
            success: (res) => {
                if (res.tapIndex === 0) {
                    // 存原图：相册里的是要留着的，不该是 400px 的缩略图
                    image.saveToAlbum(target.photo.origin);
                } else if (res.tapIndex === 1) {
                    this.onOpenDiary(event);
                }
            },
        });
    },

    /** 点图回到那条日记：相册里看到一张图，下一步多半是"这条讲了什么" */
    onOpenDiary(event) {
        const target = this.findPhoto(event);
        if (!target) {
            return;
        }
        // 相册 scope 选的是某个宝宝时带上 childId：详情按这个宝宝算称谓与生日
        const childSuffix = this.data.childId ? `&childId=${this.data.childId}` : '';
        wx.navigateTo({
            url: `/pages/diary/diary?familyId=${this.data.familyId}`
                + `&diaryId=${target.photo.diaryId}${childSuffix}`,
        });
    },

    findPhoto(event) {
        const { month, fileId } = event.currentTarget.dataset;
        const group = this.data.groups.find((item) => item.month === month);
        if (!group) {
            return null;
        }
        const photo = group.items.find((item) => String(item.fileId) === String(fileId));
        return photo ? { month, photo } : null;
    },

    onRetry() {
        this.load();
    },

    /** 没有家庭：相册没法自己解决，把人送回首页（那里才有"创建/加入家庭"） */
    onGoHome() {
        wx.switchTab({ url: '/pages/index/index' });
    },

    /**
     * 空相册的「去记录」：相册是只读视图，不在这里提供上传入口。
     * 跨 tab 不能带参数，用一个一次性意图让首页在 onShow 时唤起发布页。
     */
    onGoRecord() {
        const ctx = context.get();
        if (!ctx.familyId || !ctx.childId) {
            wx.switchTab({ url: '/pages/index/index' });
            return;
        }
        context.setIntent('publish');
        wx.switchTab({ url: '/pages/index/index' });
    },
});
