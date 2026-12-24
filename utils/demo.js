/**
 * 示例模式（demo）：没有账号也能看一套只读示例内容。
 *
 * 为什么放在 utils、并在 request.js 出口拦截：
 *   1. 所有页面只走 `api.js → request.js` 一个出口；示例态在那里对 GET 回 fixture、
 *      对写操作/上传一律拒绝，各页面不用改成"双数据源"。
 *   2. 是否进入示例由首页与登录页决定（见 pages/index、pages/login），本模块只管
 *      标志与数据；标志**只在内存**，不落 storage——冷启动重新按服务端开关判定，
 *      登录成功或退出登录立即失效。
 *
 * 三条硬规则：
 *   1. **只读**：写请求、上传、白名单外的 GET 一律拒绝 `9100`（页面 toast 提示登录后可用）。
 *   2. **不碰真实登录**：`/auth/**` 请求照常走真实网络（用户任何时候都能退出示例去登录）；
 *      `auth.ensureLogin` 在示例态直接短路，不伪造 token、不写 storage。
 *   3. **明确标注示例**：内容文本自带「示例」，图片全是「示例」占位图；首页/我的/详情等
 *      页面用 `demo.isOn()` 渲染示例提示条。
 *
 * 数据全是相对"今天"现算的虚构内容（8 个月大的示例宝宝），时间一久也不会出现
 * "2025 年的日记还在首页挂着"那种怪状态。
 */

const FAMILY_ID = 900001;
const CHILD_ID = 900002;
const CHILD_NAME = '小柚子';
const FAMILY_NAME = '示例之家';
const AUTHOR_USER_ID = 800001;
const AUTHOR_NAME = '示例妈妈';
const PHOTOS = [
    '/assets/demo/photo-1.jpg',
    '/assets/demo/photo-2.jpg',
    '/assets/demo/photo-3.jpg',
    '/assets/demo/photo-4.jpg',
];
const IMAGE_BASE = 940000;

/** 写操作/未知请求被拒绝时的统一文案（`request.js` 用它构造 403/9100） */
const MESSAGE = '示例模式仅供浏览，登录后可使用';

let active = false;

function isOn() {
    return active;
}

function enter() {
    if (active) {
        return;
    }
    active = true;
    // 清掉真实账号留下的家庭/宝宝上下文，示例态只认 fixture（900001 / 900002）；
    // 懒加载避免与 context.js 的 require 形成初始化期循环依赖
    try {
        require('./context').clear();
    } catch (e) {
        // 上下文清不掉也不影响示例浏览
    }
}

function exit() {
    if (!active) {
        return;
    }
    active = false;
    // 退出示例时把示例期间选中的“示例家庭/宝宝”清掉，别带给下一个真实账号
    try {
        require('./context').clear();
    } catch (e) {
        // 同上
    }
}

// ------------------------------------------------------------------ 时间工具

const DAY_MS = 24 * 60 * 60 * 1000;

function startOfDay(ts) {
    const d = new Date(ts);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
}

const TODAY_TS = startOfDay(Date.now());

/** 相对今天的第 n 天零点（0 = 今天，负数 = 过去） */
function atDay(offsetDays) {
    return TODAY_TS + offsetDays * DAY_MS;
}

function pad2(n) {
    return n < 10 ? `0${n}` : `${n}`;
}

