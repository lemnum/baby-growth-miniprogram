/**
 * 通知能力的小程序侧实现：ClientContextProvider + NotificationContract。
 *
 * 这一层是"可迁移"的关键：页面只调本模块，不直接碰 wx.requestSubscribeMessage，
 * 也不自己拼 X-Client-* header。将来迁到 Kuikly 时，换掉这个模块的实现即可，
 * 页面与后端一行不改。
 */

const { request } = require('./request');
const demo = require('./demo');

const CHANNEL = 'miniapp_subscribe';
const SCENE_DIARY = 'diary_published';
const SCENE_DIGEST = 'interaction_digest';
const SCENE_VACCINATION = 'vaccination_reminder';
/** 与服务端 NotificationSettingsService.MAX_CREDIT 对齐：微信侧上限 50 次，满了不必再劝授权 */
const MAX_CREDIT = 50;
/** 偏好/模板缓存有效期：日常操作前不必每次都问服务端，避免每次切页都写一次 binding */
const REFRESH_TTL_MS = 5 * 60 * 1000;
/** 满额后的静默复核间隔：同一进程长留时最多每 10 分钟校准一次剩余次数 */
const FULL_RECHECK_MS = 10 * 60 * 1000;

/**
 * 平台无关的客户端上下文。
 * - 真相源是微信官方 API，按用户打开方式由平台决定，代码只读不可改；
 * - 多端应用里 miniProgram.envVersion 恒为 release（无效），要读 miniapp.envVersion——
 *   这个差异封装在这里，页面和后端都不知道微信字段。
 */
function currentContext() {
    let envVersion = '';
    let version = '';
    try {
        const info = wx.getAccountInfoSync ? wx.getAccountInfoSync() : {};
        const mp = info.miniProgram || {};
        envVersion = mp.envVersion || '';
        version = mp.version || ''; // 只有正式版有值，开发/体验版为空
    } catch (err) {
        console.warn('[notification] 读取账号信息失败，按默认环境处理', err);
    }
    const env = envVersion === 'develop' ? 'dev'
        : envVersion === 'trial' ? 'trial'
            : 'prod'; // release 或空都按 prod
    return {
        platform: 'miniapp',
        env,
        version: version || null,
    };
}

// ------------------------------------------------------------------ 本地缓存

/** 场景→模板 ID 缓存：requestSubscribeMessage 必须在点击同步栈里调用，不能临时联网 */
let templateCache = [];
let templatesLoaded = false;
/** 最新的偏好+配额快照（服务端权威值），日常操作据此判断"是否打开了推送" */
let preferenceCache = null;
let lastRefreshAt = 0;
let cachedUserId;
/** 正在弹订阅授权 / 上报授权结果，防止连点重复拉起 */
let authorizing = false;

function currentUserId() {
    try {
        const app = getApp();
        return app && app.globalData ? app.globalData.userId : null;
    } catch (err) {
        return null;
    }
}

/** 账号切换（退出 / 换人登录）时丢弃上一账号的缓存，避免拿着别人的开关发弹窗 */
function ensureUserScope() {
    const userId = currentUserId();
    if (userId !== cachedUserId) {
        cachedUserId = userId;
        templateCache = [];
        templatesLoaded = false;
        preferenceCache = null;
        lastRefreshAt = 0;
    }
}

function cachePreferences(data) {
    ensureUserScope();
    if (data && Array.isArray(data.items)) {
        preferenceCache = data;
    }
    return data;
}

function isAccepted(result) {
    return result === 'accept' || result === 'acceptWithAudio';
}

/**
 * 还能补充次数的场景：开关已打开且剩余次数未满 50。
 * 空数组＝没开推送、或开的场景都已攒满——日常操作不该再弹授权，非设置页也不需要再拉通知接口。
 */
function scenesWithRoom(data) {
    const items = (data && data.items) || [];
    return items.filter((item) => item && item.enabled && (item.remaining || 0) < MAX_CREDIT);
}

