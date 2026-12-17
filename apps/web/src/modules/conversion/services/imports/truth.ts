import type { Job } from 'bullmq'
import type { Payload } from 'payload'

import { truthRecordsImporter } from '@autobom/importers'

import { getPayloadClient } from '@/lib/payload'
import { markImportCompleted, markImportFailed, markImportRunning, materializeStoredFile } from './shared'
import { resolveTruthExpectedMaterials } from './truthExpectedMaterial'
import type { AdminImportJobData } from './rules'

// 真值表导入：全部行进 staging，valid 行写 truth-records；重试/重跑前清理本任务遗留（幂等）
export const processTruthImport = async (job: Job<AdminImportJobData>) => {
  const payload: Payload = await getPayloadClient()
  const { importJobId, storedFileId } = job.data
  try {
    await markImportRunning(importJobId)
    const materialized = await materializeStoredFile(payload, storedFileId)
    const { tempFile, sha256 } = materialized
    try {

    // 幂等：清理上次尝试遗留的暂存与正式记录
    await payload.delete({
      collection: 'staging-truth-records',
      where: { importJob: { equals: importJobId } },
      overrideAccess: true,
    })
    await payload.delete({
      collection: 'truth-records',
      where: { sourceImportJob: { equals: importJobId } },
      overrideAccess: true,
    })

    // 「期望物料」一列换成物料库里的物料：对不上的行带着校验错误，与签名缺失的行一样只进暂存
    const records = await resolveTruthExpectedMaterials(
      payload,
      truthRecordsImporter.validate(truthRecordsImporter.normalize(await truthRecordsImporter.parse(tempFile))),
    )

    // 幂等（文件级）：按 inputSignature 清除既有记录后重插——无论此前由哪个任务导入
    const uniqueSignatures = [...new Set(
      records
        .filter((record) => record.validationErrors.length === 0)
        .map((record) => record.normalized.inputSignature)
        .filter(Boolean),
    )]
    for (let offset = 0; offset < uniqueSignatures.length; offset += 500) {
      await payload.delete({
        collection: 'truth-records',
        where: { inputSignature: { in: uniqueSignatures.slice(offset, offset + 500) } },
        overrideAccess: true,
      })
    }

    let committed = 0
    for (const record of records) {
      await payload.create({
        collection: 'staging-truth-records',
        data: {
          importJob: importJobId,
          sourceFile: storedFileId,
          rowNo: record.rowNo,
          rawPayload: record.raw,
          normalizedPayload: record.normalized,
          validationStatus: record.validationErrors.length > 0 ? 'invalid' : 'valid',
          validationErrors: record.validationErrors,
          dedupeKey: record.dedupeKey,
        },
        overrideAccess: true,
      })
      if (record.validationErrors.length > 0) continue
      await payload.create({
        collection: 'truth-records',
        data: { ...record.normalized, sourceImportJob: importJobId },
        overrideAccess: true,
      })
      committed += 1
    }

    // 没写进去的行带着原因进统计：任务详情页的「正式写入统计」看得到行号与说明（至多前 50 条，全部原因在这条任务的暂存记录里）
    const invalidRecords = records.filter((record) => record.validationErrors.length > 0)
    const finalStats = {
      total: records.length,
      committed,
      invalid: invalidRecords.length,
      issues: invalidRecords.flatMap((record) => record.validationErrors).slice(0, 50),
    }
    await markImportCompleted(importJobId, finalStats)
    return finalStats
    } finally {
      await materialized.cleanup()
    }
  } catch (error) {
    await markImportFailed(importJobId, error, job.attemptsMade + 1)
    throw error
  }
}
