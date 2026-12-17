import type { Payload } from 'payload'

import { deleteObject } from '@/lib/storage/objectStorage'

// 按「导入任务」的 ID 把这一次上传建出来的东西删掉：BOM、行、候选、复核结论、评论、匹配运行、暂存行、源文件（记录与对象）和相关审计。
// 只动这个任务名下的记录，ID 都是先查出来再按 ID 删。指向这些表的关联在库层面一律是 SET NULL 或 CASCADE，删上级记录不用先逐个表去解
// （但复核结论、候选这些按行挂的记录删行时会变成指向空行的孤儿，所以先按行 ID 删掉它们）
const CHUNK = 300
const chunksOf = (ids: string[]): string[][] => Array.from({ length: Math.ceil(ids.length / CHUNK) }, (_, index) => ids.slice(index * CHUNK, (index + 1) * CHUNK))

export const removeImportedByJob = async (payload: Payload, importJobId: string): Promise<boolean> => {
  const job = (await payload.findByID({ collection: 'import-jobs', id: importJobId, depth: 0, overrideAccess: true }).catch(() => null)) as Record<string, unknown> | null
  if (!job) return false

  const sourceFileId = String(job.sourceFile ?? '')
  const sourceFile = sourceFileId
    ? ((await payload.findByID({ collection: 'stored-files', id: sourceFileId, depth: 0, overrideAccess: true }).catch(() => null)) as Record<string, unknown> | null)
    : null

  const bomFileId = String((job.finalStats as Record<string, unknown> | undefined)?.bomFile ?? '')
  if (bomFileId) {
    const idsUnderBom = async (collection: 'bom-rows' | 'matching-runs') =>
      (await payload.find({ collection, where: { bomFile: { equals: bomFileId } }, limit: 5000, depth: 0, overrideAccess: true })).docs.map((doc) => String(doc.id))
    const rowIds = await idsUnderBom('bom-rows')
    const runIds = await idsUnderBom('matching-runs')
    for (const collection of ['matching-candidates', 'bom-row-reviews', 'bom-row-comments'] as const) {
      for (const part of chunksOf(rowIds)) await payload.delete({ collection, where: { bomRow: { in: part } }, overrideAccess: true })
    }
    for (const part of chunksOf(rowIds)) await payload.delete({ collection: 'bom-rows', where: { id: { in: part } }, overrideAccess: true })
    for (const part of chunksOf(runIds)) await payload.delete({ collection: 'matching-runs', where: { id: { in: part } }, overrideAccess: true })
    for (const part of chunksOf([bomFileId, ...rowIds, ...runIds])) {
      await payload.delete({ collection: 'audit-logs', where: { targetId: { in: part } }, overrideAccess: true })
    }
    await payload.delete({ collection: 'bom-files', where: { id: { equals: bomFileId } }, overrideAccess: true })
  }

  await payload.delete({ collection: 'staging-bom-rows', where: { importJob: { equals: importJobId } }, overrideAccess: true })
  await payload.delete({ collection: 'audit-logs', where: { targetId: { equals: importJobId } }, overrideAccess: true })
  await payload.delete({ collection: 'import-jobs', where: { id: { equals: importJobId } }, overrideAccess: true })
  if (sourceFileId) await payload.delete({ collection: 'stored-files', where: { id: { equals: sourceFileId } }, overrideAccess: true })
  if (sourceFile?.storageKey) await deleteObject(String(sourceFile.bucket ?? ''), String(sourceFile.storageKey)).catch(() => undefined)
  return true
}
