/**
 * 生长记录：列表 + 曲线 + 表单。
 *
 * 四条：
 *   1. **能不能编辑看服务端给的能力集**（`capabilities.canEditGrowth`），不由前端按 role 猜。
 *      不能编辑不是"藏起来"而是"置灰 + 点了提示"——看不到按钮的人会以为小程序坏了。
 *   2. **年龄不落库**，`ageMonths` 由服务端随记录一起给。列表写"11 个月"、图上却画在 10.8 个月，
 *      就是两处各算一次的下场。
 *   3. **一天一条**。同日重复提交拿到 `5017`，这里转成"编辑那一天"，不重试。
 *   4. 曲线自绘 `canvas type="2d"`：`dpr` 放大同 `pages/diary/diary.js`，否则高分屏上是糊的。
 *      **没有参考值就只画自家点**（性别未知，或头围——按月头围百分位拿不到），
 *      不要拿身高体重的表硬套：两份不同源的曲线画在一起，家长一眼看得出来。
 *   5. **没有自家记录就不画参考线，只留一行空态**。参考线单独出现时，最显眼的那条会被
 *      家长当成"宝宝的数据"——它其实是同龄中位数。头围（没有参考表）本来就是这个样子，
 *      所以两者表现一致：空就是空，不借标准曲线撑场面。
 *   6. **三条参考线一律浅色虚线**，橙色实线只属于自家点。P50 不做加粗加深：
 *      参考值只要"看得出大概位置"就够，比别的线抢眼就等于冒充数据。
 */
const api = require('../../utils/api');
const demo = require('../../utils/demo');

const METRICS = [
    { code: 'height', label: '身高', unit: 'cm', digits: 1 },
    { code: 'weight', label: '体重', unit: 'kg', digits: 2 },
    { code: 'head', label: '头围', unit: 'cm', digits: 1 },
];

const PAGE_SIZE = 20;

