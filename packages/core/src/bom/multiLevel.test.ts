import { describe, expect, it } from 'vitest'

import { hierarchicalNumbers, type LeveledLine, SUB_BOM_MAX_LEVELS } from './multiLevel'

const line = (lineNo: number, parentLine: number | null = null): LeveledLine => ({ lineNo, parentLine })

describe('hierarchicalNumbers', () => {
  it('单层 BOM 的层级序号就是序号本身（序号不连着也不重新编）', () => {
    expect([...hierarchicalNumbers([line(1), line(2), line(3)]).values()]).toEqual(['1', '2', '3'])
    expect([...hierarchicalNumbers([line(1), line(4), line(1200)]).values()]).toEqual(['1', '4', '1200'])
  })

  it('子行写成「父行的序号.第几个」，兄弟各自从 1 数起，几层都一样', () => {
    // 1 ─ 2 ─ 3 ─ 4；1 下还有 5、6；6 下有 7；第一层另有 8
    const numbers = hierarchicalNumbers([line(1), line(2, 1), line(3, 2), line(4, 3), line(5, 1), line(6, 1), line(7, 6), line(8)])
    expect(Object.fromEntries(numbers)).toEqual({
      1: '1',
      2: '1.1',
      3: '1.1.1',
      4: '1.1.1.1',
      5: '1.2',
      6: '1.3',
      7: '1.3.1',
      8: '8',
    })
  })

  it('第一层的行被删掉以后序号不连着：子行跟着父行自己的序号走', () => {
    // 第一层是 2 和 7（1 被删了），各自下面有两行
    const numbers = hierarchicalNumbers([line(2), line(3, 2), line(4, 2), line(7), line(8, 7), line(9, 7)])
    expect(Object.fromEntries(numbers)).toEqual({ 2: '2', 3: '2.1', 4: '2.2', 7: '7', 8: '7.1', 9: '7.2' })
  })

  it('同一份子 BOM 用在两个地方：各自的父行下面从 1 数起，互不影响', () => {
    const numbers = hierarchicalNumbers([line(1), line(2, 1), line(3, 1), line(4), line(5, 4), line(6, 4)])
    expect(numbers.get(2)).toBe('1.1')
    expect(numbers.get(3)).toBe('1.2')
    expect(numbers.get(5)).toBe('4.1')
    expect(numbers.get(6)).toBe('4.2')
  })

  it('父行在前面的明细里找不到、或者没给时按第一层算，不出错', () => {
    expect([...hierarchicalNumbers([line(2, 9), line(3)]).values()]).toEqual(['2', '3'])
    expect([...hierarchicalNumbers([line(2, undefined), line(5)]).values()]).toEqual(['2', '5'])
  })

  it('没有明细时是空的', () => {
    expect(hierarchicalNumbers([]).size).toBe(0)
  })
})

describe('SUB_BOM_MAX_LEVELS', () => {
  it('上限是 10 层（改这个数要同时改各语言里写着的层数）', () => {
    expect(SUB_BOM_MAX_LEVELS).toBe(10)
  })
})
