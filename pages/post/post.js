const api = require('../../utils/api');
const image = require('../../utils/image');
const notify = require('../../utils/notification');
const privacy = require('../../utils/privacy');
const context = require('../../utils/context');
const {
    makeRequestId,
    dateOf,
    timeOf,
    timeIndexOf,
    timeTextOfIndexes,
    composeDateTime,
    timeColumns,
    dayPickerText,
} = require('../../utils/format');

const TITLE_MAX = 60;
const CONTENT_MAX = 2000;
/** 与后端 MAX_IMAGES 对齐。多选的图会被服务端 1011 拒掉，这里是提前拦一层 */
const MAX_IMAGES = 9;

Page({
    data: {
        familyId: null,
        /** 进入页面时带入的当前宝宝（首页 query.childId）；null = 没带入入口宝宝 */
        childId: null,
        childName: '',
        /**
         * 主宝宝：入口宝宝仍在勾选里就一直是它；取消勾选入口宝宝（或没带入入口宝宝）时，
         * 取勾选里家庭顺序第一个（默认宝宝）。提交时放在 childIds[0]（服务端按数组第一个定主归属）
         */
        primaryChildId: null,
        /** 标题栏「写给 谁」：主宝宝在前，其余按家庭顺序顿号连接 */
        childTitle: '',
        /**
         * 同一家庭的宝宝列表：`[{ id, name, checked, selectable }]`。
         * 两个以上才画切换箭头；待删除（pendingDelete）的宝宝不可勾选（服务端会 403/3020）
         */
        children: [],
        childPickerOpen: false,

        title: '',
        content: '',
        titleMax: TITLE_MAX,
        contentMax: CONTENT_MAX,

        /**
         * 这条记录算哪天的：`postDate` 是 picker 的 'YYYY-MM-DD'，`postDateText` 是给人看的
         * （今天 / 昨天 / 6月1日）。`today` 是 end 上限。
         *
         * `postTime` 是 'HH:mm:ss'（本地时区），与 postDate 一起拼出 postTime 毫秒。
         * 默认值是进页面那一刻；没动过就按"现在"提交（不传 postTime，由服务端取 now），
         * 动过才把选中的日子 + 时分秒一起作为 postTime 提交。
         */
        postDate: '',
        postDateText: '',
        postTime: '',
        timeIndex: [],
        timeRange: timeColumns,
        today: '',

        /** 地点：{ name, address, latitude, longitude } 或 null（不标地点） */
        location: null,

        /**
         * 已选图片。每项：{ key, tmpPath, url, fileId, uploading, failed, errorText }
         *
         * `tmpPath` 是本地临时路径，立刻就能显示（上传慢不能让用户干等）；
         * `url` 是服务端返回的站内相对路径，上传成功后才用得上。
         * 只有 `fileId` 存在的那张才算"可提交"。
         */
        images: [],
        maxImages: MAX_IMAGES,
        /** 「上传原图」开关：默认关闭（传压缩图），每次进页面都回默认 */
        uploadOriginal: false,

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
        // 日子默认今天：绝大多数是当场记，只有补录才去点它。
        // 存成 'YYYY-MM-DD' 而不是时间戳——picker 要的就是这个格式，
        // 提交时才换算成毫秒，避免"选完日期还得再存一份时间"两处不同步
        const now = Date.now();
        const today = dateOf(now);
        const initialClock = timeOf(now);
        this.initialClock = initialClock;
        const rawChildId = Number(query.childId);
        // 没带入入口宝宝就是 null：勾选兜底到家庭第一个（默认宝宝），主宝宝也随之是它
        const entryChildId = Number.isFinite(rawChildId) && rawChildId > 0 ? rawChildId : null;
        const childName = query.childName ? decodeURIComponent(query.childName) : '宝宝';
        this.setData({
            familyId: Number(query.familyId),
            childId: entryChildId,
            childName,
            childTitle: childName,
            postDate: today,
            postDateText: dayPickerText(today),
            postTime: initialClock,
            timeIndex: timeIndexOf(initialClock),
            today,
        });
        // 预热通知开关/模板缓存（5 分钟节流）：发布时据此判断要不要顺便补充次数
        notify.refresh().catch(() => {});
        this.loadChildren();
    },

    /**
     * 拉一次宝宝列表，供标题栏的「写给谁」多选。
     *
     * 走 `myFamilies` 而不是让后端为这个页面单开接口：它是登录后首屏已经调过的
     * 那个，多一个专用接口就多一处要同步的契约。失败静默——列表拿不到只是少一个
     * 多选入口，仍可写给当前宝宝，不能因此让人发不出日记。
     */
    async loadChildren() {
        try {
            const data = await api.myFamilies();
            const family = (data.families || []).find((item) => item.familyId === this.data.familyId);
            const raw = (family && family.children) || [];
            const children = raw.map((child) => ({
                id: child.id,
                name: child.name,
                checked: child.id === this.data.childId,
                selectable: !child.pendingDelete,
            }));
            if (children.length === 0) {
                return;
            }
            // 一个都没勾上（比如当前宝宝不在列表里）：兜底勾第一个可选的
            if (!children.some((child) => child.checked)) {
                const first = children.find((child) => child.selectable) || children[0];
                first.checked = true;
            }
            this.applyChildSelection(children);
        } catch (err) {
            this.setData({ children: [] });
        }
    },

    /**
     * 主宝宝：从某个宝宝首页进来时带入的 entry 宝宝只要还在勾选里就一直是主宝宝；
     * 把它取消勾选（或进页面时没带入 entry 宝宝）时，取勾选里家庭顺序第一个（默认宝宝）。
     */
    primaryChildIdOf(children) {
        const checked = children.filter((child) => child.checked);
        if (!checked.length) {
            return null;
        }
        const entry = checked.find((child) => child.id === this.data.childId);
        return (entry || checked[0]).id;
    },

    /** 勾选中的宝宝按「主宝宝在前，其余按家庭顺序」排好 */
    checkedInPrimaryOrder(children) {
        const checked = children.filter((child) => child.checked);
        const primaryId = this.primaryChildIdOf(children);
        const primary = checked.find((child) => child.id === primaryId);
        return primary ? [primary].concat(checked.filter((child) => child.id !== primaryId)) : [];
    },

    applyChildSelection(children) {
        const ordered = this.checkedInPrimaryOrder(children);
        this.setData({
            children,
            primaryChildId: ordered.length ? ordered[0].id : null,
            childTitle: ordered.map((child) => child.name).join('、') || this.data.childName,
        });
    },

    onOpenChildPicker() {
        if (this.data.children.length < 2) {
            return;
        }
        this.setData({ childPickerOpen: true });
    },

    onCloseChildPicker() {
        this.setData({ childPickerOpen: false });
    },

    /**
     * 勾选 / 取消关联宝宝（可多选，弹层不关，点「完成」收起）。
     *
     * 至少保留一个宝宝：一个都不选时服务端是 400/1000，与其发出去再报错不如在这里挡住。
     * 待删除的宝宝不可选（服务端 403/3020）。
     *
     * 注意这里**不再同步 context**：多选没有"当前是哪个宝宝"的单一答案，
     * 返回首页后仍停在原来那个宝宝的列表；若原来那个宝宝没被勾选，提交成功后会把
     * context 切到本次勾选的第一个宝宝，保证刚发的那条能立刻看到。
     */
    onToggleChild(e) {
        const index = Number(e.currentTarget.dataset.index);
        const target = this.data.children[index];
        if (!target || target.selectable === false) {
            return;
        }
        const nextChecked = !target.checked;
        if (!nextChecked && this.data.children.filter((child) => child.checked).length <= 1) {
            wx.showToast({ title: '至少留一个宝宝', icon: 'none' });
            return;
        }
        const children = this.data.children.map((child, i) => (
            i === index ? Object.assign({}, child, { checked: nextChecked }) : child
        ));
        this.applyChildSelection(children);
    },

    /** 提交用的勾选宝宝 id（主宝宝在前，其余按家庭顺序——服务端以 childIds[0] 为主归属）；列表没加载成功就回落当前宝宝 */
    selectedChildIds() {
        const ordered = this.checkedInPrimaryOrder(this.data.children);
        if (ordered.length) {
            return ordered.map((child) => child.id);
        }
        return this.data.childId ? [this.data.childId] : [];
    },

    /** 弹层内容区阻止冒泡：catchtap 必须指向具名方法，空串挡不住点击 */
    noop() {},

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

    // ------------------------------------------------------------------ 日子

    /**
     * 选日子：补录以前的事，或把选错的日期改回来。
     *
     * 时刻独立由 onPickPostTime 选（精确到秒）；这里只管换日期字符串，不碰时间。
     */
    onPickPostDate(e) {
        const postDate = e.detail.value;
        this.setData({ postDate, postDateText: dayPickerText(postDate) });
    },

    /**
     * 选时刻：多列选择器（时 / 分 / 秒），精确到秒。
     *
     * 微信的 `picker mode="time"` 只到分钟，没有秒；要支持时分秒只能自己用
     * multiSelector 三列，并把选中的下标立刻换算成 'HH:mm:ss' 展示。
     */
    onPickPostTime(e) {
        const indexes = (e.detail.value || []).map(Number);
        this.setData({
            timeIndex: indexes,
            postTime: timeTextOfIndexes(indexes),
        });
    },

    // ------------------------------------------------------------------ 地点

    /**
     * 选地点：用微信原生选点（wx.chooseLocation），拿 POI 名称 / 地址 / 经纬度。
     *
     * 不接任何第三方图片或地图图片 API：选点本身不需要 key，详情页点开位置走
     * wx.openLocation（微信内置地图）。地点只存四列，不生成地图缩略图。
     */
    async onChooseLocation() {
        try {
            await privacy.ensure();
        } catch (err) {
            privacy.explain(err, { scene: '定位', items: '位置信息' });
            return;
        }
        wx.chooseLocation({
            success: (res) => {
                const name = String(res.name || '').trim() || String(res.address || '').trim();
                if (!name) {
                    return;
                }
                this.setData({
                    location: {
                        name,
                        address: String(res.address || '').trim(),
                        latitude: res.latitude,
                        longitude: res.longitude,
                    },
                });
            },
            fail: (err) => {
                if (privacy.isCancel(err)) {
                    return;
                }
                const msg = String((err && err.errMsg) || '');
                if (msg.indexOf('auth deny') >= 0 || msg.indexOf('authorize') >= 0) {
                    wx.showModal({
                        title: '需要位置权限',
                        content: '请在设置中允许使用位置信息，用于给日记添加地点。',
                        confirmText: '去设置',
                        success: (r) => {
                            if (r.confirm) {
                                wx.openSetting({});
                            }
                        },
                    });
                    return;
                }
                if (privacy.isPrivacyError(err)) {
                    privacy.explain(err, { scene: '定位', items: '位置信息' });
                    return;
                }
                wx.showToast({ title: '暂时无法选择地点', icon: 'none' });
            },
        });
    },

    onClearLocation() {
        this.setData({ location: null });
    },

    // ------------------------------------------------------------------ 图片

    /**
     * 选图 → 逐张上传。
     *
     * 选完立刻传，而不是等"发表"时再传：9 张图串行传完可能要十几秒，
     * 让用户盯着一个没有进度的转圈是必然的差评点。失败也只影响那一张。
     */
    /** 「上传原图」开关：只影响之后新选的图，已经选好/在传的图不重选 */
    onToggleOriginal(e) {
        this.setData({ uploadOriginal: !!e.detail.value });
    },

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
        let files;
        try {
            // 默认 compressed（压缩图）；仅当用户勾了「上传原图」才要 original 档
            files = await image.chooseImages({ count: left, original: this.data.uploadOriginal });
        } catch (err) {
            // 用户取消不提示；隐私被拒才给出口
            if (!privacy.isCancel(err)) {
                privacy.explain(err);
            }
            return;
        }
        const picked = files.map((file, i) => ({
            key: `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
            tmpPath: file.tempFilePath,
            // 选图时微信报的字节数：上传前判断是否超过 20MB，省一次 getFileInfo
            size: file.size || 0,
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
            // 超过 20MB 先压到上限内；压不下来（格式不支持/降到底仍超）就停在这一张，不发给服务端
            const prepared = await image.ensureUploadSize(target.tmpPath, target.size);
            if (!prepared.ok) {
                this.patchImage(key, {
                    uploading: false,
                    failed: true,
                    fileId: null,
                    errorText: '超过 20MB，无法上传',
                });
                return;
            }
            const result = await api.uploadImage(this.data.familyId, prepared.filePath);
            this.patchImage(key, {
                uploading: false,
                failed: false,
                fileId: result.fileId,
                url: result.url,
                // 自动压过的图用新路径，重试时不必再压一遍
                tmpPath: prepared.filePath,
                size: prepared.size,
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

    /**
     * 调整图片顺序：与前/后一位交换。数组顺序就是提交时的 fileIds 顺序，
     * 第一张会成为时间轴/相册的封面；上传中的图也能调，上传队列按 key 追踪不受影响。
     */
    onMoveImage(e) {
        const index = Number(e.currentTarget.dataset.index);
        const dir = Number(e.currentTarget.dataset.dir);
        const target = index + dir;
        const images = this.data.images.slice();
        if (!Number.isInteger(index) || !Number.isInteger(target)
            || target < 0 || target >= images.length) {
            return;
        }
        const tmp = images[index];
        images[index] = images[target];
        images[target] = tmp;
        this.setData({ images });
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
        const {
            familyId, title, content, images, submitting,
            postDate, today, postTime, location,
        } = this.data;
        if (submitting) {
            return;
        }
        const childIds = this.selectedChildIds();
        if (!childIds.length) {
            wx.showToast({ title: '请选择写给谁', icon: 'none' });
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

        // 没动过日子/时刻 → 不传 postTime，让服务端取 now（此刻才最准）；
        // 动过就按选中的「日子 + 时分秒」拼成毫秒，并提前拦住未来时间（服务端 1012 兜底）
        const changed = Boolean(postDate) && Boolean(postTime)
            && (postDate !== today || postTime !== this.initialClock);
        let postTimeMs;
        if (changed) {
            postTimeMs = composeDateTime(postDate, postTime);
            if (postTimeMs == null) {
                wx.showToast({ title: '发布时间不合法', icon: 'none' });
                return;
            }
            if (postTimeMs > Date.now()) {
                wx.showToast({ title: '发布时间不能晚于当前时间', icon: 'none' });
                return;
            }
        }

        // 发布是用户点击：若推送开关已开，同步拉起订阅授权补充次数。
        // 必须在点击同步栈里发起；先等弹窗处理完再提交，避免弹窗还开着页面就返回上一页
        const accrue = notify.accrueFromAction();
        this.setData({ submitting: true });
        try {
            await accrue;
            wx.showLoading({ title: '发布中', mask: true });
            const result = await api.postDiary(familyId, {
                childIds,
                title: title.trim(),
                content: content.trim(),
                // 顺序即展示顺序：服务端按数组下标写 sort_no，这里不要重排
                fileIds: images.map((item) => item.fileId),
                // 没动过时间不传，让服务端取 now；动过才带「日子 + 时分秒」拼出的毫秒
                ...(postTimeMs ? { postTime: postTimeMs } : {}),
                ...(location ? { location } : {}),
                requestId: this.requestId,
            });
            wx.hideLoading();
            // 首页时间轴按 context 里的宝宝取数：这次没写给原来那个宝宝时，把 context
            // 切到这次的主宝宝（childIds[0]），否则回首页看不到刚发的那条，像是没发出去
            if (childIds.indexOf(this.data.childId) < 0) {
                const primary = this.data.children.find((child) => child.id === childIds[0]);
                context.set({
                    familyId,
                    childId: childIds[0],
                    childName: (primary && primary.name) || this.data.childName,
                });
            }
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
