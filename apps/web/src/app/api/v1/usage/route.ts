import { NextResponse } from 'next/server'
import { APIError } from 'payload'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { authenticateV1Request, getApiKeyUsage, getOwnedApiKeysUsage, DEFAULT_USAGE_DAYS } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 查自己的开放 API 用量（GET /api/v1/usage?days=7，v0.41.0）：
// 密钥鉴权看这把密钥的——请求数、转化次数与行数、被限流与被拒绝的次数、各接口的请求数，连同限流与每日转化额度、下次重置时间；
// 登录后看自己名下全部密钥的。任何作用域的密钥都能查，别人的密钥不会出现在结果里。
// 「一天」按 API_USAGE_TIMEZONE 的自然日（默认 Asia/Shanghai），没记录的日子补 0
export async function GET(request: Request) {
  try {
    const payload = await getPayloadClient()
    // 空数组：不要求具体的作用域
    const auth = await authenticateV1Request(payload, request, [])
    const url = new URL(request.url)
    const days = Number(url.searchParams.get('days') || DEFAULT_USAGE_DAYS)

    let data
    if (auth.authType === 'api_key' && auth.apiKeyId) {
      const report = await getApiKeyUsage(auth.apiKeyId, { days: Number.isFinite(days) ? days : DEFAULT_USAGE_DAYS })
      // 鉴权之后、读用量之前密钥被删了
      if (!report) throw new APIError('API 密钥无效。', 401)
      data = report
    } else {
      data = await getOwnedApiKeysUsage(String(auth.actor.id), { days: Number.isFinite(days) ? days : DEFAULT_USAGE_DAYS })
    }

    return NextResponse.json({ success: true, data }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
