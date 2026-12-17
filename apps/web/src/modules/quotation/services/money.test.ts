import { describe, expect, it } from 'vitest'

import { formatMoney, percentage, roundAmount, roundHalfUp, roundUnit, sumAmounts } from './money'

// 金额的舍入：四舍五入到指定位数，浮点误差不该把该进位的舍掉；负数按绝对值舍
describe('金额舍入', () => {
  it('四舍五入到两位 / 四位 / 六位小数', () => {
    expect(roundHalfUp(1.005, 2)).toBe(1.01)
    expect(roundHalfUp(0.015, 2)).toBe(0.02)
    expect(roundHalfUp(1.23456, 4)).toBe(1.2346)
    expect(roundHalfUp(7.1234567, 6)).toBe(7.123457)
  })

  it('负数按绝对值四舍五入再还原符号；NaN 与无穷按 0', () => {
    expect(roundHalfUp(-1.005, 2)).toBe(-1.01)
    expect(roundHalfUp(-2.5, 0)).toBe(-3)
    expect(roundHalfUp(Number.NaN, 2)).toBe(0)
    expect(roundHalfUp(Number.POSITIVE_INFINITY, 2)).toBe(0)
  })

  it('单价四位、金额两位；合计是各金额的和再舍一次', () => {
    expect(roundUnit(0.123456)).toBe(0.1235)
    expect(roundAmount(12.345)).toBe(12.35)
    expect(sumAmounts([0.1, 0.2, 0.3])).toBe(0.6)
  })

  it('百分比：分母为 0 记 0，否则保留两位', () => {
    expect(percentage(1, 0)).toBe(0)
    expect(percentage(1, 3)).toBe(33.33)
    expect(percentage(250, 1000)).toBe(25)
  })

  it('展示用的金额：空值显示破折号，其余千分位并补齐小数位', () => {
    expect(formatMoney(null)).toBe('—')
    expect(formatMoney(Number.NaN)).toBe('—')
    expect(formatMoney(1234567.891)).toBe('1,234,567.89')
    expect(formatMoney(0.5, 4)).toBe('0.5000')
  })
})
