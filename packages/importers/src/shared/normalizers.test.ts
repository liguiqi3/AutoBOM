import { describe, expect, it } from 'vitest'

import { isPlaceholderText, normalizeHeader, normalizeNumber, normalizeText, totalCostOrNull } from './normalizers'

describe('importer normalizers', () => {
  it('清洗中文表头空格', () => {
    expect(normalizeHeader(' 客户 编码 ')).toBe('客户编码')
  })

  it('解析数字文本', () => {
    expect(normalizeNumber('1,200')).toBe(1200)
  })

  it('总成本一格 → 数字：数字与数字文字留原值（千分位逗号去掉），带字的写法与空格子是 null', () => {
    expect(totalCostOrNull(0.45)).toBe(0.45)
    expect(totalCostOrNull('12.5')).toBe(12.5)
    // 千分位逗号的文本格：与 normalizeNumber 同一口径，按数字收下（评审 P3-7：此前按 null 记、原值丢失）
    expect(totalCostOrNull('1,234.56')).toBe(1234.56)
    expect(totalCostOrNull('0.35元')).toBeNull()
    expect(totalCostOrNull('')).toBeNull()
    expect(totalCostOrNull(null)).toBeNull()
    expect(totalCostOrNull(undefined)).toBeNull()
  })

  it('空文本返回 undefined', () => {
    expect(normalizeText('  ')).toBeUndefined()
  })

  it('占位符只认整格就是它自己的：大小写、首尾空白不敏感，带斜杠的描述不是占位符', () => {
    for (const text of ['/', '//', '-', '--', '无', '暂无', '待定', '不适用', 'N/A', 'n.a.', 'TBD', 'n/a', ' NO_VALUE ', 'no_package', 'NULL', 'None', '—']) {
      expect(isPlaceholderText(text), text).toBe(true)
    }
    for (const text of ['', '   ', '10K/1%', '1/16W', 'ACME/1001', 'C0603', 'N/A1', '/A', '无极性', 'TBD123', 'Resistance']) {
      expect(isPlaceholderText(text), text).toBe(false)
    }
    expect(isPlaceholderText(null)).toBe(false)
    expect(isPlaceholderText(undefined)).toBe(false)
  })
})
