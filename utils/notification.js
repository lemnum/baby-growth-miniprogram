/**
 * 通知能力的小程序侧实现：ClientContextProvider + NotificationContract。
 *
 * 这一层是"可迁移"的关键：页面只调本模块，不直接碰 wx.requestSubscribeMessage，
 * 也不自己拼 X-Client-* header。将来迁到 Kuikly 时，换掉这个模块的实现即可，
 * 页面与后端一行不改。
 */

const { request } = require('./request');

const CHANNEL = 'miniapp_subscribe';
const SCENE_DIARY = 'diary_published';
const SCENE_DIGEST = 'interaction_digest';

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

/** 读取通知偏好 + 配额状态（设置页推送标签的数据源） */
function preferences() {
    return request({
        url: `/me/notification/preferences?channel=${CHANNEL}`,
    });
}

/** 只改开关，不碰配额 */
function updateSwitches(items) {
    return request({
        url: `/me/notification/preferences?channel=${CHANNEL}`,
        method: 'PUT',
        data: { items },
    });
}

/** 拉本账号的场景→模板 ID 映射；模板 ID 是实现细节，不进页面 */
function templates() {
    return request({
        url: `/me/notification/templates?channel=${CHANNEL}`,
    }).then((data) => (data && data.templates) || []);
}

/** 预取模板进缓存：wx.requestSubscribeMessage 必须在点击的同步调用栈内发起 */
let templateCache = [];
function loadTemplates() {
    return templates().then((list) => {
        templateCache = list;
        return list;
    });
}

/**
 * 发起订阅授权。必须在用户点击的同步调用栈里调用 wx.requestSubscribeMessage，
 * 不能先 await 网络再弹窗（会丢手势上下文，微信报 can only be invoked by user TAP gesture）。
 * 模板在设置页加载时已由 loadTemplates() 预取。
 */
function requestAuthorization() {
    const list = templateCache;
    const tmplIds = list.map((item) => item.tmplId).filter(Boolean);
    if (!tmplIds.length) {
        return Promise.reject(new Error('通知模板未加载或未配置，请稍后重试'));
    }
    return new Promise((resolve, reject) => {
        wx.requestSubscribeMessage({
            tmplIds,
            success(res) {
                const grants = list.map((item) => ({
                    sceneKey: item.sceneKey,
                    result: res[item.tmplId] || 'reject',
                }));
                const context = currentContext();
                request({
                    url: `/me/notification/grants?channel=${CHANNEL}`,
                    method: 'POST',
                    data: { context, grants },
                }).then(resolve).catch(reject);
            },
            fail(err) {
                reject(new Error((err && err.errMsg) || '授权失败'));
            },
        });
    });
}

module.exports = {
    CHANNEL,
    SCENE_DIARY,
    SCENE_DIGEST,
    currentContext,
    preferences,
    updateSwitches,
    loadTemplates,
    requestAuthorization,
};
