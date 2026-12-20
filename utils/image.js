/**
 * 图片相关的杂活：选图与上传前压缩、保存到相册、上传失败文案。
 *
 * 三个坑，踩过一次就会记住：
 *   1. `scope.writePhotosAlbum` 只弹一次。用户点过「拒绝」之后不会再弹，`wx.authorize`
 *      会直接 fail，唯一出路是引导去 `wx.openSetting` 手动打开——所以这里必须区分
 *      "没问过" 和 "问过但拒绝了"。
 *   2. 下载走的是**另一个**白名单：`downloadFile 合法域名`。只在小程序后台配了
 *      request 域名的话，开发者工具里（勾了"不校验域名"）一切正常，真机保存必然失败。
 *   3. 这两个接口失败时给的是 `errMsg` 字符串（`auth deny` / `cancel`），没有 errCode，
 *      拿 code 判断永远是 undefined。
 */

const privacy = require('./privacy');

/** 单张图片上限：与后端 app.file.max-bytes（20MB）对齐 */
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

/** 超过上限时逐级尝试的压缩质量（0–100，越小越小） */
const COMPRESS_QUALITIES = [85, 70, 55, 40, 25, 10];

/** 统一取错误文案：wx 接口给 errMsg，业务错误给 message */
function messageOf(err) {
    if (!err) {
        return '';
    }
    return err.errMsg || err.message || '';
}

function isCancel(err) {
    return messageOf(err).toLowerCase().indexOf('cancel') >= 0;
}

function isAuthDenied(err) {
    const msg = messageOf(err).toLowerCase();
    return msg.indexOf('auth deny') >= 0
        || msg.indexOf('auth denied') >= 0
        || msg.indexOf('authorize:fail') >= 0;
}

/**
 * 确认相册写入权限。
 *
 * 三态：true = 已授权；undefined = 还没问过，可以弹；false = 问过被拒，
 * 再调 authorize 不会弹窗，只能去设置页。
 */
function ensureAlbumAuth() {
    return new Promise((resolve, reject) => {
        wx.getSetting({
            success(res) {
                const granted = (res.authSetting || {})['scope.writePhotosAlbum'];
                if (granted === true) {
                    resolve();
                    return;
                }
                if (granted === false) {
                    reject({ authDenied: true, errMsg: 'auth deny' });
                    return;
                }
                wx.authorize({
                    scope: 'scope.writePhotosAlbum',
                    success: () => resolve(),
                    fail: (err) => reject(err),
                });
            },
            fail: (err) => reject(err),
        });
    });
}

/**
 * 小程序内部的临时/用户文件路径（安卓与开发者工具上）长这样：`http://tmp/xxx`、
 * `http://usr/xxx`、`http://store/xxx`。它们看着像网址，其实是本地文件，**不能**下载：
 * `wx.downloadFile` 只认后台配置的合法域名，`tmp` 不在白名单里，必然失败。
 * 成长卡片这类"画布生成的临时文件"正好就是这个形式——按 url 前缀一刀切会让保存到相册
 * 变成"下载失败"。
 */
const LOCAL_PATH_PATTERN = /^https?:\/\/(tmp|usr|store)\//i;

/** 只有真正的外部 http(s) 地址才需要先下载 */
function isRemote(url) {
    return /^https?:\/\//i.test(url) && !LOCAL_PATH_PATTERN.test(url);
}

function download(url) {
    return new Promise((resolve, reject) => {
        wx.downloadFile({
            url,
            // 弱网下默认 60s 太久，用户以为卡死；20s 足够一张几 MB 的图
            timeout: 20000,
            success(res) {
                if (res.statusCode === 200 && res.tempFilePath) {
                    resolve(res.tempFilePath);
                    return;
                }
                reject({ message: `下载失败（${res.statusCode}）` });
            },
            fail: (err) => reject(err),
        });
    });
}

function writeToAlbum(filePath) {
    return new Promise((resolve, reject) => {
        wx.saveImageToPhotosAlbum({
            filePath,
            success: () => resolve(),
            fail: (err) => reject(err),
        });
    });
}

/** 被拒过之后只能去设置页，弹一个说明比直接 openSetting 好——否则用户不知道为什么要跳走 */
function promptOpenSetting() {
    wx.showModal({
        title: '需要相册权限',
        content: '保存图片需要允许「保存到相册」，去设置里打开就能用了',
        confirmText: '去设置',
        success(res) {
            if (res.confirm) {
                wx.openSetting({});
            }
        },
    });
}

