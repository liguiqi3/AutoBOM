import type { Client } from 'pg'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { generateBaselineFeeList } from '@autobom/core'

import {
  backfillMaterialCosts,
  MATERIAL_COST_BACKFILL_LOCK,
  MATERIAL_COST_BACKFILL_LOCK_CLASS_ID,
  materialCostBackfillRowOf,
} from './materialCostBackfill'

// 接缝（materialFees）整模块打替身：替身让「清单已发布」的重拆口径也能在单测里走到，
// 不依赖真实库里的现行版本。接缝抛错的兜底分支在 materialFees.test.ts 里经注入的替身真正覆盖
// （在替身连接上拦表抛错的写法走不到真查询，是死路）。
const seam = vi.hoisted(() => ({
  loadProcessingFeeListForImport: vi.fn(),
  registerSeenFeeCodes: vi.fn(),
}))
vi.mock('./materialFees', () => seam)

describe('存量物料的成本回填：一行的三格 → 物料新列', () => {
  it('有三格的行按核心包归一与拆分：工序、封装族、代码原文与键、总成本与采购成本，拆分依据留痕', () => {
    const fees = generateBaselineFeeList()
    const row = materialCostBackfillRowOf(
      '00000000-0000-0000-0000-000000000001',
      'SOD-323',
      {
        '安装方式(第二页)': '机插',
        '加工费用代码(第二页)': ' smt_0603 ',
        '总成本': 0.5,
      },
      fees,
    )
    // 加工费用代码里的工序与封装最贴近本意：机插的料按 SMT-0603 拆（代码优先于安装方式，核心包的口径）
    expect(row.processCategory).toBe('mi')
    expect(row.packageFamily).toBe('SOD')
    expect(row.processingFeeCodeRaw).toBe('smt_0603')
    expect(row.processingFeeCodeKey).toBe('SMT-0603')
    expect(row.libraryTotalCost).toBe(0.5)
    expect(row.purchaseCost).toBe(0.4)
    expect(row.costBasis).toBe('split')
    // 拆分依据留痕（与导入 splitMaterialCosts 同一口径）：用了哪一版清单、按哪条基线（规则 ID 与基线加工费）
    expect(row.costRuleVersion).toBe(fees.version)
    expect(typeof row.costSplitRuleId).toBe('string')
    expect(row.costSplitFee).toBe(0.1)
    // 千分位逗号的文本格与数字格同等待遇（shared 的同一份读法）
    const commaCell = materialCostBackfillRowOf('id-0', null, { '总成本': '1,234.56' }, null)
    expect(commaCell.libraryTotalCost).toBe(1234.56)
    expect(commaCell.costBasis).toBe('no-rule')
  })

  it('没有规则清单按 no-rule 拆（采购成本先按总成本记）；总成本是占位或没有三格的行两项都空', () => {
    const withoutRules = materialCostBackfillRowOf('id-1', '0603', { '总成本': 0.5 }, null)
    expect(withoutRules.costBasis).toBe('no-rule')
    expect(withoutRules.purchaseCost).toBe(0.5)
    expect(withoutRules.processingFeeCodeKey).toBe('')
    // 清单版本没有可记的（还没有发布过规则库）
    expect(withoutRules.costRuleVersion).toBeNull()
    expect(withoutRules.costSplitRuleId).toBeNull()

    const placeholder = materialCostBackfillRowOf('id-2', null, { '总成本': 1234567 }, generateBaselineFeeList())
    expect(placeholder.costBasis).toBe('placeholder')
    expect(placeholder.purchaseCost).toBeNull()
    // 占位与无总成本的行没有真的用规则，不记清单版本
    expect(placeholder.costRuleVersion).toBeNull()

    const empty = materialCostBackfillRowOf('id-3', null, { '品牌/规格': '某品牌' }, generateBaselineFeeList())
    expect(empty.costBasis).toBe('none')
    expect(empty.purchaseCost).toBeNull()
    expect(empty.libraryTotalCost).toBeNull()
    expect(empty.processCategory).toBe('unknown')
    expect(empty.packageFamily).toBe('')
    expect(empty.costRuleVersion).toBeNull()

    // 坏值（带字的写法）与占位同等待遇
    const broken = materialCostBackfillRowOf('id-4', null, { '总成本': '0.35元' }, null)
    expect(broken.libraryTotalCost).toBeNull()
    expect(broken.costBasis).toBe('none')
  })
})

