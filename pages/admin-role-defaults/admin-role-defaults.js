/**
 * 新建家庭的默认角色权限（管理员）。
 *
 * 这一页改的是**模板**：新建家庭时被整份拷走的那张表。
 *
 * 三条：
 *   1. **只影响此后新建的家庭**。已建家庭是快照，读取时不回落模板——所以页面上必须
 *      把这句话写出来。不写，管理员会以为自己在给老家庭打补丁，改完发现"没生效"。
 *   2. **不提供"同步到所有家庭"**。一次手滑就改掉几千个家庭的既有配置，
 *      而这事没法撤销（没有旧值快照）。
 *   3. 与成员端那个矩阵页面结构一样，但**不是同一个页面**：权限判据不同（这里是
 *      `ROLE_ADMIN`，那里是家庭创建者），失败态不同，硬合成一个页面会让两边都变复杂。
 */
const api = require('../../utils/api');

/**
 * 权限点清单：**项目与顺序必须与 `FamilyService.SWITCHABLE_PERMS` 一致**，
 * 与成员端 `pages/role-permissions` 那份是同一份（两页各写一份只因为它们是两个页面）。
 * 少一项的后果不是报错，而是"这颗开关根本画不出来"，管理员会以为该项不存在。
 */
const PERMS = [
    { code: 'child.edit', title: '编辑宝宝档案', hint: '改姓名、生日、头像' },
    { code: 'growth.edit', title: '编辑生长记录', hint: '加、改、删身高体重头围' },
    { code: 'vaccine.edit', title: '编辑疫苗接种', hint: '添加疫苗、记录接种与撤销' },
    { code: 'diary.post', title: '发日记', hint: '发新的成长记录' },
    { code: 'diary.comment', title: '评论', hint: '给家人的日记留言' },
    { code: 'diary.like', title: '点赞', hint: '关掉后仍可取消已经点过的赞' },
    { code: 'diary.delete.own', title: '删自己的日记', hint: '进「最近删除」，可以恢复' },
    { code: 'comment.delete.own', title: '删自己的评论', hint: '' },
];

Page({
    data: {
        /** loading | forbidden | error | ready */
        state: 'loading',
        errorText: '',

        roles: [],
        activeRole: '',
        rows: [],
        dirty: false,
        saving: false,
    },

    changes: {},
    matrix: {},

    onShow() {
        this.load();
    },

    onPullDownRefresh() {
        this.load().finally(() => wx.stopPullDownRefresh());
    },

    async load() {
        this.setData({ state: this.data.roles.length ? this.data.state : 'loading', errorText: '' });
        try {
            const view = await api.adminRoleDefaults();
            const roles = view.roles || [];
            if (roles.length === 0) {
                this.setData({ state: 'error', errorText: '模板里没有角色，先检查数据库迁移' });
                return;
            }
            this.matrix = toMatrix(view.permissions);
            this.changes = {};
            const activeRole = roles.some((role) => role.roleCode === this.data.activeRole)
                ? this.data.activeRole
                : roles[0].roleCode;
            this.setData({ state: 'ready', roles, dirty: false });
            this.showRole(activeRole);
        } catch (err) {
            if (err.isAuth) {
                wx.navigateTo({ url: '/pages/login/login' });
                return;
            }
            if (err.httpStatus === 403 || err.code === 3007) {
                this.setData({ state: 'forbidden' });
                return;
            }
            this.setData({ state: 'error', errorText: err.message || '加载失败' });
        }
    },

    onSwitchRole(event) {
        const roleCode = event.currentTarget.dataset.role;
        if (!roleCode || roleCode === this.data.activeRole) {
            return;
        }
        this.showRole(roleCode);
    },

    showRole(roleCode) {
        const row = this.matrix[roleCode] || {};
        this.setData({
            activeRole: roleCode,
            rows: PERMS.map((perm) => ({
                permCode: perm.code,
                title: perm.title,
                hint: perm.hint,
                allow: Boolean(row[perm.code]),
            })),
        });
    },

    onToggle(event) {
        const permCode = event.currentTarget.dataset.perm;
        const allow = Boolean(event.detail.value);
        const roleCode = this.data.activeRole;
        this.matrix[roleCode] = Object.assign({}, this.matrix[roleCode], { [permCode]: allow });
        this.changes[`${roleCode}|${permCode}`] = { roleCode, permCode, allow };
        this.setData({
            rows: this.data.rows.map((row) => (
                row.permCode === permCode ? Object.assign({}, row, { allow }) : row
            )),
            dirty: true,
        });
    },

    async onSave() {
        const { dirty, saving } = this.data;
        if (!dirty || saving) {
            return;
        }
        const list = Object.keys(this.changes).map((key) => this.changes[key]);
        if (list.length === 0) {
            this.setData({ dirty: false });
            return;
        }
        this.setData({ saving: true });
        wx.showLoading({ title: '保存中', mask: true });
        try {
            const view = await api.writeAdminRoleDefaults(list);
            wx.hideLoading();
            this.matrix = toMatrix(view.permissions);
            this.changes = {};
            this.setData({ dirty: false, roles: view.roles && view.roles.length ? view.roles : this.data.roles });
            this.showRole(this.data.activeRole);
            wx.showToast({ title: '已保存', icon: 'success' });
        } catch (err) {
            wx.hideLoading();
            wx.showModal({ title: '没有保存', content: err.message || '请重试', showCancel: false });
        } finally {
            this.setData({ saving: false });
        }
    },

    onBack() {
        wx.navigateBack();
    },
});

function toMatrix(permissions) {
    const matrix = {};
    (permissions || []).forEach((cell) => {
        if (!matrix[cell.roleCode]) {
            matrix[cell.roleCode] = {};
        }
        matrix[cell.roleCode][cell.permCode] = cell.allow;
    });
    return matrix;
}
