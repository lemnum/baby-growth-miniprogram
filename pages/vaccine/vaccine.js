/**
 * 接种表：概览卡 + 按月龄分段的卡片 +「显示全部不接种」开关。
 *
 * 六条定得比较硬的：
 *   0. **默认点卡片 → 进「接种详情」**（按同一组看整组计划 + 疫苗简介 + 注意事项 +
 *      国家推荐剂次时间）。操作单收进卡片右侧的「⋯」按钮（`catchtap`，不触发跳转）——
 *      点卡片是"看看这针是什么"，不是"要改什么"。
 *   1. **"能不能点"只看服务端给的 `can*`**（`canRecord` / `canUndo` / `canSkip` / `canRemove` /
 *      `canRemoveGroup` / `canShift`）。前端不自己扫同组行判断"前面还有没有没打的"——
 *      两处判断必然漂移，漂移之后"这针为什么点不了"就没有唯一答案了。
 *   2. **置灰但可点**。前序没处理时按钮是灰的，点了弹「先记录第 N 剂」并**直接开那一剂**，
 *      不是 toast：toast 三秒就没了，而"该补哪一针"是一次跳转。
 *   3. **`summary` 的计数按全量算**，开关只影响有没有行。打开「显示全部」时"已接种 3/27"
 *      绝不能跳成"3/25"——那会被当成数据被改了。
 *   4. **`skipped` 默认隐藏**，但开关状态按宝宝持久化：一个把剩下几针都标了"不接种"的家长，
 *      每次进来都要再点一次"显示全部"才是折磨。
 *   5. **改计划日只影响同组后续**。弹层里列的"后续 N 剂"也只数同 `groupKey` 的 `pending` 行，
 *      同一品种的第 2 组不在其中——它是另一次独立接种，跟着挪就是错的。
 */
const api = require('../../utils/api');
const demo = require('../../utils/demo');
const notify = require('../../utils/notification');

const STATUS_PENDING = 'pending';
const STATUS_DONE = 'done';
const STATUS_SKIPPED = 'skipped';

/** 「到推荐日前后 14 天内算可接种」——与后端 `OVERDUE_GRACE_DAYS` 同一个数，只用于按钮文案 */
const DUE_WINDOW_DAYS = 14;

