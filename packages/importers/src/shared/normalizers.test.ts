import { describe, expect, it } from 'vitest'

import { isPlaceholderText, normalizeHeader, normalizeNumber, normalizeText } from './normalizers'

describe('importer normalizers', () => {
  it('清洗中文表头空格', () => {
    expect(normalizeHeader(' 客户 编码 ')).toBe('客户编码')
  })

  it('解析数字文本', () => {
    expect(normalizeNumber('1,200')).toBe(1200)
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
