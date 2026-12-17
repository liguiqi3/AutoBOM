import { createHmac, timingSafeEqual } from 'node:crypto'
import { APIError, type Payload, type PayloadRequest, type Where } from 'payload'
import {
  buildConfluencePageHtml,
  buildJiraIssuePayload,
  buildOdooBomResponse,
  buildOdooComponentProductVals,
  buildOdooEcoDiff,
  buildOdooMrpBomVals,
  buildOdooProductTemplateVals,
  parseOdooBomPayload,
  type OdooBomPayload,
} from '@autobom/core'

import { can, deniedMessage, type Actor } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'
import { runInTransaction } from '@/lib/payload/transaction'
import { PublicError } from '@/lib/utils/errors'
import { compareBomVersions } from '@/modules/bom'
import { flushStagedWebhookEvents, recordAudit, stageWebhookEventInTransaction } from '@/modules/platform'

import { enqueueAsyncConvert, type AsyncConvertAutoSync, type AsyncConvertResult } from './asyncConvert'
import { convertBomHeadless, exportBomStructuredResult, resolveHeadlessCustomer } from './headlessConvert'
import { ODOO_SYNC_MAX_LINES } from './odooPayloadSchema'

// 企业级外部系统连接器（Odoo PLM / Jira / Confluence）：
// - 所有凭据严格只存环境变量名（secretEnvKey），运行时读取 process.env，绝不入库
// - 默认 mode='mock'（离线安全演练）；mode='live' 走真实 HTTP 协议，支持注入 fetchImpl 供确定性单测/集成测
// - 所有同步结果均写入只读追溯台账 external-links 并留审计

export type ConnectorFetch = (
  input: string,
  init?: RequestInit,
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }>

type ConnectionRow = {
  id: string
  name: string
  type: 'odoo' | 'jira' | 'confluence' | 'generic_erp'
  mode: 'mock' | 'live'
  baseUrl: string
  secretEnvKey?: string | null
  config?: Record<string, unknown> | null
  customer?: string | { id?: string } | null
  isActive?: boolean | null
}

const defaultFetch: ConnectorFetch = async (url, init) => {
  const res = await fetch(url, init)
  return { ok: res.ok, status: res.status, json: () => res.json(), text: () => res.text() }
}

// 上游系统（Odoo、Jira、Confluence）的请求失败、连通性检测失败、建单改单失败：原因（HTTP 状态、上游给的说明）要回显给调用方，
// 连接测试与手动同步都是人在看结果。所以这是有意为之的 5xx——带 code，路由才回原文（见 lib/utils/http.ts 的 handleRouteError）；
// 数据库等别的错误照旧不带 code，按意外错误处理
const upstreamError = (message: string) => new PublicError(message, 502, { code: 'upstream_error' })

// 调外部系统时的网络错误（域名解析不了、连不上、超时）同样是上游不可用：包成带 code 的 5xx，把底层的那一句回给调用方。
// 不包的话它会按意外错误处理——管理员在连接测试里只看得到通用文案，看不出是地址写错了还是对方没开
const connectorFetch =
  (fetchImpl?: ConnectorFetch): ConnectorFetch =>
  async (url, init) => {
    try {
      return await (fetchImpl || defaultFetch)(url, init)
    } catch (error) {
      throw upstreamError(`请求外部系统时没有应答（${error instanceof Error ? error.message : String(error)}）`)
    }
  }

const loadConnection = async (payload: Payload, id: string, expectedType?: ConnectionRow['type']): Promise<ConnectionRow> => {
  const doc = (await payload
    .findByID({ collection: 'integration-connections', id, depth: 0, overrideAccess: true })
    .catch(() => null)) as unknown as ConnectionRow | null
  if (!doc) throw new APIError('指定的外部系统连接不存在。', 404)
  if (doc.isActive === false) throw new APIError(`外部连接「${doc.name}」已停用。`, 422)
  if (expectedType && doc.type !== expectedType) {
    throw new APIError(`连接类型不匹配：需要 ${expectedType}，实际为 ${doc.type}。`, 422)
  }
  return doc
}

const readSecretFromEnv = (conn: ConnectionRow): string => {
  const key = String(conn.secretEnvKey || '').trim()
  if (!key) throw new APIError(`连接「${conn.name}」处于生产直连模式，但未配置凭据环境变量名（secretEnvKey）。`, 422)
  const val = String(process.env[key] || '').trim()
  if (!val) throw new APIError(`环境变量 ${key} 未设置，无法连接「${conn.name}」。`, 422)
  return val
}

type ExternalLinkIdentity = {
  connectionId?: string
  provider: 'odoo' | 'jira' | 'confluence' | 'generic_erp'
  externalType: 'odoo_bom' | 'odoo_eco' | 'jira_issue' | 'confluence_page'
  localCollection: string
  localId: string
}

// 追溯记录的查找口径：同一连接、同一外部对象类型、同一站内实体只记一条。
// 不按连接限定的话，同一份 BOM 推到两个 Odoo 实例会互相覆盖，重推时还可能拿着 A 实例的 mrp.bom id 去 write B 实例
const findExternalLink = async (payload: Payload, input: ExternalLinkIdentity, req?: PayloadRequest) => {
  const clauses: Where[] = [
    { provider: { equals: input.provider } },
    { externalType: { equals: input.externalType } },
    { localCollection: { equals: input.localCollection } },
    { localId: { equals: input.localId } },
  ]
  if (input.connectionId) clauses.push({ connection: { equals: input.connectionId } })
  const existing = await payload.find({
    collection: 'external-links',
    where: { and: clauses },
    limit: 1,
    depth: 0,
    overrideAccess: true,
    req,
  })
  return existing.docs[0] ?? null
}

