const layout = require('../../utils/home-layout');
const notify = require('../../utils/notification');

    /**
     * 设置页：显示（首页布局）与推送（新日记提醒 / 互动汇总 / 疫苗接种提醒 / 补充次数）。
     *
     * 单独成页，让「我的」只保留一个「设置」入口；两个标签页内切换，不新增 tabBar。
     */
Page({
    data: {
        /** display（显示）/ push（推送） */
        tab: 'display',

        /** 首页布局偏好（本机）：行末显示当前布局名，点开切换 */
        layoutName: '',

        /** 推送偏好状态行（服务端权威）：[{sceneKey,label,enabled,remaining,grantedTotal}] */
        pushItems: [],
        /** 授权/加载中的按钮态，防连点 */
        pushBusy: false,
        pushError: '',
    },

    onShow() {
        this.setData({ layoutName: layout.nameOf(layout.current()) });
        this.loadPushSettings();
    },

    onPullDownRefresh() {
        this.loadPushSettings().finally(() => wx.stopPullDownRefresh());
    },

    /** 标签切换：display / push */
    onTab(e) {
        const tab = e.currentTarget.dataset.tab;
        if (tab !== 'display' && tab !== 'push') {
            return;
        }
        this.setData({ tab });
        if (tab === 'push') {
            this.loadPushSettings();
        }
    },

    /** 推送场景的展示文案（服务端只给 sceneKey，文案在前端，便于按长辈口径调） */
    pushLabel(sceneKey) {
        return sceneKey === notify.SCENE_DIARY ? '家人新日记'
            : sceneKey === notify.SCENE_DIGEST ? '赞和评论汇总'
                : sceneKey === notify.SCENE_VACCINATION ? '疫苗接种前提醒' : sceneKey;
    },

    pushStatus(item) {
        // 未配置模板的场景不弹授权，不能误导用户「点下方按钮补充」
        if (item.configured === false) {
            return '暂未开放';
        }
        return item.remaining > 0
            ? `还可收 ${item.remaining} 条`
            : '次数已用完，点下方按钮补充';
    },

    async loadPushSettings() {
        // 预取模板 ID：授权点击时必须同步调 wx.requestSubscribeMessage，不能临时联网
        const templatesPromise = notify.loadTemplates().catch(() => []);
        try {
            const [data, templates] = await Promise.all([notify.preferences(), templatesPromise]);
            const configured = {};
            (templates || []).forEach((t) => {
                if (t && t.tmplId && t.sceneKey) {
                    configured[t.sceneKey] = true;
                }
            });
            const items = (data.items || []).map((item) => {
                const row = {
                    ...item,
                    configured: !!configured[item.sceneKey],
                    label: this.pushLabel(item.sceneKey),
                };
                row.statusText = this.pushStatus(row);
                return row;
            });
            this.setData({ pushItems: items, pushError: '' });
        } catch (err) {
            this.setData({
                pushItems: [],
                pushError: err.message || '加载失败，点此重试',
            });
        }
    },

    /** 开关变更：只改开关，不动配额；用服务端返回值回显 */
    async onTogglePush(e) {
        if (this.data.pushBusy) {
            return;
        }
        const index = Number(e.currentTarget.dataset.index);
        const item = this.data.pushItems[index];
        if (!item) {
            return;
        }
        const enabled = !item.enabled;
        const next = this.data.pushItems.map((it, i) => i === index ? { ...it, enabled } : it);
        this.setData({ pushItems: next, pushBusy: true });
        try {
            const configuredByScene = {};
            this.data.pushItems.forEach((it) => { configuredByScene[it.sceneKey] = it.configured; });
            const data = await notify.updateSwitches(
                this.data.pushItems.map((it) => ({ sceneKey: it.sceneKey, enabled: it.enabled })));
            this.setData({ pushItems: (data.items || []).map((it) => {
                const row = {
                    ...it,
                    configured: configuredByScene[it.sceneKey],
                    label: this.pushLabel(it.sceneKey),
                };
                row.statusText = this.pushStatus(row);
                return row;
            }) });
        } catch (err) {
            // 回滚这一行的开关：写失败就别让界面显示一个没生效的开关
            this.setData({ pushItems: this.data.pushItems.map((it, i) => i === index ? { ...it, enabled: !enabled } : it) });
            wx.showToast({ title: err.message || '设置失败', icon: 'none' });
        } finally {
            this.setData({ pushBusy: false });
        }
    },

    /** 授权按钮：必须在点击的同步调用栈里发起 wx.requestSubscribeMessage */
    async onGrantPush() {
        if (this.data.pushBusy) {
            return;
        }
        this.setData({ pushBusy: true });
        try {
            const result = await notify.requestAuthorization();
            await this.loadPushSettings();
            if (result && result.accepted) {
                wx.showToast({ title: '次数已补充', icon: 'success' });
            } else {
                wx.showToast({ title: '未授权，次数未增加', icon: 'none' });
            }
        } catch (err) {
            wx.showModal({ title: '授权未完成', content: err.message || '请重试', showCancel: false });
        } finally {
            this.setData({ pushBusy: false });
        }
    },

    // ------------------------------------------------------------------ 显示设置

    /**
     * 首页布局切换：当前项带「（当前）」；选中写本机偏好，回首页 onShow 重新读取即生效。
     * 存的是设备级偏好，与家庭/宝宝无关，切家庭不会重置。
     */
    onOpenLayoutPicker() {
        const options = layout.list();
        const currentId = layout.current();
        wx.showActionSheet({
            itemList: options.map((item) => `${item.name}${item.id === currentId ? '（当前）' : ''}`),
            success: (res) => {
                const picked = options[res.tapIndex];
                if (!picked || picked.id === currentId) {
                    return;
                }
                layout.set(picked.id);
                this.setData({ layoutName: picked.name });
                wx.showToast({ title: `已切换为${picked.name}`, icon: 'none' });
            },
        });
    },
});
