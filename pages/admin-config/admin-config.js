const api = require('../../utils/api');

/**
 * 系统配置：只放行白名单内的项，每项带类型与值域。
 *
 * 页面不在本地校验范围——`hint` 里写着上下限，真正的判定在服务端（`400/1039`）。
 * 前端做一份重复的规则，等于养两套会漂移的判断：改了一边忘了另一边，
 * 用户就会遇到"输入框说可以、保存时说不行"。
 *
 * 四种编辑形态由 `valueType` 决定：bool 二选一、enum 单选（选项与文案由服务端下发）、
 * int 数字、list 多选。不在模板里按 key 逐个写 if，加一项配置就得改一遍模板。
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
        /** list 已选的取值（提交用） */
        editChannels: [],
        /**
         * list 的渲染数据 [{code, label, selected}]。
         *
         * **必须有这一份**：WXML 的表达式不支持调方法（`editChannels.indexOf(x)` 恒为
         * undefined），写成那样会让每一项都显示"未选"——点开一个已经是 code,phone 的配置，
         * 看到的却是三行全空。选中状态只能在 JS 里算好再 setData。
         */
        channelOptions: [],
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
        const selected = item.valueType === 'list' ? splitList(item.value) : [];
        this.setData({
            editing: item,
            editValue: item.valueType === 'list' ? '' : item.value,
            editChannels: selected,
            channelOptions: buildChannelOptions(selected),
        });
    },

    onCloseEdit() {
        this.setData({ editing: null, editValue: '', editChannels: [], channelOptions: [] });
    },

    onEditInput(e) {
        this.setData({ editValue: (e.detail.value || '').trim() });
    },

    onPickBool(e) {
        this.setData({ editValue: e.currentTarget.dataset.value });
    },

    /** enum 单选：选项来自 `editing.options`（服务端给 value + 中文 label） */
    onPickOption(e) {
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
        this.setData({ editChannels: current, channelOptions: buildChannelOptions(current) });
    },

    /** 弹层内部的空处理器：挡住点击，别让它冒泡到遮罩上把弹层关掉 */
    noop() {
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
            this.setData({ saving: false, editing: null, editValue: '', editChannels: [], channelOptions: [] });
            await this.load();
            wx.showToast({ title: '已生效', icon: 'none' });
        } catch (err) {
            this.setData({ saving: false });
            // 值域错误就地显示在弹层里，让人看着 hint 改；关掉弹层只会让他重新点一遍
            wx.showModal({ title: '没有保存', content: err.message, showCancel: false });
        }
    },

    onOpenRoleDefaults() {
        wx.navigateTo({ url: '/pages/admin-role-defaults/admin-role-defaults' });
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
        return splitList(item.value)
            .map((code) => CHANNEL_LABELS[code] || code)
            .join('、');
    }
    if (item.valueType === 'enum') {
        // 值域与文案都由服务端给（options），这里只做查找；找不到就退回原值，不猜
        const option = (item.options || []).find((one) => one.value === item.value);
        return option ? option.label : item.value;
    }
    return item.value;
}

/** list 取值：吞掉空串与首尾空格，库里存的是 `code,phone` 这种形式 */
function splitList(value) {
    return String(value || '')
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part);
}

/** 三个可选载体，按选中状态展开给模板用（模板里不能调 indexOf） */
function buildChannelOptions(selected) {
    return ['code', 'phone', 'email'].map((code) => ({
        code,
        label: CHANNEL_LABELS[code] || code,
        selected: selected.indexOf(code) >= 0,
    }));
}

function decorate(item) {
    return Object.assign({}, item, {
        valueText: valueText(item),
        updatedText: item.updatedAt ? formatTime(item.updatedAt) : '还没改过',
    });
}

function formatTime(ms) {
    const d = new Date(ms);
    const pad = (n) => (n < 10 ? `0${n}` : `${n}`);
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
