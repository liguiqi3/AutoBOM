import { describe, expect, it } from 'vitest'

import { deriveProjectCode } from '../collections/Projects'

describe('deriveProjectCode', () => {
  it('ASCII 名称转大写并保留字母数字连字符', () => {
    expect(deriveProjectCode('Motor-Ctrl v2.1')).toBe('MOTOR-CTRL-V2-1')
    expect(deriveProjectCode('  x1_pro  ')).toBe('X1-PRO')
  })

  it('中文或不足两个 ASCII 字符的名称生成 PRJ- 前缀编码', () => {
    expect(deriveProjectCode('无刷电钻主板')).toMatch(/^PRJ-[A-Z0-9]{4}$/)
    expect(deriveProjectCode('A')).toMatch(/^PRJ-[A-Z0-9]{4}$/)
  })

  it('超长 ASCII 名称截断到 32 字符以内', () => {
    expect(deriveProjectCode('A'.repeat(60)).length).toBeLessThanOrEqual(32)
  })
})
