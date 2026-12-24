/**
 * 业务接口封装。字段名**严格按契约**（baby-growth/docs/api/）：
 *   - 宝宝列表项的主键叫 `id`，但发日记请求里叫 `childId`（不对称，照抄会 400/1008）
 *   - 发日记请求字段是 `content`，时间轴返回是 `textContent`
 *
 * 只做两件事：拼参数、401 时重登重试一次。业务判断留给页面。
 */
const { request, upload } = require('./request');
const auth = require('./auth');

/**
 * 带 token 的调用：遇到 401（token 过期/密钥轮换/用户被删）先重新登录再重试一次。
 * 只重试一次——重登后仍 401 说明账号侧有问题，继续重试只会变成死循环。
 */
/**
 * 把接口返回的站内相对路径（`/files/...`）拼成可直接放进 `<image src>` 的绝对地址。
 *
 * `apiBaseUrl` 带 `/api` 前缀，图片不带——所以这里要把 `/api` 摘掉，不是简单拼接。
 * 换域名时只改 app.js 一处，这里自动跟着走。
 */
function mediaUrl(path) {
    if (!path) {
        return '';
    }
    if (/^https?:\/\//.test(path)) {
        return path;
    }
    // 示例图片是包内本地资源（/assets/demo/...），不能拼上服务端 origin
    if (path.indexOf('/assets/') === 0 || path.indexOf('data:') === 0) {
        return path;
    }
    const base = getApp().globalData.apiBaseUrl || '';
    const origin = base.replace(/\/api\/?$/, '');
    return `${origin}${path.charAt(0) === '/' ? '' : '/'}${path}`;
}

async function call(options) {
    try {
        return await request(options);
    } catch (err) {
        if (!err.isAuth) {
            throw err;
        }
        const login = await auth.relogin();
        // 主动退出后不该有任何请求在飞；真出现了也别在无 token 状态重试，
        // 那样只会拿第二个 401，把"已退出"变成一个看不懂的错误态
        if (login && login.needLogin) {
            throw err;
        }
        return request(options);
    }
}

/**
 * 入口配置（公开只读）：`{ demoEnabled }`。
 *
 * 未登录时先读它，决定无账号分支是进示例态还是照旧弹登录页；管理员在后台
 * `demo_mode_enabled` 开关改完立即反映（不做前端长缓存，避免开关关掉后旧客户端还进示例）。
 */
function entryConfig() {
    return call({ url: '/auth/entry-config' });
}

/** 我的家庭列表：{ families, quotaLimit, quotaUsed } */
function myFamilies() {
    return call({ url: '/families' });
}

/** 建家庭 → { familyId } */
function createFamily(name) {
    return call({ url: '/families', method: 'POST', data: { name } });
}

/**
 * 单个家庭的资料 → `{ familyId, name, coverFileId, coverUrl, status, canEdit }`
 *
 * `coverFileId` 与 `coverUrl` 一起给：前者用来在"从相册选封面"里高亮当前那张，
 * 后者用来渲染。只给 URL 的话，前端得从路径反解 id——那是把存储路径当协议用。
 *
 * `coverUrl` 可能是 `null`（封面图所在日记被删进回收站、又被清理了），
 * 这时画默认底图即可，不要当成加载失败。
 */
function familyProfile(familyId) {
    return call({ url: `/families/${familyId}` });
}

/**
 * 改家庭名与封面（仅创建者）→ 最新资料。
 *
 * **整包替换**：`coverFileId` 不传 = 清除封面。只想改名时也必须把当前封面 id 带上，
 * 否则会把封面清掉——这是 PUT 语义，不是"只改传了的字段"。
 */
function updateFamily(familyId, { name, coverFileId }) {
    return call({
        url: `/families/${familyId}`,
        method: 'PUT',
        data: { name, coverFileId: coverFileId == null ? null : coverFileId },
    });
}

/** 加宝宝 → { childId } */
function addChild(familyId, child) {
    return call({
        url: `/families/${familyId}/children`,
        method: 'POST',
        data: {
            name: child.name,
            gender: child.gender || 'unknown',
            birthday: child.birthday,
        },
    });
}

/**
 * 宝宝档案详情：编辑页回填 + 称谓管理共用。
 *
 * `canEdit` / `canDelete` / `canSetRelation` 是服务端算好的，页面直接用。
 * `activeDiaryCount > 0` 时不能删档案（403/3015），按钮该一开始就是灰的。
 */
function childDetail(familyId, childId) {
    return call({ url: `/families/${familyId}/children/${childId}` });
}

/** 编辑宝宝档案（整包替换）→ 最新的 ChildDetail */
function updateChild(familyId, childId, child) {
    return call({
        url: `/families/${familyId}/children/${childId}`,
        method: 'PUT',
        data: {
            name: child.name,
            gender: child.gender || 'unknown',
            birthday: child.birthday,
            // 整包提交：不带上就等于把图和背景清空，即使是"这次只改名字"
            avatarFileId: child.avatarFileId == null ? null : child.avatarFileId,
            backgroundFileId: child.backgroundFileId == null ? null : child.backgroundFileId,
            // 显示焦点（0..1）：图没换也要带上，否则整包提交会把焦点重置成居中
            avatarFocusX: child.avatarFocusX,
            avatarFocusY: child.avatarFocusY,
            avatarZoom: child.avatarZoom,
            backgroundFocusX: child.backgroundFocusX,
            backgroundFocusY: child.backgroundFocusY,
            backgroundZoom: child.backgroundZoom,
        },
    });
}

/** 整包重排宝宝展示顺序：数组顺序就是新顺序。 */
function reorderChildren(familyId, childIds) {
    return call({
        url: `/families/${familyId}/children/order`,
        method: 'PUT',
        data: { childIds },
    });
}

/**
 * 解绑小孩账号（仅创建者）→ 最新 ChildDetail。
 *
 * 做三件事：解除绑定、清掉"本人"关系、**把那个账号请出家庭**——所以文案要说清
 * "对方将退出这个家庭"，别让用户以为只是"断开关联"。
 * 档案没绑定时是 409/5010，不是失败提示级别的错，重拉一次即可。
 */
function unbindChildAccount(familyId, childId) {
    return call({
        url: `/families/${familyId}/children/${childId}/binding`,
        method: 'DELETE',
    });
}

/**
 * 申请删除宝宝档案（仅创建者）→ 最新 ChildDetail。
 *
 * 第一下点击不是真删：档案进入 7 天待删除，期间全家可读、谁都不能写，
 * 创建者可以撤销。名下有活跃日记仍是 403/3015；重复申请是 409/5016。
 */
function deleteChild(familyId, childId) {
    return call({ url: `/families/${familyId}/children/${childId}`, method: 'DELETE' });
}

/** 撤销删除（仅创建者）→ 最新 ChildDetail。当前不在删除中时 409/5017。 */
function cancelChildDelete(familyId, childId) {
    return call({
        url: `/families/${familyId}/children/${childId}/cancel-delete`,
        method: 'POST',
    });
}

/**
 * 设置某个家人对这个宝宝的称谓。
 * `relation` 传 null 表示清除（显示"家庭成员"）——不要传空串，服务端虽然会归一，
 * 但空串在 URL/日志里都看不出"这是故意的还是漏了"。
 */
