import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { exportLibraryWorkbook } from '@/modules/materials'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 导出物料库（清单第 207 节）：GET 回一个 .xlsx 附件（列与导入用的物料表一致，可以再导回同一个库）。
// 作用域：libraries:read
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'libraries:read')
    const { id } = await context.params
    const { buffer, filename } = await exportLibraryWorkbook(payload, { user: auth.actor, libraryId: id })
    return new Response(new Uint8Array(buffer), {
      headers: {
        ...rateLimitHeaders(auth.rateLimit),
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="material-library.xlsx"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        'Cache-Control': 'private, no-store',
      },
    })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
