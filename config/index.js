/**
 * 运行时配置：线上地址来自 config/prod.js，开发覆盖来自 config/local.js。
 *
 * 三条硬规则：
 *   1. **只有「开发者工具模拟器」才允许读 local.js 的本机地址**。
 *      微信审核时，提审版本跑在审核员手机上，`envVersion` 仍返回 `develop`
 *      （官方文档：审核默认用开发版审核；体验版才是 `trial`，发布后是 `release`）。
 *      所以只按 `develop` 判断会把 `local.js` 里的 `http://127.0.0.1...` 发给审核员，
 *      表现为首页「网络连接失败」白屏（2026-12-15 提审被驳回的根因）。
 *      这里再判一层 `platform === 'devtools'`：真机上的 develop（提审/真机预览）
 *      和 trial / release 一样读 prod.js。同时 `project.config.json` 的
 *      `packOptions.ignore` 已把 local.js 排除出上传包（双保险）。
 *   2. **线上域名与 appid 都不进仓库**：prod.js 与 local.js 都已 gitignore；
 *      appid 在开发者工具的本地配置（project.private.config.json），同样不进公开仓库。
 *      新克隆仓库后要先 `cp config/prod.example.js config/prod.js` 并填真实域名，
 *      否则体验版发不出请求——这是刻意的 fail-fast，不做静默回退。
 *   3. **devOpenid 也只在开发者工具模拟器生效**，任何真机（含审核）都走真 wx.login，
 *      不会把 `mock:xxx` 发给微信。
 */

let local = {};
try {
    // local.js 不存在是正常状态（新克隆、CI、体验版包），不能让启动失败
    // 写全 .js：小程序运行时不做目录 index 解析，省略后缀只在开发者工具里能过
    local = require('./local.js');
} catch (e) {
    local = {};
}

let prod = {};
try {
    prod = require('./prod.js');
} catch (e) {
    prod = {};
}

function envVersion() {
    try {
        const info = wx.getAccountInfoSync && wx.getAccountInfoSync();
        return (info && info.miniProgram && info.miniProgram.envVersion) || 'develop';
    } catch (e) {
        return 'develop';
    }
}

/** 运行平台：devtools / ios / android / windows / mac / ohos … */
function platform() {
    try {
        if (typeof wx.getDeviceInfo === 'function') {
            return (wx.getDeviceInfo() || {}).platform || '';
        }
        if (typeof wx.getSystemInfoSync === 'function') {
            return (wx.getSystemInfoSync() || {}).platform || '';
        }
    } catch (e) {
        // 拿不到平台按非 devtools 处理：宁可走线上地址，也不能把本机地址发给真机
    }
    return '';
}

const version = envVersion();
const isDevtools = platform() === 'devtools';
/** 仅开发者工具模拟器允许本机后端；审核版本同为 develop，但跑在真机上，必须排除 */
const isLocalDev = version === 'develop' && isDevtools;
const prodApi = (prod && prod.apiBaseUrl) || '';

// 非本机开发缺线上地址：不静默回退到任何地址，把原因直接打出来
if (!isLocalDev && !prodApi) {
    console.error(
        '[config] 缺少线上地址：config/prod.js 不存在或 apiBaseUrl 为空。' +
        '先 cp config/prod.example.js config/prod.js 并填入生产域名（该文件已 gitignore）。'
    );
}

module.exports = {
    envVersion: version,
    /** 全项目唯一的后端基地址；页面里禁止硬编码（见 AGENTS.md §3） */
    apiBaseUrl: (isLocalDev && local.apiBaseUrl) || prodApi,
    /**
     * 仅当后端 app.wechat.mock=true 时使用。
     * 只在开发者工具模拟器生效——体验版/正式版/审核版本一律空串，走真 wx.login。
     */
    devOpenid: isLocalDev ? (local.devOpenid || '') : '',
};
