/**
 * 家庭创建入口的三种状态。
 *
 * 判定只认 GET /api/families 返回的 quotaLimit / quotaUsed，前端不猜角色：
 * - join：quotaLimit 就是 0，这个账号压根不许建，只能被邀请加入
 * - full：有配额但已经用完（quotaUsed >= quotaLimit），得先解散一个
 * - create：还有余额，正常走创建弹层
 *
 * 这样管理员在系统配置里改配额后，前端无需发版就跟着变——
 * 角色判断一旦写死在小程序里（username === 'xxx' 之类），改配置就得重新提审。
 */
function createState(quotaLimit, quotaUsed) {
    const limit = Number(quotaLimit);
    const used = Number(quotaUsed);
    if (limit === 0) {
        return {
            mode: 'join',
            label: '加入家庭',
            newLabel: '加入家庭',
            hint: '请联系家人邀请你加入：把你的用户名发给家庭创建者，由他发邀请',
            disabled: false,
        };
    }
    if (limit > 0 && used >= limit) {
        return {
            mode: 'full',
            label: '已达上限',
            newLabel: '已达上限',
            hint: '你创建的家庭已达上限，请先解散一个家庭，再新建',
            disabled: true,
        };
    }
    return {
        mode: 'create',
        label: '创建家庭',
        newLabel: '+ 新建',
        hint: '',
        disabled: false,
    };
}

module.exports = { createState };
