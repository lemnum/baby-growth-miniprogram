const api = require('../../utils/api');
const { initial } = require('../../utils/format');

/** 三个筛选档。放在 data 里而不是模板里写死：加"待激活"时只改这一处。 */
const STATUS_TABS = [
    { value: '', label: '全部' },
    { value: 'active', label: '正常' },
    { value: 'disabled', label: '已停用' },
];

/**
 * 用户管理：列表 / 搜索 / 按状态筛。
 *
 * 搜索走服务端（`keyword` 同时匹配用户名、昵称、手机号），不在这里过滤本地数组：
 * 列表是分页的，本地过滤只能搜"已经加载的那几页"，用户会以为"这个人不存在"。
 *
 * 分页用触底加载而不是页码按钮：小程序里没有"上一页/下一页"的肌肉记忆，
 * 而一页 20 条已经够滑很久了。
 */
Page({
    data: {
        /** loading | error | forbidden | ready */
        state: 'loading',
        errorText: '',

        tabs: STATUS_TABS,
        keyword: '',
        /** '' 全部 | active | disabled | pending */
        status: '',

        items: [],
        page: 1,
        pageSize: 20,
        total: 0,
        /** 还有下一页 */
        hasMore: false,
        loadingMore: false,
    },

    onShow() {
        // 从详情页返回时列表可能已经变了（启停/改角色），所以每次显示都重新拉第一页
        this.reload();
    },

    onPullDownRefresh() {
        this.reload().finally(() => wx.stopPullDownRefresh());
    },

    onReachBottom() {
        if (this.data.hasMore && !this.data.loadingMore) {
            this.load(this.data.page + 1);
        }
    },

    reload() {
        return this.load(1);
    },

    async load(page) {
        const first = page === 1;
        this.setData({
            state: first && !this.data.items.length ? 'loading' : this.data.state,
            errorText: '',
            loadingMore: !first,
        });
        try {
            const data = await api.adminUsers({
                keyword: this.data.keyword,
                status: this.data.status,
                page,
                pageSize: this.data.pageSize,
            });
            const items = (data.items || []).map(decorate);
            const total = data.total || 0;
            this.setData({
                state: 'ready',
                items: first ? items : this.data.items.concat(items),
                page,
                total,
                hasMore: (first ? items.length : this.data.items.length + items.length) < total,
                loadingMore: false,
            });
        } catch (err) {
            this.setData({ loadingMore: false });
            if (err.isAuth) {
                wx.navigateTo({ url: '/pages/login/login' });
                return;
            }
            if (err.httpStatus === 403 || err.code === 3007) {
                this.setData({ state: 'forbidden' });
                return;
            }
            if (first) {
                this.setData({ state: 'error', errorText: err.message || '加载失败' });
            } else {
                wx.showToast({ title: err.message || '加载失败', icon: 'none' });
            }
        }
    },

    onKeywordInput(e) {
        this.setData({ keyword: (e.detail.value || '').trim() });
    },

    /** 只在点键盘的"搜索"时查：每输入一个字就请求一次，既费流量又会让结果乱闪 */
    onSearch() {
        this.reload();
    },

    onClearKeyword() {
        this.setData({ keyword: '' });
        this.reload();
    },

    onSelectStatus(e) {
        const status = e.currentTarget.dataset.status || '';
        if (status === this.data.status) {
            return;
        }
        this.setData({ status });
        this.reload();
    },

    onOpenUser(e) {
        const { id } = e.currentTarget.dataset;
        wx.navigateTo({ url: `/pages/admin-user/admin-user?id=${id}` });
    },

    onRetry() {
        this.setData({ state: 'loading' });
        this.reload();
    },

    onBack() {
        wx.navigateBack();
    },
});

/** 列表项加工：状态翻成人话、角色标签拼好、手机号脱敏。 */
function decorate(item) {
    let statusText = '待激活';
    let statusClass = 'pending';
    if (item.status === 'active') {
        statusText = '正常';
        statusClass = 'active';
    } else if (item.status === 'disabled') {
        statusText = '已停用';
        statusClass = 'disabled';
    }
    const tags = [];
    if (item.isAdmin) {
        tags.push('管理员');
    }
    if (item.phone) {
        tags.push(maskPhone(item.phone));
    }
    return Object.assign({}, item, {
        initial: initial(item.nickname || item.username || '?'),
        statusText,
        statusClass,
        tags: tags.join(' · '),
        // self 与 lastAdmin 服务端算好：详情页据此把按钮画灰，这里只用来标"这是你"
        selfText: item.self ? '你' : '',
    });
}

/** 138****8000：列表常被截图转发，号码不必整串出现在一屏里。 */
function maskPhone(phone) {
    if (!phone || phone.length < 7) {
        return phone || '';
    }
    return `${phone.slice(0, 3)}****${phone.slice(-4)}`;
}
