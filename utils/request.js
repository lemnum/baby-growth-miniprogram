/**
 * 统一请求封装：解壳 + 错误归一 + 401 标记。
 *
 * 约定（见 baby-growth/docs/api/README.md）：
 *   成功：`{ code: 0, message: "ok", data: ... }` → **直接 resolve data**，页面拿不到壳
 *   失败：HTTP 4xx/5xx + `{ code, message, data: null }` → reject 一个 ApiError
 *
 * 两件事**刻意不在这里做**：
 *   1. 401 后自动重新登录。重登要调 /login/silent，而那个请求本身也可能失败，
 *      放在这里必然写出递归。交给 utils/auth.js 的 ensureLogin 单飞处理。
 *   2. 业务兜底提示（toast）。同一份错误在首页要弹、在表单要就地显示，封装里弹会打架。
 */
const TIMEOUT_MS = 15000;

// 示例模式：只有 request/upload 这一个出口知道"当前在看示例"——
// 页面照常调 api.*，读请求拿到本地 fixture，写请求被拒成 403/9100。
const demo = require('./demo');

// 客户端上下文（platform/env/version）由通知模块统一提供，所有请求无差别注入。
// 放在这里而不是各业务模块：header 是传输层的东西，登录前也要带，业务代码不该感知。
// 用惰性 require 避免与 notification.js 循环依赖（notification.js 也 require 本模块）。
let contextProvider = null;
function clientHeaders() {
    try {
        if (!contextProvider) {
            contextProvider = require('./notification').currentContext;
        }
        const ctx = contextProvider();
        const headers = {
            'X-Client-Platform': ctx.platform || 'miniapp',
            'X-Client-Env': ctx.env || 'prod',
        };
        if (ctx.version) {
            headers['X-Client-Version'] = ctx.version;
        }
        return headers;
    } catch (err) {
        // 上下文模块出问题时不能让所有请求挂掉：后端有 fallback
        console.warn('[request] 客户端上下文读取失败，忽略 header', err);
        return {};
    }
}

function currentApp() {
    // 不缓存 getApp() 结果：热重载时缓存会拿到过期的 globalData
    return getApp();
}

/**
 * @typedef {Error & { code:number, httpStatus:number, isAuth:boolean, isNetwork:boolean,
 *                    data:(object|null) }} ApiError
 */

/**
 * @param {object|null} [data] 业务错误体里的 `data`。**只给"错误也需要结构化载荷"的码用**，
 *   目前只有疫苗接种的两处：
 *   - `409/5021`（重复添加，是提醒不是拒绝）→ `{duplicates[], willCreate}`
 *   - `400/1057`（前序剂次没处理）→ `{firstGap:{itemId, doseNo, title}}`
 *   其余错误该字段为 `null`，页面按 `err.code` 分支即可，不要拿 `data` 判断成败。
 */
function makeError(httpStatus, code, message, data) {
    const err = new Error(message);
    err.name = 'ApiError';
    err.httpStatus = httpStatus;
    err.code = code;
    err.data = data == null ? null : data;
    // 401 与业务码 2001 是同一件事（token 缺失/过期/用户被删），统一成一个标记
    err.isAuth = httpStatus === 401 || code === 2001;
    err.isNetwork = httpStatus === 0;
    return err;
}

/**
 * @param {{url:string, method?:string, data?:object, timeout?:number}} options
 * @returns {Promise<any>} 解壳后的 data
 */
