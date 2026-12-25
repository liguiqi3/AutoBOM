import { headers as getHeaders } from 'next/headers'

import { can } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError } from '@/lib/utils/http'
import { CUSTOMER_MANAGE_MESSAGES, exportCustomers } from '@/modules/customers'

export const runtime = 'nodejs'

// 客户列表导出（清单第 208 节）：按当前筛选（q / status）与数据范围导出 .xlsx，列与客户导入同一张表；要「客户：查看」
export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    if (!can(auth.user, 'customers.read')) return jsonError(CUSTOMER_MANAGE_MESSAGES.READ_DENIED, 403)
    const url = new URL(request.url)
    const q = url.searchParams.get('q')?.trim() || undefined
    const status = url.searchParams.get('status')?.trim() || undefined
    if (q && q.length > 200) return jsonError('请求参数不合法。', 422)
    const { buffer, filename } = await exportCustomers(payload, auth.user, { q, status })
    return new Response(new Uint8Array(buffer), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="customers.xlsx"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        'Cache-Control': 'private, no-store',
      },
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