function setChildRelation(familyId, childId, memberId, relation) {
    return call({
        url: `/families/${familyId}/children/${childId}/relations/${memberId}`,
        method: 'PUT',
        data: { relation: relation || null },
    });
}

/**
 * 时间轴（游标分页，**没有 total / hasMore**：返回条数 < limit 即到底）。
 *
 * `month` / `day` 是可选的归档筛选（跳到某个月 / 某一天）：都是**本地时间**串
 * （`yyyy-MM` / `yyyy-MM-dd`），服务端按 `app.album.tz-offset-minutes` 换算边界。
 * 前端不要自己算时间戳——那是两套时区算法，月末月初必错一格。两者最多传一个。
 *
 * @param {number} familyId
 * @param {{childId:number, limit?:number, month?:string, day?:string,
 *          cursorTime?:number, cursorId?:number}} params
 * @returns {Promise<Array<{id:number,title:string,textContent:string,imageCount:number,postTime:number}>>}
 */
function timeline(familyId, params) {
    const { childId, limit = 10, month, day, cursorTime, cursorId } = params;
    let url = `/families/${familyId}/diaries?childId=${childId}&limit=${limit}`;
    if (month) {
        url += `&month=${encodeURIComponent(month)}`;
    }
    if (day) {
        url += `&day=${encodeURIComponent(day)}`;
    }
    // 游标必须成对出现：只传一个会让后端按"从头开始"或"跨过边界"，翻页会重或漏
    if (cursorTime != null && cursorId != null) {
        url += `&cursorTime=${cursorTime}&cursorId=${cursorId}`;
    }
    return call({ url });
}

/**
 * 归档日历：有记录的本地日 + 准确条数，倒序。
 *
 * 返回 `[{date:'2026-11-01', count:2}]`；年 / 月两级索引由前端按 `date` 前缀分组。
 * 条数必须用这里的 count 显示，不能数已加载的条目——数出来的数一定偏小。
 */
function diaryCalendar(familyId, childId) {
    return call({ url: `/families/${familyId}/diaries/calendar?childId=${childId}` });
}

/**
 * 关键词搜索：标题或正文包含 `q`，游标分页同时间轴。
 *
 * 空白关键词不要发请求（服务端回 400/1000）；页面用回车/点搜索才调用，
 * 不做输入即查——中文输入法每个按键都发一次，同 IP 频控会先被打满。
 *
 * @param {{childId:number, q:string, limit?:number, cursorTime?:number, cursorId?:number}} params
 */
function searchDiaries(familyId, params) {
    const { childId, q, limit = 10, cursorTime, cursorId } = params;
    let url = `/families/${familyId}/diaries/search?childId=${childId}`
        + `&q=${encodeURIComponent(q)}&limit=${limit}`;
    if (cursorTime != null && cursorId != null) {
        url += `&cursorTime=${cursorTime}&cursorId=${cursorId}`;
    }
    return call({ url });
}

/**
 * 历史上的今天：同月同日的记录（时间倒序，最多 50 条）。没有历史时返回空数组。
 *
 * 不传 diaryId：往年同日（不含今天）；传了 diaryId：以那条日记的本地月日为锚点，
 * 并列同一宝宝、同月同日的其他日记（排除它自己，同样不含今天）。
 */
function onThisDay(familyId, childId, diaryId) {
    let url = `/families/${familyId}/diaries/on-this-day?childId=${childId}`;
    if (diaryId) {
        url += `&diaryId=${diaryId}`;
    }
    return call({ url });
}

/**
 * 相册图流（按月折叠成宫格）。
 *
 * `month` 是**本地月**（`yyyy-MM`），不是 UTC 月：服务端按 `app.album.tz-offset-minutes`
 * 换算。前端不要自己算月份边界再传时间戳——那是两套时区算法，月末月初必错一格。
 *
 * 游标是**三元组** `(time, diaryId, sortNo)`：同一条日记的 9 张图 time 与 diaryId 完全相同，
 * 少传 sortNo 会让第 2–9 张在翻页时被整段跳过。
 *
 * @param {number} familyId
 * @param {{childId?:number,month?:string,limit?:number,
 *   cursor?:{time:number,diaryId:number,sortNo:number}}} params
 * @returns {Promise<{images:Array,nextCursor:Object|null,hasMore:boolean}>}
 */
function albumImages(familyId, params) {
    const { childId, month, limit = 60, cursor } = params || {};
    let url = `/families/${familyId}/diaries/album?limit=${limit}`;
    if (childId) {
        url += `&childId=${childId}`;
    }
    if (month) {
        url += `&month=${month}`;
    }
    if (cursor && cursor.time != null && cursor.diaryId != null && cursor.sortNo != null) {
        url += `&cursorTime=${cursor.time}&cursorDiaryId=${cursor.diaryId}`
            + `&cursorSortNo=${cursor.sortNo}`;
    }
    return call({ url });
}

/**
 * 相册月份索引 → `[{ month, imageCount, coverUrl, coverWidth, coverHeight }]`，月份倒序。
 *
 * 张数必须来自这里，不能让前端数已加载的图：滚动到一半时数出来的数一定偏小，
 * 用户看到"11 月 12 张"点进去却有 42 张，会觉得相册丢了东西。
 */
function albumMonths(familyId, childId) {
    const suffix = childId ? `?childId=${childId}` : '';
    return call({ url: `/families/${familyId}/diaries/album/months${suffix}` });
}

/**
 * 相册「历史上的今天」摘要 → `{ count, coverUrls }`。
 *
 * 不传日期：服务端按本地时区取「今天」并算往年同月日的张数。`childId` 可选
 * （不传 = 全家，传了 = 只看这个宝宝），与相册 scope 一致。
 * `count=0` 时 `coverUrls` 为空数组，前端整条入口横幅不渲染。
 */
function albumTodaySummary(familyId, childId) {
    const suffix = childId ? `?childId=${childId}` : '';
    return call({ url: `/families/${familyId}/diaries/album/on-this-day/summary${suffix}` });
}

/**
 * 相册「历史上的今天」图片流（往年同月日，不含今天）。
 *
 * 游标三元组与 `albumImages` 完全一致；每张带 `day`（本地日 yyyy-MM-dd）与
 * `dayTotal`（该日准确张数，翻页不变）。
 *
 * @param {number} familyId
 * @param {{childId?:number,limit?:number,
 *   cursor?:{time:number,diaryId:number,sortNo:number}}} params
 * @returns {Promise<{images:Array,nextCursor:Object|null,hasMore:boolean}>}
 */
function albumTodayImages(familyId, params) {
    const { childId, limit = 60, cursor } = params || {};
    let url = `/families/${familyId}/diaries/album/on-this-day?limit=${limit}`;
    if (childId) {
        url += `&childId=${childId}`;
    }
    if (cursor && cursor.time != null && cursor.diaryId != null && cursor.sortNo != null) {
        url += `&cursorTime=${cursor.time}&cursorDiaryId=${cursor.diaryId}`
            + `&cursorSortNo=${cursor.sortNo}`;
    }
    return call({ url });
}

