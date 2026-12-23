import type { Job } from 'bullmq'
import type { Payload as PayloadClient } from 'payload'

import { withBomJobLock } from '@/lib/db/bomMutex'
import { getPayloadClient } from '@/lib/payload'
import { getExportQueue } from '@/lib/queue/queues'
import { resolveCustomerName, runMatchingForBomFile } from '@/modules/matching'
import { enterReviewQueue } from '@/modules/review'

export type MatchingJobData = {
  bomFileId: string
  customerId: string
  triggeredBy?: string
  matchMode?: '性能优先' | 'MPN优先'
  // 匹配方案 ID；省略或 null 时按客户首选方案 → 客户默认方案 → 全局默认方案 → 系统默认策略
  matchingProfileId?: string | null
  // 导出语言：重跑完成后自动刷新转化结果文件时用；没有时是中文
  locale?: string
  // 物料库（清单第 205 节）：重跑时选的，入口已核对过；没有时沿用 BOM 上记的或系统库
  materialLibraryId?: string | null
}

// 重跑匹配任务：复用 runMatchingForBomFile，追加新 matching-run，历史运行保持不变；
// 通过数据库级 BOM 互斥锁（N6-01）确保同一份 BOM 不会被两个后台任务同时处理
export const processMatchingJob = async (job: Job<MatchingJobData>) => {
  const payload: PayloadClient = await getPayloadClient()
  const { bomFileId, customerId, triggeredBy } = job.data

  return withBomJobLock(bomFileId, { waitMs: 5_000 }, async () => {
    try {
      const customerName = await resolveCustomerName(payload, customerId)
      const result = await runMatchingForBomFile(payload, {
        bomFileId,
        customerId,
        triggeredBy,
        matchMode: job.data.matchMode || '性能优先',
        customerName,
        matchingProfileId: job.data.matchingProfileId ?? null,
        materialLibraryId: job.data.materialLibraryId ?? null,
      })

      await payload.update({
        collection: 'bom-files',
        id: bomFileId,
        data: { parseStatus: 'completed' },
        overrideAccess: true,
      })

      // 重跑会重新写行状态（沿用已有结论的行除外）：按待处理行数重新同步「复核完成」——重新出现待处理行的 BOM 回到队列，
      // 已经没有截止时间的按客户的复核时限补一个。失败只登记错误：重跑本身已经成功
      await enterReviewQueue(payload, { bomFileId, customerId }).catch((error: unknown) => {
        console.error(
          JSON.stringify({
            level: 'error',
            message: 'failed to sync the review queue after matching',
            jobId: job.id,
            bomFileId,
            reason: error instanceof Error ? error.message : String(error),
          }),
        )
      })

      // 重跑完成后自动刷新转化结果文件，避免详情页下载到旧版本
      await getExportQueue().add(
        'export-bom-result',
        {
          bomFileId,
          matchingRunId: result.matchingRunId,
          customerId,
          triggeredBy,
          locale: job.data.locale,
        },
        { jobId: `export-${bomFileId}-${result.matchingRunId}` },
      )

      return result
    } catch (error) {
      // runMatchingForBomFile 已把 matching-run 置 failed；此处兜底回写 BOM 文件状态
      const message = error instanceof Error ? error.message : String(error)
      await payload
        .update({
          collection: 'bom-files',
          id: bomFileId,
          data: { parseStatus: 'failed' },
          overrideAccess: true,
        })
        .catch(() => undefined)
      console.error(
        JSON.stringify({
          level: 'error',
          message: 'matching job failed',
          jobId: job.id,
          bomFileId,
          error: message,
        }),
      )
      throw error
    }
  })
}