Page({
    data: {
        /** loading | error | ready */
        state: 'loading',
        errorText: '',

        familyId: null,
        childId: null,
        childName: '',
        birthday: '',

        /** 服务端算好的权限：false 时所有可写操作都不渲染 */
        canEdit: false,

        /** 服务端给的今天（逾期判断两边必须同一天，不拿本机时钟） */
        today: '',

        includeSkipped: false,
        /** 有被隐藏的不接种项、或已经全显示时，才渲染那一行开关 */
        showToggle: false,

        summary: null,
        progress: 0,
        /** 下次接种那一行的 id：点概览卡右侧要滚到它，`summary.next.itemId` 是唯一来源 */
        nextItemId: null,
        nextTitle: '',
        nextDateText: '',
        /** 没有「下次接种」时的兜底文案：全部打完是"已完成"，还有没定日子的剂次是"未安排" */
        nextFallback: '',
        overdueText: '',

        /** 右下角回到顶部：滚过一屏才出现，首屏不挡卡片 */
        showTopButton: false,

        groups: [],

        /** 操作单 */
        sheet: { visible: false, item: null, actions: [] },

        /** 记录已接种弹层 */
        recordForm: { visible: false, item: null, date: '', place: '', note: '', saving: false },

        /** 改计划日期弹层 */
        shiftForm: {
            visible: false,
            item: null,
            date: '',
            minDate: '',
            maxDate: '',
            diffText: '',
            changed: false,
            follow: true,
            followers: [],
            errorText: '',
            saving: false,
        },

        /** 标记不接种弹层 */
        skipForm: { visible: false, item: null, reason: '', saving: false },

        /** 顺序引导弹窗（U9 / U13） */
        guide: { visible: false, gap: null, text: '' },

        /** 示例模式提示 */
        demoMode: false,
    },

    async onLoad(query) {
        const familyId = Number(query.familyId);
        const childId = Number(query.childId);
        if (!familyId || !childId) {
            this.setData({ state: 'error', errorText: '页面参数不对，请从首页重新进入' });
            return;
        }
        const saved = wx.getStorageSync(showAllKey(childId));
        /**
         * 首页那条「下次接种」提醒带进来的 `focusId`：数据到位后滚到那一行。
         *
         * 只有那条提醒带（标题栏的「疫苗接种」入口不带——那是"去翻表"，
         * 一进来就自己往下滚只会让人莫名其妙）。
         * 只放实例上不放进 data：它是一次性意图，模板不需要它，
         * 放进 data 还会在 onShow 的重拉里被当成"还没处理过"重复跳。
         */
        this.focusItemId = Number(query.focusId) || null;
        this.setData({
            familyId,
            childId,
            includeSkipped: saved === true,
            demoMode: demo.isOn(),
        });
        await this.bootstrap();
    },

    /** 从疫苗库 / 详情页回来时静默重拉：添加成功的那一刻，这一屏必须已经有新组 */
    onShow() {
        if (this.data.state === 'ready') {
            this.reload();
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
            const families = await api.myFamilies();
            const family = (families.families || []).find((item) => item.familyId === this.data.familyId);
            const child = family && (family.children || []).find((item) => item.id === this.data.childId);
            if (!family || !child) {
                this.setData({ state: 'error', errorText: '这个宝宝已经不在当前家庭里了' });
                return;
            }
            this.setData({
                childName: child.name || '宝宝',
                birthday: child.birthday || '',
                // 待删除的宝宝只读：接种史跟着档案走，档案要删了就别再往里写
                canEdit: Boolean(family.capabilities && family.capabilities.canEditVaccine)
                    && family.writable !== false
                    && !child.pendingDelete,
                state: 'ready',
            });
            await this.reload();
        } catch (error) {
            this.setData({ state: 'error', errorText: error.message || '网络不太顺，请重试' });
        }
    },

    async reload() {
        const { familyId, childId, includeSkipped } = this.data;
        try {
            const timeline = await api.vaccinationTimeline(familyId, childId, includeSkipped);
            this.applyTimeline(timeline);
        } catch (error) {
            // 已经有内容时不把整页打成错误态：上面那屏还是好的，弹一条就够
            if (this.data.state === 'ready' && this.data.summary) {
                wx.showToast({ title: error.message || '刷新失败', icon: 'none' });
                return;
            }
            this.setData({ state: 'error', errorText: error.message || '网络不太顺，请重试' });
        }
    },

    applyTimeline(timeline) {
        const summary = timeline.summary || null;
        const today = timeline.today || '';
        const groups = decorateGroups(timeline.groups || [], today, this.data.canEdit);
        const progress = summary && summary.total
            ? Math.round((summary.done / summary.total) * 100)
            : 0;
        const next = summary && summary.next;
        const focus = this.focusItemId;
        this.focusItemId = null;
        this.setData({
            state: 'ready',
            today,
            summary,
            groups,
            progress,
            nextItemId: next ? next.itemId : null,
            // 判据只看"有没有不接种项"：`skipped > 0` 同时覆盖两种情况——隐藏着（要提示数量）
            // 和已展开（要能收回去）。`hiddenSkipped` 只在隐藏时非 0，用它当判据会在展开后
            // 让开关消失，用户就再也收不回去了
            showToggle: Boolean(summary && summary.skipped > 0),
            nextTitle: next ? `${next.title} ${next.doseLabel}` : '',
            nextDateText: next ? `${next.plannedOn} · ${daysText(next.daysUntil)}` : '',
            // 没有 next 有两种原因，必须分开说：全部打完 vs 还有几剂没定日子（自定义疫苗可以不填日期）
            nextFallback: summary
                ? (summary.pending === 0 ? '已全部完成' : `还有 ${summary.pending} 剂未安排`)
                : '',
            overdueText: summary && summary.overdue > 0 ? `逾期 ${summary.overdue} 剂` : '',
        }, () => {
            // 等这一帧画完再量位置：setData 回调时节点已经插入，位置才是最终的
            if (focus) {
                wx.nextTick(() => this.scrollToItem(focus));
            }
        });
    },

    // ------------------------------------------------------------------ 定位与回到顶部

    /** 点概览卡右侧「下次接种」：顺手补充订阅次数，再滚到那一剂 */
    onJumpNext() {
        // 用户点击同步栈里拉起订阅授权；失败静默，不影响滚动定位
        notify.accrueFromAction();
        const itemId = this.data.nextItemId;
        if (!itemId) {
            // 没有下一针（已全部完成 / 都没定日子）：点了不该毫无反应，但也没有可滚的目标
            wx.showToast({ title: this.data.nextFallback || '暂时没有安排好的接种', icon: 'none' });
            return;
        }
        this.scrollToItem(itemId);
    },

    /**
     * 滚到某一剂所在的行。
     *
     * `selector` 会把目标对齐屏幕最上沿，而概览卡下面紧跟着"出生 / 1月龄"这类分段头，
     * 贴边会把上一段的分段标签切掉半行，看起来像滚歪了。所以留一点上边距。
     *
     * 目标不存在（比如那行被"不接种"过滤掉了）不能静默：用户点的是"下次接种"，
     * 没反应会被当成按钮坏了。
     */
    scrollToItem(itemId) {
        if (!itemId) {
            return;
        }
        const query = wx.createSelectorQuery().in(this);
        query.select(`#v-${itemId}`).boundingClientRect();
        query.selectViewport().scrollOffset();
        query.exec((res) => {
            const rect = res && res[0];
            const viewport = res && res[1];
            if (!rect || !viewport) {
                wx.showToast({ title: '这一项不在当前列表里，试试打开「显示全部」', icon: 'none' });
                return;
            }
            const SCROLL_MARGIN = 24;
            wx.pageScrollTo({
                scrollTop: Math.max(0, viewport.scrollTop + rect.top - SCROLL_MARGIN),
                duration: 280,
            });
        });
    },

    /**
     * 回到顶部的箭头只在滚过一屏后出现。
     *
     * 滚动事件每帧都来，直接 `setData({showTopButton: y > 400})` 一次滑动会发几十次，
     * 而它只有两个状态——只在状态翻转时 setData。
     */
    onPageScroll(event) {
        const show = event.scrollTop > 400;
        if (show !== this.data.showTopButton) {
            this.setData({ showTopButton: show });
        }
    },

    onToTop() {
        wx.pageScrollTo({ scrollTop: 0, duration: 260 });
    },

    // ------------------------------------------------------------------ 隐藏开关

    onToggleSkipped() {
        const includeSkipped = !this.data.includeSkipped;
        wx.setStorageSync(showAllKey(this.data.childId), includeSkipped);
        this.setData({ includeSkipped });
        this.reload();
    },

    // ------------------------------------------------------------------ 卡片与操作单

    /** 默认点卡片：进「接种详情」（同一组 groupKey） */
    onOpenPlan(event) {
        const groupKey = event.currentTarget.dataset.group;
        if (!groupKey) {
            return;
        }
        wx.navigateTo({
            url: `/pages/vaccine-plan/vaccine-plan?familyId=${this.data.familyId}`
                + `&childId=${this.data.childId}&groupKey=${encodeURIComponent(groupKey)}`,
        });
    },

    /** 卡片右侧「⋯」：打开操作单（catchtap，不会触发进详情） */
    onOpenActions(event) {
        const itemId = Number(event.currentTarget.dataset.id);
        const item = findItem(this.data.groups, itemId);
        if (!item) {
            return;
        }
        // 前序没处理：不弹操作单，直接给"去补哪一针"的引导（U9）
        if (item.status === STATUS_PENDING && !item.canRecord && this.data.canEdit) {
            this.openGuide(item);
            return;
        }
        const actions = actionsOf(item, this.data.canEdit);
        if (!actions.length) {
            wx.showToast({ title: noActionText(item, this.data.canEdit), icon: 'none' });
            return;
        }
        this.setData({ sheet: { visible: true, item, actions } });
    },

    onCloseSheet() {
        this.setData({ 'sheet.visible': false });
    },

    onSheetAction(event) {
        const key = event.currentTarget.dataset.key;
        const item = this.data.sheet.item;
        this.setData({ 'sheet.visible': false });
        if (!item || !key) {
            return;
        }
        if (key === 'record') {
            this.openRecord(item, this.data.today);
            return;
        }
        if (key === 'undo') {
            this.doUndo(item);
            return;
        }
        if (key === 'shift') {
            this.openShift(item);
            return;
        }
        if (key === 'skip') {
            this.setData({ skipForm: { visible: true, item, reason: '', saving: false } });
            return;
        }
        if (key === 'unskip') {
            this.doUnskip(item);
            return;
        }
        if (key === 'remove') {
            this.doRemoveItem(item);
            return;
        }
        if (key === 'removeGroup') {
            this.confirmRemoveGroup(item);
        }
    },

    // ------------------------------------------------------------------ 记录已接种

    openRecord(item, date) {
        this.setData({
            recordForm: {
                visible: true,
                item,
                // 默认今天：多数情况就是"刚打完回家记一笔"
                date: date || this.data.today,
                place: '',
                note: '',
                saving: false,
            },
        });
    },

    onCloseRecord() {
        if (this.data.recordForm.saving) {
            return;
        }
        this.setData({ 'recordForm.visible': false });
    },

    onRecordDate(event) {
        this.setData({ 'recordForm.date': event.detail.value });
    },

    onRecordPlace(event) {
        this.setData({ 'recordForm.place': event.detail.value });
    },

    onRecordNote(event) {
        this.setData({ 'recordForm.note': event.detail.value });
    },

    async onSubmitRecord() {
        const form = this.data.recordForm;
        if (form.saving || !form.item) {
            return;
        }
        if (!form.date) {
            wx.showToast({ title: '请选择接种日期', icon: 'none' });
            return;
        }
        this.setData({ 'recordForm.saving': true });
        try {
            await api.updateVaccination(this.data.familyId, this.data.childId, form.item.id, {
                status: STATUS_DONE,
                vaccinatedOn: form.date,
                place: form.place || null,
                note: form.note || null,
            });
            this.setData({ 'recordForm.visible': false });
            wx.showToast({ title: '已记录', icon: 'success' });
            await this.reload();
        } catch (error) {
            if (error && error.code === 1057) {
                // 顺序不对：关掉记录弹层，用错误体里的 firstGap 直接指向缺的那一剂
                this.setData({ 'recordForm.visible': false });
                this.openGuideWithGap(error.data && error.data.firstGap);
                return;
            }
            if (error && error.code === 5022) {
                this.setData({ 'recordForm.visible': false });
                wx.showToast({ title: '这一剂刚被改过，已刷新', icon: 'none' });
                await this.reload();
                return;
            }
            wx.showModal({ title: '没有保存', content: error.message || '请重试', showCancel: false });
        } finally {
            this.setData({ 'recordForm.saving': false });
        }
    },

    async doUndo(item) {
        const confirmed = await modal({
            title: '撤销这一剂的接种记录？',
            content: `第 ${item.doseNo} 剂的接种日期、地点与备注会一起清掉，记录人也会清空。`,
            confirmText: '撤销',
        });
        if (!confirmed) {
            return;
        }
        try {
            await api.updateVaccination(this.data.familyId, this.data.childId, item.id,
                { status: STATUS_PENDING });
            wx.showToast({ title: '已撤销', icon: 'none' });
            await this.reload();
        } catch (error) {
            if (error && error.code === 1057) {
                this.openGuideWithGap(error.data && error.data.firstGap);
                return;
            }
            wx.showToast({ title: error.message || '撤销失败', icon: 'none' });
        }
    },

    async doUnskip(item) {
        try {
            await api.updateVaccination(this.data.familyId, this.data.childId, item.id,
                { status: STATUS_PENDING });
            wx.showToast({ title: '已恢复为未接种', icon: 'none' });
            await this.reload();
        } catch (error) {
            if (error && error.code === 1057) {
                this.openGuideWithGap(error.data && error.data.firstGap);
                return;
            }
            wx.showToast({ title: error.message || '操作失败', icon: 'none' });
        }
    },

    // ------------------------------------------------------------------ 标记不接种

    onSkipReason(event) {
        this.setData({ 'skipForm.reason': event.detail.value });
    },

    onCloseSkip() {
        if (this.data.skipForm.saving) {
            return;
        }
        this.setData({ 'skipForm.visible': false });
    },

    async onSubmitSkip() {
        const form = this.data.skipForm;
        if (form.saving || !form.item) {
            return;
        }
        this.setData({ 'skipForm.saving': true });
        try {
            await api.updateVaccination(this.data.familyId, this.data.childId, form.item.id, {
                status: STATUS_SKIPPED,
                skipReason: form.reason || null,
            });
            this.setData({ 'skipForm.visible': false });
            // 隐藏开关关着时这一行会立刻从列表里消失，必须说清"它没丢、在开关里"
            wx.showToast({ title: '已标记不接种，可在「显示全部」里查看', icon: 'none' });
            await this.reload();
        } catch (error) {
            wx.showToast({ title: error.message || '操作失败', icon: 'none' });
        } finally {
            this.setData({ 'skipForm.saving': false });
        }
    },

    // ------------------------------------------------------------------ 改计划日期

    openShift(item) {
        const { birthday, today } = this.data;
        this.setData({
            shiftForm: {
                visible: true,
                item,
                date: item.plannedOn || today,
                minDate: birthday || today,
                maxDate: oneYearAfter(today),
                diffText: item.plannedOn ? '日期没有变化' : '原来没有定日期，这次直接定下来',
                changed: false,
                follow: true,
                followers: item.followers || [],
                // 文案里要列出受影响的具体剂次，不能只写"后续剂次"：用户点之前得知道动了哪几行
                followersText: followerText(item.followers || []),
                errorText: '',
                saving: false,
            },
        });
    },

    onCloseShift() {
        if (this.data.shiftForm.saving) {
            return;
        }
        this.setData({ 'shiftForm.visible': false });
    },

    onShiftDate(event) {
        const date = event.detail.value;
        const form = this.data.shiftForm;
        const diff = form.item && form.item.plannedOn ? daysBetween(form.item.plannedOn, date) : null;
        let diffText;
        if (diff == null) {
            diffText = '原来没有定日期，这次直接定下来';
        } else if (diff === 0) {
            diffText = '日期没有变化';
        } else {
            diffText = `原 ${form.item.plannedOn}，${diff > 0 ? '+' : ''}${diff} 天`;
        }
        this.setData({
            'shiftForm.date': date,
            'shiftForm.diffText': diffText,
            'shiftForm.changed': diff !== 0 || form.item.plannedOn == null,
            'shiftForm.errorText': '',
        });
    },

    onToggleFollow() {
        this.setData({ 'shiftForm.follow': !this.data.shiftForm.follow });
    },

    async onSubmitShift() {
        const form = this.data.shiftForm;
        if (form.saving || !form.item) {
            return;
        }
        if (!form.changed) {
            wx.showToast({ title: '日期没有变化', icon: 'none' });
            return;
        }
        const minDate = form.minDate;
        if (minDate && form.date < minDate) {
            this.setData({ 'shiftForm.errorText': '计划日期不能早于宝宝的生日' });
            return;
        }
        this.setData({ 'shiftForm.saving': true });
        try {
            const result = await api.updateVaccination(this.data.familyId, this.data.childId, form.item.id, {
                status: STATUS_PENDING,
                plannedOn: form.date,
                shiftFollowing: form.follow,
            });
            this.setData({ 'shiftForm.visible': false });
            const shifted = result && result.shiftedCount ? result.shiftedCount : 0;
            wx.showToast({
                title: shifted > 0 ? `已顺延后续 ${shifted} 剂` : '计划日期已更新',
                icon: 'none',
            });
            await this.reload();
        } catch (error) {
            if (error && error.code === 5022) {
                this.setData({ 'shiftForm.visible': false });
                wx.showToast({ title: '这一剂刚被改过，已刷新', icon: 'none' });
                await this.reload();
                return;
            }
            // 失败不静默留着半截新日期：弹层还在，就地报错让用户重试
            this.setData({ 'shiftForm.errorText': error.message || '没有保存成功，请重试' });
        } finally {
            this.setData({ 'shiftForm.saving': false });
        }
    },

    // ------------------------------------------------------------------ 移除

    async doRemoveItem(item) {
        const confirmed = await modal({
            title: '移除这一剂？',
            content: `从接种表里移除「${item.title} 第 ${item.doseNo} 剂」。免疫规划疫苗的单条移除会被服务端拦下，整组可以删。`,
            confirmText: '移除',
        });
        if (!confirmed) {
            return;
        }
        try {
            await api.removeVaccinationItem(this.data.familyId, this.data.childId, item.id);
            wx.showToast({ title: '已移除', icon: 'none' });
            await this.reload();
        } catch (error) {
            wx.showToast({ title: error.message || '移除失败', icon: 'none' });
        }
    },

    confirmRemoveGroup(item) {
        const count = item.groupCount || 1;
        const skipped = item.groupSkipped || 0;
        const undone = count - skipped - (item.groupDone || 0);
        const detail = `共 ${count} 剂，其中 ${undone} 剂未接种${skipped ? `、${skipped} 剂已标记不接种` : ''}。`;
        wx.showModal({
            title: '删除这一组？',
            // 说清恢复路径：用户最怕"删了就丢"，能从疫苗库加回来就得写出来
            content: `${item.groupTitle || item.title}\n${detail}\n删除后可以从疫苗库重新添加。`,
            confirmText: '删除',
            confirmColor: '#e05a5a',
            success: async (result) => {
                if (!result.confirm) {
                    return;
                }
                try {
                    const removed = await api.removeVaccinationGroup(
                        this.data.familyId, this.data.childId, item.groupKey,
                    );
                    wx.showToast({
                        title: `已删除 ${removed.deletedCount} 剂，可从疫苗库重新添加`,
                        icon: 'none',
                    });
                    await this.reload();
                } catch (error) {
                    // 1059 是设计内的拒绝：组里有已接种，先撤销再删。说清哪一剂，不报"删除失败"
                    wx.showModal({
                        title: '这组暂时不能删',
                        content: error.message || '请先撤销接种记录',
                        showCancel: false,
                    });
                }
            },
        });
    },

    // ------------------------------------------------------------------ 顺序引导

    /** 本地算出来的缺口（只用于文案与"去补哪一针"，真正拦不拦由服务端说了算） */
    openGuide(item) {
        if (!item.gapItemId) {
            this.setData({
                guide: {
                    visible: true,
                    gap: null,
                    text: '这一剂前面还有没处理的剂次，先回到接种表看看。',
                },
            });
            return;
        }
        this.setData({
            guide: {
                visible: true,
                gap: { itemId: item.gapItemId, doseNo: item.gapDoseNo, title: item.gapTitle },
                text: `${item.title}第 ${item.doseNo} 剂，要先把第 ${item.gapDoseNo} 剂处理掉。在外院打过的那一针，可以补在这里。`,
            },
        });
    },

    /** 服务端 400/1057 的 `data.firstGap`：这是唯一权威的"缺哪一针" */
    openGuideWithGap(firstGap) {
        if (!firstGap) {
            this.setData({
                guide: {
                    visible: true,
                    gap: null,
                    text: '前序剂次还没处理，先回到接种表看看。',
                },
            });
            return;
        }
        this.setData({
            guide: {
                visible: true,
                gap: firstGap,
                text: `${firstGap.title}第 ${firstGap.doseNo} 剂还没处理，先把它补上。`,
            },
        });
    },

    onGuideConfirm() {
        const gap = this.data.guide.gap;
        this.setData({ 'guide.visible': false });
        if (!gap || !gap.itemId) {
            return;
        }
        const item = findItem(this.data.groups, gap.itemId);
        if (!item) {
            wx.showToast({ title: '找不到那一剂了，下拉刷新试试', icon: 'none' });
            return;
        }
        this.openRecord(item, this.data.today);
    },

    onCloseGuide() {
        this.setData({ 'guide.visible': false });
    },

    // ------------------------------------------------------------------ 导航

    onOpenCatalog() {
        if (!this.data.canEdit) {
            wx.showToast({
                title: demo.isOn() ? demo.MESSAGE : '你没有编辑疫苗接种的权限，请联系家庭创建者',
                icon: 'none',
            });
            return;
        }
        wx.navigateTo({
            url: `/pages/vaccine-catalog/vaccine-catalog?familyId=${this.data.familyId}`
                + `&childId=${this.data.childId}`,
        });
    },

    noop() {
    },
});

