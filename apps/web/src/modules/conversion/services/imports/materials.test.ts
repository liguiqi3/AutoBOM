import { readFileSync } from 'fs'
import { mkdtemp, rm } from 'fs/promises'
import os from 'os'
import path from 'path'

import { abMaterialCodeOf, generateBaselineFeeList, sequentialAbMaterialCode } from '@autobom/core'
import ExcelJS from 'exceljs'
import type { Client } from 'pg'
import { describe, expect, it, vi } from 'vitest'

import { SYSTEM_MATERIAL_LIBRARY_ID } from '@/modules/materials'

import {
  assignMaterialCodes,
  insertMaterialStagingRows,
  lockMaterialImport,
  MATERIAL_IMPORT_LOCK,
  MATERIAL_IMPORT_LOCK_CLASS_ID,
  readMaterialSource,
  splitMaterialCosts,
  unlockMaterialImport,
  upsertMaterialsWithParams,
} from './materials'
import type { MaterialRecord, MaterialStagingRecord } from './materials'

describe('快速物料导入暂存', () => {
  it('保留原始行、无效行及重复行，并只提交有效唯一物料', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'autobom-material-staging-'))
    const file = path.join(dir, 'materials.xlsx')
    try {
      const workbook = new ExcelJS.Workbook()
      const sheet = workbook.addWorksheet('物料库')
      sheet.addRow(['物料编号', '物料名称(第二页)', '制造商零件编号'])
      sheet.addRow(['M-001', '贴片电阻', 'PN-A'])
      sheet.addRow(['M-001', '重复物料', 'PN-B'])
      sheet.addRow(['M-002', '', 'PN-C'])
      sheet.addRow(['', '缺少编码', 'PN-D'])
      await workbook.xlsx.writeFile(file)

      const { records, staging } = await readMaterialSource(file)
      expect(records).toHaveLength(1)
      // 带字母的原编号规则换不出 AB 编号：materialCode 留空（事务内分配顺序号），原文留在 legacyCode
      expect(records[0].materialCode).toBe('')
      expect(records[0].legacyCode).toBe('M-001')
      // 工作簿里没有加工费与成本三列：安装方式认不出、封装族空、代码原文与键都空、总成本空
      expect(records[0].installation).toBeUndefined()
      expect(records[0].processCategory).toBe('unknown')
      expect(records[0].packageFamily).toBe('')
      expect(records[0].processingFeeCode).toEqual({ raw: '', key: '' })
      expect(records[0].libraryTotalCost).toBeNull()
      expect(staging.map((row) => row.validationStatus)).toEqual(['valid', 'skipped', 'invalid', 'invalid'])
      expect(staging[0].rawPayload).toMatchObject({ 物料编号: 'M-001', 制造商零件编号: 'PN-A' })
      expect(staging[0].normalizedPayload).toMatchObject({ legacyCode: 'M-001', normalizedName: '贴片电阻' })
      expect(staging[2].validationErrors[0].message).toContain('物料名称为空')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('多读三列：安装方式归一成工序类别、封装归成族、加工费用代码留原文与键、总成本留原值', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'autobom-material-fees-'))
    const file = path.join(dir, 'materials.xlsx')
    try {
      const workbook = new ExcelJS.Workbook()
      const sheet = workbook.addWorksheet('物料库')
      sheet.addRow(['物料编号', '物料名称(第二页)', '封装描述(第二页)', '安装方式(第二页)', '加工费用代码(第二页)', '总成本'])
      sheet.addRow(['M-101', '贴片电阻', '0603_06', ' 贴片 ', ' smt_0603 ', 0.35])
      sheet.addRow(['M-102', '机插二极管', 'SOT-23', '机插', 'SMT0603', '12.5'])
      sheet.addRow(['M-103', '铆钉件', '', '铆钉', '-', '0.35元'])
      sheet.addRow(['M-104', '没有这几列的', '', '', '', ''])
      sheet.addRow(['M-105', '千分位文本', '', '', '', '1,234.56'])
      await workbook.xlsx.writeFile(file)

      const { records } = await readMaterialSource(file)
      expect(records.map((record) => record.processCategory)).toEqual(['smt', 'mi', 'rivet', 'unknown', 'unknown'])
      // 封装族与键的归一都在核心包：0603_06 吞掉厚度码是尺寸码 0603；SOT-23 是字母族 SOT；没有封装是空串
      expect(records.map((record) => record.packageFamily)).toEqual(['0603', 'SOT', '', '', ''])
      // 代码原文去首尾空白后原样保留，键统一大写与分隔符；全是分隔符的格子归一后是空串
      expect(records.map((record) => record.processingFeeCode)).toEqual([
        { raw: 'smt_0603', key: 'SMT-0603' },
        { raw: 'SMT0603', key: 'SMT0603' },
        { raw: '-', key: '' },
        { raw: '', key: '' },
        { raw: '', key: '' },
      ])
      // 总成本是数字或数字文字时留原值（千分位逗号的文本格去掉逗号收下），带字的写法与空格子是 null
      expect(records.map((record) => record.libraryTotalCost)).toEqual([0.35, 12.5, null, null, 1234.56])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('纯数字与已是 AB 编号的原编号换出 AB 物料编码，原文留在 legacyCode', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'autobom-material-staging-'))
    const file = path.join(dir, 'materials.xlsx')
    try {
      const workbook = new ExcelJS.Workbook()
      const sheet = workbook.addWorksheet('物料库')
      sheet.addRow(['物料编号', '物料名称(第二页)'])
      sheet.addRow(['1712', '短编号补零'])
      sheet.addRow(['AB10100001712', '已是 AB 编号'])
      await workbook.xlsx.writeFile(file)

      const { records } = await readMaterialSource(file)
      expect(records.map((record) => record.materialCode)).toEqual(['AB00000001712', 'AB10100001712'])
      expect(records.map((record) => record.legacyCode)).toEqual(['1712', 'AB10100001712'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('暂存批量插入保留来源任务、源文件和行号', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] })
    const client = { query } as unknown as Client
    await insertMaterialStagingRows(client, [{
      rowNo: 7,
      rawPayload: { 物料编号: 'M-007' },
      normalizedPayload: { materialCode: 'M-007' },
      validationStatus: 'valid',
      validationErrors: [],
      dedupeKey: 'M-007',
    }], 'job-id', 'file-id')

    expect(query).toHaveBeenCalledOnce()
    expect(query.mock.calls[0][0]).toContain('insert into staging_material_records')
    expect(query.mock.calls[0][1].slice(0, 3)).toEqual(['job-id', 'file-id', 7])
  })

  it('整份导入直接写参数表时自己补上封装键（不经过集合的钩子），封装原文照旧保留', async () => {
    const record = (materialCode: string, pack?: string) => ({
      materialCode,
      legacyCode: materialCode,
      normalizedName: `${materialCode} 的名称`,
      lifecycleStatus: 'active' as const,
      processCategory: 'smt' as const,
      packageFamily: '0603',
      processingFeeCode: { raw: 'SMT-0603', key: 'SMT-0603' },
      libraryTotalCost: 0.45,
      purchaseCost: 0.35,
      costBasis: 'split' as const,
      costRuleVersion: 'generated-1',
      costSplitRuleId: 'smt-0603',
      costSplitFee: 0.1,
      parameters: { category: '稳压二极管', package: pack, voltage: '5.6000VDC', extraParameters: {} },
    })
    const records = [record('M-001', 'SOD-323'), record('M-002', ' sod323 '), record('M-003'), record('M-004', '0603_06')]
    const calls: Array<{ sql: string; values: unknown[] }> = []
    const query = vi.fn(async (text: string, values?: unknown[]) => {
      calls.push({ sql: text, values: values ?? [] })
      if (/insert into materials/i.test(text)) return { rows: records.map((item, index) => ({ id: `id-${index + 1}`, material_code: item.materialCode })) }
      return { rows: [] }
    })
    const client = { query } as unknown as Client

    const ids = await upsertMaterialsWithParams(client, records, 'job-id')

    expect(ids.size).toBe(4)
    const insert = calls.find((call) => /insert into material_parameters/i.test(call.sql))
    expect(insert?.sql).toContain('material_id, category, package, package_key, capacitance')
    // 每条参数记录 12 个值：物料、分类、封装、封装键、容量、阻值、公差、电压、功率、电感、温度、扩展参数；所属物料库在第 13 个
    expect(insert?.values).toHaveLength(4 * 13)
    const keys = insert?.values.filter((_, index) => index % 13 === 3)
    expect(keys).toEqual(['SOD323', 'SOD323', '', '0603'])
    const packages = insert?.values.filter((_, index) => index % 13 === 2)
    expect(packages).toEqual(['SOD-323', ' sod323 ', undefined, '0603_06'])
    // 参数与别名带着所属的物料库（匹配按参数、按别名查候选时按它限定在一个库里）；没给库时是系统库
    expect(insert?.values.filter((_, index) => index % 13 === 12)).toEqual([SYSTEM_MATERIAL_LIBRARY_ID, SYSTEM_MATERIAL_LIBRARY_ID, SYSTEM_MATERIAL_LIBRARY_ID, SYSTEM_MATERIAL_LIBRARY_ID])
    // upsert 写 legacy_code，冲突时保留库里已有的原编号
    const materialsInsert = calls.find((call) => /insert into materials/i.test(call.sql))
    // 物料编码只在库内唯一：冲突目标带上库
    expect(materialsInsert?.sql).toContain('on conflict (library_id, material_code) do update')
    expect(materialsInsert?.sql).toContain('material_code, legacy_code')
    expect(materialsInsert?.sql).toContain('legacy_code = coalesce(excluded.legacy_code, materials.legacy_code)')
    // 加工费与成本十列随导入写进物料表（第 197 节 A 路）：冲突时 excluded 的值覆盖，与现有列同一写法
    expect(materialsInsert?.sql).toContain('process_category, package_family, processing_fee_code_raw, processing_fee_code_key, library_total_cost')
    expect(materialsInsert?.sql).toContain('purchase_cost, cost_basis, cost_rule_version, cost_split_rule_id, cost_split_fee, created_at, updated_at')
    expect(materialsInsert?.sql).toContain('process_category = excluded.process_category')
    expect(materialsInsert?.sql).toContain('processing_fee_code_key = excluded.processing_fee_code_key')
    expect(materialsInsert?.sql).toContain('cost_basis = excluded.cost_basis')
    expect(materialsInsert?.sql).toContain('cost_rule_version = excluded.cost_rule_version')
    expect(materialsInsert?.sql).toContain('cost_split_fee = excluded.cost_split_fee')
    // 每条物料 22 个值（最后一个是所属物料库）：第 12 个起依次是工序类别、封装族、代码原文、代码键、总成本、采购成本、拆分口径、清单版本、基线规则、基线加工费
    expect(materialsInsert?.values).toHaveLength(4 * 22)
    expect(materialsInsert?.values.filter((_, index) => index % 22 === 11)).toEqual(['smt', 'smt', 'smt', 'smt'])
    expect(materialsInsert?.values.filter((_, index) => index % 22 === 12)).toEqual(['0603', '0603', '0603', '0603'])
    expect(materialsInsert?.values.filter((_, index) => index % 22 === 15)).toEqual([0.45, 0.45, 0.45, 0.45])
    expect(materialsInsert?.values.filter((_, index) => index % 22 === 16)).toEqual([0.35, 0.35, 0.35, 0.35])
    expect(materialsInsert?.values.filter((_, index) => index % 22 === 17)).toEqual(['split', 'split', 'split', 'split'])
    // 拆分依据的留痕（评审 P2-3）：清单版本、按哪条基线拆的与基线加工费随行写入
    expect(materialsInsert?.values.filter((_, index) => index % 22 === 18)).toEqual(['generated-1', 'generated-1', 'generated-1', 'generated-1'])
    expect(materialsInsert?.values.filter((_, index) => index % 22 === 19)).toEqual(['smt-0603', 'smt-0603', 'smt-0603', 'smt-0603'])
    expect(materialsInsert?.values.filter((_, index) => index % 22 === 20)).toEqual([0.1, 0.1, 0.1, 0.1])
    // 所属物料库在每条的最后：没给库时是系统库
    expect(materialsInsert?.values.filter((_, index) => index % 22 === 21)).toEqual([SYSTEM_MATERIAL_LIBRARY_ID, SYSTEM_MATERIAL_LIBRARY_ID, SYSTEM_MATERIAL_LIBRARY_ID, SYSTEM_MATERIAL_LIBRARY_ID])
  })

  it('总成本拆分：四种口径按核心包 resolveBaseFee + splitTotalCost，取不到清单按 no-rule', () => {
    const record = (over: Partial<MaterialRecord> = {}): MaterialRecord => ({
      materialCode: 'M-001',
      legacyCode: 'M-001',
      normalizedName: '贴片电阻',
      lifecycleStatus: 'active',
      processCategory: 'unknown',
      packageFamily: '',
      processingFeeCode: { raw: '', key: '' },
      libraryTotalCost: null,
      parameters: { extraParameters: {} },
      ...over,
    })
    // 规则清单用核心包生成的基线（不依赖应用里的另一份规则）
    const feeList = generateBaselineFeeList()

    const records = [
      // 没有总成本：none，两项都空
      record({ libraryTotalCost: null }),
      // 占位大数：placeholder，两项都空
      record({ libraryTotalCost: 1_000_000 }),
      // 有总成本、规则对得上（费用代码 SMT-0603 → 贴片 + 尺寸码 0603 的基线 0.1）：split，采购成本 = 0.5 − 0.1
      record({ libraryTotalCost: 0.5, defaultPackage: '0603', processingFeeCode: { raw: 'SMT-0603', key: 'SMT-0603' } }),
      // 有总成本、规则对不上（工序认不出、封装也没有尺寸码，代码是空的）：no-rule，采购成本先按总成本记
      record({ libraryTotalCost: 2 }),
    ]
    splitMaterialCosts(records, feeList)
    expect(records.map((row) => row.costBasis)).toEqual(['none', 'placeholder', 'split', 'no-rule'])
    expect(records.map((row) => row.purchaseCost)).toEqual([null, null, 0.4, 2])
    // 拆分依据留痕：split 记清单版本与按哪条基线拆的（规则 ID 与基线加工费）；no-rule 也记清单版本
    // （对不上规则同样用过清单，换版后要重拆）；none / placeholder 没有真的用规则，不记
    expect(records[2].costRuleVersion).toBe(feeList.version)
    expect(typeof records[2].costSplitRuleId).toBe('string')
    expect(records[2].costSplitFee).toBe(0.1)
    expect(records[3].costRuleVersion).toBe(feeList.version)
    expect(records[3].costSplitRuleId).toBeNull()
    expect(records[3].costSplitFee).toBeNull()
    expect(records[0].costRuleVersion).toBeNull()
    expect(records[1].costRuleVersion).toBeNull()

    // 取不到规则清单（还没有发布过规则库）：与 splitTotalCost(total, null) 一致——有总成本的记 no-rule，
    // 清单版本没有可记的，留空
    const withoutList = [record({ libraryTotalCost: 0.5 }), record({ libraryTotalCost: null })]
    splitMaterialCosts(withoutList, null)
    expect(withoutList.map((row) => row.costBasis)).toEqual(['no-rule', 'none'])
    expect(withoutList.map((row) => row.purchaseCost)).toEqual([0.5, null])
    expect(withoutList.map((row) => row.costRuleVersion)).toEqual([null, null])

    // 加工费用代码里的工序与封装优先于散传的字段：安装方式没填（unknown）也能按代码拆出贴片 0603
    const byCode = [record({ libraryTotalCost: 0.5, processingFeeCode: { raw: 'smt_0603', key: 'SMT-0603' } })]
    splitMaterialCosts(byCode, feeList)
    expect(byCode[0].costBasis).toBe('split')
    expect(byCode[0].purchaseCost).toBe(0.4)
  })

})