function request(options) {
    const { url, method = 'GET', data = {}, timeout = TIMEOUT_MS } = options;
    // 示例态：/auth/** 放行（用户随时可以退出示例去登录）；其余只回本地 fixture，
    // 写操作与未覆盖的读一律 403/9100，不碰真实接口也不改数据。
    if (demo.isOn() && String(url).indexOf('/auth/') !== 0) {
        const hit = demo.resolve({ url, method });
        return hit
            ? Promise.resolve(hit.data)
            : Promise.reject(makeError(403, 9100, demo.MESSAGE));
    }
    const app = currentApp();
    const token = app.globalData.token;

    return new Promise((resolve, reject) => {
        // try/catch 不是多余的：wx.request 在参数非法（比如 apiBaseUrl 还是空串）、
        // 或者某个桩实现里同步抛错时，异常会被 Promise 构造器吞掉，
        // 而这个 Promise 就永远 pending —— 页面一直停在 loading，连错误提示都没有。
        try {
            wx.request({
                url: `${app.globalData.apiBaseUrl}${url}`,
                method,
                data,
                timeout,
                header: {
                    'content-type': 'application/json',
                    ...clientHeaders(),
                    ...(token ? { Authorization: `Bearer ${token}` } : {}),
                },
                success(res) {
                    const body = res.data || {};
                    if (res.statusCode >= 200 && res.statusCode < 300 && body.code === 0) {
                        resolve(body.data);
                        return;
                    }
                    // 后端回了壳但 code 非 0；也可能是反代/网关返回的 HTML（此时 code 缺失）
                    reject(makeError(
                        res.statusCode,
                        typeof body.code === 'number' ? body.code : 9000,
                        body.message || `请求失败（HTTP ${res.statusCode}）`,
                        body.data,
                    ));
                },
                fail(err) {
                    // 域名未配置、断网、超时都会走这里：statusCode 记 0，
                    // 让调用方能区分"网络问题（可重试）"和"业务拒绝（重试无用）"
                    const isTimeout = err && /timeout/i.test(err.errMsg || '');
                    reject(makeError(0, isTimeout ? 9003 : 9000,
                        isTimeout ? '请求超时，请检查网络后重试' : '网络连接失败，请检查网络'));
                },
            });
        } catch (e) {
            reject(makeError(0, 9000, `请求未能发出：${(e && e.message) || e}`));
        }
    });
}

function isApiError(err) {
    return Boolean(err && err.name === 'ApiError');
}

/**
 * 上传文件（multipart）。和 {@link request} 是两套 wx API，但错误形状必须一致——
 * 页面里 `catch` 之后拿到的都该是同一个 ApiError，否则每个上传点都要单独判。
 *
 * 三个 wx.uploadFile 特有的坑：
 *   1. `res.data` 是**字符串**，不是对象，必须自己 JSON.parse（解析失败多半是网关返回了 HTML）
 *   2. 不能手动设 `content-type`：让 wx 自己生成 multipart 边界，设了会缺 boundary 直接 400
 *   3. `uploadFile` 只接受 POST，没有 method 参数
 *
 * @param {{url:string, filePath:string, name?:string, formData?:object, timeout?:number}} options
 * @returns {Promise<any>} 解壳后的 data
 */
function upload(options) {
    // 单张上限 20MB（可选原图）：弱网下一张图可能传 1–2 分钟，60s 不够用；超时后重试即可
    const { url, filePath, name = 'file', formData = {}, timeout = 120000 } = options;
    if (demo.isOn()) {
        return Promise.reject(makeError(403, 9100, demo.MESSAGE));
    }
    const app = currentApp();
    const token = app.globalData.token;

    return new Promise((resolve, reject) => {
        try {
            wx.uploadFile({
                url: `${app.globalData.apiBaseUrl}${url}`,
                filePath,
                name,
                formData,
                timeout,
                header: {
                    ...clientHeaders(),
                    ...(token ? { Authorization: `Bearer ${token}` } : {}),
                },
                success(res) {
                    let body = {};
                    try {
                        body = JSON.parse(res.data || '{}');
                    } catch (e) {
                        // 反代返回 HTML / 空响应：给一个能看懂的 9000，别把解析异常抛给页面
                        reject(makeError(res.statusCode || 9000, 9000, `上传失败（HTTP ${res.statusCode}）`));
                        return;
                    }
                    if (res.statusCode >= 200 && res.statusCode < 300 && body.code === 0) {
                        resolve(body.data);
                        return;
                    }
                    reject(makeError(
                        res.statusCode,
                        typeof body.code === 'number' ? body.code : 9000,
                        body.message || `上传失败（HTTP ${res.statusCode}）`,
                    ));
                },
                fail(err) {
                    const isTimeout = err && /timeout/i.test(err.errMsg || '');
                    reject(makeError(0, isTimeout ? 9003 : 9000,
                        isTimeout ? '图片上传超时，请检查网络' : '图片上传失败，请检查网络'));
                },
            });
        } catch (e) {
            reject(makeError(0, 9000, `上传未能发出：${(e && e.message) || e}`));
        }
    });
}

module.exports = { request, upload, isApiError };
