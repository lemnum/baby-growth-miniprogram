/**
 * 接种详情：从接种表点某一行进来，按「同一组（groupKey）」看整组计划。
 *
 * 四条：
 *   1. **本组计划是主内容**：同一组每一剂按剂次列出时间（计划日 / 接种日）与当时年龄；
 *      它们可能分散在接种表的不同月龄段里，这里收拢到一处看。
 *   2. **必须带 includeSkipped=true 拉时间轴**：接种表默认隐藏不接种项，从那里带过来的
 *      列表缺少 skipped 行；按组展示时一剂都不能漏。
 *   3. **目录信息是补充**：有 vaccineId 才查 `/catalog/{vaccineId}`（简介 / 注意事项 /
 *      国家推荐剂次时间）；自定义疫苗没有目录信息，只列本组计划。品种下架（4011）不影响
 *      计划本身，按无目录处理、不整页报错。
 *   4. **国家推荐默认对齐本组实际用的方案**（schemeId），没有才退回服务端的 `isDefault`。
 */
const api = require('../../utils/api');
const format = require('../../utils/format');
const demo = require('../../utils/demo');

Page({
    data: {
        state: 'loading',
        errorText: '',

        familyId: null,
        childId: null,
        groupKey: '',

        title: '',
        groupTag: '',
        groupSummary: '',
        isFree: null,
        custom: false,

        /** 本组计划：同一 groupKey 的每一剂 */
        planDoses: [],

        /** 目录信息：自定义疫苗 / 下架品种为 null，只展示本组计划 */
        vaccine: null,
        schemes: [],
        schemeIndex: 0,
        scheme: null,

        /** 知识区页签：疫苗简介 / 注意事项 / 补种原则（无补种原则时不出现第三个页签） */
        tabs: [],
        tab: 'intro',

        demoMode: false,
    },

    async onLoad(query) {
        const familyId = Number(query.familyId);
        const childId = Number(query.childId);
        const groupKey = decodeQuery(query.groupKey);
        if (!familyId || !childId || !groupKey) {
            this.setData({ state: 'error', errorText: '页面参数不对，请从接种表重新进入' });
            return;
        }
        this.setData({ familyId, childId, groupKey, demoMode: demo.isOn() });
        await this.bootstrap();
    },

    onPullDownRefresh() {
        this.bootstrap().finally(() => wx.stopPullDownRefresh());
    },

    async bootstrap() {
        if (this.data.state !== 'ready') {
            this.setData({ state: 'loading', errorText: '' });
        }
        const { familyId, childId, groupKey } = this.data;
        try {
            // 含 skipped：按组看时不能漏掉"不接种"的那一剂
            const timeline = await api.vaccinationTimeline(familyId, childId, true);
            const birthday = timeline.birthday || '';
            const allItems = flattenItems(timeline.groups);
            const groupItems = allItems
                .filter((item) => item.groupKey === groupKey)
                .slice()
                .sort((a, b) => a.doseNo - b.doseNo);
            if (!groupItems.length) {
                this.setData({ state: 'error', errorText: '这组接种计划不存在或已被移除' });
                return;
            }

            const first = groupItems[0];
            const sameProductGroups = countProductGroups(allItems, first);
            const done = groupItems.filter((item) => item.status === 'done').length;
            const planDoses = groupItems.map((item) => decorateDose(item, birthday));

            // 目录信息只对目录疫苗查：自定义项 vaccineId 为 null，没有可查的东西
            let detail = null;
            if (first.vaccineId) {
                try {
                    detail = await api.vaccinationDetail(familyId, childId, first.vaccineId);
                } catch (error) {
                    // 品种下架（4011）不该把整页变成错误态：计划还在，只是没有简介
                    detail = null;
                }
            }

            const schemes = detail ? decorateSchemes(detail.schemes) : [];
            let schemeIndex = 0;
            if (schemes.length) {
                const byUsed = first.schemeId == null
                    ? -1
                    : schemes.findIndex((item) => item.schemeId === first.schemeId);
                const byDefault = schemes.findIndex((item) => item.isDefault);
                schemeIndex = byUsed >= 0 ? byUsed : (byDefault >= 0 ? byDefault : 0);
            }

            const vaccine = detail ? {
                preventDiseases: detail.preventDiseases || '',
                targetGroup: detail.targetGroup || '',
                routeText: detail.routeText || '',
                priceText: detail.priceText || '',
                introText: detail.introText || '',
                contraText: detail.contraText || '',
                disclaimer: detail.disclaimer || '',
                contraindicationText: detail.contraindicationText || '',
                cautionText: detail.cautionText || '',
                adverseReactionText: detail.adverseReactionText || '',
                catchupText: detail.catchupText || '',
                sourceNote: detail.sourceNote || '',
                diseases: detail.diseases || [],
            } : null;
            const tabs = buildTabs(vaccine);

            this.setData({
                state: 'ready',
                title: first.vaccineName || first.customName || '疫苗',
                groupTag: sameProductGroups > 1 ? `第${first.groupIndex}组` : '',
                groupSummary: `已接种 ${done}/${groupItems.length} 剂`,
                isFree: first.isFree === undefined ? null : first.isFree,
                custom: first.source === 'custom' || !first.vaccineId,
                planDoses,
                vaccine,
                tabs,
                tab: tabs.some((item) => item.key === this.data.tab) ? this.data.tab : 'intro',
                schemes,
                schemeIndex,
                scheme: schemes[schemeIndex] || null,
            });
        } catch (error) {
            this.setData({ state: 'error', errorText: error.message || '网络不太顺，请重试' });
        }
    },

    onSwitchScheme(event) {
        const index = Number(event.currentTarget.dataset.index);
        if (!Number.isFinite(index) || index === this.data.schemeIndex) {
            return;
        }
        this.setData({
            schemeIndex: index,
            scheme: this.data.schemes[index] || null,
        });
    },

    /**
     * 点备注行：单行截断 ↔ 全文展开。
     *
     * 只翻这一剂的 `expanded`：每剂展开互不影响，且展开后是普通文档流撑高，
     * 下面的元素随之整体下移，不需要手工算位置。下拉刷新重拉后回到收起态。
     */
    onToggleNote(event) {
        const index = Number(event.currentTarget.dataset.index);
        const dose = this.data.planDoses[index];
        if (!Number.isFinite(index) || !dose || !dose.note) {
            return;
        }
        this.setData({ [`planDoses[${index}].expanded`]: !dose.expanded });
    },

    onRetry() {
        this.bootstrap();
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
});

// ---------------------------------------------------------------------- 装配

function flattenItems(groups) {
    const items = [];
    (groups || []).forEach((stage) => {
        (stage.items || []).forEach((item) => items.push(item));
    });
    return items;
}

/** 同一品种（目录按 vaccineId、自定义按归一名称）一共有几组：>1 才显示"第 N 组" */
function countProductGroups(items, target) {
    const keys = new Set();
    items.forEach((item) => {
        if (productKey(item) === productKey(target)) {
            keys.add(item.groupKey);
        }
    });
    return keys.size;
}

function productKey(item) {
    if (item.vaccineId != null) {
        return `v${item.vaccineId}`;
    }
    return `c${String(item.customName || '').replace(/\s+/g, '').toLowerCase()}`;
}

/**
 * 本组的一剂。
 *
 * 年龄取"这一剂实际对应的日子"：已接种取接种日，否则取计划日；没有日子就写"—"，
 * 不拿今天凑一个年龄出来。
 */
function decorateDose(item, birthday) {
    const done = item.status === 'done';
    const skipped = item.status === 'skipped';
    const onDate = done ? item.vaccinatedOn : item.plannedOn;

    let dateText;
    let statusText;
    let statusClass;
    if (done) {
        dateText = item.vaccinatedOn ? `接种于 ${item.vaccinatedOn}` : '已完成';
        statusText = '已接种';
        statusClass = 'done';
    } else if (skipped) {
        dateText = item.plannedOn ? `原计划 ${item.plannedOn}` : '未设日期';
        statusText = '不接种';
        statusClass = 'skip';
    } else {
        dateText = item.plannedOn ? `计划 ${item.plannedOn}` : '未设日期';
        statusText = item.overdue ? `逾期 ${item.overdueDays} 天` : '未接种';
        statusClass = item.overdue ? 'overdue' : 'todo';
    }

    const ages = [ageTextOf(birthday, onDate)];
    if (done && item.place) {
        ages.push(`地点：${item.place}`);
    }
    if (skipped && item.skipReason) {
        ages.push(`原因：${item.skipReason}`);
    }

    return {
        id: item.id,
        doseNo: item.doseNo,
        doseLabel: item.doseLabel || `第${item.doseNo}剂`,
        groupTitle: item.groupTitle || '',
        dateText,
        ageText: ages.filter(Boolean).join(' · ') || '—',
        note: item.note || '',
        expanded: false,
        statusText,
        statusClass,
        isFree: item.isFree === undefined ? null : item.isFree,
    };
}

/** 疫苗知识页签：补种原则只在 catchupText 有值时出现（自费品种隐藏） */
function buildTabs(vaccine) {
    if (!vaccine) {
        return [];
    }
    const tabs = [
        { key: 'intro', label: '疫苗简介' },
        { key: 'caution', label: '注意事项' },
    ];
    if (vaccine.catchupText) {
        tabs.push({ key: 'catchup', label: '补种原则' });
    }
    return tabs;
}

/** 目录方案：把推荐月龄翻成家长读得懂的话，剂次按序号排稳 */
function decorateSchemes(schemes) {
    return (schemes || []).map((scheme) => ({
        schemeId: scheme.schemeId,
        name: scheme.name,
        descText: scheme.descText || '',
        isDefault: Boolean(scheme.isDefault),
        doses: (scheme.doses || [])
            .slice()
            .sort((a, b) => a.doseNo - b.doseNo)
            .map((dose) => ({
                doseNo: dose.doseNo,
                ageLabel: monthAgeLabel(dose.ageMonth),
                isFree: Boolean(dose.isFree),
                note: dose.note || '',
            })),
    }));
}

/** 推荐月龄（月数）→ '出生时' / '2 月龄' / '1 周岁' / '1 岁 6 个月' */
function monthAgeLabel(ageMonth) {
    if (ageMonth == null) {
        return '';
    }
    if (ageMonth === 0) {
        return '出生时';
    }
    if (ageMonth < 24) {
        return `${ageMonth} 月龄`;
    }
    if (ageMonth % 12 === 0) {
        return `${ageMonth / 12} 周岁`;
    }
    return `${Math.floor(ageMonth / 12)} 岁 ${ageMonth % 12} 个月`;
}

/** 'YYYY-MM-DD' + 生日 → 当时年龄文案（与全站同一套 ageAt 口径） */
function ageTextOf(birthday, dateStr) {
    if (!birthday || !dateStr) {
        return '';
    }
    const parts = String(dateStr).split('-').map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) {
        return '';
    }
    if (dateStr === birthday) {
        return '出生当天';
    }
    return format.ageAt(birthday, new Date(parts[0], parts[1] - 1, parts[2]).getTime());
}

function decodeQuery(value) {
    if (!value) {
        return '';
    }
    try {
        return decodeURIComponent(value);
    } catch (error) {
        return String(value);
    }
}
