import { randomBytes } from 'node:crypto'

import { expect, test } from '@playwright/test'
import { getPayload } from 'payload'

import { getDbPool } from '../../src/lib/db/pool'
import { createApiKey } from '../../src/modules/platform'
import config from '../../src/payload.config.js'
import { roleId } from '../helpers/roles'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'
// 真实 Odoo 由流水线里的服务容器提供（见 ci.yml 的 odoo 作业）；本机没有配 ODOO_INTEROP_URL 时整份用例跳过
const odooUrl = (process.env.ODOO_INTEROP_URL || '').replace(/\/+$/, '')
const odooDb = process.env.ODOO_INTEROP_DB || 'odoo'
const odooUser = process.env.ODOO_INTEROP_USER || 'admin'
const odooPassword = process.env.ODOO_INTEROP_PASSWORD || 'admin'
// 插件跑在 Odoo 容器里，它回调 AutoBOM 要用容器能访问到的地址：流水线里 Odoo 以宿主机网络启动，是 http://127.0.0.1:3000；
// 换成桥接网络的容器时要给 host.docker.internal 这类宿主机地址
const callbackUrl = (process.env.ODOO_INTEROP_CALLBACK_URL || serverURL).replace(/\/+$/, '')
// 服务端 live 连接读口令用的环境变量名：口令只在应用进程的环境变量里，不落库
const SECRET_ENV_KEY = 'ODOO_INTEROP_PASSWORD'

