import 'dotenv/config'

import { createHash } from 'crypto'
import { access, mkdir, readdir, readFile, writeFile } from 'fs/promises'
import path from 'path'

import { Client } from 'pg'

import { bomImporter } from '@autobom/importers'
import { getFileExtension, isSupportedWorkbookExtension } from '@autobom/importers/shared/workbook-support'

import { processBomImport } from '../src/worker/importWorker'
import { getPayloadClient } from '../src/lib/payload'
import { putObject } from '../src/lib/storage/objectStorage'
import { getArg } from './args'

// 历史样本回归：一批历史样本各跑一遍新系统的全链路，产出对比报告的数据。
// 样本清单（文件路径、归属客户、备注）是私有数据，不随公开仓库提供：放在仓库根目录的 test_bom/fixture-batch.json
// （历史样本本身也在 test_bom/ 里），形如 [{ "file": "test_bom/某份.xlsx", "customer": "客户编码", "note": "可选的备注" }]
type FixtureSample = { file: string; customer: string; note?: string }

const loadSamples = async (): Promise<FixtureSample[]> => {
  const manifest = path.resolve(process.cwd(), '..', '..', 'test_bom', 'fixture-batch.json')
  const raw = await readFile(manifest, 'utf8').catch(() => null)
  if (raw === null) {
    console.error(`找不到样本清单 ${manifest}。历史样本与清单是私有数据，不随公开仓库提供：把它们放回仓库的 test_bom/ 再跑。`)
    process.exit(2)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    console.error(`样本清单不是合法的 JSON：${manifest}`)
    process.exit(2)
  }
  if (!Array.isArray(parsed)) {
    console.error(`样本清单应当是数组：${manifest}`)
    process.exit(2)
  }
  return parsed.filter(
    (item): item is FixtureSample =>
      typeof item === 'object' && item !== null && typeof (item as FixtureSample).file === 'string' && typeof (item as FixtureSample).customer === 'string',
  )
}
const SAMPLES = await loadSamples()

const root = path.resolve(process.cwd(), '../..')

// 部分历史文件名含不间断空格（U+00A0）等 Unicode 空白：精确路径 miss 时按规范化名逐级解析
const resolveSamplePath = async (relative: string): Promise<string> => {
  const direct = path.join(root, relative)
  try {
    await access(direct)
    return direct
  } catch {
    let current = root
    for (const segment of relative.split('/')) {
      const entries = await readdir(current)
      const normalized = segment.replace(/\s/g, ' ')
      const hit = entries.find((entry) => entry.replace(/\s/g, ' ') === normalized)
      if (!hit) return direct
      current = path.join(current, hit)
    }
    return current
  }
}

const findCustomer = async (payload: Awaited<ReturnType<typeof getPayloadClient>>, code: string) => {
  const customer = await payload.find({
    collection: 'customers',
    where: { or: [{ code: { equals: code } }, { name: { equals: code } }] },
    limit: 1,
    overrideAccess: true,
  })
  if (!customer.docs[0]) throw new Error(`找不到客户：${code}`)
  return customer.docs[0]
}

const findAdminUser = async (payload: Awaited<ReturnType<typeof getPayloadClient>>) => {
  const user = await payload.find({
    collection: 'users',
    where: { email: { equals: 'admin@autobom.local' } },
    limit: 1,
    overrideAccess: true,
  })
  return user.docs[0]?.id
}

const ensureStoredFile = async (
  payload: Awaited<ReturnType<typeof getPayloadClient>>,
  file: string,
  uploadedBy?: string,
) => {
  const buffer = await readFile(file)
  const sha256 = createHash('sha256').update(buffer).digest('hex')
  const originalFilename = path.basename(file)

  const existing = await payload.find({
    collection: 'stored-files',
    where: { and: [{ sha256: { equals: sha256 } }, { originalFilename: { equals: originalFilename } }] },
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

type SampleStats = {
  top1BySource: Record<string, number>
  truthConfirmed: number
  truthConflict: number
  candidates: number
}

const collectStats = async (bomFileId: string): Promise<SampleStats> => {
  const client = new Client({ connectionString: process.env.DATABASE_URL })
  await client.connect()
  try {
    const top1 = await client.query(
      `select mc.match_source, count(*) as n
       from bom_rows br
       join matching_candidates mc on mc.bom_row_id = br.id and mc.rank = 1
       where br.bom_file_id = $1
       group by 1`,
      [bomFileId],
    )
    const truth = await client.query(
      `select
         count(*) filter (where mc.score_breakdown ->> 'truthCategoryConfirmed' = 'true') as confirmed,
         count(*) filter (where mc.score_breakdown ->> 'truthCategoryConflict' = 'true') as conflict,
         count(*) as total
       from matching_candidates mc
       join bom_rows br on br.id = mc.bom_row_id
       where br.bom_file_id = $1`,
      [bomFileId],
    )
    const top1BySource: Record<string, number> = {}
    for (const row of top1.rows) top1BySource[row.match_source] = Number(row.n)
    return {
      top1BySource,
      truthConfirmed: Number(truth.rows[0]?.confirmed || 0),
      truthConflict: Number(truth.rows[0]?.conflict || 0),
      candidates: Number(truth.rows[0]?.total || 0),
    }
  } finally {
    await client.end()
  }
}

const payload = await getPayloadClient()
const uploadedBy = await findAdminUser(payload)
const results: unknown[] = []

for (const sample of SAMPLES) {
  const file = await resolveSamplePath(sample.file)
  const startedAt = Date.now()
  const base = { sample: path.basename(sample.file), customer: sample.customer, note: sample.note }
  try {
    if (!isSupportedWorkbookExtension(getFileExtension(sample.file))) {
      results.push({ ...base, ok: false, error: `不支持的文件扩展名：${getFileExtension(sample.file)}` })
      continue
    }
    const probe = await bomImporter.probe(file)
    if (!probe.matched) {
      results.push({ ...base, ok: false, error: probe.reason || '文件探测未通过' })
      continue
    }

    const customer = await findCustomer(payload, sample.customer)
    const storedFile = await ensureStoredFile(payload, file, uploadedBy)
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
        stagingStats: { customerId: customer.id, fixtureBatch: true },
      },
      overrideAccess: true,
    })

    const result = await processBomImport({
      data: { importJobId: importJob.id, storedFileId: storedFile.id, customerId: customer.id, uploadedBy },
    } as any)
    const stats = await collectStats(result.bomFileId)
    results.push({
      ...base,
      ok: true,
      durationMs: Date.now() - startedAt,
      summary: result.summary,
      bomFileId: result.bomFileId,
      matchingRunId: result.matchingRunId,
      ...stats,
    })
    console.log(JSON.stringify({ ok: true, sample: base.sample, summary: result.summary }))
  } catch (error) {
    results.push({
      ...base,
      ok: false,
      durationMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
    })
    console.log(JSON.stringify({ ok: false, sample: base.sample, error: error instanceof Error ? error.message : String(error) }))
  }
}

const outputFile = path.resolve(getArg('output', path.join(root, 'storage/fixtures/batch-results.json'))!)
await mkdir(path.dirname(outputFile), { recursive: true })
await writeFile(outputFile, JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2), 'utf8')
console.log(JSON.stringify({ outputFile, total: results.length, ok: results.filter((item: any) => item.ok).length }))
process.exit(0)