// ---------------------------------------------------------------------- 装配

/**
 * 操作单一项都装配不出来时说什么。
 *
 * **不能一律说"没有权限"**：创建者点「已接种、但后面那一针也已经记录」的那一行时，
 * 服务端的顺序规则把 `canUndo` 关了（要先撤销后面那一针），而他的权限是全的。
 * 一句"没有编辑权限，请联系家庭创建者"会把人引去找创建者——他自己就是。
 */
function noActionText(item, canEdit) {
    if (!canEdit) {
        return demo.isOn() ? demo.MESSAGE : '你没有编辑疫苗接种的权限，请联系家庭创建者';
    }
    if (item.status === STATUS_DONE) {
        return '后面还有已记录的剂次，先撤销后面那一针再改这针';
    }
    return '这一剂暂时没有可执行的操作，下拉刷新看看';
}

/** 一次把 6 个 can* 翻成一组可点的操作项；没有一项可点就返回空数组 */
function actionsOf(item, canEdit) {
    const actions = [];
    if (item.status === STATUS_PENDING) {
        if (item.canShift) {
            actions.push({ key: 'shift', label: '调整计划日期' });
        }
        if (item.canRecord) {
            actions.push({ key: 'record', label: '标记已接种' });
        }
        if (item.canSkip) {
            actions.push({ key: 'skip', label: '标记不接种' });
        }
        if (item.canRemove) {
            actions.push({ key: 'remove', label: '移除这一剂' });
        }
        if (item.canRemoveGroup) {
            actions.push({ key: 'removeGroup', label: `删除这一组（${item.groupCount} 剂）`, danger: true });
        }
    } else if (item.status === STATUS_DONE) {
        if (item.canUndo) {
            actions.push({ key: 'undo', label: '撤销接种记录' });
        }
        if (item.canRemoveGroup) {
            actions.push({ key: 'removeGroup', label: `删除这一组（${item.groupCount} 剂）`, danger: true });
        }
    } else if (canEdit) {
        // 「取消不接种」没有独立的 can* 标志（服务端只拦"后面已有已接种"这种真冲突），
        // 有编辑权限就先给出来，真被拦时按 1057 的 firstGap 解释
        actions.push({ key: 'unskip', label: '取消不接种' });
        if (item.canRemove) {
            actions.push({ key: 'remove', label: '移除这一剂' });
        }
        if (item.canRemoveGroup) {
            actions.push({ key: 'removeGroup', label: `删除这一组（${item.groupCount} 剂）`, danger: true });
        }
    }
    return actions;
}

