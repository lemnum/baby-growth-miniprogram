/**
 * 隐私保护指引更新提示。
 *
 * 只负责展示与收集用户动作：同意必须由 WXML 里的
 * `<button open-type="agreePrivacyAuthorization">` 完成，微信才会记录同步状态；
 * 这里不直接调 wx.openPrivacyContract，协议页交给页面统一走 utils/privacy.js。
 */
Component({
    properties: {
        show: {
            type: Boolean,
            value: false,
        },
        contractName: {
            type: String,
            value: '',
        },
    },

    methods: {
        noop() {},

        onContract() {
            this.triggerEvent('contract');
        },

        onAgree() {
            this.triggerEvent('agree');
        },

        onLater() {
            this.triggerEvent('later');
        },
    },
});
