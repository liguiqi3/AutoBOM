import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { downloadStoredFileForApi } from '@/modules/bom'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 下载原件（清单第 194 节）：GET /api/v1/files/{id}/download。文件名与类型照文件库里的登记
// （Content-Disposition 带 UTF-8 文件名，Content-Type 用登记的 MIME），正文是对象存储里的原件字节。
// 看不见的按 404 回；对象已经不在（记录还在）也按 404 回一句读得懂的说明。下载记审计
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'boms:read')
    const { id } = await context.params
    const file = await downloadStoredFileForApi(payload, { fileId: id, user: auth.actor })
    return new Response(new Uint8Array(file.buffer), {
      status: 200,
      headers: {
        ...rateLimitHeaders(auth.rateLimit),
        'Content-Type': file.contentType,
        'Content-Length': String(file.buffer.byteLength),
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
