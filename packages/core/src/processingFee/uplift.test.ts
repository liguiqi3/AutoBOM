import { describe, expect, it } from 'vitest'

import { generateBaselineFeeList, STANDARD_UPLIFT_PER_PIECE_CNY } from './baseline'
import { applyUplift } from './uplift'

describe('统一上调：不改入参，返回新的整份规则', () => {
  it('新对象带上调，note 追加一句；入参原样（没有上调、note 不动）', () => {
    const original = generateBaselineFeeList()
    const snapshot = JSON.parse(JSON.stringify(original))
    const uplifted = applyUplift(original, STANDARD_UPLIFT_PER_PIECE_CNY, '维护人 2026-12-19 的统一上调')
    expect(uplifted.uplift).toEqual({ perPieceCNY: 0.3, reason: '维护人 2026-12-19 的统一上调' })
    expect(uplifted.note).toBe(
      '开发生成的第一版，按小批量贴片加工的量级定的，不是真实报价，可在规则库里替换；单件加工费在基线之上统一上调 0.3 元（维护人 2026-12-19 的统一上调）',
    )
    // 入参不动
    expect(original).toEqual(snapshot)
    expect(original.uplift).toBeUndefined()
    // 数组不共享，改新对象不至于改到旧对象
    expect(uplifted.baseFees).not.toBe(original.baseFees)
    expect(uplifted.dfmChecks).not.toBe(original.dfmChecks)
    expect(uplifted.sources).not.toBe(original.sources)
    expect(uplifted.baseFees).toEqual(original.baseFees)
  })

  it('原来就有上调的替换掉，note 里两句都在', () => {
    const once = applyUplift(generateBaselineFeeList(), 0.3, '第一次')
    const twice = applyUplift(once, 0.5, '第二次')
    expect(twice.uplift).toEqual({ perPieceCNY: 0.5, reason: '第二次' })
    expect(twice.note).toContain('统一上调 0.3 元（第一次）')
    expect(twice.note).toContain('统一上调 0.5 元（第二次）')
    // 入参（上一次的结果）也不动
    expect(once.uplift).toEqual({ perPieceCNY: 0.3, reason: '第一次' })
  })
})
