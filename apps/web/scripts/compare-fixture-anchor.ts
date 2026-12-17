import 'dotenv/config'

import { createHash } from 'crypto'
import { readFile } from 'fs/promises'
import path from 'path'

import ExcelJS from 'exceljs'
import { Client } from 'pg'

import { processBomImport } from '../src/worker/importWorker'
import { getPayloadClient } from '../src/lib/payload'
import { putObject } from '../src/lib/storage/objectStorage'
import { requireArg } from './args'

// 新旧系统样本对比锚点（PRD §20.4）：
// 输入 BOM 跑新系统全链路，与旧桌面系统输出 final_output_test.xlsx 逐行对比
// 对齐键：位号；指标：行数一致性、类别识别一致率、候选 Top1 物料一致率

const MARKER_TEXTS = new Set([
  'PN匹配结果',
  '全关参绝对精准匹配',
  '非全关参相对精准匹配',
  '本地无匹配料',
  '以设定关参档位的查询结果',
])

type OldLine = {
  index: number
  refdes: string
  category: string
  topMaterialCode: string
}

const cellText = (cell: ExcelJS.Cell) => {
  const value = cell.value
  if (value == null) return ''
  if (typeof value === 'object') {
    const rich = (value as { richText?: { text: string }[] }).richText
    if (rich) return rich.map((part) => part.text).join('')
    const result = (value as { result?: unknown }).result
    if (result != null) return String(result)
    const text = (value as { text?: unknown }).text
    return text == null ? '' : String(text)
  }
  return String(value)
}

const parseOldOutput = async (file: string) => {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.readFile(file)
  const worksheet = workbook.worksheets[0]

  const byIndex = new Map<number, OldLine>()
  let dataRows = 0
  worksheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return
    const index = Number(cellText(row.getCell(1)))
    if (!Number.isFinite(index) || index <= 0) return
    dataRows += 1
    const refdes = cellText(row.getCell(4)).trim()
    const category = cellText(row.getCell(8)).trim()
    const materialCode = cellText(row.getCell(11)).trim()
    const existing = byIndex.get(index)
    if (!existing) {
      byIndex.set(index, {
        index,
        refdes,
        category,
        topMaterialCode: materialCode && !MARKER_TEXTS.has(materialCode) ? materialCode : '',
      })
      return
    }
    // 同一序号下的候选行：记录首个非标记的物料编号作为旧系统 Top1
    if (!existing.topMaterialCode && materialCode && !MARKER_TEXTS.has(materialCode)) {
      existing.topMaterialCode = materialCode
    }
  })
  return { lines: [...byIndex.values()].sort((a, b) => a.index - b.index), dataRows }
}

const looseCategoryEquals = (left: string, right: string) => {
  if (!left || !right) return false
  return left === right || left.includes(right) || right.includes(left)
}

const input = path.resolve(requireArg('input'))
const oldOutput = path.resolve(requireArg('old-output'))
// 客户名称必填：历史样本与客户数据都不随公开仓库提供，这里不设默认客户
const customerName = requireArg('customer')

const payload = await getPayloadClient()
const customer = await payload.find({
  collection: 'customers',
  where: { name: { equals: customerName } },
  limit: 1,
  overrideAccess: true,
})
if (!customer.docs[0]) throw new Error(`找不到客户：${customerName}`)

const admin = await payload.find({
  collection: 'users',
  where: { email: { equals: 'admin@autobom.local' } },
  limit: 1,
  overrideAccess: true,
})
const uploadedBy = admin.docs[0]?.id

const buffer = await readFile(input)
const sha256 = createHash('sha256').update(buffer).digest('hex')
const originalFilename = path.basename(input)
const existingFile = await payload.find({
  collection: 'stored-files',
  where: { and: [{ sha256: { equals: sha256 } }, { originalFilename: { equals: originalFilename } }] },
  limit: 1,
  overrideAccess: true,
})
const storedFile = existingFile.docs[0]
  ? existingFile.docs[0]
  : await (async () => {
      const stored = await putObject({
        type: 'bom',
        originalFilename,
        buffer,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      })
      return payload.create({
        collection: 'stored-files',
        data: {
          filename: stored.filename,
          originalFilename,
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          size: stored.size,
          sha256: stored.sha256,
          storageKey: stored.storageKey,
          bucket: stored.bucket,
          uploadedBy,
          sourceType: 'bom',
        },
        overrideAccess: true,
      })
    })()

const importJob = await payload.create({
  collection: 'import-jobs',
  data: {
    jobType: 'bom_import',
    sourceFile: storedFile.id,
    sourceHash: storedFile.sha256,
    status: 'queued',
    retryCount: 0,
    rollbackable: true,
    triggeredBy: uploadedBy,
    stagingStats: { customerId: customer.docs[0].id, anchorCompare: true },
  },
  overrideAccess: true,
})

const result = await processBomImport({
  data: { importJobId: importJob.id, storedFileId: storedFile.id, customerId: customer.docs[0].id, uploadedBy },
} as any)

const old = await parseOldOutput(oldOutput)

const client = new Client({ connectionString: process.env.DATABASE_URL })
await client.connect()
try {
  const rows = await client.query(
    `select br.row_no, br.refdes, br.normalized_data -> 'category' as category,
            (select m.material_code from matching_candidates mc join materials m on m.id = mc.material_id
             where mc.bom_row_id = br.id and mc.rank = 1 limit 1) as top_material_code
     from bom_rows br where br.bom_file_id = $1 order by br.row_no`,
    [result.bomFileId],
  )

  const oldByRefdes = new Map(old.lines.filter((line) => line.refdes).map((line) => [line.refdes, line]))
  let aligned = 0
  let categoryAgreed = 0
  let top1Comparable = 0
  let top1Agreed = 0
  const diffs: { refdes: string; oldCategory: string; newCategory: string }[] = []

  for (const row of rows.rows) {
    const oldLine = oldByRefdes.get(String(row.refdes || '').trim())
    if (!oldLine) continue
    aligned += 1
    const newCategory = String(row.category || '').trim()
    if (looseCategoryEquals(oldLine.category, newCategory)) categoryAgreed += 1
    else diffs.push({ refdes: oldLine.refdes, oldCategory: oldLine.category, newCategory })
    if (oldLine.topMaterialCode) {
      top1Comparable += 1
      if (oldLine.topMaterialCode === String(row.top_material_code || '')) top1Agreed += 1
    }
  }

  console.log(
    JSON.stringify(
      {
        input: originalFilename,
        customer: customerName,
        bomFileId: result.bomFileId,
        oldLines: old.lines.length,
        oldOutputDataRows: old.dataRows,
        newValidRows: result.summary.valid,
        alignedRows: aligned,
        categoryAgreed,
        categoryAgreementRate: aligned > 0 ? categoryAgreed / aligned : 0,
        top1Comparable,
        top1Agreed,
        top1AgreementRate: top1Comparable > 0 ? top1Agreed / top1Comparable : 0,
        categoryDiffs: diffs.slice(0, 20),
      },
      null,
      2,
    ),
  )
} finally {
  await client.end()
}

process.exit(0)