/**
 * 发日记 → { diaryId, auditStatus }
 * `auditStatus` 三种值都要处理：pass（回时间轴）、auditing（显示"审核中"，内容已存下）、
 * reject 不会走到这里——它返回 400/1014，走 catch。
 *
 * 图片走两阶段：先 `uploadImage` 拿 `fileId`，再把 id 数组放进 `fileIds`。
 * **没有 `imageCount`**：数量由服务端从图里数，前端报的数字会和实际对不上。
 *
 * **一条日记可以关联多个宝宝**：传 `childIds`（至少 1 个，按家庭宝宝顺序归一化，第一个是主归属）；
 * 老的单值 `childId` 仍兼容，被当成 `childIds: [childId]`。不传 `childIds` 时才回落到 `childId`。
 *
 * @param {number} familyId
 * @param {{childIds?:number[], childId?:number, title?:string, content?:string, fileIds?:number[],
 *          postTime?:number, location?:{name:string,address:string,latitude:number,longitude:number},
 *          requestId?:string}} diary
 */
function postDiary(familyId, diary) {
    const childField = diary.childIds && diary.childIds.length
        ? { childIds: diary.childIds }
        : { childId: diary.childId };
    return call({
        url: `/families/${familyId}/diaries`,
        method: 'POST',
        data: {
            ...childField,
            title: diary.title || '',
            content: diary.content || '',
            ...(diary.fileIds && diary.fileIds.length ? { fileIds: diary.fileIds } : {}),
            ...(diary.postTime ? { postTime: diary.postTime } : {}),
            // 地点：没标就不带，服务端存四列 NULL
            ...(diary.location ? { location: diary.location } : {}),
            // 幂等键：由发布页每次进入时生成一次，重试复用同一个
            ...(diary.requestId ? { requestId: diary.requestId } : {}),
        },
    });
}

/**
 * 上传一张图 → `{ fileId, url, width, height, size, mime }`
 *
 * **用途必须显式传**：`diary`（默认）上传不审、发日记时才审；`profile`（头像/背景/封面）
 * 上传时同步审核，不通过接口直接报错、服务端连盘都不落——拿到 fileId 就等于图已过审。
 * 发日记走默认即可；档案与封面的选图入口必须传 `profile`，否则会绕过审核。
 *
 * 一次一张：`wx.uploadFile` 本来就一次一个文件，批量接口只会让"第 3 张失败"变成整批重传。
 * 401 与普通请求一样重登重试一次——上传途中 token 过期是真实场景（用户选图选了两分钟）。
 */
async function uploadImage(familyId, filePath, purpose) {
    const options = {
        url: `/families/${familyId}/files/images`,
        filePath,
        formData: purpose ? { purpose } : {},
    };
    try {
        return await upload(options);
    } catch (err) {
        if (!err.isAuth) {
            throw err;
        }
        await auth.relogin();
        return upload(options);
    }
}

/**
 * 日记详情。响应里的 `canEdit` / `canDelete` / `canLike` / `canComment` 是服务端算好的，
 * 页面直接用，不要自己再判一遍。
 *
 * `likedByMe` 一并下发：详情页要立刻画出红心还是空心，让前端再拉一次点赞人列表
 * 既慢又会在"我刚点完"的瞬间读到旧值。
 *
 * `childId` 是**查看视角的宝宝**（从哪个宝宝首页点进来）：传了就按这个宝宝算称谓与生日
 * （`childId` / `childName` / `childBirthday` / `authorRelation`），不传或未关联则回落主归属。
 * 响应里的 `children` 是这条日记关联的全部宝宝 `[{ id, name, birthday, primary }]`。
 *
 * @param {number} [childId] 查看视角的宝宝（可不传）
 * @returns {Promise<{id,familyId,childId,childName,authorUserId,authorName,mine,
 *   title,textContent,imageCount,likeCount,commentCount,postTime,createdAt,
 *   status,auditStatus,auditRejectReason,editCount,canEdit,canDelete,
 *   likedByMe,canLike,canComment,images,children}>}
 */
function diaryDetail(familyId, diaryId, childId) {
    const suffix = childId ? `?childId=${childId}` : '';
    return call({ url: `/families/${familyId}/diaries/${diaryId}${suffix}` });
}

// ---------------------------------------------------------------- 点赞 / 评论

/**
 * 点赞 → `{ diaryId, liked:true, likeCount }`
 *
 * **幂等**：重复调用不会报错也不会加两次。但前端仍然要做防连点——不是为了数据正确，
 * 而是避免用户看到"数字跳了两下又回到原值"。
 */
function likeDiary(familyId, diaryId) {
    return call({ url: `/families/${familyId}/diaries/${diaryId}/like`, method: 'POST' });
}

/** 取消点赞 → `{ diaryId, liked:false, likeCount }`。本来没赞也返回 200。 */
function unlikeDiary(familyId, diaryId) {
    return call({ url: `/families/${familyId}/diaries/${diaryId}/like`, method: 'DELETE' });
}

/**
 * 点赞人列表 → `[{ userId, nickname, role, mine, createdAt }]`
 *
 * 已退出家庭的成员也在列（`role` 可能还是 `parent`）：点赞是既成事实，人走了不该让
 * "12 个赞"在列表里变成 9 个。不分页——家庭人数上限 20。
 */
function diaryLikes(familyId, diaryId) {
    return call({ url: `/families/${familyId}/diaries/${diaryId}/likes` });
}

/**
 * 评论列表（升序游标，**早的在上面**，像朋友圈）。
 *
 * 每项的 `canDelete` 是服务端算好的：创建者能删任何人的，其他人只能删自己的且受开关约束。
 * false 的条目不要画删除入口。
 *
 * `quoteContent` / `quoteAuthorName` 是**发表那一刻的快照**，被引评论删了也照常显示。
 *
 * @returns {Promise<Array<{id:number,authorUserId:number,authorName:string,authorRole:string,
 *   mine:boolean,quoteCommentId:number|null,quoteContent:string|null,quoteAuthorName:string|null,
 *   contentType:string,content:string,createdAt:number,canDelete:boolean}>>}
 */
function diaryComments(familyId, diaryId, { limit = 20, cursorTime, cursorId, childId } = {}) {
    let url = `/families/${familyId}/diaries/${diaryId}/comments?limit=${limit}`;
    if (cursorTime != null && cursorId != null) {
        url += `&cursorTime=${cursorTime}&cursorId=${cursorId}`;
    }
    // 查看视角的宝宝：`authorRelation` 按这个宝宝算称谓（与详情 ?childId= 同一个值）
    if (childId) {
        url += `&childId=${childId}`;
    }
    return call({ url });
}

/**
 * 发评论 → `{ comment, commentCount }`
 *
 * @param {{contentType:'text'|'emoji', content:string, quoteCommentId?:number}} payload
 *
 * 表情评论的 `content` 是**编码**（`[smile]`），不是表情符号本身——编码走白名单格式校验，
 * 而且表情不送审核（它是枚举值，不是自由文本）。
 * 文本评论被驳回是 400/1014，**且不会落库**：与日记不同，评论重打一遍成本很低。
 */
