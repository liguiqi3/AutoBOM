import { accountFromEmbedToken, getBoardPcbdata, getProgressRefs, setProgressRefs } from '@/modules/solder'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 焊接板的进度（清单第 194 节，BOM焊接）：每个账号对每块板子的已焊位号，一行一个人一块板。
// GET：当前账号的进度（done 是位号数组）。PUT：整行更新（进度不是业务凭证，不追加历史，口径见
// modules/solder/collections/SolderProgress.ts 的注释）；提交上来的位号先按板子的位号清单取交集再存，
// 不认识的位号丢掉。进度是「自己的工作记录」：看与写都只要「BOM焊接：查看」，不用上传权限。
// 没有登录态时凭嵌入令牌也放行（?token=…，与嵌入页同一段校验：令牌绑定板子与签发账号）——
// 写进度的按令牌绑定的账号记，与登录账号写进度是同一条口径
type Context = { params: Promise<{ id: string }> }

// 当前请求的账号：登录态优先；没有登录态时凭嵌入令牌（无效或过期按 404 回，不透露板子在不在）；
// 两样都没有回 401（工作台页面的原有行为不变）。会话鉴权直接用请求头（与开放接口的会话回退同一个做法）
const actorOf = async (request: Request, boardId: string) => {
  const payload = await getPayloadClient()
  const auth = await payload.auth({ headers: request.headers })
  if (auth.user) return { payload, user: auth.user }
  const token = new URL(request.url).searchParams.get('token')
  if (!token) return { payload, user: null }
  const { account } = await accountFromEmbedToken(payload, { request, boardId })
  return { payload, user: account }
}

export const GET = async (request: Request, context: Context) => {
  try {
    const { id } = await context.params
    const { payload, user } = await actorOf(request, id)
    if (!user) return jsonError('请先登录后再使用 BOM焊接。', 401)
    return jsonOk({ done: await getProgressRefs(payload, { user, boardId: id }) })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const PUT = async (request: Request, context: Context) => {
  try {
    const { id } = await context.params
    const { payload, user } = await actorOf(request, id)
    if (!user) return jsonError('请先登录后再使用 BOM焊接。', 401)
    const body = await parseRequestJSON(request)
    if (!Array.isArray((body as { done?: unknown }).done)) return jsonError('请求参数不合法：done 应当是位号数组。', 422)
    // 取交集要板子的位号清单：pcbdata 从对象存储读一次（保存是低频操作，可以接受）。
    // footprints 显式按「有 ref 的元件」读：类型经导入器包进来，包边界上的类型按 unknown 级联（与开放接口同一段写法）
    const pcbdata = await getBoardPcbdata(payload, { user, boardId: id })
    const knownRefs = new Set((pcbdata.footprints as Array<{ ref: string }>).map((footprint) => footprint.ref))
    const done = await setProgressRefs(payload, { user, boardId: id, done: (body as { done: unknown }).done, knownRefs })
    return jsonOk({ done })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
