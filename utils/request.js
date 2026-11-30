const app = getApp();

/**
 * 统一请求封装。
 * 后端地址在 app.js 的 globalData.apiBaseUrl 中配置。
 */
function request(options) {
    const { url, method = 'GET', data = {} } = options;

    return new Promise((resolve, reject) => {
        wx.request({
            url: `${app.globalData.apiBaseUrl}${url}`,
            method,
            data,
            header: {
                'content-type': 'application/json',
                ...(app.globalData.token ? { Authorization: `Bearer ${app.globalData.token}` } : {}),
            },
            success(res) {
                if (res.statusCode >= 200 && res.statusCode < 300) {
                    resolve(res.data);
                } else {
                    reject(new Error(`HTTP ${res.statusCode}`));
                }
            },
            fail(err) {
                reject(err);
            },
        });
    });
}

module.exports = { request };
