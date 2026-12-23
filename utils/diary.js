/**
 * 时间轴条目的展示层映射：接口的 DiaryCard → 行模型。
 *
 * 首页、搜索结果页、那年今日页共用同一份——三处各写一遍，审核角标 / 年龄 /
 * 封面地址迟早漂移，而漂移出来的是"同一个宝宝，这页显示 1 岁 1 个月，那页显示 1 岁"。
 */
const api = require('./api');
const { ageAt, dayParts, formatDay } = require('./format');

/** 点赞人身份串（'妈妈、爸爸'）→ ['妈妈', '爸爸']；服务端无人点赞时给空串 */
function splitLikers(raw) {
    if (!raw) {
        return [];
    }
    return String(raw).split('、').map((text) => text.trim()).filter(Boolean);
}

/**
 * @param {object} item 接口返回的 DiaryCard
 * @param {string} birthday 当前宝宝的生日 'YYYY-MM-DD'，算"这条记录那天他多大"用
 */
function toEntry(item, birthday) {
    // coverUrl / secondCoverUrl 是站内相对路径，拼成绝对地址才能直接放进 <image>；
    // 首页图文卡片两张并排，没有第二张时数组只有一项，没有图时为空数组（整块不渲染）
    const covers = [item.coverUrl, item.secondCoverUrl]
        .filter(Boolean)
        .map((url) => api.mediaUrl(url));
    const cover = covers[0] || '';
    // 人工审核压在机器结论之上（与详情页 apply() 同一口径）：人工通过后，
    // 机器那句 reject 不改写，列表不能只按 auditStatus 画角标
    const manualPassed = item.manualAuditStatus === 'pass';
    const manualRejected = item.manualAuditStatus === 'reject';
    // 日期拆两段给左栏排版（年份单独一行），年龄按"这条记录那天"算
    const when = dayParts(item.postTime);
    const likers = splitLikers(item.likerLabels);
    return {
        id: item.id,
        title: item.title || '',
        text: item.textContent || '',
        day: when.label,
        year: when.year,
        age: birthday ? ageAt(birthday, item.postTime) : '',
        // 卡片顶部只要日期：今天 / 昨天 / 前天 / N天前 / M月D日 / YYYY年M月D日，不展示时刻
        timeText: formatDay(item.postTime),
        cover,
        covers,
        imageCount: item.imageCount || 0,
        // 审核是异步的：作者能在列表里看到自己那条待审记录，
        // 不标出来他会以为家人都看见了
        auditing: manualPassed || manualRejected ? false : item.auditStatus === 'auditing',
        rejected: manualPassed ? false : (manualRejected || item.auditStatus === 'reject'),
        // 点赞态与点赞人身份：列表直接画实心/空心与"爸爸、妈妈"，不用再逐条查点赞人
        liked: Boolean(item.likedByMe),
        likeCount: item.likeCount || 0,
        likers,
        likerText: likers.length ? `${likers.join('、')} 赞过` : '',
        // 当前查看者对这个宝宝的称谓：自己点赞后本地把它补进身份串
        myRelation: item.myRelation || '',
        // 关联的全部宝宝名（顿号连接）；含顿号说明这条同时写给了多个宝宝
        childNames: item.childNames || '',
        multiChild: Boolean(item.childNames && item.childNames.indexOf('、') > 0),
    };
}

function mapEntries(items, birthday) {
    return (items || []).map((item) => toEntry(item, birthday));
}

module.exports = {
    toEntry,
    mapEntries,
};