function postComment(familyId, diaryId, payload) {
    const suffix = payload.childId ? `?childId=${payload.childId}` : '';
    return call({
        url: `/families/${familyId}/diaries/${diaryId}/comments${suffix}`,
        method: 'POST',
        data: {
            contentType: payload.contentType || 'text',
            content: payload.content,
            ...(payload.quoteCommentId ? { quoteCommentId: payload.quoteCommentId } : {}),
        },
    });
}

/** 删评论 → `{ commentId, commentCount }`。重复删是 404/4009，当成"已经没了"处理。 */
function deleteComment(familyId, diaryId, commentId) {
    return call({
        url: `/families/${familyId}/diaries/${diaryId}/comments/${commentId}`,
        method: 'DELETE',
    });
}

/**
 * 编辑：标题与正文是**整包替换**（PUT 语义），不传等于清空。
 * 成功后返回最新详情（`auditStatus` 会是 auditing 或 pass）。
 * 审核中不许改，会得到 409/5003；驳回的可以改（`1014` 说明改完又被驳回了）。
 *
 * `fileIds` 与文字不一样：**不传 = 图片不动**，传数组 = 整组替换（顺序即展示顺序），
 * 传空数组 = 把图全删掉。所以这里不能用 `|| []` 兜底——那会把"不改图"变成"删光图"。
 *
 * `postTime` 同样"不传 = 日期不动"（毫秒时间戳，改的是"这条算哪天"）。
 * 漏传一次就把记录挪到今天，是事后才发现的那类错误，所以这里也不做兜底。
 *
 * `location` 是整包替换语义：**始终带上**（没有就传 null），不传等于把原地点清掉——
 * 和 title/content 的 PUT 口径一致，不然用户永远删不掉已标的地点。
 *
 * `childIds`：`undefined` / `null` = 关联不动（老客户端不传，行为完全不变）；传数组 = 整组替换
 * （至少 1 个，校验同发布）。改关联不触发重审、不增加 `editCount`，所以只有真的改了才传。
 *
 * @param {{title?:string, content?:string, fileIds?:number[], postTime?:number,
 *          location?:{name:string,address?:string,latitude:number,longitude:number}|null,
 *          childIds?:number[]}} diary
 */
function updateDiary(familyId, diaryId, { title, content, fileIds, postTime, location, childIds }) {
    return call({
        url: `/families/${familyId}/diaries/${diaryId}`,
        method: 'PUT',
        data: {
            title: title || '',
            content: content || '',
            ...(fileIds ? { fileIds } : {}),
            ...(postTime ? { postTime } : {}),
            location: location || null,
            ...(childIds ? { childIds } : {}),
        },
    });
}

/**
 * 删除（进回收站）→ `{ diaryId, purgeAt, remainingDays }`
 *
 * 不是"删了就没了"：提示语"已移入回收站，N 天后自动删除"里的 `N` 用返回的 `remainingDays`，
 * **不要写死 30**——保留期是可配的（默认 30 天，下限 7 天），写死就会出现提示与实际不符。
 * 重复删返回 404/4006，不要当成失败提示。
 */
function deleteDiary(familyId, diaryId) {
    return call({ url: `/families/${familyId}/diaries/${diaryId}`, method: 'DELETE' });
}

/**
 * 最近删除（回收站）。游标是 `(deletedAt, id)`，与时间轴同构。
 *
 * 只返回**还没到期**的记录；返回条数 < limit 即到底（没有 total / hasMore）。
 * 每项的 `canRestore` 是服务端算好的，false 的条目**不要渲染恢复按钮**——点下去必然 403。
 *
 * @returns {Promise<Array<{id:number,childId:number,childName:string,title:string|null,
 *   textContent:string|null,imageCount:number,coverUrl:string|null,postTime:number,
 *   deletedAt:number,deletedByUserId:number,deletedByName:string,purgeAt:number,
 *   remainingDays:number,mine:boolean,canRestore:boolean}>>}
 */
function deletedDiaries(familyId, { limit = 10, cursorDeletedAt, cursorId } = {}) {
    let url = `/families/${familyId}/diaries/deleted?limit=${limit}`;
    // 游标必须成对：只传一个会让后端跨过边界，翻页会重或漏
    if (cursorDeletedAt != null && cursorId != null) {
        url += `&cursorDeletedAt=${cursorDeletedAt}&cursorId=${cursorId}`;
    }
    return call({ url });
}

/**
 * 清空回收站（仅创建者）→ `{ diaries, files }`
 *
 * **不可逆**：记录立刻从列表消失、也恢复不了（到期时刻被拉到此刻），图片由后台任务删盘。
 * 只有创建者能做——这个动作会永久删掉全家删过的东西，包括别人删的。
 * 回收站本来就是空的时候返回 0/0，不是错。
 */
function emptyRecycleBin(familyId) {
    return call({ url: `/families/${familyId}/diaries/deleted`, method: 'DELETE' });
}

/**
 * 从回收站恢复 → `{ diaryId, missingImages:[sort_no...], imageCount }`
 *
 * `missingImages` 是**已过期被清掉的图片序号**，前端按位置留灰格，**不要重排**剩下的图。
 * 可能抛：1019 已过期 / 3009 纯图日记的图全没了 / 4006 已恢复 / 5004 被别处抢先 / 3012 冷静期。
 */
function restoreDiary(familyId, diaryId) {
    return call({ url: `/families/${familyId}/diaries/${diaryId}/restore`, method: 'POST' });
}

// ---------------------------------------------------------------- 成员

/**
 * 成员列表 → `[{memberId, userId, username, nickname, role, joinedAt, mine, canRemove, remark, canRemark, relations[]}]`
 *
 * `canRemove` 是**服务端算好的**（我是创建者 且 对方不是创建者 且 不是我）。不要自己重算：
 * 它包含两条规则，前端算一次就多一处会漂移的判据。false 的条目不要画移除按钮——
 * 点了必然是 403（小程序里 403 的含义就是"按钮本来就不该出现"）。
 *
 * `remark` / `canRemark` 也由服务端算：备注只回给创建者，别人的行上恒为 null / false。
 * 前端只决定"画不画那一行字"，不要用 isOwner 再判一次（两处判断必然漂移）。
 */
function members(familyId) {
    return call({ url: `/families/${familyId}/members` });
}

/** 移除成员（仅创建者）。用 memberId，不是 userId——同一账号重新加入会有新的 memberId。 */
function removeMember(familyId, memberId) {
    return call({ url: `/families/${familyId}/members/${memberId}`, method: 'DELETE' });
}

/** 主动退出。创建者调用会 403/3010（他只能转让或删除家庭）。 */
function leaveFamily(familyId) {
    return call({ url: `/families/${familyId}/leave`, method: 'POST' });
}

// ---------------------------------------------------------------- 生长记录

/**
 * 某个宝宝的生长记录（分页）→ `{total, page, pageSize, items}`。
 *
 * `items[].ageMonths` 由服务端按 `measuredOn - birthday` 算好一起给：年龄不落库、不缓存，
 * 但"算成几月龄"必须只有一份实现，否则列表写"11个月"、图上画在第 10.8 个月，两条数据对不上。
 *
 * 单位是 **cm / kg（可以带小数）**，不是库里的 mm / g：库内整数放大是为了唯一索引与取整，
 * 前端不该跟着放大——那样每个展示点都要除一次，漏一处就显示"752 mm"。
 */
