const api = require('../../utils/api');

const GENDERS = [
    { label: '女孩', value: 'female' },
    { label: '男孩', value: 'male' },
    { label: '暂不填写', value: 'unknown' },
];

/**
 * 家人称谓候选。与服务端 ChildProfileService.RELATION_CHOICES 对齐（"本人"由系统写，不给选）。
 * "其他"不等于自由输入：落库成"家人"，避免满屏千奇百怪的称谓。
 */
const RELATION_CHOICES = [
    '爸爸', '妈妈', '爷爷', '奶奶', '外公', '外婆', '哥哥', '姐姐', '弟弟', '妹妹', '其他',
];

function pad(n) {
    return n < 10 ? `0${n}` : `${n}`;
}

function toDateString(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function genderIndexOf(value) {
    const index = GENDERS.findIndex((item) => item.value === value);
    return index < 0 ? 2 : index;
}

/**
 * 宝宝档案页：添加 / 编辑 / 删除 / 家人称谓。
 *
 * 一个页面承担四件事，因为它们在产品上是同一屏（"这个孩子是谁"）：
 * 拆成"编辑页"和"称谓页"会让用户为了改一个称谓先返回再进来。
 *
 * 三个约定：
 * - 添加模式不请求详情（没有 childId），称谓区也不渲染——关系行还不存在
 * - 编辑模式的权限全部来自服务端的 canEdit / canDelete / canSetRelation，
 *   页面不自己拼"是不是创建者"这类判断
 * - 删除按钮在有活跃日记时**不隐藏而是置灰**，旁边写清原因：
 *   藏起来会让用户找不到入口，以为功能没做
 */
Page({
    data: {
        /** false = 添加，true = 编辑 */
        editing: false,
        familyId: null,
        childId: null,

        /** loading | ready | error */
        state: 'ready',
        errorText: '',

        name: '',
        genderLabels: GENDERS.map((item) => item.label),
        genderIndex: 0,
        birthday: '',
        today: '',
        minDate: '',

        /** 服务端算好的权限 */
        canEdit: false,
        canDelete: false,
        /** 只有"创建者 + 档案已绑定 + 家庭未冻结"时才为 true，由服务端算 */
        canUnbind: false,
        canSetRelation: false,
        activeDiaryCount: 0,
        boundAccount: false,

        /** 头像与背景：来自相册已有照片，整包随档案一起提交 */
        avatarFileId: null,
        avatarUrl: '',
        backgroundFileId: null,
        backgroundUrl: '',
        /** null 关闭；'avatar' | 'background' 打开对应选图弹层 */
        imagePicker: null,
        imageCandidates: [],

        /** [{ memberId, name, role, relation, mine, editable }] */
        relations: [],

        /** 称谓候选弹层：null 关闭；{ memberId, name, value } 打开 */
        relationChoices: RELATION_CHOICES,
        relationPicker: null,
        relationSubmitting: false,

        submitting: false,
        deleting: false,
    },

    onLoad(query) {
        const now = new Date();
        const min = new Date(now.getFullYear() - 18, now.getMonth(), now.getDate());
        const childId = query.childId ? Number(query.childId) : null;

        this.setData({
            editing: !!childId,
            familyId: Number(query.familyId),
            childId,
            today: toDateString(now),
            minDate: toDateString(min),
        });

        if (childId) {
            wx.setNavigationBarTitle({ title: '宝宝档案' });
            this.load();
        } else {
            // 添加模式：能不能加由服务端判（只有创建者）。这里不给"保存"提前置灰，
            // 因为前端拿不到开关状态，猜错会让有权限的人点不了。
            this.setData({ canEdit: true, state: 'ready' });
        }
    },

    async load() {
        const { familyId, childId } = this.data;
        try {
            const detail = await api.childDetail(familyId, childId);
            this.apply(detail);
        } catch (err) {
            if (err.isAuth) {
                wx.navigateTo({ url: '/pages/login/login' });
                return;
            }
            if (err.code === 4005) {
                this.setData({ state: 'error', errorText: '这个宝宝档案已被删除' });
                return;
            }
            this.setData({ state: 'error', errorText: err.message || '加载失败' });
        }
    },

    apply(detail) {
        this.setData({
            state: 'ready',
            errorText: '',
            name: detail.name,
            genderIndex: genderIndexOf(detail.gender),
            birthday: detail.birthday,
            canEdit: detail.canEdit,
            canDelete: detail.canDelete,
            canUnbind: detail.canUnbind,
            canSetRelation: detail.canSetRelation,
            activeDiaryCount: detail.activeDiaryCount,
            boundAccount: detail.boundAccount,
            avatarFileId: detail.avatarFileId == null ? null : detail.avatarFileId,
            avatarUrl: detail.avatarUrl ? api.mediaUrl(detail.avatarUrl) : '',
            backgroundFileId: detail.backgroundFileId == null ? null : detail.backgroundFileId,
            backgroundUrl: detail.backgroundUrl ? api.mediaUrl(detail.backgroundUrl) : '',
            relations: (detail.relations || []).map((item) => ({
                memberId: item.memberId,
                // 建号时 nickname 是空串，给个兜底称呼；不暴露 userId
                name: item.nickname || (item.mine ? '我' : '家人'),
                role: item.role,
                relation: item.relation || '',
                mine: item.mine,
                editable: item.editable,
                roleText: item.role === 'owner' ? '创建者'
                    : (item.role === 'kid' ? '小孩' : '家长'),
            })),
        });
    },

    onNameInput(e) {
        this.setData({ name: e.detail.value });
    },

    onGenderChange(e) {
        this.setData({ genderIndex: Number(e.detail.value) });
    },

    onBirthdayChange(e) {
        this.setData({ birthday: e.detail.value });
    },

    /** 展开相册选图。头像与背景共用一条链路，只记当前在改哪一个。 */
    async onPickImage(e) {
        const target = e.currentTarget.dataset.target;
        if (this.data.imagePicker === target) {
            this.setData({ imagePicker: null, imageCandidates: [] });
            return;
        }
        this.setData({ imagePicker: target, imageCandidates: [] });
        try {
            const page = await api.albumImages(this.data.familyId, { limit: 30 });
            const images = (page && page.images) || [];
            this.setData({
                imageCandidates: images.map((item) => ({
                    fileId: item.fileId,
                    src: api.mediaUrl(item.url),
                })),
            });
        } catch (err) {
            this.setData({ imagePicker: null });
            wx.showToast({ title: err.message || '相册加载失败', icon: 'none' });
        }
    },

    onCloseImagePicker() {
        this.setData({ imagePicker: null, imageCandidates: [] });
    },

    onChooseImage(e) {
        const fileId = Number(e.currentTarget.dataset.fileId);
        const found = this.data.imageCandidates.find((item) => item.fileId === fileId);
        if (!found) {
            return;
        }
        const isAvatar = this.data.imagePicker === 'avatar';
        this.setData(isAvatar
            ? { avatarFileId: found.fileId, avatarUrl: found.src, imagePicker: null, imageCandidates: [] }
            : { backgroundFileId: found.fileId, backgroundUrl: found.src, imagePicker: null, imageCandidates: [] });
    },

    onClearImage(e) {
        const target = e.currentTarget.dataset.target;
        this.setData(target === 'avatar'
            ? { avatarFileId: null, avatarUrl: '' }
            : { backgroundFileId: null, backgroundUrl: '' });
    },

    async onSubmit() {
        const { familyId, childId, editing, name, birthday, genderIndex, submitting, canEdit } = this.data;
        if (submitting) {
            return;
        }
        if (editing && !canEdit) {
            wx.showToast({ title: '没有编辑权限', icon: 'none' });
            return;
        }

        const trimmed = name.trim();
        if (!trimmed || trimmed.length > 12) {
            wx.showToast({ title: '姓名需为 1-12 个字', icon: 'none' });
            return;
        }
        if (!birthday) {
            wx.showToast({ title: '请选择宝宝生日', icon: 'none' });
            return;
        }

        const payload = {
            name: trimmed,
            gender: GENDERS[genderIndex].value,
            birthday,
            // 添加模式的图片一定是空（还没选），编辑模式带上当前值——整包语义
            avatarFileId: this.data.avatarFileId,
            backgroundFileId: this.data.backgroundFileId,
        };

        this.setData({ submitting: true });
        wx.showLoading({ title: '保存中', mask: true });
        try {
            if (editing) {
                const detail = await api.updateChild(familyId, childId, payload);
                wx.hideLoading();
                this.apply(detail);
                wx.showToast({ title: '已保存', icon: 'success' });
                setTimeout(() => wx.navigateBack(), 500);
            } else {
                await api.addChild(familyId, payload);
                wx.hideLoading();
                wx.showToast({ title: '已添加', icon: 'success' });
                setTimeout(() => wx.navigateBack(), 500);
            }
        } catch (err) {
            wx.hideLoading();
            if (err.code === 3007 || err.code === 3012) {
                wx.showModal({ title: '无法保存', content: err.message, showCancel: false });
            } else {
                wx.showToast({ title: err.message || '保存失败', icon: 'none' });
            }
        } finally {
            this.setData({ submitting: false });
        }
    },

    /**
     * 删除档案。多一次确认不是啰嗦：它会连带删掉这个孩子的所有称谓，
     * 而且没有恢复入口（档案逻辑删除，没有"恢复档案"接口）。
     *
     * 有活跃日记时**不藏按钮**，点下去说明原因——藏起来会被当成"功能没做"。
     */
    onDelete() {
        const { familyId, childId, name, activeDiaryCount, boundAccount, deleting } = this.data;
        if (deleting) {
            return;
        }
        if (activeDiaryCount > 0) {
            wx.showModal({
                title: '还不能删除',
                content: `「${name}」名下还有 ${activeDiaryCount} 条记录，先删掉这些记录再来删档案。`,
                showCancel: false,
            });
            return;
        }

        const extra = boundAccount
            ? '\n\n这个档案已绑定小孩账号，删除后该账号将看不到任何内容。'
            : '';
        wx.showModal({
            title: '删除宝宝档案',
            content: `确定删除「${name}」吗？家人对这个孩子的称谓也会一起删除。${extra}`,
            confirmText: '删除',
            confirmColor: '#e54d42',
            success: async (res) => {
                if (!res.confirm) {
                    return;
                }
                this.setData({ deleting: true });
                wx.showLoading({ title: '删除中', mask: true });
                try {
                    await api.deleteChild(familyId, childId);
                    wx.hideLoading();
                    wx.showToast({ title: '已删除', icon: 'success' });
                    setTimeout(() => wx.navigateBack(), 500);
                } catch (err) {
                    wx.hideLoading();
                    // 3015 = 拿到的详情已经过期（别人刚发了日记）。如实说，然后重新加载，
                    // 让按钮变成灰的并显示最新条数——比让用户再点一次同样的按钮好
                    if (err.code === 3015 || err.code === 4005) {
                        wx.showModal({ title: '删除失败', content: err.message, showCancel: false });
                        this.load();
                    } else {
                        wx.showToast({ title: err.message || '删除失败', icon: 'none' });
                    }
                } finally {
                    this.setData({ deleting: false });
                }
            },
        });
    },

    /**
     * 解绑小孩账号。
     *
     * 文案必须说清两件事：**对方会被请出家庭**（不是"只是断开关联"）、
     * **他发过的日记还在**（人走了，内容不跟着消失——与移除成员同一口径）。
     *
     * 成功后拿返回的详情整页刷新：`boundAccount` 变 false 之后，这个入口自己就消失了。
     */
    onUnbind() {
        const { familyId, childId, name, canUnbind, deleting } = this.data;
        if (!canUnbind || deleting) {
            return;
        }
        wx.showModal({
            title: '解绑小孩账号？',
            content: `解绑后，绑定「${name}」的那个账号会退出这个家庭，看不到家里的内容。`
                + '他发过的记录会留在家庭里。想再绑回来，需要重新邀请。',
            confirmText: '解绑',
            confirmColor: '#e54d42',
            success: async (res) => {
                if (!res.confirm) {
                    return;
                }
                this.setData({ deleting: true });
                wx.showLoading({ title: '解绑中', mask: true });
                try {
                    const detail = await api.unbindChildAccount(familyId, childId);
                    wx.hideLoading();
                    this.apply(detail);
                    wx.showToast({ title: '已解绑', icon: 'success' });
                } catch (err) {
                    wx.hideLoading();
                    if (err.code === 5010 || err.code === 4005) {
                        // 5010 = 已经被别人解绑过了（或本地数据旧）。当成"已经是想要的状态"，重拉
                        wx.showToast({ title: '这个档案已经没有绑定账号了', icon: 'none' });
                        this.load();
                        return;
                    }
                    if (err.code === 3012) {
                        wx.showToast({ title: '该家庭已申请删除，只能查看', icon: 'none' });
                        this.load();
                        return;
                    }
                    wx.showToast({ title: err.message || '解绑失败', icon: 'none' });
                } finally {
                    this.setData({ deleting: false });
                }
            },
        });
    },

    /**
     * 改称谓：候选里选，不再允许自由输入。
     * 用自建弹层而不是 wx.showActionSheet——后者最多 6 项，放不下 11 个候选。
     */
    onEditRelation(e) {
        const { memberId, editable, name, relation } = e.currentTarget.dataset;
        if (!editable) {
            wx.showToast({ title: '只能改自己的称谓', icon: 'none' });
            return;
        }
        this.setData({
            relationPicker: { memberId: Number(memberId), name, value: relation || '' },
        });
    },

    onCloseRelationPicker() {
        if (this.data.relationSubmitting) {
            return;
        }
        this.setData({ relationPicker: null });
    },

    /** 接住弹层内部的点击，不让冒泡到遮罩把弹层关掉 */
    noopRelation() {
    },

    async onPickRelation(e) {
        const picker = this.data.relationPicker;
        if (!picker || this.data.relationSubmitting) {
            return;
        }
        const picked = e.currentTarget.dataset.value;
        // "其他"是候选按钮，不是自由文本框：落库统一成"家人"
        const value = picked === '其他' ? '家人' : picked;
        this.setData({ relationSubmitting: true });
        try {
            const detail = await api.setChildRelation(
                this.data.familyId, this.data.childId, picker.memberId, value);
            this.apply(detail);
            this.setData({ relationPicker: null });
        } catch (err) {
            if (err.code === 3007) {
                wx.showModal({ title: '无法修改', content: err.message, showCancel: false });
            } else {
                wx.showToast({ title: err.message || '保存失败', icon: 'none' });
            }
        } finally {
            this.setData({ relationSubmitting: false });
        }
    },

    /** 清除称谓：传 null，服务端归一成 NULL（显示"家庭成员"） */
    async onClearRelation() {
        const picker = this.data.relationPicker;
        if (!picker || this.data.relationSubmitting) {
            return;
        }
        this.setData({ relationSubmitting: true });
        try {
            const detail = await api.setChildRelation(
                this.data.familyId, this.data.childId, picker.memberId, null);
            this.apply(detail);
            this.setData({ relationPicker: null });
        } catch (err) {
            wx.showToast({ title: err.message || '保存失败', icon: 'none' });
        } finally {
            this.setData({ relationSubmitting: false });
        }
    },
});