const upsertExternalLink = async (
  payload: Payload,
  input: ExternalLinkIdentity & {
    externalKey: string
    externalUrl?: string
    syncStatus?: 'synced' | 'remote_updated' | 'failed'
    metadata?: Record<string, unknown>
  },
  req?: PayloadRequest,
) => {
  const existing = await findExternalLink(payload, input, req)
  const nowIso = new Date().toISOString()
  if (existing) {
    return payload.update({
      collection: 'external-links',
      id: existing.id,
      data: {
        connection: input.connectionId || undefined,
        externalKey: input.externalKey,
        externalUrl: input.externalUrl || undefined,
        syncStatus: input.syncStatus || 'synced',
        metadata: input.metadata || undefined,
        lastSyncedAt: nowIso,
      },
      overrideAccess: true,
      context: { skipAudit: true },
      req,
    })
  }
  return payload.create({
    collection: 'external-links',
    data: {
      connection: input.connectionId || undefined,
      provider: input.provider,
      externalType: input.externalType,
      externalKey: input.externalKey,
      externalUrl: input.externalUrl || undefined,
      localCollection: input.localCollection,
      localId: input.localId,
      syncStatus: input.syncStatus || 'synced',
      metadata: input.metadata || undefined,
      lastSyncedAt: nowIso,
    },
    overrideAccess: true,
    context: { skipAudit: true },
    req,
  })
}

// 同步成功后的落库（v0.39.0）：追溯台账、审计与完成事件放进同一个事务——台账写了事件就一定在外箱里，
// 事务回滚则一起撤销；提交后立刻刷出事件外箱。出站 Webhook：外部系统同步完成（订阅方据此触发 MES / ERP 侧后续流程）
const commitSyncSuccess = async (
  payload: Payload,
  input: {
    link: Parameters<typeof upsertExternalLink>[1]
    audit: Parameters<typeof recordAudit>[1]
    event: { customerId: string | null; data: Record<string, unknown> }
  },
) => {
  const { link, stagedEvent } = await runInTransaction(payload, async (req) => {
    const link = await upsertExternalLink(payload, input.link, req)
    await recordAudit(payload, input.audit, { req })
    const stagedEvent = await stageWebhookEventInTransaction(payload, req, { event: 'integration.sync.completed', ...input.event })
    return { link, stagedEvent }
  })
  await flushStagedWebhookEvents(payload, stagedEvent)
  return link
}

const odooJsonRpcCall = async (
  baseUrl: string,
  service: 'common' | 'object',
  method: string,
  args: unknown[],
  fetchImpl: ConnectorFetch,
) => {
  const endpoint = `${baseUrl.replace(/\/+$/, '')}/jsonrpc`
  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      method: 'call',
      id: Date.now(),
      params: { service, method, args },
    }),
  })
  if (!res.ok) throw upstreamError(`Odoo JSON-RPC 请求失败（HTTP ${res.status}）。`)
  const body = (await res.json()) as { result?: unknown; error?: { message?: string; data?: { message?: string } } }
  if (body.error) {
    throw upstreamError(`Odoo 返回错误：${body.error.data?.message || body.error.message || '未知错误'}`)
  }
  return body.result
}

// 1. 测试连接连通性（供 /admin/integrations 一键诊断）
export const testIntegrationConnection = async (
  payload: Payload,
  input: { connectionId: string; actor: Actor | null; fetchImpl?: ConnectorFetch },
) => {
  if (!input.actor) throw new APIError('请先登录。', 401)
  if (!can(input.actor, 'roles.manage')) throw new APIError(deniedMessage('roles.manage'), 403)
  const conn = await loadConnection(payload, input.connectionId)
  const fn = connectorFetch(input.fetchImpl)
  let statusText = 'OK'

  if (conn.mode === 'mock' || conn.baseUrl.startsWith('mock://')) {
    statusText = `MOCK OK (${conn.type})`
  } else if (conn.type === 'odoo') {
    const apiKey = readSecretFromEnv(conn)
    const cfg = (conn.config || {}) as { db?: string; username?: string }
    if (!cfg.db || !cfg.username) throw new APIError('Odoo 连接缺少 config.db 或 config.username。', 422)
    const uid = await odooJsonRpcCall(conn.baseUrl, 'common', 'authenticate', [cfg.db, cfg.username, apiKey, {}], fn)
    if (!uid) throw new APIError('Odoo 认证失败，请检查 db/username 与 API Key。', 401)
    statusText = `LIVE OK (uid=${String(uid)})`
  } else if (conn.type === 'jira') {
    const token = readSecretFromEnv(conn)
    const cfg = (conn.config || {}) as { email?: string }
    const auth = cfg.email ? `Basic ${Buffer.from(`${cfg.email}:${token}`).toString('base64')}` : `Bearer ${token}`
    const res = await fn(`${conn.baseUrl.replace(/\/+$/, '')}/rest/api/3/myself`, { headers: { Authorization: auth, Accept: 'application/json' } })
    if (!res.ok) throw upstreamError(`Jira 连通性检测失败（HTTP ${res.status}）。`)
    statusText = 'LIVE OK (Jira v3)'
  } else if (conn.type === 'confluence') {
    const token = readSecretFromEnv(conn)
    const cfg = (conn.config || {}) as { email?: string }
    const auth = cfg.email ? `Basic ${Buffer.from(`${cfg.email}:${token}`).toString('base64')}` : `Bearer ${token}`
    const res = await fn(`${conn.baseUrl.replace(/\/+$/, '')}/wiki/api/v2/spaces?limit=1`, { headers: { Authorization: auth, Accept: 'application/json' } })
    if (!res.ok) throw upstreamError(`Confluence 连通性检测失败（HTTP ${res.status}）。`)
    statusText = 'LIVE OK (Confluence v2)'
  }

  const nowIso = new Date().toISOString()
  await getDbPool()
    .query('UPDATE integration_connections SET last_tested_at = $2, last_status = $3 WHERE id = $1', [conn.id, nowIso, statusText])
    .catch(() => undefined)

  return { ok: true, connectionId: conn.id, type: conn.type, mode: conn.mode, status: statusText, testedAt: nowIso }
}

