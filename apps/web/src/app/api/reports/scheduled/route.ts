import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { localeOfRequest } from '@/i18n/server'
import { can, deniedMessage } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

const createScheduleSchema = z.object({
  name: z.string().trim().min(1).max(120),
  reportType: z.enum(['operations', 'quality', 'reviewers', 'comprehensive']).default('comprehensive'),
  cronExpression: z.string().trim().min(5).max(80).default('0 9 * * 1'),
  windowDays: z.number().int().min(1).max(365).default(30),
  customer: z.string().trim().optional().nullable(),
  recipients: z.array(z.string().email()).default([]),
  notifyIm: z.boolean().default(false),
})

export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后查看定时报表。', 401)
    if (!can(auth.user, 'admin.access')) return jsonError(deniedMessage('admin.access'), 403)
    const res = await payload.find({
      collection: 'scheduled-reports',
      sort: '-createdAt',
      limit: 100,
      user: auth.user,
      overrideAccess: false,
    })
    return jsonOk({ schedules: res.docs, total: res.totalDocs })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后创建定时报表。', 401)
    if (!can(auth.user, 'admin.access')) return jsonError(deniedMessage('admin.access'), 403)
    const body = createScheduleSchema.parse(await request.json().catch(() => ({})))
    const created = await payload.create({
      collection: 'scheduled-reports',
      data: {
        name: body.name,
        reportType: body.reportType,
        cronExpression: body.cronExpression,
        windowDays: body.windowDays,
        customer: body.customer || undefined,
        recipients: body.recipients,
        notifyIm: body.notifyIm,
        isActive: true,
        createdBy: auth.user.id,
        // 报表的邮件用创建时界面的语言写
        locale: await localeOfRequest(request),
      },
      user: auth.user,
      overrideAccess: false,
    })
    return jsonOk({ schedule: created }, { status: 201 })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
