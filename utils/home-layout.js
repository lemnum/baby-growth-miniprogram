/**
 * 首页照片流的布局注册表 + 个人偏好读写。
 *
 * 首页只认这里返回的布局 id / 模板名；WXML 里按模板名分发到 pages/index/layouts/*.wxml。
 * 以后再加一种布局只需：①在 LAYOUTS 里登记 ②新建一个 wxml 模板 ③引入首页。
 * 当前默认布局是 `cards`（图文大图卡片），老用户没存过偏好的直接看到大图；
 * `timeline`（时间轴，一屏看得更多）保留为可切换选项。
 *
 * 偏好存本地（设备级）：布局是"这台手机怎么看着舒服"，不是家庭数据，
 * 换家庭/换宝宝都不该被重置。首页 onShow 时重新读取，所以从「我的」切完返回即时生效。
 */
const STORAGE_KEY = 'homeLayout';
const DEFAULT_ID = 'cards';

const LAYOUTS = [
    {
        id: 'cards',
        name: '图文卡片',
        desc: '竖线时间轴 + 两张并排大图，像翻成长相册',
        template: 'homeCards',
    },
    {
        id: 'timeline',
        name: '时间轴',
        desc: '左侧日期 + 右侧摘要，一屏看得更多',
        template: 'homeTimeline',
    },
];

function find(id) {
    return LAYOUTS.find((item) => item.id === id) || null;
}

/** 当前生效的布局 id：存储里是未知值（老版本/被改坏）时回落默认布局，不让首页白屏 */
function current() {
    try {
        const saved = wx.getStorageSync(STORAGE_KEY);
        if (find(saved)) {
            return saved;
        }
    } catch (e) {
        // 读不到存储按默认布局走
    }
    return DEFAULT_ID;
}

/** 切换布局；不认识的 id 直接拒绝（返回 false），不覆盖已保存的值 */
function set(id) {
    if (!find(id)) {
        return false;
    }
    try {
        wx.setStorageSync(STORAGE_KEY, id);
    } catch (e) {
        // 存不进去只影响下次启动，本次仍按返回的 id 生效
    }
    return true;
}

function list() {
    return LAYOUTS.map((item) => ({ id: item.id, name: item.name, desc: item.desc }));
}

function nameOf(id) {
    const found = find(id) || find(DEFAULT_ID);
    return found ? found.name : LAYOUTS[0].name;
}

function templateOf(id) {
    const found = find(id) || find(DEFAULT_ID);
    return found ? found.template : LAYOUTS[0].template;
}

module.exports = {
    DEFAULT_ID,
    current,
    set,
    list,
    find,
    nameOf,
    templateOf,
};
