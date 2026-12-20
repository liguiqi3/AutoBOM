// @vitest-environment node
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import ExcelJS from 'exceljs'
import { splitTotalCost } from '@autobom/core'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { backfillMaterialCosts } from '@/modules/conversion'
import { createBomConversionExport } from '@/modules/bom'
import { getActiveFeeList } from '@/modules/processingFee'

import { importMaterialsFromCli } from '../../scripts/lib/materialsImport'

// 物料侧的加工费与成本（第 197 节 A 路，真库）：带三列的工作簿导入后物料上有字段，拆分口径跟现行规则库走
// （没有现行版本 → no-rule，采购成本先按总成本记；有 → 按基线拆开），断言按跑的那一刻的现行库现算——
// 共享的集成库里加工费用例可能已经 seed 了现行版本，两种状态都要成立；
// 传统 30 列导出的「总成本」是物料库原值、「加工费用代码」是原编号（不是候选名次）；回填把存量行的参数 JSON 三格
// 搬到字段上，第二遍不再动已经回填过的行。导出走真实 Payload 与真库，对象存储打桩（本用例不测存储）。
// 用例在开发库的一次性副本上跑：回填会扫整个副本（副本上的存量物料也一起被回填，只写它们的成本列），
// 收尾只按本用例的标记与记下的 ID 清理自己的数据——不按前缀清存量物料
vi.mock('@/lib/storage/objectStorage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/storage/objectStorage')>()),
  putObject: vi.fn(async () => ({ filename: 'stored.xlsx', size: 128, sha256: 'abc', storageKey: `export/${Date.now().toString(36)}-fee.xlsx`, bucket: 'autobom' })),
}))