function growthRecords(familyId, childId, options) {
    const { page = 1, pageSize = 20 } = options || {};
    return call({
        url: `/families/${familyId}/children/${childId}/growth?page=${page}&pageSize=${pageSize}`,
    });
}

/**
 * 加一条（需要 `growth.edit`）。
 *
 * `{measuredOn, heightCm, weightKg, headCm}`，三项至少填一个，没量的传 `null`。
 * **一天只能有一条**：同日重复提交返回 `409/5017`，前端应转成"编辑那一条"，不要重试。
 */
function createGrowthRecord(familyId, childId, payload) {
    return call({
        url: `/families/${familyId}/children/${childId}/growth`,
        method: 'POST',
        data: payload,
    });
}

/** 整包替换（需要 `growth.edit`）。两个字段都要带上：漏传等于把它清空。 */
function updateGrowthRecord(familyId, childId, recordId, payload) {
    return call({
        url: `/families/${familyId}/children/${childId}/growth/${recordId}`,
        method: 'PUT',
        data: payload,
    });
}

/** 软删（需要 `growth.edit`）。没有用户侧的恢复入口——曲线不是日记，删了就是删了。 */
function deleteGrowthRecord(familyId, childId, recordId) {
    return call({
        url: `/families/${familyId}/children/${childId}/growth/${recordId}`,
        method: 'DELETE',
    });
}

/**
 * 曲线数据 → `{metric, unit, reference, points}`。
 *
 * `reference` 为 `null` 表示没有这份参考值（性别未知，或头围——国标的按月头围百分位拿不到）。
 * 这时只画自家点，**不要拿身高体重的表套上去**：两份不同源的曲线画在一起，细心的家长一眼看得出来。
 */
function growthSeries(familyId, childId, metric) {
    return call({
        url: `/families/${familyId}/children/${childId}/growth/series?metric=${metric}`,
    });
}

// ---------------------------------------------------------------- 疫苗接种

/**
 * 接种表整页 → `{childId, birthday, today, includeSkipped, summary, groups[]}`。
 *
 * `includeSkipped` 缺省 false：不接种项默认隐藏。**`summary` 的计数永远按全量算**，
 * 所以打开开关后"已接种 3/27"不会跳成"3/25"——前端不要自己重算分母。
 *
 * `today` 由服务端给：逾期判断两边必须同一天，不能拿本机时钟去比。
 */
function vaccinationTimeline(familyId, childId, includeSkipped) {
    return call({
        url: vaccinePath(familyId, childId) + `?includeSkipped=${includeSkipped ? 'true' : 'false'}`,
    });
}

/**
 * 首页入口卡的轻接口 → `{total, done, pending, skipped, hiddenSkipped, overdue, next}`。
 *
 * 只回概览，不拉全表：首页不该为一个角标把 20–80 行都搬下来。失败就当没有入口数据，别拦首屏。
 */
function vaccinationSummary(familyId, childId) {
    return call({ url: vaccinePath(familyId, childId) + '/summary' });
}

/**
 * 疫苗库 → 数组，每项 `{vaccineId, name, category, doseTotal, allFree, priceHint, groupCount, groups[], ...}`。
 *
 * **`category` 不传时服务端默认 `optional`（非免疫规划），不是"全部"**：这是刻意的，
 * 疫苗库默认就停在自费苗那一屏。要拿全量必须两个分类各调一次——目录只有二十几个品种，
 * 一次取两个分类再本地过滤，比"每个按键打一次接口"稳：同 IP 频控会先被打满。
 */
function vaccinationCatalog(familyId, childId, options) {
    const { category = '', keyword = '' } = options || {};
    const query = [];
    if (category) {
        query.push(`category=${encodeURIComponent(category)}`);
    }
    if (keyword) {
        query.push(`keyword=${encodeURIComponent(keyword)}`);
    }
    return call({
        url: vaccinePath(familyId, childId) + '/catalog' + (query.length ? `?${query.join('&')}` : ''),
    });
}

/** 疫苗详情 → `{name, schemes[], diseases[], contraindicationText, cautionText, adverseReactionText, catchupText, disclaimer, ...}` */
function vaccinationDetail(familyId, childId, vaccineId) {
    return call({ url: vaccinePath(familyId, childId) + `/catalog/${vaccineId}` });
}

/**
 * 疾病介绍 → `{diseaseId, name, summary, introText, preventionText, sourceNote, disclaimer, vaccines[]}`。
 * `vaccines[]` 每项 `{vaccineId, code, name, category, added, groupCount}`，点一行回疫苗详情。
 */
function vaccinationDisease(familyId, childId, diseaseId) {
    return call({ url: vaccinePath(familyId, childId) + `/diseases/${diseaseId}` });
}

/**
 * 添加目录疫苗 → `{groupKey, groupIndex, created[], skippedDoses}`。
 *
 * `{vaccineId, schemeId, startDoseNo, doseCount, plannedOn, confirm}`。
 * 重复添加返回 `409/5021`（`err.data.duplicates` + `err.data.willCreate`）——**那是提醒不是拒绝**，
 * 弹窗确认后把 `confirm` 置 true 重发同一个请求，必定成功。
 */
function addVaccinePlan(familyId, childId, payload) {
    return call({ url: vaccinePath(familyId, childId), method: 'POST', data: payload });
}

/**
 * 添加自定义疫苗 → 同上。
 *
 * 新式 payload `{name, doses:[{doseNo, plannedOn}], confirm}`：一次提交一组多剂
 * （第 1 剂起连续，`plannedOn` 可空），同组共享 `groupKey`，详情页按组列出每一剂。
 * 旧式 `{name, doseNo, doseTotal, plannedOn, confirm}` 仍兼容（只加一剂、自成一组）。
 */
function addCustomVaccine(familyId, childId, payload) {
    return call({ url: vaccinePath(familyId, childId) + '/custom', method: 'POST', data: payload });
}

/**
 * 状态机：记录 / 撤销 / 改计划日 / 标记不接种 / 取消不接种，全走这一个接口。
 *
 * `PUT {itemId}`，`{status, plannedOn, shiftFollowing, vaccinatedOn, place, note, skipReason}`：
 *   - 记录已接种 `status='done'` + `vaccinatedOn`（顺序不对回 `400/1057`，`err.data.firstGap` 点名缺哪一剂）
 *   - 撤销 `status='pending'`（后面已接种的剂次会拦：`1057`）
 *   - 改计划日 `status='pending'` + `plannedOn` + `shiftFollowing`（同组后续按相同天数一起挪）
 *   - 标记不接种 `status='skipped'` + `skipReason`
 *
 * **`status` 必须显式传**：服务端不猜"传了日期就自动变成已接种"。
 */
function updateVaccination(familyId, childId, itemId, payload) {
    return call({
        url: vaccinePath(familyId, childId) + `/${itemId}`,
        method: 'PUT',
        data: payload,
    });
}

