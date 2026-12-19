import { NextResponse } from 'next/server'

import { getOidcConfig, oidcAllowLoopbackHttp, oidcReadiness } from '@/lib/security/oidc'
import { handleRouteError } from '@/lib/utils/http'

export const dynamic = 'force-dynamic'

// 对外只暴露是否启用、配置是否齐备（ready 与原因类别）、显示名称与登录地址，不暴露任何地址与密钥。
// ready 供登录页决定要不要显示企业登录按钮（本轮登录页还没接：LoginForm.tsx 应改读 status 的 ready 字段，
// 或服务端页面直接调 oidcReadiness()）。ready=false 时的原因类别：
//   not_configured    签发方 / 客户端凭据没配齐
//   config_invalid    OIDC_ID_TOKEN_ALGS 把允许清单缩成了空
//   insecure_endpoint 显式配置的端点不合 https 策略
//   keys_unavailable  验签用的 JWKS 拿不到（没配 OIDC_JWKS_URI 且发现文档也没有或取不到）
// 探测发现文档最多等 5 秒（缓存 1 小时），探测失败只影响 ready 标记，不回任何地址
export async function GET(request: Request) {
  try {
    const cfg = getOidcConfig()
    const readiness = await oidcReadiness(cfg, { probe: true, allowLoopbackHttp: oidcAllowLoopbackHttp() })
    return NextResponse.json({
      success: true,
      enabled: cfg.enabled,
      ready: readiness.ready,
      ...(readiness.ready ? {} : { readyReason: readiness.reason }),
      providerName: cfg.providerName,
      loginUrl: cfg.enabled ? '/api/auth/oidc/login' : null,
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
