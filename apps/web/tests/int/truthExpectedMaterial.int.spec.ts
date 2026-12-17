// @vitest-environment node
import type { Job } from 'bullmq'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import ExcelJS from 'exceljs'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { importTruthFromCli } from '../../scripts/lib/truthImport'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { deleteObject, putObject, type StoredObject } from '@/lib/storage/objectStorage'
import { processTruthImport, type AdminImportJobData } from '@/modules/conversion'

// 真值表的「期望物料」一列（清单第 180 节，真实数据库）：命令行导入与后台的导入任务走同一个换法——
// 物料编码直接换；制造商 PN 只对应一只物料时才算找到；对不上的行只进暂存，带着读得懂的原因。
// 再导一次（换一条入口）不增加记录，换好的物料不变。样本在用例里现场生成，全部带唯一前缀，结束后按 ID 清理
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

describe('真值表的期望物料', () => {
  let payload: Payload
  const marker = `int-truth-em-${Date.now().toString(36)}`
  const customer = `${marker}-CUST`
  const track = { materials: [] as string[], stored: [] as string[], jobs: [] as string[] }
  const objects: StoredObject[] = []
  const materialIds: Record<string, string> = {}
  let dir = ''
  let truthFile = ''

  // 六行：按物料编码、按只对应一只物料的 PN、对应两只物料的 PN、找不到、这一格空着、没有签名
  const rows = () => [
    [customer, '^R1$', '电阻', '0603', `${marker}-M1`],
    [customer, '^R2$', '电阻', '0603', `${marker}-PN1`],
    [customer, '^R3$', '电阻', '0603', `${marker}-SHARED`],
    [customer, '^R4$', '电阻', '0603', `${marker}-NOPE`],
    [customer, '^R5$', '电阻', '0603', ''],
    ['', '', '', '', `${marker}-M1`],
  ]

  const workbookBytes = async () => {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('真值表')
    sheet.addRow(['客户名', '位号RE', '类别确认', '封装', '期望物料'])
    for (const row of rows()) sheet.addRow(row)
    return Buffer.from(await workbook.xlsx.writeBuffer())
  }

  const truthDocs = async () => {
    const found = await payload.find({
      collection: 'truth-records',
      where: { inputSignature: { like: `${customer}|%` } },
      limit: 50,
      depth: 0,
      overrideAccess: true,
      sort: 'inputSignature',
    })
    return found.docs as Array<{ inputSignature: string; expectedMaterial?: string | { id: string } | null }>
  }
  const expectedId = (doc: { expectedMaterial?: string | { id: string } | null }) =>
    doc.expectedMaterial && typeof doc.expectedMaterial === 'object' ? String(doc.expectedMaterial.id) : doc.expectedMaterial ?? null
  const stagingOf = async (jobId: string) => {
    const found = await payload.find({
      collection: 'staging-truth-records',
      where: { importJob: { equals: jobId } },
      limit: 50,
      depth: 0,
      overrideAccess: true,
      sort: 'rowNo',
    })
    return found.docs as Array<{ rowNo: number; validationStatus: string; validationErrors: Array<{ field?: string; message: string }> }>
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    dir = await mkdtemp(path.join(tmpdir(), 'autobom-truth-expected-'))
    truthFile = path.join(dir, 'truth.xlsx')
    for (const [key, partNumber] of [
      ['M1', `${marker}-PN1`],
      ['M2', `${marker}-SHARED`],
      ['M3', `${marker}-SHARED`],
    ] as const) {
      const material = await payload.create({
        collection: 'materials',
        data: { materialCode: `${marker}-${key}`, normalizedName: `物料 ${key}`, category: '电阻', manufacturerPN: partNumber, defaultPackage: '0603' },
        overrideAccess: true,
      })
      materialIds[key] = String(material.id)
      track.materials.push(String(material.id))
    }
    await writeFile(truthFile, await workbookBytes())
  })

  afterAll(async () => {
    // 只清理本用例造出来的数据：按记下来的 ID 删，审计记录另按快照里的唯一前缀认（重新导入会删掉上一轮的真值记录）
    const pool = getDbPool()
    const client = await pool.connect()
    try {
      await client.query('begin')
      await client.query(
        `DELETE FROM audit_logs
          WHERE target_id = ANY($1::text[])
             OR (target_type IN ('truth-records', 'materials', 'import-jobs', 'stored-files') AND (after_data::text LIKE $2 OR before_data::text LIKE $2))`,
        [[...track.materials, ...track.jobs, ...track.stored], `%${marker}%`],
      )
      await client.query('DELETE FROM staging_truth_records WHERE import_job_id = ANY($1::uuid[])', [track.jobs])
      await client.query('DELETE FROM truth_records WHERE input_signature LIKE $1', [`${customer}|%`])
      await client.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [track.materials])
      await client.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [track.jobs])
      await client.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [track.stored])
      await client.query('commit')
    } catch (error) {
      await client.query('rollback')
      throw error
    } finally {
      client.release()
    }
    for (const object of objects) await deleteObject(object.bucket, object.storageKey).catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })

  it('命令行导入：按物料编码与只对应一只物料的 PN 换成物料；对不上的行只进暂存，原因里写明为什么', async () => {
    const result = await importTruthFromCli(truthFile)
    track.jobs.push(result.importJob)
    // 命令行看不到暂存记录：没写进去的行数与原因跟着结果一起打出来
    expect(result).toMatchObject({ committed: 3, invalid: 3, total: 6 })
    expect(result.issues).toEqual([
      { rowNo: 4, field: 'expectedMaterial', message: `期望物料「${marker}-SHARED」是制造商 PN，在物料库里对应 2 只物料，分不出是哪一只：请改写物料编码` },
      { rowNo: 5, field: 'expectedMaterial', message: `期望物料「${marker}-NOPE」在物料库里找不到：既不是物料编码，也不是物料库里有的制造商 PN` },
      { rowNo: 7, field: 'inputSignature', message: '缺少真值输入签名' },
    ])

    const docs = await truthDocs()
    expect(docs.map((doc) => [doc.inputSignature.split('|')[1], expectedId(doc)])).toEqual([
      ['^R1$', materialIds.M1],
      ['^R2$', materialIds.M1],
      ['^R5$', null],
    ])

    const staging = await stagingOf(result.importJob)
    expect(staging.map((row) => [row.rowNo, row.validationStatus])).toEqual([
      [2, 'valid'],
      [3, 'valid'],
      [4, 'invalid'],
      [5, 'invalid'],
      [6, 'valid'],
      [7, 'invalid'],
    ])
    expect(staging[2].validationErrors).toEqual([
      {
        rowNo: 4,
        field: 'expectedMaterial',
        message: `期望物料「${marker}-SHARED」是制造商 PN，在物料库里对应 2 只物料，分不出是哪一只：请改写物料编码`,
      },
    ])
    expect(staging[3].validationErrors).toEqual([
      { rowNo: 5, field: 'expectedMaterial', message: `期望物料「${marker}-NOPE」在物料库里找不到：既不是物料编码，也不是物料库里有的制造商 PN` },
    ])
    // 没有签名的那一行只留它自己的错误：这一格虽然对得上物料库，也不算换好
    expect(staging[5].validationErrors).toHaveLength(1)
    expect(staging[5].validationErrors[0].message).toContain('真值输入签名')

    const job = await payload.findByID({ collection: 'import-jobs', id: result.importJob, depth: 0, overrideAccess: true })
    expect(job.finalStats).toMatchObject({ total: 6, committed: 3, invalid: 3 })
  }, 30_000)
  it('后台的导入任务走同一个换法：再导一次不增加记录，换好的物料不变', async () => {
    const object = await putObject({ type: 'truth', originalFilename: 'truth.xlsx', buffer: await workbookBytes(), contentType: XLSX_MIME })
    objects.push(object)
    const stored = await payload.create({
      collection: 'stored-files',
      data: {
        filename: object.filename,
        originalFilename: 'truth.xlsx',
        mimeType: XLSX_MIME,
        size: object.size,
        sha256: object.sha256,
        storageKey: object.storageKey,
        bucket: object.bucket,
        sourceType: 'truth',
      },
      overrideAccess: true,
    })
    track.stored.push(String(stored.id))
    const job = await payload.create({
      collection: 'import-jobs',
      data: { jobType: 'truth_import', sourceFile: String(stored.id), sourceHash: object.sha256, status: 'queued', retryCount: 0, rollbackable: true },
      overrideAccess: true,
    })
    track.jobs.push(String(job.id))

    const stats = await processTruthImport({
      data: { importJobId: String(job.id), storedFileId: String(stored.id) },
      attemptsMade: 0,
    } as unknown as Job<AdminImportJobData>)
    expect(stats).toMatchObject({ total: 6, committed: 3, invalid: 3 })

    const docs = await truthDocs()
    expect(docs).toHaveLength(3)
    expect(docs.map((doc) => [doc.inputSignature.split('|')[1], expectedId(doc)])).toEqual([
      ['^R1$', materialIds.M1],
      ['^R2$', materialIds.M1],
      ['^R5$', null],
    ])
    const staging = await stagingOf(String(job.id))
    // 对不上的两行（期望物料）与没有签名的那一行（它自己的错误）
    expect(staging.filter((row) => row.validationStatus === 'invalid').map((row) => [row.rowNo, row.validationErrors[0]?.field])).toEqual([
      [4, 'expectedMaterial'],
      [5, 'expectedMaterial'],
      [7, 'inputSignature'],
    ])
    const after = await payload.findByID({ collection: 'import-jobs', id: job.id, depth: 0, overrideAccess: true })
    expect(after.status).toBe('completed')
    // 后台看不到命令行打出来的原因：任务详情页的统计里带着没写进去的行的行号与说明
    expect(after.finalStats).toMatchObject({
      total: 6,
      committed: 3,
      invalid: 3,
      issues: [
        { rowNo: 4, field: 'expectedMaterial', message: `期望物料「${marker}-SHARED」是制造商 PN，在物料库里对应 2 只物料，分不出是哪一只：请改写物料编码` },
        { rowNo: 5, field: 'expectedMaterial', message: `期望物料「${marker}-NOPE」在物料库里找不到：既不是物料编码，也不是物料库里有的制造商 PN` },
        { rowNo: 7, field: 'inputSignature', message: '缺少真值输入签名' },
      ],
    })
  }, 30_000)
  it('文件里去掉这一列再导入：同签名的记录按文件重建，不再带期望物料', async () => {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('真值表')
    sheet.addRow(['客户名', '位号RE', '类别确认', '封装'])
    for (const row of rows()) sheet.addRow(row.slice(0, 4))
    const file = path.join(dir, 'truth-without-column.xlsx')
    await writeFile(file, Buffer.from(await workbook.xlsx.writeBuffer()))
    const result = await importTruthFromCli(file)
    track.jobs.push(result.importJob)
    // 没有这一列就没有对不上的行；最后那一行整行都是空的，解析时跳过（第一份文件里它的期望物料一格里写着字，所以算一行）
    expect(result).toMatchObject({ committed: 5, invalid: 0, total: 5 })
    const docs = await truthDocs()
    expect(docs.map((doc) => [doc.inputSignature.split('|')[1], expectedId(doc)])).toEqual([
      ['^R1$', null],
      ['^R2$', null],
      ['^R3$', null],
      ['^R4$', null],
      ['^R5$', null],
    ])
  }, 30_000)
})
