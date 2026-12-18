// @vitest-environment node
import { diffEntryKey } from '@autobom/core'
import ExcelJS from 'exceljs'
import { mkdtemp, readFile, rm } from 'fs/promises'
import os from 'os'
import path from 'node:path'
import { getPayload, type Payload, type Where } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { POST as decideRoute } from '@/app/api/bom/compare/sessions/[id]/decisions/route'
import { GET as getOneRoute } from '@/app/api/bom/compare/sessions/[id]/route'
import { POST as finalizeRoute } from '@/app/api/bom/compare/sessions/[id]/finalize/route'
import { GET as getSessionRoute, POST as postSessionRoute } from '@/app/api/bom/compare/sessions/route'
import type { User } from '@/payload-types'
import config from '@/payload.config'
import { deniedMessage } from '@/lib/access/policy'
import type { Permission } from '@/lib/access/permissions'
import { getDbPool } from '@/lib/db/pool'
import { deleteObject } from '@/lib/storage/objectStorage'
import {
  COMPARE_SESSION_MESSAGES,
  compareBomVersions,
  createFilesSession,
  decideCompareRow,
  exportFilesSession,
  finalizeCompareSession,
  getCompareSession,
  listCompareSessions,
  openConversionSession,
  openVersionSession,
  recordCompareDecisions,
  revertCompareBatch,
  revertCompareDecision,
} from '@/modules/bom'
import { diffCompareFiles, parseCompareFile } from '@/modules/bom/services/fileCompare'
import { decideRow } from '@/modules/review'
import { appLogin } from '../helpers/appLogin'
import { seedComparePair, type CompareSeed } from '../helpers/seedComparePair'

type Account = User & { collection: 'users' }
// 没登录时传空
type MaybeAccount = Account | null | undefined
type Report = Awaited<ReturnType<typeof compareBomVersions>>
type View = Awaited<ReturnType<typeof getCompareSession>>

const ORIGIN = 'http://localhost:3000'
const PASSWORD = 'Compare@123456'

// 这几个路由经 next/headers 读请求头；直接调处理函数时把当前这一次请求的头交进去（见 routeErrorContract.int.spec.ts）
const scope = vi.hoisted(() => ({ headers: new Headers() }))
vi.mock('next/headers', () => ({ headers: async () => scope.headers }))

// 请求头经 next/headers 取：先把这一次请求的头交进请求作用域，再把带着同一份头的请求对象传给处理函数
const scopedHeaders = (cookie?: string) => {
  scope.headers = new Headers({ 'sec-fetch-site': 'same-origin', ...(cookie ? { cookie } : {}) })
  return scope.headers
}

