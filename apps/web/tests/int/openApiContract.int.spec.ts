// @vitest-environment node
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import ExcelJS from 'exceljs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { GET as getV1Boms } from '@/app/api/v1/boms/route'
import { GET as getV1Bom } from '@/app/api/v1/boms/[id]/route'
import { GET as getV1BomExport } from '@/app/api/v1/boms/[id]/export/route'
import { POST as postV1CarryOver } from '@/app/api/v1/boms/[id]/carry-over/route'
import { GET as getV1Compare } from '@/app/api/v1/boms/compare/route'
import { GET as getV1CompareSessions, POST as postV1CompareSessions } from '@/app/api/v1/boms/compare/sessions/route'
import { GET as getV1CompareSession } from '@/app/api/v1/boms/compare/sessions/[id]/route'
import { POST as postV1CompareDecision } from '@/app/api/v1/boms/compare/sessions/[id]/decisions/route'
import { DELETE as deleteV1CompareDecision } from '@/app/api/v1/boms/compare/sessions/[id]/decisions/[decisionId]/route'
import { POST as postV1RevokeBatch } from '@/app/api/v1/boms/compare/sessions/[id]/decisions/revoke-batch/route'
import { GET as getV1CompareSessionExport } from '@/app/api/v1/boms/compare/sessions/[id]/export/route'
import { POST as postV1CompareFinalize } from '@/app/api/v1/boms/compare/sessions/[id]/finalize/route'
import { POST as postV1CompareFiles } from '@/app/api/v1/boms/compare/files/route'
import { GET as getV1Files } from '@/app/api/v1/files/route'
import { DELETE as deleteV1File, GET as getV1File } from '@/app/api/v1/files/[id]/route'
import { GET as getV1FileDownload } from '@/app/api/v1/files/[id]/download/route'
import { DELETE as deleteV1SolderBoard, GET as getV1SolderBoard } from '@/app/api/v1/solder/boards/[id]/route'
import { GET as getV1SolderPcbdata } from '@/app/api/v1/solder/boards/[id]/pcbdata/route'
import { GET as getV1SolderProgress, PUT as putV1SolderProgress } from '@/app/api/v1/solder/boards/[id]/progress/route'
import { POST as postV1SolderEmbedToken } from '@/app/api/v1/solder/boards/[id]/embed-token/route'
import { GET as getV1SolderBoards, POST as postV1SolderBoards } from '@/app/api/v1/solder/boards/route'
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
import { GET as getV1Customers, POST as postV1Customer } from '@/app/api/v1/customers/route'
import { GET as getV1Customer, PATCH as patchV1Customer } from '@/app/api/v1/customers/[id]/route'
import { GET as getV1MaterialLibraries, POST as postV1MaterialLibraries } from '@/app/api/v1/material-libraries/route'
import { DELETE as deleteV1MaterialLibrary, GET as getV1MaterialLibrary, PATCH as patchV1MaterialLibrary } from '@/app/api/v1/material-libraries/[id]/route'
import { POST as postV1ImportMaterialLibrary } from '@/app/api/v1/material-libraries/[id]/import/route'
import {
  DELETE as deleteV1MaterialLibraryMember,
  GET as getV1MaterialLibraryMembers,
  POST as postV1MaterialLibraryMember,
} from '@/app/api/v1/material-libraries/[id]/members/route'
import { GET as getV1MaterialLibraryRevisions, POST as postV1MaterialLibraryRevision } from '@/app/api/v1/material-libraries/[id]/revisions/route'
import { GET as getV1MaterialLibraryExport } from '@/app/api/v1/material-libraries/[id]/export/route'
import { GET as getV1Projects, POST as postV1Projects } from '@/app/api/v1/projects/route'
import { GET as getV1Materials } from '@/app/api/v1/materials/route'
import { GET as getV1MaterialUsage } from '@/app/api/v1/materials/[id]/usage/route'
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
import { ensureDefaultRuleVersion } from '@/modules/matching/services/simpleMatcher'
import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'

