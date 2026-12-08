/**
 * 最近删除（回收站）。
 *
 * 页面只做四件事：列出来、能恢复的给恢复、恢复完把它从列表里摘掉、创建者可以一键清空。
 * 四条硬约束：
 *   1. 恢复按钮只画在 `canRestore=true` 的条目上——false 的点了必然 403，
 *      而 403 在小程序里的含义是"按钮本来就不该渲染"。
 *   2. 只能看**没到期**的（后端已经过滤），所以这里不需要自己判过期；
 *      但 1019 仍然要处理：列表可能是几分钟前拉的，刚好跨过到期时刻。
 *   3. `remainingDays` 只说"几天后删"，不说"永久"——删除还能救回来。
 *   4. **「清空」只有创建者能点**（`isOwner` 且家庭可写）。它一次永久删掉全家删过的东西，
 *      包括别人删的——那不在「能删自己的日记」这个开关的授权范围里。按钮不渲染，而不是点了 403。
 */
const api = require('../../utils/api');
const { formatDay } = require('../../utils/format');

const PAGE_SIZE = 10;

Page({
    data: {
        /** loading | error | ready */
        state: 'loading',
        errorText: '',

        familyId: null,
        items: [],

        loadingMore: false,
        hasMore: true,
        empty: false,

        /** 我能不能清空：创建者 且 家庭未冻结。按钮按它渲染，不按"点了会不会 403" */
        canEmpty: false,
        emptying: false,
    },

    /** 游标只放实例上：setData 传输没有意义 */
    cursor: { at: null, id: null },
    booting: false,
    restoring: false,

    onLoad(query) {
        const familyId = Number(query.familyId);
        if (!familyId) {
            this.setData({ state: 'error', errorText: '页面参数不对，请返回重进' });
            return;
        }
        this.setData({ familyId });
        this.loadRole();
    },

    onShow() {
        this.load(true);
    },

    /**
     * 取一次我在这个家庭的角色。
     *
     * 单独一个请求而不是塞进列表响应：回收站的列表接口是"记录列表"，往里加一个
     * "看的人能不能清空"的字段，会让它背着鉴权语义（同 DiaryStore 的分工）。
     * 失败就静默关掉入口——清空是锦上添花，不该因为它拖住整个页面。
     */
    async loadRole() {
        try {
            const data = await api.myFamilies();
            const family = (data.families || []).find((item) => item.familyId === this.data.familyId);
            this.setData({
                // 判据是 isOwner：role 只是权限档位，创建者也是 parent
                canEmpty: Boolean(family && family.isOwner && family.writable),
            });
        } catch (err) {
            this.setData({ canEmpty: false });
        }
    },

    onPullDownRefresh() {
        this.load(true).finally(() => wx.stopPullDownRefresh());
    },

    onReachBottom() {
        this.load(false);
    },

    /**
     * 拉列表。
     * @param {boolean} reset true=首屏/刷新，false=翻页
     */
    async load(reset) {
        const { familyId, hasMore, loadingMore } = this.data;
        if (!familyId || this.booting) {
            return;
        }
        if (!reset && (!hasMore || loadingMore)) {
            return;
        }
        this.booting = true;
        this.setData({ loadingMore: !reset });
        if (reset && this.data.state !== 'ready') {
            this.setData({ state: 'loading', errorText: '' });
        }

        try {
            const list = await api.deletedDiaries(familyId, {
                limit: PAGE_SIZE,
                cursorDeletedAt: reset ? null : this.cursor.at,
                cursorId: reset ? null : this.cursor.id,
            });

            const cards = list.map((item) => this.toCard(item));

            if (list.length > 0) {
                const last = list[list.length - 1];
                this.cursor = { at: last.deletedAt, id: last.id };
            } else if (reset) {
                this.cursor = { at: null, id: null };
            }

            this.setData({
                state: 'ready',
                items: reset ? cards : this.data.items.concat(cards),
                // 没有 total / hasMore：返回条数 < limit 就是到底
                hasMore: list.length >= PAGE_SIZE,
                empty: reset && list.length === 0,
            });
        } catch (err) {
            if (err.isAuth) {
                this.setData({ state: 'error', errorText: '登录已过期，请返回首页重进' });
                return;
            }
            if (reset) {
                this.setData({ state: 'error', errorText: err.message || '加载失败' });
            } else {
                wx.showToast({ title: err.message || '加载失败', icon: 'none' });
            }
        } finally {
            this.booting = false;
            this.setData({ loadingMore: false });
        }
    },

    /** 接口字段 → 渲染字段。拼图地址、算"还剩几天"的文案都在这里，模板里不写逻辑 */
    toCard(item) {
        const cover = item.coverUrl ? api.mediaUrl(item.coverUrl) : '';
        return {
            id: item.id,
            title: item.title || '',
            text: item.textContent || '',
            cover,
            imageCount: item.imageCount || 0,
            // 首图为空但记录了图 → 图已过期被清掉了，别让用户以为"这条本来就没图"
            coverLost: !cover && (item.imageCount || 0) > 0,
            childName: item.childName || '',
            day: formatDay(item.postTime),
            deletedDay: formatDay(item.deletedAt),
            // 建号时 nickname 是空串：不暴露 userId，也不显示"null 删除"
            deletedBy: item.mine ? '我' : (item.deletedByName || '家人'),
            remainingDays: item.remainingDays || 0,
            canRestore: Boolean(item.canRestore),
        };
    },

    onRestore(e) {
        const id = Number(e.currentTarget.dataset.id);
        const card = this.data.items.find((item) => item.id === id);
        if (!card || !card.canRestore || this.restoring) {
            return;
        }
        wx.showModal({
            title: '恢复这条记录？',
            content: '恢复后会重新出现在时间轴和相册里',
            confirmText: '恢复',
            success: async (res) => {
                if (!res.confirm) {
                    return;
                }
                await this.doRestore(card);
            },
        });
    },

    async doRestore(card) {
        const { familyId } = this.data;
        this.restoring = true;
        wx.showLoading({ title: '恢复中', mask: true });
        try {
            const result = await api.restoreDiary(familyId, card.id);
            wx.hideLoading();
            this.removeFromList(card.id);

            const missing = (result && result.missingImages) || [];
            if (missing.length > 0) {
                // 图已经被物理清理：告诉用户缺了几张，不要假装完整恢复了
                wx.showModal({
                    title: '已恢复',
                    content: `有 ${missing.length} 张图片已过期被清理，这条记录里会留空位`,
                    showCancel: false,
                });
            } else {
                wx.showToast({ title: '已恢复', icon: 'success' });
            }
        } catch (err) {
            wx.hideLoading();
            this.onRestoreFailed(card, err);
        } finally {
            this.restoring = false;
        }
    },

    /**
     * 恢复失败的四条分支，处理方式完全不同——混在一起就会变成"点了没反应"：
     *   1019 已过期       → 它已经救不回来了，从列表摘掉，并说明原因
     *   3009 图全过期      → 同上（纯图日记，恢复出来只会是一条空记录，服务端已回滚）
     *   4006 / 5004       → 别人已经恢复过，刷新列表就对了，不当失败
     *   其它（3012 …）     → 只提示，条目留着（可能换个时间就能恢复）
     */
    onRestoreFailed(card, err) {
        const code = err.code;
        if (code === 1019 || code === 3009) {
            this.removeFromList(card.id);
            wx.showModal({
                title: '无法恢复',
                content: err.message || '这条记录已经过期了',
                showCancel: false,
            });
            return;
        }
        if (code === 4006 || code === 5004) {
            this.removeFromList(card.id);
            wx.showToast({ title: '已经恢复过了', icon: 'none' });
            this.load(true);
            return;
        }
        wx.showToast({ title: err.message || '恢复失败', icon: 'none' });
    },

    removeFromList(id) {
        const items = this.data.items.filter((item) => item.id !== id);
        this.setData({ items, empty: items.length === 0 });
    },

    // ---------------------------------------------------------------- 清空

    /**
     * 一键清空。
     *
     * 弹窗必须说清两件事：**几条记录**、**不能恢复**。前者让用户知道自己在删多少，
     * 后者是这次操作与逐条删除唯一的不同——逐条还能反悔，这个不能。
     */
    onEmpty() {
        const { items, emptying, canEmpty, hasMore } = this.data;
        if (!canEmpty || emptying) {
            return;
        }
        // 还有没加载出来的页时，说"全部"会让人以为只删了屏幕上这几条
        const countText = hasMore ? '回收站里所有记录' : `这 ${items.length} 条记录`;
        wx.showModal({
            title: '清空回收站？',
            content: `${countText}将被永久删除，图片也会一起清掉，不能恢复。`,
            confirmText: '永久清空',
            confirmColor: '#e05a5a',
            success: async (res) => {
                if (!res.confirm) {
                    return;
                }
                await this.doEmpty();
            },
        });
    },

    async doEmpty() {
        const { familyId } = this.data;
        this.setData({ emptying: true });
        wx.showLoading({ title: '清空中', mask: true });
        try {
            const result = await api.emptyRecycleBin(familyId);
            wx.hideLoading();
            const count = (result && result.diaries) || 0;
            // 立即把列表清空，不重拉：接口返回的就是权威数字，多一次往返只为了拿一个空数组
            this.setData({ items: [], empty: true, hasMore: false, emptying: false });
            wx.showToast({
                title: count > 0 ? `已永久删除 ${count} 条` : '回收站已经是空的',
                icon: 'none',
            });
        } catch (err) {
            wx.hideLoading();
            this.setData({ emptying: false });
            this.onEmptyFailed(err);
        }
    },

    /**
     * 清空失败的三条分支：
     *   3007 / 3012 → 入口本来就不该亮着（角色或家庭状态刚变），关掉它并刷新
     *   4004        → 已经不在这个家庭里了，页面没有意义
     *   其它        → 只提示，列表保持原样（可能换个时间就成功了）
     */
    onEmptyFailed(err) {
        const code = err.code;
        if (code === 3012) {
            this.setData({ canEmpty: false });
            wx.showToast({ title: '该家庭已申请删除，只能查看', icon: 'none' });
            return;
        }
        if (code === 3007) {
            this.setData({ canEmpty: false });
            wx.showToast({ title: '只有创建者可以清空回收站', icon: 'none' });
            return;
        }
        if (code === 4004) {
            this.setData({ state: 'error', errorText: '你已不在这个家庭里' });
            return;
        }
        wx.showToast({ title: err.message || '清空失败', icon: 'none' });
    },

    onRetry() {
        this.load(true);
    },

    /** 回到首页：首页 onShow 会重拉时间轴，恢复的记录自然就出现了 */
    onBack() {
        if (getCurrentPages().length > 1) {
            wx.navigateBack();
            return;
        }
        wx.reLaunch({ url: '/pages/index/index' });
    },
});
