import 'dotenv/config'

import { createHash } from 'crypto'
import { mkdir, readFile } from 'fs/promises'
import path from 'path'

import ExcelJS from 'exceljs'
import { Client } from 'pg'

import { processBomImport } from '../src/worker/importWorker'
import { getPayloadClient } from '../src/lib/payload'
import { putObject } from '../src/lib/storage/objectStorage'
import { getArg, requireArg } from './args'

const findCustomer = async (code: string) => {
  const payload = await getPayloadClient()
  const customer = await payload.find({
    collection: 'customers',
    where: {
      or: [{ code: { equals: code } }, { name: { equals: code } }],
    },
    limit: 1,
    overrideAccess: true,
  })

  if (!customer.docs[0]) throw new Error(`找不到客户：${code}`)
  return customer.docs[0]
}

const findAdminUser = async () => {
  const payload = await getPayloadClient()
  const user = await payload.find({
    collection: 'users',
    where: { email: { equals: 'admin@autobom.local' } },
    limit: 1,
    overrideAccess: true,
  })
  return user.docs[0]?.id
}

const createStoredFile = async (file: string, uploadedBy?: string) => {
  const payload = await getPayloadClient()
  const buffer = await readFile(file)
  const sha256 = createHash('sha256').update(buffer).digest('hex')
  const originalFilename = path.basename(file)

  const existing = await payload.find({
    collection: 'stored-files',
    where: {
      and: [
        { sha256: { equals: sha256 } },
        { originalFilename: { equals: originalFilename } },
        { sourceType: { equals: 'bom' } },
      ],
    },
    limit: 1,
    overrideAccess: true,
  })
  if (existing.docs[0]) return existing.docs[0]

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
}

const exportResult = async (bomFileId: string, outputFile: string) => {
  const client = new Client({ connectionString: process.env.DATABASE_URL })
  await client.connect()
  try {
    const result = await client.query(
      `select
        br.row_no,
        br.refdes,
        br.customer_part_number,
        br.manufacturer_p_n as bom_manufacturer_pn,
        br.description,
        br.qty,
        br.package_raw,
        br.current_status,
        mc.rank,
        mc.score,
        mc.match_source,
        mc.reason_summary,
        m.material_code,
        m.normalized_name,
        m.manufacturer,
        m.manufacturer_p_n as matched_manufacturer_pn,
        m.lifecycle_status
      from bom_rows br
      left join matching_candidates mc on mc.bom_row_id = br.id
      left join materials m on m.id = mc.material_id
      where br.bom_file_id = $1
      order by br.row_no, mc.rank`,
      [bomFileId],
    )

    await mkdir(path.dirname(outputFile), { recursive: true })
    const workbook = new ExcelJS.Workbook()
    const worksheet = workbook.addWorksheet('匹配结果')
    worksheet.columns = [
      { header: 'BOM行号', key: 'row_no', width: 10 },
      { header: '位号', key: 'refdes', width: 24 },
      { header: '客户编码', key: 'customer_part_number', width: 18 },
      { header: '客户BOM PN', key: 'bom_manufacturer_pn', width: 24 },
      { header: '描述', key: 'description', width: 44 },
      { header: '数量', key: 'qty', width: 8 },
      { header: '封装', key: 'package_raw', width: 14 },
      { header: '状态', key: 'current_status', width: 14 },
      { header: '候选排序', key: 'rank', width: 10 },
      { header: '得分', key: 'score', width: 8 },
      { header: '来源', key: 'match_source', width: 12 },
      { header: '匹配依据', key: 'reason_summary', width: 34 },
      { header: '物料编码', key: 'material_code', width: 16 },
      { header: '物料名称', key: 'normalized_name', width: 20 },
      { header: '制造厂商', key: 'manufacturer', width: 18 },
      { header: '匹配PN', key: 'matched_manufacturer_pn', width: 24 },
      { header: '生命周期', key: 'lifecycle_status', width: 12 },
    ]
    worksheet.addRows(result.rows)
    worksheet.views = [{ state: 'frozen', ySplit: 1 }]
    await workbook.xlsx.writeFile(outputFile)
    return { outputFile, rows: result.rowCount }
  } finally {
    await client.end()
  }
}

const file = path.resolve(requireArg('file'))
// 客户编码必填：示例文件与客户数据都不随公开仓库提供，这里不设默认客户
const customerCode = requireArg('customer')
const outputFile = path.resolve(getArg('output', 'storage/demo/bom-demo-output.xlsx') ?? 'storage/demo/bom-demo-output.xlsx')

const payload = await getPayloadClient()
const customer = await findCustomer(customerCode)
const uploadedBy = await findAdminUser()
const storedFile = await createStoredFile(file, uploadedBy)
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
    stagingStats: { customerId: customer.id, demo: true },
  },
  overrideAccess: true,
})

const result = await processBomImport({
  data: {
    importJobId: importJob.id,
    storedFileId: storedFile.id,
    customerId: customer.id,
    uploadedBy,
    needGearQuery: getArg('gear', '') === 'on',
  },
} as any)
const exported = await exportResult(result.bomFileId, outputFile)

console.log(
  JSON.stringify(
    {
      importJobId: importJob.id,
      customer: customer.name,
      bomFileId: result.bomFileId,
      matchingRunId: result.matchingRunId,
      summary: result.summary,
      outputFile: exported.outputFile,
      outputRows: exported.rows,
    },
    null,
    2,
  ),
)

process.exit(0)
