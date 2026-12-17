import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { resolveMatchingPolicy, resolveMatchingProfileForBom, trialRunMatching } from '@/modules/matching'

export const runtime = 'nodejs'
export const maxDuration = 60

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'object' && 'id' in value) return String(value.id)
  return String(value)
}

// 试跑对比（v0.19.0）：{ bomFileId, policy, baselinePolicy?, matchingProfileId? }。
// baselinePolicy 省略时按这份 BOM 当前会用的策略来算（显式方案 / 客户默认 / 全局默认 / 系统默认），保证「基线」就是真正跑匹配时会用的
export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const body = (await request.json().catch(() => ({}))) as { bomFileId?: unknown; policy?: unknown; baselinePolicy?: unknown; matchingProfileId?: unknown }
    const bomFileId = typeof body.bomFileId === 'string' ? body.bomFileId.trim() : ''
    if (!bomFileId) return jsonError('请选择要试跑的 BOM。', 422)

    let baselinePolicy = body.baselinePolicy
    if (baselinePolicy === undefined) {
      const bomFile = await payload.findByID({ collection: 'bom-files', id: bomFileId, depth: 0, overrideAccess: true }).catch(() => null)
      const customerId = relationId(bomFile?.customer)
      const requestedProfileId = typeof body.matchingProfileId === 'string' && body.matchingProfileId.trim() ? body.matchingProfileId.trim() : null
      // 客户范围在试跑服务里校验；这里只算出基线方案（算不出时按系统默认策略）
      const baselineProfile = customerId ? await resolveMatchingProfileForBom(payload, { customerId, profileId: requestedProfileId }).catch(() => null) : null
      baselinePolicy = baselineProfile?.policy ?? { version: 1 }
    }
    const result = await trialRunMatching(payload, { bomFileId, policy: body.policy, baselinePolicy }, auth.user)
    // 结果里带上解析后的完整策略，页面直接展示生效值
    return jsonOk({ trial: { ...result, baselineResolved: resolveMatchingPolicy(result.baselinePolicy), trialResolved: resolveMatchingPolicy(result.trialPolicy) } })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
