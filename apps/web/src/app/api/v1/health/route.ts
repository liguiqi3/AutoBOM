import { NextResponse } from 'next/server'

import { publicHealthChecks, runHealthChecks } from '@/lib/health/checks'
import { handleRouteError } from '@/lib/utils/http'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 某一项不通是 503（不是错误）；探测代码自己出了意外才走统一错误出口（500，带追踪号）。
// 这个接口不要登录：回的每一项只有通没通与原因归类，不带驱动的原始报错
export async function GET(request: Request) {
  try {
    const { ok, checks } = await runHealthChecks()
    return NextResponse.json(
      {
        success: ok,
        apiVersion: 'v1',
        status: ok ? 'ok' : 'degraded',
        checks: publicHealthChecks(checks),
        timestamp: new Date().toISOString(),
      },
      { status: ok ? 200 : 503 },
    )
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
