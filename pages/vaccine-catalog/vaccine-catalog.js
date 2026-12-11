/**
 * 疫苗库：两个分类 tab + 本地搜索 + 「已添加 n 组」。
 *
 * 四条：
 *   1. **两个分类都预取**。服务端的 `category` 缺省是 `optional`（不是"全部"），
 *      而目录只有二十几个品种，一次取两份再本地过滤，比"每敲一个字打一次接口"稳得多
 *      ——小程序的每次按键都发请求，同 IP 频控会先被打满。
 *   2. **没有"已添加就不能再加"**。这里显示的是"已添加 n 组"，可以继续加（重复添加走确认弹窗）。
 *      文案里不许出现"仅可添加一次"这类说法：换牌子、两地各记一份都是真实需求。
 *   3. **免疫规划那一屏也能点进详情添加**。用途是"整组误删后恢复"和"换一套方案"，
 *      不是"只能看看"。
 *   4. 副标题只由三块拼成：`共{n}剂` / `价格` / `建档已加入`。**不给任何品种写专属文案**
 *      （"每年一次""年度"这类），品种之间唯一的差别是数据。
 */
const api = require('../../utils/api');

const TAB_OPTIONAL = 'optional';
const TAB_NEPI = 'nepi';

Page({
    data: {
        state: 'loading',
        errorText: '',

        familyId: null,
        childId: null,
        tab: TAB_OPTIONAL,
        keyword: '',

        list: [],
        total: 0,
    },

    async onLoad(query) {
        const familyId = Number(query.familyId);
        const childId = Number(query.childId);
        if (!familyId || !childId) {
            this.setData({ state: 'error', errorText: '页面参数不对，请从接种表重新进入' });
            return;
        }
        this.setData({ familyId, childId });
        await this.bootstrap();
    },

    /** 从详情 / 自定义表单返回：`已添加 n 组` 必须立刻反映刚才那次添加 */
    onShow() {
        if (this.data.state === 'ready') {
            this.load();
        }
    },

    onPullDownRefresh() {
        this.bootstrap().finally(() => wx.stopPullDownRefresh());
    },

    async bootstrap() {
        if (this.data.state !== 'ready') {
            this.setData({ state: 'loading', errorText: '' });
        }
        try {
            await this.load();
            this.setData({ state: 'ready' });
        } catch (error) {
            this.setData({ state: 'error', errorText: error.message || '网络不太顺，请重试' });
        }
    },

    async load() {
        const { familyId, childId } = this.data;
        const [optional, nepi] = await Promise.all([
            api.vaccinationCatalog(familyId, childId, { category: TAB_OPTIONAL }),
            api.vaccinationCatalog(familyId, childId, { category: TAB_NEPI }),
        ]);
        this.catalogs = { [TAB_OPTIONAL]: optional || [], [TAB_NEPI]: nepi || [] };
        this.applyFilter();
    },

    onSwitchTab(event) {
        const tab = event.currentTarget.dataset.tab;
        if (!tab || tab === this.data.tab) {
            return;
        }
        this.setData({ tab });
        this.applyFilter();
    },

    onKeyword(event) {
        this.setData({ keyword: event.detail.value || '' });
        this.applyFilter();
    },

    onClearKeyword() {
        this.setData({ keyword: '' });
        this.applyFilter();
    },

    applyFilter() {
        const tab = this.data.tab;
        const keyword = (this.data.keyword || '').trim().toLowerCase();
        const source = (this.catalogs && this.catalogs[tab]) || [];
        const list = source
            .filter((item) => {
                if (!keyword) {
                    return true;
                }
                // 名称与"预防疾病"都匹配：家长更可能记得"防肺炎"而不是品种全名
                return `${item.name || ''} ${item.preventHint || ''}`.toLowerCase().includes(keyword);
            })
            .map((item) => ({
                vaccineId: item.vaccineId,
                name: item.name,
                reminder: reminderOf(item),
                groupCount: item.groupCount || 0,
                // 已有组就把组摘要拼成一行，点进详情才看得到全量
                groupsText: (item.groups || [])
                    .map((group) => `第${group.groupIndex}组 · ${group.doseCount}剂` +
                        `（已接种 ${group.doneCount}）`)
                    .slice(0, 2)
                    .join('；'),
            }));
        this.setData({ list, total: source.length });
    },

    onOpenVaccine(event) {
        const vaccineId = Number(event.currentTarget.dataset.id);
        if (!vaccineId) {
            return;
        }
        wx.navigateTo({
            url: `/pages/vaccine-detail/vaccine-detail?familyId=${this.data.familyId}`
                + `&childId=${this.data.childId}&vaccineId=${vaccineId}`,
        });
    },

    onOpenCustom() {
        wx.navigateTo({
            url: `/pages/vaccine-custom/vaccine-custom?familyId=${this.data.familyId}`
                + `&childId=${this.data.childId}`,
        });
    },
});

/**
 * 副标题。三块：剂次数、费用、是否建档已加入。
 *
 * 费用只用服务端给的 `priceHint` 原文（各省价不同，前端算不出也不该算）：
 * 它可能是一句"以接种门诊公示价格为准"，所以交给样式单行省略，不在这里截断。
 */
function reminderOf(item) {
    const parts = [`共 ${item.doseTotal || 0} 剂`];
    if (item.autoAdd) {
        parts.push('建档已加入');
    } else if (item.allFree) {
        parts.push('免费');
    } else if (item.priceHint) {
        parts.push(item.priceHint);
    }
    if (item.schemeCount > 1) {
        parts.push(`${item.schemeCount} 套方案`);
    }
    return parts.join(' · ');
}
