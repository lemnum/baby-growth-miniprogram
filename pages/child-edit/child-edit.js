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

/** 到期时间只展示日期，不给秒级倒计时：用户要的是"哪天会没"，不是盯着秒表。 */
function purgeDateText(timestamp) {
    if (!timestamp) {
        return '';
    }
    const date = new Date(timestamp);
    return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日`;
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
/**
 * 角色档位的中文名。
 *
 * 只有创建者看得到别人的 `role`（服务端对普通成员置 null），所以这张表只服务于
 * "创建者看自己家的称谓列表"这一个场景。角色名固定不可改（家庭只能改权限，不能改名字），
 * 所以这里可以写死；成员页那边是从 `family_role` 拿的，两处口径不冲突。
 */
const ROLE_TEXTS = {
    parent: '家长',
    relative: '亲友',
    kid: '小孩',
};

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

        /** 待删除：只读 + 头像灰罩 + 名字后缀，创建者还能撤销 */
        pendingDelete: false,
        purgeAt: null,
        purgeText: '',
        canCancelDelete: false,
        cancelling: false,
        /** 展示用名字（待删除时带括号提示），表单里的 name 始终是原名，不能被提交污染 */
        nameText: '',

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
            nameText: detail.name + (detail.pendingDelete ? '（删除中）' : ''),
            genderIndex: genderIndexOf(detail.gender),
            birthday: detail.birthday,
            canEdit: detail.canEdit,
            canDelete: detail.canDelete,
            canUnbind: detail.canUnbind,
            canSetRelation: detail.canSetRelation,
            activeDiaryCount: detail.activeDiaryCount,
            boundAccount: detail.boundAccount,
            pendingDelete: !!detail.pendingDelete,
            purgeAt: detail.purgeAt || null,
            purgeText: purgeDateText(detail.purgeAt),
            canCancelDelete: !!detail.canCancelDelete,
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
                // 创建者那一行看 isOwner；其余按 roleCode 翻中文。
                // role 对非创建者是 null（服务端只回给创建者），这时不画标签。
                roleText: item.isOwner ? '创建者' : ROLE_TEXTS[item.role] || '',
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
        if (this.data.pendingDelete) {
            wx.showToast({ title: '删除中只能查看，不能换图片', icon: 'none' });
            return;
        }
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
        if (this.data.pendingDelete) {
            wx.showToast({ title: '删除中只能查看，不能换图片', icon: 'none' });
            return;
        }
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
     * 申请删除档案：先置待删除，7 天后才真正移出家庭，期间创建者可以撤销。
     *
     * 多一次确认仍然必要：这个决定会影响全家对这个孩子的访问，而且倒计时一旦开始
     * 就不该被"再点一次"重置。有活跃日记时**不藏按钮**，点下去说明原因——
     * 藏起来会被当成"功能没做"。
     */
    onDelete() {
        const { familyId, childId, name, activeDiaryCount, boundAccount, deleting, pendingDelete } = this.data;
        if (deleting || pendingDelete) {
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
            ? '\n\n这个档案已绑定小孩账号，7 天后移除时该账号将看不到任何内容。'
            : '';
        wx.showModal({
            title: '删除宝宝档案',
            content: `确定删除「${name}」吗？档案会先进入 7 天待删除，期间全家只能查看，` +
                '你可以随时撤销；到期后才会真正移除，家人对这个孩子的称谓也会一起删除。' + extra,
            confirmText: '申请删除',
            confirmColor: '#e54d42',
            success: async (res) => {
                if (!res.confirm) {
                    return;
                }
                this.setData({ deleting: true });
                wx.showLoading({ title: '提交中', mask: true });
                try {
                    const detail = await api.deleteChild(familyId, childId);
                    wx.hideLoading();
                    // 不返回列表：本页直接切成只读的"删除中"状态，用户能立刻看到撤销按钮
                    this.apply(detail);
                    wx.showToast({ title: '已进入待删除', icon: 'success' });
                } catch (err) {
                    wx.hideLoading();
                    // 3015 = 拿到的详情已经过期（别人刚发了日记）。如实说，然后重新加载，
                    // 让按钮变成灰的并显示最新条数——比让用户再点一次同样的按钮好
                    if (err.code === 3015 || err.code === 4005) {
                        wx.showModal({ title: '申请失败', content: err.message, showCancel: false });
                        this.load();
                    } else {
                        wx.showToast({ title: err.message || '申请失败', icon: 'none' });
                    }
                } finally {
                    this.setData({ deleting: false });
                }
            },
        });
    },

    /** 撤销删除：只清状态，档案一直都在，不需要"恢复档案"这种说法 */
    async onCancelDelete() {
        const { familyId, childId, canCancelDelete, cancelling } = this.data;
        if (!canCancelDelete || cancelling) {
            return;
        }
        wx.showModal({
            title: '撤销删除',
            content: '撤销后档案恢复正常，7 天倒计时作废。确定撤销吗？',
            confirmText: '撤销',
            success: async (res) => {
                if (!res.confirm) {
                    return;
                }
                this.setData({ cancelling: true });
                wx.showLoading({ title: '撤销中', mask: true });
                try {
                    const detail = await api.cancelChildDelete(familyId, childId);
                    wx.hideLoading();
                    this.apply(detail);
                    wx.showToast({ title: '已撤销', icon: 'success' });
                } catch (err) {
                    wx.hideLoading();
                    if (err.code === 5017 || err.code === 4005) {
                        // 后台刚好清理完或被别人撤过了：以服务器为准重拉
                        this.load();
                    }
                    wx.showToast({ title: err.message || '撤销失败', icon: 'none' });
                } finally {
                    this.setData({ cancelling: false });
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
        if (this.data.pendingDelete) {
            wx.showToast({ title: '删除中只能查看，不能改称谓', icon: 'none' });
            return;
        }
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
