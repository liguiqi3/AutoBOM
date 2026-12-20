/**
 * Node SDK 离线冒烟测试（零网络）：用替身拦截 fetch，验证错误映射、重复上传、限流重试与幂等键。
 * 运行（仓库根目录，Node 22.6+ 原生类型剥离，无需构建）：node --test integrations/sdk/node/tests/index.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  AutoBOMClient,
  AutoBOMAuthError,
  AutoBOMDuplicateError,
  AutoBOMError,
  AutoBOMQuotaExceededError,
  AutoBOMRateLimitError,
} from '../index.ts'

const jsonResponse = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

const withFetch = async (impl, fn) => {
  const prev = globalThis.fetch
  globalThis.fetch = impl
  try {
    return await fn()
  } finally {
    globalThis.fetch = prev
  }
}

const makeClient = () => new AutoBOMClient('https://autobom.test/', { apiKey: 'abk_live_t', maxRetries: 2 })

test('规范化 base_url；缺少 apiKey 报错', () => {
  assert.equal(makeClient().baseUrl, 'https://autobom.test')
  const prev = process.env.AUTOBOM_API_KEY
  delete process.env.AUTOBOM_API_KEY
  try {
    assert.throws(() => new AutoBOMClient('https://x'), /必须提供 apiKey/)
  } finally {
    if (prev !== undefined) process.env.AUTOBOM_API_KEY = prev
  }
})

test('convert 拆出 data 并携带 Bearer 与请求体', async () => {
  let seen
  await withFetch(async (url, init) => {
    seen = { url, auth: init.headers.Authorization, body: JSON.parse(init.body) }
    return jsonResponse({ success: true, data: { rows: [{ rowNo: 1, matched: true }] } })
  }, async () => {
    const res = await makeClient().convert({ customerCode: 'ACME', rows: [{ refdes: 'C1', manufacturerPN: 'X' }] })
    assert.equal(res.rows[0].matched, true)
  })
  assert.equal(seen.url, 'https://autobom.test/api/v1/convert')
  assert.equal(seen.auth, 'Bearer abk_live_t')
  assert.equal(seen.body.customerCode, 'ACME')
  assert.equal(seen.body.persist, false)
})

test('convert persist 时设置 Idempotency-Key', async () => {
  let key
  await withFetch(async (_url, init) => {
    key = init.headers['Idempotency-Key']
    return jsonResponse({ success: true, data: { persisted: true } })
  }, async () => {
    await makeClient().convert({ customerId: 'c1', rows: [{ refdes: 'R1' }], persist: true, idempotencyKey: 'idem-1' })
  })
  assert.equal(key, 'idem-1')
})

test('convert 入参校验', async () => {
  const c = makeClient()
  await assert.rejects(() => c.convert({ rows: [{ refdes: 'R1' }] }), /必须提供 customerId 或 customerCode/)
  await assert.rejects(() => c.convert({ customerId: 'c1', rows: [] }), /rows 不能为空/)
})

test('convertAsync 带幂等键提交到异步接口；没传的可选参数不进请求体', async () => {
  let seen
  await withFetch(
    async (url, init) => {
      seen = { url, key: init.headers['Idempotency-Key'], body: JSON.parse(init.body) }
      return jsonResponse(
        { success: true, data: { jobId: 'j9', statusUrl: '/api/v1/jobs/j9', rowCount: 2, invalidRows: [], status: 'queued' } },
        202,
      )
    },
    async () => {
      const res = await makeClient().convertAsync({
        customerCode: 'ACME',
        rows: [
          { refdes: 'C1', manufacturerPN: 'X', qty: 2 },
          { refdes: 'U1', description: '定制 IC', externalLineId: '77' },
        ],
        versionLabel: 'V1',
        projectId: 'p1',
        idempotencyKey: 'order-1',
      })
      assert.equal(res.jobId, 'j9')
      assert.equal(res.status, 'queued')
      assert.equal(res.duplicate, false)
    },
  )
  assert.equal(seen.url, 'https://autobom.test/api/v1/convert/async')
  assert.equal(seen.key, 'order-1')
  for (const absent of ['conversionProfileId', 'matchingProfileId', 'exportTemplateId', 'carryOverFromBomId', 'persist', 'topK']) {
    assert.equal(absent in seen.body, false, `${absent} 不应出现在请求体里`)
  }
  assert.equal(seen.body.projectId, 'p1')
  assert.equal(seen.body.versionLabel, 'V1')
  assert.equal(seen.body.rows[1].externalLineId, '77')
})

test('convertAsync 重复提交返回既有任务而不是抛错', async () => {
  let key
  await withFetch(
    async (_url, init) => {
      key = init.headers['Idempotency-Key']
      return jsonResponse({ success: true, duplicate: true, data: { jobId: 'j9', jobStatus: 'completed', bomFileId: 'b1' } })
    },
    async () => {
      const res = await makeClient().convertAsync({ customerId: 'c1', rows: [{ refdes: 'R1', description: 'x' }] })
      assert.equal(res.duplicate, true)
      assert.equal(res.jobId, 'j9')
      assert.equal(res.jobStatus, 'completed')
      assert.equal(res.bomFileId, 'b1')
    },
  )
  assert.equal(key, undefined)
})

test('convertAsync 入参校验', async () => {
  const c = makeClient()
  await assert.rejects(() => c.convertAsync({ rows: [{ refdes: 'R1' }] }), /必须提供 customerId 或 customerCode/)
  await assert.rejects(() => c.convertAsync({ customerCode: 'ACME', rows: [] }), /rows 不能为空/)
})

test('401 映射为 AutoBOMAuthError', async () => {
  await withFetch(async () => jsonResponse({ message: 'API 密钥无效。' }, 401), async () => {
    await assert.rejects(() => makeClient().getJob('j1'), (err) => err instanceof AutoBOMAuthError && err.status === 401)
  })
})

test('422 映射为普通 AutoBOMError（非认证错误）', async () => {
  await withFetch(async () => jsonResponse({ message: '指定的客户不存在。' }, 422), async () => {
    await assert.rejects(
      () => makeClient().getJob('j1'),
      (err) => err instanceof AutoBOMError && !(err instanceof AutoBOMAuthError) && err.status === 422,
    )
  })
})

test('429 自动重试后成功', async () => {
  let calls = 0
  await withFetch(
    async () => {
      calls += 1
      if (calls === 1) return jsonResponse({ message: '请求过于频繁' }, 429, { 'Retry-After': '0' })
      return jsonResponse({ success: true, data: { id: 'j1', status: 'queued' } })
    },
    async () => {
      const res = await makeClient().getJob('j1')
      assert.equal(res.status, 'queued')
      assert.equal(calls, 2)
    },
  )
})

test('429 超过最大重试次数后抛 AutoBOMRateLimitError', async () => {
  await withFetch(async () => jsonResponse({ message: '请求过于频繁' }, 429), async () => {
    await assert.rejects(() => makeClient().getJob('j1'), (err) => err instanceof AutoBOMRateLimitError)
  })
})

// 额度超限的服务端响应（v0.41.0）：顶层 code，明细在 details 里
const quotaBody = () => ({
  success: false,
  message: '这把 API 密钥今天的转化额度已用完，等到下个自然日恢复，或请管理员调整额度。',
  code: 'quota_exceeded',
  details: { limit: 5, used: 5, day: '2026-12-05', timeZone: 'Asia/Shanghai', resetsAt: '2026-12-05T16:00:00.000Z', retryAfterSec: 36000 },
})

test('额度超限（429 + code = quota_exceeded）不自动重试，抛 AutoBOMQuotaExceededError 并带额度明细', async () => {
  // 额度要到下个自然日才恢复，Retry-After 可能是几个小时：按它睡下去重试没有意义
  let calls = 0
  // 只数重试前的等待（至少 500 毫秒）；单次请求的超时计时器也是 setTimeout，不算——所以这把客户端的超时设成 50 毫秒
  let slept = 0
  const realSetTimeout = globalThis.setTimeout
  globalThis.setTimeout = (fn, ms, ...args) => {
    if (ms >= 500) slept += 1
    return realSetTimeout(fn, 0, ...args)
  }
  const client = new AutoBOMClient('https://autobom.test/', { apiKey: 'abk_live_t', maxRetries: 2, timeoutMs: 50 })
  try {
    await withFetch(
      async () => {
        calls += 1
        return jsonResponse(quotaBody(), 429, { 'Retry-After': '36000' })
      },
      async () => {
        await assert.rejects(() => client.convert({ customerCode: 'ACME', rows: [{ refdes: 'C1', manufacturerPN: 'X' }] }), (err) =>
          err instanceof AutoBOMQuotaExceededError &&
          err instanceof AutoBOMRateLimitError &&
          err.status === 429 &&
          err.retryAfter === 36000 &&
          err.limit === 5 &&
          err.used === 5 &&
          err.resetsAt === '2026-12-05T16:00:00.000Z',
        )
      },
    )
  } finally {
    globalThis.setTimeout = realSetTimeout
  }
  assert.equal(calls, 1)
  assert.equal(slept, 0)
})

test('maxRetries = 0 时额度超限的异常类型与明细不变', async () => {
  const c = new AutoBOMClient('https://autobom.test/', { apiKey: 'abk_live_t', maxRetries: 0 })
  await withFetch(async () => jsonResponse(quotaBody(), 429, { 'Retry-After': '36000' }), async () => {
    await assert.rejects(
      () => c.convert({ customerCode: 'ACME', rows: [{ refdes: 'C1', manufacturerPN: 'X' }] }),
      (err) => err instanceof AutoBOMQuotaExceededError && err.limit === 5 && err.used === 5 && err.retryAfter === 36000,
    )
  })
})

test('不带 code 的 429 仍是普通的 AutoBOMRateLimitError（不是额度超限）', async () => {
  await withFetch(async () => jsonResponse({ message: '请求过于频繁' }, 429), async () => {
    await assert.rejects(
      () => makeClient().getJob('j1'),
      (err) => err instanceof AutoBOMRateLimitError && !(err instanceof AutoBOMQuotaExceededError),
    )
  })
})

test('getUsage 带 days 请求用量接口并拆出 data', async () => {
  let seen
  await withFetch(
    async (url, init) => {
      seen = { url, auth: init.headers.Authorization }
      return jsonResponse({
        success: true,
        data: { today: '2026-12-05', limits: { rateLimitPerMinute: 120, dailyConversionQuota: 100 }, todayUsage: { conversions: 3 }, history: [] },
      })
    },
    async () => {
      const res = await makeClient().getUsage({ days: 14 })
      assert.equal(res.limits.dailyConversionQuota, 100)
      assert.equal(res.todayUsage.conversions, 3)
    },
  )
  assert.ok(seen.url.endsWith('/api/v1/usage?days=14'))
  assert.equal(seen.auth, 'Bearer abk_live_t')
})

test('getUsage 入参校验：days 不合法时不发请求', async () => {
  let calls = 0
  await withFetch(
    async () => {
      calls += 1
      return jsonResponse({})
    },
    async () => {
      const c = makeClient()
      for (const days of [0, 91, 2.5]) await assert.rejects(() => c.getUsage({ days }), /days 必须是 1 到 90 之间的整数/)
    },
  )
  assert.equal(calls, 0)
})

test('exportUsage 请求导出接口并返回去掉 BOM 的 CSV 文本', async () => {
  let seenUrl
  await withFetch(
    async (url) => {
      seenUrl = url
      return new Response('\uFEFFday,requests,conversions\r\n2026-12-05,12,3\r\n', {
        status: 200,
        headers: { 'content-type': 'text/csv; charset=utf-8' },
      })
    },
    async () => {
      const csv = await makeClient().exportUsage({ days: 30 })
      assert.equal(csv, 'day,requests,conversions\r\n2026-12-05,12,3\r\n')
    },
  )
  assert.ok(seenUrl.endsWith('/api/v1/usage/export?days=30'))
})

test('exportUsage 默认 7 天；days 不合法时不发请求', async () => {
  let calls = 0
  let lastUrl
  await withFetch(
    async (url) => {
      calls += 1
      lastUrl = url
      return new Response('day,requests\r\n', { status: 200 })
    },
    async () => {
      const c = makeClient()
      for (const days of [0, 91, 2.5]) await assert.rejects(() => c.exportUsage({ days }), /days 必须是 1 到 90 之间的整数/)
      assert.equal(await c.exportUsage(), 'day,requests\r\n')
    },
  )
  assert.equal(calls, 1)
  assert.ok(lastUrl.endsWith('/api/v1/usage/export?days=7'))
})

test('exportUsage 的 401 抛 AutoBOMAuthError', async () => {
  await withFetch(async () => jsonResponse({ success: false, message: 'API 密钥无效。' }, 401), async () => {
    await assert.rejects(() => makeClient().exportUsage({ days: 7 }), (err) => err instanceof AutoBOMAuthError)
  })
})

test('重复上传抛 AutoBOMDuplicateError 并携带既有 bomFileId', async () => {
  await withFetch(
    async () => jsonResponse({ success: true, duplicate: true, data: { bomFileId: 'bom-9', sha256: 'abc' } }),
    async () => {
      const c = makeClient()
      await assert.rejects(
        () => c.importExcel({ name: 'bom.xlsx', data: 'PK' }, { customerCode: 'ACME' }),
        (err) => err instanceof AutoBOMDuplicateError && err.bomFileId === 'bom-9' && err.data.sha256 === 'abc',
      )
    },
  )
})

test('正常上传返回 data', async () => {
  await withFetch(async () => jsonResponse({ success: true, data: { jobId: 'job-1', status: 'queued' } }), async () => {
    const res = await makeClient().importExcel({ name: 'bom.xlsx', data: 'PK' }, { customerCode: 'ACME' })
    assert.equal(res.jobId, 'job-1')
  })
})

test('waitForJob 到达成功终态返回任务对象', async () => {
  const c = makeClient()
  const states = [{ status: 'queued' }, { status: 'running' }, { status: 'completed' }]
  c.getJob = async () => states.shift()
  const res = await c.waitForJob('j1', { timeoutMs: 5000, pollIntervalMs: 1 })
  assert.equal(res.status, 'completed')
})

test('waitForJob 遇到失败终态抛错', async () => {
  const c = makeClient()
  c.getJob = async () => ({ status: 'failed' })
  await assert.rejects(() => c.waitForJob('j1', { timeoutMs: 5000, pollIntervalMs: 1 }), /失败终态/)
})

test('convertOdooBom 把 BOM 放在 bom 字段并带 Idempotency-Key（服务端 schema 不认 odooPayload）', async () => {
  let seen
  await withFetch(
    async (url, init) => {
      seen = { url, key: init.headers['Idempotency-Key'], body: JSON.parse(init.body) }
      return jsonResponse({ success: true, data: { odooBom: { summary: { total_lines: 1 } } } })
    },
    async () => {
      const res = await makeClient().convertOdooBom(
        { bom_code: 'B-1', lines: [{ product_code: 'X', product_qty: 1 }] },
        { customerCode: 'ACME', persist: true, idempotencyKey: 'odoo-1' },
      )
      assert.equal(res.odooBom.summary.total_lines, 1)
    },
  )
  assert.ok(seen.url.endsWith('/api/v1/integrations/odoo/convert-bom'))
  assert.equal(seen.key, 'odoo-1')
  assert.equal(seen.body.bom.bom_code, 'B-1')
  assert.equal('odooPayload' in seen.body, false)
  assert.equal(seen.body.persist, true)
})

test('convertOdooBomAsync 带幂等键提交到 Odoo 异步接口；没有 persist / pushBack，没传的可选参数不进请求体', async () => {
  let seen
  const bom = { bom_code: 'B-1', lines: [{ line_id: 501, product_code: 'X', product_qty: 1 }] }
  await withFetch(
    async (url, init) => {
      seen = { url, key: init.headers['Idempotency-Key'], body: JSON.parse(init.body) }
      return jsonResponse(
        { success: true, data: { jobId: 'j9', statusUrl: '/api/v1/jobs/j9', rowCount: 600, invalidRows: [], status: 'queued' } },
        202,
      )
    },
    async () => {
      const res = await makeClient().convertOdooBomAsync(bom, { customerCode: 'ACME', idempotencyKey: 'odoo-async-1' })
      assert.equal(res.jobId, 'j9')
      assert.equal(res.rowCount, 600)
      assert.equal(res.duplicate, false)
    },
  )
  assert.ok(seen.url.endsWith('/api/v1/integrations/odoo/convert-bom/async'))
  assert.equal(seen.key, 'odoo-async-1')
  for (const absent of ['persist', 'pushBack', 'matchingProfileId', 'customerId', 'odooPayload']) {
    assert.equal(absent in seen.body, false, `${absent} 不应出现在请求体里`)
  }
  assert.deepEqual(seen.body, { customerCode: 'ACME', bom })
})

test('convertOdooBomAsync 重复提交返回既有任务与导出地址而不是抛错', async () => {
  let seen
  await withFetch(
    async (_url, init) => {
      seen = JSON.parse(init.body)
      return jsonResponse({
        success: true,
        duplicate: true,
        data: { jobId: 'j9', jobStatus: 'completed', bomFileId: 'b1', exportUrl: '/api/v1/boms/b1/export?format=odoo_json' },
      })
    },
    async () => {
      const res = await makeClient().convertOdooBomAsync(
        { lines: [{ description: '贴片电容' }] },
        { customerId: 'c1', matchingProfileId: 'mp-1' },
      )
      assert.equal(res.duplicate, true)
      assert.equal(res.jobId, 'j9')
      assert.equal(res.jobStatus, 'completed')
      assert.equal(res.exportUrl, '/api/v1/boms/b1/export?format=odoo_json')
    },
  )
  assert.deepEqual(seen, { customerId: 'c1', matchingProfileId: 'mp-1', bom: { lines: [{ description: '贴片电容' }] } })
})

test('convertOdooBomAsync 大清单做法：提交 → waitForJob → exportBom(odoo_json)', async () => {
  const odooPayload = {
    schema: 'odoo.mrp.bom.v1',
    bom_line_ids: [{ external_line_id: '501', product_default_code: 'STD-1' }],
    summary: { total_lines: 1, matched_lines: 1 },
  }
  const calls = []
  await withFetch(
    async (url, init) => {
      calls.push(`${init.method} ${url}`)
      if (url.endsWith('/convert-bom/async')) return jsonResponse({ success: true, data: { jobId: 'j9', status: 'queued' } }, 202)
      if (url.endsWith('/api/v1/jobs/j9')) return jsonResponse({ success: true, data: { id: 'j9', status: 'completed', bomFileId: 'b1' } })
      if (url.endsWith('/api/v1/boms/b1/export?format=odoo_json')) return jsonResponse({ success: true, data: odooPayload })
      throw new Error(`unexpected request: ${url}`)
    },
    async () => {
      const client = makeClient()
      const accepted = await client.convertOdooBomAsync({ lines: [{ line_id: 501 }] }, { customerCode: 'ACME' })
      const job = await client.waitForJob(accepted.jobId, { timeoutMs: 5000, pollIntervalMs: 1 })
      const exported = await client.exportBom(job.bomFileId, { format: 'odoo_json' })
      assert.equal(exported.bom_line_ids[0].external_line_id, '501')
    },
  )
  assert.deepEqual(calls.slice(1), [
    'GET https://autobom.test/api/v1/jobs/j9',
    'GET https://autobom.test/api/v1/boms/b1/export?format=odoo_json',
  ])
})

test('convertOdooBomAsync 入参校验', async () => {
  const c = makeClient()
  await assert.rejects(() => c.convertOdooBomAsync({ lines: [{ description: '贴片电容' }] }), /必须提供 customerId 或 customerCode/)
})

test('ecoDiff 发送 baseBomId 与 targetBomId', async () => {
  let seen
  await withFetch(
    async (url, init) => {
      seen = { url, body: JSON.parse(init.body) }
      return jsonResponse({ success: true, data: { ecoChangeLines: [{ change_type: 'add' }] } })
    },
    async () => {
      const res = await makeClient().ecoDiff('bom-base', 'bom-target')
      assert.equal(res.ecoChangeLines[0].change_type, 'add')
    },
  )
  assert.ok(seen.url.endsWith('/api/v1/integrations/odoo/eco-diff'))
  assert.deepEqual(seen.body, { baseBomId: 'bom-base', targetBomId: 'bom-target' })
})

test('exportBom odoo_csv 返回去掉 BOM 的 CSV 文本（此前 JSON 解析失败会得到 null）', async () => {
  let seenUrl
  await withFetch(
    async (url) => {
      seenUrl = url
      return new Response('\uFEFFproduct_tmpl_id/default_code,bom_line_ids/product_id/default_code\nMAIN,RC0603FR-071KL\n', {
        status: 200,
        headers: { 'content-type': 'text/csv; charset=utf-8' },
      })
    },
    async () => {
      const csv = await makeClient().exportBom('bom-1', { format: 'odoo_csv' })
      assert.equal(typeof csv, 'string')
      assert.ok(csv.startsWith('product_tmpl_id/default_code'))
      assert.ok(csv.includes('MAIN,RC0603FR-071KL'))
    },
  )
  assert.ok(seenUrl.endsWith('/api/v1/boms/bom-1/export?format=odoo_csv'))
})

test('syncAll 发送 bomFileId 并返回汇总', async () => {
  let seen
  await withFetch(
    async (url, init) => {
      seen = { url, body: JSON.parse(init.body) }
      return jsonResponse({ success: true, data: { total: 2, succeeded: 2, failed: 0, results: [] } })
    },
    async () => {
      const res = await makeClient().syncAll('bom-1')
      assert.equal(res.succeeded, 2)
    },
  )
  assert.ok(seen.url.endsWith('/api/v1/integrations/sync-all'))
  assert.deepEqual(seen.body, { bomFileId: 'bom-1' })
})

test('convertOdooBom 开了 pushBack 却缺少 connectionId 时本地拦截（与异步接口同一个口径）', async () => {
  await assert.rejects(
    () => makeClient().convertOdooBom({ lines: [{ line_id: 1, description: '100nF' }] }, { customerCode: 'ACME', persist: true, pushBack: true }),
    /connectionId/,
  )
})

test('convertOdooBomAsync 支持 pushBack + connectionId，缺少 connectionId 时本地拦截', async () => {
  await assert.rejects(
    () => makeClient().convertOdooBomAsync({ lines: [{ line_id: 1, description: '100nF' }] }, { customerCode: 'ACME', pushBack: true }),
    /connectionId/,
  )
  let seen
  await withFetch(
    async (url, init) => {
      seen = { url, body: JSON.parse(init.body) }
      return jsonResponse({ success: true, data: { jobId: 'j10', status: 'queued' } })
    },
    async () => {
      const res = await makeClient().convertOdooBomAsync(
        { lines: [{ line_id: 1, description: '100nF' }] },
        { customerCode: 'ACME', pushBack: true, connectionId: 'conn-odoo-1' },
      )
      assert.equal(res.jobId, 'j10')
    },
  )
  assert.ok(seen.url.endsWith('/api/v1/integrations/odoo/convert-bom/async'))
  assert.equal(seen.body.pushBack, true)
  assert.equal(seen.body.connectionId, 'conn-odoo-1')
})

test('retryAutoSync 向任务重试端点发送可选 connectionIds', async () => {
  let seen
  await withFetch(
    async (url, init) => {
      seen = { url, body: JSON.parse(init.body) }
      return jsonResponse({ success: true, data: { retriedCount: 1, summary: { status: 'completed' } } })
    },
    async () => {
      const res = await makeClient().retryAutoSync('job-123', { connectionIds: ['conn-1'] })
      assert.equal(res.retriedCount, 1)
    },
  )
  assert.ok(seen.url.endsWith('/api/v1/jobs/job-123/retry-auto-sync'))
  assert.deepEqual(seen.body, { connectionIds: ['conn-1'] })
})

test('换版对比与取舍：八个方法各自打到对应的接口，请求体里只带给了的可选参数（AutoBOM v2.21.0+）', async () => {
  const seen = []
  const session = { id: 's-1', status: 'open', decided: 0 }
  const report = { rows: [{ rowKey: 'row-1', kind: 'added' }] }
  await withFetch(
    async (url, init) => {
      seen.push({ call: `${init.method} ${url.replace('https://autobom.test', '')}`, body: init.body ? JSON.parse(init.body) : null })
      const path = new URL(url).pathname
      const data = path.endsWith('/carry-over')
        ? { carryOver: { carriedCount: 1 }, session }
        : path.endsWith('/decisions')
          ? { ...session, subBomReferences: { carried: [], notCarried: [], failed: false } }
          : path.endsWith('/sessions') && init.method === 'POST'
            ? { session, report }
            : path.endsWith('/sessions')
              ? [{ id: 's-1' }]
              : path.includes('/sessions/s-1')
                ? session
                : report
      return jsonResponse({ success: true, data, pagination: { page: 1, limit: 5 } })
    },
    async () => {
      const client = makeClient()
      const compared = await client.compareBomVersions('base-1', 'target-1')
      assert.equal(compared.rows[0].rowKey, 'row-1')
      const carried = await client.carryOverReviews('target-1', 'base-1', { includeRefdesMoved: true })
      assert.equal(carried.carryOver.carriedCount, 1)
      assert.equal(carried.session.id, 's-1')
      const listed = await client.listCompareSessions({ baseBomId: 'base-1', limit: 5 })
      assert.equal(listed.data[0].id, 's-1')
      assert.equal(listed.pagination.limit, 5)
      const opened = await client.createCompareSession('base-1', 'target-1')
      assert.equal(opened.session.id, 's-1')
      assert.equal(opened.report.rows[0].kind, 'added')
      assert.equal((await client.getCompareSession('s-1')).id, 's-1')
      const decided = await client.decideCompareRow('s-1', 'row-1', 'keep', { comment: '按旧版' })
      assert.equal(decided.subBomReferences.failed, false)
      assert.equal((await client.revertCompareDecision('s-1', 'd-1')).id, 's-1')
      assert.equal((await client.finalizeCompareSession('s-1')).id, 's-1')
    },
  )
  assert.deepEqual(seen, [
    { call: 'GET /api/v1/boms/compare?baseBomId=base-1&targetBomId=target-1', body: null },
    { call: 'POST /api/v1/boms/target-1/carry-over', body: { baseBomId: 'base-1', includeRefdesMoved: true } },
    { call: 'GET /api/v1/boms/compare/sessions?baseBomId=base-1&limit=5', body: null },
    { call: 'POST /api/v1/boms/compare/sessions', body: { baseBomId: 'base-1', targetBomId: 'target-1' } },
    { call: 'GET /api/v1/boms/compare/sessions/s-1', body: null },
    { call: 'POST /api/v1/boms/compare/sessions/s-1/decisions', body: { rowKey: 'row-1', choice: 'keep', comment: '按旧版' } },
    { call: 'DELETE /api/v1/boms/compare/sessions/s-1/decisions/d-1', body: null },
    { call: 'POST /api/v1/boms/compare/sessions/s-1/finalize', body: null },
  ])
})

test('换版对比：没给的可选筛选条件不进地址；取舍缺作用域（403）抛 AutoBOMAuthError', async () => {
  let seen
  await withFetch(
    async (url, init) => {
      seen = { url, method: init.method }
      return jsonResponse({ success: false, message: '该 API 密钥缺少「reviews:write」作用域。' }, 403)
    },
    async () => {
      await assert.rejects(() => makeClient().finalizeCompareSession('s-1'), (error) => error instanceof AutoBOMAuthError && /reviews:write/.test(error.message))
    },
  )
  assert.equal(seen.url, 'https://autobom.test/api/v1/boms/compare/sessions/s-1/finalize')
  assert.equal(seen.method, 'POST')
  await withFetch(
    async (url) => {
      seen = { url }
      return jsonResponse({ success: true, data: [], pagination: { page: 1 } })
    },
    async () => {
      const listed = await makeClient().listCompareSessions()
      assert.deepEqual(listed.data, [])
    },
  )
  assert.equal(seen.url, 'https://autobom.test/api/v1/boms/compare/sessions')
})

test('物料使用记录：汇总与日志一起回；分页参数进了地址', async () => {
  const seen = []
  const usage = {
    data: { id: 'm-1', materialCode: 'CL10A475KO8NNNC', bomCount: 3, projectCount: 2, firstUsedAt: '2025-03-01T00:00:00Z', lastUsedAt: '2026-12-01T00:00:00Z' },
    items: [{ id: 'e-1', kind: 'add', source: 'sync', projectName: '示例-智能温控器', customerName: '示例客户', bomFileId: 'b-1', bomLabel: 'MAINBOARD-V4', quantity: 4, refdesCount: 4, occurredAt: '2026-12-01T00:00:00Z' }],
    pagination: { page: 2, limit: 10, totalDocs: 11, totalPages: 2 },
  }
  await withFetch(
    async (url, init) => {
      seen.push({ call: `${init.method} ${url.replace('https://autobom.test', '')}`, body: null })
      return jsonResponse({ success: true, ...usage })
    },
    async () => {
      const client = makeClient()
      const summary = await client.getMaterialUsage('m-1', { page: 2, limit: 10 })
      assert.equal(summary.bomCount, 3)
      assert.equal(summary.items[0].kind, 'add')
      await client.getMaterialUsage('m-1')
    },
  )
  assert.deepEqual(seen, [
    { call: 'GET /api/v1/materials/m-1/usage?page=2&limit=10', body: null },
    { call: 'GET /api/v1/materials/m-1/usage', body: null },
  ])
})
