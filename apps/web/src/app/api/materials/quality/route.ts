import { headers as getHeaders } from 'next/headers'

import { can, deniedMessage } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { detectDuplicateMaterials, loadMaterialQualityReport } from '@/modules/materials'

export const runtime = 'nodejs'

export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后查看物料数据质量报告。', 401)
    if (!can(auth.user, 'materials.read')) return jsonError(deniedMessage('materials.read'), 403)

    const url = new URL(request.url)
    const category = url.searchParams.get('category')?.trim() || undefined
    const limitRaw = Number(url.searchParams.get('limit') || 50)
    const maxScoreParam = url.searchParams.get('maxScore')
    const maxScore = maxScoreParam !== null && maxScoreParam !== '' ? Number(maxScoreParam) : undefined

    const [quality, duplicates] = await Promise.all([
      loadMaterialQualityReport(payload, {
        category,
        limit: Number.isFinite(limitRaw) ? limitRaw : 50,
        maxScore: maxScore !== undefined && Number.isFinite(maxScore) ? maxScore : undefined,
      }),
      detectDuplicateMaterials({ limit: 30 }),
    ])

    return jsonOk({ quality, duplicates })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