describe('物料侧的加工费与成本', () => {
  const marker = `int-feecost-${Date.now().toString(36)}`
  const codePrefix = `${Date.now()}${Math.floor(Math.random() * 9)}`.slice(-10)
  // 三行物料的原编号：两行纯数字换 AB 编号，一行带字母分顺序号
  const digit1 = `${codePrefix}1`
  const digit3 = `${codePrefix}3`
  const legacyLettered = `${marker}-M2`
  // 回填用的存量行：原文就是 AB 编号的写法，不在顺序号区间（AB9 开头）里
  const literalAbCode = `AB7${codePrefix}`
  let payload: Payload
  let dir = ''
  let materialsFile = ''
  const hashes: string[] = []
  const jobIds: string[] = []
  let storedFileId = ''
  let legacyRowId = ''
  let backfillUpdatedAt: Date | null = null

  const writeMaterials = async (file: string, rows: string[][]) => {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('物料库')
    sheet.addRow(['物料编号', '物料名称(第二页)', '制造商零件编号', '封装描述(第二页)', '安装方式(第二页)', '加工费用代码(第二页)', '总成本'])
    rows.forEach((row) => sheet.addRow(row))
    await workbook.xlsx.writeFile(file)
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    dir = await mkdtemp(path.join(tmpdir(), 'autobom-material-feecost-'))
    materialsFile = path.join(dir, 'materials.xlsx')
    await writeMaterials(materialsFile, [
      [digit1, '贴片电阻', `${marker}-PN-1`, '0603_06', '贴片', ' smt_0603 ', '0.45'],
      [legacyLettered, '机插二极管', `${marker}-PN-2`, 'SOT-23', '机插', 'MI-SOT23', '1.2'],
      [digit3, '没有三列的料', `${marker}-PN-3`, '', '', '', ''],
    ])
    hashes.push(createHash('sha256').update(await readFile(materialsFile)).digest('hex'))
  })

  afterAll(async () => {
    // 只清理本用例造出来的数据：导入任务与暂存、物料（原编号带本用例的标记或编号是本用例的 AB7 编号）、
    // 导出落的 stored-files、审计。回填在存量物料上写的成本列不回滚（副本用完即删，不动开发库）
    const client = await getDbPool().connect()
    try {
      await client.query('begin')
      const targets = (
        await client.query<{ id: string }>(
          `SELECT id FROM materials WHERE legacy_code = ANY($1::text[]) OR material_code = $2
           UNION SELECT $3::uuid`,
          [[digit1, digit3, legacyLettered], literalAbCode, legacyRowId || '00000000-0000-0000-0000-000000000000'],
        )
      ).rows.map((row) => row.id)
      await client.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [targets])
      await client.query('DELETE FROM material_aliases WHERE material_id = ANY($1::uuid[])', [targets])
      await client.query('DELETE FROM material_parameters WHERE material_id = ANY($1::uuid[])', [targets])
      await client.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [targets])
      await client.query('DELETE FROM staging_material_records WHERE import_job_id = ANY($1::uuid[])', [jobIds])
      await client.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [storedFileId ? [storedFileId] : []])
      await client.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [jobIds])
      await client.query('commit')
    } catch (error) {
      await client.query('rollback')
      throw error
    } finally {
      client.release()
    }
    await rm(dir, { recursive: true, force: true })
  })

  const costRowOf = async (legacy: string) => {
    const found = await getDbPool().query<Record<string, unknown>>(
      `SELECT id, material_code, legacy_code, process_category, package_family,
              processing_fee_code_raw, processing_fee_code_key, library_total_cost, purchase_cost, cost_basis,
              cost_rule_version, cost_split_rule_id, cost_split_fee
         FROM materials WHERE legacy_code = $1`,
      [legacy],
    )
    return found.rows[0]
  }

  it('导入带三列的工作簿：物料上有工序、封装族、代码原文与键、总成本，拆分口径跟现行规则库走', async () => {
    const result = await importMaterialsFromCli(materialsFile, 'pg-upsert')
    jobIds.push(result.importJob)
    expect(result).toMatchObject({ committed: 3, total: 3 })

    const digit = await costRowOf(digit1)
    expect(digit.material_code).toBe(`AB${digit1.padStart(11, '0')}`)
    expect(digit).toMatchObject({
      // 安装方式归一成贴片、封装 0603_06 吞掉厚度码是尺寸码 0603、代码原文与键照录
      process_category: 'smt',
      package_family: '0603',
      processing_fee_code_raw: 'smt_0603',
      processing_fee_code_key: 'SMT-0603',
      library_total_cost: '0.45',
    })
    // 拆分口径以行上写下的版本为准（并行的加工费用例可能正好 seed 或清走现行版本）：
    // 版本空是 no-rule（采购成本先按总成本记）；有版本就是按基线拆开，采购成本 + 基线加工费 = 总成本
    const expectSplitOf = (row: Record<string, unknown>, total: number) => {
      if (row.cost_rule_version === null) {
        expect(row).toMatchObject({ purchase_cost: String(total), cost_basis: 'no-rule', cost_split_rule_id: null, cost_split_fee: null })
      } else {
        const fee = Number(row.cost_split_fee)
        expect(row.cost_basis).toBe('split')
        expect(row.cost_split_rule_id).toBeTruthy()
        expect(Number(row.purchase_cost)).toBe(splitTotalCost(total, fee).purchaseCost)
        expect(fee).toBeGreaterThan(0)
      }
    }
    expectSplitOf(digit, 0.45)

    const lettered = await costRowOf(legacyLettered)
    expect(lettered).toMatchObject({
      process_category: 'mi',
      package_family: 'SOT',
      processing_fee_code_raw: 'MI-SOT23',
      processing_fee_code_key: 'MI-SOT23',
      library_total_cost: '1.2',
    })
    expectSplitOf(lettered, 1.2)

    // 没有三列的行：unknown、空族、没有总成本，口径 none（两项都空）
    const empty = await costRowOf(digit3)
    expect(empty).toMatchObject({
      process_category: 'unknown',
      package_family: '',
      processing_fee_code_raw: '',
      processing_fee_code_key: '',
      library_total_cost: null,
      purchase_cost: null,
      cost_basis: 'none',
    })

    // 暂存的归一化载荷多出这几项（安装方式原文也在）
    const staging = await getDbPool().query<{ normalized_payload: Record<string, unknown> }>(
      'SELECT normalized_payload FROM staging_material_records WHERE import_job_id = $1 AND validation_status = $2 ORDER BY row_no LIMIT 1',
      [result.importJob, 'committed'],
    )
    expect(staging.rows[0]?.normalized_payload).toMatchObject({ installation: '贴片', processCategory: 'smt', libraryTotalCost: 0.45 })
  }, 30_000)

  it('重复导入同一份：不产生新物料，成本字段不变', async () => {
    const snapshot = async () => {
      const found = await getDbPool().query(
        'SELECT material_code, process_category, package_family, processing_fee_code_key, library_total_cost, purchase_cost, cost_basis FROM materials WHERE legacy_code = ANY($1::text[]) ORDER BY material_code',
        [[digit1, digit3, legacyLettered]],
      )
      return found.rows
    }
    const before = await snapshot()
    expect(before).toHaveLength(3)
    hashes.push(createHash('sha256').update(await readFile(materialsFile)).digest('hex'))
    const result = await importMaterialsFromCli(materialsFile, 'pg-upsert')
    jobIds.push(result.importJob)
    expect(result).toMatchObject({ committed: 3, total: 3 })
    expect(await snapshot()).toEqual(before)
  }, 30_000)

  it('传统 30 列导出：「总成本」是物料库原值、「加工费用代码」是原编号，不再写候选名次', async () => {
    const digit = await costRowOf(digit1)
    const stored = await createBomConversionExport(payload, {
      bomFile: { id: 'int-fee-bom', versionLabel: `${marker}.xlsx` },
      rows: [{ id: 'r1', rowNo: 1, description: `${marker} 的描述`, currentStatus: 'confirmed' }],
      candidatesByRow: new Map([['r1', [{ material: String(digit.id), rank: 4, score: 1, matchSource: 'pn' }]]]),
      customerName: marker,
    })
    storedFileId = String(stored.id)
    const buffer = (vi.mocked((await import('@/lib/storage/objectStorage')).putObject).mock.calls.at(-1)?.[0] as { buffer: Buffer }).buffer
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(buffer)
    const sheet = workbook.getWorksheet('BOM转化结果')
    if (!sheet) throw new Error('导出里没有 BOM转化结果 页')
    const values = (sheet.getRow(4).values as unknown[]).slice(1)
    // 行 2 基础行、行 3 来源标记行、行 4 候选行：物料编码、总成本（原值 0.45，不是名次 4）、加工费用代码（原文）
    expect(values[14]).toBe(`AB${digit1.padStart(11, '0')}`)
    expect(values[22]).toBe(0.45)
    expect(values[25]).toBe('smt_0603')
  }, 30_000)

  it('成本回填：存量行的参数 JSON 三格搬到物料字段；再跑一遍不重复改', async () => {
    // 造一只带参数 JSON 的存量物料（没有 cost_basis，回到「升级前」的样子）
    const inserted = await getDbPool().query<{ id: string }>(
      `INSERT INTO materials (material_code, legacy_code, normalized_name, default_package, lifecycle_status, is_active, library_order, created_at, updated_at)
       VALUES ($1, $1, $2, 'M4', 'active', true, 1, now(), now()) RETURNING id`,
      [literalAbCode, `${marker} 回填探针`],
    )
    legacyRowId = inserted.rows[0].id
    await getDbPool().query(
      `INSERT INTO material_parameters (material_id, category, package, package_key, extra_parameters, created_at, updated_at)
       VALUES ($1, '铆钉件', 'M4', 'M4', $2::jsonb, now(), now())`,
      [legacyRowId, JSON.stringify({ '安装方式(第二页)': '铆钉', '加工费用代码(第二页)': 'RIVET-M4', '总成本': '3.5', '品牌/规格': `${marker} 品牌` })],
    )

    // 第一遍：副本上的存量物料一起回填（写完即标 cost_basis，幂等），扫完为止。
    // 拆分口径跟着回填那一刻的现行规则库走——并行的加工费用例可能正好 seed 或清走现行版本，
    // 所以以行上写下的版本为准：版本空是 no-rule（采购成本先按总成本记）；有版本就是按铆钉的基线拆开，
    // 采购成本 + 基线加工费 = 总成本，拆分依据留痕（规则条目 id）也写上
    const activeBefore = await getActiveFeeList(payload)
    const first = await backfillMaterialCosts({ batchSize: 5000, maxRounds: 40 })
    expect(first.remaining).toBe(0)
    const activeAfter = await getActiveFeeList(payload)
    expect([activeBefore?.list.version ?? null, activeAfter?.list.version ?? null]).toContain(first.feeListVersion)
    const row = await getDbPool().query<Record<string, unknown>>(
      `SELECT process_category, package_family, processing_fee_code_raw, processing_fee_code_key,
              library_total_cost, purchase_cost, cost_basis, cost_rule_version, cost_split_rule_id, cost_split_fee, updated_at
         FROM materials WHERE id = $1`,
      [legacyRowId],
    )
    const written = row.rows[0]
    expect([activeBefore?.list.version ?? null, activeAfter?.list.version ?? null]).toContain(written.cost_rule_version)
    if (written.cost_rule_version === null) {
      expect(written).toMatchObject({
        process_category: 'rivet',
        package_family: '',
        processing_fee_code_raw: 'RIVET-M4',
        processing_fee_code_key: 'RIVET-M4',
        library_total_cost: '3.5',
        purchase_cost: '3.5',
        cost_basis: 'no-rule',
        cost_split_rule_id: null,
        cost_split_fee: null,
      })
    } else {
      const fee = Number(written.cost_split_fee)
      expect(written).toMatchObject({
        process_category: 'rivet',
        package_family: '',
        processing_fee_code_raw: 'RIVET-M4',
        processing_fee_code_key: 'RIVET-M4',
        library_total_cost: '3.5',
        cost_basis: 'split',
      })
      expect(written.cost_split_rule_id).toBeTruthy()
      expect(Number(written.purchase_cost)).toBe(splitTotalCost(3.5, fee).purchaseCost)
      expect(fee).toBeGreaterThan(0)
    }
    backfillUpdatedAt = written.updated_at as Date

    // 第二遍：本用例造的行都已经标过口径。两遍之间并行的其它用例可能新建物料（cost_basis 还是空，会被扫到并标上），
    // 「扫到/写了多少行」不作硬断言，只断言扫完为止；本用例探针行的幂等用 updated_at 不动来核对——
    // 现行版本没变时重拆不会碰它；并行的加工费用例若正好发布了新版本，no-rule 的行按新版本重拆是设计行为（换版重拆），
    // 这种情况下探针行可能被动到，不核对 updated_at
    const activeAtSecond = await getActiveFeeList(payload)
    const second = await backfillMaterialCosts({ batchSize: 5000, maxRounds: 40 })
    expect(second.remaining).toBe(0)
    if ((activeAtSecond?.list.version ?? null) === written.cost_rule_version) {
      const untouched = await getDbPool().query<{ updated_at: Date }>('SELECT updated_at FROM materials WHERE id = $1', [legacyRowId])
      expect(untouched.rows[0]?.updated_at).toEqual(backfillUpdatedAt)
    }
  }, 240_000)
})
