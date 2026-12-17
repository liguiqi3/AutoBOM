import { NextResponse } from 'next/server'
import { APIError } from 'payload'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import {
  authenticateV1Request,
  clampUsageDays,
  CSV_MEDIA_TYPE,
  getApiKeyUsage,
  getOwnedApiKeysUsage,
  ownedApiKeysUsageCsv,
  usageCsvFilename,
  usageHistoryCsv,
} from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const csvResponse = (body: string, filename: string, headers: Headers): NextResponse<string> => {
  headers.set('Content-Disposition', `attachment; filename="${filename}"`)
  return new NextResponse(body, { status: 200, headers })
}

// 把用量导出成 CSV（GET /api/v1/usage/export?days=30，v0.42.0），口径与 GET /api/v1/usage 一致：
// 密钥鉴权导出这把密钥逐日的用量（各接口的请求数每个接口一列），登录后导出自己名下全部密钥的（每个有记录的日子一行）。
// UTF-8 带 BOM、CRLF 换行，Excel 直接打开；以 = + - @ 开头的文本前面补了单引号，不会被表格软件当成公式
export async function GET(request: Request) {
  try {
    const payload = await getPayloadClient()
    // 空数组：不要求具体的作用域
    const auth = await authenticateV1Request(payload, request, [])
    const headers = new Headers(rateLimitHeaders(auth.rateLimit))
    headers.set('Content-Type', CSV_MEDIA_TYPE)
    headers.set('Cache-Control', 'no-store')
    const days = clampUsageDays(new URL(request.url).searchParams.get('days') || undefined)

    if (auth.authType === 'api_key' && auth.apiKeyId) {
      const report = await getApiKeyUsage(auth.apiKeyId, { days })
      // 鉴权之后、读用量之前密钥被删了
      if (!report) throw new APIError('API 密钥无效。', 401)
      return csvResponse(usageHistoryCsv(report.history), usageCsvFilename('key', report.days), headers)
    }
    const report = await getOwnedApiKeysUsage(String(auth.actor.id), { days })
    return csvResponse(ownedApiKeysUsageCsv(report), usageCsvFilename('mine', report.days), headers)
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
