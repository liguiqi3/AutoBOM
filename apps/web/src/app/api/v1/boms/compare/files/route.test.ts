// @vitest-environment node
// multipart 的 File / FormData / Request 要 Node（undici）的原生实现，jsdom 的 FormData 进不了 undici 的解析
import { describe, expect, it, vi } from 'vitest'

// 清单第 194 节的 413 行为用例：大小上限的判断在路由里（服务里的解析不在这里复核）。
// 不连库：库客户端与密钥鉴权换成替身，把上限经环境变量压到 1 MB 再进路由——
// 生产 50 MB 的真实夹具不现实，改坏大小判断（比如把 > 写反、漏查某一侧）时这里会红。
// 上限取整 MB：413 文案里的「N MB」按上限算出的是整数，不会出现「0 MB」这样的怪话。
// 环境变量要在路由模块被加载前设好：上限是模块加载时从环境里读的
process.env.BOM_UPLOAD_MAX_BYTES = String(1024 * 1024)

const auth = {
  authType: 'api_key' as const,
  actor: { id: '11111111-1111-4111-8111-111111111111' },
  apiKeyId: 'k-1',
  keyPrefix: 'abk_live_x',
  rateLimit: { allowed: true, limit: 120, remaining: 119, resetAt: 1800000000000 },
  dailyConversionQuota: null,
}

vi.mock('@/lib/payload', () => ({ getPayloadClient: async () => ({}) }))
// 平台模块整个换成替身：导入链上的集合配置还引用审计钩子（只在 afterChange 里被调用，
// 本用例的超限路径到不了），替身要给出这些名字，模块图的命名导入校验才过得去
vi.mock('@/modules/platform', () => ({
  authenticateV1Request: async () => auth,
  recordAudit: async () => undefined,
  auditAfterChange: () => () => undefined,
  auditAfterDelete: () => () => undefined,
}))

const { POST } = await import('@/app/api/v1/boms/compare/files/route')

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const fileOf = (name: string, bytes: number) => new File([new Uint8Array(bytes).fill(1)], name, { type: XLSX })
const post = (left: File, right: File) => {
  const body = new FormData()
  body.append('left', left)
  body.append('right', right)
  return POST(new Request('https://autobom.example/api/v1/boms/compare/files', { method: 'POST', body }))
}

describe('POST /api/v1/boms/compare/files 的大小上限（413）', () => {
  it('任一侧超过上限都按 413 拒绝，响应带限流头', async () => {
    const over = fileOf('big.xlsx', 1024 * 1024 + 1024)
    const small = fileOf('small.xlsx', 10)
    for (const [left, right] of [
      [over, small],
      [small, over],
    ] as Array<[File, File]>) {
      const response = await post(left, right)
      expect(response.status, `${left.name} ${left.size} / ${right.name} ${right.size}`).toBe(413)
      const body = (await response.json()) as { message: string }
      expect(body.message).toContain('超过大小限制')
      expect(response.headers.get('x-ratelimit-limit')).toBe('120')
    }
  })

  it('两侧都在上限之内时不被大小判断拦下：走到解析，不像 BOM 按 422 回（带 side）', async () => {
    const response = await post(fileOf('a.xlsx', 10), fileOf('b.xlsx', 10))
    expect(response.status).toBe(422)
    const body = (await response.json()) as { message: string; side?: string }
    expect(body.side).toBe('left')
  })
})
