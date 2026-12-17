// @vitest-environment node
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import ExcelJS from 'exceljs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { GET as getV1Boms } from '@/app/api/v1/boms/route'
import { GET as getV1Bom } from '@/app/api/v1/boms/[id]/route'
import { GET as getV1BomExport } from '@/app/api/v1/boms/[id]/export/route'
import { POST as postV1BomImport } from '@/app/api/v1/boms/import/route'
import { POST as postV1Convert } from '@/app/api/v1/convert/route'
import { POST as postV1ConvertAsync } from '@/app/api/v1/convert/async/route'
import { GET as getV1Deliveries, POST as postV1Deliveries } from '@/app/api/v1/deliveries/route'
import { GET as getV1Health } from '@/app/api/v1/health/route'
import { POST as postV1Confluence } from '@/app/api/v1/integrations/confluence/publish/route'
import { POST as postV1OdooConvert } from '@/app/api/v1/integrations/odoo/convert-bom/route'
import { POST as postV1OdooConvertAsync } from '@/app/api/v1/integrations/odoo/convert-bom/async/route'
import { POST as postV1EcoDiff } from '@/app/api/v1/integrations/odoo/eco-diff/route'
import { POST as postV1OdooPush } from '@/app/api/v1/integrations/odoo/push/route'
import { POST as postV1JiraIssues } from '@/app/api/v1/integrations/jira/issues/route'
import { POST as postV1JiraWebhook } from '@/app/api/v1/integrations/jira/webhook/route'
import { POST as postV1SyncAll } from '@/app/api/v1/integrations/sync-all/route'
import { GET as getV1Job } from '@/app/api/v1/jobs/[id]/route'
import { POST as postV1Retry } from '@/app/api/v1/jobs/[id]/retry-auto-sync/route'
import { GET as getV1Materials } from '@/app/api/v1/materials/route'
import { GET as getV1OpenApi } from '@/app/api/v1/openapi.json/route'
import { POST as postV1Match } from '@/app/api/v1/materials/match/route'
import { GET as getV1Analytics } from '@/app/api/v1/reports/analytics/route'
import { GET as getV1Usage } from '@/app/api/v1/usage/route'
import { GET as getV1UsageExport } from '@/app/api/v1/usage/export/route'
import { getDbPool } from '@/lib/db/pool'
import { buildOpenApiSpec } from '@/lib/openapi/spec'
import { getPayloadClient } from '@/lib/payload'
import { deleteObject } from '@/lib/storage/objectStorage'
import { resetMemoryRateLimits } from '@/lib/security/rateLimit'
import { createApiKey, type ApiKeyScope } from '@/modules/platform'
import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'