Page({
    data: {
        /** loading | error | ready */
        state: 'loading',
        errorText: '',

        familyId: null,
        childId: null,
        childName: '',
        birthday: '',
        /** 服务端算好的能力：false 时「增加记录」置灰 */
        canEdit: false,

        metrics: METRICS,
        metric: METRICS[0].code,
        metricLabel: METRICS[0].label,
        unit: METRICS[0].unit,

        /** 没有参考值时的说明，画在图下方（不画在画布上，免得字号跟着 dpr 漂） */
        chartHint: '',

        records: [],
        page: 1,
        hasMore: false,
        loadingMore: false,

        today: '',

        /** 示例模式提示 */
        demoMode: false,

        form: {
            visible: false,
            /** create | edit */
            mode: 'create',
            recordId: null,
            date: '',
            height: '',
            weight: '',
            head: '',
            saving: false,
        },
    },

    /** 当前指标的曲线数据，重绘时用 */
    series: null,

    async onLoad(query) {
        const familyId = Number(query.familyId);
        const childId = Number(query.childId);
        if (!familyId || !childId) {
            this.setData({ state: 'error', errorText: '页面参数不对，请从首页宝宝栏重新进入' });
            return;
        }
        this.setData({ familyId, childId, today: today(), demoMode: demo.isOn() });
        await this.bootstrap();
    },

    onPullDownRefresh() {
        this.bootstrap().finally(() => wx.stopPullDownRefresh());
    },

    /** 家庭上下文（生日、性别隐含在能力集里）+ 第一页记录 + 首屏曲线 */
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
                // 宝宝在删除倒计时里时不能写，但记录仍然要能看
                canEdit: Boolean(family.capabilities && family.capabilities.canEditGrowth)
                    && !child.pendingDelete,
                childName: child.name || '宝宝',
                birthday: child.birthday || '',
                state: 'ready',
            });
            await this.loadRecords();
            await this.loadSeries();
        } catch (error) {
            this.setData({ state: 'error', errorText: error.message || '网络不太顺，请重试' });
        }
    },

    async loadRecords() {
        const { familyId, childId } = this.data;
        const data = await api.growthRecords(familyId, childId, { page: 1, pageSize: PAGE_SIZE });
        const items = (data.items || []).map(decorate);
        this.setData({
            records: items,
            page: 1,
            hasMore: items.length < (data.total || 0),
        });
    },

    onReachBottom() {
        this.loadMore();
    },

    async loadMore() {
        const { hasMore, loadingMore, page, familyId, childId } = this.data;
        if (!hasMore || loadingMore) {
            return;
        }
        this.setData({ loadingMore: true });
        try {
            const data = await api.growthRecords(familyId, childId, { page: page + 1, pageSize: PAGE_SIZE });
            const items = this.data.records.concat((data.items || []).map(decorate));
            this.setData({ records: items, page: page + 1, hasMore: items.length < (data.total || 0) });
        } catch (error) {
            // 翻页失败不弹窗：上面那屏还是好的，弹一条 toast 只是打断
            wx.showToast({ title: error.message || '加载更多失败', icon: 'none' });
        } finally {
            this.setData({ loadingMore: false });
        }
    },

    // ------------------------------------------------------------------ 曲线

    onSwitchMetric(event) {
        const code = event.currentTarget.dataset.code;
        if (!code || code === this.data.metric) {
            return;
        }
        const found = METRICS.find((item) => item.code === code) || METRICS[0];
        this.setData({ metric: found.code, metricLabel: found.label, unit: found.unit });
        this.loadSeries();
    },

    async loadSeries() {
        const { familyId, childId, metric } = this.data;
        try {
            this.series = await api.growthSeries(familyId, childId, metric);
        } catch (error) {
            // 曲线是"附加信息"：拉不到就别画，别把整页拖进错误态
            this.series = null;
        }
        this.setData({ chartHint: chartHintOf(this.series) });
        this.drawChart();
    },

    drawChart() {
        const series = this.series;
        if (!series) {
            // 拉不到曲线就擦干净。留着上一个指标的曲线最坏：身高面板上挂着体重的线
            this.clearChart();
            return;
        }
        this.tryPaint(series, 0);
    },

    /** 空白画布。不写字：接口失败和"真的没记录"是两件事，别用同一句空态糊过去 */
    clearChart() {
        wx.createSelectorQuery()
            .select('#chart')
            .fields({ node: true, size: true })
            .exec((res) => {
                const info = res && res[0];
                if (!info || !info.node) {
                    return;
                }
                const dpr = (wx.getWindowInfo ? wx.getWindowInfo().pixelRatio : 2) || 2;
                // 重设尺寸本身就会清空画布，显式 clearRect 是给"尺寸碰巧没变"的情况兜底
                info.node.width = info.width * dpr;
                info.node.height = info.height * dpr;
                const ctx = info.node.getContext('2d');
                ctx.scale(dpr, dpr);
                ctx.clearRect(0, 0, info.width, info.height);
            });
    },

    /**
     * 取画布节点并绘制。
     *
     * 首屏 `state` 刚从 loading 切到 ready 时，canvas 节点可能还没挂上，查询返回空。
     * 这时既不能报错（画布本来就在加载中），也不能什么都不做（图会永远空着）——
     * 退避重试几次，再不行就放弃，等用户切 Tab 时自然重绘。
     */
    tryPaint(series, attempt) {
        wx.createSelectorQuery()
            .select('#chart')
            .fields({ node: true, size: true })
            .exec((res) => {
                const info = res && res[0];
                if (!info || !info.node) {
                    if (attempt < 4) {
                        setTimeout(() => this.tryPaint(series, attempt + 1), 120);
                    }
                    return;
                }
                this.paint(info.node, info.width, info.height, series);
            });
    },

    paint(canvas, width, height, series) {
        const dpr = (wx.getWindowInfo ? wx.getWindowInfo().pixelRatio : 2) || 2;
        canvas.width = width * dpr;
        canvas.height = height * dpr;
        const ctx = canvas.getContext('2d');
        ctx.scale(dpr, dpr);
        ctx.clearRect(0, 0, width, height);

        const padLeft = 40;
        const padRight = 12;
        const padTop = 12;
        const padBottom = 26;
        const plotW = width - padLeft - padRight;
        const plotH = height - padTop - padBottom;
        if (plotW <= 0 || plotH <= 0) {
            return;
        }

        const metric = METRICS.find((item) => item.code === series.metric) || METRICS[0];
        const points = ownPoints(series);
        const ref = series.reference || null;

        // 一条自家记录都没有：不画参考线，只留空态。理由见文件头第 5 条。
        if (!points.length) {
            paintEmpty(ctx, width, height);
            return;
        }

        // 横轴：至少画到 12 个月，否则"刚出生两个月"的图会被拉成一条竖线；
        // 有参考值时不超过 84（国标覆盖到 7 岁）
        let xMax = 12;
        points.forEach((point) => {
            xMax = Math.max(xMax, point.ageMonths + 1);
        });
        xMax = Math.ceil(xMax);

        // 纵轴：把参考值与自家点（都在横轴范围内）的最值取并集，再上下留 8%
        let lo = Infinity;
        let hi = -Infinity;
        const take = (value) => {
            if (typeof value !== 'number' || !isFinite(value)) {
                return;
            }
            lo = Math.min(lo, value);
            hi = Math.max(hi, value);
        };
        points.filter((point) => point.ageMonths <= xMax).forEach((point) => take(point.value));
        if (ref) {
            (ref.ageMonths || []).forEach((age, index) => {
                if (age > xMax) {
                    return;
                }
                take(ref.p3 && ref.p3[index]);
                take(ref.p50 && ref.p50[index]);
                take(ref.p97 && ref.p97[index]);
            });
        }
        if (!isFinite(lo) || !isFinite(hi)) {
            paintEmpty(ctx, width, height);
            return;
        }
        if (hi - lo < 1e-6) {
            hi += 1;
            lo -= 1;
        }
        const span = hi - lo;
        lo -= span * 0.08;
        hi += span * 0.08;

        const toX = (age) => padLeft + (Math.max(0, Math.min(xMax, age)) / xMax) * plotW;
        const toY = (value) => padTop + plotH - ((value - lo) / (hi - lo)) * plotH;

        // 网格 + 纵轴刻度（3 条足够：这一屏是"看趋势"，不是查表）
        ctx.strokeStyle = '#f0f0f0';
        ctx.lineWidth = 1;
        ctx.fillStyle = '#b0b0b0';
        ctx.font = '10px sans-serif';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (let i = 0; i <= 2; i += 1) {
            const value = lo + ((hi - lo) * i) / 2;
            const y = toY(value);
            ctx.beginPath();
            ctx.moveTo(padLeft, y);
            ctx.lineTo(width - padRight, y);
            ctx.stroke();
            ctx.fillText(formatValue(value, metric), padLeft - 6, y);
        }

        // 横轴刻度：起点与终点
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        [0, xMax].forEach((age) => {
            ctx.fillText(`${Math.round(age)}月`, toX(age), height - padBottom + 8);
        });

        // 参考百分位：三条一律浅色虚线。P50 只比 P3/P97 深一档（还是虚线、还是浅色），
        // 够用来认"中位在哪"，但抢不过橙色——那条才是宝宝自己的线
        if (ref) {
            drawSeriesLine(ctx, ref, 'p3', toX, toY, xMax, '#dde8f6', [4, 4]);
            drawSeriesLine(ctx, ref, 'p97', toX, toY, xMax, '#dde8f6', [4, 4]);
            drawSeriesLine(ctx, ref, 'p50', toX, toY, xMax, '#cfe0f2', [4, 4]);
        }

        // 自家点：折线 + 圆点。只有一个点时画不出线，只画点
        if (points.length > 1) {
            ctx.strokeStyle = '#ff8a4c';
            ctx.lineWidth = 2;
            ctx.beginPath();
            points.forEach((point, index) => {
                const x = toX(point.ageMonths);
                const y = toY(point.value);
                if (index === 0) {
                    ctx.moveTo(x, y);
                } else {
                    ctx.lineTo(x, y);
                }
            });
            ctx.stroke();
        }
        points.forEach((point) => {
            ctx.beginPath();
            ctx.fillStyle = '#ffffff';
            ctx.strokeStyle = '#ff8a4c';
            ctx.lineWidth = 2;
            ctx.arc(toX(point.ageMonths), toY(point.value), 3.2, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
        });
    },

    // ------------------------------------------------------------------ 表单

    onOpenCreate() {
        if (!this.data.canEdit) {
            toastNoPermission();
            return;
        }
        this.setData({
            form: {
                visible: true,
                mode: 'create',
                recordId: null,
                // 默认今天：多数情况就是"今天刚量了一下"
                date: this.data.today,
                height: '',
                weight: '',
                head: '',
                saving: false,
            },
        });
    },

    onOpenRecord(event) {
        const recordId = Number(event.currentTarget.dataset.id);
        const record = this.data.records.find((item) => item.id === recordId);
        if (!record) {
            return;
        }
        if (!this.data.canEdit) {
            toastNoPermission();
            return;
        }
        this.setData({
            form: {
                visible: true,
                mode: 'edit',
                recordId: record.id,
                date: record.measuredOn,
                height: record.heightCm == null ? '' : String(record.heightCm),
                weight: record.weightKg == null ? '' : String(record.weightKg),
                head: record.headCm == null ? '' : String(record.headCm),
                saving: false,
            },
        });
    },

    onCloseForm() {
        if (this.data.form.saving) {
            return;
        }
        this.setData({ 'form.visible': false });
    },

    noop() {
    },

    onDateChange(event) {
        this.setData({ 'form.date': event.detail.value });
    },

    onHeightInput(event) {
        this.setData({ 'form.height': event.detail.value });
    },

    onWeightInput(event) {
        this.setData({ 'form.weight': event.detail.value });
    },

    onHeadInput(event) {
        this.setData({ 'form.head': event.detail.value });
    },

    async onSubmit() {
        const form = this.data.form;
        if (form.saving) {
            return;
        }
        if (!form.date) {
            wx.showToast({ title: '请选择日期', icon: 'none' });
            return;
        }
        const heightCm = toNumber(form.height);
        const weightKg = toNumber(form.weight);
        const headCm = toNumber(form.head);
        // 三项全空是唯一在本地拦的规则：它不需要"范围"判断，也不存在与后端漂移的问题。
        // 范围（30–250 cm 之类）交给服务端，前端再抄一份就是养两套会漂移的判断。
        if (heightCm == null && weightKg == null && headCm == null) {
            wx.showToast({ title: '至少填一项', icon: 'none' });
            return;
        }

        const payload = { measuredOn: form.date, heightCm, weightKg, headCm };
        this.setData({ 'form.saving': true });
        try {
            if (form.mode === 'edit') {
                await api.updateGrowthRecord(this.data.familyId, this.data.childId, form.recordId, payload);
            } else {
                await api.createGrowthRecord(this.data.familyId, this.data.childId, payload);
            }
            this.setData({ 'form.visible': false });
            wx.showToast({ title: '已保存', icon: 'success' });
            await this.loadRecords();
            await this.loadSeries();
        } catch (error) {
            if (error && error.code === 5017) {
                // 一天一条：不重试，直接转成编辑那一天
                await this.switchToEditOfDay(form.date);
                return;
            }
            wx.showModal({ title: '没有保存', content: error.message || '请重试', showCancel: false });
        } finally {
            this.setData({ 'form.saving': false });
        }
    },

    /**
     * 同日重复：把这天已有的那条打开来改。
     *
     * 不依赖错误体里带 recordId——那是一处很容易被后端重构掉的约定，
     * 而列表里本来就有这天的记录，按日期找一遍既稳又不用加字段。
     */
    async switchToEditOfDay(date) {
        let record = this.data.records.find((item) => item.measuredOn === date);
        if (!record) {
            await this.loadRecords();
            record = this.data.records.find((item) => item.measuredOn === date);
        }
        if (!record) {
            wx.showToast({ title: '这一天已经有记录了，下拉刷新看看', icon: 'none' });
            return;
        }
        this.setData({
            form: {
                visible: true,
                mode: 'edit',
                recordId: record.id,
                date: record.measuredOn,
                height: record.heightCm == null ? '' : String(record.heightCm),
                weight: record.weightKg == null ? '' : String(record.weightKg),
                head: record.headCm == null ? '' : String(record.headCm),
                saving: false,
            },
        });
        wx.showToast({ title: '这天已经记过了，直接改这一条', icon: 'none' });
    },

    onDelete() {
        const form = this.data.form;
        if (form.mode !== 'edit' || form.saving) {
            return;
        }
        wx.showModal({
            title: '删掉这条记录？',
            // 说清代价：没有回收站。日记有，生长记录没有——别让人以为还能找回
            content: '删掉后不能恢复，曲线上的这个点也会一起消失。',
            confirmText: '删除',
            confirmColor: '#e05a5a',
            success: async (result) => {
                if (!result.confirm) {
                    return;
                }
                this.setData({ 'form.saving': true });
                try {
                    await api.deleteGrowthRecord(this.data.familyId, this.data.childId, form.recordId);
                    this.setData({ 'form.visible': false });
                    wx.showToast({ title: '已删除', icon: 'none' });
                    await this.loadRecords();
                    await this.loadSeries();
                } catch (error) {
                    wx.showToast({ title: error.message || '删除失败', icon: 'none' });
                } finally {
                    this.setData({ 'form.saving': false });
                }
            },
        });
    },
});

