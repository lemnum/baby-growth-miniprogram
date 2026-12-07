/**
 * 运行时配置：线上地址固定，开发覆盖写在 config/local.js（已 gitignore）。
 *
 * 两条硬规则：
 *   1. **体验版 / 正式版永远只读这里的线上地址**，local.js 只在 develop 生效。
 *      这样上传体验版时即使本机还留着 local.js，也不会把 mock openid 发给微信。
 *   2. appid 不在这里。它是开发者工具的本地配置（project.private.config.json），
 *      同样已 gitignore，不进公开仓库，也不进任何镜像。
 */

let local = {};
try {
    // local.js 不存在是正常状态（新克隆、CI、体验版包），不能让启动失败
    // 写全 .js：小程序运行时不做目录 index 解析，省略后缀只在开发者工具里能过
    local = require('./local.js');
} catch (e) {
    local = {};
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

module.exports = {
    envVersion: version,
    /** 全项目唯一的后端基地址；页面里禁止硬编码（见 AGENTS.md §3） */
    apiBaseUrl: (isDevelop && local.apiBaseUrl) || 'https://REDACTED_DOMAIN/api',
    /**
     * 仅当后端 app.wechat.mock=true 时使用。
     * 只在 develop 生效——体验版/正式版一律空串，走真 wx.login。
     */
    devOpenid: isDevelop ? (local.devOpenid || '') : '',
};
