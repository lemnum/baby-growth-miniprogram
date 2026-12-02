const api = require('../../utils/api');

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

        familyId: null,
        childId: null,
        childName: '',

        /** [{ month, label, total, items: [{ fileId, src, diaryId, day }] }] */
        groups: [],
        /** 月份数（"共 6 个月"），来自月份索引而不是已加载的分组 */
        monthCount: 0,
        /** 总张数，来自月份索引 */
        totalCount: 0,

        loadingMore: false,
        hasMore: true,
    },

    /** 三元组游标只放实例上：setData 传它没有意义，还会让 data 多一个不该被模板看见的字段 */
    cursor: null,
    /** 防止 onReachBottom 连续触发打穿接口 */
    pulling: false,

    onLoad(query) {
        this.setData({
            familyId: Number(query.familyId),
            childId: query.childId ? Number(query.childId) : null,
            childName: query.childName || '',
        });
        if (query.childName) {
            wx.setNavigationBarTitle({ title: `${query.childName}的相册` });
        }
        this.load();
    },

    onPullDownRefresh() {
        this.load().finally(() => wx.stopPullDownRefresh());
    },

    onReachBottom() {
        this.loadMore();
    },

    async load() {
        const { familyId, childId } = this.data;
        if (!familyId) {
            this.setData({ state: 'error', errorText: '家庭不存在' });
            return;
        }
        this.cursor = null;
        this.setData({ state: this.data.groups.length ? 'ready' : 'loading', errorText: '' });

        try {
            // 先要月份索引：它同时决定"空相册"和每月的准确张数。
            // 空相册不打图流那一枪——新家庭首屏不该白等一次必然为空的请求。
            const months = await api.albumMonths(familyId, childId);
            if (!months || months.length === 0) {
                this.setData({
                    state: 'empty',
                    groups: [],
                    monthCount: 0,
                    totalCount: 0,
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

    async loadMore() {
        if (this.pulling || !this.data.hasMore || !this.cursor) {
            return;
        }
        this.pulling = true;
        this.setData({ loadingMore: true });
        const { familyId, childId } = this.data;
        try {
            const page = await api.albumImages(familyId, {
                childId,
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
                src: api.mediaUrl(image.url),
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
        const urls = group.items.map((item) => item.src).filter(Boolean);
        if (urls.indexOf(target.photo.src) < 0) {
            return;
        }
        wx.previewImage({ urls, current: target.photo.src });
    },

    /** 点图回到那条日记：相册里看到一张图，下一步多半是"这条讲了什么" */
    onOpenDiary(event) {
        const target = this.findPhoto(event);
        if (!target) {
            return;
        }
        wx.navigateTo({
            url: `/pages/diary/diary?familyId=${this.data.familyId}`
                + `&diaryId=${target.photo.diaryId}`,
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
});
