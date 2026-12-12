/**
 * 展示层格式化。
 *
 * 两条口径来自 AGENTS.md §3：
 *   - 年龄不落库、不缓存，展示时用生日实时算
 *   - 后端时间一律 UTC 毫秒，"今天/昨天"由客户端按本地时区判断
 */

/**
 * 年龄文案：'YYYY-MM-DD' → '3 个月' / '1 岁 3 个月' / '12 天'
 *
 * 只按年月日做日历差，不用毫秒差：生日没有时区语义，用毫秒算会因夏令时/时区偏移差一天。
 */
function ageText(birthday) {
    return ageAt(birthday, new Date());
}

/**
 * 某个时刻宝宝多大：'YYYY-MM-DD' + UTC 毫秒 → 同上的年龄文案。
 *
 * 首页时间轴每行要写"这条记录那天他多大"，所以不能拿"今天"算——一条半年前
 * 的日记，标成今天的年龄等于把时间轴上下两头都写成同一个数。
 */
function ageAt(birthday, timestamp) {
    if (!birthday || typeof birthday !== 'string' || !timestamp) {
        return '';
    }
    const parts = birthday.split('-').map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) {
        return '';
    }
    const [year, month, day] = parts;
    const birth = new Date(year, month - 1, day);
    const at = new Date(timestamp);
    if (birth > at) {
        return '';
    }

    let months = (at.getFullYear() - year) * 12 + (at.getMonth() - (month - 1));
    // 还没到当月的"日"，不算满一个月
    if (at.getDate() < day) {
        months -= 1;
    }

    if (months < 1) {
        // 生日当天算"1 天"（相差 0 天不该显示 0），之后按日历差走，与其它页同一口径
        const days = Math.max(1, Math.round((startOfDay(at) - birth) / 86400000));
        return `${days} 天`;
    }
    const years = Math.floor(months / 12);
    const rest = months % 12;
    if (years === 0) {
        return `${months} 个月`;
    }
    return rest === 0 ? `${years} 岁` : `${years} 岁 ${rest} 个月`;
}

function startOfDay(date) {
    const d = new Date(date.getTime());
    d.setHours(0, 0, 0, 0);
    return d.getTime();
}

/**
 * 日期文案，两段：`{ label, year }`
 *
 * 规则（首页时间轴与回收站/审核列表共用，改这里就全改）：
 *   今天 / 昨天 / 前天 → 三天内直接说；
 *   3–10 天 → `N天前`，人对"上周"的感知比"11月28日"准；
 *   再往前 → `M月D日`，跨年再把 `YYYY年` 单独给出来。
 *
 * 拆成两段是为了排版：首页左栏只有 150rpx 宽，`2025年6月1日` 一行放不下，
 * 年份折到下一行才不挤。拼字符串的场合用下面的 formatDay。
 */
function dayParts(timestamp) {
    if (!timestamp) {
        return { label: '', year: '' };
    }
    const date = new Date(timestamp);
    const today = startOfDay(new Date());
    const day = startOfDay(date);
    const diffDays = Math.round((today - day) / 86400000);

    if (diffDays <= 0) {
        return { label: '今天', year: '' };
    }
    if (diffDays === 1) {
        return { label: '昨天', year: '' };
    }
    if (diffDays === 2) {
        return { label: '前天', year: '' };
    }
    if (diffDays <= 10) {
        return { label: `${diffDays}天前`, year: '' };
    }
    const label = `${date.getMonth() + 1}月${date.getDate()}日`;
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return { label, year: sameYear ? '' : `${date.getFullYear()}年` };
}

/** UTC 毫秒 → '今天' / '昨天' / '前天' / '3天前' / '11月20日' / '2025年6月1日' */
function formatDay(timestamp) {
    const parts = dayParts(timestamp);
    return `${parts.year}${parts.label}`;
}

/** 卡片取首字当头像占位 */
function initial(name) {
    const text = (name || '').trim();
    return text ? text.slice(0, 1) : '宝';
}

/** UTC 毫秒 → '08:15'（详情页要看具体时刻，卡片只要"今天/昨天"） */
function formatClock(timestamp) {
    if (!timestamp) {
        return '';
    }
    const date = new Date(timestamp);
    const pad = (n) => (n < 10 ? `0${n}` : `${n}`);
    return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 幂等键：8–64 位字母/数字/下划线/横线（后端 1013 的约束）。
 * 每次进发布页生成一次，重试（弱网、用户连点）复用同一个。
 */
function makeRequestId() {
    const random = Math.random().toString(36).slice(2, 10);
    return `mp-${Date.now().toString(36)}-${random}`;
}

module.exports = { ageText, ageAt, formatDay, dayParts, formatClock, initial, makeRequestId };
