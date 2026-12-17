import { describe, expect, it } from 'vitest'

import type { Locale } from './config'
import { clauseSeparator, labelColon, listSeparator, parentheses } from './format'
import { LOCALES } from './config'

// 随界面语言变化的标点：中文、日文用全角，其余语言用半角加空格
const expected: Record<Locale, readonly [string, string, string, string]> = {
  zh: ['、', '：', '；', '（括号）'],
  ja: ['、', '：', '；', '（括号）'],
  en: [', ', ': ', '; ', ' (括号)'],
  fr: [', ', ': ', '; ', ' (括号)'],
  de: [', ', ': ', '; ', ' (括号)'],
  ko: [', ', ': ', '; ', ' (括号)'],
}

describe('随界面语言变化的标点', () => {
  it.each(LOCALES as readonly Locale[])('%s', (locale) => {
    const [list, colon, clause, paren] = expected[locale]
    expect(listSeparator(locale)).toBe(list)
    expect(labelColon(locale)).toBe(colon)
    expect(clauseSeparator(locale)).toBe(clause)
    expect(parentheses(locale, '括号')).toBe(paren)
  })

  it('半角括号前面带一个空格，拼在词后面时读起来是「词 (说明)」', () => {
    expect(`Sheet${parentheses('en', '2 rows')}`).toBe('Sheet (2 rows)')
    expect(`工作表${parentheses('zh', '2 行')}`).toBe('工作表（2 行）')
  })
})
