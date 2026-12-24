/**
 * 疫苗详情：选「从第几剂开始」+ 添加到接种表。
 *
 * 四条：
 *   1. **必须给"从第几剂开始"**。宝宝可能在外院已经打过前几针，不给起始剂次
 *      等于逼家长加完再手删三行，而"已处理"的语义是那几剂根本不进计划。
 *   2. **按钮文案必须带"新增几剂 · 第几组"**。只写"添加到接种表"会让人以为覆盖原有计划，
 *      而重复添加走的其实是新组。
 *   3. `409/5021` **是提醒不是拒绝**：弹窗里把已有组和"将新增什么"都写出来，
 *      确认后同一个请求带 `confirm=true` 重发，必定成功。
 *   4. 免疫规划品种也能从这里添加（`auto_add=1` 不再拒绝）：用途是"整组误删后恢复"。
 */
const api = require('../../utils/api');

Page({
    data: {
        state: 'loading',
        errorText: '',

        familyId: null,
        childId: null,
        vaccineId: null,

        detail: null,
        schemes: [],
        schemeIndex: 0,
        scheme: null,

        /** 知识区页签：疫苗简介 / 注意事项 / 补种原则（catchupText 为空时第三个不出现） */
        tabs: [],
        tab: 'intro',

        /** 起始剂次选项：每一项 `{value, label}` */
        starts: [],
        startIndex: 0,
        startDoseNo: 1,

        count: 0,
        nextGroupIndex: 1,

        saving: false,
    },

    async onLoad(query) {
        const familyId = Number(query.familyId);
        const childId = Number(query.childId);
        const vaccineId = Number(query.vaccineId);
        if (!familyId || !childId || !vaccineId) {
            this.setData({ state: 'error', errorText: '页面参数不对，请从疫苗库重新进入' });
            return;
        }
        this.setData({ familyId, childId, vaccineId });
        await this.bootstrap();
    },

    onPullDownRefresh() {
        this.bootstrap().finally(() => wx.stopPullDownRefresh());
    },

    async bootstrap() {
        if (this.data.state !== 'ready') {
            this.setData({ state: 'loading', errorText: '' });
        }
        try {
            const detail = await api.vaccinationDetail(this.data.familyId, this.data.childId,
                this.data.vaccineId);
            const schemes = detail.schemes || [];
            // 默认方案由服务端标记（`isDefault`），前端不猜"第一个就是"
            let index = schemes.findIndex((item) => item.isDefault);
            if (index < 0) {
                index = 0;
            }
            const scheme = schemes[index] || null;
            if (!Array.isArray(detail.diseases)) {
                detail.diseases = [];
            }
            const tabs = buildTabs(detail);
            this.setData({
                state: 'ready',
                detail,
                schemes,
                schemeIndex: index,
                scheme,
                tabs,
                tab: tabs.some((item) => item.key === this.data.tab) ? this.data.tab : 'intro',
                ...this.startState(scheme, 0),
            });
        } catch (error) {
            this.setData({ state: 'error', errorText: error.message || '网络不太顺，请重试' });
        }
    },

    /** 知识区页签：只切当前页签，不重新请求 */
    onSwitchTab(event) {
        const key = event.currentTarget.dataset.key;
        if (!key || key === this.data.tab) {
            return;
        }
        this.setData({ tab: key });
    },

    /** 预防疾病行 → 疾病介绍页 */
    onOpenDisease(event) {
        const diseaseId = Number(event.currentTarget.dataset.id);
        if (!diseaseId) {
            return;
        }
        wx.navigateTo({
            url: `/pages/disease-detail/disease-detail?familyId=${this.data.familyId}`
                + `&childId=${this.data.childId}&diseaseId=${diseaseId}`,
        });
    },

    /** 换方案要连起始剂次一起重置：不同方案的剂次数不同，留着旧的 k 会指到不存在的剂次 */
    onSwitchScheme(event) {
        const index = Number(event.currentTarget.dataset.index);
        if (!Number.isFinite(index) || index === this.data.schemeIndex) {
            return;
        }
        const scheme = this.data.schemes[index] || null;
        this.setData({
            schemeIndex: index,
            scheme,
            ...this.startState(scheme, 0),
        });
    },

    startState(scheme, startIndex) {
        // 按剂量升序自己排一遍：起始剂次的选项顺序就是用户读的顺序，
        // 依赖服务端的返回顺序迟早出现"第3剂排在第1剂上面"
        const doses = ((scheme && scheme.doses) || []).slice().sort((a, b) => a.doseNo - b.doseNo);
        const total = doses.length ? doses[doses.length - 1].doseNo : 0;
        const starts = doses.map((dose) => ({
            value: dose.doseNo,
            label: dose.doseNo === total ? `仅第${dose.doseNo}剂` : `第${dose.doseNo}至${total}剂`,
        }));
        const clamped = Math.min(Math.max(startIndex, 0), Math.max(starts.length - 1, 0));
        const startDoseNo = starts.length ? starts[clamped].value : 1;
        const groupCount = (scheme && scheme.groupCount) || 0;
        return {
            starts,
            startIndex: clamped,
            startDoseNo,
            count: starts.length ? total - startDoseNo + 1 : 0,
            nextGroupIndex: groupCount + 1,
        };
    },

    onPickStart(event) {
        const index = Number(event.currentTarget.dataset.index);
        if (!Number.isFinite(index) || index === this.data.startIndex) {
            return;
        }
        // 只走一处计算：`count` 与 `startDoseNo` 必须由同一个函数一起给，
        // 分开写迟早出现"选了第 2 剂、按钮上还是 4 剂"
        this.setData(this.startState(this.data.scheme, index));
    },

    async onAdd() {
        const { familyId, childId, detail, scheme, startDoseNo, count, saving } = this.data;
        if (saving || !detail || !scheme) {
            return;
        }
        if (!count) {
            // 这个方案没有录入剂次：服务端会回 1052，但那种错出现在按钮上更像"点了没反应"
            wx.showToast({ title: '这个方案还没有录入剂次', icon: 'none' });
            return;
        }
        this.setData({ saving: true });
        try {
            const added = await api.addVaccinePlan(familyId, childId, {
                vaccineId: detail.vaccineId,
                schemeId: scheme.schemeId,
                startDoseNo,
                doseCount: count,
                confirm: false,
            });
            this.finish(added);
        } catch (error) {
            if (error && error.code === 5021) {
                const confirmed = await confirmDuplicate(error);
                if (confirmed) {
                    await this.addConfirmed();
                }
                return;
            }
            wx.showModal({ title: '没有添加成功', content: error.message || '请重试', showCancel: false });
        } finally {
            this.setData({ saving: false });
        }
    },

    async addConfirmed() {
        const { familyId, childId, detail, scheme, startDoseNo, count } = this.data;
        try {
            const added = await api.addVaccinePlan(familyId, childId, {
                vaccineId: detail.vaccineId,
                schemeId: scheme.schemeId,
                startDoseNo,
                doseCount: count,
                confirm: true,
            });
            this.finish(added);
        } catch (error) {
            wx.showModal({ title: '没有添加成功', content: error.message || '请重试', showCancel: false });
        }
    },

    /**
     * 加完回接种表。
     *
     * `delta: 2` 是因为路径是 接种表 → 疫苗库 → 详情；接种表 `onShow` 会自己重拉，
     * 所以不需要在这里传任何"新增了哪一组"的参数。
     */
    finish(added) {
        const created = (added && added.created) || [];
        const index = added && added.groupIndex ? added.groupIndex : this.data.nextGroupIndex;
        wx.showToast({
            title: `已加入 ${created.length} 剂 · 第${index}组`,
            icon: 'none',
        });
        const pages = getCurrentPages();
        if (pages.length >= 3) {
            wx.navigateBack({ delta: 2 });
            return;
        }
        wx.redirectTo({
            url: `/pages/vaccine/vaccine?familyId=${this.data.familyId}&childId=${this.data.childId}`,
        });
    },

    /** 已在计划中的组：点进「接种详情」按组看每一剂的时间与年龄 */
    onOpenGroup(event) {
        const groupKey = event.currentTarget.dataset.group;
        if (!groupKey) {
            return;
        }
        wx.navigateTo({
            url: `/pages/vaccine-plan/vaccine-plan?familyId=${this.data.familyId}`
                + `&childId=${this.data.childId}&groupKey=${encodeURIComponent(groupKey)}`,
        });
    },

    onPreviewDose(event) {
        const index = Number(event.currentTarget.dataset.index);
        const doses = (this.data.scheme && this.data.scheme.doses) || [];
        const dose = doses[index];
        if (!dose) {
            return;
        }
        wx.showModal({
            title: `第 ${dose.doseNo} 剂`,
            content: `推荐月龄：${dose.ageMonth} 月龄\n费用：${dose.isFree ? '免费' : '自费'}`
                + (dose.note ? `\n${dose.note}` : ''),
            showCancel: false,
            confirmText: '知道了',
        });
    },
});

