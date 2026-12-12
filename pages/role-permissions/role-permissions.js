/**
 * 角色 × 权限矩阵（仅创建者）。
 *
 * 形态是「角色 Tab + 每个权限点一行开关」，不是原来的一行两个开关：手机宽度塞不下三列，
 * 硬塞的结果是每个 switch 只有 40rpx 宽，点起来像在开锁。
 *
 * 四条：
 *   1. **只提交改过的格子**。接口语义是"只改传了的"，整包回传会把并发下别处
 *      （其实是自己的另一台设备）刚改的值覆盖掉。
 *   2. **角色来自服务端**：`roles` 的顺序、数量、名字都由 `family_role` 决定，
 *      前端不写死"家长/亲友/小孩"。写死了以后加角色就得改前端。
 *   3. **创建者不在表里**。他恒有全部权限，所以「家长」这一档里若还有"其余家长"，
 *      页面上必须说清——否则创建者关掉「家长·发日记」发现还能发，会当成 bug。
 *   4. 权限点的中文文案在前端：后端只回 `diary.post` 这种码，码是契约、文案会变。
 *      但**这张表的项目必须与 `FamilyService.SWITCHABLE_PERMS` 一一对齐**——少一项，
 *      创建者就永远关不掉它（页面里根本没有那颗开关），而服务端照旧按那格判权限。
 *      新增权限点要同步四处：迁移（`sys_permission` + 模板 + 存量家庭）、`SWITCHABLE_PERMS`、
 *      `FamilyCapabilities` / 页面能力位、这里的 PERMS（以及 `admin-role-defaults` 的同名清单）。
 */
const api = require('../../utils/api');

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
        /** loading | error | ready */
        state: 'loading',
        errorText: '',

        familyId: null,
        /** [{roleCode, roleName, sortOrder}]，直接来自服务端 */
        roles: [],
        activeRole: '',
        /** 当前 Tab 的所有行：[{permCode, title, hint, allow}] */
        rows: [],
        /** 家长 Tab 顶部那一行说明，其他 Tab 为空 */
        tabHint: '',

        dirty: false,
        saving: false,
    },

    /** 改过的格子：`{'role|perm': {roleCode, permCode, allow}}`，只装改过的 */
    changes: {},
    /** 全量矩阵：`{roleCode: {permCode: allow}}`，切 Tab 时据此重算 rows */
    matrix: {},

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
            const view = await api.rolePermissions(this.data.familyId);
            const roles = view.roles || [];
            if (roles.length === 0) {
                // 一个角色都没有说明家里数据坏了（模板拷贝失败），比"权限全关"更该说出来
                this.setData({ state: 'error', errorText: '这个家庭还没有角色配置，请联系管理员' });
                return;
            }
            this.matrix = toMatrix(view.permissions);
            this.changes = {};

            const activeRole = roles.some((role) => role.roleCode === this.data.activeRole)
                ? this.data.activeRole
                : roles[0].roleCode;

            this.setData({
                state: 'ready',
                roles,
                dirty: false,
            });
            this.showRole(activeRole);
        } catch (error) {
            this.setData({ state: 'error', errorText: readableError(error) });
        }
    },

    onSwitchRole(event) {
        const roleCode = event.currentTarget.dataset.role;
        if (!roleCode || roleCode === this.data.activeRole) {
            return;
        }
        this.showRole(roleCode);
    },

    /** 切 Tab 只换渲染，不重拉：改动都在 `changes` 里等着一起提交 */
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
            // 创建者自己的角色档位是 parent（身份在 owner_member_id 上），所以只有这一档
            // 需要澄清"你不受这里约束"。小孩/亲友这两档不存在这个歧义。
            tabHint: roleCode === 'parent'
                ? '这一页约束的是其他家长。你是创建者，始终拥有全部权限'
                : '',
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
        const { dirty, saving, familyId } = this.data;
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
            const view = await api.updateRolePermissions(familyId, list);
            wx.hideLoading();
            // 服务端回的是全集：以它为准，别把本地那份 merge 回去
            // （并发下别处可能刚改了别的格子，本地那份已经旧了）
            this.matrix = toMatrix(view.permissions);
            this.changes = {};
            this.setData({
                dirty: false,
                roles: view.roles && view.roles.length ? view.roles : this.data.roles,
            });
            this.showRole(this.data.activeRole);
            wx.showToast({ title: '已保存', icon: 'success' });
        } catch (error) {
            wx.hideLoading();
            wx.showToast({ title: readableError(error), icon: 'none' });
        } finally {
            this.setData({ saving: false });
        }
    },
});

/** `[{roleCode, permCode, allow}]` → `{roleCode: {permCode: allow}}` */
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

function readableError(error) {
    const code = error && error.code;
    if (code === 3007) {
        return '只有创建者可以修改权限';
    }
    if (code === 3012) {
        return '该家庭已申请删除，仅可查看';
    }
    if (code === 1020) {
        return (error && error.message) || '这一项不支持修改';
    }
    return (error && error.message) || '网络不太顺，请重试';
}
