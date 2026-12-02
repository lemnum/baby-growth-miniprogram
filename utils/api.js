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
        await auth.relogin();
        return request(options);
    }
}

/** 我的家庭列表：{ families, quotaLimit, quotaUsed } */
function myFamilies() {
    return call({ url: '/families' });
}

/** 建家庭 → { familyId } */
function createFamily(name) {
    return call({ url: '/families', method: 'POST', data: { name } });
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
 * 时间轴（游标分页，**没有 total / hasMore**：返回条数 < limit 即到底）。
 * @param {number} familyId
 * @param {{childId:number, limit?:number, cursorTime?:number, cursorId?:number}} params
 * @returns {Promise<Array<{id:number,title:string,textContent:string,imageCount:number,postTime:number}>>}
 */
function timeline(familyId, params) {
    const { childId, limit = 10, cursorTime, cursorId } = params;
    let url = `/families/${familyId}/diaries?childId=${childId}&limit=${limit}`;
    // 游标必须成对出现：只传一个会让后端按"从头开始"或"跨过边界"，翻页会重或漏
    if (cursorTime != null && cursorId != null) {
        url += `&cursorTime=${cursorTime}&cursorId=${cursorId}`;
    }
    return call({ url });
}

/**
 * 发日记 → { diaryId, auditStatus }
 *
 * `auditStatus` 三种值都要处理：pass（回时间轴）、auditing（显示"审核中"，内容已存下）、
 * reject 不会走到这里——它返回 400/1014，走 catch。
 *
 * 图片走两阶段：先 `uploadImage` 拿 `fileId`，再把 id 数组放进 `fileIds`。
 * **没有 `imageCount`**：数量由服务端从图里数，前端报的数字会和实际对不上。
 *
 * @param {number} familyId
 * @param {{childId:number,title?:string,content?:string,fileIds?:number[],postTime?:number,requestId?:string}} diary
 */
function postDiary(familyId, diary) {
    return call({
        url: `/families/${familyId}/diaries`,
        method: 'POST',
        data: {
            childId: diary.childId,
            title: diary.title || '',
            content: diary.content || '',
            ...(diary.fileIds && diary.fileIds.length ? { fileIds: diary.fileIds } : {}),
            ...(diary.postTime ? { postTime: diary.postTime } : {}),
            // 幂等键：由发布页每次进入时生成一次，重试复用同一个
            ...(diary.requestId ? { requestId: diary.requestId } : {}),
        },
    });
}

/**
 * 上传一张图 → `{ fileId, url, width, height, size, mime }`
 *
 * 一次一张：`wx.uploadFile` 本来就一次一个文件，批量接口只会让"第 3 张失败"变成整批重传。
 * 401 与普通请求一样重登重试一次——上传途中 token 过期是真实场景（用户选图选了两分钟）。
 */
async function uploadImage(familyId, filePath) {
    const url = `/families/${familyId}/files/images`;
    try {
        return await upload({ url, filePath });
    } catch (err) {
        if (!err.isAuth) {
            throw err;
        }
        await auth.relogin();
        return upload({ url, filePath });
    }
}

/**
 * 日记详情。响应里的 `canEdit` / `canDelete` 是服务端算好的，页面直接用，不要自己再判一遍。
 * @returns {Promise<{id,familyId,childId,childName,authorUserId,authorName,mine,
 *   title,textContent,imageCount,likeCount,commentCount,postTime,createdAt,
 *   status,auditStatus,auditRejectReason,editCount,canEdit,canDelete}>}
 */
function diaryDetail(familyId, diaryId) {
    return call({ url: `/families/${familyId}/diaries/${diaryId}` });
}

/**
 * 编辑：**整包替换**标题与正文（PUT 语义），不传等于清空。
 * 成功后返回最新详情（`auditStatus` 会是 auditing 或 pass）。
 * 审核中不许改，会得到 409/5003；驳回的可以改（`1014` 说明改完又被驳回了）。
 */
function updateDiary(familyId, diaryId, { title, content }) {
    return call({
        url: `/families/${familyId}/diaries/${diaryId}`,
        method: 'PUT',
        data: { title: title || '', content: content || '' },
    });
}

/** 删除（逻辑删除）。重复删返回 404/4006，不要当成失败提示。 */
function deleteDiary(familyId, diaryId) {
    return call({ url: `/families/${familyId}/diaries/${diaryId}`, method: 'DELETE' });
}

module.exports = {
    mediaUrl,
    myFamilies,
    createFamily,
    addChild,
    timeline,
    postDiary,
    uploadImage,
    diaryDetail,
    updateDiary,
    deleteDiary,
};