/** 记录行要展示的派生字段 */
function decorate(item) {
    return {
        id: item.id,
        measuredOn: item.measuredOn,
        ageText: ageText(item.ageMonths),
        heightCm: item.heightCm,
        weightKg: item.weightKg,
        headCm: item.headCm,
        heightText: item.heightCm == null ? '—' : `${trim(item.heightCm, 1)} cm`,
        weightText: item.weightKg == null ? '—' : `${trim(item.weightKg, 2)} kg`,
        headText: item.headCm == null ? '—' : `${trim(item.headCm, 1)} cm`,
        // 记录人优先显示"家庭身份"（爸爸 / 妈妈 / 外婆）：账号名是 user_13252634 这种机器名，
        // 家人一眼认不出来。没设称谓时才回落到昵称，两者都没有就不画这一行。
        recordedByText: item.recordedByRelation || item.recordedByName || '',
    };
}

function toastNoPermission() {
    // 置灰按钮点了要说清"为什么"以及"该找谁"：只说"没有权限"等于把人堵在原地
    wx.showToast({
        title: demo.isOn() ? demo.MESSAGE : '你没有编辑生长记录的权限，请联系家庭创建者',
        icon: 'none',
    });
}

/** 月龄 → "11 个月" / "1 岁 2 个月" */
function ageText(ageMonths) {
    if (ageMonths == null || !isFinite(ageMonths)) {
        return '';
    }
    const months = Math.round(ageMonths);
    if (months <= 0) {
        return '出生';
    }
    if (months < 12) {
        return `${months} 个月`;
    }
    const years = Math.floor(months / 12);
    const rest = months % 12;
    return rest === 0 ? `${years} 岁` : `${years} 岁 ${rest} 个月`;
}

