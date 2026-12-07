const api = require('../../utils/api');

/**
 * 管理员专区首页：概览 + 四个入口。
 *
 * 这一页只回答两个问题：**现在有多少人在用**，以及**我要去哪里做事**。
 * 具体操作（改状态、改角色、改配置）都在二级页，这一页不放任何写操作——
 * 一个"首页就能停用账号"的界面，误点的代价太大。
 *
 * `isAdmin` 的判定不在这一页做：`/api/admin/overview` 本身就会对非管理员返回
 * `403/3007`，页面把这个 403 画成"没有权限"即可。前端再猜一次角色，等于多一处会漂移的判断。
 */
Page({
    data: {
        /** loading | error | forbidden | ready */
        state: 'loading',
        errorText: '',

        /** {userCount, activeUserCount, disabledUserCount, todayNewUsers,
         *   familyCount, childCount, todaySmsCount, usableInviteCount} */
        overview: null,
    },

    onShow() {
        this.load();
    },

    onPullDownRefresh() {
        this.load().finally(() => wx.stopPullDownRefresh());
    },

    async load() {
        this.setData({ state: this.data.overview ? this.data.state : 'loading', errorText: '' });
        try {
            const overview = await api.adminOverview();
            this.setData({ state: 'ready', overview });
        } catch (err) {
            if (err.isAuth) {
                wx.navigateTo({ url: '/pages/login/login' });
                return;
            }
            // 403/3007：不是管理员。给一句话 + 返回，不要留一片空白让人以为加载失败
            if (err.httpStatus === 403 || err.code === 3007) {
                this.setData({ state: 'forbidden' });
                return;
            }
            this.setData({ state: 'error', errorText: err.message || '加载失败' });
        }
    },

    onRetry() {
        this.setData({ state: 'loading' });
        this.load();
    },

    onBack() {
        wx.navigateBack();
    },

    onOpenUsers() {
        wx.navigateTo({ url: '/pages/admin-users/admin-users' });
    },

    onOpenConfig() {
        wx.navigateTo({ url: '/pages/admin-config/admin-config' });
    },

    onOpenInvites() {
        wx.navigateTo({ url: '/pages/admin-invites/admin-invites' });
    },

    onOpenAudits() {
        wx.navigateTo({ url: '/pages/admin-audit/admin-audit' });
    },
});
