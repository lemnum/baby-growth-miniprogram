/**
 * 时间轴条目的展示层映射：接口的 DiaryCard → 行模型。
 *
 * 首页、搜索结果页、那年今日页共用同一份——三处各写一遍，审核角标 / 年龄 /
 * 封面地址迟早漂移，而漂移出来的是"同一个宝宝，这页显示 1 岁 1 个月，那页显示 1 岁"。
 */
const api = require('./api');
const { ageAt, dayParts } = require('./format');

/**
 * @param {object} item 接口返回的 DiaryCard
 * @param {string} birthday 当前宝宝的生日 'YYYY-MM-DD'，算"这条记录那天他多大"用
 */
function toEntry(item, birthday) {
    // coverUrl 是站内相对路径，拼成绝对地址才能直接放进 <image>
    const cover = item.coverUrl ? api.mediaUrl(item.coverUrl) : '';
    // 人工审核压在机器结论之上（与详情页 apply() 同一口径）：人工通过后，
    // 机器那句 reject 不改写，列表不能只按 auditStatus 画角标
    const manualPassed = item.manualAuditStatus === 'pass';
    const manualRejected = item.manualAuditStatus === 'reject';
    // 日期拆两段给左栏排版（年份单独一行），年龄按"这条记录那天"算
    const when = dayParts(item.postTime);
    return {
        id: item.id,
        title: item.title || '',
        text: item.textContent || '',
        day: when.label,
        year: when.year,
        age: birthday ? ageAt(birthday, item.postTime) : '',
        cover,
        imageCount: item.imageCount || 0,
        // 审核是异步的：作者能在列表里看到自己那条待审记录，
        // 不标出来他会以为家人都看见了
        auditing: manualPassed || manualRejected ? false : item.auditStatus === 'auditing',
        rejected: manualPassed ? false : (manualRejected || item.auditStatus === 'reject'),
    };
}

function mapEntries(items, birthday) {
    return (items || []).map((item) => toEntry(item, birthday));
}

module.exports = {
    toEntry,
    mapEntries,
};
