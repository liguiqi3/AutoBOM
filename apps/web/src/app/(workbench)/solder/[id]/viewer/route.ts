import { headers as getHeaders } from 'next/headers'

import { canSeeBoard, getBoardPcbdata, renderViewerHtml, VIEWER_CSP } from '@/modules/solder'
import { can } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, PublicError } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 查看器页面（清单第 194 节，BOM焊接）：GET /solder/[id]/viewer——同源 iframe 里嵌的上游 InteractiveHtmlBom 查看器。
// 安全边界（全文见 modules/solder/services/viewerTemplate.ts）：用户上传的 ibom 网页永远不原样回给浏览器，
// 页面永远是自己的模板加用户的数据；pcbdata 注入前先做两层处理——`<` 转成 `\u003c` 防 `</script>` 逃逸，
// 会进上游 innerHTML 的字段（metadata、BOM 的值与位号）先做显示消毒（sanitizePcbdataForViewer）。
// 主题跟随父页面：iframe 地址上带 ?theme=dark|light（模板里变成 config.dark_mode），主题切换时父页面重新加载 iframe。
//
// Content-Security-Policy 作为消毒之外的第二道防线：政策常量 VIEWER_CSP 在
// modules/solder/services/viewerTemplate.ts（与安全边界的完整说明放在一起），下面的响应必须带上它。
// 本应用其余路径没有配 CSP（next.config.ts 只有 X-Frame-Options 等头），这里只管查看器这一页。
// 失败照路由的统一出口出去（JSON）：iframe 里看到的是一段错误说明，能看懂原因即可

type Context = { params: Promise<{ id: string }> }

export const GET = async (request: Request, context: Context) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) throw new PublicError('请先登录后再使用 BOM焊接。', 401)
    if (!can(auth.user, 'solder.read')) throw new PublicError('当前账号没有「BOM焊接：查看」权限。', 403)
    const record = await payload.findByID({ collection: 'solder-boards', id, depth: 0, overrideAccess: true }).catch(() => null)
    if (!record || !canSeeBoard(auth.user, record)) throw new PublicError('焊接板不存在或无权访问。', 404)
    const pcbdata = await getBoardPcbdata(payload, { user: auth.user, boardId: id })
    const theme = new URL(request.url).searchParams.get('theme') === 'dark' ? 'dark' : 'light'
    const html = renderViewerHtml({ pcbdata, dark: theme === 'dark', title: record.title })
    return new Response(html, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': VIEWER_CSP,
      },
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
