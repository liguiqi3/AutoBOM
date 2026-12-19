import { describe, expect, it } from 'vitest'

import { planSampleCodeRealign } from './sampleCodeRealign'

// 示例物料换号的判定（清单第 194 节）：两边料号都唯一、编号不同才换；其余情形各有原因。

const pack = (materialCode: string, manufacturerPN?: string) => ({ materialCode, manufacturerPN })
const row = (id: string, materialCode: string, manufacturerPn: string | null) => ({ id, materialCode, manufacturerPn })

describe('planSampleCodeRealign', () => {
  it('两边料号都唯一、编号不同：把库里的编号换成示例包的', () => {
    const plan = planSampleCodeRealign([pack('AB00000000290', 'NVR-0603-1002F')], [row('m1', 'AB90000000007', 'NVR-0603-1002F')])
    expect(plan).toEqual({ renames: [{ id: 'm1', from: 'AB90000000007', to: 'AB00000000290' }], skipped: [] })
  })

  it('编号已经一样、库里没有这个料号、示例包没有料号：都不动', () => {
    const plan = planSampleCodeRealign(
      [pack('AB00000000290', 'NVR-0603-1002F'), pack('AB00000000291', 'NVR-0603-1003F'), pack('AB00000000292')],
      [row('m1', 'AB00000000290', 'NVR-0603-1002F')],
    )
    expect(plan).toEqual({ renames: [], skipped: [] })
  })

  it('示例包里同一个料号对着两个编号：不换，记 pack-ambiguous', () => {
    const plan = planSampleCodeRealign([pack('AB00000000001', 'X-1'), pack('AB00000000002', 'X-1')], [row('m1', 'AB90000000001', 'X-1')])
    expect(plan.renames).toEqual([])
    expect(plan.skipped).toEqual([{ id: 'm1', reason: 'pack-ambiguous' }])
  })

  it('库里同一个料号不止一行：不换，记 db-ambiguous', () => {
    const plan = planSampleCodeRealign([pack('AB00000000001', 'X-1')], [row('m1', 'AB90000000001', 'X-1'), row('m2', 'AB90000000002', 'X-1')])
    expect(plan.renames).toEqual([])
    expect(plan.skipped).toEqual([
      { id: 'm1', reason: 'db-ambiguous' },
      { id: 'm2', reason: 'db-ambiguous' },
    ])
  })

  it('示例包里的编号已经被另一行占用：不换，记 code-taken', () => {
    const plan = planSampleCodeRealign(
      [pack('AB00000000001', 'X-1')],
      [row('m1', 'AB90000000001', 'X-1'), row('m2', 'AB00000000001', null)],
    )
    expect(plan.renames).toEqual([])
    expect(plan.skipped).toEqual([{ id: 'm1', reason: 'code-taken' }])
  })

  it('同一个编号不会被两行同时换过去：先到的一行换，后到的记 code-taken；结果按 ID 排序、与输入的先后无关', () => {
    const records = [pack('AB00000000001', 'X-1'), pack('AB00000000001', 'X-2')]
    const a = planSampleCodeRealign(records, [row('m2', 'AB90000000002', 'X-2'), row('m1', 'AB90000000001', 'X-1')])
    const b = planSampleCodeRealign(records, [row('m1', 'AB90000000001', 'X-1'), row('m2', 'AB90000000002', 'X-2')])
    expect(a).toEqual(b)
    expect(a.renames.map((item) => item.id)).toEqual(['m1'])
    expect(a.skipped).toEqual([{ id: 'm2', reason: 'code-taken' }])
  })
})