/**
 * 分段与卡片。
 *
 * 分组统计（共几剂、几剂已接种、几剂不接种）按 `groupKey` 现算，**不能数"列表里有几行"**：
 * 那样会把同一品种「第 2 组」的剂次算进「第 1 组」，而"删除这一组（n 剂）"的确认弹窗
 * 全靠这个 n——数错就是骗用户。
 *
 * `gapDose` / `followers` 也在这里一次算好挂到行上：页面里再去扫同组行，等于把
 * "同组"这个判据实现两遍，一漂移就会出现"提示说第 1 剂、点进去打开第 2 剂"。
 * 注意它们**只用于文案与跳转**，拦不拦由服务端 1057 说了算。
 */
function decorateGroups(groups, today, canEdit) {
    const byGroup = new Map();
    const nameGroups = new Map();
    groups.forEach((stage) => {
        (stage.items || []).forEach((item) => {
            if (!byGroup.has(item.groupKey)) {
                byGroup.set(item.groupKey, []);
            }
            byGroup.get(item.groupKey).push(item);
            const name = titleOf(item);
            if (!nameGroups.has(name)) {
                nameGroups.set(name, new Set());
            }
            nameGroups.get(name).add(item.groupKey);
        });
    });

    return groups.map((stage) => ({
        stageLabel: stage.stageLabel,
        ageMonth: stage.ageMonth,
        items: (stage.items || []).map((item) => decorate(item, today, canEdit, nameGroups, byGroup)),
    }));
}

