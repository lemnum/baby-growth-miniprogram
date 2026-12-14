const api = require('../../utils/api');
const { ageText, initial } = require('../../utils/format');
const { focusStyle } = require('../../utils/image');

/**
 * 宝宝档案列表：进来先看有哪些孩子，点某一行才到那一屏详情。
 *
 * <p>拖动排序就放在这一页——列表才是"顺序"看得见的地方，把它塞进详情页里
 * 用户根本不知道自己拖的是哪几个。权限与编辑宝宝档案相同（child.edit），
 * 由服务端的 canEdit 给出；前端不自己猜"我是不是创建者"。
 */
Page({
    data: {
        familyId: null,
        state: 'loading',
        errorText: '',
        rows: [],
        canEdit: false,
        /**
         * 能不能加宝宝：**只有创建者**（服务端 `addChild` 直接校验 owner，不是开关）。
         * 所以这里不看 `child.edit`：家长即使被开了编辑档案，加宝宝也会 403——
         * 画一个点了必然被拒的按钮，比不画更糟。
         */
        canAdd: false,
        /** 拖动中：{ index }，仅用于样式高亮 */
        dragging: null,
        saving: false,
    },

    onLoad(query) {
        this.setData({ familyId: Number(query.familyId) });
        wx.setNavigationBarTitle({ title: '宝宝档案' });
        this.load();
    },

    onShow() {
        // 从详情页返回时名字/头像可能改过，重拉一次
        if (this.data.familyId && this.data.state === 'ready') {
            this.load();
        }
    },

    async load() {
        try {
            const data = await api.myFamilies();
            const family = (data.families || []).find((item) => item.familyId === this.data.familyId);
            if (!family) {
                this.setData({ state: 'error', errorText: '这个家庭已不存在，或你已不在其中' });
                return;
            }
            const rows = (family.children || []).map((child) => ({
                id: child.id,
                // 待删除期间名字后面直接跟一个括号提示，避免用户以为可以通过改名救回来
                name: child.name + (child.pendingDelete ? '（删除中）' : ''),
                initial: initial(child.name),
                ageText: ageText(child.birthday),
                avatar: child.avatarUrl ? api.mediaUrl(child.avatarUrl) : '',
                avatarStyle: focusStyle(child.avatarUrl ? api.mediaUrl(child.avatarUrl) : '',
                    child.avatarFocusX, child.avatarFocusY, child.avatarZoom),
                sortOrder: child.sortOrder,
                pendingDelete: !!child.pendingDelete,
                purgeAt: child.purgeAt || null,
            }));
            // 能不能改档决定能不能排序：两条操作共用 child.edit，服务端就算过一次。
            // 有宝宝待删除时整表都不能排——服务端会 3020，这里先把把手藏掉
            let canEdit = false;
            if (rows.length > 0 && !rows.some((row) => row.pendingDelete)) {
                try {
                    const detail = await api.childDetail(this.data.familyId, rows[0].id);
                    canEdit = !!detail.canEdit;
                } catch (err) {
                    // 读详情失败不该让整个列表空掉；排序按钮不亮即可
                    canEdit = false;
                }
            }
            // 创建者专属（不是开关）：冷静期里也写不了，一并按不可加处理
            const canAdd = Boolean(family.isOwner) && family.writable !== false;
            this.setData({ state: 'ready', rows, canEdit, canAdd });
        } catch (err) {
            if (err.isAuth) {
                wx.navigateTo({ url: '/pages/login/login' });
                return;
            }
            this.setData({ state: 'error', errorText: err.message || '加载失败' });
        }
    },

    /** 拖动把手上的 catchtap：挡住冒泡，免得点把手也跳进详情 */
    noop() {},

    onOpenChild(e) {
        const id = Number(e.currentTarget.dataset.id);
        wx.navigateTo({
            url: `/pages/child-edit/child-edit?familyId=${this.data.familyId}&childId=${id}`,
        });
    },

    onAddChild() {
        // 按钮只在 canAdd 时渲染；这里再挡一次是为了"列表刚好刷新成非创建者"的那一帧
        if (!this.data.canAdd) {
            return;
        }
        wx.navigateTo({ url: `/pages/child-edit/child-edit?familyId=${this.data.familyId}` });
    },

    /**
     * 拖动排序。按住左侧三横杠进入拖动，移动时按触点落在哪一行换位。
     *
     * <p>行位置在每次 touchmove 里现查，不缓存：列表可能因为一次改名而变高，
     * 缓存的行高会让第 3 行往后全部错位。
     */
    onDragStart(e) {
        if (!this.data.canEdit || this.data.saving) {
            return;
        }
        this.dragIndex = Number(e.currentTarget.dataset.index);
        this.setData({ dragging: this.dragIndex });
    },

    onDragMove(e) {
        if (this.dragIndex == null || !e.touches || !e.touches[0]) {
            return;
        }
        const y = e.touches[0].clientY;
        wx.createSelectorQuery().in(this).selectAll('.child-row').boundingClientRect((boxes) => {
            if (!boxes || boxes.length < 2) {
                return;
            }
            let target = this.dragIndex;
            for (let i = 0; i < boxes.length; i++) {
                const box = boxes[i];
                if (y >= box.top && y <= box.bottom) {
                    target = i;
                    break;
                }
            }
            if (target === this.dragIndex) {
                return;
            }
            const rows = this.data.rows.slice();
            const [moved] = rows.splice(this.dragIndex, 1);
            rows.splice(target, 0, moved);
            this.dragIndex = target;
            this.setData({ rows, dragging: target });
        }).exec();
    },

    async onDragEnd() {
        if (this.dragIndex == null) {
            return;
        }
        this.dragIndex = null;
        this.setData({ dragging: null, saving: true });
        const childIds = this.data.rows.map((row) => row.id);
        try {
            await api.reorderChildren(this.data.familyId, childIds);
            wx.showToast({ title: '顺序已保存', icon: 'success' });
            this.setData({
                rows: this.data.rows.map((row, index) => ({ ...row, sortOrder: index + 1 })),
            });
        } catch (err) {
            wx.showToast({ title: err.message || '保存失败', icon: 'none' });
            this.load();
        } finally {
            this.setData({ saving: false });
        }
    },
});
