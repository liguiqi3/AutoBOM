import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { localeOfRequest } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { searchBomSubBomOptions, setRowSubBom } from '@/modules/bom'

export const runtime = 'nodejs'

const bodySchema = z.object({
  rowId: z.string().min(1).max(80),
  // 不给或给空值是取消引用
  subBomId: z.string().min(1).max(80).nullable().optional(),
})

// 查询串：kind 说找哪一种；关键字不设上限，太长的由服务截掉，不报错
const querySchema = z.object({
  kind: z.enum(['rows', 'targets']),
  q: z.string().optional(),
})

// 给一份 BOM 的某一行设置或取消子 BOM（多级 BOM，清单第 164 节）。权限、数据范围、冻结与引用本身的核对都在服务里
export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    // 语言从请求上取（与下面的失败出口是同一个来源）
    const locale = await localeOfRequest(request)
    if (!auth.user) return jsonError('请先登录后再设置子 BOM。', 401, undefined, locale)
    const body = bodySchema.parse(await request.json().catch(() => ({})))
    const result = await setRowSubBom(payload, { bomFileId: id, rowId: body.rowId, subBomId: body.subBomId ?? null, user: auth.user })
    return jsonOk(result)
  } catch (error) {
    return handleRouteError(error, await localeOfRequest(request), request)
  }
}

// 设置引用用的两个下拉按关键字找（清单第 172 节）：kind=rows 找这份 BOM 的行，kind=targets 找可以引用的子 BOM。
// 权限点与设置引用相同，范围判断在服务里；结果跟着数据与账号的范围变，不缓存
export const GET = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const locale = await localeOfRequest(request)
    if (!auth.user) return jsonError('请先登录。', 401, undefined, locale)
    const url = new URL(request.url)
    const query = querySchema.parse({ kind: url.searchParams.get('kind'), q: url.searchParams.get('q') ?? '' })
    const result = await searchBomSubBomOptions(payload, { bomFileId: id, kind: query.kind, keyword: query.q ?? '', user: auth.user })
    return jsonOk({ ...result }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return handleRouteError(error, await localeOfRequest(request), request)
  }
}
