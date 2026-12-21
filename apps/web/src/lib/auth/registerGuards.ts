// 注册入口的两个小判断（资料这一轮）：蜜罐与注册邀请码。
// 放在 lib/auth 是因为它们只依赖入参、不碰数据库——路由保持薄，判断在这里可以单测；
// 蜜罐的响应（回成功形状、什么都不做）与邀请码的拒绝都在 api/auth/register 路由里，这里只出判断

// 蜜罐字段（表单里真人看不见、机器人会填的 website 输入框）填了就算机器人
export const isHoneypotFilled = (value: unknown): boolean => typeof value === 'string' && value.trim() !== ''

// 邀请码核对：两边都去掉首尾空白再比（大小写有区分——设置里填的是什么就要求什么，注释写在系统设置的字段上）。
// 期待值为空表示不需要邀请码：给什么都不算错
export const inviteCodeMatches = (expected: string, provided: unknown): boolean => {
  const wanted = expected.trim()
  if (!wanted) return true
  return typeof provided === 'string' && provided.trim() === wanted
}
