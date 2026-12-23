/**
 * 搜索日记：按关键词匹配标题或正文，游标分页（从首页「找日记」弹层的搜索入口进）。
 *
 * 四条：
 *   1. **只在回车 / 点「搜索」时请求**，不做输入即查：中文输入法每个按键都发一次，
 *      同 IP 频控会先被打满（与后台管理端列表同一条规则）。
 *   2. 空白 / 超长关键词本地先拦（服务端也会回 400/1000），不发注定失败的请求。
 *   3. **没有 total**：不写"共 N 条"，返回条数 < limit 就是到底。
 *   4. 从详情页返回时重拉一次：搜索结果里的那条可能刚被删除、改了日期或标题。
 */
const api = require('../../utils/api');
const { mapEntries } = require('../../utils/diary');
const notify = require('../../utils/notification');

const PAGE_SIZE = 10;
const KEYWORD_MAX = 50;

Page({
    data: {
        /** ready | error（error 仅页面参数不对时用） */
        state: 'ready',
        errorText: '',

        familyId: null,
        childId: null,
        birthday: '',

        /** 输入框里的词（随输入实时更新） */
        keyword: '',
        /** 最后一次真正提交搜索的词：翻页/重试都用它，不跟着输入框跑 */
        query: '',
        /** 是否已经发起过搜索：false 时显示引导态，不是"没有结果" */
        searched: false,
        autoFocus: true,

        entries: [],
        searching: false,
        loadingMore: false,
        hasMore: true,
        empty: false,
        /** 搜索请求失败时的行内错误（与参数错误分开：这里能重试） */
        loadError: '',
        /** 登录态失效只能回首页重进，不给点重试 */
        canRetry: true,
    },

    /** 游标只放实例上，不进 data */
    cursor: { time: null, id: null },
    /** 重置型请求序号：丢弃过期响应，避免慢到的旧关键词结果盖掉新结果 */
    seq: 0,
    /** 是否刚从详情页回来（回来时刷新一次，首次 onShow 不重复请求） */
    needRefresh: false,

    onLoad(query) {
        const familyId = Number(query.familyId);
        const childId = Number(query.childId);
        if (!familyId || !childId) {
            this.setData({
                state: 'error',
                errorText: '页面参数不对，请返回首页重进',
            });
            return;
        }
        this.setData({
            familyId,
            childId,
            birthday: query.birthday ? decodeURIComponent(query.birthday) : '',
        });
        // 预热通知开关/模板缓存（5 分钟节流）：点开日记时据此判断要不要顺便补充次数
        notify.refresh().catch(() => {});
    },

    onShow() {
        if (!this.needRefresh) {
            return;
        }
        this.needRefresh = false;
        if (this.data.query) {
            this.load(true);
        }
    },

    onPullDownRefresh() {
        if (this.data.query) {
            this.load(true).finally(() => wx.stopPullDownRefresh());
            return;
        }
        wx.stopPullDownRefresh();
    },

    onReachBottom() {
        if (this.data.query) {
            this.load(false);
        }
    },

    onInput(e) {
        this.setData({ keyword: e.detail.value });
    },

    /** 清除关键词 = 回到初始引导态；同时作废在途请求，免得旧结果回来又铺上 */
    onClearInput() {
        this.seq += 1;
        this.cursor = { time: null, id: null };
        this.setData({
            keyword: '',
            query: '',
            searched: false,
            entries: [],
            empty: false,
            hasMore: true,
            searching: false,
            loadingMore: false,
            loadError: '',
        });
    },

    /** 回车 / 点「搜索」才真正发请求 */
    onSearch() {
        const keyword = (this.data.keyword || '').trim();
        if (!keyword) {
            wx.showToast({ title: '请输入搜索关键词', icon: 'none' });
            return;
        }
        if (keyword.length > KEYWORD_MAX) {
            wx.showToast({ title: `搜索关键词最多 ${KEYWORD_MAX} 个字`, icon: 'none' });
            return;
        }
        this.cursor = { time: null, id: null };
        this.setData({
            query: keyword,
            searched: true,
            searching: true,
            loadingMore: false,
            entries: [],
            empty: false,
            hasMore: true,
            loadError: '',
        });
        this.load(true);
    },

    /** 搜索失败后的行内重试：仍搜上次提交的词，不读可能已被改动的输入框 */
    onRetry() {
        if (this.data.query) {
            this.load(true);
        }
    },

    /**
     * 拉一页搜索结果。
     * @param {boolean} reset true=新搜索/刷新/重试，false=触底翻页
     */
    async load(reset) {
        const { familyId, childId, birthday, query, hasMore, loadingMore, searching } = this.data;
        if (!familyId || !childId || !query) {
            return;
        }
        if (!reset && (!hasMore || loadingMore || searching)) {
            return;
        }

        const seq = reset ? (this.seq += 1) : this.seq;
        if (reset) {
            this.setData({ searching: true, loadError: '', canRetry: true });
        } else {
            this.setData({ loadingMore: true });
        }

        try {
            const items = await api.searchDiaries(familyId, {
                childId,
                q: query,
                limit: PAGE_SIZE,
                cursorTime: reset ? null : this.cursor.time,
                cursorId: reset ? null : this.cursor.id,
            });
            if (seq !== this.seq) {
                return;
            }

            const rows = mapEntries(items, birthday);
            if (items.length > 0) {
                const last = items[items.length - 1];
                this.cursor = { time: last.postTime, id: last.id };
            }

            this.setData({
                entries: reset ? rows : this.data.entries.concat(rows),
                // 没有 total / hasMore：返回条数 < limit 就是到底
                hasMore: items.length >= PAGE_SIZE,
                empty: reset && items.length === 0,
            });
        } catch (err) {
            if (seq !== this.seq) {
                return;
            }
            if (reset) {
                // 登录态问题只能回首页重登；其余错误留一个行内重试，不把已搜的词弄丢
                this.setData({
                    entries: [],
                    empty: false,
                    loadError: err.isAuth ? '登录已过期，请返回首页重进' : (err.message || '搜索失败，请重试'),
                    canRetry: !err.isAuth,
                });
            } else {
                wx.showToast({ title: err.message || '加载失败', icon: 'none' });
            }
        } finally {
            if (seq === this.seq) {
                this.setData({ searching: false, loadingMore: false });
            }
        }
    },

    /** 点结果行 → 详情页；记下"回来要刷新"，详情的编辑/删除才会反映在结果里 */
    async onOpenPost(e) {
        const diaryId = Number(e.currentTarget.dataset.id);
        if (!diaryId || !this.data.familyId || this._openingDetail) {
            return;
        }
        this.needRefresh = true;
        // 防重入：await 订阅弹窗期间再点一次会抢先 navigateTo，await 结束后又跳一次
        this._openingDetail = true;
        // 查看日记也是用户点击：若推送开关已开，顺手请求订阅授权补充次数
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
        // 搜索是在某个宝宝的时间轴里搜的，带 childId 进详情，称谓/生日口径一致
        wx.navigateTo({
            url: `/pages/diary/diary?familyId=${this.data.familyId}&diaryId=${diaryId}`
                + `&childId=${this.data.childId}`,
        });
    },

    onBackHome() {
        if (getCurrentPages().length > 1) {
            wx.navigateBack();
        } else {
            wx.switchTab({ url: '/pages/index/index' });
        }
    },
});
