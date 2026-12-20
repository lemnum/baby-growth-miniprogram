const api = require('../../utils/api');
const privacy = require('../../utils/privacy');
const { focusStyle, chooseImages, ensureUploadSize } = require('../../utils/image');

/**
 * 首页头图的宽高比：hero 高 520rpx、宽 = 屏宽（750rpx 设计宽）→ 750:520。
 * 背景取景框用同一比例，框里看到的就是首页会显示的那一块。
 */
const HERO_ASPECT = 750 / 520;
/** 取景框允许的最大放大倍率：再大就是马赛克，没有意义 */
const MAX_ZOOM = 4;

/**
 * 上传图片失败的文案。这里不复用发布页的映射：3007 在发布页是"没发日记权限"，
 * 在档案页其实是"没有图片上传权限"，两句话不能混用。
 */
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

/** 选一张本地图片：count 固定 1，拍一张或从相册挑一张都由微信弹层决定。（头像/背景固定压缩图） */
function chooseOneImage() {
    return chooseImages({ count: 1, original: false })
        .then((files) => files[0] || null);
}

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
 * - **没有 canEdit 时这一页是纯只读**：换头像/背景、家人称谓两块整条不画，
 *   只留输入框置灰 + 一行"创建者关闭了…"说明。留一个可点的写入口（比如称谓语）比藏起来更糟：
 *   点下去会把整页刷回编辑态，用户会以为权限其实开着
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
        /**
         * 我是不是这个家庭的创建者。
         *
         * 服务端详情没有单独一位，从 `relations` 里自己那一行的 `isOwner` 推：
         * 创建者必然是成员，这一行一定存在。不用 `canDelete` 顶替——待删除期间它为 false，
         * 会把创建者误判成普通成员，称谓区跟着消失。
         */
        isOwner: false,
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
        avatarStyle: '',
        backgroundFileId: null,
        backgroundUrl: '',
        backgroundStyle: '',
        /** 显示焦点（0..1）：图完整保留，只记展示哪一块；换图时重置为 0.5 */
        avatarFocusX: 0.5,
        avatarFocusY: 0.5,
        backgroundFocusX: 0.5,
        backgroundFocusY: 0.5,
        /** 显示倍率（相对 cover 铺满 = 1）：换图时重置为 1 */
        avatarZoom: 1,
        backgroundZoom: 1,
        /** null 关闭；'avatar' | 'background' 打开对应选图弹层 */
        imagePicker: null,
        imageCandidates: [],
        /** 本地图片上传中：禁止重复点，也不让弹层被误关 */
        imageUploading: false,
        /**
         * 取景框弹层：选完图后调整展示区。focusTarget = 'avatar' | 'background'
         * 框的比例就是展示比例（头像 1:1、背景同首页头图），框里的样子就是最终效果。
         */
        focusTarget: null,
        focusX: 0.5,
        focusY: 0.5,
        focusZoom: 1,
        focusPreviewUrl: '',
        /** 取景框几何（px）：框宽高、框顶、图片基准尺寸（cover 铺满那档）、图片位移 */
        focusWinW: 0,
        focusWinH: 0,
        focusWinTop: 0,
        focusBaseW: 0,
        focusBaseH: 0,
        focusImgX: 0,
        focusImgY: 0,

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
        const relations = (detail.relations || []).map((item) => ({
            memberId: item.memberId,
            // 建号时 nickname 是空串，给个兜底称呼；不暴露 userId
            name: item.nickname || (item.mine ? '我' : '家人'),
            role: item.role,
            relation: item.relation || '',
            mine: item.mine,
            isOwner: !!item.isOwner,
            editable: item.editable,
            // 创建者那一行看 isOwner；其余按 roleCode 翻中文。
            // role 对非创建者是 null（服务端只回给创建者），这时不画标签。
            roleText: item.isOwner ? '创建者' : ROLE_TEXTS[item.role] || '',
        }));
        this.setData({
            state: 'ready',
            errorText: '',
            name: detail.name,
            nameText: detail.name + (detail.pendingDelete ? '（删除中）' : ''),
            genderIndex: genderIndexOf(detail.gender),
            birthday: detail.birthday,
            isOwner: relations.some((item) => item.mine && item.isOwner),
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
            avatarStyle: focusStyle(detail.avatarUrl ? api.mediaUrl(detail.avatarUrl) : '',
                detail.avatarFocusX, detail.avatarFocusY, detail.avatarZoom),
            avatarFocusX: detail.avatarFocusX == null ? 0.5 : detail.avatarFocusX,
            avatarFocusY: detail.avatarFocusY == null ? 0.5 : detail.avatarFocusY,
            avatarZoom: detail.avatarZoom == null ? 1 : detail.avatarZoom,
            backgroundFileId: detail.backgroundFileId == null ? null : detail.backgroundFileId,
            backgroundUrl: detail.backgroundUrl ? api.mediaUrl(detail.backgroundUrl) : '',
            backgroundStyle: focusStyle(detail.backgroundUrl ? api.mediaUrl(detail.backgroundUrl) : '',
                detail.backgroundFocusX, detail.backgroundFocusY, detail.backgroundZoom),
            backgroundFocusX: detail.backgroundFocusX == null ? 0.5 : detail.backgroundFocusX,
            backgroundFocusY: detail.backgroundFocusY == null ? 0.5 : detail.backgroundFocusY,
            backgroundZoom: detail.backgroundZoom == null ? 1 : detail.backgroundZoom,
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
        // 头像本身还挂着 bindtap（换入口在 hided 的 image-actions 里），只读时点它也要说清楚
        if (this.data.editing && !this.data.canEdit) {
            wx.showToast({ title: '创建者关闭了编辑宝宝档案的权限', icon: 'none' });
            return;
        }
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
        if (this.data.imageUploading) {
            return;
        }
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
            ? { avatarFileId: found.fileId, avatarUrl: found.src, avatarFocusX: 0.5, avatarFocusY: 0.5,
                avatarZoom: 1, avatarStyle: focusStyle(found.src, 0.5, 0.5, 1),
                imagePicker: null, imageCandidates: [] }
            : { backgroundFileId: found.fileId, backgroundUrl: found.src,
                backgroundFocusX: 0.5, backgroundFocusY: 0.5, backgroundZoom: 1,
                backgroundStyle: focusStyle(found.src, 0.5, 0.5, 1),
                imagePicker: null, imageCandidates: [] });
        // 和手机上传一样进焦点选择：两条路径体验统一
        this.openFocusPicker(isAvatar ? 'avatar' : 'background', found.src, true);
    },

    /**
     * 从手机相册 / 拍照上传，和"从家庭相册挑"是两条并列的入口。
     *
     * 上传成功只把新图设为当前草稿，真正生效仍点页面底部的「保存」——
     * 头像/背景与姓名是同一张表单的整包提交，不能点一下就半路写库。
     * 隐私授权必须在 chooseMedia 之前：先同意再选图，免得选完才弹协议被打断。
     */
    async onUploadImage() {
        if (this.data.imageUploading || !this.data.imagePicker) {
            return;
        }
        if (this.data.pendingDelete) {
            wx.showToast({ title: '删除中只能查看，不能换图片', icon: 'none' });
            return;
        }
        const target = this.data.imagePicker;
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

        // 用户可能在上传期间切到另一张候选图；仍按点上传时的目标回填，避免张冠李戴。
        // 原图整张上传，不裁剪——展示哪块由后面的焦点选择决定。
        this.setData({ imageUploading: true });
        wx.showLoading({ title: '上传中', mask: true });
        let errorText = '';
        let uploaded;
        try {
            // 压缩图也可能超 20MB（极少见）：先兜一道，压不下来就提示不上传
            const prepared = await ensureUploadSize(picked.tempFilePath, picked.size);
            if (!prepared.ok) {
                throw { code: 1016, message: '图片超过 20MB，无法上传' };
            }
            uploaded = await api.uploadImage(this.data.familyId, prepared.filePath, 'profile');
        } catch (err) {
            errorText = uploadImageErrorText(err);
            this.setData({ imageUploading: false });
        } finally {
            // 必须先收 loading 再弹 toast：两者共用浮层，否则只看到转圈消失
            wx.hideLoading();
        }
        if (errorText) {
            wx.showToast({ title: errorText, icon: 'none' });
            return;
        }
        const url = api.mediaUrl(uploaded.url);
        const patch = { imagePicker: null, imageCandidates: [], imageUploading: false };
        if (target === 'avatar') {
            patch.avatarFileId = uploaded.fileId;
            patch.avatarUrl = url;
            patch.avatarFocusX = 0.5;
            patch.avatarFocusY = 0.5;
            patch.avatarZoom = 1;
            patch.avatarStyle = focusStyle(url, 0.5, 0.5, 1);
        } else {
            patch.backgroundFileId = uploaded.fileId;
            patch.backgroundUrl = url;
            patch.backgroundFocusX = 0.5;
            patch.backgroundFocusY = 0.5;
            patch.backgroundZoom = 1;
            patch.backgroundStyle = focusStyle(url, 0.5, 0.5, 1);
        }
        this.setData(patch);
        // 上传成功立刻进全屏焦点选择：新图默认居中，让用户拖到想展示的位置
        this.openFocusPicker(target, url, true);
    },

    /**
     * 打开取景框。reset=true 是刚换新图（焦点回居中、倍率回 1），false 是给现有图重调。
     *
     * 框的比例就是最终展示比例（头像 1:1，背景同首页头图 750:520），
     * 所以框里看到的就是首页/相册里会显示的那一块——所见即所得。
     * 图片先按 cover 铺满框作为倍率 1 的基准，再叠加 transform 缩放；
     * 用户拖动/双指改变的是图片在框内的位移与倍率，完成时换算回 (焦点, 倍率) 存库。
     */
    openFocusPicker(target, url, reset) {
        const isAvatar = target === 'avatar';
        if (reset) {
            this.setData(isAvatar
                ? { avatarFocusX: 0.5, avatarFocusY: 0.5, avatarZoom: 1,
                    avatarStyle: focusStyle(url, 0.5, 0.5, 1) }
                : { backgroundFocusX: 0.5, backgroundFocusY: 0.5, backgroundZoom: 1,
                    backgroundStyle: focusStyle(url, 0.5, 0.5, 1) });
        }

        let win;
        try {
            win = wx.getWindowInfo();
        } catch (err) {
            win = wx.getSystemInfoSync();
        }
        const winW = (win && win.windowWidth) || 375;
        const winH = (win && win.windowHeight) || 667;
        // 背景框和首页头图同比例；头像框正方形
        const boxH = isAvatar ? winW : winW / HERO_ASPECT;

        this.setData({
            focusTarget: target,
            focusX: isAvatar ? this.data.avatarFocusX : this.data.backgroundFocusX,
            focusY: isAvatar ? this.data.avatarFocusY : this.data.backgroundFocusY,
            focusZoom: isAvatar ? this.data.avatarZoom : this.data.backgroundZoom,
            focusPreviewUrl: url,
            focusWinW: winW,
            focusWinH: boxH,
            focusWinTop: Math.max(0, (winH - boxH) / 2),
            focusBaseW: 0,
            focusBaseH: 0,
            focusImgX: 0,
            focusImgY: 0,
        });
        this.focusGesture = null;
        // 原始尺寸用来算 cover 基准尺寸；拿不到（域名未配置等）就给兜底比例，
        // 保证拖动仍有反馈，不会整个弹层变成拖不动。
        wx.getImageInfo({
            src: url,
            success: (res) => {
                if (this.data.focusPreviewUrl !== url) {
                    return;
                }
                if (res.width > 0 && res.height > 0) {
                    this.applyFocusBase(res.width, res.height);
                } else {
                    this.applyFocusBase(isAvatar ? 1000 : 1440, 1000);
                }
            },
            fail: () => {
                if (this.data.focusPreviewUrl === url) {
                    this.applyFocusBase(isAvatar ? 1000 : 1440, 1000);
                }
            },
        });
    },

    /** 用图片原始尺寸算出 cover 基准尺寸，并把已存的焦点/倍率还原成图片位移 */
    applyFocusBase(iw, ih) {
        const winW = this.data.focusWinW;
        const winH = this.data.focusWinH;
        if (!winW || !winH) {
            return;
        }
        const cover = Math.max(winW / iw, winH / ih);
        const baseW = iw * cover;
        const baseH = ih * cover;
        const z = this.data.focusZoom;
        this.setData({
            focusBaseW: baseW,
            focusBaseH: baseH,
            // 焦点 p 的含义是"图片可移动余量里的百分比"：位移 = -p × 余量
            focusImgX: this.clampPan(-this.data.focusX * (baseW * z - winW), baseW * z - winW),
            focusImgY: this.clampPan(-this.data.focusY * (baseH * z - winH), baseH * z - winH),
        });
    },

    /** 图片位移夹在 [-余量, 0]：必须始终盖满取景框，不能露底 */
    clampPan(value, range) {
        if (!(range > 0)) {
            return 0;
        }
        return Math.max(-range, Math.min(0, value));
    },

    /** 给已选的图重新调展示位置：沿用当前焦点和倍率，不重置 */
    onAdjustFocus(e) {
        if (this.data.pendingDelete || (this.data.editing && !this.data.canEdit)) {
            return;
        }
        const target = e.currentTarget.dataset.target;
        const isAvatar = target === 'avatar';
        const url = isAvatar ? this.data.avatarUrl : this.data.backgroundUrl;
        if (!url) {
            return;
        }
        // 入口可能在选图弹层里：先把弹层收掉，别让两层浮层叠在一起
        this.setData({ imagePicker: null, imageCandidates: [] });
        this.openFocusPicker(target, url, false);
    },

    /**
     * 记下手势基准：单指记起点与起始位移，双指记距离、倍率、
     * 以及两指中点对应的"图片基准坐标"（缩放时让这一点留在指下方）。
     */
    beginFocusGesture(touches) {
        const baseW = this.data.focusBaseW;
        const baseH = this.data.focusBaseH;
        if (!baseW || !baseH || !touches.length) {
            this.focusGesture = null;
            return;
        }
        const z = this.data.focusZoom;
        if (touches.length >= 2) {
            const a = touches[0];
            const b = touches[1];
            const mx = (a.clientX + b.clientX) / 2;
            const my = (a.clientY + b.clientY) / 2;
            this.focusGesture = {
                mode: 'pinch',
                dist: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
                zoom: z,
                u: (mx - this.data.focusImgX) / z,
                v: (my - this.data.focusWinTop - this.data.focusImgY) / z,
            };
            return;
        }
        this.focusGesture = {
            mode: 'drag',
            cx: touches[0].clientX,
            cy: touches[0].clientY,
            tx: this.data.focusImgX,
            ty: this.data.focusImgY,
        };
    },

    onFocusStart(e) {
        this.beginFocusGesture(e.touches || []);
    },

    /**
     * 单指：图片跟着手指走（和微信裁剪头像同一手感）。
     * 双指：按两指距离比缩放，同时跟着两指中点平移——缩放时想看的细节不会跑掉。
     */
    onFocusMove(e) {
        const touches = e.touches || [];
        const g = this.focusGesture;
        if (!g || !touches.length || !this.data.focusBaseW) {
            return;
        }
        // 中途加指 / 松掉一指：以当前状态重建基准，避免图片突然跳一下
        if ((touches.length >= 2) !== (g.mode === 'pinch')) {
            this.beginFocusGesture(touches);
            return;
        }

        const winW = this.data.focusWinW;
        const winH = this.data.focusWinH;
        const baseW = this.data.focusBaseW;
        const baseH = this.data.focusBaseH;

        if (g.mode === 'drag') {
            const touch = touches[0];
            this.setData({
                focusImgX: this.clampPan(g.tx + (touch.clientX - g.cx), baseW * this.data.focusZoom - winW),
                focusImgY: this.clampPan(g.ty + (touch.clientY - g.cy), baseH * this.data.focusZoom - winH),
            });
            return;
        }

        const a = touches[0];
        const b = touches[1];
        const dist = Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY));
        const z = Math.max(1, Math.min(MAX_ZOOM, g.zoom * dist / g.dist));
        const mx = (a.clientX + b.clientX) / 2;
        const my = (a.clientY + b.clientY) / 2;
        this.setData({
            focusZoom: z,
            focusImgX: this.clampPan(mx - g.u * z, baseW * z - winW),
            focusImgY: this.clampPan(my - this.data.focusWinTop - g.v * z, baseH * z - winH),
        });
    },

    onFocusEnd() {
        this.focusGesture = null;
    },

    /** 取消：保留已换的图，只放弃这次位置/倍率调整 */
    onCancelFocus() {
        this.setData({ focusTarget: null, focusPreviewUrl: '', focusBaseW: 0, focusBaseH: 0 });
        this.focusGesture = null;
    },

    /** 完成：把取景框里的位移/倍率换算回 (焦点, 倍率)，重算展示 style，关弹层 */
    onConfirmFocus() {
        const target = this.data.focusTarget;
        if (!target) {
            return;
        }
        const z = this.data.focusZoom;
        const rangeX = this.data.focusBaseW * z - this.data.focusWinW;
        const rangeY = this.data.focusBaseH * z - this.data.focusWinH;
        // 图片在该轴上本来就没有余量（同比且未放大）时，焦点取不取值都一样，保持居中
        const fx = rangeX > 0.5 ? -this.data.focusImgX / rangeX : 0.5;
        const fy = rangeY > 0.5 ? -this.data.focusImgY / rangeY : 0.5;
        const patch = {
            focusTarget: null,
            focusPreviewUrl: '',
            focusBaseW: 0,
            focusBaseH: 0,
        };
        if (target === 'avatar') {
            patch.avatarFocusX = fx;
            patch.avatarFocusY = fy;
            patch.avatarZoom = z;
            patch.avatarStyle = focusStyle(this.data.avatarUrl, fx, fy, z);
        } else {
            patch.backgroundFocusX = fx;
            patch.backgroundFocusY = fy;
            patch.backgroundZoom = z;
            patch.backgroundStyle = focusStyle(this.data.backgroundUrl, fx, fy, z);
        }
        this.setData(patch);
        this.focusGesture = null;
    },

    onClearImage(e) {
        if (this.data.editing && !this.data.canEdit) {
            return;
        }
        if (this.data.pendingDelete) {
            wx.showToast({ title: '删除中只能查看，不能换图片', icon: 'none' });
            return;
        }
        const target = e.currentTarget.dataset.target;
        this.setData(target === 'avatar'
            ? { avatarFileId: null, avatarUrl: '', avatarStyle: '',
                avatarFocusX: 0.5, avatarFocusY: 0.5, avatarZoom: 1 }
            : { backgroundFileId: null, backgroundUrl: '', backgroundStyle: '',
                backgroundFocusX: 0.5, backgroundFocusY: 0.5, backgroundZoom: 1 });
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
            // 两种方式都会先上传拿到 fileId，这里只是引用它；整包提交时不能漏
            avatarFileId: this.data.avatarFileId,
            backgroundFileId: this.data.backgroundFileId,
            avatarFocusX: this.data.avatarFocusX,
            avatarFocusY: this.data.avatarFocusY,
            avatarZoom: this.data.avatarZoom,
            backgroundFocusX: this.data.backgroundFocusX,
            backgroundFocusY: this.data.backgroundFocusY,
            backgroundZoom: this.data.backgroundZoom,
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
                const created = await api.addChild(familyId, payload);
                // 新增接口只接姓名/性别/生日。选了图就紧接着整包 PUT 一次，
                // 否则用户明明选了头像，保存后却悄悄丢了。
                let imageFailed = false;
                if (created && created.childId && (payload.avatarFileId || payload.backgroundFileId)) {
                    try {
                        await api.updateChild(familyId, created.childId, payload);
                    } catch (imageErr) {
                        imageFailed = true;
                    }
                }
                wx.hideLoading();
                if (imageFailed) {
                    wx.showModal({
                        title: '宝宝已添加',
                        content: '档案保存成功，但图片没保存上。可以进入宝宝档案重新设置。',
                        showCancel: false,
                        success: () => wx.navigateBack(),
                    });
                    return;
                }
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
        if (this.data.editing && (!this.data.canEdit || !this.data.isOwner)) {
            return;
        }
        if (this.data.pendingDelete) {
            wx.showToast({ title: '删除中只能查看，不能改称谓', icon: 'none' });
            return;
        }
        const { memberId, editable, name, relation } = e.currentTarget.dataset;
        if (!editable) {
            wx.showToast({ title: '只有家庭创建者可以设置家人称谓', icon: 'none' });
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