// 2. Odoo PLM：把 AutoBOM 标准化结果同步至 Odoo mrp.bom（成品按 product.template 对齐，子件按 product.product 对齐）
//    同一连接对同一份 BOM 是幂等的：已有追溯记录、且那条 mrp.bom 还在 Odoo 里，就原地更新行，否则新建；返回 action 说明本次是哪种
export const pushBomToOdoo = async (
  payload: Payload,
  input: { connectionId: string; bomFileId: string; actor: Actor | null; trigger?: 'manual' | 'auto'; fetchImpl?: ConnectorFetch },
) => {
  if (!input.actor) throw new APIError('请先认证。', 401)
  if (!can(input.actor, 'bom.export')) throw new APIError(deniedMessage('bom.export'), 403)
  const trigger = input.trigger || 'manual'
  const conn = await loadConnection(payload, input.connectionId, 'odoo')
  const exported = await exportBomStructuredResult(payload, { bomFileId: input.bomFileId, actor: input.actor })
  const fn = connectorFetch(input.fetchImpl)
  const odooPayload = exported.odooPayload

  let externalBomId = `mock-odoo-bom-${input.bomFileId.slice(0, 8)}`
  let externalUrl = `${conn.baseUrl.replace(/\/+$/, '')}/web#model=mrp.bom&id=${externalBomId}`
  let syncedProducts = odooPayload.products_to_upsert.length
  const previousLink = await findExternalLink(payload, {
    connectionId: conn.id,
    provider: 'odoo',
    externalType: 'odoo_bom',
    localCollection: 'bom-files',
    localId: input.bomFileId,
  })
  // 只有同一连接在 live 模式下记下的数字 id 才能拿去 write；mock 模式记的是占位串
  const previousOdooBomId =
    previousLink && /^\d+$/.test(String(previousLink.externalKey || '')) ? Number(previousLink.externalKey) : null
  let action: 'created' | 'updated' = previousLink ? 'updated' : 'created'

  if (conn.mode === 'live' && !conn.baseUrl.startsWith('mock://')) {
    const apiKey = readSecretFromEnv(conn)
    const cfg = (conn.config || {}) as { db?: string; username?: string }
    if (!cfg.db || !cfg.username) throw new APIError('Odoo 连接缺少 config.db 或 config.username。', 422)
    const uid = await odooJsonRpcCall(conn.baseUrl, 'common', 'authenticate', [cfg.db, cfg.username, apiKey, {}], fn)
    if (!uid) throw new APIError('Odoo 认证失败。', 401)
    // Odoo JSON-RPC execute_kw 签名：[db, uid, password, model, method, positionalArgs, kwargs?]
    const call = (model: string, op: string, args: unknown[], kwargs?: Record<string, unknown>) =>
      odooJsonRpcCall(
        conn.baseUrl,
        'object',
        'execute_kw',
        kwargs ? [cfg.db, uid, apiKey, model, op, args, kwargs] : [cfg.db, uid, apiKey, model, op, args],
        fn,
      )

    // 成品：mrp.bom.product_tmpl_id 在 Odoo 17 / 18 是必填，按 default_code 找 product.template，没有就建
    const productCode = String(odooPayload.product_code || '').trim()
    if (!productCode) throw new APIError('这份 BOM 没有产品编码，无法对应到 Odoo 的成品。', 422)
    const templateIds = (await call('product.template', 'search', [[['default_code', '=', productCode]]], { limit: 1 })) as number[]
    const productTmplId =
      Array.isArray(templateIds) && templateIds[0]
        ? templateIds[0]
        : Number(await call('product.template', 'create', [buildOdooProductTemplateVals(odooPayload)]))

    // 子件：确保所有标准物料在 Odoo product.product 中存在，返回 default_code → product_id 映射
    const productIdByCode = new Map<string, number>()
    for (const p of odooPayload.products_to_upsert) {
      const existingIds = (await call('product.product', 'search', [[['default_code', '=', p.default_code]]], { limit: 1 })) as number[]
      if (Array.isArray(existingIds) && existingIds[0]) {
        productIdByCode.set(p.default_code, existingIds[0])
      } else {
        const createdId = Number(await call('product.product', 'create', [buildOdooComponentProductVals(p)]))
        productIdByCode.set(p.default_code, createdId)
      }
    }
    syncedProducts = productIdByCode.size
    const ids = { productTmplId, componentProductIdByCode: Object.fromEntries(productIdByCode) }

    // 记过的那条 mrp.bom 可能已在 Odoo 里被删：不在了就当新建，否则原地更新行（先清空原有行，保证与 AutoBOM 的结果一致）
    let updateTargetId = previousOdooBomId
    if (updateTargetId !== null) {
      const stillThere = (await call('mrp.bom', 'search', [[['id', '=', updateTargetId]]], { limit: 1 })) as number[]
      if (!Array.isArray(stillThere) || !stillThere[0]) {
        updateTargetId = null
        action = 'created'
      }
    }
    if (updateTargetId !== null) {
      await call('mrp.bom', 'write', [[updateTargetId], buildOdooMrpBomVals(odooPayload, ids, { replaceLines: true })])
      externalBomId = String(updateTargetId)
      action = 'updated'
    } else {
      externalBomId = String(Number(await call('mrp.bom', 'create', [buildOdooMrpBomVals(odooPayload, ids)])))
      action = 'created'
    }
    externalUrl = `${conn.baseUrl.replace(/\/+$/, '')}/web#model=mrp.bom&id=${externalBomId}`
  }

  const link = await commitSyncSuccess(payload, {
    link: {
      connectionId: conn.id,
      provider: 'odoo',
      externalType: 'odoo_bom',
      externalKey: externalBomId,
      externalUrl,
      localCollection: 'bom-files',
      localId: input.bomFileId,
      metadata: {
        code: odooPayload.code,
        productCode: odooPayload.product_code,
        syncedProducts,
        summary: odooPayload.summary,
        action,
        mode: conn.mode,
        trigger,
      },
    },
    audit: {
      actor: input.actor.id ? String(input.actor.id) : undefined,
      module: 'bom',
      action: 'sync_odoo_bom',
      targetType: 'bom-files',
      targetId: input.bomFileId,
      afterData: { connectionId: conn.id, externalBomId, syncedProducts, action, mode: conn.mode, trigger },
    },
    event: {
      customerId: exported.customerId || null,
      data: {
        provider: 'odoo',
        externalType: 'odoo_bom',
        connectionId: conn.id,
        connectionName: conn.name,
        bomFileId: input.bomFileId,
        externalBomId,
        externalUrl,
        syncedProducts,
        action,
        mode: conn.mode,
        trigger,
      },
    },
  })

  return {
    externalLinkId: String(link.id),
    externalBomId,
    externalUrl,
    syncedProducts,
    action,
    odooPayload,
  }
}


