// @vitest-environment node
import { randomBytes } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { POST as postTestIm } from '@/app/api/notifications/test-im/route'
import { POST as postRuleVersions } from '@/app/api/rule-versions/route'
import { GET as getDownload } from '@/app/api/stored-files/[id]/download/route'
import type { User } from '@/payload-types'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { ProviderDeliveryError } from '@/lib/messaging'
import { deleteObject, putObject } from '@/lib/storage/objectStorage'
import { ensureStoredFileRecord } from '@/lib/storage/storedFiles'
import { handleRouteError, PublicError } from '@/lib/utils/http'
import { testIntegrationConnection } from '@/modules/integrations'
import { runMatchingForBomFile } from '@/modules/matching'
import { appLogin } from '../helpers/appLogin'
import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'

// 接口失败的统一出口（真实数据库，直接调路由处理函数）：写给调用方的原因按各自的状态码回；
// 意外错误只回通用文案与追踪号、不回原文；有意为之的 5xx（外部系统不可用、渠道拒绝）带 code 原样回；
// 下载时对象不在了回 404 与说明。此前这几处分别是：一律 422 回原文、500 回 SDK 或数据库的原文。
// 本用例建的规则版本、连接、文件记录、对象与账号全部按 ID 清理；外部系统的调用全部走替身，不联网

// 这几个路由用 next/headers 读请求头（Next 在请求作用域里给的）。直接调处理函数时没有请求作用域，
// 这里把「当前这一次请求的头」交进去，按真实请求的做法带 cookie 与同站标记
const scope = vi.hoisted(() => ({ headers: new Headers() }))
vi.mock('next/headers', () => {
  const jar = () => {
    const values = new Map<string, string>()
    for (const part of (scope.headers.get('cookie') ?? '').split(';')) {
      const at = part.indexOf('=')
      if (at > 0) values.set(part.slice(0, at).trim(), decodeURIComponent(part.slice(at + 1).trim()))
    }
    return {
      get: (name: string) => (values.has(name) ? { name, value: values.get(name) ?? '' } : undefined),
      has: (name: string) => values.has(name),
    }
  }
  return { headers: async () => scope.headers, cookies: async () => jar() }
})

// 「复制 / 合并为草稿」只在被要求时抛一个指定的错误（模拟数据库一类的意外错误），其余照旧
const draftControl = vi.hoisted(() => ({ throwNext: null as unknown }))
vi.mock('@/modules/rules', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/modules/rules')>()
  return {
    ...actual,
    createDraftFromVersions: async (...args: Parameters<typeof actual.createDraftFromVersions>) => {
      if (draftControl.throwNext !== null) {
        const thrown = draftControl.throwNext
        draftControl.throwNext = null
        throw thrown
      }
      return actual.createDraftFromVersions(...args)
    },
  }
})

// 测试推送只在被要求时抛指定的错误、或回一份指定的结果，其余照旧（仓库默认的渠道是 mock，不联网）
const imControl = vi.hoisted(() => ({ throwNext: null as unknown, nextResult: null as unknown }))
vi.mock('@/modules/notify', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/modules/notify')>()
  return {
    ...actual,
    sendTestImNotification: async (...args: Parameters<typeof actual.sendTestImNotification>) => {
      if (imControl.throwNext !== null) {
        const thrown = imControl.throwNext
        imControl.throwNext = null
        throw thrown
      }
      if (imControl.nextResult !== null) {
        const result = imControl.nextResult
        imControl.nextResult = null
        return result
      }
      return actual.sendTestImNotification(...args)
    },
  }
})

const ORIGIN = 'http://localhost:3000'
const PASSWORD = 'Contract@123456'
const TOKEN_ENV = 'AUTOBOM_CONTRACT_TEST_JIRA_TOKEN'
type Body = Record<string, unknown> & { details?: Record<string, unknown> }

const requestFor = (path: string, init: { method: 'GET' | 'POST'; cookie?: string; body?: unknown }) => {
  const headers = new Headers({
    'sec-fetch-site': 'same-origin',
    ...(init.cookie ? { cookie: init.cookie } : {}),
    ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
  })
  scope.headers = headers
  return new Request(`${ORIGIN}${path}`, { method: init.method, headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) })
}
const read = async (response: Response) => {
  const body = (await response.json()) as Body
  return { status: response.status, body, text: JSON.stringify(body), requestId: response.headers.get('x-request-id') }
}
const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => undefined)

