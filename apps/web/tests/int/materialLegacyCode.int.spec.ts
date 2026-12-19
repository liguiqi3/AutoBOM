// @vitest-environment node
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import ExcelJS from 'exceljs'
import { getPayload, type Payload, type Where } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { PRICE_HEADERS, priceDataImporter } from '@autobom/importers'

import config from '@/payload.config'
import type { User } from '@/payload-types'
import { getDbPool } from '@/lib/db/pool'
import { ensureDefaultRuleVersion } from '@/modules/matching'
import { resolveTruthExpectedMaterials } from '@/modules/conversion'
import { BASE_CURRENCY, commitPriceWorkbook, CURRENCIES } from '@/modules/quotation'
import { decideRow } from '@/modules/review'

import { importMaterialsFromCli } from '../../scripts/lib/materialsImport'
import { roleId } from '../helpers/roles'

// 物料编码换成 AB 编号（清单第 194 节，需求 R1 后端与数据的验收）：快速导入把工作簿原编号换成 AB 编号
// （material_code），原文留在 legacy_code；规则换不出（带字母）的行按顺序号分配且重复导入认领同一个号；
// 仍然认原编号的入口——真值表「期望物料」、人工绑定、价格数据导入——按原编号能找到物料；
// legacyCode 的字段级读取只给「数据：维护」。
// 用例在开发库的一次性副本上跑：副本执行过迁移之后库里已经有顺序号（迁移把带字母的存量物料换成了 AB9 顺序号），
// 所以顺序号不断言具体是几，断言「是库里已有的最大顺序号的下一个」；用例动过的物料都带本用例的标记，
// 收尾只按这些标记与本用例记下的 ID 清理——不按顺序号的前缀清，那会连存量物料一起删
type Account = User & { collection: 'users' }