// 3. Odoo PLM 一步式 Headless 转化（接收 Odoo mrp.bom JSON → 用 7.3 万标准库匹配 → 返回 Odoo mrp.bom JSON + 可选回写 Odoo）
export const convertOdooBomDirect = async (
  payload: Payload,
  input: {
    odooPayload: OdooBomPayload
    customerId?: string
    customerCode?: string
    matchingProfileId?: string | null
    persist?: boolean
    connectionId?: string
    pushBack?: boolean
    idempotencyKey?: string | null
    // 确认这次不是幂等重放、马上要做新的转化之前调用一次（每日转化的名额在这里占）
    beforeAccept?: () => Promise<void>
    actor: Actor | null
    fetchImpl?: ConnectorFetch
  },
) => {
  const canonicalRows = parseOdooBomPayload(input.odooPayload)
  // 超限沿用同步接口一直以来的状态码 413（调用方可能按状态码分流），提示指向 Odoo 自己的异步接口
  if (canonicalRows.length > ODOO_SYNC_MAX_LINES) {
    throw new APIError(`同步转化单次最多 ${ODOO_SYNC_MAX_LINES} 行；行数更多时请用异步接口 POST /api/v1/integrations/odoo/convert-bom/async。`, 413)
  }
  const converted = await convertBomHeadless(payload, {
    customerId: input.customerId,
    customerCode: input.customerCode,
    versionLabel: input.odooPayload.bom_code || input.odooPayload.product_name || 'Odoo-BOM',
    matchingProfileId: input.matchingProfileId,
    persist: Boolean(input.persist || input.pushBack),
    idempotencyKey: input.idempotencyKey,
    rows: canonicalRows,
    beforeAccept: input.beforeAccept,
    actor: input.actor,
  })

  const odooExport = buildOdooBomResponse({
    code: input.odooPayload.bom_code || converted.versionLabel,
    productName: input.odooPayload.product_name || converted.versionLabel,
    productCode: input.odooPayload.product_code || input.odooPayload.bom_code || converted.versionLabel,
    version: input.odooPayload.version || '1.0',
    type: input.odooPayload.type || 'normal',
    productQty: input.odooPayload.product_qty || 1,
    lines: converted.rows,
  })

  let pushResult = null
  if (input.pushBack && input.connectionId && converted.bomFileId) {
    pushResult = await pushBomToOdoo(payload, {
      connectionId: input.connectionId,
      bomFileId: converted.bomFileId,
      actor: input.actor,
      fetchImpl: input.fetchImpl,
    })
  }

  return {
    bomFileId: converted.bomFileId,
    idempotentReplay: converted.idempotentReplay,
    customerId: converted.customerId,
    odooBom: odooExport,
    pushResult,
  }
}

// 校验异步请求的 pushBack 目标：受理时就把权限、连接存在性、启用状态、类型与客户范围核完，不让任务排队之后才报错
export const resolvePushBackTarget = async (
  payload: Payload,
  input: { connectionId?: string | null; customerId: string; actor: Actor | null },
): Promise<AsyncConvertAutoSync> => {
  if (!input.actor) throw new APIError('请先认证。', 401)
  if (!can(input.actor, 'bom.export')) throw new APIError(deniedMessage('bom.export'), 403)
  const connId = String(input.connectionId || '').trim()
  if (!connId) throw new APIError('开启 pushBack 时必须提供 connectionId。', 422)
  const conn = await loadConnection(payload, connId, 'odoo')
  const scopedCustomerId = conn.customer
    ? String(typeof conn.customer === 'object' ? conn.customer.id || '' : conn.customer)
    : ''
  if (scopedCustomerId && scopedCustomerId !== input.customerId) {
    throw new APIError('所选 Odoo 连接限定了其它客户，不能用于当前客户。', 422)
  }
  return {
    pushBackConnectionId: conn.id,
    requestedBy: input.actor.id ? String(input.actor.id) : null,
  }
}

