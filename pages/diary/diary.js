const api = require('../../utils/api');
const emoji = require('../../utils/emoji');
const image = require('../../utils/image');
const notify = require('../../utils/notification');
const privacy = require('../../utils/privacy');
const demo = require('../../utils/demo');
const {
    formatClock,
    formatDateTime,
    dateOf,
    timeOf,
    timeIndexOf,
    timeTextOfIndexes,
    composeDateTime,
    timeColumns,
    dayPickerText,
    ageAt,
} = require('../../utils/format');

const TITLE_MAX = 60;
const CONTENT_MAX = 2000;
const COMMENT_MAX = 200;
/** 与后端 MAX_IMAGES 对齐。多选的图会被服务端 1011 拒掉，这里是提前拦一层 */
const MAX_IMAGES = 9;

/**
 * 「3 天」→「出生 3 天」。
 *
 * 详情页头部是「宝宝名 + 日期 + 年龄」并排，纯「3 天」会被读成「3 天前」；
 * 而「3 个月」不会歧义，不动。只改展示、不动 format.ageAt，其它页的口径不变。
 */
function withBirthPrefix(text) {
    return text && text.indexOf('天') >= 0 ? `出生 ${text}` : text;
}

Page({
    data: {
        /** loading | error | ready | editing | gone */
        state: 'loading',
        errorText: '',

        familyId: null,
        diaryId: null,
        /** 查看视角的宝宝（从哪个宝宝首页点进来的，来自 query.childId）；null = 按主归属算 */
        viewChildId: null,
        /** 关联的全部宝宝名（顿号连接），多宝宝时在头部显示「写给 A、B」 */
        childrenText: '',

        /** 展示用的派生字段（时间串、作者兜底名） */
        diary: null,
        /** 详情页头部：本地 'YYYY年M月D日 HH:mm:ss'（不用"今天/昨天/N天前"） */
        dayText: '',
        /**
         * 这条记录那天宝宝多大（'3 个月' / '12 天' 由 format.ageAt 统一算）。
         * 年龄不落库：拿 childBirthday + postTime 现算，补录半年前的事才不会被写成今天的月龄。
         */
        ageText: '',
        authorText: '',
        /** '' | '审核中' | '未通过' */
        auditBadge: '',
        auditReason: '',
        /** 具体哪几段没过：{ key, label, reason }[]，编辑时直奔那一处 */
        auditIssues: [],

        draftTitle: '',
        draftContent: '',
        /**
         * 编辑态的时间：`draftDate` 是 'YYYY-MM-DD'（日期 picker 值），`draftDateText` 是给人看的；
         * `draftTime` 是 'HH:mm:ss'（三列时刻选择器），`draftTimeIndex` 是它的三列下标。
         * 打开编辑时拍一份 `this.originPostDate` / `this.originPostTime`，保存时只有二者之一变了
         * 才带 postTime——没动却带上时间，等于把"这条算哪个时刻"重新写一遍，出错就是整条挪位。
         */
        draftDate: '',
        draftDateText: '',
        draftTime: '',
        draftTimeIndex: [],
        timeRange: timeColumns,
        /** 编辑态地点：{ name, address, latitude, longitude } 或 null（不标地点） */
        draftLocation: null,
        /** 编辑态关联宝宝：`[{ id, name, checked, selectable }]`，至少勾一个（一条可关联多个宝宝） */
        draftChildren: [],
        /** 编辑态主宝宝 id：原主宝宝仍勾选就保持它，取消勾选后退到查看宝宝 / 家庭顺序第一个 */
        draftPrimaryId: null,
        today: '',
        titleMax: TITLE_MAX,
        contentMax: CONTENT_MAX,
        submitting: false,
        imageCount: 0,
        /** [{ key, src, width, height }]，src 已拼成绝对地址，直接放进 <image> */
        images: [],

        // ---------------------------------------------------------- 编辑态图片
        /**
         * 编辑态的图片格子：{ key, fileId, preview, uploading, failed, errorText, auditStatus }
         *
         * `fileId` 为 null 表示"刚选还没传完"。保存时按数组顺序提交，
         * 所以这个数组**就是**换图后的展示顺序——不要在这里排序。
         */
        editImages: [],
        maxImages: MAX_IMAGES,
        /** 「上传原图」开关：默认关闭（传压缩图），每次进页面都回默认 */
        uploadOriginal: false,

        // ---------------------------------------------------------- 点赞
        /**
         * 单独维护 `liked` / `likeCount` 而不是只读 `diary.likedByMe`：
         * 点赞要"本地先行"（点下去立刻变红，不等网络），乐观更新必须有一个能改的本地副本。
         * 请求回来后用服务端的权威值覆盖——本地算的 `likeCount` 在并发下会偏。
         */
        liked: false,
        likeCount: 0,
        liking: false,

        // ---------------------------------------------------------- 评论
        /** [{ id, authorText, contentText, quoteText, quoteName, mine, canDelete, timeText }] */
        comments: [],
        commentsLoading: false,
        commentsLoaded: false,
        commentDraft: '',
        commentMax: COMMENT_MAX,
        sendingComment: false,
        emojiOpen: false,
        /** 表情分页：一页 8 列 × 3 行，翻页时面板高度不变（见 utils/emoji.js） */
        emojiPages: emoji.PAGES,
        emojiPage: 0,
        /** 引用态：{ id, name, text } 或 null。显示在输入框上方，可取消 */
        quote: null,

        /** 示例模式提示（只读 fixture） */
        demoMode: false,
    },

    /** 正在抽上传队列（不进 data：它只用于拦重复进入循环，不影响渲染） */
    uploadingEdit: false,
    /** 正在生成海报（防止连点生成多张、抢同一个 canvas） */
    generatingPoster: false,
    /** 进编辑态那一刻的图片 id 数组，用来判断"用户到底有没有换图" */
    originFileIds: [],
    /** 进编辑态那一刻的日期与时刻（字符串），用来判断"用户到底有没有改时间" */
    originPostDate: '',
    originPostTime: '',
    /** 进编辑态那一刻的关联宝宝 id 数组，用来判断"有没有改关联" */
    originChildIds: [],

    onLoad(query) {
        this.setData({
            familyId: Number(query.familyId),
            diaryId: Number(query.diaryId),
            viewChildId: query.childId ? Number(query.childId) : null,
            demoMode: demo.isOn(),
        });
        // 只开好友转发，不开朋友圈（产品决策：日记仅家庭内可见，不做公域分享）
        if (typeof wx.showShareMenu === 'function') {
            wx.showShareMenu({ menus: ['shareAppMessage'] });
        }
        // 预热通知开关/模板缓存（5 分钟节流）：点赞/评论时据此判断要不要顺便补充次数
        notify.refresh().catch(() => {});
        this.load();
    },

    /**
     * 转发给家人：卡片标题用日记标题/正文首句，封面用第一张缩略图。
     *
     * 体验版的限制要清楚：只有「体验成员」点开才有权限，非成员会被微信拦在门外。
     * 所以这里不承诺"发给谁都能看"，只做家庭内部的转发。
     */
    onShareAppMessage() {
        // 示例态转发不能带示例家庭/日记 id：对方点开只会 4004，回首页按他自己的身份走
        if (demo.isOn()) {
            return { title: '宝宝成长日记 · 示例模式（虚构内容）', path: '/pages/index/index' };
        }
        const { diary, familyId, diaryId } = this.data;
        if (!diary) {
            return { title: '宝宝成长日记', path: '/pages/index/index' };
        }
        const text = (diary.title || diary.textContent || '').trim();
        const title = text ? text.slice(0, 30) : `${diary.childName || '宝宝'}的成长记录`;
        const first = (diary.images || [])[0];
        const imageUrl = first
            ? api.mediaUrl(first.thumbUrl || first.previewUrl || first.url)
            : '';
        const childSuffix = this.data.viewChildId ? `&childId=${this.data.viewChildId}` : '';
        return {
            title,
            path: `/pages/diary/diary?familyId=${familyId}&diaryId=${diaryId}${childSuffix}`,
            ...(imageUrl ? { imageUrl } : {}),
        };
    },

    /** 未登录统一回登录页，并带上当前日记地址——登录成功后要回到这里，而不是首页 */
    goLogin() {
        const childSuffix = this.data.viewChildId ? `&childId=${this.data.viewChildId}` : '';
        const redirect = `/pages/diary/diary?familyId=${this.data.familyId}&diaryId=${this.data.diaryId}${childSuffix}`;
        wx.navigateTo({ url: `/pages/login/login?redirect=${encodeURIComponent(redirect)}` });
    },

    // ------------------------------------------------------- 成长卡片（海报）

    /**
     * 生成一张可以保存到相册、再发给亲友的成长卡片。
     *
     * 不做公开链接、不做朋友圈：图片离开小程序后就是一张普通图片，
     * 既满足"发给不在家庭里的亲友看"，又不把私密日记暴露成可访问页面。
     */
    onSavePoster() {
        if (demo.isOn()) {
            wx.showToast({ title: demo.MESSAGE, icon: 'none' });
            return;
        }
        if (this.generatingPoster) {
            return;
        }
        this.generatingPoster = true;
        wx.showLoading({ title: '生成中', mask: true });
        this.renderPoster()
            .then((tempPath) => {
                wx.hideLoading();
                return image.saveToAlbum(tempPath, { successText: '成长卡片已保存' });
            })
            .catch((err) => {
                wx.hideLoading();
                if (!privacy.isCancel(err)) {
                    wx.showToast({ title: '生成失败，请重试', icon: 'none' });
                }
            })
            .finally(() => {
                this.generatingPoster = false;
            });
    },

    renderPoster() {
        const diary = this.data.diary;
        if (!diary) {
            return Promise.reject(new Error('日记还没加载'));
        }
        return new Promise((resolve, reject) => {
            wx.createSelectorQuery()
                .select('#poster')
                .fields({ node: true, size: true })
                .exec((res) => {
                    const node = res && res[0] && res[0].node;
                    if (!node) {
                        reject(new Error('画布还没准备好'));
                        return;
                    }
                    this.drawPoster(node, diary).then(resolve).catch(reject);
                });
        });
    },

    async drawPoster(canvas, diary) {
        const W = 750;
        const H = 1100;
        const dpr = (wx.getWindowInfo ? wx.getWindowInfo().pixelRatio : 2) || 2;
        canvas.width = W * dpr;
        canvas.height = H * dpr;
        const ctx = canvas.getContext('2d');
        ctx.scale(dpr, dpr);
        ctx.textBaseline = 'top';

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, W, H);

        // 头部：宝宝名 + 日期
        ctx.fillStyle = '#222222';
        ctx.font = '600 36px "PingFang SC", sans-serif';
        ctx.fillText(diary.childName || '宝宝', 48, 56);
        ctx.fillStyle = '#999999';
        ctx.font = '24px "PingFang SC", sans-serif';
        // 卡片也带年龄：分享出去的人只看图，少了「这是几个月大」就丢一半信息
        const stamp = this.data.ageText
            ? `${this.data.dayText} · ${this.data.ageText}`
            : this.data.dayText;
        ctx.fillText(stamp, 48, 108);

        ctx.fillStyle = '#ffb74d';
        ctx.fillRect(48, 150, 64, 4);

        // 主图（没有图就画一块暖色底，不让海报开天窗）
        const imageY = 182;
        const imageW = 654;
        const imageH = 560;
        let image = null;
        const first = (diary.images || [])[0];
        if (first) {
            try {
                image = await this.loadPosterImage(canvas, api.mediaUrl(first.previewUrl || first.url));
            } catch (e) {
                image = null;
            }
        }
        if (image) {
            ctx.save();
            this.roundRectPath(ctx, 48, imageY, imageW, imageH, 24);
            ctx.clip();
            this.drawCover(ctx, image, 48, imageY, imageW, imageH);
            ctx.restore();
        } else {
            const gradient = ctx.createLinearGradient(48, imageY, 48 + imageW, imageY + imageH);
            gradient.addColorStop(0, '#fff3e0');
            gradient.addColorStop(1, '#ffe0b2');
            ctx.fillStyle = gradient;
            this.roundRectPath(ctx, 48, imageY, imageW, imageH, 24);
            ctx.fill();
            ctx.textAlign = 'center';
            ctx.fillStyle = '#ff9f43';
            ctx.font = '600 96px "PingFang SC", sans-serif';
            ctx.fillText('♥', 48 + imageW / 2, imageY + imageH / 2 - 70);
            ctx.fillStyle = '#b98345';
            ctx.font = '28px "PingFang SC", sans-serif';
            ctx.fillText(this.data.dayText, 48 + imageW / 2, imageY + imageH / 2 + 40);
            ctx.textAlign = 'left';
        }

        // 多图时标一下张数，别让人以为只有一张
        const count = diary.imageCount || (diary.images || []).length;
        if (count > 1) {
            ctx.fillStyle = 'rgba(0,0,0,0.55)';
            this.roundRectPath(ctx, 48 + imageW - 128, imageY + imageH - 56, 108, 36, 18);
            ctx.fill();
            ctx.fillStyle = '#ffffff';
            ctx.font = '22px "PingFang SC", sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(`${count} 张`, 48 + imageW - 74, imageY + imageH - 47);
            ctx.textAlign = 'left';
        }

        // 标题与正文：按字符折行，截断时补省略号
        let y = imageY + imageH + 48;
        const title = (diary.title || '').trim();
        if (title) {
            ctx.fillStyle = '#222222';
            ctx.font = '600 40px "PingFang SC", sans-serif';
            const lines = this.wrapText(ctx, title, imageW, 2);
            lines.forEach((line) => {
                ctx.fillText(line, 48, y);
                y += 54;
            });
            y += 6;
        }
        const body = (diary.textContent || '').trim();
        if (body) {
            ctx.fillStyle = '#666666';
            ctx.font = '28px "PingFang SC", sans-serif';
            this.wrapText(ctx, body, imageW, 3).forEach((line) => {
                ctx.fillText(line, 48, y);
                y += 44;
            });
        }

        // 底部：来源 + 私密提示
        ctx.fillStyle = '#ff9f43';
        ctx.font = '600 26px "PingFang SC", sans-serif';
        ctx.fillText('宝宝成长日记', 48, H - 64);
        ctx.fillStyle = '#bbbbbb';
        ctx.font = '22px "PingFang SC", sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText('家庭私密记录', W - 48, H - 62);
        ctx.textAlign = 'left';

        return new Promise((resolve, reject) => {
            wx.canvasToTempFilePath({
                canvas,
                x: 0,
                y: 0,
                width: W,
                height: H,
                destWidth: W * 2,
                destHeight: H * 2,
                fileType: 'jpg',
                quality: 0.92,
                success: (res) => resolve(res.tempFilePath),
                fail: reject,
            });
        });
    },

    /** 先下载成本地文件再交给 canvas：网络图直接 createImage 在部分机型上不认 */
    loadPosterImage(canvas, src) {
        return new Promise((resolve, reject) => {
            wx.getImageInfo({
                src,
                success: (info) => {
                    const img = canvas.createImage();
                    img.onload = () => resolve(Object.assign(img, {
                        naturalWidth: info.width,
                        naturalHeight: info.height,
                    }));
                    img.onerror = reject;
                    img.src = info.path;
                },
                fail: reject,
            });
        });
    },

    roundRectPath(ctx, x, y, width, height, radius) {
        const r = Math.min(radius, width / 2, height / 2);
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + width, y, x + width, y + height, r);
        ctx.arcTo(x + width, y + height, x, y + height, r);
        ctx.arcTo(x, y + height, x, y, r);
        ctx.arcTo(x, y, x + width, y, r);
        ctx.closePath();
    },

    /** 等比铺满并居中裁切，避免宝宝照片被拉变形 */
    drawCover(ctx, image, x, y, width, height) {
        const iw = image.naturalWidth || image.width;
        const ih = image.naturalHeight || image.height;
        const scale = Math.max(width / iw, height / ih);
        const sw = width / scale;
        const sh = height / scale;
        const sx = (iw - sw) / 2;
        const sy = (ih - sh) / 2;
        ctx.drawImage(image, sx, sy, sw, sh, x, y, width, height);
    },

    /** 按字符折行；超过 maxLines 时把最后一行裁到能放下省略号 */
    wrapText(ctx, text, maxWidth, maxLines) {
        const chars = Array.from(text);
        const lines = [];
        let line = '';
        let index = 0;
        while (index < chars.length) {
            const next = line + chars[index];
            if (ctx.measureText(next).width <= maxWidth) {
                line = next;
                index += 1;
                continue;
            }
            if (!line) {
                line = chars[index];
                index += 1;
            }
            lines.push(line);
            line = '';
            if (lines.length === maxLines) {
                break;
            }
        }
        if (lines.length < maxLines && line) {
            lines.push(line);
        }
        if (index < chars.length && lines.length > 0) {
            let last = lines[lines.length - 1];
            while (last && ctx.measureText(`${last}…`).width > maxWidth) {
                last = last.slice(0, -1);
            }
            lines[lines.length - 1] = `${last}…`;
        }
        return lines;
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
            // 带上查看视角的宝宝：单值字段（childName / childBirthday / authorRelation）按这个宝宝算
            const diary = await api.diaryDetail(familyId, diaryId, this.data.viewChildId || undefined);
            this.apply(diary);
            // 评论单独一个请求：详情页先出来，评论慢一点不该让人对着白屏等。
            // 失败也不影响详情——不 catch 会让整页变成 error 态
            this.loadComments().catch(() => {});
        } catch (err) {
            if (err.isAuth) {
                this.goLogin();
                return;
            }
            // 从分享链接进来的非家庭成员：403 不是"出错了"，是"这里不对外"
            if (err.httpStatus === 403) {
                this.setData({ state: 'private', errorText: '这是家庭的私密记录' });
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
        const images = this.buildImageCells(diary);
        // 人工审核的结论压在机器结论之上（11 号 D5）：人工通过之后，机器说什么都不再显示，
        // 否则用户会看到"已经能看了，但角标写着未通过"这种自相矛盾的画面
        const manualPassed = diary.manualAuditStatus === 'pass';
        const manualRejected = diary.manualAuditStatus === 'reject';
        this.setData({
            diary,
            dayText: formatDateTime(diary.postTime),
            // 按「这条算哪天」（postTime）算，不是按今天：补录的旧记录标今天的月龄等于撒谎。
            // 不满月的只回「N 天」，直接摆在日期旁边会被读成「N 天前」，补一个「出生」定住语义
            ageText: withBirthPrefix(ageAt(diary.childBirthday, diary.postTime)),
            // 建号时 nickname 是空串，这里给个兜底称呼；不暴露 userId
            // 右上角显示"这是谁写的"：优先他对这个宝宝的称谓（爸爸/妈妈/外婆），
            // 再回落到昵称，最后才是没有信息量的"家人"
            authorText: diary.mine ? '我' : (diary.authorRelation || diary.authorName || '家人'),
            auditBadge: manualPassed ? ''
                : (manualRejected ? '未通过'
                    : (diary.auditStatus === 'auditing' ? '审核中'
                        : (diary.auditStatus === 'reject' ? '未通过' : ''))),
            // 人工拒绝的理由优先：它是一句人能看懂的话，机器那句是模板文案。
            // 人工通过要把机器理由一并清掉——角标没了、下面还挂着"图片不符合要求"
            // 是自相矛盾的（与 buildImageCells 里压成 pass 的处理同一层含义）
            auditReason: manualPassed ? ''
                : (manualRejected
                    ? (diary.manualAuditReason || '')
                    : (diary.auditRejectReason || '')),
            // 人工拒绝只给一句理由，不再拆"哪一段"——机器分段结论与人的判断不是一回事，
            // 混在一起会让用户以为改掉那一段就行
            auditIssues: manualPassed || manualRejected
                ? []
                : this.buildAuditIssues(diary, images),
            imageCount: diary.imageCount,
            images,
            // 多宝宝共享的日记：头部展示「写给 A、B」；只有一个宝宝时不重复（childName 已经画了）
            childrenText: (diary.children || []).map((child) => child.name).join('、'),
            liked: Boolean(diary.likedByMe),
            likeCount: diary.likeCount || 0,
            // 只有详情加载成功、且没有正在编辑时才切 ready：编辑中被一次下拉刷新打断会很糟
            state: this.data.state === 'editing' ? 'editing' : 'ready',
        });
    },

    /**
     * 把"哪一段没过"翻成人话。
     *
     * 后端的审核结论是按段落的（标题 / 正文 / 每张图），但用户看到的是一个"未通过"角标——
     * 只说未通过，他得自己逐字逐图去找，而这个产品里图片往往有九张。
     * 这里列出具体位置，编辑时就能直奔那一处。
     */
    buildAuditIssues(diary, images) {
        if (diary.auditStatus !== 'reject') {
            return [];
        }
        const issues = [];
        if (diary.titleAuditStatus === 'reject') {
            issues.push({ key: 'title', label: '标题', reason: diary.titleAuditReason || '' });
        }
        if (diary.textAuditStatus === 'reject') {
            issues.push({ key: 'text', label: '正文', reason: diary.textAuditReason || '' });
        }
        images.forEach((image, index) => {
            if (!image.missing && image.auditStatus === 'reject') {
                issues.push({
                    key: `image-${image.fileId}`,
                    label: `第 ${index + 1} 张图`,
                    reason: image.auditReason || '',
                });
            }
        });
        return issues;
    },

    /**
     * 图片格子：长度按 `imageCount` 铺满，**按 `sortNo` 落位**，缺的那些留灰格。
     *
     * 为什么不能直接渲染 `images` 数组：图像过期被物理清理后，`images` 只剩没删的那几张，
     * 直接渲染等于把后面的图往前挪——用户会以为"图被换了"。灰格才是"这里原本有张图"。
     * 后端返回的 `images` 只有 `status='normal'` 的，`sortNo` 是删除前的位置。
     */
    buildImageCells(diary) {
        const loaded = diary.images || [];
        const total = Math.max(diary.imageCount || 0, loaded.length);
        if (total === 0) {
            return [];
        }
        const bySort = {};
        loaded.forEach((image) => {
            bySort[image.sortNo] = image;
        });
        const cells = [];
        for (let index = 0; index < total; index += 1) {
            const image = bySort[index];
            if (!image) {
                cells.push({ key: `missing-${index}`, missing: true, src: '', width: 0, height: 0 });
                continue;
            }
            // 后端给的是站内相对路径（/files/...），这里统一拼成绝对地址。
            // width/height 可能是 0（WebP/HEIC 读不出尺寸）：用 auto 高度，别硬算比例
            cells.push({
                key: `file-${image.fileId}`,
                fileId: image.fileId,
                missing: false,
                // 详情页用预览档：原图 1–2MB，进来就拉一次，弱网下是一段空白
                src: api.mediaUrl(image.previewUrl || image.url),
                // 原图地址留着：查看原图、保存到相册都要它
                origin: api.mediaUrl(image.url),
                width: image.width || 0,
                height: image.height || 0,
                // 单张图自己也有审核结论：整条被驳回时，靠它标出"是这一张"。
                // 人工通过后压成 pass：图还是那张图，但结论已经被推翻了
                auditStatus: diary.manualAuditStatus === 'pass' ? 'pass' : (image.auditStatus || 'pass'),
                auditReason: diary.manualAuditStatus === 'pass' ? '' : (image.auditReason || ''),
            });
        }
        return cells;
    },

    /** 点图进全屏遮罩。用 fileId 定位而不是 src：同一张图可能在列表里出现两次（灰格不算） */
    onPreviewImage(e) {
        const fileId = e.currentTarget.dataset.fileId;
        // 灰格没有地址，别把它放进遮罩（否则会多出一页空白）
        const items = this.data.images
            .filter((image) => !image.missing)
            .map((image) => ({
                key: `file-${image.fileId}`,
                src: image.src,
                preview: image.src,
                origin: image.origin,
                // 当前显示的是预览档还是原图。切到原图后不再切回，避免反复下载
                hiRes: false,
            }));
        if (!fileId || items.length === 0) {
            return;
        }
        const index = items.findIndex((item) => item.key === `file-${fileId}`);
        this.setData({
            viewer: { open: true, index: Math.max(0, index), items, scale: 1 },
        });
    },

    onCloseViewer() {
        // 只改 open，保留 items：下次打开同一张图时不用重新拼
        this.setData({ 'viewer.open': false, 'viewer.scale': 1 });
    },

    onViewerChange(e) {
        this.setData({ 'viewer.index': e.detail.current, 'viewer.scale': 1 });
    },

    /**
     * 「原图 / 预览」切换。
     *
     * 预览档 1280 长边，放大看细节会糊；原图 1–2MB，不该一进来就下载。
     * 所以是用户点一下才换，而不是默认加载原图。
     */
    onToggleOrigin() {
        const { viewer } = this.data;
        const item = viewer.items[viewer.index];
        if (!item) {
            return;
        }
        if (item.hiRes) {
            // 已经看过原图：切回预览档。不保留 hiRes，下次进来还是先看预览（省流量）
            this.setData({
                [`viewer.items[${viewer.index}].src`]: item.preview,
                [`viewer.items[${viewer.index}].hiRes`]: false,
                'viewer.scale': 1,
            });
            return;
        }
        // 先下载再换 src：直接换会让 image 自己转圈，用户不知道是在下原图还是卡住了
        wx.showLoading({ title: '加载原图', mask: true });
        wx.getImageInfo({
            src: item.origin,
            complete: () => {
                wx.hideLoading();
                this.setData({
                    [`viewer.items[${viewer.index}].src`]: item.origin,
                    [`viewer.items[${viewer.index}].hiRes`]: true,
                    'viewer.scale': 1,
                });
            },
        });
    },

    /** 点图切换放大/还原：放大时才让 movable-view 接管手势，否则左右翻页会被它吃掉 */
    onViewerTap() {
        const next = this.data.viewer.scale > 1 ? 1 : 2;
        this.setData({ 'viewer.scale': next });
    },

    onViewerScale(e) {
        this.setData({ 'viewer.scale': e.detail.scale });
    },

    onSaveViewer() {
        const item = this.data.viewer.items[this.data.viewer.index];
        if (item) {
            image.saveToAlbum(item.src);
        }
    },

    /** 遮罩上的空手势：用来吃掉冒泡，防止滑动穿透到背后的页面 */
    noop() {
    },

    /**
     * 保存图片到相册（单图按钮 / 任意图片长按）。
     *
     * <p>灰格没有地址，直接忽略——它本来就只是一块"这里原本有张图"的占位。
     * 授权、下载、失败提示都在 utils/image.js 里，这里不重复判。
     *
     * <p>优先存原图（{@code data-origin}）：存一张 1280 的预览档进相册，
     * 用户一放大就糊，等于白存一次。
     */
    async onSaveImage(e) {
        const { dataset } = e.currentTarget;
        const src = dataset.origin || dataset.src;
        if (!src) {
            return;
        }
        await image.saveToAlbum(src);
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
        const editImages = this.buildEditImages(diary);
        this.originFileIds = editImages.map((item) => item.fileId);
        // 编辑前的关联宝宝：只有真的改了勾选才提交 childIds（改关联不重审、不加 editCount）
        const draftChildren = (diary.children || []).map((child) => ({
            id: child.id,
            name: child.name,
            checked: true,
            selectable: true,
        }));
        this.originChildIds = draftChildren.map((child) => child.id);
        // 原主宝宝（children 按主归属优先返回）：只要它还勾着就保持主归属不变
        const originalPrimary = (diary.children || []).find((child) => child.primary)
            || (diary.children || [])[0];
        this.editPrimaryId = originalPrimary ? originalPrimary.id : null;
        // 编辑前的日子与时刻：保存时只有二者之一变了才带 postTime（没动就一个毫秒都不传）
        this.originPostDate = dateOf(diary.postTime);
        this.originPostTime = timeOf(diary.postTime);
        this.setData({
            state: 'editing',
            draftTitle: diary.title || '',
            draftContent: diary.textContent || '',
            draftDate: this.originPostDate,
            draftDateText: dayPickerText(this.originPostDate),
            draftTime: this.originPostTime,
            draftTimeIndex: timeIndexOf(this.originPostTime),
            draftLocation: diary.location ? Object.assign({}, diary.location) : null,
            draftChildren,
            draftPrimaryId: this.editPrimaryId,
            today: dateOf(Date.now()),
            editImages,
        });
        // 家庭宝宝全列表异步补上：除已关联的宝宝外，还能加选其他宝宝（可多选）
        this.loadEditChildren();
    },

    /**
     * 补全编辑态的宝宝候选：把家庭全部宝宝并进来，保留已勾选的状态。
     * 拿不到列表时静默——至少还能看到当前关联的那几个，内容与图片照样能改。
     */
    async loadEditChildren() {
        try {
            const data = await api.myFamilies();
            if (this.data.state !== 'editing') {
                return;
            }
            const family = (data.families || []).find((item) => item.familyId === this.data.familyId);
            const all = (family && family.children) || [];
            if (!all.length) {
                return;
            }
            const checkedIds = this.data.draftChildren
                .filter((child) => child.checked)
                .map((child) => child.id);
            const merged = all.map((child) => ({
                id: child.id,
                name: child.name,
                checked: checkedIds.indexOf(child.id) >= 0,
                selectable: !child.pendingDelete,
            }));
            // 兜底：已关联但不在家庭列表里的（理论上不会有）仍保留勾选，不静默丢关联
            const seen = {};
            merged.forEach((child) => { seen[child.id] = true; });
            this.data.draftChildren.forEach((child) => {
                if (child.checked && !seen[child.id]) {
                    merged.push(child);
                }
            });
            this.setData({ draftChildren: merged, draftPrimaryId: this.draftPrimaryChildId(merged) });
        } catch (err) {
            // 静默失败：列表拿不到只是少几个可加选的宝宝
        }
    },

    /**
     * 编辑态主宝宝：原主宝宝（editPrimaryId）仍在勾选里就保持它；被取消勾选时优先当前查看的
     * 宝宝（query.childId），再退到勾选里的家庭顺序第一个。
     */
    draftPrimaryChildId(children) {
        const checked = children.filter((child) => child.checked);
        if (!checked.length) {
            return null;
        }
        const keep = checked.find((child) => child.id === this.editPrimaryId)
            || checked.find((child) => child.id === this.data.viewChildId)
            || checked[0];
        return keep.id;
    },

    /** 编辑态勾选 / 取消关联宝宝；至少保留一个（服务端对空数组是 400/1000） */
    onToggleDraftChild(e) {
        const index = Number(e.currentTarget.dataset.index);
        const target = this.data.draftChildren[index];
        if (!target || target.selectable === false) {
            return;
        }
        const nextChecked = !target.checked;
        if (!nextChecked && this.data.draftChildren.filter((child) => child.checked).length <= 1) {
            wx.showToast({ title: '至少留一个宝宝', icon: 'none' });
            return;
        }
        const next = this.data.draftChildren.map((child, i) => (
            i === index ? Object.assign({}, child, { checked: nextChecked }) : child
        ));
        this.setData({
            draftChildren: next,
            draftPrimaryId: this.draftPrimaryChildId(next),
        });
    },

    /** 编辑态勾选的宝宝 id（主宝宝在前，其余按家庭顺序；服务端以 childIds[0] 为主归属） */
    draftChildIds() {
        const checked = this.data.draftChildren.filter((child) => child.checked);
        const primaryId = this.draftPrimaryChildId(this.data.draftChildren);
        const primary = checked.find((child) => child.id === primaryId);
        const ordered = primary
            ? [primary].concat(checked.filter((child) => child.id !== primaryId))
            : checked;
        return ordered.map((child) => child.id);
    },

    /** 勾选集合与进编辑态时不同（不看顺序）才算改过关联 */
    editChildrenChanged() {
        const now = this.draftChildIds();
        const before = this.originChildIds || [];
        if (now.length !== before.length) {
            return true;
        }
        const beforeSet = {};
        before.forEach((id) => { beforeSet[id] = true; });
        return now.some((id) => !beforeSet[id]);
    },

    /**
     * 编辑态图片格子：只放**真图**，不放灰格。
     *
     * 灰格是"文件已过期被清理"的占位，它没有 fileId，提交不上去；
     * 而编辑保存是整组替换，正好顺手把这类行清掉（保存后张数就是真实张数）。
     */
    buildEditImages(diary) {
        return (diary.images || []).map((image) => ({
            key: `file-${image.fileId}`,
            fileId: image.fileId,
            // 编辑宫格很小，用缩略图就够：九张原图铺一屏是十几 MB
            preview: api.mediaUrl(image.thumbUrl || image.url),
            uploading: false,
            failed: false,
            errorText: '',
            // 整条被驳回时靠它标出"是这一张"——换图正是为了换掉它
            auditStatus: image.auditStatus || 'pass',
        }));
    },

    onCancelEdit() {
        // 已经上传成功但没保存的图会变成孤儿文件，由后端清理任务按保留期收走，这里不用管
        this.originFileIds = [];
        this.originPostDate = '';
        this.originPostTime = '';
        this.originChildIds = [];
        this.setData({
            state: 'ready',
            draftTitle: '',
            draftContent: '',
            draftDate: '',
            draftDateText: '',
            draftTime: '',
            draftTimeIndex: [],
            draftLocation: null,
            draftChildren: [],
            draftPrimaryId: null,
            editImages: [],
        });
    },

    onTitleInput(e) {
        this.setData({ draftTitle: e.detail.value });
    },

    onContentInput(e) {
        this.setData({ draftContent: e.detail.value });
    },

    /** 改日子：把这条记录挪到另一天（时刻由下面独立的时刻选择器改） */
    onPickDraftDate(e) {
        const draftDate = e.detail.value;
        this.setData({ draftDate, draftDateText: dayPickerText(draftDate) });
    },

    /** 改时刻：三列（时/分/秒）选择器，精确到秒 */
    onPickDraftTime(e) {
        const indexes = (e.detail.value || []).map(Number);
        this.setData({
            draftTimeIndex: indexes,
            draftTime: timeTextOfIndexes(indexes),
        });
    },

    // ------------------------------------------------------- 编辑态：地点

    async onChooseDraftLocation() {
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
                    draftLocation: {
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

    onClearDraftLocation() {
        this.setData({ draftLocation: null });
    },

    /**
     * 「历史上的这一天」：复用那年今日页（pages/on-this-day），带 diaryId 走锚定模式。
     *
     * 以这条日记的本地月日为锚点，看同一宝宝、同月同日的其他记录（服务端排除当前这条）。
     * childId / birthday 一起带过去：页面用它们算每条记录的月龄，口径与首页那年今日一致。
     */
    onOpenSameDay() {
        const { familyId, diaryId, diary } = this.data;
        if (!familyId || !diaryId || !diary) {
            return;
        }
        wx.navigateTo({
            url: `/pages/on-this-day/on-this-day?familyId=${familyId}`
                + `&childId=${diary.childId}&diaryId=${diaryId}`
                + `&postTime=${diary.postTime}`
                + `&birthday=${encodeURIComponent(diary.childBirthday || '')}`,
        });
    },

    /** 阅读态点地点：用微信内置地图打开（不接第三方地图图片 API） */
    onOpenLocation() {
        const diary = this.data.diary;
        const location = diary && diary.location;
        if (!location) {
            return;
        }
        if (typeof location.latitude !== 'number' || typeof location.longitude !== 'number') {
            wx.showToast({ title: '这条地点没有坐标', icon: 'none' });
            return;
        }
        wx.openLocation({
            latitude: location.latitude,
            longitude: location.longitude,
            name: location.name || '',
            address: location.address || '',
            scale: 16,
        });
    },

    // ------------------------------------------------------- 编辑态：换图

    /**
     * 选图 → 逐张上传。
     *
     * <p>和发布页同一套取舍（立刻传、失败只影响那一张、串行不并发），
     * 但这里更简单：上传期间「＋」是禁用的，所以不会出现"两批同时进队列"，
     * 一个循环抽到没有待传项就结束。
     */
    async onEditChooseImage() {
        const { editImages, maxImages } = this.data;
        if (this.uploadingEdit) {
            wx.showToast({ title: '图片还在上传，稍等一下', icon: 'none' });
            return;
        }
        const left = maxImages - editImages.length;
        if (left <= 0) {
            wx.showToast({ title: `最多 ${maxImages} 张`, icon: 'none' });
            return;
        }
        try {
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
            if (!privacy.isCancel(err)) {
                privacy.explain(err);
            }
            return;
        }
        const picked = files.map((file, i) => ({
            key: `new-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
            fileId: null,
            preview: file.tempFilePath,
            // 选图时微信报的字节数：上传前判断是否超过 20MB，省一次 getFileInfo
            size: file.size || 0,
            uploading: true,
            failed: false,
            errorText: '',
            auditStatus: 'auditing',
        }));
        if (picked.length === 0) {
            return;
        }
        this.setData({ editImages: this.data.editImages.concat(picked) });
        this.uploadEditImages();
    },

    /** 「上传原图」开关：只影响之后新选的图，已经选好/在传的图不重选 */
    onToggleOriginal(e) {
        this.setData({ uploadOriginal: !!e.detail.value });
    },

    async uploadEditImages() {
        if (this.uploadingEdit) {
            return;
        }
        this.uploadingEdit = true;
        try {
            for (;;) {
                // 每轮重新读队列而不是快照：中途删掉的格子不该再传
                const target = this.data.editImages.find((item) => item.uploading && !item.failed);
                if (!target) {
                    break;
                }
                await this.uploadEditImage(target.key);
            }
        } finally {
            this.uploadingEdit = false;
        }
    },

    async uploadEditImage(key) {
        const target = this.data.editImages.find((item) => item.key === key);
        if (!target) {
            // 排队期间被用户删掉了
            return;
        }
        this.patchEditImage(key, { uploading: true, failed: false, errorText: '' });
        try {
            // 超过 20MB 先压到上限内；压不下来（格式不支持/降到底仍超）就停在这一张，不发给服务端
            const prepared = await image.ensureUploadSize(target.preview, target.size);
            if (!prepared.ok) {
                this.patchEditImage(key, {
                    uploading: false,
                    failed: true,
                    fileId: null,
                    errorText: '超过 20MB，无法上传',
                });
                return;
            }
            const result = await api.uploadImage(this.data.familyId, prepared.filePath);
            this.patchEditImage(key, {
                uploading: false,
                failed: false,
                fileId: result.fileId,
                // 自动压过的图用新路径与真实体积，重试时不必再压一遍
                preview: prepared.filePath,
                size: prepared.size,
            });
        } catch (err) {
            this.patchEditImage(key, {
                uploading: false,
                failed: true,
                fileId: null,
                errorText: image.uploadErrorText(err),
            });
        }
    },

    /** 就地改一项，不整包重设：9 张图每传完一张都重设整个数组会明显掉帧 */
    patchEditImage(key, patch) {
        this.setData({
            editImages: this.data.editImages.map(
                (item) => (item.key === key ? Object.assign({}, item, patch) : item)
            ),
        });
    },

    onRemoveEditImage(e) {
        const key = e.currentTarget.dataset.key;
        this.setData({ editImages: this.data.editImages.filter((item) => item.key !== key) });
    },

    /**
     * 调整图片顺序：与前/后一位交换，数组顺序就是保存后的 sort_no 与封面顺序。
     * 只改本地顺序，不上传也不重审；保存时 editImagesChanged() 会按位置比较，
     * 把新顺序作为 fileIds 整组提交。
     */
    onMoveEditImage(e) {
        const index = Number(e.currentTarget.dataset.index);
        const dir = Number(e.currentTarget.dataset.dir);
        const target = index + dir;
        const editImages = this.data.editImages.slice();
        if (!Number.isInteger(index) || !Number.isInteger(target)
            || target < 0 || target >= editImages.length) {
            return;
        }
        const tmp = editImages[index];
        editImages[index] = editImages[target];
        editImages[target] = tmp;
        this.setData({ editImages });
    },

    onRetryEditUpload(e) {
        const key = e.currentTarget.dataset.key;
        // 重新标回"待传"，队列才会再次捡起它
        this.patchEditImage(key, { uploading: true, failed: false, errorText: '' });
        this.uploadEditImages();
    },

    /** 预览：新图看本地临时文件，老图看服务端地址，都在同一个数组里 */
    onPreviewEditImage(e) {
        const key = e.currentTarget.dataset.key;
        const urls = this.data.editImages.map((item) => item.preview);
        const current = this.data.editImages.find((item) => item.key === key);
        if (urls.length === 0) {
            return;
        }
        wx.previewImage({ current: current ? current.preview : urls[0], urls });
    },

    /** 这次编辑到底有没有换图：没换就**不传 fileIds**，后端据此保持图片不动 */
    editImagesChanged() {
        const now = this.data.editImages.map((item) => item.fileId);
        const before = this.originFileIds;
        if (now.length !== before.length) {
            return true;
        }
        return now.some((fileId, index) => fileId !== before[index]);
    },

    async onSave() {
        const {
            familyId, diaryId, diary, draftTitle, draftContent,
            draftDate, draftTime, draftLocation, submitting, editImages,
        } = this.data;
        if (submitting) {
            return;
        }
        const title = draftTitle.trim();
        const content = draftContent.trim();
        if (!title && !content && editImages.length === 0) {
            wx.showToast({ title: '标题和正文至少填一项', icon: 'none' });
            return;
        }
        if (editImages.some((item) => item.uploading)) {
            wx.showToast({ title: '图片还在上传，稍等一下', icon: 'none' });
            return;
        }
        if (editImages.some((item) => item.failed || !item.fileId)) {
            wx.showToast({ title: '有图片没传成功，请重试或移除', icon: 'none' });
            return;
        }

        // 只有真的动过图才提交 fileIds：整组替换会重审新图，没换图时白跑一趟
        const imagesChanged = this.editImagesChanged();
        // 同理，只有真的动过关联宝宝才提交 childIds；不传 = 关联不动
        const childrenChanged = this.editChildrenChanged();
        const childIds = childrenChanged ? this.draftChildIds() : undefined;
        // 同理，只有真的动过日期或时刻才提交 postTime。没动却带上，等于把"这条算哪个时刻"
        // 重新写一遍——整秒会被清零/覆盖，整条记录跟着挪位
        const dateChanged = Boolean(draftDate) && Boolean(this.originPostDate)
            && draftDate !== this.originPostDate;
        const clockChanged = Boolean(draftTime) && Boolean(this.originPostTime)
            && draftTime !== this.originPostTime;
        let postTime;
        if (dateChanged || clockChanged) {
            postTime = composeDateTime(draftDate, draftTime);
            if (postTime == null) {
                wx.showToast({ title: '发布时间不合法', icon: 'none' });
                return;
            }
            if (postTime > Date.now()) {
                wx.showToast({ title: '发布时间不能晚于当前时间', icon: 'none' });
                return;
            }
        }

        this.setData({ submitting: true });
        wx.showLoading({ title: '保存中', mask: true });
        try {
            const updated = await api.updateDiary(familyId, diaryId, {
                title,
                content,
                // 顺序即展示顺序：服务端按数组下标写 sort_no，这里不要重排
                fileIds: imagesChanged ? editImages.map((item) => item.fileId) : undefined,
                postTime,
                // 地点和标题/正文一样整包替换：始终带上当前草稿（没有传 null = 清掉原地点）
                location: draftLocation || null,
                childIds,
            });
            wx.hideLoading();
            this.apply(updated);
            // 保存成功要退出编辑态。apply 本身故意不打断编辑（防止后台刷新把正在写的内容抹掉），
            // 所以这里得手动收尾——否则用户以为还没保存，再点一次就撞 5003
            this.originFileIds = [];
            this.originPostDate = '';
            this.originPostTime = '';
            this.originChildIds = [];
            this.setData({
                state: 'ready',
                draftTitle: '',
                draftContent: '',
                draftDate: '',
                draftDateText: '',
                draftTime: '',
                draftTimeIndex: [],
                draftLocation: null,
                draftChildren: [],
                draftPrimaryId: null,
                editImages: [],
            });
            // 改完（含换图）要重新审核：通过→别人也能看到；审核中/未通过→只有自己看得到
            if (updated.auditStatus === 'auditing') {
                wx.showToast({ title: '已保存，正在审核', icon: 'none' });
            } else {
                wx.showToast({ title: '已保存', icon: 'success' });
            }
        } catch (err) {
            wx.hideLoading();
            if (err.isAuth) {
                this.goLogin();
                return;
            }
            if (err.code === 5003) {
                // 审核中不许改：刷新一次让页面显示最新状态，别让用户反复点
                wx.showToast({ title: err.message, icon: 'none' });
                await this.load();
                return;
            }
            if (err.code === 1017) {
                // 换了别人传的图 / 图已被别的日记占用：重试同一个 fileId 永远不会成功，只能重选
                wx.showModal({
                    title: '图片已失效',
                    content: '请移除这张图，重新选一张再保存',
                    showCancel: false,
                });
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
            // 不是"永久删除"：进回收站，保留期内还能找回（天数由删除接口返回）
            content: '会先移入「最近删除」，到期后自动清除',
            confirmText: '删除',
            confirmColor: '#e54d42',
            success: async (res) => {
                if (!res.confirm) {
                    return;
                }
                this.setData({ submitting: true });
                wx.showLoading({ title: '删除中', mask: true });
                try {
                    const result = await api.deleteDiary(familyId, diaryId);
                    wx.hideLoading();
                    // 天数用接口返回的 remainingDays，不写死 30（保留期可配）
                    const days = result && result.remainingDays;
                    wx.showToast({
                        title: days ? `已移入最近删除，${days} 天后清除` : '已移入最近删除',
                        icon: 'none',
                    });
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

    // ---------------------------------------------------------------- 点赞

    /**
     * 点赞 / 取消：**本地先行**，失败回滚。
     *
     * <p>为什么不等接口回来再改：点赞是零成本轻互动，等一次往返（弱网下几百毫秒）
     * 才变色会让人觉得"没点上"，然后连点三次。
     *
     * <p>`liking` 是防连点锁，**不是为了数据正确**（接口幂等，点两次也只有一个赞），
     * 而是为了避免"数字跳了两下"这种观感——用户看到 +1 又 -1 会以为出了 bug。
     * 用锁而不是排队：排在后面的那次通常是用户发现"没反应"的重复点击，本来就该丢弃。
     */
    async onToggleLike() {
        if (demo.isOn()) {
            wx.showToast({ title: demo.MESSAGE, icon: 'none' });
            return;
        }
        const { familyId, diaryId, diary, liked, likeCount, liking } = this.data;
        if (!diary || liking) {
            return;
        }
        // 开关只约束"再点赞"，不约束"撤销"：已经点过的人必须撤得掉，
        // 否则开关一关，那颗红心就成了一颗关不掉的钉子。
        if (!liked && !diary.canLike) {
            wx.showToast({ title: '点赞已被家庭创建者关闭', icon: 'none' });
            return;
        }
        const next = !liked;
        if (next) {
            // 点赞是用户点击：若推送开关已开，顺手请求订阅授权补充次数（失败静默，不影响点赞）
            notify.accrueFromAction();
        }
        this.setData({
            liked: next,
            likeCount: Math.max(0, likeCount + (next ? 1 : -1)),
            liking: true,
        });

        try {
            const state = next
                ? await api.likeDiary(familyId, diaryId)
                : await api.unlikeDiary(familyId, diaryId);
            // 权威值覆盖本地估算：并发点赞时本地 +1 会偏
            this.setData({ liked: Boolean(state.liked), likeCount: state.likeCount || 0 });
        } catch (err) {
            // 回滚到点击之前的状态，而不是"再取反一次"——中间可能已经有别的更新
            this.setData({ liked, likeCount });
            if (err.isAuth) {
                this.goLogin();
                return;
            }
            if (err.code === 4006) {
                // 日记刚被别人删了：刷新一次，让页面自己进入"已删除"态
                wx.showToast({ title: '这条记录已被删除', icon: 'none' });
                await this.load();
                return;
            }
            wx.showToast({ title: err.message || '操作失败', icon: 'none' });
        } finally {
            this.setData({ liking: false });
        }
    },

    // ---------------------------------------------------------------- 评论

    async loadComments() {
        const { familyId, diaryId, commentsLoading } = this.data;
        if (!familyId || !diaryId || commentsLoading) {
            return;
        }
        this.setData({ commentsLoading: true });
        try {
            const rows = await api.diaryComments(familyId, diaryId, {
                limit: 50,
                // 评论作者对这个宝宝的称谓按查看视角算，与详情页同一个 childId
                childId: this.data.viewChildId || undefined,
            });
            this.setData({
                comments: (rows || []).map((row) => this.toCommentView(row)),
                commentsLoaded: true,
            });
        } finally {
            this.setData({ commentsLoading: false });
        }
    },

    /**
     * 评论行 → 展示模型。
     *
     * <p>表情在**这里**转成字符，而不是在 WXML 里做字符串替换：WXML 没有函数调用能力，
     * 唯一能做的就是在 setData 之前把展示文本算好。
     */
    toCommentView(row) {
        return {
            id: row.id,
            // 和日记详情同一个顺序：家庭称谓 → 昵称 → "家人"。
            // 只写昵称的话，家里没设昵称的账号全是"家人"，评论区分不清谁是谁
            authorText: row.mine ? '我' : (row.authorRelation || row.authorName || '家人'),
            contentText: emoji.render(row.content),
            emojiOnly: emoji.isEmoji(row.content),
            quoteText: row.quoteContent ? emoji.render(row.quoteContent) : '',
            quoteName: row.quoteAuthorName || '',
            mine: Boolean(row.mine),
            canDelete: Boolean(row.canDelete),
            timeText: formatClock(row.createdAt),
            // 审核是异步的：只有自己能看见自己那条待审评论，必须标出来，
            // 否则用户以为已经发布成功、家人却看不到
            auditStatus: row.auditStatus || 'normal',
            auditReason: row.auditReason || '',
        };
    },

    onCommentInput(e) {
        this.setData({ commentDraft: e.detail.value });
    },

    onToggleEmoji() {
        this.setData({ emojiOpen: !this.data.emojiOpen });
    },

    /**
     * 表情翻页。
     *
     * 只认 data-page（点圆点）和 data-delta（点左右箭头），越界直接吞掉而不是回绕：
     * 在第一页点左键瞬间跳到末页，人只会以为自己点错了。不做手势翻页——面板只有 3 行高，
     * 横向 swiper 与下方输入框的滑动手势容易打架。
     */
    onEmojiPage(e) {
        const { page, delta } = e.currentTarget.dataset;
        const total = this.data.emojiPages.length;
        const next = page == null
            ? this.data.emojiPage + Number(delta || 0)
            : Number(page);
        if (next < 0 || next >= total || next === this.data.emojiPage) {
            return;
        }
        this.setData({ emojiPage: next });
    },

    /**
     * 点表情 = 直接发一条表情评论。
     *
     * <p>不做"插进输入框再点发送"：表情评论是一条独立评论（内容是单个编码），
     * 插进输入框会变成"文字 + 表情"混排，而后端的 `contentType` 是二选一的。
     */
    async onPickEmoji(e) {
        const code = e.currentTarget.dataset.code;
        if (!code || this.data.sendingComment) {
            return;
        }
        this.setData({ emojiOpen: false });
        await this.sendComment('emoji', code);
    },

    /** 点某条评论 → 进入引用态。再点一次取消。 */
    onQuoteComment(e) {
        const id = Number(e.currentTarget.dataset.id);
        const { quote, comments } = this.data;
        if (quote && quote.id === id) {
            this.setData({ quote: null });
            return;
        }
        const target = comments.find((item) => item.id === id);
        if (!target) {
            return;
        }
        this.setData({
            quote: { id, name: target.authorText, text: target.contentText },
            emojiOpen: false,
        });
    },

    onCancelQuote() {
        this.setData({ quote: null });
    },

    async onSendComment() {
        const text = (this.data.commentDraft || '').trim();
        if (!text) {
            wx.showToast({ title: '说点什么吧', icon: 'none' });
            return;
        }
        await this.sendComment('text', text);
    },

    /**
     * 发一条评论。
     *
     * <p>成功后**把草稿与引用一起清掉**：只有真正写进去了才清，失败时保留，
     * 否则用户被驳回（1014）之后会发现刚打的一句话没了，得重写。
     */
    async sendComment(contentType, content) {
        const { familyId, diaryId, quote, sendingComment } = this.data;
        if (sendingComment) {
            return;
        }
        // 评论是用户点击：若推送开关已开，顺手请求订阅授权补充次数（失败静默，不影响评论）
        notify.accrueFromAction();
        this.setData({ sendingComment: true });
        try {
            const result = await api.postComment(familyId, diaryId, {
                contentType,
                content,
                quoteCommentId: quote ? quote.id : undefined,
                childId: this.data.viewChildId || undefined,
            });
            const row = (result && result.comment) || null;
            const next = row ? this.data.comments.concat(this.toCommentView(row)) : this.data.comments;
            this.setData({
                comments: next,
                commentDraft: '',
                quote: null,
                emojiOpen: false,
                // 权威评论数覆盖本地：详情里的数字要跟列表一致
                diary: Object.assign({}, this.data.diary, {
                    commentCount: (result && result.commentCount) || next.length,
                }),
            });
        } catch (err) {
            if (err.isAuth) {
                this.goLogin();
                return;
            }
            // 1014 是审核驳回（**没落库**），草稿留着让人改了再发
            wx.showToast({ title: err.message || '发送失败', icon: 'none' });
        } finally {
            this.setData({ sendingComment: false });
        }
    },

    /** 长按删评论：`canDelete` 是服务端算好的，false 的条目连长按都不该有反应。 */
    onLongPressComment(e) {
        const id = Number(e.currentTarget.dataset.id);
        const target = this.data.comments.find((item) => item.id === id);
        if (!target || !target.canDelete) {
            return;
        }
        wx.showModal({
            title: '删除这条评论？',
            content: '删除后无法恢复',
            confirmText: '删除',
            confirmColor: '#e54d42',
            success: async (res) => {
                if (!res.confirm) {
                    return;
                }
                await this.removeComment(id);
            },
        });
    },

    async removeComment(commentId) {
        const { familyId, diaryId } = this.data;
        try {
            const result = await api.deleteComment(familyId, diaryId, commentId);
            const next = this.data.comments.filter((item) => item.id !== commentId);
            this.setData({
                comments: next,
                // 被删的那条正在被引用时，把引用也取消——否则发出去会引用一条不存在的评论
                quote: this.data.quote && this.data.quote.id === commentId ? null : this.data.quote,
                diary: Object.assign({}, this.data.diary, {
                    commentCount: (result && result.commentCount) || next.length,
                }),
            });
        } catch (err) {
            if (err.code === 4009) {
                // 已经被删了（另一个端操作过）：从本地列表里摘掉，不报错
                this.setData({
                    comments: this.data.comments.filter((item) => item.id !== commentId),
                });
                return;
            }
            wx.showToast({ title: err.message || '删除失败', icon: 'none' });
        }
    },
});