describe('物料编码换 AB 编号', () => {
  const marker = `int-abcode-${Date.now().toString(36)}`
  // 纯数字原编号的前缀（10 位数字，换出 AB 编号后补零到 11 位）
  const codePrefix = `${Date.now()}${Math.floor(Math.random() * 9)}`.slice(-10)
  // 原文就是 AB 编号的那一行用的编号：AB7 + 本用例的 10 位数字。不在顺序号区间（AB9 开头）里，也不会与库里的编号重复
  const literalAbCode = `AB7${codePrefix}`
  // 带字母的原编号：规则换不出 AB 编号，按顺序号分配
  const legacyLettered = `${marker}-M1`
  const legacyLetteredNew = `${marker}-M2`
  const pool = getDbPool()
  let payload: Payload
  let dir = ''
  let materialsFile = ''
  let admin: Account
  let plain: Account
  let customerId = ''
  const hashes: string[] = []
  const jobIds: string[] = []
  const userIds: string[] = []
  const bomIds = { stored: '', bomFile: '', run: '', row: '' }
  let priceListCode = ''

  const writeMaterials = async (file: string, rows: string[][]) => {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('物料库')
    sheet.addRow(['物料编号', '物料名称(第二页)', '制造商零件编号'])
    rows.forEach((row) => sheet.addRow(row))
    await workbook.xlsx.writeFile(file)
  }

  const materialOfLegacy = async (legacy: string) => {
    const found = await pool.query<{ material_code: string; legacy_code: string | null; id: string }>(
      'SELECT material_code, legacy_code, id FROM materials WHERE legacy_code = $1',
      [legacy],
    )
    return found.rows[0]
  }

  // 库里已有的最大顺序号，以及它的下一个（形状与核心包的 AB_MATERIAL_CODE_SEQUENTIAL_PATTERN 一致）
  const maxSequential = async () => {
    const found = await pool.query<{ max_code: string | null }>(`SELECT max(material_code) AS max_code FROM materials WHERE material_code ~ '^AB9[0-9]{10}$'`)
    return found.rows[0]?.max_code ?? null
  }
  const sequentialAfter = (maxCode: string | null) => `AB${(maxCode ? Number.parseInt(maxCode.slice(2), 10) : 90000000000 - 1) + 1}`

  beforeAll(async () => {
    payload = await getPayload({ config })
    dir = await mkdtemp(path.join(tmpdir(), 'autobom-material-abcode-'))
    materialsFile = path.join(dir, 'materials.xlsx')
    await writeMaterials(materialsFile, [
      [`${codePrefix}1`, '纯数字原编号', `${marker}-PN-1`],
      [literalAbCode.toLowerCase(), '已是 AB 编号（小写）', `${marker}-PN-2`],
      [legacyLettered, '带字母原编号', `${marker}-PN-3`],
    ])
    hashes.push(createHash('sha256').update(await readFile(materialsFile)).digest('hex'))

    customerId = String((await payload.create({ collection: 'customers', data: { name: marker, code: marker, status: 'active' }, overrideAccess: true })).id)
    const account = async (email: string, role: string) => {
      const user = await payload.create({
        collection: 'users',
        data: { email, username: email.split('@')[0], password: 'TestPassword123!', role, status: 'active', _verified: true },
        overrideAccess: true,
      })
      userIds.push(String(user.id))
      return { ...(await payload.findByID({ collection: 'users', id: user.id, depth: 0, overrideAccess: true })), collection: 'users' as const } as Account
    }
    admin = await account(`${marker}-admin@autobom.test`, await roleId(payload, 'admin'))
    plain = await account(`${marker}-usr@autobom.test`, await roleId(payload, 'user'))

    // 人工绑定用的最小 BOM 环境（匹配已完成的样子，与 reviewApproval 用例同一构造）
    bomIds.stored = String(
      (
        await payload.create({
          collection: 'stored-files',
          data: { filename: `${marker}.xlsx`, originalFilename: `${marker}.xlsx`, size: 128, sha256: `${marker}-stored`, storageKey: `int/${marker}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
          overrideAccess: true,
        })
      ).id,
    )
    bomIds.bomFile = String(
      (await payload.create({ collection: 'bom-files', data: { file: bomIds.stored, customer: customerId, versionLabel: marker, hash: `${marker}-bom`, parseStatus: 'completed' }, overrideAccess: true })).id,
    )
    bomIds.run = String(
      (
        await payload.create({
          collection: 'matching-runs',
          data: { bomFile: bomIds.bomFile, customer: customerId, ruleVersion: (await ensureDefaultRuleVersion(payload)).id, status: 'completed', finishedAt: new Date().toISOString() },
          overrideAccess: true,
        })
      ).id,
    )
    bomIds.row = String(
      (await payload.create({ collection: 'bom-rows', data: { bomFile: bomIds.bomFile, customer: customerId, rowNo: 1, rawData: { marker }, description: `占位行 ${marker}`, currentStatus: 'matched' }, overrideAccess: true })).id,
    )
  })

  afterAll(async () => {
    // 只清理本用例造出来的数据：导入任务与暂存、物料（原编号带本用例的标记，或编号是本用例的 AB7 编号）、价格、BOM 环境、账号、审计
    const client = await pool.connect()
    try {
      await client.query('begin')
      // 用例中途失败时任务编号可能没记上：按文件哈希再找一遍，并进去一起清
      const { rows: jobs } = await client.query<{ id: string }>('SELECT id FROM import_jobs WHERE source_hash = ANY($1::text[])', [hashes])
      const jobList = [...new Set([...jobIds, ...jobs.map((row) => row.id)])]
      const bomIdList = [bomIds.stored, bomIds.bomFile, bomIds.run, bomIds.row].filter(Boolean)
      const targets = (
        await client.query<{ id: string }>(
          `SELECT id FROM materials WHERE legacy_code LIKE $1 OR legacy_code = ANY($2::text[]) OR material_code = $3
           UNION SELECT unnest($4::uuid[])`,
          [`${codePrefix}%`, [legacyLettered, legacyLetteredNew], literalAbCode, bomIdList],
        )
      ).rows.map((row) => row.id)
      await client.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [targets])
      await client.query('DELETE FROM staging_material_records WHERE import_job_id = ANY($1::uuid[])', [jobList])
      await client.query('DELETE FROM price_items WHERE price_list_id IN (SELECT id FROM price_lists WHERE code = ANY($1::text[]))', [[priceListCode]])
      await client.query('DELETE FROM price_lists WHERE code = ANY($1::text[])', [[priceListCode]])
      await client.query('DELETE FROM bom_row_reviews WHERE bom_row_id = ANY($1::uuid[])', [bomIds.row ? [bomIds.row] : []])
      await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [bomIds.row ? [bomIds.row] : []])
      await client.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [bomIds.run ? [bomIds.run] : []])
      await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [bomIds.bomFile ? [bomIds.bomFile] : []])
      await client.query('DELETE FROM material_aliases WHERE material_id = ANY($1::uuid[])', [targets])
      await client.query('DELETE FROM material_parameters WHERE material_id = ANY($1::uuid[])', [targets])
      await client.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [targets])
      await client.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [bomIds.stored ? [bomIds.stored] : []])
      await client.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [userIds])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
      await client.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [customerId ? [customerId] : []])
      await client.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [jobList])
      await client.query('commit')
    } catch (error) {
      await client.query('rollback')
      throw error
    } finally {
      client.release()
    }
    await rm(dir, { recursive: true, force: true })
  })

  it('快速导入：三种形状的编号分别换出 AB 编号、原样保留、分配顺序号；原文进 legacy_code 与暂存', async () => {
    const maxBefore = await maxSequential()
    const result = await importMaterialsFromCli(materialsFile, 'pg-upsert')
    jobIds.push(result.importJob)
    expect(result).toMatchObject({ committed: 3, total: 3 })

    const digit = await materialOfLegacy(`${codePrefix}1`)
    expect(digit?.material_code).toBe(`AB${`${codePrefix}1`.padStart(11, '0')}`)

    // 原文已是 AB 编号（小写）：原样大写保留，不写 legacy_code（保持「原编号」不被 AB 覆盖）
    const abRow = await pool.query<{ material_code: string; legacy_code: string | null }>('SELECT material_code, legacy_code FROM materials WHERE material_code = $1', [literalAbCode])
    expect(abRow.rows[0]?.legacy_code).toBeNull()

    // 带字母的原文换不出：分到顺序号——库里已有的最大顺序号（没有就是基准的前一个）的下一个
    const lettered = await materialOfLegacy(legacyLettered)
    expect(lettered?.material_code).toMatch(/^AB9[0-9]{10}$/)
    expect(lettered?.material_code).toBe(sequentialAfter(maxBefore))

    // 暂存的原始载荷与归一化载荷里都保留原编号
    const staging = await pool.query<{ raw_payload: Record<string, unknown>; normalized_payload: Record<string, unknown> }>(
      'SELECT raw_payload, normalized_payload FROM staging_material_records WHERE import_job_id = $1 AND validation_status = $2 ORDER BY row_no',
      [result.importJob, 'committed'],
    )
    expect(staging.rows.map((row) => row.raw_payload['物料编号'])).toEqual([`${codePrefix}1`, literalAbCode.toLowerCase(), legacyLettered])
    expect(staging.rows[2]?.normalized_payload).toMatchObject({ materialCode: lettered?.material_code, legacyCode: legacyLettered })
  }, 30_000)

  it('重复导入同一份：不产生新物料，编号不变', async () => {
    const snapshot = async () => {
      const found = await pool.query<{ material_code: string; legacy_code: string | null }>(
        'SELECT material_code, legacy_code FROM materials WHERE legacy_code LIKE $1 OR legacy_code = $2 OR material_code = $3 ORDER BY material_code',
        [`${codePrefix}%`, legacyLettered, literalAbCode],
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

  it('之后再导入一份带新字母编号的文件：旧行认领原来的顺序号，新行分到下一个顺序号，不与库里已有的顺序号撞', async () => {
    const first = await materialOfLegacy(legacyLettered)
    const maxBefore = await maxSequential()
    const secondFile = path.join(dir, 'materials-2.xlsx')
    await writeMaterials(secondFile, [
      [legacyLettered, '带字母原编号', `${marker}-PN-3`],
      [legacyLetteredNew, '带字母原编号（新的一只）', `${marker}-PN-4`],
    ])
    hashes.push(createHash('sha256').update(await readFile(secondFile)).digest('hex'))
    const result = await importMaterialsFromCli(secondFile, 'pg-upsert')
    jobIds.push(result.importJob)
    // 两行都写进去了：新行没有被「与库里已有的顺序号撞上」打回暂存
    expect(result).toMatchObject({ committed: 2, total: 2 })

    const again = await materialOfLegacy(legacyLettered)
    expect(again?.id).toBe(first?.id)
    expect(again?.material_code).toBe(first?.material_code)
    const fresh = await materialOfLegacy(legacyLetteredNew)
    expect(fresh?.material_code).toBe(sequentialAfter(maxBefore))
  }, 30_000)

  it('真值表「期望物料」写原编号能解析到物料；陌生编号保持原报错', async () => {
    const makeRecord = (text?: string) => ({
      rowNo: 2,
      raw: {},
      normalized: { inputSignature: `${marker}|sig`, expectedParams: {}, expectedMaterialText: text },
      dedupeKey: `${marker}|sig`,
      validationErrors: [],
    })
    const digit = await materialOfLegacy(`${codePrefix}1`)
    const resolved = await resolveTruthExpectedMaterials(payload, [makeRecord(`${codePrefix}1`)])
    expect(resolved[0].validationErrors).toHaveLength(0)
    expect(resolved[0].normalized.expectedMaterial).toBe(String(digit?.id))

    const unknown = await resolveTruthExpectedMaterials(payload, [makeRecord(`${codePrefix}-NOPE`)])
    expect(unknown[0].normalized.expectedMaterial).toBeUndefined()
    expect(unknown[0].validationErrors).toEqual([
      { rowNo: 2, field: 'expectedMaterial', message: `期望物料「${codePrefix}-NOPE」在物料库里找不到：既不是物料编码，也不是物料库里有的制造商 PN` },
    ])
  })

  it('人工绑定传原编号能解析到物料', async () => {
    const digit = await materialOfLegacy(`${codePrefix}1`)
    const result = await decideRow(payload, { rowId: bomIds.row, user: admin, decision: { action: 'manual_bind', materialCode: `${codePrefix}1` } })
    expect(result.rowStatus).toBe('confirmed')
    const review = await payload.findByID({ collection: 'bom-row-reviews', id: result.reviewId, depth: 0, overrideAccess: true })
    expect(String((review as unknown as { selectedMaterial: string }).selectedMaterial)).toBe(String(digit?.id))
  })

  it('价格数据导入：按原编号对上物料，价格条目上记 AB 编号', async () => {
    const listCode = `AB-PRICE-${Date.now().toString(36).toUpperCase()}`
    const workbook = new ExcelJS.Workbook()
    const lists = workbook.addWorksheet('价格表')
    const items = workbook.addWorksheet('价格条目')
    lists.addRow(PRICE_HEADERS.priceLists)
    lists.addRow([listCode, '导入的供应商价', '供应商价', '', '', 'USD', '2026-01-01', '', '启用', ''])
    items.addRow(PRICE_HEADERS.priceItems)
    items.addRow([listCode, `${codePrefix}1`, '', 'PCS', 1, '', '2026-01-01', '', 1, 7, ''])
    const buffer = await workbook.xlsx.writeBuffer()
    const workbookReloaded = new ExcelJS.Workbook()
    await workbookReloaded.xlsx.load(buffer as Buffer)
    const records = priceDataImporter.validate(priceDataImporter.normalize(priceDataImporter.readSheets(workbookReloaded)), {
      currencies: CURRENCIES,
      baseCurrency: BASE_CURRENCY,
    })
    const result = await commitPriceWorkbook(payload, records)
    const committed = [...result.outcomes.values()].filter((outcome) => outcome === 'committed').length
    expect(committed).toBe(2)
    expect(result.warnings).toEqual([])

    const digit = await materialOfLegacy(`${codePrefix}1`)
    const item = await pool.query<{ material_id: string | null; material_code: string | null }>(
      'SELECT pi.material_id, pi.material_code FROM price_items pi JOIN price_lists pl ON pl.id = pi.price_list_id WHERE pl.code = $1',
      [listCode],
    )
    expect(item.rows[0]?.material_id).toBe(String(digit?.id))
    // 条目上记的是新的 AB 编号，不是工作簿里的原编号
    expect(item.rows[0]?.material_code).toBe(String(digit?.material_code))
    priceListCode = listCode
  })

  it('字段级读取权限：普通账号读不到 legacyCode，数据维护账号与 overrideAccess 读得到', async () => {
    const digit = await materialOfLegacy(`${codePrefix}1`)
    // Local API 的 find 默认 overrideAccess: true（连集合权限都跳过），字段级读取要显式传 overrideAccess: false
    const asPlain = await payload.find({ collection: 'materials', where: { id: { equals: String(digit?.id) } }, limit: 1, depth: 0, user: plain, overrideAccess: false })
    expect(asPlain.docs[0]?.materialCode).toBe(String(digit?.material_code))
    expect((asPlain.docs[0] as unknown as Record<string, unknown>).legacyCode).toBeUndefined()

    const asAdmin = await payload.find({ collection: 'materials', where: { id: { equals: String(digit?.id) } }, limit: 1, depth: 0, user: admin, overrideAccess: false })
    expect((asAdmin.docs[0] as unknown as Record<string, unknown>).legacyCode).toBe(`${codePrefix}1`)

    const overridden = await payload.find({ collection: 'materials', where: { id: { equals: String(digit?.id) } }, limit: 1, depth: 0, overrideAccess: true })
    expect((overridden.docs[0] as unknown as Record<string, unknown>).legacyCode).toBe(`${codePrefix}1`)
  })

  it('物料检索按原编号能搜到（与检索接口同一查询形状），返回里只有 AB 编号', async () => {
    // api/materials/search 的查询形状与显式 select：q 对 materialCode/normalizedName/manufacturerPN contains，
    // 有「数据：维护」权限的账号再加 legacyCode contains；返回精简字段（不含 legacyCode）。
    // 用带字母的原编号当关键词：它的字样（带本用例的标记）不出现在 AB 编号、名称与 PN 里，只有 legacyCode 分支能命中
    const clauses: Where[] = [{ materialCode: { contains: legacyLettered } }, { normalizedName: { contains: legacyLettered } }, { manufacturerPN: { contains: legacyLettered } }, { legacyCode: { contains: legacyLettered } }]
    const found = await payload.find({
      collection: 'materials',
      where: { or: clauses },
      limit: 10,
      sort: 'materialCode',
      user: admin,
      overrideAccess: false,
      select: { materialCode: true, normalizedName: true, manufacturerPN: true },
    })
    expect(found.docs).toHaveLength(1)
    expect(found.docs[0]?.materialCode).toMatch(/^AB9[0-9]{10}$/)
    expect((found.docs[0] as unknown as Record<string, unknown>).legacyCode).toBeUndefined()

    // 没有数据维护权限的账号：不带 legacyCode 分支，按原编号搜不到（也不报错）
    const clausesPlain: Where[] = [{ materialCode: { contains: legacyLettered } }, { normalizedName: { contains: legacyLettered } }, { manufacturerPN: { contains: legacyLettered } }]
    const foundPlain = await payload.find({ collection: 'materials', where: { or: clausesPlain }, limit: 10, sort: 'materialCode', user: plain, overrideAccess: false })
    expect(foundPlain.docs).toHaveLength(0)
  })
})
