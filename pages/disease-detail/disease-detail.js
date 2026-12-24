/**
 * 疾病介绍：从疫苗详情 / 接种详情的「预防疾病」行点进来。
 *
 * 三条：
 *   1. 只读页：展示疾病简介、如何预防、可预防本病的疫苗列表。
 *   2. 疫苗行点回「疫苗详情」（带 familyId / childId），可看剂次并添加到接种表。
 *   3. 内容不做医学判断；来源与免责声明必须显示。
 */
const api = require('../../utils/api');
const demo = require('../../utils/demo');

Page({
    data: {
        state: 'loading',
        errorText: '',

        familyId: null,
        childId: null,
        diseaseId: null,

        disease: null,
        demoMode: false,
    },

    async onLoad(query) {
        const familyId = Number(query.familyId);
        const childId = Number(query.childId);
        const diseaseId = Number(query.diseaseId);
        if (!familyId || !childId || !diseaseId) {
            this.setData({ state: 'error', errorText: '页面参数不对，请从疫苗详情重新进入' });
            return;
        }
        this.setData({ familyId, childId, diseaseId, demoMode: demo.isOn() });
        await this.bootstrap();
    },

    onPullDownRefresh() {
        this.bootstrap().finally(() => wx.stopPullDownRefresh());
    },

    async bootstrap() {
        if (this.data.state !== 'ready') {
            this.setData({ state: 'loading', errorText: '' });
        }
        const { familyId, childId, diseaseId } = this.data;
        try {
            const detail = await api.vaccinationDisease(familyId, childId, diseaseId);
            this.setData({
                state: 'ready',
                disease: {
                    name: detail.name || '',
                    summary: detail.summary || '',
                    introText: detail.introText || '',
                    preventionText: detail.preventionText || '',
                    sourceNote: detail.sourceNote || '',
                    disclaimer: detail.disclaimer || '',
                    vaccines: (detail.vaccines || []).map((item) => ({
                        vaccineId: item.vaccineId,
                        name: item.name,
                        category: item.category || 'optional',
                        added: Boolean(item.added),
                        groupCount: item.groupCount || 0,
                    })),
                },
            });
        } catch (error) {
            this.setData({ state: 'error', errorText: error.message || '网络不太顺，请重试' });
        }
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

    onRetry() {
        this.bootstrap();
    },
});