describe('接口失败的统一出口', () => {
  const marker = `contract-${randomBytes(5).toString('hex')}`
  let payload: Payload
  let cookie = ''
  let adminDoc: User
  let sourceId = ''
  const versionIds: string[] = []
  const connectionIds: string[] = []
  const storedIds: string[] = []
  const userIds: string[] = []
  const recordedIds: string[] = []
  const objects: Array<{ bucket: string; key: string }> = []
  const savedToken = process.env[TOKEN_ENV]

  const createVersion = async (code: string) => {
    const version = await payload.create({
      collection: 'rule-versions',
      data: { versionCode: code, status: 'draft', hash: `${marker}-${code}` },
      overrideAccess: true,
    })
    versionIds.push(String(version.id))
    return version
  }
  const postDraft = (body: unknown, who = cookie) => postRuleVersions(requestFor('/api/rule-versions', { method: 'POST', cookie: who, body }))

  beforeAll(async () => {
    payload = await getPayload({ config })
    const email = `${marker}-admin@autobom.local`
    const user = await payload.create({
      collection: 'users',
      data: { email, username: `${marker}-admin`, password: PASSWORD, role: await roleId(payload, 'admin'), status: 'active', _verified: true } as never,
      overrideAccess: true,
    })
    userIds.push(String(user.id))
    adminDoc = user
    const { token } = await appLogin(payload, { email, password: PASSWORD })
    cookie = `payload-token=${token}`
    sourceId = String((await createVersion(`${marker}-src`)).id)
  })

  afterAll(async () => {
    const pool = getDbPool()
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await lockTeardown(client)
      // 本用例建的账号写过的审计、本用例记录的审计，一并清掉；只按记下的 ID 定位
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [userIds, [...versionIds, ...storedIds, ...connectionIds]])
      await client.query('DELETE FROM external_links WHERE connection_id = ANY($1::uuid[])', [connectionIds])
      await client.query('DELETE FROM integration_connections WHERE id = ANY($1::uuid[])', [connectionIds])
      await client.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [storedIds])
      for (const table of ['classification_rules', 'package_rules', 'regex_patterns']) {
        await client.query(`DELETE FROM "${table}" WHERE rule_version_id = ANY($1::uuid[])`, [versionIds])
      }
      await client.query('DELETE FROM rule_versions WHERE id = ANY($1::uuid[])', [versionIds])
      if (recordedIds.length > 0) await client.query('DELETE FROM request_errors WHERE request_id = ANY($1::text[])', [recordedIds])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
    for (const object of objects) await deleteObject(object.bucket, object.key).catch(() => undefined)
    if (savedToken === undefined) delete process.env[TOKEN_ENV]
    else process.env[TOKEN_ENV] = savedToken
  })

  it('复制为新草稿：三种写给调用方的原因各按自己的状态码回，不带 code 也不带追踪号', async () => {
    const missing = await read(await postDraft({ sourceVersionIds: ['00000000-0000-4000-8000-000000000000'] }))
    expect(missing.status).toBe(404)
    expect(missing.body.success).toBe(false)
    expect(String(missing.body.message)).toContain('来源规则版本不存在')
    expect(missing.body.code).toBeUndefined()
    expect(missing.requestId).toBeNull()

    const reserved = await read(await postDraft({ sourceVersionIds: [sourceId], versionCode: 'legacy-contract' }))
    expect(reserved.status).toBe(422)
    expect(String(reserved.body.message)).toContain('legacy-')

    const taken = await read(await postDraft({ sourceVersionIds: [sourceId], versionCode: `${marker}-src` }))
    expect(taken.status).toBe(409)
    expect(String(taken.body.message)).toContain('版本号已存在')

    // 对照：参数合法时创建成功；没登录是 401
    const ok = await read(await postDraft({ sourceVersionIds: [sourceId], versionCode: `${marker}-copy` }))
    expect(ok.status).toBe(200)
    expect(typeof ok.body.id).toBe('string')
    versionIds.push(String(ok.body.id))
    expect((await read(await postDraft({ sourceVersionIds: [sourceId] }, ''))).status).toBe(401)
  })

  it('服务抛出意外错误时：500、通用文案与追踪号，原文不回，服务端按追踪号记日志', async () => {
    const logged = quiet()
    try {
      const secret = 'insert into "rule_versions" ("version_code") values ($1) — duplicate key value violates unique constraint "rule_versions_version_code_key"'
      draftControl.throwNext = Object.assign(new Error(secret), { code: '23505' })
      const result = await read(await postDraft({ sourceVersionIds: [sourceId], versionCode: `${marker}-boom` }))

      expect(result.status).toBe(500)
      expect(result.body.success).toBe(false)
      expect(result.body.code).toBe('internal_error')
      expect(result.body.requestId).toMatch(/^[0-9A-F]{12}$/)
      expect(result.requestId).toBe(result.body.requestId)
      expect(result.text).not.toContain('duplicate key')
      expect(result.text).not.toContain('rule_versions')
      expect(String(result.body.message)).toContain(String(result.body.requestId))
      expect(logged).toHaveBeenCalledTimes(1)
      expect(String(logged.mock.calls[0]?.[0])).toBe(`[api] internal error ${String(result.body.requestId)}`)
      // 出错的那一次没有留下草稿
      const sameCode = await read(await postDraft({ sourceVersionIds: [sourceId], versionCode: `${marker}-boom` }))
      expect(sameCode.status).toBe(200)
      versionIds.push(String(sameCode.body.id))

      // 清单第 141 节：这一条意外错误落了库——运维台凭追踪号查得到是哪个接口、哪个账号、什么原因；
      // 原因照记（这里没有口令），调用栈也在；只记了这一条（后面那一次成功的请求不落库）
      const { rows } = await getDbPool().query<{
        request_id: string
        method: string | null
        path: string | null
        status: number
        error_name: string | null
        error_message: string | null
        error_code: string | null
        user_id: string | null
        stack: string | null
      // 状态码在库里是 numeric，读出来是字符串：转成整数再比
      }>('SELECT request_id, method, path, status::int AS status, error_name, error_message, error_code, user_id, stack FROM request_errors WHERE request_id = $1', [String(result.body.requestId)])
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        method: 'POST',
        path: '/api/rule-versions',
        status: 500,
        error_name: 'Error',
        error_message: secret,
        error_code: '23505',
        user_id: String(adminDoc.id),
      })
      expect(rows[0]?.stack).toContain('rule_versions_version_code_key')
      recordedIds.push(String(result.body.requestId))
    } finally {
      logged.mockRestore()
    }
  })

  it('没发布的规则版本拿来匹配：422 与原因', async () => {
    const failure = await runMatchingForBomFile(payload, {
      bomFileId: '00000000-0000-4000-8000-000000000000',
      customerId: '00000000-0000-4000-8000-000000000000',
      ruleVersionId: sourceId,
    }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(PublicError)
    const result = await read(await handleRouteError(failure))
    expect(result.status).toBe(422)
    expect(String(result.body.message)).toContain('已发布')
    expect(result.body.code).toBeUndefined()
  })

  it('外部系统连不上或拒绝：502、原因与 code 原样回，不是通用文案', async () => {
    process.env[TOKEN_ENV] = 'contract-test-token'
    const conn = await payload.create({
      collection: 'integration-connections',
      data: { name: `${marker}-Jira`, type: 'jira', mode: 'live', baseUrl: 'https://jira.example.test', secretEnvKey: TOKEN_ENV, isActive: true },
      overrideAccess: true,
    })
    connectionIds.push(String(conn.id))

    // 上游回 401：HTTP 状态在文案里
    const rejected = await testIntegrationConnection(payload, {
      connectionId: String(conn.id),
      actor: adminDoc as never,
      fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}), text: async () => '' }),
    }).catch((error: unknown) => error)
    const rejectedResult = await read(await handleRouteError(rejected))
    expect(rejectedResult.status).toBe(502)
    expect(rejectedResult.body.code).toBe('upstream_error')
    expect(String(rejectedResult.body.message)).toContain('HTTP 401')

    // 地址解析不了（fetch 自己抛错）：同样是有意为之的 502，底层那一句在文案里
    const unreachable = await testIntegrationConnection(payload, {
      connectionId: String(conn.id),
      actor: adminDoc as never,
      fetchImpl: async () => {
        throw new Error('getaddrinfo ENOTFOUND jira.example.test')
      },
    }).catch((error: unknown) => error)
    const unreachableResult = await read(await handleRouteError(unreachable))
    expect(unreachableResult.status).toBe(502)
    expect(unreachableResult.body.code).toBe('upstream_error')
    expect(String(unreachableResult.body.message)).toContain('ENOTFOUND jira.example.test')

    // 同一个调用里的配置错误（凭据的环境变量没设置）仍是 4xx：带原因、不带 code，不会被改成上游错误
    const saved = process.env[TOKEN_ENV]
    try {
      delete process.env[TOKEN_ENV]
      const unconfigured = await testIntegrationConnection(payload, {
        connectionId: String(conn.id),
        actor: adminDoc as never,
        fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '' }),
      }).catch((error: unknown) => error)
      const unconfiguredResult = await read(await handleRouteError(unconfigured))
      expect(unconfiguredResult.status).toBe(422)
      expect(String(unconfiguredResult.body.message)).toContain(TOKEN_ENV)
      expect(unconfiguredResult.body.code).toBeUndefined()
    } finally {
      process.env[TOKEN_ENV] = saved
    }
  })

  it('即时通讯测试推送：渠道拒绝的原因回显给管理员（502 + code + 渠道），别的错误不回原文', async () => {
    const callTestIm = (who?: string) => postTestIm(requestFor('/api/notifications/test-im', { method: 'POST', cookie: who }))
    expect((await read(await callTestIm())).status).toBe(401)

    imControl.throwNext = new ProviderDeliveryError('wecom', '即时通讯 Webhook 拒绝（errcode=93000：invalid webhook url）')
    const rejected = await read(await callTestIm(cookie))
    expect(rejected.status).toBe(502)
    expect(String(rejected.body.message)).toContain('errcode=93000')
    expect(rejected.body.code).toBe('im_provider_error')
    expect(rejected.body.details).toEqual({ provider: 'wecom' })

    // 渠道选了、却没配齐：消息没有发出去，如实回 503、code 与缺的是哪几项（此前回 200 加 skipped，页面显示成「已发送」）；
    // 文案按请求的语言，缺的那一项自己也换掉
    const notConfigured = '即时通讯未配置完整：缺 环境变量 IM_WECOM_WEBHOOK_URL（需为 https:// 开头的企业微信 Webhook 地址）'
    imControl.nextResult = { skipped: true, provider: 'wecom', reason: notConfigured }
    const unready = await read(await callTestIm(cookie))
    expect(unready.status).toBe(503)
    expect(unready.body.code).toBe('im_not_configured')
    expect(unready.body.details).toEqual({ provider: 'wecom' })
    expect(unready.body.message).toBe(notConfigured)

    imControl.nextResult = { skipped: true, provider: 'wecom', reason: notConfigured }
    const unreadyEnglish = await read(await postTestIm(requestFor('/api/notifications/test-im', { method: 'POST', cookie: `${cookie}; payload-lng=en` })))
    expect(unreadyEnglish.status).toBe(503)
    expect(unreadyEnglish.body.code).toBe('im_not_configured')
    expect(unreadyEnglish.body.message).toBe(
      'Instant messaging is not fully configured. Missing: Environment variable IM_WECOM_WEBHOOK_URL (it must be a WeCom webhook URL starting with https://)',
    )

    const logged = quiet()
    try {
      imControl.throwNext = new Error('connect ECONNREFUSED 10.0.0.5:5432')
      const broken = await read(await callTestIm(cookie))
      expect(broken.status).toBe(500)
      expect(broken.body.code).toBe('internal_error')
      expect(broken.text).not.toContain('ECONNREFUSED')
      expect(broken.requestId).toBe(broken.body.requestId)
    } finally {
      logged.mockRestore()
    }
  })

  it('下载时对象已经不在了：404 与一句看得懂的说明，不回 SDK 或文件系统的原文', async () => {
    const content = Buffer.alloc(32, 3)
    const stored = await putObject({ type: 'export', originalFilename: `${marker}.bin`, buffer: content, contentType: 'application/octet-stream' })
    const record = await ensureStoredFileRecord(payload, {
      storageKey: stored.storageKey,
      filename: stored.filename,
      originalFilename: `${marker}.bin`,
      mimeType: 'application/octet-stream',
      size: stored.size,
      sha256: stored.sha256,
      bucket: stored.bucket,
      sourceType: 'export',
    })
    storedIds.push(String(record.id))
    objects.push({ bucket: stored.bucket, key: stored.storageKey })

    // 对照：对象在的时候原样下载
    const fine = await getDownload(requestFor(`/api/stored-files/${record.id}/download`, { method: 'GET', cookie }), { params: Promise.resolve({ id: String(record.id) }) })
    expect(fine.status).toBe(200)
    expect(Buffer.from(await fine.arrayBuffer()).equals(content)).toBe(true)

    await deleteObject(stored.bucket, stored.storageKey)
    const result = await read(await getDownload(requestFor(`/api/stored-files/${record.id}/download`, { method: 'GET', cookie }), { params: Promise.resolve({ id: String(record.id) }) }))
    expect(result.status).toBe(404)
    expect(result.body.success).toBe(false)
    expect(String(result.body.message)).toContain('对象存储')
    expect(result.body.code).toBeUndefined()
    expect(result.text).not.toContain(stored.storageKey)

    // 英文界面下这条说明取词典里的英文（接口词典里收录了它）
    const english = await read(
      await getDownload(requestFor(`/api/stored-files/${record.id}/download`, { method: 'GET', cookie: `${cookie}; autobom-locale=en` }), {
        params: Promise.resolve({ id: String(record.id) }),
      }),
    )
    expect(english.status).toBe(404)
    expect(String(english.body.message)).toContain('object storage')
  })
})
