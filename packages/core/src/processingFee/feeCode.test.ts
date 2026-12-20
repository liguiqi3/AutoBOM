import { describe, expect, it } from 'vitest'

import { normalizeFeeCode, splitFeeCode } from './feeCode'

describe('加工费用代码：工作簿第二页的「工序-封装」写法', () => {
  it('归一：去空白、统一大写、分隔符统一成 -', () => {
    expect(normalizeFeeCode('smt_0603')).toBe('SMT-0603')
    expect(normalizeFeeCode(' SMT 0603 ')).toBe('SMT-0603')
    expect(normalizeFeeCode('SMT-0603')).toBe('SMT-0603')
    expect(normalizeFeeCode('SMT--0603')).toBe('SMT-0603')
    expect(normalizeFeeCode('-SMT-0603-')).toBe('SMT-0603')
    expect(normalizeFeeCode('ai-to-220')).toBe('AI-TO-220')
    // 没有分隔符的写法不插分隔符：拆不出工序时整段当封装去归一
    expect(normalizeFeeCode('SMT0603')).toBe('SMT0603')
    // 全是分隔符或空格子等于没有代码
    expect(normalizeFeeCode('-')).toBe('')
    expect(normalizeFeeCode('--')).toBe('')
    expect(normalizeFeeCode('')).toBe('')
    expect(normalizeFeeCode(null)).toBe('')
    expect(normalizeFeeCode(undefined)).toBe('')
  })

  it('拆分：首段是工序就按「工序-封装」拆，封装键与匹配用的是同一套归一', () => {
    expect(splitFeeCode('SMT-0603')).toEqual({ processCategory: 'smt', packageKey: '0603' })
    expect(splitFeeCode('smt_0603')).toEqual({ processCategory: 'smt', packageKey: '0603' })
    // 四位尺寸码后面接厚度码的照封装键的口径吞掉
    expect(splitFeeCode('SMT-0603-06')).toEqual({ processCategory: 'smt', packageKey: '0603' })
    expect(splitFeeCode('rivet_to-220')).toEqual({ processCategory: 'rivet', packageKey: 'TO220' })
    expect(splitFeeCode('AI-TO-220')).toEqual({ processCategory: 'ai', packageKey: 'TO220' })
    // 首段认不出工序的整段当封装（SOT 不是工序）
    expect(splitFeeCode('SOT-23')).toEqual({ packageKey: 'SOT23' })
    expect(splitFeeCode('0603')).toEqual({ packageKey: '0603' })
    // 拆不出的留空
    expect(splitFeeCode('')).toEqual({})
    expect(splitFeeCode('---')).toEqual({})
  })
})
