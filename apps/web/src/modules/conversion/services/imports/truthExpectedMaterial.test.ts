import type { Payload } from 'payload'

import { truthRecordsImporter } from '@autobom/importers'
import { describe, expect, it, vi } from 'vitest'

import { resolveTruthExpectedMaterials } from './truthExpectedMaterial'

// 真值表「期望物料」一列换成物料（清单第 180 节）：物料编码唯一，按它找；制造商 PN 只对应一只物料时才算找到；
// 对不上的行带着读得懂的原因进暂存。替身物料库只认 where 里的 in 列表，与真实查询一样区分大小写
type LibraryMaterial = { id: string; materialCode: string; manufacturerPN?: string }

const buildPayload = (library: LibraryMaterial[]) =>
  ({
    find: vi.fn(async (args: { collection: string; where: { materialCode?: { in: string[] }; manufacturerPN?: { in: string[] } } }) => {
      if (args.collection !== 'materials') return { docs: [] }
      const field = args.where.materialCode ? 'materialCode' : 'manufacturerPN'
      const wanted = new Set((args.where.materialCode ?? args.where.manufacturerPN)?.in ?? [])
      return { docs: library.filter((material) => wanted.has(String(material[field] ?? ''))) }
    }),
  }) as unknown as Pick<Payload, 'find'>

const recordsOf = (rows: Array<Record<string, unknown>>) =>
  truthRecordsImporter.validate(truthRecordsImporter.normalize(rows.map((raw, index) => ({ rowNo: index + 2, raw }))))

describe('真值表的期望物料换成物料库里的物料', () => {
  const library: LibraryMaterial[] = [
    { id: 'm1', materialCode: 'RES-0603-10K', manufacturerPN: 'RC0603FR-0710KL' },
    { id: 'm2', materialCode: 'RES-0603-100R', manufacturerPN: 'RC0603FR-07100RL' },
    // 同一个 PN 在库里有三只物料（封装不同）
    { id: 'm3', materialCode: 'CAP-0603-100N', manufacturerPN: 'CC0603KRX7R9BB104' },
    { id: 'm4', materialCode: 'CAP-0603-100N-ALT', manufacturerPN: 'CC0603KRX7R9BB104' },
    { id: 'm5', materialCode: 'CAP-0805-100N', manufacturerPN: 'CC0603KRX7R9BB104' },
  ]

  const base = { 客户名: 'Aurora', 类别确认: '电阻', 封装: '0603' }

  it('按物料编码找到的换成物料 ID；原文留在归一化的数据里', async () => {
    const payload = buildPayload(library)
    const [record] = await resolveTruthExpectedMaterials(payload, recordsOf([{ ...base, 位号RE: '^R1$', 期望物料: 'RES-0603-10K' }]))
    expect(record.validationErrors).toEqual([])
    expect(record.normalized).toMatchObject({ expectedMaterialText: 'RES-0603-10K', expectedMaterial: 'm1' })
    // 只查物料编码就找到了，不再按 PN 查
    expect(payload.find).toHaveBeenCalledTimes(1)
  })

  it('不是物料编码、是制造商 PN 且只对应一只物料时也算找到', async () => {
    const [record] = await resolveTruthExpectedMaterials(buildPayload(library), recordsOf([{ ...base, 位号RE: '^R2$', 期望物料: 'RC0603FR-07100RL' }]))
    expect(record.validationErrors).toEqual([])
    expect(record.normalized.expectedMaterial).toBe('m2')
  })

  it('制造商 PN 对应不止一只物料时这一行不算有效：原因里写明有几只、要改写物料编码', async () => {
    const [record] = await resolveTruthExpectedMaterials(buildPayload(library), recordsOf([{ ...base, 位号RE: '^C1$', 期望物料: 'CC0603KRX7R9BB104' }]))
    expect(record.validationErrors).toHaveLength(1)
    expect(record.validationErrors[0]).toMatchObject({ rowNo: 2, field: 'expectedMaterial' })
    expect(record.validationErrors[0].message).toBe('期望物料「CC0603KRX7R9BB104」是制造商 PN，在物料库里对应 3 只物料，分不出是哪一只：请改写物料编码')
    expect(record.normalized).not.toHaveProperty('expectedMaterial')
  })

  it('两种写法都找不到时这一行不算有效', async () => {
    const [record] = await resolveTruthExpectedMaterials(buildPayload(library), recordsOf([{ ...base, 位号RE: '^R9$', 期望物料: 'RES-9999' }]))
    expect(record.validationErrors).toHaveLength(1)
    expect(record.validationErrors[0].message).toBe('期望物料「RES-9999」在物料库里找不到：既不是物料编码，也不是物料库里有的制造商 PN')
  })

  it('与物料库里的写法一致才算：大小写不同、多出字符都对不上', async () => {
    const payload = buildPayload(library)
    const records = await resolveTruthExpectedMaterials(
      payload,
      recordsOf([
        { ...base, 位号RE: '^R3$', 期望物料: 'res-0603-10k' },
        { ...base, 位号RE: '^R4$', 期望物料: 'RES-0603-10K-ALT' },
      ]),
    )
    expect(records.map((record) => record.validationErrors.map((issue) => issue.field))).toEqual([['expectedMaterial'], ['expectedMaterial']])
  })

  it('没有这一列、或这一格是空的：不查物料库，这一行照常有效', async () => {
    const payload = buildPayload(library)
    const records = await resolveTruthExpectedMaterials(
      payload,
      recordsOf([
        { ...base, 位号RE: '^R5$' },
        { ...base, 位号RE: '^R6$', 期望物料: '' },
      ]),
    )
    expect(records.map((record) => record.validationErrors)).toEqual([[], []])
    expect(records.every((record) => !('expectedMaterial' in record.normalized))).toBe(true)
    expect(payload.find).not.toHaveBeenCalled()
  })

  it('本来就无效的行只留它自己的错误，不去查物料库', async () => {
    const payload = buildPayload(library)
    const [record] = await resolveTruthExpectedMaterials(payload, recordsOf([{ 备注: '没有签名', 期望物料: 'RES-0603-10K' }]))
    expect(record.validationErrors).toHaveLength(1)
    expect(record.validationErrors[0].message).toContain('真值输入签名')
    // 这一格虽然对得上物料库，这一行仍然只进暂存，不留换成好的物料
    expect(record.normalized).not.toHaveProperty('expectedMaterial')
  })

  it('同一格写法只查一次；写法超过 500 种时分批查', async () => {
    const payload = buildPayload(library)
    const rows = Array.from({ length: 1201 }, (_, index) => ({ ...base, 位号RE: `^X${index}$`, 期望物料: index % 2 === 0 ? 'RES-0603-10K' : `MISSING-${index}` }))
    const records = await resolveTruthExpectedMaterials(payload, recordsOf(rows))
    // 601 行按物料编码找到（偶数行，同一种写法），600 行找不到
    expect(records.filter((record) => record.normalized.expectedMaterial === 'm1')).toHaveLength(601)
    expect(records.filter((record) => record.validationErrors.some((issue) => issue.field === 'expectedMaterial'))).toHaveLength(600)
    // 601 种写法：物料编码两批；没找到的 600 种再按 PN 查两批
    expect(payload.find).toHaveBeenCalledTimes(4)
  })
})
