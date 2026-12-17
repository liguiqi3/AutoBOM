import { publicHealthChecks, runHealthChecks } from '@/lib/health/checks'
import { handleRouteError } from '@/lib/utils/http'

// 健康接口：同时探测数据库、Redis 与对象存储，三者都通才返回 200。探测逻辑在 lib/health/checks.ts，
// Payload 后台总览用的是同一份。某一项不通是 503（不是错误）；探测代码自己出了意外才走统一错误出口（500，带追踪号）。
// 这个接口不要登录：回的每一项只有通没通与原因归类，不带驱动的原始报错（里面可能有内网地址与账号）
export const runtime = 'nodejs'

export const GET = async (request: Request) => {
  try {
    const { ok, checks } = await runHealthChecks()

    return Response.json(
      {
        success: ok,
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
