const api = require('../../utils/api');
const { formatDay, formatClock } = require('../../utils/format');

const TITLE_MAX = 60;
const CONTENT_MAX = 2000;

Page({
    data: {
        /** loading | error | ready | editing | gone */
        state: 'loading',
        errorText: '',

        familyId: null,
        diaryId: null,

        /** 展示用的派生字段（时间串、作者兜底名） */
        diary: null,
        dayText: '',
        clockText: '',
        authorText: '',
        /** '' | '审核中' | '未通过' */
        auditBadge: '',
        auditReason: '',

        draftTitle: '',
        draftContent: '',
        titleMax: TITLE_MAX,
        contentMax: CONTENT_MAX,
        submitting: false,
        /** 编辑页只允许改文字，图片不可变（后端也只接受标题与正文两个字段） */
        imageCount: 0,
        /** [{ fileId, src, width, height }]，src 已拼成绝对地址，直接放进 <image> */
        images: [],
    },

    onLoad(query) {
        this.setData({
            familyId: Number(query.familyId),
            diaryId: Number(query.diaryId),
        });
        this.load();
    },

    onPullDownRefresh() {
        this.load().finally(() => wx.stopPullDownRefresh());
    },

    async load() {
        const { familyId, diaryId } = this.data;
        if (!familyId || !diaryId) {
            this.setData({ state: 'gone', errorText: '记录不存在' });
            return;
        }
        // 编辑态下不自动刷新，否则用户正在写的内容会被覆盖
        if (this.data.state !== 'editing') {
            this.setData({ state: this.data.diary ? 'ready' : 'loading', errorText: '' });
        }

        try {
            const diary = await api.diaryDetail(familyId, diaryId);
            this.apply(diary);
        } catch (err) {
            if (err.isAuth) {
                wx.navigateTo({ url: '/pages/login/login' });
                return;
            }
            // 4006 = 已被删（或不是我能看的内容）。如实告诉用户，而不是给个空白页
            if (err.code === 4006) {
                this.setData({ state: 'gone', errorText: '这条记录已被删除' });
                return;
            }
            this.setData({ state: 'error', errorText: err.message || '加载失败' });
        }
    },

    apply(diary) {
        this.setData({
            state: 'ready',
            diary,
            dayText: formatDay(diary.postTime),
            clockText: formatClock(diary.postTime),
            // 建号时 nickname 是空串，这里给个兜底称呼；不暴露 userId
            authorText: diary.mine ? '我' : (diary.authorName || '家人'),
            auditBadge: diary.auditStatus === 'auditing' ? '审核中'
                : (diary.auditStatus === 'reject' ? '未通过' : ''),
            auditReason: diary.auditRejectReason || '',
            imageCount: diary.imageCount,
            // 后端给的是站内相对路径（/files/...），这里统一拼成绝对地址。
            // width/height 可能是 0（WebP/HEIC 读不出尺寸）：用 auto 高度，别硬算比例
            images: (diary.images || []).map((image) => ({
                fileId: image.fileId,
                src: api.mediaUrl(image.url),
                width: image.width || 0,
                height: image.height || 0,
            })),
        });
    },

    /** 点图看大图：current 用 src 而不是下标，wx.previewImage 按值匹配 */
    onPreviewImage(e) {
        const src = e.currentTarget.dataset.src;
        const urls = this.data.images.map((image) => image.src);
        if (urls.length === 0) {
            return;
        }
        wx.previewImage({ current: src, urls });
    },

    onRetry() {
        this.load();
    },

    /** 记录被删后可能连上一页都没了（比如从分享进来），兜底回首页 */
    onBack() {
        if (getCurrentPages().length > 1) {
            wx.navigateBack();
        } else {
            wx.reLaunch({ url: '/pages/index/index' });
        }
    },

    // ---------------------------------------------------------------- 编辑

    onEdit() {
        const { diary } = this.data;
        if (!diary || !diary.canEdit) {
            return;
        }
        this.setData({
            state: 'editing',
            draftTitle: diary.title || '',
            draftContent: diary.textContent || '',
        });
    },

    onCancelEdit() {
        this.setData({ state: 'ready', draftTitle: '', draftContent: '' });
    },

    onTitleInput(e) {
        this.setData({ draftTitle: e.detail.value });
    },

    onContentInput(e) {
        this.setData({ draftContent: e.detail.value });
    },

    async onSave() {
        const { familyId, diaryId, draftTitle, draftContent, submitting, imageCount } = this.data;
        if (submitting) {
            return;
        }
        const title = draftTitle.trim();
        const content = draftContent.trim();
        if (!title && !content && imageCount === 0) {
            wx.showToast({ title: '标题和正文至少填一项', icon: 'none' });
            return;
        }

        this.setData({ submitting: true });
        wx.showLoading({ title: '保存中', mask: true });
        try {
            const diary = await api.updateDiary(familyId, diaryId, { title, content });
            wx.hideLoading();
            this.apply(diary);
            // 改完要重新审核：通过→别人也能看到；审核中/未通过→只有自己看得到
            if (diary.auditStatus === 'auditing') {
                wx.showToast({ title: '已保存，正在审核', icon: 'none' });
            } else {
                wx.showToast({ title: '已保存', icon: 'success' });
            }
        } catch (err) {
            wx.hideLoading();
            if (err.isAuth) {
                wx.navigateTo({ url: '/pages/login/login' });
                return;
            }
            if (err.code === 5003) {
                // 审核中不许改：刷新一次让页面显示最新状态，别让用户反复点
                wx.showToast({ title: err.message, icon: 'none' });
                await this.load();
                return;
            }
            if (err.code === 1014) {
                // 改完又被驳回：内容已保存，停在编辑态让用户接着改
                wx.showModal({ title: '未通过审核', content: err.message, showCancel: false });
                await this.load();
                if (this.data.state !== 'gone') {
                    this.setData({ state: 'editing' });
                }
                return;
            }
            wx.showToast({ title: err.message || '保存失败', icon: 'none' });
        } finally {
            this.setData({ submitting: false });
        }
    },

    // ---------------------------------------------------------------- 删除

    onDelete() {
        const { familyId, diaryId, submitting } = this.data;
        if (submitting) {
            return;
        }
        wx.showModal({
            title: '删除这条记录？',
            content: '删除后不能恢复',
            confirmText: '删除',
            confirmColor: '#e54d42',
            success: async (res) => {
                if (!res.confirm) {
                    return;
                }
                this.setData({ submitting: true });
                wx.showLoading({ title: '删除中', mask: true });
                try {
                    await api.deleteDiary(familyId, diaryId);
                    wx.hideLoading();
                    wx.showToast({ title: '已删除', icon: 'success' });
                    // 回首页：首页 onShow 会重新拉时间轴，不需要额外通知机制
                    setTimeout(() => wx.navigateBack(), 400);
                } catch (err) {
                    wx.hideLoading();
                    if (err.code === 4006) {
                        // 已经没了（另一个端删过）：当成删除成功，不要报错
                        wx.showToast({ title: '已删除', icon: 'none' });
                        setTimeout(() => wx.navigateBack(), 400);
                        return;
                    }
                    wx.showToast({ title: err.message || '删除失败', icon: 'none' });
                } finally {
                    this.setData({ submitting: false });
                }
            },
        });
    },
});
