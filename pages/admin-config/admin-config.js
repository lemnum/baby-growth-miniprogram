const api = require('../../utils/api');

/**
 * 系统配置：只放行白名单内的项，每项带类型与值域。
 *
 * 页面不在本地校验范围——`hint` 里写着上下限，真正的判定在服务端（`400/1039`）。
 * 前端做一份重复的规则，等于养两套会漂移的判断：改了一边忘了另一边，
 * 用户就会遇到"输入框说可以、保存时说不行"。
 *
 * 三种编辑形态由 `valueType` 决定：bool 二选一、int 数字、list 多选。
 * 不在模板里按 key 逐个写 if，加一项配置就得改一遍模板。
 */
Page({
    data: {
        /** loading | error | forbidden | ready */
        state: 'loading',
        errorText: '',

        items: [],

        /** 正在编辑的那一项（null = 弹层关着） */
        editing: null,
        /** int 的输入值 */
        editValue: '',
        /** list 已选的取值 */
        editChannels: [],
        saving: false,
    },

    onShow() {
        this.load();
    },

    onPullDownRefresh() {
        this.load().finally(() => wx.stopPullDownRefresh());
    },

    async load() {
        this.setData({ state: this.data.items.length ? this.data.state : 'loading', errorText: '' });
        try {
            const items = await api.adminConfig();
            this.setData({ state: 'ready', items: (items || []).map(decorate) });
        } catch (err) {
            if (err.isAuth) {
                wx.navigateTo({ url: '/pages/login/login' });
                return;
            }
            if (err.httpStatus === 403 || err.code === 3007) {
                this.setData({ state: 'forbidden' });
                return;
            }
            this.setData({ state: 'error', errorText: err.message || '加载失败' });
        }
    },

    // ------------------------------------------------------------------ 编辑

    onOpenEdit(e) {
        const index = Number(e.currentTarget.dataset.index);
        const item = this.data.items[index];
        if (!item || this.data.saving) {
            return;
        }
        this.setData({
            editing: item,
            editValue: item.valueType === 'list' ? '' : item.value,
            editChannels: item.valueType === 'list' ? item.value.split(',') : [],
        });
    },

    onCloseEdit() {
        this.setData({ editing: null, editValue: '', editChannels: [] });
    },

    onEditInput(e) {
        this.setData({ editValue: (e.detail.value || '').trim() });
    },

    onPickBool(e) {
        this.setData({ editValue: e.currentTarget.dataset.value });
    },

    onToggleChannel(e) {
        const value = e.currentTarget.dataset.value;
        const current = this.data.editChannels.slice();
        const index = current.indexOf(value);
        if (index >= 0) {
            current.splice(index, 1);
        } else {
            current.push(value);
        }
        this.setData({ editChannels: current });
    },

    async onSave() {
        const editing = this.data.editing;
        if (!editing || this.data.saving) {
            return;
        }
        const value = editing.valueType === 'list'
            ? this.data.editChannels.join(',')
            : this.data.editValue;
        if (!value) {
            // 服务端也会拒，但先在这里说一句，省一次往返
            wx.showToast({ title: '这一项不能为空', icon: 'none' });
            return;
        }

        this.setData({ saving: true });
        try {
            await api.writeAdminConfig(editing.key, value);
            this.setData({ saving: false, editing: null, editValue: '', editChannels: [] });
            await this.load();
            wx.showToast({ title: '已生效', icon: 'none' });
        } catch (err) {
            this.setData({ saving: false });
            // 值域错误就地显示在弹层里，让人看着 hint 改；关掉弹层只会让他重新点一遍
            wx.showModal({ title: '没有保存', content: err.message, showCancel: false });
        }
    },

    onRetry() {
        this.setData({ state: 'loading' });
        this.load();
    },

    onBack() {
        wx.navigateBack();
    },
});

const CHANNEL_LABELS = {
    code: '邀请码',
    phone: '手机号',
    email: '邮箱',
};

/** bool 显示"开/关"而不是 true/false：这一屏是给人看的，不是给程序看的。 */
function valueText(item) {
    if (item.valueType === 'bool') {
        return item.value === 'true' ? '开' : '关';
    }
    if (item.valueType === 'list') {
        return item.value
            .split(',')
            .map((code) => CHANNEL_LABELS[code] || code)
            .join('、');
    }
    return item.value;
}

function decorate(item) {
    return Object.assign({}, item, {
        valueText: valueText(item),
        channels: item.valueType === 'list'
            ? ['code', 'phone', 'email'].map((code) => ({ code, label: CHANNEL_LABELS[code] }))
            : [],
        updatedText: item.updatedAt ? formatTime(item.updatedAt) : '还没改过',
    });
}

function formatTime(ms) {
    const d = new Date(ms);
    const pad = (n) => (n < 10 ? `0${n}` : `${n}`);
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
