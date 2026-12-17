import { NextResponse } from 'next/server'

import { getOidcConfig } from '@/lib/security/oidc'
import { handleRouteError } from '@/lib/utils/http'

export const dynamic = 'force-dynamic'

// 对外只暴露是否启用与显示名称，不暴露任何 clientSecret / 内部凭据
export async function GET(request: Request) {
  try {
    const cfg = getOidcConfig()
    return NextResponse.json({
      success: true,
      enabled: cfg.enabled,
      providerName: cfg.providerName,
      loginUrl: cfg.enabled ? '/api/auth/oidc/login' : null,
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
