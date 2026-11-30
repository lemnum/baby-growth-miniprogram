const app = getApp();

Page({
    data: {
        babies: [
            { id: 1, name: '小满', initial: '满', ageText: '1 岁 3 个月' },
            { id: 2, name: '小禾', initial: '禾', ageText: '3 个月' },
        ],
        currentBabyIndex: 0,
        // 实际数据来自后端 /api/posts?babyId=&cursor=，这里先用占位数据跑通布局
        leftColumn: [
            { id: 1, title: '第一次翻身', date: '2026-11-20', height: 220, color: '#ffe7d6' },
            { id: 2, title: '今天会叫妈妈了', date: '2026-11-12', height: 160, color: '#d9ecff' },
        ],
        rightColumn: [
            { id: 3, title: '打疫苗，很勇敢', date: '2026-11-18', height: 170, color: '#e3f6e5' },
            { id: 4, title: '公园晒太阳', date: '2026-11-08', height: 240, color: '#fff3c4' },
        ],
    },

    onLoad() {
        // TODO: 登录后拉取家庭与宝宝列表
    },

    onSwitchBaby(e) {
        const index = Number(e.currentTarget.dataset.index);
        if (index === this.data.currentBabyIndex) {
            return;
        }
        this.setData({ currentBabyIndex: index });
        app.globalData.currentBaby = this.data.babies[index];
        wx.showToast({ title: `已切换到 ${this.data.babies[index].name}`, icon: 'none' });
    },

    onCreatePost() {
        wx.showToast({ title: '发布功能待接入后端', icon: 'none' });
    },

    onOpenPost(e) {
        const id = e.currentTarget.dataset.id;
        wx.showToast({ title: `动态 ${id} 详情页待实现`, icon: 'none' });
    },
});