/** 疫苗知识页签：补种原则只在 catchupText 有值时出现（自费品种不显示，用户已确认隐藏） */
function buildTabs(detail) {
    const tabs = [
        { key: 'intro', label: '疫苗简介' },
        { key: 'caution', label: '注意事项' },
    ];
    if (detail && detail.catchupText) {
        tabs.push({ key: 'catchup', label: '补种原则' });
    }
    return tabs;
}

/** 5021 的确认弹窗：把"已有几组、这次会新增什么"写清楚，否则用户点完不知道自己造出了什么 */
function confirmDuplicate(error) {
    const data = (error && error.data) || {};
    const duplicates = data.duplicates || [];
    const willCreate = data.willCreate || {};
    const lines = duplicates.slice(0, 3).map((group) =>
        `已有：第${group.groupIndex}组 · ${group.doseCount}剂 · 已接种 ${group.doneCount} 剂`);
    if (duplicates.length > 3) {
        lines.push(`等 ${duplicates.length} 组`);
    }
    const start = willCreate.startDoseNo || 1;
    const count = willCreate.doseCount || 1;
    const range = count > 1 ? `第${start}–${start + count - 1}剂` : `第${start}剂`;
    lines.push(`仍要添加的话，会新增 ${count} 剂（${range}），作为新的一组单独计算进度。`);

    return new Promise((resolve) => {
        wx.showModal({
            title: error.message || '这个疫苗已经在接种表里了',
            content: lines.join('\n'),
            confirmText: '仍要添加',
            cancelText: '取消',
            success: (result) => resolve(Boolean(result.confirm)),
            fail: () => resolve(false),
        });
    });
}
