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
    if (!birthday || typeof birthday !== 'string') {
        return '';
    }
    const parts = birthday.split('-').map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) {
        return '';
    }
    const [year, month, day] = parts;
    const birth = new Date(year, month - 1, day);
    const now = new Date();
    if (birth > now) {
        return '';
    }

    let months = (now.getFullYear() - year) * 12 + (now.getMonth() - (month - 1));
    // 还没到当月的"日"，不算满一个月
    if (now.getDate() < day) {
        months -= 1;
    }

    if (months < 1) {
        const days = Math.max(1, Math.round((now - birth) / 86400000));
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

/** UTC 毫秒 → '今天' / '昨天' / '11月20日' / '2025年6月1日' */
function formatDay(timestamp) {
    if (!timestamp) {
        return '';
    }
    const date = new Date(timestamp);
    const today = startOfDay(new Date());
    const day = startOfDay(date);
    const diffDays = Math.round((today - day) / 86400000);

    if (diffDays === 0) {
        return '今天';
    }
    if (diffDays === 1) {
        return '昨天';
    }
    if (date.getFullYear() === new Date().getFullYear()) {
        return `${date.getMonth() + 1}月${date.getDate()}日`;
    }
    return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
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

module.exports = { ageText, formatDay, formatClock, initial, makeRequestId };