function decorate(item, today, canEdit, nameGroups, byGroup) {
    const name = titleOf(item);
    const multiGroup = (nameGroups.get(name) || new Set()).size > 1;
    const pending = item.status === STATUS_PENDING;
    const done = item.status === STATUS_DONE;
    const skipped = item.status === STATUS_SKIPPED;

    const roster = (byGroup.get(item.groupKey) || []).slice().sort((a, b) => a.doseNo - b.doseNo);
    const count = roster.length || 1;
    const groupDone = roster.filter((row) => row.status === STATUS_DONE).length;
    const groupSkipped = roster.filter((row) => row.status === STATUS_SKIPPED).length;
    const gap = roster.find((row) => row.doseNo < item.doseNo && row.status !== STATUS_DONE) || null;
    const followers = roster
        .filter((row) => row.doseNo > item.doseNo && row.status === STATUS_PENDING)
        // 直接用服务端拼好的 `doseLabel`：分母是方案剂次数还是自定义的 `doseTotal`，
        // 只有服务端知道（自定义项没有方案），前端自己拼就会拼出"第3/3剂"这种假分母
        .map((row) => row.doseLabel);

    const diff = item.plannedOn ? daysBetween(today, item.plannedOn) : null;
    const nearDue = pending && !item.overdue && diff != null && Math.abs(diff) <= DUE_WINDOW_DAYS;
    const blocked = pending && !item.canRecord && canEdit;

    let statusText = '未接种';
    let statusClass = 'todo';
    if (done) {
        statusText = '已接种 ✓';
        statusClass = 'done';
    } else if (skipped) {
        statusText = '不接种';
        statusClass = 'skip';
    } else if (blocked) {
        // 前序没处理：置灰但可点，点了弹引导（U9），不是静默无响应
        statusClass = 'blocked';
    } else if (item.overdue) {
        statusText = '逾期';
        statusClass = 'overdue';
    } else if (nearDue) {
        statusText = '可接种';
        statusClass = 'due';
    }

    return {
        id: item.id,
        title: name,
        groupKey: item.groupKey,
        groupTitle: item.groupTitle || name,
        groupTag: multiGroup ? `第${item.groupIndex}组` : '',
        groupCount: count,
        groupDone,
        groupSkipped,
        doseNo: item.doseNo,
        doseLabel: item.doseLabel,
        isFree: item.isFree,
        custom: item.source === 'custom',
        status: item.status,
        statusText,
        statusClass,
        // 已接种的日期行写"接种于"：推荐日期对已经打完的那一针没有意义
        dateText: dateTextOf(item, done),
        overdueText: item.overdue ? `逾期 ${item.overdueDays} 天` : '',
        hintText: blocked && gap ? `先记录第 ${gap.doseNo} 剂` : '',
        gapItemId: gap ? gap.id : 0,
        gapDoseNo: gap ? gap.doseNo : 0,
        gapTitle: name,
        followers,
        plannedOn: item.plannedOn || '',
        vaccinatedOn: item.vaccinatedOn || '',
        canRecord: Boolean(item.canRecord),
        canUndo: Boolean(item.canUndo),
        canSkip: Boolean(item.canSkip),
        canRemove: Boolean(item.canRemove),
        canRemoveGroup: Boolean(item.canRemoveGroup),
        canShift: Boolean(item.canShift),
    };
}

