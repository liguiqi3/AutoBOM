import { getPayload, type Payload, type Where } from 'payload'

import config from '../../src/payload.config.js'

const chunk = <T>(items: T[], size = 300): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size))

// 分页取完某集合满足条件的文档（只取 id 与指定字段）
const loadAll = async <T>(payload: Payload, collection: Parameters<Payload['find']>[0]['collection'], where: Where, select: Record<string, boolean>) => {
  const docs: T[] = []
  let page = 1
  for (;;) {
    const result = await payload.find({ collection, where, limit: 500, page, depth: 0, overrideAccess: true, select })
    docs.push(...(result.docs as T[]))
    if (!result.hasNextPage) return docs
    page += 1
  }
}

const removeByIds = async (payload: Payload, collection: Parameters<Payload['delete']>[0]['collection'], ids: string[]) => {
  for (const part of chunk(ids)) {
    await payload.delete({ collection, where: { id: { in: part } }, overrideAccess: true })
  }
}

/**
 * 清理端到端剧本产生的业务数据（文件名以 e2e-bom- 开头的 BOM 及其行、候选、确认、运行、任务、文件与审计）。
 * 业务库中按产品语义不删除历史记录；这里的清理只针对自动化测试造出的夹具数据，按依赖顺序删除。
 * 返回清理的 BOM 文件数。
 */
export async function cleanupE2eArtifacts(): Promise<number> {
  const payload = await getPayload({ config })
  const files = await loadAll<{ id: string; importJob: string | null; file: string | null }>(
    payload,
    'bom-files',
    { versionLabel: { like: 'e2e-bom-%' } },
    { id: true, importJob: true, file: true },
  )
  if (files.length === 0) return 0

  const fileIds = files.map((file) => String(file.id))
  const rows = await loadAll<{ id: string }>(payload, 'bom-rows', { bomFile: { in: fileIds } }, { id: true })
  const runs = await loadAll<{ id: string; stats: { conversionFile?: string } | null }>(
    payload,
    'matching-runs',
    { bomFile: { in: fileIds } },
    { id: true, stats: true },
  )
  const rowIds = rows.map((row) => String(row.id))
  const runIds = runs.map((run) => String(run.id))
  const storedFileIds = [
    ...files.map((file) => (file.file ? String(file.file) : '')),
    ...runs.map((run) => (typeof run.stats?.conversionFile === 'string' ? run.stats.conversionFile : '')),
  ].filter(Boolean)
  const importJobIds = files.map((file) => (file.importJob ? String(file.importJob) : '')).filter(Boolean)

  // 先删依赖方，再删被依赖方；审计记录按目标 ID 一并清理
  await removeByIds(payload, 'matching-candidates', rowIds.length ? await dependentIds(payload, 'matching-candidates', 'bomRow', rowIds) : [])
  await removeByIds(payload, 'bom-row-reviews', rowIds.length ? await dependentIds(payload, 'bom-row-reviews', 'bomRow', rowIds) : [])
  // 行评论（阶段 3-4）：行下有评论时行删不掉（删除前守卫），先清
  const commentIds = rowIds.length ? await dependentIds(payload, 'bom-row-comments', 'bomRow', rowIds) : []
  await removeByIds(payload, 'bom-row-comments', commentIds)
  await removeByIds(payload, 'bom-rows', rowIds)
  await removeByIds(payload, 'matching-runs', runIds)
  // 导入任务被暂存记录引用时不可删除（删除前守卫）：先清这些夹具任务的暂存行
  for (const collection of ['staging-bom-rows', 'staging-material-records', 'staging-rule-records', 'staging-truth-records'] as const) {
    await removeByIds(payload, collection, importJobIds.length ? await dependentIds(payload, collection, 'importJob', importJobIds) : [])
  }
  await removeByIds(payload, 'import-jobs', importJobIds)
  await removeByIds(payload, 'bom-files', fileIds)
  await removeByIds(payload, 'stored-files', [...new Set(storedFileIds)])
  await removeByIds(payload, 'audit-logs', [...fileIds, ...rowIds, ...runIds, ...importJobIds, ...commentIds])
  return files.length
}

// 候选/确认按 bomRow 关联：取出这些行下的记录 ID
const dependentIds = async (payload: Payload, collection: Parameters<Payload['find']>[0]['collection'], field: string, rowIds: string[]) => {
  const ids: string[] = []
  for (const part of chunk(rowIds)) {
    ids.push(...(await loadAll<{ id: string }>(payload, collection, { [field]: { in: part } }, { id: true })).map((doc) => String(doc.id)))
  }
  return ids
}
