import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'
import { normalizeProfileInput, PROFILE_LIMITS, updateOwnProfile } from '@/modules/identity'

export const runtime = 'nodejs'

// 个人资料接口（资料这一轮）：PATCH /api/account/profile，本人改自己的显示名、职位与单位。
// 只收白名单里的三个字段（normalizeProfileInput 整理，超长的逐项拒）；邮箱与手机号只读，账号安全页另有接口。
// 每一项的长度上限与用户集合配置一致（PROFILE_LIMITS：显示名 40、职位 80、单位 120）。
// 这三句写死成原文（不拼数字）：i18n/apiMessages 按中文原文登记译文，改上限时这三句与登记要一起改
const LIMIT_MESSAGES: Record<string, string> = {
  displayName: `显示名不能超过 ${PROFILE_LIMITS.displayName} 个字符。`,
  jobTitle: `职位不能超过 ${PROFILE_LIMITS.jobTitle} 个字符。`,
  organization: `单位不能超过 ${PROFILE_LIMITS.organization} 个字符。`,
}

export const PATCH = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)

    const body = await parseRequestJSON(request)
    const { values, errors } = normalizeProfileInput(body as Record<string, unknown>)
    if (errors.length > 0) return jsonError(LIMIT_MESSAGES[errors[0].field], 422)

    const user = await updateOwnProfile(payload, { userId: String(auth.user.id), values })
    return jsonOk({
      displayName: user.displayName ?? '',
      jobTitle: user.jobTitle ?? '',
      organization: user.organization ?? '',
      publicId: user.publicId ?? '',
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
