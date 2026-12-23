/**
 * 相册 · 历史上的今天：往年同月日的图片流（从相册页入口横幅进）。
 *
 * 与相册页同一套交互与坑：
 *   1. 只列往年同月日（不含今天）；没有历史就是空态，不是错误。
 *   2. 按 day（本地日 yyyy-MM-dd）分节，节内是 3 列宫格；dayTotal 来自服务端，
 *      同一天翻页时恒等于该日总数，不能数已加载的图。
 *   3. 游标三元组 (time, diaryId, sortNo) 与相册完全一致；触底带 nextCursor 继续拉。
 *   4. 点图预览只传当前分组的 preview 档；长按 ActionSheet「保存到相册 / 查看当天记录」。
 *   5. 从详情页返回时重拉一次：照片日记可能刚被删除或改了内容。
 */
const api = require('../../utils/api');
const image = require('../../utils/image');

const PAGE_SIZE = 60;

Page({
    data: {
        /** loading | error | ready */
        state: 'loading',
        errorText: '',

        familyId: null,
        childId: null,
        childName: '',

        /** 页头："朵朵的往年今天" / "全家的往年今天" */
        scopeTitle: '往年的今天',

        /** [{ day:'2025-12-15', label:'2025年12月15日', total:4, items:[{fileId,src,preview,origin,diaryId}] }] */
        groups: [],
        hasMore: true,
        loadingMore: false,
    },

    /** 三元组游标只放实例上，不进 data */
    cursor: null,
    /** 防止 onReachBottom 连续触发打穿接口 */
    pulling: false,
    /** 请求序号：下拉刷新/重拉后丢弃过期响应 */
    seq: 0,
    /** 从详情页返回后是否重拉一次 */
    needRefresh: false,

    onLoad(query) {
        const familyId = Number(query && query.familyId);
        const childId = Number(query && query.childId);
        const childName = query && query.childName ? decodeURIComponent(query.childName) : '';
        if (!familyId) {
            this.setData({ state: 'error', errorText: '页面参数不对，请返回相册重进' });
            return;
        }
        let scopeTitle = '全家的往年今天';
        if (childId) {
            scopeTitle = childName ? `${childName}的往年今天` : '往年今天';
        }
        this.setData({
            familyId,
            childId: childId || null,
            childName,
            scopeTitle,
        });
        this.load();
    },

    onShow() {
        if (!this.needRefresh) {
            return;
        }
        this.needRefresh = false;
        this.load();
    },

    onPullDownRefresh() {
        if (!this.data.familyId) {
            wx.stopPullDownRefresh();
            return;
        }
        this.load().finally(() => wx.stopPullDownRefresh());
    },

    onReachBottom() {
        this.loadMore();
    },

    onRetry() {
        this.load();
    },

    async load() {
        const { familyId, childId } = this.data;
        if (!familyId) {
            return;
        }
        const seq = (this.seq = (this.seq || 0) + 1);
        this.cursor = null;
        if (this.data.state !== 'ready') {
            this.setData({ state: 'loading', errorText: '' });
        }
        this.setData({ loadingMore: false });
        try {
            const page = await api.albumTodayImages(familyId, { childId, limit: PAGE_SIZE });
            if (seq !== this.seq) {
                return;
            }
            this.cursor = page.nextCursor || null;
            this.setData({
                state: 'ready',
                groups: this.foldIntoGroups([], page.images || []),
                hasMore: Boolean(page.hasMore),
            });
        } catch (err) {
            if (seq !== this.seq) {
                return;
            }
            if (err.isAuth) {
                // 登录过期：跳登录页，回来后 onShow 重拉
                this.needRefresh = true;
                this.setData({ state: 'error', errorText: '登录已过期，请重新登录' });
                wx.navigateTo({ url: '/pages/login/login' });
                return;
            }
            this.setData({
                state: 'error',
                groups: [],
                errorText: err.message || '加载失败',
            });
        }
    },

    async loadMore() {
        if (this.pulling || !this.data.hasMore || !this.cursor) {
            return;
        }
        this.pulling = true;
        this.setData({ loadingMore: true });
        const { familyId, childId } = this.data;
        const seq = this.seq;
        try {
            const page = await api.albumTodayImages(familyId, {
                childId,
                limit: PAGE_SIZE,
                cursor: this.cursor,
            });
            if (seq !== this.seq) {
                return;
            }
            this.cursor = page.nextCursor || null;
            this.setData({
                groups: this.foldIntoGroups(this.data.groups, page.images || []),
                hasMore: Boolean(page.hasMore),
                loadingMore: false,
            });
        } catch (err) {
            if (seq !== this.seq) {
                return;
            }
            // 翻页失败不清空已有内容：还能看已经加载的照片，只是暂时不能再往后翻
            this.setData({ loadingMore: false });
            wx.showToast({ title: err.message || '加载失败', icon: 'none' });
        } finally {
            this.pulling = false;
        }
    },

    /**
     * 把扁平图流折叠进已有的日期分组。
     *
     * 只在首尾相接时合并（新一页第一张仍属于最后一组就并进去），不按 day 全局查找：
     * 全局查找会把分组顺序变成"按 day 排序"，与图的 (postTime, diaryId, sortNo) 不同源时照片跳位。
     * 复制一层再改，不直接 push 进 this.data.groups 里的数组。
     */
    foldIntoGroups(groups, images) {
        const next = groups.map((group) => ({
            ...group,
            items: group.items.slice(),
        }));
        images.forEach((item) => {
            const photo = {
                fileId: item.fileId,
                // 宫格用缩略图；点开大图用预览档，保存到相册才用原图
                src: api.mediaUrl(item.thumbUrl || item.url),
                preview: api.mediaUrl(item.previewUrl || item.url),
                origin: api.mediaUrl(item.url),
                diaryId: item.diaryId,
            };
            const last = next[next.length - 1];
            if (last && last.day === item.day) {
                last.items.push(photo);
                // dayTotal 是该日总张数（每张都一样），用它覆盖本地累计值
                last.total = item.dayTotal || last.total;
                return;
            }
            next.push({
                day: item.day,
                label: this.dayLabel(item.day),
                total: item.dayTotal || 1,
                items: [photo],
            });
        });
        return next;
    },

    /** `2025-12-15` → `2025年12月15日`。不 new Date()：字符串已是本地日，转 Date 会再偏一次时区 */
    dayLabel(day) {
        if (!day || day.length < 10) {
            return day || '';
        }
        return `${day.slice(0, 4)}年${Number(day.slice(5, 7))}月${Number(day.slice(8, 10))}日`;
    },

    /** 预览大图：只传当前日期分组的图，左右滑动不会跨到别的日期 */
    onPreview(event) {
        const target = this.findPhoto(event);
        if (!target) {
            return;
        }
        const group = this.data.groups[target.index];
        const urls = group.items.map((item) => item.preview).filter(Boolean);
        if (urls.indexOf(target.photo.preview) < 0) {
            return;
        }
        wx.previewImage({ urls, current: target.photo.preview });
    },

    /** 长按照片：保存 / 查看当天记录（与相册页同一个手势与文案） */
    onLongPressPhoto(event) {
        const target = this.findPhoto(event);
        if (!target) {
            return;
        }
        wx.showActionSheet({
            itemList: ['保存到相册', '查看当天记录'],
            success: (res) => {
                if (res.tapIndex === 0) {
                    image.saveToAlbum(target.photo.origin);
                } else if (res.tapIndex === 1) {
                    this.onOpenDiary(event);
                }
            },
        });
    },

    onOpenDiary(event) {
        const target = this.findPhoto(event);
        if (!target || !this.data.familyId) {
            return;
        }
        this.needRefresh = true;
        const childSuffix = this.data.childId ? `&childId=${this.data.childId}` : '';
        wx.navigateTo({
            url: `/pages/diary/diary?familyId=${this.data.familyId}`
                + `&diaryId=${target.photo.diaryId}${childSuffix}`,
        });
    },

    findPhoto(event) {
        const { day, fileId } = event.currentTarget.dataset;
        const index = this.data.groups.findIndex((group) => group.day === day);
        if (index < 0) {
            return null;
        }
        const group = this.data.groups[index];
        const photo = group.items.find((item) => String(item.fileId) === String(fileId));
        return photo ? { index, photo } : null;
    },

    onBack() {
        if (getCurrentPages().length > 1) {
            wx.navigateBack();
        } else {
            wx.switchTab({ url: '/pages/album/album' });
        }
    },
});
