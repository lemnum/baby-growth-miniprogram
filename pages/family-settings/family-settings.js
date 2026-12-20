/**
 * 家庭管理：转让创建者 + 删除家庭（三段式）。
 *
 * 五条约束，改这个页面前先读：
 *   1. «删除» 不是一次点击。申请 → 7 天只读冷静期 → 二次确认，**每一步的按钮都不同**。
 *      页面必须按服务端返回的 `canCancel` / `canConfirm` 渲染，不要自己用
 *      `status === 'frozen' && 天数 >= 7` 重算一遍——规则写两处，必有一处先漂移。
 *   2. 申请删除要**输入家庭名**（服务端比对，不一致 400/1022）。这不是多余的步骤：
 *      几年照片一次误触全没，代价太高，输入名字足够慢到能让人反应过来。
 *   3. 空家庭（没日记、没档案、没别人）服务端会跳过冷静期（`remainingSeconds` 直接为 0），
 *      此时不要显示"还剩 0 天"这种自相矛盾的倒计时。
 *   4. 转让只能给 `parent`。不得给 `kid`（403/3011）——小孩账号绑的是宝宝档案，
 *      把"谁能删家庭"交给一个几岁的账号不是权限设计，是事故。
 *   5. 冷静期内这两件事都做不了（3012）：想转让/改设置，先撤销删除。
 *   6. 改名与换封面是**一个表单、一次 PUT**（整包语义）。只传 name 会把封面清掉，
 *      所以保存时 `coverFileId` 一定要带上——包括"想清空封面"时传 null 的情况。
 *      封面有两条来源：家庭日记相册里挑，或从手机相册/拍照直接上传。上传时服务端
 *      同步做图片审核，没通过当场报错且连盘都不落——拿到 fileId 即代表图已过审；
 *      上传只改草稿，点「保存」才把 fileId 写进档案。
 */
const api = require('../../utils/api');
const image = require('../../utils/image');
const privacy = require('../../utils/privacy');

/** 上传失败的文案：3007 在这里是"没开通图片上传权限"，与宝宝档案页同口径。 */
function uploadImageErrorText(err) {
    switch (err && err.code) {
        case 3007:
            return '没有上传图片权限';
        case 3012:
            return '家庭已申请删除，不能上传图片';
        default:
            return (err && err.message) || '上传失败';
    }
}

/** 选一张本地图片：count 固定 1，拍照还是从相册挑由微信弹层决定。（封面固定压缩图） */
function chooseOneImage() {
    return image.chooseImages({ count: 1, original: false })
        .then((files) => files[0] || null);
}

