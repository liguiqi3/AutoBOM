// @vitest-environment node
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import ExcelJS from 'exceljs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { GET as getV1BomExport } from '@/app/api/v1/boms/[id]/export/route'
import { POST as postV1BomImport } from '@/app/api/v1/boms/import/route'
import { POST as postV1Convert } from '@/app/api/v1/convert/route'
import { GET as getV1Job } from '@/app/api/v1/jobs/[id]/route'
import { POST as postV1MaterialsMatch } from '@/app/api/v1/materials/match/route'
import { POST as postV1OdooConvertBom } from '@/app/api/v1/integrations/odoo/convert-bom/route'
import { POST as postV1OdooPush } from '@/app/api/v1/integrations/odoo/push/route'
import { POST as postV1JiraIssues } from '@/app/api/v1/integrations/jira/issues/route'
import { POST as postV1ConfluencePublish } from '@/app/api/v1/integrations/confluence/publish/route'
import { POST as postV1SyncAll } from '@/app/api/v1/integrations/sync-all/route'
import { getDbPool } from '@/lib/db/pool'
import { getPayloadClient } from '@/lib/payload'
import { resetMemoryRateLimits } from '@/lib/security/rateLimit'
import {
  buildOdooEcoDiffForBoms,
  convertOdooBomDirect,
  createJiraIssueForBom,
  handleJiraInboundWebhook,
  publishBomReportToConfluence,
  pushBomToOdoo,
  testIntegrationConnection,
} from '@/modules/integrations'
import { createApiKey, type ApiKeyScope } from '@/modules/platform'
import { roleId } from '../helpers/roles'

