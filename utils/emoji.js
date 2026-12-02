/**
 * 表情：编码 ↔ 字符。
 *
 * 为什么存编码而不是直接存字符：
 *   1. 后端要能校验"这是一条表情评论"而不是自由文本（格式白名单 `^\[[a-z][a-z0-9_]{0,19}\]$`）；
 *   2. 编码是 ASCII，不受数据库/传输编码影响，"😊"在某些旧机型上会被截成两半；
 *   3. 表情不送审——它是枚举值，不是用户自由输入的内容。
 *
 * 这份表是**前端唯一的一份**：后端只校验格式，不校验枚举（新增一个表情不该需要发后端版本）。
 * 所以这里的 `code` 必须与后端 `DiaryInteractionService.EMOJI_CODE` 的格式约束一致。
 */
const EMOJIS = [
    { code: '[smile]', char: '😊' },
    { code: '[heart]', char: '❤️' },
    { code: '[laugh]', char: '😄' },
    { code: '[cry]', char: '😭' },
    { code: '[kiss]', char: '😘' },
    { code: '[thumb]', char: '👍' },
    { code: '[clap]', char: '👏' },
    { code: '[flower]', char: '🌷' },
    { code: '[star]', char: '⭐' },
    { code: '[cake]', char: '🎂' },
    { code: '[baby]', char: '👶' },
    { code: '[milk]', char: '🍼' },
];

const BY_CODE = {};
EMOJIS.forEach((item) => {
    BY_CODE[item.code] = item.char;
});

/**
 * 把文本里的表情编码替换成字符。
 *
 * 引用的快照也用这个渲染：后端存的是编码（`quoteContent`），前端渲染时查表，
 * 查不到就原样显示——所以"新增表情"不会让历史评论里的旧编码变成空白。
 */
function render(text) {
    if (!text) {
        return '';
    }
    return text.replace(/\[[a-z][a-z0-9_]{0,19}\]/g, (code) => BY_CODE[code] || code);
}

/** 是不是纯表情编码（用于区分"表情评论"与"文字评论"的渲染样式）。 */
function isEmoji(text) {
    return typeof text === 'string' && Object.prototype.hasOwnProperty.call(BY_CODE, text);
}

module.exports = { EMOJIS, render, isEmoji };
