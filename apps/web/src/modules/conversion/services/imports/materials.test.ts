import { readFileSync } from 'fs'
import { mkdtemp, rm } from 'fs/promises'
import os from 'os'
import path from 'path'

import { abMaterialCodeOf, generateBaselineFeeList, sequentialAbMaterialCode } from '@autobom/core'
import ExcelJS from 'exceljs'
import type { Client } from 'pg'
import { describe, expect, it, vi } from 'vitest'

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
    // 每条参数记录 11 个值：物料、分类、封装、封装键、容量、阻值、公差、电压、功率、电感、温度；扩展参数在第 12 个
    expect(insert?.values).toHaveLength(4 * 12)
    const keys = insert?.values.filter((_, index) => index % 12 === 3)
    expect(keys).toEqual(['SOD323', 'SOD323', '', '0603'])
    const packages = insert?.values.filter((_, index) => index % 12 === 2)
    expect(packages).toEqual(['SOD-323', ' sod323 ', undefined, '0603_06'])
    // upsert 写 legacy_code，冲突时保留库里已有的原编号
    const materialsInsert = calls.find((call) => /insert into materials/i.test(call.sql))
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
    // 每条物料 21 个值：第 12 个起依次是工序类别、封装族、代码原文、代码键、总成本、采购成本、拆分口径、清单版本、基线规则、基线加工费
    expect(materialsInsert?.values).toHaveLength(4 * 21)
    expect(materialsInsert?.values.filter((_, index) => index % 21 === 11)).toEqual(['smt', 'smt', 'smt', 'smt'])
    expect(materialsInsert?.values.filter((_, index) => index % 21 === 12)).toEqual(['0603', '0603', '0603', '0603'])
    expect(materialsInsert?.values.filter((_, index) => index % 21 === 15)).toEqual([0.45, 0.45, 0.45, 0.45])
    expect(materialsInsert?.values.filter((_, index) => index % 21 === 16)).toEqual([0.35, 0.35, 0.35, 0.35])
    expect(materialsInsert?.values.filter((_, index) => index % 21 === 17)).toEqual(['split', 'split', 'split', 'split'])
    // 拆分依据的留痕（评审 P2-3）：清单版本、按哪条基线拆的与基线加工费随行写入
    expect(materialsInsert?.values.filter((_, index) => index % 21 === 18)).toEqual(['generated-1', 'generated-1', 'generated-1', 'generated-1'])
    expect(materialsInsert?.values.filter((_, index) => index % 21 === 19)).toEqual(['smt-0603', 'smt-0603', 'smt-0603', 'smt-0603'])
    expect(materialsInsert?.values.filter((_, index) => index % 21 === 20)).toEqual([0.1, 0.1, 0.1, 0.1])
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
