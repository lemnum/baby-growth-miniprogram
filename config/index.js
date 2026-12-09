/**
 * 运行时配置：线上地址来自 config/prod.js，开发覆盖来自 config/local.js。
 *
 * 两条硬规则：
 *   1. **体验版 / 正式版永远只读 prod.js 的线上地址**，local.js 只在 develop 生效。
 *      这样上传体验版时即使本机还留着 local.js，也不会把 mock openid 发给微信。
 *   2. **线上域名与 appid 都不进仓库**：prod.js 与 local.js 都已 gitignore；
 *      appid 在开发者工具的本地配置（project.private.config.json），同样不进公开仓库。
 *      新克隆仓库后要先 `cp config/prod.example.js config/prod.js` 并填真实域名，
 *      否则体验版发不出请求——这是刻意的 fail-fast，不做静默回退。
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

const version = envVersion();
const isDevelop = version === 'develop';
const prodApi = (prod && prod.apiBaseUrl) || '';

// 非开发环境缺线上地址：不静默回退到任何地址，把原因直接打出来
if (!isDevelop && !prodApi) {
    console.error(
        '[config] 缺少线上地址：config/prod.js 不存在或 apiBaseUrl 为空。' +
        '先 cp config/prod.example.js config/prod.js 并填入生产域名（该文件已 gitignore）。'
    );
}

module.exports = {
    envVersion: version,
    /** 全项目唯一的后端基地址；页面里禁止硬编码（见 AGENTS.md §3） */
    apiBaseUrl: (isDevelop && local.apiBaseUrl) || prodApi,
    /**
     * 仅当后端 app.wechat.mock=true 时使用。
     * 只在 develop 生效——体验版/正式版一律空串，走真 wx.login。
     */
    devOpenid: isDevelop ? (local.devOpenid || '') : '',
};