/**
 * 保存一张图到相册。
 *
 * @param {string} url 站内绝对地址（`api.mediaUrl()` 拼好的）或本地临时路径
 * @param {{successText?:string}} [options]
 * @returns {Promise<boolean>} 是否保存成功。用户主动取消也算 false，但不提示错误。
 */
async function saveToAlbum(url, options) {
    if (!url) {
        wx.showToast({ title: '图片地址无效', icon: 'none' });
        return false;
    }
    const opts = options || {};
    wx.showLoading({ title: '保存中', mask: true });
    try {
        // 先同步隐私协议，再申请相册权限：两个都是"用户拒绝就只能去设置"的硬门槛
        await privacy.ensure();
        await ensureAlbumAuth();
        // 已经是本地文件就直接写，省一次下载。注意判据是 isRemote 而不是 /^https?:/：
        // 画布产出的临时文件在安卓上是 http://tmp/… ，按 url 前缀判会去下载一个不存在的域名
        const filePath = isRemote(url) ? await download(url) : url;
        await writeToAlbum(filePath);
        wx.hideLoading();
        wx.showToast({ title: opts.successText || '已保存到相册', icon: 'success' });
        return true;
    } catch (err) {
        wx.hideLoading();
        // 用户在系统弹窗或相册写入确认里点了取消：不是错误，安静返回
        if (isCancel(err)) {
            return false;
        }
        // 隐私协议被拒（103/104）或后台没声明（112）：给"查看协议"的出口
        if (privacy.isPrivacyError(err)) {
            privacy.explain(err);
            return false;
        }
        if ((err && err.authDenied) || isAuthDenied(err)) {
            promptOpenSetting();
            return false;
        }
        // 真机最常见的是"下载失败"——十有八九是 downloadFile 域名没配
        wx.showToast({ title: messageOf(err) || '保存失败，请重试', icon: 'none' });
        return false;
    }
}

/**
 * 上传失败的文案：按业务码分，不是把所有失败都说成"上传失败"。
 *
 * 1015/1016 换一张就能过；3007/3012 换图也没用（权限/家庭状态的问题），
 * 混在一起说会让用户反复选图，而问题根本不在图上。
 *
 * 放在这里而不是各页面各写一份：发布页和编辑页用的是同一个上传接口，
 * 两份映射一旦漂移，同一个错误在两个页面会显示成两句话。
 */
/**
 * 把图片 + 显示焦点拼成 CSS background 样式，供 WXML 的 style 直接用。
 *
 * 小程序 image 的 aspectFill 固定取正中，没有 object-position；改用 view 的
 * background-size:cover + background-position:X% Y% 才是等价的"指定焦点"写法：
 * X% 让图片的 X% 点对齐容器的 X% 点，0=左、0.5=中、1=右（Y 同理）。
 *
 * 焦点缺省按 0.5（居中）处理，与 aspectFill 旧行为一致；url 为空返回空串，
 * 让调用方据此画占位（文字头像 / 默认底图），而不是渲染一个空背景。
 *
 * @param {string} url 绝对图片地址（api.mediaUrl 拼好的）
 * @param {number} [fx] 横向焦点 0..1
 * @param {number} [fy] 纵向焦点 0..1
 * @returns {string} style 片段
 */
/**
 * 把「图地址 + 焦点 + 缩放」拼成展示层的 inline style。
 *
 * 语义：
 * - background-size: cover —— 铺满容器，等价于旧版 image mode="aspectFill"；
 * - background-position: X% Y% —— 图片的 X% 点对齐容器的 X% 点，即焦点落在这里；
 * - transform: scale(z) + transform-origin: X% Y% —— 围绕焦点放大，焦点处内容不动。
 *
 * 三者组合出的可视区域，和档案页取景框里框住的那块严格一致（取景框用的就是同一份参数），
 * 所以选图时看到的就是首页/相册里会显示的样子。
 *
 * 容器必须 overflow: hidden，否则放大后的背景会溢出到相邻元素上。
 * zoom 缺失或非法按 1（纯 cover，和加缩放之前的行为一致）。
 */