/** 本地日 `YYYY-MM-DD` */
function ymd(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 本地月 `YYYY-MM` */
function ym(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

/** 示例宝宝的生日：今天往前推 8 个月（日期对齐到 28 号内，避免月末溢出） */
function birthTs() {
    const now = new Date();
    now.setHours(0, 0, 0, 0);
    const day = now.getDate();
    now.setDate(1);
    now.setMonth(now.getMonth() - 8);
    now.setDate(Math.min(day, 28));
    return now.getTime();
}

const BIRTHDAY_TS = birthTs();
const BIRTHDAY = ymd(BIRTHDAY_TS);

/** 月龄（月），与生长记录列表/曲线的 ageMonths 同源 */
function ageMonthsAt(ts) {
    return Math.round(((ts - BIRTHDAY_TS) / (30.4375 * DAY_MS)) * 10) / 10;
}

// ------------------------------------------------------------------ 账号 / 家庭

function me() {
    return {
        id: 0,
        username: 'demo',
        nickname: '示例访客',
        status: 'active',
        registerSource: 'demo',
        registeredAt: atDay(-30),
        usernameChangeCount: 0,
        usernameChangeable: false,
        hasPassword: false,
        wechatBound: false,
        isAdmin: false,
        canModerate: false,
    };
}

/** 示例家庭：可写=false 的权限位全关，页面按钮置灰而不是去调真实写接口 */
const CAPABILITIES = {
    canEditChild: false,
    canEditGrowth: false,
    canEditVaccine: false,
    canPost: false,
    canComment: false,
    canLike: false,
    canDeleteOwnDiary: false,
    canDeleteOwnComment: false,
};

function myFamilies() {
    return {
        families: [{
            familyId: FAMILY_ID,
            name: FAMILY_NAME,
            coverUrl: null,
            role: 'parent',
            isOwner: false,
            status: 'active',
            writable: true,
            memberCount: 3,
            maxMembers: 20,
            capabilities: CAPABILITIES,
            children: [{
                id: CHILD_ID,
                familyId: FAMILY_ID,
                name: CHILD_NAME,
                gender: 'unknown',
                birthday: BIRTHDAY,
                birthOrder: 1,
                sortOrder: 1,
                avatarFileId: null,
                backgroundFileId: null,
                avatarUrl: null,
                backgroundUrl: null,
                avatarFocusX: 0.5,
                avatarFocusY: 0.5,
                avatarZoom: 1,
                backgroundFocusX: 0.5,
                backgroundFocusY: 0.5,
                backgroundZoom: 1,
                pendingDelete: false,
                purgeAt: null,
            }],
        }],
        quotaLimit: 1,
        quotaUsed: 1,
    };
}

// ------------------------------------------------------------------ 日记

/**
 * 日记展示规格：正文与评论都是明确的示例文案；`comments` 里的时间是相对今天的小时数。
 */
const DIARY_SPECS = [
    {
        id: 9301,
        title: '第一次自己翻身（示例）',
        text: '示例内容：今天小柚子第一次自己翻过身来，全家都围在床边给他加油。这只是演示用的虚构记录，登录后可以写下自家宝宝的真实瞬间。',
        offset: -1,
        photos: [0, 1],
        likedByMe: true,
        likeCount: 2,
        likerLabels: '示例妈妈、示例外婆',
        comments: [
            {
                id: 960001,
                authorUserId: 800002,
                authorName: '示例爸爸',
                authorRelation: '爸爸',
                content: '示例评论：太棒啦，晚上回家要抱一抱！',
                hoursAgo: 20,
            },
            {
                id: 960002,
                authorUserId: 800003,
                authorName: '示例外婆',
                authorRelation: '外婆',
                content: '示例评论：记得拍张照片留作纪念呀。',
                hoursAgo: 16,
            },
        ],
    },
    {
        id: 9302,
        title: '阳台晒太阳（示例）',
        text: '示例内容：上午的太阳很暖，把小毯子铺在阳台上，小柚子晒着晒着就睡着了。',
        offset: -4,
        photos: [2],
        likedByMe: false,
        likeCount: 1,
        likerLabels: '示例爸爸',
        comments: [
            {
                id: 960003,
                authorUserId: 800002,
                authorName: '示例爸爸',
                authorRelation: '爸爸',
                content: '示例评论：晒得小脸红扑扑的。',
                hoursAgo: 70,
            },
        ],
    },
    {
        id: 9303,
        title: '八个月体检小记（示例）',
        text: '示例内容：今天去社区做例行体检，身高体重都在正常范围里，医生夸小柚子长得很结实。本条为无配图的示例记录。',
        offset: -36,
        photos: [],
        likedByMe: false,
        likeCount: 0,
        likerLabels: '',
        comments: [],
    },
    {
        id: 9304,
        title: '学会自己坐啦（示例）',
        text: '示例内容：在爬行垫上玩着玩着，小柚子忽然自己坐了起来，还回头冲我们笑。示例内容均为虚构。',
        offset: -72,
        photos: [3, 2],
        likedByMe: false,
        likeCount: 3,
        likerLabels: '示例爸爸、示例妈妈、示例外婆',
        comments: [],
    },
];

function diaryTime(spec) {
    // 固定在当天上午 10 点，时间显示稳定、不会因为执行时刻不同跳来跳去
    return atDay(spec.offset) + 10 * 60 * 60 * 1000;
}

function diaryCards() {
    return DIARY_SPECS.map((spec) => {
        const photos = spec.photos.map((index) => PHOTOS[index]);
        return {
            id: spec.id,
            title: spec.title,
            textContent: spec.text,
            imageCount: photos.length,
            likeCount: spec.likeCount || 0,
            commentCount: (spec.comments || []).length,
            postTime: diaryTime(spec),
            coverUrl: photos[0] || null,
            secondCoverUrl: photos[1] || null,
            auditStatus: 'pass',
            manualAuditStatus: 'none',
            likedByMe: Boolean(spec.likedByMe),
            likerLabels: spec.likerLabels || '',
            myRelation: '示例妈妈',
        };
    });
}

function timeline(query) {
    let list = diaryCards();
    if (query.month) {
        list = list.filter((item) => ym(item.postTime) === query.month);
    }
    if (query.day) {
        list = list.filter((item) => ymd(item.postTime) === query.day);
    }
    const limit = Math.max(1, Number(query.limit) || 10);
    return list.slice(0, limit);
}

function calendar() {
    const counts = {};
    diaryCards().forEach((item) => {
        const date = ymd(item.postTime);
        counts[date] = (counts[date] || 0) + 1;
    });
    return Object.keys(counts)
        .sort()
        .reverse()
        .map((date) => ({ date, count: counts[date] }));
}

function searchDiaries(query) {
    const keyword = String(query.q || '').trim().toLowerCase();
    if (!keyword) {
        return [];
    }
    const limit = Math.max(1, Number(query.limit) || 10);
    return diaryCards()
        .filter((item) => `${item.title}\n${item.textContent}`.toLowerCase().indexOf(keyword) >= 0)
        .slice(0, limit);
}

/** 示例宝宝只有 8 个月大，不存在"往年同月日"，返回空数组不凭空编历史 */
function onThisDay() {
    return [];
}

function diaryDetail(id) {
    const spec = DIARY_SPECS.find((item) => item.id === id);
    if (!spec) {
        return undefined;
    }
    const card = diaryCards().find((item) => item.id === id);
    return {
        id: card.id,
        familyId: FAMILY_ID,
        childId: CHILD_ID,
        childName: CHILD_NAME,
        childBirthday: BIRTHDAY,
        authorUserId: AUTHOR_USER_ID,
        authorName: AUTHOR_NAME,
        authorRelation: '妈妈',
        mine: false,
        title: card.title,
        textContent: card.textContent,
        imageCount: card.imageCount,
        likeCount: card.likeCount,
        commentCount: card.commentCount,
        postTime: card.postTime,
        createdAt: card.postTime,
        status: 'normal',
        auditStatus: 'pass',
        auditRejectReason: null,
        manualAuditStatus: 'none',
        manualAuditReason: null,
        titleAuditStatus: 'pass',
        titleAuditReason: null,
        textAuditStatus: 'pass',
        textAuditReason: null,
        editCount: 0,
        canEdit: false,
        canDelete: false,
        likedByMe: card.likedByMe,
        canLike: false,
        canComment: false,
        images: spec.photos.map((photoIndex, sortNo) => ({
            fileId: IMAGE_BASE + spec.id * 10 + sortNo,
            url: PHOTOS[photoIndex],
            previewUrl: PHOTOS[photoIndex],
            thumbUrl: PHOTOS[photoIndex],
            width: 480,
            height: 480,
            sortNo,
            auditStatus: 'pass',
            auditReason: '',
        })),
        location: null,
    };
}

function commentsOf(diaryId) {
    const spec = DIARY_SPECS.find((item) => item.id === diaryId);
    if (!spec) {
        return undefined;
    }
    return (spec.comments || []).map((comment) => ({
        id: comment.id,
        authorUserId: comment.authorUserId,
        authorName: comment.authorName,
        authorRelation: comment.authorRelation,
        mine: false,
        quoteCommentId: null,
        quoteContent: null,
        quoteAuthorName: null,
        contentType: 'text',
        content: comment.content,
        createdAt: Date.now() - comment.hoursAgo * 60 * 60 * 1000,
        canDelete: false,
        auditStatus: 'pass',
        auditReason: null,
    }));
}

// ------------------------------------------------------------------ 相册

function allAlbumImages() {
    const list = [];
    DIARY_SPECS.forEach((spec) => {
        const postTime = diaryTime(spec);
        const month = ym(postTime);
        spec.photos.forEach((photoIndex, sortNo) => {
            list.push({
                fileId: IMAGE_BASE + spec.id * 10 + sortNo,
                url: PHOTOS[photoIndex],
                previewUrl: PHOTOS[photoIndex],
                thumbUrl: PHOTOS[photoIndex],
                width: 480,
                height: 480,
                diaryId: spec.id,
                sortNo,
                postTime,
                month,
            });
        });
    });
    list.sort((a, b) => b.postTime - a.postTime
        || b.diaryId - a.diaryId
        || a.sortNo - b.sortNo);
    const totals = {};
    list.forEach((item) => {
        totals[item.month] = (totals[item.month] || 0) + 1;
    });
    return list.map((item) => ({ ...item, monthTotal: totals[item.month] }));
}

function albumImages(query) {
    let list = allAlbumImages();
    if (query.month) {
        list = list.filter((item) => item.month === query.month);
    }
    const limit = Math.max(1, Number(query.limit) || 60);
    return { images: list.slice(0, limit), nextCursor: null, hasMore: false };
}

function albumMonths() {
    const list = allAlbumImages();
    const months = [];
    const byMonth = {};
    list.forEach((item) => {
        let bucket = byMonth[item.month];
        if (!bucket) {
            bucket = {
                month: item.month,
                imageCount: 0,
                coverUrl: item.url,
                coverWidth: item.width,
                coverHeight: item.height,
            };
            byMonth[item.month] = bucket;
            months.push(bucket);
        }
        bucket.imageCount += 1;
    });
    // 列表已经按时间倒序：每个桶第一次见到的就是最新一张，正好当封面
    return months;
}

/** 当前示例宝宝不到 1 岁：没有「历史上的今天」，入口整条不渲染 */
function albumTodaySummary() {
    return { count: 0, coverUrls: [] };
}

function albumTodayImages() {
    return { images: [], nextCursor: null, hasMore: false };
}

// ------------------------------------------------------------------ 生长记录

const GROWTH_SPECS = [
    { id: 9801, offset: -215, heightCm: 58.5, weightKg: 5.6, headCm: 39.5 },
    { id: 9802, offset: -170, heightCm: 62.0, weightKg: 6.8, headCm: 41.2 },
    { id: 9803, offset: -120, heightCm: 66.0, weightKg: 7.6, headCm: 42.6 },
    { id: 9804, offset: -65, heightCm: 69.0, weightKg: 8.4, headCm: 43.6 },
    { id: 9805, offset: -10, heightCm: 71.2, weightKg: 9.0, headCm: 44.4 },
];

function growthItems() {
    return GROWTH_SPECS.map((spec) => {
        const measuredTs = atDay(spec.offset);
        return {
            id: spec.id,
            measuredOn: ymd(measuredTs),
            ageMonths: ageMonthsAt(measuredTs),
            heightCm: spec.heightCm,
            weightKg: spec.weightKg,
            headCm: spec.headCm,
            recordedByName: '示例妈妈',
            recordedByRelation: '妈妈',
            createdAt: measuredTs + 10 * 60 * 60 * 1000,
        };
    }).sort((a, b) => b.measuredOn.localeCompare(a.measuredOn));
}

function growthPage() {
    const items = growthItems();
    return { total: items.length, page: 1, pageSize: 20, items };
}

const GROWTH_METRIC_FIELDS = {
    height: { field: 'heightCm', unit: 'cm' },
    weight: { field: 'weightKg', unit: 'kg' },
    head: { field: 'headCm', unit: 'cm' },
};

function growthSeries(metric) {
    const config = GROWTH_METRIC_FIELDS[metric] || GROWTH_METRIC_FIELDS.height;
    const points = GROWTH_SPECS
        .map((spec) => {
            const measuredTs = atDay(spec.offset);
            return {
                recordId: spec.id,
                measuredOn: ymd(measuredTs),
                ageMonths: ageMonthsAt(measuredTs),
                value: spec[config.field],
            };
        })
        .sort((a, b) => a.ageMonths - b.ageMonths);
    // 示例不编造"同龄参考曲线"：reference=null 时页面只画自家点并说明原因
    return {
        metric: GROWTH_METRIC_FIELDS[metric] ? metric : 'height',
        unit: config.unit,
        reference: null,
        points,
    };
}

// ------------------------------------------------------------------ 疫苗接种

/**
 * 示例接种计划：已打 4 针（含 2 针出生时），还有 3 针待接种；
 * 最近一针在 3 天后 → 首页"下次接种"提醒条能完整演示出来。
 */
const VACCINE_SPECS = [
    {
        id: 9901, name: '乙肝疫苗', vaccineId: 501, schemeId: 601, doseNo: 1, doseTotal: 3,
        groupKey: 'grp_1', groupIndex: 1, ageMonth: 0, status: 'done',
        plannedOffset: 0, vaccinatedOffset: 0,
    },
    {
        id: 9902, name: '卡介苗', vaccineId: 502, schemeId: 602, doseNo: 1, doseTotal: 1,
        groupKey: 'grp_2', groupIndex: 1, ageMonth: 0, status: 'done',
        plannedOffset: 0, vaccinatedOffset: 0,
    },
    {
        id: 9903, name: '乙肝疫苗', vaccineId: 501, schemeId: 601, doseNo: 2, doseTotal: 3,
        groupKey: 'grp_1', groupIndex: 1, ageMonth: 1, status: 'done',
        plannedOffset: 30, vaccinatedOffset: 31,
    },
    {
        id: 9904, name: '百白破疫苗', vaccineId: 504, schemeId: 604, doseNo: 1, doseTotal: 4,
        groupKey: 'grp_4', groupIndex: 1, ageMonth: 3, status: 'done',
        plannedOffset: 92, vaccinatedOffset: 94,
    },
    {
        id: 9905, name: '麻腮风疫苗', vaccineId: 503, schemeId: 603, doseNo: 1, doseTotal: 2,
        groupKey: 'grp_3', groupIndex: 1, ageMonth: 8, status: 'pending', plannedOffset: 3,
    },
    {
        id: 9906, name: '乙脑减毒活疫苗', vaccineId: 505, schemeId: 605, doseNo: 1, doseTotal: 2,
        groupKey: 'grp_5', groupIndex: 1, ageMonth: 8, status: 'pending', plannedOffset: 18,
    },
    {
        id: 9907, name: '百白破疫苗', vaccineId: 504, schemeId: 604, doseNo: 4, doseTotal: 4,
        groupKey: 'grp_4', groupIndex: 1, ageMonth: 18, status: 'pending', plannedOffset: 300,
    },
];

function stageLabelOf(ageMonth) {
    if (ageMonth === 0) {
        return '出生';
    }
    if (ageMonth < 24) {
        return `${ageMonth}月龄`;
    }
    if (ageMonth % 12 === 0) {
        return `${ageMonth / 12}周岁`;
    }
    return `${Math.floor(ageMonth / 12)}岁${ageMonth % 12}个月`;
}

function vaccineItem(spec) {
    const done = spec.status === 'done';
    const plannedTs = done
        ? BIRTHDAY_TS + spec.plannedOffset * DAY_MS
        : atDay(spec.plannedOffset);
    const plannedOn = ymd(plannedTs);
    const today = ymd(atDay(0));
    return {
        id: spec.id,
        source: 'auto',
        groupKey: spec.groupKey,
        groupTitle: spec.name,
        groupIndex: spec.groupIndex,
        vaccineId: spec.vaccineId,
        vaccineCode: `demo_${spec.vaccineId}`,
        vaccineName: spec.name,
        customName: null,
        category: 'free',
        schemeId: spec.schemeId,
        schemeName: '示例免疫程序',
        doseNo: spec.doseNo,
        doseTotal: spec.doseTotal,
        doseLabel: `第${spec.doseNo}/${spec.doseTotal}剂`,
        isFree: true,
        plannedOn,
        offsetDays: spec.plannedOffset,
        status: spec.status,
        overdue: !done && plannedOn < today,
        overdueDays: 0,
        vaccinatedOn: done ? ymd(BIRTHDAY_TS + spec.vaccinatedOffset * DAY_MS) : null,
        place: done ? '示例社区卫生服务中心' : null,
        note: null,
        skipReason: null,
        recordedByName: done ? '示例妈妈' : null,
        createdAt: plannedTs,
        // 权限位全关：示例态所有操作按钮置灰，页面不会发出写请求
        canRecord: false,
        canUndo: false,
        canSkip: false,
        canRemove: false,
        canRemoveGroup: false,
        canShift: false,
    };
}

function vaccinationSummary() {
    const items = VACCINE_SPECS.map(vaccineItem);
    const done = items.filter((item) => item.status === 'done').length;
    const pendingItems = items.filter((item) => item.status === 'pending');
    const today = ymd(atDay(0));
    const overdue = pendingItems.filter((item) => item.plannedOn < today).length;
    const first = pendingItems.slice().sort((a, b) => a.plannedOn.localeCompare(b.plannedOn))[0];
    const firstSpec = first ? VACCINE_SPECS.find((spec) => spec.id === first.id) : null;
    return {
        total: items.length,
        done,
        pending: pendingItems.length,
        skipped: 0,
        hiddenSkipped: 0,
        overdue,
        next: first ? {
            itemId: first.id,
            title: first.vaccineName,
            doseLabel: first.doseLabel,
            plannedOn: first.plannedOn,
            daysUntil: firstSpec ? firstSpec.plannedOffset : 0,
        } : null,
    };
}

function vaccinationTimeline(query) {
    const items = VACCINE_SPECS.map(vaccineItem);
    const byAge = {};
    items.forEach((item) => {
        const spec = VACCINE_SPECS.find((row) => row.id === item.id);
        const ageMonth = spec ? spec.ageMonth : 0;
        if (!byAge[ageMonth]) {
            byAge[ageMonth] = [];
        }
        byAge[ageMonth].push(item);
    });
    const groups = Object.keys(byAge)
        .map((key) => Number(key))
        .sort((a, b) => a - b)
        .map((ageMonth) => ({
            stageLabel: stageLabelOf(ageMonth),
            ageMonth,
            items: byAge[ageMonth].slice().sort((a, b) => a.doseNo - b.doseNo),
        }));
    return {
        childId: CHILD_ID,
        birthday: BIRTHDAY,
        today: ymd(atDay(0)),
        includeSkipped: query.includeSkipped === 'true',
        summary: vaccinationSummary(),
        groups,
    };
}

function vaccinationDetail(vaccineId) {
    const spec = VACCINE_SPECS.find((item) => item.vaccineId === vaccineId);
    if (!spec) {
        return undefined;
    }
    const doseTotal = spec.doseTotal || 1;
    const ages = [0, 1, 3, 6, 8, 18, 24];
    return {
        vaccineId,
        code: `demo_${vaccineId}`,
        name: spec.name,
        category: 'free',
        autoAdd: true,
        allFree: true,
        preventDiseases: '（示例）相关传染病',
        targetGroup: '（示例）适龄儿童',
        routeText: '（示例）按接种门诊要求接种',
        priceText: '（示例）免疫规划疫苗，免费',
        introText: '这是示例疫苗说明文字：示例内容均为虚构，仅用于演示接种详情页的排版。',
        contraText: '（示例）接种前请如实告知健康状况，具体禁忌以说明书与接种医生意见为准。',
        contraindicationText: '1．（示例）对疫苗成分严重过敏者。\n2．（示例）急性疾病或发热期暂缓接种。',
        cautionText: '（示例）接种后现场留观30分钟；具体以接种门诊安排为准。',
        adverseReactionText: '（示例）接种部位红肿、疼痛，一过性发热，多可自行缓解。',
        catchupText: '（示例）未按程序完成接种者，应尽早补齐未完成剂次；示例内容不构成接种建议。',
        sourceNote: '示例数据',
        diseases: [{ diseaseId: 9101, name: '（示例）相关传染病' }],
        schemes: [{
            schemeId: spec.schemeId,
            name: '示例免疫程序',
            descText: `（示例）共 ${doseTotal} 剂`,
            startMonth: 0,
            isDefault: true,
            autoAdd: true,
            doses: Array.from({ length: doseTotal }, (_, index) => ({
                doseNo: index + 1,
                ageMonth: ages[Math.min(index, ages.length - 1)],
                isFree: true,
                note: '示例',
            })),
            groupCount: 0,
            groups: [],
        }],
        disclaimer: '示例内容，不构成任何医疗建议；实际接种请以接种门诊安排为准。',
    };
}

function vaccinationDisease(diseaseId) {
    if (diseaseId !== 9101) {
        return undefined;
    }
    return {
        diseaseId: 9101,
        code: 'demo_disease',
        name: '（示例）相关传染病',
        summary: '（示例）用于演示疾病介绍页的虚构疾病。',
        introText: '这是示例疾病简介：示例内容均为虚构，仅用于演示疾病介绍页的排版与跳转。',
        preventionText: '（示例）按时接种相应疫苗、注意日常卫生，可降低感染风险。',
        sourceNote: '示例数据',
        vaccines: [
            { vaccineId: 501, code: 'demo_501', name: '乙肝疫苗', category: 'nepi', added: true, groupCount: 1 },
            { vaccineId: 503, code: 'demo_503', name: '麻腮风疫苗', category: 'nepi', added: true, groupCount: 1 },
        ],
        disclaimer: '示例内容，不构成任何医疗建议；实际接种请以接种门诊安排为准。',
    };
}

// ------------------------------------------------------------------ 路由

function parseQuery(query) {
    const out = {};
    if (!query) {
        return out;
    }
    query.split('&').forEach((pair) => {
        if (!pair) {
            return;
        }
        const index = pair.indexOf('=');
        const key = index >= 0 ? pair.slice(0, index) : pair;
        const raw = index >= 0 ? pair.slice(index + 1) : '';
        let value = raw.replace(/\+/g, ' ');
        try {
            value = decodeURIComponent(value);
        } catch (err) {
            // 非法转义按原样用，不能因为一个查询串把整页示例打挂
        }
        out[key] = value;
    });
    return out;
}

function resolveGet(path, query) {
    if (path === '/me') {
        return me();
    }
    if (path === '/families') {
        return myFamilies();
    }
    if (path === '/invites/pending') {
        return [];
    }
    if (path === '/auth/entry-config') {
        return { demoEnabled: true };
    }

    let match = /^\/families\/\d+\/diaries(?:\/(.+))?$/.exec(path);
    if (match) {
        const tail = match[1] || '';
        if (!tail) {
            return timeline(query);
        }
        if (tail === 'calendar') {
            return calendar();
        }
        if (tail === 'search') {
            return searchDiaries(query);
        }
        if (tail === 'on-this-day') {
            // 示例宝宝只有 8 个月大：没有往年同月同日的历史，空数组不凭空编（锚定模式同样为空）
            return onThisDay();
        }
        if (tail === 'album/months') {
            return albumMonths();
        }
        if (tail === 'album') {
            return albumImages(query);
        }
        if (tail === 'album/on-this-day/summary') {
            return albumTodaySummary();
        }
        if (tail === 'album/on-this-day') {
            return albumTodayImages();
        }
        const detail = /^(\d+)$/.exec(tail);
        if (detail) {
            return diaryDetail(Number(detail[1]));
        }
        const comments = /^(\d+)\/comments$/.exec(tail);
        if (comments) {
            return commentsOf(Number(comments[1]));
        }
        const likes = /^(\d+)\/likes$/.exec(tail);
        if (likes) {
            return [];
        }
        return undefined;
    }

    if (/^\/families\/\d+\/children\/\d+\/growth$/.test(path)) {
        return growthPage();
    }
    if (/^\/families\/\d+\/children\/\d+\/growth\/series$/.test(path)) {
        return growthSeries(query.metric || 'height');
    }
    if (/^\/families\/\d+\/children\/\d+\/vaccinations$/.test(path)) {
        return vaccinationTimeline(query);
    }
    if (/^\/families\/\d+\/children\/\d+\/vaccinations\/summary$/.test(path)) {
        return vaccinationSummary();
    }
    if (/^\/families\/\d+\/children\/\d+\/vaccinations\/catalog\/?$/.test(path)) {
        return [];
    }
    match = /^\/families\/\d+\/children\/\d+\/vaccinations\/catalog\/(\d+)$/.exec(path);
    if (match) {
        return vaccinationDetail(Number(match[1]));
    }
    match = /^\/families\/\d+\/children\/\d+\/vaccinations\/diseases\/(\d+)$/.exec(path);
    if (match) {
        return vaccinationDisease(Number(match[1]));
    }
    return undefined;
}

/**
 * 给 `request.js` 用：示例态下解析一个只读请求。
 *
 * @param {{url:string, method?:string}} options
 * @returns {{data:any}|null} 命中 fixture 返回 `{data}`；写请求 / 未覆盖的路径返回 null（由调用方拒绝）
 */
function resolve(options) {
    const method = String((options && options.method) || 'GET').toUpperCase();
    if (method !== 'GET') {
        return null;
    }
    const rawUrl = String((options && options.url) || '');
    const index = rawUrl.indexOf('?');
    const path = index >= 0 ? rawUrl.slice(0, index) : rawUrl;
    const query = parseQuery(index >= 0 ? rawUrl.slice(index + 1) : '');
    const value = resolveGet(path, query);
    if (value === undefined) {
        return null;
    }
    // 深拷贝：页面可能就地改数组/对象，不能让下一次请求读到被改脏的 fixture
    return { data: JSON.parse(JSON.stringify(value)) };
}

module.exports = {
    MESSAGE,
    isOn,
    enter,
    exit,
    resolve,
};
