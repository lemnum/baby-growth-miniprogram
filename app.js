App({
    globalData: {
        appName: '宝宝成长日记',
        // 本地联调改成 http://localhost:8080/api，并在开发者工具里勾选「不校验合法域名」
        apiBaseUrl: 'https://api.example.com/api',
        token: '',
        currentBaby: null,
    },

    onLaunch() {
        const token = wx.getStorageSync('token');
        if (token) {
            this.globalData.token = token;
        }
    },
});