// 清单第 191 节（对比结果的保存与逐项取舍），真实数据库、空库自给自足（夹具与换版对比的用例同一份：旧版 R1 未变化、
// R2 换了料号、R3 在新版被删除，新版另有新增行 L1）。
// 看对比不建记录；做过取舍的对比存成一条记录，逐行的取舍只追加不改写；定稿之后不再改动。
// 取舍经复核模块现有的入口写结论（换版与转换），权限点与数据范围在服务里判；两个上传的文件只记录，合并导出时用
describe('对比记录与逐行的取舍（清单第 191 节）', () => {
  let payload: Payload
  let seed: CompareSeed
  let cleanupSeed: () => Promise<void>
  const marker = `int-cmpses-${Date.now().toString(36)}`
  const roleIds: string[] = []
  const userIds: string[] = []
  const sessionIds: string[] = []
  const fileObjects: Array<{ id: string; bucket: string; storageKey: string }> = []
  const reviewIds: string[] = []
  let otherCustomerId = ''
  let dir = ''
  const accounts = {} as Record<'reviewer' | 'reader' | 'outsider', Account>

  const readAccount = async (id: string | number, key: 'reviewer' | 'reader' | 'outsider') => {
    accounts[key] = { ...(await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true })), collection: 'users' } as Account
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    dir = await mkdtemp(path.join(os.tmpdir(), 'autobom-cmpses-'))
    const role = async (suffix: string, permissions: Permission[]) => {
      const created = await payload.create({
        collection: 'roles',
        data: { name: `对比取舍 ${suffix} ${marker}`, code: `cs-${suffix}-${Date.now().toString(36)}`, permissions, dataScope: 'customers', isSystem: false, status: 'active' },
        overrideAccess: true,
      })
      roleIds.push(String(created.id))
      return String(created.id)
    }
    const fullRole = await role('full', ['bom.read', 'bom.review', 'bom.import', 'bom.export'])
    const readRole = await role('read', ['bom.read'])
    const outRole = await role('out', ['bom.read', 'bom.review', 'bom.import'])
    otherCustomerId = String((await payload.create({ collection: 'customers', data: { name: `${marker}-other`, code: `${marker}-o`, status: 'active' }, overrideAccess: true })).id)

    // 夹具里旧版的人工结论要挂在一个人工复核的账号上：先建账号，夹具建好客户后再给它客户的范围
    const reviewer = await payload.create({
      collection: 'users',
      data: { email: `${marker}-reviewer@autobom.test`, username: `${marker}-reviewer`, password: PASSWORD, role: fullRole, status: 'active', _verified: true },
      overrideAccess: true,
    })
    userIds.push(String(reviewer.id))
    const seeded = await seedComparePair(marker, String(reviewer.id))
    seed = seeded.seed
    cleanupSeed = seeded.cleanup
    await payload.update({ collection: 'users', id: reviewer.id, data: { accessibleCustomers: [seed.customerId] }, overrideAccess: true })
    await readAccount(reviewer.id, 'reviewer')

    const makeAccount = async (key: 'reader' | 'outsider', roleId: string, customers: string[]) => {
      const created = await payload.create({
        collection: 'users',
        data: { email: `${marker}-${key}@autobom.test`, username: `${marker}-${key}`, password: PASSWORD, role: roleId, status: 'active', _verified: true, accessibleCustomers: customers },
        overrideAccess: true,
      })
      userIds.push(String(created.id))
      await readAccount(created.id, key)
    }
    await makeAccount('reader', readRole, [seed.customerId])
    await makeAccount('outsider', outRole, [otherCustomerId])
  })

  afterAll(async () => {
    const pool = getDbPool()
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    // 只删这次用例自己生成的：两个文件的记录登记的文件先删对象存储里的对象；取舍、记录按记下来的 ID 删，再删夹具
    for (const file of fileObjects) {
      await deleteObject(file.bucket, file.storageKey).catch(() => undefined)
      await pool.query('DELETE FROM stored_files WHERE id = $1', [file.id])
    }
    if (sessionIds.length > 0) {
      await pool.query('DELETE FROM compare_decisions WHERE session_id = ANY($1::uuid[])', [sessionIds])
      await pool.query('DELETE FROM compare_sessions WHERE id = ANY($1::uuid[])', [sessionIds])
      await pool.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [sessionIds])
    }
    if (reviewIds.length > 0) await pool.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [reviewIds])
    await cleanupSeed()
    if (userIds.length > 0) {
      await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[])', [userIds])
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
    }
    for (const id of roleIds) await pool.query('DELETE FROM roles WHERE id = $1', [id])
    if (otherCustomerId) await pool.query('DELETE FROM customers WHERE id = $1', [otherCustomerId])
  })

  const baseBomId = () => seed.baseBomId
  const targetBomId = () => seed.targetBomId
  const rowOf = async (bomId: string, refdes: string) =>
    String((await payload.find({ collection: 'bom-rows', where: { and: [{ bomFile: { equals: bomId } }, { refdes: { equals: refdes } }] }, limit: 1, depth: 0, overrideAccess: true })).docs[0].id)
  const statusOf = async (rowId: string) => String((await payload.findByID({ collection: 'bom-rows', id: rowId, depth: 0, overrideAccess: true })).currentStatus)
  const reviewCount = async (rowId: string) => (await payload.count({ collection: 'bom-row-reviews', where: { bomRow: { equals: rowId } }, overrideAccess: true })).totalDocs
  // 报告里的行按「差异类型:位号」找，回差异的键
  const keyOf = (report: Report, label: string) => {
    const row = report.rows.find((item) => `${item.kind}:${(item.target ?? item.base)?.refdes}` === label)
    return row ? diffEntryKey(row) : ''
  }
  const decide = (sessionId: string, rowKey: string, choice: 'keep' | 'accept', user: MaybeAccount = accounts.reviewer) =>
    decideCompareRow(payload, { sessionId, rowKey, choice, user })
  const finalize = (sessionId: string, user: MaybeAccount = accounts.reviewer) => finalizeCompareSession(payload, { sessionId, user })
  const read = (sessionId: string, user: MaybeAccount = accounts.reviewer) => getCompareSession(payload, { sessionId, user })

  describe('两个版本的换版对比', () => {
    let sessionId = ''
    const keys = { added: '', changed: '', removed: '', unchanged: '' }

    it('看对比不建记录：只找现成的，没有就回空', async () => {
      const { session, report } = await openVersionSession(payload, { baseBomId: baseBomId(), targetBomId: targetBomId(), user: accounts.reviewer, create: false })
      expect(session).toBeNull()
      expect(report.rows.map((row) => row.kind).sort()).toEqual(['added', 'changed', 'removed', 'unchanged'])
      keys.added = keyOf(report, 'added:L1')
      keys.changed = keyOf(report, 'changed:R2')
      keys.removed = keyOf(report, 'removed:R3')
      keys.unchanged = keyOf(report, 'unchanged:R1')
      expect(Object.values(keys).every(Boolean)).toBe(true)
      const where: Where = { and: [{ baseBom: { equals: baseBomId() } }, { targetBom: { equals: targetBomId() } }] }
      expect((await payload.count({ collection: 'compare-sessions', where, overrideAccess: true })).totalDocs).toBe(0)
    })

    it('建记录：同一对版本只有一条进行中的；没有「BOM：复核」权限的不能建，范围外的 BOM 404', async () => {
      const first = await openVersionSession(payload, { baseBomId: baseBomId(), targetBomId: targetBomId(), user: accounts.reviewer, create: true })
      expect(first.session).toMatchObject({ kind: 'version', status: 'open', toDecide: 3, decided: 0, canDecide: true, baseBomId: baseBomId(), targetBomId: targetBomId(), stale: false, missing: false, createdByName: `${marker}-reviewer` })
      expect(first.session?.keys).toEqual(expect.arrayContaining(Object.values(keys).filter((key) => key !== keys.unchanged)))
      sessionId = String(first.session?.id)
      sessionIds.push(sessionId)

      const again = await openVersionSession(payload, { baseBomId: baseBomId(), targetBomId: targetBomId(), user: accounts.reviewer, create: true })
      expect(again.session?.id).toBe(sessionId)
      await expect(openVersionSession(payload, { baseBomId: baseBomId(), targetBomId: targetBomId(), user: accounts.reader, create: true })).rejects.toMatchObject({ status: 403, message: deniedMessage('bom.review') })
      await expect(openVersionSession(payload, { baseBomId: baseBomId(), targetBomId: targetBomId(), user: accounts.outsider, create: true })).rejects.toMatchObject({ status: 404 })
      await expect(openVersionSession(payload, { baseBomId: baseBomId(), targetBomId: targetBomId(), user: null, create: false })).rejects.toMatchObject({ status: 401, message: COMPARE_SESSION_MESSAGES.SIGN_IN_REQUIRED })
    })

    it('能看不能改：只有「BOM：查看」权限的账号改不了；范围外的账号与没登录的一律打不开', async () => {
      await expect(read(sessionId, accounts.reader)).resolves.toMatchObject({ id: sessionId, canDecide: false })
      await expect(decide(sessionId, keys.added, 'keep', accounts.reader)).rejects.toMatchObject({ status: 403, message: deniedMessage('bom.review') })
      await expect(finalize(sessionId, accounts.reader)).rejects.toMatchObject({ status: 403 })
      await expect(read(sessionId, accounts.outsider)).rejects.toMatchObject({ status: 404, message: COMPARE_SESSION_MESSAGES.NOT_FOUND })
      await expect(decide(sessionId, keys.added, 'keep', accounts.outsider)).rejects.toMatchObject({ status: 404 })
      await expect(read(sessionId, null)).rejects.toMatchObject({ status: 401 })
      await expect(read('00000000-0000-4000-8000-000000000000')).rejects.toMatchObject({ status: 404, message: COMPARE_SESSION_MESSAGES.NOT_FOUND })
    })

    it('新增的行：保留原始 = 新版里不要它（忽略）；再点确认更改又按新版确认；同向再点只记一笔，不动结论', async () => {
      const l1 = await rowOf(targetBomId(), 'L1')

      const kept = await decide(sessionId, keys.added, 'keep')
      expect(await statusOf(l1)).toBe('ignored')
      expect(kept.decisions[keys.added]).toMatchObject({ choice: 'keep', origin: 'manual', rowKind: 'added', reviewAction: 'ignore_row', createdByName: `${marker}-reviewer` })
      expect(kept.decisions[keys.added].reviewBatchId).not.toBe('')
      expect(kept).toMatchObject({ decided: 1, toDecide: 3 })
      expect(kept.history).toHaveLength(1)

      const taken = await decide(sessionId, keys.added, 'accept')
      expect(await statusOf(l1)).toBe('confirmed')
      expect(taken.decisions[keys.added]).toMatchObject({ choice: 'accept', reviewAction: 'confirm_candidate' })
      expect(taken.history).toHaveLength(2)
      expect(taken).toMatchObject({ decided: 1 })

      const keptAgain = await decide(sessionId, keys.added, 'keep')
      expect(keptAgain.decisions[keys.added]).toMatchObject({ choice: 'keep', reviewAction: 'ignore_row' })
      expect(await statusOf(l1)).toBe('ignored')
      const reviewsSoFar = await reviewCount(l1)
      const same = await decide(sessionId, keys.added, 'keep')
      expect(same.decisions[keys.added]).toMatchObject({ choice: 'keep', reviewAction: 'ignore_row', reviewBatchId: '' })
      expect(same.history).toHaveLength(4)
      expect(await reviewCount(l1)).toBe(reviewsSoFar)
    })

    it('变更的行：保留原始 = 沿用旧版这一行的结论（只这一行）；新版已经按新的定了再点确认更改只记一笔', async () => {
      const r2 = await rowOf(targetBomId(), 'R2')
      expect(await statusOf(r2)).toBe('matched')

      const kept = await decide(sessionId, keys.changed, 'keep')
      expect(await statusOf(r2)).toBe('confirmed')
      expect(kept.decisions[keys.changed]).toMatchObject({ choice: 'keep', origin: 'manual', rowKind: 'changed', reviewAction: 'manual_bind' })
      const batchId = kept.decisions[keys.changed].reviewBatchId
      expect(batchId).not.toBe('')
      const reviews = await payload.find({ collection: 'bom-row-reviews', where: { bomRow: { equals: r2 } }, limit: 10, depth: 0, overrideAccess: true, sort: '-createdAt' })
      expect(reviews.totalDocs).toBe(1)
      expect(reviews.docs[0]).toMatchObject({ action: 'manual_bind', batchId })
      reviewIds.push(String(reviews.docs[0].id))
      expect(kept).toMatchObject({ decided: 2 })

      const same = await decide(sessionId, keys.changed, 'accept')
      expect(same.decisions[keys.changed]).toMatchObject({ choice: 'accept', reviewBatchId: '' })
      expect(await statusOf(r2)).toBe('confirmed')
      expect(await reviewCount(r2)).toBe(1)
    })

    it('删除的行只记一笔，不动任何结论；未变化的行、不存在的行与空的行标识不能取舍', async () => {
      const r3 = await rowOf(baseBomId(), 'R3')
      const before = await reviewCount(r3)

      const view = await decide(sessionId, keys.removed, 'accept')
      expect(view.decisions[keys.removed]).toMatchObject({ choice: 'accept', rowKind: 'removed', reviewBatchId: '' })
      expect(view).toMatchObject({ decided: 3, toDecide: 3 })
      expect(await reviewCount(r3)).toBe(before)

      for (const rowKey of [keys.unchanged, 'no-such-row']) {
        await expect(decide(sessionId, rowKey, 'accept')).rejects.toMatchObject({ status: 422, message: COMPARE_SESSION_MESSAGES.ROW_NOT_DECIDABLE })
      }
      await expect(decide(sessionId, '   ', 'accept')).rejects.toMatchObject({ status: 422, message: COMPARE_SESSION_MESSAGES.BAD_INPUT })
    })

    it('撤销：追加一条「撤销」，这一行的结论没被动过就一起重新打开；「撤销」本身与已经不是最新的取舍没有得撤', async () => {
      const l1 = await rowOf(targetBomId(), 'L1')
      const current = await read(sessionId)
      const latest = current.decisions[keys.added]
      expect(latest).toMatchObject({ choice: 'keep', reviewBatchId: '' })

      const reverted = await revertCompareDecision(payload, { sessionId, decisionId: latest.id, user: accounts.reviewer })
      expect(reverted.decisions[keys.added]).toMatchObject({ choice: 'revert', reverts: latest.id, origin: 'manual' })
      expect(reverted).toMatchObject({ decided: 2, toDecide: 3 })
      expect(reverted.history).toHaveLength(8)
      // 这一行最近一条写出了「保留原始」的取舍带着结论（忽略）：一并重新打开，回到已匹配
      expect(await statusOf(l1)).toBe('matched')

      await expect(revertCompareDecision(payload, { sessionId, decisionId: reverted.decisions[keys.added].id, user: accounts.reviewer })).rejects.toMatchObject({ status: 404 })
      await expect(revertCompareDecision(payload, { sessionId, decisionId: latest.id, user: accounts.reviewer })).rejects.toMatchObject({ status: 422, message: COMPARE_SESSION_MESSAGES.NOT_CURRENT })
    })

    it('撤销之后别人动过这一行：再撤只撤记录，不动别人的结论', async () => {
      const r2 = await rowOf(targetBomId(), 'R2')
      // 在复核页上把 R2 重新打开（不经过对比记录）
      await decideRow(payload, { rowId: r2, user: accounts.reviewer, decision: { action: 'reopen' } })
      expect(await statusOf(r2)).toBe('matched')
      const current = await read(sessionId)
      const target = current.decisions[keys.changed]

      const reverted = await revertCompareDecision(payload, { sessionId, decisionId: target.id, user: accounts.reviewer })
      expect(reverted.decisions[keys.changed]).toMatchObject({ choice: 'revert' })
      expect(reverted).toMatchObject({ decided: 1 })
      expect(await statusOf(r2)).toBe('matched')
    })

    it('定稿：还有没定的拒绝并说明处数；都定了才成，定稿之后不再改动', async () => {
      await expect(finalize(sessionId)).rejects.toMatchObject({ status: 422, message: '还有 2 处没定，不能定稿。' })
      // 新增的行按新版确认、变更的行按旧版沿用：三处都定了
      await decide(sessionId, keys.added, 'accept')
      await decide(sessionId, keys.changed, 'keep')

      const done = await finalize(sessionId)
      expect(done).toMatchObject({ status: 'finalized', decided: 3, toDecide: 3, canDecide: false })
      expect(done.finalizedAt).not.toBe('')
      expect(done.finalizedByName).toBe(`${marker}-reviewer`)

      await expect(decide(sessionId, keys.added, 'keep')).rejects.toMatchObject({ status: 422, message: COMPARE_SESSION_MESSAGES.FINALIZED })
      await expect(revertCompareDecision(payload, { sessionId, decisionId: done.history[0].id, user: accounts.reviewer })).rejects.toMatchObject({ status: 422, message: COMPARE_SESSION_MESSAGES.FINALIZED })
      await expect(recordCompareDecisions(payload, { sessionId, rowKeys: [keys.added], choice: 'keep', origin: 'batch', user: accounts.reviewer })).rejects.toMatchObject({ status: 422, message: COMPARE_SESSION_MESSAGES.FINALIZED })
      await expect(revertCompareBatch(payload, { sessionId, reviewBatchId: 'any', user: accounts.reviewer })).rejects.toMatchObject({ status: 422, message: COMPARE_SESSION_MESSAGES.FINALIZED })
      await expect(finalize(sessionId)).rejects.toMatchObject({ status: 422, message: COMPARE_SESSION_MESSAGES.FINALIZED })

      // 这一对版本进行中的记录没有了；定稿的那一条还打得开，取舍都在
      expect((await openVersionSession(payload, { baseBomId: baseBomId(), targetBomId: targetBomId(), user: accounts.reviewer, create: false })).session).toBeNull()
      await expect(read(sessionId)).resolves.toMatchObject({ status: 'finalized', decided: 3, canDecide: false })
    })

    it('接口：没登录 401；登录后建记录、取舍、定稿；参数不合法 422；同一对版本可以再记一份', async () => {
      const { token } = await appLogin(payload, { email: `${marker}-reviewer@autobom.test`, password: PASSWORD })
      const cookie = `payload-token=${token}`
      const body = (value: unknown) => JSON.stringify(value)

      const anonymous = await postSessionRoute(
        new Request(`${ORIGIN}/api/bom/compare/sessions`, { method: 'POST', headers: scopedHeaders(), body: body({ kind: 'version', baseBomId: baseBomId(), targetBomId: targetBomId() }) }),
      )
      expect(anonymous.status).toBe(401)

      const bad = await postSessionRoute(new Request(`${ORIGIN}/api/bom/compare/sessions`, { method: 'POST', headers: scopedHeaders(cookie), body: body({ kind: 'version', baseBomId: baseBomId() }) }))
      expect(bad.status).toBe(422)

      const created = await postSessionRoute(
        new Request(`${ORIGIN}/api/bom/compare/sessions`, { method: 'POST', headers: scopedHeaders(cookie), body: body({ kind: 'version', baseBomId: baseBomId(), targetBomId: targetBomId() }) }),
      )
      expect(created.status).toBe(200)
      const createdBody = (await created.json()) as { success: boolean; session: View; report: Report }
      expect(createdBody.success).toBe(true)
      expect(createdBody.session).toMatchObject({ kind: 'version', status: 'open', toDecide: 3, decided: 0 })
      expect(createdBody.session.id).not.toBe(sessionId)
      expect(createdBody.report.base.id).toBe(baseBomId())
      const nextId = String(createdBody.session.id)
      sessionIds.push(nextId)

      const decided = await decideRoute(
        new Request(`${ORIGIN}/api/bom/compare/sessions/${nextId}/decisions`, { method: 'POST', headers: scopedHeaders(cookie), body: body({ rowKey: keys.added, choice: 'keep' }) }),
        { params: Promise.resolve({ id: nextId }) },
      )
      expect(decided.status).toBe(200)
      expect(((await decided.json()) as { session: View }).session).toMatchObject({ decided: 1 })

      const invalid = await decideRoute(
        new Request(`${ORIGIN}/api/bom/compare/sessions/${nextId}/decisions`, { method: 'POST', headers: scopedHeaders(cookie), body: body({ rowKey: keys.added, choice: 'maybe' }) }),
        { params: Promise.resolve({ id: nextId }) },
      )
      expect(invalid.status).toBe(422)

      const blocked = await finalizeRoute(new Request(`${ORIGIN}/api/bom/compare/sessions/${nextId}/finalize`, { method: 'POST', headers: scopedHeaders(cookie) }), { params: Promise.resolve({ id: nextId }) })
      expect(blocked.status).toBe(422)
      expect(((await blocked.json()) as { message: string }).message).toBe('还有 2 处没定，不能定稿。')

      // 这一对版本进行中的那一条就是刚建的；定稿的那一条要点名才取得到
      const open = await getSessionRoute(new Request(`${ORIGIN}/api/bom/compare/sessions?base=${baseBomId()}&target=${targetBomId()}`, { headers: scopedHeaders(cookie) }))
      expect(((await open.json()) as { session: View | null }).session?.id).toBe(nextId)
      const named = await getOneRoute(new Request(`${ORIGIN}/api/bom/compare/sessions/${sessionId}`, { headers: scopedHeaders(cookie) }), { params: Promise.resolve({ id: sessionId }) })
      expect(named.status).toBe(200)
      expect(((await named.json()) as { session: View }).session.status).toBe('finalized')
    })

    it('列表按当前账号的数据范围：能按类型与状态筛；范围外的账号看不到', async () => {
      const mine = await listCompareSessions(payload, { user: accounts.reviewer, kind: 'version', status: 'finalized' })
      expect(mine.docs.map((item) => item.id)).toContain(sessionId)
      expect(mine.docs.every((item) => item.kind === 'version' && item.status === 'finalized')).toBe(true)
      expect(mine).toMatchObject({ kind: 'version', status: 'finalized', page: 1 })
      const open = await listCompareSessions(payload, { user: accounts.reviewer, status: 'open' })
      expect(open.docs.every((item) => item.status === 'open' && item.kind === 'version')).toBe(true)
      // 不认识的筛选取值按不筛处理
      expect((await listCompareSessions(payload, { user: accounts.reviewer, kind: 'nope', status: 'nope' })).totalDocs).toBe(mine.totalDocs + open.totalDocs)
      // 同一个客户的只读账号看得到，范围外的账号一条也看不到
      expect((await listCompareSessions(payload, { user: accounts.reader })).totalDocs).toBe(mine.totalDocs + open.totalDocs)
      expect((await listCompareSessions(payload, { user: accounts.outsider })).totalDocs).toBe(0)
      // 按哪一对版本筛（开放接口用）：只列这一对版本的记录，定稿的也在内；换一对不存在的版本一条也没有
      const ofSession = mine.docs.find((item) => item.id === sessionId)!
      const samePair = (item: { baseBomId: string; targetBomId: string }) => item.baseBomId === ofSession.baseBomId && item.targetBomId === ofSession.targetBomId
      const pair = await listCompareSessions(payload, { user: accounts.reviewer, baseBomId: ofSession.baseBomId, targetBomId: ofSession.targetBomId })
      expect(pair.totalDocs).toBeGreaterThan(0)
      expect(pair.docs.length).toBe(Math.min(pair.totalDocs, 20))
      expect(pair.docs.every(samePair)).toBe(true)
      const every = await listCompareSessions(payload, { user: accounts.reviewer, limit: 100 })
      expect(pair.totalDocs).toBe(every.docs.filter(samePair).length)
      expect((await listCompareSessions(payload, { user: accounts.reviewer, baseBomId: '00000000-0000-4000-8000-000000000000' })).totalDocs).toBe(0)
      // 每页条数：给了就按给的（至多 100），没给是 20
      expect(open.limit).toBe(20)
      expect(every.limit).toBe(100)
      expect((await listCompareSessions(payload, { user: accounts.reviewer, limit: 500 })).limit).toBe(100)
      expect((await listCompareSessions(payload, { user: accounts.reviewer, limit: 3 })).limit).toBe(3)
      await expect(listCompareSessions(payload, { user: null })).rejects.toMatchObject({ status: 401 })
    })

    it('建立记录之后两份 BOM 变过：能看，提示以现在的数据为准，应定的处数跟着变', async () => {
      const before = await listCompareSessions(payload, { user: accounts.reviewer, status: 'open' })
      const current = before.docs.find((item) => item.kind === 'version')
      expect(current).toBeTruthy()
      const view = await read(String(current?.id))
      expect(view.stale).toBe(false)

      // 旧版 R1 的描述改了：R1 与新版的 R1 不再配成一对，旧版的算删除、新版的算新增，应定的从 3 处变成 5 处
      const r1 = await rowOf(baseBomId(), 'R1')
      await payload.update({ collection: 'bom-rows', id: r1, data: { description: '电阻 A（改）' }, overrideAccess: true })
      const after = await read(String(current?.id))
      expect(after).toMatchObject({ stale: true, toDecide: 5, status: 'open', canDecide: true })
    })
  })

  describe('一份 BOM 的转换前后', () => {
    let sessionId = ''
    let r1 = ''

    it('看对比不建记录；建记录按这份 BOM 此刻待定的行算进度；范围外的 BOM 404、没有「BOM：复核」权限 403', async () => {
      expect(await openConversionSession(payload, { bomFileId: targetBomId(), user: accounts.reviewer, create: false })).toBeNull()
      const session = await openConversionSession(payload, { bomFileId: targetBomId(), user: accounts.reviewer, create: true })
      sessionId = String(session?.id)
      if (sessionId) sessionIds.push(sessionId)
      // 新版此刻：R2 与 L1 有了结论，R1 还待定
      expect(session).toMatchObject({ kind: 'conversion', status: 'open', bomFileId: targetBomId(), openRows: 1, toDecide: 1, decided: 0, canDecide: true })
      r1 = await rowOf(targetBomId(), 'R1')

      await expect(openConversionSession(payload, { bomFileId: targetBomId(), user: accounts.outsider, create: true })).rejects.toMatchObject({ status: 404, message: COMPARE_SESSION_MESSAGES.NOT_FOUND })
      await expect(openConversionSession(payload, { bomFileId: targetBomId(), user: accounts.reader, create: true })).rejects.toMatchObject({ status: 403, message: deniedMessage('bom.review') })
      await expect(openConversionSession(payload, { bomFileId: '', user: accounts.reviewer, create: true })).rejects.toMatchObject({ status: 404 })
    })

    it('采用 = 确认首选，保留原厂 = 驳回全部候选；同向再点只记一笔，反向再点就改过来（后点的为准）', async () => {
      const taken = await decide(sessionId, r1, 'accept')
      expect(await statusOf(r1)).toBe('confirmed')
      expect(taken.decisions[r1]).toMatchObject({ choice: 'accept', origin: 'manual', reviewAction: 'confirm_candidate' })
      expect(taken).toMatchObject({ decided: 1, toDecide: 1, openRows: 0 })

      const same = await decide(sessionId, r1, 'accept')
      expect(same.decisions[r1]).toMatchObject({ choice: 'accept', reviewBatchId: '' })
      expect(same.history).toHaveLength(2)
      expect(await reviewCount(r1)).toBe(1)

      const kept = await decide(sessionId, r1, 'keep')
      expect(await statusOf(r1)).toBe('rejected')
      expect(kept.decisions[r1]).toMatchObject({ choice: 'keep', reviewAction: 'reject_all', rowKind: 'pending' })
      expect(kept).toMatchObject({ decided: 1, openRows: 0 })

      // 不属于这份 BOM 的行不能在这份记录里取舍
      const baseR1 = await rowOf(baseBomId(), 'R1')
      await expect(decide(sessionId, baseR1, 'keep')).rejects.toMatchObject({ status: 422, message: COMPARE_SESSION_MESSAGES.ROW_NOT_DECIDABLE })
    })

    it('批量补记只记录（重复的与空的键去掉）；撤销一批给挂在这个复核批次上的取舍各追加一条「撤销」，不动结论', async () => {
      const recorded = await recordCompareDecisions(payload, { sessionId, rowKeys: [r1, r1, ''], choice: 'keep', origin: 'batch', reviewBatchId: 'batch-for-test', reviewAction: 'reject_all', user: accounts.reviewer })
      expect(recorded.decisions[r1]).toMatchObject({ choice: 'keep', origin: 'batch', reviewBatchId: 'batch-for-test' })
      expect(recorded).toMatchObject({ decided: 1 })
      expect(recorded.history).toHaveLength(4)
      await expect(recordCompareDecisions(payload, { sessionId, rowKeys: [], choice: 'keep', origin: 'batch', user: accounts.reviewer })).rejects.toMatchObject({ status: 422, message: COMPARE_SESSION_MESSAGES.BAD_INPUT })

      const reverted = await revertCompareBatch(payload, { sessionId, reviewBatchId: 'batch-for-test', user: accounts.reviewer })
      expect(reverted.decisions[r1]).toMatchObject({ choice: 'revert' })
      expect(reverted).toMatchObject({ decided: 0 })
      expect(await statusOf(r1)).toBe('rejected')
      await expect(revertCompareBatch(payload, { sessionId, reviewBatchId: '  ', user: accounts.reviewer })).rejects.toMatchObject({ status: 422, message: COMPARE_SESSION_MESSAGES.BAD_INPUT })
    })

    it('定稿：这份 BOM 还有待定的行就拒绝并说明行数；都不待定了才成', async () => {
      // 在复核页上把 R1 重新打开：它回到待定
      await decideRow(payload, { rowId: r1, user: accounts.reviewer, decision: { action: 'reopen' } })
      expect((await read(sessionId)).openRows).toBe(1)
      await expect(finalize(sessionId)).rejects.toMatchObject({ status: 422, message: '这份 BOM 还有 1 行待定，不能定稿。' })

      await decide(sessionId, r1, 'accept')
      const done = await finalize(sessionId)
      expect(done).toMatchObject({ status: 'finalized', openRows: 0, canDecide: false })
    })
  })

  describe('两个上传的文件', () => {
    type Line = [refdes: string, mpn: string, description: string, pkg: string, qty: number]
    const writeBom = async (name: string, lines: Line[]) => {
      const workbook = new ExcelJS.Workbook()
      const sheet = workbook.addWorksheet('BOM')
      sheet.addRow(['位号', '客户料号', 'MPN', '描述', '封装', '数量', 'PCB板层'])
      lines.forEach((line) => sheet.addRow([line[0], `C-${line[1]}`, line[1], line[2], line[3], line[4], 'Top']))
      const file = path.join(dir, name)
      await workbook.xlsx.writeFile(file)
      return file
    }
    let sessionId = ''

    it('对比存成记录：两个文件进对象存储并登记到文件库；取舍只记录；合并导出按记录里的取舍', async () => {
      const leftPath = await writeBom('旧版.xlsx', [
        ['R1', 'PN-A', '贴片电阻 10K 0603', '0603', 1],
        ['R2', 'PN-A', '贴片电阻 10K 0603', '0603', 2],
        ['R3', 'PN-B', '贴片电容 100nF 0805', '0805', 1],
      ])
      const rightPath = await writeBom('新版.xlsx', [
        ['R1', 'PN-A', '贴片电阻 10K 0603', '0603', 1],
        ['R2, R9', 'PN-A', '贴片电阻 10K 0603', '0603', 2],
        ['R3', 'PN-X', '贴片电容 100nF 0805', '0805', 1],
        ['L1', 'PN-L', '贴片电感 10uH 0603', '0603', 1],
      ])
      const parsedLeft = await parseCompareFile(leftPath, 'left', '旧版.xlsx')
      const parsedRight = await parseCompareFile(rightPath, 'right', '新版.xlsx')
      const input = { left: { ...parsedLeft, buffer: await readFile(leftPath) }, right: { ...parsedRight, buffer: await readFile(rightPath) }, diff: diffCompareFiles(parsedLeft, parsedRight) }
      // 位号移动、变更、新增三处要人定
      expect(input.diff.entries.filter((entry) => entry.kind !== 'unchanged')).toHaveLength(3)

      await expect(createFilesSession(payload, { ...input, user: accounts.reader })).rejects.toMatchObject({ status: 403, message: deniedMessage('bom.import') })
      const session = await createFilesSession(payload, { ...input, user: accounts.reviewer })
      sessionId = String(session.id)
      sessionIds.push(sessionId)
      expect(session).toMatchObject({ kind: 'files', status: 'open', toDecide: 3, decided: 0, canDecide: true, stale: false })
      expect(session.files).toMatchObject({ left: { fileName: '旧版.xlsx', rowCount: 3 }, right: { fileName: '新版.xlsx', rowCount: 4 } })
      const doc = await payload.findByID({ collection: 'compare-sessions', id: sessionId, depth: 1, overrideAccess: true })
      for (const side of [doc.leftFile, doc.rightFile]) {
        const record = side as unknown as { id: string; bucket: string; storageKey: string; sourceType: string; originalFilename: string }
        expect(record).toMatchObject({ sourceType: 'bom' })
        fileObjects.push({ id: String(record.id), bucket: String(record.bucket), storageKey: String(record.storageKey) })
      }

      const kept = await decide(sessionId, session.keys[0], 'keep')
      expect(kept.decisions[session.keys[0]]).toMatchObject({ choice: 'keep', origin: 'manual', reviewBatchId: '' })
      // 其余按一侧处理；不在差异里的键被跳过
      const rest = await recordCompareDecisions(payload, { sessionId, rowKeys: [...session.keys.slice(1), 'not-a-row'], choice: 'accept', origin: 'batch', user: accounts.reviewer })
      expect(rest).toMatchObject({ decided: 3, toDecide: 3 })
      expect(rest.history).toHaveLength(3)

      const exported = await exportFilesSession(payload, { sessionId, user: accounts.reviewer, locale: 'en' })
      expect(exported).toMatchObject({ leftName: '旧版.xlsx', rightName: '新版.xlsx', leftRows: 3, rightRows: 4, differences: 3 })
      const workbook = new ExcelJS.Workbook()
      await workbook.xlsx.load(exported.buffer)
      expect(workbook.worksheets.length).toBeGreaterThan(0)
      // 换版的记录不能按两个文件导出
      const versionSession = (await listCompareSessions(payload, { user: accounts.reviewer, kind: 'version' })).docs[0]
      await expect(exportFilesSession(payload, { sessionId: String(versionSession?.id), user: accounts.reviewer, locale: 'en' })).rejects.toMatchObject({ status: 422, message: COMPARE_SESSION_MESSAGES.NOT_FILES })

      const done = await finalize(sessionId)
      expect(done).toMatchObject({ status: 'finalized', decided: 3 })
      // 定稿之后还能导出（只读）
      expect((await exportFilesSession(payload, { sessionId, user: accounts.reviewer, locale: 'zh' })).filename).toBeTruthy()
    })
  })

  it('审计：建记录、逐行取舍、撤销、定稿各记一条，整批补记一次记一条', async () => {
    const { rows } = await getDbPool().query(
      'SELECT action, count(*)::int AS n FROM audit_logs WHERE actor_id = $1::uuid AND action LIKE $2 GROUP BY action ORDER BY action',
      [accounts.reviewer.id, 'compare_%'],
    )
    const counts = Object.fromEntries(rows.map((row) => [row.action, row.n])) as Record<string, number>
    expect(Object.keys(counts).sort()).toEqual(['compare_decide', 'compare_finalize', 'compare_revert', 'compare_session_create'])
    // 建了四份记录（换版两份、转换、两个文件）；逐行取舍 15 次 + 整批补记 2 次（转换的批量、两个文件的其余）；
    // 撤销 3 次（逐处 2 次、一批 1 次）；定稿 3 次
    expect(counts).toEqual({ compare_decide: 17, compare_finalize: 3, compare_revert: 3, compare_session_create: 4 })
  })
})
