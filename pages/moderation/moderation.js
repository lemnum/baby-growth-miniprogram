const api = require('../../utils/api');
const { formatDay, formatClock } = require('../../utils/format');

/**
 * 内容审核工作台（审核员 / 管理员）。
 *
 * 为什么不是"管理端"第五个页面：审核员**不是管理员**，他不该看到用户管理、系统配置、
 * 审计日志。把入口挂在「我的」而不是管理员专区，正是因为它们服务的是两类人。
 *
 * 页面的三个决定：
 * 1. **列表就能一键决策**。审核员的实际动作是"扫一眼、点一下"，让他每条都先进详情
 *    再返回，等于把一次点击变成四次。详情页只留给"必须放大看图才敢判"的场景。
 * 2. **机器结论显示出来，但标成"仅供参考"**。隐藏它并不会让审核员更客观，
 *    只会让他花时间自己找"机器到底卡了哪一张"。
 * 3. **决策成功就地从列表移除**，不重新拉整页：审核是连着做的，
 *    每点一次都重新加载会让列表跳动、滚动位置丢失。
 */
const PAGE_SIZE = 20;

const TABS = [
    { key: 'all', label: '全部' },
    { key: 'rejected', label: '驳回' },
    { key: 'pending', label: '待审' },
];

Page({
    data: {
        /** loading | forbidden | error | ready */
        state: 'loading',
        errorText: '',

        tabs: TABS,
        /** all | rejected | pending，与后端的机器状态过滤一一对应 */
        tab: 'all',

        items: [],
        total: 0,
        hasMore: false,
        loadingMore: false,

        /** 游标：上一页最后一条的 (postTime, diaryId) */
        cursorTime: null,
        cursorId: null,

        /** 正在提交决策的 diaryId：防连点，也让那一行的按钮显示"处理中" */
        busyId: 0,
    },

    onShow() {
        // 从详情页回来要重新拉：详情页也可能已经做了决策
        this.reload();
    },

    onPullDownRefresh() {
        this.reload().finally(() => wx.stopPullDownRefresh());
    },

    onReachBottom() {
        if (this.data.hasMore && !this.data.loadingMore) {
            this.load(false);
        }
    },

    reload() {
        return this.load(true);
    },

    /**
     * @param {boolean} reset true = 第一页（清空游标）
     */
    async load(reset) {
        const first = Boolean(reset);
        this.setData({ loadingMore: !first, errorText: '' });
        try {
            const data = await api.moderationDiaries({
                status: this.data.tab,
                cursorTime: first ? undefined : this.data.cursorTime,
                cursorId: first ? undefined : this.data.cursorId,
                limit: PAGE_SIZE,
            });
            const rows = (data.items || []).map(decorate);
            const items = first ? rows : this.data.items.concat(rows);
            const last = items[items.length - 1];
            this.setData({
                state: 'ready',
                items,
                total: data.total || 0,
                hasMore: Boolean(data.hasMore),
                // 游标取"已经渲染出来的最后一条"，不是本页最后一条：
                // 服务端多取了一条用于判断 hasMore，那条不能算进来
                cursorTime: last ? last.postTime : null,
                cursorId: last ? last.diaryId : null,
                loadingMore: false,
            });
        } catch (err) {
            this.setData({ loadingMore: false });
            if (err.isAuth) {
                wx.navigateTo({ url: '/pages/login/login' });
                return;
            }
            // 403/3021 = 没有 diary.audit.manual：入口本该被隐藏，走到这里说明能力位过期了
            if (err.httpStatus === 403) {
                this.setData({ state: 'forbidden' });
                return;
            }
            if (first) {
                this.setData({ state: 'error', errorText: err.message || '加载失败' });
            } else {
                wx.showToast({ title: err.message || '加载失败', icon: 'none' });
            }
        }
    },

    onRetry() {
        this.setData({ state: 'loading' });
        this.reload();
    },

    onBack() {
        wx.navigateBack();
    },

    onSwitchTab(e) {
        const tab = e.currentTarget.dataset.tab;
        if (!tab || tab === this.data.tab) {
            return;
        }
        this.setData({
            tab,
            items: [],
            total: 0,
            hasMore: false,
            cursorTime: null,
            cursorId: null,
            state: 'loading',
        });
        this.reload();
    },

    // ------------------------------------------------------------------ 预览

    /** 列表里只有封面，点开也是单图预览；要看全图请进详情（那里有九宫格） */
    onPreview(e) {
        const url = e.currentTarget.dataset.url;
        if (!url) {
            return;
        }
        wx.previewImage({ urls: [url], current: url });
    },

    onOpenDetail(e) {
        const id = Number(e.currentTarget.dataset.id);
        if (!id) {
            return;
        }
        wx.navigateTo({ url: `/pages/moderation-detail/moderation-detail?id=${id}` });
    },

    // ------------------------------------------------------------------ 决策

    /**
     * 一键通过。不弹二次确认：通过不改变内容，"一键"就是字面意思。
     * 失败了（409）说明这条已经被别人处理，刷新即可——那不是错误，是并发。
     */
    async onPass(e) {
        const id = Number(e.currentTarget.dataset.id);
        if (!id) {
            return;
        }
        await this.decide(id, 'pass', null);
    },

    /**
     * 拒绝：理由必填。
     *
     * 用 `wx.showModal({editable:true})` 而不是自绘弹窗：小程序原生的输入弹窗在
     * 各机型上都稳，自绘的键盘遮挡问题不值得为一行输入框再解决一遍。
     * 理由为空时本地先拦一次（服务端还会再判 1048）：本地拦是为了不打一次网络往返。
     */
    onReject(e) {
        const id = Number(e.currentTarget.dataset.id);
        if (!id || this.data.busyId) {
            return;
        }
        wx.showModal({
            title: '拒绝这条记录',
            editable: true,
            placeholderText: '写清理由（作者会在日记里看到，必填）',
            success: (res) => {
                if (!res.confirm) {
                    return;
                }
                const reason = (res.content || '').trim();
                if (!reason) {
                    wx.showToast({ title: '请填写拒绝理由', icon: 'none' });
                    return;
                }
                this.decide(id, 'reject', reason);
            },
        });
    },

    async decide(diaryId, decision, reason) {
        if (this.data.busyId) {
            return;
        }
        this.setData({ busyId: diaryId });
        try {
            await api.moderationDecision(diaryId, decision, reason);
            this.removeItem(diaryId);
            wx.showToast({
                title: decision === 'pass' ? '已通过，家人可见' : '已拒绝',
                icon: 'none',
            });
        } catch (err) {
            if (err.isAuth) {
                wx.navigateTo({ url: '/pages/login/login' });
                return;
            }
            // 409/5018：这条已经不在待审列表里（别人审了，或机器刚判过）
            if (err.httpStatus === 409) {
                this.removeItem(diaryId);
                wx.showToast({ title: '已被其他人处理，已移出列表', icon: 'none' });
                return;
            }
            wx.showToast({ title: err.message || '提交失败', icon: 'none' });
        } finally {
            this.setData({ busyId: 0 });
        }
    },

    /**
     * 就地移除：total 一起减，页头的条数才对得上。
     * 不重拉整页——审核是连着做的，重拉会跳动并丢滚动位置。
     */
    removeItem(diaryId) {
        const items = this.data.items.filter((item) => item.diaryId !== diaryId);
        this.setData({
            items,
            total: Math.max(this.data.total - 1, 0),
        });
    },
});

