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

/**
 * UTC 毫秒 → 'YYYY-MM-DD'（本地时区）。日期选择器要的格式，也是"今天"的比较基准。
 */
function dateOf(timestamp) {
    const date = timestamp ? new Date(timestamp) : new Date();
    const pad = (n) => (n < 10 ? `0${n}` : `${n}`);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * 把一条记录的日期改成另一天，**时刻不动**：只换年月日，时分秒照旧。
 *
 * 补录要的是"这条事发生在哪天"，不是"几点几分也一起改"。保住原时刻，用户
 * 从 12 月 12 日 15:30 改到 12 月 1 日，得到 12 月 1 日 15:30，符合直觉。
 *
 * 用 `new Date(y, m-1, d, ...)` 构造而不是加减毫秒：中国没有夏令时，
 * 但这个函数以后可能被别的时区用，"减 14 天"的毫秒算法在有夏令时的地区会
 * 落到前一天 23:00，日期直接错一格。
 *
 * `dateStr` 不合法时原样返回，调用方不用再判一次。
 */
function moveToDay(timestamp, dateStr) {
    const parts = String(dateStr || '').split('-').map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) {
        return timestamp;
    }
    const base = timestamp ? new Date(timestamp) : new Date();
    const [year, month, day] = parts;
    return new Date(year, month - 1, day,
        base.getHours(), base.getMinutes(), base.getSeconds()).getTime();
}

/**
 * 某天离今天几天，供"今天以外"的日期文案用（发布/编辑页选择器右侧那行小字）。
 * 前面就是今天自己，返回 0。
 */
function daysAgo(dateStr) {
    const parts = String(dateStr || '').split('-').map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) {
        return 0;
    }
    const [year, month, day] = parts;
    return Math.round((startOfDay(new Date()) - startOfDay(new Date(year, month - 1, day))) / 86400000);
}

/**
 * 日期选择器的显示文案：'YYYY-MM-DD' → '今天' / '6月1日 · 162天前' / '2025年6月1日'
 *
 * 十年内的"天前"没有意义（162天前和163天前一样难感知），所以只在 10 天内说天前，
 * 与时间轴的 dayParts 同一套感知口径。
 */
function dayPickerText(dateStr) {
    const parts = String(dateStr || '').split('-').map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) {
        return '';
    }
    const [year, month, day] = parts;
    const diff = daysAgo(dateStr);
    if (diff === 0) {
        return '今天';
    }
    if (diff === 1) {
        return '昨天';
    }
    if (diff === 2) {
        return '前天';
    }
    if (diff > 2 && diff <= 10) {
        return `${month}月${day}日 · ${diff}天前`;
    }
    if (diff < 0) {
        // 选不到未来（picker end 卡在今天），真出现就是时钟错乱，照样把日期说出来即可
        return `${year}年${month}月${day}日`;
    }
    const sameYear = year === new Date().getFullYear();
    return sameYear ? `${month}月${day}日` : `${year}年${month}月${day}日`;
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
 * UTC 毫秒 → 'HH:mm:ss'（本地时区）。发布/编辑页的时刻选择器与详情页共用这一份。
 *
 * 秒是真实精度：post_time 存毫秒，用户选了 14:30:59 就落 `14:30:59.000`，
 * 不是只显示到分钟、背后随便填一个 0。
 */
function timeOf(timestamp) {
    const date = timestamp ? new Date(timestamp) : new Date();
    const pad = (n) => (n < 10 ? `0${n}` : `${n}`);
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** 时刻字符串 'HH:mm:ss' → multiSelector 的三列下标 [时, 分, 秒]（越界回落到 0） */
function timeIndexOf(timeStr) {
    const parts = String(timeStr || '').split(':').map(Number);
    const safe = (value, max) => (Number.isInteger(value) && value >= 0 && value <= max ? value : 0);
    return [safe(parts[0], 23), safe(parts[1], 59), safe(parts[2], 59)];
}

/** multiSelector 返回的三列下标 → 补零的 'HH:mm:ss' */
function timeTextOfIndexes(indexes) {
    const [h, m, s] = (indexes || []).map((n) => Number(n));
    const pad = (n) => {
        const value = Number.isInteger(n) && n >= 0 ? n : 0;
        return value < 10 ? `0${value}` : `${value}`;
    };
    return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

/**
 * 日期 'YYYY-MM-DD' + 时刻 'HH:mm:ss' → UTC 毫秒（本地时区，整秒 .000）。
 *
 * 用 `new Date(y, m-1, d, H, M, S)` 构造：既保住用户选的日子与时分秒，
 * 也不做夏令时下的毫秒加减。任一段不合法返回 null，调用方按"没选"处理。
 */
function composeDateTime(dateStr, timeStr) {
    const d = String(dateStr || '').split('-').map(Number);
    const t = String(timeStr || '').split(':').map(Number);
    if (d.length !== 3 || t.length !== 3
        || d.some((n) => !Number.isInteger(n)) || t.some((n) => !Number.isInteger(n))) {
        return null;
    }
    const [year, month, day] = d;
    const [hour, minute, second] = t;
    if (month < 1 || month > 12 || day < 1 || day > 31
        || hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
        return null;
    }
    return new Date(year, month - 1, day, hour, minute, second, 0).getTime();
}

/** multiSelector 的三列选项：时 00-23、分 00-59、秒 00-59 */
const timeColumns = (() => {
    const range = (count) => Array.from({ length: count }, (_, i) => (i < 10 ? `0${i}` : `${i}`));
    return [range(24), range(60), range(60)];
})();

/**
 * UTC 毫秒 → 'YYYY年M月D日 HH:mm:ss'（本地时区）。
 *
 * 详情页用绝对时刻，不用"今天/昨天/N天前"：详情页头部有宝宝年龄，
 * 相对日期和年龄并排会让人误读成"那条记录发生在几天前"；日历/归档点进来
 * 更要能一眼确认是哪年哪月哪日。带秒：发布/编辑可选到秒，详情要对得上。
 */
function formatDateTime(timestamp) {
    if (!timestamp) {
        return '';
    }
    const date = new Date(timestamp);
    const pad = (n) => (n < 10 ? `0${n}` : `${n}`);
    return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 `
        + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * 幂等键：8–64 位字母/数字/下划线/横线（后端 1013 的约束）。
 * 每次进发布页生成一次，重试（弱网、用户连点）复用同一个。
 */
function makeRequestId() {
    const random = Math.random().toString(36).slice(2, 10);
    return `mp-${Date.now().toString(36)}-${random}`;
}

module.exports = {
    ageText,
    ageAt,
    formatDay,
    dayParts,
    formatClock,
    formatDateTime,
    timeOf,
    timeIndexOf,
    timeTextOfIndexes,
    composeDateTime,
    timeColumns,
    dateOf,
    moveToDay,
    daysAgo,
    dayPickerText,
    initial,
    makeRequestId,
};
