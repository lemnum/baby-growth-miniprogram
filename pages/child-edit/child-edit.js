const api = require('../../utils/api');

const GENDERS = [
    { label: '女孩', value: 'female' },
    { label: '男孩', value: 'male' },
    { label: '暂不填写', value: 'unknown' },
];

function pad(n) {
    return n < 10 ? `0${n}` : `${n}`;
}

function toDateString(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

Page({
    data: {
        familyId: null,
        name: '',
        genderLabels: GENDERS.map((item) => item.label),
        genderIndex: 0,
        birthday: '',
        today: '',
        minDate: '',
        submitting: false,
    },

    onLoad(query) {
        const now = new Date();
        const min = new Date(now.getFullYear() - 18, now.getMonth(), now.getDate());
        this.setData({
            familyId: Number(query.familyId),
            today: toDateString(now),
            minDate: toDateString(min),
        });
    },

    onNameInput(e) {
        this.setData({ name: e.detail.value });
    },

    onGenderChange(e) {
        this.setData({ genderIndex: Number(e.detail.value) });
    },

    onBirthdayChange(e) {
        this.setData({ birthday: e.detail.value });
    },

    async onSubmit() {
        const { familyId, name, birthday, genderIndex, submitting } = this.data;
        if (submitting) {
            return;
        }

        const trimmed = name.trim();
        if (!trimmed || trimmed.length > 12) {
            wx.showToast({ title: '姓名需为 1-12 个字', icon: 'none' });
            return;
        }
        if (!birthday) {
            wx.showToast({ title: '请选择宝宝生日', icon: 'none' });
            return;
        }

        this.setData({ submitting: true });
        wx.showLoading({ title: '保存中', mask: true });
        try {
            await api.addChild(familyId, {
                name: trimmed,
                gender: GENDERS[genderIndex].value,
                birthday,
            });
            wx.hideLoading();
            wx.showToast({ title: '已添加', icon: 'success' });
            setTimeout(() => wx.navigateBack(), 500);
        } catch (err) {
            wx.hideLoading();
            if (err.code === 3007) {
                wx.showModal({ title: '无法添加', content: err.message, showCancel: false });
            } else {
                wx.showToast({ title: err.message || '保存失败', icon: 'none' });
            }
        } finally {
            this.setData({ submitting: false });
        }
    },
});
