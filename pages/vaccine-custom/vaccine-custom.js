/**
 * 自定义疫苗：目录里没有的品种，靠「名称 + 共几剂 + 每剂计划日」自描述。
 *
 * 四条：
 *   1. **一次提交一整组**。同一疫苗的多剂共用同一个 `groupKey`，详情页才能按组列出「每一剂的
 *      时间与对应年纪」；只加一剂时共几剂填 1 即可。服务端按 `doses[]` 一次写完，不再由前端
 *      循环逐剂提交（中途失败会留下一半，而家长看不出加到第几剂）。
 *   2. **名称照接种证填**。这是日后唯一能核对上的凭据，提示必须固定写在表单里。
 *   3. 每一剂的 `plannedOn` 都选填：不填就是"还没定日子"，那一剂不进「下次接种」也不进逾期
 *      统计——比编一个日期诚实。
 *   4. 同名重复**不拦，只提醒**（`409/5021`）：两针不同牌子是真实发生的，确认后照加。
 */
const api = require('../../utils/api');

/** 与服务端同一套上限：名称 1–20 字、剂次 1–20。超了服务端回 1055，这里先拦是为了不白跑一趟 */
const NAME_MAX = 20;
const DOSE_MAX = 20;

Page({
    data: {
        familyId: null,
        childId: null,

        name: '',
        /** 共几剂（输入框原值，提交时再校验） */
        doseTotal: '1',
        /** 每一剂的计划日：`[{doseNo, plannedOn}]`，与"共几剂"联动增删 */
        doses: [{ doseNo: 1, plannedOn: '' }],

        saving: false,
        errorText: '',
    },

    onLoad(query) {
        const familyId = Number(query.familyId);
        const childId = Number(query.childId);
        if (!familyId || !childId) {
            this.setData({ errorText: '页面参数不对，请从疫苗库重新进入' });
            return;
        }
        this.setData({ familyId, childId });
    },

    onName(event) {
        this.setData({ name: event.detail.value, errorText: '' });
    },

    /** 改「共几剂」：按新的数量增减日期行，已经填过的日期保留 */
    onDoseTotal(event) {
        const raw = event.detail.value;
        const count = parseDoseCount(raw);
        this.setData({
            doseTotal: raw,
            doses: resizeDoses(this.data.doses, count),
            errorText: '',
        });
    },

    onDoseDate(event) {
        const index = Number(event.currentTarget.dataset.index);
        if (!Number.isFinite(index) || index < 0 || index >= this.data.doses.length) {
            return;
        }
        this.setData({ [`doses[${index}].plannedOn`]: event.detail.value, errorText: '' });
    },

    onClearDoseDate(event) {
        const index = Number(event.currentTarget.dataset.index);
        if (!Number.isFinite(index) || index < 0 || index >= this.data.doses.length) {
            return;
        }
        this.setData({ [`doses[${index}].plannedOn`]: '' });
    },

    async onSubmit() {
        if (this.data.saving) {
            return;
        }
        const name = (this.data.name || '').trim();
        const doseTotal = Number(this.data.doseTotal);

        // 只拦"不需要问服务端就能判断"的三条：名称、剂数范围、每剂日期已在选择器里受限。
        // 敏感词之类的判断一律交给服务端，前端再抄一份就是养两套会漂移的规则。
        if (!name) {
            this.setData({ errorText: '请填写疫苗名称' });
            return;
        }
        if (name.length > NAME_MAX) {
            this.setData({ errorText: `名称最多 ${NAME_MAX} 个字` });
            return;
        }
        if (!Number.isInteger(doseTotal) || doseTotal < 1 || doseTotal > DOSE_MAX) {
            this.setData({ errorText: `共几剂需在 1–${DOSE_MAX} 之间` });
            return;
        }

        // 以"共几剂"为准重建一次剂次清单：输入框里没回车、日期行还没同步时也不漏剂
        const doses = resizeDoses(this.data.doses, doseTotal).map((dose) => ({
            doseNo: dose.doseNo,
            plannedOn: dose.plannedOn || null,
        }));

        this.setData({ saving: true, errorText: '' });
        try {
            const added = await this.post(false, name, doses);
            this.finish(added);
        } catch (error) {
            if (error && error.code === 5021) {
                const confirmed = await confirmDuplicate(error);
                if (confirmed) {
                    try {
                        const added = await this.post(true, name, doses);
                        this.finish(added);
                    } catch (inner) {
                        wx.showModal({ title: '没有添加成功', content: inner.message || '请重试', showCancel: false });
                    }
                }
                return;
            }
            // 1055 之类是"内容不合格"：就地显示在表单里，比 toast 更容易对着改
            this.setData({ errorText: error.message || '没有添加成功，请重试' });
        } finally {
            this.setData({ saving: false });
        }
    },

    post(confirm, name, doses) {
        return api.addCustomVaccine(this.data.familyId, this.data.childId, {
            name,
            doses,
            confirm,
        });
    },

    /** 加完回接种表：路径是 接种表 → 疫苗库 → 自定义，接种表 onShow 会自己重拉 */
    finish(added) {
        const created = (added && added.created) || [];
        wx.showToast({
            title: created.length ? `已加入 ${created.length} 剂` : '已加入接种表',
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
});

/** 输入框里的「共几剂」→ 1..20 的整数；空/非法/超上限返回 0（不渲染日期行） */
function parseDoseCount(raw) {
    const text = String(raw == null ? '' : raw).trim();
    if (!text || !/^\d+$/.test(text)) {
        return 0;
    }
    const count = Number(text);
    return count >= 1 && count <= DOSE_MAX ? count : 0;
}

/** 按新的剂数增减日期行：已有的日期原样保留，新加的行计划日为空 */
function resizeDoses(current, count) {
    const source = current || [];
    const list = [];
    for (let i = 0; i < count; i += 1) {
        const existing = source[i];
        list.push({
            doseNo: i + 1,
            plannedOn: existing ? existing.plannedOn || '' : '',
        });
    }
    return list;
}

/**
 * 同名重复确认。服务端 message 已经写清"已在表里了"，这里补一句"确认后会单独成一组"，
 * 并写明这次会新增几剂——不重复列已有组，自定义项的名字是用户自己起的，列出来反而更长。
 */
function confirmDuplicate(error) {
    const data = (error && error.data) || {};
    const willCreate = data.willCreate || {};
    const count = willCreate.doseCount || 1;
    const range = count > 1 ? `第1–${count}剂` : '第1剂';
    return new Promise((resolve) => {
        wx.showModal({
            title: '这个名字已经在表里了',
            content: `${error.message || ''}\n确认后会新增 ${count} 剂（${range}），作为新的一组单独计算进度。`,
            confirmText: '仍要添加',
            cancelText: '取消',
            success: (result) => resolve(Boolean(result.confirm)),
            fail: () => resolve(false),
        });
    });
}