// 3b. Odoo 清单的异步转化：入参与同步接口相同，行交给后台流水线——同步接口要在请求里等匹配跑完，单次最多 500 行，
//     整机 BOM 动辄上千行，走这里（上限见 ASYNC_CONVERT_MAX_ROWS）。Odoo 的 line_id 作为 externalLineId 随行保存并在结果里原样带回；
//     任务完成后取 GET /api/v1/boms/{bomFileId}/export?format=odoo_json，得到与同步接口 odooBom 同形状的结果
//     （products_to_upsert / bom_line_ids / summary）。
//     v0.36.0：支持 pushBack=true + connectionId——转化完成后自动把结果经事务外箱推送到指定 Odoo 连接
export const convertOdooBomAsync = async (
  payload: Payload,
  input: {
    odooPayload: OdooBomPayload
    customerId?: string
    customerCode?: string
    matchingProfileId?: string | null
    pushBack?: boolean
    connectionId?: string | null
    idempotencyKey?: string | null
    // 确认这次不是重复受理、马上要创建新数据之前调用一次（每日转化的名额在这里占）
    beforeAccept?: () => Promise<void>
    actor: Actor | null
  },
): Promise<AsyncConvertResult> => {
  const canonicalRows = parseOdooBomPayload(input.odooPayload)
  let autoSync: AsyncConvertAutoSync | null = null
  if (input.pushBack) {
    if (!input.actor) throw new APIError('请先认证后再调用转化接口。', 401)
    const customer = await resolveHeadlessCustomer(payload, input.actor, {
      customerId: input.customerId,
      customerCode: input.customerCode,
    })
    autoSync = await resolvePushBackTarget(payload, {
      connectionId: input.connectionId,
      customerId: customer.id,
      actor: input.actor,
    })
  }
  return enqueueAsyncConvert(payload, {
    customerId: input.customerId,
    customerCode: input.customerCode,
    versionLabel: input.odooPayload.bom_code || input.odooPayload.product_name || 'Odoo-BOM',
    matchingProfileId: input.matchingProfileId,
    idempotencyKey: input.idempotencyKey,
    autoSync,
    beforeAccept: input.beforeAccept,
    // 行号不传：按顺序从 1 开始编号（与同步接口 parseOdooBomPayload 的 rowNo 一致）
    rows: canonicalRows.map((row) => ({
      refdes: row.refdes,
      customerPartNumber: row.customerPartNumber,
      manufacturerPN: row.manufacturerPN,
      description: row.description,
      packageRaw: row.packageRaw,
      qty: row.qty,
      layer: row.layer,
      externalLineId: row.externalLineId,
    })),
    actor: input.actor,
  })
}

// 4. Odoo ECO 换版差异导出（复用 N5-02 diffBomVersions）
export const buildOdooEcoDiffForBoms = async (
  payload: Payload,
  input: { baseBomId: string; targetBomId: string; actor: Actor | null },
) => {
  if (!input.actor) throw new APIError('请先认证。', 401)
  const diff = await compareBomVersions(payload, {
    baseBomId: input.baseBomId,
    targetBomId: input.targetBomId,
    user: input.actor,
  })
  return {
    baseBom: diff.base,
    targetBom: diff.target,
    summary: diff.summary,
    ecoChangeLines: buildOdooEcoDiff(diff.rows),
  }
}

const JIRA_CLOSED_STATUSES = new Set(['done', 'closed', 'resolved', 'cancelled', 'canceled', '已完成', '已关闭', '已解决'])

// 5. Jira：从 BOM 异常/待补库清单创建或幂等更新工程工单并登记双向追溯
//    同一连接对同一份 BOM 若已有未关闭工单，原地更新标题与正文（避免重跑 sync-all 反复建单）；若远端已关闭则新建跟进单
export const createJiraIssueForBom = async (
  payload: Payload,
  input: { connectionId: string; bomFileId: string; actor: Actor | null; trigger?: 'manual' | 'auto'; fetchImpl?: ConnectorFetch },
) => {
  if (!input.actor) throw new APIError('请先认证。', 401)
  if (!can(input.actor, 'bom.export')) {
    throw new APIError(deniedMessage('bom.export'), 403)
  }
  const trigger = input.trigger || 'manual'
  const conn = await loadConnection(payload, input.connectionId, 'jira')
  const exported = await exportBomStructuredResult(payload, { bomFileId: input.bomFileId, actor: input.actor })
  const cfg = (conn.config || {}) as { email?: string; projectKey?: string; issueType?: string }
  const projectKey = String(cfg.projectKey || 'BOM').trim()
  const serverUrl = (process.env.PAYLOAD_SERVER_URL || 'http://localhost:3000').replace(/\/+$/, '')

  const unmatchedItems = exported.lines
    .filter((l) => !l.matched)
    .map((l) => ({
      rowNo: l.rowNo,
      refdes: l.refdes,
      manufacturerPN: l.manufacturerPN,
      description: l.description,
      packageRaw: l.packageRaw,
      reason: l.unmatchedReason || 'no_candidate',
    }))

  const jiraPayload = buildJiraIssuePayload({
    projectKey,
    issueType: cfg.issueType || 'Task',
    bomVersionLabel: exported.versionLabel,
    customerName: exported.customerName || exported.customerCode,
    reviewPriority: exported.reviewPriority,
    totalRows: exported.summary.totalRows,
    matchedRows: exported.summary.matchedRows,
    unmatchedRows: exported.summary.unmatchedRows,
    reviewUrl: `${serverUrl}/review/${exported.bomFileId}`,
    unmatchedItems,
  })

  const prevLink = await findExternalLink(payload, {
    connectionId: conn.id,
    provider: 'jira',
    externalType: 'jira_issue',
    localCollection: 'bom-files',
    localId: exported.bomFileId,
  })
  const prevRemoteStatus =
    prevLink?.metadata && typeof prevLink.metadata === 'object'
      ? String((prevLink.metadata as { remoteStatus?: string }).remoteStatus || '').trim().toLowerCase()
      : ''
  const reusableKey = prevLink?.externalKey && !JIRA_CLOSED_STATUSES.has(prevRemoteStatus) ? String(prevLink.externalKey) : ''

  let action: 'created' | 'updated' = reusableKey ? 'updated' : 'created'
  let issueKey = reusableKey || `${projectKey}-${Date.now().toString().slice(-4)}`
  let issueUrl = `${conn.baseUrl.replace(/\/+$/, '')}/browse/${issueKey}`

  if (conn.mode === 'live' && !conn.baseUrl.startsWith('mock://')) {
    const token = readSecretFromEnv(conn)
    const auth = cfg.email ? `Basic ${Buffer.from(`${cfg.email}:${token}`).toString('base64')}` : `Bearer ${token}`
    const fn = connectorFetch(input.fetchImpl)
    const base = conn.baseUrl.replace(/\/+$/, '')

    if (reusableKey) {
      const res = await fn(`${base}/rest/api/3/issue/${encodeURIComponent(reusableKey)}`, {
        method: 'PUT',
        headers: { Authorization: auth, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          fields: {
            summary: jiraPayload.fields.summary,
            description: jiraPayload.fields.description,
            priority: jiraPayload.fields.priority,
            labels: jiraPayload.fields.labels,
          },
        }),
      })
      if (!res.ok) {
        const txt = (await res.text().catch(() => '')).slice(0, 300)
        throw upstreamError(`Jira 更新工单失败（HTTP ${res.status}）：${txt}`)
      }
      issueKey = reusableKey
      issueUrl = `${base}/browse/${issueKey}`
      action = 'updated'
    } else {
      const res = await fn(`${base}/rest/api/3/issue`, {
        method: 'POST',
        headers: { Authorization: auth, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(jiraPayload),
      })
      if (!res.ok) {
        const txt = (await res.text().catch(() => '')).slice(0, 300)
        throw upstreamError(`Jira 建单失败（HTTP ${res.status}）：${txt}`)
      }
      const created = (await res.json()) as { key?: string; id?: string }
      issueKey = String(created.key || created.id || issueKey)
      issueUrl = `${base}/browse/${issueKey}`
      action = 'created'
    }
  }

  const link = await commitSyncSuccess(payload, {
    link: {
      connectionId: conn.id,
      provider: 'jira',
      externalType: 'jira_issue',
      externalKey: issueKey,
      externalUrl: issueUrl,
      localCollection: 'bom-files',
      localId: exported.bomFileId,
      metadata: {
        summary: jiraPayload.fields.summary,
        unmatchedCount: unmatchedItems.length,
        action,
        mode: conn.mode,
        trigger,
      },
    },
    audit: {
      actor: input.actor.id ? String(input.actor.id) : undefined,
      module: 'bom',
      action: 'sync_jira_issue',
      targetType: 'bom-files',
      targetId: exported.bomFileId,
      afterData: { connectionId: conn.id, issueKey, issueUrl, unmatchedCount: unmatchedItems.length, action, mode: conn.mode, trigger },
    },
    event: {
      customerId: exported.customerId || null,
      data: {
        provider: 'jira',
        externalType: 'jira_issue',
        connectionId: conn.id,
        connectionName: conn.name,
        bomFileId: exported.bomFileId,
        issueKey,
        issueUrl,
        action,
        mode: conn.mode,
        trigger,
      },
    },
  })

  return { externalLinkId: String(link.id), issueKey, issueUrl, action, jiraPayload }
}

