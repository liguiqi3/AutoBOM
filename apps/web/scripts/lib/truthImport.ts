import { sha256File, truthRecordsImporter } from '@autobom/importers'

import { markImportFailed, resolveTruthExpectedMaterials } from '../../src/modules/conversion'
import { getPayloadClient } from '../../src/lib/payload'

// 真值表的命令行导入：全部行进暂存，有效行写 truth-records。
// pnpm import:truth 是它的薄封装；核心逻辑放在这里是为了能被测试直接调用
export const importTruthFromCli = async (file: string) => {
  const payload = await getPayloadClient()
  const hash = await sha256File(file)

  const importJob = await payload.create({
    collection: 'import-jobs',
    data: {
      jobType: 'truth_import',
      sourceHash: hash,
      status: 'running',
      retryCount: 0,
      rollbackable: true,
    },
    overrideAccess: true,
  })

  try {
    // 「期望物料」一列换成物料库里的物料（与后台导入同一个函数）：对不上的行带着校验错误，只进暂存
    const records = await resolveTruthExpectedMaterials(
      payload,
      truthRecordsImporter.validate(truthRecordsImporter.normalize(await truthRecordsImporter.parse(file))),
    )

    // 幂等（文件级，与后台上传面板的导出口径一致）：先清除库里同签名的既有记录，再写入本次文件的内容。
    // 此前直接逐条新建，同一份文件每导入一次就多出一批重复的真值记录（集合上没有唯一约束兜底）
    const signatures = [
      ...new Set(
        records
          .filter((record) => record.validationErrors.length === 0)
          .map((record) => record.normalized.inputSignature)
          .filter(Boolean),
      ),
    ]
    for (let offset = 0; offset < signatures.length; offset += 500) {
      await payload.delete({
        collection: 'truth-records',
        where: { inputSignature: { in: signatures.slice(offset, offset + 500) } },
        overrideAccess: true,
      })
    }

    let committed = 0
    for (const record of records) {
      await payload.create({
        collection: 'staging-truth-records',
        data: {
          importJob: importJob.id,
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
        data: {
          ...record.normalized,
          sourceImportJob: importJob.id,
        },
        overrideAccess: true,
      })
      committed += 1
    }

    const invalid = records.filter((record) => record.validationErrors.length > 0)
    await payload.update({
      collection: 'import-jobs',
      id: importJob.id,
      data: { status: 'completed', finalStats: { committed, invalid: invalid.length, total: records.length } },
      overrideAccess: true,
    })

    // 命令行看不到暂存记录：没写进去的行数与原因（至多 10 条）跟着结果一起打出来，
    // 例如「期望物料」一列里对不上物料库的写法；全部原因在后台这条导入任务的暂存记录里
    return {
      importJob: String(importJob.id),
      committed,
      invalid: invalid.length,
      total: records.length,
      issues: invalid.flatMap((record) => record.validationErrors).slice(0, 10),
    }
  } catch (error) {
    // 失败时把任务置为失败并记录原因；此前异常直接抛出，任务永远停在「运行中」
    await markImportFailed(importJob.id, error)
    throw error
  }
}
