// BOM 换版对比的 Excel（清单第 187 节）：差异汇总、物料汇总、逐行差异三张表。
// createBomCompareWorkbook 只拿到已经算好的对比报告拼表，不碰数据库；入队与在 Worker 里生成文件在同一个文件的后半段。
// 表名、表头与写进去的叫法按导出语言取（词典 cmp.*，与对比页是同一个说法）；不传语言时是中文
import { APIError, type Payload } from 'payload'
import ExcelJS from 'exceljs'

import type { Locale } from '@/i18n/config'
import { translatorFor } from '@/i18n/language'

import { can, type Actor } from '@/lib/access/policy'
import { getExportQueue } from '@/lib/queue/queues'
import { putObject } from '@/lib/storage/objectStorage'
import { ensureStoredFileRecord } from '@/lib/storage/storedFiles'
import { writeExcelTable } from '@/lib/utils/excel'
import { recordAudit } from '@/modules/platform'

import type { BomCompareReport, BomDiffKind } from './versionDiff'
import { BOM_COMPARE_MESSAGES, compareBomVersions } from './versionDiff'

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
export const BOM_COMPARE_EXPORT_JOB = 'export-bom-compare'

const EXPORT_DENIED = '当前账号没有「BOM：导出」权限，不能导出对比结果。'
const USER_MISSING = '发起导出的账号已不存在。'
export const BOM_COMPARE_EXPORT_MESSAGES = { EXPORT_DENIED, USER_MISSING } as const

const MATERIAL_KIND_KEYS = {
  added: 'cmp.mat.kind.added',
  removed: 'cmp.mat.kind.removed',
  qty_increased: 'cmp.mat.kind.qty_increased',
  qty_decreased: 'cmp.mat.kind.qty_decreased',
  refdes_changed: 'cmp.mat.kind.refdes_changed',
  unchanged: 'cmp.mat.kind.unchanged',
} as const

const ROW_KIND_KEYS: Record<BomDiffKind, string> = {
  unchanged: 'cmp.kind.unchanged',
  refdes_moved: 'cmp.kind.refdes_moved',
  changed: 'cmp.kind.changed',
  added: 'cmp.kind.added',
  removed: 'cmp.kind.removed',
}

export type BomCompareExportInput = {
  report: BomCompareReport
  customerName: string
  // 导出语言：不传时是中文
  locale?: Locale
}

const text = (value: unknown) => (value === null || value === undefined ? '' : String(value))
const num = (value: number | null | undefined): number | '' => (typeof value === 'number' && Number.isFinite(value) ? value : '')
// Excel 的单元格不能以 = + - @ 开头（会被当成公式）：料号与描述原样写进去，这里只防这一种
const safeText = (value: unknown) => {
  const out = text(value)
  return /^[=+\-@]/.test(out) ? `'${out}` : out
}

