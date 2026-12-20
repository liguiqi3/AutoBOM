import { headers as getHeaders } from 'next/headers'

import { getBoardPcbdata, getProgressRefs, setProgressRefs } from '@/modules/solder'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 焊接板的进度（清单第 194 节，BOM焊接）：每个账号对每块板子的已焊位号，一行一个人一块板。
// GET：当前账号的进度（done 是位号数组）。PUT：整行更新（进度不是业务凭证，不追加历史，口径见
// modules/solder/collections/SolderProgress.ts 的注释）；提交上来的位号先按板子的位号清单取交集再存，
// 不认识的位号丢掉。进度是「自己的工作记录」：看与写都只要「BOM焊接：查看」，不用上传权限
type Context = { params: Promise<{ id: string }> }

export const GET = async (request: Request, context: Context) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再使用 BOM焊接。', 401)
    return jsonOk({ done: await getProgressRefs(payload, { user: auth.user, boardId: id }) })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const PUT = async (request: Request, context: Context) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再使用 BOM焊接。', 401)
    const body = await parseRequestJSON(request)
    if (!Array.isArray((body as { done?: unknown }).done)) return jsonError('请求参数不合法：done 应当是位号数组。', 422)
    // 取交集要板子的位号清单：pcbdata 从对象存储读一次（保存是低频操作，可以接受）
    const pcbdata = await getBoardPcbdata(payload, { user: auth.user, boardId: id })
    const knownRefs = new Set(pcbdata.footprints.map((footprint) => footprint.ref))
    const done = await setProgressRefs(payload, { user: auth.user, boardId: id, done: (body as { done: unknown }).done, knownRefs })
    return jsonOk({ done })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