/** 输入框 → 数字；空串、非数字都当"这次没量"（null），不要变成 0 */
function toNumber(raw) {
    const text = String(raw == null ? '' : raw).trim();
    if (!text) {
        return null;
    }
    const value = Number(text);
    return isFinite(value) && value > 0 ? value : null;
}

function trim(value, digits) {
    if (typeof value !== 'number') {
        return String(value);
    }
    return value.toFixed(digits).replace(/0+$/, '').replace(/\.$/, '');
}

function formatValue(value, metric) {
    return trim(Math.round(value * 10) / 10, metric.digits);
}

/** 今天（本地日）。用本地时间而不是 UTC：家长点"今天"时想的是自己这一天 */
function today() {
    const d = new Date();
    const pad = (n) => (n < 10 ? `0${n}` : `${n}`);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 自家点：值和月龄都得有，缺一项这条记录就画不了（服务端允许只填其中一项） */
function ownPoints(series) {
    return ((series && series.points) || []).filter(
        (point) => point.value != null && point.ageMonths != null,
    );
}

/**
 * 图下那行说明。四种组合各说一句，别让画布和图例互相打脸：
 * 图里明明一条线都没有，图例却写"浅色虚线是同龄参考值"，等于指着空气解释。
 */
function chartHintOf(series) {
    if (!series) {
        // 接口失败 ≠ 没记录：空白画布配"还没有记录"会让家长以为数据被删了
        return '曲线没拉到，下拉刷新再试';
    }
    const hasReference = Boolean(series.reference);
    if (!hasReference) {
        // 性别未知或头围：先说清"为什么没有标准线"，否则会被当成加载失败
        return '这个指标没有同龄参考曲线，只画自家记录';
    }
    if (!ownPoints(series).length) {
        return '记一次就会画在同龄参考曲线上';
    }
    return '浅色虚线是同龄参考值（第 3 / 50 / 97 百分位），橙点是宝宝自己的记录';
}

/**
 * 空态：只留一行灰字，轴和网格都不画。
 *
 * 空画布配一套坐标轴，看起来像"数据没加载出来"，家长会等或反复下拉刷新；
 * 一行"还没有可以画的记录"至少说清了这是真的没有。
 */
function paintEmpty(ctx, width, height) {
    ctx.fillStyle = '#bbbbbb';
    ctx.font = '13px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('还没有可以画的记录', width / 2, height / 2);
}

/** 参考曲线：按 ageMonths 取点，超出 xMax 的直接截断（不然 7 岁的曲线会把 1 岁的图压扁） */
function drawSeriesLine(ctx, ref, key, toX, toY, xMax, color, dash) {
    const values = ref[key];
    if (!values || !values.length) {
        return;
    }
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.2;
    ctx.setLineDash(dash || []);
    ctx.beginPath();
    let started = false;
    (ref.ageMonths || []).forEach((age, index) => {
        const value = values[index];
        if (age > xMax || typeof value !== 'number') {
            return;
        }
        const x = toX(age);
        const y = toY(value);
        if (!started) {
            ctx.moveTo(x, y);
            started = true;
        } else {
            ctx.lineTo(x, y);
        }
    });
    if (started) {
        ctx.stroke();
    }
    ctx.restore();
}
