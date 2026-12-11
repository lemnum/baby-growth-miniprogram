const api = require('../../utils/api');
const { formatDay, formatClock } = require('../../utils/format');

/**
 * 待审详情：放大看图、读完正文，再决定。
 *
 * 它**不是必经路径**（列表上就能一键决策），存在的理由是有些图必须看清才敢判。
 * 所以这一页不渲染点赞/评论/编辑——那些动作对审核员没有意义，只会分散注意力；
 * 唯一的出口是底部那条固定的 [通过][拒绝]。
 */
Page({
    data: {
        /** loading | gone | forbidden | error | ready */
        state: 'loading',
        errorText: '',

        item: null,
        /** [{ key, src, auditStatus }]，src 已拼成绝对地址 */
        images: [],
        /** previewImage 用：全部图的绝对地址，顺序与九宫格一致 */
        urls: [],

        busy: false,
    },

    diaryId: 0,

    onLoad(options) {
        this.diaryId = Number(options && options.id) || 0;
        if (!this.diaryId) {
            this.setData({ state: 'gone' });
            return;
        }
        this.load();
    },

    onPullDownRefresh() {
        this.load().finally(() => wx.stopPullDownRefresh());
    },

    async load() {
        this.setData({ errorText: '' });
        try {
            const data = await api.moderationDiary(this.diaryId);
            const item = decorate(data.item || {});
            const images = (data.images || []).map((image, index) => ({
                key: `${image.fileId}-${index}`,
                src: api.mediaUrl(image.previewUrl || image.url),
                origin: api.mediaUrl(image.url),
                auditStatus: image.auditStatus,
                rejected: image.auditStatus === 'reject',
            }));
            this.setData({
                state: 'ready',
                item,
                images,
                urls: images.map((image) => image.origin || image.src),
            });
        } catch (err) {
            if (err.isAuth) {
                wx.navigateTo({ url: '/pages/login/login' });
                return;
            }
            if (err.httpStatus === 403) {
                this.setData({ state: 'forbidden' });
                return;
            }
            // 404：已人工审过 / 已删 / 机器已放行。不区分原因，统一当"这条不在了"
            if (err.httpStatus === 404) {
                this.setData({ state: 'gone' });
                return;
            }
            this.setData({ state: 'error', errorText: err.message || '加载失败' });
        }
    },

    onPreview(e) {
        const current = e.currentTarget.dataset.src;
        wx.previewImage({ urls: this.data.urls, current });
    },

    onBack() {
        wx.navigateBack();
    },

    async onPass() {
        await this.decide('pass', null);
    },

    onReject() {
        if (this.data.busy) {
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
                this.decide('reject', reason);
            },
        });
    },

    async decide(decision, reason) {
        if (this.data.busy) {
            return;
        }
        this.setData({ busy: true });
        try {
            await api.moderationDecision(this.diaryId, decision, reason);
            wx.showToast({
                title: decision === 'pass' ? '已通过，家人可见' : '已拒绝',
                icon: 'none',
            });
            // 回列表：列表 onShow 会重拉，这条自然消失（不在这里手动删，避免两个入口各改一份状态）
            setTimeout(() => wx.navigateBack(), 600);
        } catch (err) {
            if (err.isAuth) {
                wx.navigateTo({ url: '/pages/login/login' });
                return;
            }
            if (err.httpStatus === 409) {
                wx.showToast({ title: '已被其他人处理', icon: 'none' });
                setTimeout(() => wx.navigateBack(), 600);
                return;
            }
            wx.showToast({ title: err.message || '提交失败', icon: 'none' });
        } finally {
            this.setData({ busy: false });
        }
    },
});

function decorate(row) {
    const rejected = row.rejectedImageSortNos || [];
    return Object.assign({}, row, {
        familyLine: [row.familyName, row.childName].filter(Boolean).join(' · '),
        authorText: row.authorName || '家人',
        timeText: row.postTime ? `${formatDay(row.postTime)} ${formatClock(row.postTime)}` : '',
        machineLabel: row.machineStatus === 'reject' ? '机器驳回' : '机器未出结论',
        machineText: machineText(row, rejected),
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
    return parts.length ? parts.join(' · ') : '还在等审核结果';
}
