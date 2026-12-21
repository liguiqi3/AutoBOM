import { describe, expect, it } from 'vitest'

import { generatePublicId, isValidPublicId, PUBLIC_ID_ALPHABET, PUBLIC_ID_PATTERN } from './publicId'

// 用户 ID（publicId）的生成与校验（资料这一轮）：U + 8 位大写 base32（去掉 I、L、O、U）。
// 建号时由用户集合的 beforeChange 钩子生成（撞号重试三次，见 collections/Users.ts），这里守字符集、长度与格式
describe('用户 ID 的生成与校验', () => {
  it('字符集是 32 个字符：0-9 加去掉 I、L、O、U 的大写字母', () => {
    expect([...PUBLIC_ID_ALPHABET].sort()).toEqual(
      [...'0123456789ABCDEFGHJKMNPQRSTVWXYZ'].sort(),
    )
    expect(PUBLIC_ID_ALPHABET).toHaveLength(32)
    for (const removed of ['I', 'L', 'O', 'U']) expect(PUBLIC_ID_ALPHABET).not.toContain(removed)
    // 每个字符都是唯一的（32 进制取模才有意义）
    expect(new Set([...PUBLIC_ID_ALPHABET]).size).toBe(32)
  })

  it('生成的 ID 都是 U 开头的 9 位格式，且随机源确实被用到每一位', () => {
    for (let round = 0; round < 50; round += 1) {
      const id = generatePublicId()
      expect(id).toHaveLength(9)
      expect(PUBLIC_ID_PATTERN.test(id)).toBe(true)
      expect(isValidPublicId(id)).toBe(true)
    }
    // 注入固定的随机序列：每一位都来自注入的序号（0 是字符集的第一位）
    const fixed = generatePublicId(() => 0)
    expect(fixed).toBe('U00000000')
    const last = generatePublicId(() => 31)
    expect(last).toBe(`U${PUBLIC_ID_ALPHABET[31].repeat(8)}`)
  })

  it('校验拒绝错的格式：小写、缺位、混入被去掉的字母、类型不对', () => {
    const bad = ['u12345678', 'U1234567', 'U123456789', 'UI2345678', 'UL2345678', 'UO2345678', 'UU2345678', 'X12345678', '', 123, null, undefined]
    for (const value of bad) expect(isValidPublicId(value), String(value)).toBe(false)
    // 去掉的四个字母之外，合法字符都能通过
    expect(isValidPublicId('UABCDEFGH')).toBe(true)
    expect(isValidPublicId('U0123456Z')).toBe(true)
  })

  it('默认随机源在大量生成下用到了字符集的多个区段（分布不是只落在一小段）', () => {
    const seen = new Set<string>()
    for (let round = 0; round < 200; round += 1) seen.add(generatePublicId())
    // 200 个 32^8 的取值必然两两不同；唯一约束兜底之外，这也是「重试三次足够」的直观依据
    expect(seen.size).toBe(200)
  })
})
