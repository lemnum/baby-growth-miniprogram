/**
 * 登录链路：静默登录 → 短信绑定 → 持 token 调业务接口。
 *
 * 对应 baby-growth/docs/api/auth.md 的五步。三条硬规则：
 *   1. token 只存 globalData + storage 两处，页面不自己拼 Authorization（request.js 统一注入）
 *   2. **单飞**：并发请求同时发现没 token 时，只能触发一次静默登录，否则会拿两次 ticket 互相覆盖
 *   3. ticket 只在 needPhone=true 时返回且 10 分钟过期；过期后重新走静默登录，**不是重试发短信**
 */
const { request } = require('./request');
const demo = require('./demo');

/** 示例态下 ensureLogin 的占位会话值：只用于让页面判断"登录已就绪"，不会写进 globalData/storage */
const DEMO_SESSION = 'demo-mode';

/**
 * 登录流程的并发锁。
 * Promise 本身是"结果"，这里存的是"正在进行的登录"，第二个调用方直接复用同一个 Promise。
 */
let inflight = null;

/** 「本人主动退出」的标志。与 token 分开存：token 被清掉不等于这个人想退出。 */
const MANUAL_LOGOUT_KEY = 'manualLogout';

function setManualLogout(on) {
    const app = getApp();
    app.globalData.manualLogout = Boolean(on);
    if (on) {
        wx.setStorageSync(MANUAL_LOGOUT_KEY, true);
    } else {
        wx.removeStorageSync(MANUAL_LOGOUT_KEY);
    }
}

function isManualLogout() {
    const app = getApp();
    if (app.globalData.manualLogout) {
        return true;
    }
    return wx.getStorageSync(MANUAL_LOGOUT_KEY) === true;
}

function saveSession(token, userId) {
    // 任何一条成功登录都意味着退出示例态：之后所有请求走真实接口
    demo.exit();
    const app = getApp();
    app.globalData.token = token || '';
    app.globalData.userId = userId || null;
    // 刚签发的 token 到期时间从现在算，本次运行不需要再续
    app.globalData.tokenRenewed = true;
    wx.setStorageSync('token', token || '');
    wx.setStorageSync('userId', userId || '');
    // 任何一条成功登录都意味着"不想退出了"，标志必须在这里统一清掉：
    // 散在各登录分支里迟早漏一个，表现是"登进去了但下次打开又停在登录页"
    setManualLogout(false);
}

function clearSession() {
    const app = getApp();
    app.globalData.token = '';
    app.globalData.userId = null;
    app.globalData.loginTicket = '';
    wx.removeStorageSync('token');
    wx.removeStorageSync('userId');
}

/**
 * 冷启动续期（滑动过期）。已有 token 时先换一张新的，再做别的。
 *
 * **这一步是为了"下次进来不用重新登录"**。token 有效期 7 天，到期后只能重新走静默登录，
 * 而静默登录认的是微信 openid——用密码登录且没绑微信的账号（运维用的管理员号就是），
 * 第 8 天起每次打开都得重输密码。续期把到期时间往后推：只要 7 天内打开过一次就不掉线。
 *
 * 三种结果都要分开处理，混在一起会把人误踢下线：
 *   - 成功：换新 token，继续
 *   - 401：token 真的废了（过期/换绑作废/被停用）→ 清会话，交给静默登录
 *   - 网络失败：**保留旧 token**。它可能还没过期，能用就先用；真过期了下一次请求会 401
 */
async function renewToken() {
    const app = getApp();
    if (!app.globalData.token) {
        return false;
    }
    // 先置位再发请求：首页与「我的」会同时调 ensureLogin，这里只能续一次
    app.globalData.tokenRenewed = true;
    try {
        const data = await request({ url: '/auth/token/refresh', method: 'POST' });
        saveSession(data.token, data.userId);
        return true;
    } catch (err) {
        if (err.isAuth) {
            // 拦截器已经判过 status 与 token_version，401 就是"这张 token 不再被认可"
            clearSession();
        }
        return false;
    }
}

/** wx.login 包成 Promise；拿不到 code 直接失败，不静默继续（否则后端会 9002） */
function wxLogin() {
    return new Promise((resolve, reject) => {
        wx.login({
            success(res) {
                if (res.code) {
                    resolve(res.code);
                } else {
                    reject(new Error('微信登录失败：未取到 code'));
                }
            },
            fail(err) {
                reject(new Error(`微信登录失败：${(err && err.errMsg) || '未知错误'}`));
            },
        });
    });
}

/** 取本次静默登录要发的 code：mock 模式用固定值，真实环境走 wx.login */
async function loginCode() {
    const { devOpenid } = getApp().globalData;
    if (devOpenid) {
        return `mock:${devOpenid}`;
    }
    return wxLogin();
}