// 开放接口的契约用例（清单第 150 节）：OpenAPI 里 25 个操作，逐个对着真实请求核对。
//   1. 不带凭据：要认证的操作都回 401（清单直接取自 OpenAPI，新增接口不补进来就过不了），三个公开接口各回各的；
//   2. 每个操作的成功码；
//   3. 接口自己会回的失败码（404、413、422、409……）各核对一类。
// 要认证的接口都可能回的 429（限流、额度）、502（外部系统不可用）、500（意外失败）与「重试自动联动」的 200
// 在别的用例里（apiUsage、routeErrorContract、integrationResilience），这里不重复。
// 2026-12-11 逐条核对时发现并改掉的几处，正反两面都在这里：
//   同步转化超过 500 行、批量匹配超过 100 条：校验里写了上限，超限回的是 422，不是文档与 OpenAPI 写的 413；
//   GET /boms 的 status、统计报表的 customerId 格式不对、Excel 导入的请求体不是表单：数据库或表单解析报错，回的是 500；
//   Odoo 同步转化开了 pushBack 没给 connectionId：悄悄落库回 200，什么都没有推送（异步接口回 422）。
// 用例自建的记录全部按 ID 清理
describe('开放 API 契约：每个操作的成功码与失败码都对得上 OpenAPI', () => {
  const marker = `contract-${randomBytes(3).toString('hex')}`
  const created = {
    users: [] as string[],
    customers: [] as string[],
    materials: [] as string[],
    apiKeys: [] as string[],
    connections: [] as string[],
    stored: [] as string[],
    bomFiles: [] as string[],
    jobs: [] as string[],
    deliveries: [] as string[],
  }
  let payload: Awaited<ReturnType<typeof getPayloadClient>>
  let key = ''
  let readOnlyKey = ''
  let wideKey = ''
  let customerA = ''
  let customerB = ''
  let customerCodeA = ''
  let materialPN = ''
  let bomA1 = ''
  let bomA2 = ''
  let bomB = ''
  const makeBom = async (customer: string, label: string, hash: string) => {
    const bom = await payload.create({
      collection: 'bom-files',
      data: { file: storedId, customer, versionLabel: `${marker}-${label}`, hash, parseStatus: 'completed', rowCount: 1 },
      overrideAccess: true,
    })
    created.bomFiles.push(String(bom.id))
    await payload.create({
      collection: 'bom-rows',
      data: {
        bomFile: bom.id,
        customer,
        rowNo: 1,
        refdes: 'C1',
        manufacturerPN: materialPN,
        description: '100nF 0603',
        packageRaw: '0603',
        qty: 2,
        rawData: {},
        currentStatus: 'needs_review',
      },
      overrideAccess: true,
    })
    return String(bom.id)
  }
  let storedId = ''
  let odooConnection = ''
  let jiraConnection = ''
  let confluenceConnection = ''
  let queuedJob = ''
  let xlsxBuf = Buffer.alloc(0)

  const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
  const request = (method: 'GET' | 'POST', path: string, options: { body?: BodyInit | null; json?: unknown; raw?: string; key?: string; headers?: Record<string, string> } = {}) => {
    const headers: Record<string, string> = { ...options.headers }
    let body = options.body ?? null
    if (options.json !== undefined || options.raw !== undefined) {
      headers['Content-Type'] = 'application/json'
      body = options.raw ?? JSON.stringify(options.json)
    }
    if (options.key) headers.Authorization = `Bearer ${options.key}`
    return new Request(`http://localhost${path}`, { method, headers, body })
  }
  // 发一个请求，核对状态码；失败时把正文带进断言信息
  const call = async (label: string, run: () => Promise<Response>, expected: number): Promise<string> => {
    const res = await run()
    const text = await res.text()
    expect(res.status, `${label} → ${text.slice(0, 300)}`).toBe(expected)
    return text
  }
  // 取词：调用处用泛型说明自己要读的字段
  const jsonOf = async <T extends object = Record<string, unknown>>(label: string, run: () => Promise<Response>, expected: number): Promise<T> =>
    JSON.parse(await call(label, run, expected)) as T

  const xlsxForm = (customerCode: string, name: string, extra: Record<string, string> = {}) => {
    const form = new FormData()
    form.append('customerCode', customerCode)
    for (const [field, value] of Object.entries(extra)) form.append(field, value)
    form.append('file', new File([xlsxBuf], name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
    return form
  }

  beforeAll(async () => {
    resetMemoryRateLimits()
    payload = await getPayloadClient()

    const custA = await payload.create({
      collection: 'customers',
      data: { name: `${marker}-CustA`, code: `${marker}-CA`, status: 'active' },
      overrideAccess: true,
    })
    // 这个客户要求交付前审批：没通过审批就生成交付包要回 403
    const custB = await payload.create({
      collection: 'customers',
      data: { name: `${marker}-CustB`, code: `${marker}-CB`, status: 'active', reviewApprovalRequired: true },
      overrideAccess: true,
    })
    customerA = String(custA.id)
    customerB = String(custB.id)
    customerCodeA = `${marker}-CA`
    created.customers.push(customerA, customerB)

    const admin = await payload.create({
      collection: 'users',
      data: {
        email: `${marker}-admin@autobom.test`,
        username: `${marker}_admin`,
        password: 'TestPassword123!',
        role: await roleId(payload, 'admin'),
        status: 'active',
        _verified: true,
      },
      overrideAccess: true,
    })
    created.users.push(String(admin.id))
    const actor = await payload.findByID({ collection: 'users', id: String(admin.id), depth: 1, overrideAccess: true })
    const allScopes: ApiKeyScope[] = [
      'boms:read',
      'boms:write',
      'materials:read',
      'materials:write',
      'deliveries:read',
      'deliveries:write',
      'reports:read',
      'webhooks:manage',
    ]
    // 密钥限定在客户 A：拿它去看客户 B 就是 403
    const full = await createApiKey(payload, {
      name: `${marker}-Full`,
      scopes: allScopes,
      ownerId: String(admin.id),
      allowedCustomers: [customerA],
      rateLimitPerMinute: 10_000,
      actor: actor as never,
    })
    const readOnly = await createApiKey(payload, {
      name: `${marker}-ReadOnly`,
      scopes: ['boms:read'],
      ownerId: String(admin.id),
      rateLimitPerMinute: 10_000,
      actor: actor as never,
    })
    // 不限客户范围的密钥：看得到客户 B（审批门禁、跨客户的换版差异）
    const wide = await createApiKey(payload, {
      name: `${marker}-Wide`,
      scopes: allScopes,
      ownerId: String(admin.id),
      rateLimitPerMinute: 10_000,
      actor: actor as never,
    })
    created.apiKeys.push(full.id, readOnly.id, wide.id)
    key = full.plainTextKey
    readOnlyKey = readOnly.plainTextKey
    wideKey = wide.plainTextKey

    materialPN = `${marker.toUpperCase()}-GRM188R71C104K`
    const material = await payload.create({
      collection: 'materials',
      data: {
        materialCode: `${marker.toUpperCase()}-CAP-100N`,
        normalizedName: `${marker} 贴片电容 100nF 16V 0603`,
        category: '电容',
        manufacturer: 'MURATA',
        manufacturerPN: materialPN,
        defaultPackage: '0603',
        lifecycleStatus: 'active',
        isActive: true,
      },
      overrideAccess: true,
    })
    created.materials.push(String(material.id))

    odooConnection = String(
      (
        await payload.create({
          collection: 'integration-connections',
          data: { name: `${marker}-Odoo`, type: 'odoo', mode: 'mock', baseUrl: 'mock://odoo.example.com', customer: customerA, isActive: true },
          overrideAccess: true,
        })
      ).id,
    )
    jiraConnection = String(
      (
        await payload.create({
          collection: 'integration-connections',
          data: {
            name: `${marker}-Jira`,
            type: 'jira',
            mode: 'mock',
            baseUrl: 'mock://jira.example.com',
            config: { projectKey: 'CT', issueType: 'Task' },
            customer: customerA,
            isActive: true,
          },
          overrideAccess: true,
        })
      ).id,
    )
    confluenceConnection = String(
      (
        await payload.create({
          collection: 'integration-connections',
          data: {
            name: `${marker}-Confluence`,
            type: 'confluence',
            mode: 'mock',
            baseUrl: 'mock://confluence.example.com',
            config: { spaceId: 'ENG' },
            customer: customerA,
            isActive: true,
          },
          overrideAccess: true,
        })
      ).id,
    )
    created.connections.push(odooConnection, jiraConnection, confluenceConnection)

    // 三份 BOM 直接建（不走转化）：客户 A 两份、客户 B 一份
    const stored = await payload.create({
      collection: 'stored-files',
      data: {
        storageKey: `raw/bom/test/${marker}.xlsx`,
        filename: `${marker}.xlsx`,
        originalFilename: `${marker}.xlsx`,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        size: 100,
        sha256: marker.padEnd(64, '0'),
        bucket: 'local',
        sourceType: 'bom',
      },
      overrideAccess: true,
    })
    storedId = String(stored.id)
    created.stored.push(storedId)
    bomA1 = await makeBom(customerA, 'A1', `${marker}-h1`)
    bomA2 = await makeBom(customerA, 'A2', `${marker}-h2`)
    bomB = await makeBom(customerB, 'B1', `${marker}-h3`)

    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('BOM')
    sheet.addRow(['位号', '制造商料号', '描述', '封装', '数量'])
    sheet.addRow(['C1', materialPN, '100nF 0603', '0603', 4])
    xlsxBuf = Buffer.from(await workbook.xlsx.writeBuffer())
  }, 60_000)

  afterAll(async () => {
    const client = await getDbPool().connect()
    try {
      await client.query('BEGIN')
      // 与其它并行用例文件的收尾事务排队执行（成因见 helpers/teardownLock.ts）
      await lockTeardown(client)
      // 只清理本用例创建的数据：先查出具体 ID，再按 ID 删，放进一个事务
      const uuids = async (sql: string, values: unknown[]) => (await client.query(sql, values)).rows.map((row: { id: string }) => row.id)
      const rows = await uuids('SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [created.bomFiles])
      const candidates = await uuids('SELECT id FROM matching_candidates WHERE bom_row_id = ANY($1::uuid[])', [rows])
      const runs = await uuids('SELECT id FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [created.bomFiles])
      const staging = await uuids('SELECT id FROM staging_bom_rows WHERE import_job_id = ANY($1::uuid[])', [created.jobs])
      const fromBoms = await client.query<{ file_id: string | null }>('SELECT file_id FROM bom_files WHERE id = ANY($1::uuid[])', [created.bomFiles])
      for (const row of fromBoms.rows) if (row.file_id) created.stored.push(row.file_id)
      const fromDeliveries = await client.query<{ package_file_id: string | null }>(
        'SELECT package_file_id FROM delivery_records WHERE id = ANY($1::uuid[])',
        [created.deliveries],
      )
      for (const row of fromDeliveries.rows) if (row.package_file_id) created.stored.push(row.package_file_id)
      const stored = [...new Set(created.stored)]
      // 对象存储里的文件不参与外键：记下位置，删完记录再删
      const storedObjects = (await client.query('SELECT bucket, storage_key FROM stored_files WHERE id = ANY($1::uuid[])', [stored])).rows
      const targets = [...created.bomFiles, ...created.jobs, ...created.deliveries, ...created.connections]
      await client.query('DELETE FROM notifications WHERE target_id::text = ANY($1::text[])', [[...created.bomFiles, ...created.jobs]])
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [created.users, targets])
      await client.query('DELETE FROM external_links WHERE connection_id = ANY($1::uuid[]) OR local_id = ANY($2::text[])', [
        created.connections,
        created.bomFiles,
      ])
      await client.query('DELETE FROM integration_connections WHERE id = ANY($1::uuid[])', [created.connections])
      await client.query('DELETE FROM delivery_records WHERE id = ANY($1::uuid[])', [created.deliveries])
      await client.query('DELETE FROM matching_candidates WHERE id = ANY($1::uuid[])', [candidates])
      await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [rows])
      await client.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [runs])
      await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [created.bomFiles])
      await client.query('DELETE FROM staging_bom_rows WHERE id = ANY($1::uuid[])', [staging])
      // 受理时排进外箱的任务一并移除：留在队列里的话，之后启动的 Worker 会来处理一条已经不存在的任务
      await client.query("DELETE FROM job_outbox WHERE payload_data->>'importJobId' = ANY($1::text[])", [created.jobs])
      await client.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [created.jobs])
      await client.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [stored])
      await client.query('DELETE FROM api_usage_daily WHERE key_id = ANY($1::uuid[])', [created.apiKeys])
      await client.query('DELETE FROM api_keys WHERE id = ANY($1::uuid[])', [created.apiKeys])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [created.users])
      await client.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [created.materials])
      await client.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [created.customers])
      await client.query('COMMIT')
      for (const object of storedObjects as Array<{ bucket: string; storage_key: string }>) {
        await deleteObject(object.bucket, object.storage_key).catch(() => undefined)
      }
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  })

  it('不带凭据：OpenAPI 里要认证的操作都回 401，三个公开接口各回各的', async () => {
    const anonymous: Array<[string, () => Promise<Response>]> = [
      ['GET /boms', () => getV1Boms(request('GET', '/api/v1/boms'))],
      ['GET /boms/{id}', () => getV1Bom(request('GET', `/api/v1/boms/${bomA1}`), ctx(bomA1))],
      ['GET /boms/{id}/export', () => getV1BomExport(request('GET', `/api/v1/boms/${bomA1}/export`), ctx(bomA1))],
      ['GET /materials', () => getV1Materials(request('GET', '/api/v1/materials'))],
      ['GET /deliveries', () => getV1Deliveries(request('GET', '/api/v1/deliveries'))],
      ['GET /reports/analytics', () => getV1Analytics(request('GET', '/api/v1/reports/analytics'))],
      ['GET /usage', () => getV1Usage(request('GET', '/api/v1/usage'))],
      ['GET /usage/export', () => getV1UsageExport(request('GET', '/api/v1/usage/export'))],
      ['GET /jobs/{id}', () => getV1Job(request('GET', `/api/v1/jobs/${randomUUID()}`), ctx(randomUUID()))],
      [
        'POST /boms/import',
        () => postV1BomImport(request('POST', '/api/v1/boms/import', { body: xlsxForm(customerCodeA, `${marker}-anon.xlsx`) })),
      ],
      ['POST /convert', () => postV1Convert(request('POST', '/api/v1/convert', { json: { customerCode: customerCodeA, rows: [{ description: 'x' }] } }))],
      [
        'POST /convert/async',
        () => postV1ConvertAsync(request('POST', '/api/v1/convert/async', { json: { customerCode: customerCodeA, rows: [{ description: 'x' }] } })),
      ],
      ['POST /materials/match', () => postV1Match(request('POST', '/api/v1/materials/match', { json: { items: [{ description: 'x' }] } }))],
      ['POST /deliveries', () => postV1Deliveries(request('POST', '/api/v1/deliveries', { json: { bomFileId: bomA1 } }))],
      [
        'POST /jobs/{id}/retry-auto-sync',
        () => postV1Retry(request('POST', `/api/v1/jobs/${randomUUID()}/retry-auto-sync`, { json: {} }), ctx(randomUUID())),
      ],
      [
        'POST /integrations/odoo/convert-bom',
        () => postV1OdooConvert(request('POST', '/api/v1/integrations/odoo/convert-bom', { json: { customerCode: customerCodeA, bom: { lines: [{ description: 'x' }] } } })),
      ],
      [
        'POST /integrations/odoo/convert-bom/async',
        () =>
          postV1OdooConvertAsync(
            request('POST', '/api/v1/integrations/odoo/convert-bom/async', { json: { customerCode: customerCodeA, bom: { lines: [{ description: 'x' }] } } }),
          ),
      ],
      [
        'POST /integrations/odoo/push',
        () => postV1OdooPush(request('POST', '/api/v1/integrations/odoo/push', { json: { connectionId: odooConnection, bomFileId: bomA1 } })),
      ],
      [
        'POST /integrations/odoo/eco-diff',
        () => postV1EcoDiff(request('POST', '/api/v1/integrations/odoo/eco-diff', { json: { baseBomId: bomA1, targetBomId: bomA2 } })),
      ],
      [
        'POST /integrations/jira/issues',
        () => postV1JiraIssues(request('POST', '/api/v1/integrations/jira/issues', { json: { connectionId: jiraConnection, bomFileId: bomA1 } })),
      ],
      [
        'POST /integrations/confluence/publish',
        () => postV1Confluence(request('POST', '/api/v1/integrations/confluence/publish', { json: { connectionId: confluenceConnection, bomFileId: bomA1 } })),
      ],
      ['POST /integrations/sync-all', () => postV1SyncAll(request('POST', '/api/v1/integrations/sync-all', { json: { bomFileId: bomA1 } }))],
    ]

    // 清单取自 OpenAPI：规范里要认证的操作（security 不是空数组）必须在上面，上面也不能有规范里没有的
    const spec = buildOpenApiSpec() as { paths: Record<string, Record<string, { security?: unknown }>> }
    const secured = Object.entries(spec.paths).flatMap(([path, item]) =>
      Object.entries(item)
        .filter(([, operation]) => (operation as { security?: unknown }).security === undefined)
        .map(([method]) => `${method.toUpperCase()} ${path}`),
    )
    expect(anonymous.map(([shown]) => shown).sort()).toEqual(secured.sort())

    for (const [shown, run] of anonymous) {
      const body = await jsonOf<{ success: boolean }>(`不带凭据 ${shown}`, run, 401)
      expect(body.success, shown).toBe(false)
    }

    // 公开的三个
    const health = await jsonOf('GET /health', () => getV1Health(request('GET', '/api/v1/health')), 200)
    expect(health).toMatchObject({ success: true, apiVersion: 'v1', status: 'ok', checks: { database: { ok: true } } })

    const document = await jsonOf<{ paths: Record<string, unknown> }>('GET /openapi.json', () => getV1OpenApi(request('GET', '/api/v1/openapi.json')), 200)
    expect(Object.keys(document.paths)).toEqual(expect.arrayContaining(['/convert', '/usage/export', '/integrations/sync-all']))

    await call('POST /integrations/jira/webhook（没有 issue.key）', () => postV1JiraWebhook(request('POST', '/api/v1/integrations/jira/webhook', { json: { webhookEvent: 'x' } })), 400)
  }, 120_000)

  it('每个操作的成功码', async () => {
    const list = await jsonOf<{ data: Array<{ id: string }> }>('GET /boms', () => getV1Boms(request('GET', `/api/v1/boms?customerId=${customerA}`, { key })), 200)
    expect(list.data.map((bom: { id: string }) => bom.id)).toEqual(expect.arrayContaining([bomA1, bomA2]))

    const detail = await jsonOf<{ data: { rows: unknown[] } }>('GET /boms/{id}', () => getV1Bom(request('GET', `/api/v1/boms/${bomA1}`, { key }), ctx(bomA1)), 200)
    expect(detail.data.rows).toHaveLength(1)

    await jsonOf('GET /boms/{id}/export', () => getV1BomExport(request('GET', `/api/v1/boms/${bomA1}/export`, { key }), ctx(bomA1)), 200)

    await jsonOf('GET /materials', () => getV1Materials(request('GET', `/api/v1/materials?q=${marker}`, { key })), 200)
    await jsonOf('POST /materials/match', () => postV1Match(request('POST', '/api/v1/materials/match', { json: { items: [{ manufacturerPN: materialPN }] }, key })), 200)

    await jsonOf('GET /deliveries', () => getV1Deliveries(request('GET', '/api/v1/deliveries', { key })), 200)
    const delivery = await jsonOf<{ data: { deliveryRecordId: string } }>(
      'POST /deliveries',
      () => postV1Deliveries(request('POST', '/api/v1/deliveries', { json: { bomFileId: bomA1, templateId: 'legacy' }, key })),
      201,
    )
    created.deliveries.push(delivery.data.deliveryRecordId)

    await jsonOf('GET /reports/analytics', () => getV1Analytics(request('GET', '/api/v1/reports/analytics?days=7', { key })), 200)
    await jsonOf('GET /usage', () => getV1Usage(request('GET', '/api/v1/usage', { key })), 200)
    await call('GET /usage/export', () => getV1UsageExport(request('GET', '/api/v1/usage/export', { key })), 200)

    // 同步转化：不落库 200、落库首次 201、同一个幂等键重放 200
    const row = { refdes: 'C1', manufacturerPN: materialPN, description: '100nF 0603', packageRaw: '0603', qty: 2 }
    await jsonOf('POST /convert（不落库）', () => postV1Convert(request('POST', '/api/v1/convert', { json: { customerCode: customerCodeA, rows: [row] }, key })), 200)
    const persisted = await jsonOf<{ data: { bomFileId: string } }>(
      'POST /convert（落库）',
      () => postV1Convert(request('POST', '/api/v1/convert', { json: { customerCode: customerCodeA, persist: true, rows: [row] }, key, headers: { 'Idempotency-Key': `${marker}-convert` } })),
      201,
    )
    created.bomFiles.push(String(persisted.data.bomFileId))
    const replayed = await jsonOf<{ data: { idempotentReplay: boolean } }>(
      'POST /convert（幂等重放）',
      () => postV1Convert(request('POST', '/api/v1/convert', { json: { customerCode: customerCodeA, persist: true, rows: [row] }, key, headers: { 'Idempotency-Key': `${marker}-convert` } })),
      200,
    )
    expect(replayed.data.idempotentReplay).toBe(true)

    const accepted = await jsonOf<{ data: { jobId: string; storedFileId: string } }>(
      'POST /convert/async',
      () => postV1ConvertAsync(request('POST', '/api/v1/convert/async', { json: { customerCode: customerCodeA, rows: [row] }, key, headers: { 'Idempotency-Key': `${marker}-async` } })),
      202,
    )
    created.jobs.push(String(accepted.data.jobId))
    created.stored.push(String(accepted.data.storedFileId))
    queuedJob = String(accepted.data.jobId)
    const duplicate = await jsonOf<{ duplicate: boolean }>(
      'POST /convert/async（重复）',
      () => postV1ConvertAsync(request('POST', '/api/v1/convert/async', { json: { customerCode: customerCodeA, rows: [row] }, key, headers: { 'Idempotency-Key': `${marker}-async` } })),
      200,
    )
    expect(duplicate.duplicate).toBe(true)

    const imported = await jsonOf<{ data: { jobId: string; storedFileId: string } }>(
      'POST /boms/import',
      () => postV1BomImport(request('POST', '/api/v1/boms/import', { body: xlsxForm(customerCodeA, `${marker}-import.xlsx`, { versionLabel: `${marker}-import` }), key })),
      202,
    )
    created.jobs.push(String(imported.data.jobId))
    created.stored.push(String(imported.data.storedFileId))
    // 受理时的查重看的是已经建出来的 BOM（文件哈希 + 客户）：同哈希的 BOM 在了，同一份文件再传才是 200 + duplicate。
    // 第一个任务还在排队时重传会再受理一个任务（202），它跑的时候发现同哈希的 BOM 已在就以失败结束，不重复建
    await makeBom(customerA, 'TWIN', createHash('sha256').update(xlsxBuf).digest('hex'))
    const sameFile = await jsonOf<{ duplicate: boolean; data: { bomFileId: string } }>(
      'POST /boms/import（同一份文件再传）',
      () => postV1BomImport(request('POST', '/api/v1/boms/import', { body: xlsxForm(customerCodeA, `${marker}-import.xlsx`), key })),
      200,
    )
    expect(sameFile.duplicate).toBe(true)
    expect(created.bomFiles).toContain(sameFile.data.bomFileId)

    const job = await jsonOf<{ data: { status: string } }>('GET /jobs/{id}', () => getV1Job(request('GET', `/api/v1/jobs/${queuedJob}`, { key }), ctx(queuedJob)), 200)
    expect(job.data.status).toBe('queued')

    await jsonOf(
      'POST /integrations/odoo/convert-bom',
      () => postV1OdooConvert(request('POST', '/api/v1/integrations/odoo/convert-bom', { json: { customerCode: customerCodeA, bom: { lines: [{ manufacturer_pn: materialPN }] } }, key })),
      200,
    )
    const odooAccepted = await jsonOf<{ data: { jobId: string; storedFileId: string } }>(
      'POST /integrations/odoo/convert-bom/async',
      () =>
        postV1OdooConvertAsync(
          request('POST', '/api/v1/integrations/odoo/convert-bom/async', {
            json: { customerCode: customerCodeA, bom: { lines: [{ manufacturer_pn: materialPN }] } },
            key,
            headers: { 'Idempotency-Key': `${marker}-odoo-async` },
          }),
        ),
      202,
    )
    created.jobs.push(String(odooAccepted.data.jobId))
    created.stored.push(String(odooAccepted.data.storedFileId))
    await jsonOf(
      'POST /integrations/odoo/convert-bom/async（重复）',
      () =>
        postV1OdooConvertAsync(
          request('POST', '/api/v1/integrations/odoo/convert-bom/async', {
            json: { customerCode: customerCodeA, bom: { lines: [{ manufacturer_pn: materialPN }] } },
            key,
            headers: { 'Idempotency-Key': `${marker}-odoo-async` },
          }),
        ),
      200,
    )

    const pushed = await jsonOf<{ data: { action: string } }>(
      'POST /integrations/odoo/push',
      () => postV1OdooPush(request('POST', '/api/v1/integrations/odoo/push', { json: { connectionId: odooConnection, bomFileId: bomA1 }, key })),
      200,
    )
    expect(pushed.data.action).toBe('created')
    await jsonOf(
      'POST /integrations/odoo/eco-diff',
      () => postV1EcoDiff(request('POST', '/api/v1/integrations/odoo/eco-diff', { json: { baseBomId: bomA1, targetBomId: bomA2 }, key })),
      200,
    )

    const issue = await jsonOf<{ data: { action: string; issueKey: string } }>(
      'POST /integrations/jira/issues（首次）',
      () => postV1JiraIssues(request('POST', '/api/v1/integrations/jira/issues', { json: { connectionId: jiraConnection, bomFileId: bomA1 }, key })),
      201,
    )
    expect(issue.data.action).toBe('created')
    await jsonOf(
      'POST /integrations/jira/issues（再建）',
      () => postV1JiraIssues(request('POST', '/api/v1/integrations/jira/issues', { json: { connectionId: jiraConnection, bomFileId: bomA1 }, key })),
      200,
    )
    const page = await jsonOf<{ data: { action: string } }>(
      'POST /integrations/confluence/publish（首次）',
      () => postV1Confluence(request('POST', '/api/v1/integrations/confluence/publish', { json: { connectionId: confluenceConnection, bomFileId: bomA1 }, key })),
      201,
    )
    expect(page.data.action).toBe('created')
    await jsonOf(
      'POST /integrations/confluence/publish（再发）',
      () => postV1Confluence(request('POST', '/api/v1/integrations/confluence/publish', { json: { connectionId: confluenceConnection, bomFileId: bomA1 }, key })),
      200,
    )

    const hookBody = { webhookEvent: 'jira:issue_updated', issue: { key: issue.data.issueKey, fields: { status: { name: 'Done' } } } }
    const handled = await jsonOf<{ data: { issueKey: string } }>(
      'POST /integrations/jira/webhook',
      () => postV1JiraWebhook(request('POST', '/api/v1/integrations/jira/webhook', { json: hookBody })),
      200,
    )
    expect(handled.data.issueKey).toBe(issue.data.issueKey)
  }, 120_000)

  it('接口自己会回的失败码', async () => {
    // GET /boms：status 是枚举
    const badStatus = await jsonOf<{ details: { fieldErrors: { status: string[] } } }>('GET /boms?status=bogus', () => getV1Boms(request('GET', '/api/v1/boms?status=bogus', { key })), 422)
    expect(badStatus.details.fieldErrors.status[0]).toContain('uploaded')
    expect(badStatus.details.fieldErrors.status[0]).toContain('failed')
    await jsonOf('GET /boms?status=completed', () => getV1Boms(request('GET', '/api/v1/boms?status=completed', { key })), 200)

    await jsonOf('GET /boms/{id}（不存在）', () => getV1Bom(request('GET', `/api/v1/boms/${randomUUID()}`, { key }), ctx(randomUUID())), 404)
    await jsonOf('GET /boms/{id}（不是 UUID）', () => getV1Bom(request('GET', '/api/v1/boms/not-a-uuid', { key }), ctx('not-a-uuid')), 404)
    await jsonOf(
      'GET /boms/{id}/export（不存在）',
      () => getV1BomExport(request('GET', `/api/v1/boms/${randomUUID()}/export`, { key }), ctx(randomUUID())),
      404,
    )

    // Excel 导入
    await jsonOf('POST /boms/import（请求体是 JSON）', () => postV1BomImport(request('POST', '/api/v1/boms/import', { json: {}, key })), 422)
    await jsonOf(
      'POST /boms/import（缺 file）',
      () => postV1BomImport(request('POST', '/api/v1/boms/import', { body: (() => { const form = new FormData(); form.append('customerCode', customerCodeA); return form })(), key })),
      422,
    )
    await jsonOf(
      'POST /boms/import（扩展名不对）',
      () =>
        postV1BomImport(
          request('POST', '/api/v1/boms/import', {
            body: (() => {
              const form = new FormData()
              form.append('customerCode', customerCodeA)
              form.append('file', new File([xlsxBuf], 'bom.csv', { type: 'text/csv' }))
              return form
            })(),
            key,
          }),
        ),
      422,
    )
    await jsonOf(
      'POST /boms/import（文件是空的）',
      () =>
        postV1BomImport(
          request('POST', '/api/v1/boms/import', {
            body: (() => {
              const form = new FormData()
              form.append('customerCode', customerCodeA)
              form.append('file', new File([new Uint8Array(0)], 'empty.xlsx'))
              return form
            })(),
            key,
          }),
        ),
      422,
    )
    await jsonOf(
      'POST /boms/import（版本标识过长）',
      () => postV1BomImport(request('POST', '/api/v1/boms/import', { body: xlsxForm(customerCodeA, 'v.xlsx', { versionLabel: 'v'.repeat(201) }), key })),
      422,
    )
    await jsonOf(
      'POST /boms/import（客户不存在）',
      () => postV1BomImport(request('POST', '/api/v1/boms/import', { body: xlsxForm('no-such-customer', 'c.xlsx'), key })),
      404,
    )

    // 交付包
    await jsonOf('POST /deliveries（缺 bomFileId）', () => postV1Deliveries(request('POST', '/api/v1/deliveries', { json: {}, key })), 422)
    await jsonOf(
      'POST /deliveries（BOM 不存在）',
      () => postV1Deliveries(request('POST', '/api/v1/deliveries', { json: { bomFileId: randomUUID() }, key })),
      404,
    )
    // 客户 B 要求交付前审批、BOM 还没通过审批：生成交付包回 403（文档此前写的是 422）
    await jsonOf(
      'POST /deliveries（没通过审批）',
      () => postV1Deliveries(request('POST', '/api/v1/deliveries', { json: { bomFileId: bomB, templateId: 'legacy' }, key: wideKey })),
      403,
    )
    // 密钥限定在客户 A：拿它去看客户 B 先被范围拦下
    await jsonOf(
      'GET /reports/analytics（客户不在范围内）',
      () => getV1Analytics(request('GET', `/api/v1/reports/analytics?customerId=${customerB}`, { key })),
      403,
    )
    await jsonOf('GET /deliveries（客户不在范围内）', () => getV1Deliveries(request('GET', `/api/v1/deliveries?customerId=${customerB}`, { key })), 403)

    // 统计报表：看得到全部客户时，客户 ID 的格式不对回零统计，不让数据库的报错变成 500；
    // 客户范围受限的密钥先被范围拦下（403），走不到数据库
    const zeros = await jsonOf<{ data: { operations: { totalBoms: number } } }>(
      'GET /reports/analytics（客户 ID 不是 UUID）',
      () => getV1Analytics(request('GET', '/api/v1/reports/analytics?customerId=not-a-uuid', { key: wideKey })),
      200,
    )
    expect(zeros.data.operations.totalBoms).toBe(0)

    // 同步转化
    const rows501 = Array.from({ length: 501 }, (_, index) => ({ refdes: `R${index}`, description: `电阻 ${index} ${marker}` }))
    await call(
      'POST /convert（501 行）',
      () => postV1Convert(request('POST', '/api/v1/convert', { json: { customerCode: customerCodeA, rows: rows501 }, key })),
      413,
    )
    await jsonOf(
      'POST /convert（行号重复）',
      () => postV1Convert(request('POST', '/api/v1/convert', { json: { customerCode: customerCodeA, rows: [{ rowNo: 1, description: 'a' }, { rowNo: 1, description: 'b' }] }, key })),
      422,
    )
    await jsonOf(
      'POST /convert（不是 JSON）',
      () => postV1Convert(request('POST', '/api/v1/convert', { raw: '{not json', key })),
      422,
    )
    await jsonOf(
      'POST /convert（客户不存在）',
      () => postV1Convert(request('POST', '/api/v1/convert', { json: { customerCode: 'no-such-customer', rows: [{ description: 'a' }] }, key })),
      404,
    )
    await jsonOf(
      'POST /convert（只读密钥落库）',
      () => postV1Convert(request('POST', '/api/v1/convert', { json: { customerCode: customerCodeA, persist: true, rows: [{ description: 'a' }] }, key: readOnlyKey })),
      403,
    )

    // 异步转化
    await jsonOf(
      'POST /convert/async（不是 JSON）',
      () => postV1ConvertAsync(request('POST', '/api/v1/convert/async', { raw: '{not json', key })),
      400,
    )
    await jsonOf(
      'POST /convert/async（每一行都缺少可匹配字段）',
      () => postV1ConvertAsync(request('POST', '/api/v1/convert/async', { json: { customerCode: customerCodeA, rows: [{ refdes: 'R1' }, { refdes: 'R2' }] }, key })),
      422,
    )
    const rows10001 = Array.from({ length: 10_001 }, (_, index) => ({ description: `电阻 ${index} ${marker}` }))
    await call(
      'POST /convert/async（10,001 行）',
      () => postV1ConvertAsync(request('POST', '/api/v1/convert/async', { json: { customerCode: customerCodeA, rows: rows10001 }, key })),
      413,
    )
    await jsonOf(
      'POST /convert/async（客户不存在）',
      () => postV1ConvertAsync(request('POST', '/api/v1/convert/async', { json: { customerCode: 'no-such-customer', rows: [{ description: 'a' }] }, key })),
      404,
    )

    // 批量匹配
    await call(
      'POST /materials/match（101 条）',
      () => postV1Match(request('POST', '/api/v1/materials/match', { json: { items: Array.from({ length: 101 }, (_, index) => ({ description: `物料 ${index}` })) }, key })),
      413,
    )
    await jsonOf(
      'POST /materials/match（topK 超出）',
      () => postV1Match(request('POST', '/api/v1/materials/match', { json: { topK: 11, items: [{ description: 'x' }] }, key })),
      422,
    )

    // 任务
    await jsonOf('GET /jobs/{id}（不存在）', () => getV1Job(request('GET', `/api/v1/jobs/${randomUUID()}`, { key }), ctx(randomUUID())), 404)
    await jsonOf(
      'POST /jobs/{id}/retry-auto-sync（不是 JSON）',
      () => postV1Retry(request('POST', `/api/v1/jobs/${queuedJob}/retry-auto-sync`, { raw: '{not json', key }), ctx(queuedJob)),
      400,
    )
    await jsonOf(
      'POST /jobs/{id}/retry-auto-sync（任务不存在）',
      () => postV1Retry(request('POST', `/api/v1/jobs/${randomUUID()}/retry-auto-sync`, { json: {}, key }), ctx(randomUUID())),
      404,
    )
    await jsonOf(
      'POST /jobs/{id}/retry-auto-sync（任务还没完成）',
      () => postV1Retry(request('POST', `/api/v1/jobs/${queuedJob}/retry-auto-sync`, { json: {}, key }), ctx(queuedJob)),
      422,
    )

    // Odoo
    await jsonOf(
      'POST /integrations/odoo/convert-bom（pushBack 没给 connectionId）',
      () =>
        postV1OdooConvert(
          request('POST', '/api/v1/integrations/odoo/convert-bom', { json: { customerCode: customerCodeA, pushBack: true, bom: { lines: [{ description: 'x' }] } }, key }),
        ),
      422,
    )
    const lines501 = Array.from({ length: 501 }, (_, index) => ({ line_id: index, description: `Odoo 物料 ${index}` }))
    await call(
      'POST /integrations/odoo/convert-bom（501 行）',
      () => postV1OdooConvert(request('POST', '/api/v1/integrations/odoo/convert-bom', { json: { customerCode: customerCodeA, bom: { lines: lines501 } }, key })),
      413,
    )
    await jsonOf(
      'POST /integrations/odoo/convert-bom（客户不存在）',
      () =>
        postV1OdooConvert(
          request('POST', '/api/v1/integrations/odoo/convert-bom', { json: { customerCode: 'no-such-customer', bom: { lines: [{ description: 'x' }] } }, key }),
        ),
      404,
    )
    await jsonOf(
      'POST /integrations/odoo/convert-bom/async（不是 JSON）',
      () => postV1OdooConvertAsync(request('POST', '/api/v1/integrations/odoo/convert-bom/async', { raw: '{not json', key })),
      400,
    )
    await jsonOf(
      'POST /integrations/odoo/convert-bom/async（pushBack 没给 connectionId）',
      () =>
        postV1OdooConvertAsync(
          request('POST', '/api/v1/integrations/odoo/convert-bom/async', { json: { customerCode: customerCodeA, pushBack: true, bom: { lines: [{ description: 'x' }] } }, key }),
        ),
      422,
    )
    await jsonOf(
      'POST /integrations/odoo/convert-bom/async（连接不存在）',
      () =>
        postV1OdooConvertAsync(
          request('POST', '/api/v1/integrations/odoo/convert-bom/async', {
            json: { customerCode: customerCodeA, pushBack: true, connectionId: randomUUID(), bom: { lines: [{ description: 'x' }] } },
            key,
          }),
        ),
      404,
    )

    // 外部系统
    await jsonOf(
      'POST /integrations/odoo/push（连接不存在）',
      () => postV1OdooPush(request('POST', '/api/v1/integrations/odoo/push', { json: { connectionId: randomUUID(), bomFileId: bomA1 }, key })),
      404,
    )
    await jsonOf(
      'POST /integrations/odoo/eco-diff（BOM 不存在）',
      () => postV1EcoDiff(request('POST', '/api/v1/integrations/odoo/eco-diff', { json: { baseBomId: randomUUID(), targetBomId: bomA2 }, key })),
      404,
    )
    await jsonOf(
      'POST /integrations/odoo/eco-diff（同一份 BOM）',
      () => postV1EcoDiff(request('POST', '/api/v1/integrations/odoo/eco-diff', { json: { baseBomId: bomA1, targetBomId: bomA1 }, key })),
      422,
    )
    await jsonOf(
      'POST /integrations/odoo/eco-diff（不是同一个客户）',
      () => postV1EcoDiff(request('POST', '/api/v1/integrations/odoo/eco-diff', { json: { baseBomId: bomA1, targetBomId: bomB }, key: readOnlyKey })),
      422,
    )
    // 密钥限定在客户 A 时看不到客户 B 的 BOM：按不存在回
    await jsonOf(
      'POST /integrations/odoo/eco-diff（目标 BOM 不在范围内）',
      () => postV1EcoDiff(request('POST', '/api/v1/integrations/odoo/eco-diff', { json: { baseBomId: bomA1, targetBomId: bomB }, key })),
      404,
    )
    await jsonOf(
      'POST /integrations/jira/issues（连接不存在）',
      () => postV1JiraIssues(request('POST', '/api/v1/integrations/jira/issues', { json: { connectionId: randomUUID(), bomFileId: bomA1 }, key })),
      404,
    )
    await jsonOf(
      'POST /integrations/confluence/publish（连接不存在）',
      () => postV1Confluence(request('POST', '/api/v1/integrations/confluence/publish', { json: { connectionId: randomUUID(), bomFileId: bomA1 }, key })),
      404,
    )
    await jsonOf(
      'POST /integrations/confluence/publish（标题过长）',
      () => postV1Confluence(request('POST', '/api/v1/integrations/confluence/publish', { json: { connectionId: confluenceConnection, bomFileId: bomA1, title: 't'.repeat(256) }, key })),
      422,
    )
    await jsonOf(
      'POST /integrations/sync-all（BOM 不存在）',
      () => postV1SyncAll(request('POST', '/api/v1/integrations/sync-all', { json: { bomFileId: randomUUID() }, key })),
      404,
    )
    await jsonOf('POST /integrations/sync-all（缺 bomFileId）', () => postV1SyncAll(request('POST', '/api/v1/integrations/sync-all', { json: {}, key })), 422)

    // Jira 入站 Webhook：设了口令才验签
    await jsonOf('POST /integrations/jira/webhook（不是 JSON）', () => postV1JiraWebhook(request('POST', '/api/v1/integrations/jira/webhook', { raw: 'not json' })), 400)
    const previous = process.env.JIRA_WEBHOOK_SECRET
    process.env.JIRA_WEBHOOK_SECRET = `${marker}-webhook-secret`
    try {
      const raw = JSON.stringify({ issue: { key: 'CT-1' } })
      await jsonOf(
        'POST /integrations/jira/webhook（签名不对）',
        () => postV1JiraWebhook(request('POST', '/api/v1/integrations/jira/webhook', { raw, headers: { 'X-Hub-Signature': 'sha256=bad' } })),
        401,
      )
      const signature = `sha256=${createHmac('sha256', `${marker}-webhook-secret`).update(raw, 'utf8').digest('hex')}`
      await jsonOf(
        'POST /integrations/jira/webhook（签名正确）',
        () => postV1JiraWebhook(request('POST', '/api/v1/integrations/jira/webhook', { raw, headers: { 'X-Hub-Signature': signature } })),
        200,
      )
    } finally {
      if (previous === undefined) delete process.env.JIRA_WEBHOOK_SECRET
      else process.env.JIRA_WEBHOOK_SECRET = previous
    }
  }, 120_000)
})
