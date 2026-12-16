/**
 * 当前家庭 / 宝宝 —— 全局上下文。
 *
 * 为什么必须有这一层：首页与相册是两个 tab，`wx.switchTab` **不能带参数**，
 * 所以"我现在在看哪个家庭、哪个宝宝"没法靠 URL 传。各自记一套的结果是
 * "首页切了宝宝，相册还是上一个"，这类 bug 在 code review 里几乎看不出来。
 *
 * 规则：
 *   1. 只有首页会写 familyId / childId（它是唯一有切换入口的地方）
 *   2. 相册与「我的」只读，`onShow` 时重新取一次
 *   3. 失效兜底由调用方做：childId 不在当前家庭里 → 落回第一个宝宝
 *   4. 内存里留一份，storage 只负责跨冷启动；两者都写，读的时候内存优先
 *      （小程序运行时 storage 是同步的，但测试桩与首次启动时它可能还是空的）
 */

const demo = require('./demo');

const KEY = 'familyContext';

let cache = null;
/** 跨 tab 的一次性意图（如 'publish'）。只活在本次运行里，不做持久化。 */
let intent = '';

function defaults() {
    return { familyId: null, childId: null, childName: '', familyName: '' };
}

function get() {
    if (cache) {
        return cache;
    }
    let stored = null;
    try {
        stored = wx.getStorageSync(KEY);
    } catch (e) {
        stored = null;
    }
    cache = stored && typeof stored === 'object'
        ? {
            familyId: stored.familyId || null,
            childId: stored.childId || null,
            childName: stored.childName || '',
            familyName: stored.familyName || '',
        }
        : defaults();
    return cache;
}

function set(patch) {
    cache = Object.assign({}, get(), patch || {});
    // 示例模式的上下文只活在内存：示例家庭/宝宝（900001 / 900002）不能落进真实账号的 storage
    if (!demo.isOn()) {
        try {
            wx.setStorageSync(KEY, cache);
        } catch (e) {
            // 存不进去不影响本次运行：内存里的那份仍然是准的
        }
    }
    const app = getApp();
    if (app && app.globalData) {
        app.globalData.familyId = cache.familyId;
        app.globalData.childId = cache.childId;
    }
    return cache;
}

/** 登出 / 家庭没了时清掉：下一个人打开这台设备不该看到上一个人的上下文。 */
function clear() {
    cache = defaults();
    intent = '';
    try {
        wx.removeStorageSync(KEY);
    } catch (e) {
        // 同上
    }
    const app = getApp();
    if (app && app.globalData) {
        app.globalData.familyId = null;
        app.globalData.childId = null;
    }
}
function setIntent(name) {
    intent = name || '';
}

/** 取走并清空：同一个意图只能触发一次，否则每次回首页都会弹发布页 */
function takeIntent() {
    const value = intent;
    intent = '';
    return value;
}

module.exports = { get, set, clear, setIntent, takeIntent };
