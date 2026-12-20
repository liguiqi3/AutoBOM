import { headers as getHeaders } from 'next/headers'

import { deleteBoard, getBoardDetail } from '@/modules/solder'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 焊接板的详情与删除（清单第 194 节，BOM焊接）。
// GET：元数据 + 左表的 BOM 行 + 当前账号的进度；不含 pcbdata（视图数据走 /pcbdata）。
// DELETE：删板子与它名下的进度；权限点与归属判断在服务里（只能删自己建立的板子）。
// 看与做都要有「BOM焊接：查看」，上传与删除要「BOM焊接：上传与删除」
type Context = { params: Promise<{ id: string }> }

export const GET = async (request: Request, context: Context) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再使用 BOM焊接。', 401)
    return jsonOk({ board: await getBoardDetail(payload, { user: auth.user, boardId: id }) })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const DELETE = async (request: Request, context: Context) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再使用 BOM焊接。', 401)
    await deleteBoard(payload, { user: auth.user, boardId: id })
    return jsonOk()
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
