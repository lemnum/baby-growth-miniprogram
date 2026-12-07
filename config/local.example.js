/**
 * 本机开发配置示例。
 * 复制为 config/local.js 后按需修改；local.js 已在 .gitignore 里，不会进仓库。
 * 真实 appid 也不写在这里：它属于开发者工具配置 project.private.config.json。
 */
module.exports = {
    // 后端本地地址；真机预览时换成电脑的局域网 IP
    apiBaseUrl: 'http://127.0.0.1:8080/api',
    // 仅后端 WECHAT_MOCK=true 时使用；接真微信凭证后置空
    devOpenid: 'dev-openid-001',
};