function focusStyle(url, fx, fy, zoom) {
    if (!url) {
        return '';
    }
    const x = (typeof fx === 'number' && isFinite(fx)) ? fx : 0.5;
    const y = (typeof fy === 'number' && isFinite(fy)) ? fy : 0.5;
    const z = (typeof zoom === 'number' && isFinite(zoom)) ? zoom : 1;
    const px = (Math.max(0, Math.min(1, x)) * 100).toFixed(2);
    const py = (Math.max(0, Math.min(1, y)) * 100).toFixed(2);
    // 单引号包 URL：WXML style 用双引号，且 URL 可能带 query（&）
    let style = `background-image: url('${url}'); background-size: cover; background-position: ${px}% ${py}%;`;
    const scale = Math.max(1, Math.min(4, z));
    if (scale > 1.0001) {
        style += ` transform: scale(${scale.toFixed(3)}); transform-origin: ${px}% ${py}%;`;
    }
    return style;
}

/**
 * 选图（统一入口）。是否原图由调用方传入，默认压缩图。
 *
 * `sizeType` 只决定微信交出的临时文件是哪一档：
 * - false（默认）→ ['compressed']，体积小、传得快
 * - true → ['original']，保留原图质量，但可能很大，由 ensureUploadSize 兜底
 *
 * @param {{count?:number, original?:boolean, sourceType?:string[]}} [options]
 * @returns {Promise<Array<{tempFilePath:string, size?:number}>>}
 */
function chooseImages(options) {
    const opts = options || {};
    return new Promise((resolve, reject) => {
        wx.chooseMedia({
            count: opts.count || 1,
            mediaType: ['image'],
            sizeType: opts.original ? ['original'] : ['compressed'],
            sourceType: opts.sourceType || ['album', 'camera'],
            success: (res) => resolve(res.tempFiles || []),
            fail: reject,
        });
    });
}

/** 本地临时文件大小（字节）。拿不到返回 0，调用方按"未超限"交给服务端兜底 */
function fileSizeOf(filePath) {
    return new Promise((resolve) => {
        wx.getFileSystemManager().getFileInfo({
            filePath,
            success: (res) => resolve(res.size || 0),
            fail: () => resolve(0),
        });
    });
}

/** wx.compressImage 的 Promise 封装：失败时 reject（不支持该格式时也会失败） */
function compressOnce(src, quality) {
    return new Promise((resolve, reject) => {
        wx.compressImage({
            src,
            quality,
            success: (res) => resolve(res.tempFilePath),
            fail: reject,
        });
    });
}

/**
 * 上传前把图片压到单张上限（20MB）以内。
 *
 * 未超过直接返回原路径；超过则用 `wx.compressImage` 逐级降质量，直到体积 ≤ 上限。
 * 压不下来（如 PNG 等 wx.compressImage 不支持的格式、或降到最低质量仍超）返回
 * `{ ok: false, reason: 'too-large' }`，页面据此提示不上传。
 *
 * @param {string} filePath 本地临时路径
 * @param {number} [knownSize] 选图时微信给的字节数（有就省一次 getFileInfo）
 * @returns {Promise<{ok:true, filePath:string, size:number} | {ok:false, reason:'too-large'}>}
 */
async function ensureUploadSize(filePath, knownSize) {
    const size = (typeof knownSize === 'number' && knownSize > 0)
        ? knownSize
        : await fileSizeOf(filePath);
    if (!(size > MAX_UPLOAD_BYTES)) {
        return { ok: true, filePath, size };
    }
    for (const quality of COMPRESS_QUALITIES) {
        let out;
        try {
            out = await compressOnce(filePath, quality);
        } catch (err) {
            // 压缩失败（格式不支持等）时继续试更低质量没有意义，直接走"压不下来"分支
            break;
        }
        const outSize = await fileSizeOf(out);
        if (outSize > 0 && outSize <= MAX_UPLOAD_BYTES) {
            return { ok: true, filePath: out, size: outSize };
        }
    }
    return { ok: false, reason: 'too-large' };
}

function uploadErrorText(err) {
    switch (err && err.code) {
        case 1015:
            return '格式不支持';
        case 1016:
            return '超过 20MB';
        case 1014:
            return '未通过审核';
        case 3007:
            return '没有发日记权限';
        case 3012:
            return '家庭已申请删除';
        default:
            return '上传失败';
    }
}

module.exports = {
    saveToAlbum,
    uploadErrorText,
    focusStyle,
    chooseImages,
    ensureUploadSize,
    MAX_UPLOAD_BYTES,
};
