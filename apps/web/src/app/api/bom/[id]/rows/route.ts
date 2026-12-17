import { headers as getHeaders } from 'next/headers'

import { can, canAccessCustomer } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in value) return String(value.id)
  return ''
}

// BOM 行分页查询（PRD §13.3）：登录 + 客户范围校验
export const GET = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)

    const bomFile = await payload.findByID({ collection: 'bom-files', id, overrideAccess: true }).catch(() => null)
    if (!bomFile) return jsonError('BOM 不存在。', 404)
    const customerId = relationId(bomFile.customer)
    if (!can(auth.user, 'bom.read') || !canAccessCustomer(auth.user, customerId)) {
      return jsonError('当前账号无权查看该客户的 BOM。', 403)
    }

    const url = new URL(request.url)
    const page = Math.max(1, Number(url.searchParams.get('page')) || 1)
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 20))
    const status = url.searchParams.get('status') || ''

    const rows = await payload.find({
      collection: 'bom-rows',
      where: {
        and: [
          { bomFile: { equals: id } },
          ...(status ? [{ currentStatus: { equals: status } }] : []),
        ],
      },
      sort: 'rowNo',
      page,
      limit,
      depth: 0,
      overrideAccess: true,
    })

    return jsonOk({
      totalDocs: rows.totalDocs,
      page,
      limit,
      hasNextPage: rows.hasNextPage,
      rows: rows.docs.map((row) => ({
        id: row.id,
        rowNo: row.rowNo,
        refdes: row.refdes || '',
        customerPartNumber: row.customerPartNumber || '',
        manufacturerPN: row.manufacturerPN || '',
        description: row.description || '',
        qty: row.qty ?? null,
        packageRaw: row.packageRaw || '',
        currentStatus: row.currentStatus || 'unprocessed',
      })),
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
