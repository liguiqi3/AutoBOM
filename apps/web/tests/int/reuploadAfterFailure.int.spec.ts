// @vitest-environment node
import { readFile, rm } from 'node:fs/promises'
import path from 'node:path'

import { Queue, Worker } from 'bullmq'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { POST as uploadBom } from '@/app/api/bom/import/route'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { removeImportedByJob } from '../helpers/removeImportedByJob'
import { appLogin } from '../helpers/appLogin'
import { makeFixtureBom } from '../helpers/makeFixtureBom'
import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'
import { processBomImport } from '@/worker/importWorker'

// 上传接口入队时给队列任务的编号，跟着导入任务走。
// 以前按「文件哈希 + 客户」写死：队列会留最近 500 个完成、1000 个失败的任务，那个编号一直被上一次的任务占着；
// 同一个文件给同一个客户再传一次（上次导入失败之后）时，队列把新任务当成重复丢掉（入队调用照样返回成功），
// 数据库里的新任务就一直停在排队。这里用真实的上传接口、事务外箱与 BullMQ 走一遍：第一次失败、第二次必须被处理。
// 顺带守住 Worker 里的那道检查：同一份文件、同一个客户的两份任务同时进队时，只留一份 BOM，另一份以可读的原因结束。
// 导入队列换成带唯一前缀的一份，与开发环境和别的用例互不相干；任务保留策略与 lib/queue/queues.ts 一致

// 上传接口经 next/headers 读请求头；直接调处理函数时把当前这一次请求的头交进去（见 bomSamples.int.spec.ts）
const scope = vi.hoisted(() => ({ headers: new Headers() }))
vi.mock('next/headers', () => ({ headers: async () => scope.headers, cookies: async () => ({ get: () => undefined, has: () => false }) }))