// 真实 Odoo 互操作（v0.33.0 / v0.35.0）：对照官方源码核对、离线用例与替身都替代不了「真的装一次、真的推一次」。
// ① 服务端 live 推送：AutoBOM 建 live 连接 → 把已转化的 BOM 推到真实 Odoo（JSON-RPC 2.0）→ 首次 created、
//    重推 updated，Odoo 里始终只有一条 mrp.bom、行被整批替换而不是累加，未匹配的行不写入
// ② 插件：在真实 Odoo 里触发「Convert with AutoBOM」（JSON-RPC 调 action_autobom_convert）→ 插件回调 AutoBOM
//    → 行物料换成标准物料、来源物料被记下、Chatter 留痕；重复点击命中同一次转化，改了数量才触发新的转化
// ③ 插件的大清单（v0.35.0）：超过 500 行时插件自动改走异步接口，结果写回清单（请求里等到了就直接写回，
//    没等到就记下任务号，由按钮或定时任务写回）；重复点击命中同一次转化
// ④ 插件的定时任务（v0.35.0）：清单上记着已受理的任务号时，每 2 分钟的定时任务把跑完的结果写回
// AutoBOM 侧自建账号、客户、物料、连接与 BOM，afterAll 按 ID 清理；Odoo 是流水线里的一次性实例，不清理。
test.describe('真实 Odoo 互操作：服务端 live 推送与插件回调', () => {
  test.describe.configure({ mode: 'serial' })
  test.skip(!odooUrl, '没有配置 ODOO_INTEROP_URL（本机没有真实 Odoo）')

  const marker = randomBytes(4).toString('hex')
  const created = {
    userIds: [] as string[],
    customerIds: [] as string[],
    materialIds: [] as string[],
    apiKeyIds: [] as string[],
    connectionIds: [] as string[],
    bomFileIds: [] as string[],
    jobIds: [] as string[],
    storedFileIds: [] as string[],
  }
  let apiKeyPlain = ''
  let customerId = ''
  let customerCode = ''
  let materialCode = ''
  let materialPn = ''

  // Odoo JSON-RPC 2.0（/jsonrpc 端点，params 里带 service / method / args），与服务端连接器用的同一个入口
  let uid = 0
  const rpc = async (
    service: 'common' | 'object',
    method: string,
    args: unknown[],
  ): Promise<unknown> => {
    const res = await fetch(`${odooUrl}/jsonrpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        method: 'call',
        id: Date.now(),
        params: { service, method, args },
      }),
    })
    // 正文只能读一次：先判断状态码，出错时才把正文读出来放进报错
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 300)
      throw new Error(`Odoo /jsonrpc 返回 HTTP ${res.status}：${detail}`)
    }
    const body = (await res.json().catch(() => ({}))) as {
      result?: unknown
      error?: { message?: string; data?: { message?: string; name?: string } }
    }
    if (body.error) {
      throw new Error(
        `Odoo ${service}.${method} 失败：${body.error.data?.message || body.error.message || '未知错误'}`,
      )
    }
    return body.result
  }
  // execute_kw 签名：[db, uid, password, model, method, positionalArgs, kwargs?]
  const call = (model: string, op: string, args: unknown[], kwargs?: Record<string, unknown>) =>
    rpc(
      'object',
      'execute_kw',
      kwargs
        ? [odooDb, uid, odooPassword, model, op, args, kwargs]
        : [odooDb, uid, odooPassword, model, op, args],
    ) as Promise<unknown>

  const apiHeaders = () => ({ Authorization: `Bearer ${apiKeyPlain}` })

  test.beforeAll(async () => {
    // 1. 真实 Odoo 可登录，且插件已安装
    uid = Number(await rpc('common', 'authenticate', [odooDb, odooUser, odooPassword, {}]))
    expect(uid, `Odoo ${odooDb} 库里用 ${odooUser} 登录失败`).toBeGreaterThan(0)
    const installed = (await call('ir.module.module', 'search_read', [
      [
        ['name', '=', 'autobom_plm_connector'],
        ['state', '=', 'installed'],
      ],
      ['name', 'state'],
    ])) as Array<{ name: string; state: string }>
    expect(installed.map((m) => m.name)).toEqual(['autobom_plm_connector'])

    // 2. AutoBOM 侧的自建数据
    const payload = await getPayload({ config })
    const adminRole = await roleId(payload, 'admin')

    customerCode = `ODOO-IT-${marker}`.toUpperCase()
    const customer = await payload.create({
      collection: 'customers',
      data: { name: `Odoo 互操作 ${marker}`, code: customerCode, status: 'active' },
      overrideAccess: true,
    })
    customerId = String(customer.id)
    created.customerIds.push(customerId)

    // 标准物料：料号与制造商料号不同，便于在 Odoo 里分辨「AutoBOM 的物料编码」与「解析出的厂商料号」
    materialCode = `STD-${marker}-CAP`
    materialPn = `MPN-${marker}-GRM188R71C104`
    const material = await payload.create({
      collection: 'materials',
      data: {
        materialCode,
        normalizedName: '贴片电容 100nF 16V 0603',
        category: '电容',
        manufacturerPN: materialPn,
        defaultPackage: '0603',
        lifecycleStatus: 'active',
        isActive: true,
      },
      overrideAccess: true,
    })
    created.materialIds.push(String(material.id))

    const user = await payload.create({
      collection: 'users',
      data: {
        email: `e2e-odoo-${marker}@autobom.test`,
        username: `e2e_odoo_${marker}`,
        password: PASSWORD,
        role: adminRole,
        status: 'active',
        _verified: true,
      },
      overrideAccess: true,
    })
    created.userIds.push(String(user.id))
    const adminActor = await payload.findByID({
      collection: 'users',
      id: String(user.id),
      depth: 1,
      overrideAccess: true,
    })
    const key = await createApiKey(payload, {
      name: `e2e-odoo-key-${marker}`,
      scopes: ['boms:read', 'boms:write', 'materials:read', 'deliveries:write'],
      ownerId: String(user.id),
      allowedCustomers: [customerId],
      rateLimitPerMinute: 300,
      actor: adminActor as never,
    })
    created.apiKeyIds.push(key.id)
    apiKeyPlain = key.plainTextKey
  })

  test.afterAll(async () => {
    const pool = getDbPool()
    // 用例中途失败时，插件那一路落库的 BOM 可能还没记进 created.bomFileIds：
    // 客户是本用例自建的，按客户 ID 把它的 BOM 查出来（先查 ID，再按 ID 删），兜住残留
    if (created.customerIds.length > 0) {
      const bomRows = await pool.query<{ id: string }>(
        'SELECT id FROM bom_files WHERE customer_id = ANY($1::uuid[])',
        [created.customerIds],
      )
      for (const row of bomRows.rows) {
        if (!created.bomFileIds.includes(row.id)) created.bomFileIds.push(row.id)
      }
      // 插件走异步接口时落库的转化任务（暂存行、外箱里的任务、来源文件与自动导出的文件）：
      // 插件用的是本用例自建账号的 API Key，按触发人查出任务 ID，再按 ID 清理
      const jobRows = await pool.query<{ id: string; source_file_id: string | null; conversion_file: string | null }>(
        `SELECT j.id, j.source_file_id, j.final_stats->>'conversionFile' AS conversion_file
           FROM import_jobs j
          WHERE j.triggered_by_id = ANY($1::uuid[])`,
        [created.userIds],
      )
      for (const row of jobRows.rows) {
        if (!created.jobIds.includes(row.id)) created.jobIds.push(row.id)
        for (const fileId of [row.source_file_id, row.conversion_file]) {
          if (fileId && !created.storedFileIds.includes(fileId)) created.storedFileIds.push(fileId)
        }
      }
    }
    if (created.bomFileIds.length > 0) {
      await pool.query('DELETE FROM notifications WHERE target_id::text = ANY($1::text[])', [
        created.bomFileIds,
      ])
      await pool.query('DELETE FROM external_links WHERE local_id = ANY($1::text[])', [
        created.bomFileIds,
      ])
      await pool.query(
        'DELETE FROM matching_candidates WHERE bom_row_id IN (SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[]))',
        [created.bomFileIds],
      )
      await pool.query('DELETE FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [
        created.bomFileIds,
      ])
      await pool.query('DELETE FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [
        created.bomFileIds,
      ])
      const sfRows = await pool.query<{ file_id: string }>(
        'SELECT file_id FROM bom_files WHERE id = ANY($1::uuid[])',
        [created.bomFileIds],
      )
      for (const fileId of sfRows.rows.map((r) => r.file_id).filter(Boolean)) {
        if (!created.storedFileIds.includes(fileId)) created.storedFileIds.push(fileId)
      }
      // bom_files.file_id 非空且没有级联：先删引用它的 BOM，再删文件记录
      await pool.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [created.bomFileIds])
    }
    if (created.jobIds.length > 0) {
      await pool.query('DELETE FROM notifications WHERE target_id::text = ANY($1::text[])', [
        created.jobIds,
      ])
      await pool.query('DELETE FROM staging_bom_rows WHERE import_job_id = ANY($1::uuid[])', [created.jobIds])
      await pool.query(`DELETE FROM job_outbox WHERE payload_data->>'importJobId' = ANY($1::text[])`, [created.jobIds])
      await pool.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [created.jobIds])
      await pool.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [created.jobIds])
    }
    // 任务的来源文件、自动导出的结果文件与 BOM 的文件记录：引用它们的任务与 BOM 都已删除
    if (created.storedFileIds.length > 0) {
      await pool.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [[...new Set(created.storedFileIds)]])
    }
    if (created.connectionIds.length > 0) {
      await pool.query('DELETE FROM external_links WHERE connection_id = ANY($1::uuid[])', [
        created.connectionIds,
      ])
      await pool.query('DELETE FROM integration_connections WHERE id = ANY($1::uuid[])', [
        created.connectionIds,
      ])
    }
    if (created.apiKeyIds.length > 0) {
      await pool.query('DELETE FROM api_usage_daily WHERE key_id = ANY($1::uuid[])', [created.apiKeyIds])
      await pool.query('DELETE FROM api_keys WHERE id = ANY($1::uuid[])', [created.apiKeyIds])
    }
    if (created.materialIds.length > 0) {
      await pool.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [created.materialIds])
    }
    if (created.userIds.length > 0) {
      await pool.query(
        'DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])',
        [created.userIds, [...created.userIds, ...created.bomFileIds]],
      )
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [created.userIds])
    }
    if (created.customerIds.length > 0) {
      await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [created.customerIds])
    }
  })

  test('服务端 live 推送：首次 created、重推 updated，Odoo 里只有一条 mrp.bom 且未匹配行不写入', async ({
    request,
  }) => {
    // 落库转化一份 BOM：一行能匹配标准物料、一行匹配不上
    const versionLabel = `odoo-interop-push-${marker}`
    const convertRes = await request.post(`${serverURL}/api/v1/convert`, {
      headers: { ...apiHeaders(), 'Idempotency-Key': `odoo-interop-${marker}` },
      data: {
        customerId,
        versionLabel,
        persist: true,
        rows: [
          {
            refdes: 'C1,C2',
            manufacturerPN: materialPn,
            description: '贴片电容 100nF',
            packageRaw: '0603',
            qty: 2,
          },
          {
            refdes: 'U9',
            manufacturerPN: `ODOO-IT-${marker}-UNKNOWN`,
            description: '定制电源 IC',
            packageRaw: 'QFN',
            qty: 1,
          },
        ],
      },
    })
    expect(convertRes.status(), await convertRes.text()).toBe(201)
    const converted = (await convertRes.json()) as {
      data: { bomFileId: string; rows: Array<{ matched: boolean }> }
    }
    expect(converted.data.rows[0]?.matched).toBe(true)
    expect(converted.data.rows[1]?.matched).toBe(false)
    const bomFileId = converted.data.bomFileId
    created.bomFileIds.push(bomFileId)

    // 指向真实 Odoo 的 live 连接：口令只给环境变量名，由应用进程从自己的环境变量里读
    const payload = await getPayload({ config })
    const conn = await payload.create({
      collection: 'integration-connections',
      data: {
        name: `Odoo 真实实例 ${marker}`,
        type: 'odoo',
        mode: 'live',
        baseUrl: odooUrl,
        secretEnvKey: SECRET_ENV_KEY,
        config: { db: odooDb, username: odooUser },
        customer: customerId,
        isActive: true,
      },
      overrideAccess: true,
    })
    created.connectionIds.push(String(conn.id))

    const pushOnce = async () => {
      const res = await request.post(`${serverURL}/api/v1/integrations/odoo/push`, {
        headers: apiHeaders(),
        data: { connectionId: String(conn.id), bomFileId },
      })
      const body = (await res.json().catch(() => ({}))) as {
        success?: boolean
        message?: string
        data?: { action?: string; externalBomId?: string; syncedProducts?: number }
      }
      expect(res.status(), JSON.stringify(body)).toBe(200)
      return body.data!
    }

    // 首次推送：建成品模板、子件与 mrp.bom
    const first = await pushOnce()
    expect(first.action).toBe('created')
    expect(first.externalBomId).toMatch(/^\d+$/)
    expect(first.syncedProducts).toBe(1)
    const odooBomId = Number(first.externalBomId)

    const countBoms = async () =>
      Number(await call('mrp.bom', 'search_count', [[['code', '=', versionLabel]]]))
    expect(await countBoms()).toBe(1)

    const [bom] = (await call('mrp.bom', 'read', [
      [odooBomId],
      ['product_tmpl_id', 'type', 'product_qty', 'bom_line_ids'],
    ])) as Array<{
      product_tmpl_id: [number, string]
      type: string
      bom_line_ids: number[]
    }>
    expect(bom.type).toBe('normal')
    // 未匹配的那一行没有物料，不写入 Odoo
    expect(bom.bom_line_ids).toHaveLength(1)
    const [tmpl] = (await call('product.template', 'read', [
      [bom.product_tmpl_id[0]],
      ['default_code', 'type'],
    ])) as Array<{
      default_code: string
      type: string
    }>
    // 成品按 `${客户编码}-${版本标签}` 建成 product.template，类型是 Odoo 17 / 18 里合法的 consu
    expect(tmpl.default_code).toBe(`${customerCode}-${versionLabel}`)
    expect(tmpl.type).toBe('consu')

    const [line] = (await call('mrp.bom.line', 'read', [
      bom.bom_line_ids,
      ['product_id', 'product_qty'],
    ])) as Array<{
      product_id: [number, string]
      product_qty: number
    }>
    expect(line.product_qty).toBe(2)
    const [component] = (await call('product.product', 'read', [
      [line.product_id[0]],
      ['default_code'],
    ])) as Array<{ default_code: string }>
    expect(component.default_code).toBe(materialCode)

    // 重推：按台账里记下的 mrp.bom id 原地更新，行被整批替换而不是累加
    const second = await pushOnce()
    expect(second.action).toBe('updated')
    expect(second.externalBomId).toBe(first.externalBomId)
    expect(await countBoms()).toBe(1)
    const linesAfter = (await call('mrp.bom.line', 'search_count', [
      [['bom_id', '=', odooBomId]],
    ])) as number
    expect(linesAfter).toBe(1)

    // 追溯台账记的就是这条 mrp.bom
    const links = await payload.find({
      collection: 'external-links',
      where: {
        and: [{ connection: { equals: String(conn.id) } }, { localId: { equals: bomFileId } }],
      },
      depth: 0,
      overrideAccess: true,
    })
    expect(links.docs.map((l) => l.externalKey)).toEqual([first.externalBomId])
  })

  test('插件：真实 Odoo 里点「Convert with AutoBOM」回调 AutoBOM，回写结果且重复点击命中同一次转化', async () => {
    const payload = await getPayload({ config })
    const parentTmpl = Number(
      await call('product.template', 'create', [
        { name: `Interop 主板 ${marker}`, default_code: `OP-${marker}`, type: 'consu' },
      ]),
    )
    const compTmpl = Number(
      await call('product.template', 'create', [
        {
          name: `Interop 电容（工程原始物料） ${marker}`,
          default_code: `RAW-${marker}`,
          type: 'consu',
        },
      ]),
    )
    const compProductId = (
      (await call('product.product', 'search', [[['product_tmpl_id', '=', compTmpl]]], {
        limit: 1,
      })) as number[]
    )[0]!
    const bomId = Number(
      await call('mrp.bom', 'create', [
        {
          product_tmpl_id: parentTmpl,
          code: `AUTOBOM-INTEROP-${marker}`,
          type: 'normal',
          product_qty: 1,
          bom_line_ids: [
            [
              0,
              0,
              {
                product_id: compProductId,
                product_qty: 4,
                x_refdes: 'C1-C4',
                x_manufacturer_pn: materialPn,
              },
            ],
          ],
        },
      ]),
    )

    // 插件的连接配置（设置 → 制造 → AutoBOM PLM Integration 对应的三个参数）
    await call('ir.config_parameter', 'set_param', ['autobom.base_url', callbackUrl])
    await call('ir.config_parameter', 'set_param', ['autobom.api_key', apiKeyPlain])
    await call('ir.config_parameter', 'set_param', ['autobom.customer_code', customerCode])

    // 点击按钮：插件从容器里回调 AutoBOM（ODOO_INTEROP_CALLBACK_URL），失败时以 RPC 错误抛出（UserError）
    expect(await call('mrp.bom', 'action_autobom_convert', [[bomId]])).toBe(true)

    const readBom = async () => {
      const [row] = (await call('mrp.bom', 'read', [
        [bomId],
        ['x_autobom_id', 'x_autobom_match_rate', 'bom_line_ids'],
      ])) as {
        x_autobom_id: string | false
        x_autobom_match_rate: number
        bom_line_ids: number[]
      }[]
      const [line] = (await call('mrp.bom.line', 'read', [
        row.bom_line_ids,
        [
          'product_id',
          'x_autobom_source_product_id',
          'x_manufacturer_pn',
          'x_autobom_resolved_pn',
          'x_autobom_confidence',
          'x_autobom_score',
        ],
      ])) as {
        product_id: [number, string]
        x_autobom_source_product_id: [number, string] | false
        x_manufacturer_pn: string | false
        x_autobom_resolved_pn: string | false
        x_autobom_confidence: string | false
        x_autobom_score: number
      }[]
      return { ...row, line }
    }

    const afterFirst = await readBom()
    expect(afterFirst.x_autobom_id).toMatch(/^[0-9a-f-]{36}$/)
    expect(afterFirst.x_autobom_match_rate).toBe(100)
    // 行物料换成 AutoBOM 自动创建的标准物料（料号 = AutoBOM 物料编码），来源物料被记下来
    expect(afterFirst.line.product_id[1]).toContain(materialCode)
    expect(
      Array.isArray(afterFirst.line.x_autobom_source_product_id)
        ? afterFirst.line.x_autobom_source_product_id[0]
        : null,
    ).toBe(compProductId)
    // 工程师填的料号是转化输入，插件不改它；解析出的料号在自己的结果列
    expect(afterFirst.line.x_manufacturer_pn).toBe(materialPn)
    expect(afterFirst.line.x_autobom_resolved_pn).toBe(materialPn)
    expect(['high', 'medium', 'low']).toContain(afterFirst.line.x_autobom_confidence)
    expect(afterFirst.line.x_autobom_score).toBeGreaterThan(0)
    const [standard] = (await call('product.product', 'read', [
      [afterFirst.line.product_id[0]],
      ['default_code', 'type', 'x_manufacturer_pn'],
    ])) as Array<{
      default_code: string
      type: string
      x_manufacturer_pn: string | false
    }>
    expect(standard.default_code).toBe(materialCode)
    expect(standard.type).toBe('consu')

    // AutoBOM 侧确实落了这份 BOM，Chatter 里留了转化摘要
    const bomFile = await payload.findByID({
      collection: 'bom-files',
      id: String(afterFirst.x_autobom_id),
      depth: 0,
      overrideAccess: true,
    })
    expect(String(bomFile.id)).toBe(afterFirst.x_autobom_id)
    created.bomFileIds.push(String(bomFile.id))
    const chatter = Number(
      await call('mail.message', 'search_count', [
        [
          ['model', '=', 'mrp.bom'],
          ['res_id', '=', bomId],
          ['body', 'ilike', 'AutoBOM conversion finished'],
        ],
      ]),
    )
    expect(chatter).toBeGreaterThanOrEqual(1)

    // 重复点击：物料已经换成标准物料，但请求按来源物料组、内容哈希不变 → 命中同一次转化
    expect(await call('mrp.bom', 'action_autobom_convert', [[bomId]])).toBe(true)
    const afterSecond = await readBom()
    expect(afterSecond.x_autobom_id).toBe(afterFirst.x_autobom_id)

    // 工程师改了数量再点：行内容变了 → 新的一次转化
    await call('mrp.bom.line', 'write', [afterFirst.bom_line_ids, { product_qty: 7 }])
    expect(await call('mrp.bom', 'action_autobom_convert', [[bomId]])).toBe(true)
    const afterEdit = await readBom()
    expect(afterEdit.x_autobom_id).not.toBe(afterFirst.x_autobom_id)
    created.bomFileIds.push(String(afterEdit.x_autobom_id))
  })

  // ③④ 共用：清单头上的 AutoBOM 字段与全部行
  type BomState = {
    x_autobom_id: string | false
    x_autobom_match_rate: number
    x_autobom_job_id: string | false
    lines: Array<{
      id: number
      product_id: [number, string]
      x_manufacturer_pn: string | false
      x_autobom_source_product_id: [number, string] | false
      x_autobom_confidence: string | false
    }>
  }
  const idOf = (value: [number, string] | false): number | null => (Array.isArray(value) ? value[0]! : null)
  const readBomState = async (bomId: number): Promise<BomState> => {
    const [row] = (await call('mrp.bom', 'read', [
      [bomId],
      ['x_autobom_id', 'x_autobom_match_rate', 'x_autobom_job_id', 'bom_line_ids'],
    ])) as {
      x_autobom_id: string | false
      x_autobom_match_rate: number
      x_autobom_job_id: string | false
      bom_line_ids: number[]
    }[]
    const lines = (await call('mrp.bom.line', 'read', [
      row!.bom_line_ids,
      ['product_id', 'x_manufacturer_pn', 'x_autobom_source_product_id', 'x_autobom_confidence'],
    ])) as BomState['lines']
    return {
      x_autobom_id: row!.x_autobom_id,
      x_autobom_match_rate: row!.x_autobom_match_rate,
      x_autobom_job_id: row!.x_autobom_job_id,
      lines,
    }
  }
  const jobStatus = async (jobId: string): Promise<string> => {
    const res = await fetch(`${serverURL}/api/v1/jobs/${jobId}`, { headers: apiHeaders() })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { status: string } }
    return body.data.status
  }
  // 建一份清单：行先用同一个工程原始物料；withPartNumber 为真的行填了料号，能匹配到标准物料
  const createBom = async (options: {
    code: string
    lineCount: number
    withPartNumber: (index: number) => boolean
  }) => {
    const parentTmpl = Number(
      await call('product.template', 'create', [
        { name: `Interop 主板 ${options.code}`, default_code: `FG-${options.code}`, type: 'consu' },
      ]),
    )
    const compTmpl = Number(
      await call('product.template', 'create', [
        { name: `Interop 原始物料 ${options.code}`, default_code: `RAW-${options.code}`, type: 'consu' },
      ]),
    )
    const compProductId = (
      (await call('product.product', 'search', [[['product_tmpl_id', '=', compTmpl]]], {
        limit: 1,
      })) as number[]
    )[0]!
    const lineVals = Array.from({ length: options.lineCount }, (_, index) => ({
      product_id: compProductId,
      product_qty: 1,
      x_refdes: `C${index + 1}`,
      ...(options.withPartNumber(index) ? { x_manufacturer_pn: materialPn } : {}),
    }))
    const bomId = Number(
      await call('mrp.bom', 'create', [
        {
          product_tmpl_id: parentTmpl,
          code: options.code,
          type: 'normal',
          product_qty: 1,
          bom_line_ids: lineVals.map((vals) => [0, 0, vals]),
        },
      ]),
    )
    return { bomId, compProductId }
  }
  // 写回后的样子：填了料号的行换成标准物料并记下来源物料，其余行不动物料、只写匹配结果
  const expectApplied = (state: BomState, input: { lineCount: number; matched: number; compProductId: number }) => {
    expect(state.x_autobom_job_id).toBe(false)
    expect(state.x_autobom_id).toMatch(/^[0-9a-f-]{36}$/)
    expect(state.lines).toHaveLength(input.lineCount)
    const matched = state.lines.filter((line) => line.x_manufacturer_pn)
    expect(matched).toHaveLength(input.matched)
    for (const line of matched) {
      expect(line.product_id[1]).toContain(materialCode)
      expect(idOf(line.x_autobom_source_product_id)).toBe(input.compProductId)
      expect(['high', 'medium', 'low']).toContain(line.x_autobom_confidence)
    }
    const unmatched = state.lines.filter((line) => !line.x_manufacturer_pn)
    expect(unmatched).toHaveLength(input.lineCount - input.matched)
    for (const line of unmatched) {
      expect(line.product_id[0]).toBe(input.compProductId)
      expect(idOf(line.x_autobom_source_product_id)).toBeNull()
      expect(line.x_autobom_confidence).toBe('unmatched')
    }
    // 匹配率保留一位小数
    expect(state.x_autobom_match_rate).toBeCloseTo(Math.round((input.matched / input.lineCount) * 1000) / 10, 5)
  }

  test('插件：超过 500 行的清单自动改走异步接口，结果写回清单且重复点击命中同一次转化', async () => {
    test.setTimeout(480_000)
    // 501 行：刚好超过同步接口的上限；偶数行能匹配上
    const lineCount = 501
    const matched = Math.ceil(lineCount / 2)
    const { bomId, compProductId } = await createBom({
      code: `AUTOBOM-INTEROP-ASYNC-${marker}`,
      lineCount,
      withPartNumber: (index) => index % 2 === 0,
    })

    // 点按钮：插件把清单交给异步接口。请求里（最多 45 秒）等到结果就当场写回，返回 true；
    // 没等到时记下任务号并返回提示动作，由「Apply AutoBOM Result」按钮或定时任务接着写回
    const action = await call('mrp.bom', 'action_autobom_convert', [[bomId]])
    let state = await readBomState(bomId)
    if (action !== true) {
      expect(action).toMatchObject({ type: 'ir.actions.client', tag: 'display_notification' })
      // 任务号记在清单上（定时任务恰好在这一瞬之间写回过的情况除外）
      if (!state.x_autobom_id) {
        expect(state.x_autobom_job_id).toMatch(/^[0-9a-f-]{36}$/)
        const jobId = String(state.x_autobom_job_id)
        await expect.poll(() => jobStatus(jobId), { timeout: 300_000 }).toBe('completed')
        // 任务完成后点「Apply AutoBOM Result」；定时任务（每 2 分钟）抢先处理过的话，按钮会提示没有待应用的转化
        const applied = await call('mrp.bom', 'action_autobom_apply_result', [[bomId]]).catch(
          (error: unknown) => {
            if (error instanceof Error && /no pending AutoBOM conversion/i.test(error.message)) {
              return 'applied by cron'
            }
            throw error
          },
        )
        expect([true, 'applied by cron']).toContain(applied)
        state = await readBomState(bomId)
      }
    }
    expectApplied(state, { lineCount, matched, compProductId })
    created.bomFileIds.push(String(state.x_autobom_id))

    // 重复点击：请求按来源物料组、内容哈希不变 → 异步接口按幂等键返回既有任务，写回的还是同一份结果
    expect(await call('mrp.bom', 'action_autobom_convert', [[bomId]])).toBe(true)
    const again = await readBomState(bomId)
    expect(again.x_autobom_id).toBe(state.x_autobom_id)
  })

  test('插件：清单上记着已受理的任务号时，定时任务把跑完的结果写回', async () => {
    test.setTimeout(480_000)
    // 12 行、4 行能匹配上
    const lineCount = 12
    const matched = 4
    const code = `AUTOBOM-INTEROP-CRON-${marker}`
    const { bomId, compProductId } = await createBom({
      code,
      lineCount,
      withPartNumber: (index) => index % 3 === 0,
    })

    // 还原「点了按钮、请求里没等到结果」之后的状态：同一个异步接口先受理（入参与插件组出来的请求一致），
    // 任务号记在清单上。按钮与定时任务读的都是这个字段
    const [component] = (await call('product.product', 'read', [
      [compProductId],
      ['default_code', 'display_name'],
    ])) as { default_code: string; display_name: string }[]
    const odooLines = (await call('mrp.bom.line', 'search_read', [
      [['bom_id', '=', bomId]],
      ['product_qty', 'x_refdes', 'x_manufacturer_pn'],
    ])) as { id: number; product_qty: number; x_refdes: string | false; x_manufacturer_pn: string | false }[]
    const acceptedRes = await fetch(`${serverURL}/api/v1/integrations/odoo/convert-bom/async`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...apiHeaders(),
        'Idempotency-Key': `odoo-interop-cron-${marker}`,
      },
      body: JSON.stringify({
        customerCode,
        bom: {
          bom_code: code,
          product_code: component!.default_code,
          product_name: component!.display_name,
          type: 'normal',
          product_qty: 1,
          lines: odooLines.map((line) => ({
            line_id: line.id,
            product_code: component!.default_code,
            manufacturer_pn: line.x_manufacturer_pn || '',
            description: component!.display_name,
            product_qty: line.product_qty,
            refdes: line.x_refdes || '',
          })),
        },
      }),
    })
    expect(acceptedRes.status).toBe(202)
    const accepted = (await acceptedRes.json()) as { data: { jobId: string } }
    created.jobIds.push(accepted.data.jobId)
    await call('mrp.bom', 'write', [[bomId], { x_autobom_job_id: accepted.data.jobId }])
    expect((await readBomState(bomId)).x_autobom_id).toBe(false)

    // 定时任务每 2 分钟跑一次：结果写回后 AutoBOM ID 出现。任务还没跑完的那一轮什么都不做，下一轮再写回
    await expect.poll(async () => (await readBomState(bomId)).x_autobom_id, { timeout: 360_000 }).toMatch(
      /^[0-9a-f-]{36}$/,
    )
    const state = await readBomState(bomId)
    expectApplied(state, { lineCount, matched, compProductId })
    created.bomFileIds.push(String(state.x_autobom_id))
    // 留言里有转化摘要
    const chatter = Number(
      await call('mail.message', 'search_count', [
        [
          ['model', '=', 'mrp.bom'],
          ['res_id', '=', bomId],
          ['body', 'ilike', 'AutoBOM conversion finished'],
        ],
      ]),
    )
    expect(chatter).toBeGreaterThanOrEqual(1)
  })
})
