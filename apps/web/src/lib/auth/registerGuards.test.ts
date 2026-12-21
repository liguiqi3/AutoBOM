import { describe, expect, it } from 'vitest'

import { inviteCodeMatches, isHoneypotFilled } from './registerGuards'

// 注册入口的两个小判断（资料这一轮）：蜜罐与注册邀请码。
// 接口的行为（蜜罐回成功形状、邀请码拒绝）在 api/auth/register 的路由里；这里守判断本身
describe('注册的蜜罐判断', () => {
  it('机器人填了蜜罐字段（website 非空）就算：空白先裁掉再看', () => {
    expect(isHoneypotFilled('http://spam.example')).toBe(true)
    expect(isHoneypotFilled('   spam   ')).toBe(true)
    expect(isHoneypotFilled('1')).toBe(true)
  })

  it('真人看不见也提交不上：空串、纯空白与缺字段都不算填了', () => {
    expect(isHoneypotFilled('')).toBe(false)
    expect(isHoneypotFilled('    ')).toBe(false)
    expect(isHoneypotFilled(undefined)).toBe(false)
    expect(isHoneypotFilled(null)).toBe(false)
    expect(isHoneypotFilled(123)).toBe(false)
  })
})

describe('注册的邀请码核对', () => {
  it('没设邀请码（期待值为空）时给什么都放行——表单里连输入框都不显示', () => {
    expect(inviteCodeMatches('', 'whatever')).toBe(true)
    expect(inviteCodeMatches('', undefined)).toBe(true)
    expect(inviteCodeMatches('   ', null)).toBe(true)
  })

  it('设了邀请码时必须带对：两边裁掉首尾空白再比，大小写有区分', () => {
    expect(inviteCodeMatches('SUMMER-2026', 'SUMMER-2026')).toBe(true)
    expect(inviteCodeMatches('SUMMER-2026', '  SUMMER-2026  ')).toBe(true)
    expect(inviteCodeMatches('SUMMER-2026', 'summer-2026')).toBe(false)
    expect(inviteCodeMatches('SUMMER-2026', 'SUMMER-2027')).toBe(false)
    expect(inviteCodeMatches('SUMMER-2026', '')).toBe(false)
    expect(inviteCodeMatches('SUMMER-2026', undefined)).toBe(false)
    expect(inviteCodeMatches('SUMMER-2026', null)).toBe(false)
    expect(inviteCodeMatches('SUMMER-2026', 123)).toBe(false)
  })
})
