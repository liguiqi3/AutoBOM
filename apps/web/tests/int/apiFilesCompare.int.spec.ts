// @vitest-environment node
import { randomBytes, randomUUID } from 'node:crypto'
import ExcelJS from 'exceljs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { GET as getV1Files } from '@/app/api/v1/files/route'
import { DELETE as deleteV1File, GET as getV1File } from '@/app/api/v1/files/[id]/route'
import { GET as getV1FileDownload } from '@/app/api/v1/files/[id]/download/route'
import { POST as postV1CompareDecision } from '@/app/api/v1/boms/compare/sessions/[id]/decisions/route'
import { POST as postV1RevokeBatch } from '@/app/api/v1/boms/compare/sessions/[id]/decisions/revoke-batch/route'
import { GET as getV1CompareSessionExport } from '@/app/api/v1/boms/compare/sessions/[id]/export/route'
import { POST as postV1CompareFiles } from '@/app/api/v1/boms/compare/files/route'
import { getDbPool } from '@/lib/db/pool'
import { buildOpenApiSpec } from '@/lib/openapi/spec'
import { getPayloadClient } from '@/lib/payload'
import { deleteObject, putObject } from '@/lib/storage/objectStorage'
import { resetMemoryRateLimits } from '@/lib/security/rateLimit'
import { createApiKey, type ApiKeyScope } from '@/modules/platform'
import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'

