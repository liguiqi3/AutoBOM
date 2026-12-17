import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { COMPARE_KINDS, COMPARE_SESSION_MESSAGES, COMPARE_STATUSES, listCompareSessions, openConversionSession, openVersionSession } from '@/modules/bom'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 对比记录（清单第 191 节）。
// POST：打开一份记录，没有就新建——{ kind: 'version', baseBomId, targetBomId } 或 { kind: 'conversion', bomFileId }。
//      同一对版本（或同一份 BOM）进行中的记录只有一条；换版对比连此刻的报告一起回，页面接着用。
//      两个上传的文件在 /api/bom/compare/files 里带 save=1 时建记录。
// GET：三种用法，都按当前账号的数据范围——
//      ?base=&target=：这一对版本进行中的记录（没有就回 null，看对比不建记录）；?bomFile=：这份 BOM 进行中的转换记录；
//      不带参数或 ?page=&kind=&status=：列表。
// 取舍的权限点在服务里判（两个文件是「BOM：上传转化」，换版与转换是「BOM：复核」）
const schema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('version'), baseBomId: z.string().min(1), targetBomId: z.string().min(1) }),
  z.object({ kind: z.literal('conversion'), bomFileId: z.string().min(1) }),
])

export const POST = async (request: Request) => {
  try {
    const parsed = schema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError(COMPARE_SESSION_MESSAGES.SIGN_IN_REQUIRED, 401)
    if (parsed.data.kind === 'version') {
      const { session, report } = await openVersionSession(payload, { baseBomId: parsed.data.baseBomId, targetBomId: parsed.data.targetBomId, user: auth.user, create: true })
      return jsonOk({ session, report })
    }
    return jsonOk({ session: await openConversionSession(payload, { bomFileId: parsed.data.bomFileId, user: auth.user, create: true }) })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const GET = async (request: Request) => {
  try {
    const params = new URL(request.url).searchParams
    const kind = params.get('kind') || ''
    const status = params.get('status') || ''
    const page = Number(params.get('page') || '1')
    if ((kind && !(COMPARE_KINDS as readonly string[]).includes(kind)) || (status && !(COMPARE_STATUSES as readonly string[]).includes(status))) {
      return jsonError('请求参数不合法。', 422)
    }
    if (!Number.isInteger(page) || page < 1 || page > 100000) return jsonError('请求参数不合法。', 422)
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError(COMPARE_SESSION_MESSAGES.SIGN_IN_REQUIRED, 401)
    const base = params.get('base') || ''
    const target = params.get('target') || ''
    const bomFile = params.get('bomFile') || ''
    if (base && target) return jsonOk({ session: (await openVersionSession(payload, { baseBomId: base, targetBomId: target, user: auth.user, create: false })).session })
    if (bomFile) return jsonOk({ session: await openConversionSession(payload, { bomFileId: bomFile, user: auth.user, create: false }) })
    return jsonOk({ ...(await listCompareSessions(payload, { user: auth.user, page, kind, status })) })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