Page({
    data: {
        /** loading | error | ready */
        state: 'loading',
        errorText: '',

        familyId: null,
        familyName: '',
        /** 我是创建者吗：决定是否显示转让/删除/撤销 */
        isOwner: false,

        /** active | frozen | purging */
        status: 'active',
        /** 冷静期剩余秒数，服务端给一次，之后本地每秒减 1 */
        remainingSeconds: 0,
        canCancel: false,
        canConfirm: false,
        emptyFamily: false,
        /** 「x 天 x 小时」或「现在就可以确认」 */
        countdownText: '',

        /** 可转让的候选（parent 的 active 成员，不含自己） */
        candidates: [],

        // ---------------------------------------------------------- 家庭资料（名/封面）
        /** 封面绝对地址，空串表示没设或图已失效（画默认底图） */
        coverUrl: '',
        coverFileId: null,
        /** 服务端算好的"我能不能改"：创建者 且 家庭未冻结 */
        canEditProfile: false,
        /** 编辑态：名字输入 + 封面选择在同一个表单里，保存是一次整包 PUT */
        editing: false,
        nameInput: '',
        coverPicking: false,
        /** 本地图片上传中：禁止重复点，也不让上传中的结果被别的入口覆盖 */
        coverUploading: false,
        /** 从家庭相册里选：[{ fileId, src }]，最多一屏 */
        coverCandidates: [],
        /** 编辑态里当前选中的封面（本地预览，未保存） */
        pickedCoverId: null,
        pickedCoverUrl: '',
        saving: false,
    },

    working: false,
    /** setInterval 句柄：onUnload 必须清掉，否则退页面后还在 setData */
    timer: null,

    onLoad(query) {
        const familyId = Number(query.familyId);
        if (!familyId) {
            this.setData({ state: 'error', errorText: '页面打开方式不对，请返回重试' });
            return;
        }
        this.setData({ familyId, familyName: query.familyName || '' });
    },

    onShow() {
        this.load();
    },

    onHide() {
        this.stopCountdown();
    },

    onUnload() {
        this.stopCountdown();
    },

    onPullDownRefresh() {
        this.load().finally(() => wx.stopPullDownRefresh());
    },

    async load() {
        const { familyId } = this.data;
        if (!familyId) {
            return;
        }
        if (this.data.state !== 'ready') {
            this.setData({ state: 'loading', errorText: '' });
        }

        try {
            // 三个请求各有各的用处，缺一个都渲染不出完整页面：
            // deletion 给状态与倒计时，members 给"能转给谁"，profile 给名字与封面
            const [deletion, members, profile] = await Promise.all([
                api.familyDeletionState(familyId),
                api.members(familyId),
                api.familyProfile(familyId),
            ]);

            const list = members || [];
            const me = list.find((item) => item.mine);
            // 创建者身份看 isOwner：role 现在只是权限档位（创建者是 parent），
            // 用 role === 'owner' 会恒为 false，整页管理入口会静默消失
            const isOwner = Boolean(me && me.isOwner);
            // 转让候选：parent 且不是自己。亲友与小孩都不进来——服务端也会再挡一次（3011）
            const candidates = list
                .filter((item) => item.role === 'parent' && !item.mine)
                .map((item) => {
                    const name = item.nickname || item.username || `成员${item.memberId}`;
                    // 备注是创建者自己写的私称，服务端只回给他——转让弹窗正好只有他能看到，
                    // 所以直接用。没填昵称时对方在弹窗里只剩一串 `user_00162465`，
                    // 光看它认不出是谁；带上备注才选得对。
                    return {
                        memberId: item.memberId,
                        displayName: item.remark ? `${name}（${item.remark}）` : name,
                    };
                });

            const name = deletion.name || profile.name || this.data.familyName;
            this.setData({
                state: 'ready',
                familyName: name,
                isOwner,
                status: deletion.status,
                remainingSeconds: deletion.remainingSeconds || 0,
                canCancel: Boolean(deletion.canCancel),
                canConfirm: Boolean(deletion.canConfirm),
                emptyFamily: Boolean(deletion.emptyFamily),
                countdownText: countdownText(deletion),
                candidates,
                coverUrl: profile.coverUrl ? api.mediaUrl(profile.coverUrl) : '',
                coverFileId: profile.coverFileId == null ? null : profile.coverFileId,
                canEditProfile: Boolean(profile.canEdit),
                // 不在编辑态时才覆盖输入框：正在打字时被 onShow 重拉冲掉是最烦的一种
                nameInput: this.data.editing ? this.data.nameInput : name,
            });
            this.syncCountdown();
        } catch (error) {
            this.setData({ state: 'error', errorText: readableError(error) });
        }
    },

    // ---------------------------------------------------------------- 家庭资料

    onStartEdit() {
        if (!this.data.canEditProfile) {
            return;
        }
        this.setData({
            editing: true,
            nameInput: this.data.familyName,
            pickedCoverId: this.data.coverFileId,
            pickedCoverUrl: this.data.coverUrl,
            coverPicking: false,
        });
    },

    onCancelEdit() {
        this.setData({
            editing: false,
            coverPicking: false,
            pickedCoverId: this.data.coverFileId,
            pickedCoverUrl: this.data.coverUrl,
        });
    },

    onNameInput(event) {
        this.setData({ nameInput: event.detail.value });
    },

    /**
     * 展开"从相册选封面"。
     *
     * 只列最近 30 张：封面是"这个家的门面"，用户几乎一定从最近的合照里挑。
     * 一次拉全相册会让这个区块比整个页面还长，而它只是改名的附带功能。
     */
    async onPickCover() {
        if (this.data.coverPicking) {
            this.setData({ coverPicking: false });
            return;
        }
        this.setData({ coverPicking: true, coverCandidates: [] });
        try {
            const page = await api.albumImages(this.data.familyId, { limit: 30 });
            const images = (page && page.images) || [];
            this.setData({
                coverCandidates: images.map((item) => ({
                    fileId: item.fileId,
                    src: api.mediaUrl(item.url),
                })),
            });
        } catch (error) {
            this.setData({ coverPicking: false });
            wx.showToast({ title: error.message || '相册加载失败', icon: 'none' });
        }
    },

    onChooseCover(event) {
        const fileId = Number(event.currentTarget.dataset.fileId);
        const found = this.data.coverCandidates.find((item) => item.fileId === fileId);
        if (!found) {
            return;
        }
        this.setData({ pickedCoverId: found.fileId, pickedCoverUrl: found.src });
    },

    /**
     * 从手机相册 / 拍照上传，和"从家庭相册挑"是两条并列的入口。
     *
     * 上传成功只把新图设为当前草稿，真正生效仍点「保存」——名字与封面是同一张表单的
     * 整包提交，不能点一下就半路写库。服务端保存时会同步审这张新图，没过就整包不保存。
     * 隐私授权必须在 chooseMedia 之前：先同意再选图，免得选完才弹协议被打断。
     */
    async onUploadCover() {
        if (this.data.coverUploading || !this.data.canEditProfile) {
            return;
        }
        try {
            await privacy.ensure();
        } catch (err) {
            privacy.explain(err);
            return;
        }

        let picked;
        try {
            picked = await chooseOneImage();
        } catch (err) {
            if (!privacy.isCancel(err)) {
                if (privacy.isPrivacyError(err)) {
                    privacy.explain(err);
                } else {
                    wx.showToast({ title: '打开相册失败，请重试', icon: 'none' });
                }
            }
            return;
        }
        if (!picked || !picked.tempFilePath) {
            return;
        }

        this.setData({ coverUploading: true });
        wx.showLoading({ title: '上传中', mask: true });
        try {
            // 压缩图也可能超 20MB（极少见）：先兜一道，压不下来就提示不上传
            const prepared = await image.ensureUploadSize(picked.tempFilePath, picked.size);
            if (!prepared.ok) {
                throw { code: 1016, message: '图片超过 20MB，无法上传' };
            }
            const result = await api.uploadImage(this.data.familyId, prepared.filePath, 'profile');
            this.setData({
                pickedCoverId: result.fileId,
                pickedCoverUrl: api.mediaUrl(result.url),
                coverPicking: false,
                coverUploading: false,
            });
            wx.showToast({ title: '已上传，点保存生效', icon: 'none' });
        } catch (err) {
            this.setData({ coverUploading: false });
            wx.showToast({ title: uploadImageErrorText(err), icon: 'none' });
        } finally {
            wx.hideLoading();
        }
    },

    /** 清除封面：pickedCoverId=null 在 PUT 里就是"清空"，不需要单独的接口 */
    onClearCover() {
        this.setData({ pickedCoverId: null, pickedCoverUrl: '' });
    },

    async onSaveProfile() {
        const { familyId, nameInput, pickedCoverId, saving, coverUploading } = this.data;
        if (saving || coverUploading) {
            return;
        }
        const name = (nameInput || '').trim();
        if (!name) {
            wx.showToast({ title: '请填写家庭名称', icon: 'none' });
            return;
        }
        if (name.length > 20) {
            wx.showToast({ title: '家庭名称最多 20 个字', icon: 'none' });
            return;
        }

        this.setData({ saving: true });
        wx.showLoading({ title: '保存中', mask: true });
        try {
            // 整包提交：只传 name 会把封面清掉，所以两个字段每次都带上
            const profile = await api.updateFamily(familyId, { name, coverFileId: pickedCoverId });
            wx.hideLoading();
            this.setData({
                editing: false,
                coverPicking: false,
                saving: false,
                familyName: profile.name,
                nameInput: profile.name,
                coverUrl: profile.coverUrl ? api.mediaUrl(profile.coverUrl) : '',
                coverFileId: profile.coverFileId == null ? null : profile.coverFileId,
            });
            wx.showToast({ title: '已保存', icon: 'success' });
        } catch (error) {
            wx.hideLoading();
            this.setData({ saving: false });
            wx.showToast({ title: readableError(error), icon: 'none' });
            if (error && [3012, 5009, 4004].includes(error.code)) {
                // 家庭状态变了（被申请删除/已删）：重拉一次，编辑区会自己收起来
                this.setData({ editing: false });
                await this.load();
            }
        }
    },

    // ---------------------------------------------------------------- 倒计时

    /**
     * 起停定时器。
     *
     * 只在 frozen 时跑：其他状态倒计时没有意义，白跑一个每秒醒来的定时器。
     * 到 0 就停，并把 `canConfirm` 打开——服务端此刻也会允许确认，两边口径一致。
     */
    syncCountdown() {
        this.stopCountdown();
        if (this.data.status !== 'frozen' || this.data.remainingSeconds <= 0) {
            return;
        }
        this.timer = setInterval(() => this.tick(), 1000);
    },

    /** 每秒拨一格。不急着重拉接口：7 天的倒计时差 1 秒没有任何影响。 */
    tick() {
        const remaining = this.data.remainingSeconds - 1;
        if (remaining <= 0) {
            this.stopCountdown();
            this.setData({
                remainingSeconds: 0,
                canConfirm: true,
                countdownText: '冷静期已结束，现在可以确认删除',
            });
            return;
        }
        this.setData({
            remainingSeconds: remaining,
            countdownText: countdownText({
                remainingSeconds: remaining,
                emptyFamily: this.data.emptyFamily,
            }),
        });
    },

    stopCountdown() {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    },

    // ---------------------------------------------------------------- 转让

    onTransfer() {
        const { candidates, familyId } = this.data;
        if (this.working) {
            return;
        }
        if (candidates.length === 0) {
            wx.showModal({
                title: '没有可转让的人',
                content: '只能转给家里的家长。先邀请一位家人加入并设为家长，再来转让。'
                    + '如果家里只有你和小孩，只能删除家庭。',
                showCancel: false,
            });
            return;
        }

        wx.showActionSheet({
            itemList: candidates.map((item) => item.displayName),
            success: (result) => {
                const target = candidates[result.tapIndex];
                if (target) {
                    this.confirmTransfer(familyId, target);
                }
            },
        });
    },

    /**
     * 二次确认。文案必须写清"你会失去什么"——转让是 owner 身份整体转移，
     * 转完之后他自己也撤销不了、删不了这个家庭了。
     */
    confirmTransfer(familyId, target) {
        wx.showModal({
            title: `把家庭转给${target.displayName}？`,
            content: '转让后你会变成家长，不能再管理成员、修改设置或删除家庭。'
                + '这个操作不能自己撤回，只能由对方再转回给你。',
            confirmText: '转让',
            confirmColor: '#e05a5a',
            success: async (result) => {
                if (!result.confirm) {
                    return;
                }
                this.working = true;
                wx.showLoading({ title: '转让中', mask: true });
                try {
                    await api.transferOwnership(familyId, target.memberId);
                    wx.hideLoading();
                    wx.showToast({ title: '已转让', icon: 'none' });
                    // 角色变了，整页重拉：isOwner 会变 false，转让/删除入口随之消失
                    await this.load();
                } catch (error) {
                    wx.hideLoading();
                    wx.showToast({ title: readableError(error), icon: 'none' });
                    // 3011/1023/4008 都说明本地数据旧了，重拉一次比让用户自己退出去再进好
                    if (error && [3011, 1023, 4008, 5009].includes(error.code)) {
                        await this.load();
                    }
                } finally {
                    this.working = false;
                }
            },
        });
    },

    // ---------------------------------------------------------------- 申请删除

    onRequestDelete() {
        if (this.working) {
            return;
        }
        // editable 的输入框是小程序里唯一的"打字确认"，用它比再套一层页面轻
        wx.showModal({
            title: '删除这个家庭？',
            editable: true,
            placeholderText: `输入「${this.data.familyName}」以确认`,
            confirmText: '申请删除',
            confirmColor: '#e05a5a',
            success: async (result) => {
                if (!result.confirm) {
                    return;
                }
                this.submitDeleteRequest(result.content);
            },
        });
    },

    async submitDeleteRequest(typed) {
        const name = (typed || '').trim();
        if (!name) {
            wx.showToast({ title: '请先输入家庭名称', icon: 'none' });
            return;
        }
        if (name !== this.data.familyName) {
            // 本地先拦一道只是为了让提示更快，服务端仍然会判（400/1022）
            wx.showToast({ title: '家庭名称不一致', icon: 'none' });
            return;
        }

        this.working = true;
        wx.showLoading({ title: '提交中', mask: true });
        try {
            const deletion = await api.requestDeleteFamily(this.data.familyId, name);
            wx.hideLoading();
            wx.showToast({ title: '已进入冷静期', icon: 'none' });
            this.applyDeletion(deletion);
        } catch (error) {
            wx.hideLoading();
            wx.showToast({ title: readableError(error), icon: 'none' });
        } finally {
            this.working = false;
        }
    },

    // ---------------------------------------------------------------- 撤销 / 确认

    onCancelDelete() {
        if (this.working) {
            return;
        }
        wx.showModal({
            title: '撤销删除？',
            content: '家庭会恢复正常使用。之前被撤销的邀请不会自动恢复，需要重新邀请。',
            confirmText: '撤销删除',
            success: async (result) => {
                if (!result.confirm) {
                    return;
                }
                this.working = true;
                wx.showLoading({ title: '处理中', mask: true });
                try {
                    const deletion = await api.cancelDeleteFamily(this.data.familyId);
                    wx.hideLoading();
                    wx.showToast({ title: '已撤销', icon: 'none' });
                    this.applyDeletion(deletion);
                } catch (error) {
                    wx.hideLoading();
                    wx.showToast({ title: readableError(error), icon: 'none' });
                } finally {
                    this.working = false;
                }
            },
        });
    },

    onConfirmDelete() {
        if (this.working || !this.data.canConfirm) {
            return;
        }
        wx.showModal({
            title: '永久删除这个家庭？',
            // 说清"删了就真没了"：这一步之后成员立刻失去访问权，数据由后台逐批清
            content: '所有日记、图片和宝宝档案都会被删除，家人都将立刻无法访问。此操作不可恢复。',
            confirmText: '永久删除',
            confirmColor: '#e05a5a',
            success: async (result) => {
                if (!result.confirm) {
                    return;
                }
                this.working = true;
                wx.showLoading({ title: '删除中', mask: true });
                try {
                    await api.confirmDeleteFamily(this.data.familyId);
                    wx.hideLoading();
                    this.stopCountdown();
                    wx.showModal({
                        title: '家庭已删除',
                        content: '家人已经看不到这个家庭了，数据会在后台陆续清理完毕。',
                        showCancel: false,
                        success: () => {
                            // 这个家庭已经不在任何人的列表里，只能回首页重新选
                            wx.reLaunch({ url: '/pages/index/index' });
                        },
                    });
                } catch (error) {
                    wx.hideLoading();
                    wx.showToast({ title: readableError(error), icon: 'none' });
                    if (error && [3013, 5009, 4004].includes(error.code)) {
                        // 3013 未到期（本地倒计时算早了）、5009 状态变了、4004 已经不在家庭里
                        await this.load();
                    }
                } finally {
                    this.working = false;
                }
            },
        });
    },

    /** 三个写操作返回的是同一个形状，统一用它刷新页面，避免三处各写一遍映射 */
    applyDeletion(deletion) {
        this.setData({
            status: deletion.status,
            remainingSeconds: deletion.remainingSeconds || 0,
            canCancel: Boolean(deletion.canCancel),
            canConfirm: Boolean(deletion.canConfirm),
            emptyFamily: Boolean(deletion.emptyFamily),
            countdownText: countdownText(deletion),
        });
        this.syncCountdown();
    },

    onOpenSwitches() {
        wx.navigateTo({ url: `/pages/role-permissions/role-permissions?familyId=${this.data.familyId}` });
    },
});