export const createBomCompareWorkbook = async (input: BomCompareExportInput): Promise<{ buffer: Buffer; filename: string }> => {
  const locale = input.locale ?? 'zh'
  const say = translatorFor(locale)
  const { report } = input
  const { summary, materials } = report
  // 版本标签默认是上传的文件名：去掉表格文件的扩展名，再把文件名里不能用的字符换成下划线
  const label = (value: string) => {
    const name = value.replace(/\.(xlsx|xlsm|xls|csv)$/i, '').trim()
    return name.replace(/[\\/:*?"<>|]/g, '_').trim() || 'BOM'
  }

  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'AutoBOM'
  workbook.created = new Date()
  const stampFormatter = new Intl.DateTimeFormat(locale, { hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })

  // ---- 差异汇总 ----
  const sheet = workbook.addWorksheet(say('cmp.export.sheet.summary'))
  const info: Array<[string, string]> = [
    [say('field.customer'), input.customerName],
    [say('cmp.base'), `${report.base.versionLabel} · ${stampFormatter.format(new Date(report.base.createdAt))}`],
    [say('cmp.target'), `${report.target.versionLabel} · ${stampFormatter.format(new Date(report.target.createdAt))}`],
    [say('cmp.export.generatedAt'), stampFormatter.format(new Date())],
  ]
  info.forEach(([name, value], index) => {
    const row = sheet.getRow(index + 1)
    row.getCell(1).value = name
    row.getCell(1).font = { bold: true }
    row.getCell(2).value = value
  })
  sheet.getColumn(1).width = 26
  sheet.getColumn(2).width = 48
  let row = info.length + 2
  const rowCounts: Array<[string, number]> = [
    [say('cmp.kind.unchanged'), summary.unchanged],
    [say('cmp.kind.refdes_moved'), summary.refdesMoved],
    [say('cmp.kind.changed'), summary.changed],
    [say('cmp.kind.added'), summary.added],
    [say('cmp.kind.removed'), summary.removed],
    [say('cmp.kpi.carryable'), summary.carryEligibleUnchanged + summary.carryEligibleMoved],
  ]
  const rowsLast = writeExcelTable(sheet, row, [say('cmp.export.item'), say('cmp.export.rows')], rowCounts, [26, 14], '#,##0')
  row = rowsLast + 3
  const materialCounts: Array<[string, number]> = [
    [say('cmp.mat.kind.added'), materials.summary.added],
    [say('cmp.mat.kind.removed'), materials.summary.removed],
    [say('cmp.mat.kind.qty_increased'), materials.summary.qtyIncreased],
    [say('cmp.mat.kind.qty_decreased'), materials.summary.qtyDecreased],
    [say('cmp.mat.kind.refdes_changed'), materials.summary.refdesChanged],
    [say('cmp.mat.kind.unchanged'), materials.summary.unchanged],
    [say('cmp.mat.kpi.swaps'), materials.summary.swaps],
  ]
  const materialsLast = writeExcelTable(sheet, row, [say('cmp.export.item'), say('cmp.export.materials')], materialCounts, [26, 14], '#,##0')
  for (let index = row + 1; index <= materialsLast; index += 1) sheet.getRow(index).getCell(2).numFmt = '#,##0'
  for (let index = rowsLast - rowCounts.length + 1; index <= rowsLast; index += 1) sheet.getRow(index).getCell(2).numFmt = '#,##0'

  // ---- 物料汇总 ----
  const swapText = (swaps: BomCompareReport['materials']['entries'][number]['replaces']) =>
    swaps.map((swap) => `${swap.code || swap.manufacturerPN || '—'}${swap.name ? ` ${swap.name}` : ''}${swap.refdes ? ` (${swap.refdes})` : ''}`).join(locale === 'zh' || locale === 'ja' ? '；' : '; ')
  const materialRows = materials.entries.map((entry) => [
    say(MATERIAL_KIND_KEYS[entry.kind]),
    entry.matched ? entry.materialCode : say('cmp.mat.unmatched'),
    entry.materialName,
    safeText(entry.manufacturerPN),
    safeText(entry.customerPartNumber),
    safeText(entry.description),
    safeText(entry.packageRaw),
    num(entry.base?.qty),
    num(entry.target?.qty),
    entry.qtyDelta === null ? '' : entry.qtyDelta,
    entry.base?.refdes.length ?? 0,
    entry.target?.refdes.length ?? 0,
    entry.addedRefdes.join(' '),
    entry.removedRefdes.join(' '),
    entry.base?.rowNos.join(', ') ?? '',
    entry.target?.rowNos.join(', ') ?? '',
    swapText(entry.replaces),
    swapText(entry.replacedBy),
    entry.base?.source === 'review' || entry.target?.source === 'review' ? say('cmp.mat.source.review') : entry.base?.source === 'auto' || entry.target?.source === 'auto' ? say('cmp.mat.source.auto') : '',
  ])
  const byMaterial = workbook.addWorksheet(say('cmp.export.sheet.materials'))
  const materialLast = writeExcelTable(
    byMaterial,
    1,
    [
      say('cmp.col.kind'),
      say('field.materialCode'),
      say('field.materialName'),
      say('cmp.field.manufacturerPN'),
      say('cmp.field.customerPartNumber'),
      say('cmp.field.description'),
      say('cmp.field.packageRaw'),
      say('cmp.mat.col.baseQty'),
      say('cmp.mat.col.targetQty'),
      say('cmp.mat.col.delta'),
      say('cmp.export.baseRefdesCount'),
      say('cmp.export.targetRefdesCount'),
      say('cmp.mat.col.addedRefdes'),
      say('cmp.mat.col.removedRefdes'),
      say('cmp.mat.col.baseRows'),
      say('cmp.mat.col.targetRows'),
      say('cmp.mat.col.replaces'),
      say('cmp.mat.col.replacedBy'),
      say('cmp.mat.col.source'),
    ],
    materialRows,
    [14, 18, 24, 20, 18, 36, 12, 12, 12, 10, 12, 12, 24, 24, 14, 14, 28, 28, 12],
    '#,##0.####',
  )
  byMaterial.views = [{ state: 'frozen', ySplit: 1 }]
  for (const column of [8, 9, 10, 11, 12]) for (let index = 2; index <= materialLast; index += 1) byMaterial.getRow(index).getCell(column).numFmt = '#,##0.####'

  // ---- 逐行差异（旧版、新版各一列，并排看）----
  // 行上的料号、客户料号、描述、封装都是 BOM 原文：非空的也要过公式防护
  const orDash = (value: unknown) => (text(value) ? safeText(value) : '—')
  const status = (code: string) => {
    const key = `status.${code}`
    const label = say(key)
    return label === key ? code : label
  }
  const decision = (side: BomCompareReport['rows'][number]['base']) => {
    const review = side?.review
    if (!review) return ''
    const name = review.selectedMaterialCode || review.selectedMaterialName
    return [status(review.action), name].filter(Boolean).join(' · ')
  }
  const rowRows = report.rows.map((entry) => [
    say(ROW_KIND_KEYS[entry.kind]),
    entry.base?.rowNo ?? '',
    entry.target?.rowNo ?? '',
    orDash(entry.base?.refdes),
    orDash(entry.target?.refdes),
    orDash(entry.base?.manufacturerPN),
    orDash(entry.target?.manufacturerPN),
    orDash(entry.base?.customerPartNumber),
    orDash(entry.target?.customerPartNumber),
    orDash(entry.base?.description),
    orDash(entry.target?.description),
    orDash(entry.base?.packageRaw),
    orDash(entry.target?.packageRaw),
    num(entry.base?.qty),
    num(entry.target?.qty),
    orDash(entry.base?.layer),
    orDash(entry.target?.layer),
    entry.kind === 'refdes_moved'
      ? [entry.addedRefdes.length ? `+${entry.addedRefdes.join(' ')}` : '', entry.removedRefdes.length ? `-${entry.removedRefdes.join(' ')}` : ''].filter(Boolean).join(' ')
      : entry.changes.map((change) => `${say(`cmp.field.${change.field}`)}: ${change.before || '∅'} → ${change.after || '∅'}`).join(locale === 'zh' || locale === 'ja' ? '；' : '; '),
    decision(entry.base),
    entry.target ? status(entry.target.currentStatus) : '',
    entry.canCarryOver ? say('cmp.kpi.carryable') : entry.canCarryOverIfMoved ? `~${say('cmp.kpi.carryable')}` : '',
  ])
  const ofBase = (name: string) => say('cmp.export.ofBase', { label: name })
  const ofTarget = (name: string) => say('cmp.export.ofTarget', { label: name })
  const byRow = workbook.addWorksheet(say('cmp.export.sheet.rows'))
  writeExcelTable(
    byRow,
    1,
    [
      say('cmp.col.kind'),
      say('cmp.export.baseRows'),
      say('cmp.export.targetRows'),
      ofBase(say('cmp.field.refdes')),
      ofTarget(say('cmp.field.refdes')),
      ofBase(say('cmp.field.manufacturerPN')),
      ofTarget(say('cmp.field.manufacturerPN')),
      ofBase(say('cmp.field.customerPartNumber')),
      ofTarget(say('cmp.field.customerPartNumber')),
      ofBase(say('cmp.field.description')),
      ofTarget(say('cmp.field.description')),
      ofBase(say('cmp.field.packageRaw')),
      ofTarget(say('cmp.field.packageRaw')),
      ofBase(say('cmp.field.qty')),
      ofTarget(say('cmp.field.qty')),
      ofBase(say('cmp.field.layer')),
      ofTarget(say('cmp.field.layer')),
      say('cmp.col.changes'),
      say('cmp.col.baseReview'),
      say('cmp.col.targetStatus'),
      say('cmp.kpi.carryable'),
    ],
    rowRows,
    [14, 9, 9, 16, 16, 20, 20, 18, 18, 32, 32, 12, 12, 10, 10, 10, 10, 36, 22, 14, 12],
    '#,##0.####',
  )
  byRow.views = [{ state: 'frozen', ySplit: 1 }]

  return {
    buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
    filename: `${say('cmp.export.name')}-${label(report.base.versionLabel)}-${label(report.target.versionLabel)}.xlsx`,
  }
}

export type BomCompareExportJobData = {
  baseBomId: string
  targetBomId: string
  userId: string
  locale: Locale
}

// 页面上点了「导出」：先把权限与两份 BOM 的可见范围查一遍（没权限、不存在、跨客户都在这里就报出来），再放进导出队列。
// 文件由 Worker 生成（runBomCompareExportJob），页面按任务号轮询 /api/exports/<任务号>
export const enqueueBomCompareExport = async (
  payload: Payload,
  input: { baseBomId: string; targetBomId: string; user: Actor; locale: Locale },
): Promise<{ jobId: string }> => {
  if (!input.user) throw new APIError(BOM_COMPARE_MESSAGES.SIGN_IN_REQUIRED, 401)
  if (!can(input.user, 'bom.read')) throw new APIError(BOM_COMPARE_MESSAGES.READ_DENIED, 403)
  if (!can(input.user, 'bom.export')) throw new APIError(EXPORT_DENIED, 403)
  const baseBomId = input.baseBomId.trim()
  const targetBomId = input.targetBomId.trim()
  await compareBomVersions(payload, { baseBomId, targetBomId, user: input.user })
  const job = await getExportQueue().add(
    BOM_COMPARE_EXPORT_JOB,
    { baseBomId, targetBomId, userId: String(input.user.id), locale: input.locale } satisfies BomCompareExportJobData,
    // 编号跟着这一次的工作走：按内容写死的话，同一对 BOM 第二次导出会被队列当成重复任务而不再执行
    { jobId: `${BOM_COMPARE_EXPORT_JOB}-${baseBomId}-${targetBomId}-${Date.now()}`, attempts: 2 },
  )
  return { jobId: String(job.id) }
}

// Worker 里生成文件：按发起人的账号重新算一遍对比（数据范围照发起人算），写成 Excel 放进对象存储，记一条审计
export const runBomCompareExportJob = async (payload: Payload, data: BomCompareExportJobData) => {
  const user = (await payload.findByID({ collection: 'users', id: data.userId, depth: 0, overrideAccess: true }).catch(() => null)) as Actor | null
  if (!user) throw new Error(USER_MISSING)
  const report = await compareBomVersions(payload, { baseBomId: data.baseBomId, targetBomId: data.targetBomId, user })
  const { buffer, filename } = await createBomCompareWorkbook({ report, customerName: report.base.customerName, locale: data.locale })
  const stored = await putObject({ type: 'export', originalFilename: filename, buffer, contentType: XLSX })
  const file = await ensureStoredFileRecord(payload, {
    storageKey: stored.storageKey,
    filename: stored.filename,
    originalFilename: filename,
    mimeType: XLSX,
    size: stored.size,
    sha256: stored.sha256,
    bucket: stored.bucket,
    uploadedBy: data.userId,
    sourceType: 'export',
  })
  await recordAudit(payload, {
    actor: data.userId,
    module: 'export',
    action: 'export_bom_compare',
    targetType: 'bom-files',
    targetId: data.targetBomId,
    afterData: { baseBomId: data.baseBomId, targetBomId: data.targetBomId, storedFileId: file.id, filename, materialCount: report.materials.summary.targetMaterials, locale: data.locale },
  })
  return { storedFileId: file.id, filename, size: stored.size, baseBomId: data.baseBomId, targetBomId: data.targetBomId }
}
