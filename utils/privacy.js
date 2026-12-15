/**
 * 隐私授权。
 *
 * 基础库 2.32.3+ 在调用隐私接口时会自动弹官方隐私弹窗（前提是后台已填
 * 《用户隐私保护指引》）；这里不重复造弹窗，只做四件事：
 *   1. 在打开相册/相机、写相册之前先 `requirePrivacyAuthorize`，
 *      让授权发生在用户动作之前，而不是选完图才报错；
 *   2. 用户拒绝后给一个「查看隐私协议」的出口，而不是把 errno 112 直接甩给用户；
 *   3. `getSetting()` 查询是否有待同意的协议更新（后台新增隐私类型后老用户会重新变 true），
 *      首页据此做一次主动提示；
 *   4. `openContract()` 统一打开官方协议页。
 *
 * 注意：`wx.requirePrivacyAuthorize` 不是"申请权限"，它只触发一次隐私协议确认；
 * 真正的相册写入权限仍由 utils/image.js 的 scope.writePhotosAlbum 处理。
 */

function messageOf(err) {
    if (!err) {
        return '';
    }
    return err.errMsg || err.message || '';
}

function isCancel(err) {
    return messageOf(err).toLowerCase().indexOf('cancel') >= 0;
}

/** 103/104 = 用户在官方弹窗里拒绝；112 = 后台没声明对应隐私类型 */
function isPrivacyError(err) {
    const errno = err && (err.errno || err.errCode);
    if (errno === 103 || errno === 104 || errno === 112) {
        return true;
    }
    const msg = messageOf(err).toLowerCase();
    return msg.indexOf('privacy') >= 0 || msg.indexOf('隐私') >= 0;
}

/** 调隐私接口前的轻量前置。老基础库没有这个 API 就直接放行。 */
function ensure() {
    return new Promise((resolve, reject) => {
        if (typeof wx.requirePrivacyAuthorize !== 'function') {
            resolve();
            return;
        }
        wx.requirePrivacyAuthorize({
            success: () => resolve(),
            fail: (err) => reject(err || { errMsg: '未同意隐私协议' }),
        });
    });
}

/** 查询隐私授权状态。老基础库没有这个 API 时按「无需授权」处理，不影响主流程。 */
function getSetting() {
    return new Promise((resolve, reject) => {
        if (typeof wx.getPrivacySetting !== 'function') {
            resolve({ needAuthorization: false, privacyContractName: '' });
            return;
        }
        wx.getPrivacySetting({
            success: (res) => resolve(res || {}),
            fail: (err) => reject(err || {}),
        });
    });
}

/** 打开官方《用户隐私保护指引》页面；老基础库静默跳过。 */
function openContract() {
    if (typeof wx.openPrivacyContract === 'function') {
        wx.openPrivacyContract({});
    }
}

/**
 * 给用户一个可操作的出口：看协议，或者知道为什么用不了。
 *
 * @param {object} [options] 可按场景改文案：`scene`（如「定位」）、`items`（如「位置信息」）。
 *   不传时保持相册/相机的默认文案，老调用点不用改。
 */
function explain(err, options) {
    if (isCancel(err)) {
        return;
    }
    const scene = (options && options.scene) || '相册';
    const items = (options && options.items) || '相册、相机或保存图片';
    const msg = messageOf(err);
    if (msg.indexOf('not declared') >= 0 || (err && err.errno === 112)) {
        wx.showModal({
            title: `暂不能使用${scene}`,
            content: '小程序还没有在小程序后台声明这项隐私用途，请联系管理员补充《用户隐私保护指引》后再试。',
            showCancel: false,
        });
        return;
    }
    wx.showModal({
        title: '需要同意隐私协议',
        content: `使用${items}前，需要先阅读并同意《用户隐私保护指引》。`,
        confirmText: '查看协议',
        cancelText: '取消',
        success(res) {
            if (res.confirm) {
                openContract();
            }
        },
    });
}

module.exports = { ensure, explain, isPrivacyError, isCancel, getSetting, openContract };
