/**
 * 家庭开关（仅创建者）。
 *
 * 5 项固定权限，每项两个开关：家长能不能做、小孩能不能做。
 *
 * 三条：
 *   1. **保存时只提交改过的项**。接口是"整包语义但只改传了的"，所以部分提交是安全的，
 *      而把 5 项全传回去会把并发下别人（其实是自己的另一台设备）刚改的值覆盖掉。
 *   2. `permCode` 的中文文案在前端。后端只回 `child.edit` 这种码，**不要在服务端拼中文**——
 *      文案会变，而码是契约。
 *   3. 创建者自己不参与这 5 项（owner 恒有全部权限）。页面顶部要说清，否则用户会问
 *      "我把『发布日记』关了，为什么我还能发"。
 */
const api = require('../../utils/api');

const LABELS = {
    'child.edit': { title: '编辑宝宝档案', hint: '修改宝宝姓名、生日、头像' },
    'diary.post': { title: '发布日记', hint: '发新的成长记录' },
    'diary.comment': { title: '评论', hint: '给家人的日记留言' },
    'diary.delete.own': { title: '删除自己的日记', hint: '删除后进「最近删除」，可以恢复' },
    'comment.delete.own': { title: '删除自己的评论', hint: '' },
};

/** 保持与后端一致：固定 5 项、固定顺序（后端按这个顺序返回，这里只是兜底 label） */
const ORDER = ['child.edit', 'diary.post', 'diary.comment', 'diary.delete.own', 'comment.delete.own'];

Page({
    data: {
        state: 'loading',
        errorText: '',
        familyId: null,
        rows: [],
        dirty: false,
        saving: false,
    },

    /** 变更记录放实例上：`{permCode: {allowParent, allowKid}}`，只装改过的 */
    changes: {},

    onLoad(query) {
        const familyId = Number(query.familyId);
        if (!familyId) {
            this.setData({ state: 'error', errorText: '页面参数不对，请返回重进' });
            return;
        }
        this.setData({ familyId });
        this.load();
    },

    async load() {
        try {
            const list = await api.switches(this.data.familyId);
            this.changes = {};
            this.setData({
                state: 'ready',
                dirty: false,
                rows: (list || []).map((item) => ({
                    permCode: item.permCode,
                    title: (LABELS[item.permCode] || {}).title || item.permCode,
                    hint: (LABELS[item.permCode] || {}).hint || '',
                    allowParent: item.allowParent,
                    allowKid: item.allowKid,
                })),
            });
        } catch (error) {
            this.setData({ state: 'error', errorText: readableError(error) });
        }
    },

    onToggle(event) {
        const { permCode, audience } = event.currentTarget.dataset;
        const value = event.detail.value;
        const rows = this.data.rows.map((row) => {
            if (row.permCode !== permCode) {
                return row;
            }
            return audience === 'parent'
                ? { ...row, allowParent: value }
                : { ...row, allowKid: value };
        });
        const target = rows.find((row) => row.permCode === permCode);
        this.changes[permCode] = { permCode, allowParent: target.allowParent, allowKid: target.allowKid };
        this.setData({ rows, dirty: true });
    },

    async onSave() {
        if (!this.data.dirty || this.data.saving) {
            return;
        }
        // 只提交改过的项：整包回传会覆盖并发修改
        const list = ORDER.map((code) => this.changes[code]).filter(Boolean);
        if (list.length === 0) {
            this.setData({ dirty: false });
            return;
        }

        this.setData({ saving: true });
        wx.showLoading({ title: '保存中', mask: true });
        try {
            const updated = await api.updateSwitches(this.data.familyId, list);
            wx.hideLoading();
            this.changes = {};
            this.setData({
                dirty: false,
                rows: (updated || []).map((item) => ({
                    permCode: item.permCode,
                    title: (LABELS[item.permCode] || {}).title || item.permCode,
                    hint: (LABELS[item.permCode] || {}).hint || '',
                    allowParent: item.allowParent,
                    allowKid: item.allowKid,
                })),
            });
            wx.showToast({ title: '已保存', icon: 'success' });
        } catch (error) {
            wx.hideLoading();
            wx.showToast({ title: readableError(error), icon: 'none' });
        } finally {
            this.setData({ saving: false });
        }
    },
});

function readableError(error) {
    const code = error && error.code;
    if (code === 3007) {
        return '只有创建者可以修改开关';
    }
    if (code === 3012) {
        return '该家庭已申请删除，仅可查看';
    }
    if (code === 1020) {
        return (error && error.message) || '不支持修改该权限项';
    }
    return (error && error.message) || '网络不太顺，请重试';
}