/**
 * 倒计时文案。
 *
 * 三种情况分开说：空家庭（跳过冷静期，不该显示"还剩 0 天"）、已到期、还没到期。
 * 还没到期时只显示到"天 + 小时"：秒级数字每秒跳一次，除了让人焦虑没有任何信息量，
 * 而真正需要精度的"什么时候能点"只有到期那一刻。
 *
 * 导出是为了让自测脚本能直接验这五个分支，不必 mount 一个页面再等 7 天。
 */
function countdownText(deletion) {
    if (!deletion || deletion.status !== 'frozen') {
        return '';
    }
    const remaining = deletion.remainingSeconds || 0;
    if (remaining <= 0) {
        return deletion.emptyFamily
            ? '这个家庭没有内容，可以立即删除'
            : '冷静期已结束，现在可以确认删除';
    }
    const days = Math.floor(remaining / 86400);
    const hours = Math.floor((remaining % 86400) / 3600);
    if (days > 0) {
        return `还剩 ${days} 天 ${hours} 小时`;
    }
    const minutes = Math.floor((remaining % 3600) / 60);
    return hours > 0 ? `还剩 ${hours} 小时 ${minutes} 分钟` : `还剩 ${minutes} 分钟`;
}

function readableError(error) {
    const code = error && error.code;
    if (code === 4004) {
        return '你已不在这个家庭里';
    }
    if (code === 3011) {
        return '只能转让给家长，不能转给小孩';
    }
    if (code === 3012) {
        return '该家庭已申请删除，请先撤销';
    }
    if (code === 1028) {
        return '封面图片已失效，请重新选一张';
    }
    if (code === 1048) {
        return '封面图片未通过审核，请换一张';
    }
    if (code === 1049) {
        return '封面图片审核暂未出结果，请稍后再试';
    }
    if (code === 6005) {
        return '今日图片审核次数已用完，请明天再换封面';
    }
    if (code === 3013) {
        return '冷静期还没结束';
    }
    if (code === 5009) {
        return '家庭状态已变更，请刷新后重试';
    }
    return (error && error.message) || '网络不太顺，请重试';
}

module.exports = { countdownText };
