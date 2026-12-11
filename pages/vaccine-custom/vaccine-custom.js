/**
 * 自定义疫苗：目录里没有的品种，靠「名称 + 第几剂」自描述。
 *
 * 四条：
 *   1. **一次只加一剂**。建"一次加几剂"这个字段很容易，但服务端的自定义添加不接
 *      `doseCount`（设计稿 §7 偏差 2）：连着打两针就连着加两次，比一个"批量"按钮更不容易错。
 *   2. **名称照接种证填**。这是日后唯一能核对上的凭据，提示必须固定写在表单里。
 *   3. `plannedOn` 选填：不填就是"还没定日子"，那一剂不进「下次接种」也不进逾期统计——
 *      比编一个日期诚实。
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
        doseNo: '',
        doseTotal: '',
        plannedOn: '',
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

    onDoseNo(event) {
        this.setData({ doseNo: event.detail.value, errorText: '' });
    },

    onDoseTotal(event) {
        this.setData({ doseTotal: event.detail.value, errorText: '' });
    },

    onPlannedOn(event) {
        this.setData({ plannedOn: event.detail.value });
    },

    onClearPlannedOn() {
        this.setData({ plannedOn: '' });
    },

    async onSubmit() {
        if (this.data.saving) {
            return;
        }
        const name = (this.data.name || '').trim();
        const doseNo = Number(this.data.doseNo);
        const doseTotalRaw = (this.data.doseTotal || '').trim();
        const doseTotal = doseTotalRaw ? Number(doseTotalRaw) : null;

        // 只拦"不需要问服务端就能判断"的三条：范围、必填、总剂次不小于当前剂次。
        // 敏感词之类的判断一律交给服务端，前端再抄一份就是养两套会漂移的规则。
        if (!name) {
            this.setData({ errorText: '请填写疫苗名称' });
            return;
        }
        if (name.length > NAME_MAX) {
            this.setData({ errorText: `名称最多 ${NAME_MAX} 个字` });
            return;
        }
        if (!Number.isFinite(doseNo) || doseNo < 1 || doseNo > DOSE_MAX) {
            this.setData({ errorText: `第几剂需在 1–${DOSE_MAX} 之间` });
            return;
        }
        if (doseTotal != null && (!Number.isFinite(doseTotal) || doseTotal < doseNo || doseTotal > DOSE_MAX)) {
            this.setData({ errorText: '总剂次不能小于第几剂' });
            return;
        }

        this.setData({ saving: true, errorText: '' });
        try {
            const added = await this.post(false, name, doseNo, doseTotal);
            this.finish(added);
        } catch (error) {
            if (error && error.code === 5021) {
                const confirmed = await confirmDuplicate(error);
                if (confirmed) {
                    try {
                        const added = await this.post(true, name, doseNo, doseTotal);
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

    post(confirm, name, doseNo, doseTotal) {
        return api.addCustomVaccine(this.data.familyId, this.data.childId, {
            name,
            doseNo,
            doseTotal,
            plannedOn: this.data.plannedOn || null,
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

/**
 * 同名重复确认。服务端 message 已经写清"已在表里了"，这里只补一句"确认后会单独成一组"，
 * 不重复列已有组——自定义项的名字是用户自己起的，列出来反而更长。
 */
function confirmDuplicate(error) {
    return new Promise((resolve) => {
        wx.showModal({
            title: '这个名字已经在表里了',
            content: `${error.message || ''}\n确认后会新增一剂，作为新的一组单独计算进度。`,
            confirmText: '仍要添加',
            cancelText: '取消',
            success: (result) => resolve(Boolean(result.confirm)),
            fail: () => resolve(false),
        });
    });
}