describe('存量物料的成本回填：分批、锁与上限（替身连接）', () => {
  const UUID = '00000000-0000-0000-0000-00000000000a'
  const rowWithCells = {
    id: UUID,
    previous_basis: null,
    default_package: '0603',
    extra_parameters: { '安装方式(第二页)': '贴片', '加工费用代码(第二页)': 'SMT-0603', '总成本': 0.5 },
  }

  beforeEach(() => {
    seam.loadProcessingFeeListForImport.mockReset().mockResolvedValue(null)
    seam.registerSeenFeeCodes.mockReset().mockResolvedValue(undefined)
  })

  it('取锁、分批读写、扫完就停；update 用绑定参数并只改符合条件的行（首次回填，或清单换版后的 no-rule）', async () => {
    let selects = 0
    const updates: Array<{ text: string; values: unknown[] }> = []
    const query = vi.fn(async (text: string, _values?: unknown[]) => {
      if (/pg_advisory_lock/.test(text) || /pg_advisory_unlock/.test(text)) return { rows: [] }
      if (/select m\.id/.test(text)) {
        selects += 1
        return selects === 1 ? { rows: [rowWithCells] } : { rows: [] }
      }
      if (/update materials/.test(text)) {
        updates.push({ text, values: _values ?? [] })
        return { rowCount: 1 }
      }
      if (/count\(\*\)/.test(text)) return { rows: [{ count: '0' }] }
      return { rows: [] }
    })
    const result = await backfillMaterialCosts({ client: { query } as unknown as Pick<Client, 'query'> })

    expect(result).toMatchObject({
      scanned: 1,
      updated: 1,
      firstFill: 1,
      noRuleResplit: 0,
      // 第二轮查不到还符合条件的行（上一轮已写回）就停，停的那轮不计入 rounds
      rounds: 1,
      roundsCapped: false,
      remaining: 0,
      feeListVersion: null,
    })
    // 锁取在「类号 + 键的哈希」上，类号与已在用的几把都不同
    const lockCalls = query.mock.calls.filter(([text]) => /pg_advisory_lock/.test(String(text)))
    expect(lockCalls[0]?.[1]).toEqual([MATERIAL_COST_BACKFILL_LOCK_CLASS_ID, MATERIAL_COST_BACKFILL_LOCK])
    expect(MATERIAL_COST_BACKFILL_LOCK).toMatch(/^[a-z-]+$/)
    expect([1094864717, 1094864718, 1094864719, 1094864720, 1094864721]).not.toContain(MATERIAL_COST_BACKFILL_LOCK_CLASS_ID)
    // 批大小与清单版本走绑定参数；update 的 JSON 也走绑定参数，查询与更新的筛选是同一条件
    expect(query.mock.calls.find(([text]) => /limit \$1::int/.test(String(text)))?.[1]).toEqual([500, null])
    const selectText = String(query.mock.calls.find(([text]) => /select m\.id/.test(text))?.[0])
    expect(selectText).toContain('m.cost_basis is null')
    expect(selectText).toContain("m.cost_basis = 'no-rule' and m.cost_rule_version is distinct from $2::text")
    expect(updates).toHaveLength(1)
    expect(updates[0].text).toContain('jsonb_to_recordset($1::jsonb)')
    expect(updates[0].text).toContain('m.cost_basis is null')
    expect(updates[0].text).toContain("m.cost_basis = 'no-rule' and m.cost_rule_version is distinct from $2::text")
    // JSON 的键是蛇形，与 recordset 的列名一一对应；接缝还是占位（没有规则清单）→ 行按 no-rule 拆，
    // 清单版本与基线没有可记的
    const payload = JSON.parse(updates[0].values[0] as string) as Array<Record<string, unknown>>
    expect(payload).toHaveLength(1)
    expect(payload[0]).toMatchObject({
      id: UUID,
      process_category: 'smt',
      package_family: '0603',
      processing_fee_code_key: 'SMT-0603',
      library_total_cost: 0.5,
      purchase_cost: 0.5,
      cost_basis: 'no-rule',
      cost_rule_version: null,
      cost_split_rule_id: null,
      cost_split_fee: null,
    })
  })

  it('每轮有上限：扫不完就停（roundsCapped），剩下的行等下一次调用', async () => {
    const query = vi.fn(async (text: string, _values?: unknown[]) => {
      if (/pg_advisory_lock/.test(text) || /pg_advisory_unlock/.test(text)) return { rows: [] }
      if (/select m\.id/.test(text)) return { rows: [rowWithCells] }
      if (/update materials/.test(text)) return { rowCount: 1 }
      if (/count\(\*\)/.test(text)) return { rows: [{ count: '7' }] }
      return { rows: [] }
    })
    // 替身不管写没写进：select 永远回同一行，没有上限就会一直扫
    const result = await backfillMaterialCosts({ client: { query } as unknown as Pick<Client, 'query'>, maxRounds: 3 })
    expect(result).toMatchObject({ scanned: 3, updated: 3, firstFill: 3, noRuleResplit: 0, rounds: 3, roundsCapped: true, remaining: 7 })
  })

  it('规则清单取不到（接缝回 null）：没有三格的行记成 none、两项都空', async () => {
    const query = vi.fn(async (text: string, _values?: unknown[]) => {
      if (/pg_advisory_lock/.test(text) || /pg_advisory_unlock/.test(text)) return { rows: [] }
      if (/select m\.id/.test(text)) {
        return { rows: [{ id: UUID, previous_basis: null, default_package: null, extra_parameters: {} }] }
      }
      if (/update materials/.test(text)) return { rowCount: 1 }
      if (/count\(\*\)/.test(text)) return { rows: [{ count: '0' }] }
      return { rows: [] }
    })
    const result = await backfillMaterialCosts({ client: { query } as unknown as Pick<Client, 'query'> })
    expect(result.feeListVersion).toBeNull()
    const update = query.mock.calls.find(([text]) => /update materials/.test(String(text)))
    const payload = JSON.parse(String((update?.[1] as unknown[])?.[0])) as Array<Record<string, unknown>>
    expect(payload[0]).toMatchObject({ cost_basis: 'none', purchase_cost: null })
  })

  it('发布规则清单后重拆 no-rule 的行：按现行清单拆开，依据（清单版本、基线规则、基线加工费）写回行上', async () => {
    const fees = generateBaselineFeeList()
    seam.loadProcessingFeeListForImport.mockResolvedValue(fees)
    // 还没有规则库时导入/回填的行：口径 no-rule、采购成本先按总成本记、版本空
    const staleNoRule = {
      id: UUID,
      previous_basis: 'no-rule',
      default_package: '0603',
      extra_parameters: { '安装方式(第二页)': '贴片', '加工费用代码(第二页)': 'SMT-0603', '总成本': 0.5 },
    }
    const updates: Array<{ text: string; values: unknown[] }> = []
    // 替身按真库的行军模拟：写回之后这一行不再符合筛选条件，下一轮查空就停
    let written = false
    const query = vi.fn(async (text: string, _values?: unknown[]) => {
      if (/pg_advisory_lock/.test(text) || /pg_advisory_unlock/.test(text)) return { rows: [] }
      if (/select m\.id/.test(text)) return written ? { rows: [] } : { rows: [staleNoRule] }
      if (/update materials/.test(text)) {
        updates.push({ text, values: _values ?? [] })
        written = true
        return { rowCount: 1 }
      }
      if (/count\(\*\)/.test(text)) return { rows: [{ count: '0' }] }
      return { rows: [] }
    })
    const result = await backfillMaterialCosts({ client: { query } as unknown as Pick<Client, 'query'> })

    // 查询与更新都把现行清单版本当第二个参数带上（「上次的版本与本次不同才重拆」按它比对）
    expect(result).toMatchObject({ scanned: 1, updated: 1, firstFill: 0, noRuleResplit: 1, rounds: 1, remaining: 0, feeListVersion: fees.version })
    expect(query.mock.calls.find(([text]) => /limit \$1::int/.test(String(text)))?.[1]).toEqual([500, fees.version])
    const payload = JSON.parse(updates[0].values[0] as string) as Array<Record<string, unknown>>
    // 代码 SMT-0603 → 贴片 + 尺寸码 0603 的基线 0.1：拆开（采购成本 0.4），依据留痕
    expect(payload[0]).toMatchObject({ cost_basis: 'split', purchase_cost: 0.4, cost_rule_version: fees.version })
    expect(typeof payload[0].cost_split_rule_id).toBe('string')
    expect(payload[0].cost_split_fee).toBe(0.1)
  })

  it('同一版清单第二遍不再动；split 等其它口径的行不被重算', async () => {
    const fees = generateBaselineFeeList()
    seam.loadProcessingFeeListForImport.mockResolvedValue(fees)
    const cells = { '安装方式(第二页)': '贴片', '加工费用代码(第二页)': 'SMT-0603', '总成本': 0.5 }
    // 替身「库」按 SQL 的同一条件筛行：口径 split / placeholder / none 的行、上次版本与本次相同的 no-rule 行都不返回；
    // 更新把口径与版本写回行上，用来模拟第一遍之后的库
    const rows = [
      { id: '00000000-0000-0000-0000-00000000000b', basis: 'split', version: fees.version, touched: 0 },
      { id: '00000000-0000-0000-0000-00000000000c', basis: 'no-rule', version: fees.version, touched: 0 },
      { id: '00000000-0000-0000-0000-00000000000d', basis: 'no-rule', version: 'v0-old', touched: 0 },
      { id: '00000000-0000-0000-0000-00000000000e', basis: null, version: null, touched: 0 },
    ]
    const currentVersion = fees.version
    const matches = (row: { basis: string | null; version: string | null }) =>
      row.basis === null || (currentVersion !== null && row.basis === 'no-rule' && row.version !== currentVersion)
    const query = vi.fn(async (text: string, _values?: unknown[]) => {
      if (/pg_advisory_lock/.test(text) || /pg_advisory_unlock/.test(text)) return { rows: [] }
      if (/select m\.id/.test(text)) {
        return {
          rows: rows
            .filter(matches)
            .map((row) => ({ id: row.id, previous_basis: row.basis, default_package: '0603', extra_parameters: cells })),
        }
      }
      if (/update materials/.test(text)) {
        const payload = JSON.parse(String((_values ?? [])[0])) as Array<{ id: string; cost_basis: string; cost_rule_version: string | null }>
        for (const entry of payload) {
          const row = rows.find((candidate) => candidate.id === entry.id)
          if (!row) continue
          row.basis = entry.cost_basis
          row.version = entry.cost_rule_version
          row.touched += 1
        }
        return { rowCount: payload.length }
      }
      if (/count\(\*\)/.test(text)) return { rows: [{ count: String(rows.filter(matches).length) }] }
      return { rows: [] }
    })

    // 第一遍：只处理换版的 no-rule 行（d）与首次回填的行（e）
    const first = await backfillMaterialCosts({ client: { query } as unknown as Pick<Client, 'query'> })
    expect(first).toMatchObject({ scanned: 2, updated: 2, firstFill: 1, noRuleResplit: 1, rounds: 1, remaining: 0, feeListVersion: fees.version })
    // split 行（b）与同版本的 no-rule 行（c）没被碰过
    expect(rows.map((row) => row.touched)).toEqual([0, 0, 1, 1])
    expect(rows[2]).toMatchObject({ basis: 'split' })

    // 第二遍（同一版清单）：什么都没有可处理的
    const second = await backfillMaterialCosts({ client: { query } as unknown as Pick<Client, 'query'> })
    expect(second).toMatchObject({ scanned: 0, updated: 0, firstFill: 0, noRuleResplit: 0, rounds: 0, remaining: 0 })
    expect(rows.map((row) => row.touched)).toEqual([0, 0, 1, 1])
  })
})
