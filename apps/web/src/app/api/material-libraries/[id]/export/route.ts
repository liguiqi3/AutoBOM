import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError } from '@/lib/utils/http'
import { exportLibraryWorkbook } from '@/modules/materials'

export const runtime = 'nodejs'

// 导出物料库（清单第 207 节）：GET 回一个 .xlsx 附件，列与导入用的物料表一致，可以再导回同一个库。
// 读得到这个库的账号都能导出
export const GET = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    const { id } = await context.params
    const { buffer, filename } = await exportLibraryWorkbook(payload, { user: auth.user, libraryId: id })
    return new Response(new Uint8Array(buffer), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="material-library.xlsx"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        'Cache-Control': 'private, no-store',
      },
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