// 文件管理与对比的两个缺口（清单第 194 节）的契约用例：每个操作至少一条成功 + 一条拒绝。
//   文件管理  GET /files、GET /files/{id}、GET /files/{id}/download、DELETE /files/{id}
//   对比      POST /boms/compare/files（JSON、save=1 与 xlsx）、GET /boms/compare/sessions/{id}/export、
//             POST /boms/compare/sessions/{id}/decisions/revoke-batch
// 与 openApiContract.int.spec.ts 的分工：那一份对着 OpenAPI 逐个核对状态码（不带凭据的清单直接取自规范），
// 这一份专门核对新操作的行为口径——可见范围（客户范围之外按 404）、被引用的删除（422，原因带条数）、
// 保存对比记录（save=1 时两个文件进对象存储并登记进文件库）、还有没定的差异时导出（422）、
// 按批撤销（只追加：第二批 422）。用例自建的记录全部按 ID 清理
describe('文件管理与对比的两个缺口：可见范围、删除守卫与按批撤销', () => {
  const marker = `apifiles-${randomBytes(3).toString('hex')}`
  const created = {
    users: [] as string[],
    customers: [] as string[],
    apiKeys: [] as string[],
    stored: [] as string[],
    bomFiles: [] as string[],
    sessions: [] as string[],
  }
  let payload: Awaited<ReturnType<typeof getPayloadClient>>
  let key = ''
  let limitedKey = ''
  let readOnlyKey = ''
  let noDeliveriesKey = ''
  let narrowKey = ''
  let customerA = ''
  let customerB = ''
  let adminId = ''
  let otherId = ''
  let storedA = ''
  let storedB = ''
  let bomA1 = ''
  let orphanStored = ''
  let filesSessionId = ''
  let changedRowKey = ''
  let xlsxBuf = Buffer.alloc(0)
  // 右侧（新版）的字节：同一行里描述变了，对比出来是一条 changed
  let xlsxRightBuf = Buffer.alloc(0)

  const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
  const request = (method: 'GET' | 'POST' | 'DELETE', path: string, options: { body?: BodyInit | null; json?: unknown; raw?: string; key?: string } = {}) => {
    const headers: Record<string, string> = {}
    let body = options.body ?? null
    if (options.json !== undefined || options.raw !== undefined) {
      headers['Content-Type'] = 'application/json'
      body = options.raw ?? JSON.stringify(options.json)
    }
    if (options.key) headers.Authorization = `Bearer ${options.key}`
    return new Request(`http://localhost${path}`, { method, headers, body })
  }
  const call = async (label: string, run: () => Promise<Response>, expected: number): Promise<string> => {
    const res = await run()
    const text = await res.text()
    expect(res.status, `${label} → ${text.slice(0, 300)}`).toBe(expected)
    return text
  }
  const jsonOf = async <T extends object = Record<string, unknown>>(label: string, run: () => Promise<Response>, expected: number): Promise<T> =>
    JSON.parse(await call(label, run, expected)) as T
  const xlsxForm = (leftName: string, rightName: string, extra: Record<string, string> = {}) => {
    const form = new FormData()
    form.append('left', new File([xlsxBuf], leftName, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
    form.append('right', new File([xlsxRightBuf], rightName, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
    for (const [field, value] of Object.entries(extra)) form.append(field, value)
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
    const custB = await payload.create({
      collection: 'customers',
      data: { name: `${marker}-CustB`, code: `${marker}-CB`, status: 'active' },
      overrideAccess: true,
    })
    customerA = String(custA.id)
    customerB = String(custB.id)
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
    adminId = String(admin.id)
    created.users.push(adminId)
    // 另一个上传人：客户 B 的文件由它上传。「自己上传的放行」是可见范围的第三条路，
    // 两份文件同属一个账号时，限定客户 A 的密钥仍能凭这条路看到客户 B 的文件，「范围之外按 404」就不成立
    const other = await payload.create({
      collection: 'users',
      data: {
        email: `${marker}-other@autobom.test`,
        username: `${marker}_other`,
        password: 'TestPassword123!',
        role: await roleId(payload, 'admin'),
        status: 'active',
        _verified: true,
      },
      overrideAccess: true,
    })
    otherId = String(other.id)
    created.users.push(otherId)
    const actor = await payload.findByID({ collection: 'users', id: adminId, depth: 1, overrideAccess: true })
    const allScopes: ApiKeyScope[] = ['boms:read', 'boms:write', 'reviews:write', 'deliveries:write', 'files:write']
    // 全量密钥（不限客户）；限定客户 A 的密钥（看客户 B 按不存在回）；只读密钥（删文件、取舍类都该被拒）；
    // 只有物料作用域的密钥（连清单都看不了，回 403）
    const mk = async (name: string, scopes: ApiKeyScope[], allowedCustomers?: string[]) => {
      const createdKey = await createApiKey(payload, {
        name: `${marker}-${name}`,
        scopes,
        ownerId: adminId,
        ...(allowedCustomers ? { allowedCustomers } : {}),
        rateLimitPerMinute: 10_000,
        actor: actor as never,
      })
      created.apiKeys.push(createdKey.id)
      return createdKey.plainTextKey
    }
    key = await mk('Full', allScopes)
    limitedKey = await mk('Limited', allScopes, [customerA])
    readOnlyKey = await mk('ReadOnly', ['boms:read'])
    // 有 boms:write 但缺 deliveries:write 的密钥：要 Excel 合并结果时点名缺的是后者
    noDeliveriesKey = await mk('NoDeliveries', ['boms:read', 'boms:write'])
    narrowKey = await mk('Narrow', ['materials:read'])

    // 对比用的两个文件：左侧一行 C1，右侧同一行的描述变了（一条 changed 差异）
    // 先备好字节：客户 A 存档文件的对象内容也用它（下载接口从对象存储读这份字节）
    const makeWorkbook = async (description: string) => {
      const workbook = new ExcelJS.Workbook()
      const sheet = workbook.addWorksheet('BOM')
      sheet.addRow(['位号', '制造商料号', '描述', '封装', '数量'])
      sheet.addRow(['C1', `${marker.toUpperCase()}-PN`, description, '0603', 2])
      return Buffer.from(await workbook.xlsx.writeBuffer())
    }
    xlsxBuf = await makeWorkbook('100nF 0603 旧')
    xlsxRightBuf = await makeWorkbook('100nF 0603 新')

    // 两份存档文件与两份 BOM：客户 A 一份（本账号上传，对象真的放进对象存储，下载才回得出正文）、
    // 客户 B 一份（另一个账号上传，客户范围之外的按 404）
    const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    const makeStored = async (label: string, customer: string, uploadedBy: string, withObject?: boolean) => {
      const common = {
        filename: `${marker}-${label}.xlsx`,
        originalFilename: `${marker}-${label}.xlsx`,
        mimeType: XLSX_MIME,
        // stored-files 的 sourceType 在生成的类型里是枚举联合：字面量按 const 收窄，别让它拓宽成 string
        sourceType: 'bom' as const,
        uploadedBy,
      }
      const data = withObject
        ? await (async () => {
            // 对象真放进存储（本地回退或 S3，按环境），记录里存返回的键与哈希——下载按记录里的键读对象
            const stored = await putObject({ type: 'bom', originalFilename: common.originalFilename, buffer: xlsxBuf, contentType: XLSX_MIME })
            return { ...common, storageKey: stored.storageKey, bucket: stored.bucket, size: stored.size, sha256: stored.sha256 }
          })()
        : {
            ...common,
            storageKey: `raw/bom/test/${marker}-${label}.xlsx`,
            bucket: 'local',
            size: 100,
            sha256: `${marker}-${label}`.padEnd(64, '0'),
          }
      const stored = await payload.create({ collection: 'stored-files', data, overrideAccess: true })
      const id = String(stored.id)
      created.stored.push(id)
      const bom = await payload.create({
        collection: 'bom-files',
        data: { file: id, customer, versionLabel: `${marker}-${label}`, hash: `${marker}-${label}-hash`, parseStatus: 'completed', rowCount: 1 },
        overrideAccess: true,
      })
      created.bomFiles.push(String(bom.id))
      return id
    }
    storedA = await makeStored('A1', customerA, adminId, true)
    bomA1 = created.bomFiles[0]
    storedB = await makeStored('B1', customerB, otherId)
    // 没有任何引用的自传文件（上传人自己）：删除接口对它是放行的
    const orphan = await payload.create({
      collection: 'stored-files',
      data: {
        storageKey: `raw/bom/test/${marker}-orphan.xlsx`,
        filename: `${marker}-orphan.xlsx`,
        originalFilename: `${marker}-orphan.xlsx`,
        mimeType: XLSX_MIME,
        size: 10,
        sha256: `${marker}-orphan`.padEnd(64, '0'),
        bucket: 'local',
        sourceType: 'bom',
        uploadedBy: adminId,
      },
      overrideAccess: true,
    })
    orphanStored = String(orphan.id)
    created.stored.push(orphanStored)
  }, 60_000)

  afterAll(async () => {
    const client = await getDbPool().connect()
    try {
      await client.query('BEGIN')
      await lockTeardown(client)
      const uuids = async (sql: string, values: unknown[]) => (await client.query(sql, values)).rows.map((row: { id: string }) => row.id)
      const rows = await uuids('SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [created.bomFiles])
      // 对比记录引用的左右文件也一并在文件库删掉
      const fromSessions = await client.query<{ left_file_id: string | null; right_file_id: string | null }>(
        'SELECT left_file_id, right_file_id FROM compare_sessions WHERE id = ANY($1::uuid[])',
        [created.sessions],
      )
      for (const row of fromSessions.rows) {
        if (row.left_file_id) created.stored.push(row.left_file_id)
        if (row.right_file_id) created.stored.push(row.right_file_id)
      }
      const stored = [...new Set(created.stored)]
      const storedObjects = (await client.query('SELECT bucket, storage_key FROM stored_files WHERE id = ANY($1::uuid[])', [stored])).rows
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [
        created.users,
        [...created.bomFiles, ...created.sessions, ...stored],
      ])
      await client.query('DELETE FROM compare_decisions WHERE session_id = ANY($1::uuid[])', [created.sessions])
      await client.query('DELETE FROM compare_sessions WHERE id = ANY($1::uuid[])', [created.sessions])
      await client.query('DELETE FROM bom_row_reviews WHERE bom_row_id = ANY($1::uuid[])', [rows])
      await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [rows])
      await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [created.bomFiles])
      await client.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [stored])
      await client.query('DELETE FROM api_usage_daily WHERE key_id = ANY($1::uuid[])', [created.apiKeys])
      await client.query('DELETE FROM api_keys WHERE id = ANY($1::uuid[])', [created.apiKeys])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [created.users])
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

  it('不带凭据：新的七个操作都回 401，规范里要认证的操作与用例清单对得上', async () => {
    const anonymous: Array<[string, () => Promise<Response>]> = [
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
    ]
    // 这七个操作都要在规范里、且要认证（全量清单的对账在 openApiContract.int.spec.ts 那一份）
    const spec = buildOpenApiSpec() as { paths: Record<string, Record<string, { security?: unknown }>> }
    const secured = new Set(
      Object.entries(spec.paths).flatMap(([path, item]) =>
        Object.entries(item)
          .filter(([, operation]) => (operation as { security?: unknown }).security === undefined)
          .map(([method]) => `${method.toUpperCase()} ${path}`),
      ),
    )
    for (const [shown] of anonymous) expect(secured.has(shown), shown).toBe(true)
    for (const [shown, run] of anonymous) {
      const body = await jsonOf<{ success: boolean }>(`不带凭据 ${shown}`, run, 401)
      expect(body.success, shown).toBe(false)
    }
  }, 60_000)

  it('文件管理：清单、详情、下载与删除的可见范围与删除守卫', async () => {
    // 清单：BOM 的原始文件在（含客户 B 的，因为密钥不限客户），自传且没有引用的也在
    const listed = await jsonOf<{ data: Array<{ id: string; kind: string; status: string; customerId: string }> }>(
      'GET /files',
      () => getV1Files(request('GET', `/api/v1/files?limit=100`, { key })),
      200,
    )
    const byId = new Map(listed.data.map((item) => [item.id, item]))
    expect(byId.get(storedA)).toMatchObject({ kind: 'bom', status: 'referenced', customerId: customerA })
    expect(byId.get(storedB)).toMatchObject({ kind: 'bom', customerId: customerB })
    expect(byId.get(orphanStored)).toMatchObject({ kind: 'bom', status: 'unreferenced' })
    // 限定客户 A 的密钥看不到客户 B 的文件；按文件名搜得到、搜不到各核一遍
    const onlyA = await jsonOf<{ data: Array<{ id: string }> }>(
      'GET /files（限定客户 A）',
      () => getV1Files(request('GET', `/api/v1/files?limit=100`, { key: limitedKey })),
      200,
    )
    expect(onlyA.data.map((item) => item.id)).toContain(storedA)
    expect(onlyA.data.map((item) => item.id)).not.toContain(storedB)
    const searched = await jsonOf<{ data: Array<{ id: string }> }>(
      'GET /files?q=',
      () => getV1Files(request('GET', `/api/v1/files?q=${encodeURIComponent(`${marker}-A1`)}`, { key })),
      200,
    )
    expect(searched.data.map((item) => item.id)).toContain(storedA)

    // 详情：看得见的回元数据（带着引用它的 BOM），看不见的按 404（客户 A 之外的、不存在的、格式不对的都一样）
    const detail = await jsonOf<{ data: { id: string; references: { boms: Array<{ id: string }> } } }>(
      'GET /files/{id}',
      () => getV1File(request('GET', `/api/v1/files/${storedA}`, { key }), ctx(storedA)),
      200,
    )
    expect(detail.data.references.boms.map((bom) => bom.id)).toContain(bomA1)
    await jsonOf('GET /files/{id}（客户范围之外）', () => getV1File(request('GET', `/api/v1/files/${storedB}`, { key: limitedKey }), ctx(storedB)), 404)
    await jsonOf('GET /files/{id}（不存在）', () => getV1File(request('GET', `/api/v1/files/${randomUUID()}`, { key }), ctx(randomUUID())), 404)
    await jsonOf('GET /files/{id}（格式不对）', () => getV1File(request('GET', '/api/v1/files/not-a-uuid', { key }), ctx('not-a-uuid')), 404)

    // 下载：回得正文；看不见的按 404
    const download = await call('GET /files/{id}/download', () => getV1FileDownload(request('GET', `/api/v1/files/${storedA}/download`, { key }), ctx(storedA)), 200)
    expect(download.length).toBeGreaterThan(0)
    await jsonOf('GET /files/{id}/download（客户范围之外）', () => getV1FileDownload(request('GET', `/api/v1/files/${storedB}/download`, { key: limitedKey }), ctx(storedB)), 404)

    // 删除：被 BOM 引用的拒绝（422，原因带引用条数）；自传又没有引用的删得掉；删完再删是 404
    const refused = await jsonOf<{ message: string }>(
      'DELETE /files/{id}（被 BOM 引用）',
      () => deleteV1File(request('DELETE', `/api/v1/files/${storedA}`, { key }), ctx(storedA)),
      422,
    )
    expect(refused.message).toContain('1')
    await jsonOf('DELETE /files/{id}（客户范围之外）', () => deleteV1File(request('DELETE', `/api/v1/files/${storedB}`, { key: limitedKey }), ctx(storedB)), 404)
    const removed = await jsonOf<{ data: { id: string } }>(
      'DELETE /files/{id}（没有引用的自传文件）',
      () => deleteV1File(request('DELETE', `/api/v1/files/${orphanStored}`, { key }), ctx(orphanStored)),
      200,
    )
    expect(removed.data.id).toBe(orphanStored)
    await jsonOf('DELETE /files/{id}（已经删了）', () => deleteV1File(request('DELETE', `/api/v1/files/${orphanStored}`, { key }), ctx(orphanStored)), 404)

    // 作用域：清单/详情/下载要 boms:read，删除要 files:write，原因里点名缺的那一个
    const narrowList = await jsonOf<{ message: string }>('GET /files（只有物料作用域）', () => getV1Files(request('GET', '/api/v1/files', { key: narrowKey })), 403)
    expect(narrowList.message).toContain('boms:read')
    const narrowDelete = await jsonOf<{ message: string }>(
      'DELETE /files/{id}（缺 files:write）',
      () => deleteV1File(request('DELETE', `/api/v1/files/${storedA}`, { key: narrowKey }), ctx(storedA)),
      403,
    )
    expect(narrowDelete.message).toContain('files:write')

    // 查询参数的校验：kind 不认识、customerId 不是 UUID、page 是 0 都回 422
    await jsonOf('GET /files（kind 不认识）', () => getV1Files(request('GET', '/api/v1/files?kind=nope', { key })), 422)
    await jsonOf('GET /files（customerId 格式不对）', () => getV1Files(request('GET', '/api/v1/files?customerId=abc', { key })), 422)
    await jsonOf('GET /files（页码是 0）', () => getV1Files(request('GET', '/api/v1/files?page=0', { key })), 422)
  }, 120_000)

  it('两个文件的直接对比：JSON、save=1 建记录、Excel 与校验失败', async () => {
    // JSON：统计在 diff.summary，一条 changed 差异的键是右侧那一行
    const compared = await jsonOf<{ data: { diff: { summary: { changed: number }; entries: Array<{ kind: string; target: { rowId: string } | null }> }; sessionId?: string } }>(
      'POST /boms/compare/files（JSON）',
      () => postV1CompareFiles(request('POST', '/api/v1/boms/compare/files', { body: xlsxForm('old.xlsx', 'new.xlsx'), key })),
      200,
    )
    expect(compared.data.diff.summary.changed).toBe(1)
    expect(compared.data.sessionId).toBeUndefined()
    changedRowKey = compared.data.diff.entries.find((entry) => entry.kind === 'changed')?.target?.rowId ?? ''
    expect(changedRowKey).not.toBe('')

    // save=1：另建一条对比记录，左右文件进对象存储并登记进文件库（清单里 kind=compare 能看到）
    const saved = await jsonOf<{ data: { sessionId: string; session: { id: string; kind: string } } }>(
      'POST /boms/compare/files（save=1）',
      () => postV1CompareFiles(request('POST', '/api/v1/boms/compare/files', { body: xlsxForm('old.xlsx', 'new.xlsx', { save: '1' }), key })),
      200,
    )
    filesSessionId = saved.data.sessionId
    created.sessions.push(filesSessionId)
    expect(saved.data.session.kind).toBe('files')
    const sessionRow = (await payload.findByID({ collection: 'compare-sessions', id: filesSessionId, depth: 0, overrideAccess: true })) as unknown as {
      leftFile: unknown
      rightFile: unknown
    }
    const leftFileId = String(sessionRow.leftFile ?? '')
    const rightFileId = String(sessionRow.rightFile ?? '')
    expect(leftFileId).toBeTruthy()
    expect(rightFileId).toBeTruthy()
    created.stored.push(leftFileId, rightFileId)
    const comparedList = await jsonOf<{ data: Array<{ id: string; kind: string }> }>(
      'GET /files?kind=compare',
      () => getV1Files(request('GET', '/api/v1/files?kind=compare&limit=100', { key })),
      200,
    )
    expect(comparedList.data.map((item) => item.id)).toEqual(expect.arrayContaining([leftFileId, rightFileId]))
    expect(comparedList.data.every((item) => item.kind === 'compare')).toBe(true)

    // Excel：带全取舍回工作簿；还有没定的差异按 422 拒绝
    const excel = await call(
      'POST /boms/compare/files（xlsx）',
      () =>
        postV1CompareFiles(
          request('POST', '/api/v1/boms/compare/files?format=xlsx', { body: xlsxForm('old.xlsx', 'new.xlsx', { decisions: JSON.stringify({ [changedRowKey]: 'target' }) }), key }),
        ),
      200,
    )
    expect(excel.length).toBeGreaterThan(0)
    await jsonOf(
      'POST /boms/compare/files（xlsx，还有没定的差异）',
      () => postV1CompareFiles(request('POST', '/api/v1/boms/compare/files?format=xlsx', { body: xlsxForm('old.xlsx', 'new.xlsx'), key })),
      422,
    )

    // 校验失败：缺文件、不像 BOM（响应带 side）、请求体不是表单；缺作用域的 403 点名缺的那一个
    await jsonOf(
      'POST /boms/compare/files（缺 right）',
      () =>
        postV1CompareFiles(
          request('POST', '/api/v1/boms/compare/files', {
            body: (() => {
              const form = new FormData()
              form.append('left', new File([xlsxBuf], 'old.xlsx'))
              return form
            })(),
            key,
          }),
        ),
      422,
    )
    const notBom = await jsonOf<{ side: string; message: string }>(
      'POST /boms/compare/files（不像 BOM）',
      () =>
        postV1CompareFiles(
          request('POST', '/api/v1/boms/compare/files', {
            body: (() => {
              const form = new FormData()
              form.append('left', new File([Buffer.from('not a workbook'), 'bad.xlsx'], 'bad.xlsx'))
              form.append('right', new File([xlsxBuf], 'new.xlsx'))
              return form
            })(),
            key,
          }),
        ),
      422,
    )
    expect(notBom.side).toBe('left')
    await jsonOf('POST /boms/compare/files（请求体不是表单）', () => postV1CompareFiles(request('POST', '/api/v1/boms/compare/files', { json: {}, key })), 422)
    const denied = await jsonOf<{ message: string }>(
      'POST /boms/compare/files（JSON，缺 boms:write）',
      () => postV1CompareFiles(request('POST', '/api/v1/boms/compare/files', { body: xlsxForm('old.xlsx', 'new.xlsx'), key: readOnlyKey })),
      403,
    )
    expect(denied.message).toContain('boms:write')
    const excelDenied = await jsonOf<{ message: string }>(
      'POST /boms/compare/files（xlsx，缺 deliveries:write）',
      () => postV1CompareFiles(request('POST', '/api/v1/boms/compare/files?format=xlsx', { body: xlsxForm('old.xlsx', 'new.xlsx', { decisions: '{}' }), key: noDeliveriesKey })),
      403,
    )
    expect(excelDenied.message).toContain('deliveries:write')
  }, 120_000)

  it('对比记录的导出与按批撤销', async () => {
    // 导出：还有没定的差异时 422；把差异定完（取舍经开放接口的取舍入口记）之后回 Excel
    await jsonOf(
      'GET /boms/compare/sessions/{id}/export（还有没定的差异）',
      () => getV1CompareSessionExport(request('GET', `/api/v1/boms/compare/sessions/${filesSessionId}/export`, { key }), ctx(filesSessionId)),
      422,
    )
    const decided = await jsonOf<{ data: { decided: number } }>(
      'POST /boms/compare/sessions/{id}/decisions',
      () => postV1CompareDecision(request('POST', `/api/v1/boms/compare/sessions/${filesSessionId}/decisions`, { json: { rowKey: changedRowKey, choice: 'accept' }, key }), ctx(filesSessionId)),
      200,
    )
    expect(decided.data.decided).toBe(1)
    const exported = await call(
      'GET /boms/compare/sessions/{id}/export',
      () => getV1CompareSessionExport(request('GET', `/api/v1/boms/compare/sessions/${filesSessionId}/export`, { key }), ctx(filesSessionId)),
      200,
    )
    expect(exported.length).toBeGreaterThan(0)
    await jsonOf(
      'GET /boms/compare/sessions/{id}/export（不存在）',
      () => getV1CompareSessionExport(request('GET', `/api/v1/boms/compare/sessions/${randomUUID()}/export`, { key }), ctx(randomUUID())),
      404,
    )
    const exportDenied = await jsonOf<{ message: string }>(
      'GET /boms/compare/sessions/{id}/export（缺 deliveries:write）',
      () => getV1CompareSessionExport(request('GET', `/api/v1/boms/compare/sessions/${filesSessionId}/export`, { key: readOnlyKey }), ctx(filesSessionId)),
      403,
    )
    expect(exportDenied.message).toContain('deliveries:write')

    // 按批撤销：挂在一个复核批次上的取舍逐条追加「撤销」（不改历史）；第二批没有可撤销的回 422。
    // 一批取舍直接建（页面与接口写出的批次取舍带的是同一个字段 reviewBatchId）
    await payload.create({
      collection: 'compare-decisions',
      data: {
        session: filesSessionId,
        rowKey: `${changedRowKey}-extra`,
        rowKind: 'changed',
        choice: 'accept',
        origin: 'batch',
        reviewBatchId: `${marker}-batch`,
        customer: customerA,
        createdBy: adminId,
      },
      overrideAccess: true,
    })
    const revoked = await jsonOf<{ data: { session: { id: string }; revokedCount: number } }>(
      'POST /boms/compare/sessions/{id}/decisions/revoke-batch',
      () =>
        postV1RevokeBatch(request('POST', `/api/v1/boms/compare/sessions/${filesSessionId}/decisions/revoke-batch`, { json: { reviewBatchId: `${marker}-batch` }, key }), ctx(filesSessionId)),
      200,
    )
    expect(revoked.data.revokedCount).toBe(1)
    expect(revoked.data.session.id).toBe(filesSessionId)
    await jsonOf(
      'POST …/revoke-batch（这一批已经撤销过）',
      () =>
        postV1RevokeBatch(request('POST', `/api/v1/boms/compare/sessions/${filesSessionId}/decisions/revoke-batch`, { json: { reviewBatchId: `${marker}-batch` }, key }), ctx(filesSessionId)),
      422,
    )
    await jsonOf(
      'POST …/revoke-batch（缺 reviewBatchId）',
      () => postV1RevokeBatch(request('POST', `/api/v1/boms/compare/sessions/${filesSessionId}/decisions/revoke-batch`, { json: {}, key }), ctx(filesSessionId)),
      422,
    )
    await jsonOf(
      'POST …/revoke-batch（不是 JSON）',
      () => postV1RevokeBatch(request('POST', `/api/v1/boms/compare/sessions/${filesSessionId}/decisions/revoke-batch`, { raw: '{not json', key }), ctx(filesSessionId)),
      400,
    )
    await jsonOf(
      'POST …/revoke-batch（不存在）',
      () => postV1RevokeBatch(request('POST', `/api/v1/boms/compare/sessions/${randomUUID()}/decisions/revoke-batch`, { json: { reviewBatchId: 'x' }, key }), ctx(randomUUID())),
      404,
    )
    const revokeDenied = await jsonOf<{ message: string }>(
      'POST …/revoke-batch（只读密钥）',
      () => postV1RevokeBatch(request('POST', `/api/v1/boms/compare/sessions/${filesSessionId}/decisions/revoke-batch`, { json: { reviewBatchId: 'x' }, key: readOnlyKey }), ctx(filesSessionId)),
      403,
    )
    expect(revokeDenied.message).toContain('reviews:write')
  }, 120_000)
})