/** 单条移除。免疫规划（`source='auto'`）单条不可移，会回 `400/1054`——整组可以。 */
function removeVaccinationItem(familyId, childId, itemId) {
    return call({ url: vaccinePath(familyId, childId) + `/${itemId}`, method: 'DELETE' });
}

/**
 * 整组移除 → `{deletedCount, deletedDoses[], skippedRemoved}`。
 *
 * `groupKey` 必须编码：它形如 `grp_12` / `grp_12_2`，本身不含斜杠，但将来加分组后缀时不会有惊喜。
 * 组内有已接种的剂次回 `400/1059`，要先撤销再删。
 */
function removeVaccinationGroup(familyId, childId, groupKey) {
    return call({
        url: vaccinePath(familyId, childId) + `/groups/${encodeURIComponent(groupKey)}`,
        method: 'DELETE',
    });
}

function vaccinePath(familyId, childId) {
    return `/families/${familyId}/children/${childId}/vaccinations`;
}

// ---------------------------------------------------------------- 角色 × 权限

/**
 * 权限矩阵 → `{ roles:[{roleCode, roleName, sortOrder}], permissions:[{roleCode, permCode, allow}] }`
 *
 * 任意成员可读（成员页要用它把角色码翻成中文名）；只有创建者会去改。
 *
 * 两处不能想当然：
 *   1. `roles` 的顺序由服务端（`family_role.sort_order`）给，**前端不要写死三个**——
 *      角色是数据，将来加第四个不该改前端。
 *   2. `roleName` 也用服务端的，别在本地拼中文：它存在 `family_role` 里，
 *      前端硬编码一份迟早和后台对不上。
 */
function rolePermissions(familyId) {
    return call({ url: `/families/${familyId}/role-permissions` });
}

/**
 * 逐格更新（仅创建者）。`list` 是 `[{roleCode, permCode, allow}]`，**只提交改过的格子**。
 *
 * 接口语义是"只改传了的"，整包回传会把并发下别处刚改的值覆盖掉。
 * 返回的是更新后的全集，直接 setData，不要在本地 merge。
 */
function updateRolePermissions(familyId, list) {
    return call({
        url: `/families/${familyId}/role-permissions`,
        method: 'PUT',
        data: { permissions: list },
    });
}

/**
 * 改成员角色（仅创建者）。`roleCode` 必须是本家庭 `family_role` 里有的。
 *
 * 创建者自己那一行改不了（403/3011）：身份变更只能走转让，否则"谁是主人"就成了
 * 一个可以随手改的字段。
 */
function updateMemberRole(familyId, memberId, roleCode) {
    return call({
        url: `/families/${familyId}/members/${memberId}/role`,
        method: 'PUT',
        data: { roleCode },
    });
}

/**
 * 写成员备注（仅创建者）。`remark` 传空串即清除。
 *
 * 备注是创建者自己的记忆辅助（"外婆""二姨"），**不参与任何权限判断**，
 * 也不对别的成员可见：服务端只把 `remark` 回给创建者。所以这个入口只出现在
 * 创建者视角的成员页上，别处不要读这个字段。
 */
function setMemberRemark(familyId, memberId, remark) {
    return call({
        url: `/families/${familyId}/members/${memberId}/remark`,
        method: 'PUT',
        data: { remark },
    });
}

// ---------------------------------------------------------------- 邀请

/**
 * 发起邀请（仅创建者）→ `{inviteId, expireAt, presetRole, childId}`
 *
 * 三种标识的可用性不同：手机号允许预邀请（对方没注册也能发）；用户名与邮箱必须已存在，
 * 否则 400/1020。所以前端在 `username`/`email` 上要给出"对方得先有账号"的提示。
 *
 * `remark` 可选：创建者顺手写的成员备注（只有创建者可见，空白等于不填，最长 20 字）；
 * 对方接受邀请时由服务端写入新成员行，前端不要自己再调一次写备注接口。
 */
function invite(familyId, { inviteeType, inviteeValue, presetRole, childId, remark }) {
    const data = { inviteeType, inviteeValue, presetRole };
    if (childId != null) {
        data.childId = childId;
    }
    if (remark) {
        data.remark = remark;
    }
    return call({ url: `/families/${familyId}/invites`, method: 'POST', data });
}

/**
 * 该家庭发出的邀请（仅创建者）。
 *
 * 两种口径：
 *   - `scope: 'pending'`（默认）只给仍待处理且未过期的——就是"能撤销"的那几条
 *   - `scope: 'all'` 给近 30 天全部状态，即**回执**：对方接受了、拒绝了、还是过期了
 *
 * 回执项的 `outcome` 是服务端算好的五态（pending/accepted/rejected/revoked/expired），
 * 前端别拿 `expireAt` 跟本地时钟比——手机时间不准会把一条过期邀请显示成"等待中"，
 * 而那正是"点了报 4007 的死按钮"。
 */
function sentInvites(familyId, options) {
    const scope = (options && options.scope) || 'pending';
    return call({ url: `/families/${familyId}/invites?scope=${scope}` });
}

/** 撤销邀请（仅创建者）。对方已处理 → 409/5006。 */
function revokeInvite(familyId, inviteId) {
    return call({ url: `/families/${familyId}/invites/${inviteId}`, method: 'DELETE' });
}

/**
 * 我收到的待处理邀请（跨家庭，不分页）。
 *
 * `data.length` 就是「我的」页红点数。没有推送，用户只能自己进来看到——
 * 这是 V1 的产品缺口，前端文案要说清"对方登录后会在这里看到"。
 */
function pendingInvites() {
    return call({ url: '/invites/pending' });
}

/** 接受邀请 → `{familyId, memberId, role}`。成功后必须重拉 myFamilies()，不要只塞本地列表。 */
function acceptInvite(inviteId) {
    return call({ url: `/invites/${inviteId}/accept`, method: 'POST' });
}

/** 拒绝邀请。拒绝不等于加入，不会建成员行。 */
function rejectInvite(inviteId) {
    return call({ url: `/invites/${inviteId}/reject`, method: 'POST' });
}

// ---------------------------------------------------------------- 转让 / 删除家庭

/**
 * 转让创建者（仅创建者）。用 `memberId` 而不是 `userId`——同一账号重新加入会有新的成员行。
 *
 * 只能转给 `parent`，转给小孩是 403/3011；转给自己是 400/1023。
 * 冷静期内调用会 403/3012：想转让就先撤销删除，否则新创建者接手的是一个 3 天后就消失的家庭。
 */
function transferOwnership(familyId, targetMemberId) {
    return call({ url: `/families/${familyId}/transfer`, method: 'POST', data: { targetMemberId } });
}

/**
 * 申请删除家庭（仅创建者）→ `{familyId,name,status,freezeAt,purgeAvailableAt,
 * remainingSeconds,emptyFamily,canCancel,canConfirm}`。
 *
 * `confirmName` 是**防误触**，必须与家庭名完全一致，否则 400/1022。
 * 这个参数不是"再点一次确认"的替代品：输入名字这个动作足够慢，慢到能让人反应过来。
 *
 * 空家庭（没日记、没档案、没别人）会跳过冷静期，返回的 `remainingSeconds` 直接是 0。
 */