// 6. Jira 入站 Webhook：验签后同步外部状态回流到 external-links 并留审计
export const handleJiraInboundWebhook = async (
  payload: Payload,
  input: { rawBody: string; signatureHeader?: string | null; tokenHeader?: string | null },
) => {
  const secret = (process.env.JIRA_WEBHOOK_SECRET || '').trim()
  if (secret) {
    const sig = String(input.signatureHeader || '').trim()
    const tok = String(input.tokenHeader || '').trim()
    let ok = false
    if (sig.startsWith('sha256=')) {
      const expected = `sha256=${createHmac('sha256', secret).update(input.rawBody, 'utf8').digest('hex')}`
      const a = Buffer.from(sig, 'utf8')
      const b = Buffer.from(expected, 'utf8')
      ok = a.length === b.length && timingSafeEqual(a, b)
    } else if (tok) {
      const a = Buffer.from(tok, 'utf8')
      const b = Buffer.from(secret, 'utf8')
      ok = a.length === b.length && timingSafeEqual(a, b)
    }
    if (!ok) throw new APIError('Jira Webhook 签名或令牌校验失败。', 401)
  }

  let body: { webhookEvent?: string; issue?: { key?: string; fields?: { status?: { name?: string }; summary?: string } } }
  try {
    body = JSON.parse(input.rawBody) as typeof body
  } catch {
    throw new APIError('Jira Webhook 载荷不是有效的 JSON。', 400)
  }

  const issueKey = String(body.issue?.key || '').trim()
  if (!issueKey) throw new APIError('缺少 issue.key。', 400)
  const remoteStatus = String(body.issue?.fields?.status?.name || body.webhookEvent || 'updated')

  const links = await payload.find({
    collection: 'external-links',
    where: { and: [{ provider: { equals: 'jira' } }, { externalKey: { equals: issueKey } }] },
    limit: 20,
    depth: 0,
    overrideAccess: true,
  })

  const nowIso = new Date().toISOString()
  for (const link of links.docs) {
    const prevMeta = link.metadata && typeof link.metadata === 'object' ? (link.metadata as Record<string, unknown>) : {}
    await payload.update({
      collection: 'external-links',
      id: link.id,
      data: {
        syncStatus: 'remote_updated',
        lastSyncedAt: nowIso,
        metadata: { ...prevMeta, remoteStatus, lastWebhookEvent: body.webhookEvent || 'jira:issue_updated' },
      },
      overrideAccess: true,
      context: { skipAudit: true },
    })
  }

  await recordAudit(payload, {
    module: 'system',
    action: 'receive_jira_webhook',
    targetType: 'external-links',
    targetId: issueKey,
    afterData: { issueKey, remoteStatus, matchedLinks: links.docs.length },
  })

  return { issueKey, remoteStatus, updatedLinks: links.docs.length }
}

