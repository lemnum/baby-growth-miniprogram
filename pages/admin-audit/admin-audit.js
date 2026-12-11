const api = require('../../utils/api');

/**
 * 操作记录：谁、在什么时候、把什么改成了什么。
 *
 * 这一页的存在理由不是"审计合规"，而是**回答"这个号怎么突然进不去了"**。
 * 所以每条记录都要能直接读出"从什么变成什么"，而不是让人去解析一段 JSON。
 *
 * 前后值由服务端原样存（`beforeJson` / `afterJson`），这一页负责翻译成人话：
 * 原始值留在库里，翻译只发生在展示层——这样以后想加一种动作，不用动历史数据。
 */
Page({
    data: {
        /** loading | error | forbidden | ready */
        state: 'loading',
        errorText: '',

        items: [],
        page: 1,
        pageSize: 20,
        total: 0,
        hasMore: false,
        loadingMore: false,
    },

    onShow() {
        this.reload();
    },

    onPullDownRefresh() {
        this.reload().finally(() => wx.stopPullDownRefresh());
    },

    onReachBottom() {
        if (this.data.hasMore && !this.data.loadingMore) {
            this.load(this.data.page + 1);
        }
    },

    reload() {
        return this.load(1);
    },

    async load(page) {
        const first = page === 1;
        this.setData({
            state: first && !this.data.items.length ? 'loading' : this.data.state,
            errorText: '',
            loadingMore: !first,
        });
        try {
            const data = await api.adminAuditLogs({ page, pageSize: this.data.pageSize });
            const items = (data.items || []).map(decorate);
            const total = data.total || 0;
            this.setData({
                state: 'ready',
                items: first ? items : this.data.items.concat(items),
                page,
                total,
                hasMore: (first ? items.length : this.data.items.length + items.length) < total,
                loadingMore: false,
            });
        } catch (err) {
            this.setData({ loadingMore: false });
            if (err.isAuth) {
                wx.navigateTo({ url: '/pages/login/login' });
                return;
            }
            if (err.httpStatus === 403 || err.code === 3007) {
                this.setData({ state: 'forbidden' });
                return;
            }
            if (first) {
                this.setData({ state: 'error', errorText: err.message || '加载失败' });
            } else {
                wx.showToast({ title: err.message || '加载失败', icon: 'none' });
            }
        }
    },

    onRetry() {
        this.setData({ state: 'loading' });
        this.reload();
    },

    onBack() {
        wx.navigateBack();
    },
});

const STATUS_TEXT = { active: '正常', disabled: '已停用', pending: '待激活' };
const ROLE_TEXT = { ROLE_ADMIN: '管理员', ROLE_AUDITOR: '审核员', ROLE_MEMBER: '会员', ROLE_NORMAL: '普通用户' };
const TARGET_TEXT = { user: '账号', config: '配置', role: '角色', family: '家庭', diary: '日记' };

/**
 * 配置项中文名。审计记录里存的是原始 key（给程序看的），展示时翻成人话。
 * 未收录的新 key 原样显示——总比整条记录消失好。
 */
const CONFIG_TEXT = {
    registration_open: '微信直接进入时自动建号',
    registration_invite_channels: '邀请方式',
    registration_invite_ttl_hours: '邀请默认有效期',
    registration_invite_max_uses: '邀请默认可用次数',
    default_family_limit_normal: '普通用户可建家庭数',
    default_family_limit_member: '会员可建家庭数',
    max_family_members: '家庭人数上限',
    file_retention_days: '回收站保留天数',
    family_purge_delay_days: '家庭删除冷静期',
    sms_interval_seconds: '同号发送间隔',
    sms_daily_per_phone: '同号每日上限',
    sms_hourly_per_ip: '同 IP 每小时上限',
    sms_daily_total_alert: '全站发送告警线',
    family_name_banned_words: '家庭名称敏感词',
};

function decorate(row) {
    const before = parseJson(row.beforeJson);
    const after = parseJson(row.afterJson);
    return Object.assign({}, row, {
        timeText: formatTime(row.createdAt),
        actionText: actionText(row.action),
        targetText: TARGET_TEXT[row.targetType] || row.targetType,
        changeText: changeText(row.action, before, after, row.targetId),
        operatorText: row.operatorName || `#${row.operatorId}`,
    });
}

function actionText(action) {
    if (action === 'user.status.update') {
        return '改账号状态';
    }
    if (action === 'user.role.update') {
        return '改角色';
    }
    if (action === 'config.write') {
        return '改配置';
    }
    // 人工审核也记在这张表里：日记的目标是一群不属于任何家庭的审核员在处理，
    // 它同样需要"谁在什么时候把哪条日记判成了什么"
    if (action === 'diary.manual_audit.pass') {
        return '人工审核通过';
    }
    if (action === 'diary.manual_audit.reject') {
        return '人工审核拒绝';
    }
    return action;
}

/**
 * "前 → 后"的一句话。
 *
 * 读不出来时返回空串而不是抛错：一条历史记录的格式变了，不该让整页显示不出来。
 */
function changeText(action, before, after, targetId) {
    try {
        if (action === 'user.status.update') {
            return `${STATUS_TEXT[before.status] || before.status} → ${STATUS_TEXT[after.status] || after.status}`;
        }
        if (action === 'user.role.update') {
            const from = (before || []).map((code) => ROLE_TEXT[code] || code).join('、') || '无';
            const to = (after || []).map((code) => ROLE_TEXT[code] || code).join('、') || '无';
            return `${from} → ${to}`;
        }
        if (action === 'diary.manual_audit.pass' || action === 'diary.manual_audit.reject') {
            // 日记这里没有标题可显示（审计行只存 id），编号 + 结论 + 谁判的，已经够定位
            const verdict = action === 'diary.manual_audit.pass' ? '通过' : '拒绝';
            const by = after && after.by ? `（审核员 #${after.by}）` : '';
            return `日记 #${targetId || '—'} → ${verdict}${by}`;
        }
        if (action === 'config.write') {
            const key = (after && after.key) || (before && before.key) || '';
            const label = CONFIG_TEXT[key] || key || '某项设置';
            const from = before && before.value !== undefined && before.value !== null ? before.value : '未设置';
            const to = after && after.value !== undefined ? after.value : '';
            return `${label}：${from} → ${to}`;
        }
    } catch (e) {
        return '';
    }
    return '';
}

function parseJson(text) {
    if (!text) {
        return {};
    }
    try {
        return JSON.parse(text);
    } catch (e) {
        return {};
    }
}

function formatTime(ms) {
    const d = new Date(ms);
    const pad = (n) => (n < 10 ? `0${n}` : `${n}`);
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