function requestDeleteFamily(familyId, confirmName) {
    return call({
        url: `/families/${familyId}/delete-request`,
        method: 'POST',
        data: { confirmName },
    });
}

/**
 * 家庭删除状态（任何成员都能看）。
 *
 * `remainingSeconds` 与 `canCancel` / `canConfirm` 都是服务端算的：
 * 前端倒计时只是把这个数往下拨，**不要自己实现"满 7 天才可确认"**。
 */
function familyDeletionState(familyId) {
    return call({ url: `/families/${familyId}/deletion` });
}

/** 撤销删除（仅创建者）。还没二次确认前任何时候都能撤销，满了冷静期也能。 */
function cancelDeleteFamily(familyId) {
    return call({ url: `/families/${familyId}/delete-cancel`, method: 'POST' });
}

/**
 * 二次确认删除（仅创建者）。冷静期未满会 403/3013，message 里带剩余秒数。
 *
 * 成功后成员立刻全部被移出（含自己），**后续任何接口都是 404**——
 * 数据由后台分批清，清理期间前端不该再进这个家庭。
 */
function confirmDeleteFamily(familyId) {
    return call({ url: `/families/${familyId}/delete-confirm`, method: 'POST' });
}

// ---------------------------------------------------------------------- 我的

/**
 * 当前账号资料 → `{ id, username, nickname, status, registerSource, registeredAt,
 *                   usernameChangeCount, usernameChangeable, hasPassword, wechatBound,
 *                   isAdmin, canModerate }`
 *
 * `hasPassword` / `wechatBound` 是一对"逃生通道"：两个都为 false 意味着这个账号
 * 只能靠当前设备的登录态进来，换设备就再也进不去——页面必须提示他去补一个。
 *
 * `isAdmin` / `canModerate` 是**能力位**，是渲染入口的唯一依据：
 *   - `isAdmin` → 管理员专区
 *   - `canModerate` → 内容审核（管理员与审核员都为 true）
 * 前端不要拿 username==='admin' 去猜，也不要自己拼 `isAdmin || isAuditor`——
 * 判定规则在服务端只有一处，能力位就是它的投影。反过来，**能力位只用来渲染**：
 * 隐藏入口只是体验，真正拦人的是每个接口自己的权限判定。
 */
function me() {
    return call({ url: '/me' });
}

/** 改资料。两个字段都可选：只传要改的那个（null 表示这次不动）。 */
function updateMe({ username, nickname } = {}) {
    return call({ url: '/me', method: 'PUT', data: { username, nickname } });
}

/**
 * 设置或修改密码。
 *
 * 已经设过密码时必须带 `oldPassword`（否则 1035）——这是"拿到别人登录态就能改密"
 * 的唯一防线。没设过（微信注册的账号）直接设。
 */
function setPassword({ oldPassword, newPassword }) {
    return call({ url: '/me/password', method: 'PUT', data: { oldPassword, newPassword } });
}

/**
 * 绑定微信 → 之后这个微信打开小程序直接进，不用再输密码。
 *
 * 已经绑在别的账号上会 409/5013（不静默覆盖：一台平板全家用时，覆盖会让上一个人
 * 下次打开进了别人的账号）。
 */
function bindWechat(code) {
    return call({ url: '/me/bind-wechat', method: 'POST', data: { code } });
}

/**
 * 换绑微信 → `{ me, token }`。**替换而不是追加**：换完之后旧微信既进不来、手上的 token 也立刻作废。
 *
 * 前置条件：账号必须已有密码（否则 400/1038）。原因很实：换绑让旧微信立刻失去入口，
 * 账号要是没密码，换台设备就永久进不来，而本产品没有找回通道。
 *
 * **返回的 `token` 必须存回本地**：换绑会让服务端把签发过的 token 全部作废——包括发起
 * 这次换绑的这台设备（它用的也是旧 token）。不存新的，下一步任何请求都是 401/2003，
 * 表现是"换绑成功的那一刻自己先掉线"。
 *
 * 和 `bindWechat` 分开而不是加一个 replace 参数：两者失败分支不同（1038 vs 5013），
 * 合成一个接口会让前端靠布尔去猜该提示什么。
 */
function rebindWechat(code) {
    return call({ url: '/me/wechat/rebind', method: 'POST', data: { code } });
}

/**
 * 申请注销账号（软停用）。
 *
 * 服务端只把 `status` 改成 disabled，**不删数据**：日记和评论属于家庭，
 * 注销的人走了，家人那边的东西还得在。真正的数据清理由定时任务在 15 个工作日内做。
 *
 * 返回 200 之后这个 token 就作废了（拦截器会拦住后续每个请求），
 * 调用方必须紧接着清本地会话并离开，别再用它拉任何东西。
 */
function deactivate() {
    return call({ url: '/me/deactivate', method: 'POST' });
}

// ---------------------------------------------------------------- 管理员：注册邀请码
//
// ⚠️ 这是**平台准入**，和 `/families/{id}/invites`（家庭邀请）是两套东西：
//   这里决定"能不能成为用户"，那里决定"能不能进这个家庭"，权限主体也不同。
//   发码成功不代表对方能进家庭——他注册完是"无家庭"状态，还要家人再邀请一次。

/** 注册邀请码列表（最多 100 条，按创建时间倒序，含已用/已撤销/已过期） */
function registrationInvites() {
    return call({ url: '/admin/registration-invites' });
}

/**
 * 生成一条注册邀请。
 *
 * `channel=code`：不绑对象，谁拿到谁用；登录页输 8 位码。
 * `channel=phone`：绑定一个手机号，对方用这个号收短信进来——号码本身就是邀请的凭据，
 * 不需要再输码。它不是"允许手机号自助注册"的开关：没被邀请的号发码即 403/3003。
 * `email` 通道没接，配置里不开；关掉的载体返回 400/1030，不是"接口不存在"。
 * @param {{channel?:string, targetValue?:string, ttlHours?:number, maxUses?:number}} options
 */
function createRegistrationInvite(options) {
    const { channel = 'code', targetValue, ttlHours, maxUses } = options || {};
    return call({
        url: '/admin/registration-invites',
        method: 'POST',
        data: {
            channel,
            ...(targetValue ? { targetValue } : {}),
            ...(ttlHours != null ? { ttlHours } : {}),
            ...(maxUses != null ? { maxUses } : {}),
        },
    });
}

/** 撤销。已用完/已撤销/已过期会 409/5011——重试永远不会成功，别给重试按钮。 */
function revokeRegistrationInvite(inviteId) {
    return call({ url: `/admin/registration-invites/${inviteId}`, method: 'DELETE' });
}

// ---------------------------------------------------------------- 管理端

/**
 * 概览数字 → `{userCount, activeUserCount, disabledUserCount, todayNewUsers,
 *                familyCount, childCount, todaySmsCount, usableInviteCount}`
 *
 * `activeUserCount / userCount` 的差额就是"注册了但没进来"的人。只给总数，
 * 运营看不出是"没人用"还是"人进不来"。
 */
function adminOverview() {
    return call({ url: '/admin/overview' });
}