// 7. Confluence：一键/自动发布或增量更新 BOM 转化质量与交付报告至企业知识库
export const publishBomReportToConfluence = async (
  payload: Payload,
  input: {
    connectionId: string
    bomFileId: string
    compareBaseBomId?: string
    title?: string
    actor: Actor | null
    trigger?: 'manual' | 'auto'
    fetchImpl?: ConnectorFetch
  },
) => {
  if (!input.actor) throw new APIError('请先认证。', 401)
  if (!can(input.actor, 'bom.export')) throw new APIError(deniedMessage('bom.export'), 403)
  const trigger = input.trigger || 'manual'
  const conn = await loadConnection(payload, input.connectionId, 'confluence')
  const exported = await exportBomStructuredResult(payload, { bomFileId: input.bomFileId, actor: input.actor })
  const cfg = (conn.config || {}) as { email?: string; spaceId?: string; parentPageId?: string }
  const spaceId = String(cfg.spaceId || 'ENG').trim()
  const serverUrl = (process.env.PAYLOAD_SERVER_URL || 'http://localhost:3000').replace(/\/+$/, '')

  let ecoChanges: ReturnType<typeof buildOdooEcoDiff> | undefined
  if (input.compareBaseBomId) {
    const eco = await buildOdooEcoDiffForBoms(payload, {
      baseBomId: input.compareBaseBomId,
      targetBomId: input.bomFileId,
      actor: input.actor,
    })
    ecoChanges = eco.ecoChangeLines
  }

  const pageTitle = (input.title || `[AutoBOM] ${exported.customerName || exported.customerCode} - ${exported.versionLabel} 转化交付报告`).trim()
  const storageHtml = buildConfluencePageHtml({
    bomVersionLabel: exported.versionLabel,
    customerName: exported.customerName || exported.customerCode,
    generatedAtIso: new Date().toISOString(),
    bomUrl: `${serverUrl}/bom/${exported.bomFileId}`,
    totalRows: exported.summary.totalRows,
    matchedRows: exported.summary.matchedRows,
    unmatchedRows: exported.summary.unmatchedRows,
    confidence: exported.summary.confidenceCounts,
    resolvedRows: exported.lines
      .filter((l) => l.matched)
      .map((l) => ({
        rowNo: l.rowNo,
        refdes: l.refdes,
        manufacturerPN: l.resolvedManufacturerPN || l.manufacturerPN,
        materialCode: l.materialCode,
        normalizedName: l.normalizedName,
        manufacturer: l.manufacturer,
        qty: l.qty,
        score: l.score,
      })),
    unmatchedRowsList: exported.lines
      .filter((l) => !l.matched)
      .map((l) => ({
        rowNo: l.rowNo,
        refdes: l.refdes,
        manufacturerPN: l.manufacturerPN,
        description: l.description,
        packageRaw: l.packageRaw,
        reason: l.unmatchedReason || 'no_candidate',
      })),
    ecoChanges,
  })

  // 检查这条连接是否已经为这份 BOM 发布过页面：已发布则版本号 +1 原地更新，避免重复建页（按连接区分，两个 Confluence 实例各记一条）
  const prevLink = await findExternalLink(payload, {
    connectionId: conn.id,
    provider: 'confluence',
    externalType: 'confluence_page',
    localCollection: 'bom-files',
    localId: exported.bomFileId,
  })
  const prevVersion =
    prevLink?.metadata && typeof prevLink.metadata === 'object'
      ? Number((prevLink.metadata as { pageVersion?: number }).pageVersion || 1)
      : 0
  // 与 Odoo / Jira 两个连接器同一口径：首次发布是 created，之后原地更新是 updated
  const action: 'created' | 'updated' = prevLink ? 'updated' : 'created'

  let pageId = prevLink?.externalKey || `mock-conf-${exported.bomFileId.slice(0, 8)}`
  let pageVersion = prevVersion + 1
  let pageUrl = `${conn.baseUrl.replace(/\/+$/, '')}/wiki/spaces/${spaceId}/pages/${pageId}`

  if (conn.mode === 'live' && !conn.baseUrl.startsWith('mock://')) {
    const token = readSecretFromEnv(conn)
    const auth = cfg.email ? `Basic ${Buffer.from(`${cfg.email}:${token}`).toString('base64')}` : `Bearer ${token}`
    const fn = connectorFetch(input.fetchImpl)
    const base = conn.baseUrl.replace(/\/+$/, '')

    if (prevLink?.externalKey) {
      const res = await fn(`${base}/wiki/api/v2/pages/${encodeURIComponent(prevLink.externalKey)}`, {
        method: 'PUT',
        headers: { Authorization: auth, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          id: prevLink.externalKey,
          status: 'current',
          title: pageTitle,
          version: { number: pageVersion, message: 'Updated by AutoBOM' },
          body: { representation: 'storage', value: storageHtml },
        }),
      })
      if (!res.ok) throw upstreamError(`Confluence 更新页面失败（HTTP ${res.status}）。`)
      const updated = (await res.json()) as { id?: string; version?: { number?: number }; _links?: { webui?: string } }
      pageId = String(updated.id || pageId)
      pageVersion = Number(updated.version?.number || pageVersion)
      if (updated._links?.webui) pageUrl = `${base}/wiki${updated._links.webui}`
    } else {
      const res = await fn(`${base}/wiki/api/v2/pages`, {
        method: 'POST',
        headers: { Authorization: auth, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          spaceId,
          status: 'current',
          title: pageTitle,
          ...(cfg.parentPageId ? { parentId: cfg.parentPageId } : {}),
          body: { representation: 'storage', value: storageHtml },
        }),
      })
      if (!res.ok) throw upstreamError(`Confluence 创建页面失败（HTTP ${res.status}）。`)
      const created = (await res.json()) as { id?: string; version?: { number?: number }; _links?: { webui?: string } }
      pageId = String(created.id || pageId)
      pageVersion = Number(created.version?.number || 1)
      if (created._links?.webui) pageUrl = `${base}/wiki${created._links.webui}`
    }
  }

  const link = await commitSyncSuccess(payload, {
    link: {
      connectionId: conn.id,
      provider: 'confluence',
      externalType: 'confluence_page',
      externalKey: pageId,
      externalUrl: pageUrl,
      localCollection: 'bom-files',
      localId: exported.bomFileId,
      metadata: { title: pageTitle, spaceId, pageVersion, action, mode: conn.mode, trigger },
    },
    audit: {
      actor: input.actor.id ? String(input.actor.id) : undefined,
      module: 'bom',
      action: 'publish_confluence_page',
      targetType: 'bom-files',
      targetId: exported.bomFileId,
      afterData: { connectionId: conn.id, pageId, pageVersion, pageUrl, action, mode: conn.mode, trigger },
    },
    // 出站 Webhook：外部系统同步完成（订阅方据此触发知识库订阅通知等后续流程）
    event: {
      customerId: exported.customerId || null,
      data: {
        provider: 'confluence',
        externalType: 'confluence_page',
        connectionId: conn.id,
        connectionName: conn.name,
        bomFileId: exported.bomFileId,
        pageId,
        pageVersion,
        pageUrl,
        action,
        mode: conn.mode,
        trigger,
      },
    },
  })

  return { externalLinkId: String(link.id), pageId, pageVersion, pageUrl, title: pageTitle, storageHtml, action }
}