// v0.29.0 集成测试：Headless API BOM 实时/落库转化、批量元器件推荐、Odoo PLM JSON-RPC 2.0 互操作、
// Jira 建单与入站 Webhook 验签、Confluence 知识库增量发布与外部追溯台账。
describe('v0.29.0：Headless API 转化 + Odoo PLM + Jira/Confluence 企业集成', () => {
  const marker = `ent-${randomBytes(4).toString('hex')}`
  const created = {
    users: [] as string[],
    customers: [] as string[],
    materials: [] as string[],
    apiKeys: [] as string[],
    connections: [] as string[],
    webhooks: [] as string[],
    bomFiles: [] as string[],
    storedFiles: [] as string[],
  }
  let payload: Awaited<ReturnType<typeof getPayloadClient>>
  let adminActor: Record<string, unknown>
  let adminUserId = ''
  let customerId = ''
  let customerCode = ''
  let apiKeyPlain = ''
  let materialCode = ''
  let materialPN = ''

  beforeAll(async () => {
    resetMemoryRateLimits()
    payload = await getPayloadClient()

    customerCode = `${marker.toUpperCase()}-CUST`
    const cust = await payload.create({
      collection: 'customers',
      data: { name: `${marker}-Customer`, code: customerCode, status: 'active' },
      overrideAccess: true,
    })
    customerId = String(cust.id)
    created.customers.push(customerId)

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
    adminUserId = String(admin.id)
    adminActor = (await payload.findByID({
      collection: 'users',
      id: String(admin.id),
      depth: 1,
      overrideAccess: true,
    })) as unknown as Record<string, unknown>

    materialCode = `${marker.toUpperCase()}-CAP-100N`
    materialPN = `${marker.toUpperCase()}-GRM188R71C104K`
    const mat = await payload.create({
      collection: 'materials',
      data: {
        materialCode,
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
    created.materials.push(String(mat.id))

    const key = await createApiKey(payload, {
      name: `${marker}-OdooKey`,
      scopes: ['boms:read', 'boms:write', 'materials:read', 'deliveries:write'],
      ownerId: String(admin.id),
      allowedCustomers: [customerId],
      rateLimitPerMinute: 300,
      actor: adminActor as never,
    })
    created.apiKeys.push(key.id)
    apiKeyPlain = key.plainTextKey
  }, 60_000)

  afterAll(async () => {
    const pool = getDbPool()
    if (created.bomFiles.length > 0) {
      await pool.query('DELETE FROM external_links WHERE local_id = ANY($1::text[])', [created.bomFiles])
      await pool.query('DELETE FROM matching_candidates WHERE bom_row_id IN (SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[]))', [created.bomFiles])
      await pool.query('DELETE FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [created.bomFiles])
      await pool.query('DELETE FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [created.bomFiles])
      const sfRows = await pool.query<{ file_id: string }>('SELECT file_id FROM bom_files WHERE id = ANY($1::uuid[])', [created.bomFiles])
      for (const r of sfRows.rows) if (r.file_id) created.storedFiles.push(r.file_id)
      await pool.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [created.bomFiles])
    }
    if (created.storedFiles.length > 0) {
      await pool.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [created.storedFiles])
    }
    if (created.webhooks.length > 0) {
      // 投递记录对订阅是 set null 外键：先按订阅 ID 删投递记录，再删订阅本身
      await pool.query('DELETE FROM webhook_deliveries WHERE webhook_id = ANY($1::uuid[])', [created.webhooks])
      await pool.query('DELETE FROM webhooks WHERE id = ANY($1::uuid[])', [created.webhooks])
    }
    if (created.connections.length > 0) {
      await pool.query('DELETE FROM external_links WHERE connection_id = ANY($1::uuid[])', [created.connections])
      await pool.query('DELETE FROM integration_connections WHERE id = ANY($1::uuid[])', [created.connections])
    }
    if (created.apiKeys.length > 0) {
      await pool.query('DELETE FROM api_usage_daily WHERE key_id = ANY($1::uuid[])', [created.apiKeys])
      await pool.query('DELETE FROM api_keys WHERE id = ANY($1::uuid[])', [created.apiKeys])
    }
    if (created.materials.length > 0) {
      await pool.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [created.materials])
    }
    if (created.users.length > 0) {
      await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[])', [created.users])
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [created.users])
    }
    if (created.customers.length > 0) {
      await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [created.customers])
    }
  })

  it('Headless API v1：实时 JSON 转化、Idempotency-Key 幂等落库、批量元器件推荐与 Odoo 格式导出', async () => {
    // 1. 无状态实时转化（persist=false）
    const resRealtime = await postV1Convert(
      new Request('http://localhost/api/v1/convert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKeyPlain}` },
        body: JSON.stringify({
          customerCode,
          persist: false,
          rows: [
            { refdes: 'C1,C2', manufacturerPN: materialPN, description: '100nF 0603', packageRaw: '0603', qty: 2 },
            { refdes: 'U9', manufacturerPN: `${marker}-UNKNOWN-IC`, description: '定制电源 IC', packageRaw: 'QFN', qty: 1 },
          ],
        }),
      }),
    )
    expect(resRealtime.status).toBe(200)
    const rtJson = (await resRealtime.json()) as {
      success: boolean
      data: { persisted: boolean; summary: { matchedRows: number; unmatchedRows: number }; rows: Array<{ materialCode: string }> }
    }
    expect(rtJson.success).toBe(true)
    expect(rtJson.data.persisted).toBe(false)
    expect(rtJson.data.summary.matchedRows).toBe(1)
    expect(rtJson.data.summary.unmatchedRows).toBe(1)
    expect(rtJson.data.rows[0]?.materialCode).toBe(materialCode)

    // 2. 落库模式 + Idempotency-Key 幂等重放
    const idemKey = `idem-${marker}`
    const makePersistReq = () =>
      new Request('http://localhost/api/v1/convert', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKeyPlain}`,
          'Idempotency-Key': idemKey,
        },
        body: JSON.stringify({
          customerCode,
          versionLabel: `${marker}-PCBA-V1`,
          persist: true,
          rows: [
            { refdes: 'C1,C2', manufacturerPN: materialPN, description: '100nF 0603', packageRaw: '0603', qty: 2 },
            { refdes: 'U9', manufacturerPN: `${marker}-UNKNOWN-IC`, description: '定制电源 IC', packageRaw: 'QFN', qty: 1 },
          ],
        }),
      })

    const resPersist1 = await postV1Convert(makePersistReq())
    expect(resPersist1.status).toBe(201)
    const p1 = (await resPersist1.json()) as { data: { bomFileId: string; idempotentReplay: boolean } }
    expect(p1.data.bomFileId).toBeTruthy()
    expect(p1.data.idempotentReplay).toBe(false)
    created.bomFiles.push(p1.data.bomFileId)

    const resPersist2 = await postV1Convert(makePersistReq())
    expect(resPersist2.status).toBe(200)
    const p2 = (await resPersist2.json()) as { data: { bomFileId: string; idempotentReplay: boolean } }
    expect(p2.data.bomFileId).toBe(p1.data.bomFileId)
    expect(p2.data.idempotentReplay).toBe(true)

    // 3. 批量元器件推荐
    const resMatch = await postV1MaterialsMatch(
      new Request('http://localhost/api/v1/materials/match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKeyPlain },
        body: JSON.stringify({ items: [{ manufacturerPN: materialPN, packageRaw: '0603' }] }),
      }),
    )
    expect(resMatch.status).toBe(200)
    const mJson = (await resMatch.json()) as { data: Array<{ candidates: Array<{ materialCode: string }> }> }
    expect(mJson.data[0]?.candidates[0]?.materialCode).toBe(materialCode)

    // 4. Odoo 标准 CSV 与 JSON 导出
    const resOdooCsv = await getV1BomExport(
      new Request(`http://localhost/api/v1/boms/${p1.data.bomFileId}/export?format=odoo_csv`, {
        headers: { Authorization: `Bearer ${apiKeyPlain}` },
      }),
      { params: Promise.resolve({ id: p1.data.bomFileId }) },
    )
    expect(resOdooCsv.status).toBe(200)
    const csvText = await resOdooCsv.text()
    expect(csvText).toContain('bom_line_ids/product_id/default_code')
    expect(csvText).toContain(materialCode)

    // 5. Headless 异步大文件 Excel 导入（POST /api/v1/boms/import → 202 + 事务外箱 + GET /api/v1/jobs/[id]）
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('BOM')
    ws.addRow(['位号', '制造商料号', '描述', '封装', '数量'])
    ws.addRow(['C1', materialPN, '100nF 0603', '0603', 4])
    const xlsxBuf = Buffer.from(await wb.xlsx.writeBuffer())
    const form = new FormData()
    form.append('customerCode', customerCode)
    // 版本标识：给了就随任务走下去（之前这个字段没人读——两套 SDK 的 Excel 导入都会带，传了被悄悄丢掉）
    const excelVersionLabel = `${marker}-excel-v7`
    form.append('versionLabel', excelVersionLabel)
    form.append(
      'file',
      new File([xlsxBuf], `${marker}-async.xlsx`, {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
    )
    const resAsync = await postV1BomImport(
      new Request('http://localhost/api/v1/boms/import', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKeyPlain}` },
        body: form,
      }),
    )
    expect(resAsync.status).toBe(202)
    const asyncBody = (await resAsync.json()) as { data: { jobId: string; status: string; storedFileId: string } }
    expect(asyncBody.data.status).toBe('queued')
    created.storedFiles.push(asyncBody.data.storedFileId)

    const resJob = await getV1Job(
      new Request(`http://localhost/api/v1/jobs/${asyncBody.data.jobId}`, {
        headers: { Authorization: `Bearer ${apiKeyPlain}` },
      }),
      { params: Promise.resolve({ id: asyncBody.data.jobId }) },
    )
    expect(resJob.status).toBe(200)
    const jobJson = (await resJob.json()) as { data: { id: string; status: string; versionLabel?: string | null } }
    expect(jobJson.data.id).toBe(asyncBody.data.jobId)
    expect(jobJson.data.status).toBe('queued')
    // 受理时记在任务上：Worker 建的 BOM 用它当版本标识，重试也从这里取（任务跑完后的那一步见 apiUsageOps 的 Excel 导入用例）
    expect(jobJson.data.versionLabel).toBe(excelVersionLabel)

    // 超过 200 个字符的版本标识在受理时拒绝，不建任务、不占额度
    const tooLongForm = new FormData()
    tooLongForm.append('customerCode', customerCode)
    tooLongForm.append('versionLabel', 'v'.repeat(201))
    tooLongForm.append(
      'file',
      new File([xlsxBuf], `${marker}-async.xlsx`, {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
    )
    const resTooLong = await postV1BomImport(
      new Request('http://localhost/api/v1/boms/import', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKeyPlain}` },
        body: tooLongForm,
      }),
    )
    const tooLongText = await resTooLong.text()
    expect(resTooLong.status, tooLongText).toBe(422)
    expect(tooLongText).toContain('versionLabel')

    // 6. 作用域收紧：BOM 内容写出站（Jira / Confluence / Odoo 推送与回写）必须带 deliveries:write，
    //    只凭 boms:read 或 boms:write 不行；鉴权在连接查找之前，所以连接 ID 随便给也应当先被 403 挦下
    const callV1 = async (
      handler: (req: Request, ctx: never) => Promise<Response>,
      path: string,
      key: string,
      body: unknown,
    ) =>
      handler(
        new Request(`http://localhost${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
          body: JSON.stringify(body),
        }),
        {} as never,
      )
    const issueScopedKey = async (name: string, scopes: ApiKeyScope[]) => {
      const k = await createApiKey(payload, {
        name: `${marker}-${name}`,
        scopes,
        ownerId: adminUserId,
        allowedCustomers: [customerId],
        rateLimitPerMinute: 300,
        actor: adminActor as never,
      })
      created.apiKeys.push(k.id)
      return k.plainTextKey
    }
    const writeOnlyKey = await issueScopedKey('WriteOnly', ['boms:write'])
    const readOnlyKey = await issueScopedKey('ReadOnly', ['boms:read'])
    const bogusTarget = { connectionId: randomUUID(), bomFileId: p1.data.bomFileId }

    // 开了 pushBack 就要带 connectionId（参数校验在鉴权之前，不带会先回 422）；连接 ID 随便给，鉴权在连接查找之前
    const resPushBack = await callV1(postV1OdooConvertBom, '/api/v1/integrations/odoo/convert-bom', writeOnlyKey, {
      customerCode,
      pushBack: true,
      connectionId: bogusTarget.connectionId,
      bom: { bom_code: `${marker}-SCOPE`, lines: [{ line_id: 1, manufacturer_pn: materialPN }] },
    })
    expect(resPushBack.status).toBe(403)
    expect(await resPushBack.text()).toContain('deliveries:write')

    const resOdooPushDenied = await callV1(postV1OdooPush, '/api/v1/integrations/odoo/push', readOnlyKey, bogusTarget)
    expect(resOdooPushDenied.status).toBe(403)
    expect(await resOdooPushDenied.text()).toContain('deliveries:write')

    const resJiraDenied = await callV1(postV1JiraIssues, '/api/v1/integrations/jira/issues', readOnlyKey, bogusTarget)
    expect(resJiraDenied.status).toBe(403)
    expect(await resJiraDenied.text()).toContain('deliveries:write')

    const resConfluenceDenied = await callV1(
      postV1ConfluencePublish,
      '/api/v1/integrations/confluence/publish',
      readOnlyKey,
      bogusTarget,
    )
    expect(resConfluenceDenied.status).toBe(403)
    expect(await resConfluenceDenied.text()).toContain('deliveries:write')

    // 反过来只带 deliveries:write 的密钥回写 Odoo 也差 boms:write（回写必然落库），报的是缺的那个作用域
    const deliveryOnlyKey = await issueScopedKey('DeliveryOnly', ['deliveries:write'])
    const resPushBackNoWrite = await callV1(
      postV1OdooConvertBom,
      '/api/v1/integrations/odoo/convert-bom',
      deliveryOnlyKey,
      { customerCode, pushBack: true, connectionId: bogusTarget.connectionId, bom: { bom_code: `${marker}-SCOPE`, lines: [{ line_id: 1, manufacturer_pn: materialPN }] } },
    )
    expect(resPushBackNoWrite.status).toBe(403)
    expect(await resPushBackNoWrite.text()).toContain('boms:write')

    // 清理本用例建的 import_job 与 job_outbox 行（严格按 ID 清理）
    const pool = getDbPool()
    const outboxRows = await pool.query<{ id: string }>(
      "SELECT id FROM job_outbox WHERE payload_data->>'importJobId' = $1",
      [asyncBody.data.jobId],
    )
    const outboxIds = outboxRows.rows.map((r) => r.id)
    if (outboxIds.length > 0) {
      await pool.query('DELETE FROM job_outbox WHERE id = ANY($1::uuid[])', [outboxIds])
    }
    await pool.query('DELETE FROM import_jobs WHERE id = $1', [asyncBody.data.jobId])
  }, 20_000)

  it('Odoo PLM 互操作：一步式转化、JSON-RPC 2.0 推送（Live 协议验证）与 ECO 换版差异', async () => {
    const prevEnv = process.env.TEST_ODOO_KEY
    process.env.TEST_ODOO_KEY = 'odoo-secret-token'
    try {
      const conn = await payload.create({
        collection: 'integration-connections',
        data: {
          name: `${marker}-Odoo-Live`,
          type: 'odoo',
          mode: 'live',
          baseUrl: 'https://odoo.example.com',
          secretEnvKey: 'TEST_ODOO_KEY',
          config: { db: 'prod_erp', username: 'bom_bot' },
          isActive: true,
        },
        overrideAccess: true,
      })
      created.connections.push(String(conn.id))

      // 严格模拟 Odoo 17 / 18 的 JSON-RPC 2.0 协议与实体校验：
      // - execute_kw 的 search 位置参数只能传 [domain]，limit 必须放在第 7 个参数（kwargs）
      // - product.template / product.product 的 name 必填、type 只能是 consu / service（传入旧值 'product' 立刻报错）
      // - mrp.bom 的 product_tmpl_id 必填且指向已有成品模板、type 只能是 normal / phantom、子件必须存在
      // - mrp.bom 的 write 目标必须存在，且带 (5,0,0) 清空原有行
      const rpcCalls: Array<{ service: string; method: string; model?: string; op?: string }> = []
      const templates = new Map<number, { default_code: string; name: string; type: string }>()
      const products = new Map<number, { default_code: string; name: string; type: string }>()
      const boms = new Map<number, { product_tmpl_id: number; code: string; lines: unknown[] }>()
      let nextTemplateId = 7001
      let nextProductId = 5001
      let nextBomId = 9001
      const rpcError = (message: string) => ({
        ok: true,
        status: 200,
        json: async () => ({ error: { message: 'Odoo Server Error', data: { message } } }),
        text: async () => message,
      })
      const rpcOk = (result: unknown) => ({
        ok: true,
        status: 200,
        json: async () => ({ result }),
        text: async () => '',
      })
      const fakeOdooFetch = async (_url: string, init?: RequestInit) => {
        const parsed = JSON.parse(String(init?.body || '{}')) as {
          params: { service: string; method: string; args: unknown[] }
        }
        const { service, method, args } = parsed.params
        const model = typeof args[3] === 'string' ? args[3] : undefined
        const op = typeof args[4] === 'string' ? args[4] : undefined
        const posArgs = Array.isArray(args[5]) ? args[5] : []
        rpcCalls.push({ service, method, model, op })
        if (service === 'common' && method === 'authenticate') return rpcOk(42)

        if (op === 'search') {
          if (posArgs.length !== 1 || !Array.isArray(posArgs[0])) {
            return rpcError(`search positional args invalid: expected [domain], got ${JSON.stringify(posArgs)}`)
          }
          const domain = posArgs[0] as Array<[string, string, unknown]>
          const [field, operator, value] = domain[0] || []
          if (operator !== '=') return rpcOk([])
          if (model === 'product.template' && field === 'default_code') {
            return rpcOk([...templates.entries()].filter(([, v]) => v.default_code === value).map(([id]) => id))
          }
          if (model === 'product.product' && field === 'default_code') {
            return rpcOk([...products.entries()].filter(([, v]) => v.default_code === value).map(([id]) => id))
          }
          if (model === 'mrp.bom' && field === 'id') {
            return rpcOk(boms.has(Number(value)) ? [Number(value)] : [])
          }
          return rpcOk([])
        }

        if ((model === 'product.template' || model === 'product.product') && op === 'create') {
          const vals = (posArgs[0] || {}) as { name?: unknown; default_code?: unknown; type?: unknown }
          if (typeof vals.name !== 'string' || !vals.name.trim()) return rpcError(`${model}: missing required field 'name'`)
          if (vals.type !== 'consu' && vals.type !== 'service') {
            return rpcError(`Wrong value for ${model}.type: ${JSON.stringify(vals.type)}`)
          }
          if (model === 'product.template') {
            const id = nextTemplateId++
            templates.set(id, { default_code: String(vals.default_code || ''), name: vals.name, type: vals.type })
            return rpcOk(id)
          }
          const id = nextProductId++
          products.set(id, { default_code: String(vals.default_code || ''), name: vals.name, type: vals.type })
          return rpcOk(id)
        }

        if (model === 'mrp.bom' && (op === 'create' || op === 'write')) {
          const targetIds = op === 'write' ? (posArgs[0] as number[]) : []
          const vals = (op === 'write' ? posArgs[1] : posArgs[0]) as {
            product_tmpl_id?: unknown
            code?: unknown
            type?: unknown
            product_qty?: unknown
            bom_line_ids?: unknown[]
          }
          if (typeof vals.product_tmpl_id !== 'number' || !templates.has(vals.product_tmpl_id)) {
            return rpcError(`mrp.bom: missing or unknown required field 'product_tmpl_id': ${JSON.stringify(vals.product_tmpl_id)}`)
          }
          if (vals.type !== 'normal' && vals.type !== 'phantom') {
            return rpcError(`Wrong value for mrp.bom.type: ${JSON.stringify(vals.type)}`)
          }
          if (typeof vals.product_qty !== 'number' || vals.product_qty <= 0) {
            return rpcError('The quantity to produce must be positive!')
          }
          const cmds = Array.isArray(vals.bom_line_ids) ? vals.bom_line_ids : []
          if (op === 'write') {
            if (!Array.isArray(targetIds) || targetIds.length !== 1 || !boms.has(targetIds[0]!)) {
              return rpcError(`mrp.bom write target not found: ${JSON.stringify(targetIds)}`)
            }
            const firstCmd = cmds[0] as unknown[]
            if (!Array.isArray(firstCmd) || firstCmd[0] !== 5) {
              return rpcError('mrp.bom write must clear existing lines with (5, 0, 0) before adding lines')
            }
          }
          for (const rawCmd of cmds) {
            const cmd = rawCmd as [number, number, { product_id?: number; product_qty?: number }]
            if (cmd[0] === 0) {
              if (typeof cmd[2]?.product_id !== 'number' || !products.has(cmd[2].product_id)) {
                return rpcError(`mrp.bom.line: unknown product_id ${JSON.stringify(cmd[2]?.product_id)}`)
              }
              if (typeof cmd[2]?.product_qty !== 'number' || cmd[2].product_qty < 0) {
                return rpcError('mrp.bom.line: negative product_qty')
              }
            }
          }
          if (op === 'create') {
            const id = nextBomId++
            boms.set(id, { product_tmpl_id: vals.product_tmpl_id, code: String(vals.code || ''), lines: cmds })
            return rpcOk(id)
          }
          boms.set(targetIds[0]!, { product_tmpl_id: vals.product_tmpl_id, code: String(vals.code || ''), lines: cmds })
          return rpcOk(true)
        }
        return rpcError(`unexpected Odoo RPC call: ${service}.${method}(${model}.${op})`)
      }

      // 连通性检测
      const testRes = await testIntegrationConnection(payload, {
        connectionId: String(conn.id),
        actor: adminActor as never,
        fetchImpl: fakeOdooFetch,
      })
      expect(testRes.status).toBe('LIVE OK (uid=42)')

      // 1. Odoo 一步式转化 + 首次推送回写（应创建成品模板、子件与 mrp.bom #9001）
      const odooConverted = await convertOdooBomDirect(payload, {
        customerId,
        persist: true,
        pushBack: true,
        connectionId: String(conn.id),
        actor: adminActor as never,
        fetchImpl: fakeOdooFetch,
        odooPayload: {
          bom_code: `${marker}-ODOO-V2`,
          product_name: 'Odoo Mainboard',
          lines: [
            { line_id: 1, manufacturer_pn: materialPN, description: '100nF 0603', package: '0603', product_qty: 8, refdes: 'C1-C8' },
          ],
        },
      })
      if (odooConverted.bomFileId) created.bomFiles.push(odooConverted.bomFileId)
      expect(odooConverted.odooBom.summary.matched_lines).toBe(1)
      // 落库模式下结果是从数据库行重建的：Odoo 插件靠 external_line_id 把结果对回 mrp.bom.line，这个字段不能丢
      expect(odooConverted.odooBom.bom_line_ids[0]?.external_line_id).toBe('1')
      expect(odooConverted.odooBom.bom_line_ids[0]?.product_default_code).toBe(materialCode)
      expect(odooConverted.pushResult?.externalBomId).toBe('9001')
      expect(odooConverted.pushResult?.action).toBe('created')
      expect(templates.size).toBe(1)
      expect(products.size).toBe(1)
      expect(boms.size).toBe(1)
      expect(rpcCalls.some((c) => c.model === 'product.template' && c.op === 'create')).toBe(true)
      expect(rpcCalls.some((c) => c.model === 'product.product' && c.op === 'create')).toBe(true)
      expect(rpcCalls.some((c) => c.model === 'mrp.bom' && c.op === 'create')).toBe(true)

      // 2. 同一份 BOM 重推到同一 Odoo 连接：走 mrp.bom.write 原地更新，不新建重复 BOM 或重复物料
      const repushed = await pushBomToOdoo(payload, {
        connectionId: String(conn.id),
        bomFileId: odooConverted.bomFileId!,
        actor: adminActor as never,
        fetchImpl: fakeOdooFetch,
      })
      expect(repushed.action).toBe('updated')
      expect(repushed.externalBomId).toBe('9001')
      expect(templates.size).toBe(1)
      expect(products.size).toBe(1)
      expect(boms.size).toBe(1)
      expect(rpcCalls.some((c) => c.model === 'mrp.bom' && c.op === 'write')).toBe(true)

      // 3. 模拟 Odoo 侧人工删除了那条 mrp.bom：再次推送自动回退新建 #9002，而不是 write 报错
      boms.delete(9001)
      const recreated = await pushBomToOdoo(payload, {
        connectionId: String(conn.id),
        bomFileId: odooConverted.bomFileId!,
        actor: adminActor as never,
        fetchImpl: fakeOdooFetch,
      })
      expect(recreated.action).toBe('created')
      expect(recreated.externalBomId).toBe('9002')
      expect(boms.size).toBe(1)

      // ECO 换版差异（对比第一份 BOM 与 Odoo V2 BOM）
      const ecoDiff = await buildOdooEcoDiffForBoms(payload, {
        baseBomId: created.bomFiles[0]!,
        targetBomId: odooConverted.bomFileId!,
        actor: adminActor as never,
      })
      expect(ecoDiff.ecoChangeLines.length).toBeGreaterThanOrEqual(1)

      // 用例结束前停用这条 Live 连接：它的 fetch 替身无法跨用例注入到 HTTP 路由，
      // 留着启用会让后续的 sync-all 对真实域名 odoo.example.com 发起请求（测试必须零外网调用）
      await payload.update({
        collection: 'integration-connections',
        id: String(conn.id),
        data: { isActive: false },
        overrideAccess: true,
      })
    } finally {
      if (prevEnv === undefined) delete process.env.TEST_ODOO_KEY
      else process.env.TEST_ODOO_KEY = prevEnv
    }
  })

  it('Jira 建单 + 入站 Webhook HMAC 验签回流 & Confluence 知识库增量发布', async () => {
    const bomId = created.bomFiles[0]!
    const jiraConn = await payload.create({
      collection: 'integration-connections',
      data: {
        name: `${marker}-Jira-Mock`,
        type: 'jira',
        mode: 'mock',
        baseUrl: 'mock://jira.example.com',
        config: { projectKey: 'HW', issueType: 'Task' },
        isActive: true,
      },
      overrideAccess: true,
    })
    const confConn = await payload.create({
      collection: 'integration-connections',
      data: {
        name: `${marker}-Confluence-Mock`,
        type: 'confluence',
        mode: 'mock',
        baseUrl: 'mock://confluence.example.com',
        config: { spaceId: 'ENG' },
        isActive: true,
      },
      overrideAccess: true,
    })
    created.connections.push(String(jiraConn.id), String(confConn.id))

    // 1. Jira 建单
    const jiraRes = await createJiraIssueForBom(payload, {
      connectionId: String(jiraConn.id),
      bomFileId: bomId,
      actor: adminActor as never,
    })
    expect(jiraRes.action).toBe('created')
    expect(jiraRes.issueKey).toMatch(/^HW-\d+$/)
    expect(jiraRes.jiraPayload.fields.labels).toContain('autobom')

    // 1b. 同一份 BOM 再建一次：已有未关闭工单时原地更新（同一工单号、action=updated），不重复建单
    const jiraAgain = await createJiraIssueForBom(payload, {
      connectionId: String(jiraConn.id),
      bomFileId: bomId,
      actor: adminActor as never,
    })
    expect(jiraAgain.action).toBe('updated')
    expect(jiraAgain.issueKey).toBe(jiraRes.issueKey)

    // 2. Jira 入站 Webhook（带 HMAC 验签 + 错误签名 401 拦截）
    const prevWebhookSecret = process.env.JIRA_WEBHOOK_SECRET
    process.env.JIRA_WEBHOOK_SECRET = 'jira-wh-secret-test'
    try {
      const hookPayload = JSON.stringify({
        webhookEvent: 'jira:issue_updated',
        issue: { key: jiraRes.issueKey, fields: { status: { name: 'Done' } } },
      })
      await expect(
        handleJiraInboundWebhook(payload, { rawBody: hookPayload, signatureHeader: 'sha256=invalid' }),
      ).rejects.toMatchObject({ status: 401 })

      const validSig = `sha256=${createHmac('sha256', 'jira-wh-secret-test').update(hookPayload, 'utf8').digest('hex')}`
      const whRes = await handleJiraInboundWebhook(payload, { rawBody: hookPayload, signatureHeader: validSig })
      expect(whRes).toMatchObject({ issueKey: jiraRes.issueKey, remoteStatus: 'Done', updatedLinks: 1 })
    } finally {
      if (prevWebhookSecret === undefined) delete process.env.JIRA_WEBHOOK_SECRET
      else process.env.JIRA_WEBHOOK_SECRET = prevWebhookSecret
    }

    // 2b. 远端工单已关闭（上面的 Webhook 把状态回流成 Done）：再建时应新建跟进单，而不是更新已关闭的工单
    const jiraFollowUp = await createJiraIssueForBom(payload, {
      connectionId: String(jiraConn.id),
      bomFileId: bomId,
      actor: adminActor as never,
    })
    expect(jiraFollowUp.action).toBe('created')
    expect(jiraFollowUp.issueKey).not.toBe(jiraRes.issueKey)

    // 3. Confluence 知识库发布与二次发布增量更新（version 1 → 2）
    const conf1 = await publishBomReportToConfluence(payload, {
      connectionId: String(confConn.id),
      bomFileId: bomId,
      actor: adminActor as never,
    })
    expect(conf1.pageVersion).toBe(1)
    expect(conf1.action).toBe('created')
    expect(conf1.storageHtml).toContain(materialCode)

    const conf2 = await publishBomReportToConfluence(payload, {
      connectionId: String(confConn.id),
      bomFileId: bomId,
      actor: adminActor as never,
    })
    expect(conf2.pageId).toBe(conf1.pageId)
    expect(conf2.pageVersion).toBe(2)
    expect(conf2.action).toBe('updated')

    // 验证 mock 推送 Odoo 同样幂等可追溯
    const odooMock = await payload.create({
      collection: 'integration-connections',
      data: { name: `${marker}-Odoo-Mock`, type: 'odoo', mode: 'mock', baseUrl: 'mock://odoo.local', isActive: true },
      overrideAccess: true,
    })
    created.connections.push(String(odooMock.id))
    const mockPush = await pushBomToOdoo(payload, {
      connectionId: String(odooMock.id),
      bomFileId: bomId,
      actor: adminActor as never,
    })
    expect(mockPush.externalBomId).toContain('mock-odoo-bom-')

    // 4. v0.31.0 一键全链路外部联动：该客户此刻已有 Jira + Confluence + Odoo(mock) 三个连接，
    //    通过 HTTP 路由 sync-all 一次串起，逐项返回结果；并订阅出站 Webhook 验证事件真正发出。
    //    另加一条必失败的连接（live 模式但凭据环境变量未设置，在任何网络请求之前就会 422），
    //    验证「单个连接失败不中断其余连接」且全程零外网调用
    const hookName = `${marker}-sync-hook`
    const hook = await payload.create({
      collection: 'webhooks',
      data: {
        name: hookName,
        url: 'mock://local/sync-all',
        signingSecret: 'wh-secret-sync-all',
        events: ['integration.sync.completed', 'integration.sync.failed'],
        customer: customerId,
        isActive: true,
        maxRetries: 2,
        timeoutMs: 5000,
      },
      overrideAccess: true,
    })
    created.webhooks.push(String(hook.id))
    const brokenOdoo = await payload.create({
      collection: 'integration-connections',
      data: {
        name: `${marker}-Odoo-Broken`,
        type: 'odoo',
        mode: 'live',
        baseUrl: 'https://odoo.invalid',
        secretEnvKey: `${marker.toUpperCase()}_NEVER_SET_KEY`,
        config: { db: 'prod_erp', username: 'bom_bot' },
        customer: customerId,
        isActive: true,
      },
      overrideAccess: true,
    })
    created.connections.push(String(brokenOdoo.id))

    const syncAllRes = await postV1SyncAll(
      new Request('http://localhost/api/v1/integrations/sync-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKeyPlain}` },
        body: JSON.stringify({ bomFileId: bomId }),
      }),
    )
    expect(syncAllRes.status).toBe(200)
    const syncAllJson = (await syncAllRes.json()) as {
      data: {
        total: number
        succeeded: number
        failed: number
        results: Array<{ connectionId: string; provider: string; ok: boolean; error?: string }>
      }
    }
    expect(syncAllJson.data.total).toBe(4)
    // 三个 mock 连接成功，那个凭据缺失的 live 连接失败，且没有中断其余连接
    expect(syncAllJson.data.succeeded).toBe(3)
    expect(syncAllJson.data.failed).toBe(1)
    expect(syncAllJson.data.results.filter((r) => r.ok).map((r) => r.provider).sort()).toEqual(['confluence', 'jira', 'odoo'])
    const broken = syncAllJson.data.results.find((r) => r.connectionId === String(brokenOdoo.id))
    expect(broken?.ok).toBe(false)
    expect(broken?.error).toContain('未设置')

    // 出站 Webhook：事件与台账 / 汇总审计同事务登记，提交后刷出事件外箱（测试环境里同步投递），短轮询等待投递记录落定。
    // 预期 3 条 completed（jira / confluence / odoo 各自的成功事件）+ 1 条 failed（sync-all 汇总：有连接失败）
    const countDeliveries = async (event: string) =>
      Number(
        (
          await getDbPool().query<{ count: string }>(
            `SELECT count(*)::text AS count FROM webhook_deliveries wd
             JOIN webhooks w ON w.id = wd.webhook_id
            WHERE w.name = $1 AND wd.event = $2 AND wd.status = 'delivered'`,
            [hookName, event],
          )
        ).rows[0]?.count || 0,
      )
    let completedCount = 0
    let failedCount = 0
    for (let i = 0; i < 40; i += 1) {
      completedCount = await countDeliveries('integration.sync.completed')
      failedCount = await countDeliveries('integration.sync.failed')
      if (completedCount >= 3 && failedCount >= 1) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    expect(completedCount).toBeGreaterThanOrEqual(3)
    expect(failedCount).toBeGreaterThanOrEqual(1)
  })
})