/**
 * 账号已经不存在 / 被注销。
 *
 * 3001 = 微信这个身份对应的账号没了；3005 = 账号被停用（自助注销与后台封禁是同一个状态）。
 * 这两个码和"token 过期"性质完全不同：过期能靠重新登录自愈，这个不能。
 */
const ACCOUNT_DEAD_CODES = [3001, 3005];

function isAccountDead(err) {
    return Boolean(err) && ACCOUNT_DEAD_CODES.indexOf(err.code) >= 0;
}

/** 防止并发请求同时触发多次 reLaunch（首页一次会发好几个请求） */
let redirectingHome = false;

/**
 * 回首页。账号不可用时统一走这里，而不是每个页面各写一遍跳转。
 *
 * 已经在首页就不再 reLaunch：首页自己会展示失败原因（"账号不存在或已注销"），
 * 再 reLaunch 一次等于把它的报错流程又跑一遍，用户会看到屏幕闪。
 */
function backToHome() {
    const pages = getCurrentPages();
    const current = pages.length ? pages[pages.length - 1].route : '';
    if (current === 'pages/index/index' || redirectingHome) {
        return;
    }
    redirectingHome = true;
    wx.reLaunch({
        url: '/pages/index/index',
        complete() {
            // 留一点余量再放开，避免这一轮里排队的请求又把首页 reLaunch 掉
            setTimeout(() => {
                redirectingHome = false;
            }, 800);
        },
    });
}

/**
 * 静默登录。
 *
 * 三种结果，靠"有没有 token"和两个标志位区分：
 *   - 拿到 token：老用户，直接进
 *   - `needInvite`：这个微信没账号，且注册没开放 → 登录页要输邀请码
 *   - `needPhone`：待激活账号（管理员建的），要验手机号
 *
 * **不能写成 `if (!needPhone) saveSession(...)`**：needInvite 时 needPhone 也是 false，
 * 那样会把 token 存成 null，等于把刚拿到的票据也一起丢了。
 *
 * @returns {Promise<{needPhone:boolean, needInvite:boolean, ticket:string|null, token:string|null, userId:number|null}>}
 */
async function silentLogin() {
    let data;
    try {
        data = await request({
            url: '/auth/login/silent',
            method: 'POST',
            data: { code: await loginCode() },
        });
    } catch (err) {
        if (isAccountDead(err)) {
            // 账号没了：清掉本地会话，把人送回首页。再登录一万次也是这个结果，
            // 停在原地只会让每个页面各自弹一遍"登录失败"。
            clearSession();
            backToHome();
        }
        throw err;
    }

    if (data.token) {
        saveSession(data.token, data.userId);
        getApp().globalData.needInvite = false;
    } else {
        // ticket 交给登录页；放 globalData 而不是 URL 参数，ticket 很长
        getApp().globalData.loginTicket = data.ticket || '';
        getApp().globalData.needInvite = Boolean(data.needInvite);
    }
    return data;
}

/**
 * 确保已登录。已有 token 直接返回；否则触发（或复用）一次静默登录。
 *
 * 判定顺序不可调换：**token 优先，其次「本人主动退出」**。
 * 退出标志排在静默登录之前，否则小程序会把刚退出的人立刻登回来。
 *
 * 拿到 token 后先续一次期（每次冷启动一次，见 {@link renewToken}）：不续的话
 * 用户每 7 天就要重登一次，而"没绑微信的密码账号"连自愈的路都没有。
 *
 * @returns {Promise<{needLogin?:boolean, needPhone?:boolean, needInvite?:boolean,
 *   ticket?:string, token?:string, userId?:number}>}
 */
async function ensureLogin() {
    // 示例态：不取真实 token、不发静默登录，直接给"已就绪"让首页/相册用 fixture 渲染。
    // 这样从登录页按返回回到首页时不会再次被弹回登录页（示例模式的全部意义就在这里）。
    if (demo.isOn()) {
        return { needPhone: false, needInvite: false, token: DEMO_SESSION, userId: 0 };
    }
    const app = getApp();
    if (app.globalData.token && !app.globalData.tokenRenewed) {
        await renewToken();
    }
    if (app.globalData.token) {
        return { needPhone: false, token: app.globalData.token, userId: app.globalData.userId };
    }
    if (isManualLogout()) {
        return { needLogin: true, needPhone: false, needInvite: false };
    }
    if (inflight) {
        return inflight;
    }
    inflight = silentLogin().finally(() => {
        // 无论成败都要放开锁，否则一次失败会把后续所有请求卡在这个 Promise 上
        inflight = null;
    });
    return inflight;
}

