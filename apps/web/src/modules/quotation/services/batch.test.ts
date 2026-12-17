// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

import { handleRouteError } from '@/lib/utils/http'

import { enqueueQuotationExport } from './batch'

// 报价单导出的入队（队列换成替身，不连 Redis）：入队成功回任务号；队列不可用时是有意为之的 503——
// 调用方拿到一句看得懂的说明与 code（经路由统一出口回），底层连接错误的原文只留在服务端日志里

vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }))

const queueControl = vi.hoisted(() => ({ failWith: null as unknown }))
vi.mock('@/lib/queue/queues', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/queue/queues')>()
  return {
    ...actual,
    getQuotationQueue: () => ({
      add: async () => {
        if (queueControl.failWith !== null) throw queueControl.failWith
        return { id: 'quote-export-job-1' }
      },
    }),
  }
})

const input = { quotationId: '9d6c9f0e-0000-4000-8000-000000000001', triggeredBy: 'u1', audience: 'internal' as const }

describe('报价单导出的入队', () => {
  it('入队成功：回任务号', async () => {
    await expect(enqueueQuotationExport(input)).resolves.toEqual({ jobId: 'quote-export-job-1' })
  })

  it('队列不可用：503、code 与说明，底层原文不回，服务端记一条日志', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      queueControl.failWith = new Error('connect ECONNREFUSED 127.0.0.1:6379')
      const failure = await enqueueQuotationExport(input).catch((error: unknown) => error)
      queueControl.failWith = null
      expect(failure).toBeInstanceOf(Error)

      const response = await handleRouteError(failure)
      expect(response.status).toBe(503)
      const body = (await response.json()) as Record<string, unknown>
      expect(body).toMatchObject({ success: false, code: 'queue_unavailable', details: {} })
      expect(String(body.message)).toContain('队列不可用')
      expect(JSON.stringify(body)).not.toContain('ECONNREFUSED')
      expect(logged).toHaveBeenCalledTimes(1)
      expect(String(logged.mock.calls[0]?.[0])).toContain('导出入队失败')
    } finally {
      queueControl.failWith = null
      logged.mockRestore()
    }
  })
})