function titleOf(item) {
    return item.vaccineName || item.customName || '疫苗';
}

function dateTextOf(item, done) {
    if (done) {
        return item.vaccinatedOn ? `接种于 ${item.vaccinatedOn}` : '已完成';
    }
    if (!item.plannedOn) {
        return '未设日期';
    }
    const prefix = item.source === 'custom' ? '计划' : '推荐';
    return `${prefix} ${item.plannedOn}`;
}

function findItem(groups, itemId) {
    for (const stage of groups) {
        const found = (stage.items || []).find((item) => item.id === itemId);
        if (found) {
            return found;
        }
    }
    return null;
}

function showAllKey(childId) {
    return `vaccine.showAll.${childId}`;
}

/** 「第3/4剂、第4/4剂」；超过三条只列前三条，剩下的说"等 n 剂" */
function followerText(labels) {
    if (!labels.length) {
        return '';
    }
    const head = labels.slice(0, 3).join('、');
    return labels.length > 3 ? `${head} 等 ${labels.length} 剂` : head;
}

function daysText(daysUntil) {
    if (daysUntil == null) {
        return '';
    }
    if (daysUntil === 0) {
        return '就是今天';
    }
    return daysUntil > 0 ? `还剩 ${daysUntil} 天` : `已过 ${-daysUntil} 天`;
}

/** 'YYYY-MM-DD' 之差（b − a，天数）。按日历算，不用毫秒差 */
function daysBetween(a, b) {
    if (!a || !b) {
        return null;
    }
    const start = new Date(`${a}T00:00:00`);
    const end = new Date(`${b}T00:00:00`);
    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
        return null;
    }
    return Math.round((end - start) / 86400000);
}

function oneYearAfter(date) {
    if (!date) {
        return '';
    }
    const parts = date.split('-').map(Number);
    return `${parts[0] + 1}-${String(parts[1]).padStart(2, '0')}-${String(parts[2]).padStart(2, '0')}`;
}

function modal(options) {
    return new Promise((resolve) => {
        wx.showModal({
            ...options,
            success: (result) => resolve(Boolean(result.confirm)),
            fail: () => resolve(false),
        });
    });
}