/** 清掉本地会话后重新登录。401 时调用（token 被换密钥/用户被删）。 */
function relogin() {
    clearSession();
    return ensureLogin();
}

/**
 * 退出登录。
 *
 * 服务端没有 `token_version`，token 签发出去撤不回，所以这里只做两件事：
 * 清本地会话 + 置「主动退出」标志。**标志是关键**——不置的话下一次 `onShow`
 * 静默登录会立刻把人登回来，用户看到的就是"点了没反应"。
 *
 * 之后进入登录页的 `choose` 态：要么用本微信重新进入（这是大多数人的下一步），
 * 要么用账号密码换成另一个账号。
 */
function logout() {
    demo.exit();
    clearSession();
    setManualLogout(true);
    wx.reLaunch({ url: '/pages/login/login?manual=1' });
}

/**
 * 发验证码。**每次都重新取 captchaToken**——它是一次性的，复用必然 400/1001。
 * @returns {Promise<{retryAfterSeconds:number}>}
 */
async function sendLoginCode(phone, ticket) {
    const { captchaToken } = await request({ url: '/auth/captcha' });
    return request({
        url: '/auth/sms/send',
        method: 'POST',
        data: { phone, ticket, captchaToken },
    });
}

/**
 * 校验验证码并登录/注册。成功即写入 token。
 *
 * @param {boolean} [bindWechat=true] 是否把这个微信绑到账号上。
 *   默认 true：手机号已经是本人凭证，顺手绑之后下次打开直接静默登录，不用再收短信。
 *   传 false = 纯手机号登录，不动任何绑定关系（替家人登录看一眼时不该换掉人家的微信）。
 * @returns {Promise<{token:string, userId:number}>}
 */
async function verifyLoginCode(phone, code, ticket, bindWechat) {
    const data = await request({
        url: '/auth/sms/verify',
        method: 'POST',
        data: { phone, code, ticket, bindWechat: bindWechat !== false },
    });
    saveSession(data.token, data.userId);
    return data;
}

/**
 * 用户名 + 密码登录。
 *
 * 小程序里它是**备选**（正常路径是微信静默登录，点一下就进）。存在的理由是
 * "换了手机 / 微信没绑上"时还能进得来；同一个接口 Web 端也在用。
 *
 * 失败一律 1034「用户名或密码不正确」，不区分用户名不存在与密码错——前端别按码分支给不同提示，
 * 分支本身就是给爆破者的信息。429/6004 是限流，提示"稍后再试"即可。
 */
/**
 * 用户名 + 密码登录。
 *
 * @param {string} username
 * @param {string} password
 * @param {string} [bindWechatCode] 登录页勾了「绑定当前微信」时传进来（`wx.login` 的 code）。
 *   传了就把这个微信绑到账号上（换绑语义：旧微信失去入口），下次打开直接静默登录。
 *   **绑定在服务端是密码校验通过之后才做的**，所以不存在"用错密码把微信号抢走"。
 */
async function loginByPassword(username, password, bindWechatCode) {
    const data = await request({
        url: '/auth/login/password',
        method: 'POST',
        data: bindWechatCode
            ? { username, password, bindWechatCode }
            : { username, password },
    });
    saveSession(data.token, data.userId);
    return data;
}

/**
 * 凭注册邀请码建号并登录。
 *
 * `ticket` 来自 `silentLogin` 返回的 `needInvite` 分支——它记着"这次是哪个微信"，
 * 所以注册和绑定微信是同一件事，不用再让用户点一次授权。
 */
async function registerByInvite(code, ticket) {
    const data = await request({
        url: '/auth/register/invite',
        method: 'POST',
        data: { code, ticket },
    });
    saveSession(data.token, data.userId);
    return data;
}

/** 当前用户（用于校验本地 token 是否还有效） */
function me() {
    return request({ url: '/me' });
}

module.exports = {
    ensureLogin,
    silentLogin,
    renewToken,
    relogin,
    logout,
    isManualLogout,
    sendLoginCode,
    verifyLoginCode,
    loginByPassword,
    registerByInvite,
    loginCode,
    me,
    /**
     * 换掉本地会话里的 token。
     *
     * 存在的理由是**换绑微信**：服务端会把签发过的 token 全部作废（含当前这台设备的），
     * 回执里带一张新的。没有这个出口的话，像 `profile.onRebindWechat` 这样的地方
     * 就只能自己去碰 `getApp().globalData` 和 storage，漏写一处就是"换绑成功即掉线"。
     */
    saveSession,
    clearSession,
    isAccountDead,
    backToHome,
};