/**
 * 一行 → 展示模型。
 *
 * 机器结论的措辞刻意写成"机器：…（仅供参考）"：审核员是**最终裁决**，
 * 让他知道机器说了什么，但不让他以为那是结论。
 */
function decorate(row) {
    const rejected = row.rejectedImageSortNos || [];
    return Object.assign({}, row, {
        coverSrc: api.mediaUrl(row.coverUrl || ''),
        familyLine: [row.familyName, row.childName].filter(Boolean).join(' · '),
        authorText: row.authorName || '家人',
        timeText: row.postTime ? `${formatDay(row.postTime)} ${formatClock(row.postTime)}` : '',
        imageText: row.imageCount ? `${row.imageCount} 张图` : '无图',
        machineLabel: row.machineStatus === 'reject' ? '机器驳回' : '机器未出结论',
        machineText: machineText(row, rejected),
        excerpt: excerpt(row),
    });
}

function machineText(row, rejected) {
    const parts = [];
    if (rejected.length) {
        parts.push(`第 ${rejected.join('、')} 张图未通过`);
    }
    if (row.machineReason) {
        parts.push(row.machineReason);
    }
    if (!parts.length) {
        return row.machineStatus === 'reject' ? '机器未说明具体位置' : '还在等审核结果';
    }
    return parts.join(' · ');
}

/** 列表里只给一句开头：正文可能两千字，卡片放不下也不该撑开 */
function excerpt(row) {
    const text = (row.textContent || '').trim();
    if (row.title && text) {
        return `${row.title}｜${text}`;
    }
    return row.title || text || '（只有图片）';
}