describe('assignMaterialCodes：顺序号分配与撞号核对', () => {
  const record = (materialCode: string, legacyCode: string, normalizedName = `${legacyCode} 的名称`): MaterialRecord => ({
    materialCode,
    legacyCode,
    normalizedName,
    lifecycleStatus: 'active',
    processingFeeCode: { raw: '', key: '' },
    parameters: { extraParameters: {} },
  })
  const stagingRow = (record: MaterialRecord, rowNo: number): MaterialStagingRecord => ({
    rowNo,
    rawPayload: {},
    normalizedPayload: { ...record },
    validationStatus: 'valid',
    validationErrors: [],
    dedupeKey: record.legacyCode,
  })
  // 替身连接的 query 对每次调用都返回同一组行：认领查询按 legacy_code 取行、顺序号起点查询按 max_code 取行，
  // 两个查询各读各的字段，互不干扰。替身的形状与真实连接一致（query 是连接上的一个方法）
  // 替身的形状与真实连接一致（query 是连接上的一个方法，收语句与参数）；替身要按参数位置断言，签名不能是零参
  const clientWith = (rows: Array<Record<string, unknown>>) => ({ query: vi.fn(async (_text?: string, _values?: unknown[]) => ({ rows })) })

  it('规则换不出编号的行按库里最大 AB9 的下一个分配顺序号', async () => {
    const records = [record('AB10100001712', '10100001712'), record('', 'M-001')]
    const client = clientWith([{ max_code: 'AB90000000041' }])

    const writable = await assignMaterialCodes(client as unknown as Pick<Client, 'query'>, records, [stagingRow(records[0], 2), stagingRow(records[1], 3)])

    expect(writable).toHaveLength(2)
    expect(records[1].materialCode).toBe('AB90000000042')
    // 顺序号起点按库里已有的最大顺序号算。筛顺序号的 SQL 正则要认得出真实的顺序号：少写一位就对不上任何一行，
    // 起点退回基准，新分到的号会与库里已有的顺序号撞上（2026-12-19 合并后查出来的一处，替身返回的行把它盖住了）
    const maxSql = client.query.mock.calls.map((call) => String(call[0])).find((text) => /max\(material_code\)/.test(text))
    const pattern = maxSql?.match(/~ '([^']+)'/)?.[1] ?? ''
    expect(pattern).not.toBe('')
    expect(new RegExp(pattern).test(sequentialAbMaterialCode(41))).toBe(true)
    expect(new RegExp(pattern).test(sequentialAbMaterialCode(0))).toBe(true)
    // 补零来的编号不是顺序号
    expect(new RegExp(pattern).test(abMaterialCodeOf('123') as string)).toBe(false)
  })

  it('库里还没有顺序号时从 AB90000000000 开始', async () => {
    const records = [record('', 'M-001')]
    const client = clientWith([{ max_code: null }])

    await assignMaterialCodes(client as unknown as Pick<Client, 'query'>, records, [stagingRow(records[0], 2)])

    expect(records[0].materialCode).toBe('AB90000000000')
  })

  it('重复导入带字母编号的行认领库里已有的顺序号，不再分新号（幂等）', async () => {
    const records = [record('', 'M-001'), record('', 'M-002')]
    const staging = [stagingRow(records[0], 2), stagingRow(records[1], 3)]
    const client = clientWith([
      // 起点查询取第一行的 max_code；认领查询遍历各行认 legacy_code
      { max_code: 'AB90000000007' },
      { material_code: 'AB90000000007', legacy_code: 'M-001' },
    ])

    const writable = await assignMaterialCodes(client as unknown as Pick<Client, 'query'>, records, staging)

    expect(writable).toHaveLength(2)
    expect(records[0].materialCode).toBe('AB90000000007')
    expect(records[1].materialCode).toBe('AB90000000008')
  })

  it('两条原编号换出同一个 AB 编号（只差前导零）时后一行进暂存', async () => {
    const records = [record('AB00000000123', '123'), record('AB00000000123', '0123')]
    const staging = [stagingRow(records[0], 2), stagingRow(records[1], 3)]
    const client = clientWith([])

    const writable = await assignMaterialCodes(client as unknown as Pick<Client, 'query'>, records, staging)

    expect(writable).toHaveLength(1)
    expect(staging[0].validationStatus).toBe('valid')
    expect(staging[1].validationStatus).toBe('invalid')
    expect(staging[1].validationErrors[0]?.message).toContain('与第 2 行')
    expect(staging[1].validationErrors[0]?.message).toContain('0123')
  })

  it('库里的原编号与本行不是同一只物料（顺序号撞上 11 位 9 开头原编号）时进暂存', async () => {
    // 库里 AB90000000001 是顺序号分到的（legacy_code 空），文件里来了一只原编号 90000000001
    const records = [record('AB90000000001', '90000000001')]
    const staging = [stagingRow(records[0], 2)]
    const client = clientWith([{ material_code: 'AB90000000001', legacy_code: null }])

    const writable = await assignMaterialCodes(client as unknown as Pick<Client, 'query'>, records, staging)

    expect(writable).toHaveLength(0)
    expect(staging[0].validationStatus).toBe('invalid')
    expect(staging[0].validationErrors[0]?.message).toContain('原编号 未记录')
  })

  it('重复导入同一只物料（原编号一致，含 AB 编号写法）不算撞号', async () => {
    // 库里记了原编号：两边归一后一致即同一只
    const records = [
      record('AB10100001712', '10100001712'),
      // 导出后再导入时原文写成 AB 编号，库里记的原编号仍是 10100001712：归一后是同一只，幂等更新
      record('AB10100001713', 'AB10100001713'),
    ]
    const staging = [stagingRow(records[0], 2), stagingRow(records[1], 3)]
    const client = clientWith([
      { material_code: 'AB10100001712', legacy_code: '10100001712' },
      { material_code: 'AB10100001713', legacy_code: '10100001713' },
    ])

    const writable = await assignMaterialCodes(client as unknown as Pick<Client, 'query'>, records, staging)

    expect(writable).toHaveLength(2)
    expect(staging.every((row) => row.validationStatus === 'valid')).toBe(true)
  })

  it('库里没记原编号的 AB 物料（原文就是 AB 编号的行）重复导入 AB 写法也是同一只', async () => {
    const records = [record('AB90000000099', 'AB90000000099')]
    const staging = [stagingRow(records[0], 2)]
    const client = clientWith([{ material_code: 'AB90000000099', legacy_code: null }])

    const writable = await assignMaterialCodes(client as unknown as Pick<Client, 'query'>, records, staging)

    expect(writable).toHaveLength(1)
    expect(staging[0].validationStatus).toBe('valid')
  })

  it('库里的物料是另一只原编号时进暂存，不悄悄覆盖', async () => {
    const records = [record('AB10100001712', '10100001712')]
    const staging = [stagingRow(records[0], 2)]
    const client = clientWith([{ material_code: 'AB10100001712', legacy_code: '20200003001' }])

    const writable = await assignMaterialCodes(client as unknown as Pick<Client, 'query'>, records, staging)

    expect(writable).toHaveLength(0)
    expect(staging[0].validationStatus).toBe('invalid')
    expect(staging[0].validationErrors[0]?.message).toContain('20200003001')
  })
})

