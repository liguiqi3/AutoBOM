import { describe, expect, it } from 'vitest'

import { demoBoardSpec } from './demoBoard'

// 演示板的统计数字被接口文档当「真实数值」引用（api/solder.md 的 stats 示例，用户指南写「70 余个位号」）。
// 这里的断言就是文档数字的锚点：改 demoBoard.ts 的族表（FAMILIES）之前先改文档，再跑这条用例对齐。
// stats.groups 来自 pcbdata 按「值 + 封装」的分组（导入器 buildPcbdata 的 `v:value f:footprint` 键），
// 与 bomRows 的分组键同口径（demoBoardSpec 自己也按值 + 封装分组），所以 bomRows 的行数就是文档里的 groups。
describe('演示板的规格', () => {
  const spec = demoBoardSpec()

  it('位号总数 73，顶面 65、底面 8', () => {
    expect(spec.placements).toHaveLength(73)
    expect(spec.placements.filter((placement) => placement.layer === 'top')).toHaveLength(65)
    expect(spec.placements.filter((placement) => placement.layer === 'bottom')).toHaveLength(8)
  })

  it('按「值 + 封装」分组是 35 组：底面 C0402 的 100nF 与顶面同键合并，不另算一组', () => {
    expect(spec.bomRows).toHaveLength(35)
    const distinctKeys = new Set(spec.placements.map((placement) => `${placement.comment ?? ''}\u0000${placement.footprint}`))
    expect(distinctKeys.size).toBe(35)
  })

  it('板名与公司用示例数据包里的虚构名（ExampleWorks 的控制板）', () => {
    expect(spec.title).toBe('ExampleWorks_ControlBoard_R03')
    expect(spec.company).toBe('ExampleWorks')
  })
})
