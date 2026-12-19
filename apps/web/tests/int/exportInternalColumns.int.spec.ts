// @vitest-environment node
import ExcelJS from 'exceljs'
import type { Job } from 'bullmq'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '@/payload.config'
import { translate } from '@/i18n/dictionaries'
import { getDbPool } from '@/lib/db/pool'
import { deleteObject, getObjectBuffer } from '@/lib/storage/objectStorage'
import { INTERNAL_EXPORT_SOURCES, LEGACY_INTERNAL_COLUMNS, LEGACY_SHEET_COLUMNS } from '@/modules/bom'
import { ensureDefaultRuleVersion } from '@/modules/matching'
import { processExportJob, type ExportJobData } from '@/worker/exportWorker'
import { roleId } from '../helpers/roles'
import { cleanupQuotableBom, seedQuotableBom, type QuotableSeed, type QuotableTrack } from '../helpers/seedQuotableBom'

// 内部列的隐藏（清单第 194 节，真实数据库、空库自给自足）。维护人框选的「自用列」（客户名、标准化性能参数、厂商PN列、
// 物料编号、物料名称(第二页)、品牌/规格）在传统 30 列导出里默认写成 Excel 隐藏列：数据还在文件里，接文件的人可以取消隐藏；
// 导出请求带 showInternalColumns: true 时不隐藏；按层导出同样受它控制。模板工作表按列上的 hidden 写出，
// 老模板没写这个字段时内部数据源的列默认隐藏（引擎的默认值，不迁移数据）
// 夹具来自 helpers/seedQuotableBom，导出的文件与模板记录都是这里加的，全部按 ID 清理
describe('导出的内部列默认隐藏（清单第 194 节）', () => {
  let payload: Payload
  let engineerId = ''
  let seed: QuotableSeed
  let bomFileId: string
  let customerId: string
  let runId: string
  let ruleVersionId = ''
  const marker = `intcol-${Date.now().toString(36)}`
  const track: QuotableTrack = { users: [], roles: [], customers: [], stored: [], materials: [], priceLists: [], priceItems: [], bomFiles: [], rows: [], runs: [], candidates: [], reviews: [], quotations: [], quotationRuns: [], exchangeRates: [], profiles: [] }
  // 导出生成的文件（记录与对象存储里的对象）
  const exportFiles: Array<{ id: string; bucket: string; storageKey: string }> = []
  let templateId = ''
  let jobCounter = 0

  const runExport = async (data: Partial<ExportJobData> = {}) =>
    processExportJob({
      data: { bomFileId, customerId, matchingRunId: runId, triggeredBy: engineerId, locale: 'zh', exportTemplateId: 'legacy', ...data },
      id: `${marker}-${(jobCounter += 1)}`,
    } as unknown as Job<ExportJobData>)

  // 读导出文件里的某一页：表头那一行的值是从 1 开始编号的（0 位空着），下标就是列号
  const readSheet = async (storedFileId: string, sheetName: string) => {
    const file = await payload.findByID({ collection: 'stored-files', id: storedFileId, depth: 0, overrideAccess: true })
    exportFiles.push({ id: String(file.id), bucket: String(file.bucket), storageKey: String(file.storageKey) })
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(await getObjectBuffer(String(file.bucket), String(file.storageKey)))
    const sheet = workbook.getWorksheet(sheetName)
    if (!sheet) throw new Error(`导出里没有「${sheetName}」页`)
    const headers = (sheet.getRow(1).values as unknown[]).map((value) => String(value ?? ''))
    const columnOf = (name: string) => {
      const index = headers.indexOf(name)
      if (index < 1) throw new Error(`导出里没有「${name}」这一列`)
      return index
    }
    return { sheet, columnOf }
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    const user = await payload.create({
      collection: 'users',
      data: { email: `intcol-${marker}@autobom.test`, password: 'TestPassword123!', role: await roleId(payload, 'engineer'), status: 'active', _verified: true },
      overrideAccess: true,
    })
    track.users.push(String(user.id))
    engineerId = String(user.id)
    ruleVersionId = String((await ensureDefaultRuleVersion(payload)).id)
    const seeded = await seedQuotableBom(payload, { marker, reviewedBy: engineerId, ruleVersionId })
    seed = seeded.seed
    for (const key of Object.keys(track) as Array<keyof QuotableTrack>) track[key].push(...seeded.track[key])
    bomFileId = seed.bomFileId
    customerId = seed.customerId
    runId = seed.runId
    // 第一行写在顶面：按层导出用（没有层的行导出第 1 层时一行都没有）
    await payload.update({ collection: 'bom-rows', id: seed.rowIds.priced, data: { layer: '顶层' }, overrideAccess: true })
  }, 60_000)

  afterAll(async () => {
    const pool = getDbPool()
    // 整份导出完成时给发起人的通知：先删掉（它记着 BOM）
    await pool.query('DELETE FROM notifications WHERE target_id::text = ANY($1::text[])', [[...track.bomFiles]]).catch(() => undefined)
    for (const file of exportFiles) {
      await deleteObject(file.bucket, file.storageKey).catch(() => undefined)
      await pool.query('DELETE FROM stored_files WHERE id = $1', [file.id]).catch(() => undefined)
    }
    if (templateId) await payload.delete({ collection: 'bom-export-templates', id: templateId, overrideAccess: true }).catch(() => undefined)
    await cleanupQuotableBom(pool, track)
  }, 60_000)

  it('传统 30 列整份导出：六个内部列默认是隐藏列（带 outlineLevel），表头与数据照旧写进文件，其余列不受影响', async () => {
    const result = await runExport()
    const { sheet, columnOf } = await readSheet(result.storedFileId, translate('zh', 'exp.conversionName'))
    expect(LEGACY_INTERNAL_COLUMNS).toHaveLength(6)
    for (const column of LEGACY_INTERNAL_COLUMNS) {
      const excelColumn = sheet.getColumn(columnOf(translate('zh', column)))
      expect(excelColumn.hidden, column).toBe(true)
      expect(excelColumn.outlineLevel, column).toBe(1)
      // 表头照旧写出
      expect(columnOf(translate('zh', column))).toBeGreaterThan(0)
    }
    // 数据还在文件里：客户名在基础行（行 2）、物料编号在候选那一条（行 4：基础行后面是标记行，再后面是每个候选一条；都可取消隐藏看到）
    expect(sheet.getCell(2, columnOf(translate('zh', 'exp.col.customer'))).value).toBe(marker)
    // 第一行已人工确认（manual_bind 到有价物料）：第 1 候选那条带着它的物料编号
    expect(String(sheet.getCell(4, columnOf(translate('zh', 'exp.col.materialCode'))).value ?? '')).toBe(`${marker}-A`)
    // 非内部列不受影响
    const visible = sheet.getColumn(columnOf(translate('zh', 'exp.col.no')))
    expect(visible.hidden).not.toBe(true)
    expect(visible.outlineLevel).not.toBe(1)
  }, 60_000)

  it('showInternalColumns: true 时六个内部列照常显示', async () => {
    const result = await runExport({ showInternalColumns: true })
    const { sheet, columnOf } = await readSheet(result.storedFileId, translate('zh', 'exp.conversionName'))
    for (const column of LEGACY_INTERNAL_COLUMNS) {
      expect(sheet.getColumn(columnOf(translate('zh', column))).hidden, column).not.toBe(true)
      expect(sheet.getColumn(columnOf(translate('zh', column))).outlineLevel, column).not.toBe(1)
    }
  }, 60_000)

  it('按层导出：默认同样隐藏六列，showInternalColumns: true 时不隐藏', async () => {
    const scoped = await runExport({ layer: 1 })
    const { sheet, columnOf } = await readSheet(scoped.storedFileId, translate('zh', 'exp.conversionName'))
    for (const column of LEGACY_INTERNAL_COLUMNS) {
      expect(sheet.getColumn(columnOf(translate('zh', column))).hidden, column).toBe(true)
    }
    const shown = await runExport({ layer: 1, showInternalColumns: true })
    const shownSheet = (await readSheet(shown.storedFileId, translate('zh', 'exp.conversionName'))).sheet
    for (const column of LEGACY_INTERNAL_COLUMNS) {
      expect(shownSheet.getColumn(columnOf(translate('zh', column))).hidden, column).not.toBe(true)
    }
  }, 60_000)

  it('模板工作表：老模板没写 hidden 时内部数据源的列默认隐藏；写明的开关优先；非内部源不隐藏', async () => {
    // 直接建一份模板记录（sheets JSON 里不带 hidden 的两列是「老模板」；hidden: false 的一列压住默认）
    const template = await payload.create({
      collection: 'bom-export-templates',
      data: {
        name: `${marker}-交付简表`,
        sheets: [
          {
            id: 's1',
            name: '交付简表',
            rowMode: 'one_per_row',
            columns: [
              { id: 'c1', header: '位号', source: 'row.refdes' },
              { id: 'c2', header: '客户', source: 'meta.customerName' },
              { id: 'c3', header: '物料编号', source: 'resolved.materialCode', hidden: false },
            ],
          },
        ],
      } as never,
      overrideAccess: true,
    })
    templateId = String(template.id)
    const result = await runExport({ exportTemplateId: templateId })
    const { sheet } = await readSheet(result.storedFileId, '交付简表')
    expect(sheet.getColumn(1).hidden).not.toBe(true) // row.refdes：非内部源，老模板没写 hidden → 显示
    expect(sheet.getColumn(2).hidden).toBe(true) // meta.customerName：内部数据源 → 默认隐藏
    expect(sheet.getColumn(2).outlineLevel).toBe(1)
    expect(sheet.getColumn(3).hidden).not.toBe(true) // 写明的 hidden: false 优先
    expect(sheet.getColumn(3).outlineLevel).not.toBe(1)
    // 隐藏列的数据照常写进文件
    expect(sheet.getCell(2, 2).value).toBe(marker)
    expect(String(sheet.getCell(2, 3).value ?? '')).toBe(`${marker}-A`)
    // 兜底：内部数据源的清单恰好是模板目录里的那五个键
    for (const source of INTERNAL_EXPORT_SOURCES) {
      expect(['meta.customerName', 'norm.signature', 'norm.manufacturerPNs', 'resolved.materialCode', 'resolved.materialName']).toContain(source)
    }
    expect(LEGACY_SHEET_COLUMNS.length).toBe(30)
  }, 60_000)
})