describe('物料库导入的会话级咨询锁', () => {
  it('按「类号 + 键的哈希」取与放；Worker 与命令行两个入口都走这两个函数，不自己写锁语句', async () => {
    const client = { query: vi.fn(async (_text?: string, _values?: unknown[]) => ({ rows: [] })) }
    await lockMaterialImport(client as unknown as Pick<Client, 'query'>)
    await unlockMaterialImport(client as unknown as Pick<Client, 'query'>)
    expect(client.query.mock.calls.map((call) => [call[0], call[1]])).toEqual([
      ['SELECT pg_advisory_lock($1::int, hashtext($2::text))', [MATERIAL_IMPORT_LOCK_CLASS_ID, MATERIAL_IMPORT_LOCK]],
      ['SELECT pg_advisory_unlock($1::int, hashtext($2::text))', [MATERIAL_IMPORT_LOCK_CLASS_ID, MATERIAL_IMPORT_LOCK]],
    ])
    // 类号与已经在用的几把会话级咨询锁（BOM 任务、物料变更申请、重新报价、子 BOM 关系）都不同
    expect([1094864717, 1094864718, 1094864719, 1094864720]).not.toContain(MATERIAL_IMPORT_LOCK_CLASS_ID)

    // 数据库的咨询锁只收整数：把文字键直接当参数传，类型检查与替身都看不出来，执行时才报 22P02
    // （2026-12-19 迁移演练里重跑 seed:demo 时撞到过）。两个入口里不许再出现「单参数的 pg_advisory_lock」
    expect(MATERIAL_IMPORT_LOCK).toMatch(/^[a-z-]+$/)
    for (const file of ['src/modules/conversion/services/imports/materials.ts', 'scripts/lib/materialsImport.ts']) {
      expect(readFileSync(path.resolve(process.cwd(), file), 'utf8')).not.toContain('pg_advisory_lock($1)')
    }
  })
})

