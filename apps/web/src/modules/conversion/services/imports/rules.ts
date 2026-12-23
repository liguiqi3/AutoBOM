import path from 'path'

import type { Job } from 'bullmq'
import type { Payload } from 'payload'

import { classificationRulesImporter, packageRulesImporter, regexPatternsImporter } from '@autobom/importers'

import { getPayloadClient } from '@/lib/payload'
import { markImportCompleted, markImportFailed, markImportRunning, materializeStoredFile } from './shared'

export type AdminImportJobData = {
  importJobId: string
  storedFileId: string
  triggeredBy?: string
  // 物料导入写进哪个物料库（清单第 205 节）；别的类型与早于物料库的任务没有这一项
  libraryId?: string
}

const pickRuleImporter = (filename: string) => {
  const kind = path.basename(filename)
  if (kind.includes('pattern')) return regexPatternsImporter
  if (kind.includes('Package')) return packageRulesImporter
  return classificationRulesImporter
}

// 规则 JSON 导入：同 hash 幂等（复用 legacy-{文件名}-{hash8} 版本），全部行先进 staging
export const processRuleImport = async (job: Job<AdminImportJobData>) => {
  const payload: Payload = await getPayloadClient()
  const { importJobId, storedFileId } = job.data
  try {
    await markImportRunning(importJobId)
    const materialized = await materializeStoredFile(payload, storedFileId)
    const { tempFile, sha256, originalFilename } = materialized
    try {
    const kind = path.basename(tempFile)
    const versionCode = `legacy-${kind}-${sha256.slice(0, 8)}`

    // 幂等：同 hash 版本已存在则复用。草稿版本清空旧规则后重插；
    // 已发布/已归档版本不可变（集合钩子拦截删改），内容未变化即视为幂等成功，只登记暂存与任务结果
    const existing = await payload.find({
      collection: 'rule-versions',
      where: { versionCode: { equals: versionCode } },
      limit: 1,
      overrideAccess: true,
    })
    const existingVersion = existing.docs[0]
    const skipFormalWrite = Boolean(existingVersion && existingVersion.status !== 'draft')
    let ruleVersionId: string
    if (existingVersion) {
      ruleVersionId = existingVersion.id
      if (!skipFormalWrite) {
        for (const collection of ['classification-rules', 'regex-patterns', 'package-rules'] as const) {
          await payload.delete({ collection, where: { ruleVersion: { equals: ruleVersionId } }, overrideAccess: true })
        }
      }
    } else {
      const created = await payload.create({
        collection: 'rule-versions',
        data: {
          versionCode,
          status: 'draft',
          description: `从 ${kind} 导入的旧 JSON 规则（Web 上传）`,
          hash: sha256,
          sourceImportJob: importJobId,
        },
        overrideAccess: true,
      })
      ruleVersionId = created.id
    }

    const importer = pickRuleImporter(tempFile)
    const records = importer.validate(importer.normalize(await importer.parse(tempFile)) as any) as any[]

    for (const record of records) {
      await payload.create({
        collection: 'staging-rule-records',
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
      if (skipFormalWrite) continue
      if (importer === regexPatternsImporter) {
        await payload.create({
          collection: 'regex-patterns',
          data: { ruleVersion: ruleVersionId, ...record.normalized },
          overrideAccess: true,
        })
      } else if (importer === packageRulesImporter) {
        await payload.create({
          collection: 'package-rules',
          data: {
            ruleVersion: ruleVersionId,
            ...record.normalized,
            aliases: record.normalized.aliases.map((value: string) => ({ value })),
          },
          overrideAccess: true,
        })
      } else {
        await payload.create({
          collection: 'classification-rules',
          data: { ruleVersion: ruleVersionId, ...record.normalized },
          overrideAccess: true,
        })
      }
    }

    const valid = records.filter((record) => record.validationErrors.length === 0).length
    const finalStats = {
      ruleVersion: ruleVersionId,
      versionCode,
      source: originalFilename,
      total: records.length,
      valid,
      invalid: records.length - valid,
      reusedExistingVersion: Boolean(existingVersion),
      formalWriteSkipped: skipFormalWrite,
    }
    // 这次导入新建了草稿版本时才能回滚（撤销 = 删掉这个版本）；复用了已有版本的那次没有可撤销的
    await markImportCompleted(importJobId, finalStats, { rollbackable: !existingVersion })
    return finalStats
    } finally {
      await materialized.cleanup()
    }
  } catch (error) {
    await markImportFailed(importJobId, error, job.attemptsMade + 1)
    throw error
  }
}