/**
 * 用户列表 → `{total, page, pageSize, items:[{id,...,isAdmin,lastAdmin,self}]}`
 *
 * `lastAdmin` / `self` 是**服务端算好的**：前者表示"停用他就没人能管了"，
 * 后者表示"这是你自己"。前端据此把按钮画灰，但服务端仍会再拦一次——
 * 这两个值随时可能因为别人同时操作而过期。
 *
 * @param {{keyword?:string, status?:string, page?:number, pageSize?:number}} options
 */
function adminUsers(options) {
    const { keyword, status, page = 1, pageSize = 20 } = options || {};
    const query = [`page=${page}`, `pageSize=${pageSize}`];
    if (keyword) {
        query.push(`keyword=${encodeURIComponent(keyword)}`);
    }
    if (status) {
        query.push(`status=${status}`);
    }
    return call({ url: `/admin/users?${query.join('&')}` });
}

/** 用户详情：在上面那些字段的基础上多 `roleCodes` 与 `families`。 */
function adminUser(id) {
    return call({ url: `/admin/users/${id}` });
}

/**
 * 启停账号。禁用会**当场**把该账号的会话作废，且解禁后旧 token 也不复活——
 * 这是"账号被盗"场景下唯一可接受的语义，所以解禁后对方必须重新登录。
 */
function setAdminUserStatus(id, status) {
    return call({ url: `/admin/users/${id}/status`, method: 'PATCH', data: { status } });
}

/**
 * 全量替换角色。
 *
 * **不是增删单个角色**：增量会让"这个账号到底有哪些角色"出现中间态，而角色直接决定权限，
 * 中间态就是越权窗口。所以每次提交的都是完整集合。
 */
function setAdminUserRoles(id, roleCodes) {
    return call({ url: `/admin/users/${id}/roles`, method: 'PUT', data: { roleCodes } });
}

/** 白名单内的系统配置 → `[{key, value, valueType, label, hint, updatedBy, updatedAt}]`。 */
function adminConfig() {
    return call({ url: '/admin/config' });
}

/** 改一项配置。白名单外的键与越界值都会拿到 400/1039。 */
function writeAdminConfig(key, value) {
    return call({ url: '/admin/config', method: 'PUT', data: { key, value } });
}

/**
 * 新建家庭时的默认角色权限（管理员）。结构与成员端的矩阵一致。
 *
 * **改它只影响此后新建的家庭**：已建家庭是快照，读取时不回落模板。
 */
function adminRoleDefaults() {
    return call({ url: '/admin/family-role-defaults' });
}

/** 改默认模板（逐格覆盖，`[{roleCode, permCode, allow}]`）。 */
function writeAdminRoleDefaults(list) {
    return call({
        url: '/admin/family-role-defaults',
        method: 'PUT',
        data: { permissions: list },
    });
}

/** 操作记录 → `{total, page, pageSize, items:[{id, operatorName, action, beforeJson, afterJson, createdAt}]}`。 */
function adminAuditLogs(options) {
    const { page = 1, pageSize = 20 } = options || {};
    return call({ url: `/admin/audit-logs?page=${page}&pageSize=${pageSize}` });
}

// ---------------------------------------------------------------------- 人工审核

/**
 * 待审列表 → `{ items:[...], hasMore, total }`
 *
 * 一项一条：`{ diaryId, familyId, familyName, childId, childName, authorUserId, authorName,
 *              postTime, title, textContent, imageCount, coverUrl,
 *              machineStatus, machineReason, titleAuditStatus, textAuditStatus,
 *              rejectedImageSortNos:[], createdAt, editCount }`
 *
 * `status` 是 **tab** 而不是"日记状态"：`rejected` 只看机器驳回的，`pending` 只看卡在审核中的。
 * 两者都要（`all`）是默认——上一轮排查发现"正常家庭照看不到"的大头其实是卡在 pending 的那批。
 *
 * 游标是 `(postTime, diaryId)`，与时间轴同构：补录会插队，用 page/pageSize 必然重复或漏条。
 */
function moderationDiaries(options) {
    const { status = 'all', cursorTime, cursorId, limit = 20 } = options || {};
    const query = [`status=${encodeURIComponent(status)}`, `limit=${limit}`];
    if (cursorTime != null && cursorId != null) {
        query.push(`cursorTime=${cursorTime}`, `cursorId=${cursorId}`);
    }
    return call({ url: `/moderation/diaries?${query.join('&')}` });
}

/** 待审详情 → `{ item, images }`。不在待审列表里的一律 404（含已审完的）。 */
function moderationDiary(diaryId) {
    return call({ url: `/moderation/diaries/${diaryId}` });
}

/**
 * 一键通过 / 拒绝 → `{ diaryId, manualAuditStatus, manualAuditBy, manualAuditAt }`
 *
 * `decision` 只能是 `pass` / `reject`；`reject` 时 `reason` 必填（服务端 1048）。
 * 409/5018 表示"这条已经不在待审列表里"（别人审了，或机器刚判过），刷新即可，不要重试。
 */
function moderationDecision(diaryId, decision, reason) {
    return call({
        url: `/moderation/diaries/${diaryId}/decision`,
        method: 'POST',
        data: { decision, reason: reason == null ? null : reason },
    });
}

module.exports = {
    mediaUrl,
    entryConfig,
    myFamilies,
    createFamily,
    familyProfile,
    updateFamily,
    addChild,
    childDetail,
    updateChild,
    reorderChildren,
    deleteChild,
    cancelChildDelete,
    unbindChildAccount,
    setChildRelation,
    timeline,
    diaryCalendar,
    searchDiaries,
    onThisDay,
    postDiary,
    albumImages,
    albumMonths,
    albumTodaySummary,
    albumTodayImages,
    uploadImage,
    diaryDetail,
    updateDiary,
    deleteDiary,
    deletedDiaries,
    emptyRecycleBin,
    restoreDiary,
    likeDiary,
    unlikeDiary,
    diaryLikes,
    diaryComments,
    postComment,
    deleteComment,
    members,
    removeMember,
    leaveFamily,
    rolePermissions,
    updateRolePermissions,
    updateMemberRole,
    setMemberRemark,
    growthRecords,
    createGrowthRecord,
    updateGrowthRecord,
    deleteGrowthRecord,
    growthSeries,
    vaccinationTimeline,
    vaccinationSummary,
    vaccinationCatalog,
    vaccinationDetail,
    vaccinationDisease,
    addVaccinePlan,
    addCustomVaccine,
    updateVaccination,
    removeVaccinationItem,
    removeVaccinationGroup,
    invite,
    sentInvites,
    revokeInvite,
    pendingInvites,
    acceptInvite,
    rejectInvite,
    transferOwnership,
    requestDeleteFamily,
    familyDeletionState,
    cancelDeleteFamily,
    confirmDeleteFamily,
    me,
    updateMe,
    setPassword,
    bindWechat,
    rebindWechat,
    deactivate,
    registrationInvites,
    createRegistrationInvite,
    revokeRegistrationInvite,
    adminOverview,
    adminUsers,
    adminUser,
    setAdminUserStatus,
    setAdminUserRoles,
    adminConfig,
    writeAdminConfig,
    adminRoleDefaults,
    writeAdminRoleDefaults,
    adminAuditLogs,
    moderationDiaries,
    moderationDiary,
    moderationDecision,
};
