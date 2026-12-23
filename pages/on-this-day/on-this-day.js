/**
 * 那年今日 / 历史上的这一天：同月同日的日记列表（复用同一页）。
 *
 * 两种进入方式：
 *   1. 默认（首页横幅）：GET /on-this-day，往年同月日（不含今天），时间倒序，最多 50 条；
 *      没有历史就是空态，不是错误。
 *   2. 锚定（日记详情「历史上的这一天」入口，带 diaryId）：同一个接口加 &diaryId，
 *      以那条日记的本地月日为锚点，列同一宝宝同月同日的**其他**日记（排除它自己，不含今天）。
 *
 * 另外两条：
 *   - 标题按记录的年份算：只有一年且是去年 →「去年的今天」，多一年 →「N 年前的今天」，
 *     跨多个年份 →「往年的今天」。锚定模式标题用日记自己的 postTime 拼本地月日。
 *   - 从详情页返回时重拉一次：这条可能刚被删除、改了日期或内容。
 */
const api = require('../../utils/api');
const { mapEntries } = require('../../utils/diary');
const notify = require('../../utils/notification');

Page({
    data: {
        /** loading | error | ready */
        state: 'loading',
        errorText: '',

        familyId: null,
        childId: null,
        /** 非空 = 锚定模式（从日记详情「历史上的这一天」进） */
        diaryId: null,
        /** 锚定日记的 postTime：只用来拼标题月日，列表仍由服务端按同一月日筛 */
        anchorPostTime: null,
        anchored: false,
        birthday: '',

        /** 页面标题："去年的今天" / "N 年前的今天" / "往年的今天" / "6月1日 · 历史上的这一天" */
        label: '往年的今天',
        entries: [],
    },

    seq: 0,
    needRefresh: false,

    onLoad(query) {
        const familyId = Number(query.familyId);
        const childId = Number(query.childId);
        const diaryId = Number(query.diaryId) || 0;
        const anchorPostTime = Number(query.postTime) || 0;
        if (!familyId || !childId) {
            this.setData({ state: 'error', errorText: '页面参数不对，请返回首页重进' });
            return;
        }
        this.setData({
            familyId,
            childId,
            diaryId: diaryId || null,
            anchorPostTime: anchorPostTime || null,
            anchored: diaryId > 0,
            label: diaryId > 0 ? this.anchorLabel(anchorPostTime) : '往年的今天',
            birthday: query.birthday ? decodeURIComponent(query.birthday) : '',
        });
        if (diaryId > 0) {
            wx.setNavigationBarTitle({ title: '历史上的这一天' });
        }
        // 预热通知开关/模板缓存（5 分钟节流）：点开日记时据此判断要不要顺便补充次数
        notify.refresh().catch(() => {});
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
        if (!this.data.familyId || !this.data.childId) {
            wx.stopPullDownRefresh();
            return;
        }
        this.load().finally(() => wx.stopPullDownRefresh());
    },

    onRetry() {
        this.load();
    },

    async load() {
        const { familyId, childId, birthday } = this.data;
        if (!familyId || !childId) {
            return;
        }
        const seq = (this.seq = (this.seq || 0) + 1);
        if (this.data.state !== 'ready') {
            this.setData({ state: 'loading', errorText: '' });
        }
        try {
            const { diaryId } = this.data;
            const items = await api.onThisDay(familyId, childId, diaryId || undefined);
            if (seq !== this.seq) {
                return;
            }
            this.setData({
                state: 'ready',
                entries: mapEntries(items || [], birthday),
                label: this.data.anchored
                    ? this.anchorLabel(this.data.anchorPostTime)
                    : this.labelOf(items),
            });
        } catch (err) {
            if (seq !== this.seq) {
                return;
            }
            this.setData({
                state: 'error',
                entries: [],
                errorText: err.isAuth ? '登录已过期，请返回首页重进' : (err.message || '加载失败'),
            });
        }
    },

    /** 锚定模式标题：用锚点日记 postTime 的本地月日 → '6月1日 · 历史上的这一天'；拿不到就退回通用标题 */
    anchorLabel(postTime) {
        if (!postTime) {
            return '历史上的这一天';
        }
        const date = new Date(postTime);
        if (Number.isNaN(date.getTime())) {
            return '历史上的这一天';
        }
        return `${date.getMonth() + 1}月${date.getDate()}日 · 历史上的这一天`;
    },

    /** 年份只从 postTime 按本地时区读，与首页横幅口径一致 */
    labelOf(items) {
        if (!items || !items.length) {
            return '往年的今天';
        }
        const years = Array.from(new Set(items.map((it) => new Date(it.postTime).getFullYear())));
        if (years.length > 1) {
            return '往年的今天';
        }
        const diff = new Date().getFullYear() - years[0];
        if (diff === 1) {
            return '去年的今天';
        }
        if (diff > 1) {
            return `${diff} 年前的今天`;
        }
        return '往年的今天';
    },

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
        // 带当前宝宝进详情：详情页的称谓与生日按这个宝宝算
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
