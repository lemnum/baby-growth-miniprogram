const api = require('../../utils/api');
const image = require('../../utils/image');
const privacy = require('../../utils/privacy');
const { makeRequestId } = require('../../utils/format');

const TITLE_MAX = 60;
const CONTENT_MAX = 2000;
/** 与后端 MAX_IMAGES 对齐。多选的图会被服务端 1011 拒掉，这里是提前拦一层 */
const MAX_IMAGES = 9;

Page({
    data: {
        familyId: null,
        childId: null,
        childName: '',

        title: '',
        content: '',
        titleMax: TITLE_MAX,
        contentMax: CONTENT_MAX,

        /**
         * 已选图片。每项：{ key, tmpPath, url, fileId, uploading, failed, errorText }
         *
         * `tmpPath` 是本地临时路径，立刻就能显示（上传慢不能让用户干等）；
         * `url` 是服务端返回的站内相对路径，上传成功后才用得上。
         * 只有 `fileId` 存在的那张才算"可提交"。
         */
        images: [],
        maxImages: MAX_IMAGES,

        submitting: false,
        /** 弱网/连点时会重复触发，用标记位从入口挡住（幂等键是兜底，不是替代） */
        canSubmit: false,
    },

    /** 幂等键：进页面生成一次，本次所有重试复用同一个。重进页面才算新的一条。 */
    requestId: '',
    /** 正在上传的 key 集合（不进 data：它只用于拦重复上传，不影响渲染） */
    inflight: null,
    /** 队列是否正在抽水，防止两批选图同时开两个循环 */
    draining: false,

    onLoad(query) {
        this.requestId = makeRequestId();
        this.inflight = {};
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
        const { title, content, images } = this.data;
        this.setData({ canSubmit: Boolean(title.trim() || content.trim() || images.length) });
    },

    // ------------------------------------------------------------------ 图片

    /**
     * 选图 → 逐张上传。
     *
     * 选完立刻传，而不是等"发表"时再传：9 张图串行传完可能要十几秒，
     * 让用户盯着一个没有进度的转圈是必然的差评点。失败也只影响那一张。
     */
    async onChooseImage() {
        const left = MAX_IMAGES - this.data.images.length;
        if (left <= 0) {
            wx.showToast({ title: `最多 ${MAX_IMAGES} 张`, icon: 'none' });
            return;
        }
        try {
            // 先过隐私协议，再开相册：避免用户选完图才被官方弹窗打断
            await privacy.ensure();
        } catch (err) {
            privacy.explain(err);
            return;
        }
        wx.chooseMedia({
            count: left,
            mediaType: ['image'],
            // 只用压缩图：手机原图动辄 5–10MB，弱网下传一张要半分钟，而且很容易顶到 10MB 上限
            sizeType: ['compressed'],
            sourceType: ['album', 'camera'],
            success: (res) => {
                const picked = (res.tempFiles || []).map((file, i) => ({
                    key: `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
                    tmpPath: file.tempFilePath,
                    url: '',
                    fileId: null,
                    uploading: true,
                    failed: false,
                    errorText: '',
                }));
                if (picked.length === 0) {
                    return;
                }
                this.setData({ images: this.data.images.concat(picked) }, this.refreshCanSubmit);
                this.uploadAll();
            },
            fail: (err) => {
                // 用户取消不提示；隐私被拒才给出口
                if (!privacy.isCancel(err)) {
                    privacy.explain(err);
                }
            },
        });
    },

    /**
     * 串行上传队列：并发传 9 张在弱网下只会互相拖慢，还容易一起超时。
     *
     * 每轮都重新读一遍队列而不是快照：用户在上一批还没传完时又点了「＋」，
     * 快照会对同一张图发起两次上传（同一个 key 传两遍，多一个孤儿文件）。
     */
    async uploadAll() {
        // 只有一个"抽水"循环：选完一批又点「＋」时，第二轮直接进循环体，不会并发传
        if (this.draining) {
            return;
        }
        this.draining = true;
        try {
            let next = this.pickPendingKey();
            while (next) {
                await this.uploadOne(next);
                next = this.pickPendingKey();
            }
        } finally {
            this.draining = false;
        }
    },

    /** 下一张要传的图：还在队列里、没失败、也没被别人握着 */
    pickPendingKey() {
        const item = this.data.images.find((image) => image.uploading && !image.failed && !this.inflight[image.key]);
        return item ? item.key : null;
    },

    async uploadOne(key) {
        // 同一个 key 同一时刻只允许一次上传：失败重试与队列推进可能同时点到它
        if (this.inflight[key]) {
            return;
        }
        const target = this.data.images.find((item) => item.key === key);
        if (!target) {
            return;
        }
        this.inflight[key] = true;
        this.patchImage(key, { uploading: true, failed: false, errorText: '' });
        try {
            const result = await api.uploadImage(this.data.familyId, target.tmpPath);
            this.patchImage(key, {
                uploading: false,
                failed: false,
                fileId: result.fileId,
                url: result.url,
            });
        } catch (err) {
            this.patchImage(key, {
                uploading: false,
                failed: true,
                fileId: null,
                errorText: this.uploadErrorText(err),
            });
        } finally {
            delete this.inflight[key];
            this.refreshCanSubmit();
        }
    },

    /** 上传失败的文案按码分，实现放在 utils/image.js——编辑页用的是同一套映射。 */
    uploadErrorText(err) {
        return image.uploadErrorText(err);
    },

    /** 就地改一项，不整包重设：9 张图每传完一张都重设整个数组会明显掉帧 */
    patchImage(key, patch) {
        this.setData({
            images: this.data.images.map((item) => (item.key === key ? Object.assign({}, item, patch) : item)),
        });
    },

    onRemoveImage(e) {
        const key = e.currentTarget.dataset.key;
        this.setData({ images: this.data.images.filter((item) => item.key !== key) }, this.refreshCanSubmit);
    },

    onRetryUpload(e) {
        this.uploadOne(e.currentTarget.dataset.key);
    },

    /** 预览只看本地图：上传失败的也能看，用户才知道自己选了哪张 */
    onPreviewImage(e) {
        const key = e.currentTarget.dataset.key;
        const urls = this.data.images.map((item) => item.tmpPath);
        const current = this.data.images.find((item) => item.key === key);
        wx.previewImage({ current: current ? current.tmpPath : urls[0], urls });
    },

    // ------------------------------------------------------------------ 提交

    hasContent() {
        const { title, content, images } = this.data;
        return Boolean(title.trim() || content.trim() || images.length);
    },

    onBack() {
        if (this.hasContent()) {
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
        const { familyId, childId, title, content, images, submitting } = this.data;
        if (submitting) {
            return;
        }
        if (!this.hasContent()) {
            wx.showToast({ title: '写点什么，或选一张图', icon: 'none' });
            return;
        }
        if (images.some((item) => item.uploading)) {
            wx.showToast({ title: '图片还在上传，稍等一下', icon: 'none' });
            return;
        }
        if (images.some((item) => item.failed || !item.fileId)) {
            wx.showToast({ title: '有图片没传成功，请重试或移除', icon: 'none' });
            return;
        }

        this.setData({ submitting: true });
        wx.showLoading({ title: '发布中', mask: true });
        try {
            const result = await api.postDiary(familyId, {
                childId,
                title: title.trim(),
                content: content.trim(),
                // 顺序即展示顺序：服务端按数组下标写 sort_no，这里不要重排
                fileIds: images.map((item) => item.fileId),
                // 不传 postTime：用服务端当前时间。补录要单独做日期选择器，本期没做
                requestId: this.requestId,
            });
            wx.hideLoading();
            if (result.auditStatus === 'auditing') {
                // 审核在后台跑，接口不等结论：内容已经存下了，别让用户以为失败又发一条。
                // 这是常态，不是"超时"——所以文案别说"审核超时"
                wx.showToast({ title: '已发布，审核中', icon: 'none' });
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
            } else if (err.code === 1017) {
                // 有图被别人占了（或不是自己传的）：重试同一个 fileId 永远不会成功，只能重选
                wx.showModal({
                    title: '图片已失效',
                    content: '请移除提示失败的图片，重新选一张再发',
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
