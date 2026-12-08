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
            // 只说"让对方来邀请你"：具体用什么标识（用户名/手机号/邮箱）是邀请方的选择，
            // 写在被邀请人这边只会让他去找一个自己也不确定该不该给的东西。
            hint: '请联系家庭创建者邀请你加入',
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

/**
 * 待处理邀请的提示语（首页空态与「我的」页共用一句，别各写一份）。
 *
 * 单条用"一条"而不是"1 条"：这是给人看的提示，不是计数日志。
 * 0 条返回空串，调用方据此决定要不要渲染这一行。
 */
function pendingText(count) {
    const n = Number(count) || 0;
    if (n <= 0) {
        return '';
    }
    return n === 1 ? '你有一条邀请待处理' : `你有 ${n} 条邀请待处理`;
}

module.exports = { createState, pendingText };