// ------------------------------------------------------------------ contract

/** 读取通知偏好 + 配额状态（设置页推送标签的数据源） */
function preferences() {
    const userId = currentUserId();
    return request({
        url: `/me/notification/preferences?channel=${CHANNEL}`,
    }).then((data) => {
        // 请求期间换了账号：丢弃旧账号的返回值，别把别人的开关写进缓存
        if (currentUserId() !== userId) {
            return data;
        }
        return cachePreferences(data);
    });
}

/** 只改开关，不碰配额 */
function updateSwitches(items) {
    const userId = currentUserId();
    return request({
        url: `/me/notification/preferences?channel=${CHANNEL}`,
        method: 'PUT',
        data: { items },
    }).then((data) => {
        if (currentUserId() === userId) {
            cachePreferences(data);
            lastRefreshAt = Date.now();
        }
        return data;
    });
}

/** 拉本账号的场景→模板 ID 映射；模板 ID 是实现细节，不进页面 */
function templates() {
    return request({
        url: `/me/notification/templates?channel=${CHANNEL}`,
    }).then((data) => (data && data.templates) || []);
}

/** 预取模板进缓存：wx.requestSubscribeMessage 必须在点击的同步调用栈内发起 */
function loadTemplates() {
    const userId = currentUserId();
    return templates().then((list) => {
        if (currentUserId() === userId) {
            ensureUserScope();
            templateCache = list;
            templatesLoaded = true;
        }
        return list;
    });
}

/**
 * 刷新缓存（模板 + 偏好）。
 * 默认按 TTL 节流：首页 onShow / 详情页 onLoad 调它，不必每次都写服务端 binding。
 * 缓存显示已无可补充次数的场景（全关或都已攒满）时：窗口内直接返回缓存、不请求接口；
 * 过了 FULL_RECHECK_MS 才静默拉一次 /preferences 校准（服务端消耗过的次数在这里被看到）。
 * 冷启动时缓存为空，走整拉一遍，本身就是校准。设置页直连 preferences()/loadTemplates()，不受限。
 * @param {boolean} [force] 设置页进入时强制刷新
 */
function refresh(force) {
    // 示例模式没有真实账号：通知偏好/模板接口会被 request 拦成 9100，直接当作没有可刷新项
    if (demo.isOn()) {
        return Promise.resolve(null);
    }
    ensureUserScope();
    const now = Date.now();
    if (!force && preferenceCache) {
        if (!scenesWithRoom(preferenceCache).length) {
            if (templatesLoaded && now - lastRefreshAt < FULL_RECHECK_MS) {
                return Promise.resolve(preferenceCache);
            }
            return preferences().then((data) => {
                lastRefreshAt = Date.now();
                if (!scenesWithRoom(data).length || templatesLoaded) {
                    return preferenceCache;
                }
                // 校准发现又有可补次数的场景了：模板没缓存就补拉，否则下一次点击弹不出授权
                return loadTemplates().then(() => preferenceCache, () => preferenceCache);
            });
        }
        if (templatesLoaded && now - lastRefreshAt < REFRESH_TTL_MS) {
            return Promise.resolve(preferenceCache);
        }
    }
    return Promise.all([loadTemplates(), preferences()]).then(() => {
        lastRefreshAt = Date.now();
        return preferenceCache;
    });
}

/** 只上报 accept 的授权结果；没有 accept 时不发请求，避免无意义写库 */
function submitGrants(grants) {
    const userId = currentUserId();
    return request({
        url: `/me/notification/grants?channel=${CHANNEL}`,
        method: 'POST',
        data: { context: currentContext(), grants },
    }).then((data) => {
        if (currentUserId() === userId) {
            cachePreferences(data);
            lastRefreshAt = Date.now();
        }
        return data;
    });
}

/**
 * 设置页授权按钮：必须在用户点击的同步调用栈里发起 wx.requestSubscribeMessage。
 * 模板在进入设置页时已由 loadTemplates() / refresh() 预取。
 * @returns {Promise<{accepted:boolean, data:object|null}>}
 */
