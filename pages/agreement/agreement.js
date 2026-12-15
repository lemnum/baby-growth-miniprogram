const docs = require('./content');

/**
 * 协议页：用户协议与隐私政策共用一页，用 `?type=user|privacy` 区分。
 *
 * 两份都是纯静态文本，不依赖登录态与接口——审核员、未登录用户都应能直接打开。
 * 文案放在 content.js，改条款只改那一个文件。
 */
Page({
    data: {
        doc: null,
    },

    onLoad(options) {
        const key = options && options.type === 'privacy' ? 'privacy' : 'user';
        const doc = docs[key];
        this.setData({ doc });
        wx.setNavigationBarTitle({ title: doc.title });
    },
});