// 只有导入队列换成隔离的那一份，外箱派发（flushOutboxById → getImportQueue）与用例里的 Worker 用的是同一个
const isolated = vi.hoisted(() => ({ queue: null as Queue | null }))
vi.mock('@/lib/queue/queues', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/queue/queues')>()
  return { ...actual, getImportQueue: () => isolated.queue as Queue }
})

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const ORIGIN = 'http://localhost:3000'
const PASSWORD = 'Reupload@123456'
const MARKER = `reupload-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
const DONE = new Set(['completed', 'failed'])
type UploadBody = { success?: boolean; importJobId?: string; duplicate?: boolean; message?: string }

const redisConnection = () => {
  const url = new URL(process.env.REDIS_URL || 'redis://127.0.0.1:16379')
  return { host: url.hostname, port: Number(url.port || 6379) }
}

describe('同一个文件再传一次：队列任务的编号跟着导入任务走', () => {
  let payload: Payload
  let queue: Queue
  let worker: Worker
  let bytes: Buffer
  let file = ''
  let cookie = ''
  let userId = ''
  let profileId = ''
  let customerId = ''
  let secondCustomerId = ''
  const jobIds: string[] = []

  // 任务一建成就记下 ID：后面的断言失败时，收尾也能按 ID 把这次导入的东西清掉
  const upload = async (fields: Record<string, string>) => {
    const form = new FormData()
    form.set('file', new File([bytes], path.basename(file), { type: XLSX_TYPE }))
    for (const [key, value] of Object.entries(fields)) form.set(key, value)
    const headers = new Headers({ 'sec-fetch-site': 'same-origin', cookie })
    scope.headers = headers
    const response = await uploadBom(new Request(`${ORIGIN}/api/bom/import`, { method: 'POST', headers, body: form }))
    const body = (await response.json()) as UploadBody
    if (body.importJobId) jobIds.push(body.importJobId)
    return body
  }

  // 等任务结束（成功或失败），最多等 40 秒；超时就把最后的状态带出来（卡在排队的任务就是在这里露出来）
  const settled = async (importJobId: string) => {
    let last: Record<string, unknown> = {}
    for (let attempt = 0; attempt < 160; attempt += 1) {
      last = (await payload.findByID({ collection: 'import-jobs', id: importJobId, depth: 0, overrideAccess: true }).catch(() => ({}))) as Record<string, unknown>
      if (DONE.has(String(last.status))) return last
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    throw new Error(`导入任务 ${importJobId} 没有结束：status=${String(last.status)}`)
  }
  const errorsOf = (job: Record<string, unknown>) => JSON.stringify(job.errorDetails ?? '')
  const bomsOf = async (owner: string) =>
    (await payload.find({ collection: 'bom-files', where: { customer: { equals: owner } }, limit: 10, depth: 0, overrideAccess: true })).docs

  beforeAll(async () => {
    payload = await getPayload({ config })
    const user = await payload.create({
      collection: 'users',
      data: { email: `${MARKER}@autobom.local`, password: PASSWORD, role: await roleId(payload, 'user'), status: 'active', _verified: true } as never,
      overrideAccess: true,
      disableVerificationEmail: true,
    })
    userId = String(user.id)
    const customerIds: string[] = []
    for (const suffix of ['A', 'B']) {
      const customer = await payload.create({ collection: 'customers', data: { name: `${MARKER}-${suffix}`, code: `${MARKER}-${suffix}`, status: 'active' } as never, overrideAccess: true })
      customerIds.push(String(customer.id))
    }
    ;[customerId, secondCustomerId] = customerIds
    await payload.update({ collection: 'users', id: userId, data: { accessibleCustomers: customerIds } as never, overrideAccess: true })
    // 表头行指到数据之外（第 60 行）：套着这份导入配置解析，读不出任何数据行
    const profile = await payload.create({
      collection: 'bom-import-profiles',
      data: { profileName: `${MARKER}-wrong-header`, customer: customerId, rowStartRules: { headerRow: 60 } } as never,
      overrideAccess: true,
    })
    profileId = String(profile.id)
    file = await makeFixtureBom()
    bytes = await readFile(file)
    cookie = `payload-token=${(await appLogin(payload, { email: `${MARKER}@autobom.local`, password: PASSWORD })).token}`

    queue = new Queue('import-queue', {
      prefix: `int-${MARKER}`,
      connection: redisConnection(),
      defaultJobOptions: { attempts: 3, backoff: { type: 'exponential', delay: 100 }, removeOnComplete: 500, removeOnFail: 1000 },
    })
    worker = new Worker(
      'import-queue',
      async (job) => {
        if (job.name !== 'bom-import') throw new Error(`这份用例只处理 BOM 导入：${job.name}`)
        return processBomImport(job as unknown as Parameters<typeof processBomImport>[0])
      },
      { prefix: `int-${MARKER}`, connection: redisConnection() },
    )
    isolated.queue = queue
  }, 60_000)

  afterAll(async () => {
    await worker?.close().catch(() => undefined)
    if (queue) await queue.obliterate({ force: true }).catch(() => undefined)
    await queue?.close().catch(() => undefined)
    // 只清理本用例造出来的数据：导入任务名下的 BOM、行、运行、暂存行、文件与审计按任务 ID 删，其余按记下的 ID 删
    for (const importJobId of jobIds) await removeImportedByJob(payload, importJobId).catch(() => false)
    const client = await getDbPool().connect()
    try {
      await client.query('BEGIN')
      await lockTeardown(client)
      await client.query('DELETE FROM job_outbox WHERE job_id = ANY($1::text[])', [jobIds.map((id) => `bom-import-${id}`)])
      await client.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[]) OR actor_id = ANY($2::uuid[])', [[profileId, customerId, secondCustomerId, userId], [userId]])
      await client.query('DELETE FROM notifications WHERE recipient_id = ANY($1::uuid[])', [[userId]])
      await client.query('DELETE FROM bom_import_profiles WHERE id = $1::uuid', [profileId])
      await client.query('DELETE FROM users WHERE id = $1::uuid', [userId])
      await client.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [[customerId, secondCustomerId]])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
    await rm(path.dirname(file), { recursive: true, force: true })
  })

  it('第一次导入失败之后，同一个文件再传一次：新任务被处理并完成，客户名下只有一份 BOM', async () => {
    const first = await upload({ customerId, importProfileId: profileId })
    expect(first).toMatchObject({ success: true, status: 'queued' })
    const failed = await settled(String(first.importJobId))
    expect(failed.status).toBe('failed')
    expect(errorsOf(failed)).toContain('未从文件中识别到任何 BOM 数据行')
    expect(await bomsOf(customerId)).toHaveLength(0)

    // 第二次不套那份写错的导入配置：受理成功（不是重复文件），并且真的被处理
    const second = await upload({ customerId })
    expect(second, JSON.stringify(second)).toMatchObject({ success: true, status: 'queued' })
    expect(second.duplicate).toBeUndefined()
    expect(second.importJobId).not.toBe(first.importJobId)
    const done = await settled(String(second.importJobId))
    expect(done.status, errorsOf(done)).toBe('completed')
    const boms = await bomsOf(customerId)
    expect(boms).toHaveLength(1)
    expect(boms[0]?.rowCount).toBe(3)
  }, 60_000)

  it('同一份文件、同一个客户的两份任务同时进队：只留一份 BOM，另一份以「相同 Hash 的 BOM 已存在」结束', async () => {
    // 先停住 Worker，把「两次上传都通过了受理时的重复检查」这个窗口摆出来，再放行
    await worker.pause()
    let first: UploadBody
    let second: UploadBody
    try {
      first = await upload({ customerId: secondCustomerId })
      second = await upload({ customerId: secondCustomerId })
    } finally {
      await worker.resume()
    }
    expect(first, JSON.stringify(first)).toMatchObject({ success: true, status: 'queued' })
    expect(second, JSON.stringify(second)).toMatchObject({ success: true, status: 'queued' })
    expect(second.duplicate).toBeUndefined()
    expect(second.importJobId).not.toBe(first?.importJobId)

    const firstDone = await settled(String(first?.importJobId))
    const secondDone = await settled(String(second?.importJobId))
    const statuses = [firstDone.status, secondDone.status].sort()
    expect(statuses).toEqual(['completed', 'failed'])
    const failedJob = firstDone.status === 'failed' ? firstDone : secondDone
    expect(errorsOf(failedJob)).toContain('相同 Hash 的 BOM 已存在')
    const boms = await bomsOf(secondCustomerId)
    expect(boms).toHaveLength(1)
    expect(boms[0]?.rowCount).toBe(3)
  }, 60_000)
})