function requestAuthorization() {
    ensureUserScope();
    if (authorizing) {
        return Promise.reject(new Error('正在处理上一次授权，请稍候'));
    }
    const list = templateCache.filter((item) => item.tmplId);
    const tmplIds = list.map((item) => item.tmplId);
    if (!tmplIds.length) {
        return Promise.reject(new Error('通知模板未加载或未配置，请稍后重试'));
    }
    authorizing = true;
    return new Promise((resolve, reject) => {
        try {
            wx.requestSubscribeMessage({
                tmplIds,
                success(res) {
                    const grants = list.map((item) => ({
                        sceneKey: item.sceneKey,
                        result: res[item.tmplId] || 'reject',
                    }));
                    const accepted = grants.some((item) => isAccepted(item.result));
                    if (!accepted) {
                        authorizing = false;
                        resolve({ accepted: false, data: preferenceCache });
                        return;
                    }
                    submitGrants(grants).then((data) => {
                        authorizing = false;
                        resolve({ accepted: true, data });
                    }).catch((err) => {
                        authorizing = false;
                        reject(err);
                    });
                },
                fail(err) {
                    authorizing = false;
                    reject(new Error((err && err.errMsg) || '授权失败'));
                },
            });
        } catch (err) {
            authorizing = false;
            reject(err);
        }
    });
}

/**
 * 日常操作（点赞 / 评论 / 发日记 / 查看日记）顺手补充次数。
 *
 * <p>只在"开关已打开且还有待补充的场景"时拉起订阅弹窗：只请求打开了的场景模板，
 * 关闭的场景不打扰；已经攒满 50 次的场景也不再弹。必须在点击的同步调用栈里调用。
 * 全部已满/未开时直接返回，不弹窗也不请求任何接口（设置页的授权按钮不受此限）。
 * 失败/拒绝全部静默吞掉，绝不阻塞点赞、评论、发布、查看本身。
 * @returns {Promise<object|null>}
 */
function accrueFromAction() {
    if (demo.isOn()) {
        return Promise.resolve(null);
    }
    ensureUserScope();
    if (authorizing || !preferenceCache) {
        return Promise.resolve(null);
    }
    const enabledByScene = {};
    for (const item of scenesWithRoom(preferenceCache)) {
        enabledByScene[item.sceneKey] = item;
    }
    if (!Object.keys(enabledByScene).length) {
        return Promise.resolve(null);
    }
    const list = templateCache.filter((item) => item.tmplId && enabledByScene[item.sceneKey]);
    const tmplIds = list.map((item) => item.tmplId);
    if (!tmplIds.length) {
        return Promise.resolve(null);
    }
    authorizing = true;
    return new Promise((resolve) => {
        let settled = false;
        const done = (value) => {
            if (settled) {
                return;
            }
            settled = true;
            authorizing = false;
            resolve(value);
        };
        try {
            wx.requestSubscribeMessage({
                tmplIds,
                success(res) {
                    const grants = list.map((item) => ({
                        sceneKey: item.sceneKey,
                        result: res[item.tmplId] || 'reject',
                    }));
                    if (!grants.some((item) => isAccepted(item.result))) {
                        done(null);
                        return;
                    }
                    submitGrants(grants).then(done).catch((err) => {
                        console.warn('[notification] 日常操作补充次数上报失败', err);
                        done(null);
                    });
                },
                fail(err) {
                    console.warn('[notification] 日常操作补充次数未完成', err);
                    done(null);
                },
            });
        } catch (err) {
            console.warn('[notification] 日常操作补充次数异常', err);
            done(null);
        }
    });
}

module.exports = {
    CHANNEL,
    SCENE_DIARY,
    SCENE_DIGEST,
    SCENE_VACCINATION,
    currentContext,
    preferences,
    updateSwitches,
    loadTemplates,
    refresh,
    requestAuthorization,
    accrueFromAction,
};
