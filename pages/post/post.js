const api = require('../../utils/api');
const { makeRequestId } = require('../../utils/format');

const TITLE_MAX = 60;
const CONTENT_MAX = 2000;

Page({
    data: {
        familyId: null,
        childId: null,
        childName: '',

        title: '',
        content: '',
        titleMax: TITLE_MAX,
        contentMax: CONTENT_MAX,

        submitting: false,
        /** 弱网/连点时会重复触发，用标记位从入口挡住（幂等键是兜底，不是替代） */
        canSubmit: false,
    },

    /** 幂等键：进页面生成一次，本次所有重试复用同一个。重进页面才算新的一条。 */
    requestId: '',

    onLoad(query) {
        this.requestId = makeRequestId();
        this.setData({
            familyId: Number(query.familyId),
            childId: Number(query.childId),
            childName: query.childName ? decodeURIComponent(query.childName) : '宝宝',
        });
    },

    onTitleInput(e) {
        this.setData({ title: e.detail.value }, this.refreshCanSubmit);
    },

    onContentInput(e) {
        this.setData({ content: e.detail.value }, this.refreshCanSubmit);
    },

    refreshCanSubmit() {
        const { title, content } = this.data;
        this.setData({ canSubmit: Boolean(title.trim() || content.trim()) });
    },

    onBack() {
        const { title, content } = this.data;
        if (title.trim() || content.trim()) {
            wx.showModal({
                title: '放弃这条记录？',
                content: '已填写的内容不会保存',
                confirmText: '放弃',
                cancelText: '继续写',
                success: (res) => {
                    if (res.confirm) {
                        wx.navigateBack();
                    }
                },
            });
            return;
        }
        wx.navigateBack();
    },

    async onSubmit() {
        const { familyId, childId, title, content, submitting } = this.data;
        if (submitting) {
            return;
        }
        if (!title.trim() && !content.trim()) {
            wx.showToast({ title: '标题和正文至少写一项', icon: 'none' });
            return;
        }

        this.setData({ submitting: true });
        wx.showLoading({ title: '发布中', mask: true });
        try {
            const result = await api.postDiary(familyId, {
                childId,
                title: title.trim(),
                content: content.trim(),
                imageCount: 0,
                // 不传 postTime：用服务端当前时间。补录要单独做日期选择器，本期没做
                requestId: this.requestId,
            });
            wx.hideLoading();
            if (result.auditStatus === 'auditing') {
                // 审核超时不等于失败：内容已经存下了，别让用户重发一条
                wx.showToast({ title: '已提交，审核中', icon: 'none' });
            } else {
                wx.showToast({ title: '已发布', icon: 'success' });
            }
            // 回首页后 onShow 会重新拉时间轴，新日记自然出现在顶部
            setTimeout(() => wx.navigateBack(), 600);
        } catch (err) {
            wx.hideLoading();
            if (err.code === 1014) {
                // 审核驳回：内容已保存，别让人重写一遍。留在本页，改完再发（换新 requestId）
                this.requestId = makeRequestId();
                wx.showModal({
                    title: '未通过审核',
                    content: err.message || '请修改后重试',
                    showCancel: false,
                });
            } else if (err.code === 5002) {
                // 上一次请求还没落库：内容不能丢，隔 1-2 秒重试同一个 requestId 就会命中首次结果
                wx.showModal({
                    title: '正在处理',
                    content: '上一条还在提交中，稍等 1-2 秒再点一次发布即可，不会重复。',
                    showCancel: false,
                });
            } else if (err.code === 1012) {
                wx.showToast({ title: '发布时间不能晚于当前时间', icon: 'none' });
            } else {
                wx.showModal({ title: '发布失败', content: err.message || '请稍后重试', showCancel: false });
            }
        } finally {
            this.setData({ submitting: false });
        }
    },
});
