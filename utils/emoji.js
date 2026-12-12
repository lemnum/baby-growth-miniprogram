/**
 * 表情：编码 ↔ 字符。
 *
 * 为什么存编码而不是直接存字符：
 *   1. 后端要能校验"这是一条表情评论"而不是自由文本（格式白名单 `^\[[a-z][a-z0-9_]{0,19}\]$`）；
 *   2. 编码是 ASCII，不受数据库/传输编码影响，"😊"在某些旧机型上会被截成两半；
 *   3. 表情不送审——它是枚举值，不是用户自由输入的内容。
 *
 * 这份表是**前端唯一的一份**：后端只校验格式，不校验枚举（新增一个表情不该需要发后端版本）。
 * 所以这里的 `code` 必须与后端 `DiaryInteractionService.EMOJI_CODE` 的格式约束一致：
 * 小写字母开头，之后小写字母/数字/下划线，方括号内 ≤ 20 字符。
 *
 * 顺序就是面板里的顺序：**新增只能往后加**，前 24 个是"常用"那一页（第一页最容易被点到）。
 * 顺手挪动顺序的代价是所有人肌肉记忆失效，收益为零。
 */
const EMOJIS = [
    // ---------------------------------------------------------------- 第 1 页：情绪与他人反应
    { code: '[smile]', char: '😊' },
    { code: '[laugh]', char: '😄' },
    { code: '[joy]', char: '😂' },
    { code: '[grin]', char: '😁' },
    { code: '[kiss]', char: '😘' },
    { code: '[hearteyes]', char: '😍' },
    { code: '[wink]', char: '😉' },
    { code: '[cool]', char: '😎' },
    { code: '[shy]', char: '😳' },
    { code: '[think]', char: '🤔' },
    { code: '[wow]', char: '😮' },
    { code: '[sweat]', char: '😅' },
    { code: '[cry]', char: '😭' },
    { code: '[sad]', char: '😢' },
    { code: '[angry]', char: '😠' },
    { code: '[sleepy]', char: '😴' },
    { code: '[yum]', char: '😋' },
    { code: '[poop]', char: '💩' },
    { code: '[heart]', char: '❤️' },
    { code: '[brokenheart]', char: '💔' },
    { code: '[sparkles]', char: '✨' },
    { code: '[star]', char: '⭐' },
    { code: '[fire]', char: '🔥' },
    { code: '[balloon]', char: '🎈' },

    // ---------------------------------------------------------------- 第 2 页：手势与庆祝
    { code: '[thumb]', char: '👍' },
    { code: '[clap]', char: '👏' },
    { code: '[pray]', char: '🙏' },
    { code: '[hug]', char: '🤗' },
    { code: '[wave]', char: '👋' },
    { code: '[muscle]', char: '💪' },
    { code: '[ok]', char: '🙆' },
    { code: '[victory]', char: '✌️' },
    { code: '[point]', char: '👉' },
    { code: '[flower]', char: '🌷' },
    { code: '[rose]', char: '🌹' },
    { code: '[sunflower]', char: '🌻' },
    { code: '[cherry]', char: '🌸' },
    { code: '[leaf]', char: '🍃' },
    { code: '[rainbow]', char: '🌈' },
    { code: '[sun]', char: '☀️' },
    { code: '[moon]', char: '🌙' },
    { code: '[cloud]', char: '☁️' },
    { code: '[snow]', char: '⛄' },
    { code: '[cake]', char: '🎂' },
    { code: '[gift]', char: '🎁' },
    { code: '[music]', char: '🎵' },
    { code: '[camera]', char: '📷' },
    { code: '[bell]', char: '🔔' },

    // ---------------------------------------------------------------- 第 3 页：吃睡玩与小家伙
    { code: '[baby]', char: '👶' },
    { code: '[milk]', char: '🍼' },
    { code: '[teddy]', char: '🧸' },
    { code: '[bath]', char: '🛁' },
    { code: '[duck]', char: '🦆' },
    { code: '[dog]', char: '🐶' },
    { code: '[cat]', char: '🐱' },
    { code: '[panda]', char: '🐼' },
    { code: '[fish]', char: '🐟' },
    { code: '[bee]', char: '🐝' },
    { code: '[tooth]', char: '🦷' },
    { code: '[ball]', char: '⚽' },
    { code: '[car]', char: '🚗' },
    { code: '[plane]', char: '✈️' },
    { code: '[train]', char: '🚂' },
    { code: '[apple]', char: '🍎' },
    { code: '[banana]', char: '🍌' },
    { code: '[strawberry]', char: '🍓' },
    { code: '[watermelon]', char: '🍉' },
    { code: '[carrot]', char: '🥕' },
    { code: '[bread]', char: '🍞' },
    { code: '[candy]', char: '🍬' },
    { code: '[icecream]', char: '🍦' },
    { code: '[book]', char: '📖' },
];

const BY_CODE = {};
EMOJIS.forEach((item) => {
    BY_CODE[item.code] = item.char;
});

/**
 * 一页 24 个 = 8 列 × 3 行。
 *
 * 定死行数而不是让面板跟着数量长高：翻页时面板高度一变，输入框就跟着跳，
 * 手指正要点的那一格会移位。固定高度也让下方正文的留白能算准（见 diary.wxss）。
 */
const PER_PAGE = 24;

/** 切成页的数组，模板直接 `emojiPages[emojiPage]` */
const PAGES = [];
for (let i = 0; i < EMOJIS.length; i += PER_PAGE) {
    PAGES.push(EMOJIS.slice(i, i + PER_PAGE));
}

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

module.exports = { EMOJIS, PAGES, PER_PAGE, render, isEmoji };
