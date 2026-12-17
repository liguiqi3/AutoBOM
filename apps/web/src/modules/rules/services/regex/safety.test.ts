import { describe, expect, it } from 'vitest'

import { captureGroupNames } from './captureGroups'
import { compilePattern, regexStarHeight } from './safety'

describe('captureGroupNames', () => {
  it.each([
    ['(a)(b)', [null, null]],
    ['(?<num>\\d+)-(?<unit>\\w+)', ['num', 'unit']],
    ['(?:abc)(?<x>a)', ['x']],
    ['(a(?=b))(c)', [null, null]],
    ['\\((a)', [null]],
    ['[(](a)', [null]],
    ['(?<name>a(b))', ['name', null]],
    ['plain', []],
  ])('%s → %j', (pattern, names) => {
    expect(captureGroupNames(pattern)).toEqual(names)
  })
})

describe('regexStarHeight', () => {
  it.each([
    ['abc', 0],
    ['\\(', 0],
    ['a*?b+?', 1],
    ['\\d+', 1],
    ['\\d{2,4}', 1],
    ['(?:ab){3}', 1],
    ['(?<name>a+)', 1],
    ['[a+z]+', 1],
    ['(abc)+', 1],
    ['(a+)+', 2],
    ['(a+|b)*', 2],
    ['(a(b+))+', 2],
    ['(?:\\d+\\.)+\\d+', 2],
    ['(\\w+[ ]*)+', 2],
  ])('%s → %i', (pattern, height) => {
    expect(regexStarHeight(pattern)).toBe(height)
  })

  it('括号不配比时不抛错', () => {
    expect(regexStarHeight(')a+(')).toBe(1)
    expect(regexStarHeight('(((a+')).toBe(1)
  })
})

describe('compilePattern', () => {
  it('合法表达式通过，非法表达式给出原因', () => {
    expect(compilePattern('\\d+(\\.\\d+)?', 'i')).toEqual({ ok: true })
    const broken = compilePattern('(unclosed', 'i')
    expect(broken.ok).toBe(false)
    if (!broken.ok) expect(broken.error).not.toBe('')
  })
})