// 开放接口的契约用例（清单第 150 节；第 192 节加上换版对比与取舍，第 194 节加上文件管理与对比的两个缺口）：
// OpenAPI 里 67 个操作，逐个对着真实请求核对（物料库与客户列表见清单第 206 节，成员、修订、导出、客户写入与项目见第 207 节）。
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
    sessions: [] as string[],
    libraries: [] as string[],
    projects: [] as string[],
  }
  let payload: Awaited<ReturnType<typeof getPayloadClient>>
  let key = ''
  let readOnlyKey = ''
  let wideKey = ''
  let librariesKey = ''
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
  // 换版对比用：新版里新增的那一行（取舍它）、新版里未变化的那一行、定完稿的那份记录与第二份记录
  let addedRowId = ''
  let targetKeptRowId = ''
  let firstSessionId = ''
  let firstDecisionId = ''
  let secondSessionId = ''
  let otherPairSessionId = ''

  const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
  const ctx2 = (id: string, decisionId: string) => ({ params: Promise.resolve({ id, decisionId }) })
  const request = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, options: { body?: BodyInit | null; json?: unknown; raw?: string; key?: string; headers?: Record<string, string> } = {}) => {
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
      'reviews:write',
      'libraries:read',
      'libraries:write',
      'customers:read',
      'customers:write',
      'projects:read',
      'projects:write',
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
    // 物料库、客户与项目（清单第 206、207 节）：这些作用域与已有作用域分开授权
    const libs = await createApiKey(payload, {
      name: `${marker}-Libraries`,
      scopes: ['libraries:read', 'libraries:write', 'customers:read', 'customers:write', 'projects:read', 'projects:write', 'materials:read'],
      ownerId: String(admin.id),
      rateLimitPerMinute: 10_000,
      actor: actor as never,
    })
    created.apiKeys.push(full.id, readOnly.id, wide.id, libs.id)
    key = full.plainTextKey
    readOnlyKey = readOnly.plainTextKey
    wideKey = wide.plainTextKey
    librariesKey = libs.plainTextKey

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

    // 换版对比的沿用与取舍要落在有匹配运行的两份 BOM 上（清单第 192 节）：两份各加一次运行与 C1 的候选，
    // 旧版 C1 有人工结论（确认候选），新版另有一行新增的行 R9 与它的候选
    const ruleVersionId = String((await ensureDefaultRuleVersion(payload)).id)
    const makeRun = async (bomId: string, rowCount: number) =>
      String(
        (
          await payload.create({
            collection: 'matching-runs',
            data: { bomFile: bomId, customer: customerA, ruleVersion: ruleVersionId, status: 'completed', stats: { rowCount } },
            overrideAccess: true,
          })
        ).id,
      )
    const makeCandidate = async (rowId: string, runId: string) =>
      String(
        (
          await payload.create({
            collection: 'matching-candidates',
            data: { bomRow: rowId, matchingRun: runId, customer: customerA, material: created.materials[0], rank: 1, score: 90, matchSource: 'pn', reviewStatus: 'pending', isSelected: false },
            overrideAccess: true,
          })
        ).id,
      )
    const firstRowOf = async (bomId: string) => String((await payload.find({ collection: 'bom-rows', where: { bomFile: { equals: bomId } }, limit: 1, depth: 0, overrideAccess: true })).docs[0].id)
    const baseRowId = await firstRowOf(bomA1)
    const baseRunId = await makeRun(bomA1, 1)
    const baseCandidateId = await makeCandidate(baseRowId, baseRunId)
    await payload.create({
      collection: 'bom-row-reviews',
      data: { bomRow: baseRowId, matchingRun: baseRunId, customer: customerA, selectedCandidate: baseCandidateId, selectedMaterial: created.materials[0], action: 'confirm_candidate', reviewedBy: String(admin.id), reviewedAt: new Date().toISOString() },
      overrideAccess: true,
    })
    const targetRunId = await makeRun(bomA2, 2)
    targetKeptRowId = await firstRowOf(bomA2)
    await makeCandidate(targetKeptRowId, targetRunId)
    const added = await payload.create({
      collection: 'bom-rows',
      data: { bomFile: bomA2, customer: customerA, rowNo: 2, refdes: 'R9', manufacturerPN: materialPN, description: '100nF 0603', packageRaw: '0603', qty: 1, rawData: {}, currentStatus: 'matched' },
      overrideAccess: true,
    })
    addedRowId = String(added.id)
    await makeCandidate(addedRowId, targetRunId)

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
      const reviews = await uuids('SELECT id FROM bom_row_reviews WHERE bom_row_id = ANY($1::uuid[])', [rows])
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
      const targets = [...created.bomFiles, ...created.jobs, ...created.deliveries, ...created.connections, ...created.sessions]
      await client.query('DELETE FROM notifications WHERE target_id::text = ANY($1::text[])', [[...created.bomFiles, ...created.jobs]])
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [created.users, targets])
      await client.query('DELETE FROM external_links WHERE connection_id = ANY($1::uuid[]) OR local_id = ANY($2::text[])', [
        created.connections,
        created.bomFiles,
      ])
      await client.query('DELETE FROM integration_connections WHERE id = ANY($1::uuid[])', [created.connections])
      await client.query('DELETE FROM delivery_records WHERE id = ANY($1::uuid[])', [created.deliveries])
      // 换版对比的记录与取舍、沿用与取舍写出的复核结论
      await client.query('DELETE FROM compare_decisions WHERE session_id = ANY($1::uuid[])', [created.sessions])
      await client.query('DELETE FROM compare_sessions WHERE id = ANY($1::uuid[])', [created.sessions])
      await client.query('DELETE FROM bom_row_reviews WHERE id = ANY($1::uuid[])', [reviews])
      await client.query('DELETE FROM matching_candidates WHERE id = ANY($1::uuid[])', [candidates])
      await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [rows])
      await client.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [runs])
      await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [created.bomFiles])
      await client.query('DELETE FROM staging_bom_rows WHERE id = ANY($1::uuid[])', [staging])
      await client.query('DELETE FROM staging_material_records WHERE import_job_id = ANY($1::uuid[])', [created.jobs])
      // 受理时排进外箱的任务一并移除：留在队列里的话，之后启动的 Worker 会来处理一条已经不存在的任务
      await client.query("DELETE FROM job_outbox WHERE payload_data->>'importJobId' = ANY($1::text[])", [created.jobs])
      await client.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [created.jobs])
      await client.query('DELETE FROM material_library_members WHERE library_id = ANY($1::uuid[])', [created.libraries])
      await client.query('DELETE FROM material_library_revisions WHERE library_id = ANY($1::uuid[])', [created.libraries])
      await client.query('DELETE FROM projects WHERE id = ANY($1::uuid[])', [created.projects])
      await client.query('DELETE FROM material_libraries WHERE id = ANY($1::uuid[])', [created.libraries])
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
      // 物料使用记录（清单第 196 节）
      ['GET /materials/{id}/usage', () => getV1MaterialUsage(request('GET', `/api/v1/materials/${randomUUID()}`), ctx(randomUUID()))],
      // 物料库与客户列表（清单第 206 节）
      ['GET /material-libraries', () => getV1MaterialLibraries(request('GET', '/api/v1/material-libraries'))],
      ['POST /material-libraries', () => postV1MaterialLibraries(request('POST', '/api/v1/material-libraries', { json: { name: 'x' } }))],
      ['GET /material-libraries/{id}', () => getV1MaterialLibrary(request('GET', `/api/v1/material-libraries/${randomUUID()}`), ctx(randomUUID()))],
      ['PATCH /material-libraries/{id}', () => patchV1MaterialLibrary(request('PATCH', `/api/v1/material-libraries/${randomUUID()}`, { json: {} }), ctx(randomUUID()))],
      ['DELETE /material-libraries/{id}', () => deleteV1MaterialLibrary(request('DELETE', `/api/v1/material-libraries/${randomUUID()}`), ctx(randomUUID()))],
      [
        'POST /material-libraries/{id}/import',
        () => postV1ImportMaterialLibrary(request('POST', `/api/v1/material-libraries/${randomUUID()}/import`, { body: new FormData() }), ctx(randomUUID())),
      ],
      // 物料库的成员、修订与导出，客户的写入与项目（清单第 207 节）
      ['GET /material-libraries/{id}/members', () => getV1MaterialLibraryMembers(request('GET', `/api/v1/material-libraries/${randomUUID()}/members`), ctx(randomUUID()))],
      [
        'POST /material-libraries/{id}/members',
        () => postV1MaterialLibraryMember(request('POST', `/api/v1/material-libraries/${randomUUID()}/members`, { json: { userId: randomUUID(), role: 'viewer' } }), ctx(randomUUID())),
      ],
      [
        'DELETE /material-libraries/{id}/members',
        () => deleteV1MaterialLibraryMember(request('DELETE', `/api/v1/material-libraries/${randomUUID()}/members`, { json: { userId: randomUUID() } }), ctx(randomUUID())),
      ],
      ['GET /material-libraries/{id}/revisions', () => getV1MaterialLibraryRevisions(request('GET', `/api/v1/material-libraries/${randomUUID()}/revisions`), ctx(randomUUID()))],
      [
        'POST /material-libraries/{id}/revisions',
        () => postV1MaterialLibraryRevision(request('POST', `/api/v1/material-libraries/${randomUUID()}/revisions`, { json: { revision: 1 } }), ctx(randomUUID())),
      ],
      ['GET /material-libraries/{id}/export', () => getV1MaterialLibraryExport(request('GET', `/api/v1/material-libraries/${randomUUID()}/export`), ctx(randomUUID()))],
      ['GET /customers', () => getV1Customers(request('GET', '/api/v1/customers'))],
      ['POST /customers', () => postV1Customer(request('POST', '/api/v1/customers', { json: { name: 'x' } }))],
      ['GET /customers/{id}', () => getV1Customer(request('GET', `/api/v1/customers/${randomUUID()}`), ctx(randomUUID()))],
      ['PATCH /customers/{id}', () => patchV1Customer(request('PATCH', `/api/v1/customers/${randomUUID()}`, { json: {} }), ctx(randomUUID()))],
      ['GET /projects', () => getV1Projects(request('GET', '/api/v1/projects'))],
      ['POST /projects', () => postV1Projects(request('POST', '/api/v1/projects', { json: { name: 'x', customerId: randomUUID() } }))],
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
      // 换版对比与取舍（清单第 192 节）
      ['GET /boms/compare', () => getV1Compare(request('GET', `/api/v1/boms/compare?baseBomId=${bomA1}&targetBomId=${bomA2}`))],
      ['GET /boms/compare/sessions', () => getV1CompareSessions(request('GET', '/api/v1/boms/compare/sessions'))],
      [
        'POST /boms/compare/sessions',
        () => postV1CompareSessions(request('POST', '/api/v1/boms/compare/sessions', { json: { baseBomId: bomA1, targetBomId: bomA2 } })),
      ],
      ['GET /boms/compare/sessions/{id}', () => getV1CompareSession(request('GET', `/api/v1/boms/compare/sessions/${randomUUID()}`), ctx(randomUUID()))],
      [
        'POST /boms/compare/sessions/{id}/decisions',
        () => postV1CompareDecision(request('POST', `/api/v1/boms/compare/sessions/${randomUUID()}/decisions`, { json: { rowKey: 'x', choice: 'keep' } }), ctx(randomUUID())),
      ],
      [
        'DELETE /boms/compare/sessions/{id}/decisions/{decisionId}',
        () => {
          const id = randomUUID()
          return deleteV1CompareDecision(request('DELETE', `/api/v1/boms/compare/sessions/${id}/decisions/${randomUUID()}`), ctx2(id, randomUUID()))
        },
      ],
      [
        'POST /boms/compare/sessions/{id}/finalize',
        () => {
          const id = randomUUID()
          return postV1CompareFinalize(request('POST', `/api/v1/boms/compare/sessions/${id}/finalize`), ctx(id))
        },
      ],
      ['POST /boms/{id}/carry-over', () => postV1CarryOver(request('POST', `/api/v1/boms/${bomA2}/carry-over`, { json: { baseBomId: bomA1 } }), ctx(bomA2))],
      // 文件管理与对比的两个缺口（清单第 194 节；行为口径的用例在 apiFilesCompare.int.spec.ts）
      ['GET /files', () => getV1Files(request('GET', '/api/v1/files'))],
      ['GET /files/{id}', () => getV1File(request('GET', `/api/v1/files/${randomUUID()}`), ctx(randomUUID()))],
      ['GET /files/{id}/download', () => getV1FileDownload(request('GET', `/api/v1/files/${randomUUID()}/download`), ctx(randomUUID()))],
      ['DELETE /files/{id}', () => deleteV1File(request('DELETE', `/api/v1/files/${randomUUID()}`), ctx(randomUUID()))],
      ['POST /boms/compare/files', () => postV1CompareFiles(request('POST', '/api/v1/boms/compare/files', { body: new FormData() }))],
      [
        'GET /boms/compare/sessions/{id}/export',
        () => getV1CompareSessionExport(request('GET', `/api/v1/boms/compare/sessions/${randomUUID()}/export`), ctx(randomUUID())),
      ],
      [
        'POST /boms/compare/sessions/{id}/decisions/revoke-batch',
        () => postV1RevokeBatch(request('POST', `/api/v1/boms/compare/sessions/${randomUUID()}/decisions/revoke-batch`, { json: {} }), ctx(randomUUID())),
      ],
      // BOM焊接经开放接口开放（清单第 194 节；行为口径的用例在 solderApi.int.spec.ts）
      ['GET /solder/boards', () => getV1SolderBoards(request('GET', '/api/v1/solder/boards'))],
      ['POST /solder/boards', () => postV1SolderBoards(request('POST', '/api/v1/solder/boards', { body: new FormData() }))],
      ['GET /solder/boards/{id}', () => getV1SolderBoard(request('GET', `/api/v1/solder/boards/${randomUUID()}`), ctx(randomUUID()))],
      ['DELETE /solder/boards/{id}', () => deleteV1SolderBoard(request('DELETE', `/api/v1/solder/boards/${randomUUID()}`), ctx(randomUUID()))],
      ['GET /solder/boards/{id}/pcbdata', () => getV1SolderPcbdata(request('GET', `/api/v1/solder/boards/${randomUUID()}/pcbdata`), ctx(randomUUID()))],
      ['GET /solder/boards/{id}/progress', () => getV1SolderProgress(request('GET', `/api/v1/solder/boards/${randomUUID()}/progress`), ctx(randomUUID()))],
      [
        'PUT /solder/boards/{id}/progress',
        () => putV1SolderProgress(request('PUT', `/api/v1/solder/boards/${randomUUID()}/progress`, { json: { done: ['R1'] } }), ctx(randomUUID())),
      ],
      [
        'POST /solder/boards/{id}/embed-token',
        () => postV1SolderEmbedToken(request('POST', `/api/v1/solder/boards/${randomUUID()}/embed-token`, { json: {} }), ctx(randomUUID())),
      ],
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

  it('物料库与客户列表：每个操作的成功码与几类失败', async () => {
    // 作用域不对：只有 boms:read 的密钥读物料库是 403
    await call('GET /material-libraries（缺 libraries:read）', () => getV1MaterialLibraries(request('GET', '/api/v1/material-libraries', { key: readOnlyKey })), 403)

    // 可用的物料库：系统库与自己建的私有库（这里还没有私有库）
    const listed = await jsonOf<{ data: Array<{ id: string; kind: string; revision: number }> }>(
      'GET /material-libraries',
      () => getV1MaterialLibraries(request('GET', '/api/v1/material-libraries', { key: librariesKey })),
      200,
    )
    expect(listed.data.some((library) => library.kind === 'system')).toBe(true)

    // 新建私有库 → 201；同名 422
    const createdLibrary = await jsonOf<{ data: { id: string; name: string; kind: string; revision: number; materialCount: number } }>(
      'POST /material-libraries',
      () => postV1MaterialLibraries(request('POST', '/api/v1/material-libraries', { json: { name: `${marker}-lib`, description: '契约用例' }, key: librariesKey })),
      201,
    )
    const libraryId = createdLibrary.data.id
    created.libraries.push(libraryId)
    expect(createdLibrary.data).toMatchObject({ name: `${marker}-lib`, kind: 'private', revision: 1, materialCount: 0 })
    await call(
      'POST /material-libraries（同名）',
      () => postV1MaterialLibraries(request('POST', '/api/v1/material-libraries', { json: { name: `${marker}-lib` }, key: librariesKey })),
      422,
    )

    // 读一个库；不存在 404
    const one = await jsonOf<{ data: { id: string; name: string } }>(
      'GET /material-libraries/{id}',
      () => getV1MaterialLibrary(request('GET', `/api/v1/material-libraries/${libraryId}`, { key: librariesKey }), ctx(libraryId)),
      200,
    )
    expect(one.data).toMatchObject({ id: libraryId, name: `${marker}-lib` })
    await call('GET /material-libraries/{id}（不存在）', () => getV1MaterialLibrary(request('GET', `/api/v1/material-libraries/${randomUUID()}`, { key: librariesKey }), ctx(randomUUID())), 404)

    // 改名
    const patched = await jsonOf<{ data: { name: string } }>(
      'PATCH /material-libraries/{id}',
      () => patchV1MaterialLibrary(request('PATCH', `/api/v1/material-libraries/${libraryId}`, { json: { name: `${marker}-lib2` }, key: librariesKey }), ctx(libraryId)),
      200,
    )
    expect(patched.data.name).toBe(`${marker}-lib2`)

    // 物料列表按库筛：空库 0 条；不存在的库 422
    const scoped = await jsonOf<{ data: unknown[]; pagination: { totalDocs: number } }>(
      'GET /materials?libraryId=',
      () => getV1Materials(request('GET', `/api/v1/materials?libraryId=${libraryId}`, { key: librariesKey })),
      200,
    )
    expect(scoped.pagination.totalDocs).toBe(0)
    await call('GET /materials?libraryId=（不存在）', () => getV1Materials(request('GET', `/api/v1/materials?libraryId=${randomUUID()}`, { key: librariesKey })), 422)

    // 往库里导入物料表：受理 202，返回任务与文件；之后删掉空库（队列任务由收尾清掉）
    const form = new FormData()
    form.append('file', new File([xlsxBuf], `${marker}-lib.xlsx`, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
    const accepted = await jsonOf<{ data: { jobId: string; storedFileId: string; status: string; duplicate: boolean } }>(
      'POST /material-libraries/{id}/import',
      () => postV1ImportMaterialLibrary(request('POST', `/api/v1/material-libraries/${libraryId}/import`, { body: form, key: librariesKey }), ctx(libraryId)),
      202,
    )
    expect(accepted.data.status).toBe('queued')
    created.jobs.push(accepted.data.jobId)
    created.stored.push(accepted.data.storedFileId)
    await call(
      'POST /material-libraries/{id}/import（没有 file）',
      () => postV1ImportMaterialLibrary(request('POST', `/api/v1/material-libraries/${libraryId}/import`, { body: new FormData(), key: librariesKey }), ctx(libraryId)),
      422,
    )

    // 删除自己的空库；再读 404
    const removed = await jsonOf<{ data: { id: string; materials: number } }>(
      'DELETE /material-libraries/{id}',
      () => deleteV1MaterialLibrary(request('DELETE', `/api/v1/material-libraries/${libraryId}`, { key: librariesKey }), ctx(libraryId)),
      200,
    )
    expect(removed.data).toMatchObject({ id: libraryId, materials: 0 })
    await call('GET /material-libraries/{id}（已删除）', () => getV1MaterialLibrary(request('GET', `/api/v1/material-libraries/${libraryId}`, { key: librariesKey }), ctx(libraryId)), 404)

    // 客户列表与客户详情：都在密钥绑定的账号能看到的范围里
    const customers = await jsonOf<{ data: Array<{ id: string; code: string }> }>(
      'GET /customers',
      () => getV1Customers(request('GET', `/api/v1/customers?q=${encodeURIComponent(customerCodeA)}`, { key: librariesKey })),
      200,
    )
    expect(customers.data.map((customer) => customer.id)).toContain(customerA)
    const customer = await jsonOf<{ data: { id: string; name: string } }>(
      'GET /customers/{id}',
      () => getV1Customer(request('GET', `/api/v1/customers/${customerA}`, { key: librariesKey }), ctx(customerA)),
      200,
    )
    expect(customer.data).toMatchObject({ id: customerA, name: `${marker}-CustA` })
    await call('GET /customers/{id}（不存在）', () => getV1Customer(request('GET', `/api/v1/customers/${randomUUID()}`, { key: librariesKey }), ctx(randomUUID())), 404)
  })


  it('物料库成员、修订与导出，客户写入与项目：每个操作的成功码与几类失败', async () => {
    // 作用域不对：只有 boms:read 的密钥用这些接口是 403
    await call('POST /customers（缺 customers:write）', () => postV1Customer(request('POST', '/api/v1/customers', { json: { name: `${marker}-no` }, key: readOnlyKey })), 403)
    await call('GET /projects（缺 projects:read）', () => getV1Projects(request('GET', '/api/v1/projects', { key: readOnlyKey })), 403)

    // 建一个私有库（清单第 206 节的操作），再按第 207 节的操作核对成员、修订与导出
    const library = await jsonOf<{ data: { id: string } }>(
      'POST /material-libraries（第 207 节用）',
      () => postV1MaterialLibraries(request('POST', '/api/v1/material-libraries', { json: { name: `${marker}-lib-share` }, key: librariesKey })),
      201,
    )
    const libraryId = library.data.id
    created.libraries.push(libraryId)

    // 成员：列清单 → 空；加成员 → 改角色 → 列表里有；移出；不是成员 422
    const emptyMembers = await jsonOf<{ data: unknown[] }>(
      'GET /material-libraries/{id}/members',
      () => getV1MaterialLibraryMembers(request('GET', `/api/v1/material-libraries/${libraryId}/members`, { key: librariesKey }), ctx(libraryId)),
      200,
    )
    expect(emptyMembers.data).toEqual([])
    const memberUser = await payload.create({
      collection: 'users',
      data: { email: `${marker}-libmember@autobom.test`, password: 'TestPassword123!', role: await roleId(payload, 'user'), status: 'active', _verified: true },
      overrideAccess: true,
    })
    created.users.push(String(memberUser.id))
    const added = await jsonOf<{ data: { userId: string; role: string } }>(
      'POST /material-libraries/{id}/members',
      () =>
        postV1MaterialLibraryMember(
          request('POST', `/api/v1/material-libraries/${libraryId}/members`, { json: { userId: String(memberUser.id), role: 'viewer' }, key: librariesKey }),
          ctx(libraryId),
        ),
      200,
    )
    expect(added.data).toMatchObject({ userId: String(memberUser.id), role: 'viewer' })
    const changed = await jsonOf<{ data: { role: string } }>(
      'POST /material-libraries/{id}/members（改角色）',
      () =>
        postV1MaterialLibraryMember(
          request('POST', `/api/v1/material-libraries/${libraryId}/members`, { json: { email: `${marker}-libmember@autobom.test`, role: 'importer' }, key: librariesKey }),
          ctx(libraryId),
        ),
      200,
    )
    expect(changed.data.role).toBe('importer')
    await call(
      'POST /material-libraries/{id}/members（不给 email 与 userId）',
      () => postV1MaterialLibraryMember(request('POST', `/api/v1/material-libraries/${libraryId}/members`, { json: { role: 'viewer' }, key: librariesKey }), ctx(libraryId)),
      422,
    )
    const members = await jsonOf<{ data: Array<{ userId: string; role: string }> }>(
      'GET /material-libraries/{id}/members（有成员）',
      () => getV1MaterialLibraryMembers(request('GET', `/api/v1/material-libraries/${libraryId}/members`, { key: librariesKey }), ctx(libraryId)),
      200,
    )
    expect(members.data).toEqual([expect.objectContaining({ userId: String(memberUser.id), role: 'importer' })])
    const removedMember = await jsonOf<{ data: { userId: string; removed: boolean } }>(
      'DELETE /material-libraries/{id}/members',
      () =>
        deleteV1MaterialLibraryMember(
          request('DELETE', `/api/v1/material-libraries/${libraryId}/members`, { json: { userId: String(memberUser.id) }, key: librariesKey }),
          ctx(libraryId),
        ),
      200,
    )
    expect(removedMember.data).toEqual({ userId: String(memberUser.id), removed: true })
    await call(
      'DELETE /material-libraries/{id}/members（不是成员）',
      () =>
        deleteV1MaterialLibraryMember(
          request('DELETE', `/api/v1/material-libraries/${libraryId}/members`, { json: { userId: String(memberUser.id) }, key: librariesKey }),
          ctx(libraryId),
        ),
      422,
    )
    await call(
      'GET /material-libraries/{id}/members（不存在）',
      () => getV1MaterialLibraryMembers(request('GET', `/api/v1/material-libraries/${randomUUID()}/members`, { key: librariesKey }), ctx(randomUUID())),
      422,
    )

    // 修订：空库没有修订；准备第 1 版并把库写到第 2 版，再回滚到第 1 版（写成第 3 版）
    const revisionsEmpty = await jsonOf<{ data: unknown[] }>(
      'GET /material-libraries/{id}/revisions（空）',
      () => getV1MaterialLibraryRevisions(request('GET', `/api/v1/material-libraries/${libraryId}/revisions`, { key: librariesKey }), ctx(libraryId)),
      200,
    )
    expect(revisionsEmpty.data).toEqual([])
    await call(
      'POST /material-libraries/{id}/revisions（没有这个修订）',
      () => postV1MaterialLibraryRevision(request('POST', `/api/v1/material-libraries/${libraryId}/revisions`, { json: { revision: 1 }, key: librariesKey }), ctx(libraryId)),
      422,
    )
    const pool = getDbPool()
    await pool.query('UPDATE material_libraries SET revision = 2 WHERE id = $1::uuid', [libraryId])
    await pool.query(
      `INSERT INTO material_library_revisions (id, library_id, revision, kind, summary, snapshot, source_hash, source_filename, created_at, updated_at)
       VALUES (gen_random_uuid(), $1::uuid, 1, 'import', '{"baseline":true,"total":0,"added":0,"changed":0,"unchanged":0,"removed":0,"changes":{"added":[],"changed":[],"removed":[]}}'::jsonb, '{"materials":[],"parameters":[],"aliases":[]}'::jsonb, $2, $3, now(), now())`,
      [libraryId, marker, `${marker}.xlsx`],
    )
    const revisions = await jsonOf<{ data: Array<{ revision: number; kind: string }> }>(
      'GET /material-libraries/{id}/revisions',
      () => getV1MaterialLibraryRevisions(request('GET', `/api/v1/material-libraries/${libraryId}/revisions`, { key: librariesKey }), ctx(libraryId)),
      200,
    )
    expect(revisions.data).toEqual([expect.objectContaining({ revision: 1, kind: 'import' })])
    const restored = await jsonOf<{ data: { revision: number; restoredFrom: number; summary: { total: number } } }>(
      'POST /material-libraries/{id}/revisions',
      () => postV1MaterialLibraryRevision(request('POST', `/api/v1/material-libraries/${libraryId}/revisions`, { json: { revision: 1 }, key: librariesKey }), ctx(libraryId)),
      200,
    )
    expect(restored.data).toMatchObject({ revision: 3, restoredFrom: 1, summary: { total: 0 } })
    await call(
      'POST /material-libraries/{id}/revisions（当前修订）',
      () => postV1MaterialLibraryRevision(request('POST', `/api/v1/material-libraries/${libraryId}/revisions`, { json: { revision: 3 }, key: librariesKey }), ctx(libraryId)),
      422,
    )

    // 导出：回 xlsx 附件；不存在 422
    const exportRes = await getV1MaterialLibraryExport(request('GET', `/api/v1/material-libraries/${libraryId}/export`, { key: librariesKey }), ctx(libraryId))
    expect(exportRes.status).toBe(200)
    expect(exportRes.headers.get('content-type')).toContain('spreadsheetml')
    expect((await exportRes.arrayBuffer()).byteLength).toBeGreaterThan(100)
    await call(
      'GET /material-libraries/{id}/export（不存在）',
      () => getV1MaterialLibraryExport(request('GET', `/api/v1/material-libraries/${randomUUID()}/export`, { key: librariesKey }), ctx(randomUUID())),
      422,
    )

    // 客户：新建 → 201；重名 422；修改 → 200；不存在 404；编码未给时按名称生成也能用
    const newCustomer = await jsonOf<{ data: { id: string; name: string; code: string; status: string } }>(
      'POST /customers',
      () => postV1Customer(request('POST', '/api/v1/customers', { json: { name: `${marker}-V1Cust`, code: `${marker}-V1`, aliases: ['别名甲'] }, key: librariesKey })),
      201,
    )
    const newCustomerId = newCustomer.data.id
    created.customers.push(newCustomerId)
    expect(newCustomer.data).toMatchObject({ name: `${marker}-V1Cust`, code: `${marker}-V1`, status: 'active' })
    await call(
      'POST /customers（重名）',
      () => postV1Customer(request('POST', '/api/v1/customers', { json: { name: `${marker}-v1cust` }, key: librariesKey })),
      422,
    )
    await call(
      'POST /customers（缺 name）',
      () => postV1Customer(request('POST', '/api/v1/customers', { json: { status: 'active' }, key: librariesKey })),
      422,
    )
    const patchedCustomer = await jsonOf<{ data: { name: string; notes?: string } }>(
      'PATCH /customers/{id}',
      () => patchV1Customer(request('PATCH', `/api/v1/customers/${newCustomerId}`, { json: { name: `${marker}-V1Cust2`, notes: '改过' }, key: librariesKey }), ctx(newCustomerId)),
      200,
    )
    expect(patchedCustomer.data.name).toBe(`${marker}-V1Cust2`)
    await call(
      'PATCH /customers/{id}（不存在）',
      () => patchV1Customer(request('PATCH', `/api/v1/customers/${randomUUID()}`, { json: { notes: 'x' }, key: librariesKey }), ctx(randomUUID())),
      404,
    )

    // 项目：新建 → 201；列表里有它；缺字段 / 客户不存在 422
    const project = await jsonOf<{ data: { id: string; name: string; code: string; customerId: string; status: string } }>(
      'POST /projects',
      () => postV1Projects(request('POST', '/api/v1/projects', { json: { name: `${marker}-proj`, customerId: customerA }, key: librariesKey })),
      201,
    )
    const projectId = project.data.id
    created.projects.push(projectId)
    expect(project.data).toMatchObject({ name: `${marker}-proj`, customerId: customerA, status: 'active' })
    expect(project.data.code.length).toBeGreaterThan(0)
    const projects = await jsonOf<{ data: Array<{ id: string }> }>(
      'GET /projects',
      () => getV1Projects(request('GET', `/api/v1/projects?customerId=${customerA}&q=${marker}`, { key: librariesKey })),
      200,
    )
    expect(projects.data.map((item) => item.id)).toContain(projectId)
    await call(
      'POST /projects（缺 customerId）',
      () => postV1Projects(request('POST', '/api/v1/projects', { json: { name: 'x' }, key: librariesKey })),
      422,
    )
    await call(
      'POST /projects（客户不存在）',
      () => postV1Projects(request('POST', '/api/v1/projects', { json: { name: 'x', customerId: randomUUID() }, key: librariesKey })),
      422,
    )
  })

  it('每个操作的成功码', async () => {
    const list = await jsonOf<{ data: Array<{ id: string }> }>('GET /boms', () => getV1Boms(request('GET', `/api/v1/boms?customerId=${customerA}`, { key })), 200)
    expect(list.data.map((bom: { id: string }) => bom.id)).toEqual(expect.arrayContaining([bomA1, bomA2]))

    const detail = await jsonOf<{ data: { rows: Array<{ layer: string; layerNos: number[] }> } }>('GET /boms/{id}', () => getV1Bom(request('GET', `/api/v1/boms/${bomA1}`, { key }), ctx(bomA1)), 200)
    expect(detail.data.rows).toHaveLength(1)
    // 行带 layer 与 layerNos（清单第 193 节）：夹具的行没有写层，两个都是空的；?layer=none 取到它，?layer=1 一行都没有，分页按筛出来的行算
    expect(detail.data.rows[0]).toMatchObject({ layer: '', layerNos: [] })
    const unlabelled = await jsonOf<{ data: { rows: unknown[] }; pagination: { totalDocs: number } }>(
      'GET /boms/{id}?layer=none',
      () => getV1Bom(request('GET', `/api/v1/boms/${bomA1}?layer=none`, { key }), ctx(bomA1)),
      200,
    )
    expect(unlabelled.data.rows).toHaveLength(1)
    expect(unlabelled.pagination.totalDocs).toBe(1)
    const firstLayer = await jsonOf<{ data: { rows: unknown[] }; pagination: { totalDocs: number; totalPages: number } }>(
      'GET /boms/{id}?layer=1',
      () => getV1Bom(request('GET', `/api/v1/boms/${bomA1}?layer=1`, { key }), ctx(bomA1)),
      200,
    )
    expect(firstLayer.data.rows).toHaveLength(0)
    expect(firstLayer.pagination).toMatchObject({ totalDocs: 0, totalPages: 1 })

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

  // 换版对比与取舍（清单第 192 节）：旧版 A1（C1 有人工结论）对上新版 A2（C1 未变化、另有一行新增的 R9）
  it('换版对比与取舍：每个操作的成功码', async () => {
    type Row = { rowKey: string; kind: string }
    // 对比是只读的：不建对比记录，每一行带着之后取舍用的 rowKey
    const compared = await jsonOf<{ data: { summary: { unchanged: number; added: number }; rows: Row[] } }>(
      'GET /boms/compare',
      () => getV1Compare(request('GET', `/api/v1/boms/compare?baseBomId=${bomA1}&targetBomId=${bomA2}`, { key: wideKey })),
      200,
    )
    expect(compared.data.summary).toMatchObject({ unchanged: 1, added: 1 })
    expect(compared.data.rows.find((row) => row.kind === 'added')?.rowKey).toBe(addedRowId)
    expect(compared.data.rows.find((row) => row.kind === 'unchanged')?.rowKey).toBe(targetKeptRowId)
    await jsonOf('GET /boms/compare/sessions', () => getV1CompareSessions(request('GET', '/api/v1/boms/compare/sessions', { key: wideKey })), 200)

    // 整批沿用：旧版 C1 的结论沿到新版的同一行，连这一对版本的对比记录一起回（没有记录就建）
    const carried = await jsonOf<{ data: { carryOver: { carriedCount: number; carriedRowIds: string[]; subBomReferences: unknown }; session: { id: string } | null } }>(
      'POST /boms/{id}/carry-over',
      () => postV1CarryOver(request('POST', `/api/v1/boms/${bomA2}/carry-over`, { json: { baseBomId: bomA1 }, key: wideKey }), ctx(bomA2)),
      200,
    )
    expect(carried.data.carryOver.carriedCount).toBe(1)
    expect(carried.data.carryOver.carriedRowIds).toEqual([targetKeptRowId])
    expect(carried.data.carryOver.subBomReferences).toEqual({ carried: [], notCarried: [], failed: false })
    expect(carried.data.session?.id).toBeTruthy()
    firstSessionId = String(carried.data.session?.id)
    created.sessions.push(firstSessionId)
    // 重放：新版这一行已经有了结论，不再沿用、结论不重复写；这一对版本进行中的记录还是那一条
    const replayed = await jsonOf<{ data: { carryOver: { carriedCount: number; skippedCount: number }; session: { id: string } | null } }>(
      'POST /boms/{id}/carry-over（重放）',
      () => postV1CarryOver(request('POST', `/api/v1/boms/${bomA2}/carry-over`, { json: { baseBomId: bomA1 }, key: wideKey }), ctx(bomA2)),
      200,
    )
    expect(replayed.data.carryOver).toMatchObject({ carriedCount: 0, skippedCount: 1 })
    expect(replayed.data.session?.id).toBe(firstSessionId)

    // 建记录：这一对版本进行中的那一条已经有了（沿用时建的），回它、不另建；连此刻的报告一起回
    const opened = await jsonOf<{ data: { session: { id: string }; report: { rows: Row[] } } }>(
      'POST /boms/compare/sessions',
      () => postV1CompareSessions(request('POST', '/api/v1/boms/compare/sessions', { json: { baseBomId: bomA1, targetBomId: bomA2 }, key: wideKey })),
      200,
    )
    expect(opened.data.session.id).toBe(firstSessionId)
    expect(opened.data.report.rows.map((row) => row.rowKey)).toEqual(expect.arrayContaining([addedRowId, targetKeptRowId]))

    // 方向反过来的另一对版本（新版当旧版）另有一份记录：列表不筛时两份都在，按哪一对版本筛时只留属于这一对的
    const otherPair = await jsonOf<{ data: { session: { id: string } } }>(
      'POST /boms/compare/sessions（另一对版本）',
      () => postV1CompareSessions(request('POST', '/api/v1/boms/compare/sessions', { json: { baseBomId: bomA2, targetBomId: bomA1 }, key: wideKey })),
      200,
    )
    expect(otherPair.data.session.id).not.toBe(firstSessionId)
    otherPairSessionId = String(otherPair.data.session.id)
    created.sessions.push(otherPairSessionId)
    const all = await jsonOf<{ data: Array<{ id: string; baseBomId: string; targetBomId: string }> }>(
      'GET /boms/compare/sessions（不筛）',
      () => getV1CompareSessions(request('GET', '/api/v1/boms/compare/sessions?limit=100', { key: wideKey })),
      200,
    )
    expect(all.data.map((item) => item.id)).toEqual(expect.arrayContaining([firstSessionId, otherPairSessionId]))
    expect(all.data.find((item) => item.id === otherPairSessionId)).toMatchObject({ baseBomId: bomA2, targetBomId: bomA1 })
    expect(all.data.find((item) => item.id === firstSessionId)).toMatchObject({ baseBomId: bomA1, targetBomId: bomA2 })

    const listed = await jsonOf<{ data: Array<{ id: string }>; pagination: { limit: number; totalDocs: number } }>(
      'GET /boms/compare/sessions（筛这一对版本）',
      () => getV1CompareSessions(request('GET', `/api/v1/boms/compare/sessions?baseBomId=${bomA1}&targetBomId=${bomA2}&limit=5`, { key: wideKey })),
      200,
    )
    expect(listed.data.map((item) => item.id)).toEqual([firstSessionId])
    expect(listed.pagination).toMatchObject({ limit: 5, totalDocs: 1 })
    const byBase = await jsonOf<{ data: Array<{ id: string }> }>(
      'GET /boms/compare/sessions（只按旧版筛）',
      () => getV1CompareSessions(request('GET', `/api/v1/boms/compare/sessions?baseBomId=${bomA2}`, { key: wideKey })),
      200,
    )
    expect(byBase.data.map((item) => item.id)).toEqual([otherPairSessionId])

    const detail = await jsonOf<{ data: { toDecide: number; decided: number } }>(
      'GET /boms/compare/sessions/{id}',
      () => getV1CompareSession(request('GET', `/api/v1/boms/compare/sessions/${firstSessionId}`, { key: wideKey }), ctx(firstSessionId)),
      200,
    )
    expect(detail.data).toMatchObject({ toDecide: 1, decided: 0 })

    // 逐行取舍：新增的行 R9「确认更改」= 确认它排第一的候选，取舍上带着结论的批次号
    const decided = await jsonOf<{ data: { decided: number; decisions: Record<string, { id: string; reviewBatchId: string; reviewAction: string }> } }>(
      'POST /boms/compare/sessions/{id}/decisions',
      () => postV1CompareDecision(request('POST', `/api/v1/boms/compare/sessions/${firstSessionId}/decisions`, { json: { rowKey: addedRowId, choice: 'accept' }, key: wideKey }), ctx(firstSessionId)),
      200,
    )
    expect(decided.data.decided).toBe(1)
    expect(decided.data.decisions[addedRowId]?.reviewAction).toBe('confirm_candidate')
    expect(decided.data.decisions[addedRowId]?.reviewBatchId).not.toBe('')
    firstDecisionId = String(decided.data.decisions[addedRowId]?.id)

    const finalized = await jsonOf<{ data: { status: string } }>(
      'POST /boms/compare/sessions/{id}/finalize',
      () => postV1CompareFinalize(request('POST', `/api/v1/boms/compare/sessions/${firstSessionId}/finalize`, { key: wideKey }), ctx(firstSessionId)),
      200,
    )
    expect(finalized.data.status).toBe('finalized')

    // 定稿之后这一对版本可以再记一份。新版 R9 已经有了结论：同向再点一次只记一笔，这一笔可以撤销
    const second = await jsonOf<{ data: { session: { id: string; status: string } } }>(
      'POST /boms/compare/sessions（再记一份）',
      () => postV1CompareSessions(request('POST', '/api/v1/boms/compare/sessions', { json: { baseBomId: bomA1, targetBomId: bomA2 }, key: wideKey })), 200)
    expect(second.data.session.id).not.toBe(firstSessionId)
    secondSessionId = String(second.data.session.id)
    created.sessions.push(secondSessionId)
    const again = await jsonOf<{ data: { decisions: Record<string, { id: string; reviewBatchId: string }> } }>(
      'POST /boms/compare/sessions/{id}/decisions（同向再点一次）',
      () => postV1CompareDecision(request('POST', `/api/v1/boms/compare/sessions/${secondSessionId}/decisions`, { json: { rowKey: addedRowId, choice: 'accept' }, key: wideKey }), ctx(secondSessionId)),
      200,
    )
    const againDecision = again.data.decisions[addedRowId]
    expect(againDecision?.id).toBeTruthy()
    expect(againDecision?.reviewBatchId).toBe('')
    const reverted = await jsonOf<{ data: { decided: number; history: Array<{ choice: string }> } }>(
      'DELETE /boms/compare/sessions/{id}/decisions/{decisionId}',
      () => deleteV1CompareDecision(request('DELETE', `/api/v1/boms/compare/sessions/${secondSessionId}/decisions/${againDecision?.id}`, { key: wideKey }), ctx2(secondSessionId, String(againDecision?.id))),
      200,
    )
    expect(reverted.data.decided).toBe(0)
    expect(reverted.data.history[0]?.choice).toBe('revert')
  }, 120_000)

  it('换版对比与取舍：接口自己会回的失败码与作用域', async () => {
    const missing = randomUUID()
    const wide = { key: wideKey }

    await jsonOf('GET /boms/compare（缺参数）', () => getV1Compare(request('GET', '/api/v1/boms/compare', wide)), 422)
    await jsonOf('GET /boms/compare（同一份 BOM）', () => getV1Compare(request('GET', `/api/v1/boms/compare?baseBomId=${bomA1}&targetBomId=${bomA1}`, wide)), 422)
    await jsonOf('GET /boms/compare（不是同一个客户）', () => getV1Compare(request('GET', `/api/v1/boms/compare?baseBomId=${bomA1}&targetBomId=${bomB}`, wide)), 422)
    await jsonOf('GET /boms/compare（BOM 不存在）', () => getV1Compare(request('GET', `/api/v1/boms/compare?baseBomId=${missing}&targetBomId=${bomA2}`, wide)), 404)
    // 编号不是 UUID：查库会报错，服务把它当成不存在
    await jsonOf('GET /boms/compare（BOM 的编号格式不对）', () => getV1Compare(request('GET', `/api/v1/boms/compare?baseBomId=abc&targetBomId=${bomA2}`, wide)), 404)
    // 密钥限定在客户 A 时看不到客户 B 的 BOM：按不存在回
    await jsonOf('GET /boms/compare（目标 BOM 不在范围内）', () => getV1Compare(request('GET', `/api/v1/boms/compare?baseBomId=${bomA1}&targetBomId=${bomB}`, { key })), 404)

    await jsonOf('GET /boms/compare/sessions（kind 不认识）', () => getV1CompareSessions(request('GET', '/api/v1/boms/compare/sessions?kind=nope', wide)), 422)
    await jsonOf('GET /boms/compare/sessions（baseBomId 格式不对）', () => getV1CompareSessions(request('GET', '/api/v1/boms/compare/sessions?baseBomId=abc', wide)), 422)
    await jsonOf('GET /boms/compare/sessions（每页条数超过 100）', () => getV1CompareSessions(request('GET', '/api/v1/boms/compare/sessions?limit=101', wide)), 422)
    await jsonOf('GET /boms/compare/sessions（页码是 0）', () => getV1CompareSessions(request('GET', '/api/v1/boms/compare/sessions?page=0', wide)), 422)

    await jsonOf(
      'POST /boms/compare/sessions（请求体不是 JSON）',
      () => postV1CompareSessions(request('POST', '/api/v1/boms/compare/sessions', { raw: '{not json', ...wide })),
      400,
    )
    await jsonOf(
      'POST /boms/compare/sessions（缺 targetBomId）',
      () => postV1CompareSessions(request('POST', '/api/v1/boms/compare/sessions', { json: { baseBomId: bomA1 }, ...wide })),
      422,
    )
    await jsonOf(
      'POST /boms/compare/sessions（BOM 不存在）',
      () => postV1CompareSessions(request('POST', '/api/v1/boms/compare/sessions', { json: { baseBomId: bomA1, targetBomId: missing }, ...wide })),
      404,
    )

    await jsonOf('GET /boms/compare/sessions/{id}（不存在）', () => getV1CompareSession(request('GET', `/api/v1/boms/compare/sessions/${missing}`, wide), ctx(missing)), 404)
    await jsonOf('GET /boms/compare/sessions/{id}（编号格式不对）', () => getV1CompareSession(request('GET', '/api/v1/boms/compare/sessions/abc', wide), ctx('abc')), 404)
    await jsonOf(
      'POST /boms/compare/sessions/{id}/decisions（记录的编号格式不对）',
      () => postV1CompareDecision(request('POST', '/api/v1/boms/compare/sessions/abc/decisions', { json: { rowKey: 'x', choice: 'keep' }, ...wide }), ctx('abc')),
      404,
    )

    await jsonOf(
      'POST /boms/compare/sessions/{id}/decisions（记录不存在）',
      () => postV1CompareDecision(request('POST', `/api/v1/boms/compare/sessions/${missing}/decisions`, { json: { rowKey: addedRowId, choice: 'keep' }, ...wide }), ctx(missing)),
      404,
    )
    await jsonOf(
      'POST /boms/compare/sessions/{id}/decisions（choice 不认识）',
      () => postV1CompareDecision(request('POST', `/api/v1/boms/compare/sessions/${secondSessionId}/decisions`, { json: { rowKey: addedRowId, choice: 'nope' }, ...wide }), ctx(secondSessionId)),
      422,
    )
    // 未变化的行不用人定
    await jsonOf(
      'POST /boms/compare/sessions/{id}/decisions（这一行不需要取舍）',
      () => postV1CompareDecision(request('POST', `/api/v1/boms/compare/sessions/${secondSessionId}/decisions`, { json: { rowKey: targetKeptRowId, choice: 'accept' }, ...wide }), ctx(secondSessionId)),
      422,
    )

    await jsonOf(
      'DELETE /boms/compare/sessions/{id}/decisions/{decisionId}（记录不存在）',
      () => {
        const decisionId = randomUUID()
        return deleteV1CompareDecision(request('DELETE', `/api/v1/boms/compare/sessions/${missing}/decisions/${decisionId}`, wide), ctx2(missing, decisionId))
      },
      404,
    )
    await jsonOf(
      'DELETE /boms/compare/sessions/{id}/decisions/{decisionId}（已定稿的记录）',
      () => deleteV1CompareDecision(request('DELETE', `/api/v1/boms/compare/sessions/${firstSessionId}/decisions/${firstDecisionId}`, wide), ctx2(firstSessionId, firstDecisionId)),
      422,
    )

    await jsonOf(
      'POST /boms/compare/sessions/{id}/finalize（记录不存在）',
      () => postV1CompareFinalize(request('POST', `/api/v1/boms/compare/sessions/${missing}/finalize`, wide), ctx(missing)),
      404,
    )
    await jsonOf(
      'POST /boms/compare/sessions/{id}/finalize（已定稿）',
      () => postV1CompareFinalize(request('POST', `/api/v1/boms/compare/sessions/${firstSessionId}/finalize`, wide), ctx(firstSessionId)),
      422,
    )
    await jsonOf(
      'POST /boms/compare/sessions/{id}/finalize（还有没定的行）',
      () => postV1CompareFinalize(request('POST', `/api/v1/boms/compare/sessions/${secondSessionId}/finalize`, wide), ctx(secondSessionId)),
      422,
    )

    await jsonOf(
      'POST /boms/{id}/carry-over（请求体不是 JSON）',
      () => postV1CarryOver(request('POST', `/api/v1/boms/${bomA2}/carry-over`, { raw: '{not json', ...wide }), ctx(bomA2)),
      400,
    )
    await jsonOf('POST /boms/{id}/carry-over（缺 baseBomId）', () => postV1CarryOver(request('POST', `/api/v1/boms/${bomA2}/carry-over`, { json: {}, ...wide }), ctx(bomA2)), 422)
    await jsonOf(
      'POST /boms/{id}/carry-over（同一份 BOM）',
      () => postV1CarryOver(request('POST', `/api/v1/boms/${bomA1}/carry-over`, { json: { baseBomId: bomA1 }, ...wide }), ctx(bomA1)),
      422,
    )
    await jsonOf(
      'POST /boms/{id}/carry-over（新版 BOM 不存在）',
      () => postV1CarryOver(request('POST', `/api/v1/boms/${missing}/carry-over`, { json: { baseBomId: bomA1 }, ...wide }), ctx(missing)),
      404,
    )
    await jsonOf(
      'POST /boms/{id}/carry-over（新版 BOM 的编号格式不对）',
      () => postV1CarryOver(request('POST', '/api/v1/boms/abc/carry-over', { json: { baseBomId: bomA1 }, ...wide }), ctx('abc')),
      404,
    )

    // 作用域：只读的密钥调不了取舍类的五个接口（它看得了对比与记录）
    await jsonOf('GET /boms/compare（只读密钥）', () => getV1Compare(request('GET', `/api/v1/boms/compare?baseBomId=${bomA1}&targetBomId=${bomA2}`, { key: readOnlyKey })), 200)
    await jsonOf('GET /boms/compare/sessions（只读密钥）', () => getV1CompareSessions(request('GET', '/api/v1/boms/compare/sessions', { key: readOnlyKey })), 200)
    await jsonOf(
      'GET /boms/compare/sessions/{id}（只读密钥）',
      () => getV1CompareSession(request('GET', `/api/v1/boms/compare/sessions/${firstSessionId}`, { key: readOnlyKey }), ctx(firstSessionId)),
      200,
    )
    const denied: Array<[string, () => Promise<Response>]> = [
      [
        'POST /boms/{id}/carry-over',
        () => postV1CarryOver(request('POST', `/api/v1/boms/${bomA2}/carry-over`, { json: { baseBomId: bomA1 }, key: readOnlyKey }), ctx(bomA2)),
      ],
      [
        'POST /boms/compare/sessions',
        () => postV1CompareSessions(request('POST', '/api/v1/boms/compare/sessions', { json: { baseBomId: bomA1, targetBomId: bomA2 }, key: readOnlyKey })),
      ],
      [
        'POST /boms/compare/sessions/{id}/decisions',
        () => postV1CompareDecision(request('POST', `/api/v1/boms/compare/sessions/${secondSessionId}/decisions`, { json: { rowKey: addedRowId, choice: 'accept' }, key: readOnlyKey }), ctx(secondSessionId)),
      ],
      [
        'DELETE /boms/compare/sessions/{id}/decisions/{decisionId}',
        () => deleteV1CompareDecision(request('DELETE', `/api/v1/boms/compare/sessions/${secondSessionId}/decisions/${firstDecisionId}`, { key: readOnlyKey }), ctx2(secondSessionId, firstDecisionId)),
      ],
      [
        'POST /boms/compare/sessions/{id}/finalize',
        () => postV1CompareFinalize(request('POST', `/api/v1/boms/compare/sessions/${secondSessionId}/finalize`, { key: readOnlyKey }), ctx(secondSessionId)),
      ],
    ]
    for (const [shown, run] of denied) {
      const body = await jsonOf<{ message: string }>(`${shown}（只读密钥）`, run, 403)
      expect(body.message, shown).toContain('reviews:write')
    }
  }, 120_000)

  it('接口自己会回的失败码', async () => {
    // GET /boms：status 是枚举
    const badStatus = await jsonOf<{ details: { fieldErrors: { status: string[] } } }>('GET /boms?status=bogus', () => getV1Boms(request('GET', '/api/v1/boms?status=bogus', { key })), 422)
    expect(badStatus.details.fieldErrors.status[0]).toContain('uploaded')
    expect(badStatus.details.fieldErrors.status[0]).toContain('failed')
    await jsonOf('GET /boms?status=completed', () => getV1Boms(request('GET', '/api/v1/boms?status=completed', { key })), 200)

    await jsonOf('GET /boms/{id}（不存在）', () => getV1Bom(request('GET', `/api/v1/boms/${randomUUID()}`, { key }), ctx(randomUUID())), 404)
    await jsonOf('GET /boms/{id}（不是 UUID）', () => getV1Bom(request('GET', '/api/v1/boms/not-a-uuid', { key }), ctx('not-a-uuid')), 404)
    // 按贴装层取行：layer 给了却认不出（清单第 193 节）
    await jsonOf('GET /boms/{id}（layer 认不出）', () => getV1Bom(request('GET', `/api/v1/boms/${bomA1}?layer=top`, { key }), ctx(bomA1)), 422)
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