// 8. 一键全链路外部联动：把这份 BOM 依次同步到该客户全部启用的 Odoo / Jira / Confluence 连接。
//    单个连接失败不中断其余连接（逐项返回结果），全部结束后按「是否有失败」汇总发出一次出站 Webhook
export const syncBomToAllConnections = async (
  payload: Payload,
  input: { bomFileId: string; actor: Actor | null; fetchImpl?: ConnectorFetch },
) => {
  if (!input.actor) throw new APIError('请先认证。', 401)
  if (!can(input.actor, 'bom.export')) throw new APIError(deniedMessage('bom.export'), 403)

  const exported = await exportBomStructuredResult(payload, { bomFileId: input.bomFileId, actor: input.actor })
  const connections = await payload.find({
    collection: 'integration-connections',
    where: { isActive: { equals: true } },
    limit: 50,
    depth: 0,
    overrideAccess: true,
  })
  // 只取该客户可见的连接：未绑定客户的连接对所有客户生效，绑定客户的只对同客户生效
  const applicable = connections.docs.filter((c) => {
    const cid = c.customer ? String(typeof c.customer === 'object' ? c.customer.id : c.customer) : ''
    return !cid || cid === exported.customerId
  })

  const results: Array<{
    connectionId: string
    connectionName: string
    provider: string
    ok: boolean
    detail?: Record<string, unknown>
    error?: string
  }> = []
  let failedCount = 0

  for (const conn of applicable) {
    const provider = String(conn.type)
    if (provider !== 'odoo' && provider !== 'jira' && provider !== 'confluence') continue
    const result = { connectionId: String(conn.id), connectionName: String(conn.name), provider, ok: false }
    try {
      if (provider === 'odoo') {
        const r = await pushBomToOdoo(payload, { connectionId: String(conn.id), bomFileId: input.bomFileId, actor: input.actor, fetchImpl: input.fetchImpl })
        result.ok = true
        results.push({ ...result, detail: { externalBomId: r.externalBomId, externalUrl: r.externalUrl, syncedProducts: r.syncedProducts, action: r.action } })
      } else if (provider === 'jira') {
        const r = await createJiraIssueForBom(payload, { connectionId: String(conn.id), bomFileId: input.bomFileId, actor: input.actor, fetchImpl: input.fetchImpl })
        result.ok = true
        results.push({ ...result, detail: { issueKey: r.issueKey, issueUrl: r.issueUrl, action: r.action } })
      } else {
        const r = await publishBomReportToConfluence(payload, { connectionId: String(conn.id), bomFileId: input.bomFileId, actor: input.actor, fetchImpl: input.fetchImpl })
        result.ok = true
        results.push({ ...result, detail: { pageId: r.pageId, pageVersion: r.pageVersion, pageUrl: r.pageUrl, action: r.action } })
      }
    } catch (err) {
      failedCount += 1
      results.push({ ...result, error: err instanceof Error ? err.message : String(err) })
    }
  }

  const summary = {
    bomFileId: exported.bomFileId,
    customerId: exported.customerId,
    total: results.length,
    succeeded: results.length - failedCount,
    failed: failedCount,
    results,
    finishedAt: new Date().toISOString(),
  }

  // 汇总审计与出站事件放进同一个事务（v0.39.0）：按「是否有失败」汇总发出一次，审计写了事件就一定在外箱里
  const actorId = input.actor.id ? String(input.actor.id) : undefined
  const stagedEvent = await runInTransaction(payload, async (req) => {
    await recordAudit(
      payload,
      {
        actor: actorId,
        module: 'bom',
        action: 'sync_external_all',
        targetType: 'bom-files',
        targetId: exported.bomFileId,
        afterData: { total: summary.total, succeeded: summary.succeeded, failed: summary.failed, connectionIds: results.map((r) => r.connectionId) },
      },
      { req },
    )
    return stageWebhookEventInTransaction(payload, req, {
      event: failedCount > 0 ? 'integration.sync.failed' : 'integration.sync.completed',
      customerId: exported.customerId || null,
      data: {
        provider: 'all',
        externalType: 'bundle',
        bomFileId: exported.bomFileId,
        total: summary.total,
        succeeded: summary.succeeded,
        failed: summary.failed,
        trigger: 'manual',
        failures: results.filter((r) => !r.ok).map((r) => ({ connectionId: r.connectionId, provider: r.provider, error: r.error })),
      },
    })
  })
  await flushStagedWebhookEvents(payload, stagedEvent)

  return summary
}
