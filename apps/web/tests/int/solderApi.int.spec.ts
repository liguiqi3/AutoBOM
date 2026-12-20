// @vitest-environment node
import { randomBytes, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { GET as embedPage } from '@/app/embed/solder/[id]/route'
import { GET as appProgressGet, PUT as appProgressPut } from '@/app/api/solder/boards/[id]/progress/route'
import { GET as workbenchViewer } from '@/app/(workbench)/solder/[id]/viewer/route'
import { GET as getV1SolderBoards, POST as postV1SolderBoards } from '@/app/api/v1/solder/boards/route'
import { DELETE as deleteV1SolderBoard, GET as getV1SolderBoard } from '@/app/api/v1/solder/boards/[id]/route'
import { GET as getV1SolderPcbdata } from '@/app/api/v1/solder/boards/[id]/pcbdata/route'
import { GET as getV1SolderProgress, PUT as putV1SolderProgress } from '@/app/api/v1/solder/boards/[id]/progress/route'
import { POST as postV1SolderEmbedToken } from '@/app/api/v1/solder/boards/[id]/embed-token/route'
import { getPayloadClient } from '@/lib/payload'
import { getDbPool } from '@/lib/db/pool'
import { deleteObject, putObject } from '@/lib/storage/objectStorage'
import { resetMemoryRateLimits } from '@/lib/security/rateLimit'
import { issueEmbedToken, PCBDATA_FORMAT_VERSION, SOLDER_EMBED_TOKEN_MAX_TTL_SEC } from '@/modules/solder'
import { createApiKey, type ApiKeyScope } from '@/modules/platform'
import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'

// BOM焊接经开放接口开放（清单第 194 节）的集成用例：造带作用域的密钥 → 建板子（multipart，走真实解析）→
// 读元数据与 pcbdata → 写读进度 → 取嵌入令牌 → 用令牌打开查看器与嵌入页 → 删除；另覆盖令牌过期、令牌与板子不配、
// 作用域不足（点名缺的那一个）、客户范围与客户存在性、删除的归属判断。用例自建的记录全部按 ID 清理。
// 注意：建板走 @autobom/importers 的「BOM焊接」解析（工作树的 node_modules 联接到主工作区的包、没有本分支的
// solder 导出），依赖解析的那条用例要在主流程合并之后才能真跑；不依赖解析的其余用例用直接建的板子
describe('焊接开放接口：建板、视图数据、进度、嵌入令牌与删除', () => {
  const marker = `solderapi-${randomBytes(3).toString('hex')}`
  const created = {
    users: [] as string[],
    customers: [] as string[],
    roles: [] as string[],
    apiKeys: [] as string[],
    stored: [] as string[],
    boards: [] as string[],
  }
  let payload: Awaited<ReturnType<typeof getPayloadClient>>
  let fullKey = ''
  let readKey = ''
  let narrowKey = ''
  let limitedKey = ''
  let ownerId = ''
  let adminId = ''
  let customerA = ''
  let customerB = ''
  let boardOwn = ''
  let boardOther = ''
  let boardOutsider = ''
  let secret = ''
  const storedObjects: Array<{ bucket: string; storageKey: string }> = []

  const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
  const request = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, options: { body?: BodyInit | null; json?: unknown; raw?: string; key?: string } = {}) => {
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

  // 直接建一块板子（不经解析）：pcbdata 进对象存储 + stored-files 登记，记录只留指针与统计
  const makeBoard = async (input: { title: string; customer: string | null; createdBy: string }) => {
    const pcbdata = {
      edges_bbox: { minx: 0, miny: 0, maxx: 30, maxy: 20 },
      edges: [],
      footprints: [
        { ref: 'R1', center: [10, 0], layer: 'F', pads: [] },
        { ref: 'C1', center: [20, 5], layer: 'B', pads: [] },
      ],
      bom: { both: [[['R1', 0]], [['C1', 1]]], skipped: [], fields: { '0': ['10k', 'R0603'], '1': ['100n', 'C0402'] } },
      metadata: { title: input.title },
    }
    const stored = await putObject({ type: 'export', originalFilename: `${input.title}.json`, buffer: Buffer.from(JSON.stringify(pcbdata), 'utf8'), contentType: 'application/json' })
    storedObjects.push({ bucket: stored.bucket, storageKey: stored.storageKey })
    const record = await payload.create({
      collection: 'stored-files',
      data: {
        storageKey: stored.storageKey,
        filename: stored.filename,
        originalFilename: `${input.title}.json`,
        mimeType: 'application/json',
        size: stored.size,
        sha256: stored.sha256,
        bucket: stored.bucket,
        uploadedBy: input.createdBy,
        sourceType: 'export',
      },
      overrideAccess: true,
    })
    created.stored.push(String(record.id))
    const board = await payload.create({
      collection: 'solder-boards',
      data: {
        title: input.title,
        source: 'pick-place',
        customer: input.customer,
        componentCount: 2,
        topCount: 1,
        bottomCount: 1,
        groupCount: 2,
        bboxMinX: 0,
        bboxMinY: 0,
        bboxMaxX: 30,
        bboxMaxY: 20,
        pcbdataFile: String(record.id),
        formatVersion: PCBDATA_FORMAT_VERSION,
        warnings: [],
        createdBy: input.createdBy,
      },
      overrideAccess: true,
    })
    created.boards.push(String(board.id))
    return String(board.id)
  }

  beforeAll(async () => {
    resetMemoryRateLimits()
    payload = await getPayloadClient()
    secret = (payload as unknown as { secret: string }).secret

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

    adminId = String(
      (
        await payload.create({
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
      ).id,
    )
    created.users.push(adminId)
    // 管理员之外再建一个「只管客户 A 的焊接操作员」：密钥绑它（不是范围「全部」），删除的归属判断才试得出 403
    const opRole = await payload.create({
      collection: 'roles',
      data: { name: `${marker}-op`, code: `${marker}-op`, permissions: ['solder.read', 'solder.upload'], dataScope: 'customers', isSystem: false, status: 'active' },
      overrideAccess: true,
    })
    created.roles.push(String(opRole.id))
    ownerId = String(
      (
        await payload.create({
          collection: 'users',
          data: {
            email: `${marker}-op@autobom.test`,
            username: `${marker}_op`,
            password: 'TestPassword123!',
            role: String(opRole.id),
            status: 'active',
            _verified: true,
            accessibleCustomers: [customerA],
          },
          overrideAccess: true,
        })
      ).id,
    )
    created.users.push(ownerId)
    // 签发密钥要「角色：管理」：用管理员当 actor，密钥绑在焊接操作员名下（它的数据范围才有「按客户」的收窄）
    const adminActor = (await payload.findByID({ collection: 'users', id: adminId, depth: 1, overrideAccess: true })) as never
    const mk = async (name: string, scopes: ApiKeyScope[], allowedCustomers?: string[]) => {
      const key = await createApiKey(payload, {
        name: `${marker}-${name}`,
        scopes,
        ownerId,
        ...(allowedCustomers ? { allowedCustomers } : {}),
        rateLimitPerMinute: 10_000,
        actor: adminActor,
      })
      created.apiKeys.push(key.id)
      return key.plainTextKey
    }
    fullKey = await mk('Full', ['solder:read', 'solder:write'])
    readKey = await mk('Read', ['solder:read'])
    narrowKey = await mk('Narrow', ['materials:read'])
    limitedKey = await mk('Limited', ['solder:read', 'solder:write'], [customerA])

    boardOwn = await makeBoard({ title: `${marker} 自己的板`, customer: customerA, createdBy: ownerId })
    boardOther = await makeBoard({ title: `${marker} 别人的板`, customer: customerA, createdBy: adminId })
    boardOutsider = await makeBoard({ title: `${marker} 别家的板`, customer: customerB, createdBy: adminId })
  }, 60_000)

  afterAll(async () => {
    const client = await getDbPool().connect()
    try {
      await client.query('BEGIN')
      await lockTeardown(client)
      await client.query('DELETE FROM solder_progress WHERE board_id = ANY($1::uuid[])', [created.boards])
      // 接口建的板子名下的文件（pcbdata 与上传的原始文件）按记录上的指针补进清理清单
      const pointers = await client.query<{ pcbdata_file_id: string | null }>(
        'SELECT pcbdata_file_id FROM solder_boards WHERE id = ANY($1::uuid[])',
        [created.boards],
      )
      const stored = [...created.stored]
      for (const row of pointers.rows) if (row.pcbdata_file_id) stored.push(row.pcbdata_file_id)
      const objects = (await client.query('SELECT bucket, storage_key FROM stored_files WHERE id = ANY($1::uuid[])', [[...new Set(stored)]])).rows
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [
        created.users,
        [...created.boards, ...stored, ...created.apiKeys],
      ])
      await client.query('DELETE FROM solder_boards WHERE id = ANY($1::uuid[])', [created.boards])
      await client.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [[...new Set(stored)]])
      await client.query('DELETE FROM api_usage_daily WHERE key_id = ANY($1::uuid[])', [created.apiKeys])
      await client.query('DELETE FROM api_keys WHERE id = ANY($1::uuid[])', [created.apiKeys])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [created.users])
      await client.query('DELETE FROM roles WHERE id = ANY($1::uuid[])', [created.roles])
      await client.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [created.customers])
      await client.query('COMMIT')
      for (const object of [...storedObjects, ...(objects as Array<{ bucket: string; storage_key: string }>).map((row) => ({ bucket: row.bucket, storageKey: row.storage_key }))]) {
        await deleteObject(object.bucket, object.storageKey).catch(() => undefined)
      }
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  })

  it('不带凭据与作用域不足：八条操作各回各的，缺哪个作用域点名哪个', async () => {
    await jsonOf('GET /solder/boards（不带凭据）', () => getV1SolderBoards(request('GET', '/api/v1/solder/boards')), 401)
    await jsonOf('POST /solder/boards（不带凭据）', () => postV1SolderBoards(request('POST', '/api/v1/solder/boards', { body: new FormData() })), 401)
    await jsonOf('GET /solder/boards/{id}（不带凭据）', () => getV1SolderBoard(request('GET', `/api/v1/solder/boards/${boardOwn}`), ctx(boardOwn)), 401)
    await jsonOf('DELETE /solder/boards/{id}（不带凭据）', () => deleteV1SolderBoard(request('DELETE', `/api/v1/solder/boards/${boardOwn}`), ctx(boardOwn)), 401)
    await jsonOf('GET …/pcbdata（不带凭据）', () => getV1SolderPcbdata(request('GET', `/api/v1/solder/boards/${boardOwn}/pcbdata`), ctx(boardOwn)), 401)
    await jsonOf('GET …/progress（不带凭据）', () => getV1SolderProgress(request('GET', `/api/v1/solder/boards/${boardOwn}/progress`), ctx(boardOwn)), 401)
    await jsonOf('PUT …/progress（不带凭据）', () => putV1SolderProgress(request('PUT', `/api/v1/solder/boards/${boardOwn}/progress`, { json: { done: [] } }), ctx(boardOwn)), 401)
    await jsonOf('POST …/embed-token（不带凭据）', () => postV1SolderEmbedToken(request('POST', `/api/v1/solder/boards/${boardOwn}/embed-token`, { json: {} }), ctx(boardOwn)), 401)

    const narrowList = await jsonOf<{ message: string }>('GET /solder/boards（只有物料作用域）', () => getV1SolderBoards(request('GET', '/api/v1/solder/boards', { key: narrowKey })), 403)
    expect(narrowList.message).toContain('solder:read')
    const narrowDelete = await jsonOf<{ message: string }>(
      'DELETE /solder/boards/{id}（缺 solder:write）',
      () => deleteV1SolderBoard(request('DELETE', `/api/v1/solder/boards/${boardOwn}`, { key: readKey }), ctx(boardOwn)),
      403,
    )
    expect(narrowDelete.message).toContain('solder:write')
    const narrowPost = await jsonOf<{ message: string }>(
      'POST /solder/boards（缺 solder:write）',
      () => postV1SolderBoards(request('POST', '/api/v1/solder/boards', { body: new FormData(), key: readKey })),
      403,
    )
    expect(narrowPost.message).toContain('solder:write')
    const narrowToken = await jsonOf<{ message: string }>(
      'POST …/embed-token（只有物料作用域）',
      () => postV1SolderEmbedToken(request('POST', `/api/v1/solder/boards/${boardOwn}/embed-token`, { json: {}, key: narrowKey }), ctx(boardOwn)),
      403,
    )
    expect(narrowToken.message).toContain('solder:read')
  }, 120_000)

  it('列表、详情、pcbdata 与进度：读类四条与进度整行更新', async () => {
    const listed = await jsonOf<{ data: Array<{ id: string; title: string; components: number }>; pagination: { totalDocs: number } }>(
      'GET /solder/boards',
      () => getV1SolderBoards(request('GET', `/api/v1/solder/boards?limit=100`, { key: fullKey })),
      200,
    )
    expect(listed.data.map((item) => item.id)).toEqual(expect.arrayContaining([boardOwn, boardOther]))
    // 密钥（账号）的客户范围是客户 A：客户 B 的板子不在清单里
    expect(listed.data.map((item) => item.id)).not.toContain(boardOutsider)
    const searched = await jsonOf<{ data: Array<{ id: string }> }>(
      'GET /solder/boards?q=（按标题搜）',
      () => getV1SolderBoards(request('GET', `/api/v1/solder/boards?q=${encodeURIComponent(`${marker} 别人的板`)}`, { key: fullKey })),
      200,
    )
    expect(searched.data.map((item) => item.id)).toEqual([boardOther])
    await jsonOf('GET /solder/boards（page 是 0）', () => getV1SolderBoards(request('GET', '/api/v1/solder/boards?page=0', { key: fullKey })), 422)
    await jsonOf('GET /solder/boards/{id}（客户范围之外按 404）', () => getV1SolderBoard(request('GET', `/api/v1/solder/boards/${boardOutsider}`, { key: limitedKey }), ctx(boardOutsider)), 404)

    const detail = await jsonOf<{ data: { board: { id: string; stats: { components: number }; refs: string[]; doneRefs: string[]; warnings: unknown[] } } }>(
      'GET /solder/boards/{id}',
      () => getV1SolderBoard(request('GET', `/api/v1/solder/boards/${boardOwn}`, { key: fullKey }), ctx(boardOwn)),
      200,
    )
    expect(detail.data.board).toMatchObject({ id: boardOwn, stats: { components: 2 } })
    expect(detail.data.board.refs).toEqual(['R1', 'C1'])
    expect(detail.data.board.doneRefs).toEqual([])
    await jsonOf('GET /solder/boards/{id}（不存在）', () => getV1SolderBoard(request('GET', `/api/v1/solder/boards/${randomUUID()}`, { key: fullKey }), ctx(randomUUID())), 404)
    await jsonOf('GET /solder/boards/{id}（格式不对）', () => getV1SolderBoard(request('GET', '/api/v1/solder/boards/not-a-uuid', { key: fullKey }), ctx('not-a-uuid')), 404)

    const pcbdata = await jsonOf<{ data: { footprints: Array<{ ref: string }> } }>(
      'GET /solder/boards/{id}/pcbdata',
      () => getV1SolderPcbdata(request('GET', `/api/v1/solder/boards/${boardOwn}/pcbdata`, { key: fullKey }), ctx(boardOwn)),
      200,
    )
    expect(pcbdata.data.footprints.map((item) => item.ref)).toEqual(['R1', 'C1'])

    const saved = await jsonOf<{ data: { done: string[] } }>(
      'PUT /solder/boards/{id}/progress',
      () => putV1SolderProgress(request('PUT', `/api/v1/solder/boards/${boardOwn}/progress`, { json: { done: ['R1', 'X99'] }, key: fullKey }), ctx(boardOwn)),
      200,
    )
    expect(saved.data.done).toEqual(['R1'])
    const readBack = await jsonOf<{ data: { done: string[] } }>(
      'GET /solder/boards/{id}/progress',
      () => getV1SolderProgress(request('GET', `/api/v1/solder/boards/${boardOwn}/progress`, { key: fullKey }), ctx(boardOwn)),
      200,
    )
    expect(readBack.data.done).toEqual(['R1'])
    await jsonOf('PUT …/progress（done 不是数组）', () => putV1SolderProgress(request('PUT', `/api/v1/solder/boards/${boardOwn}/progress`, { json: { done: 'R1' }, key: fullKey }), ctx(boardOwn)), 422)
    await jsonOf('PUT …/progress（不存在）', () => putV1SolderProgress(request('PUT', `/api/v1/solder/boards/${randomUUID()}/progress`, { json: { done: [] }, key: fullKey }), ctx(randomUUID())), 404)
  }, 120_000)

  it('嵌入令牌与嵌入页：签发、放行、过期、不配与 noindex', async () => {
    const tokenResult = await jsonOf<{ data: { token: string; url: string; expiresAt: string } }>(
      'POST /solder/boards/{id}/embed-token',
      () => postV1SolderEmbedToken(request('POST', `/api/v1/solder/boards/${boardOwn}/embed-token`, { json: { hours: 24 }, key: fullKey }), ctx(boardOwn)),
      200,
    )
    expect(tokenResult.data.token).toBeTruthy()
    expect(tokenResult.data.url).toContain('/embed/solder/')
    expect(tokenResult.data.url).toContain(`token=${tokenResult.data.token}`)
    expect(new Date(tokenResult.data.expiresAt).getTime()).toBeGreaterThan(Date.now())
    await jsonOf('POST …/embed-token（hours 是 0）', () => postV1SolderEmbedToken(request('POST', `/api/v1/solder/boards/${boardOwn}/embed-token`, { json: { hours: 0 }, key: fullKey }), ctx(boardOwn)), 422)
    await jsonOf('POST …/embed-token（hours 不是数字）', () => postV1SolderEmbedToken(request('POST', `/api/v1/solder/boards/${boardOwn}/embed-token`, { json: { hours: 'abc' }, key: fullKey }), ctx(boardOwn)), 422)
    // hours 超过 168 不报错：签发按 7 天夹住（规范与文档同一口径），回的 expiresAt 就在 7 天上
    const clamped = await jsonOf<{ data: { expiresAt: string } }>(
      'POST …/embed-token（hours 是 200，按 7 天夹住）',
      () => postV1SolderEmbedToken(request('POST', `/api/v1/solder/boards/${boardOwn}/embed-token`, { json: { hours: 200 }, key: fullKey }), ctx(boardOwn)),
      200,
    )
    const clampedExpiresAt = new Date(clamped.data.expiresAt).getTime()
    expect(clampedExpiresAt).toBeGreaterThan(Date.now() + SOLDER_EMBED_TOKEN_MAX_TTL_SEC * 1000 - 60_000)
    expect(clampedExpiresAt).toBeLessThan(Date.now() + SOLDER_EMBED_TOKEN_MAX_TTL_SEC * 1000 + 60_000)
    // 请求体走开放接口统一的读取：不是合法 JSON 回 400，超过 64 KB 回 413
    await jsonOf('POST …/embed-token（请求体不是合法 JSON）', () => postV1SolderEmbedToken(request('POST', `/api/v1/solder/boards/${boardOwn}/embed-token`, { raw: '{"hours":', key: fullKey }), ctx(boardOwn)), 400)
    await jsonOf('POST …/embed-token（请求体超过 64 KB）', () => postV1SolderEmbedToken(request('POST', `/api/v1/solder/boards/${boardOwn}/embed-token`, { raw: `{"note":"${'x'.repeat(64 * 1024 + 1)}"}`, key: fullKey }), ctx(boardOwn)), 413)
    await jsonOf('POST …/embed-token（板子不存在）', () => postV1SolderEmbedToken(request('POST', `/api/v1/solder/boards/${randomUUID()}/embed-token`, { json: {}, key: fullKey }), ctx(randomUUID())), 404)
    await jsonOf(
      'POST …/embed-token（客户范围之外按 404）',
      () => postV1SolderEmbedToken(request('POST', `/api/v1/solder/boards/${boardOutsider}/embed-token`, { json: {}, key: limitedKey }), ctx(boardOutsider)),
      404,
    )

    // 嵌入页：没有登录态凭有效令牌放行；带 noindex、不发 referrer、允许别的源来嵌
    const embedUrl = tokenResult.data.url.startsWith('http') ? `${new URL(tokenResult.data.url).pathname}${new URL(tokenResult.data.url).search}` : tokenResult.data.url
    const page = await call('嵌入页（有效令牌）', () => embedPage(request('GET', embedUrl), ctx(boardOwn)), 200)
    expect(page).toContain('pcbdata')
    expect(page).toContain('自己的板')
    const embedRes = await embedPage(request('GET', embedUrl), ctx(boardOwn))
    expect(embedRes.headers.get('X-Robots-Tag')).toBe('noindex')
    expect(embedRes.headers.get('Referrer-Policy')).toBe('no-referrer')
    expect(embedRes.headers.get('Content-Security-Policy')).toBe('frame-ancestors *')
    // 工作台的查看器路由同样凭有效令牌放行
    const viewerHtml = await call(
      '查看器路由（有效令牌）',
      () => workbenchViewer(request('GET', `/solder/${boardOwn}/viewer?token=${encodeURIComponent(tokenResult.data.token)}`), ctx(boardOwn)),
      200,
    )
    expect(viewerHtml).toContain('pcbdata')
    // 令牌与板子不配：拿这块板子的令牌去看另一块，按 404 回（不透露在不在）
    await call(
      '嵌入页（令牌与板子不配）',
      () => embedPage(request('GET', `/embed/solder/${boardOther}?token=${encodeURIComponent(tokenResult.data.token)}`), ctx(boardOther)),
      404,
    )
    // 令牌无效、没有令牌与过期也一律 404
    await call('嵌入页（令牌无效）', () => embedPage(request('GET', `/embed/solder/${boardOwn}?token=not-a-token`), ctx(boardOwn)), 404)
    await call('嵌入页（没有令牌）', () => embedPage(request('GET', `/embed/solder/${boardOwn}`), ctx(boardOwn)), 404)
    const expired = issueEmbedToken(secret, boardOwn, ownerId, 60, Date.now() - 61_000)
    await call(
      '嵌入页（令牌过期）',
      () => embedPage(request('GET', `/embed/solder/${boardOwn}?token=${encodeURIComponent(expired)}`), ctx(boardOwn)),
      404,
    )
    // 嵌入页里的进度写入照令牌绑定的账号记（应用自己的进度接口凭令牌放行）
    await call(
      '进度接口（令牌）PUT',
      () => appProgressPut(request('PUT', `/api/solder/boards/${boardOwn}/progress?token=${encodeURIComponent(tokenResult.data.token)}`, { json: { done: ['C1'] } }), ctx(boardOwn)),
      200,
    )
    const viaToken = await jsonOf<{ done: string[] }>(
      '进度接口（令牌）GET',
      () => appProgressGet(request('GET', `/api/solder/boards/${boardOwn}/progress?token=${encodeURIComponent(tokenResult.data.token)}`), ctx(boardOwn)),
      200,
    )
    expect(viaToken.done).toEqual(['C1'])
    const rows = await getDbPool().query('SELECT user_id FROM solder_progress WHERE board_id = $1', [boardOwn])
    expect(rows.rows.map((row: { user_id: string }) => row.user_id)).toEqual([ownerId])
    // 没带令牌的匿名访问维持 401
    await call('进度接口（匿名）PUT', () => appProgressPut(request('PUT', `/api/solder/boards/${boardOwn}/progress`, { json: { done: [] } }), ctx(boardOwn)), 401)
  }, 120_000)

  it('建板（multipart 走真实解析）：成功、客户不存在与不在范围、超限与空文件', async () => {
    const placements = 'Designator,Mid X,Mid Y,Layer,Rotation,Comment\nR1,10,0,Top,0,10k\nC1,20,5,Bottom,90,100n\n'
    const form = (customerId?: string) => {
      const data = new FormData()
      data.append('placements', new File([Buffer.from(placements, 'utf8')], 'pnp.txt', { type: 'text/plain' }))
      data.append('title', `${marker} 接口建的板`)
      if (customerId) data.append('customerId', customerId)
      return data
    }
    const created1 = await jsonOf<{ data: { id: string } }>(
      'POST /solder/boards（建板）',
      () => postV1SolderBoards(request('POST', '/api/v1/solder/boards', { body: form(customerA), key: fullKey })),
      201,
    )
    expect(created1.data.id).toBeTruthy()
    created.boards.push(created1.data.id)
    const detail = await jsonOf<{ data: { board: { stats: { components: number }; source: string } } }>(
      'GET /solder/boards/{id}（接口建的板）',
      () => getV1SolderBoard(request('GET', `/api/v1/solder/boards/${created1.data.id}`, { key: fullKey }), ctx(created1.data.id)),
      200,
    )
    expect(detail.data.board).toMatchObject({ stats: { components: 2 }, source: 'pick-place' })
    // 详情里没有建立人（列表里才有）：建立人是密钥所属的账号，直接查库核对
    const ownerRows = await getDbPool().query('SELECT created_by_id FROM solder_boards WHERE id = $1', [created1.data.id])
    expect(ownerRows.rows.map((row: { created_by_id: string }) => row.created_by_id)).toEqual([ownerId])

    await jsonOf(
      'POST /solder/boards（客户不存在）',
      () => postV1SolderBoards(request('POST', '/api/v1/solder/boards', { body: form(randomUUID()), key: fullKey })),
      404,
    )
    await jsonOf(
      'POST /solder/boards（客户不在范围）',
      () => postV1SolderBoards(request('POST', '/api/v1/solder/boards', { body: form(customerB), key: limitedKey })),
      403,
    )
    await jsonOf('POST /solder/boards（没有 placements）', () => postV1SolderBoards(request('POST', '/api/v1/solder/boards', { body: new FormData(), key: fullKey })), 422)
    const emptyForm = () => {
      const data = new FormData()
      data.append('placements', new File([Buffer.alloc(0)], 'empty.txt'))
      return data
    }
    await jsonOf('POST /solder/boards（空文件）', () => postV1SolderBoards(request('POST', '/api/v1/solder/boards', { body: emptyForm(), key: fullKey })), 422)
    const bigForm = () => {
      const data = new FormData()
      data.append('placements', new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'big.txt'))
      return data
    }
    await jsonOf('POST /solder/boards（超过 10 MB）', () => postV1SolderBoards(request('POST', '/api/v1/solder/boards', { body: bigForm(), key: fullKey })), 413)
    await jsonOf('POST /solder/boards（请求体不是表单）', () => postV1SolderBoards(request('POST', '/api/v1/solder/boards', { json: {}, key: fullKey })), 422)
  }, 180_000)

  it('删除：只能删自己建立的板子；删除连带进度；删完再取按 404 回', async () => {
    await jsonOf(
      'DELETE /solder/boards/{id}（别人的板）',
      () => deleteV1SolderBoard(request('DELETE', `/api/v1/solder/boards/${boardOther}`, { key: fullKey }), ctx(boardOther)),
      403,
    )
    const removed = await jsonOf<{ data: { id: string } }>(
      'DELETE /solder/boards/{id}（自己的板）',
      () => deleteV1SolderBoard(request('DELETE', `/api/v1/solder/boards/${boardOwn}`, { key: fullKey }), ctx(boardOwn)),
      200,
    )
    expect(removed.data.id).toBe(boardOwn)
    created.boards.splice(created.boards.indexOf(boardOwn), 1)
    await jsonOf('GET /solder/boards/{id}（已经删了）', () => getV1SolderBoard(request('GET', `/api/v1/solder/boards/${boardOwn}`, { key: fullKey }), ctx(boardOwn)), 404)
    await jsonOf('DELETE /solder/boards/{id}（再删一次）', () => deleteV1SolderBoard(request('DELETE', `/api/v1/solder/boards/${boardOwn}`, { key: fullKey }), ctx(boardOwn)), 404)
    const left = await getDbPool().query('SELECT COUNT(*)::int AS n FROM solder_progress WHERE board_id = $1', [boardOwn])
    expect(left.rows[0].n).toBe(0)
  }, 120_000)
})
