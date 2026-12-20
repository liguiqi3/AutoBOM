import { accountFromEmbedToken, boardOf, getBoardPcbdata, renderViewerHtml } from '@/modules/solder'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 可嵌入的页面（清单第 194 节）：GET /embed/solder/[id]?token=…——没有工作台外壳的一页（只有查看器），
// 别的系统用 iframe 嵌它。与工作台里的查看器是同一份模板与同一份 pcbdata（modules/solder 的 viewerTemplate）。
// 鉴权：有登录态按登录账号（走「统一取板子」的同一条权限与归属）；没有登录态凭有效令牌放行——令牌无效或过期、
// 板子不在或签发账号已不可用，一律按 404 回（不透露板子在不在）。
// 嵌入三件事：noindex（X-Robots-Tag）、不发 referrer（Referrer-Policy: no-referrer）、允许别的源来嵌
// （Content-Security-Policy: frame-ancestors *）。站点的 X-Frame-Options: SAMEORIGIN（next.config.ts 全站统一加）
// 对支持 CSP 的浏览器让位给 frame-ancestors（CSP 2 起两者同时在时按 frame-ancestors 判），
// 这是把页面开放给外部 iframe 的现成做法；真要收窄来源时把 * 换成具体来源清单。
// 主题跟随 iframe 地址上的 ?theme=dark|light（父页面重载 iframe 切主题）。嵌入页里写进度走
// /api/solder/boards/[id]/progress?token=…，按令牌绑定的账号记（progress 路由同一段放行逻辑）
type Context = { params: Promise<{ id: string }> }

export const GET = async (request: Request, context: Context) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    // 直接用请求头做会话鉴权（与开放接口的会话回退同一个做法，集成用例也能直接调这个处理函数）
    const auth = await payload.auth({ headers: request.headers })
    const { user, title } = auth.user
      ? await (async () => {
          const found = await boardOf(payload, auth.user, id)
          return { user: found.user, title: found.board.title }
        })()
      : await accountFromEmbedToken(payload, { request, boardId: id }).then((found) => ({ user: found.account, title: found.board.title }))
    const pcbdata = await getBoardPcbdata(payload, { user, boardId: id })
    const theme = new URL(request.url).searchParams.get('theme') === 'dark' ? 'dark' : 'light'
    const html = renderViewerHtml({ pcbdata, dark: theme === 'dark', title })
    return new Response(html, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': 'frame-ancestors *',
      },
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