describe('物料库（清单第 205 节）：导入写进哪一个库、编码怎么定', () => {
  // 账号自己整理的物料表：通用列名（中英都行），编号是账号自己的
  const ownWorkbook = async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'autobom-own-library-'))
    const file = path.join(dir, 'materials.xlsx')
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('Materials')
    sheet.addRow(['Material Code', 'Name', 'Category', 'MPN', 'Package', 'Resistance', 'Tolerance'])
    sheet.addRow(['R-0402-102', '贴片电阻 1kΩ', '电阻', 'RC0402JR-071KL', '0402', '1kΩ', '5%'])
    sheet.addRow(['R-0402-103', '贴片电阻 10kΩ', '电阻', 'RC0402JR-0710KL', '0402', '10kΩ', '5%'])
    await workbook.xlsx.writeFile(file)
    return { dir, file }
  }

  it('自建库保留工作簿里的编号，不换成 AB 编号', async () => {
    const { dir, file } = await ownWorkbook()
    try {
      const { records, staging } = await readMaterialSource(file, { codeMode: 'own' })
      expect(records.map((record) => record.materialCode)).toEqual(['R-0402-102', 'R-0402-103'])
      // 通用列名读得出来
      expect(records[0]).toMatchObject({ normalizedName: '贴片电阻 1kΩ', category: '电阻', manufacturerPN: 'RC0402JR-071KL', defaultPackage: '0402' })
      expect(records[0].parameters).toMatchObject({ resistance: '1kΩ', tolerance: '5%', package: '0402' })
      expect(staging.map((row) => row.validationStatus)).toEqual(['valid', 'valid'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('系统库照旧按规则换 AB 编号（纯数字左补零），通用列名同样认', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'autobom-system-library-'))
    const file = path.join(dir, 'materials.xlsx')
    try {
      const workbook = new ExcelJS.Workbook()
      const sheet = workbook.addWorksheet('Materials')
      sheet.addRow(['MaterialCode', 'Name', 'Capacitance', 'Voltage'])
      sheet.addRow(['1712', '贴片电容', '100nF', '50V'])
      await workbook.xlsx.writeFile(file)
      const { records } = await readMaterialSource(file)
      expect(records[0]).toMatchObject({ materialCode: 'AB00000001712', legacyCode: '1712' })
      expect(records[0].parameters).toMatchObject({ capacitance: '100nF', voltage: '50V' })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('自建库不分顺序号、不做撞号核对：不查库，编码就是原编号，全部行都可以写', async () => {
    const record = (legacyCode: string): MaterialRecord => ({
      materialCode: legacyCode,
      legacyCode,
      normalizedName: `${legacyCode} 的名称`,
      lifecycleStatus: 'active',
      processingFeeCode: { raw: '', key: '' },
      parameters: { extraParameters: {} },
    })
    const records = [record('90000000001'), record('R-1')]
    const staging: MaterialStagingRecord[] = records.map((item, index) => ({
      rowNo: index + 2,
      rawPayload: {},
      normalizedPayload: { ...item, materialCode: '' },
      validationStatus: 'valid',
      validationErrors: [],
      dedupeKey: item.legacyCode,
    }))
    // 这个编号在系统库里是顺序号的形状：自建库不去撞它
    const client = { query: vi.fn(async () => ({ rows: [] })) }

    const writable = await assignMaterialCodes(client as unknown as Pick<Client, 'query'>, records, staging, { libraryId: 'lib-own', codeMode: 'own' })

    expect(client.query).not.toHaveBeenCalled()
    expect(writable.map((item) => item.materialCode)).toEqual(['90000000001', 'R-1'])
    expect(staging.map((row) => (row.normalizedPayload as { materialCode: string }).materialCode)).toEqual(['90000000001', 'R-1'])
  })

  it('系统库的顺序号与撞号核对只对着系统库这一个库查', async () => {
    const record: MaterialRecord = { materialCode: '', legacyCode: 'M-001', normalizedName: '名称', lifecycleStatus: 'active', processingFeeCode: { raw: '', key: '' }, parameters: { extraParameters: {} } }
    const client = { query: vi.fn(async (_text?: string, _values?: unknown[]) => ({ rows: [] })) }
    await assignMaterialCodes(client as unknown as Pick<Client, 'query'>, [record], [], { libraryId: SYSTEM_MATERIAL_LIBRARY_ID })
    const calls = client.query.mock.calls as Array<[string, unknown[]]>
    // 认领查询与起点查询都带着库
    // 认领查询、起点查询、库内撞号核对三处都带着库
    expect(calls.map(([sql, values]) => [/and library_id = /.test(sql), values.at(-1)])).toEqual([
      [true, SYSTEM_MATERIAL_LIBRARY_ID],
      [true, SYSTEM_MATERIAL_LIBRARY_ID],
      [true, SYSTEM_MATERIAL_LIBRARY_ID],
    ])
  })

  it('自建库写库时带库、不记原编号；暂存行也带着库', async () => {
    const calls: Array<{ sql: string; values: unknown[] }> = []
    const query = vi.fn(async (text: string, values?: unknown[]) => {
      calls.push({ sql: text, values: values ?? [] })
      if (/insert into materials/i.test(text)) return { rows: [{ id: 'id-1', material_code: 'R-1' }] }
      return { rows: [] }
    })
    const client = { query } as unknown as Client
    const record: MaterialRecord = {
      materialCode: 'R-1',
      legacyCode: 'R-1',
      normalizedName: '名称',
      manufacturerPN: 'PN-1',
      lifecycleStatus: 'active',
      processingFeeCode: { raw: '', key: '' },
      parameters: { extraParameters: {} },
    }

    await upsertMaterialsWithParams(client, [record], 'job-id', { libraryId: 'lib-own', codeMode: 'own' })

    const insert = calls.find((call) => /insert into materials/i.test(call.sql))
    // 21 个业务值之后的第 22 个是库（created_at / updated_at 在 SQL 里写死，不占参数）
    expect(insert?.values).toHaveLength(22)
    expect(insert?.values.at(-1)).toBe('lib-own')
    expect(insert?.values[1]).toBeNull()
    const aliasInsert = calls.find((call) => /insert into material_aliases/i.test(call.sql))
    expect(aliasInsert?.values.at(-1)).toBe('lib-own')
    expect(insert?.sql).toContain('on conflict (library_id, material_code) do update')
    const parameterInsert = calls.find((call) => /insert into material_parameters/i.test(call.sql))
    expect(parameterInsert?.values.at(-1)).toBe('lib-own')

    const stagingQuery = vi.fn().mockResolvedValue({ rows: [] })
    await insertMaterialStagingRows({ query: stagingQuery } as unknown as Client, [{
      rowNo: 2, rawPayload: {}, normalizedPayload: {}, validationStatus: 'valid', validationErrors: [], dedupeKey: 'R-1',
    }], 'job-id', 'file-id', 'lib-own')
    expect(stagingQuery.mock.calls[0][0]).toContain('library_id')
    expect(stagingQuery.mock.calls[0][1].at(-1)).toBe('lib-own')
  })

  it('锁按物料库分开：往私有库里导入与系统库的导入互不等待', async () => {
    const client = { query: vi.fn(async (_text: string, _values: unknown[]) => ({ rows: [] })) }
    await lockMaterialImport(client as unknown as Pick<Client, 'query'>, 'lib-own')
    await lockMaterialImport(client as unknown as Pick<Client, 'query'>, SYSTEM_MATERIAL_LIBRARY_ID)
    const keys = client.query.mock.calls.map((call) => call[1][1])
    expect(keys[0]).toBe(`${MATERIAL_IMPORT_LOCK}:lib-own`)
    expect(keys[1]).toBe(MATERIAL_IMPORT_LOCK)
  })
})
