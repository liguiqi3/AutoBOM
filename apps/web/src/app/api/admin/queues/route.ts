import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { can, deniedMessage } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { loadQueueMonitor, operateQueueJob } from '@/lib/queue/monitor'
import { retryFailedOutboxJobs } from '@/lib/queue/outbox'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { recordAudit } from '@/modules/platform'

export const runtime = 'nodejs'

const operateSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.enum(['retry', 'remove']),
    queue: z.string().min(1),
    jobId: z.string().min(1),
  }),
  z.object({
    action: z.literal('flush_outbox'),
  }),
])

export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再查看队列监控。', 401)
    if (!can(auth.user, 'admin.access')) return jsonError(deniedMessage('admin.access'), 403)
    if (!can(auth.user, 'jobs.read')) return jsonError(deniedMessage('jobs.read'), 403)
    const monitor = await loadQueueMonitor()
    return jsonOk({ monitor })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再操作队列任务。', 401)
    const body = operateSchema.parse(await request.json().catch(() => ({})))
    if (body.action === 'flush_outbox') {
      if (!can(auth.user, 'admin.access')) return jsonError(deniedMessage('admin.access'), 403)
      if (!can(auth.user, 'jobs.retry')) return jsonError(deniedMessage('jobs.retry'), 403)
      const outcome = await retryFailedOutboxJobs()
      await recordAudit(payload, {
        actor: String(auth.user.id),
        module: 'system',
        action: 'flush_job_outbox',
        targetType: 'job-outbox',
        targetId: 'batch',
        afterData: outcome,
      })
      return jsonOk({ ok: true, action: 'flush_outbox', ...outcome })
    }
    // 队列任务的读取与操作在平台基础设施层；审计经 platform 模块的审计服务落库
    const result = await operateQueueJob(
      { queue: body.queue, jobId: body.jobId, action: body.action, user: auth.user },
      { writeAudit: (audit) => recordAudit(payload, audit) },
    )
    return jsonOk(result)
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
